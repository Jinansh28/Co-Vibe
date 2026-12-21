import React, { useEffect, useRef, useState } from 'react';
import { Dialog } from '../../components/ui/Dialog.js';
import { ProjectIcon } from '../projects/ProjectIcon.js';
import { getApiBaseUrl } from '../../lib/apiConfig.js';
import { RUNTIME_URL } from '../../lib/runtimeConfig.js';
import { connectionLabels, type RuntimeConnection } from './useRuntimeConnection.js';
import './runtime.css';

export const RUNTIME_START_COMMAND = 'pnpm --filter @co-vibe/runtime exec tsx src/index.ts';

function CopyButton({ value, label }: { value: string; label: string }) {
  const [feedback, setFeedback] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      if (mounted.current) setFeedback('Copied');
    } catch {
      if (mounted.current) setFeedback('Select the text to copy manually.');
    }
  }
  return (
    <div className="rt-copy">
      <button
        className="rt-copy-button"
        type="button"
        onClick={() => void copy()}
        aria-label={label}
      >
        <ProjectIcon name="copy" />
        {feedback === 'Copied' ? 'Copied' : 'Copy'}
      </button>
      {feedback && (
        <span
          role="status"
          className={feedback === 'Copied' ? 'rt-copy-announcement' : 'rt-copy-feedback'}
        >
          {feedback}
        </span>
      )}
    </div>
  );
}

export function RuntimeConnectionDialog({
  runtime,
  workspaceName,
  readOnly = false,
}: {
  runtime: RuntimeConnection;
  workspaceName?: string | null;
  readOnly?: boolean;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!runtime.challenge) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [runtime.challenge]);
  const seconds = runtime.challenge
    ? Math.max(0, Math.ceil((runtime.challenge.expiresAt - now) / 1000))
    : 0;
  const expires = String(Math.floor(seconds / 60)) + ':' + String(seconds % 60).padStart(2, '0');
  const connected = runtime.state === 'connected';
  const setup = runtime.state !== 'connected';
  const worker = new URL(
    getApiBaseUrl() ||
      (['localhost', '127.0.0.1'].includes(window.location.hostname)
        ? 'http://localhost:8787'
        : window.location.origin),
    window.location.origin
  ).origin;
  return (
    <Dialog
      title="Local runtime"
      description={
        workspaceName
          ? 'Connect your development environment to ' + workspaceName + '.'
          : 'Connect your local development environment.'
      }
      icon={<ProjectIcon name="cube" />}
      initialFocus={closeRef}
      onDismiss={runtime.close}
      testId="runtime-connection-dialog"
      footer={
        <>
          <button ref={closeRef} className="cv-dialog-secondary" onClick={runtime.close}>
            Close
          </button>
          {runtime.attempt ? (
            <button className="cv-dialog-secondary" onClick={runtime.cancel}>
              Cancel pairing
            </button>
          ) : connected ? (
            <button className="cv-dialog-secondary" onClick={runtime.disconnect}>
              Disconnect
            </button>
          ) : (
            <button
              className="cv-dialog-primary"
              disabled={!runtime.canPair}
              onClick={() => void runtime.connect()}
            >
              {runtime.state === 'lost'
                ? 'Reconnect'
                : runtime.state === 'error'
                  ? 'Try again'
                  : 'Connect Runtime'}
            </button>
          )}
        </>
      }
    >
      <div className={'rt-state rt-' + runtime.state} role="status" aria-live="polite">
        <span className="rt-state-dot" />
        <div>
          <strong>{connectionLabels[runtime.state]}</strong>
          <p>
            {runtime.state === 'pairing'
              ? 'Waiting for approval in your local terminal.'
              : runtime.state === 'connecting'
                ? runtime.attempt === 'confirming'
                  ? 'Confirming the workspace grant with the daemon…'
                  : 'Checking the daemon and requesting a pairing code…'
                : connected
                  ? 'This workspace can send authenticated requests to the local daemon.'
                  : runtime.state === 'lost'
                    ? 'The previously confirmed connection is no longer available.'
                    : runtime.state === 'error'
                      ? 'Pairing could not be completed.'
                      : !runtime.checked
                        ? 'Checking for the local daemon…'
                        : runtime.status.status === 'unpaired'
                          ? 'Daemon detected. Pair this workspace to continue.'
                          : 'Start the local daemon to run your project.'}
          </p>
        </div>
        {runtime.state === 'connecting' && <span className="rt-spinner" aria-hidden="true" />}
      </div>
      {runtime.error && (
        <p role="alert" className="cv-form-alert rt-alert">
          {runtime.error}
        </p>
      )}
      {!runtime.error && runtime.status.detail && runtime.state !== 'connecting' && (
        <p className="rt-diagnostic">{runtime.status.detail}</p>
      )}
      {connected ? (
        <div className="rt-details">
          <dl>
            <div>
              <dt>Workspace</dt>
              <dd>{workspaceName || 'Current workspace'}</dd>
            </div>
            <div>
              <dt>Runtime address</dt>
              <dd>{new URL(RUNTIME_URL).origin}</dd>
            </div>
            {runtime.status.version && (
              <div>
                <dt>Daemon version</dt>
                <dd>{runtime.status.version}</dd>
              </div>
            )}
            {runtime.status.expiresAt && (
              <div>
                <dt>Browser access expires</dt>
                <dd>{new Date(runtime.status.expiresAt).toLocaleString()}</dd>
              </div>
            )}
          </dl>
          <p className="rt-note">
            Disconnect removes this browser’s workspace grant. The daemon and its running processes
            continue. Pair again to regain access.
          </p>
        </div>
      ) : null}
      {setup && (
        <>
          <p className="rt-purpose">
            The local runtime runs project files, terminal commands, builds, tests and local AI on
            your development machine.
          </p>
          <ol className="rt-steps">
            <li>
              <div>
                <strong>Start the daemon</strong>
                <p>In a local terminal, from the Co-Vibe repository root, run:</p>
                <div className="rt-command">
                  <code>{RUNTIME_START_COMMAND}</code>
                  <CopyButton value={RUNTIME_START_COMMAND} label="Copy terminal command" />
                </div>
                <p className="rt-note">
                  Configure <code>RUNTIME_SERVER_URL</code> to match your web app’s Worker ({worker}
                  ). Wait for “Listening on”. Keep this terminal open.
                </p>
              </div>
            </li>
            <li>
              <div>
                <strong>
                  {runtime.challenge ? 'Approve this workspace' : 'Request a pairing code'}
                </strong>
                {runtime.challenge ? (
                  <>
                    <p>
                      Enter the following six digits into the daemon terminal when prompted, then
                      press Enter.
                    </p>
                    <div className="rt-code">
                      <code data-testid="runtime-pairing-code">{runtime.challenge.code}</code>
                      <CopyButton
                        key={runtime.challenge.code}
                        value={runtime.challenge.code}
                        label="Copy pairing code"
                      />
                    </div>
                    <p className="rt-expiry">
                      Expires in <strong data-testid="runtime-code-expiry">{expires}</strong> ·
                      Single use
                    </p>
                  </>
                ) : (
                  <p>
                    When the daemon is running, select Connect Runtime to obtain a one-time code.
                    Enter it in the terminal prompt.
                  </p>
                )}
              </div>
            </li>
            <li>
              <div>
                <strong>Wait for confirmation</strong>
                <p>
                  Co-Vibe checks the daemon’s response before displaying Connected. If a command
                  fails, check the local terminal and retry when it is ready.
                </p>
              </div>
            </li>
          </ol>
          {!runtime.canPair && (
            <p className="rt-diagnostic">
              {readOnly
                ? 'Read-only workspace access does not permit runtime pairing.'
                : 'Open an authenticated workspace to start pairing.'}
            </p>
          )}
        </>
      )}
    </Dialog>
  );
}
