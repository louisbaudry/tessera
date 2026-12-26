/** The roster's competence panel (issue #334). */
import { describe, expect, it } from 'vitest';

import type { CompetenceView } from './api.js';
import {
  competenceLine,
  competenceStateLabel,
  readCompetenceForm,
} from './competence-view.js';

const record: CompetenceView = {
  id: 1,
  role: 'reviser',
  src: 'en',
  tgt: 'de',
  specialty: 'legal',
  qualification: 'Five years revising contracts',
  evidenceRef: 'Folder 3',
  validUntil: '2027-06-30',
  recordedBy: 'pm@example.com',
  recordedAt: '2026-01-01T00:00:00.000Z',
  withdrawn: null,
};

const form = {
  role: 'translator',
  src: ' en ',
  tgt: 'fr',
  specialty: '',
  qualification: ' Degree ',
  evidenceRef: 'File 1',
  validUntil: '',
};

describe('the competence panel (issue #334)', () => {
  it('writes a record as one line', () => {
    expect(competenceLine(record)).toBe(
      'Reviser, en \u2192 de (legal) \u00b7 Five years revising contracts \u00b7 evidence: Folder 3 \u00b7 until 2027-06-30',
    );
    expect(
      competenceLine({
        ...record,
        role: 'translator',
        specialty: null,
        validUntil: null,
      }),
    ).toBe(
      'Translator, en \u2192 de \u00b7 Five years revising contracts \u00b7 evidence: Folder 3 \u00b7 no end date',
    );
  });

  it('names the state by the one definition', () => {
    expect(competenceStateLabel(record, '2027-06-30')).toBe('current');
    expect(competenceStateLabel(record, '2027-07-01')).toBe('lapsed');
    expect(
      competenceStateLabel({ ...record, withdrawn: { by: 'x', at: 'y' } }, '2026-01-01'),
    ).toBe('withdrawn');
  });

  it('reads the form as the server would, or says what is wrong', () => {
    expect(readCompetenceForm(form)).toEqual({
      role: 'translator',
      src: 'en',
      tgt: 'fr',
      specialty: null,
      qualification: 'Degree',
      evidenceRef: 'File 1',
      validUntil: null,
    });
    expect(readCompetenceForm({ ...form, role: '' })).toBe('Choose a role.');
    expect(readCompetenceForm({ ...form, tgt: ' ' })).toBe('Name both languages.');
    expect(readCompetenceForm({ ...form, evidenceRef: '' })).toBe(
      'The evidence reference is empty.',
    );
    expect(readCompetenceForm({ ...form, validUntil: '2027-02-30' })).toMatch(
      /^The date/,
    );
  });
});
