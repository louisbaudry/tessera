/**
 * The margin report (issue #154): an admin types the client's price on a project and reads it against
 * the pay that locked at delivery, per project and in totals per currency, never converted. A pm is
 * refused, a vendor is shown nothing, a grant opens nothing, and another tenant's projects never
 * appear. Accounts are made so no tenant id equals its founder's account id.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hashPassword, type AuditActor } from '@cat-tool/core';
import {
  acceptAssignment,
  addVendor,
  createAccount,
  createDirectOffer,
  deliverAssignment,
  getTenantForAccount,
  grantProjectAuthorization,
  listEvents,
  openPlatformDb,
  openProjectDb,
  setVendorRate,
  startAssignment,
  type Tenant,
} from '@cat-tool/db';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { ServerConfig } from './config.js';
import { openOrCreateRoster } from './roster.js';
import { projectPath } from './storage.js';

const SETUP: AuditActor = { actor: { kind: 'system', name: 'test-setup' }, label: null };
const AT = new Date('2026-12-01T10:00:00Z');

let dir: string;
let config: ServerConfig;
let app: FastifyInstance;
let tenantA: Tenant;
let tenantB: Tenant;
let aliceId: number;
let bobId: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-margins-'));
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
  bobId = make('bob', { role: 'vendor' }).id;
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

const putPrice = (token: string, name: string, price: unknown, query = '') =>
  app.inject({
    method: 'PUT',
    url: `/api/projects/${name}/client-price${query}`,
    headers: as(token),
    payload: { price },
  });

const margins = async (token: string) => {
  const res = await app.inject({
    method: 'GET',
    url: '/api/margins',
    headers: as(token),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    projects: Array<Record<string, unknown> & { name: string }>;
    totals: unknown[];
  };
};

/**
 * Delivers one job on `name` in the tenant's roster: `words` no-match words at `rateMicros` a word
 * in `currency`, so the payable locks at their product. Returns nothing: the pay is what is read.
 */
function deliver(
  tenant: Tenant,
  name: string,
  words: number,
  rateMicros: number,
  currency: string,
  accountId: number,
): void {
  const roster = openOrCreateRoster(config.storageRoot, tenant);
  try {
    const vendorId = addVendor(roster, { accountId, actor: SETUP }).id;
    setVendorRate(roster, {
      vendorId,
      pair: { src: 'en', tgt: 'es' },
      tier: 'no_match',
      rateMicros,
      currency,
      effectiveFrom: '2026-12-01',
      actor: SETUP,
      now: AT,
    });
    const a = createDirectOffer(roster, {
      projectName: name,
      vendorId,
      analysis: { no_match: words },
      actor: SETUP,
      now: AT,
    });
    acceptAssignment(roster, { assignmentId: a.id, vendorId, actor: SETUP, now: AT });
    startAssignment(roster, { assignmentId: a.id, vendorId, actor: SETUP, now: AT });
    deliverAssignment(roster, {
      assignmentId: a.id,
      vendorId,
      pair: { src: 'en', tgt: 'es' },
      actor: SETUP,
      now: AT,
    });
  } finally {
    roster.close();
  }
}

describe('the client price on a project', () => {
  it('is none, then set, read back and cleared by an admin, each change logged', async () => {
    const alice = await login('alice');
    await project(alice, 'brochure');
    const read = () =>
      app.inject({
        method: 'GET',
        url: '/api/projects/brochure/client-price',
        headers: as(alice),
      });
    expect((await read()).json()).toEqual({ price: null });
    const price = { amountMicros: 1_200_000_000, currency: 'EUR' };
    const set = await putPrice(alice, 'brochure', price);
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toEqual({ price });
    expect((await read()).json()).toEqual({ price });
    expect((await putPrice(alice, 'brochure', null)).json()).toEqual({ price: null });

    const db = openProjectDb(projectPath(config.storageRoot, tenantA, 'brochure'));
    try {
      const keys = listEvents(db, { subjectType: 'project' })
        .filter((e) => e.action === 'project.setting_changed')
        .map((e) => (JSON.parse(e.detail as string) as { key: string }).key);
      expect(keys).toEqual(['client_price', 'client_price']);
    } finally {
      db.close();
    }
  });

  it('refuses a malformed price with a 400 and stores nothing', async () => {
    const alice = await login('alice');
    await project(alice, 'brochure');
    for (const price of [
      { amountMicros: -1, currency: 'EUR' },
      { amountMicros: 1.5, currency: 'EUR' },
      { amountMicros: 100, currency: 'eur' },
      { amountMicros: 100, currency: 'XYZ' },
      { amountMicros: '100', currency: 'EUR' },
      { amountMicros: 100 },
      'EUR 100',
    ]) {
      const res = await putPrice(alice, 'brochure', price);
      expect(res.statusCode, JSON.stringify(price)).toBe(400);
    }
    const none = await app.inject({
      method: 'PUT',
      url: '/api/projects/brochure/client-price',
      headers: as(alice),
      payload: {},
    });
    expect(none.statusCode).toBe(400);
    expect((await margins(alice)).projects[0]).toMatchObject({ price: null });
  });

  it('is an admin’s: a pm is refused, a vendor and a grantee get a missing project', async () => {
    const alice = await login('alice');
    await project(alice, 'brochure');
    const platform = openPlatformDb(config.dbPath);
    grantProjectAuthorization(platform, {
      accountId: bobId,
      project: { tenantId: tenantA.id, name: 'brochure' },
      scope: 'assigned_translator',
      actor: SETUP,
    });
    platform.close();
    const price = { amountMicros: 5, currency: 'EUR' };
    const dave = await login('dave');
    expect((await putPrice(dave, 'brochure', price)).statusCode).toBe(403);
    const bob = await login('bob');
    expect(
      (await putPrice(bob, 'brochure', price, `?tenant=${tenantA.id}`)).statusCode,
    ).toBe(404);
    const carol = await login('carol');
    expect(
      (await putPrice(carol, 'brochure', price, `?tenant=${tenantA.id}`)).statusCode,
    ).toBe(404);
    expect((await putPrice(carol, 'brochure', price)).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/api/margins', headers: as(dave) }))
        .statusCode,
    ).toBe(403);
    expect(await margins(bob)).toEqual({ projects: [], totals: [] });
    expect((await margins(alice)).projects[0]).toMatchObject({ price: null });
  });
});

describe('GET /api/margins', () => {
  it('sets each project’s price against its locked pay, with totals per currency', async () => {
    const alice = await login('alice');
    for (const name of ['alpha', 'beta', 'gamma', 'delta']) await project(alice, name);
    await app.inject({
      method: 'PUT',
      url: '/api/projects/alpha/portal-client',
      headers: as(alice),
      payload: { clientId: 7 },
    });
    await putPrice(alice, 'alpha', { amountMicros: 300_000_000, currency: 'EUR' });
    await putPrice(alice, 'beta', { amountMicros: 100_000_000, currency: 'EUR' });
    await putPrice(alice, 'gamma', { amountMicros: 50_000_000, currency: 'GBP' });
    // alpha: 1000 words at 0.10 EUR; beta: 100 words at 0.20 USD; delta: paid, no price.
    deliver(tenantA, 'alpha', 1000, 100_000, 'EUR', 9001);
    deliver(tenantA, 'beta', 100, 200_000, 'USD', 9002);
    deliver(tenantA, 'delta', 10, 100_000, 'EUR', 9003);
    // Another tenant's project and pay never show.
    const carol = await login('carol');
    await project(carol, 'other');
    deliver(tenantB, 'other', 5, 100_000, 'EUR', 9004);

    const report = await margins(alice);
    const byName = Object.fromEntries(report.projects.map((p) => [p.name, p]));
    expect(Object.keys(byName).sort()).toEqual(['alpha', 'beta', 'delta', 'gamma']);
    expect(byName.alpha).toMatchObject({
      clientId: 7,
      srcLang: 'en',
      tgtLang: 'es',
      price: { amountMicros: 300_000_000, currency: 'EUR' },
      pay: [{ currency: 'EUR', totalMicros: 100_000_000 }],
      payables: 1,
      open: 0,
      marginMicros: 200_000_000,
      gap: null,
    });
    expect(byName.beta).toMatchObject({
      clientId: null,
      pay: [{ currency: 'USD', totalMicros: 20_000_000 }],
      marginMicros: null,
      gap: 'currency_mismatch',
    });
    expect(byName.gamma).toMatchObject({ pay: [], marginMicros: 50_000_000, gap: null });
    expect(byName.delta).toMatchObject({ marginMicros: null, gap: 'no_price' });
    expect(report.totals).toEqual([
      {
        currency: 'EUR',
        projects: 1,
        priceMicros: 300_000_000,
        payMicros: 100_000_000,
        marginMicros: 200_000_000,
        provisional: 0,
      },
      {
        currency: 'GBP',
        projects: 1,
        priceMicros: 50_000_000,
        payMicros: 0,
        marginMicros: 50_000_000,
        provisional: 0,
      },
    ]);
    expect(JSON.stringify(report)).not.toContain('other');
    expect(aliceId).not.toBe(tenantA.id);
  });

  it('lists every project with no roster at all, priced or not', async () => {
    const alice = await login('alice');
    await project(alice, 'alpha');
    await putPrice(alice, 'alpha', { amountMicros: 10, currency: 'EUR' });
    expect((await margins(alice)).projects).toEqual([
      expect.objectContaining({ name: 'alpha', marginMicros: 10, payables: 0, open: 0 }),
    ]);
  });
});
