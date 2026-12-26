/** A vendor's competence records: the rules and the state (issue #334). */
import { describe, expect, it } from 'vitest';

import {
  COMPETENCE_TEXT_LIMIT,
  competenceProblem,
  competenceState,
  isCompetenceRole,
} from './competence.js';

const ok = {
  qualification: 'Degree in translation',
  evidenceRef: 'File 12',
  validUntil: null,
};

describe('a competence record (issue #334)', () => {
  it('takes a qualification and an evidence reference, and an optional real date', () => {
    expect(competenceProblem(ok)).toBeNull();
    expect(competenceProblem({ ...ok, validUntil: '2028-02-29' })).toBeNull();
    expect(competenceProblem({ ...ok, qualification: '  ' })).toBe(
      'the qualification is empty',
    );
    expect(competenceProblem({ ...ok, evidenceRef: '' })).toBe(
      'the evidence reference is empty',
    );
    expect(
      competenceProblem({ ...ok, evidenceRef: 'x'.repeat(COMPETENCE_TEXT_LIMIT + 1) }),
    ).toMatch(/longer than 200/);
    expect(competenceProblem({ ...ok, qualification: 'a\u0007b' })).toMatch(/control/);
    expect(competenceProblem({ ...ok, validUntil: '2027-02-29' })).toMatch(/not a date/);
    expect(competenceProblem({ ...ok, validUntil: '31/12/2027' })).toMatch(/not a date/);
  });

  it('names its two roles and nothing else', () => {
    expect(isCompetenceRole('translator')).toBe(true);
    expect(isCompetenceRole('reviser')).toBe(true);
    expect(isCompetenceRole('proofreader')).toBe(false);
  });

  it('is current through its last day, lapsed after, and withdrawn whatever its date', () => {
    expect(competenceState({ validUntil: null, withdrawn: false }, '2030-01-01')).toBe(
      'current',
    );
    expect(
      competenceState({ validUntil: '2027-06-30', withdrawn: false }, '2027-06-30'),
    ).toBe('current');
    expect(
      competenceState({ validUntil: '2027-06-30', withdrawn: false }, '2027-07-01'),
    ).toBe('lapsed');
    expect(competenceState({ validUntil: null, withdrawn: true }, '2026-01-01')).toBe(
      'withdrawn',
    );
  });
});
