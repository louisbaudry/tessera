/**
 * The assignment routes (vendor-spec.md §4, §6 and the #48 implementation
 * note): the owner offers a project to one vendor or posts it to a pool;
 * a vendor claims, accepts or declines. Routes on this server, not a
 * second one (§6): the vendor and the owner share the process, the
 * session and the editor.
 *
 * Each route is a repository call with HTTP around it. The lifecycle's
 * rules are `vendor-core`'s and the move is `db`'s `moveAssignment`;
 * nothing here decides what a transition means.
 *
 * A vendor addresses the owner's roster as a project is addressed
 * (`?owner=<account id>`, backlog #45). A vendor who is not on that roster,
 * or not eligible for that assignment, gets the same 404 as an assignment
 * that does not exist.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';

import {
  hasSpacedWords,
  isCalendarDate,
  isSlug,
  plainText,
  utcCalendarDate,
  type AuditActor,
  DEFAULT_ERROR_WEIGHTS,
} from '@cat-tool/core';
import {
  AssignmentAccessError,
  AssignmentConflictError,
  acceptAssignment,
  addRosterMembership,
  addVendor,
  ClientPoolError,
  claimAssignment,
  countBlockingQa,
  createDirectOffer,
  declineAssignment,
  deliverAssignment,
  getAccountById,
  getTenantById,
  getAssignment,
  getAssignmentAnalysis,
  getAssignmentPayable,
  getCapacity,
  getTimeOff,
  getPaymentState,
  getProfile,
  getVendor,
  getProject,
  getVendorByAccount,
  getStatement,
  grantProjectAuthorization,
  issueStatement,
  answerStatement,
  listStatements,
  NoStatementError,
  StatementConflictError,
  type Statement,
  type StatementSummary,
  listAssignmentEvents,
  listAssignments,
  listAssignmentsFor,
  listLedger,
  listPaymentEvents,
  getCascade,
  isPoolMemberOpen,
  listPoolMembers,
  listRosterTenants,
  assessRoster,
  getClientPool,
  getClientPrice,
  MixedCurrencyError,
  priceTierWords,
  getPortalClient,
  listClientPools,
  setClientPool,
  listVendors,
  vendorRecordRows,
  getErrorScoring,
  previewSource,
  type openPlatformDb,
  openProjectDb,
  NoPayableError,
  PaymentConflictError,
  postToPool,
  recordLedgerExport,
  recordPayment,
  reopenPayment,
  QaStaleError,
  ReviewBlockedError,
  reconcileAssignmentGrants,
  reconcileMemberships,
  processRecord,
  reviewAssignment,
  reworkAssignment,
  reworkSummaries,
  type ReworkSummary,
  startAssignment,
  startJob,
  revokeProjectAuthorization,
  scopeOf,
  listAuthorizationsFor,
  setCapacity,
  setTimeOff,
  recordCompetence,
  setVendorRate,
  vendorRateHistory,
  withdrawCompetence,
  listCompetences,
  type CompetenceRecord,
  vendorFeed,
  vendorRateCardAt,
  VendorError,
  getReminderLead,
  type Account,
  type Tenant,
  type Assignment,
  type Capacity,
  type LedgerEntry,
  type LedgerFilter,
} from '@cat-tool/db';
import {
  AssignmentPartyError,
  daysToPay,
  deadlineState,
  DECLINE_REASONS,
  isCapacityStatus,
  isCompetenceRole,
  isDeclineReason,
  normalizeSpecialty,
  offerEstimate,
  type EstimatePay,
  parseTimeOff,
  type DateWindow,
  InvalidAssignmentTransitionError,
  ledgerCsv,
  totalsByCurrency,
  vendorRecord,
  vendorRecordByPair,
  vendorRecordBySpecialty,
  vendorRecordInPair,
  vendorRecordInSpecialty,
  scoreRecord,
  type PaymentStatus,
  type VendorRecord,
  type RateTier,
  type TierWords,
} from '@cat-tool/vendor-core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import {
  openOrCreateRoster as openOrCreateRosterFile,
  openRoster as openRosterFile,
  type Roster,
} from './roster.js';
import { projectPath } from './storage.js';

type Platform = ReturnType<typeof openPlatformDb>;

export interface AssignmentRouteDeps {
  readonly storageRoot: string;
  readonly platform: Platform;
  /** The session's account: the person, a vendor's own identity on a roster. */
  readonly account: (req: FastifyRequest) => Account;
  /** The session's tenant; throws (a 403) for an account with none, a vendor. */
  readonly tenant: (req: FastifyRequest) => Tenant;
  /** The session's tenant, or null for an account with none (a vendor). */
  readonly ownTenant: (req: FastifyRequest) => Tenant | null;
  readonly sessionActor: (req: FastifyRequest) => AuditActor;
  /** Whether the session's role may see a client's price and a margin (`margins`, issue #434). */
  readonly seesMargins: (req: FastifyRequest) => boolean;
  /** The clock a job's deadline state is read at (issue #209); the dispatcher's, so tests share one. */
  readonly now?: () => Date;
}

/** What a vendor sees of the source before answering: a few segments, capped (vendor-spec §7, #50). */
const PREVIEW_SEGMENTS = 5;
const PREVIEW_CHARS = 300;

/** The project's pair and a capped source preview, or null if the project is gone. */
function readPreview(path: string) {
  if (!existsSync(path)) return null;
  const project = openProjectDb(path);
  try {
    const meta = getProject(project);
    const { segments, sample } = previewSource(project, PREVIEW_SEGMENTS);
    return {
      pair: meta ? { src: meta.srcLang, tgt: meta.tgtLang } : null,
      segments,
      sample: sample.map((seg) => {
        const text = plainText(seg.sourceTokens);
        return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
      }),
    };
  } finally {
    project.close();
  }
}

/**
 * What a delivery reads from its project: the language pair the payable is priced in, and
 * the blocking QA findings the vendor hands over (issue #197). Either is null when it cannot
 * be read: the project is gone, or its QA is deferred and out of date (`QaStaleError`). A
 * delivery is never refused for that; the job is then outside the record's QA sample.
 */
function readDelivery(path: string): {
  pair: { src: string; tgt: string } | null;
  blockingQa: number | null;
} {
  if (!existsSync(path)) return { pair: null, blockingQa: null };
  const project = openProjectDb(path);
  try {
    const meta = getProject(project);
    let blockingQa: number | null = null;
    try {
      blockingQa = countBlockingQa(project);
    } catch (err) {
      if (!(err instanceof QaStaleError)) throw err;
    }
    return { pair: meta ? { src: meta.srcLang, tgt: meta.tgtLang } : null, blockingQa };
  } finally {
    project.close();
  }
}

/** The project's pair and the portal client it is work for, or null if the project is gone. */
function readJob(
  path: string,
): { pair: { src: string; tgt: string }; portalClientId: number | null } | null {
  if (!existsSync(path)) return null;
  const project = openProjectDb(path);
  try {
    const meta = getProject(project);
    return meta
      ? {
          pair: { src: meta.srcLang, tgt: meta.tgtLang },
          portalClientId: getPortalClient(project),
        }
      : null;
  } finally {
    project.close();
  }
}

interface CapacityView {
  readonly status: string | null;
  readonly note: string | null;
  readonly setAt: string | null;
}

/** Today as the server counts it: the first day of a job, and where a vendor's past time off ends. */
const today = (): string => utcCalendarDate(new Date());

/** A capacity as a vendor sees it: who set it is not part of it (an owner's account id stays theirs). */
function capacityView(c: Capacity | null): CapacityView {
  return c
    ? { status: c.status, note: c.note, setAt: c.setAt }
    : { status: null, note: null, setAt: null };
}

/**
 * The words of a project by match tier, memories consulted, on a worker:
 * a retrieval per distinct segment is bulk work (`project.analyseTiers`,
 * CLAUDE.md: "bulk work is a job, never a request"), and an offer waits for
 * it without holding the event loop.
 */
async function analyseProject(path: string): Promise<TierWords> {
  const outcome = await startJob('project.analyseTiers', { projectPath: path }).done;
  if (outcome.status !== 'done') throw new Error('the tier analysis was cancelled');
  return outcome.value;
}

/** The client's price typed on the project (issue #154), or null for none. */
function readClientPrice(path: string) {
  const project = openProjectDb(path);
  try {
    return getClientPrice(project);
  } finally {
    project.close();
  }
}

/** `404 no such statement`: a missing statement, another vendor's and a stranger's alike (issue #158). */
const noStatement = (reply: FastifyReply) =>
  reply.code(404).send({ error: 'no such statement' });

/** `404 no such assignment`: what a missing assignment, a missing roster and a stranger all get. */
const noSuch = (reply: FastifyReply) =>
  reply.code(404).send({ error: 'no such assignment' });

export function registerAssignmentRoutes(
  app: FastifyInstance,
  deps: AssignmentRouteDeps,
): void {
  const { storageRoot, platform } = deps;

  const openRoster = (tenant: Tenant) => openRosterFile(storageRoot, tenant);
  const openOrCreateRoster = (tenant: Tenant) =>
    openOrCreateRosterFile(storageRoot, tenant);

  /**
   * The session's own tenant's roster, or null: none yet, or no tenant at all. A vendor has
   * no tenant, so on every staff-only read they get what an empty roster of their own always
   * gave them (a 404 or an empty list), never an error that tells them what they are.
   */
  const ownRoster = (req: FastifyRequest): Roster | null => {
    const tenant = deps.ownTenant(req);
    return tenant === null ? null : openRoster(tenant);
  };

  /** The server's clock: the one a cascade's groups open by and a deadline is read at. */
  const clock = (): Date => (deps.now ?? (() => new Date()))();

  /**
   * Whether the vendor may see this job: it is theirs, or they are in its pool and, on
   * a cascade, their group has opened (issue #429). Anyone else gets a stranger's 404.
   */
  const seesJob = (roster: Roster, a: Assignment, vendorId: number): boolean =>
    a.vendorId === vendorId || isPoolMemberOpen(roster, a.id, vendorId, clock());

  /** What the owner sees: the whole assignment, its pool by account id and its history. */
  function ownerView(roster: Roster, a: Assignment, rework?: Map<number, ReworkSummary>) {
    const accountOf = (vendorId: number) =>
      getVendor(roster, vendorId)?.accountId ?? null;
    return {
      ...vendorView(a, roster, 'owner', rework),
      // Why the vendor declined, when they said (issue #423): owner-only, as the history is.
      declineReason: a.declineReason,
      analysis: getAssignmentAnalysis(roster, a.id),
      payable: getAssignmentPayable(roster, a.id),
      payment: getPaymentState(roster, a.id),
      vendorAccountId: a.vendorId === null ? null : accountOf(a.vendorId),
      eligible: listPoolMembers(roster, a.id).map(accountOf),
      // A cascade's groups and when each opens (issue #429), or null for a plain post.
      cascade:
        getCascade(roster, a.id)?.map((g) => ({
          group: g.group,
          opensAt: g.opensAt,
          vendors: g.vendorIds.map(accountOf),
        })) ?? null,
      events: listAssignmentEvents(roster, a.id).map((e) => ({
        from: e.from,
        to: e.to,
        by: e.actorLabel ?? e.actor,
        note: e.note,
        at: e.at,
      })),
    };
  }

  /**
   * What a vendor sees: the job, never another person's address or the history. `viewer`
   * is who reads it: the owner, or a vendor by roster id. The rework rounds and their note
   * (issue #427) are the owner's and the job's own vendor's alone: a pool member who did not
   * claim the job can still open it, and must not read the PM's feedback on whoever did. A
   * list passes the rounds it read for all its jobs at once (`reworkOf`); one job reads its own.
   */
  function vendorView(
    a: Assignment,
    roster: Roster,
    viewer: number | 'owner',
    rework?: Map<number, ReworkSummary>,
  ) {
    const own = viewer === 'owner' || (a.vendorId !== null && a.vendorId === viewer);
    const round = own ? (rework ?? reworkSummaries(roster, [a.id])).get(a.id) : undefined;
    return {
      id: a.id,
      project: a.projectName,
      channel: a.channel,
      status: a.status,
      deadline: a.deadline,
      instructions: a.instructions,
      // The specialty the owner named for the job (issue #423), shown like the instructions.
      specialty: a.specialty,
      reopenedFrom: a.reopenedFrom,
      offeredAt: a.createdAt,
      // Overdue, due soon or neither, read now and never stored (issue #209): the
      // vendor's reminder, by the same rules and lead as the owner's notices.
      deadlineState: deadlineState(
        { status: a.status, deadline: a.deadline, createdAt: a.createdAt },
        getReminderLead(roster),
        clock().getTime(),
      ),
      // How many times the PM sent the job back, and what the latest round asks for
      // (issue #427): read from the log, never stored.
      reworkRounds: round?.rounds ?? 0,
      reworkNote: round?.note ?? null,
    };
  }

  /** The rework rounds of a list of jobs, read once for the list. */
  const reworkOf = (roster: Roster, list: readonly Assignment[]) =>
    reworkSummaries(
      roster,
      list.map((a) => a.id),
    );

  /** The tenant named by `?tenant=`, or null if it is not a valid tenant id. */
  function tenantParam(req: FastifyRequest): Tenant | null {
    const asked = (req.query as { tenant?: unknown } | undefined)?.tenant;
    if (typeof asked !== 'string' || !/^[1-9]\d{0,14}$/.test(asked)) return null;
    // On a tenant's host (D14) only that tenant can be named: another's is a missing one.
    if (req.hostTenant && Number(asked) !== req.hostTenant.id) return null;
    return getTenantById(platform, Number(asked));
  }

  /**
   * The tenants whose roster the vendor is on that this request may reach: all of them on the
   * bare host, and on a tenant's host (D14) that tenant alone, so a vendor's page there shows
   * that tenant's work and none of another's.
   */
  function rosterTenantsFor(req: FastifyRequest, accountId: number): number[] {
    const all = listRosterTenants(platform, accountId);
    return req.hostTenant ? all.filter((id) => id === req.hostTenant!.id) : all;
  }

  /** Whether `tenant` is the session's own: the staff side of a route that serves both. */
  const isOwn = (req: FastifyRequest, tenant: Tenant): boolean =>
    deps.ownTenant(req)?.id === tenant.id;

  function mapError(err: unknown, reply: FastifyReply) {
    if (err instanceof AssignmentAccessError || err instanceof NoPayableError) {
      return noSuch(reply);
    }
    if (err instanceof PaymentConflictError || err instanceof StatementConflictError) {
      return reply.code(409).send({ error: err.message });
    }
    if (err instanceof NoStatementError) return noStatement(reply);
    if (err instanceof ReviewBlockedError) {
      return reply.code(409).send({ error: err.message, blocking: err.blocking });
    }
    // A deferred project whose QA is out of date (issue #361): run QA, then review.
    if (err instanceof QaStaleError) {
      return reply.code(409).send({ error: err.message, qaStale: true });
    }
    if (
      err instanceof InvalidAssignmentTransitionError ||
      err instanceof AssignmentPartyError ||
      err instanceof AssignmentConflictError
    ) {
      return reply.code(409).send({ error: err.message });
    }
    if (err instanceof VendorError) return reply.code(400).send({ error: err.message });
    throw err;
  }

  // The owner offers a project: to one vendor (`channel: "direct"`, one
  // account in `vendors`) or to a pool (`"pool"`, one or more). The
  // vendors are named by account id and must be on the owner's roster. A
  // vendor outside the project's client's pool is a 409 naming them, unless
  // `overrideClientPool: true` says the owner means it (issue #403), which the
  // roster logs. A cascade (issue #429) is a pool post that names
  // `cascade: { groups: [[account ids], ...], waitHours }` in place of `vendors`:
  // each group may claim one wait after the one before.
  app.post<{
    Body: {
      project?: unknown;
      channel?: unknown;
      vendors?: unknown;
      deadline?: unknown;
      instructions?: unknown;
      specialty?: unknown;
      overrideClientPool?: unknown;
      cascade?: unknown;
    };
  }>('/api/assignments', async (req, reply) => {
    const tenant = deps.ownTenant(req);
    const body = req.body ?? {};
    const {
      project,
      channel,
      vendors,
      deadline,
      instructions,
      specialty,
      overrideClientPool,
      cascade,
    } = body;
    if (typeof project !== 'string' || !isSlug(project)) {
      return reply.code(400).send({ error: 'project must be a project name' });
    }
    if (channel !== 'direct' && channel !== 'pool') {
      return reply.code(400).send({ error: 'channel must be "direct" or "pool"' });
    }
    const isAccounts = (list: unknown): list is number[] =>
      Array.isArray(list) &&
      list.every((v) => Number.isSafeInteger(v) && (v as number) > 0);
    // A cascade's groups, by account id, in place of `vendors`; its rules are the roster's.
    let groups: number[][] | null = null;
    let waitHours: unknown;
    if (cascade !== undefined && cascade !== null) {
      const c = cascade as { groups?: unknown; waitHours?: unknown };
      if (channel !== 'pool' || vendors !== undefined) {
        return reply.code(400).send({
          error: 'a cascade is a pool post that names groups instead of vendors',
        });
      }
      if (
        typeof cascade !== 'object' ||
        !Array.isArray(c.groups) ||
        !c.groups.every(isAccounts)
      ) {
        return reply
          .code(400)
          .send({ error: 'cascade.groups must be a list of lists of account ids' });
      }
      groups = c.groups;
      waitHours = c.waitHours;
    } else if (!isAccounts(vendors)) {
      return reply.code(400).send({ error: 'vendors must be a list of account ids' });
    }
    if (channel === 'direct' && (vendors as number[]).length !== 1) {
      return reply.code(400).send({ error: 'a direct offer names exactly one vendor' });
    }
    for (const [field, value] of [
      ['deadline', deadline],
      ['instructions', instructions],
      ['specialty', specialty],
    ] as const) {
      if (value !== undefined && value !== null && typeof value !== 'string') {
        return reply.code(400).send({ error: `${field} must be text` });
      }
    }
    if (overrideClientPool !== undefined && typeof overrideClientPool !== 'boolean') {
      return reply.code(400).send({ error: 'overrideClientPool must be true or false' });
    }
    const job = tenant ? readJob(projectPath(storageRoot, tenant, project)) : null;
    if (!tenant || !job) {
      return reply.code(404).send({ error: `no project named "${project}"` });
    }

    const roster = openOrCreateRoster(tenant);
    try {
      const vendorIdsOf = (accounts: number[]): number[] | string => {
        const ids: number[] = [];
        for (const accountId of accounts) {
          const entry = getVendorByAccount(roster, accountId);
          if (!entry) return `account #${accountId} is not on your roster`;
          ids.push(entry.id);
        }
        return ids;
      };
      const named = (groups ?? [vendors as number[]]).map(vendorIdsOf);
      const unknown = named.find((g): g is string => typeof g === 'string');
      if (unknown !== undefined) return reply.code(400).send({ error: unknown });
      const idGroups = named as number[][];
      const vendorIds = idGroups.flat();
      const fields = {
        projectName: project,
        deadline: (deadline as string | null | undefined) ?? null,
        instructions: (instructions as string | null | undefined) ?? null,
        // The project's words by tier as they stand now, frozen with the offer
        // (backlog #116): a tier cannot be read from a segment later.
        analysis: await analyseProject(projectPath(storageRoot, tenant, project)),
        // The pair too, for the vendor's record per pair (issue #197), and the specialty
        // the owner names, for the record per specialty (issue #423).
        pair: job.pair,
        specialty: (specialty as string | null | undefined) ?? null,
        actor: deps.sessionActor(req),
        clientPool: {
          portalClientId: job.portalClientId,
          override: overrideClientPool === true,
        },
      };
      const assignment =
        channel === 'direct'
          ? createDirectOffer(roster, { ...fields, vendorId: vendorIds[0]! })
          : groups
            ? postToPool(roster, {
                ...fields,
                cascade: { groups: idGroups, waitHours: waitHours as number },
                now: clock(),
              })
            : postToPool(roster, { ...fields, vendorIds });
      return reply.code(201).send({ assignment: ownerView(roster, assignment) });
    } catch (err) {
      // Named by account id, as the request named them (issue #403).
      if (err instanceof ClientPoolError) {
        return reply.code(409).send({
          error:
            "not in this client's vendor pool: add them to it, or set overrideClientPool",
          outsideClientPool: err.outside.map((id) => getVendor(roster, id)!.accountId),
        });
      }
      return mapError(err, reply);
    } finally {
      roster.close();
    }
  });

  // One assignment. Staff (no `?tenant`, or their own tenant's id) see all of
  // it on their tenant's roster; a vendor (`?tenant=<the tenant's id>`) sees the job
  // if it is theirs or they are in its pool.
  app.get<{ Params: { id: string } }>('/api/assignments/:id', async (req, reply) => {
    const me = deps.account(req);
    const id = /^[1-9]\d{0,14}$/.test(req.params.id) ? Number(req.params.id) : 0;
    const asked = (req.query as { tenant?: unknown } | undefined)?.tenant;
    const tenant = asked === undefined ? deps.ownTenant(req) : tenantParam(req);
    if (!tenant || id === 0) return noSuch(reply);
    const roster = openRoster(tenant);
    if (!roster) return noSuch(reply);
    try {
      const assignment = getAssignment(roster, id);
      if (!assignment) return noSuch(reply);
      if (isOwn(req, tenant)) {
        return { assignment: ownerView(roster, assignment) };
      }
      const vendor = getVendorByAccount(roster, me.id);
      const mine = vendor !== null && seesJob(roster, assignment, vendor.id);
      return mine
        ? { assignment: vendorView(assignment, roster, vendor.id) }
        : noSuch(reply);
    } finally {
      roster.close();
    }
  });

  // One feed across every tenant whose roster lists the signed-in account (#52a): the
  // vendor cannot be asked to name the tenants who engage them. Each assignment carries
  // its tenant and when it was offered, newest first. A tenant with no roster file, or
  // whose roster no longer lists the account, is skipped, never an error.
  app.get('/api/vendor/feed', async (req) => {
    const me = deps.account(req);
    const groups = {
      needsResponse: [],
      claimable: [],
      active: [],
      delivered: [],
    } as Record<
      'needsResponse' | 'claimable' | 'active' | 'delivered',
      Array<ReturnType<typeof vendorView> & { tenantId: number }>
    >;
    for (const tenantId of rosterTenantsFor(req, me.id)) {
      const tenant = getTenantById(platform, tenantId);
      if (!tenant) continue;
      const roster = openRoster(tenant);
      if (!roster) continue;
      try {
        const vendor = getVendorByAccount(roster, me.id);
        if (!vendor) continue;
        const feed = vendorFeed(roster, vendor.id, clock());
        const rework = reworkOf(roster, Object.values(feed).flat());
        for (const key of Object.keys(groups) as Array<keyof typeof groups>) {
          for (const a of feed[key])
            groups[key].push({ ...vendorView(a, roster, vendor.id, rework), tenantId });
        }
      } finally {
        roster.close();
      }
    }
    for (const list of Object.values(groups)) {
      list.sort((a, b) => b.offeredAt.localeCompare(a.offeredAt) || b.id - a.id);
    }
    // The projects this vendor was made a reviser of (issue #447): no job stands for them, so
    // they are listed beside the jobs. The grants are the access, read as `openProject` reads
    // them, not through the roster index, which a failed step can leave short; on a tenant's
    // host, that tenant's alone (D14).
    const revising = listAuthorizationsFor(platform, me.id)
      .filter(
        (g) =>
          g.scope === 'reviser' &&
          (!req.hostTenant || g.project.tenantId === req.hostTenant.id),
      )
      .map((g) => ({ tenantId: g.project.tenantId, project: g.project.name }));
    return { ...groups, revising };
  });

  // A vendor's capacity on every roster that lists them (backlog #54, decision 8): one row
  // per roster, current only, null where they have never set one. The rows are the tenants'
  // files, so a vendor on two rosters has two statuses and each is set on its own.
  app.get('/api/vendor/capacity', async (req) => {
    const me = deps.account(req);
    const rosters: Array<
      { tenantId: number } & CapacityView & { timeOff: readonly DateWindow[] }
    > = [];
    for (const tenantId of rosterTenantsFor(req, me.id)) {
      const tenant = getTenantById(platform, tenantId);
      if (!tenant) continue;
      const roster = openRoster(tenant);
      if (!roster) continue;
      try {
        const vendor = getVendorByAccount(roster, me.id);
        if (!vendor) continue;
        rosters.push({
          tenantId,
          ...capacityView(getCapacity(roster, vendor.id)),
          // Only what is still to come: a period that has ended is of no use to anyone.
          timeOff: getTimeOff(roster, vendor.id, { endingFrom: today() }),
        });
      } finally {
        roster.close();
      }
    }
    return { rosters };
  });

  // A vendor's time off on one roster (issue #156): the whole list, replaced, as the
  // availability panel shows it. Kept like capacity: the vendor's own, per roster, not
  // audited. It feeds the advisory eligibility read and refuses no offer. Periods that
  // have already ended are dropped, so the list cannot grow with the past.
  app.put<{ Body: { timeOff?: unknown } | undefined }>(
    '/api/vendor/time-off',
    async (req, reply) => {
      const me = deps.account(req);
      const tenant = tenantParam(req);
      if (!tenant || isOwn(req, tenant)) return noSuch(reply);
      const parsed = parseTimeOff(req.body?.timeOff);
      if (typeof parsed === 'string') return reply.code(400).send({ error: parsed });
      const roster = openRoster(tenant);
      if (!roster) return noSuch(reply);
      try {
        const vendor = getVendorByAccount(roster, me.id);
        if (!vendor) return noSuch(reply);
        const from = today();
        setTimeOff(
          roster,
          vendor.id,
          parsed.filter((w) => w.to >= from),
        );
        return {
          tenantId: tenant.id,
          timeOff: getTimeOff(roster, vendor.id, { endingFrom: from }),
        };
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    },
  );

  app.put<{ Body: { status?: unknown; note?: unknown } | undefined }>(
    '/api/vendor/capacity',
    async (req, reply) => {
      const me = deps.account(req);
      const tenant = tenantParam(req);
      if (!tenant || isOwn(req, tenant)) return noSuch(reply);
      const { status, note } = req.body ?? {};
      if (!isCapacityStatus(status)) {
        return reply.code(400).send({ error: 'status must be available, busy or away' });
      }
      if (note !== undefined && note !== null && typeof note !== 'string') {
        return reply.code(400).send({ error: 'note must be text' });
      }
      const roster = openRoster(tenant);
      if (!roster) return noSuch(reply);
      try {
        const vendor = getVendorByAccount(roster, me.id);
        if (!vendor) return noSuch(reply);
        const saved = setCapacity(roster, {
          vendorId: vendor.id,
          status,
          note: note ?? null,
          setBy: me.id,
        });
        return { tenantId: tenant.id, ...capacityView(saved) };
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    },
  );

  // The job a vendor is working on a project, if any (backlog #53): the editor asks it to
  // show their payable. The newest assignment of the vendor's own on that project that is
  // past the answer (accepted, in progress or delivered); the same identical 404 as the
  // offer when there is none, the roster does not list them, or the project is not named.
  app.get<{ Querystring: { tenant?: string; project?: string } }>(
    '/api/vendor/job',
    async (req, reply) => {
      const me = deps.account(req);
      const tenant = tenantParam(req);
      const project = req.query.project;
      if (!tenant || isOwn(req, tenant) || !isSlug(project ?? '')) return noSuch(reply);
      const roster = openRoster(tenant);
      if (!roster) return noSuch(reply);
      try {
        const vendor = getVendorByAccount(roster, me.id);
        if (!vendor) return noSuch(reply);
        const job = listAssignmentsFor(roster, vendor.id).find(
          (a) =>
            a.projectName === project &&
            (a.status === 'accepted' ||
              a.status === 'in_progress' ||
              a.status === 'delivered'),
        );
        return job ? { id: job.id, status: job.status } : noSuch(reply);
      } finally {
        roster.close();
      }
    },
  );

  // A vendor's job feed, on the roster `?tenant=` names. The session's own tenant is
  // not a vendor's feed (the tenant's list is #51), and a roster the caller is
  // not on is the same 404.
  app.get('/api/assignments', async (req, reply) => {
    const me = deps.account(req);
    // No `?tenant`: the tenant's own list (backlog #51), newest first. A vendor has no
    // tenant, so theirs is empty, as it always was.
    if ((req.query as { tenant?: unknown } | undefined)?.tenant === undefined) {
      const mine = deps.ownTenant(req);
      const own = mine === null ? null : openRoster(mine);
      if (!own) return { assignments: [] };
      try {
        const all = listAssignments(own);
        const rework = reworkOf(own, all);
        return { assignments: all.map((a) => ownerView(own, a, rework)) };
      } finally {
        own.close();
      }
    }
    const tenant = tenantParam(req);
    if (!tenant || isOwn(req, tenant)) return noSuch(reply);
    const roster = openRoster(tenant);
    if (!roster) return noSuch(reply);
    try {
      const vendor = getVendorByAccount(roster, me.id);
      if (!vendor) return noSuch(reply);
      const feed = vendorFeed(roster, vendor.id, clock());
      const rework = reworkOf(roster, Object.values(feed).flat());
      const view = (a: Assignment) => vendorView(a, roster, vendor.id, rework);
      return {
        needsResponse: feed.needsResponse.map(view),
        claimable: feed.claimable.map(view),
        active: feed.active.map(view),
        delivered: feed.delivered.map(view),
      };
    } finally {
      roster.close();
    }
  });

  // Opening an offer (vendor-spec §7, #50): what a vendor needs before
  // answering. Deliberately no total (decision 10): the tier words and the
  // vendor's own rate card are both here, and the sum is theirs to read.
  app.get<{ Params: { id: string } }>(
    '/api/assignments/:id/offer',
    async (req, reply) => {
      const me = deps.account(req);
      const tenant = tenantParam(req);
      const id = /^[1-9]\d{0,14}$/.test(req.params.id) ? Number(req.params.id) : 0;
      if (!tenant || id === 0 || isOwn(req, tenant)) return noSuch(reply);
      const roster = openRoster(tenant);
      if (!roster) return noSuch(reply);
      try {
        const vendor = getVendorByAccount(roster, me.id);
        const assignment = getAssignment(roster, id);
        const mine =
          vendor !== null &&
          assignment !== null &&
          seesJob(roster, assignment, vendor.id);
        if (!vendor || !assignment || !mine) return noSuch(reply);

        const preview = readPreview(
          projectPath(storageRoot, tenant, assignment.projectName),
        );
        const analysis = getAssignmentAnalysis(roster, assignment.id);
        const card = vendorRateCardAt(roster, vendor.id, assignment.createdAt)
          .filter(
            (r) =>
              !preview?.pair ||
              (r.pair.src === preview.pair.src && r.pair.tgt === preview.pair.tgt),
          )
          .map((r) => ({
            src: r.pair.src,
            tgt: r.pair.tgt,
            tier: r.tier,
            rateMicros: r.rateMicros,
            currency: r.currency,
          }));
        return {
          assignment: vendorView(assignment, roster, vendor.id),
          offer: {
            analysis: analysis
              ? {
                  at: analysis.at,
                  words: analysis.words,
                  totalWords: Object.values(analysis.words).reduce(
                    (n, w) => n + (w ?? 0),
                    0,
                  ),
                }
              : null,
            source: preview
              ? { segments: preview.segments, preview: preview.sample }
              : null,
            // Null until delivered; then the amount that locked (decision 10).
            payable: getAssignmentPayable(roster, assignment.id),
            rateCard: card,
          },
        };
      } finally {
        roster.close();
      }
    },
  );

  // Makes the translators' project grants match the roster (backlog #121): the accept
  // and the review each change two files with no transaction between them, so a failure
  // between the move and the grant or revoke is mended here, not by repeating a step
  // that is terminal. The owner's, idempotent, and a run that finds nothing writes nothing.
  app.post('/api/assignments/reconcile', async (req) => {
    const tenant = deps.ownTenant(req);
    const roster = tenant === null ? null : openRoster(tenant);
    if (!tenant || !roster)
      return { granted: [], revoked: [], skipped: [], memberships: [] };
    try {
      const grants = reconcileAssignmentGrants(roster, platform, {
        tenantId: tenant.id,
        actor: deps.sessionActor(req),
      });
      // The membership index too (#52a): backfills rosters written before it existed.
      return {
        ...grants,
        memberships: reconcileMemberships(roster, platform, tenant.id),
      };
    } finally {
      roster.close();
    }
  });

  // The owner's sign-off (backlog #51, vendor-spec §4): `delivered → reviewed`,
  // refused while the project has a blocking QA issue, and ending the vendor's
  // access to the project. Owner-only: it opens the caller's own roster, so a
  // vendor reaches nothing here.
  app.post<{ Params: { id: string }; Body: { note?: unknown } | undefined }>(
    '/api/assignments/:id/review',
    async (req, reply) => {
      const tenant = deps.ownTenant(req);
      const id = /^[1-9]\d{0,14}$/.test(req.params.id) ? Number(req.params.id) : 0;
      if (id === 0 || !tenant) return noSuch(reply);
      const note = req.body?.note;
      if (note !== undefined && note !== null && typeof note !== 'string') {
        return reply.code(400).send({ error: 'note must be text' });
      }
      const roster = openRoster(tenant);
      if (!roster) return noSuch(reply);
      try {
        const assignment = getAssignment(roster, id);
        if (!assignment) return noSuch(reply);
        const path = projectPath(storageRoot, tenant, assignment.projectName);
        if (!existsSync(path)) {
          return reply.code(409).send({
            error: `the project "${assignment.projectName}" is gone: there is nothing to review the job against`,
          });
        }
        const project = openProjectDb(path);
        let reviewed: Assignment;
        try {
          reviewed = reviewAssignment(roster, project, {
            assignmentId: id,
            note: (note as string | null | undefined) ?? null,
            actor: deps.sessionActor(req),
          });
        } finally {
          project.close();
        }
        // The job is closed, so the translator's access to the editor ends. Two
        // files, so not one transaction: the move is committed, the revoke is
        // idempotent and follows (vendor-spec §4, #51 note).
        const vendor =
          reviewed.vendorId === null ? null : getVendor(roster, reviewed.vendorId);
        if (vendor) {
          revokeProjectAuthorization(platform, {
            accountId: vendor.accountId,
            project: { tenantId: tenant.id, name: reviewed.projectName },
            actor: deps.sessionActor(req),
          });
        }
        return { assignment: ownerView(roster, reviewed) };
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    },
  );

  // A job's process record (issue #335, vendor-spec.md's #335 note): what the job went
  // through, put together from the roster and the project's log when asked, never stored.
  // Staff only (every staff role holds `work`): it opens the caller's own roster, so a
  // vendor, who would read the engine in it, reaches nothing. A project that is gone
  // leaves what the roster alone knows.
  app.get<{ Params: { id: string } }>(
    '/api/assignments/:id/process-record',
    async (req, reply) => {
      const tenant = deps.ownTenant(req);
      const id = /^[1-9]\d{0,14}$/.test(req.params.id) ? Number(req.params.id) : 0;
      if (id === 0 || !tenant) return noSuch(reply);
      const roster = openRoster(tenant);
      if (!roster) return noSuch(reply);
      try {
        const assignment = getAssignment(roster, id);
        if (!assignment) return noSuch(reply);
        const path = projectPath(storageRoot, tenant, assignment.projectName);
        const project = existsSync(path) ? openProjectDb(path) : null;
        try {
          return {
            record: processRecord(roster, project, id),
            projectGone: project === null,
          };
        } finally {
          project?.close();
        }
      } finally {
        roster.close();
      }
    },
  );

  // A rework round (issue #427, vendor-spec.md's #427 note): `delivered → in_progress`,
  // the same job back to the same vendor with a note saying what to fix. The pay locked
  // at the first delivery stays, and so does the vendor's access to the project, which
  // only the review ends. Owner-only, as the review is.
  app.post<{ Params: { id: string }; Body: { note?: unknown } | undefined }>(
    '/api/assignments/:id/rework',
    async (req, reply) => {
      const tenant = deps.ownTenant(req);
      const id = /^[1-9]\d{0,14}$/.test(req.params.id) ? Number(req.params.id) : 0;
      if (id === 0 || !tenant) return noSuch(reply);
      const note = req.body?.note;
      if (typeof note !== 'string') {
        return reply.code(400).send({ error: 'note is text: what the vendor is to fix' });
      }
      const roster = openRoster(tenant);
      if (!roster) return noSuch(reply);
      try {
        if (!getAssignment(roster, id)) return noSuch(reply);
        const reworked = reworkAssignment(roster, {
          assignmentId: id,
          note,
          actor: deps.sessionActor(req),
        });
        return { assignment: ownerView(roster, reworked) };
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    },
  );

  const accountParam = (raw: string): number =>
    /^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : 0;

  // --- payments against locked payables (backlog #112, vendor-spec.md) ---
  // Every route here opens the caller's own roster, so a vendor reaches
  // nothing of the owner's side, and a stranger gets the identical 404.

  /** A ledger row as the owner sees it: the vendor by account id and the label they chose. */
  const ledgerView = (r: LedgerEntry) => ({
    assignment: r.assignmentId,
    project: r.project,
    vendorAccountId: r.vendorAccountId,
    vendor: r.vendorLabel,
    currency: r.currency,
    words: r.words,
    totalMicros: r.totalMicros,
    complete: r.complete,
    lockedAt: r.lockedAt,
    status: r.status,
    paidOn: r.paidOn,
    daysToPay: r.paidOn === null ? null : daysToPay(r.lockedAt, r.paidOn),
  });

  /** `?vendor=<account id>&from=&to=&status=` as a ledger filter, or the reply that refuses it. */
  function ledgerFilter(
    roster: Roster,
    query: Record<string, unknown>,
  ): LedgerFilter | { reject: 'no_such_vendor' | string } {
    const filter: { -readonly [K in keyof LedgerFilter]: LedgerFilter[K] } = {};
    for (const key of ['vendor', 'from', 'to', 'status'] as const) {
      const v = query[key];
      if (v !== undefined && typeof v !== 'string')
        return { reject: `${key} must be text` };
    }
    if (typeof query.vendor === 'string') {
      const account = accountParam(query.vendor);
      const vendor = account === 0 ? null : getVendorByAccount(roster, account);
      if (!vendor) return { reject: 'no_such_vendor' };
      filter.vendorId = vendor.id;
    }
    if (typeof query.from === 'string') filter.from = query.from;
    if (typeof query.to === 'string') filter.to = query.to;
    if (typeof query.status === 'string') {
      if (query.status !== 'paid' && query.status !== 'unpaid') {
        return { reject: 'status is paid or unpaid' };
      }
      filter.status = query.status as PaymentStatus;
    }
    return filter;
  }

  // The pay run: every locked payable that matches, with a total per currency
  // (never converted) split into unpaid and paid.
  app.get('/api/payables', async (req, reply) => {
    const roster = ownRoster(req);
    if (!roster) return { payables: [], totals: [] };
    try {
      const filter = ledgerFilter(roster, req.query as Record<string, unknown>);
      if ('reject' in filter) {
        return filter.reject === 'no_such_vendor'
          ? noSuch(reply)
          : reply.code(400).send({ error: filter.reject });
      }
      const rows = listLedger(roster, filter);
      return { payables: rows.map(ledgerView), totals: totalsByCurrency(rows) };
    } catch (err) {
      return mapError(err, reply);
    } finally {
      roster.close();
    }
  });

  // The same list as a CSV, and a record that it left: a count and the digest
  // of the bytes, never a name or an amount (`payables.exported`).
  app.get('/api/payables.csv', async (req, reply) => {
    const roster = ownRoster(req);
    if (!roster) return noSuch(reply);
    try {
      const filter = ledgerFilter(roster, req.query as Record<string, unknown>);
      if ('reject' in filter) {
        return filter.reject === 'no_such_vendor'
          ? noSuch(reply)
          : reply.code(400).send({ error: filter.reject });
      }
      const rows = listLedger(roster, filter);
      const csv = ledgerCsv(rows);
      recordLedgerExport(roster, {
        rows: rows.length,
        sha256: createHash('sha256').update(csv).digest('hex'),
        actor: deps.sessionActor(req),
      });
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="payables.csv"')
        .send(csv);
    } catch (err) {
      return mapError(err, reply);
    } finally {
      roster.close();
    }
  });

  const paymentView = (roster: Roster, id: number) => ({
    ...getPaymentState(roster, id),
    events: listPaymentEvents(roster, id).map((e) => ({
      kind: e.kind,
      paidOn: e.paidOn,
      by: e.actorLabel ?? e.actor,
      note: e.note,
      at: e.at,
    })),
  });

  // The owner records that a locked payable was paid, on the day the money
  // moved. A payable already paid is a 409: reopen it to correct the record.
  app.post<{
    Params: { id: string };
    Body: { paidOn?: unknown; note?: unknown } | undefined;
  }>('/api/assignments/:id/payment', async (req, reply) => {
    const id = accountParam(req.params.id);
    if (id === 0) return noSuch(reply);
    const { paidOn, note } = req.body ?? {};
    if (typeof paidOn !== 'string') {
      return reply.code(400).send({ error: 'paidOn is a date: YYYY-MM-DD' });
    }
    if (note !== undefined && note !== null && typeof note !== 'string') {
      return reply.code(400).send({ error: 'note must be text' });
    }
    const roster = ownRoster(req);
    if (!roster) return noSuch(reply);
    try {
      recordPayment(roster, {
        assignmentId: id,
        paidOn,
        note: (note as string | null | undefined) ?? null,
        actor: deps.sessionActor(req),
      });
      return { payment: paymentView(roster, id) };
    } catch (err) {
      return mapError(err, reply);
    } finally {
      roster.close();
    }
  });

  // Withdraws a payment record to correct it; the log keeps both events.
  app.post<{ Params: { id: string }; Body: { note?: unknown } | undefined }>(
    '/api/assignments/:id/payment/reopen',
    async (req, reply) => {
      const id = accountParam(req.params.id);
      if (id === 0) return noSuch(reply);
      const note = req.body?.note;
      if (note !== undefined && note !== null && typeof note !== 'string') {
        return reply.code(400).send({ error: 'note must be text' });
      }
      const roster = ownRoster(req);
      if (!roster) return noSuch(reply);
      try {
        reopenPayment(roster, {
          assignmentId: id,
          note: (note as string | null | undefined) ?? null,
          actor: deps.sessionActor(req),
        });
        return { payment: paymentView(roster, id) };
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    },
  );

  // A vendor's own record across every roster that lists them, the feed's
  // shape: what each job locked at, whether it is paid, and how long it took.
  // Their rows only (`vendorId`), and no tenant total.
  app.get('/api/vendor/payments', async (req) => {
    const me = deps.account(req);
    const items: Array<ReturnType<typeof vendorPaymentView>> = [];
    const rows: LedgerEntry[] = [];
    for (const tenantId of rosterTenantsFor(req, me.id)) {
      const tenant = getTenantById(platform, tenantId);
      if (!tenant) continue;
      const roster = openRoster(tenant);
      if (!roster) continue;
      try {
        const vendor = getVendorByAccount(roster, me.id);
        if (!vendor) continue;
        for (const r of listLedger(roster, { vendorId: vendor.id })) {
          rows.push(r);
          items.push(vendorPaymentView(tenantId, r));
        }
      } finally {
        roster.close();
      }
    }
    items.sort(
      (a, b) => b.lockedAt.localeCompare(a.lockedAt) || b.assignment - a.assignment,
    );
    return { payments: items, totals: totalsByCurrency(rows) };
  });

  function vendorPaymentView(tenantId: number, r: LedgerEntry) {
    return {
      tenantId,
      assignment: r.assignmentId,
      project: r.project,
      currency: r.currency,
      words: r.words,
      totalMicros: r.totalMicros,
      complete: r.complete,
      lockedAt: r.lockedAt,
      status: r.status,
      paidOn: r.paidOn,
      daysToPay: r.paidOn === null ? null : daysToPay(r.lockedAt, r.paidOn),
    };
  }

  // --- statements of locked payables (issue #158, vendor-spec.md's #158 note) ---

  /** A statement as its owner reads it: the vendor by account and label, its lines and totals. */
  function statementView(roster: Roster, s: Statement) {
    return {
      ...statementSummaryView(roster, s),
      payables: s.payables.map(ledgerView),
      totals: totalsByCurrency(s.payables),
      events: s.events,
    };
  }

  function statementSummaryView(roster: Roster, s: StatementSummary) {
    const vendor = getVendor(roster, s.vendorId);
    return {
      id: s.id,
      vendorAccountId: vendor?.accountId ?? null,
      vendor: vendor?.displayName ?? (vendor ? `account ${vendor.accountId}` : null),
      periodFrom: s.periodFrom,
      periodTo: s.periodTo,
      issuedBy: s.issuedBy,
      issuedAt: s.issuedAt,
      status: s.status,
      lines: s.lines,
    };
  }

  /** A statement as its vendor reads it: their own lines, no other vendor, no staff label. */
  function vendorStatementView(tenantId: number, s: Statement) {
    return {
      tenantId,
      id: s.id,
      periodFrom: s.periodFrom,
      periodTo: s.periodTo,
      issuedAt: s.issuedAt,
      status: s.status,
      lines: s.lines,
      payables: s.payables.map((r) => vendorPaymentView(tenantId, r)),
      totals: totalsByCurrency(s.payables),
      events: s.events.map((e) => ({ kind: e.kind, note: e.note, at: e.at })),
    };
  }

  // The owner's statements, newest first; one vendor's with `?vendor=<account id>`.
  app.get('/api/statements', async (req, reply) => {
    const roster = ownRoster(req);
    if (!roster) return { statements: [] };
    try {
      const asked = (req.query as { vendor?: unknown }).vendor;
      let vendorId: number | undefined;
      if (asked !== undefined) {
        const account = typeof asked === 'string' ? accountParam(asked) : 0;
        const vendor = account === 0 ? null : getVendorByAccount(roster, account);
        if (!vendor) return noSuch(reply);
        vendorId = vendor.id;
      }
      return {
        statements: listStatements(roster, { vendorId }).map((s) =>
          statementSummaryView(roster, s),
        ),
      };
    } finally {
      roster.close();
    }
  });

  // The owner issues a statement: every payable of the vendor that locked in the period and is on
  // no live statement. Nothing to state is a 409; a vendor not on the roster the stranger's 404.
  app.post<{ Body: { vendor?: unknown; from?: unknown; to?: unknown } | undefined }>(
    '/api/statements',
    async (req, reply) => {
      const { vendor, from, to } = req.body ?? {};
      if (typeof vendor !== 'number' || !Number.isSafeInteger(vendor) || vendor < 1) {
        return reply.code(400).send({ error: 'vendor is an account id' });
      }
      if (typeof from !== 'string' || typeof to !== 'string') {
        return reply.code(400).send({ error: 'from and to are dates: YYYY-MM-DD' });
      }
      const tenant = deps.ownTenant(req);
      const roster = tenant === null ? null : openRoster(tenant);
      if (!roster) return noSuch(reply);
      try {
        const v = getVendorByAccount(roster, vendor);
        if (!v) return noSuch(reply);
        const s = issueStatement(roster, {
          vendorId: v.id,
          from,
          to,
          actor: deps.sessionActor(req),
          now: clock(),
        });
        return reply.code(201).send({ statement: statementView(roster, s) });
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    },
  );

  app.get<{ Params: { id: string } }>('/api/statements/:id', async (req, reply) => {
    const id = accountParam(req.params.id);
    const roster = id === 0 ? null : ownRoster(req);
    if (!roster) return noStatement(reply);
    try {
      const s = getStatement(roster, id);
      return s ? { statement: statementView(roster, s) } : noStatement(reply);
    } finally {
      roster.close();
    }
  });

  // The owner withdraws a statement as issued or disputed: its payables may be stated again.
  app.post<{ Params: { id: string }; Body: { note?: unknown } | undefined }>(
    '/api/statements/:id/withdraw',
    async (req, reply) => {
      const id = accountParam(req.params.id);
      const note = req.body?.note;
      if (note !== undefined && note !== null && typeof note !== 'string') {
        return reply.code(400).send({ error: 'note must be text' });
      }
      const roster = id === 0 ? null : ownRoster(req);
      if (!roster) return noStatement(reply);
      try {
        const s = answerStatement(roster, {
          statementId: id,
          kind: 'withdrawn',
          party: 'owner',
          note: (note as string | null | undefined) ?? null,
          actor: deps.sessionActor(req),
          now: clock(),
        });
        return { statement: statementView(roster, s) };
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    },
  );

  // One statement's lines as the ledger's CSV, logged as \`payables.exported\` with its id, a count
  // and a digest, never a name or an amount.
  app.get<{ Params: { id: string } }>('/api/statements/:id/csv', async (req, reply) => {
    const id = accountParam(req.params.id);
    const roster = id === 0 ? null : ownRoster(req);
    if (!roster) return noStatement(reply);
    try {
      const s = getStatement(roster, id);
      if (!s) return noStatement(reply);
      const csv = ledgerCsv(s.payables);
      recordLedgerExport(roster, {
        rows: s.payables.length,
        sha256: createHash('sha256').update(csv).digest('hex'),
        actor: deps.sessionActor(req),
        statementId: s.id,
      });
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="statement-${s.id}.csv"`)
        .send(csv);
    } finally {
      roster.close();
    }
  });

  // A vendor's own statements across every roster that lists them, newest first (the payments'
  // shape): never another vendor's, and nothing of the owner's but what the statement states.
  app.get('/api/vendor/statements', async (req) => {
    const me = deps.account(req);
    const items: Array<ReturnType<typeof vendorStatementView>> = [];
    for (const tenantId of rosterTenantsFor(req, me.id)) {
      const tenant = getTenantById(platform, tenantId);
      const roster = tenant ? openRoster(tenant) : null;
      if (!roster) continue;
      try {
        const vendor = getVendorByAccount(roster, me.id);
        if (!vendor) continue;
        for (const s of listStatements(roster, { vendorId: vendor.id })) {
          const full = getStatement(roster, s.id, { vendorId: vendor.id });
          if (full) items.push(vendorStatementView(tenantId, full));
        }
      } finally {
        roster.close();
      }
    }
    items.sort((a, b) => b.issuedAt.localeCompare(a.issuedAt) || b.id - a.id);
    return { statements: items };
  });

  // The vendor confirms or disputes their own statement, on the roster \`?tenant=\` names. A dispute
  // says what is wrong. Another vendor's statement, and one on a roster that does not list them, is
  // the stranger's 404.
  for (const [verb, kind] of [
    ['confirm', 'confirmed'],
    ['dispute', 'disputed'],
  ] as const) {
    app.post<{ Params: { id: string }; Body: { note?: unknown } | undefined }>(
      `/api/vendor/statements/:id/${verb}`,
      async (req, reply) => {
        const me = deps.account(req);
        const id = accountParam(req.params.id);
        const note = req.body?.note;
        if (note !== undefined && note !== null && typeof note !== 'string') {
          return reply.code(400).send({ error: 'note must be text' });
        }
        const tenant = tenantParam(req);
        if (id === 0 || !tenant || isOwn(req, tenant)) return noStatement(reply);
        const roster = openRoster(tenant);
        if (!roster) return noStatement(reply);
        try {
          const vendor = getVendorByAccount(roster, me.id);
          if (!vendor) return noStatement(reply);
          const s = answerStatement(roster, {
            statementId: id,
            kind,
            party: 'vendor',
            vendorId: vendor.id,
            note: (note as string | null | undefined) ?? null,
            actor: deps.sessionActor(req),
            now: clock(),
          });
          return { statement: vendorStatementView(tenant.id, s) };
        } catch (err) {
          return mapError(err, reply);
        } finally {
          roster.close();
        }
      },
    );
  }

  // --- the owner's roster (backlog #51): who they engage, and what they pay ---

  const rateView = (r: ReturnType<typeof vendorRateHistory>[number]) => ({
    src: r.pair.src,
    tgt: r.pair.tgt,
    tier: r.tier,
    rateMicros: r.rateMicros,
    currency: r.currency,
    effectiveFrom: r.effectiveFrom,
  });

  // The roster: account id and display name, languages and specialties. Never an email.
  app.get('/api/vendors', async (req) => {
    const roster = ownRoster(req);
    if (!roster) return { vendors: [] };
    try {
      const rows = vendorRecordRows(roster);
      // The revision error score rides beside each record, under the tenant's weights and
      // pass mark (issue #449), so the screen computes nothing.
      const scoring = getErrorScoring(roster);
      const scored = (r: VendorRecord) => scoreRecord(r, scoring);
      return {
        scoring,
        vendors: listVendors(roster).map((v) => {
          const p = getProfile(roster, v.id)!;
          const held = rows.get(v.id) ?? [];
          const byPair = vendorRecordByPair(held);
          const bySpecialty = vendorRecordBySpecialty(held);
          return {
            accountId: p.accountId,
            displayName: p.displayName,
            languages: p.languages,
            specialties: p.specialties,
            // Counts with their sample sizes (vendor-spec.md, #123 and #197 notes), and the
            // one score, the revision errors' (#449 note); per pair as frozen at offer, with
            // what no pair covers.
            record: scored(vendorRecord(held)),
            recordByPair: {
              ...byPair,
              pairs: byPair.pairs.map((g) => ({ ...g, record: scored(g.record) })),
            },
            // And per specialty named at offer (issue #423).
            recordBySpecialty: {
              ...bySpecialty,
              specialties: bySpecialty.specialties.map((g) => ({
                ...g,
                record: scored(g.record),
              })),
            },
          };
        }),
      };
    } finally {
      roster.close();
    }
  });

  // Who on the roster fits a project, and why the others do not (backlog #128). Advisory
  // (vendor-spec.md, the #156 note): it filters nothing and an offer or a pool post still
  // goes to anyone on the roster. The caller's own project and roster only; the pair is the
  // project's, the specialty is what the owner types.
  app.get<{ Querystring: { project?: string; specialty?: string; deadline?: string } }>(
    '/api/vendors/eligibility',
    async (req, reply) => {
      const tenant = deps.ownTenant(req);
      const { project, specialty, deadline } = req.query;
      if (!isSlug(project ?? ''))
        return reply.code(400).send({ error: 'name a project' });
      if (specialty !== undefined && typeof specialty !== 'string') {
        return reply.code(400).send({ error: 'specialty must be text' });
      }
      // The job's days: from today to its deadline (a date, or the date of an instant), or
      // today alone with none, so time off that covers today is still named (issue #156).
      const deadlineDay =
        deadline === undefined || deadline === '' ? null : String(deadline).slice(0, 10);
      if (deadlineDay !== null && !isCalendarDate(deadlineDay)) {
        return reply.code(400).send({ error: 'deadline must be a date, YYYY-MM-DD' });
      }
      const start = today();
      const window = {
        from: start,
        to: deadlineDay !== null && deadlineDay > start ? deadlineDay : start,
      };
      const job = tenant
        ? readJob(projectPath(deps.storageRoot, tenant, project!))
        : null;
      if (!tenant || !job) return reply.code(404).send({ error: 'no such project' });
      const { pair, portalClientId } = job;
      const named = normalizeSpecialty(specialty ?? '');
      const roster = openRoster(tenant);
      const fits = roster
        ? assessRoster(roster, { ...pair, specialty, window }, { portalClientId })
        : [];
      const rows = roster ? vendorRecordRows(roster) : new Map();
      const scoring = roster
        ? getErrorScoring(roster)
        : { weights: DEFAULT_ERROR_WEIGHTS, passMark: null };
      roster?.close();
      const view = (f: (typeof fits)[number]) => ({
        accountId: f.accountId,
        displayName: f.displayName,
        // Their record in this project's pair (issue #197): advice beside the fit, which
        // filters and sorts nothing (vendor-spec.md, the #123 and #197 notes).
        pairRecord: scoreRecord(
          vendorRecordInPair(rows.get(f.vendorId) ?? [], pair),
          scoring,
        ),
        // In the specialty the owner typed, when they typed one (issue #423); null otherwise.
        specialtyRecord: named
          ? scoreRecord(
              vendorRecordInSpecialty(rows.get(f.vendorId) ?? [], named),
              scoring,
            )
          : null,
      });
      return {
        pair,
        window,
        eligible: fits.filter((f) => f.reasons.length === 0).map(view),
        excluded: fits
          .filter((f) => f.reasons.length > 0)
          .map((f) => ({ ...view(f), reasons: f.reasons })),
      };
    },
  );

  // The pay each roster vendor's card would give for the project as it stands (issue #434,
  // vendor-spec.md's #434 note): its words by tier, analysed on a worker as an offer does, priced
  // with the rates in force now by `priceTierWords`, the function that locks pay at delivery.
  // Advice beside eligibility, which it does not filter or sort. The client's price and each
  // margin are an admin's alone (`margins`): a pm gets the pay and no `price` key at all.
  app.get<{ Querystring: { project?: string } }>(
    '/api/vendors/estimates',
    async (req, reply) => {
      const tenant = deps.ownTenant(req);
      const { project } = req.query;
      if (!isSlug(project ?? ''))
        return reply.code(400).send({ error: 'name a project' });
      const path = tenant ? projectPath(deps.storageRoot, tenant, project!) : null;
      const job = path ? readJob(path) : null;
      if (!tenant || !path || !job)
        return reply.code(404).send({ error: 'no such project' });
      const price = deps.seesMargins(req) ? readClientPrice(path) : undefined;
      const now = clock();
      const base = {
        pair: job.pair,
        at: now.toISOString(),
        ...(price === undefined ? {} : { price }),
      };
      // A word is not a unit of work in a language that does not space its words, so a
      // per-word card prices nothing there (`priceTierWords` refuses it): say so once.
      if (!hasSpacedWords(job.pair.src)) {
        return { ...base, perWord: false, words: null, estimates: [] };
      }
      const words = await analyseProject(path);
      const roster = openRoster(tenant);
      if (!roster) return { ...base, perWord: true, words, estimates: [] };
      try {
        const estimates = listVendors(roster).map((v) => {
          let pay: EstimatePay | 'mixed_currency';
          try {
            const p = priceTierWords(roster, {
              vendorId: v.id,
              pair: job.pair,
              words,
              at: now,
            });
            pay = {
              currency: p.currency,
              totalMicros: p.totalMicros,
              unpriced: p.unpriced,
            };
          } catch (err) {
            if (!(err instanceof MixedCurrencyError)) throw err;
            pay = 'mixed_currency';
          }
          return {
            accountId: v.accountId,
            displayName: v.displayName,
            ...offerEstimate(pay, price),
          };
        });
        return { ...base, perWord: true, words, estimates };
      } finally {
        roster.close();
      }
    },
  );

  app.post<{
    Body: {
      account?: unknown;
      displayName?: unknown;
      languages?: unknown;
      specialties?: unknown;
    };
  }>('/api/vendors', async (req, reply) => {
    const tenant = deps.tenant(req);
    const { account, displayName, languages, specialties } = req.body ?? {};
    if (!Number.isSafeInteger(account) || (account as number) < 1) {
      return reply.code(400).send({ error: 'account must be an account id' });
    }
    if (
      displayName !== undefined &&
      displayName !== null &&
      typeof displayName !== 'string'
    ) {
      return reply.code(400).send({ error: 'displayName must be text' });
    }
    const pairs = languages === undefined ? [] : languages;
    if (
      !Array.isArray(pairs) ||
      !pairs.every(
        (p) =>
          typeof p === 'object' &&
          p !== null &&
          typeof (p as { src?: unknown }).src === 'string' &&
          typeof (p as { tgt?: unknown }).tgt === 'string',
      )
    ) {
      return reply.code(400).send({ error: 'languages must be a list of { src, tgt }' });
    }
    const tags = specialties === undefined ? [] : specialties;
    if (!Array.isArray(tags) || !tags.every((t) => typeof t === 'string')) {
      return reply.code(400).send({ error: 'specialties must be a list of text' });
    }
    // One answer for an account that does not exist and one that is not a vendor's:
    // an owner learns nothing about which ids are taken.
    const target = getAccountById(platform, account as number);
    if (!target || target.role !== 'vendor') {
      return reply
        .code(400)
        .send({ error: `account #${account} is not a vendor account` });
    }
    // The index first, the roster second: a failure between them leaves a harmless row
    // that shows its account nothing, never a vendor the index does not know.
    addRosterMembership(platform, { tenantId: tenant.id, accountId: target.id });
    const roster = openOrCreateRoster(tenant);
    try {
      const vendor = addVendor(roster, {
        accountId: target.id,
        displayName: (displayName as string | null | undefined) ?? null,
        languages: pairs as Array<{ src: string; tgt: string }>,
        specialties: tags as string[],
        actor: deps.sessionActor(req),
      });
      const profile = getProfile(roster, vendor.id)!;
      return reply.code(201).send({
        vendor: {
          accountId: profile.accountId,
          displayName: profile.displayName,
          languages: profile.languages,
          specialties: profile.specialties,
        },
      });
    } catch (err) {
      return mapError(err, reply);
    } finally {
      roster.close();
    }
  });

  // A portal client's vendor pool (backlog #130, issue #156): the roster vendors the owner has
  // approved for that client, by account id. An empty pool is no restriction. Advice only: it
  // feeds the eligibility read and nothing refuses an offer. The client id is the owner's
  // number for a client in the portal, never checked against it.
  const poolAccounts = (
    roster: NonNullable<ReturnType<typeof openRoster>>,
    clientId: number,
  ) => getClientPool(roster, clientId).map((id) => getVendor(roster, id)!.accountId);
  app.get('/api/client-pools', async (req) => {
    const roster = ownRoster(req);
    if (!roster) return { pools: [] };
    try {
      return {
        pools: listClientPools(roster).map((p) => ({
          clientId: p.portalClientId,
          vendors: p.vendorIds.map((id) => getVendor(roster, id)!.accountId),
        })),
      };
    } finally {
      roster.close();
    }
  });
  app.put<{ Params: { clientId: string }; Body: { vendors?: unknown } | undefined }>(
    '/api/client-pools/:clientId',
    async (req, reply) => {
      const clientId = Number(req.params.clientId);
      if (!Number.isSafeInteger(clientId) || clientId < 1) {
        return reply
          .code(400)
          .send({ error: 'clientId must be a positive whole number' });
      }
      const accounts = req.body?.vendors;
      if (
        !Array.isArray(accounts) ||
        !accounts.every((a) => Number.isSafeInteger(a) && (a as number) >= 1)
      ) {
        return reply.code(400).send({ error: 'vendors must be a list of account ids' });
      }
      const tenant = deps.tenant(req);
      const roster = openOrCreateRoster(tenant);
      try {
        // One answer for an account that is not on the roster, whatever it is.
        const ids: number[] = [];
        for (const account of accounts as number[]) {
          const vendor = getVendorByAccount(roster, account);
          if (!vendor) {
            return reply
              .code(400)
              .send({ error: `account #${account} is not on your roster` });
          }
          ids.push(vendor.id);
        }
        const change = setClientPool(roster, {
          portalClientId: clientId,
          vendorIds: ids,
          actor: deps.sessionActor(req),
        });
        return {
          clientId,
          vendors: poolAccounts(roster, clientId),
          changed: change.added.length + change.removed.length > 0,
        };
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    },
  );

  // A vendor's whole rate history, oldest first: a rate is a row, never an edit.
  app.get<{ Params: { accountId: string } }>(
    '/api/vendors/:accountId/rates',
    async (req, reply) => {
      // The address is checked before the roster is opened: returning early with
      // the file open leaks a handle, and Windows will not delete an open file.
      const accountId = accountParam(req.params.accountId);
      if (accountId === 0) return reply.code(404).send({ error: 'no such vendor' });
      const roster = ownRoster(req);
      if (!roster) return reply.code(404).send({ error: 'no such vendor' });
      try {
        const vendor = getVendorByAccount(roster, accountId);
        if (!vendor) return reply.code(404).send({ error: 'no such vendor' });
        return { rates: vendorRateHistory(roster, vendor.id).map(rateView) };
      } finally {
        roster.close();
      }
    },
  );

  // Adds a rate (`#46`'s rules: not before today, not before the newest for the same
  // pair and tier). A refusal is a 400 saying why.
  app.put<{
    Params: { accountId: string };
    Body: {
      src?: unknown;
      tgt?: unknown;
      tier?: unknown;
      rateMicros?: unknown;
      currency?: unknown;
      effectiveFrom?: unknown;
    };
  }>('/api/vendors/:accountId/rates', async (req, reply) => {
    const accountId = accountParam(req.params.accountId);
    if (accountId === 0) return reply.code(404).send({ error: 'no such vendor' });
    const roster = ownRoster(req);
    if (!roster) return reply.code(404).send({ error: 'no such vendor' });
    try {
      const vendor = getVendorByAccount(roster, accountId);
      if (!vendor) return reply.code(404).send({ error: 'no such vendor' });
      const { src, tgt, tier, rateMicros, currency, effectiveFrom } = req.body ?? {};
      if (
        typeof src !== 'string' ||
        typeof tgt !== 'string' ||
        typeof tier !== 'string' ||
        typeof rateMicros !== 'number' ||
        typeof currency !== 'string' ||
        typeof effectiveFrom !== 'string'
      ) {
        return reply.code(400).send({
          error:
            'a rate needs src, tgt, tier, rateMicros (a number), currency and effectiveFrom (text)',
        });
      }
      const entry = setVendorRate(roster, {
        vendorId: vendor.id,
        pair: { src, tgt },
        tier: tier as RateTier,
        rateMicros,
        currency,
        effectiveFrom,
        actor: deps.sessionActor(req),
      });
      return reply.code(201).send({ rate: rateView(entry) });
    } catch (err) {
      return mapError(err, reply);
    } finally {
      roster.close();
    }
  });

  // A vendor's competence records (issue #334, vendor-spec.md's #334 note), withdrawn ones
  // included, oldest first: the evidence the tenant keeps, in its own words. Staff only, as
  // the rates are; nothing reads them to filter or gate.
  const competenceView = (c: CompetenceRecord) => ({
    id: c.id,
    role: c.role,
    src: c.pair.src,
    tgt: c.pair.tgt,
    specialty: c.specialty,
    qualification: c.qualification,
    evidenceRef: c.evidenceRef,
    validUntil: c.validUntil,
    recordedBy: c.recordedBy,
    recordedAt: c.recordedAt,
    withdrawn: c.withdrawn,
  });

  app.get<{ Params: { accountId: string } }>(
    '/api/vendors/:accountId/competences',
    async (req, reply) => {
      const accountId = accountParam(req.params.accountId);
      if (accountId === 0) return reply.code(404).send({ error: 'no such vendor' });
      const roster = ownRoster(req);
      if (!roster) return reply.code(404).send({ error: 'no such vendor' });
      try {
        const vendor = getVendorByAccount(roster, accountId);
        if (!vendor) return reply.code(404).send({ error: 'no such vendor' });
        return { competences: listCompetences(roster, vendor.id).map(competenceView) };
      } finally {
        roster.close();
      }
    },
  );

  // Keeps a record. A refusal is a 400 saying why (`competenceProblem`, the pair's rules).
  app.post<{
    Params: { accountId: string };
    Body: {
      role?: unknown;
      src?: unknown;
      tgt?: unknown;
      specialty?: unknown;
      qualification?: unknown;
      evidenceRef?: unknown;
      validUntil?: unknown;
    };
  }>('/api/vendors/:accountId/competences', async (req, reply) => {
    const accountId = accountParam(req.params.accountId);
    if (accountId === 0) return reply.code(404).send({ error: 'no such vendor' });
    const roster = ownRoster(req);
    if (!roster) return reply.code(404).send({ error: 'no such vendor' });
    try {
      const vendor = getVendorByAccount(roster, accountId);
      if (!vendor) return reply.code(404).send({ error: 'no such vendor' });
      const { role, src, tgt, specialty, qualification, evidenceRef, validUntil } =
        req.body ?? {};
      if (
        !isCompetenceRole(role) ||
        typeof src !== 'string' ||
        typeof tgt !== 'string' ||
        typeof qualification !== 'string' ||
        typeof evidenceRef !== 'string' ||
        (specialty !== undefined &&
          specialty !== null &&
          typeof specialty !== 'string') ||
        (validUntil !== undefined &&
          validUntil !== null &&
          typeof validUntil !== 'string')
      ) {
        return reply.code(400).send({
          error:
            'a competence record needs a role (translator or reviser), src, tgt, qualification and evidenceRef (text), and may name a specialty and validUntil',
        });
      }
      const kept = recordCompetence(roster, {
        vendorId: vendor.id,
        role,
        pair: { src, tgt },
        specialty: (specialty as string | null | undefined) ?? null,
        qualification,
        evidenceRef,
        validUntil: (validUntil as string | null | undefined) || null,
        actor: deps.sessionActor(req),
      });
      return reply.code(201).send({ competence: competenceView(kept) });
    } catch (err) {
      return mapError(err, reply);
    } finally {
      roster.close();
    }
  });

  // Withdraws a record: a row beside it, never an edit. Another vendor's record, or one
  // already withdrawn, is a 400 from the repository.
  app.post<{ Params: { accountId: string; id: string } }>(
    '/api/vendors/:accountId/competences/:id/withdraw',
    async (req, reply) => {
      const accountId = accountParam(req.params.accountId);
      const id = /^[1-9]\d{0,14}$/.test(req.params.id) ? Number(req.params.id) : 0;
      if (accountId === 0 || id === 0)
        return reply.code(404).send({ error: 'no such vendor' });
      const roster = ownRoster(req);
      if (!roster) return reply.code(404).send({ error: 'no such vendor' });
      try {
        const vendor = getVendorByAccount(roster, accountId);
        if (!vendor) return reply.code(404).send({ error: 'no such vendor' });
        const withdrawn = withdrawCompetence(roster, {
          vendorId: vendor.id,
          competenceId: id,
          actor: deps.sessionActor(req),
        });
        return { competence: competenceView(withdrawn) };
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    },
  );

  /** A vendor's answer: claim, accept or decline, on the roster `?owner=` names. */
  function vendorMove(
    verb: 'claim' | 'accept' | 'decline' | 'start' | 'deliver',
    move: (
      roster: Roster,
      o: Parameters<typeof claimAssignment>[1],
      tenant: Tenant,
    ) => Assignment,
  ): void {
    app.post<{
      Params: { id: string };
      Body: { note?: unknown; reason?: unknown } | undefined;
    }>(`/api/assignments/:id/${verb}`, async (req, reply) => {
      const me = deps.account(req);
      const tenant = tenantParam(req);
      const id = /^[1-9]\d{0,14}$/.test(req.params.id) ? Number(req.params.id) : 0;
      if (!tenant || id === 0 || isOwn(req, tenant)) return noSuch(reply);
      const note = req.body?.note;
      if (note !== undefined && note !== null && typeof note !== 'string') {
        return reply.code(400).send({ error: 'note must be text' });
      }
      // A decline's reason (issue #423): one of the closed list, and only on a decline.
      const reason = req.body?.reason ?? null;
      if (reason !== null && (verb !== 'decline' || !isDeclineReason(reason))) {
        return reply.code(400).send({
          error:
            verb === 'decline'
              ? `reason must be one of ${DECLINE_REASONS.join(', ')}`
              : 'a reason is given only when declining',
        });
      }
      const roster = openRoster(tenant);
      if (!roster) return noSuch(reply);
      try {
        const vendor = getVendorByAccount(roster, me.id);
        if (!vendor) return noSuch(reply);
        // The project's reviser does not take the job of translating it (issue #447): a
        // translator's grant never replaces a reviser's, so the accept would leave them with
        // a job and no way into it. Asked only of a job this vendor may see, so the answer
        // says nothing about anyone else's.
        if (verb === 'claim' || verb === 'accept') {
          const job = getAssignment(roster, id);
          const visible =
            job !== null &&
            (job.vendorId === vendor.id ||
              (job.status === 'pool_open' &&
                isPoolMemberOpen(roster, id, vendor.id, clock())));
          if (
            visible &&
            scopeOf(platform, me.id, { tenantId: tenant.id, name: job.projectName }) ===
              'reviser'
          ) {
            return reply.code(409).send({
              error:
                'you revise this project: a reviser does not translate it. Ask the project manager to withdraw your reviser access first',
            });
          }
        }
        const assignment = move(
          roster,
          {
            assignmentId: id,
            vendorId: vendor.id,
            note: (note as string | null | undefined) ?? null,
            declineReason: reason,
            actor: deps.sessionActor(req),
            now: clock(),
          },
          tenant,
        );
        if (verb === 'accept') {
          // Accepting opens the editor: the grant of #45. Two files, so not
          // one transaction: the move is committed, the grant is idempotent
          // and follows (vendor-spec §4, #48 note).
          grantProjectAuthorization(platform, {
            accountId: me.id,
            project: { tenantId: tenant.id, name: assignment.projectName },
            scope: 'assigned_translator',
            actor: deps.sessionActor(req),
          });
        }
        return { assignment: vendorView(assignment, roster, vendor.id) };
      } catch (err) {
        return mapError(err, reply);
      } finally {
        roster.close();
      }
    });
  }

  vendorMove('claim', claimAssignment);
  vendorMove('accept', acceptAssignment);
  vendorMove('decline', declineAssignment);
  vendorMove('start', startAssignment);
  // Delivering locks the payable (#120), which is priced per the project's pair, and fixes
  // the project's blocking QA findings for the vendor's record (issue #197). The project is
  // read only for the job's own vendor: anyone else is refused by the move.
  vendorMove('deliver', (roster, o, tenant) => {
    const current = getAssignment(roster, o.assignmentId);
    const read =
      current && current.vendorId === o.vendorId
        ? readDelivery(projectPath(storageRoot, tenant, current.projectName))
        : { pair: null, blockingQa: null };
    return deliverAssignment(roster, { ...o, ...read });
  });
}
