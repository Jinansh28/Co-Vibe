import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, pause, until, type Fixture, type Identity } from '../fixture.ts';
import { ACCESS_DENIED, connectionStatus, openRoom } from '../roomClient.ts';
import { FAKE_JWT_SECRET } from './fakeSupabase.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';
import { pairScriptedRuntime, PROTOCOL } from './scriptedRuntime.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/**
 * Simulated: the real Worker and room in the local engine, with a fake Supabase. Every role is
 * changed directly in the table, as an administrator would, so nothing notifies the Worker.
 */
describe('SIMULATED: roles that change while people are connected (BUG-026)', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let bob: Identity;
  let carol: Identity;
  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
    alice = await fixture.identity('Alice');
    bob = await fixture.identity('Bob');
    carol = await fixture.identity('Carol');
  });
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  /** A workspace of Alice in which Bob is an editor and Carol is a viewer. */
  async function setup(label: string) {
    const project = await fixture.project(alice, label);
    const workspaceId = await fixture.workspace(alice, project.id);
    for (const [person, role] of [
      [bob, 'editor'],
      [carol, 'viewer'],
    ] as const) {
      await fixture.join(person, project.joinCode);
      await fixture.setRole(person, project.id, role);
    }
    return {
      projectId: project.id,
      workspaceId,
      open: (person: Identity) => openRoom(fixture, person, workspaceId),
      /** The document as the room saved it. */
      async saved() {
        await worker.restart();
        const reader = await openRoom(fixture, alice, workspaceId);
        const text = reader.text();
        reader.close();
        return text;
      },
    };
  }

  it('ends every tab of a demoted editor, and keeps none of their later edits', async () => {
    const room = await setup('tabs');
    const owner = await room.open(alice);
    const tabs = [await room.open(bob), await room.open(bob), await room.open(bob)];
    tabs[1].insert('<while an editor>');
    await until('the edit to reach the owner', () => owner.text().includes('<while an editor>'));

    await fixture.setRole(bob, room.projectId, 'viewer');
    // All tabs write at once, so none of them can rely on the refusal of another.
    tabs.forEach((tab, index) => tab.insert(`<stale tab ${index}>`));
    await until('every tab to be refused', () => tabs.every((tab) => tab.closed));
    expect(tabs.map((tab) => tab.closed!.code)).toEqual(tabs.map(() => ACCESS_DENIED));
    await owner.settled();
    expect(owner.received('<stale tab')).toBe(false);

    // The new tab gets the current role: it reads, and it cannot write.
    const viewer = await room.open(bob);
    expect(viewer.text()).toBe(owner.text());
    viewer.insert('<as a viewer>');
    await until('the viewer to be refused', () => viewer.closed);
    owner.close();
    const saved = await room.saved();
    expect(saved).toContain('<while an editor>');
    expect(saved).not.toContain('<stale tab');
    expect(saved).not.toContain('<as a viewer>');
  });

  it('judges people with different roles separately when they write together', async () => {
    const room = await setup('mixed');
    const [owner, editor, viewer] = [
      await room.open(alice),
      await room.open(bob),
      await room.open(carol),
    ];
    viewer.insert('<viewer>');
    editor.insert('<editor>');
    owner.insert('<owner>');
    await until('the viewer to be refused', () => viewer.closed);
    await until('the others to agree', () =>
      ['<editor>', '<owner>'].every(
        (edit) => owner.text().includes(edit) && editor.text().includes(edit)
      )
    );
    expect(viewer.closed!.code).toBe(ACCESS_DENIED);
    expect([owner.closed, editor.closed]).toEqual([undefined, undefined]);
    expect(owner.received('<viewer>') || editor.received('<viewer>')).toBe(false);

    // Both roles change. The open connections follow, without a new connection for the promotion.
    const again = await room.open(carol);
    await fixture.setRole(carol, room.projectId, 'editor');
    await fixture.setRole(bob, room.projectId, 'viewer');
    again.insert('<promoted>');
    editor.insert('<demoted>');
    await until('the promoted member to be heard', () => owner.text().includes('<promoted>'));
    await until('the demoted member to be refused', () => editor.closed);
    expect(editor.closed!.code).toBe(ACCESS_DENIED);
    expect(again.closed).toBeUndefined();
    expect(owner.received('<demoted>')).toBe(false);
    again.close();
    owner.close();
    const saved = await room.saved();
    expect(saved).toContain('<promoted>');
    expect(saved).not.toContain('<demoted>');
    expect(saved).not.toContain('<viewer>');
  });

  it('accepts no edit typed after a demotion that commits while others are checked', async () => {
    const room = await setup('race');
    const [owner, editor] = [await room.open(alice), await room.open(bob)];
    // Checks are slow, so the demotion happens during one of them.
    worker.supabase.delayMembership(120);
    const typed: Array<{ edit: string; at: number }> = [];
    const timer = setInterval(() => {
      const edit = `<b${typed.length}>`;
      typed.push({ edit, at: Date.now() });
      editor.insert(edit);
      owner.insert(`<a${typed.length}>`);
    }, 20);
    let committed: number;
    try {
      await until('edits to arrive', () => owner.received('<b3>'));
      await fixture.setRole(bob, room.projectId, 'viewer');
      committed = Date.now();
      await until('the editor to be refused', () => editor.closed);
      await pause(200);
    } finally {
      clearInterval(timer);
      worker.supabase.delayMembership(0);
    }
    const late = typed.filter(({ at }) => at > committed);
    expect(late.length).toBeGreaterThan(0);
    await owner.settled();
    expect(late.filter(({ edit }) => owner.received(edit))).toEqual([]);
    owner.close();
    const saved = await room.saved();
    expect(late.filter(({ edit }) => saved.includes(edit))).toEqual([]);
  });

  it('uses the role of the workspace that a person switches to', async () => {
    const [first, second] = [await setup('first'), await setup('second')];
    await fixture.setRole(bob, second.projectId, 'viewer');
    const editor = await first.open(bob);
    editor.insert('<first>');
    await editor.settled();
    editor.close();

    // Both connections of one person, one per workspace, at the same time.
    const [there, back] = [await second.open(bob), await first.open(bob)];
    there.insert('<second>');
    back.insert('<back>');
    await until('the second workspace to refuse', () => there.closed);
    await back.settled();
    expect(there.closed!.code).toBe(ACCESS_DENIED);
    expect(back.closed).toBeUndefined();
    back.close();

    // Losing one workspace says nothing about the other.
    await fixture.removeMember(bob, first.projectId);
    expect(await connectionStatus(fixture, bob, first.workspaceId)).toBe(403);
    expect(await connectionStatus(fixture, bob, second.workspaceId)).toBe(101);
    expect(await second.saved()).toBe('');
    expect(await first.saved()).toContain('<back>');
  });

  it('believes no role or identity that a client claims', async () => {
    const room = await setup('claims');
    const owner = await room.open(alice);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const sign = (claims: object, secret: string) => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ exp, ...claims })}`;
      return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
    };

    // A valid session of a viewer with extra claims. A person can edit their own user_metadata.
    const claims = {
      sub: carol.id,
      role: 'owner',
      userId: alice.id,
      user_metadata: { role: 'owner', sub: alice.id },
      app_metadata: { role: 'owner' },
    };
    const dressedUp = { ...carol, token: sign(claims, FAKE_JWT_SECRET) };
    const viewer = await room.open(dressedUp);
    viewer.insert('<claimed>');
    await until('the viewer to be refused', () => viewer.closed);
    expect(viewer.closed!.code).toBe(ACCESS_DENIED);
    await owner.settled();
    expect(owner.received('<claimed>')).toBe(false);

    // Sessions of the owner that nobody issued.
    const [header, , signature] = alice.token.split('.');
    const { token: runtimeGrant } = await pairScriptedRuntime(fixture, alice, room.workspaceId);
    for (const token of [
      sign({ sub: alice.id }, 'another-secret-0123456789-abcdef'),
      `${header}.${part({ sub: alice.id, exp: 4102444800 })}.${signature}`,
      `${part({ alg: 'none' })}.${part({ sub: alice.id, exp: 4102444800 })}.`,
      sign({ sub: alice.id, exp: 1 }, FAKE_JWT_SECRET),
      runtimeGrant,
    ])
      expect(await connectionStatus(fixture, { ...alice, token }, room.workspaceId)).toBe(401);
    owner.close();
  });

  it('gives a runtime no access after a demotion, also not with its old pairing', async () => {
    const room = await setup('runtime');
    const pairing = await pairScriptedRuntime(fixture, bob, room.workspaceId);
    const runtime = await pairing.connect();
    expect(runtime.status).toBe(101);
    /** What the runtime asks before each request to its local server. */
    const validate = async () =>
      (
        await fetch(`${fixture.api}/api/v1/runtime/pairing/validate`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${pairing.token}`, ...PROTOCOL },
        })
      ).status;
    expect(await validate()).toBe(204);

    await fixture.setRole(bob, room.projectId, 'viewer');
    expect(await validate()).toBe(403);
    const commit = await fixture.post(bob, `/api/v1/workspaces/${room.workspaceId}/commit`, {
      message: 'Too late',
    });
    expect(commit.status).toBe(403);
    expect(runtime.received).toEqual([]);
    runtime.ping();
    await until('the open connection to end', () => runtime.closed);
    expect(runtime.closed).toEqual({ code: 1008, reason: 'Runtime access revoked' });
    expect((await pairing.connect()).status).toBe(403);
    await worker.restart();
    expect((await pairing.connect()).status).toBe(403);

    // The pairing itself is still valid, so it works again with the role that it needs.
    await fixture.setRole(bob, room.projectId, 'editor');
    const again = await pairing.connect();
    expect(again.status).toBe(101);
    again.close();
  });
});
