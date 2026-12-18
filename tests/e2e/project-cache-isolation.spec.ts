import { test, expect, type Page } from '@playwright/test';
import { createHmac, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { authMiddleware } from '../../apps/api/src/middleware/auth.js';
import { projectRoutes } from '../../apps/api/src/routes/projects.js';
import { projectService } from '../../apps/api/src/services/projectService.js';

const fixtureSecret = 'co-vibe-local-cache-isolation-fixture-secret';
const apiRequire = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const Hono = apiRequire('hono').Hono as new () => typeof projectRoutes;
const bindings = { ENVIRONMENT: 'test', SUPABASE_JWT_SECRET: fixtureSecret };

function identity(name: string) {
  const user = {
    id: randomUUID(),
    email: name.toLowerCase() + '@cache-fixture.invalid',
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: {},
    user_metadata: { full_name: name },
    created_at: new Date().toISOString(),
  };
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      role: 'authenticated',
      aud: 'authenticated',
      iat: now,
      exp: now + 3600,
    })
  ).toString('base64url');
  const token =
    header +
    '.' +
    payload +
    '.' +
    createHmac('sha256', fixtureSecret)
      .update(header + '.' + payload)
      .digest('base64url');
  return {
    user,
    session: {
      access_token: token,
      refresh_token: randomUUID(),
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: now + 3600,
      user,
    },
  };
}

test('BUG-024 isolates two authenticated accounts through logout, offline failure, same-account reload and direct identity switch', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120000);
  const alice = identity('Alice'),
    bob = identity('Bob');
  const oldEnv = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  projectService.reset();
  const api = new Hono();
  api.use('*', authMiddleware);
  api.route('/api/v1/projects', projectRoutes);
  const seed = async (actor: typeof alice, name: string) => {
    const response = await api.request(
      '/api/v1/projects',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + actor.session.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name }),
      },
      bindings
    );
    expect(response.status).toBe(201);
    const data = (await response.json()) as {
      project: { id: string; name: string; joinCode: string };
    };
    return data.project;
  };
  try {
    const privateA = await seed(alice, 'Alice confidential fixture project');
    const privateB = await seed(bob, 'Bob independent fixture project');
    const cacheA = 'co-vibe.projects.v2.' + alice.user.id,
      cacheB = 'co-vibe.projects.v2.' + bob.user.id;
    const actors = [alice, bob];
    let failure: 'alice' | 'bob' | null = null;
    let holdBob = false;
    let releaseBob: (() => void) | undefined;
    let bobRequests = 0,
      aliceRequests = 0;
    const headers = {
      'Access-Control-Allow-Origin': new URL(baseURL!).origin,
      'Access-Control-Allow-Headers':
        'authorization, apikey, content-type, x-client-info, cache-control, pragma',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Content-Type': 'application/json',
    };
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      const isAuth = url.pathname.startsWith('/auth/v1/');
      const isProjects = url.pathname === '/api/v1/projects';
      if (!isAuth && !isProjects) return route.continue();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const actor = actors.find(
        (item) => request.headers().authorization === 'Bearer ' + item.session.access_token
      );
      if (isAuth) {
        if (url.pathname.endsWith('/token')) {
          const body = request.postDataJSON();
          const found = actors.find(
            (item) =>
              item.user.email === body.email || item.session.refresh_token === body.refresh_token
          );
          return found
            ? route.fulfill({ json: found.session, headers })
            : route.fulfill({
                status: 400,
                json: { message: 'Invalid fixture identity' },
                headers,
              });
        }
        if (url.pathname.endsWith('/logout')) return route.fulfill({ status: 204, headers });
        if (url.pathname.endsWith('/user') && actor)
          return route.fulfill({ json: actor.user, headers });
        return route.fulfill({
          status: 401,
          json: { message: 'Unknown auth fixture request' },
          headers,
        });
      }
      expect(actor).toBeDefined();
      if (actor === alice) aliceRequests++;
      else bobRequests++;
      // Use the actual JWT middleware and project router before injecting availability failures.
      const response = await api.request(
        '/api/v1/projects',
        { headers: { Authorization: request.headers().authorization } },
        bindings
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const body = (await response.json()) as { projects: { id: string; joinCode: string }[] };
      expect(body.projects.map((project) => project.id)).toEqual([
        actor === alice ? privateA.id : privateB.id,
      ]);
      if (actor === bob && holdBob)
        await new Promise<void>((resolve) => {
          releaseBob = resolve;
        });
      if ((actor === alice && failure === 'alice') || (actor === bob && failure === 'bob'))
        return route.fulfill({ status: 503, json: { message: 'Fixture outage' }, headers });
      return route.fulfill({
        json: body,
        headers: { ...headers, 'Cache-Control': 'private, no-store' },
      });
    });
    await page.addInitScript(
      ({ project }) => {
        if (sessionStorage.getItem('fixture-seeded')) return;
        sessionStorage.setItem('fixture-seeded', 'yes');
        sessionStorage.setItem('unrelated-tab-setting', 'keep');
        localStorage.setItem('unrelated-local-setting', 'keep');
        localStorage.setItem(
          'co_vibe_projects_cache',
          JSON.stringify([{ ...project, role: 'owner' }])
        );
      },
      { project: privateA }
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const login = async (actor: typeof alice) => {
      await page.getByLabel('Email Address').fill(actor.user.email);
      await page.getByLabel('Password', { exact: true }).fill('local-fixture-password');
      await page.getByRole('button', { name: 'Sign In', exact: true }).click();
      await expect(
        page.getByRole('heading', {
          name: new RegExp('Welcome back, ' + actor.user.user_metadata.full_name),
        })
      ).toBeVisible();
    };
    const logout = async (actor: typeof alice) => {
      await page.getByLabel('Account for ' + actor.user.user_metadata.full_name).click();
      await page.getByRole('button', { name: 'Sign Out' }).click();
      await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
    };
    const assertNoAlice = async () => {
      await expect(page.getByText(privateA.name, { exact: true })).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Copy collaboration code ' + privateA.joinCode })
      ).toHaveCount(0);
      const stored = await page.evaluate(
        ({ key, name, code }) => ({
          old: sessionStorage.getItem(key),
          legacy: localStorage.getItem('co_vibe_projects_cache'),
          leaks: [...Object.values(sessionStorage), ...Object.values(localStorage)].filter(
            (value) => typeof value === 'string' && (value.includes(name) || value.includes(code))
          ).length,
          unrelated: [
            sessionStorage.getItem('unrelated-tab-setting'),
            localStorage.getItem('unrelated-local-setting'),
          ],
        }),
        { key: cacheA, name: privateA.name, code: privateA.joinCode }
      );
      expect(stored).toEqual({ old: null, legacy: null, leaks: 0, unrelated: ['keep', 'keep'] });
    };
    const startMonitor = async (direct = false) =>
      page.evaluate(
        ({ name, code, directSwitch }) => {
          const hits: string[] = [];
          const scan = () => {
            const body = document.body;
            if (
              !body ||
              (directSwitch &&
                !body.querySelector('h1')?.textContent?.includes('Welcome back, Bob'))
            )
              return;
            const strings = [
              body.textContent || '',
              ...Array.from(body.querySelectorAll('[aria-label],[title]')).flatMap((el) => [
                el.getAttribute('aria-label') || '',
                el.getAttribute('title') || '',
              ]),
            ];
            if (strings.some((value) => value.includes(name) || value.includes(code)))
              hits.push('DOM contains private project metadata');
            for (const storage of [localStorage, sessionStorage])
              for (let index = 0; index < storage.length; index++) {
                const key = storage.key(index);
                const value = key && storage.getItem(key);
                if (value && (value.includes(name) || value.includes(code)))
                  hits.push('Storage contains private project metadata');
              }
          };
          const observer = new MutationObserver(scan);
          observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
          });
          Reflect.set(window, '__cacheIsolationMonitor', { hits, observer });
          scan();
        },
        { name: privateA.name, code: privateA.joinCode, directSwitch: direct }
      );
    const stopMonitor = async () => {
      const hits = await page.evaluate(() => {
        const monitor = Reflect.get(window, '__cacheIsolationMonitor') as {
          hits: string[];
          observer: MutationObserver;
        };
        monitor.observer.disconnect();
        return monitor.hits;
      });
      expect(hits).toEqual([]);
    };
    const shot = async (name: string) => {
      if (process.env.CACHE_SHOTS)
        await page.screenshot({ path: join(process.env.CACHE_SHOTS, 'task12-' + name + '.png') });
    };

    await login(alice);
    await expect(page.getByText(privateA.name, { exact: true })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Copy collaboration code ' + privateA.joinCode })
    ).toBeVisible();
    expect(await page.evaluate((key) => sessionStorage.getItem(key), cacheA)).toContain(
      privateA.joinCode
    );
    expect(await page.evaluate(() => localStorage.getItem('co_vibe_projects_cache'))).toBeNull();
    await shot('alice-online');

    failure = 'alice';
    await page.reload();
    await expect(
      page.getByText('Couldn’t refresh projects. Showing the local list.')
    ).toBeVisible();
    await expect(page.getByText(privateA.name, { exact: true })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Copy collaboration code ' + privateA.joinCode })
    ).toBeVisible();
    await shot('alice-offline-reload');
    await page.evaluate(() => Reflect.set(window, '__sameDocument', true));
    await logout(alice);
    await assertNoAlice();
    await startMonitor();
    failure = 'bob';
    holdBob = true;
    await login(bob);
    await expect(page.getByTestId('projects-loading')).toBeVisible();
    await assertNoAlice();
    await expect.poll(() => bobRequests).toBeGreaterThan(0);
    holdBob = false;
    releaseBob?.();
    await expect(page.getByText('Projects unavailable', { exact: true })).toBeVisible();
    await assertNoAlice();
    await shot('bob-failed-list');
    for (const section of ['My Projects', 'Shared Projects', 'Recent', 'Home']) {
      await page.getByRole('button', { name: section, exact: true }).click();
      await assertNoAlice();
    }
    await stopMonitor();
    expect(await page.evaluate(() => Reflect.get(window, '__sameDocument'))).toBe(true);

    failure = null;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByText(privateB.name, { exact: true })).toBeVisible();
    await assertNoAlice();
    expect(await page.evaluate((key) => sessionStorage.getItem(key), cacheB)).toContain(
      privateB.joinCode
    );
    await logout(bob);
    expect(await page.evaluate((key) => sessionStorage.getItem(key), cacheB)).toBeNull();
    const previousAliceRequests = aliceRequests;
    await login(alice);
    await expect(page.getByText(privateA.name, { exact: true })).toBeVisible();
    expect(aliceRequests).toBeGreaterThan(previousAliceRequests);
    await shot('alice-restored');

    // Supabase's real SDK receives a cross-tab SIGNED_IN event without a page reload.
    // The fixture supplies B's signed test session through the SDK's documented storage channel.
    await startMonitor(true);
    failure = 'bob';
    await page.evaluate((session) => {
      const key = Object.keys(localStorage).find(
        (name) => name.startsWith('sb-') && name.endsWith('-auth-token')
      );
      if (!key) throw new Error('SDK auth storage key unavailable');
      localStorage.setItem(key, JSON.stringify(session));
      const channel = new BroadcastChannel(key);
      channel.postMessage({ event: 'SIGNED_IN', session });
      channel.close();
    }, bob.session);
    await expect(page.getByRole('heading', { name: /Welcome back, Bob/ })).toBeVisible();
    await expect(page.getByText('Projects unavailable', { exact: true })).toBeVisible();
    await assertNoAlice();
    await stopMonitor();
    await shot('bob-direct-switch');
    expect(await page.evaluate(() => Reflect.get(window, '__sameDocument'))).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    projectService.reset();
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
