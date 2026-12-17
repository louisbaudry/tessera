/**
 * The offer screen's wording (issue #434): fit and estimate joined by account, every roster vendor
 * kept, a missing rate never shown as nothing, no margin for a pm, and nothing converted.
 */
import { vendorRecord } from '@cat-tool/vendor-core';
import { describe, expect, it } from 'vitest';

import {
  deadlineFor,
  estimateNote,
  estimateText,
  fitText,
  isLoss,
  marginText,
  offerRows,
  wordsLine,
  eligibilityPath,
  type EligibilityView,
  type EstimatesView,
  type VendorEstimate,
} from './offer-view.js';

const NONE = vendorRecord([]);
const EUR = { amountMicros: 500_000_000, currency: 'EUR' };

const est = (over: Partial<VendorEstimate> & { accountId: number }): VendorEstimate => ({
  displayName: null,
  pay: { currency: 'EUR', totalMicros: 320_000_000, unpriced: [] },
  gap: null,
  margin: { marginMicros: 180_000_000, gap: null, incomplete: false },
  ...over,
});

const fit: EligibilityView = {
  pair: { src: 'en', tgt: 'de' },
  eligible: [{ accountId: 2, displayName: 'Ana', pairRecord: NONE }],
  excluded: [
    {
      accountId: 3,
      displayName: null,
      pairRecord: NONE,
      reasons: ['language_pair', 'busy'],
    },
  ],
};

const estimates: EstimatesView = {
  pair: { src: 'en', tgt: 'de' },
  at: '2026-12-17T09:00:00.000Z',
  perWord: true,
  words: { no_match: 3000, exact: 200 },
  price: EUR,
  estimates: [est({ accountId: 3 }), est({ accountId: 2 }), est({ accountId: 9 })],
};

describe('the offer screen', () => {
  it('lists every roster vendor once, fit first, with their estimate', () => {
    const rows = offerRows(fit, estimates);
    expect(rows.map((r) => [r.accountId, r.name, r.fits])).toEqual([
      [2, 'Ana', true],
      [3, 'Account 3', false],
      // Known to the estimate and not yet to eligibility: kept, never dropped.
      [9, 'Account 9', false],
    ]);
    expect(rows[1]?.fit).toBe('Does not list this pair, says they are busy.');
    expect(rows[0]?.record).toBe('No offer answered yet. Nothing delivered yet.');
    expect(rows.every((r) => r.estimate !== null)).toBe(true);
  });

  it('shows the fit before the estimates arrive, and the estimates before the fit', () => {
    expect(offerRows(fit, null).map((r) => r.estimate)).toEqual([null, null]);
    expect(offerRows(null, estimates).map((r) => r.fit)).toEqual([
      'Not read yet',
      'Not read yet',
      'Not read yet',
    ]);
  });

  it('says "Fits" for no reason', () => {
    expect(fitText([])).toBe('Fits');
    expect(fitText(['not_in_client_pool'])).toBe(
      'Is not in this client\u2019s vendor pool.',
    );
  });

  it('words the pay, never a missing rate as nothing', () => {
    expect(estimateText(est({ accountId: 1 }), 'en-GB')).toBe('€320.00');
    expect(
      estimateText(est({ accountId: 1, pay: null, gap: 'no_rate', margin: null })),
    ).toBe('No rate for this pair');
    expect(
      estimateText(est({ accountId: 1, pay: null, gap: 'mixed_currency', margin: null })),
    ).toBe('Not worked out: the card uses two currencies');
    expect(
      estimateText(
        est({ accountId: 1, pay: { currency: null, totalMicros: 0, unpriced: [] } }),
      ),
    ).toBe('Nothing to pay');
  });

  it('says when a tier went unpriced', () => {
    expect(estimateNote(est({ accountId: 1 }))).toBeNull();
    expect(
      estimateNote(
        est({
          accountId: 1,
          pay: { currency: 'EUR', totalMicros: 1, unpriced: ['exact', 'no_match'] },
        }),
      ),
    ).toBe('2 tiers have words and no rate, so the pay is too low.');
  });

  it('words the margin for an admin, nothing for a pm, and converts nothing', () => {
    expect(marginText(est({ accountId: 1 }), EUR, 'en-GB')).toBe('€180.00');
    expect(marginText(est({ accountId: 1 }), undefined)).toBeNull();
    expect(
      marginText(
        est({
          accountId: 1,
          margin: { marginMicros: null, gap: 'currency_mismatch', incomplete: false },
        }),
        EUR,
      ),
    ).toBe('Not worked out: paid in another currency');
    expect(
      marginText(
        est({
          accountId: 1,
          margin: { marginMicros: null, gap: 'no_price', incomplete: false },
        }),
        null,
      ),
    ).toBe('No price yet');
    expect(
      marginText(est({ accountId: 1, pay: null, gap: 'no_rate', margin: null }), EUR),
    ).toBe('\u2014');
  });

  it('flags a loss', () => {
    expect(isLoss(est({ accountId: 1 }))).toBe(false);
    expect(
      isLoss(
        est({
          accountId: 1,
          margin: { marginMicros: -1, gap: null, incomplete: false },
        }),
      ),
    ).toBe(true);
    expect(isLoss(est({ accountId: 1, margin: null }))).toBe(false);
  });

  it('counts the words once, and none when they are not per word', () => {
    expect(wordsLine(estimates)).toBe(
      '3,200 words to translate, analysed against the project\u2019s memories now.',
    );
    expect(wordsLine({ ...estimates, perWord: false, words: null })).toBeNull();
  });

  it('turns a chosen day into the end of that day, and nothing into no deadline', () => {
    expect(deadlineFor('2026-12-20')).toBe('2026-12-20T23:59:59Z');
    expect(deadlineFor('')).toBeNull();
    expect(deadlineFor('20/12/2026')).toBeNull();
  });
});

describe('eligibilityPath (issue #439)', () => {
  it('reads the job up to the chosen deadline', () => {
    expect(eligibilityPath('job one', '2099-01-31')).toBe(
      '/api/vendors/eligibility?project=job%20one&deadline=2099-01-31',
    );
  });

  it('reads today alone with no deadline, or one only half typed', () => {
    expect(eligibilityPath('job', null)).toBe('/api/vendors/eligibility?project=job');
    expect(eligibilityPath('job', '')).toBe('/api/vendors/eligibility?project=job');
    expect(eligibilityPath('job', '2099-01')).toBe(
      '/api/vendors/eligibility?project=job',
    );
  });
});
