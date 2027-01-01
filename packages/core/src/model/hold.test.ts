import { describe, expect, it } from 'vitest';
import { HOLD_RENEW_MS, HOLD_TTL_MS, SegmentHolds } from './hold.js';

const ana = { accountId: 1, label: 'ana@example.test' };
const ben = { accountId: 2, label: 'ben@example.test' };

describe('segment holds (issue #173)', () => {
  it('refuses a segment another account holds, and names the holder', () => {
    const holds = new SegmentHolds();
    expect(holds.claim('p', 7, ana, 0).ok).toBe(true);
    const refused = holds.claim('p', 7, ben, 10);
    expect(refused.ok).toBe(false);
    expect(refused.hold.accountId).toBe(1);
    expect(holds.heldByOther('p', 7, 2, 10)?.label).toBe('ana@example.test');
    expect(holds.heldByOther('p', 7, 1, 10)).toBeNull();
  });

  it('keeps projects apart', () => {
    const holds = new SegmentHolds();
    holds.claim('p', 7, ana, 0);
    expect(holds.claim('q', 7, ben, 0).ok).toBe(true);
  });

  it('renews its own hold, and lets it expire once no one renews it', () => {
    const holds = new SegmentHolds();
    holds.claim('p', 7, ana, 0);
    holds.claim('p', 7, ana, HOLD_RENEW_MS);
    expect(holds.heldByOther('p', 7, 2, HOLD_TTL_MS)).not.toBeNull();
    expect(holds.heldByOther('p', 7, 2, HOLD_RENEW_MS + HOLD_TTL_MS)).toBeNull();
    expect(holds.claim('p', 7, ben, HOLD_RENEW_MS + HOLD_TTL_MS).ok).toBe(true);
    expect(HOLD_RENEW_MS * 2).toBeLessThan(HOLD_TTL_MS);
  });

  it('releases only its own hold', () => {
    const holds = new SegmentHolds();
    holds.claim('p', 7, ana, 0);
    expect(holds.release('p', 7, 2, 1)).toBe(false);
    expect(holds.list('p', 1)).toHaveLength(1);
    expect(holds.release('p', 7, 1, 1)).toBe(true);
    expect(holds.list('p', 1)).toEqual([]);
    expect(holds.claim('p', 7, ben, 2).ok).toBe(true);
  });

  it('lets one account hold several segments, and lists them in order', () => {
    const holds = new SegmentHolds();
    holds.claim('p', 9, ana, 0);
    holds.claim('p', 3, ana, 0);
    holds.claim('p', 5, ben, 0);
    expect(holds.list('p', 1).map((h) => [h.segmentId, h.accountId])).toEqual([
      [3, 1],
      [5, 2],
      [9, 1],
    ]);
  });
});
