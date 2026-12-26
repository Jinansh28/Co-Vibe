import { parseDiff, type DiffHunk } from '@co-vibe/git/diffParser';
import type { AgentTaskProgressPayload } from '@co-vibe/protocol';

export type DiffData = NonNullable<AgentTaskProgressPayload['diffData']>;
export type ReviewStatus =
  | 'pending'
  | 'applying'
  | 'rejecting'
  | 'accepted'
  | 'rejected'
  | 'conflicted'
  /** Approved, but nobody can say yet whether the files have the change. */
  | 'unconfirmed'
  | 'apply_failed'
  | 'unavailable';

export interface ReviewContext {
  taskId?: string;
  taskTitle?: string;
  summary?: string;
  status?: ReviewStatus;
  message?: string;
  acceptedHunks?: string[];
  /** The server has the proposal, so it has to save the decision too. */
  saved?: boolean;
  /** It can be read but not decided here. */
  locked?: boolean;
}

export interface ReviewOutcome {
  changeSetId: string;
  status: 'accepted' | 'rejected' | 'conflicted' | 'unconfirmed' | 'apply_failed' | 'unavailable';
  message?: string;
  acceptedHunks?: string[];
  affectedFiles?: string[];
}

export interface ReviewSelection {
  filePath: string;
  hunkIds: string[];
}

export interface ReviewFile {
  path: string;
  oldPath: string;
  newPath: string;
  kind: 'modified' | 'added' | 'deleted' | 'renamed' | 'unavailable';
  original?: string;
  proposed?: string;
  hunks: DiffHunk[];
  additions?: number;
  removals?: number;
  unavailable?: string;
}

export interface ReviewModel {
  files: ReviewFile[];
  partial: boolean;
  hunkIds: string[];
  wholeAllowed: boolean;
}

function normalizedPath(path: string) {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

function textLines(content: string) {
  if (!content) return [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function sides(hunk: DiffHunk) {
  return {
    original: hunk.lines
      .filter((line) => line.startsWith(' ') || line.startsWith('-'))
      .map((line) => line.slice(1)),
    proposed: hunk.lines
      .filter((line) => line.startsWith(' ') || line.startsWith('+'))
      .map((line) => line.slice(1)),
  };
}

export function hunkContents(hunk: DiffHunk) {
  const { original, proposed } = sides(hunk);
  return { original: original.join('\n'), proposed: proposed.join('\n') };
}

function matchesSnapshots(original: string, proposed: string, hunks: DiffHunk[]) {
  const before = textLines(original);
  const after = textLines(proposed);
  const reconstructed: string[] = [];
  let offset = 0;
  for (const hunk of hunks) {
    const start = hunk.oldLines === 0 ? hunk.oldStart : Math.max(0, hunk.oldStart - 1);
    const versions = sides(hunk);
    if (
      start < offset ||
      versions.original.length !== hunk.oldLines ||
      versions.proposed.length !== hunk.newLines
    )
      return false;
    if (before.slice(start, start + hunk.oldLines).join('\n') !== versions.original.join('\n'))
      return false;
    for (let line = offset; line < start; line++) reconstructed.push(before[line]);
    for (const line of versions.proposed) reconstructed.push(line);
    offset = start + hunk.oldLines;
  }
  for (let line = offset; line < before.length; line++) reconstructed.push(before[line]);
  return (
    reconstructed.length === after.length &&
    reconstructed.every((line, index) => line === after[index])
  );
}

function protectedPath(path: string) {
  return /(?:^|[\\/])\.env(?:\.|$)/i.test(path);
}

function validPath(path: string) {
  return (
    path &&
    path !== '/dev/null' &&
    !path.startsWith('"') &&
    !path.startsWith('/') &&
    !protectedPath(path) &&
    !/^[a-z]:/i.test(path) &&
    !path.split(/[\\/]/).some((part) => part === '..' || part === '.git')
  );
}

export function makeReviewModel(diff: DiffData): ReviewModel {
  if (!diff.patch?.trim()) {
    const path = normalizedPath(diff.filePath);
    const changed = diff.originalContent !== diff.modifiedContent || diff.originalExists === false;
    const valid = Boolean(validPath(path) && changed && !diff.baseRevision);
    const file: ReviewFile = {
      path,
      oldPath: path,
      newPath: path,
      kind: diff.originalExists === false ? 'added' : 'modified',
      original: diff.originalContent,
      proposed: diff.modifiedContent,
      hunks: [],
      ...(!diff.originalContent
        ? { removals: 0, additions: textLines(diff.modifiedContent).length }
        : !diff.modifiedContent
          ? { additions: 0, removals: textLines(diff.originalContent).length }
          : {}),
      ...(!valid
        ? {
            unavailable: protectedPath(path)
              ? 'This file may contain protected environment values.'
              : diff.baseRevision
                ? 'The Git patch is missing.'
                : !changed
                  ? 'This proposal has no textual changes.'
                  : 'The file path is unavailable.',
          }
        : {}),
    };
    const extra = Array.from(new Set((diff.changedFiles || []).map(normalizedPath))).filter(
      (name) => name !== path
    );
    return {
      files: [
        file,
        ...extra.map((name) => ({
          path: name,
          oldPath: name,
          newPath: name,
          kind: 'unavailable' as const,
          hunks: [],
          unavailable: 'No file contents or patch were supplied.',
        })),
      ],
      partial: false,
      hunkIds: [],
      wholeAllowed: valid && !extra.length,
    };
  }

  const parsed = parseDiff(diff.patch);
  const files: ReviewFile[] = parsed.files.map((part, index) => {
    const oldPath = normalizedPath(part.oldName);
    const newPath = normalizedPath(part.newName);
    const path =
      newPath === '/dev/null' ? oldPath : newPath || oldPath || 'Patch section ' + (index + 1);
    const kind =
      oldPath === '/dev/null'
        ? 'added'
        : newPath === '/dev/null'
          ? 'deleted'
          : oldPath !== newPath
            ? 'renamed'
            : 'modified';
    const binary = part.headerLines.some((line) =>
      /^(GIT binary patch|Binary files |old mode |new mode )/.test(line)
    );
    const unavailable =
      !part.hunks.length ||
      binary ||
      (!validPath(oldPath) && oldPath !== '/dev/null') ||
      (!validPath(newPath) && newPath !== '/dev/null')
        ? 'This file has no reviewable text patch.'
        : undefined;
    const full =
      path === normalizedPath(diff.filePath) &&
      matchesSnapshots(diff.originalContent, diff.modifiedContent, part.hunks);
    return {
      path,
      oldPath,
      newPath,
      kind: unavailable ? 'unavailable' : kind,
      hunks: unavailable ? [] : part.hunks,
      ...(full && !unavailable
        ? { original: diff.originalContent, proposed: diff.modifiedContent }
        : {}),
      ...(!unavailable
        ? {
            additions: part.hunks.reduce(
              (count, hunk) => count + hunk.lines.filter((line) => line.startsWith('+')).length,
              0
            ),
            removals: part.hunks.reduce(
              (count, hunk) => count + hunk.lines.filter((line) => line.startsWith('-')).length,
              0
            ),
          }
        : { unavailable }),
    };
  });
  if (!files.length)
    files.push({
      path: diff.filePath,
      oldPath: diff.filePath,
      newPath: diff.filePath,
      kind: 'unavailable',
      hunks: [],
      unavailable: 'No readable file patch was supplied.',
    });
  for (const extra of new Set((diff.changedFiles || []).map(normalizedPath))) {
    if (
      !files.some((file) => file.path === extra || file.oldPath === extra || file.newPath === extra)
    )
      files.push({
        path: extra,
        oldPath: extra,
        newPath: extra,
        kind: 'unavailable',
        hunks: [],
        unavailable: 'No patch for this file was supplied.',
      });
  }
  const hunkIds = files.flatMap((file) => file.hunks.map((hunk) => hunk.id));
  const unique = new Set(hunkIds).size === hunkIds.length;
  const partial = Boolean(diff.baseRevision && hunkIds.length && unique);
  return {
    files,
    partial,
    hunkIds: partial ? hunkIds : [],
    wholeAllowed: Boolean(diff.baseRevision && files.every((file) => !file.unavailable) && unique),
  };
}

export function reviewStatusLabel(status: ReviewStatus) {
  const labels: Record<ReviewStatus, string> = {
    pending: 'Pending approval',
    applying: 'Applying changes…',
    rejecting: 'Rejecting changes…',
    accepted: 'Applied',
    rejected: 'Rejected',
    conflicted: 'Conflict detected',
    unconfirmed: 'Result not confirmed',
    apply_failed: 'Review action failed',
    unavailable: 'Proposal unavailable',
  };
  return labels[status];
}

export function isFinalReview(status: ReviewStatus) {
  return status === 'accepted' || status === 'rejected';
}

export function affectedPaths(files: ReviewFile[], ids?: string[]) {
  return Array.from(
    new Set(
      files
        .filter((file) => ids === undefined || file.hunks.some((hunk) => ids.includes(hunk.id)))
        .flatMap((file) =>
          [file.oldPath, file.newPath].filter((path) => path && path !== '/dev/null')
        )
    )
  );
}
