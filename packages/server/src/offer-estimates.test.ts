/**
 * The pay estimate at offer (issue #434): for a project as it stands, what each roster vendor's card
 * would pay, priced with today's rates by the function that locks pay at delivery, and for an admin
 * the margin at the client's price. A pm gets the pay and no price; a vendor and another tenant get
 * a missing project's 404; nothing is converted, and a missing rate is never read as nothing.
 * Accounts are made so no tenant id equals its founder's account id.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hashPassword, utcCalendarDate, type AuditActor } from '@cat-tool/core';
import {
  addVendor,
  createAccount,
  getTenantForAccount,
  openPlatformDb,
  setVendorRate,
  type Tenant,
} from '@cat-tool/db';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { ServerConfig } from './config.js';
import { openOrCreateRoster } from './roster.js';

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../fixtures/docx/form-minimal.docx',
);
const SETUP: AuditActor = { actor: { kind: 'system', name: 'test-setup' }, label: null };

let dir: string;
let config: ServerConfig;
let app: FastifyInstance;
let tenantA: Tenant;
let ids: Record<'bob' | 'carol' | 'erin', number>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-estimates-'));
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
  ids = {
    bob: make('bob', { role: 'vendor' }).id,
    carol: make('carol', { role: 'vendor' }).id,
    erin: make('erin', { role: 'vendor' }).id,
  };
  tenantA = getTenantForAccount(platform, make('alice').id)!.tenant;
  make('frank'); // another tenant's admin
  make('dave', { joinTenant: { tenantId: tenantA.id, role: 'pm' } });
  platform.close();

  // The roster: bob paid in EUR, carol in USD, erin with no rate for the pair.
  const roster = openOrCreateRoster(config.storageRoot, tenantA);
  const today = utcCalendarDate(new Date());
  for (const [name, currency] of [
    ['bob', 'EUR'],
    ['carol', 'USD'],
    ['erin', null],
  ] as const) {
    const vendorId = addVendor(roster, {
      accountId: ids[name],
      displayName: name,
      actor: SETUP,
    }).id;
    if (currency) {
      setVendorRate(roster, {
        vendorId,
        pair: { src: 'en', tgt: 'de' },
        tier: 'no_match',
        rateMicros: 100_000,
        currency,
        effectiveFrom: today,
        actor: SETUP,
      });
    }
  }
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

async function project(
  token: string,
  name: string,
  srcLang = 'en',
  upload = true,
): Promise<void> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: as(token),
    payload: { name, srcLang, tgtLang: 'de' },
  });
  expect(res.statusCode, res.body).toBe(201);
  if (!upload) return;
  const form = new FormData();
  form.append('file', new Blob([readFileSync(FIXTURE)]), 'form-minimal.docx');
  const up = await app.inject({
    method: 'POST',
    url: `/api/projects/${name}/files`,
    headers: as(token),
    payload: form,
  });
  expect(up.statusCode, up.body).toBeLessThan(300);
}

const estimates = (token: string, query: string) =>
  app.inject({
    method: 'GET',
    url: `/api/vendors/estimates${query}`,
    headers: as(token),
  });

interface Estimates {
  pair: { src: string; tgt: string };
  perWord: boolean;
  words: Record<string, number> | null;
  price?: unknown;
  estimates: Array<{
    accountId: number;
    displayName: string | null;
    pay: { currency: string | null; totalMicros: number; unpriced: string[] } | null;
    gap: string | null;
    margin: {
      marginMicros: number | null;
      gap: string | null;
      incomplete: boolean;
    } | null;
  }>;
}

describe('the pay estimate at offer', () => {
  it('prices each vendor with their own card and, for an admin, sets it against the price', async () => {
    const alice = await login('alice');
    await project(alice, 'brochure');
    const price = await app.inject({
      method: 'PUT',
      url: '/api/projects/brochure/client-price',
      headers: as(alice),
      payload: { price: { amountMicros: 50_000_000, currency: 'EUR' } },
    });
    expect(price.statusCode, price.body).toBe(200);

    const res = await estimates(alice, '?project=brochure');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as Estimates;
    expect(body.pair).toEqual({ src: 'en', tgt: 'de' });
    expect(body.perWord).toBe(true);
    expect(body.price).toEqual({ amountMicros: 50_000_000, currency: 'EUR' });
    const words = body.words?.['no_match'] ?? 0;
    expect(words).toBeGreaterThan(0);
    const by = Object.fromEntries(body.estimates.map((e) => [e.displayName, e]));

    expect(by['bob']).toMatchObject({
      accountId: ids.bob,
      pay: { currency: 'EUR', totalMicros: words * 100_000, unpriced: [] },
      gap: null,
      margin: {
        marginMicros: 50_000_000 - words * 100_000,
        gap: null,
        incomplete: false,
      },
    });
    // Nothing converted: a USD card leaves the margin at a EUR price unset.
    expect(by['carol']?.pay?.currency).toBe('USD');
    expect(by['carol']?.margin).toEqual({
      marginMicros: null,
      gap: 'currency_mismatch',
      incomplete: false,
    });
    // A card with no rate for the job is not a vendor who costs nothing.
    expect(by['erin']).toMatchObject({ pay: null, gap: 'no_rate', margin: null });
  });

  it('gives a pm the pay and no price or margin', async () => {
    const alice = await login('alice');
    await project(alice, 'brochure');
    await app.inject({
      method: 'PUT',
      url: '/api/projects/brochure/client-price',
      headers: as(alice),
      payload: { price: { amountMicros: 50_000_000, currency: 'EUR' } },
    });
    const res = await estimates(await login('dave'), '?project=brochure');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as Estimates;
    expect('price' in body).toBe(false);
    expect(res.body).not.toContain('50000000');
    expect(body.estimates.every((e) => e.margin === null)).toBe(true);
    expect(body.estimates.find((e) => e.accountId === ids.bob)?.pay?.currency).toBe(
      'EUR',
    );
  });

  it('is a missing project to a vendor and to another tenant, and asks for a name', async () => {
    const alice = await login('alice');
    await project(alice, 'brochure');
    for (const who of ['bob', 'frank']) {
      const res = await estimates(await login(who), '?project=brochure');
      expect(res.statusCode, `${who}: ${res.body}`).toBe(404);
    }
    expect((await estimates(alice, '?project=missing')).statusCode).toBe(404);
    expect((await estimates(alice, '')).statusCode).toBe(400);
    expect((await estimates(alice, '?project=..%2Fx')).statusCode).toBe(400);
  });

  it('prices nothing per word in a language that does not space its words', async () => {
    const alice = await login('alice');
    // No file: Tessera has no segmentation rules for Japanese, so the project is empty.
    await project(alice, 'leaflet', 'ja', false);
    const body = (await estimates(alice, '?project=leaflet')).json() as Estimates;
    expect(body).toMatchObject({ perWord: false, words: null, estimates: [] });
  });
});
