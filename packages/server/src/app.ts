/**
 * The API server (v1-spec.md §2.5; backlog #27).
 *
 * `@cat-tool/core` and `@cat-tool/db` run in this process only — the
 * browser never touches SQLite. One bearer-session login gate in front
 * of everything under `/api/` except `POST /api/login`, the same
 * mechanism as the portal's admin (`portal-v0-spec.md` §7) because it is
 * the same problem; and every file path is built from the authenticated
 * account's storage root (`storage.ts`), never from the request.
 *
 * Each route is one or two repository calls with HTTP around them, the
 * discipline the CLI set (§2.4): logic the server would need that
 * `core`/`db` lack goes there, not here.
 */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import { pipeline } from 'node:stream/promises';

import {
  assembleNamed,
  assembleXliff,
  attachmentDisposition,
  DocxError,
  DEFAULT_FUZZY_THRESHOLD,
  findMismatches,
  FUZZY_FLOOR,
  FUZZY_MAX_SCORE,
  fileKindOfName,
  formatActor,
  generateSessionToken,
  hasPassword,
  isFuzzyThreshold,
  isSlug,
  normaliseHost,
  parseGlossaryCsv,
  parseTbx,
  parseTokens,
  primarySubtag,
  rulesFor,
  scopeAllows,
  type ProjectScope,
  tenantLabelOfHost,
  tenantRoleAllows,
  GlossarySessionError,
  SegmentEditError,
  SegmentHolds,
  TokenShapeError,
  UnsupportedGlossaryLanguage,
  verifyPassword,
  XliffError,
  type AssembledFile,
  type AuditActor,
  type FileKind,
  type Project,
  type ProjectAction,
  type SegmenterRules,
  type TenantAction,
  DEFAULT_ERROR_WEIGHTS,
  ERROR_SEVERITIES,
} from '@cat-tool/core';
import {
  acceptExceptionProposal,
  addGlossaryRef,
  addTmRef,
  commitGlossarySession,
  createAccountSession,
  createGlossary,
  createProject,
  GlossaryImportError,
  importGlossaryRows,
  createTm,
  deleteAccountSession,
  confirmEditedSegment,
  listFileRevisions,
  listFileRevisionErrors,
  recordRevisionError,
  RevisionErrorInput,
  withdrawRevisionError,
  markRevised,
  RevisionError,
  withdrawRevision,
  dismissQaIssue,
  ConfirmError,
  editSegmentTarget,
  exportFile,
  exportRevisionTable,
  getAccountByEmail,
  getAccountBySessionToken,
  resolveConnectorToken,
  getFileSummary,
  getProject,
  FUZZY_THRESHOLD_MESSAGE,
  getFuzzyThreshold,
  getSegment,
  insertFile,
  isQaRule,
  JobError,
  listFileQaIssues,
  listGlossaryRefs,
  listExceptionProposals,
  listTermEntries,
  listVariants,
  listFileSummaries,
  listSegments,
  listTmRefs,
  mergeSegmentWithNext,
  nextInParagraph,
  nextGlossaryPriority,
  nextTmPriority,
  openGlossary,
  openPlatformDb,
  openProjectDb,
  peekTm,
  pretranslate,
  ProjectExportError,
  QaIssueError,
  recordDownload,
  recordFailedLogin,
  staffPasswordRefused,
  recordProjectChange,
  revokeAllProjectAuthorizations,
  rosterNamesProject,
  AuthorizationError,
  getVendorByAccount,
  grantReviser,
  listRevisers,
  ReviserError,
  revokeReviser,
  scopeOf,
  reinstateQaIssue,
  removeTmRef,
  reorderTmRefs,
  SegmentRepoError,
  setFuzzyThreshold,
  setGlossaryWriteTarget,
  setWriteTarget,
  splitSegmentAt,
  startJob,
  TargetConflictError,
  TargetStructureError,
  addTermFromText,
  getPortalClient,
  setPortalClient,
  recordSegmentException,
  TermError,
  TmRefError,
  accountBelongsToTenant,
  getTenantById,
  getTenantBySlug,
  getTenantForAccount,
  type Account,
  type Tenant,
  type TenantMembership,
  type TmSummary,
  getErrorScoring,
  setErrorScoring,
  VendorError,
} from '@cat-tool/db';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';

import type { ServerConfig } from './config.js';
import {
  sessionKey,
  sessionView,
  startGlossarySession,
  type HeldSession,
} from './glossary-session.js';
import { registerAssignmentRoutes } from './assignments.js';
import { registerAiSpendRoutes } from './ai-spend.js';
import { registerMarginRoutes } from './margins.js';
import { defaultAdapterFor, registerDraftRoutes, type AdapterFor } from './draft.js';
import { registerEngineRoutes } from './engine.js';
import { registerConcordanceRoutes } from './concordance.js';
import { registerReferenceFileRoutes } from './reference-files.js';
import {
  connectorChallenge,
  PUBLIC_OAUTH_PATHS,
  registerConnectorOauthRoutes,
} from './connector-oauth.js';
import { CONNECTOR_RATE_LIMIT, MCP_PATH, registerConnectorRoutes } from './connector.js';
import { FixedWindowLimiter } from './rate-limit.js';
import { openOrCreateRoster, openRoster } from './roster.js';
import { registerQaModeRoutes } from './qa-mode.js';
import { registerReplaceRoutes } from './replace.js';
import { heldRefusal, holdKey, registerHoldRoutes } from './holds.js';
import { registerStyleGuideRoutes } from './style-guide.js';
import { registerSuggestionRoutes } from './suggestions.js';
import type { Resolver, WebhookSender } from '@cat-tool/webhook-http';
import {
  defaultWebhookSender,
  registerWebhookRoutes,
  WebhookDispatcher,
} from './webhooks.js';
import {
  ACCEPT_INVITATION_PATH,
  JOIN_SIGNIN_PATH,
  JOIN_SSO_PATH,
  JOIN_SSO_START_PATH,
  OPEN_INVITATION_PATH,
  registerInvitationRoutes,
  VENDOR_SSO_ACCEPT_PATH,
  VENDOR_SSO_START_PATH,
} from './invitations.js';
import { JobRegistry, MAX_RUNNING_JOBS } from './jobs.js';
import { PUBLIC_SSO_PATHS, registerSsoRoutes, SSO_CALLBACK_PATH } from './sso.js';
import { createSsoHttp, type SsoHttp } from '@cat-tool/sso-http';
import { registerTenantAuditRoutes } from './tenant-audit.js';
import {
  ACCEPT_STAFF_INVITATION_PATH,
  OPEN_STAFF_INVITATION_PATH,
  registerStaffRoutes,
  STAFF_SSO_ACCEPT_PATH,
  STAFF_SSO_START_PATH,
} from './staff.js';
import {
  glossaryPath,
  glossarySlugOf,
  InvalidNameError,
  listGlossarySlugs,
  listProjectNames,
  listTmSlugs,
  projectPath,
  sweepUploadTemp,
  tmPath,
  tmSlugOf,
  uploadTempPath,
} from './storage.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth hook for every authenticated `/api/` request; null before it. */
    account: Account | null;
    /**
     * The tenant the account is staff of and its role there, set beside `account`; null for
     * an account with none (a vendor, `planning/tenant-spec.md` D3) and before the gate.
     */
    membership: TenantMembership | null;
    /**
     * The tenant whose subdomain the request came to (`planning/tenant-spec.md` D14), set before
     * anything else runs when `CAT_BASE_DOMAIN` is configured; null when it is not. The host
     * pins the request, and the session still names the tenant: a mismatch is refused, never
     * resolved in the host's favour.
     */
    hostTenant: Tenant | null;
  }
}

export interface BuildAppOptions {
  readonly config: ServerConfig;
  /**
   * Which adapter serves a draft engine (backlog #136). A deployment passes
   * nothing and gets the Anthropic adapter when a key is configured; tests
   * inject a fake, so no run ever reaches a network.
   */
  readonly draftAdapterFor?: AdapterFor;
  /**
   * Off in tests; a running server logs every request. Method, URL and
   * status only — never a body, which may be segment text
   * (audit-spec.md §5; a test pins it).
   */
  readonly logger?: FastifyServerOptions['logger'];
  /**
   * The webhook dispatcher's seams (backlog #125). A deployment passes nothing: the
   * real sender, the real resolver and a 15 s timer. Tests inject a fake sender and
   * resolver and set `tickMs` to 0 so they drive each pass themselves.
   */
  /**
   * How long a find-and-replace scan and apply may run before their thread is ended
   * (`v1-spec.md` §7.8). A deployment passes nothing and gets `core`'s limits; a test of
   * a pattern that hangs shortens them, so it need not wait ten real seconds.
   */
  readonly replaceLimitsMs?: { readonly scan?: number; readonly apply?: number };
  /**
   * Called once for every route the app registers (Fastify's `onRoute`). A deployment
   * passes nothing; the isolation matrix (`isolation.test.ts`, backlog #207) lists the
   * app's routes through it, so a route added later is found by the test and not by hand.
   */
  readonly onRoute?: (route: { readonly method: string; readonly url: string }) => void;
  /**
   * The seams of sign-in with Microsoft 365 or Google (backlog #214). A deployment passes nothing:
   * the real providers and the real clock. Tests inject a fake provider's network and a clock they
   * can move, so no sign-in ever reaches Google or Microsoft.
   */
  readonly sso?: { readonly http?: SsoHttp; readonly now?: () => Date };
  readonly webhooks?: {
    readonly send?: WebhookSender;
    readonly resolve?: Resolver;
    readonly isPublic?: (address: string) => boolean;
    readonly tickMs?: number;
    /** The dispatcher's clock, for the deadline notices (issue #155). */
    readonly now?: () => Date;
  };
}

/**
 * The account the gate authenticated: the person, for the actor of a write and for
 * what a vendor sees of themselves. Every `/api/` handler but login runs behind the
 * gate, so this never throws in practice; it exists so a handler never reads a
 * nullable field it cannot explain.
 */
function sessionAccount(req: FastifyRequest): Account {
  if (!req.account) throw new Error('request reached a handler without passing the gate');
  return req.account;
}

/** A route that needs a tenant was reached by an account that has none: a vendor. */
class NotStaffError extends Error {
  constructor() {
    super('this needs an account that belongs to a tenant');
    this.name = 'NotStaffError';
  }
}

/**
 * The tenant the session is staff of: what owns the files, the roster and the consents
 * (`planning/tenant-spec.md` D1, D6). Resolved from the session's membership, never from
 * the request; the one thing a request may name is another tenant's id, and that only
 * opens a project through a grant (`openProject`). Throws `NotStaffError`, which the
 * error handler answers with a 403, for an account with no tenant, so a vendor can
 * never reach a staff route by it.
 */
function sessionTenant(req: FastifyRequest): Tenant {
  if (!req.membership) throw new NotStaffError();
  return req.membership.tenant;
}

/** The tenant's own, or null: for a view that must not fail a vendor, only show it nothing. */
const ownTenant = (req: FastifyRequest): Tenant | null => req.membership?.tenant ?? null;

/** A staff member's role does not allow the action: an admin's, such as staff, consent or webhooks. */
class NotAllowedError extends Error {
  constructor() {
    super('only an admin can do that');
    this.name = 'NotAllowedError';
  }
}

/**
 * The session's tenant for an action its role must allow (`tenantRoleAllows`, D5): null for
 * an account with no tenant (a vendor, who keeps what an empty storage root always gave
 * it: an empty list, a 404, a 403 where it would create), and `NotAllowedError`, a 403,
 * for staff whose role does not include the action. One call, so a route cannot check
 * the role and forget the tenant, or the reverse.
 */
function tenantFor(req: FastifyRequest, action: TenantAction): Tenant | null {
  if (!req.membership) return null;
  if (!tenantRoleAllows(req.membership.role, action)) throw new NotAllowedError();
  return req.membership.tenant;
}

const LOGIN_PATH = '/api/login';

/**
 * The only `/api/` paths answered without a session: logging in, and the two steps
 * an invitee takes before they have an account (backlog #111). Exact paths, so a
 * route added later is behind the gate unless it is named here.
 */
const PUBLIC_PATHS = new Set([
  LOGIN_PATH,
  OPEN_INVITATION_PATH,
  ACCEPT_INVITATION_PATH,
  JOIN_SIGNIN_PATH,
  OPEN_STAFF_INVITATION_PATH,
  ACCEPT_STAFF_INVITATION_PATH,
  // The same steps by a provider (slice 2, sso-spec.md §2a): the invitee has no session yet.
  VENDOR_SSO_START_PATH,
  VENDOR_SSO_ACCEPT_PATH,
  JOIN_SSO_START_PATH,
  JOIN_SSO_PATH,
  STAFF_SSO_START_PATH,
  STAFF_SSO_ACCEPT_PATH,
  ...PUBLIC_SSO_PATHS,
  // What a chat host does before anyone is signed in to it (backlog #381): register, send the
  // browser to the consent page, and exchange a code or a refresh token.
  ...PUBLIC_OAUTH_PATHS,
]);

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/**
 * A memory upload streams to disk, never into a buffer, so it may be
 * larger than a document: an agency's TMX or `.sdltm` runs to hundreds
 * of megabytes (tm-format-spec.md §11).
 */
const MAX_TM_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;

/** Written into a memory the server creates (tm-format-spec.md §2.1). */
const TM_GENERATOR = 'cat-tool/server';

/** Written into a glossary the server creates (smart-glossary-spec.md §3.1). */
const GLOSSARY_GENERATOR = 'cat-tool/server';

function bearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length);
}

/**
 * The session's account as an audit actor (audit-spec.md §2.1), its
 * email snapshotted as the label so the record still reads after the
 * account is gone. The one place a route's actor is built (spec §2.5):
 * every handler behind the gate passes `sessionActor(req)` to the write
 * it wraps.
 */
function auditActor(account: Account): AuditActor {
  return { actor: { kind: 'account', id: account.id }, label: account.email };
}

const sessionActor = (req: FastifyRequest): AuditActor => auditActor(sessionAccount(req));

/**
 * A refused login has no authenticated principal: the gate that refused
 * it is the actor, never the account the request named (spec §2.5).
 */
const LOGIN_GATE: AuditActor = { actor: { kind: 'system', name: 'login' }, label: null };

/**
 * The media type an exported file is sent with, by its kind. A `Record` over
 * the kinds, so a new one fails this file's typecheck until it has a type.
 */
const EXPORT_TYPE: Readonly<Record<FileKind, string>> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xliff: 'application/xliff+xml',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** What a client sees of an account: never the password hash or the storage root. */
function publicAccount(account: Account) {
  return {
    id: account.id,
    email: account.email,
    role: account.role,
    createdAt: account.createdAt,
  };
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = options;
  const platform = openPlatformDb(config.dbPath);

  const app = Fastify({ logger: options.logger ?? true });
  if (options.onRoute) {
    const report = options.onRoute;
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) report({ method, url: route.url });
    });
  }
  app.decorateRequest('account', null);
  app.decorateRequest('membership', null);
  app.decorateRequest('hostTenant', null);
  // The host comes first, before the SPA and every route: with a base domain, the server answers
  // a tenant's own subdomain and nothing else, so no page of one tenant is served at an address
  // that names another or none (D14). A host that is not a tenant's is one fixed 404.
  if (config.baseDomain) {
    const base = config.baseDomain;
    // The one address that is no tenant's (`planning/sso-spec.md` D4): the neutral host every provider
    // calls back to. `auth` is a reserved slug, so no tenant has it, and it answers the callback and
    // nothing else, so no page, no login and no session is ever served from it.
    const callbackHost = config.sso
      ? normaliseHost(new URL(config.sso.callbackOrigin).host)
      : null;
    app.addHook('onRequest', async (req, reply) => {
      if (callbackHost !== null && normaliseHost(req.headers.host) === callbackHost) {
        const path = req.url.split('?')[0];
        if (req.method === 'GET' && path === SSO_CALLBACK_PATH) return;
        return reply.code(404).send({ error: 'not found' });
      }
      const label = tenantLabelOfHost(req.headers.host, base);
      const tenant = label === null ? null : getTenantBySlug(platform, label);
      if (!tenant) return reply.code(404).send({ error: 'not found' });
      req.hostTenant = tenant;
    });
  }
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

  // The built SPA, when the deployment has one (backlog #36). A fixed
  // root, so no request names a path (§2.5); the gate below only guards
  // `/api/`, and the bundle holds no data. The SPA routes by hash, so
  // `/` and its assets are all there is to serve and there is no
  // history-fallback to get wrong. `wildcard: true` (the default) means
  // an unknown path under the root is a 404, never `index.html`.
  if (config.webDir) await app.register(fastifyStatic, { root: config.webDir });

  // Bulk jobs (backlog #16a): imports run on worker threads, and are
  // stopped, threads gone, before the process lets go of anything.
  const jobs = new JobRegistry();
  // The job table is in memory, so at boot nothing is running and every
  // account's `tmp/` is what a crash left behind (uploads, staging memories).
  sweepUploadTemp(config.storageRoot);
  app.addHook('onClose', async () => {
    await jobs.shutdown();
    platform.close();
  });

  // --- the login gate ------------------------------------------------

  // One limiter per app, counted per connector token (backlog #379): see `rate-limit.ts`.
  const connectorLimiter = new FixedWindowLimiter(
    CONNECTOR_RATE_LIMIT.requests,
    CONNECTOR_RATE_LIMIT.windowMs,
  );

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? req.url;
    if (!path.startsWith('/api/') || PUBLIC_PATHS.has(path)) return;
    const token = bearerToken(req);
    // The connector's endpoint takes a connector token and nothing else, and no other path takes
    // one (backlog #378, `planning/chat-connector-spec.md` D4): the two credentials are looked up
    // in two tables, so a token lifted from a chat assistant's settings cannot edit a project,
    // and a browser session cannot be replayed at the connector.
    if (path === MCP_PATH) {
      const who = token === null ? null : resolveConnectorToken(platform, token);
      // On a tenant's host the token must be that tenant's (D14), as a session must.
      if (!who || (req.hostTenant && who.membership.tenant.id !== req.hostTenant.id)) {
        // Where a client with no token learns how to sign in (RFC 9728), when that is set up.
        const challenge = connectorChallenge(config, req);
        if (challenge !== null) void reply.header('WWW-Authenticate', challenge);
        return reply.code(401).send({ error: 'invalid, missing, or expired token' });
      }
      // Counted only once the token is known, and by its hash, so no token is held in memory.
      const decision = connectorLimiter.take(
        createHash('sha256').update(token!).digest('hex'),
      );
      if (!decision.allowed) {
        return reply
          .code(429)
          .header('retry-after', String(decision.retryAfterSeconds))
          .send({ error: 'too many requests for this connection; try again shortly' });
      }
      req.account = who.account;
      req.membership = who.membership;
      return;
    }
    const account = token === null ? null : getAccountBySessionToken(platform, token);
    if (!account) {
      return reply.code(401).send({ error: 'invalid, missing, or expired session' });
    }
    // A session is valid only on its own tenant's host (D14): staff of it, or a vendor on its
    // roster. Anything else is the 401 of an invalid session, so the SPA signs out and nothing
    // says whose the session was.
    if (
      req.hostTenant &&
      !accountBelongsToTenant(platform, account.id, req.hostTenant.id)
    ) {
      return reply.code(401).send({ error: 'invalid, missing, or expired session' });
    }
    req.account = account;
    req.membership = getTenantForAccount(platform, account.id);
  });

  // A vendor on a staff route is a 403 in the app's own `{ error }` shape; any other
  // error goes on to the default handler untouched.
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof NotStaffError || error instanceof NotAllowedError) {
      return reply.code(403).send({ error: error.message });
    }
    return reply.send(error);
  });

  app.post<{ Body: { email?: string; password?: string } }>(
    LOGIN_PATH,
    async (req, reply) => {
      const { email, password } = req.body ?? {};
      const account = email ? getAccountByEmail(platform, email) : null;
      // An account made by signing in with a provider has no password (`NO_PASSWORD_HASH`): refused
      // before any comparison, so the refusal never depends on what a hash happens to match.
      const passwordOk =
        account !== null &&
        hasPassword(account.passwordHash) &&
        !!password &&
        verifyPassword(password, account.passwordHash);
      // On a tenant's host the account must belong there too (D14): an account that does not
      // fails as a wrong password does, so the form cannot be used to ask who works for whom.
      const host = req.hostTenant;
      const onHost =
        host === null ||
        (account !== null && accountBelongsToTenant(platform, account.id, host.id));
      if (!account || !passwordOk || !onHost) {
        // Told apart in the log, never in the response.
        recordFailedLogin(platform, {
          actor: LOGIN_GATE,
          accountId: account?.id ?? null,
          reason: !account
            ? 'unknown_email'
            : !passwordOk
              ? 'wrong_password'
              : 'not_on_this_host',
          ...(host ? { tenantId: host.id } : {}),
        });
        return reply.code(401).send({ error: 'invalid email or password' });
      }
      // A tenant that requires single sign-on (sso-spec.md D7, §2a) refuses its staff's password
      // once they hold a link that would let them in. The password was right, so it may say why.
      if (staffPasswordRefused(platform, account.id)) {
        recordFailedLogin(platform, {
          actor: LOGIN_GATE,
          accountId: account.id,
          reason: 'sso_required',
          ...(host ? { tenantId: host.id } : {}),
        });
        return reply.code(403).send({
          error: 'your organisation requires signing in with Microsoft or Google',
        });
      }
      const token = generateSessionToken();
      const { expiresAt } = createAccountSession(platform, account.id, token, {
        actor: auditActor(account),
        ...(host ? { tenantId: host.id } : {}),
      });
      return { token, expiresAt, account: publicAccount(account) };
    },
  );

  app.post('/api/logout', async (req) => {
    const token = bearerToken(req);
    if (token !== null)
      deleteAccountSession(platform, token, {
        actor: sessionActor(req),
        ...(req.hostTenant ? { tenantId: req.hostTenant.id } : {}),
      });
    return { ok: true };
  });

  // The staff role rides here, not on the login response, because it is read from the
  // membership at every request: a role changed or removed shows at once. A screen uses it
  // only to hide what the server would refuse; the refusal itself is `tenantFor`'s.
  app.get('/api/me', async (req) => ({
    ...publicAccount(sessionAccount(req)),
    staffRole: req.membership?.role ?? null,
  }));

  // --- projects: one `.catdb` each, under the account's root ----------

  /**
   * Resolves a project name to an open database, or answers the request
   * with the right refusal. The name is validated before any path is
   * built. A project is the session's own tenant's unless `?tenant=<tenant id>`
   * names another's, in which case it is reachable only through a grant
   * (`project_authorization`, backlog #45): **no grant is a 404, the same
   * as a project that does not exist**, and a grant whose scope does not
   * allow `action` is a 403. Every caller names the `action` it needs
   * (`read`, `edit` or `manage`, `core/auth/authorization.ts`), so a new
   * route cannot be added without deciding it. Staff of a tenant may do
   * anything to its projects (what each staff role may do is slice 3's, #206).
   *
   * An account with no tenant (a vendor) and no `?tenant=` gets the 404 of a project that
   * does not exist: it has none of its own. With `?tenant=` naming a tenant it was not
   * granted into it gets the 404 a stranger gets.
   *
   * `tenant` is the tenant the project lives under, which is what any
   * path built for it afterwards must use: a grantee's own storage root
   * holds none of it.
   */
  function openProject(
    req: FastifyRequest,
    reply: FastifyReply,
    name: string,
    action: ProjectAction,
  ): {
    db: ReturnType<typeof openProjectDb>;
    project: Project;
    path: string;
    tenant: Tenant;
    /** What a grant gives the session on another tenant's project; null on its own tenant's. */
    scope: ProjectScope | null;
  } | null {
    const me = sessionAccount(req);
    const missing = () => {
      void reply.code(404).send({ error: `no project named "${name}"` });
      return null;
    };
    const asked = (req.query as { tenant?: unknown } | undefined)?.tenant;
    let projectTenant: Tenant;
    let granted: ProjectScope | null = null;
    const own = ownTenant(req);
    const id =
      typeof asked === 'string' && /^[1-9]\d{0,14}$/.test(asked) ? Number(asked) : 0;
    // On a tenant's host the only tenant a request can name is that one (D14): another is the
    // same 404 as a stranger's, however a grant might otherwise have opened it.
    if (req.hostTenant && asked !== undefined && id !== req.hostTenant.id)
      return missing();
    if (asked === undefined || (own !== null && id === own.id)) {
      // An account with no tenant (a vendor) has no projects of its own: the same 404 a
      // missing project gets, as when its own storage root was simply empty.
      if (own === null) return missing();
      projectTenant = own;
    } else {
      // Another tenant's, by a grant alone. A malformed id and a missing tenant are
      // the same 404 as a missing grant, so the answer never says which was wrong.
      const found = id === 0 ? null : getTenantById(platform, id);
      if (found === null || !isSlug(name)) return missing();
      const scope = scopeOf(platform, me.id, { tenantId: found.id, name });
      if (scope === null) return missing();
      if (!scopeAllows(scope, action)) {
        void reply
          .code(403)
          .send({ error: 'your access to this project does not allow that' });
        return null;
      }
      granted = scope;
      projectTenant = found;
    }
    let path: string;
    try {
      path = projectPath(config.storageRoot, projectTenant, name);
    } catch (err) {
      if (err instanceof InvalidNameError) {
        void reply.code(400).send({ error: err.message });
        return null;
      }
      throw err;
    }
    if (!existsSync(path)) return missing();
    const db = openProjectDb(path);
    const project = getProject(db);
    if (!project) {
      db.close();
      void reply.code(500).send({ error: `project "${name}" has no identity row` });
      return null;
    }
    return { db, project, path, tenant: projectTenant, scope: granted };
  }

  // Segment holds (issue #173, v1-spec.md §7.15): one registry for the process, in memory
  // only. Every segment write asks `refuseHeld` before it goes.
  const holds = new SegmentHolds();
  registerHoldRoutes(app, { openProject, sessionAccount, holds });
  registerStyleGuideRoutes(app, { openProject, sessionActor });
  /**
   * Answers a 409 and returns true when any of `segmentIds` is open in someone else's editor;
   * who holds it is named to the project's tenant's staff only (`opened.scope === null`).
   */
  const refuseHeld = (
    req: FastifyRequest,
    reply: FastifyReply,
    opened: { tenant: Tenant; scope: ProjectScope | null },
    name: string,
    segmentIds: readonly number[],
  ): boolean => {
    const refusal = heldRefusal(
      holds,
      holdKey(opened.tenant, name),
      segmentIds,
      sessionAccount(req),
      opened.scope === null,
      Date.now(),
    );
    if (refusal === null) return false;
    void reply.code(409).send(refusal);
    return true;
  };

  /**
   * The memory or glossary slug a stored path names, **in the session's own tenant**, or
   * null: a path in another tenant's directory (a grantee's view of a project) and any
   * path for a session with no tenant are shown no slug, never the path (spec D6).
   */
  const tmSlugFor = (req: FastifyRequest, path: string): string | null => {
    const tenant = ownTenant(req);
    return tenant === null ? null : tmSlugOf(config.storageRoot, tenant, path);
  };
  const glossarySlugFor = (req: FastifyRequest, path: string): string | null => {
    const tenant = ownTenant(req);
    return tenant === null ? null : glossarySlugOf(config.storageRoot, tenant, path);
  };

  app.get('/api/projects', async (req) => {
    // No tenant (a vendor) is no projects, not an error: what its empty storage root was.
    const tenant = ownTenant(req);
    if (!tenant) return [];
    return listProjectNames(config.storageRoot, tenant).map((name) => {
      const db = openProjectDb(projectPath(config.storageRoot, tenant, name));
      try {
        return {
          name,
          project: getProject(db),
          fileCount: listFileSummaries(db).length,
        };
      } finally {
        db.close();
      }
    });
  });

  // `writeTm` names the memory the project's confirmed segments go to
  // (v1-spec.md §7.5): attached first, as the write target, and created
  // empty if the account has no memory by that name. Without one,
  // confirming refuses until a write target is chosen.
  app.post<{
    Body: {
      name?: string;
      srcLang?: string;
      tgtLang?: string;
      title?: string;
      writeTm?: unknown;
    };
  }>('/api/projects', async (req, reply) => {
    const { name, srcLang, tgtLang, title, writeTm } = req.body ?? {};
    if (!name || !srcLang || !tgtLang) {
      return reply.code(400).send({ error: 'name, srcLang and tgtLang are required' });
    }
    if (writeTm !== undefined && typeof writeTm !== 'string') {
      return reply.code(400).send({ error: 'writeTm must be a memory name' });
    }
    let path: string;
    let memory: string | null;
    try {
      path = projectPath(config.storageRoot, sessionTenant(req), name);
      memory = writeTm ? tmPath(config.storageRoot, sessionTenant(req), writeTm) : null;
    } catch (err) {
      if (err instanceof InvalidNameError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
    if (existsSync(path)) {
      return reply.code(409).send({ error: `a project named "${name}" already exists` });
    }
    // A roster job names its project by slug and outlives its deletion (issue #436): a new
    // project under that slug would take the old jobs' locked pay into its margin, be the
    // project their review checks, and be what accepting an old offer grants. So the
    // slug stays taken while the roster names it; checked after the name is validated.
    const roster = openRoster(config.storageRoot, sessionTenant(req));
    if (roster) {
      try {
        if (rosterNamesProject(roster, name)) {
          return reply.code(409).send({
            error: `the name "${name}" belonged to a deleted project that still has jobs on the vendor roster: choose another name`,
          });
        }
      } finally {
        roster.close();
      }
    }
    const actor = sessionActor(req);
    const project = recordProjectChange(
      platform,
      'project.created',
      { actor, project: { tenantId: sessionTenant(req).id, name } },
      () => {
        mkdirSync(dirname(path), { recursive: true });
        const db = openProjectDb(path);
        try {
          const created = createProject(db, { name: title ?? name, srcLang, tgtLang });
          if (memory !== null && writeTm) {
            if (!existsSync(memory)) {
              mkdirSync(dirname(memory), { recursive: true });
              createTm(memory, { name: writeTm, generator: TM_GENERATOR }).close();
            }
            addTmRef(db, { path: memory, priority: 1, isWriteTarget: true, actor });
          }
          return created;
        } finally {
          db.close();
        }
      },
    );
    return reply.code(201).send({ name, project, fileCount: 0 });
  });

  // Deleting a project deletes its file, and with it the project's own
  // log; `platform.sqlite` keeps that it happened (spec §5).
  app.delete<{ Params: { name: string } }>('/api/projects/:name', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'manage');
    if (!opened) return reply;
    const { db, path } = opened;
    db.close();
    recordProjectChange(
      platform,
      'project.deleted',
      {
        actor: sessionActor(req),
        project: { tenantId: sessionTenant(req).id, name: req.params.name },
      },
      () => {
        for (const suffix of ['', '-wal', '-shm'])
          rmSync(`${path}${suffix}`, { force: true });
        // A grant must not outlive its project: the next project of this
        // name would belong, in its grantee's eyes, to them (#45).
        revokeAllProjectAuthorizations(platform, {
          actor: sessionActor(req),
          project: { tenantId: sessionTenant(req).id, name: req.params.name },
        });
      },
    );
    return reply.code(204).send();
  });

  app.get<{ Params: { name: string } }>('/api/projects/:name', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'read');
    if (!opened) return reply;
    const { db, project } = opened;
    try {
      return {
        name: req.params.name,
        project,
        files: listFileSummaries(db),
        // Whether this session may mark segments revised (issue #447): the tenant's staff, or
        // a reviser on a grant. The editor offers the command from it; the routes still decide.
        canRevise: opened.scope === null || scopeAllows(opened.scope, 'revise'),
      };
    } finally {
      db.close();
    }
  });

  // One DOCX, PPTX, XLSX or XLIFF 2.x per request, multipart; its filename is
  // the `rel_path` unless a `relPath` field says otherwise, and the name's
  // extension picks the filter (`fileKindOfName`; a name that suggests none is
  // read as a DOCX, as before). `assembleNamed` or `assembleXliff` +
  // `insertFile`, exactly the CLI's `add-file`.
  app.post<{ Params: { name: string } }>(
    '/api/projects/:name/files',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db, project } = opened;
      try {
        const part = await req.file();
        if (!part) {
          return reply.code(400).send({ error: 'a DOCX file part is required' });
        }
        const bytes = new Uint8Array(await part.toBuffer());
        const relPathField = part.fields['relPath'];
        const relPath =
          relPathField && !Array.isArray(relPathField) && relPathField.type === 'field'
            ? String(relPathField.value)
            : part.filename;

        let assembled: AssembledFile;
        if (fileKindOfName(relPath) === 'xliff') {
          // An XLIFF file arrives segmented, so no rules are consulted and
          // any source language imports (v1-spec.md §3.8).
          try {
            assembled = assembleXliff(bytes, {
              srcLang: project.srcLang,
              tgtLang: project.tgtLang,
            });
          } catch (err) {
            if (err instanceof XliffError) {
              return reply
                .code(422)
                .send({ error: `cannot read ${relPath}: ${err.message}` });
            }
            throw err;
          }
        } else {
          let rules: SegmenterRules;
          try {
            rules = rulesFor(project.srcLang);
          } catch (err) {
            return reply.code(422).send({
              error: `cannot segment ${project.srcLang}: ${err instanceof Error ? err.message : String(err)}`,
            });
          }
          try {
            assembled = assembleNamed(relPath, bytes, rules);
          } catch (err) {
            // A package that is not a readable ZIP or lacks its main part.
            if (err instanceof DocxError) {
              return reply
                .code(422)
                .send({ error: `cannot read ${relPath}: ${err.message}` });
            }
            throw err;
          }
        }
        let fileId: number;
        try {
          fileId = insertFile(db, relPath, assembled, { actor: sessionActor(req) }).id;
        } catch (err) {
          if (
            err instanceof Error &&
            /UNIQUE constraint failed: file\.rel_path/.test(err.message)
          ) {
            return reply
              .code(409)
              .send({ error: `a file named "${relPath}" is already in this project` });
          }
          throw err;
        }
        return reply.code(201).send({
          file: getFileSummary(db, fileId),
          locked: assembled.segments.filter((s) => s.locked).length,
        });
      } finally {
        db.close();
      }
    },
  );

  app.get<{ Params: { name: string; fileId: string } }>(
    '/api/projects/:name/files/:fileId/segments',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'read');
      if (!opened) return reply;
      const { db } = opened;
      try {
        const fileId = Number(req.params.fileId);
        const file = Number.isInteger(fileId) ? getFileSummary(db, fileId) : null;
        if (!file) {
          return reply.code(404).send({ error: `no file #${req.params.fileId}` });
        }
        // The revision marks beside the segments (issue #171, §7.12): the page asks
        // `isRevised` of each, so its own edit drops a badge without asking here. The
        // errors a reviser recorded ride along (issue #449), notes included: whoever reads
        // the project reads what was found in it, the translator on a grant too.
        return {
          file,
          segments: listSegments(db, fileId),
          revisions: listFileRevisions(db, fileId),
          revisionErrors: listFileRevisionErrors(db, fileId),
        };
      } finally {
        db.close();
      }
    },
  );

  // Every QA issue on the file's segments, dismissed ones included: the
  // grid's gutter hides those, the QA panel (#33) lists them (spec §7.1).
  app.get<{ Params: { name: string; fileId: string } }>(
    '/api/projects/:name/files/:fileId/qa-issues',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'read');
      if (!opened) return reply;
      const { db } = opened;
      try {
        const fileId = Number(req.params.fileId);
        const file = Number.isInteger(fileId) ? getFileSummary(db, fileId) : null;
        if (!file) {
          return reply.code(404).send({ error: `no file #${req.params.fileId}` });
        }
        return { issues: listFileQaIssues(db, fileId) };
      } finally {
        db.close();
      }
    },
  );

  // The delivered file, DOCX or XLIFF by its kind: `exportFile`, exactly the CLI's `export`. The
  // project's log records it produced (`project.exported`); this file's
  // records it left, to whom (`file.downloaded`) — before the first byte.
  // `?reviewed=1` (XLIFF only) writes `final` for the segments a person confirmed (issue #358).
  app.get<{
    Params: { name: string; fileId: string };
    Querystring: { reviewed?: string };
  }>('/api/projects/:name/files/:fileId/export', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'manage');
    if (!opened) return reply;
    const { db } = opened;
    const actor = sessionActor(req);
    let exported: ReturnType<typeof exportFile>;
    try {
      const fileId = Number(req.params.fileId);
      if (!Number.isInteger(fileId)) {
        return reply.code(404).send({ error: `no file #${req.params.fileId}` });
      }
      exported = exportFile(db, fileId, {
        actor,
        reviewedState: req.query.reviewed === '1',
      });
    } catch (err) {
      if (err instanceof ProjectExportError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    } finally {
      db.close();
    }
    const name = exported.file.relPath.split(/[\\/]/).pop() || exported.file.relPath;
    recordDownload(platform, {
      actor,
      project: { tenantId: opened.tenant.id, name: req.params.name },
      fileId: exported.file.id,
      name: exported.file.relPath,
      sha256: exported.sha256,
    });
    return reply
      .header('content-type', EXPORT_TYPE[exported.file.kind])
      .header('content-disposition', attachmentDisposition(name))
      .send(Buffer.from(exported.bytes));
  });

  // The file's bilingual revision table (issue #448, `v1-spec.md` §7.13): a `.docx` of every
  // segment with its status and revision mark, for a reviser who works outside the editor.
  // Logged as the export is, `project.exported` in the project and `file.downloaded` on the
  // platform, and `manage` like it: the table holds the whole text.
  app.get<{ Params: { name: string; fileId: string } }>(
    '/api/projects/:name/files/:fileId/revision-table',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db } = opened;
      const actor = sessionActor(req);
      let table: ReturnType<typeof exportRevisionTable>;
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId)) {
          return reply.code(404).send({ error: `no file #${req.params.fileId}` });
        }
        table = exportRevisionTable(db, fileId, { actor });
      } catch (err) {
        if (err instanceof ProjectExportError) {
          return reply.code(404).send({ error: err.message });
        }
        throw err;
      } finally {
        db.close();
      }
      const base = table.file.relPath.split(/[\\/]/).pop() || table.file.relPath;
      recordDownload(platform, {
        actor,
        project: { tenantId: opened.tenant.id, name: req.params.name },
        fileId: table.file.id,
        name: table.file.relPath,
        sha256: table.sha256,
      });
      return reply
        .header('content-type', EXPORT_TYPE.docx)
        .header(
          'content-disposition',
          attachmentDisposition(`${base.replace(/\.[^.]+$/, '')}.revision.docx`),
        )
        .send(Buffer.from(table.bytes));
    },
  );

  // One segment's target, as the translator left it: `editSegmentTarget`
  // with the session's actor, so the edit lands in the *project's* log
  // (spec decision 5). The body is what the translator placed — text and
  // visible tags — and the segment version the editor saw; what it means
  // (hidden tags carried, status, origin, whether anything changed, QA)
  // is db's to decide (v1-spec.md §7.2), and a client's say in status or
  // origin is refused rather than ignored.
  app.put<{
    Params: { name: string; segmentId: string };
    Body: {
      targetTokens?: unknown;
      baseUpdatedAt?: unknown;
      status?: unknown;
      origin?: unknown;
    };
  }>('/api/projects/:name/segments/:segmentId', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'edit');
    if (!opened) return reply;
    const { db } = opened;
    try {
      const id = Number(req.params.segmentId);
      const segment = Number.isInteger(id) ? getSegment(db, id) : null;
      if (!segment) {
        return reply.code(404).send({ error: `no segment #${req.params.segmentId}` });
      }
      if (refuseHeld(req, reply, opened, req.params.name, [id])) return reply;
      const body = req.body ?? {};
      if (typeof body !== 'object' || Array.isArray(body)) {
        return reply.code(400).send({ error: 'the body must be a JSON object' });
      }
      if ('status' in body || 'origin' in body) {
        return reply.code(400).send({
          error: "status and origin are the server's: an edit is its translator's own",
        });
      }
      const { targetTokens, baseUpdatedAt } = body;
      if (targetTokens === undefined) {
        return reply.code(400).send({ error: 'targetTokens is required (null clears)' });
      }
      if (baseUpdatedAt !== undefined && typeof baseUpdatedAt !== 'string') {
        return reply.code(400).send({ error: 'baseUpdatedAt must be a string' });
      }
      let tokens;
      try {
        tokens =
          targetTokens === null ? [] : parseTokens(targetTokens, segment.formatTable);
      } catch (err) {
        if (err instanceof TokenShapeError) {
          return reply.code(400).send({ error: `targetTokens: ${err.message}` });
        }
        throw err;
      }
      try {
        return editSegmentTarget(db, id, {
          tokens,
          actor: sessionActor(req),
          baseUpdatedAt,
        });
      } catch (err) {
        if (err instanceof TargetConflictError) {
          return reply.code(409).send({ error: err.message, segment: err.current });
        }
        if (err instanceof TargetStructureError) {
          return reply.code(400).send({ error: `targetTokens: ${err.message}` });
        }
        if (err instanceof SegmentRepoError) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
    } finally {
      db.close();
    }
  });

  // The translator's confirm of one segment: `confirmEditedSegment` with
  // the session's actor (v1-spec.md §7.3). It approves the stored target
  // at the version the editor saw, so the client's own writes go first
  // (the save queue orders them); what confirming means — the memory's
  // write-back, the audit event, QA — is db's.
  app.post<{
    Params: { name: string; segmentId: string };
    Body: { baseUpdatedAt?: unknown };
  }>('/api/projects/:name/segments/:segmentId/confirm', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'edit');
    if (!opened) return reply;
    const { db } = opened;
    try {
      const id = Number(req.params.segmentId);
      if (!Number.isInteger(id) || !getSegment(db, id)) {
        return reply.code(404).send({ error: `no segment #${req.params.segmentId}` });
      }
      if (refuseHeld(req, reply, opened, req.params.name, [id])) return reply;
      const body = req.body ?? {};
      if (typeof body !== 'object' || Array.isArray(body)) {
        return reply.code(400).send({ error: 'the body must be a JSON object' });
      }
      const { baseUpdatedAt } = body;
      if (baseUpdatedAt !== undefined && typeof baseUpdatedAt !== 'string') {
        return reply.code(400).send({ error: 'baseUpdatedAt must be a string' });
      }
      try {
        return confirmEditedSegment(db, id, { actor: sessionActor(req), baseUpdatedAt });
      } catch (err) {
        if (err instanceof TargetConflictError) {
          return reply.code(409).send({ error: err.message, segment: err.current });
        }
        if (err instanceof ConfirmError || err instanceof SegmentRepoError) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
    } finally {
      db.close();
    }
  });

  // A project's revisers (issue #447, v1-spec.md §7.12): vendors of the tenant's roster given
  // the `reviser` scope on this project by its staff (`work`), with their roster name. A plain
  // grant, as Louis chose: no offer, no pay. `manage` on the project, so never through a grant.
  const reviserList = (tenant: Tenant, name: string) => {
    const roster = openRoster(config.storageRoot, tenant);
    try {
      return listRevisers(platform, { tenantId: tenant.id, name }).map((r) => ({
        accountId: r.accountId,
        displayName: roster
          ? (getVendorByAccount(roster, r.accountId)?.displayName ?? null)
          : null,
        grantedAt: r.grantedAt,
      }));
    } finally {
      roster?.close();
    }
  };
  app.get<{ Params: { name: string } }>(
    '/api/projects/:name/revisers',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      opened.db.close();
      const tenant = tenantFor(req, 'work');
      if (!tenant) return reply.code(404).send({ error: 'no such project' });
      return { revisers: reviserList(tenant, req.params.name) };
    },
  );
  for (const method of ['PUT', 'DELETE'] as const) {
    app.route<{ Params: { name: string; accountId: string } }>({
      method,
      url: '/api/projects/:name/revisers/:accountId',
      handler: async (req, reply) => {
        const opened = openProject(req, reply, req.params.name, 'manage');
        if (!opened) return reply;
        opened.db.close();
        const tenant = tenantFor(req, 'work');
        if (!tenant) return reply.code(404).send({ error: 'no such project' });
        const accountId = /^[1-9]\d{0,14}$/.test(req.params.accountId)
          ? Number(req.params.accountId)
          : 0;
        const noVendor = () =>
          reply.code(404).send({ error: 'no such vendor on the roster' });
        if (accountId === 0) return noVendor();
        const options = {
          tenantId: tenant.id,
          accountId,
          projectName: req.params.name,
          actor: sessionActor(req),
        };
        if (method === 'DELETE') {
          if (!revokeReviser(platform, options)) {
            return reply.code(404).send({ error: 'that account is not a reviser here' });
          }
          return { revisers: reviserList(tenant, req.params.name) };
        }
        const roster = openRoster(config.storageRoot, tenant);
        if (!roster) return noVendor();
        try {
          grantReviser(roster, platform, options);
        } catch (err) {
          if (err instanceof ReviserError) {
            return err.code === 'not_on_roster'
              ? noVendor()
              : reply.code(409).send({ error: err.message });
          }
          if (err instanceof AuthorizationError) {
            return reply.code(409).send({ error: err.message });
          }
          throw err;
        } finally {
          roster.close();
        }
        return { revisers: reviserList(tenant, req.params.name) };
      },
    });
  }

  // A second person's mark on a confirmed segment, given or taken back (issue #171,
  // v1-spec.md §7.12): `markRevised`/`withdrawRevision` with the session's actor, over the
  // version the page saw. `revise` is the tenant's staff's alone: a grant's translator does
  // not hold it. What a mark means (confirmed only, lapses on a later write) is db's.
  for (const method of ['POST', 'DELETE'] as const) {
    app.route<{
      Params: { name: string; segmentId: string };
      Body: { baseUpdatedAt?: unknown };
    }>({
      method,
      url: '/api/projects/:name/segments/:segmentId/revision',
      handler: async (req, reply) => {
        const opened = openProject(req, reply, req.params.name, 'revise');
        if (!opened) return reply;
        const { db } = opened;
        try {
          const id = Number(req.params.segmentId);
          if (!Number.isInteger(id) || !getSegment(db, id)) {
            return reply.code(404).send({ error: `no segment #${req.params.segmentId}` });
          }
          const body = req.body ?? {};
          if (typeof body !== 'object' || Array.isArray(body)) {
            return reply.code(400).send({ error: 'the body must be a JSON object' });
          }
          const { baseUpdatedAt } = body;
          if (baseUpdatedAt !== undefined && typeof baseUpdatedAt !== 'string') {
            return reply.code(400).send({ error: 'baseUpdatedAt must be a string' });
          }
          const options = { actor: sessionActor(req), baseUpdatedAt };
          try {
            return method === 'POST'
              ? markRevised(db, id, options)
              : withdrawRevision(db, id, options);
          } catch (err) {
            if (err instanceof TargetConflictError) {
              return reply.code(409).send({ error: err.message, segment: err.current });
            }
            if (err instanceof RevisionError) {
              return reply.code(409).send({ error: err.message });
            }
            throw err;
          }
        } finally {
          db.close();
        }
      },
    });
  }

  // An error a reviser found in a segment, recorded or taken back (issue #449, v1-spec.md
  // §7.14): `recordRevisionError`/`withdrawRevisionError` with the session's actor, under the
  // same `revise` action as the mark, so the project's translator on a grant cannot record
  // errors against their own work. The error is named by its row, which no rerun replaces.
  app.post<{
    Params: { name: string; segmentId: string };
    Body: { category?: unknown; severity?: unknown; note?: unknown };
  }>('/api/projects/:name/segments/:segmentId/errors', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'revise');
    if (!opened) return reply;
    const { db } = opened;
    try {
      const id = Number(req.params.segmentId);
      if (!Number.isInteger(id) || !getSegment(db, id)) {
        return reply.code(404).send({ error: `no segment #${req.params.segmentId}` });
      }
      const body = req.body ?? {};
      if (typeof body !== 'object' || Array.isArray(body)) {
        return reply.code(400).send({ error: 'the body must be a JSON object' });
      }
      try {
        const recorded = recordRevisionError(db, id, {
          category: body.category,
          severity: body.severity,
          note: body.note,
          actor: sessionActor(req),
        });
        return reply.code(201).send({ revisionError: recorded });
      } catch (err) {
        if (err instanceof RevisionErrorInput) {
          return reply.code(err.locked ? 409 : 400).send({ error: err.message });
        }
        throw err;
      }
    } finally {
      db.close();
    }
  });

  app.delete<{ Params: { name: string; errorId: string } }>(
    '/api/projects/:name/revision-errors/:errorId',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'revise');
      if (!opened) return reply;
      const { db } = opened;
      try {
        const id = Number(req.params.errorId);
        const withdrawn = Number.isInteger(id)
          ? withdrawRevisionError(db, id, { actor: sessionActor(req) })
          : null;
        if (!withdrawn) {
          return reply
            .code(404)
            .send({ error: `no revision error #${req.params.errorId}` });
        }
        return { withdrawn };
      } finally {
        db.close();
      }
    },
  );

  // A finding set aside, or counted again (backlog #33, spec §6.4):
  // `dismissQaIssue`/`reinstateQaIssue` with the session's actor, so the
  // decision lands in the project's log. The finding is named by its
  // segment and rule, which a rerun keeps, never by its row id, which a
  // rerun replaces — a dismissal sent while a save of the segment is
  // landing still finds it. One already in the asked state is a no-op.
  app.put<{
    Params: { name: string; segmentId: string; rule: string };
    Body: { dismissed?: unknown };
  }>('/api/projects/:name/segments/:segmentId/qa-issues/:rule', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'edit');
    if (!opened) return reply;
    const { db } = opened;
    try {
      const segmentId = Number(req.params.segmentId);
      const { rule } = req.params;
      if (!Number.isInteger(segmentId) || !isQaRule(rule)) {
        return reply.code(404).send({
          error: `no ${req.params.rule} finding on segment #${req.params.segmentId}`,
        });
      }
      const body = req.body ?? {};
      if (typeof body !== 'object' || Array.isArray(body)) {
        return reply.code(400).send({ error: 'the body must be a JSON object' });
      }
      if (typeof body.dismissed !== 'boolean') {
        return reply.code(400).send({ error: 'dismissed must be true or false' });
      }
      const write = body.dismissed ? dismissQaIssue : reinstateQaIssue;
      try {
        return { issue: write(db, { segmentId, rule }, { actor: sessionActor(req) }) };
      } catch (err) {
        if (err instanceof QaIssueError) {
          return reply.code(404).send({ error: err.message });
        }
        throw err;
      }
    } finally {
      db.close();
    }
  });

  // Merge and split (v1-spec.md §7.4): `splitSegmentAt` and
  // `mergeSegmentWithNext` with the session's actor. The body carries the
  // versions the editor saw (a stale one is a 409, as for an edit) and,
  // for a split, the plain-text offset into the source; what happens to
  // rows, targets, hashes, the log and QA is db's. The answer names the
  // segments now standing and the ones gone, so the grid can re-key.
  app.post<{
    Params: { name: string; segmentId: string };
    Body: { offset?: unknown; baseUpdatedAt?: unknown };
  }>('/api/projects/:name/segments/:segmentId/split', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'edit');
    if (!opened) return reply;
    const { db } = opened;
    try {
      const id = Number(req.params.segmentId);
      if (!Number.isInteger(id) || !getSegment(db, id)) {
        return reply.code(404).send({ error: `no segment #${req.params.segmentId}` });
      }
      if (refuseHeld(req, reply, opened, req.params.name, [id])) return reply;
      const body = req.body ?? {};
      if (typeof body !== 'object' || Array.isArray(body)) {
        return reply.code(400).send({ error: 'the body must be a JSON object' });
      }
      const { offset, baseUpdatedAt } = body;
      if (typeof offset !== 'number' || !Number.isInteger(offset)) {
        return reply.code(400).send({ error: 'offset must be an integer' });
      }
      if (baseUpdatedAt !== undefined && typeof baseUpdatedAt !== 'string') {
        return reply.code(400).send({ error: 'baseUpdatedAt must be a string' });
      }
      try {
        return splitSegmentAt(db, id, {
          offset,
          actor: sessionActor(req),
          baseUpdatedAt,
        });
      } catch (err) {
        if (err instanceof TargetConflictError) {
          return reply.code(409).send({ error: err.message, segment: err.current });
        }
        if (err instanceof SegmentEditError) {
          return reply.code(400).send({ error: err.message });
        }
        if (err instanceof SegmentRepoError) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
    } finally {
      db.close();
    }
  });

  app.post<{
    Params: { name: string; segmentId: string };
    Body: { baseUpdatedAt?: unknown; nextBaseUpdatedAt?: unknown };
  }>('/api/projects/:name/segments/:segmentId/merge', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'edit');
    if (!opened) return reply;
    const { db } = opened;
    try {
      const id = Number(req.params.segmentId);
      if (!Number.isInteger(id) || !getSegment(db, id)) {
        return reply.code(404).send({ error: `no segment #${req.params.segmentId}` });
      }
      {
        const next = nextInParagraph(db, getSegment(db, id)!);
        const involved = next ? [id, next.id] : [id];
        if (refuseHeld(req, reply, opened, req.params.name, involved)) return reply;
      }
      const body = req.body ?? {};
      if (typeof body !== 'object' || Array.isArray(body)) {
        return reply.code(400).send({ error: 'the body must be a JSON object' });
      }
      const { baseUpdatedAt, nextBaseUpdatedAt } = body;
      for (const [key, value] of Object.entries({ baseUpdatedAt, nextBaseUpdatedAt })) {
        if (value !== undefined && typeof value !== 'string') {
          return reply.code(400).send({ error: `${key} must be a string` });
        }
      }
      try {
        return mergeSegmentWithNext(db, id, {
          actor: sessionActor(req),
          baseUpdatedAt: baseUpdatedAt as string | undefined,
          nextBaseUpdatedAt: nextBaseUpdatedAt as string | undefined,
        });
      } catch (err) {
        if (err instanceof TargetConflictError) {
          return reply.code(409).send({ error: err.message, segment: err.current });
        }
        if (err instanceof SegmentEditError) {
          return reply.code(400).send({ error: err.message });
        }
        if (err instanceof SegmentRepoError) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
    } finally {
      db.close();
    }
  });

  // --- memories: one `.ctm` each, the account's, attached to projects --

  /** One memory as the API shows it: its slug, never its path. */
  function memorySummary(slug: string, path: string) {
    // `peekTm`, not `openTm`: a list needs a name and a count, and an open
    // runs `integrity_check` (§10), 7.9 s at 500,000 units — on this thread,
    // for every memory, on every call (backlog #95).
    return { slug, ...peekTm(path) };
  }

  app.get('/api/tms', async (req) => {
    const tenant = ownTenant(req);
    if (!tenant) return [];
    return listTmSlugs(config.storageRoot, tenant).map((slug) =>
      memorySummary(slug, tmPath(config.storageRoot, tenant, slug)),
    );
  });

  // A memory is created empty from JSON `{ name }`, or from an upload: a
  // multipart `name` field, then one `.tmx` or `.sdltm` file, imported
  // into a new memory by that name — the CLI's `add-tm`, minus attaching.
  //
  // The upload streams to a server-named file under the account's root,
  // and the import is a job on a worker thread (backlog #16a): this
  // answers 202 with the job, and the client polls `/api/jobs/:id`, which
  // can also cancel it. The memory is built in a staging file and renamed
  // into place only once the import has completed, so a memory that
  // exists is a whole one, and a failed or cancelled import leaves
  // nothing — not a prefix, not a half-attached file.
  app.post<{ Body: { name?: unknown } }>('/api/tms', async (req, reply) => {
    const tenant = sessionTenant(req);
    const slugOf = (value: unknown): string | null => {
      if (typeof value !== 'string' || value === '') {
        void reply.code(400).send({ error: 'a memory name is required' });
        return null;
      }
      return value;
    };
    const claim = (slug: string): string | null => {
      let path: string;
      try {
        path = tmPath(config.storageRoot, tenant, slug);
      } catch (err) {
        if (err instanceof InvalidNameError) {
          void reply.code(400).send({ error: err.message });
          return null;
        }
        throw err;
      }
      if (existsSync(path)) {
        void reply.code(409).send({ error: `a memory named "${slug}" already exists` });
        return null;
      }
      mkdirSync(dirname(path), { recursive: true });
      return path;
    };

    if (!req.isMultipart()) {
      const slug = slugOf(req.body?.name);
      if (slug === null) return reply;
      const path = claim(slug);
      if (path === null) return reply;
      createTm(path, { name: slug, generator: TM_GENERATOR }).close();
      return reply.code(201).send({ ...memorySummary(slug, path), warnings: [] });
    }

    const part = await req.file({ limits: { fileSize: MAX_TM_UPLOAD_BYTES } });
    if (!part) {
      return reply.code(400).send({ error: 'a .tmx or .sdltm file part is required' });
    }
    const nameField = part.fields['name'];
    const slug = slugOf(
      nameField && !Array.isArray(nameField) && nameField.type === 'field'
        ? nameField.value
        : undefined,
    );
    if (slug === null) {
      part.file.resume();
      return reply;
    }
    const ext = extname(part.filename).toLowerCase();
    if (ext !== '.tmx' && ext !== '.sdltm') {
      part.file.resume();
      return reply
        .code(415)
        .send({ error: `unsupported memory format "${ext}" — expected .tmx or .sdltm` });
    }
    const path = claim(slug);
    if (path === null) {
      part.file.resume();
      return reply;
    }
    // One import at a time per tenant, and a ceiling on the whole server:
    // each is a thread and a connection. Checked again once the upload has
    // landed (below), which is what actually decides; this saves the wait.
    const busy = (): { code: number; error: string } | null =>
      jobs.runningFor(tenant.id, 'import') >= 1
        ? { code: 409, error: 'an import is already running — wait for it, or cancel it' }
        : jobs.running() >= MAX_RUNNING_JOBS
          ? {
              code: 503,
              error: 'the server is busy with other imports — try again shortly',
            }
          : null;
    const early = busy();
    if (early) {
      part.file.resume();
      return reply.code(early.code).send({ error: early.error });
    }

    const upload = uploadTempPath(config.storageRoot, tenant);
    const staging = `${upload}.ctm`;
    /** Everything this request has put on disk but the memory itself. */
    const discard = (): void => {
      for (const f of [upload, staging, `${staging}-wal`, `${staging}-shm`]) {
        rmSync(f, { force: true });
      }
    };
    mkdirSync(dirname(upload), { recursive: true });
    try {
      await pipeline(part.file, createWriteStream(upload));
      if (part.file.truncated) {
        discard();
        return reply.code(413).send({ error: 'the memory file is too large' });
      }
      const late = busy();
      if (late) {
        discard();
        return reply.code(late.code).send({ error: late.error });
      }
      createTm(staging, { name: slug, generator: TM_GENERATOR }).close();
    } catch (err) {
      discard();
      throw err;
    }

    const handle =
      ext === '.tmx'
        ? startJob('tm.importTmx', {
            tmPath: staging,
            sourcePath: upload,
            sourceName: part.filename,
          })
        : startJob('tm.importSdltm', { tmPath: staging, sourcePath: upload });
    const filename = part.filename;
    const job = jobs.start({
      tenantId: tenant.id,
      kind: 'import',
      tm: slug,
      handle,
      onSettled: (outcome) => {
        if ('failure' in outcome) {
          discard();
          const failure = outcome.failure;
          const known =
            failure instanceof JobError &&
            ['TmError', 'TmxError', 'SdltmError'].includes(failure.causeName);
          if (!known) app.log.error({ err: failure }, 'memory import failed');
          // A message may name the files the server keeps the upload in:
          // the client sees its own file's name, never a path (§2.5).
          return {
            state: 'failed',
            error: known
              ? failure.message.replaceAll(upload, filename).replaceAll(staging, slug)
              : 'the import failed',
          };
        }
        if (outcome.status === 'cancelled') {
          discard();
          return { state: 'cancelled' };
        }
        if (existsSync(path)) {
          // Made by someone else while this one ran.
          discard();
          return { state: 'failed', error: `a memory named "${slug}" already exists` };
        }
        renameSync(staging, path);
        rmSync(upload, { force: true });
        // The worker described the memory while it had it open: opening it
        // here would run `integrity_check` on this thread (seconds, at scale).
        const { warnings, summary } = outcome.value as {
          warnings: readonly string[];
          summary: TmSummary;
        };
        return { state: 'done', result: { slug, ...summary, warnings } };
      },
    });
    return reply.code(202).header('location', `/api/jobs/${job.id}`).send({ job });
  });

  // Stale work in a memory (smart-glossary-spec.md §6.2, backlog #122): the
  // units whose target uses an old or forbidden rendering of a glossary term.
  // A pass over every unit of the pair, so a job and not a request (§1.1): 202
  // with the job, and the client polls `/api/jobs/:id`, whose `result` is the
  // report. It reads the account's own memory and glossary, by slug, and writes
  // nothing. One at a time per account.
  const LANG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;
  app.post<{
    Params: { slug: string };
    Body: { glossary?: unknown; srcLang?: unknown; tgtLang?: unknown } | undefined;
  }>('/api/tms/:slug/stale-scan', async (req, reply) => {
    const tenant = ownTenant(req);
    // No tenant (a vendor) has no memories: the same 404 a missing one gets.
    if (!tenant)
      return reply.code(404).send({ error: `no memory named "${req.params.slug}"` });
    const { glossary, srcLang, tgtLang } = req.body ?? {};
    if (typeof glossary !== 'string') {
      return reply.code(400).send({ error: 'glossary must be a glossary name' });
    }
    if (
      typeof srcLang !== 'string' ||
      typeof tgtLang !== 'string' ||
      !LANG.test(srcLang) ||
      !LANG.test(tgtLang)
    ) {
      return reply
        .code(400)
        .send({ error: 'srcLang and tgtLang must be language codes, like en and de-DE' });
    }
    let tmFile: string;
    let glossaryFile: string;
    try {
      tmFile = tmPath(config.storageRoot, tenant, req.params.slug);
      glossaryFile = glossaryPath(config.storageRoot, tenant, glossary);
    } catch (err) {
      if (err instanceof InvalidNameError)
        return reply.code(400).send({ error: err.message });
      throw err;
    }
    if (!existsSync(tmFile)) {
      return reply.code(404).send({ error: `no memory named "${req.params.slug}"` });
    }
    if (!existsSync(glossaryFile)) {
      return reply.code(404).send({ error: `no glossary named "${glossary}"` });
    }
    if (jobs.runningFor(tenant.id, 'scan') >= 1) {
      return reply
        .code(409)
        .send({ error: 'a scan is already running — wait for it, or cancel it' });
    }
    if (jobs.running() >= MAX_RUNNING_JOBS) {
      return reply
        .code(503)
        .send({ error: 'the server is busy with other jobs — try again shortly' });
    }
    const handle = startJob('glossary.scanTm', {
      tmPath: tmFile,
      glossaryPath: glossaryFile,
      srcLang,
      tgtLang,
    });
    const job = jobs.start({
      tenantId: tenant.id,
      kind: 'scan',
      tm: req.params.slug,
      handle,
      onSettled: (outcome) => {
        if ('failure' in outcome) {
          // A message may name a file on this server: the client gets a fixed one (§2.5).
          app.log.error({ err: outcome.failure }, 'stale scan failed');
          return { state: 'failed', error: 'the scan failed' };
        }
        if (outcome.status === 'cancelled') return { state: 'cancelled' };
        return { state: 'done', result: outcome.value };
      },
    });
    return reply.code(202).header('location', `/api/jobs/${job.id}`).send({ job });
  });

  // The account's own jobs, running first: how a screen that was left
  // (or a tab that was reloaded) finds an import still going.
  app.get('/api/jobs', async (req) => {
    const tenant = ownTenant(req);
    return { jobs: tenant ? jobs.list(tenant.id) : [] };
  });

  // A bulk job, by the id the call that started it returned. The account's
  // own only: another's is "no such job", as another's project is.
  app.get<{ Params: { id: string } }>('/api/jobs/:id', async (req, reply) => {
    const tenant = ownTenant(req);
    const job = tenant ? jobs.get(tenant.id, req.params.id) : undefined;
    return job ?? reply.code(404).send({ error: 'no such job' });
  });

  // Asks a running job to stop. 202, because it stops when it reaches a
  // safe point (a batch, a phase) or its thread is ended: the client
  // polls until the state is no longer `running`. A finished job is
  // returned as it is.
  app.delete<{ Params: { id: string } }>('/api/jobs/:id', async (req, reply) => {
    const tenant = ownTenant(req);
    const job = tenant ? jobs.cancel(tenant.id, req.params.id) : undefined;
    if (!job) return reply.code(404).send({ error: 'no such job' });
    return reply.code(job.state === 'running' ? 202 : 200).send(job);
  });

  /** A project's attached memories as the API shows them: slugs, never paths. */
  function tmRefsView(req: FastifyRequest, db: ReturnType<typeof openProjectDb>) {
    return listTmRefs(db).map((ref) => ({
      id: ref.id,
      tm: tmSlugFor(req, ref.path),
      priority: ref.priority,
      writeTarget: ref.isWriteTarget,
      enabled: ref.enabled,
    }));
  }

  /** A tm_ref id from the URL that names one of this project's references. */
  function refIdOf(
    reply: FastifyReply,
    db: ReturnType<typeof openProjectDb>,
    raw: string,
  ): number | null {
    const id = Number(raw);
    if (!Number.isInteger(id) || !listTmRefs(db).some((r) => r.id === id)) {
      void reply.code(404).send({ error: `no attached memory #${raw}` });
      return null;
    }
    return id;
  }

  app.get<{ Params: { name: string } }>('/api/projects/:name/tms', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'manage');
    if (!opened) return reply;
    try {
      return { refs: tmRefsView(req, opened.db) };
    } finally {
      opened.db.close();
    }
  });

  // Attaches one of the account's memories after every one already there
  // (`addTmRef`), optionally as the write target.
  app.post<{ Params: { name: string }; Body: { tm?: unknown; writeTarget?: unknown } }>(
    '/api/projects/:name/tms',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db } = opened;
      try {
        const { tm, writeTarget } = req.body ?? {};
        if (typeof tm !== 'string') {
          return reply.code(400).send({ error: 'tm must be a memory name' });
        }
        if (writeTarget !== undefined && typeof writeTarget !== 'boolean') {
          return reply.code(400).send({ error: 'writeTarget must be a boolean' });
        }
        let path: string;
        try {
          path = tmPath(config.storageRoot, sessionTenant(req), tm);
        } catch (err) {
          if (err instanceof InvalidNameError) {
            return reply.code(400).send({ error: err.message });
          }
          throw err;
        }
        if (!existsSync(path)) {
          return reply.code(404).send({ error: `no memory named "${tm}"` });
        }
        if (listTmRefs(db).some((r) => r.path === path)) {
          return reply
            .code(409)
            .send({ error: `memory "${tm}" is already attached to this project` });
        }
        addTmRef(db, {
          path,
          priority: nextTmPriority(db),
          isWriteTarget: writeTarget ?? false,
          actor: sessionActor(req),
        });
        return reply.code(201).send({ refs: tmRefsView(req, db) });
      } finally {
        db.close();
      }
    },
  );

  // The consultation order, first consulted first: every attached
  // memory's ref id exactly once (`reorderTmRefs`).
  app.put<{ Params: { name: string }; Body: { order?: unknown } }>(
    '/api/projects/:name/tms',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db } = opened;
      try {
        const { order } = req.body ?? {};
        if (!Array.isArray(order) || !order.every((id) => Number.isInteger(id))) {
          return reply.code(400).send({ error: 'order must be a list of ref ids' });
        }
        try {
          reorderTmRefs(db, order as number[], { actor: sessionActor(req) });
        } catch (err) {
          if (err instanceof TmRefError) {
            return reply.code(400).send({ error: err.message });
          }
          throw err;
        }
        return { refs: tmRefsView(req, db) };
      } finally {
        db.close();
      }
    },
  );

  app.post<{ Params: { name: string; refId: string } }>(
    '/api/projects/:name/tms/:refId/write-target',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db } = opened;
      try {
        const id = refIdOf(reply, db, req.params.refId);
        if (id === null) return reply;
        setWriteTarget(db, id, { actor: sessionActor(req) });
        return { refs: tmRefsView(req, db) };
      } finally {
        db.close();
      }
    },
  );

  // Detaching leaves the memory itself alone: it may serve other projects.
  app.delete<{ Params: { name: string; refId: string } }>(
    '/api/projects/:name/tms/:refId',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db } = opened;
      try {
        const id = refIdOf(reply, db, req.params.refId);
        if (id === null) return reply;
        removeTmRef(db, id, { actor: sessionActor(req) });
        return { refs: tmRefsView(req, db) };
      } finally {
        db.close();
      }
    },
  );

  // The exact matcher over the whole project (v1-spec.md §6.1), exactly
  // the CLI's `pretranslate`: one `project.pretranslate` in the project's
  // log, its counts the answer.
  app.post<{ Params: { name: string } }>(
    '/api/projects/:name/pretranslate',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      try {
        return pretranslate(opened.db, { actor: sessionActor(req) });
      } finally {
        opened.db.close();
      }
    },
  );

  // The project's pre-translate fuzzy threshold (v1-spec.md §6.1a, 2; issue
  // #139): what a run writes into a segment from. A person with `read` may
  // see it; changing it is `manage`, as pre-translate itself is.
  const fuzzySettingView = (db: Parameters<typeof getFuzzyThreshold>[0]) => ({
    threshold: getFuzzyThreshold(db),
    default: DEFAULT_FUZZY_THRESHOLD,
    min: FUZZY_FLOOR,
    max: FUZZY_MAX_SCORE,
  });

  app.get<{ Params: { name: string } }>(
    '/api/projects/:name/fuzzy-threshold',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'read');
      if (!opened) return reply;
      try {
        return fuzzySettingView(opened.db);
      } finally {
        opened.db.close();
      }
    },
  );

  // `{ threshold }`: a score from 50 to 99, `null` for off, `"default"` to
  // go back to the default.
  app.put<{ Params: { name: string }; Body: { threshold?: unknown } }>(
    '/api/projects/:name/fuzzy-threshold',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      try {
        const choice = req.body?.threshold;
        if (choice !== null && choice !== 'default' && !isFuzzyThreshold(choice)) {
          return reply.code(400).send({ error: FUZZY_THRESHOLD_MESSAGE });
        }
        setFuzzyThreshold(opened.db, choice, sessionActor(req));
        return fuzzySettingView(opened.db);
      } finally {
        opened.db.close();
      }
    },
  );

  // The portal client a project is work for (backlog #130, issue #156): a number the owner
  // sets, `{ clientId }` a positive whole number or `null` for none. Never checked against
  // the portal's own file; what reads it treats a client nobody has a pool for as
  // unrestricted.
  const portalClientView = (db: Parameters<typeof getPortalClient>[0]) => ({
    clientId: getPortalClient(db),
  });
  app.get<{ Params: { name: string } }>(
    '/api/projects/:name/portal-client',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      try {
        return portalClientView(opened.db);
      } finally {
        opened.db.close();
      }
    },
  );
  app.put<{ Params: { name: string }; Body: { clientId?: unknown } | undefined }>(
    '/api/projects/:name/portal-client',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      try {
        const clientId = req.body?.clientId;
        if (
          clientId !== null &&
          (!Number.isSafeInteger(clientId) || (clientId as number) < 1)
        ) {
          return reply.code(400).send({
            error: 'clientId must be a positive whole number, or null for none',
          });
        }
        setPortalClient(opened.db, clientId as number | null, sessionActor(req));
        return portalClientView(opened.db);
      } finally {
        opened.db.close();
      }
    },
  );

  // --- draft engine consent and the gate (backlog #133, translation-engine-spec.md) ---
  registerEngineRoutes(app, {
    platform,
    storageRoot: config.storageRoot,
    // consent is an admin's (D5); the project-level override stays a pm's
    tenant: (req) => tenantFor(req, 'consent'),
    sessionActor,
    openProject,
  });
  const adapterFor = options.draftAdapterFor ?? defaultAdapterFor(config);
  registerDraftRoutes(app, {
    platform,
    config,
    jobs,
    tenant: ownTenant,
    sessionActor,
    openProject,
    adapterFor,
  });
  registerSuggestionRoutes(app, {
    platform,
    sessionActor,
    openProject,
    adapterFor,
    refuseHeld,
  });
  registerConcordanceRoutes(app, { openProject, sessionActor });
  registerReferenceFileRoutes(app, {
    openProject,
    sessionActor,
    // null for a vendor, who is never "the owner" of a project they were granted into
    tenantId: (req) => ownTenant(req)?.id ?? null,
  });
  registerConnectorRoutes(app, {
    platform,
    config,
    account: sessionAccount,
    tenant: ownTenant,
    sessionActor,
  });
  registerConnectorOauthRoutes(app, {
    platform,
    config,
    mcpPath: MCP_PATH,
    account: sessionAccount,
    tenant: ownTenant,
    sessionActor,
  });
  registerQaModeRoutes(app, {
    jobs,
    openProject,
    sessionActor,
    tenantId: (req) => sessionTenant(req).id,
  });
  registerReplaceRoutes(app, {
    jobs,
    openProject,
    sessionActor,
    tenantId: (req) => sessionTenant(req).id,
    ...(options.replaceLimitsMs ? { limitsMs: options.replaceLimitsMs } : {}),
  });

  // --- glossaries (smart-glossary-spec.md §5a.1; backlog #43a) --------

  app.get('/api/glossaries', async (req) => {
    const tenant = ownTenant(req);
    return tenant
      ? listGlossarySlugs(config.storageRoot, tenant).map((slug) => ({ slug }))
      : [];
  });

  // A glossary is created empty from JSON `{ name }`, the name its slug.
  // It carries no language pair: its variants do (§3.3).
  app.post<{ Body: { name?: unknown } }>('/api/glossaries', async (req, reply) => {
    const tenant = sessionTenant(req);
    const slug = req.body?.name;
    if (typeof slug !== 'string' || slug === '') {
      return reply.code(400).send({ error: 'a glossary name is required' });
    }
    let path: string;
    try {
      path = glossaryPath(config.storageRoot, tenant, slug);
    } catch (err) {
      if (err instanceof InvalidNameError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
    if (existsSync(path)) {
      return reply.code(409).send({ error: `a glossary named "${slug}" already exists` });
    }
    mkdirSync(dirname(path), { recursive: true });
    createGlossary(path, { name: slug, generator: GLOSSARY_GENERATOR }).close();
    return reply.code(201).send({ slug });
  });

  // A glossary CSV into an existing glossary (Epic 16 slice S3, issue #356):
  // JSON `{ csv, srcLang }`, because a file is a body and never a path. The file is
  // read whole first and refused with every bad line; it is written all or nothing,
  // by the actor of the session, through the one rendering write the editor uses.
  app.post<{
    Params: { name: string };
    Body: { csv?: unknown; srcLang?: unknown } | undefined;
  }>('/api/glossaries/:name/import', async (req, reply) => {
    const tenant = ownTenant(req);
    // No tenant (a vendor) has no glossaries: the 404 a missing one gets.
    if (!tenant)
      return reply.code(404).send({ error: `no glossary named "${req.params.name}"` });
    const { csv, srcLang } = req.body ?? {};
    let file: string;
    try {
      file = glossaryPath(config.storageRoot, tenant, req.params.name);
    } catch (err) {
      if (err instanceof InvalidNameError)
        return reply.code(400).send({ error: err.message });
      throw err;
    }
    if (!existsSync(file)) {
      return reply.code(404).send({ error: `no glossary named "${req.params.name}"` });
    }
    if (typeof csv !== 'string' || typeof srcLang !== 'string') {
      return reply.code(400).send({ error: 'csv and srcLang are required, as text' });
    }
    const parsed = parseGlossaryCsv(csv, srcLang);
    if (parsed.refusals.length > 0) {
      return reply.code(422).send({
        error: `the file has ${parsed.refusals.length} problem${parsed.refusals.length === 1 ? '' : 's'}; nothing was imported`,
        refusals: parsed.refusals,
      });
    }
    const glossary = openGlossary(file);
    try {
      return importGlossaryRows(glossary, parsed.rows, {
        srcLang,
        actor: sessionActor(req),
      });
    } catch (err) {
      if (err instanceof GlossaryImportError) {
        return reply.code(422).send({
          error: `${err.message}; nothing was imported`,
          refusals: [{ line: err.line, message: err.message }],
        });
      }
      throw err;
    } finally {
      glossary.close();
    }
  });

  // The same import from a TBX file of the subset `core/glossary/tbx.ts` reads (issue #336).
  // Not conformance to ISO 30042, which has not been read here: the reply says the dialect.
  app.post<{
    Params: { name: string };
    Body: { tbx?: unknown; srcLang?: unknown } | undefined;
  }>('/api/glossaries/:name/import-tbx', async (req, reply) => {
    const tenant = ownTenant(req);
    if (!tenant)
      return reply.code(404).send({ error: `no glossary named "${req.params.name}"` });
    const { tbx, srcLang } = req.body ?? {};
    let file: string;
    try {
      file = glossaryPath(config.storageRoot, tenant, req.params.name);
    } catch (err) {
      if (err instanceof InvalidNameError)
        return reply.code(400).send({ error: err.message });
      throw err;
    }
    if (!existsSync(file)) {
      return reply.code(404).send({ error: `no glossary named "${req.params.name}"` });
    }
    if (typeof tbx !== 'string' || typeof srcLang !== 'string') {
      return reply.code(400).send({ error: 'tbx and srcLang are required, as text' });
    }
    const parsed = parseTbx(tbx, srcLang);
    if (parsed.refusals.length > 0) {
      return reply.code(422).send({
        error: `the file has ${parsed.refusals.length} problem${parsed.refusals.length === 1 ? '' : 's'}; nothing was imported`,
        dialect: 'the TBX subset of core/glossary/tbx.ts, not ISO 30042 conformance',
        refusals: parsed.refusals,
      });
    }
    const glossary = openGlossary(file);
    try {
      return importGlossaryRows(glossary, parsed.rows, {
        srcLang,
        actor: sessionActor(req),
      });
    } catch (err) {
      if (err instanceof GlossaryImportError) {
        return reply.code(422).send({
          error: `${err.message}; nothing was imported`,
          refusals: [{ line: err.line, message: err.message }],
        });
      }
      throw err;
    } finally {
      glossary.close();
    }
  });

  /** A project's attached glossaries as the API shows them: slugs, never paths. */
  function glossaryRefsView(req: FastifyRequest, db: ReturnType<typeof openProjectDb>) {
    return listGlossaryRefs(db).map((ref) => ({
      id: ref.id,
      glossary: glossarySlugFor(req, ref.path),
      priority: ref.priority,
      writeTarget: ref.isWriteTarget,
      enabled: ref.enabled,
    }));
  }

  app.get<{ Params: { name: string } }>(
    '/api/projects/:name/glossaries',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      try {
        return { refs: glossaryRefsView(req, opened.db) };
      } finally {
        opened.db.close();
      }
    },
  );

  // What a project consults, for someone who may edit it but does not own it
  // (backlog #124, vendor-spec.md): memories and glossaries in consultation
  // order with only their write-target and on/off flags. No slug, id or path,
  // because an owner's names often carry a client's name; the names are never
  // sent rather than hidden by the client. `read`, so any grant reaches it.
  app.get<{ Params: { name: string } }>(
    '/api/projects/:name/resources',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'read');
      if (!opened) return reply;
      try {
        const anonymous = (
          refs: ReadonlyArray<{
            id: number;
            priority: number;
            isWriteTarget: boolean;
            enabled: boolean;
          }>,
        ) =>
          [...refs]
            .sort((a, b) => a.priority - b.priority || a.id - b.id)
            .map((ref) => ({ writeTarget: ref.isWriteTarget, enabled: ref.enabled }));
        return {
          memories: anonymous(listTmRefs(opened.db)),
          glossaries: anonymous(listGlossaryRefs(opened.db)),
        };
      } finally {
        opened.db.close();
      }
    },
  );

  // Attaches one of the account's glossaries after every one already
  // there, optionally as the write target (`addGlossaryRef`).
  app.post<{
    Params: { name: string };
    Body: { glossary?: unknown; writeTarget?: unknown };
  }>('/api/projects/:name/glossaries', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'manage');
    if (!opened) return reply;
    const { db } = opened;
    try {
      const { glossary, writeTarget } = req.body ?? {};
      if (typeof glossary !== 'string') {
        return reply.code(400).send({ error: 'glossary must be a glossary name' });
      }
      if (writeTarget !== undefined && typeof writeTarget !== 'boolean') {
        return reply.code(400).send({ error: 'writeTarget must be a boolean' });
      }
      let path: string;
      try {
        path = glossaryPath(config.storageRoot, sessionTenant(req), glossary);
      } catch (err) {
        if (err instanceof InvalidNameError) {
          return reply.code(400).send({ error: err.message });
        }
        throw err;
      }
      if (!existsSync(path)) {
        return reply.code(404).send({ error: `no glossary named "${glossary}"` });
      }
      if (listGlossaryRefs(db).some((r) => r.path === path)) {
        return reply
          .code(409)
          .send({ error: `glossary "${glossary}" is already attached to this project` });
      }
      addGlossaryRef(db, {
        path,
        priority: nextGlossaryPriority(db),
        isWriteTarget: writeTarget ?? false,
        actor: sessionActor(req),
      });
      return reply.code(201).send({ refs: glossaryRefsView(req, db) });
    } finally {
      db.close();
    }
  });

  app.post<{ Params: { name: string; refId: string } }>(
    '/api/projects/:name/glossaries/:refId/write-target',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db } = opened;
      try {
        const id = Number(req.params.refId);
        if (!Number.isInteger(id) || !listGlossaryRefs(db).some((r) => r.id === id)) {
          return reply
            .code(404)
            .send({ error: `no attached glossary #${req.params.refId}` });
        }
        setGlossaryWriteTarget(db, id, { actor: sessionActor(req) });
        return { refs: glossaryRefsView(req, db) };
      } finally {
        db.close();
      }
    },
  );

  // --- the glossary session over one file (§5, §5a.1) ------------------
  //
  // Held in this process only, keyed by account, project and file: a
  // restart loses undecided work, deliberately (§5a.1).
  const glossarySessions = new Map<string, HeldSession>();
  const SESSION_URL = '/api/projects/:name/files/:fileId/glossary/session';

  /** The path of the glossary a commit writes into, if there is one on disk. */
  function glossaryWriteTargetPath(db: ReturnType<typeof openProjectDb>): string | null {
    const ref = listGlossaryRefs(db).find((r) => r.isWriteTarget && r.enabled);
    return ref && existsSync(ref.path) ? ref.path : null;
  }

  // Segments whose target lacks the write-target glossary's preferred
  // rendering, or uses a forbidden one (§6, §6.1; backlog #43c). Computed
  // on request from the stored targets, never stored. With no write target
  // there is nothing to compare against: an empty list and `glossary: null`.
  app.get<{ Params: { name: string; fileId: string } }>(
    '/api/projects/:name/files/:fileId/glossary/mismatches',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db, project } = opened;
      let target: ReturnType<typeof openGlossary> | null = null;
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || !getFileSummary(db, fileId)) {
          return reply.code(404).send({ error: `no file #${req.params.fileId}` });
        }
        const targetPath = glossaryWriteTargetPath(db);
        if (targetPath === null) return { glossary: null, mismatches: [] };
        target = openGlossary(targetPath);
        const langs = { srcLang: project.srcLang, tgtLang: project.tgtLang };
        return {
          glossary: glossarySlugFor(req, targetPath),
          mismatches: findMismatches(
            listTermEntries(target, langs),
            listSegments(db, fileId),
            langs,
          ),
        };
      } finally {
        target?.close();
        db.close();
      }
    },
  );

  /** Who is named in a decision: the label if there is one, else the formatted actor (as the session's commit does). */
  const decidedBy = (req: FastifyRequest): string => {
    const actor = sessionActor(req);
    return actor.label ?? formatActor(actor.actor);
  };

  // Records a mismatch row as a segment exception (§6; backlog #110): the
  // translator used an acceptable alternative here and says so. The row is named
  // by its segment and term and recomputed, never trusted from the client, so
  // only a real `missing_preferred` mismatch that names the alternative used can
  // be recorded. It never moves the preference.
  app.post<{
    Params: { name: string; fileId: string };
    Body: { segmentId?: unknown; termId?: unknown } | undefined;
  }>('/api/projects/:name/files/:fileId/glossary/exceptions', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'manage');
    if (!opened) return reply;
    const { db, project } = opened;
    const { segmentId, termId } = req.body ?? {};
    if (!Number.isInteger(segmentId) || !Number.isInteger(termId)) {
      db.close();
      return reply.code(400).send({ error: 'segmentId and termId must be integers' });
    }
    let target: ReturnType<typeof openGlossary> | null = null;
    try {
      const fileId = Number(req.params.fileId);
      if (!Number.isInteger(fileId) || !getFileSummary(db, fileId)) {
        return reply.code(404).send({ error: `no file #${req.params.fileId}` });
      }
      const targetPath = glossaryWriteTargetPath(db);
      if (targetPath === null) {
        return reply
          .code(409)
          .send({ error: 'this project has no glossary to record into' });
      }
      target = openGlossary(targetPath);
      const langs = { srcLang: project.srcLang, tgtLang: project.tgtLang };
      const row = findMismatches(
        listTermEntries(target, langs),
        listSegments(db, fileId),
        langs,
      ).find((m) => m.segmentId === segmentId && m.termId === termId);
      if (!row || row.kind !== 'missing_preferred' || row.found === null) {
        return reply.code(409).send({
          error: 'that segment does not use an acceptable alternative of this term',
        });
      }
      try {
        recordSegmentException(target, {
          termId: row.termId,
          lang: project.tgtLang,
          chosen: row.found,
          sourceProject: req.params.name,
          sourceSegment: row.ord,
          decidedBy: decidedBy(req),
        });
      } catch (err) {
        if (err instanceof TermError) return reply.code(409).send({ error: err.message });
        throw err;
      }
      return { ok: true };
    } finally {
      target?.close();
      db.close();
    }
  });

  // One term typed or selected in the editor (backlog #129, issue #151): its source form
  // and a rendering, written into the project's write-target glossary as a `custom`
  // decision. The pair is the project's, never the client's; a project with no glossary
  // to record into is a 409, as for an exception.
  app.post<{
    Params: { name: string };
    Body: { source?: unknown; target?: unknown } | undefined;
  }>('/api/projects/:name/glossary/terms', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'manage');
    if (!opened) return reply;
    const { db, project } = opened;
    let target: ReturnType<typeof openGlossary> | null = null;
    try {
      const { source, target: rendering } = req.body ?? {};
      if (typeof source !== 'string' || typeof rendering !== 'string') {
        return reply.code(400).send({ error: 'source and target must be text' });
      }
      if (source.trim() === '' || rendering.trim() === '') {
        return reply
          .code(400)
          .send({ error: 'a term needs a source form and a rendering' });
      }
      const targetPath = glossaryWriteTargetPath(db);
      if (targetPath === null) {
        return reply
          .code(409)
          .send({ error: 'this project has no glossary to record into' });
      }
      target = openGlossary(targetPath);
      try {
        const added = addTermFromText(target, {
          srcLang: project.srcLang,
          tgtLang: project.tgtLang,
          source,
          target: rendering,
          actor: sessionActor(req),
          sourceProject: req.params.name,
        });
        return reply.code(added.created ? 201 : 200).send(added);
      } catch (err) {
        if (err instanceof TermError) return reply.code(409).send({ error: err.message });
        throw err;
      }
    } finally {
      target?.close();
      db.close();
    }
  });

  // The alternatives recorded often enough to propose making them preferred, and
  // the one write that accepts one (a ruling, `override`). Derived from the log on
  // each request; nothing about a proposal is stored.
  app.get<{ Params: { name: string } }>(
    '/api/projects/:name/glossary/proposals',
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db, project } = opened;
      let target: ReturnType<typeof openGlossary> | null = null;
      try {
        const targetPath = glossaryWriteTargetPath(db);
        if (targetPath === null) return { glossary: null, proposals: [] };
        target = openGlossary(targetPath);
        const proposals = listExceptionProposals(target)
          .filter((p) => primarySubtag(p.lang) === primarySubtag(project.tgtLang))
          .map((p) => ({
            ...p,
            term:
              listVariants(target!, p.termId).find(
                (v) =>
                  primarySubtag(v.lang) === primarySubtag(project.srcLang) &&
                  !v.forbidden,
              )?.text ?? null,
          }));
        return {
          glossary: glossarySlugFor(req, targetPath),
          proposals,
        };
      } finally {
        target?.close();
        db.close();
      }
    },
  );

  app.post<{
    Params: { name: string };
    Body: { termId?: unknown; lang?: unknown; chosen?: unknown } | undefined;
  }>('/api/projects/:name/glossary/proposals/accept', async (req, reply) => {
    const opened = openProject(req, reply, req.params.name, 'manage');
    if (!opened) return reply;
    const { db } = opened;
    const { termId, lang, chosen } = req.body ?? {};
    if (
      !Number.isInteger(termId) ||
      typeof lang !== 'string' ||
      typeof chosen !== 'string'
    ) {
      db.close();
      return reply.code(400).send({ error: 'termId, lang and chosen are required' });
    }
    let target: ReturnType<typeof openGlossary> | null = null;
    try {
      const targetPath = glossaryWriteTargetPath(db);
      if (targetPath === null) {
        return reply
          .code(409)
          .send({ error: 'this project has no glossary to write into' });
      }
      target = openGlossary(targetPath);
      try {
        acceptExceptionProposal(target, {
          termId: termId as number,
          lang,
          chosen,
          decidedBy: decidedBy(req),
        });
      } catch (err) {
        if (err instanceof TermError) return reply.code(409).send({ error: err.message });
        throw err;
      }
      return { ok: true };
    } finally {
      target?.close();
      db.close();
    }
  });

  const heldFor = (req: FastifyRequest, name: string, fileId: string) =>
    glossarySessions.get(sessionKey(sessionTenant(req).id, name, Number(fileId)));

  app.post<{ Params: { name: string; fileId: string } }>(
    SESSION_URL,
    async (req, reply) => {
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db, project } = opened;
      let target: ReturnType<typeof openGlossary> | null = null;
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || !getFileSummary(db, fileId)) {
          return reply.code(404).send({ error: `no file #${req.params.fileId}` });
        }
        const targetPath = glossaryWriteTargetPath(db);
        target = targetPath === null ? null : openGlossary(targetPath);
        let held: HeldSession;
        try {
          held = startGlossarySession(
            fileId,
            listSegments(db, fileId),
            { srcLang: project.srcLang, tgtLang: project.tgtLang },
            target,
          );
        } catch (err) {
          if (err instanceof UnsupportedGlossaryLanguage) {
            return reply.code(422).send({ error: err.message });
          }
          throw err;
        }
        const key = sessionKey(sessionTenant(req).id, req.params.name, fileId);
        const replaced = glossarySessions.has(key);
        glossarySessions.set(key, held);
        return reply.code(201).send({ replaced, session: sessionView(held) });
      } finally {
        target?.close();
        db.close();
      }
    },
  );

  app.get<{ Params: { name: string; fileId: string } }>(
    SESSION_URL,
    async (req, reply) => {
      const held = heldFor(req, req.params.name, req.params.fileId);
      if (!held)
        return reply.code(404).send({ error: 'no glossary session for this file' });
      return { session: sessionView(held) };
    },
  );

  // Each transition is the `GlossarySession` method of the same name; a
  // client names a flag by its key, never by position (§5a.1).
  function transition(
    action: string,
    apply: (held: HeldSession, body: Record<string, unknown>) => void,
  ): void {
    app.post<{
      Params: { name: string; fileId: string };
      Body: Record<string, unknown> | undefined;
    }>(`${SESSION_URL}/${action}`, async (req, reply) => {
      const held = heldFor(req, req.params.name, req.params.fileId);
      if (!held)
        return reply.code(404).send({ error: 'no glossary session for this file' });
      try {
        apply(held, req.body ?? {});
      } catch (err) {
        if (err instanceof GlossarySessionError) {
          return reply.code(400).send({ error: err.message });
        }
        throw err;
      }
      return { session: sessionView(held) };
    });
  }

  const text = (body: Record<string, unknown>, field: string): string => {
    const value = body[field];
    if (typeof value !== 'string') {
      throw new GlossarySessionError(`${field} must be a string`);
    }
    return value;
  };

  transition('choose', (h, b) => h.session.choose(text(b, 'key'), text(b, 'rendering')));
  transition('propose', (h, b) => {
    const edit = text(b, 'edit');
    if (edit !== 'override' && edit !== 'deprecate') {
      throw new GlossarySessionError('edit must be "override" or "deprecate"');
    }
    h.session.proposeEdit(text(b, 'key'), edit, text(b, 'rendering'));
  });
  transition('skip', (h, b) => h.session.skip(text(b, 'key')));
  transition('reopen', (h, b) => h.session.reopen(text(b, 'key')));

  // The one write: every decided or proposed flag into the project's
  // write-target glossary, in one transaction. A project without one
  // refuses, and the session stays open with every decision in it.
  app.post<{ Params: { name: string; fileId: string } }>(
    `${SESSION_URL}/commit`,
    async (req, reply) => {
      const held = heldFor(req, req.params.name, req.params.fileId);
      if (!held)
        return reply.code(404).send({ error: 'no glossary session for this file' });
      const opened = openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      const { db } = opened;
      try {
        const targetPath = glossaryWriteTargetPath(db);
        if (targetPath === null) {
          return reply.code(409).send({
            error: 'this project has no glossary write target: attach one to commit into',
          });
        }
        const target = openGlossary(targetPath);
        let written: number;
        try {
          written = commitGlossarySession(target, held.session, {
            actor: sessionActor(req),
            sourceProject: req.params.name,
          });
        } catch (err) {
          if (err instanceof GlossarySessionError || err instanceof TermError) {
            return reply.code(409).send({ error: err.message });
          }
          throw err;
        } finally {
          target.close();
        }
        glossarySessions.delete(
          sessionKey(sessionTenant(req).id, req.params.name, held.fileId),
        );
        return { written, session: sessionView(held) };
      } finally {
        db.close();
      }
    },
  );

  app.delete<{ Params: { name: string; fileId: string } }>(
    SESSION_URL,
    async (req, reply) => {
      const held = heldFor(req, req.params.name, req.params.fileId);
      if (!held)
        return reply.code(404).send({ error: 'no glossary session for this file' });
      held.session.discard();
      glossarySessions.delete(
        sessionKey(sessionTenant(req).id, req.params.name, held.fileId),
      );
      return { session: sessionView(held) };
    },
  );

  // --- assignments (vendor-spec.md §4, §6; backlog #48) ---------------
  registerAssignmentRoutes(app, {
    storageRoot: config.storageRoot,
    platform,
    account: sessionAccount,
    tenant: sessionTenant,
    ownTenant,
    sessionActor,
    // A pm makes offers too, so the estimate route is not an admin route: only its price is.
    seesMargins: (req) =>
      req.membership !== null && tenantRoleAllows(req.membership.role, 'margins'),
    ...(options.webhooks?.now ? { now: options.webhooks.now } : {}),
  });

  // --- the revision error score's weights and pass mark (issue #449) -------
  // One policy for every vendor of the tenant: any staff member reads it (the score is on
  // the roster screen a pm uses), only an admin sets it (`scoring`). A vendor reads the
  // defaults an empty roster gives and may set nothing. Each change is logged in the roster.
  app.get('/api/error-scoring', async (req) => {
    const tenant = tenantFor(req, 'work');
    const roster = tenant ? openRoster(config.storageRoot, tenant) : null;
    try {
      return {
        scoring: roster
          ? getErrorScoring(roster)
          : { weights: DEFAULT_ERROR_WEIGHTS, passMark: null },
      };
    } finally {
      roster?.close();
    }
  });

  app.put<{ Body: { weights?: unknown; passMark?: unknown } | undefined }>(
    '/api/error-scoring',
    async (req, reply) => {
      const tenant = tenantFor(req, 'scoring');
      if (!tenant) {
        return reply
          .code(403)
          .send({ error: 'only a tenant’s admin sets its error scoring' });
      }
      const { weights, passMark } = req.body ?? {};
      const w = weights as Record<string, unknown> | null | undefined;
      if (
        typeof w !== 'object' ||
        w === null ||
        Array.isArray(w) ||
        !ERROR_SEVERITIES.every((sev) => typeof w[sev] === 'number')
      ) {
        return reply
          .code(400)
          .send({ error: 'weights must give a number for minor, major and critical' });
      }
      if (passMark !== null && typeof passMark !== 'number') {
        return reply.code(400).send({ error: 'passMark must be a number or null' });
      }
      const roster = openOrCreateRoster(config.storageRoot, tenant);
      try {
        const scoring = setErrorScoring(roster, {
          weights: {
            minor: w.minor as number,
            major: w.major as number,
            critical: w.critical as number,
          },
          passMark,
          actor: sessionActor(req),
        });
        return { scoring };
      } catch (err) {
        if (err instanceof VendorError)
          return reply.code(400).send({ error: err.message });
        throw err;
      } finally {
        roster.close();
      }
    },
  );

  // --- signed webhooks for the vendor events (backlog #125) ---------------
  // The queue is in each tenant's roster, written with the event it reports; this
  // drains it. A route that moves an assignment nudges its roster's tenant.
  const webhookOptions = options.webhooks ?? {};
  const dispatcher = new WebhookDispatcher({
    storageRoot: config.storageRoot,
    platform,
    send: webhookOptions.send ?? defaultWebhookSender(config.webhookPorts),
    ...(webhookOptions.tickMs !== undefined ? { tickMs: webhookOptions.tickMs } : {}),
    ...(webhookOptions.now ? { now: webhookOptions.now } : {}),
    onError: (err) => app.log.error({ err }, 'a webhook pass failed'),
  });
  app.addHook('onClose', async () => {
    await dispatcher.stop();
  });
  app.addHook('onResponse', async (req, reply) => {
    if (req.method === 'GET' || reply.statusCode >= 400) return;
    if (!req.url.startsWith('/api/assignments')) return;
    const asked = (req.query as { tenant?: unknown } | undefined)?.tenant;
    const named =
      typeof asked === 'string' && /^[1-9]\d{0,14}$/.test(asked) ? Number(asked) : null;
    // A vendor names the roster's tenant; staff move their own. An account with neither
    // moved nothing.
    const target = named ?? ownTenant(req)?.id ?? null;
    if (target !== null) dispatcher.nudge(target);
  });
  registerWebhookRoutes(app, {
    storageRoot: config.storageRoot,
    platform,
    tenant: (req) => tenantFor(req, 'webhooks'),
    sessionActor,
    dispatcher,
    ...(webhookOptions.resolve ? { resolve: webhookOptions.resolve } : {}),
    ...(webhookOptions.isPublic ? { isPublic: webhookOptions.isPublic } : {}),
    ...(config.webhookPorts ? { allowedPorts: config.webhookPorts } : {}),
  });
  dispatcher.start();

  // --- sign in with Microsoft 365 or Google (backlog #214, #317, sso-spec.md) -------
  // First, because the invitation routes accept by a provider through the same steps.
  const ssoFlow = registerSsoRoutes(app, {
    platform,
    config,
    http: options.sso?.http ?? createSsoHttp(),
    now: options.sso?.now ?? (() => new Date()),
    account: sessionAccount,
    auditActor,
    loginGate: LOGIN_GATE,
    publicAccount,
  });

  // --- a tenant invites a vendor (backlog #111) -------------------------
  registerInvitationRoutes(app, {
    storageRoot: config.storageRoot,
    platform,
    account: sessionAccount,
    tenant: ownTenant,
    sessionActor,
    loginGate: LOGIN_GATE,
    sso: ssoFlow,
  });

  // --- what the tenant's draft runs spent (issue #150) ---------------------
  registerAiSpendRoutes(app, {
    storageRoot: config.storageRoot,
    tenant: (req) => tenantFor(req, 'consent'),
    sessionActor,
  });

  // --- the client's price and the margin report (issue #154) --------------
  registerMarginRoutes(app, {
    storageRoot: config.storageRoot,
    tenant: (req) => tenantFor(req, 'margins'),
    sessionActor,
  });

  // --- a tenant's own slice of the platform log (backlog #211) -------------
  registerTenantAuditRoutes(app, {
    platform,
    tenant: (req) => tenantFor(req, 'audit'),
  });

  // --- a tenant's staff (backlog #206, tenant-spec.md D5) ----------------
  registerStaffRoutes(app, {
    platform,
    account: sessionAccount,
    tenant: (req) => tenantFor(req, 'staff'),
    sessionActor,
    sso: ssoFlow,
  });

  return app;
}
