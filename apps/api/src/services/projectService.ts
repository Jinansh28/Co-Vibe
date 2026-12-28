import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { User, Project, Workspace, ProjectMember, Repository } from '@co-vibe/shared';
import type {
  AssignableRole,
  CreateProjectInput,
  CreateWorkspaceInput,
  ProjectMemberRole,
  ProjectMemberSummary,
} from '@co-vibe/protocol';
import {
  AssignableRoleSchema,
  canonicalWorkspaceId,
  isValidUuid,
  ProjectMemberRoleSchema,
} from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import {
  assertQueryAvailable,
  assertWritten,
  ServiceUnavailableError,
  WriteError,
} from './serviceErrors.js';
import { firstWorkspaceId, inOpeningOrder } from './firstWorkspace.js';
import { databaseFetch, requireMemoryAllowed, useMemoryForMissingTable } from './database.js';

function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** Whoever knows this code can join as an editor, so it must not be predictable. */
function newJoinCode(): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 10 }, () => letters[crypto.randomInt(letters.length)]).join('');
}

export { isValidUuid };

export type GetProjectResult =
  | {
      status: 'ok';
      project: Project;
      role: ProjectMemberRole;
      members: ProjectMember[];
      workspaces: Workspace[];
    }
  | { status: 'invalid_id' }
  | { status: 'not_found' }
  | { status: 'forbidden' };

export type CreateWorkspaceResult =
  /** `created` is false if the project already had this workspace. */
  | { status: 'ok'; workspace: Workspace; created: boolean }
  | { status: 'invalid_id' }
  | { status: 'not_found' }
  | { status: 'forbidden'; message?: string };

export type ListWorkspacesResult =
  | { status: 'ok'; workspaces: Workspace[] }
  | { status: 'invalid_id' }
  | { status: 'not_found' }
  | { status: 'forbidden' };

export type JoinProjectResult =
  | { status: 'ok'; project: Project; member: ProjectMember }
  | { status: 'not_found' }
  | { status: 'already_member' };

export type ListMembersResult =
  | { status: 'ok'; members: ProjectMemberSummary[] }
  | { status: 'invalid_id' }
  | { status: 'forbidden' };

export type ChangeMemberResult =
  | {
      status: 'ok';
      /** The person whose access changed, as in their sign-in. */
      authUserId: string;
      workspaceIds: string[];
      /** The new code after a removal. The old one no longer works. */
      joinCode?: string;
    }
  | { status: 'invalid_id' }
  | { status: 'forbidden' }
  | { status: 'not_found' }
  | { status: 'owner_protected' };

export type ReplaceJoinCodeResult =
  { status: 'ok'; joinCode: string } | { status: 'invalid_id' } | { status: 'forbidden' };

export type WorkspaceMembershipResult =
  | { status: 'ok'; projectId: string; workspaceId: string; role: ProjectMemberRole }
  | { status: 'invalid_id' }
  | { status: 'not_found' }
  | { status: 'forbidden' };

export type ListedProject = Project & {
  role?: ProjectMemberRole;
  workspaceCount?: number;
  activeWorkspaceId?: string;
};

export interface IProjectService {
  reset(): void;
  getOrCreateUser(authUserId: string, email: string): Promise<User>;
  createProject(
    authUserId: string,
    email: string,
    input: CreateProjectInput
  ): Promise<{ project: Project; member: ProjectMember }>;
  getProject(projectId: string, authUserId: string): Promise<GetProjectResult>;
  listUserProjects(authUserId: string, email?: string): Promise<ListedProject[]>;
  createWorkspace(
    projectId: string,
    authUserId: string,
    input: CreateWorkspaceInput
  ): Promise<CreateWorkspaceResult>;
  listWorkspaces(projectId: string, authUserId: string): Promise<ListWorkspacesResult>;
  checkWorkspaceMembership(
    workspaceId: string,
    authUserId: string
  ): Promise<WorkspaceMembershipResult>;
  /**
   * Current roles of the given auth users in one workspace, from a single database snapshot.
   * Users without access are absent. Throws when membership cannot be read.
   */
  getWorkspaceRoles(
    workspaceId: string,
    authUserIds: string[],
    signal?: AbortSignal
  ): Promise<Map<string, ProjectMemberRole>>;
  /** The ID of the person who owns the project of this workspace, or null if there is none. */
  getWorkspaceOwner(workspaceId: string, signal?: AbortSignal): Promise<string | null>;
  updateWorkspaceBranch(workspaceId: string, branchName: string): Promise<void>;
  addMember(
    projectId: string,
    authUserId: string,
    email: string,
    role: ProjectMemberRole
  ): Promise<ProjectMember>;
  joinProjectByCode(
    joinCode: string,
    authUserId: string,
    email: string
  ): Promise<JoinProjectResult>;
  /** Only for the owner. The code before stops working for everybody. */
  replaceJoinCode(projectId: string, authUserId: string): Promise<ReplaceJoinCodeResult>;
  /** Everybody with access. Any member may read it, and only the owner sees email addresses. */
  listMembers(projectId: string, authUserId: string): Promise<ListMembersResult>;
  /** Only the owner may change a role, and never the role of an owner. */
  changeMemberRole(
    projectId: string,
    authUserId: string,
    memberId: string,
    role: AssignableRole
  ): Promise<ChangeMemberResult>;
  /** Only the owner may remove a member, and never an owner. It also replaces the join code. */
  removeMember(
    projectId: string,
    authUserId: string,
    memberId: string
  ): Promise<ChangeMemberResult>;
}

interface MemberRecord {
  id: string;
  role: ProjectMemberRole;
  authUserId: string;
  email: string;
  displayName?: string;
}

function summarizeMembers(members: MemberRecord[], authUserId: string): ListMembersResult {
  const you = members.find((member) => member.authUserId === authUserId);
  if (!you) return { status: 'forbidden' };
  return {
    status: 'ok',
    members: members.map((member) => ({
      id: member.id,
      name: member.displayName || member.email.split('@')[0],
      role: member.role,
      isYou: member === you,
      ...(you.role === 'owner' ? { email: member.email } : {}),
    })),
  };
}

const isOwner = (members: MemberRecord[], authUserId: string): boolean =>
  members.find((member) => member.authUserId === authUserId)?.role === 'owner';

/** The member that the owner may change, or the reason why not. */
function changeableMember(
  members: MemberRecord[],
  authUserId: string,
  memberId: string
): MemberRecord | 'forbidden' | 'not_found' | 'owner_protected' {
  if (!isOwner(members, authUserId)) return 'forbidden';
  const member = members.find(({ id }) => id === memberId.toLowerCase());
  if (!member) return 'not_found';
  return member.role === 'owner' ? 'owner_protected' : member;
}

// ---------------------------------------------------------------------------
// Helpers: Map Database Rows (snake_case) to TypeScript Models (camelCase)
// ---------------------------------------------------------------------------

function mapUser(row: any): User {
  return {
    id: row.id,
    authUserId: row.auth_user_id,
    email: row.email,
    displayName: row.display_name ?? undefined,
    avatarUrl: row.avatar_url ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function parseRepoUrl(repoUrl: string): {
  provider: string;
  ownerName: string;
  repoName: string;
  cloneUrl: string;
} {
  const trimmed = repoUrl.trim();
  const parsed = new URL(trimmed);
  const segments = parsed.pathname.split('/').filter(Boolean);
  const ownerName = segments[0] || 'unknown';
  const rawRepo = segments[1] || 'repo';
  const repoName = rawRepo.replace(/\.git$/i, '') || rawRepo;
  const host = parsed.hostname.toLowerCase();
  const provider = host === 'github.com' || host === 'www.github.com' ? 'github' : host;
  return {
    provider,
    ownerName,
    repoName,
    cloneUrl: trimmed,
  };
}

function mapRepository(row: any): Repository {
  return {
    id: row.id,
    projectId: row.project_id,
    provider: row.provider || 'github',
    ownerName: row.owner_name,
    repoName: row.repo_name,
    cloneUrl: row.clone_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapProject(row: any): Project {
  const repoRows = Array.isArray(row.repositories)
    ? row.repositories
    : row.repositories
      ? [row.repositories]
      : [];
  const repository = repoRows.length > 0 ? mapRepository(repoRows[0]) : undefined;

  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    description: row.description ?? undefined,
    joinCode: row.join_code ?? undefined,
    ...(repository ? { repository } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMember(row: any): ProjectMember {
  return {
    id: row.id,
    projectId: row.project_id,
    userId: row.user_id,
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapWorkspace(row: any): Workspace {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    activeBranch: row.active_branch ?? 'main',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Implementation 1: Supabase PostgreSQL Service (Production / Dev)
// ---------------------------------------------------------------------------

/** The free limits are shared by everybody, so one person can own only this many projects. */
export const MAX_OWNED_PROJECTS = 5;
/**
 * For all projects of one owner together. Each workspace can add its own agent records every day,
 * so this limits what one account can add. The site needs one for each project.
 */
export const MAX_OWNED_WORKSPACES = MAX_OWNED_PROJECTS;

const tooManyProjects = () =>
  new WriteError('limit', `You can own up to ${MAX_OWNED_PROJECTS} projects. Nothing was created.`);
const tooManyWorkspaces = () =>
  new WriteError(
    'limit',
    `The projects of one owner can have up to ${MAX_OWNED_WORKSPACES} workspaces together.`
  );

export class SupabaseProjectService implements IProjectService {
  private fallback: InMemoryProjectService = inMemoryProjectService;

  constructor(
    private client: SupabaseClient,
    private env?: Env['Bindings']
  ) {}

  /** Memory may replace a missing table in development and tests only. */
  private tableMissing(err: unknown): boolean {
    return useMemoryForMissingTable(err, this.env);
  }

  /** With tables missing, the in-memory store can only answer for workspaces it holds. */
  private async fallbackMembership(workspaceId: string, authUserId: string) {
    const result = await this.fallback.checkWorkspaceMembership(workspaceId, authUserId);
    if (result.status === 'not_found') {
      throw new ServiceUnavailableError('check workspace membership');
    }
    return result;
  }

  public reset(): void {
    this.fallback.reset();
  }

  public async getOrCreateUser(authUserId: string, email: string): Promise<User> {
    const { data: existingUser, error: findErr } = await this.client
      .from('users')
      .select('*')
      .eq('auth_user_id', authUserId)
      .maybeSingle();

    if (this.tableMissing(findErr)) {
      return this.fallback.getOrCreateUser(authUserId, email);
    }
    assertQueryAvailable('find user', findErr);

    if (existingUser) {
      return mapUser(existingUser);
    }

    const now = new Date().toISOString();
    const newUser = {
      auth_user_id: authUserId,
      email,
      display_name: email.split('@')[0],
      created_at: now,
      updated_at: now,
    };

    const insert = () => this.client.from('users').insert(newUser).select('*').single();
    let { data: created, error } = await insert();
    if (error?.code === '23505' && (await this.releaseEmail(authUserId, email)))
      ({ data: created, error } = await insert());

    if (error || !created) {
      if (this.tableMissing(error)) {
        return this.fallback.getOrCreateUser(authUserId, email);
      }
      // Handle race condition: check if inserted concurrently
      const { data: retryUser } = await this.client
        .from('users')
        .select('*')
        .eq('auth_user_id', authUserId)
        .maybeSingle();
      if (retryUser) return mapUser(retryUser);

      throw new Error(`Failed to create user: ${error?.message}`);
    }

    return mapUser(created);
  }

  /**
   * Somebody who changed their address still has the old one in this table, and a new person with
   * that address could not be saved. The old row gets the address that its own account has now. It
   * is never given to the new person. True if the address is free afterwards.
   */
  private async releaseEmail(authUserId: string, email: string): Promise<boolean> {
    const { data: holder } = await this.client
      .from('users')
      .select('id, auth_user_id')
      .eq('email', email)
      .maybeSingle();
    if (!holder || holder.auth_user_id === authUserId) return false;
    const account = await this.client.auth.admin.getUserById(holder.auth_user_id);
    const current = account.data?.user?.email;
    if (account.error || !current || current.toLowerCase() === email.toLowerCase()) return false;
    const { error } = await this.client
      .from('users')
      .update({ email: current, updated_at: new Date().toISOString() })
      .eq('id', holder.id);
    return !error;
  }

  public async createProject(
    authUserId: string,
    email: string,
    input: CreateProjectInput
  ): Promise<{ project: Project; member: ProjectMember }> {
    const user = await this.getOrCreateUser(authUserId, email);
    const now = new Date().toISOString();
    const joinCode = newJoinCode();

    const projectId = generateUUID();
    const newProject = {
      id: projectId,
      owner_id: user.id,
      name: input.name,
      description: input.description ?? null,
      join_code: joinCode,
      created_at: now,
      updated_at: now,
    };

    const created = await this.client.from('projects').insert(newProject).select('*').single();
    const projectRow = created.data;

    if (this.tableMissing(created.error)) {
      return this.fallback.createProject(authUserId, email, input);
    }

    try {
      assertWritten('create project', created);
    } catch (err) {
      // Without an answer, the project may exist. Nobody knows its ID, so nobody can use it.
      if (err instanceof WriteError && err.outcome === 'unknown')
        await this.discardProject(projectId);
      throw err;
    }

    const newMember = {
      project_id: projectRow.id,
      user_id: user.id,
      role: 'owner',
      created_at: now,
      updated_at: now,
    };

    const owner = await this.client.from('project_members').insert(newMember).select('*').single();
    const memberRow = owner.data;

    if (this.tableMissing(owner.error)) {
      return this.fallback.createProject(authUserId, email, input);
    }

    if (owner.error) {
      await this.discardProject(projectRow.id);
      assertWritten('add project owner', owner);
    }

    // Counted after saving. So of several requests at the same time, no more than allowed remain.
    const owned = await this.client.from('projects').select('id').eq('owner_id', user.id);
    if (owned.error || owned.data.length > MAX_OWNED_PROJECTS) {
      await this.discardProject(projectRow.id);
      assertQueryAvailable('count projects', owned.error);
      throw tooManyProjects();
    }

    const project = mapProject(projectRow);

    if (input.repoUrl) {
      const parsedRepo = parseRepoUrl(input.repoUrl);
      const repository = await this.client
        .from('repositories')
        .insert({
          project_id: projectRow.id,
          provider: parsedRepo.provider,
          owner_name: parsedRepo.ownerName,
          repo_name: parsedRepo.repoName,
          clone_url: parsedRepo.cloneUrl,
          created_at: now,
          updated_at: now,
        })
        .select('*')
        .single();

      if (this.tableMissing(repository.error)) {
        // Fallback if repositories table is not migrated yet
        project.repository = {
          id: generateUUID(),
          projectId: projectRow.id,
          provider: parsedRepo.provider,
          ownerName: parsedRepo.ownerName,
          repoName: parsedRepo.repoName,
          cloneUrl: parsedRepo.cloneUrl,
          createdAt: now,
          updatedAt: now,
        };
      } else if (repository.error) {
        await this.discardProject(projectRow.id);
        assertWritten('save project repository', repository);
      } else {
        project.repository = mapRepository(repository.data);
      }
    }

    return {
      project,
      member: mapMember(memberRow),
    };
  }

  /** Removes a project that was only partly created, so that a retry does not add a second one. */
  private async discardProject(projectId: string): Promise<void> {
    const { error } = await this.client.from('projects').delete().eq('id', projectId);
    if (!error) return;
    console.error('[database] A partly created project was not removed', { code: error.code });
    throw new WriteError(
      'partial',
      'The project could not be created completely, and a part of it may remain.'
    );
  }

  public async getProject(projectId: string, authUserId: string): Promise<GetProjectResult> {
    if (!isValidUuid(projectId)) {
      return { status: 'invalid_id' };
    }

    // High-performance single-roundtrip join via PostgREST
    const { data: projectRow, error: pErr } = await this.client
      .from('projects')
      .select(
        `
        *,
        project_members (*),
        workspaces (*),
        repositories (*)
      `
      )
      .eq('id', projectId)
      .maybeSingle();

    if (this.tableMissing(pErr)) {
      return this.fallback.getProject(projectId, authUserId);
    }
    assertQueryAvailable('read project', pErr);

    if (!projectRow) {
      return { status: 'not_found' };
    }

    const { data: userRow, error: uErr } = await this.client
      .from('users')
      .select('id')
      .eq('auth_user_id', authUserId)
      .maybeSingle();
    assertQueryAvailable('find user', uErr);

    if (!userRow) {
      return { status: 'forbidden' };
    }

    const members: ProjectMember[] = (projectRow.project_members || []).map(mapMember);
    const currentMember = members.find((m) => m.userId === userRow.id);

    if (!currentMember) {
      return { status: 'forbidden' };
    }

    const workspaces = inOpeningOrder(
      projectRow.id,
      (projectRow.workspaces || []).map(mapWorkspace)
    );

    return {
      status: 'ok',
      project: mapProject(projectRow),
      role: currentMember.role,
      members,
      workspaces,
    };
  }

  public async listUserProjects(authUserId: string, email?: string): Promise<ListedProject[]> {
    const { data: userRow, error: uErr } = await this.client
      .from('users')
      .select('id')
      .eq('auth_user_id', authUserId)
      .maybeSingle();

    if (this.tableMissing(uErr)) {
      return this.fallback.listUserProjects(authUserId, email);
    }
    assertQueryAvailable('find user', uErr);

    let userId = userRow?.id;
    if (!userId) {
      if (email) {
        const newUser = await this.getOrCreateUser(authUserId, email);
        userId = newUser.id;
      } else {
        return [];
      }
    }

    const { data: memberRows, error: mErr } = await this.client
      .from('project_members')
      .select(
        `
        project_id,
        role,
        projects (*, repositories (*), workspaces (*))
      `
      )
      .eq('user_id', userId);

    if (this.tableMissing(mErr)) {
      return this.fallback.listUserProjects(authUserId, email);
    }
    assertQueryAvailable('list projects', mErr);

    if (!memberRows) {
      return [];
    }

    const result: ListedProject[] = [];
    for (const row of memberRows) {
      if (row.projects) {
        const rawProject = row.projects as any;
        const project = mapProject(rawProject);
        const workspaces = inOpeningOrder(
          project.id,
          Array.isArray(rawProject.workspaces) ? rawProject.workspaces.map(mapWorkspace) : []
        );
        result.push({
          ...project,
          role: row.role as ProjectMemberRole | undefined,
          workspaceCount: workspaces.length,
          activeWorkspaceId: workspaces[0]?.id,
        });
      }
    }
    return result;
  }

  public async createWorkspace(
    projectId: string,
    authUserId: string,
    input: CreateWorkspaceInput
  ): Promise<CreateWorkspaceResult> {
    if (!isValidUuid(projectId)) {
      return { status: 'invalid_id' };
    }

    const { data: projectRow, error: pErr } = await this.client
      .from('projects')
      .select('id, owner_id')
      .eq('id', projectId)
      .maybeSingle();

    if (this.tableMissing(pErr)) {
      return this.fallback.createWorkspace(projectId, authUserId, input);
    }
    assertQueryAvailable('read project', pErr);

    if (!projectRow) {
      return { status: 'not_found' };
    }

    const { data: userRow, error: uErr } = await this.client
      .from('users')
      .select('id')
      .eq('auth_user_id', authUserId)
      .maybeSingle();
    assertQueryAvailable('find user', uErr);

    if (!userRow) {
      return { status: 'forbidden', message: 'User is not a member of this project' };
    }

    const { data: memberRow, error: mErr } = await this.client
      .from('project_members')
      .select('role')
      .eq('project_id', projectId)
      .eq('user_id', userRow.id)
      .maybeSingle();
    assertQueryAvailable('read project membership', mErr);

    if (!memberRow) {
      return { status: 'forbidden', message: 'User is not a member of this project' };
    }

    if (memberRow.role === 'viewer') {
      return { status: 'forbidden', message: 'Viewer role cannot create workspaces' };
    }

    const existing = await this.readWorkspaces(projectRow.id);
    if (!existing) return this.fallback.createWorkspace(projectId, authUserId, input);
    if (input.onlyIfNone && existing.length)
      return { status: 'ok', workspace: existing[0], created: false };

    const now = new Date().toISOString();
    const insert = (id?: string) =>
      this.client
        .from('workspaces')
        .insert({
          ...(id ? { id } : {}),
          project_id: projectRow.id,
          name: input.name,
          active_branch: input.activeBranch || 'main',
          created_at: now,
          updated_at: now,
        })
        .select('*')
        .single();

    // Another ID is used only after a saved workspace was seen. So the first one that is saved
    // always has the fixed ID, and the database refuses a second one (BUG-049).
    let answer = await insert(existing.length ? undefined : firstWorkspaceId(projectRow.id));
    if (!existing.length && answer.error?.code === '23505') {
      // Somebody else saved the first workspace since the list was read.
      if (input.onlyIfNone) {
        const [first] = (await this.readWorkspaces(projectRow.id)) ?? [];
        if (!first) throw new WriteError('not_saved');
        return { status: 'ok', workspace: first, created: false };
      }
      answer = await insert();
    }

    const { data: wsData, error: wsErr } = answer;
    if (this.tableMissing(wsErr)) {
      return this.fallback.createWorkspace(projectId, authUserId, input);
    }

    if (wsErr || !wsData) {
      throw new Error(`Failed to create workspace: ${wsErr?.message}`);
    }

    // Counted after saving, like the projects.
    const owned = await this.countOwnedWorkspaces(projectRow.owner_id);
    if (owned.error || owned.count > MAX_OWNED_WORKSPACES) {
      const removed = await this.client.from('workspaces').delete().eq('id', wsData.id);
      if (removed.error)
        throw new WriteError('partial', 'A workspace above the limit was not removed again.');
      assertQueryAvailable('count workspaces', owned.error);
      throw tooManyWorkspaces();
    }

    return { status: 'ok', workspace: mapWorkspace(wsData), created: true };
  }

  private async countOwnedWorkspaces(ownerId: string) {
    const projects = await this.client.from('projects').select('id').eq('owner_id', ownerId);
    if (projects.error) return { count: 0, error: projects.error };
    const workspaces = await this.client
      .from('workspaces')
      .select('id')
      .in(
        'project_id',
        projects.data.map(({ id }) => id)
      );
    return { count: workspaces.data?.length ?? 0, error: workspaces.error };
  }

  /** All workspaces of a project in opening order, or null if the table does not exist. */
  private async readWorkspaces(projectId: string): Promise<Workspace[] | null> {
    const { data, error } = await this.client
      .from('workspaces')
      .select('*')
      .eq('project_id', projectId)
      .order('created_at')
      .order('id');
    if (this.tableMissing(error)) return null;
    // An empty list lets a workspace be created, so a failure must not look like one.
    assertQueryAvailable('list workspaces', error);
    return inOpeningOrder(projectId, (data ?? []).map(mapWorkspace));
  }

  public async listWorkspaces(
    projectId: string,
    authUserId: string
  ): Promise<ListWorkspacesResult> {
    if (!isValidUuid(projectId)) {
      return { status: 'invalid_id' };
    }

    const { data: projectRow, error: pErr } = await this.client
      .from('projects')
      .select('id')
      .eq('id', projectId)
      .maybeSingle();

    if (this.tableMissing(pErr)) {
      return this.fallback.listWorkspaces(projectId, authUserId);
    }
    assertQueryAvailable('read project', pErr);

    if (!projectRow) {
      return { status: 'not_found' };
    }

    const { data: userRow, error: uErr } = await this.client
      .from('users')
      .select('id')
      .eq('auth_user_id', authUserId)
      .maybeSingle();
    assertQueryAvailable('find user', uErr);

    if (!userRow) {
      return { status: 'forbidden' };
    }

    const { data: memberRow, error: mErr } = await this.client
      .from('project_members')
      .select('role')
      .eq('project_id', projectId)
      .eq('user_id', userRow.id)
      .maybeSingle();
    assertQueryAvailable('read project membership', mErr);

    if (!memberRow) {
      return { status: 'forbidden' };
    }

    const workspaces = await this.readWorkspaces(projectRow.id);
    if (!workspaces) return this.fallback.listWorkspaces(projectId, authUserId);
    return { status: 'ok', workspaces };
  }

  public async checkWorkspaceMembership(
    requestedId: string,
    authUserId: string
  ): Promise<WorkspaceMembershipResult> {
    const workspaceId = canonicalWorkspaceId(requestedId);
    if (!workspaceId) {
      return { status: 'invalid_id' };
    }

    const { data: wsRow, error: wsErr } = await this.client
      .from('workspaces')
      .select('id, project_id')
      .eq('id', workspaceId)
      .maybeSingle();

    if (this.tableMissing(wsErr)) {
      return this.fallbackMembership(workspaceId, authUserId);
    }

    assertQueryAvailable('read workspace', wsErr);

    if (!wsRow) {
      return { status: 'not_found' };
    }

    const { data: userRow, error: uErr } = await this.client
      .from('users')
      .select('id')
      .eq('auth_user_id', authUserId)
      .maybeSingle();

    if (this.tableMissing(uErr)) {
      return this.fallbackMembership(workspaceId, authUserId);
    }

    assertQueryAvailable('find user', uErr);

    if (!userRow) {
      return { status: 'forbidden' };
    }

    const { data: memberRow, error: mErr } = await this.client
      .from('project_members')
      .select('role')
      .eq('project_id', wsRow.project_id)
      .eq('user_id', userRow.id)
      .maybeSingle();

    if (this.tableMissing(mErr)) {
      return this.fallbackMembership(workspaceId, authUserId);
    }

    assertQueryAvailable('read project membership', mErr);

    if (!memberRow) {
      return { status: 'forbidden' };
    }

    return {
      status: 'ok',
      projectId: wsRow.project_id,
      workspaceId,
      role: memberRow.role as ProjectMemberRole,
    };
  }

  public async getWorkspaceRoles(
    requestedId: string,
    authUserIds: string[],
    signal?: AbortSignal
  ): Promise<Map<string, ProjectMemberRole>> {
    const roles = new Map<string, ProjectMemberRole>();
    const workspaceId = canonicalWorkspaceId(requestedId);
    if (!workspaceId || authUserIds.length === 0) return roles;

    let query = this.client
      .from('project_members')
      .select('role, users!inner(auth_user_id), projects!inner(workspaces!inner(id))')
      .eq('projects.workspaces.id', workspaceId)
      .in('users.auth_user_id', authUserIds)
      // The room has its own deadline. The client's retries would outlast it.
      .retry(false);
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query;

    if (this.tableMissing(error)) {
      for (const userId of authUserIds) {
        const member = await this.fallbackMembership(workspaceId, userId);
        if (member.status === 'ok') roles.set(userId, member.role);
      }
      return roles;
    }
    assertQueryAvailable('read workspace roles', error);

    // Check each row again, so a filter that did not apply can only deny access.
    const one = (value: any) => (Array.isArray(value) ? value[0] : value);
    for (const row of (data ?? []) as any[]) {
      const userId = one(row.users)?.auth_user_id;
      const role = ProjectMemberRoleSchema.safeParse(row.role);
      const inWorkspace = [one(row.projects)?.workspaces]
        .flat()
        .some((workspace) => canonicalWorkspaceId(workspace?.id) === workspaceId);
      if (role.success && inWorkspace && authUserIds.includes(userId)) roles.set(userId, role.data);
    }
    return roles;
  }

  public async getWorkspaceOwner(
    requestedId: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const workspaceId = canonicalWorkspaceId(requestedId);
    if (!workspaceId) return null;
    let query = this.client
      .from('workspaces')
      .select('projects!inner(owner_id)')
      .eq('id', workspaceId)
      .retry(false);
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query.maybeSingle();
    if (this.tableMissing(error)) return this.fallback.getWorkspaceOwner(workspaceId);
    assertQueryAvailable('read workspace owner', error);
    const project: any = data?.projects;
    return (Array.isArray(project) ? project[0] : project)?.owner_id ?? null;
  }

  public async updateWorkspaceBranch(requestedId: string, branchName: string): Promise<void> {
    const workspaceId = canonicalWorkspaceId(requestedId);
    if (!workspaceId) throw new WriteError('refused');

    const answer = await this.client
      .from('workspaces')
      .update({ active_branch: branchName, updated_at: new Date().toISOString() })
      .eq('id', workspaceId)
      .select('id');

    if (this.tableMissing(answer.error)) {
      return this.fallback.updateWorkspaceBranch(workspaceId, branchName);
    }
    assertWritten('save branch name', answer);
    if (!answer.data?.length) throw new WriteError('conflict', 'The workspace no longer exists.');
  }

  public async addMember(
    projectId: string,
    authUserId: string,
    email: string,
    role: ProjectMemberRole
  ): Promise<ProjectMember> {
    const user = await this.getOrCreateUser(authUserId, email);
    const now = new Date().toISOString();
    const memberRow = {
      project_id: projectId,
      user_id: user.id,
      role,
      created_at: now,
      updated_at: now,
    };

    const { data: createdMember, error: mErr } = await this.client
      .from('project_members')
      .upsert(memberRow, { onConflict: 'project_id,user_id' })
      .select('*')
      .single();

    if (this.tableMissing(mErr)) {
      return this.fallback.addMember(projectId, authUserId, email, role);
    }

    if (mErr || !createdMember) {
      throw new Error(`Failed to add member: ${mErr?.message}`);
    }

    return mapMember(createdMember);
  }

  public async joinProjectByCode(
    joinCode: string,
    authUserId: string,
    email: string
  ): Promise<JoinProjectResult> {
    const { data: projectRow, error: pErr } = await this.client
      .from('projects')
      .select('*')
      .eq('join_code', joinCode)
      .maybeSingle();

    if (this.tableMissing(pErr)) {
      return this.fallback.joinProjectByCode(joinCode, authUserId, email);
    }
    assertQueryAvailable('find project by join code', pErr);

    if (!projectRow) {
      return { status: 'not_found' };
    }

    const user = await this.getOrCreateUser(authUserId, email);

    const { data: existingMember, error: existingErr } = await this.client
      .from('project_members')
      .select('*')
      .eq('project_id', projectRow.id)
      .eq('user_id', user.id)
      .maybeSingle();
    assertQueryAvailable('read project membership', existingErr);

    if (existingMember) {
      return { status: 'already_member' };
    }

    const now = new Date().toISOString();
    const memberRow = {
      project_id: projectRow.id,
      user_id: user.id,
      role: 'editor',
      created_at: now,
      updated_at: now,
    };

    const {
      data: createdMember,
      error: mErr,
      status: mStatus,
    } = await this.client.from('project_members').insert(memberRow).select('*').single();

    if (this.tableMissing(mErr)) {
      return this.fallback.joinProjectByCode(joinCode, authUserId, email);
    }

    // A second click, or a repeated request, already added this person.
    if (mErr?.code === '23505') return { status: 'already_member' };
    assertWritten('join project', { error: mErr, status: mStatus });
    if (!createdMember) throw new WriteError('unknown');

    // A removal replaces the code before it deletes the member. If the code is no longer valid now,
    // this may be the removed person with a request that began before, so the join is undone.
    const { data: valid, error: validErr } = await this.client
      .from('projects')
      .select('id')
      .eq('id', projectRow.id)
      .eq('join_code', joinCode)
      .maybeSingle();
    if (validErr || !valid) {
      const undone = await this.client.from('project_members').delete().eq('id', createdMember.id);
      assertWritten('undo joining with a replaced code', undone);
      assertQueryAvailable('confirm join code', validErr);
      return { status: 'not_found' };
    }

    return {
      status: 'ok',
      project: mapProject(projectRow),
      member: mapMember(createdMember),
    };
  }

  /** The members from one database snapshot, or null if the table does not exist. */
  private async readMembers(projectId: string): Promise<MemberRecord[] | null> {
    const { data, error } = await this.client
      .from('project_members')
      .select('id, role, created_at, users!inner(auth_user_id, email, display_name)')
      .eq('project_id', projectId)
      .order('created_at');
    if (this.tableMissing(error)) return null;
    assertQueryAvailable('read project members', error);
    return ((data ?? []) as any[]).map((row) => {
      const user = Array.isArray(row.users) ? row.users[0] : row.users;
      return {
        id: row.id,
        role: row.role,
        authUserId: user.auth_user_id,
        email: user.email,
        displayName: user.display_name ?? undefined,
      };
    });
  }

  public async listMembers(projectId: string, authUserId: string): Promise<ListMembersResult> {
    if (!isValidUuid(projectId)) return { status: 'invalid_id' };
    const members = await this.readMembers(projectId);
    if (!members) return this.fallback.listMembers(projectId, authUserId);
    return summarizeMembers(members, authUserId);
  }

  public async changeMemberRole(
    projectId: string,
    authUserId: string,
    memberId: string,
    role: AssignableRole
  ): Promise<ChangeMemberResult> {
    if (!isValidUuid(projectId) || !isValidUuid(memberId)) return { status: 'invalid_id' };
    const members = await this.readMembers(projectId);
    if (!members) return this.fallback.changeMemberRole(projectId, authUserId, memberId, role);
    const member = changeableMember(members, authUserId, memberId);
    if (typeof member === 'string') return { status: member };

    const answer = await this.client
      .from('project_members')
      .update({ role, updated_at: new Date().toISOString() })
      .eq('id', member.id)
      .eq('project_id', projectId)
      // The database decides again, so an owner stays one whatever was read before.
      .in('role', AssignableRoleSchema.options)
      .select('id');
    assertWritten('change member role', answer);
    if (!answer.data?.length) return { status: 'not_found' };
    return { status: 'ok', ...(await this.affected(projectId, member)) };
  }

  /** Returns null if the project is gone. */
  private async saveNewJoinCode(projectId: string): Promise<string | null> {
    const joinCode = newJoinCode();
    const replaced = await this.client
      .from('projects')
      .update({ join_code: joinCode, updated_at: new Date().toISOString() })
      .eq('id', projectId)
      .select('id');
    assertWritten('replace join code', replaced);
    return replaced.data?.length ? joinCode : null;
  }

  public async replaceJoinCode(
    projectId: string,
    authUserId: string
  ): Promise<ReplaceJoinCodeResult> {
    if (!isValidUuid(projectId)) return { status: 'invalid_id' };
    const members = await this.readMembers(projectId);
    if (!members) return this.fallback.replaceJoinCode(projectId, authUserId);
    if (!isOwner(members, authUserId)) return { status: 'forbidden' };
    const joinCode = await this.saveNewJoinCode(projectId);
    return joinCode ? { status: 'ok', joinCode } : { status: 'forbidden' };
  }

  public async removeMember(
    projectId: string,
    authUserId: string,
    memberId: string
  ): Promise<ChangeMemberResult> {
    if (!isValidUuid(projectId) || !isValidUuid(memberId)) return { status: 'invalid_id' };
    const members = await this.readMembers(projectId);
    if (!members) return this.fallback.removeMember(projectId, authUserId, memberId);
    const member = changeableMember(members, authUserId, memberId);
    if (typeof member === 'string') return { status: member };

    // The code comes first. If the removal then fails, nobody lost or gained access. The other way
    // round, the removed person could join again with the code that they know.
    const joinCode = await this.saveNewJoinCode(projectId);
    if (!joinCode) return { status: 'not_found' };

    const removed = await this.client
      .from('project_members')
      .delete()
      .eq('id', member.id)
      .eq('project_id', projectId)
      .in('role', AssignableRoleSchema.options)
      .select('id');
    assertWritten('remove member', removed);
    if (!removed.data?.length) return { status: 'not_found' };
    return { status: 'ok', ...(await this.affected(projectId, member)), joinCode };
  }

  /** The change is already saved, so a failure here must not be reported as a failed change. */
  private async affected(projectId: string, { authUserId }: MemberRecord) {
    const workspaces = await this.readWorkspaces(projectId).catch(() => null);
    return { authUserId, workspaceIds: (workspaces ?? []).map(({ id }) => id) };
  }
}

// ---------------------------------------------------------------------------
// Implementation 2: In-Memory Service (Offline Vitest Tests & Fallback)
// ---------------------------------------------------------------------------

export class InMemoryProjectService implements IProjectService {
  private users: Map<string, User> = new Map();
  private userAuthMap: Map<string, string> = new Map();
  private projects: Map<string, Project> = new Map();
  private projectMembers: Map<string, ProjectMember> = new Map();
  private workspaces: Map<string, Workspace> = new Map();
  private repositories: Map<string, Repository> = new Map();

  public reset(): void {
    this.users.clear();
    this.userAuthMap.clear();
    this.projects.clear();
    this.projectMembers.clear();
    this.workspaces.clear();
    this.repositories.clear();
  }

  public async getOrCreateUser(authUserId: string, email: string): Promise<User> {
    const userId = this.userAuthMap.get(authUserId);
    if (userId && this.users.has(userId)) {
      return this.users.get(userId)!;
    }

    const now = new Date().toISOString();
    const newUser: User = {
      id: generateUUID(),
      authUserId,
      email,
      displayName: email.split('@')[0],
      createdAt: now,
      updatedAt: now,
    };

    this.users.set(newUser.id, newUser);
    this.userAuthMap.set(authUserId, newUser.id);
    return newUser;
  }

  public async createProject(
    authUserId: string,
    email: string,
    input: CreateProjectInput
  ): Promise<{ project: Project; member: ProjectMember }> {
    const user = await this.getOrCreateUser(authUserId, email);
    const owned = [...this.projects.values()].filter(({ ownerId }) => ownerId === user.id);
    if (owned.length >= MAX_OWNED_PROJECTS) throw tooManyProjects();
    const now = new Date().toISOString();
    const joinCode = newJoinCode();

    const project: Project = {
      id: generateUUID(),
      ownerId: user.id,
      name: input.name,
      description: input.description,
      joinCode,
      createdAt: now,
      updatedAt: now,
    };

    if (input.repoUrl) {
      const parsedRepo = parseRepoUrl(input.repoUrl);
      const repo: Repository = {
        id: generateUUID(),
        projectId: project.id,
        provider: parsedRepo.provider,
        ownerName: parsedRepo.ownerName,
        repoName: parsedRepo.repoName,
        cloneUrl: parsedRepo.cloneUrl,
        createdAt: now,
        updatedAt: now,
      };
      this.repositories.set(project.id, repo);
      project.repository = repo;
    }

    const member: ProjectMember = {
      id: generateUUID(),
      projectId: project.id,
      userId: user.id,
      role: 'owner',
      createdAt: now,
      updatedAt: now,
    };

    this.projects.set(project.id, project);
    this.projectMembers.set(`${project.id}:${user.id}`, member);

    return { project, member };
  }

  public async getProject(projectId: string, authUserId: string): Promise<GetProjectResult> {
    if (!isValidUuid(projectId)) {
      return { status: 'invalid_id' };
    }

    const project = this.projects.get(projectId);
    if (!project) {
      return { status: 'not_found' };
    }

    const userId = this.userAuthMap.get(authUserId);
    if (!userId) {
      return { status: 'forbidden' };
    }

    const memberKey = `${projectId}:${userId}`;
    const currentMember = this.projectMembers.get(memberKey);
    if (!currentMember) {
      return { status: 'forbidden' };
    }

    const members: ProjectMember[] = [];
    for (const [key, mem] of this.projectMembers.entries()) {
      if (key.startsWith(`${projectId}:`)) {
        members.push(mem);
      }
    }

    const workspaces = this.workspacesOf(projectId);

    return {
      status: 'ok',
      project,
      role: currentMember.role,
      members,
      workspaces,
    };
  }

  public async listUserProjects(authUserId: string, email?: string): Promise<ListedProject[]> {
    const userId = this.userAuthMap.get(authUserId);
    if (!userId) {
      if (email) {
        await this.getOrCreateUser(authUserId, email);
      } else {
        return [];
      }
    }

    const currentUserId = this.userAuthMap.get(authUserId);
    if (!currentUserId) return [];

    const accessibleMemberships = new Map<string, ProjectMemberRole>();
    for (const [key, mem] of this.projectMembers.entries()) {
      const parts = key.split(':');
      if (parts[1] === currentUserId) {
        accessibleMemberships.set(mem.projectId, mem.role);
      }
    }

    const result: ListedProject[] = [];
    for (const [projectId, role] of accessibleMemberships.entries()) {
      const proj = this.projects.get(projectId);
      if (proj) {
        const projectWorkspaces = this.workspacesOf(projectId);
        result.push({
          ...proj,
          role,
          workspaceCount: projectWorkspaces.length,
          activeWorkspaceId: projectWorkspaces[0]?.id,
        });
      }
    }

    return result;
  }

  public async createWorkspace(
    projectId: string,
    authUserId: string,
    input: CreateWorkspaceInput
  ): Promise<CreateWorkspaceResult> {
    if (!isValidUuid(projectId)) {
      return { status: 'invalid_id' };
    }

    const project = this.projects.get(projectId);
    if (!project) {
      return { status: 'not_found' };
    }

    const userId = this.userAuthMap.get(authUserId);
    if (!userId) {
      return { status: 'forbidden', message: 'User is not a member of this project' };
    }

    const memberKey = `${projectId}:${userId}`;
    const currentMember = this.projectMembers.get(memberKey);
    if (!currentMember) {
      return { status: 'forbidden', message: 'User is not a member of this project' };
    }

    if (currentMember.role === 'viewer') {
      return { status: 'forbidden', message: 'Viewer role cannot create workspaces' };
    }

    const existing = this.workspacesOf(projectId);
    if (input.onlyIfNone && existing.length)
      return { status: 'ok', workspace: existing[0], created: false };
    const owned = [...this.workspaces.values()].filter(
      (workspace) => this.projects.get(workspace.projectId)?.ownerId === project.ownerId
    );
    if (owned.length >= MAX_OWNED_WORKSPACES) throw tooManyWorkspaces();

    const now = new Date().toISOString();
    const workspace: Workspace = {
      id: existing.length ? generateUUID() : firstWorkspaceId(projectId),
      projectId,
      name: input.name,
      activeBranch: input.activeBranch || 'main',
      createdAt: now,
      updatedAt: now,
    };

    this.workspaces.set(workspace.id, workspace);
    return { status: 'ok', workspace, created: true };
  }

  private workspacesOf(projectId: string): Workspace[] {
    return inOpeningOrder(
      projectId,
      Array.from(this.workspaces.values()).filter((ws) => ws.projectId === projectId)
    );
  }

  public async listWorkspaces(
    projectId: string,
    authUserId: string
  ): Promise<ListWorkspacesResult> {
    if (!isValidUuid(projectId)) {
      return { status: 'invalid_id' };
    }

    const project = this.projects.get(projectId);
    if (!project) {
      return { status: 'not_found' };
    }

    const userId = this.userAuthMap.get(authUserId);
    if (!userId) {
      return { status: 'forbidden' };
    }

    const memberKey = `${projectId}:${userId}`;
    const currentMember = this.projectMembers.get(memberKey);
    if (!currentMember) {
      return { status: 'forbidden' };
    }

    return { status: 'ok', workspaces: this.workspacesOf(projectId) };
  }

  public async checkWorkspaceMembership(
    requestedId: string,
    authUserId: string
  ): Promise<WorkspaceMembershipResult> {
    const workspaceId = canonicalWorkspaceId(requestedId);
    if (!workspaceId) {
      return { status: 'invalid_id' };
    }

    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) {
      return { status: 'not_found' };
    }

    const userId = this.userAuthMap.get(authUserId);
    if (!userId) {
      return { status: 'forbidden' };
    }

    const member = this.projectMembers.get(`${workspace.projectId}:${userId}`);
    if (!member) {
      return { status: 'forbidden' };
    }

    return {
      status: 'ok',
      projectId: workspace.projectId,
      workspaceId,
      role: member.role,
    };
  }

  public async getWorkspaceRoles(
    workspaceId: string,
    authUserIds: string[]
  ): Promise<Map<string, ProjectMemberRole>> {
    const roles = new Map<string, ProjectMemberRole>();
    for (const userId of authUserIds) {
      const member = await this.checkWorkspaceMembership(workspaceId, userId);
      if (member.status === 'ok') roles.set(userId, member.role);
    }
    return roles;
  }

  public async getWorkspaceOwner(workspaceId: string): Promise<string | null> {
    const workspace = this.workspaces.get(workspaceId);
    return (workspace && this.projects.get(workspace.projectId)?.ownerId) ?? null;
  }

  public async updateWorkspaceBranch(workspaceId: string, branchName: string): Promise<void> {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) throw new WriteError('conflict', 'The workspace no longer exists.');
    workspace.activeBranch = branchName;
    workspace.updatedAt = new Date().toISOString();
  }

  public async addMember(
    projectId: string,
    authUserId: string,
    email: string,
    role: ProjectMemberRole
  ): Promise<ProjectMember> {
    const user = await this.getOrCreateUser(authUserId, email);
    const now = new Date().toISOString();
    const member: ProjectMember = {
      id: generateUUID(),
      projectId,
      userId: user.id,
      role,
      createdAt: now,
      updatedAt: now,
    };
    this.projectMembers.set(`${projectId}:${user.id}`, member);
    return member;
  }

  public async joinProjectByCode(
    joinCode: string,
    authUserId: string,
    email: string
  ): Promise<JoinProjectResult> {
    let targetProject: Project | null = null;
    for (const proj of this.projects.values()) {
      if (proj.joinCode === joinCode) {
        targetProject = proj;
        break;
      }
    }

    if (!targetProject) {
      return { status: 'not_found' };
    }

    const user = await this.getOrCreateUser(authUserId, email);
    const memberKey = `${targetProject.id}:${user.id}`;
    if (this.projectMembers.has(memberKey)) {
      return { status: 'already_member' };
    }

    const now = new Date().toISOString();
    const member: ProjectMember = {
      id: generateUUID(),
      projectId: targetProject.id,
      userId: user.id,
      role: 'editor',
      createdAt: now,
      updatedAt: now,
    };
    this.projectMembers.set(memberKey, member);

    return { status: 'ok', project: targetProject, member };
  }

  private membersOf(projectId: string): MemberRecord[] {
    return Array.from(this.projectMembers.values())
      .filter((member) => member.projectId === projectId)
      .map(({ id, role, userId }) => {
        const { authUserId, email, displayName } = this.users.get(userId)!;
        return { id, role, authUserId, email, displayName };
      });
  }

  private affected(projectId: string, { authUserId }: MemberRecord) {
    return { authUserId, workspaceIds: this.workspacesOf(projectId).map(({ id }) => id) };
  }

  public async listMembers(projectId: string, authUserId: string): Promise<ListMembersResult> {
    if (!isValidUuid(projectId)) return { status: 'invalid_id' };
    return summarizeMembers(this.membersOf(projectId), authUserId);
  }

  public async changeMemberRole(
    projectId: string,
    authUserId: string,
    memberId: string,
    role: AssignableRole
  ): Promise<ChangeMemberResult> {
    if (!isValidUuid(projectId) || !isValidUuid(memberId)) return { status: 'invalid_id' };
    const member = changeableMember(this.membersOf(projectId), authUserId, memberId);
    if (typeof member === 'string') return { status: member };
    const stored = [...this.projectMembers.values()].find(({ id }) => id === member.id)!;
    stored.role = role;
    stored.updatedAt = new Date().toISOString();
    return { status: 'ok', ...this.affected(projectId, member) };
  }

  public async replaceJoinCode(
    projectId: string,
    authUserId: string
  ): Promise<ReplaceJoinCodeResult> {
    if (!isValidUuid(projectId)) return { status: 'invalid_id' };
    if (!isOwner(this.membersOf(projectId), authUserId)) return { status: 'forbidden' };
    const joinCode = newJoinCode();
    this.projects.get(projectId)!.joinCode = joinCode;
    return { status: 'ok', joinCode };
  }

  public async removeMember(
    projectId: string,
    authUserId: string,
    memberId: string
  ): Promise<ChangeMemberResult> {
    if (!isValidUuid(projectId) || !isValidUuid(memberId)) return { status: 'invalid_id' };
    const member = changeableMember(this.membersOf(projectId), authUserId, memberId);
    if (typeof member === 'string') return { status: member };
    const joinCode = newJoinCode();
    this.projects.get(projectId)!.joinCode = joinCode;
    for (const [key, { id }] of this.projectMembers)
      if (id === member.id) this.projectMembers.delete(key);
    return { status: 'ok', ...this.affected(projectId, member), joinCode };
  }
}

// ---------------------------------------------------------------------------
// Singleton & Factory resolution
// ---------------------------------------------------------------------------

export const inMemoryProjectService = new InMemoryProjectService();
export const projectService = inMemoryProjectService;

let cachedClient: SupabaseClient | null = null;
let cachedKey = '';

export function getProjectService(env?: Env['Bindings']): IProjectService {
  const supabaseUrl =
    env?.SUPABASE_URL || (typeof process !== 'undefined' ? process.env?.SUPABASE_URL : undefined);
  const serviceRoleKey =
    (env as any)?.SUPABASE_SERVICE_ROLE_KEY ||
    (typeof process !== 'undefined' ? process.env?.SUPABASE_SERVICE_ROLE_KEY : undefined);

  if (supabaseUrl && serviceRoleKey) {
    const keyPair = `${supabaseUrl}::${serviceRoleKey}`;
    if (!cachedClient || cachedKey !== keyPair) {
      cachedClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
        global: { fetch: databaseFetch },
      });
      cachedKey = keyPair;
    }
    return new SupabaseProjectService(cachedClient, env);
  }

  requireMemoryAllowed(env);
  return inMemoryProjectService;
}
