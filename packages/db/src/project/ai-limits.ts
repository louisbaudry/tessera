/**
 * A project's AI spend limit (issue #150, `planning/translation-engine-spec.md` D43): the
 * most its drafts may use, per unit, over the project's whole life.
 *
 * Absence-based, like `fuzzy_setting`: no row is no limit, so a project nobody limited is
 * unchanged. One row per unit, because tokens and characters are never added (D42). A
 * change is one `project.setting_changed` in the project's log, in the transaction that
 * writes it.
 *
 * What a limit is compared with is a sum over `ai_usage`, read each time it is asked: a
 * stored running total would be a second copy of what the rows already say, and two runs
 * at once would each miss the other's spend. Units only, never a price (`core/draft/usage.ts`).
 */

import {
  AI_SPEND_LIMIT_MAX,
  AI_USAGE_UNITS,
  isAiSpendLimit,
  spendLimitReached,
  type AiUsageUnit,
  type AuditActor,
} from '@cat-tool/core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';

/** The `key` of the `project.setting_changed` a change to `unit`'s limit logs. */
export function aiSpendLimitSetting(unit: AiUsageUnit): string {
  return `ai_spend_limit.${unit}`;
}

/** What a refused limit says, here and in the route that sets one. */
export const AI_SPEND_LIMIT_MESSAGE = `a spend limit must be a whole number from 1 to ${AI_SPEND_LIMIT_MAX}, or none`;

export class AiSpendLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiSpendLimitError';
  }
}

/** The project's limit in `unit`, or null when it has none. */
export function getAiSpendLimit(db: Database.Database, unit: AiUsageUnit): number | null {
  const row = db
    .prepare('SELECT limit_units FROM ai_spend_limit WHERE unit = ?')
    .get(unit) as { limit_units: number } | undefined;
  return row?.limit_units ?? null;
}

/**
 * What the project's replies cost so far in `unit`: input and output together, every
 * engine, model and outcome (a refused or dropped reply was paid for, D42). 0 for a
 * project nothing was drafted in. A scan of the project's `ai_usage` rows: a sum has to
 * read them, and it is read once before a network call, never per row of anything.
 */
export function aiUnitsSpent(db: Database.Database, unit: AiUsageUnit): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(input_units + output_units), 0) AS spent
         FROM ai_usage WHERE unit = ?`,
    )
    .get(unit) as { spent: number };
  return row.spent;
}

/** One unit's limit and what was spent against it. */
export interface AiSpendUnitState {
  /** The limit, or null for none. */
  readonly limit: number | null;
  /** Units spent so far (`aiUnitsSpent`). */
  readonly spent: number;
  /**
   * Whether the limit is reached (`spendLimitReached`), so a screen words itself from
   * the rule the draft run applies and never compares the two numbers itself.
   */
  readonly reached: boolean;
}

/** Every unit's limit and spend: what the owner's screen shows for a project. */
export type AiSpendState = Readonly<Record<AiUsageUnit, AiSpendUnitState>>;

/** The project's limit and spend in each unit. */
export function readAiSpendState(db: Database.Database): AiSpendState {
  const state = {} as Record<AiUsageUnit, AiSpendUnitState>;
  for (const unit of AI_USAGE_UNITS) {
    const limit = getAiSpendLimit(db, unit);
    const spent = aiUnitsSpent(db, unit);
    state[unit] = { limit, spent, reached: spendLimitReached(spent, limit) };
  }
  return state;
}

/**
 * Sets the project's limit in `unit`, or removes it with `null`. Logs the change with the
 * limit before and after; a change that changes nothing writes and logs nothing. A limit
 * below what is already spent is allowed: it stops the next send.
 *
 * @returns The limit now in force.
 * @throws {AiSpendLimitError} for anything but a positive whole number or null.
 */
export function setAiSpendLimit(
  db: Database.Database,
  unit: AiUsageUnit,
  limit: number | null,
  actor: AuditActor,
): number | null {
  if (limit !== null && !isAiSpendLimit(limit)) {
    throw new AiSpendLimitError(AI_SPEND_LIMIT_MESSAGE);
  }
  return db.transaction((): number | null => {
    const from = getAiSpendLimit(db, unit);
    if (limit === from) return from;
    if (limit === null) db.prepare('DELETE FROM ai_spend_limit WHERE unit = ?').run(unit);
    else {
      db.prepare(
        `INSERT INTO ai_spend_limit (unit, limit_units) VALUES (@unit, @limit)
         ON CONFLICT (unit) DO UPDATE SET limit_units = @limit`,
      ).run({ unit, limit });
    }
    appendAuditEvent(db, {
      actor,
      action: 'project.setting_changed',
      subjectType: 'project',
      subjectId: null,
      detail: { key: aiSpendLimitSetting(unit), from, to: limit },
    });
    return limit;
  })();
}
