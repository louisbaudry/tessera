/**
 * How the editor shows revision errors (issue #449, `v1-spec.md` §7.14): the names of the
 * categories and severities, the file's errors in the order of their segments, and a count
 * read as words. What an error is, and what a score is, is `core`'s; this is only how they
 * read. Pure, so it is tested without a DOM.
 */
import {
  ERROR_CATEGORIES,
  ERROR_SEVERITIES,
  type ErrorCategory,
  type ErrorCounts,
  type ErrorSeverity,
} from '@cat-tool/core/model';

import type { RevisionErrorView } from './api.js';

/** A category as a person reads it. */
export const CATEGORY_LABEL: Record<ErrorCategory, string> = {
  accuracy: 'Accuracy',
  terminology: 'Terminology',
  language: 'Language',
  style: 'Style',
  locale: 'Locale',
  markup: 'Tags and formatting',
};

/** What each category means, shown as the choice's description. */
export const CATEGORY_HINT: Record<ErrorCategory, string> = {
  accuracy:
    'The target says something the source does not: a wrong meaning, an omission, an addition.',
  terminology: 'A term not rendered the way the glossary or the field requires.',
  language: 'Grammar, spelling or punctuation of the target language.',
  style: 'Register, tone or the client’s style guide.',
  locale: 'A date, number, unit or other format wrong for the target locale.',
  markup: 'A tag, formatting or the layout lost, moved or broken.',
};

/** A severity as a person reads it. */
export const SEVERITY_LABEL: Record<ErrorSeverity, string> = {
  minor: 'Minor',
  major: 'Major',
  critical: 'Critical',
};

/** The categories and severities in the order a form offers them. */
export const CATEGORY_CHOICES = ERROR_CATEGORIES;
/** Most severe last, as `core` orders them. */
export const SEVERITY_CHOICES = ERROR_SEVERITIES;

/** One error as the panel lists it: its segment's number in the file (from 1). */
export interface PanelError extends RevisionErrorView {
  readonly position: number;
}

/**
 * The file's errors in the order of their segments, then as recorded. An error whose
 * segment the page does not hold (a merge removed it since) is left out.
 *
 * @param errors The file's errors.
 * @param positions Segment id → index in the file.
 * @returns The errors with their segment's number.
 */
export function panelErrors(
  errors: readonly RevisionErrorView[],
  positions: ReadonlyMap<number, number>,
): PanelError[] {
  return errors
    .filter((e) => positions.has(e.segmentId))
    .map((e) => ({ ...e, position: positions.get(e.segmentId)! + 1 }))
    .sort((a, b) => a.position - b.position || a.id - b.id);
}

/**
 * "1 critical, 2 minor": the counts by severity, most severe first, leaving out a
 * severity with none; "no error" when there are none.
 *
 * @param counts Errors by category and severity.
 * @returns The phrase.
 */
export function severityBreakdown(counts: ErrorCounts): string {
  const parts: string[] = [];
  for (const s of [...ERROR_SEVERITIES].reverse()) {
    let n = 0;
    for (const c of ERROR_CATEGORIES) n += counts[c][s];
    if (n > 0) parts.push(`${n.toLocaleString()} ${s}`);
  }
  return parts.length === 0 ? 'no error' : parts.join(', ');
}

/**
 * "Accuracy 2, Style 1": the categories with any error, in the list's order.
 *
 * @param counts Errors by category and severity.
 * @returns The phrase, or null when there are none.
 */
export function categoryBreakdown(counts: ErrorCounts): string | null {
  const parts: string[] = [];
  for (const c of ERROR_CATEGORIES) {
    let n = 0;
    for (const s of ERROR_SEVERITIES) n += counts[c][s];
    if (n > 0) parts.push(`${CATEGORY_LABEL[c]} ${n.toLocaleString()}`);
  }
  return parts.length === 0 ? null : parts.join(', ');
}
