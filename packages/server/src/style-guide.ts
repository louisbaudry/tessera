/**
 * A project's style guide over HTTP (issue #148, `planning/translation-engine-spec.md` D44).
 *
 * - `GET /api/projects/:name/style-guide` (`read`): the guide in force, for anyone who may
 *   open the project, a grantee included: a style guide is written for translators (Louis,
 *   2027-01-02). A grantee gets the text and its version and nothing else; it names no
 *   engine, model or prompt, and the draft engine stays invisible to them.
 * - `GET /api/projects/:name/style-guide/versions` (`manage`): every version, newest first,
 *   for staff only.
 * - `PUT /api/projects/:name/style-guide` (`manage`): a new version, body
 *   `{ text, baseVersion }`; a 409 when `baseVersion` is no longer the newest, so two people
 *   editing at once never drop each other's change silently.
 *
 * Each route is a repository call with HTTP around it (`db/project/style-guide.ts`).
 */

import type { AuditActor, ProjectAction } from '@cat-tool/core';
import {
  getStyleGuide,
  listStyleGuideVersions,
  saveStyleGuide,
  StyleGuideError,
  type openProjectDb,
  type StyleGuideVersion,
} from '@cat-tool/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** What the routes need from the app. */
export interface StyleGuideRouteDeps {
  /** `openProject` of `app.ts`: answers 404/403 itself and returns null. */
  readonly openProject: (
    req: FastifyRequest,
    reply: FastifyReply,
    name: string,
    action: ProjectAction,
  ) => { db: ReturnType<typeof openProjectDb> } | null;
  readonly sessionActor: (req: FastifyRequest) => AuditActor;
}

/** A guide as the routes send it; `null` fields when none was ever saved. */
function shown(guide: StyleGuideVersion | null) {
  return guide === null
    ? { version: null, text: '', updatedAt: null }
    : { version: guide.version, text: guide.text, updatedAt: guide.createdAt };
}

/**
 * Registers the style guide routes.
 *
 * @param app The Fastify instance, behind the login gate.
 * @param deps The project opener and the actor of a request.
 */
export function registerStyleGuideRoutes(
  app: FastifyInstance,
  deps: StyleGuideRouteDeps,
): void {
  app.get<{ Params: { name: string } }>(
    '/api/projects/:name/style-guide',
    async (req, reply) => {
      const opened = deps.openProject(req, reply, req.params.name, 'read');
      if (!opened) return reply;
      try {
        return shown(getStyleGuide(opened.db));
      } finally {
        opened.db.close();
      }
    },
  );

  app.get<{ Params: { name: string } }>(
    '/api/projects/:name/style-guide/versions',
    async (req, reply) => {
      const opened = deps.openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      try {
        return {
          versions: listStyleGuideVersions(opened.db).map((v) => ({
            version: v.version,
            text: v.text,
            createdAt: v.createdAt,
          })),
        };
      } finally {
        opened.db.close();
      }
    },
  );

  app.put<{ Params: { name: string }; Body: { text?: unknown; baseVersion?: unknown } }>(
    '/api/projects/:name/style-guide',
    async (req, reply) => {
      // The project first: a missing one is a 404 whatever the body (isolation.test.ts).
      const opened = deps.openProject(req, reply, req.params.name, 'manage');
      if (!opened) return reply;
      try {
        const { text, baseVersion } = req.body ?? {};
        if (typeof text !== 'string') {
          return reply.code(400).send({ error: 'text must be the style guide' });
        }
        if (
          baseVersion !== null &&
          !(typeof baseVersion === 'number' && Number.isSafeInteger(baseVersion))
        ) {
          return reply
            .code(400)
            .send({ error: 'baseVersion must be the version you edited, or null' });
        }
        const { guide } = saveStyleGuide(opened.db, {
          text,
          baseVersion,
          actor: deps.sessionActor(req),
        });
        return shown(guide);
      } catch (error) {
        if (error instanceof StyleGuideError) {
          return reply.code(error.stale ? 409 : 400).send({ error: error.message });
        }
        throw error;
      } finally {
        opened.db.close();
      }
    },
  );
}
