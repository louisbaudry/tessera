import { describe, expect, it } from 'vitest';

import {
  isProvisional,
  marginTotals,
  parseMicros,
  projectMargin,
  type MarginPayable,
} from './margin.js';

const eur = (amountMicros: number) => ({ amountMicros, currency: 'EUR' });
const paid = (
  currency: string | null,
  totalMicros: number,
  complete = true,
): MarginPayable => ({ currency, totalMicros, complete });

describe('projectMargin', () => {
  it('is the price less the pay that locked, in the price currency', () => {
    const m = projectMargin(
      eur(1_000_000_000),
      [paid('EUR', 300_000_000), paid('EUR', 150_500_000)],
      0,
    );
    expect(m.marginMicros).toBe(549_500_000);
    expect(m.gap).toBeNull();
    expect(m.pay).toEqual([{ currency: 'EUR', totalMicros: 450_500_000 }]);
    expect(m.payables).toBe(2);
  });

  it('can be negative: a job that cost more than it earned says so', () => {
    expect(projectMargin(eur(100), [paid('EUR', 250)], 0).marginMicros).toBe(-150);
  });

  it('is the whole price with nothing paid yet, and counts the open jobs', () => {
    const m = projectMargin(eur(500), [], 2);
    expect(m.marginMicros).toBe(500);
    expect(m.open).toBe(2);
    expect(isProvisional(m)).toBe(true);
  });

  it('is unset with no price, but still lists the pay', () => {
    const m = projectMargin(null, [paid('EUR', 40)], 0);
    expect(m).toMatchObject({ marginMicros: null, gap: 'no_price' });
    expect(m.pay).toEqual([{ currency: 'EUR', totalMicros: 40 }]);
  });

  it('never converts: a payable in another currency leaves the margin unset', () => {
    const m = projectMargin(
      eur(1000),
      [paid('EUR', 100), paid('USD', 50), paid('CHF', 5)],
      0,
    );
    expect(m).toMatchObject({ marginMicros: null, gap: 'currency_mismatch' });
    expect(m.pay).toEqual([
      { currency: 'CHF', totalMicros: 5 },
      { currency: 'EUR', totalMicros: 100 },
      { currency: 'USD', totalMicros: 50 },
    ]);
  });

  it('lets a payable with no currency owe nothing and block nothing', () => {
    const m = projectMargin(eur(1000), [paid(null, 0, false), paid('EUR', 100)], 0);
    expect(m).toMatchObject({ marginMicros: 900, gap: null, incomplete: 1 });
    expect(m.pay).toEqual([{ currency: 'EUR', totalMicros: 100 }]);
  });

  it('keeps a margin over an incomplete payable, flagged as provisional', () => {
    const m = projectMargin(eur(1000), [paid('EUR', 100, false)], 0);
    expect(m.marginMicros).toBe(900);
    expect(m.incomplete).toBe(1);
    expect(isProvisional(m)).toBe(true);
    expect(isProvisional(projectMargin(eur(1000), [paid('EUR', 100)], 0))).toBe(false);
  });
});

describe('marginTotals', () => {
  it('sums per price currency, never across, and leaves out a project with no margin', () => {
    const totals = marginTotals([
      projectMargin(eur(1000), [paid('EUR', 400)], 0),
      projectMargin(eur(500), [paid('EUR', 100, false)], 0),
      projectMargin({ amountMicros: 800, currency: 'USD' }, [], 1),
      projectMargin(eur(9999), [paid('USD', 1)], 0),
      projectMargin(null, [paid('EUR', 50)], 0),
    ]);
    expect(totals).toEqual([
      {
        currency: 'EUR',
        projects: 2,
        priceMicros: 1500,
        payMicros: 500,
        marginMicros: 1000,
        provisional: 1,
      },
      {
        currency: 'USD',
        projects: 1,
        priceMicros: 800,
        payMicros: 0,
        marginMicros: 800,
        provisional: 1,
      },
    ]);
  });

  it('is empty with nothing priced', () => {
    expect(marginTotals([projectMargin(null, [], 0)])).toEqual([]);
  });
});

describe('parseMicros', () => {
  it('reads a decimal amount as whole micros, with no float rounding', () => {
    expect(parseMicros('1250')).toBe(1_250_000_000);
    expect(parseMicros(' 1250.5 ')).toBe(1_250_500_000);
    expect(parseMicros('0.000001')).toBe(1);
    expect(parseMicros('0.29')).toBe(290_000);
    expect(parseMicros('0')).toBe(0);
  });

  it('refuses a sign, a comma, a seventh decimal, an empty field and an amount too large', () => {
    for (const text of [
      '-1',
      '+1',
      '1,5',
      '1.0000001',
      '',
      '.5',
      '5.',
      '1e3',
      '9999999999999999',
    ])
      expect(parseMicros(text)).toBeNull();
  });
});
