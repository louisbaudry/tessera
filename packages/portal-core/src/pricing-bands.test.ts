/**
 * Pricing by match band against a client's memory (issue #159, `planning/portal-v0-spec.md` §4c):
 * a rate's percentage per band, the price of a line from words per band, and the rules that keep
 * the bands a split of the words rather than a second count.
 */

import { describe, expect, it } from 'vitest';

import {
  assertRatePricing,
  bandPercent,
  bandWordsTotal,
  DISCOUNT_BANDS,
  estimateOrder,
  FileWordCountsRequiredError,
  isBandPercent,
  isPriceBand,
  PRICE_BANDS,
  pricesByBand,
  type LanguagePairRate,
} from './pricing.js';

const plain: LanguagePairRate = {
  srcLang: 'en',
  tgtLang: 'de',
  ratePerWord: 0.1,
  minimumPrice: 20,
};
const banded: LanguagePairRate = {
  srcLang: 'en',
  tgtLang: 'fr',
  ratePerWord: 0.2,
  minimumPrice: 20,
  bandPercents: { exact: 30, fuzzy_95_99: 50, fuzzy_85_94: 70 },
};

describe('the bands', () => {
  it('lists the vendor tiers but the context tier, and only no_match is never discounted', () => {
    expect(PRICE_BANDS).toEqual([
      'exact',
      'fuzzy_95_99',
      'fuzzy_85_94',
      'fuzzy_75_84',
      'fuzzy_50_74',
      'no_match',
    ]);
    expect(DISCOUNT_BANDS).toEqual(PRICE_BANDS.filter((b) => b !== 'no_match'));
    expect(isPriceBand('ice')).toBe(false);
    expect(isPriceBand('exact')).toBe(true);
  });

  it('takes a whole percentage from 0 to 100', () => {
    for (const ok of [0, 1, 50, 100]) expect(isBandPercent(ok)).toBe(true);
    for (const bad of [-1, 101, 12.5, Number.NaN, '50', null]) {
      expect(isBandPercent(bad)).toBe(false);
    }
  });

  it('is the full rate where no percentage is set, and always for no_match', () => {
    expect(bandPercent(banded, 'exact')).toBe(30);
    expect(bandPercent(banded, 'fuzzy_75_84')).toBe(100);
    expect(bandPercent(banded, 'no_match')).toBe(100);
    expect(bandPercent(plain, 'exact')).toBe(100);
    expect(pricesByBand(banded)).toBe(true);
    expect(pricesByBand(plain)).toBe(false);
    expect(pricesByBand({ ...plain, bandPercents: {} })).toBe(false);
  });
});

describe('assertRatePricing', () => {
  it('refuses a rate that prices by band and carries a per-file minimum', () => {
    expect(() => assertRatePricing({ ...banded, minWordsPerFile: 100 })).toThrow(
      /by match band or with a per-file minimum, not both/,
    );
  });

  it('refuses a percentage out of range or on no_match', () => {
    expect(() => assertRatePricing({ ...plain, bandPercents: { exact: 120 } })).toThrow(
      RangeError,
    );
    expect(() =>
      assertRatePricing({
        ...plain,
        bandPercents: { no_match: 50 } as LanguagePairRate['bandPercents'],
      }),
    ).toThrow(RangeError);
  });

  it('accepts either alone', () => {
    expect(() => assertRatePricing(banded)).not.toThrow();
    expect(() => assertRatePricing({ ...plain, minWordsPerFile: 100 })).not.toThrow();
  });
});

describe('estimateOrder with words per band', () => {
  it('prices each band at its percentage of the rate, to the cent', () => {
    const estimate = estimateOrder([banded], 'en', ['fr'], {
      byTarget: { fr: { exact: 100, fuzzy_95_99: 50, no_match: 333 } },
    });
    // 100 x 0.2 x 30% + 50 x 0.2 x 50% + 333 x 0.2 = 6 + 5 + 66.6
    expect(estimate.total).toBe(77.6);
  });

  it('prices a rate with no percentages exactly as its total', () => {
    const byBand = estimateOrder([plain], 'en', ['de'], {
      byTarget: { de: { exact: 400, no_match: 600 } },
    });
    const byTotal = estimateOrder([plain], 'en', ['de'], 1000);
    expect(byBand.total).toBe(byTotal.total);
  });

  it('still floors a line at the pair minimum', () => {
    const estimate = estimateOrder([banded], 'en', ['fr'], {
      byTarget: { fr: { exact: 100 } },
    });
    expect(estimate.total).toBe(20);
  });

  it('prices each target from its own bands', () => {
    const estimate = estimateOrder([plain, banded], 'en', ['de', 'fr'], {
      byTarget: { de: { no_match: 1000 }, fr: { exact: 1000 } },
    });
    expect(estimate.lines.map((l) => l.price)).toEqual([100, 60]);
  });

  it('refuses a target with no bands, and a pair that needs a count per file', () => {
    expect(() =>
      estimateOrder([plain, banded], 'en', ['de', 'fr'], {
        byTarget: { de: { no_match: 10 } },
      }),
    ).toThrow(/no words per band for fr/);
    expect(() =>
      estimateOrder([{ ...plain, minWordsPerFile: 100 }], 'en', ['de'], {
        byTarget: { de: { no_match: 10 } },
      }),
    ).toThrow(FileWordCountsRequiredError);
  });

  it('refuses a negative or fractional count', () => {
    expect(() =>
      estimateOrder([plain], 'en', ['de'], { byTarget: { de: { exact: -1 } } }),
    ).toThrow(RangeError);
    expect(() =>
      estimateOrder([plain], 'en', ['de'], { byTarget: { de: { exact: 1.5 } } }),
    ).toThrow(RangeError);
  });
});

describe('bandWordsTotal', () => {
  it('is the words of every band together', () => {
    expect(bandWordsTotal({ exact: 3, no_match: 4 })).toBe(7);
    expect(bandWordsTotal({})).toBe(0);
  });
});
