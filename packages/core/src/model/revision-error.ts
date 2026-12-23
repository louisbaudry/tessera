/**
 * Revision errors (`planning/v1-spec.md` §7.14, issue #449): what a reviser found wrong in
 * a segment, as a category and a severity, and the weighted score a job's or a vendor's
 * errors come to.
 *
 * The categories and severities are closed lists, frozen as literals in the migrations
 * that check them (`db/check-lists.test.ts` ties the newest to these). The idea of typed
 * errors with severities is the industry's (MQM, and ISO 5060's typology, which has not
 * been read here); the six names and their meanings are Tessera's own, and nothing here
 * claims to follow either. The weights and the pass mark are a tenant's setting; the
 * defaults below are Tessera's choice, taken from no standard. Pure, and in `model/` so the
 * db layer, the vendor record, the server and the SPA ask one definition.
 */

/**
 * What kind of error a reviser found:
 *
 * - `accuracy`: the target says something the source does not (a wrong meaning, an
 *   omission, an addition).
 * - `terminology`: a term not rendered the way the glossary or the field requires.
 * - `language`: grammar, spelling or punctuation of the target language broken.
 * - `style`: register, tone or the client's style guide not followed.
 * - `locale`: a date, number, unit or other format wrong for the target locale.
 * - `markup`: a tag, a formatting span or the layout lost, moved or broken.
 */
export const ERROR_CATEGORIES = [
  'accuracy',
  'terminology',
  'language',
  'style',
  'locale',
  'markup',
] as const;
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

/**
 * How much an error matters: `minor` (noticed, not misleading), `major` (misleads or
 * must be fixed before delivery), `critical` (could cause harm or legal, safety or
 * financial consequences). Ordered from least to most.
 */
export const ERROR_SEVERITIES = ['minor', 'major', 'critical'] as const;
export type ErrorSeverity = (typeof ERROR_SEVERITIES)[number];

/** Penalty points per error of each severity. */
export type ErrorWeights = Readonly<Record<ErrorSeverity, number>>;

/** The weights a tenant has until it sets its own: Tessera's choice, from no standard. */
export const DEFAULT_ERROR_WEIGHTS: ErrorWeights = { minor: 1, major: 5, critical: 10 };

/** The highest weight, and the highest pass mark, a tenant may set. */
export const MAX_ERROR_WEIGHT = 100;
export const MAX_PASS_MARK = 1000;

/** Errors counted by category, then severity; a cell with none is 0. */
export type ErrorCounts = Readonly<
  Record<ErrorCategory, Readonly<Record<ErrorSeverity, number>>>
>;

/** Counts with every cell at 0. */
export function emptyErrorCounts(): ErrorCounts {
  return Object.fromEntries(
    ERROR_CATEGORIES.map((c) => [c, { minor: 0, major: 0, critical: 0 }]),
  ) as ErrorCounts;
}

/** Whether a value is one of `ERROR_CATEGORIES`. */
export function isErrorCategory(value: unknown): value is ErrorCategory {
  return (ERROR_CATEGORIES as readonly unknown[]).includes(value);
}

/** Whether a value is one of `ERROR_SEVERITIES`. */
export function isErrorSeverity(value: unknown): value is ErrorSeverity {
  return (ERROR_SEVERITIES as readonly unknown[]).includes(value);
}

/**
 * Two sets of counts added cell by cell.
 *
 * @param a One set.
 * @param b The other.
 * @returns Their sum, a new object.
 */
export function addErrorCounts(a: ErrorCounts, b: ErrorCounts): ErrorCounts {
  return Object.fromEntries(
    ERROR_CATEGORIES.map((c) => [
      c,
      Object.fromEntries(ERROR_SEVERITIES.map((s) => [s, a[c][s] + b[c][s]])),
    ]),
  ) as ErrorCounts;
}

/**
 * How many errors the counts hold, every category and severity together.
 *
 * @param counts The counts.
 * @returns Their total.
 */
export function totalErrors(counts: ErrorCounts): number {
  let total = 0;
  for (const c of ERROR_CATEGORIES)
    for (const s of ERROR_SEVERITIES) total += counts[c][s];
  return total;
}

/**
 * The penalty points of the counts under `weights`: each error times its severity's
 * weight. The category does not weigh; it says where the points came from.
 *
 * @param counts The counts.
 * @param weights Points per severity.
 * @returns The points, summed.
 */
export function errorPoints(counts: ErrorCounts, weights: ErrorWeights): number {
  let points = 0;
  for (const c of ERROR_CATEGORIES) {
    for (const s of ERROR_SEVERITIES) points += counts[c][s] * weights[s];
  }
  return points;
}

/**
 * The error score: penalty points per thousand words revised, or null for no words (a
 * score over nothing is not 0). The one definition: a screen shows it beside the counts,
 * the points and the words it is over, never alone, and never computes it.
 *
 * @param points The penalty points (`errorPoints`).
 * @param words The words the errors were found in.
 * @returns Points per thousand words, or null.
 */
export function errorScore(points: number, words: number): number | null {
  if (!(words > 0)) return null;
  return (points * 1000) / words;
}

/**
 * Whether a score is within a pass mark (points per thousand words at most). Null when
 * there is no score, or no pass mark: a tenant with none set is told nothing.
 *
 * @param score The error score, or null.
 * @param passMark The tenant's pass mark, or null.
 * @returns True within the mark, false above it, null when either is missing.
 */
export function meetsPassMark(
  score: number | null,
  passMark: number | null,
): boolean | null {
  if (score === null || passMark === null) return null;
  return score <= passMark;
}

/**
 * Why a set of weights or a pass mark cannot be stored, or null when it can: each weight
 * a whole number from 0 to `MAX_ERROR_WEIGHT`, not decreasing with severity, and the pass
 * mark null or a number from 0 to `MAX_PASS_MARK`.
 *
 * @param weights The weights asked for.
 * @param passMark The pass mark asked for.
 * @returns A message for a 400, or null.
 */
export function errorScoringProblem(
  weights: ErrorWeights,
  passMark: number | null,
): string | null {
  for (const s of ERROR_SEVERITIES) {
    const w = weights[s];
    if (!Number.isInteger(w) || w < 0 || w > MAX_ERROR_WEIGHT) {
      return `the ${s} weight must be a whole number from 0 to ${MAX_ERROR_WEIGHT}`;
    }
  }
  if (weights.minor > weights.major || weights.major > weights.critical) {
    return 'a more severe error must not weigh less than a lesser one';
  }
  if (
    passMark !== null &&
    (typeof passMark !== 'number' ||
      !Number.isFinite(passMark) ||
      passMark < 0 ||
      passMark > MAX_PASS_MARK)
  ) {
    return `the pass mark must be a number from 0 to ${MAX_PASS_MARK}`;
  }
  return null;
}
