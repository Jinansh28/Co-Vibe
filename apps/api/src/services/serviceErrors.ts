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

/** What is known about a write that was not confirmed as saved. */
const UNCONFIRMED_WRITES = {
  /** The database does not accept the value. Repeating the request cannot help. */
  refused: {
    status: 400,
    error: 'Bad Request',
    message: 'The database does not accept this value. Nothing was saved.',
  },
  /** The request contradicts what is already saved. */
  conflict: {
    status: 409,
    error: 'Conflict',
    message: 'This does not match what is already saved. Nothing was changed.',
  },
  /** The person or project already has as many as allowed. */
  limit: {
    status: 409,
    error: 'Conflict',
    message: 'The limit is reached. Nothing was saved.',
  },
  not_saved: {
    status: 503,
    error: 'Service Unavailable',
    message: 'This was not saved. You can try again.',
  },
  /** No answer arrived, so the write may or may not have happened. */
  unknown: {
    status: 504,
    error: 'Gateway Timeout',
    message: 'The database did not confirm this. It may or may not have been saved.',
  },
  partial: { status: 500, error: 'Internal Server Error', message: 'Only a part was saved.' },
} as const;

export type WriteOutcome = keyof typeof UNCONFIRMED_WRITES;

/** A write that must not be reported as saved. Its message is safe to show to the user. */
export class WriteError extends Error {
  readonly status: (typeof UNCONFIRMED_WRITES)[WriteOutcome]['status'];

  constructor(
    readonly outcome: WriteOutcome,
    message: string = UNCONFIRMED_WRITES[outcome].message
  ) {
    super(message);
    this.name = 'WriteError';
    this.status = UNCONFIRMED_WRITES[outcome].status;
  }

  toJSON() {
    return {
      error: UNCONFIRMED_WRITES[this.outcome].error,
      code: `WRITE_${this.outcome.toUpperCase()}`,
      message: this.message,
    };
  }
}

interface WriteAnswer {
  error: { code?: string; message?: string } | null;
  /** HTTP status. The client reports 0 if no answer arrived. */
  status?: number;
}

function writeOutcome({ error, status = 0 }: WriteAnswer): WriteOutcome {
  const code = error?.code;
  // Without a code, the answer comes from the network or a gateway, not from the database.
  if (!code) return status >= 400 && status < 500 ? 'not_saved' : 'unknown';
  // PostgreSQL's own codes for a transaction whose result it does not know.
  if (code === '40003' || code === '08007') return 'unknown';
  if (code === '23503' || code === '23505') return 'conflict';
  if (/^2[23]/.test(code)) return 'refused';
  return 'not_saved';
}

/** Throws unless the database confirmed the write. The database's own words stay in the log. */
export function assertWritten(operation: string, answer: WriteAnswer): void {
  if (!answer.error) return;
  const outcome = writeOutcome(answer);
  console.error('[database] Write not confirmed', {
    operation,
    outcome,
    code: answer.error.code,
    message: answer.error.message,
  });
  throw new WriteError(outcome);
}
