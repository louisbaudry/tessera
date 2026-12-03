/**
 * `GET /api/ai-spend` (issue #150): an admin reads what the tenant's draft runs spent, per
 * project and in total, in units and never in text; a pm is refused, a vendor is shown nothing,
 * and another tenant's spend is never in the answer. Accounts are made so no tenant id equals
 * its founder's account id.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hashPassword, type AuditActor } from '@cat-tool/core';
import {
  createAccount,
  getTenantForAccount,
  grantProjectAuthorization,
  listEvents,
  openPlatformDb,
  openProjectDb,
  recordAiUsage,
  type Tenant,
} from '@cat-tool/db';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { ServerConfig } from './config.js';
import { projectPath } from './storage.js';

const SETUP: AuditActor = { actor: { kind: 'system', name: 'test-setup' }, label: null };

let dir: string;
let config: ServerConfig;
let app: FastifyInstance;
let tenantA: Tenant;
let tenantB: Tenant;
let aliceId: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-ai-spend-'));
  config = {
    port: 0,
    dbPath: join(dir, 'platform.sqlite'),
    storageRoot: join(dir, 'storage'),
  };
  const platform = openPlatformDb(config.dbPath);
  const make = (name: string, extra: Partial<Parameters<typeof createAccount>[1]> = {}) =>
    createAccount(platform, {
      email: `${name}@example.com`,
      passwordHash: hashPassword(`${name}-pw`),
      actor: SETUP,
      ...extra,
    });
  make('bob', { role: 'vendor' });
  const alice = make('alice');
  const carol = make('carol');
  aliceId = alice.id;
  tenantA = getTenantForAccount(platform, alice.id)!.tenant;
  tenantB = getTenantForAccount(platform, carol.id)!.tenant;
  make('dave', { joinTenant: { tenantId: tenantA.id, role: 'pm' } });
  platform.close();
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

async function project(token: string, name: string): Promise<void> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: as(token),
    payload: { name, srcLang: 'en', tgtLang: 'es' },
  });
  expect(res.statusCode, res.body).toBe(201);
}

/** Records spend straight into a project's file, as a draft run would. */
function spend(
  tenant: Tenant,
  name: string,
  rows: Array<{
    engine: 'tessera' | 'deepl';
    model: string;
    unit: 'tokens' | 'characters';
    inputUnits: number;
    outputUnits: number;
    outcome: 'stored' | 'rejected' | 'discarded';
  }>,
): void {
  const db = openProjectDb(projectPath(config.storageRoot, tenant, name));
  try {
    rows.forEach((r, i) =>
      recordAiUsage(db, { segmentId: i + 1, at: '2026-11-01T00:00:00.000Z', ...r }),
    );
  } finally {
    db.close();
  }
}

const get = (token: string) =>
  app.inject({ method: 'GET', url: '/api/ai-spend', headers: as(token) });

const t = (
  inputUnits: number,
  outputUnits: number,
  outcome: 'stored' | 'rejected' = 'stored',
) => ({
  engine: 'tessera' as const,
  model: 'm-1',
  unit: 'tokens' as const,
  inputUnits,
  outputUnits,
  outcome,
});

describe('GET /api/ai-spend', () => {
  it('sums each project that spent something, and all of them together', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    await project(a, 'beta');
    await project(a, 'quiet');
    spend(tenantA, 'alpha', [t(100, 20), t(100, 20, 'rejected')]);
    spend(tenantA, 'beta', [
      t(50, 10),
      {
        engine: 'deepl',
        model: 'deepl-1',
        unit: 'characters',
        inputUnits: 300,
        outputUnits: 0,
        outcome: 'stored',
      },
    ]);

    const res = await get(a);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as {
      projects: Array<{ name: string; usage: { calls: number; rows: unknown[] } }>;
      total: { calls: number; rows: Array<Record<string, unknown>> };
    };
    // A project with no spend is not listed; the rest are in name order.
    expect(body.projects.map((p) => p.name)).toEqual(['alpha', 'beta']);
    expect(body.projects[0]!.usage).toMatchObject({
      calls: 2,
      rows: [
        {
          engine: 'tessera',
          model: 'm-1',
          unit: 'tokens',
          inputUnits: 200,
          outputUnits: 40,
          stored: 1,
          rejected: 1,
        },
      ],
    });
    // The total merges by engine, model and unit, and keeps DeepL's characters apart.
    expect(body.total.calls).toBe(4);
    expect(body.total.rows).toMatchObject([
      { engine: 'deepl', unit: 'characters', inputUnits: 300 },
      { engine: 'tessera', unit: 'tokens', inputUnits: 250, outputUnits: 50, calls: 3 },
    ]);
  });

  it('answers an empty view when nothing was drafted', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    expect((await get(a)).json()).toEqual({
      projects: [],
      // A project with no spend and no limit is only named (D43).
      others: ['alpha'],
      total: { rows: [], calls: 0 },
    });
  });

  it('never shows another tenant’s spend', async () => {
    const a = await login('alice');
    const c = await login('carol');
    await project(a, 'alpha');
    await project(c, 'gamma');
    spend(tenantB, 'gamma', [t(999, 99)]);
    const mine = (await get(a)).json() as {
      projects: unknown[];
      total: { calls: number };
    };
    expect(mine.projects).toEqual([]);
    expect(mine.total.calls).toBe(0);
    expect(JSON.stringify((await get(c)).json())).toContain('"gamma"');
  });

  it('refuses a pm with a 403, shows a vendor nothing, and needs a session', async () => {
    const pm = await get(await login('dave'));
    expect(pm.statusCode).toBe(403);
    expect(pm.json()).toEqual({ error: 'only an admin can do that' });
    const vendor = await get(await login('bob'));
    expect(vendor.statusCode).toBe(200);
    expect(vendor.json()).toEqual({
      projects: [],
      others: [],
      total: { rows: [], calls: 0 },
    });
    expect((await app.inject({ method: 'GET', url: '/api/ai-spend' })).statusCode).toBe(
      401,
    );
  });
});

describe('GET /api/projects/:name/ai-calls', () => {
  const calls = (token: string, query = '', name = 'alpha') =>
    app.inject({
      method: 'GET',
      url: `/api/projects/${name}/ai-calls${query}`,
      headers: as(token),
    });

  it('lists one project’s replies newest first, a page at a time, units and ids only', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    await project(a, 'beta');
    spend(tenantA, 'alpha', [t(100, 20), t(110, 21, 'rejected'), t(120, 22)]);
    spend(tenantA, 'beta', [t(999, 99)]);

    const first = await calls(a, '?limit=2');
    expect(first.statusCode, first.body).toBe(200);
    const page = first.json() as {
      calls: Array<Record<string, unknown>>;
      next: number | null;
    };
    expect(page.calls.map((c) => c.segmentId)).toEqual([3, 2]);
    expect(page.calls[1]).toMatchObject({
      engine: 'tessera',
      model: 'm-1',
      unit: 'tokens',
      inputUnits: 110,
      outputUnits: 21,
      outcome: 'rejected',
      at: '2026-11-01T00:00:00.000Z',
    });
    expect(Object.keys(page.calls[0]!).sort()).toEqual([
      'at',
      'engine',
      'id',
      'inputUnits',
      'model',
      'outcome',
      'outputUnits',
      'segmentId',
      'unit',
    ]);
    const rest = (await calls(a, `?limit=2&before=${page.next}`)).json() as typeof page;
    // Only alpha's rows: beta's call is another project's.
    expect(rest.calls.map((c) => c.inputUnits)).toEqual([100]);
    expect(rest.next).toBeNull();
  });

  it('answers an empty last page for a project nothing was drafted in', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    expect((await calls(a)).json()).toEqual({ calls: [], next: null });
  });

  it('refuses a malformed cursor, size or name', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    expect((await calls(a, '?before=abc')).statusCode).toBe(400);
    expect((await calls(a, '?limit=0')).statusCode).toBe(400);
    expect((await calls(a, '', 'Not_A_Slug')).statusCode).toBe(400);
  });

  it('is a missing project’s 404 for another tenant’s, even through a grant', async () => {
    const a = await login('alice');
    const c = await login('carol');
    await project(c, 'gamma');
    spend(tenantB, 'gamma', [t(999, 99)]);
    const platform = openPlatformDb(config.dbPath);
    try {
      grantProjectAuthorization(platform, {
        accountId: aliceId,
        project: { tenantId: tenantB.id, name: 'gamma' },
        scope: 'assigned_translator',
        actor: SETUP,
      });
    } finally {
      platform.close();
    }
    const ghost = await calls(a, '', 'ghost');
    expect(ghost.statusCode).toBe(404);
    const viaGrant = await calls(a, `?tenant=${tenantB.id}`, 'gamma');
    expect(viaGrant.statusCode).toBe(404);
    expect(viaGrant.json()).toEqual({ error: 'no project named "gamma"' });
    expect((await calls(a, '', 'gamma')).statusCode).toBe(404);
    // Alice's own project of the same name is theirs to read, but `?tenant=` never swaps it
    // for B's: naming another tenant is the 404, whatever their own storage holds.
    await project(a, 'gamma');
    expect((await calls(a, '', 'gamma')).json()).toEqual({ calls: [], next: null });
    expect((await calls(a, `?tenant=${tenantB.id}`, 'gamma')).statusCode).toBe(404);
    expect((await calls(a, `?tenant=${tenantA.id}`, 'gamma')).statusCode).toBe(200);
    // Carol, the admin it belongs to, reads it.
    expect(
      ((await calls(c, '', 'gamma')).json() as { calls: unknown[] }).calls,
    ).toHaveLength(1);
  });

  it('refuses a pm with a 403, gives a vendor a 404, and needs a session', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    const pm = await calls(await login('dave'));
    expect(pm.statusCode).toBe(403);
    expect((await calls(await login('bob'))).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/api/projects/alpha/ai-calls' }))
        .statusCode,
    ).toBe(401);
  });
});

describe('a project’s AI spend limit (issue #150, D43)', () => {
  const url = (name: string, query = '') => `/api/projects/${name}/ai-limit${query}`;
  const read = (token: string, name = 'alpha', query = '') =>
    app.inject({ method: 'GET', url: url(name, query), headers: as(token) });
  const put = (token: string, payload: object, name = 'alpha', query = '') =>
    app.inject({ method: 'PUT', url: url(name, query), headers: as(token), payload });
  const NONE = {
    tokens: { limit: null, spent: 0, reached: false },
    characters: { limit: null, spent: 0, reached: false },
  };

  it('is none until set, then set, changed and removed per unit, with the spend against it', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    expect((await read(a)).json()).toEqual(NONE);
    spend(tenantA, 'alpha', [t(100, 20), t(100, 20, 'rejected')]);

    const set = await put(a, { unit: 'tokens', limit: 1000 });
    expect(set.statusCode, set.body).toBe(200);
    // A refused reply was paid for, so it counts against the limit too.
    expect(set.json()).toEqual({
      ...NONE,
      tokens: { limit: 1000, spent: 240, reached: false },
    });
    expect((await put(a, { unit: 'characters', limit: 5000 })).json()).toEqual({
      tokens: { limit: 1000, spent: 240, reached: false },
      characters: { limit: 5000, spent: 0, reached: false },
    });
    expect((await put(a, { unit: 'tokens', limit: 2000 })).statusCode).toBe(200);
    expect((await put(a, { unit: 'tokens', limit: null })).json()).toEqual({
      tokens: { limit: null, spent: 240, reached: false },
      characters: { limit: 5000, spent: 0, reached: false },
    });
    expect((await read(a)).json()).toEqual({
      tokens: { limit: null, spent: 240, reached: false },
      characters: { limit: 5000, spent: 0, reached: false },
    });
  });

  it('logs each change in the project, by the admin who made it', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    await put(a, { unit: 'tokens', limit: 1000 });
    await put(a, { unit: 'tokens', limit: 1000 });
    await put(a, { unit: 'tokens', limit: null });
    const db = openProjectDb(projectPath(config.storageRoot, tenantA, 'alpha'));
    try {
      const events = listEvents(db, { subjectType: 'project' }).filter(
        (e) => e.action === 'project.setting_changed',
      );
      // Setting the same limit again changes nothing and logs nothing.
      expect(events.map((e) => JSON.parse(String(e.detail)) as unknown)).toEqual([
        { key: 'ai_spend_limit.tokens', from: null, to: 1000 },
        { key: 'ai_spend_limit.tokens', from: 1000, to: null },
      ]);
      expect(events.map((e) => e.actor)).toEqual([
        `account:${aliceId}`,
        `account:${aliceId}`,
      ]);
    } finally {
      db.close();
    }
  });

  it('refuses a unit or a limit that is not one, and stores nothing', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    for (const payload of [
      { unit: 'dollars', limit: 10 },
      { limit: 10 },
      { unit: 'tokens' },
      { unit: 'tokens', limit: 0 },
      { unit: 'tokens', limit: -1 },
      { unit: 'tokens', limit: 1.5 },
      { unit: 'tokens', limit: '100' },
      { unit: 'tokens', limit: 1e16 },
      {},
    ]) {
      const res = await put(a, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect((await read(a)).json()).toEqual(NONE);
    expect((await put(a, { unit: 'tokens', limit: 10 }, 'Not A Slug')).statusCode).toBe(
      400,
    );
  });

  it('is a missing project’s 404 for another tenant’s, even through a grant', async () => {
    const a = await login('alice');
    const c = await login('carol');
    await project(c, 'gamma');
    const platform = openPlatformDb(config.dbPath);
    try {
      grantProjectAuthorization(platform, {
        accountId: aliceId,
        project: { tenantId: tenantB.id, name: 'gamma' },
        scope: 'assigned_translator',
        actor: SETUP,
      });
    } finally {
      platform.close();
    }
    for (const [name, query] of [
      ['ghost', ''],
      ['gamma', ''],
      ['gamma', `?tenant=${tenantB.id}`],
    ] as const) {
      expect((await read(a, name, query)).statusCode).toBe(404);
      const res = await put(a, { unit: 'tokens', limit: 1 }, name, query);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: `no project named "${name}"` });
    }
    // Nothing was written to the other tenant's project; its own admin sets it.
    expect((await read(c, 'gamma')).json()).toEqual(NONE);
    expect((await put(c, { unit: 'tokens', limit: 7 }, 'gamma')).statusCode).toBe(200);
    // Alice's own project of the same name is hers, but `?tenant=` never swaps it for B's.
    await project(a, 'gamma');
    expect((await read(a, 'gamma', `?tenant=${tenantB.id}`)).statusCode).toBe(404);
    expect(
      (await put(a, { unit: 'tokens', limit: 1 }, 'gamma', `?tenant=${tenantB.id}`))
        .statusCode,
    ).toBe(404);
    expect((await read(a, 'gamma', `?tenant=${tenantA.id}`)).json()).toEqual(NONE);
    expect((await read(c, 'gamma')).json()).toEqual({
      ...NONE,
      tokens: { limit: 7, spent: 0, reached: false },
    });
  });

  it('refuses a pm with a 403, gives a vendor a 404, and needs a session', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    const dave = await login('dave');
    const bob = await login('bob');
    expect((await read(dave)).statusCode).toBe(403);
    expect((await put(dave, { unit: 'tokens', limit: 1 })).statusCode).toBe(403);
    expect((await read(bob)).statusCode).toBe(404);
    expect((await put(bob, { unit: 'tokens', limit: 1 })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: url('alpha') })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: url('alpha'),
          payload: { unit: 'tokens', limit: 1 },
        })
      ).statusCode,
    ).toBe(401);
    expect((await read(a)).json()).toEqual(NONE);
  });

  it('shows each project’s limit in the spend view, a limited project with no spend included', async () => {
    const a = await login('alice');
    await project(a, 'alpha');
    await project(a, 'beta');
    await project(a, 'quiet');
    spend(tenantA, 'alpha', [t(100, 20)]);
    await put(a, { unit: 'tokens', limit: 500 }, 'alpha');
    await put(a, { unit: 'characters', limit: 9000 }, 'beta');
    const body = (await get(a)).json() as {
      projects: Array<{ name: string; usage: { calls: number }; limits: unknown }>;
      others: string[];
      total: { calls: number };
    };
    expect(body.projects.map((p) => [p.name, p.usage.calls, p.limits])).toEqual([
      [
        'alpha',
        1,
        {
          tokens: { limit: 500, spent: 120, reached: false },
          characters: { limit: null, spent: 0, reached: false },
        },
      ],
      // No spend yet, but a limit: listed, so the admin sees and can change it.
      [
        'beta',
        0,
        {
          tokens: { limit: null, spent: 0, reached: false },
          characters: { limit: 9000, spent: 0, reached: false },
        },
      ],
    ]);
    expect(body.others).toEqual(['quiet']);
    expect(body.total.calls).toBe(1);
  });
});
