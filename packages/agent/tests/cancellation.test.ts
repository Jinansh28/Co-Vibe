import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ContextRetriever } from '@co-vibe/context';
import type { AIProvider } from '../src/model/interface.js';
import { AgentOrchestrator } from '../src/orchestrator.js';
import { AgentStateMachine } from '../src/state-machine.js';
import { ToolRegistry, type ToolDefinition } from '../src/tools/registry.js';

/** Unit: the model and the tools are fakes. */
describe('cancelling a task (TASK-062)', () => {
  const tool = (name: string, execute: ToolDefinition['execute'], timeoutMs = 5_000) => ({
    name,
    description: name,
    schema: z.object({}),
    timeoutMs,
    execute,
  });
  const calls = (...names: string[]) => ({
    message: {
      role: 'assistant' as const,
      content: '',
      tool_calls: names.map((name) => ({
        id: name,
        type: 'function' as const,
        function: { name, arguments: '{}' },
      })),
    },
    finishReason: 'tool_calls' as const,
  });
  function setup(generate: AIProvider['generate'], tools: ToolDefinition[] = []) {
    const controller = new AbortController();
    const toolRegistry = new ToolRegistry();
    for (const entry of tools) toolRegistry.register(entry);
    const stateMachine = new AgentStateMachine();
    const states: string[] = [];
    const orchestrator = new AgentOrchestrator({
      provider: { supportsToolCalling: true, generate, stream: vi.fn() },
      toolRegistry,
      stateMachine,
      contextRetriever: new ContextRetriever(),
      onProgress: ({ state }) => states.push(state),
      taskId: 'task',
      runId: 'run',
      workspaceFiles: new Map(),
      signal: controller.signal,
    });
    const cancel = () => controller.abort(new Error('The run was cancelled.'));
    return { cancel, toolRegistry, stateMachine, states, orchestrator };
  }

  it('starts nothing if it was cancelled first', async () => {
    const generate = vi.fn();
    const { cancel, orchestrator, stateMachine } = setup(generate);
    cancel();
    await expect(orchestrator.executeTask('prompt')).rejects.toThrow('The run was cancelled.');
    expect(generate).not.toHaveBeenCalled();
    expect(stateMachine.state).toBe('cancelled');
  });

  it('ends the request to the model, and reports neither a failure nor a success', async () => {
    const generate = vi.fn(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) =>
          signal!.addEventListener('abort', () => reject(signal!.reason))
        )
    );
    const { cancel, orchestrator, stateMachine, states } = setup(generate);
    const task = orchestrator.executeTask('prompt');
    await vi.waitFor(() => expect(generate).toHaveBeenCalled());
    cancel();
    await expect(task).rejects.toThrow('The run was cancelled.');
    expect(stateMachine.state).toBe('cancelled');
    expect(states).not.toContain('FAILED');
    expect(states).not.toContain('SUCCESS');
  });

  it('waits for the tool that is running, and starts no other', async () => {
    let finish!: (result: string) => void;
    let signal: AbortSignal | undefined;
    const slow = tool('slow', (_args, context) => {
      signal = context?.signal;
      return new Promise((resolve) => (finish = resolve));
    });
    const next = tool(
      'next',
      vi.fn(async () => 'done')
    );
    const generate = vi.fn(async () => calls('slow', 'next'));
    const { cancel, orchestrator, stateMachine } = setup(generate, [slow, next]);
    const ended = vi.fn();
    const task = orchestrator.executeTask('prompt').catch(ended);
    await vi.waitFor(() => expect(signal).toBeDefined());
    cancel();
    expect(signal!.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ended).not.toHaveBeenCalled();

    finish('stopped');
    await task;
    expect(ended).toHaveBeenCalledWith(new Error('The run was cancelled.'));
    expect(next.execute).not.toHaveBeenCalled();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(stateMachine.state).toBe('cancelled');
  });

  it('does not forget a tool whose time limit has passed', async () => {
    let finish!: (result: string) => void;
    let signal: AbortSignal | undefined;
    const registry = new ToolRegistry();
    registry.register(
      tool(
        'stuck',
        (_args, context) => {
          signal = context?.signal;
          return new Promise((resolve) => (finish = resolve));
        },
        20
      )
    );
    expect(await registry.executeTool('stuck', {})).toContain('exceeded timeout of 20ms');
    expect(signal!.aborted).toBe(true);
    const settled = vi.fn();
    const waiting = registry.settled().then(settled);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(settled).not.toHaveBeenCalled();
    finish('late');
    await waiting;
    expect(settled).toHaveBeenCalled();
  });
});
