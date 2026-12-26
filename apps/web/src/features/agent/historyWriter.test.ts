import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HistoryWriter,
  writeResult,
  type HistoryWrite,
  type WriteResult,
} from './historyWriter.js';

describe('writeResult', () => {
  it.each([
    [200, 'saved'],
    [201, 'saved'],
    [400, 'refused'],
    [403, 'refused'],
    [409, 'refused'],
    [429, 'retry'],
    [500, 'retry'],
    [503, 'retry'],
    [504, 'retry'],
  ])('reads HTTP %i as %s', (status, result) => expect(writeResult(status)).toBe(result));
});

describe('HistoryWriter', () => {
  let sent: string[];
  let answers: WriteResult[];
  let writer: HistoryWriter;
  const write = (path: string, method?: 'PATCH'): HistoryWrite => ({ path, body: {}, method });
  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    answers = [];
    writer = new HistoryWriter(async ({ path }) => {
      sent.push(path);
      return answers.shift() ?? 'saved';
    });
  });
  afterEach(() => vi.useRealTimers());
  const settle = async (result: Promise<boolean>) => {
    await vi.runAllTimersAsync();
    return result;
  };

  it('sends writes in order and confirms them', async () => {
    for (const path of ['task', 'tool', 'done']) writer.add(write(path));
    expect(await settle(writer.finish())).toBe(true);
    expect(sent).toEqual(['task', 'tool', 'done']);
  });

  it('repeats an unconfirmed write before it sends the next one', async () => {
    answers = ['saved', 'retry', 'retry', 'saved'];
    for (const path of ['task', 'tool', 'done']) writer.add(write(path));
    expect(await settle(writer.finish())).toBe(true);
    expect(sent).toEqual(['task', 'tool', 'tool', 'tool', 'done']);
  });

  it('never sends the completion while an earlier record is missing', async () => {
    answers = Array(6).fill('retry');
    writer.add(write('tool'));
    await vi.runAllTimersAsync();
    writer.add(write('done'));
    expect(await settle(writer.finish())).toBe(false);
    expect(new Set(sent)).toEqual(new Set(['tool']));
    // The server is back, so the next attempt saves everything that is still missing.
    expect(await settle(writer.finish())).toBe(true);
    expect(sent.slice(-2)).toEqual(['tool', 'done']);
  });

  it('stops for good after a refusal', async () => {
    answers = ['refused'];
    for (const path of ['tool', 'done']) writer.add(write(path));
    expect(await settle(writer.finish())).toBe(false);
    writer.add(write('later'));
    expect(await settle(writer.finish())).toBe(false);
    expect(sent).toEqual(['tool']);
    expect(writer.refused).toBe(true);
  });

  it('drops an unsaved status of an older run, and keeps its records', async () => {
    answers = Array(3).fill('retry');
    writer.add(write('message'));
    writer.add(write('status', 'PATCH'));
    expect(await settle(writer.finish())).toBe(false);
    writer.startRun();
    sent = [];
    expect(await settle(writer.finish([]))).toBe(true);
    expect(sent).toEqual(['message']);
  });
});
