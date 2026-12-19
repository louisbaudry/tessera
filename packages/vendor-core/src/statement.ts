/**
 * A statement of locked payables that the vendor confirms or disputes (issue #158, vendor-spec.md's
 * #158 note). Pure: the events a statement can carry, its state as the latest of them, and the one
 * check of who may make which move from which state. The statement's lines and their amounts are
 * frozen in the roster; nothing here computes money.
 */

/** What can happen to an issued statement. `issued` is the statement's own row, not an event. */
export const STATEMENT_EVENT_KINDS = ['confirmed', 'disputed', 'withdrawn'] as const;
export type StatementEventKind = (typeof STATEMENT_EVENT_KINDS)[number];

/** A statement's state: as issued, or after its latest event. */
export type StatementStatus = 'issued' | StatementEventKind;

/** Who answers a statement: the vendor it is for, or the owner's staff who issued it. */
export type StatementParty = 'owner' | 'vendor';

/** The state after the latest event, or `issued` with none. */
export function statementStatusOf(latest: StatementEventKind | null): StatementStatus {
  return latest ?? 'issued';
}

/**
 * The moves a statement allows, by party. The vendor confirms or disputes one as issued; the owner
 * withdraws one as issued or disputed. Confirmed and withdrawn are final: a correction is a
 * withdrawal and a new statement, so a confirmation always names the amounts it agreed to.
 */
const MOVES: Readonly<
  Record<StatementStatus, Partial<Record<StatementEventKind, StatementParty>>>
> = {
  issued: { confirmed: 'vendor', disputed: 'vendor', withdrawn: 'owner' },
  disputed: { withdrawn: 'owner' },
  confirmed: {},
  withdrawn: {},
};

/** Why a move was refused: not a move from this state, or not this party's to make. */
export type StatementMoveRefusal = 'not_from_this_state' | 'not_this_party';

/**
 * Whether `party` may record `kind` on a statement in `status`: null when it may, else why not.
 * The one definition of a statement's moves; a route or a repository never writes its own.
 */
export function statementMove(
  status: StatementStatus,
  kind: StatementEventKind,
  party: StatementParty,
): StatementMoveRefusal | null {
  const who = MOVES[status][kind];
  if (who === undefined) return 'not_from_this_state';
  return who === party ? null : 'not_this_party';
}

/** Whether a statement still holds its payables: anything but withdrawn. */
export function isLiveStatement(status: StatementStatus): boolean {
  return status !== 'withdrawn';
}
