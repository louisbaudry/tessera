/**
 * Each vendor's record on one roster (`planning/vendor-spec.md`, its #123 and #197
 * notes): a count over the assignments, their `delivered` events, the pair and the
 * analysis frozen at offer, the QA count fixed at delivery, and (issue #423) the
 * specialty named at offer and the reason given for a decline, and (issue #449) the
 * revision errors frozen at sign-off, read when asked and
 * never stored, so it cannot disagree with the history it summarises. The counting
 * rules are `vendor-core`'s `vendorRecord`, `vendorRecordByPair` and
 * `vendorRecordBySpecialty`; this only
 * gathers the rows.
 */
import {
  vendorRecord,
  vendorRecordByPair,
  vendorRecordBySpecialty,
  type DeclineReason,
  type RecordByPair,
  type RecordBySpecialty,
  type RecordRow,
  type VendorRecord,
} from '@cat-tool/vendor-core';
import type { Database } from 'better-sqlite3';

import { revisionErrorsByAssignment } from './revision-errors.js';

interface Row {
  assignmentId: number;
  vendorId: number;
  status: RecordRow['status'];
  deadline: string | null;
  deliveredAt: string | null;
  srcLang: string | null;
  tgtLang: string | null;
  blockingQa: number | null;
  words: number | null;
  specialty: string | null;
  declineReason: DeclineReason | null;
  reworkRounds: number;
}

/**
 * The record rows of every vendor who holds an assignment, by vendor id. One query
 * for the whole roster: the first `delivered` event of each job rides along through
 * `assignment_event_assignment`, the analysis's words through its primary key and the
 * QA count through `assignment_delivery_qa`'s, so a roster of hundreds of jobs is not
 * a query per job. A job with no analysis has null words (outside the QA sample).
 */
export function vendorRecordRows(db: Database): Map<number, RecordRow[]> {
  const rows = db
    .prepare(
      `SELECT a.id AS assignmentId, a.vendor_id AS vendorId, a.status AS status, a.deadline AS deadline,
              (SELECT MIN(e.at) FROM assignment_event e
                WHERE e.assignment_id = a.id AND e.to_status = 'delivered') AS deliveredAt,
              a.src_lang AS srcLang, a.tgt_lang AS tgtLang,
              a.specialty AS specialty, d.reason AS declineReason,
              (SELECT COUNT(*) FROM assignment_event e
                WHERE e.assignment_id = a.id AND e.from_status = 'delivered'
                  AND e.to_status = 'in_progress') AS reworkRounds,
              q.blocking AS blockingQa,
              CASE WHEN a.analysed_at IS NULL THEN NULL
                   ELSE (SELECT COALESCE(SUM(t.words), 0) FROM assignment_analysis t
                          WHERE t.assignment_id = a.id) END AS words
         FROM assignment a
         LEFT JOIN assignment_delivery_qa q ON q.assignment_id = a.id
         LEFT JOIN assignment_decline d ON d.assignment_id = a.id
        WHERE a.vendor_id IS NOT NULL`,
    )
    .all() as Row[];
  // The revision errors frozen at sign-off (issue #449): one more query, not one per job.
  const errors = revisionErrorsByAssignment(db);
  const byVendor = new Map<number, RecordRow[]>();
  for (const { assignmentId, vendorId, srcLang, tgtLang, ...rest } of rows) {
    const row: RecordRow = {
      ...rest,
      pair: srcLang !== null && tgtLang !== null ? { src: srcLang, tgt: tgtLang } : null,
      revisionErrors: errors.get(assignmentId) ?? null,
    };
    const held = byVendor.get(vendorId);
    if (held) held.push(row);
    else byVendor.set(vendorId, [row]);
  }
  return byVendor;
}

/**
 * The record of every vendor who holds an assignment, by vendor id. A vendor with no
 * assignment has no entry (their record is the empty one, `vendorRecord([])`).
 */
export function vendorRecords(db: Database): Map<number, VendorRecord> {
  return new Map([...vendorRecordRows(db)].map(([id, held]) => [id, vendorRecord(held)]));
}

/**
 * Every vendor's record split by the pair frozen on each job (issue #197), by vendor
 * id. A vendor with no assignment has no entry (theirs is `vendorRecordByPair([])`).
 */
export function vendorRecordsByPair(db: Database): Map<number, RecordByPair> {
  return new Map(
    [...vendorRecordRows(db)].map(([id, held]) => [id, vendorRecordByPair(held)]),
  );
}

/**
 * Every vendor's record split by the specialty named on each job (issue #423), by vendor
 * id. A vendor with no assignment has no entry (theirs is `vendorRecordBySpecialty([])`).
 */
export function vendorRecordsBySpecialty(db: Database): Map<number, RecordBySpecialty> {
  return new Map(
    [...vendorRecordRows(db)].map(([id, held]) => [id, vendorRecordBySpecialty(held)]),
  );
}
