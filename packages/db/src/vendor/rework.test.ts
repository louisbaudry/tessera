/** Rework rounds (issue #427, vendor-spec.md's #427 note). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AssignmentPartyError,
  InvalidAssignmentTransitionError,
} from '@cat-tool/vendor-core';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import {
  acceptAssignment,
  addVendor,
  createDirectOffer,
  createVendorFile,
  deliverAssignment,
  getAssignmentPayable,
  listAssignmentEvents,
  moveAssignment,
  reworkAssignment,
  reworkSummaries,
  setVendorRate,
  startAssignment,
  vendorRecords,
} from './index.js';

const NOW = new Date('2026-03-01T10:00:00Z');
const LATER = new Date('2026-03-05T10:00:00Z');
const PAIR = { src: 'en', tgt: 'de' };
const owner = { ...TEST_ACTOR, label: 'owner' };
const who = { ...TEST_ACTOR, label: 'vendor' };

let dir: string;
let db: Database;
let ana: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-rework-'));
  db = createVendorFile(join(dir, 'vendors.ctv'), { generator: 'test' });
  ana = addVendor(db, { accountId: 10, actor: TEST_ACTOR }).id;
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const deliver = (id: number, blockingQa: number | null = null, now = NOW) =>
  deliverAssignment(db, {
    assignmentId: id,
    vendorId: ana,
    pair: PAIR,
    actor: who,
    blockingQa,
    now,
  });

/** A job delivered once, with a payable and a QA count. */
function delivered(): number {
  setVendorRate(db, {
    vendorId: ana,
    pair: PAIR,
    tier: 'no_match',
    rateMicros: 80_000,
    currency: 'EUR',
    effectiveFrom: '2026-03-01',
    actor: owner,
    now: NOW,
  });
  const a = createDirectOffer(db, {
    projectName: 'p',
    vendorId: ana,
    analysis: { no_match: 100 },
    deadline: '2026-03-03T00:00:00Z',
    actor: owner,
    now: NOW,
  });
  acceptAssignment(db, { assignmentId: a.id, vendorId: ana, actor: who, now: NOW });
  startAssignment(db, { assignmentId: a.id, vendorId: ana, actor: who, now: NOW });
  deliver(a.id, 2);
  return a.id;
}

const rework = (id: number, note = 'Fix the terminology in section 2') =>
  reworkAssignment(db, { assignmentId: id, note, actor: owner, now: LATER });

describe('a rework round', () => {
  it('sends a delivered job back to in progress, with the note on its event', () => {
    const id = delivered();
    expect(rework(id).status).toBe('in_progress');
    const last = listAssignmentEvents(db, id).at(-1)!;
    expect(last).toMatchObject({
      from: 'delivered',
      to: 'in_progress',
      note: 'Fix the terminology in section 2',
    });
  });

  it('needs a note, and refuses one over the limit, moving nothing', () => {
    const id = delivered();
    expect(() => rework(id, '   ')).toThrow(/says what to fix/);
    expect(() => rework(id, 'x'.repeat(2001))).toThrow(/at most 2000/);
    expect(listAssignmentEvents(db, id).at(-1)!.to).toBe('delivered');
  });

  it('is the PM’s alone, and only from delivered', () => {
    const id = delivered();
    expect(() =>
      moveAssignment(db, {
        assignmentId: id,
        vendorId: ana,
        to: 'in_progress',
        by: 'vendor',
        actor: who,
      }),
    ).toThrow(AssignmentPartyError);
    rework(id);
    expect(() => rework(id)).toThrow(InvalidAssignmentTransitionError);
  });

  it('keeps the payable and the QA count of the first delivery when the job is delivered again', () => {
    const id = delivered();
    const payable = getAssignmentPayable(db, id);
    expect(payable?.totalMicros).toBe(8_000_000);
    rework(id);
    startAgainIsNotNeeded(id);
    expect(deliver(id, 9, LATER).status).toBe('delivered');
    expect(getAssignmentPayable(db, id)).toEqual(payable);
    expect(vendorRecords(db).get(ana)).toMatchObject({
      delivered: 1,
      qaJobs: 1,
      qaBlocking: 2,
      onTime: 1,
      reworked: 1,
      reworkRounds: 1,
    });
  });

  it('counts each round, and the summary carries the newest note', () => {
    const id = delivered();
    expect(reworkSummaries(db, [id]).get(id)).toBeUndefined();
    rework(id, 'first');
    deliver(id, null, LATER);
    rework(id, 'second');
    expect(reworkSummaries(db, [id]).get(id)).toEqual({ rounds: 2, note: 'second' });
    expect(reworkSummaries(db, [])).toEqual(new Map());
    // A job in a round still counts as delivered once.
    expect(vendorRecords(db).get(ana)).toMatchObject({
      delivered: 1,
      reworked: 1,
      reworkRounds: 2,
    });
  });
});

/** The round puts the job back in progress: the vendor delivers again without starting. */
function startAgainIsNotNeeded(id: number): void {
  expect(() =>
    startAssignment(db, { assignmentId: id, vendorId: ana, actor: who, now: LATER }),
  ).toThrow(InvalidAssignmentTransitionError);
}
