import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as protocol from '../src/index.js';
import {
  AgentStatusReportSchema,
  limitedList,
  MAX_LIST_ITEMS,
  OperationPreviewSchema,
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

/** GHSA-mrhx-c7xc-m3w5: Zod keeps a problem for every wrong entry unless there is a maximum. */
describe('lists from outside', () => {
  const issues = (schema: z.ZodType, value: unknown) => schema.safeParse(value).error!.issues;
  const wrong = Array.from({ length: MAX_LIST_ITEMS + 1 }, () => ({}));
  const wrongRecord = Object.fromEntries(wrong.map((entry, index) => [index, entry]));

  it('stops at a list or an object that is too long, instead of checking every entry', () => {
    expect(issues(limitedList(z.string()), wrong)).toHaveLength(1);
    expect(issues(ProcessExecSchema, { command: 'node', args: wrong })).toHaveLength(1);
    expect(issues(ProcessExecSchema, { command: 'node', env: wrongRecord })).toHaveLength(1);
    expect(issues(AgentStatusReportSchema, { runs: wrongRecord })).toHaveLength(1);
    expect(issues(OperationPreviewSchema, { scripts: wrongRecord })).toHaveLength(1);
  });

  it('has a maximum in every schema of this package', () => {
    const unlimited: string[] = [];
    let lists = 0;
    const visit = (schema: unknown, name: string, seen: Set<unknown>) => {
      if (!(schema instanceof z.ZodType) || seen.has(schema)) return;
      seen.add(schema);
      const def = schema._zod.def as unknown as Record<string, unknown>;
      if (def.type === 'array') {
        lists++;
        const checks = (def.checks ?? []) as Array<{ _zod: { def: { check: string } } }>;
        if (!checks.some(({ _zod }) => _zod.def.check === 'max_length')) unlimited.push(name);
      }
      for (const [key, value] of Object.entries(def))
        for (const [part, child] of value instanceof z.ZodType
          ? [[key, value] as const]
          : value && typeof value === 'object'
            ? Object.entries(value)
            : [])
          visit(child, `${name}.${part}`, seen);
    };
    for (const [name, value] of Object.entries(protocol)) visit(value, name, new Set());
    expect(unlimited).toEqual([]);
    // Shows that the search finds lists at all.
    expect(lists).toBeGreaterThan(10);
  });
});
