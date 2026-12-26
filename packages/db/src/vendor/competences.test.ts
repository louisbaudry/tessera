/** A vendor's competence records on the roster (issue #334). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents, verifyAudit } from '../audit/index.js';
import {
  addVendor,
  createVendorFile,
  listCompetences,
  recordCompetence,
  VendorError,
  withdrawCompetence,
} from './index.js';

const owner = { actor: { kind: 'account' as const, id: 1 }, label: 'Olga' };
let dir: string;
let roster: Database;
let vera: number;
let rui: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-competences-'));
  roster = createVendorFile(join(dir, 'vendors.ctv'), { generator: 'test' });
  vera = addVendor(roster, { accountId: 10, actor: TEST_ACTOR }).id;
  rui = addVendor(roster, { accountId: 20, actor: TEST_ACTOR }).id;
});
afterEach(() => {
  roster.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const record = (over: Partial<Parameters<typeof recordCompetence>[1]> = {}) =>
  recordCompetence(roster, {
    vendorId: vera,
    role: 'translator',
    pair: { src: 'en-GB', tgt: 'de' },
    specialty: '  Medical  Devices ',
    qualification: ' Degree in translation ',
    evidenceRef: 'Folder 7, scan 3',
    validUntil: '2028-06-30',
    actor: owner,
    now: new Date('2026-03-01T10:00:00Z'),
    ...over,
  });

describe('competence records (issue #334)', () => {
  it('keeps a record per role and pair, normalised, and lists them oldest first', () => {
    const first = record();
    expect(first).toMatchObject({
      vendorId: vera,
      role: 'translator',
      pair: { src: 'en', tgt: 'de' },
      specialty: 'medical devices',
      qualification: 'Degree in translation',
      evidenceRef: 'Folder 7, scan 3',
      validUntil: '2028-06-30',
      recordedBy: 'Olga',
      recordedAt: '2026-03-01T10:00:00.000Z',
      withdrawn: null,
    });
    const second = record({ role: 'reviser', specialty: null, validUntil: null });
    expect(listCompetences(roster, vera).map((c) => [c.id, c.role])).toEqual([
      [first.id, 'translator'],
      [second.id, 'reviser'],
    ]);
    expect(listCompetences(roster, rui)).toEqual([]);
  });

  it('refuses what the rules refuse, and a vendor not on the roster', () => {
    expect(() => record({ qualification: '' })).toThrow(VendorError);
    expect(() => record({ validUntil: '2027-02-30' })).toThrow(/not a date/);
    expect(() => record({ role: 'proofreader' as never })).toThrow(
      /translator or reviser/,
    );
    expect(() => record({ pair: { src: 'de', tgt: 'de' } })).toThrow(VendorError);
    expect(() => record({ vendorId: 999 })).toThrow(/no vendor/);
    expect(listCompetences(roster, vera)).toEqual([]);
  });

  it('withdraws a record by a row beside it, once, and only the vendor’s own', () => {
    const c = record();
    expect(() =>
      withdrawCompetence(roster, { vendorId: rui, competenceId: c.id, actor: owner }),
    ).toThrow(/no competence record/);
    const w = withdrawCompetence(roster, {
      vendorId: vera,
      competenceId: c.id,
      actor: owner,
      now: new Date('2026-04-01T09:00:00Z'),
    });
    expect(w.withdrawn).toEqual({ by: 'Olga', at: '2026-04-01T09:00:00.000Z' });
    expect(w.qualification).toBe('Degree in translation');
    expect(() =>
      withdrawCompetence(roster, { vendorId: vera, competenceId: c.id, actor: owner }),
    ).toThrow(/already withdrawn/);
  });

  it('is never edited or deleted, by trigger', () => {
    const c = record();
    expect(() =>
      roster
        .prepare("UPDATE competence_record SET qualification = 'x' WHERE id = ?")
        .run(c.id),
    ).toThrow(/never edited/);
    expect(() =>
      roster.prepare('DELETE FROM competence_record WHERE id = ?').run(c.id),
    ).toThrow(/never deleted/);
    withdrawCompetence(roster, { vendorId: vera, competenceId: c.id, actor: owner });
    expect(() => roster.prepare('DELETE FROM competence_withdrawal').run()).toThrow(
      /final/,
    );
  });

  it('logs ids, the role and the pair, never the qualification or the evidence', () => {
    const c = record();
    withdrawCompetence(roster, { vendorId: vera, competenceId: c.id, actor: owner });
    const events = listEvents(roster, {
      subjectType: 'vendor',
      subjectId: String(vera),
    }).filter((e) => e.action.startsWith('vendor.competence_'));
    expect(events.map((e) => e.action)).toEqual([
      'vendor.competence_recorded',
      'vendor.competence_withdrawn',
    ]);
    for (const e of events) {
      expect(JSON.parse(e.detail!)).toEqual({
        competence_id: c.id,
        vendor_id: vera,
        role: 'translator',
        src: 'en',
        tgt: 'de',
      });
      expect(e.detail).not.toMatch(/Degree|Folder|medical/);
    }
    expect(verifyAudit(roster).brokenAt).toBeNull();
  });
});
