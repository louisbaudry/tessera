/**
 * A deleted project's name is not free while the roster still names it (issue #436). A roster
 * assignment names its project by slug, and deleting a project leaves the roster's jobs where they
 * are, so a new project under the same slug would inherit them: their locked pay in its margin, a
 * review against its QA, and a grant to it on accepting an old offer. Creating one is refused
 * instead; a name no job was ever on is reused as before, and another tenant's roster blocks nothing.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hashPassword, type AuditActor } from '@cat-tool/core';
import {
  addVendor,
  createAccount,
  createDirectOffer,
  getTenantForAccount,
  openPlatformDb,
  type Tenant,
} from '@cat-tool/db';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { ServerConfig } from './config.js';
import { openOrCreateRoster } from './roster.js';

const SETUP: AuditActor = { actor: { kind: 'system', name: 'test-setup' }, label: null };

let dir: string;
let config: ServerConfig;
let app: FastifyInstance;
let tenantB: Tenant;
let tenantA: Tenant;
let bobId: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cat-name-reuse-'));
  config = {
    port: 0,
    dbPath: join(dir, 'platform.sqlite'),
    storageRoot: join(dir, 'storage'),
  };
  const platform = openPlatformDb(config.dbPath);
  const make = (name: string, role?: 'vendor') =>
    createAccount(platform, {
      email: `${name}@example.com`,
      passwordHash: hashPassword(`${name}-pw`),
      actor: SETUP,
      ...(role ? { role } : {}),
    });
  bobId = make('bob', 'vendor').id;
  tenantA = getTenantForAccount(platform, make('alice').id)!.tenant;
  tenantB = getTenantForAccount(platform, make('carol').id)!.tenant;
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

const create = (token: string, name: string) =>
  app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: as(token),
    payload: { name, srcLang: 'en', tgtLang: 'es' },
  });

async function remove(token: string, name: string): Promise<void> {
  const res = await app.inject({
    method: 'DELETE',
    url: `/api/projects/${name}`,
    headers: as(token),
  });
  expect(res.statusCode, res.body).toBe(204);
}

/** Offers a job on `name` in the tenant's roster, as the offer route would. */
function offer(tenant: Tenant, name: string): void {
  const roster = openOrCreateRoster(config.storageRoot, tenant);
  try {
    const vendorId = addVendor(roster, { accountId: bobId, actor: SETUP }).id;
    createDirectOffer(roster, { projectName: name, vendorId, actor: SETUP });
  } finally {
    roster.close();
  }
}

describe("creating a project under a deleted one's name (issue #436)", () => {
  it('is refused while the roster names it, and nothing is created', async () => {
    const alice = await login('alice');
    expect((await create(alice, 'brochure')).statusCode).toBe(201);
    offer(tenantA, 'brochure');
    await remove(alice, 'brochure');

    const again = await create(alice, 'brochure');
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json()).toEqual({
      error:
        'the name "brochure" belonged to a deleted project that still has jobs on the vendor roster: choose another name',
    });
    const read = await app.inject({
      method: 'GET',
      url: '/api/projects/brochure',
      headers: as(alice),
    });
    expect(read.statusCode).toBe(404);
  });

  it('is allowed for a name no job was ever on', async () => {
    const alice = await login('alice');
    expect((await create(alice, 'brochure')).statusCode).toBe(201);
    offer(tenantA, 'leaflet');
    await remove(alice, 'brochure');
    expect((await create(alice, 'brochure')).statusCode).toBe(201);
  });

  it("is not blocked by another tenant's roster", async () => {
    const carol = await login('carol');
    offer(tenantA, 'brochure');
    expect((await create(carol, 'brochure')).statusCode).toBe(201);
    expect(tenantB.id).not.toBe(tenantA.id);
  });
});
