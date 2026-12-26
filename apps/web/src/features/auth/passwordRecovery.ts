import { supabase } from '../../lib/supabaseClient.js';

export const resetPath = '/reset-password';
const storageKey = 'covibe.password-recovery-user';
const listeners = new Set<() => void>();
let recoveryUserId: string | null = null;

export function subscribeToRecovery(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function getRecoveryUserId() {
  return recoveryUserId;
}

function rememberRecovery(userId: string | null) {
  recoveryUserId = userId;
  try {
    if (userId) sessionStorage.setItem(storageKey, userId);
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Recovery still works in this page when browser storage is unavailable.
  }
  listeners.forEach((listener) => listener());
}

// Subscribe before React mounts. The SDK can consume the emailed link during initialization.
if (window.location.pathname === resetPath) {
  if (window.location.hash || window.location.search) rememberRecovery(null);
  else {
    try {
      recoveryUserId = sessionStorage.getItem(storageKey);
    } catch {
      /* Storage is optional. */
    }
  }
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY' && session) rememberRecovery(session.user.id);
    else if (event === 'SIGNED_OUT' || (session && session.user.id !== recoveryUserId)) {
      rememberRecovery(null);
    }
  });
}

// A used or expired confirmation link returns to the start page with only an error in its address.
export const confirmationLinkFailed =
  window.location.pathname !== resetPath &&
  new URLSearchParams(window.location.hash.slice(1)).has('error_code');

export function requestPasswordReset(email: string, captchaToken?: string) {
  return supabase.auth.resetPasswordForEmail(email, {
    redirectTo: new URL(resetPath, window.location.origin).href,
    ...(captchaToken && { captchaToken }),
  });
}

export async function saveRecoveredPassword(userId: string, password: string) {
  if (userId !== recoveryUserId)
    throw new Error('Open a fresh reset link to change your password.');
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
  rememberRecovery(null);
}
