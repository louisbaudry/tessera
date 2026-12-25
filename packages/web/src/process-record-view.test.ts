/** How a job's process record reads (issue #335). */
import { emptyErrorCounts } from '@cat-tool/core/model';
import { describe, expect, it } from 'vitest';

import type { OwnJob, ProcessRecord } from './api.js';
import {
  projectJobs,
  recordFileName,
  recordLines,
  stepLine,
} from './process-record-view.js';

const counts = emptyErrorCounts();
const record: ProcessRecord = {
  assignmentId: 7,
  projectName: 'brochure',
  pair: { src: 'en', tgt: 'de' },
  specialty: null,
  channel: 'direct',
  status: 'reviewed',
  offeredAt: '2026-03-02T10:00:00.000Z',
  deadline: null,
  steps: [],
  translator: { actor: 'account:10', label: 'Vera' },
  window: { from: '2026-03-02T10:00:00.000Z', until: '2026-03-06T10:00:00.000Z' },
  work: [{ actor: 'account:10', label: 'Vera', edited: 2, confirmed: 1 }],
  revision: {
    revisers: [{ actor: 'account:20', label: null, marked: 1 }],
    revisedNow: 1,
    confirmedNow: 2,
    errorsAtSignOff: { ...counts, style: { minor: 1, major: 0, critical: 0 } },
  },
  qa: { blockingAtDelivery: 0, dismissed: [{ rule: 'num.missing', count: 2 }] },
  machineDrafts: { acceptedSegments: 1, engines: [{ engine: 'deepl', model: 'm1' }] },
  release: { actor: 'account:1', label: 'Olga', at: '2026-03-06T10:00:00.000Z' },
};
const value = (r: ProcessRecord, label: string) =>
  recordLines(r).find((l) => l.label === label)?.value;

describe('a process record’s lines (issue #335)', () => {
  it('words each fact, naming a person by their label, else their actor', () => {
    expect(value(record, 'Translator')).toBe('Vera');
    expect(value(record, 'Work in the project')).toBe(
      'Vera (2 segments edited, 1 confirmed)',
    );
    expect(value(record, 'Revision')).toBe('account:20 (1 segment marked revised)');
    expect(value(record, 'Revised now')).toBe('1 of 2 confirmed segments');
    expect(value(record, 'Revision errors at sign-off')).toBe('1 minor');
    expect(value(record, 'QA')).toBe(
      '0 blocking findings at delivery; num.missing \u00d72 set aside',
    );
    expect(value(record, 'Machine drafts')).toBe(
      'used: 1 segment from a draft (deepl, m1)',
    );
    expect(value(record, 'Released')).toBe('Olga, 2026-03-06');
    expect(value(record, 'Read over')).toBe(
      '2026-03-02 to 2026-03-06, the whole project',
    );
  });

  it('says what is not there rather than leaving it blank', () => {
    const open: ProcessRecord = {
      ...record,
      translator: null,
      work: [],
      revision: { revisers: [], revisedNow: 0, confirmedNow: 0, errorsAtSignOff: null },
      qa: { blockingAtDelivery: null, dismissed: [] },
      machineDrafts: { acceptedSegments: 0, engines: [] },
      release: null,
      window: { ...record.window, until: null },
    };
    expect(value(open, 'Translator')).toBe('nobody accepted it');
    expect(value(open, 'Work in the project')).toBe('\u2014');
    expect(value(open, 'Revision errors at sign-off')).toMatch(/not counted/);
    expect(value(open, 'QA')).toMatch(/^blocking findings not counted at delivery; none/);
    expect(value(open, 'Machine drafts')).toBe('none accepted');
    expect(value(open, 'Released')).toBe('not yet signed off');
    expect(value(open, 'Read over')).toMatch(/to now,/);
    for (const line of recordLines(open)) expect(line.value).not.toBe('');
  });

  it('names the download by project and job, and keeps a project’s own jobs', () => {
    expect(recordFileName(record)).toBe('process-record-brochure-job-7.json');
    const job = (id: number, project: string) => ({ id, project }) as unknown as OwnJob;
    expect(
      projectJobs([job(3, 'a'), job(2, 'b'), job(1, 'a')], 'a').map((j) => j.id),
    ).toEqual([3, 1]);
  });
});

describe('a process record’s steps (issue #335)', () => {
  it('reads a step as its status, who and the day', () => {
    expect(
      stepLine(
        {
          from: null,
          to: 'offered',
          actor: 'account:1',
          label: 'Olga',
          at: '2026-03-02T10:00:00Z',
        },
        'Offered',
      ),
    ).toBe('Offered: Olga, 2026-03-02');
  });
});
