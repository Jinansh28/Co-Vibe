import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { historyKey, readHistory, writeHistory } from '../agent/agentHistory.js';
import { applyUnsavedCopy, keepUnsavedCopy } from './unsavedCopy.js';

const LIMIT = 5_000_000;
beforeEach(() => {
  localStorage.clear();
  const setItem = Storage.prototype.setItem;
  // Browsers allow about 5 million characters for a site.
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    const used = Object.keys(localStorage)
      .filter((other) => other !== key)
      .reduce((sum, other) => sum + (localStorage.getItem(other)?.length ?? 0), 0);
    if (used + value.length > LIMIT) throw new DOMException('full', 'QuotaExceededError');
    setItem.call(this, key, value);
  });
});
afterEach(() => vi.restoreAllMocks());

const task = (id: number, size: number) =>
  ({ id: `t${id}`, workspaceId: 'w', prompt: 'x'.repeat(size) }) as never;

it('keeps the newest agent tasks and a small copy only (BUG-067)', () => {
  const key = historyKey('u', 'w');
  writeHistory(
    key,
    Array.from({ length: 20 }, (_, i) => task(i, 300_000))
  );
  expect(readHistory(key, 'w').map(({ id }) => id)).toEqual(['t0', 't1', 't2']);
  writeHistory(key, [task(9, 2_000_000), task(8, 10)]);
  expect(readHistory(key, 'w').map(({ id }) => id)).toEqual(['t9']);
});

it('gives unsaved text the room that cached tasks use (BUG-067)', () => {
  localStorage.setItem(historyKey('u', 'other')!, 'x'.repeat(4_500_000));
  localStorage.setItem('setting', 'stays');
  const doc = new Y.Doc();
  doc.getText('a.ts').insert(0, 'y'.repeat(1_000_000));
  expect(keepUnsavedCopy('u', 'w', doc)).toBe(true);
  const restored = new Y.Doc();
  applyUnsavedCopy('u', 'w', restored);
  expect(restored.getText('a.ts').length).toBe(1_000_000);
  expect(localStorage.getItem('setting')).toBe('stays');
});
