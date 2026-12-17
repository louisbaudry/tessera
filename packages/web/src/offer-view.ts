/**
 * What the offer screen says about each roster vendor (issue #434, `vendor-spec.md`'s #434 note): do
 * they fit the job, what would their card pay for it, and, for an admin, what margin that leaves at the
 * client's price. Pure, so it is proved in node.
 *
 * The fit is the eligibility read's and the pay and margin are the server's (`offerEstimate`,
 * `vendor-core/src/estimate.ts`): this module joins the two reads by account and words them, and never
 * adds, subtracts or converts. Both are advice: every vendor on the roster keeps an Offer button,
 * whatever their fit or estimate, because the inputs are hand-set values that go stale.
 */
import type {
  EstimateGap,
  ExclusionReason,
  MarginGap,
  MarginPrice,
  RateTier,
  VendorRecord,
} from '@cat-tool/vendor-core';

import { formatMicros } from './jobs.js';
import { acceptanceLabel, onTimeLabel } from './vendor-record.js';

/** One vendor of `GET /api/vendors/eligibility`. */
export interface FitVendor {
  readonly accountId: number;
  readonly displayName: string | null;
  readonly pairRecord: VendorRecord;
  readonly reasons?: readonly ExclusionReason[];
}

/** `GET /api/vendors/eligibility`. */
export interface EligibilityView {
  readonly pair: { readonly src: string; readonly tgt: string };
  readonly eligible: readonly FitVendor[];
  readonly excluded: readonly FitVendor[];
}

/** One vendor of `GET /api/vendors/estimates`. */
export interface VendorEstimate {
  readonly accountId: number;
  readonly displayName: string | null;
  readonly pay: {
    readonly currency: string | null;
    readonly totalMicros: number;
    readonly unpriced: readonly RateTier[];
  } | null;
  readonly gap: EstimateGap | null;
  readonly margin: {
    readonly marginMicros: number | null;
    readonly gap: MarginGap | null;
    readonly incomplete: boolean;
  } | null;
}

/** `GET /api/vendors/estimates`. `price` is there only for an admin, and may be null (none typed). */
export interface EstimatesView {
  readonly pair: { readonly src: string; readonly tgt: string };
  readonly at: string;
  readonly perWord: boolean;
  readonly words: Partial<Record<RateTier, number>> | null;
  readonly price?: MarginPrice | null;
  readonly estimates: readonly VendorEstimate[];
}

/** A `Record` over the reasons, so a new one fails this typecheck until it is worded. */
const REASON_TEXT: Record<ExclusionReason, string> = {
  language_pair: 'does not list this pair',
  specialty: 'does not list this specialty',
  busy: 'says they are busy',
  away: 'says they are away',
  time_off: 'has time off in the job\u2019s days',
  not_in_client_pool: 'is not in this client\u2019s vendor pool',
};

/** A `Record` over the gaps, so a new one fails this typecheck until it is worded. */
const ESTIMATE_GAP_TEXT: Record<EstimateGap, string> = {
  no_rate: 'No rate for this pair',
  mixed_currency: 'Not worked out: the card uses two currencies',
};

const MARGIN_GAP_TEXT: Record<MarginGap, string> = {
  no_price: 'No price yet',
  currency_mismatch: 'Not worked out: paid in another currency',
};

/** One row of the screen's table: a roster vendor, their fit and their estimate. */
export interface OfferRow {
  readonly accountId: number;
  readonly name: string;
  /** "Fits", or the reasons they do not, joined; "Not read" when eligibility is still loading. */
  readonly fit: string;
  readonly fits: boolean;
  readonly record: string | null;
  readonly estimate: VendorEstimate | null;
}

/** "Fits", or why not, in one sentence. */
export function fitText(reasons: readonly ExclusionReason[]): string {
  if (reasons.length === 0) return 'Fits';
  const said = reasons.map((r) => REASON_TEXT[r]);
  const text = said.join(', ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/**
 * Every roster vendor once, in the eligibility read's order (eligible first, then excluded), with
 * their estimate when it has arrived. A vendor the estimates know and eligibility does not (it read
 * the roster a moment earlier) is added at the end, never dropped.
 *
 * @param fit The eligibility read, or null while it loads.
 * @param estimates The estimates read, or null while it loads.
 */
export function offerRows(
  fit: EligibilityView | null,
  estimates: EstimatesView | null,
): OfferRow[] {
  const byAccount = new Map((estimates?.estimates ?? []).map((e) => [e.accountId, e]));
  const rows: OfferRow[] = [];
  const seen = new Set<number>();
  const name = (v: { accountId: number; displayName: string | null }) =>
    v.displayName ?? `Account ${v.accountId}`;
  for (const v of [...(fit?.eligible ?? []), ...(fit?.excluded ?? [])]) {
    seen.add(v.accountId);
    const reasons = v.reasons ?? [];
    rows.push({
      accountId: v.accountId,
      name: name(v),
      fit: fitText(reasons),
      fits: reasons.length === 0,
      record: `${acceptanceLabel(v.pairRecord)}. ${onTimeLabel(v.pairRecord)}.`,
      estimate: byAccount.get(v.accountId) ?? null,
    });
  }
  for (const e of estimates?.estimates ?? []) {
    if (seen.has(e.accountId)) continue;
    rows.push({
      accountId: e.accountId,
      name: name(e),
      fit: fit === null ? 'Not read yet' : 'Not read',
      fits: false,
      record: null,
      estimate: e,
    });
  }
  return rows;
}

/** The pay a vendor's card gives, or why there is none; "Nothing to pay" for a job with no words. */
export function estimateText(e: VendorEstimate, locale?: string): string {
  if (e.pay === null) return ESTIMATE_GAP_TEXT[e.gap ?? 'no_rate'];
  if (e.pay.currency === null) return 'Nothing to pay';
  return formatMicros(e.pay.totalMicros, e.pay.currency, locale);
}

/** What may make an estimate too low: tiers with words and no rate on the card. */
export function estimateNote(e: VendorEstimate): string | null {
  const n = e.pay?.unpriced.length ?? 0;
  if (n === 0) return null;
  return `${n === 1 ? 'One tier has' : `${n} tiers have`} words and no rate, so the pay is too low.`;
}

/** The margin at the client's price, or why there is none; null where no margin is shown at all. */
export function marginText(
  e: VendorEstimate,
  price: MarginPrice | null | undefined,
  locale?: string,
): string | null {
  if (price === undefined) return null;
  if (e.margin === null) return '\u2014';
  if (e.margin.gap !== null || e.margin.marginMicros === null || price === null)
    return MARGIN_GAP_TEXT[e.margin.gap ?? 'no_price'];
  return formatMicros(e.margin.marginMicros, price.currency, locale);
}

/** Whether the estimate costs more than the client pays. */
export const isLoss = (e: VendorEstimate): boolean =>
  e.margin?.marginMicros !== null &&
  e.margin?.marginMicros !== undefined &&
  e.margin.marginMicros < 0;

/** The job's words as the estimate priced them, one line; null when they are not per word. */
export function wordsLine(view: EstimatesView): string | null {
  if (!view.perWord || view.words === null) return null;
  const total = Object.values(view.words).reduce((n, w) => n + (w ?? 0), 0);
  return `${total.toLocaleString()} ${total === 1 ? 'word' : 'words'} to translate, analysed against the project\u2019s memories now.`;
}

/**
 * A deadline as the offer route takes it: the end of the chosen day, UTC, or null for none. The
 * field gives a calendar date; an offer with a date and no time would be read as its midnight, which
 * is the start of the day the person meant.
 */
export function deadlineFor(date: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T23:59:59Z` : null;
}

/**
 * The eligibility read for a project's job (issue #439): with a chosen deadline date, the job's
 * days run up to it, so a vendor away before then is named; with none (or a half-typed date), today
 * alone. The fit must follow the date the owner picks, never stop at today.
 */
export function eligibilityPath(project: string, deadline: string | null): string {
  const base = `/api/vendors/eligibility?project=${encodeURIComponent(project)}`;
  return deadline !== null && /^\d{4}-\d{2}-\d{2}$/.test(deadline)
    ? `${base}&deadline=${deadline}`
    : base;
}
