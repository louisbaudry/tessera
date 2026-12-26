/**
 * The isolation matrix (backlog #207, `planning/tenant-spec.md` §6 invariant 1): a session
 * of tenant A, on **every route the app registers**, against tenant B's project, memory,
 * glossary, roster, job, assignment, webhook, invitation, staff and consent, gets the
 * response a missing object gets: the same status and the same body.
 *
 * The routes are listed by the app itself (`onRoute`), never by hand, and each is looked up
 * in `ROUTES` below. A route registered without an entry fails `every route is classified`,
 * and an entry for a route that no longer exists fails it too. Every `/api/projects/:name`
 * route is probed without an entry, because a project route is exactly what the rule is
 * about: it is walked with B's project name and with `?tenant=<B>` (which only a grant
 * opens) and compared with a project nobody has.
 *
 * Two things keep a green run from meaning less than it says. A probe's control (the
 * missing object) must itself be a 404, so a request that is turned back by body
 * validation, which is the same for B's object and for a missing one, fails the test and
 * is given a body that gets past it. And after every probe has run, tenant B's own view of
 * its data is unchanged, which catches a write that answered 404 and happened anyway.
 *
 * The accounts are made so no tenant id equals its founder's account id.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hashPassword, type AuditActor } from '@cat-tool/core';
import {
  addVendor,
  createAccount,
  createVendorFile,
  getTenantForAccount,
  openPlatformDb,
  type Account,
  type Tenant,
} from '@cat-tool/db';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { ServerConfig } from './config.js';

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../fixtures/docx/form-minimal.docx',
);
const SETUP: AuditActor = { actor: { kind: 'system', name: 'test-setup' }, label: null };
const PUBLIC_ADDRESS = '93.184.216.34';

let dir: string;
let config: ServerConfig;
let app: FastifyInstance;
let routes: string[];
let carol: Account; // admin of tenant B, the owner of every object probed
let zed: Account; // a vendor on B's roster
let tenantB: Tenant;

/** What tenant B holds: the ids and names the probes ask for, and markers a list must not show. */
interface World {
  readonly project: string;
  readonly fileId: number;
  readonly segmentId: number;
  readonly tm: string;
  readonly jobId: string;
  readonly webhookId: number;
  readonly vendorInvitationId: number;
  readonly staffInvitationId: number;
  readonly assignmentId: number;
  readonly clientId: number;
  readonly connectorTokenId: number;
  readonly connectionId: number;
  readonly statementId: number;
  readonly markers: readonly string[];
}
let world: World;
let statementId: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-isolation-'));
  config = {
    port: 0,
    dbPath: join(dir, 'platform.sqlite'),
    storageRoot: join(dir, 'storage'),
    // So a chat host can sign in (backlog #381) and B can hold a connection to probe.
    publicOrigin: 'https://cat.example.org',
  };
  const platform = openPlatformDb(config.dbPath);
  const make = (name: string, role?: 'vendor') =>
    createAccount(platform, {
      email: `${name}@example.com`,
      passwordHash: hashPassword(`${name}-pw`),
      actor: SETUP,
      ...(role ? { role } : {}),
    });
  make('bob', 'vendor'); // a vendor first, so no tenant id equals its founder's account id
  make('alice'); // admin of tenant A, the session that probes
  carol = make('carol');
  zed = make('zed', 'vendor');
  tenantB = getTenantForAccount(platform, carol.id)!.tenant;
  platform.close();

  const rosterPath = join(config.storageRoot, tenantB.storageRoot, 'vendors.ctv');
  mkdirSync(dirname(rosterPath), { recursive: true });
  const roster = createVendorFile(rosterPath, { generator: 'test' });
  const zedOnB = addVendor(roster, { accountId: zed.id, actor: SETUP });
  // A statement of B's to probe (issue #158). Issuing one needs a delivered job, so the row is
  // written directly: a statement with no lines is all a probe needs to find.
  statementId = Number(
    roster
      .prepare(
        `INSERT INTO payable_statement (vendor_id, period_from, period_to, actor, actor_label, issued_at)
         VALUES (?, '2026-01-01', '2026-01-31', 'system:test-setup', NULL, '2026-02-01T00:00:00.000Z')`,
      )
      .run(zedOnB.id).lastInsertRowid,
  );
  roster.close();

  routes = [];
  app = await buildApp({
    config,
    logger: false,
    onRoute: (r) => routes.push(`${r.method} ${r.url}`),
    webhooks: {
      send: async () => ({ ok: true, httpStatus: 200, error: null }),
      resolve: async () => [PUBLIC_ADDRESS],
      tickMs: 0,
    },
  });
  world = await buildWorld();
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

// --- requests ----------------------------------------------------------

interface Req {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly url: string;
  readonly body?: unknown;
}
interface Res {
  readonly status: number;
  readonly body: string;
}

async function login(name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { email: `${name}@example.com`, password: `${name}-pw` },
  });
  return (res.json() as { token: string }).token;
}

async function send(token: string, req: Req): Promise<Res> {
  const res = await app.inject({
    method: req.method,
    url: req.url,
    headers: { authorization: `Bearer ${token}` },
    ...(req.body === undefined ? {} : { payload: req.body as object }),
  });
  return { status: res.statusCode, body: res.body };
}

async function sendOk<T>(token: string, req: Req, expected: number): Promise<T> {
  const res = await send(token, req);
  expect(res.status, `${req.method} ${req.url}: ${res.body}`).toBe(expected);
  return JSON.parse(res.body) as T;
}

const TMX =
  '<?xml version="1.0" encoding="UTF-8"?><tmx version="1.4"><header srclang="en" segtype="sentence" datatype="plaintext" adminlang="en" creationtool="t" creationtoolversion="1" o-tmf="t"/><body><tu><tuv xml:lang="en"><seg>Hello</seg></tuv><tuv xml:lang="de"><seg>Hallo</seg></tuv></tu></body></tmx>';

/** Gives tenant B one of each thing a route can name. */
async function buildWorld(): Promise<World> {
  const c = await login('carol');
  await sendOk(
    c,
    {
      method: 'POST',
      url: '/api/projects',
      body: { name: 'b-job', srcLang: 'en', tgtLang: 'de' },
    },
    201,
  );
  const form = new FormData();
  form.append('file', new Blob([readFileSync(FIXTURE)]), 'form-minimal.docx');
  const upload = await app.inject({
    method: 'POST',
    url: '/api/projects/b-job/files',
    headers: { authorization: `Bearer ${c}` },
    payload: form,
  });
  expect(upload.statusCode, upload.body).toBe(201);
  const fileId = (upload.json() as { file: { id: number } }).file.id;
  const segments = await sendOk<{ segments: Array<{ id: number }> }>(
    c,
    { method: 'GET', url: `/api/projects/b-job/files/${fileId}/segments` },
    200,
  );
  const segmentId = segments.segments[0]!.id;

  const tmForm = new FormData();
  tmForm.append('name', 'b-tm');
  tmForm.append('file', new Blob([TMX]), 'mem.tmx');
  const imported = await app.inject({
    method: 'POST',
    url: '/api/tms',
    headers: { authorization: `Bearer ${c}` },
    payload: tmForm,
  });
  expect(imported.statusCode, imported.body).toBe(202);
  const jobId = (imported.json() as { job: { id: string } }).job.id;
  for (let i = 0; i < 100; i++) {
    const job = await sendOk<{ state: string }>(
      c,
      { method: 'GET', url: `/api/jobs/${jobId}` },
      200,
    );
    if (job.state !== 'running') break;
    await new Promise((r) => setTimeout(r, 50));
  }

  await sendOk(
    c,
    { method: 'POST', url: '/api/glossaries', body: { name: 'b-gl' } },
    201,
  );
  const hook = await sendOk<{ webhook: { id: number } }>(
    c,
    {
      method: 'POST',
      url: '/api/webhooks',
      body: { url: 'https://hooks.example.com/b-hook' },
    },
    201,
  );
  const vendorInvite = await sendOk<{ invitation: { id: number } }>(
    c,
    { method: 'POST', url: '/api/invitations', body: { email: 'b-vendor@example.com' } },
    201,
  );
  const staffInvite = await sendOk<{ invitation: { id: number } }>(
    c,
    {
      method: 'POST',
      url: '/api/staff/invitations',
      body: { email: 'b-staff@example.com', role: 'pm' },
    },
    201,
  );
  // B's single sign-on policy, locks only (requiring SSO needs a link): its domain is a marker.
  await sendOk(
    c,
    {
      method: 'PUT',
      url: '/api/tenant/sso-policy',
      body: { requireSso: false, microsoftTid: null, googleHd: 'b-policy.example' },
    },
    200,
  );
  const clientId = 7;
  await sendOk(
    c,
    {
      method: 'PUT',
      url: `/api/clients/${clientId}/engine`,
      body: { consent: { tessera: true } },
    },
    200,
  );
  const offered = await sendOk<{ assignment: { id: number } }>(
    c,
    {
      method: 'POST',
      url: '/api/assignments',
      body: {
        project: 'b-job',
        channel: 'direct',
        vendors: [zed.id],
        deadline: '2026-03-10T17:00:00Z',
        instructions: 'Formal register.',
      },
    },
    201,
  );
  // B's connection to a chat assistant (backlog #378): its label is a marker.
  const connection = await sendOk<{ connection: { id: number } }>(
    c,
    { method: 'POST', url: '/api/connector-tokens', body: { label: 'b-connector' } },
    201,
  );
  // B's sign-in from a chat host (backlog #381): the client's name is a marker.
  const redirect = 'https://chat.example/callback';
  const verifier = 'v'.repeat(43);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const client = (
    await app.inject({
      method: 'POST',
      url: '/api/oauth/register',
      payload: { client_name: 'b-chat-host', redirect_uris: [redirect] },
    })
  ).json() as { client_id: string };
  const answer = await sendOk<{ redirect: string }>(
    c,
    {
      method: 'POST',
      url: '/api/oauth/consent',
      body: {
        client_id: client.client_id,
        redirect_uri: redirect,
        code_challenge: challenge,
        allow: true,
      },
    },
    200,
  );
  const exchanged = await app.inject({
    method: 'POST',
    url: '/api/oauth/token',
    payload: {
      grant_type: 'authorization_code',
      code: new URL(answer.redirect).searchParams.get('code'),
      client_id: client.client_id,
      redirect_uri: redirect,
      code_verifier: verifier,
    },
  });
  expect(exchanged.statusCode, exchanged.body).toBe(200);
  const { connections } = await sendOk<{ connections: { id: number }[] }>(
    c,
    { method: 'GET', url: '/api/connections' },
    200,
  );
  return {
    project: 'b-job',
    fileId,
    segmentId,
    tm: 'b-tm',
    jobId,
    webhookId: hook.webhook.id,
    vendorInvitationId: vendorInvite.invitation.id,
    staffInvitationId: staffInvite.invitation.id,
    assignmentId: offered.assignment.id,
    clientId,
    connectorTokenId: connection.connection.id,
    connectionId: connections[0]!.id,
    statementId,
    markers: [
      'b-connector',
      'b-chat-host',
      'b-job',
      'b-tm',
      'b-gl',
      'b-hook',
      'b-vendor@',
      'b-staff@',
      'carol@',
      'zed@',
      'b-policy',
    ],
  };
}

// --- the table ---------------------------------------------------------

/** A request for B's object, and the same request for one that does not exist. */
interface Pair {
  readonly actual: Req;
  readonly missing: Req;
  /** What B's id looks like in `actual`'s answer, if it is echoed; replaced by the control's before comparing. */
  readonly echo?: readonly [actual: string, missing: string];
  /** What the control answers: 404 unless a missing object is not an error (a client number is a plain default). */
  readonly status?: number;
}

type Entry =
  | { readonly kind: 'public'; readonly why: string }
  | { readonly kind: 'own'; readonly why: string; readonly req?: Req }
  | { readonly kind: 'list' }
  | { readonly kind: 'object'; readonly pairs: (w: World) => Pair[] };

/** `?tenant=<B>` is the one thing a request names, and only a grant opens it. */
const asTenantB = (url: string): string =>
  `${url}${url.includes('?') ? '&' : '?'}tenant=${tenantB.id}`;

const assignmentVerbs = [
  'accept',
  'claim',
  'decline',
  'deliver',
  'payment',
  'payment/reopen',
  'review',
  'rework',
  'start',
] as const;

const ROUTES: Record<string, Entry> = {
  // Before a session exists, or about nothing but the session's own account.
  'POST /api/login': { kind: 'public', why: 'no session yet' },
  'POST /api/invitations/open': { kind: 'public', why: 'a link, not a session' },
  'POST /api/invitations/accept': { kind: 'public', why: 'a link, not a session' },
  'POST /api/invitations/join-signin': {
    kind: 'public',
    why: 'a link and the invitee’s own password, not a session',
  },
  'POST /api/staff-invitations/open': { kind: 'public', why: 'a link, not a session' },
  'POST /api/staff-invitations/accept': { kind: 'public', why: 'a link, not a session' },
  'POST /api/staff-invitations/sso/start': {
    kind: 'public',
    why: 'a link, not a session',
  },
  'POST /api/staff-invitations/sso/accept': {
    kind: 'public',
    why: 'a link and a one-time code',
  },
  'POST /api/invitations/sso/start': { kind: 'public', why: 'a link, not a session' },
  'POST /api/invitations/sso/accept': {
    kind: 'public',
    why: 'a link and a one-time code',
  },
  'POST /api/invitations/sso/join-start': {
    kind: 'public',
    why: 'a link, not a session',
  },
  'POST /api/invitations/sso/join': { kind: 'public', why: 'a link and a one-time code' },
  'GET /api/tenant/sso-policy': { kind: 'list' },
  'PUT /api/tenant/sso-policy': {
    kind: 'own',
    why: 'the caller’s own tenant’s policy',
    req: {
      method: 'PUT',
      url: '/api/tenant/sso-policy',
      body: { requireSso: false, microsoftTid: null, googleHd: 'a-policy.example' },
    },
  },
  'POST /api/invitations/join': {
    kind: 'own',
    why: 'the signed-in account joins by a link; a link is the tenant’s own',
    req: { method: 'POST', url: '/api/invitations/join', body: { token: 'nope' } },
  },
  // Sign-in with Microsoft 365 or Google (backlog #214): the callback host's one route and the
  // tenant host's two, none of which has a session; the links a signed-in account holds are its own.
  'GET /api/login/sso/providers': {
    kind: 'public',
    why: 'a login screen asks, with no session',
  },
  'POST /api/login/sso/start': { kind: 'public', why: 'no session yet' },
  'GET /api/login/sso/callback': {
    kind: 'public',
    why: 'the provider’s redirect, on the neutral callback host, with no session',
  },
  'POST /api/login/sso/redeem': { kind: 'public', why: 'a one-time code, not a session' },
  'GET /api/me/identities': { kind: 'own', why: 'the caller’s own linked accounts' },
  'POST /api/me/identities/start': {
    kind: 'own',
    why: 'starts a link for the caller’s own account',
    req: { method: 'POST', url: '/api/me/identities/start', body: {} },
  },
  'POST /api/me/identities/redeem': {
    kind: 'own',
    why: 'links to the caller’s own account, and only the account that started it',
    req: {
      method: 'POST',
      url: '/api/me/identities/redeem',
      body: { code: 'nope', binding: 'a-browser-secret-0123456789' },
    },
  },
  'DELETE /api/me/identities/:id': {
    kind: 'own',
    why: 'the caller’s own link, another account’s is a 404',
    req: { method: 'DELETE', url: '/api/me/identities/999999' },
  },
  'POST /api/logout': { kind: 'own', why: 'ends the caller’s own session' },
  'GET /api/me': { kind: 'own', why: 'the caller’s own account' },

  // Lists and reads that name no object: they must not show B's.
  'GET /api/projects': { kind: 'list' },
  'GET /api/tms': { kind: 'list' },
  'GET /api/glossaries': { kind: 'list' },
  'GET /api/jobs': { kind: 'list' },
  'GET /api/invitations': { kind: 'list' },
  'GET /api/staff': { kind: 'list' },
  'GET /api/audit': { kind: 'list' },
  'GET /api/ai-spend': { kind: 'list' },
  'GET /api/margins': { kind: 'list' },
  'GET /api/webhooks': { kind: 'list' },
  'GET /api/webhooks/reminders': { kind: 'list' },
  'GET /api/error-scoring': { kind: 'list' },
  'GET /api/vendors': { kind: 'list' },
  'GET /api/vendors/eligibility': { kind: 'list' },
  'GET /api/vendors/estimates': { kind: 'list' },
  'GET /api/assignments': { kind: 'list' },
  'GET /api/client-pools': { kind: 'list' },
  'GET /api/payables': { kind: 'list' },
  'GET /api/payables.csv': { kind: 'list' },
  'GET /api/vendor/feed': { kind: 'list' },
  'GET /api/vendor/capacity': { kind: 'list' },
  'GET /api/vendor/job': { kind: 'list' },
  'GET /api/vendor/payments': { kind: 'list' },
  'GET /api/statements': { kind: 'list' },
  'GET /api/vendor/statements': { kind: 'list' },
  'POST /api/statements': {
    kind: 'own',
    why: 'issues on the caller’s own roster, for a vendor on it',
    req: {
      method: 'POST',
      url: '/api/statements',
      body: { vendor: 1, from: '2026-01-01', to: '2026-01-31' },
    },
  },

  // Writes that name no object of B's: they act on the caller's own tenant. Sent with
  // nothing that would make one valid, they cannot make anything in B; the snapshot after
  // the run proves B is unchanged.
  'POST /api/projects': {
    kind: 'own',
    why: 'creates in the caller’s tenant',
    req: {
      method: 'POST',
      url: '/api/projects',
      body: { name: 'b-job', srcLang: 'en', tgtLang: 'de' },
    },
  },
  'POST /api/tms': {
    kind: 'own',
    why: 'imports into the caller’s tenant',
    req: { method: 'POST', url: '/api/tms', body: {} },
  },
  'POST /api/glossaries': {
    kind: 'own',
    why: 'creates in the caller’s tenant',
    req: { method: 'POST', url: '/api/glossaries', body: { name: 'b-gl' } },
  },
  'POST /api/vendors': {
    kind: 'own',
    why: 'adds to the caller’s roster',
    req: { method: 'POST', url: '/api/vendors', body: { account: 1 } },
  },
  'POST /api/invitations': {
    kind: 'own',
    why: 'invites for the caller’s tenant',
    req: { method: 'POST', url: '/api/invitations', body: { email: 'x@example.com' } },
  },
  'POST /api/staff/invitations': {
    kind: 'own',
    why: 'invites for the caller’s tenant',
    req: {
      method: 'POST',
      url: '/api/staff/invitations',
      body: { email: 'x@example.com', role: 'pm' },
    },
  },
  'POST /api/webhooks': {
    kind: 'own',
    why: 'registers for the caller’s tenant',
    req: {
      method: 'POST',
      url: '/api/webhooks',
      body: { url: 'https://hooks.example.com/a' },
    },
  },
  'PUT /api/error-scoring': {
    kind: 'own',
    why: 'sets the caller’s tenant’s error scoring',
    req: {
      method: 'PUT',
      url: '/api/error-scoring',
      body: { weights: { minor: 1, major: 4, critical: 9 }, passMark: null },
    },
  },
  'PUT /api/webhooks/reminders': {
    kind: 'own',
    why: 'sets the caller’s tenant’s lead time',
    req: { method: 'PUT', url: '/api/webhooks/reminders', body: { leadHours: 5 } },
  },
  'PUT /api/vendor/time-off': {
    kind: 'own',
    why: 'the vendor’s own time off',
    req: { method: 'PUT', url: '/api/vendor/time-off', body: { timeOff: [] } },
  },
  'PUT /api/vendor/capacity': {
    kind: 'own',
    why: 'the vendor’s own capacity',
    req: { method: 'PUT', url: '/api/vendor/capacity', body: {} },
  },
  'POST /api/assignments/reconcile': {
    kind: 'own',
    why: 'mends the caller’s tenant’s grants',
    req: { method: 'POST', url: '/api/assignments/reconcile' },
  },
  'POST /api/assignments': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: { method: 'POST', url: '/api/assignments', body: offer(w.project) },
        missing: { method: 'POST', url: '/api/assignments', body: offer('b-ghost') },
        echo: [w.project, 'b-ghost'],
      },
    ],
  },

  // An id or a name of B's, against one nobody has.
  'GET /api/jobs/:id': jobEntry('GET'),
  'DELETE /api/jobs/:id': jobEntry('DELETE'),
  'POST /api/tms/:slug/stale-scan': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: {
          method: 'POST',
          url: `/api/tms/${w.tm}/stale-scan`,
          body: { glossary: 'b-gl', srcLang: 'en', tgtLang: 'de' },
        },
        missing: {
          method: 'POST',
          url: '/api/tms/b-gone/stale-scan',
          body: { glossary: 'b-gl', srcLang: 'en', tgtLang: 'de' },
        },
        echo: [w.tm, 'b-gone'],
      },
    ],
  },
  'POST /api/glossaries/:name/import-tbx': {
    kind: 'object',
    pairs: () => [
      {
        actual: {
          method: 'POST',
          url: '/api/glossaries/b-gl/import-tbx',
          body: { tbx: '<martif><text><body/></text></martif>', srcLang: 'en' },
        },
        missing: {
          method: 'POST',
          url: '/api/glossaries/b-gone/import-tbx',
          body: { tbx: '<martif><text><body/></text></martif>', srcLang: 'en' },
        },
        echo: ['b-gl', 'b-gone'],
      },
    ],
  },
  'POST /api/glossaries/:name/import': {
    kind: 'object',
    pairs: () => [
      {
        actual: {
          method: 'POST',
          url: '/api/glossaries/b-gl/import',
          body: { csv: 'term,lang,rendering\nsource,uk,x\n', srcLang: 'en' },
        },
        missing: {
          method: 'POST',
          url: '/api/glossaries/b-gone/import',
          body: { csv: 'term,lang,rendering\nsource,uk,x\n', srcLang: 'en' },
        },
        echo: ['b-gl', 'b-gone'],
      },
    ],
  },
  // The chat connector (backlog #378). The token routes are the session's own account's; the
  // endpoint itself takes a connector token and never a session, so a session's probe of it is
  // a 401 whatever it names, and `connector.test.ts` holds what a token can see.
  'POST /api/connector-tokens': {
    kind: 'own',
    why: 'makes a token for the caller’s own account',
    req: { method: 'POST', url: '/api/connector-tokens', body: { label: 'a-own' } },
  },
  'GET /api/connector-tokens': { kind: 'list' },
  'DELETE /api/connector-tokens/:id': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: { method: 'DELETE', url: `/api/connector-tokens/${w.connectorTokenId}` },
        missing: { method: 'DELETE', url: '/api/connector-tokens/9999' },
      },
    ],
  },
  'POST /api/mcp': { kind: 'own', why: 'a connector token, never a session: a 401 here' },
  'GET /api/mcp': { kind: 'own', why: 'a connector token, never a session: a 401 here' },
  'DELETE /api/mcp': {
    kind: 'own',
    why: 'a connector token, never a session: a 401 here',
  },
  // Sign-in from a chat host (backlog #381). The metadata and the three steps a chat host takes
  // before anyone is signed in to it are public; the consent page's two routes name a
  // registered client, which is a stranger's claim and no tenant's object; a connection is
  // the caller's own.
  'GET /.well-known/oauth-protected-resource': {
    kind: 'public',
    why: 'metadata: where the connector signs people in',
  },
  'GET /.well-known/oauth-protected-resource/api/mcp': {
    kind: 'public',
    why: 'metadata: where the connector signs people in',
  },
  'GET /.well-known/oauth-authorization-server': {
    kind: 'public',
    why: 'metadata: the sign-in endpoints',
  },
  'POST /api/oauth/register': { kind: 'public', why: 'a chat host, before any sign-in' },
  'GET /api/oauth/authorize': {
    kind: 'public',
    why: 'a browser on its way to the consent page; decides nothing',
  },
  'POST /api/oauth/token': {
    kind: 'public',
    why: 'a one-time code or a refresh token, not a session',
  },
  'GET /api/oauth/request': {
    kind: 'own',
    why: 'names a registered client, which belongs to no tenant',
  },
  'POST /api/oauth/consent': {
    kind: 'own',
    why: 'the caller consents for their own account, to a client that belongs to no tenant',
  },
  'GET /api/connections': { kind: 'list' },
  'DELETE /api/connections/:id': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: { method: 'DELETE', url: `/api/connections/${w.connectionId}` },
        missing: { method: 'DELETE', url: '/api/connections/9999' },
      },
    ],
  },
  'DELETE /api/webhooks/:id': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: { method: 'DELETE', url: `/api/webhooks/${w.webhookId}` },
        missing: { method: 'DELETE', url: '/api/webhooks/9999' },
        echo: [String(w.webhookId), '9999'],
      },
    ],
  },
  'POST /api/webhooks/:id/test': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: { method: 'POST', url: `/api/webhooks/${w.webhookId}/test` },
        missing: { method: 'POST', url: '/api/webhooks/9999/test' },
        echo: [String(w.webhookId), '9999'],
      },
    ],
  },
  'PUT /api/webhooks/:id/events': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: {
          method: 'PUT',
          url: `/api/webhooks/${w.webhookId}/events`,
          body: { events: ['payable.locked'] },
        },
        missing: {
          method: 'PUT',
          url: '/api/webhooks/9999/events',
          body: { events: ['payable.locked'] },
        },
        echo: [String(w.webhookId), '9999'],
      },
    ],
  },
  'GET /api/webhooks/:id/failed': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: { method: 'GET', url: `/api/webhooks/${w.webhookId}/failed` },
        missing: { method: 'GET', url: '/api/webhooks/9999/failed' },
        echo: [String(w.webhookId), '9999'],
      },
    ],
  },
  'POST /api/webhooks/:id/redeliver': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: {
          method: 'POST',
          url: `/api/webhooks/${w.webhookId}/redeliver`,
          body: {},
        },
        missing: { method: 'POST', url: '/api/webhooks/9999/redeliver', body: {} },
        echo: [String(w.webhookId), '9999'],
      },
    ],
  },
  'POST /api/invitations/:id/revoke': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: {
          method: 'POST',
          url: `/api/invitations/${w.vendorInvitationId}/revoke`,
        },
        missing: { method: 'POST', url: '/api/invitations/9999/revoke' },
        echo: [String(w.vendorInvitationId), '9999'],
      },
    ],
  },
  'POST /api/staff/invitations/:id/revoke': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: {
          method: 'POST',
          url: `/api/staff/invitations/${w.staffInvitationId}/revoke`,
        },
        missing: { method: 'POST', url: '/api/staff/invitations/9999/revoke' },
        echo: [String(w.staffInvitationId), '9999'],
      },
    ],
  },
  'PUT /api/staff/:accountId': {
    kind: 'object',
    pairs: () => [
      {
        actual: { method: 'PUT', url: `/api/staff/${carol.id}`, body: { role: 'pm' } },
        missing: { method: 'PUT', url: '/api/staff/9999', body: { role: 'pm' } },
        echo: [String(carol.id), '9999'],
      },
    ],
  },
  'DELETE /api/staff/:accountId': {
    kind: 'object',
    pairs: () => [
      {
        actual: { method: 'DELETE', url: `/api/staff/${carol.id}` },
        missing: { method: 'DELETE', url: '/api/staff/9999' },
        echo: [String(carol.id), '9999'],
      },
    ],
  },
  'GET /api/vendors/:accountId/rates': {
    kind: 'object',
    pairs: () => [
      {
        actual: { method: 'GET', url: `/api/vendors/${zed.id}/rates` },
        missing: { method: 'GET', url: '/api/vendors/9999/rates' },
        echo: [String(zed.id), '9999'],
      },
    ],
  },
  'PUT /api/vendors/:accountId/rates': {
    kind: 'object',
    pairs: () => [
      {
        actual: { method: 'PUT', url: `/api/vendors/${zed.id}/rates`, body: {} },
        missing: { method: 'PUT', url: '/api/vendors/9999/rates', body: {} },
        echo: [String(zed.id), '9999'],
      },
    ],
  },
  'GET /api/vendors/:accountId/competences': {
    kind: 'object',
    pairs: () => [
      {
        actual: { method: 'GET', url: `/api/vendors/${zed.id}/competences` },
        missing: { method: 'GET', url: '/api/vendors/9999/competences' },
        echo: [String(zed.id), '9999'],
      },
    ],
  },
  'POST /api/vendors/:accountId/competences': {
    kind: 'object',
    pairs: () => [
      {
        actual: { method: 'POST', url: `/api/vendors/${zed.id}/competences`, body: {} },
        missing: { method: 'POST', url: '/api/vendors/9999/competences', body: {} },
        echo: [String(zed.id), '9999'],
      },
    ],
  },
  'POST /api/vendors/:accountId/competences/:id/withdraw': {
    kind: 'object',
    pairs: () => [
      {
        actual: { method: 'POST', url: `/api/vendors/${zed.id}/competences/1/withdraw` },
        missing: { method: 'POST', url: '/api/vendors/9999/competences/1/withdraw' },
        echo: [String(zed.id), '9999'],
      },
    ],
  },
  'GET /api/statements/:id': statementEntry('GET', ''),
  'GET /api/statements/:id/csv': statementEntry('GET', '/csv'),
  'POST /api/statements/:id/withdraw': statementEntry('POST', '/withdraw'),
  'POST /api/vendor/statements/:id/confirm': statementEntry(
    'POST',
    '/confirm',
    'vendor/',
  ),
  'POST /api/vendor/statements/:id/dispute': statementEntry(
    'POST',
    '/dispute',
    'vendor/',
  ),
  'GET /api/assignments/:id': assignmentEntry('GET', ''),
  'GET /api/assignments/:id/offer': assignmentEntry('GET', '/offer'),
  'GET /api/assignments/:id/process-record': assignmentEntry('GET', '/process-record'),
  ...Object.fromEntries(
    assignmentVerbs.map((verb) => [
      `POST /api/assignments/:id/${verb}`,
      assignmentEntry('POST', `/${verb}`),
    ]),
  ),

  // A client number is the tenant's own: the same number is two clients, so A reads a client
  // nobody has configured, never B's consent.
  'GET /api/clients/:clientId/engine': {
    kind: 'object',
    pairs: (w) => [
      {
        actual: { method: 'GET', url: `/api/clients/${w.clientId}/engine` },
        missing: { method: 'GET', url: '/api/clients/8/engine' },
        echo: [String(w.clientId), '8'],
        status: 200,
      },
    ],
  },
  'PUT /api/clients/:clientId/engine': {
    kind: 'own',
    why: 'a number the caller typed, in the caller’s tenant',
    req: {
      method: 'PUT',
      url: '/api/clients/7/engine',
      body: { consent: { deepl: true } },
    },
  },
  'PUT /api/client-pools/:clientId': {
    kind: 'own',
    why: 'a number the caller typed, in the caller’s roster',
    req: { method: 'PUT', url: '/api/client-pools/7', body: { vendors: [] } },
  },
};

const offer = (project: string) => ({
  project,
  channel: 'direct',
  vendors: [1],
  deadline: '2026-03-10T17:00:00Z',
  instructions: 'x',
});

function jobEntry(method: 'GET' | 'DELETE'): Entry {
  return {
    kind: 'object',
    pairs: (w) => [
      {
        actual: { method, url: `/api/jobs/${w.jobId}` },
        missing: { method, url: '/api/jobs/not-a-job' },
        echo: [w.jobId, 'not-a-job'],
      },
    ],
  };
}

/** A statement of B's (issue #158), by the caller's own roster and by naming B as a stranger. */
function statementEntry(method: 'GET' | 'POST', suffix: string, side = ''): Entry {
  return {
    kind: 'object',
    pairs: (w) => {
      const body = method === 'POST' ? { body: { note: 'probe' } } : {};
      const pair = (query: (u: string) => string): Pair => ({
        actual: {
          method,
          url: query(`/api/${side}statements/${w.statementId}${suffix}`),
          ...body,
        },
        missing: { method, url: query(`/api/${side}statements/9999${suffix}`), ...body },
        echo: [String(w.statementId), '9999'],
      });
      return [pair((u) => u), pair(asTenantB)];
    },
  };
}

function assignmentEntry(method: 'GET' | 'POST', suffix: string): Entry {
  return {
    kind: 'object',
    pairs: (w) => {
      const body =
        method === 'POST' ? { body: { paidOn: '2026-03-12', note: 'probe' } } : {};
      const pair = (query: (u: string) => string): Pair => ({
        actual: {
          method,
          url: query(`/api/assignments/${w.assignmentId}${suffix}`),
          ...body,
        },
        missing: { method, url: query(`/api/assignments/9999${suffix}`), ...body },
        echo: [String(w.assignmentId), '9999'],
      });
      // by the caller's own roster, and by naming B's tenant as a stranger to it
      return [pair((u) => u), pair(asTenantB)];
    },
  };
}

// --- project routes: probed without an entry ---------------------------

const PROJECT_ROUTE = /^[A-Z]+ \/api\/projects\/:name(\/|$)/;

const PARAMS: Record<string, (w: World) => string> = {
  ':fileId': (w) => String(w.fileId),
  ':segmentId': (w) => String(w.segmentId),
  ':id': () => '1',
  ':refId': () => '1',
  ':rule': () => 'tag.missing',
};

/** A project route's request for the project `name`, with every other parameter filled. */
function projectRequest(route: string, name: string, w: World): Req {
  const [method, pattern] = route.split(' ') as [Req['method'], string];
  let url = pattern.replace(':name', name);
  for (const [param, value] of Object.entries(PARAMS)) url = url.replace(param, value(w));
  // `{}` for every write: nothing here may depend on the body being good, because the
  // control (a missing project) must be a 404 for the probe to count.
  return method === 'GET' || method === 'DELETE'
    ? { method, url }
    : { method, url, body: {} };
}

const normalise = (res: Res, from: string, to: string): Res => ({
  status: res.status,
  body: res.body.split(from).join(to),
});

// --- the tests ---------------------------------------------------------

/** Fastify adds a HEAD for every GET and answers OPTIONS itself: neither is a route of ours. */
const registeredRoutes = (): string[] =>
  routes.filter((r) => !r.startsWith('HEAD ') && !r.startsWith('OPTIONS '));

describe('the matrix covers every route the app registers', () => {
  it('every route is classified, and no entry names a route that is gone', () => {
    const registered = registeredRoutes();
    const known = new Set(Object.keys(ROUTES));
    const unclassified = registered.filter(
      (r) => !known.has(r) && !PROJECT_ROUTE.test(r),
    );
    expect(unclassified, 'add each of these to ROUTES (isolation.test.ts)').toEqual([]);
    const stale = [...known].filter((k) => !registered.includes(k));
    expect(stale, 'these ROUTES entries name no registered route').toEqual([]);
    const shadowed = [...known].filter((k) => PROJECT_ROUTE.test(k));
    expect(shadowed, 'project routes are probed without an entry').toEqual([]);
  });
});

describe('a session of tenant A, against tenant B', () => {
  it('gets what a missing object gets, on every route', async () => {
    const a = await login('alice');
    const c = await login('carol');
    const before = await viewOf(c);
    const failures: string[] = [];
    let probes = 0;

    const compare = async (
      label: string,
      actual: Req,
      missing: Req,
      echo: readonly [string, string],
      expected = 404,
    ) => {
      const got = await send(a, actual);
      const want = normalise(await send(a, missing), echo[1], echo[0]);
      probes++;
      if (want.status !== expected) {
        failures.push(
          `${label}: the control is ${want.status}, not ${expected} (${want.body.slice(0, 120)}): give the probe a body that gets past validation`,
        );
      } else if (got.status !== want.status || got.body !== want.body) {
        failures.push(
          `${label}: B's object answered ${got.status} ${got.body.slice(0, 160)}; a missing one answers ${want.status} ${want.body.slice(0, 160)}`,
        );
      }
    };

    for (const route of registeredRoutes().filter((r) => PROJECT_ROUTE.test(r))) {
      for (const query of [(u: string) => u, asTenantB]) {
        const actual = projectRequest(route, world.project, world);
        const missing = projectRequest(route, 'b-ghost', world);
        await compare(
          `${route}${query === asTenantB ? ' ?tenant=B' : ''}`,
          { ...actual, url: query(actual.url) },
          { ...missing, url: query(missing.url) },
          [world.project, 'b-ghost'],
        );
      }
    }

    for (const [route, entry] of Object.entries(ROUTES)) {
      if (entry.kind === 'object') {
        for (const pair of entry.pairs(world)) {
          await compare(
            route,
            pair.actual,
            pair.missing,
            pair.echo ?? ['', ''],
            pair.status,
          );
        }
      } else if (entry.kind === 'list') {
        const [method, url] = route.split(' ') as [Req['method'], string];
        // The two vendor reads take a project by name: ask for B's, which A's storage lacks.
        const query =
          url === '/api/vendors/eligibility' || url === '/api/vendors/estimates'
            ? `${url}?project=${world.project}`
            : url;
        const res = await send(a, { method, url: query });
        probes++;
        const shown = world.markers.filter((m) => res.body.includes(m));
        if (shown.length > 0) failures.push(`${route} shows B's ${shown.join(', ')}`);
      }
    }

    // Last, because they make things in A's own tenant, and an id or a name A holds is
    // not B's to be mistaken for: every probe above ran against an A with nothing in it.
    for (const entry of Object.values(ROUTES)) {
      if (entry.kind === 'own' && entry.req) {
        await send(a, entry.req);
        probes++;
      }
    }

    expect(failures).toEqual([]);
    expect(probes).toBeGreaterThan(120);
    // writes that answered 404 and happened anyway would show here
    expect(await viewOf(c)).toEqual(before);
  });

  it('is told the same of a client number that only B configured', async () => {
    const a = await login('alice');
    const mine = await send(a, {
      method: 'GET',
      url: `/api/clients/${world.clientId}/engine`,
    });
    expect(mine.status).toBe(200);
    expect(mine.body).not.toContain('true');
  });
});

/** Tenant B's own view of what it holds: whatever A's probes did, this is what B reads. */
async function viewOf(token: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const url of [
    '/api/projects',
    '/api/tms',
    '/api/glossaries',
    '/api/jobs',
    '/api/invitations',
    '/api/staff',
    '/api/webhooks',
    '/api/vendors',
    '/api/assignments',
    '/api/projects/b-job',
    `/api/projects/b-job/files/${world.fileId}/segments`,
    `/api/clients/${world.clientId}/engine`,
  ]) {
    out[url] = (await send(token, { method: 'GET', url })).body;
  }
  return out;
}
