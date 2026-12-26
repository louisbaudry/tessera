/**
 * A vendor's competence records on the roster (issue #334, vendor-spec.md's #334 note): the
 * evidence a tenant keeps that a vendor can translate or revise a pair, in the tenant's own words.
 * A record is a row and never an edit; it is withdrawn by a row beside it. The qualification and
 * the evidence reference never enter the audit log, which names the record by id.
 *
 * Advice only: nothing in eligibility, an offer or a reviser grant reads these rows.
 */

import { formatActor, type AuditActor } from '@cat-tool/core';
import {
  competenceProblem,
  isCompetenceRole,
  normalizeSpecialty,
  type CompetenceRole,
} from '@cat-tool/vendor-core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import { VendorError } from './error.js';
import { normalizePair, type LanguagePair } from './vendors.js';

/** One competence record, with its withdrawal if any. */
export interface CompetenceRecord {
  readonly id: number;
  readonly vendorId: number;
  readonly role: CompetenceRole;
  readonly pair: LanguagePair;
  /** Normalised as the roster's specialties are, or null for none. */
  readonly specialty: string | null;
  readonly qualification: string;
  readonly evidenceRef: string;
  /** `YYYY-MM-DD`, or null for no end. */
  readonly validUntil: string | null;
  /** Who recorded it, as the label the log keeps, else the actor. */
  readonly recordedBy: string;
  readonly recordedAt: string;
  readonly withdrawn: { readonly by: string; readonly at: string } | null;
}

interface Row {
  id: number;
  vendor_id: number;
  role: CompetenceRole;
  src_lang: string;
  tgt_lang: string;
  specialty: string | null;
  qualification: string;
  evidence_ref: string;
  valid_until: string | null;
  actor: string;
  actor_label: string | null;
  recorded_at: string;
  w_actor: string | null;
  w_label: string | null;
  withdrawn_at: string | null;
}

const fromRow = (r: Row): CompetenceRecord => ({
  id: r.id,
  vendorId: r.vendor_id,
  role: r.role,
  pair: { src: r.src_lang, tgt: r.tgt_lang },
  specialty: r.specialty,
  qualification: r.qualification,
  evidenceRef: r.evidence_ref,
  validUntil: r.valid_until,
  recordedBy: r.actor_label ?? r.actor,
  recordedAt: r.recorded_at,
  withdrawn:
    r.withdrawn_at === null
      ? null
      : { by: r.w_label ?? r.w_actor ?? '', at: r.withdrawn_at },
});

const SELECT = `SELECT c.*, w.actor AS w_actor, w.actor_label AS w_label, w.withdrawn_at
                  FROM competence_record c
                  LEFT JOIN competence_withdrawal w ON w.competence_id = c.id`;

export interface RecordCompetenceOptions {
  readonly vendorId: number;
  readonly role: CompetenceRole;
  readonly pair: LanguagePair;
  readonly specialty?: string | null;
  readonly qualification: string;
  readonly evidenceRef: string;
  readonly validUntil?: string | null;
  readonly actor: AuditActor;
  /** For tests: when it was recorded. */
  readonly now?: Date;
}

/**
 * Keeps a competence record for a vendor, logged as `vendor.competence_recorded` in the same
 * transaction, with its id, role and pair only.
 *
 * @param db The tenant's `.ctv`.
 * @param options The record and who keeps it.
 * @returns The record as stored.
 * @throws VendorError for a vendor not on the roster, an unknown role, a bad pair or what
 *   `competenceProblem` refuses.
 */
export function recordCompetence(
  db: Database.Database,
  options: RecordCompetenceOptions,
): CompetenceRecord {
  if (!isCompetenceRole(options.role)) {
    throw new VendorError('the role is translator or reviser');
  }
  const validUntil = options.validUntil ?? null;
  const problem = competenceProblem({
    qualification: options.qualification,
    evidenceRef: options.evidenceRef,
    validUntil,
  });
  if (problem) throw new VendorError(problem);
  const pair = normalizePair(options.pair);
  const specialty =
    options.specialty === undefined || options.specialty === null
      ? null
      : normalizeSpecialty(options.specialty) || null;
  const at = (options.now ?? new Date()).toISOString();
  return db.transaction((): CompetenceRecord => {
    const vendor = db.prepare('SELECT id FROM vendor WHERE id = ?').get(options.vendorId);
    if (!vendor) throw new VendorError(`no vendor #${options.vendorId} on this roster`);
    const id = Number(
      db
        .prepare(
          `INSERT INTO competence_record (vendor_id, role, src_lang, tgt_lang, specialty,
             qualification, evidence_ref, valid_until, actor, actor_label, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          options.vendorId,
          options.role,
          pair.src,
          pair.tgt,
          specialty,
          options.qualification.trim(),
          options.evidenceRef.trim(),
          validUntil,
          formatActor(options.actor.actor),
          options.actor.label,
          at,
        ).lastInsertRowid,
    );
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'vendor.competence_recorded',
      subjectType: 'vendor',
      subjectId: String(options.vendorId),
      detail: {
        competence_id: id,
        vendor_id: options.vendorId,
        role: options.role,
        src: pair.src,
        tgt: pair.tgt,
      },
    });
    return getCompetence(db, id)!;
  })();
}

/**
 * Withdraws a record: a row beside it, logged as `vendor.competence_withdrawn`. A record already
 * withdrawn, or another vendor's, is refused.
 *
 * @param db The tenant's `.ctv`.
 * @param options The vendor, the record and who withdraws it.
 * @returns The record with its withdrawal.
 * @throws VendorError for no such record on that vendor, or one already withdrawn.
 */
export function withdrawCompetence(
  db: Database.Database,
  options: {
    readonly vendorId: number;
    readonly competenceId: number;
    readonly actor: AuditActor;
    readonly now?: Date;
  },
): CompetenceRecord {
  const at = (options.now ?? new Date()).toISOString();
  return db.transaction((): CompetenceRecord => {
    const record = getCompetence(db, options.competenceId);
    if (!record || record.vendorId !== options.vendorId) {
      throw new VendorError(
        `no competence record #${options.competenceId} for this vendor`,
      );
    }
    if (record.withdrawn) throw new VendorError('that record is already withdrawn');
    db.prepare(
      `INSERT INTO competence_withdrawal (competence_id, actor, actor_label, withdrawn_at)
       VALUES (?, ?, ?, ?)`,
    ).run(record.id, formatActor(options.actor.actor), options.actor.label, at);
    appendAuditEvent(db, {
      actor: options.actor,
      action: 'vendor.competence_withdrawn',
      subjectType: 'vendor',
      subjectId: String(options.vendorId),
      detail: {
        competence_id: record.id,
        vendor_id: record.vendorId,
        role: record.role,
        src: record.pair.src,
        tgt: record.pair.tgt,
      },
    });
    return getCompetence(db, record.id)!;
  })();
}

/** One record by id, or null. */
export function getCompetence(
  db: Database.Database,
  id: number,
): CompetenceRecord | null {
  const row = db.prepare(`${SELECT} WHERE c.id = ?`).get(id) as Row | undefined;
  return row ? fromRow(row) : null;
}

/**
 * A vendor's records, withdrawn ones included, oldest first: the history of what the tenant held
 * as evidence, and when.
 *
 * @param db The tenant's `.ctv`.
 * @param vendorId The roster entry.
 * @returns The records.
 */
export function listCompetences(
  db: Database.Database,
  vendorId: number,
): CompetenceRecord[] {
  return (
    db.prepare(`${SELECT} WHERE c.vendor_id = ? ORDER BY c.id`).all(vendorId) as Row[]
  ).map(fromRow);
}
