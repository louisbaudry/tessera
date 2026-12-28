/**
 * A client's review of a delivery through the app (issue #177, `planning/portal-v0-spec.md` §2c):
 * the client accepts a delivery or asks for changes with a comment, the admin is told (never the
 * comment) and reworks it, and the moves stay the client's.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAdminUser, createClient, openPortalDb, setRate } from '@cat-tool/db';
import {
  hashPassword,
  type AdminNotice,
  type NotificationService,
  type OrderDeliveredNotice,
} from '@cat-tool/portal-core';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { TenantPortalConfig } from './tenants.js';

const COMMENT = 'The heading on page 2 should read "Annual report".';

let dir: string;
let app: FastifyInstance;
let told: AdminNotice[];

class Recording implements NotificationService {
  readonly sendsEmail = false;
  notifyAdmin(notice: AdminNotice): void {
    told.push(notice);
  }
  notifyClient(_notice: OrderDeliveredNotice): void {}
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-review-'));
  const config: TenantPortalConfig = {
    port: 0,
    dbPath: join(dir, 'portal.sqlite'),
    storageRoot: join(dir, 'storage'),
    currency: 'USD',
    smtp: undefined,
  };
  const db = openPortalDb(config.dbPath);
  createClient(db, 'Invented Client', 'client@example.com', 'client-token');
  createClient(db, 'Other Client', 'other@example.com', 'other-token');
  createAdminUser(db, 'admin@example.com', hashPassword('admin-pw'));
  setRate(db, { srcLang: 'en', tgtLang: 'es', ratePerWord: 0.1, minimumPrice: 20 });
  db.close();
  told = [];
  app = await buildApp({
    config,
    logger: false,
    notifications: new Recording(),
    webhooks: {
      tickMs: 0,
      send: async () => ({ ok: true, httpStatus: 204, error: null }),
    },
  });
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

/** Places, prices, approves and delivers an order; returns its id and the delivered file's. */
async function deliveredOrder(admin: string): Promise<{ id: number; fileId: number }> {
  const form = new FormData();
  form.append('srcLang', 'en');
  form.append('tgtLangs', 'es');
  form.append('files', new Blob(['Hello there.'], { type: 'text/plain' }), 'brief.txt');
  const placed = await app.inject({
    method: 'POST',
    url: '/api/client/orders',
    headers: auth('client-token'),
    payload: form,
  });
  const id = (placed.json() as { order: { id: number } }).order.id;
  const patch = (payload: object) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${id}`,
      headers: auth(admin),
      payload,
    });
  expect((await patch({ wordCount: 300 })).statusCode).toBe(200);
  const approved = await app.inject({
    method: 'POST',
    url: `/api/client/orders/${id}/approve`,
    headers: auth('client-token'),
    payload: { price: 30 },
  });
  expect(approved.statusCode, approved.body).toBe(200);
  expect((await patch({ status: 'in_progress' })).statusCode).toBe(200);
  const delivery = new FormData();
  delivery.append('markDelivered', 'true');
  delivery.append('files', new Blob(['Hola.'], { type: 'text/plain' }), 'brief.es.txt');
  const done = await app.inject({
    method: 'POST',
    url: `/api/admin/orders/${id}/deliver`,
    headers: auth(admin),
    payload: delivery,
  });
  expect(done.statusCode, done.body).toBe(200);
  const detail = await app.inject({
    method: 'GET',
    url: `/api/client/orders/${id}`,
    headers: auth('client-token'),
  });
  const files = (detail.json() as { deliveredFiles: Array<{ id: number }> })
    .deliveredFiles;
  return { id, fileId: files[0]!.id };
}

const post = (url: string, token: string, payload?: object) =>
  app.inject({
    method: 'POST',
    url,
    headers: auth(token),
    ...(payload ? { payload } : {}),
  });

describe('accepting a delivery', () => {
  it('ends the order, tells no one, and is refused a second time', async () => {
    const admin = await adminToken();
    const { id } = await deliveredOrder(admin);
    told = [];
    const res = await post(`/api/client/orders/${id}/accept`, 'client-token');
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { order: { status: string } }).order.status).toBe('accepted');
    expect(told).toEqual([]);
    expect(
      (await post(`/api/client/orders/${id}/accept`, 'client-token')).statusCode,
    ).toBe(409);
  });

  it('is the client’s alone: the admin’s PATCH is a 409', async () => {
    const admin = await adminToken();
    const { id } = await deliveredOrder(admin);
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${id}`,
      headers: auth(admin),
      payload: { status: 'accepted' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: expect.stringMatching(/only the client/) });
  });

  it('is a 404 for another client’s order, and a 401 with no link', async () => {
    const admin = await adminToken();
    const { id } = await deliveredOrder(admin);
    expect(
      (await post(`/api/client/orders/${id}/accept`, 'other-token')).statusCode,
    ).toBe(404);
    const bare = await app.inject({
      method: 'POST',
      url: `/api/client/orders/${id}/accept`,
    });
    expect(bare.statusCode).toBe(401);
  });
});

describe('asking for changes', () => {
  it('keeps the comment and the file in the history, and tells the admin without the comment', async () => {
    const admin = await adminToken();
    const { id, fileId } = await deliveredOrder(admin);
    told = [];
    const res = await post(`/api/client/orders/${id}/request-changes`, 'client-token', {
      comment: COMMENT,
      deliveredFileId: fileId,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(told).toEqual([
      { kind: 'changes_requested', orderId: id, clientName: 'Invented Client' },
    ]);
    expect(JSON.stringify(told)).not.toMatch(/heading/);
    const detail = (
      await app.inject({
        method: 'GET',
        url: `/api/admin/orders/${id}`,
        headers: auth(admin),
      })
    ).json() as {
      order: { status: string };
      events: Array<{
        toStatus: string;
        note: string | null;
        deliveredFileId: number | null;
      }>;
    };
    expect(detail.order.status).toBe('changes_requested');
    expect(detail.events.at(-1)).toMatchObject({
      toStatus: 'changes_requested',
      note: COMMENT,
      deliveredFileId: fileId,
    });
  });

  it('refuses no comment, a non-text comment, and another order’s file, storing nothing', async () => {
    const admin = await adminToken();
    const { id } = await deliveredOrder(admin);
    const other = await deliveredOrder(admin);
    for (const payload of [
      {},
      { comment: '   ' },
      { comment: 42 },
      { comment: COMMENT, deliveredFileId: other.fileId },
      { comment: COMMENT, deliveredFileId: 'x' },
    ]) {
      const res = await post(
        `/api/client/orders/${id}/request-changes`,
        'client-token',
        payload,
      );
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const detail = (
      await app.inject({
        method: 'GET',
        url: `/api/client/orders/${id}`,
        headers: auth('client-token'),
      })
    ).json() as { order: { status: string } };
    expect(detail.order.status).toBe('delivered');
  });

  it('is a 409 on an order not yet delivered', async () => {
    const admin = await adminToken();
    const { id } = await deliveredOrder(admin);
    await post(`/api/client/orders/${id}/request-changes`, 'client-token', {
      comment: COMMENT,
    });
    const again = await post(`/api/client/orders/${id}/request-changes`, 'client-token', {
      comment: COMMENT,
    });
    expect(again.statusCode).toBe(409);
  });

  it('goes back through the work, and the client may then accept the new delivery', async () => {
    const admin = await adminToken();
    const { id } = await deliveredOrder(admin);
    await post(`/api/client/orders/${id}/request-changes`, 'client-token', {
      comment: COMMENT,
    });
    const rework = await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${id}`,
      headers: auth(admin),
      payload: { status: 'in_progress' },
    });
    expect(rework.statusCode, rework.body).toBe(200);
    const delivery = new FormData();
    delivery.append('markDelivered', 'true');
    delivery.append(
      'files',
      new Blob(['Hola!'], { type: 'text/plain' }),
      'brief.es.v2.txt',
    );
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/admin/orders/${id}/deliver`,
          headers: auth(admin),
          payload: delivery,
        })
      ).statusCode,
    ).toBe(200);
    const accepted = await post(`/api/client/orders/${id}/accept`, 'client-token');
    expect(accepted.statusCode).toBe(200);
    const detail = (
      await app.inject({
        method: 'GET',
        url: `/api/client/orders/${id}`,
        headers: auth('client-token'),
      })
    ).json() as { deliveredFiles: unknown[]; events: Array<{ toStatus: string }> };
    expect(detail.deliveredFiles).toHaveLength(2);
    expect(detail.events.map((e) => e.toStatus).slice(-4)).toEqual([
      'changes_requested',
      'in_progress',
      'delivered',
      'accepted',
    ]);
  });
});
