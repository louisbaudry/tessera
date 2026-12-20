import { describe, expect, it } from 'vitest';

import { isRevised } from './revision.js';

const confirmed = { status: 'confirmed', locked: false, updatedAt: 'v1' } as const;

describe('isRevised', () => {
  it('holds while the mark is the segment version and the segment is confirmed', () => {
    expect(isRevised(confirmed, 'v1')).toBe(true);
  });

  it('lapses once the segment has a later version', () => {
    expect(isRevised({ ...confirmed, updatedAt: 'v2' }, 'v1')).toBe(false);
  });

  it('needs a mark', () => {
    expect(isRevised(confirmed, undefined)).toBe(false);
    expect(isRevised(confirmed, null)).toBe(false);
  });

  it('is never true of a segment that is not confirmed, or is locked', () => {
    expect(isRevised({ ...confirmed, status: 'translated' }, 'v1')).toBe(false);
    expect(isRevised({ ...confirmed, locked: true }, 'v1')).toBe(false);
  });
});
