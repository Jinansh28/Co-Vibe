import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { DiffEditor } from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { DEFAULT_EDITOR_OPTIONS, getLanguageFromPath } from '../editor/editorConfig.js';
import {
  affectedPaths,
  hunkContents,
  isFinalReview,
  makeReviewModel,
  reviewStatusLabel,
  type DiffData,
  type ReviewContext,
  type ReviewOutcome,
  type ReviewSelection,
  type ReviewStatus,
} from './reviewModel.js';
import { performReviewAction } from './reviewService.js';
import { fetchRuntime } from '../../lib/runtimeConfig.js';
import { HunkSelector } from './HunkSelector.js';
import { FileIcon } from '../editor/FileIcon.js';
import './review.css';

export interface DiffViewerProps extends DiffData {
  readOnly?: boolean;
  runtimeUrl?: string;
  workspaceId?: string | null;
  accessToken?: string;
  context?: ReviewContext;
  initialSelection?: ReviewSelection;
  onSelectionChange?: (selection: ReviewSelection) => void;
  beforeApply?: (paths: string[]) => Promise<string | undefined>;
  onOutcome?: (outcome: ReviewOutcome) => void | string | Promise<void | string>;
  onBusyChange?: (busy: boolean) => void;
  onOpenFile?: (path: string, line: number) => void;
  onClose?: () => void;
  onAccept?: (id: string, hunks?: string[]) => void | Promise<void>;
  onReject?: (id: string) => void | Promise<void>;
}

export function DiffViewer(props: DiffViewerProps) {
  const { readOnly = false, context, runtimeUrl, workspaceId, changeSetId } = props;
  const reviewInstance = encodeURIComponent(useId());
  const [liveDiff, setLiveDiff] = useState<DiffData>();
  const diff = liveDiff ?? props;
  const model = useMemo(() => makeReviewModel(diff), [diff]);
  const [status, setStatus] = useState<ReviewStatus>(context?.status ?? 'pending');
  const [message, setMessage] = useState(context?.message ?? '');
  const [selection, setSelection] = useState<ReviewSelection | undefined>(
    props.initialSelection ??
      (context?.acceptedHunks
        ? { filePath: props.filePath, hunkIds: context.acceptedHunks }
        : undefined)
  );
  const [hunkIndex, setHunkIndex] = useState(0);
  const [filesVisible, setFilesVisible] = useState(true);
  const [checking, setChecking] = useState(
    Boolean(
      runtimeUrl && workspaceId && !readOnly && !isFinalReview(status) && status !== 'unavailable'
    )
  );
  const [retry, setRetry] = useState(0);
  const [availabilityError, setAvailabilityError] = useState(false);
  const [protectedProposal, setProtectedProposal] = useState(false);
  const latestReadOnly = useRef(readOnly);
  latestReadOnly.current = readOnly;
  const [confirmReject, setConfirmReject] = useState(false);
  const [appliedIds, setAppliedIds] = useState(context?.acceptedHunks);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 800);
  const [counts, setCounts] = useState<{ additions: number; removals: number }>();
  const busy = useRef(false);
  const [processing, setProcessing] = useState(false);
  const editorRef = useRef<editor.IStandaloneDiffEditor | null>(null);
  const listener = useRef<{ dispose(): void }>();
  const file = model.files.find((item) => item.path === selection?.filePath) ?? model.files[0];
  const chosen = (selection?.hunkIds ?? model.hunkIds).filter((id) => model.hunkIds.includes(id));
  const all = model.wholeAllowed && (!model.partial || chosen.length === model.hunkIds.length);
  const actionable =
    !readOnly && !context?.locked && !isFinalReview(status) && status !== 'unavailable';
  const locked =
    processing || checking || availabilityError || status === 'applying' || status === 'rejecting';
  const hunk = file.hunks[Math.min(hunkIndex, Math.max(0, file.hunks.length - 1))];
  const excerpt = file.original === undefined && hunk;
  const content = excerpt
    ? hunkContents(hunk)
    : { original: file.original ?? '', proposed: file.proposed ?? '' };
  const total = model.files.every(
    (item) => item.additions !== undefined && item.removals !== undefined
  )
    ? {
        additions: model.files.reduce((n, item) => n + (item.additions ?? 0), 0),
        removals: model.files.reduce((n, item) => n + (item.removals ?? 0), 0),
      }
    : model.files.length === 1
      ? counts
      : undefined;

  useEffect(() => {
    const resize = () => setNarrow(window.innerWidth < 800);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => () => listener.current?.dispose(), []);
  useEffect(() => {
    if (
      !runtimeUrl ||
      !workspaceId ||
      readOnly ||
      isFinalReview(context?.status ?? 'pending') ||
      context?.status === 'unavailable'
    )
      return;
    let cancelled = false;
    setChecking(true);
    setAvailabilityError(false);
    void (async () => {
      try {
        const response = await fetchRuntime(
          runtimeUrl + '/api/v1/changesets/' + encodeURIComponent(changeSetId),
          {},
          workspaceId
        );
        if (cancelled) return;
        if (response.status === 403) {
          setProtectedProposal(true);
          setAvailabilityError(true);
          setMessage(
            'This proposal could not be accessed. Check your workspace permissions or runtime connection.'
          );
          return;
        }
        if (response.status === 404) {
          setStatus('unavailable');
          const detail =
            'The runtime no longer has this pending proposal. Its outcome could not be confirmed.';
          setMessage(detail);
          void props.onOutcome?.({ changeSetId, status: 'unavailable', message: detail });
          return;
        }
        const raw = await response.json();
        const data = raw.changeSet ?? raw.changeset ?? raw;
        if (
          !response.ok ||
          (data.id ?? data.changeSetId) !== changeSetId ||
          typeof data.filePath !== 'string' ||
          typeof data.originalContent !== 'string' ||
          typeof data.modifiedContent !== 'string'
        )
          throw new Error('Unavailable');
        if (!cancelled) {
          setLiveDiff({ ...data, changeSetId });
          setProtectedProposal(false);
        }
      } catch {
        if (!cancelled) {
          setAvailabilityError(true);
          setMessage(
            'Could not verify the pending proposal with the runtime. Reconnect and try again.'
          );
        }
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [runtimeUrl, workspaceId, changeSetId, readOnly, retry, context?.status]);

  function select(path: string, ids = chosen) {
    const next = { filePath: path, hunkIds: ids };
    setSelection(next);
    props.onSelectionChange?.(next);
  }
  function toggle(ids: string[]) {
    select(
      file.path,
      ids.every((id) => chosen.includes(id))
        ? chosen.filter((id) => !ids.includes(id))
        : [...new Set([...chosen, ...ids])]
    );
  }
  function navigate(index: number) {
    setHunkIndex(index);
    const target = file.hunks[index];
    if (!excerpt && target) {
      editorRef.current?.getOriginalEditor().revealLineInCenter(Math.max(1, target.oldStart));
      editorRef.current?.getModifiedEditor().revealLineInCenter(Math.max(1, target.newStart));
    }
  }
  async function act(action: 'accept' | 'reject') {
    if (busy.current || locked || !actionable || (action === 'accept' && !all && !chosen.length))
      return;
    busy.current = true;
    setProcessing(true);
    props.onBusyChange?.(true);
    setConfirmReject(false);
    setMessage('');
    const previous = status;
    setStatus(action === 'accept' ? 'applying' : 'rejecting');
    const ids = all ? undefined : chosen;
    const paths = affectedPaths(model.files, ids);
    try {
      if (action === 'accept' && props.beforeApply) {
        const error = await props.beforeApply(paths);
        if (error) {
          setStatus(previous);
          setMessage(error);
          return;
        }
      }
      if (latestReadOnly.current) {
        setStatus(previous);
        setMessage('Write access is no longer available.');
        return;
      }
      const result = await performReviewAction(props, diff, action, ids);
      if (result.status === 'accepted') {
        result.affectedFiles = paths;
        setAppliedIds(result.acceptedHunks);
      }
      setStatus(result.status);
      setMessage(result.message ?? '');
      const feedback = await props.onOutcome?.(result);
      if (feedback) setMessage(feedback);
      if (result.status === 'accepted') await props.onAccept?.(changeSetId, result.acceptedHunks);
      if (result.status === 'rejected') await props.onReject?.(changeSetId);
    } catch {
      setMessage('Review could not finish. Check the runtime and editor before trying again.');
      setStatus((value) =>
        isFinalReview(value) || value === 'unconfirmed' ? value : 'apply_failed'
      );
    } finally {
      busy.current = false;
      setProcessing(false);
      props.onBusyChange?.(false);
    }
  }

  return (
    <section className="rv-viewer" data-testid="diff-viewer">
      <header className="rv-header">
        <div>
          <div className="rv-heading">
            <h2 id="review-title">Review changes</h2>
            <span role="status" className="rv-badge" data-status={status}>
              {checking ? 'Checking proposal…' : reviewStatusLabel(status)}
            </span>
          </div>
          <p>
            {context?.summary || 'AI-proposed workspace changes'}
            {context?.taskTitle && (
              <span className="rv-task" title={context.taskId}>
                {' '}
                · {context.taskTitle}
              </span>
            )}
          </p>
        </div>
        {props.onClose && (
          <button
            type="button"
            className="rv-icon"
            data-testid="close-modal-button"
            aria-label="Close diff review"
            disabled={processing}
            onClick={props.onClose}
          >
            ×
          </button>
        )}
      </header>
      <div className="rv-summary">
        <strong>
          {model.files.length} {model.files.length === 1 ? 'file' : 'files'}{' '}
          {model.files.every((item) => Boolean(item.unavailable)) ? 'in proposal' : 'changed'}
        </strong>
        {total && !protectedProposal && (
          <>
            <span className="rv-add">+{total.additions}</span>
            <span className="rv-remove">−{total.removals}</span>
          </>
        )}
        {diff.baseRevision && (
          <span title={diff.baseRevision}>Base {diff.baseRevision.slice(0, 9)}</span>
        )}
        {typeof diff.createdAt === 'number' && Number.isFinite(diff.createdAt) && (
          <time dateTime={new Date(diff.createdAt).toISOString()}>
            {new Date(diff.createdAt).toLocaleString()}
          </time>
        )}
      </div>
      {message && (
        <div
          className="rv-message"
          role={isFinalReview(status) ? 'status' : 'alert'}
          data-testid="diff-viewer-error"
        >
          {message}
          {availabilityError && (
            <button
              onClick={() => {
                setMessage('');
                setRetry((n) => n + 1);
              }}
            >
              Retry
            </button>
          )}
        </div>
      )}
      <div className="rv-content">
        <aside className="rv-files" aria-label="Changed files" hidden={!filesVisible}>
          <div className="rv-section-label">Changed files</div>
          {model.files.map((item) => (
            <div className="rv-file-row" key={item.path} data-active={item.path === file.path}>
              {model.partial && item.hunks.length > 0 && actionable && (
                <input
                  aria-label={'Include ' + item.path}
                  type="checkbox"
                  disabled={locked}
                  checked={item.hunks.every((h) => chosen.includes(h.id))}
                  ref={(input) => {
                    if (input)
                      input.indeterminate =
                        item.hunks.some((hunk) => chosen.includes(hunk.id)) &&
                        !item.hunks.every((hunk) => chosen.includes(hunk.id));
                  }}
                  onChange={() => toggle(item.hunks.map((h) => h.id))}
                />
              )}
              <button
                type="button"
                title={item.path}
                aria-current={item.path === file.path ? 'true' : undefined}
                disabled={checking}
                onClick={() => {
                  select(item.path);
                  setHunkIndex(0);
                }}
              >
                <span className="rv-file-name">
                  <FileIcon path={item.path} />
                  <span>{item.path}</span>
                </span>
                <small>
                  {item.kind}
                  {status === 'accepted'
                    ? !appliedIds || item.hunks.some((h) => appliedIds.includes(h.id))
                      ? ' · Applied'
                      : ' · Discarded'
                    : status === 'rejected'
                      ? ' · Rejected'
                      : ' · Proposed'}
                  {!protectedProposal &&
                    (item.additions !== undefined || (model.files.length === 1 && counts)) && (
                      <>
                        <b className="rv-add"> +{item.additions ?? counts?.additions}</b>
                        <b className="rv-remove"> −{item.removals ?? counts?.removals}</b>
                      </>
                    )}
                </small>
              </button>
            </div>
          ))}
          <HunkSelector
            filePath={file.path}
            hunks={file.hunks}
            activeIndex={hunkIndex}
            selectedIds={chosen}
            appliedIds={status === 'accepted' ? appliedIds : undefined}
            disabled={locked}
            onNavigate={navigate}
            onToggle={model.partial && actionable ? toggle : undefined}
          />
          {!model.partial && !file.unavailable && (
            <p className="rv-help">This proposal is reviewed and applied as a whole.</p>
          )}
        </aside>
        <div className="rv-diff">
          <div className="rv-diff-header">
            <button
              aria-label={filesVisible ? 'Hide changed files' : 'Show changed files'}
              aria-expanded={filesVisible}
              onClick={() => setFilesVisible((value) => !value)}
            >
              Files
            </button>
            <span title={file.path}>{file.path}</span>
            {props.onOpenFile &&
              (file.kind === 'modified' || (status === 'accepted' && file.kind === 'added')) && (
                <button
                  onClick={() => props.onOpenFile?.(file.path, Math.max(1, hunk?.newStart ?? 1))}
                  disabled={locked}
                >
                  Open file ↗
                </button>
              )}
          </div>
          <div className="rv-legend">
            <span className="rv-remove">Original</span>
            <span className="rv-add">Proposed</span>
            {excerpt && <small>Patch excerpt · hunk {hunkIndex + 1}</small>}
          </div>
          {checking ? (
            <div className="rv-empty" role="status">
              Checking pending proposal…
            </div>
          ) : protectedProposal ? (
            <div className="rv-empty">Review contents are unavailable.</div>
          ) : file.unavailable ? (
            <div className="rv-empty">{file.unavailable}</div>
          ) : (
            <div className="rv-editor">
              <DiffEditor
                key={file.path + ':' + (excerpt ? hunkIndex : 'full')}
                original={content.original}
                modified={content.proposed}
                originalModelPath={
                  'inmemory://review/' +
                  changeSetId +
                  '/' +
                  reviewInstance +
                  '/original/' +
                  encodeURIComponent(file.path) +
                  '/' +
                  (excerpt ? hunkIndex : 'full')
                }
                modifiedModelPath={
                  'inmemory://review/' +
                  changeSetId +
                  '/' +
                  reviewInstance +
                  '/proposed/' +
                  encodeURIComponent(file.path) +
                  '/' +
                  (excerpt ? hunkIndex : 'full')
                }
                language={getLanguageFromPath(file.path)}
                theme="vs-dark"
                keepCurrentOriginalModel
                keepCurrentModifiedModel
                onMount={(ed) => {
                  listener.current?.dispose();
                  editorRef.current = ed;
                  const reviewModels = ed.getModel();
                  // The React wrapper disposes models before the diff widget by default.
                  // Keep these private models until the widget has released its references.
                  ed.onDidDispose(() => {
                    if (editorRef.current === ed) editorRef.current = null;
                    queueMicrotask(() => {
                      if (reviewModels?.original && !reviewModels.original.isDisposed())
                        reviewModels.original.dispose();
                      if (reviewModels?.modified && !reviewModels.modified.isDisposed())
                        reviewModels.modified.dispose();
                    });
                  });
                  if (excerpt) {
                    ed.getOriginalEditor().updateOptions({
                      lineNumbers: (n) => String(n + hunk.oldStart - 1),
                    });
                    ed.getModifiedEditor().updateOptions({
                      lineNumbers: (n) => String(n + hunk.newStart - 1),
                    });
                  }
                  const update = () => {
                    const changes = ed.getLineChanges();
                    if (changes)
                      setCounts({
                        additions: changes.reduce(
                          (n, c) =>
                            n +
                            (c.modifiedEndLineNumber
                              ? c.modifiedEndLineNumber - c.modifiedStartLineNumber + 1
                              : 0),
                          0
                        ),
                        removals: changes.reduce(
                          (n, c) =>
                            n +
                            (c.originalEndLineNumber
                              ? c.originalEndLineNumber - c.originalStartLineNumber + 1
                              : 0),
                          0
                        ),
                      });
                  };
                  listener.current = ed.onDidUpdateDiff(update);
                  update();
                }}
                options={{
                  ...DEFAULT_EDITOR_OPTIONS,
                  readOnly: true,
                  originalEditable: false,
                  renderSideBySide: !narrow,
                  useInlineViewWhenSpaceIsLimited: true,
                  automaticLayout: true,
                  minimap: { enabled: false },
                  wordWrap: narrow ? 'on' : 'off',
                  ignoreTrimWhitespace: false,
                }}
              />
            </div>
          )}
        </div>
      </div>
      <footer className="rv-footer">
        <div>
          {isFinalReview(status)
            ? status === 'accepted'
              ? 'The runtime confirmed the application.'
              : 'The runtime confirmed rejection.'
            : readOnly || context?.locked
              ? 'Read-only review'
              : status === 'unavailable'
                ? 'Review actions unavailable'
                : model.partial
                  ? chosen.length + ' of ' + model.hunkIds.length + ' hunks selected'
                  : 'Whole changeset'}
          {actionable && model.partial && !all && chosen.length > 0 && (
            <small>Unselected changes will be discarded.</small>
          )}
          {actionable && status === 'unconfirmed' && (
            <small>Applying it again is safe: this computer never applies it twice.</small>
          )}
        </div>
        <div className="rv-actions">
          {actionable ? (
            <>
              {confirmReject ? (
                <>
                  <button onClick={() => setConfirmReject(false)}>Cancel</button>
                  <button
                    className="rv-reject"
                    data-testid="confirm-reject-button"
                    onClick={() => void act('reject')}
                  >
                    Confirm rejection
                  </button>
                </>
              ) : (
                <>
                  {status !== 'unconfirmed' && (
                    <button
                      className="rv-reject"
                      data-testid="reject-button"
                      disabled={locked}
                      onClick={() => setConfirmReject(true)}
                    >
                      Reject all
                    </button>
                  )}
                  <button
                    className="rv-primary"
                    data-testid="accept-button"
                    disabled={locked || (!all && !chosen.length)}
                    onClick={() => void act('accept')}
                  >
                    {status === 'applying'
                      ? 'Applying…'
                      : all
                        ? 'Apply all changes'
                        : 'Apply selected changes'}
                  </button>
                </>
              )}
            </>
          ) : (
            props.onClose && (
              <button className="rv-primary" onClick={props.onClose} disabled={processing}>
                Return to editor
              </button>
            )
          )}
        </div>
      </footer>
    </section>
  );
}
