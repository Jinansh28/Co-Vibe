import React, { useEffect, useRef, useState } from 'react';
import { useEditorStore } from './useEditorStore.js';
import { FileIcon } from './FileIcon.js';
import { Dialog } from '../../components/ui/Dialog.js';
import './editor.css';

export const TabManager: React.FC<{ readOnly?: boolean }> = ({ readOnly = false }) => {
  const { openFiles, activeFilePath, setActiveFile, closeFile, files, saveFile } = useEditorStore();
  const active = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeFilePath]);
  function requestClose(path: string) {
    if (files?.[path]?.saving) return;
    if (files?.[path]?.dirty) {
      setError(false);
      setClosing(path);
    } else closeFile(path);
  }
  async function saveAndClose() {
    if (readOnly || !closing || busy) return;
    setBusy(true);
    const saved = await saveFile?.(closing);
    const latest = useEditorStore.getState().files[closing];
    if (saved && !latest?.dirty) {
      closeFile(closing);
      setClosing(null);
    } else setError(true);
    setBusy(false);
  }
  if (!openFiles.length) return null;
  return (
    <>
      <div data-testid="editor-tab-bar" className="ed-tabs" aria-label="Open files">
        {openFiles.map((path, index) => {
          const selected = path === activeFilePath,
            status = files?.[path];
          return (
            <div
              key={path}
              className="ed-tab"
              data-active={selected}
              data-testid={selected ? 'active-editor-tab' : 'editor-tab'}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  requestClose(path);
                }
              }}
            >
              <button
                ref={selected ? active : undefined}
                className="ed-tab-select"
                aria-current={selected ? 'true' : undefined}
                title={path}
                onClick={() => setActiveFile(path)}
                onKeyDown={(e) => {
                  const offset = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                  if (!offset) return;
                  e.preventDefault();
                  const next = (index + offset + openFiles.length) % openFiles.length;
                  setActiveFile(openFiles[next]);
                  const tabs =
                    e.currentTarget.parentElement?.parentElement?.querySelectorAll<HTMLButtonElement>(
                      '.ed-tab-select'
                    );
                  tabs?.[next]?.focus();
                }}
              >
                <FileIcon path={path} />
                <span>{path.split('/').pop()}</span>
              </button>
              {status?.saving ? (
                <span className="ed-tab-state" role="status" title="Saving">
                  …
                </span>
              ) : status?.dirty ? (
                <span className="ed-dirty" title="Unsaved changes" aria-label="Unsaved changes" />
              ) : null}
              <button
                className="ed-tab-close"
                aria-label={'Close Tab ' + path}
                title="Close Tab"
                disabled={status?.saving}
                onClick={() => requestClose(path)}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      {closing && (
        <Dialog
          title="Unsaved changes"
          description={
            'Save changes to ' +
            closing +
            ' before closing? Closing without saving discards local edits. Changes already shared with collaborators remain in the shared document.'
          }
          initialFocus={cancel}
          busy={busy}
          onDismiss={() => setClosing(null)}
          footer={
            <>
              <button
                ref={cancel}
                className="cv-dialog-secondary"
                disabled={busy}
                onClick={() => setClosing(null)}
              >
                Cancel
              </button>
              <button
                className="cv-dialog-secondary"
                disabled={busy}
                onClick={() => {
                  closeFile(closing);
                  setClosing(null);
                }}
              >
                Close without saving
              </button>
              <button
                className="cv-dialog-primary"
                disabled={readOnly || busy}
                onClick={() => void saveAndClose()}
              >
                {busy ? 'Saving…' : 'Save and close'}
              </button>
            </>
          }
        >
          {error && <p role="alert">Could not save all changes. Keep the tab open or retry.</p>}
        </Dialog>
      )}
    </>
  );
};
