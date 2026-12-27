import type { Context } from 'hono';
import type { Env } from '../middleware/auth.js';
import { roomObject } from './roomObject.js';

/** Only the Worker can reach the counting object, and its public route never forwards this path. */
export const JOIN_ATTEMPT_PATH = '/internal/join-attempt';
/** How often one account may try a collaboration code in a day, right or wrong. */
export const MAX_JOIN_ATTEMPTS_PER_ACCOUNT = 20;
/** The same for one network, against many accounts. An office or a school can share one. */
export const MAX_JOIN_ATTEMPTS_PER_NETWORK = 200;

/** A person with IPv6 has a whole /64 network, so its first four groups are one place. */
export function networkOf(address: string): string {
  if (!address.includes(':')) return address;
  const [head, tail] = address.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? [] : Array(Math.max(0, 8 - left.length - right.length));
  return [...left, ...zeros.fill('0'), ...right]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}

/** Counts are kept by hash, because an address or account must not be readable in object names. */
async function counterName(kind: string, value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return `join-${kind}:${Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Counts this attempt before the code is looked up, so requests at the same moment cannot get past
 * the limit. Returns the refusal. If the attempt cannot be counted, it is refused too.
 */
export async function refuseJoinAttempt(c: Context<Env>, userId: string): Promise<Response | null> {
  const rooms = c.env?.WORKSPACE_ROOM;
  // Hosted Workers always have this binding. Only development and tests run without it.
  if (!rooms) return null;
  const address = c.req.header('CF-Connecting-IP');
  const counters: Array<[kind: string, value: string, limit: number]> = [
    ['account', userId, MAX_JOIN_ATTEMPTS_PER_ACCOUNT],
  ];
  if (address) counters.push(['network', networkOf(address), MAX_JOIN_ATTEMPTS_PER_NETWORK]);
  try {
    // One after the other, so an account at its limit does not use up its network.
    for (const [kind, value, limit] of counters) {
      const answer = await roomObject(rooms, await counterName(kind, value), c.env).fetch(
        new Request('https://room' + JOIN_ATTEMPT_PATH, {
          method: 'POST',
          body: JSON.stringify({ limit }),
        })
      );
      if (answer.status === 429)
        return c.json(
          {
            error: 'Too Many Requests',
            code: 'JOIN_LIMIT',
            message: 'Too many collaboration codes were tried today. Try again after 00:00 UTC.',
          },
          429
        );
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
    }
    return null;
  } catch (err) {
    console.error('An attempt to join was not counted', {
      error: err instanceof Error ? err.message : String(err),
    });
    return c.json(
      { error: 'Service Unavailable', message: 'Joining is not possible right now. Try again.' },
      503
    );
  }
}
