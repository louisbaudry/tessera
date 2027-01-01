import { describe, expect, it } from 'vitest';
import {
  microsToAmount,
  parseAmountMicros,
  planBalance,
  planCoverage,
  planEndsOn,
  planMonthAt,
  planMonthStart,
  planPrice,
  planTermsProblem,
  type PlanEvent,
  type PlanTerms,
} from './plan.js';

const plan: PlanTerms = {
  startsOn: '2027-01-15',
  months: 12,
  monthlyWords: 1000,
  carryOverMonths: 1,
  rateMicros: 100_000, // 0.10 a word
  overageRateMicros: null,
  endedOn: null,
};

const draw = (at: string, words: number, orderId = 1, tgtLang = 'fr'): PlanEvent => ({
  kind: 'draw',
  orderId,
  tgtLang,
  words,
  at,
});
const release = (at: string, orderId = 1, tgtLang = 'fr'): PlanEvent => ({
  kind: 'release',
  orderId,
  tgtLang,
  words: 0,
  at,
});

describe('planTermsProblem', () => {
  it('accepts terms a person could agree to', () => {
    expect(planTermsProblem(plan)).toBeNull();
  });

  it('refuses a start after day 28, so no month is ever clamped', () => {
    expect(planTermsProblem({ ...plan, startsOn: '2027-01-29' })).toMatch(/day 1 to 28/);
    expect(planTermsProblem({ ...plan, startsOn: '2027-02-30' })).toMatch(/date/);
  });

  it.each([
    ['months', 0],
    ['months', 1.5],
    ['monthlyWords', 0],
    ['carryOverMonths', -1],
    ['rateMicros', -1],
    ['rateMicros', 0.5],
  ] as const)('refuses %s = %s', (field, value) => {
    expect(planTermsProblem({ ...plan, [field]: value })).not.toBeNull();
  });

  it('refuses a negative overage rate and accepts none', () => {
    expect(planTermsProblem({ ...plan, overageRateMicros: -5 })).not.toBeNull();
    expect(planTermsProblem({ ...plan, overageRateMicros: 0 })).toBeNull();
  });
});

describe('plan months', () => {
  it('count from the start date, not the calendar', () => {
    expect(planMonthStart(plan, 0)).toBe('2027-01-15');
    expect(planMonthStart(plan, 1)).toBe('2027-02-15');
    expect(planMonthStart(plan, 12)).toBe('2028-01-15');
    expect(planMonthAt(plan, '2027-01-15T00:00:00.000Z')).toBe(0);
    expect(planMonthAt(plan, '2027-02-14T23:59:59.999Z')).toBe(0);
    expect(planMonthAt(plan, '2027-02-15T00:00:00.000Z')).toBe(1);
    expect(planMonthAt(plan, '2027-12-31T12:00:00.000Z')).toBe(11);
  });

  it('are none before the start, after the term, or from the end date', () => {
    expect(planMonthAt(plan, '2027-01-14T23:59:59.000Z')).toBeNull();
    expect(planMonthAt(plan, '2028-01-15T00:00:00.000Z')).toBeNull();
    const ended = { ...plan, endedOn: '2027-03-01' };
    expect(planEndsOn(ended)).toBe('2027-03-01');
    expect(planEndsOn(plan)).toBe('2028-01-15');
    expect(planMonthAt(ended, '2027-02-28T10:00:00.000Z')).toBe(1);
    expect(planMonthAt(ended, '2027-03-01T00:00:00.000Z')).toBeNull();
  });
});

describe('planBalance', () => {
  it('is the month’s allowance with nothing drawn', () => {
    const b = planBalance(plan, [], '2027-01-20T00:00:00.000Z');
    expect(b.month).toBe(0);
    expect(b.available).toBe(1000);
  });

  it('is nothing outside the plan', () => {
    expect(planBalance(plan, [], '2027-01-01T00:00:00.000Z').available).toBe(0);
    expect(planBalance(plan, [], '2028-02-01T00:00:00.000Z')).toMatchObject({
      month: null,
      available: 0,
    });
  });

  it('is the allowance less the draws plus the releases, whatever the rows', () => {
    const events = [
      draw('2027-01-16T00:00:00.000Z', 300, 1),
      draw('2027-01-17T00:00:00.000Z', 200, 2),
      release('2027-01-18T00:00:00.000Z', 1),
      draw('2027-01-19T00:00:00.000Z', 100, 3),
    ];
    expect(planBalance(plan, events, '2027-01-20T00:00:00.000Z').available).toBe(700);
  });

  it('carries unused words over and then lets them expire', () => {
    const events = [draw('2027-01-16T00:00:00.000Z', 400)];
    // Month 1: the 600 left of month 0 plus month 1's 1000.
    expect(planBalance(plan, events, '2027-02-20T00:00:00.000Z').available).toBe(1600);
    // Month 2: month 0 has expired (one month of carry-over); months 1 and 2 remain.
    expect(planBalance(plan, events, '2027-03-20T00:00:00.000Z').available).toBe(2000);
    const month0 = planBalance(plan, events, '2027-03-20T00:00:00.000Z').months[0]!;
    expect(month0).toMatchObject({
      granted: 1000,
      used: 400,
      remaining: 600,
      expired: true,
    });
    expect(month0.expiresOn).toBe('2027-03-15');
  });

  it('draws from the oldest usable month first', () => {
    const events = [
      draw('2027-01-16T00:00:00.000Z', 400, 1),
      // Month 1: 600 of month 0 are usable, then month 1.
      draw('2027-02-16T00:00:00.000Z', 800, 2),
    ];
    const b = planBalance(plan, events, '2027-02-20T00:00:00.000Z');
    expect(b.months.map((m) => m.used)).toEqual([1000, 200]);
    expect(b.available).toBe(800);
    // In month 2 only month 1's 800 and month 2's 1000 are left; nothing of month 0 expired unused.
    expect(planBalance(plan, events, '2027-03-20T00:00:00.000Z').available).toBe(1800);
  });

  it('gives a release back to the months its draw took, once', () => {
    const events = [
      draw('2027-01-16T00:00:00.000Z', 400, 1),
      draw('2027-02-16T00:00:00.000Z', 800, 2),
      release('2027-02-17T00:00:00.000Z', 2),
      release('2027-02-18T00:00:00.000Z', 2),
    ];
    const b = planBalance(plan, events, '2027-02-20T00:00:00.000Z');
    expect(b.months.map((m) => m.used)).toEqual([400, 0]);
    expect(b.available).toBe(1600);
  });

  it('keeps words released after their month expired expired', () => {
    const events = [
      draw('2027-01-16T00:00:00.000Z', 1000, 1),
      release('2027-03-16T00:00:00.000Z', 1),
    ];
    expect(planBalance(plan, events, '2027-03-20T00:00:00.000Z').available).toBe(2000);
  });

  it('never goes negative', () => {
    const events = [draw('2027-01-16T00:00:00.000Z', 5000)];
    const b = planBalance(plan, events, '2027-01-20T00:00:00.000Z');
    expect(b.available).toBe(0);
    expect(b.months[0]).toMatchObject({ used: 1000, remaining: 0 });
  });

  it('ignores an event after the moment read', () => {
    const events = [draw('2027-01-25T00:00:00.000Z', 300)];
    expect(planBalance(plan, events, '2027-01-20T00:00:00.000Z').available).toBe(1000);
  });

  it('grants no month from the end date on', () => {
    const ended = { ...plan, endedOn: '2027-02-15' };
    const b = planBalance(ended, [], '2027-02-10T00:00:00.000Z');
    expect(b.available).toBe(1000);
    expect(planBalance(ended, [], '2027-02-16T00:00:00.000Z').available).toBe(0);
    expect(planBalance(ended, [], '2027-06-01T00:00:00.000Z').months).toHaveLength(1);
  });
});

describe('planCoverage', () => {
  it('covers each target in turn from one balance', () => {
    const lines = planCoverage(plan, [], '2027-01-20T00:00:00.000Z', [
      { tgtLang: 'fr', words: 700 },
      { tgtLang: 'de', words: 700 },
    ]);
    expect(lines).toEqual([
      { tgtLang: 'fr', words: 700, covered: 700, overage: 0 },
      { tgtLang: 'de', words: 700, covered: 300, overage: 400 },
    ]);
  });

  it('covers nothing outside the plan', () => {
    expect(
      planCoverage(plan, [], '2026-12-20T00:00:00.000Z', [{ tgtLang: 'fr', words: 10 }]),
    ).toEqual([{ tgtLang: 'fr', words: 10, covered: 0, overage: 10 }]);
  });
});

describe('planPrice', () => {
  const lines = [
    { tgtLang: 'fr', words: 700, covered: 700, overage: 0 },
    { tgtLang: 'de', words: 700, covered: 300, overage: 400 },
  ];

  it('charges the overage at the plan’s rate and nothing for covered words', () => {
    const p = planPrice(plan, lines, null);
    expect(p.lines.map((l) => l.overagePrice)).toEqual([0, 40]);
    expect(p).toMatchObject({ overageTotal: 40, rushSurcharge: 0, total: 40 });
  });

  it('charges the overage at the overage rate when the plan names one', () => {
    const p = planPrice({ ...plan, overageRateMicros: 125_000 }, lines, null);
    expect(p.total).toBe(50);
  });

  it('puts rush on what all the words would cost at the plan’s rate', () => {
    // 1,400 words at 0.10 = 140; 25 % of it = 35, on top of the 40 of overage.
    const p = planPrice(plan, lines, 25);
    expect(p).toMatchObject({ overageTotal: 40, rushSurcharge: 35, total: 75 });
    // Fully covered and rush: the client pays for the speed alone.
    const covered = planPrice(
      plan,
      [{ tgtLang: 'fr', words: 100, covered: 100, overage: 0 }],
      10,
    );
    expect(covered.total).toBe(1);
  });

  it('is zero for a covered order with no rush', () => {
    expect(planPrice(plan, [lines[0]!], null).total).toBe(0);
  });

  it('rounds to the cent, half up', () => {
    const p = planPrice(
      { ...plan, rateMicros: 12_345 },
      [{ tgtLang: 'fr', words: 3, covered: 0, overage: 3 }],
      null,
    );
    // 3 * 0.012345 = 0.037035, to the cent 0.04.
    expect(p.total).toBe(0.04);
  });

  it('refuses a rush percentage that is not one', () => {
    expect(() => planPrice(plan, lines, 0)).toThrow(RangeError);
  });
});

describe('micros', () => {
  it('convert to an amount to the cent, half up', () => {
    expect(microsToAmount(0)).toBe(0);
    expect(microsToAmount(5_000)).toBe(0.01);
    expect(microsToAmount(4_999)).toBe(0);
    expect(microsToAmount(1_234_567)).toBe(1.23);
  });

  it('are read from a decimal a person typed', () => {
    expect(parseAmountMicros('0.12')).toBe(120_000);
    expect(parseAmountMicros('3')).toBe(3_000_000);
    expect(parseAmountMicros('0.000001')).toBe(1);
    for (const bad of ['', '-1', '1.2345678', 'abc', '1e3', '.5', '1.']) {
      expect(parseAmountMicros(bad)).toBeNull();
    }
  });
});
