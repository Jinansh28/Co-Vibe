import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AssignableRoleSchema,
  ProjectMemberSummarySchema,
  type ProjectMemberSummary,
} from '@co-vibe/protocol';
import { Dialog } from '../../components/ui/Dialog.js';
import { apiUrl } from '../../lib/apiConfig.js';
import { ProjectIcon } from './ProjectIcon.js';

interface MembersDialogProps {
  project: { id: string; name: string; joinCode?: string };
  accessToken: string;
  onClose: () => void;
  /** The collaboration code was replaced, by a removal or by itself. */
  onCodeReplaced: (joinCode: string) => void;
  /** The server did not confirm a change of the code, so the code on the dashboard may be out of date. */
  onUncertain: () => void;
}

/** Codes had 6 characters before 2026-12-27, which is easier to guess. */
const CODE_LENGTH = 10;
const REPLACING = 'code';
const UNREACHABLE = 'Could not reach the project service. Check your connection and try again.';

/** The server decides who may do this. The controls only follow the role that it reported. */
export function MembersDialog({
  project,
  accessToken,
  onClose,
  onCodeReplaced,
  onUncertain,
}: MembersDialogProps) {
  const close = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const [members, setMembers] = useState<ProjectMemberSummary[]>();
  const [pending, setPending] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const isOwner = members?.some((member) => member.isYou && member.role === 'owner') ?? false;

  const call = useCallback(
    async (path: string, init?: RequestInit) => {
      const response = await fetch(
        apiUrl(`/api/v1/projects/${encodeURIComponent(project.id)}${path}`),
        {
          cache: 'no-store',
          ...init,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        }
      ).catch(() => {
        throw new Error(UNREACHABLE);
      });
      const body = await response.json().catch(() => null);
      if (!response.ok)
        throw new Error(
          typeof body?.message === 'string' ? body.message : 'The project service did not answer.'
        );
      return body;
    },
    [project.id, accessToken]
  );

  const load = useCallback(async () => {
    const parsed = ProjectMemberSummarySchema.array().safeParse((await call('/members')).members);
    if (!parsed.success) throw new Error('The server sent an invalid member list.');
    if (mounted.current) setMembers(parsed.data);
  }, [call]);

  const reload = useCallback(
    () =>
      load().catch((cause: Error) => {
        if (mounted.current) setMessage({ text: cause.message, error: true });
      }),
    [load]
  );

  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => {
      mounted.current = false;
    };
  }, [reload]);

  async function change(member: ProjectMemberSummary, init: RequestInit, done: string) {
    setPending(member.id);
    setMessage(undefined);
    let failure: string | undefined;
    try {
      const result = await call('/members/' + encodeURIComponent(member.id), init);
      if (typeof result?.joinCode === 'string') onCodeReplaced(result.joinCode);
    } catch (cause) {
      failure = (cause as Error).message;
      if (init.method === 'DELETE') onUncertain();
    }
    if (!mounted.current) return;
    setMessage(failure ? { text: failure, error: true } : { text: done, error: false });
    setRemoving(undefined);
    // The list always comes from the server, so it shows what was really saved.
    await reload();
    if (!mounted.current) return;
    setPending(undefined);
    close.current?.focus();
  }

  async function replaceCode() {
    setPending(REPLACING);
    setMessage(undefined);
    let failure: string | undefined;
    try {
      const result = await call('/join-code', { method: 'POST' });
      if (typeof result?.joinCode !== 'string') throw new Error('The server sent no new code.');
      onCodeReplaced(result.joinCode);
    } catch (cause) {
      failure = (cause as Error).message;
      onUncertain();
    }
    if (!mounted.current) return;
    setMessage(
      failure
        ? { text: failure, error: true }
        : { text: 'The code was replaced. The old one no longer works.', error: false }
    );
    setPending(undefined);
  }

  const changeRole = (member: ProjectMemberSummary, value: string) => {
    const role = AssignableRoleSchema.parse(value);
    void change(
      member,
      { method: 'PATCH', body: JSON.stringify({ role }) },
      `${member.name} is now ${role === 'editor' ? 'an editor' : 'a viewer'}.`
    );
  };

  return (
    <Dialog
      title="Members"
      description={`People with access to ${project.name}.`}
      icon={<ProjectIcon name="people" />}
      testId="members-dialog"
      initialFocus={close}
      onDismiss={onClose}
      footer={
        <button ref={close} className="cv-dialog-secondary" type="button" onClick={onClose}>
          Close
        </button>
      }
    >
      {members ? (
        <ul className="pd-members" aria-label="Members" aria-busy={Boolean(pending)}>
          {members.map((member) => (
            <li key={member.id}>
              <div className="pd-member-text">
                <strong>
                  {member.name}
                  {member.isYou && ' (you)'}
                </strong>
                {member.email && <small>{member.email}</small>}
              </div>
              {isOwner && member.role !== 'owner' ? (
                <div className="pd-member-actions">
                  <select
                    aria-label={`Role of ${member.name}`}
                    value={member.role}
                    disabled={Boolean(pending)}
                    onChange={(event) => changeRole(member, event.target.value)}
                  >
                    <option value="editor">Editor</option>
                    <option value="viewer">Viewer</option>
                  </select>
                  <button
                    className="pd-btn"
                    type="button"
                    disabled={Boolean(pending)}
                    onClick={() => setRemoving(member.id)}
                    aria-label={`Remove ${member.name}`}
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <span className={'pd-role pd-role-' + member.role}>{member.role}</span>
              )}
              {removing === member.id && (
                <div className="pd-member-confirm" role="group" aria-label="Confirm removal">
                  <p>
                    {member.name} loses access now. The collaboration code changes, so the old one
                    stops working for everyone.
                  </p>
                  <button
                    className="pd-btn"
                    type="button"
                    autoFocus
                    disabled={Boolean(pending)}
                    onClick={() => setRemoving(undefined)}
                  >
                    Keep
                  </button>
                  <button
                    className="pd-btn pd-danger"
                    type="button"
                    disabled={Boolean(pending)}
                    onClick={() =>
                      void change(member, { method: 'DELETE' }, `${member.name} was removed.`)
                    }
                  >
                    {pending === member.id ? 'Removing…' : 'Remove from project'}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        !message && <p role="status">Loading members…</p>
      )}
      {message && (
        <p
          className={message.error ? 'cv-form-alert' : 'pd-member-note'}
          role={message.error ? 'alert' : 'status'}
        >
          {message.text}
        </p>
      )}
      {!members && message && (
        <button className="pd-btn" type="button" onClick={() => void reload()}>
          Try again
        </button>
      )}
      {isOwner && project.joinCode && (
        <p className="pd-member-note">
          Invite people with the collaboration code <strong>{project.joinCode}</strong>. They join
          as editors.
          {project.joinCode.length < CODE_LENGTH &&
            ' This older code is short. Replace it to make it harder to guess.'}{' '}
          <button
            className="pd-btn"
            type="button"
            disabled={Boolean(pending)}
            onClick={() => void replaceCode()}
          >
            {pending === REPLACING ? 'Replacing…' : 'Replace code'}
          </button>
        </p>
      )}
    </Dialog>
  );
}

export default MembersDialog;
