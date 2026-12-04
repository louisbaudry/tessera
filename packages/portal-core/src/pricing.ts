/**
 * Pricing (portal-v0-spec.md §3, §4b).
 *
 * Deliberately simple: a per-word rate by language pair, a per-pair
 * minimum price, an optional per-file minimum in words, a client's own rate
 * in place of the default (§3a), no discounts/retainers/POs. Pure functions, no DB/HTTP — same headless
 * discipline `@cat-tool/core` follows, provable by a test with nothing
 * else in the loop.
 */

export interface LanguagePairRate {
  readonly srcLang: string;
  readonly tgtLang: string;
  readonly ratePerWord: number;
  readonly minimumPrice: number;
  /**
   * A file counts as at least this many words when priced (spec §4b); `0` or
   * absent is off. A number of words rather than a price, so it follows the
   * rate when the rate changes. Absence-based like the other optional
   * settings: a rate written before the setting existed means what it meant.
   */
  readonly minWordsPerFile?: number;
}

/**
 * Raised when a pair needs a count for each file and only a single total was
 * given. A total cannot say how many files made it, and reading it as one file
 * would quote a wrong number; the caller must supply the counts (spec §4b).
 */
export class FileWordCountsRequiredError extends Error {
  constructor(srcLang: string, tgtLang: string) {
    super(
      `the rate for ${srcLang} -> ${tgtLang} applies a minimum per file: a word count for each file is required`,
    );
    this.name = 'FileWordCountsRequiredError';
  }
}

/** Whether pricing this pair needs a confirmed count for each file (spec §4b). */
export function needsFileWordCounts(rate: LanguagePairRate): boolean {
  return (rate.minWordsPerFile ?? 0) > 0;
}

/**
 * The words one pair is billed for, given each source file's confirmed count.
 * With a per-file minimum, a file of `c` words bills `max(c, minimum)`, except
 * a file of 0 words, which bills nothing: an unchanged file of an update order
 * (§4a) carries no work, and a minimum must not charge for work that does not
 * exist. Without one it is the plain sum.
 *
 * @throws RangeError for a negative or non-finite count.
 */
export function billableWords(
  rate: LanguagePairRate,
  fileWordCounts: readonly number[],
): number {
  const minimum = rate.minWordsPerFile ?? 0;
  let total = 0;
  for (const count of fileWordCounts) {
    if (count < 0 || !Number.isFinite(count)) {
      throw new RangeError(
        `a file's word count must be a non-negative finite number, got ${count}`,
      );
    }
    total += count === 0 ? 0 : Math.max(count, minimum);
  }
  return total;
}

/**
 * The rates one client is priced at (issue #331, portal-v0-spec.md §3a): every default pair rate,
 * with the client's own rate for a pair in its place, and a pair only the client has a rate for
 * offered to that client alone. A client's rate replaces the default whole (per word, minimum
 * price and per-file minimum together), never field by field: a negotiated price is one
 * agreement, and mixing it with a default's minimum would quote a price nobody agreed to.
 *
 * @param defaults - The portal's rate per language pair, shared by every client.
 * @param own - This client's own rates, at most one per pair.
 * @returns The client's rates, one per pair, ordered by source then target language.
 */
export function ratesForClient(
  defaults: readonly LanguagePairRate[],
  own: readonly LanguagePairRate[],
): LanguagePairRate[] {
  const key = (r: LanguagePairRate) => `${r.srcLang}\u0000${r.tgtLang}`;
  const byPair = new Map(defaults.map((r) => [key(r), r]));
  for (const r of own) byPair.set(key(r), r);
  // Code-unit order, as SQLite's ORDER BY gives the default list, so the two never disagree.
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return [...byPair.values()].sort(
    (a, b) => cmp(a.srcLang, b.srcLang) || cmp(a.tgtLang, b.tgtLang),
  );
}

export class RateNotFoundError extends Error {
  constructor(srcLang: string, tgtLang: string) {
    super(`no rate configured for ${srcLang} -> ${tgtLang}`);
    this.name = 'RateNotFoundError';
  }
}

/**
 * What "a rate for this pair" means, once: the same two tags, in the same direction, compared
 * as written. `findRate` and `unpricedTargets` both ask it, so what can be ordered and what can
 * be priced never disagree.
 */
function ratesPair(rate: LanguagePairRate, srcLang: string, tgtLang: string): boolean {
  return rate.srcLang === srcLang && rate.tgtLang === tgtLang;
}

/**
 * The requested targets that no rate prices from `srcLang`, in the order asked (issue #416,
 * portal-v0-spec.md §3b). Empty means the whole request can be priced. A direction is not
 * read backwards, and a language into itself is unpriced unless a rate says otherwise, which
 * the admin's rate check rules out.
 *
 * @param rates - The rates the order would be priced from: a client's own list
 *   (`ratesForClient`), never the defaults alone.
 * @param srcLang - The order's source language.
 * @param tgtLangs - The order's target languages.
 */
export function unpricedTargets(
  rates: readonly LanguagePairRate[],
  srcLang: string,
  tgtLangs: readonly string[],
): string[] {
  return tgtLangs.filter((tgt) => !rates.some((r) => ratesPair(r, srcLang, tgt)));
}

/**
 * The rate for one pair.
 *
 * @throws RateNotFoundError when no rate prices that pair.
 */
export function findRate(
  rates: readonly LanguagePairRate[],
  srcLang: string,
  tgtLang: string,
): LanguagePairRate {
  const rate = rates.find((r) => ratesPair(r, srcLang, tgtLang));
  if (!rate) {
    throw new RateNotFoundError(srcLang, tgtLang);
  }
  return rate;
}

/** One target language's price: `max(wordCount * ratePerWord, minimumPrice)`. */
export function lineTotal(rate: LanguagePairRate, wordCount: number): number {
  if (wordCount < 0 || !Number.isFinite(wordCount)) {
    throw new RangeError(
      `wordCount must be a non-negative finite number, got ${wordCount}`,
    );
  }
  return Math.max(wordCount * rate.ratePerWord, rate.minimumPrice);
}

/** The largest rush surcharge an order may carry, in percent: three times the price on top. */
export const RUSH_PERCENT_MAX = 300;

/**
 * Whether `value` can be an order's rush surcharge (issue #160, portal-v0-spec.md §2b): a whole
 * percentage from 1 to {@link RUSH_PERCENT_MAX}. An order that is not rush has none, never zero.
 */
export function isRushPercent(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= RUSH_PERCENT_MAX
  );
}

/**
 * `hundredths` rounded to a whole number of cents, half up. The product is first cut to six
 * places: amounts are decimal numbers, and binary arithmetic turns 19.99 * 50 into
 * 999.4999999999999, which would round a true half-cent down.
 */
const roundCents = (hundredths: number): number =>
  Math.round(Number(hundredths.toFixed(6))) / 100;

const toCent = (amount: number): number => roundCents(amount * 100);

/**
 * What rush adds to an order's computed total: `percent` of it, rounded to the cent. Nothing
 * for an order that is not rush (`null`).
 *
 * @param total - The order total the rates give ({@link estimateOrder}).
 * @param percent - The order's rush percentage, or `null` for none.
 * @throws RangeError for a percentage that is not one, or a negative or non-finite total.
 */
export function rushSurcharge(total: number, percent: number | null): number {
  if (total < 0 || !Number.isFinite(total)) {
    throw new RangeError(`total must be a non-negative finite number, got ${total}`);
  }
  if (percent === null) return 0;
  if (!isRushPercent(percent)) {
    throw new RangeError(
      `a rush surcharge must be a whole percentage from 1 to ${RUSH_PERCENT_MAX}, got ${percent}`,
    );
  }
  return roundCents(total * percent);
}

/**
 * An order's price: its computed total, plus the rush surcharge when it has one. With no rush
 * the total is returned exactly as it was, so an order that is not rush is priced as before
 * #160; a rush price is rounded to the cent, since it is a sum of two amounts.
 *
 * @throws RangeError as {@link rushSurcharge}.
 */
export function priceWithRush(total: number, percent: number | null): number {
  const surcharge = rushSurcharge(total, percent);
  return percent === null ? total : toCent(total + surcharge);
}

export interface OrderEstimate {
  readonly total: number;
  readonly lines: ReadonlyArray<{
    readonly tgtLang: string;
    readonly rate: LanguagePairRate;
    readonly price: number;
  }>;
}

/**
 * Prices an order across every requested target language. Throws
 * `RateNotFoundError` (not a silent zero) if any pair has no configured
 * rate — a missing rate is a configuration gap the admin must fix, not a
 * free translation.
 *
 * `words` is either the order's single confirmed total or one confirmed count
 * per source file. A pair with a per-file minimum (§4b) can only be priced from
 * the per-file counts; given a single total it throws
 * `FileWordCountsRequiredError` rather than guess how many files made it. The
 * minimum price still applies once per target language, after the files are
 * summed.
 */
export function estimateOrder(
  rates: readonly LanguagePairRate[],
  srcLang: string,
  tgtLangs: readonly string[],
  words: number | readonly number[],
): OrderEstimate {
  const lines = tgtLangs.map((tgtLang) => {
    const rate = findRate(rates, srcLang, tgtLang);
    if (typeof words !== 'number') {
      return { tgtLang, rate, price: lineTotal(rate, billableWords(rate, words)) };
    }
    if (needsFileWordCounts(rate)) {
      throw new FileWordCountsRequiredError(srcLang, tgtLang);
    }
    return { tgtLang, rate, price: lineTotal(rate, words) };
  });
  return { total: lines.reduce((sum, l) => sum + l.price, 0), lines };
}
