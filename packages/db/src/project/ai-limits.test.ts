/**
 * A project's AI spend limit (issue #150, `translation-engine-spec.md` D43): the setting, what
 * it is compared with, and a draft run stopping on it.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AI_SPEND_LIMIT_MAX,
  assembleFile,
  createFakeEngine,
  rulesFor,
  type EngineDecision,
} from '@cat-tool/core';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents } from '../audit/events.js';
import {
  AiSpendLimitError,
  aiUnitsSpent,
  getAiSpendLimit,
  readAiSpendState,
  setAiSpendLimit,
} from './ai-limits.js';
import { recordAiUsage } from './ai-usage.js';
import { draftSuggestions } from './draft.js';
import { insertFile } from './files.js';
import { openProjectDb } from './index.js';
import { createProject } from './project.js';

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../fixtures/docx',
);

let dir: string;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function project(): Database.Database {
  dir = mkdtempSync(join(tmpdir(), 'cat-ai-limit-'));
  const db = openProjectDb(join(dir, 'project.catdb'));
  createProject(db, { name: 'p', srcLang: 'en', tgtLang: 'es' });
  const bytes = new Uint8Array(readFileSync(join(FIXTURES, 'prose-long.docx')));
  insertFile(db, 'prose-long.docx', assembleFile(bytes, rulesFor('en')), {
    actor: TEST_ACTOR,
  });
  return db;
}

const allowed: () => EngineDecision = () => ({ engine: 'tessera' });
const echo = (req: { sourceText: string }) => req.sourceText;
const settingEvents = (db: Database.Database) =>
  listEvents(db, { subjectType: 'project' }).filter(
    (e) => e.action === 'project.setting_changed',
  );
const requests = (db: Database.Database) =>
  listEvents(db, { subjectType: 'segment' }).filter((e) => e.action === 'ai.requested')
    .length;
const spend = (db: Database.Database, unit: 'tokens' | 'characters', units: number) =>
  recordAiUsage(db, {
    segmentId: 1,
    engine: unit === 'tokens' ? 'tessera' : 'deepl',
    model: 'm',
    unit,
    inputUnits: units,
    outputUnits: 0,
    outcome: 'stored',
    at: '2026-12-03T00:00:00.000Z',
  });

describe('the spend limit setting', () => {
  it('is absent until set: a project nobody limited has no limit in either unit', () => {
    const db = project();
    expect(getAiSpendLimit(db, 'tokens')).toBeNull();
    expect(getAiSpendLimit(db, 'characters')).toBeNull();
    expect(readAiSpendState(db)).toEqual({
      tokens: { limit: null, spent: 0, reached: false },
      characters: { limit: null, spent: 0, reached: false },
    });
    db.close();
  });

  it('is set per unit, changed and removed, and each change is logged with before and after', () => {
    const db = project();
    setAiSpendLimit(db, 'tokens', 50_000, TEST_ACTOR);
    expect(getAiSpendLimit(db, 'tokens')).toBe(50_000);
    expect(getAiSpendLimit(db, 'characters')).toBeNull();
    setAiSpendLimit(db, 'characters', 9_000, TEST_ACTOR);
    setAiSpendLimit(db, 'tokens', 80_000, TEST_ACTOR);
    setAiSpendLimit(db, 'tokens', null, TEST_ACTOR);
    expect(getAiSpendLimit(db, 'tokens')).toBeNull();
    expect(getAiSpendLimit(db, 'characters')).toBe(9_000);
    expect(settingEvents(db).map((e) => JSON.parse(String(e.detail)) as unknown)).toEqual(
      [
        { key: 'ai_spend_limit.tokens', from: null, to: 50_000 },
        { key: 'ai_spend_limit.characters', from: null, to: 9_000 },
        { key: 'ai_spend_limit.tokens', from: 50_000, to: 80_000 },
        { key: 'ai_spend_limit.tokens', from: 80_000, to: null },
      ],
    );
    db.close();
  });

  it('writes and logs nothing for a change that changes nothing', () => {
    const db = project();
    setAiSpendLimit(db, 'tokens', null, TEST_ACTOR);
    setAiSpendLimit(db, 'tokens', 100, TEST_ACTOR);
    setAiSpendLimit(db, 'tokens', 100, TEST_ACTOR);
    expect(settingEvents(db)).toHaveLength(1);
    db.close();
  });

  it('refuses what is not a positive whole number, and stores nothing', () => {
    const db = project();
    for (const bad of [0, -5, 1.5, AI_SPEND_LIMIT_MAX + 1, NaN]) {
      expect(() => setAiSpendLimit(db, 'tokens', bad, TEST_ACTOR), String(bad)).toThrow(
        AiSpendLimitError,
      );
    }
    expect(getAiSpendLimit(db, 'tokens')).toBeNull();
    expect(settingEvents(db)).toHaveLength(0);
    db.close();
  });

  it('counts a unit’s input and output together and never another unit’s', () => {
    const db = project();
    recordAiUsage(db, {
      segmentId: 1,
      engine: 'tessera',
      model: 'm',
      unit: 'tokens',
      inputUnits: 100,
      outputUnits: 20,
      outcome: 'rejected',
      at: '2026-12-03T00:00:00.000Z',
    });
    spend(db, 'tokens', 30);
    spend(db, 'characters', 7_000);
    expect(aiUnitsSpent(db, 'tokens')).toBe(150);
    expect(aiUnitsSpent(db, 'characters')).toBe(7_000);
    setAiSpendLimit(db, 'tokens', 1_000, TEST_ACTOR);
    expect(readAiSpendState(db)).toEqual({
      tokens: { limit: 1_000, spent: 150, reached: false },
      characters: { limit: null, spent: 7_000, reached: false },
    });
    // At the limit is reached, as the draft run reads it; a limit below what was spent too.
    setAiSpendLimit(db, 'tokens', 150, TEST_ACTOR);
    expect(readAiSpendState(db).tokens).toEqual({
      limit: 150,
      spent: 150,
      reached: true,
    });
    setAiSpendLimit(db, 'tokens', 151, TEST_ACTOR);
    expect(readAiSpendState(db).tokens.reached).toBe(false);
    setAiSpendLimit(db, 'characters', 10, TEST_ACTOR);
    expect(readAiSpendState(db).characters.reached).toBe(true);
    db.close();
  });
});

describe('a draft run and the spend limit', () => {
  it('stops once the project has spent its limit, and the request that crosses it is made', async () => {
    const db = project();
    setAiSpendLimit(db, 'tokens', 250, TEST_ACTOR);
    const run = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: createFakeEngine(echo), // 120 tokens a reply
      gate: allowed,
    });
    // 120, 240 (under), 360 (over): the third is asked, then the limit holds.
    expect(run.stop).toBe('limit');
    expect(run.requested).toBe(3);
    expect(aiUnitsSpent(db, 'tokens')).toBe(360);
    db.close();
  });

  it('sends nothing and logs no request once the limit is already reached', async () => {
    const db = project();
    spend(db, 'tokens', 500);
    setAiSpendLimit(db, 'tokens', 500, TEST_ACTOR);
    const run = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: createFakeEngine(echo),
      gate: allowed,
    });
    expect(run.stop).toBe('limit');
    expect(run.requested).toBe(0);
    expect(requests(db)).toBe(0);
    expect(aiUnitsSpent(db, 'tokens')).toBe(500);
    db.close();
  });

  it('counts what earlier runs spent, and resumes when the limit is raised or removed', async () => {
    const db = project();
    const engine = createFakeEngine(echo);
    setAiSpendLimit(db, 'tokens', 250, TEST_ACTOR);
    const first = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: engine,
      gate: allowed,
    });
    expect(first.stop).toBe('limit');

    // Spent 360 of 250: a rerun asks nothing more.
    const blocked = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: engine,
      gate: allowed,
    });
    expect(blocked.stop).toBe('limit');
    expect(blocked.requested).toBe(0);

    // Raised to 500: 360, then 480 (under), 600 (over) and it holds again.
    setAiSpendLimit(db, 'tokens', 500, TEST_ACTOR);
    const more = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: engine,
      gate: allowed,
    });
    expect(more.stop).toBe('limit');
    expect(more.requested).toBe(2);
    expect(more.skipped.suggested).toBe(3);

    setAiSpendLimit(db, 'tokens', null, TEST_ACTOR);
    const rest = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: engine,
      gate: allowed,
    });
    expect(rest.stop).toBe('done');
    expect(rest.requested).toBeGreaterThan(0);
    db.close();
  });

  it('is not stopped by another unit’s limit or another unit’s spend', async () => {
    const db = project();
    // Far more characters than the tokens limit allows: they are not tokens.
    spend(db, 'characters', 2_000_000);
    setAiSpendLimit(db, 'characters', 10, TEST_ACTOR);
    setAiSpendLimit(db, 'tokens', 1_000_000, TEST_ACTOR);
    const run = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: createFakeEngine(echo), // the Tessera engine: tokens
      gate: allowed,
    });
    expect(run.stop).toBe('done');
    expect(run.requested).toBeGreaterThan(0);
    db.close();
  });

  it('holds a characters limit against an engine counted in characters', async () => {
    const db = project();
    setAiSpendLimit(db, 'characters', 1, TEST_ACTOR);
    const deepl: () => EngineDecision = () => ({ engine: 'deepl' });
    const run = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: createFakeEngine(echo, { engine: 'deepl' }),
      gate: deepl,
    });
    // The first reply crosses the limit of 1; nothing follows it.
    expect(run.stop).toBe('limit');
    expect(run.requested).toBe(1);
    db.close();
  });

  it('sees a limit set while a run is going, at the next segment', async () => {
    const db = project();
    let asked = 0;
    const engine = createFakeEngine((req: { sourceText: string }) => {
      asked++;
      if (asked === 2) setAiSpendLimit(db, 'tokens', 1, TEST_ACTOR);
      return req.sourceText;
    });
    const run = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: engine,
      gate: allowed,
    });
    expect(run.stop).toBe('limit');
    expect(run.requested).toBe(2);
    db.close();
  });

  it('names the limit, not the ceiling, when both are reached', async () => {
    const db = project();
    setAiSpendLimit(db, 'tokens', 100, TEST_ACTOR);
    const run = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: createFakeEngine(echo),
      gate: allowed,
      tokenCeiling: 100,
    });
    // A rerun gets past a ceiling and not past a limit, so the limit is the reason to report.
    expect(run.stop).toBe('limit');
    expect(run.requested).toBe(1);
    db.close();
  });

  it('asks nothing for one named segment either, as the editor’s request does', async () => {
    const db = project();
    spend(db, 'tokens', 10);
    setAiSpendLimit(db, 'tokens', 10, TEST_ACTOR);
    const run = await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: createFakeEngine(echo),
      gate: allowed,
      segmentIds: [1, 2, 3],
    });
    expect(run.requested).toBe(0);
    expect(requests(db)).toBe(0);
    db.close();
  });
});
