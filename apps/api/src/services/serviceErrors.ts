/** An authoritative dependency could not answer. This is never evidence that access was denied. */
export class ServiceUnavailableError extends Error {
  constructor(operation: string) {
    super(`Service unavailable: ${operation}`);
    this.name = 'ServiceUnavailableError';
  }
}

/** Throws when a query failed, so callers cannot mistake the failure for an empty result. */
export function assertQueryAvailable(
  operation: string,
  error: { code?: string; message?: string } | null | undefined
): void {
  if (!error) return;
  console.error('[database] Query failed', {
    operation,
    code: error.code,
    message: error.message,
  });
  throw new ServiceUnavailableError(operation);
}
