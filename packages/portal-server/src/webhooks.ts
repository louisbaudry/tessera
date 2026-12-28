/**
 * The portal's webhooks for order events (issue #425, `planning/portal-v0-spec.md` §5a): the
 * admin's routes to register, list, remove and test an endpoint, and the dispatcher that drains
 * this tenant's outbox. The outbox is in the tenant's own portal file and the sender is the one the
 * CAT server uses (`@cat-tool/webhook-http`), injected so the whole path is provable without a
 * network.
 */
import type { AuditActor } from '@cat-tool/core';
import {
  addPortalWebhook,
  deletePortalWebhook,
  duePortalWebhooks,
  enqueuePortalPing,
  listPortalWebhooks,
  nextPortalWebhookDue,
  type openPortalDb,
  PortalWebhookError,
  prunePortalWebhooks,
  settlePortalWebhook,
} from '@cat-tool/db';
import { validateWebhookUrl } from '@cat-tool/vendor-core/webhook';
import { vetHost, type Resolver, type WebhookSender } from '@cat-tool/webhook-http';
import type { FastifyInstance, FastifyRequest } from 'fastify';

type PortalDb = ReturnType<typeof openPortalDb>;

/** Deliveries tried per pass: a slow endpoint cannot hold the timer for long. */
const BATCH = 20;
/** How often the dispatcher looks for work (a retry comes due on its own). */
const TICK_MS = 15_000;

export interface PortalWebhookDispatcherOptions {
  readonly db: PortalDb;
  readonly send: WebhookSender;
  readonly now?: () => Date;
  /** Milliseconds between passes; 0 means no timer (tests drive `runOnce`). */
  readonly tickMs?: number;
}

/**
 * Sends one portal's due deliveries, in order, on a timer and whenever a write may have queued
 * one. Passes never overlap; `stop` waits for the one in flight, so the app can close its database
 * after it.
 */
export class PortalWebhookDispatcher {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;
  private again = false;
  private stopped = false;

  constructor(private readonly options: PortalWebhookDispatcherOptions) {}

  /** Starts the timer, and a first pass when something is already pending. */
  start(): void {
    const every = this.options.tickMs ?? TICK_MS;
    if (every <= 0) return;
    this.timer = setInterval(() => void this.runOnce(), every);
    this.timer.unref();
    if (nextPortalWebhookDue(this.options.db) !== null) void this.runOnce();
  }

  /** Something may have been queued: look soon, without waiting for the timer. */
  nudge(): void {
    if (this.stopped || (this.options.tickMs ?? TICK_MS) <= 0) return;
    setImmediate(() => void this.runOnce());
  }

  /** Stops the timer and waits for a pass in flight. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /**
   * One pass: prune old rows, then try what is due. A call while a pass runs asks for another when
   * it ends.
   *
   * @returns How many deliveries were tried.
   */
  async runOnce(): Promise<number> {
    if (this.stopped) return 0;
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const pass = (async () => {
      let tried = 0;
      do {
        this.again = false;
        if (this.stopped) break;
        const now = this.now();
        const { db } = this.options;
        if (nextPortalWebhookDue(db) === null) continue;
        prunePortalWebhooks(db, now);
        const due = duePortalWebhooks(db, now, BATCH);
        for (const delivery of due) {
          const attempt = await this.options.send(delivery, now);
          if (this.stopped) break; // the app is closing its database
          settlePortalWebhook(db, delivery.id, attempt, this.now());
          tried += 1;
        }
      } while (this.again);
      return tried;
    })();
    this.running = pass;
    try {
      return await pass;
    } finally {
      this.running = null;
    }
  }

  private now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }
}

export interface PortalWebhookRouteDeps {
  readonly db: PortalDb;
  readonly actor: (req: FastifyRequest) => AuditActor;
  readonly dispatcher: PortalWebhookDispatcher;
  readonly resolve?: Resolver;
  readonly isPublic?: (address: string) => boolean;
}

/**
 * The admin's endpoints. Every path is under `/api/admin/`, which the app's admin guard already
 * covers, so a client's link or a contact's session reaches none of it.
 */
export function registerPortalWebhookRoutes(
  app: FastifyInstance,
  deps: PortalWebhookRouteDeps,
): void {
  const { db } = deps;

  app.get('/api/admin/webhooks', async () => ({ webhooks: listPortalWebhooks(db) }));

  app.post('/api/admin/webhooks', async (req, reply) => {
    const url = ((req.body ?? {}) as { url?: unknown }).url;
    if (typeof url !== 'string')
      return reply.code(400).send({ error: 'url must be text' });
    const shape = validateWebhookUrl(url.trim());
    if (!shape.ok) return reply.code(400).send({ error: shape.reason });
    // A courtesy at registration: a typo or a private name is refused now, not discovered as six
    // failed deliveries. The address is checked again on every attempt, which is the check that
    // counts.
    const vetted = await vetHost(shape.host, {
      ...(deps.resolve ? { resolve: deps.resolve } : {}),
      ...(deps.isPublic ? { isPublic: deps.isPublic } : {}),
    });
    if (!vetted.ok) {
      return reply.code(400).send({
        error:
          vetted.error === 'dns'
            ? 'that host name does not resolve'
            : 'that host resolves to an address that is not public',
      });
    }
    try {
      const made = addPortalWebhook(db, { url, actor: deps.actor(req) });
      // The secret is in this response and no other.
      return reply
        .code(201)
        .send({ webhook: { id: made.id, host: made.host }, secret: made.secret });
    } catch (err) {
      if (err instanceof PortalWebhookError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.delete('/api/admin/webhooks/:id', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return reply.code(404).send({ error: 'webhook not found' });
    }
    if (!deletePortalWebhook(db, { id, actor: deps.actor(req) })) {
      return reply.code(404).send({ error: 'webhook not found' });
    }
    return reply.code(204).send();
  });

  app.post('/api/admin/webhooks/:id/ping', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isSafeInteger(id) || id < 1 || !enqueuePortalPing(db, id)) {
      return reply.code(404).send({ error: 'webhook not found' });
    }
    deps.dispatcher.nudge();
    return reply.code(202).send({ queued: true });
  });
}
