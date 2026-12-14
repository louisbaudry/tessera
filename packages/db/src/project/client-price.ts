/**
 * What the client pays for a project (issue #154, `vendor-spec.md`'s #154 note): an amount and a
 * currency an admin types, so the margin report can set it against the pay that locked at delivery.
 *
 * Absence-based, like `portal_client_setting`: no row is "no price". The CAT server never reads the
 * portal's own file, so this is the admin's word for the price, never checked against an order. The
 * amount is integer micros (millionths of the currency unit), like a rate, so no float holds money.
 * A change is one `project.setting_changed` in the project's log, in the transaction that writes it;
 * a price is the tenant's own business figure, not a person's, so it may sit in the hashed detail.
 */

import { isCurrencyCode, type AuditActor } from '@cat-tool/core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';

/** The `key` of the `project.setting_changed` a change here logs. */
export const CLIENT_PRICE_SETTING = 'client_price';

/**
 * A client's price for a project: integer micros of an ISO 4217 currency. A type, not an interface,
 * so it can be written into an audit detail as JSON.
 */
export type ClientPrice = {
  readonly amountMicros: number;
  readonly currency: string;
};

export class ClientPriceSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClientPriceSettingError';
  }
}

/** The project's client price, or null when none was typed. */
export function getClientPrice(db: Database.Database): ClientPrice | null {
  const row = db
    .prepare('SELECT amount_micros, currency FROM client_price_setting WHERE id = 1')
    .get() as { amount_micros: number; currency: string } | undefined;
  return row === undefined
    ? null
    : { amountMicros: row.amount_micros, currency: row.currency };
}

const same = (a: ClientPrice | null, b: ClientPrice | null): boolean =>
  a === null || b === null
    ? a === b
    : a.amountMicros === b.amountMicros && a.currency === b.currency;

/**
 * Sets the client price, or clears it with `null`, and logs the change from and to (a no-op writes
 * nothing and logs nothing).
 *
 * @param price - A whole, non-negative number of micros and an ISO 4217 code, or null for none.
 * @returns The price now stored.
 * @throws ClientPriceSettingError for an amount that is not a safe whole number of 0 or more, or a
 *   code that is not ISO 4217's.
 */
export function setClientPrice(
  db: Database.Database,
  price: ClientPrice | null,
  actor: AuditActor,
): ClientPrice | null {
  if (price !== null) {
    if (!Number.isSafeInteger(price.amountMicros) || price.amountMicros < 0) {
      throw new ClientPriceSettingError('a price is a whole number of micros, 0 or more');
    }
    if (!isCurrencyCode(price.currency)) {
      throw new ClientPriceSettingError('a currency is an ISO 4217 code, such as EUR');
    }
  }
  return db.transaction((): ClientPrice | null => {
    const from = getClientPrice(db);
    if (price === null) db.prepare('DELETE FROM client_price_setting WHERE id = 1').run();
    else {
      db.prepare(
        `INSERT INTO client_price_setting (id, amount_micros, currency)
         VALUES (1, @amountMicros, @currency)
         ON CONFLICT (id) DO UPDATE SET amount_micros = @amountMicros, currency = @currency`,
      ).run({ amountMicros: price.amountMicros, currency: price.currency });
    }
    const to = getClientPrice(db);
    if (!same(from, to)) {
      appendAuditEvent(db, {
        actor,
        action: 'project.setting_changed',
        subjectType: 'project',
        subjectId: null,
        detail: { key: CLIENT_PRICE_SETTING, from, to },
      });
    }
    return to;
  })();
}
