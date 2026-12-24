import { describe, expect, it } from 'vitest';
import {
  AgentStatusReportSchema,
  OperationClaimSchema,
  PairingVerifySchema,
  ProcessExecSchema,
  WsEnvelopeSchema,
} from '../src/index.js';

/** What must stay the same when the validation library changes. */
describe('validation contract', () => {
  const digest = 'a'.repeat(64);

  // PostgreSQL stores such IDs, although the UUID standard gives them no version.
  it.each([
    '00000000-0000-0000-0000-000000000001',
    '11111111-1111-1111-1111-111111111111',
    'ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF',
  ])('accepts the ID %s', (id) => {
    expect(OperationClaimSchema.safeParse({ claimId: id, digest }).success).toBe(true);
    expect(PairingVerifySchema.safeParse({ challengeId: id, workspaceId: id }).success).toBe(true);
  });

  it.each(['', 'x', '1'.repeat(36), ' 11111111-1111-4111-8111-111111111111', null, 1])(
    'refuses the ID %j',
    (id) => expect(OperationClaimSchema.safeParse({ claimId: id, digest }).success).toBe(false)
  );

  it('checks every value of a record, and fills in missing parts', () => {
    const exec = { processId: 'p', command: 'node' };
    expect(ProcessExecSchema.safeParse({ ...exec, env: { A: 'b' } }).success).toBe(true);
    expect(ProcessExecSchema.safeParse({ ...exec, env: { A: 1 } }).success).toBe(false);
    expect(AgentStatusReportSchema.parse({})).toEqual({ runs: {}, changeSets: {}, operations: {} });
    expect(AgentStatusReportSchema.safeParse({ runs: { a: 'done' } }).success).toBe(false);
  });

  it('refuses a message without its required parts', () => {
    expect(WsEnvelopeSchema.safeParse({ type: 'x' }).success).toBe(false);
  });
});
