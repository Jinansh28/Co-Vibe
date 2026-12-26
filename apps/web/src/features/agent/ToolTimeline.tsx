import { useState } from 'react';
import type { ReviewContext, ReviewStatus } from '../changeset/reviewModel.js';
import type { ActivityEvent, AgentTaskRecord, DiffData } from './agentHistory.js';
import { changesForTask, statusLabel } from './agentHistory.js';

function toolReturned(event: ActivityEvent, events: ActivityEvent[], index: number) {
  if (event.stepName !== 'Execute Tool') return false;
  const tool = /^Executing tool (.+)$/.exec(event.message)?.[1];
  if (!tool) return false;
  for (let next = index + 1; next < events.length; next++) {
    const later = events[next];
    if (later.runId !== event.runId) break;
    if (later.stepName === 'Tool Result' && later.message === 'Tool ' + tool + ' finished')
      return true;
    if (later.stepName === 'Execute Tool' && later.message === event.message) break;
  }
  return false;
}

function eventStatus(
  event: ActivityEvent,
  events: ActivityEvent[],
  index: number,
  current: boolean
) {
  if (event.source === 'user') return { label: 'Submitted', tone: 'neutral' };
  if (event.state === 'FAILED') return { label: 'Failed', tone: 'error' };
  if (event.state === 'CANCELLED') return { label: 'Cancelled', tone: 'warning' };
  if (event.diffData || event.state === 'AWAITING_APPROVAL')
    return { label: 'Review', tone: 'warning' };
  if (event.stepName === 'Tool Result' || toolReturned(event, events, index))
    return { label: 'Returned', tone: 'neutral' };
  if (event.state === 'SUCCESS') return { label: 'Returned', tone: 'success' };
  if (event.state === 'PENDING') return { label: 'Pending', tone: 'neutral' };
  if (!current) return { label: 'Started', tone: 'neutral' };
  return {
    label:
      event.state === 'PLANNING'
        ? 'Planning'
        : event.state === 'REPAIRING'
          ? 'Repairing'
          : 'Running',
    tone: 'working',
  };
}

export function ActivityIcon({ event }: { event: ActivityEvent }) {
  const text = (event.stepName + ' ' + event.message).toLowerCase();
  const path =
    event.state === 'FAILED'
      ? 'M12 8v5m0 3h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z'
      : event.diffData || /write_file|edit_file/.test(text)
        ? 'm4 20 4-1 11-11-3-3L5 16l-1 4Z M14 7l3 3'
        : /command|test|shell/.test(text)
          ? 'M3 5h18v14H3zM6 9l3 3-3 3m6 0h5'
          : /read_file|list_dir|context|search/.test(text)
            ? 'M15 15l5 5M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z'
            : event.state === 'SUCCESS'
              ? 'm5 12 4 4 10-10'
              : 'M12 3v18M3 12h18M6 6l12 12M18 6 6 18';
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

export function SnapshotImage({
  image,
  className,
  testId,
}: {
  image: { mimeType?: string; base64: string };
  className?: string;
  testId?: string;
}) {
  const [failedSource, setFailedSource] = useState('');
  const mime = image.mimeType || 'image/png';
  const source = 'data:' + mime + ';base64,' + image.base64;
  if (
    failedSource === source ||
    !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)
  )
    return <span>Image attachment unavailable</span>;
  return (
    <img
      className={className}
      data-testid={testId}
      src={source}
      onError={() => setFailedSource(source)}
      alt="Visual snapshot"
    />
  );
}

function EventDetails({ event }: { event: ActivityEvent }) {
  if (event.message.length > 220 || event.message.includes('\n')) {
    return (
      <details className="ag-details">
        <summary>View details</summary>
        <pre>{event.message}</pre>
      </details>
    );
  }
  return <p className="ag-event-message">{event.message}</p>;
}

export function ToolTimeline({
  events,
  executing,
}: {
  events: ActivityEvent[];
  executing?: boolean;
}) {
  return (
    <ol
      className="ag-timeline"
      aria-label="Conversation and agent activity"
      data-testid="agent-timeline"
    >
      {events.map((event, index) => {
        const latest = Boolean(executing && index === events.length - 1);
        const status = eventStatus(event, events, index, latest);
        const user = event.source === 'user' || event.stepName === 'User Request';
        const response = event.stepName === 'Task Complete' || event.stepName === 'Explanation';
        return (
          <li
            key={event.runId + '-' + index}
            className={user ? 'ag-user-message' : response ? 'ag-response' : 'ag-activity'}
            data-tone={status.tone}
          >
            <div className="ag-event-header">
              {!user && (
                <span className="ag-event-icon">
                  <ActivityIcon event={event} />
                </span>
              )}
              <strong>
                {user
                  ? 'You'
                  : response
                    ? 'Co-Vibe AI'
                    : event.stepName === 'Task Completed'
                      ? 'Execution result'
                      : event.stepName}
              </strong>
              <span className="ag-event-status" data-tone={status.tone}>
                {latest && status.tone === 'working' && <span className="ag-pulse" />}
                {status.label}
              </span>
            </div>
            {user || response ? (
              <p className="ag-message-text">{event.message}</p>
            ) : (
              <EventDetails event={event} />
            )}
            {event.snippet && (
              <details className="ag-details ag-context-details">
                <summary>
                  {event.snippet.filePath} · L{event.snippet.startLine}–{event.snippet.endLine}
                </summary>
                <pre>{event.snippet.code}</pre>
              </details>
            )}
            {event.image && <SnapshotImage image={event.image} className="ag-message-image" />}
          </li>
        );
      })}
    </ol>
  );
}

export function ChangeReviewCard({
  task,
  events,
  executing,
  readOnly,
  onReviewDiff,
}: {
  task: AgentTaskRecord | null;
  events: ActivityEvent[];
  executing: boolean;
  readOnly: boolean;
  onReviewDiff?: (diff: DiffData, context?: ReviewContext) => void;
}) {
  const changes = changesForTask(task, events);
  if (!changes.length) return null;
  const pending = changes.filter((change) => change.status === 'pending');
  const files = new Set(changes.flatMap((change) => change.files));
  const summaryFor = (id: string) => {
    const proposal = events.find((event) => event.diffData?.changeSetId === id);
    const response =
      proposal &&
      events
        .filter((event) => event.runId === proposal.runId && event.stepName === 'Task Complete')
        .at(-1);
    return response?.message || proposal?.message;
  };
  return (
    <section
      className="ag-review-card"
      aria-label="Proposed changes"
      data-testid="agent-review-card"
    >
      <div className="ag-review-heading">
        <span className="ag-status-dot" data-tone={pending.length ? 'warning' : 'neutral'} />
        <strong>{pending.length ? 'Changes awaiting approval' : 'Change review'}</strong>
      </div>
      <p>
        {files.size
          ? files.size + (files.size === 1 ? ' affected file' : ' affected files')
          : 'File details unavailable'}
      </p>
      {pending.length > 0 && (
        <p>
          {executing
            ? 'The agent is still working. Proposed changes require your review.'
            : 'Review the proposed changes before applying them.'}
        </p>
      )}
      <ul className="ag-change-list">
        {changes.map((change) => {
          const waiting = change.unsaved === 'waiting';
          // Only the person who approved it has it on their computer.
          const others = change.status === 'unconfirmed' && change.decidedByYou === false;
          const reviewable =
            !readOnly &&
            !waiting &&
            !others &&
            ['pending', 'conflicted', 'unconfirmed', 'apply_failed'].includes(change.status);
          return (
            <li key={change.id}>
              <span title={change.files.join(', ')}>{change.files.join(', ') || 'Changeset'}</span>
              <small>
                {change.status === 'pending'
                  ? waiting
                    ? 'Not saved yet. You can review it once it is saved.'
                    : 'Pending approval'
                  : change.outcome?.acceptedHunks?.length
                    ? 'Applied selected hunks'
                    : statusLabel(change.status)}
              </small>
              {change.outcome?.message && <small>{change.outcome.message}</small>}
              {change.diff && onReviewDiff && (
                <button
                  type="button"
                  className="ag-review-button"
                  data-testid={reviewable ? 'review-diff-button' : 'view-diff-button'}
                  onClick={() =>
                    onReviewDiff(change.diff!, {
                      taskId: task?.id,
                      taskTitle: task?.prompt,
                      summary: summaryFor(change.id),
                      status: (change.status === 'stale'
                        ? 'unavailable'
                        : change.status) as ReviewStatus,
                      message: change.outcome?.message,
                      acceptedHunks: change.outcome?.acceptedHunks,
                      saved: Boolean(task?.serverTask && change.unsaved !== 'local'),
                      locked: !reviewable,
                    })
                  }
                >
                  {reviewable ? 'Review changes' : 'View changes'} <span aria-hidden="true">↗</span>
                </button>
              )}
              {change.status === 'pending' && !change.diff && (
                <small>Review details unavailable</small>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function SavedRunDetails({ task }: { task: AgentTaskRecord }) {
  const conversations = task.timelineEvents?.length
    ? task.conversations?.slice(0, task.savedConversationCount || 0)
    : task.conversations;
  if (!conversations?.length && !task.toolCalls?.length && !task.runs?.length) return null;
  return (
    <section className="ag-saved-details">
      {conversations?.map((entry, index) => (
        <article key={index} className={entry.role === 'user' ? 'ag-user-message' : 'ag-response'}>
          <strong>
            {entry.role === 'user' ? 'You' : entry.role === 'assistant' ? 'Co-Vibe AI' : entry.role}
          </strong>
          <p className="ag-message-text">{entry.content}</p>
        </article>
      ))}
      {!!task.toolCalls?.length && (
        <details className="ag-details">
          <summary>Saved tool activity ({task.toolCalls.length})</summary>
          {task.toolCalls.map((call, index) => (
            <div key={call.id || index} className="ag-recorded-tool">
              <strong>{call.toolName}</strong>
              <small>
                {call.error ? 'Failed' : call.completedAt || call.result ? 'Returned' : 'Started'}
              </small>
              {(call.error || call.result) && <pre>{call.error || call.result}</pre>}
            </div>
          ))}
        </details>
      )}
      {!!task.runs?.length && (
        <details className="ag-details">
          <summary>Recorded runs ({task.runs.length})</summary>
          {task.runs.map((run) => (
            <div key={run.id} className="ag-recorded-tool">
              <strong>{run.status ? statusLabel(run.status) : 'Run recorded'}</strong>
              {run.startedAt && <small>{new Date(run.startedAt).toLocaleString()}</small>}
              {run.errorMessage && <pre>{run.errorMessage}</pre>}
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
