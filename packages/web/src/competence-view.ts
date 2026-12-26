/**
 * What the roster's competence panel says about a record (issue #334, vendor-spec.md's #334
 * note): one line per record, its state from `competenceState` (the one definition), and the
 * caveat that the record is the tenant's evidence and no ISO route. Pure, so it is tested in node.
 */

import {
  competenceProblem,
  competenceState,
  type CompetenceState,
} from '@cat-tool/vendor-core';

import type { CompetenceDraft, CompetenceView } from './api.js';

/** Said under the panel: what a record is, and what it is not. */
export const COMPETENCE_CAVEAT =
  'Each record is evidence your team keeps, in its own words. Tessera names no ISO 17100 qualification route and checks nothing: nothing filters or gates on these records.';

const STATE_LABEL: Record<CompetenceState, string> = {
  current: 'current',
  lapsed: 'lapsed',
  withdrawn: 'withdrawn',
};

/**
 * Where a record stands today, as a word.
 *
 * @param record The record as the server sent it.
 * @param today `YYYY-MM-DD`.
 * @returns `current`, `lapsed` or `withdrawn`.
 */
export function competenceStateLabel(record: CompetenceView, today: string): string {
  return STATE_LABEL[
    competenceState(
      { validUntil: record.validUntil, withdrawn: record.withdrawn !== null },
      today,
    )
  ];
}

/**
 * A record as one line: role and pair, specialty, qualification, evidence and end date.
 *
 * @param record The record.
 * @returns The line.
 */
export function competenceLine(record: CompetenceView): string {
  const role = record.role === 'reviser' ? 'Reviser' : 'Translator';
  return [
    `${role}, ${record.src} \u2192 ${record.tgt}${record.specialty ? ` (${record.specialty})` : ''}`,
    record.qualification,
    `evidence: ${record.evidenceRef}`,
    record.validUntil ? `until ${record.validUntil}` : 'no end date',
  ].join(' \u00b7 ');
}

/**
 * Reads the form into a draft, or says what is wrong with it, with the same rules the server
 * applies (`competenceProblem`), so a refusal is shown before the request.
 *
 * @param form The fields as typed.
 * @returns The draft, or a sentence for the form.
 */
export function readCompetenceForm(form: {
  role: string;
  src: string;
  tgt: string;
  specialty: string;
  qualification: string;
  evidenceRef: string;
  validUntil: string;
}): CompetenceDraft | string {
  if (form.role !== 'translator' && form.role !== 'reviser') return 'Choose a role.';
  if (form.src.trim() === '' || form.tgt.trim() === '') return 'Name both languages.';
  const validUntil = form.validUntil.trim() === '' ? null : form.validUntil.trim();
  const problem = competenceProblem({
    qualification: form.qualification,
    evidenceRef: form.evidenceRef,
    validUntil,
  });
  if (problem) return `${problem[0]!.toUpperCase()}${problem.slice(1)}.`;
  return {
    role: form.role,
    src: form.src.trim(),
    tgt: form.tgt.trim(),
    specialty: form.specialty.trim() === '' ? null : form.specialty.trim(),
    qualification: form.qualification.trim(),
    evidenceRef: form.evidenceRef.trim(),
    validUntil,
  };
}
