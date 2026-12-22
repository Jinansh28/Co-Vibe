import { describe, expect, it } from 'vitest';
import {
  canonicalWorkspaceId,
  normalizeWorkspaceId,
  PairingVerifySchema,
  RuntimeRpcRequestSchema,
  RuntimeWorkspaceIdSchema,
} from '../src/index.js';

const id = 'abcdef01-1111-4111-8111-abcdefabcdef';

describe('workspace IDs', () => {
  it('gives every spelling of one UUID the same canonical value', () => {
    for (const spelling of [id, id.toUpperCase(), id.replace('abcdef', 'AbCdEf')]) {
      expect(canonicalWorkspaceId(spelling)).toBe(id);
      expect(normalizeWorkspaceId(spelling)).toBe(id);
      expect(RuntimeWorkspaceIdSchema.parse(spelling)).toBe(id);
      expect(
        PairingVerifySchema.parse({ workspaceId: spelling, challengeId: id }).workspaceId
      ).toBe(id);
      expect(
        RuntimeRpcRequestSchema.parse({
          type: 'rpc.request',
          requestId: '1',
          method: 'git.status',
          workspaceId: spelling,
        }).workspaceId
      ).toBe(id);
    }
  });

  it('never repairs malformed input', () => {
    for (const value of [
      '',
      ' ' + id,
      id + ' ',
      id + '\n',
      `{${id}}`,
      'urn:uuid:' + id,
      id.replaceAll('-', ''),
      id.slice(1),
      id.replace('a', 'g'),
      id.replace('-4111-', '-9111-'),
    ]) {
      expect(canonicalWorkspaceId(value)).toBeNull();
      expect(normalizeWorkspaceId(value)).toBe(value);
    }
    for (const value of [undefined, null, 1, {}, [id]])
      expect(canonicalWorkspaceId(value)).toBeNull();
  });

  it('keeps the spelling of daemon-local names and still rejects unsafe ones', () => {
    expect(RuntimeWorkspaceIdSchema.parse('Local-Workspace')).toBe('Local-Workspace');
    expect(RuntimeWorkspaceIdSchema.safeParse('../' + id).success).toBe(false);
    expect(RuntimeWorkspaceIdSchema.safeParse('.').success).toBe(false);
  });
});
