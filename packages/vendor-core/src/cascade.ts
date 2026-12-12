/**
 * Cascading offers (issue #429, `planning/vendor-spec.md`'s #429 note): a pool post whose
 * vendors come in groups, each group free to claim a fixed wait after the one before.
 * Pure: when a group opens is worked out from the post's time, never stored as an event
 * or held in a timer, so a restart can neither lose a widening nor repeat one.
 */

/** The most groups one post may have. Group 1 claims at once; the others wait their turn. */
export const MAX_CASCADE_GROUPS = 4;
/** The longest wait between two groups: a week. */
export const MAX_CASCADE_WAIT_HOURS = 168;

const HOUR_MS = 3_600_000;

/** Whether `hours` is a wait the owner may set: a whole number of hours from 1 to a week. */
export const isCascadeWait = (hours: unknown): hours is number =>
  typeof hours === 'number' &&
  Number.isInteger(hours) &&
  hours >= 1 &&
  hours <= MAX_CASCADE_WAIT_HOURS;

/**
 * When group `group` (1-based) of a post made at `postedAt` may claim: the post's own
 * time for group 1, then one more wait per group.
 *
 * @param postedAt The post's time, an ISO instant.
 * @param group The group's number, from 1 to {@link MAX_CASCADE_GROUPS}.
 * @param waitHours The wait between groups, as {@link isCascadeWait} allows.
 * @returns The instant the group opens, as an ISO string.
 * @throws RangeError for a group or a wait out of range, or a post time that is no instant.
 */
export function cascadeOpensAt(
  postedAt: string,
  group: number,
  waitHours: number,
): string {
  if (!Number.isInteger(group) || group < 1 || group > MAX_CASCADE_GROUPS) {
    throw new RangeError(`a cascade has groups 1 to ${MAX_CASCADE_GROUPS}`);
  }
  if (!isCascadeWait(waitHours)) {
    throw new RangeError(`a cascade waits 1 to ${MAX_CASCADE_WAIT_HOURS} whole hours`);
  }
  const start = Date.parse(postedAt);
  if (Number.isNaN(start)) throw new RangeError(`"${postedAt}" is not an instant`);
  return new Date(start + (group - 1) * waitHours * HOUR_MS).toISOString();
}

/**
 * Whether a pool member may see and claim the job at `now`: always on a plain post
 * (`opensAt` null), and on a cascade once their group's time has come.
 *
 * @param opensAt The member's opening instant as stored, or null for a plain post.
 * @param now The clock, in milliseconds since the epoch.
 */
export const poolMemberOpen = (opensAt: string | null, now: number): boolean =>
  opensAt === null || Date.parse(opensAt) <= now;
