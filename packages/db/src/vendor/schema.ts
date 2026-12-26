/**
 * `.ctv` vendor roster schema (`planning/vendor-spec.md` §5 and its #46
 * implementation note; backlog #46).
 *
 * One file per **owner** account, holding the vendors that owner engages
 * and what they pay them. Every closed set is a frozen literal, never the
 * live constant (`db/migrate.ts`, backlog #64): `RATE_TIERS`,
 * `CAPACITY_STATUSES` and `VENDOR_AUDIT_ACTIONS`, tied to the newest
 * snapshot by `db/check-lists.test.ts`.
 *
 * A rate is a row and never an edit: `rate_card_entry` is append-only by
 * trigger from this first migration, because a history that any caller
 * with the connection could rewrite is not one a payable can rest on.
 */

import type { VendorAuditAction } from '@cat-tool/core';
import type {
  AssignmentChannel,
  AssignmentStatus,
  CapacityStatus,
  DeadlineNoticeKind,
  DeclineReason,
  PaymentKind,
  RateTier,
  StatementEventKind,
  WebhookFilterableEvent,
} from '@cat-tool/vendor-core';
import type {
  WebhookDeliveryStatus,
  WebhookEventType,
} from '@cat-tool/vendor-core/webhook';

import { auditEventDdl } from '../audit/events.js';
import { rebuildTable, sqlList, type Migration } from '../migrate.js';

/** "CATV" — distinct from "CATM", "CATG", "CATP", "CATO" and the platform's "CATL". */
export const VENDOR_APPLICATION_ID = 0x43415456;

/** `rate_card_entry.tier` since v1: `RATE_TIERS` as of backlog #46 (provisional, see vendor-spec §5). */
const V1_RATE_TIERS = [
  'no_match',
  'fuzzy_50_74',
  'fuzzy_75_84',
  'fuzzy_85_94',
  'fuzzy_95_99',
  'exact',
  'ice',
] as const satisfies readonly RateTier[];

/** `capacity.status` since v1: `CAPACITY_STATUSES` as of backlog #46. */
const V1_CAPACITY_STATUSES = [
  'available',
  'busy',
  'away',
] as const satisfies readonly CapacityStatus[];

/** `audit_event.action` since v1: `VENDOR_AUDIT_ACTIONS` as of backlog #46. */
const V1_AUDIT_ACTIONS = [
  'vendor.added',
  'vendor.profile_changed',
  'vendor.rate_set',
] as const satisfies readonly VendorAuditAction[];

const v1: Migration = {
  version: 1,
  description: 'initial vendor roster schema (vendor-spec.md §5, backlog #46)',
  up: (db) => {
    db.exec(`
      CREATE TABLE vendor_file (
        id             INTEGER PRIMARY KEY CHECK (id = 1),
        uuid           TEXT    NOT NULL UNIQUE,
        created_at     TEXT    NOT NULL,
        format_version INTEGER NOT NULL,
        generator      TEXT    NOT NULL
      );

      -- A vendor is a roster entry keyed by its platform account. The
      -- account id is installation-local, like an audit actor id; the
      -- email stays in the account, never copied here.
      CREATE TABLE vendor (
        id           INTEGER PRIMARY KEY,
        account_id   INTEGER NOT NULL UNIQUE,
        display_name TEXT,
        created_at   TEXT    NOT NULL,
        updated_at   TEXT    NOT NULL
      );

      -- Language pairs by primary subtag: en-GB and en-US into de are one pair.
      CREATE TABLE vendor_language (
        vendor_id INTEGER NOT NULL REFERENCES vendor(id),
        src_lang  TEXT    NOT NULL,
        tgt_lang  TEXT    NOT NULL,
        PRIMARY KEY (vendor_id, src_lang, tgt_lang)
      ) WITHOUT ROWID;

      CREATE TABLE vendor_specialty (
        vendor_id INTEGER NOT NULL REFERENCES vendor(id),
        tag       TEXT    NOT NULL,
        PRIMARY KEY (vendor_id, tag)
      ) WITHOUT ROWID;

      -- The rate in force at a date is the latest entry effective on or
      -- before it. Money is an integer: millionths of a currency unit per word.
      CREATE TABLE rate_card_entry (
        id             INTEGER PRIMARY KEY,
        vendor_id      INTEGER NOT NULL REFERENCES vendor(id),
        src_lang       TEXT    NOT NULL,
        tgt_lang       TEXT    NOT NULL,
        tier           TEXT    NOT NULL CHECK (tier IN (${sqlList(V1_RATE_TIERS)})),
        rate_micros    INTEGER NOT NULL CHECK (rate_micros >= 0),
        currency       TEXT    NOT NULL CHECK (length(currency) = 3),
        effective_from TEXT    NOT NULL CHECK (length(effective_from) = 10),
        created_at     TEXT    NOT NULL
      );
      CREATE INDEX rate_card_lookup
        ON rate_card_entry(vendor_id, src_lang, tgt_lang, tier, effective_from, id);

      CREATE TRIGGER rate_card_entry_no_update BEFORE UPDATE ON rate_card_entry BEGIN
        SELECT RAISE(ABORT, 'rate_card_entry is append-only');
      END;
      CREATE TRIGGER rate_card_entry_no_delete BEFORE DELETE ON rate_card_entry BEGIN
        SELECT RAISE(ABORT, 'rate_card_entry is append-only');
      END;

      -- One row per vendor, the current status only (decision 8).
      CREATE TABLE capacity (
        vendor_id INTEGER PRIMARY KEY REFERENCES vendor(id),
        status    TEXT    NOT NULL CHECK (status IN (${sqlList(V1_CAPACITY_STATUSES)})),
        note      TEXT,
        set_at    TEXT    NOT NULL,
        set_by    INTEGER
      );
    `);
    db.exec(auditEventDdl(V1_AUDIT_ACTIONS));
  },
};

/** `assignment.status` and the event's statuses since v2: `ASSIGNMENT_STATUSES` as of backlog #48. */
const V2_ASSIGNMENT_STATUSES = [
  'offered',
  'pool_open',
  'claimed',
  'accepted',
  'declined',
  'in_progress',
  'delivered',
  'reviewed',
] as const satisfies readonly AssignmentStatus[];

/** `assignment.channel` since v2: `ASSIGNMENT_CHANNELS` as of backlog #48. */
const V2_ASSIGNMENT_CHANNELS = [
  'direct',
  'pool',
] as const satisfies readonly AssignmentChannel[];

/**
 * Assignments (vendor-spec.md §4, its #48 implementation note). One job
 * for one project of this owner; the `vendor` is null only while the job
 * is `pool_open`. `assignment_event` is the whole record of a transition,
 * with a required actor and append-only by trigger from the first
 * migration (audit-spec.md §8.2), `order_event`'s way.
 */
const v2: Migration = {
  version: 2,
  description: 'assignment, assignment_pool_member, assignment_event (backlog #48)',
  up: (db) => {
    db.exec(`
      CREATE TABLE assignment (
        id            INTEGER PRIMARY KEY,
        project_name  TEXT    NOT NULL,
        channel       TEXT    NOT NULL CHECK (channel IN (${sqlList(V2_ASSIGNMENT_CHANNELS)})),
        status        TEXT    NOT NULL CHECK (status IN (${sqlList(V2_ASSIGNMENT_STATUSES)})),
        vendor_id     INTEGER REFERENCES vendor(id),
        deadline      TEXT,
        instructions  TEXT,
        reopened_from INTEGER REFERENCES assignment(id),
        created_at    TEXT    NOT NULL,
        updated_at    TEXT    NOT NULL,
        -- A pool job has no vendor until one claims it; every other status has one.
        CHECK ((status = 'pool_open') = (vendor_id IS NULL))
      );
      CREATE INDEX assignment_vendor ON assignment(vendor_id, status);
      CREATE INDEX assignment_project ON assignment(project_name);

      -- The vendors eligible to claim a pool job. Kept after the claim:
      -- the record of who could have.
      CREATE TABLE assignment_pool_member (
        assignment_id INTEGER NOT NULL REFERENCES assignment(id),
        vendor_id     INTEGER NOT NULL REFERENCES vendor(id),
        PRIMARY KEY (assignment_id, vendor_id)
      ) WITHOUT ROWID;

      CREATE TABLE assignment_event (
        id            INTEGER PRIMARY KEY,
        assignment_id INTEGER NOT NULL REFERENCES assignment(id),
        from_status   TEXT CHECK (from_status IN (${sqlList(V2_ASSIGNMENT_STATUSES)})),
        to_status     TEXT NOT NULL CHECK (to_status IN (${sqlList(V2_ASSIGNMENT_STATUSES)})),
        actor         TEXT NOT NULL,
        actor_label   TEXT,
        note          TEXT,
        at            TEXT NOT NULL
      );
      CREATE INDEX assignment_event_assignment ON assignment_event(assignment_id, id);

      CREATE TRIGGER assignment_event_no_delete BEFORE DELETE ON assignment_event BEGIN
        SELECT RAISE(ABORT, 'assignment_event is append-only');
      END;
      -- The one permitted UPDATE: erasing a person's display label, as
      -- audit_event's trigger allows (audit-spec.md §5).
      CREATE TRIGGER assignment_event_no_update BEFORE UPDATE ON assignment_event
      WHEN NEW.id IS NOT OLD.id OR NEW.assignment_id IS NOT OLD.assignment_id
        OR NEW.from_status IS NOT OLD.from_status OR NEW.to_status IS NOT OLD.to_status
        OR NEW.actor IS NOT OLD.actor OR NEW.note IS NOT OLD.note OR NEW.at IS NOT OLD.at
        OR NEW.actor_label IS NOT '[erased]'
      BEGIN SELECT RAISE(ABORT, 'assignment_event is append-only'); END;
    `);
  },
};

/** `assignment_analysis.tier` since v3: `RATE_TIERS` as of backlog #116 (provisional, see vendor-spec §5). */
const V3_RATE_TIERS = [
  'no_match',
  'fuzzy_50_74',
  'fuzzy_75_84',
  'fuzzy_85_94',
  'fuzzy_95_99',
  'exact',
  'ice',
] as const satisfies readonly RateTier[];

/**
 * The match-tier analysis frozen with an assignment (vendor-spec.md decision
 * 10, backlog #116): words per tier as they stood when the job was offered.
 * A segment's tier cannot be read later, because an edit clears its origin,
 * so this is the only place the payable's words can come from. Immutable by
 * trigger: a re-analysis is a new assignment, never an edit. A tier with no
 * words has no row; `analysed_at` says an analysis was made at all (an empty
 * project has no rows and is still analysed).
 */
const v3: Migration = {
  version: 3,
  description: 'assignment_analysis: the tier breakdown frozen at offer (backlog #116)',
  up: (db) => {
    db.exec(`
      ALTER TABLE assignment ADD COLUMN analysed_at TEXT;

      CREATE TABLE assignment_analysis (
        assignment_id INTEGER NOT NULL REFERENCES assignment(id),
        tier          TEXT    NOT NULL CHECK (tier IN (${sqlList(V3_RATE_TIERS)})),
        words         INTEGER NOT NULL CHECK (words > 0),
        PRIMARY KEY (assignment_id, tier)
      ) WITHOUT ROWID;

      CREATE TRIGGER assignment_analysis_no_update BEFORE UPDATE ON assignment_analysis
      BEGIN SELECT RAISE(ABORT, 'assignment_analysis is frozen at offer'); END;
      CREATE TRIGGER assignment_analysis_no_delete BEFORE DELETE ON assignment_analysis
      BEGIN SELECT RAISE(ABORT, 'assignment_analysis is frozen at offer'); END;
    `);
  },
};

/** `assignment_payable_line.tier` since v4: `RATE_TIERS` as of backlog #120 (provisional, see vendor-spec §5). */
const V4_RATE_TIERS = [
  'no_match',
  'fuzzy_50_74',
  'fuzzy_75_84',
  'fuzzy_85_94',
  'fuzzy_95_99',
  'exact',
  'ice',
] as const satisfies readonly RateTier[];

/**
 * The payable locked at delivery (vendor-spec.md decision 10 and its #120
 * note): the amount and its lines, written in the delivery's own transaction
 * and immutable by trigger. A tier with no rate has a null rate and no
 * amount, and `complete = 0` says the vendor was not fully priced. A job
 * delivered with nothing to price has no row at all.
 */
const v4: Migration = {
  version: 4,
  description:
    'assignment_payable and its lines: the payable locked at delivery (backlog #120)',
  up: (db) => {
    db.exec(`
      CREATE TABLE assignment_payable (
        assignment_id INTEGER PRIMARY KEY REFERENCES assignment(id),
        currency      TEXT,
        words         INTEGER NOT NULL CHECK (words >= 0),
        total_micros  INTEGER NOT NULL CHECK (total_micros >= 0),
        complete      INTEGER NOT NULL,
        locked_at     TEXT    NOT NULL
      );

      CREATE TABLE assignment_payable_line (
        assignment_id INTEGER NOT NULL REFERENCES assignment(id),
        tier          TEXT    NOT NULL CHECK (tier IN (${sqlList(V4_RATE_TIERS)})),
        words         INTEGER NOT NULL CHECK (words > 0),
        rate_micros   INTEGER CHECK (rate_micros IS NULL OR rate_micros >= 0),
        amount_micros INTEGER NOT NULL CHECK (amount_micros >= 0),
        PRIMARY KEY (assignment_id, tier)
      ) WITHOUT ROWID;

      CREATE TRIGGER assignment_payable_no_update BEFORE UPDATE ON assignment_payable
      BEGIN SELECT RAISE(ABORT, 'assignment_payable is locked at delivery'); END;
      CREATE TRIGGER assignment_payable_no_delete BEFORE DELETE ON assignment_payable
      BEGIN SELECT RAISE(ABORT, 'assignment_payable is locked at delivery'); END;
      CREATE TRIGGER assignment_payable_line_no_update BEFORE UPDATE ON assignment_payable_line
      BEGIN SELECT RAISE(ABORT, 'assignment_payable is locked at delivery'); END;
      CREATE TRIGGER assignment_payable_line_no_delete BEFORE DELETE ON assignment_payable_line
      BEGIN SELECT RAISE(ABORT, 'assignment_payable is locked at delivery'); END;
    `);
  },
};

/** `assignment_payment_event.kind` since v5: `PAYMENT_KINDS` as of backlog #112. */
const V5_PAYMENT_KINDS = ['paid', 'reopened'] as const satisfies readonly PaymentKind[];

/** `audit_event.action` since v5: `VENDOR_AUDIT_ACTIONS` as of backlog #112. */
const V5_AUDIT_ACTIONS = [
  'vendor.added',
  'vendor.profile_changed',
  'vendor.rate_set',
  'payables.exported',
] as const satisfies readonly VendorAuditAction[];

/**
 * Payments against the payable locked at delivery (vendor-spec.md, its #112
 * note). The payable stays immutable; a payment is an event beside it, with a
 * required actor and append-only by trigger from this first migration
 * (`assignment_event`'s way). A payable's state is its latest event. `paid_on`
 * is the date the owner states, present for `paid` and absent for `reopened`.
 * The audit log gains `payables.exported`, so `audit_event` is rebuilt with the
 * widened CHECK (`rebuildTable`, backlog #64).
 */
const v5: Migration = {
  version: 5,
  description:
    'assignment_payment_event and the payables.exported audit action (backlog #112)',
  up: (db) => {
    db.exec(`
      CREATE TABLE assignment_payment_event (
        id            INTEGER PRIMARY KEY,
        assignment_id INTEGER NOT NULL REFERENCES assignment_payable(assignment_id),
        kind          TEXT    NOT NULL CHECK (kind IN (${sqlList(V5_PAYMENT_KINDS)})),
        paid_on       TEXT    CHECK (paid_on IS NULL OR length(paid_on) = 10),
        actor         TEXT    NOT NULL,
        actor_label   TEXT,
        note          TEXT,
        at            TEXT    NOT NULL,
        CHECK ((kind = 'paid') = (paid_on IS NOT NULL))
      );
      CREATE INDEX assignment_payment_event_assignment
        ON assignment_payment_event(assignment_id, id);

      CREATE TRIGGER assignment_payment_event_no_delete
      BEFORE DELETE ON assignment_payment_event BEGIN
        SELECT RAISE(ABORT, 'assignment_payment_event is append-only');
      END;
      -- The one permitted UPDATE: erasing a person's display label, as
      -- assignment_event's trigger allows (audit-spec.md §5).
      CREATE TRIGGER assignment_payment_event_no_update
      BEFORE UPDATE ON assignment_payment_event
      WHEN NEW.id IS NOT OLD.id OR NEW.assignment_id IS NOT OLD.assignment_id
        OR NEW.kind IS NOT OLD.kind OR NEW.paid_on IS NOT OLD.paid_on
        OR NEW.actor IS NOT OLD.actor OR NEW.note IS NOT OLD.note OR NEW.at IS NOT OLD.at
        OR NEW.actor_label IS NOT '[erased]'
      BEGIN SELECT RAISE(ABORT, 'assignment_payment_event is append-only'); END;
    `);
    rebuildTable(db, 'audit_event', auditEventDdl(V5_AUDIT_ACTIONS));
  },
};

/** `webhook_delivery.event_type` since v6: `WEBHOOK_EVENT_TYPES` as of backlog #125. */
const V6_WEBHOOK_EVENT_TYPES = [
  'assignment.offered',
  'assignment.pool_open',
  'assignment.claimed',
  'assignment.accepted',
  'assignment.declined',
  'assignment.in_progress',
  'assignment.delivered',
  'assignment.reviewed',
  'payable.locked',
  'ping',
] as const satisfies readonly WebhookEventType[];

/** `webhook_delivery.status` since v6: `WEBHOOK_DELIVERY_STATUSES` as of backlog #125. */
const V6_WEBHOOK_DELIVERY_STATUSES = [
  'pending',
  'delivered',
  'failed',
] as const satisfies readonly WebhookDeliveryStatus[];

/** `audit_event.action` since v6: `VENDOR_AUDIT_ACTIONS` as of backlog #125. */
const V6_AUDIT_ACTIONS = [
  'vendor.added',
  'vendor.profile_changed',
  'vendor.rate_set',
  'payables.exported',
  'webhook.created',
  'webhook.deleted',
] as const satisfies readonly VendorAuditAction[];

/**
 * Signed webhooks for the vendor events (vendor-spec.md, its #125 note). An
 * endpoint is a URL the owner registered with the secret that signs what is
 * sent to it; a delivery is one queued POST, written in the same transaction
 * as the `assignment_event` it reports, so a committed event is delivered at
 * least once and a rolled-back one never is. `body` is the exact JSON sent and
 * is never edited; only the attempt bookkeeping moves. The audit log gains
 * `webhook.created` and `webhook.deleted`, so `audit_event` is rebuilt with the
 * widened CHECK (`rebuildTable`, backlog #64).
 */
const v6: Migration = {
  version: 6,
  description:
    'webhook_endpoint, webhook_delivery and the webhook audit actions (backlog #125)',
  up: (db) => {
    db.exec(`
      CREATE TABLE webhook_endpoint (
        id         INTEGER PRIMARY KEY,
        url        TEXT    NOT NULL,
        -- The host alone, which is all the list and the audit log show: the
        -- path and query may carry a token.
        host       TEXT    NOT NULL,
        -- Kept, not hashed, because signing needs it (vendor-spec.md #125).
        secret     TEXT    NOT NULL,
        created_at TEXT    NOT NULL
      );

      CREATE TABLE webhook_delivery (
        id              TEXT    PRIMARY KEY,
        endpoint_id     INTEGER NOT NULL REFERENCES webhook_endpoint(id),
        event_type      TEXT    NOT NULL CHECK (event_type IN (${sqlList(V6_WEBHOOK_EVENT_TYPES)})),
        body            TEXT    NOT NULL,
        status          TEXT    NOT NULL CHECK (status IN (${sqlList(V6_WEBHOOK_DELIVERY_STATUSES)})),
        attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        next_attempt_at TEXT    NOT NULL,
        last_status     INTEGER,
        last_error      TEXT,
        created_at      TEXT    NOT NULL,
        settled_at      TEXT
      );
      CREATE INDEX webhook_delivery_due
        ON webhook_delivery(next_attempt_at) WHERE status = 'pending';
      CREATE INDEX webhook_delivery_endpoint
        ON webhook_delivery(endpoint_id, status);
    `);
    rebuildTable(db, 'audit_event', auditEventDdl(V6_AUDIT_ACTIONS));
  },
};

/** `webhook_delivery.event_type` since v7: v6's list plus the two deadline notices (issue #155). */
const V7_WEBHOOK_EVENT_TYPES = [
  'assignment.offered',
  'assignment.pool_open',
  'assignment.claimed',
  'assignment.accepted',
  'assignment.declined',
  'assignment.in_progress',
  'assignment.delivered',
  'assignment.reviewed',
  'assignment.deadline_soon',
  'assignment.overdue',
  'payable.locked',
  'ping',
] as const satisfies readonly WebhookEventType[];

/** `assignment_notice.kind` since v7: `DEADLINE_NOTICE_KINDS` as of issue #155. */
const V7_NOTICE_KINDS = [
  'deadline_soon',
  'overdue',
] as const satisfies readonly DeadlineNoticeKind[];

/** `audit_event.action` since v7: `VENDOR_AUDIT_ACTIONS` as of issue #155. */
const V7_AUDIT_ACTIONS = [
  ...V6_AUDIT_ACTIONS,
  'webhook.reminder_changed',
] as const satisfies readonly VendorAuditAction[];

/**
 * The deadline clock (vendor-spec.md, its #155 note). `assignment_notice` is
 * one row per (assignment, kind), unique, so a notice fires once and a restart
 * cannot repeat it; `notice_setting` is the owner's reminder lead, **absence-
 * based** like `qa_rule_setting` (no row is 24 hours, so an existing roster
 * changes nothing; 0 is off). `webhook_delivery` is rebuilt to widen its
 * `event_type` CHECK (nothing references it) and `audit_event` for the new
 * `webhook.reminder_changed` (`rebuildTable`, backlog #64).
 */
const v7: Migration = {
  version: 7,
  description:
    'assignment_notice, notice_setting and the deadline webhook events (issue #155)',
  up: (db) => {
    db.exec(`
      CREATE TABLE assignment_notice (
        assignment_id INTEGER NOT NULL REFERENCES assignment(id),
        kind          TEXT    NOT NULL CHECK (kind IN (${sqlList(V7_NOTICE_KINDS)})),
        fired_at      TEXT    NOT NULL,
        PRIMARY KEY (assignment_id, kind)
      );

      CREATE TABLE notice_setting (
        id                  INTEGER PRIMARY KEY CHECK (id = 1),
        -- 0 is off; the ceiling is 30 days (MAX_REMINDER_LEAD_HOURS as of v7).
        reminder_lead_hours INTEGER NOT NULL CHECK (reminder_lead_hours BETWEEN 0 AND 720)
      );
    `);
    rebuildTable(
      db,
      'webhook_delivery',
      `CREATE TABLE webhook_delivery (
        id              TEXT    PRIMARY KEY,
        endpoint_id     INTEGER NOT NULL REFERENCES webhook_endpoint(id),
        event_type      TEXT    NOT NULL CHECK (event_type IN (${sqlList(V7_WEBHOOK_EVENT_TYPES)})),
        body            TEXT    NOT NULL,
        status          TEXT    NOT NULL CHECK (status IN (${sqlList(V6_WEBHOOK_DELIVERY_STATUSES)})),
        attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        next_attempt_at TEXT    NOT NULL,
        last_status     INTEGER,
        last_error      TEXT,
        created_at      TEXT    NOT NULL,
        settled_at      TEXT
      );
      CREATE INDEX webhook_delivery_due
        ON webhook_delivery(next_attempt_at) WHERE status = 'pending';
      CREATE INDEX webhook_delivery_endpoint
        ON webhook_delivery(endpoint_id, status);`,
    );
    rebuildTable(db, 'audit_event', auditEventDdl(V7_AUDIT_ACTIONS));
  },
};

/** `audit_event.action` since v8: `VENDOR_AUDIT_ACTIONS` as of issue #156. */
const V8_AUDIT_ACTIONS = [
  ...V7_AUDIT_ACTIONS,
  'client_pool.changed',
] as const satisfies readonly VendorAuditAction[];

/**
 * A portal client's vendor pool (backlog #130, vendor-spec.md's #156 note): the
 * roster entries an owner has approved for that client's work, **absence-based**
 * (a client with no rows has no restriction, so no existing roster changes). The
 * client id is the owner's number for a portal client, never checked against
 * `portal.sqlite`. `audit_event` is rebuilt for `client_pool.changed`.
 */
const v8: Migration = {
  version: 8,
  description: 'client_pool_member — a portal client’s vendor pool (issue #156)',
  up: (db) => {
    db.exec(`
      CREATE TABLE client_pool_member (
        portal_client_id INTEGER NOT NULL CHECK (portal_client_id >= 1),
        vendor_id        INTEGER NOT NULL REFERENCES vendor(id),
        PRIMARY KEY (portal_client_id, vendor_id)
      ) WITHOUT ROWID;
    `);
    rebuildTable(db, 'audit_event', auditEventDdl(V8_AUDIT_ACTIONS));
  },
};

/**
 * v9 (issue #156): `time_off` — the periods a vendor has said they are off, calendar
 * days both ends included. Beside `capacity` and kept like it: the current list only,
 * replaced whole by its vendor, never audited (decision 8 declines a capacity history).
 * Read by the advisory eligibility, which names a vendor whose time off meets a job's
 * days; nothing is refused for it.
 */
const v9: Migration = {
  version: 9,
  description: 'time_off — the periods a vendor is off (issue #156)',
  up: (db) => {
    db.exec(`
      CREATE TABLE time_off (
        vendor_id INTEGER NOT NULL REFERENCES vendor(id),
        starts_on TEXT    NOT NULL CHECK (starts_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        ends_on   TEXT    NOT NULL CHECK (ends_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        CHECK (ends_on >= starts_on),
        PRIMARY KEY (vendor_id, starts_on, ends_on)
      ) WITHOUT ROWID;
    `);
  },
};

/** `audit_event.action` since v10: `VENDOR_AUDIT_ACTIONS` as of issue #403. */
const V10_AUDIT_ACTIONS = [
  ...V8_AUDIT_ACTIONS,
  'client_pool.overridden',
] as const satisfies readonly VendorAuditAction[];

/**
 * v10 (issue #403): a client's pool holds at offer time, and an owner's
 * override of it is logged, so `audit_event` is rebuilt for
 * `client_pool.overridden` (`rebuildTable`, backlog #64). No data changes.
 */
const v10: Migration = {
  version: 10,
  description: 'client_pool.overridden in the roster log (issue #403)',
  up: (db) => {
    rebuildTable(db, 'audit_event', auditEventDdl(V10_AUDIT_ACTIONS));
  },
};

/**
 * v11 (issue #197): the rest of the vendor record. An assignment keeps the language
 * pair it was offered in (primary subtags), both or neither and never changed once
 * written, as the analysis is frozen at offer: the project file can change or go. A
 * job's blocking QA findings at delivery go in `assignment_delivery_qa`, written in the
 * delivery's own transaction and immutable by trigger, as the payable is. Older jobs
 * keep null pairs and no QA row: the record leaves them out of those samples.
 */
const v11: Migration = {
  version: 11,
  description: 'the pair frozen at offer and the QA count at delivery (issue #197)',
  up: (db) => {
    db.exec(`
      ALTER TABLE assignment ADD COLUMN src_lang TEXT;
      ALTER TABLE assignment ADD COLUMN tgt_lang TEXT;

      CREATE TRIGGER assignment_pair_whole BEFORE INSERT ON assignment
      WHEN (NEW.src_lang IS NULL) != (NEW.tgt_lang IS NULL)
        OR NEW.src_lang = '' OR NEW.tgt_lang = ''
      BEGIN SELECT RAISE(ABORT, 'an assignment has both languages of its pair or neither'); END;
      CREATE TRIGGER assignment_pair_frozen BEFORE UPDATE ON assignment
      WHEN NEW.src_lang IS NOT OLD.src_lang OR NEW.tgt_lang IS NOT OLD.tgt_lang
      BEGIN SELECT RAISE(ABORT, 'an assignment''s pair is frozen at offer'); END;

      CREATE TABLE assignment_delivery_qa (
        assignment_id INTEGER PRIMARY KEY REFERENCES assignment(id),
        blocking      INTEGER NOT NULL CHECK (blocking >= 0),
        counted_at    TEXT    NOT NULL
      );
      CREATE TRIGGER assignment_delivery_qa_no_update BEFORE UPDATE ON assignment_delivery_qa
      BEGIN SELECT RAISE(ABORT, 'assignment_delivery_qa is fixed at delivery'); END;
      CREATE TRIGGER assignment_delivery_qa_no_delete BEFORE DELETE ON assignment_delivery_qa
      BEGIN SELECT RAISE(ABORT, 'assignment_delivery_qa is fixed at delivery'); END;
    `);
  },
};

/** `webhook_endpoint_event.event_type` since v12: `WEBHOOK_FILTERABLE_EVENTS` as of issue #206. */
const V12_FILTERABLE_EVENTS = [
  'assignment.offered',
  'assignment.pool_open',
  'assignment.claimed',
  'assignment.accepted',
  'assignment.declined',
  'assignment.in_progress',
  'assignment.delivered',
  'assignment.reviewed',
  'assignment.deadline_soon',
  'assignment.overdue',
  'payable.locked',
] as const satisfies readonly WebhookFilterableEvent[];

/** `audit_event.action` since v12: `VENDOR_AUDIT_ACTIONS` as of issue #206. */
const V12_AUDIT_ACTIONS = [
  ...V10_AUDIT_ACTIONS,
  'webhook.events_changed',
  'webhook.redelivered',
] as const satisfies readonly VendorAuditAction[];

/**
 * v12 (issue #206, vendor-spec.md's #206 note): an endpoint's event filter,
 * **absence-based** (an endpoint with no rows is sent every event, so no existing
 * endpoint changes). `ping` is not a choice: a test is always sent. `audit_event`
 * is rebuilt for `webhook.events_changed` and `webhook.redelivered`
 * (`rebuildTable`, backlog #64).
 */
const v12: Migration = {
  version: 12,
  description: 'webhook_endpoint_event — an endpoint’s event filter (issue #206)',
  up: (db) => {
    db.exec(`
      CREATE TABLE webhook_endpoint_event (
        endpoint_id INTEGER NOT NULL REFERENCES webhook_endpoint(id),
        event_type  TEXT    NOT NULL CHECK (event_type IN (${sqlList(V12_FILTERABLE_EVENTS)})),
        PRIMARY KEY (endpoint_id, event_type)
      ) WITHOUT ROWID;
    `);
    rebuildTable(db, 'audit_event', auditEventDdl(V12_AUDIT_ACTIONS));
  },
};

/** `assignment_decline.reason` since v13: `DECLINE_REASONS` as of issue #423. */
const V13_DECLINE_REASONS = [
  'no_capacity',
  'rate',
  'subject',
  'language_pair',
  'other',
] as const satisfies readonly DeclineReason[];

/**
 * v13 (issue #423, vendor-spec.md's #423 note): the specialty named at offer, frozen on
 * the assignment as the pair is (non-empty when set, never changed once written), and the
 * reason a vendor gave for a decline, one row per declined job and immutable, written in
 * the decline's own transaction. Absence is meaningful in both: no specialty named, no
 * reason given. Older jobs keep neither.
 */
const v13: Migration = {
  version: 13,
  description: 'the specialty frozen at offer and a decline’s reason (issue #423)',
  up: (db) => {
    db.exec(`
      ALTER TABLE assignment ADD COLUMN specialty TEXT;

      CREATE TRIGGER assignment_specialty_named BEFORE INSERT ON assignment
      WHEN NEW.specialty = ''
      BEGIN SELECT RAISE(ABORT, 'an assignment''s specialty is named or null'); END;
      CREATE TRIGGER assignment_specialty_frozen BEFORE UPDATE ON assignment
      WHEN NEW.specialty IS NOT OLD.specialty
      BEGIN SELECT RAISE(ABORT, 'an assignment''s specialty is frozen at offer'); END;

      CREATE TABLE assignment_decline (
        assignment_id INTEGER PRIMARY KEY REFERENCES assignment(id),
        reason        TEXT    NOT NULL CHECK (reason IN (${sqlList(V13_DECLINE_REASONS)})),
        at            TEXT    NOT NULL
      );
      CREATE TRIGGER assignment_decline_of_a_decline BEFORE INSERT ON assignment_decline
      WHEN (SELECT status FROM assignment WHERE id = NEW.assignment_id) IS NOT 'declined'
      BEGIN SELECT RAISE(ABORT, 'a decline reason is for a declined assignment'); END;
      CREATE TRIGGER assignment_decline_no_update BEFORE UPDATE ON assignment_decline
      BEGIN SELECT RAISE(ABORT, 'assignment_decline is fixed at the decline'); END;
      CREATE TRIGGER assignment_decline_no_delete BEFORE DELETE ON assignment_decline
      BEGIN SELECT RAISE(ABORT, 'assignment_decline is fixed at the decline'); END;
    `);
  },
};

/**
 * v14 (issue #429, vendor-spec.md's #429 note): a cascading pool post. Each member row
 * may carry its group and the instant that group may claim, both null on a plain post
 * (every older row). An instant rather than a wait, so a decline's repost copies the rows
 * and the cascade carries on where it was. The groups' upper bound is the code's
 * (`MAX_CASCADE_GROUPS`), not frozen here.
 */
const v14: Migration = {
  version: 14,
  description: 'a cascading pool post: a member’s group and when it opens (issue #429)',
  up: (db) => {
    db.exec(`
      ALTER TABLE assignment_pool_member ADD COLUMN cascade_group INTEGER CHECK (cascade_group >= 1);
      ALTER TABLE assignment_pool_member ADD COLUMN opens_at TEXT;

      CREATE TRIGGER assignment_pool_member_cascade_whole BEFORE INSERT ON assignment_pool_member
      WHEN (NEW.cascade_group IS NULL) <> (NEW.opens_at IS NULL)
      BEGIN SELECT RAISE(ABORT, 'a cascade member has both a group and an opening time'); END;
      CREATE TRIGGER assignment_pool_member_cascade_frozen BEFORE UPDATE ON assignment_pool_member
      WHEN NEW.cascade_group IS NOT OLD.cascade_group OR NEW.opens_at IS NOT OLD.opens_at
      BEGIN SELECT RAISE(ABORT, 'a cascade member''s group is fixed at the post'); END;
    `);
  },
};

/** `payable_statement_event.kind` since v15: `STATEMENT_EVENT_KINDS` as of issue #158. */
const V15_STATEMENT_EVENT_KINDS = [
  'confirmed',
  'disputed',
  'withdrawn',
] as const satisfies readonly StatementEventKind[];

/** `audit_event.action` since v16: v12's list, and `vendor.error_scoring_changed` (issue #449). */
const V16_AUDIT_ACTIONS = [
  ...V12_AUDIT_ACTIONS,
  'vendor.error_scoring_changed',
] as const satisfies readonly VendorAuditAction[];

/**
 * v16 (issue #449, vendor-spec.md's #449 note): a job's revision errors, counted when the PM
 * signs it off and immutable by trigger, as the QA count at delivery is. A job signed off
 * with no error has its `assignment_revision_count` row and no cell; a job whose errors
 * could not be counted (signed off before v16, or its project unreadable) has neither, so
 * it is outside the sample, never clean. `error_scoring_setting` is the tenant's weights and
 * pass mark, **absence-based**: no row is the defaults and no pass mark. The score is never
 * stored: it is read from the counts under the weights in force, so every vendor is read
 * under one rule. The lists are literals (backlog #64).
 */
const v16: Migration = {
  version: 16,
  description:
    'revision errors counted at sign-off, and the error scoring setting (issue #449)',
  up: (db) => {
    db.exec(`
      CREATE TABLE assignment_revision_count (
        assignment_id INTEGER PRIMARY KEY REFERENCES assignment(id),
        counted_at    TEXT    NOT NULL
      );
      CREATE TABLE assignment_revision_error (
        assignment_id INTEGER NOT NULL REFERENCES assignment_revision_count(assignment_id),
        category      TEXT    NOT NULL CHECK (category IN ('accuracy', 'terminology', 'language', 'style', 'locale', 'markup')),
        severity      TEXT    NOT NULL CHECK (severity IN ('minor', 'major', 'critical')),
        count         INTEGER NOT NULL CHECK (count > 0),
        PRIMARY KEY (assignment_id, category, severity)
      ) WITHOUT ROWID;
      CREATE TRIGGER assignment_revision_count_no_update BEFORE UPDATE ON assignment_revision_count
      BEGIN SELECT RAISE(ABORT, 'revision errors are fixed at sign-off'); END;
      CREATE TRIGGER assignment_revision_count_no_delete BEFORE DELETE ON assignment_revision_count
      BEGIN SELECT RAISE(ABORT, 'revision errors are fixed at sign-off'); END;
      CREATE TRIGGER assignment_revision_error_no_update BEFORE UPDATE ON assignment_revision_error
      BEGIN SELECT RAISE(ABORT, 'revision errors are fixed at sign-off'); END;
      CREATE TRIGGER assignment_revision_error_no_delete BEFORE DELETE ON assignment_revision_error
      BEGIN SELECT RAISE(ABORT, 'revision errors are fixed at sign-off'); END;

      CREATE TABLE error_scoring_setting (
        id              INTEGER PRIMARY KEY CHECK (id = 1),
        minor_weight    INTEGER NOT NULL CHECK (minor_weight BETWEEN 0 AND 100),
        major_weight    INTEGER NOT NULL CHECK (major_weight BETWEEN 0 AND 100),
        critical_weight INTEGER NOT NULL CHECK (critical_weight BETWEEN 0 AND 100),
        pass_mark       REAL    CHECK (pass_mark IS NULL OR pass_mark BETWEEN 0 AND 1000),
        CHECK (minor_weight <= major_weight AND major_weight <= critical_weight)
      );
    `);
    rebuildTable(db, 'audit_event', auditEventDdl(V16_AUDIT_ACTIONS));
  },
};

/**
 * v15 (issue #158, vendor-spec.md's #158 note): a statement of a vendor's locked payables for a
 * period, which the vendor confirms or disputes. The statement and its lines are fixed when issued
 * (each payable is itself immutable, so its amounts cannot move); what happens to it is an
 * append-only event with a required actor, the payment events' way, and its state is the latest
 * event. A payable is on one live statement at most: the line's trigger refuses one that a statement
 * not yet withdrawn already holds, and a line whose payable is another vendor's.
 */
const v15: Migration = {
  version: 15,
  description: 'payable statements a vendor confirms or disputes (issue #158)',
  up: (db) => {
    db.exec(`
      CREATE TABLE payable_statement (
        id          INTEGER PRIMARY KEY,
        vendor_id   INTEGER NOT NULL REFERENCES vendor(id),
        period_from TEXT    NOT NULL CHECK (length(period_from) = 10),
        period_to   TEXT    NOT NULL CHECK (length(period_to) = 10),
        actor       TEXT    NOT NULL,
        actor_label TEXT,
        issued_at   TEXT    NOT NULL,
        CHECK (period_from <= period_to)
      );
      CREATE INDEX payable_statement_vendor ON payable_statement(vendor_id, id);
      CREATE TRIGGER payable_statement_no_delete BEFORE DELETE ON payable_statement
      BEGIN SELECT RAISE(ABORT, 'a payable statement is fixed when issued'); END;
      -- The one permitted UPDATE: erasing a person's display label (audit-spec.md §5).
      CREATE TRIGGER payable_statement_no_update BEFORE UPDATE ON payable_statement
      WHEN NEW.id IS NOT OLD.id OR NEW.vendor_id IS NOT OLD.vendor_id
        OR NEW.period_from IS NOT OLD.period_from OR NEW.period_to IS NOT OLD.period_to
        OR NEW.actor IS NOT OLD.actor OR NEW.issued_at IS NOT OLD.issued_at
        OR NEW.actor_label IS NOT '[erased]'
      BEGIN SELECT RAISE(ABORT, 'a payable statement is fixed when issued'); END;

      CREATE TABLE payable_statement_line (
        statement_id  INTEGER NOT NULL REFERENCES payable_statement(id),
        assignment_id INTEGER NOT NULL REFERENCES assignment_payable(assignment_id),
        PRIMARY KEY (statement_id, assignment_id)
      ) WITHOUT ROWID;
      CREATE INDEX payable_statement_line_assignment
        ON payable_statement_line(assignment_id, statement_id);
      CREATE TRIGGER payable_statement_line_own_vendor BEFORE INSERT ON payable_statement_line
      WHEN (SELECT vendor_id FROM assignment WHERE id = NEW.assignment_id)
        IS NOT (SELECT vendor_id FROM payable_statement WHERE id = NEW.statement_id)
      BEGIN SELECT RAISE(ABORT, 'a statement lists its own vendor''s payables'); END;
      CREATE TRIGGER payable_statement_line_once BEFORE INSERT ON payable_statement_line
      WHEN EXISTS (
        SELECT 1 FROM payable_statement_line l
         WHERE l.assignment_id = NEW.assignment_id AND l.statement_id <> NEW.statement_id
           AND COALESCE((SELECT e.kind FROM payable_statement_event e
                          WHERE e.statement_id = l.statement_id
                          ORDER BY e.id DESC LIMIT 1), 'issued') <> 'withdrawn')
      BEGIN SELECT RAISE(ABORT, 'a payable is on one live statement at most'); END;
      CREATE TRIGGER payable_statement_line_no_update BEFORE UPDATE ON payable_statement_line
      BEGIN SELECT RAISE(ABORT, 'a payable statement is fixed when issued'); END;
      CREATE TRIGGER payable_statement_line_no_delete BEFORE DELETE ON payable_statement_line
      BEGIN SELECT RAISE(ABORT, 'a payable statement is fixed when issued'); END;

      CREATE TABLE payable_statement_event (
        id           INTEGER PRIMARY KEY,
        statement_id INTEGER NOT NULL REFERENCES payable_statement(id),
        kind         TEXT    NOT NULL CHECK (kind IN (${sqlList(V15_STATEMENT_EVENT_KINDS)})),
        actor        TEXT    NOT NULL,
        actor_label  TEXT,
        note         TEXT,
        at           TEXT    NOT NULL,
        CHECK (kind <> 'disputed' OR note IS NOT NULL)
      );
      CREATE INDEX payable_statement_event_statement ON payable_statement_event(statement_id, id);
      CREATE TRIGGER payable_statement_event_no_delete BEFORE DELETE ON payable_statement_event
      BEGIN SELECT RAISE(ABORT, 'payable_statement_event is append-only'); END;
      CREATE TRIGGER payable_statement_event_no_update BEFORE UPDATE ON payable_statement_event
      WHEN NEW.id IS NOT OLD.id OR NEW.statement_id IS NOT OLD.statement_id
        OR NEW.kind IS NOT OLD.kind OR NEW.actor IS NOT OLD.actor
        OR NEW.note IS NOT OLD.note OR NEW.at IS NOT OLD.at
        OR NEW.actor_label IS NOT '[erased]'
      BEGIN SELECT RAISE(ABORT, 'payable_statement_event is append-only'); END;
    `);
  },
};

const V17_AUDIT_ACTIONS = [
  ...V16_AUDIT_ACTIONS,
  'vendor.competence_recorded',
  'vendor.competence_withdrawn',
] as const satisfies readonly VendorAuditAction[];

/**
 * v17 (issue #334, vendor-spec.md's #334 note): the competence records a tenant keeps for a
 * vendor. A record is a row, never an edit, and is withdrawn by a row beside it, one per record
 * at most; both are immutable by trigger, as a rate is. The qualification and the evidence
 * reference are the tenant's own text (Tessera names no ISO 17100 route), and stay out of the
 * audit log. The id is `AUTOINCREMENT`, so a withdrawal names one record for good.
 */
const v17: Migration = {
  version: 17,
  description: 'competence records a tenant keeps for a vendor (issue #334)',
  up: (db) => {
    db.exec(`
      CREATE TABLE competence_record (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        vendor_id      INTEGER NOT NULL REFERENCES vendor(id),
        role           TEXT    NOT NULL CHECK (role IN ('translator', 'reviser')),
        src_lang       TEXT    NOT NULL CHECK (length(src_lang) > 0),
        tgt_lang       TEXT    NOT NULL CHECK (length(tgt_lang) > 0),
        specialty      TEXT    CHECK (specialty IS NULL OR length(specialty) > 0),
        qualification  TEXT    NOT NULL CHECK (length(qualification) BETWEEN 1 AND 200),
        evidence_ref   TEXT    NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 200),
        valid_until    TEXT    CHECK (valid_until IS NULL OR length(valid_until) = 10),
        actor          TEXT    NOT NULL,
        actor_label    TEXT,
        recorded_at    TEXT    NOT NULL
      );
      CREATE INDEX competence_record_vendor ON competence_record (vendor_id);
      CREATE TABLE competence_withdrawal (
        competence_id  INTEGER PRIMARY KEY REFERENCES competence_record(id),
        actor          TEXT    NOT NULL,
        actor_label    TEXT,
        withdrawn_at   TEXT    NOT NULL
      );
      CREATE TRIGGER competence_record_no_update BEFORE UPDATE ON competence_record
      BEGIN SELECT RAISE(ABORT, 'a competence record is never edited: withdraw it and record another'); END;
      CREATE TRIGGER competence_record_no_delete BEFORE DELETE ON competence_record
      BEGIN SELECT RAISE(ABORT, 'a competence record is never deleted: withdraw it'); END;
      CREATE TRIGGER competence_withdrawal_no_update BEFORE UPDATE ON competence_withdrawal
      BEGIN SELECT RAISE(ABORT, 'a withdrawal is final'); END;
      CREATE TRIGGER competence_withdrawal_no_delete BEFORE DELETE ON competence_withdrawal
      BEGIN SELECT RAISE(ABORT, 'a withdrawal is final'); END;
    `);
    rebuildTable(db, 'audit_event', auditEventDdl(V17_AUDIT_ACTIONS));
  },
};

export const VENDOR_MIGRATIONS: readonly Migration[] = [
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
];
