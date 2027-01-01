/**
 * `translation_order` repository (portal-v0-spec.md §2, §6).
 *
 * `setStatus` is the one place an order's status column changes — it
 * always writes the matching `order_event` row in the same transaction,
 * so status history can never drift from the current status, and it
 * always checks `assertValidTransition` first, so an illegal transition
 * can't reach the database from any caller.
 *
 * Every `order_event` names its actor (audit-spec.md §2.6; backlog #58),
 * a required parameter on both writers: `admin:<id>` for an admin's
 * session, `client:<id>` for whoever holds a client's private link.
 * Transitions are recorded here and nowhere else (spec decision 7).
 *
 * Pricing is not a transition, so it goes to `audit_event` as
 * `order.priced` (spec §2.6; backlog #63), written by
 * `setWordCountAndPrice` in the same transaction as the price.
 */

import { formatActor, type AuditActor } from '@cat-tool/core';
import {
  assertCanApprove,
  assertCanPrice,
  assertMoveBy,
  assertValidTransition,
  bandWordsTotal,
  changeRequestNote,
  isPriceBand,
  PRICE_BANDS,
  isCalendarDate,
  isRushPercent,
  OrderReviewError,
  recordedApprovalNote,
  RUSH_PERCENT_MAX,
  type BandWordCounts,
  type OrderStatus,
  type PriceBand,
} from '@cat-tool/portal-core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import { listSourceFiles } from './files.js';
import {
  drawPlanForApproval,
  getOrderPlanQuote,
  releasePlanForCancel,
  replaceOrderPlanQuote,
  type OrderPlanQuote,
} from './plans.js';
import { enqueueOrderTransition, enqueuePortalWebhook } from './webhooks.js';

export interface TranslationOrder {
  readonly id: number;
  readonly clientId: number;
  readonly srcLang: string;
  readonly tgtLangs: readonly string[];
  readonly notes: string | null;
  readonly status: OrderStatus;
  readonly wordCount: number | null;
  readonly price: number | null;
  /** The delivered order this one is a new version of (spec §4a), or `null`. */
  readonly previousOrderId: number | null;
  /**
   * The translator's own due date, `YYYY-MM-DD`, or `null` (issue #179, solo-translator-spec.md
   * D4). An admin's planning date: never sent on a client route.
   */
  readonly dueAt: string | null;
  /**
   * The day the client asked for on the order form, `YYYY-MM-DD`, or `null` (issue #160,
   * portal-v0-spec.md §2b). A request, never changed after the order is placed.
   */
  readonly requestedDate: string | null;
  /**
   * The day the admin committed to, `YYYY-MM-DD`, or `null`. Written with the price and
   * settled with it: part of what the client approves, and shown to them.
   */
  readonly deliveryDate: string | null;
  /** The rush surcharge the price includes, in percent, or `null` for an order that is not rush. */
  readonly rushPercent: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OrderEvent {
  readonly id: number;
  readonly orderId: number;
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
  readonly note: string | null;
  readonly createdAt: string;
  /** `kind:id` (audit-spec.md §2.1); `system:migration` for rows older than the column. */
  readonly actor: string;
  /** Display snapshot at the time of the event; `[erased]` after an erasure (spec §5). */
  readonly actorLabel: string | null;
  /** For a request for changes: the delivered file it is about, or `null` (issue #177, §2c). */
  readonly deliveredFileId: number | null;
}

interface OrderRow {
  id: number;
  client_id: number;
  src_lang: string;
  notes: string | null;
  status: OrderStatus;
  word_count: number | null;
  price: number | null;
  previous_order_id: number | null;
  due_at: string | null;
  requested_date: string | null;
  delivery_date: string | null;
  rush_percent: number | null;
  created_at: string;
  updated_at: string;
}

function withTgtLangs(db: Database.Database, row: OrderRow): TranslationOrder {
  const tgtLangs = (
    db
      .prepare(
        'SELECT tgt_lang FROM order_target_lang WHERE order_id = ? ORDER BY tgt_lang',
      )
      .all(row.id) as Array<{ tgt_lang: string }>
  ).map((r) => r.tgt_lang);
  return {
    id: row.id,
    clientId: row.client_id,
    srcLang: row.src_lang,
    tgtLangs,
    notes: row.notes,
    status: row.status,
    wordCount: row.word_count,
    price: row.price,
    previousOrderId: row.previous_order_id,
    dueAt: row.due_at,
    requestedDate: row.requested_date,
    deliveryDate: row.delivery_date,
    rushPercent: row.rush_percent,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface NewOrder {
  readonly clientId: number;
  readonly srcLang: string;
  readonly tgtLangs: readonly string[];
  readonly notes?: string | null;
  /** Makes this an update of that order; the caller has run `assertCanUpdate` on it. */
  readonly previousOrderId?: number | null;
  /** The day the client asked for, `YYYY-MM-DD` (spec §2b); absent or `null` for none. */
  readonly requestedDate?: string | null;
}

export interface OrderWriteOptions {
  /** Who caused it — required (audit-spec.md decision 3). */
  readonly actor: AuditActor;
}

function insertOrderEvent(
  db: Database.Database,
  event: {
    orderId: number;
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    note: string | null;
    createdAt: string;
    actor: AuditActor;
    deliveredFileId?: number | null;
  },
): void {
  db.prepare(
    `INSERT INTO order_event
       (order_id, from_status, to_status, note, created_at, actor, actor_label, delivered_file_id)
     VALUES (@orderId, @fromStatus, @toStatus, @note, @createdAt, @actor, @actorLabel, @deliveredFileId)`,
  ).run({
    ...event,
    actor: formatActor(event.actor.actor),
    actorLabel: event.actor.label,
    deliveredFileId: event.deliveredFileId ?? null,
  });
  // The webhook delivery is written beside the event it reports, in its transaction (issue #425,
  // portal-v0-spec.md §5a): every creation and transition passes here and nowhere else.
  enqueueOrderTransition(db, {
    orderId: event.orderId,
    from: event.fromStatus,
    to: event.toStatus,
    at: event.createdAt,
  });
}

/**
 * The note of an order's creation event. An order an admin entered for a client
 * (issue #221: a request that arrived by email) says so, beside the actor the
 * event already names, so the history never reads as if the client had placed it.
 */
function creationNote(order: NewOrder, actor: AuditActor): string {
  const what =
    actor.actor.kind === 'admin'
      ? "order entered by the admin on the client's behalf"
      : 'order created';
  return order.previousOrderId == null
    ? what
    : `${what} as an update of order #${order.previousOrderId}`;
}

/**
 * Creates an order in `submitted` status, plus its creation `order_event`.
 *
 * @throws RangeError if `order.requestedDate` is given and is not a calendar date.
 */
export function createOrder(
  db: Database.Database,
  order: NewOrder,
  options: OrderWriteOptions,
): TranslationOrder {
  const requestedDate = order.requestedDate ?? null;
  if (requestedDate !== null && !isCalendarDate(requestedDate)) {
    throw new RangeError(
      `a requested date must be a calendar date (YYYY-MM-DD), got ${requestedDate}`,
    );
  }
  return db.transaction((): TranslationOrder => {
    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO translation_order
           (client_id, src_lang, notes, status, word_count, price, previous_order_id,
            requested_date, created_at, updated_at)
         VALUES (@client_id, @src_lang, @notes, 'submitted', NULL, NULL, @previous_order_id,
                 @requested_date, @now, @now)`,
      )
      .run({
        client_id: order.clientId,
        src_lang: order.srcLang,
        notes: order.notes ?? null,
        previous_order_id: order.previousOrderId ?? null,
        requested_date: requestedDate,
        now,
      });
    const id = info.lastInsertRowid as number;

    const insertTgt = db.prepare(
      'INSERT INTO order_target_lang (order_id, tgt_lang) VALUES (?, ?)',
    );
    for (const tgtLang of order.tgtLangs) {
      insertTgt.run(id, tgtLang);
    }

    insertOrderEvent(db, {
      orderId: id,
      fromStatus: null,
      toStatus: 'submitted',
      note: creationNote(order, options.actor),
      createdAt: now,
      actor: options.actor,
    });

    return withTgtLangs(db, {
      id,
      client_id: order.clientId,
      src_lang: order.srcLang,
      notes: order.notes ?? null,
      status: 'submitted',
      word_count: null,
      price: null,
      previous_order_id: order.previousOrderId ?? null,
      due_at: null,
      requested_date: requestedDate,
      delivery_date: null,
      rush_percent: null,
      created_at: now,
      updated_at: now,
    });
  })();
}

export function getOrder(db: Database.Database, id: number): TranslationOrder | null {
  const row = db.prepare('SELECT * FROM translation_order WHERE id = ?').get(id) as
    OrderRow | undefined;
  return row ? withTgtLangs(db, row) : null;
}

export function listOrders(db: Database.Database): TranslationOrder[] {
  const rows = db
    .prepare('SELECT * FROM translation_order ORDER BY id DESC')
    .all() as OrderRow[];
  return rows.map((row) => withTgtLangs(db, row));
}

export function listOrdersForClient(
  db: Database.Database,
  clientId: number,
): TranslationOrder[] {
  const rows = db
    .prepare('SELECT * FROM translation_order WHERE client_id = ? ORDER BY id DESC')
    .all(clientId) as OrderRow[];
  return rows.map((row) => withTgtLangs(db, row));
}

export interface SetStatusOptions extends OrderWriteOptions {
  /**
   * A note for the event. For an approval recorded by anyone but the client it
   * is required and is **how the client approved** (portal-v0-spec.md §2a).
   */
  readonly note?: string;
  /**
   * For an approval: the price the approver was shown. The client's
   * route always passes it, so a price changed since its page loaded is
   * refused rather than approved unseen (portal-v0-spec.md §2).
   */
  readonly seenPrice?: number;
  /**
   * For an approval: the delivery date the approver was shown, or `null` for none (issue
   * #160, spec §2b). Beside a `seenPrice`, leaving it out says none was shown.
   */
  readonly seenDeliveryDate?: string | null;
  /**
   * For a request for changes: the delivered file of this order it is about (issue #177, §2c).
   * Ignored for every other move.
   */
  readonly deliveredFileId?: number;
}

/**
 * Moves an order to a new status, validating the transition and
 * recording the `order_event` in the same transaction. Throws
 * `InvalidTransitionError` (from `@cat-tool/portal-core`) rather than
 * writing an illegal state, and `OrderPricingError` for an approval of
 * an unpriced order or of a price other than `seenPrice` — here, so no
 * route can approve around it.
 *
 * An approval is the client's consent. From the client's own actor it needs
 * nothing more; from any other actor (an admin recording what a client said by
 * email, issue #221) it needs an account of how the client gave it, and throws
 * `OrderApprovalError` without one (`recordedApprovalNote`). The actor decides,
 * not a flag a caller could leave out.
 *
 * A client's review of a delivery (issue #177, §2c): accepting it and asking for
 * changes are the client's moves alone, and starting the work again is never the
 * client's (`OrderActorError`, `assertMoveBy`). A request for changes needs the
 * comment as `note` and may name one delivered file of this order; either missing
 * or wrong is an `OrderReviewError`.
 *
 * A client plan (issue #220, spec §10): an approval of an order priced with a plan writes its
 * draws in this transaction and throws `PlanCoverageChangedError` if the plan no longer covers
 * what the pricing said; a cancellation gives the order's draws back. Both are here so no route
 * can move an order without its plan.
 */
export function setStatus(
  db: Database.Database,
  orderId: number,
  toStatus: OrderStatus,
  options: SetStatusOptions,
): TranslationOrder {
  return db.transaction((): TranslationOrder => {
    const current = getOrder(db, orderId);
    if (!current) {
      throw new Error(`order ${orderId} not found`);
    }
    assertValidTransition(current.status, toStatus);
    // Whose the move is, beside whether it is legal (§2c): accepting a delivery and asking for
    // changes are the client's, keyed on the actor so no route can leave the rule out.
    assertMoveBy(current.status, toStatus, options.actor.actor.kind);
    let note = options.note ?? null;
    let deliveredFileId: number | null = null;
    if (toStatus === 'changes_requested') {
      note = changeRequestNote(options.note);
      if (options.deliveredFileId !== undefined) {
        const own = db
          .prepare('SELECT 1 FROM delivered_file WHERE id = ? AND order_id = ?')
          .get(options.deliveredFileId, orderId);
        // A file of another order and a missing one are one answer.
        if (!own)
          throw new OrderReviewError('that file is not one of this order’s deliveries');
        deliveredFileId = options.deliveredFileId;
      }
    }
    if (toStatus === 'approved') {
      assertCanApprove(
        { price: current.price, deliveryDate: current.deliveryDate },
        {
          ...(options.seenPrice === undefined ? {} : { price: options.seenPrice }),
          ...(options.seenDeliveryDate === undefined
            ? {}
            : { deliveryDate: options.seenDeliveryDate }),
        },
      );
      if (options.actor.actor.kind !== 'client') {
        note = recordedApprovalNote(options.note);
      }
    }

    const now = new Date().toISOString();
    if (toStatus === 'approved') drawPlanForApproval(db, current, now, options.actor);
    if (toStatus === 'cancelled') releasePlanForCancel(db, orderId, now, options.actor);
    db.prepare(
      'UPDATE translation_order SET status = ?, updated_at = ? WHERE id = ?',
    ).run(toStatus, now, orderId);
    insertOrderEvent(db, {
      orderId,
      fromStatus: current.status,
      toStatus,
      note,
      createdAt: now,
      actor: options.actor,
      deliveredFileId,
    });

    return getOrder(db, orderId)!;
  })();
}

export interface PriceOrderOptions extends OrderWriteOptions {
  /**
   * The admin's confirmed word count of each source file, by file id, for an
   * order a per-file minimum applies to (portal-v0-spec.md §4b). It must name
   * every source file of the order and no other, and sum to `wordCount`.
   * Omitted, any per-file counts the order already holds are cleared.
   */
  readonly fileWordCounts?: ReadonlyMap<number, number>;
  /**
   * The admin's confirmed words per match band for each requested target language (issue #159,
   * spec §4c). Each target's bands must add up to `wordCount`, and it cannot come with
   * `fileWordCounts`. Omitted, any band counts the order holds are cleared.
   */
  readonly bandWords?: BandWordCounts;
  /**
   * The day the admin commits to, `YYYY-MM-DD` (issue #160, spec §2b). A pricing states every
   * term: left out or `null`, the order has no delivery date after it.
   */
  readonly deliveryDate?: string | null;
  /**
   * The rush surcharge `price` includes, in percent. The caller computed `price` with it
   * (`priceWithRush`); this records which percentage that was. Left out or `null`, the order
   * is not rush after this write.
   */
  readonly rushPercent?: number | null;
  /**
   * What the client's plan covers of this order, per target (issue #220, spec §10), when `price`
   * was computed from a plan (`priceOrderUnderPlan`). Stored with the price for the approval to
   * check; left out, any the order held is cleared. It cannot come with `bandWords`.
   */
  readonly planQuote?: OrderPlanQuote;
}

/**
 * Sets the authoritative word count and, with it, the priced total, and
 * records who did (`order.priced`, audit-spec.md §2.6) in the same
 * transaction. Pricing again with the same count, price and per-file counts
 * changes nothing and records nothing (§2.4). Otherwise `assertCanPrice`
 * decides whether the order may be priced in its status, and throws
 * `OrderPricingError` if not (portal-v0-spec.md §3).
 *
 * With `options.fileWordCounts` the counts are stored on the source files in
 * the same transaction and in `order.priced`'s detail, and `wordCount` is their
 * sum: the actual words, not the billed ones (§4b). Without it, any counts the
 * order already holds are cleared, so none can contradict the new total.
 *
 * The delivery date and the rush percentage are terms of the same write (issue
 * #160, spec §2b): stored with the price, logged in the same `order.priced`
 * whenever the order has or had either, and bound by the same rule, so neither
 * moves once the order is approved.
 *
 * @throws RangeError for a count that is not a non-negative integer, counts
 *   that miss a file of the order or name another order's, a total that is
 *   not their sum, a delivery date that is not a calendar date, or a rush
 *   percentage out of range.
 */
export function setWordCountAndPrice(
  db: Database.Database,
  orderId: number,
  wordCount: number,
  price: number,
  options: PriceOrderOptions,
): TranslationOrder {
  const deliveryDate = options.deliveryDate ?? null;
  if (deliveryDate !== null && !isCalendarDate(deliveryDate)) {
    throw new RangeError(
      `a delivery date must be a calendar date (YYYY-MM-DD), got ${deliveryDate}`,
    );
  }
  const rushPercent = options.rushPercent ?? null;
  if (rushPercent !== null && !isRushPercent(rushPercent)) {
    throw new RangeError(
      `a rush surcharge must be a whole percentage from 1 to ${RUSH_PERCENT_MAX}, got ${rushPercent}`,
    );
  }
  return db.transaction((): TranslationOrder => {
    const current = getOrder(db, orderId);
    if (!current) {
      throw new Error(`order ${orderId} not found`);
    }
    const files = listSourceFiles(db, orderId);
    const counts = options.fileWordCounts;
    const bands = options.bandWords ? sortedBands(options.bandWords) : null;
    const planQuote = options.planQuote ?? null;
    if (bands && planQuote) {
      throw new RangeError(
        'an order on a plan is priced from the plan, not by match band',
      );
    }
    const previousPlan = getOrderPlanQuote(db, orderId, current.tgtLangs);
    const samePlan = JSON.stringify(previousPlan) === JSON.stringify(planQuote);
    if (bands) {
      if (counts) {
        throw new RangeError('an order is priced by match band or per file, not both');
      }
      assertBandWords(current.tgtLangs, bands, wordCount);
    }
    const previousBands = getOrderBandWords(db, orderId);
    const sameBands = JSON.stringify(previousBands) === JSON.stringify(bands);
    if (counts) {
      assertFileCounts(
        files.map((f) => f.id),
        counts,
        wordCount,
      );
    }
    const sameCounts = files.every(
      (f) => f.confirmedWordCount === (counts ? (counts.get(f.id) ?? null) : null),
    );
    if (
      current.wordCount === wordCount &&
      current.price === price &&
      sameCounts &&
      sameBands &&
      samePlan &&
      current.deliveryDate === deliveryDate &&
      current.rushPercent === rushPercent
    ) {
      return current;
    }
    assertCanPrice(current.status, current.price);

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE translation_order
          SET word_count = ?, price = ?, delivery_date = ?, rush_percent = ?, updated_at = ?
        WHERE id = ?`,
    ).run(wordCount, price, deliveryDate, rushPercent, now, orderId);
    const setConfirmed = db.prepare(
      'UPDATE source_file SET confirmed_word_count = ? WHERE id = ? AND order_id = ?',
    );
    for (const file of files) {
      setConfirmed.run(counts ? (counts.get(file.id) ?? null) : null, file.id, orderId);
    }
    replaceOrderPlanQuote(db, orderId, planQuote);
    db.prepare('DELETE FROM order_band_words WHERE order_id = ?').run(orderId);
    if (bands) {
      const insert = db.prepare(
        'INSERT INTO order_band_words (order_id, tgt_lang, band, words) VALUES (?, ?, ?, ?)',
      );
      for (const [tgtLang, words] of Object.entries(bands.byTarget)) {
        const entries = Object.entries(words);
        // A target of no words keeps one empty row, or it would read back as not priced by band.
        if (entries.length === 0) insert.run(orderId, tgtLang, 'no_match', 0);
        for (const [band, n] of entries) insert.run(orderId, tgtLang, band, n);
      }
    }
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'order.priced',
      subjectType: 'translation_order',
      subjectId: String(orderId),
      detail: {
        word_count: wordCount,
        price,
        ...(counts
          ? { files: Object.fromEntries(files.map((f) => [f.id, counts.get(f.id)!])) }
          : {}),
        // Each term is named when the order has or had it, so removing one is on the record
        // as null; an order that never had either is logged as it was before #160.
        ...(deliveryDate !== null || current.deliveryDate !== null
          ? { delivery_date: deliveryDate }
          : {}),
        ...(rushPercent !== null || current.rushPercent !== null
          ? { rush_percent: rushPercent }
          : {}),
        // The words per band, named when the order is or was priced by band (issue #159): counts
        // and band names only, never a sentence.
        ...(bands !== null || previousBands !== null
          ? { bands: bands?.byTarget ?? null }
          : {}),
        // What a plan covers, named when the order is or was priced with one (issue #220): the
        // plan's id and words per target, never a name.
        ...(planQuote !== null || previousPlan !== null
          ? {
              plan: planQuote && {
                plan_id: planQuote.planId,
                covered: Object.fromEntries(
                  planQuote.lines.map((l) => [l.tgtLang, l.covered]),
                ),
              },
            }
          : {}),
      },
    });
    enqueuePortalWebhook(db, {
      type: 'order.priced',
      at: now,
      orderId,
      from: null,
      to: current.status,
    });
    return getOrder(db, orderId)!;
  })();
}

/**
 * The checks on a per-file confirmation that no route may skip: whole
 * non-negative numbers, exactly the order's files, and a total that is their sum.
 */
/**
 * Band counts in one shape: targets in code-unit order, bands best first, bands of no words left out.
 *
 * @throws RangeError for an unknown band or a count that is not a non-negative whole number.
 */
function sortedBands(counts: BandWordCounts): BandWordCounts {
  const byTarget: Record<string, Partial<Record<PriceBand, number>>> = {};
  for (const tgtLang of Object.keys(counts.byTarget).sort()) {
    const given = counts.byTarget[tgtLang]!;
    for (const [band, n] of Object.entries(given)) {
      if (!isPriceBand(band)) throw new RangeError(`no such band: ${band}`);
      if (!Number.isSafeInteger(n) || n! < 0) {
        throw new RangeError(
          `the words of band ${band} for ${tgtLang} must be a non-negative whole number, got ${n}`,
        );
      }
    }
    const words: Partial<Record<PriceBand, number>> = {};
    for (const band of PRICE_BANDS) {
      if ((given[band] ?? 0) > 0) words[band] = given[band]!;
    }
    byTarget[tgtLang] = words;
  }
  return { byTarget };
}

/**
 * Checks that the bands name every target of the order and no other, and that each target's bands
 * split the order's words: the bands share the words out, they never change how many there are.
 */
function assertBandWords(
  tgtLangs: readonly string[],
  bands: BandWordCounts,
  wordCount: number,
): void {
  const given = Object.keys(bands.byTarget);
  if (given.length !== tgtLangs.length || tgtLangs.some((t) => !(t in bands.byTarget))) {
    throw new RangeError(
      "the words per band must name every target language of the order, and only the order's own",
    );
  }
  for (const [tgtLang, words] of Object.entries(bands.byTarget)) {
    const total = bandWordsTotal(words);
    if (total !== wordCount) {
      throw new RangeError(
        `the bands for ${tgtLang} add up to ${total} words, not the order's ${wordCount}`,
      );
    }
  }
}

/**
 * The words per band the order was priced with (issue #159, spec §4c), or `null` for an order
 * priced on its total or per file. Targets in code-unit order, bands best first.
 */
export function getOrderBandWords(
  db: Database.Database,
  orderId: number,
): BandWordCounts | null {
  const rows = db
    .prepare('SELECT tgt_lang, band, words FROM order_band_words WHERE order_id = ?')
    .all(orderId) as Array<{ tgt_lang: string; band: PriceBand; words: number }>;
  if (rows.length === 0) return null;
  const raw: Record<string, Partial<Record<PriceBand, number>>> = {};
  for (const row of rows) (raw[row.tgt_lang] ??= {})[row.band] = row.words;
  return sortedBands({ byTarget: raw });
}

function assertFileCounts(
  fileIds: readonly number[],
  counts: ReadonlyMap<number, number>,
  wordCount: number,
): void {
  let sum = 0;
  for (const [id, count] of counts) {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new RangeError(
        `the confirmed count of file ${id} must be a non-negative whole number, got ${count}`,
      );
    }
    sum += count;
  }
  const known = new Set(fileIds);
  if (counts.size !== known.size || [...counts.keys()].some((id) => !known.has(id))) {
    throw new RangeError(
      "the confirmed counts must name every source file of the order, and only the order's own",
    );
  }
  if (sum !== wordCount) {
    throw new RangeError(
      `the order's word count ${wordCount} is not the sum of its files' confirmed counts, ${sum}`,
    );
  }
}

/**
 * Sets or clears the translator's own due date on an order and records `order.due_set` in the same
 * transaction (issue #179, solo-translator-spec.md D4). Any status may carry one: a date is
 * planning, not a transition. Setting the date the order already has changes and records nothing.
 *
 * @param dueAt - A calendar day, `YYYY-MM-DD`, or `null` to clear it.
 * @returns The order as stored.
 * @throws RangeError if `dueAt` is not a calendar date.
 * @throws Error if the order does not exist.
 */
export function setOrderDue(
  db: Database.Database,
  orderId: number,
  dueAt: string | null,
  options: OrderWriteOptions,
): TranslationOrder {
  if (dueAt !== null && !isCalendarDate(dueAt)) {
    throw new RangeError(`a due date must be a calendar date (YYYY-MM-DD), got ${dueAt}`);
  }
  return db.transaction((): TranslationOrder => {
    const current = getOrder(db, orderId);
    if (!current) {
      throw new Error(`order ${orderId} not found`);
    }
    if (current.dueAt === dueAt) return current;
    // `updated_at` is left alone: the client reads it, and a planning date is not theirs to see
    // move (spec D4).
    db.prepare('UPDATE translation_order SET due_at = ? WHERE id = ?').run(
      dueAt,
      orderId,
    );
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'order.due_set',
      subjectType: 'translation_order',
      subjectId: String(orderId),
      detail: { due_at: dueAt },
    });
    return getOrder(db, orderId)!;
  })();
}

export function listOrderEvents(db: Database.Database, orderId: number): OrderEvent[] {
  const rows = db
    .prepare('SELECT * FROM order_event WHERE order_id = ? ORDER BY id')
    .all(orderId) as Array<{
    id: number;
    order_id: number;
    from_status: OrderStatus | null;
    to_status: OrderStatus;
    note: string | null;
    created_at: string;
    actor: string;
    actor_label: string | null;
    delivered_file_id: number | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    orderId: r.order_id,
    fromStatus: r.from_status,
    toStatus: r.to_status,
    note: r.note,
    createdAt: r.created_at,
    actor: r.actor,
    actorLabel: r.actor_label,
    deliveredFileId: r.delivered_file_id,
  }));
}
