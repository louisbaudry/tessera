/**
 * A vendor's record (`planning/vendor-spec.md`, its #123 implementation note):
 * how many of the offers they answered they accepted, how many of the jobs they
 * delivered came in by the deadline, and (issue #197) how many blocking QA findings
 * their deliveries carried for the words they were paid for, overall and per language
 * pair. Counts, each with its sample size, and deliberately never one score: a rate
 * without its denominator, or a number that ranks people, is what this must not
 * become. Pure: rows in, counts out. Which assignments a vendor holds, when their
 * `delivered` event happened and what was counted at delivery is `db`'s.
 */
import { primarySubtag } from '@cat-tool/core/model';

import type { AssignmentStatus } from './assignment.js';

/** One assignment held by a vendor, as the record reads it. */
export interface RecordRow {
  readonly status: AssignmentStatus;
  /** The deadline as stored (an ISO instant), or null when the job had none. */
  readonly deadline: string | null;
  /** The time of the first `delivered` event, or null while it has none. */
  readonly deliveredAt: string | null;
  /**
   * The language pair frozen at offer (primary subtags), or null for a job offered
   * before pairs were recorded (`.ctv` v11, issue #197).
   */
  readonly pair: RecordPair | null;
  /**
   * The project's blocking QA findings when the vendor delivered, or null when none
   * were counted: not delivered yet, delivered before v11, or the project's QA was
   * out of date or unreadable at delivery. Null is outside the sample, never 0.
   */
  readonly blockingQa: number | null;
  /** The words of the analysis frozen at offer, or null when the job had none. */
  readonly words: number | null;
}

/** A language pair as the record groups by it: primary subtags, as frozen at offer. */
export interface RecordPair {
  readonly src: string;
  readonly tgt: string;
}

/** The statuses that say the vendor said yes (an `accepted` job moves on from there). */
const ACCEPTED = new Set<AssignmentStatus>([
  'accepted',
  'in_progress',
  'delivered',
  'reviewed',
]);

/** A vendor's record. A count is a count of jobs; a sample of 0 has no rate. */
export interface VendorRecord {
  /** Offers the vendor accepted or declined; one still waiting for an answer is in neither. */
  readonly answered: number;
  readonly accepted: number;
  /** Delivered jobs that had a deadline: the sample the on-time count is out of. */
  readonly timed: number;
  /** Of `timed`, those whose first delivery was at or before the deadline. */
  readonly onTime: number;
  /** Every job delivered, with or without a deadline (`reviewed` ones included). */
  readonly delivered: number;
  /**
   * Delivered jobs with both a QA count from delivery and an analysis of more than
   * zero words: the sample the next two figures are over (issue #197).
   */
  readonly qaJobs: number;
  /** Of `qaJobs`, the blocking QA findings counted at their deliveries, summed. */
  readonly qaBlocking: number;
  /** Of `qaJobs`, the words of their frozen analyses, summed. */
  readonly qaWords: number;
}

/** A vendor's record in one language pair. */
export interface PairRecord {
  readonly pair: RecordPair;
  readonly record: VendorRecord;
}

/** A vendor's record split by the pair frozen on each job. */
export interface RecordByPair {
  /** One entry per pair the vendor holds a job in, by source then target (never by figure). */
  readonly pairs: readonly PairRecord[];
  /**
   * Jobs in the vendor's totals that are in no pair's line, because they were offered
   * before pairs were recorded; counted as offers answered, the same unit as `answered`.
   */
  readonly unpaired: number;
}

/** The instant of an ISO string, or null when it does not parse (a deadline is checked on write). */
const instant = (iso: string | null): number | null => {
  if (iso === null) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

/**
 * The record of one vendor from the assignments they hold. A pool job nobody claimed is
 * not theirs and never appears here; one they claimed and declined counts once, as a
 * decline, because its repost went to the others as a new assignment. A direct offer
 * they ignored stays `offered` and is in no count: silence is not recorded as a "no".
 */
export function vendorRecord(rows: readonly RecordRow[]): VendorRecord {
  let accepted = 0;
  let declined = 0;
  let delivered = 0;
  let timed = 0;
  let onTime = 0;
  let qaJobs = 0;
  let qaBlocking = 0;
  let qaWords = 0;
  for (const row of rows) {
    if (ACCEPTED.has(row.status)) accepted += 1;
    else if (row.status === 'declined') declined += 1;
    if (row.status !== 'delivered' && row.status !== 'reviewed') continue;
    delivered += 1;
    if (row.blockingQa !== null && row.words !== null && row.words > 0) {
      qaJobs += 1;
      qaBlocking += row.blockingQa;
      qaWords += row.words;
    }
    const due = instant(row.deadline);
    const at = instant(row.deliveredAt);
    if (due === null || at === null) continue;
    timed += 1;
    if (at <= due) onTime += 1;
  }
  return {
    answered: accepted + declined,
    accepted,
    timed,
    onTime,
    delivered,
    qaJobs,
    qaBlocking,
    qaWords,
  };
}

/**
 * The same record, split by the pair each job was offered in (issue #197). The pairs
 * are ordered by source then target, so nothing here ranks one pair, or one vendor,
 * above another. A job with no recorded pair is in no line; `unpaired` says how many
 * answered offers that leaves out, so the lines never silently add up to less.
 */
export function vendorRecordByPair(rows: readonly RecordRow[]): RecordByPair {
  const byKey = new Map<string, { pair: RecordPair; rows: RecordRow[] }>();
  let unpaired = 0;
  for (const row of rows) {
    if (row.pair === null) {
      if (ACCEPTED.has(row.status) || row.status === 'declined') unpaired += 1;
      continue;
    }
    const key = `${row.pair.src}\u0000${row.pair.tgt}`;
    const held = byKey.get(key);
    if (held) held.rows.push(row);
    else byKey.set(key, { pair: { src: row.pair.src, tgt: row.pair.tgt }, rows: [row] });
  }
  const pairs = [...byKey.values()]
    .sort(
      (a, b) =>
        a.pair.src.localeCompare(b.pair.src, 'en') ||
        a.pair.tgt.localeCompare(b.pair.tgt, 'en'),
    )
    .map(({ pair, rows: held }) => ({ pair, record: vendorRecord(held) }));
  return { pairs, unpaired };
}

/**
 * The record of the jobs offered in one pair (issue #197): what the eligibility read
 * shows beside each candidate for a project. `pair` is compared as primary subtags,
 * the form a job's pair was frozen in, so a project in `en-GB` reads the `en` jobs.
 */
export function vendorRecordInPair(
  rows: readonly RecordRow[],
  pair: RecordPair,
): VendorRecord {
  const src = primarySubtag(pair.src.trim());
  const tgt = primarySubtag(pair.tgt.trim());
  return vendorRecord(
    rows.filter((r) => r.pair !== null && r.pair.src === src && r.pair.tgt === tgt),
  );
}

/**
 * Blocking findings per thousand words over the QA sample, or null for an empty one.
 * The one definition of the rate: a screen shows it only beside `qaBlocking`,
 * `qaWords` and `qaJobs`, never alone (the #123 rule).
 */
export function blockingPerThousandWords(record: VendorRecord): number | null {
  if (record.qaJobs === 0 || record.qaWords === 0) return null;
  return (record.qaBlocking * 1000) / record.qaWords;
}
