/**
 * Order lifecycle (portal-v0-spec.md §2).
 *
 * The state machine lives here, once, so a route handler never encodes
 * "which transitions are legal" itself — the same discipline
 * `CLAUDE.md` requires for other frozen, cross-cutting facts.
 */

import { primarySubtag } from '@cat-tool/core';

export const ORDER_STATUSES = [
  'submitted',
  'approved',
  'in_progress',
  'delivered',
  'cancelled',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Terminal states have no outgoing transitions. */
const TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  submitted: ['approved', 'cancelled'],
  approved: ['in_progress', 'cancelled'],
  in_progress: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

export class InvalidTransitionError extends Error {
  constructor(from: OrderStatus, to: OrderStatus) {
    super(`cannot transition order from "${from}" to "${to}"`);
    this.name = 'InvalidTransitionError';
  }
}

/** Throws `InvalidTransitionError` if `from -> to` is not a legal move. */
export function assertValidTransition(from: OrderStatus, to: OrderStatus): void {
  if (!TRANSITIONS[from].includes(to)) {
    throw new InvalidTransitionError(from, to);
  }
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Why an order's price may not be set or approved (portal-v0-spec.md §2,
 * §3; backlog #63). One error type for the pricing rules, the way
 * `InvalidTransitionError` is the one for transitions, so a route maps
 * both to 409 without knowing which rule refused.
 */
export class OrderPricingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrderPricingError';
  }
}

/**
 * An order may be priced while `submitted`. Once approved, the price the
 * client approved is the price. The one exception is an order approved
 * or in progress with no price at all, which only the admin path could
 * produce before #63: it may be priced once, so it can be invoiced.
 */
export function assertCanPrice(status: OrderStatus, currentPrice: number | null): void {
  if (status === 'submitted') return;
  if (currentPrice === null && (status === 'approved' || status === 'in_progress'))
    return;
  throw new OrderPricingError(
    currentPrice === null
      ? `cannot price an order that is ${status}`
      : `cannot re-price an order that is ${status}: its price is settled`,
  );
}

/** What an order holds that an approval is consent to (portal-v0-spec.md §2, §2b). */
export interface ApprovableTerms {
  readonly price: number | null;
  /** The day the admin committed to, `YYYY-MM-DD`, or `null` for none. */
  readonly deliveryDate: string | null;
}

/** What the approver's page showed, as far as the request says. */
export interface SeenTerms {
  readonly price?: number;
  /** The delivery date shown; `null` or absent beside a price means none was shown. */
  readonly deliveryDate?: string | null;
}

/**
 * Approval needs a price, and, when the approver says what it saw (the client always does),
 * that price and that delivery date (issue #160). A mismatch means the order was re-priced or
 * re-dated after the approver's page loaded: approving it would record consent to terms nobody
 * showed them. An approver who names a price and no date saw no date, so an order that has one
 * is a mismatch too. An approval that says nothing of what it saw is held to neither.
 *
 * @throws {OrderPricingError} for an order with no price, or terms other than the ones seen.
 */
export function assertCanApprove(order: ApprovableTerms, seen: SeenTerms = {}): void {
  if (order.price === null) {
    throw new OrderPricingError('cannot approve an order that has no price yet');
  }
  if (seen.price !== undefined && seen.price !== order.price) {
    throw new OrderPricingError(
      `the order's price is now ${order.price}, not the ${seen.price} shown: reload and approve again`,
    );
  }
  if (seen.price === undefined && seen.deliveryDate === undefined) return;
  const shown = seen.deliveryDate ?? null;
  if (shown !== order.deliveryDate) {
    throw new OrderPricingError(
      `the order's delivery date is now ${order.deliveryDate ?? 'not set'}, not the ${shown ?? 'none'} shown: reload and approve again`,
    );
  }
}

/**
 * Why an approval may not be recorded (portal-v0-spec.md §2a; issue #221).
 * Its own type, mapped to a 400 by the route: the request left something
 * out, which is not a conflict with the order's state.
 */
export class OrderApprovalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrderApprovalError';
  }
}

/** The longest account of how a client approved: a sentence or two, not a document. */
export const APPROVAL_NOTE_MAX = 500;

/**
 * The note stored for an approval **recorded by someone other than the
 * client** (the admin, for a client who agreed by email or on the phone).
 *
 * An approval is the client's consent to a price. The client's own approve
 * route proves it by the client's link; when anyone else records it, the only
 * trace of the consent is what they say about it, so they must say **how the
 * client gave it**. The stored note opens with words that keep the two apart
 * in the order's history: this one was recorded for the client, not made by
 * them.
 *
 * @param how what the person recording it typed ("by email, 21 November")
 * @returns the note for the order's event
 * @throws {OrderApprovalError} when `how` is missing, blank or over
 *   {@link APPROVAL_NOTE_MAX} characters
 */
export function recordedApprovalNote(how: string | undefined): string {
  const said = (how ?? '').trim();
  if (said === '') {
    throw new OrderApprovalError(
      'say how the client approved (for example "by email, 21 November")',
    );
  }
  if (said.length > APPROVAL_NOTE_MAX) {
    throw new OrderApprovalError(
      `how the client approved must be at most ${APPROVAL_NOTE_MAX} characters`,
    );
  }
  return `approval recorded by the admin: ${said}`;
}

/**
 * Why an order cannot be an update of another (portal-v0-spec.md §4a;
 * backlog #163). Its own type, mapped to a 400 by the route: a client
 * naming the wrong order made a mistake in the request, which is not a
 * conflict with the order's state the way {@link OrderPricingError} is.
 */
export class OrderUpdateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrderUpdateError';
  }
}

/** What an update order needs to know about the order it updates. */
export interface UpdateBase {
  readonly clientId: number;
  readonly srcLang: string;
  readonly status: OrderStatus;
}

/**
 * An order may be an update of another only if that one is the same
 * client's, **delivered** (there is a translation to update), and in the
 * same source language by primary subtag (`en-GB` to `en-US` is the same
 * text). A missing order and another client's get one message, so the
 * answer cannot be used to ask which order numbers exist.
 */
export function assertCanUpdate(
  base: UpdateBase | null,
  update: { readonly clientId: number; readonly srcLang: string },
): void {
  if (base === null || base.clientId !== update.clientId) {
    throw new OrderUpdateError('updateOf must be one of your own delivered orders');
  }
  if (base.status !== 'delivered') {
    throw new OrderUpdateError(
      `updateOf must be a delivered order, not one that is ${base.status}`,
    );
  }
  if (primarySubtag(base.srcLang) !== primarySubtag(update.srcLang)) {
    throw new OrderUpdateError(
      'an update must have the same source language as the order it updates',
    );
  }
}
