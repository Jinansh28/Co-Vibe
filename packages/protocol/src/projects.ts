import { z } from 'zod';
import { SafeRepoUrlSchema } from './runtime.js';

export const ProjectMemberRoleSchema = z.enum(['owner', 'editor', 'viewer']);
export type ProjectMemberRole = z.infer<typeof ProjectMemberRoleSchema>;

export const CreateProjectSchema = z.object({
  name: z.string().trim().min(1, 'Project name is required'),
  description: z.string().optional(),
  repoUrl: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    SafeRepoUrlSchema.optional()
  ),
});
export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;

export const CreateWorkspaceSchema = z.object({
  name: z.string().trim().min(1, 'Workspace name is required'),
  activeBranch: z.string().optional(),
  /** A first visit: if the project already has a workspace, answer with that one and add nothing. */
  onlyIfNone: z.boolean().optional(),
});
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceSchema>;

export const AddProjectMemberSchema = z.object({
  userId: z.guid(),
  role: ProjectMemberRoleSchema,
});
export type AddProjectMemberInput = z.infer<typeof AddProjectMemberSchema>;

/** An owner can give a member one of these roles. Ownership does not change this way. */
export const AssignableRoleSchema = ProjectMemberRoleSchema.exclude(['owner']);
export type AssignableRole = z.infer<typeof AssignableRoleSchema>;

export const UpdateProjectMemberSchema = z.object({ role: AssignableRoleSchema });

/** A person with access to a project, as other members see them. */
export const ProjectMemberSummarySchema = z.object({
  id: z.guid(),
  name: z.string(),
  role: ProjectMemberRoleSchema,
  isYou: z.boolean(),
  /** Only the owner receives it. */
  email: z.string().optional(),
});
export type ProjectMemberSummary = z.infer<typeof ProjectMemberSummarySchema>;

export const JoinProjectSchema = z.object({
  joinCode: z.string().trim().min(1, 'Join code is required'),
});
export type JoinProjectInput = z.infer<typeof JoinProjectSchema>;
