/**
 * What a portal webhook says (issue #425, `planning/portal-v0-spec.md` §5a): the events an order
 * reports and the body a receiver reads. Ids and states only, never a client's name or address, a
 * price, a word count, a file or a note. Pure; how a body is signed, which URLs may be called and
 * the request itself are shared with the CAT server (`@cat-tool/vendor-core/webhook`,
 * `@cat-tool/webhook-http`).
 */

import { ORDER_STATUSES, type OrderStatus } from './order.js';

/** Every event a portal endpoint can be sent; a frozen literal in portal schema v16. */
export const PORTAL_WEBHOOK_EVENTS = [
  'ping',
  'order.priced',
  ...ORDER_STATUSES.map((s) => `order.${s}` as const),
] as const;
export type PortalWebhookEvent = (typeof PORTAL_WEBHOOK_EVENTS)[number];

/** The event an order entering `status` is reported as. */
export function portalEventForStatus(status: OrderStatus): PortalWebhookEvent {
  return `order.${status}`;
}

/** What the receiver reads. */
export interface PortalWebhookBody {
  /** The delivery's own id: the receiver dedupes on it (delivery is at least once). */
  readonly id: string;
  readonly type: PortalWebhookEvent;
  /** ISO timestamp of the event, not of the attempt. */
  readonly createdAt: string;
  /** Null for `ping`. */
  readonly orderId: number | null;
  /** The status the order left: null at creation, for a pricing and for `ping`. */
  readonly from: OrderStatus | null;
  /** The status it entered, or the one it was priced in; null for `ping`. */
  readonly to: OrderStatus | null;
}

/**
 * The exact bytes that are signed and sent: one fixed key order, so a receiver can re-sign. Only
 * the fields named here are written, so a field added to the type later reaches no receiver until
 * this function says so.
 *
 * @param body The body.
 * @returns Its JSON.
 */
export function serializePortalWebhookBody(body: PortalWebhookBody): string {
  return JSON.stringify({
    id: body.id,
    type: body.type,
    createdAt: body.createdAt,
    orderId: body.orderId,
    from: body.from,
    to: body.to,
  });
}
