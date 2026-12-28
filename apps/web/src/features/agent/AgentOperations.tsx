import { useCallback, useEffect, useRef, useState } from 'react';
import { hidesScript, OperationViewSchema, type OperationView } from '@co-vibe/protocol';

const POLL_MS = 3_000;
/** For a run that another page may be watching, or that has no confirmed end. */
const SLOW_POLL_MS = 15_000;
const OPEN = ['pending', 'approved', 'executing'];

const LABELS: Record<OperationView['status'], string> = {
  pending: 'Waiting for a decision',
  denied: 'Not allowed',
  approved: 'Approved, starting',
  rejected: 'Not run: declined',
  expired: 'Not run: the time was over',
  cancelled: 'Not run: the run has ended or was cancelled',
  executing: 'Running',
  succeeded: 'Finished',
  failed: 'Finished with an error',
  stopped: 'Stopped',
  unknown: 'Result not confirmed',
};
const TOOLS: Record<OperationView['tool'], string> = {
  run_command: 'The agent wants to run a command',
  run_tests: 'The agent wants to run tests',
  automatic_tests: 'Automatic tests of the changes',
};

/**
 * Shows characters that a person cannot see, or that change the order of the text on the screen.
 * Otherwise a command could look like another one.
 */
export function visibleText(text: string): string {
  return text.replace(
    /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|[^\S ]|\p{Default_Ignorable_Code_Point}/gu,
    (character) => `\\u{${character.codePointAt(0)!.toString(16)}}`
  );
}

function Sandbox({ operation }: { operation: OperationView }) {
  const { memoryMb, timeoutMs } = operation.environment;
  return (
    <p>
      It runs once, in a new Docker container on{' '}
      {operation.yours ? 'your computer' : 'the computer of the person who started the run'}, with
      no network and at most {memoryMb} MB of memory for {timeoutMs / 1000} seconds. It can read and
      change only a temporary copy of the project, which is deleted afterwards. Project scripts can
      run any code inside the container.
    </p>
  );
}

function OperationCard({
  operation,
  canDecide,
  busy,
  onDecide,
}: {
  operation: OperationView;
  canDecide: boolean;
  busy: boolean;
  onDecide: (operation: OperationView, decision: 'approve' | 'reject') => void;
}) {
  const { command, cwd, preview, status, output } = operation;
  const scripts = Object.entries(preview.scripts);
  const files = preview.changedFiles.length + preview.moreChangedFiles;
  const pending = status === 'pending';
  const hidden = hidesScript(command, preview.scripts);
  return (
    <li className="ag-operation" data-testid="agent-operation" data-status={status}>
      <strong>{TOOLS[operation.tool]}</strong>
      <ol className="ag-operation-command" aria-label="Command, one argument per line">
        {command.map((argument, index) => (
          <li key={index}>
            <code>{argument ? visibleText(argument) : '(empty)'}</code>
          </li>
        ))}
      </ol>
      {cwd && (
        <p>
          In the folder <code>{visibleText(cwd)}</code>
        </p>
      )}
      {scripts.length > 0 && (
        <div>
          <p>This starts these scripts of package.json:</p>
          <ul>
            {scripts.map(([name, script]) => (
              <li key={name}>
                <code>
                  {visibleText(name)}: {visibleText(script)}
                </code>
              </li>
            ))}
          </ul>
        </div>
      )}
      {pending && hidden && (
        <p role="alert">This starts a script that cannot be shown, so it cannot be approved.</p>
      )}
      {pending && <Sandbox operation={operation} />}
      {files > 0 && (
        <details className="ag-details">
          <summary>
            Includes {files} changed {files === 1 ? 'file' : 'files'} of this run
          </summary>
          <ul>
            {preview.changedFiles.map((file) => (
              <li key={file}>{visibleText(file)}</li>
            ))}
            {preview.moreChangedFiles > 0 && <li>and {preview.moreChangedFiles} more</li>}
          </ul>
        </details>
      )}
      <small role="status">
        {LABELS[status]}
        {operation.exitCode !== null && ` (exit code ${operation.exitCode})`}
        {pending &&
          ` until ${new Date(operation.expiresAt).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })}`}
        {operation.reason && `. ${operation.reason}`}
      </small>
      {status === 'unknown' && (
        <p>Nobody can tell whether it ran completely. It is not repeated automatically.</p>
      )}
      {output && (
        <details className="ag-details">
          <summary>Output</summary>
          <pre>{output}</pre>
        </details>
      )}
      {pending && canDecide && operation.yours && (
        <div className="ag-operation-actions">
          <button
            type="button"
            className="ag-review-button"
            disabled={busy || hidden}
            onClick={() => onDecide(operation, 'approve')}
          >
            Run once
          </button>
          <button
            type="button"
            className="ag-text-button"
            disabled={busy}
            onClick={() => onDecide(operation, 'reject')}
          >
            Don’t run
          </button>
        </div>
      )}
      {pending && !operation.yours && (
        <small>Only the person who started this run can decide.</small>
      )}
    </li>
  );
}

/** The commands of a conversation, as the server has them. The server also decides who may act. */
export function AgentOperations({
  taskId,
  active,
  unfinished,
  changes,
  readOnly,
  request,
}: {
  taskId: string;
  /** This page is running the agent. */
  active: boolean;
  /** The server knows a run without an end, so new commands can appear. */
  unfinished: boolean;
  /** A new value asks the server again. */
  changes: number;
  readOnly: boolean;
  request: (path: string, init?: RequestInit) => Promise<Response>;
}) {
  const [operations, setOperations] = useState<OperationView[]>([]);
  const [problem, setProblem] = useState('');
  const [deciding, setDeciding] = useState(false);
  const requestRef = useRef(request);
  requestRef.current = request;
  const newest = useRef(0);

  const load = useCallback(async () => {
    const id = ++newest.current;
    const response = await requestRef
      .current(`/api/v1/agent/tasks/${encodeURIComponent(taskId)}/operations`)
      .catch(() => null);
    const body = response?.ok ? await response.json().catch(() => null) : null;
    const parsed = OperationViewSchema.array().safeParse(body?.operations);
    if (id === newest.current && parsed.success) setOperations(parsed.data);
  }, [taskId]);

  const open = operations.some(({ status }) => OPEN.includes(status));
  useEffect(() => {
    void load();
    return () => {
      newest.current++;
    };
  }, [load, changes, active]);
  useEffect(() => {
    if (!active && !open && !unfinished) return;
    // Nobody sees an answer in a hidden tab. It is loaded as soon as the tab is shown again.
    const refresh = () => {
      if (!document.hidden) void load();
    };
    const timer = setInterval(refresh, active || open ? POLL_MS : SLOW_POLL_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load, active, open, unfinished]);

  // A question waits for a limited time, so it must not appear below the visible part.
  const question = operations.find(({ status, yours }) => status === 'pending' && yours)?.id;
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (question && !readOnly) section.current?.scrollIntoView?.({ block: 'nearest' });
  }, [question, readOnly]);

  const decide = async ({ id, digest }: OperationView, decision: 'approve' | 'reject') => {
    setDeciding(true);
    setProblem('');
    const response = await requestRef
      .current(`/api/v1/agent/operations/${id}/${decision}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ digest }),
      })
      .catch(() => null);
    if (!response?.ok) {
      const body = await response?.json().catch(() => null);
      setProblem(
        typeof body?.message === 'string'
          ? body.message
          : 'The decision is not confirmed. Check the status below before you try again.'
      );
    }
    await load();
    setDeciding(false);
  };

  if (!operations.length) return null;
  return (
    <section ref={section} className="ag-review-card" aria-label="Commands of the agent">
      <div className="ag-review-heading">
        <span className="ag-status-dot" data-tone={open ? 'warning' : 'neutral'} />
        <strong>Commands</strong>
      </div>
      {problem && <p role="alert">{problem}</p>}
      <ul className="ag-operations">
        {operations.map((operation) => (
          <OperationCard
            key={operation.id}
            operation={operation}
            canDecide={!readOnly}
            busy={deciding}
            onDecide={(...choice) => void decide(...choice)}
          />
        ))}
      </ul>
    </section>
  );
}
