import { Hono, type Context } from 'hono';
import {
  CreateProjectSchema,
  JoinProjectSchema,
  UpdateProjectMemberSchema,
} from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import { getProjectService, type ChangeMemberResult } from '../services/projectService.js';
import { countJoinAttempt } from '../services/joinAttempts.js';
import { closeMemberSockets } from '../services/roomAccess.js';

export const projectRoutes = new Hono<Env>();

function projectForMember<T extends { joinCode?: string }>(project: T, role: string | undefined) {
  if (role === 'owner') return project;
  const { joinCode: _ownerInvite, ...visible } = project;
  return visible;
}

// GET /api/v1/projects - List user's projects
projectRoutes.get('/', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const authUser = c.get('authUser');
  const service = getProjectService(c.env);
  const projects = await service.listUserProjects(authUser.sub, authUser.email);
  return c.json({ projects: projects.map((project) => projectForMember(project, project.role)) });
});

// POST /api/v1/projects - Create project
projectRoutes.post('/', async (c) => {
  const authUser = c.get('authUser');
  let body: unknown;

  try {
    body = await c.req.json();
  } catch {
    return c.json(
      {
        error: 'Bad Request',
        message: 'Invalid JSON payload',
      },
      400
    );
  }

  const result = CreateProjectSchema.safeParse(body);
  if (!result.success) {
    return c.json(
      {
        error: 'Bad Request',
        message: result.error.issues[0]?.message || 'Validation failed',
        details: result.error.format(),
      },
      400
    );
  }

  const email = authUser.email || `${authUser.sub}@co-vibe.dev`;
  const service = getProjectService(c.env);
  const { project, member } = await service.createProject(authUser.sub, email, result.data);

  return c.json(
    {
      project,
      member,
    },
    201
  );
});

// GET /api/v1/projects/:id - Get project details with RBAC authorization check
projectRoutes.get('/:id', async (c) => {
  const authUser = c.get('authUser');
  const id = c.req.param('id');
  const service = getProjectService(c.env);

  const result = await service.getProject(id, authUser.sub);

  if (result.status === 'invalid_id') {
    return c.json(
      {
        error: 'Bad Request',
        message: 'Invalid UUID format',
      },
      400
    );
  }

  if (result.status === 'not_found') {
    return c.json(
      {
        error: 'Not Found',
        message: 'Project not found',
      },
      404
    );
  }

  if (result.status === 'forbidden') {
    return c.json(
      {
        error: 'Forbidden',
        message: 'User is not a member of this project',
      },
      403
    );
  }

  return c.json({
    project: projectForMember(result.project, result.role),
    role: result.role,
    members: result.members,
    workspaces: result.workspaces,
  });
});

// POST /api/v1/projects/join - Join a project using a collaboration code
projectRoutes.post('/join', async (c) => {
  const authUser = c.get('authUser');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Bad Request', message: 'Invalid JSON payload' }, 400);
  }

  const parseResult = JoinProjectSchema.safeParse(body);
  if (!parseResult.success) {
    return c.json(
      {
        error: 'Bad Request',
        message: parseResult.error.issues[0]?.message || 'Validation failed',
        details: parseResult.error.format(),
      },
      400
    );
  }

  const attempt = await countJoinAttempt(c, authUser.sub);
  if ('refusal' in attempt) return attempt.refusal;

  const service = getProjectService(c.env);
  const result = await service.joinProjectByCode(
    parseResult.data.joinCode,
    authUser.sub,
    authUser.email || `${authUser.sub}@co-vibe.dev`
  );

  if (result.status === 'not_found') {
    return c.json({ error: 'Not Found', message: 'Invalid or expired collaboration code' }, 404);
  }
  await attempt.giveBack();
  if (result.status === 'already_member') {
    return c.json({ error: 'Conflict', message: 'You are already a member of this project' }, 409);
  }

  return c.json(
    { project: projectForMember(result.project, result.member.role), member: result.member },
    201
  );
});

const MEMBER_ERRORS = {
  invalid_id: [400, 'Bad Request', 'Invalid UUID format'],
  forbidden: [403, 'Forbidden', 'Only the project owner can manage members'],
  not_found: [404, 'Not Found', 'This person is no longer a member of the project'],
  owner_protected: [409, 'Conflict', 'The project owner cannot be changed or removed'],
} as const;

/** The database already holds the change. Open pages of that person follow it right away. */
async function memberChanged(c: Context<Env>, result: ChangeMemberResult) {
  if (result.status !== 'ok') {
    const [status, error, message] = MEMBER_ERRORS[result.status];
    return c.json({ error, message }, status);
  }
  await closeMemberSockets(c.env, result.workspaceIds, result.authUserId);
  c.header('Cache-Control', 'private, no-store');
  return c.json({ ok: true, ...(result.joinCode ? { joinCode: result.joinCode } : {}) });
}

// GET /api/v1/projects/:id/members - Everybody with access, for any member
projectRoutes.get('/:id/members', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const service = getProjectService(c.env);
  const result = await service.listMembers(c.req.param('id'), c.get('authUser').sub);
  if (result.status === 'invalid_id')
    return c.json({ error: 'Bad Request', message: 'Invalid UUID format' }, 400);
  if (result.status === 'forbidden')
    return c.json({ error: 'Forbidden', message: 'User is not a member of this project' }, 403);
  return c.json({ members: result.members });
});

// POST /api/v1/projects/:id/join-code - The owner replaces the collaboration code
projectRoutes.post('/:id/join-code', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const service = getProjectService(c.env);
  const result = await service.replaceJoinCode(c.req.param('id'), c.get('authUser').sub);
  if (result.status === 'invalid_id')
    return c.json({ error: 'Bad Request', message: 'Invalid UUID format' }, 400);
  if (result.status === 'forbidden')
    return c.json(
      { error: 'Forbidden', message: 'Only the project owner can replace the collaboration code' },
      403
    );
  return c.json({ joinCode: result.joinCode });
});

// PATCH /api/v1/projects/:id/members/:memberId - The owner changes a role
projectRoutes.patch('/:id/members/:memberId', async (c) => {
  const input = UpdateProjectMemberSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success)
    return c.json({ error: 'Bad Request', message: 'The role must be editor or viewer' }, 400);
  const { id, memberId } = c.req.param();
  const service = getProjectService(c.env);
  return memberChanged(
    c,
    await service.changeMemberRole(id, c.get('authUser').sub, memberId, input.data.role)
  );
});

// DELETE /api/v1/projects/:id/members/:memberId - The owner removes a member
projectRoutes.delete('/:id/members/:memberId', async (c) => {
  const { id, memberId } = c.req.param();
  const service = getProjectService(c.env);
  return memberChanged(c, await service.removeMember(id, c.get('authUser').sub, memberId));
});
