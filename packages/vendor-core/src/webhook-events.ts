/**
 * The names of the webhook events (`planning/vendor-spec.md`, its #125 note) and
 * an endpoint's filter over them (its issue #206 note). Kept apart from
 * `webhook.ts`, which needs `node:crypto` and `node:net`, so the SPA can offer
 * the same list the server checks: this module is in the package index, that one
 * is a subpath the SPA never imports.
 */

/**
 * Every event an endpoint receives: a status entered, a deadline coming up or
 * passed (#155), the payable locking, and a test.
 */
export const WEBHOOK_EVENT_TYPES = [
  'assignment.offered',
  'assignment.pool_open',
  'assignment.claimed',
  'assignment.accepted',
  'assignment.declined',
  'assignment.in_progress',
  'assignment.delivered',
  'assignment.reviewed',
  'assignment.deadline_soon',
  'assignment.overdue',
  'payable.locked',
  'ping',
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/**
 * The events an endpoint can choose among: every one but `ping`, which is sent
 * only when the owner asks for a test on that endpoint, so no filter stops it.
 * A frozen literal in the vendor schema's v12 migration.
 */
export const WEBHOOK_FILTERABLE_EVENTS = WEBHOOK_EVENT_TYPES.filter(
  (t): t is Exclude<WebhookEventType, 'ping'> => t !== 'ping',
);
export type WebhookFilterableEvent = Exclude<WebhookEventType, 'ping'>;

/** Whether `value` names an event an endpoint can choose. */
export function isFilterableEvent(value: unknown): value is WebhookFilterableEvent {
  return (
    typeof value === 'string' &&
    (WEBHOOK_FILTERABLE_EVENTS as readonly string[]).includes(value)
  );
}

/** A filter as read from a request: null is every event. */
export type EventFilterResult =
  | { readonly ok: true; readonly events: readonly WebhookFilterableEvent[] | null }
  | { readonly ok: false; readonly reason: string };

/**
 * Reads an endpoint's event filter from untrusted input. `undefined` and `null`
 * mean every event; otherwise an array of event names, at least one, each named
 * once in the result and in `WEBHOOK_FILTERABLE_EVENTS`'s order (so two
 * orderings of one choice are one stored value and one logged value).
 *
 * @param value What the request carried.
 * @returns The events, null for every event, or the reason the value is refused.
 */
export function parseEventFilter(value: unknown): EventFilterResult {
  if (value === undefined || value === null) return { ok: true, events: null };
  if (!Array.isArray(value)) {
    return { ok: false, reason: 'events must be a list of event names, or null for all' };
  }
  if (value.length === 0) {
    return {
      ok: false,
      reason: 'choose at least one event, or remove the endpoint to stop them all',
    };
  }
  for (const v of value) {
    if (!isFilterableEvent(v)) {
      return {
        ok: false,
        reason: `unknown event ${typeof v === 'string' ? JSON.stringify(v.slice(0, 64)) : 'name'}`,
      };
    }
  }
  const chosen = new Set<string>(value as string[]);
  return {
    ok: true,
    events: WEBHOOK_FILTERABLE_EVENTS.filter((t) => chosen.has(t)),
  };
}

/** Whether an endpoint with `filter` (null: every event) is sent an event of `type`. */
export function filterAllows(
  filter: readonly WebhookFilterableEvent[] | null,
  type: WebhookEventType,
): boolean {
  if (type === 'ping' || filter === null) return true;
  return filter.includes(type);
}
