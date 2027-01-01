import { describe, expect, it } from 'vitest';

import { ApiError } from './api.js';
import { heldByOthers, heldLabel, holdNote, holdRefusal } from './holds.js';

describe('segment holds in the editor (issue #173)', () => {
  it('keeps only the segments someone else has open', () => {
    const held = heldByOthers([
      { segmentId: 3, mine: true, by: null },
      { segmentId: 5, mine: false, by: 'ana@example.test' },
      { segmentId: 8, mine: false, by: null },
    ]);
    expect([...held]).toEqual([
      [5, 'ana@example.test'],
      [8, null],
    ]);
  });

  it('tells a hold refusal from every other failure', () => {
    expect(holdRefusal(new ApiError(409, 'x', { heldBy: 'ana@example.test' }))).toBe(
      'ana@example.test',
    );
    expect(holdRefusal(new ApiError(409, 'x', { heldBy: null }))).toBeNull();
    // A version conflict is a 409 too, and not a hold's.
    expect(holdRefusal(new ApiError(409, 'stale', { error: 'stale', segment: {} }))).toBe(
      undefined,
    );
    expect(holdRefusal(new ApiError(500, 'x', { heldBy: 'a' }))).toBe(undefined);
    expect(holdRefusal(new Error('offline'))).toBe(undefined);
  });

  it('says who only when it was told', () => {
    expect(holdNote(12, null)).toBe(
      "Segment 12 is open in someone else's editor. It opens for you once they leave it.",
    );
    expect(holdNote(undefined, 'ana@example.test')).toContain(
      'This segment is open in the editor of ana@example.test',
    );
    expect(heldLabel(null)).toBe('In use by someone else');
    expect(heldLabel('ana@example.test')).toBe('In use by ana@example.test');
  });
});
