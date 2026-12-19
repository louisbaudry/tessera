import { describe, expect, it } from 'vitest';

import {
  isLiveStatement,
  STATEMENT_EVENT_KINDS,
  statementMove,
  statementStatusOf,
  type StatementStatus,
} from './statement.js';

describe('a payable statement (issue #158)', () => {
  it('is issued until its first event, then in the state of its latest', () => {
    expect(statementStatusOf(null)).toBe('issued');
    for (const kind of STATEMENT_EVENT_KINDS) expect(statementStatusOf(kind)).toBe(kind);
  });

  it('is confirmed or disputed by its vendor alone, while issued', () => {
    expect(statementMove('issued', 'confirmed', 'vendor')).toBeNull();
    expect(statementMove('issued', 'disputed', 'vendor')).toBeNull();
    expect(statementMove('issued', 'confirmed', 'owner')).toBe('not_this_party');
    expect(statementMove('issued', 'disputed', 'owner')).toBe('not_this_party');
  });

  it('is withdrawn by the owner alone, as issued or disputed', () => {
    expect(statementMove('issued', 'withdrawn', 'owner')).toBeNull();
    expect(statementMove('disputed', 'withdrawn', 'owner')).toBeNull();
    expect(statementMove('issued', 'withdrawn', 'vendor')).toBe('not_this_party');
  });

  it('is final once confirmed or withdrawn, and a dispute is not answered by confirming it', () => {
    const final: StatementStatus[] = ['confirmed', 'withdrawn'];
    for (const status of final) {
      for (const kind of STATEMENT_EVENT_KINDS) {
        for (const party of ['owner', 'vendor'] as const) {
          expect(statementMove(status, kind, party)).toBe('not_from_this_state');
        }
      }
    }
    expect(statementMove('disputed', 'confirmed', 'vendor')).toBe('not_from_this_state');
    expect(statementMove('disputed', 'disputed', 'vendor')).toBe('not_from_this_state');
  });

  it('holds its payables until withdrawn', () => {
    expect(isLiveStatement('issued')).toBe(true);
    expect(isLiveStatement('disputed')).toBe(true);
    expect(isLiveStatement('confirmed')).toBe(true);
    expect(isLiveStatement('withdrawn')).toBe(false);
  });
});
