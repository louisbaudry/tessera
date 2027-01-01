/**
 * A client plan (issue #220, portal-v0-spec.md §10): its terms, the draw an approval writes, the
 * release a cancellation writes, and a pricing that states what the plan covers.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AuditActor } from '@cat-tool/core';
import {
  FileWordCountsRequiredError,
  InvalidTransitionError,
} from '@cat-tool/portal-core';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents, verifyAudit } from '../audit/events.js';
import {
  createClient,
  createOrder,
  createPlan,
  endPlan,
  exportPlanHistory,
  getOrder,
  getOrderPlanQuote,
  insertSourceFile,
  listPlanDraws,
  openPortalDb,
  PlanCoverageChangedError,
  PlanError,
  planInForce,
  PortalCurrencyError,
  priceOrderUnderPlan,
  readPlanBalance,
  setRate,
  setStatus,
  setWordCountAndPrice,
  settlePortalCurrency,
} from './index.js';

let dir: string;
let db: Database.Database;
let clientId: number;
let client: AuditActor;

const terms = {
  startsOn: '2027-01-15',
  months: 12,
  monthlyWords: 1000,
  carryOverMonths: 1,
  rateMicros: 100_000,
  overageRateMicros: null,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-10T09:00:00.000Z'));
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-plan-'));
  db = openPortalDb(join(dir, 'portal.sqlite'));
  settlePortalCurrency(db, 'EUR');
  clientId = createClient(db, 'Client A', 'a@client.example', 'tok-a').id;
  client = { actor: { kind: 'client', id: clientId }, label: null };
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  vi.useRealTimers();
});

const at = (iso: string) => vi.setSystemTime(new Date(iso));

function order(tgtLangs: string[] = ['fr'], owner = clientId) {
  return createOrder(
    db,
    { clientId: owner, srcLang: 'en', tgtLangs },
    { actor: TEST_ACTOR },
  );
}

function priced(
  words: number,
  tgtLangs: string[] = ['fr'],
  rushPercent: number | null = null,
) {
  const o = order(tgtLangs);
  const result = priceOrderUnderPlan(db, o.id, {
    wordCount: words,
    rushPercent,
    actor: TEST_ACTOR,
  });
  return { id: o.id, result: result! };
}

const approve = (id: number) =>
  setStatus(db, id, 'approved', {
    actor: client,
    seenPrice: getOrder(db, id)!.price!,
    seenDeliveryDate: null,
  });

describe('a plan’s terms', () => {
  it('are stored as written, in the portal’s currency, and logged', () => {
    const plan = createPlan(db, clientId, terms, { actor: TEST_ACTOR });
    expect(plan).toMatchObject({ ...terms, clientId, currency: 'EUR', endedOn: null });
    const [event] = listEvents(db, { subjectType: 'client_plan' }).filter(
      (e) => e.action === 'plan.created',
    );
    expect(JSON.parse(String(event!.detail))).toMatchObject({
      client_id: clientId,
      monthly_words: 1000,
      currency: 'EUR',
    });
    expect(verifyAudit(db).brokenAt).toBeNull();
  });

  it('refuse a start before today, bad terms and an overlap with another plan', () => {
    expect(() =>
      createPlan(
        db,
        clientId,
        { ...terms, startsOn: '2027-01-09' },
        { actor: TEST_ACTOR },
      ),
    ).toThrow(PlanError);
    expect(() =>
      createPlan(
        db,
        clientId,
        { ...terms, startsOn: '2027-01-30' },
        { actor: TEST_ACTOR },
      ),
    ).toThrow(/day 1 to 28/);
    createPlan(db, clientId, terms, { actor: TEST_ACTOR });
    expect(() =>
      createPlan(
        db,
        clientId,
        { ...terms, startsOn: '2027-12-01' },
        { actor: TEST_ACTOR },
      ),
    ).toThrow(/overlap/);
    // Right after the term is fine, and so is another client on the same days.
    createPlan(db, clientId, { ...terms, startsOn: '2028-01-15' }, { actor: TEST_ACTOR });
    const other = createClient(db, 'Client B', 'b@client.example', 'tok-b').id;
    createPlan(db, other, terms, { actor: TEST_ACTOR });
  });

  it('are never edited or deleted', () => {
    const plan = createPlan(db, clientId, terms, { actor: TEST_ACTOR });
    expect(() =>
      db.prepare('UPDATE client_plan SET monthly_words = 5 WHERE id = ?').run(plan.id),
    ).toThrow(/never edited/);
    expect(() => db.prepare('DELETE FROM client_plan WHERE id = ?').run(plan.id)).toThrow(
      /never deleted/,
    );
  });

  it('end once, after today, and stop granting months from then', () => {
    const plan = createPlan(db, clientId, terms, { actor: TEST_ACTOR });
    expect(() => endPlan(db, plan.id, '2027-01-09', { actor: TEST_ACTOR })).toThrow(
      /tomorrow/,
    );
    expect(() => endPlan(db, plan.id, '2028-02-01', { actor: TEST_ACTOR })).toThrow(
      /term/,
    );
    // A day that does not exist is refused, not normalised into another (PR review).
    expect(() => endPlan(db, plan.id, '2027-02-30', { actor: TEST_ACTOR })).toThrow(
      /date/,
    );
    const ended = endPlan(db, plan.id, '2027-03-01', { actor: TEST_ACTOR });
    expect(ended.endedOn).toBe('2027-03-01');
    expect(() => endPlan(db, plan.id, '2027-04-01', { actor: TEST_ACTOR })).toThrow(
      /already/,
    );
    at('2027-03-02T00:00:00.000Z');
    expect(planInForce(db, clientId)).toBeNull();
    expect(
      listEvents(db, { subjectType: 'client_plan' }).some(
        (e) => e.action === 'plan.ended',
      ),
    ).toBe(true);
  });

  it('hold the portal’s currency in place', () => {
    createPlan(db, clientId, terms, { actor: TEST_ACTOR });
    expect(() => settlePortalCurrency(db, 'USD')).toThrow(PortalCurrencyError);
  });
});

describe('an order priced under a plan', () => {
  beforeEach(() => {
    createPlan(db, clientId, terms, { actor: TEST_ACTOR });
    at('2027-01-20T09:00:00.000Z');
  });

  it('is nothing for covered words and states what the plan covers', () => {
    const { id, result } = priced(700);
    expect(result.price.total).toBe(0);
    expect(getOrder(db, id)!.price).toBe(0);
    expect(getOrderPlanQuote(db, id, ['fr'])!.lines).toEqual([
      { tgtLang: 'fr', words: 700, covered: 700, overage: 0 },
    ]);
  });

  it('charges the overage and rush on top, per target', () => {
    const { result } = priced(700, ['fr', 'de'], 25);
    expect(result.price.lines.map((l) => [l.covered, l.overage])).toEqual([
      [700, 0],
      [300, 400],
    ]);
    expect(result.price.total).toBe(75);
  });

  it('draws the billed words under a per-file minimum', () => {
    setRate(db, {
      srcLang: 'en',
      tgtLang: 'fr',
      ratePerWord: 0.2,
      minimumPrice: 0,
      minWordsPerFile: 250,
    });
    const o = order();
    const files = [120, 400].map((n, i) =>
      insertSourceFile(db, {
        orderId: o.id,
        filename: `f${i}.docx`,
        contentType: 'application/octet-stream',
        byteSize: 3,
        storagePath: `orders/${o.id}/source/f${i}.docx`,
        wordCount: n,
      }),
    );
    expect(() =>
      priceOrderUnderPlan(db, o.id, { wordCount: 520, actor: TEST_ACTOR }),
    ).toThrow(FileWordCountsRequiredError);
    const counts = new Map([
      [files[0]!.id, 120],
      [files[1]!.id, 400],
    ]);
    const r = priceOrderUnderPlan(db, o.id, {
      wordCount: 520,
      fileWordCounts: counts,
      actor: TEST_ACTOR,
    })!;
    expect(r.price.lines[0]).toMatchObject({ words: 650, covered: 650 });
    expect(getOrder(db, o.id)!.wordCount).toBe(520);
  });

  it('is not priced from a plan when none is in force', () => {
    at('2027-01-14T09:00:00.000Z');
    const o = order();
    expect(
      priceOrderUnderPlan(db, o.id, { wordCount: 10, actor: TEST_ACTOR }),
    ).toBeNull();
    expect(getOrder(db, o.id)!.price).toBeNull();
  });

  it('keeps its price through the approval, which draws the covered words once', () => {
    const { id } = priced(1400, ['fr']);
    const price = getOrder(db, id)!.price;
    approve(id);
    expect(getOrder(db, id)!.price).toBe(price);
    expect(listPlanDraws(db, planInForce(db, clientId)!.id)).toMatchObject([
      { kind: 'draw', orderId: id, tgtLang: 'fr', words: 1000, month: 0 },
    ]);
    expect(() => approve(id)).toThrow(InvalidTransitionError);
    expect(readPlanBalance(db, planInForce(db, clientId)!).available).toBe(0);
    expect(
      listEvents(db, { subjectType: 'client_plan' }).filter(
        (e) => e.action === 'plan.draw',
      ),
    ).toHaveLength(1);
  });

  it('refuses an approval the balance no longer matches, until priced again', () => {
    const first = priced(800);
    const second = priced(800);
    approve(first.id);
    expect(() => approve(second.id)).toThrow(PlanCoverageChangedError);
    expect(getOrder(db, second.id)!.status).toBe('submitted');
    priceOrderUnderPlan(db, second.id, { wordCount: 800, actor: TEST_ACTOR });
    expect(getOrder(db, second.id)!.price).toBe(60);
    approve(second.id);
    expect(readPlanBalance(db, planInForce(db, clientId)!).available).toBe(0);
  });

  it('draws nothing for an order priced without the plan', () => {
    const o = order();
    setWordCountAndPrice(db, o.id, 100, 12, { actor: TEST_ACTOR });
    approve(o.id);
    expect(listPlanDraws(db, planInForce(db, clientId)!.id)).toEqual([]);
  });

  it('gives a cancelled order’s words back exactly once', () => {
    const { id } = priced(600, ['fr', 'de']);
    approve(id);
    const plan = planInForce(db, clientId)!;
    expect(readPlanBalance(db, plan).available).toBe(0);
    setStatus(db, id, 'cancelled', { actor: TEST_ACTOR });
    expect(readPlanBalance(db, plan).available).toBe(1000);
    expect(listPlanDraws(db, plan.id).map((d) => [d.kind, d.tgtLang, d.words])).toEqual([
      ['draw', 'de', 600],
      ['draw', 'fr', 400],
      ['release', 'de', 600],
      ['release', 'fr', 400],
    ]);
    expect(() =>
      db
        .prepare(
          `INSERT INTO plan_draw (plan_id, order_id, tgt_lang, kind, words, month, created_at, actor)
           VALUES (?, ?, 'de', 'release', 600, 0, 'x', 'cli:test')`,
        )
        .run(plan.id, id),
    ).toThrow(/UNIQUE/);
    expect(readPlanBalance(db, plan).available).toBe(1000);
  });

  it('cannot be ended on a day that already drew, so no approval loses its month', () => {
    const { id } = priced(600);
    approve(id);
    const plan = planInForce(db, clientId)!;
    expect(() => endPlan(db, plan.id, '2027-01-20', { actor: TEST_ACTOR })).toThrow(
      PlanError,
    );
    endPlan(db, plan.id, '2027-01-21', { actor: TEST_ACTOR });
    const ended = { ...plan, endedOn: '2027-01-21' };
    expect(readPlanBalance(db, ended, '2027-01-20T23:00:00.000Z').available).toBe(400);
    expect(exportPlanHistory(db, ended, { actor: TEST_ACTOR }).csv).toContain(',600,400');
  });

  it('keeps its history append-only', () => {
    const { id } = priced(100);
    approve(id);
    expect(() => db.prepare('UPDATE plan_draw SET words = 1').run()).toThrow(
      /append-only/,
    );
    expect(() => db.prepare('DELETE FROM plan_draw').run()).toThrow(/append-only/);
    db.prepare("UPDATE plan_draw SET actor_label = '[erased]'").run();
  });

  it('exports its history, logged with a count and a digest', () => {
    const a = priced(300);
    approve(a.id);
    at('2027-02-20T09:00:00.000Z');
    const b = priced(900);
    approve(b.id);
    const plan = planInForce(db, clientId)!;
    const all = exportPlanHistory(db, plan, { actor: TEST_ACTOR });
    expect(all.csv.split('\r\n')).toEqual([
      'date,plan_month,kind,order_id,tgt_lang,words,available_after',
      `2027-01-20,0,draw,${a.id},fr,300,700`,
      `2027-02-20,1,draw,${b.id},fr,900,800`,
      '',
    ]);
    expect(exportPlanHistory(db, plan, { actor: TEST_ACTOR, month: 1 }).rows).toBe(1);
    const exported = listEvents(db, { subjectType: 'client_plan' }).filter(
      (e) => e.action === 'plan.exported',
    );
    expect(JSON.parse(String(exported[0]!.detail))).toMatchObject({ rows: 2 });
    expect(verifyAudit(db).brokenAt).toBeNull();
  });
});
