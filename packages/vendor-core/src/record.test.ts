import { describe, expect, it } from 'vitest';

import {
  blockingPerThousandWords,
  vendorRecord,
  vendorRecordByPair,
  vendorRecordBySpecialty,
  vendorRecordInPair,
  vendorRecordInSpecialty,
  revisionScore,
  scoreRecord,
  type RecordRow,
} from './record.js';
import {
  DEFAULT_ERROR_WEIGHTS,
  emptyErrorCounts,
  type ErrorCounts,
} from '@cat-tool/core/model';

const row = (over: Partial<RecordRow> = {}): RecordRow => ({
  status: 'offered',
  deadline: null,
  deliveredAt: null,
  pair: null,
  blockingQa: null,
  words: null,
  specialty: null,
  declineReason: null,
  reworkRounds: 0,
  revisionErrors: null,
  ...over,
});

describe('vendorRecord', () => {
  it('is all zeros for a vendor with no jobs, so no rate can be read from it', () => {
    expect(vendorRecord([])).toEqual({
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
    });
  });

  it('counts an offer as answered only once accepted or declined', () => {
    const r = vendorRecord([
      row({ status: 'offered' }),
      row({ status: 'claimed' }),
      row({ status: 'accepted' }),
      row({ status: 'declined' }),
    ]);
    expect(r.answered).toBe(2);
    expect(r.accepted).toBe(1);
  });

  it('counts every status past the acceptance as an acceptance', () => {
    const r = vendorRecord(
      (['accepted', 'in_progress', 'delivered', 'reviewed'] as const).map((status) =>
        row({ status }),
      ),
    );
    expect(r.accepted).toBe(4);
    expect(r.answered).toBe(4);
  });

  it('takes a job delivered at the deadline as on time, one a moment after as late', () => {
    const deadline = '2026-03-10T12:00:00.000Z';
    const r = vendorRecord([
      row({ status: 'delivered', deadline, deliveredAt: '2026-03-10T12:00:00.000Z' }),
      row({ status: 'reviewed', deadline, deliveredAt: '2026-03-09T08:00:00.000Z' }),
      row({ status: 'delivered', deadline, deliveredAt: '2026-03-10T12:00:00.001Z' }),
    ]);
    expect(r.timed).toBe(3);
    expect(r.onTime).toBe(2);
  });

  it('compares instants, not text: an offset deadline is read as the time it names', () => {
    const r = vendorRecord([
      row({
        status: 'delivered',
        deadline: '2026-03-10T12:00:00+02:00',
        deliveredAt: '2026-03-10T09:30:00.000Z',
      }),
    ]);
    expect(r.onTime).toBe(1);
    const late = vendorRecord([
      row({
        status: 'delivered',
        deadline: '2026-03-10T12:00:00+02:00',
        deliveredAt: '2026-03-10T10:30:00.000Z',
      }),
    ]);
    expect(late.onTime).toBe(0);
    expect(late.timed).toBe(1);
  });

  it('leaves a job with no deadline out of the on-time sample but still counts it delivered', () => {
    const r = vendorRecord([
      row({
        status: 'delivered',
        deadline: null,
        deliveredAt: '2026-03-10T09:00:00.000Z',
      }),
    ]);
    expect(r.delivered).toBe(1);
    expect(r.timed).toBe(0);
    expect(r.onTime).toBe(0);
  });

  it('does not count an in-progress job against the deadline', () => {
    const r = vendorRecord([
      row({ status: 'in_progress', deadline: '2020-01-01T00:00:00Z' }),
    ]);
    expect(r.timed).toBe(0);
    expect(r.delivered).toBe(0);
  });
});

describe('the QA sample (issue #197)', () => {
  const delivered = (over: Partial<RecordRow>) => row({ status: 'delivered', ...over });

  it('sums the blocking findings counted at delivery over the words of those jobs', () => {
    const r = vendorRecord([
      delivered({ blockingQa: 2, words: 1000 }),
      row({ status: 'reviewed', blockingQa: 1, words: 3000 }),
    ]);
    expect([r.qaJobs, r.qaBlocking, r.qaWords]).toEqual([2, 3, 4000]);
    expect(blockingPerThousandWords(r)).toBe(0.75);
  });

  it('leaves out a job with no count or no words, rather than reading it as clean', () => {
    const r = vendorRecord([
      delivered({ blockingQa: null, words: 1000 }),
      delivered({ blockingQa: 4, words: null }),
      delivered({ blockingQa: 4, words: 0 }),
      delivered({ blockingQa: 0, words: 500 }),
    ]);
    expect([r.qaJobs, r.qaBlocking, r.qaWords]).toEqual([1, 0, 500]);
    expect(r.delivered).toBe(4);
    expect(blockingPerThousandWords(r)).toBe(0);
  });

  it('counts nothing for a job not yet delivered, whatever it carries', () => {
    const r = vendorRecord([row({ status: 'in_progress', blockingQa: 5, words: 100 })]);
    expect(r.qaJobs).toBe(0);
  });

  it('has no rate for an empty sample', () => {
    expect(blockingPerThousandWords(vendorRecord([]))).toBeNull();
  });
});

describe('vendorRecordByPair (issue #197)', () => {
  const enFr = { src: 'en', tgt: 'fr' };
  const deEn = { src: 'de', tgt: 'en' };

  it('gives each pair its own record, ordered by source then target', () => {
    const { pairs, unpaired } = vendorRecordByPair([
      row({ status: 'accepted', pair: enFr }),
      row({ status: 'declined', pair: enFr }),
      row({ status: 'delivered', pair: deEn, blockingQa: 1, words: 2000 }),
    ]);
    expect(pairs.map((p) => p.pair)).toEqual([deEn, enFr]);
    expect(pairs[1]!.record.answered).toBe(2);
    expect(pairs[1]!.record.accepted).toBe(1);
    expect(pairs[0]!.record.qaBlocking).toBe(1);
    expect(unpaired).toBe(0);
  });

  it('puts a job with no pair in no line and says how many answered offers that leaves out', () => {
    const { pairs, unpaired } = vendorRecordByPair([
      row({ status: 'accepted' }),
      row({ status: 'declined' }),
      row({ status: 'offered' }),
      row({ status: 'accepted', pair: enFr }),
    ]);
    expect(pairs).toHaveLength(1);
    expect(unpaired).toBe(2);
  });

  it('adds up, line by line plus the unpaired, to the whole record', () => {
    const rows = [
      row({ status: 'accepted', pair: enFr }),
      row({ status: 'declined', pair: deEn }),
      row({ status: 'reviewed' }),
    ];
    const { pairs, unpaired } = vendorRecordByPair(rows);
    const lines = pairs.reduce((n, p) => n + p.record.answered, 0);
    expect(lines + unpaired).toBe(vendorRecord(rows).answered);
  });
});

describe('vendorRecordInPair (issue #197)', () => {
  it('reads the jobs of one pair, matching a regional tag to its primary subtag', () => {
    const r = vendorRecordInPair(
      [
        row({ status: 'accepted', pair: { src: 'en', tgt: 'fr' } }),
        row({ status: 'declined', pair: { src: 'en', tgt: 'de' } }),
        row({ status: 'declined' }),
      ],
      { src: 'en-GB', tgt: 'fr-CA' },
    );
    expect([r.answered, r.accepted]).toEqual([1, 1]);
  });
});

describe('decline reasons (issue #423)', () => {
  it('counts the declines that gave a reason, by reason, and no other row', () => {
    const r = vendorRecord([
      row({ status: 'declined', declineReason: 'no_capacity' }),
      row({ status: 'declined', declineReason: 'no_capacity' }),
      row({ status: 'declined', declineReason: 'rate' }),
      row({ status: 'declined' }),
      // A reason on a row that is not a decline is not a decline's reason.
      row({ status: 'accepted', declineReason: 'subject' }),
    ]);
    expect(r.answered - r.accepted).toBe(4);
    expect(r.declineReasons).toEqual({
      no_capacity: 2,
      rate: 1,
      subject: 0,
      language_pair: 0,
      other: 0,
    });
  });

  it('never counts an unanswered offer as a decline, reason or not', () => {
    const r = vendorRecord([row({ status: 'offered' })]);
    expect(Object.values(r.declineReasons).every((n) => n === 0)).toBe(true);
    expect(r.answered).toBe(0);
  });
});

describe('vendorRecordBySpecialty (issue #423)', () => {
  it('gives each specialty its own record, ordered by name', () => {
    const by = vendorRecordBySpecialty([
      row({ status: 'accepted', specialty: 'medical' }),
      row({ status: 'declined', specialty: 'legal', declineReason: 'subject' }),
      row({ status: 'accepted', specialty: 'legal' }),
    ]);
    expect(by.specialties.map((s) => s.specialty)).toEqual(['legal', 'medical']);
    expect(by.specialties[0]!.record.answered).toBe(2);
    expect(by.specialties[0]!.record.declineReasons.subject).toBe(1);
    expect(by.specialties[1]!.record.accepted).toBe(1);
    expect(by.unspecified).toBe(0);
  });

  it('puts a job with no specialty in no line and counts the answered offers it leaves out', () => {
    const by = vendorRecordBySpecialty([
      row({ status: 'accepted' }),
      row({ status: 'declined' }),
      row({ status: 'offered' }),
      row({ status: 'accepted', specialty: 'legal' }),
    ]);
    expect(by.specialties).toHaveLength(1);
    expect(by.unspecified).toBe(2);
  });

  it('adds up, line by line plus the unspecified, to the whole record', () => {
    const rows = [
      row({ status: 'accepted', specialty: 'legal' }),
      row({ status: 'declined', specialty: 'medical' }),
      row({ status: 'declined' }),
      row({ status: 'reviewed', specialty: 'legal' }),
    ];
    const by = vendorRecordBySpecialty(rows);
    const lines = by.specialties.reduce((n, s) => n + s.record.answered, 0);
    expect(lines + by.unspecified).toBe(vendorRecord(rows).answered);
  });

  it('has nothing to show for a vendor with no jobs', () => {
    expect(vendorRecordBySpecialty([])).toEqual({ specialties: [], unspecified: 0 });
  });
});

describe('vendorRecordInSpecialty (issue #423)', () => {
  it('reads the jobs of one specialty, as the owner typed it', () => {
    const rows = [
      row({ status: 'accepted', specialty: 'legal contracts' }),
      row({ status: 'declined', specialty: 'medical' }),
      row({ status: 'accepted' }),
    ];
    const r = vendorRecordInSpecialty(rows, '  Legal   Contracts ');
    expect(r.answered).toBe(1);
    expect(r.accepted).toBe(1);
    expect(vendorRecordInSpecialty(rows, 'finance').answered).toBe(0);
  });
});

describe('rework rounds (issue #427)', () => {
  it('counts the delivered jobs sent back and their rounds, out of the deliveries', () => {
    const r = vendorRecord([
      row({ status: 'reviewed', deliveredAt: '2026-03-01T00:00:00Z', reworkRounds: 2 }),
      row({ status: 'delivered', deliveredAt: '2026-03-01T00:00:00Z', reworkRounds: 1 }),
      row({ status: 'reviewed', deliveredAt: '2026-03-01T00:00:00Z' }),
      row({ status: 'in_progress' }),
    ]);
    expect(r).toMatchObject({ delivered: 3, reworked: 2, reworkRounds: 3 });
  });

  it('still counts a job in a round as delivered, read from its first delivery', () => {
    const r = vendorRecord([
      row({
        status: 'in_progress',
        deadline: '2026-03-10T00:00:00Z',
        deliveredAt: '2026-03-09T00:00:00Z',
        blockingQa: 1,
        words: 1000,
        reworkRounds: 1,
      }),
    ]);
    expect(r).toMatchObject({
      accepted: 1,
      delivered: 1,
      timed: 1,
      onTime: 1,
      qaJobs: 1,
      qaBlocking: 1,
      reworked: 1,
      reworkRounds: 1,
    });
  });
});

const errors = (cells: Record<string, Record<string, number>>): ErrorCounts => {
  const base = emptyErrorCounts() as Record<string, Record<string, number>>;
  for (const [c, row] of Object.entries(cells)) Object.assign(base[c]!, row);
  return base as ErrorCounts;
};

describe('revision errors in the record (issue #449)', () => {
  const signedOff = (over: Partial<RecordRow>) =>
    row({ status: 'reviewed', deliveredAt: '2026-03-01T00:00:00Z', ...over });

  it('sums the errors and the words of the signed-off jobs that were counted', () => {
    const r = vendorRecord([
      signedOff({ words: 1000, revisionErrors: errors({ accuracy: { major: 1 } }) }),
      signedOff({
        words: 3000,
        revisionErrors: errors({ style: { minor: 2 }, markup: { critical: 1 } }),
      }),
      // A job signed off with no error is in the sample, clean.
      signedOff({ words: 1000, revisionErrors: emptyErrorCounts() }),
      // Not counted (before v16, or not signed off): outside the sample, never clean.
      signedOff({ words: 5000, revisionErrors: null }),
      row({ status: 'delivered', deliveredAt: '2026-03-01T00:00:00Z', words: 800 }),
      // No words to score over.
      signedOff({ words: 0, revisionErrors: errors({ accuracy: { critical: 4 } }) }),
    ]);
    expect(r.revisionJobs).toBe(3);
    expect(r.revisionWords).toBe(5000);
    expect(r.revisionErrors.accuracy).toEqual({ minor: 0, major: 1, critical: 0 });
    expect(r.revisionErrors.style.minor).toBe(2);
    expect(r.revisionErrors.markup.critical).toBe(1);
  });

  it('scores the points per thousand words revised under the weights given', () => {
    const r = vendorRecord([
      signedOff({
        words: 2000,
        revisionErrors: errors({ accuracy: { major: 1 }, style: { minor: 2 } }),
      }),
    ]);
    expect(revisionScore(r, DEFAULT_ERROR_WEIGHTS)).toEqual({ points: 7, score: 3.5 });
    expect(revisionScore(r, { minor: 0, major: 10, critical: 20 })).toEqual({
      points: 10,
      score: 5,
    });
    expect(revisionScore(vendorRecord([]), DEFAULT_ERROR_WEIGHTS)).toEqual({
      points: 0,
      score: null,
    });
  });

  it("sends the score and the pass mark's answer beside the counts", () => {
    const r = vendorRecord([
      signedOff({ words: 1000, revisionErrors: errors({ accuracy: { major: 2 } }) }),
    ]);
    expect(
      scoreRecord(r, { weights: DEFAULT_ERROR_WEIGHTS, passMark: 10 }),
    ).toMatchObject({
      revisionJobs: 1,
      revisionPoints: 10,
      revisionScore: 10,
      meetsPassMark: true,
    });
    expect(
      scoreRecord(r, { weights: DEFAULT_ERROR_WEIGHTS, passMark: 9 }).meetsPassMark,
    ).toBe(false);
    expect(
      scoreRecord(r, { weights: DEFAULT_ERROR_WEIGHTS, passMark: null }).meetsPassMark,
    ).toBeNull();
    expect(
      scoreRecord(vendorRecord([]), { weights: DEFAULT_ERROR_WEIGHTS, passMark: 9 }),
    ).toMatchObject({ revisionScore: null, meetsPassMark: null });
  });

  it('splits by pair like every other count', () => {
    const byPair = vendorRecordByPair([
      signedOff({
        pair: { src: 'en', tgt: 'de' },
        words: 1000,
        revisionErrors: errors({ language: { minor: 1 } }),
      }),
      signedOff({
        pair: { src: 'en', tgt: 'fr' },
        words: 1000,
        revisionErrors: emptyErrorCounts(),
      }),
    ]);
    expect(byPair.pairs.map((p) => p.record.revisionErrors.language.minor)).toEqual([
      1, 0,
    ]);
  });
});
