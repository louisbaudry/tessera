/**
 * The webhook endpoints and their outbox (`planning/vendor-spec.md`, its #125
 * note). An endpoint is a URL the owner registered; a delivery is a queued POST
 * written in the same transaction as the event it reports, so a committed event
 * is sent at least once and a rolled-back one never is. This module keeps the
 * queue and its bookkeeping; what the body says, how it is signed and which
 * addresses may be called are `vendor-core`'s, and the request itself is the
 * server's.
 */
import type { AuditActor } from '@cat-tool/core';
import {
  eventForStatus,
  generateWebhookSecret,
  MAX_PENDING_WEBHOOKS,
  MAX_WEBHOOK_ENDPOINTS,
  nextAttemptDelayMs,
  serializeWebhookBody,
  validateWebhookUrl,
  WEBHOOK_KEEP_DELIVERED_DAYS,
  WEBHOOK_KEEP_FAILED_DAYS,
  type WebhookBody,
  type WebhookDeliveryStatus,
  type WebhookEventType,
} from '@cat-tool/vendor-core/webhook';
import {
  filterAllows,
  parseEventFilter,
  WEBHOOK_FILTERABLE_EVENTS,
  type AssignmentStatus,
  type WebhookFilterableEvent,
} from '@cat-tool/vendor-core';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import { VendorError } from './error.js';

/** A registered endpoint as the owner sees it: never the secret, never the path or query. */
export interface WebhookEndpointView {
  readonly id: number;
  readonly host: string;
  readonly createdAt: string;
  readonly pending: number;
  readonly delivered: number;
  readonly failed: number;
  /** The HTTP status of the most recent attempt that got an answer, or null. */
  readonly lastStatus: number | null;
  /** When the most recent attempt settled or was last tried, or null. */
  readonly lastAttemptAt: string | null;
  /** The events this endpoint is sent, or null for every one (issue #206). */
  readonly events: readonly WebhookFilterableEvent[] | null;
}

/** An endpoint's filter: null when it has none and is sent every event. */
function endpointEvents(
  db: Database.Database,
  endpointId: number,
): WebhookFilterableEvent[] | null {
  const rows = db
    .prepare('SELECT event_type AS t FROM webhook_endpoint_event WHERE endpoint_id = ?')
    .all(endpointId) as Array<{ t: WebhookFilterableEvent }>;
  if (rows.length === 0) return null;
  const chosen = new Set(rows.map((r) => r.t));
  // In the closed list's order, so a read and a log agree with what was asked.
  return WEBHOOK_FILTERABLE_EVENTS.filter((t) => chosen.has(t));
}

function writeEndpointEvents(
  db: Database.Database,
  endpointId: number,
  events: readonly WebhookFilterableEvent[] | null,
): void {
  db.prepare('DELETE FROM webhook_endpoint_event WHERE endpoint_id = ?').run(endpointId);
  if (events === null) return;
  const insert = db.prepare(
    'INSERT INTO webhook_endpoint_event (endpoint_id, event_type) VALUES (?, ?)',
  );
  for (const t of new Set(events)) insert.run(endpointId, t);
}

function checkedEvents(
  events: readonly WebhookFilterableEvent[] | null | undefined,
): readonly WebhookFilterableEvent[] | null {
  if (events === undefined || events === null) return null;
  const parsed = parseEventFilter(events);
  if (!parsed.ok) throw new VendorError(parsed.reason);
  return parsed.events;
}

/**
 * Registers an endpoint. The URL must pass `validateWebhookUrl` (the address is
 * checked again on every attempt, since DNS can change). Returns the secret
 * exactly once: only this response ever carries it. Logged as `webhook.created`
 * with the host as detail, and the event filter when one is given (issue #206).
 *
 * @param options.events The events the endpoint is sent; absent or null is every one.
 * @throws VendorError for a URL that is not acceptable, an event filter that is
 *   not (empty, unknown, `ping`), or a fourth endpoint.
 */
export function addWebhookEndpoint(
  db: Database.Database,
  options: {
    readonly url: string;
    readonly actor: AuditActor;
    readonly now?: Date;
    readonly events?: readonly WebhookFilterableEvent[] | null;
  },
): { readonly id: number; readonly host: string; readonly secret: string } {
  const checked = validateWebhookUrl(options.url.trim());
  if (!checked.ok) throw new VendorError(checked.reason);
  const events = checkedEvents(options.events);
  const secret = generateWebhookSecret();
  const at = (options.now ?? new Date()).toISOString();
  return db.transaction(() => {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM webhook_endpoint').get() as {
      n: number;
    };
    if (n >= MAX_WEBHOOK_ENDPOINTS) {
      throw new VendorError(`at most ${MAX_WEBHOOK_ENDPOINTS} webhook endpoints`);
    }
    const id = Number(
      db
        .prepare(
          `INSERT INTO webhook_endpoint (url, host, secret, created_at) VALUES (?, ?, ?, ?)`,
        )
        .run(checked.url.toString(), checked.host, secret, at).lastInsertRowid,
    );
    writeEndpointEvents(db, id, events);
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'webhook.created',
      subjectType: 'webhook_endpoint',
      subjectId: String(id),
      detail:
        events === null
          ? { host: checked.host }
          : { host: checked.host, events: [...events] },
    });
    return { id, host: checked.host, secret };
  })();
}

/** Every endpoint with its delivery counts, oldest first. Never the secret or the full URL. */
export function listWebhookEndpoints(db: Database.Database): WebhookEndpointView[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.host, e.created_at AS createdAt,
              (SELECT COUNT(*) FROM webhook_delivery d WHERE d.endpoint_id = e.id AND d.status = 'pending') AS pending,
              (SELECT COUNT(*) FROM webhook_delivery d WHERE d.endpoint_id = e.id AND d.status = 'delivered') AS delivered,
              (SELECT COUNT(*) FROM webhook_delivery d WHERE d.endpoint_id = e.id AND d.status = 'failed') AS failed,
              (SELECT d.last_status FROM webhook_delivery d
                WHERE d.endpoint_id = e.id AND d.last_status IS NOT NULL
                ORDER BY d.rowid DESC LIMIT 1) AS lastStatus,
              (SELECT COALESCE(d.settled_at, d.next_attempt_at) FROM webhook_delivery d
                WHERE d.endpoint_id = e.id AND d.attempts > 0
                ORDER BY d.rowid DESC LIMIT 1) AS lastAttemptAt
         FROM webhook_endpoint e ORDER BY e.id`,
    )
    .all() as Array<Omit<WebhookEndpointView, 'events'>>;
  return rows.map((r) => ({ ...r, events: endpointEvents(db, r.id) }));
}

/**
 * Replaces an endpoint's event filter (issue #206): the events it is sent from
 * now on, or null for every one. A row already queued is sent as it was queued.
 * Logged as `webhook.events_changed` with the old and new lists (null for every
 * event) when they differ; a setting that changes nothing logs nothing.
 *
 * @returns The filter now in force, or `undefined` when there is no such endpoint.
 * @throws VendorError for an empty list, an unknown event or `ping`.
 */
export function setWebhookEvents(
  db: Database.Database,
  options: {
    readonly id: number;
    readonly events: readonly WebhookFilterableEvent[] | null;
    readonly actor: AuditActor;
  },
): readonly WebhookFilterableEvent[] | null | undefined {
  const events = checkedEvents(options.events);
  return db.transaction(() => {
    const exists = db
      .prepare('SELECT 1 FROM webhook_endpoint WHERE id = ?')
      .get(options.id);
    if (!exists) return undefined;
    const before = endpointEvents(db, options.id);
    if (JSON.stringify(before) === JSON.stringify(events)) return events;
    writeEndpointEvents(db, options.id, events);
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'webhook.events_changed',
      subjectType: 'webhook_endpoint',
      subjectId: String(options.id),
      detail: {
        from: before === null ? null : [...before],
        to: events === null ? null : [...events],
      },
    });
    return events;
  })();
}

/**
 * Removes an endpoint and its queue, logged as `webhook.deleted`. Returns false
 * when there is no such endpoint, so a route can answer 404.
 */
export function deleteWebhookEndpoint(
  db: Database.Database,
  options: { readonly id: number; readonly actor: AuditActor },
): boolean {
  return db.transaction(() => {
    const row = db
      .prepare('SELECT host FROM webhook_endpoint WHERE id = ?')
      .get(options.id) as { host: string } | undefined;
    if (!row) return false;
    db.prepare('DELETE FROM webhook_delivery WHERE endpoint_id = ?').run(options.id);
    db.prepare('DELETE FROM webhook_endpoint_event WHERE endpoint_id = ?').run(
      options.id,
    );
    db.prepare('DELETE FROM webhook_endpoint WHERE id = ?').run(options.id);
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'webhook.deleted',
      subjectType: 'webhook_endpoint',
      subjectId: String(options.id),
      detail: { host: row.host },
    });
    return true;
  })();
}

/** What an event is, before it is written once per endpoint. */
export interface WebhookEvent {
  readonly type: WebhookEventType;
  /** When the event happened (ISO), not when it is queued. */
  readonly at: string;
  readonly assignmentId: number | null;
  readonly from: AssignmentStatus | null;
  readonly to: AssignmentStatus | null;
}

function vendorAccountOf(
  db: Database.Database,
  assignmentId: number | null,
): number | null {
  if (assignmentId === null) return null;
  const row = db
    .prepare(
      `SELECT v.account_id AS accountId
         FROM assignment a LEFT JOIN vendor v ON v.id = a.vendor_id WHERE a.id = ?`,
    )
    .get(assignmentId) as { accountId: number | null } | undefined;
  return row?.accountId ?? null;
}

function insertDelivery(
  db: Database.Database,
  endpointId: number,
  event: WebhookEvent,
  vendorAccountId: number | null,
  now: string,
): void {
  const { n } = db
    .prepare(
      `SELECT COUNT(*) AS n FROM webhook_delivery WHERE endpoint_id = ? AND status = 'pending'`,
    )
    .get(endpointId) as { n: number };
  const id = randomUUID();
  const body: WebhookBody = {
    id,
    type: event.type,
    createdAt: event.at,
    assignmentId: event.assignmentId,
    from: event.from,
    to: event.to,
    vendorAccountId,
  };
  const full = n >= MAX_PENDING_WEBHOOKS;
  db.prepare(
    `INSERT INTO webhook_delivery
       (id, endpoint_id, event_type, body, status, attempts, next_attempt_at,
        last_error, created_at, settled_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    id,
    endpointId,
    event.type,
    serializeWebhookBody(body),
    full ? 'failed' : 'pending',
    now,
    full ? 'queue full' : null,
    now,
    full ? now : null,
  );
}

/**
 * Queues `event` for every endpoint whose filter takes it (issue #206: no filter
 * takes every event). Called from inside the transaction that writes the event
 * it reports (`appendEvent`, the payable lock, a deadline notice), so the queue
 * and the log can never disagree. A queue already at `MAX_PENDING_WEBHOOKS` for
 * an endpoint takes the row as `failed` (`queue full`) instead of growing.
 * Returns how many rows were written.
 */
export function enqueueWebhook(
  db: Database.Database,
  event: WebhookEvent,
  now: string = new Date().toISOString(),
): number {
  const endpoints = (
    db.prepare('SELECT id FROM webhook_endpoint ORDER BY id').all() as Array<{
      id: number;
    }>
  ).filter((e) => filterAllows(endpointEvents(db, e.id), event.type));
  if (endpoints.length === 0) return 0;
  const vendorAccountId = vendorAccountOf(db, event.assignmentId);
  for (const e of endpoints) insertDelivery(db, e.id, event, vendorAccountId, now);
  return endpoints.length;
}

/** The event an assignment entering `to` is reported as, for `appendEvent`. */
export function assignmentWebhookEvent(options: {
  readonly assignmentId: number;
  readonly from: AssignmentStatus | null;
  readonly to: AssignmentStatus;
  readonly at: string;
}): WebhookEvent {
  return {
    type: eventForStatus(options.to),
    at: options.at,
    assignmentId: options.assignmentId,
    from: options.from,
    to: options.to,
  };
}

/** Queues a `ping` for one endpoint (the owner's "send a test"). False when there is none. */
export function enqueueWebhookPing(
  db: Database.Database,
  endpointId: number,
  now: Date = new Date(),
): boolean {
  const exists = db
    .prepare('SELECT 1 FROM webhook_endpoint WHERE id = ?')
    .get(endpointId);
  if (!exists) return false;
  const at = now.toISOString();
  insertDelivery(
    db,
    endpointId,
    { type: 'ping', at, assignmentId: null, from: null, to: null },
    null,
    at,
  );
  return true;
}

/** A queued delivery with what is needed to send it. */
export interface DueWebhook {
  readonly id: string;
  readonly endpointId: number;
  readonly url: string;
  readonly secret: string;
  readonly eventType: WebhookEventType;
  readonly body: string;
  readonly attempts: number;
}

/** Pending deliveries whose time has come, oldest first, at most `limit`. */
export function dueWebhooks(db: Database.Database, now: Date, limit = 20): DueWebhook[] {
  return db
    .prepare(
      `SELECT d.id AS id, d.endpoint_id AS endpointId, e.url AS url, e.secret AS secret,
              d.event_type AS eventType, d.body AS body, d.attempts AS attempts
         FROM webhook_delivery d JOIN webhook_endpoint e ON e.id = d.endpoint_id
        WHERE d.status = 'pending' AND d.next_attempt_at <= ?
        ORDER BY d.next_attempt_at, d.rowid LIMIT ?`,
    )
    .all(now.toISOString(), limit) as DueWebhook[];
}

/** The earliest time any pending delivery is due, or null when none is pending. */
export function nextWebhookDue(db: Database.Database): string | null {
  const row = db
    .prepare(
      `SELECT MIN(next_attempt_at) AS at FROM webhook_delivery WHERE status = 'pending'`,
    )
    .get() as { at: string | null };
  return row.at;
}

/** What an attempt came to. */
export interface WebhookAttempt {
  /** True for a `2xx` answer. */
  readonly ok: boolean;
  /** The HTTP status, when the receiver answered. */
  readonly httpStatus: number | null;
  /** A short class (`timeout`, `refused`, `address`, `http`…): never a response body. */
  readonly error: string | null;
}

/**
 * Records one attempt: `delivered` on success; otherwise it is tried again after
 * the next delay, or `failed` for good once the schedule is spent. Returns the
 * state the delivery is in now.
 */
export function settleWebhook(
  db: Database.Database,
  id: string,
  attempt: WebhookAttempt,
  now: Date = new Date(),
): WebhookDeliveryStatus {
  return db.transaction(() => {
    const row = db
      .prepare(
        `SELECT attempts FROM webhook_delivery WHERE id = ? AND status = 'pending'`,
      )
      .get(id) as { attempts: number } | undefined;
    if (!row) throw new VendorError(`no pending webhook delivery ${id}`);
    const attempts = row.attempts + 1;
    const at = now.toISOString();
    if (attempt.ok) {
      db.prepare(
        `UPDATE webhook_delivery
            SET status = 'delivered', attempts = ?, last_status = ?, last_error = NULL, settled_at = ?
          WHERE id = ?`,
      ).run(attempts, attempt.httpStatus, at, id);
      return 'delivered';
    }
    const delay = nextAttemptDelayMs(attempts);
    if (delay === null) {
      db.prepare(
        `UPDATE webhook_delivery
            SET status = 'failed', attempts = ?, last_status = ?, last_error = ?, settled_at = ?
          WHERE id = ?`,
      ).run(attempts, attempt.httpStatus, attempt.error, at, id);
      return 'failed';
    }
    db.prepare(
      `UPDATE webhook_delivery
          SET attempts = ?, last_status = ?, last_error = ?, next_attempt_at = ?
        WHERE id = ?`,
    ).run(
      attempts,
      attempt.httpStatus,
      attempt.error,
      new Date(now.getTime() + delay).toISOString(),
      id,
    );
    return 'pending';
  })();
}

/** A delivery that failed for good, as the owner sees it: never the body or the URL. */
export interface FailedWebhookView {
  /** The delivery's id, the one the receiver dedupes on. */
  readonly id: string;
  readonly eventType: WebhookEventType;
  /** The assignment the event is about, or null (a test). */
  readonly assignmentId: number | null;
  /** When the delivery was queued. */
  readonly queuedAt: string;
  /** When it was given up on. */
  readonly failedAt: string | null;
  readonly attempts: number;
  readonly lastStatus: number | null;
  /** A short class (`timeout`, `http`, `queue full`…), never a response body. */
  readonly lastError: string | null;
}

/** How many failed deliveries `listFailedWebhooks` returns at most. */
export const FAILED_WEBHOOKS_SHOWN = 50;

/**
 * An endpoint's failed deliveries, newest first, at most `FAILED_WEBHOOKS_SHOWN`
 * (issue #206). Returns null when there is no such endpoint.
 */
export function listFailedWebhooks(
  db: Database.Database,
  endpointId: number,
): FailedWebhookView[] | null {
  const exists = db
    .prepare('SELECT 1 FROM webhook_endpoint WHERE id = ?')
    .get(endpointId);
  if (!exists) return null;
  const rows = db
    .prepare(
      `SELECT id, event_type AS eventType, body, created_at AS queuedAt,
              settled_at AS failedAt, attempts, last_status AS lastStatus,
              last_error AS lastError
         FROM webhook_delivery
        WHERE endpoint_id = ? AND status = 'failed'
        ORDER BY COALESCE(settled_at, created_at) DESC, rowid DESC LIMIT ?`,
    )
    .all(endpointId, FAILED_WEBHOOKS_SHOWN) as Array<
    Omit<FailedWebhookView, 'assignmentId'> & { body: string }
  >;
  return rows.map(({ body, ...r }) => ({
    ...r,
    assignmentId: (JSON.parse(body) as WebhookBody).assignmentId,
  }));
}

/** What a redelivery came to. */
export type RedeliveryOutcome =
  | { readonly kind: 'requeued'; readonly requeued: number; readonly left: number }
  /** No such endpoint. */
  | { readonly kind: 'no-endpoint' }
  /** A single delivery named that is not a failed row of this endpoint. */
  | { readonly kind: 'no-delivery' }
  /** A single delivery and no room under the pending ceiling. */
  | { readonly kind: 'full' };

/**
 * Sends failed deliveries again (issue #206): one named row, or every failed row
 * of the endpoint, oldest first. Each goes back to `pending` with its attempts
 * from 0, due at `now`, with the same id and body, so a receiver dedupes it as a
 * retry. The pending ceiling still holds: "all" requeues as many as fit and says
 * how many are left. The filter does not apply. Logged as `webhook.redelivered`
 * with the count (and the delivery id for one row) when anything was requeued.
 */
export function redeliverWebhooks(
  db: Database.Database,
  options: {
    readonly endpointId: number;
    /** One delivery's id; absent for all of the endpoint's failed rows. */
    readonly deliveryId?: string;
    readonly actor: AuditActor;
    readonly now?: Date;
  },
): RedeliveryOutcome {
  const at = (options.now ?? new Date()).toISOString();
  return db.transaction((): RedeliveryOutcome => {
    const exists = db
      .prepare('SELECT 1 FROM webhook_endpoint WHERE id = ?')
      .get(options.endpointId);
    if (!exists) return { kind: 'no-endpoint' };
    const { pending } = db
      .prepare(
        `SELECT COUNT(*) AS pending FROM webhook_delivery WHERE endpoint_id = ? AND status = 'pending'`,
      )
      .get(options.endpointId) as { pending: number };
    const room = Math.max(0, MAX_PENDING_WEBHOOKS - pending);
    const failed = (
      options.deliveryId === undefined
        ? db
            .prepare(
              `SELECT id FROM webhook_delivery WHERE endpoint_id = ? AND status = 'failed'
                ORDER BY created_at, rowid`,
            )
            .all(options.endpointId)
        : db
            .prepare(
              `SELECT id FROM webhook_delivery
                WHERE endpoint_id = ? AND id = ? AND status = 'failed'`,
            )
            .all(options.endpointId, options.deliveryId)
    ) as Array<{ id: string }>;
    if (options.deliveryId !== undefined) {
      if (failed.length === 0) return { kind: 'no-delivery' };
      if (room === 0) return { kind: 'full' };
    }
    const take = failed.slice(0, room);
    const requeue = db.prepare(
      `UPDATE webhook_delivery
          SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL,
              settled_at = NULL
        WHERE id = ? AND status = 'failed'`,
    );
    for (const row of take) requeue.run(at, row.id);
    if (take.length > 0) {
      appendAuditEvent(db, {
        actor: options.actor,
        action: 'webhook.redelivered',
        subjectType: 'webhook_endpoint',
        subjectId: String(options.endpointId),
        detail:
          options.deliveryId === undefined
            ? { count: take.length }
            : { count: 1, delivery: options.deliveryId },
      });
    }
    return { kind: 'requeued', requeued: take.length, left: failed.length - take.length };
  })();
}

/** Drops delivered rows older than 14 days and failed ones older than 30. Returns how many. */
export function pruneWebhooks(db: Database.Database, now: Date = new Date()): number {
  const day = 86_400_000;
  const delivered = new Date(
    now.getTime() - WEBHOOK_KEEP_DELIVERED_DAYS * day,
  ).toISOString();
  const failed = new Date(now.getTime() - WEBHOOK_KEEP_FAILED_DAYS * day).toISOString();
  return (
    db
      .prepare(
        `DELETE FROM webhook_delivery WHERE status = 'delivered' AND settled_at < ?`,
      )
      .run(delivered).changes +
    db
      .prepare(`DELETE FROM webhook_delivery WHERE status = 'failed' AND settled_at < ?`)
      .run(failed).changes
  );
}
