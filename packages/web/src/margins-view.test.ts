import { describe, expect, it } from 'vitest';

import {
  amountText,
  clientText,
  isLoss,
  leftOutLine,
  marginNotes,
  marginText,
  pairText,
  payText,
  priceText,
  readClient,
  readPrice,
  totalLine,
  type MarginProject,
} from './margins-view.js';

const base: MarginProject = {
  name: 'p',
  clientId: null,
  srcLang: 'en',
  tgtLang: 'de',
  price: { amountMicros: 300_000_000, currency: 'EUR' },
  pay: [{ currency: 'EUR', totalMicros: 100_000_000 }],
  payables: 1,
  incomplete: 0,
  open: 0,
  marginMicros: 200_000_000,
  gap: null,
};

describe('the margin report, in words', () => {
  it('words a margin in the price currency, and a loss as negative', () => {
    expect(marginText(base, 'en-US')).toBe('€200.00');
    const loss = { ...base, marginMicros: -5_000_000 };
    expect(marginText(loss, 'en-US')).toBe('-€5.00');
    expect(isLoss(loss)).toBe(true);
    expect(isLoss(base)).toBe(false);
  });

  it('says why there is no margin, never an amount', () => {
    expect(
      marginText({ ...base, price: null, marginMicros: null, gap: 'no_price' }),
    ).toBe('No price yet');
    expect(marginText({ ...base, marginMicros: null, gap: 'currency_mismatch' })).toBe(
      'Not worked out: paid in another currency',
    );
  });

  it('lists pay per currency, joined, never added', () => {
    expect(
      payText(
        [
          { currency: 'EUR', totalMicros: 1_000_000 },
          { currency: 'USD', totalMicros: 2_500_000 },
        ],
        'en-US',
      ),
    ).toBe('€1.00 + $2.50');
    expect(payText([])).toBe('Nothing yet');
  });

  it('names the client, the pair and the price', () => {
    expect(clientText(null)).toBe('None');
    expect(clientText(7)).toBe('Client 7');
    expect(pairText(base)).toBe('en → de');
    expect(pairText({ srcLang: null, tgtLang: null })).toBe('—');
    expect(priceText(null)).toBe('None');
    expect(priceText(base.price, 'en-US')).toBe('€300.00');
  });

  it('says what may still move a margin', () => {
    expect(marginNotes(base)).toEqual([]);
    expect(marginNotes({ ...base, open: 1, incomplete: 2 })).toEqual([
      '1 job not delivered yet, so its pay is not counted.',
      '2 payables have words with no rate, so the pay is too low.',
    ]);
    expect(marginNotes({ ...base, open: 3 })[0]).toBe(
      '3 jobs not delivered yet, so their pay is not counted.',
    );
  });

  it('words a total and what was left out of the totals', () => {
    expect(
      totalLine(
        {
          currency: 'EUR',
          projects: 2,
          priceMicros: 10_000_000,
          payMicros: 4_000_000,
          marginMicros: 6_000_000,
          provisional: 1,
        },
        'en-US',
      ),
    ).toBe('2 projects: €10.00 price, €4.00 pay, €6.00 margin; 1 may still move.');
    expect(leftOutLine([base])).toBeNull();
    expect(
      leftOutLine([
        { ...base, gap: 'no_price' },
        { ...base, gap: 'no_price' },
        { ...base, gap: 'currency_mismatch' },
      ]),
    ).toBe(
      'Not in the totals: 2 projects have no price, and 1 project was paid in a currency other than its price.',
    );
  });
});

describe('what an admin types', () => {
  it('reads a price, an empty amount clearing it', () => {
    expect(readPrice('1250.5', ' eur ')).toEqual({
      price: { amountMicros: 1_250_500_000, currency: 'EUR' },
    });
    expect(readPrice('  ', '')).toEqual({ price: null });
    expect(readPrice('1,5', 'EUR')).toHaveProperty('error');
    expect(readPrice('-3', 'EUR')).toHaveProperty('error');
    expect(readPrice('3', 'XYZ')).toHaveProperty('error');
    expect(readPrice('3', '')).toHaveProperty('error');
  });

  it('writes a stored price back as the plain decimal it was typed as', () => {
    expect(amountText(null)).toBe('');
    expect(amountText({ amountMicros: 1_250_500_000, currency: 'EUR' })).toBe('1250.5');
    expect(amountText({ amountMicros: 7_000_000, currency: 'EUR' })).toBe('7');
    expect(amountText({ amountMicros: 1, currency: 'EUR' })).toBe('0.000001');
    for (const text of ['1250.5', '7', '0.000001', '0'])
      expect(
        amountText(
          (
            readPrice(text, 'EUR') as {
              price: { amountMicros: number; currency: string };
            }
          ).price,
        ),
      ).toBe(text);
  });

  it('reads a client number, an empty field clearing it', () => {
    expect(readClient(' 12 ')).toEqual({ clientId: 12 });
    expect(readClient('')).toEqual({ clientId: null });
    for (const text of ['0', '-1', '1.5', 'abc', '01'])
      expect(readClient(text)).toHaveProperty('error');
  });
});
