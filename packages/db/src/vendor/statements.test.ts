/** Statements of locked payables the vendor confirms or disputes (issue #158). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import {
  acceptAssignment,
  addVendor,
  answerStatement,
  createDirectOffer,
  createVendorFile,
  deliverAssignment,
  getStatement,
  issueStatement,
  listStatements,
  NoStatementError,
  recordPayment,
  setVendorRate,
  startAssignment,
  StatementConflictError,
  VendorError,
} from './index.js';

const PAIR = { src: 'en', tgt: 'de' };
const owner = { ...TEST_ACTOR, label: 'owner' };
const who = { ...TEST_ACTOR, label: 'vendor' };
const TODAY = new Date('2026-03-20T09:00:00Z');

let dir: string;
let db: Database;
let ana: number;
let ben: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-statements-'));
  db = createVendorFile(join(dir, 'vendors.ctv'), { generator: 'test' });
  ana = addVendor(db, { accountId: 10, displayName: 'Ana', actor: TEST_ACTOR }).id;
  ben = addVendor(db, { accountId: 11, actor: TEST_ACTOR }).id;
  for (const [vendorId, currency] of [
    [ana, 'EUR'],
    [ben, 'USD'],
  ] as const) {
    setVendorRate(db, {
      vendorId,
      pair: PAIR,
      tier: 'no_match',
      rateMicros: 100_000,
      currency,
      effectiveFrom: '2026-03-01',
      actor: owner,
      now: new Date('2026-03-01T08:00:00Z'),
    });
  }
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** A delivered job with a locked payable, delivered on `day`. */
function delivered(words: number, vendorId: number, day: string): number {
  const at = new Date(`${day}T10:00:00Z`);
  const a = createDirectOffer(db, {
    projectName: 'p',
    vendorId,
    analysis: { no_match: words },
    actor: owner,
    now: at,
  });
  acceptAssignment(db, { assignmentId: a.id, vendorId, actor: who, now: at });
  startAssignment(db, { assignmentId: a.id, vendorId, actor: who, now: at });
  deliverAssignment(db, {
    assignmentId: a.id,
    vendorId,
    pair: PAIR,
    actor: who,
    now: at,
  });
  return a.id;
}

const issue = (vendorId: number, from = '2026-03-01', to = '2026-03-15') =>
  issueStatement(db, { vendorId, from, to, actor: owner, now: TODAY });

const answer = (
  statementId: number,
  kind: 'confirmed' | 'disputed' | 'withdrawn',
  party: 'owner' | 'vendor',
  vendorId?: number,
  note?: string,
) =>
  answerStatement(db, {
    statementId,
    kind,
    party,
    vendorId,
    note,
    actor: who,
    now: TODAY,
  });

describe('issuing a statement', () => {
  it('lists the vendor’s payables locked in the period, frozen, with their live payment state', () => {
    const a1 = delivered(100, ana, '2026-03-02');
    const a2 = delivered(50, ana, '2026-03-15');
    delivered(10, ana, '2026-03-16'); // after the period
    delivered(70, ben, '2026-03-03'); // another vendor's
    recordPayment(db, {
      assignmentId: a1,
      paidOn: '2026-03-05',
      actor: owner,
      now: TODAY,
    });
    const s = issue(ana);
    expect(s).toMatchObject({
      vendorId: ana,
      periodFrom: '2026-03-01',
      periodTo: '2026-03-15',
      status: 'issued',
      lines: 2,
      issuedBy: 'owner',
      events: [],
    });
    expect(s.payables.map((p) => [p.assignmentId, p.totalMicros, p.status])).toEqual([
      [a2, 5_000_000, 'unpaid'],
      [a1, 10_000_000, 'paid'],
    ]);
  });

  it('refuses a period with nothing to state, one ending after today, and a backwards one', () => {
    expect(() => issue(ana)).toThrow(StatementConflictError);
    delivered(100, ana, '2026-03-02');
    expect(() => issue(ana, '2026-03-01', '2026-03-21')).toThrow(/after today/);
    expect(() => issue(ana, '2026-03-10', '2026-03-01')).toThrow(VendorError);
    expect(() => issue(ana, '2026-3-1', '2026-03-10')).toThrow(/not a date/);
  });

  it('never lists a payable twice while its statement is live, and frees it once withdrawn', () => {
    const a1 = delivered(100, ana, '2026-03-02');
    const first = issue(ana);
    expect(() => issue(ana)).toThrow(/nothing to state/);
    const a2 = delivered(30, ana, '2026-03-04');
    // A later statement over the same period takes what the first did not.
    expect(issue(ana).payables.map((p) => p.assignmentId)).toEqual([a2]);
    answer(first.id, 'withdrawn', 'owner');
    expect(issue(ana).payables.map((p) => p.assignmentId)).toEqual([a1]);
  });
});

describe('answering a statement', () => {
  it('is confirmed by its vendor, then final', () => {
    delivered(100, ana, '2026-03-02');
    const s = issue(ana);
    const done = answer(s.id, 'confirmed', 'vendor', ana);
    expect(done.status).toBe('confirmed');
    expect(done.events).toEqual([
      { kind: 'confirmed', by: 'vendor', note: null, at: TODAY.toISOString() },
    ]);
    expect(() => answer(s.id, 'withdrawn', 'owner')).toThrow(StatementConflictError);
    expect(() => answer(s.id, 'disputed', 'vendor', ana, 'wrong')).toThrow(
      StatementConflictError,
    );
  });

  it('is disputed with a note, then withdrawn by the owner', () => {
    delivered(100, ana, '2026-03-02');
    const s = issue(ana);
    expect(() => answer(s.id, 'disputed', 'vendor', ana)).toThrow(/note is required/);
    expect(answer(s.id, 'disputed', 'vendor', ana, 'job 1 was 120 words').status).toBe(
      'disputed',
    );
    expect(() => answer(s.id, 'confirmed', 'vendor', ana)).toThrow(
      StatementConflictError,
    );
    expect(answer(s.id, 'withdrawn', 'owner').status).toBe('withdrawn');
  });

  it('is another vendor’s to answer only as a missing statement', () => {
    delivered(100, ana, '2026-03-02');
    const s = issue(ana);
    expect(() => answer(s.id, 'confirmed', 'vendor', ben)).toThrow(NoStatementError);
    expect(() => answer(999, 'confirmed', 'vendor', ana)).toThrow(NoStatementError);
    expect(getStatement(db, s.id, { vendorId: ben })).toBeNull();
    expect(getStatement(db, s.id, { vendorId: ana })?.id).toBe(s.id);
  });

  it('keeps each party to its own moves', () => {
    delivered(100, ana, '2026-03-02');
    const s = issue(ana);
    expect(() => answer(s.id, 'confirmed', 'owner')).toThrow(
      /not confirmed by the owner/,
    );
    expect(() => answer(s.id, 'withdrawn', 'vendor', ana)).toThrow(
      StatementConflictError,
    );
  });
});

describe('listing statements', () => {
  it('lists them newest first, one vendor’s with a filter', () => {
    delivered(100, ana, '2026-03-02');
    delivered(100, ben, '2026-03-02');
    const sa = issue(ana);
    const sb = issue(ben);
    expect(listStatements(db).map((s) => s.id)).toEqual([sb.id, sa.id]);
    expect(listStatements(db, { vendorId: ana }).map((s) => s.id)).toEqual([sa.id]);
  });
});

describe('the roster holds a statement, whatever the caller', () => {
  it('refuses to change or remove a statement, its lines or its events', () => {
    delivered(100, ana, '2026-03-02');
    const s = issue(ana);
    answer(s.id, 'withdrawn', 'owner');
    expect(() =>
      db.prepare("UPDATE payable_statement SET period_to = '2026-03-20'").run(),
    ).toThrow(/fixed when issued/);
    expect(() => db.prepare('DELETE FROM payable_statement_line').run()).toThrow(
      /fixed when issued/,
    );
    expect(() =>
      db.prepare("UPDATE payable_statement_event SET note = 'x'").run(),
    ).toThrow(/append-only/);
    expect(() => db.prepare('DELETE FROM payable_statement_event').run()).toThrow(
      /append-only/,
    );
  });

  it('refuses a line for a payable a live statement holds, or another vendor’s payable', () => {
    const a1 = delivered(100, ana, '2026-03-02');
    const b1 = delivered(100, ben, '2026-03-02');
    const s = issue(ana);
    const insert = db.prepare(
      `INSERT INTO payable_statement (vendor_id, period_from, period_to, actor, issued_at)
       VALUES (?, '2026-03-01', '2026-03-15', 'system:test', '2026-03-20T00:00:00Z')`,
    );
    const other = Number(insert.run(ana).lastInsertRowid);
    const line = db.prepare(
      'INSERT INTO payable_statement_line (statement_id, assignment_id) VALUES (?, ?)',
    );
    expect(() => line.run(other, a1)).toThrow(/one live statement/);
    expect(() => line.run(other, b1)).toThrow(/own vendor/);
    expect(s.payables).toHaveLength(1);
  });
});
