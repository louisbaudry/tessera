/**
 * The margin report (issue #154, `planning/vendor-spec.md`'s #154 note): what the client pays for each
 * project, typed by an admin, against the pay that locked when each job was delivered.
 *
 * `GET /api/margins` lists every project of the session's tenant with its portal client number, its
 * pair, the client's price, the pay per currency and the margin, and totals per currency of the price.
 * The margin rule is `projectMargin` (`vendor-core/src/margin.ts`), so this route never subtracts, and
 * nothing is converted: a pay in another currency leaves a project's margin unset.
 *
 * `GET` and `PUT /api/projects/:name/client-price` read and set the price: `{ price }`, an object
 * `{ amountMicros, currency }` (whole micros of an ISO 4217 code) or null for none. A change is a
 * `project.setting_changed` in the project's log.
 *
 * **Admin only** (`tenantFor(req, 'margins')`): a pm gets the 403 every admin route gives, a vendor an
 * empty report and a missing project's 404, and nothing opens through a grant, as with AI spend. The
 * pay is read from the tenant's own roster; the portal's file is never read (the CAT server must not).
 */

import {
  ClientPriceSettingError,
  getClientPrice,
  getPortalClient,
  getProject,
  listProjectPay,
  openProjectDb,
  setClientPrice,
  type ClientPrice,
  type ProjectPay,
  type Tenant,
} from '@cat-tool/db';
import type { AuditActor } from '@cat-tool/core';
import { marginTotals, projectMargin } from '@cat-tool/vendor-core';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { adminProjectPath } from './ai-spend.js';
import { openRoster } from './roster.js';
import { listProjectNames, projectPath } from './storage.js';

export interface MarginRouteDeps {
  readonly storageRoot: string;
  /** The session's tenant if its role may see margins; null for a vendor; throws for a pm. */
  readonly tenant: (req: FastifyRequest) => Tenant | null;
  /** Who is asking: the actor of a price's `project.setting_changed`. */
  readonly sessionActor: (req: FastifyRequest) => AuditActor;
}

const NO_PAY: ProjectPay = { payables: [], open: 0 };

/** The body's price: a valid shape, null for none, or undefined for a body that is neither. */
function priceFrom(body: unknown): ClientPrice | null | undefined {
  if (typeof body !== 'object' || body === null || !('price' in body)) return undefined;
  const price = (body as { price: unknown }).price;
  if (price === null) return null;
  if (typeof price !== 'object') return undefined;
  const { amountMicros, currency } = price as {
    amountMicros?: unknown;
    currency?: unknown;
  };
  return typeof amountMicros === 'number' && typeof currency === 'string'
    ? { amountMicros, currency }
    : undefined;
}

export function registerMarginRoutes(app: FastifyInstance, deps: MarginRouteDeps): void {
  app.get('/api/margins', async (req) => {
    const tenant = deps.tenant(req);
    if (!tenant) return { projects: [], totals: [] };
    const roster = openRoster(deps.storageRoot, tenant);
    let pay: Map<string, ProjectPay>;
    try {
      pay = roster === null ? new Map() : listProjectPay(roster);
    } finally {
      roster?.close();
    }
    const projects = listProjectNames(deps.storageRoot, tenant).map((name) => {
      const db = openProjectDb(projectPath(deps.storageRoot, tenant, name));
      try {
        const project = getProject(db);
        const { payables, open } = pay.get(name) ?? NO_PAY;
        return {
          name,
          clientId: getPortalClient(db),
          srcLang: project?.srcLang ?? null,
          tgtLang: project?.tgtLang ?? null,
          ...projectMargin(getClientPrice(db), payables, open),
        };
      } finally {
        db.close();
      }
    });
    return { projects, totals: marginTotals(projects) };
  });

  app.get('/api/projects/:name/client-price', async (req, reply) => {
    const { name } = req.params as { name: string };
    const path = adminProjectPath(req, reply, name, deps.storageRoot, deps.tenant(req));
    if (path === null) return reply;
    const db = openProjectDb(path);
    try {
      return { price: getClientPrice(db) };
    } finally {
      db.close();
    }
  });

  app.put('/api/projects/:name/client-price', async (req, reply) => {
    const { name } = req.params as { name: string };
    const path = adminProjectPath(req, reply, name, deps.storageRoot, deps.tenant(req));
    if (path === null) return reply;
    const price = priceFrom(req.body);
    if (price === undefined)
      return reply.code(400).send({
        error: 'price must be { amountMicros, currency }, or null for none',
      });
    const db = openProjectDb(path);
    try {
      return { price: setClientPrice(db, price, deps.sessionActor(req)) };
    } catch (err) {
      if (err instanceof ClientPriceSettingError)
        return reply.code(400).send({ error: err.message });
      throw err;
    } finally {
      db.close();
    }
  });
}
