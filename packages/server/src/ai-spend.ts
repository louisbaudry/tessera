/**
 * The owner's AI spend view (issue #150, `planning/translation-engine-spec.md`, the #150
 * note): `GET /api/ai-spend`, what the tenant's draft runs cost, per project and in total.
 *
 * **Admin only** (`tenantFor(req, 'consent')`, the engine settings' own action): spend is the
 * owner's business and no translator or vendor sees an engine anywhere (D20). The tenant is
 * the session's, never the request's, so there is no way to ask for another's; a vendor, who
 * has none, is shown an empty view as on every other tenant-only read.
 *
 * Units only: engine, model, unit (tokens, or characters for DeepL), input and output counts
 * and what became of each reply. No source, draft or prompt, and no price.
 *
 * `GET /api/projects/:name/ai-calls` is the per-call log behind one project's sums (issue #150's
 * remainder): its `ai_usage` rows, newest first, a page at a time, each with the segment's id
 * and nothing more of the segment. Same rule for who: an admin of the tenant the project lives
 * in, and never through a grant, so a `?tenant=` naming anyone else is the 404 of a missing
 * project (the project routes' own answer), as is a vendor's request.
 *
 * `GET` and `PUT /api/projects/:name/ai-limit` read and set the project's spend limit (spec
 * D43): the most its drafts may use in a unit, over the project's whole life. The same rule
 * for who, and the same 404s. The limit itself is held by the draft run (`draftSuggestions`),
 * never by a route. The spend view lists each project's limit and what it spent against it,
 * a project with a limit and no spend included, and names the projects with neither so the
 * screen can give one a limit before its first run.
 */

import { existsSync } from 'node:fs';

import {
  AI_SPEND_LIMIT_MESSAGE,
  listAiCalls,
  openProjectDb,
  readAiSpendState,
  readAiUsage,
  setAiSpendLimit,
  sumAiUsage,
  type AiUsage,
  type Tenant,
} from '@cat-tool/db';
import {
  AI_USAGE_UNITS,
  isAiSpendLimit,
  isSlug,
  type AiUsageUnit,
  type AuditActor,
} from '@cat-tool/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { InvalidNameError, listProjectNames, projectPath } from './storage.js';

export interface AiSpendRouteDeps {
  readonly storageRoot: string;
  /** The session's tenant if its role may see spend; null for a vendor; throws for a pm. */
  readonly tenant: (req: FastifyRequest) => Tenant | null;
  /** Who is asking: the actor of a limit's `project.setting_changed`. */
  readonly sessionActor: (req: FastifyRequest) => AuditActor;
}

const EMPTY: AiUsage = { rows: [], calls: 0 };

/** A page of the per-call log when the request names no size. */
export const AI_CALL_PAGE_DEFAULT = 50;

/** A positive integer of at most 15 digits, or undefined for anything else. */
function positive(value: unknown): number | undefined {
  return typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value)
    ? Number(value)
    : undefined;
}

const isUnit = (value: unknown): value is AiUsageUnit =>
  typeof value === 'string' && (AI_USAGE_UNITS as readonly string[]).includes(value);

/**
 * The path of one of the session's own tenant's projects, for an admin-only route; otherwise the
 * reply is sent (a 404 like a missing project's, or a 400 for a name that is no slug) and null comes
 * back. Never opened by a grant: `?tenant=` may only name the session's own tenant. Shared by the
 * spend routes and the margin routes (issue #154).
 *
 * @param tenant - The session's tenant as the route's role check gave it: null for a vendor.
 */
export function adminProjectPath(
  req: FastifyRequest,
  reply: FastifyReply,
  name: string,
  storageRoot: string,
  tenant: Tenant | null,
): string | null {
  const query = (req.query ?? {}) as { tenant?: unknown };
  const missing = () => {
    void reply.code(404).send({ error: `no project named "${name}"` });
    return null;
  };
  if (!tenant || (query.tenant !== undefined && positive(query.tenant) !== tenant.id))
    return missing();
  if (!isSlug(name)) {
    void reply.code(400).send({ error: new InvalidNameError('project', name).message });
    return null;
  }
  const path = projectPath(storageRoot, tenant, name);
  return existsSync(path) ? path : missing();
}

export function registerAiSpendRoutes(
  app: FastifyInstance,
  deps: AiSpendRouteDeps,
): void {
  const ownProjectPath = (req: FastifyRequest, reply: FastifyReply, name: string) =>
    adminProjectPath(req, reply, name, deps.storageRoot, deps.tenant(req));

  app.get('/api/ai-spend', async (req) => {
    const tenant = deps.tenant(req);
    if (!tenant) return { projects: [], others: [], total: EMPTY };
    const all = listProjectNames(deps.storageRoot, tenant).map((name) => {
      const db = openProjectDb(projectPath(deps.storageRoot, tenant, name));
      try {
        return { name, usage: readAiUsage(db), limits: readAiSpendState(db) };
      } finally {
        db.close();
      }
    });
    // A line of the view is a project that spent something or has a limit; the rest are
    // only named, so the screen can give one a limit before anything is drafted in it.
    const listed = (p: (typeof all)[number]) =>
      p.usage.calls > 0 || AI_USAGE_UNITS.some((unit) => p.limits[unit].limit !== null);
    const projects = all.filter(listed);
    return {
      projects,
      others: all.filter((p) => !listed(p)).map((p) => p.name),
      total: sumAiUsage(projects.map((p) => p.usage)),
    };
  });

  app.get('/api/projects/:name/ai-limit', async (req, reply) => {
    const { name } = req.params as { name: string };
    const path = ownProjectPath(req, reply, name);
    if (path === null) return reply;
    const db = openProjectDb(path);
    try {
      return readAiSpendState(db);
    } finally {
      db.close();
    }
  });

  // Body: `{ unit: 'tokens' | 'characters', limit: <positive whole number> | null }`;
  // null removes the limit. Answers the project's limits and spend as the GET does.
  app.put('/api/projects/:name/ai-limit', async (req, reply) => {
    const { name } = req.params as { name: string };
    const path = ownProjectPath(req, reply, name);
    if (path === null) return reply;
    const body = (req.body ?? {}) as { unit?: unknown; limit?: unknown };
    if (!isUnit(body.unit))
      return reply
        .code(400)
        .send({ error: `unit must be one of ${AI_USAGE_UNITS.join(', ')}` });
    if (body.limit !== null && !isAiSpendLimit(body.limit))
      return reply.code(400).send({ error: AI_SPEND_LIMIT_MESSAGE });
    const db = openProjectDb(path);
    try {
      setAiSpendLimit(db, body.unit, body.limit, deps.sessionActor(req));
      return readAiSpendState(db);
    } finally {
      db.close();
    }
  });

  app.get('/api/projects/:name/ai-calls', async (req, reply) => {
    const { name } = req.params as { name: string };
    const query = (req.query ?? {}) as { before?: unknown; limit?: unknown };
    const path = ownProjectPath(req, reply, name);
    if (path === null) return reply;
    if (query.before !== undefined && positive(query.before) === undefined)
      return reply.code(400).send({ error: 'before must be a call id' });
    if (query.limit !== undefined && positive(query.limit) === undefined)
      return reply.code(400).send({ error: 'limit must be a positive number' });
    const db = openProjectDb(path);
    try {
      const before = positive(query.before);
      return listAiCalls(db, {
        limit: positive(query.limit) ?? AI_CALL_PAGE_DEFAULT,
        ...(before === undefined ? {} : { before }),
      });
    } finally {
      db.close();
    }
  });
}
