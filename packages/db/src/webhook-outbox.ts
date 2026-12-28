/**
 * The bookkeeping of a webhook outbox, written once for the two files that keep one: a tenant's
 * roster (`vendor/webhooks.ts`, `vendor-spec.md`'s #125 note) and a tenant's portal file
 * (`portal/webhooks.ts`, `portal-v0-spec.md` §5a). Both hold a `webhook_endpoint` and a
 * `webhook_delivery` table of the same shape, so queueing a row, finding what is due, recording an
 * attempt and pruning old rows are the same SQL; what an event is and what its body says stay with
 * each file.
 */
import {
  MAX_PENDING_WEBHOOKS,
  nextAttemptDelayMs,
  WEBHOOK_KEEP_DELIVERED_DAYS,
  WEBHOOK_KEEP_FAILED_DAYS,
  type WebhookAttempt,
  type WebhookDeliveryStatus,
} from '@cat-tool/vendor-core/webhook';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';

/** A queued delivery with what is needed to send it. */
export interface DueDelivery<E extends string = string> {
  readonly id: string;
  readonly endpointId: number;
  readonly url: string;
  readonly secret: string;
  readonly eventType: E;
  readonly body: string;
  readonly attempts: number;
}

/**
 * Writes one delivery for one endpoint. Called inside the transaction of the event it reports. A
 * queue already at `MAX_PENDING_WEBHOOKS` for the endpoint takes the row as `failed`
 * (`queue full`) instead of growing.
 *
 * @param body Builds the exact bytes to send from the delivery's new id.
 * @returns The delivery's id.
 */
export function queueDelivery(
  db: Database.Database,
  endpointId: number,
  eventType: string,
  body: (id: string) => string,
  now: string,
): string {
  const { n } = db
    .prepare(
      `SELECT COUNT(*) AS n FROM webhook_delivery WHERE endpoint_id = ? AND status = 'pending'`,
    )
    .get(endpointId) as { n: number };
  const id = randomUUID();
  const full = n >= MAX_PENDING_WEBHOOKS;
  db.prepare(
    `INSERT INTO webhook_delivery
       (id, endpoint_id, event_type, body, status, attempts, next_attempt_at,
        last_error, created_at, settled_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    id,
    endpointId,
    eventType,
    body(id),
    full ? 'failed' : 'pending',
    now,
    full ? 'queue full' : null,
    now,
    full ? now : null,
  );
  return id;
}

/** Pending deliveries whose time has come, oldest first, at most `limit`. */
export function dueDeliveries<E extends string>(
  db: Database.Database,
  now: Date,
  limit = 20,
): DueDelivery<E>[] {
  return db
    .prepare(
      `SELECT d.id AS id, d.endpoint_id AS endpointId, e.url AS url, e.secret AS secret,
              d.event_type AS eventType, d.body AS body, d.attempts AS attempts
         FROM webhook_delivery d JOIN webhook_endpoint e ON e.id = d.endpoint_id
        WHERE d.status = 'pending' AND d.next_attempt_at <= ?
        ORDER BY d.next_attempt_at, d.rowid LIMIT ?`,
    )
    .all(now.toISOString(), limit) as DueDelivery<E>[];
}

/** The earliest time any pending delivery is due, or null when none is pending. */
export function nextDeliveryDue(db: Database.Database): string | null {
  const row = db
    .prepare(
      `SELECT MIN(next_attempt_at) AS at FROM webhook_delivery WHERE status = 'pending'`,
    )
    .get() as { at: string | null };
  return row.at;
}

/**
 * Records one attempt: `delivered` on success; otherwise it is tried again after the next delay,
 * or `failed` for good once the schedule is spent.
 *
 * @returns The state the delivery is in now, or null when there is no pending delivery `id`.
 */
export function settleDelivery(
  db: Database.Database,
  id: string,
  attempt: WebhookAttempt,
  now: Date,
): WebhookDeliveryStatus | null {
  return db.transaction((): WebhookDeliveryStatus | null => {
    const row = db
      .prepare(
        `SELECT attempts FROM webhook_delivery WHERE id = ? AND status = 'pending'`,
      )
      .get(id) as { attempts: number } | undefined;
    if (!row) return null;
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

/** Drops delivered rows older than 14 days and failed ones older than 30. Returns how many. */
export function pruneDeliveries(db: Database.Database, now: Date): number {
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

/** An endpoint's delivery counts and its last answer, as an admin's list shows them. */
export interface EndpointCounts {
  readonly pending: number;
  readonly delivered: number;
  readonly failed: number;
  readonly lastStatus: number | null;
  readonly lastAttemptAt: string | null;
}

/** The SQL columns of `EndpointCounts`, for a query over `webhook_endpoint e`. */
export const ENDPOINT_COUNT_COLUMNS = `
  (SELECT COUNT(*) FROM webhook_delivery d WHERE d.endpoint_id = e.id AND d.status = 'pending') AS pending,
  (SELECT COUNT(*) FROM webhook_delivery d WHERE d.endpoint_id = e.id AND d.status = 'delivered') AS delivered,
  (SELECT COUNT(*) FROM webhook_delivery d WHERE d.endpoint_id = e.id AND d.status = 'failed') AS failed,
  (SELECT d.last_status FROM webhook_delivery d
    WHERE d.endpoint_id = e.id AND d.last_status IS NOT NULL
    ORDER BY d.rowid DESC LIMIT 1) AS lastStatus,
  (SELECT COALESCE(d.settled_at, d.next_attempt_at) FROM webhook_delivery d
    WHERE d.endpoint_id = e.id AND d.attempts > 0
    ORDER BY d.rowid DESC LIMIT 1) AS lastAttemptAt`;
