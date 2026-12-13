import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useEditorStore } from './useEditorStore.js';
import { fuzzyFilterFiles, type FuzzyMatchResult } from './fuzzySearch.js';
import { useFiles, flattenFileTree } from './useFiles.js';
import { FileIcon } from './FileIcon.js';
import { ProjectIcon } from '../projects/ProjectIcon.js';
import './editor.css';

export interface QuickOpenModalProps {
  isOpen: boolean;
  onClose: () => void;
  files?: string[];
  sharedOnly?: boolean;
  workspaceId?: string | null;
}

/**
 * Helper to render highlighted text given matched character index set
 */
function renderHighlightedParts(
  text: string,
  matchedSet: Set<number>,
  isBold = false
): React.ReactNode {
  if (matchedSet.size === 0) {
    return text;
  }

  const nodes: React.ReactNode[] = [];
  let currentRun = '';
  let currentIsMatched = false;

  for (let i = 0; i < text.length; i++) {
    const isMatched = matchedSet.has(i);
    if (i === 0) {
      currentIsMatched = isMatched;
      currentRun = text[i];
    } else if (isMatched === currentIsMatched) {
      currentRun += text[i];
    } else {
      nodes.push(
        currentIsMatched ? (
          <span
            key={i}
            style={{
              color: 'var(--accent)',
              fontWeight: 700,
              textDecoration: isBold ? 'underline' : 'none',
              textUnderlineOffset: '2px',
            }}
          >
            {currentRun}
          </span>
        ) : (
          <span key={i}>{currentRun}</span>
        )
      );
      currentIsMatched = isMatched;
      currentRun = text[i];
    }
  }

  if (currentRun) {
    nodes.push(
      currentIsMatched ? (
        <span
          key="tail"
          style={{
            color: 'var(--accent)',
            fontWeight: 700,
            textDecoration: isBold ? 'underline' : 'none',
            textUnderlineOffset: '2px',
          }}
        >
          {currentRun}
        </span>
      ) : (
        <span key="tail">{currentRun}</span>
      )
    );
  }

  return nodes;
}

export const QuickOpenModal: React.FC<QuickOpenModalProps> = ({
  isOpen,
  onClose,
  files: propFiles,
  sharedOnly = false,
  workspaceId,
}) => {
  const { openFiles, openFile } = useEditorStore();
  const { fileTree, fetchTree, isLoading, error } = useFiles(workspaceId);

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  // One request on entry if files have not been loaded. Query changes only filter the local list.
  useEffect(() => {
    if (!sharedOnly && isOpen && !propFiles?.length && !fileTree.length && !isLoading && !error)
      void fetchTree();
  }, [isOpen, fetchTree, sharedOnly]);

  // Derive file paths list from prop, shared fileTree, and open tabs fallback
  const allFiles = useMemo(() => {
    if (sharedOnly) return propFiles || [];
    if (propFiles && propFiles.length > 0) return propFiles;
    const treeFiles = fileTree && fileTree.length > 0 ? flattenFileTree(fileTree) : [];
    if (treeFiles.length > 0) {
      const seen = new Set(treeFiles);
      const extraOpen = openFiles.filter((f) => !seen.has(f));
      return extraOpen.length > 0 ? [...treeFiles, ...extraOpen] : treeFiles;
    }
    return openFiles;
  }, [propFiles, fileTree, openFiles, sharedOnly]);

  // Compute fuzzy search results
  const results: FuzzyMatchResult[] = useMemo(() => {
    return fuzzyFilterFiles(allFiles, query, openFiles);
  }, [allFiles, query, openFiles]);

  useEffect(() => {
    if (!isOpen) return;
    const dialog = dialogRef.current!;
    const previous = document.activeElement;
    const viewport = window.visualViewport;
    function fit() {
      if (viewport) {
        dialog.style.setProperty('--ed-viewport', viewport.height + 'px');
        dialog.style.setProperty('--ed-viewport-top', viewport.offsetTop + 'px');
      }
    }
    fit();
    viewport?.addEventListener('resize', fit);
    viewport?.addEventListener('scroll', fit);
    setQuery('');
    setSelectedIndex(0);
    dialog.showModal();
    inputRef.current?.focus();
    return () => {
      viewport?.removeEventListener('resize', fit);
      viewport?.removeEventListener('scroll', fit);
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);
  useEffect(() => {
    setSelectedIndex((index) => Math.min(index, Math.max(0, results.length - 1)));
  }, [results.length]);

  // Keep active item scrolled into view
  useEffect(() => {
    if (listRef.current) {
      const activeEl = listRef.current.querySelector<HTMLElement>(
        `[data-index="${selectedIndex}"]`
      );
      activeEl?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [selectedIndex, results.length]);

  const handleSelect = useCallback(
    (filePath: string) => {
      openFile(filePath);
      onClose();
    },
    [openFile, onClose]
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (results.length > 0 ? (prev + 1) % results.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) =>
        results.length > 0 ? (prev - 1 + results.length) % results.length : 0
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (results.length > 0 && results[selectedIndex]) {
        handleSelect(results[selectedIndex].path);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      className="ed-quick"
      data-testid="quick-open-modal"
      aria-label="Quick Open Files"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          inputRef.current?.focus();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const rect = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
          )
            onClose();
        }
      }}
    >
      <div className="ed-quick-input">
        <ProjectIcon name="search" />
        <input
          ref={inputRef}
          data-testid="quick-open-input"
          aria-label="Search files"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls="ed-quick-results"
          aria-activedescendant={
            results[selectedIndex] ? 'ed-quick-item-' + selectedIndex : undefined
          }
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') e.stopPropagation();
            handleKeyDown(e);
          }}
          placeholder="Search files by name or path..."
        />
        <kbd>Esc</kbd>
      </div>
      <div
        ref={listRef}
        id="ed-quick-results"
        data-testid="quick-open-results"
        role="listbox"
        aria-label="Project files"
      >
        {results.length === 0 ? (
          <div className="ed-quick-empty" data-testid="quick-open-empty" role="status">
            {!sharedOnly && isLoading
              ? 'Loading workspace files…'
              : !sharedOnly && error
                ? 'Could not load workspace files.'
                : 'No matching files found'}
          </div>
        ) : (
          results.map((item, index) => {
            const matched = new Set(
              item.matchedIndices
                .filter((i) => i >= item.directory.length)
                .map((i) => i - item.directory.length)
            );
            return (
              <div
                key={item.path}
                id={'ed-quick-item-' + index}
                data-testid={'quick-open-item-' + index}
                data-index={index}
                data-filepath={item.path}
                role="option"
                aria-selected={index === selectedIndex}
                className="ed-quick-result"
                onClick={() => handleSelect(item.path)}
                onMouseMove={() => setSelectedIndex(index)}
              >
                <FileIcon path={item.fileName} />
                <div className="ed-quick-path">
                  <strong>{renderHighlightedParts(item.fileName, matched, true)}</strong>
                  <span>{item.directory}</span>
                </div>
                {openFiles.includes(item.path) && (
                  <small data-testid={'quick-open-open-badge-' + index}>open</small>
                )}
              </div>
            );
          })
        )}
      </div>
      <footer className="ed-quick-footer">
        <span>
          {results.length} {results.length === 1 ? 'file' : 'files'}
        </span>
        <span>
          <kbd>↑ ↓</kbd> Navigate <kbd>↵</kbd> Open
        </span>
      </footer>
    </dialog>
  );
};
