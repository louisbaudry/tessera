/**
 * A vendor's competence records (issue #334, vendor-spec.md's #334 note): what a tenant keeps as
 * evidence that a vendor can translate or revise a pair, in its own words. Tessera names no
 * qualification route of ISO 17100: nobody here has read the standard, so the qualification is
 * the tenant's text and the mapping to the standard waits for someone holding it.
 *
 * Pure: the rules a record must meet and whether it is current, asked by the repository and the
 * screen alike.
 */

/** What a record evidences: translating, or revising, recorded apart. */
export const COMPETENCE_ROLES = ['translator', 'reviser'] as const;
export type CompetenceRole = (typeof COMPETENCE_ROLES)[number];

/** Whether a value is one of {@link COMPETENCE_ROLES}. */
export const isCompetenceRole = (value: unknown): value is CompetenceRole =>
  typeof value === 'string' && (COMPETENCE_ROLES as readonly string[]).includes(value);

/** The longest qualification or evidence reference, in characters. */
export const COMPETENCE_TEXT_LIMIT = 200;

/** What a person types for a record, before it is stored. */
export interface CompetenceInput {
  readonly qualification: string;
  readonly evidenceRef: string;
  /** `YYYY-MM-DD`, or null for a record with no end. */
  readonly validUntil: string | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// No control character: the text is shown on a screen and written to a CSV one day.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Whether `day` is a real `YYYY-MM-DD` date (2026-02-31 is not). */
function isDay(day: string): boolean {
  if (!DATE.test(day)) return false;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
}

/**
 * Why a record cannot be stored, or null when it can.
 *
 * @param input The qualification, the evidence reference and the date it holds until.
 * @returns A sentence saying what is wrong, or null.
 */
export function competenceProblem(input: CompetenceInput): string | null {
  for (const [name, text] of [
    ['qualification', input.qualification],
    ['evidence reference', input.evidenceRef],
  ] as const) {
    const trimmed = text.trim();
    if (trimmed === '') return `the ${name} is empty`;
    if (trimmed.length > COMPETENCE_TEXT_LIMIT) {
      return `the ${name} is longer than ${COMPETENCE_TEXT_LIMIT} characters`;
    }
    if (CONTROL.test(trimmed)) return `the ${name} holds a control character`;
  }
  if (input.validUntil !== null && !isDay(input.validUntil)) {
    return 'the date it holds until is not a date (YYYY-MM-DD)';
  }
  return null;
}

/** Where a record stands: current, past its date, or withdrawn. */
export type CompetenceState = 'current' | 'lapsed' | 'withdrawn';

/**
 * Where a record stands on a day. A withdrawal wins; a record holds through the whole of its
 * last day.
 *
 * @param record Its end date and whether it is withdrawn.
 * @param today `YYYY-MM-DD`, the reader's day (UTC).
 * @returns The state.
 */
export function competenceState(
  record: { readonly validUntil: string | null; readonly withdrawn: boolean },
  today: string,
): CompetenceState {
  if (record.withdrawn) return 'withdrawn';
  if (record.validUntil !== null && record.validUntil < today) return 'lapsed';
  return 'current';
}
