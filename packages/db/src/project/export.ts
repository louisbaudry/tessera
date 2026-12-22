/**
 * Export a project file to DOCX (v1-spec.md §2.4, §3.4; backlog #25).
 *
 * The orchestration half of `core/project/export.ts`, split the way
 * `pretranslate.ts` is from `core/tm/pretranslate.ts`: load the file
 * and its segments, hand them to the pure fold, return the bytes. What
 * to do with the bytes — write them under `rel_path`, stream them over
 * HTTP — is the caller's.
 */

import { createHash } from 'node:crypto';

import {
  exportFileBytes,
  isRevised,
  revisionTableDocx,
  type AuditActor,
  type ExportedFile,
  type ProjectFile,
} from '@cat-tool/core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import { getFile } from './files.js';
import { getProject } from './project.js';
import { listFileRevisions } from './revisions.js';
import { listSegments } from './segments.js';

export class ProjectExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectExportError';
  }
}

export interface ExportFileResult extends ExportedFile {
  readonly file: ProjectFile;
  /** The digest `project.exported` recorded — for a caller that records the bytes leaving too. */
  readonly sha256: string;
}

export interface ExportFileOptions {
  /** Who exported it — required (audit-spec.md decision 3). */
  readonly actor: AuditActor;
  /**
   * Write `final` for confirmed segments of an XLIFF file (issue #358). Off by
   * default; ignored for a DOCX, PPTX or XLSX, which have no such state, and recorded
   * in `project.exported`'s detail only where it was applied.
   */
  readonly reviewedState?: boolean;
}

/**
 * Renders a file back into its own format (DOCX or XLIFF, by `kind`) and records a `project.exported` event
 * with the produced bytes' SHA-256 — content leaving the system
 * (audit-spec.md decision 9), recorded at production (§2.4).
 */
export function exportFile(
  db: Database.Database,
  fileId: number,
  options: ExportFileOptions,
): ExportFileResult {
  return db.transaction((): ExportFileResult => {
    const file = getFile(db, fileId);
    if (!file) {
      throw new ProjectExportError(`no file with id ${fileId}`);
    }
    // Only an XLIFF file has a state to write, so only there is the option applied, and logged.
    const reviewedState = options.reviewedState === true && file.kind === 'xliff';
    const exported = exportFileBytes(file, listSegments(db, fileId), { reviewedState });
    const sha256 = createHash('sha256').update(exported.bytes).digest('hex');
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'project.exported',
      subjectType: 'file',
      subjectId: String(fileId),
      detail: reviewedState ? { sha256, reviewedState: true } : { sha256 },
    });
    return { file, ...exported, sha256 };
  })();
}

/** What `exportRevisionTable` returns: the table's bytes, its file, and the digest it logged. */
export interface RevisionTableExport {
  readonly file: ProjectFile;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

/**
 * Writes a file's bilingual revision table (issue #448, `v1-spec.md` §7.13): every segment
 * in the grid's order, with its status and whether a revision mark holds for it now, as a
 * `.docx` table. Logged as `project.exported` with the bytes' digest and `revisionTable`, in
 * the same transaction as the read, so what left is on record however it left.
 *
 * @param db The project database.
 * @param fileId The file to write.
 * @param options The actor (required).
 * @returns The bytes, the file and the digest.
 * @throws ProjectExportError when there is no such file.
 */
export function exportRevisionTable(
  db: Database.Database,
  fileId: number,
  options: { readonly actor: AuditActor },
): RevisionTableExport {
  return db.transaction((): RevisionTableExport => {
    const file = getFile(db, fileId);
    if (!file) {
      throw new ProjectExportError(`no file with id ${fileId}`);
    }
    const project = getProject(db);
    const marks = new Map(
      listFileRevisions(db, fileId).map((m) => [m.segmentId, m.version]),
    );
    const rows = listSegments(db, fileId).map((s, i) => ({
      number: i + 1,
      sourceTokens: s.sourceTokens,
      targetTokens: s.targetTokens,
      formatTable: s.formatTable,
      status: s.status,
      revised: isRevised(s, marks.get(s.id)),
    }));
    const bytes = revisionTableDocx({
      fileName: file.relPath.split(/[\\/]/).pop() || file.relPath,
      srcLang: project?.srcLang ?? '',
      tgtLang: project?.tgtLang ?? '',
      rows,
    });
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'project.exported',
      subjectType: 'file',
      subjectId: String(fileId),
      detail: { sha256, revisionTable: true },
    });
    return { file, bytes, sha256 };
  })();
}
