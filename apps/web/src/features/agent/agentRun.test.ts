import { describe, expect, it } from 'vitest';
import { readAgentProgress } from './agentRun.js';
import type { AgentTaskProgressPayload } from '@co-vibe/protocol';

const event = {
  taskId: 'task-a',
  runId: 'run-a',
  state: 'SUCCESS',
  stepName: 'Task Complete',
  message: 'The response is ready.',
};
function stream(chunks: string[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
}

describe('agent NDJSON transport', () => {
  it('reads complete events across chunks and a final record without a newline', async () => {
    const first = JSON.stringify({ ...event, state: 'EXECUTING', stepName: 'Execute Tool' });
    const final = JSON.stringify(event);
    const received: AgentTaskProgressPayload[] = [];
    await readAgentProgress(
      stream([first.slice(0, 18), first.slice(18) + '\n' + final.slice(0, 12), final.slice(12)]),
      event.taskId,
      event.runId,
      (progress) => received.push(progress)
    );
    expect(received.map((item) => item.state)).toEqual(['EXECUTING', 'SUCCESS']);
  });
  it('rejects events for another task or run', async () => {
    await expect(
      readAgentProgress(
        stream([JSON.stringify({ ...event, runId: 'unrelated' })]),
        event.taskId,
        event.runId,
        () => {}
      )
    ).rejects.toThrow('different task or run');
  });
  it('rejects malformed event records', async () => {
    await expect(
      readAgentProgress(stream(['invalid-json']), event.taskId, event.runId, () => {})
    ).rejects.toThrow('invalid progress record');
  });
});
