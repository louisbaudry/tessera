/**
 * What the vendor's screens decide, kept out of the components (backlog
 * #52; vendor-spec.md §7): which answers a job offers, how a tier's words and
 * rate read side by side, how money and a deadline are written. Pure, so it is
 * proved in node. The lifecycle is `vendor-core`'s: which button a job shows is
 * asked of `transitionAssignment`, never re-encoded here.
 */
import {
  CAPACITY_STATUSES,
  computePayable,
  DECLINE_REASONS,
  RATE_TIERS,
  transitionAssignment,
  type AssignmentStatus,
  type CapacityStatus,
  type DeadlineState,
  type DeclineReason,
  type RateTier,
} from '@cat-tool/vendor-core';

export type VendorVerb = 'claim' | 'accept' | 'decline' | 'start' | 'deliver';

/** The status each vendor verb moves a job to (the routes' own table, `server/src/assignments.ts`). */
const TARGET: Record<VendorVerb, AssignmentStatus> = {
  claim: 'claimed',
  accept: 'accepted',
  decline: 'declined',
  start: 'in_progress',
  deliver: 'delivered',
};

/** In the order they are offered: the forward move first, declining last. */
const VERB_ORDER: readonly VendorVerb[] = [
  'claim',
  'accept',
  'start',
  'deliver',
  'decline',
];

export const VERB_LABEL: Record<VendorVerb, string> = {
  claim: 'Claim this job',
  accept: 'Accept',
  decline: 'Decline',
  start: 'Start work',
  deliver: 'Deliver',
};

/**
 * How a decline's reason reads, to the vendor choosing it and to the owner counting it
 * (issue #423). A `Record` over the union, so a reason added in `vendor-core` fails
 * typecheck here until it has words.
 */
export const DECLINE_REASON_LABEL: Record<DeclineReason, string> = {
  no_capacity: 'No time: busy, or the deadline is too tight',
  rate: 'The rate is too low',
  subject: 'Outside my field',
  language_pair: 'Not my language pair',
  other: 'Another reason',
};

/** The reasons in the order the decline form offers them. */
export const DECLINE_REASON_CHOICES: readonly DeclineReason[] = DECLINE_REASONS;

/** The longest note a move carries (the server's own limit, `db/vendor/assignments.ts`). */
export const DECLINE_NOTE_LIMIT = 2000;

/**
 * What a decline sends from the form's two fields: the reason chosen (`''` for none) and
 * the note as typed. A blank note is no note; neither is ever required.
 */
export function declineRequest(
  reason: DeclineReason | '',
  note: string,
): { reason: DeclineReason | null; note: string | null } {
  const trimmed = note.trim();
  return { reason: reason === '' ? null : reason, note: trimmed === '' ? null : trimmed };
}

/** The answers a vendor may give a job in this status: exactly the edges the machine has for them. */
export function availableVerbs(status: AssignmentStatus): VendorVerb[] {
  return VERB_ORDER.filter((verb) => {
    try {
      transitionAssignment(status, TARGET[verb], 'vendor');
      return true;
    } catch {
      return false;
    }
  });
}

/** Whether the vendor works in the editor on a job in this status. */
export const isWorkable = (status: AssignmentStatus): boolean =>
  status === 'accepted' || status === 'in_progress' || status === 'delivered';

export const STATUS_LABEL: Record<AssignmentStatus, string> = {
  offered: 'Offered to you',
  pool_open: 'Open to claim',
  claimed: 'Claimed, not yet accepted',
  accepted: 'Accepted',
  declined: 'Declined',
  in_progress: 'In progress',
  delivered: 'Delivered',
  reviewed: 'Reviewed',
};

export const TIER_LABEL: Record<RateTier, string> = {
  no_match: 'No match',
  fuzzy_50_74: 'Fuzzy 50–74%',
  fuzzy_75_84: 'Fuzzy 75–84%',
  fuzzy_85_94: 'Fuzzy 85–94%',
  fuzzy_95_99: 'Fuzzy 95–99%',
  exact: '100% and repetitions',
  ice: 'In-context (101%)',
};

/** The feed's groups, in the order §7 puts them: what needs an answer first. */
export const FEED_GROUPS = [
  { key: 'needsResponse', title: 'Needs your answer' },
  { key: 'claimable', title: 'Open to claim' },
  { key: 'active', title: 'Under way' },
  { key: 'delivered', title: 'Delivered' },
] as const;
export type FeedGroupKey = (typeof FEED_GROUPS)[number]['key'];

export interface RateEntry {
  readonly src: string;
  readonly tgt: string;
  readonly tier: RateTier;
  readonly rateMicros: number;
  readonly currency: string;
}

export interface TierRow {
  readonly tier: RateTier;
  readonly label: string;
  readonly words: number;
  /** Null when the vendor's card has no rate for this tier at the offer's date. */
  readonly rate: RateEntry | null;
}

/**
 * The job's words by tier beside the vendor's own rate for each: the offer
 * screen's table (vendor-spec decision 11). A row per tier that has words, in
 * tier order. **No amount and no total**: decision 10 leaves the sum to the
 * vendor on the offer, and it is a fact only once the job is delivered.
 */
export function tierRows(
  words: Readonly<Partial<Record<RateTier, number>>>,
  rateCard: readonly RateEntry[],
): TierRow[] {
  return RATE_TIERS.flatMap((tier) => {
    const n = words[tier] ?? 0;
    if (n <= 0) return [];
    return [
      {
        tier,
        label: TIER_LABEL[tier],
        words: n,
        rate: rateCard.find((r) => r.tier === tier) ?? null,
      },
    ];
  });
}

/** An amount in micros of a currency unit, as money: `80000` micros of EUR is "€0.08". */
export function formatMicros(micros: number, currency: string, locale?: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(micros / 1_000_000);
}

/** A deadline as a date and time, or "No deadline". */
export function formatDeadline(
  iso: string | null,
  locale?: string,
  timeZone?: string,
): string {
  if (iso === null) return 'No deadline';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...(timeZone ? { timeZone } : {}),
  });
}

/** A job's deadline state in words, for its chip (issue #209). */
export const DEADLINE_STATE_LABEL: Record<DeadlineState, string> = {
  due_soon: 'Due soon',
  overdue: 'Overdue',
};

const URGENCY: Record<DeadlineState, number> = { overdue: 0, due_soon: 1 };

/**
 * A feed group with its urgent jobs first (issue #209): overdue, then due soon,
 * then the rest, each in the order it came (the server's, newest offer first).
 *
 * @param jobs - One group of the feed.
 * @returns A new array; the input is not changed.
 */
export function byUrgency<T extends { readonly deadlineState: DeadlineState | null }>(
  jobs: readonly T[],
): T[] {
  const rank = (job: T) => (job.deadlineState === null ? 2 : URGENCY[job.deadlineState]);
  // Array.prototype.sort is stable, so equal ranks keep the server's order.
  return [...jobs].sort((a, b) => rank(a) - rank(b));
}

/** What a job pays if it is delivered as scoped: the offer's words at the offer's rates. */
export interface Forecast {
  readonly currency: string;
  readonly totalMicros: number;
  /** Words with no rate on the card: left out of the total. */
  readonly unpricedWords: number;
}

/**
 * The amount the delivery will lock, read before it does (vendor-spec decision
 * 10, `#53`). It comes from the frozen analysis and the card as it stood at
 * the offer, never from the segments being confirmed: an edit clears a
 * segment's `origin`, so the tier of work done cannot be read back, and a
 * figure that rose with each confirmation would be a guess. Null when nothing
 * is priced, or the card prices the job in two currencies (a sum in none).
 */
export function forecast(
  words: Readonly<Partial<Record<RateTier, number>>>,
  rateCard: readonly RateEntry[],
): Forecast | null {
  const rows = tierRows(words, rateCard);
  const currencies = new Set(rows.flatMap((r) => (r.rate ? [r.rate.currency] : [])));
  const [currency] = [...currencies];
  if (currencies.size !== 1 || currency === undefined) return null;
  const rates: Partial<Record<RateTier, number>> = {};
  for (const r of rows) if (r.rate) rates[r.tier] = r.rate.rateMicros;
  const p = computePayable(words, rates as Parameters<typeof computePayable>[1]);
  return {
    currency,
    totalMicros: p.totalMicros,
    unpricedWords: p.unpriced.reduce((n, tier) => n + (words[tier] ?? 0), 0),
  };
}

/** The vendor's own words for their capacity (decision 8), in the order they are offered. */
export const CAPACITY_LABEL: Record<CapacityStatus, string> = {
  available: 'Available',
  busy: 'Busy',
  away: 'Away',
};

export const CAPACITY_OPTIONS: readonly CapacityStatus[] = CAPACITY_STATUSES;

/** Whether a note typed in the box is a change to what is saved: blanks do not count. */
export const noteChanged = (typed: string, saved: string | null): boolean =>
  typed.trim() !== (saved ?? '');
