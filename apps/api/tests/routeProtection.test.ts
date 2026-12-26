import { describe, expect, it } from 'vitest';
import app from '../src/index.js';

/** These need no sign-in. The pairing exchange checks a proof of its own. */
const PUBLIC = ['GET /api/v1/health', 'POST /api/v1/runtime/pairing/exchange'];
/** The last ones are line ends, which made some Hono versions skip middleware for `*`. */
const VALUES = ['x', '%2F', '..%2Fauth', 'x%0A', '%0D', 'x%E2%80%A8', '%E2%80%A9x'];
const ENDINGS = ['', '/', '%0A', '/%0A'];

const env = {
  ENVIRONMENT: 'test',
  SUPABASE_JWT_SECRET: 'local-fixture-secret-0123456789abcdef',
  RUNTIME_JWT_SECRET: 'local-fixture-runtime-0123456789abcdef',
};
const routes = new Map(
  app.routes
    .filter(({ method, path }) => method !== 'ALL' && path.startsWith('/api/v1/'))
    .map((route) => [`${route.method} ${route.path}`, route])
);

/** Authentication is middleware for `*`, so a router that skips it would open every route. */
describe('Routes without a sign-in', () => {
  it('finds the routes of the API', () => {
    expect(routes.size).toBeGreaterThan(40);
    expect([...routes.keys()]).toEqual(expect.arrayContaining(PUBLIC));
  });

  it.each([...routes].filter(([name]) => !PUBLIC.includes(name)))(
    'refuses %s in every spelling',
    async (_name, { method, path }) => {
      for (const value of VALUES)
        for (const ending of ENDINGS) {
          const url = path.replace(/:\w+(\{[^}]*\})?/g, value) + ending;
          const body = method === 'GET' ? undefined : '{}';
          const { status } = await app.request(url, { method, body }, env as never);
          expect({ url, status }).toEqual({ url, status: 401 });
        }
    }
  );
});
