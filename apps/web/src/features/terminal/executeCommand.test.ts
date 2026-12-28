// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeCommand, parseCommandLine } from './executeCommand.js';
import { useTerminalStore } from './useTerminalStore.js';
const encoder = new TextEncoder();
function response(parts: string[]) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(encoder.encode(part));
        controller.close();
      },
    })
  );
}
describe('structured command execution', () => {
  beforeEach(() => {
    useTerminalStore.getState().resetSessions();
    vi.restoreAllMocks();
  });
  it('parses command arguments including quotes without evaluating a shell', () => {
    expect(parseCommandLine('node "src/my file.js" --name "two words"')).toEqual([
      'node',
      'src/my file.js',
      '--name',
      'two words',
    ]);
    expect(() => parseCommandLine('npm test | other')).toThrow('single command');
    expect(() => parseCommandLine('node "unfinished')).toThrow('Close the quoted');
  });
  it('decodes split NDJSON and a final exit record without a newline', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        response([
          '{"stream":"system","executionId":"exec-1","chunk":"started\\n"}\n{"strea',
          'm":"stdout","chunk":"hello\\n"}\n{"stream":"exit","exitCode":0}',
        ])
      );
    expect(await executeCommand('default', 'npm', ['test'])).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(useTerminalStore.getState().sessions[0]).toMatchObject({
      isRunning: false,
      outcome: { kind: 'exited', exitCode: 0 },
      command: ['npm', 'test'],
      cwd: '.',
    });
    expect(useTerminalStore.getState().sessions[0].lines.at(-1)).toEqual({
      stream: 'exit',
      exitCode: 0,
    });
  });
  it('reports an HTTP refusal and a disconnected stream as execution errors', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ error: 'sandbox unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(response(['{"stream":"stdout","chunk":"partial"}\n']));
    expect(await executeCommand('default', 'npm', ['test'])).toBe(-1);
    expect(useTerminalStore.getState().sessions[0].outcome).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('sandbox unavailable'),
    });
    expect(await executeCommand('default', 'npm', ['test'])).toBe(-1);
    expect(useTerminalStore.getState().sessions[0].outcome).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('without a confirmed exit'),
    });
  });
  it('explains a command that the rules of the runtime refuse (BUG-092)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ ok: false, error: 'POLICY_VIOLATION' }, { status: 403 })
    );
    await executeCommand('default', 'gcc', ['main.c'], 'fixture-workspace');
    const text = JSON.stringify(useTerminalStore.getState().sessions);
    expect(text).toContain('The runtime does not allow this command');
    expect(text).not.toContain('POLICY_VIOLATION');
  });

  it('retains a genuine failed exit and a runtime timeout', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        response([
          '{"stream":"stderr","chunk":"assertion failed"}\n{"stream":"exit","exitCode":1}\n',
        ])
      )
      .mockResolvedValueOnce(
        response([
          '{"stream":"system","chunk":"[Timeout] Process timed out"}\n{"stream":"exit","exitCode":-1}\n',
        ])
      );
    expect(await executeCommand('default', 'npm', ['test'])).toBe(1);
    expect(useTerminalStore.getState().sessions[0].outcome).toEqual({
      kind: 'exited',
      exitCode: 1,
    });
    expect(await executeCommand('default', 'npm', ['test'])).toBe(-1);
    expect(useTerminalStore.getState().sessions[0].outcome).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('Timeout'),
    });
  });
  it('ignores late stream output after a workspace change', async () => {
    let resolve!: (response: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((r) => {
          resolve = r;
        })
    );
    useTerminalStore.getState().activateScope('account-a/workspace-a');
    const pending = executeCommand('default', 'npm', ['test']);
    useTerminalStore.getState().activateScope('account-b/workspace-b');
    resolve(
      response(['{"stream":"stdout","chunk":"private output"}\n{"stream":"exit","exitCode":0}\n'])
    );
    expect(await pending).toBeNull();
    expect(useTerminalStore.getState().sessions[0].lines).toEqual([]);
  });
});
