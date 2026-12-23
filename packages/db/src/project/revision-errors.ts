/**
 * Revision errors (`planning/v1-spec.md` §7.14, issue #449): what a reviser found wrong in
 * a segment, as a category and a severity (`core/model/revision-error.ts`), with an
 * optional note.
 *
 * A row is evidence beside the segment, never a change of it: it holds the version the
 * reviser read and stays when the segment is edited, because the error was in the
 * translation they were given, whoever fixed it after. Recording and withdrawing each write
 * an audit event in the same transaction; the note stays out of the log, since it may
 * quote the client's text. What a job's errors come to is counted at the PM's sign-off
 * (`reviewAssignment`) and frozen in the roster, so a later withdrawal changes nothing paid
 * or scored.
 */

import {
  emptyErrorCounts,
  isErrorCategory,
  isErrorSeverity,
  type AuditActor,
  type ErrorCategory,
  type ErrorCounts,
  type ErrorSeverity,
} from '@cat-tool/core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import { getSegment, SegmentRepoError } from './segments.js';

/** The longest note a recorded error may carry. */
export const MAX_ERROR_NOTE = 500;

/** A request that cannot be stored as asked: a route's 400 (or 409 for a locked segment). */
export class RevisionErrorInput extends Error {
  constructor(
    message: string,
    /** True when the segment is locked, which is a conflict rather than a bad request. */
    readonly locked = false,
  ) {
    super(message);
    this.name = 'RevisionErrorInput';
  }
}

/** One recorded error. */
export interface RevisionErrorRow {
  readonly id: number;
  readonly segmentId: number;
  readonly category: ErrorCategory;
  readonly severity: ErrorSeverity;
  readonly note: string | null;
  /** The segment's `updatedAt` when the error was recorded. */
  readonly version: string;
  readonly recordedAt: string;
}

export interface RecordErrorOptions {
  readonly category: unknown;
  readonly severity: unknown;
  readonly note?: unknown;
  /** Who recorded it: required (`audit-spec.md` decision 3). */
  readonly actor: AuditActor;
  readonly now?: Date;
}

const COLUMNS = `id, segment_id AS segmentId, category, severity, note, version,
                 recorded_at AS recordedAt`;

const cleanNote = (note: unknown): string | null => {
  if (note === undefined || note === null) return null;
  if (typeof note !== 'string') throw new RevisionErrorInput('a note is text');
  const trimmed = note.trim();
  if (trimmed === '') return null;
  if (trimmed.length > MAX_ERROR_NOTE) {
    throw new RevisionErrorInput(`a note is at most ${MAX_ERROR_NOTE} characters`);
  }
  return trimmed;
};

/**
 * Records an error a reviser found in a segment, with a `segment.error_recorded` event in
 * the same transaction (category, severity and version; never the note).
 *
 * @param db The project's database.
 * @param segmentId The segment the error is in.
 * @param options What was found, an optional note, and the actor.
 * @returns The stored row.
 * @throws SegmentRepoError when there is no such segment.
 * @throws RevisionErrorInput for an unknown category or severity, a bad note, or a locked
 *   segment (`locked` set).
 */
export function recordRevisionError(
  db: Database.Database,
  segmentId: number,
  options: RecordErrorOptions,
): RevisionErrorRow {
  const { category, severity } = options;
  if (!isErrorCategory(category)) throw new RevisionErrorInput('unknown error category');
  if (!isErrorSeverity(severity)) throw new RevisionErrorInput('unknown error severity');
  const note = cleanNote(options.note);
  const at = (options.now ?? new Date()).toISOString();
  return db.transaction((): RevisionErrorRow => {
    const segment = getSegment(db, segmentId);
    if (!segment) throw new SegmentRepoError(`no segment with id ${segmentId}`);
    if (segment.locked || segment.status === 'locked') {
      throw new RevisionErrorInput(`segment ${segmentId} is locked`, true);
    }
    const id = Number(
      db
        .prepare(
          `INSERT INTO revision_error (segment_id, category, severity, note, version, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(segmentId, category, severity, note, segment.updatedAt, at).lastInsertRowid,
    );
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'segment.error_recorded',
      subjectType: 'segment',
      subjectId: String(segmentId),
      detail: { error: id, category, severity, version: segment.updatedAt },
    });
    return {
      id,
      segmentId,
      category,
      severity,
      note,
      version: segment.updatedAt,
      recordedAt: at,
    };
  })();
}

/**
 * Takes a recorded error back, with a `segment.error_withdrawn` event in the same
 * transaction. A job already signed off keeps the counts it was signed off with.
 *
 * @param db The project's database.
 * @param errorId The error's row.
 * @param options The actor.
 * @returns The row as it was, or null when there is no such error (a 404).
 */
export function withdrawRevisionError(
  db: Database.Database,
  errorId: number,
  options: { readonly actor: AuditActor },
): RevisionErrorRow | null {
  return db.transaction((): RevisionErrorRow | null => {
    const row = db
      .prepare(`SELECT ${COLUMNS} FROM revision_error WHERE id = ?`)
      .get(errorId) as RevisionErrorRow | undefined;
    if (!row) return null;
    db.prepare('DELETE FROM revision_error WHERE id = ?').run(errorId);
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'segment.error_withdrawn',
      subjectType: 'segment',
      subjectId: String(row.segmentId),
      detail: { error: row.id, category: row.category, severity: row.severity },
    });
    return { ...row };
  })();
}

/**
 * Every error recorded on a file's segments, by segment then as recorded.
 *
 * @param db The project's database.
 * @param fileId The file.
 * @returns The rows.
 */
export function listFileRevisionErrors(
  db: Database.Database,
  fileId: number,
): RevisionErrorRow[] {
  return (
    db
      .prepare(
        `SELECT e.id, e.segment_id AS segmentId, e.category, e.severity, e.note, e.version,
                e.recorded_at AS recordedAt
           FROM revision_error e JOIN segment s ON s.id = e.segment_id
          WHERE s.file_id = ?
          ORDER BY e.segment_id, e.id`,
      )
      .all(fileId) as RevisionErrorRow[]
  ).map((r) => ({ ...r }));
}

/**
 * The project's errors counted by category and severity: those recorded after `after`
 * (exclusive; null for from the start) and at or before `until`. What a job's sign-off
 * freezes, from its first delivery to the sign-off.
 *
 * @param db The project's database.
 * @param window The instants, as ISO strings.
 * @returns The counts, every cell present.
 */
export function countRevisionErrors(
  db: Database.Database,
  window: { readonly after: string | null; readonly until: string },
): ErrorCounts {
  const rows = db
    .prepare(
      `SELECT category, severity, COUNT(*) AS n FROM revision_error
        WHERE recorded_at <= @until AND (@after IS NULL OR recorded_at > @after)
        GROUP BY category, severity`,
    )
    .all({ after: window.after, until: window.until }) as Array<{
    category: ErrorCategory;
    severity: ErrorSeverity;
    n: number;
  }>;
  const counts = emptyErrorCounts() as Record<
    ErrorCategory,
    Record<ErrorSeverity, number>
  >;
  for (const r of rows) counts[r.category][r.severity] = r.n;
  return counts;
}
