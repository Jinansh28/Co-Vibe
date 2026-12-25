import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextRetriever } from '@co-vibe/context';
import { z } from 'zod';
import { GeminiProvider } from '../src/model/gemini.js';
import type { AIProvider, GenerateResponse } from '../src/model/interface.js';
import { AgentOrchestrator } from '../src/orchestrator.js';
import { AgentStateMachine } from '../src/state-machine.js';
import { ToolRegistry } from '../src/tools/registry.js';

const say = (content: string, finishReason = 'stop'): GenerateResponse => ({
  message: { role: 'assistant', content },
  finishReason,
});
const useTool = (): GenerateResponse => ({
  message: {
    role: 'assistant',
    content: '',
    tool_calls: [{ id: '1', type: 'function', function: { name: 'look', arguments: '{}' } }],
  },
  finishReason: 'tool_calls',
});

/** Runs one task. The last answer repeats if the agent asks again. */
async function run(source: AIProvider | GenerateResponse[]) {
  let turn = 0;
  const provider: AIProvider = Array.isArray(source)
    ? {
        supportsToolCalling: true,
        generate: async () => source[Math.min(turn++, source.length - 1)],
        stream: vi.fn(),
      }
    : source;
  const toolRegistry = new ToolRegistry();
  toolRegistry.register({
    name: 'look',
    description: 'Looks',
    schema: z.object({}),
    timeoutMs: 1000,
    execute: async () => 'RAW TOOL OUTPUT',
  });
  const stateMachine = new AgentStateMachine();
  const progress: Array<{ state: string; message: string }> = [];
  const answer = await new AgentOrchestrator({
    provider,
    toolRegistry,
    stateMachine,
    contextRetriever: new ContextRetriever(),
    onProgress: ({ state, message }) => progress.push({ state, message }),
    taskId: 'task',
    runId: 'run',
    workspaceFiles: new Map(),
  })
    .executeTask('Change the file')
    .catch((error: Error) => error);
  return { answer, state: stateMachine.state, progress };
}

describe('an answer that did not finish', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['a blocked prompt', { promptFeedback: { blockReason: 'SAFETY' } }, 'SAFETY'],
    ['no answer at all', {}, 'gave no answer'],
    [
      'an invalid tool call',
      { candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL' }] },
      'MALFORMED_FUNCTION_CALL',
    ],
    [
      'a stopped answer with a tool call',
      {
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'look', args: {} } }] },
            finishReason: 'SAFETY',
          },
        ],
      },
      'SAFETY',
    ],
  ])('from Gemini fails the task: %s', async (_name, body, reason) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(body))
    );
    const { answer, state, progress } = await run(new GeminiProvider('key'));
    expect(answer).toBeInstanceOf(Error);
    expect((answer as Error).message).toContain(reason);
    expect(state).toBe('failed');
    expect(progress.map((step) => step.state)).not.toContain('SUCCESS');
    expect(progress.some(({ message }) => message.includes('Executing tool'))).toBe(false);
  });

  it('fails the task if the model says nothing and uses no tool', async () => {
    const { answer, state } = await run([say('')]);
    expect(answer).toBeInstanceOf(Error);
    expect(state).toBe('failed');
  });

  it('still accepts silence after a tool, as some models end that way', async () => {
    const { answer, state } = await run([useTool(), say('')]);
    expect(answer).toBe('Task completed with tool execution.');
    expect(state).toBe('awaiting_review');
  });

  it('says that the step limit was reached, and does not show tool output as the answer', async () => {
    const { answer, state, progress } = await run([useTool()]);
    expect(answer).toMatch(/limit of 5 steps/);
    expect(answer).not.toContain('RAW TOOL OUTPUT');
    // Proposals made before the limit can still be reviewed.
    expect(state).toBe('awaiting_review');
    expect(progress.at(-1)?.message).not.toBe('Task executed successfully');
  });

  it('says that a long answer was cut off', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          candidates: [
            { content: { parts: [{ text: 'First half' }] }, finishReason: 'MAX_TOKENS' },
          ],
        })
      )
    );
    const { answer } = await run(new GeminiProvider('key'));
    expect(answer).toMatch(/^First half\n\n.*cut off/);
  });
});
