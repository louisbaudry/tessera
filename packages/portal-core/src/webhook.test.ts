/** A portal webhook's events and body (issue #425). */
import { describe, expect, it } from 'vitest';

import { ORDER_STATUSES } from './order.js';
import {
  PORTAL_WEBHOOK_EVENTS,
  portalEventForStatus,
  serializePortalWebhookBody,
} from './webhook.js';

describe('portal webhooks (issue #425)', () => {
  it('names one event per order status, a pricing and a ping', () => {
    expect(PORTAL_WEBHOOK_EVENTS).toEqual([
      'ping',
      'order.priced',
      ...ORDER_STATUSES.map((s) => `order.${s}`),
    ]);
    expect(portalEventForStatus('delivered')).toBe('order.delivered');
  });

  it('writes ids and states in a fixed order, and nothing it was not told to', () => {
    const body = {
      id: 'd1',
      type: 'order.approved' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      orderId: 7,
      from: 'submitted' as const,
      to: 'approved' as const,
    };
    const extra = { ...body, price: 120, clientName: 'Someone' };
    expect(serializePortalWebhookBody(extra)).toBe(
      '{"id":"d1","type":"order.approved","createdAt":"2026-01-01T00:00:00.000Z","orderId":7,"from":"submitted","to":"approved"}',
    );
  });
});
