/**
 * The guard for backlog #64: every closed-set `CHECK (x IN (...))` a
 * fresh file carries equals the constant it snapshots.
 *
 * Migrations write their lists as literals (`db/migrate.ts`), so adding
 * a member to a constant changes nothing on disk until a migration
 * widens the CHECK. This test is what notices the missing migration: a
 * fresh file still holds the old list, and the constant no longer
 * matches it. A CHECK list nobody registered below fails too, so a new
 * closed set can't slip past the guard by being new.
 */

import {
  ACCOUNT_ROLES,
  TENANT_ROLES,
  DECISION_KINDS,
  AI_USAGE_OUTCOMES,
  AI_USAGE_UNITS,
  DRAFT_ENGINES,
  ENGINE_CHOICES,
  ERROR_CATEGORIES,
  ERROR_SEVERITIES,
  PLATFORM_AUDIT_ACTIONS,
  PORTAL_AUDIT_ACTIONS,
  PROJECT_AUDIT_ACTIONS,
  PROJECT_SCOPES,
  QA_RULES,
  QA_SEVERITIES,
  SEGMENT_STATUSES,
  SSO_PROVIDERS,
  SSO_PURPOSES,
  PORTAL_SSO_PURPOSES,
  VENDOR_AUDIT_ACTIONS,
} from '@cat-tool/core';
import {
  CLIENT_RESOURCE_KINDS,
  DISCOUNT_BANDS,
  ORDER_STATUSES,
  PRICE_BANDS,
  PORTAL_WEBHOOK_EVENTS,
  PLAN_DRAW_KINDS,
} from '@cat-tool/portal-core';
import {
  ASSIGNMENT_CHANNELS,
  ASSIGNMENT_STATUSES,
  CAPACITY_STATUSES,
  COMPETENCE_ROLES,
  DEADLINE_NOTICE_KINDS,
  DECLINE_REASONS,
  PAYMENT_KINDS,
  STATEMENT_EVENT_KINDS,
  RATE_TIERS,
  WEBHOOK_FILTERABLE_EVENTS,
} from '@cat-tool/vendor-core';
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_EVENT_TYPES,
} from '@cat-tool/vendor-core/webhook';
import { describe, expect, it } from 'vitest';

import { GLOSSARY_APPLICATION_ID, GLOSSARY_MIGRATIONS } from './glossary/schema.js';
import { openAndMigrate, type Migration } from './migrate.js';
import { PLATFORM_APPLICATION_ID, PLATFORM_MIGRATIONS } from './platform/schema.js';
import { PORTAL_APPLICATION_ID, PORTAL_MIGRATIONS } from './portal/schema.js';
import { PROJECT_APPLICATION_ID, PROJECT_MIGRATIONS } from './project/schema.js';
import { TM_APPLICATION_ID, TM_MIGRATIONS } from './tm/schema.js';
import { VENDOR_APPLICATION_ID, VENDOR_MIGRATIONS } from './vendor/schema.js';

interface Case {
  readonly applicationId: number;
  readonly migrations: readonly Migration[];
  /** `table.column` → the list its CHECK must hold, in order. */
  readonly lists: Readonly<Record<string, readonly string[]>>;
}

const DATABASES: Readonly<Record<string, Case>> = {
  project: {
    applicationId: PROJECT_APPLICATION_ID,
    migrations: PROJECT_MIGRATIONS,
    lists: {
      'segment.status': SEGMENT_STATUSES,
      'qa_issue.rule': QA_RULES,
      'qa_issue.severity': QA_SEVERITIES,
      'qa_rule_setting.rule': QA_RULES,
      'audit_event.action': PROJECT_AUDIT_ACTIONS,
      'engine_override_setting.engine': ENGINE_CHOICES,
      'draft_suggestion.engine': DRAFT_ENGINES,
      'ai_usage.engine': DRAFT_ENGINES,
      'ai_usage.unit': AI_USAGE_UNITS,
      'ai_usage.outcome': AI_USAGE_OUTCOMES,
      'ai_spend_limit.unit': AI_USAGE_UNITS,
      'revision_error.category': ERROR_CATEGORIES,
      'revision_error.severity': ERROR_SEVERITIES,
    },
  },
  glossary: {
    applicationId: GLOSSARY_APPLICATION_ID,
    migrations: GLOSSARY_MIGRATIONS,
    lists: { 'term_decision.kind': DECISION_KINDS },
  },
  portal: {
    applicationId: PORTAL_APPLICATION_ID,
    migrations: PORTAL_MIGRATIONS,
    lists: {
      'translation_order.status': ORDER_STATUSES,
      'client_resource.kind': CLIENT_RESOURCE_KINDS,
      'client_contact_identity.provider': SSO_PROVIDERS,
      'sso_attempt.provider': SSO_PROVIDERS,
      'sso_attempt.purpose': PORTAL_SSO_PURPOSES,
      'audit_event.action': PORTAL_AUDIT_ACTIONS,
      'webhook_delivery.event_type': PORTAL_WEBHOOK_EVENTS,
      'webhook_delivery.status': WEBHOOK_DELIVERY_STATUSES,
      'rate_band.band': DISCOUNT_BANDS,
      'client_rate_band.band': DISCOUNT_BANDS,
      'source_file_band.band': PRICE_BANDS,
      'order_band_words.band': PRICE_BANDS,
      'plan_draw.kind': PLAN_DRAW_KINDS,
    },
  },
  platform: {
    applicationId: PLATFORM_APPLICATION_ID,
    migrations: PLATFORM_MIGRATIONS,
    lists: {
      'audit_event.action': PLATFORM_AUDIT_ACTIONS,
      'account.role': ACCOUNT_ROLES,
      'project_authorization.scope': PROJECT_SCOPES,
      'tenant_membership.role': TENANT_ROLES,
      'staff_invitation.role': TENANT_ROLES,
      'account_identity.provider': SSO_PROVIDERS,
      'sso_attempt.provider': SSO_PROVIDERS,
      'sso_attempt.purpose': SSO_PURPOSES,
      'client_engine_consent.engine': DRAFT_ENGINES,
      'client_engine_default.engine': DRAFT_ENGINES,
    },
  },
  vendor: {
    applicationId: VENDOR_APPLICATION_ID,
    migrations: VENDOR_MIGRATIONS,
    lists: {
      'audit_event.action': VENDOR_AUDIT_ACTIONS,
      'rate_card_entry.tier': RATE_TIERS,
      'capacity.status': CAPACITY_STATUSES,
      'assignment.channel': ASSIGNMENT_CHANNELS,
      'assignment.status': ASSIGNMENT_STATUSES,
      'assignment_decline.reason': DECLINE_REASONS,
      'competence_record.role': COMPETENCE_ROLES,
      'assignment_event.from_status': ASSIGNMENT_STATUSES,
      'assignment_event.to_status': ASSIGNMENT_STATUSES,
      'assignment_analysis.tier': RATE_TIERS,
      'assignment_payable_line.tier': RATE_TIERS,
      'assignment_revision_error.category': ERROR_CATEGORIES,
      'assignment_revision_error.severity': ERROR_SEVERITIES,
      'assignment_payment_event.kind': PAYMENT_KINDS,
      'payable_statement_event.kind': STATEMENT_EVENT_KINDS,
      'webhook_delivery.event_type': WEBHOOK_EVENT_TYPES,
      'webhook_delivery.status': WEBHOOK_DELIVERY_STATUSES,
      'assignment_notice.kind': DEADLINE_NOTICE_KINDS,
      'webhook_endpoint_event.event_type': WEBHOOK_FILTERABLE_EVENTS,
    },
  },
  tm: {
    applicationId: TM_APPLICATION_ID,
    migrations: TM_MIGRATIONS,
    // No constant: `tm_import` records TMX runs only (tm-format-spec.md
    // §2.9); `.sdltm` imports never write one.
    lists: { 'tm_import.format': ['tmx'] },
  },
};

/** Every `CHECK (col IN ('a', 'b'))` in a fresh file, keyed `table.column`. */
function checkLists(c: Case): Record<string, string[]> {
  const db = openAndMigrate(':memory:', c);
  try {
    const rows = db
      .prepare("SELECT tbl_name, sql FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ tbl_name: string; sql: string }>;
    const found: Record<string, string[]> = {};
    for (const row of rows) {
      for (const [, column, list] of row.sql.matchAll(
        /CHECK \((\w+) IN \(([^)]*)\)\)/g,
      )) {
        found[`${row.tbl_name}.${column}`] = list!
          .split(',')
          .map((v) => v.trim().replace(/^'|'$/g, ''));
      }
    }
    return found;
  } finally {
    db.close();
  }
}

describe('a fresh file’s CHECK lists equal the live constants (backlog #64)', () => {
  for (const [name, c] of Object.entries(DATABASES)) {
    it(name, () => {
      expect(checkLists(c)).toEqual(c.lists);
    });
  }
});

describe('a portal price band means what the vendor tier of its name means (issue #159)', () => {
  it('is every rate tier but the context tier, best first', () => {
    expect([...PRICE_BANDS].sort()).toEqual(RATE_TIERS.filter((t) => t !== 'ice').sort());
  });
});
