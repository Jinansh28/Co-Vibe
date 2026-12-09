import React, { useId, useRef, useState } from 'react';
import { CreateProjectSchema, type CreateProjectInput } from '@co-vibe/protocol';
import { Dialog } from '../../components/ui/Dialog.js';
import { useNotification } from '../../context/NotificationContext.js';
import { ProjectIcon } from './ProjectIcon.js';

interface CreateProjectModalProps {
  onClose: () => void;
  onCreateProject: (data: CreateProjectInput) => Promise<() => Promise<void>>;
}

export function CreateProjectModal({ onClose, onCreateProject }: CreateProjectModalProps) {
  const { showNotification } = useNotification();
  const id = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const repoRef = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  // Once the project exists, retries must open that project, never create another.
  const openCreatedWorkspace = useRef<() => Promise<void>>();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; repoUrl?: string; request?: string }>({});
  const confirmed = Boolean(openCreatedWorkspace.current);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const fields = new FormData(event.currentTarget);
    const parsed = CreateProjectSchema.safeParse({
      name: fields.get('name'),
      description: String(fields.get('description') || '').trim() || undefined,
      repoUrl: String(fields.get('repoUrl') || '').trim() || undefined,
    });
    if (!parsed.success) {
      const issues = parsed.error.flatten().fieldErrors;
      setErrors({ name: issues.name?.[0], repoUrl: issues.repoUrl?.[0] });
      (issues.name ? nameRef : repoRef).current?.focus();
      return;
    }
    pending.current = true;
    setBusy(true);
    setErrors({});
    try {
      openCreatedWorkspace.current ??= await onCreateProject(parsed.data);
      await openCreatedWorkspace.current();
      showNotification('Project created successfully!', 'success');
      onClose();
    } catch (error) {
      setErrors({
        request:
          error instanceof Error
            ? error.message
            : 'Could not create the project. Please try again.',
      });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      testId="create-project-modal"
      title="Create Project"
      description="Start a new project and invite your team."
      icon={<ProjectIcon name="cube" />}
      initialFocus={nameRef}
      busy={busy}
      onDismiss={onClose}
      footer={
        <>
          <button className="cv-dialog-secondary" type="button" onClick={onClose} disabled={busy}>
            {confirmed ? 'Close' : 'Cancel'}
          </button>
          <button
            className="cv-dialog-primary"
            type="submit"
            form={id}
            data-testid="create-project-submit-btn"
            disabled={busy}
          >
            {busy
              ? confirmed
                ? 'Opening workspace…'
                : 'Creating…'
              : confirmed
                ? 'Retry opening workspace'
                : 'Create Project'}
          </button>
        </>
      }
    >
      <form id={id} onSubmit={submit} noValidate aria-busy={busy}>
        {errors.request && (
          <p className="cv-form-alert" role="alert">
            {errors.request}
          </p>
        )}
        <div className="cv-field">
          <label htmlFor={id + '-name'}>
            Project Name <span aria-hidden="true">*</span>
          </label>
          <input
            id={id + '-name'}
            name="name"
            ref={nameRef}
            placeholder="e.g. My Awesome Project"
            required
            readOnly={busy || confirmed}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? id + '-name-error' : undefined}
            onChange={() => {
              if (errors.name) setErrors({ ...errors, name: undefined });
            }}
          />
          {errors.name && (
            <small id={id + '-name-error'} role="alert">
              {errors.name}
            </small>
          )}
        </div>
        <div className="cv-field">
          <label htmlFor={id + '-description-field'}>
            Description <em>(optional)</em>
          </label>
          <textarea
            id={id + '-description-field'}
            name="description"
            rows={2}
            placeholder="A short description…"
            readOnly={busy || confirmed}
          />
        </div>
        <div className="cv-field">
          <label htmlFor={id + '-url'}>
            Repository URL <em>(optional)</em>
          </label>
          <input
            id={id + '-url'}
            ref={repoRef}
            name="repoUrl"
            type="url"
            placeholder="https://github.com/owner/repo"
            readOnly={busy || confirmed}
            aria-invalid={Boolean(errors.repoUrl)}
            aria-describedby={errors.repoUrl ? id + '-url-error' : undefined}
            onChange={() => {
              if (errors.repoUrl) setErrors({ ...errors, repoUrl: undefined });
            }}
          />
          {errors.repoUrl && (
            <small id={id + '-url-error'} role="alert">
              {errors.repoUrl}
            </small>
          )}
        </div>
      </form>
    </Dialog>
  );
}

export default CreateProjectModal;
