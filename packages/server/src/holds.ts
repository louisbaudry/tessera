/**
 * Segment holds over HTTP (`planning/v1-spec.md` §7.15, issue #173): the editor
 * takes a hold on the segment it opens, renews it while it stays open, and
 * releases it once its writes have landed; a second person's open and write of
 * a held segment are refused with a 409.
 *
 * The rules are `SegmentHolds` (`core/model/hold.ts`); this module keeps one
 * registry for the process, answers the three routes and gives the write routes
 * their one check (`heldRefusal`). Louis's decisions (2027-01-01): a held segment
 * refuses the second person's open and write, and who holds it is shown to the
 * project's tenant's own staff only, never to someone on a grant (they see
 * "someone else"), so a vendor learns no staff address from it.
 *
 * Nothing here is audited or stored: a hold is a warning, not a change of data,
 * and a restart that forgets it loses nothing the version check does not still
 * catch. The label is the account's address, kept in memory and never logged.
 */

import type { ProjectAction, SegmentHold, SegmentHolds } from '@cat-tool/core';
import { getSegment, type Account, type Tenant, type openProjectDb } from '@cat-tool/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export interface HoldRouteDeps {
  /** `openProject` of `app.ts`: answers 404/403 itself and returns null. */
  readonly openProject: (
    req: FastifyRequest,
    reply: FastifyReply,
    name: string,
    action: ProjectAction,
  ) => {
    db: ReturnType<typeof openProjectDb>;
    tenant: Tenant;
    /** Null on the session's own tenant's project: the viewer is its staff. */
    scope: unknown;
  } | null;
  readonly sessionAccount: (req: FastifyRequest) => Account;
  readonly holds: SegmentHolds;
  /** The clock, for tests; `Date.now` otherwise. */
  readonly now?: () => number;
}

/** The registry's key for a project: its tenant and slug, so two tenants' slugs never meet. */
export function holdKey(tenant: Tenant, name: string): string {
  return `${tenant.id}/${name}`;
}

/** The 409 a refused open or write answers with. `by` is null for anyone but the tenant's staff. */
export interface HeldRefusal {
  readonly error: string;
  readonly heldBy: string | null;
}

/**
 * Whether any of `segmentIds` is held by someone other than `account`, as the
 * refusal to send: the one check every segment write makes before it goes. A
 * segment nobody holds, or the caller holds, is never refused: a hold is not
 * needed to write (a page going away sends its last write after its editor has
 * closed), only another's stops one.
 *
 * @param staff Whether the caller is staff of the project's tenant (shown who holds it).
 */
export function heldRefusal(
  holds: SegmentHolds,
  project: string,
  segmentIds: readonly number[],
  account: Account,
  staff: boolean,
  now: number,
): HeldRefusal | null {
  for (const id of segmentIds) {
    const hold = holds.heldByOther(project, id, account.id, now);
    if (hold) return refusalFor(hold, staff);
  }
  return null;
}

/** The refusal for a segment `hold` keeps from the caller; who holds it only for staff. */
function refusalFor(hold: SegmentHold, staff: boolean): HeldRefusal {
  return {
    error: `segment #${hold.segmentId} is open in someone else's editor: wait until they leave it`,
    heldBy: staff ? hold.label : null,
  };
}

/** Registers `GET /holds` (read) and `PUT`/`DELETE /holds/:segmentId` (edit) on a project. */
export function registerHoldRoutes(app: FastifyInstance, deps: HoldRouteDeps): void {
  const now = deps.now ?? (() => Date.now());
  const segmentIdOf = (raw: string): number | null => {
    const id = Number(raw);
    return Number.isSafeInteger(id) && id >= 1 ? id : null;
  };
  // The editor's own id for its tab, so one tab's release never frees a segment another tab of
  // the same person still has open. Opaque to the server and never logged.
  const tabOf = (body: unknown): string | null => {
    const tab = (body as { tab?: unknown } | null | undefined)?.tab;
    return typeof tab === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(tab) ? tab : null;
  };

  app.get<{ Params: { name: string } }>(
    '/api/projects/:name/holds',
    async (req, reply) => {
      const opened = deps.openProject(req, reply, req.params.name, 'read');
      if (!opened) return reply;
      opened.db.close();
      const me = deps.sessionAccount(req);
      const staff = opened.scope === null;
      return {
        holds: deps.holds
          .list(holdKey(opened.tenant, req.params.name), now())
          .map((h) => ({
            segmentId: h.segmentId,
            mine: h.accountId === me.id,
            by: staff && h.accountId !== me.id ? h.label : null,
          })),
      };
    },
  );

  app.put<{ Params: { name: string; segmentId: string }; Body: unknown }>(
    '/api/projects/:name/holds/:segmentId',
    async (req, reply) => {
      const opened = deps.openProject(req, reply, req.params.name, 'edit');
      if (!opened) return reply;
      try {
        const id = segmentIdOf(req.params.segmentId);
        if (id === null || !getSegment(opened.db, id)) {
          return reply.code(404).send({ error: `no segment #${req.params.segmentId}` });
        }
        const tab = tabOf(req.body);
        if (tab === null) {
          return reply.code(400).send({ error: 'tab must be the id of the editor tab' });
        }
        const me = deps.sessionAccount(req);
        const claimed = deps.holds.claim(
          holdKey(opened.tenant, req.params.name),
          id,
          { accountId: me.id, label: me.email },
          tab,
          now(),
        );
        if (!claimed.ok) {
          return reply.code(409).send(refusalFor(claimed.hold, opened.scope === null));
        }
        return {
          segmentId: id,
          expiresAt: new Date(claimed.hold.expiresAt).toISOString(),
        };
      } finally {
        opened.db.close();
      }
    },
  );

  app.delete<{ Params: { name: string; segmentId: string }; Body: unknown }>(
    '/api/projects/:name/holds/:segmentId',
    async (req, reply) => {
      const opened = deps.openProject(req, reply, req.params.name, 'edit');
      if (!opened) return reply;
      opened.db.close();
      const id = segmentIdOf(req.params.segmentId);
      if (id === null) {
        return reply.code(404).send({ error: `no segment #${req.params.segmentId}` });
      }
      const tab = tabOf(req.body);
      if (tab === null) {
        return reply.code(400).send({ error: 'tab must be the id of the editor tab' });
      }
      return {
        released: deps.holds.release(
          holdKey(opened.tenant, req.params.name),
          id,
          deps.sessionAccount(req).id,
          tab,
          now(),
        ),
      };
    },
  );
}
