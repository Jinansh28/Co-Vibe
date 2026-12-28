import React, { lazy, Suspense, useEffect, useState } from 'react';
import './index.css';
import { NotificationProvider } from './context/NotificationContext.js';
import { AuthProvider } from './features/auth/AuthProvider.js';
import { ProtectedRoute } from './features/auth/ProtectedRoute.js';
import { useAuth } from './features/auth/useAuth.js';
import { LoadBoundary, LoadingView } from './components/ui/LoadBoundary.js';
import { useEditorStore } from './features/editor/useEditorStore.js';
import { ProjectsPage, type WorkspaceSelectionMeta } from './features/projects/ProjectsPage.js';

// The editor is most of the application. The pages before it do not wait for it.
const loadWorkspace = () => import('./components/layout/WorkspaceView.js');
const WorkspaceView = lazy(loadWorkspace);

function MainContent() {
  const { user, session } = useAuth();
  if (!user || session?.user?.id !== user.id) return null;
  return <AccountContent key={user.id} />;
}

function AccountContent() {
  const [activeView, setActiveView] = useState<'dashboard' | 'workspace'>('dashboard');
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [activeWorkspaceName, setActiveWorkspaceName] = useState<string | null>(null);
  const [activeBranchName, setActiveBranchName] = useState<string | null>(null);

  // Fetched while the person chooses a project, so that opening one is still immediate.
  useEffect(() => {
    loadWorkspace().catch(() => {});
  }, []);

  const handleOpenWorkspace = (projectId: string, workspaceId?: string) => {
    useEditorStore.setState({
      openFiles: [],
      activeFilePath: null,
      files: {},
      pendingCursor: null,
    });
    setActiveProjectId(projectId);
    setActiveWorkspaceId(workspaceId || null);
    setActiveView('workspace');
  };

  const handleOpenWorkspaceMeta = (meta: WorkspaceSelectionMeta) => {
    setActiveWorkspaceName(meta.workspaceName ?? null);
    setActiveBranchName(meta.branchName ?? null);
  };

  if (activeView === 'workspace') {
    return (
      <LoadBoundary>
        <Suspense fallback={<LoadingView text="Opening the workspace..." />}>
          <WorkspaceView
            projectId={activeProjectId}
            workspaceId={activeWorkspaceId}
            workspaceName={activeWorkspaceName}
            branchName={activeBranchName}
            onBackToDashboard={() => setActiveView('dashboard')}
          />
        </Suspense>
      </LoadBoundary>
    );
  }

  return (
    <ProjectsPage
      onOpenWorkspace={handleOpenWorkspace}
      onOpenWorkspaceMeta={handleOpenWorkspaceMeta}
    />
  );
}

export default function App() {
  return (
    <NotificationProvider>
      <AuthProvider>
        <ProtectedRoute>
          <MainContent />
        </ProtectedRoute>
      </AuthProvider>
    </NotificationProvider>
  );
}
