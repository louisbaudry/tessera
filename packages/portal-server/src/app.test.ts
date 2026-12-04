/**
 * The portal API through Fastify's `inject` — no port, no browser: one
 * order from a client's submission to the admin's delivery and the
 * client's download, plus the two boundaries that make delivery safe to
 * expose (another client's order is a 404; an uploaded filename never
 * decides where bytes land).
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  addVariant,
  createAdminUser,
  createClient,
  createGlossary,
  createOrder,
  createTm,
  insertTerm,
  linkClientResource,
  listEvents,
  listOrderEvents,
  openPortalDb,
  setRate,
  setWordCountAndPrice,
  verifyAudit,
  writeBack,
  type Client,
} from '@cat-tool/db';
import { writeDocx } from '@cat-tool/core';
import { hashPassword } from '@cat-tool/portal-core';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { TenantPortalConfig } from './tenants.js';

let dir: string;
let config: TenantPortalConfig;
let app: FastifyInstance;
let ada: Client;
let other: Client;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-'));
  config = {
    port: 0,
    dbPath: join(dir, 'portal.sqlite'),
    storageRoot: join(dir, 'storage'),
    currency: 'USD',
    smtp: undefined,
  };
  const db = openPortalDb(config.dbPath);
  ada = createClient(db, 'Ada', 'ada@example.com', 'ada-token');
  other = createClient(db, 'Someone Else', 'other@example.com', 'other-token');
  createAdminUser(db, 'admin@example.com', hashPassword('admin-pw'));
  setRate(db, { srcLang: 'en', tgtLang: 'es', ratePerWord: 0.1, minimumPrice: 20 });
  db.close();
  app = await buildApp({ config, logger: false });
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function adminLogin(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/admin/login',
    payload: { email: 'admin@example.com', password: 'admin-pw' },
  });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { token: string }).token;
}

interface FileJson {
  id: number;
  filename: string;
  contentType: string;
  byteSize: number;
}

async function submitOrder(
  token: string,
  files: ReadonlyArray<{ name: string; body: string; type?: string }>,
) {
  const form = new FormData();
  form.append('srcLang', 'en');
  form.append('tgtLangs', 'es');
  form.append('notes', 'please');
  for (const f of files) {
    form.append('files', new Blob([f.body], { type: f.type ?? 'text/plain' }), f.name);
  }
  const res = await app.inject({
    method: 'POST',
    url: '/api/client/orders',
    headers: auth(token),
    payload: form,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { order: { id: number }; files: FileJson[] };
}

async function deliver(
  adminToken: string,
  orderId: number,
  files: ReadonlyArray<{ name: string; body: string; type?: string }>,
  markDelivered = false,
) {
  const form = new FormData();
  if (markDelivered) form.append('markDelivered', 'true');
  for (const f of files) {
    form.append('files', new Blob([f.body], { type: f.type ?? 'text/plain' }), f.name);
  }
  const res = await app.inject({
    method: 'POST',
    url: `/api/admin/orders/${orderId}/deliver`,
    headers: auth(adminToken),
    payload: form,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { order: { status: string }; deliveredFiles: FileJson[] };
}

/** Every file under the storage root, relative to it, sorted. */
function storedFiles(): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const entry of readdirSync(join(config.storageRoot, rel), {
      withFileTypes: true,
    })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(next);
      else out.push(next);
    }
  };
  if (existsSync(config.storageRoot)) walk('');
  return out.sort();
}

describe('one order, end to end', () => {
  it('goes from the client upload to the admin download to the delivered file the client fetches', async () => {
    const { order, files } = await submitOrder(ada.accessToken, [
      { name: 'brief.txt', body: 'hello world' },
    ]);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      filename: 'brief.txt',
      contentType: 'text/plain',
      byteSize: 11,
    });
    expect(files[0]).not.toHaveProperty('storagePath');

    // Intake's other half: the admin fetches the source without the volume.
    const admin = await adminLogin();
    const source = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${order.id}/source-files/${files[0]!.id}`,
      headers: auth(admin),
    });
    expect(source.statusCode, source.body).toBe(200);
    expect(source.body).toBe('hello world');
    expect(source.headers['content-type']).toBe('text/plain');
    expect(source.headers['content-length']).toBe('11');
    expect(source.headers['x-content-type-options']).toBe('nosniff');
    expect(source.headers['content-disposition']).toBe(
      `attachment; filename="brief.txt"; filename*=UTF-8''brief.txt`,
    );

    // Nothing to download yet on the client side.
    const before = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${order.id}`,
      headers: auth(ada.accessToken),
    });
    expect(before.statusCode).toBe(200);
    expect((before.json() as { deliveredFiles: FileJson[] }).deliveredFiles).toEqual([]);

    // Word count, approval, production, delivery — the manual v0 loop.
    const priced = await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${order.id}`,
      headers: auth(admin),
      payload: { wordCount: 2 },
    });
    expect(priced.statusCode, priced.body).toBe(200);
    expect((priced.json() as { price: number }).price).toBe(20);
    const approved = await app.inject({
      method: 'POST',
      url: `/api/client/orders/${order.id}/approve`,
      headers: auth(ada.accessToken),
      payload: { price: 20 },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    for (const status of ['in_progress']) {
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/admin/orders/${order.id}`,
        headers: auth(admin),
        payload: { status },
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    const delivered = await deliver(
      admin,
      order.id,
      [{ name: 'brief.es.txt', body: 'hola mundo' }],
      true,
    );
    expect(delivered.order.status).toBe('delivered');
    expect(delivered.deliveredFiles).toHaveLength(1);
    expect(delivered.deliveredFiles[0]).not.toHaveProperty('storagePath');

    // The delivery itself.
    const detail = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${order.id}`,
      headers: auth(ada.accessToken),
    });
    const { deliveredFiles, events } = detail.json() as {
      deliveredFiles: FileJson[];
      events: Array<{ toStatus: string }>;
    };
    expect(deliveredFiles.map((f) => f.filename)).toEqual(['brief.es.txt']);
    expect(events.map((e) => e.toStatus)).toEqual([
      'submitted',
      'approved',
      'in_progress',
      'delivered',
    ]);
    const download = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${order.id}/delivered-files/${deliveredFiles[0]!.id}`,
      headers: auth(ada.accessToken),
    });
    expect(download.statusCode, download.body).toBe(200);
    expect(download.body).toBe('hola mundo');
    expect(download.headers['content-disposition']).toBe(
      `attachment; filename="brief.es.txt"; filename*=UTF-8''brief.es.txt`,
    );

    // And the admin can re-fetch what was delivered.
    const again = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${order.id}/delivered-files/${deliveredFiles[0]!.id}`,
      headers: auth(admin),
    });
    expect(again.statusCode).toBe(200);
    expect(again.body).toBe('hola mundo');
  });
});

/** Reads the portal's two logs through a second connection, as an auditor would. */
function readLogs<T>(read: (db: ReturnType<typeof openPortalDb>) => T): T {
  const db = openPortalDb(config.dbPath);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('the audit trail (backlog #58)', () => {
  it('gives every transition its actor, and each download one event naming who took it', async () => {
    const { order, files } = await submitOrder(ada.accessToken, [
      { name: 'brief.txt', body: 'hello world' },
    ]);
    const admin = await adminLogin();
    const priced = await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${order.id}`,
      headers: auth(admin),
      payload: { wordCount: 2 },
    });
    expect(priced.statusCode, priced.body).toBe(200);
    const approved = await app.inject({
      method: 'POST',
      url: `/api/client/orders/${order.id}/approve`,
      headers: auth(ada.accessToken),
      payload: { price: 20 },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    const started = await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${order.id}`,
      headers: auth(admin),
      payload: { status: 'in_progress' },
    });
    expect(started.statusCode, started.body).toBe(200);
    const { deliveredFiles } = await deliver(
      admin,
      order.id,
      [{ name: 'brief.es.txt', body: 'hola mundo' }],
      true,
    );
    const deliveredId = deliveredFiles[0]!.id;
    const sourceId = files[0]!.id;

    const clientDownload = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${order.id}/delivered-files/${deliveredId}`,
      headers: auth(ada.accessToken),
    });
    expect(clientDownload.statusCode).toBe(200);
    const adminDownload = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${order.id}/source-files/${sourceId}`,
      headers: auth(admin),
    });
    expect(adminDownload.statusCode).toBe(200);
    // A refused download sends nothing, so it records nothing.
    const refused = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${order.id}/delivered-files/${deliveredId}`,
      headers: auth(other.accessToken),
    });
    expect(refused.statusCode).toBe(404);

    const logs = readLogs((db) => ({
      transitions: listOrderEvents(db, order.id).map((e) => [
        e.toStatus,
        e.actor,
        e.actorLabel,
      ]),
      events: (
        ['admin_user', 'translation_order', 'source_file', 'delivered_file'] as const
      ).flatMap((t) =>
        listEvents(db, { subjectType: t }).map((e) => ({
          action: e.action,
          actor: e.actor,
          label: e.actorLabel,
          subject: `${e.subjectType}:${e.subjectId}`,
          detail: e.detail === null ? null : (JSON.parse(e.detail) as unknown),
        })),
      ),
      verified: verifyAudit(db),
    }));

    const adminLabel = 'admin@example.com';
    expect(logs.transitions).toEqual([
      ['submitted', `client:${ada.id}`, null],
      ['approved', `client:${ada.id}`, null],
      ['in_progress', 'admin:1', adminLabel],
      ['delivered', 'admin:1', adminLabel],
    ]);
    expect(logs.events).toEqual([
      {
        action: 'auth.login',
        actor: 'admin:1',
        label: adminLabel,
        subject: 'admin_user:1',
        detail: null,
      },
      {
        action: 'order.priced',
        actor: 'admin:1',
        label: adminLabel,
        subject: `translation_order:${order.id}`,
        detail: { word_count: 2, price: 20 },
      },
      {
        action: 'file.downloaded',
        actor: 'admin:1',
        label: adminLabel,
        subject: `source_file:${sourceId}`,
        detail: { file_id: sourceId, name: 'brief.txt', sha256: sha256('hello world') },
      },
      {
        action: 'file.delivered',
        actor: 'admin:1',
        label: adminLabel,
        subject: `delivered_file:${deliveredId}`,
        detail: {
          order_id: order.id,
          name: 'brief.es.txt',
          sha256: sha256('hola mundo'),
        },
      },
      {
        action: 'file.downloaded',
        actor: `client:${ada.id}`,
        label: null,
        subject: `delivered_file:${deliveredId}`,
        detail: {
          file_id: deliveredId,
          name: 'brief.es.txt',
          sha256: sha256('hola mundo'),
        },
      },
    ]);
    expect(logs.verified).toEqual({ events: 5, brokenAt: null });
  });

  it('records a refused admin login as the gate, telling the reasons apart only in the log', async () => {
    for (const payload of [
      { email: 'admin@example.com', password: 'wrong' },
      { email: 'nobody@example.com', password: 'admin-pw' },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/api/admin/login', payload });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'invalid email or password' });
    }
    const events = readLogs((db) =>
      listEvents(db, { subjectType: 'admin_user' }).map((e) => [
        e.actor,
        e.subjectId,
        e.detail,
      ]),
    );
    expect(events).toEqual([
      ['system:login', '1', '{"reason":"wrong_password"}'],
      ['system:login', null, '{"reason":"unknown_email"}'],
    ]);
  });

  it('shows a client who acted on its order, never the admin behind the label', async () => {
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const admin = await adminLogin();
    await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${order.id}`,
      headers: auth(admin),
      payload: { status: 'cancelled' },
    });
    const res = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${order.id}`,
      headers: auth(ada.accessToken),
    });
    const { events } = res.json() as { events: Array<Record<string, unknown>> };
    expect(events.map((e) => e['actor'])).toEqual([`client:${ada.id}`, 'admin:1']);
    expect(events.every((e) => !('actorLabel' in e))).toBe(true);
  });
});

describe('who may download what', () => {
  it('answers another client, a stranger, and a file id from another order with 404 or 401', async () => {
    const admin = await adminLogin();
    const mine = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const theirs = await submitOrder(other.accessToken, [{ name: 'b.txt', body: 'b' }]);
    const mineDelivered = await deliver(admin, mine.order.id, [
      { name: 'a.es.txt', body: 'A' },
    ]);
    const theirsDelivered = await deliver(admin, theirs.order.id, [
      { name: 'b.es.txt', body: 'B' },
    ]);
    const mineFile = mineDelivered.deliveredFiles[0]!.id;
    const theirsFile = theirsDelivered.deliveredFiles[0]!.id;

    // Ada gets her own file...
    const ok = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${mine.order.id}/delivered-files/${mineFile}`,
      headers: auth(ada.accessToken),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('A');

    // ...and nobody else's — neither by order nor by mixing ids.
    const cases: Array<[string, string, number]> = [
      ['other client, their order', other.accessToken, 404],
      ['no token', '', 401],
      ['bogus token', 'nope', 401],
    ];
    for (const [label, token, status] of cases) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/client/orders/${mine.order.id}/delivered-files/${mineFile}`,
        headers: token ? auth(token) : {},
      });
      expect(res.statusCode, label).toBe(status);
    }
    const crossed = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${mine.order.id}/delivered-files/${theirsFile}`,
      headers: auth(ada.accessToken),
    });
    expect(crossed.statusCode, 'own order, other order\u2019s file id').toBe(404);

    // Same on the admin side: a file id has to belong to the order named.
    const adminCrossed = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${mine.order.id}/source-files/${theirs.files[0]!.id}`,
      headers: auth(admin),
    });
    expect(adminCrossed.statusCode).toBe(404);
    const noAdmin = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${mine.order.id}/source-files/${mine.files[0]!.id}`,
      headers: auth(ada.accessToken),
    });
    expect(noAdmin.statusCode).toBe(401);
  });
});

describe('where uploaded bytes land', () => {
  it('never builds a path from the uploaded filename, and serves the file under its leaf name', async () => {
    const { order, files } = await submitOrder(ada.accessToken, [
      { name: '../../escape.txt', body: 'out?' },
      // (A quote in the name is covered by storage.test.ts — the WHATWG
      // FormData serializer percent-encodes it before the route sees it.)
      { name: 'C:\\Users\\ada\\r\u00e9sum\u00e9 (v2).txt', body: 'windows' },
      { name: 'plain.txt', body: 'plain' },
    ]);
    expect(files.map((f) => f.filename)).toEqual([
      'escape.txt',
      'r\u00e9sum\u00e9 (v2).txt',
      'plain.txt',
    ]);

    // Every byte is under orders/<id>/source/<minted name>: nothing
    // escaped the root, and no on-disk name is the client's.
    const stored = storedFiles();
    expect(stored).toHaveLength(3);
    for (const rel of stored) {
      expect(rel).toMatch(new RegExp(`^orders/${order.id}/source/[0-9a-f-]{36}$`, 'u'));
    }
    expect(existsSync(join(dir, 'escape.txt'))).toBe(false);
    expect(existsSync(join(config.storageRoot, 'escape.txt'))).toBe(false);

    const admin = await adminLogin();
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${order.id}/source-files/${files[1]!.id}`,
      headers: auth(admin),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('windows');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="r_sum_ (v2).txt"; filename*=UTF-8''r%C3%A9sum%C3%A9%20(v2).txt`,
    );
  });

  it('reports a file whose bytes are gone as a server error, not a 404', async () => {
    const { order, files } = await submitOrder(ada.accessToken, [
      { name: 'a.txt', body: 'a' },
    ]);
    rmSync(config.storageRoot, { recursive: true, force: true });
    const admin = await adminLogin();
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${order.id}/source-files/${files[0]!.id}`,
      headers: auth(admin),
    });
    expect(res.statusCode).toBe(500);
  });
});

describe('pricing and approval (backlog #63)', () => {
  const approve = (orderId: number, payload?: object) =>
    app.inject({
      method: 'POST',
      url: `/api/client/orders/${orderId}/approve`,
      headers: auth(ada.accessToken),
      ...(payload ? { payload } : {}),
    });
  const patch = (admin: string, orderId: number, payload: object) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${orderId}`,
      headers: auth(admin),
      payload,
    });

  it('refuses to approve an unpriced order through either route', async () => {
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const admin = await adminLogin();
    expect((await approve(order.id, { price: 0 })).statusCode).toBe(409);
    const byAdmin = await patch(admin, order.id, { status: 'approved' });
    expect(byAdmin.statusCode, byAdmin.body).toBe(409);
    expect(byAdmin.json()).toEqual({
      error: 'cannot approve an order that has no price yet',
    });
  });

  it('binds the approval to the price the client saw', async () => {
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const admin = await adminLogin();
    await patch(admin, order.id, { wordCount: 2 });
    expect((await approve(order.id)).statusCode).toBe(400);

    // Re-priced after the client's page loaded: the old price is refused.
    const repriced = await patch(admin, order.id, { wordCount: 1000 });
    const price = (repriced.json() as { price: number }).price;
    expect(price).not.toBe(20);
    const stale = await approve(order.id, { price: 20 });
    expect(stale.statusCode, stale.body).toBe(409);
    const fresh = await approve(order.id, { price });
    expect(fresh.statusCode, fresh.body).toBe(200);

    // Approved: the price is settled.
    const again = await patch(admin, order.id, { wordCount: 2 });
    expect(again.statusCode, again.body).toBe(409);
    const events = readLogs((db) =>
      listEvents(db, {
        subjectType: 'translation_order',
        subjectId: String(order.id),
      }).map((e) => [e.action, e.actor]),
    );
    expect(events).toEqual([
      ['order.priced', 'admin:1'],
      ['order.priced', 'admin:1'],
    ]);
  });
});

describe('the advisory word count (backlog #62)', () => {
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const bytes = (s: string) => new TextEncoder().encode(s);
  const docxOf = (text: string) =>
    writeDocx({
      parts: [
        { name: '[Content_Types].xml', data: bytes('<Types/>') },
        {
          name: 'word/document.xml',
          data: bytes(
            `<w:document ${NS}><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
          ),
        },
      ],
    });

  interface Upload {
    name: string;
    body: Uint8Array;
    /** What the client claims. The count must not read it. */
    type?: string;
  }

  async function submit(files: Upload[]) {
    const form = new FormData();
    form.append('srcLang', 'en');
    form.append('tgtLangs', 'es');
    for (const f of files) {
      form.append(
        'files',
        new Blob([new Uint8Array(f.body)], {
          type: f.type ?? 'application/octet-stream',
        }),
        f.name,
      );
    }
    const res = await app.inject({
      method: 'POST',
      url: '/api/client/orders',
      headers: auth(ada.accessToken),
      payload: form,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { order: { id: number }; files: Array<Record<string, unknown>> };
  }

  const adminOrder = async (admin: string, id: number) =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/admin/orders/${id}`,
        headers: auth(admin),
      })
    ).json() as {
      order: { wordCount: number | null; price: number | null };
      sourceFiles: Array<{ filename: string; wordCount: number | null }>;
      suggestedWordCount: number | null;
    };

  it('counts a DOCX and a .txt, pre-fills the sum for the admin, and one confirm prices', async () => {
    const { order } = await submit([
      { name: 'a.docx', body: docxOf('five words in this file'), type: 'text/plain' },
      { name: 'b.txt', body: bytes('three more words'), type: 'application/pdf' },
    ]);
    const admin = await adminLogin();
    const seen = await adminOrder(admin, order.id);
    expect(seen.sourceFiles.map((f) => f.wordCount)).toEqual([5, 3]);
    expect(seen.suggestedWordCount).toBe(8);
    // Advice only: nothing is priced until the admin confirms.
    expect(seen.order).toMatchObject({ wordCount: null, price: null });

    const priced = await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${order.id}`,
      headers: auth(admin),
      payload: { wordCount: seen.suggestedWordCount },
    });
    expect(priced.statusCode, priced.body).toBe(200);
    expect(await adminOrder(admin, order.id)).toMatchObject({
      order: { wordCount: 8, price: 20 },
    });
  });

  it('keeps every per-file count off the client API', async () => {
    const { order, files } = await submit([{ name: 'a.txt', body: bytes('one two') }]);
    expect(files[0]).not.toHaveProperty('wordCount');
    expect(files[0]).not.toHaveProperty('storagePath');

    const res = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${order.id}`,
      headers: auth(ada.accessToken),
    });
    const json = res.json() as {
      order: { wordCount: number | null };
      sourceFiles: object[];
    };
    expect(json.order.wordCount).toBeNull();
    expect(json.sourceFiles[0]).not.toHaveProperty('wordCount');
    expect(res.body).not.toContain('suggestedWordCount');
  });

  it('submits successfully with a null count for what cannot be counted', async () => {
    const utf16 = (s: string, bom: boolean) => {
      const out = new Uint8Array((s.length + (bom ? 1 : 0)) * 2);
      let o = 0;
      if (bom) {
        out[o++] = 0xff;
        out[o++] = 0xfe;
      }
      for (const ch of s) {
        out[o++] = ch.charCodeAt(0);
        out[o++] = 0;
      }
      return out;
    };
    const cases: Upload[] = [
      { name: 'bad.docx', body: docxOf('has &#x110000; in it') },
      { name: 'not-a-zip.docx', body: bytes('plain text posing as a docx') },
      { name: 'deck.pptx', body: docxOf('a deck') },
      { name: 'sheet.xlsx', body: docxOf('a sheet') },
      { name: 'doc.pdf', body: bytes('%PDF-1.4') },
      { name: 'bom.txt', body: utf16('two words', true) },
      { name: 'nobom.txt', body: utf16('two words', false) },
    ];
    const { order } = await submit(cases);
    const admin = await adminLogin();
    const seen = await adminOrder(admin, order.id);
    expect(seen.sourceFiles.map((f) => [f.filename, f.wordCount])).toEqual(
      cases.map((c) => [c.name, null]),
    );
    expect(seen.suggestedWordCount).toBeNull();
  });

  it('suggests nothing when one file among several has no count', async () => {
    const { order } = await submit([
      { name: 'a.txt', body: bytes('one two') },
      { name: 'deck.pptx', body: bytes('x') },
    ]);
    const seen = await adminOrder(await adminLogin(), order.id);
    expect(seen.sourceFiles.map((f) => f.wordCount)).toEqual([2, null]);
    expect(seen.suggestedWordCount).toBeNull();
  });
});

describe('an update order, priced on what changed (backlog #163)', () => {
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const bytes = (s: string) => new TextEncoder().encode(s);
  const docxOf = (...sentences: string[]) =>
    writeDocx({
      parts: [
        { name: '[Content_Types].xml', data: bytes('<Types/>') },
        {
          name: 'word/document.xml',
          data: bytes(
            `<w:document ${NS}><w:body>${sentences
              .map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`)
              .join('')}</w:body></w:document>`,
          ),
        },
      ],
    });

  const V1 = docxOf(
    'The first paragraph stays as it is.',
    'The second paragraph is old.',
  );
  // The first paragraph (7 words) is unchanged; the second is rewritten (5 words).
  const V2 = docxOf('The first paragraph stays as it is.', 'The second one is new.');

  async function submit(
    token: string,
    files: Array<{ name: string; body: Uint8Array }>,
    updateOf?: string,
  ) {
    const form = new FormData();
    form.append('srcLang', 'en');
    form.append('tgtLangs', 'es');
    if (updateOf !== undefined) form.append('updateOf', updateOf);
    for (const f of files) {
      form.append('files', new Blob([new Uint8Array(f.body)]), f.name);
    }
    return app.inject({
      method: 'POST',
      url: '/api/client/orders',
      headers: auth(token),
      payload: form,
    });
  }

  /** An order taken the whole way to `delivered`, as the admin and client would. */
  async function deliveredOrder(files: Array<{ name: string; body: Uint8Array }>) {
    const res = await submit(ada.accessToken, files);
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { order: { id: number } }).order.id;
    const admin = await adminLogin();
    const patch = (payload: object) =>
      app.inject({
        method: 'PATCH',
        url: `/api/admin/orders/${id}`,
        headers: auth(admin),
        payload,
      });
    expect((await patch({ wordCount: 11 })).statusCode).toBe(200);
    const approved = await app.inject({
      method: 'POST',
      url: `/api/client/orders/${id}/approve`,
      headers: auth(ada.accessToken),
      payload: { price: 20 },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    expect((await patch({ status: 'in_progress' })).statusCode).toBe(200);
    await deliver(admin, id, [{ name: 'out.txt', body: 'x' }], true);
    return id;
  }

  const adminOrder = async (id: number) =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/admin/orders/${id}`,
        headers: auth(await adminLogin()),
      })
    ).json() as {
      order: { previousOrderId: number | null };
      sourceFiles: Array<{
        filename: string;
        wordCount: number | null;
        changedWordCount: number | null;
        comparedToFileId: number | null;
      }>;
      suggestedWordCount: number | null;
    };

  it('suggests the changed words, from the file with the same name in the delivered order', async () => {
    const first = await deliveredOrder([{ name: 'Report.docx', body: V1 }]);
    const res = await submit(
      ada.accessToken,
      [{ name: 'report.docx', body: V2 }],
      String(first),
    );
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { order: { id: number } }).order.id;

    const seen = await adminOrder(id);
    expect(seen.order.previousOrderId).toBe(first);
    expect(seen.sourceFiles[0]).toMatchObject({ wordCount: 12, changedWordCount: 5 });
    expect(seen.sourceFiles[0]!.comparedToFileId).not.toBeNull();
    // 5 changed words of 12: the admin is shown the 5, to confirm.
    expect(seen.suggestedWordCount).toBe(5);
  });

  it('quotes a file the delivered order did not have in full, and one it cannot compare too', async () => {
    const first = await deliveredOrder([{ name: 'report.docx', body: V1 }]);
    const res = await submit(
      ada.accessToken,
      [
        { name: 'report.docx', body: V2 },
        { name: 'annex.docx', body: docxOf('A brand new annex of six words.') },
        { name: 'notes.txt', body: bytes('three plain words') },
      ],
      String(first),
    );
    const id = (res.json() as { order: { id: number } }).order.id;
    const seen = await adminOrder(id);
    expect(
      seen.sourceFiles.map((f) => [f.filename, f.wordCount, f.changedWordCount]),
    ).toEqual([
      ['report.docx', 12, 5],
      ['annex.docx', 7, 7],
      ['notes.txt', 3, 3],
    ]);
    expect(seen.suggestedWordCount).toBe(15);
  });

  it('is an ordinary order, priced on its whole count, without updateOf', async () => {
    await deliveredOrder([{ name: 'report.docx', body: V1 }]);
    const res = await submit(ada.accessToken, [{ name: 'report.docx', body: V2 }]);
    const id = (res.json() as { order: { id: number } }).order.id;
    const seen = await adminOrder(id);
    expect(seen.order.previousOrderId).toBeNull();
    expect(seen.sourceFiles[0]).toMatchObject({
      changedWordCount: null,
      comparedToFileId: null,
    });
    expect(seen.suggestedWordCount).toBe(12);
  });

  it("refuses an order that is missing, someone else's, or not delivered, with one message", async () => {
    const mine = await deliveredOrder([{ name: 'report.docx', body: V1 }]);
    const undelivered = (
      (await submit(ada.accessToken, [{ name: 'draft.docx', body: V1 }])).json() as {
        order: { id: number };
      }
    ).order.id;
    const theirs = await submit(
      other.accessToken,
      [{ name: 'report.docx', body: V1 }],
      String(mine),
    );
    const missing = await submit(
      ada.accessToken,
      [{ name: 'report.docx', body: V2 }],
      '9999',
    );
    const junk = await submit(
      ada.accessToken,
      [{ name: 'report.docx', body: V2 }],
      'one',
    );
    const early = await submit(
      ada.accessToken,
      [{ name: 'report.docx', body: V2 }],
      String(undelivered),
    );
    for (const res of [theirs, missing, junk]) {
      expect(res.statusCode, res.body).toBe(400);
    }
    expect(theirs.json()).toEqual(missing.json());
    expect(theirs.json()).toEqual(junk.json());
    expect(early.statusCode).toBe(400);
    expect(early.body).toMatch(/delivered/);
    // None of them left an order behind.
    const count = (
      (
        await app.inject({
          method: 'GET',
          url: '/api/client/orders',
          headers: auth(ada.accessToken),
        })
      ).json() as unknown[]
    ).length;
    expect(count).toBe(2);
  });

  it('keeps the comparison off the client API', async () => {
    const first = await deliveredOrder([{ name: 'report.docx', body: V1 }]);
    const res = await submit(
      ada.accessToken,
      [{ name: 'report.docx', body: V2 }],
      String(first),
    );
    const id = (res.json() as { order: { id: number } }).order.id;
    expect(res.body).not.toContain('changedWordCount');
    expect(res.body).not.toContain('comparedToFileId');
    const seen = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${id}`,
      headers: auth(ada.accessToken),
    });
    expect(seen.body).not.toContain('changedWordCount');
    expect(seen.body).not.toContain('comparedToFileId');
    expect(seen.body).not.toContain('suggestedWordCount');
    expect(
      (seen.json() as { order: { previousOrderId: number } }).order.previousOrderId,
    ).toBe(first);
  });

  it('chains: an update of an update compares with the latest version', async () => {
    const first = await deliveredOrder([{ name: 'report.docx', body: V1 }]);
    const secondRes = await submit(
      ada.accessToken,
      [{ name: 'report.docx', body: V2 }],
      String(first),
    );
    const second = (secondRes.json() as { order: { id: number } }).order.id;
    // Taken to delivered by hand: the helper above submits a fresh order.
    const admin = await adminLogin();
    const patch = (payload: object) =>
      app.inject({
        method: 'PATCH',
        url: `/api/admin/orders/${second}`,
        headers: auth(admin),
        payload,
      });
    await patch({ wordCount: 5 });
    await app.inject({
      method: 'POST',
      url: `/api/client/orders/${second}/approve`,
      headers: auth(ada.accessToken),
      payload: { price: 20 },
    });
    await patch({ status: 'in_progress' });
    await deliver(admin, second, [{ name: 'out.txt', body: 'x' }], true);

    // V2 again is no change against V2, though it is all changed against V1.
    const third = await submit(
      ada.accessToken,
      [{ name: 'report.docx', body: V2 }],
      String(second),
    );
    const id = (third.json() as { order: { id: number } }).order.id;
    expect((await adminOrder(id)).suggestedWordCount).toBe(0);
  });
});

describe('a client takes their own memory and glossary (backlog #162)', () => {
  const OPERATOR = { actor: { kind: 'system', name: 'test' }, label: null } as const;

  /** A memory file holding one unit, linked to `client` through a second handle on the portal file. */
  function linkMemory(
    client: Client,
    name: string,
    source: string,
    target: string,
  ): string {
    const path = join(dir, `${name}.ctm`);
    const tm = createTm(path, { name, generator: 'test' });
    writeBack(tm, {
      source: { lang: 'en', tokens: [{ t: 'text', v: source }] },
      target: { lang: 'es', tokens: [{ t: 'text', v: target }] },
    });
    tm.close();
    const portal = openPortalDb(config.dbPath);
    linkClientResource(portal, {
      actor: OPERATOR,
      clientId: client.id,
      kind: 'tm',
      path,
    });
    portal.close();
    return path;
  }

  function linkGlossary(client: Client, name: string, term: string): void {
    const path = join(dir, `${name}.ctg`);
    const g = createGlossary(path, { name, generator: 'test' });
    addVariant(g, { termId: insertTerm(g).id, lang: 'en', text: term });
    g.close();
    const portal = openPortalDb(config.dbPath);
    linkClientResource(portal, {
      actor: OPERATOR,
      clientId: client.id,
      kind: 'glossary',
      path,
    });
    portal.close();
  }

  const list = (token: string) =>
    app.inject({ method: 'GET', url: '/api/client/resources', headers: auth(token) });
  const take = (token: string, kind: string) =>
    app.inject({
      method: 'GET',
      url: `/api/client/resources/${kind}/export`,
      headers: auth(token),
    });

  it('needs the client link, and shows nothing until something is linked', async () => {
    expect(
      (await app.inject({ method: 'GET', url: '/api/client/resources' })).statusCode,
    ).toBe(401);
    expect((await list('ada-token')).json()).toEqual([]);
    expect((await take('ada-token', 'tm')).statusCode).toBe(404);
  });

  it('lists names without paths, and downloads the memory as TMX with an audit event', async () => {
    const path = linkMemory(ada, 'ada-memory', 'Save', 'Guardar');
    linkGlossary(ada, 'ada-terms', 'invoice');

    const seen = await list('ada-token');
    expect(seen.json()).toEqual([
      { kind: 'tm', name: 'ada-memory', filename: 'ada-memory.tmx' },
      { kind: 'glossary', name: 'ada-terms', filename: 'ada-terms.csv' },
    ]);
    expect(seen.body).not.toContain(path);

    const tmx = await take('ada-token', 'tm');
    expect(tmx.statusCode, tmx.body).toBe(200);
    expect(tmx.headers['content-type']).toContain('application/xml');
    expect(tmx.headers['content-disposition']).toContain('attachment');
    expect(tmx.headers['x-content-type-options']).toBe('nosniff');
    expect(tmx.body).toContain('Guardar');

    const csv = await take('ada-token', 'glossary');
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('1,en,invoice,preferred');

    const db = openPortalDb(config.dbPath);
    const events = listEvents(db, { subjectType: 'client_resource' }).filter(
      (e) => e.action === 'resource.exported',
    );
    expect(events.map((e) => e.actor)).toEqual([`client:${ada.id}`, `client:${ada.id}`]);
    expect(events[0]!.actorLabel).toBeNull();
    expect(JSON.parse(events[0]!.detail as string)).toEqual({
      client_id: ada.id,
      kind: 'tm',
      count: 1,
      sha256: createHash('sha256').update(tmx.rawPayload).digest('hex'),
    });
    expect(verifyAudit(db).brokenAt).toBeNull();
    db.close();
  });

  it("never gives one client another's file, or the memory it was not linked to", async () => {
    linkMemory(ada, 'ada-memory', 'ADA-SOURCE', 'ADA-TARGET');
    linkMemory(other, 'other-memory', 'OTHER-SOURCE', 'OTHER-TARGET');
    // A base memory that nobody linked.
    const base = createTm(join(dir, 'base.ctm'), { name: 'base', generator: 'test' });
    writeBack(base, {
      source: { lang: 'en', tokens: [{ t: 'text', v: 'BASE-SOURCE' }] },
      target: { lang: 'es', tokens: [{ t: 'text', v: 'BASE-TARGET' }] },
    });
    base.close();

    const mine = (await take('ada-token', 'tm')).body;
    const theirs = (await take('other-token', 'tm')).body;
    expect(mine).toContain('ADA-TARGET');
    expect(mine).not.toMatch(/OTHER-|BASE-/);
    expect(theirs).toContain('OTHER-TARGET');
    expect(theirs).not.toMatch(/ADA-|BASE-/);
    // Ada has no glossary linked: Other's is not hers, and an unknown kind is the same answer.
    linkGlossary(other, 'other-terms', 'OTHER-TERM');
    expect((await take('ada-token', 'glossary')).statusCode).toBe(404);
    expect((await take('ada-token', 'passwd')).statusCode).toBe(404);
  });

  it('says so, and logs nothing, when the linked file cannot be read', async () => {
    const path = linkMemory(ada, 'ada-memory', 'Save', 'Guardar');
    rmSync(path);
    const res = await take('ada-token', 'tm');
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain(path);
    const db = openPortalDb(config.dbPath);
    expect(
      listEvents(db, { subjectType: 'client_resource' }).filter(
        (e) => e.action === 'resource.exported',
      ),
    ).toEqual([]);
    db.close();
  });
});

describe('a minimum per file (portal-v0-spec.md §4b; idea #222)', () => {
  // en -> de: 0.10 a word, no floor, a file counts as at least 250 words.
  // en -> es (the shared fixture rate) has no per-file minimum.
  const rate = {
    srcLang: 'en',
    tgtLang: 'de',
    ratePerWord: 0.1,
    minimumPrice: 0,
    minWordsPerFile: 250,
  };

  async function submitTo(tgtLangs: string[], names: string[]) {
    const form = new FormData();
    form.append('srcLang', 'en');
    for (const tgt of tgtLangs) form.append('tgtLangs', tgt);
    for (const name of names) {
      form.append('files', new Blob(['one two three'], { type: 'text/plain' }), name);
    }
    const res = await app.inject({
      method: 'POST',
      url: '/api/client/orders',
      headers: auth(ada.accessToken),
      payload: form,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { order: { id: number }; files: FileJson[] };
  }

  const setPerFileRate = async (admin: string, body: object = rate) =>
    app.inject({
      method: 'POST',
      url: '/api/admin/rates',
      headers: auth(admin),
      payload: body,
    });

  const patch = (admin: string, orderId: number, payload: object) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${orderId}`,
      headers: auth(admin),
      payload,
    });

  const getOrder = async (admin: string, id: number) =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/admin/orders/${id}`,
        headers: auth(admin),
      })
    ).json() as {
      order: { wordCount: number | null; price: number | null };
      sourceFiles: Array<{ id: number; confirmedWordCount: number | null }>;
      needsFileWordCounts: boolean;
      suggestedFileWordCounts: Record<string, number | null>;
    };

  const countsFor = (files: FileJson[], ...words: number[]) =>
    Object.fromEntries(files.map((f, i) => [String(f.id), words[i]]));

  it('stores and lists the setting, and refuses one that is not a whole number', async () => {
    const admin = await adminLogin();
    const saved = await setPerFileRate(admin);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(
      (saved.json() as Array<{ tgtLang: string; minWordsPerFile: number }>).map((r) => [
        r.tgtLang,
        r.minWordsPerFile,
      ]),
    ).toEqual([
      ['de', 250],
      ['es', 0],
    ]);
    for (const bad of [-1, 1.5, '250', null]) {
      const res = await setPerFileRate(admin, { ...rate, minWordsPerFile: bad });
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    // The rejected writes left the rate as it was.
    const rates = (
      await app.inject({ method: 'GET', url: '/api/admin/rates', headers: auth(admin) })
    ).json() as Array<{ tgtLang: string; minWordsPerFile: number }>;
    expect(rates.find((r) => r.tgtLang === 'de')?.minWordsPerFile).toBe(250);
  });

  it('asks the admin for a count per file, and pre-fills them from the uploads', async () => {
    const admin = await adminLogin();
    await setPerFileRate(admin);
    const { order, files } = await submitTo(['de'], ['a.txt', 'b.txt']);
    const seen = await getOrder(admin, order.id);
    expect(seen.needsFileWordCounts).toBe(true);
    expect(seen.suggestedFileWordCounts).toEqual({
      [files[0]!.id]: 3,
      [files[1]!.id]: 3,
    });
    // An order that names no such pair keeps the single total.
    const plain = await submitTo(['es'], ['a.txt']);
    expect((await getOrder(admin, plain.order.id)).needsFileWordCounts).toBe(false);
  });

  it('refuses a single total for such an order, and prices nothing', async () => {
    const admin = await adminLogin();
    await setPerFileRate(admin);
    const { order } = await submitTo(['de'], ['a.txt']);
    const res = await patch(admin, order.id, { wordCount: 90 });
    expect(res.statusCode, res.body).toBe(422);
    expect((res.json() as { error: string }).error).toMatch(/for each file/);
    expect((await getOrder(admin, order.id)).order).toMatchObject({
      wordCount: null,
      price: null,
    });
  });

  it('prices each file at the minimum, stores the actual words, and tells the client only the price', async () => {
    const admin = await adminLogin();
    await setPerFileRate(admin);
    const { order, files } = await submitTo(['de'], ['a.txt', 'b.txt', 'c.txt']);
    const res = await patch(admin, order.id, {
      fileWordCounts: countsFor(files, 90, 90, 90),
    });
    expect(res.statusCode, res.body).toBe(200);
    // Three 90-word files bill 3 x 250 words at 0.10, not 270 words.
    expect(res.json()).toMatchObject({ wordCount: 270 });
    expect((res.json() as { price: number }).price).toBeCloseTo(75);
    const seen = await getOrder(admin, order.id);
    expect(seen.sourceFiles.map((f) => f.confirmedWordCount)).toEqual([90, 90, 90]);

    // The same files priced as one total would have been far cheaper: this is
    // the gap the setting closes.
    expect(270 * 0.1).toBeLessThan(75);

    // The client sees the price and the actual words, never a per-file figure.
    const client = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${order.id}`,
      headers: auth(ada.accessToken),
    });
    const json = client.json() as {
      order: { price: number };
      sourceFiles: object[];
    };
    expect(json.order.price).toBeCloseTo(75);
    for (const file of json.sourceFiles) {
      expect(file).not.toHaveProperty('confirmedWordCount');
      expect(file).not.toHaveProperty('wordCount');
    }
    expect(client.body).not.toContain('confirmedWordCount');
    expect(client.body).not.toContain('suggestedFileWordCounts');
  });

  it('prices a mixed order: the per-file pair by file, the other by the total', async () => {
    const admin = await adminLogin();
    await setPerFileRate(admin);
    const { order, files } = await submitTo(['de', 'es'], ['a.txt', 'b.txt']);
    const res = await patch(admin, order.id, {
      fileWordCounts: countsFor(files, 90, 400),
    });
    expect(res.statusCode, res.body).toBe(200);
    // de: (250 + 400) x 0.10 = 65. es: 490 x 0.10 = 49, above its floor of 20.
    expect((res.json() as { price: number }).price).toBeCloseTo(114);
  });

  it('refuses counts that miss a file, name another order’s, or are not whole numbers', async () => {
    const admin = await adminLogin();
    await setPerFileRate(admin);
    const { order, files } = await submitTo(['de'], ['a.txt', 'b.txt']);
    const elsewhere = await submitTo(['de'], ['c.txt']);
    const bad: unknown[] = [
      { [files[0]!.id]: 90 },
      { ...countsFor(files, 90, 90), [elsewhere.files[0]!.id]: 10 },
      { [files[0]!.id]: 90, [elsewhere.files[0]!.id]: 10 },
      countsFor(files, -1, 90),
      countsFor(files, 1.5, 90),
      countsFor(files, 90, '90' as unknown as number),
      { [files[0]!.id]: 90, [files[1]!.id]: 90, nope: 1 },
      [90, 90],
      null,
      'a',
    ];
    for (const fileWordCounts of bad) {
      const res = await patch(admin, order.id, { fileWordCounts });
      expect(res.statusCode, JSON.stringify(fileWordCounts)).toBe(400);
    }
    expect((await getOrder(admin, order.id)).order).toMatchObject({ price: null });
    expect((await getOrder(admin, elsewhere.order.id)).sourceFiles[0]).toMatchObject({
      confirmedWordCount: null,
    });
    // A total sent beside the counts must be their sum.
    const clash = await patch(admin, order.id, {
      wordCount: 5,
      fileWordCounts: countsFor(files, 90, 90),
    });
    expect(clash.statusCode, clash.body).toBe(400);
  });

  it('applies a later rate edit to new orders only: an approved price stands', async () => {
    const admin = await adminLogin();
    await setPerFileRate(admin);
    const { order, files } = await submitTo(['de'], ['a.txt']);
    const priced = await patch(admin, order.id, { fileWordCounts: countsFor(files, 90) });
    const price = (priced.json() as { price: number }).price;
    expect(price).toBeCloseTo(25);
    const approved = await app.inject({
      method: 'POST',
      url: `/api/client/orders/${order.id}/approve`,
      headers: auth(ada.accessToken),
      payload: { price },
    });
    expect(approved.statusCode, approved.body).toBe(200);

    // The minimum is raised, and the same counts are sent again: a 409, and the
    // stored counts and price are untouched.
    await setPerFileRate(admin, { ...rate, minWordsPerFile: 1000 });
    const again = await patch(admin, order.id, { fileWordCounts: countsFor(files, 90) });
    expect(again.statusCode, again.body).toBe(409);
    const seen = await getOrder(admin, order.id);
    expect(seen.order.price).toBeCloseTo(25);
    expect(seen.sourceFiles[0]).toMatchObject({ confirmedWordCount: 90 });

    // A new order is priced at the new minimum.
    const next = await submitTo(['de'], ['a.txt']);
    const res = await patch(admin, next.order.id, {
      fileWordCounts: countsFor(next.files, 90),
    });
    expect((res.json() as { price: number }).price).toBeCloseTo(100);
  });

  it('records the counts in order.priced', async () => {
    const admin = await adminLogin();
    await setPerFileRate(admin);
    const { order, files } = await submitTo(['de'], ['a.txt', 'b.txt']);
    await patch(admin, order.id, { fileWordCounts: countsFor(files, 90, 400) });
    const details = readLogs((db) =>
      listEvents(db, {
        subjectType: 'translation_order',
        subjectId: String(order.id),
      }).map((e) => [e.action, e.detail]),
    );
    expect(details).toEqual([
      [
        'order.priced',
        JSON.stringify({
          word_count: 490,
          price: 65,
          files: { [files[0]!.id]: 90, [files[1]!.id]: 400 },
        }),
      ],
    ]);
  });

  describe('the client’s estimate', () => {
    const estimate = (payload: object) =>
      app.inject({
        method: 'POST',
        url: '/api/client/estimate',
        headers: auth(ada.accessToken),
        payload,
      });

    it('stays pending rather than read a total as one file', async () => {
      await setPerFileRate(await adminLogin());
      const res = await estimate({ srcLang: 'en', tgtLangs: ['de'], wordCount: 300 });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ pending: true });
    });

    it('prices counts given per file, and a total for a pair without the setting', async () => {
      await setPerFileRate(await adminLogin());
      const perFile = await estimate({
        srcLang: 'en',
        tgtLangs: ['de'],
        fileWordCounts: [90, 400],
      });
      expect(perFile.statusCode, perFile.body).toBe(200);
      expect(perFile.json()).toMatchObject({ pending: false });
      expect((perFile.json() as { total: number }).total).toBeCloseTo(65);
      const total = await estimate({ srcLang: 'en', tgtLangs: ['es'], wordCount: 300 });
      expect((total.json() as { total: number }).total).toBeCloseTo(30);
    });

    it('rejects counts that are not a list of non-negative numbers', async () => {
      await setPerFileRate(await adminLogin());
      for (const fileWordCounts of [[-1], ['a'], 5, {}, [null]]) {
        const res = await estimate({ srcLang: 'en', tgtLangs: ['de'], fileWordCounts });
        expect(res.statusCode, JSON.stringify(fileWordCounts)).toBe(400);
      }
    });
  });
});

describe('the admin creates clients and rates (portal-v0-spec.md §9b; issue #328)', () => {
  const post = (admin: string, url: string, payload: unknown) =>
    app.inject({ method: 'POST', url, headers: auth(admin), payload: payload as object });

  it('makes a client whose token reads them back, and lists it', async () => {
    const admin = await adminLogin();
    const made = await post(admin, '/api/admin/clients', {
      name: '  New Org  ',
      email: ' new@example.com ',
    });
    expect(made.statusCode, made.body).toBe(200);
    const client = made.json() as {
      id: number;
      name: string;
      email: string;
      accessToken: string;
    };
    expect(client).toMatchObject({ name: 'New Org', email: 'new@example.com' });
    expect(client.accessToken.length).toBeGreaterThanOrEqual(20);
    const me = await app.inject({
      method: 'GET',
      url: '/api/client/me',
      headers: auth(client.accessToken),
    });
    expect(me.json()).toMatchObject({ name: 'New Org' });
    const list = (
      await app.inject({ method: 'GET', url: '/api/admin/clients', headers: auth(admin) })
    ).json() as Array<{ id: number }>;
    expect(list.map((c) => c.id)).toContain(client.id);
  });

  it('refuses a bad client with a message, and a repeated address with a 409, not a 500', async () => {
    const admin = await adminLogin();
    for (const bad of [
      {},
      { name: 'x' },
      { name: 'x', email: 'nobody' },
      { email: 'a@b.co' },
    ]) {
      const res = await post(admin, '/api/admin/clients', bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json()).toHaveProperty('error');
    }
    const first = await post(admin, '/api/admin/clients', {
      name: 'A',
      email: 'dup@example.com',
    });
    expect(first.statusCode).toBe(200);
    const again = await post(admin, '/api/admin/clients', {
      name: 'B',
      email: 'dup@example.com',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: expect.stringMatching(/already exists/) });
  });

  it('saves a rate, updates the same pair, and refuses a malformed one without writing', async () => {
    const admin = await adminLogin();
    const before = (
      await app.inject({ method: 'GET', url: '/api/admin/rates', headers: auth(admin) })
    ).json() as unknown[];
    const good = { srcLang: 'en', tgtLang: 'pt-BR', ratePerWord: 0.12, minimumPrice: 30 };
    const saved = await post(admin, '/api/admin/rates', good);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toHaveLength(before.length + 1);
    const updated = await post(admin, '/api/admin/rates', { ...good, ratePerWord: 0.2 });
    const rows = updated.json() as Array<{ tgtLang: string; ratePerWord: number }>;
    expect(rows).toHaveLength(before.length + 1);
    expect(rows.find((r) => r.tgtLang === 'pt-BR')?.ratePerWord).toBe(0.2);
    for (const bad of [
      { ...good, srcLang: '<i>' },
      { ...good, tgtLang: 'en' },
      { ...good, ratePerWord: 0 },
      { ...good, ratePerWord: '0.1' },
      { ...good, minimumPrice: -1 },
      {},
    ]) {
      const res = await post(admin, '/api/admin/rates', bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    const after = (
      await app.inject({ method: 'GET', url: '/api/admin/rates', headers: auth(admin) })
    ).json() as unknown[];
    expect(after).toHaveLength(before.length + 1);
  });

  it('is the admin’s alone', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/clients',
      payload: { name: 'x', email: 'x@example.com' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('the currency of the portal’s prices (issue #327)', () => {
  it('refuses to start in another currency once an order has a price, and leaves the file as it was', async () => {
    await app.close();
    const db = openPortalDb(config.dbPath);
    const actor = { actor: { kind: 'cli', name: 'test' }, label: 'test' } as const;
    const order = createOrder(
      db,
      { clientId: ada.id, srcLang: 'en', tgtLangs: ['es'] },
      { actor },
    );
    setWordCountAndPrice(db, order.id, 100, 20, { actor });
    db.close();
    await expect(
      buildApp({ config: { ...config, currency: 'EUR' }, logger: false }),
    ).rejects.toThrow(/prices are in USD/);
    // the same currency still starts, so the refusal changed nothing
    app = await buildApp({ config, logger: false });
    const page = await app.inject({ method: 'GET', url: '/client.html' });
    expect(page.body).toContain('<meta name="portal-currency" content="USD" />');
  });
});

describe('a client’s own rates (issue #331)', () => {
  const ownRate = { srcLang: 'en', tgtLang: 'es', ratePerWord: 0.05, minimumPrice: 5 };

  const estimate = async (token: string) =>
    (
      await app.inject({
        method: 'POST',
        url: '/api/client/estimate',
        headers: auth(token),
        payload: { srcLang: 'en', tgtLangs: ['es'], wordCount: 1000 },
      })
    ).json() as { total: number };

  it('prices that client, and only that client, at its own rate, from estimate to confirmation', async () => {
    const admin = await adminLogin();
    const set = await app.inject({
      method: 'POST',
      url: `/api/admin/clients/${ada.id}/rates`,
      headers: auth(admin),
      payload: ownRate,
    });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({
      own: [{ ...ownRate, minWordsPerFile: 0 }],
      effective: [{ ...ownRate, minWordsPerFile: 0 }],
    });

    const rates = async (token: string) =>
      (
        await app.inject({
          method: 'GET',
          url: '/api/client/rates',
          headers: auth(token),
        })
      ).json() as Array<{ ratePerWord: number }>;
    expect((await rates(ada.accessToken))[0]!.ratePerWord).toBe(0.05);
    expect((await rates(other.accessToken))[0]!.ratePerWord).toBe(0.1);
    expect((await estimate(ada.accessToken)).total).toBe(50);
    expect((await estimate(other.accessToken)).total).toBe(100);

    // The admin's confirmation prices the order from the same list the estimate used.
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'x' }]);
    const priced = await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${order.id}`,
      headers: auth(admin),
      payload: { wordCount: 1000 },
    });
    expect(priced.statusCode, priced.body).toBe(200);
    expect((priced.json() as { price: number }).price).toBe(50);

    // Removed, the client is back on the default.
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/admin/clients/${ada.id}/rates/en/es`,
      headers: auth(admin),
    });
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await estimate(ada.accessToken)).total).toBe(100);
  });

  it('answers a missing client, a missing own rate and a bad rate plainly, and changes nothing', async () => {
    const admin = await adminLogin();
    const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url, headers: auth(admin), ...(payload ? { payload } : {}) });
    expect((await call('GET', '/api/admin/clients/999/rates')).statusCode).toBe(404);
    expect((await call('POST', '/api/admin/clients/999/rates', ownRate)).statusCode).toBe(
      404,
    );
    expect(
      (await call('DELETE', `/api/admin/clients/${ada.id}/rates/en/es`)).statusCode,
    ).toBe(404);
    for (const bad of [
      { ...ownRate, ratePerWord: 0 },
      { ...ownRate, tgtLang: 'en' },
      { ...ownRate, minWordsPerFile: 1.5 },
    ]) {
      expect(
        (await call('POST', `/api/admin/clients/${ada.id}/rates`, bad)).statusCode,
        JSON.stringify(bad),
      ).toBe(400);
    }
    expect(
      (await call('GET', `/api/admin/clients/${ada.id}/rates`)).json(),
    ).toMatchObject({
      own: [],
    });
  });
});

describe('a client’s contacts (issue #318, phase A)', () => {
  it('are added by address, listed per client, disabled and enabled, and refused plainly', async () => {
    const admin = await adminLogin();
    const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
      app.inject({ method, url, headers: auth(admin), ...(payload ? { payload } : {}) });
    const added = await call('POST', `/api/admin/clients/${ada.id}/contacts`, {
      email: ' Pat@Client.Example ',
    });
    expect(added.statusCode, added.body).toBe(200);
    const [pat] = added.json() as Array<{
      id: number;
      email: string;
      disabledAt: string | null;
    }>;
    expect(pat).toMatchObject({ email: 'pat@client.example', disabledAt: null });
    expect((await call('GET', `/api/admin/clients/${other.id}/contacts`)).json()).toEqual(
      [],
    );

    expect(
      (
        await call('POST', `/api/admin/clients/${other.id}/contacts`, {
          email: 'PAT@client.example',
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await call('POST', `/api/admin/clients/${ada.id}/contacts`, {
          email: 'not an address',
        })
      ).statusCode,
    ).toBe(400);
    expect((await call('GET', '/api/admin/clients/999/contacts')).statusCode).toBe(404);

    const disabled = await call(
      'POST',
      `/api/admin/clients/${ada.id}/contacts/${pat!.id}/disable`,
    );
    expect(
      (disabled.json() as Array<{ disabledAt: string | null }>)[0]!.disabledAt,
    ).not.toBeNull();
    // another client's id with this contact is the same 404 as a missing one
    expect(
      (await call('POST', `/api/admin/clients/${other.id}/contacts/${pat!.id}/enable`))
        .statusCode,
    ).toBe(404);
    const enabled = await call(
      'POST',
      `/api/admin/clients/${ada.id}/contacts/${pat!.id}/enable`,
    );
    expect(
      (enabled.json() as Array<{ disabledAt: string | null }>)[0]!.disabledAt,
    ).toBeNull();
  });

  it('are the admin’s alone: a client’s own token reaches none of these routes', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/clients/${ada.id}/contacts`,
      headers: auth(ada.accessToken),
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('the admin’s sign-in link and private-link switch (issue #342)', () => {
  it('mints a one-time link for an active contact only, and refuses the switch until a contact can sign in', async () => {
    const admin = await adminLogin();
    const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
      app.inject({ method, url, headers: auth(admin), ...(payload ? { payload } : {}) });
    const [pat] = (
      await call('POST', `/api/admin/clients/${ada.id}/contacts`, {
        email: 'pat@client.example',
      })
    ).json() as Array<{ id: number }>;
    const minted = await call(
      'POST',
      `/api/admin/clients/${ada.id}/contacts/${pat!.id}/signin-link`,
    );
    expect(minted.statusCode).toBe(200);
    expect((minted.json() as { token: string }).token.length).toBeGreaterThan(20);
    expect(
      (
        await call(
          'POST',
          `/api/admin/clients/${other.id}/contacts/${pat!.id}/signin-link`,
        )
      ).statusCode,
    ).toBe(404);

    const off = await call('POST', `/api/admin/clients/${ada.id}/link`, {
      enabled: false,
    });
    expect(off.statusCode).toBe(409);
    expect(
      (await call('POST', `/api/admin/clients/${ada.id}/link`, { enabled: 'no' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await call('POST', '/api/admin/clients/999/link', { enabled: true })).statusCode,
    ).toBe(404);
    // the client's private link still opens the portal
    const me = await app.inject({
      method: 'GET',
      url: '/api/client/me',
      headers: auth(ada.accessToken),
    });
    expect(me.statusCode).toBe(200);
  });
});

describe('solo-translator mode: a quote and the translator’s own deadlines (issue #179)', () => {
  const put = (admin: string, orderId: number, payload: object) =>
    app.inject({
      method: 'PUT',
      url: `/api/admin/orders/${orderId}/due`,
      headers: auth(admin),
      payload,
    });

  it('prints a quote whose total is the stored price, names the client escaped, and never logs', async () => {
    const db = openPortalDb(config.dbPath);
    const tricky = createClient(
      db,
      '<b>Client</b> & Co',
      'tricky@example.com',
      'tricky-token',
    );
    db.close();
    const { order } = await submitOrder(tricky.accessToken, [
      { name: 'a.txt', body: 'a' },
    ]);
    const admin = await adminLogin();
    const noPrice = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${order.id}/quote`,
      headers: auth(admin),
    });
    expect(noPrice.statusCode).toBe(404);
    await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${order.id}`,
      headers: auth(admin),
      payload: { wordCount: 1000 },
    });
    const before = readLogs(
      (d) =>
        (d.prepare('SELECT COUNT(*) AS n FROM audit_event').get() as { n: number }).n,
    );
    const quote = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${order.id}/quote?today=2026-11-04`,
      headers: auth(admin),
    });
    expect(quote.statusCode).toBe(200);
    expect(quote.headers['content-type']).toContain('text/html');
    expect(quote.body).toContain('$100.00');
    expect(quote.body).toContain('Date: 2026-11-04');
    expect(quote.body).toContain('&lt;b&gt;Client&lt;/b&gt; &amp; Co');
    expect(quote.body).not.toContain('<b>Client</b>');
    expect(quote.body).not.toContain('<script');
    expect(quote.body).toContain('This is a quote, not an invoice.');
    expect(
      readLogs(
        (d) =>
          (d.prepare('SELECT COUNT(*) AS n FROM audit_event').get() as { n: number }).n,
      ),
    ).toBe(before);
    // A client never reaches it.
    const asClient = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${order.id}/quote`,
      headers: auth(tricky.accessToken),
    });
    expect(asClient.statusCode).toBe(401);
  });

  it('keeps a due date off every client route', async () => {
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const admin = await adminLogin();
    const set = await put(admin, order.id, { dueAt: '2026-11-20' });
    expect(set.statusCode, set.body).toBe(200);
    expect((set.json() as { dueAt: string }).dueAt).toBe('2026-11-20');
    for (const url of ['/api/client/orders', `/api/client/orders/${order.id}`]) {
      const res = await app.inject({
        method: 'GET',
        url,
        headers: auth(ada.accessToken),
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain('dueAt');
      expect(res.body).not.toContain('2026-11-20');
    }
  });

  it('refuses a due date that is not a day, and logs one that is', async () => {
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const admin = await adminLogin();
    for (const dueAt of ['2026-02-30', 'tomorrow', 20261120, undefined]) {
      expect((await put(admin, order.id, { dueAt })).statusCode).toBe(400);
    }
    expect((await put(admin, 999, { dueAt: '2026-11-20' })).statusCode).toBe(404);
    expect((await put(admin, order.id, { dueAt: '2026-11-20' })).statusCode).toBe(200);
    expect((await put(admin, order.id, { dueAt: null })).statusCode).toBe(200);
    const events = readLogs((db) =>
      listEvents(db, { subjectType: 'translation_order', subjectId: String(order.id) })
        .filter((e) => e.action === 'order.due_set')
        .map((e) => [
          e.actor,
          typeof e.detail === 'string' ? (JSON.parse(e.detail) as unknown) : e.detail,
        ]),
    );
    expect(events).toEqual([
      ['admin:1', { due_at: '2026-11-20' }],
      ['admin:1', { due_at: null }],
    ]);
  });

  it('lists open orders by due date against the admin’s today', async () => {
    const admin = await adminLogin();
    const ids: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      ids.push(
        (await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }])).order.id,
      );
    }
    await put(admin, ids[0]!, { dueAt: '2026-11-01' });
    await put(admin, ids[1]!, { dueAt: '2026-11-04' });
    await put(admin, ids[2]!, { dueAt: '2026-12-01' });
    await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${ids[2]}`,
      headers: auth(admin),
      payload: { status: 'cancelled' },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/deadlines?today=2026-11-04',
      headers: auth(admin),
    });
    expect(res.statusCode, res.body).toBe(200);
    const agenda = res.json() as Record<
      string,
      Array<{ id: number; clientName: string }>
    >;
    expect(agenda.overdue!.map((o) => o.id)).toEqual([ids[0]]);
    expect(agenda.today!.map((o) => o.id)).toEqual([ids[1]]);
    expect(agenda.later).toEqual([]);
    expect(agenda.undated!.map((o) => o.id)).toEqual([ids[3]]);
    expect(agenda.overdue![0]!.clientName).toBe('Ada');
    const bad = await app.inject({
      method: 'GET',
      url: '/api/admin/deadlines?today=yesterday',
      headers: auth(admin),
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('the admin order list names each client (issue #413)', () => {
  it('returns the client’s name on each order, and never to a client', async () => {
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const admin = await adminLogin();
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/orders',
      headers: auth(admin),
    });
    expect(res.statusCode, res.body).toBe(200);
    const listed = res.json() as Array<{ id: number; clientName: string | null }>;
    expect(listed.find((o) => o.id === order.id)?.clientName).toBe('Ada');
    // The name is the admin's view of its clients: a client's own list has no such field.
    const own = await app.inject({
      method: 'GET',
      url: '/api/client/orders',
      headers: auth(ada.accessToken),
    });
    expect(own.statusCode, own.body).toBe(200);
    for (const o of own.json() as object[]) expect(o).not.toHaveProperty('clientName');
  });
});

describe('the admin is told whether a delivery emails the client (issue #414)', () => {
  const detail = async (admin: string, orderId: number) =>
    app.inject({
      method: 'GET',
      url: `/api/admin/orders/${orderId}`,
      headers: auth(admin),
    });

  it('says no email is sent when the portal has no SMTP settings', async () => {
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const res = await detail(await adminLogin(), order.id);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { sendsEmail: unknown }).sendsEmail).toBe(false);
  });

  it('says an email is sent when it has them, and sends none of them to the browser', async () => {
    const smtp = {
      host: 'smtp-host-secret.example.test',
      port: 2525,
      secure: false,
      user: 'smtp-user-secret',
      pass: 'smtp-pass-secret',
      from: 'sender-secret@example.test',
      adminEmail: 'admin-secret@example.test',
    };
    await app.close();
    app = await buildApp({ config: { ...config, smtp }, logger: false });
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const admin = await adminLogin();
    const res = await detail(admin, order.id);
    expect(res.statusCode, res.body).toBe(200);
    // One boolean: the page learns that mail is on and nothing about how.
    expect((res.json() as { sendsEmail: unknown }).sendsEmail).toBe(true);
    const page = await app.inject({ method: 'GET', url: '/admin.html' });
    const script = await app.inject({ method: 'GET', url: '/admin.js' });
    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/orders',
      headers: auth(admin),
    });
    for (const body of [res.body, page.body, script.body, list.body]) {
      for (const value of [smtp.host, smtp.user, smtp.pass, smtp.from, smtp.adminEmail]) {
        expect(body).not.toContain(value);
      }
      expect(body).not.toContain('2525');
    }
  });

  it('takes the answer from the notification service, not from the settings', async () => {
    await app.close();
    app = await buildApp({
      config,
      logger: false,
      notifications: { sendsEmail: true, notifyAdmin: () => {}, notifyClient: () => {} },
    });
    const { order } = await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    const res = await detail(await adminLogin(), order.id);
    expect((res.json() as { sendsEmail: unknown }).sendsEmail).toBe(true);
  });
});

describe('a client orders only a pair that has a rate (issue #416)', () => {
  const order = (
    url: string,
    token: string,
    srcLang: string,
    tgtLangs: readonly string[],
    extra: Record<string, string> = {},
  ) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(extra)) form.append(name, value);
    form.append('srcLang', srcLang);
    for (const tgt of tgtLangs) form.append('tgtLangs', tgt);
    form.append('files', new Blob(['one two three'], { type: 'text/plain' }), 'a.txt');
    return app.inject({ method: 'POST', url, headers: auth(token), payload: form });
  };
  const asClient = (token: string, srcLang: string, tgtLangs: readonly string[]) =>
    order('/api/client/orders', token, srcLang, tgtLangs);
  const orderCount = async (admin: string) =>
    (
      (
        await app.inject({
          method: 'GET',
          url: '/api/admin/orders',
          headers: auth(admin),
        })
      ).json() as unknown[]
    ).length;

  it('refuses a pair with no rate, names it, and stores nothing', async () => {
    // the portal prices en to es only
    for (const [src, tgts, named] of [
      ['en', ['de'], 'en to de'],
      ['es', ['en'], 'es to en'],
      ['en', ['en'], 'en to en'],
      ['en', ['es', 'de', 'it'], 'en to de, it'],
    ] as const) {
      const res = await asClient(ada.accessToken, src, tgts);
      expect(res.statusCode, `${src} to ${tgts.join(',')}`).toBe(400);
      expect((res.json() as { error: string }).error).toContain(`no rate for ${named}`);
    }
    expect(await orderCount(await adminLogin())).toBe(0);
    expect(storedFiles()).toEqual([]);
  });

  it('still takes a pair that has one', async () => {
    const res = await asClient(ada.accessToken, 'en', ['es']);
    expect(res.statusCode, res.body).toBe(201);
  });

  it('counts a client’s own rate for that client alone', async () => {
    const admin = await adminLogin();
    const set = await app.inject({
      method: 'POST',
      url: `/api/admin/clients/${ada.id}/rates`,
      headers: auth(admin),
      payload: { srcLang: 'en', tgtLang: 'fr', ratePerWord: 0.2, minimumPrice: 0 },
    });
    expect(set.statusCode, set.body).toBeLessThan(300);
    expect((await asClient(ada.accessToken, 'en', ['fr'])).statusCode).toBe(201);
    expect((await asClient(other.accessToken, 'en', ['fr'])).statusCode).toBe(400);
  });

  it('leaves the admin’s entry open: the admin types any pair', async () => {
    const admin = await adminLogin();
    const res = await order('/api/admin/orders', admin, 'en', ['de'], {
      clientId: String(ada.id),
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(await orderCount(admin)).toBe(1);
  });
});

describe('a delivery date and a rush surcharge (issue #160)', () => {
  const place = (
    token: string,
    fields: Record<string, string>,
    url = '/api/client/orders',
  ) => {
    const form = new FormData();
    form.append('srcLang', 'en');
    form.append('tgtLangs', 'es');
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    form.append('files', new Blob(['one two three'], { type: 'text/plain' }), 'a.txt');
    return app.inject({ method: 'POST', url, headers: auth(token), payload: form });
  };
  const patch = (admin: string, orderId: number, payload: object) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${orderId}`,
      headers: auth(admin),
      payload,
    });
  const approve = (token: string, orderId: number, payload: object) =>
    app.inject({
      method: 'POST',
      url: `/api/client/orders/${orderId}/approve`,
      headers: auth(token),
      payload,
    });
  const clientView = async (orderId: number) =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/client/orders/${orderId}`,
        headers: auth(ada.accessToken),
      })
    ).json() as { order: Record<string, unknown> };
  type Order = {
    id: number;
    status: string;
    price: number | null;
    requestedDate: string | null;
    deliveryDate: string | null;
    rushPercent: number | null;
  };

  it('keeps the date a client asks for, and refuses one that is not a date', async () => {
    const res = await place(ada.accessToken, { requestedDate: '2026-12-20' });
    expect(res.statusCode, res.body).toBe(201);
    const { order } = res.json() as { order: Order };
    expect(order.requestedDate).toBe('2026-12-20');
    expect(order.deliveryDate).toBeNull();
    expect((await clientView(order.id)).order.requestedDate).toBe('2026-12-20');

    // No date, or an empty field, is no request.
    expect(
      ((await place(ada.accessToken, {})).json() as { order: Order }).order.requestedDate,
    ).toBeNull();
    expect(
      ((await place(ada.accessToken, { requestedDate: '' })).json() as { order: Order })
        .order.requestedDate,
    ).toBeNull();

    const before = storedFiles().length;
    for (const bad of ['20/12/2026', '2026-02-30', 'soon']) {
      const refused = await place(ada.accessToken, { requestedDate: bad });
      expect(refused.statusCode, bad).toBe(400);
      expect(refused.json()).toEqual({
        error: 'requestedDate must be a date written YYYY-MM-DD',
      });
    }
    expect(storedFiles()).toHaveLength(before);
  });

  it('prices with a delivery date and a rush percentage, and shows the client all three', async () => {
    const { order } = (
      await place(ada.accessToken, { requestedDate: '2026-12-20' })
    ).json() as {
      order: Order;
    };
    const admin = await adminLogin();
    // en to es is 0.1 a word: 1,000 words are 100, and 25% rush makes 125.
    const res = await patch(admin, order.id, {
      wordCount: 1000,
      deliveryDate: '2026-12-22',
      rushPercent: 25,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      price: 125,
      deliveryDate: '2026-12-22',
      rushPercent: 25,
      requestedDate: '2026-12-20',
    });
    const seen = (await clientView(order.id)).order;
    expect(seen).toMatchObject({
      price: 125,
      deliveryDate: '2026-12-22',
      rushPercent: 25,
    });
    // The translator's own planning date is still not the client's to see.
    expect(seen).not.toHaveProperty('dueAt');

    // Priced again with no rush and no date, it is the plain price with neither.
    const plain = await patch(admin, order.id, { wordCount: 1000 });
    expect(plain.json()).toMatchObject({
      price: 100,
      deliveryDate: null,
      rushPercent: null,
    });
  });

  it('refuses a date or a percentage that is not one, or either with no word count', async () => {
    const { order } = (await place(ada.accessToken, {})).json() as { order: Order };
    const admin = await adminLogin();
    for (const payload of [
      { wordCount: 1000, deliveryDate: '22/12/2026' },
      { wordCount: 1000, deliveryDate: 20261222 },
      { wordCount: 1000, rushPercent: 0 },
      { wordCount: 1000, rushPercent: 12.5 },
      { wordCount: 1000, rushPercent: 301 },
      { wordCount: 1000, rushPercent: '25' },
      { deliveryDate: '2026-12-22' },
      { rushPercent: 25 },
    ]) {
      const res = await patch(admin, order.id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect((await clientView(order.id)).order).toMatchObject({
      price: null,
      deliveryDate: null,
      rushPercent: null,
    });
  });

  it('takes a client’s approval only for the price and the date its page showed', async () => {
    const { order } = (await place(ada.accessToken, {})).json() as { order: Order };
    const admin = await adminLogin();
    await patch(admin, order.id, { wordCount: 1000, deliveryDate: '2026-12-22' });

    // A page that showed the price and no date, or another date, is out of date.
    for (const payload of [
      { price: 100 },
      { price: 100, deliveryDate: null },
      { price: 100, deliveryDate: '2026-12-20' },
    ]) {
      const res = await approve(ada.accessToken, order.id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(409);
      expect((res.json() as { error: string }).error).toContain('delivery date is now');
    }
    const ok = await approve(ada.accessToken, order.id, {
      price: 100,
      deliveryDate: '2026-12-22',
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((ok.json() as Order).status).toBe('approved');

    // Agreed, the date is settled with the price.
    const moved = await patch(admin, order.id, {
      wordCount: 1000,
      deliveryDate: '2026-12-31',
    });
    expect(moved.statusCode).toBe(409);
    expect((await clientView(order.id)).order.deliveryDate).toBe('2026-12-22');
  });

  it('holds an approval the admin records to the same date', async () => {
    const { order } = (await place(ada.accessToken, {})).json() as { order: Order };
    const admin = await adminLogin();
    await patch(admin, order.id, { wordCount: 1000, deliveryDate: '2026-12-22' });
    const stale = await patch(admin, order.id, {
      status: 'approved',
      note: 'by email',
      price: 100,
      deliveryDate: '2026-12-20',
    });
    expect(stale.statusCode).toBe(409);
    const ok = await patch(admin, order.id, {
      status: 'approved',
      note: 'by email',
      price: 100,
      deliveryDate: '2026-12-22',
    });
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it('keeps one default rush percentage for the portal, and hands it to the pricing form', async () => {
    const { order } = (await place(ada.accessToken, {})).json() as { order: Order };
    const admin = await adminLogin();
    const rush = (method: 'GET' | 'PUT', payload?: object) =>
      app.inject({
        method,
        url: '/api/admin/rush',
        headers: auth(admin),
        ...(payload ? { payload } : {}),
      });
    const detail = async () =>
      (
        await app.inject({
          method: 'GET',
          url: `/api/admin/orders/${order.id}`,
          headers: auth(admin),
        })
      ).json() as { defaultRushPercent: number | null };

    // The limit travels with the default, so the page keeps no copy of RUSH_PERCENT_MAX.
    expect((await rush('GET')).json()).toEqual({ defaultPercent: null, maxPercent: 300 });
    expect((await detail()).defaultRushPercent).toBeNull();
    expect((await detail()) as unknown).toMatchObject({ rushPercentMax: 300 });
    const set = await rush('PUT', { defaultPercent: 25 });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toEqual({ defaultPercent: 25, maxPercent: 300 });
    expect((await detail()).defaultRushPercent).toBe(25);

    for (const bad of [0, 12.5, 301, '25', undefined]) {
      const res = await rush('PUT', { defaultPercent: bad });
      expect(res.statusCode, String(bad)).toBe(400);
    }
    expect((await rush('GET')).json()).toEqual({ defaultPercent: 25, maxPercent: 300 });

    // The default is only a default: an order takes the percentage it was priced with.
    await patch(admin, order.id, { wordCount: 1000, rushPercent: 50 });
    await rush('PUT', { defaultPercent: null });
    expect((await rush('GET')).json()).toEqual({ defaultPercent: null, maxPercent: 300 });
    expect((await clientView(order.id)).order).toMatchObject({
      price: 150,
      rushPercent: 50,
    });

    // A client's link opens neither route.
    for (const method of ['GET', 'PUT'] as const) {
      const asClient = await app.inject({
        method,
        url: '/api/admin/rush',
        headers: auth(ada.accessToken),
        ...(method === 'PUT' ? { payload: { defaultPercent: 10 } } : {}),
      });
      expect(asClient.statusCode).toBe(401);
    }
  });

  it('shows the rush surcharge as its own line of the quote, with the delivery date', async () => {
    const { order } = (await place(ada.accessToken, {})).json() as { order: Order };
    const admin = await adminLogin();
    await patch(admin, order.id, {
      wordCount: 1000,
      deliveryDate: '2026-12-22',
      rushPercent: 25,
    });
    const quote = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${order.id}/quote?today=2026-12-04`,
      headers: auth(admin),
    });
    expect(quote.statusCode, quote.body).toBe(200);
    expect(quote.body).toContain('Rush surcharge (25%)');
    expect(quote.body).toContain('$25.00');
    expect(quote.body).toContain('$125.00');
    expect(quote.body).toContain('Delivery by: 2026-12-22');

    // An order with neither says nothing of either.
    const plain = (await place(ada.accessToken, {})).json() as { order: Order };
    await patch(admin, plain.order.id, { wordCount: 1000 });
    const plainQuote = await app.inject({
      method: 'GET',
      url: `/api/admin/orders/${plain.order.id}/quote?today=2026-12-04`,
      headers: auth(admin),
    });
    expect(plainQuote.body).not.toContain('Rush');
    expect(plainQuote.body).not.toContain('Delivery by');
  });

  it('lets the admin record a requested date when entering an order for a client', async () => {
    const admin = await adminLogin();
    const res = await place(
      admin,
      { clientId: String(ada.id), requestedDate: '2026-12-20' },
      '/api/admin/orders',
    );
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as { order: Order }).order.requestedDate).toBe('2026-12-20');
  });
});

describe('the admin enters an order for a client (issue #221)', () => {
  const enter = (
    adminToken: string,
    fields: Record<string, string | readonly string[]>,
    files: ReadonlyArray<{ name: string; body: string }> = [
      { name: 'brief.txt', body: 'one two three' },
    ],
  ) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      for (const v of typeof value === 'string' ? [value] : value) form.append(name, v);
    }
    for (const f of files) {
      form.append('files', new Blob([f.body], { type: 'text/plain' }), f.name);
    }
    return app.inject({
      method: 'POST',
      url: '/api/admin/orders',
      headers: auth(adminToken),
      payload: form,
    });
  };
  const patch = (admin: string, orderId: number, payload: object) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${orderId}`,
      headers: auth(admin),
      payload,
    });
  const events = async (admin: string, orderId: number) =>
    (
      (
        await app.inject({
          method: 'GET',
          url: `/api/admin/orders/${orderId}`,
          headers: auth(admin),
        })
      ).json() as {
        events: Array<{ toStatus: string; actor: string; note: string | null }>;
      }
    ).events.map((e) => [e.toStatus, e.actor, e.note]);

  it('creates the order for that client, with the admin as the one who did it', async () => {
    const admin = await adminLogin();
    const res = await enter(admin, {
      clientId: String(ada.id),
      srcLang: 'en',
      tgtLangs: 'es',
      notes: 'sent by email on Monday',
    });
    expect(res.statusCode, res.body).toBe(201);
    const { order, sourceFiles } = res.json() as {
      order: { id: number; clientId: number; status: string; notes: string };
      sourceFiles: Array<{ filename: string; wordCount: number | null }>;
    };
    expect(order).toMatchObject({
      clientId: ada.id,
      status: 'submitted',
      notes: 'sent by email on Monday',
    });
    // The same intake as the client's own form: stored and counted.
    expect(sourceFiles).toMatchObject([{ filename: 'brief.txt', wordCount: 3 }]);

    // The history names the admin: nothing says the client placed it.
    const history = await events(admin, order.id);
    expect(history).toHaveLength(1);
    expect(history[0]![0]).toBe('submitted');
    expect(history[0]![1]).toMatch(/^admin:\d+$/);
    expect(history[0]![2]).toBe("order entered by the admin on the client's behalf");

    // The client finds it at their own link, like an order they placed.
    const mine = await app.inject({
      method: 'GET',
      url: '/api/client/orders',
      headers: auth(ada.accessToken),
    });
    expect((mine.json() as Array<{ id: number }>).map((o) => o.id)).toEqual([order.id]);
    // And another client does not.
    const theirs = await app.inject({
      method: 'GET',
      url: `/api/client/orders/${order.id}`,
      headers: auth(other.accessToken),
    });
    expect(theirs.statusCode).toBe(404);
  });

  it('notifies nobody: the admin did it, and tells the client themselves', async () => {
    await app.close();
    const sent: string[] = [];
    app = await buildApp({
      config,
      logger: false,
      notifications: {
        sendsEmail: false,
        notifyAdmin: (n) => void sent.push(`admin:${n.kind}`),
        notifyClient: (n) => void sent.push(`client:${n.kind}`),
      },
    });
    const admin = await adminLogin();
    const res = await enter(admin, {
      clientId: String(ada.id),
      srcLang: 'en',
      tgtLangs: 'es',
    });
    expect(res.statusCode, res.body).toBe(201);
    // The client's own form does notify the admin: the control for the line above.
    await submitOrder(ada.accessToken, [{ name: 'a.txt', body: 'a' }]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toEqual(['admin:order_submitted']);
  });

  it('refuses a form that names no client of this portal, or lacks what an order needs', async () => {
    const admin = await adminLogin();
    for (const clientId of [undefined, '', 'abc', '99999', '1.5']) {
      const res = await enter(admin, {
        ...(clientId === undefined ? {} : { clientId }),
        srcLang: 'en',
        tgtLangs: 'es',
      });
      expect(res.statusCode, String(clientId)).toBe(400);
      expect(res.json()).toEqual({ error: 'clientId must be one of your clients' });
    }
    const noTarget = await enter(admin, { clientId: String(ada.id), srcLang: 'en' });
    expect(noTarget.statusCode).toBe(400);
    const noFile = await enter(
      admin,
      { clientId: String(ada.id), srcLang: 'en', tgtLangs: 'es' },
      [],
    );
    expect(noFile.statusCode).toBe(400);
    expect(noFile.json()).toEqual({ error: 'at least one file is required' });
    // Nothing was left behind by a refused form.
    const all = await app.inject({
      method: 'GET',
      url: '/api/admin/orders',
      headers: auth(admin),
    });
    expect(all.json()).toEqual([]);
    expect(storedFiles()).toEqual([]);
  });

  it('is the admin’s alone: a client link and no credential are both refused', async () => {
    for (const headers of [{}, auth(ada.accessToken)]) {
      const form = new FormData();
      form.append('clientId', String(ada.id));
      form.append('srcLang', 'en');
      form.append('tgtLangs', 'es');
      form.append('files', new Blob(['x']), 'x.txt');
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/orders',
        headers,
        payload: form,
      });
      expect(res.statusCode).toBe(401);
    }
  });

  it('records an approval for the client only with how they gave it, and at the price shown', async () => {
    const admin = await adminLogin();
    const entered = await enter(admin, {
      clientId: String(ada.id),
      srcLang: 'en',
      tgtLangs: 'es',
    });
    const id = (entered.json() as { order: { id: number } }).order.id;
    await patch(admin, id, { wordCount: 1000 }); // 1000 words at 0.1: 100

    // No word of how the client approved: refused, and nothing moved.
    for (const payload of [
      { status: 'approved' },
      { status: 'approved', note: '   ' },
      { status: 'approved', note: 42 },
    ]) {
      const res = await patch(admin, id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect((res.json() as { error: string }).error).toMatch(/how the client approved/);
    }
    // A price other than the one the admin's page showed: a conflict, as for a client.
    const stale = await patch(admin, id, {
      status: 'approved',
      note: 'by email, 21 November',
      price: 80,
    });
    expect(stale.statusCode).toBe(409);

    const ok = await patch(admin, id, {
      status: 'approved',
      note: 'by email, 21 November',
      price: 100,
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((ok.json() as { status: string }).status).toBe('approved');
    const history = await events(admin, id);
    expect(history.at(-1)![0]).toBe('approved');
    expect(history.at(-1)![1]).toMatch(/^admin:\d+$/);
    expect(history.at(-1)![2]).toBe(
      'approval recorded by the admin: by email, 21 November',
    );
  });

  it('still lets the client approve an order the admin entered, from their link', async () => {
    const admin = await adminLogin();
    const entered = await enter(admin, {
      clientId: String(ada.id),
      srcLang: 'en',
      tgtLangs: 'es',
    });
    const id = (entered.json() as { order: { id: number } }).order.id;
    await patch(admin, id, { wordCount: 1000 });
    const approved = await app.inject({
      method: 'POST',
      url: `/api/client/orders/${id}/approve`,
      headers: auth(ada.accessToken),
      payload: { price: 100 },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    const history = await events(admin, id);
    expect(history.at(-1)).toEqual([
      'approved',
      `client:${ada.id}`,
      'approved by client',
    ]);
  });

  it('enters an update of the same client’s delivered order, and refuses another client’s', async () => {
    const admin = await adminLogin();
    const first = await submitOrder(ada.accessToken, [
      { name: 'a.txt', body: 'one two' },
    ]);
    await patch(admin, first.order.id, { wordCount: 1000 });
    await app.inject({
      method: 'POST',
      url: `/api/client/orders/${first.order.id}/approve`,
      headers: auth(ada.accessToken),
      payload: { price: 100 },
    });
    await patch(admin, first.order.id, { status: 'in_progress' });
    await deliver(admin, first.order.id, [{ name: 'a.es.txt', body: 'uno dos' }], true);

    const update = await enter(admin, {
      clientId: String(ada.id),
      srcLang: 'en',
      tgtLangs: 'es',
      updateOf: String(first.order.id),
    });
    expect(update.statusCode, update.body).toBe(201);
    expect(
      (update.json() as { order: { previousOrderId: number } }).order.previousOrderId,
    ).toBe(first.order.id);

    const wrongClient = await enter(admin, {
      clientId: String(other.id),
      srcLang: 'en',
      tgtLangs: 'es',
      updateOf: String(first.order.id),
    });
    expect(wrongClient.statusCode).toBe(400);
  });
});
