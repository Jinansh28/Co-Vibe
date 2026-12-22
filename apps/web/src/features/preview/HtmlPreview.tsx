import { useCallback, useEffect, useRef, useState } from 'react';
import { ResizeHandle, type ResizeHandleProps } from '../../components/layout/ResizeHandle.js';
import { capturePreview, supportsPreviewCapture } from './capturePreview.js';
import './preview.css';

export const previewSandbox = 'allow-scripts allow-modals';

export function externalPreviewDocument(html: string) {
  const escaped = html
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return (
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Co-Vibe HTML Preview</title></head><body style="margin:0"><iframe title="HTML Preview" sandbox="' +
    previewSandbox +
    '" style="position:fixed;inset:0;border:0;width:100%;height:100%" srcdoc="' +
    escaped +
    '"></iframe></body></html>'
  );
}

export class PreviewUnavailable extends Error {}

interface HtmlPreviewProps {
  filePath: string;
  getContent: () => string | Promise<string>;
  visible?: boolean;
  split?: Pick<ResizeHandleProps, 'currentSize' | 'minSize' | 'maxSize' | 'onResize' | 'onReset'>;
  onClose: () => void;
  onCaptureSnapshot?: (snapshot: { base64: string; filePath: string }) => void;
}

type Phase = 'loading' | 'reloading' | 'ready' | 'error' | 'unavailable';

export function HtmlPreview({
  filePath,
  getContent,
  visible = true,
  split,
  onClose,
  onCaptureSnapshot,
}: HtmlPreviewProps) {
  const [rendered, setRendered] = useState<{ html: string; revision: number } | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [viewport, setViewport] = useState<'fit' | 'phone' | 'tablet'>('fit');
  const [captureError, setCaptureError] = useState('');
  const [capturing, setCapturing] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const capture = useRef<AbortController | null>(null);
  const latestLoader = useRef(getContent);
  latestLoader.current = getContent;
  const loading = phase === 'loading' || phase === 'reloading';
  const supported = supportsPreviewCapture();

  const load = useCallback(async (reload: boolean) => {
    const id = ++request.current;
    setPhase(reload ? 'reloading' : 'loading');
    setError('');
    setCaptureError('');
    try {
      const html = await latestLoader.current();
      if (id !== request.current) return;
      setRendered({ html, revision: id });
    } catch (reason) {
      if (id !== request.current) return;
      setPhase(reason instanceof PreviewUnavailable ? 'unavailable' : 'error');
      setError(reason instanceof Error ? reason.message : 'The HTML source could not be read.');
    }
  }, []);

  useEffect(() => {
    void load(false);
    return () => {
      request.current++;
    };
  }, [load, filePath]);

  useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => {
      request.current++;
      setPhase('error');
      setError('The preview did not finish loading. Check the source or try reloading.');
    }, 15000);
    return () => window.clearTimeout(timer);
  }, [loading, phase, rendered?.revision]);

  useEffect(() => {
    if (!visible || !onCaptureSnapshot) capture.current?.abort();
    return () => capture.current?.abort();
  }, [visible, onCaptureSnapshot, filePath]);

  const handleCapture = async () => {
    if (!surface.current || !onCaptureSnapshot || capture.current || phase !== 'ready') return;
    const controller = new AbortController();
    capture.current = controller;
    setCapturing(true);
    setCaptureError('');
    try {
      const base64 = await capturePreview(surface.current, controller.signal);
      if (!controller.signal.aborted) onCaptureSnapshot({ base64, filePath });
    } catch (reason) {
      if (!controller.signal.aborted)
        setCaptureError(
          reason instanceof Error ? reason.message : 'Unable to capture the preview.'
        );
    } finally {
      if (capture.current === controller) {
        capture.current = null;
        setCapturing(false);
      }
    }
  };

  const openExternal = () => {
    if (!rendered) return;
    const url = URL.createObjectURL(
      new Blob([externalPreviewDocument(rendered.html)], { type: 'text/html;charset=utf-8' })
    );
    window.open(url, '_blank', 'noopener,noreferrer');
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const status = {
    loading: 'Loading preview…',
    reloading: 'Reloading preview…',
    ready: 'HTML source loaded',
    error: 'Preview error',
    unavailable: 'Preview unavailable',
  }[phase];

  return (
    <section
      className="ws-preview"
      aria-label="HTML preview"
      data-testid="html-preview-pane"
      hidden={!visible}
      style={{ minWidth: 0, minHeight: 0, ...(split && { flexBasis: split.currentSize }) }}
    >
      {split && (
        <ResizeHandle
          edge="left"
          label="Resize preview"
          testId="preview-resize-handle"
          {...split}
        />
      )}
      <header className="preview-toolbar" data-testid="html-preview-toolbar">
        <div className="preview-heading">
          <span className="preview-title">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <rect x="3" y="4" width="18" height="15" rx="2" />
              <path d="M3 8h18 M8 22h8" />
            </svg>{' '}
            Preview
          </span>
          <span className="preview-source" title={filePath} data-testid="html-preview-badge">
            {filePath}
          </span>
          <button
            className="preview-close"
            aria-label="Close"
            title="Close preview"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="preview-actions">
          <button
            onClick={() => void load(true)}
            disabled={loading || capturing}
            aria-label="Refresh"
            title="Reload HTML source"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path d="M20 11a8 8 0 1 0-2 7M20 4v7h-7" />
            </svg>{' '}
            Reload
          </button>
          <button
            disabled={phase !== 'ready'}
            onClick={openExternal}
            aria-label="Open in New Tab"
            title="Open a separate sandboxed copy"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path d="M13 4h7v7m0-7L10 14m7-1v7H4V7h7" />
            </svg>{' '}
            Open
          </button>
          <select
            aria-label="Preview viewport"
            value={viewport}
            onChange={(event) => setViewport(event.target.value as typeof viewport)}
            disabled={capturing}
          >
            <option value="fit">Fit</option>
            <option value="phone">Phone</option>
            <option value="tablet">Tablet</option>
          </select>
          <button
            className="preview-snapshot"
            onClick={() => void handleCapture()}
            disabled={!supported || !onCaptureSnapshot || capturing || phase !== 'ready'}
            title={
              supported
                ? 'Select this browser tab to capture only the preview'
                : 'Preview capture is unavailable in this browser'
            }
            aria-label="Snapshot to AI"
            data-testid="snapshot-to-ai-btn"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path d="M3 7h4l2-3h6l2 3h4v13H3z" />
              <circle cx="12" cy="13" r="4" />
            </svg>{' '}
            {capturing ? 'Capturing…' : 'Snapshot to AI'}
          </button>
        </div>
        <div className="preview-status" role="status">
          <span data-phase={phase} />
          {capturing ? 'Choose the current Co-Vibe browser tab' : status}
        </div>
      </header>
      {error && (
        <div className="preview-message" role="alert">
          <strong>{status}</strong>
          <p>{error}</p>
          {rendered && <p>The last loaded source is still displayed.</p>}
          <button onClick={() => void load(true)}>Retry</button>
        </div>
      )}
      {captureError && (
        <div className="preview-message" role="alert">
          {captureError}
        </div>
      )}
      {!onCaptureSnapshot && (
        <div className="preview-notice">Snapshot attachment requires workspace edit access.</div>
      )}
      {!supported && onCaptureSnapshot && (
        <div className="preview-notice">
          Visual capture requires a browser with tab element capture support.
        </div>
      )}
      <div className="preview-stage">
        {rendered && (
          <div ref={surface} className="preview-surface" data-viewport={viewport}>
            <iframe
              key={rendered.revision}
              title="HTML Preview"
              data-testid="html-preview-iframe"
              srcDoc={rendered.html}
              sandbox={previewSandbox}
              onLoad={() => {
                if (request.current === rendered.revision) {
                  setPhase('ready');
                  setError('');
                }
              }}
              onError={() => {
                if (request.current === rendered.revision) {
                  setPhase('error');
                  setError('The HTML document could not be loaded.');
                }
              }}
            />
          </div>
        )}
        {loading && (
          <div className="preview-loading">
            <span aria-hidden="true" className="preview-spinner" />
            <strong>{status}</strong>
            <span>Reading the selected HTML source.</span>
          </div>
        )}
        {!rendered && !loading && (
          <div className="preview-empty">
            Open an available HTML file or retry the source connection.
          </div>
        )}
      </div>
    </section>
  );
}
export default HtmlPreview;
