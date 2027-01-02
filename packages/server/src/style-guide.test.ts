/**
 * A project's style guide through Fastify's `inject` (issue #148, `translation-engine-spec.md`
 * D44): staff save versions, every reader of the project reads the one in force, a grantee
 * included, and only staff see the history or write.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hashPassword, type AuditActor } from '@cat-tool/core';
import {
  createAccount,
  grantProjectAuthorization,
  openPlatformDb,
  type Account,
} from '@cat-tool/db';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { ServerConfig } from './config.js';
import { tenantOf } from './tenant.fixture.js';

const SETUP: AuditActor = { actor: { kind: 'system', name: 'test-setup' }, label: null };
const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../fixtures/xliff/basic.en-de.xlf',
);

let dir: string;
let config: ServerConfig;
let app: FastifyInstance;
let alice: Account; // staff (admin) of the tenant that owns `job`
let bob: Account; // a vendor, on a grant to `job`

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-style-guide-'));
  config = {
    port: 0,
    dbPath: join(dir, 'platform.sqlite'),
    storageRoot: join(dir, 'storage'),
  };
  const platform = openPlatformDb(config.dbPath);
  const make = (name: string, extra: Record<string, unknown> = {}) =>
    createAccount(platform, {
      email: `${name}@example.com`,
      passwordHash: hashPassword(`${name}-pw`),
      actor: SETUP,
      ...extra,
    });
  bob = make('bob', { role: 'vendor' });
  alice = make('alice');
  make('dave', { joinTenant: { tenantId: tenantOf(config, alice).id, role: 'pm' } });
  platform.close();
  app = await buildApp({ config, logger: false });
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

async function login(name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { email: `${name}@example.com`, password: `${name}-pw` },
  });
  return (res.json() as { token: string }).token;
}
const as = (token: string) => ({ authorization: `Bearer ${token}` });

/** Alice's project `job` with one XLIFF file, Bob granted on it. */
async function seed(): Promise<void> {
  const token = await login('alice');
  const made = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: as(token),
    payload: { name: 'job', srcLang: 'en', tgtLang: 'de' },
  });
  expect(made.statusCode, made.body).toBe(201);
  const form = new FormData();
  form.append('file', new Blob([readFileSync(FIXTURE)]), 'basic.en-de.xlf');
  const up = await app.inject({
    method: 'POST',
    url: '/api/projects/job/files',
    headers: as(token),
    payload: form,
  });
  expect(up.statusCode, up.body).toBe(201);
  const platform = openPlatformDb(config.dbPath);
  grantProjectAuthorization(platform, {
    accountId: bob.id,
    project: { tenantId: tenantOf(config, alice).id, name: 'job' },
    scope: 'assigned_translator',
    actor: SETUP,
  });
  platform.close();
}

const bobQuery = () => `?tenant=${tenantOf(config, alice).id}`;
const read = (token: string, query = '') =>
  app.inject({
    method: 'GET',
    url: `/api/projects/job/style-guide${query}`,
    headers: as(token),
  });
const write = (token: string, payload: unknown, query = '') =>
  app.inject({
    method: 'PUT',
    url: `/api/projects/job/style-guide${query}`,
    headers: as(token),
    payload: payload as Record<string, unknown>,
  });

describe('the style guide routes', () => {
  it('lets staff save versions and every reader, a grantee too, read the one in force', async () => {
    await seed();
    const aliceToken = await login('alice');
    const daveToken = await login('dave');
    const bobToken = await login('bob');
    expect((await read(aliceToken)).json()).toEqual({
      version: null,
      text: '',
      updatedAt: null,
    });
    const saved = await write(aliceToken, {
      text: 'Use the formal address.',
      baseVersion: null,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const v1 = (saved.json() as { version: number }).version;
    // A pm is staff: `manage` is theirs.
    const again = await write(daveToken, {
      text: 'Use the informal address.',
      baseVersion: v1,
    });
    expect(again.statusCode, again.body).toBe(200);
    const v2 = (again.json() as { version: number }).version;

    const bobs = await read(bobToken, bobQuery());
    expect(bobs.statusCode).toBe(200);
    expect(bobs.json()).toMatchObject({ version: v2, text: 'Use the informal address.' });
    expect(Object.keys(bobs.json() as object).sort()).toEqual([
      'text',
      'updatedAt',
      'version',
    ]);

    const versions = await app.inject({
      method: 'GET',
      url: '/api/projects/job/style-guide/versions',
      headers: as(aliceToken),
    });
    expect(
      (versions.json() as { versions: Array<{ version: number }> }).versions.map(
        (v) => v.version,
      ),
    ).toEqual([v2, v1]);
  });

  it('refuses a grantee every write and the version history', async () => {
    await seed();
    const bobToken = await login('bob');
    expect(
      (await write(bobToken, { text: 'Mine.', baseVersion: null }, bobQuery()))
        .statusCode,
    ).toBe(403);
    const history = await app.inject({
      method: 'GET',
      url: `/api/projects/job/style-guide/versions${bobQuery()}`,
      headers: as(bobToken),
    });
    expect(history.statusCode).toBe(403);
  });

  it('answers a stale base with a 409 and a bad body or text with a 400', async () => {
    await seed();
    const aliceToken = await login('alice');
    const v1 = (
      (await write(aliceToken, { text: 'Formal.', baseVersion: null })).json() as {
        version: number;
      }
    ).version;
    await write(aliceToken, { text: 'Informal.', baseVersion: v1 });
    const stale = await write(aliceToken, { text: 'Mine.', baseVersion: v1 });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as { error: string }).error).toMatch(/changed meanwhile/);
    expect((await write(aliceToken, { baseVersion: null })).statusCode).toBe(400);
    expect((await write(aliceToken, { text: 'x', baseVersion: 'one' })).statusCode).toBe(
      400,
    );
    const tooLong = await write(aliceToken, {
      text: 'a'.repeat(8001),
      baseVersion: null,
    });
    expect(tooLong.statusCode).toBe(400);
    expect((await read(aliceToken)).json()).toMatchObject({ text: 'Informal.' });
  });
});
