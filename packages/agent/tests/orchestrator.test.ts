import { describe, it, expect, vi } from 'vitest';
import { AgentOrchestrator } from '../src/orchestrator.js';
import { AIProvider } from '../src/model/interface.js';
import { ToolRegistry } from '../src/tools/registry.js';
import { AgentStateMachine } from '../src/state-machine.js';
import { ContextRetriever } from '@co-vibe/context';
import { z } from 'zod';

describe('AgentOrchestrator', () => {
  it('should execute end-to-end task loop streaming step updates', async () => {
    let capturedTools: any[] = [];
    const mockProvider: AIProvider = {
      supportsToolCalling: true,
      generate: vi.fn().mockImplementation(async (options) => {
        capturedTools = options.tools || [];
        return {
          message: { role: 'assistant', content: 'Mock response' },
          finishReason: 'stop',
        };
      }),
      stream: vi.fn(),
    };

    const toolRegistry = new ToolRegistry();
    toolRegistry.register({
      name: 'test_tool',
      description: 'A test tool',
      schema: z.object({ arg: z.string() }),
      timeoutMs: 1000,
      execute: async () => 'Tool result',
    });

    const stateMachine = new AgentStateMachine();
    const contextRetriever = new ContextRetriever();
    const onProgress = vi.fn();
    const workspaceFiles = new Map([['test.ts', 'const a = 1;']]);

    const orchestrator = new AgentOrchestrator({
      provider: mockProvider,
      toolRegistry,
      stateMachine,
      contextRetriever,
      onProgress,
      taskId: 'task-1',
      runId: 'run-1',
      workspaceFiles,
    });

    const result = await orchestrator.executeTask('test prompt');

    expect(result).toBe('Mock response');
    expect(capturedTools[0]?.function?.parameters).toMatchObject({
      type: 'object',
      required: ['arg'],
      properties: { arg: { type: 'string' } },
    });
    expect(stateMachine.state).toBe('awaiting_review');
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'PLANNING',
        stepName: 'Gather Context',
      })
    );
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'SUCCESS',
        stepName: 'Task Completed',
      })
    );
  });

  it('should inject attached visual snapshot image into initial user message', async () => {
    let capturedMessages: any[] = [];
    const mockProvider: AIProvider = {
      supportsToolCalling: true,
      generate: vi.fn().mockImplementation(async (options) => {
        capturedMessages = options.messages;
        return {
          message: { role: 'assistant', content: 'Inspected visual layout' },
          finishReason: 'stop',
        };
      }),
      stream: vi.fn(),
    };

    const toolRegistry = new ToolRegistry();
    const stateMachine = new AgentStateMachine();
    const contextRetriever = new ContextRetriever();
    const workspaceFiles = new Map([['index.html', '<h1>Navbar</h1>']]);

    const orchestrator = new AgentOrchestrator({
      provider: mockProvider,
      toolRegistry,
      stateMachine,
      contextRetriever,
      taskId: 'task-vision-1',
      runId: 'run-vision-1',
      workspaceFiles,
    });

    const result = await orchestrator.runTask('Align navbar button', {
      mimeType: 'image/png',
      data: 'base64EncodedSnapshot==',
    });

    expect(result).toBe('Inspected visual layout');
    const userMsg = capturedMessages.find((m) => m.role === 'user');
    expect(userMsg).toBeDefined();
    expect(userMsg.images).toEqual([
      {
        mimeType: 'image/png',
        data: 'base64EncodedSnapshot==',
      },
    ]);
  });

  it('executes tool calls, repairs failing test validation, and handles provider errors cleanly', async () => {
    const mockProvider: AIProvider = {
      supportsToolCalling: true,
      generate: vi
        .fn()
        .mockResolvedValueOnce({
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 'c1', type: 'function', function: { name: 'noop', arguments: '{bad' } },
              { id: 'c2', type: 'function', function: { name: 'noop', arguments: '{"arg":"ok"}' } },
            ],
          },
          finishReason: 'tool_calls',
        })
        .mockResolvedValueOnce({
          message: { role: 'assistant', content: 'Initial edits applied' },
          finishReason: 'stop',
        })
        .mockResolvedValueOnce({
          message: { role: 'assistant', content: 'Repaired code' },
          finishReason: 'stop',
        }),
      stream: vi.fn(),
    };

    const toolRegistry = new ToolRegistry();
    toolRegistry.register({
      name: 'noop',
      description: 'No-op tool',
      schema: z.object({ arg: z.string() }),
      timeoutMs: 1000,
      execute: async (args) => `ran:${args.arg}`,
    });

    const onProgress = vi.fn();
    const validateTask = vi
      .fn()
      .mockResolvedValueOnce({
        passed: false,
        failedSpecs: [{ name: 'spec-1', message: 'Assertion failed' }],
      })
      .mockResolvedValueOnce({ passed: true, failedSpecs: [] });

    const stateMachine = new AgentStateMachine();
    const orchestrator = new AgentOrchestrator({
      provider: mockProvider,
      toolRegistry,
      stateMachine,
      contextRetriever: new ContextRetriever(),
      onProgress,
      taskId: 't-repair',
      runId: 'r-repair',
      workspaceFiles: new Map([['app.ts', 'export const x = 1;']]),
      validateTask,
    });

    const res = await orchestrator.runTask('Fix bug', [
      { mimeType: 'image/png', data: 'a' },
      { mimeType: 'image/png', data: 'b' },
    ]);
    expect(res).toBe('Repaired code');
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ state: 'REPAIRING' }));

    // Provider error transitions state machine to failed and reports FAILED progress
    const failSm = new AgentStateMachine();
    const failingOrchestrator = new AgentOrchestrator({
      provider: {
        supportsToolCalling: false,
        generate: vi.fn().mockRejectedValue('provider crashed'),
        stream: vi.fn(),
      },
      toolRegistry,
      stateMachine: failSm,
      contextRetriever: new ContextRetriever(),
      onProgress,
      taskId: 't-err',
      runId: 'r-err',
      workspaceFiles: new Map(),
    });
    await expect(failingOrchestrator.executeTask('boom')).rejects.toBe('provider crashed');
    expect(failSm.state).toBe('failed');
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'FAILED', message: 'provider crashed' })
    );
  });
  it('excludes protected context and redacts recognized secrets before sending model input', async () => {
    const generate = vi.fn().mockResolvedValue({
      message: { role: 'assistant', content: 'FIXTURE_SECRET=echoed-fixture' },
      finishReason: 'stop',
    });
    const orchestrator = new AgentOrchestrator({
      provider: { supportsToolCalling: true, generate, stream: vi.fn() },
      toolRegistry: new ToolRegistry(),
      stateMachine: new AgentStateMachine(),
      contextRetriever: new ContextRetriever(),
      taskId: 'task-secret',
      runId: 'run-secret',
      workspaceFiles: new Map([
        ['.env', 'shared keyword unique-secret-file'],
        ['public.txt', 'shared keyword\nFIXTURE_SECRET=unique-secret-value'],
      ]),
    });
    expect(await orchestrator.runTask('shared keyword\nFIXTURE_TOKEN=unique-prompt-secret')).toBe(
      'FIXTURE_SECRET=[REDACTED_SECRET]'
    );
    const sent = JSON.stringify(generate.mock.calls[0][0]);
    expect(sent).not.toContain('unique-secret-file');
    expect(sent).not.toContain('unique-secret-value');
    expect(sent).not.toContain('unique-prompt-secret');
    expect(sent).toContain('[REDACTED_SECRET]');
  });
});
