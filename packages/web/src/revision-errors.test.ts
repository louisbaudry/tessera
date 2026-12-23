import { emptyErrorCounts, type ErrorCounts } from '@cat-tool/core/model';
import { describe, expect, it } from 'vitest';

import type { RevisionErrorView } from './api.js';
import { categoryBreakdown, panelErrors, severityBreakdown } from './revision-errors.js';

const err = (id: number, segmentId: number): RevisionErrorView => ({
  id,
  segmentId,
  category: 'style',
  severity: 'minor',
  note: null,
  version: 'v',
  recordedAt: 'n',
});

describe('the revision errors panel (issue #449)', () => {
  it('lists errors by segment order then as recorded, leaving out a segment it does not hold', () => {
    const positions = new Map([
      [10, 2],
      [20, 0],
    ]);
    const shown = panelErrors(
      [err(1, 10), err(2, 20), err(3, 99), err(4, 20)],
      positions,
    );
    expect(shown.map((e) => [e.id, e.position])).toEqual([
      [2, 1],
      [4, 1],
      [1, 3],
    ]);
  });

  it('reads counts as words, most severe first', () => {
    const counts = emptyErrorCounts() as Record<string, Record<string, number>>;
    counts.accuracy!.critical = 1;
    counts.style!.minor = 2;
    counts.markup!.minor = 1;
    expect(severityBreakdown(counts as ErrorCounts)).toBe('1 critical, 3 minor');
    expect(categoryBreakdown(counts as ErrorCounts)).toBe(
      'Accuracy 1, Style 2, Tags and formatting 1',
    );
    expect(severityBreakdown(emptyErrorCounts())).toBe('no error');
    expect(categoryBreakdown(emptyErrorCounts())).toBeNull();
  });
});
