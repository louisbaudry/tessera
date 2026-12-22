import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assembleFile, getPart, readDocx, rulesFor } from '@cat-tool/core';
import { afterEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents, verifyAudit } from '../audit/events.js';
import { TargetConflictError } from './edit-target.js';
import { exportRevisionTable, ProjectExportError } from './export.js';
import { insertFile } from './files.js';
import { openProjectDb } from './index.js';
import { createProject } from './project.js';
import {
  countRevised,
  listFileRevisions,
  markRevised,
  RevisionError,
  withdrawRevision,
} from './revisions.js';
import { getSegment, listSegments, setSegmentTarget } from './segments.js';

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../fixtures/docx',
);

let dir: string;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A project with one file, and one of its segments set to `status` with a target. */
function setUp(status: 'confirmed' | 'translated' = 'confirmed') {
  dir = mkdtempSync(join(tmpdir(), 'cat-revise-'));
  const db = openProjectDb(join(dir, 'project.catdb'));
  createProject(db, { name: 'p', srcLang: 'en', tgtLang: 'es' });
  const file = insertFile(
    db,
    'a.docx',
    assembleFile(
      new Uint8Array(readFileSync(join(FIXTURES, 'form-minimal.docx'))),
      rulesFor('en'),
    ),
    { actor: TEST_ACTOR },
  );
  const first = listSegments(db, file.id).find((s) => !s.locked)!;
  setSegmentTarget(db, first.id, {
    actor: TEST_ACTOR,
    targetTokens: [{ t: 'text', v: 'Texto' }],
    status,
    origin: null,
  });
  return { db, fileId: file.id, segment: getSegment(db, first.id)! };
}

const revisionEvents = (db: ReturnType<typeof setUp>['db'], id: number) =>
  listEvents(db, { subjectType: 'segment', subjectId: String(id) })
    .map((e) => e.action)
    .filter((a) => a === 'segment.revised' || a === 'segment.revision_withdrawn');

describe('markRevised', () => {
  it('marks a confirmed segment at its version, logged in the same file', () => {
    const { db, fileId, segment } = setUp();
    const result = markRevised(db, segment.id, {
      actor: TEST_ACTOR,
      baseUpdatedAt: segment.updatedAt,
    });
    expect(result).toMatchObject({ revised: true, changed: true });
    expect(listFileRevisions(db, fileId)).toEqual([
      { segmentId: segment.id, version: segment.updatedAt },
    ]);
    expect(countRevised(db, fileId)).toBe(1);
    const events = listEvents(db, {
      subjectType: 'segment',
      subjectId: String(segment.id),
    });
    expect(events.at(-1)!.action).toBe('segment.revised');
    expect(JSON.parse(events.at(-1)!.detail!)).toEqual({ version: segment.updatedAt });
    expect(verifyAudit(db).brokenAt).toBeNull();
  });

  it('writes nothing for a segment already revised at this version', () => {
    const { db, segment } = setUp();
    markRevised(db, segment.id, { actor: TEST_ACTOR });
    const again = markRevised(db, segment.id, { actor: TEST_ACTOR });
    expect(again.changed).toBe(false);
    expect(revisionEvents(db, segment.id)).toEqual(['segment.revised']);
  });

  it('refuses a segment that is not confirmed, and a stale version', () => {
    const { db, segment } = setUp('translated');
    expect(() => markRevised(db, segment.id, { actor: TEST_ACTOR })).toThrow(
      RevisionError,
    );
    expect(() =>
      markRevised(db, segment.id, { actor: TEST_ACTOR, baseUpdatedAt: 'stale' }),
    ).toThrow(TargetConflictError);
    expect(revisionEvents(db, segment.id)).toEqual([]);
  });

  it('lapses when the segment is written again, and can be given again', () => {
    const { db, fileId, segment } = setUp();
    markRevised(db, segment.id, { actor: TEST_ACTOR });
    setSegmentTarget(db, segment.id, {
      actor: TEST_ACTOR,
      targetTokens: [{ t: 'text', v: 'Otro texto' }],
      status: 'confirmed',
      origin: null,
    });
    expect(countRevised(db, fileId)).toBe(0);
    const edited = getSegment(db, segment.id)!;
    const again = markRevised(db, segment.id, {
      actor: TEST_ACTOR,
      baseUpdatedAt: edited.updatedAt,
    });
    expect(again.changed).toBe(true);
    expect(listFileRevisions(db, fileId)).toEqual([
      { segmentId: segment.id, version: edited.updatedAt },
    ]);
    expect(countRevised(db, fileId)).toBe(1);
  });

  it('goes with its segment when the segment row is deleted', () => {
    const { db, fileId, segment } = setUp();
    markRevised(db, segment.id, { actor: TEST_ACTOR });
    db.prepare('DELETE FROM qa_issue WHERE segment_id = ?').run(segment.id);
    db.prepare('DELETE FROM segment WHERE id = ?').run(segment.id);
    expect(listFileRevisions(db, fileId)).toEqual([]);
  });
});

describe('withdrawRevision', () => {
  it('takes a mark back with a log entry, and writes nothing when there is none', () => {
    const { db, fileId, segment } = setUp();
    expect(withdrawRevision(db, segment.id, { actor: TEST_ACTOR }).changed).toBe(false);
    markRevised(db, segment.id, { actor: TEST_ACTOR });
    const result = withdrawRevision(db, segment.id, { actor: TEST_ACTOR });
    expect(result).toMatchObject({ revised: false, changed: true });
    expect(listFileRevisions(db, fileId)).toEqual([]);
    expect(revisionEvents(db, segment.id)).toEqual([
      'segment.revised',
      'segment.revision_withdrawn',
    ]);
  });
});

describe('exportRevisionTable (issue #448)', () => {
  const rowsOf = (bytes: Uint8Array): string[] => {
    const xml = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(
      getPart(readDocx(bytes), 'word/document.xml')!,
    );
    return xml.split('<w:tr>').slice(2);
  };

  it("writes every segment in the grid's order, the revised one marked, and logs the export", () => {
    const { db, fileId, segment } = setUp();
    markRevised(db, segment.id, { actor: TEST_ACTOR });
    const segments = listSegments(db, fileId);
    const { bytes, sha256 } = exportRevisionTable(db, fileId, { actor: TEST_ACTOR });
    const rows = rowsOf(bytes);
    expect(rows).toHaveLength(segments.length);
    const at = segments.findIndex((s) => s.id === segment.id);
    expect(rows[at]).toContain(`>${at + 1}<`);
    expect(rows[at]).toContain('>Texto<');
    expect(rows[at]).toContain('>Yes<');
    expect(rows.filter((r) => r.includes('>Yes<'))).toHaveLength(1);
    const logged = listEvents(db, { subjectType: 'file', subjectId: String(fileId) }).at(
      -1,
    )!;
    expect(logged.action).toBe('project.exported');
    expect(JSON.parse(logged.detail!)).toEqual({ sha256, revisionTable: true });
    expect(verifyAudit(db).brokenAt).toBeNull();
  });

  it('shows a lapsed mark as not revised', () => {
    const { db, fileId, segment } = setUp();
    markRevised(db, segment.id, { actor: TEST_ACTOR });
    setSegmentTarget(db, segment.id, {
      actor: TEST_ACTOR,
      targetTokens: [{ t: 'text', v: 'Otro' }],
      status: 'confirmed',
      origin: null,
    });
    const rows = rowsOf(exportRevisionTable(db, fileId, { actor: TEST_ACTOR }).bytes);
    expect(rows.some((r) => r.includes('>Otro<'))).toBe(true);
    expect(rows.some((r) => r.includes('>Yes<'))).toBe(false);
  });

  it('refuses a missing file and logs nothing', () => {
    const { db, fileId } = setUp();
    const exports = () => listEvents(db, { subjectType: 'file' }).length;
    const before = exports();
    expect(() => exportRevisionTable(db, fileId + 99, { actor: TEST_ACTOR })).toThrow(
      ProjectExportError,
    );
    expect(exports()).toBe(before);
  });
});
