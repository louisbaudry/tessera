import { describe, expect, it } from 'vitest';

import {
  appendPage,
  callOutcome,
  callTime,
  engineLabel,
  limitFieldLabel,
  limitLine,
  limitText,
  outcomeSummary,
  parseLimit,
  SPEND_UNITS,
  unitsLabel,
  withLimits,
  type CallRow,
  type SpendRow,
  type SpendView,
} from './ai-spend-view.js';

const row = (over: Partial<SpendRow> = {}): SpendRow => ({
  engine: 'tessera',
  model: 'm-1',
  unit: 'tokens',
  calls: 10,
  inputUnits: 12345,
  outputUnits: 2000,
  stored: 8,
  rejected: 1,
  discarded: 1,
  ...over,
});

describe('engineLabel', () => {
  it('names both engines, and the model beside the first', () => {
    expect(engineLabel('deepl', 'deepl-v2')).toBe('DeepL');
    expect(engineLabel('tessera', 'm-1')).toBe('Tessera engine (m-1)');
  });
});

describe('unitsLabel', () => {
  it('shows input and output tokens, grouped, with the unit named', () => {
    expect(unitsLabel(row())).toBe('12,345 in, 2,000 out tokens');
  });

  it('shows DeepL’s characters as one count, since it reports no output', () => {
    expect(
      unitsLabel(
        row({ engine: 'deepl', unit: 'characters', inputUnits: 3000, outputUnits: 0 }),
      ),
    ).toBe('3,000 characters');
  });
});

describe('outcomeSummary', () => {
  it('says how many replies were kept, and names the paid-for ones that were not', () => {
    expect(outcomeSummary(row())).toBe('8 of 10 kept, 1 refused, 1 dropped');
  });

  it('says nothing extra when every reply was kept', () => {
    expect(outcomeSummary(row({ calls: 3, stored: 3, rejected: 0, discarded: 0 }))).toBe(
      '3 of 3 kept',
    );
  });

  it('counts a single reply plainly', () => {
    expect(outcomeSummary(row({ calls: 1, stored: 0, rejected: 1, discarded: 0 }))).toBe(
      '0 of 1 kept, 1 refused',
    );
  });
});

const call = (id: number, over: Partial<CallRow> = {}): CallRow => ({
  id,
  segmentId: id,
  engine: 'tessera',
  model: 'm-1',
  unit: 'tokens',
  inputUnits: 10,
  outputUnits: 2,
  outcome: 'stored',
  at: '2026-11-01T14:05:09.123Z',
  ...over,
});

describe('the per-call log', () => {
  it('names each outcome as the summary does', () => {
    expect(callOutcome('stored')).toBe('Kept');
    expect(callOutcome('rejected')).toBe('Refused');
    expect(callOutcome('discarded')).toBe('Dropped');
  });

  it('shows a reply’s time to the minute in UTC, and an odd stamp as it is', () => {
    expect(callTime('2026-11-01T14:05:09.123Z')).toBe('2026-11-01 14:05 UTC');
    expect(callTime('yesterday')).toBe('yesterday');
  });

  it('appends an older page and never shows a row twice', () => {
    const shown = [call(5), call(4)];
    expect(
      appendPage(shown, { calls: [call(4), call(3)], next: null }).map((c) => c.id),
    ).toEqual([5, 4, 3]);
  });
});

describe('a project’s spend limit (D43)', () => {
  const none = { limit: null, spent: 0, reached: false };

  it('says what was used against the limit, grouped, in the unit’s own word', () => {
    expect(limitLine('tokens', { limit: 50000, spent: 12345, reached: false })).toBe(
      '12,345 of 50,000 tokens used',
    );
    expect(limitLine('characters', { limit: 9000, spent: 0, reached: false })).toBe(
      '0 of 9,000 characters used',
    );
  });

  it('says there is no limit when there is none', () => {
    expect(limitLine('tokens', { limit: null, spent: 12345, reached: false })).toBe(
      '12,345 tokens used, no limit',
    );
  });

  it('says drafting has stopped once the server says the limit is reached', () => {
    expect(limitLine('tokens', { limit: 50000, spent: 50120, reached: true })).toBe(
      '50,120 of 50,000 tokens used: limit reached, drafting has stopped',
    );
    // The page words what the server decided; it does not compare the numbers itself.
    expect(limitLine('tokens', { limit: 50000, spent: 50120, reached: false })).toBe(
      '50,120 of 50,000 tokens used',
    );
  });

  it('reads a typed limit: a whole number, grouped or not, and empty for none', () => {
    expect(parseLimit('50000')).toBe(50000);
    expect(parseLimit(' 50,000 ')).toBe(50000);
    expect(parseLimit('1 000 000')).toBe(1000000);
    expect(parseLimit('')).toBeNull();
    expect(parseLimit('   ')).toBeNull();
  });

  it('refuses what is not a positive whole number', () => {
    for (const bad of [
      '0',
      '-5',
      '1.5',
      'ten',
      '1e6',
      '1234567890123456',
      '50k',
      '0,000',
    ])
      expect(parseLimit(bad), bad).toBeUndefined();
  });

  it('shows a limit in its field as plain digits, and nothing for none', () => {
    expect(limitText(50000)).toBe('50000');
    expect(limitText(null)).toBe('');
    expect(parseLimit(limitText(50000))).toBe(50000);
  });

  it('names each unit’s field by the engine it limits, for every unit', () => {
    expect(limitFieldLabel('tokens', 'alpha')).toBe(
      'Token limit for alpha (Tessera engine)',
    );
    expect(limitFieldLabel('characters', 'alpha')).toBe(
      'Character limit for alpha (DeepL)',
    );
    expect(SPEND_UNITS).toEqual(['tokens', 'characters']);
  });

  it('puts a project’s new limits into the view, and lists a project that had none', () => {
    const view: SpendView = {
      projects: [
        {
          name: 'alpha',
          usage: { rows: [], calls: 0 },
          limits: { tokens: none, characters: none },
        },
      ],
      others: ['beta', 'quiet'],
      total: { rows: [], calls: 0 },
    };
    const limits = {
      tokens: { limit: 500, spent: 0, reached: false },
      characters: none,
    };
    const changed = withLimits(view, 'alpha', limits);
    expect(changed.projects[0]!.limits).toEqual(limits);
    expect(changed.others).toEqual(['beta', 'quiet']);
    expect(view.projects[0]!.limits.tokens).toEqual(none);

    // Two changes applied one on the other keep both: what the screen relies on when two
    // saves are answered in turn.
    const other = { tokens: none, characters: { limit: 9000, spent: 0, reached: false } };
    const both = withLimits(withLimits(view, 'alpha', limits), 'beta', other);
    expect(both.projects.map((p) => [p.name, p.limits])).toEqual([
      ['alpha', limits],
      ['beta', other],
    ]);

    // A project that was only named joins the list, in name order, with no usage.
    const added = withLimits(changed, 'beta', limits);
    expect(added.projects.map((p) => p.name)).toEqual(['alpha', 'beta']);
    expect(added.projects[1]).toEqual({
      name: 'beta',
      usage: { rows: [], calls: 0 },
      limits,
    });
    expect(added.others).toEqual(['quiet']);
  });
});
