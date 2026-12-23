import { emptyErrorCounts, type ErrorCounts } from '@cat-tool/core/model';
import type { ScoredRecord, VendorRecord } from '@cat-tool/vendor-core';
import { describe, expect, it } from 'vitest';

import {
  acceptanceLabel,
  declinesLabel,
  onTimeLabel,
  pairLabel,
  qaLabel,
  reworkLabel,
  revisionCategories,
  revisionLabel,
  unpairedLabel,
  unspecifiedLabel,
} from './vendor-record.js';

const record = (over: Partial<VendorRecord> = {}): VendorRecord => ({
  answered: 0,
  accepted: 0,
  timed: 0,
  onTime: 0,
  delivered: 0,
  qaJobs: 0,
  qaBlocking: 0,
  qaWords: 0,
  declineReasons: { no_capacity: 0, rate: 0, subject: 0, language_pair: 0, other: 0 },
  reworked: 0,
  reworkRounds: 0,
  revisionJobs: 0,
  revisionWords: 0,
  revisionErrors: emptyErrorCounts(),
  ...over,
});

describe('acceptanceLabel', () => {
  it('says nothing has been answered rather than showing 0 of 0 or a rate', () => {
    expect(acceptanceLabel(record())).toBe('No offer answered yet');
  });

  it('always gives the count with the number it is out of', () => {
    expect(acceptanceLabel(record({ answered: 5, accepted: 4 }))).toBe(
      'Accepted 4 of 5 offers answered',
    );
    expect(acceptanceLabel(record({ answered: 1, accepted: 0 }))).toBe(
      'Accepted 0 of 1 offer answered',
    );
  });

  it('never prints a percentage', () => {
    expect(acceptanceLabel(record({ answered: 3, accepted: 2 }))).not.toContain('%');
  });
});

describe('onTimeLabel', () => {
  it('says nothing was delivered yet when that is so', () => {
    expect(onTimeLabel(record())).toBe('Nothing delivered yet');
  });

  it('says when the deliveries had no deadline, so nothing can be on time', () => {
    expect(onTimeLabel(record({ delivered: 2 }))).toBe(
      '2 deliveries, none with a deadline',
    );
    expect(onTimeLabel(record({ delivered: 1 }))).toBe(
      '1 delivery, none with a deadline',
    );
  });

  it('reads on time against the deliveries that had a deadline', () => {
    expect(onTimeLabel(record({ delivered: 4, timed: 4, onTime: 3 }))).toBe(
      'On time 3 of 4 deliveries with a deadline',
    );
  });

  it('names the deliveries left out of the sample', () => {
    expect(onTimeLabel(record({ delivered: 5, timed: 4, onTime: 4 }))).toBe(
      'On time 4 of 4 deliveries with a deadline (1 without one)',
    );
  });
});

describe('qaLabel (issue #197)', () => {
  it('says nothing when nothing was delivered, and says so when nothing was counted', () => {
    expect(qaLabel(record())).toBeNull();
    expect(qaLabel(record({ delivered: 2 }))).toBe('No QA count from a delivery yet');
  });

  it('gives the counts first and the rate per thousand words after them, never a percentage', () => {
    const label = qaLabel(
      record({ delivered: 4, qaJobs: 3, qaBlocking: 2, qaWords: 12400 }),
    )!;
    expect(label).toBe(
      `2 blocking QA findings in ${(12400).toLocaleString()} words over 3 deliveries (${(0.16).toLocaleString()} per 1,000 words)`,
    );
    expect(label).not.toContain('%');
  });

  it('reads a clean sample as zero findings, with its size', () => {
    expect(
      qaLabel(record({ delivered: 1, qaJobs: 1, qaBlocking: 0, qaWords: 500 })),
    ).toBe('0 blocking QA findings in 500 words over 1 delivery (0 per 1,000 words)');
  });
});

describe('pairLabel and unpairedLabel (issue #197)', () => {
  it('names a pair by its subtags', () => {
    expect(pairLabel({ src: 'en', tgt: 'de' })).toBe('en \u2192 de');
  });

  it('says what the pair lines leave out, and nothing when they leave out nothing', () => {
    expect(unpairedLabel(0)).toBeNull();
    expect(unpairedLabel(1)).toBe(
      '1 offer answered before the pair was recorded, in the totals only',
    );
  });
});

describe('declinesLabel (issue #423)', () => {
  const reasons = (over: Partial<VendorRecord['declineReasons']>) => ({
    ...record().declineReasons,
    ...over,
  });

  it('says nothing for a vendor who declined nothing', () => {
    expect(declinesLabel(record({ answered: 2, accepted: 2 }))).toBeNull();
  });

  it('names each reason given, then the declines with none, adding up to the declines', () => {
    expect(
      declinesLabel(
        record({
          answered: 5,
          accepted: 1,
          declineReasons: reasons({ no_capacity: 2, rate: 1 }),
        }),
      ),
    ).toBe('Declined 4: 2 no capacity, 1 rate, 1 no reason given');
  });

  it('says so when no decline gave a reason', () => {
    expect(declinesLabel(record({ answered: 1, accepted: 0 }))).toBe(
      'Declined 1: 1 no reason given',
    );
  });
});

describe('unspecifiedLabel (issue #423)', () => {
  it('says nothing when every answered offer named a specialty', () => {
    expect(unspecifiedLabel(0)).toBeNull();
  });

  it('counts the offers that named none', () => {
    expect(unspecifiedLabel(1)).toBe(
      '1 offer answered with no specialty named, in the totals only',
    );
  });
});

describe('reworkLabel (issue #427)', () => {
  it('says nothing with no delivery, or none sent back', () => {
    expect(reworkLabel(record())).toBeNull();
    expect(reworkLabel(record({ delivered: 3 }))).toBeNull();
  });

  it('counts the jobs sent back out of the deliveries, and the rounds', () => {
    expect(reworkLabel(record({ delivered: 4, reworked: 1, reworkRounds: 1 }))).toBe(
      'Sent back 1 of 4 deliveries (1 round)',
    );
    expect(reworkLabel(record({ delivered: 1, reworked: 1, reworkRounds: 3 }))).toBe(
      'Sent back 1 of 1 delivery (3 rounds)',
    );
  });
});

describe('revisionLabel (issue #449)', () => {
  const errors = (cells: Record<string, Record<string, number>>): ErrorCounts => {
    const base = emptyErrorCounts() as Record<string, Record<string, number>>;
    for (const [c, row] of Object.entries(cells)) Object.assign(base[c]!, row);
    return base as ErrorCounts;
  };
  const scored = (over: Partial<ScoredRecord> = {}): ScoredRecord => ({
    ...record({ delivered: 1 }),
    revisionPoints: 0,
    revisionScore: null,
    meetsPassMark: null,
    ...over,
  });

  it('says nothing before a delivery, and that nothing was counted before a sign-off', () => {
    expect(revisionLabel(scored({ delivered: 0 }), null)).toBeNull();
    expect(revisionLabel(scored(), null)).toBe(
      'No revision count from a signed-off job yet',
    );
  });

  it('gives the errors, the words and the jobs before the points and the score', () => {
    const r = scored({
      revisionJobs: 1,
      revisionWords: 2000,
      revisionErrors: errors({ accuracy: { major: 1 }, style: { minor: 2 } }),
      revisionPoints: 7,
      revisionScore: 3.5,
    });
    expect(revisionLabel(r, null)).toBe(
      '3 revision errors (1 major, 2 minor) in 2,000 words over 1 job signed off: 7 points, 3.5 per 1,000 words',
    );
    expect(revisionCategories(r)).toBe('Accuracy 1, Style 2');
  });

  it('names the pass mark only when the tenant set one', () => {
    const r = scored({
      revisionJobs: 2,
      revisionWords: 1000,
      revisionPoints: 0,
      revisionScore: 0,
    });
    expect(revisionLabel({ ...r, meetsPassMark: true }, 5)).toBe(
      'No revision error in 1,000 words over 2 jobs signed off: 0 points, 0 per 1,000 words, within the pass mark of 5',
    );
    expect(
      revisionLabel(
        { ...r, revisionScore: 6.25, revisionPoints: 6, meetsPassMark: false },
        5,
      ),
    ).toMatch(/6\.25 per 1,000 words, above the pass mark of 5$/);
    expect(revisionCategories(r)).toBeNull();
  });
});
