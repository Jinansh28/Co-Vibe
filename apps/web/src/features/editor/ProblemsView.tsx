import React, { useState, useMemo } from 'react';
import { useDiagnosticsStore, type DiagnosticItem } from './useDiagnosticsStore.js';
import { useEditorStore } from './useEditorStore.js';
import '../terminal/terminal.css';

export interface ProblemsViewProps {
  readOnly?: boolean;
  onNavigateToFile?: (filePath: string, line: number, column: number) => void;
  onFixWithAI?: (item: DiagnosticItem) => void;
  onFixAllWithAI?: (items: DiagnosticItem[]) => void;
}
function SeverityIcon({ severity }: { severity: DiagnosticItem['severity'] }) {
  const label = severity === 'error' ? 'Error' : severity === 'warning' ? 'Warning' : 'Info';
  return (
    <span
      data-testid={'severity-icon-' + severity}
      title={label}
      aria-label={label}
      className={'td-severity td-' + severity}
    >
      {severity === 'error' ? '⊗' : severity === 'warning' ? '△' : 'ⓘ'}
    </span>
  );
}
export const ProblemsView: React.FC<ProblemsViewProps> = ({
  readOnly = false,
  onNavigateToFile,
  onFixWithAI,
  onFixAllWithAI,
}) => {
  const diagnostics = useDiagnosticsStore((s) => s.diagnostics);
  const [filterSeverity, setFilterSeverity] = useState<'all' | 'error' | 'warning' | 'info'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedDetails, setExpandedDetails] = useState<Record<string, boolean>>({});
  const counts = useMemo(
    () => ({
      all: diagnostics.length,
      error: diagnostics.filter((item) => item.severity === 'error').length,
      warning: diagnostics.filter((item) => item.severity === 'warning').length,
      info: diagnostics.filter((item) => item.severity === 'info').length,
    }),
    [diagnostics]
  );
  const groups = useMemo(() => {
    const result = new Map<string, DiagnosticItem[]>();
    const query = searchQuery.trim().toLowerCase();
    for (const item of diagnostics) {
      if (filterSeverity !== 'all' && item.severity !== filterSeverity) continue;
      if (
        query &&
        ![item.filePath, item.message, item.code, item.source].some((text) =>
          text?.toLowerCase().includes(query)
        )
      )
        continue;
      const items = result.get(item.filePath) || [];
      items.push(item);
      result.set(item.filePath, items);
    }
    return result;
  }, [diagnostics, filterSeverity, searchQuery]);
  function navigate(item: DiagnosticItem) {
    if (!item.filePath) return;
    if (onNavigateToFile) onNavigateToFile(item.filePath, item.startLineNumber, item.startColumn);
    else
      useEditorStore
        .getState()
        .navigateToPosition(item.filePath, item.startLineNumber, item.startColumn);
  }
  const hasContext = (item: DiagnosticItem) =>
    Boolean(item.filePath.trim() && item.message.trim() && item.startLineNumber > 0);
  if (!counts.all)
    return (
      <div className="td-problems-empty" data-testid="problems-empty-state">
        <span aria-hidden="true">✓</span>
        <div>
          <strong>No diagnostics or errors detected.</strong>
          <small>Editor diagnostics appear here when available.</small>
        </div>
      </div>
    );
  return (
    <div className="td-problems" data-testid="problems-view">
      <div className="td-problems-toolbar" data-testid="problems-toolbar">
        <div className="td-filters" aria-label="Diagnostic severity">
          {(['all', 'error', 'warning', 'info'] as const)
            .filter((severity) => severity !== 'info' || counts.info > 0)
            .map((severity) => (
              <button
                key={severity}
                type="button"
                data-testid={
                  'filter-' +
                  (severity === 'error'
                    ? 'errors'
                    : severity === 'warning'
                      ? 'warnings'
                      : severity) +
                  '-btn'
                }
                aria-pressed={filterSeverity === severity}
                className={'td-filter td-' + severity}
                onClick={() => setFilterSeverity(severity)}
              >
                {severity === 'all'
                  ? 'All'
                  : severity === 'error'
                    ? 'Errors'
                    : severity === 'warning'
                      ? 'Warnings'
                      : 'Info'}{' '}
                ({counts[severity]})
              </button>
            ))}
        </div>
        <div className="td-problems-tools">
          <input
            data-testid="problems-search-input"
            aria-label="Filter problems"
            type="search"
            placeholder="Filter problems…"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          {!readOnly && onFixAllWithAI && counts.error > 1 && (
            <button
              className="td-button td-ai"
              data-testid="fix-all-with-ai-btn"
              onClick={() =>
                onFixAllWithAI(
                  diagnostics.filter((item) => item.severity === 'error' && hasContext(item))
                )
              }
            >
              Fix All with AI ({counts.error})
            </button>
          )}
        </div>
      </div>
      <div className="td-problems-list" data-testid="problems-list">
        {groups.size === 0 ? (
          <div className="td-message" data-testid="problems-no-results">
            No diagnostics match current filter.
          </div>
        ) : (
          [...groups].map(([filePath, items]) => {
            const collapsed = collapsedGroups[filePath] ?? false;
            const errors = items.filter((item) => item.severity === 'error').length;
            const warnings = items.filter((item) => item.severity === 'warning').length;
            return (
              <section key={filePath} className="td-file-group">
                <button
                  type="button"
                  className="td-file-toggle"
                  aria-expanded={!collapsed}
                  data-testid={'file-group-' + filePath}
                  onClick={() =>
                    setCollapsedGroups((previous) => ({ ...previous, [filePath]: !collapsed }))
                  }
                >
                  <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
                  <span className="td-file-name" title={filePath}>
                    {filePath || 'Unknown file'}
                  </span>
                  <span className="td-file-count">
                    {errors > 0 && (
                      <span className="td-error">
                        {errors} {errors === 1 ? 'error' : 'errors'}
                      </span>
                    )}
                    {warnings > 0 && (
                      <span className="td-warning">
                        {warnings} {warnings === 1 ? 'warning' : 'warnings'}
                      </span>
                    )}
                    {errors === 0 && warnings === 0 && <span>{items.length} info</span>}
                  </span>
                </button>
                {!collapsed &&
                  items.map((item) => {
                    const expanded = Boolean(expandedDetails[item.id]);
                    const available = hasContext(item);
                    return (
                      <div className="td-problem-item" key={item.id}>
                        <div className="td-problem-row">
                          <button
                            type="button"
                            className="td-problem-link"
                            data-testid={'problem-row-' + item.id}
                            onClick={() => navigate(item)}
                            disabled={!item.filePath}
                            title={item.message}
                          >
                            <SeverityIcon severity={item.severity} />
                            <span className="td-problem-message">{item.message}</span>
                            <span className="td-coordinates" data-testid="problem-coordinates">
                              [L{item.startLineNumber}, C{item.startColumn}]
                            </span>
                            {item.code && (
                              <span className="td-problem-code" data-testid="problem-code">
                                {item.code}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            className="td-icon td-details-toggle"
                            aria-label={
                              expanded ? 'Hide diagnostic details' : 'Show diagnostic details'
                            }
                            aria-expanded={expanded}
                            onClick={() =>
                              setExpandedDetails((previous) => ({
                                ...previous,
                                [item.id]: !expanded,
                              }))
                            }
                          >
                            {expanded ? '▴' : '▾'}
                          </button>
                          {!readOnly && onFixWithAI && (
                            <button
                              className="td-button td-ai"
                              type="button"
                              data-testid={'fix-ai-btn-' + item.id}
                              title={
                                available
                                  ? 'Fix with AI'
                                  : 'Source path and diagnostic message are required for an AI fix.'
                              }
                              disabled={!available}
                              onClick={() => onFixWithAI(item)}
                            >
                              Fix with AI
                            </button>
                          )}
                        </div>
                        {expanded && (
                          <div className="td-problem-details">
                            <p>{item.message}</p>
                            <span>
                              {item.source ?? 'Editor'} · {item.severity} ·{' '}
                              {item.filePath || 'Unknown file'} · L{item.startLineNumber}, C
                              {item.startColumn}
                              {item.code ? ' · ' + item.code : ''}
                            </span>
                            {!available && (
                              <p>
                                Source information is incomplete. AI needs a file path and
                                diagnostic message to propose a fix.
                              </p>
                            )}
                            {readOnly && <p>AI fixes require workspace edit access.</p>}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
};
export default ProblemsView;
