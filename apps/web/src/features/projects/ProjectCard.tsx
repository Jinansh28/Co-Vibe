import React, { useEffect, useRef, useState } from 'react';
import { ProjectIcon, type ProjectIconName } from './ProjectIcon.js';

export interface ProjectCardData {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  role?: 'owner' | 'editor' | 'viewer';
  workspaceCount?: number;
  activeWorkspaceId?: string;
  joinCode?: string;
}

interface ProjectCardProps {
  project: ProjectCardData;
  onOpenWorkspace: (projectId: string, workspaceId?: string) => void;
  onShowMembers?: () => void;
}

const marks: readonly ProjectIconName[] = ['code', 'cube', 'bolt'];

export const ProjectCard: React.FC<ProjectCardProps> = ({
  project,
  onOpenWorkspace,
  onShowMembers,
}) => {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const formattedDate = project.createdAt
    ? new Date(project.createdAt).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : 'Recent';
  const mark =
    marks[
      Array.from(project.id).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % marks.length
    ];

  async function copyCode() {
    if (!project.joinCode) return;
    try {
      await navigator.clipboard.writeText(project.joinCode);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopyState('idle'), 2000);
  }

  return (
    <article className="pd-card" data-testid={`project-card-${project.id}`}>
      <div className="pd-card-top">
        <span className={'pd-mark pd-mark-' + mark}>
          <ProjectIcon name={mark} />
        </span>
        <div className="pd-card-text">
          <h3>{project.name}</h3>
          <p>{project.description || 'No description provided.'}</p>
        </div>
        {project.role && <span className={'pd-role pd-role-' + project.role}>{project.role}</span>}
      </div>
      {project.role === 'owner' && project.joinCode && (
        <button
          className="pd-code"
          type="button"
          onClick={copyCode}
          aria-label={`Copy collaboration code ${project.joinCode}`}
        >
          <ProjectIcon name="copy" />
          <span aria-live="polite">
            {copyState === 'copied'
              ? 'Copied!'
              : copyState === 'failed'
                ? `Copy manually: ${project.joinCode}`
                : `Code: ${project.joinCode}`}
          </span>
        </button>
      )}
      <div className="pd-card-foot">
        <div className="pd-meta">
          {typeof project.workspaceCount === 'number' && (
            <span>
              {project.workspaceCount} workspace{project.workspaceCount === 1 ? '' : 's'}
            </span>
          )}
          <span>Created {formattedDate}</span>
        </div>
        {onShowMembers && (
          <button
            className="pd-btn pd-open pd-show-members"
            type="button"
            onClick={onShowMembers}
            aria-label={`Members of ${project.name}`}
          >
            Members
          </button>
        )}
        <button
          className="pd-btn pd-open"
          type="button"
          onClick={() => onOpenWorkspace(project.id, project.activeWorkspaceId)}
          aria-label={`Open workspace for ${project.name}`}
        >
          Open <ProjectIcon name="arrow" />
        </button>
      </div>
    </article>
  );
};

export default ProjectCard;
