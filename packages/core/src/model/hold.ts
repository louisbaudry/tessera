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

/** A held segment as stored: its holder, and each of the holder's tabs with its own expiry. */
interface StoredHold extends HoldHolder {
  readonly tabs: Map<string, number>;
}

/**
 * Every project's holds, keyed by a project key the caller chooses (the server
 * uses the tenant id and the slug). Expired holds are dropped whenever the
 * project is read or written, so a closed tab's hold costs memory only until
 * someone next looks, and a project with none is forgotten.
 *
 * A hold is the account's, but it is kept per tab: each of the account's tabs
 * that has the segment open renews and releases its own entry, and the hold
 * lasts while any of them does, so one tab leaving a segment never frees it
 * under another tab of the same person (a PR review found that).
 */
export class SegmentHolds {
  readonly #projects = new Map<string, Map<number, StoredHold>>();

  /**
   * Takes or renews one tab's hold of one segment. Renewing moves that tab's
   * expiry; a segment another account holds is refused with that hold. An account
   * may hold several segments of a project at once (a segment just left keeps its
   * hold until its writes have landed and the editor releases it).
   *
   * @param project The project's key.
   * @param segmentId The segment to hold.
   * @param holder Who asks.
   * @param tab The asking tab's own id, minted by the editor.
   * @param now The clock, in milliseconds since the epoch.
   * @returns The hold now the caller's, or the other person's.
   */
  claim(
    project: string,
    segmentId: number,
    holder: HoldHolder,
    tab: string,
    now: number,
  ): ClaimResult {
    const holds = this.#live(project, now);
    const current = holds?.get(segmentId);
    if (current && current.accountId !== holder.accountId) {
      return { ok: false, hold: view(segmentId, current) };
    }
    const stored: StoredHold = current ?? {
      accountId: holder.accountId,
      label: holder.label,
      tabs: new Map(),
    };
    stored.tabs.set(tab, now + HOLD_TTL_MS);
    const map = holds ?? new Map<number, StoredHold>();
    map.set(segmentId, stored);
    this.#projects.set(project, map);
    return { ok: true, hold: view(segmentId, stored) };
  }

  /**
   * Releases one tab's hold of a segment the account holds; the hold lasts while
   * another of its tabs still has it. Releasing a hold that is another's, or none,
   * changes nothing.
   *
   * @returns Whether a tab of this account was released.
   */
  release(
    project: string,
    segmentId: number,
    accountId: number,
    tab: string,
    now: number,
  ): boolean {
    const holds = this.#live(project, now);
    const current = holds?.get(segmentId);
    if (!holds || !current || current.accountId !== accountId) return false;
    if (!current.tabs.delete(tab)) return false;
    if (current.tabs.size === 0) holds.delete(segmentId);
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
    return current && current.accountId !== accountId ? view(segmentId, current) : null;
  }

  /** Every live hold of a project, by segment id. */
  list(project: string, now: number): readonly SegmentHold[] {
    const holds = this.#live(project, now);
    return holds
      ? [...holds].map(([id, h]) => view(id, h)).sort((a, b) => a.segmentId - b.segmentId)
      : [];
  }

  /** A project's holds with the expired tabs dropped, or undefined when none is left. */
  #live(project: string, now: number): Map<number, StoredHold> | undefined {
    const holds = this.#projects.get(project);
    if (!holds) return undefined;
    for (const [id, hold] of holds) {
      for (const [tab, expiresAt] of hold.tabs)
        if (expiresAt <= now) hold.tabs.delete(tab);
      if (hold.tabs.size === 0) holds.delete(id);
    }
    if (holds.size === 0) {
      this.#projects.delete(project);
      return undefined;
    }
    return holds;
  }
}

/** A stored hold as callers see it: the holder and the latest of its tabs' expiries. */
function view(segmentId: number, stored: StoredHold): SegmentHold {
  return {
    segmentId,
    accountId: stored.accountId,
    label: stored.label,
    expiresAt: Math.max(...stored.tabs.values()),
  };
}
