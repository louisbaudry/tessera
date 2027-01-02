/**
 * The server's JSON surface (v1-spec.md §2.5), typed from `core`'s
 * models. The SPA never sees anything but `/api/`.
 */
import type {
  AccountRole,
  AiUsageUnit,
  ConcordanceSide,
  ErrorCategory,
  ErrorCounts,
  ErrorSeverity,
  ErrorWeights,
  FileKind,
  Project,
  QaIssue,
  QaRule,
  Segment,
  SsoProvider,
  TenantRole,
  Token,
} from '@cat-tool/core';
import type {
  AssignmentChannel,
  AssignmentStatus,
  DeadlineState,
  CapacityStatus,
  CurrencyTotal,
  DateWindow,
  InvitationStatus,
  PaymentStatus,
  RateTier,
  StatementStatus,
  DeclineReason,
  CompetenceRole,
  RecordByPair,
  ScoredRecord,
  RecordBySpecialty,
  WebhookEventType,
  WebhookFilterableEvent,
} from '@cat-tool/vendor-core';

import type { CallPage, SpendLimits, SpendView } from './ai-spend-view.js';
import type { MarginsView } from './margins-view.js';
import type { EligibilityView, EstimatesView } from './offer-view.js';
import { eligibilityPath } from './offer-view.js';
import type { AuditEventView } from './audit-view.js';
import type {
  ExceptionProposalView,
  MismatchList,
  SessionView,
} from './glossary-panel.js';
import type { ConnectClient, ConnectRequest } from './connect.js';
import type { ConcordanceView } from './concordance.js';
import type {
  ReplaceApplyResult,
  ReplaceForm,
  ReplaceJob,
  ReplaceScanResult,
} from './find-replace.js';
import type { FuzzyThresholdView } from './fuzzy-threshold.js';
import type { ImportJob } from './import-job.js';
import type { QaModeView, QaSweepJob } from './qa-mode.js';
import type { ScanJob } from './stale-scan.js';
import type { RateEntry } from './jobs.js';
import { parseProjectKey } from './project-key.js';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The error's JSON body, for a refusal that says more than a message (issue #434). */
    readonly body: unknown = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface Account {
  readonly id: number;
  readonly email: string;
  /** What the account is: an owner has projects, a vendor has jobs (backlog #52a). */
  readonly role: AccountRole;
  readonly createdAt: string;
}

/** `/api/me`: the account and, for staff, the role held now. Only used to hide what would be refused. */
export interface Me extends Account {
  readonly staffRole: TenantRole | null;
}

/** A page of the tenant's own audit log, newest first; `next` is the cursor to the page after it (backlog #211). */
export interface AuditPage {
  readonly events: AuditEventView[];
  readonly next: number | null;
}

/** One of the tenant's staff (backlog #206): `you` marks the caller's own row. */
export interface StaffMember {
  readonly accountId: number;
  readonly email: string;
  readonly role: TenantRole;
  readonly addedAt: string;
  readonly you: boolean;
}

/** A staff invitation as an admin sees it: never the token, which only its creation returns. */
export interface StaffInvitationView {
  readonly id: number;
  readonly email: string;
  readonly role: TenantRole;
  readonly status: InvitationStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
}

/** A job as the vendor sees it: no address, no history, no other vendor (`server/src/assignments.ts`). */
export interface VendorJob {
  readonly id: number;
  readonly project: string;
  readonly channel: AssignmentChannel;
  readonly status: AssignmentStatus;
  readonly deadline: string | null;
  readonly instructions: string | null;
  /** The specialty the owner named for the job, if any (issue #423). */
  readonly specialty: string | null;
  readonly reopenedFrom: number | null;
  readonly offeredAt: string;
  /** Overdue, due soon or neither, read at the server's clock (issue #209). */
  readonly deadlineState: DeadlineState | null;
  /** How many times the PM sent the job back for rework, and the latest round's note (issue #427). */
  readonly reworkRounds: number;
  readonly reworkNote: string | null;
}

/** Who did something in a job's process record, as the log kept them (issue #335). */
export interface ProcessActor {
  /** The `kind:id` actor. */
  readonly actor: string;
  readonly label: string | null;
}

/**
 * The process one job went through (`GET /api/assignments/:id/process-record`, issue #335):
 * read from the roster and the project's log when asked, never stored. Staff only.
 */
/** What a person types for a competence record (issue #334). */
export interface CompetenceDraft {
  readonly role: CompetenceRole;
  readonly src: string;
  readonly tgt: string;
  readonly specialty: string | null;
  readonly qualification: string;
  readonly evidenceRef: string;
  readonly validUntil: string | null;
}

/** A competence record as the server sends it. */
export interface CompetenceView extends CompetenceDraft {
  readonly id: number;
  readonly recordedBy: string;
  readonly recordedAt: string;
  readonly withdrawn: { readonly by: string; readonly at: string } | null;
}

export interface ProcessRecord {
  readonly assignmentId: number;
  readonly projectName: string;
  readonly pair: { readonly src: string; readonly tgt: string } | null;
  readonly specialty: string | null;
  readonly channel: AssignmentChannel;
  readonly status: AssignmentStatus;
  readonly offeredAt: string;
  readonly deadline: string | null;
  readonly steps: ReadonlyArray<
    ProcessActor & {
      readonly from: AssignmentStatus | null;
      readonly to: AssignmentStatus;
      readonly at: string;
    }
  >;
  readonly translator: ProcessActor | null;
  readonly window: { readonly from: string; readonly until: string | null };
  readonly work: ReadonlyArray<
    ProcessActor & { readonly edited: number; readonly confirmed: number }
  >;
  readonly revision: {
    readonly revisers: ReadonlyArray<ProcessActor & { readonly marked: number }>;
    readonly revisedNow: number;
    readonly confirmedNow: number;
    readonly errorsAtSignOff: ErrorCounts | null;
  };
  readonly qa: {
    readonly blockingAtDelivery: number | null;
    readonly dismissed: ReadonlyArray<{ readonly rule: string; readonly count: number }>;
  };
  readonly machineDrafts: {
    readonly acceptedSegments: number;
    readonly engines: ReadonlyArray<{ readonly engine: string; readonly model: string }>;
  };
  readonly release: (ProcessActor & { readonly at: string }) | null;
}

/** A job of the tenant's own, as staff list them (`GET /api/assignments`). */
export interface OwnJob extends VendorJob {
  readonly vendorAccountId: number | null;
}

/** One entry of the cross-tenant feed: the job and whose it is (a tenant id). */
export interface FeedJob extends VendorJob {
  readonly tenantId: number;
}

export interface VendorFeed {
  readonly needsResponse: readonly FeedJob[];
  readonly claimable: readonly FeedJob[];
  readonly active: readonly FeedJob[];
  readonly delivered: readonly FeedJob[];
  /** The projects a reviser grant opens to this vendor (issue #447); no job stands for them. */
  readonly revising?: readonly { readonly tenantId: number; readonly project: string }[];
}

/** What locked at delivery (vendor-spec decision 10): the amount, and the lines it is made of. */
export interface LockedPayable {
  readonly lockedAt: string;
  readonly currency: string | null;
  readonly words: number;
  readonly totalMicros: number;
  /** False when a tier had words and no rate: the total leaves them out. */
  readonly complete: boolean;
  readonly lines: ReadonlyArray<{
    readonly tier: RateTier;
    readonly words: number;
    readonly rateMicros: number | null;
    readonly amountMicros: number;
  }>;
}

/** A vendor's capacity on one tenant's roster (decision 8): null until they set one. */
export interface RosterCapacity {
  readonly tenantId: number;
  readonly status: CapacityStatus | null;
  readonly note: string | null;
  readonly setAt: string | null;
  /** Periods off still to come, both days included (issue #156); not in a status write's answer. */
  readonly timeOff?: readonly DateWindow[];
}

/** Opening an offer (vendor-spec §7): everything needed before answering, and no total. */
export interface OfferDetail {
  readonly assignment: VendorJob;
  readonly offer: {
    readonly analysis: {
      readonly at: string;
      readonly words: Readonly<Partial<Record<RateTier, number>>>;
      readonly totalWords: number;
    } | null;
    readonly source: {
      readonly segments: number;
      readonly preview: readonly string[];
    } | null;
    readonly payable: LockedPayable | null;
    readonly rateCard: readonly RateEntry[];
  };
}

/** One locked payable in the owner's pay run (`GET /api/payables`; backlog #112). */
export interface PayableRow {
  readonly assignment: number;
  readonly project: string;
  readonly vendorAccountId: number;
  /** What the owner calls the vendor; never an email address. */
  readonly vendor: string;
  /** Null when no tier had a rate. */
  readonly currency: string | null;
  readonly words: number;
  readonly totalMicros: number;
  /** False when a tier had words and no rate: the total leaves them out. */
  readonly complete: boolean;
  readonly lockedAt: string;
  readonly status: PaymentStatus;
  readonly paidOn: string | null;
  readonly daysToPay: number | null;
}

export interface PayablesList {
  readonly payables: readonly PayableRow[];
  /** One per currency, never converted. */
  readonly totals: readonly CurrencyTotal[];
}

/** A vendor's own row in their payment record (`GET /api/vendor/payments`). */
export interface VendorPaymentRow {
  readonly tenantId: number;
  readonly assignment: number;
  readonly project: string;
  readonly currency: string | null;
  readonly words: number;
  readonly totalMicros: number;
  readonly complete: boolean;
  readonly lockedAt: string;
  readonly status: PaymentStatus;
  readonly paidOn: string | null;
  readonly daysToPay: number | null;
}

/** A statement of locked payables as the owner lists it (`GET /api/statements`; issue #158). */
export interface StatementSummary {
  readonly id: number;
  readonly vendorAccountId: number | null;
  /** What the owner calls the vendor; never an email address. */
  readonly vendor: string | null;
  readonly periodFrom: string;
  readonly periodTo: string;
  /** The staff member who issued it, by label, or null once erased. */
  readonly issuedBy: string | null;
  readonly issuedAt: string;
  readonly status: StatementStatus;
  readonly lines: number;
}

/** What was said about a statement, oldest first. */
export interface StatementEvent {
  readonly kind: 'confirmed' | 'disputed' | 'withdrawn';
  readonly note: string | null;
  readonly at: string;
}

/** One statement with its payables and totals, as the owner reads it. */
export interface StatementDetail extends StatementSummary {
  readonly payables: readonly PayableRow[];
  readonly totals: readonly CurrencyTotal[];
  readonly events: readonly StatementEvent[];
}

/** A vendor's own statement (`GET /api/vendor/statements`): nothing of the owner's staff. */
export interface VendorStatement {
  readonly tenantId: number;
  readonly id: number;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly issuedAt: string;
  readonly status: StatementStatus;
  readonly lines: number;
  readonly payables: readonly VendorPaymentRow[];
  readonly totals: readonly CurrencyTotal[];
  readonly events: readonly StatementEvent[];
}

/** An owner's invitation as they see it: never the token, which only its creation returns. */
export interface InvitationView {
  readonly id: number;
  readonly email: string;
  readonly displayName: string | null;
  readonly status: InvitationStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
}

/** The roster entry a pay-run filter picks from: an account id and a name, never an email. */
export interface RosterVendor {
  readonly accountId: number;
  readonly displayName: string;
}

/**
 * A roster entry with the vendor's record: counts with their sample sizes (#123), and the
 * revision error score beside its counts (#449), computed by the server.
 */
export interface RosterEntry extends RosterVendor {
  readonly record: ScoredRecord;
  /** The same record per language pair frozen at offer, and what no pair covers (issue #197). */
  readonly recordByPair: RecordByPair;
  /** The same record per specialty named at offer, and what named none (issue #423). */
  readonly recordBySpecialty: RecordBySpecialty;
}

/** A registered webhook endpoint: its host and what has become of what was sent to it. */
export interface WebhookView {
  readonly id: number;
  readonly host: string;
  readonly createdAt: string;
  readonly pending: number;
  readonly delivered: number;
  readonly failed: number;
  readonly lastStatus: number | null;
  readonly lastAttemptAt: string | null;
  /** The events this endpoint is sent, or null for every one (issue #206). */
  readonly events: readonly WebhookFilterableEvent[] | null;
}

/** A delivery that failed for good (issue #206): never its body or the URL. */
export interface FailedWebhookView {
  readonly id: string;
  readonly eventType: WebhookEventType;
  readonly assignmentId: number | null;
  readonly queuedAt: string;
  readonly failedAt: string | null;
  readonly attempts: number;
  readonly lastStatus: number | null;
  readonly lastError: string | null;
}

export interface ProjectSummary {
  readonly name: string;
  readonly project: Project | null;
  readonly fileCount: number;
}

export interface FileSummary {
  readonly id: number;
  readonly kind: FileKind;
  readonly relPath: string;
  readonly importedAt: string;
  readonly segmentCount: number;
}

export interface ProjectDetail {
  readonly name: string;
  readonly project: Project;
  readonly files: readonly FileSummary[];
  /** Whether this session may mark segments revised: staff, or a reviser on a grant (#447). */
  readonly canRevise?: boolean;
}

/** A reviser of a project (issue #447): a roster vendor given the `reviser` scope on it. */
export interface ProjectReviser {
  readonly accountId: number;
  /** The roster's name for them, if it has one. */
  readonly displayName: string | null;
  readonly grantedAt: string;
}

/** A revision mark as stored: the segment and the version it was given at (§7.12). */
export interface RevisionMark {
  readonly segmentId: number;
  readonly version: string;
}

/** An error a reviser recorded in a segment (issue #449, §7.14). */
export interface RevisionErrorView {
  readonly id: number;
  readonly segmentId: number;
  readonly category: ErrorCategory;
  readonly severity: ErrorSeverity;
  readonly note: string | null;
  /** The segment's version the reviser read. */
  readonly version: string;
  readonly recordedAt: string;
}

/** A tenant's error scoring: the weights by severity and a pass mark, or none (issue #449). */
export interface ErrorScoring {
  readonly weights: ErrorWeights;
  readonly passMark: number | null;
}

export interface FileSegments {
  readonly file: FileSummary;
  readonly segments: readonly Segment[];
  /** Every stored mark, lapsed ones too: the page asks `isRevised` of each (issue #171). */
  readonly revisions: readonly RevisionMark[];
  /** The errors revisers recorded on the file's segments (issue #449); an older server sends none. */
  readonly revisionErrors?: readonly RevisionErrorView[];
}

/** Writes still on their way, which signing out waits for (`settled`). */
const writes = new Set<Promise<unknown>>();

async function call<T>(
  path: string,
  token: string | null,
  init: {
    method?: string;
    /** JSON, or a `FormData` sent as multipart (an upload). */
    body?: unknown;
    signal?: AbortSignal;
    keepalive?: boolean;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const form = init.body instanceof FormData ? init.body : null;
  // The browser sets a multipart body's content type, boundary included.
  if (init.body !== undefined && !form) headers['content-type'] = 'application/json';
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers,
    body: form ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
    signal: init.signal,
    // Outlives the page, for a save sent as it goes away; unlike a
    // beacon it can carry the Authorization header.
    keepalive: init.keepalive,
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    let body: unknown = null;
    try {
      body = await res.json();
      const error = (body as { error?: unknown } | null)?.error;
      if (typeof error === 'string' && error) message = error;
    } catch {
      // Not JSON; the status line will do.
    }
    throw new ApiError(res.status, message, body);
  }
  return (await res.json()) as T;
}

/**
 * A file the server answers with as text, saved by the browser under the name
 * the server gave it: the CSV link needs the session's token, which a plain
 * `<a href>` cannot carry.
 */
async function callText(
  path: string,
  token: string,
  signal?: AbortSignal,
): Promise<string> {
  const res = await fetch(path, {
    headers: { authorization: `Bearer ${token}` },
    signal,
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Not JSON; the status line will do.
    }
    throw new ApiError(res.status, message);
  }
  return res.text();
}

/** One of the account's memories (`v1-spec.md` §7.5): its slug, never its path. */
export interface MemorySummary {
  readonly slug: string;
  readonly uuid: string;
  readonly name: string;
  readonly langs: readonly string[];
  readonly units: number;
  readonly createdAt: string;
}

/**
 * A memory attached to a project. `tm` is null for one attached from
 * outside the account's memories (by the CLI), which the API never
 * shows by path.
 */
export interface TmRefView {
  readonly id: number;
  readonly tm: string | null;
  readonly priority: number;
  readonly writeTarget: boolean;
  readonly enabled: boolean;
}

/** What a pre-translate run did (`v1-spec.md` §6.1). */
export interface PretranslateSummary {
  readonly exact: number;
  readonly tagdiff: number;
  readonly fuzzy: number;
  readonly propagated: number;
  readonly unmatched: number;
  readonly skipped: number;
}

/** A held segment as the editor is told of it (issue #173): the holder's address for staff, else null. */
/** A project's style guide as the routes send it; `version` null when none was saved. */
export interface StyleGuideView {
  readonly version: number | null;
  readonly text: string;
  readonly updatedAt: string | null;
}

export interface SegmentHoldView {
  readonly segmentId: number;
  readonly mine: boolean;
  readonly by: string | null;
}

/** What a merge or split changed (`v1-spec.md` §7.4). */
export interface Restructured {
  /** The segments now standing in place of the ones asked about, in order. */
  segments: Segment[];
  /** Segment ids that no longer exist. */
  removed: number[];
  rerun: number[];
  issues: QaIssue[];
}

/** A glossary attached to a project: its slug, never its path. */
/** A project's attached memories and glossaries without names, for a grantee (backlog #124). */
/** A reference file as its owner sees it (`v1-spec.md` §7.9). */
export interface OwnerReferenceFile {
  readonly id: number;
  readonly name: string;
  readonly label: string | null;
  readonly mediaType: string;
  readonly size: number;
  readonly addedAt: string;
}

/** A reference file as someone working on the project sees it: no name, no date. */
export interface WorkerReferenceFile {
  readonly id: number;
  readonly label: string | null;
  readonly mediaType: string;
  readonly size: number;
}

export interface ProjectResourcesView {
  readonly memories: ReadonlyArray<{ writeTarget: boolean; enabled: boolean }>;
  readonly glossaries: ReadonlyArray<{ writeTarget: boolean; enabled: boolean }>;
}

export interface GlossaryRefView {
  readonly id: number;
  readonly glossary: string | null;
  readonly priority: number;
  readonly writeTarget: boolean;
  readonly enabled: boolean;
}

/**
 * `/api/projects/<name><suffix>`, with `?tenant=` when the key names another
 * tenant's project (`project-key.ts`; backlog #45, #52). The query goes last,
 * after the suffix, which is why a path is built here and never by the caller.
 */
function projectUrl(key: string, suffix = ''): string {
  const { name, tenantId } = parseProjectKey(key);
  return `/api/projects/${encodeURIComponent(name)}${suffix}${tenantId === null ? '' : `?tenant=${tenantId}`}`;
}

const glossaryUrl = (name: string, fileId: number) =>
  projectUrl(name, `/files/${fileId}/glossary/session`);

/** A chat assistant connected by signing in (backlog #381): the client's own name and dates. */
export interface ConnectionView {
  readonly id: number;
  readonly name: string;
  readonly createdAt: string;
  readonly lastUsedAt: string;
}

/** A sign-in linked to the account: the provider and dates, never the subject. */
export interface LinkedIdentity {
  readonly id: number;
  readonly provider: SsoProvider;
  readonly linkedAt: string;
  readonly lastLoginAt: string | null;
}

/** A tenant's single sign-on policy as the screen shows and sets it (`sso-spec.md` D7). */
export interface SsoPolicyView {
  readonly requireSso: boolean;
  readonly microsoftTid: string | null;
  readonly googleHd: string | null;
}

/** Where each invitation purpose starts and finishes a provider sign-in (issue #317). */
const INVITE_SSO_PATHS = {
  staff_invite: {
    start: '/api/staff-invitations/sso/start',
    finish: '/api/staff-invitations/sso/accept',
  },
  vendor_invite: {
    start: '/api/invitations/sso/start',
    finish: '/api/invitations/sso/accept',
  },
  join: { start: '/api/invitations/sso/join-start', finish: '/api/invitations/sso/join' },
} as const;

export const api = {
  login: (email: string, password: string) =>
    call<{ token: string; expiresAt: string; account: Account }>('/api/login', null, {
      method: 'POST',
      body: { email, password },
    }),
  /** The providers the operator has set up, for the login screen's buttons (backlog #214). */
  ssoProviders: () =>
    call<{ providers: SsoProvider[] }>('/api/login/sso/providers', null),
  /** Where to send the browser to sign in at a provider; `binding` is this browser's secret (`sso.ts`). */
  ssoStart: (provider: SsoProvider, binding: string) =>
    call<{ url: string }>('/api/login/sso/start', null, {
      method: 'POST',
      body: { provider, binding },
    }),
  /** Turns the code a returning sign-in left in the address into a session. */
  ssoRedeem: (code: string, binding: string) =>
    call<{ token: string; expiresAt: string; account: Account }>(
      '/api/login/sso/redeem',
      null,
      {
        method: 'POST',
        body: { code, binding },
      },
    ),
  logout: (token: string) => call<{ ok: true }>('/api/logout', token, { method: 'POST' }),
  /**
   * An invitation page leaves for a provider (issue #317): where to send the browser, for a staff
   * link, a vendor link, or a vendor with an account joining. The link's token goes with it.
   */
  inviteSsoStart: (
    purpose: 'staff_invite' | 'vendor_invite' | 'join',
    inviteToken: string,
    provider: SsoProvider,
    binding: string,
  ) =>
    call<{ url: string }>(INVITE_SSO_PATHS[purpose].start, null, {
      method: 'POST',
      body: { token: inviteToken, provider, binding },
    }),
  /** Accepts (or joins with) the link by the code a returning sign-in brought back: a session. */
  inviteSsoFinish: (
    purpose: 'staff_invite' | 'vendor_invite' | 'join',
    inviteToken: string,
    code: string,
    binding: string,
  ) =>
    call<{ token: string; expiresAt: string; account: Account }>(
      INVITE_SSO_PATHS[purpose].finish,
      null,
      { method: 'POST', body: { token: inviteToken, code, binding } },
    ),
  /** The signed-in account's linked sign-ins, and the providers that can be linked. */
  identities: (token: string, signal?: AbortSignal) =>
    call<{
      identities: LinkedIdentity[];
      providers: SsoProvider[];
      hasPassword: boolean;
    }>('/api/me/identities', token, { signal }),
  identityStart: (token: string, provider: SsoProvider, binding: string) =>
    call<{ url: string }>('/api/me/identities/start', token, {
      method: 'POST',
      body: { provider, binding },
    }),
  identityRedeem: (token: string, code: string, binding: string) =>
    call<{ identities: LinkedIdentity[] }>('/api/me/identities/redeem', token, {
      method: 'POST',
      body: { code, binding },
    }),
  unlinkIdentity: (token: string, id: number) =>
    call<{ identities: LinkedIdentity[] }>(`/api/me/identities/${id}`, token, {
      method: 'DELETE',
    }),
  /** What the consent page shows of the chat host asking to connect (backlog #381). */
  connectRequest: (token: string, request: ConnectRequest, signal?: AbortSignal) =>
    call<ConnectClient>(
      `/api/oauth/request?${new URLSearchParams({
        client_id: request.clientId,
        redirect_uri: request.redirectUri,
      }).toString()}`,
      token,
      { signal },
    ),
  /** The person's answer; the server returns where the browser goes next. */
  connectAnswer: (token: string, body: Record<string, unknown>) =>
    call<{ redirect: string }>('/api/oauth/consent', token, { method: 'POST', body }),
  /** The account's own connections to chat assistants. */
  connections: (token: string, signal?: AbortSignal) =>
    call<{ connections: ConnectionView[] }>('/api/connections', token, { signal }),
  endConnection: (token: string, id: number) =>
    call<{ ended: true }>(`/api/connections/${id}`, token, { method: 'DELETE' }),
  /** The tenant's single sign-on policy (an admin's; issue #317). */
  ssoPolicy: (token: string, signal?: AbortSignal) =>
    call<SsoPolicyView>('/api/tenant/sso-policy', token, { signal }),
  setSsoPolicy: (token: string, policy: SsoPolicyView) =>
    call<SsoPolicyView>('/api/tenant/sso-policy', token, { method: 'PUT', body: policy }),
  /** The signed-in vendor's feed across every tenant that engages them (backlog #52a). */
  vendorFeed: (token: string, signal?: AbortSignal) =>
    call<VendorFeed>('/api/vendor/feed', token, { signal }),
  offer: (token: string, tenantId: number, id: number, signal?: AbortSignal) =>
    call<OfferDetail>(`/api/assignments/${id}/offer?tenant=${tenantId}`, token, {
      signal,
    }),
  /** The vendor's capacity on every roster that lists them (backlog #54). */
  vendorCapacity: (token: string, signal?: AbortSignal) =>
    call<{ rosters: RosterCapacity[] }>('/api/vendor/capacity', token, { signal }),
  setCapacity: (
    token: string,
    tenantId: number,
    body: { status: CapacityStatus; note: string | null },
  ) =>
    call<RosterCapacity>(`/api/vendor/capacity?tenant=${tenantId}`, token, {
      method: 'PUT',
      body,
    }),
  /** Replaces the vendor's time off on one roster (issue #156): the whole list. */
  setTimeOff: (token: string, tenantId: number, timeOff: readonly DateWindow[]) =>
    call<{ tenantId: number; timeOff: DateWindow[] }>(
      `/api/vendor/time-off?tenant=${tenantId}`,
      token,
      { method: 'PUT', body: { timeOff } },
    ),
  /** The vendor's job on a project they were granted, if any (backlog #53). */
  vendorJob: (token: string, tenantId: number, project: string, signal?: AbortSignal) =>
    call<{ id: number; status: string }>(
      `/api/vendor/job?tenant=${tenantId}&project=${encodeURIComponent(project)}`,
      token,
      { signal },
    ),
  /** A vendor's answer to a job: claim, accept, decline, start or deliver (vendor-spec §4). */
  answerJob: (
    token: string,
    tenantId: number,
    id: number,
    verb: 'claim' | 'accept' | 'decline' | 'start' | 'deliver',
    /** A decline's optional reason and note (issue #423); nothing for another answer. */
    why: { reason?: DeclineReason | null; note?: string | null } = {},
  ) =>
    call<{ assignment: VendorJob }>(
      `/api/assignments/${id}/${verb}?tenant=${tenantId}`,
      token,
      {
        method: 'POST',
        body: why,
      },
    ),
  /** The owner's roster, for the pay run's vendor filter (backlog #113). */
  rosterVendors: (token: string, signal?: AbortSignal) =>
    call<{ vendors: RosterEntry[]; scoring?: ErrorScoring }>('/api/vendors', token, {
      signal,
    }),
  /** The tenant's error scoring (issue #449): any staff member reads it. */
  errorScoring: (token: string, signal?: AbortSignal) =>
    call<{ scoring: ErrorScoring }>('/api/error-scoring', token, { signal }),
  /** Sets the tenant's error scoring: an admin's alone. */
  setErrorScoring: (token: string, scoring: ErrorScoring) =>
    call<{ scoring: ErrorScoring }>('/api/error-scoring', token, {
      method: 'PUT',
      body: scoring,
    }),
  /** The owner's webhook endpoints with their delivery counts; never the secret (backlog #125). */
  webhooks: (token: string, signal?: AbortSignal) =>
    call<{ webhooks: WebhookView[] }>('/api/webhooks', token, { signal }),
  /** Registers an endpoint; the signing secret is in this response and no other. */
  addWebhook: (token: string, url: string) =>
    call<{ webhook: { id: number; host: string }; secret: string }>(
      '/api/webhooks',
      token,
      {
        method: 'POST',
        body: { url },
      },
    ),
  removeWebhook: (token: string, id: number) =>
    call<{ removed: true }>(`/api/webhooks/${id}`, token, { method: 'DELETE' }),
  /** Hours before a deadline that the reminder goes; 0 is off (issue #155). */
  reminderLead: (token: string, signal?: AbortSignal) =>
    call<{ leadHours: number }>('/api/webhooks/reminders', token, { signal }),
  setReminderLead: (token: string, leadHours: number) =>
    call<{ leadHours: number }>('/api/webhooks/reminders', token, {
      method: 'PUT',
      body: { leadHours },
    }),
  /** Queues a `ping` to the endpoint. */
  testWebhook: (token: string, id: number) =>
    call<{ queued: true }>(`/api/webhooks/${id}/test`, token, {
      method: 'POST',
      body: {},
    }),
  /** Replaces the endpoint's event filter; null is every event (issue #206). */
  setWebhookEvents: (
    token: string,
    id: number,
    events: readonly WebhookFilterableEvent[] | null,
  ) =>
    call<{ events: readonly WebhookFilterableEvent[] | null }>(
      `/api/webhooks/${id}/events`,
      token,
      { method: 'PUT', body: { events } },
    ),
  /** The endpoint's newest failed deliveries (issue #206). */
  failedWebhooks: (token: string, id: number, signal?: AbortSignal) =>
    call<{ failed: FailedWebhookView[] }>(`/api/webhooks/${id}/failed`, token, {
      signal,
    }),
  /** Sends one failed delivery again, or all of the endpoint's (issue #206). */
  redeliverWebhook: (token: string, id: number, delivery?: string) =>
    call<{ requeued: number; left: number }>(`/api/webhooks/${id}/redeliver`, token, {
      method: 'POST',
      body: delivery === undefined ? {} : { delivery },
    }),
  /** The tenant's own slice of the platform log (admin only, backlog #211). */
  audit: (
    token: string,
    page: { before?: number; limit?: number },
    signal?: AbortSignal,
  ) => {
    const query = new URLSearchParams();
    if (page.before !== undefined) query.set('before', String(page.before));
    if (page.limit !== undefined) query.set('limit', String(page.limit));
    const text = query.toString();
    return call<AuditPage>(`/api/audit${text === '' ? '' : `?${text}`}`, token, {
      signal,
    });
  },
  /** What the tenant's draft runs spent, per project and in total (admin only, issue #150). */
  aiSpend: (token: string, signal?: AbortSignal) =>
    call<SpendView>('/api/ai-spend', token, { signal }),
  /** One project's AI replies, newest first, a page at a time (admin only, issue #150). */
  aiCalls: (token: string, name: string, before: number | null, signal?: AbortSignal) =>
    call<CallPage>(
      `/api/projects/${encodeURIComponent(name)}/ai-calls${before === null ? '' : `?before=${before}`}`,
      token,
      { signal },
    ),
  /**
   * Sets a project's AI spend limit in one unit, or removes it with `null` (admin only,
   * spec D43). Answers the project's limits and spend in every unit.
   */
  setAiLimit: (
    token: string,
    name: string,
    body: { unit: AiUsageUnit; limit: number | null },
  ) =>
    call<SpendLimits>(`/api/projects/${encodeURIComponent(name)}/ai-limit`, token, {
      method: 'PUT',
      body,
    }),
  /**
   * Who on the roster fits a project's job, and why the others do not (backlog #128). Advice only.
   * The job's days run from today to `deadline` (a `YYYY-MM-DD` date), or are today alone without
   * one, so time off inside them is named (issue #439).
   */
  eligibility: (
    token: string,
    project: string,
    deadline: string | null,
    signal?: AbortSignal,
  ) => call<EligibilityView>(eligibilityPath(project, deadline), token, { signal }),
  /**
   * What each roster vendor's card would pay for a project now, and for an admin the margin at the
   * client's price (issue #434). Slow: the server analyses the project's memories first.
   */
  offerEstimates: (token: string, project: string, signal?: AbortSignal) =>
    call<EstimatesView>(
      `/api/vendors/estimates?project=${encodeURIComponent(project)}`,
      token,
      { signal },
    ),
  /** Offers a project to one vendor, by account (backlog #48). A 409 names who is outside the client's pool. */
  offerTo: (
    token: string,
    body: {
      project: string;
      accountId: number;
      deadline: string | null;
      instructions: string | null;
      overrideClientPool: boolean;
    },
  ) =>
    call<{ assignment: { id: number } }>('/api/assignments', token, {
      method: 'POST',
      body: {
        project: body.project,
        channel: 'direct',
        vendors: [body.accountId],
        deadline: body.deadline,
        instructions: body.instructions,
        overrideClientPool: body.overrideClientPool,
      },
    }),
  /** Every project's client price, locked pay and margin, with totals per currency (admin only, issue #154). */
  margins: (token: string, signal?: AbortSignal) =>
    call<MarginsView>('/api/margins', token, { signal }),
  /** Sets what the client pays for a project, or clears it with `null` (admin only, issue #154). */
  setClientPrice: (
    token: string,
    name: string,
    price: { amountMicros: number; currency: string } | null,
  ) =>
    call<{ price: { amountMicros: number; currency: string } | null }>(
      `/api/projects/${encodeURIComponent(name)}/client-price`,
      token,
      { method: 'PUT', body: { price } },
    ),
  /** Sets the portal client a project is work for, or clears it with `null` (backlog #130). */
  setPortalClient: (token: string, name: string, clientId: number | null) =>
    call<{ clientId: number | null }>(
      `/api/projects/${encodeURIComponent(name)}/portal-client`,
      token,
      { method: 'PUT', body: { clientId } },
    ),
  /** The tenant's staff and its staff invitations (admin only, backlog #206). */
  staff: (token: string, signal?: AbortSignal) =>
    call<{ staff: StaffMember[]; invitations: StaffInvitationView[] }>(
      '/api/staff',
      token,
      {
        signal,
      },
    ),
  /** Invites an address as staff; the one-time link token is in this response and no other. */
  inviteStaff: (token: string, body: { email: string; role: TenantRole }) =>
    call<{ invitation: StaffInvitationView; token: string }>(
      '/api/staff/invitations',
      token,
      { method: 'POST', body },
    ),
  revokeStaffInvitation: (token: string, id: number) =>
    call<{ invitation: StaffInvitationView }>(
      `/api/staff/invitations/${id}/revoke`,
      token,
      { method: 'POST', body: {} },
    ),
  changeStaffRole: (token: string, accountId: number, role: TenantRole) =>
    call<{ ok: true }>(`/api/staff/${accountId}`, token, {
      method: 'PUT',
      body: { role },
    }),
  removeStaff: (token: string, accountId: number) =>
    call<{ ok: true }>(`/api/staff/${accountId}`, token, { method: 'DELETE' }),
  /** The address a staff link was made for (no session needed); a 404 for any link that cannot be used. */
  openStaffInvitation: (inviteToken: string, signal?: AbortSignal) =>
    call<{ email: string }>('/api/staff-invitations/open', null, {
      method: 'POST',
      body: { token: inviteToken },
      signal,
    }),
  /** Uses a staff link: sets the password once and returns the new staff member's session. */
  acceptStaffInvitation: (inviteToken: string, password: string) =>
    call<{ token: string; expiresAt: string; account: Account }>(
      '/api/staff-invitations/accept',
      null,
      { method: 'POST', body: { token: inviteToken, password } },
    ),
  /** The owner's invitations, newest first (backlog #111). */
  invitations: (token: string, signal?: AbortSignal) =>
    call<{ invitations: InvitationView[] }>('/api/invitations', token, { signal }),
  /** Invites an address; the one-time link token is in this response and no other. */
  invite: (token: string, body: { email: string; displayName?: string }) =>
    call<{ invitation: InvitationView; token: string }>('/api/invitations', token, {
      method: 'POST',
      body,
    }),
  revokeInvitation: (token: string, id: number) =>
    call<{ invitation: InvitationView }>(`/api/invitations/${id}/revoke`, token, {
      method: 'POST',
      body: {},
    }),
  /** The address a link was made for (no session needed); a 404 for any link that cannot be used. */
  openInvitation: (inviteToken: string, signal?: AbortSignal) =>
    call<{ email: string }>('/api/invitations/open', null, {
      method: 'POST',
      body: { token: inviteToken },
      signal,
    }),
  /** Uses a link: sets the password once and returns the new vendor's session. */
  acceptInvitation: (inviteToken: string, password: string) =>
    call<{ token: string; expiresAt: string; account: Account }>(
      '/api/invitations/accept',
      null,
      { method: 'POST', body: { token: inviteToken, password } },
    ),
  /**
   * A vendor who already has an account joins a tenant's roster from a link with that
   * account's own password (backlog #187, `tenant-spec.md` D14): on the tenant's subdomain
   * they cannot hold a session before they are on its roster, so the password is the proof
   * of who joins and the response is their session there.
   */
  joinSignin: (inviteToken: string, email: string, password: string) =>
    call<{ token: string; expiresAt: string; account: Account }>(
      '/api/invitations/join-signin',
      null,
      { method: 'POST', body: { token: inviteToken, email, password } },
    ),
  /** The owner's pay run (backlog #112/#113); `query` is `payablesQuery` of the filters. */
  payables: (token: string, query: string, signal?: AbortSignal) =>
    call<PayablesList>(`/api/payables${query}`, token, { signal }),
  /** The same list as CSV text; the server records the export. */
  payablesCsv: (token: string, query: string, signal?: AbortSignal) =>
    callText(`/api/payables.csv${query}`, token, signal),
  /** Records that a locked payable was paid on `paidOn` (the day the money moved). */
  markPaid: (
    token: string,
    assignment: number,
    body: { paidOn: string; note?: string },
  ) =>
    call<{ payment: { status: PaymentStatus; paidOn: string | null } }>(
      `/api/assignments/${assignment}/payment`,
      token,
      { method: 'POST', body },
    ),
  /** Withdraws a payment record to correct it; the log keeps both events. */
  reopenPayment: (token: string, assignment: number) =>
    call<{ payment: { status: PaymentStatus } }>(
      `/api/assignments/${assignment}/payment/reopen`,
      token,
      { method: 'POST', body: {} },
    ),
  /** The signed-in vendor's payment record across every roster that lists them. */
  vendorPayments: (token: string, signal?: AbortSignal) =>
    call<{ payments: VendorPaymentRow[]; totals: CurrencyTotal[] }>(
      '/api/vendor/payments',
      token,
      { signal },
    ),
  /** The owner's statements of locked payables, newest first (issue #158). */
  statements: (token: string, signal?: AbortSignal) =>
    call<{ statements: StatementSummary[] }>('/api/statements', token, { signal }),
  /** Issues a statement: the vendor's payables locked in the period and on no live statement. */
  issueStatement: (token: string, body: { vendor: number; from: string; to: string }) =>
    call<{ statement: StatementDetail }>('/api/statements', token, {
      method: 'POST',
      body,
    }),
  statement: (token: string, id: number, signal?: AbortSignal) =>
    call<{ statement: StatementDetail }>(`/api/statements/${id}`, token, { signal }),
  /** Withdraws a statement as issued or disputed; its payables may be stated again. */
  withdrawStatement: (token: string, id: number, note?: string) =>
    call<{ statement: StatementDetail }>(`/api/statements/${id}/withdraw`, token, {
      method: 'POST',
      body: note === undefined ? {} : { note },
    }),
  /** The statement's lines as CSV text; the server records the export. */
  statementCsv: (token: string, id: number, signal?: AbortSignal) =>
    callText(`/api/statements/${id}/csv`, token, signal),
  /** The signed-in vendor's statements across every roster that lists them. */
  vendorStatements: (token: string, signal?: AbortSignal) =>
    call<{ statements: VendorStatement[] }>('/api/vendor/statements', token, { signal }),
  /** The vendor confirms their statement, or disputes it with a note. */
  answerStatement: (
    token: string,
    tenantId: number,
    id: number,
    verb: 'confirm' | 'dispute',
    note?: string,
  ) =>
    call<{ statement: VendorStatement }>(
      `/api/vendor/statements/${id}/${verb}?tenant=${tenantId}`,
      token,
      { method: 'POST', body: note === undefined ? {} : { note } },
    ),
  me: (token: string, signal?: AbortSignal) => call<Me>('/api/me', token, { signal }),
  projects: (token: string, signal?: AbortSignal) =>
    call<ProjectSummary[]>('/api/projects', token, { signal }),
  project: (token: string, name: string, signal?: AbortSignal) =>
    call<ProjectDetail>(projectUrl(name), token, { signal }),
  /** The tenant's own jobs, newest first (staff only; a vendor's list is empty). */
  ownJobs: (token: string, signal?: AbortSignal) =>
    call<{ assignments: OwnJob[] }>('/api/assignments', token, { signal }),
  /** One job's process record (issue #335): staff only. */
  processRecord: (token: string, id: number, signal?: AbortSignal) =>
    call<{ record: ProcessRecord; projectGone: boolean }>(
      `/api/assignments/${id}/process-record`,
      token,
      { signal },
    ),
  /** A vendor's competence records, withdrawn ones included (issue #334): staff only. */
  competences: (token: string, accountId: number, signal?: AbortSignal) =>
    call<{ competences: CompetenceView[] }>(
      `/api/vendors/${accountId}/competences`,
      token,
      {
        signal,
      },
    ),
  /** Keeps a competence record: a row, never an edit. */
  recordCompetence: (token: string, accountId: number, record: CompetenceDraft) =>
    call<{ competence: CompetenceView }>(`/api/vendors/${accountId}/competences`, token, {
      method: 'POST',
      body: record,
    }),
  /** Withdraws a record by a row beside it. */
  withdrawCompetence: (token: string, accountId: number, id: number) =>
    call<{ competence: CompetenceView }>(
      `/api/vendors/${accountId}/competences/${id}/withdraw`,
      token,
      { method: 'POST' },
    ),
  /** The project's revisers (issue #447): staff only. */
  revisers: (token: string, name: string, signal?: AbortSignal) =>
    call<{ revisers: ProjectReviser[] }>(projectUrl(name, '/revisers'), token, {
      signal,
    }),
  /** Gives (`true`) or withdraws (`false`) a roster vendor's reviser scope on the project. */
  setReviser: (token: string, name: string, accountId: number, on: boolean) =>
    call<{ revisers: ProjectReviser[] }>(
      projectUrl(name, `/revisers/${accountId}`),
      token,
      { method: on ? 'PUT' : 'DELETE' },
    ),
  /** A new project; `writeTm` is the memory it confirms into, created if new. */
  createProject: (
    token: string,
    body: {
      name: string;
      title: string;
      srcLang: string;
      tgtLang: string;
      writeTm?: string;
    },
  ) => call<ProjectSummary>('/api/projects', token, { method: 'POST', body }),
  /** One DOCX into a project, exactly the CLI's `add-file`. */
  addFile: (token: string, name: string, file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return call<{ file: FileSummary; locked: number }>(
      projectUrl(name, `/files`),
      token,
      {
        method: 'POST',
        body: form,
      },
    );
  },
  memories: (token: string, signal?: AbortSignal) =>
    call<MemorySummary[]>('/api/tms', token, { signal }),
  /** An empty memory. */
  createMemory: (token: string, name: string) =>
    call<MemorySummary & { warnings: string[] }>('/api/tms', token, {
      method: 'POST',
      body: { name },
    }),
  /**
   * A memory imported from a `.tmx` or `.sdltm`: answers at once with the
   * job doing it (backlog #16a), which `importJob` follows and `cancelImport` stops.
   */
  importMemory: (token: string, name: string, file: File) => {
    const form = new FormData();
    form.append('name', name); // before the file: the server reads it first
    form.append('file', file, file.name);
    return call<{ job: ImportJob }>('/api/tms', token, { method: 'POST', body: form });
  },
  /** The account's jobs, running first: how an import still going is found again. */
  jobs: (token: string, signal?: AbortSignal) =>
    call<{ jobs: Array<ImportJob | ScanJob> }>('/api/jobs', token, { signal }),
  /**
   * Starts the stale-work check of a memory against one of the account's glossaries
   * (backlog #122): answers at once with the job, which `scanJob` follows and
   * `cancelScan` stops.
   */
  startStaleScan: (
    token: string,
    tm: string,
    body: { glossary: string; srcLang: string; tgtLang: string },
  ) =>
    call<{ job: ScanJob }>(`/api/tms/${encodeURIComponent(tm)}/stale-scan`, token, {
      method: 'POST',
      body,
    }),
  scanJob: (token: string, id: string, signal?: AbortSignal) =>
    call<ScanJob>(`/api/jobs/${id}`, token, { signal }),
  cancelScan: (token: string, id: string) =>
    call<ScanJob>(`/api/jobs/${id}`, token, { method: 'DELETE' }),
  importJob: (token: string, id: string, signal?: AbortSignal) =>
    call<ImportJob>(`/api/jobs/${id}`, token, { signal }),
  /** Asks the server to stop it; the job is `running` until it has. */
  cancelImport: (token: string, id: string) =>
    call<ImportJob>(`/api/jobs/${id}`, token, { method: 'DELETE' }),
  projectMemories: (token: string, name: string, signal?: AbortSignal) =>
    call<{ refs: TmRefView[] }>(projectUrl(name, `/tms`), token, { signal }),
  /** What the project consults, without names: the one a grantee may read (backlog #124). */
  /** The project's style guide in force (issue #148); every reader of the project may read it. */
  styleGuide: (token: string, name: string, signal?: AbortSignal) =>
    call<StyleGuideView>(projectUrl(name, `/style-guide`), token, { signal }),
  /** Saves a new version of the guide; a 409 when `baseVersion` is no longer the newest. */
  saveStyleGuide: (
    token: string,
    name: string,
    text: string,
    baseVersion: number | null,
  ) =>
    call<StyleGuideView>(projectUrl(name, `/style-guide`), token, {
      method: 'PUT',
      body: { text, baseVersion },
    }),
  projectResources: (token: string, name: string, signal?: AbortSignal) =>
    call<ProjectResourcesView>(projectUrl(name, `/resources`), token, { signal }),
  referenceFiles: (token: string, name: string, signal?: AbortSignal) =>
    call<{ files: Array<OwnerReferenceFile | WorkerReferenceFile> }>(
      projectUrl(name, `/reference-files`),
      token,
      { signal },
    ),
  addReferenceFile: (token: string, name: string, file: File, label: string) => {
    const form = new FormData();
    // The label is a field before the file, so the server has it when the file ends.
    if (label.trim() !== '') form.append('label', label.trim());
    form.append('file', file, file.name);
    return call<{ file: OwnerReferenceFile }>(
      projectUrl(name, `/reference-files`),
      token,
      {
        method: 'POST',
        body: form,
      },
    );
  },
  removeReferenceFile: (token: string, name: string, id: number) =>
    call<{ files: OwnerReferenceFile[] }>(
      projectUrl(name, `/reference-files/${id}`),
      token,
      {
        method: 'DELETE',
      },
    ),
  /**
   * A file's bilingual revision table as a `.docx` (issue #448), fetched with the bearer
   * token a link cannot send. The server records the export and the download.
   */
  revisionTableBlob: async (
    token: string,
    name: string,
    fileId: number,
  ): Promise<Blob> => {
    const res = await fetch(projectUrl(name, `/files/${fileId}/revision-table`), {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new ApiError(res.status, `${res.status} ${res.statusText}`);
    return res.blob();
  },
  /** The bytes, fetched with the bearer token a link or an iframe cannot send. */
  referenceFileBlob: async (token: string, name: string, id: number): Promise<Blob> => {
    const res = await fetch(projectUrl(name, `/reference-files/${id}/content`), {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new ApiError(res.status, `${res.status} ${res.statusText}`);
    return res.blob();
  },
  attachMemory: (token: string, name: string, tm: string, writeTarget: boolean) =>
    call<{ refs: TmRefView[] }>(projectUrl(name, `/tms`), token, {
      method: 'POST',
      body: { tm, writeTarget },
    }),
  /** The whole consultation order, first consulted first. */
  orderMemories: (token: string, name: string, order: readonly number[]) =>
    call<{ refs: TmRefView[] }>(projectUrl(name, `/tms`), token, {
      method: 'PUT',
      body: { order },
    }),
  setWriteMemory: (token: string, name: string, refId: number) =>
    call<{ refs: TmRefView[] }>(projectUrl(name, `/tms/${refId}/write-target`), token, {
      method: 'POST',
    }),
  detachMemory: (token: string, name: string, refId: number) =>
    call<{ refs: TmRefView[] }>(projectUrl(name, `/tms/${refId}`), token, {
      method: 'DELETE',
    }),
  fuzzyThreshold: (token: string, name: string, signal?: AbortSignal) =>
    call<FuzzyThresholdView>(projectUrl(name, `/fuzzy-threshold`), token, { signal }),
  setFuzzyThreshold: (
    token: string,
    name: string,
    threshold: number | null | 'default',
  ) =>
    call<FuzzyThresholdView>(projectUrl(name, `/fuzzy-threshold`), token, {
      method: 'PUT',
      body: { threshold },
    }),
  pretranslate: (token: string, name: string) =>
    call<PretranslateSummary>(projectUrl(name, `/pretranslate`), token, {
      method: 'POST',
    }),
  segments: (token: string, name: string, fileId: number, signal?: AbortSignal) =>
    call<FileSegments>(projectUrl(name, `/files/${fileId}/segments`), token, { signal }),
  qaIssues: (token: string, name: string, fileId: number, signal?: AbortSignal) =>
    call<{ issues: QaIssue[] }>(projectUrl(name, `/files/${fileId}/qa-issues`), token, {
      signal,
    }),
  /** Live or deferred QA, and whether a deferred project's findings are out of date (issue #361). */
  qaMode: (token: string, name: string, signal?: AbortSignal) =>
    call<QaModeView>(projectUrl(name, '/qa-mode'), token, { signal }),
  setQaMode: (token: string, name: string, deferred: boolean) =>
    call<QaModeView>(projectUrl(name, '/qa-mode'), token, {
      method: 'PUT',
      body: { deferred },
    }),
  /** Starts QA for the whole project as a job (issue #361); `qaSweepJob` follows it. */
  startQaSweep: (token: string, name: string) =>
    call<{ job: QaSweepJob }>(projectUrl(name, '/qa/sweep'), token, { method: 'POST' }),
  qaSweepJob: (token: string, id: string, signal?: AbortSignal) =>
    call<QaSweepJob>(`/api/jobs/${id}`, token, { signal }),
  /**
   * Sets a finding aside, or counts it again (backlog #33) — named by its
   * segment and rule, which a QA rerun keeps; its row id is not.
   */
  setQaDismissed: (
    token: string,
    name: string,
    segmentId: number,
    rule: QaRule,
    dismissed: boolean,
  ) =>
    call<{ issue: QaIssue }>(
      projectUrl(name, `/segments/${segmentId}/qa-issues/${rule}`),
      token,
      {
        method: 'PUT',
        body: { dismissed },
      },
    ),
  /**
   * One segment's target: what the translator placed (§7.2), over the
   * version of the segment the page last saw — or, with no version (left
   * out of the JSON), over whatever is stored. The server decides the rest.
   */
  saveTarget: (
    token: string,
    name: string,
    segmentId: number,
    body: { targetTokens: readonly Token[]; baseUpdatedAt: string | undefined },
    options: { keepalive?: boolean } = {},
  ) => {
    const write = call<{
      segment: Segment;
      changed: boolean;
      rerun: number[];
      issues: QaIssue[];
    }>(projectUrl(name, `/segments/${segmentId}`), token, {
      method: 'PUT',
      body,
      keepalive: options.keepalive,
    });
    writes.add(write);
    void write.catch(() => undefined).finally(() => writes.delete(write));
    return write;
  },
  /**
   * Confirms a segment as stored, over the version the page last saw
   * (v1-spec.md §7.3). Answered like a save; `changed` is false when it
   * was already confirmed.
   */
  confirm: (
    token: string,
    name: string,
    segmentId: number,
    body: { baseUpdatedAt: string | undefined },
  ) => {
    const write = call<{
      segment: Segment;
      changed: boolean;
      rerun: number[];
      issues: QaIssue[];
    }>(projectUrl(name, `/segments/${segmentId}/confirm`), token, {
      method: 'POST',
      body,
    });
    writes.add(write);
    void write.catch(() => undefined).finally(() => writes.delete(write));
    return write;
  },
  /**
   * Marks a confirmed segment revised (`revised: true`) or takes the mark back, over
   * the version the page last saw (issue #171, v1-spec.md §7.12). `changed` is false
   * when it was already so.
   */
  revise: (
    token: string,
    name: string,
    segmentId: number,
    body: { revised: boolean; baseUpdatedAt: string | undefined },
  ) => {
    const write = call<{ segment: Segment; revised: boolean; changed: boolean }>(
      projectUrl(name, `/segments/${segmentId}/revision`),
      token,
      {
        method: body.revised ? 'POST' : 'DELETE',
        body: { baseUpdatedAt: body.baseUpdatedAt },
      },
    );
    writes.add(write);
    void write.catch(() => undefined).finally(() => writes.delete(write));
    return write;
  },
  /** Records an error a reviser found in a segment (issue #449). */
  recordRevisionError: (
    token: string,
    name: string,
    segmentId: number,
    body: { category: ErrorCategory; severity: ErrorSeverity; note: string | null },
  ) =>
    call<{ revisionError: RevisionErrorView }>(
      projectUrl(name, `/segments/${segmentId}/errors`),
      token,
      { method: 'POST', body },
    ),
  /** Takes a recorded error back (issue #449). */
  withdrawRevisionError: (token: string, name: string, errorId: number) =>
    call<{ withdrawn: RevisionErrorView }>(
      projectUrl(name, `/revision-errors/${errorId}`),
      token,
      { method: 'DELETE' },
    ),
  /**
   * Every draft suggestion the project holds, as segment and tokens (backlog #138,
   * D34). Nothing says where a draft came from, because nothing the translator
   * reaches does.
   */
  suggestions: (token: string, name: string, signal?: AbortSignal) =>
    call<{ suggestions: Array<{ segmentId: number; tokens: Token[] }> }>(
      projectUrl(name, '/suggestions'),
      token,
      { signal },
    ),
  /**
   * Asks for one segment's draft now, which the server may or may not have a
   * way to make: `tokens` is the draft, or null for none, whatever the reason.
   */
  askSuggestion: (token: string, name: string, segmentId: number) =>
    call<{ tokens: Token[] | null }>(
      projectUrl(name, `/segments/${segmentId}/suggestion`),
      token,
      { method: 'POST' },
    ),
  /**
   * Takes the segment's draft as its target, over the version the page last saw
   * (D35). The answer is a save's: the segment as stored, and the QA that reran.
   */
  acceptSuggestion: (
    token: string,
    name: string,
    segmentId: number,
    body: { baseUpdatedAt: string | undefined },
  ) => {
    const write = call<{
      segment: Segment;
      changed: boolean;
      rerun: number[];
      issues: QaIssue[];
    }>(projectUrl(name, `/segments/${segmentId}/suggestion/accept`), token, {
      method: 'POST',
      body,
    });
    writes.add(write);
    void write.catch(() => undefined).finally(() => writes.delete(write));
    return write;
  },
  /**
   * Splits a segment at a plain-text offset of its source (§7.4). The
   * answer lists the segments now standing and the ones gone.
   */
  /** The segments of a project open in someone's editor (issue #173); `by` only for staff. */
  holds: (token: string, name: string, signal?: AbortSignal) =>
    call<{ holds: SegmentHoldView[] }>(projectUrl(name, '/holds'), token, { signal }),
  /** Takes or renews the hold of the segment this editor opens; a 409 when someone else has it. */
  claimHold: (token: string, name: string, segmentId: number, tab: string) =>
    call<{ segmentId: number; expiresAt: string }>(
      projectUrl(name, `/holds/${segmentId}`),
      token,
      { method: 'PUT', body: { tab } },
    ),
  /** Releases a hold this account has; releasing one it has not changes nothing. */
  releaseHold: (token: string, name: string, segmentId: number, tab: string) =>
    call<{ released: boolean }>(projectUrl(name, `/holds/${segmentId}`), token, {
      method: 'DELETE',
      body: { tab },
    }),
  split: (
    token: string,
    name: string,
    segmentId: number,
    body: { offset: number; baseUpdatedAt: string | undefined },
  ) =>
    call<Restructured>(projectUrl(name, `/segments/${segmentId}/split`), token, {
      method: 'POST',
      body,
    }),
  /** Merges a segment with the next one of its paragraph (§7.4). */
  merge: (
    token: string,
    name: string,
    segmentId: number,
    body: { baseUpdatedAt: string | undefined; nextBaseUpdatedAt: string | undefined },
  ) =>
    call<Restructured>(projectUrl(name, `/segments/${segmentId}/merge`), token, {
      method: 'POST',
      body,
    }),
  // --- glossaries (smart-glossary-spec.md §5a; backlog #43a-c) -------
  glossaries: (token: string, signal?: AbortSignal) =>
    call<{ slug: string }[]>('/api/glossaries', token, { signal }),
  createGlossary: (token: string, name: string) =>
    call<{ slug: string }>('/api/glossaries', token, { method: 'POST', body: { name } }),
  projectGlossaries: (token: string, name: string, signal?: AbortSignal) =>
    call<{ refs: GlossaryRefView[] }>(projectUrl(name, `/glossaries`), token, { signal }),
  /** Attaches after the others; as the write target if asked. */
  attachGlossary: (token: string, name: string, glossary: string, writeTarget: boolean) =>
    call<{ refs: GlossaryRefView[] }>(projectUrl(name, `/glossaries`), token, {
      method: 'POST',
      body: { glossary, writeTarget },
    }),
  /** The file's held session, or null when none has been started. */
  glossarySession: async (
    token: string,
    name: string,
    fileId: number,
    signal?: AbortSignal,
  ): Promise<SessionView | null> => {
    try {
      return (
        await call<{ session: SessionView }>(glossaryUrl(name, fileId), token, { signal })
      ).session;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  /** Detection over the file; replaces a session already open for it. */
  startGlossarySession: (token: string, name: string, fileId: number) =>
    call<{ replaced: boolean; session: SessionView }>(glossaryUrl(name, fileId), token, {
      method: 'POST',
    }),
  /** `choose`, `propose`, `skip` or `reopen`: each answers with the whole session. */
  glossaryDecide: (
    token: string,
    name: string,
    fileId: number,
    action: 'choose' | 'propose' | 'skip' | 'reopen',
    body: Record<string, string>,
  ) =>
    call<{ session: SessionView }>(`${glossaryUrl(name, fileId)}/${action}`, token, {
      method: 'POST',
      body,
    }),
  commitGlossarySession: (token: string, name: string, fileId: number) =>
    call<{ written: number; session: SessionView }>(
      `${glossaryUrl(name, fileId)}/commit`,
      token,
      { method: 'POST' },
    ),
  discardGlossarySession: (token: string, name: string, fileId: number) =>
    call<{ session: SessionView }>(glossaryUrl(name, fileId), token, {
      method: 'DELETE',
    }),
  glossaryMismatches: (
    token: string,
    name: string,
    fileId: number,
    signal?: AbortSignal,
  ) =>
    call<MismatchList>(projectUrl(name, `/files/${fileId}/glossary/mismatches`), token, {
      signal,
    }),
  /** Records a mismatch row as a segment exception (backlog #110): evidence, never a ruling. */
  recordException: (
    token: string,
    name: string,
    fileId: number,
    segmentId: number,
    termId: number,
  ) =>
    call<{ ok: true }>(projectUrl(name, `/files/${fileId}/glossary/exceptions`), token, {
      method: 'POST',
      body: { segmentId, termId },
    }),
  /** Adds a term typed or selected in the editor to the project's glossary (backlog #129). */
  addTerm: (token: string, name: string, body: { source: string; target: string }) =>
    call<{ termId: number; created: boolean }>(
      projectUrl(name, '/glossary/terms'),
      token,
      {
        method: 'POST',
        body,
      },
    ),
  /** Concordance over the project's attached memories (`v1-spec.md` §6.1b; issue #170). Owner only. */
  concordance: (
    token: string,
    name: string,
    body: { text: string; side: ConcordanceSide },
    signal?: AbortSignal,
  ) => {
    const base = projectUrl(name, '/concordance');
    const joiner = base.includes('?') ? '&' : '?';
    return call<ConcordanceView>(
      `${base}${joiner}q=${encodeURIComponent(body.text)}&side=${body.side}`,
      token,
      { signal },
    );
  },
  /**
   * Corrects one translation in a memory a concordance hit came from (`v1-spec.md` §6.1c;
   * issue #151). `ref`, `tuvId` and `rev` are as the hit carried them: a changed `rev` is a 409.
   */
  editMemoryUnit: (
    token: string,
    name: string,
    body: { ref: number; tuvId: number; rev: number; text: string },
  ) =>
    call<{ changed: boolean; rev: number }>(projectUrl(name, '/memory-units'), token, {
      method: 'PUT',
      body,
    }),
  /** Retires the unit a concordance hit came from (a tombstone, §6.1c). */
  retireMemoryUnit: (
    token: string,
    name: string,
    body: { ref: number; tuvId: number; rev: number },
  ) =>
    call<{ changed: boolean }>(projectUrl(name, '/memory-units/retire'), token, {
      method: 'POST',
      body,
    }),
  /**
   * Starts a find-and-replace job over a project's targets (`v1-spec.md` §7.8; backlog #148b),
   * answering at once with the job, which `replaceJob` follows and `cancelReplace` stops.
   * `scan` previews; `apply` makes the run for the segments named in `chosen`.
   */
  startReplaceScan: (token: string, name: string, form: ReplaceForm) =>
    call<{ job: ReplaceJob<ReplaceScanResult> }>(
      projectUrl(name, '/replace/scan'),
      token,
      {
        method: 'POST',
        body: form,
      },
    ),
  startReplaceApply: (
    token: string,
    name: string,
    form: ReplaceForm,
    chosen: ReadonlyArray<{ segmentId: number; updatedAt: string }>,
  ) =>
    call<{ job: ReplaceJob<ReplaceApplyResult> }>(
      projectUrl(name, '/replace/apply'),
      token,
      {
        method: 'POST',
        body: { ...form, chosen },
      },
    ),
  replaceJob: <R>(token: string, id: string, signal?: AbortSignal) =>
    call<ReplaceJob<R>>(`/api/jobs/${id}`, token, { signal }),
  cancelReplace: <R>(token: string, id: string) =>
    call<ReplaceJob<R>>(`/api/jobs/${id}`, token, { method: 'DELETE' }),
  glossaryProposals: (token: string, name: string, signal?: AbortSignal) =>
    call<{ glossary: string | null; proposals: ExceptionProposalView[] }>(
      projectUrl(name, '/glossary/proposals'),
      token,
      { signal },
    ),
  acceptProposal: (
    token: string,
    name: string,
    p: { termId: number; lang: string; chosen: string },
  ) =>
    call<{ ok: true }>(projectUrl(name, '/glossary/proposals/accept'), token, {
      method: 'POST',
      body: p,
    }),
  /** Resolves once every write sent so far, and any it set off, has settled. */
  settled: async (): Promise<void> => {
    while (writes.size > 0) await Promise.allSettled([...writes]);
  },
};
