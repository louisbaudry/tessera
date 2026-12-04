import { describe, expect, it } from 'vitest';

import {
  assertCanApprove,
  assertCanPrice,
  assertCanUpdate,
  assertValidTransition,
  canTransition,
  APPROVAL_NOTE_MAX,
  InvalidTransitionError,
  OrderApprovalError,
  OrderPricingError,
  OrderUpdateError,
  recordedApprovalNote,
} from './order.js';

describe('order lifecycle transitions', () => {
  it('allows the happy path', () => {
    expect(canTransition('submitted', 'approved')).toBe(true);
    expect(canTransition('approved', 'in_progress')).toBe(true);
    expect(canTransition('in_progress', 'delivered')).toBe(true);
  });

  it('allows cancellation from any non-terminal state', () => {
    expect(canTransition('submitted', 'cancelled')).toBe(true);
    expect(canTransition('approved', 'cancelled')).toBe(true);
    expect(canTransition('in_progress', 'cancelled')).toBe(true);
  });

  it('rejects skipping a state', () => {
    expect(canTransition('submitted', 'in_progress')).toBe(false);
    expect(canTransition('submitted', 'delivered')).toBe(false);
  });

  it('rejects any transition out of a terminal state', () => {
    expect(canTransition('delivered', 'in_progress')).toBe(false);
    expect(canTransition('delivered', 'cancelled')).toBe(false);
    expect(canTransition('cancelled', 'submitted')).toBe(false);
  });

  it('rejects moving backwards', () => {
    expect(canTransition('approved', 'submitted')).toBe(false);
  });

  it('assertValidTransition throws InvalidTransitionError on an illegal move', () => {
    expect(() => assertValidTransition('submitted', 'delivered')).toThrow(
      InvalidTransitionError,
    );
  });

  it('assertValidTransition is silent on a legal move', () => {
    expect(() => assertValidTransition('submitted', 'approved')).not.toThrow();
  });
});

describe('pricing rules (backlog #63)', () => {
  it('prices a submitted order, priced or not', () => {
    expect(() => assertCanPrice('submitted', null)).not.toThrow();
    expect(() => assertCanPrice('submitted', 120)).not.toThrow();
  });

  it('prices an approved or in-progress order once, only if it has no price', () => {
    expect(() => assertCanPrice('approved', null)).not.toThrow();
    expect(() => assertCanPrice('in_progress', null)).not.toThrow();
    expect(() => assertCanPrice('approved', 120)).toThrow(OrderPricingError);
    expect(() => assertCanPrice('in_progress', 120)).toThrow(OrderPricingError);
  });

  it('never prices a delivered or cancelled order', () => {
    for (const price of [null, 120]) {
      expect(() => assertCanPrice('delivered', price)).toThrow(OrderPricingError);
      expect(() => assertCanPrice('cancelled', price)).toThrow(OrderPricingError);
    }
  });

  // The signature changed with issue #160: an approval is now consent to a price and a date.
  const order = (price: number | null, deliveryDate: string | null = null) => ({
    price,
    deliveryDate,
  });

  it('approves only a priced order, and only at the price seen', () => {
    expect(() => assertCanApprove(order(null))).toThrow(OrderPricingError);
    expect(() => assertCanApprove(order(null), { price: 120 })).toThrow(
      OrderPricingError,
    );
    expect(() => assertCanApprove(order(120))).not.toThrow();
    expect(() => assertCanApprove(order(120), { price: 120 })).not.toThrow();
    expect(() => assertCanApprove(order(150), { price: 120 })).toThrow(/reload/);
  });

  it('approves only at the delivery date seen (issue #160)', () => {
    const dated = order(120, '2026-12-20');
    expect(() =>
      assertCanApprove(dated, { price: 120, deliveryDate: '2026-12-20' }),
    ).not.toThrow();
    // The date moved after the page loaded.
    expect(() =>
      assertCanApprove(dated, { price: 120, deliveryDate: '2026-12-18' }),
    ).toThrow(/delivery date is now 2026-12-20, not the 2026-12-18 shown/);
    // A page that showed a price and no date saw no date: the order has one now.
    expect(() => assertCanApprove(dated, { price: 120 })).toThrow(OrderPricingError);
    expect(() => assertCanApprove(dated, { price: 120, deliveryDate: null })).toThrow(
      /not the none shown/,
    );
    // And the other way round: a date was shown, and the order has none any more.
    expect(() =>
      assertCanApprove(order(120), { price: 120, deliveryDate: '2026-12-20' }),
    ).toThrow(/is now not set/);
    expect(() =>
      assertCanApprove(order(120), { price: 120, deliveryDate: null }),
    ).not.toThrow();
  });

  it('checks nothing it was not told was seen', () => {
    // An approval that says nothing of what it saw (the admin's older request) is not held to a date.
    expect(() => assertCanApprove(order(120, '2026-12-20'))).not.toThrow();
    // Naming only the date still holds it to the date.
    expect(() =>
      assertCanApprove(order(120, '2026-12-20'), { deliveryDate: '2026-12-19' }),
    ).toThrow(OrderPricingError);
  });
});

describe('assertCanUpdate', () => {
  const base = { clientId: 7, srcLang: 'en-GB', status: 'delivered' as const };
  const update = { clientId: 7, srcLang: 'en-US' };

  it("accepts the same client's delivered order in the same source language", () => {
    expect(() => assertCanUpdate(base, update)).not.toThrow();
  });

  it("gives a missing order and another client's the same message", () => {
    const missing = () => assertCanUpdate(null, update);
    const foreign = () => assertCanUpdate({ ...base, clientId: 8 }, update);
    expect(missing).toThrow(OrderUpdateError);
    expect(foreign).toThrow(OrderUpdateError);
    let a = '';
    let b = '';
    try {
      missing();
    } catch (e) {
      a = (e as Error).message;
    }
    try {
      foreign();
    } catch (e) {
      b = (e as Error).message;
    }
    expect(a).toBe(b);
  });

  it('refuses an order that is not delivered, whatever else it is', () => {
    for (const status of ['submitted', 'approved', 'in_progress', 'cancelled'] as const) {
      expect(() => assertCanUpdate({ ...base, status }, update)).toThrow(/delivered/);
    }
  });

  it('refuses a different source language', () => {
    expect(() => assertCanUpdate(base, { ...update, srcLang: 'de' })).toThrow(
      /same source language/,
    );
  });
});

describe('recordedApprovalNote (issue #221)', () => {
  it('keeps how the client approved, under words that say who recorded it', () => {
    expect(recordedApprovalNote('by email, 21 November')).toBe(
      'approval recorded by the admin: by email, 21 November',
    );
    // Trimmed: the account is what was said, not the spaces around it.
    expect(recordedApprovalNote('  on the phone\n')).toBe(
      'approval recorded by the admin: on the phone',
    );
  });

  it('refuses an approval that does not say how the client gave it', () => {
    for (const how of [undefined, '', '   ', '\n\t']) {
      expect(() => recordedApprovalNote(how)).toThrow(OrderApprovalError);
      expect(() => recordedApprovalNote(how)).toThrow(/how the client approved/);
    }
  });

  it('refuses an account too long to be one', () => {
    expect(() => recordedApprovalNote('a'.repeat(APPROVAL_NOTE_MAX))).not.toThrow();
    expect(() => recordedApprovalNote('a'.repeat(APPROVAL_NOTE_MAX + 1))).toThrow(
      OrderApprovalError,
    );
  });
});
