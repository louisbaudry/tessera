/**
 * Segment holds through Fastify's `inject` (issue #173, `v1-spec.md` §7.15): a
 * segment open in one person's editor refuses a second person's open and every
 * write of it, names its holder to the tenant's staff only, and frees itself on
 * release or after its TTL.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hashPassword, HOLD_TTL_MS, type AuditActor } from '@cat-tool/core';
import {
  createAccount,
  grantProjectAuthorization,
  openPlatformDb,
  type Account,
} from '@cat-tool/db';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from './app.js';
import type { ServerConfig } from './config.js';
import { tenantOf } from './tenant.fixture.js';

const SETUP: AuditActor = { actor: { kind: 'system', name: 'test-setup' }, label: null };
const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../fixtures/xliff/basic.en-de.xlf',
);

let dir: string;
let config: ServerConfig;
let app: FastifyInstance;
let alice: Account; // staff (admin) of the tenant that owns `job`
let bob: Account; // a vendor, on a grant to `job`

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-holds-'));
  config = {
    port: 0,
    dbPath: join(dir, 'platform.sqlite'),
    storageRoot: join(dir, 'storage'),
  };
  const platform = openPlatformDb(config.dbPath);
  const make = (name: string, extra: Record<string, unknown> = {}) =>
    createAccount(platform, {
      email: `${name}@example.com`,
      passwordHash: hashPassword(`${name}-pw`),
      actor: SETUP,
      ...extra,
    });
  bob = make('bob', { role: 'vendor' });
  alice = make('alice');
  make('dave', { joinTenant: { tenantId: tenantOf(config, alice).id, role: 'pm' } });
  platform.close();
  app = await buildApp({ config, logger: false });
});

afterEach(async () => {
  vi.useRealTimers();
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

/** Alice's project `job` with one XLIFF file, Bob granted on it; the editable segment ids. */
async function seed(): Promise<number[]> {
  const token = await login('alice');
  const made = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: as(token),
    payload: { name: 'job', srcLang: 'en', tgtLang: 'de' },
  });
  expect(made.statusCode, made.body).toBe(201);
  const form = new FormData();
  form.append('file', new Blob([readFileSync(FIXTURE)]), 'basic.en-de.xlf');
  const up = await app.inject({
    method: 'POST',
    url: '/api/projects/job/files',
    headers: as(token),
    payload: form,
  });
  expect(up.statusCode, up.body).toBe(201);
  const platform = openPlatformDb(config.dbPath);
  grantProjectAuthorization(platform, {
    accountId: bob.id,
    project: { tenantId: tenantOf(config, alice).id, name: 'job' },
    scope: 'assigned_translator',
    actor: SETUP,
  });
  platform.close();
  const segments = (
    await app.inject({
      method: 'GET',
      url: '/api/projects/job/files/1/segments',
      headers: as(token),
    })
  ).json() as { segments: Array<{ id: number; locked: boolean }> };
  return segments.segments.filter((s) => !s.locked).map((s) => s.id);
}

const bobQuery = () => `?tenant=${tenantOf(config, alice).id}`;
const TAB = 'tab-one-0001';
const claim = (token: string, id: number, query = '', tab = TAB) =>
  app.inject({
    method: 'PUT',
    url: `/api/projects/job/holds/${id}${query}`,
    headers: as(token),
    payload: { tab },
  });
const list = (token: string, query = '') =>
  app.inject({
    method: 'GET',
    url: `/api/projects/job/holds${query}`,
    headers: as(token),
  });

describe('segment holds (issue #173)', () => {
  it('refuses a second person the segment another holds, naming the holder to staff only', async () => {
    const [first] = await seed();
    const bobToken = await login('bob');
    const aliceToken = await login('alice');
    const daveToken = await login('dave');

    const mine = await claim(bobToken, first!, bobQuery());
    expect(mine.statusCode, mine.body).toBe(200);
    // Bob renews his own hold; one person is never refused by themselves.
    expect((await claim(bobToken, first!, bobQuery())).statusCode).toBe(200);

    const refused = await claim(aliceToken, first!);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ heldBy: 'bob@example.com' });

    expect((await list(daveToken)).json()).toEqual({
      holds: [{ segmentId: first, mine: false, by: 'bob@example.com' }],
    });
    expect((await list(bobToken, bobQuery())).json()).toEqual({
      holds: [{ segmentId: first, mine: true, by: null }],
    });

    // Alice holds another; Bob, on a grant, is told only that someone else has it.
    const [, second] = await seed2(aliceToken);
    const toBob = await claim(bobToken, second, bobQuery());
    expect(toBob.statusCode).toBe(409);
    expect(toBob.json()).toMatchObject({ heldBy: null });
    expect(toBob.body).not.toContain('alice');
    const bobsView = (await list(bobToken, bobQuery())).json() as {
      holds: Array<{ segmentId: number; by: string | null }>;
    };
    expect(bobsView.holds.find((h) => h.segmentId === second)).toEqual({
      segmentId: second,
      mine: false,
      by: null,
    });
  });

  it('refuses every write of a segment someone else holds, and lets its holder write', async () => {
    const [first] = await seed();
    const bobToken = await login('bob');
    const aliceToken = await login('alice');
    expect((await claim(bobToken, first!, bobQuery())).statusCode).toBe(200);

    const writes = [
      {
        method: 'PUT' as const,
        url: `/api/projects/job/segments/${first}`,
        payload: { targetTokens: [{ t: 'text', v: 'Hallo' }] },
      },
      {
        method: 'POST' as const,
        url: `/api/projects/job/segments/${first}/confirm`,
        payload: {},
      },
      {
        method: 'POST' as const,
        url: `/api/projects/job/segments/${first}/suggestion/accept`,
        payload: {},
      },
      {
        method: 'POST' as const,
        url: `/api/projects/job/segments/${first}/split`,
        payload: { offset: 1 },
      },
      {
        method: 'POST' as const,
        url: `/api/projects/job/segments/${first}/merge`,
        payload: {},
      },
    ];
    for (const write of writes) {
      const res = await app.inject({ ...write, headers: as(aliceToken) });
      expect(res.statusCode, `${write.method} ${write.url}`).toBe(409);
      expect(res.json()).toMatchObject({ heldBy: 'bob@example.com' });
    }

    const own = await app.inject({
      method: 'PUT',
      url: `/api/projects/job/segments/${first}${bobQuery()}`,
      headers: as(bobToken),
      payload: { targetTokens: [{ t: 'text', v: 'Hallo' }] },
    });
    expect(own.statusCode, own.body).toBe(200);
  });

  it('refuses a merge whose second segment someone else holds', async () => {
    const ids = await seed();
    const bobToken = await login('bob');
    const aliceToken = await login('alice');
    // Unit u1 has two segments: the first and the second editable ids.
    expect((await claim(bobToken, ids[1]!, bobQuery())).statusCode).toBe(200);
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/job/segments/${ids[0]}/merge`,
      headers: as(aliceToken),
      payload: {},
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ heldBy: 'bob@example.com' });
  });

  it('frees a segment on release, and by itself once its holder stops renewing', async () => {
    const [first, second] = await seed();
    const bobToken = await login('bob');
    const aliceToken = await login('alice');
    expect((await claim(bobToken, first!, bobQuery())).statusCode).toBe(200);
    // A release by someone who does not hold it changes nothing.
    const stranger = await app.inject({
      method: 'DELETE',
      url: `/api/projects/job/holds/${first}`,
      headers: as(aliceToken),
      payload: { tab: TAB },
    });
    expect(stranger.json()).toEqual({ released: false });
    expect((await claim(aliceToken, first!)).statusCode).toBe(409);
    const released = await app.inject({
      method: 'DELETE',
      url: `/api/projects/job/holds/${first}${bobQuery()}`,
      headers: as(bobToken),
      payload: { tab: TAB },
    });
    expect(released.json()).toEqual({ released: true });
    expect((await claim(aliceToken, first!)).statusCode).toBe(200);

    vi.useFakeTimers({ toFake: ['Date'] });
    expect((await claim(bobToken, second!, bobQuery())).statusCode).toBe(200);
    expect((await claim(aliceToken, second!)).statusCode).toBe(409);
    vi.setSystemTime(Date.now() + HOLD_TTL_MS + 1);
    expect((await claim(aliceToken, second!)).statusCode).toBe(200);
  });

  it('answers a missing segment with a 404 and a missing tab with a 400', async () => {
    const [first] = await seed();
    const aliceToken = await login('alice');
    expect((await claim(aliceToken, 9999)).statusCode).toBe(404);
    expect((await claim(aliceToken, 0)).statusCode).toBe(404);
    expect((await claim(aliceToken, first!, '', 'x')).statusCode).toBe(400);
  });

  it('keeps a segment held while another tab of its holder still has it open', async () => {
    const [first] = await seed();
    const bobToken = await login('bob');
    const aliceToken = await login('alice');
    expect((await claim(bobToken, first!, bobQuery(), 'tab-bob-aaaa')).statusCode).toBe(
      200,
    );
    expect((await claim(bobToken, first!, bobQuery(), 'tab-bob-bbbb')).statusCode).toBe(
      200,
    );
    await app.inject({
      method: 'DELETE',
      url: `/api/projects/job/holds/${first}${bobQuery()}`,
      headers: as(bobToken),
      payload: { tab: 'tab-bob-aaaa' },
    });
    expect((await claim(aliceToken, first!)).statusCode).toBe(409);
  });
});

/** The editable segment ids of `job` again, as Alice: her second one is claimed by her. */
async function seed2(aliceToken: string): Promise<[number, number]> {
  const segments = (
    await app.inject({
      method: 'GET',
      url: '/api/projects/job/files/1/segments',
      headers: as(aliceToken),
    })
  ).json() as { segments: Array<{ id: number; locked: boolean }> };
  const ids = segments.segments.filter((s) => !s.locked).map((s) => s.id);
  const res = await claim(aliceToken, ids[1]!);
  expect(res.statusCode, res.body).toBe(200);
  return [ids[0]!, ids[1]!];
}
