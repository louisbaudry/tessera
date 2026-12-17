/**
 * A vendor's pay estimate at offer (issue #434, `vendor-spec.md`'s #434 note): the job's words by
 * match tier, priced with that vendor's rate card on the day, and set against the client's price
 * the way a delivered job's pay is (`projectMargin`). Pure, so the server works it out once and the
 * screen never subtracts.
 *
 * **Advice, never a gate.** An estimate filters, sorts and refuses nothing: the offer that follows
 * freezes its own analysis and the payable locks at delivery from the offer's date, so the two can
 * differ when the memories or the rate card change in between.
 *
 * **Nothing is converted.** A card that prices the job's tiers in two currencies has no total
 * (`mixed_currency`), a card with no rate for any tier the job has words in has none either
 * (`no_rate`), and a total in another currency than the price leaves the margin unset
 * (`currency_mismatch`, from `projectMargin`).
 */

import { projectMargin, type MarginGap, type MarginPrice } from './margin.js';
import type { RateTier } from './profile.js';

/** What a vendor's card makes of the job, as the roster prices it (`priceTierWords`). */
export interface EstimatePay {
  /** ISO 4217, or null when no tier with words had a rate (or the job has no words). */
  readonly currency: string | null;
  /** The priced tiers only: an unpriced tier adds nothing and is named in `unpriced`. */
  readonly totalMicros: number;
  /** Tiers with words and no rate on the card: the total leaves them out. */
  readonly unpriced: readonly RateTier[];
}

/** Why a vendor has no estimate. */
export type EstimateGap = 'no_rate' | 'mixed_currency';

export interface OfferEstimate {
  /** The pay the card gives, or null when `gap` says why there is none. */
  readonly pay: EstimatePay | null;
  readonly gap: EstimateGap | null;
  /**
   * The margin at the client's price, for whoever may see one; null when the price is not shown,
   * or when there is no pay to set against it.
   */
  readonly margin: {
    /** Price less the estimate; null when `gap` says why. Can be negative. */
    readonly marginMicros: number | null;
    readonly gap: MarginGap | null;
    /** True when a tier went unpriced, so the estimate is too low and the margin too high. */
    readonly incomplete: boolean;
  } | null;
}

/**
 * One vendor's estimate.
 *
 * @param pay - The card's pay for the job, or `'mixed_currency'` when the card prices its tiers in
 *   more than one currency (the roster refuses to sum them).
 * @param price - The client's price, null when none was typed, or `undefined` when the asker may not
 *   see a price (a pm): then no margin is worked out at all.
 * @returns The pay or the reason there is none, and the margin when the price is shown.
 */
export function offerEstimate(
  pay: EstimatePay | 'mixed_currency',
  price: MarginPrice | null | undefined,
): OfferEstimate {
  if (pay === 'mixed_currency') return { pay: null, gap: 'mixed_currency', margin: null };
  // No rate for any tier that has words: a total of 0 would read as "this vendor costs nothing".
  if (pay.currency === null && pay.unpriced.length > 0) {
    return { pay: null, gap: 'no_rate', margin: null };
  }
  if (price === undefined) return { pay, gap: null, margin: null };
  const incomplete = pay.unpriced.length > 0;
  const m = projectMargin(
    price,
    [{ currency: pay.currency, totalMicros: pay.totalMicros, complete: !incomplete }],
    0,
  );
  return {
    pay,
    gap: null,
    margin: { marginMicros: m.marginMicros, gap: m.gap, incomplete },
  };
}
