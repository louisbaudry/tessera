/**
 * A quote by match band against the client's memory (issue #159, `planning/portal-v0-spec.md`
 * §4c): a rate's band percentages, the analysis of an order's uploads against a `.ctm`, and the
 * pricing write that stores the words per band the admin confirmed.
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MAX_COUNT_INFLATED_BYTES, writeDocx, type TmToken } from '@cat-tool/core';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents } from '../audit/events.js';
import { createTm } from '../tm/index.js';
import { writeBack } from '../tm/write.js';
import {
  analyseOrderAgainstMemory,
  ClientResourceError,
  createClient,
  createOrder,
  getOrderBandWords,
  getOrderMemoryAnalysis,
  insertSourceFile,
  listClientRates,
  listRates,
  listRatesForClient,
  openPortalDb,
  removeClientRate,
  setClientRate,
  setRate,
  setWordCountAndPrice,
} from './index.js';

let dir: string;
let db: Database.Database;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-bands-'));
  db = openPortalDb(join(dir, 'portal.sqlite'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const u8 = (s: string) => new TextEncoder().encode(s);
const text = (v: string): TmToken[] => [{ t: 'text', v }];
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

/** A DOCX of one paragraph per entry. */
function docx(...paragraphs: string[]): Uint8Array {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('');
  return writeDocx({
    parts: [
      { name: '[Content_Types].xml', data: u8('<Types/>') },
      {
        name: 'word/document.xml',
        data: u8(`<w:document ${NS}><w:body>${body}</w:body></w:document>`),
      },
    ],
  });
}

const KNOWN = 'The invoice is due within thirty days of delivery.';
const CLOSE = 'Every report is checked twice by a second reviewer before it is sent.';
const NEAR = 'Every report is checked twice by a second reviewer before it is filed.';
const NEW = 'Nothing like this sentence appears anywhere.';

/** A memory holding KNOWN and CLOSE, both into French. */
function memory(): string {
  const p = join(dir, 'client.ctm');
  const tm = createTm(p, { name: 'client', generator: 'test' });
  for (const source of [KNOWN, CLOSE]) {
    writeBack(tm, {
      source: { lang: 'en', tokens: text(source), prevHash: null, nextHash: null },
      target: { lang: 'fr', tokens: text(`fr ${source}`), updatedBy: 'test' },
    });
  }
  tm.close();
  return p;
}

let clients = 0;
function order(tgtLangs: string[], files: Array<[string, number | null]>) {
  clients += 1;
  const client = createClient(
    db,
    `Client ${clients}`,
    `client-${clients}@client.example`,
    `tok-${clients}`,
  );
  const created = createOrder(
    db,
    { clientId: client.id, srcLang: 'en', tgtLangs },
    { actor: TEST_ACTOR },
  );
  const sourceFiles = files.map(([filename, wordCount]) =>
    insertSourceFile(db, {
      orderId: created.id,
      filename,
      contentType: 'application/octet-stream',
      byteSize: 3,
      storagePath: `orders/${created.id}/source/${filename}`,
      wordCount,
    }),
  );
  return { client, order: created, files: sourceFiles };
}

describe('a rate’s band percentages (portal v18)', () => {
  const rate = { srcLang: 'en', tgtLang: 'fr', ratePerWord: 0.2, minimumPrice: 20 };

  it('are saved with the rate and replaced with it whole', () => {
    setRate(db, { ...rate, bandPercents: { exact: 30, fuzzy_95_99: 50 } });
    expect(listRates(db)[0]!.bandPercents).toEqual({ exact: 30, fuzzy_95_99: 50 });
    setRate(db, { ...rate, bandPercents: { fuzzy_85_94: 70 } });
    expect(listRates(db)[0]!.bandPercents).toEqual({ fuzzy_85_94: 70 });
    setRate(db, rate);
    expect(listRates(db)[0]).not.toHaveProperty('bandPercents');
  });

  it('are refused with a per-file minimum, out of range, or on no_match', () => {
    expect(() =>
      setRate(db, { ...rate, minWordsPerFile: 100, bandPercents: { exact: 30 } }),
    ).toThrow(/not both/);
    expect(() => setRate(db, { ...rate, bandPercents: { exact: 101 } })).toThrow(
      RangeError,
    );
    expect(listRates(db)).toEqual([]);
  });

  it('come with a client’s own rate and never from the default', () => {
    const { client } = order(['fr'], []);
    setRate(db, { ...rate, bandPercents: { exact: 30 } });
    setClientRate(db, client.id, { ...rate, ratePerWord: 0.18 });
    expect(listRatesForClient(db, client.id)[0]).not.toHaveProperty('bandPercents');
    setClientRate(db, client.id, {
      ...rate,
      ratePerWord: 0.18,
      bandPercents: { exact: 10 },
    });
    expect(listClientRates(db, client.id)[0]!.bandPercents).toEqual({ exact: 10 });
    expect(removeClientRate(db, client.id, 'en', 'fr')).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM client_rate_band').get()).toEqual({
      n: 0,
    });
    expect(listRatesForClient(db, client.id)[0]!.bandPercents).toEqual({ exact: 30 });
  });
});

describe('analyseOrderAgainstMemory', () => {
  it('puts each sentence’s words in the band the memory gives it, per target', () => {
    const tm = memory();
    const before = sha(tm);
    const { order: o, files } = order(['fr', 'de'], [['a.docx', null]]);
    const analysis = analyseOrderAgainstMemory(db, o.id, tm, o, [
      {
        fileId: files[0]!.id,
        filename: 'a.docx',
        bytes: docx(`${KNOWN} ${NEAR} ${NEW}`),
      },
    ]);
    const fr = analysis.files[0]!.bands!['fr']!;
    expect(fr.exact).toBe(9);
    expect(fr.no_match).toBe(6);
    const fuzzy = Object.entries(fr).filter(([band]) => band.startsWith('fuzzy_'));
    expect(fuzzy).toHaveLength(1);
    expect(fuzzy[0]![1]).toBe(13);
    // The memory holds nothing into German: every word is new there.
    expect(analysis.files[0]!.bands!['de']).toEqual({ no_match: 28 });
    expect(analysis.suggested).toEqual({ byTarget: analysis.files[0]!.bands });
    // Read, never written.
    expect(sha(tm)).toBe(before);
  });

  it('leaves a file it cannot count as not counted, and suggests nothing then', () => {
    const tm = memory();
    const { order: o, files } = order(
      ['fr'],
      [
        ['a.docx', null],
        ['b.txt', 3],
      ],
    );
    const analysis = analyseOrderAgainstMemory(db, o.id, tm, o, [
      { fileId: files[0]!.id, filename: 'a.docx', bytes: docx(KNOWN) },
      { fileId: files[1]!.id, filename: 'b.txt', bytes: u8('one two three') },
    ]);
    expect(analysis.files.map((f) => f.bands)).toEqual([{ fr: { exact: 9 } }, null]);
    expect(analysis.suggested).toBeNull();
  });

  it('counts only what changed in an update order’s file', () => {
    const tm = memory();
    const { order: o, files } = order(['fr'], [['a.docx', null]]);
    const analysis = analyseOrderAgainstMemory(db, o.id, tm, o, [
      {
        fileId: files[0]!.id,
        filename: 'a.docx',
        bytes: docx(KNOWN, NEW),
        baseBytes: docx(NEW),
      },
    ]);
    expect(analysis.files[0]!.bands).toEqual({ fr: { exact: 9 } });
  });

  it('leaves an update order’s file not counted when its earlier version cannot be read', () => {
    const tm = memory();
    const { order: o, files } = order(['fr'], [['a.docx', null]]);
    const analysis = analyseOrderAgainstMemory(db, o.id, tm, o, [
      {
        fileId: files[0]!.id,
        filename: 'a.docx',
        bytes: docx(KNOWN, NEW),
        baseBytes: null,
      },
    ]);
    expect(analysis.files[0]!.bands).toBeNull();
    expect(analysis.suggested).toBeNull();
  });

  it('declines a package that would inflate past the word counter’s cap', () => {
    const tm = memory();
    const { order: o, files } = order(['fr'], [['a.docx', null]]);
    const bytes = writeDocx({
      parts: [
        { name: '[Content_Types].xml', data: u8('<Types/>') },
        {
          name: 'word/document.xml',
          data: new Uint8Array(MAX_COUNT_INFLATED_BYTES + 1).fill(0x20),
        },
      ],
    });
    expect(bytes.length).toBeLessThan(1024 * 1024);
    const analysis = analyseOrderAgainstMemory(db, o.id, tm, o, [
      { fileId: files[0]!.id, filename: 'a.docx', bytes },
    ]);
    expect(analysis.files[0]!.bands).toBeNull();
  });

  it('replaces the earlier run whole', () => {
    const tm = memory();
    const { order: o, files } = order(['fr'], [['a.docx', null]]);
    const upload = { fileId: files[0]!.id, filename: 'a.docx' };
    analyseOrderAgainstMemory(db, o.id, tm, o, [{ ...upload, bytes: docx(KNOWN) }]);
    const again = analyseOrderAgainstMemory(db, o.id, tm, o, [
      { ...upload, bytes: docx(NEW) },
    ]);
    expect(again.files[0]!.bands).toEqual({ fr: { no_match: 6 } });
    expect(getOrderMemoryAnalysis(db, o.id)).toEqual(again);
  });

  it('refuses a memory that cannot be opened, and stores nothing', () => {
    const { order: o, files } = order(['fr'], [['a.docx', null]]);
    expect(() =>
      analyseOrderAgainstMemory(db, o.id, join(dir, 'missing.ctm'), o, [
        { fileId: files[0]!.id, filename: 'a.docx', bytes: docx(KNOWN) },
      ]),
    ).toThrow(ClientResourceError);
    expect(getOrderMemoryAnalysis(db, o.id)).toBeNull();
  });
});

describe('setWordCountAndPrice with words per band', () => {
  const bands = { byTarget: { fr: { exact: 100, no_match: 400 } } };

  it('stores them with the price and names them in order.priced', () => {
    const { order: o } = order(['fr'], [['a.docx', 500]]);
    setWordCountAndPrice(db, o.id, 500, 86, { actor: TEST_ACTOR, bandWords: bands });
    expect(getOrderBandWords(db, o.id)).toEqual(bands);
    const priced = listEvents(db, { subjectType: 'translation_order' }).filter(
      (e) => e.action === 'order.priced',
    );
    expect(JSON.parse(priced.at(-1)!.detail!)).toMatchObject({ bands: bands.byTarget });
  });

  it('records nothing for the same bands again, and clears them in a pricing that names none', () => {
    const { order: o } = order(['fr'], [['a.docx', 500]]);
    setWordCountAndPrice(db, o.id, 500, 86, { actor: TEST_ACTOR, bandWords: bands });
    setWordCountAndPrice(db, o.id, 500, 86, { actor: TEST_ACTOR, bandWords: bands });
    const count = () =>
      listEvents(db, { subjectType: 'translation_order' }).filter(
        (e) => e.action === 'order.priced',
      ).length;
    expect(count()).toBe(1);
    setWordCountAndPrice(db, o.id, 500, 100, { actor: TEST_ACTOR });
    expect(getOrderBandWords(db, o.id)).toBeNull();
    expect(count()).toBe(2);
    expect(
      JSON.parse(listEvents(db, { subjectType: 'translation_order' }).at(-1)!.detail!),
    ).toMatchObject({ bands: null });
  });

  it('keeps a target of no words as priced by band', () => {
    const { order: o } = order(['fr'], [['a.docx', 0]]);
    setWordCountAndPrice(db, o.id, 0, 20, {
      actor: TEST_ACTOR,
      bandWords: { byTarget: { fr: {} } },
    });
    expect(getOrderBandWords(db, o.id)).toEqual({ byTarget: { fr: {} } });
  });

  it('refuses bands that do not split the order’s words, miss a target, or come with per-file counts', () => {
    const { order: o, files } = order(['fr', 'de'], [['a.docx', 500]]);
    const price = (opts: Parameters<typeof setWordCountAndPrice>[4]) =>
      setWordCountAndPrice(db, o.id, 500, 86, opts);
    expect(() =>
      price({
        actor: TEST_ACTOR,
        bandWords: {
          byTarget: { fr: { exact: 100, no_match: 400 }, de: { no_match: 499 } },
        },
      }),
    ).toThrow(/add up to 499/);
    expect(() => price({ actor: TEST_ACTOR, bandWords: bands })).toThrow(/every target/);
    expect(() =>
      price({
        actor: TEST_ACTOR,
        bandWords: { byTarget: { fr: { no_match: 500 }, de: { no_match: 500 } } },
        fileWordCounts: new Map([[files[0]!.id, 500]]),
      }),
    ).toThrow(/not both/);
    expect(getOrderBandWords(db, o.id)).toBeNull();
  });
});
