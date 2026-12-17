/**
 * The pay estimate at offer (issue #434): a vendor's pay for the job and its margin at the client's
 * price, nothing converted, a missing rate never read as nothing, and no margin for an asker who may
 * not see a price.
 */

import { describe, expect, it } from 'vitest';

import { offerEstimate } from './estimate.js';

const EUR_PRICE = { amountMicros: 500_000_000, currency: 'EUR' };

describe('a pay estimate at offer', () => {
  it('sets the pay against the price in its own currency', () => {
    expect(
      offerEstimate(
        { currency: 'EUR', totalMicros: 320_000_000, unpriced: [] },
        EUR_PRICE,
      ),
    ).toEqual({
      pay: { currency: 'EUR', totalMicros: 320_000_000, unpriced: [] },
      gap: null,
      margin: { marginMicros: 180_000_000, gap: null, incomplete: false },
    });
  });

  it('can be a loss', () => {
    expect(
      offerEstimate(
        { currency: 'EUR', totalMicros: 600_000_000, unpriced: [] },
        EUR_PRICE,
      ).margin?.marginMicros,
    ).toBe(-100_000_000);
  });

  it('flags a tier with no rate as incomplete, the margin then too high', () => {
    expect(
      offerEstimate(
        { currency: 'EUR', totalMicros: 100_000_000, unpriced: ['fuzzy_75_84'] },
        EUR_PRICE,
      ).margin,
    ).toEqual({ marginMicros: 400_000_000, gap: null, incomplete: true });
  });

  it('converts nothing: a pay in another currency leaves the margin unset', () => {
    const e = offerEstimate(
      { currency: 'USD', totalMicros: 100_000_000, unpriced: [] },
      EUR_PRICE,
    );
    expect(e.pay?.currency).toBe('USD');
    expect(e.margin).toEqual({
      marginMicros: null,
      gap: 'currency_mismatch',
      incomplete: false,
    });
  });

  it('says there is no price rather than inventing one', () => {
    expect(
      offerEstimate({ currency: 'EUR', totalMicros: 1, unpriced: [] }, null).margin,
    ).toEqual({ marginMicros: null, gap: 'no_price', incomplete: false });
  });

  it('never reads a card with no rate for the job as costing nothing', () => {
    expect(
      offerEstimate(
        { currency: null, totalMicros: 0, unpriced: ['no_match'] },
        EUR_PRICE,
      ),
    ).toEqual({ pay: null, gap: 'no_rate', margin: null });
  });

  it('has no total for a card that prices the job in two currencies', () => {
    expect(offerEstimate('mixed_currency', EUR_PRICE)).toEqual({
      pay: null,
      gap: 'mixed_currency',
      margin: null,
    });
  });

  it('costs nothing for a job with no words, so the whole price is the margin', () => {
    expect(
      offerEstimate({ currency: null, totalMicros: 0, unpriced: [] }, EUR_PRICE).margin
        ?.marginMicros,
    ).toBe(500_000_000);
  });

  it('works out no margin for an asker who may not see a price', () => {
    expect(
      offerEstimate({ currency: 'EUR', totalMicros: 1, unpriced: [] }, undefined),
    ).toEqual({
      pay: { currency: 'EUR', totalMicros: 1, unpriced: [] },
      gap: null,
      margin: null,
    });
  });
});
