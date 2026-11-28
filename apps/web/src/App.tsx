import React, { useState } from 'react';
import './index.css';
import { NotificationProvider } from './context/NotificationContext.js';
import { AuthProvider } from './features/auth/AuthProvider.js';
import { ProtectedRoute } from './features/auth/ProtectedRoute.js';
import { AppLayout } from './components/layout/AppLayout.js';
import { ProjectsPage, type WorkspaceSelectionMeta } from './features/projects/ProjectsPage.js';

function MainContent() {
  const [activeView, setActiveView] = useState<'dashboard' | 'workspace'>('dashboard');
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [activeWorkspaceName, setActiveWorkspaceName] = useState<string | null>(null);
  const [activeBranchName, setActiveBranchName] = useState<string | null>(null);

  const handleOpenWorkspace = (_projectId: string, workspaceId?: string) => {
    setActiveWorkspaceId(workspaceId || null);
    setActiveView('workspace');
  };

  const handleOpenWorkspaceMeta = (meta: WorkspaceSelectionMeta) => {
    setActiveWorkspaceName(meta.workspaceName ?? null);
    setActiveBranchName(meta.branchName ?? null);
  };

  if (activeView === 'workspace') {
    return (
      <AppLayout
        workspaceId={activeWorkspaceId}
        workspaceName={activeWorkspaceName}
        branchName={activeBranchName}
        onBackToDashboard={() => setActiveView('dashboard')}
      />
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


