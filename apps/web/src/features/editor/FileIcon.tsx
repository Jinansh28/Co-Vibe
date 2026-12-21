import React from 'react';
import { getLanguageFromPath } from './editorConfig.js';

const labels: Record<string, string> = {
  typescript: 'TS',
  javascript: 'JS',
  json: '{}',
  markdown: 'M↓',
  html: '<>',
  css: '#',
  python: 'Py',
  yaml: '≡',
  shell: '>_',
};
export function FileIcon({
  path,
  folder = false,
  expanded = false,
}: {
  path: string;
  folder?: boolean;
  expanded?: boolean;
}) {
  const language = getLanguageFromPath(path);
  if (folder)
    return (
      <svg
        aria-hidden="true"
        className="ed-file-icon ed-folder-icon"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      >
        <path d={expanded ? 'M2 5V3h5l2 2h5v2M2 5v9h10l3-7H4l-2 7' : 'M2 3h5l2 2h5v9H2z'} />
      </svg>
    );
  return labels[language] ? (
    <span aria-hidden="true" className={'ed-file-icon ed-kind-' + language}>
      {path.endsWith('.tsx') ? 'TS' : labels[language]}
    </span>
  ) : (
    <svg
      aria-hidden="true"
      className="ed-file-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <path d="M3 1.5h6l4 4V14H3zM9 1.5V6h4" />
    </svg>
  );
}
