/**
 * The revision marks as the grid reads them (issue #171, `v1-spec.md` §7.12):
 * which segments are revised now, and where marking one moves to. Whether a
 * mark holds is `isRevised` (`@cat-tool/core/model`), the server's own rule,
 * asked against the segment the page holds, so an edit made here drops the
 * badge with no request. Pure, so it is tested in node.
 */
import type { Segment } from '@cat-tool/core';
import { isRevised } from '@cat-tool/core/model';

import type { RevisionMark } from './api.js';
import { statusOf } from './gutter.js';

/** The stored marks, by segment: the version each was given at. */
export function markVersions(
  marks: readonly RevisionMark[],
): ReadonlyMap<number, string> {
  return new Map(marks.map((m) => [m.segmentId, m.version]));
}

/**
 * The segments revised now: those whose mark is their current version, confirmed
 * and not locked.
 *
 * @param segments The segments as the page holds them.
 * @param versions The stored marks (`markVersions`).
 * @returns The ids of the revised ones.
 */
export function revisedIds(
  segments: readonly Segment[],
  versions: ReadonlyMap<number, string>,
): ReadonlySet<number> {
  const ids = new Set<number>();
  for (const s of segments) if (isRevised(s, versions.get(s.id))) ids.add(s.id);
  return ids;
}

/**
 * Where marking a segment revised moves to: the next segment after `from` that is
 * confirmed and not revised. Forward only and no wrap, as confirm-and-advance
 * (`nextUnconfirmed`): a segment still to translate is not the reviser's yet.
 *
 * @param segments The segments in the order shown.
 * @param revised The ids revised now, the one just marked included.
 * @param from The index of the segment just marked (-1 to search from the start).
 * @returns The index to move to, or null when there is none below.
 */
export function nextUnrevised(
  segments: readonly Pick<Segment, 'id' | 'status' | 'locked'>[],
  revised: ReadonlySet<number>,
  from: number,
): number | null {
  for (let i = from + 1; i < segments.length; i++) {
    const s = segments[i]!;
    if (statusOf(s) === 'confirmed' && !revised.has(s.id)) return i;
  }
  return null;
}

/**
 * The name a file's revision table is saved under (issue #448): the file's own name, its
 * folders and extension dropped, then `.revision.docx`. The server's `Content-Disposition`
 * says the same; a download started from a blob cannot read it.
 *
 * @param relPath The file's path in the project.
 * @returns The name to save under.
 */
export function revisionTableName(relPath: string): string {
  const base = relPath.split(/[\\/]/).pop() || relPath;
  return `${base.replace(/\.[^.]+$/, '') || base}.revision.docx`;
}

/** How a vendor is named on the revisers' list: the roster's name, else their account number. */
export function vendorLabel(
  accountId: number,
  displayName: string | null | undefined,
): string {
  const name = displayName?.trim();
  return name ? name : `Vendor #${accountId}`;
}

/**
 * The roster vendors who can still be made a project's reviser (issue #447): everyone on the
 * roster not already one, by name. The server refuses the project's translator, with why; this
 * list does not guess it.
 *
 * @param roster The tenant's roster.
 * @param revisers The account ids that already revise the project.
 * @returns The choices, sorted by their label.
 */
export function reviserChoices(
  roster: readonly { accountId: number; displayName: string | null }[],
  revisers: readonly number[],
): { accountId: number; label: string }[] {
  const taken = new Set(revisers);
  return roster
    .filter((v) => !taken.has(v.accountId))
    .map((v) => ({
      accountId: v.accountId,
      label: vendorLabel(v.accountId, v.displayName),
    }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.accountId - b.accountId);
}
