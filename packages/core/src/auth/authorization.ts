/**
 * Who may do what to a project (`planning/vendor-spec.md` §1 decision 2,
 * §3 implementation note; backlog #45). Pure: the closed sets and the one
 * table that says what a scope permits, so the server asks a function and
 * never re-encodes the answer in a route.
 *
 * An owner is not a scope: a project in an account's own storage root is
 * theirs, and `scopeAllows` is only asked about what was granted to someone
 * else. The role classifies an account and permits nothing.
 */

/** `owner` (an owner or PM, the default) or `vendor`. Never a permission. */
export const ACCOUNT_ROLES = ['owner', 'vendor'] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

/**
 * What a member of a tenant is there (`planning/tenant-spec.md` D2, D5): `admin`
 * (everything, including staff, engine consent, webhooks) or `pm` (projects,
 * memories, roster, assignments). Staff only: a vendor is never tenant staff
 * (D3), so there is no vendor role here and `tenant_membership` refuses one.
 * What each may do is `tenantRoleAllows` below, the one table a route asks.
 */
export const TENANT_ROLES = ['admin', 'pm'] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

/**
 * What a route asks a staff role about (`planning/tenant-spec.md` D5): `work` is
 * everything a PM does (projects, memories, glossaries, the roster, assignments, payables),
 * and the rest govern the tenant itself: who is staff and in which role, which engines a
 * client consents to, where webhooks go, and who may read the tenant's own audit log
 * (backlog #211): a log names every staff member's acts, so it is an admin's. `margins` is the
 * client's price on a project and the margin report (issue #154): what the tenant earns on a job is
 * the business's own figure, so an admin's too. `scoring` is the weights and the pass mark the
 * vendors' revision error score is read under (issue #449): one policy for every vendor, an admin's.
 */
export const TENANT_ACTIONS = [
  'work',
  'staff',
  'consent',
  'webhooks',
  'audit',
  'margins',
  'scoring',
] as const;
export type TenantAction = (typeof TENANT_ACTIONS)[number];

/** A `Record` over the role union, so a new role fails typecheck until it says what it may do. */
const TENANT_PERMITTED: Readonly<Record<TenantRole, readonly TenantAction[]>> = {
  admin: ['work', 'staff', 'consent', 'webhooks', 'audit', 'margins', 'scoring'],
  pm: ['work'],
};

/** Whether a staff member of `role` may do `action`. Pure: the server asks, a route never re-encodes. */
export function tenantRoleAllows(role: TenantRole, action: TenantAction): boolean {
  return TENANT_PERMITTED[role].includes(action);
}

export const isTenantRole = (value: unknown): value is TenantRole =>
  (TENANT_ROLES as readonly unknown[]).includes(value);

/**
 * What a tenant can grant an account outside it on a project: `assigned_translator`, given
 * by accepting a job (backlog #45), and `reviser`, given by the tenant's staff to a vendor
 * engaged to revise someone else's translation (issue #447, `v1-spec.md` §7.12). One account
 * holds at most one of them on a project, and one never silently becomes the other.
 */
export const PROJECT_SCOPES = ['assigned_translator', 'reviser'] as const;
export type ProjectScope = (typeof PROJECT_SCOPES)[number];

/**
 * What a route asks for: `read` the project, its files, segments and QA
 * findings; `edit` them (save, confirm, split, merge, dismiss a finding);
 * `revise` a confirmed segment, a second person's mark (issue #171,
 * `v1-spec.md` §7.12); `manage` everything else (settings, memories,
 * glossaries, files, export, pre-translate, delete).
 */
export const PROJECT_ACTIONS = ['read', 'edit', 'revise', 'manage'] as const;
export type ProjectAction = (typeof PROJECT_ACTIONS)[number];

/** A `Record` over the scope union, so a new scope fails typecheck until it says what it permits. */
const PERMITTED: Readonly<Record<ProjectScope, readonly ProjectAction[]>> = {
  // Not `revise`: the person who translated a job on a grant does not revise it (issue #171).
  assigned_translator: ['read', 'edit'],
  // A reviser reads, corrects and marks; settings, files and exports stay the tenant's.
  reviser: ['read', 'edit', 'revise'],
};

/** Whether a grant of `scope` lets its holder do `action`. */
export function scopeAllows(scope: ProjectScope, action: ProjectAction): boolean {
  return PERMITTED[scope].includes(action);
}

export const isProjectScope = (value: unknown): value is ProjectScope =>
  (PROJECT_SCOPES as readonly unknown[]).includes(value);
