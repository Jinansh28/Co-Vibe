import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextRetriever } from '@co-vibe/context';
import { GitWorktreeManager, extractPatchHunkIds } from '@co-vibe/git';
import { ChangeSetManager } from '../src/changeset.js';
import { OllamaProvider } from '../src/model/ollama.js';
import { AgentOrchestrator } from '../src/orchestrator.js';
import { AgentStateMachine } from '../src/state-machine.js';
import { createFilesystemTools } from '../src/tools/filesystem.js';
import { ToolRegistry } from '../src/tools/registry.js';

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'covibe-agent-'));
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

const failing = {
  passed: false,
  failedSpecs: [{ name: 'adds numbers', message: 'sum: expected 1 to be 2' }],
};
const call = (name: string, args: object) => ({
  finishReason: 'tool_calls',
  message: {
    role: 'assistant',
    content: '',
    tool_calls: [
      { id: '1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ],
  },
});
const done = { finishReason: 'stop', message: { role: 'assistant', content: 'Done.' } };

function agent(
  generate: ReturnType<typeof vi.fn>,
  validateTask: () => Promise<any>,
  { writeFileTool } = createFilesystemTools(root)
) {
  const toolRegistry = new ToolRegistry();
  toolRegistry.register(writeFileTool);
  return new AgentOrchestrator({
    stateMachine: new AgentStateMachine(),
    contextRetriever: new ContextRetriever(),
    provider: { generate } as any,
    toolRegistry,
    workspaceFiles: new Map([['sum.ts', 'export function sum() { return "before"; }']]),
    validateTask,
  } as any);
}

describe('agent regressions', () => {
  it('says which tests still fail after all repairs (BUG-064)', async () => {
    const task = agent(vi.fn().mockResolvedValue(done), async () => failing);
    const error = await task.executeTask('fix it').catch((reason: Error) => reason);
    expect((error as Error).message).toContain('Failed to repair tests');
    expect((error as Error).message).toContain('sum: expected 1 to be 2');
  });

  it.each([
    // The runtime has its own tool, which asks for a review and answers something else.
    ['the tool of the runtime', async () => 'File modification staged for sum.ts.', 'after'],
    ['the tool of this package', undefined, 'after'],
    ['a tool that failed', async () => Promise.reject(new Error('refused')), 'before'],
  ])('shows a repair the files as they are after %s (BUG-084)', async (_name, execute, shown) => {
    const tools = createFilesystemTools(root);
    if (execute) tools.writeFileTool = { ...tools.writeFileTool, execute };
    const generate = vi
      .fn()
      .mockResolvedValueOnce(
        call('write_file', {
          path: './sum.ts',
          content: 'export function sum() { return "after"; }',
        })
      )
      .mockResolvedValue(done);
    const results = [failing, { passed: true, failedSpecs: [] }];
    await agent(generate, async () => results.shift(), tools).executeTask('fix sum');
    const messages = JSON.stringify(generate.mock.calls.at(-1)![0].messages);
    const repair = messages.slice(messages.indexOf('Updated Context for Repair'));
    expect(repair).toContain(shown);
    expect(repair).not.toContain(shown === 'after' ? 'before' : 'after');
  });

  it('can create a file in a new folder, but not outside the project (BUG-083)', async () => {
    const { writeFileTool } = createFilesystemTools(root);
    const context = { signal: new AbortController().signal };
    await writeFileTool.execute({ path: 'src/new/file.ts', content: 'x' }, context as any);
    expect(await fs.readFile(path.join(root, 'src/new/file.ts'), 'utf8')).toBe('x');
    await expect(
      writeFileTool.execute({ path: '../outside/file.ts', content: 'x' }, context as any)
    ).rejects.toThrow('PATH_NOT_ALLOWED');
  });

  it('continues an Ollama run after arguments that cannot be read (BUG-079)', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ message: { role: 'assistant', content: 'Done.' }, done: true })
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const broken = call('write_file', {}).message as any;
      broken.tool_calls[0].function.arguments = '{"path": ';
      await new OllamaProvider().generate({
        model: 'default',
        messages: [{ role: 'user', content: 'x' }, broken],
      } as any);
      const sent = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
      expect(sent.messages[1].tool_calls[0].function.arguments).toEqual({});
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe.each([
    ['CRLF', '\r\n'],
    ['LF', '\n'],
  ])('a change in a file with %s line ends (BUG-065)', (_name, eol) => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    const text = (changed: number[]) =>
      lines.map((line, i) => (changed.includes(i) ? `changed ${i}` : line)).join(eol) + eol;
    const file = () => path.join(root, 'f.txt');
    let patch: string;

    beforeEach(async () => {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
      git('init', '-q');
      git('config', 'core.autocrlf', 'false');
      await fs.writeFile(file(), text([]));
      git('add', '.');
      git('-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'a');
      const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
      const copies = new GitWorktreeManager(root);
      const copy = `${root}-copy`;
      await copies.createWorktree(base.trim(), copy);
      try {
        await fs.writeFile(path.join(copy, 'f.txt'), text([2, 28]));
        patch = await copies.generatePatch(copy, base.trim());
      } finally {
        await copies.removeWorktree(copy);
      }
    });
    const accept = (hunks?: string[]) =>
      new ChangeSetManager(root).applyChangeSet(
        { id: 'c', status: 'pending', patch, changedFiles: ['f.txt'] } as any,
        hunks
      );

    it('can be accepted completely', async () => {
      expect(await accept()).toBe('accepted');
      expect(await fs.readFile(file(), 'utf8')).toBe(text([2, 28]));
    });

    it('can be accepted in part, for each part', async () => {
      const ids = extractPatchHunkIds(patch);
      expect(ids).toHaveLength(2);
      expect(ids.join()).not.toContain('\r');
      expect(await accept([ids[1]])).toBe('accepted');
      expect(await fs.readFile(file(), 'utf8')).toBe(text([28]));
    });
  });
});
