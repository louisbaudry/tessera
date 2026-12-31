/**
 * The portal's webhooks for order events (issue #425, `planning/portal-v0-spec.md` §5a), through
 * the app: the admin registers an endpoint (its secret shown once), a client's order and the
 * admin's moves queue deliveries, and the dispatcher sends them with the shared sender's rules. No
 * network: the sender and the resolver are fakes.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAdminUser, createClient, openPortalDb, setRate } from '@cat-tool/db';
import { hashPassword } from '@cat-tool/portal-core';
import { signWebhook, verifyWebhookSignature } from '@cat-tool/vendor-core/webhook';
import type { OutgoingWebhook, Resolver, WebhookAttempt } from '@cat-tool/webhook-http';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from './app.js';
import type { TenantPortalConfig } from './tenants.js';

let dir: string;
let app: FastifyInstance;
let config: TenantPortalConfig;
let sent: OutgoingWebhook[];
let answer: WebhookAttempt;
// The dispatcher's clock, a minute ahead of the real one: an order's move queues its delivery at the
// real time, so a fixed date became a clock behind every row (nothing due) once that date had
// passed, which is how these tests went red on the day they were written.
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000 + 60_000);
let clock: Date;
/** Set by a test to hold the receiver's answer until it says so. */
let hold: Promise<void> | null;

/** Public names resolve to a public address; `private.example.com` to a private one. */
const resolve: Resolver = async (host) => {
  if (host === 'nowhere.example.com') throw new Error('ENOTFOUND');
  return host === 'private.example.com' ? ['10.1.2.3'] : ['93.184.216.34'];
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-webhooks-'));
  config = {
    port: 0,
    dbPath: join(dir, 'portal.sqlite'),
    storageRoot: join(dir, 'storage'),
    currency: 'USD',
    smtp: undefined,
  };
  const db = openPortalDb(config.dbPath);
  createClient(db, 'Invented Client', 'client@example.com', 'client-token');
  createAdminUser(db, 'admin@example.com', hashPassword('admin-pw'));
  setRate(db, { srcLang: 'en', tgtLang: 'es', ratePerWord: 0.1, minimumPrice: 20 });
  db.close();
  sent = [];
  answer = { ok: true, httpStatus: 204, error: null };
  clock = NOW;
  hold = null;
  app = await open();
});

async function open(extra: Partial<TenantPortalConfig> = {}): Promise<FastifyInstance> {
  return buildApp({
    config: { ...config, ...extra },
    logger: false,
    webhooks: {
      tickMs: 0,
      now: () => clock,
      resolve,
      send: async (delivery) => {
        sent.push(delivery);
        if (hold) await hold;
        return answer;
      },
    },
  });
}

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function admin(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/admin/login',
    payload: { email: 'admin@example.com', password: 'admin-pw' },
  });
  return (res.json() as { token: string }).token;
}

async function register(token: string, url: string) {
  return app.inject({
    method: 'POST',
    url: '/api/admin/webhooks',
    headers: auth(token),
    payload: { url },
  });
}

async function placeOrder(): Promise<number> {
  const form = new FormData();
  form.append('srcLang', 'en');
  form.append('tgtLangs', 'es');
  form.append('notes', 'a confidential note');
  form.append('files', new Blob(['Hello there.'], { type: 'text/plain' }), 'brief.txt');
  const res = await app.inject({
    method: 'POST',
    url: '/api/client/orders',
    headers: auth('client-token'),
    payload: form,
  });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { order: { id: number } }).order.id;
}

describe('portal webhooks (issue #425)', () => {
  it('registers an endpoint, shows its secret once, and lists only the host', async () => {
    const token = await admin();
    const made = await register(token, 'https://hooks.example.com/in?key=abc');
    expect(made.statusCode, made.body).toBe(201);
    const { webhook, secret } = made.json() as {
      webhook: { id: number; host: string };
      secret: string;
    };
    expect(webhook.host).toBe('hooks.example.com');
    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/webhooks',
      headers: auth(token),
    });
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain('hooks.example.com');
    expect(list.body).not.toContain(secret);
    expect(list.body).not.toContain('key=abc');
  });

  it('takes a port the operator lists, shown with the host, and no other (issue #457)', async () => {
    await app.close();
    app = await open({ webhookPorts: [8443] });
    const token = await admin();
    const made = await register(token, 'https://hooks.example.com:8443/in');
    expect(made.statusCode, made.body).toBe(201);
    expect((made.json() as { webhook: { host: string } }).webhook.host).toBe(
      'hooks.example.com:8443',
    );
    const other = await register(token, 'https://hooks.example.com:9000/in');
    expect(other.json()).toEqual({
      error: 'the port must be 443 or one this server allows (8443)',
    });
  });

  it('refuses another port, a name that does not resolve and one that resolves privately', async () => {
    const token = await admin();
    const port = await register(token, 'https://hooks.example.com:8443/in');
    expect(port.statusCode).toBe(400);
    expect(port.json()).toEqual({ error: 'only the default https port is allowed' });
    expect((await register(token, 'https://nowhere.example.com/')).json()).toEqual({
      error: 'that host name does not resolve',
    });
    expect((await register(token, 'https://private.example.com/')).json()).toEqual({
      error: 'that host resolves to an address that is not public',
    });
    expect((await register(token, 42 as unknown as string)).statusCode).toBe(400);
  });

  it('is the admin’s alone: a client’s link and no session are refused', async () => {
    for (const headers of [auth('client-token'), {}]) {
      for (const [method, url] of [
        ['GET', '/api/admin/webhooks'],
        ['POST', '/api/admin/webhooks'],
        ['DELETE', '/api/admin/webhooks/1'],
        ['POST', '/api/admin/webhooks/1/ping'],
      ] as const) {
        const res = await app.inject({ method, url, headers, payload: {} });
        expect(res.statusCode, `${method} ${url}`).toBe(401);
      }
    }
  });

  it('sends a client’s order and the admin’s moves, signed, with ids and states only', async () => {
    const token = await admin();
    const { secret } = (await register(token, 'https://hooks.example.com/in')).json() as {
      secret: string;
    };
    const orderId = await placeOrder();
    const cancel = await app.inject({
      method: 'PATCH',
      url: `/api/admin/orders/${orderId}`,
      headers: auth(token),
      payload: { status: 'cancelled' },
    });
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect(await app.portalWebhooks.runOnce()).toBe(2);
    expect(sent.map((d) => d.eventType)).toEqual(['order.submitted', 'order.cancelled']);
    expect(sent.every((d) => d.url === 'https://hooks.example.com/in')).toBe(true);
    const bodies = sent.map((d) => JSON.parse(d.body) as Record<string, unknown>);
    expect(bodies[1]).toMatchObject({ orderId, from: 'submitted', to: 'cancelled' });
    for (const d of sent) {
      expect(d.body).not.toMatch(/Invented|client@example|confidential|brief\.txt/);
      // The secret the admin was shown is the one the receiver checks against.
      const seconds = Math.floor(NOW.getTime() / 1000);
      const header = signWebhook(d.secret, seconds, d.body);
      expect(verifyWebhookSignature(secret, header, d.body, seconds)).toBe(true);
    }
    // Sent once: a second pass finds nothing due.
    expect(await app.portalWebhooks.runOnce()).toBe(0);
  });

  it('tries a failed delivery again later, and shows the counts', async () => {
    const token = await admin();
    const { webhook } = (
      await register(token, 'https://hooks.example.com/in')
    ).json() as {
      webhook: { id: number };
    };
    answer = { ok: false, httpStatus: 503, error: 'http' };
    const ping = await app.inject({
      method: 'POST',
      url: `/api/admin/webhooks/${webhook.id}/ping`,
      headers: auth(token),
    });
    expect(ping.statusCode).toBe(202);
    expect(await app.portalWebhooks.runOnce()).toBe(1);
    expect(await app.portalWebhooks.runOnce()).toBe(0); // not due again for a minute
    const list = (
      await app.inject({
        method: 'GET',
        url: '/api/admin/webhooks',
        headers: auth(token),
      })
    ).json() as { webhooks: Array<{ pending: number; lastStatus: number | null }> };
    expect(list.webhooks[0]).toMatchObject({ pending: 1, lastStatus: 503 });
  });

  it('removes an endpoint, after which nothing is queued for it', async () => {
    const token = await admin();
    const { webhook } = (
      await register(token, 'https://hooks.example.com/in')
    ).json() as {
      webhook: { id: number };
    };
    const url = `/api/admin/webhooks/${webhook.id}`;
    expect(
      (await app.inject({ method: 'DELETE', url, headers: auth(token) })).statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: 'DELETE', url, headers: auth(token) })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'POST', url: `${url}/ping`, headers: auth(token) }))
        .statusCode,
    ).toBe(404);
    await placeOrder();
    expect(await app.portalWebhooks.runOnce()).toBe(0);
    expect(sent).toEqual([]);
  });

  it('lets an endpoint be removed while its delivery is in flight', async () => {
    const token = await admin();
    const { webhook } = (
      await register(token, 'https://hooks.example.com/in')
    ).json() as {
      webhook: { id: number };
    };
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    await app.inject({
      method: 'POST',
      url: `/api/admin/webhooks/${webhook.id}/ping`,
      headers: auth(token),
    });
    const pass = app.portalWebhooks.runOnce();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/admin/webhooks/${webhook.id}`,
      headers: auth(token),
    });
    expect(removed.statusCode).toBe(204);
    release();
    // The answer has no row left to settle: the pass ends quietly rather than throwing.
    await expect(pass).resolves.toBe(0);
  });

  it('records the answer to a request that was out when the app began to stop', async () => {
    const token = await admin();
    const { webhook } = (
      await register(token, 'https://hooks.example.com/in')
    ).json() as {
      webhook: { id: number };
    };
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    await app.inject({
      method: 'POST',
      url: `/api/admin/webhooks/${webhook.id}/ping`,
      headers: auth(token),
    });
    const pass = app.portalWebhooks.runOnce();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const stopping = app.portalWebhooks.stop();
    release();
    await stopping;
    await expect(pass).resolves.toBe(1);
    const list = (
      await app.inject({
        method: 'GET',
        url: '/api/admin/webhooks',
        headers: auth(token),
      })
    ).json() as { webhooks: Array<{ delivered: number; pending: number }> };
    // Delivered, so the next start does not send it again.
    expect(list.webhooks[0]).toMatchObject({ delivered: 1, pending: 0 });
  });

  it('prunes settled deliveries even when nothing is pending', async () => {
    const token = await admin();
    const { webhook } = (
      await register(token, 'https://hooks.example.com/in')
    ).json() as {
      webhook: { id: number };
    };
    await app.inject({
      method: 'POST',
      url: `/api/admin/webhooks/${webhook.id}/ping`,
      headers: auth(token),
    });
    expect(await app.portalWebhooks.runOnce()).toBe(1);
    const delivered = async () =>
      (
        (
          await app.inject({
            method: 'GET',
            url: '/api/admin/webhooks',
            headers: auth(token),
          })
        ).json() as { webhooks: Array<{ delivered: number }> }
      ).webhooks[0]!.delivered;
    expect(await delivered()).toBe(1);
    clock = new Date(NOW.getTime() + 15 * 86_400_000);
    await app.portalWebhooks.runOnce();
    expect(await delivered()).toBe(0);
  });
});
