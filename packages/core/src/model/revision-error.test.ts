import { describe, expect, it } from 'vitest';

import {
  addErrorCounts,
  DEFAULT_ERROR_WEIGHTS,
  emptyErrorCounts,
  ERROR_CATEGORIES,
  ERROR_SEVERITIES,
  errorPoints,
  errorScore,
  errorScoringProblem,
  isErrorCategory,
  isErrorSeverity,
  meetsPassMark,
  totalErrors,
  type ErrorCounts,
} from './revision-error.js';

const counts = (
  cells: Partial<Record<string, Partial<Record<string, number>>>>,
): ErrorCounts => {
  const base = emptyErrorCounts() as Record<string, Record<string, number>>;
  for (const [c, row] of Object.entries(cells)) Object.assign(base[c]!, row);
  return base as ErrorCounts;
};

describe('revision errors (issue #449)', () => {
  it('names closed lists of categories and severities', () => {
    expect(ERROR_CATEGORIES).toEqual([
      'accuracy',
      'terminology',
      'language',
      'style',
      'locale',
      'markup',
    ]);
    expect(ERROR_SEVERITIES).toEqual(['minor', 'major', 'critical']);
    expect(isErrorCategory('style')).toBe(true);
    expect(isErrorCategory('typo')).toBe(false);
    expect(isErrorSeverity('major')).toBe(true);
    expect(isErrorSeverity('neutral')).toBe(false);
  });

  it('weighs each error by its severity, never its category', () => {
    const found = counts({
      accuracy: { major: 1 },
      style: { minor: 3 },
      markup: { critical: 1 },
    });
    expect(totalErrors(found)).toBe(5);
    expect(errorPoints(found, DEFAULT_ERROR_WEIGHTS)).toBe(5 + 3 + 10);
    expect(errorPoints(found, { minor: 0, major: 2, critical: 2 })).toBe(4);
  });

  it('adds counts cell by cell', () => {
    const sum = addErrorCounts(
      counts({ language: { minor: 1 } }),
      counts({ language: { minor: 2, major: 1 } }),
    );
    expect(sum.language).toEqual({ minor: 3, major: 1, critical: 0 });
    expect(totalErrors(sum)).toBe(4);
  });

  it('scores points per thousand words, and over no words gives none', () => {
    expect(errorScore(18, 2000)).toBe(9);
    expect(errorScore(0, 500)).toBe(0);
    expect(errorScore(3, 0)).toBeNull();
  });

  it('says whether a score meets a pass mark, and nothing without one', () => {
    expect(meetsPassMark(9, 10)).toBe(true);
    expect(meetsPassMark(10, 10)).toBe(true);
    expect(meetsPassMark(10.5, 10)).toBe(false);
    expect(meetsPassMark(9, null)).toBeNull();
    expect(meetsPassMark(null, 10)).toBeNull();
  });

  it('refuses weights out of range or out of order, and a bad pass mark', () => {
    expect(errorScoringProblem(DEFAULT_ERROR_WEIGHTS, null)).toBeNull();
    expect(errorScoringProblem(DEFAULT_ERROR_WEIGHTS, 25.5)).toBeNull();
    expect(errorScoringProblem({ minor: 1.5, major: 5, critical: 10 }, null)).toMatch(
      /minor/,
    );
    expect(errorScoringProblem({ minor: 1, major: 5, critical: 101 }, null)).toMatch(
      /critical/,
    );
    expect(errorScoringProblem({ minor: 5, major: 1, critical: 10 }, null)).toMatch(
      /weigh less/,
    );
    expect(errorScoringProblem(DEFAULT_ERROR_WEIGHTS, -1)).toMatch(/pass mark/);
    expect(errorScoringProblem(DEFAULT_ERROR_WEIGHTS, Number.NaN)).toMatch(/pass mark/);
  });
});
