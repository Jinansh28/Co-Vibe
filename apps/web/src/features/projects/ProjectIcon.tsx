import React from 'react';

const paths = {
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z M12 6v6l4 3',
  home: 'm3 10 9-7 9 7v10h-6v-6H9v6H3z',
  folder: 'M3 7V5h6l2 2h10v13H3z M3 10h18',
  people:
    'M15 21v-2a5 5 0 0 0-10 0v2 M10 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M16 5a4 4 0 0 1 0 8 M18 16a5 5 0 0 1 3 5',
  search: 'M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0z',
  plus: 'M12 5v14 M5 12h14',
  arrow: 'M4 12h15 M13 6l6 6-6 6',
  chevron: 'm9 5 7 7-7 7',
  book: 'M12 6c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1z M12 6v14',
  preview: 'M3 4h18v15H3z M3 8h18 M9 22h6',
  code: 'm7 7-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
  cube: 'm12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10',
  bolt: 'm13 2-9 12h7l-1 8 10-13h-7z',
  copy: 'M8 8h12v13H8z M5 16H3V3h12v2',
  down: 'm6 9 6 6 6-6',
  exit: 'M10 4H4v16h6 M10 12h11 M17 8l4 4-4 4',
};

export type ProjectIconName = keyof typeof paths;
export function ProjectIcon({ name }: { name: ProjectIconName }) {
  return (
    <svg
      className="pd-icon"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
