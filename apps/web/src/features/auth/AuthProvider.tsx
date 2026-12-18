import React, { createContext, useCallback, useEffect, useRef, useState, ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '../../lib/supabaseClient.js';
import { clearRuntimeGrants } from '../../lib/runtimeConfig.js';

export interface AuthContextType {
  user: User | null;
  session: Session | null;
  isLoading: boolean;
  signInWithEmail: (email: string, password: string) => Promise<{ error: Error | null }>;
  signUpWithEmail: (
    email: string,
    password: string
  ) => Promise<{
    error: Error | null;
    needsEmailConfirmation?: boolean;
  }>;
  signOut: () => Promise<{ error: Error | null }>;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
  initialSession?: Session | null;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children, initialSession = null }) => {
  const [session, setSession] = useState<Session | null>(initialSession);
  const [user, setUser] = useState<User | null>(initialSession?.user ?? null);
  const [isLoading, setIsLoading] = useState<boolean>(!initialSession);
  const currentUserId = useRef(initialSession?.user?.id);
  const updateSession = useCallback((nextSession: Session | null) => {
    const nextUserId = nextSession?.user?.id;
    if (currentUserId.current !== nextUserId) {
      clearRuntimeGrants();
      currentUserId.current = nextUserId;
    }
    setSession(nextSession);
    setUser(nextSession?.user ?? null);
  }, []);

  useEffect(() => {
    let mounted = true;

    async function getInitialSession() {
      try {
        const timeoutPromise = new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), 1500)
        );
        const sessionPromise = supabase.auth
          .getSession()
          .then(({ data, error }) => {
            if (error) {
              console.warn('Error fetching Supabase session:', error.message);
            }
            return data?.session ?? null;
          })
          .catch(() => null);

        const currentSession = await Promise.race([sessionPromise, timeoutPromise]);
        if (mounted) {
          updateSession(currentSession);
        }
      } catch (err) {
        console.warn('Failed to retrieve initial auth session:', err);
      } finally {
        if (mounted) {
          setIsLoading(false);
        }
      }
    }

    getInitialSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, currentSession) => {
      if (mounted) {
        updateSession(currentSession);
        setIsLoading(false);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [updateSession]);

  const signInWithEmail = async (email: string, password: string) => {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) return { error };
      updateSession(data.session);
      return { error: null };
    } catch (err: any) {
      return { error: err instanceof Error ? err : new Error(String(err)) };
    }
  };

  const signUpWithEmail = async (email: string, password: string) => {
    try {
      const { data, error } = await supabase.auth.signUp({ email, password });
      if (error) return { error };
      if (data.session) {
        updateSession(data.session);
      }
      return { error: null, needsEmailConfirmation: !data.session };
    } catch (err: any) {
      return { error: err instanceof Error ? err : new Error(String(err)) };
    }
  };

  const signOut = async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) return { error };
      updateSession(null);
      return { error: null };
    } catch (err: any) {
      return { error: err instanceof Error ? err : new Error(String(err)) };
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        isLoading,
        signInWithEmail,
        signUpWithEmail,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
