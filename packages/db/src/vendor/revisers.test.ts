/** A reviser on a grant (issue #447, `v1-spec.md` §7.12). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEST_ACTOR } from '../audit/actor.fixture.js';
import { listEvents } from '../audit/events.js';
import { createAccount, type Account } from '../platform/accounts.js';
import { scopeOf } from '../platform/authorization.js';
import { openPlatformDb } from '../platform/index.js';
import { getTenantForAccount } from '../platform/tenants.js';
import {
  acceptAssignment,
  addVendor,
  createDirectOffer,
  createVendorFile,
  declineAssignment,
  grantReviser,
  listRevisers,
  reconcileAssignmentGrants,
  revokeReviser,
  ReviserError,
} from './index.js';

const NOW = new Date('2026-03-01T10:00:00Z');

let dir: string;
let roster: Database.Database;
let platform: Database.Database;
let owner: Account;
let ana: Account;
let ben: Account;
let stranger: Account;
let anaId: number;

const account = (email: string, role?: 'vendor'): Account =>
  createAccount(platform, {
    email,
    passwordHash: 'h',
    actor: TEST_ACTOR,
    ...(role ? { role } : {}),
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-revisers-'));
  platform = openPlatformDb(join(dir, 'platform.sqlite'));
  roster = createVendorFile(join(dir, 'vendors.ctv'), { generator: 'test' });
  ana = account('ana@example.com', 'vendor');
  ben = account('ben@example.com', 'vendor');
  stranger = account('stranger@example.com', 'vendor');
  owner = account('owner@example.com');
  anaId = addVendor(roster, { accountId: ana.id, actor: TEST_ACTOR }).id;
  addVendor(roster, { accountId: ben.id, actor: TEST_ACTOR });
});
afterEach(() => {
  roster.close();
  platform.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const tenantId = () => getTenantForAccount(platform, owner.id)!.tenant.id;
const opts = (a: Account, projectName = 'p1') => ({
  tenantId: tenantId(),
  accountId: a.id,
  projectName,
  actor: TEST_ACTOR,
});
const scope = (a: Account, name = 'p1') =>
  scopeOf(platform, a.id, { tenantId: tenantId(), name });
const offer = (vendorId: number, project = 'p1') =>
  createDirectOffer(roster, {
    projectName: project,
    vendorId,
    actor: TEST_ACTOR,
    now: NOW,
  });

describe('grantReviser', () => {
  it('gives a roster vendor the reviser scope on one project, logged as a grant', () => {
    grantReviser(roster, platform, opts(ben));
    expect(scope(ben)).toBe('reviser');
    expect(scope(ben, 'p2')).toBeNull();
    expect(listRevisers(platform, { tenantId: tenantId(), name: 'p1' })).toEqual([
      { accountId: ben.id, grantedAt: expect.any(String) },
    ]);
    const events = listEvents(platform, {
      subjectType: 'project',
      subjectId: `t${tenantId()}/p1`,
    });
    expect(events.map((e) => [e.action, JSON.parse(e.detail!)])).toEqual([
      ['authorization.granted', { grantee: ben.id, scope: 'reviser' }],
    ]);
    // again: nothing changes, nothing is logged
    grantReviser(roster, platform, opts(ben));
    expect(
      listEvents(platform, { subjectType: 'project', subjectId: `t${tenantId()}/p1` }),
    ).toHaveLength(1);
  });

  it('refuses an account the roster does not hold', () => {
    expect(() => grantReviser(roster, platform, opts(stranger))).toThrow(ReviserError);
    expect(scope(stranger)).toBeNull();
  });

  it('refuses the vendor who translates the project, from the offer on, unless they declined', () => {
    const job = offer(anaId);
    const refused = () => grantReviser(roster, platform, opts(ana));
    expect(refused).toThrow(/translator does not revise their own work/);
    acceptAssignment(roster, {
      assignmentId: job.id,
      vendorId: anaId,
      actor: TEST_ACTOR,
      now: NOW,
    });
    expect(refused).toThrow(ReviserError);
    // a job on another project is no bar
    grantReviser(roster, platform, opts(ana, 'p2'));
    expect(scope(ana, 'p2')).toBe('reviser');

    const other = offer(anaId, 'p3');
    declineAssignment(roster, {
      assignmentId: other.id,
      vendorId: anaId,
      actor: TEST_ACTOR,
      now: NOW,
    });
    grantReviser(roster, platform, opts(ana, 'p3'));
    expect(scope(ana, 'p3')).toBe('reviser');
  });

  it('refuses staff of the tenant, as every grant does', () => {
    expect(() => grantReviser(roster, platform, opts(owner))).toThrow();
  });
});

describe('revokeReviser', () => {
  it('withdraws a reviser grant, once, and leaves a translator grant alone', () => {
    grantReviser(roster, platform, opts(ben));
    expect(revokeReviser(platform, opts(ben))).toBe(true);
    expect(revokeReviser(platform, opts(ben))).toBe(false);
    expect(scope(ben)).toBeNull();

    const job = offer(anaId);
    acceptAssignment(roster, {
      assignmentId: job.id,
      vendorId: anaId,
      actor: TEST_ACTOR,
      now: NOW,
    });
    reconcileAssignmentGrants(roster, platform, {
      tenantId: tenantId(),
      actor: TEST_ACTOR,
    });
    expect(scope(ana)).toBe('assigned_translator');
    expect(revokeReviser(platform, opts(ana))).toBe(false);
    expect(scope(ana)).toBe('assigned_translator');
  });
});

describe('a reviser who is then given the job to translate', () => {
  it('keeps the reviser grant: reconcile skips the pair and says why, never swaps the scope', () => {
    grantReviser(roster, platform, opts(ana));
    // an offer is the roster's alone, so nothing stops it; the accept route refuses it, and
    // a roster that got one accepted anyway is mended without making the reviser its translator
    const job = offer(anaId);
    acceptAssignment(roster, {
      assignmentId: job.id,
      vendorId: anaId,
      actor: TEST_ACTOR,
      now: NOW,
    });
    const result = reconcileAssignmentGrants(roster, platform, {
      tenantId: tenantId(),
      actor: TEST_ACTOR,
    });
    expect(result.granted).toEqual([]);
    expect(result.skipped).toEqual([
      {
        accountId: ana.id,
        project: 'p1',
        reason: expect.stringMatching(/already holds reviser/),
      },
    ]);
    expect(scope(ana)).toBe('reviser');
  });
});
