import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ToolRegistry, zodSchemaToJsonSchema } from '../src/tools/registry.js';
import { createFilesystemTools, readFileTool, writeFileTool } from '../src/tools/filesystem.js';
import { createShellTools, runCommandTool } from '../src/tools/shell.js';

describe('ToolRegistry', () => {
  let registry: ToolRegistry;

  beforeEach(() => {
    registry = new ToolRegistry();
    registry.register(readFileTool);
    registry.register(writeFileTool);
    registry.register(runCommandTool);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('should register and retrieve tools', () => {
    expect(registry.getTool('read_file')).toBeDefined();
    expect(registry.getTools().length).toBeGreaterThan(0);
  });

  it('should fail validation with invalid arguments', async () => {
    const result = await registry.executeTool('write_file', {
      path: 123, // Invalid type
      content: 'test',
    });
    expect(result).toContain('Error: Tool input validation failed');
  });

  it('should execute tool successfully', async () => {
    // Mock the execute function for testing purposes
    const mockTool = {
      ...readFileTool,
      execute: vi.fn().mockResolvedValue('file content'),
    };
    registry.register(mockTool);

    const result = await registry.executeTool('read_file', {
      path: 'test.txt',
    });

    expect(result).toBe('file content');
    expect(mockTool.execute).toHaveBeenCalledWith(
      { path: 'test.txt' },
      { signal: expect.any(AbortSignal) }
    );
  });

  it('should enforce execution timeouts', async () => {
    const slowTool = {
      ...readFileTool,
      timeoutMs: 100, // Very short timeout
      execute: () => new Promise<string>((resolve) => setTimeout(() => resolve('done'), 500)),
    };
    registry.register(slowTool);

    const executePromise = registry.executeTool('read_file', { path: 'test.txt' });

    // Fast-forward timers
    vi.advanceTimersByTime(200);

    const result = await executePromise;
    expect(result).toContain('Error: Tool execution exceeded timeout');
  });

  it('should handle tool not found', async () => {
    const result = await registry.executeTool('non_existent', {});
    expect(result).toContain('Error: Tool non_existent not found');
  });

  it('should resolve namespaced tool calls (e.g. default_api:read_file)', async () => {
    const mockTool = {
      ...readFileTool,
      execute: vi.fn().mockResolvedValue('namespaced content'),
    };
    registry.register(mockTool);

    const result = await registry.executeTool('default_api:read_file', {
      path: 'test.txt',
    });

    expect(result).toBe('namespaced content');
    expect(mockTool.execute).toHaveBeenCalledWith(
      { path: 'test.txt' },
      { signal: expect.any(AbortSignal) }
    );
  });

  it('converts Zod object schemas into non-empty JSON Schema parameter declarations', () => {
    const aiTools = registry.toAITools();
    const writeDecl = aiTools.find((t) => t.function.name === 'write_file');
    expect(writeDecl).toBeDefined();
    expect(writeDecl?.function.parameters).toMatchObject({
      type: 'object',
      required: ['path', 'content'],
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
      },
    });

    const cmdDecl = aiTools.find((t) => t.function.name === 'run_command');
    expect(cmdDecl?.function.parameters).toMatchObject({
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } },
      },
    });
    expect(zodSchemaToJsonSchema(runCommandTool.schema)).toBeDefined();
  });

  it('blocks disallowed binaries, risky flags, and requires sandbox executor', async () => {
    const shResult = await registry.executeTool('run_command', {
      command: 'sh',
      args: ['-c', 'echo pwned'],
    });
    expect(shResult).toContain('POLICY_VIOLATION');

    const nodeEvalResult = await registry.executeTool('run_command', {
      command: 'node',
      args: ['-e', 'console.log(1)'],
    });
    expect(nodeEvalResult).toContain('POLICY_VIOLATION');

    // Without a sandbox executor injected, default tool fails closed
    const noSandboxResult = await registry.executeTool('run_command', {
      command: 'node',
      args: ['--version'],
    });
    expect(noSandboxResult).toContain('SANDBOX_REQUIRED');

    // With sandbox executor injected, runs safely and redacts secrets
    const mockExecutor = vi.fn().mockResolvedValue({
      stdout: 'ok AIzaSyDummyKeyForUnitTesting1234567890abcd',
      stderr: '',
      exitCode: 0,
    });
    const scopedShell = createShellTools({
      workspaceRoot: '/tmp/ws-test',
      executor: mockExecutor,
    });
    const sandboxReg = new ToolRegistry();
    sandboxReg.register(scopedShell.runCommandTool);
    sandboxReg.register(scopedShell.runTestsTool);

    const cmdOutput = await sandboxReg.executeTool('run_command', {
      command: 'node',
      args: ['script.js', 'safe; echo not-executed'],
    });
    expect(mockExecutor).toHaveBeenCalledWith('node', ['script.js', 'safe; echo not-executed'], {
      cwd: '/tmp/ws-test',
      timeoutMs: 60_000,
      tool: 'run_command',
      signal: expect.any(AbortSignal),
    });
    expect(cmdOutput).toBe('ok [REDACTED_SECRET]');

    const testOutput = await sandboxReg.executeTool('run_tests', {});
    expect(mockExecutor).toHaveBeenLastCalledWith('npm', ['test'], {
      cwd: '/tmp/ws-test',
      timeoutMs: 60_000,
      tool: 'run_tests',
      signal: expect.any(AbortSignal),
    });
    expect(testOutput).toBe('ok [REDACTED_SECRET]');
  });

  it('scopes createFilesystemTools to explicit workspace root without mutating process.env', async () => {
    vi.useRealTimers();
    const prevEnv = process.env.WORKSPACE_ROOT;
    const tempWs = await fs.mkdtemp(path.join(os.tmpdir(), 'covibe-fs-tool-'));
    try {
      const scopedTools = createFilesystemTools(tempWs);
      const localReg = new ToolRegistry();
      localReg.register(scopedTools.writeFileTool);
      localReg.register(scopedTools.readFileTool);

      await localReg.executeTool('write_file', {
        path: 'hello.txt',
        content: 'isolated content',
      });
      const readBack = await localReg.executeTool('read_file', { path: 'hello.txt' });
      expect(readBack).toBe('isolated content');
      expect(process.env.WORKSPACE_ROOT).toBe(prevEnv);
    } finally {
      await fs.rm(tempWs, { recursive: true, force: true });
    }
  });
  it('blocks environment files from model tools and redacts credentials in ordinary tool output', async () => {
    vi.useRealTimers();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'covibe-model-fs-'));
    try {
      await fs.writeFile(path.join(root, '.env'), 'FIXTURE_SECRET=hidden-fixture-value');
      await fs.writeFile(
        path.join(root, 'source.txt'),
        'FIXTURE_API_KEY=known-fixture-value\npublic line'
      );
      const tools = createFilesystemTools(root);
      const registry = new ToolRegistry();
      registry.register(tools.readFileTool);
      registry.register(tools.listDirTool);
      registry.register(tools.writeFileTool);
      expect(await registry.executeTool('read_file', { path: '.env' })).toContain(
        'PROTECTED_WORKSPACE_FILE'
      );
      expect(await registry.executeTool('read_file', { path: 'source.txt' })).toBe(
        'FIXTURE_API_KEY=[REDACTED_SECRET]\npublic line'
      );
      expect(await registry.executeTool('list_dir', { path: '.' })).not.toContain('.env');
      expect(
        await registry.executeTool('write_file', { path: '.env', content: 'changed' })
      ).toContain('PROTECTED_WORKSPACE_FILE');
      expect(await fs.readFile(path.join(root, '.env'), 'utf8')).toContain('hidden-fixture-value');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('zodSchemaToJsonSchema', () => {
  it('describes every kind of field that a tool can use, and nothing else', () => {
    const schema = z.object({
      text: z.string().min(1).describe('Some text'),
      count: z.number().int().optional(),
      flag: z.boolean().default(false),
      note: z.string().nullable(),
      late: z.string().optional().describe('Described last'),
      mode: z.enum(['a', 'b']),
      fixed: z.literal('x'),
      size: z.literal(3),
      list: z.array(z.object({ id: z.guid() })),
    });
    // Exactly this: some providers refuse declarations with keywords that they do not know.
    expect(zodSchemaToJsonSchema(schema)).toEqual({
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Some text' },
        count: { type: 'number' },
        flag: { type: 'boolean' },
        note: { type: 'string' },
        late: { type: 'string', description: 'Described last' },
        mode: { type: 'string', enum: ['a', 'b'] },
        fixed: { type: 'string', enum: ['x'] },
        size: { type: 'number', enum: [3] },
        list: {
          type: 'array',
          items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        },
      },
      required: ['text', 'note', 'mode', 'fixed', 'size', 'list'],
    });
  });
});
