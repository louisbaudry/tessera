/**
 * Assignments in an owner's `.ctv` (vendor-spec.md §4, its #48
 * implementation note). The lifecycle's rules are `vendor-core`'s
 * (`transitionAssignment`); this is the storage around them, and the one
 * place a move is made.
 *
 * **`moveAssignment` is what makes a claim safe.** It takes the write lock
 * first (`BEGIN IMMEDIATE`), reads the row, asks `transitionAssignment`
 * whether the edge exists and whose it is, checks the acting vendor, then
 * writes with `UPDATE … WHERE status = <what it read>` and checks that one
 * row changed. Two vendors claiming one pool job resolve to one claim and
 * one rejection, on one connection or two: the second takes the lock after
 * the first has committed, reads `claimed`, and is refused. A read-then-write
 * in a deferred transaction would instead fail the loser with a raw
 * `SQLITE_BUSY`, which no route could tell from a real error.
 */

import { formatActor, type AuditActor } from '@cat-tool/core';
import {
  cascadeOpensAt,
  initialStatus,
  isCascadeWait,
  isDeclineReason,
  MAX_CASCADE_GROUPS,
  MAX_CASCADE_WAIT_HOURS,
  poolMemberOpen,
  isRateTier,
  normalizeSpecialty,
  outsideClientPool,
  RATE_TIERS,
  transitionAssignment,
  type AssignmentChannel,
  type AssignmentParty,
  type AssignmentStatus,
  type DeclineReason,
  type RateTier,
  type TierWords,
} from '@cat-tool/vendor-core';
import type Database from 'better-sqlite3';

import { appendAuditEvent } from '../audit/events.js';
import { getClientPool } from './client-pools.js';
import { VendorError } from './error.js';
import { getVendor, normalizePair, type LanguagePair } from './vendors.js';
import { assignmentWebhookEvent, enqueueWebhook } from './webhooks.js';

/** Another move got there first: a route answers 409. */
export class AssignmentConflictError extends VendorError {
  constructor(message: string) {
    super(message);
    this.name = 'AssignmentConflictError';
  }
}

/** The vendor may not do this to this assignment (not theirs, not in the pool): a route answers 404. */
export class AssignmentAccessError extends VendorError {
  constructor(message: string) {
    super(message);
    this.name = 'AssignmentAccessError';
  }
}

export interface Assignment {
  readonly id: number;
  readonly projectName: string;
  readonly channel: AssignmentChannel;
  readonly status: AssignmentStatus;
  /** Null only while `pool_open`. */
  readonly vendorId: number | null;
  readonly deadline: string | null;
  readonly instructions: string | null;
  /** The declined assignment this one reposted, for a pool job a vendor declined. */
  readonly reopenedFrom: number | null;
  /**
   * The project's language pair when the job was offered (primary subtags), frozen
   * with it (issue #197). Null for a job offered before `.ctv` v11, or offered with none.
   */
  readonly pair: LanguagePair | null;
  /**
   * The specialty the owner named at offer (normalised), frozen with it (issue #423).
   * Null when none was named, or for a job offered before `.ctv` v13.
   */
  readonly specialty: string | null;
  /** The reason the vendor gave when declining (issue #423), or null for none given. */
  readonly declineReason: DeclineReason | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AssignmentEvent {
  readonly id: number;
  readonly assignmentId: number;
  readonly from: AssignmentStatus | null;
  readonly to: AssignmentStatus;
  readonly actor: string;
  readonly actorLabel: string | null;
  readonly note: string | null;
  readonly at: string;
}

interface Row {
  id: number;
  project_name: string;
  channel: AssignmentChannel;
  status: AssignmentStatus;
  vendor_id: number | null;
  deadline: string | null;
  instructions: string | null;
  reopened_from: number | null;
  src_lang: string | null;
  tgt_lang: string | null;
  specialty: string | null;
  decline_reason: DeclineReason | null;
  created_at: string;
  updated_at: string;
}

/**
 * Every read of an assignment: the row and the reason its decline gave, if any. A view
 * would be a second definition living in each file; this is one, in code.
 */
const SELECT_ASSIGNMENT = `SELECT a.*, d.reason AS decline_reason
  FROM assignment a LEFT JOIN assignment_decline d ON d.assignment_id = a.id`;

const fromRow = (r: Row): Assignment => ({
  id: r.id,
  projectName: r.project_name,
  channel: r.channel,
  status: r.status,
  vendorId: r.vendor_id,
  deadline: r.deadline,
  instructions: r.instructions,
  reopenedFrom: r.reopened_from,
  pair:
    r.src_lang !== null && r.tgt_lang !== null
      ? { src: r.src_lang, tgt: r.tgt_lang }
      : null,
  specialty: r.specialty,
  declineReason: r.decline_reason,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const NOTE_LIMIT = 2000;

function cleanText(text: string | null | undefined, what: string): string | null {
  const trimmed = text?.trim() ?? '';
  if (trimmed.length > NOTE_LIMIT) {
    throw new VendorError(`${what} is at most ${NOTE_LIMIT} characters`);
  }
  return trimmed === '' ? null : trimmed;
}

function cleanDeadline(deadline: string | null | undefined): string | null {
  if (deadline === null || deadline === undefined || deadline.trim() === '') return null;
  const d = deadline.trim();
  if (Number.isNaN(Date.parse(d))) throw new VendorError(`"${d}" is not a deadline`);
  return new Date(d).toISOString();
}

/** The longest specialty an offer names, as a vendor's own tags are short labels. */
export const SPECIALTY_LIMIT = 100;

/** The specialty an offer stores: normalised as a vendor's tags are, or null for none. */
function cleanSpecialty(specialty: string | null | undefined): string | null {
  const tag = normalizeSpecialty(specialty ?? '');
  if (tag.length > SPECIALTY_LIMIT) {
    throw new VendorError(`a specialty is at most ${SPECIALTY_LIMIT} characters`);
  }
  return tag === '' ? null : tag;
}

function cleanProject(name: string): string {
  if (name.trim() === '') throw new VendorError('an assignment names a project');
  return name.trim();
}

function appendEvent(
  db: Database.Database,
  options: {
    assignmentId: number;
    from: AssignmentStatus | null;
    to: AssignmentStatus;
    actor: AuditActor;
    note?: string | null;
    at: string;
  },
): void {
  db.prepare(
    `INSERT INTO assignment_event
       (assignment_id, from_status, to_status, actor, actor_label, note, at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    options.assignmentId,
    options.from,
    options.to,
    formatActor(options.actor.actor),
    options.actor.label,
    options.note ?? null,
    options.at,
  );
  // The outbox row is written in the caller's transaction, beside the event it
  // reports, so a committed event is sent at least once (vendor-spec.md #125).
  enqueueWebhook(db, assignmentWebhookEvent(options), options.at);
}

export interface JobFields {
  readonly projectName: string;
  readonly deadline?: string | null;
  readonly instructions?: string | null;
  /**
   * The project's words by match tier, as they stand now: frozen with the
   * assignment (backlog #116). Omitted, none is recorded and the job has no
   * payable breakdown. A tier cannot be recovered later (an edit clears it).
   */
  readonly analysis?: TierWords;
  /**
   * The project's language pair as it stands now: frozen with the assignment for the
   * vendor's record per pair (issue #197). Stored as primary subtags; omitted, or not a
   * pair (`normalizePair` refuses it), none is recorded and the offer goes ahead all the
   * same: a record's input is never a reason to refuse an offer.
   */
  readonly pair?: LanguagePair | null;
  /**
   * The specialty the owner names for this job (issue #423), frozen with it for the
   * vendor's record per specialty. Stored as `normalizeSpecialty` makes it; omitted or
   * blank, none. Longer than `SPECIALTY_LIMIT` is refused (`VendorError`).
   */
  readonly specialty?: string | null;
  /** Who is offering it — required (audit-spec.md decision 3). */
  readonly actor: AuditActor;
  /**
   * The project's portal client, whose vendor pool the offer must keep to
   * (issue #403). Omitted, or with a null client, nothing is checked: a project
   * that is no client's work has no pool. The server always passes it.
   */
  readonly clientPool?: ClientPoolCheck;
  readonly now?: Date;
}

/** What an offer checks a client's vendor pool against (issue #403). */
export interface ClientPoolCheck {
  /** The project's portal client (`portal_client_setting`), or null for none. */
  readonly portalClientId: number | null;
  /**
   * The owner's explicit choice to offer outside the pool. Logged as
   * `client_pool.overridden` when it lets someone through; never a default.
   */
  readonly override?: boolean;
}

/**
 * An offer or a pool post names a vendor outside the project's client's pool
 * and the owner did not override it (issue #403). Nothing was written.
 */
export class ClientPoolError extends VendorError {
  /** The vendor ids (roster numbers, not account ids) the pool leaves out. */
  readonly outside: readonly number[];
  constructor(outside: readonly number[]) {
    super(
      `vendor${outside.length === 1 ? '' : 's'} ${outside.map((id) => `#${id}`).join(', ')} ` +
        "not in this client's pool: add them to it, or offer with the override",
    );
    this.name = 'ClientPoolError';
    this.outside = outside;
  }
}

/**
 * Holds an offer to the client's pool, inside the offer's transaction: throws
 * `ClientPoolError` for a vendor outside it without the override; with the
 * override, returns the ids it let through so the caller logs them once the
 * assignment has an id.
 */
function checkClientPool(
  db: Database.Database,
  check: ClientPoolCheck | undefined,
  vendorIds: readonly number[],
): { clientId: number; outside: number[] } | null {
  if (!check || check.portalClientId === null) return null;
  const outside = outsideClientPool(getClientPool(db, check.portalClientId), vendorIds);
  if (outside.length === 0) return null;
  if (check.override !== true) throw new ClientPoolError(outside);
  return { clientId: check.portalClientId, outside };
}

/** Records an owner's override of a client's pool (issue #403): ids only, never a name. */
function logPoolOverride(
  db: Database.Database,
  assignmentId: number,
  overridden: { clientId: number; outside: number[] },
  actor: AuditActor,
): void {
  appendAuditEvent(db, {
    actor,
    action: 'client_pool.overridden',
    subjectType: 'assignment',
    subjectId: String(assignmentId),
    detail: {
      assignment_id: assignmentId,
      client_id: overridden.clientId,
      vendor_ids: overridden.outside,
    },
  });
}

/** The pair an offer stores: normalised, or null when there is none to store. */
function offeredPair(pair: LanguagePair | null | undefined): LanguagePair | null {
  if (!pair) return null;
  try {
    return normalizePair(pair);
  } catch (err) {
    if (err instanceof VendorError) return null;
    throw err;
  }
}

export interface DirectOfferOptions extends JobFields {
  readonly vendorId: number;
}

/** Pushes a job to one named vendor: born `offered`. */
export function createDirectOffer(
  db: Database.Database,
  options: DirectOfferOptions,
): Assignment {
  const at = (options.now ?? new Date()).toISOString();
  return db.transaction((): Assignment => {
    if (!getVendor(db, options.vendorId)) {
      throw new VendorError(`no vendor #${options.vendorId} on this roster`);
    }
    const overridden = checkClientPool(db, options.clientPool, [options.vendorId]);
    const status = initialStatus('direct');
    const pair = offeredPair(options.pair);
    const info = db
      .prepare(
        `INSERT INTO assignment
           (project_name, channel, status, vendor_id, deadline, instructions, src_lang, tgt_lang,
            specialty, created_at, updated_at)
         VALUES (?, 'direct', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cleanProject(options.projectName),
        status,
        options.vendorId,
        cleanDeadline(options.deadline),
        cleanText(options.instructions, 'instructions'),
        pair?.src ?? null,
        pair?.tgt ?? null,
        cleanSpecialty(options.specialty),
        at,
        at,
      );
    const id = info.lastInsertRowid as number;
    if (options.analysis) freezeAnalysis(db, id, options.analysis, at);
    appendEvent(db, {
      assignmentId: id,
      from: null,
      to: status,
      actor: options.actor,
      at,
    });
    if (overridden) logPoolOverride(db, id, overridden, options.actor);
    return getAssignment(db, id)!;
  })();
}

/**
 * A cascade (issue #429): the post's vendors in groups, each group free to claim one
 * wait after the one before. Two to {@link MAX_CASCADE_GROUPS} groups, disjoint, none
 * empty, and none opening after the job's deadline.
 */
export interface CascadeOptions {
  readonly groups: ReadonlyArray<readonly number[]>;
  /** Whole hours between two groups, 1 to {@link MAX_CASCADE_WAIT_HOURS}. */
  readonly waitHours: number;
}

export interface PoolPostOptions extends JobFields {
  /** The vendors eligible to claim it, at least one: a plain post. Not with `cascade`. */
  readonly vendorIds?: readonly number[];
  /** The vendors in groups instead (issue #429). Not with `vendorIds`. */
  readonly cascade?: CascadeOptions;
}

/** One member to write: its vendor, and on a cascade its group and when that opens. */
interface MemberRow {
  readonly vendorId: number;
  readonly group: number | null;
  readonly opensAt: string | null;
}

/** The member rows of a post: every vendor open now, or each group at its time. */
function memberRows(
  options: PoolPostOptions,
  at: string,
  deadline: string | null,
): MemberRow[] {
  const { cascade, vendorIds } = options;
  if (cascade && vendorIds) {
    throw new VendorError('a pool post names its vendors or its groups, not both');
  }
  if (!cascade) {
    const ids = [...new Set(vendorIds ?? [])];
    if (ids.length === 0)
      throw new VendorError('a pool post needs at least one eligible vendor');
    return ids.map((vendorId) => ({ vendorId, group: null, opensAt: null }));
  }
  const { groups, waitHours } = cascade;
  if (groups.length < 2 || groups.length > MAX_CASCADE_GROUPS) {
    throw new VendorError(`a cascade has 2 to ${MAX_CASCADE_GROUPS} groups`);
  }
  if (!isCascadeWait(waitHours)) {
    throw new VendorError(
      `a cascade waits 1 to ${MAX_CASCADE_WAIT_HOURS} whole hours between groups`,
    );
  }
  const seen = new Set<number>();
  const rows: MemberRow[] = [];
  groups.forEach((members, i) => {
    const group = i + 1;
    if (members.length === 0) throw new VendorError(`group ${group} names no vendor`);
    const opensAt = cascadeOpensAt(at, group, waitHours);
    // A group that opens after the deadline could never take the job in time.
    if (deadline !== null && Date.parse(opensAt) >= Date.parse(deadline)) {
      throw new VendorError(`group ${group} would open after the deadline`);
    }
    for (const vendorId of members) {
      if (seen.has(vendorId)) {
        throw new VendorError(`vendor #${vendorId} is in more than one group`);
      }
      seen.add(vendorId);
      rows.push({ vendorId, group, opensAt });
    }
  });
  return rows;
}

const INSERT_MEMBER =
  'INSERT INTO assignment_pool_member (assignment_id, vendor_id, cascade_group, opens_at) VALUES (?, ?, ?, ?)';

/**
 * Posts a job to a set of eligible vendors: born `pool_open`, with no vendor. With
 * `cascade` the vendors come in groups that open one wait apart (issue #429).
 * Throws `VendorError` for a post that names no one, a bad cascade, or a vendor not on
 * the roster, and `ClientPoolError` for a vendor of any group outside the client's pool.
 */
export function postToPool(db: Database.Database, options: PoolPostOptions): Assignment {
  const at = (options.now ?? new Date()).toISOString();
  const deadline = cleanDeadline(options.deadline);
  const members = memberRows(options, at, deadline);
  const ids = members.map((m) => m.vendorId);
  return db.transaction((): Assignment => {
    for (const id of ids) {
      if (!getVendor(db, id)) throw new VendorError(`no vendor #${id} on this roster`);
    }
    const overridden = checkClientPool(db, options.clientPool, ids);
    const status = initialStatus('pool');
    const pair = offeredPair(options.pair);
    const info = db
      .prepare(
        `INSERT INTO assignment
           (project_name, channel, status, vendor_id, deadline, instructions, src_lang, tgt_lang,
            specialty, created_at, updated_at)
         VALUES (?, 'pool', ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cleanProject(options.projectName),
        status,
        deadline,
        cleanText(options.instructions, 'instructions'),
        pair?.src ?? null,
        pair?.tgt ?? null,
        cleanSpecialty(options.specialty),
        at,
        at,
      );
    const id = info.lastInsertRowid as number;
    const member = db.prepare(INSERT_MEMBER);
    for (const m of members) member.run(id, m.vendorId, m.group, m.opensAt);
    if (options.analysis) freezeAnalysis(db, id, options.analysis, at);
    appendEvent(db, {
      assignmentId: id,
      from: null,
      to: status,
      actor: options.actor,
      at,
    });
    if (overridden) logPoolOverride(db, id, overridden, options.actor);
    return getAssignment(db, id)!;
  })();
}

/** Records an analysis with an assignment, once: the table refuses an edit or a delete. */
function freezeAnalysis(
  db: Database.Database,
  assignmentId: number,
  words: TierWords,
  at: string,
): void {
  const insert = db.prepare(
    'INSERT INTO assignment_analysis (assignment_id, tier, words) VALUES (?, ?, ?)',
  );
  for (const tier of RATE_TIERS) {
    const n = words[tier] ?? 0;
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new VendorError(`words for ${tier} must be a non-negative integer`);
    }
    if (n > 0) insert.run(assignmentId, tier, n);
  }
  for (const key of Object.keys(words)) {
    if (!isRateTier(key)) throw new VendorError(`unknown rate tier "${key}"`);
  }
  db.prepare('UPDATE assignment SET analysed_at = ? WHERE id = ?').run(at, assignmentId);
}

/** A reposted job carries the analysis of the one it reposts: same project, same words. */
function copyAnalysis(db: Database.Database, from: number, to: number): void {
  const source = db
    .prepare('SELECT analysed_at FROM assignment WHERE id = ?')
    .get(from) as { analysed_at: string | null } | undefined;
  if (!source?.analysed_at) return;
  db.prepare(
    `INSERT INTO assignment_analysis (assignment_id, tier, words)
     SELECT ?, tier, words FROM assignment_analysis WHERE assignment_id = ?`,
  ).run(to, from);
  db.prepare('UPDATE assignment SET analysed_at = ? WHERE id = ?').run(
    source.analysed_at,
    to,
  );
}

export interface AssignmentAnalysis {
  /** When the words were counted: the offer's time. */
  readonly at: string;
  readonly words: TierWords;
}

/** The tier breakdown frozen with an assignment, or null if none was recorded. */
export function getAssignmentAnalysis(
  db: Database.Database,
  assignmentId: number,
): AssignmentAnalysis | null {
  const head = db
    .prepare('SELECT analysed_at FROM assignment WHERE id = ?')
    .get(assignmentId) as { analysed_at: string | null } | undefined;
  if (!head?.analysed_at) return null;
  const words: Partial<Record<RateTier, number>> = {};
  for (const r of db
    .prepare('SELECT tier, words FROM assignment_analysis WHERE assignment_id = ?')
    .all(assignmentId) as Array<{ tier: RateTier; words: number }>) {
    words[r.tier] = r.words;
  }
  return { at: head.analysed_at, words };
}

export function getAssignment(db: Database.Database, id: number): Assignment | null {
  const row = db.prepare(`${SELECT_ASSIGNMENT} WHERE a.id = ?`).get(id) as
    Row | undefined;
  return row ? fromRow(row) : null;
}

/** The vendors eligible to claim a pool job (kept after it is claimed), by vendor id. */
export function listPoolMembers(db: Database.Database, assignmentId: number): number[] {
  return (
    db
      .prepare(
        'SELECT vendor_id FROM assignment_pool_member WHERE assignment_id = ? ORDER BY vendor_id',
      )
      .all(assignmentId) as Array<{ vendor_id: number }>
  ).map((r) => r.vendor_id);
}

/** One group of a cascade (issue #429): its number, when it may claim, and its vendors. */
export interface CascadeGroup {
  readonly group: number;
  readonly opensAt: string;
  readonly vendorIds: number[];
}

/** The groups of a cascading post in order, or null for a plain post or a direct offer. */
export function getCascade(
  db: Database.Database,
  assignmentId: number,
): CascadeGroup[] | null {
  const rows = db
    .prepare(
      `SELECT vendor_id, cascade_group, opens_at FROM assignment_pool_member
       WHERE assignment_id = ? AND cascade_group IS NOT NULL
       ORDER BY cascade_group, vendor_id`,
    )
    .all(assignmentId) as Array<{
    vendor_id: number;
    cascade_group: number;
    opens_at: string;
  }>;
  if (rows.length === 0) return null;
  const groups: CascadeGroup[] = [];
  for (const r of rows) {
    const last = groups.at(-1);
    if (last?.group === r.cascade_group) last.vendorIds.push(r.vendor_id);
    else
      groups.push({
        group: r.cascade_group,
        opensAt: r.opens_at,
        vendorIds: [r.vendor_id],
      });
  }
  return groups;
}

/**
 * Whether a vendor is in a pool job's pool and their group has opened at `now`: on a
 * plain post, membership alone. Before their group opens a vendor is not in the pool
 * for any read or claim (issue #429), so nothing tells them the job waits for others.
 */
export function isPoolMemberOpen(
  db: Database.Database,
  assignmentId: number,
  vendorId: number,
  now: Date,
): boolean {
  const row = db
    .prepare(
      'SELECT opens_at FROM assignment_pool_member WHERE assignment_id = ? AND vendor_id = ?',
    )
    .get(assignmentId, vendorId) as { opens_at: string | null } | undefined;
  return row !== undefined && poolMemberOpen(row.opens_at, now.getTime());
}

/** The history of one assignment, oldest first. */
export function listAssignmentEvents(
  db: Database.Database,
  assignmentId: number,
): AssignmentEvent[] {
  return (
    db
      .prepare('SELECT * FROM assignment_event WHERE assignment_id = ? ORDER BY id')
      .all(assignmentId) as Array<{
      id: number;
      assignment_id: number;
      from_status: AssignmentStatus | null;
      to_status: AssignmentStatus;
      actor: string;
      actor_label: string | null;
      note: string | null;
      at: string;
    }>
  ).map((r) => ({
    id: r.id,
    assignmentId: r.assignment_id,
    from: r.from_status,
    to: r.to_status,
    actor: r.actor,
    actorLabel: r.actor_label,
    note: r.note,
    at: r.at,
  }));
}

export interface MoveOptions {
  readonly assignmentId: number;
  readonly to: AssignmentStatus;
  readonly by: AssignmentParty;
  /** For a vendor's move: the vendor acting, who must be the one on the row (or, to claim, in the pool). */
  readonly vendorId?: number;
  readonly actor: AuditActor;
  readonly note?: string | null;
  /**
   * Why the vendor declines (issue #423): only on a move to `declined`, and optional
   * there. Stored in `assignment_decline` in the move's own transaction. Refused
   * (`VendorError`) on any other move, or when it is not one of `DECLINE_REASONS`.
   */
  readonly declineReason?: DeclineReason | null;
  readonly now?: Date;
  /**
   * Runs inside the move's own transaction, after the status is changed and the
   * event written, so what it writes commits with the move or not at all
   * (backlog #120: the payable locked at delivery). Not a second way to move.
   */
  readonly afterMove?: (db: Database.Database, moved: Assignment, at: string) => void;
}

/**
 * The one place an assignment moves. Throws `InvalidAssignmentTransitionError`
 * or `AssignmentPartyError` (from `vendor-core`) for an edge that does not
 * exist or is the other party's, `AssignmentAccessError` when the vendor is
 * not the assignment's (or not in its pool), and `AssignmentConflictError`
 * when another move changed the status after it was read. A vendor's
 * decline of a claimed pool job reposts the job to the rest of the pool,
 * in the same transaction.
 */
export function moveAssignment(db: Database.Database, options: MoveOptions): Assignment {
  const at = (options.now ?? new Date()).toISOString();
  return db
    .transaction((): Assignment => {
      const before = getAssignment(db, options.assignmentId);
      if (!before)
        throw new AssignmentAccessError(`no assignment #${options.assignmentId}`);

      if (options.by === 'vendor') {
        if (options.vendorId === undefined) {
          throw new VendorError('a vendor’s move names the vendor making it');
        }
        // A claim is the pool's: any member may try it, whatever the status
        // now is (the loser of a race is told it was taken, not that it
        // does not exist). Every other move is the assignment's own vendor's,
        // so a member who lost cannot accept what someone else claimed.
        // On a cascade, a member whose group has not opened is not in the pool yet.
        const allowed =
          options.to === 'claimed'
            ? isPoolMemberOpen(db, before.id, options.vendorId, new Date(at))
            : before.vendorId === options.vendorId;
        if (!allowed)
          throw new AssignmentAccessError(`no assignment #${options.assignmentId}`);
        // A cascade checks the deadline at the claim (issue #429): a job widened to
        // later groups can still be open when nobody can do it in time.
        if (
          options.to === 'claimed' &&
          before.deadline !== null &&
          Date.parse(before.deadline) <= Date.parse(at) &&
          getCascade(db, before.id) !== null
        ) {
          throw new AssignmentConflictError(
            `assignment #${before.id}'s deadline has passed: it can no longer be claimed`,
          );
        }
      }

      transitionAssignment(before.status, options.to, options.by);
      const reason = options.declineReason ?? null;
      if (reason !== null) {
        if (options.to !== 'declined') {
          throw new VendorError('a reason is given only when declining');
        }
        if (!isDeclineReason(reason)) throw new VendorError(`unknown reason "${reason}"`);
      }

      // The conditional write is the second wall: the transaction took the
      // write lock first (`.immediate()`), so the read above is not stale, and
      // this still changes a row only if the status is the one read.
      const claiming = options.to === 'claimed';
      const changed = db
        .prepare(
          `UPDATE assignment SET status = ?, vendor_id = ${claiming ? '?' : 'vendor_id'}, updated_at = ?
         WHERE id = ? AND status = ?`,
        )
        .run(
          ...(claiming
            ? [options.to, options.vendorId, at, before.id, before.status]
            : [options.to, at, before.id, before.status]),
        ).changes;
      if (changed !== 1) {
        throw new AssignmentConflictError(
          `assignment #${before.id} is no longer ${before.status}: another move came first`,
        );
      }
      appendEvent(db, {
        assignmentId: before.id,
        from: before.status,
        to: options.to,
        actor: options.actor,
        note: cleanText(options.note, 'a note'),
        at,
      });
      if (reason !== null) {
        db.prepare(
          'INSERT INTO assignment_decline (assignment_id, reason, at) VALUES (?, ?, ?)',
        ).run(before.id, reason, at);
      }

      if (
        options.to === 'declined' &&
        before.status === 'claimed' &&
        before.channel === 'pool'
      ) {
        repostToRest(db, before, options.vendorId!, options.actor, at);
      }
      const moved = getAssignment(db, before.id)!;
      options.afterMove?.(db, moved, at);
      return moved;
    })
    .immediate();
}

/** A decline of a claimed pool job: the same job, posted to the pool minus the decliner. */
function repostToRest(
  db: Database.Database,
  declined: Assignment,
  decliner: number,
  actor: AuditActor,
  at: string,
): void {
  // The rows as they are, opening times included: a cascade carries on where it was.
  const rest = (
    db
      .prepare(
        'SELECT vendor_id, cascade_group, opens_at FROM assignment_pool_member WHERE assignment_id = ?',
      )
      .all(declined.id) as Array<{
      vendor_id: number;
      cascade_group: number | null;
      opens_at: string | null;
    }>
  ).filter((m) => m.vendor_id !== decliner);
  if (rest.length === 0) return;
  const status = initialStatus('pool');
  const id = db
    .prepare(
      `INSERT INTO assignment
         (project_name, channel, status, vendor_id, deadline, instructions, reopened_from,
          src_lang, tgt_lang, specialty, created_at, updated_at)
       VALUES (?, 'pool', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      declined.projectName,
      status,
      declined.deadline,
      declined.instructions,
      declined.id,
      declined.pair?.src ?? null,
      declined.pair?.tgt ?? null,
      declined.specialty,
      at,
      at,
    ).lastInsertRowid as number;
  const member = db.prepare(INSERT_MEMBER);
  for (const m of rest) member.run(id, m.vendor_id, m.cascade_group, m.opens_at);
  copyAnalysis(db, declined.id, id);
  appendEvent(db, {
    assignmentId: id,
    from: null,
    to: status,
    actor,
    note: `reposted after #${declined.id} was declined`,
    at,
  });
}

type VendorMove = Omit<MoveOptions, 'to' | 'by'>;

/** A vendor claims a pool job. */
export const claimAssignment = (db: Database.Database, o: VendorMove) =>
  moveAssignment(db, { ...o, to: 'claimed', by: 'vendor' });

/** A vendor accepts an offer, or the job they claimed. */
export const acceptAssignment = (db: Database.Database, o: VendorMove) =>
  moveAssignment(db, { ...o, to: 'accepted', by: 'vendor' });

/** A vendor declines an offer, or the job they claimed. */
export const declineAssignment = (db: Database.Database, o: VendorMove) =>
  moveAssignment(db, { ...o, to: 'declined', by: 'vendor' });

/**
 * Whether any assignment on the roster names the project `name`, in any status (issue #436). A
 * job names its project by slug and outlives the project's deletion, so a slug the roster names
 * is not free: a new project under it would take the old jobs' pay, review and grants. Reads the
 * `assignment_project` index.
 *
 * @param db The tenant's roster.
 * @param name The project's slug.
 * @returns True when at least one assignment, past or open, is on that slug.
 */
export function rosterNamesProject(db: Database.Database, name: string): boolean {
  return (
    db.prepare('SELECT 1 FROM assignment WHERE project_name = ? LIMIT 1').get(name) !==
    undefined
  );
}

/** Every assignment on the roster, newest first: the owner's list (backlog #51). */
export function listAssignments(db: Database.Database): Assignment[] {
  return (db.prepare(`${SELECT_ASSIGNMENT} ORDER BY a.id DESC`).all() as Row[]).map(
    fromRow,
  );
}

/** Every assignment of a vendor's own, newest first: what their job feed (#50) reads. */
export function listAssignmentsFor(
  db: Database.Database,
  vendorId: number,
): Assignment[] {
  return (
    db
      .prepare(`${SELECT_ASSIGNMENT} WHERE a.vendor_id = ? ORDER BY a.id DESC`)
      .all(vendorId) as Row[]
  ).map(fromRow);
}

/**
 * The pool jobs a vendor could claim at `now`, newest first: on a cascade, only once
 * the vendor's group has opened (issue #429). ISO instants compare as text.
 */
export function listClaimable(
  db: Database.Database,
  vendorId: number,
  now: Date = new Date(),
): Assignment[] {
  return (
    db
      .prepare(
        `${SELECT_ASSIGNMENT}
         JOIN assignment_pool_member m ON m.assignment_id = a.id
         WHERE a.status = 'pool_open' AND m.vendor_id = ?
           AND (m.opens_at IS NULL OR m.opens_at <= ?)
         ORDER BY a.id DESC`,
      )
      .all(vendorId, now.toISOString()) as Row[]
  ).map(fromRow);
}
