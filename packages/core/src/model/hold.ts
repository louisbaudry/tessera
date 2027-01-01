/**
 * Segment holds (`planning/v1-spec.md` §7.15, issue #173): while a person has a
 * segment open in the editor it is held, and a second person can neither open
 * it nor write to it until the hold is released or expires.
 *
 * A hold is not an access rule and does not replace the version check
 * (`baseUpdatedAt`): it only stops a collision that the version check would
 * otherwise catch after the fact. It lives in the server's memory alone, like a
 * glossary session: a restart forgets every hold, and nothing is lost but the
 * warning. A hold is its account's, not its tab's, so one person in two tabs is
 * never refused by themselves (the version check still guards them).
 *
 * Pure and in `model/`, so the server holds the rules and the SPA reads the same
 * timings.
 */

/** How long a hold lasts without being renewed: a closed tab frees its segment after this. */
export const HOLD_TTL_MS = 60_000;

/** How often the editor renews the hold of the segment it has open; well inside the TTL. */
export const HOLD_RENEW_MS = 20_000;

/** How often the editor asks which segments are held, to mark their rows. */
export const HOLD_POLL_MS = 10_000;

/** Who holds a segment: an account, and the label staff are shown (never logged). */
export interface HoldHolder {
  readonly accountId: number;
  readonly label: string;
}

/** One held segment of a project. */
export interface SegmentHold extends HoldHolder {
  readonly segmentId: number;
  /** Milliseconds since the epoch after which the hold is gone. */
  readonly expiresAt: number;
}

/** What a claim gave: the hold now the caller's, or the other person's that refused it. */
export type ClaimResult =
  | { readonly ok: true; readonly hold: SegmentHold }
  | { readonly ok: false; readonly hold: SegmentHold };

/**
 * Every project's holds, keyed by a project key the caller chooses (the server
 * uses the tenant id and the slug). Expired holds are dropped whenever the
 * project is read or written, so a closed tab's hold costs memory only until
 * someone next looks, and a project with none is forgotten.
 */
export class SegmentHolds {
  readonly #projects = new Map<string, Map<number, SegmentHold>>();

  /**
   * Takes or renews the hold of one segment. Renewing one's own hold moves its
   * expiry; a segment another account holds is refused with that hold. An account
   * may hold several segments of a project at once (a segment just left keeps its
   * hold until its writes have landed and the editor releases it).
   *
   * @param project The project's key.
   * @param segmentId The segment to hold.
   * @param holder Who asks.
   * @param now The clock, in milliseconds since the epoch.
   * @returns The hold now the caller's, or the other person's.
   */
  claim(
    project: string,
    segmentId: number,
    holder: HoldHolder,
    now: number,
  ): ClaimResult {
    const holds = this.#live(project, now);
    const current = holds?.get(segmentId);
    if (current && current.accountId !== holder.accountId) {
      return { ok: false, hold: current };
    }
    const hold: SegmentHold = {
      segmentId,
      accountId: holder.accountId,
      label: holder.label,
      expiresAt: now + HOLD_TTL_MS,
    };
    const map = holds ?? new Map<number, SegmentHold>();
    map.set(segmentId, hold);
    this.#projects.set(project, map);
    return { ok: true, hold };
  }

  /**
   * Releases a segment the account holds. Releasing a hold that is another's, or
   * none, changes nothing.
   *
   * @returns Whether a hold of this account was released.
   */
  release(project: string, segmentId: number, accountId: number, now: number): boolean {
    const holds = this.#live(project, now);
    const current = holds?.get(segmentId);
    if (!holds || !current || current.accountId !== accountId) return false;
    holds.delete(segmentId);
    if (holds.size === 0) this.#projects.delete(project);
    return true;
  }

  /**
   * The hold on a segment held by someone other than `accountId`, or null: what a
   * write asks before it goes.
   */
  heldByOther(
    project: string,
    segmentId: number,
    accountId: number,
    now: number,
  ): SegmentHold | null {
    const current = this.#live(project, now)?.get(segmentId);
    return current && current.accountId !== accountId ? current : null;
  }

  /** Every live hold of a project, by segment id. */
  list(project: string, now: number): readonly SegmentHold[] {
    const holds = this.#live(project, now);
    return holds ? [...holds.values()].sort((a, b) => a.segmentId - b.segmentId) : [];
  }

  /** A project's holds with the expired ones dropped, or undefined when none is left. */
  #live(project: string, now: number): Map<number, SegmentHold> | undefined {
    const holds = this.#projects.get(project);
    if (!holds) return undefined;
    for (const [id, hold] of holds) if (hold.expiresAt <= now) holds.delete(id);
    if (holds.size === 0) {
      this.#projects.delete(project);
      return undefined;
    }
    return holds;
  }
}
