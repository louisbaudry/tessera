/**
 * What the editor makes of segment holds (issue #173, `v1-spec.md` §7.15):
 * which rows someone else has open, what a refused open says, and whether an
 * answer from the server was a hold's refusal at all. Pure, so it is tested in
 * node; `Grid.tsx` does the requests and the timers.
 */

import { ApiError, type SegmentHoldView } from './api.js';

/**
 * The segments someone other than this account has open, with who when the
 * server said (staff only), else null.
 */
export function heldByOthers(
  holds: readonly SegmentHoldView[],
): ReadonlyMap<number, string | null> {
  const held = new Map<number, string | null>();
  for (const hold of holds) if (!hold.mine) held.set(hold.segmentId, hold.by);
  return held;
}

/**
 * Who holds a segment, when `err` is the server's refusal of a held one: a
 * string for staff, null for "someone else". Undefined for any other failure
 * (a version conflict, a lost connection), which is not a hold's.
 */
export function holdRefusal(err: unknown): string | null | undefined {
  if (!(err instanceof ApiError) || err.status !== 409) return undefined;
  const body = err.body as { heldBy?: unknown } | null;
  if (body === null || typeof body !== 'object' || !('heldBy' in body)) return undefined;
  return typeof body.heldBy === 'string' ? body.heldBy : null;
}

/** What the grid says when a segment it would open is someone else's. */
export function holdNote(position: number | undefined, by: string | null): string {
  const which = position === undefined ? 'This segment' : `Segment ${position}`;
  const whose = by === null ? "someone else's editor" : `the editor of ${by}`;
  return `${which} is open in ${whose}. It opens for you once they leave it.`;
}

/** The label a held row shows in place of its target's click-to-edit. */
export function heldLabel(by: string | null): string {
  return by === null ? 'In use by someone else' : `In use by ${by}`;
}
