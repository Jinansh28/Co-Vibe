import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from './useEditorStore.js';
import { flattenFileTree, useFiles } from './useFiles.js';
import { FileIcon } from './FileIcon.js';
import { ProjectIcon } from '../projects/ProjectIcon.js';
import './editor.css';
import { sharedFileTree, type Participant } from '../collaboration/presence.js';
import { Avatar } from '../collaboration/PresencePanel.js';

export interface FileItem {
  id: string;
  name: string;
  type: 'file' | 'folder';
  children?: FileItem[];
}
interface FileTreeProps {
  workspaceId?: string | null;
  workspaceName?: string | null;
  readOnly?: boolean;
  sharedFiles?: string[];
  participants?: Participant[];
}
const NO_FILES: string[] = [];
function InlineInput({
  type,
  onSubmit,
  onCancel,
}: {
  type: 'file' | 'folder';
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="ed-create">
      <FileIcon path="" folder={type === 'folder'} />
      <input
        ref={ref}
        aria-label={'New ' + type + ' name'}
        type="text"
        placeholder={'Name'}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onSubmit(e.currentTarget.value);
          if (e.key === 'Escape') onCancel();
        }}
        onBlur={(e) => {
          if (e.currentTarget.value.trim()) onSubmit(e.currentTarget.value);
          else onCancel();
        }}
      />
    </div>
  );
}
export const FileTree: React.FC<FileTreeProps> = ({
  workspaceId,
  workspaceName,
  readOnly = false,
  sharedFiles = NO_FILES,
  participants = [],
}) => {
  const { activeFilePath, openFile, closeFile, openFiles, files } = useEditorStore();
  const {
    fileTree: runtimeTree,
    fetchTree,
    createFileOrFolder,
    deleteFileOrFolder,
    isLoading: runtimeLoading,
    error: runtimeError,
  } = useFiles(workspaceId);
  const fileTree = readOnly ? sharedFileTree(sharedFiles) : runtimeTree;
  // Everyone has their own copy of the project. An editor's list comes from their own computer,
  // so files that only other people have are listed separately.
  const sharedByOthers = useMemo(() => {
    if (readOnly || (runtimeLoading && !runtimeTree.length)) return [];
    const own = new Set(flattenFileTree(runtimeTree));
    return sharedFileTree(sharedFiles.filter((path) => !own.has(path)));
  }, [readOnly, runtimeLoading, runtimeTree, sharedFiles]);
  const isLoading = !readOnly && runtimeLoading;
  const error = !readOnly && runtimeError;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [creation, setCreation] = useState<{ type: 'file' | 'folder'; basePath: string } | null>(
    null
  );
  const [operationError, setOperationError] = useState('');
  const creating = useRef(false);
  const tree = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!readOnly) fetchTree();
    else setCreation(null);
  }, [fetchTree, readOnly]);
  useEffect(() => {
    if (!activeFilePath) return;
    const parts = activeFilePath.split('/').slice(0, -1);
    setExpanded((prev) => ({
      ...prev,
      ...Object.fromEntries(parts.map((_, i) => [parts.slice(0, i + 1).join('/'), true])),
    }));
  }, [activeFilePath]);
  function toggle(path: string) {
    setExpanded((prev) => ({ ...prev, [path]: !prev[path] }));
  }
  function start(type: 'file' | 'folder', basePath = '') {
    if (readOnly) return;
    setOperationError('');
    setCreation({ type, basePath });
    if (basePath) setExpanded((prev) => ({ ...prev, [basePath]: true }));
  }
  async function create(name: string) {
    if (readOnly || !creation || creating.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setCreation(null);
      return;
    }
    creating.current = true;
    try {
      await createFileOrFolder(
        creation.basePath ? creation.basePath + '/' + trimmed : trimmed,
        creation.type
      );
      setCreation(null);
    } catch (err) {
      setOperationError(err instanceof Error ? err.message : 'Could not create entry.');
    } finally {
      creating.current = false;
    }
  }
  async function remove(item: FileItem) {
    if (readOnly) return;
    const paths = openFiles.filter(
      (path) => path === item.id || (item.type === 'folder' && path.startsWith(item.id + '/'))
    );
    if (paths.some((path) => files?.[path]?.saving)) {
      setOperationError('Wait until saving finishes before deleting.');
      return;
    }
    const dirty = paths.some((path) => files?.[path]?.dirty);
    if (
      !confirm(
        'Are you sure you want to delete ' +
          item.id +
          '?' +
          (dirty ? ' This includes unsaved changes.' : '')
      )
    )
      return;
    try {
      await deleteFileOrFolder(item.id);
      if (item.type === 'file') closeFile(item.id);
      else paths.forEach(closeFile);
    } catch (err) {
      setOperationError(err instanceof Error ? err.message : 'Could not delete entry.');
    }
  }
  function navigate(e: React.KeyboardEvent<HTMLButtonElement>, item: FileItem) {
    if (e.key === 'ArrowRight' && item.type === 'folder') {
      e.preventDefault();
      setExpanded((prev) => ({ ...prev, [item.id]: true }));
    } else if (e.key === 'ArrowLeft' && item.type === 'folder') {
      e.preventDefault();
      setExpanded((prev) => ({ ...prev, [item.id]: false }));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const rows = Array.from(
        tree.current?.querySelectorAll<HTMLButtonElement>('.ed-tree-entry') || []
      );
      rows[rows.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }
  }
  function renderItem(item: FileItem, own = !readOnly) {
    const folder = item.type === 'folder',
      open = Boolean(expanded[item.id]),
      selected = activeFilePath === item.id;
    const visiting = participants.filter(
      (person) => !person.local && person.activeFile === item.id
    );
    return (
      <div key={item.id} className="ed-tree-node">
        <div className="ed-tree-row" data-selected={selected}>
          <button
            className="ed-tree-entry"
            title={item.id}
            aria-label={item.name}
            aria-description={
              visiting.length
                ? 'Viewing: ' + visiting.map((person) => person.name).join(', ')
                : undefined
            }
            aria-expanded={folder ? open : undefined}
            aria-current={selected ? 'true' : undefined}
            onClick={() => (folder ? toggle(item.id) : openFile(item.id))}
            onKeyDown={(e) => navigate(e, item)}
          >
            <span className={'ed-tree-arrow' + (open ? ' expanded' : '')}>
              {folder && <ProjectIcon name="chevron" />}
            </span>
            <FileIcon path={item.name} folder={folder} expanded={open} />
            <span className="ed-tree-name">{item.name}</span>
            {visiting.length > 0 && (
              <span
                className="cv-tree-participants"
                title={visiting.map((person) => person.name).join(', ')}
                aria-label={'Viewing: ' + visiting.map((person) => person.name).join(', ')}
              >
                {visiting.slice(0, 2).map((person) => (
                  <Avatar key={person.clientId} participant={person} />
                ))}
                {visiting.length > 2 && <span>+{visiting.length - 2}</span>}
              </span>
            )}
            {files?.[item.id]?.dirty && <span className="ed-dirty" title="Unsaved changes" />}
          </button>
          {own && (
            <div className="ed-tree-actions">
              {folder && (
                <>
                  <button
                    title="New File"
                    aria-label={'New file in ' + item.name}
                    onClick={() => start('file', item.id)}
                  >
                    <ProjectIcon name="plus" />
                  </button>
                  <button
                    title="New Folder"
                    aria-label={'New folder in ' + item.name}
                    onClick={() => start('folder', item.id)}
                  >
                    <ProjectIcon name="folder" />
                  </button>
                </>
              )}
              <button
                title={'Delete ' + item.type}
                aria-label={'Delete ' + item.id}
                onClick={() => void remove(item)}
              >
                ×
              </button>
            </div>
          )}
        </div>
        {folder && open && (
          <div className="ed-tree-children">
            {own && creation?.basePath === item.id && (
              <InlineInput
                type={creation.type}
                onSubmit={create}
                onCancel={() => setCreation(null)}
              />
            )}
            {item.children?.map((child) => renderItem(child, own))}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="ed-explorer">
      <header className="ed-explorer-header">
        <span>Explorer</span>
        {!readOnly && (
          <div>
            <button title="New File" aria-label="New File" onClick={() => start('file')}>
              <ProjectIcon name="plus" />
            </button>
            <button title="New Folder" aria-label="New Folder" onClick={() => start('folder')}>
              <ProjectIcon name="folder" />
            </button>
            <button
              title="Refresh Explorer"
              aria-label="Refresh Explorer"
              onClick={() => fetchTree()}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
              >
                <path d="M20 5v6h-6M20 11a8 8 0 1 0-2 7" />
              </svg>
            </button>
          </div>
        )}
      </header>
      <div className="ed-tree-root">
        <ProjectIcon name="down" />
        <span data-testid="filetree-workspace-header">
          {workspaceName?.trim() || workspaceId?.trim() || 'Workspace'}
        </span>
      </div>
      <div ref={tree} className="ed-tree-scroll" aria-label="Workspace files" aria-busy={isLoading}>
        {operationError && (
          <p className="ed-tree-message" role="alert">
            {operationError}
          </p>
        )}
        {error && (
          <p className="ed-tree-message" role="alert">
            Could not load files. {error} <button onClick={() => fetchTree()}>Retry</button>
          </p>
        )}
        {creation?.basePath === '' && (
          <InlineInput type={creation.type} onSubmit={create} onCancel={() => setCreation(null)} />
        )}
        {isLoading && (
          <p className="ed-tree-message" role="status">
            Loading workspace files…
          </p>
        )}
        {!fileTree.length && !creation && !isLoading && !error && (
          <div className="ed-tree-message">
            {readOnly ? (
              'No files currently shared.'
            ) : (
              <>
                No files in workspace
                <br />
                <button onClick={() => start('file')}>+ New File</button>
              </>
            )}
          </div>
        )}
        {fileTree.map((item) => renderItem(item))}
        {sharedByOthers.length > 0 && (
          <div role="group" aria-label="Shared, not on this computer">
            <p className="ed-tree-message">Shared, not on this computer</p>
            {sharedByOthers.map((item) => renderItem(item, false))}
          </div>
        )}
      </div>
    </div>
  );
};
