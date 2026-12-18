import React, { useId, useRef, useState } from 'react';
import { JoinProjectSchema } from '@co-vibe/protocol';
import { Dialog } from '../../components/ui/Dialog.js';
import { useNotification } from '../../context/NotificationContext.js';
import { ProjectIcon } from './ProjectIcon.js';

export class InvalidJoinCodeError extends Error {}

interface JoinProjectModalProps {
  onClose: () => void;
  onJoin: (code: string) => Promise<() => Promise<void>>;
}

export function JoinProjectModal({ onClose, onJoin }: JoinProjectModalProps) {
  const { showNotification } = useNotification();
  const formId = useId();
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const [openWorkspace, setOpenWorkspace] = useState<() => Promise<void>>();
  const [phase, setPhase] = useState<'joining' | 'opening' | null>(null);
  const [error, setError] = useState<{ message: string; field: boolean }>();
  const busy = phase !== null;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const code = JoinProjectSchema.safeParse({ joinCode: input.current?.value });
    if (!code.success) {
      setError({ message: 'Collaboration code is required.', field: true });
      input.current?.focus();
      return;
    }

    pending.current = true;
    setError(undefined);
    try {
      let open = openWorkspace;
      if (!open) {
        setPhase('joining');
        open = await onJoin(code.data.joinCode);
        // Keep the confirmed membership when only workspace setup needs another attempt.
        const confirmedOpen = open;
        setOpenWorkspace(() => confirmedOpen);
      }
      setPhase('opening');
      await open();
      showNotification('Successfully joined project!', 'success');
      onClose();
    } catch (cause) {
      const field = cause instanceof InvalidJoinCodeError;
      setError({
        message:
          cause instanceof Error ? cause.message : 'Could not join the project. Please try again.',
        field,
      });
      if (field) input.current?.focus();
    } finally {
      pending.current = false;
      setPhase(null);
    }
  }

  return (
    <Dialog
      title="Join Project"
      description="Enter the collaboration code to join your team’s project."
      icon={<ProjectIcon name="people" />}
      testId="join-project-modal"
      initialFocus={input}
      busy={busy}
      onDismiss={onClose}
      footer={
        <>
          <button className="cv-dialog-secondary" type="button" disabled={busy} onClick={onClose}>
            {openWorkspace ? 'Close' : 'Cancel'}
          </button>
          <button
            className="cv-dialog-primary"
            type="submit"
            form={formId}
            data-testid="join-project-submit-btn"
            disabled={busy}
          >
            {phase === 'joining'
              ? 'Joining…'
              : phase === 'opening'
                ? 'Opening workspace…'
                : openWorkspace
                  ? 'Retry opening workspace'
                  : 'Join Project'}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate aria-busy={busy}>
        <div className="cv-field">
          <label htmlFor="joinCode">
            Collaboration Code <span aria-hidden="true">*</span>
          </label>
          <input
            id="joinCode"
            ref={input}
            name="joinCode"
            type="text"
            required
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Enter collaboration code"
            readOnly={busy || Boolean(openWorkspace)}
            aria-invalid={Boolean(error?.field)}
            aria-describedby={error ? formId + '-error' : undefined}
            onChange={() => setError(undefined)}
          />
          {error && (
            <small id={formId + '-error'} role="alert">
              {error.message}
            </small>
          )}
        </div>
      </form>
    </Dialog>
  );
}

export default JoinProjectModal;
