/**
 * A portal's webhook outbox (issue #425, `planning/portal-v0-spec.md` §5a): endpoints the admin
 * registers, a delivery queued in the transaction of each order event, a body of ids and states,
 * and the attempts recorded on the CAT server's schedule.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { verifyWebhookSignature, signWebhook } from '@cat-tool/vendor-core/webhook';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import {
  addPortalWebhook,
  createClient,
  createOrder,
  deletePortalWebhook,
  duePortalWebhooks,
  enqueuePortalPing,
  listPortalWebhooks,
  nextPortalWebhookDue,
  openPortalDb,
  PortalWebhookError,
  prunePortalWebhooks,
  setStatus,
  settlePortalWebhook,
  setWordCountAndPrice,
} from './index.js';

let dir: string;
let db: Database.Database;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-webhooks-'));
  db = openPortalDb(join(dir, 'portal.sqlite'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const URL_A = 'https://hooks.example.com/portal?token=abc';
const later = () => new Date(Date.now() + 60_000);
const queued = () =>
  db
    .prepare('SELECT event_type, body, status FROM webhook_delivery ORDER BY rowid')
    .all() as Array<{ event_type: string; body: string; status: string }>;

function anOrder() {
  const client = createClient(db, 'Invented Client Ltd', 'orders@example.com');
  return createOrder(
    db,
    { clientId: client.id, srcLang: 'en', tgtLangs: ['de'], notes: 'a private note' },
    { actor: TEST_ACTOR },
  );
}

describe('portal webhook endpoints (issue #425)', () => {
  it('registers an https endpoint once, shows only its host and logs it', () => {
    const made = addPortalWebhook(db, { url: URL_A, actor: TEST_ACTOR });
    expect(made.host).toBe('hooks.example.com');
    expect(made.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [view] = listPortalWebhooks(db);
    expect(view).toMatchObject({ id: made.id, host: 'hooks.example.com', pending: 0 });
    expect(JSON.stringify(view)).not.toContain(made.secret);
    expect(JSON.stringify(view)).not.toContain('token');
    const event = db
      .prepare("SELECT detail FROM audit_event WHERE action = 'webhook.created'")
      .get() as { detail: string };
    expect(JSON.parse(event.detail)).toEqual({ host: 'hooks.example.com' });
  });

  it('takes a port the operator allows (issue #457)', () => {
    const made = addPortalWebhook(db, {
      url: 'https://hooks.example.com:8443/in',
      actor: TEST_ACTOR,
      allowedPorts: [8443],
    });
    expect(made.host).toBe('hooks.example.com:8443');
    expect(listPortalWebhooks(db)[0]!.host).toBe('hooks.example.com:8443');
    expect(() =>
      addPortalWebhook(db, {
        url: 'https://hooks.example.com:9000/',
        actor: TEST_ACTOR,
        allowedPorts: [8443],
      }),
    ).toThrow(PortalWebhookError);
  });

  it('refuses another port, plain http, an address and a fourth endpoint', () => {
    for (const url of [
      'https://hooks.example.com:8443/x',
      'http://hooks.example.com/x',
      'https://10.0.0.1/x',
      'https://intranet.local/x',
    ]) {
      expect(() => addPortalWebhook(db, { url, actor: TEST_ACTOR })).toThrow(
        PortalWebhookError,
      );
    }
    for (let i = 0; i < 3; i++) {
      addPortalWebhook(db, { url: `https://h${i}.example.com/`, actor: TEST_ACTOR });
    }
    expect(() =>
      addPortalWebhook(db, { url: 'https://h4.example.com/', actor: TEST_ACTOR }),
    ).toThrow(/at most 3/);
  });

  it('removes an endpoint with its queue, and says when there is none', () => {
    const { id } = addPortalWebhook(db, { url: URL_A, actor: TEST_ACTOR });
    anOrder();
    expect(queued()).toHaveLength(1);
    expect(deletePortalWebhook(db, { id, actor: TEST_ACTOR })).toBe(true);
    expect(queued()).toHaveLength(0);
    expect(listPortalWebhooks(db)).toEqual([]);
    expect(deletePortalWebhook(db, { id, actor: TEST_ACTOR })).toBe(false);
  });
});

describe('portal order events (issue #425)', () => {
  it('queues nothing while no endpoint is registered', () => {
    anOrder();
    expect(queued()).toEqual([]);
  });

  it('queues a creation, a pricing and each transition, with ids and states only', () => {
    addPortalWebhook(db, { url: URL_A, actor: TEST_ACTOR });
    const order = anOrder();
    setWordCountAndPrice(db, order.id, 1234, 250, { actor: TEST_ACTOR });
    setStatus(db, order.id, 'cancelled', { actor: TEST_ACTOR });
    const rows = queued();
    expect(rows.map((r) => r.event_type)).toEqual([
      'order.submitted',
      'order.priced',
      'order.cancelled',
    ]);
    const bodies = rows.map((r) => JSON.parse(r.body) as Record<string, unknown>);
    // Only these fields: no price, count, language, file or name can ride along.
    for (const body of bodies) {
      expect(Object.keys(body)).toEqual([
        'id',
        'type',
        'createdAt',
        'orderId',
        'from',
        'to',
      ]);
    }
    expect(bodies.map((b) => [b.orderId, b.from, b.to])).toEqual([
      [order.id, null, 'submitted'],
      [order.id, null, 'submitted'],
      [order.id, 'submitted', 'cancelled'],
    ]);
    // Nothing a client or the admin typed reaches a receiver.
    const all = rows.map((r) => r.body).join('\n');
    for (const leak of ['Invented', 'example.com', 'private note']) {
      expect(all).not.toContain(leak);
    }
  });

  it('queues nothing for an event that rolls back', () => {
    addPortalWebhook(db, { url: URL_A, actor: TEST_ACTOR });
    const order = anOrder();
    expect(() => setStatus(db, order.id, 'delivered', { actor: TEST_ACTOR })).toThrow();
    expect(queued().map((r) => r.event_type)).toEqual(['order.submitted']);
  });

  it('writes one delivery per endpoint, each with its own id', () => {
    addPortalWebhook(db, { url: URL_A, actor: TEST_ACTOR });
    addPortalWebhook(db, { url: 'https://other.example.org/in', actor: TEST_ACTOR });
    anOrder();
    const ids = queued().map((r) => (JSON.parse(r.body) as { id: string }).id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe('sending a portal delivery (issue #425)', () => {
  it('hands out what is due with the secret, and records the attempts', () => {
    const { id, secret } = addPortalWebhook(db, { url: URL_A, actor: TEST_ACTOR });
    expect(enqueuePortalPing(db, id)).toBe(true);
    expect(enqueuePortalPing(db, id + 9)).toBe(false);
    expect(nextPortalWebhookDue(db)).not.toBeNull();
    const [due] = duePortalWebhooks(db, later());
    expect(due).toMatchObject({
      endpointId: id,
      url: URL_A,
      eventType: 'ping',
      attempts: 0,
    });
    // A receiver verifies a portal body exactly as it does a roster one.
    const header = signWebhook(due!.secret, 1_700_000_000, due!.body);
    expect(verifyWebhookSignature(secret, header, due!.body, 1_700_000_000)).toBe(true);

    const fail = { ok: false, httpStatus: 500, error: 'http' } as const;
    expect(settlePortalWebhook(db, due!.id, fail)).toBe('pending');
    expect(duePortalWebhooks(db, new Date())).toEqual([]);
    expect(
      settlePortalWebhook(db, due!.id, { ok: true, httpStatus: 204, error: null }),
    ).toBe('delivered');
    expect(listPortalWebhooks(db)[0]).toMatchObject({
      delivered: 1,
      pending: 0,
      lastStatus: 204,
    });
    expect(() => settlePortalWebhook(db, due!.id, fail)).toThrow(PortalWebhookError);
    expect(prunePortalWebhooks(db, new Date(Date.now() + 15 * 86_400_000))).toBe(1);
  });
});
