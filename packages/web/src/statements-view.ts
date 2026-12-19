/**
 * What the statement screens decide, kept out of the components (issue #158;
 * `vendor-spec.md`, the #158 note): how a statement's state reads, which answers
 * each side may give in it, and which periods and notes the server will take. The
 * moves themselves are `vendor-core`'s `statementMove`, asked here rather than
 * copied, so the buttons on screen are the moves the server allows.
 */
import { statementMove, type StatementStatus } from '@cat-tool/vendor-core';

/** A statement's state, in words. */
export function statementStatusLabel(status: StatementStatus): string {
  switch (status) {
    case 'issued':
      return 'Awaiting the vendor';
    case 'confirmed':
      return 'Confirmed by the vendor';
    case 'disputed':
      return 'Disputed';
    case 'withdrawn':
      return 'Withdrawn';
  }
}

/** The same state as the vendor reads it: the statement is theirs to answer. */
export function vendorStatusLabel(status: StatementStatus): string {
  switch (status) {
    case 'issued':
      return 'Awaiting your answer';
    case 'confirmed':
      return 'You confirmed it';
    case 'disputed':
      return 'You disputed it';
    case 'withdrawn':
      return 'Withdrawn';
  }
}

/** "2026-03-01 to 2026-03-31", or the one day when the period is a day. */
export function periodLabel(from: string, to: string): string {
  return from === to ? from : `${from} to ${to}`;
}

/** Whether the vendor can still confirm or dispute: the answers `statementMove` allows them. */
export function vendorCanAnswer(status: StatementStatus): boolean {
  return (
    statementMove(status, 'confirmed', 'vendor') === null ||
    statementMove(status, 'disputed', 'vendor') === null
  );
}

/** Whether the owner can withdraw it. */
export function ownerCanWithdraw(status: StatementStatus): boolean {
  return statementMove(status, 'withdrawn', 'owner') === null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Why a period would be refused, or null. The server has the last word
 * (`issueStatement`); this spares a round trip for what a person can see: both
 * days, in order, and not after today (UTC, as the server counts it).
 */
export function periodProblem(from: string, to: string, today: string): string | null {
  if (!DATE.test(from) || !DATE.test(to))
    return 'Pick the first and last day of the period.';
  if (from > to) return 'The period ends before it starts.';
  if (to > today)
    return 'A statement cannot end after today: a later payable could still lock.';
  return null;
}

/** Why a dispute cannot be sent, or null: it says what is wrong, in at most 2,000 characters. */
export function disputeProblem(note: string): string | null {
  const text = note.trim();
  if (text === '') return 'Say what is wrong, so the owner can correct it.';
  if (text.length > 2000) return 'Keep the note to 2,000 characters.';
  return null;
}
