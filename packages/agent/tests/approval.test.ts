import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ContextRetriever } from '@co-vibe/context';
import type { AIProvider } from '../src/model/interface.js';
import { AgentOrchestrator } from '../src/orchestrator.js';
import { AgentStateMachine } from '../src/state-machine.js';
import { ToolRegistry } from '../src/tools/registry.js';
import { createShellTools } from '../src/tools/shell.js';
import type { TestResult } from '../src/validation.js';

describe('tools that need an approval (TASK-062)', () => {
  it('refuses by the name of the tool that would run, not by the name that the model used', async () => {
    const asked: string[] = [];
    const execute = vi.fn(async () => 'ran');
    const registry = new ToolRegistry({
      policy: (tool) => {
        asked.push(tool);
        return tool === 'read_file' ? 'automatic' : 'refused';
      },
    });
    for (const name of ['read_file', 'erase'])
      registry.register({ name, description: '', schema: z.object({}), timeoutMs: 100, execute });
    expect(await registry.executeTool('read_file:erase', {})).toContain('not allowed');
    expect(await registry.executeTool('erase', {})).toContain('not allowed');
    expect(execute).not.toHaveBeenCalled();
    expect(await registry.executeTool('api:read_file', {})).toBe('ran');
    expect(asked).toEqual(['erase', 'erase', 'read_file']);
  });

  it('waits for a person without a limit, and still ends with the run', async () => {
    vi.useFakeTimers();
    try {
      const tools: unknown[] = [];
      const { runCommandTool, runTestsTool } = createShellTools({
        executor: (_command, _args, opts) => {
          tools.push(opts?.tool);
          return new Promise((_resolve, reject) =>
            opts!.signal!.addEventListener('abort', () => reject(opts!.signal!.reason))
          );
        },
      });
      const registry = new ToolRegistry();
      registry.register(runCommandTool);
      registry.register(runTestsTool);
      const run = new AbortController();
      let ended = 0;
      const calls = [
        registry.executeTool('run_command', { command: 'npm', args: ['test'] }, run.signal),
        registry.executeTool('run_tests', {}, run.signal),
      ].map((call) => call.catch((error: Error) => error.message).finally(() => ended++));
      await vi.advanceTimersByTimeAsync(31 * 60_000);
      expect(ended).toBe(0);
      expect(tools).toEqual(['run_command', 'run_tests']);
      run.abort(new Error('cancelled'));
      expect(await Promise.all(calls)).toEqual(['cancelled', 'cancelled']);
    } finally {
      vi.useRealTimers();
    }
  });

  const execute = async (results: TestResult[]) => {
    const progress: string[] = [];
    const provider = {
      supportsToolCalling: true,
      generate: vi.fn(async () => ({
        message: { role: 'assistant' as const, content: 'I changed a.ts.' },
        finishReason: 'stop' as const,
      })),
      stream: vi.fn(),
    } as unknown as AIProvider;
    const stateMachine = new AgentStateMachine();
    const answer = await new AgentOrchestrator({
      provider,
      toolRegistry: new ToolRegistry(),
      stateMachine,
      contextRetriever: new ContextRetriever(),
      onProgress: ({ state }) => progress.push(state!),
      taskId: 'task',
      runId: 'run',
      workspaceFiles: new Map(),
      validateTask: async () => results.shift()!,
    }).executeTask('Change a.ts');
    return { answer, progress, provider, state: stateMachine.state };
  };
  const notRun = { passed: false, failedSpecs: [], notRun: 'The person decided not to run this.' };

  it('says that nothing was tested, instead of repairing or claiming success', async () => {
    const { answer, progress, provider, state } = await execute([notRun]);
    expect(answer).toBe('I changed a.ts.\n\nNot tested: The person decided not to run this.');
    expect(progress).not.toContain('SUCCESS');
    expect(progress).not.toContain('REPAIRING');
    expect(provider.generate).toHaveBeenCalledOnce();
    expect(state).toBe('awaiting_review');
  });

  it('does not call a repair successful if nobody allowed its test', async () => {
    const failed = { passed: false, failedSpecs: [{ name: 'a', message: 'broken' }] };
    const { answer, progress, provider } = await execute([failed, notRun]);
    expect(answer).toContain('Not tested:');
    expect(progress).not.toContain('SUCCESS');
    expect(provider.generate).toHaveBeenCalledTimes(2);
  });
});
