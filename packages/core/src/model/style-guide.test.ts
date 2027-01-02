import { describe, expect, it } from 'vitest';

import {
  STYLE_GUIDE_MAX_CHARS,
  hasStyleGuide,
  styleGuideProblem,
} from './style-guide.js';

describe('styleGuideProblem', () => {
  it('accepts a guide up to the limit, counted in code points', () => {
    expect(
      styleGuideProblem('Use the formal address.\n\tKeep product names.'),
    ).toBeNull();
    expect(styleGuideProblem('\u{1F600}'.repeat(STYLE_GUIDE_MAX_CHARS))).toBeNull();
    expect(styleGuideProblem('')).toBeNull();
  });

  it('refuses a guide over the limit or with a control character', () => {
    expect(styleGuideProblem('a'.repeat(STYLE_GUIDE_MAX_CHARS + 1))).toMatch(/at most/);
    expect(styleGuideProblem('a\u0000b')).toMatch(/control/);
    expect(styleGuideProblem('a\u001Bb')).toMatch(/control/);
  });
});

describe('hasStyleGuide', () => {
  it('counts an empty or all-space guide as none', () => {
    expect(hasStyleGuide('')).toBe(false);
    expect(hasStyleGuide(' \n\t')).toBe(false);
    expect(hasStyleGuide(null)).toBe(false);
    expect(hasStyleGuide('Formal.')).toBe(true);
  });
});
