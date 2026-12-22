/**
 * The bilingual revision table (issue #448, `v1-spec.md` §7.13): a file's segments as a
 * Word table, for a reviser who reads outside the editor.
 *
 * One row per segment, numbered as the grid numbers them (by position in the file, so a
 * reviser's "segment 12" is the editor's), with the source, the target, the status, whether
 * the segment is revised (`isRevised`, §7.12) and an empty column for the reviser's notes.
 * It is an export only: nothing reads a table back in.
 *
 * A tag the translator places is shown as a numbered marker (`{1}` opens, `{/1}` closes,
 * `{1/}` stands alone), numbered by its tag id as the editor's chips are. A hidden tag is
 * never shown (`withoutHiddenTags`): it is no one's to place and means nothing to a reader.
 * The text cells carry their language (`w:lang`), so Word checks each side's spelling in its
 * own language.
 *
 * The package is the smallest one Word opens: the content types, the package relationship
 * and the document part, written fresh, never from a template file.
 */

import { writeDocx } from '../docx/package.js';
import { withoutHiddenTags } from '../model/hidden-tags.js';
import type { SegmentStatus } from '../model/segment.js';
import { xmlLegalText, type FormatEntry, type Token } from '../model/token.js';

/** One segment as the table shows it. */
export interface RevisionTableRow {
  /** The grid's number for the segment: its position in the file, from 1. */
  readonly number: number;
  readonly sourceTokens: readonly Token[];
  readonly targetTokens: readonly Token[] | null;
  /** The segment's format table, which says which tags are hidden. */
  readonly formatTable: readonly FormatEntry[];
  readonly status: SegmentStatus;
  /** Whether a revision mark holds for the segment now (`isRevised`). */
  readonly revised: boolean;
}

/** What the table is of: the heading and the two languages. */
export interface RevisionTableInput {
  /** The file's name, shown in the heading. */
  readonly fileName: string;
  readonly srcLang: string;
  readonly tgtLang: string;
  readonly rows: readonly RevisionTableRow[];
}

/** The words a status is shown as. A `Record`, so a new status fails the typecheck here. */
export const REVISION_TABLE_STATUS: Readonly<Record<SegmentStatus, string>> = {
  new: 'New',
  draft: 'Draft',
  translated: 'Translated',
  confirmed: 'Confirmed',
  locked: 'Locked',
};

/** The column headings, in order. */
export const REVISION_TABLE_COLUMNS = [
  '#',
  'Source',
  'Target',
  'Status',
  'Revised',
  'Notes',
] as const;

/**
 * A segment's tokens as the reader sees them: the text, and each visible tag as a marker
 * numbered by its id. Hidden tags are left out.
 *
 * @param tokens The source or target tokens.
 * @param formats The segment's format table.
 * @returns The text with markers; text no XML can carry is dropped (`xmlLegalText`).
 */
export function revisionTableText(
  tokens: readonly Token[],
  formats: readonly FormatEntry[],
): string {
  let out = '';
  for (const token of withoutHiddenTags(tokens, formats)) {
    if (token.t === 'text') out += xmlLegalText(token.v);
    else if (token.t === 'open') out += `{${token.id}}`;
    else if (token.t === 'close') out += `{/${token.id}}`;
    else out += `{${token.id}/}`;
  }
  return out;
}

const escapeXml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** A paragraph of one run; `lang` marks the text's language, `bold` the heading row. */
function paragraph(
  text: string,
  options: { lang?: string; bold?: boolean } = {},
): string {
  const props =
    (options.bold ? '<w:b/>' : '') +
    (options.lang ? `<w:lang w:val="${escapeXml(options.lang)}"/>` : '');
  const rPr = props ? `<w:rPr>${props}</w:rPr>` : '';
  if (text === '') return `<w:p>${rPr ? `<w:pPr>${rPr}</w:pPr>` : ''}</w:p>`;
  return `<w:p><w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

/** Column widths in twentieths of a point, filling a portrait A4 page's text width. */
// They sum to 10,760, inside A4's 10,772 between the 567-twip margins below: a fixed layout
// does not shrink to the page, so a wider sum prints past its edge.
const WIDTHS = [560, 3450, 3450, 1050, 850, 1400] as const;

function cell(width: number, content: string): string {
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
}

function row(cells: readonly string[], header = false): string {
  const trPr = header ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
  return `<w:tr>${trPr}${cells.map((c, i) => cell(WIDTHS[i]!, c)).join('')}</w:tr>`;
}

const BORDER = 'w:val="single" w:sz="4" w:space="0" w:color="808080"';

/** The document part: a heading, a line on the markers, and the table. */
export function revisionTableDocumentXml(input: RevisionTableInput): string {
  const header = row(
    REVISION_TABLE_COLUMNS.map((c) => paragraph(c, { bold: true })),
    true,
  );
  const body = input.rows.map((r) =>
    row([
      paragraph(String(r.number)),
      paragraph(revisionTableText(r.sourceTokens, r.formatTable), {
        lang: input.srcLang,
      }),
      paragraph(
        r.targetTokens === null ? '' : revisionTableText(r.targetTokens, r.formatTable),
        { lang: input.tgtLang },
      ),
      paragraph(REVISION_TABLE_STATUS[r.status]),
      paragraph(r.revised ? 'Yes' : ''),
      paragraph(''),
    ]),
  );
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} ${BORDER}/>`)
    .join('');
  const table =
    `<w:tbl><w:tblPr><w:tblW w:w="${WIDTHS.reduce((a, b) => a + b, 0)}" w:type="dxa"/>` +
    `<w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid>${WIDTHS.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>` +
    header +
    body.join('') +
    '</w:tbl>';
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body>' +
    paragraph(`${input.fileName} (${input.srcLang} \u2192 ${input.tgtLang})`, {
      bold: true,
    }) +
    paragraph(
      'Tags are shown as {1} \u2026 {/1}, or {1/} for one that stands alone. ' +
        'Keep them where the text needs them.',
    ) +
    table +
    // A document ends with a paragraph after a table, or Word adds one and asks to save.
    paragraph('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="567" w:header="567" w:footer="567" w:gutter="0"/>' +
    '</w:sectPr></w:body></w:document>'
  );
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';

const PACKAGE_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

/**
 * The revision table as a `.docx`.
 *
 * @param input The heading's facts and one row per segment, in the grid's order.
 * @returns The package's bytes.
 */
export function revisionTableDocx(input: RevisionTableInput): Uint8Array {
  const encode = (s: string) => new TextEncoder().encode(s);
  return writeDocx({
    parts: [
      { name: '[Content_Types].xml', data: encode(CONTENT_TYPES) },
      { name: '_rels/.rels', data: encode(PACKAGE_RELS) },
      { name: 'word/document.xml', data: encode(revisionTableDocumentXml(input)) },
    ],
  });
}
