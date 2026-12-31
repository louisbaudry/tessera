/** The webhook endpoints and their outbox (backlog #125; vendor-spec.md, its #125 note). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { InvalidAssignmentTransitionError } from '@cat-tool/vendor-core';
import {
  MAX_PENDING_WEBHOOKS,
  MAX_WEBHOOK_ENDPOINTS,
  WEBHOOK_RETRY_DELAYS_MS,
} from '@cat-tool/vendor-core/webhook';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents } from '../audit/events.js';
import {
  acceptAssignment,
  addVendor,
  addWebhookEndpoint,
  createDirectOffer,
  createVendorFile,
  deleteWebhookEndpoint,
  deliverAssignment,
  dueWebhooks,
  enqueueWebhookPing,
  FAILED_WEBHOOKS_SHOWN,
  listFailedWebhooks,
  listWebhookEndpoints,
  moveAssignment,
  nextWebhookDue,
  postToPool,
  pruneWebhooks,
  redeliverWebhooks,
  setVendorRate,
  setWebhookEvents,
  settleWebhook,
  startAssignment,
} from './index.js';

const NOW = new Date('2026-03-01T10:00:00Z');
const owner = { ...TEST_ACTOR, label: 'owner' };
const who = { ...TEST_ACTOR, label: 'vendor' };
const URL1 = 'https://hooks.example.com/in/secret-token?x=1';

let dir: string;
let db: Database;
let ana: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-webhooks-'));
  db = createVendorFile(join(dir, 'vendors.ctv'), { generator: 'test' });
  ana = addVendor(db, { accountId: 10, actor: TEST_ACTOR }).id;
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const endpoint = (url = URL1) => addWebhookEndpoint(db, { url, actor: owner, now: NOW });
const rows = () =>
  db
    .prepare(
      'SELECT id, event_type AS type, body, status, attempts FROM webhook_delivery ORDER BY rowid',
    )
    .all() as Array<{
    id: string;
    type: string;
    body: string;
    status: string;
    attempts: number;
  }>;

describe('registering an endpoint', () => {
  it('returns the secret once and never lists it, nor the path or query', () => {
    const made = endpoint();
    expect(made.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(made.host).toBe('hooks.example.com');
    const listed = listWebhookEndpoints(db);
    expect(listed).toEqual([
      expect.objectContaining({ id: made.id, host: 'hooks.example.com', pending: 0 }),
    ]);
    const json = JSON.stringify(listed);
    expect(json).not.toContain(made.secret);
    expect(json).not.toContain('secret-token');
  });

  it('logs the host alone, with the session as actor, and never the secret or the token', () => {
    const made = endpoint();
    const events = listEvents(db, { subjectType: 'webhook_endpoint' }).filter(
      (e) => e.action === 'webhook.created',
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ subjectId: String(made.id) });
    const text = JSON.stringify(events[0]);
    expect(text).toContain('hooks.example.com');
    expect(text).not.toContain(made.secret);
    expect(text).not.toContain('secret-token');
  });

  it('refuses a URL the server would not call, and a fourth endpoint', () => {
    for (const bad of [
      'http://hooks.example.com/',
      'https://127.0.0.1/',
      'https://hooks.example.com:8443/',
      'https://user:pw@hooks.example.com/',
      'not a url',
    ]) {
      expect(() => endpoint(bad), bad).toThrow();
    }
    for (let i = 0; i < MAX_WEBHOOK_ENDPOINTS; i++)
      endpoint(`https://h${i}.example.com/`);
    expect(() => endpoint('https://h9.example.com/')).toThrow(/at most/);
  });

  it('takes a port the operator allows, and stores the URL with it (issue #457)', () => {
    const url = 'https://hooks.example.com:8443/in';
    const made = addWebhookEndpoint(db, {
      url,
      actor: owner,
      now: NOW,
      allowedPorts: [8443],
    });
    expect(made.host).toBe('hooks.example.com:8443');
    expect(
      (
        db.prepare('SELECT url FROM webhook_endpoint WHERE id = ?').get(made.id) as {
          url: string;
        }
      ).url,
    ).toBe(url);
    expect(() =>
      addWebhookEndpoint(db, {
        url: 'https://hooks.example.com:9000/',
        actor: owner,
        allowedPorts: [8443],
      }),
    ).toThrow(/443 or one this server allows \(8443\)/);
  });

  it('is removed with its queue, logged, and a second removal says there was none', () => {
    const made = endpoint();
    enqueueWebhookPing(db, made.id, NOW);
    expect(rows()).toHaveLength(1);
    expect(deleteWebhookEndpoint(db, { id: made.id, actor: owner })).toBe(true);
    expect(rows()).toHaveLength(0);
    expect(listWebhookEndpoints(db)).toEqual([]);
    expect(
      listEvents(db, { subjectType: 'webhook_endpoint' }).some(
        (e) => e.action === 'webhook.deleted',
      ),
    ).toBe(true);
    expect(deleteWebhookEndpoint(db, { id: made.id, actor: owner })).toBe(false);
  });
});

describe('the outbox', () => {
  it('queues nothing while no endpoint is registered', () => {
    createDirectOffer(db, { projectName: 'p', vendorId: ana, actor: owner, now: NOW });
    expect(rows()).toHaveLength(0);
  });

  it('writes one row per endpoint for every assignment event, with ids and states only', () => {
    endpoint();
    endpoint('https://other.example.com/hook');
    const a = createDirectOffer(db, {
      projectName: 'client-acme-brochure',
      vendorId: ana,
      instructions: 'Keep it formal for the Acme account.',
      actor: owner,
      now: NOW,
    });
    acceptAssignment(db, { assignmentId: a.id, vendorId: ana, actor: who, now: NOW });
    const sent = rows();
    expect(sent.map((r) => r.type)).toEqual([
      'assignment.offered',
      'assignment.offered',
      'assignment.accepted',
      'assignment.accepted',
    ]);
    const accepted = JSON.parse(sent[2]!.body);
    expect(accepted).toEqual({
      id: sent[2]!.id,
      type: 'assignment.accepted',
      createdAt: NOW.toISOString(),
      assignmentId: a.id,
      from: 'offered',
      to: 'accepted',
      vendorAccountId: 10,
    });
    // nothing a person typed is in what is sent
    for (const r of sent) {
      expect(r.body).not.toMatch(/acme|formal|brochure/i);
    }
  });

  it('reports a pool post with no vendor account yet', () => {
    endpoint();
    postToPool(db, { projectName: 'p', vendorIds: [ana], actor: owner, now: NOW });
    expect(JSON.parse(rows()[0]!.body)).toMatchObject({
      type: 'assignment.pool_open',
      vendorAccountId: null,
    });
  });

  it('is written in the transaction of the event: a refused move leaves no row behind', () => {
    endpoint();
    const a = createDirectOffer(db, {
      projectName: 'p',
      vendorId: ana,
      actor: owner,
      now: NOW,
    });
    const before = rows().length;
    expect(() =>
      deliverAssignment(db, {
        assignmentId: a.id,
        vendorId: ana,
        pair: null,
        actor: who,
        now: NOW,
      }),
    ).toThrow(InvalidAssignmentTransitionError); // an offer cannot be delivered
    expect(rows()).toHaveLength(before);
    const events = (
      db.prepare('SELECT COUNT(*) AS n FROM assignment_event').get() as { n: number }
    ).n;
    expect(rows()).toHaveLength(events); // one endpoint: one row per event, always
  });

  it('adds payable.locked beside the delivery that locked it, and not when nothing was priced', () => {
    endpoint();
    setVendorRate(db, {
      vendorId: ana,
      pair: { src: 'en', tgt: 'de' },
      tier: 'no_match',
      rateMicros: 80_000,
      currency: 'EUR',
      effectiveFrom: '2026-03-01',
      actor: owner,
      now: NOW,
    });
    const a = createDirectOffer(db, {
      projectName: 'p',
      vendorId: ana,
      analysis: { no_match: 100 },
      actor: owner,
      now: NOW,
    });
    acceptAssignment(db, { assignmentId: a.id, vendorId: ana, actor: who, now: NOW });
    startAssignment(db, { assignmentId: a.id, vendorId: ana, actor: who, now: NOW });
    deliverAssignment(db, {
      assignmentId: a.id,
      vendorId: ana,
      pair: { src: 'en', tgt: 'de' },
      actor: who,
      now: NOW,
    });
    const types = rows().map((r) => r.type);
    expect(types.slice(-2)).toEqual(['assignment.delivered', 'payable.locked']);
    const locked = JSON.parse(rows().at(-1)!.body);
    expect(locked).toMatchObject({ assignmentId: a.id, from: null, to: null });
    expect(JSON.stringify(locked)).not.toMatch(/EUR|8000|amount|total/i);

    // a job with no analysis delivers without a payable, and so reports none
    const b = createDirectOffer(db, {
      projectName: 'q',
      vendorId: ana,
      actor: owner,
      now: NOW,
    });
    for (const to of ['accepted', 'in_progress', 'delivered'] as const) {
      moveAssignment(db, {
        assignmentId: b.id,
        vendorId: ana,
        to,
        by: 'vendor',
        actor: who,
        now: NOW,
      });
    }
    expect(rows().filter((r) => r.type === 'payable.locked')).toHaveLength(1);
  });

  it('refuses new rows for an endpoint whose queue is full instead of growing', () => {
    const made = endpoint();
    for (let i = 0; i < MAX_PENDING_WEBHOOKS; i++) enqueueWebhookPing(db, made.id, NOW);
    enqueueWebhookPing(db, made.id, NOW);
    const all = rows();
    expect(all.filter((r) => r.status === 'pending')).toHaveLength(MAX_PENDING_WEBHOOKS);
    expect(all.at(-1)).toMatchObject({ status: 'failed' });
    expect(listWebhookEndpoints(db)[0]).toMatchObject({
      pending: MAX_PENDING_WEBHOOKS,
      failed: 1,
    });
  });

  it('answers a test for an endpoint that is not there with false', () => {
    expect(enqueueWebhookPing(db, 99, NOW)).toBe(false);
  });
});

describe('attempts', () => {
  it('delivers on a 2xx and leaves it settled', () => {
    const made = endpoint();
    enqueueWebhookPing(db, made.id, NOW);
    const [due] = dueWebhooks(db, NOW);
    expect(due).toMatchObject({
      endpointId: made.id,
      url: expect.stringContaining('hooks.example.com'),
    });
    expect(due!.secret).toBe(made.secret);
    expect(
      settleWebhook(db, due!.id, { ok: true, httpStatus: 204, error: null }, NOW),
    ).toBe('delivered');
    expect(dueWebhooks(db, new Date(NOW.getTime() + 1e10))).toEqual([]);
    expect(listWebhookEndpoints(db)[0]).toMatchObject({
      delivered: 1,
      pending: 0,
      lastStatus: 204,
    });
    // a settled delivery cannot be settled again
    expect(() =>
      settleWebhook(db, due!.id, { ok: true, httpStatus: 200, error: null }, NOW),
    ).toThrow();
  });

  it('retries on the schedule and gives up after the sixth failure', () => {
    const made = endpoint();
    enqueueWebhookPing(db, made.id, NOW);
    const id = dueWebhooks(db, NOW)[0]!.id;
    let clock = NOW.getTime();
    for (let attempt = 1; attempt <= 5; attempt++) {
      const state = settleWebhook(
        db,
        id,
        { ok: false, httpStatus: 503, error: 'http' },
        new Date(clock),
      );
      expect(state).toBe('pending');
      const delay = WEBHOOK_RETRY_DELAYS_MS[attempt - 1]!;
      // not due a moment early, due at the delay
      expect(dueWebhooks(db, new Date(clock + delay - 1))).toEqual([]);
      clock += delay;
      expect(dueWebhooks(db, new Date(clock))).toHaveLength(1);
    }
    expect(
      settleWebhook(
        db,
        id,
        { ok: false, httpStatus: null, error: 'timeout' },
        new Date(clock),
      ),
    ).toBe('failed');
    expect(rows()[0]).toMatchObject({ status: 'failed', attempts: 6 });
    expect(dueWebhooks(db, new Date(clock + 1e11))).toEqual([]);
    expect(nextWebhookDue(db)).toBeNull();
  });

  it('tells when the next one is due', () => {
    const made = endpoint();
    expect(nextWebhookDue(db)).toBeNull();
    enqueueWebhookPing(db, made.id, NOW);
    expect(nextWebhookDue(db)).toBe(NOW.toISOString());
  });

  it('prunes delivered rows after 14 days and failed ones after 30', () => {
    const made = endpoint();
    for (let i = 0; i < 2; i++) enqueueWebhookPing(db, made.id, NOW);
    const [d, f] = dueWebhooks(db, NOW);
    settleWebhook(db, d!.id, { ok: true, httpStatus: 200, error: null }, NOW);
    db.prepare(`UPDATE webhook_delivery SET attempts = 5 WHERE id = ?`).run(f!.id);
    settleWebhook(db, f!.id, { ok: false, httpStatus: 500, error: 'http' }, NOW);
    const day = 86_400_000;
    expect(pruneWebhooks(db, new Date(NOW.getTime() + 13 * day))).toBe(0);
    expect(pruneWebhooks(db, new Date(NOW.getTime() + 15 * day))).toBe(1); // the delivered one
    expect(pruneWebhooks(db, new Date(NOW.getTime() + 29 * day))).toBe(0);
    expect(pruneWebhooks(db, new Date(NOW.getTime() + 31 * day))).toBe(1); // the failed one
    expect(rows()).toHaveLength(0);
  });
});

/** Gives up on a delivery: six failed attempts, the last at `at`. */
function failForGood(id: string, at = NOW): void {
  for (let i = 0; i < 6; i++) {
    settleWebhook(db, id, { ok: false, httpStatus: 503, error: 'http' }, at);
  }
}

describe('an endpoint’s event filter (issue #206)', () => {
  it('sends every event to an endpoint with no filter, as before', () => {
    const made = endpoint();
    expect(listWebhookEndpoints(db)[0]!.events).toBeNull();
    createDirectOffer(db, { projectName: 'p', vendorId: ana, actor: owner, now: NOW });
    expect(rows().map((r) => r.type)).toEqual(['assignment.offered']);
    expect(made.id).toBeGreaterThan(0);
  });

  it('queues only the chosen events, and a test whatever the filter', () => {
    const only = addWebhookEndpoint(db, {
      url: URL1,
      actor: owner,
      now: NOW,
      events: ['assignment.accepted'],
    });
    endpoint('https://other.example.com/hook');
    const a = createDirectOffer(db, {
      projectName: 'p',
      vendorId: ana,
      actor: owner,
      now: NOW,
    });
    acceptAssignment(db, { assignmentId: a.id, vendorId: ana, actor: who, now: NOW });
    enqueueWebhookPing(db, only.id, NOW);
    const byEndpoint = db
      .prepare(
        'SELECT endpoint_id AS e, event_type AS t FROM webhook_delivery ORDER BY rowid',
      )
      .all();
    expect(byEndpoint).toEqual([
      { e: only.id + 1, t: 'assignment.offered' },
      { e: only.id, t: 'assignment.accepted' },
      { e: only.id + 1, t: 'assignment.accepted' },
      { e: only.id, t: 'ping' },
    ]);
  });

  it('logs a filter given at registration in the creation, and a change with both lists', () => {
    const made = addWebhookEndpoint(db, {
      url: URL1,
      actor: owner,
      now: NOW,
      events: ['payable.locked', 'assignment.offered', 'payable.locked'],
    });
    expect(listWebhookEndpoints(db)[0]!.events).toEqual([
      'assignment.offered',
      'payable.locked',
    ]);
    expect(
      setWebhookEvents(db, { id: made.id, events: ['assignment.overdue'], actor: owner }),
    ).toEqual(['assignment.overdue']);
    expect(setWebhookEvents(db, { id: made.id, events: null, actor: owner })).toBeNull();
    // the same setting again changes nothing and logs nothing
    expect(setWebhookEvents(db, { id: made.id, events: null, actor: owner })).toBeNull();
    const log = listEvents(db, { subjectType: 'webhook_endpoint' }).filter((e) =>
      e.action.startsWith('webhook.'),
    );
    expect(log.map((e) => [e.action, JSON.parse(e.detail ?? 'null')])).toEqual([
      [
        'webhook.created',
        { host: 'hooks.example.com', events: ['assignment.offered', 'payable.locked'] },
      ],
      [
        'webhook.events_changed',
        { from: ['assignment.offered', 'payable.locked'], to: ['assignment.overdue'] },
      ],
      ['webhook.events_changed', { from: ['assignment.overdue'], to: null }],
    ]);
    expect(listWebhookEndpoints(db)[0]!.events).toBeNull();
  });

  it('refuses an empty list, ping and an unknown event, and changes nothing', () => {
    const made = endpoint();
    for (const events of [[], ['ping'], ['assignment.nope']]) {
      expect(() =>
        setWebhookEvents(db, {
          id: made.id,
          events: events as never,
          actor: owner,
        }),
      ).toThrow();
      expect(() =>
        addWebhookEndpoint(db, { url: URL1, actor: owner, events: events as never }),
      ).toThrow();
    }
    expect(listWebhookEndpoints(db)).toHaveLength(1);
    expect(listWebhookEndpoints(db)[0]!.events).toBeNull();
  });

  it('answers undefined for an endpoint that is not there', () => {
    expect(
      setWebhookEvents(db, { id: 99, events: ['payable.locked'], actor: owner }),
    ).toBeUndefined();
  });

  it('leaves a row already queued alone when the filter changes', () => {
    const made = endpoint();
    createDirectOffer(db, { projectName: 'p', vendorId: ana, actor: owner, now: NOW });
    setWebhookEvents(db, { id: made.id, events: ['payable.locked'], actor: owner });
    expect(dueWebhooks(db, NOW).map((d) => d.eventType)).toEqual(['assignment.offered']);
  });

  it('goes with its endpoint', () => {
    const made = addWebhookEndpoint(db, {
      url: URL1,
      actor: owner,
      events: ['payable.locked'],
    });
    expect(deleteWebhookEndpoint(db, { id: made.id, actor: owner })).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM webhook_endpoint_event').get()).toEqual({
      n: 0,
    });
  });
});

describe('failed deliveries and sending them again (issue #206)', () => {
  it('lists an endpoint’s failed rows, newest first, without the body or the URL', () => {
    const made = endpoint();
    const a = createDirectOffer(db, {
      projectName: 'client-acme',
      vendorId: ana,
      actor: owner,
      now: NOW,
    });
    enqueueWebhookPing(db, made.id, NOW);
    const [first, second] = dueWebhooks(db, NOW);
    failForGood(first!.id, NOW);
    failForGood(second!.id, new Date(NOW.getTime() + 1000));
    const failed = listFailedWebhooks(db, made.id)!;
    expect(failed).toEqual([
      {
        id: second!.id,
        eventType: 'ping',
        assignmentId: null,
        queuedAt: NOW.toISOString(),
        failedAt: new Date(NOW.getTime() + 1000).toISOString(),
        attempts: 6,
        lastStatus: 503,
        lastError: 'http',
      },
      expect.objectContaining({
        id: first!.id,
        eventType: 'assignment.offered',
        assignmentId: a.id,
      }),
    ]);
    expect(JSON.stringify(failed)).not.toMatch(/acme|secret-token|hooks\.example/);
    expect(listFailedWebhooks(db, 99)).toBeNull();
  });

  it('shows at most the newest fifty', () => {
    const made = endpoint();
    for (let i = 0; i < FAILED_WEBHOOKS_SHOWN + 3; i++)
      enqueueWebhookPing(db, made.id, NOW);
    for (const d of dueWebhooks(db, NOW, 1000)) failForGood(d.id);
    expect(listFailedWebhooks(db, made.id)).toHaveLength(FAILED_WEBHOOKS_SHOWN);
  });

  it('sends one row again as the same delivery, with the retry schedule from the start', () => {
    const made = endpoint();
    enqueueWebhookPing(db, made.id, NOW);
    const id = dueWebhooks(db, NOW)[0]!.id;
    const body = rows()[0]!.body;
    failForGood(id);
    const later = new Date(NOW.getTime() + 3_600_000);
    expect(
      redeliverWebhooks(db, {
        endpointId: made.id,
        deliveryId: id,
        actor: owner,
        now: later,
      }),
    ).toEqual({ kind: 'requeued', requeued: 1, left: 0 });
    expect(rows()[0]).toMatchObject({ id, body, status: 'pending', attempts: 0 });
    expect(dueWebhooks(db, later).map((d) => d.id)).toEqual([id]);
    expect(listWebhookEndpoints(db)[0]).toMatchObject({ failed: 0, pending: 1 });
    // a first failure after a redelivery is retried, not given up on
    expect(
      settleWebhook(db, id, { ok: false, httpStatus: 500, error: 'http' }, later),
    ).toBe('pending');
    const log = listEvents(db, { subjectType: 'webhook_endpoint' }).filter(
      (e) => e.action === 'webhook.redelivered',
    );
    expect(log.map((e) => [e.subjectId, JSON.parse(e.detail ?? 'null')])).toEqual([
      [String(made.id), { count: 1, delivery: id }],
    ]);
  });

  it('refuses a row that is not a failed one of this endpoint', () => {
    const made = endpoint();
    const other = endpoint('https://other.example.com/hook');
    enqueueWebhookPing(db, made.id, NOW);
    enqueueWebhookPing(db, other.id, NOW);
    const [mine, theirs] = dueWebhooks(db, NOW);
    failForGood(theirs!.id);
    // pending, not failed
    expect(
      redeliverWebhooks(db, { endpointId: made.id, deliveryId: mine!.id, actor: owner }),
    ).toEqual({ kind: 'no-delivery' });
    // another endpoint's failed row
    expect(
      redeliverWebhooks(db, {
        endpointId: made.id,
        deliveryId: theirs!.id,
        actor: owner,
      }),
    ).toEqual({ kind: 'no-delivery' });
    expect(redeliverWebhooks(db, { endpointId: 99, actor: owner })).toEqual({
      kind: 'no-endpoint',
    });
    expect(
      listEvents(db, { subjectType: 'webhook_endpoint' }).some(
        (e) => e.action === 'webhook.redelivered',
      ),
    ).toBe(false);
  });

  it('sends all failed rows again, oldest first, as many as fit under the ceiling', () => {
    const made = endpoint();
    for (let i = 0; i < 4; i++) enqueueWebhookPing(db, made.id, NOW);
    const ids = dueWebhooks(db, NOW).map((d) => d.id);
    for (const id of ids) failForGood(id);
    // fill the queue to two short of the ceiling
    for (let i = 0; i < MAX_PENDING_WEBHOOKS - 2; i++)
      enqueueWebhookPing(db, made.id, NOW);
    expect(
      redeliverWebhooks(db, { endpointId: made.id, actor: owner, now: NOW }),
    ).toEqual({
      kind: 'requeued',
      requeued: 2,
      left: 2,
    });
    const status = (id: string) =>
      (
        db.prepare('SELECT status FROM webhook_delivery WHERE id = ?').get(id) as {
          status: string;
        }
      ).status;
    expect(ids.map(status)).toEqual(['pending', 'pending', 'failed', 'failed']);
    // full now: one row is refused, all of them sends none
    expect(
      redeliverWebhooks(db, { endpointId: made.id, deliveryId: ids[2]!, actor: owner }),
    ).toEqual({ kind: 'full' });
    expect(redeliverWebhooks(db, { endpointId: made.id, actor: owner })).toEqual({
      kind: 'requeued',
      requeued: 0,
      left: 2,
    });
    const log = listEvents(db, { subjectType: 'webhook_endpoint' }).filter(
      (e) => e.action === 'webhook.redelivered',
    );
    expect(log.map((e) => JSON.parse(e.detail ?? 'null'))).toEqual([{ count: 2 }]);
  });

  it('sends a failed row again even when the filter now leaves its event out', () => {
    const made = endpoint();
    createDirectOffer(db, { projectName: 'p', vendorId: ana, actor: owner, now: NOW });
    failForGood(dueWebhooks(db, NOW)[0]!.id);
    setWebhookEvents(db, { id: made.id, events: ['payable.locked'], actor: owner });
    expect(
      redeliverWebhooks(db, { endpointId: made.id, actor: owner, now: NOW }),
    ).toEqual({
      kind: 'requeued',
      requeued: 1,
      left: 0,
    });
    expect(dueWebhooks(db, NOW).map((d) => d.eventType)).toEqual(['assignment.offered']);
  });
});
