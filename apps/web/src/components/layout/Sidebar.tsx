import React, { useState } from 'react';
import { PresencePanel } from '../../features/collaboration/PresencePanel.js';
import type {
  CollaborationSnapshot,
  PresenceProfile,
} from '../../features/collaboration/presence.js';
import { FileTree } from '../../features/editor/FileTree.js';
import { ResizeHandle, clampSize } from './ResizeHandle.js';

const DEFAULT_SIDEBAR_WIDTH = 260;
const DEFAULT_SIDEBAR_MIN_WIDTH = 180;
const DEFAULT_SIDEBAR_MAX_WIDTH = 480;

interface SidebarProps {
  activity?: 'files' | 'git' | 'people';
  collaboration?: CollaborationSnapshot;
  identity?: PresenceProfile;
  onRetryCollaboration?: () => void;
  accessState?: string;
  readOnly?: boolean;
  sharedFiles?: string[];
  gitSummary?: string | null;
  branch?: string | null;
  isOpen: boolean;
  workspaceId?: string | null;
  workspaceName?: string | null;
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  onResize?: (width: number) => void;
  onResetWidth?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  isOpen,
  activity = 'files',
  collaboration,
  identity,
  onRetryCollaboration,
  accessState,
  readOnly,
  sharedFiles,
  gitSummary,
  branch,
  workspaceId,
  workspaceName,
  width,
  minWidth = DEFAULT_SIDEBAR_MIN_WIDTH,
  maxWidth = DEFAULT_SIDEBAR_MAX_WIDTH,
  onResize,
  onResetWidth,
}) => {
  const [internalWidth, setInternalWidth] = useState(DEFAULT_SIDEBAR_WIDTH);

  const effectiveWidth = clampSize(width ?? internalWidth, minWidth, maxWidth);
  const handleResize = onResize ?? setInternalWidth;
  const handleReset = onResetWidth ?? (() => setInternalWidth(DEFAULT_SIDEBAR_WIDTH));

  return (
    <aside
      hidden={!isOpen}
      className="ws-sidebar"
      data-testid="sidebar-panel"
      style={{
        position: 'relative',
        width: `${effectiveWidth}px`,
        flexShrink: 0,
        height: '100%',
        backgroundColor: 'var(--bg-panel-solid)',
        borderRight: '1px solid var(--border-subtle)',
        display: 'flex',
        flexDirection: 'column',
        userSelect: 'none',
        zIndex: 10,
      }}
    >
      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: activity === 'files' ? 'flex' : 'none',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <FileTree
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          readOnly={readOnly}
          sharedFiles={sharedFiles}
          participants={collaboration?.participants}
        />
      </div>

      {activity === 'git' && (
        <section className="ws-context">
          <h2>Source control</h2>
          {branch && <p>{branch}</p>}
          <p>{gitSummary || 'Git status unavailable'}</p>
        </section>
      )}
      {activity === 'people' && collaboration && identity && (
        <PresencePanel
          snapshot={collaboration}
          identity={identity}
          onRetry={onRetryCollaboration}
          accessState={accessState}
        />
      )}
      <ResizeHandle
        edge="right"
        currentSize={effectiveWidth}
        minSize={minWidth}
        maxSize={maxWidth}
        onResize={handleResize}
        onReset={handleReset}
        label="Resize File Explorer Sidebar"
        testId="sidebar-resize-handle"
      />
    </aside>
  );
};
