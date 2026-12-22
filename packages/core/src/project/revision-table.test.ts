import { describe, expect, it } from 'vitest';

import { getPart, readDocx } from '../docx/package.js';
import type { FormatEntry, Token } from '../model/token.js';
import {
  revisionTableDocx,
  revisionTableText,
  type RevisionTableInput,
  type RevisionTableRow,
} from './revision-table.js';

const format = (id: number, visible: boolean): FormatEntry => ({
  id,
  kind: visible ? 'b' : 'bookmark',
  visible,
  placement: visible ? 'run' : 'block',
  open: visible ? '<w:r><w:rPr><w:b/></w:rPr>' : '<w:bookmarkStart w:id="0"/>',
  close: visible ? '</w:r>' : '',
});
const formats = [format(1, true), format(2, false), format(3, true)];

const text = (v: string): Token => ({ t: 'text', v });

const row = (over: Partial<RevisionTableRow> = {}): RevisionTableRow => ({
  number: 1,
  sourceTokens: [text('Hello')],
  targetTokens: [text('Hallo')],
  formatTable: formats,
  status: 'confirmed',
  revised: false,
  ...over,
});

const input = (rows: RevisionTableRow[]): RevisionTableInput => ({
  fileName: 'brochure.docx',
  srcLang: 'en-GB',
  tgtLang: 'de-DE',
  rows,
});

const documentXml = (bytes: Uint8Array): string =>
  new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(
    getPart(readDocx(bytes), 'word/document.xml')!,
  );

describe('revisionTableText', () => {
  it('shows visible tags as numbered markers and leaves hidden tags out', () => {
    const tokens: Token[] = [
      { t: 'ph', id: 2, fmt: 2 },
      text('Press '),
      { t: 'open', id: 1, fmt: 1 },
      text('Save'),
      { t: 'close', id: 1 },
      text(' now'),
      { t: 'ph', id: 3, fmt: 3 },
    ];
    expect(revisionTableText(tokens, formats)).toBe('Press {1}Save{/1} now{3/}');
  });

  it('drops a character XML cannot carry rather than write an unreadable file', () => {
    expect(revisionTableText([text('a\u0001b')], formats)).toBe('ab');
  });
});

describe('revisionTableDocx', () => {
  it('writes a package Word can read, one row per segment after the heading row', () => {
    const xml = documentXml(
      revisionTableDocx(
        input([
          row({ number: 1, revised: true }),
          row({ number: 2, targetTokens: null, status: 'new' }),
        ]),
      ),
    );
    expect(xml.match(/<w:tr>/g)).toHaveLength(3);
    expect(xml).toContain('<w:tblHeader/>');
    expect(xml).toContain('>Hello<');
    expect(xml).toContain('>Hallo<');
    expect(xml).toContain('>Confirmed<');
    expect(xml).toContain('>Yes<');
    expect(xml).toContain('>New<');
    expect(xml).toContain('brochure.docx (en-GB \u2192 de-DE)');
  });

  it('marks each side with its own language', () => {
    const xml = documentXml(revisionTableDocx(input([row()])));
    expect(xml).toMatch(
      /<w:lang w:val="en-GB"\/><\/w:rPr><w:t xml:space="preserve">Hello</,
    );
    expect(xml).toMatch(
      /<w:lang w:val="de-DE"\/><\/w:rPr><w:t xml:space="preserve">Hallo</,
    );
  });

  it('escapes markup in the text, so a segment cannot break or add to the document', () => {
    const xml = documentXml(
      revisionTableDocx(
        input([row({ sourceTokens: [text('a < b & "c" </w:t><w:t>x')] })]),
      ),
    );
    expect(xml).toContain('a &lt; b &amp; &quot;c&quot; &lt;/w:t&gt;&lt;w:t&gt;x');
    expect(xml).not.toContain('</w:t><w:t>x');
  });

  it('never shows a hidden tag, in the source or the target', () => {
    const xml = documentXml(
      revisionTableDocx(
        input([
          row({
            sourceTokens: [{ t: 'ph', id: 2, fmt: 2 }, text('One')],
            targetTokens: [{ t: 'ph', id: 2, fmt: 2 }, text('Eins')],
          }),
        ]),
      ),
    );
    expect(xml).not.toContain('{2/}');
    expect(xml).not.toContain('bookmarkStart');
  });

  it('fits the table, and every column, inside the page margins', () => {
    const xml = documentXml(revisionTableDocx(input([row()])));
    const attr = (tag: string, name: string): number =>
      Number(new RegExp(`<${tag}[^>]*\\bw:${name}="(\\d+)"`).exec(xml)![1]);
    const text = attr('w:pgSz', 'w') - attr('w:pgMar', 'left') - attr('w:pgMar', 'right');
    const columns = [...xml.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map((m) =>
      Number(m[1]),
    );
    expect(columns).toHaveLength(6);
    expect(columns.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(text);
    expect(attr('w:tblW', 'w')).toBeLessThanOrEqual(text);
  });

  it('writes an empty table for a file with no segments', () => {
    const xml = documentXml(revisionTableDocx(input([])));
    expect(xml.match(/<w:tr>/g)).toHaveLength(1);
  });
});
