/**
 * A quote for a priced order (issue #179, `planning/solo-translator-spec.md` D3).
 *
 * A quote is a view of the price the client is asked to approve, never a second price: its total
 * is always the order's stored price. The breakdown per target language is recomputed from the
 * client's rates (`estimateOrder`) and shown only when its lines add up to that price; when they
 * don't (the admin set another price, or a rate moved since pricing), the quote is one line for
 * the whole order. An order priced by match band (issue #159, spec §4c) shows each target's bands
 * under its line. Pure, as the rest of `portal-core`.
 */

import {
  bandAmount,
  bandPercent,
  bandWordsTotal,
  billableWords,
  estimateOrder,
  PRICE_BANDS,
  priceWithRush,
  rushSurcharge,
  type BandWordCounts,
  type LanguagePairRate,
  type OrderEstimate,
  type PriceBand,
} from './pricing.js';

/** One match band of a target language priced by band (issue #159, spec §4c). */
export interface QuoteBandLine {
  readonly band: PriceBand;
  readonly words: number;
  /** The percentage of the per-word rate the band is priced at. */
  readonly percent: number;
  /** Its amount before the pair's minimum, to the cent. */
  readonly amount: number;
}

/** One target language's part of a quote. */
export interface QuoteLine {
  readonly tgtLang: string;
  /** The words this language is billed for (after any per-file minimum, spec §4b). */
  readonly billedWords: number;
  readonly ratePerWord: number;
  /** Set when the pair's minimum price, not the words, made this line's price. */
  readonly minimumApplied: boolean;
  readonly price: number;
  /**
   * For an order priced by match band: its bands with words, best first. Absent for an order
   * priced on its total or per file.
   */
  readonly bands?: readonly QuoteBandLine[];
}

export interface Quote {
  readonly srcLang: string;
  readonly tgtLangs: readonly string[];
  /** The order's confirmed word count: the actual words, not the billed ones. */
  readonly wordCount: number;
  /** Always the order's stored price. */
  readonly total: number;
  /** The breakdown, or `null` when it does not add up to `total` and the quote is one line. */
  readonly lines: readonly QuoteLine[] | null;
  /** The order's rush percentage (issue #160), or `null` for an order that is not rush. */
  readonly rushPercent: number | null;
  /**
   * What rush adds, as its own line after `lines`: set only when the lines and this amount add
   * up to `total`, so `null` whenever `lines` is.
   */
  readonly rushAmount: number | null;
}

/** What a quote is made from: the order as stored, and the client's rates (spec §3a). */
export interface QuoteInput {
  readonly srcLang: string;
  readonly tgtLangs: readonly string[];
  readonly wordCount: number;
  readonly price: number;
  /** Each source file's confirmed count, when the order was priced per file (§4b); else empty. */
  readonly fileWordCounts: readonly number[];
  readonly rates: readonly LanguagePairRate[];
  /** The rush percentage the order was priced with (§2b); absent or `null` for none. */
  readonly rushPercent?: number | null;
  /** The confirmed words per band, when the order was priced by band (§4c); else absent or `null`. */
  readonly bandWords?: BandWordCounts | null;
}

/** Prices are compared to the cent: a breakdown off by rounding noise still adds up. */
const sameAmount = (a: number, b: number) => Math.abs(a - b) < 0.005;

/**
 * The quote for an order that has a price.
 *
 * @param input - The order's languages, confirmed words and price, with the client's rates.
 * @returns The quote; `lines` is `null` when the rates no longer explain the price.
 */
export function quoteFor(input: QuoteInput): Quote {
  const rushPercent = input.rushPercent ?? null;
  const base = {
    srcLang: input.srcLang,
    tgtLangs: input.tgtLangs,
    wordCount: input.wordCount,
    total: input.price,
    rushPercent,
    rushAmount: null,
  };
  const byBand = input.bandWords ?? null;
  let estimate: OrderEstimate;
  try {
    estimate = estimateOrder(
      input.rates,
      input.srcLang,
      input.tgtLangs,
      byBand ??
        (input.fileWordCounts.length > 0 ? input.fileWordCounts : input.wordCount),
    );
  } catch {
    // A rate removed since pricing, or a per-file minimum with no per-file counts: the price
    // stands and the breakdown cannot be shown.
    return { ...base, lines: null };
  }
  // The lines must explain the stored price together with the rush surcharge, if there is one:
  // a rush order priced at the plain total is no more explained than a plain one priced higher.
  if (!sameAmount(priceWithRush(estimate.total, rushPercent), input.price)) {
    return { ...base, lines: null };
  }
  return {
    ...base,
    rushAmount: rushPercent === null ? null : rushSurcharge(estimate.total, rushPercent),
    lines: estimate.lines.map((line) => {
      if (byBand) {
        const words = byBand.byTarget[line.tgtLang]!;
        const bands = PRICE_BANDS.filter((band) => (words[band] ?? 0) > 0).map(
          (band) => ({
            band,
            words: words[band]!,
            percent: bandPercent(line.rate, band),
            amount: bandAmount(line.rate, band, words[band]!),
          }),
        );
        const sum = bands.reduce((total, b) => total + b.amount, 0);
        return {
          tgtLang: line.tgtLang,
          billedWords: bandWordsTotal(words),
          ratePerWord: line.rate.ratePerWord,
          minimumApplied: line.rate.minimumPrice > sum,
          price: line.price,
          bands,
        };
      }
      const billedWords =
        input.fileWordCounts.length > 0
          ? billableWords(line.rate, input.fileWordCounts)
          : input.wordCount;
      return {
        tgtLang: line.tgtLang,
        billedWords,
        ratePerWord: line.rate.ratePerWord,
        minimumApplied: line.rate.minimumPrice > billedWords * line.rate.ratePerWord,
        price: line.price,
      };
    }),
  };
}
