/**
 * Statements of locked payables (issue #158, vendor-spec.md's #158 note): the owner issues one per
 * vendor and period, the vendor confirms or disputes it, the owner may withdraw it. The statement and
 * its lines are fixed when issued, and each payable is immutable (#51b), so its amounts never move;
 * what happens to it is `payable_statement_event`, append-only with a required actor, and its state
 * is the latest event. A payable is on one live statement at most, held by the line's trigger.
 *
 * Its lines are read through the ledger (`listLedger` with `statementId`), so a line carries the same
 * fields, and its live payment state, as the payables list does.
 */

import { formatActor, type AuditActor } from '@cat-tool/core';
import {
  statementMove,
  statementStatusOf,
  type StatementEventKind,
  type StatementParty,
  type StatementStatus,
} from '@cat-tool/vendor-core';
import type Database from 'better-sqlite3';

import { VendorError } from './error.js';
import { listLedger, type LedgerEntry } from './payments.js';
import { utcDate } from './rates.js';

/** The statement is not one this party may answer from its state: a route answers 409. */
export class StatementConflictError extends VendorError {
  constructor(message: string) {
    super(message);
    this.name = 'StatementConflictError';
  }
}

/** No such statement, or not the asking vendor's: a route answers the stranger's 404. */
export class NoStatementError extends VendorError {
  constructor(statementId: number) {
    super(`no statement #${statementId}`);
    this.name = 'NoStatementError';
  }
}

/** A statement as issued, with its state now. */
export interface StatementSummary {
  readonly id: number;
  readonly vendorId: number;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly issuedBy: string;
  readonly issuedAt: string;
  readonly status: StatementStatus;
  /** How many payables it lists. */
  readonly lines: number;
}

export interface StatementEvent {
  readonly kind: StatementEventKind;
  readonly by: string;
  readonly note: string | null;
  readonly at: string;
}

/** A statement with its lines (the ledger rows it lists) and its history, oldest first. */
export interface Statement extends StatementSummary {
  readonly payables: readonly LedgerEntry[];
  readonly events: readonly StatementEvent[];
}

const NOTE_LIMIT = 2000;

function cleanNote(note: string | null | undefined): string | null {
  const trimmed = note?.trim() ?? '';
  if (trimmed.length > NOTE_LIMIT) {
    throw new VendorError(`a statement note is at most ${NOTE_LIMIT} characters`);
  }
  return trimmed === '' ? null : trimmed;
}

function checkDay(day: string, what: string): string {
  if (typeof day !== 'string' || utcDate(day) !== day) {
    throw new VendorError(`${what} is a date: YYYY-MM-DD`);
  }
  return day;
}

interface SummaryRow {
  id: number;
  vendor_id: number;
  period_from: string;
  period_to: string;
  actor: string;
  actor_label: string | null;
  issued_at: string;
  latest_kind: StatementEventKind | null;
  lines: number;
}

const SUMMARY_SQL = `
  SELECT s.*,
         (SELECT e.kind FROM payable_statement_event e
           WHERE e.statement_id = s.id ORDER BY e.id DESC LIMIT 1) AS latest_kind,
         (SELECT COUNT(*) FROM payable_statement_line l WHERE l.statement_id = s.id) AS lines
    FROM payable_statement s`;

const summaryOf = (r: SummaryRow): StatementSummary => ({
  id: r.id,
  vendorId: r.vendor_id,
  periodFrom: r.period_from,
  periodTo: r.period_to,
  issuedBy: r.actor_label ?? r.actor,
  issuedAt: r.issued_at,
  status: statementStatusOf(r.latest_kind),
  lines: r.lines,
});

/** The roster's statements, newest first; one vendor's with `vendorId`. */
export function listStatements(
  db: Database.Database,
  filter: { readonly vendorId?: number } = {},
): StatementSummary[] {
  return (
    db
      .prepare(
        `${SUMMARY_SQL} WHERE (@vendor IS NULL OR s.vendor_id = @vendor) ORDER BY s.id DESC`,
      )
      .all({ vendor: filter.vendorId ?? null }) as SummaryRow[]
  ).map(summaryOf);
}

function summary(db: Database.Database, id: number): StatementSummary | null {
  const row = db.prepare(`${SUMMARY_SQL} WHERE s.id = ?`).get(id) as
    SummaryRow | undefined;
  return row ? summaryOf(row) : null;
}

/**
 * One statement with its lines and history, or null. With `vendorId`, only that vendor's: another
 * vendor's statement is as missing as one that does not exist.
 */
export function getStatement(
  db: Database.Database,
  id: number,
  options: { readonly vendorId?: number } = {},
): Statement | null {
  const s = summary(db, id);
  if (!s || (options.vendorId !== undefined && s.vendorId !== options.vendorId))
    return null;
  const events = (
    db
      .prepare(
        'SELECT kind, actor, actor_label, note, at FROM payable_statement_event WHERE statement_id = ? ORDER BY id',
      )
      .all(id) as {
      kind: StatementEventKind;
      actor: string;
      actor_label: string | null;
      note: string | null;
      at: string;
    }[]
  ).map((e) => ({ kind: e.kind, by: e.actor_label ?? e.actor, note: e.note, at: e.at }));
  return { ...s, payables: listLedger(db, { statementId: id }), events };
}

export interface IssueStatementOptions {
  readonly vendorId: number;
  /** Inclusive, by the day a payable locked (`YYYY-MM-DD`). */
  readonly from: string;
  readonly to: string;
  /** The owner's staff member who issues it: required (audit-spec.md decision 3). */
  readonly actor: AuditActor;
  readonly now?: Date;
}

/**
 * Issues a statement of every payable of the vendor that locked in the period and is on no live
 * statement. Refuses a period that ends after today (a statement is of the past, so it cannot gain
 * a payable later) and one with nothing to state.
 */
export function issueStatement(
  db: Database.Database,
  options: IssueStatementOptions,
): Statement {
  const from = checkDay(options.from, 'from');
  const to = checkDay(options.to, 'to');
  if (from > to) throw new VendorError('from is after to');
  const now = options.now ?? new Date();
  if (to > utcDate(now)) {
    throw new VendorError(
      `a statement's period cannot end after today (${utcDate(now)})`,
    );
  }
  const id = db
    .transaction((): number => {
      if (!db.prepare('SELECT 1 FROM vendor WHERE id = ?').get(options.vendorId)) {
        throw new VendorError(`no vendor #${options.vendorId}`);
      }
      const ids = (
        db
          .prepare(
            `SELECT p.assignment_id FROM assignment_payable p
               JOIN assignment a ON a.id = p.assignment_id
              WHERE a.vendor_id = @vendor
                AND substr(p.locked_at, 1, 10) BETWEEN @from AND @to
                AND NOT EXISTS (
                  SELECT 1 FROM payable_statement_line l
                   WHERE l.assignment_id = p.assignment_id
                     AND COALESCE((SELECT e.kind FROM payable_statement_event e
                                    WHERE e.statement_id = l.statement_id
                                    ORDER BY e.id DESC LIMIT 1), 'issued') <> 'withdrawn')
              ORDER BY p.assignment_id`,
          )
          .all({ vendor: options.vendorId, from, to }) as { assignment_id: number }[]
      ).map((r) => r.assignment_id);
      if (ids.length === 0) {
        throw new StatementConflictError(
          `nothing to state: no payable of this vendor locked from ${from} to ${to} is off a statement`,
        );
      }
      const info = db
        .prepare(
          `INSERT INTO payable_statement (vendor_id, period_from, period_to, actor, actor_label, issued_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          options.vendorId,
          from,
          to,
          formatActor(options.actor.actor),
          options.actor.label,
          now.toISOString(),
        );
      const line = db.prepare(
        'INSERT INTO payable_statement_line (statement_id, assignment_id) VALUES (?, ?)',
      );
      for (const assignmentId of ids) line.run(info.lastInsertRowid, assignmentId);
      return Number(info.lastInsertRowid);
    })
    .immediate();
  return getStatement(db, id)!;
}

export interface AnswerStatementOptions {
  readonly statementId: number;
  readonly kind: StatementEventKind;
  /** Who answers. A vendor answers only their own statement (`vendorId`). */
  readonly party: StatementParty;
  /** The vendor's roster id, required when `party` is the vendor. */
  readonly vendorId?: number;
  /** Required for a dispute: what is wrong. */
  readonly note?: string | null;
  readonly actor: AuditActor;
  readonly now?: Date;
}

/**
 * Records a vendor's confirmation or dispute, or the owner's withdrawal, as one event. The move is
 * checked by `statementMove`; a vendor's answer to a statement that is not theirs is the missing
 * one's error, so a stranger learns nothing.
 */
export function answerStatement(
  db: Database.Database,
  options: AnswerStatementOptions,
): Statement {
  const note = cleanNote(options.note);
  if (options.kind === 'disputed' && note === null) {
    throw new VendorError('a dispute says what is wrong: a note is required');
  }
  if (options.party === 'vendor' && options.vendorId === undefined) {
    throw new VendorError('a vendor answers their own statement: vendorId is required');
  }
  const now = options.now ?? new Date();
  db.transaction(() => {
    const s = summary(db, options.statementId);
    if (!s || (options.party === 'vendor' && s.vendorId !== options.vendorId)) {
      throw new NoStatementError(options.statementId);
    }
    const refusal = statementMove(s.status, options.kind, options.party);
    if (refusal !== null) {
      throw new StatementConflictError(
        refusal === 'not_this_party'
          ? `a statement is not ${options.kind} by the ${options.party}`
          : `statement #${s.id} is ${s.status}: it cannot be ${options.kind}`,
      );
    }
    db.prepare(
      `INSERT INTO payable_statement_event (statement_id, kind, actor, actor_label, note, at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      s.id,
      options.kind,
      formatActor(options.actor.actor),
      options.actor.label,
      note,
      now.toISOString(),
    );
  }).immediate();
  return getStatement(db, options.statementId)!;
}
