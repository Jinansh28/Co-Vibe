import { fetchRuntime } from '../../lib/runtimeConfig.js';
import { useTerminalStore, type TerminalLine, type TerminalSession } from './useTerminalStore.js';

type Outcome = NonNullable<TerminalSession['outcome']>;

function isTerminalLine(value: unknown): value is TerminalLine {
  if (!value || typeof value !== 'object') return false;
  const line = value as TerminalLine;
  return (
    ['stdout', 'stderr', 'system', 'exit'].includes(line.stream) &&
    (line.chunk === undefined || typeof line.chunk === 'string') &&
    (line.executionId === undefined || typeof line.executionId === 'string') &&
    (line.stream !== 'exit' || Number.isInteger(line.exitCode))
  );
}

export async function executeCommand(
  sessionId: string,
  cmd: string,
  args: string[],
  workspaceId?: string | null
): Promise<number | null> {
  const controller = new AbortController();
  const store = useTerminalStore.getState();
  store.startExecution(sessionId, [cmd, ...args], '.', controller, workspaceId);
  const current = () =>
    useTerminalStore.getState().sessions.find((s) => s.id === sessionId)?.abortController ===
    controller;
  let terminalError: Outcome | undefined;
  function append(line: TerminalLine) {
    if (!current()) return;
    if (line.executionId) store.setSessionRunning(sessionId, true, line.executionId, controller);
    store.appendLine(sessionId, line);
    if (line.stream === 'system' && /^\[(?:Error|Timeout|Killed)\]/.test(line.chunk || '')) {
      terminalError = {
        kind: line.chunk?.startsWith('[Killed]') ? 'stopped' : 'error',
        message: line.chunk?.trim() || 'Runtime execution ended.',
      };
    }
  }
  function finish(outcome: Outcome) {
    if (current()) store.finishExecution(sessionId, controller, outcome);
  }
  function fail(message: string) {
    append({ stream: 'system', chunk: '[Error] ' + message + '\n' });
    finish({ kind: 'error', message });
    return -1;
  }
  function consume(raw: string): number | undefined {
    if (!raw.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      append({ stream: 'stdout', chunk: raw + '\n' });
      return;
    }
    if (!isTerminalLine(parsed)) return;
    append(parsed);
    if (parsed.stream === 'exit') return parsed.exitCode;
  }
  try {
    const response = await fetchRuntime(
      '/api/v1/exec',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cmd, args, cwd: '.' }),
        signal: controller.signal,
      },
      workspaceId || undefined
    );
    if (!current()) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok || !response.body) {
      const body = await response.text().catch(() => response.statusText);
      let detail = body;
      try {
        const data = JSON.parse(body);
        if (typeof data.error === 'string') detail = data.error;
      } catch {
        /* A plain HTTP response is also usable. */
      }
      if (detail === 'POLICY_VIOLATION')
        return fail(
          `The runtime does not allow this command: "${cmd}". It allows node, npm, pnpm, npx, git and vitest, and refuses some of their options.`
        );
      return fail('Runtime returned ' + response.status + (detail ? ': ' + detail : ''));
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let exitCode: number | undefined;
    try {
      while (current()) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        if (done && buffer) lines.push(buffer);
        for (const line of lines) {
          const result = consume(line);
          if (result !== undefined) exitCode = result;
        }
        if (exitCode !== undefined || done) break;
      }
      if (!current()) {
        await reader.cancel().catch(() => {});
        return null;
      }
      if (exitCode === undefined)
        return fail('The execution stream ended without a confirmed exit status.');
      finish(terminalError ?? { kind: 'exited', exitCode });
      return exitCode;
    } finally {
      reader.releaseLock();
    }
  } catch (error) {
    if (!current() || controller.signal.aborted) return null;
    return fail(
      error instanceof Error
        ? 'Execution connection failed: ' + error.message
        : 'Execution connection failed.'
    );
  }
}

// Commands are submitted as argv directly to the existing runtime policy. Quotes
// delimit arguments; shell expansion, pipelines and command chaining are unsupported.
export function parseCommandLine(input: string): string[] {
  const args: string[] = [];
  let token = '',
    quote: string | null = null,
    started = false;
  for (let i = 0; i < input.length; i++) {
    const character = input[i];
    if (
      character === '\\' &&
      quote !== "'" &&
      i + 1 < input.length &&
      /[\s"'\\]/.test(input[i + 1])
    ) {
      token += input[++i];
      started = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      else token += character;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      started = true;
    } else if (/\s/.test(character)) {
      if (started) {
        args.push(token);
        token = '';
        started = false;
      }
    } else if (/[|;&<>]/.test(character)) {
      throw new Error('Enter a single command and its arguments.');
    } else {
      token += character;
      started = true;
    }
  }
  if (quote) throw new Error('Close the quoted argument before running the command.');
  if (started) args.push(token);
  if (!args[0]) throw new Error('Enter a command.');
  return args;
}
