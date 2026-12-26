import { isDevOrTestEnvironment, type Env } from '../middleware/auth.js';
import { ServiceUnavailableError } from './serviceErrors.js';

type Bindings = Env['Bindings'];

export function databaseSettings(env?: Bindings): { url: string; key: string } | null {
  const fromProcess = (name: string) =>
    typeof process !== 'undefined' ? process.env?.[name] : undefined;
  const url = env?.SUPABASE_URL || fromProcess('SUPABASE_URL');
  const key = env?.SUPABASE_SERVICE_ROLE_KEY || fromProcess('SUPABASE_SERVICE_ROLE_KEY');
  return url && key ? { url, key } : null;
}

export function isTableMissingError(err: any): boolean {
  if (!err) return false;
  return (
    err.code === 'PGRST205' ||
    (typeof err.message === 'string' &&
      (err.message.includes('PGRST205') || err.message.includes('Could not find the table')))
  );
}

/**
 * True when a table is missing and memory may stand in for it, which is only in development and
 * tests. Anywhere else, memory would hide a broken database and lose data, so the request fails.
 */
export function useMemoryForMissingTable(err: unknown, env?: Bindings): boolean {
  if (!isTableMissingError(err)) return false;
  if (isDevOrTestEnvironment(env)) return true;
  console.error('[database] Required table is missing');
  throw new ServiceUnavailableError('database schema');
}

/** Stops a service from answering from memory because its database settings are missing. */
export function requireMemoryAllowed(env?: Bindings): void {
  if (!isDevOrTestEnvironment(env)) throw new ServiceUnavailableError('database configuration');
}

export const WRITE_TIMEOUT_MS = 5_000;

/** Ends a write that gets no answer, so the request can report that its result is unknown. */
export const databaseFetch: typeof fetch = (input, init) => {
  const reads = ['GET', 'HEAD'].includes(init?.method ?? 'GET');
  if (reads || init?.signal) return fetch(input, init);
  return fetch(input, { ...init, signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) });
};
