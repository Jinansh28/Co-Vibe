import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { databaseFetch, WRITE_TIMEOUT_MS } from '../src/services/database.js';
import { assertWritten, WriteError } from '../src/services/serviceErrors.js';

describe('assertWritten', () => {
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  const classify = (code: string | undefined, status?: number) => {
    try {
      assertWritten('test', { error: { code, message: 'secret detail' }, status });
    } catch (err) {
      return err as WriteError;
    }
    throw new Error('The write was reported as saved');
  };

  it('accepts only an answer without an error', () => {
    expect(() => assertWritten('test', { error: null, status: 201 })).not.toThrow();
  });

  it.each([
    ['a CHECK constraint', '23514', 400, 'refused', 400],
    ['a missing value', '23502', 400, 'refused', 400],
    ['an invalid UUID', '22P02', 400, 'refused', 400],
    ['a missing parent row', '23503', 409, 'conflict', 409],
    ['a duplicate key', '23505', 409, 'conflict', 409],
    ['a missing permission', '42501', 403, 'not_saved', 503],
    ['a statement timeout', '57014', 500, 'not_saved', 503],
    ['a serialization failure', '40001', 500, 'not_saved', 503],
    ['an API without a database', 'PGRST002', 503, 'not_saved', 503],
    ['a gateway that refused the request', undefined, 429, 'not_saved', 503],
    ['a transaction that the database lost track of', '40003', 500, 'unknown', 504],
    ['a gateway error', '', 502, 'unknown', 504],
    ['an unreadable success', '', 201, 'unknown', 504],
    ['a lost connection', '', 0, 'unknown', 504],
    ['no status at all', undefined, undefined, 'unknown', 504],
  ] as const)('classifies %s', (_name, code, httpStatus, outcome, status) => {
    const error = classify(code, httpStatus);
    expect(error).toMatchObject({ outcome, status });
    expect(JSON.stringify(error)).not.toContain('secret detail');
  });
});

describe('databaseFetch', () => {
  afterEach(() => vi.unstubAllGlobals());
  const signalFor = async (init?: RequestInit) => {
    const fetchStub = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response());
    vi.stubGlobal('fetch', fetchStub);
    await databaseFetch('https://database.test', init);
    return fetchStub.mock.calls[0][1]?.signal;
  };

  it('limits writes only, and keeps a limit that the caller chose', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    for (const method of ['POST', 'PATCH', 'DELETE'])
      expect(await signalFor({ method })).toBeInstanceOf(AbortSignal);
    expect(timeout.mock.calls).toEqual(Array(3).fill([WRITE_TIMEOUT_MS]));
    expect(await signalFor({ method: 'GET' })).toBeUndefined();
    expect(await signalFor()).toBeUndefined();
    const own = new AbortController().signal;
    expect(await signalFor({ method: 'POST', signal: own })).toBe(own);
  });
});
