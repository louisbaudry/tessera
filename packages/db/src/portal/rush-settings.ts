/**
 * The portal's default rush percentage (issue #160, `planning/portal-v0-spec.md` §2b): what the
 * admin's pricing form is pre-filled with when an order is marked rush.
 *
 * Absence-based, one row at most: no row is no default, and the admin types a percentage each
 * time. It is only a default. The percentage an order was priced with is stored on the order
 * (`translation_order.rush_percent`) and logged in `order.priced`, so changing this never moves a
 * price already quoted. Not audited, like the rates: it is configuration, not a write about an
 * order.
 */

import { isRushPercent, RUSH_PERCENT_MAX } from '@cat-tool/portal-core';
import type Database from 'better-sqlite3';

/** What a refused default says, here and in the route that sets one. */
export const RUSH_PERCENT_MESSAGE = `a rush surcharge must be a whole percentage from 1 to ${RUSH_PERCENT_MAX}, or none`;

export class RushSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RushSettingError';
  }
}

/** The portal's default rush percentage, or `null` when none is set. */
export function getDefaultRushPercent(db: Database.Database): number | null {
  const row = db
    .prepare('SELECT default_percent FROM rush_setting WHERE id = 1')
    .get() as { default_percent: number } | undefined;
  return row?.default_percent ?? null;
}

/**
 * Sets the portal's default rush percentage, or removes it with `null`.
 *
 * @returns The default now in force.
 * @throws {RushSettingError} for anything but a whole percentage in range or `null`.
 */
export function setDefaultRushPercent(
  db: Database.Database,
  percent: number | null,
): number | null {
  if (percent === null) {
    db.prepare('DELETE FROM rush_setting WHERE id = 1').run();
    return null;
  }
  if (!isRushPercent(percent)) throw new RushSettingError(RUSH_PERCENT_MESSAGE);
  db.prepare(
    `INSERT INTO rush_setting (id, default_percent) VALUES (1, @percent)
     ON CONFLICT (id) DO UPDATE SET default_percent = @percent`,
  ).run({ percent });
  return percent;
}
