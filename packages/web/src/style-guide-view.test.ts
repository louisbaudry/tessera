import { STYLE_GUIDE_MAX_CHARS } from '@cat-tool/core/model';
import { describe, expect, it } from 'vitest';

import { styleGuideCaption, styleGuideFormState } from './style-guide-view.js';

describe('styleGuideFormState', () => {
  it('saves only a changed text that core accepts', () => {
    expect(styleGuideFormState('Formal.', 'Formal.')).toMatchObject({
      dirty: false,
      canSave: false,
    });
    expect(styleGuideFormState('Formal.', 'Informal.')).toMatchObject({
      dirty: true,
      problem: null,
      canSave: true,
      remaining: STYLE_GUIDE_MAX_CHARS - 9,
    });
    // Clearing a guide is a save like any other.
    expect(styleGuideFormState('Formal.', '').canSave).toBe(true);
  });

  it('refuses what the route would refuse', () => {
    const over = styleGuideFormState('', 'a'.repeat(STYLE_GUIDE_MAX_CHARS + 1));
    expect(over).toMatchObject({ canSave: false, remaining: -1 });
    expect(over.problem).toMatch(/at most/);
    expect(styleGuideFormState('', 'a\u0007').canSave).toBe(false);
  });
});

describe('styleGuideCaption', () => {
  it('names the version and day, or says there is none', () => {
    expect(styleGuideCaption(null, null)).toBe('No style guide yet.');
    expect(styleGuideCaption(3, '2027-01-02T10:00:00.000Z')).toBe(
      'Version 3, saved 2027-01-02.',
    );
  });
});
