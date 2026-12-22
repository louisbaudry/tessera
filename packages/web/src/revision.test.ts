import type { Segment } from '@cat-tool/core';
import { describe, expect, it } from 'vitest';

import {
  markVersions,
  nextUnrevised,
  revisedIds,
  revisionTableName,
} from './revision.js';

const seg = (id: number, over: Partial<Segment> = {}): Segment => ({
  id,
  fileId: 1,
  part: 'document',
  ord: id,
  paraKey: `s${id}`,
  paraOrd: 0,
  sourceTokens: [{ t: 'text', v: 'Hello' }],
  formatTable: [],
  targetTokens: [{ t: 'text', v: 'Hallo' }],
  sourceHash: 'h',
  status: 'confirmed',
  origin: null,
  locked: false,
  fallbackCopy: false,
  updatedAt: `v${id}`,
  ...over,
});

describe('revisedIds', () => {
  it('keeps a mark only while it is the segment version, on a confirmed segment', () => {
    const versions = markVersions([
      { segmentId: 1, version: 'v1' },
      { segmentId: 2, version: 'old' },
      { segmentId: 3, version: 'v3' },
    ]);
    const segments = [seg(1), seg(2), seg(3, { status: 'translated' }), seg(4)];
    expect([...revisedIds(segments, versions)]).toEqual([1]);
  });
});

describe('nextUnrevised', () => {
  it('moves forward to the next confirmed segment not revised, and stops at the end', () => {
    const segments = [
      seg(1),
      seg(2, { status: 'draft' }),
      seg(3),
      seg(4, { locked: true }),
    ];
    expect(nextUnrevised(segments, new Set([1]), 0)).toBe(2);
    expect(nextUnrevised(segments, new Set([1, 3]), 0)).toBeNull();
    expect(nextUnrevised(segments, new Set(), -1)).toBe(0);
  });
});

describe('revisionTableName (issue #448)', () => {
  it('keeps the file name, drops its folders and extension', () => {
    expect(revisionTableName('docs/brochure.docx')).toBe('brochure.revision.docx');
    expect(revisionTableName('docs\\ui.en.xliff')).toBe('ui.en.revision.docx');
    expect(revisionTableName('README')).toBe('README.revision.docx');
    expect(revisionTableName('.hidden')).toBe('.hidden.revision.docx');
  });
});
