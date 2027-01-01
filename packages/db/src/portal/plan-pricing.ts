/**
 * Pricing an order under a client plan (issue #220, `planning/portal-v0-spec.md` §10).
 *
 * Apart from `plans.ts` because it is the one place that joins a plan to an order's pricing, and
 * `orders.ts` already calls into `plans.ts` for the draw at approval.
 */

import type { AuditActor } from '@cat-tool/core';
import {
  billableWords,
  FileWordCountsRequiredError,
  needsFileWordCounts,
  planPrice,
  type PlanLineWords,
  type PlanPrice,
} from '@cat-tool/portal-core';
import type Database from 'better-sqlite3';

import { listSourceFiles } from './files.js';
import { getOrder, setWordCountAndPrice, type TranslationOrder } from './orders.js';
import { readPlanCoverage, type ClientPlan } from './plans.js';
import { listRatesForClient } from './rates.js';

/** What pricing an order under its client's plan gave. */
export interface PlanPricedOrder {
  readonly order: TranslationOrder;
  readonly plan: ClientPlan;
  readonly price: PlanPrice;
}

/**
 * Prices an order from the plan its client has in force now, or returns `null` when it has none
 * (spec §10, Louis 2027-01-01). Each target's plan words are the confirmed total, or where that
 * pair's rate has a per-file minimum the billed words under it (`billableWords`), which need a
 * count per file; a pair with no rate is still covered. The plan covers what its balance allows, the
 * price is `planPrice`'s (overage plus rush), and the coverage is stored with the price through
 * `setWordCountAndPrice`, in one transaction, for the approval to check.
 *
 * @throws FileWordCountsRequiredError for a pair with a per-file minimum and no count per file.
 * @throws whatever `setWordCountAndPrice` throws, with nothing written.
 */
export function priceOrderUnderPlan(
  db: Database.Database,
  orderId: number,
  input: {
    readonly wordCount: number;
    readonly fileWordCounts?: ReadonlyMap<number, number>;
    readonly deliveryDate?: string | null;
    readonly rushPercent?: number | null;
    readonly actor: AuditActor;
  },
): PlanPricedOrder | null {
  return db.transaction((): PlanPricedOrder | null => {
    const order = getOrder(db, orderId);
    if (!order) throw new Error(`order ${orderId} not found`);
    const rates = listRatesForClient(db, order.clientId);
    const files = listSourceFiles(db, orderId);
    const lines: PlanLineWords[] = order.tgtLangs.map((tgtLang) => {
      const rate = rates.find(
        (r) => r.srcLang === order.srcLang && r.tgtLang === tgtLang,
      );
      if (!rate || !needsFileWordCounts(rate)) return { tgtLang, words: input.wordCount };
      const counts = input.fileWordCounts;
      if (!counts) throw new FileWordCountsRequiredError(order.srcLang, tgtLang);
      return {
        tgtLang,
        words: billableWords(
          rate,
          files.map((f) => counts.get(f.id)!),
        ),
      };
    });
    const coverage = readPlanCoverage(db, order.clientId, lines);
    if (!coverage) return null;
    const rushPercent = input.rushPercent ?? null;
    const price = planPrice(coverage.plan, coverage.lines, rushPercent);
    const updated = setWordCountAndPrice(db, orderId, input.wordCount, price.total, {
      actor: input.actor,
      ...(input.fileWordCounts ? { fileWordCounts: input.fileWordCounts } : {}),
      deliveryDate: input.deliveryDate ?? null,
      rushPercent,
      planQuote: { planId: coverage.plan.id, lines: coverage.lines },
    });
    return { order: updated, plan: coverage.plan, price };
  })();
}
