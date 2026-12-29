import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEPT_CHARACTERS, StreamBuffer } from '../src/process/streamBuffer.js';

const KEY = 'AIzaSyDummyKeyForUnitTesting1234567890abcd';

describe('StreamBuffer', () => {
  let shown = '';
  const create = (maxBytesPerMinute?: number) => {
    shown = '';
    return new StreamBuffer({
      processId: 'p',
      stream: 'stdout',
      maxBytesPerMinute,
      onChunk: (chunk) => (shown += chunk),
    });
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('joins a character that lies in two chunks (BUG-059)', () => {
    const buffer = create();
    const bytes = Buffer.from('नमस्ते é 🎉\n');
    for (const byte of bytes) buffer.write(Buffer.from([byte]));
    buffer.end();
    expect(shown).toBe('नमस्ते é 🎉\n');
    expect(buffer.getBufferedContent()).toBe('नमस्ते é 🎉\n');
  });

  it('hides a secret at every place where it can be cut (BUG-063)', () => {
    const secrets = [
      `key ${KEY} end\n`,
      ...['ghp', 'gho', 'ghu', 'ghs', 'ghr'].map((kind) => `${kind}_${'a'.repeat(36)}\n`),
      `github_pat_${'b'.repeat(30)}\n`,
      `eyJabc.eyJdef.sig-nature\n`,
      `MY_SERVICE_PASSWORD="two words"\n`,
      `PASSWORD=verysecretvalue\n`,
      `authorization: Bearer verysecretvalue\n`,
      `-----BEGIN PRIVATE KEY-----\nverysecretvalue\n-----END PRIVATE KEY-----\n`,
    ];
    for (const secret of secrets) {
      for (let at = 1; at < secret.length; at++) {
        const buffer = create();
        buffer.write(secret.slice(0, at));
        buffer.write(secret.slice(at));
        buffer.end();
        expect(shown, `${secret} at ${at}`).toContain('[REDACTED_SECRET]');
        for (const part of [KEY.slice(8), 'aaaaaaaa', 'bbbbbbbb', 'sig-nature', 'two words'])
          expect(shown, `${secret} at ${at}`).not.toContain(part);
        expect(shown).not.toContain('verysecretvalue');
        expect(buffer.getBufferedContent()).toBe(shown);
      }
    }
  });

  it('shows ordinary text at once, and a question that looks like a secret soon', () => {
    const buffer = create();
    buffer.write('Continue? ');
    expect(shown).toBe('Continue? ');
    buffer.write('PASSWORD=');
    expect(shown).toBe('Continue? ');
    vi.advanceTimersByTime(150);
    expect(shown).toBe('Continue? PASSWORD=');
  });

  it('keeps the start and the end of a long output, and no more (BUG-062)', () => {
    const buffer = create(1024);
    buffer.write('first line\n');
    for (let i = 0; i < 600; i++) buffer.write('x'.repeat(10_000));
    buffer.write('\nlast line');
    buffer.end();
    const kept = buffer.getBufferedContent();
    expect(kept.startsWith('first line\n')).toBe(true);
    expect(kept.endsWith('\nlast line')).toBe(true);
    expect(kept).toContain('characters of the output were left out');
    expect(kept.length).toBeLessThan(3 * KEPT_CHARACTERS + 200);
  });
});
