/**
 * A quote by match band through the app (issue #159, `planning/portal-v0-spec.md` §4c): the admin
 * counts an order's uploads against the client's memory, prices from the words per band at the
 * rate's band percentages, and the quote shows each band. None of it reaches a client route.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeDocx } from '@cat-tool/core';
import {
  createAdminUser,
  createClient,
  createTm,
  linkClientResource,
  openPortalDb,
  setRate,
  writeBack,
} from '@cat-tool/db';
import { hashPassword } from '@cat-tool/portal-core';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { TenantPortalConfig } from './tenants.js';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const u8 = (s: string) => new TextEncoder().encode(s);
const KNOWN = 'The invoice is due within thirty days of delivery.';
const NEW = 'Nothing like this sentence appears anywhere.';
const OPERATOR = { actor: { kind: 'system', name: 'test' }, label: null } as const;

function docx(text: string): Uint8Array {
  return writeDocx({
    parts: [
      { name: '[Content_Types].xml', data: u8('<Types/>') },
      {
        name: 'word/document.xml',
        data: u8(
          `<w:document ${NS}><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
        ),
      },
    ],
  });
}

let dir: string;
let config: TenantPortalConfig;
let app: FastifyInstance;
let clientId: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-bands-app-'));
  config = {
    port: 0,
    dbPath: join(dir, 'portal.sqlite'),
    storageRoot: join(dir, 'storage'),
    currency: 'USD',
    smtp: undefined,
  };
  const db = openPortalDb(config.dbPath);
  clientId = createClient(db, 'Invented Client', 'client@example.com', 'client-token').id;
  createAdminUser(db, 'admin@example.com', hashPassword('admin-pw'));
  setRate(db, {
    srcLang: 'en',
    tgtLang: 'fr',
    ratePerWord: 0.2,
    minimumPrice: 1,
    bandPercents: { exact: 25 },
  });
  db.close();
  app = await buildApp({ config, logger: false });
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function adminToken(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/admin/login',
    payload: { email: 'admin@example.com', password: 'admin-pw' },
  });
  return (res.json() as { token: string }).token;
}

function linkMemory(): void {
  const path = join(dir, 'client.ctm');
  const tm = createTm(path, { name: 'client', generator: 'test' });
  writeBack(tm, {
    source: { lang: 'en', tokens: [{ t: 'text', v: KNOWN }] },
    target: { lang: 'fr', tokens: [{ t: 'text', v: `fr ${KNOWN}` }] },
  });
  tm.close();
  const portal = openPortalDb(config.dbPath);
  linkClientResource(portal, { actor: OPERATOR, clientId, kind: 'tm', path });
  portal.close();
}

async function placeOrder(): Promise<number> {
  const form = new FormData();
  form.append('srcLang', 'en');
  form.append('tgtLangs', 'fr');
  form.append('files', new Blob([docx(`${KNOWN} ${NEW}`)]), 'brief.docx');
  const res = await app.inject({
    method: 'POST',
    url: '/api/client/orders',
    headers: auth('client-token'),
    payload: form,
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { order: { id: number } }).order.id;
}

describe('the memory analysis route', () => {
  it('counts the uploads by band and pre-fills the pricing', async () => {
    linkMemory();
    const admin = await adminToken();
    const id = await placeOrder();
    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/orders/${id}/memory-analysis`,
      headers: auth(admin),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().suggested).toEqual({ byTarget: { fr: { exact: 9, no_match: 6 } } });
    const detail = (
      await app.inject({
        method: 'GET',
        url: `/api/admin/orders/${id}`,
        headers: auth(admin),
      })
    ).json();
    expect(detail).toMatchObject({ pricesByBand: true, hasClientMemory: true });
    expect(detail.memoryAnalysis.suggested).toEqual(res.json().suggested);
    expect(detail.priceBands[0]).toEqual({ band: 'exact', label: 'Exact match' });
  });

  it('is a 409 for a client with no memory, and a 404 for no order', async () => {
    const admin = await adminToken();
    const id = await placeOrder();
    const none = await app.inject({
      method: 'POST',
      url: `/api/admin/orders/${id}/memory-analysis`,
      headers: auth(admin),
    });
    expect(none.statusCode).toBe(409);
    const missing = await app.inject({
      method: 'POST',
      url: '/api/admin/orders/999/memory-analysis',
      headers: auth(admin),
    });
    expect(missing.statusCode).toBe(404);
  });

  it('is the admin’s alone', async () => {
    linkMemory();
    const id = await placeOrder();
    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/orders/${id}/memory-analysis`,
      headers: auth('client-token'),
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('pricing by band', () => {
  it('prices each band at its share of the rate and the quote shows them', async () => {
    const admin = await adminToken();
    const id = await placeOrder();
    const priced = await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${id}`,
      headers: auth(admin),
      payload: { bandWords: { fr: { exact: 9, no_match: 6 } } },
    });
    expect(priced.statusCode).toBe(200);
    // 9 x 0.2 x 25% + 6 x 0.2 = 0.45 + 1.2
    expect(priced.json()).toMatchObject({ wordCount: 15, price: 1.65 });
    const quote = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${id}/quote`,
      headers: auth(admin),
    });
    expect(quote.body).toContain('Exact match (25% of the rate)');
    expect(quote.body).toContain('New words');
  });

  it('refuses bands that do not split the words, or come with per-file counts', async () => {
    const admin = await adminToken();
    const id = await placeOrder();
    const patch = (payload: object) =>
      app.inject({
        method: 'PATCH',
        url: `/api/admin/orders/${id}`,
        headers: auth(admin),
        payload,
      });
    expect(
      (await patch({ wordCount: 20, bandWords: { fr: { exact: 9, no_match: 6 } } }))
        .statusCode,
    ).toBe(400);
    expect((await patch({ bandWords: { fr: { ice: 15 } } })).statusCode).toBe(400);
    expect(
      (await patch({ bandWords: { fr: { no_match: 15 } }, fileWordCounts: {} }))
        .statusCode,
    ).toBe(400);
  });

  it('shows the client the price, never the bands or the analysis', async () => {
    linkMemory();
    const admin = await adminToken();
    const id = await placeOrder();
    await app.inject({
      method: 'POST',
      url: `/api/admin/orders/${id}/memory-analysis`,
      headers: auth(admin),
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${id}`,
      headers: auth(admin),
      payload: { bandWords: { fr: { exact: 9, no_match: 6 } } },
    });
    const seen = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${id}`,
      headers: auth('client-token'),
    });
    expect(seen.statusCode).toBe(200);
    expect(seen.body).not.toMatch(/band|analysis|no_match/i);
  });
});

describe('a rate with band percentages', () => {
  it('is saved through the admin route and refused with a per-file minimum', async () => {
    const admin = await adminToken();
    const save = (payload: object) =>
      app.inject({
        method: 'POST',
        url: '/api/admin/rates',
        headers: auth(admin),
        payload,
      });
    const rate = { srcLang: 'en', tgtLang: 'de', ratePerWord: 0.1, minimumPrice: 10 };
    const saved = await save({ ...rate, bandPercents: { exact: 30, fuzzy_95_99: 60 } });
    expect(saved.statusCode).toBe(200);
    expect(
      (saved.json() as Array<{ tgtLang: string; bandPercents?: object }>).find(
        (r) => r.tgtLang === 'de',
      )?.bandPercents,
    ).toEqual({ exact: 30, fuzzy_95_99: 60 });
    expect(
      (await save({ ...rate, minWordsPerFile: 50, bandPercents: { exact: 30 } }))
        .statusCode,
    ).toBe(400);
    expect((await save({ ...rate, bandPercents: { no_match: 30 } })).statusCode).toBe(
      400,
    );
    expect((await save({ ...rate, bandPercents: { exact: 130 } })).statusCode).toBe(400);
  });
});
