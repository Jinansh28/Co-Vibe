import type { DiffHunk } from '@co-vibe/git/diffParser';

interface HunkSelectorProps {
  filePath: string;
  hunks: DiffHunk[];
  activeIndex: number;
  selectedIds: string[];
  appliedIds?: string[];
  disabled: boolean;
  onNavigate: (index: number) => void;
  onToggle?: (ids: string[]) => void;
}

export function HunkSelector({
  filePath,
  hunks,
  activeIndex,
  selectedIds,
  appliedIds,
  disabled,
  onNavigate,
  onToggle,
}: HunkSelectorProps) {
  if (!hunks.length) return null;
  return (
    <>
      <div className="rv-section-label">Changed hunks</div>
      {hunks.map((hunk, index) => (
        <div className="rv-hunk" key={hunk.id} data-active={index === activeIndex}>
          {onToggle && (
            <input
              type="checkbox"
              aria-label={'Include hunk ' + (index + 1) + ' of ' + filePath}
              checked={selectedIds.includes(hunk.id)}
              disabled={disabled}
              onChange={() => onToggle([hunk.id])}
            />
          )}
          <button
            type="button"
            onClick={() => onNavigate(index)}
            aria-current={index === activeIndex ? 'true' : undefined}
          >
            Hunk {index + 1}
            {appliedIds ? (appliedIds.includes(hunk.id) ? ' · Applied' : ' · Discarded') : ''}
            <small>
              −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines}
            </small>
          </button>
        </div>
      ))}
    </>
  );
}
