/**
 * The project's style guide (issue #148): versions, never edits; the save that refuses a
 * stale base; the log that names versions and never the text; and the draft run that sends
 * the guide to the Tessera engine only and records the version each draft was made with.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assembleFile,
  createFakeEngine,
  rulesFor,
  STYLE_GUIDE_MAX_CHARS,
  type EngineDecision,
} from '@cat-tool/core';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents } from '../audit/events.js';
import { acceptDraftSuggestion } from './draft-accept.js';
import { getDraftSuggestion } from './draft-suggestions.js';
import { draftSuggestions } from './draft.js';
import { insertFile } from './files.js';
import { openProjectDb } from './index.js';
import { createProject } from './project.js';
import {
  getStyleGuide,
  listStyleGuideVersions,
  saveStyleGuide,
  StyleGuideError,
} from './style-guide.js';

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../fixtures/docx',
);

let dir: string;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function project(): Database.Database {
  dir = mkdtempSync(join(tmpdir(), 'cat-style-guide-'));
  const db = openProjectDb(join(dir, 'project.catdb'));
  createProject(db, { name: 'p', srcLang: 'en', tgtLang: 'de' });
  const bytes = new Uint8Array(readFileSync(join(FIXTURES, 'prose-long.docx')));
  insertFile(db, 'prose-long.docx', assembleFile(bytes, rulesFor('en')), {
    actor: TEST_ACTOR,
  });
  return db;
}

const save = (db: Database.Database, text: string, baseVersion: number | null) =>
  saveStyleGuide(db, { text, baseVersion, actor: TEST_ACTOR });
const settingDetails = (db: Database.Database) =>
  listEvents(db, { subjectType: 'project' })
    .filter((e) => e.action === 'project.setting_changed')
    .map((e) => JSON.parse(String(e.detail)) as unknown);
const firstSegment = (db: Database.Database) =>
  (
    db.prepare('SELECT id FROM segment ORDER BY file_id, ord LIMIT 1').get() as {
      id: number;
    }
  ).id;
const allowed: (engine: 'tessera' | 'deepl') => () => EngineDecision =
  (engine) => () => ({
    engine,
  });

describe('the style guide store', () => {
  it('keeps every version, the newest in force, and logs versions, never the text', () => {
    const db = project();
    expect(getStyleGuide(db)).toBeNull();
    const first = save(db, 'Use the formal address.', null);
    expect(first.changed).toBe(true);
    const v1 = first.guide!.version;
    const second = save(db, 'Use the informal address.', v1);
    const v2 = second.guide!.version;
    expect(v2).toBeGreaterThan(v1);
    expect(getStyleGuide(db)).toMatchObject({
      version: v2,
      text: 'Use the informal address.',
    });
    expect(listStyleGuideVersions(db).map((v) => v.text)).toEqual([
      'Use the informal address.',
      'Use the formal address.',
    ]);
    const cleared = save(db, '', v2);
    expect(cleared.guide).toMatchObject({ text: '' });
    expect(settingDetails(db)).toEqual([
      { key: 'style_guide', from: null, to: v1 },
      { key: 'style_guide', from: v1, to: v2 },
      { key: 'style_guide', from: v2, to: cleared.guide!.version },
    ]);
    const log = listEvents(db, { subjectType: 'project' }).map((e) => String(e.detail));
    expect(log.join('')).not.toContain('address');
    db.close();
  });

  it('writes nothing for the text already in force, or for an empty first guide', () => {
    const db = project();
    expect(save(db, '', null)).toEqual({ guide: null, changed: false });
    const { guide } = save(db, 'Formal.', null);
    expect(save(db, 'Formal.', guide!.version)).toEqual({ guide, changed: false });
    expect(listStyleGuideVersions(db)).toHaveLength(1);
    expect(settingDetails(db)).toHaveLength(1);
    db.close();
  });

  it('refuses a save against a version that is no longer the newest', () => {
    const db = project();
    const { guide } = save(db, 'Formal.', null);
    save(db, 'Informal.', guide!.version);
    let caught: unknown;
    try {
      save(db, 'Mine.', guide!.version);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StyleGuideError);
    expect((caught as StyleGuideError).stale).toBe(true);
    expect(() => save(db, 'First.', null)).toThrow(StyleGuideError);
    expect(getStyleGuide(db)!.text).toBe('Informal.');
    db.close();
  });

  it('refuses a text over the limit or with a control character, and the schema holds the limit', () => {
    const db = project();
    expect(() => save(db, 'a'.repeat(STYLE_GUIDE_MAX_CHARS + 1), null)).toThrow(
      /at most/,
    );
    expect(() => save(db, 'a\u0000b', null)).toThrow(/control/);
    expect(getStyleGuide(db)).toBeNull();
    const raw = db.prepare(
      'INSERT INTO style_guide_version (text, sha256, created_at) VALUES (?, ?, ?)',
    );
    raw.run('a'.repeat(STYLE_GUIDE_MAX_CHARS), 'x', 't');
    expect(() => raw.run('a'.repeat(STYLE_GUIDE_MAX_CHARS + 1), 'x', 't')).toThrow(
      /CHECK/,
    );
    db.close();
  });

  it('is append-only: a version is never edited or deleted', () => {
    const db = project();
    save(db, 'Formal.', null);
    expect(() => db.prepare("UPDATE style_guide_version SET text = 'x'").run()).toThrow(
      /append-only/,
    );
    expect(() => db.prepare('DELETE FROM style_guide_version').run()).toThrow(
      /append-only/,
    );
    db.close();
  });
});

describe('a draft run with a style guide', () => {
  it('sends the guide to the Tessera engine and ties each draft to its version', async () => {
    const db = project();
    const { guide } = save(db, 'Use the formal address.', null);
    const segmentId = firstSegment(db);
    const engine = createFakeEngine((req) => req.sourceText);
    await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: engine,
      gate: allowed('tessera'),
      segmentIds: [segmentId],
    });
    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0]!.prompt.user).toContain(
      '<style_guide>\nUse the formal address.\n</style_guide>',
    );
    expect(getDraftSuggestion(db, segmentId)!.styleGuideVersion).toBe(guide!.version);
    const requested = listEvents(db, { subjectType: 'segment' }).find(
      (e) => e.action === 'ai.requested',
    )!;
    expect(JSON.parse(String(requested.detail))).toMatchObject({
      style_guide_version: guide!.version,
    });

    acceptDraftSuggestion(db, segmentId, { actor: TEST_ACTOR });
    const set = listEvents(db, { subjectType: 'segment' }).find(
      (e) => e.action === 'segment.target_set',
    )!;
    expect(JSON.parse(String(set.detail))).toMatchObject({
      provenance: { style_guide_version: guide!.version },
    });
    db.close();
  });

  it('records no version for a project with no guide, or a guide removed', async () => {
    const db = project();
    const { guide } = save(db, 'Formal.', null);
    save(db, '', guide!.version);
    const segmentId = firstSegment(db);
    const engine = createFakeEngine((req) => req.sourceText);
    await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: engine,
      gate: allowed('tessera'),
      segmentIds: [segmentId],
    });
    expect(engine.calls[0]!.prompt.user).not.toContain('style_guide');
    expect(getDraftSuggestion(db, segmentId)!.styleGuideVersion).toBeNull();
    db.close();
  });

  it('never sends the guide to DeepL, whose input is the marked text alone', async () => {
    const db = project();
    save(db, 'Formal.', null);
    const segmentId = firstSegment(db);
    const engine = createFakeEngine((req) => req.sourceText, { engine: 'deepl' });
    await draftSuggestions(db, {
      actor: TEST_ACTOR,
      adapter: engine,
      gate: allowed('deepl'),
      segmentIds: [segmentId],
    });
    expect(engine.calls[0]!.prompt.user).not.toContain('style_guide');
    expect(getDraftSuggestion(db, segmentId)!.styleGuideVersion).toBeNull();
    db.close();
  });
});
