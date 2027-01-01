/**
 * A client plan: a monthly word allowance (issue #220, `planning/portal-v0-spec.md` §10).
 *
 * The plan's terms, its months, the balance replayed from its draws and releases, what a plan
 * covers of an order and what the client pays on top. Pure functions, no database, like
 * `pricing.ts`: the balance is derived from the rows whenever it is read and never stored, so it
 * can never disagree with the history that produced it.
 *
 * Money is integer micros, as in the vendor ledger; {@link microsToAmount} is the one place a
 * plan's money becomes the portal's price, a decimal number to the cent.
 */

import { isCalendarDate } from '@cat-tool/core/model';
import { RUSH_PERCENT_MAX, isRushPercent } from './pricing.js';

/** A plan's terms, as the operator set them (spec §10). Never edited: a change is a new plan. */
export interface PlanTerms {
  /** The first day of the plan, `YYYY-MM-DD`, on day 1 to 28 of a month. */
  readonly startsOn: string;
  /** The term, in whole months from the start date. */
  readonly months: number;
  /** The words each month grants. */
  readonly monthlyWords: number;
  /** How many months after its own a month's unused words stay usable. */
  readonly carryOverMonths: number;
  /** The plan's per-word rate in micros: the overage's price, and the base rush is charged on. */
  readonly rateMicros: number;
  /** The per-word price of words beyond the allowance, in micros; `null` for the plan's rate. */
  readonly overageRateMicros: number | null;
  /** The first day the plan is no longer in force, when it was ended early; else `null`. */
  readonly endedOn: string | null;
}

/** The longest term and carry-over accepted, in months: ten years. */
export const PLAN_MAX_MONTHS = 120;
/** The most words one month may grant. */
export const PLAN_MAX_MONTHLY_WORDS = 100_000_000;
/** The highest per-word rate accepted, in micros (1,000 of the portal's currency a word). */
export const PLAN_MAX_RATE_MICROS = 1_000_000_000;

const isWhole = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;

/**
 * What is wrong with a plan's terms, in words a person can act on, or `null` when nothing is.
 * The end date is not checked here: ending a plan is its own write.
 */
export function planTermsProblem(terms: Omit<PlanTerms, 'endedOn'>): string | null {
  if (typeof terms.startsOn !== 'string' || !isCalendarDate(terms.startsOn)) {
    return 'startsOn must be a date written YYYY-MM-DD';
  }
  if (Number(terms.startsOn.slice(8, 10)) > 28) {
    return 'a plan starts on day 1 to 28 of a month, so every month of it begins on the same day';
  }
  if (!isWhole(terms.months, 1, PLAN_MAX_MONTHS)) {
    return `months must be a whole number from 1 to ${PLAN_MAX_MONTHS}`;
  }
  if (!isWhole(terms.monthlyWords, 1, PLAN_MAX_MONTHLY_WORDS)) {
    return `monthlyWords must be a whole number from 1 to ${PLAN_MAX_MONTHLY_WORDS}`;
  }
  if (!isWhole(terms.carryOverMonths, 0, PLAN_MAX_MONTHS)) {
    return `carryOverMonths must be a whole number from 0 to ${PLAN_MAX_MONTHS}`;
  }
  if (!isWhole(terms.rateMicros, 0, PLAN_MAX_RATE_MICROS)) {
    return 'the rate must be a non-negative amount with at most six decimals';
  }
  if (
    terms.overageRateMicros !== null &&
    !isWhole(terms.overageRateMicros, 0, PLAN_MAX_RATE_MICROS)
  ) {
    return 'the overage rate must be a non-negative amount with at most six decimals, or none';
  }
  return null;
}

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/**
 * The first day of the plan's month `k`, `YYYY-MM-DD`. Month 0 begins on the start date and each
 * month on the same day number; a start on day 1 to 28 means no month is ever clamped.
 */
export function planMonthStart(plan: Pick<PlanTerms, 'startsOn'>, k: number): string {
  const year = Number(plan.startsOn.slice(0, 4));
  const month = Number(plan.startsOn.slice(5, 7)) - 1 + k;
  const y = year + Math.floor(month / 12);
  const m = ((month % 12) + 12) % 12;
  return `${pad(y, 4)}-${pad(m + 1, 2)}-${plan.startsOn.slice(8, 10)}`;
}

/** The first day the plan is not in force: its end date, or the day after its term. */
export function planEndsOn(plan: PlanTerms): string {
  const termEnd = planMonthStart(plan, plan.months);
  return plan.endedOn !== null && plan.endedOn < termEnd ? plan.endedOn : termEnd;
}

/** The UTC date of an instant (`YYYY-MM-DDTHH:MM:SS.sssZ`) or a date, `YYYY-MM-DD`. */
const dayOf = (at: string): string => new Date(at).toISOString().slice(0, 10);

/**
 * The plan's month an instant falls in, counted from 0, or `null` when the plan is not in force
 * then: before its start, after its term, or from its end date on.
 *
 * @param at - An ISO 8601 instant, read on its UTC date.
 */
export function planMonthAt(plan: PlanTerms, at: string): number | null {
  const day = dayOf(at);
  if (day < plan.startsOn || day >= planEndsOn(plan)) return null;
  const [y, m, d] = [
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)),
    Number(day.slice(8, 10)),
  ];
  const [y0, m0, d0] = [
    Number(plan.startsOn.slice(0, 4)),
    Number(plan.startsOn.slice(5, 7)),
    Number(plan.startsOn.slice(8, 10)),
  ];
  return (y - y0) * 12 + (m - m0) - (d < d0 ? 1 : 0);
}

/** What a row of a plan's history is (`plan_draw.kind`, a frozen literal in portal v19). */
export const PLAN_DRAW_KINDS = ['draw', 'release'] as const;
export type PlanDrawKind = (typeof PLAN_DRAW_KINDS)[number];

/**
 * One row of a plan's history, as `plan_draw` holds it: a draw of the words an approval covered,
 * or the release of an order's draw when it was cancelled. A release names the order and target
 * whose draw it gives back; its `words` are not read, since what it gives back is what that draw
 * took.
 */
export interface PlanEvent {
  readonly kind: PlanDrawKind;
  readonly orderId: number;
  readonly tgtLang: string;
  readonly words: number;
  /** When it was written, an ISO 8601 instant. */
  readonly at: string;
}

/** One month of a plan as it stands at the moment read. */
export interface PlanMonthBalance {
  readonly month: number;
  readonly startsOn: string;
  /** The first day this month's words can no longer be drawn (capped at the plan's end). */
  readonly expiresOn: string;
  readonly granted: number;
  /** The words drawn from this month, less what releases gave back to it. */
  readonly used: number;
  readonly remaining: number;
  /** Whether the remaining words can no longer be drawn at the moment read. */
  readonly expired: boolean;
}

/** A plan's balance at one moment (spec §10). */
export interface PlanBalance {
  /** The plan's month at that moment, or `null` when it is not in force. */
  readonly month: number | null;
  /** The words a draw could take at that moment. */
  readonly available: number;
  /** Every month granted by then, oldest first. */
  readonly months: readonly PlanMonthBalance[];
}

const usable = (k: number, month: number | null, carry: number): boolean =>
  month !== null && k <= month && month <= k + carry;

/**
 * The balance of a plan at a moment, replayed from its draws and releases (spec §10). A month's
 * words are granted on its first day and stay usable for the plan's carry-over months; a draw takes
 * from the oldest usable month first, never more than is usable, so the balance never goes
 * negative; a release gives back to the months its draw took from, once, so words released after
 * their month expired stay expired.
 *
 * @param events - The plan's rows in the order they were written. Rows after `at` are ignored.
 * @param at - The moment read, an ISO 8601 instant.
 */
export function planBalance(
  plan: PlanTerms,
  events: readonly PlanEvent[],
  at: string,
): PlanBalance {
  const atMs = Date.parse(at);
  const endsOn = planEndsOn(plan);
  const granted: number[] = [];
  const used: number[] = [];
  // Months are granted as the replay reaches them, so a draw only ever sees months begun by then.
  const grantUpTo = (day: string) => {
    for (let k = granted.length; k < plan.months; k++) {
      const start = planMonthStart(plan, k);
      if (start > day || start >= endsOn) break;
      granted.push(plan.monthlyWords);
      used.push(0);
    }
  };
  const taken = new Map<string, Map<number, number>>();
  const key = (e: PlanEvent) => `${e.orderId}\u0000${e.tgtLang}`;

  for (const event of events) {
    if (Date.parse(event.at) > atMs) continue;
    grantUpTo(dayOf(event.at));
    if (event.kind === 'draw') {
      if (taken.has(key(event))) continue;
      const month = planMonthAt(plan, event.at);
      const from = new Map<number, number>();
      let left = Math.max(0, event.words);
      for (let k = 0; k < granted.length && left > 0; k++) {
        if (!usable(k, month, plan.carryOverMonths)) continue;
        const take = Math.min(left, granted[k]! - used[k]!);
        if (take <= 0) continue;
        used[k]! += take;
        from.set(k, take);
        left -= take;
      }
      taken.set(key(event), from);
    } else {
      const from = taken.get(key(event));
      if (!from) continue;
      for (const [k, words] of from) used[k]! -= words;
      // Given back once: a second release of the same draw finds nothing to give.
      taken.set(key(event), new Map());
    }
  }
  grantUpTo(dayOf(at));

  const month = planMonthAt(plan, at);
  const months = granted.map((g, k): PlanMonthBalance => {
    const expiry = planMonthStart(plan, k + plan.carryOverMonths + 1);
    return {
      month: k,
      startsOn: planMonthStart(plan, k),
      expiresOn: expiry < endsOn ? expiry : endsOn,
      granted: g,
      used: used[k]!,
      remaining: g - used[k]!,
      expired: !usable(k, month, plan.carryOverMonths),
    };
  });
  const available = months.reduce((sum, m) => sum + (m.expired ? 0 : m.remaining), 0);
  return { month, available, months };
}

/** The words of one target language an order asks a plan to cover. */
export interface PlanLineWords {
  readonly tgtLang: string;
  readonly words: number;
}

/** What a plan covers of one target language, and the rest. */
export interface PlanCoverageLine extends PlanLineWords {
  readonly covered: number;
  readonly overage: number;
}

/**
 * What a plan covers of an order at a moment: each target in the order given, each taking from
 * what the ones before it left (spec §10, several targets draw once each). Nothing is covered when
 * the plan is not in force then.
 */
export function planCoverage(
  plan: PlanTerms,
  events: readonly PlanEvent[],
  at: string,
  lines: readonly PlanLineWords[],
): PlanCoverageLine[] {
  let available = planBalance(plan, events, at).available;
  return lines.map(({ tgtLang, words }) => {
    const covered = Math.min(words, available);
    available -= covered;
    return { tgtLang, words, covered, overage: words - covered };
  });
}

/** A plan order's price: what the client pays on top of the plan (spec §10). */
export interface PlanPrice {
  readonly lines: ReadonlyArray<PlanCoverageLine & { readonly overagePrice: number }>;
  readonly overageTotal: number;
  /** Rush's percentage of what all the words would cost at the plan's rate; 0 with no rush. */
  readonly rushSurcharge: number;
  readonly total: number;
}

/** Micros to whole cents, half up; the products are whole numbers, so the division is exact. */
const microsToCents = (micros: number): number => Math.round(micros / 10_000);

/**
 * The one conversion from a plan's money to the portal's price (spec §10): integer micros to a
 * decimal amount, to the cent, half up.
 *
 * @throws RangeError for a negative or non-finite amount.
 */
export function microsToAmount(micros: number): number {
  if (!(micros >= 0) || !Number.isFinite(micros)) {
    throw new RangeError(`an amount must be a non-negative finite number, got ${micros}`);
  }
  return microsToCents(micros) / 100;
}

/**
 * A decimal amount a person typed (`0.12`) as integer micros, or `null` for anything that is not a
 * non-negative amount with at most six decimals.
 */
export function parseAmountMicros(text: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(text);
  if (!match) return null;
  return Number(match[1]) * 1_000_000 + Number((match[2] ?? '').padEnd(6, '0'));
}

const product = (a: number, b: number): number => {
  const n = a * b;
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(
      `an amount of ${a} words at ${b} micros is too large to price exactly`,
    );
  }
  return n;
};

/**
 * What a client on a plan pays on top of it for one order (spec §10, Louis 2027-01-01): nothing for
 * a covered word, the overage at the plan's overage rate (else its rate), and rush charged on top as
 * its percentage of what every word of the order would cost at the plan's rate, covered or not. No
 * pair's rate or minimum price applies. Each line and the surcharge are rounded to the cent, and the
 * total is their sum.
 *
 * @param rushPercent - The order's rush percentage, or `null` for none.
 * @throws RangeError for a rush percentage that is not one, or amounts too large to price exactly.
 */
export function planPrice(
  plan: PlanTerms,
  lines: readonly PlanCoverageLine[],
  rushPercent: number | null,
): PlanPrice {
  if (rushPercent !== null && !isRushPercent(rushPercent)) {
    throw new RangeError(
      `a rush surcharge must be a whole percentage from 1 to ${RUSH_PERCENT_MAX}, got ${rushPercent}`,
    );
  }
  const overageRate = plan.overageRateMicros ?? plan.rateMicros;
  const priced = lines.map((line) => ({
    ...line,
    cents: microsToCents(product(line.overage, overageRate)),
  }));
  const overageCents = priced.reduce((sum, l) => sum + l.cents, 0);
  const allWords = lines.reduce((sum, l) => sum + l.words, 0);
  const rushCents =
    rushPercent === null
      ? 0
      : microsToCents(product(product(allWords, plan.rateMicros), rushPercent) / 100);
  return {
    lines: priced.map(({ cents, ...line }) => ({ ...line, overagePrice: cents / 100 })),
    overageTotal: overageCents / 100,
    rushSurcharge: rushCents / 100,
    total: (overageCents + rushCents) / 100,
  };
}
