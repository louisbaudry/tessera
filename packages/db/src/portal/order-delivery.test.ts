/**
 * A delivery date and a rush surcharge on an order (issue #160, `planning/portal-v0-spec.md` §2b):
 * the client's requested date kept from the order form, the admin's delivery date and rush
 * percentage written with the price and settled with it, an approval held to the date it saw,
 * and the portal's default rush percentage.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { OrderPricingError, RUSH_PERCENT_MAX } from '@cat-tool/portal-core';
import type { AuditActor } from '@cat-tool/core';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openAndMigrate } from '../migrate.js';
import {
  createClient,
  createOrder,
  getDefaultRushPercent,
  getOrder,
  openPortalDb,
  RushSettingError,
  setDefaultRushPercent,
  setStatus,
  setWordCountAndPrice,
} from './index.js';
import { PORTAL_APPLICATION_ID, PORTAL_MIGRATIONS } from './schema.js';

const ADMIN: AuditActor = { actor: { kind: 'admin', id: 1 }, label: 'admin@example.com' };

let dir: string;
let db: Database.Database;
let clientId: number;
let CLIENT: AuditActor;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-delivery-'));
  db = openPortalDb(join(dir, 'portal.sqlite'));
  clientId = createClient(db, 'Client A', 'a@client.example', 'tok-a').id;
  CLIENT = { actor: { kind: 'client', id: clientId }, label: null };
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const anOrder = (requestedDate?: string | null) =>
  createOrder(
    db,
    {
      clientId,
      srcLang: 'en',
      tgtLangs: ['de'],
      ...(requestedDate === undefined ? {} : { requestedDate }),
    },
    { actor: CLIENT },
  );
const priced = () =>
  (
    db
      .prepare("SELECT detail FROM audit_event WHERE action = 'order.priced' ORDER BY id")
      .all() as Array<{ detail: string }>
  ).map((r) => JSON.parse(r.detail) as unknown);

describe('the date a client asks for', () => {
  it('is kept from the order form, and is none when the client gave none', () => {
    expect(anOrder('2026-12-20').requestedDate).toBe('2026-12-20');
    expect(anOrder().requestedDate).toBeNull();
    expect(anOrder(null).requestedDate).toBeNull();
  });

  it('must be a calendar day, and a refused order is not stored', () => {
    for (const bad of ['20/12/2026', '2026-13-01', 'soon', '']) {
      expect(() => anOrder(bad), bad).toThrow(RangeError);
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_order').get()).toEqual({
      n: 0,
    });
  });

  it('starts an order with no delivery date and no rush', () => {
    const order = anOrder('2026-12-20');
    expect(order.deliveryDate).toBeNull();
    expect(order.rushPercent).toBeNull();
    expect(getOrder(db, order.id)).toMatchObject({
      requestedDate: '2026-12-20',
      deliveryDate: null,
      rushPercent: null,
    });
  });
});

describe('pricing with a delivery date and a rush surcharge', () => {
  it('stores both with the price and logs them in the one order.priced', () => {
    const order = anOrder('2026-12-20');
    const after = setWordCountAndPrice(db, order.id, 1000, 125, {
      actor: ADMIN,
      deliveryDate: '2026-12-22',
      rushPercent: 25,
    });
    expect(after).toMatchObject({
      price: 125,
      deliveryDate: '2026-12-22',
      rushPercent: 25,
      // What the client asked for is not the admin's to change.
      requestedDate: '2026-12-20',
    });
    expect(priced()).toEqual([
      { word_count: 1000, price: 125, delivery_date: '2026-12-22', rush_percent: 25 },
    ]);
  });

  it('writes and logs nothing when nothing changed, the date and rush included', () => {
    const order = anOrder();
    const terms = { actor: ADMIN, deliveryDate: '2026-12-22', rushPercent: 25 };
    setWordCountAndPrice(db, order.id, 1000, 125, terms);
    setWordCountAndPrice(db, order.id, 1000, 125, terms);
    expect(priced()).toHaveLength(1);
  });

  it('treats a new date alone as a change while the order is still submitted', () => {
    const order = anOrder();
    setWordCountAndPrice(db, order.id, 1000, 100, {
      actor: ADMIN,
      deliveryDate: '2026-12-22',
    });
    setWordCountAndPrice(db, order.id, 1000, 100, {
      actor: ADMIN,
      deliveryDate: '2026-12-24',
    });
    expect(getOrder(db, order.id)!.deliveryDate).toBe('2026-12-24');
    expect(priced()).toEqual([
      { word_count: 1000, price: 100, delivery_date: '2026-12-22' },
      { word_count: 1000, price: 100, delivery_date: '2026-12-24' },
    ]);
  });

  it('states every term each time: a pricing that names no date or rush clears them, and says so', () => {
    const order = anOrder();
    setWordCountAndPrice(db, order.id, 1000, 125, {
      actor: ADMIN,
      deliveryDate: '2026-12-22',
      rushPercent: 25,
    });
    const after = setWordCountAndPrice(db, order.id, 1000, 100, { actor: ADMIN });
    expect(after).toMatchObject({ price: 100, deliveryDate: null, rushPercent: null });
    // A cleared term is logged as null, so the log shows it went away.
    expect(priced().at(-1)).toEqual({
      word_count: 1000,
      price: 100,
      delivery_date: null,
      rush_percent: null,
    });
  });

  it('logs a plain pricing exactly as before', () => {
    const order = anOrder();
    setWordCountAndPrice(db, order.id, 1000, 100, { actor: ADMIN });
    expect(priced()).toEqual([{ word_count: 1000, price: 100 }]);
  });

  it('refuses a date or a percentage that is not one, and stores nothing', () => {
    const order = anOrder();
    for (const deliveryDate of ['22/12/2026', '2026-02-30', 'soon']) {
      expect(
        () =>
          setWordCountAndPrice(db, order.id, 1000, 100, { actor: ADMIN, deliveryDate }),
        deliveryDate,
      ).toThrow(RangeError);
    }
    for (const rushPercent of [0, -5, 12.5, RUSH_PERCENT_MAX + 1]) {
      expect(
        () =>
          setWordCountAndPrice(db, order.id, 1000, 100, { actor: ADMIN, rushPercent }),
        String(rushPercent),
      ).toThrow(RangeError);
    }
    expect(getOrder(db, order.id)).toMatchObject({ price: null, deliveryDate: null });
    expect(priced()).toEqual([]);
  });

  it('settles the date with the price: it cannot move once the client approved', () => {
    const order = anOrder();
    setWordCountAndPrice(db, order.id, 1000, 100, {
      actor: ADMIN,
      deliveryDate: '2026-12-22',
    });
    setStatus(db, order.id, 'approved', {
      actor: CLIENT,
      seenPrice: 100,
      seenDeliveryDate: '2026-12-22',
    });
    expect(() =>
      setWordCountAndPrice(db, order.id, 1000, 100, {
        actor: ADMIN,
        deliveryDate: '2026-12-31',
      }),
    ).toThrow(OrderPricingError);
    expect(getOrder(db, order.id)!.deliveryDate).toBe('2026-12-22');
    expect(priced()).toHaveLength(1);
  });
});

describe('approving a price and a date', () => {
  const dated = () => {
    const order = anOrder();
    setWordCountAndPrice(db, order.id, 1000, 100, {
      actor: ADMIN,
      deliveryDate: '2026-12-22',
    });
    return order;
  };

  it('records the approval when the price and the date are the ones shown', () => {
    const order = dated();
    expect(
      setStatus(db, order.id, 'approved', {
        actor: CLIENT,
        seenPrice: 100,
        seenDeliveryDate: '2026-12-22',
      }).status,
    ).toBe('approved');
  });

  it('refuses when the date moved, or when the page showed none, and stays submitted', () => {
    const order = dated();
    for (const seen of [
      { seenPrice: 100, seenDeliveryDate: '2026-12-20' },
      { seenPrice: 100, seenDeliveryDate: null },
      { seenPrice: 100 },
    ]) {
      expect(() =>
        setStatus(db, order.id, 'approved', { actor: CLIENT, ...seen }),
      ).toThrow(OrderPricingError);
    }
    expect(getOrder(db, order.id)!.status).toBe('submitted');
  });

  it('refuses a date shown for an order that has none any more', () => {
    const order = anOrder();
    setWordCountAndPrice(db, order.id, 1000, 100, { actor: ADMIN });
    expect(() =>
      setStatus(db, order.id, 'approved', {
        actor: CLIENT,
        seenPrice: 100,
        seenDeliveryDate: '2026-12-22',
      }),
    ).toThrow(OrderPricingError);
    // With no date on either side it is the approval it always was.
    expect(
      setStatus(db, order.id, 'approved', { actor: CLIENT, seenPrice: 100 }).status,
    ).toBe('approved');
  });
});

describe('the portal’s default rush percentage', () => {
  it('is none until set, then set, changed and removed', () => {
    expect(getDefaultRushPercent(db)).toBeNull();
    expect(setDefaultRushPercent(db, 25)).toBe(25);
    expect(getDefaultRushPercent(db)).toBe(25);
    expect(setDefaultRushPercent(db, 50)).toBe(50);
    expect(setDefaultRushPercent(db, null)).toBeNull();
    expect(getDefaultRushPercent(db)).toBeNull();
  });

  it('refuses what is not a whole percentage, and keeps what it had', () => {
    setDefaultRushPercent(db, 25);
    for (const bad of [0, -1, 12.5, RUSH_PERCENT_MAX + 1, NaN]) {
      expect(() => setDefaultRushPercent(db, bad), String(bad)).toThrow(RushSettingError);
    }
    expect(getDefaultRushPercent(db)).toBe(25);
  });

  it('never moves an order already priced with another percentage', () => {
    const order = anOrder();
    setDefaultRushPercent(db, 25);
    setWordCountAndPrice(db, order.id, 1000, 125, { actor: ADMIN, rushPercent: 25 });
    setDefaultRushPercent(db, 50);
    expect(getOrder(db, order.id)).toMatchObject({ price: 125, rushPercent: 25 });
  });
});

describe('portal v15', () => {
  it('holds the rush range its migration wrote, which is the constant’s', () => {
    // The CHECK is a frozen literal (BETWEEN 1 AND 300): this is what ties it to RUSH_PERCENT_MAX.
    const order = anOrder();
    const write = (percent: number) => () =>
      db
        .prepare('UPDATE translation_order SET rush_percent = ? WHERE id = ?')
        .run(percent, order.id);
    const setting = (percent: number) => () =>
      db
        .prepare(
          `INSERT INTO rush_setting (id, default_percent) VALUES (1, ?)
           ON CONFLICT (id) DO UPDATE SET default_percent = excluded.default_percent`,
        )
        .run(percent);
    for (const run of [write, setting]) {
      expect(run(1)).not.toThrow();
      expect(run(RUSH_PERCENT_MAX)).not.toThrow();
      expect(run(0)).toThrow(/CHECK/);
      expect(run(RUSH_PERCENT_MAX + 1)).toThrow(/CHECK/);
    }
  });

  it('keeps a v14 file’s orders, with no dates and no rush', () => {
    const path = join(dir, 'v14.sqlite');
    const old = openAndMigrate(path, {
      applicationId: PORTAL_APPLICATION_ID,
      migrations: PORTAL_MIGRATIONS.slice(0, 14),
    });
    old.exec(`
      INSERT INTO client (id, name, email, access_token, created_at)
        VALUES (1, 'Ada', 'ada@example.com', 'tok', '2026-01-01');
      INSERT INTO translation_order
        (id, client_id, src_lang, notes, status, word_count, price, created_at, updated_at)
        VALUES (1, 1, 'en', NULL, 'approved', 1000, 120, '2026-01-01', '2026-01-02');
    `);
    old.close();
    const migrated = openPortalDb(path);
    try {
      expect(getOrder(migrated, 1)).toMatchObject({
        status: 'approved',
        price: 120,
        requestedDate: null,
        deliveryDate: null,
        rushPercent: null,
      });
      expect(getDefaultRushPercent(migrated)).toBeNull();
    } finally {
      migrated.close();
    }
  });
});
