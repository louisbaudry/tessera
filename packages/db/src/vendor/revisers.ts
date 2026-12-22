/**
 * A reviser on a grant (issue #447, `v1-spec.md` §7.12): a vendor the tenant's staff engage to
 * revise someone else's translation, given the `reviser` scope on one project (read, edit, and
 * the revision mark of #171). Louis chose a plain grant from the project, not a paid job: no
 * offer, no pay and no entry in the vendor record.
 *
 * Two files are read and one is written. The roster (`.ctv`) says who the tenant engages and who
 * translated what; the grant is a row in `platform.sqlite`, written by
 * `grantProjectAuthorization` with its `authorization.granted` event, as every grant is.
 */

import type { AuditActor } from '@cat-tool/core';
import type Database from 'better-sqlite3';

import {
  grantProjectAuthorization,
  listAuthorizationsOn,
  revokeProjectAuthorization,
  scopeOf,
} from '../platform/authorization.js';
import { listAssignmentsFor } from './assignments.js';
import { getVendorByAccount } from './vendors.js';

/** Why a reviser grant was refused: `not_on_roster` is a 404 to a route, `translates` a 409. */
export class ReviserError extends Error {
  constructor(
    message: string,
    readonly code: 'not_on_roster' | 'translates',
  ) {
    super(message);
    this.name = 'ReviserError';
  }
}

export interface ReviserOptions {
  /** The tenant whose project and roster these are. */
  readonly tenantId: number;
  /** The vendor's platform account. */
  readonly accountId: number;
  /** The project's slug. */
  readonly projectName: string;
  /** Who gave or withdrew it: required (audit-spec.md decision 3). */
  readonly actor: AuditActor;
}

/** One reviser of a project, as the project page lists them. */
export interface ProjectReviser {
  readonly accountId: number;
  readonly grantedAt: string;
}

/**
 * Whether the vendor was given, or is being given, this project to translate: any job of
 * theirs on it that they did not decline. An offer still open counts (accepting it would make
 * them its translator), and so does a reviewed job (they translated what a reviser would read).
 */
export function translatesProject(
  roster: Database.Database,
  vendorId: number,
  projectName: string,
): boolean {
  return listAssignmentsFor(roster, vendorId).some(
    (a) => a.projectName === projectName && a.status !== 'declined',
  );
}

/**
 * Makes a vendor of the tenant's roster a reviser of one of its projects. Giving what is held
 * changes and records nothing.
 *
 * @throws ReviserError `not_on_roster` when the account is not on the roster, `translates` when
 *   the vendor has a job on the project they did not decline: the translator does not revise
 *   their own work.
 * @throws AuthorizationError when the account holds another scope on the project, or is staff.
 */
export function grantReviser(
  roster: Database.Database,
  platform: Database.Database,
  options: ReviserOptions,
): void {
  const vendor = getVendorByAccount(roster, options.accountId);
  if (!vendor) {
    throw new ReviserError(
      `account #${options.accountId} is not on the roster`,
      'not_on_roster',
    );
  }
  if (translatesProject(roster, vendor.id, options.projectName)) {
    throw new ReviserError(
      'this vendor has a job on the project: the translator does not revise their own work',
      'translates',
    );
  }
  grantProjectAuthorization(platform, {
    accountId: options.accountId,
    project: { tenantId: options.tenantId, name: options.projectName },
    scope: 'reviser',
    actor: options.actor,
  });
}

/**
 * Withdraws a reviser grant. Anything else the account holds on the project (a translator's
 * grant, which its job governs) is left alone.
 *
 * @returns Whether a reviser grant was there to withdraw.
 */
export function revokeReviser(
  platform: Database.Database,
  options: ReviserOptions,
): boolean {
  const project = { tenantId: options.tenantId, name: options.projectName };
  if (scopeOf(platform, options.accountId, project) !== 'reviser') return false;
  return revokeProjectAuthorization(platform, {
    accountId: options.accountId,
    project,
    actor: options.actor,
  });
}

/** A project's revisers, oldest grant first. */
export function listRevisers(
  platform: Database.Database,
  project: { tenantId: number; name: string },
): ProjectReviser[] {
  return listAuthorizationsOn(platform, project)
    .filter((g) => g.scope === 'reviser')
    .map((g) => ({ accountId: g.accountId, grantedAt: g.grantedAt }));
}
