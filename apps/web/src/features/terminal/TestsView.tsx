import { useEffect, useMemo, useState } from 'react';
import type { RuntimeConnectionStatus } from '../../lib/runtimeConfig.js';
import type { TerminalSession } from './useTerminalStore.js';
import { TerminalOutput } from './TerminalOutput.js';
import { summarizeTestOutput } from './testOutput.js';

type Config = { kind: 'checking' | 'available' | 'empty' | 'unavailable'; detail?: string };
const EMPTY_LINES: TerminalSession['lines'] = [];

export function TestsView({
  visible,
  session,
  runtimeStatus,
  readOnly,
  knownFiles,
  onReadConfig,
  onRun,
  onStop,
  onNavigate,
  onFix,
}: {
  visible: boolean;
  session?: TerminalSession;
  runtimeStatus?: RuntimeConnectionStatus;
  readOnly: boolean;
  knownFiles: string[];
  onReadConfig?: (path: string) => Promise<string>;
  onRun?: () => void;
  onStop?: () => void;
  onNavigate?: (file: string, line: number, column: number) => void;
  onFix?: (output: string) => void;
}) {
  const [config, setConfig] = useState<Config>({ kind: 'checking' });
  const [expanded, setExpanded] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const paired = runtimeStatus === 'paired';
  useEffect(() => {
    if (!visible || readOnly || !paired || !onReadConfig) return;
    let current = true;
    setConfig({ kind: 'checking' });
    const timer = setTimeout(() => {
      if (current) {
        current = false;
        setConfig({ kind: 'unavailable' });
      }
    }, 5000);
    onReadConfig('package.json')
      .then((content) => {
        if (!current) return;
        clearTimeout(timer);
        const data = JSON.parse(content);
        const script = data?.scripts?.test;
        setConfig(
          typeof script === 'string' && script.trim() && !/no test specified/i.test(script)
            ? { kind: 'available', detail: script }
            : { kind: 'empty' }
        );
      })
      .catch((error) => {
        if (!current) return;
        clearTimeout(timer);
        setConfig({
          kind: /ENOENT|no such file/i.test(error instanceof Error ? error.message : '')
            ? 'empty'
            : 'unavailable',
        });
      });
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [visible, readOnly, paired, onReadConfig, refresh]);
  const lines = session?.lines ?? EMPTY_LINES;
  const summary = useMemo(() => summarizeTestOutput(lines, knownFiles), [lines, knownFiles]);
  const outcome = session?.outcome;
  const exit =
    outcome?.kind === 'exited'
      ? outcome.exitCode
      : [...lines].reverse().find((line) => line.stream === 'exit')?.exitCode;
  const status = readOnly
    ? 'Read-only'
    : session?.isRunning
      ? 'Running tests'
      : outcome?.kind === 'stopped'
        ? 'Stopped'
        : outcome?.kind === 'error'
          ? 'Execution error'
          : summary.noTests
            ? 'No tests detected'
            : summary.runnerUnavailable
              ? 'Test runner unavailable'
              : summary.failed
                ? 'Tests failed'
                : exit === 0
                  ? summary.passed !== undefined && summary.passed > 0
                    ? 'Passed'
                    : 'Test command completed'
                  : exit !== undefined
                    ? 'Test command failed'
                    : !paired
                      ? 'Test runner unavailable'
                      : config.kind === 'available'
                        ? 'Tests available'
                        : config.kind === 'empty'
                          ? 'No test script detected'
                          : config.kind === 'unavailable'
                            ? 'Test discovery unavailable'
                            : onReadConfig
                              ? 'Checking test configuration…'
                              : 'No test run yet';
  const tone = session?.isRunning
    ? 'running'
    : exit === 0 && !summary.noTests && !summary.failed
      ? 'success'
      : Boolean(summary.failed) || (exit !== undefined && exit !== 0) || outcome?.kind === 'error'
        ? 'error'
        : 'neutral';
  const hasFailure =
    !session?.isRunning &&
    (Boolean(summary.failed) || outcome?.kind === 'error' || (exit !== undefined && exit !== 0)) &&
    !summary.noTests &&
    !summary.runnerUnavailable;
  const canRun = !readOnly && paired && Boolean(onRun) && !session?.isRunning;
  const elapsed =
    session?.startedAt && session.endedAt !== undefined
      ? ((session.endedAt - session.startedAt) / 1000).toFixed(1) + ' s'
      : undefined;
  return (
    <div className="td-tests">
      <div className="td-test-toolbar">
        <div className="td-test-heading">
          <span className={'td-process td-' + tone}>
            <i />
            {status}
          </span>
          {exit !== undefined && <span className="td-muted">Exit {exit}</span>}
          {summary.duration ? (
            <span className="td-muted">{summary.duration}</span>
          ) : (
            elapsed && <span className="td-muted">{elapsed} elapsed</span>
          )}
        </div>
        <div className="td-toolbar-actions">
          {session?.isRunning ? (
            <button
              className="td-button"
              onClick={onStop}
              disabled={readOnly || !onStop || !paired}
            >
              Stop
            </button>
          ) : (
            <button className="td-button td-primary" onClick={onRun} disabled={!canRun}>
              {session ? 'Rerun tests' : 'Run tests'}
            </button>
          )}
          {paired && !readOnly && onReadConfig && (
            <button
              className="td-button"
              title="Refresh test configuration"
              aria-label="Refresh test configuration"
              onClick={() => setRefresh((n) => n + 1)}
            >
              ↻
            </button>
          )}
        </div>
      </div>
      {readOnly ? (
        <div className="td-message td-permission">
          Test execution requires workspace edit access.
        </div>
      ) : (
        <>
          <div className="td-test-summary">
            {config.kind === 'available' && paired && (
              <span title={config.detail} className="td-test-script">
                <code>npm test</code>
                <span>{config.detail}</span>
              </span>
            )}
            {(summary.passed !== undefined || summary.failed !== undefined) && (
              <span className="td-muted">Reported</span>
            )}
            {summary.passed !== undefined && (
              <span className="td-result td-success">{summary.passed} passed</span>
            )}
            {summary.failed !== undefined && (
              <span className="td-result td-error">{summary.failed} failed</span>
            )}
            {summary.skipped !== undefined && (
              <span className="td-result">{summary.skipped} skipped</span>
            )}
            {summary.suites && <span className="td-muted">Suites: {summary.suites}</span>}
            {hasFailure && onFix && lines.length > 0 && (
              <button
                className="td-button td-ai"
                onClick={() => onFix(lines.map((line) => line.chunk || '').join(''))}
              >
                Fix with AI
              </button>
            )}
          </div>
          {hasFailure && summary.locations.length > 0 && (
            <div className="td-test-failures">
              <button
                className="td-file-toggle"
                aria-expanded={expanded}
                onClick={() => setExpanded((n) => !n)}
              >
                {expanded ? '▾' : '▸'} Failure locations ({summary.locations.length})
              </button>
              {expanded &&
                summary.locations.map((location) => (
                  <button
                    className="td-location"
                    key={location.file + ':' + location.line + ':' + location.column}
                    title={location.file}
                    onClick={() =>
                      onNavigate?.(location.file, location.line ?? 1, location.column ?? 1)
                    }
                    disabled={!onNavigate}
                  >
                    <span>{location.file}</span>
                    {location.line !== undefined && (
                      <small>
                        L{location.line}
                        {location.column !== undefined ? ' C' + location.column : ''}
                      </small>
                    )}
                  </button>
                ))}
            </div>
          )}
          <TerminalOutput
            lines={lines}
            sessionKey={(session?.id ?? 'tests-empty') + ':' + (session?.startedAt ?? 0)}
            visible={visible}
            empty={
              <div className="td-message" data-testid="tests-empty-state">
                <strong>
                  {!paired
                    ? 'Test runner unavailable'
                    : config.kind === 'empty'
                      ? 'No npm test script detected'
                      : session?.isRunning
                        ? 'Running tests…'
                        : 'No test run yet'}
                </strong>
                <span>
                  {!paired
                    ? 'Connect the local runtime to execute tests.'
                    : config.kind === 'empty'
                      ? 'Add a test script in package.json, then refresh or run the suite.'
                      : 'Run the workspace test command to see its output and reported results.'}
                </span>
              </div>
            }
          />
        </>
      )}
    </div>
  );
}
