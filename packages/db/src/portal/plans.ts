/**
 * `client_plan` repository (issue #220, `planning/portal-v0-spec.md` §10): a client's monthly word
 * allowance, its early end, its history of draws and releases, and what a pricing said it covers.
 *
 * The balance is never stored: `planBalance` in `portal-core` replays it from `plan_draw` whenever
 * it is read. A plan is made and ended by an admin alone, and never edited (triggers refuse it). A
 * draw is written in the approval's transaction and a release in the cancellation's, by `setStatus`
 * through {@link drawPlanForApproval} and {@link releasePlanForCancel}; nothing else writes one.
 */

import { createHash } from 'node:crypto';

import { csvCell, formatActor, type AuditActor } from '@cat-tool/core';
import {
  isCalendarDate,
  planBalance,
  planCoverage,
  planEndsOn,
  planMonthAt,
  planTermsProblem,
  type PlanBalance,
  type PlanCoverageLine,
  type PlanEvent,
  type PlanLineWords,
  type PlanTerms,
} from '@cat-tool/portal-core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import { getPortalCurrency } from './currency.js';

/** A plan as stored, with its early end if it has one. */
export interface ClientPlan extends PlanTerms {
  readonly id: number;
  readonly clientId: number;
  /** The portal's currency when the plan was made; a plan is never converted (spec §10). */
  readonly currency: string;
  readonly createdAt: string;
}

/** Terms or an end a plan cannot take, in words a person can act on. */
export class PlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanError';
  }
}

/**
 * An approval that would draw a different number of words than the pricing the client saw said the
 * plan covers (spec §10): another order was approved first, the plan ended, or a month began. The
 * admin prices the order again.
 */
export class PlanCoverageChangedError extends Error {
  constructor() {
    super(
      'what the client’s plan covers has changed since this order was priced: price it again',
    );
    this.name = 'PlanCoverageChangedError';
  }
}

interface PlanRow {
  id: number;
  client_id: number;
  starts_on: string;
  months: number;
  monthly_words: number;
  carry_over_months: number;
  rate_micros: number;
  overage_rate_micros: number | null;
  currency: string;
  created_at: string;
  ended_on: string | null;
}

const PLAN_SELECT = `SELECT p.*, e.ended_on FROM client_plan p
  LEFT JOIN client_plan_end e ON e.plan_id = p.id`;

const toPlan = (row: PlanRow): ClientPlan => ({
  id: row.id,
  clientId: row.client_id,
  startsOn: row.starts_on,
  months: row.months,
  monthlyWords: row.monthly_words,
  carryOverMonths: row.carry_over_months,
  rateMicros: row.rate_micros,
  overageRateMicros: row.overage_rate_micros,
  currency: row.currency,
  createdAt: row.created_at,
  endedOn: row.ended_on,
});

const today = (): string => new Date().toISOString().slice(0, 10);

/** One plan by id, or `null`. Not scoped: a route scopes it to the client it names. */
export function getPlan(db: Database.Database, planId: number): ClientPlan | null {
  const row = db.prepare(`${PLAN_SELECT} WHERE p.id = ?`).get(planId) as
    PlanRow | undefined;
  return row ? toPlan(row) : null;
}

/** Every plan of one client, newest first. */
export function listPlansForClient(
  db: Database.Database,
  clientId: number,
): ClientPlan[] {
  return (
    db
      .prepare(
        `${PLAN_SELECT} WHERE p.client_id = ? ORDER BY p.starts_on DESC, p.id DESC`,
      )
      .all(clientId) as PlanRow[]
  ).map(toPlan);
}

/** The client's plan in force at `at` (an ISO 8601 instant), or `null`. At most one is. */
export function planInForce(
  db: Database.Database,
  clientId: number,
  at: string = new Date().toISOString(),
): ClientPlan | null {
  return (
    listPlansForClient(db, clientId).find((p) => planMonthAt(p, at) !== null) ?? null
  );
}

/**
 * Makes a plan for a client (spec §10), logged as `plan.created` in the same transaction. Its
 * currency is the portal's own. It starts today or later, so no month is granted before the plan
 * existed, and no day of it may fall in another plan of the same client.
 *
 * @throws PlanError for terms `planTermsProblem` refuses, a start before today, a portal with no
 *   currency yet, or a term that overlaps another plan of the client.
 */
export function createPlan(
  db: Database.Database,
  clientId: number,
  terms: Omit<PlanTerms, 'endedOn'>,
  options: { readonly actor: AuditActor },
): ClientPlan {
  const problem = planTermsProblem(terms);
  if (problem) throw new PlanError(problem);
  if (terms.startsOn < today()) throw new PlanError('a plan starts today or later');
  return db.transaction((): ClientPlan => {
    const currency = getPortalCurrency(db);
    if (currency === null) throw new PlanError('the portal has no currency yet');
    const candidate: PlanTerms = { ...terms, endedOn: null };
    const newEnd = planEndsOn(candidate);
    for (const other of listPlansForClient(db, clientId)) {
      if (terms.startsOn < planEndsOn(other) && other.startsOn < newEnd) {
        throw new PlanError(
          `this plan would overlap plan #${other.id} of the same client`,
        );
      }
    }
    const createdAt = new Date().toISOString();
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO client_plan (client_id, starts_on, months, monthly_words, carry_over_months,
           rate_micros, overage_rate_micros, currency, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        clientId,
        terms.startsOn,
        terms.months,
        terms.monthlyWords,
        terms.carryOverMonths,
        terms.rateMicros,
        terms.overageRateMicros,
        currency,
        createdAt,
      );
    const id = Number(lastInsertRowid);
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'plan.created',
      subjectType: 'client_plan',
      subjectId: String(id),
      detail: {
        client_id: clientId,
        starts_on: terms.startsOn,
        months: terms.months,
        monthly_words: terms.monthlyWords,
        carry_over_months: terms.carryOverMonths,
        rate_micros: terms.rateMicros,
        overage_rate_micros: terms.overageRateMicros,
        currency,
      },
    });
    return getPlan(db, id)!;
  })();
}

/**
 * Ends a plan early (spec §10): `endedOn` is the first day it is no longer in force. Logged as
 * `plan.ended`. Once only, after today, after the plan began and within its term, so no month
 * already granted and no draw already made falls outside the plan.
 *
 * @throws PlanError for a missing plan, a second end, or a date outside those bounds.
 */
export function endPlan(
  db: Database.Database,
  planId: number,
  endedOn: string,
  options: { readonly actor: AuditActor },
): ClientPlan {
  return db.transaction((): ClientPlan => {
    const plan = getPlan(db, planId);
    if (!plan) throw new PlanError(`plan ${planId} not found`);
    if (plan.endedOn !== null) throw new PlanError('this plan has already been ended');
    // A calendar date, never one `Date.parse` would roll into the next month: the end row is
    // immutable and compared as written.
    if (!isCalendarDate(endedOn)) {
      throw new PlanError('endedOn must be a date written YYYY-MM-DD');
    }
    // After today, so every draw already written (all of them today or earlier) stays inside the
    // plan and its replay keeps the balance that followed it.
    if (endedOn <= today()) {
      throw new PlanError(
        'a plan ends tomorrow at the earliest, so no approval made today loses its month',
      );
    }
    if (endedOn <= plan.startsOn)
      throw new PlanError('a plan ends after the day it starts');
    if (endedOn >= planEndsOn(plan)) {
      throw new PlanError('that day is after the plan’s term; it ends then by itself');
    }
    db.prepare(
      'INSERT INTO client_plan_end (plan_id, ended_on, created_at) VALUES (?, ?, ?)',
    ).run(planId, endedOn, new Date().toISOString());
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'plan.ended',
      subjectType: 'client_plan',
      subjectId: String(planId),
      detail: { ended_on: endedOn },
    });
    return getPlan(db, planId)!;
  })();
}

/** One row of a plan's history as stored. */
export interface PlanDrawRow extends PlanEvent {
  readonly id: number;
  /** The plan month a draw was taken in; a release carries its draw's month. */
  readonly month: number;
}

/** A plan's draws and releases in the order they were written. */
export function listPlanDraws(db: Database.Database, planId: number): PlanDrawRow[] {
  return (
    db
      .prepare(
        `SELECT id, kind, order_id, tgt_lang, words, month, created_at
           FROM plan_draw WHERE plan_id = ? ORDER BY id`,
      )
      .all(planId) as Array<{
      id: number;
      kind: 'draw' | 'release';
      order_id: number;
      tgt_lang: string;
      words: number;
      month: number;
      created_at: string;
    }>
  ).map((r) => ({
    id: r.id,
    kind: r.kind,
    orderId: r.order_id,
    tgtLang: r.tgt_lang,
    words: r.words,
    month: r.month,
    at: r.created_at,
  }));
}

/** A plan's balance at `at` (default now), replayed from its history. */
export function readPlanBalance(
  db: Database.Database,
  plan: ClientPlan,
  at: string = new Date().toISOString(),
): PlanBalance {
  return planBalance(plan, listPlanDraws(db, plan.id), at);
}

/**
 * What the client's plan in force at `at` covers of an order's words per target, or `null` when no
 * plan is in force then. Reserves nothing: only an approval draws.
 */
export function readPlanCoverage(
  db: Database.Database,
  clientId: number,
  lines: readonly PlanLineWords[],
  at: string = new Date().toISOString(),
): { readonly plan: ClientPlan; readonly lines: PlanCoverageLine[] } | null {
  const plan = planInForce(db, clientId, at);
  if (!plan) return null;
  return { plan, lines: planCoverage(plan, listPlanDraws(db, plan.id), at, lines) };
}

/** What the order's latest pricing said a plan covers, per target, or `null` if it was none. */
export interface OrderPlanQuote {
  readonly planId: number;
  readonly lines: readonly PlanCoverageLine[];
}

/** The plan coverage an order was priced with, in the order's target order, or `null`. */
export function getOrderPlanQuote(
  db: Database.Database,
  orderId: number,
  tgtLangs: readonly string[],
): OrderPlanQuote | null {
  const rows = db
    .prepare(
      'SELECT plan_id, tgt_lang, words, covered FROM order_plan_quote WHERE order_id = ?',
    )
    .all(orderId) as Array<{
    plan_id: number;
    tgt_lang: string;
    words: number;
    covered: number;
  }>;
  if (rows.length === 0) return null;
  const byTarget = new Map(rows.map((r) => [r.tgt_lang, r]));
  return {
    planId: rows[0]!.plan_id,
    lines: tgtLangs.flatMap((tgtLang) => {
      const r = byTarget.get(tgtLang);
      return r
        ? [{ tgtLang, words: r.words, covered: r.covered, overage: r.words - r.covered }]
        : [];
    }),
  };
}

/**
 * Replaces what an order's pricing says a plan covers (in the pricing's transaction): the rows of
 * `quote`, or none.
 */
export function replaceOrderPlanQuote(
  db: Database.Database,
  orderId: number,
  quote: OrderPlanQuote | null,
): void {
  db.prepare('DELETE FROM order_plan_quote WHERE order_id = ?').run(orderId);
  if (!quote) return;
  const insert = db.prepare(
    `INSERT INTO order_plan_quote (order_id, plan_id, tgt_lang, words, covered)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const line of quote.lines) {
    insert.run(orderId, quote.planId, line.tgtLang, line.words, line.covered);
  }
}

const insertDraw = (
  db: Database.Database,
  row: {
    planId: number;
    orderId: number;
    tgtLang: string;
    kind: 'draw' | 'release';
    words: number;
    month: number;
    at: string;
    actor: AuditActor;
  },
) =>
  db
    .prepare(
      `INSERT INTO plan_draw
         (plan_id, order_id, tgt_lang, kind, words, month, created_at, actor, actor_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.planId,
      row.orderId,
      row.tgtLang,
      row.kind,
      row.words,
      row.month,
      row.at,
      formatActor(row.actor.actor),
      row.actor.label,
    );

/**
 * Writes an approved order's draws, in the approval's transaction (spec §10). When the order was
 * priced with a plan, its coverage is read again at `at`: the same words covered for every target
 * draw from the plan in force, one row and one `plan.draw` event per target that covers any; any
 * difference refuses the approval. An order priced with no plan draws nothing.
 *
 * @throws PlanCoverageChangedError when the plan now covers a different number of words.
 */
export function drawPlanForApproval(
  db: Database.Database,
  order: {
    readonly id: number;
    readonly clientId: number;
    readonly tgtLangs: readonly string[];
  },
  at: string,
  actor: AuditActor,
): void {
  const quote = getOrderPlanQuote(db, order.id, order.tgtLangs);
  if (!quote) return;
  const now = readPlanCoverage(db, order.clientId, quote.lines, at);
  const covered =
    now?.lines ?? quote.lines.map((l) => ({ ...l, covered: 0, overage: l.words }));
  if (covered.some((line, i) => line.covered !== quote.lines[i]!.covered)) {
    throw new PlanCoverageChangedError();
  }
  if (!now) return;
  const month = planMonthAt(now.plan, at)!;
  for (const line of now.lines) {
    if (line.covered === 0) continue;
    insertDraw(db, {
      planId: now.plan.id,
      orderId: order.id,
      tgtLang: line.tgtLang,
      kind: 'draw',
      words: line.covered,
      month,
      at,
      actor,
    });
    appendAuditEvent(db, {
      actor,
      action: 'plan.draw',
      subjectType: 'client_plan',
      subjectId: String(now.plan.id),
      detail: { order_id: order.id, tgt_lang: line.tgtLang, words: line.covered, month },
    });
  }
}

/**
 * Gives a cancelled order's draws back, in the cancellation's transaction (spec §10): one release
 * per draw not yet released, each logged as `plan.release`. Idempotent: a draw is released once,
 * and the unique index on `plan_draw` holds that even against a second caller.
 */
export function releasePlanForCancel(
  db: Database.Database,
  orderId: number,
  at: string,
  actor: AuditActor,
): void {
  const draws = db
    .prepare(
      `SELECT d.plan_id, d.tgt_lang, d.words, d.month FROM plan_draw d
        WHERE d.order_id = ? AND d.kind = 'draw'
          AND NOT EXISTS (SELECT 1 FROM plan_draw r
                           WHERE r.order_id = d.order_id AND r.tgt_lang = d.tgt_lang
                             AND r.kind = 'release')
        ORDER BY d.id`,
    )
    .all(orderId) as Array<{
    plan_id: number;
    tgt_lang: string;
    words: number;
    month: number;
  }>;
  for (const d of draws) {
    insertDraw(db, {
      planId: d.plan_id,
      orderId,
      tgtLang: d.tgt_lang,
      kind: 'release',
      words: d.words,
      month: d.month,
      at,
      actor,
    });
    appendAuditEvent(db, {
      actor,
      action: 'plan.release',
      subjectType: 'client_plan',
      subjectId: String(d.plan_id),
      detail: { order_id: orderId, tgt_lang: d.tgt_lang, words: d.words },
    });
  }
}

/** A plan's history as CSV, and how many rows it holds. */
export interface PlanHistoryCsv {
  readonly csv: string;
  readonly rows: number;
}

/**
 * A plan's history (spec §10): every draw and release in the order written, with the words
 * available just after it, optionally for one plan month. Dates, order ids, language tags and
 * counts only, every cell through `csvCell`. Logged as `plan.exported` with the row count and the
 * digest of the bytes, in the same transaction as the read.
 *
 * @param month - One plan month, counted from 0; left out for the whole plan.
 */
export function exportPlanHistory(
  db: Database.Database,
  plan: ClientPlan,
  options: { readonly actor: AuditActor; readonly month?: number },
): PlanHistoryCsv {
  return db.transaction((): PlanHistoryCsv => {
    const draws = listPlanDraws(db, plan.id);
    const lines = ['date,plan_month,kind,order_id,tgt_lang,words,available_after'];
    let rows = 0;
    draws.forEach((d, i) => {
      if (options.month !== undefined && d.month !== options.month) return;
      const after = planBalance(plan, draws.slice(0, i + 1), d.at).available;
      lines.push(
        [d.at.slice(0, 10), d.month, d.kind, d.orderId, d.tgtLang, d.words, after]
          .map((cell) => csvCell(String(cell)))
          .join(','),
      );
      rows++;
    });
    const csv = `${lines.join('\r\n')}\r\n`;
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'plan.exported',
      subjectType: 'client_plan',
      subjectId: String(plan.id),
      detail: { rows, sha256: createHash('sha256').update(csv, 'utf8').digest('hex') },
    });
    return { csv, rows };
  })();
}
