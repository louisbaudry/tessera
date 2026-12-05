/**
 * What the owner's Webhooks section says (backlog #125; `vendor-spec.md`, its #125
 * note): how an endpoint's deliveries read, and the few lines a receiver needs to
 * check a signature. Pure, so it is proved in node. What is sent, signed and
 * retried is the server's and `vendor-core`'s; nothing here re-derives it.
 */
import {
  isReminderLead,
  MAX_REMINDER_LEAD_HOURS,
  WEBHOOK_FILTERABLE_EVENTS,
  type WebhookEventType,
  type WebhookFilterableEvent,
} from '@cat-tool/vendor-core';

import type { FailedWebhookView, WebhookView } from './api.js';

/** The most endpoints an owner may register; the server enforces it, this only sets expectations. */
export const MAX_ENDPOINTS = 3;

/** Shown once beside the new secret: how a receiver verifies what it gets. */
export const SIGNATURE_HELP = [
  'Each request carries X-Tessera-Signature: t=<unix seconds>,v1=<hex>.',
  'v1 is the HMAC-SHA256, keyed with the secret, of "<t>.<raw request body>".',
  'Recompute it, compare in constant time, and refuse a t more than 5 minutes from now.',
  'A delivery can arrive more than once: dedupe on the "id" in the body (also in X-Tessera-Delivery).',
] as const;

const plural = (n: number, one: string, many: string): string =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * An endpoint's counts in words, failures first because they are the ones to act
 * on: "2 failed, 1 waiting to retry, 14 delivered", or "Nothing sent yet".
 */
export function deliverySummary(
  w: Pick<WebhookView, 'pending' | 'delivered' | 'failed'>,
): string {
  const parts = [
    ...(w.failed > 0 ? [`${w.failed.toLocaleString()} failed`] : []),
    ...(w.pending > 0 ? [`${w.pending.toLocaleString()} waiting`] : []),
    ...(w.delivered > 0 ? [`${w.delivered.toLocaleString()} delivered`] : []),
  ];
  return parts.length === 0 ? 'Nothing sent yet' : parts.join(', ');
}

/** The receiver's last answer, e.g. "last answer 503", or null when it never answered. */
export function lastAnswer(w: Pick<WebhookView, 'lastStatus'>): string | null {
  return w.lastStatus === null ? null : `last answer ${w.lastStatus}`;
}

/** Whether an endpoint needs the owner's attention: something failed for good. */
export function needsAttention(w: Pick<WebhookView, 'failed'>): boolean {
  return w.failed > 0;
}

/** Why the form cannot be sent yet, or null. The server checks the rest and says why. */
export function urlProblem(url: string, existing: number): string | null {
  if (existing >= MAX_ENDPOINTS) {
    return `You can register ${plural(MAX_ENDPOINTS, 'endpoint', 'endpoints')}: remove one first.`;
  }
  const text = url.trim();
  if (text === '') return 'Enter the address that should receive the events.';
  if (!/^https:\/\//i.test(text)) return 'The address must start with https://';
  return null;
}

/** Why the reminder field cannot be saved, or null. The text is what the owner typed. */
export function leadProblem(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return 'Enter a number of hours, or 0 for no reminder.';
  if (!/^\d+$/.test(trimmed) || !isReminderLead(Number(trimmed))) {
    return `Use a whole number of hours from 0 to ${MAX_REMINDER_LEAD_HOURS}.`;
  }
  return null;
}

/** The reminder setting in words: "No reminder", "1 hour before", "2 days before". */
export function leadSummary(hours: number): string {
  if (hours === 0) return 'No reminder before a deadline';
  if (hours % 24 === 0) {
    const days = hours / 24;
    return `Reminder ${days === 1 ? '1 day' : `${days} days`} before a deadline`;
  }
  return `Reminder ${hours === 1 ? '1 hour' : `${hours} hours`} before a deadline`;
}

/** Each event as the owner reads it (issue #206); a new event fails this typecheck until named. */
export const EVENT_LABELS: Record<WebhookEventType, string> = {
  'assignment.offered': 'Offered',
  'assignment.pool_open': 'Posted to the pool',
  'assignment.claimed': 'Claimed',
  'assignment.accepted': 'Accepted',
  'assignment.declined': 'Declined',
  'assignment.in_progress': 'Started',
  'assignment.delivered': 'Delivered',
  'assignment.reviewed': 'Reviewed',
  'assignment.deadline_soon': 'Deadline coming up',
  'assignment.overdue': 'Overdue',
  'payable.locked': 'Payable locked',
  ping: 'Test',
};

/** The events an owner can choose among, in the server's order. */
export const CHOOSABLE_EVENTS: readonly WebhookFilterableEvent[] =
  WEBHOOK_FILTERABLE_EVENTS;

/** An endpoint's filter in words: "Every event", or "Only: Accepted, Overdue". */
export function eventsSummary(events: readonly WebhookFilterableEvent[] | null): string {
  if (events === null) return 'Every event';
  return `Only: ${events.map((e) => EVENT_LABELS[e]).join(', ')}`;
}

/** What the owner has ticked: every event (new ones included), or only these. */
export interface EventChoice {
  readonly every: boolean;
  readonly chosen: ReadonlySet<WebhookFilterableEvent>;
}

/** The choice an endpoint's stored filter starts the form at. */
export function choiceFrom(
  events: readonly WebhookFilterableEvent[] | null,
): EventChoice {
  return { every: events === null, chosen: new Set(events ?? []) };
}

/** Why the choice cannot be saved, or null. The server checks it again. */
export function choiceProblem(choice: EventChoice): string | null {
  if (!choice.every && choice.chosen.size === 0) {
    return 'Choose at least one event, or remove the address to stop them all.';
  }
  return null;
}

/** What is sent to the server for a choice: null for every event, else the list in order. */
export function eventsToSave(choice: EventChoice): WebhookFilterableEvent[] | null {
  if (choice.every) return null;
  return CHOOSABLE_EVENTS.filter((e) => choice.chosen.has(e));
}

/**
 * A failed delivery in a line, without its time (the screen formats that):
 * "Accepted, assignment 12: 6 attempts, last answer 503" or "Test: 1 attempt, timeout".
 */
export function failedLine(
  f: Pick<
    FailedWebhookView,
    'eventType' | 'assignmentId' | 'attempts' | 'lastStatus' | 'lastError'
  >,
): string {
  const what =
    f.assignmentId === null
      ? EVENT_LABELS[f.eventType]
      : `${EVENT_LABELS[f.eventType]}, assignment ${f.assignmentId}`;
  const tries =
    f.attempts === 0
      ? 'not sent: the queue was full'
      : plural(f.attempts, 'attempt', 'attempts');
  const why =
    f.lastStatus !== null
      ? `last answer ${f.lastStatus}`
      : f.lastError !== null && f.attempts > 0
        ? f.lastError
        : null;
  return `${what}: ${tries}${why ? `, ${why}` : ''}`;
}

/** What a redelivery did, in words. */
export function redeliveredNote(r: { requeued: number; left: number }): string {
  if (r.requeued === 0 && r.left === 0) return 'Nothing to send again';
  const sent = `${plural(r.requeued, 'delivery', 'deliveries')} sent again`;
  return r.left === 0
    ? sent
    : `${sent}; ${r.left.toLocaleString()} left until the queue drains`;
}
