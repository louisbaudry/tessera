import { describe, expect, it } from 'vitest';

import {
  MAX_CASCADE_GROUPS,
  MAX_CASCADE_WAIT_HOURS,
  cascadeOpensAt,
  isCascadeWait,
  poolMemberOpen,
} from './cascade.js';

const POSTED = '2026-12-12T08:00:00.000Z';

describe('isCascadeWait', () => {
  it('takes a whole number of hours from 1 to a week', () => {
    expect(isCascadeWait(1)).toBe(true);
    expect(isCascadeWait(MAX_CASCADE_WAIT_HOURS)).toBe(true);
    for (const bad of [0, -1, 1.5, MAX_CASCADE_WAIT_HOURS + 1, '4', null, undefined]) {
      expect(isCascadeWait(bad)).toBe(false);
    }
  });
});

describe('cascadeOpensAt', () => {
  it('opens group 1 at the post and each later group one wait after the last', () => {
    expect(cascadeOpensAt(POSTED, 1, 4)).toBe(POSTED);
    expect(cascadeOpensAt(POSTED, 2, 4)).toBe('2026-12-12T12:00:00.000Z');
    expect(cascadeOpensAt(POSTED, 4, 24)).toBe('2026-12-15T08:00:00.000Z');
  });

  it('refuses a group or a wait out of range, and a post time that is no instant', () => {
    expect(() => cascadeOpensAt(POSTED, 0, 4)).toThrow(RangeError);
    expect(() => cascadeOpensAt(POSTED, MAX_CASCADE_GROUPS + 1, 4)).toThrow(RangeError);
    expect(() => cascadeOpensAt(POSTED, 2, 0)).toThrow(RangeError);
    expect(() => cascadeOpensAt('soon', 2, 4)).toThrow(RangeError);
  });
});

describe('poolMemberOpen', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  it('is always open on a plain post', () => {
    expect(poolMemberOpen(null, now)).toBe(true);
  });
  it('opens a group at its instant, not a millisecond before', () => {
    expect(poolMemberOpen('2026-12-12T12:00:00.000Z', now)).toBe(true);
    expect(poolMemberOpen('2026-12-12T12:00:00.001Z', now)).toBe(false);
    expect(poolMemberOpen('2026-12-12T08:00:00.000Z', now)).toBe(true);
  });
});
