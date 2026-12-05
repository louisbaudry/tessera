import { describe, expect, it } from 'vitest';

import {
  blockingPerThousandWords,
  vendorRecord,
  vendorRecordByPair,
  vendorRecordInPair,
  type RecordRow,
} from './record.js';

const row = (over: Partial<RecordRow> = {}): RecordRow => ({
  status: 'offered',
  deadline: null,
  deliveredAt: null,
  pair: null,
  blockingQa: null,
  words: null,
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
