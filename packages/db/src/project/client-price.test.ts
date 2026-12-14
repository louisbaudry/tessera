import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents } from '../audit/events.js';
import {
  CLIENT_PRICE_SETTING,
  ClientPriceSettingError,
  getClientPrice,
  setClientPrice,
} from './client-price.js';
import { openProjectDb } from './index.js';

let dir: string;
const open = (): Database.Database => {
  dir = mkdtempSync(join(tmpdir(), 'cat-client-price-'));
  return openProjectDb(join(dir, 'project.catdb'));
};
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const settingEvents = (db: Database.Database) =>
  listEvents(db, { subjectType: 'project' })
    .filter((e) => e.action === 'project.setting_changed')
    .map(
      (e) =>
        JSON.parse(e.detail as string) as { key: string; from: unknown; to: unknown },
    );

describe("a project's client price", () => {
  it('is none until it is set, so an existing project is unchanged', () => {
    const db = open();
    expect(getClientPrice(db)).toBeNull();
    db.close();
  });

  it('is set, changed and cleared, each change logged from and to', () => {
    const db = open();
    const eur = { amountMicros: 1_250_500_000, currency: 'EUR' };
    expect(setClientPrice(db, eur, TEST_ACTOR)).toEqual(eur);
    expect(getClientPrice(db)).toEqual(eur);
    const usd = { amountMicros: 0, currency: 'USD' };
    expect(setClientPrice(db, usd, TEST_ACTOR)).toEqual(usd);
    expect(setClientPrice(db, null, TEST_ACTOR)).toBeNull();
    expect(settingEvents(db)).toEqual([
      { key: CLIENT_PRICE_SETTING, from: null, to: eur },
      { key: CLIENT_PRICE_SETTING, from: eur, to: usd },
      { key: CLIENT_PRICE_SETTING, from: usd, to: null },
    ]);
    db.close();
  });

  it('logs nothing for a change that changes nothing', () => {
    const db = open();
    const price = { amountMicros: 10_000_000, currency: 'GBP' };
    setClientPrice(db, price, TEST_ACTOR);
    setClientPrice(db, { ...price }, TEST_ACTOR);
    setClientPrice(db, null, TEST_ACTOR);
    setClientPrice(db, null, TEST_ACTOR);
    expect(settingEvents(db)).toHaveLength(2);
    db.close();
  });

  it('refuses an amount that is not whole micros of 0 or more, and a code ISO does not know', () => {
    const db = open();
    for (const amountMicros of [-1, 1.5, Number.NaN, 2 ** 53]) {
      expect(() =>
        setClientPrice(db, { amountMicros, currency: 'EUR' }, TEST_ACTOR),
      ).toThrow(ClientPriceSettingError);
    }
    for (const currency of ['eur', 'EURO', 'XYZ', '']) {
      expect(() => setClientPrice(db, { amountMicros: 1, currency }, TEST_ACTOR)).toThrow(
        ClientPriceSettingError,
      );
    }
    expect(getClientPrice(db)).toBeNull();
    expect(settingEvents(db)).toEqual([]);
    db.close();
  });

  it('is held by the schema too: a lower-case code cannot be written behind the repository', () => {
    const db = open();
    expect(() =>
      db
        .prepare(
          "INSERT INTO client_price_setting (id, amount_micros, currency) VALUES (1, 5, 'eur')",
        )
        .run(),
    ).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO client_price_setting (id, amount_micros, currency) VALUES (1, -5, 'EUR')",
        )
        .run(),
    ).toThrow(/CHECK/);
    db.close();
  });
});
