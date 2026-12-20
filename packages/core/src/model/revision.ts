/**
 * The revision mark (`planning/v1-spec.md` §7.12, issue #171): a second person's
 * statement that they read a confirmed segment as it stands.
 *
 * A mark is the segment's version (`updatedAt`) when it was given, never a
 * status: any later write moves the version, so the mark lapses by itself and
 * nothing has to clear it. Pure, and in `model/` so the db layer, the server
 * and the SPA ask one definition.
 */

import type { Segment } from './segment.js';

/**
 * Whether `segment` is revised, given the version its mark was given at
 * (`undefined` or `null` when it has none). True only while that version is
 * still the segment's, the segment is `confirmed`, and it is not locked.
 *
 * @param segment The segment as stored now.
 * @param markedVersion The `updatedAt` the segment had when it was marked.
 * @returns Whether the mark still holds.
 */
export function isRevised(
  segment: Pick<Segment, 'status' | 'locked' | 'updatedAt'>,
  markedVersion: string | null | undefined,
): boolean {
  return (
    markedVersion != null &&
    markedVersion === segment.updatedAt &&
    segment.status === 'confirmed' &&
    !segment.locked
  );
}
