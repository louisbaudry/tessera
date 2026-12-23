import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assembleFile, rulesFor, totalErrors } from '@cat-tool/core';
import { afterEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents, verifyAudit } from '../audit/events.js';
import { insertFile } from './files.js';
import { openProjectDb } from './index.js';
import { createProject } from './project.js';
import {
  countRevisionErrors,
  listFileRevisionErrors,
  recordRevisionError,
  RevisionErrorInput,
  withdrawRevisionError,
} from './revision-errors.js';
import { getSegment, listSegments, setSegmentTarget } from './segments.js';

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../fixtures/docx',
);

let dir: string;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function setUp() {
  dir = mkdtempSync(join(tmpdir(), 'cat-errors-'));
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
  const segments = listSegments(db, file.id);
  const open = segments.find((s) => !s.locked)!;
  setSegmentTarget(db, open.id, {
    actor: TEST_ACTOR,
    targetTokens: [{ t: 'text', v: 'Texto' }],
    status: 'confirmed',
    origin: null,
  });
  return {
    db,
    fileId: file.id,
    segment: getSegment(db, open.id)!,
    locked: segments.find((s) => s.locked),
  };
}

describe('revision errors (issue #449)', () => {
  it('records an error beside the segment, logged without its note', () => {
    const { db, fileId, segment } = setUp();
    const row = recordRevisionError(db, segment.id, {
      category: 'accuracy',
      severity: 'major',
      note: '  the source says "Monday"  ',
      actor: TEST_ACTOR,
      now: new Date('2026-12-23T10:00:00.000Z'),
    });
    expect(row).toMatchObject({
      segmentId: segment.id,
      category: 'accuracy',
      severity: 'major',
      note: 'the source says "Monday"',
      version: segment.updatedAt,
      recordedAt: '2026-12-23T10:00:00.000Z',
    });
    expect(listFileRevisionErrors(db, fileId)).toEqual([row]);
    // The segment is untouched.
    expect(getSegment(db, segment.id)).toEqual(segment);
    const events = listEvents(db, {
      subjectType: 'segment',
      subjectId: String(segment.id),
    });
    const recorded = events.find((e) => e.action === 'segment.error_recorded')!;
    expect(JSON.parse(recorded.detail as string)).toEqual({
      error: row.id,
      category: 'accuracy',
      severity: 'major',
      version: segment.updatedAt,
    });
    expect(JSON.stringify(events)).not.toContain('Monday');
    expect(verifyAudit(db).brokenAt).toBeNull();
  });

  it('outlives an edit of the segment, which keeps the version it was found in', () => {
    const { db, fileId, segment } = setUp();
    recordRevisionError(db, segment.id, {
      category: 'language',
      severity: 'minor',
      actor: TEST_ACTOR,
    });
    setSegmentTarget(db, segment.id, {
      actor: TEST_ACTOR,
      targetTokens: [{ t: 'text', v: 'Texto corregido' }],
      status: 'confirmed',
      origin: null,
    });
    const [kept] = listFileRevisionErrors(db, fileId);
    expect(kept!.version).toBe(segment.updatedAt);
    expect(kept!.note).toBeNull();
  });

  it('refuses an unknown category or severity, a long note and a locked segment', () => {
    const { db, segment, locked } = setUp();
    const base = { actor: TEST_ACTOR, category: 'style', severity: 'minor' };
    expect(() =>
      recordRevisionError(db, segment.id, { ...base, category: 'typo' }),
    ).toThrow(RevisionErrorInput);
    expect(() =>
      recordRevisionError(db, segment.id, { ...base, severity: 'neutral' }),
    ).toThrow(RevisionErrorInput);
    expect(() =>
      recordRevisionError(db, segment.id, { ...base, note: 'x'.repeat(501) }),
    ).toThrow(/at most 500/);
    expect(() => recordRevisionError(db, segment.id, { ...base, note: 7 })).toThrow(
      RevisionErrorInput,
    );
    expect(() => recordRevisionError(db, 999_999, base)).toThrow(/no segment/);
    if (locked) {
      let caught: unknown;
      try {
        recordRevisionError(db, locked.id, base);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(RevisionErrorInput);
      expect((caught as RevisionErrorInput).locked).toBe(true);
    }
    // The table holds its own lists too, whatever a caller sends.
    expect(() =>
      db
        .prepare(
          "INSERT INTO revision_error (segment_id, category, severity, version, recorded_at) VALUES (?, 'typo', 'minor', 'v', 'n')",
        )
        .run(segment.id),
    ).toThrow(/CHECK/);
  });

  it('withdraws an error with its trace, and a missing one is null', () => {
    const { db, fileId, segment } = setUp();
    const row = recordRevisionError(db, segment.id, {
      category: 'terminology',
      severity: 'critical',
      actor: TEST_ACTOR,
    });
    expect(withdrawRevisionError(db, row.id, { actor: TEST_ACTOR })).toEqual(row);
    expect(listFileRevisionErrors(db, fileId)).toEqual([]);
    expect(withdrawRevisionError(db, row.id, { actor: TEST_ACTOR })).toBeNull();
    const withdrawn = listEvents(db, {
      subjectType: 'segment',
      subjectId: String(segment.id),
    }).find((e) => e.action === 'segment.error_withdrawn');
    expect(JSON.parse(withdrawn!.detail as string)).toEqual({
      error: row.id,
      category: 'terminology',
      severity: 'critical',
    });
  });

  it('never gives a withdrawn error’s id to a new one, so a stale withdrawal deletes nothing', () => {
    // A second reviser's panel can still hold the id of an error another withdrew; if the
    // next error took that id, withdrawing the stale one would delete it (PR 453 review).
    const { db, fileId, segment } = setUp();
    const first = recordRevisionError(db, segment.id, {
      category: 'style',
      severity: 'minor',
      actor: TEST_ACTOR,
    });
    expect(withdrawRevisionError(db, first.id, { actor: TEST_ACTOR })).not.toBeNull();
    const next = recordRevisionError(db, segment.id, {
      category: 'accuracy',
      severity: 'major',
      actor: TEST_ACTOR,
    });
    expect(next.id).not.toBe(first.id);
    expect(withdrawRevisionError(db, first.id, { actor: TEST_ACTOR })).toBeNull();
    expect(listFileRevisionErrors(db, fileId).map((e) => e.id)).toEqual([next.id]);
  });

  it('counts the errors recorded in a window, by category and severity', () => {
    const { db, segment } = setUp();
    const at = (iso: string, category: string, severity: string) =>
      recordRevisionError(db, segment.id, {
        category,
        severity,
        actor: TEST_ACTOR,
        now: new Date(iso),
      });
    at('2026-12-01T00:00:00.000Z', 'accuracy', 'major'); // before the window
    at('2026-12-02T00:00:00.000Z', 'accuracy', 'major');
    at('2026-12-03T00:00:00.000Z', 'accuracy', 'major');
    at('2026-12-03T00:00:00.000Z', 'markup', 'minor');
    at('2026-12-05T00:00:00.000Z', 'style', 'minor'); // after it
    const counts = countRevisionErrors(db, {
      after: '2026-12-01T00:00:00.000Z',
      until: '2026-12-04T00:00:00.000Z',
    });
    expect(counts.accuracy).toEqual({ minor: 0, major: 2, critical: 0 });
    expect(counts.markup.minor).toBe(1);
    expect(totalErrors(counts)).toBe(3);
    expect(
      totalErrors(
        countRevisionErrors(db, { after: null, until: '2027-01-01T00:00:00.000Z' }),
      ),
    ).toBe(5);
  });
});
