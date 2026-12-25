/** A job's process record, read from the roster and the project's log (issue #335). */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assembleFile, MT_DRAFT_ORIGIN, rulesFor, type AuditActor } from '@cat-tool/core';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { appendAuditEvent } from '../audit/events.js';
import { insertFile } from '../project/files.js';
import { openProjectDb } from '../project/index.js';
import { markRevised } from '../project/revisions.js';
import { recordRevisionError } from '../project/revision-errors.js';
import { listSegments, setSegmentTarget } from '../project/segments.js';
import {
  addVendor,
  createDirectOffer,
  createVendorFile,
  deliverAssignment,
  moveAssignment,
  processRecord,
  reviewAssignment,
} from './index.js';

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../fixtures/docx/prose-short.docx',
);
const person = (id: number, label: string): AuditActor => ({
  actor: { kind: 'account', id },
  label,
});
const owner = person(1, 'Olga');
const translator = person(10, 'Vera');
const reviser = person(20, 'Rui');
const day = (d: number) => new Date(`2026-03-${String(d).padStart(2, '0')}T10:00:00Z`);

let dir: string;
let roster: Database;
let project: Database;
let vera: number;
let segments: number[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(day(1));
  dir = mkdtempSync(join(tmpdir(), 'cat-process-record-'));
  roster = createVendorFile(join(dir, 'vendors.ctv'), { generator: 'test' });
  vera = addVendor(roster, { accountId: 10, actor: TEST_ACTOR }).id;
  project = openProjectDb(join(dir, 'project.catdb'));
  const file = insertFile(
    project,
    'a.docx',
    assembleFile(new Uint8Array(readFileSync(FIXTURE)), rulesFor('en')),
    { actor: TEST_ACTOR },
  );
  segments = listSegments(project, file.id)
    .filter((s) => !s.locked)
    .map((s) => s.id);
});
afterEach(() => {
  vi.useRealTimers();
  roster.close();
  project.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const write = (segmentId: number, actor: AuditActor, origin: string | null = null) =>
  setSegmentTarget(project, segmentId, {
    actor,
    targetTokens: [{ t: 'text', v: 'Texto' }],
    status: 'confirmed',
    origin,
    ...(origin === MT_DRAFT_ORIGIN
      ? {
          provenance: {
            engine: 'deepl',
            model: 'deepl-v2',
            prompt_version: 'none',
            input_sha256: 'a'.repeat(64),
          },
        }
      : {}),
  });
const confirmed = (segmentId: number, actor: AuditActor) =>
  appendAuditEvent(project, {
    actor,
    action: 'segment.confirmed',
    subjectType: 'segment',
    subjectId: String(segmentId),
    detail: { tm_write: null },
  });

/** A job offered on day 2, accepted, started and delivered on day 4 by Vera. */
function delivered(): number {
  vi.setSystemTime(day(2));
  const a = createDirectOffer(roster, {
    projectName: 'p',
    vendorId: vera,
    actor: owner,
    analysis: { no_match: 1000 },
    now: day(2),
  });
  for (const to of ['accepted', 'in_progress'] as const) {
    moveAssignment(roster, {
      assignmentId: a.id,
      vendorId: vera,
      to,
      by: 'vendor',
      actor: translator,
      now: day(2),
    });
  }
  vi.setSystemTime(day(3));
  write(segments[0]!, translator, MT_DRAFT_ORIGIN);
  confirmed(segments[0]!, translator);
  write(segments[1]!, translator);
  write(segments[1]!, translator); // the same segment twice counts once
  confirmed(segments[1]!, translator);
  deliverAssignment(roster, {
    assignmentId: a.id,
    vendorId: vera,
    actor: translator,
    pair: null,
    blockingQa: 0,
    now: day(4),
  });
  return a.id;
}

describe('a job’s process record (issue #335)', () => {
  it('is null for no such job', () => {
    expect(processRecord(roster, project, 99)).toBeNull();
  });

  it('puts the job’s steps, work, revision, QA and drafts together from the logs', () => {
    vi.setSystemTime(day(1));
    write(segments[2]!, owner); // before the offer: not this job's
    const id = delivered();
    vi.setSystemTime(day(5));
    markRevised(project, segments[0]!, { actor: reviser });
    markRevised(project, segments[1]!, { actor: reviser });
    recordRevisionError(project, segments[1]!, {
      category: 'style',
      severity: 'minor',
      actor: reviser,
      now: day(5),
    });
    appendAuditEvent(project, {
      actor: owner,
      action: 'qa.dismissed',
      subjectType: 'segment',
      subjectId: String(segments[1]),
      detail: { rule: 'num.missing' },
    });
    vi.setSystemTime(day(6));
    reviewAssignment(roster, project, { assignmentId: id, actor: owner, now: day(6) });
    vi.setSystemTime(day(7));
    write(segments[3]!, owner); // after the sign-off: not this job's either

    const r = processRecord(roster, project, id)!;
    expect(r).toMatchObject({
      assignmentId: id,
      projectName: 'p',
      status: 'reviewed',
      offeredAt: day(2).toISOString(),
      translator: { actor: 'account:10', label: 'Vera' },
      window: { from: day(2).toISOString(), until: day(6).toISOString() },
      release: { actor: 'account:1', label: 'Olga', at: day(6).toISOString() },
      work: [{ actor: 'account:10', label: 'Vera', edited: 2, confirmed: 2 }],
      revision: {
        revisers: [{ actor: 'account:20', label: 'Rui', marked: 2 }],
        revisedNow: 2,
      },
      qa: { blockingAtDelivery: 0, dismissed: [{ rule: 'num.missing', count: 1 }] },
      machineDrafts: {
        acceptedSegments: 1,
        engines: [{ engine: 'deepl', model: 'deepl-v2' }],
      },
    });
    expect(r.revision.errorsAtSignOff!.style.minor).toBe(1);
    expect(r.steps.map((s) => s.to)).toEqual([
      'offered',
      'accepted',
      'in_progress',
      'delivered',
      'reviewed',
    ]);
    // Never a note, a file name or text: only counts, ids, actors and times.
    expect(JSON.stringify(r)).not.toMatch(/Texto|a\.docx|"note"/);
  });

  it('reads an open job up to now, and a job whose project is gone from the roster alone', () => {
    const id = delivered();
    const open = processRecord(roster, project, id)!;
    expect(open.window.until).toBeNull();
    expect(open.release).toBeNull();
    expect(open.revision.errorsAtSignOff).toBeNull();
    expect(open.work).toHaveLength(1);

    const gone = processRecord(roster, null, id)!;
    expect(gone.work).toEqual([]);
    expect(gone.machineDrafts.acceptedSegments).toBe(0);
    expect(gone.steps).toHaveLength(4);
  });
});

describe('what the record counts as work (review of PR 454)', () => {
  it('counts a status-only write as no edit', () => {
    vi.setSystemTime(day(2));
    const id = createDirectOffer(roster, {
      projectName: 'p',
      vendorId: vera,
      actor: owner,
      analysis: { no_match: 10 },
      now: day(2),
    }).id;
    vi.setSystemTime(day(3));
    setSegmentTarget(project, segments[0]!, {
      actor: translator,
      targetTokens: [{ t: 'text', v: 'Texto' }],
      status: 'draft',
      origin: null,
    });
    // The owner confirms Vera's text unchanged, as `confirmSegment` does: a status write.
    write(segments[0]!, owner);
    confirmed(segments[0]!, owner);
    const r = processRecord(roster, project, id)!;
    expect(r.work).toEqual([
      { actor: 'account:1', label: 'Olga', edited: 0, confirmed: 1 },
      { actor: 'account:10', label: 'Vera', edited: 1, confirmed: 0 },
    ]);
  });

  it('ends a declined job’s window at its decline', () => {
    vi.setSystemTime(day(2));
    const id = createDirectOffer(roster, {
      projectName: 'p',
      vendorId: vera,
      actor: owner,
      analysis: { no_match: 10 },
      now: day(2),
    }).id;
    vi.setSystemTime(day(3));
    moveAssignment(roster, {
      assignmentId: id,
      vendorId: vera,
      to: 'declined',
      by: 'vendor',
      actor: translator,
      now: day(3),
    });
    vi.setSystemTime(day(4));
    write(segments[0]!, owner); // a later job's work, not this one's
    const r = processRecord(roster, project, id)!;
    expect(r.window.until).toBe(day(3).toISOString());
    expect(r.release).toBeNull();
    expect(r.work).toEqual([]);
  });
});
