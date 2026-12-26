/**
 * The assignment routes through Fastify's `inject` (backlog #48;
 * vendor-spec.md §4, §6 and the #48 note): the owner offers and posts, a
 * vendor claims, accepts and declines on the owner's roster, a stranger
 * and a non-member get the same 404 as nothing, and accepting opens the
 * owner's project to the vendor through #45's grant.
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  emptyErrorCounts,
  hashPassword,
  segmentWords,
  type AuditActor,
} from '@cat-tool/core';
import {
  addRosterMembership,
  addVendor,
  addQaIssue,
  addTmRef,
  analyseTierWords,
  createAccount,
  createTm,
  createVendorFile,
  dismissQaIssue,
  noteQaDeferredEdit,
  setQaDeferred,
  sweepQa,
  listEvents,
  listRosterTenants,
  grantProjectAuthorization,
  listSegments,
  openPlatformDb,
  openProjectDb,
  revokeProjectAuthorization,
  openVendorFile,
  getVendorByAccount,
  setCapacity,
  setVendorRate,
  type Account,
} from '@cat-tool/db';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { ServerConfig } from './config.js';
import { tenantOf } from './tenant.fixture.js';
import { projectPath } from './storage.js';

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../fixtures/docx/form-minimal.docx',
);
const SETUP: AuditActor = { actor: { kind: 'system', name: 'test-setup' }, label: null };

let dir: string;
let config: ServerConfig;
let app: FastifyInstance;
let alice: Account; // the owner
let bob: Account; // a vendor on alice's roster
let carol: Account; // another
let dave: Account; // an account on nobody's roster

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-assignments-'));
  config = {
    port: 0,
    dbPath: join(dir, 'platform.sqlite'),
    storageRoot: join(dir, 'storage'),
  };
  const platform = openPlatformDb(config.dbPath);
  const make = (name: string, role?: 'vendor') =>
    createAccount(platform, {
      email: `${name}@example.com`,
      passwordHash: hashPassword(`${name}-pw`),
      actor: SETUP,
      ...(role ? { role } : {}),
    });
  alice = make('alice');
  bob = make('bob', 'vendor');
  carol = make('carol', 'vendor');
  dave = make('dave');
  platform.close();

  // alice's roster: bob and carol, written as #51's routes will one day
  const { mkdirSync } = await import('node:fs');
  const rosterPath = join(config.storageRoot, alice.storageRoot, 'vendors.ctv');
  mkdirSync(dirname(rosterPath), { recursive: true });
  const roster = createVendorFile(rosterPath, { generator: 'test' });
  for (const a of [bob, carol]) addVendor(roster, { accountId: a.id, actor: SETUP });
  roster.close();

  app = await buildApp({ config, logger: false });
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

async function login(name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { email: `${name}@example.com`, password: `${name}-pw` },
  });
  return (res.json() as { token: string }).token;
}

const as = (token: string) => ({ authorization: `Bearer ${token}` });

async function aliceWithProject(): Promise<string> {
  const token = await login('alice');
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers: as(token),
        payload: { name: 'job', srcLang: 'en', tgtLang: 'de' },
      })
    ).statusCode,
  ).toBe(201);
  const form = new FormData();
  form.append('file', new Blob([readFileSync(FIXTURE)]), 'form-minimal.docx');
  await app.inject({
    method: 'POST',
    url: '/api/projects/job/files',
    headers: as(token),
    payload: form,
  });
  return token;
}

const offerBody = (over: Record<string, unknown> = {}) => ({
  project: 'job',
  channel: 'direct',
  vendors: [bob.id],
  deadline: '2026-03-10T17:00:00Z',
  instructions: 'Formal register.',
  ...over,
});

const post = (token: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/assignments', headers: as(token), payload });

const act = (
  token: string,
  id: number,
  verb: string,
  tenant: number | string = tenantOf(config, alice).id,
) =>
  app.inject({
    method: 'POST',
    url: `/api/assignments/${id}/${verb}?tenant=${tenant}`,
    headers: as(token),
    payload: {},
  });

const get = (token: string, id: number | string, tenant?: number | string) =>
  app.inject({
    method: 'GET',
    url: `/api/assignments/${id}${tenant === undefined ? '' : `?tenant=${tenant}`}`,
    headers: as(token),
  });

describe('the owner offers a project', () => {
  it('pushes it to one vendor on the roster, and sees all of it', async () => {
    const a = await aliceWithProject();
    const res = await post(a, offerBody());
    expect(res.statusCode, res.body).toBe(201);
    const { assignment } = res.json() as { assignment: Record<string, unknown> };
    expect(assignment).toMatchObject({
      id: 1,
      project: 'job',
      channel: 'direct',
      status: 'offered',
      instructions: 'Formal register.',
      vendorAccountId: bob.id,
      eligible: [],
    });
    expect(assignment.events).toMatchObject([
      { from: null, to: 'offered', by: 'alice@example.com' },
    ]);
  });

  it('reads an attached memory into the frozen analysis: an exact hit is exact, with no pre-translate', async () => {
    const a = await aliceWithProject();
    const path = projectPath(config.storageRoot, tenantOf(config, alice), 'job');
    const projectDb = openProjectDb(path);
    const target = listSegments(projectDb, 1).find((s) => segmentWords(s) > 0)!;
    const memory = join(dirname(path), 'offer-memory.ctm');
    const tm = createTm(memory, { name: 'm', generator: 'test' });
    const now = new Date().toISOString();
    const tuId = tm
      .prepare('INSERT INTO tu (uuid, created_at, updated_at) VALUES (?, ?, ?)')
      .run(randomUUID(), now, now).lastInsertRowid as number;
    for (const [lang, text, hash] of [
      ['en', 'source text', target.sourceHash],
      ['de', 'Zieltext', 'target-hash'],
    ] as const) {
      tm.prepare(
        `INSERT INTO tuv (tu_id, lang, tokens, plain, hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(tuId, lang, JSON.stringify([{ t: 'text', v: text }]), text, hash, now, now);
    }
    tm.close();
    addTmRef(projectDb, { actor: SETUP, path: memory, priority: 1 });
    projectDb.close();

    const res = await post(a, offerBody());
    expect(res.statusCode, res.body).toBe(201);
    const { assignment } = res.json() as {
      assignment: { analysis: { words: Record<string, number> } | null };
    };
    expect(assignment.analysis?.words['exact']).toBe(segmentWords(target));
  });

  it('freezes the project’s tier analysis with the offer, and the owner sees it', async () => {
    const a = await aliceWithProject();
    const projectDb = openProjectDb(
      projectPath(config.storageRoot, tenantOf(config, alice), 'job'),
    );
    const now = analyseTierWords(projectDb);
    projectDb.close();
    expect(Object.values(now).reduce((n, w) => n + (w ?? 0), 0)).toBeGreaterThan(0);

    const res = await post(a, offerBody());
    const { assignment } = res.json() as {
      assignment: { analysis: { at: string; words: Record<string, number> } | null };
    };
    expect(assignment.analysis?.words).toEqual(now);
    expect(assignment.analysis?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // The project moves on (every segment now reads as an exact match): the
    // frozen analysis does not.
    const edited = openProjectDb(
      projectPath(config.storageRoot, tenantOf(config, alice), 'job'),
    );
    edited.prepare("UPDATE segment SET origin = 'tm_exact'").run();
    expect(analyseTierWords(edited)).not.toEqual(now);
    edited.close();
    const again = await get(a, 1);
    expect(
      (again.json() as { assignment: { analysis: unknown } }).assignment.analysis,
    ).toEqual(assignment.analysis);
  });

  it('posts it to a pool of vendors on the roster', async () => {
    const a = await aliceWithProject();
    const res = await post(
      a,
      offerBody({ channel: 'pool', vendors: [bob.id, carol.id] }),
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({
      assignment: {
        channel: 'pool',
        status: 'pool_open',
        vendorAccountId: null,
        eligible: [bob.id, carol.id],
      },
    });
  });

  it('creates the roster file itself the first time an owner needs one, then refuses an account not on it', async () => {
    const d = await login('dave');
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: as(d),
      payload: { name: 'mine', srcLang: 'en', tgtLang: 'de' },
    });
    const res = await post(d, offerBody({ project: 'mine', vendors: [bob.id] }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: `account #${bob.id} is not on your roster` });
  });

  it('refuses a bad body, a project that is not the owner’s, and a direct offer to two', async () => {
    const a = await aliceWithProject();
    const bad = async (over: Record<string, unknown>, code: number) =>
      expect((await post(a, offerBody(over))).statusCode, JSON.stringify(over)).toBe(
        code,
      );
    await bad({ project: '../x' }, 400);
    await bad({ project: 'nope' }, 404);
    await bad({ channel: 'broadcast' }, 400);
    await bad({ vendors: 'bob' }, 400);
    await bad({ vendors: [bob.id, 'x'] }, 400);
    await bad({ vendors: [bob.id, carol.id] }, 400);
    await bad({ channel: 'pool', vendors: [] }, 400);
    await bad({ deadline: 'next week' }, 400);
    await bad({ deadline: 5 }, 400);
    await bad({ instructions: 'x'.repeat(2001) }, 400);
    await bad({ vendors: [999] }, 400);
  });

  it('needs a login', async () => {
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/assignments',
          payload: offerBody(),
        })
      ).statusCode,
    ).toBe(401);
  });
});

describe('a vendor answers an offer', () => {
  it('accepts it, and can then open the owner’s project in the editor', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');

    // before accepting, the project is not theirs to open
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/projects/job?tenant=${tenantOf(config, alice).id}`,
          headers: as(b),
        })
      ).statusCode,
    ).toBe(404);

    const res = await act(b, 1, 'accept');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ assignment: { id: 1, status: 'accepted' } });

    const editor = await app.inject({
      method: 'GET',
      url: `/api/projects/job?tenant=${tenantOf(config, alice).id}`,
      headers: as(b),
    });
    expect(editor.statusCode, editor.body).toBe(200);
    // and what they may do there is #45's: read and edit, never manage
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/projects/job?tenant=${tenantOf(config, alice).id}`,
          headers: as(b),
        })
      ).statusCode,
    ).toBe(403);

    const platform = openPlatformDb(config.dbPath);
    try {
      expect(
        listEvents(platform, {
          subjectType: 'project',
          subjectId: `t${tenantOf(config, alice).id}/job`,
        })
          .filter((e) => e.action === 'authorization.granted')
          .map((e) => [e.actor, JSON.parse(e.detail!)]),
      ).toEqual([
        [`account:${bob.id}`, { grantee: bob.id, scope: 'assigned_translator' }],
      ]);
    } finally {
      platform.close();
    }
  });

  it('declines it, and gets no access to the project', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');
    const res = await app.inject({
      method: 'POST',
      url: `/api/assignments/1/decline?tenant=${tenantOf(config, alice).id}`,
      headers: as(b),
      payload: { note: 'on leave' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ assignment: { status: 'declined' } });
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/projects/job?tenant=${tenantOf(config, alice).id}`,
          headers: as(b),
        })
      ).statusCode,
    ).toBe(404);
    // the owner's view says what was said, and by whom
    const view = (await get(a, 1)).json() as {
      assignment: { events: Array<{ to: string; by: string; note: string | null }> };
    };
    expect(view.assignment.events.at(-1)).toMatchObject({
      to: 'declined',
      by: 'bob@example.com',
      note: 'on leave',
    });
  });

  it('answers 409 to an answer that cannot be given again', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');
    expect((await act(b, 1, 'accept')).statusCode).toBe(200);
    expect((await act(b, 1, 'accept')).statusCode).toBe(409);
    expect((await act(b, 1, 'decline')).statusCode).toBe(409);
    expect((await act(b, 1, 'claim')).statusCode).toBe(404); // a claim is the pool's
  });

  it('is a 404, the same as nothing, for a vendor it was not offered to, a stranger and a bad address', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    const c = await login('carol');
    const d = await login('dave');
    const b = await login('bob');
    const nothing = await act(b, 99, 'accept');
    expect(nothing.statusCode).toBe(404);
    for (const [token, verb, owner] of [
      [c, 'accept', alice.id], // another vendor on the roster
      [d, 'accept', alice.id], // an account on nobody's roster
      [b, 'accept', dave.id], // an owner with no roster
      [b, 'accept', 'abc'],
      [b, 'accept', 9999],
      [b, 'accept', bob.id], // themselves
    ] as const) {
      const res = await act(token, 1, verb, owner);
      expect(res.statusCode, `${verb} owner=${owner}`).toBe(404);
      expect(res.body).toBe(nothing.body);
    }
    expect((await get(c, 1, tenantOf(config, alice).id)).statusCode).toBe(404);
    expect((await get(d, 1, tenantOf(config, alice).id)).statusCode).toBe(404);
    // nothing changed
    expect((await get(a, 1)).json()).toMatchObject({ assignment: { status: 'offered' } });
  });

  it('is not an owner’s move: the owner’s own id as ?owner is no vendor’s answer', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    expect((await act(a, 1, 'accept', tenantOf(config, alice).id)).statusCode).toBe(404);
  });
});

describe('a cascading pool post (issue #429)', () => {
  let clock: Date;
  const POSTED = '2026-03-01T08:00:00.000Z';
  const cascade = (over: Record<string, unknown> = {}) =>
    offerBody({
      channel: 'pool',
      vendors: undefined,
      cascade: { groups: [[bob.id], [carol.id]], waitHours: 4 },
      ...over,
    });

  beforeEach(async () => {
    await app.close();
    clock = new Date(POSTED);
    app = await buildApp({ config, logger: false, webhooks: { now: () => clock } });
  });

  it('shows the owner the groups, and hides the job from a later group until it opens', async () => {
    const a = await aliceWithProject();
    const res = await post(a, cascade());
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      assignment: {
        status: 'pool_open',
        eligible: [bob.id, carol.id],
        cascade: [
          { group: 1, opensAt: POSTED, vendors: [bob.id] },
          { group: 2, opensAt: '2026-03-01T12:00:00.000Z', vendors: [carol.id] },
        ],
      },
    });
    const tenant = tenantOf(config, alice).id;
    const c = await login('carol');
    const claimable = async () =>
      ((await feedOf(c)).json() as { claimable: Array<{ id: number }> }).claimable.map(
        (x) => x.id,
      );
    const offer = () =>
      app.inject({
        method: 'GET',
        url: `/api/assignments/1/offer?tenant=${tenant}`,
        headers: as(c),
      });

    // Before group 2 opens carol is a stranger to the job: the same 404 everywhere.
    clock = new Date('2026-03-01T11:59:00Z');
    expect(await claimable()).toEqual([]);
    expect((await get(c, 1, tenant)).statusCode).toBe(404);
    expect((await offer()).statusCode).toBe(404);
    expect((await act(c, 1, 'claim')).statusCode).toBe(404);
    const across = (
      await app.inject({ method: 'GET', url: '/api/vendor/feed', headers: as(c) })
    ).json() as { claimable: unknown[] };
    expect(across.claimable).toEqual([]);

    clock = new Date('2026-03-01T12:00:00Z');
    expect(await claimable()).toEqual([1]);
    expect((await get(c, 1, tenant)).statusCode).toBe(200);
    expect((await offer()).statusCode).toBe(200);
    expect((await act(c, 1, 'claim')).statusCode).toBe(200);
  });

  it('refuses a claim after the deadline with a 409', async () => {
    const a = await aliceWithProject();
    expect(
      (await post(a, cascade({ deadline: '2026-03-02T08:00:00Z' }))).statusCode,
    ).toBe(201);
    clock = new Date('2026-03-02T08:00:00Z');
    expect((await act(await login('bob'), 1, 'claim')).statusCode).toBe(409);
  });

  it('refuses a malformed or impossible cascade with a 400, and writes nothing', async () => {
    const a = await aliceWithProject();
    for (const payload of [
      cascade({ channel: 'direct' }),
      cascade({ vendors: [bob.id] }),
      cascade({ cascade: { groups: [bob.id, carol.id], waitHours: 4 } }),
      cascade({ cascade: { groups: [[bob.id]], waitHours: 4 } }),
      cascade({ cascade: { groups: [[bob.id], [carol.id]], waitHours: '4' } }),
      cascade({ cascade: { groups: [[bob.id], [dave.id]], waitHours: 4 } }),
      cascade({ deadline: '2026-03-01T10:00:00Z' }),
    ]) {
      expect((await post(a, payload)).statusCode).toBe(400);
    }
    const list = await app.inject({
      method: 'GET',
      url: '/api/assignments',
      headers: as(a),
    });
    expect(list.json()).toEqual({ assignments: [] });
  });

  it('is null on a plain post', async () => {
    const a = await aliceWithProject();
    const res = await post(
      a,
      offerBody({ channel: 'pool', vendors: [bob.id, carol.id] }),
    );
    expect(res.json()).toMatchObject({ assignment: { cascade: null } });
  });
});

describe('the pool', () => {
  it('lets exactly one of two vendors claim it, even asked at once', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id, carol.id] }));
    const b = await login('bob');
    const c = await login('carol');
    const [rb, rc] = await Promise.all([act(b, 1, 'claim'), act(c, 1, 'claim')]);
    expect([rb.statusCode, rc.statusCode].sort()).toEqual([200, 409]);

    const winner = rb.statusCode === 200 ? bob : carol;
    const view = (await get(a, 1)).json() as {
      assignment: {
        status: string;
        vendorAccountId: number;
        events: Array<{ to: string }>;
      };
    };
    expect(view.assignment).toMatchObject({
      status: 'claimed',
      vendorAccountId: winner.id,
    });
    expect(view.assignment.events.filter((e) => e.to === 'claimed')).toHaveLength(1);
  });

  it('keeps the loser from accepting or declining the winner’s claim', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id, carol.id] }));
    const b = await login('bob');
    const c = await login('carol');
    expect((await act(b, 1, 'claim')).statusCode).toBe(200);
    expect((await act(c, 1, 'accept')).statusCode).toBe(404);
    expect((await act(c, 1, 'decline')).statusCode).toBe(404);
    expect((await act(c, 1, 'claim')).statusCode).toBe(409);
    expect((await act(b, 1, 'accept')).statusCode).toBe(200);
  });

  it('refuses a claim from a vendor not in the pool, and gives them the pool job’s existence not at all', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id] }));
    const c = await login('carol');
    expect((await act(c, 1, 'claim')).statusCode).toBe(404);
    expect((await get(c, 1, tenantOf(config, alice).id)).statusCode).toBe(404);
    const b = await login('bob');
    expect((await get(b, 1, tenantOf(config, alice).id)).statusCode).toBe(200);
  });

  it('reposts a declined claim to the rest of the pool, and not to the one who declined', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id, carol.id] }));
    const b = await login('bob');
    const c = await login('carol');
    await act(b, 1, 'claim');
    expect((await act(b, 1, 'decline')).statusCode).toBe(200);

    const again = await get(c, 2, tenantOf(config, alice).id);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({
      assignment: { id: 2, status: 'pool_open', reopenedFrom: 1, project: 'job' },
    });
    expect((await get(b, 2, tenantOf(config, alice).id)).statusCode).toBe(404);
    expect((await act(c, 2, 'claim')).statusCode).toBe(200);
  });
});

describe('what each side sees', () => {
  it('shows a vendor the job and nothing about anyone else: no address, no history, no other vendor', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id, carol.id] }));
    const b = await login('bob');
    const res = await get(b, 1, tenantOf(config, alice).id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      assignment: {
        id: 1,
        project: 'job',
        channel: 'pool',
        status: 'pool_open',
        deadline: '2026-03-10T17:00:00.000Z',
        instructions: 'Formal register.',
        specialty: null,
        reopenedFrom: null,
        offeredAt: expect.any(String),
        // The fixture's deadline is long past on the real clock (issue #209).
        deadlineState: 'overdue',
        // Never sent back (issue #427).
        reworkRounds: 0,
        reworkNote: null,
      },
    });
    expect(res.body).not.toContain('alice@example.com');
    expect(res.body).not.toContain(alice.storageRoot);
  });

  it('shows the owner no one else’s assignments: their roster is theirs', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    const d = await login('dave');
    expect((await get(d, 1)).statusCode).toBe(404); // dave's own roster has none
    expect((await get(d, 'abc')).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/api/assignments/1' })).statusCode,
    ).toBe(401);
  });
});

/** Bob's rates on alice's roster, effective today so the offer's date finds them. */
function giveBobRates(): void {
  const roster = openVendorFile(
    join(config.storageRoot, alice.storageRoot, 'vendors.ctv'),
  );
  const today = new Date().toISOString().slice(0, 10);
  try {
    for (const [pair, tier, rateMicros] of [
      [{ src: 'en', tgt: 'de' }, 'no_match', 80_000],
      [{ src: 'en', tgt: 'de' }, 'exact', 8_000],
      [{ src: 'fr', tgt: 'en' }, 'no_match', 99_000],
    ] as const) {
      setVendorRate(roster, {
        vendorId: 1,
        pair,
        tier,
        rateMicros,
        currency: 'EUR',
        effectiveFrom: today,
        actor: SETUP,
      });
    }
  } finally {
    roster.close();
  }
}

interface FeedBody {
  needsResponse: Array<{ id: number }>;
  claimable: Array<{ id: number }>;
  active: Array<{ id: number }>;
  delivered: Array<{ id: number }>;
}

const feedOf = (token: string, tenant: number | string = tenantOf(config, alice).id) =>
  app.inject({
    method: 'GET',
    url: `/api/assignments?tenant=${tenant}`,
    headers: as(token),
  });

const offerOf = (
  token: string,
  id: number,
  tenant: number | string = tenantOf(config, alice).id,
) =>
  app.inject({
    method: 'GET',
    url: `/api/assignments/${id}/offer?tenant=${tenant}`,
    headers: as(token),
  });

describe('a vendor’s job feed', () => {
  it('groups what needs an answer, what can be claimed and what is under way', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody()); // #1 direct to bob
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id, carol.id] })); // #2

    const b = await login('bob');
    const first = (await feedOf(b)).json() as FeedBody;
    expect(first.needsResponse.map((x) => x.id)).toEqual([1]);
    expect(first.claimable.map((x) => x.id)).toEqual([2]);
    expect(first.active).toEqual([]);

    await act(b, 1, 'accept');
    const next = (await feedOf(b)).json() as FeedBody;
    expect(next.needsResponse).toEqual([]);
    expect(next.active.map((x) => x.id)).toEqual([1]);

    // carol is in the pool only: she sees the pool job and nothing of bob's
    const c = await login('carol');
    const hers = (await feedOf(c)).json() as FeedBody;
    expect(hers.claimable.map((x) => x.id)).toEqual([2]);
    expect(hers.needsResponse).toEqual([]);
    expect(hers.active).toEqual([]);
  });

  it('is a 404 for the owner’s own id, a stranger, a bad address, and a login-less caller', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    expect((await feedOf(a)).statusCode).toBe(404); // the owner's list is #51
    const d = await login('dave');
    expect((await feedOf(d)).statusCode).toBe(404); // not on alice's roster
    const b = await login('bob');
    expect((await feedOf(b, 'abc')).statusCode).toBe(404);
    expect((await feedOf(b, 99999)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/assignments?tenant=${tenantOf(config, alice).id}`,
        })
      ).statusCode,
    ).toBe(401);
  });
});

describe('a job’s deadline state (issue #209)', () => {
  type Stated = { id: number; deadlineState: string | null };
  let clock: Date;
  const states = async (token: string) => {
    const body = (await feedOf(token)).json() as Record<keyof FeedBody, Stated[]>;
    return Object.fromEntries(
      [...body.needsResponse, ...body.claimable, ...body.active].map((x) => [
        x.id,
        x.deadlineState,
      ]),
    );
  };

  beforeEach(async () => {
    // The dispatcher's clock is the one the state is read at, so one clock moves both.
    await app.close();
    clock = new Date('2026-03-10T00:00:00Z');
    app = await buildApp({ config, logger: false, webhooks: { now: () => clock } });
  });

  it('is null before the owner’s lead, due soon inside it, overdue from the deadline on', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody()); // #1, due 2026-03-10T17:00Z
    await post(a, offerBody({ deadline: '2026-03-20T17:00:00Z' })); // #2
    await post(a, offerBody({ deadline: null })); // #3
    const b = await login('bob');

    clock = new Date('2026-03-09T16:59:00Z'); // 24 h 1 min before #1: outside the default lead
    expect(await states(b)).toEqual({ 1: null, 2: null, 3: null });
    clock = new Date('2026-03-10T00:00:00Z');
    expect(await states(b)).toEqual({ 1: 'due_soon', 2: null, 3: null });
    clock = new Date('2026-03-10T17:00:00Z');
    expect(await states(b)).toEqual({ 1: 'overdue', 2: null, 3: null });

    // the job's own screen says the same, and so does the owner's view of it
    expect((await get(b, 1, tenantOf(config, alice).id)).json()).toMatchObject({
      assignment: { deadlineState: 'overdue' },
    });
    expect((await get(a, 1)).json()).toMatchObject({
      assignment: { deadlineState: 'overdue' },
    });
  });

  it('follows the owner’s lead: off is no due soon, never no overdue', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');
    const lead = (leadHours: number) =>
      app.inject({
        method: 'PUT',
        url: '/api/webhooks/reminders',
        headers: as(a),
        payload: { leadHours },
      });

    clock = new Date('2026-03-08T17:00:00Z'); // 48 h before
    expect(await states(b)).toEqual({ 1: null });
    expect((await lead(72)).statusCode).toBe(200);
    expect(await states(b)).toEqual({ 1: 'due_soon' });
    expect((await lead(0)).statusCode).toBe(200);
    clock = new Date('2026-03-10T16:00:00Z');
    expect(await states(b)).toEqual({ 1: null });
    clock = new Date('2026-03-10T18:00:00Z');
    expect(await states(b)).toEqual({ 1: 'overdue' });
  });

  it('is null once the job is delivered or declined, whatever the clock says', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody()); // #1
    await post(a, offerBody()); // #2
    const b = await login('bob');
    await act(b, 1, 'decline');
    clock = new Date('2026-03-11T00:00:00Z');
    expect((await get(b, 1, tenantOf(config, alice).id)).json()).toMatchObject({
      assignment: { status: 'declined', deadlineState: null },
    });
    expect((await get(b, 2, tenantOf(config, alice).id)).json()).toMatchObject({
      assignment: { status: 'offered', deadlineState: 'overdue' },
    });
  });
});

describe('opening an offer', () => {
  it('gives the frozen tier words, a capped source preview and the vendor’s own rates for the pair, and no total', async () => {
    giveBobRates();
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');
    const res = await offerOf(b, 1);
    expect(res.statusCode, res.body).toBe(200);
    const { assignment, offer } = res.json() as {
      assignment: { instructions: string; deadline: string };
      offer: {
        analysis: { words: Record<string, number>; totalWords: number; at: string };
        source: { segments: number; preview: string[] };
        rateCard: Array<{ src: string; tgt: string; tier: string; rateMicros: number }>;
      };
    };
    expect(assignment).toMatchObject({ instructions: 'Formal register.' });
    expect(offer.analysis.totalWords).toBe(
      Object.values(offer.analysis.words).reduce((n, w) => n + w, 0),
    );
    expect(offer.analysis.totalWords).toBeGreaterThan(0);
    expect(offer.source.segments).toBeGreaterThan(0);
    expect(offer.source.preview.length).toBeLessThanOrEqual(5);
    expect(offer.source.preview.every((t) => t.length <= 301)).toBe(true);
    // the pair's two rates only: the fr→en entry is not this job's
    expect(
      offer.rateCard.map((r) => `${r.src}-${r.tgt}:${r.tier}:${r.rateMicros}`),
    ).toEqual(['en-de:no_match:80000', 'en-de:exact:8000']);
    // decision 10: the sum is the vendor's to read, never ours to state
    expect(res.body).not.toMatch(/total(Micros|Pay|able|Amount)|\"price\"/i);
    // and nothing of anyone else's
    expect(res.body).not.toContain('alice@example.com');
    expect(res.body).not.toContain(alice.storageRoot);
  });

  it('serves a pool member, as the same card, and nobody who was not offered it', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id] }));
    expect((await offerOf(await login('bob'), 1)).statusCode).toBe(200);
    expect((await offerOf(await login('carol'), 1)).statusCode).toBe(404); // on the roster, not in the pool
    expect((await offerOf(await login('dave'), 1)).statusCode).toBe(404); // a stranger
    expect((await offerOf(a, 1)).statusCode).toBe(404); // the owner's id is no vendor's
    expect((await offerOf(await login('bob'), 77)).statusCode).toBe(404);
  });

  it('says there is no preview, not an error, when the project has since been deleted', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    rmSync(projectPath(config.storageRoot, tenantOf(config, alice), 'job'), {
      force: true,
    });
    const res = await offerOf(await login('bob'), 1);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { offer: { source: unknown } }).offer.source).toBeNull();
  });
});

const jobOf = (
  token: string,
  project = 'job',
  tenant: number | string = tenantOf(config, alice).id,
) =>
  app.inject({
    method: 'GET',
    url: `/api/vendor/job?tenant=${tenant}&project=${project}`,
    headers: as(token),
  });

describe('the job a vendor is working on a project', () => {
  it('names it once the offer is accepted, and not before', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');
    expect((await jobOf(b)).statusCode).toBe(404); // still only offered
    await act(b, 1, 'accept');
    expect((await jobOf(b)).json()).toEqual({ id: 1, status: 'accepted' });
    await act(b, 1, 'start');
    expect((await jobOf(b)).json()).toEqual({ id: 1, status: 'in_progress' });
  });

  it('is the same 404 for a stranger, the owner, another vendor, another project and a bad name', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');
    await act(b, 1, 'accept');
    expect((await jobOf(await login('dave'))).statusCode).toBe(404); // not on the roster
    expect((await jobOf(await login('carol'))).statusCode).toBe(404); // on it, not her job
    expect((await jobOf(a)).statusCode).toBe(404); // the owner is no vendor
    expect((await jobOf(b, 'other')).statusCode).toBe(404);
    expect((await jobOf(b, '..%2Fx')).statusCode).toBe(404);
    expect((await jobOf(b, 'job', 'abc')).statusCode).toBe(404);
  });
});

const capacityOf = (token: string) =>
  app.inject({ method: 'GET', url: '/api/vendor/capacity', headers: as(token) });

const setCapacityAs = (
  token: string,
  body: unknown,
  tenant: number | string = tenantOf(config, alice).id,
) =>
  app.inject({
    method: 'PUT',
    url: `/api/vendor/capacity?tenant=${tenant}`,
    headers: as(token),
    payload: body as object,
  });

/** alice's roster was written by hand above, so the index a vendor finds it through is too. */
function indexBobOnAlice(): void {
  const platform = openPlatformDb(config.dbPath);
  try {
    addRosterMembership(platform, {
      tenantId: tenantOf(config, alice).id,
      accountId: bob.id,
    });
  } finally {
    platform.close();
  }
}

describe('a vendor’s capacity (#54)', () => {
  it('reads null until set, then the current status and note, and replaces them', async () => {
    await aliceWithProject();
    indexBobOnAlice();
    const b = await login('bob');
    expect((await capacityOf(b)).json()).toEqual({
      rosters: [
        {
          tenantId: tenantOf(config, alice).id,
          status: null,
          note: null,
          setAt: null,
          timeOff: [],
        },
      ],
    });
    const set = await setCapacityAs(b, { status: 'busy', note: ' Back Monday ' });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({
      tenantId: tenantOf(config, alice).id,
      status: 'busy',
      note: 'Back Monday',
    });
    await setCapacityAs(b, { status: 'available' });
    const after = (await capacityOf(b)).json() as {
      rosters: Array<{ status: string; note: string | null }>;
    };
    expect(after.rosters).toMatchObject([{ status: 'available', note: null }]);
    // who set it is not shown, and nothing of the owner's account leaks
    expect(JSON.stringify(after)).not.toMatch(/setBy|alice@example\.com/);
  });

  it('refuses a bad status or note as a 400, and a stranger, the owner or a bad address as a 404', async () => {
    await aliceWithProject();
    const b = await login('bob');
    expect((await setCapacityAs(b, { status: 'asleep' })).statusCode).toBe(400);
    expect((await setCapacityAs(b, {})).statusCode).toBe(400);
    expect((await setCapacityAs(b, { status: 'busy', note: 5 })).statusCode).toBe(400);
    expect(
      (await setCapacityAs(b, { status: 'busy', note: 'x'.repeat(501) })).statusCode,
    ).toBe(400);
    expect(
      (await setCapacityAs(await login('dave'), { status: 'busy' })).statusCode,
    ).toBe(404);
    expect(
      (await setCapacityAs(await login('alice'), { status: 'busy' })).statusCode,
    ).toBe(404);
    expect((await setCapacityAs(b, { status: 'busy' }, 'abc')).statusCode).toBe(404);
    expect((await capacityOf(await login('dave'))).json()).toEqual({ rosters: [] });
  });
});

/** Takes assignment #1 the rest of the way to `delivered`, as bob, through the routes. */
/** The words of an assignment's frozen analysis, from the owner's view of it. */
function analysedWords(res: { json: () => unknown }): number {
  const { assignment } = res.json() as {
    assignment: { analysis: { words: Record<string, number> } | null };
  };
  return Object.values(assignment.analysis?.words ?? {}).reduce((n, w) => n + w, 0);
}

async function deliveredByBob(): Promise<void> {
  const b = await login('bob');
  for (const verb of ['accept', 'start', 'deliver']) {
    expect((await act(b, 1, verb)).statusCode, verb).toBe(200);
  }
}

const review = (token: string, id: number, payload: Record<string, unknown> = {}) =>
  app.inject({
    method: 'POST',
    url: `/api/assignments/${id}/review`,
    headers: as(token),
    payload,
  });

/** A blocking QA issue on the first segment of alice's project. */
function blockProject(): number {
  const project = openProjectDb(
    projectPath(config.storageRoot, tenantOf(config, alice), 'job'),
  );
  try {
    const segmentId = listSegments(project, 1)[0]!.id;
    addQaIssue(project, {
      segmentId,
      rule: 'tag.missing',
      severity: 'error',
      message: 'x',
    });
    return segmentId;
  } finally {
    project.close();
  }
}

const openedBy = (token: string) =>
  app.inject({
    method: 'GET',
    url: `/api/projects/job?tenant=${tenantOf(config, alice).id}`,
    headers: as(token),
  });

describe('the owner reviews a delivered job', () => {
  it('closes it, records the PM, and ends the translator’s access to the project', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    await deliveredByBob();
    const b = await login('bob');
    expect((await openedBy(b)).statusCode).toBe(200); // working access, until the review

    const res = await review(a, 1, { note: 'read it, fine' });
    expect(res.statusCode, res.body).toBe(200);
    const { assignment } = res.json() as {
      assignment: {
        status: string;
        events: Array<{ to: string; by: string; note: string | null }>;
      };
    };
    expect(assignment.status).toBe('reviewed');
    expect(assignment.events.at(-1)).toMatchObject({
      to: 'reviewed',
      by: 'alice@example.com',
      note: 'read it, fine',
    });
    expect((await openedBy(b)).statusCode).toBe(404); // the grant is revoked
  });

  it('is refused with the count while a blocking QA issue remains, and open to one who dismisses it', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    await deliveredByBob();
    const segmentId = blockProject();

    const refused = await review(a, 1);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ blocking: 1 });
    expect(refused.json<{ error: string }>().error).toMatch(/blocking QA issue/);
    const b = await login('bob');
    expect((await openedBy(b)).statusCode).toBe(200); // still working: nothing was closed

    const project = openProjectDb(
      projectPath(config.storageRoot, tenantOf(config, alice), 'job'),
    );
    dismissQaIssue(project, { segmentId, rule: 'tag.missing' }, { actor: SETUP });
    project.close();
    expect((await review(a, 1)).statusCode).toBe(200);
  });

  it('is refused while a deferred project’s QA is out of date, and open once QA has been run (issue #361)', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    await deliveredByBob();
    const project = openProjectDb(
      projectPath(config.storageRoot, tenantOf(config, alice), 'job'),
    );
    setQaDeferred(project, true, SETUP);
    noteQaDeferredEdit(project); // an edit QA has not seen
    project.close();

    const refused = await review(a, 1);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ qaStale: true });
    expect(refused.json<{ error: string }>().error).toMatch(/run QA/);

    const again = openProjectDb(
      projectPath(config.storageRoot, tenantOf(config, alice), 'job'),
    );
    sweepQa(again);
    again.close();
    expect((await review(a, 1)).statusCode).toBe(200);
  });

  it('is the machine’s 409 for a job not yet delivered, even with a blocking issue', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    blockProject();
    const res = await review(a, 1);
    expect(res.statusCode).toBe(409);
    expect(res.json()).not.toHaveProperty('blocking');
  });

  it('is the owner’s alone: a vendor, a stranger and a missing job get the same 404', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    await deliveredByBob();
    expect((await review(await login('bob'), 1)).statusCode).toBe(404);
    expect((await review(await login('dave'), 1)).statusCode).toBe(404);
    expect((await review(a, 99)).statusCode).toBe(404);
    expect((await review(a, 1, { note: 3 })).statusCode).toBe(400);
    expect(
      (await app.inject({ method: 'POST', url: '/api/assignments/1/review' })).statusCode,
    ).toBe(401);
  });

  it('says so, and leaves the job delivered, when the project has since been deleted', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    await deliveredByBob();
    rmSync(projectPath(config.storageRoot, tenantOf(config, alice), 'job'), {
      force: true,
    });
    const res = await review(a, 1);
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: string }>().error).toMatch(/is gone/);
  });
});

describe('a rework round (issue #427)', () => {
  const rework = (token: string, id: number, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: `/api/assignments/${id}/rework`,
      headers: as(token),
      payload,
    });

  it('sends the job back with its note, keeps the vendor’s access and the pay, and shows the vendor the round', async () => {
    giveBobRates();
    const a = await aliceWithProject();
    await post(a, offerBody());
    await deliveredByBob();
    const payable = (await get(a, 1)).json<{ assignment: { payable: unknown } }>()
      .assignment.payable;
    expect(payable).not.toBeNull();

    const res = await rework(a, 1, { note: 'Fix the terminology in section 2.' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      assignment: { status: 'in_progress', reworkRounds: 1 },
    });

    const b = await login('bob');
    expect((await openedBy(b)).statusCode).toBe(200); // still working on it
    expect((await get(b, 1, tenantOf(config, alice).id)).json()).toMatchObject({
      assignment: {
        status: 'in_progress',
        reworkRounds: 1,
        reworkNote: 'Fix the terminology in section 2.',
      },
    });
    const feed = (
      await app.inject({
        method: 'GET',
        url: `/api/assignments?tenant=${tenantOf(config, alice).id}`,
        headers: as(b),
      })
    ).json<{ active: Array<{ id: number; reworkRounds: number }> }>();
    expect(feed.active).toMatchObject([{ id: 1, reworkRounds: 1 }]);

    // Delivered again, without starting: the pay is the one locked the first time.
    expect((await act(b, 1, 'deliver')).statusCode).toBe(200);
    expect(
      (await get(a, 1)).json<{ assignment: { payable: unknown } }>().assignment.payable,
    ).toEqual(payable);
  });

  it('needs a note, and is the machine’s 409 for a job not delivered', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    expect((await rework(a, 1, { note: 'x' })).statusCode).toBe(409); // only offered
    await deliveredByBob();
    expect((await rework(a, 1, {})).statusCode).toBe(400);
    expect((await rework(a, 1, { note: '  ' })).statusCode).toBe(400);
    expect((await rework(a, 1, { note: 3 })).statusCode).toBe(400);
    expect((await get(a, 1)).json()).toMatchObject({
      assignment: { status: 'delivered', reworkRounds: 0, reworkNote: null },
    });
  });

  it('is the job’s own vendor’s to read: a pool member who did not claim it sees no round', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id, carol.id] }));
    const b = await login('bob');
    for (const verb of ['claim', 'accept', 'start', 'deliver']) {
      expect((await act(b, 1, verb)).statusCode, verb).toBe(200);
    }
    expect((await rework(a, 1, { note: 'Feedback on bob’s work.' })).statusCode).toBe(
      200,
    );

    const c = await login('carol');
    const tenant = tenantOf(config, alice).id;
    for (const res of [await get(c, 1, tenant), await offerOf(c, 1)]) {
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        assignment: { reworkRounds: 0, reworkNote: null },
      });
      expect(res.body).not.toContain('Feedback on bob');
    }
    expect((await get(b, 1, tenant)).json()).toMatchObject({
      assignment: { reworkRounds: 1, reworkNote: 'Feedback on bob’s work.' },
    });
  });

  it('is the owner’s alone: a vendor, a stranger and a missing job get the same 404', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    await deliveredByBob();
    const note = { note: 'again' };
    expect((await rework(await login('bob'), 1, note)).statusCode).toBe(404);
    expect((await rework(await login('dave'), 1, note)).statusCode).toBe(404);
    expect((await rework(a, 99, note)).statusCode).toBe(404);
  });
});

describe('the owner’s list of assignments', () => {
  it('is theirs, newest first, in the owner’s view; and a vendor’s own roster is empty', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id, carol.id] }));
    const res = await app.inject({
      method: 'GET',
      url: '/api/assignments',
      headers: as(a),
    });
    expect(res.statusCode).toBe(200);
    const { assignments } = res.json() as {
      assignments: Array<{ id: number; events: unknown[] }>;
    };
    expect(assignments.map((x) => x.id)).toEqual([2, 1]);
    expect(assignments[0]!.events).toHaveLength(1);

    const b = await login('bob');
    expect(
      (
        await app.inject({ method: 'GET', url: '/api/assignments', headers: as(b) })
      ).json(),
    ).toEqual({ assignments: [] });
  });
});

describe('the owner’s roster', () => {
  const vendorsOf = (token: string) =>
    app.inject({ method: 'GET', url: '/api/vendors', headers: as(token) });
  const today = () => new Date().toISOString().slice(0, 10);

  function addVendorAccount(name: string): number {
    const platform = openPlatformDb(config.dbPath);
    try {
      return createAccount(platform, {
        email: `${name}@example.com`,
        passwordHash: hashPassword(`${name}-pw`),
        actor: SETUP,
        role: 'vendor',
      }).id;
    } finally {
      platform.close();
    }
  }

  it('lists who they engage by account id and name, never an email', async () => {
    const a = await login('alice');
    const res = await vendorsOf(a);
    expect(res.statusCode).toBe(200);
    expect(
      res
        .json<{ vendors: Array<{ accountId: number }> }>()
        .vendors.map((v) => v.accountId),
    ).toEqual([bob.id, carol.id]);
    expect(res.body).not.toContain('@example.com');
    expect(await vendorsOf(await login('dave'))).toMatchObject({ statusCode: 200 });
    expect((await vendorsOf(await login('dave'))).json()).toEqual({ vendors: [] });
  });

  it('shows each vendor’s record as counts with their sample, and the revision score beside them', async () => {
    const a = await aliceWithProject();
    const b = await login('bob');
    // Three offers to bob: one delivered by its deadline, one past it, one declined.
    for (const deadline of ['2099-01-01T00:00:00Z', '2026-03-10T17:00:00Z', null]) {
      expect((await post(a, offerBody({ deadline }))).statusCode).toBe(201);
    }
    for (const id of [1, 2]) {
      for (const verb of ['accept', 'start', 'deliver']) {
        expect((await act(b, id, verb)).statusCode, `${id} ${verb}`).toBe(200);
      }
    }
    expect((await act(b, 3, 'decline')).statusCode).toBe(200);

    const { vendors } = (await vendorsOf(a)).json<{
      vendors: Array<{ accountId: number; record: Record<string, number> }>;
    }>();
    const jobWords = analysedWords(await get(a, 1));
    expect(jobWords).toBeGreaterThan(0);
    expect(vendors.find((v) => v.accountId === bob.id)!.record).toEqual({
      answered: 3,
      accepted: 2,
      timed: 2,
      onTime: 1,
      delivered: 2,
      // Delivered with no blocking finding, over the words frozen at offer (issue #197).
      qaJobs: 2,
      qaBlocking: 0,
      qaWords: jobWords * 2,
      // Its one decline gave no reason (issue #423).
      declineReasons: { no_capacity: 0, rate: 0, subject: 0, language_pair: 0, other: 0 },
      // Neither delivery was sent back (issue #427).
      reworked: 0,
      reworkRounds: 0,
      // Neither job was signed off, so no revision errors were counted (issue #449).
      revisionJobs: 0,
      revisionWords: 0,
      revisionErrors: emptyErrorCounts(),
      revisionPoints: 0,
      revisionScore: null,
      meetsPassMark: null,
    });
    // A vendor nobody has offered anything has the empty record, not a missing one.
    expect(vendors.find((v) => v.accountId === carol.id)!.record).toEqual({
      answered: 0,
      accepted: 0,
      timed: 0,
      onTime: 0,
      delivered: 0,
      qaJobs: 0,
      qaBlocking: 0,
      qaWords: 0,
      declineReasons: { no_capacity: 0, rate: 0, subject: 0, language_pair: 0, other: 0 },
      reworked: 0,
      reworkRounds: 0,
      revisionJobs: 0,
      revisionWords: 0,
      revisionErrors: emptyErrorCounts(),
      revisionPoints: 0,
      revisionScore: null,
      meetsPassMark: null,
    });
  });

  it('adds a vendor account, with languages and specialties, once', async () => {
    const a = await login('alice');
    const eve = addVendorAccount('eve');
    const add = (body: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/vendors', headers: as(a), payload: body });
    const res = await add({
      account: eve,
      displayName: 'Eve',
      languages: [{ src: 'en', tgt: 'de' }],
      specialties: ['Legal'],
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({
      vendor: {
        accountId: eve,
        displayName: 'Eve',
        languages: [{ src: 'en', tgt: 'de' }],
        specialties: ['legal'],
      },
    });
    expect((await add({ account: eve })).statusCode).toBe(400); // already on the roster
    // an account that is no vendor's, one that does not exist, and a bad body: all 400
    const notVendor = await add({ account: dave.id });
    const missing = await add({ account: 99999 });
    expect([notVendor.statusCode, missing.statusCode]).toEqual([400, 400]);
    expect(notVendor.json<{ error: string }>().error.replace(String(dave.id), 'N')).toBe(
      missing.json<{ error: string }>().error.replace('99999', 'N'),
    );
    expect((await add({ account: 'x' })).statusCode).toBe(400);
    expect((await add({ account: eve + 1, languages: [1] })).statusCode).toBe(400);
  });

  it('adds a rate as a row, lists the history, and refuses what #46 refuses', async () => {
    const a = await login('alice');
    const put = (accountId: number | string, body: Record<string, unknown>) =>
      app.inject({
        method: 'PUT',
        url: `/api/vendors/${accountId}/rates`,
        headers: as(a),
        payload: body,
      });
    const rate = {
      src: 'en',
      tgt: 'de',
      tier: 'no_match',
      rateMicros: 80_000,
      currency: 'eur',
      effectiveFrom: today(),
    };
    const ok = await put(bob.id, rate);
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json()).toEqual({ rate: { ...rate, currency: 'EUR' } });
    const history = await app.inject({
      method: 'GET',
      url: `/api/vendors/${bob.id}/rates`,
      headers: as(a),
    });
    expect(history.json()).toEqual({ rates: [{ ...rate, currency: 'EUR' }] });

    expect((await put(bob.id, { ...rate, effectiveFrom: '2020-01-01' })).statusCode).toBe(
      400,
    );
    expect((await put(bob.id, { ...rate, tier: 'bogus' })).statusCode).toBe(400);
    expect((await put(bob.id, { ...rate, rateMicros: -1 })).statusCode).toBe(400);
    expect((await put(bob.id, { src: 'en' })).statusCode).toBe(400);
    expect((await put(dave.id, rate)).statusCode).toBe(404); // not on the roster
    expect((await put('abc', rate)).statusCode).toBe(404);
  });

  it('is the owner’s own: a vendor writing rates reaches their own empty roster, not the owner’s', async () => {
    const b = await login('bob');
    const res = await app.inject({
      method: 'PUT',
      url: `/api/vendors/${bob.id}/rates`,
      headers: as(b),
      payload: {
        src: 'en',
        tgt: 'de',
        tier: 'no_match',
        rateMicros: 1,
        currency: 'EUR',
        effectiveFrom: new Date().toISOString().slice(0, 10),
      },
    });
    expect(res.statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/vendors' })).statusCode).toBe(
      401,
    );
  });
});

describe('a vendor’s competence records (issue #334)', () => {
  it('keeps, lists and withdraws a record, staff only, and logs no text', async () => {
    const a = await login('alice');
    const post = (url: string, body?: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url,
        headers: as(a),
        ...(body ? { payload: body } : {}),
      });
    const record = {
      role: 'reviser',
      src: 'en',
      tgt: 'de',
      specialty: 'Legal',
      qualification: 'Five years revising contracts',
      evidenceRef: 'Folder 3',
      validUntil: '2030-12-31',
    };
    const kept = await post(`/api/vendors/${bob.id}/competences`, record);
    expect(kept.statusCode, kept.body).toBe(201);
    const c = kept.json<{ competence: { id: number } }>().competence;
    expect(c).toMatchObject({
      ...record,
      specialty: 'legal',
      recordedBy: 'alice@example.com',
      withdrawn: null,
    });

    expect(
      (await post(`/api/vendors/${bob.id}/competences`, { ...record, role: 'x' }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await post(`/api/vendors/${bob.id}/competences`, {
          ...record,
          qualification: ' ',
        })
      ).statusCode,
    ).toBe(400);
    expect((await post(`/api/vendors/${dave.id}/competences`, record)).statusCode).toBe(
      404,
    );
    // Another vendor's record is not this vendor's to withdraw.
    expect(
      (await post(`/api/vendors/${carol.id}/competences/${c.id}/withdraw`)).statusCode,
    ).toBe(400);
    const w = await post(`/api/vendors/${bob.id}/competences/${c.id}/withdraw`);
    expect(w.statusCode, w.body).toBe(200);
    expect(
      w.json<{ competence: { withdrawn: { by: string } } }>().competence.withdrawn.by,
    ).toBe('alice@example.com');
    expect(
      (await post(`/api/vendors/${bob.id}/competences/${c.id}/withdraw`)).statusCode,
    ).toBe(400);

    const list = await app.inject({
      method: 'GET',
      url: `/api/vendors/${bob.id}/competences`,
      headers: as(a),
    });
    expect(list.json<{ competences: unknown[] }>().competences).toHaveLength(1);

    // The vendor reaches their own empty roster, never the tenant's records.
    const b = await login('bob');
    const own = await app.inject({
      method: 'GET',
      url: `/api/vendors/${bob.id}/competences`,
      headers: as(b),
    });
    expect(own.statusCode).toBe(404);

    const roster = openVendorFile(
      join(config.storageRoot, alice.storageRoot, 'vendors.ctv'),
    );
    try {
      const details = listEvents(roster, { subjectType: 'vendor' })
        .filter((e) => e.action.startsWith('vendor.competence_'))
        .map((e) => e.detail ?? '');
      expect(details).toHaveLength(2);
      for (const d of details) expect(d).not.toMatch(/revising|Folder|legal/);
    } finally {
      roster.close();
    }
  });
});

describe('a vendor starts and delivers, and the payable locks', () => {
  it('walks the job through the routes and shows the locked amount to both sides', async () => {
    giveBobRates();
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');
    const words = (() => {
      const project = openProjectDb(
        projectPath(config.storageRoot, tenantOf(config, alice), 'job'),
      );
      try {
        return analyseTierWords(project).no_match ?? 0;
      } finally {
        project.close();
      }
    })();
    expect(words).toBeGreaterThan(0);

    expect((await act(b, 1, 'accept')).json()).toMatchObject({
      assignment: { status: 'accepted' },
    });
    const early = (await offerOf(b, 1)).json() as { offer: { payable: unknown } };
    expect(early.offer.payable).toBeNull(); // nothing is final before delivery
    expect((await act(b, 1, 'start')).json()).toMatchObject({
      assignment: { status: 'in_progress' },
    });
    const res = await act(b, 1, 'deliver');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ assignment: { status: 'delivered' } });

    const expected = {
      currency: 'EUR',
      words,
      totalMicros: words * 80_000,
      complete: true,
      lines: [
        { tier: 'no_match', words, rateMicros: 80_000, amountMicros: words * 80_000 },
      ],
    };
    const vendorSees = (await offerOf(b, 1)).json() as { offer: { payable: unknown } };
    expect(vendorSees.offer.payable).toMatchObject(expected);
    const ownerSees = (await get(a, 1)).json() as { assignment: { payable: unknown } };
    expect(ownerSees.assignment.payable).toMatchObject(expected);
  });

  it('refuses a move out of order, and a vendor who is not the job’s, as a 409 and a 404', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody({ channel: 'pool', vendors: [bob.id, carol.id] }));
    const b = await login('bob');
    const c = await login('carol');
    await act(b, 1, 'claim');
    await act(b, 1, 'accept');
    expect((await act(b, 1, 'deliver')).statusCode).toBe(409); // not started
    expect((await act(c, 1, 'start')).statusCode).toBe(404); // not theirs
    expect((await act(await login('dave'), 1, 'start')).statusCode).toBe(404);
    expect((await act(b, 1, 'start', bob.id)).statusCode).toBe(404); // the owner id is not theirs
    expect((await act(b, 1, 'start')).statusCode).toBe(200);
    expect((await act(b, 1, 'start')).statusCode).toBe(409); // already started
  });

  it('delivers all the same, with no payable, when the project has since been deleted', async () => {
    giveBobRates();
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');
    await act(b, 1, 'accept');
    await act(b, 1, 'start');
    rmSync(projectPath(config.storageRoot, tenantOf(config, alice), 'job'), {
      force: true,
    });
    const res = await act(b, 1, 'deliver');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ assignment: { status: 'delivered' } });
    const seen = (await offerOf(b, 1)).json() as { offer: { payable: unknown } };
    expect(seen.offer.payable).toBeNull();
  });
});

describe('reconciling grants with the roster', () => {
  const reconcile = (token: string) =>
    app.inject({ method: 'POST', url: '/api/assignments/reconcile', headers: as(token) });

  /** Edits the grant table directly, as a failed step between the two files would have left it. */
  function withPlatform<T>(fn: (platform: ReturnType<typeof openPlatformDb>) => T): T {
    const platform = openPlatformDb(config.dbPath);
    try {
      return fn(platform);
    } finally {
      platform.close();
    }
  }
  const project = () => ({ tenantId: tenantOf(config, alice).id, name: 'job' });

  it('gives a vendor back the access a failed grant left out, once', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    const b = await login('bob');
    await act(b, 1, 'accept');
    withPlatform((p) =>
      revokeProjectAuthorization(p, {
        accountId: bob.id,
        project: project(),
        actor: SETUP,
      }),
    );
    expect((await openedBy(b)).statusCode).toBe(404);

    const res = await reconcile(a);
    expect(res.statusCode, res.body).toBe(200);
    // The roster was written without the index, so the first run backfills it too.
    expect(res.json()).toEqual({
      granted: [{ accountId: bob.id, project: 'job' }],
      revoked: [],
      skipped: [],
      memberships: [bob.id, carol.id],
    });
    expect((await openedBy(b)).statusCode).toBe(200);
    expect((await reconcile(a)).json()).toEqual({
      granted: [],
      revoked: [],
      skipped: [],
      memberships: [], // nothing left to backfill: a clean run writes nothing
    });
  });

  it('ends the access a failed revoke left on a reviewed job, which repeating the review cannot', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody());
    await deliveredByBob();
    expect((await review(a, 1)).statusCode).toBe(200);
    withPlatform((p) =>
      grantProjectAuthorization(p, {
        accountId: bob.id,
        project: project(),
        scope: 'assigned_translator',
        actor: SETUP,
      }),
    );
    const b = await login('bob');
    expect((await openedBy(b)).statusCode).toBe(200); // the failed revoke
    expect((await review(a, 1)).statusCode).toBe(409); // reviewed is terminal

    expect((await reconcile(a)).json()).toMatchObject({
      revoked: [{ accountId: bob.id, project: 'job' }],
    });
    expect((await openedBy(b)).statusCode).toBe(404);
  });

  it('is the owner’s own: a vendor reconciles their own empty roster, and a login is needed', async () => {
    const b = await login('bob');
    expect((await reconcile(b)).json()).toEqual({
      granted: [],
      revoked: [],
      skipped: [],
      memberships: [],
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/assignments/reconcile' }))
        .statusCode,
    ).toBe(401);
  });
});

describe('revision errors and their score (issue #449)', () => {
  type Scored = {
    revisionJobs: number;
    revisionWords: number;
    revisionErrors: Record<string, Record<string, number>>;
    revisionPoints: number;
    revisionScore: number | null;
    meetsPassMark: boolean | null;
  };
  const bobRecord = async (a: string) =>
    (await app.inject({ method: 'GET', url: '/api/vendors', headers: as(a) }))
      .json<{ vendors: Array<{ accountId: number; record: Scored }> }>()
      .vendors.find((v) => v.accountId === bob.id)!.record;
  const firstSegment = async (token: string, q = '') => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/projects/job/files/1/segments${q}`,
      headers: as(token),
    });
    return (
      res.json() as { segments: Array<{ id: number; locked: boolean }> }
    ).segments.find((x) => !x.locked)!.id;
  };
  const recordError = (token: string, segmentId: number, body: unknown, q = '') =>
    app.inject({
      method: 'POST',
      url: `/api/projects/job/segments/${segmentId}/errors${q}`,
      headers: as(token),
      payload: body as Record<string, unknown>,
    });
  const scoring = (token: string, body?: unknown) =>
    app.inject({
      method: body === undefined ? 'GET' : 'PUT',
      url: '/api/error-scoring',
      headers: as(token),
      ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
    });

  it('records errors on the delivered job, freezes them at sign-off and scores the vendor', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody())).statusCode).toBe(201);
    await deliveredByBob();
    const segmentId = await firstSegment(a);

    const one = await recordError(a, segmentId, {
      category: 'accuracy',
      severity: 'major',
      note: 'the date is wrong',
    });
    expect(one.statusCode, one.body).toBe(201);
    expect(one.json()).toMatchObject({
      revisionError: {
        segmentId,
        category: 'accuracy',
        severity: 'major',
        note: 'the date is wrong',
      },
    });
    expect(
      (await recordError(a, segmentId, { category: 'style', severity: 'minor' }))
        .statusCode,
    ).toBe(201);
    const withdrawn = await recordError(a, segmentId, {
      category: 'markup',
      severity: 'critical',
    });
    const withdrawnId = (withdrawn.json() as { revisionError: { id: number } })
      .revisionError.id;
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/projects/job/revision-errors/${withdrawnId}`,
      headers: as(a),
    });
    expect(del.statusCode, del.body).toBe(200);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/projects/job/revision-errors/${withdrawnId}`,
          headers: as(a),
        })
      ).statusCode,
    ).toBe(404);

    // The segment list carries them, for the editor.
    const listed = await app.inject({
      method: 'GET',
      url: '/api/projects/job/files/1/segments',
      headers: as(a),
    });
    expect(
      (
        listed.json() as { revisionErrors: Array<{ category: string }> }
      ).revisionErrors.map((e) => e.category),
    ).toEqual(['accuracy', 'style']);

    // Nothing is in the record until the PM signs the job off.
    expect(await bobRecord(a)).toMatchObject({ revisionJobs: 0, revisionScore: null });
    expect((await review(a, 1)).statusCode).toBe(200);
    const words = analysedWords(await get(a, 1));
    const record = await bobRecord(a);
    expect(record).toMatchObject({
      revisionJobs: 1,
      revisionWords: words,
      revisionPoints: 6,
      revisionScore: (6 * 1000) / words,
      meetsPassMark: null,
    });
    expect(record.revisionErrors.accuracy).toEqual({ minor: 0, major: 1, critical: 0 });

    // The admin's weights and pass mark read every vendor under one rule.
    const set = await scoring(a, {
      weights: { minor: 2, major: 10, critical: 20 },
      passMark: 1,
    });
    expect(set.statusCode, set.body).toBe(200);
    expect((await scoring(a)).json()).toEqual({
      scoring: { weights: { minor: 2, major: 10, critical: 20 }, passMark: 1 },
    });
    expect(await bobRecord(a)).toMatchObject({
      revisionPoints: 12,
      revisionScore: (12 * 1000) / words,
      meetsPassMark: (12 * 1000) / words <= 1,
    });
  });

  it('refuses a bad error, and refuses the translator on a grant', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody())).statusCode).toBe(201);
    const b = await login('bob');
    expect((await act(b, 1, 'accept')).statusCode).toBe(200);
    const segmentId = await firstSegment(a);
    expect(
      (await recordError(a, segmentId, { category: 'typo', severity: 'minor' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await recordError(a, segmentId, { category: 'style', severity: 'huge' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await recordError(a, 999_999, { category: 'style', severity: 'minor' }))
        .statusCode,
    ).toBe(404);
    const q = `?tenant=${tenantOf(config, alice).id}`;
    const translator = await recordError(
      b,
      segmentId,
      { category: 'style', severity: 'minor' },
      q,
    );
    expect(translator.statusCode, translator.body).toBe(403);
  });

  it('lets only an admin set the scoring, and checks what is sent', async () => {
    const a = await login('alice');
    expect((await scoring(a)).json()).toEqual({
      scoring: { weights: { minor: 1, major: 5, critical: 10 }, passMark: null },
    });
    expect(
      (
        await scoring(a, {
          weights: { minor: 5, major: 1, critical: 10 },
          passMark: null,
        })
      ).statusCode,
    ).toBe(400);
    expect((await scoring(a, { weights: { minor: 1 }, passMark: null })).statusCode).toBe(
      400,
    );
    expect(
      (await scoring(a, { weights: { minor: 1, major: 5, critical: 10 }, passMark: 'x' }))
        .statusCode,
    ).toBe(400);

    const platform = openPlatformDb(config.dbPath);
    createAccount(platform, {
      email: 'erin@example.com',
      passwordHash: hashPassword('erin-pw'),
      actor: SETUP,
      joinTenant: { tenantId: tenantOf(config, alice).id, role: 'pm' },
    });
    platform.close();
    const e = await login('erin');
    expect((await scoring(e)).statusCode).toBe(200);
    expect(
      (await scoring(e, { weights: { minor: 1, major: 5, critical: 10 }, passMark: 3 }))
        .statusCode,
    ).toBe(403);
    // A vendor reads the defaults an empty roster gives, and sets nothing.
    const b = await login('bob');
    expect((await scoring(b)).json()).toMatchObject({ scoring: { passMark: null } });
    expect(
      (await scoring(b, { weights: { minor: 1, major: 5, critical: 10 }, passMark: 3 }))
        .statusCode,
    ).toBe(403);
  });
});

describe('the rest of the vendor record (issue #197)', () => {
  type Listed = {
    vendors: Array<{
      accountId: number;
      record: Record<string, number>;
      recordByPair: {
        pairs: Array<{
          pair: { src: string; tgt: string };
          record: Record<string, number>;
        }>;
        unpaired: number;
      };
    }>;
  };
  const listed = (token: string) =>
    app.inject({ method: 'GET', url: '/api/vendors', headers: as(token) });
  const bobOf = async (a: string) =>
    (await listed(a)).json<Listed>().vendors.find((v) => v.accountId === bob.id)!;

  it('freezes the project’s pair on the offer and lists the record under it', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody())).statusCode).toBe(201);
    const b = await login('bob');
    expect((await act(b, 1, 'accept')).statusCode).toBe(200);
    const { recordByPair } = await bobOf(a);
    expect(recordByPair.unpaired).toBe(0);
    expect(recordByPair.pairs).toHaveLength(1);
    expect(recordByPair.pairs[0]).toMatchObject({
      pair: { src: 'en', tgt: 'de' },
      record: { answered: 1, accepted: 1 },
    });
  });

  it('counts the project’s blocking findings when the vendor delivers, not after review', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody())).statusCode).toBe(201);
    const segmentId = blockProject();
    await deliveredByBob();
    // The PM dismisses the finding to review: the record keeps what was handed over.
    const project = openProjectDb(
      projectPath(config.storageRoot, tenantOf(config, alice), 'job'),
    );
    try {
      dismissQaIssue(project, { segmentId, rule: 'tag.missing' }, { actor: SETUP });
    } finally {
      project.close();
    }
    expect((await review(a, 1)).statusCode).toBe(200);
    const words = analysedWords(await get(a, 1));
    expect((await bobOf(a)).record).toMatchObject({
      qaJobs: 1,
      qaBlocking: 1,
      qaWords: words,
    });
  });

  it('counts nothing for a delivery whose project’s QA is deferred and out of date', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody())).statusCode).toBe(201);
    const project = openProjectDb(
      projectPath(config.storageRoot, tenantOf(config, alice), 'job'),
    );
    try {
      setQaDeferred(project, true, SETUP);
      noteQaDeferredEdit(project);
    } finally {
      project.close();
    }
    await deliveredByBob();
    expect((await bobOf(a)).record).toMatchObject({ delivered: 1, qaJobs: 0 });
  });

  it('gives each candidate their record in the project’s pair in the eligibility read', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody())).statusCode).toBe(201);
    expect((await act(await login('bob'), 1, 'decline')).statusCode).toBe(200);
    const res = await app.inject({
      method: 'GET',
      url: '/api/vendors/eligibility?project=job',
      headers: as(a),
    });
    type Fit = { accountId: number; pairRecord: Record<string, number> };
    const body = res.json<{ eligible: Fit[]; excluded: Fit[] }>();
    const everyone = [...body.eligible, ...body.excluded];
    expect(everyone.find((f) => f.accountId === bob.id)!.pairRecord).toMatchObject({
      answered: 1,
      accepted: 0,
    });
    expect(everyone.find((f) => f.accountId === carol.id)!.pairRecord).toMatchObject({
      answered: 0,
    });
  });
});

describe('a specialty at offer and a reason with a decline (issue #423)', () => {
  const decline = (token: string, id: number, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: `/api/assignments/${id}/decline?tenant=${tenantOf(config, alice).id}`,
      headers: as(token),
      payload,
    });
  type Listed = {
    vendors: Array<{
      accountId: number;
      record: { declineReasons: Record<string, number> } & Record<string, unknown>;
      recordBySpecialty: {
        specialties: Array<{ specialty: string; record: Record<string, unknown> }>;
        unspecified: number;
      };
    }>;
  };
  const bobOf = async (a: string) =>
    (await app.inject({ method: 'GET', url: '/api/vendors', headers: as(a) }))
      .json<Listed>()
      .vendors.find((v) => v.accountId === bob.id)!;

  it('freezes the specialty the owner names and shows it to the vendor', async () => {
    const a = await aliceWithProject();
    const res = await post(a, offerBody({ specialty: '  Legal  ' }));
    expect(res.statusCode).toBe(201);
    expect(res.json().assignment.specialty).toBe('legal');
    const b = await login('bob');
    expect(
      (await get(b, 1, tenantOf(config, alice).id)).json().assignment.specialty,
    ).toBe('legal');
  });

  it('refuses a specialty that is not text, or too long, and offers nothing', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody({ specialty: 3 }))).statusCode).toBe(400);
    const long = await post(a, offerBody({ specialty: 'x'.repeat(101) }));
    expect(long.statusCode).toBe(400);
    expect(long.json().error).toMatch(/at most 100/);
    expect((await get(a, 1)).statusCode).toBe(404);
  });

  it('records a decline’s reason for the owner, never for the vendor, and counts it', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody({ specialty: 'legal' }))).statusCode).toBe(201);
    const b = await login('bob');
    const res = await decline(b, 1, { reason: 'no_capacity', note: 'away that week' });
    expect(res.statusCode).toBe(200);
    expect(res.json().assignment).not.toHaveProperty('declineReason');
    const owned = (await get(a, 1)).json().assignment;
    expect(owned.declineReason).toBe('no_capacity');
    expect(owned.events.at(-1)).toMatchObject({ to: 'declined', note: 'away that week' });
    const listed = await bobOf(a);
    expect(listed.record.declineReasons.no_capacity).toBe(1);
    expect(listed.recordBySpecialty.specialties).toEqual([
      {
        specialty: 'legal',
        record: expect.objectContaining({ answered: 1, accepted: 0 }),
      },
    ]);
    expect(listed.recordBySpecialty.unspecified).toBe(0);
  });

  it('accepts a decline with no reason, and refuses an unknown one or one on another move', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody())).statusCode).toBe(201);
    expect((await post(a, offerBody())).statusCode).toBe(201);
    const b = await login('bob');
    const unknown = await decline(b, 1, { reason: 'busy' });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error).toMatch(/no_capacity, rate, subject/);
    const onAccept = await app.inject({
      method: 'POST',
      url: `/api/assignments/2/accept?tenant=${tenantOf(config, alice).id}`,
      headers: as(b),
      payload: { reason: 'rate' },
    });
    expect(onAccept.statusCode).toBe(400);
    expect((await get(a, 2)).json().assignment.status).toBe('offered');
    expect((await decline(b, 1, {})).statusCode).toBe(200);
    expect((await get(a, 1)).json().assignment.declineReason).toBeNull();
  });

  it('gives each candidate their record in the specialty the owner types', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody({ specialty: 'legal' }))).statusCode).toBe(201);
    expect((await act(await login('bob'), 1, 'accept')).statusCode).toBe(200);
    type Fit = { accountId: number; specialtyRecord: Record<string, number> | null };
    const read = async (q: string) => {
      const body = (
        await app.inject({
          method: 'GET',
          url: `/api/vendors/eligibility?project=job${q}`,
          headers: as(a),
        })
      ).json<{ eligible: Fit[]; excluded: Fit[] }>();
      return [...body.eligible, ...body.excluded].find((f) => f.accountId === bob.id)!;
    };
    expect((await read('&specialty=Legal')).specialtyRecord).toMatchObject({
      answered: 1,
      accepted: 1,
    });
    expect((await read('')).specialtyRecord).toBeNull();
  });
});

describe('who fits a project (#128)', () => {
  const fitsOf = (token: string, query = 'project=job') =>
    app.inject({
      method: 'GET',
      url: `/api/vendors/eligibility?${query}`,
      headers: as(token),
    });
  type Fits = {
    pair: { src: string; tgt: string };
    eligible: Array<{ accountId: number }>;
    excluded: Array<{ accountId: number; reasons: string[] }>;
  };

  function addVendorAccount(name: string): number {
    const platform = openPlatformDb(config.dbPath);
    try {
      return createAccount(platform, {
        email: `${name}@example.com`,
        passwordHash: hashPassword(`${name}-pw`),
        actor: SETUP,
        role: 'vendor',
      }).id;
    } finally {
      platform.close();
    }
  }

  async function rosterWithFits(a: string): Promise<Record<string, number>> {
    const ids = {
      eve: addVendorAccount('eve'),
      frank: addVendorAccount('frank'),
      gina: addVendorAccount('gina'),
    };
    const add = (account: number, languages: object[]) =>
      app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: as(a),
        payload: { account, languages, specialties: ['Legal'] },
      });
    expect((await add(ids.eve, [{ src: 'en', tgt: 'de' }])).statusCode).toBe(201);
    expect((await add(ids.frank, [{ src: 'en', tgt: 'fr' }])).statusCode).toBe(201);
    expect((await add(ids.gina, [{ src: 'en', tgt: 'de' }])).statusCode).toBe(201);
    const roster = openVendorFile(
      join(config.storageRoot, alice.storageRoot, 'vendors.ctv'),
    );
    try {
      const gina = getVendorByAccount(roster, ids.gina)!;
      setCapacity(roster, { vendorId: gina.id, status: 'busy' });
    } finally {
      roster.close();
    }
    return ids;
  }

  it('says who fits the project’s pair and who does not, and why, never an email', async () => {
    const a = await aliceWithProject();
    const ids = await rosterWithFits(a);
    const res = await fitsOf(a);
    expect(res.statusCode, res.body).toBe(200);
    const fits = res.json<Fits>();
    expect(fits.pair).toEqual({ src: 'en', tgt: 'de' });
    expect(fits.eligible.map((v) => v.accountId)).toEqual([ids.eve]);
    const why = Object.fromEntries(fits.excluded.map((v) => [v.accountId, v.reasons]));
    expect(why).toEqual({
      // bob and carol were put on the roster with no language at all
      [bob.id]: ['language_pair'],
      [carol.id]: ['language_pair'],
      [ids.frank!]: ['language_pair'],
      [ids.gina!]: ['busy'],
    });
    expect(res.body).not.toContain('@example.com');
  });

  it('adds a specialty test only when asked', async () => {
    const a = await aliceWithProject();
    const ids = await rosterWithFits(a);
    const legal = (await fitsOf(a, 'project=job&specialty=LEGAL')).json<Fits>();
    expect(legal.eligible.map((v) => v.accountId)).toEqual([ids.eve]);
    const medical = (await fitsOf(a, 'project=job&specialty=medical')).json<Fits>();
    expect(medical.eligible).toEqual([]);
    expect(medical.excluded.find((v) => v.accountId === ids.eve)!.reasons).toEqual([
      'specialty',
    ]);
  });

  it('is advice: an offer to someone it excluded still goes through', async () => {
    const a = await aliceWithProject();
    const ids = await rosterWithFits(a);
    const res = await post(a, offerBody({ vendors: [ids.frank] }));
    expect(res.statusCode, res.body).toBe(201);
    const after = (await fitsOf(a)).json<Fits>();
    expect(after.excluded.some((v) => v.accountId === ids.frank)).toBe(true);
  });

  describe('with the project’s portal client and its pool (issue #156)', () => {
    const put = (token: string, url: string, payload: unknown) =>
      app.inject({ method: 'PUT', url, headers: as(token), payload: payload as object });
    const setClient = (token: string, clientId: unknown) =>
      put(token, '/api/projects/job/portal-client', { clientId });
    const setPool = (token: string, clientId: number | string, vendors: unknown) =>
      put(token, `/api/client-pools/${clientId}`, { vendors });

    it('refuses an offer outside the pool unless the owner overrides it, and logs the override (issue #403)', async () => {
      const a = await aliceWithProject();
      const ids = await rosterWithFits(a);
      await setClient(a, 7);
      await setPool(a, 7, [ids.eve]);

      const refused = await post(a, offerBody({ vendors: [ids.frank] }));
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ outsideClientPool: [ids.frank] });
      const pool = await post(
        a,
        offerBody({ channel: 'pool', vendors: [ids.eve, ids.frank] }),
      );
      expect(pool.statusCode).toBe(409);
      expect(pool.json()).toMatchObject({ outsideClientPool: [ids.frank] });
      // Only `true` overrides: a string is not a choice.
      const stringy = await post(
        a,
        offerBody({ vendors: [ids.frank], overrideClientPool: 'yes' }),
      );
      expect(stringy.statusCode).toBe(400);

      expect((await post(a, offerBody({ vendors: [ids.eve] }))).statusCode).toBe(201);
      const overridden = await post(
        a,
        offerBody({ vendors: [ids.frank], overrideClientPool: true }),
      );
      expect(overridden.statusCode, overridden.body).toBe(201);
    });

    it('adds not_in_client_pool for vendors the client has not approved, and nothing without a pool', async () => {
      const a = await aliceWithProject();
      const ids = await rosterWithFits(a);
      expect((await setClient(a, 7)).json()).toEqual({ clientId: 7 });
      // A client with no pool restricts nobody.
      expect((await fitsOf(a)).json<Fits>().eligible.map((v) => v.accountId)).toEqual([
        ids.eve,
      ]);

      const pool = await setPool(a, 7, [ids.eve]);
      expect(pool.statusCode, pool.body).toBe(200);
      expect(pool.json()).toEqual({ clientId: 7, vendors: [ids.eve], changed: true });
      const fits = (await fitsOf(a)).json<Fits>();
      expect(fits.eligible.map((v) => v.accountId)).toEqual([ids.eve]);
      const why = Object.fromEntries(fits.excluded.map((v) => [v.accountId, v.reasons]));
      expect(why).toEqual({
        [bob.id]: ['language_pair', 'not_in_client_pool'],
        [carol.id]: ['language_pair', 'not_in_client_pool'],
        [ids.frank!]: ['language_pair', 'not_in_client_pool'],
        [ids.gina!]: ['busy', 'not_in_client_pool'],
      });

      // Another client, no client, or an emptied pool: no restriction on the pool's account.
      await setClient(a, 8);
      expect(
        (await fitsOf(a)).json<Fits>().excluded.flatMap((v) => v.reasons),
      ).not.toContain('not_in_client_pool');
      await setClient(a, 7);
      expect((await setPool(a, 7, [])).json()).toMatchObject({
        vendors: [],
        changed: true,
      });
      expect(
        (await fitsOf(a)).json<Fits>().excluded.flatMap((v) => v.reasons),
      ).not.toContain('not_in_client_pool');
      await setClient(a, null);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/projects/job/portal-client',
            headers: as(a),
          })
        ).json(),
      ).toEqual({ clientId: null });
    });

    it('lists the pools by account id, and an unchanged set says so', async () => {
      const a = await aliceWithProject();
      const ids = await rosterWithFits(a);
      await setPool(a, 7, [ids.eve, ids.frank]);
      expect(
        (
          await app.inject({ method: 'GET', url: '/api/client-pools', headers: as(a) })
        ).json(),
      ).toEqual({ pools: [{ clientId: 7, vendors: [ids.eve, ids.frank] }] });
      expect((await setPool(a, 7, [ids.frank, ids.eve])).json()).toMatchObject({
        changed: false,
      });
    });

    it('refuses bad input as a 400, an account off the roster included, and a stranger sees nothing', async () => {
      const a = await aliceWithProject();
      await rosterWithFits(a);
      expect((await setClient(a, 0)).statusCode).toBe(400);
      expect((await setClient(a, 'x')).statusCode).toBe(400);
      expect((await setPool(a, 'abc', [])).statusCode).toBe(400);
      expect((await setPool(a, 7, 'eve')).statusCode).toBe(400);
      expect((await setPool(a, 7, [dave.id])).statusCode).toBe(400);
      expect(
        (
          await app.inject({ method: 'GET', url: '/api/client-pools', headers: as(a) })
        ).json(),
      ).toEqual({ pools: [] });
      // Bob has no project "job" and no roster: a 404 and an empty list, never alice's.
      const b = await login('bob');
      expect((await setClient(b, 7)).statusCode).toBe(404);
      expect(
        (
          await app.inject({ method: 'GET', url: '/api/client-pools', headers: as(b) })
        ).json(),
      ).toEqual({ pools: [] });
    });
  });

  it('is the caller’s own: no project is a 400 or a 404, and a roster-less owner sees nothing', async () => {
    const a = await aliceWithProject();
    expect((await fitsOf(a, '')).statusCode).toBe(400);
    expect((await fitsOf(a, 'project=nope')).statusCode).toBe(404);
    // Bob has no project called "job": the route reads his own files, never alice's.
    expect((await fitsOf(await login('bob'))).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/api/vendors/eligibility?project=job' }))
        .statusCode,
    ).toBe(401);
  });
});

describe('a vendor’s feed across owners (#52a)', () => {
  const myFeed = (token: string) =>
    app.inject({ method: 'GET', url: '/api/vendor/feed', headers: as(token) });
  interface Item {
    id: number;
    tenantId: number;
    project: string;
    offeredAt: string;
  }
  interface Feed {
    needsResponse: Item[];
    claimable: Item[];
    active: Item[];
    delivered: Item[];
  }

  function newOwner(name: string): Account {
    const platform = openPlatformDb(config.dbPath);
    try {
      return createAccount(platform, {
        email: `${name}@example.com`,
        passwordHash: hashPassword(`${name}-pw`),
        actor: SETUP,
      });
    } finally {
      platform.close();
    }
  }

  /** erin: a second owner, with a project, who adds bob through the route and offers it to him. */
  async function erinOffersBob(): Promise<{ erin: Account; token: string }> {
    const erin = newOwner('erin');
    const token = await login('erin');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/projects',
          headers: as(token),
          payload: { name: 'erins', srcLang: 'en', tgtLang: 'de' },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/vendors',
          headers: as(token),
          payload: { account: bob.id },
        })
      ).statusCode,
    ).toBe(201);
    const res = await post(token, {
      project: 'erins',
      channel: 'direct',
      vendors: [bob.id],
    });
    expect(res.statusCode, res.body).toBe(201);
    return { erin, token };
  }

  it('says what the account is, so the app can tell a vendor from an owner', async () => {
    const asVendor = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: as(await login('bob')),
    });
    expect(asVendor.json()).toMatchObject({ id: bob.id, role: 'vendor' });
    const asOwner = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: as(await login('alice')),
    });
    expect(asOwner.json()).toMatchObject({ role: 'owner' });
  });

  it('indexes a vendor when an owner adds them, and finds the owners to read from', async () => {
    const { erin } = await erinOffersBob();
    const platform = openPlatformDb(config.dbPath);
    try {
      expect(listRosterTenants(platform, bob.id)).toEqual([tenantOf(config, erin).id]);
    } finally {
      platform.close();
    }
  });

  it('merges every owner’s feed, each assignment carrying its owner, newest first', async () => {
    const a = await aliceWithProject();
    await post(a, offerBody()); // alice → bob, written before the index could know about it
    const { erin, token: erinToken } = await erinOffersBob();
    const b = await login('bob');

    // alice's roster was written without the index: bob sees only erin's job until she reconciles
    const before = (await myFeed(b)).json() as Feed;
    expect(before.needsResponse.map((x) => x.tenantId)).toEqual([
      tenantOf(config, erin).id,
    ]);
    expect(before.needsResponse[0]).toMatchObject({ project: 'erins' });

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/assignments/reconcile',
          headers: as(a),
        })
      ).statusCode,
    ).toBe(200);
    const after = (await myFeed(b)).json() as Feed;
    expect(after.needsResponse.map((x) => x.tenantId).sort()).toEqual(
      [tenantOf(config, alice).id, tenantOf(config, erin).id].sort(),
    );
    const times = after.needsResponse.map((x) => x.offeredAt);
    expect(times).toEqual([...times].sort().reverse()); // newest first
    expect(Object.keys(after).sort()).toEqual([
      'active',
      'claimable',
      'delivered',
      'needsResponse',
      'revising', // the projects a reviser grant opens (issue #447)
    ]);

    // answering one of them moves it between groups, whichever owner it is
    const mine = after.needsResponse.find(
      (x) => x.tenantId === tenantOf(config, erin).id,
    )!;
    expect((await act(b, mine.id, 'accept', tenantOf(config, erin).id)).statusCode).toBe(
      200,
    );
    const moved = (await myFeed(b)).json() as Feed;
    expect(moved.active.map((x) => x.tenantId)).toEqual([tenantOf(config, erin).id]);
    expect(moved.needsResponse.map((x) => x.tenantId)).toEqual([
      tenantOf(config, alice).id,
    ]);
    void erinToken;
  });

  it('is an empty feed, not an error, for an account on no roster, and skips an index row nothing backs', async () => {
    expect((await myFeed(await login('carol'))).json()).toEqual({
      needsResponse: [],
      claimable: [],
      active: [],
      delivered: [],
      revising: [],
    });
    // an index row for an owner with no roster file, and one whose roster does not list the account
    const dave2 = newOwner('dave2');
    const platform = openPlatformDb(config.dbPath);
    try {
      addRosterMembership(platform, {
        tenantId: tenantOf(config, dave2).id,
        accountId: carol.id,
      });
      addRosterMembership(platform, {
        tenantId: tenantOf(config, alice).id,
        accountId: dave.id,
      });
    } finally {
      platform.close();
    }
    expect((await myFeed(await login('carol'))).statusCode).toBe(200);
    expect((await myFeed(await login('dave'))).json()).toMatchObject({
      needsResponse: [],
    });
    expect(
      (await app.inject({ method: 'GET', url: '/api/vendor/feed' })).statusCode,
    ).toBe(401);
  });
});

describe('payments against locked payables (#112)', () => {
  const today = () => new Date().toISOString().slice(0, 10);

  /** Alice offers, bob walks the job to `delivered`: a payable locks at 80,000 micros a word. */
  async function lockedPayable(): Promise<{ owner: string; vendor: string }> {
    giveBobRates();
    const owner = await aliceWithProject();
    await post(owner, offerBody());
    await deliveredByBob();
    const platform = openPlatformDb(config.dbPath);
    try {
      addRosterMembership(platform, {
        tenantId: tenantOf(config, alice).id,
        accountId: bob.id,
      });
    } finally {
      platform.close();
    }
    return { owner, vendor: await login('bob') };
  }

  const payables = (token: string, query = '') =>
    app.inject({ method: 'GET', url: `/api/payables${query}`, headers: as(token) });
  const payAssignment = (
    token: string,
    id: number | string,
    payload: Record<string, unknown> = { paidOn: today() },
  ) =>
    app.inject({
      method: 'POST',
      url: `/api/assignments/${id}/payment`,
      headers: as(token),
      payload,
    });
  const reopen = (
    token: string,
    id: number | string,
    payload: Record<string, unknown> = {},
  ) =>
    app.inject({
      method: 'POST',
      url: `/api/assignments/${id}/payment/reopen`,
      headers: as(token),
      payload,
    });

  interface PayableView {
    assignment: number;
    project: string;
    vendorAccountId: number;
    currency: string | null;
    totalMicros: number;
    complete: boolean;
    status: string;
    paidOn: string | null;
    daysToPay: number | null;
  }

  it('lists the locked payable with a total per currency, unpaid until it is paid', async () => {
    const { owner } = await lockedPayable();
    const res = await payables(owner);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { payables: PayableView[]; totals: unknown[] };
    expect(body.payables).toHaveLength(1);
    const [row] = body.payables;
    expect(row).toMatchObject({
      assignment: 1,
      project: 'job',
      vendorAccountId: bob.id,
      currency: 'EUR',
      complete: true,
      status: 'unpaid',
      paidOn: null,
      daysToPay: null,
    });
    expect(row!.totalMicros).toBeGreaterThan(0);
    expect(body.totals).toEqual([
      {
        currency: 'EUR',
        count: 1,
        unpaidMicros: row!.totalMicros,
        paidMicros: 0,
        totalMicros: row!.totalMicros,
        incomplete: 0,
      },
    ]);
  });

  it('records a payment, shows it on the list and the assignment, and refuses a second', async () => {
    const { owner } = await lockedPayable();
    const paid = await payAssignment(owner, 1, {
      paidOn: today(),
      note: 'bank transfer',
    });
    expect(paid.statusCode, paid.body).toBe(200);
    expect(paid.json()).toMatchObject({
      payment: {
        assignmentId: 1,
        status: 'paid',
        paidOn: today(),
        daysToPay: 0,
        events: [{ kind: 'paid', paidOn: today(), note: 'bank transfer' }],
      },
    });
    const [row] = ((await payables(owner)).json() as { payables: PayableView[] })
      .payables;
    expect(row).toMatchObject({ status: 'paid', paidOn: today(), daysToPay: 0 });
    const totals = (
      (await payables(owner)).json() as {
        totals: Array<{ unpaidMicros: number; paidMicros: number }>;
      }
    ).totals[0]!;
    expect(totals.unpaidMicros).toBe(0);
    expect(totals.paidMicros).toBe(row!.totalMicros);
    expect(
      ((await get(owner, 1)).json() as { assignment: { payment: unknown } }).assignment
        .payment,
    ).toMatchObject({
      status: 'paid',
    });

    const again = await payAssignment(owner, 1);
    expect(again.statusCode).toBe(409);
  });

  it('reopens a payment to correct it, and only a paid one', async () => {
    const { owner } = await lockedPayable();
    expect((await reopen(owner, 1)).statusCode).toBe(409); // not paid yet
    await payAssignment(owner, 1);
    const res = await reopen(owner, 1, { note: 'wrong day' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      payment: {
        status: 'unpaid',
        paidOn: null,
        events: [{ kind: 'paid' }, { kind: 'reopened', note: 'wrong day' }],
      },
    });
    expect((await payAssignment(owner, 1)).statusCode).toBe(200);
  });

  it('refuses a bad date, a future date, a bad note and a job with nothing locked', async () => {
    const { owner } = await lockedPayable();
    expect((await payAssignment(owner, 1, {})).statusCode).toBe(400);
    expect((await payAssignment(owner, 1, { paidOn: '2026-3-4' })).statusCode).toBe(400);
    expect((await payAssignment(owner, 1, { paidOn: '2999-01-01' })).statusCode).toBe(
      400,
    );
    expect((await payAssignment(owner, 1, { paidOn: today(), note: 5 })).statusCode).toBe(
      400,
    );
    expect((await reopen(owner, 1, { note: 5 })).statusCode).toBe(400);
    expect((await payAssignment(owner, 99)).statusCode).toBe(404);
    expect((await payAssignment(owner, 'abc')).statusCode).toBe(404);
    // Nothing above recorded a thing.
    expect(
      ((await payables(owner)).json() as { payables: PayableView[] }).payables[0]!.status,
    ).toBe('unpaid');
  });

  it('is the owner’s alone: a vendor and a stranger reach nothing, and are told nothing', async () => {
    const { vendor } = await lockedPayable();
    const dave2 = await login('dave');
    for (const token of [vendor, dave2]) {
      expect((await payAssignment(token, 1)).statusCode).toBe(404);
      expect((await reopen(token, 1)).statusCode).toBe(404);
      expect((await payables(token)).json()).toEqual({ payables: [], totals: [] });
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/payables.csv',
            headers: as(token),
          })
        ).statusCode,
      ).toBe(404);
    }
    for (const url of ['/api/payables', '/api/payables.csv', '/api/vendor/payments']) {
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    }
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/assignments/1/payment',
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
  });

  it('filters by vendor, status and the day the payable locked', async () => {
    const { owner } = await lockedPayable();
    const ids = async (query: string) =>
      ((await payables(owner, query)).json() as { payables: PayableView[] }).payables.map(
        (p) => p.assignment,
      );
    expect(await ids(`?vendor=${bob.id}`)).toEqual([1]);
    expect(await ids(`?vendor=${carol.id}`)).toEqual([]); // on the roster, nothing delivered
    expect((await payables(owner, `?vendor=${dave.id}`)).statusCode).toBe(404); // not on it
    expect(await ids('?status=unpaid')).toEqual([1]);
    expect(await ids('?status=paid')).toEqual([]);
    expect(await ids(`?from=${today()}&to=${today()}`)).toEqual([1]);
    expect(await ids('?to=2000-01-01')).toEqual([]);
    for (const bad of [
      '?status=maybe',
      '?from=soon',
      '?from=2026-03-05&to=2026-03-01',
      '?vendor=abc',
    ]) {
      const res = await payables(owner, bad);
      expect(res.statusCode, bad).toBe(bad === '?vendor=abc' ? 404 : 400);
    }
  });

  it('sends the same list as a CSV and records that it left, without a name or an amount', async () => {
    const { owner } = await lockedPayable();
    await payAssignment(owner, 1);
    const res = await app.inject({
      method: 'GET',
      url: '/api/payables.csv?status=paid',
      headers: as(owner),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="payables.csv"',
    );
    const lines = res.body.split('\r\n');
    expect(lines[0]).toBe(
      'assignment,project,vendor,currency,words,total,complete,locked_on,status,paid_on',
    );
    expect(lines[1]).toMatch(
      new RegExp(
        `^1,job,account ${bob.id},EUR,\\d+,\\d+\\.\\d\\d+,yes,${today()},paid,${today()}$`,
      ),
    );

    const roster = openVendorFile(
      join(config.storageRoot, alice.storageRoot, 'vendors.ctv'),
    );
    try {
      const exported = roster
        .prepare("SELECT * FROM audit_event WHERE action = 'payables.exported'")
        .all() as Array<{ actor_label: string | null; detail: string }>;
      expect(exported).toHaveLength(1);
      expect(JSON.parse(exported[0]!.detail)).toEqual({
        rows: 1,
        sha256: createHash('sha256').update(res.body).digest('hex'),
      });
      expect(exported[0]!.detail).not.toMatch(/bob|job|EUR/);
    } finally {
      roster.close();
    }
  });

  it('shows a vendor their own record, across owners, and nobody else’s', async () => {
    const { owner, vendor } = await lockedPayable();
    const mine = async (token: string) =>
      app.inject({ method: 'GET', url: '/api/vendor/payments', headers: as(token) });
    const before = (await mine(vendor)).json() as {
      payments: Array<Record<string, unknown>>;
      totals: Array<{ unpaidMicros: number }>;
    };
    expect(before.payments).toHaveLength(1);
    expect(before.payments[0]).toMatchObject({
      tenantId: tenantOf(config, alice).id,
      assignment: 1,
      project: 'job',
      currency: 'EUR',
      status: 'unpaid',
      paidOn: null,
      daysToPay: null,
    });
    // Never another person's account id, label or the owner's totals.
    expect(Object.keys(before.payments[0]!)).not.toContain('vendorAccountId');
    expect(Object.keys(before.payments[0]!)).not.toContain('vendor');

    await payAssignment(owner, 1);
    const after = (await mine(vendor)).json() as {
      payments: Array<Record<string, unknown>>;
      totals: Array<{ paidMicros: number; unpaidMicros: number }>;
    };
    expect(after.payments[0]).toMatchObject({
      status: 'paid',
      paidOn: today(),
      daysToPay: 0,
    });
    expect(after.totals[0]!.unpaidMicros).toBe(0);

    // carol is on the roster with no job; dave is on nobody's.
    const platform = openPlatformDb(config.dbPath);
    try {
      addRosterMembership(platform, {
        tenantId: tenantOf(config, alice).id,
        accountId: carol.id,
      });
    } finally {
      platform.close();
    }
    for (const name of ['carol', 'dave']) {
      expect((await mine(await login(name))).json()).toEqual({
        payments: [],
        totals: [],
      });
    }
  });

  describe('a statement of locked payables (issue #158)', () => {
    const issue = (token: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/statements', headers: as(token), payload });
    const vendorAct = (
      token: string,
      id: number | string,
      verb: 'confirm' | 'dispute',
      payload: Record<string, unknown> = {},
    ) =>
      app.inject({
        method: 'POST',
        url: `/api/vendor/statements/${id}/${verb}?tenant=${tenantOf(config, alice).id}`,
        headers: as(token),
        payload,
      });

    interface StatementView {
      id: number;
      vendorAccountId: number;
      status: string;
      lines: number;
      payables: PayableView[];
      totals: unknown[];
      events: Array<{ kind: string; note: string | null }>;
    }

    it('lists the vendor’s locked payables of the period, and refuses a second statement while it is live', async () => {
      const { owner } = await lockedPayable();
      const res = await issue(owner, { vendor: bob.id, from: today(), to: today() });
      expect(res.statusCode, res.body).toBe(201);
      const { statement } = res.json() as { statement: StatementView };
      expect(statement).toMatchObject({
        vendorAccountId: bob.id,
        status: 'issued',
        lines: 1,
      });
      expect(statement.payables.map((p) => p.assignment)).toEqual([1]);
      expect(statement.totals).toHaveLength(1);

      const again = await issue(owner, { vendor: bob.id, from: today(), to: today() });
      expect(again.statusCode).toBe(409);
      expect(
        (await issue(owner, { vendor: carol.id, from: today(), to: today() })).statusCode,
      ).toBe(409);
      expect(
        (await issue(owner, { vendor: dave.id, from: today(), to: today() })).statusCode,
      ).toBe(404);
      for (const bad of [
        { vendor: 'bob', from: today(), to: today() },
        { vendor: bob.id, from: 'soon', to: today() },
        { vendor: bob.id },
      ]) {
        expect((await issue(owner, bad)).statusCode, JSON.stringify(bad)).toBe(400);
      }

      const list = (
        await app.inject({ method: 'GET', url: '/api/statements', headers: as(owner) })
      ).json() as {
        statements: StatementView[];
      };
      expect(list.statements.map((s) => s.id)).toEqual([statement.id]);
      const mine = await app.inject({
        method: 'GET',
        url: `/api/statements?vendor=${carol.id}`,
        headers: as(owner),
      });
      expect((mine.json() as { statements: unknown[] }).statements).toEqual([]);
    });

    it('lets the vendor confirm it, once, and the owner then cannot withdraw it', async () => {
      const { owner, vendor } = await lockedPayable();
      const { statement } = (
        await issue(owner, { vendor: bob.id, from: today(), to: today() })
      ).json() as {
        statement: StatementView;
      };
      const seen = (
        await app.inject({
          method: 'GET',
          url: '/api/vendor/statements',
          headers: as(vendor),
        })
      ).json() as {
        statements: Array<StatementView & { tenantId: number; issuedBy?: unknown }>;
      };
      expect(seen.statements).toHaveLength(1);
      expect(seen.statements[0]).toMatchObject({
        id: statement.id,
        status: 'issued',
        lines: 1,
      });
      expect(seen.statements[0]).not.toHaveProperty('issuedBy');

      const ok = await vendorAct(vendor, statement.id, 'confirm');
      expect(ok.statusCode, ok.body).toBe(200);
      expect((ok.json() as { statement: StatementView }).statement.status).toBe(
        'confirmed',
      );
      expect((await vendorAct(vendor, statement.id, 'confirm')).statusCode).toBe(409);
      expect(
        (await vendorAct(vendor, statement.id, 'dispute', { note: 'x' })).statusCode,
      ).toBe(409);
      const withdraw = await app.inject({
        method: 'POST',
        url: `/api/statements/${statement.id}/withdraw`,
        headers: as(owner),
        payload: {},
      });
      expect(withdraw.statusCode).toBe(409);
    });

    it('takes a dispute with a note, and the owner withdraws it and states the payable again', async () => {
      const { owner, vendor } = await lockedPayable();
      const { statement } = (
        await issue(owner, { vendor: bob.id, from: today(), to: today() })
      ).json() as {
        statement: StatementView;
      };
      expect((await vendorAct(vendor, statement.id, 'dispute')).statusCode).toBe(400);
      const disputed = await vendorAct(vendor, statement.id, 'dispute', {
        note: 'job 1 is short',
      });
      expect(disputed.statusCode, disputed.body).toBe(200);
      const read = (
        await app.inject({
          method: 'GET',
          url: `/api/statements/${statement.id}`,
          headers: as(owner),
        })
      ).json() as {
        statement: StatementView;
      };
      expect(read.statement.status).toBe('disputed');
      expect(read.statement.events.map((e) => [e.kind, e.note])).toEqual([
        ['disputed', 'job 1 is short'],
      ]);
      const withdrawn = await app.inject({
        method: 'POST',
        url: `/api/statements/${statement.id}/withdraw`,
        headers: as(owner),
        payload: { note: 'corrected' },
      });
      expect(withdrawn.statusCode, withdrawn.body).toBe(200);
      expect(
        (await issue(owner, { vendor: bob.id, from: today(), to: today() })).statusCode,
      ).toBe(201);
    });

    it('sends its lines as the ledger’s CSV and logs the export under the statement', async () => {
      const { owner } = await lockedPayable();
      const { statement } = (
        await issue(owner, { vendor: bob.id, from: today(), to: today() })
      ).json() as {
        statement: StatementView;
      };
      const res = await app.inject({
        method: 'GET',
        url: `/api/statements/${statement.id}/csv`,
        headers: as(owner),
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="statement-${statement.id}.csv"`,
      );
      expect(res.body.split('\r\n')[0]).toBe(
        'assignment,project,vendor,currency,words,total,complete,locked_on,status,paid_on',
      );
      expect(res.body.split('\r\n')[1]).toMatch(/^1,job,/);
      const roster = openVendorFile(
        join(config.storageRoot, alice.storageRoot, 'vendors.ctv'),
      );
      try {
        const rows = roster
          .prepare(
            "SELECT subject_type, subject_id, detail FROM audit_event WHERE action = 'payables.exported'",
          )
          .all() as Array<{ subject_type: string; subject_id: string; detail: string }>;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          subject_type: 'payable_statement',
          subject_id: String(statement.id),
        });
        expect(JSON.parse(rows[0]!.detail)).toEqual({
          rows: 1,
          sha256: createHash('sha256').update(res.body).digest('hex'),
        });
      } finally {
        roster.close();
      }
    });

    it('is the same 404 for another vendor, a stranger, the owner’s own side and a missing statement', async () => {
      const { owner, vendor } = await lockedPayable();
      const { statement } = (
        await issue(owner, { vendor: bob.id, from: today(), to: today() })
      ).json() as {
        statement: StatementView;
      };
      const carolT = await login('carol');
      const daveT = await login('dave');
      for (const token of [carolT, daveT, owner]) {
        expect((await vendorAct(token, statement.id, 'confirm')).statusCode).toBe(404);
      }
      expect((await vendorAct(vendor, 9999, 'confirm')).statusCode).toBe(404);
      for (const token of [vendor, carolT, daveT]) {
        for (const url of [
          `/api/statements/${statement.id}`,
          `/api/statements/${statement.id}/csv`,
        ]) {
          expect(
            (await app.inject({ method: 'GET', url, headers: as(token) })).statusCode,
            url,
          ).toBe(404);
        }
        expect(
          (
            await app.inject({
              method: 'GET',
              url: '/api/statements',
              headers: as(token),
            })
          ).json(),
        ).toEqual({ statements: [] });
      }
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/vendor/statements',
            headers: as(carolT),
          })
        ).json(),
      ).toEqual({ statements: [] });
      for (const url of ['/api/statements', '/api/vendor/statements']) {
        expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
      }
    });
  });
});

describe('a vendor’s time off (issue #156)', () => {
  const day = (offset: number): string =>
    new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const setTimeOffAs = (
    token: string,
    body: unknown,
    tenant: number | string = tenantOf(config, alice).id,
  ) =>
    app.inject({
      method: 'PUT',
      url: `/api/vendor/time-off?tenant=${tenant}`,
      headers: as(token),
      payload: body as object,
    });
  const fitsOf = (token: string, query: string) =>
    app.inject({
      method: 'GET',
      url: `/api/vendors/eligibility?project=job${query}`,
      headers: as(token),
    });
  const reasonsOf = async (token: string, query: string, accountId: number) => {
    const res = await fitsOf(token, query);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as {
      excluded: Array<{ accountId: number; reasons: string[] }>;
    };
    return body.excluded.find((v) => v.accountId === accountId)?.reasons ?? [];
  };

  it('is set by the vendor, listed with their capacity, and drops what has ended', async () => {
    await aliceWithProject();
    indexBobOnAlice();
    const b = await login('bob');
    const set = await setTimeOffAs(b, {
      timeOff: [
        { from: day(20), to: day(25) },
        { from: day(-10), to: day(-5) }, // already over: not kept
        { from: day(3), to: day(4) },
      ],
    });
    expect(set.statusCode, set.body).toBe(200);
    const expected = [
      { from: day(3), to: day(4) },
      { from: day(20), to: day(25) },
    ];
    expect(set.json()).toEqual({
      tenantId: tenantOf(config, alice).id,
      timeOff: expected,
    });
    const listed = (await capacityOf(b)).json() as {
      rosters: Array<{ timeOff: unknown }>;
    };
    expect(listed.rosters[0]!.timeOff).toEqual(expected);
  });

  it('names a vendor off during the job’s days, and only then (advice, as ever)', async () => {
    const a = await aliceWithProject();
    indexBobOnAlice();
    const b = await login('bob');
    await setTimeOffAs(b, { timeOff: [{ from: day(5), to: day(8) }] });
    // bob is on the roster with no language, so that reason is always there.
    expect(await reasonsOf(a, '', bob.id)).toEqual(['language_pair']);
    expect(await reasonsOf(a, `&deadline=${day(3)}`, bob.id)).toEqual(['language_pair']);
    expect(await reasonsOf(a, `&deadline=${day(6)}`, bob.id)).toEqual([
      'language_pair',
      'time_off',
    ]);
    // An instant is read as its day; the window is reported.
    const res = await fitsOf(a, `&deadline=${day(30)}T17:00:00.000Z`);
    expect(res.json()).toMatchObject({ window: { from: day(0), to: day(30) } });
    // Time off that covers today is named even with no deadline.
    await setTimeOffAs(b, { timeOff: [{ from: day(0), to: day(1) }] });
    expect(await reasonsOf(a, '', bob.id)).toEqual(['language_pair', 'time_off']);
  });

  it('refuses a bad list or deadline as a 400, and a stranger, the owner or a bad address as a 404', async () => {
    const a = await aliceWithProject();
    indexBobOnAlice();
    const b = await login('bob');
    expect((await setTimeOffAs(b, {})).statusCode).toBe(400);
    expect(
      (await setTimeOffAs(b, { timeOff: [{ from: day(5), to: day(1) }] })).statusCode,
    ).toBe(400);
    expect(
      (await setTimeOffAs(b, { timeOff: [{ from: '2026-02-30', to: day(1) }] }))
        .statusCode,
    ).toBe(400);
    expect((await fitsOf(a, '&deadline=soon')).statusCode).toBe(400);
    expect((await setTimeOffAs(await login('dave'), { timeOff: [] })).statusCode).toBe(
      404,
    );
    expect((await setTimeOffAs(a, { timeOff: [] })).statusCode).toBe(404);
    expect((await setTimeOffAs(b, { timeOff: [] }, 'abc')).statusCode).toBe(404);
  });
});

describe('a reviser on a grant (issue #447)', () => {
  const T = () => tenantOf(config, alice).id;
  const revisers = (token: string, method: 'GET' | 'PUT' | 'DELETE', who = '', q = '') =>
    app.inject({
      method,
      url: `/api/projects/job/revisers${who === '' ? '' : `/${who}`}${q}`,
      headers: as(token),
    });

  it("is given by the project's staff to a roster vendor, who opens, revises and lists it, until it is withdrawn", async () => {
    // A project with a memory to confirm into, so a segment can be confirmed and revised.
    const a = await login('alice');
    const made = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: as(a),
      payload: { name: 'job', srcLang: 'en', tgtLang: 'de', writeTm: 'mem' },
    });
    expect(made.statusCode, made.body).toBe(201);
    const form = new FormData();
    form.append('file', new Blob([readFileSync(FIXTURE)]), 'form-minimal.docx');
    await app.inject({
      method: 'POST',
      url: '/api/projects/job/files',
      headers: as(a),
      payload: form,
    });
    const given = await revisers(a, 'PUT', String(carol.id));
    expect(given.statusCode, given.body).toBe(200);
    expect(given.json()).toEqual({
      revisers: [
        { accountId: carol.id, displayName: null, grantedAt: expect.any(String) },
      ],
    });
    expect((await revisers(a, 'GET')).json()).toEqual(given.json());

    const c = await login('carol');
    const q = `?tenant=${T()}`;
    const detail = await app.inject({
      method: 'GET',
      url: `/api/projects/job${q}`,
      headers: as(c),
    });
    expect(detail.statusCode, detail.body).toBe(200);
    expect((detail.json() as { canRevise: boolean }).canRevise).toBe(true);
    // the owner's own view says the same; a translator's grant says no (below)
    const own = await app.inject({
      method: 'GET',
      url: '/api/projects/job',
      headers: as(a),
    });
    expect((own.json() as { canRevise: boolean }).canRevise).toBe(true);

    // the owner confirms a segment, and the reviser marks it revised
    const segs = await app.inject({
      method: 'GET',
      url: `/api/projects/job/files/1/segments${q}`,
      headers: as(c),
    });
    const segment = (
      segs.json() as { segments: Array<{ id: number; locked: boolean }> }
    ).segments.find((s) => !s.locked)!;
    await app.inject({
      method: 'PUT',
      url: `/api/projects/job/segments/${segment.id}`,
      headers: as(a),
      payload: { targetTokens: [{ t: 'text', v: 'Ein Zieltext' }] },
    });
    const confirmed = await app.inject({
      method: 'POST',
      url: `/api/projects/job/segments/${segment.id}/confirm`,
      headers: as(a),
      payload: {},
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const marked = await app.inject({
      method: 'POST',
      url: `/api/projects/job/segments/${segment.id}/revision${q}`,
      headers: as(c),
      payload: {},
    });
    expect(marked.statusCode, marked.body).toBe(200);
    expect(marked.json()).toMatchObject({ revised: true, changed: true });

    // a reviser manages nothing: not the revisers, not an export
    expect((await revisers(c, 'GET', '', q)).statusCode).toBe(403);
    expect((await revisers(c, 'PUT', String(bob.id), q)).statusCode).toBe(403);

    // the feed lists the project beside the jobs
    const feed = await app.inject({
      method: 'GET',
      url: '/api/vendor/feed',
      headers: as(c),
    });
    expect((feed.json() as { revising: unknown }).revising).toEqual([
      { tenantId: T(), project: 'job' },
    ]);

    const withdrawn = await revisers(a, 'DELETE', String(carol.id));
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    expect(withdrawn.json()).toEqual({ revisers: [] });
    expect((await revisers(a, 'DELETE', String(carol.id))).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: `/api/projects/job${q}`, headers: as(c) }))
        .statusCode,
    ).toBe(404);
    const after = await app.inject({
      method: 'GET',
      url: '/api/vendor/feed',
      headers: as(c),
    });
    expect((after.json() as { revising: unknown }).revising).toEqual([]);
  });

  it("refuses an account off the roster, the job's translator, and a reviser's accept", async () => {
    const a = await aliceWithProject();
    for (const who of [String(dave.id), String(alice.id), 'abc', '0']) {
      const res = await revisers(a, 'PUT', who);
      expect(res.statusCode, `${who} ${res.body}`).toBe(404);
    }
    // bob is offered the job: its translator-to-be does not revise it
    const offered = await post(a, offerBody());
    expect(offered.statusCode, offered.body).toBe(201);
    const refused = await revisers(a, 'PUT', String(bob.id));
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({
      error:
        'this vendor has a job on the project: the translator does not revise their own work',
    });

    // carol revises it, and is then offered it: the offer stands, her accept does not
    expect((await revisers(a, 'PUT', String(carol.id))).statusCode).toBe(200);
    const second = await post(a, offerBody({ vendors: [carol.id] }));
    expect(second.statusCode, second.body).toBe(201);
    const id = (second.json() as { assignment: { id: number } }).assignment.id;
    const c = await login('carol');
    const accept = await act(c, id, 'accept');
    expect(accept.statusCode, accept.body).toBe(409);
    expect((accept.json() as { error: string }).error).toMatch(/you revise this project/);
    const job = await get(c, id, T());
    expect((job.json() as { assignment: { status: string } }).assignment.status).toBe(
      'offered',
    );
  });

  it("is not a translator's to see or give, and a translator on a grant cannot revise", async () => {
    const a = await aliceWithProject();
    const offered = await post(a, offerBody());
    const id = (offered.json() as { assignment: { id: number } }).assignment.id;
    const b = await login('bob');
    expect((await act(b, id, 'accept')).statusCode).toBe(200);
    const q = `?tenant=${T()}`;
    expect((await revisers(b, 'GET', '', q)).statusCode).toBe(403);
    expect((await revisers(b, 'PUT', String(carol.id), q)).statusCode).toBe(403);
    const detail = await app.inject({
      method: 'GET',
      url: `/api/projects/job${q}`,
      headers: as(b),
    });
    expect((detail.json() as { canRevise: boolean }).canRevise).toBe(false);
  });
});

describe('a job’s process record (issue #335)', () => {
  type Record335 = {
    record: {
      status: string;
      translator: { actor: string } | null;
      release: { actor: string } | null;
      steps: Array<{ to: string; actor: string }>;
      work: Array<{ actor: string; edited: number }>;
      machineDrafts: { acceptedSegments: number };
    };
    projectGone: boolean;
  };
  const processRecord = (token: string, id: number, q = '') =>
    app.inject({
      method: 'GET',
      url: `/api/assignments/${id}/process-record${q}`,
      headers: as(token),
    });

  it('shows staff what the job went through, and nobody else anything', async () => {
    const a = await aliceWithProject();
    expect((await post(a, offerBody())).statusCode).toBe(201);
    const b = await login('bob');
    for (const verb of ['accept', 'start'])
      expect((await act(b, 1, verb)).statusCode).toBe(200);
    const tenant = tenantOf(config, alice).id;
    const segments = await app.inject({
      method: 'GET',
      url: `/api/projects/job/files/1/segments?tenant=${tenant}`,
      headers: as(b),
    });
    const segment = (
      segments.json() as { segments: Array<{ id: number; locked: boolean }> }
    ).segments.find((s) => !s.locked)!;
    const edit = await app.inject({
      method: 'PUT',
      url: `/api/projects/job/segments/${segment.id}?tenant=${tenant}`,
      headers: as(b),
      payload: { targetTokens: [{ t: 'text', v: 'Ein Zieltext' }] },
    });
    expect(edit.statusCode, edit.body).toBe(200);
    expect((await act(b, 1, 'deliver')).statusCode).toBe(200);
    expect((await review(a, 1)).statusCode).toBe(200);

    const res = await processRecord(a, 1);
    expect(res.statusCode, res.body).toBe(200);
    const { record, projectGone } = res.json() as Record335;
    expect(projectGone).toBe(false);
    expect(record).toMatchObject({
      status: 'reviewed',
      translator: { actor: `account:${bob.id}` },
      release: { actor: `account:${alice.id}` },
      work: [{ actor: `account:${bob.id}`, edited: 1 }],
      machineDrafts: { acceptedSegments: 0 },
    });
    expect(record.steps.map((s) => s.to)).toEqual([
      'offered',
      'accepted',
      'in_progress',
      'delivered',
      'reviewed',
    ]);
    // No text of the client's, and no file name.
    expect(res.body).not.toMatch(/Ein Zieltext|form-minimal/);

    // The vendor, even the job's own, and a stranger get a missing job's 404.
    const missing = await processRecord(a, 99);
    expect(missing.statusCode).toBe(404);
    for (const token of [b, await login('dave')]) {
      const refused = await processRecord(token, 1);
      expect(refused.statusCode).toBe(404);
      expect(refused.body).toBe(missing.body);
      expect((await processRecord(token, 1, `?tenant=${tenant}`)).statusCode).toBe(404);
    }

    // A deleted project leaves what the roster knows.
    expect(
      (await app.inject({ method: 'DELETE', url: '/api/projects/job', headers: as(a) }))
        .statusCode,
    ).toBe(204);
    const gone = (await processRecord(a, 1)).json() as Record335;
    expect(gone.projectGone).toBe(true);
    expect(gone.record.work).toEqual([]);
    expect(gone.record.steps).toHaveLength(5);
  });
});
