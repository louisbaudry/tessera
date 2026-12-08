/** A vendor's record read off the roster (vendor-spec.md, the #123 note). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AssignmentStatus } from '@cat-tool/vendor-core';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { openAndMigrate } from '../migrate.js';
import {
  addVendor,
  claimAssignment,
  createDirectOffer,
  createVendorFile,
  declineAssignment,
  deliverAssignment,
  getAssignment,
  listAssignments,
  moveAssignment,
  openVendorFile,
  postToPool,
  VENDOR_APPLICATION_ID,
  VENDOR_MIGRATIONS,
  vendorRecords,
  vendorRecordsByPair,
  vendorRecordsBySpecialty,
} from './index.js';

const owner = { ...TEST_ACTOR, label: 'owner' };
const vendorActor = { ...TEST_ACTOR, label: 'vendor' };

let dir: string;
let roster: Database;
let ana: number;
let ben: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-record-'));
  roster = createVendorFile(join(dir, 'vendors.ctv'), { generator: 'test' });
  ana = addVendor(roster, { accountId: 10, actor: TEST_ACTOR }).id;
  ben = addVendor(roster, { accountId: 11, actor: TEST_ACTOR }).id;
});
afterEach(() => {
  roster.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** An offer to `vendorId`, taken through `path` (each step at its own instant). */
function offer(
  vendorId: number,
  path: readonly AssignmentStatus[],
  options: { deadline?: string; deliveredAt?: string } = {},
): number {
  const a = createDirectOffer(roster, {
    projectName: 'p',
    vendorId,
    deadline: options.deadline ?? null,
    actor: owner,
    now: new Date('2026-03-01T10:00:00Z'),
  });
  for (const to of path) {
    moveAssignment(roster, {
      assignmentId: a.id,
      vendorId,
      to,
      by: 'vendor',
      actor: vendorActor,
      now: new Date(
        to === 'delivered' && options.deliveredAt
          ? options.deliveredAt
          : '2026-03-02T10:00:00Z',
      ),
    });
  }
  return a.id;
}

describe('vendorRecords', () => {
  it('has no entry for a vendor who holds no assignment', () => {
    expect(vendorRecords(roster).size).toBe(0);
  });

  it('counts each vendor from their own assignments only', () => {
    offer(ana, ['accepted']);
    offer(ana, ['declined']);
    offer(ben, ['accepted']);
    const records = vendorRecords(roster);
    expect(records.get(ana)).toMatchObject({ answered: 2, accepted: 1 });
    expect(records.get(ben)).toMatchObject({ answered: 1, accepted: 1 });
  });

  it('leaves an unanswered offer out of the sample: silence is not a no', () => {
    offer(ana, []);
    expect(vendorRecords(roster).get(ana)).toMatchObject({ answered: 0, accepted: 0 });
  });

  it('reads on time from the delivered event, not from when the job was last touched', () => {
    offer(ana, ['accepted', 'in_progress', 'delivered'], {
      deadline: '2026-03-10T12:00:00Z',
      deliveredAt: '2026-03-09T09:00:00Z',
    });
    offer(ana, ['accepted', 'in_progress', 'delivered'], {
      deadline: '2026-03-10T12:00:00Z',
      deliveredAt: '2026-03-11T09:00:00Z',
    });
    expect(vendorRecords(roster).get(ana)).toMatchObject({
      delivered: 2,
      timed: 2,
      onTime: 1,
    });
  });

  it('does not credit a pool job to a vendor who did not claim it', () => {
    postToPool(roster, {
      projectName: 'p',
      vendorIds: [ana, ben],
      actor: owner,
      now: new Date('2026-03-01T10:00:00Z'),
    });
    expect(vendorRecords(roster).size).toBe(0);
  });
});

describe('the pair frozen at offer (issue #197)', () => {
  it("stores the project's pair as primary subtags and reads it back on the job", () => {
    const a = createDirectOffer(roster, {
      projectName: 'p',
      vendorId: ana,
      pair: { src: 'en-GB', tgt: 'FR-ca' },
      actor: owner,
    });
    expect(getAssignment(roster, a.id)!.pair).toEqual({ src: 'en', tgt: 'fr' });
  });

  it('offers all the same with no pair, or with one that is not a pair, and stores none', () => {
    const none = createDirectOffer(roster, {
      projectName: 'p',
      vendorId: ana,
      actor: owner,
    });
    const same = createDirectOffer(roster, {
      projectName: 'p',
      vendorId: ana,
      pair: { src: 'en', tgt: 'en-US' },
      actor: owner,
    });
    expect([none.pair, same.pair]).toEqual([null, null]);
  });

  it('refuses a change to the pair, or half of one, in the file itself', () => {
    const a = createDirectOffer(roster, {
      projectName: 'p',
      vendorId: ana,
      pair: { src: 'en', tgt: 'fr' },
      actor: owner,
    });
    expect(() =>
      roster.prepare("UPDATE assignment SET tgt_lang = 'de' WHERE id = ?").run(a.id),
    ).toThrow(/frozen at offer/);
    expect(() =>
      roster
        .prepare(
          `INSERT INTO assignment (project_name, channel, status, vendor_id, src_lang, created_at, updated_at)
           VALUES ('p', 'direct', 'offered', ?, 'en', 'n', 'n')`,
        )
        .run(ana),
    ).toThrow(/both languages/);
  });

  it('carries the pair to the repost after a claimed pool job is declined', () => {
    const a = postToPool(roster, {
      projectName: 'p',
      vendorIds: [ana, ben],
      pair: { src: 'de', tgt: 'en' },
      actor: owner,
    });
    claimAssignment(roster, { assignmentId: a.id, vendorId: ana, actor: vendorActor });
    declineAssignment(roster, { assignmentId: a.id, vendorId: ana, actor: vendorActor });
    const repost = listAssignments(roster).find((x) => x.reopenedFrom === a.id)!;
    expect(repost.pair).toEqual({ src: 'de', tgt: 'en' });
  });

  it("splits a vendor's record by pair, and counts a job with none as unpaired", () => {
    const enFr = { src: 'en', tgt: 'fr' };
    for (const to of ['accepted', 'declined'] as const) {
      const a = createDirectOffer(roster, {
        projectName: 'p',
        vendorId: ana,
        pair: enFr,
        actor: owner,
      });
      moveAssignment(roster, {
        assignmentId: a.id,
        vendorId: ana,
        to,
        by: 'vendor',
        actor: vendorActor,
      });
    }
    offer(ana, ['accepted']);
    const byPair = vendorRecordsByPair(roster).get(ana)!;
    expect(byPair.pairs).toHaveLength(1);
    expect(byPair.pairs[0]).toMatchObject({
      pair: enFr,
      record: { answered: 2, accepted: 1 },
    });
    expect(byPair.unpaired).toBe(1);
    expect(vendorRecords(roster).get(ana)).toMatchObject({ answered: 3, accepted: 2 });
  });
});

describe('the QA count fixed at delivery (issue #197)', () => {
  /** A job with an analysis of `words`, taken to the edge of delivery. */
  function readyToDeliver(words: number | null): number {
    const a = createDirectOffer(roster, {
      projectName: 'p',
      vendorId: ana,
      actor: owner,
      ...(words === null ? {} : { analysis: { no_match: words } }),
    });
    for (const to of ['accepted', 'in_progress'] as const) {
      moveAssignment(roster, {
        assignmentId: a.id,
        vendorId: ana,
        to,
        by: 'vendor',
        actor: vendorActor,
      });
    }
    return a.id;
  }
  const deliver = (id: number, blockingQa: number | null | undefined) =>
    deliverAssignment(roster, {
      assignmentId: id,
      vendorId: ana,
      actor: vendorActor,
      pair: null,
      blockingQa,
    });

  it("stores the count with the delivery and reads it over the analysis's words", () => {
    deliver(readyToDeliver(2000), 3);
    deliver(readyToDeliver(1000), 0);
    expect(vendorRecords(roster).get(ana)).toMatchObject({
      delivered: 2,
      qaJobs: 2,
      qaBlocking: 3,
      qaWords: 3000,
    });
  });

  it('leaves a job out of the QA sample when nothing was counted or it had no analysis', () => {
    deliver(readyToDeliver(2000), null);
    deliver(readyToDeliver(null), 4);
    expect(vendorRecords(roster).get(ana)).toMatchObject({ delivered: 2, qaJobs: 0 });
  });

  it('refuses a count that is not one, and delivers nothing then', () => {
    const id = readyToDeliver(100);
    expect(() => deliver(id, -1)).toThrow(/must be a count/);
    expect(getAssignment(roster, id)!.status).toBe('in_progress');
  });

  it('cannot be changed or removed once written', () => {
    const id = readyToDeliver(100);
    deliver(id, 1);
    expect(() =>
      roster.prepare('UPDATE assignment_delivery_qa SET blocking = 0').run(),
    ).toThrow(/fixed at delivery/);
    expect(() => roster.prepare('DELETE FROM assignment_delivery_qa').run()).toThrow(
      /fixed at delivery/,
    );
  });
});

describe('a roster from before v11', () => {
  it('keeps its jobs, with no pair and no QA count, so they stay out of those samples', () => {
    const path = join(dir, 'v10.ctv');
    const old = openAndMigrate(path, {
      applicationId: VENDOR_APPLICATION_ID,
      migrations: VENDOR_MIGRATIONS.slice(0, 10),
    });
    old
      .prepare(
        "INSERT INTO vendor (account_id, display_name, created_at, updated_at) VALUES (5, 'Old', 'n', 'n')",
      )
      .run();
    old
      .prepare(
        `INSERT INTO assignment (project_name, channel, status, vendor_id, created_at, updated_at)
         VALUES ('p', 'direct', 'accepted', 1, 'n', 'n')`,
      )
      .run();
    old.close();
    const migrated = openVendorFile(path);
    try {
      expect(getAssignment(migrated, 1)!.pair).toBeNull();
      expect(vendorRecordsByPair(migrated).get(1)).toEqual({ pairs: [], unpaired: 1 });
      expect(vendorRecords(migrated).get(1)).toMatchObject({ answered: 1, qaJobs: 0 });
    } finally {
      migrated.close();
    }
  });
});

describe('the specialty named at offer (issue #423)', () => {
  it('is stored as a vendor tag is, and none when blank', () => {
    const a = createDirectOffer(roster, {
      projectName: 'p',
      vendorId: ana,
      actor: owner,
      specialty: '  Legal   Contracts ',
    });
    expect(getAssignment(roster, a.id)!.specialty).toBe('legal contracts');
    const b = createDirectOffer(roster, {
      projectName: 'p',
      vendorId: ana,
      actor: owner,
      specialty: '   ',
    });
    expect(getAssignment(roster, b.id)!.specialty).toBeNull();
  });

  it('refuses one too long to be a label, and offers nothing then', () => {
    expect(() =>
      createDirectOffer(roster, {
        projectName: 'p',
        vendorId: ana,
        actor: owner,
        specialty: 'x'.repeat(101),
      }),
    ).toThrow(/at most 100/);
    expect(listAssignments(roster)).toHaveLength(0);
  });

  it('is frozen once written, and copied to the repost of a declined pool job', () => {
    const a = postToPool(roster, {
      projectName: 'p',
      vendorIds: [ana, ben],
      actor: owner,
      specialty: 'medical',
    });
    expect(() =>
      roster.prepare("UPDATE assignment SET specialty = 'legal' WHERE id = ?").run(a.id),
    ).toThrow(/frozen at offer/);
    claimAssignment(roster, { assignmentId: a.id, vendorId: ana, actor: vendorActor });
    declineAssignment(roster, { assignmentId: a.id, vendorId: ana, actor: vendorActor });
    const repost = listAssignments(roster).find((x) => x.reopenedFrom === a.id)!;
    expect(repost.specialty).toBe('medical');
  });

  it('splits the record by specialty, with the offers that named none counted apart', () => {
    for (const specialty of ['legal', 'legal', 'medical', null]) {
      const a = createDirectOffer(roster, {
        projectName: 'p',
        vendorId: ana,
        actor: owner,
        specialty,
      });
      moveAssignment(roster, {
        assignmentId: a.id,
        vendorId: ana,
        to: 'accepted',
        by: 'vendor',
        actor: vendorActor,
      });
    }
    const by = vendorRecordsBySpecialty(roster).get(ana)!;
    expect(by.specialties.map((x) => [x.specialty, x.record.accepted])).toEqual([
      ['legal', 2],
      ['medical', 1],
    ]);
    expect(by.unspecified).toBe(1);
  });
});

describe("a decline's reason (issue #423)", () => {
  const direct = () =>
    createDirectOffer(roster, { projectName: 'p', vendorId: ana, actor: owner }).id;

  it('is stored with the decline and counted in the record by reason', () => {
    const a = direct();
    declineAssignment(roster, {
      assignmentId: a,
      vendorId: ana,
      actor: vendorActor,
      declineReason: 'rate',
      note: 'the pay is below my minimum',
    });
    declineAssignment(roster, {
      assignmentId: direct(),
      vendorId: ana,
      actor: vendorActor,
    });
    expect(getAssignment(roster, a)!.declineReason).toBe('rate');
    const record = vendorRecords(roster).get(ana)!;
    expect(record.answered - record.accepted).toBe(2);
    expect(record.declineReasons).toMatchObject({ rate: 1, no_capacity: 0 });
  });

  it('is refused on any move but a decline, and an unknown one is refused, moving nothing', () => {
    const a = direct();
    expect(() =>
      moveAssignment(roster, {
        assignmentId: a,
        vendorId: ana,
        to: 'accepted',
        by: 'vendor',
        actor: vendorActor,
        declineReason: 'rate',
      }),
    ).toThrow(/only when declining/);
    expect(() =>
      declineAssignment(roster, {
        assignmentId: a,
        vendorId: ana,
        actor: vendorActor,
        declineReason: 'busy' as never,
      }),
    ).toThrow(/unknown reason/);
    expect(getAssignment(roster, a)!.status).toBe('offered');
    expect(roster.prepare('SELECT COUNT(*) AS n FROM assignment_decline').get()).toEqual({
      n: 0,
    });
  });

  it('cannot be changed, removed or written for a job that was not declined', () => {
    const a = direct();
    declineAssignment(roster, {
      assignmentId: a,
      vendorId: ana,
      actor: vendorActor,
      declineReason: 'subject',
    });
    expect(() =>
      roster.prepare("UPDATE assignment_decline SET reason = 'other'").run(),
    ).toThrow(/fixed at the decline/);
    expect(() => roster.prepare('DELETE FROM assignment_decline').run()).toThrow(
      /fixed at the decline/,
    );
    const open = direct();
    expect(() =>
      roster
        .prepare(
          "INSERT INTO assignment_decline (assignment_id, reason, at) VALUES (?, 'rate', 'n')",
        )
        .run(open),
    ).toThrow(/for a declined assignment/);
  });
});
