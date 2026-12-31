/**
 * A client's review of a delivery (issue #177, `planning/portal-v0-spec.md` §2c): accepting it or
 * asking for changes with a comment, the client's moves alone; a round going back through the work;
 * the comment kept in the order's history and nowhere else; and portal v17, the first migration that
 * rebuilds a table other tables reference.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AuditActor } from '@cat-tool/core';
import {
  InvalidTransitionError,
  OrderActorError,
  OrderReviewError,
} from '@cat-tool/portal-core';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openAndMigrate } from '../migrate.js';
import {
  addPortalWebhook,
  createClient,
  createOrder,
  getOrder,
  insertDeliveredFile,
  listOrderEvents,
  openPortalDb,
  setStatus,
  setWordCountAndPrice,
} from './index.js';
import { PORTAL_APPLICATION_ID, PORTAL_MIGRATIONS } from './schema.js';

const ADMIN: AuditActor = { actor: { kind: 'admin', id: 1 }, label: 'admin@example.com' };
const COMMENT = 'The heading on page 2 should read "Annual report", not "Year report".';

let dir: string;
let db: Database.Database;
let clientId: number;
let CLIENT: AuditActor;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cat-portal-review-'));
  db = openPortalDb(join(dir, 'portal.sqlite'));
  clientId = createClient(db, 'Client A', 'a@client.example', 'tok-a').id;
  CLIENT = { actor: { kind: 'client', id: clientId }, label: null };
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** Delivers one file and returns the order's id and the file's. */
function delivered(owner: number = clientId): { orderId: number; fileId: number } {
  const actor: AuditActor = { actor: { kind: 'client', id: owner }, label: null };
  const order = createOrder(
    db,
    { clientId: owner, srcLang: 'en', tgtLangs: ['de'] },
    { actor },
  );
  setWordCountAndPrice(db, order.id, 100, 12, { actor: ADMIN });
  setStatus(db, order.id, 'approved', { actor, seenPrice: 12, seenDeliveryDate: null });
  setStatus(db, order.id, 'in_progress', { actor: ADMIN });
  const file = insertDeliveredFile(
    db,
    {
      orderId: order.id,
      filename: 'report.de.docx',
      contentType: 'application/octet-stream',
      byteSize: 3,
      storagePath: `orders/${order.id}/delivered/x`,
    },
    { actor: ADMIN, sha256: '00' },
  );
  setStatus(db, order.id, 'delivered', { actor: ADMIN });
  return { orderId: order.id, fileId: file.id };
}

describe('accepting a delivery', () => {
  it('is the client’s, and ends the order', () => {
    const { orderId } = delivered();
    expect(setStatus(db, orderId, 'accepted', { actor: CLIENT }).status).toBe('accepted');
    expect(() => setStatus(db, orderId, 'changes_requested', { actor: CLIENT })).toThrow(
      InvalidTransitionError,
    );
  });

  it('is never the admin’s, and a refused move records nothing', () => {
    const { orderId } = delivered();
    const before = listOrderEvents(db, orderId).length;
    expect(() => setStatus(db, orderId, 'accepted', { actor: ADMIN })).toThrow(
      OrderActorError,
    );
    expect(getOrder(db, orderId)!.status).toBe('delivered');
    expect(listOrderEvents(db, orderId)).toHaveLength(before);
  });
});

describe('asking for changes', () => {
  it('keeps the comment, and the file it names, on the event', () => {
    const { orderId, fileId } = delivered();
    setStatus(db, orderId, 'changes_requested', {
      actor: CLIENT,
      note: `  ${COMMENT}  `,
      deliveredFileId: fileId,
    });
    const last = listOrderEvents(db, orderId).at(-1)!;
    expect(last).toMatchObject({
      fromStatus: 'delivered',
      toStatus: 'changes_requested',
      note: COMMENT,
      deliveredFileId: fileId,
      actor: `client:${clientId}`,
    });
  });

  it('may name no file', () => {
    const { orderId } = delivered();
    setStatus(db, orderId, 'changes_requested', { actor: CLIENT, note: COMMENT });
    expect(listOrderEvents(db, orderId).at(-1)!.deliveredFileId).toBeNull();
  });

  it('needs a comment', () => {
    const { orderId } = delivered();
    for (const note of [undefined, '', '   ']) {
      expect(() =>
        setStatus(db, orderId, 'changes_requested', {
          actor: CLIENT,
          ...(note === undefined ? {} : { note }),
        }),
      ).toThrow(OrderReviewError);
    }
    expect(getOrder(db, orderId)!.status).toBe('delivered');
  });

  it('refuses a file of another order, or a file that does not exist, alike', () => {
    const { orderId } = delivered();
    const other = delivered();
    const messages = [other.fileId, 9999].map((deliveredFileId) => {
      try {
        setStatus(db, orderId, 'changes_requested', {
          actor: CLIENT,
          note: COMMENT,
          deliveredFileId,
        });
      } catch (err) {
        expect(err).toBeInstanceOf(OrderReviewError);
        return (err as Error).message;
      }
      return 'not refused';
    });
    expect(messages[0]).toBe(messages[1]);
    expect(getOrder(db, orderId)!.status).toBe('delivered');
  });

  it('is never the admin’s', () => {
    const { orderId } = delivered();
    expect(() =>
      setStatus(db, orderId, 'changes_requested', { actor: ADMIN, note: COMMENT }),
    ).toThrow(OrderActorError);
  });

  it('goes back through the work: the admin starts it, never the client, and delivers again', () => {
    const { orderId } = delivered();
    setStatus(db, orderId, 'changes_requested', { actor: CLIENT, note: COMMENT });
    expect(() => setStatus(db, orderId, 'in_progress', { actor: CLIENT })).toThrow(
      OrderActorError,
    );
    expect(() => setStatus(db, orderId, 'cancelled', { actor: ADMIN })).toThrow(
      InvalidTransitionError,
    );
    setStatus(db, orderId, 'in_progress', { actor: ADMIN });
    setStatus(db, orderId, 'delivered', { actor: ADMIN });
    setStatus(db, orderId, 'changes_requested', { actor: CLIENT, note: 'One more.' });
    const rounds = listOrderEvents(db, orderId).filter(
      (e) => e.toStatus === 'changes_requested',
    );
    expect(rounds.map((e) => e.note)).toEqual([COMMENT, 'One more.']);
  });

  it('keeps the comment out of the webhook body and the audit log', () => {
    addPortalWebhook(db, { url: 'https://hooks.example.com/in', actor: ADMIN });
    const { orderId } = delivered();
    setStatus(db, orderId, 'changes_requested', { actor: CLIENT, note: COMMENT });
    setStatus(db, orderId, 'in_progress', { actor: ADMIN });
    setStatus(db, orderId, 'delivered', { actor: ADMIN });
    setStatus(db, orderId, 'accepted', { actor: CLIENT });
    const bodies = (
      db
        .prepare('SELECT event_type, body FROM webhook_delivery ORDER BY rowid')
        .all() as Array<{
        event_type: string;
        body: string;
      }>
    ).slice(-4);
    expect(bodies.map((b) => b.event_type)).toEqual([
      'order.changes_requested',
      'order.in_progress',
      'order.delivered',
      'order.accepted',
    ]);
    expect(JSON.parse(bodies[0]!.body)).toMatchObject({
      orderId,
      from: 'delivered',
      to: 'changes_requested',
    });
    for (const { body } of bodies) {
      expect(body).not.toMatch(/heading|Annual|report/i);
    }
    const audit = db.prepare('SELECT detail FROM audit_event').all() as Array<{
      detail: string | null;
    }>;
    expect(audit.some((r) => (r.detail ?? '').includes('heading'))).toBe(false);
  });
});

describe('the comment and the file on the event are append-only', () => {
  it('refuses changing either, as every other column', () => {
    const { orderId, fileId } = delivered();
    setStatus(db, orderId, 'changes_requested', {
      actor: CLIENT,
      note: COMMENT,
      deliveredFileId: fileId,
    });
    const id = listOrderEvents(db, orderId).at(-1)!.id;
    expect(() =>
      db
        .prepare(
          "UPDATE order_event SET delivered_file_id = NULL, actor_label = '[erased]' WHERE id = ?",
        )
        .run(id),
    ).toThrow(/append-only/);
    expect(() =>
      db.prepare("UPDATE order_event SET note = 'changed' WHERE id = ?").run(id),
    ).toThrow(/append-only/);
  });
});

describe('portal v17', () => {
  it('upgrades a v16 file with orders in every state, keeping every row and every reference', () => {
    db.close();
    const path = join(dir, 'old.sqlite');
    const old = openAndMigrate(path, {
      applicationId: PORTAL_APPLICATION_ID,
      migrations: PORTAL_MIGRATIONS.slice(0, 16),
    });
    // Seeded by hand: today's writers know columns a v16 file does not have.
    old.exec(`
      INSERT INTO client (id, name, email, access_token, created_at)
        VALUES (7, 'Client B', 'b@client.example', 'tok-b', '2026-12-01T00:00:00Z');
      INSERT INTO translation_order (id, client_id, src_lang, status, word_count, price, created_at, updated_at)
        VALUES (1, 7, 'en', 'delivered', 100, 12, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      INSERT INTO translation_order (id, client_id, src_lang, status, created_at, updated_at, previous_order_id)
        VALUES (2, 7, 'en', 'submitted', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z', 1);
      INSERT INTO order_target_lang VALUES (1, 'de'), (2, 'fr');
      INSERT INTO delivered_file (order_id, filename, content_type, byte_size, storage_path, uploaded_at)
        VALUES (1, 'a.docx', 'application/octet-stream', 1, 'x', '2026-12-01T00:00:00Z');
      INSERT INTO order_event (order_id, from_status, to_status, note, created_at, actor)
        VALUES (1, NULL, 'submitted', 'order created', '2026-12-01T00:00:00Z', 'client:7'),
               (1, 'in_progress', 'delivered', NULL, '2026-12-01T00:00:00Z', 'admin:1'),
               (2, NULL, 'submitted', 'order created', '2026-12-02T00:00:00Z', 'client:7');
    `);
    const actor: AuditActor = { actor: { kind: 'client', id: 7 }, label: null };
    const first = { id: 1 };
    const update = { id: 2 };
    const before = {
      orders: old.prepare('SELECT * FROM translation_order ORDER BY id').all(),
      events: old.prepare('SELECT * FROM order_event ORDER BY id').all(),
      targets: old.prepare('SELECT * FROM order_target_lang ORDER BY order_id').all(),
    };
    old.close();

    // To v17 alone: the tables later versions add are not this migration's.
    db = openAndMigrate(path, {
      applicationId: PORTAL_APPLICATION_ID,
      migrations: PORTAL_MIGRATIONS.slice(0, 17),
    });
    expect(db.pragma('user_version', { simple: true })).toBe(17);
    expect(db.prepare('SELECT * FROM translation_order ORDER BY id').all()).toEqual(
      before.orders,
    );
    expect(
      (db.prepare('SELECT * FROM order_event ORDER BY id').all() as object[]).map(
        (e) => ({
          ...e,
          delivered_file_id: undefined,
        }),
      ),
    ).toEqual(
      before.events.map((e) => ({ ...(e as object), delivered_file_id: undefined })),
    );
    expect(db.prepare('SELECT * FROM order_target_lang ORDER BY order_id').all()).toEqual(
      before.targets,
    );
    // Every table that names translation_order still names it, and the self-reference too.
    const schema = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE sql LIKE '%REFERENCES translation_order%'",
      )
      .all() as Array<{ name: string; sql: string }>;
    expect(schema.map((t) => t.name).sort()).toEqual([
      'delivered_file',
      'order_event',
      'order_target_lang',
      'source_file',
      'translation_order',
    ]);
    expect(schema.some((t) => t.sql.includes('__rebuild'))).toBe(false);
    expect(db.prepare('SELECT 1 FROM pragma_foreign_key_check').get()).toBeUndefined();
    // The new states work on the old order, and the update order still points at it.
    expect(getOrder(db, update.id)!.previousOrderId).toBe(first.id);
    const fileId = (db.prepare('SELECT id FROM delivered_file').get() as { id: number })
      .id;
    setStatus(db, first.id, 'changes_requested', {
      actor,
      note: COMMENT,
      deliveredFileId: fileId,
    });
    expect(getOrder(db, first.id)!.status).toBe('changes_requested');
    expect(
      db
        .prepare('SELECT name FROM sqlite_master WHERE name = ?')
        .get('translation_order_due'),
    ).toBeDefined();
  });
});
