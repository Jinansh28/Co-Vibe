import { createHash } from 'node:crypto';
import type { Workspace } from '@co-vibe/shared';

/**
 * The ID of a project's first workspace: a UUID version 5 with the project as its namespace.
 *
 * It is always the same for one project, so the primary key of `workspaces` lets only one of
 * several simultaneous first visits create it (BUG-049). It is not a secret and grants nothing.
 * Nothing deletes a workspace alone today. A feature that does must also clear its room, because
 * the next first workspace of the project gets this ID again.
 */
export function firstWorkspaceId(projectId: string): string {
  const hash = createHash('sha1')
    .update(Buffer.from(projectId.replaceAll('-', ''), 'hex'))
    .update('first-workspace')
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  return hash.toString('hex', 0, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/**
 * The one order of a project's workspaces. Everybody opens the first of them, so every list must
 * use it. The first workspace leads by its ID, because the clocks of two Workers can differ.
 * Projects from before it existed have none, and keep the oldest one first.
 */
export function inOpeningOrder(projectId: string, workspaces: Workspace[]): Workspace[] {
  const first = firstWorkspaceId(projectId);
  const time = ({ createdAt }: Workspace) => Date.parse(createdAt) || 0;
  return [...workspaces].sort(
    (a, b) =>
      Number(b.id === first) - Number(a.id === first) || time(a) - time(b) || (a.id < b.id ? -1 : 1)
  );
}
