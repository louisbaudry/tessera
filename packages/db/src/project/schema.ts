/**
 * Project database schema (v1-spec.md §4.1; backlog #15).
 *
 * SQLite, one file per project. Tags and TM references live alongside
 * the extracted segments; the TM files themselves are separate `.ctm`
 * files, `ATTACH`ed at query time, never copied in.
 */

import {
  fallbackRegionKeys,
  toDocPart,
  type Origin,
  type PartSkeleton,
  type ProjectAuditAction,
  type QaRule,
  type QaSeverity,
  type SegmentStatus,
  type Token,
} from '@cat-tool/core';

import { appendAuditEvent, auditEventDdl } from '../audit/events.js';
import { rebuildTable, sqlList, type Migration } from '../migrate.js';

/** "CATP" — distinct from `.ctm`'s "CATM" (tm-format-spec.md §1). */
export const PROJECT_APPLICATION_ID = 0x43415450;

/*
 * The closed sets below are frozen snapshots, never the live constants
 * (`db/migrate.ts`, backlog #64): each is exactly the list its migration
 * created, and `satisfies` only proves every member still exists.
 * A new member is a new migration, never an edit here.
 */

/** `segment.status` since v1: `SEGMENT_STATUSES` as of 2026-08-30. */
const V1_SEGMENT_STATUSES = [
  'new',
  'draft',
  'translated',
  'confirmed',
  'locked',
] as const satisfies readonly SegmentStatus[];

/**
 * `qa_issue.rule` (v1) and `qa_rule_setting.rule` (v3): `QA_RULES` as of
 * 2026-08-30. It already held all thirteen §6.4 rules then, though only
 * the tag rules had checks until #23/#24; the private development
 * history shows no member added after either migration ran.
 */
const V1_QA_RULES = [
  'tag.missing',
  'tag.extra',
  'tag.unbalanced',
  'seg.empty',
  'seg.untranslated',
  'consistency.target_differs',
  'consistency.source_differs',
  'num.missing',
  'num.altered',
  'punct.terminal',
  'punct.brackets',
  'punct.inverted',
  'punct.spacing',
] as const satisfies readonly QaRule[];

/** `qa_issue.severity` since v1. */
const V1_QA_SEVERITIES = [
  'error',
  'warning',
  'info',
] as const satisfies readonly QaSeverity[];

/** `audit_event.action` since v5: `PROJECT_AUDIT_ACTIONS` as of backlog #56. */
const V5_AUDIT_ACTIONS = [
  'segment.target_set',
  'segment.confirmed',
  'segment.locked',
  'segment.unlocked',
  'segment.baseline',
  'file.added',
  'project.pretranslate',
  'project.exported',
  'project.setting_changed',
  'ai.requested',
] as const satisfies readonly ProjectAuditAction[];

/**
 * `audit_event.action` since v8: v5's list, and `segment.split` and
 * `segment.merged` (backlog #30a, `v1-spec.md` §7.4).
 */
const V8_AUDIT_ACTIONS = [
  'segment.target_set',
  'segment.confirmed',
  'segment.locked',
  'segment.unlocked',
  'segment.baseline',
  'segment.split',
  'segment.merged',
  'file.added',
  'project.pretranslate',
  'project.exported',
  'project.setting_changed',
  'ai.requested',
] as const satisfies readonly ProjectAuditAction[];

/**
 * `audit_event.action` since v9: v8's list, and `qa.dismissed` and
 * `qa.reinstated` (backlog #33, audit-spec.md §2.4).
 */
const V9_AUDIT_ACTIONS = [
  'segment.target_set',
  'segment.confirmed',
  'segment.locked',
  'segment.unlocked',
  'segment.baseline',
  'segment.split',
  'segment.merged',
  'file.added',
  'project.pretranslate',
  'project.exported',
  'project.setting_changed',
  'qa.dismissed',
  'qa.reinstated',
  'ai.requested',
] as const satisfies readonly ProjectAuditAction[];

/**
 * `audit_event.action` since v16: v9's list, and `draft.purged` (backlog #137,
 * `translation-engine-spec.md` D15).
 */
const V16_AUDIT_ACTIONS = [
  'segment.target_set',
  'segment.confirmed',
  'segment.locked',
  'segment.unlocked',
  'segment.baseline',
  'segment.split',
  'segment.merged',
  'file.added',
  'project.pretranslate',
  'project.exported',
  'project.setting_changed',
  'qa.dismissed',
  'qa.reinstated',
  'draft.purged',
  'ai.requested',
] as const satisfies readonly ProjectAuditAction[];

/**
 * `audit_event.action` since v17: v16's list, and `tm.unit_edited` and
 * `tm.unit_retired` (issue #151, `v1-spec.md` §6.1c).
 */
const V17_AUDIT_ACTIONS = [
  'segment.target_set',
  'segment.confirmed',
  'segment.locked',
  'segment.unlocked',
  'segment.baseline',
  'segment.split',
  'segment.merged',
  'file.added',
  'project.pretranslate',
  'project.exported',
  'project.setting_changed',
  'qa.dismissed',
  'qa.reinstated',
  'draft.purged',
  'ai.requested',
  'tm.unit_edited',
  'tm.unit_retired',
] as const satisfies readonly ProjectAuditAction[];

/**
 * `audit_event.action` since v18: v17's list, and `project.replaced` (backlog #148b,
 * `v1-spec.md` §7.8).
 */
const V18_AUDIT_ACTIONS = [
  'segment.target_set',
  'segment.confirmed',
  'segment.locked',
  'segment.unlocked',
  'segment.baseline',
  'segment.split',
  'segment.merged',
  'file.added',
  'project.pretranslate',
  'project.exported',
  'project.setting_changed',
  'qa.dismissed',
  'qa.reinstated',
  'draft.purged',
  'ai.requested',
  'tm.unit_edited',
  'tm.unit_retired',
  'project.replaced',
] as const satisfies readonly ProjectAuditAction[];

/**
 * `audit_event.action` since v20: v18's list, and `reference.added` and `reference.removed`
 * (issue #203, `v1-spec.md` §7.9).
 */
const V20_AUDIT_ACTIONS = [
  'segment.target_set',
  'segment.confirmed',
  'segment.locked',
  'segment.unlocked',
  'segment.baseline',
  'segment.split',
  'segment.merged',
  'file.added',
  'project.pretranslate',
  'project.exported',
  'project.setting_changed',
  'qa.dismissed',
  'qa.reinstated',
  'draft.purged',
  'ai.requested',
  'tm.unit_edited',
  'tm.unit_retired',
  'project.replaced',
  'reference.added',
  'reference.removed',
] as const satisfies readonly ProjectAuditAction[];

/**
 * `audit_event.action` since v27: v20's list, and `segment.revised` and
 * `segment.revision_withdrawn` (issue #171, `v1-spec.md` §7.12).
 */
const V27_AUDIT_ACTIONS = [
  ...V20_AUDIT_ACTIONS,
  'segment.revised',
  'segment.revision_withdrawn',
] as const satisfies readonly ProjectAuditAction[];

/**
 * `audit_event.action` since v28: v27's list, and `segment.error_recorded` and
 * `segment.error_withdrawn` (issue #449, `v1-spec.md` §7.14).
 */
const V28_AUDIT_ACTIONS = [
  ...V27_AUDIT_ACTIONS,
  'segment.error_recorded',
  'segment.error_withdrawn',
] as const satisfies readonly ProjectAuditAction[];

const v1: Migration = {
  version: 1,
  description: 'initial project schema (v1-spec.md §4.1)',
  up: (db) => {
    db.exec(`
      CREATE TABLE project (
        id             INTEGER PRIMARY KEY CHECK (id = 1),
        name           TEXT NOT NULL,
        src_lang       TEXT NOT NULL,
        tgt_lang       TEXT NOT NULL,
        created_at     TEXT NOT NULL,
        schema_version INTEGER NOT NULL
      );

      CREATE TABLE file (
        id            INTEGER PRIMARY KEY,
        rel_path      TEXT NOT NULL UNIQUE,
        original_blob BLOB NOT NULL,
        skeleton      TEXT NOT NULL,
        part_map      TEXT NOT NULL,
        imported_at   TEXT NOT NULL
      );

      CREATE TABLE segment (
        id            INTEGER PRIMARY KEY,
        file_id       INTEGER NOT NULL REFERENCES file(id),
        part          TEXT NOT NULL,
        ord           INTEGER NOT NULL,
        para_key      TEXT NOT NULL,
        para_ord      INTEGER NOT NULL,
        source_tokens TEXT NOT NULL,
        format_table  TEXT NOT NULL,
        target_tokens TEXT,
        source_hash   TEXT NOT NULL,
        status        TEXT NOT NULL CHECK (status IN (${sqlList(V1_SEGMENT_STATUSES)})),
        origin        TEXT,
        locked        INTEGER NOT NULL DEFAULT 0,
        updated_at    TEXT NOT NULL,
        UNIQUE (file_id, ord)
      );
      CREATE INDEX segment_hash ON segment(source_hash);

      CREATE TABLE tm_ref (
        id              INTEGER PRIMARY KEY,
        path            TEXT NOT NULL,
        priority        INTEGER NOT NULL,
        is_write_target INTEGER NOT NULL DEFAULT 0,
        enabled         INTEGER NOT NULL DEFAULT 1
      );
      CREATE UNIQUE INDEX tm_one_write_target
        ON tm_ref(is_write_target) WHERE is_write_target = 1;

      CREATE TABLE qa_issue (
        id         INTEGER PRIMARY KEY,
        segment_id INTEGER NOT NULL REFERENCES segment(id),
        rule       TEXT NOT NULL CHECK (rule IN (${sqlList(V1_QA_RULES)})),
        severity   TEXT NOT NULL CHECK (severity IN (${sqlList(V1_QA_SEVERITIES)})),
        message    TEXT NOT NULL,
        dismissed  INTEGER NOT NULL DEFAULT 0,
        run_at     TEXT NOT NULL
      );
    `);
  },
};

const v2: Migration = {
  version: 2,
  description:
    'glossary_ref — .ctg files attached like TMs (smart-glossary-spec.md §2.1, backlog #39)',
  up: (db) => {
    db.exec(`
      CREATE TABLE glossary_ref (
        id              INTEGER PRIMARY KEY,
        path            TEXT NOT NULL,
        priority        INTEGER NOT NULL,
        is_write_target INTEGER NOT NULL DEFAULT 0,
        enabled         INTEGER NOT NULL DEFAULT 1
      );
      CREATE UNIQUE INDEX glossary_one_write_target
        ON glossary_ref(is_write_target) WHERE is_write_target = 1;
    `);
  },
};

const v3: Migration = {
  version: 3,
  description:
    'qa_rule_setting — per-project rule switches (v1-spec.md §6.4, backlog #22)',
  up: (db) => {
    db.exec(`
      CREATE TABLE qa_rule_setting (
        rule    TEXT PRIMARY KEY CHECK (rule IN (${sqlList(V1_QA_RULES)})),
        enabled INTEGER NOT NULL DEFAULT 1
      );
    `);
  },
};

const v4: Migration = {
  version: 4,
  description:
    'qa_untranslated_allowlist — per-project seg.untranslated suppression by source_hash (v1-spec.md §6.4, backlog #23)',
  up: (db) => {
    db.exec(`
      CREATE TABLE qa_untranslated_allowlist (
        source_hash TEXT PRIMARY KEY,
        added_at    TEXT NOT NULL
      );
    `);
  },
};

/** The actor of everything the migration itself writes (audit-spec.md §6). */
const MIGRATION_ACTOR = {
  actor: { kind: 'system', name: 'migration' },
  label: null,
} as const;

const v5: Migration = {
  version: 5,
  description:
    'audit_event, and a segment.baseline per segment with a target (audit-spec.md §2, §6; backlog #56)',
  up: (db) => {
    db.exec(auditEventDdl(V5_AUDIT_ACTIONS));
    // "This is what it was when recording began" — never an invented author.
    const rows = db
      .prepare(
        `SELECT id, status, origin, target_tokens FROM segment
         WHERE target_tokens IS NOT NULL ORDER BY id`,
      )
      .all() as Array<{
      id: number;
      status: SegmentStatus;
      origin: Origin | null;
      target_tokens: string;
    }>;
    for (const row of rows) {
      appendAuditEvent(db, {
        actor: MIGRATION_ACTOR,
        action: 'segment.baseline',
        subjectType: 'segment',
        subjectId: String(row.id),
        detail: {
          status: row.status,
          origin: row.origin,
          target_tokens: JSON.parse(row.target_tokens) as readonly Token[],
        },
      });
    }
  },
};

const v6: Migration = {
  version: 6,
  description:
    "qa_issue_segment — an index on qa_issue(segment_id); every read of a segment's issues scanned the table (v1-spec.md §4.1, backlog #28)",
  up: (db) => {
    db.exec('CREATE INDEX qa_issue_segment ON qa_issue(segment_id);');
  },
};

/**
 * `qa_issue` and `qa_rule_setting` rebuilt with today's thirteen rules
 * (backlog #64). Defensive: no file is known to hold a narrower list,
 * but a CHECK built from a live list could have, and this repairs any
 * that does. It is also {@link rebuildTable}'s first use, ahead of the
 * widening #44 needs. Every row and id is kept; `qa_issue_segment`
 * (v6) goes with the old table and is recreated here. The DDL is v1's
 * and v3's, written out again rather than shared: a function both
 * migrations called would be a live definition, the bug this fixes.
 */
const V7_QA_RULES = [
  'tag.missing',
  'tag.extra',
  'tag.unbalanced',
  'seg.empty',
  'seg.untranslated',
  'consistency.target_differs',
  'consistency.source_differs',
  'num.missing',
  'num.altered',
  'punct.terminal',
  'punct.brackets',
  'punct.inverted',
  'punct.spacing',
] as const satisfies readonly QaRule[];

const v7: Migration = {
  version: 7,
  description:
    'qa_issue and qa_rule_setting rebuilt from a frozen rule list (db/migrate.ts, backlog #64)',
  up: (db) => {
    rebuildTable(
      db,
      'qa_issue',
      `
      CREATE TABLE qa_issue (
        id         INTEGER PRIMARY KEY,
        segment_id INTEGER NOT NULL REFERENCES segment(id),
        rule       TEXT NOT NULL CHECK (rule IN (${sqlList(V7_QA_RULES)})),
        severity   TEXT NOT NULL CHECK (severity IN (${sqlList(V1_QA_SEVERITIES)})),
        message    TEXT NOT NULL,
        dismissed  INTEGER NOT NULL DEFAULT 0,
        run_at     TEXT NOT NULL
      );
      CREATE INDEX qa_issue_segment ON qa_issue(segment_id);
    `,
    );
    rebuildTable(
      db,
      'qa_rule_setting',
      `
      CREATE TABLE qa_rule_setting (
        rule    TEXT PRIMARY KEY CHECK (rule IN (${sqlList(V7_QA_RULES)})),
        enabled INTEGER NOT NULL DEFAULT 1
      );
    `,
    );
  },
};

const v8: Migration = {
  version: 8,
  description:
    'audit_event widened with segment.split and segment.merged (v1-spec.md §7.4, backlog #30a)',
  up: (db) => {
    // Rows, ids, hashes and the append-only triggers all survive: the
    // table is rebuilt, never rewritten (`rebuildTable`, backlog #64).
    rebuildTable(db, 'audit_event', auditEventDdl(V8_AUDIT_ACTIONS));
  },
};

const v9: Migration = {
  version: 9,
  description:
    'audit_event widened with qa.dismissed and qa.reinstated (audit-spec.md §2.4, backlog #33)',
  up: (db) => {
    rebuildTable(db, 'audit_event', auditEventDdl(V9_AUDIT_ACTIONS));
  },
};

/**
 * `segment.fallback_copy` (backlog #34, v1-spec.md §3.6): the segment is
 * inside an `mc:Fallback`, the second copy of a text box, so the editor's
 * progress and vendor pay count it once. Recorded at assembly from now
 * on; a file already here is read once, from the skeleton it stored —
 * the same scan the upload count makes, and a fact of the document, so
 * nothing about it can be different on a later day.
 */
const v10: Migration = {
  version: 10,
  description:
    'segment.fallback_copy, backfilled from the skeleton each file stored (v1-spec.md §3.6, backlog #34)',
  up: (db) => {
    db.exec('ALTER TABLE segment ADD COLUMN fallback_copy INTEGER NOT NULL DEFAULT 0;');
    const mark = db.prepare(
      'UPDATE segment SET fallback_copy = 1 WHERE file_id = ? AND part = ? AND para_key = ?',
    );
    const files = db.prepare('SELECT id, skeleton FROM file').all() as Array<{
      id: number;
      skeleton: string;
    }>;
    for (const file of files) {
      for (const sk of JSON.parse(file.skeleton) as PartSkeleton[]) {
        const part = toDocPart(sk.part);
        for (const key of fallbackRegionKeys(sk)) mark.run(file.id, part, key);
      }
    }
  },
};

/**
 * `qa_issue` and `qa_rule_setting` widened with `term.glossary_mismatch`
 * (backlog #44), `rebuildTable`'s second use. The v7 DDL again with one
 * more member in a fresh literal; every row and id is kept, and the rule
 * starts enabled everywhere, `qa_rule_setting` being absence-based.
 */
const V11_QA_RULES = [
  ...V7_QA_RULES,
  'term.glossary_mismatch',
] as const satisfies readonly QaRule[];

const v11: Migration = {
  version: 11,
  description:
    'qa_issue and qa_rule_setting widened with term.glossary_mismatch (smart-glossary-spec.md §6, backlog #44)',
  up: (db) => {
    rebuildTable(
      db,
      'qa_issue',
      `
      CREATE TABLE qa_issue (
        id         INTEGER PRIMARY KEY,
        segment_id INTEGER NOT NULL REFERENCES segment(id),
        rule       TEXT NOT NULL CHECK (rule IN (${sqlList(V11_QA_RULES)})),
        severity   TEXT NOT NULL CHECK (severity IN (${sqlList(V1_QA_SEVERITIES)})),
        message    TEXT NOT NULL,
        dismissed  INTEGER NOT NULL DEFAULT 0,
        run_at     TEXT NOT NULL
      );
      CREATE INDEX qa_issue_segment ON qa_issue(segment_id);
    `,
    );
    rebuildTable(
      db,
      'qa_rule_setting',
      `
      CREATE TABLE qa_rule_setting (
        rule    TEXT PRIMARY KEY CHECK (rule IN (${sqlList(V11_QA_RULES)})),
        enabled INTEGER NOT NULL DEFAULT 1
      );
    `,
    );
  },
};

/**
 * `fuzzy_setting` (backlog #61, issue #139): the project's pre-translate
 * fuzzy threshold, one row at most. **Absence-based**, like
 * `qa_rule_setting`: no row means the default (75, `DEFAULT_FUZZY_THRESHOLD`),
 * so no existing project changes. A row with a NULL threshold is fuzzy off.
 * The range is a frozen literal, as every closed set in a migration is: it is
 * the floor and the best score a fuzzy match can have as of v12, and
 * `fuzzy-settings.test.ts` ties it to `FUZZY_FLOOR` and the top score.
 */
const v12: Migration = {
  version: 12,
  description:
    "fuzzy_setting — the project's pre-translate fuzzy threshold (v1-spec.md §6.1a, issue #139)",
  up: (db) => {
    db.exec(`
      CREATE TABLE fuzzy_setting (
        id        INTEGER PRIMARY KEY CHECK (id = 1),
        threshold INTEGER CHECK (threshold IS NULL OR threshold BETWEEN 50 AND 99)
      );
    `);
  },
};

/**
 * `portal_client_setting` (backlog #130, issue #156): which portal client this
 * project is work for, one row at most. **Absence-based**: no row is "not for
 * a portal client", so no existing project changes. It is a number the owner
 * set, never checked against `portal.sqlite` (a separate file, often a
 * separate process); what reads it treats an id nobody has a pool for as no
 * restriction.
 */
const v13: Migration = {
  version: 13,
  description:
    'portal_client_setting — the portal client a project is work for (issue #156)',
  up: (db) => {
    db.exec(`
      CREATE TABLE portal_client_setting (
        id        INTEGER PRIMARY KEY CHECK (id = 1),
        client_id INTEGER NOT NULL CHECK (client_id >= 1)
      );
    `);
  },
};

/**
 * `engine_override_setting` (backlog #133, `planning/translation-engine-spec.md`
 * D8): which draft engine this project asks for, one row at most, `off`
 * included. **Absence-based**: no row is "inherit the client's default", so no
 * existing project changes and none starts sending anything. It is only a
 * request: what may actually be used is the client's consent
 * (`platform.sqlite`), and an override to an engine the client did not
 * consent to resolves to `off` (`resolveEngine`). The closed set is a frozen
 * literal.
 */
const v14: Migration = {
  version: 14,
  description: 'engine_override_setting — the draft engine a project asks for (spec D8)',
  up: (db) => {
    db.exec(`
      CREATE TABLE engine_override_setting (
        id     INTEGER PRIMARY KEY CHECK (id = 1),
        engine TEXT NOT NULL CHECK (engine IN ('off', 'tessera', 'deepl'))
      );
    `);
  },
};

/**
 * `draft_suggestion` (backlog #135, `planning/translation-engine-spec.md` D5):
 * a draft engine's output, held **outside the segment** until a person accepts
 * it — "a suggestion is not a write" (`audit-spec.md` §4), so nothing here
 * touches `segment.target_tokens` and an unaccepted draft never reaches an
 * export. One row per segment (a new draft replaces the old); `source_hash` is
 * the segment's own at the time, so a restructure that changes the source makes
 * the row stale rather than wrong. The provenance columns are what acceptance
 * will write into `segment.target_set` (`audit-spec.md` §4); the prompt itself
 * is never stored. The row is client content, and D15's purge on a withdrawn
 * consent deletes it. `engine` is a frozen literal, as every closed set is.
 */
const v15: Migration = {
  version: 15,
  description: 'draft_suggestion — an engine draft held outside the segment (spec D5)',
  up: (db) => {
    db.exec(`
      CREATE TABLE draft_suggestion (
        segment_id    INTEGER PRIMARY KEY REFERENCES segment(id) ON DELETE CASCADE,
        source_hash   TEXT NOT NULL,
        target_tokens TEXT NOT NULL,
        engine        TEXT NOT NULL CHECK (engine IN ('tessera', 'deepl')),
        model         TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        input_sha256  TEXT NOT NULL,
        created_at    TEXT NOT NULL
      );
    `);
  },
};

/**
 * `audit_event` widened with `draft.purged` (backlog #137, D15): deleting a
 * client's unaccepted suggestions on a withdrawn consent is a change that
 * matters, so it is logged in the file whose rows it deletes. `rebuildTable`,
 * as v8 and v9: rows, ids, hashes and the append-only triggers survive.
 */
const v16: Migration = {
  version: 16,
  description: 'audit_event widened with draft.purged (spec D15, backlog #137)',
  up: (db) => {
    rebuildTable(db, 'audit_event', auditEventDdl(V16_AUDIT_ACTIONS));
  },
};

/**
 * `audit_event` widened with `tm.unit_edited` and `tm.unit_retired` (issue #151):
 * fixing or retiring a memory unit from the editor is a change that matters, and
 * a `.ctm` has no log of its own, so the project that acted records it.
 * `rebuildTable`, as v16: rows, ids, hashes and the append-only triggers survive.
 */
const v17: Migration = {
  version: 17,
  description: 'audit_event widened with tm.unit_edited and tm.unit_retired (issue #151)',
  up: (db) => {
    rebuildTable(db, 'audit_event', auditEventDdl(V17_AUDIT_ACTIONS));
  },
};

/**
 * `audit_event` widened with `project.replaced` (backlog #148b): a find-and-replace
 * run is one batch event in the file whose segments it rewrites. `rebuildTable`, as
 * v16 and v17.
 */
const v18: Migration = {
  version: 18,
  description: 'audit_event widened with project.replaced (backlog #148b)',
  up: (db) => {
    rebuildTable(db, 'audit_event', auditEventDdl(V18_AUDIT_ACTIONS));
  },
};

/**
 * `file.kind` (issue #169, v1-spec.md §3.8): what the original is, `docx` for
 * every file already here. **No CHECK constraint, like `origin`**: `file` is
 * referenced by `segment`, so `rebuildTable` refuses it, and a CHECK here
 * would make every future file type a migration the runner cannot yet do.
 * `FILE_KINDS` (`core/model/file.ts`) is the closed set the code accepts; an
 * unknown value fails at export, loudly, not at the schema.
 */
const v19: Migration = {
  version: 19,
  description:
    'file.kind, docx for every file already stored (v1-spec.md §3.8, issue #169)',
  up: (db) => {
    db.exec("ALTER TABLE file ADD COLUMN kind TEXT NOT NULL DEFAULT 'docx';");
  },
};

/**
 * `reference_file` (issue #203, `v1-spec.md` §7.9): files an owner attaches for
 * whoever works on the project, kept as rows so they travel with it and can only
 * be looked up in it. `data` is never read by a listing. `media_type` has no
 * CHECK, like `file.kind` and `origin`: the closed set is `REFERENCE_MEDIA_TYPES`
 * in `core`, and the table is new, so nothing is lost by leaving it open.
 */
const v20: Migration = {
  version: 20,
  description:
    'reference_file, and audit_event widened with reference.added and reference.removed (issue #203)',
  up: (db) => {
    db.exec(`
      CREATE TABLE reference_file (
        id         INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        label      TEXT,
        media_type TEXT NOT NULL,
        size       INTEGER NOT NULL,
        sha256     TEXT NOT NULL,
        data       BLOB NOT NULL,
        added_at   TEXT NOT NULL
      );
    `);
    rebuildTable(db, 'audit_event', auditEventDdl(V20_AUDIT_ACTIONS));
  },
};

/**
 * `segment.unit_name` and `segment.unit_notes` (`planning/software-localisation-spec.md`
 * G1, issue #351): the context an XLIFF unit carries for the person translating
 * it, read at import and never again. Both are nullable with no default, so every
 * segment already stored simply has none, and a DOCX or PPTX segment never does.
 * They are plain text, not part of any hash, and not a fact export reads: export
 * slices the original file, which still holds them byte for byte.
 */
const v21: Migration = {
  version: 21,
  description:
    'segment.unit_name and segment.unit_notes, nullable (software-localisation-spec.md G1, issue #351)',
  up: (db) => {
    db.exec('ALTER TABLE segment ADD COLUMN unit_name TEXT;');
    db.exec('ALTER TABLE segment ADD COLUMN unit_notes TEXT;');
  },
};

/**
 * `segment.unit_group` (`planning/software-localisation-spec.md` G2, issue #353):
 * the id of the XLIFF `<group>` a unit sits in, so the plural forms of one string
 * can be told apart from a repeat. Nullable with no default: a segment already
 * stored, a DOCX one and an ungrouped unit simply have none, and nothing about
 * them changes. Read at import and never again.
 */
const v22: Migration = {
  version: 22,
  description:
    'segment.unit_group, nullable (software-localisation-spec.md G2, issue #353)',
  up: (db) => {
    db.exec('ALTER TABLE segment ADD COLUMN unit_group TEXT;');
  },
};

/**
 * `qa_mode_setting` (issue #361, `planning/v1-spec.md` §7.10): whether the project runs
 * QA on every edit (live, the default) or only when asked (deferred), and how many edits
 * have landed since QA last swept the whole project. Absence-based, like
 * `qa_rule_setting`: no row is live QA, so no project that exists changes. `unswept_edits`
 * counts rather than flags so that a sweep clears only the edits it saw: one that lands
 * while a sweep runs leaves the project stale (`sweepQa`). The columns are plain
 * integers; `deferred` has no CHECK, like the other flags here, so no closed list is mistaken for one.
 */
const v23: Migration = {
  version: 23,
  description:
    'qa_mode_setting — live or deferred QA, and the edits since the last sweep (issue #361)',
  up: (db) => {
    db.exec(`
      CREATE TABLE qa_mode_setting (
        id            INTEGER PRIMARY KEY CHECK (id = 1),
        deferred      INTEGER NOT NULL,
        unswept_edits INTEGER NOT NULL DEFAULT 0 CHECK (unswept_edits >= 0)
      );
    `);
  },
};

/**
 * v24 (issue #150): `ai_usage` — what each engine reply cost, one row per reply, units only
 * (tokens, or characters for DeepL) and never text, so the owner's spend view is a sum
 * and no client content is kept a second time. Append-only by trigger, like the
 * other records here: a past run's spend cannot be edited away. `segment_id` is a plain
 * integer with no foreign key, so restructuring a file does not erase what its drafts
 * cost. The three closed sets are frozen literals (`AI_USAGE_UNITS`, `AI_USAGE_OUTCOMES`,
 * `DRAFT_ENGINES` as of this version).
 */
const v24: Migration = {
  version: 24,
  description: 'ai_usage — what each engine reply cost, units only (issue #150)',
  up: (db) => {
    db.exec(`
      CREATE TABLE ai_usage (
        id           INTEGER PRIMARY KEY,
        segment_id   INTEGER NOT NULL,
        engine       TEXT NOT NULL CHECK (engine IN ('tessera', 'deepl')),
        model        TEXT NOT NULL,
        unit         TEXT NOT NULL CHECK (unit IN ('tokens', 'characters')),
        input_units  INTEGER NOT NULL CHECK (input_units >= 0),
        output_units INTEGER NOT NULL CHECK (output_units >= 0),
        outcome      TEXT NOT NULL CHECK (outcome IN ('stored', 'rejected', 'discarded')),
        at           TEXT NOT NULL
      );
      CREATE TRIGGER ai_usage_no_update BEFORE UPDATE ON ai_usage
      BEGIN SELECT RAISE(ABORT, 'ai_usage is append-only'); END;
      CREATE TRIGGER ai_usage_no_delete BEFORE DELETE ON ai_usage
      BEGIN SELECT RAISE(ABORT, 'ai_usage is append-only'); END;
    `);
  },
};

/**
 * v25 (issue #150, `translation-engine-spec.md` D43): `ai_spend_limit` — the most a project's
 * drafts may use, at most one row per unit. **Absence-based**: no row is no limit, so no
 * existing project changes. A row per unit and not one number, because tokens and characters
 * are never added (D42). Not append-only: it is a setting, and each change is a
 * `project.setting_changed` in the project's log. The unit list is a frozen literal
 * (`AI_USAGE_UNITS` as of this version).
 */
const v25: Migration = {
  version: 25,
  description: "ai_spend_limit — a project's AI spend limit per unit (issue #150)",
  up: (db) => {
    db.exec(`
      CREATE TABLE ai_spend_limit (
        unit        TEXT PRIMARY KEY CHECK (unit IN ('tokens', 'characters')),
        limit_units INTEGER NOT NULL CHECK (limit_units >= 1)
      );
    `);
  },
};

/**
 * v26 (issue #154, `vendor-spec.md`'s #154 note): `client_price_setting` — what the client pays for
 * the project, typed by an admin, so a margin can be read against the pay that locked at delivery.
 * **Absence-based** like `portal_client_setting`: no row is no price, so no existing project changes.
 * An amount in integer micros and an ISO 4217 code: the code is checked in `client-price.ts`
 * (`isCurrencyCode`), and the CHECK here only keeps the column three capital letters. A setting, not
 * a log: each change is a `project.setting_changed` in the project's log.
 */
const v26: Migration = {
  version: 26,
  description: "client_price_setting — the client's price for the project (issue #154)",
  up: (db) => {
    db.exec(`
      CREATE TABLE client_price_setting (
        id            INTEGER PRIMARY KEY CHECK (id = 1),
        amount_micros INTEGER NOT NULL CHECK (amount_micros >= 0),
        currency      TEXT    NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]')
      );
    `);
  },
};

/**
 * v27 (issue #171, `v1-spec.md` §7.12): `segment_revision`, a second person's mark on a
 * confirmed segment, at most one per segment. The mark is the segment's `updated_at` when it
 * was given (`version`), never a status: a later write moves the segment's version and the
 * mark lapses by itself (`isRevised`), so no write path has to clear it. A merge that
 * deletes a segment deletes its mark (`ON DELETE CASCADE`, as `draft_suggestion`). Not a log:
 * the log is `audit_event`, widened here with `segment.revised` and
 * `segment.revision_withdrawn`.
 */
const v27: Migration = {
  version: 27,
  description:
    'segment_revision, and audit_event widened with segment.revised and segment.revision_withdrawn (issue #171)',
  up: (db) => {
    db.exec(`
      CREATE TABLE segment_revision (
        segment_id  INTEGER PRIMARY KEY REFERENCES segment(id) ON DELETE CASCADE,
        version     TEXT NOT NULL,
        revised_at TEXT NOT NULL
      );
    `);
    rebuildTable(db, 'audit_event', auditEventDdl(V27_AUDIT_ACTIONS));
  },
};

/**
 * v28 (issue #449, `v1-spec.md` §7.14): `revision_error`, what a reviser found wrong in a
 * segment, as one of six categories and three severities, with an optional note. A row is
 * evidence beside the segment, never a change of it: it holds the segment's version the
 * reviser read and outlives later edits (the error was the translator's, whoever fixed it).
 * Withdrawing one deletes the row; the log keeps both acts (`audit_event`, widened here). A
 * merge that deletes a segment deletes its errors, as it does its mark. The id is
 * `AUTOINCREMENT`: a withdrawal is addressed by id, and a plain rowid would give the next
 * error the id of a newest one just withdrawn, so a second reviser's stale withdrawal would
 * delete it (PR 453 review). The lists are literals, as every migration's are (backlog #64).
 */
const v28: Migration = {
  version: 28,
  description:
    'revision_error, and audit_event widened with segment.error_recorded and segment.error_withdrawn (issue #449)',
  up: (db) => {
    db.exec(`
      CREATE TABLE revision_error (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        segment_id  INTEGER NOT NULL REFERENCES segment(id) ON DELETE CASCADE,
        category    TEXT    NOT NULL CHECK (category IN ('accuracy', 'terminology', 'language', 'style', 'locale', 'markup')),
        severity    TEXT    NOT NULL CHECK (severity IN ('minor', 'major', 'critical')),
        note        TEXT    CHECK (note IS NULL OR (length(note) BETWEEN 1 AND 500)),
        version     TEXT    NOT NULL,
        recorded_at TEXT    NOT NULL
      );
      CREATE INDEX revision_error_segment ON revision_error(segment_id);
      CREATE INDEX revision_error_recorded ON revision_error(recorded_at);
    `);
    rebuildTable(db, 'audit_event', auditEventDdl(V28_AUDIT_ACTIONS));
  },
};

/**
 * v29 (issue #148, `translation-engine-spec.md` D44): `style_guide_version`, the project's
 * style guide as a list of versions, never an edit (append-only by trigger), the newest being
 * the guide in force; an empty text is the version that says there is none. A draft records
 * the version it was made with (`draft_suggestion.style_guide_version`, null for none), so a
 * suggestion is tied to the guide that produced it. The limit is a literal, as every
 * migration's is (backlog #64), tied to `STYLE_GUIDE_MAX_CHARS` by a test. A change is logged
 * as `project.setting_changed` with version numbers and never the text (client content in a
 * hashed detail cannot be erased), so the log needs no new action.
 */
const v29: Migration = {
  version: 29,
  description:
    'style_guide_version, and the guide version on draft_suggestion (issue #148)',
  up: (db) => {
    db.exec(`
      CREATE TABLE style_guide_version (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        text       TEXT    NOT NULL CHECK (length(text) <= 8000),
        sha256     TEXT    NOT NULL,
        created_at TEXT    NOT NULL
      );
      CREATE TRIGGER style_guide_version_no_update BEFORE UPDATE ON style_guide_version
      BEGIN SELECT RAISE(ABORT, 'style_guide_version is append-only'); END;
      CREATE TRIGGER style_guide_version_no_delete BEFORE DELETE ON style_guide_version
      BEGIN SELECT RAISE(ABORT, 'style_guide_version is append-only'); END;
      ALTER TABLE draft_suggestion ADD COLUMN style_guide_version INTEGER;
    `);
  },
};

/**
 * `origin` has no CHECK constraint: it is a deliberately open string
 * (`v1-spec.md` §4.3) so a future match kind — `tm_fuzzy_85`, `tm_ice` —
 * is just a new value, never a migration.
 */
export const PROJECT_MIGRATIONS: readonly Migration[] = [
  v1,
  v2,
  v3,
  v4,
  v5,
  v6,
  v7,
  v8,
  v9,
  v10,
  v11,
  v12,
  v13,
  v14,
  v15,
  v16,
  v17,
  v18,
  v19,
  v20,
  v21,
  v22,
  v23,
  v24,
  v25,
  v26,
  v27,
  v28,
  v29,
];
