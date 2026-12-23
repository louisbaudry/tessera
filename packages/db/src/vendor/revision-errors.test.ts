/** Revision errors on the roster: frozen at sign-off, and the scoring (issue #449). */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assembleFile,
  DEFAULT_ERROR_WEIGHTS,
  rulesFor,
  totalErrors,
} from '@cat-tool/core';
import { revisionScore } from '@cat-tool/vendor-core';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents } from '../audit/events.js';
import { insertFile } from '../project/files.js';
import { openProjectDb } from '../project/index.js';
import {
  recordRevisionError,
  withdrawRevisionError,
} from '../project/revision-errors.js';
import { listSegments } from '../project/segments.js';
import {
  addVendor,
  createDirectOffer,
  createVendorFile,
  getErrorScoring,
  getRevisionErrors,
  moveAssignment,
  reviewAssignment,
  setErrorScoring,
  VendorError,
  vendorRecords,
} from './index.js';

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../fixtures/docx/prose-short.docx',
);
const owner = { ...TEST_ACTOR, label: 'owner' };
const vendorActor = { ...TEST_ACTOR, label: 'vendor' };
const at = (day: number) => new Date(`2026-03-${String(day).padStart(2, '0')}T10:00:00Z`);

let dir: string;
let roster: Database;
let project: Database;
let ana: number;
let segmentId: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-revision-errors-'));
  roster = createVendorFile(join(dir, 'vendors.ctv'), { generator: 'test' });
  ana = addVendor(roster, { accountId: 10, actor: TEST_ACTOR }).id;
  project = openProjectDb(join(dir, 'project.catdb'));
  const file = insertFile(
    project,
    'a.docx',
    assembleFile(new Uint8Array(readFileSync(FIXTURE)), rulesFor('en')),
    { actor: TEST_ACTOR },
  );
  segmentId = listSegments(project, file.id)[0]!.id;
});
afterEach(() => {
  roster.close();
  project.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** A job of `words` words delivered on day 5. */
function deliveredOnDay5(words = 2000): number {
  const a = createDirectOffer(roster, {
    projectName: 'p',
    vendorId: ana,
    actor: owner,
    analysis: { no_match: words },
    now: at(1),
  });
  for (const to of ['accepted', 'in_progress', 'delivered'] as const) {
    moveAssignment(roster, {
      assignmentId: a.id,
      vendorId: ana,
      to,
      by: 'vendor',
      actor: vendorActor,
      now: to === 'delivered' ? at(5) : at(2),
    });
  }
  return a.id;
}

const found = (day: number, category: string, severity: string) =>
  recordRevisionError(project, segmentId, {
    category,
    severity,
    actor: owner,
    now: at(day),
  });

describe('revision errors at sign-off (issue #449)', () => {
  it('freezes the errors found between the first delivery and the sign-off', () => {
    const id = deliveredOnDay5();
    found(3, 'accuracy', 'major'); // before delivery: not this job's
    found(6, 'accuracy', 'major');
    found(6, 'style', 'minor');
    found(7, 'markup', 'critical');
    const late = found(9, 'language', 'minor'); // after the sign-off
    reviewAssignment(roster, project, { assignmentId: id, actor: owner, now: at(8) });

    const frozen = getRevisionErrors(roster, id)!;
    expect(frozen.accuracy.major).toBe(1);
    expect(frozen.style.minor).toBe(1);
    expect(frozen.markup.critical).toBe(1);
    expect(totalErrors(frozen)).toBe(3);

    // Withdrawing an error after the sign-off changes nothing frozen.
    withdrawRevisionError(project, late.id, { actor: owner });
    expect(totalErrors(getRevisionErrors(roster, id)!)).toBe(3);
    expect(() => roster.prepare('DELETE FROM assignment_revision_error').run()).toThrow(
      /fixed at sign-off/,
    );
    expect(() =>
      roster.prepare('UPDATE assignment_revision_count SET counted_at = ?').run('x'),
    ).toThrow(/fixed at sign-off/);
  });

  it('counts a job signed off with no error as clean, and one not signed off as uncounted', () => {
    const clean = deliveredOnDay5(1000);
    reviewAssignment(roster, project, { assignmentId: clean, actor: owner, now: at(8) });
    const open = deliveredOnDay5(4000);
    expect(totalErrors(getRevisionErrors(roster, clean)!)).toBe(0);
    expect(getRevisionErrors(roster, open)).toBeNull();
    expect(vendorRecords(roster).get(ana)).toMatchObject({
      revisionJobs: 1,
      revisionWords: 1000,
    });
  });

  it('reads into the vendor record and its score', () => {
    const id = deliveredOnDay5(2000);
    found(6, 'accuracy', 'major');
    found(6, 'style', 'minor');
    found(6, 'style', 'minor');
    reviewAssignment(roster, project, { assignmentId: id, actor: owner, now: at(8) });
    const record = vendorRecords(roster).get(ana)!;
    expect(record).toMatchObject({ revisionJobs: 1, revisionWords: 2000 });
    expect(revisionScore(record, DEFAULT_ERROR_WEIGHTS)).toEqual({
      points: 7,
      score: 3.5,
    });
  });
});

describe('error scoring (issue #449)', () => {
  it('is the defaults and no pass mark until the tenant sets its own', () => {
    expect(getErrorScoring(roster)).toEqual({
      weights: DEFAULT_ERROR_WEIGHTS,
      passMark: null,
    });
  });

  it('sets weights and a pass mark, logged with the before and after, once', () => {
    const next = { weights: { minor: 1, major: 3, critical: 25 }, passMark: 12.5 };
    expect(setErrorScoring(roster, { ...next, actor: owner })).toEqual(next);
    expect(getErrorScoring(roster)).toEqual(next);
    setErrorScoring(roster, { ...next, actor: owner }); // the same again writes nothing
    const events = listEvents(roster, { subjectType: 'error_scoring_setting' });
    expect(events).toHaveLength(1);
    expect(events[0]!.action).toBe('vendor.error_scoring_changed');
    expect(JSON.parse(events[0]!.detail as string)).toEqual({
      from: { minor: 1, major: 5, critical: 10, pass_mark: null },
      to: { minor: 1, major: 3, critical: 25, pass_mark: 12.5 },
    });
  });

  it('refuses weights out of order or range', () => {
    expect(() =>
      setErrorScoring(roster, {
        weights: { minor: 5, major: 1, critical: 10 },
        passMark: null,
        actor: owner,
      }),
    ).toThrow(VendorError);
    expect(() =>
      setErrorScoring(roster, {
        weights: DEFAULT_ERROR_WEIGHTS,
        passMark: 5000,
        actor: owner,
      }),
    ).toThrow(/pass mark/);
    expect(getErrorScoring(roster).passMark).toBeNull();
  });
});
