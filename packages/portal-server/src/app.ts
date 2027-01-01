/**
 * Fastify app wiring (portal-v0-spec.md).
 *
 * Two API surfaces sharing one `portal.sqlite`:
 *  - `/api/client/*` — bearer `client.access_token`, scoped to that
 *    client's own orders (§7).
 *  - `/api/admin/*`  — bearer admin session token from `POST
 *    /api/admin/login` (email + password against `admin_user`), sees
 *    everything.
 * Static files under `public/` serve the minimal v0 UI for both.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import multipart from '@fastify/multipart';
import staticPlugin from '@fastify/static';
import {
  createAdminSession,
  createClient,
  createOrder,
  deleteAdminSession,
  getAdminUserByEmail,
  getAdminUserBySessionToken,
  ContactTakenError,
  createContact,
  getClient,
  getDefaultRushPercent,
  getClientByContactSession,
  issueContactSigninLink,
  LinkSwitchError,
  setClientLinkEnabled,
  listContacts,
  setContactDisabled,
  getClientByToken,
  analyseOrderAgainstMemory,
  ClientResourceError,
  clientExportFilename,
  exportClientResource,
  getClientResource,
  listClientResources,
  recordClientExport,
  getDeliveredFile,
  getOrder,
  getOrderBandWords,
  getOrderMemoryAnalysis,
  getSourceFile,
  insertDeliveredFile,
  insertSourceFile,
  listClients,
  listDeliveredFiles,
  listOrderEvents,
  listOrders,
  listOrdersForClient,
  listClientRates,
  listRates,
  listRatesForClient,
  removeClientRate,
  listSourceFiles,
  openPortalDb,
  settlePortalCurrency,
  recordFailedAdminLogin,
  recordFileDownload,
  setClientRate,
  setRate,
  setStatus,
  RUSH_PERCENT_MESSAGE,
  setDefaultRushPercent,
  setOrderDue,
  setWordCountAndPrice,
  suggestedFileWordCount,
  sumSourceWordCounts,
  type AdminUser,
  type Client,
  type OrderEvent,
  type BandUpload,
  type SourceFile,
  type StoredFile,
  type TranslationOrder,
  createPlan,
  endPlan,
  exportPlanHistory,
  getOrderPlanQuote,
  getPlan,
  listPlansForClient,
  PlanCoverageChangedError,
  PlanError,
  planInForce,
  priceOrderUnderPlan,
  readPlanBalance,
  type ClientPlan,
  type OrderPlanQuote,
} from '@cat-tool/db';
import {
  assertCanUpdate,
  deadlineAgenda,
  isCalendarDate,
  quoteFor,
  ConsoleNotificationService,
  estimateChangedWords,
  bandWordsTotal,
  estimateOrder,
  estimateWordCount,
  FileWordCountsRequiredError,
  isPriceBand,
  PRICE_BAND_LABELS,
  PRICE_BANDS,
  pricesByBand,
  type BandWordCounts,
  type PriceBand,
  generateSessionToken,
  InvalidTransitionError,
  OrderActorError,
  OrderApprovalError,
  OrderReviewError,
  isClientResourceKind,
  matchEarlierFile,
  needsFileWordCounts,
  OrderPricingError,
  OrderUpdateError,
  isRushPercent,
  priceWithRush,
  RateNotFoundError,
  RUSH_PERCENT_MAX,
  unpricedTargets,
  verifyPassword,
  type AuditActor,
  type LanguagePairRate,
  type NotificationService,
  parseAmountMicros,
  planEndsOn,
  planTermsProblem,
  type PlanBalance,
  type PlanTerms,
} from '@cat-tool/portal-core';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';

import type { TenantPortalConfig } from './tenants.js';
import {
  createWebhookSender,
  type Resolver,
  type WebhookSender,
} from '@cat-tool/webhook-http';
import { SmtpNotificationService } from './notification/smtp.js';
import { PortalWebhookDispatcher, registerPortalWebhookRoutes } from './webhooks.js';
import { createSsoHttp, type SsoHttp } from '@cat-tool/sso-http';

import { registerContactSsoRoutes } from './contact-sso.js';
import { checkClientInput, checkContactInput, checkRateInput } from './admin-input.js';
import { DEFAULT_PORTAL_NAME, renderPortalPage } from './page.js';
import { renderQuoteHtml } from './quote-page.js';
import {
  attachmentDisposition,
  deliveredFilePath,
  displayFilename,
  mintStoredName,
  readStoredFilePath,
  sourceFilePath,
  writeStoredFile,
} from './storage.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the admin gate for every authenticated `/api/admin/` request; null otherwise. */
    admin: AdminUser | null;
  }
  interface FastifyInstance {
    /** This portal's webhook dispatcher (issue #425); tests drive it with `runOnce`. */
    portalWebhooks: PortalWebhookDispatcher;
  }
}

/**
 * The actors this server writes as (audit-spec.md §2.1, §2.6): built
 * here and nowhere else, then passed to the `db` write each route wraps.
 * An admin is its session's account, labelled with its email. A client
 * is its private link — `client:<id>`, whoever holds that client's
 * token — and deliberately carries no label: a name would claim a
 * person the link cannot prove.
 */
function adminActor(admin: AdminUser): AuditActor {
  return { actor: { kind: 'admin', id: admin.id }, label: admin.email };
}

function clientActor(client: Client): AuditActor {
  return { actor: { kind: 'client', id: client.id }, label: null };
}

/** The admin behind a request that passed the gate. */
function sessionAdmin(req: FastifyRequest): AdminUser {
  if (!req.admin) throw new Error('admin route reached without an admin session');
  return req.admin;
}

const adminSessionActor = (req: FastifyRequest): AuditActor =>
  adminActor(sessionAdmin(req));

/** A refused login's actor: the gate, never the admin it named (spec §2.5). */
const LOGIN_GATE: AuditActor = { actor: { kind: 'system', name: 'login' }, label: null };

const sha256 = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

/** An order's history as a client sees it: who acted, never an admin's email. */
function clientOrderEvent(event: OrderEvent) {
  const { actorLabel: _actorLabel, ...rest } = event;
  return rest;
}

export interface BuildAppOptions {
  readonly config: TenantPortalConfig;
  readonly notifications?: NotificationService;
  /** Defaults to true; tests pass false. */
  readonly logger?: boolean;
  /**
   * Called once for every route this app registers (Fastify's `onRoute`). A deployment passes
   * nothing; the tenant isolation test lists the routes through it, so a route added later is
   * probed without anyone remembering to (backlog #208).
   */
  readonly onRoute?: (route: { readonly method: string; readonly url: string }) => void;
  /** A contact's sign-in (issue #342): tests pass a provider that never leaves the process. */
  readonly sso?: { readonly http?: SsoHttp; readonly now?: () => Date };
  /**
   * Webhooks for order events (issue #425). A deployment passes nothing and gets the real sender
   * and a 15-second timer; tests pass a fake sender and resolver and `tickMs: 0`, then drive the
   * dispatcher through `app.portalWebhooks`.
   */
  readonly webhooks?: {
    readonly send?: WebhookSender;
    readonly resolve?: Resolver;
    readonly isPublic?: (address: string) => boolean;
    readonly tickMs?: number;
    readonly now?: () => Date;
  };
}

function serializeOrder(order: TranslationOrder) {
  return { ...order };
}

/**
 * An order as a client sees it: without the translator's own due date (issue #179,
 * solo-translator-spec.md D4), which is planning and not a promise. Dropped by name, as
 * `clientFile` drops the advisory counts.
 */
/**
 * A plan as both the admin and the client see it (issue #220, spec §10): its terms, its rates as
 * decimals, the day it stops and its balance now. The client's own plan only; nothing in it names
 * another client.
 */
function planView(plan: ClientPlan, balance: PlanBalance) {
  return {
    id: plan.id,
    startsOn: plan.startsOn,
    months: plan.months,
    monthlyWords: plan.monthlyWords,
    carryOverMonths: plan.carryOverMonths,
    // A per-word rate keeps its six decimals: it is a price per word, not an amount charged.
    rate: plan.rateMicros / 1_000_000,
    overageRate:
      plan.overageRateMicros === null ? null : plan.overageRateMicros / 1_000_000,
    currency: plan.currency,
    endedOn: plan.endedOn,
    endsOn: planEndsOn(plan),
    balance,
  };
}

/** What a plan covers of an order, for the client: the words per target and nothing else. */
function clientPlanQuote(quote: OrderPlanQuote | null) {
  return (
    quote && {
      lines: quote.lines.map(({ tgtLang, words, covered }) => ({
        tgtLang,
        words,
        covered,
      })),
    }
  );
}

/**
 * A plan's terms from a request (issue #220): whole numbers for the months and words, and the
 * rates as decimal strings read into micros, so no binary fraction is ever stored.
 */
function parsePlanInput(body: unknown): Omit<PlanTerms, 'endedOn'> | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const rate = typeof b.rate === 'string' ? parseAmountMicros(b.rate) : null;
  if (rate === null) return 'rate must be an amount written like 0.12';
  let overage: number | null = null;
  if (b.overageRate != null && b.overageRate !== '') {
    overage = typeof b.overageRate === 'string' ? parseAmountMicros(b.overageRate) : null;
    if (overage === null)
      return 'overageRate must be an amount written like 0.12, or none';
  }
  const terms = {
    startsOn: b.startsOn as string,
    months: b.months as number,
    monthlyWords: b.monthlyWords as number,
    carryOverMonths: b.carryOverMonths as number,
    rateMicros: rate,
    overageRateMicros: overage,
  };
  return planTermsProblem(terms) ?? terms;
}

function clientOrder(order: TranslationOrder) {
  const { dueAt: _dueAt, ...rest } = order;
  return rest;
}

/**
 * A file as the admin API shows it: where it is on disk is nobody's
 * business, but the advisory word count is the admin's to confirm.
 */
function serializeFile(file: StoredFile | SourceFile) {
  const { storagePath: _storagePath, ...rest } = file;
  return rest;
}

/**
 * A file as the client API shows it: no per-file count either, and no
 * changed-word count or comparison (§4a). The counts are advice for the
 * admin (portal-v0-spec.md §4); the client sees
 * "pending" until the admin confirms one, so a wrong estimate is never a
 * quote. Dropped by name, the way `clientOrderEvent` drops `actorLabel`,
 * so a field added to `SourceFile` later is shown to the client only if
 * someone decides it should be.
 */
function clientFile(file: StoredFile | SourceFile) {
  const {
    storagePath: _storagePath,
    wordCount: _wordCount,
    comparedToFileId: _comparedToFileId,
    changedWordCount: _changedWordCount,
    confirmedWordCount: _confirmedWordCount,
    ...rest
  } = file as SourceFile;
  return rest;
}

/**
 * Whether pricing this order needs the admin's confirmed count of each file:
 * some requested pair has a per-file minimum (portal-v0-spec.md §4b). A pair
 * with no rate is not counted here; pricing reports it (422) as it always has.
 */
function orderNeedsFileWordCounts(
  rates: readonly LanguagePairRate[],
  order: TranslationOrder,
): boolean {
  return order.tgtLangs.some((tgtLang) => {
    const rate = rates.find((r) => r.srcLang === order.srcLang && r.tgtLang === tgtLang);
    return rate !== undefined && needsFileWordCounts(rate);
  });
}

/**
 * Reads an admin's `fileWordCounts` (source file id to confirmed count) for an
 * order, or says what is wrong with it. It must name every source file of the
 * order and no other: a count for a file of another order is never written.
 */
function parseFileWordCounts(
  value: unknown,
  files: readonly SourceFile[],
): Map<number, number> | string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'fileWordCounts must be an object of source file id to word count';
  }
  const counts = new Map<number, number>();
  for (const [key, count] of Object.entries(value)) {
    if (!/^\d+$/.test(key)) {
      return `fileWordCounts has "${key}", which is not a source file id`;
    }
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
      return `the word count of file ${key} must be a non-negative whole number`;
    }
    counts.set(Number(key), count);
  }
  const ids = new Set(files.map((f) => f.id));
  if (counts.size !== ids.size || [...counts.keys()].some((id) => !ids.has(id))) {
    return 'fileWordCounts must name every source file of this order, and only those';
  }
  return counts;
}

/**
 * The admin's words per match band (issue #159, spec §4c): an object of target language to an
 * object of band to words. Whether they name every target and split the order's words is the
 * pricing write's check; this one is only the shape.
 *
 * @returns The counts, or the message for a 400.
 */
function parseBandWords(value: unknown): BandWordCounts | string {
  const shape =
    'bandWords must be an object of target language to an object of band to words';
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return shape;
  const byTarget: Record<string, Partial<Record<PriceBand, number>>> = {};
  for (const [tgtLang, words] of Object.entries(value)) {
    if (typeof words !== 'object' || words === null || Array.isArray(words)) return shape;
    const bands: Partial<Record<PriceBand, number>> = {};
    for (const [band, n] of Object.entries(words)) {
      if (!isPriceBand(band)) return `bandWords names no such band: ${band}`;
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
        return `the words of band ${band} for ${tgtLang} must be a non-negative whole number`;
      }
      bands[band] = n;
    }
    byTarget[tgtLang] = bands;
  }
  return { byTarget };
}

interface UploadedPart {
  readonly filename: string;
  readonly contentType: string;
  readonly buffer: Buffer;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = options;
  const notifications =
    options.notifications ??
    (config.smtp
      ? new SmtpNotificationService(config.smtp)
      : new ConsoleNotificationService());
  const db = openPortalDb(config.dbPath);
  // The file remembers which money its prices are in (issue #327): a portal started in another
  // currency under priced orders refuses to start rather than relabel an approved price.
  let currency: string;
  try {
    currency = settlePortalCurrency(db, config.currency);
  } catch (error) {
    db.close();
    throw error;
  }

  const app = Fastify({ logger: options.logger ?? true });
  if (options.onRoute) {
    const report = options.onRoute;
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) report({ method, url: route.url });
    });
  }
  app.decorateRequest('admin', null);
  await app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });
  // The two pages carry the tenant's name (issue #310); a route of its own, registered before the
  // static plugin's wildcard, so the raw file with its placeholder is never served.
  const fill = { name: config.displayName ?? DEFAULT_PORTAL_NAME, currency };
  for (const file of ['client.html', 'admin.html']) {
    const html = renderPortalPage(
      readFileSync(join(__dirname, 'public', file), 'utf8'),
      fill,
    );
    app.get(`/${file}`, async (_req, reply) =>
      reply.type('text/html; charset=utf-8').send(html),
    );
  }
  await app.register(staticPlugin, {
    root: join(__dirname, 'public'),
    prefix: '/',
  });

  const dispatcher = new PortalWebhookDispatcher({
    db,
    send:
      options.webhooks?.send ??
      createWebhookSender(
        config.webhookPorts ? { allowedPorts: config.webhookPorts } : {},
      ),
    ...(options.webhooks?.now ? { now: options.webhooks.now } : {}),
    ...(options.webhooks?.tickMs === undefined
      ? {}
      : { tickMs: options.webhooks.tickMs }),
    onError: (err) => app.log.error({ err }, 'a webhook pass failed'),
  });
  app.decorate('portalWebhooks', dispatcher);
  // A write may have queued a delivery in its transaction (issue #425): look soon rather than at
  // the next tick. Only after the response, so the request never waits on a receiver.
  app.addHook('onResponse', async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') dispatcher.nudge();
  });
  app.addHook('onReady', async () => {
    dispatcher.start();
  });
  app.addHook('onClose', async () => {
    // The pass in flight settles in this database, so it ends before the file closes.
    await dispatcher.stop();
    db.close();
  });

  // --- auth helpers -------------------------------------------------

  function requireAdmin(req: { headers: Record<string, unknown> }): AdminUser | null {
    const header = req.headers['authorization'];
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
    return getAdminUserBySessionToken(db, header.slice('Bearer '.length));
  }

  // The client's private link (while its admin keeps it on) or a signed-in contact's session (issue
  // #342): either opens that one client's orders and nothing else.
  function requireClient(req: { headers: Record<string, unknown> }) {
    const header = req.headers['authorization'];
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
    const token = header.slice('Bearer '.length);
    return getClientByToken(db, token) ?? getClientByContactSession(db, token);
  }

  // --- file helpers ---------------------------------------------------

  // The advisory count of one upload (§4), or null. It is synchronous on
  // the request thread; `estimateWordCount` gives `null` for everything
  // it cannot count and does not throw, so the catch is for a bug in it,
  // which must cost a number and never an order.
  function countUpload(file: UploadedPart, srcLang: string): number | null {
    try {
      return estimateWordCount({
        filename: displayFilename(file.filename),
        bytes: file.buffer,
        srcLang,
      });
    } catch (err) {
      app.log.error({ err, byteSize: file.buffer.byteLength }, 'word count failed');
      return null;
    }
  }

  // What an update order's upload is worth against the earlier order's
  // files (§4a): which earlier file it is a version of, and how many of its
  // words are new or changed. A name the earlier order lacked is a new file,
  // all of it new. Advice like the count, and like it never able to fail the
  // order: any trouble reading the earlier bytes is a file with no figure.
  function compareUpload(
    file: UploadedPart,
    srcLang: string,
    wordCount: number | null,
    earlier: readonly SourceFile[],
  ): { comparedToFileId: number | null; changedWordCount: number | null } {
    const name = displayFilename(file.filename);
    const match = matchEarlierFile(name, earlier);
    if (!match) return { comparedToFileId: null, changedWordCount: wordCount };
    try {
      const fullPath = readStoredFilePath(config.storageRoot, match.storagePath);
      if (!existsSync(fullPath)) {
        app.log.error({ fileId: match.id }, 'earlier source file missing');
        return { comparedToFileId: match.id, changedWordCount: null };
      }
      const changed = estimateChangedWords({
        filename: name,
        bytes: file.buffer,
        baseFilename: match.filename,
        baseBytes: readFileSync(fullPath),
        srcLang,
      });
      return {
        comparedToFileId: match.id,
        changedWordCount: changed?.changedWords ?? null,
      };
    } catch (err) {
      app.log.error({ err, fileId: match.id }, 'changed-word comparison failed');
      return { comparedToFileId: match.id, changedWordCount: null };
    }
  }

  // Writes an upload under a server-minted name and returns the row
  // that describes it; the caller inserts it with whatever it records.
  function writeUpload(
    kind: 'source' | 'delivered',
    orderId: number,
    file: UploadedPart,
  ) {
    const storedName = mintStoredName();
    const relPath =
      kind === 'source'
        ? sourceFilePath(orderId, storedName)
        : deliveredFilePath(orderId, storedName);
    writeStoredFile(config.storageRoot, relPath, file.buffer);
    return {
      orderId,
      filename: displayFilename(file.filename),
      contentType: file.contentType,
      byteSize: file.buffer.byteLength,
      storagePath: relPath,
    };
  }

  // Sends a stored file back as an attachment under its recorded name,
  // recording `file.downloaded` first (audit-spec.md decision 9). `file`
  // has already been scoped to an order the caller may see; the only
  // path used is the one this server minted at upload time. The bytes
  // are read whole so the digest logged is of exactly what is sent.
  function sendStoredFile(
    reply: FastifyReply,
    kind: 'source' | 'delivered',
    file: StoredFile,
    actor: AuditActor,
  ) {
    const fullPath = readStoredFilePath(config.storageRoot, file.storagePath);
    if (!existsSync(fullPath)) {
      app.log.error({ fileId: file.id, orderId: file.orderId }, 'stored file missing');
      return reply.code(500).send({ error: 'stored file is missing from storage' });
    }
    const bytes = readFileSync(fullPath);
    recordFileDownload(db, { actor, kind, file, sha256: sha256(bytes) });
    return (
      reply
        .header('content-type', file.contentType)
        .header('content-length', bytes.byteLength)
        // The type is whatever the uploader declared; `attachment` plus
        // nosniff means the browser saves it and never renders it inline.
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', attachmentDisposition(file.filename))
        .send(bytes)
    );
  }

  // --- client-facing API ---------------------------------------------

  app.get('/api/client/me', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    return client;
  });

  app.get('/api/client/orders', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    return listOrdersForClient(db, client.id).map(clientOrder);
  });

  // The client's own memory and glossary, when the operator has linked them
  // (backlog #162). Name and download name only: never the path, and nothing
  // of what is in the file until it is downloaded.
  app.get('/api/client/resources', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    return listClientResources(db, client.id).map((r) => ({
      kind: r.kind,
      name: r.name,
      filename: clientExportFilename(r),
    }));
  });

  // The download: the linked file, read now, as TMX or CSV. The link is
  // looked up by this client's id and the kind alone, so another client's
  // link, a kind never linked and an unknown kind are the same 404. Logged
  // as `resource.exported` before the first byte is sent.
  app.get('/api/client/resources/:kind/export', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    const { kind } = req.params as { kind: string };
    const resource = isClientResourceKind(kind)
      ? getClientResource(db, client.id, kind)
      : null;
    if (!resource) return reply.code(404).send({ error: 'nothing is linked to you' });
    let exported;
    try {
      exported = exportClientResource(resource);
    } catch (err) {
      if (err instanceof ClientResourceError) {
        if (err.reason === 'too_large') {
          return reply.code(413).send({
            error: 'this file is too large to download here; ask us to send it to you',
          });
        }
        app.log.error(
          { clientId: client.id, kind, err: err.message },
          'client export failed',
        );
        return reply
          .code(503)
          .send({ error: 'this file cannot be read right now; please try again later' });
      }
      throw err;
    }
    recordClientExport(db, { actor: clientActor(client), resource, exported });
    return reply
      .header('content-type', exported.contentType)
      .header('content-length', exported.bytes.byteLength)
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', attachmentDisposition(exported.filename))
      .send(exported.bytes);
  });

  app.get('/api/client/rates', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    // The client's own prices where it has them (issue #331): what it may order, and at what.
    return listRatesForClient(db, client.id);
  });

  // The client's plan in force and its balance (issue #220, spec §10): read-only, and only the
  // link's own client, so there is no other client's plan to name.
  app.get('/api/client/plan', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    const plan = planInForce(db, client.id);
    return { plan: plan && planView(plan, readPlanBalance(db, plan)) };
  });

  // Create an order plus its source files, multipart: fields srcLang,
  // tgtLangs (repeatable), notes; file parts are the uploads.
  /** An order form as it arrived, whoever sent it: the fields and the files. */
  interface OrderForm {
    readonly clientId?: string;
    readonly srcLang?: string;
    readonly tgtLangs: readonly string[];
    readonly notes?: string;
    readonly updateOf?: string;
    /** The day the client asks for, `YYYY-MM-DD` (issue #160, spec §2b); empty is none. */
    readonly requestedDate?: string;
    readonly files: readonly UploadedPart[];
  }

  /** Reads a multipart order form: the client's own, or the admin's for a client. */
  async function readOrderForm(req: FastifyRequest): Promise<OrderForm> {
    const form: {
      clientId?: string;
      srcLang?: string;
      tgtLangs: string[];
      notes?: string;
      updateOf?: string;
      requestedDate?: string;
      files: UploadedPart[];
    } = { tgtLangs: [], files: [] };
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        form.files.push({
          filename: part.filename,
          contentType: part.mimetype,
          buffer: await part.toBuffer(),
        });
      } else if (part.fieldname === 'srcLang') {
        form.srcLang = String(part.value);
      } else if (part.fieldname === 'tgtLangs') {
        form.tgtLangs.push(String(part.value));
      } else if (part.fieldname === 'notes') {
        form.notes = String(part.value);
      } else if (part.fieldname === 'updateOf') {
        form.updateOf = String(part.value);
      } else if (part.fieldname === 'clientId') {
        form.clientId = String(part.value);
      } else if (part.fieldname === 'requestedDate') {
        form.requestedDate = String(part.value);
      }
    }
    return form;
  }

  /**
   * Places an order for `client` from a form, as `actor`: the one way an order
   * comes to exist, for the client's own route and for the admin's on a client's
   * behalf (issue #221), so the two cannot drift in what they check or store.
   * Returns the order, or the 400 message that refuses the form.
   */
  function placeOrder(
    client: Client,
    form: OrderForm,
    actor: AuditActor,
  ): { readonly order: TranslationOrder } | { readonly refused: string } {
    const { srcLang, tgtLangs, notes, updateOf, files } = form;
    if (!srcLang || tgtLangs.length === 0) {
      return { refused: 'srcLang and at least one tgtLangs are required' };
    }
    if (files.length === 0) return { refused: 'at least one file is required' };
    // The day the client asks for (issue #160, §2b): a request the admin reads when
    // setting the delivery date, never a promise. An empty field is no request.
    const requestedDate =
      form.requestedDate === undefined || form.requestedDate.trim() === ''
        ? null
        : form.requestedDate.trim();
    if (requestedDate !== null && !isCalendarDate(requestedDate)) {
      return { refused: 'requestedDate must be a date written YYYY-MM-DD' };
    }

    // A client orders only what its rates price (issue #416, §3b; Louis 2026-12-02).
    // Its page offers nothing else, so this is for a request built by hand or sent
    // from a page loaded before a rate was removed: such an order used to be stored
    // and wait with no price. Keyed on the actor's kind, so the admin's entry (§2a),
    // where the languages are typed, stays open whichever route calls this.
    if (actor.actor.kind === 'client') {
      const unpriced = unpricedTargets(
        listRatesForClient(db, client.id),
        srcLang,
        tgtLangs,
      );
      if (unpriced.length > 0) {
        return {
          refused: `no rate for ${srcLang} to ${unpriced.join(', ')}: this language pair cannot be ordered here`,
        };
      }
    }

    // Counted first, from the buffers already in memory, so a count that
    // goes wrong can never leave a committed order behind a 500. It is
    // advice for the admin (§4): any failure is a file with no number.
    const counts = files.map((file) => countUpload(file, srcLang));

    // An update names the delivered order it is a new version of (§4a). A
    // bad link is one message whether the order is missing or someone
    // else's, so the field cannot be used to ask which numbers exist.
    let earlier: SourceFile[] = [];
    let previousOrderId: number | null = null;
    if (updateOf !== undefined && updateOf !== '') {
      const id = Number(updateOf);
      const base = Number.isSafeInteger(id) ? getOrder(db, id) : null;
      try {
        assertCanUpdate(base, { clientId: client.id, srcLang });
      } catch (err) {
        if (err instanceof OrderUpdateError) return { refused: err.message };
        throw err;
      }
      previousOrderId = id;
      earlier = listSourceFiles(db, id);
    }
    const comparisons = files.map((file, i) =>
      previousOrderId === null
        ? { comparedToFileId: null, changedWordCount: null }
        : compareUpload(file, srcLang, counts[i] ?? null, earlier),
    );

    const order = createOrder(
      db,
      { clientId: client.id, srcLang, tgtLangs, notes, previousOrderId, requestedDate },
      { actor },
    );

    files.forEach((file, i) =>
      insertSourceFile(db, {
        ...writeUpload('source', order.id, file),
        wordCount: counts[i] ?? null,
        ...comparisons[i],
      }),
    );
    return { order };
  }

  app.post('/api/client/orders', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });

    const placed = placeOrder(client, await readOrderForm(req), clientActor(client));
    if ('refused' in placed) return reply.code(400).send({ error: placed.refused });
    const { order } = placed;

    void Promise.resolve(
      notifications.notifyAdmin({
        kind: 'order_submitted',
        orderId: order.id,
        clientName: client.name,
      }),
    ).catch((err: unknown) =>
      app.log.error({ err, orderId: order.id }, 'notifyAdmin failed'),
    );

    return reply.code(201).send({
      order: clientOrder(order),
      files: listSourceFiles(db, order.id).map(clientFile),
    });
  });

  app.get('/api/client/orders/:id', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    const id = Number((req.params as { id: string }).id);
    const order = getOrder(db, id);
    if (!order || order.clientId !== client.id) {
      return reply.code(404).send({ error: 'order not found' });
    }
    return {
      order: clientOrder(order),
      // What the client's plan covers of this order, as priced (issue #220, §10): words only.
      plan: clientPlanQuote(getOrderPlanQuote(db, id, order.tgtLangs)),
      sourceFiles: listSourceFiles(db, id).map(clientFile),
      deliveredFiles: listDeliveredFiles(db, id).map(clientFile),
      events: listOrderEvents(db, id).map(clientOrderEvent),
    };
  });

  // The delivery itself: a client downloads a translated file of their
  // own order. Another client's order — or a file id from another order
  // — is a 404, the same answer as an order that does not exist.
  app.get('/api/client/orders/:id/delivered-files/:fileId', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    const { id, fileId } = req.params as { id: string; fileId: string };
    const order = getOrder(db, Number(id));
    if (!order || order.clientId !== client.id) {
      return reply.code(404).send({ error: 'order not found' });
    }
    const file = getDeliveredFile(db, order.id, Number(fileId));
    if (!file) return reply.code(404).send({ error: 'file not found' });
    return sendStoredFile(reply, 'delivered', file, clientActor(client));
  });

  // Client estimate preview before an order exists — priced from rates
  // + a client-supplied word count (or the honest "pending" if omitted).
  app.post('/api/client/estimate', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    const body = req.body as {
      srcLang: string;
      tgtLangs: string[];
      wordCount?: number;
      fileWordCounts?: unknown;
    };
    // Counts per file (spec §4b) price a pair with a per-file minimum; a single
    // total cannot, and is "pending" for it rather than read as one file.
    const perFile = body.fileWordCounts;
    if (
      perFile !== undefined &&
      !(
        Array.isArray(perFile) &&
        perFile.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
      )
    ) {
      return reply
        .code(400)
        .send({ error: 'fileWordCounts must be a list of non-negative numbers' });
    }
    const words = (perFile as number[] | undefined) ?? body.wordCount;
    if (words === undefined) {
      return { pending: true };
    }
    try {
      const rates = listRatesForClient(db, client.id);
      const estimate = estimateOrder(rates, body.srcLang, body.tgtLangs, words);
      return { pending: false, ...estimate };
    } catch (err) {
      if (err instanceof FileWordCountsRequiredError) {
        return { pending: true };
      }
      if (err instanceof RateNotFoundError) {
        return reply.code(422).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/client/orders/:id/approve', async (req, reply) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    const id = Number((req.params as { id: string }).id);
    const order = getOrder(db, id);
    if (!order || order.clientId !== client.id) {
      return reply.code(404).send({ error: 'order not found' });
    }
    // The price the client's page showed: an approval is consent to it,
    // so a price changed since then is a 409, not an approval
    // (portal-v0-spec.md §2).
    const { price, deliveryDate } = (req.body ?? {}) as {
      price?: unknown;
      deliveryDate?: unknown;
    };
    if (typeof price !== 'number') {
      return reply.code(400).send({ error: 'price (the price shown) is required' });
    }
    try {
      return setStatus(db, id, 'approved', {
        actor: clientActor(client),
        note: 'approved by client',
        seenPrice: price,
        // The date is part of what is approved (issue #160, §2b). A page that sends none
        // showed none, so an order that has one since then is a 409 like a changed price.
        seenDeliveryDate: typeof deliveryDate === 'string' ? deliveryDate : null,
      });
    } catch (err) {
      if (
        err instanceof InvalidTransitionError ||
        err instanceof OrderPricingError ||
        // what the plan covers moved since the pricing the page showed (issue #220, §10)
        err instanceof PlanCoverageChangedError
      ) {
        return reply.code(409).send({ error: err.message });
      }
      throw err;
    }
  });

  // A client's review of a delivery (issue #177, portal-v0-spec.md §2c): accepting it, or asking
  // for changes with a comment. Another client's order is the 404 of a missing one; the moves and
  // their rules are `setStatus`'s.
  const reviewMove = async (
    req: FastifyRequest,
    reply: FastifyReply,
    to: 'accepted' | 'changes_requested',
  ) => {
    const client = requireClient(req);
    if (!client)
      return reply.code(401).send({ error: 'invalid or missing access token' });
    const id = Number((req.params as { id: string }).id);
    const order = getOrder(db, id);
    if (!order || order.clientId !== client.id) {
      return reply.code(404).send({ error: 'order not found' });
    }
    const body = (req.body ?? {}) as { comment?: unknown; deliveredFileId?: unknown };
    if (to === 'changes_requested') {
      if (body.comment !== undefined && typeof body.comment !== 'string') {
        return reply.code(400).send({ error: 'comment must be text' });
      }
      if (
        body.deliveredFileId != null &&
        (typeof body.deliveredFileId !== 'number' ||
          !Number.isSafeInteger(body.deliveredFileId))
      ) {
        return reply.code(400).send({ error: 'deliveredFileId must be a file id' });
      }
    }
    let updated: TranslationOrder;
    try {
      updated = setStatus(db, id, to, {
        actor: clientActor(client),
        ...(to === 'changes_requested'
          ? {
              ...(typeof body.comment === 'string' ? { note: body.comment } : {}),
              ...(typeof body.deliveredFileId === 'number'
                ? { deliveredFileId: body.deliveredFileId }
                : {}),
            }
          : { note: 'delivery accepted by client' }),
      });
    } catch (err) {
      if (err instanceof InvalidTransitionError || err instanceof OrderActorError) {
        return reply.code(409).send({ error: err.message });
      }
      if (err instanceof OrderReviewError)
        return reply.code(400).send({ error: err.message });
      throw err;
    }
    if (to === 'changes_requested') {
      void Promise.resolve(
        notifications.notifyAdmin({
          kind: 'changes_requested',
          orderId: id,
          clientName: client.name,
        }),
      ).catch((err: unknown) =>
        app.log.error({ err, orderId: id }, 'notifyAdmin failed'),
      );
    }
    return { order: clientOrder(updated) };
  };
  app.post('/api/client/orders/:id/accept', (req, reply) =>
    reviewMove(req, reply, 'accepted'),
  );
  app.post('/api/client/orders/:id/request-changes', (req, reply) =>
    reviewMove(req, reply, 'changes_requested'),
  );

  // --- admin API ------------------------------------------------------

  // Not behind requireAdmin — this is how you get a session token in the
  // first place.
  app.post('/api/admin/login', async (req, reply) => {
    const body = req.body as { email?: string; password?: string };
    const admin = body.email ? getAdminUserByEmail(db, body.email) : null;
    if (!admin || !body.password || !verifyPassword(body.password, admin.passwordHash)) {
      // Told apart in the log, never in the response.
      recordFailedAdminLogin(db, {
        actor: LOGIN_GATE,
        adminUserId: admin?.id ?? null,
        reason: admin ? 'wrong_password' : 'unknown_email',
      });
      return reply.code(401).send({ error: 'invalid email or password' });
    }
    const token = generateSessionToken();
    const { expiresAt } = createAdminSession(db, admin.id, token, {
      actor: adminActor(admin),
    });
    return { token, expiresAt };
  });

  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/api/admin/') || req.url === '/api/admin/login') return;
    const admin = requireAdmin(req);
    if (!admin) {
      return reply
        .code(401)
        .send({ error: 'invalid, missing, or expired admin session' });
    }
    req.admin = admin;
  });

  app.post('/api/admin/logout', async (req) => {
    const header = req.headers['authorization'];
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      deleteAdminSession(db, header.slice('Bearer '.length));
    }
    return { ok: true };
  });

  /**
   * Every order as the admin's lists show it: the order, plus its client's name (issue #413).
   * The name is `null` if no client has the order's id, and a page then falls back to the
   * client's number. Admin routes only: a client's own orders never carry the field.
   */
  function ordersWithClientNames() {
    const names = new Map(listClients(db).map((c) => [c.id, c.name]));
    return listOrders(db).map((o) => ({
      ...serializeOrder(o),
      clientName: names.get(o.clientId) ?? null,
    }));
  }

  app.get('/api/admin/orders', async () => ordersWithClientNames());

  // An order entered by the admin for a client whose request arrived by email
  // (issue #221, portal-v0-spec.md §2a): the client's own form, with the client
  // named in a field. The actor is the admin, so no event says the client placed
  // it, and nobody is notified: the admin is the one doing it, and the client is
  // told by whoever is already writing to them.
  app.post('/api/admin/orders', async (req, reply) => {
    const form = await readOrderForm(req);
    const clientId = Number(form.clientId);
    const client =
      form.clientId !== undefined && Number.isSafeInteger(clientId)
        ? getClient(db, clientId)
        : null;
    if (!client) {
      return reply.code(400).send({ error: 'clientId must be one of your clients' });
    }
    const placed = placeOrder(client, form, adminSessionActor(req));
    if ('refused' in placed) return reply.code(400).send({ error: placed.refused });
    return reply.code(201).send({
      order: serializeOrder(placed.order),
      sourceFiles: listSourceFiles(db, placed.order.id).map(serializeFile),
    });
  });

  app.get('/api/admin/orders/:id', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const order = getOrder(db, id);
    if (!order) return reply.code(404).send({ error: 'order not found' });
    const sourceFiles = listSourceFiles(db, id);
    return {
      order: serializeOrder(order),
      // What the client's plan covers as this order was priced (issue #220, §10), or null.
      plan: getOrderPlanQuote(db, id, order.tgtLangs),
      // The plan in force now, so the pricing form says it prices from a plan.
      planInForce: planInForce(db, order.clientId) !== null,
      sourceFiles: sourceFiles.map(serializeFile),
      // The counts' sum when every file has one: what the screen
      // pre-fills, and the admin's confirmation is what prices (§4).
      suggestedWordCount: sumSourceWordCounts(sourceFiles, {
        changedOnly: order.previousOrderId !== null,
      }),
      // A per-file minimum on some requested pair (§4b): the admin then
      // confirms a count for each file, pre-filled from these.
      needsFileWordCounts: orderNeedsFileWordCounts(
        listRatesForClient(db, order.clientId),
        order,
      ),
      suggestedFileWordCounts: Object.fromEntries(
        sourceFiles.map((f) => [
          f.id,
          suggestedFileWordCount(f, { changedOnly: order.previousOrderId !== null }),
        ]),
      ),
      // Pricing by match band against the client's memory (issue #159, §4c): whether a requested
      // pair's rate prices by band, whether the client has a memory to count against, the last
      // analysis and the bands the order was priced with. Advice and the admin's own record;
      // nothing here is on a client route.
      pricesByBand: order.tgtLangs.some((tgt) => {
        const rate = listRatesForClient(db, order.clientId).find(
          (r) => r.srcLang === order.srcLang && r.tgtLang === tgt,
        );
        return rate !== undefined && pricesByBand(rate);
      }),
      hasClientMemory: getClientResource(db, order.clientId, 'tm') !== null,
      memoryAnalysis: getOrderMemoryAnalysis(db, id),
      bandWords: getOrderBandWords(db, id),
      // The bands and their names, best first: portal-core's list, so the page holds no copy.
      priceBands: PRICE_BANDS.map((band) => ({ band, label: PRICE_BAND_LABELS[band] })),
      deliveredFiles: listDeliveredFiles(db, id).map(serializeFile),
      events: listOrderEvents(db, id),
      // Whether marking the order delivered emails the client (issue #414), so the
      // deliver form does not promise a notice that only reaches the log. One
      // boolean from the service: no SMTP setting ever goes to the browser.
      sendsEmail: notifications.sendsEmail,
      // What the pricing form pre-fills when the admin marks the order rush (§2b), and the
      // largest percentage it accepts: portal-core's, so the page holds no copy of it.
      defaultRushPercent: getDefaultRushPercent(db),
      rushPercentMax: RUSH_PERCENT_MAX,
    };
  });

  // Intake's other half: the admin fetches what the client uploaded
  // (and can re-fetch what was delivered) without touching the volume.
  for (const [kind, lookup] of [
    ['source-files', getSourceFile],
    ['delivered-files', getDeliveredFile],
  ] as const) {
    app.get(`/api/admin/orders/:id/${kind}/:fileId`, async (req, reply) => {
      const { id, fileId } = req.params as { id: string; fileId: string };
      const order = getOrder(db, Number(id));
      if (!order) return reply.code(404).send({ error: 'order not found' });
      const file = lookup(db, order.id, Number(fileId));
      if (!file) return reply.code(404).send({ error: 'file not found' });
      const fileKind = kind === 'source-files' ? 'source' : 'delivered';
      return sendStoredFile(reply, fileKind, file, adminSessionActor(req));
    });
  }

  app.patch('/api/admin/orders/:id', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const body = req.body as {
      status?: string;
      /** For an approval: how the client gave it (§2a). Required then. */
      note?: string;
      /** For an approval: the price the admin's page showed, as the client's request carries. */
      price?: unknown;
      wordCount?: number;
      /** Source file id to confirmed count, for an order a per-file minimum applies to (§4b). */
      fileWordCounts?: unknown;
      /** Target language to words per match band, for an order priced by band (§4c). */
      bandWords?: unknown;
      /**
       * With a word count: the day the admin commits to (issue #160, §2b); `null` or absent
       * for none. With an approval: the delivery date the admin's page showed.
       */
      deliveryDate?: unknown;
      /** With a word count: the rush surcharge in percent; `null` or absent for none. */
      rushPercent?: unknown;
    };
    const order = getOrder(db, id);
    if (!order) return reply.code(404).send({ error: 'order not found' });

    let updated = order;
    const pricing =
      body.wordCount !== undefined ||
      body.fileWordCounts !== undefined ||
      body.bandWords !== undefined;

    // The date and the rush surcharge are terms of a pricing (§2b): checked before anything
    // is written. A rush surcharge means nothing without a word count to price; a date
    // without one is only the date an approval says it saw.
    let deliveryDate: string | null = null;
    if (body.deliveryDate != null) {
      if (typeof body.deliveryDate !== 'string' || !isCalendarDate(body.deliveryDate)) {
        return reply
          .code(400)
          .send({ error: 'deliveryDate must be a date written YYYY-MM-DD, or null' });
      }
      deliveryDate = body.deliveryDate;
    }
    let rushPercent: number | null = null;
    if (body.rushPercent != null) {
      if (!isRushPercent(body.rushPercent)) {
        return reply.code(400).send({ error: RUSH_PERCENT_MESSAGE });
      }
      rushPercent = body.rushPercent;
    }
    if (!pricing && rushPercent !== null) {
      return reply
        .code(400)
        .send({ error: 'a rush surcharge is set with the word count' });
    }
    if (!pricing && body.status === undefined && deliveryDate !== null) {
      return reply
        .code(400)
        .send({ error: 'a delivery date is set with the word count' });
    }

    // A client with a plan in force is priced from the plan (issue #220, spec §10): by the
    // confirmed total or per file, never by band.
    const plan = pricing ? planInForce(db, order.clientId) : null;
    if (plan && body.bandWords !== undefined) {
      return reply
        .code(400)
        .send({ error: 'an order on a plan is priced from the plan, not by match band' });
    }
    if (plan) {
      try {
        let wordCount = body.wordCount;
        let fileWordCounts: Map<number, number> | undefined;
        if (body.fileWordCounts !== undefined) {
          const parsed = parseFileWordCounts(
            body.fileWordCounts,
            listSourceFiles(db, id),
          );
          if (typeof parsed === 'string') return reply.code(400).send({ error: parsed });
          const total = [...parsed.values()].reduce((sum, n) => sum + n, 0);
          if (wordCount !== undefined && wordCount !== total) {
            return reply.code(400).send({
              error: `wordCount ${wordCount} is not the sum of fileWordCounts, ${total}`,
            });
          }
          fileWordCounts = parsed;
          wordCount = total;
        }
        if (
          typeof wordCount !== 'number' ||
          !Number.isInteger(wordCount) ||
          wordCount < 0
        ) {
          return reply
            .code(400)
            .send({ error: 'wordCount must be a whole number of words' });
        }
        updated =
          priceOrderUnderPlan(db, id, {
            wordCount,
            ...(fileWordCounts ? { fileWordCounts } : {}),
            deliveryDate,
            rushPercent,
            actor: adminSessionActor(req),
          })?.order ?? updated;
      } catch (err) {
        if (err instanceof FileWordCountsRequiredError) {
          return reply.code(422).send({ error: err.message });
        }
        if (err instanceof OrderPricingError) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
    } else if (pricing) {
      try {
        const rates = listRatesForClient(db, order.clientId);
        let wordCount = body.wordCount;
        let estimate;
        let fileWordCounts: Map<number, number> | undefined;
        let bandWords: BandWordCounts | undefined;
        if (body.bandWords !== undefined) {
          if (body.fileWordCounts !== undefined) {
            return reply
              .code(400)
              .send({ error: 'an order is priced by match band or per file, not both' });
          }
          const parsed = parseBandWords(body.bandWords);
          if (typeof parsed === 'string') return reply.code(400).send({ error: parsed });
          // The bands split the order's words; with no total given, the first target's is it,
          // and the write refuses any target whose bands add up to another (§4c).
          const first = parsed.byTarget[order.tgtLangs[0]!];
          wordCount ??= first ? bandWordsTotal(first) : undefined;
          if (wordCount === undefined) {
            return reply
              .code(400)
              .send({ error: 'bandWords must name every target language of the order' });
          }
          bandWords = parsed;
          estimate = estimateOrder(rates, order.srcLang, order.tgtLangs, parsed);
        } else if (body.fileWordCounts !== undefined) {
          const files = listSourceFiles(db, id);
          const parsed = parseFileWordCounts(body.fileWordCounts, files);
          if (typeof parsed === 'string') return reply.code(400).send({ error: parsed });
          const total = [...parsed.values()].reduce((sum, n) => sum + n, 0);
          if (wordCount !== undefined && wordCount !== total) {
            return reply.code(400).send({
              error: `wordCount ${wordCount} is not the sum of fileWordCounts, ${total}`,
            });
          }
          fileWordCounts = parsed;
          wordCount = total;
          estimate = estimateOrder(
            rates,
            order.srcLang,
            order.tgtLangs,
            files.map((f) => parsed.get(f.id)!),
          );
        } else {
          estimate = estimateOrder(rates, order.srcLang, order.tgtLangs, wordCount!);
        }
        // Rush is a percentage on top of the computed total, never a second rate (§2b).
        const price = priceWithRush(estimate.total, rushPercent);
        updated = setWordCountAndPrice(db, id, wordCount!, price, {
          actor: adminSessionActor(req),
          fileWordCounts,
          ...(bandWords ? { bandWords } : {}),
          deliveryDate,
          rushPercent,
        });
      } catch (err) {
        if (
          err instanceof RateNotFoundError ||
          err instanceof FileWordCountsRequiredError
        ) {
          return reply.code(422).send({ error: err.message });
        }
        // Bands that miss a target or do not split the order's words (§4c).
        if (body.bandWords !== undefined && err instanceof RangeError) {
          return reply.code(400).send({ error: err.message });
        }
        if (err instanceof OrderPricingError) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
    }

    if (body.status !== undefined) {
      try {
        updated = setStatus(db, id, body.status as TranslationOrder['status'], {
          actor: adminSessionActor(req),
          note: typeof body.note === 'string' ? body.note : undefined,
          ...(typeof body.price === 'number' ? { seenPrice: body.price } : {}),
          // An approval that names the date it saw is held to it; one that names a price
          // and no date saw none (§2b).
          ...(body.deliveryDate === undefined ? {} : { seenDeliveryDate: deliveryDate }),
        });
      } catch (err) {
        if (
          err instanceof InvalidTransitionError ||
          err instanceof OrderPricingError ||
          // accepting a delivery or asking for changes: the client's moves (§2c)
          err instanceof OrderActorError ||
          // what the plan covers moved since this order was priced (issue #220, §10)
          err instanceof PlanCoverageChangedError
        ) {
          return reply.code(409).send({ error: err.message });
        }
        // An approval recorded for a client with no word of how it was given.
        if (err instanceof OrderApprovalError) {
          return reply.code(400).send({ error: err.message });
        }
        throw err;
      }
    }

    return updated;
  });

  // The order's uploads counted by match band against the client's linked memory (issue #159,
  // spec §4c): advice the pricing form pre-fills, stored with the run's time and replaced whole on
  // each run. On the request thread, like the word count: one admin, one order. Not logged, since
  // reading changes nothing and the counts decide nothing until the admin prices.
  app.post('/api/admin/orders/:id/memory-analysis', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const order = getOrder(db, id);
    if (!order) return reply.code(404).send({ error: 'order not found' });
    const memory = getClientResource(db, order.clientId, 'tm');
    if (!memory) {
      return reply.code(409).send({ error: 'no memory is linked to this client' });
    }
    const read = (file: SourceFile): Uint8Array | null => {
      const fullPath = readStoredFilePath(config.storageRoot, file.storagePath);
      return existsSync(fullPath) ? readFileSync(fullPath) : null;
    };
    const uploads: BandUpload[] = [];
    for (const file of listSourceFiles(db, id)) {
      const bytes = read(file);
      if (!bytes) {
        app.log.error({ fileId: file.id, orderId: id }, 'stored file missing');
        return reply.code(500).send({ error: 'stored file is missing from storage' });
      }
      // An update order's file is counted on what changed since the version it replaces (§4a).
      // A version that was compared but can no longer be read is `null`: the file is then not
      // counted, never counted as all new.
      let baseBytes: Uint8Array | null | undefined;
      if (file.comparedToFileId !== null) {
        const earlier =
          order.previousOrderId === null
            ? null
            : getSourceFile(db, order.previousOrderId, file.comparedToFileId);
        baseBytes = earlier ? read(earlier) : null;
        if (baseBytes === null) {
          app.log.error({ fileId: file.comparedToFileId }, 'earlier source file missing');
        }
      }
      uploads.push({
        fileId: file.id,
        filename: displayFilename(file.filename),
        bytes,
        ...(baseBytes === undefined ? {} : { baseBytes }),
      });
    }
    try {
      return analyseOrderAgainstMemory(db, id, memory.path, order, uploads);
    } catch (err) {
      if (err instanceof ClientResourceError) {
        app.log.error({ orderId: id, err: err.message }, 'memory analysis failed');
        return reply.code(503).send({
          error: 'the client’s memory cannot be read right now; please try again later',
        });
      }
      throw err;
    }
  });

  // Admin uploads final translated file(s); optionally marks delivered
  // in the same call (fields: markDelivered=true).
  app.post('/api/admin/orders/:id/deliver', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const order = getOrder(db, id);
    if (!order) return reply.code(404).send({ error: 'order not found' });

    let markDelivered = false;
    const files: UploadedPart[] = [];
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        files.push({
          filename: part.filename,
          contentType: part.mimetype,
          buffer: await part.toBuffer(),
        });
      } else if (part.fieldname === 'markDelivered') {
        markDelivered = String(part.value) === 'true';
      }
    }

    const actor = adminSessionActor(req);
    for (const file of files) {
      insertDeliveredFile(db, writeUpload('delivered', order.id, file), {
        actor,
        sha256: sha256(file.buffer),
      });
    }

    let updated = order;
    if (markDelivered) {
      try {
        updated = setStatus(db, id, 'delivered', {
          actor,
          note: 'final files delivered',
        });
      } catch (err) {
        if (err instanceof InvalidTransitionError) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
      const client = listClients(db).find((c) => c.id === order.clientId);
      if (client) {
        void Promise.resolve(
          notifications.notifyClient({
            kind: 'order_delivered',
            orderId: order.id,
            clientEmail: client.email,
          }),
        ).catch((err: unknown) =>
          app.log.error({ err, orderId: order.id }, 'notifyClient failed'),
        );
      }
    }

    return {
      order: serializeOrder(updated),
      deliveredFiles: listDeliveredFiles(db, id).map(serializeFile),
    };
  });

  // The printable quote (issue #179, solo-translator-spec.md D3): only for an order with a price,
  // and its total is that price. HTML the admin page opens from a blob; nothing is logged, since
  // it reads only what `order.priced` recorded.
  app.get('/api/admin/orders/:id/quote', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const order = getOrder(db, id);
    if (!order || order.price === null || order.wordCount === null) {
      return reply.code(404).send({ error: 'no priced order' });
    }
    const client = getClient(db, order.clientId);
    if (!client) return reply.code(404).send({ error: 'no priced order' });
    const files = listSourceFiles(db, id);
    const perFile = files.length > 0 && files.every((f) => f.confirmedWordCount !== null);
    const quote = quoteFor({
      srcLang: order.srcLang,
      tgtLangs: order.tgtLangs,
      wordCount: order.wordCount,
      price: order.price,
      fileWordCounts: perFile ? files.map((f) => f.confirmedWordCount!) : [],
      rates: listRatesForClient(db, order.clientId),
      rushPercent: order.rushPercent,
      bandWords: getOrderBandWords(db, id),
    });
    return reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(
        renderQuoteHtml({
          portalName: fill.name,
          clientName: client.name,
          orderId: order.id,
          currency,
          // The admin's own date when the page sends it (D5's reason), else the server's.
          issuedOn: isCalendarDate(String((req.query as { today?: unknown }).today))
            ? String((req.query as { today?: unknown }).today)
            : new Date().toISOString().slice(0, 10),
          deliveryDate: order.deliveryDate,
          quote,
        }),
      );
  });

  // The portal's default rush percentage (issue #160, §2b): what the pricing form pre-fills.
  // Only a default; the percentage an order was priced with is stored on the order.
  // Webhooks for order events (issue #425, portal-v0-spec.md §5a), behind the admin guard above.
  registerPortalWebhookRoutes(app, {
    db,
    actor: adminSessionActor,
    dispatcher,
    ...(options.webhooks?.resolve ? { resolve: options.webhooks.resolve } : {}),
    ...(options.webhooks?.isPublic ? { isPublic: options.webhooks.isPublic } : {}),
    ...(config.webhookPorts ? { allowedPorts: config.webhookPorts } : {}),
  });

  app.get('/api/admin/rush', async () => ({
    defaultPercent: getDefaultRushPercent(db),
    maxPercent: RUSH_PERCENT_MAX,
  }));

  // Body: `{ defaultPercent: <whole percentage> | null }`; null removes the default.
  app.put('/api/admin/rush', async (req, reply) => {
    const value = ((req.body ?? {}) as { defaultPercent?: unknown }).defaultPercent;
    if (value !== null && !isRushPercent(value)) {
      return reply.code(400).send({ error: RUSH_PERCENT_MESSAGE });
    }
    return {
      defaultPercent: setDefaultRushPercent(db, value),
      maxPercent: RUSH_PERCENT_MAX,
    };
  });

  // The translator's own due date on an order (issue #179, solo-translator-spec.md D4).
  app.put('/api/admin/orders/:id/due', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as { dueAt?: unknown };
    if (
      body.dueAt !== null &&
      (typeof body.dueAt !== 'string' || !isCalendarDate(body.dueAt))
    ) {
      return reply
        .code(400)
        .send({ error: 'dueAt must be a date written YYYY-MM-DD, or null' });
    }
    if (!getOrder(db, id)) return reply.code(404).send({ error: 'order not found' });
    return serializeOrder(
      setOrderDue(db, id, body.dueAt, { actor: adminSessionActor(req) }),
    );
  });

  // The deadline view (D5): open orders by due date against the admin's own today.
  app.get('/api/admin/deadlines', async (req, reply) => {
    const today = (req.query as { today?: unknown }).today;
    if (typeof today !== 'string' || !isCalendarDate(today)) {
      return reply.code(400).send({ error: 'today must be a date written YYYY-MM-DD' });
    }
    return deadlineAgenda(ordersWithClientNames(), today);
  });

  app.get('/api/admin/clients', async () => listClients(db));

  app.post('/api/admin/clients', async (req, reply) => {
    const input = checkClientInput(req.body);
    if ('problem' in input) return reply.code(400).send({ error: input.problem });
    try {
      return createClient(db, input.name, input.email);
    } catch (err) {
      // `client.email` is UNIQUE: say so, rather than a 500 for a form's most likely mistake.
      if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return reply
          .code(409)
          .send({ error: 'a client with this email address already exists' });
      }
      throw err;
    }
  });

  // A client contact's sign-in (issue #342, sso-spec.md §2b): public routes, no credential yet.
  registerContactSsoRoutes(app, {
    db,
    config,
    http: options.sso?.http ?? createSsoHttp(),
    now: options.sso?.now ?? (() => new Date()),
  });

  // A contact's one-time sign-in link (issue #342): returned once, kept only as its hash, shown to
  // the admin to pass on and never mailed. The page builds the address from it.
  app.post(
    '/api/admin/clients/:id/contacts/:contactId/signin-link',
    async (req, reply) => {
      const { id, contactId } = req.params as { id: string; contactId: string };
      const client = getClient(db, Number(id));
      if (!client) return reply.code(404).send({ error: 'client not found' });
      const token = issueContactSigninLink(
        db,
        client.id,
        Number(contactId),
        generateSessionToken(),
      );
      if (!token) return reply.code(404).send({ error: 'contact not found or disabled' });
      return { token };
    },
  );

  // The client's private link, on or off (issue #342). Off is refused until a contact can sign in.
  app.post('/api/admin/clients/:id/link', async (req, reply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') {
      return reply.code(400).send({ error: 'enabled must be true or false' });
    }
    try {
      const client = setClientLinkEnabled(
        db,
        Number((req.params as { id: string }).id),
        enabled,
      );
      if (!client) return reply.code(404).send({ error: 'client not found' });
      return client;
    } catch (err) {
      if (err instanceof LinkSwitchError)
        return reply.code(409).send({ error: err.message });
      throw err;
    }
  });

  // A client's contacts (issue #318, sso-spec.md §2b, phase A): who will sign in with Microsoft or
  // Google beside the private link. An address only; another client's contact is a 404.
  app.get('/api/admin/clients/:id/contacts', async (req, reply) => {
    const client = getClient(db, Number((req.params as { id: string }).id));
    if (!client) return reply.code(404).send({ error: 'client not found' });
    return listContacts(db, client.id);
  });

  app.post('/api/admin/clients/:id/contacts', async (req, reply) => {
    const client = getClient(db, Number((req.params as { id: string }).id));
    if (!client) return reply.code(404).send({ error: 'client not found' });
    const input = checkContactInput(req.body);
    if ('problem' in input) return reply.code(400).send({ error: input.problem });
    try {
      createContact(db, client.id, input.email);
    } catch (err) {
      if (err instanceof ContactTakenError) {
        return reply.code(409).send({ error: 'that address is already a contact' });
      }
      throw err;
    }
    return listContacts(db, client.id);
  });

  for (const [verb, disabled] of [
    ['disable', true],
    ['enable', false],
  ] as const) {
    app.post(`/api/admin/clients/:id/contacts/:contactId/${verb}`, async (req, reply) => {
      const { id, contactId } = req.params as { id: string; contactId: string };
      const client = getClient(db, Number(id));
      if (!client) return reply.code(404).send({ error: 'client not found' });
      if (!setContactDisabled(db, client.id, Number(contactId), disabled)) {
        return reply.code(404).send({ error: 'contact not found' });
      }
      return listContacts(db, client.id);
    });
  }

  // The match bands and their names (issue #159, §4c), for the rate form: portal-core's list.
  app.get('/api/admin/price-bands', async () =>
    PRICE_BANDS.map((band) => ({
      band,
      label: PRICE_BAND_LABELS[band],
      discountable: band !== 'no_match',
    })),
  );

  app.get('/api/admin/rates', async () => listRates(db));

  app.post('/api/admin/rates', async (req, reply) => {
    const input = checkRateInput(req.body);
    if ('problem' in input) return reply.code(400).send({ error: input.problem });
    setRate(db, input);
    return listRates(db);
  });

  // A client's own rates (issue #331, spec §3a): what it negotiated, in place of the defaults.
  // The answer carries both lists so the screen can show which rate a client is priced at.
  const clientRates = (clientId: number) => ({
    own: listClientRates(db, clientId),
    effective: listRatesForClient(db, clientId),
  });

  app.get('/api/admin/clients/:id/rates', async (req, reply) => {
    const client = getClient(db, Number((req.params as { id: string }).id));
    if (!client) return reply.code(404).send({ error: 'client not found' });
    return clientRates(client.id);
  });

  app.post('/api/admin/clients/:id/rates', async (req, reply) => {
    const client = getClient(db, Number((req.params as { id: string }).id));
    if (!client) return reply.code(404).send({ error: 'client not found' });
    const input = checkRateInput(req.body);
    if ('problem' in input) return reply.code(400).send({ error: input.problem });
    setClientRate(db, client.id, input);
    return clientRates(client.id);
  });

  // A client's plans (issue #220, spec §10): made and ended by the admin alone, never edited.
  const clientPlans = (clientId: number) => ({
    plans: listPlansForClient(db, clientId).map((p) =>
      planView(p, readPlanBalance(db, p)),
    ),
  });
  const ownPlan = (clientId: number, planId: string) => {
    const plan = getPlan(db, Number(planId));
    // Another client's plan is the 404 of a plan that does not exist.
    return plan && plan.clientId === clientId ? plan : null;
  };

  app.get('/api/admin/clients/:id/plans', async (req, reply) => {
    const client = getClient(db, Number((req.params as { id: string }).id));
    if (!client) return reply.code(404).send({ error: 'client not found' });
    return clientPlans(client.id);
  });

  app.post('/api/admin/clients/:id/plans', async (req, reply) => {
    const client = getClient(db, Number((req.params as { id: string }).id));
    if (!client) return reply.code(404).send({ error: 'client not found' });
    const input = parsePlanInput(req.body);
    if (typeof input === 'string') return reply.code(400).send({ error: input });
    try {
      createPlan(db, client.id, input, { actor: adminSessionActor(req) });
    } catch (err) {
      if (err instanceof PlanError) return reply.code(400).send({ error: err.message });
      throw err;
    }
    return reply.code(201).send(clientPlans(client.id));
  });

  app.post('/api/admin/clients/:id/plans/:planId/end', async (req, reply) => {
    const { id, planId } = req.params as { id: string; planId: string };
    const plan = ownPlan(Number(id), planId);
    if (!plan) return reply.code(404).send({ error: 'plan not found' });
    const { endedOn } = (req.body ?? {}) as { endedOn?: unknown };
    if (typeof endedOn !== 'string') {
      return reply.code(400).send({ error: 'endedOn must be a date written YYYY-MM-DD' });
    }
    try {
      endPlan(db, plan.id, endedOn, { actor: adminSessionActor(req) });
    } catch (err) {
      if (err instanceof PlanError) return reply.code(400).send({ error: err.message });
      throw err;
    }
    return clientPlans(plan.clientId);
  });

  // A plan's history as CSV (spec §10), the whole plan or one month (`?month=`, from 0).
  app.get('/api/admin/clients/:id/plans/:planId/history', async (req, reply) => {
    const { id, planId } = req.params as { id: string; planId: string };
    const plan = ownPlan(Number(id), planId);
    if (!plan) return reply.code(404).send({ error: 'plan not found' });
    const { month } = req.query as { month?: string };
    if (month !== undefined && !/^\d{1,3}$/.test(month)) {
      return reply
        .code(400)
        .send({ error: 'month must be a plan month, counted from 0' });
    }
    const history = exportPlanHistory(db, plan, {
      actor: adminSessionActor(req),
      ...(month === undefined ? {} : { month: Number(month) }),
    });
    const name = `plan-${plan.id}${month === undefined ? '' : `-month-${month}`}.csv`;
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', attachmentDisposition(name))
      .send(history.csv);
  });

  app.delete('/api/admin/clients/:id/rates/:srcLang/:tgtLang', async (req, reply) => {
    const { id, srcLang, tgtLang } = req.params as {
      id: string;
      srcLang: string;
      tgtLang: string;
    };
    const client = getClient(db, Number(id));
    if (!client) return reply.code(404).send({ error: 'client not found' });
    if (!removeClientRate(db, client.id, srcLang, tgtLang)) {
      return reply.code(404).send({ error: 'this client has no own rate for that pair' });
    }
    return clientRates(client.id);
  });

  return app;
}
