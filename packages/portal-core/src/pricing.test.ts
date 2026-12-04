import { describe, expect, it } from 'vitest';

import {
  ratesForClient,
  billableWords,
  estimateOrder,
  FileWordCountsRequiredError,
  findRate,
  lineTotal,
  needsFileWordCounts,
  isRushPercent,
  priceWithRush,
  RateNotFoundError,
  RUSH_PERCENT_MAX,
  rushSurcharge,
  unpricedTargets,
  type LanguagePairRate,
} from './pricing.js';

const RATES: readonly LanguagePairRate[] = [
  { srcLang: 'en', tgtLang: 'fr', ratePerWord: 0.12, minimumPrice: 50 },
  { srcLang: 'en', tgtLang: 'es', ratePerWord: 0.1, minimumPrice: 40 },
];

describe('findRate', () => {
  it('finds a configured pair', () => {
    expect(findRate(RATES, 'en', 'fr')).toEqual(RATES[0]);
  });

  it('throws RateNotFoundError for an unconfigured pair', () => {
    expect(() => findRate(RATES, 'en', 'de')).toThrow(RateNotFoundError);
  });
});

describe('unpricedTargets (issue #416)', () => {
  const rates = [
    { srcLang: 'en', tgtLang: 'es', ratePerWord: 0.1, minimumPrice: 0 },
    { srcLang: 'en', tgtLang: 'fr', ratePerWord: 0.1, minimumPrice: 0 },
    { srcLang: 'fr', tgtLang: 'en', ratePerWord: 0.1, minimumPrice: 0 },
  ];

  it('is empty when every requested target has a rate from the source', () => {
    expect(unpricedTargets(rates, 'en', ['es', 'fr'])).toEqual([]);
  });

  it('names each target with no rate, in the order asked', () => {
    expect(unpricedTargets(rates, 'en', ['de', 'es', 'it'])).toEqual(['de', 'it']);
  });

  it('does not read a rate backwards', () => {
    // fr to en is priced; es to en is not, although en to es is
    expect(unpricedTargets(rates, 'es', ['en'])).toEqual(['en']);
  });

  it('never prices a language into itself', () => {
    expect(unpricedTargets(rates, 'en', ['en'])).toEqual(['en']);
  });

  it('agrees with findRate on what a pair is', () => {
    for (const [src, tgt] of [
      ['en', 'es'],
      ['en', 'de'],
      ['EN', 'es'],
    ] as const) {
      const priced = unpricedTargets(rates, src, [tgt]).length === 0;
      const found = (() => {
        try {
          findRate(rates, src, tgt);
          return true;
        } catch {
          return false;
        }
      })();
      expect(priced, `${src} to ${tgt}`).toBe(found);
    }
  });
});

describe('lineTotal', () => {
  it('uses word count * rate when above the minimum', () => {
    expect(lineTotal(RATES[0]!, 1000)).toBeCloseTo(120);
  });

  it('floors at the minimum price for a small job', () => {
    expect(lineTotal(RATES[0]!, 10)).toBe(50);
  });

  it('is exactly the minimum at zero words', () => {
    expect(lineTotal(RATES[0]!, 0)).toBe(50);
  });

  it('rejects a negative word count', () => {
    expect(() => lineTotal(RATES[0]!, -5)).toThrow(RangeError);
  });
});

describe('estimateOrder', () => {
  it('sums per-target-language line totals', () => {
    const estimate = estimateOrder(RATES, 'en', ['fr', 'es'], 1000);
    expect(estimate.lines).toHaveLength(2);
    expect(estimate.lines[0]).toMatchObject({ tgtLang: 'fr', price: 120 });
    expect(estimate.lines[1]).toMatchObject({ tgtLang: 'es', price: 100 });
    expect(estimate.total).toBeCloseTo(220);
  });

  it('propagates RateNotFoundError for any missing pair', () => {
    expect(() => estimateOrder(RATES, 'en', ['fr', 'de'], 1000)).toThrow(
      RateNotFoundError,
    );
  });

  it('handles a single target language', () => {
    const estimate = estimateOrder(RATES, 'en', ['fr'], 100);
    expect(estimate.total).toBe(50); // below minimum, floored
  });
});

// A per-file minimum (portal-v0-spec.md §4b): a file counts as at least
// `minWordsPerFile` words, except an empty one, which bills nothing.
const PER_FILE: LanguagePairRate = {
  srcLang: 'en',
  tgtLang: 'de',
  ratePerWord: 0.1,
  minimumPrice: 0,
  minWordsPerFile: 250,
};

describe('billableWords', () => {
  it('raises a short file to the per-file minimum', () => {
    expect(billableWords(PER_FILE, [90])).toBe(250);
  });

  it('leaves a file above the minimum as it is', () => {
    expect(billableWords(PER_FILE, [1000])).toBe(1000);
  });

  it('applies the minimum to each file, not to the order', () => {
    // Ten files of 90 words are 900 words in all, well above 250: a
    // per-order minimum would change nothing, a per-file one bills 2,500.
    expect(billableWords(PER_FILE, Array<number>(10).fill(90))).toBe(2500);
  });

  it('bills nothing for a file with no words', () => {
    expect(billableWords(PER_FILE, [0, 90])).toBe(250);
    expect(billableWords(PER_FILE, [0])).toBe(0);
  });

  it('is the plain sum when the rate has no per-file minimum', () => {
    expect(billableWords(RATES[0]!, [90, 10])).toBe(100);
    expect(billableWords({ ...PER_FILE, minWordsPerFile: 0 }, [90, 10])).toBe(100);
  });

  it('rejects a negative or non-finite file count', () => {
    expect(() => billableWords(PER_FILE, [10, -1])).toThrow(RangeError);
    expect(() => billableWords(PER_FILE, [Number.NaN])).toThrow(RangeError);
  });
});

describe('needsFileWordCounts', () => {
  it('is true only for a rate that sets a per-file minimum', () => {
    expect(needsFileWordCounts(PER_FILE)).toBe(true);
    expect(needsFileWordCounts(RATES[0]!)).toBe(false);
    expect(needsFileWordCounts({ ...PER_FILE, minWordsPerFile: 0 })).toBe(false);
  });
});

describe('estimateOrder with a count per file', () => {
  const rates = [...RATES, PER_FILE];

  it('prices each file at its own billable words', () => {
    const estimate = estimateOrder(rates, 'en', ['de'], [90, 400]);
    expect(estimate.lines[0]).toMatchObject({ tgtLang: 'de' });
    // (250 + 400) words at 0.10.
    expect(estimate.total).toBeCloseTo(65);
  });

  it('still floors the line at the pair minimum price, after the files are summed', () => {
    const withFloor: LanguagePairRate = { ...PER_FILE, minimumPrice: 100 };
    expect(estimateOrder([withFloor], 'en', ['de'], [90]).total).toBe(100);
  });

  it('prices a pair without a per-file minimum on the sum of the files', () => {
    expect(estimateOrder(rates, 'en', ['fr'], [90, 910]).total).toBeCloseTo(120);
  });

  it('mixes pairs with and without a per-file minimum in one order', () => {
    const estimate = estimateOrder(rates, 'en', ['fr', 'de'], [90, 90]);
    expect(estimate.lines.map((l) => l.price)).toEqual([50, 50]);
    // fr: 180 words * 0.12 = 21.6, floored to 50. de: 500 words * 0.10 = 50.
  });

  it('prices the same files differently with and without the minimum', () => {
    const files = [90, 90, 90];
    const plain = estimateOrder(
      [{ ...PER_FILE, minWordsPerFile: 0 }],
      'en',
      ['de'],
      files,
    );
    const perFile = estimateOrder([PER_FILE], 'en', ['de'], files);
    expect(plain.total).toBeCloseTo(27);
    expect(perFile.total).toBeCloseTo(75);
  });
});

describe('estimateOrder with a single total', () => {
  it('is unchanged for rates without a per-file minimum', () => {
    expect(estimateOrder(RATES, 'en', ['fr', 'es'], 1000).total).toBeCloseTo(220);
  });

  it('refuses a single total for a pair that needs a count per file', () => {
    // Reading "300 words" as one file would be a wrong number, not an
    // honest "pending": the caller must say what the files were.
    expect(() => estimateOrder([...RATES, PER_FILE], 'en', ['fr', 'de'], 300)).toThrow(
      FileWordCountsRequiredError,
    );
  });
});

describe('ratesForClient (issue #331)', () => {
  const enDe = { srcLang: 'en', tgtLang: 'de', ratePerWord: 0.1, minimumPrice: 20 };
  const enFr = {
    srcLang: 'en',
    tgtLang: 'fr',
    ratePerWord: 0.12,
    minimumPrice: 25,
    minWordsPerFile: 100,
  };

  it('is the default rates when the client has none of its own', () => {
    expect(ratesForClient([enFr, enDe], [])).toEqual([enDe, enFr]);
  });

  it('puts the client’s rate in place of the default, whole', () => {
    const own = { srcLang: 'en', tgtLang: 'fr', ratePerWord: 0.09, minimumPrice: 0 };
    const rates = ratesForClient([enDe, enFr], [own]);
    expect(rates).toEqual([enDe, own]);
    // the default's per-file minimum does not leak into the negotiated rate
    expect(findRate(rates, 'en', 'fr').minWordsPerFile).toBeUndefined();
    expect(estimateOrder(rates, 'en', ['fr'], 1000).total).toBe(90);
  });

  it('offers a pair only the client has a rate for, to that client alone', () => {
    const enJa = { srcLang: 'en', tgtLang: 'ja', ratePerWord: 0.2, minimumPrice: 30 };
    expect(ratesForClient([enDe], [enJa])).toEqual([enDe, enJa]);
    expect(() => findRate(ratesForClient([enDe], []), 'en', 'ja')).toThrow(
      RateNotFoundError,
    );
  });

  it('orders by code unit, as the database orders the defaults', () => {
    const ptBR = { srcLang: 'en', tgtLang: 'pt-BR', ratePerWord: 0.1, minimumPrice: 0 };
    const pt = { srcLang: 'en', tgtLang: 'pt', ratePerWord: 0.1, minimumPrice: 0 };
    const es = { srcLang: 'en', tgtLang: 'es', ratePerWord: 0.1, minimumPrice: 0 };
    expect(ratesForClient([ptBR, es], [pt]).map((r) => r.tgtLang)).toEqual([
      'es',
      'pt',
      'pt-BR',
    ]);
  });
});

describe('a rush surcharge (issue #160)', () => {
  it('is a whole percentage from 1 to the maximum', () => {
    for (const ok of [1, 25, 100, RUSH_PERCENT_MAX]) expect(isRushPercent(ok)).toBe(true);
    for (const bad of [0, -10, 12.5, RUSH_PERCENT_MAX + 1, NaN, Infinity, '25', null])
      expect(isRushPercent(bad), String(bad)).toBe(false);
  });

  it('is that percentage of the total, to the cent', () => {
    expect(rushSurcharge(200, 25)).toBe(50);
    expect(rushSurcharge(123.45, 25)).toBe(30.86); // 30.8625
    expect(rushSurcharge(19.99, 50)).toBe(10); // 9.995 rounds up
    expect(rushSurcharge(0, 25)).toBe(0);
  });

  it('is nothing when the order is not rush', () => {
    expect(rushSurcharge(200, null)).toBe(0);
  });

  it('adds the surcharge to the total, and leaves a total with no rush exactly as it was', () => {
    expect(priceWithRush(200, 25)).toBe(250);
    expect(priceWithRush(123.45, 25)).toBe(154.31);
    // 0.1 * 3 is 0.30000000000000004: with no rush the price is the total, untouched.
    expect(priceWithRush(0.1 * 3, null)).toBe(0.1 * 3);
    // 100.1 + 25.03 would carry float noise; a rush price is rounded to the cent.
    expect(priceWithRush(100.1, 25)).toBe(125.13);
  });

  it('refuses a percentage that is not one, and a total that is not an amount', () => {
    expect(() => rushSurcharge(200, 0)).toThrow(RangeError);
    expect(() => rushSurcharge(200, 12.5)).toThrow(RangeError);
    expect(() => rushSurcharge(-1, 25)).toThrow(RangeError);
    expect(() => priceWithRush(200, 301)).toThrow(RangeError);
  });
});
