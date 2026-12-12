/**
 * Cascading offers (issue #429, vendor-spec.md's #429 note): a pool post whose vendors
 * come in groups, each group free to claim one wait after the last. Nothing is written
 * when a group opens: who may claim is read from the member rows at the clock.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import {
  AssignmentAccessError,
  AssignmentConflictError,
  addVendor,
  claimAssignment,
  ClientPoolError,
  createVendorFile,
  declineAssignment,
  getAssignment,
  getCascade,
  isPoolMemberOpen,
  listClaimable,
  listPoolMembers,
  postToPool,
  setClientPool,
  vendorFeed,
  VendorError,
} from './index.js';

let dir: string;
let db: Database;
let ana: number;
let ben: number;
let cai: number;
let dan: number;

const POSTED = new Date('2026-12-12T08:00:00.000Z');
const at = (iso: string) => new Date(iso);
const H = 3_600_000;
const after = (hours: number) => new Date(POSTED.getTime() + hours * H);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-cascade-'));
  db = createVendorFile(join(dir, 'vendors.ctv'), { generator: 'test' });
  const add = (accountId: number) => addVendor(db, { accountId, actor: TEST_ACTOR }).id;
  ana = add(10);
  ben = add(11);
  cai = add(12);
  dan = add(13);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const cascade = (
  groups: number[][] = [[ana], [ben, cai], [dan]],
  extra: { deadline?: string; waitHours?: number } = {},
) =>
  postToPool(db, {
    projectName: 'brief',
    cascade: { groups, waitHours: extra.waitHours ?? 4 },
    deadline: extra.deadline ?? '2026-12-20T17:00:00Z',
    actor: TEST_ACTOR,
    now: POSTED,
  });

const claim = (id: number, vendorId: number, now: Date) =>
  claimAssignment(db, { assignmentId: id, vendorId, actor: TEST_ACTOR, now });

describe('a cascading post', () => {
  it('records each vendor with their group and when it opens, and every one as eligible', () => {
    const a = cascade();
    expect(a.status).toBe('pool_open');
    expect(listPoolMembers(db, a.id)).toEqual([ana, ben, cai, dan].sort((x, y) => x - y));
    expect(getCascade(db, a.id)).toEqual([
      { group: 1, opensAt: '2026-12-12T08:00:00.000Z', vendorIds: [ana] },
      { group: 2, opensAt: '2026-12-12T12:00:00.000Z', vendorIds: [ben, cai] },
      { group: 3, opensAt: '2026-12-12T16:00:00.000Z', vendorIds: [dan] },
    ]);
  });

  it('is no cascade on a plain post', () => {
    const a = postToPool(db, { projectName: 'p', vendorIds: [ana], actor: TEST_ACTOR });
    expect(getCascade(db, a.id)).toBeNull();
    expect(isPoolMemberOpen(db, a.id, ana, POSTED)).toBe(true);
  });

  it('opens each group to the feed and the claim at its time, never before', () => {
    const a = cascade();
    const claimable = (v: number, now: Date) =>
      listClaimable(db, v, now).map((x) => x.id);
    expect(claimable(ana, POSTED)).toEqual([a.id]);
    expect(claimable(ben, POSTED)).toEqual([]);
    expect(vendorFeed(db, ben, after(3.99)).claimable).toEqual([]);
    expect(claimable(ben, after(4))).toEqual([a.id]);
    expect(claimable(dan, after(7.99))).toEqual([]);
    expect(isPoolMemberOpen(db, a.id, dan, after(8))).toBe(true);

    // Before their group opens a vendor is not in the pool: the stranger's answer.
    expect(() => claim(a.id, ben, after(3.99))).toThrow(AssignmentAccessError);
    expect(getAssignment(db, a.id)!.status).toBe('pool_open');
    expect(claim(a.id, ben, after(4)).vendorId).toBe(ben);
  });

  it('keeps an earlier group able to claim after later ones open', () => {
    const a = cascade();
    expect(claim(a.id, ana, after(9)).vendorId).toBe(ana);
  });

  it('refuses a claim once the deadline has passed, and changes nothing', () => {
    const a = cascade([[ana], [ben]], { deadline: '2026-12-12T20:00:00Z' });
    expect(() => claim(a.id, ana, at('2026-12-12T20:00:00Z'))).toThrow(
      AssignmentConflictError,
    );
    expect(getAssignment(db, a.id)!.status).toBe('pool_open');
  });

  it('leaves a plain post claimable after its deadline, as before', () => {
    const a = postToPool(db, {
      projectName: 'p',
      vendorIds: [ana],
      deadline: '2026-12-12T09:00:00Z',
      actor: TEST_ACTOR,
      now: POSTED,
    });
    expect(claim(a.id, ana, after(5)).vendorId).toBe(ana);
  });

  it('carries on where it was when a claim is declined, not from the repost', () => {
    const a = cascade();
    claim(a.id, ana, after(1));
    declineAssignment(db, {
      assignmentId: a.id,
      vendorId: ana,
      actor: TEST_ACTOR,
      now: after(2),
    });
    const repost = db
      .prepare('SELECT id FROM assignment WHERE reopened_from = ?')
      .get(a.id) as { id: number };
    expect(getCascade(db, repost.id)).toEqual([
      { group: 2, opensAt: '2026-12-12T12:00:00.000Z', vendorIds: [ben, cai] },
      { group: 3, opensAt: '2026-12-12T16:00:00.000Z', vendorIds: [dan] },
    ]);
    expect(listClaimable(db, ben, after(3))).toEqual([]);
    expect(listClaimable(db, ben, after(4)).map((x) => x.id)).toEqual([repost.id]);
  });

  it('refuses a bad cascade whole, writing nothing', () => {
    const bad: Array<[number[][], { deadline?: string; waitHours?: number }, RegExp]> = [
      [[[ana]], {}, /2 to 4 groups/],
      [[[ana], [ben], [cai], [dan], []], {}, /2 to 4 groups/],
      [[[ana], []], {}, /group 2 names no vendor/],
      [[[ana], [ana, ben]], {}, /more than one group/],
      [[[ana], [ben]], { waitHours: 0 }, /whole hours/],
      [[[ana], [ben]], { waitHours: 2.5 }, /whole hours/],
      [[[ana], [ben]], { waitHours: 169 }, /whole hours/],
      [[[ana], [ben]], { deadline: '2026-12-12T12:00:00Z' }, /group 2 would open after/],
      [[[ana], [999]], {}, /no vendor #999/],
    ];
    for (const [groups, extra, message] of bad) {
      expect(() => cascade(groups, extra)).toThrow(message);
    }
    expect(() =>
      postToPool(db, {
        projectName: 'p',
        vendorIds: [ana],
        cascade: { groups: [[ben], [cai]], waitHours: 1 },
        actor: TEST_ACTOR,
      }),
    ).toThrow(VendorError);
    expect(db.prepare('SELECT COUNT(*) AS n FROM assignment').get()).toEqual({ n: 0 });
  });

  it('holds the client pool for every group', () => {
    setClientPool(db, { portalClientId: 7, vendorIds: [ana, ben], actor: TEST_ACTOR });
    let refused: unknown;
    try {
      postToPool(db, {
        projectName: 'p',
        cascade: { groups: [[ana], [ben, dan]], waitHours: 2 },
        clientPool: { portalClientId: 7 },
        actor: TEST_ACTOR,
      });
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(ClientPoolError);
    expect((refused as ClientPoolError).outside).toEqual([dan]);
  });

  it('fixes a member’s group at the post: the table refuses a change or half a cascade', () => {
    const a = cascade();
    expect(() =>
      db
        .prepare('UPDATE assignment_pool_member SET opens_at = ? WHERE assignment_id = ?')
        .run('2026-12-12T08:00:00.000Z', a.id),
    ).toThrow(/fixed at the post/);
    expect(() =>
      db
        .prepare(
          'INSERT INTO assignment_pool_member (assignment_id, vendor_id, cascade_group) VALUES (?, ?, 1)',
        )
        .run(a.id, 999),
    ).toThrow(/both a group and an opening time/);
  });
});
