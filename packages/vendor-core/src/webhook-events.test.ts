import { describe, expect, it } from 'vitest';

import {
  filterAllows,
  isFilterableEvent,
  parseEventFilter,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_FILTERABLE_EVENTS,
} from './webhook-events.js';

describe('the events an endpoint can choose (issue #206)', () => {
  it('are every event but the test', () => {
    expect(WEBHOOK_FILTERABLE_EVENTS).toEqual(
      WEBHOOK_EVENT_TYPES.filter((t) => t !== 'ping'),
    );
    expect(isFilterableEvent('ping')).toBe(false);
    expect(isFilterableEvent('assignment.overdue')).toBe(true);
    expect(isFilterableEvent('assignment.nope')).toBe(false);
    expect(isFilterableEvent(3)).toBe(false);
  });
});

describe('parseEventFilter', () => {
  it('reads absent and null as every event', () => {
    expect(parseEventFilter(undefined)).toEqual({ ok: true, events: null });
    expect(parseEventFilter(null)).toEqual({ ok: true, events: null });
  });

  it('keeps each event once, in the list’s own order', () => {
    expect(
      parseEventFilter(['payable.locked', 'assignment.offered', 'payable.locked']),
    ).toEqual({ ok: true, events: ['assignment.offered', 'payable.locked'] });
  });

  it('refuses an empty list, a non-list, ping and an unknown name', () => {
    for (const v of [[], 'assignment.offered', { a: 1 }, ['ping'], ['x'], [1]]) {
      const r = parseEventFilter(v);
      expect(r.ok, JSON.stringify(v)).toBe(false);
    }
  });

  it('never echoes more than a short piece of an unknown name', () => {
    const r = parseEventFilter(['y'.repeat(5000)]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.length).toBeLessThan(100);
  });
});

describe('filterAllows', () => {
  it('lets everything through with no filter, and a test always', () => {
    expect(filterAllows(null, 'assignment.declined')).toBe(true);
    expect(filterAllows(['payable.locked'], 'ping')).toBe(true);
  });

  it('lets through only what the filter names', () => {
    expect(filterAllows(['payable.locked'], 'payable.locked')).toBe(true);
    expect(filterAllows(['payable.locked'], 'assignment.offered')).toBe(false);
  });
});
