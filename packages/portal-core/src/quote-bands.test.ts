/**
 * The quote of an order priced by match band (issue #159, `planning/portal-v0-spec.md` §4c): a
 * sub-line per band under each target, shown only when they explain the stored price.
 */

import { describe, expect, it } from 'vitest';

import type { LanguagePairRate } from './pricing.js';
import { quoteFor } from './quote.js';

const fr: LanguagePairRate = {
  srcLang: 'en',
  tgtLang: 'fr',
  ratePerWord: 0.2,
  minimumPrice: 20,
  bandPercents: { exact: 30, fuzzy_95_99: 50 },
};

const input = {
  srcLang: 'en',
  tgtLangs: ['fr'],
  wordCount: 483,
  fileWordCounts: [],
  rates: [fr],
  bandWords: { byTarget: { fr: { exact: 100, fuzzy_95_99: 50, no_match: 333 } } },
};

describe('quoteFor with words per band', () => {
  it('shows each band with its words, percentage and amount', () => {
    const quote = quoteFor({ ...input, price: 77.6 });
    expect(quote.lines).toEqual([
      {
        tgtLang: 'fr',
        billedWords: 483,
        ratePerWord: 0.2,
        minimumApplied: false,
        price: 77.6,
        bands: [
          { band: 'exact', words: 100, percent: 30, amount: 6 },
          { band: 'fuzzy_95_99', words: 50, percent: 50, amount: 5 },
          { band: 'no_match', words: 333, percent: 100, amount: 66.6 },
        ],
      },
    ]);
  });

  it('is one line when the bands do not explain the price', () => {
    const quote = quoteFor({ ...input, price: 96.6 });
    expect(quote.total).toBe(96.6);
    expect(quote.lines).toBeNull();
  });

  it('marks a line the minimum priced', () => {
    const quote = quoteFor({
      ...input,
      wordCount: 100,
      price: 20,
      bandWords: { byTarget: { fr: { exact: 100 } } },
    });
    expect(quote.lines?.[0]).toMatchObject({ minimumApplied: true, price: 20 });
  });

  it('adds no bands to an order priced on its total', () => {
    const quote = quoteFor({ ...input, bandWords: null, price: 96.6 });
    expect(quote.lines?.[0]).not.toHaveProperty('bands');
  });
});
