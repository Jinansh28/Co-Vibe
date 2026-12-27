import path from 'node:path';
import { redactSecrets } from '@co-vibe/security';

/**
 * Keeps the files that the context is chosen from up to date. Otherwise a repair would show the
 * model the content from before its own changes.
 */
export function noteWrittenFile(
  files: Map<string, string>,
  tool: string,
  args: unknown,
  result: string
): void {
  if (tool.split(':').pop() !== 'write_file' || !result.startsWith('Successfully wrote')) return;
  const { path: name, content } = args as { path?: unknown; content?: unknown };
  if (typeof name !== 'string' || typeof content !== 'string' || path.isAbsolute(name)) return;
  files.set(path.posix.normalize(name.replace(/\\/g, '/')), redactSecrets(content));
}
