/**
 * A rework round (issue #427, vendor-spec.md's #427 note): the PM sends a delivered
 * job back to the same vendor with a note saying what to fix. It is one more edge of
 * the machine (`delivered → in_progress`, the PM's), so it moves through
 * `moveAssignment` like any other, and the round is that event: nothing else is
 * stored. The pay locked at the first delivery stays as it is (`deliverAssignment`
 * locks nothing on a later delivery), and so does the vendor's project grant
 * (reconcile keeps `in_progress` as active).
 */

import type { AuditActor } from '@cat-tool/core';
import type Database from 'better-sqlite3';

import { moveAssignment, type Assignment } from './assignments.js';
import { VendorError } from './error.js';

export interface ReworkOptions {
  readonly assignmentId: number;
  /** What the vendor is to fix: required, at most 2,000 characters. */
  readonly note: string;
  /** The PM: required (audit-spec.md decision 3). */
  readonly actor: AuditActor;
  readonly now?: Date;
}

/**
 * `delivered → in_progress`, as the PM, with a note. Throws `VendorError` for an
 * empty note (a round with nothing to fix tells the vendor nothing) or one over the
 * limit, and the machine's errors for a job that is not `delivered`.
 */
export function reworkAssignment(
  db: Database.Database,
  options: ReworkOptions,
): Assignment {
  if (options.note.trim() === '') {
    throw new VendorError('a rework round says what to fix');
  }
  return moveAssignment(db, {
    assignmentId: options.assignmentId,
    to: 'in_progress',
    by: 'pm',
    actor: options.actor,
    note: options.note,
    now: options.now,
  });
}

/** How many times a job was sent back, and the latest round's note. */
export interface ReworkSummary {
  readonly rounds: number;
  /** The newest round's note, or null when there has been no round. */
  readonly note: string | null;
}

/**
 * The rework rounds of some assignments, by id: read from the log each time, never
 * stored. An id with no round has no entry (its summary is `{ rounds: 0, note: null }`).
 */
export function reworkSummaries(
  db: Database.Database,
  assignmentIds: readonly number[],
): Map<number, ReworkSummary> {
  const out = new Map<number, ReworkSummary>();
  if (assignmentIds.length === 0) return out;
  const rows = db
    .prepare(
      `SELECT e.assignment_id AS id, COUNT(*) AS rounds,
              (SELECT l.note FROM assignment_event l
                WHERE l.assignment_id = e.assignment_id AND l.from_status = 'delivered'
                  AND l.to_status = 'in_progress'
                ORDER BY l.id DESC LIMIT 1) AS note
         FROM assignment_event e
        WHERE e.from_status = 'delivered' AND e.to_status = 'in_progress'
          AND e.assignment_id IN (SELECT value FROM json_each(?))
        GROUP BY e.assignment_id`,
    )
    .all(JSON.stringify(assignmentIds)) as Array<{
    id: number;
    rounds: number;
    note: string | null;
  }>;
  for (const r of rows) out.set(r.id, { rounds: r.rounds, note: r.note });
  return out;
}
