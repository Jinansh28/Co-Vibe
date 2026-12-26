import {
  OperationSchema,
  RUNTIME_PROTOCOL_HEADER,
  RUNTIME_PROTOCOL_VERSION,
  type Operation,
  type OperationProposal,
  type OperationResult,
  type RuntimeGrant,
} from '@co-vibe/protocol';

/** The Worker answered that this is not allowed. Repeating the request cannot help. */
export class OperationRequestRefused extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'OperationRequestRefused';
  }
}

/** Every request can be repeated: the ID of the operation or of the claim identifies it. */
export interface OperationsClient {
  readonly runtimeId: string;
  register(proposal: OperationProposal): Promise<Operation>;
  read(id: string): Promise<Operation>;
  claim(id: string, claim: { claimId: string; digest: string }): Promise<Operation>;
  finish(id: string, result: OperationResult & { claimId: string }): Promise<Operation>;
}

export const runtimeHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  [RUNTIME_PROTOCOL_HEADER]: String(RUNTIME_PROTOCOL_VERSION),
});

/**
 * Uses the grant of the person who paired, so the Worker knows whose computer asks. Any answer
 * that is not a clear one throws a plain error, and nothing may run because of it.
 */
export function createOperationsClient(
  workerUrl: URL,
  grant: Pick<RuntimeGrant, 'sub'>,
  token: string
): OperationsClient {
  const request = async (path: string, body?: object): Promise<Operation> => {
    const response = await fetch(new URL(`/api/v1/runtime/operations${path}`, workerUrl), {
      method: body ? 'POST' : 'GET',
      headers: { ...runtimeHeaders(token), 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok) return OperationSchema.parse(answer?.operation);
    // A busy or broken Worker says nothing about the operation.
    if (response.status >= 500 || response.status === 408 || response.status === 429)
      throw new Error(`The Worker answered with HTTP ${response.status}`);
    throw new OperationRequestRefused(
      typeof answer?.code === 'string' ? answer.code : `HTTP_${response.status}`,
      typeof answer?.message === 'string' ? answer.message : 'The Worker refused this.'
    );
  };
  const of = (id: string) => `/${encodeURIComponent(id)}`;
  return {
    runtimeId: grant.sub,
    register: (proposal) => request('', proposal),
    read: (id) => request(of(id)),
    claim: (id, claim) => request(`${of(id)}/claim`, claim),
    finish: (id, result) => request(`${of(id)}/result`, result),
  };
}
