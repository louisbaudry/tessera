import { describe, expect, it } from 'vitest';

import {
  disputeProblem,
  ownerCanWithdraw,
  periodLabel,
  periodProblem,
  statementStatusLabel,
  vendorCanAnswer,
  vendorStatusLabel,
} from './statements-view.js';

describe('statement screens (issue #158)', () => {
  it('words each state for each side', () => {
    expect(statementStatusLabel('issued')).toBe('Awaiting the vendor');
    expect(statementStatusLabel('disputed')).toBe('Disputed');
    expect(vendorStatusLabel('issued')).toBe('Awaiting your answer');
    expect(vendorStatusLabel('confirmed')).toBe('You confirmed it');
  });

  it('offers each side only the moves the server allows', () => {
    expect(vendorCanAnswer('issued')).toBe(true);
    for (const s of ['confirmed', 'disputed', 'withdrawn'] as const) {
      expect(vendorCanAnswer(s), s).toBe(false);
    }
    expect(ownerCanWithdraw('issued')).toBe(true);
    expect(ownerCanWithdraw('disputed')).toBe(true);
    expect(ownerCanWithdraw('confirmed')).toBe(false);
    expect(ownerCanWithdraw('withdrawn')).toBe(false);
  });

  it('reads a period as a range, or one day', () => {
    expect(periodLabel('2026-03-01', '2026-03-31')).toBe('2026-03-01 to 2026-03-31');
    expect(periodLabel('2026-03-05', '2026-03-05')).toBe('2026-03-05');
  });

  it('refuses a period that is missing, backwards or ends after today', () => {
    const today = '2026-03-31';
    expect(periodProblem('2026-03-01', '2026-03-31', today)).toBeNull();
    expect(periodProblem('', '2026-03-31', today)).toMatch(/first and last day/);
    expect(periodProblem('2026-03-10', '2026-03-01', today)).toMatch(/before it starts/);
    expect(periodProblem('2026-03-01', '2026-04-01', today)).toMatch(/after today/);
  });

  it('asks a dispute to say what is wrong', () => {
    expect(disputeProblem('  ')).toMatch(/Say what is wrong/);
    expect(disputeProblem('x'.repeat(2001))).toMatch(/2,000/);
    expect(disputeProblem('job 3 is short')).toBeNull();
  });
});
