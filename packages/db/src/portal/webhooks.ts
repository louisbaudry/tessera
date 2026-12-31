/**
 * A portal's webhook endpoints and their outbox (issue #425, `planning/portal-v0-spec.md` §5a). An
 * endpoint is a URL the admin registered; a delivery is a queued POST written in the same
 * transaction as the order event it reports, so a committed event is sent at least once and a
 * rolled-back one never is. The file is the tenant's own, so the endpoints are too: nothing here
 * filters by tenant. The URL rules and the signature are `vendor-core/webhook`'s, the body
 * `portal-core`'s, the bookkeeping `webhook-outbox.ts`'s and the request the portal server's.
 */
import type { AuditActor } from '@cat-tool/core';
import {
  portalEventForStatus,
  serializePortalWebhookBody,
  type OrderStatus,
  type PortalWebhookEvent,
} from '@cat-tool/portal-core';
import {
  generateWebhookSecret,
  MAX_WEBHOOK_ENDPOINTS,
  validateWebhookUrl,
  type WebhookAttempt,
  type WebhookDeliveryStatus,
} from '@cat-tool/vendor-core/webhook';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import {
  dueDeliveries,
  ENDPOINT_COUNT_COLUMNS,
  nextDeliveryDue,
  pruneDeliveries,
  queueDelivery,
  settleDelivery,
  type DueDelivery,
  type EndpointCounts,
} from '../webhook-outbox.js';

/** A URL or a count the portal refuses, with the reason to show the admin. */
export class PortalWebhookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortalWebhookError';
  }
}

/** A registered endpoint as the admin sees it: never the secret, never the path or query. */
export interface PortalWebhookEndpointView extends EndpointCounts {
  readonly id: number;
  /** The URL's host, with its port when that is not 443. */
  readonly host: string;
  readonly createdAt: string;
}

/**
 * Registers an endpoint. The URL must pass `validateWebhookUrl` (https, 443 or a port the operator lists, a public
 * host name); the addresses it resolves to are checked by the caller before this and again on
 * every attempt. Logged as `webhook.created` with the host as detail.
 *
 * @returns The endpoint's id, its host and its secret: only this answer ever carries the secret.
 * @throws PortalWebhookError for a URL that is not acceptable or a fourth endpoint.
 */
export function addPortalWebhook(
  db: Database.Database,
  options: {
    readonly url: string;
    readonly actor: AuditActor;
    readonly now?: Date;
    /** The operator's ports besides 443 (issue #457); absent is 443 only. */
    readonly allowedPorts?: readonly number[];
  },
): { readonly id: number; readonly host: string; readonly secret: string } {
  const checked = validateWebhookUrl(
    options.url.trim(),
    options.allowedPorts ? { allowedPorts: options.allowedPorts } : {},
  );
  if (!checked.ok) throw new PortalWebhookError(checked.reason);
  // What the list and the log show: the host, with its port when it is not 443 (issue #457), so
  // two receivers on one host can be told apart. `URL.host` omits the default port.
  const shown = checked.url.host;
  const secret = generateWebhookSecret();
  const at = (options.now ?? new Date()).toISOString();
  return db.transaction(() => {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM webhook_endpoint').get() as {
      n: number;
    };
    if (n >= MAX_WEBHOOK_ENDPOINTS) {
      throw new PortalWebhookError(`at most ${MAX_WEBHOOK_ENDPOINTS} webhook endpoints`);
    }
    const id = Number(
      db
        .prepare(
          `INSERT INTO webhook_endpoint (url, host, secret, created_at) VALUES (?, ?, ?, ?)`,
        )
        .run(checked.url.toString(), shown, secret, at).lastInsertRowid,
    );
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'webhook.created',
      subjectType: 'webhook_endpoint',
      subjectId: String(id),
      detail: { host: shown },
    });
    return { id, host: shown, secret };
  })();
}

/** Every endpoint with its delivery counts, oldest first. Never the secret or the full URL. */
export function listPortalWebhooks(db: Database.Database): PortalWebhookEndpointView[] {
  return db
    .prepare(
      `SELECT e.id, e.host, e.created_at AS createdAt, ${ENDPOINT_COUNT_COLUMNS}
         FROM webhook_endpoint e ORDER BY e.id`,
    )
    .all() as PortalWebhookEndpointView[];
}

/**
 * Removes an endpoint and its queue, logged as `webhook.deleted`.
 *
 * @returns False when there is no such endpoint, so a route can answer 404.
 */
export function deletePortalWebhook(
  db: Database.Database,
  options: { readonly id: number; readonly actor: AuditActor },
): boolean {
  return db.transaction(() => {
    const row = db
      .prepare('SELECT host FROM webhook_endpoint WHERE id = ?')
      .get(options.id) as { host: string } | undefined;
    if (!row) return false;
    db.prepare('DELETE FROM webhook_delivery WHERE endpoint_id = ?').run(options.id);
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

/** What an order event is, before it is written once per endpoint. */
export interface PortalOrderWebhookEvent {
  readonly type: PortalWebhookEvent;
  /** When the event happened (ISO), not when it is queued. */
  readonly at: string;
  readonly orderId: number | null;
  readonly from: OrderStatus | null;
  readonly to: OrderStatus | null;
}

function queueFor(
  db: Database.Database,
  endpointId: number,
  event: PortalOrderWebhookEvent,
  now: string,
): void {
  queueDelivery(
    db,
    endpointId,
    event.type,
    (id) =>
      serializePortalWebhookBody({
        id,
        type: event.type,
        createdAt: event.at,
        orderId: event.orderId,
        from: event.from,
        to: event.to,
      }),
    now,
  );
}

/**
 * Queues `event` for every endpoint. Called from inside the transaction that writes the event it
 * reports (`insertOrderEvent`, a pricing), so the queue and the order's history can never disagree.
 *
 * @returns How many rows were written.
 */
export function enqueuePortalWebhook(
  db: Database.Database,
  event: PortalOrderWebhookEvent,
  now: string = new Date().toISOString(),
): number {
  const endpoints = db
    .prepare('SELECT id FROM webhook_endpoint ORDER BY id')
    .all() as Array<{
    id: number;
  }>;
  for (const e of endpoints) queueFor(db, e.id, event, now);
  return endpoints.length;
}

/** The event an order entering `to` (from `from`, null at creation) is queued as. */
export function enqueueOrderTransition(
  db: Database.Database,
  options: {
    readonly orderId: number;
    readonly from: OrderStatus | null;
    readonly to: OrderStatus;
    readonly at: string;
  },
): number {
  return enqueuePortalWebhook(db, {
    type: portalEventForStatus(options.to),
    at: options.at,
    orderId: options.orderId,
    from: options.from,
    to: options.to,
  });
}

/**
 * Queues a `ping` for one endpoint (the admin's "send a test").
 *
 * @returns False when there is no such endpoint.
 */
export function enqueuePortalPing(
  db: Database.Database,
  endpointId: number,
  now: Date = new Date(),
): boolean {
  const exists = db
    .prepare('SELECT 1 FROM webhook_endpoint WHERE id = ?')
    .get(endpointId);
  if (!exists) return false;
  const at = now.toISOString();
  queueFor(db, endpointId, { type: 'ping', at, orderId: null, from: null, to: null }, at);
  return true;
}

/** A queued portal delivery with what is needed to send it. */
export type DuePortalWebhook = DueDelivery<PortalWebhookEvent>;

/** Pending deliveries whose time has come, oldest first, at most `limit`. */
export function duePortalWebhooks(
  db: Database.Database,
  now: Date,
  limit = 20,
): DuePortalWebhook[] {
  return dueDeliveries<PortalWebhookEvent>(db, now, limit);
}

/** The earliest time any pending delivery is due, or null when none is pending. */
export function nextPortalWebhookDue(db: Database.Database): string | null {
  return nextDeliveryDue(db);
}

/**
 * Records one attempt (`webhook-outbox.ts`'s `settleDelivery`).
 *
 * @returns The state the delivery is in now.
 * @throws PortalWebhookError when there is no pending delivery `id`.
 */
export function settlePortalWebhook(
  db: Database.Database,
  id: string,
  attempt: WebhookAttempt,
  now: Date = new Date(),
): WebhookDeliveryStatus {
  const status = settleDelivery(db, id, attempt, now);
  if (status === null) throw new PortalWebhookError(`no pending webhook delivery ${id}`);
  return status;
}

/** Drops delivered rows older than 14 days and failed ones older than 30. Returns how many. */
export function prunePortalWebhooks(
  db: Database.Database,
  now: Date = new Date(),
): number {
  return pruneDeliveries(db, now);
}
