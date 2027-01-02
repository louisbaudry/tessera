/**
 * A project's style guide (issue #148, `planning/translation-engine-spec.md` D44): the
 * client's rules for tone, register and conventions, kept in the project's own file as a
 * list of versions (project v29).
 *
 * A guide is never edited: saving writes a new version, append-only by trigger, and the
 * newest is the one in force. Clearing it is a version with an empty text, so "there was a
 * guide and it was removed" stays on the record. Each draft records the version it was made
 * with (`draft_suggestion.style_guide_version`), which is what ties a segment to the guide
 * that produced it. A change is one `project.setting_changed` in the same transaction,
 * naming the versions and never the text: client content in a hashed detail could not be
 * erased.
 */

import { createHash } from 'node:crypto';

import { styleGuideProblem, type AuditActor } from '@cat-tool/core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';

/** The `key` of the `project.setting_changed` a new version logs. */
export const STYLE_GUIDE_SETTING = 'style_guide';

/** One version of a project's style guide. */
export interface StyleGuideVersion {
  /** The version number, increasing; the newest is in force. */
  readonly version: number;
  /** As typed; empty for the version that removed the guide. */
  readonly text: string;
  /** SHA-256 (lowercase hex) of the text. */
  readonly sha256: string;
  readonly createdAt: string;
}

/** A guide that breaks a rule of `styleGuideProblem`, or a save against a guide that moved. */
export class StyleGuideError extends Error {
  /** True when the save named a version that is no longer the newest. */
  readonly stale: boolean;
  constructor(message: string, stale = false) {
    super(message);
    this.name = 'StyleGuideError';
    this.stale = stale;
  }
}

interface Row {
  id: number;
  text: string;
  sha256: string;
  created_at: string;
}

const fromRow = (row: Row): StyleGuideVersion => ({
  version: row.id,
  text: row.text,
  sha256: row.sha256,
  createdAt: row.created_at,
});

/** The guide in force, or null when none was ever saved. */
export function getStyleGuide(db: Database.Database): StyleGuideVersion | null {
  const row = db
    .prepare('SELECT * FROM style_guide_version ORDER BY id DESC LIMIT 1')
    .get() as Row | undefined;
  return row ? fromRow(row) : null;
}

/** Every version, newest first. */
export function listStyleGuideVersions(db: Database.Database): StyleGuideVersion[] {
  return (
    db.prepare('SELECT * FROM style_guide_version ORDER BY id DESC').all() as Row[]
  ).map(fromRow);
}

/**
 * Saves a new version of the guide, unless it is the text already in force.
 *
 * @param text The guide as typed; empty removes it.
 * @param baseVersion The version the person edited (null when they saw none). A save against
 *   an older one is refused, so two people editing at once cannot silently drop the other's.
 * @returns The guide in force after the call, and whether a version was written.
 * @throws {StyleGuideError} for a text `styleGuideProblem` refuses, or a stale base.
 */
export function saveStyleGuide(
  db: Database.Database,
  options: {
    readonly text: string;
    readonly baseVersion: number | null;
    readonly actor: AuditActor;
    readonly now?: Date;
  },
): { readonly guide: StyleGuideVersion | null; readonly changed: boolean } {
  const problem = styleGuideProblem(options.text);
  if (problem !== null) throw new StyleGuideError(problem);
  return db.transaction(() => {
    const current = getStyleGuide(db);
    if ((current?.version ?? null) !== options.baseVersion) {
      throw new StyleGuideError(
        'the style guide was changed meanwhile: reload it and save again',
        true,
      );
    }
    // The same text again is nothing new, and no guide ever saved is not worth an empty version.
    if (current ? current.text === options.text : options.text === '') {
      return { guide: current, changed: false };
    }
    const sha256 = createHash('sha256').update(options.text, 'utf8').digest('hex');
    const { lastInsertRowid } = db
      .prepare(
        'INSERT INTO style_guide_version (text, sha256, created_at) VALUES (?, ?, ?)',
      )
      .run(options.text, sha256, (options.now ?? new Date()).toISOString());
    const version = Number(lastInsertRowid);
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'project.setting_changed',
      subjectType: 'project',
      subjectId: null,
      detail: { key: STYLE_GUIDE_SETTING, from: current?.version ?? null, to: version },
    });
    return { guide: getStyleGuide(db), changed: true };
  })();
}
