/**
 * Revision errors on the roster (issue #449, vendor-spec.md's #449 note): each job's errors,
 * counted when the PM signs it off and frozen, and the tenant's error scoring (the weights
 * by severity and an optional pass mark) the vendors' score is read under.
 *
 * The counts are frozen because the project's errors can be withdrawn, and the project
 * itself deleted, after the job is closed. The score is never stored: it is computed when
 * read (`revisionScore`, `vendor-core`), so a change of weights reads every vendor under the
 * same rule.
 */

import {
  DEFAULT_ERROR_WEIGHTS,
  ERROR_CATEGORIES,
  ERROR_SEVERITIES,
  emptyErrorCounts,
  errorScoringProblem,
  type AuditActor,
  type ErrorCategory,
  type ErrorCounts,
  type ErrorSeverity,
  type ErrorWeights,
} from '@cat-tool/core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import { VendorError } from './error.js';

/** A tenant's error scoring. */
export interface ErrorScoring {
  readonly weights: ErrorWeights;
  /** Points per thousand words at most, or null for no pass mark. */
  readonly passMark: number | null;
}

/**
 * The tenant's error scoring: its row, or the default weights and no pass mark.
 *
 * @param roster The tenant's `.ctv`.
 * @returns The weights and the pass mark in force.
 */
export function getErrorScoring(roster: Database.Database): ErrorScoring {
  const row = roster
    .prepare(
      `SELECT minor_weight AS minor, major_weight AS major, critical_weight AS critical,
              pass_mark AS passMark FROM error_scoring_setting WHERE id = 1`,
    )
    .get() as
    | { minor: number; major: number; critical: number; passMark: number | null }
    | undefined;
  if (!row) return { weights: DEFAULT_ERROR_WEIGHTS, passMark: null };
  return {
    weights: { minor: row.minor, major: row.major, critical: row.critical },
    passMark: row.passMark,
  };
}

const detailOf = (s: ErrorScoring) => ({
  minor: s.weights.minor,
  major: s.weights.major,
  critical: s.weights.critical,
  pass_mark: s.passMark,
});

/**
 * Sets the tenant's error scoring, logged as `vendor.error_scoring_changed` with the before
 * and after. Scoring equal to the one in force writes nothing.
 *
 * @param roster The tenant's `.ctv`.
 * @param options The weights, the pass mark (null for none) and the actor.
 * @returns The scoring now in force.
 * @throws VendorError when `errorScoringProblem` refuses the values.
 */
export function setErrorScoring(
  roster: Database.Database,
  options: ErrorScoring & { readonly actor: AuditActor },
): ErrorScoring {
  const problem = errorScoringProblem(options.weights, options.passMark);
  if (problem !== null) throw new VendorError(problem);
  const next: ErrorScoring = {
    weights: {
      minor: options.weights.minor,
      major: options.weights.major,
      critical: options.weights.critical,
    },
    passMark: options.passMark,
  };
  return roster.transaction((): ErrorScoring => {
    const from = getErrorScoring(roster);
    if (JSON.stringify(detailOf(from)) === JSON.stringify(detailOf(next))) return from;
    roster
      .prepare(
        `INSERT INTO error_scoring_setting (id, minor_weight, major_weight, critical_weight, pass_mark)
         VALUES (1, @minor, @major, @critical, @passMark)
         ON CONFLICT (id) DO UPDATE SET minor_weight = excluded.minor_weight,
           major_weight = excluded.major_weight, critical_weight = excluded.critical_weight,
           pass_mark = excluded.pass_mark`,
      )
      .run({ ...next.weights, passMark: next.passMark });
    appendAuditEvent(roster, {
      actor: options.actor,
      action: 'vendor.error_scoring_changed',
      subjectType: 'error_scoring_setting',
      subjectId: '1',
      detail: { from: detailOf(from), to: detailOf(next) },
    });
    return next;
  })();
}

/**
 * Freezes a job's revision errors, inside the sign-off's own transaction (`reviewAssignment`).
 *
 * @param tx The roster, in the transaction of the move.
 * @param assignmentId The job.
 * @param counts What the project's errors came to.
 * @param at The sign-off's instant.
 */
export function freezeRevisionErrors(
  tx: Database.Database,
  assignmentId: number,
  counts: ErrorCounts,
  at: string,
): void {
  tx.prepare(
    'INSERT INTO assignment_revision_count (assignment_id, counted_at) VALUES (?, ?)',
  ).run(assignmentId, at);
  const insert = tx.prepare(
    `INSERT INTO assignment_revision_error (assignment_id, category, severity, count)
     VALUES (?, ?, ?, ?)`,
  );
  for (const c of ERROR_CATEGORIES) {
    for (const s of ERROR_SEVERITIES) {
      if (counts[c][s] > 0) insert.run(assignmentId, c, s, counts[c][s]);
    }
  }
}

/**
 * Every job's frozen revision errors, by assignment id. A job with none counted is absent.
 *
 * @param roster The tenant's `.ctv`.
 * @returns The counts by assignment.
 */
export function revisionErrorsByAssignment(
  roster: Database.Database,
): Map<number, ErrorCounts> {
  const byJob = new Map<number, Record<ErrorCategory, Record<ErrorSeverity, number>>>();
  for (const { assignmentId } of roster
    .prepare('SELECT assignment_id AS assignmentId FROM assignment_revision_count')
    .all() as Array<{ assignmentId: number }>) {
    byJob.set(
      assignmentId,
      emptyErrorCounts() as Record<ErrorCategory, Record<ErrorSeverity, number>>,
    );
  }
  for (const r of roster
    .prepare(
      `SELECT assignment_id AS assignmentId, category, severity, count
         FROM assignment_revision_error`,
    )
    .all() as Array<{
    assignmentId: number;
    category: ErrorCategory;
    severity: ErrorSeverity;
    count: number;
  }>) {
    byJob.get(r.assignmentId)![r.category][r.severity] = r.count;
  }
  return byJob as Map<number, ErrorCounts>;
}

/**
 * One job's frozen revision errors, or null when none were counted.
 *
 * @param roster The tenant's `.ctv`.
 * @param assignmentId The job.
 * @returns The counts, or null.
 */
export function getRevisionErrors(
  roster: Database.Database,
  assignmentId: number,
): ErrorCounts | null {
  const counted = roster
    .prepare('SELECT 1 FROM assignment_revision_count WHERE assignment_id = ?')
    .get(assignmentId);
  if (!counted) return null;
  const counts = emptyErrorCounts() as Record<
    ErrorCategory,
    Record<ErrorSeverity, number>
  >;
  for (const r of roster
    .prepare(
      'SELECT category, severity, count FROM assignment_revision_error WHERE assignment_id = ?',
    )
    .all(assignmentId) as Array<{
    category: ErrorCategory;
    severity: ErrorSeverity;
    count: number;
  }>) {
    counts[r.category][r.severity] = r.count;
  }
  return counts;
}
