import { presenceName, presenceColorIndex } from '@co-vibe/collaboration';
import {
  collaborationLabels,
  collaborationDescriptions,
  type CollaborationSnapshot,
  type CollaborationState,
  type Participant,
  type PresenceProfile,
} from './presence.js';
import './presence.css';

export function signedInName(
  user?: { email?: string; user_metadata?: Record<string, unknown> } | null
) {
  const name = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email;
  return presenceName(typeof name === 'string' ? name : 'You');
}
function roleTitle(role: string) {
  return role.charAt(0).toUpperCase() + role.slice(1);
}
export function Avatar({ participant }: { participant: Participant }) {
  const initials = participant.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => [...part][0].toUpperCase())
    .join('');
  return (
    <span
      className={
        'cv-avatar cv-remote-' + participant.color + (participant.local ? ' cv-avatar-local' : '')
      }
      title={participant.name + (participant.local ? ' (you)' : '')}
      aria-hidden="true"
    >
      {initials}
    </span>
  );
}
function withLocal(snapshot: CollaborationSnapshot, identity: PresenceProfile): Participant[] {
  if (snapshot.participants.some((person) => person.local)) return snapshot.participants;
  return [
    {
      clientId: 0,
      name: identity.name,
      userId: identity.userId,
      color: presenceColorIndex(identity.userId || identity.name),
      local: true,
      role: identity.role,
    },
    ...snapshot.participants,
  ];
}
export function CollaborationBadge({
  state,
  onRetry,
  compact = false,
}: {
  state: CollaborationState;
  onRetry?: () => void;
  compact?: boolean;
}) {
  return (
    <span
      className={'cv-connection cv-' + state + (compact ? ' cv-compact' : '')}
      title={collaborationDescriptions[state]}
    >
      <span className="cv-connection-dot" aria-hidden="true" />
      <span role="status">{collaborationLabels[state]}</span>
      {(state === 'failed' || state === 'offline' || state === 'reconnecting') && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          aria-label="Retry collaboration"
          title="Retry collaboration"
        >
          ↻
        </button>
      )}
    </span>
  );
}
export function PresenceAvatars({
  snapshot,
  identity,
  onShow,
}: {
  snapshot: CollaborationSnapshot;
  identity: PresenceProfile;
  onShow?: () => void;
}) {
  const participants = withLocal(snapshot, identity);
  const count = snapshot.participants.length;
  return (
    <button
      type="button"
      className="cv-avatars"
      onClick={onShow}
      aria-label={'View active collaborators, ' + count + ' connected'}
      aria-description={'Signed in as ' + identity.name}
      title={participants.map((person) => person.name + (person.local ? ' (you)' : '')).join(', ')}
    >
      <span className="cv-avatar-stack">
        {participants.slice(0, 3).map((person) => (
          <Avatar key={person.clientId} participant={person} />
        ))}
        {participants.length > 3 && (
          <span className="cv-avatar cv-overflow">+{participants.length - 3}</span>
        )}
      </span>
      <span className="cv-count">{count} online</span>
    </button>
  );
}
export function PresencePanel({
  snapshot,
  identity,
  onRetry,
  accessState,
}: {
  snapshot: CollaborationSnapshot;
  identity: PresenceProfile;
  onRetry?: () => void;
  accessState?: string;
}) {
  const participants = withLocal(snapshot, identity);
  return (
    <section className="cv-presence-panel" aria-label="Collaboration presence">
      <header>
        <h2>Collaborators</h2>
        <span>{snapshot.participants.length} online</span>
      </header>
      <div className="cv-presence-status">
        <CollaborationBadge state={snapshot.state} onRetry={onRetry} />
        <p>
          {accessState === 'denied'
            ? 'Workspace access was denied. Return to Projects or retry.'
            : accessState === 'checking'
              ? 'Checking workspace permissions…'
              : accessState === 'unavailable'
                ? 'Could not verify workspace access. Retry to continue.'
                : collaborationDescriptions[snapshot.state]}
        </p>
      </div>
      <ul className="cv-participants">
        {participants.map((person) => (
          <li key={person.clientId}>
            <Avatar participant={person} />
            <div className="cv-person-info">
              <strong title={person.name}>
                {person.name}
                {person.local && <small> (you)</small>}
              </strong>
              <span>
                {person.activeFile ? (
                  <span title={person.activeFile}>Viewing {person.activeFile}</span>
                ) : snapshot.state === 'connected' ? (
                  'In workspace'
                ) : (
                  'Not connected'
                )}
              </span>
            </div>
            {person.role && (
              <span
                className="cv-role"
                title={
                  person.local ? 'Your workspace permission' : 'Role reported by this participant'
                }
              >
                {roleTitle(person.role)}
                {!person.local && '*'}
              </span>
            )}
          </li>
        ))}
      </ul>
      {snapshot.state === 'connected' && snapshot.participants.length <= 1 && (
        <p className="cv-presence-note">No other collaborators connected.</p>
      )}
      {snapshot.participants.some((person) => !person.local && person.role) && (
        <p className="cv-presence-note">* Role reported by participant.</p>
      )}
      {identity.role === 'viewer' && (
        <p className="cv-read-only cv-presence-note">
          Read-only access. You can view shared files and presence.
        </p>
      )}
    </section>
  );
}
