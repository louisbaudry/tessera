import { describe, expect, it } from 'vitest';

import { DRAFT_ENGINES } from './engine.js';
import {
  AI_SPEND_LIMIT_MAX,
  AI_USAGE_UNITS,
  isAiSpendLimit,
  spendLimitReached,
  usageUnit,
} from './usage.js';

describe('usageUnit', () => {
  it('counts DeepL in characters and the model engine in tokens', () => {
    expect(usageUnit('deepl')).toBe('characters');
    expect(usageUnit('tessera')).toBe('tokens');
  });

  it('names a known unit for every engine', () => {
    for (const engine of DRAFT_ENGINES)
      expect(AI_USAGE_UNITS).toContain(usageUnit(engine));
  });
});

describe('a spend limit (issue #150, D43)', () => {
  it('is a positive whole number, up to the largest the routes accept', () => {
    for (const ok of [1, 50_000, AI_SPEND_LIMIT_MAX])
      expect(isAiSpendLimit(ok)).toBe(true);
    for (const bad of [0, -1, 1.5, AI_SPEND_LIMIT_MAX + 1, NaN, Infinity, '100', null])
      expect(isAiSpendLimit(bad), String(bad)).toBe(false);
  });

  it('is reached at the limit and beyond, never before, and never with no limit', () => {
    expect(spendLimitReached(99, 100)).toBe(false);
    expect(spendLimitReached(100, 100)).toBe(true);
    expect(spendLimitReached(250, 100)).toBe(true);
    expect(spendLimitReached(0, null)).toBe(false);
    expect(spendLimitReached(Number.MAX_SAFE_INTEGER, null)).toBe(false);
  });
});
