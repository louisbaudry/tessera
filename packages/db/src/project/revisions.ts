/**
 * Revision marks (`planning/v1-spec.md` §7.12, issue #171): a second person's
 * statement that they read a confirmed segment as it stands.
 *
 * A mark is a row in `segment_revision` holding the segment's version when it was
 * given, and an audit event in the same transaction. Whether it still holds is
 * `isRevised` (`core/model/revision.ts`), asked whenever a mark is read: a later
 * write moves the segment's version, so no write path here or elsewhere clears a
 * mark. The route is a repository call around these functions, as for a confirm.
 */

import { isRevised, type AuditActor, type Segment } from '@cat-tool/core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import { TargetConflictError } from './edit-target.js';
import { getSegment, SegmentRepoError } from './segments.js';

/** A segment that cannot be marked as it stands (not confirmed, or locked). */
export class RevisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RevisionError';
  }
}

/** One stored mark: the segment and the version it was given at. */
export interface RevisionMark {
  readonly segmentId: number;
  readonly version: string;
}

export interface SegmentRevisionOptions {
  /** Who marked or unmarked it: required (`audit-spec.md` decision 3). */
  readonly actor: AuditActor;
  /** The segment's `updatedAt` as the page last saw it; a different one is a conflict. */
  readonly baseUpdatedAt?: string;
}

export interface SegmentRevisionResult {
  readonly segment: Segment;
  /** Whether the segment is revised now. */
  readonly revised: boolean;
  /** False when the segment was already in the asked state and nothing was written. */
  readonly changed: boolean;
}

const markOf = (db: Database.Database, segmentId: number): string | undefined =>
  (
    db
      .prepare('SELECT version FROM segment_revision WHERE segment_id = ?')
      .get(segmentId) as { version: string } | undefined
  )?.version;

const current = (
  db: Database.Database,
  segmentId: number,
  baseUpdatedAt: string | undefined,
): Segment => {
  const segment = getSegment(db, segmentId);
  if (!segment) throw new SegmentRepoError(`no segment with id ${segmentId}`);
  if (baseUpdatedAt !== undefined && baseUpdatedAt !== segment.updatedAt) {
    throw new TargetConflictError(segment);
  }
  return segment;
};

/**
 * Marks a confirmed segment revised at its current version, with a
 * `segment.revised` event in the same transaction.
 *
 * @param db The project's database.
 * @param segmentId The segment to mark.
 * @param options The actor, and the version the page saw.
 * @returns The segment, and whether anything was written (a segment already
 *   revised at this version writes nothing).
 * @throws SegmentRepoError when there is no such segment.
 * @throws TargetConflictError when `baseUpdatedAt` is not the segment's version.
 * @throws RevisionError when the segment is locked or not confirmed.
 */
export function markRevised(
  db: Database.Database,
  segmentId: number,
  options: SegmentRevisionOptions,
): SegmentRevisionResult {
  return db.transaction((): SegmentRevisionResult => {
    const segment = current(db, segmentId, options.baseUpdatedAt);
    if (segment.locked || segment.status === 'locked') {
      throw new RevisionError(`segment ${segmentId} is locked`);
    }
    if (segment.status !== 'confirmed') {
      throw new RevisionError(`segment ${segmentId} is not confirmed`);
    }
    if (isRevised(segment, markOf(db, segmentId))) {
      return { segment, revised: true, changed: false };
    }
    // A lapsed mark is replaced: the row is the latest mark, the log keeps every one.
    db.prepare(
      `INSERT INTO segment_revision (segment_id, version, revised_at) VALUES (?, ?, ?)
       ON CONFLICT (segment_id) DO UPDATE SET version = excluded.version,
                                              revised_at = excluded.revised_at`,
    ).run(segmentId, segment.updatedAt, new Date().toISOString());
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'segment.revised',
      subjectType: 'segment',
      subjectId: String(segmentId),
      detail: { version: segment.updatedAt },
    });
    return { segment, revised: true, changed: true };
  })();
}

/**
 * Takes a segment's revision mark back, with a `segment.revision_withdrawn` event in
 * the same transaction. A segment that is not revised (no mark, or one that has
 * lapsed) writes nothing; a lapsed row is left, since it already means nothing.
 *
 * @param db The project's database.
 * @param segmentId The segment to unmark.
 * @param options The actor, and the version the page saw.
 * @returns The segment, and whether anything was written.
 * @throws SegmentRepoError when there is no such segment.
 * @throws TargetConflictError when `baseUpdatedAt` is not the segment's version.
 */
export function withdrawRevision(
  db: Database.Database,
  segmentId: number,
  options: SegmentRevisionOptions,
): SegmentRevisionResult {
  return db.transaction((): SegmentRevisionResult => {
    const segment = current(db, segmentId, options.baseUpdatedAt);
    if (!isRevised(segment, markOf(db, segmentId))) {
      return { segment, revised: false, changed: false };
    }
    db.prepare('DELETE FROM segment_revision WHERE segment_id = ?').run(segmentId);
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'segment.revision_withdrawn',
      subjectType: 'segment',
      subjectId: String(segmentId),
      detail: null,
    });
    return { segment, revised: false, changed: true };
  })();
}

/**
 * Every stored mark on a file's segments, lapsed ones included: the page asks
 * `isRevised` of each against the segment it holds, so an edit it makes drops
 * the mark at once without asking the server.
 *
 * @param db The project's database.
 * @param fileId The file.
 * @returns The marks, by segment.
 */
export function listFileRevisions(db: Database.Database, fileId: number): RevisionMark[] {
  return (
    db
      .prepare(
        `SELECT r.segment_id AS segmentId, r.version AS version
           FROM segment_revision r JOIN segment s ON s.id = r.segment_id
          WHERE s.file_id = ?
          ORDER BY r.segment_id`,
      )
      .all(fileId) as RevisionMark[]
  ).map((m) => ({ segmentId: m.segmentId, version: m.version }));
}

/**
 * How many of a file's segments are revised now (`isRevised`'s rule in SQL:
 * the mark is the segment's version, the segment confirmed and not locked).
 *
 * @param db The project's database.
 * @param fileId The file.
 * @returns The count.
 */
export function countRevised(db: Database.Database, fileId: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM segment_revision r JOIN segment s ON s.id = r.segment_id
        WHERE s.file_id = ? AND r.version = s.updated_at
          AND s.status = 'confirmed' AND s.locked = 0`,
    )
    .get(fileId) as { n: number };
  return row.n;
}
