import * as Y from 'yjs';
import { dropCachedHistories } from '../agent/agentHistory.js';

/**
 * While the room cannot save, this browser keeps the shared document, so that closing the page
 * loses nothing. Yjs merges a copy without repeating what the room already has. The copy belongs
 * to one person and one workspace, and is deleted once the room has it.
 */
const keyOf = (userId: string, workspaceId: string) => `covibe:unsaved:${userId}:${workspaceId}`;

export function hasUnsavedCopy(userId: string, workspaceId: string): boolean {
  try {
    return localStorage.getItem(keyOf(userId, workspaceId)) !== null;
  } catch {
    return false;
  }
}

/** Returns false if the browser has no room for it or allows no storage. */
export function keepUnsavedCopy(userId: string, workspaceId: string, doc: Y.Doc): boolean {
  try {
    const bytes = Y.encodeStateAsUpdate(doc);
    let binary = '';
    for (let at = 0; at < bytes.length; at += 8192)
      binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
    const copy = btoa(binary);
    try {
      localStorage.setItem(keyOf(userId, workspaceId), copy);
    } catch {
      dropCachedHistories();
      localStorage.setItem(keyOf(userId, workspaceId), copy);
    }
    return true;
  } catch {
    return false;
  }
}

export function applyUnsavedCopy(userId: string, workspaceId: string, doc: Y.Doc): void {
  try {
    const saved = localStorage.getItem(keyOf(userId, workspaceId));
    if (saved)
      Y.applyUpdate(
        doc,
        Uint8Array.from(atob(saved), (char) => char.charCodeAt(0))
      );
  } catch (err) {
    console.error('The unsaved copy of this workspace could not be read', err);
  }
}

export function dropUnsavedCopy(userId: string, workspaceId: string): void {
  try {
    localStorage.removeItem(keyOf(userId, workspaceId));
  } catch {
    // Without storage there is no copy.
  }
}

/** The daily limits start again at 00:00 UTC. */
export function nextReset(now = Date.now()): Date {
  const day = 24 * 60 * 60 * 1000;
  return new Date((Math.floor(now / day) + 1) * day);
}
