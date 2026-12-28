import React, { ReactNode, useSyncExternalStore } from 'react';
import { LoadingView } from '../../components/ui/LoadBoundary.js';
import { useAuth } from './useAuth.js';
import { LoginPage } from './LoginPage.js';
import { getRecoveryUserId, resetPath, subscribeToRecovery } from './passwordRecovery.js';

interface ProtectedRouteProps {
  children: ReactNode;
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ children }) => {
  const { user, isLoading } = useAuth();
  const recoveryUserId = useSyncExternalStore(subscribeToRecovery, getRecoveryUserId);

  if (isLoading) {
    return <LoadingView testId="auth-loading" text="Loading workspace session..." />;
  }

  if (window.location.pathname === resetPath) {
    return <LoginPage recovery={{ userId: user && user.id === recoveryUserId ? user.id : null }} />;
  }
  if (!user) {
    return <LoginPage />;
  }

  return <>{children}</>;
};

export default ProtectedRoute;
