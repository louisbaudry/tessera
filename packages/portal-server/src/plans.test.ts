/**
 * A client plan through the app (issue #220, `planning/portal-v0-spec.md` §10): the admin makes and
 * ends one, a pricing states what it covers, the client's approval draws it, and the client reads
 * its own plan and no other's.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAdminUser, createClient, openPortalDb, setRate } from '@cat-tool/db';
import { hashPassword } from '@cat-tool/portal-core';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from './app.js';
import type { TenantPortalConfig } from './tenants.js';

let dir: string;
let app: FastifyInstance;
let clientId: number;
let otherId: number;
let admin: string;

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

const TERMS = {
  startsOn: '2027-01-15',
  months: 12,
  monthlyWords: 1000,
  carryOverMonths: 1,
  rate: '0.10',
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-10T09:00:00.000Z'));
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-plans-app-'));
  const config: TenantPortalConfig = {
    port: 0,
    dbPath: join(dir, 'portal.sqlite'),
    storageRoot: join(dir, 'storage'),
    currency: 'EUR',
    smtp: undefined,
  };
  const db = openPortalDb(config.dbPath);
  clientId = createClient(db, 'Invented Client', 'client@example.com', 'client-token').id;
  otherId = createClient(db, 'Other Client', 'other@example.com', 'other-token').id;
  createAdminUser(db, 'admin@example.com', hashPassword('admin-pw'));
  setRate(db, { srcLang: 'en', tgtLang: 'fr', ratePerWord: 0.2, minimumPrice: 5 });
  db.close();
  app = await buildApp({ config, logger: false });
  const login = await app.inject({
    method: 'POST',
    url: '/api/admin/login',
    payload: { email: 'admin@example.com', password: 'admin-pw' },
  });
  admin = (login.json() as { token: string }).token;
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  vi.useRealTimers();
});

async function makePlan(owner = clientId, terms: object = TERMS) {
  return app.inject({
    method: 'POST',
    url: `/api/admin/clients/${owner}/plans`,
    headers: auth(admin),
    payload: terms,
  });
}

async function placeOrder(token = 'client-token'): Promise<number> {
  const form = new FormData();
  form.append('srcLang', 'en');
  form.append('tgtLangs', 'fr');
  form.append('files', new Blob([new Uint8Array([1, 2, 3])]), 'brief.txt');
  const res = await app.inject({
    method: 'POST',
    url: '/api/client/orders',
    headers: auth(token),
    payload: form,
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { order: { id: number } }).order.id;
}

const price = (id: number, payload: object) =>
  app.inject({
    method: 'PATCH',
    url: `/api/admin/orders/${id}`,
    headers: auth(admin),
    payload,
  });

const approve = (id: number, seen: number) =>
  app.inject({
    method: 'POST',
    url: `/api/client/orders/${id}/approve`,
    headers: auth('client-token'),
    payload: { price: seen },
  });

describe('the admin’s plan routes', () => {
  it('make a plan from decimal rates and list it with its balance', async () => {
    const res = await makePlan();
    expect(res.statusCode).toBe(201);
    const [plan] = res.json().plans;
    expect(plan).toMatchObject({
      monthlyWords: 1000,
      rate: 0.1,
      overageRate: null,
      currency: 'EUR',
      endsOn: '2028-01-15',
      balance: { month: null, available: 0 },
    });
  });

  it('refuse terms that do not read', async () => {
    expect((await makePlan(clientId, { ...TERMS, rate: '0,10' })).statusCode).toBe(400);
    expect((await makePlan(clientId, { ...TERMS, months: 0 })).statusCode).toBe(400);
    expect(
      (await makePlan(clientId, { ...TERMS, startsOn: '2026-12-01' })).statusCode,
    ).toBe(400);
    expect((await makePlan(9999)).statusCode).toBe(404);
  });

  it('answer another client’s plan as one that does not exist', async () => {
    const planId = (await makePlan()).json().plans[0].id;
    const end = await app.inject({
      method: 'POST',
      url: `/api/admin/clients/${otherId}/plans/${planId}/end`,
      headers: auth(admin),
      payload: { endedOn: '2027-06-01' },
    });
    expect(end.statusCode).toBe(404);
    const history = await app.inject({
      method: 'GET',
      url: `/api/admin/clients/${otherId}/plans/${planId}/history`,
      headers: auth(admin),
    });
    expect(history.statusCode).toBe(404);
  });

  it('are closed to a client', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/clients/${clientId}/plans`,
      headers: auth('client-token'),
      payload: TERMS,
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('an order on a plan', () => {
  beforeEach(async () => {
    expect((await makePlan()).statusCode).toBe(201);
    vi.setSystemTime(new Date('2027-01-20T09:00:00.000Z'));
  });

  it('is priced from the plan, shown to the client, and drawn at approval', async () => {
    const id = await placeOrder();
    const priced = await price(id, { wordCount: 600, rushPercent: 10 });
    expect(priced.statusCode).toBe(200);
    // Covered words cost nothing; rush is 10 % of 600 words at the plan's 0.10.
    expect(priced.json().price).toBe(6);
    const seen = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${id}`,
      headers: auth('client-token'),
    });
    expect(seen.json().plan).toEqual({
      lines: [{ tgtLang: 'fr', words: 600, covered: 600 }],
    });
    expect((await approve(id, 6)).statusCode).toBe(200);
    const mine = await app.inject({
      method: 'GET',
      url: '/api/client/plan',
      headers: auth('client-token'),
    });
    expect(mine.json().plan.balance.available).toBe(400);
    const theirs = await app.inject({
      method: 'GET',
      url: '/api/client/plan',
      headers: auth('other-token'),
    });
    expect(theirs.json()).toEqual({ plan: null });
  });

  it('is a 409 at approval once another order took the balance', async () => {
    const first = await placeOrder();
    const second = await placeOrder();
    expect((await price(first, { wordCount: 800 })).json().price).toBe(0);
    expect((await price(second, { wordCount: 800 })).json().price).toBe(0);
    expect((await approve(first, 0)).statusCode).toBe(200);
    const refused = await approve(second, 0);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/price it again/);
    // Priced again: 600 words over the plan at its rate.
    expect((await price(second, { wordCount: 800 })).json().price).toBe(60);
    expect((await approve(second, 60)).statusCode).toBe(200);
  });

  it('is not priced by band', async () => {
    const id = await placeOrder();
    const res = await price(id, { bandWords: { fr: { no_match: 100 } } });
    expect(res.statusCode).toBe(400);
  });

  it('has a history the admin can download', async () => {
    const id = await placeOrder();
    await price(id, { wordCount: 300 });
    await approve(id, 0);
    const plans = await app.inject({
      method: 'GET',
      url: `/api/admin/clients/${clientId}/plans`,
      headers: auth(admin),
    });
    const planId = plans.json().plans[0].id;
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/clients/${clientId}/plans/${planId}/history`,
      headers: auth(admin),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.body.split('\r\n')[1]).toBe(`2027-01-20,0,draw,${id},fr,300,700`);
  });
});
