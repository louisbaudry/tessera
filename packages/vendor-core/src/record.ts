/**
 * A vendor's record (`planning/vendor-spec.md`, its #123 implementation note):
 * how many of the offers they answered they accepted, how many of the jobs they
 * delivered came in by the deadline, and (issue #197) how many blocking QA findings
 * their deliveries carried for the words they were paid for, overall and per language
 * pair, and (issue #423) per specialty and with the reasons given for each decline.
 * Counts, each with its sample size. The one score is the revision error score (issue
 * #449, Louis's decision of 2026-12-23): the errors a reviser found, weighed by severity,
 * per thousand words, always shown beside the counts and the sample it is over and never
 * used to sort, filter or exclude anyone. A rate without its denominator, or a number that
 * ranks people, is what this must not become. Pure: rows in, counts out. Which assignments a vendor holds, when their
 * `delivered` event happened and what was counted at delivery is `db`'s.
 */
import {
  addErrorCounts,
  emptyErrorCounts,
  errorPoints,
  errorScore,
  meetsPassMark,
  primarySubtag,
  type ErrorCounts,
  type ErrorWeights,
} from '@cat-tool/core/model';

import { normalizeSpecialty } from './profile.js';
import {
  DECLINE_REASONS,
  type AssignmentStatus,
  type DeclineReason,
} from './assignment.js';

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
  /**
   * The specialty named at offer (stored normalised), or null when the owner named none
   * or the job was offered before `.ctv` v13 (issue #423).
   */
  readonly specialty: string | null;
  /** The reason the vendor gave for declining, or null for none given (or not declined). */
  readonly declineReason: DeclineReason | null;
  /** How many times the PM sent the delivered job back (issue #427): its rework rounds. */
  readonly reworkRounds: number;
  /**
   * The revision errors counted when the PM signed the job off (issue #449), or null when
   * none were counted: not signed off yet, signed off before `.ctv` v16, or its project
   * unreadable. Null is outside the sample, never a clean job.
   */
  readonly revisionErrors: ErrorCounts | null;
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
  /** Every job delivered, with or without a deadline (`reviewed` ones and those in a rework round included). */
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
  /**
   * The declines (`answered - accepted`) that gave a reason, by reason (issue #423). A
   * decline with no reason is in none of them, so the screen names the rest as such.
   */
  readonly declineReasons: Readonly<Record<DeclineReason, number>>;
  /** Of `delivered`, the jobs the PM sent back at least once (issue #427). */
  readonly reworked: number;
  /** The rework rounds of those jobs, summed: one job sent back twice is two. */
  readonly reworkRounds: number;
  /**
   * Signed-off jobs with revision errors counted and an analysis of more than zero words:
   * the sample the next two figures, and the error score, are over (issue #449).
   */
  readonly revisionJobs: number;
  /** Of `revisionJobs`, the words of their frozen analyses, summed. */
  readonly revisionWords: number;
  /** Of `revisionJobs`, their errors by category and severity, summed. */
  readonly revisionErrors: ErrorCounts;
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

/** A vendor's record for one specialty named at offer (issue #423). */
export interface SpecialtyRecord {
  readonly specialty: string;
  readonly record: VendorRecord;
}

/** A vendor's record split by the specialty named on each job. */
export interface RecordBySpecialty {
  /** One entry per specialty the vendor holds a job in, by name (never by figure). */
  readonly specialties: readonly SpecialtyRecord[];
  /**
   * Answered offers in the totals that named no specialty (offered without one, or before
   * `.ctv` v13), and so are in no line: the same unit as `answered`.
   */
  readonly unspecified: number;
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
  let reworked = 0;
  let reworkRounds = 0;
  let revisionJobs = 0;
  let revisionWords = 0;
  let revisionErrors = emptyErrorCounts();
  const declineReasons = Object.fromEntries(DECLINE_REASONS.map((r) => [r, 0])) as Record<
    DeclineReason,
    number
  >;
  for (const row of rows) {
    if (ACCEPTED.has(row.status)) accepted += 1;
    else if (row.status === 'declined') {
      declined += 1;
      if (row.declineReason !== null) declineReasons[row.declineReason] += 1;
    }
    // Delivered once is delivered: a job in a rework round is back in progress but its
    // first delivery stands, and that is what every count below reads (issue #427).
    if (
      row.status !== 'delivered' &&
      row.status !== 'reviewed' &&
      row.deliveredAt === null
    ) {
      continue;
    }
    delivered += 1;
    if (row.reworkRounds > 0) {
      reworked += 1;
      reworkRounds += row.reworkRounds;
    }
    if (row.blockingQa !== null && row.words !== null && row.words > 0) {
      qaJobs += 1;
      qaBlocking += row.blockingQa;
      qaWords += row.words;
    }
    if (row.revisionErrors !== null && row.words !== null && row.words > 0) {
      revisionJobs += 1;
      revisionWords += row.words;
      revisionErrors = addErrorCounts(revisionErrors, row.revisionErrors);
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
    declineReasons,
    reworked,
    reworkRounds,
    revisionJobs,
    revisionWords,
    revisionErrors,
  };
}

/** Whether a row is an answered offer, the unit the "in no line" counts are in. */
const answered = (row: RecordRow): boolean =>
  ACCEPTED.has(row.status) || row.status === 'declined';

/**
 * The rows grouped by a key, each group's record, ordered by `compare` (by name, never by
 * figure): the one shape of "by pair" and "by specialty". `idOf` is only the map key. A
 * row with no key is in no group, and counted in `none` when it is an answered offer.
 */
function groupRecords<K>(
  rows: readonly RecordRow[],
  keyOf: (row: RecordRow) => K | null,
  idOf: (key: K) => string,
  compare: (a: K, b: K) => number,
): { groups: Array<{ key: K; record: VendorRecord }>; none: number } {
  const byLabel = new Map<string, { key: K; rows: RecordRow[] }>();
  let none = 0;
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null) {
      if (answered(row)) none += 1;
      continue;
    }
    const at = idOf(key);
    const held = byLabel.get(at);
    if (held) held.rows.push(row);
    else byLabel.set(at, { key, rows: [row] });
  }
  const groups = [...byLabel.values()]
    .sort((a, b) => compare(a.key, b.key))
    .map(({ key, rows: held }) => ({ key, record: vendorRecord(held) }));
  return { groups, none };
}

/**
 * The same record, split by the pair each job was offered in (issue #197). The pairs
 * are ordered by source then target, so nothing here ranks one pair, or one vendor,
 * above another. A job with no recorded pair is in no line; `unpaired` says how many
 * answered offers that leaves out, so the lines never silently add up to less.
 */
export function vendorRecordByPair(rows: readonly RecordRow[]): RecordByPair {
  const { groups, none } = groupRecords(
    rows,
    (row) => row.pair,
    (pair) => `${pair.src}\u0000${pair.tgt}`,
    (a, b) => a.src.localeCompare(b.src, 'en') || a.tgt.localeCompare(b.tgt, 'en'),
  );
  return {
    pairs: groups.map(({ key, record }) => ({
      pair: { src: key.src, tgt: key.tgt },
      record,
    })),
    unpaired: none,
  };
}

/**
 * The same record, split by the specialty named on each job at offer (issue #423),
 * ordered by name, so nothing here ranks one specialty, or one vendor, above another.
 * `unspecified` says how many answered offers named none, so the lines never silently
 * add up to less than the totals.
 */
export function vendorRecordBySpecialty(rows: readonly RecordRow[]): RecordBySpecialty {
  const { groups, none } = groupRecords(
    rows,
    (row) => row.specialty,
    (specialty) => specialty,
    (a, b) => a.localeCompare(b, 'en'),
  );
  return {
    specialties: groups.map(({ key, record }) => ({ specialty: key, record })),
    unspecified: none,
  };
}

/**
 * The record of the jobs offered in one specialty (issue #423): what the eligibility read
 * shows beside each candidate when the owner names a specialty. Compared in the stored
 * form (`normalizeSpecialty`), so "Legal " reads the `legal` jobs.
 */
export function vendorRecordInSpecialty(
  rows: readonly RecordRow[],
  specialty: string,
): VendorRecord {
  const wanted = normalizeSpecialty(specialty);
  return vendorRecord(rows.filter((r) => r.specialty !== null && r.specialty === wanted));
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

/** A record's revision error score under a tenant's weights (issue #449). */
export interface RevisionScore {
  /** The penalty points of the record's revision errors. */
  readonly points: number;
  /** Points per thousand words over the revision sample, or null for an empty one. */
  readonly score: number | null;
}

/**
 * The revision error score of a record: its errors weighed by severity (`errorPoints`),
 * per thousand of the words revised (`errorScore`). Computed when read, under the weights in
 * force, never stored: every vendor is read under one rule. A screen shows it beside the
 * counts, the points and `revisionJobs` and `revisionWords`, never alone, and nothing sorts,
 * filters or excludes a vendor by it.
 *
 * @param record The vendor's record (overall, in a pair or a specialty).
 * @param weights The tenant's weights.
 * @returns The points, and the score or null.
 */
export function revisionScore(
  record: VendorRecord,
  weights: ErrorWeights,
): RevisionScore {
  const points = errorPoints(record.revisionErrors, weights);
  return {
    points,
    score: record.revisionJobs === 0 ? null : errorScore(points, record.revisionWords),
  };
}

/** A record with its revision score beside it, as a screen is sent it (issue #449). */
export interface ScoredRecord extends VendorRecord {
  /** The penalty points of `revisionErrors` under the tenant's weights. */
  readonly revisionPoints: number;
  /** Points per thousand of `revisionWords`, or null for an empty sample. */
  readonly revisionScore: number | null;
  /** Whether the score is within the tenant's pass mark; null without a score or a mark. */
  readonly meetsPassMark: boolean | null;
}

/**
 * A record with its revision score and the pass mark's answer beside it, so a screen
 * shows them and computes nothing.
 *
 * @param record The record.
 * @param scoring The tenant's weights and pass mark (null for none).
 * @returns The record and its score.
 */
export function scoreRecord(
  record: VendorRecord,
  scoring: { readonly weights: ErrorWeights; readonly passMark: number | null },
): ScoredRecord {
  const { points, score } = revisionScore(record, scoring.weights);
  return {
    ...record,
    revisionPoints: points,
    revisionScore: score,
    meetsPassMark: meetsPassMark(score, scoring.passMark),
  };
}
