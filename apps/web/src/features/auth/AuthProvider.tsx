import React, {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '../../lib/supabaseClient.js';
import { clearRuntimeGrants } from '../../lib/runtimeConfig.js';
import { discardLegacyProjectCache, setProjectCacheAccount } from '../projects/projectCache.js';

export interface AuthContextType {
  user: User | null;
  session: Session | null;
  isLoading: boolean;
  signInWithEmail: (
    email: string,
    password: string,
    captchaToken?: string
  ) => Promise<{ error: Error | null }>;
  signUpWithEmail: (
    email: string,
    password: string,
    captchaToken?: string
  ) => Promise<{
    error: Error | null;
    needsEmailConfirmation?: boolean;
  }>;
  /** After an error, `signedOut` says whether this browser forgot the session anyway. */
  signOut: () => Promise<{ error: Error | null; signedOut?: boolean }>;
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
  const authRevision = useRef(0);
  const updateSession = useCallback((nextSession: Session | null) => {
    const nextUserId = nextSession?.user?.id;
    setProjectCacheAccount(nextSession?.access_token ? nextUserId : undefined);
    if (currentUserId.current !== nextUserId) {
      clearRuntimeGrants();
      authRevision.current++;
      currentUserId.current = nextUserId;
    }
    setSession(nextSession);
    setUser(nextSession?.user ?? null);
  }, []);

  useLayoutEffect(() => {
    discardLegacyProjectCache();
    if (initialSession?.access_token && currentUserId.current)
      setProjectCacheAccount(currentUserId.current);
  }, []);

  useEffect(() => {
    let mounted = true;
    let observedAuthEvent = false;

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
        if (mounted && !observedAuthEvent) {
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
        observedAuthEvent = true;
        updateSession(currentSession);
        setIsLoading(false);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [updateSession]);

  const signInWithEmail = async (email: string, password: string, captchaToken?: string) => {
    const revision = authRevision.current;
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
        ...(captchaToken && { options: { captchaToken } }),
      });
      if (error) return { error };
      if (revision === authRevision.current || currentUserId.current === data.session?.user?.id)
        updateSession(data.session);
      return { error: null };
    } catch (err: any) {
      return { error: err instanceof Error ? err : new Error(String(err)) };
    }
  };

  const signUpWithEmail = async (email: string, password: string, captchaToken?: string) => {
    const revision = authRevision.current;
    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/`,
          ...(captchaToken && { captchaToken }),
        },
      });
      if (error) return { error };
      if (
        data.session &&
        (revision === authRevision.current || currentUserId.current === data.session.user?.id)
      ) {
        updateSession(data.session);
      }
      return { error: null, needsEmailConfirmation: !data.session };
    } catch (err: any) {
      return { error: err instanceof Error ? err : new Error(String(err)) };
    }
  };

  const signOut = async () => {
    const revision = authRevision.current;
    try {
      const { error } = await supabase.auth.signOut();
      if (error) return { error, signedOut: !currentUserId.current };
      if (revision === authRevision.current || !currentUserId.current) updateSession(null);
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
