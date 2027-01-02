# v1 Issue Backlog

Derived from `planning/v1-spec.md`. Ordered so that the riskiest thing —
tag-safe DOCX roundtrip — is proven before any UI exists.

Sizes: **S** ≈ half a day, **M** ≈ 1–2 days, **L** ≈ 3–5 days.
Built in this repo.

**Every open entry below is a GitHub issue**, linked from its own
heading and labelled by epic and size. *Status, ordering and what is in
flight live there, not here* — don't record progress in this file, move
the card. (The two numberings are independent and will never line up:
`#15d` is a backlog ID, `issue #3` is where its state lives. The
issues were renumbered when they moved here from the private
development repository in September 2026.)

Two heading forms, and only two. An open entry is
`**#N · Title · SIZE** · [issue #X]`. A completed one is
`**#N · ~~Title~~ · DONE — where it lives**`, with no issue link — its
state is settled, so the entry is now record and nothing tracks it. The
PR that lands an item rewrites the first form into the second, in the
same change that adds the write-up. Don't leave it half-way, carrying
both a "what it taught" section and a live issue link: that reads as
open on the board and done in the file.

A **phased** item is the single exception, and `#18b` is the live one:
while any phase is still open it keeps its link — pointing at the open
phase's issue — even though the finished phases are struck through. Only
when the last phase lands does it take the completed form. Phased work
has its own handoff rules in `planning/multi-session-workflow.md`.

What stays here is the **record**: why a decision was made, what a real
client file turned out to do, which invariant a test earned. That is why
completed entries are kept in full rather than deleted — several of them
are the only written trace of a bug that cost a day (`#7`'s `w:pPr`
depth, `#10`'s three data-loss bugs, `#18`'s 4,615-line warning storm).
A closed issue is a state change; the paragraph explaining what it taught
is not.

---

## Epic 0 — Foundations

**#1 · ~~Resolve the stack decision~~ · DONE, re-scoped 2026-08-30**
**TypeScript throughout**, lock confirmed and unaffected by the pivot
below. The Tauri prototype in `cat-tool-project/code/` is parked as a
licensing spike and is not carried into this repo. The shell decision
(Electron vs. web) is superseded: v1 ships as a web service —
`@cat-tool/server` (Fastify) + `@cat-tool/web` (React) — per
`v1-spec.md` §2. `@cat-tool/core` was built headless specifically so this
kind of reversal costs nothing; it does not.

**#2 · ~~Monorepo scaffold~~ · DONE**
pnpm workspaces, `@cat-tool/core`, TS strict (`noUncheckedIndexedAccess`,
`verbatimModuleSyntax`), vitest, eslint flat config, prettier.
`typecheck` runs against `tsconfig.check.json`, which *includes* test files
— vitest only transpiles, so without that a type error in a test would go
unnoticed. Changesets still to add when there is something to version.

**#3 · ~~CI matrix~~ · DONE**
`.github/workflows/ci.yml`: install, build, typecheck, lint, format check
and test on one target, the container's own Linux (TM format spec §1.1);
the roundtrip gate and golden jobs are Linux too, and `🐳 container image`
(`scripts/smoke-image.sh`, backlog #36) runs the real Dockerfile against a
throwaway volume. The Windows/macOS matrix and the `@cat-tool/desktop`
placeholder are gone: they paid for a packaged desktop app, and cost the
Windows starvation fixes (#82, #105) for a platform nothing deploys to.
*Taught:* the job names changed (`check (ubuntu-latest)` → `check`,
`🚦 roundtrip gate (ubuntu-latest)` → `🚦 roundtrip gate`), so a branch
protection rule naming the old ones waits forever on a check that no
longer exists.

**#4 · ~~Core domain types~~ · DONE**
`Token`, `TmToken`, `TagKind`, `Segment`, `SegmentStatus`, `Origin`,
`QaRule`, `QaIssue` in `core/model/`. Tag invariants as pure
predicates — `validateTagStructure` (nesting, interleaving, duplicate ids,
unclosed), `tagSignature` / `tagsMatch` (order-independent multiset),
`missingTags` / `extraTags` (feeding QA rules `tag.missing` / `tag.extra`).
18 tests.

`FormatEntry` deferred to #7, where the format table is actually designed
against real DOCX rather than guessed at.

---

## Epic 1 — DOCX filter *(highest risk — do first)*

**#5 · ~~Real-world DOCX corpus~~ · DONE (with gaps)**
20 real client DOCX in `fixtures/docx/`, selected from a 36-file archive
for structural diversity and pseudonymised before entering git history.
See `fixtures/docx/README.md` for provenance, method and per-file rationale.

Covered: tables, hyperlinks, endnotes, tracked changes, fields, drawings,
legacy VML, text boxes, deep numbering, content controls, embedded fonts,
mixed language, headers/footers, superscript.

**Not covered — needed in a later batch:** comments, `fldSimple`,
equations, symbol runs. Tracked changes, endnotes, tables and footnotes
each come from a single file, so none is covered redundantly.

Footnotes arrived with `footnotes-manuscript` (72 notes, 55 of them
referenced mid-sentence, 10 footers, Spanish source text). That file also
made footnote *bodies* in-scope for v1 — see spec §3.5.

Two fixtures fail strict XSD validation *in their original form*
(`mc:AlternateContent`-wrapped `numPicBullet`; an unreferenced
`[trash]/0000.dat` part). Both are kept deliberately — #8 must preserve
them, not repair them.

**#6 · ~~Unzip / rezip with byte fidelity~~ · DONE**
`@cat-tool/core/docx/package.ts` — `readDocx` / `writeDocx` / `getPart` /
`replacePart` / `translatableParts`, over `fflate`. Order-preserving,
immutable, and refuses to read or write a package missing
`[Content_Types].xml` or `word/document.xml`.

Verified across all 21 fixtures: read → write → read reproduces every
part's decompressed bytes and their order exactly, including embedded
fonts, image binaries, and the unreferenced `[trash]` part. 54 tests.

Note for #10: compare binary parts by **digest**, never `toEqual()` —
deep equality walks a multi-megabyte `Uint8Array` element by element and
took 54s across the corpus; hashing takes 14s.

**#7 · ~~Skeleton extraction~~ · DONE**
`docx/xml-scan.ts` (offset-reporting scanner) and `docx/skeleton.ts`
(`extractSkeleton` / `renderSkeleton` / `regionText` / `isUntranslatable`).
Per-part skeletons across body, tables, headers, footers, text boxes and
footnote/endnote bodies. 39 tests.

The skeleton is built by **slicing the original XML string**, never by
re-serializing a parsed tree — that is why an unmodified render is
byte-identical rather than merely equivalent. Regions store the exact
substring they replaced; `w:pPr` stays in the skeleton because it is
formatting, not content.

Verified byte-identical on every translatable part of all 21 fixtures,
which is stronger than this issue asked for (semantic equality) and is
already the property #8 needs.

Two bugs worth remembering, both found by tests rather than review:
`w:pPr` was located by nesting depth, but depth is only comparable within
a single scan — it is now found by position, per the schema rule that
`w:pPr` is the first child. And nested paragraphs (text boxes) initially
had their whole element replaced while only their *content* was spliced
back, silently dropping the `<w:p>` wrapper.

*Deferred to #9:* the format table. Regions currently carry raw XML;
tokenising it into `Token[]` with a `fmt` index is #9's job, and the
skeleton mechanism is provable without it.

**#8 · ~~🚦 Roundtrip gate~~ · DONE — Epic 5+ unblocked**
`docx/document.ts` (`importDocx` / `exportDocx` / `documentSegments` /
`translatableSegments`) and `docx/roundtrip.gate.test.ts`. 73 tests, its
own `pnpm test:gate` script and its own CI job on Linux + Windows.
**Mark `🚦 roundtrip gate` as a required status check on `main`.**

Asserts **byte-identical** parts, not semantic equality — stronger than
this issue asked for. Also asserts export is idempotent (a second save
must not drift), segment text and part assignment survive, and note
bodies sort after body text (spec §3.5).

*Verified the gate can fail*, by injecting two realistic corruptions and
confirming it caught both:
- rewriting `<w:br/>` as `<w:br></w:br>` — semantically identical,
  byte-different — failed 5 fixtures;
- dropping the unreferenced `[trash]` part as "cleanup" — failed 2.

A gate that passes on the first run is worth distrusting; this one was
mutation-tested rather than assumed.

Non-vacuity is asserted in-suite too: every fixture must yield at least
one translatable segment, a changed segment must change the output, and
changing one segment must leave every other part untouched.

Encoding note for later parts: `TextDecoder` is constructed with
`ignoreBOM: true` and `fatal: true`. Without the first it silently strips
a leading byte-order mark, dropping three bytes and breaking fidelity
invisibly; without the second, malformed UTF-8 becomes U+FFFD instead of
an error.

**#9 · ~~Runs → tagged tokens~~ · DONE**
`docx/tokenize.ts` — `tokenizeRegion` returns `Token[]` plus a
`FormatEntry[]` format table. Runs with formatting become paired tags,
hyperlinks wrap their content, footnote refs / fields / breaks / tabs /
drawings become `ph`. Ids number from 1 in source order. 25 tests.

**Tags are visible or hidden.** Taking spec §3.2 literally — "a change in
`w:rPr` opens a tag pair" — is unusable against real documents: one 31k-word
manuscript has **9,261 runs carrying only `w:spacing`** (kerning) against
201 that are actually italic. So a run tag is *visible* only when its
properties carry formatting a translator would recognise (b, i, u, strike,
caps, vertAlign, rStyle, highlight, colour); incidental properties still
produce a tag so the run can be rebuilt, but it is carried automatically.

Corpus-wide result: **57% of 1,211 segments are completely tag-free**, with
1,992 visible tags against 12,501 hidden. Without the split a translator
would face 14,493.

Tracked changes: `w:ins` is transparent (insertions are current text),
`w:del` is an opaque hidden placeholder (struck text is not what is being
translated).

Corpus-wide properties asserted: every segment tokenises to a **valid tag
structure** per #4's `validateTagStructure`, segment text survives exactly,
ids are contiguous from 1, and every tag token has a format entry.

*Fixed en route:* `regionText` counted `w:delText` as text, so a
reviewer-deleted comma appeared in the segment text but not in the token
stream. Deleted text is now excluded from both.

*Export path unchanged.* Unmodified segments still export by splicing
original XML, which is what keeps the gate byte-identical. Rendering a
**modified** segment from tokens is #10.

**#10 · ~~Tokens → runs (render)~~ · DONE**
`docx/render.ts` — `renderTokens` / `renderRegion` / `mergeTokens` /
`withText`. 30 tests.

Rejects tag-invalid targets before emitting anything: unclosed pairs,
interleaving, and tokens pointing at a format id that does not exist.
Emitting broken XML would hand back a file Word refuses to open, and the
failure would surface at delivery rather than at the mistake.

Re-merges adjacent identical formatting (spec §3.4) and joins adjacent
text, so editing does not fragment a segment further on every save.
`FormatEntry` gained `placement` so the renderer knows where each payload
may legally sit — a `w:br` must be inside a run, a `w:proofErr` must not.

Corpus-wide: every segment renders, text survives, tag structure stays
valid, no kind of formatting is lost, visible tag count never grows, and
**rendering is a fixed point** — a second render changes nothing further.

*End-to-end proof:* six fixtures fully translated segment by segment,
then XSD-validated. Five pass cleanly; `media-heavy-packet` carries the
same `mc:AlternateContent` error it arrived with. Construct census
across all six is unchanged — footnote references, tables, cells,
drawings, VML, hyperlinks, breaks, tabs, numbering, fields, content
controls, text boxes, bookmarks all preserved.

**Three data-loss bugs found here, all invisible to #9's own tests:**
- Empty runs (`<w:r><w:rPr/></w:r>`) were silently dropped, so a render
  was not a fixed point — every save would have rewritten the document.
- A run holding only an empty `<w:t></w:t>` took the visible-tag path but
  produced no text, so its tag vanished on re-render. Word emits these
  around character-style boundaries.
- `w:ins` was treated as transparent, so translating a document
  **silently accepted every pending tracked insertion**. Wrappers
  (`w:ins`, `w:smartTag`, `w:sdt`) are now hidden paired tags.

**#11 · ~~Untranslatable detection~~ · DONE**
`isUntranslatable` in `docx/skeleton.ts`, wired through
`DocumentSegment.untranslatable` and `translatableSegments`. A region with
no letter in any script — pure numbers, punctuation, whitespace — is not
presented as a segment. Uses `\p{L}` rather than an ASCII range, so
Spanish accents and inverted marks count as content.

**#169 · ~~More file formats~~ · DONE — XLIFF: `core/src/xliff/{scan,inline,document}.ts`, `core/src/project/{assemble-xliff,export-xliff,export-any}.ts`, `file.kind` (project schema v19), `fixtures/xliff/`; PPTX: `core/src/pptx/{tokenize,document}.ts`, `core/src/project/{ooxml-format,assemble}.ts`, `fixtures/pptx/`; XLSX: `core/src/xlsx/{tokenize,render,document}.ts`, `core/src/docx/relationships.ts`, `fixtures/xlsx/`**
(XLIFF phase 2026-10-22; design in `v1-spec.md` §3.8)

Louis lifted the card's "not before the first real job" gate for the XLIFF phase and chose TypeScript over Rust/Wasm.

- **One `<segment>` is one stored segment, and nothing is sentence-segmented.** XLIFF arrives segmented, and export finds a segment again by its position (`para_key` = the unit's ordinal in the document, `para_ord` = its index in the unit), so no skeleton is stored and no `id` is trusted (a sloppy producer repeats them). It also means any source language imports, which a DOCX cannot. Merge and split are refused on these files: they would move the position.
- **The invariants of the DOCX filter carried over, and are tested.** The original is edited as a string by offsets from a scanner that rewrites nothing, and a segment whose target is the one the file arrived with is not touched, so a zero-edit export is the original bytes, including a file that came with targets (`fixtures/xliff/prefilled.en-de.xlf`).
- **A tag's identity is its element, id and role.** A start code whose end is in the same segment and does not cross another pair is a pair; anything else is a placeholder and its key says so (`sc#1!`). So a source pair and a target that lost its end code are two tags and `tag.*` QA says so, instead of one table entry used in two roles.
- **A target that arrives is a draft or translated, never confirmed**: confirming writes the memory and is a person's act here. `initial` is a draft, `translated`, `reviewed` and `final` are translated; export sets `state` to `translated`, or `initial` for a draft.
- **`file.kind` has no CHECK**, like `origin`: `file` is referenced by `segment`, so `rebuildTable` refuses it, and a CHECK would make every future file type a migration the runner cannot do yet. An unknown kind fails at export.
- **Seen end to end:** `cat-tool add-file`, `add-tm`, `pretranslate`, `qa`, `export` on `basic.en-de.xlf`: two exact matches and a tag-diff draft placed, the draft's missing tag reported by `tag.missing`, and the export differing from the original by exactly the three targets and two `state` attributes.
- **Not proven:** the fixtures are hand-written to the specification's shapes, so they encode a belief about other tools' XLIFF, which is the risk this repository's fixture rule names. No Trados, memoQ, Phrase or Smartling file has been read. A real sample is the next check, and the first thing a pilot client's file will show.
- **Not built:** XLIFF 1.2 (refused by name), the modules (Translation Candidates is not read as a memory, nor the Glossary module as a glossary), `canResegment`, schema validation, the portal taking XLIFF orders, and a segment whose project target was cleared (the file's own target is left, not deleted).


(PPTX phase 2026-10-23; design in `v1-spec.md` §3.9)

Louis chose TypeScript over Rust/Wasm again (asked first).

- **The DOCX filter, parameterised, not copied.** `extractSkeleton` takes the paragraph, paragraph-properties and text element names (`SkeletonDialect`: `w:p` or `a:p`), `renderTokens` takes a `RenderDialect` (the text node and the bare run), and `OoxmlFormat` (`project/ooxml-format.ts`) bundles what differs, so `assembleOoxml` and `foldSegments` are written once. The DOCX gate and its 1,200 sibling tests stayed green through the refactor, which is what it is for. Two traps on the way: `regionText` is passed to `Array.map`, so a defaulted `dialect` parameter received the index (a separate `regionTextFor` now), and the first test of the translated decks compared tag counts per segment, which changes when a translated sentence re-splits (it compares the XML's structure instead).
- **A deck is slides in play order, then notes.** Read from `p:sldIdLst` and the presentation's relationships, not the file numbers; a deck written by another tool, or reordered by one, need not be numbered in order. A part whose order cannot be read falls back to its number (tested by breaking `presentation.xml`). Masters, layouts, charts, SmartArt, comments and alt text are not extracted, and said so in the spec.
- **A field's text is not a sentence.** LibreOffice writes `&lt;number&gt;` into a slide-number field, and "number" has letters, so a paragraph holding only that field was a translatable segment with no text. The DrawingML dialect skips `a:fld` when it decides whether a paragraph has any (`SkeletonDialect.skip`); PowerPoint's own `‹#›` has no letters and would have passed, so only a real producer's file showed it.
- **Colour is not formatting.** PowerPoint and LibreOffice put a colour on nearly every run, so `a:solidFill` is incidental (a hidden run tag) and bold, italic, underline, strikethrough, super- and subscript, capitals, a highlight and a hyperlink are what a translator is shown. A hyperlink is a property of its run (`a:hlinkClick`), so its relationship id keeps pointing at the same target because the slide's rels are never touched.
- **Proved three ways.** The roundtrip gate over two decks (`pnpm test:gate` picks up `pptx/roundtrip.gate.test.ts`): every part byte-identical, idempotent, segments survive. Then both decks translated segment by segment, exported, and **opened by LibreOffice and by python-pptx**: LibreOffice rendered every translated paragraph in place (the slide-number field still counting, the link run, the table cells), which is the check DOCX never had. And the Open XML SDK validator now runs differentially over the decks too (`scripts/ooxml-validate` opens a `.pptx` as a `PresentationDocument`), **in CI only: no .NET SDK in this session, so that part was written blind and is the first thing to read if CI is red.**
- **Not proven:** **no file written by PowerPoint itself has been read.** One deck is LibreOffice's output, the other hand-built to the schema, so PowerPoint's own habits (`mc:AlternateContent` around shapes, `a14` extensions, `p:extLst`, grouped shapes, SmartArt fallbacks) are only what the edge-case deck guesses. A real sample is the next check and needs Louis. And a deck that validates can still need a repair prompt in PowerPoint.
- **Not built:** the unextracted parts above, a PPTX in the portal's order intake (its word count stays `null`), `.ppt`, `.potx` and `.ppsx`, and slide context in the editor.

(XLSX phase 2026-11-22; design in `v1-spec.md` §3.10)

Louis picked the phase and chose TypeScript over Rust/Wasm a third time (asked first).

- **A workbook's paragraphs are its strings, not its cells.** A cell holds an index into `xl/sharedStrings.xml`, so the regions are the shared strings (`si`) and, where a writer put text in the cell, the inline strings (`is`). The DOCX machinery took it with two small changes: a dialect whose paragraph has no properties element, and a format that renders a region itself (`OoxmlFormat.render` is now a function, and the format reads its own package, which removed the `kind === 'pptx'` test from the export).
- **Only the parts that hold strings are rewritten, and an index never moves.** A sheet with no inline string is read for its order and never touched, so cells, formulas, styles and tables come back byte for byte even from a translated workbook. A translated string is written in its source's place; strings no cell uses stay where they are.
- **Reading order is the reader's.** The shared strings are in the order they were first typed. Segments are listed tab by tab (the workbook's order, not the file numbers), row by row, a string where a cell first shows it; a string forty cells show is one segment. A string no cell shows, and an empty one, are not listed.
- **A table's header and totals cells are locked.** The table part repeats their text (`tableColumn/@name`, `totalsRowLabel`), and keeping the two in step means rewriting the table and every structured reference in every formula. The header half rests on openpyxl's own code saying headings "must match cells in the worksheet"; the totals half is caution. Nobody has seen what Excel does with a mismatch.
- **Three things a spreadsheet string needed that a paragraph did not.** It is one `t` or runs, never both, so bare text is a run of its own only when the string holds runs. A line break in a cell is a character, so it becomes a visible `br` tag the translator places and the renderer writes back as the character (`LINE_BREAK_OPEN`, defined once in `core/model` because the editor names the tag by it). And a phonetic guide is dropped from a translated string: it would annotate words that are gone.
- **What the real producer showed.** LibreOffice writes a cell's line break as `&#10;`, not as a line feed, and bold as `<b val="true"/>`; the hand-built workbook has neither. Neither broke anything (character references are decoded by the shared `decodeXmlText`, and a property is on unless it says off), but only the real file could have said so: a fixture built by the hand that wrote the code would have passed either way.
- **Proved three ways, as the deck was.** The roundtrip gate over two workbooks (`xlsx/roundtrip.gate.test.ts`). Both translated segment by segment, exported and opened by **openpyxl** (the table still a table, each line break in place, a shared string translated once for both sheets) and by **LibreOffice** (rendered to PDF and read back). The Open XML SDK validator runs differentially over them, **in CI only: no .NET SDK in this session, so `SpreadsheetDocument.Open` in `scripts/ooxml-validate` was written blind.** Five behaviours were then broken on purpose, one at a time (the table lock, the tab order, bare text beside runs, the line break, the phonetic guide), and each failed its own tests.
- **The upload dispatch is one function now** (`assembleNamed`): the CLI and the server each chose a filter by extension with their own ternary, which a third format would have made a third copy of. The server's content types became a `Record` over the kinds for the same reason.
- **Not proven:** **no file written by Excel has been read and no export opened in Excel.** One workbook is LibreOffice's output, the other hand-built to the schema. A real sample and one translated export opened in Excel are the next checks, and need Louis.
- **Not built:** sheet names, comments, text boxes, charts, headers and footers, data-validation lists, defined names; translating a table's headers; a workbook written with a namespace prefix (refused by name: read without one it would import as no text); `.xlsm`; an XLSX in the portal's order intake; cell context in the editor. Translating a workbook can also break what it computes (a formula that compares text, a pivot table's field names), which no filter of this kind prevents and the spec says.

---

## Epic 2 — Segmentation

**#12 · ~~SRX-lite engine~~ · DONE**
`segment/segmenter.ts` — `findBoundaries` (pure, on plain text) and
`segmentTokens` (tag-aware). Deliberately two stages so boundary rules can
be tested against a sentence list without any XML in the way.

A tag pair spanning a boundary is closed at the end of one segment and
reopened in the next, and ids are renumbered from 1 per segment with its
own format table. Export re-merges the adjacent identical formatting
(#10), so the split is invisible in the output.

**The split is deferred, not immediate.** A footnote reference written
after a full stop belongs to the sentence it annotates, not the one that
follows; closing tags likewise close the sentence that just ended. Only
an opening tag or new text starts the next segment.

Corpus result: **1,211 paragraphs → 2,706 segments**, 43% of paragraphs
splitting, median segment 94 characters.

**#13 · ~~Abbreviation lists, 7 languages~~ · DONE**
`segment/rules.ts` — rules are data, not code. EN and ES curated to a
higher bar as the working pair; ES includes the religious and academic
honorifics (`Mons.`, `Excmo.`, `Rvdo.`, `Pbro.`) that the actual source
texts are full of, each of which is otherwise a false break mid-name.

Three language-specific behaviours, each earned by a failing test:
- **ES inverted marks.** `¿` and `¡` open a sentence, so the usual
  "next character is uppercase" test *misses* a real boundary and merges
  two sentences into one.
- **DE/NL ordinals.** German capitalises every noun, so the word after
  "3." cannot distinguish "Der 3. Absatz" from "Wir zählten 20. Dann".
  Resolved by looking at what precedes the number: a determiner or
  preposition (`ordinalPrefixes`) means an ordinal.
- **Case-flexible abbreviations.** A lowercase abbreviation is capitalised
  when it opens a sentence ("Vgl. Kap. 4") and a capitalised one appears
  lowercase mid-sentence ("Ref. no. 5"). Only the first letter is flipped,
  so `US` never collides with `us`.

**Deliberate bias, documented in test:** where an abbreviation genuinely
could end a sentence (`etc.`), no break is made. A false break hands the
translator half a sentence and writes a fragment into the memory that will
never match again; a missed break only produces a longer segment they can
split by hand (#14). The recoverable mistake is the one to make.

`:` and `;` are per-language switches, off everywhere by default.

**#13a · Segmentation rules for Korean and Vietnamese · M** · [issue #2]
Found while reverse-engineering real `.sdltm` memories (2026-09-13, two
more real client TMs — EN→KO, 529 units; EN→VI, 2,866 units,
both with real tagged content): `rulesFor('ko-KR')` and
`rulesFor('vi-VN')` both throw (`SUPPORTED_LANGUAGES` is currently `en,
es, fr, de, it, pt, nl` only). `assembleFile` takes its `SegmenterRules`
from exactly this call, so **importing a fresh Korean or Vietnamese
source document would fail before producing a single segment** — not a
quality gap, a hard block. The normalisation/hashing layer (`core/tm/
normalize.ts`) was checked against real text from both files and has no
problem — NFC and the typographic-variant folding don't touch either
script, `hashOf` is stable. The gap is segmentation only.

**Deliberately not attempted quickly:** #13's own lesson is that a
curated list earns its place one failing test at a time (the ES
inverted-mark and DE/NL ordinal-prefix rules above didn't come from
guessing); Korean in particular doesn't have a Latin-style abbreviation
problem at all — its sentence-boundary question is a different kind of
problem (no inter-word spacing to lean on, different final punctuation
conventions) and deserves the same real-failing-test discipline as EN/
ES got, not a rushed first pass.

**State of the code, 2026-10-14:** the paragraph above describes the moment
of discovery. `core/segment/rules.ts` now carries `ko` and `vi` entries, a
first-pass abbreviation list for each ("further curation will come as real
jobs reveal patterns"), so `rulesFor('ko')` and `rulesFor('vi')` no longer
throw and a Korean or Vietnamese source imports. What is still missing is
the card's real point: no behaviour in either set was earned by a failing
real-text test, and the real memories that would supply them are not in
`fixtures/` yet. The card stays open for that.

*Done when:* `rulesFor('ko')` and `rulesFor('vi')` return real rule
sets, each with at least one behaviour earned by a real failure the way
§13's ES/DE/NL rules were, and `SUPPORTED_LANGUAGES` includes both.
Real reference text exists for both (the two TMs above) but neither is
in `fixtures/` yet — pseudonymising and adding them the way
`fixtures/docx/` was built is worth doing before this item is picked
up, not after.

**#12a–#12f · ~~Custom segmentation~~ · DONE (12d partial) — see
`planning/segmentation-spec.md` §7**
`segment/profile.ts` (profiles as deltas over the built-in defaults, with
explicit removals), `segment/trados-lists.ts` (the actual Trados
migration path), `segment/srx.ts` (SRX 2.0 export, 1.0 + 2.0 import).
69 segment-suite tests.

Evaluation order: user rules decide first and outrank everything;
variables veto breaks inside themselves; built-ins handle the rest. A
break rule can create boundaries no terminator scan would visit.

**Bug caught by the roundtrip test, worth remembering:** lifting SRX
no-break rules into typed lists silently *reordered* them behind any
imported generic break rule, defeating every lifted exception. Import now
lifts only from our own exports (recognised by their generic-rule
fingerprint, which is then dropped as redundant with the built-ins);
foreign SRX imports verbatim as ordered rules, preserving its
first-match-wins semantics exactly.

#12d is partial by dependency, not omission: the `seg_profile` schema and
its JSON serialization are specified and implemented; writing it into an
actual SQLite file lands with #15a. Trados cannot export SRX at all — its
rules live in the TM rather than a file type — so the `.txt` lists are
the real migration path off Trados.

**Later (2026-10-20): `|` is a hard separator** (`findBoundaries`' `SEPARATORS`,
`segmentation-spec.md` §4). Louis's request, no card. Built in every language,
not behind a flag: a bar followed by whitespace and more text breaks, with no
capital-letter test, and the bar stays at the end of the segment before it.
What it taught: the first draft would have cut a segment holding only a bar
from `| Name | Value |`, so a bar with nothing before it in its segment is
skipped. The SRX generic suffix grew from three rules to four, and
`ownExportSuffix` keeps recognising the old three, so an export made before
this still lifts its lists. No Rust/Wasm question: an edit to existing code,
no new feature.

**#14 · ~~Merge / split segments~~ · DONE — `segment/edit.ts`**
Within one paragraph, with target preservation and skeleton consistency.

`splitSegment` reuses the segmenter's cut machinery (`cutTokensAt`,
extracted for the purpose), so a manual break behaves exactly like an
automatic one: spanning pairs closed and reopened, trailing placeholders
kept with the sentence they annotate, halves renumbered from 1. It
refuses cuts that would leave a whitespace-only side. `mergeSegments`
fuses the close/reopen seam back into spanning pairs by format payload
and emits a normal form (adjacent text tokens coalesced). The
`EditableSegment` policy layer decides targets and statuses: a split
keeps the whole target on the first half as a draft (targets do not
align by character offset, so no mechanical cut); a merge joins targets
with a space and demotes to draft; nothing stays confirmed; locked
segments are refused.

**Invariant, proven on the manuscript corpus:** split-then-merge renders
to byte-identical XML for every segment, and folding a whole paragraph's
segments back together preserves text and tag structure. Token-level
identity is deliberately *not* the invariant — a cut that lands between
two adjacent runs with identical formatting is indistinguishable from a
cut through one run, so merge fuses both cases, exactly as the renderer
collapses identical adjacent runs anyway.

---

## Epic 3 — Storage

**#15 · ~~Project schema + migrations~~ · DONE — `@cat-tool/db`**
Project schema per spec §4.1, including the `tm_one_write_target` partial
index. Versioned migration runner shared with the TM format.

`db/migrate.ts` is the shared runner every SQLite file this product
writes goes through: it identifies a file by `application_id`, refuses
one whose `user_version` is newer than the build understands, backs up
an existing file (via `wal_checkpoint(TRUNCATE)` + copy, so nothing in
the WAL is left behind) before running any pending migration, applies
migrations one at a time each in its own transaction, and runs
`integrity_check` before ever handing back the connection. This already
implements #15b's guard for any file type — #15a's `.ctm` schema plugs
into the same runner unchanged.

`db/project/schema.ts` is the v1-spec §4.1 schema verbatim, with two
additions: `application_id = 0x43415450` ("CATP", distinct from `.ctm`'s
"CATM") for the same self-identification discipline the TM format gets,
and CHECK constraints on `segment.status` and `qa_issue.{rule,severity}`
generated from `@cat-tool/core`'s own closed-set constants
(`SEGMENT_STATUSES`, `QA_RULES`) rather than duplicated as literal SQL —
"one list to keep in sync, not two". That was wrong, and `#64` reversed
it: a migration runs once per file, so a list read live means one thing
in a fresh file and another in every existing one. Each migration now
holds a frozen literal, guarded against the constant by a test.
`segment.origin` is deliberately left
unconstrained, per spec §4.3: a new TM match kind is a value, not a
migration.

`db/platform/schema.ts` is the new §4.1a account table (`application_id
= 0x4341544C`, "CATL"), seeded with one row for now.

19 tests: the runner against a throwaway schema (fresh-file claiming,
idempotent reopen, partial-migration catch-up, backup timing, rejected
application_id mismatch, rejected future version, surfaced corruption,
rejected non-contiguous migration lists, rollback on a failed
migration), plus both real schemas' constraints exercised directly.

**#15a · ~~`.ctm` format implementation~~ · DONE — `@cat-tool/db/tm`**
Full multilingual schema per `tm-format-spec.md` §2: `tm`, `tu`, `tuv`,
`tu_attr`, `tuv_history`, `tuv_fts` with triggers, `tuv_vec`, plus
`seg_profile` (already speced in #12d — shipped inside format version 1
since no file had been written yet). `application_id = 0x4341544D`
("CATM") and `user_version` pragmas, WAL, `synchronous = FULL`, all via
the shared `openAndMigrate` runner from #15 — nothing schema-specific
needed adding to it beyond one thing: `foreign_keys = ON`, added to the
runner itself (not just `.ctm`) since it was a correct default the
project schema was quietly missing too.

`createTm`/`openTm` split creation from opening: the `tm` table's
`CHECK (id = 1)` makes an identity-less file an incomplete memory, so
`createTm` writes that row (fresh `uuid`, `normalizer_version` and
`tokenizer_version` stamped at 1) and refuses outright on a file that
already has one, rather than silently ignoring a second call's options.

*Done when:* a created file is identified as `CATM` by its header
alone, and `integrity_check` passes after a forced-kill mid-write.
Both proven directly: the header check reads the raw bytes at offset 68
with no SQLite involved at all; the crash-safety test spawns a real
child process that opens the file, begins a transaction, inserts 200
rows, writes a marker proving it got that far, and is then hard-killed
(`SIGKILL`) from the parent mid-transaction — the parent reopens the
file fresh afterward and confirms `integrity_check` passes and none of
the 200 rows landed (WAL correctly discarded the incomplete transaction
on next open).

`tuv_fts` sync is trigger-based (external-content fts5, standard
insert/delete/update trigger trio) and tested against real inserts,
updates and deletes — including that `remove_diacritics 2` makes
`solucion` find `solución`, which matters for Spanish.

Also closes **#15b** for `.ctm` specifically: a hand-bumped
`user_version` is refused with a clear message, not partially read —
the guard already existed generically in the shared runner (#15),
proven here again against a real `.ctm` file rather than only inherited
by architecture.

Deliberately not touched here, each its own backlog item: `plain`/`hash`
normalisation (#17), the project-`Token` ↔ `TmToken` mapping (#15c),
merge (#15d), and the pair-retrieval query (#15e).

**#15e · ~~Pair retrieval self-join~~ · DONE — `@cat-tool/db/tm/retrieve.ts`**
`tuv`-to-`tuv` join on `tu_id` for any `(src_lang, tgt_lang)`, ordered by
quality then recency, excluding tombstoned units. Region-insensitive
language fallback (`es-ES` query matches `es` variant).

`retrievePair(db, {srcLang, srcHash, tgtLang})` is the whole surface.
There is no separate reverse-lookup path because the schema never
encoded a direction — `s`/`t` are just which side of the join a given
call puts each language on, so ES→EN from EN→ES-authored units is the
identical function call with the arguments swapped, proven directly by
a test.

Region-insensitivity is a SQL scalar function, `primary_subtag(lang)`,
registered once per connection (`better-sqlite3` throws on a duplicate
registration, guarded by a module-level `WeakSet<Database>`) and applied
to **both** sides of the join — a document tagged `en-GB` still finds a
memory built with bare `en`, not just the target side the "done when"
example mentions. The BCP-47 split itself (`primarySubtag`) moved out of
`segment/rules.ts` into a shared export, since segmentation's `rulesFor`
and this query both need the exact same answer for the exact same tag —
one definition, not two that could drift.

*Done when:* a memory holding EN/ES/DE retrieves all six directions
correctly, and reverse lookup (ES→EN from EN→ES-authored units) works
without a separate code path. Both proven directly, plus: ordering
(quality desc, then recency, tested against three units genuinely
sharing one source hash per spec §7), tombstone exclusion, and the
region-insensitive fallback on both source and target.

**#15b · ~~Format version guard~~ · DONE — see #15a**
Refuse files above the known `user_version` with a clear message; offer
and perform upgrade for files below it; back up before every migration
(format spec §9, §10).

Implemented generically in `@cat-tool/db/migrate.ts` (#15) — shared by
every SQLite file this product writes — and proven twice: once against
a throwaway schema in `migrate.test.ts`, and once against a real
`.ctm` file in #15a's own test, closing the "done when" for the format
this item actually cares about protecting.

**#15c · ~~Reduced token mapping~~ · DONE — `@cat-tool/core/tm/mapping.ts`**
Project `Token` ↔ `TmToken`: drop `fmt`, derive `TagKind`, renumber ids.
Retrieval re-maps TM tags onto the current segment's formatting by
`(kind, order)` (format spec §3).

Lives in `core`, not `db`: this is pure token-shape logic with no
SQLite in it, and it's the first thing to land in `core/tm/`
(previously "not started" in the README's own layout diagram).

`toTmTokens` is the write side — mechanical, drop `fmt`, keep `kind` as
the hint, renumber from 1. `remapTmTokens` is the read side and does
the actual work: it groups the receiving segment's own `open`/`ph` tags
by kind, in source order, then walks the matched `TmToken[]` consuming
one id per kind in the same order — the Nth `bold` tag in the match
takes the fmt id of the Nth `bold` tag already in the segment. It
refuses (a typed `{ok:false, reason}`, never a guess) the moment a
kind's count doesn't match exactly between the two sides, in *either*
direction (the match having more of a kind than the source has, and
the reverse), or a match tag carries no kind hint, or a close has no
matching open — every one of those is exactly what the
`tm_exact_tagdiff` path (`v1-spec.md` §6.1) exists to catch, so
refusing loudly here is what hands the decision to that path instead
of emitting something tag-invalid. The success path is additionally
checked with `validateTagStructure` before it's ever returned, as a
safety net against a mapping bug rather than trusting the algorithm.

*Done when:* a unit written from a bold-containing segment and
retrieved into a *differently* formatted document applies the target
document's formatting, not the origin's. Proven end-to-end: a segment
tokenized with a plain-bold run is written to `TmToken[]`, then
remapped onto a *different* document whose bold run is bold+italic —
the rendered output carries the receiving document's `<w:b/><w:i/>`
run, not the origin's plain `<w:b/>`.

**#15d · ~~Merge two `.ctm` files~~ · DONE — `db/tm/merge.ts` (`mergeTm`)**
`mergeTm(db, sourcePath, { actor })` folds a source memory into the open
destination in one transaction: units by `uuid`, variants by `lang`,
the loser kept in `tuv_history`, tombstones never resurrecting, a
language in one file only copied across, same hash under different
`uuid` kept as two units. Set-based SQL over two temporary maps of what
lines up with what, never a row at a time through JS; the source is
attached and only ever read. 34 tests in `db/tm/merge.test.ts`.
*Done when:* merging a file with itself is a no-op (the same file by
real path, and an identical copy, which changes no row), and merge is
commutative on a corpus built to need it (shared, edited both sides,
diverged at the same rev, tombstoned, attribute-conflicting, and
language-disjoint units) — equal in units, variants, attributes and
`tuv_history`'s content, up to the stamp of the merge itself. Every
decision is in `tm-format-spec.md` §7's implementation note. Worth
remembering:
- **§7's variant rule contradicts itself, and the fix was the design.**
  "Same `rev` → identical, no action" and then "on a tie, later
  `updated_at` wins" only fit together if two variants at one `rev` can
  differ, and they can: two copies each edited once from a shared
  ancestor are both at `rev` 2. So the winner is the greater by `rev`,
  then `updated_at`, then content — the last so the result never depends
  on which file is the destination, which is what commutativity needs
  and the spec's rule left to chance.
- **A diverged tie takes a new revision, found by reading `writeBack`,
  not by a failure.** Retaining the loser in history at the shared `rev`
  would put a row at exactly the slot the winner's _next_ edit retains
  into, and `writeBack`'s insert would then fail on `tuv_history`'s
  `(tuv_id, rev)` key — a merge that works, followed by an ordinary
  confirm that throws. The winner is stored at `rev + 1` instead; there is
  a test for the edit after the merge.
- **`tuv_history`'s key has a limit a merge can hit, and says so.** Two
  diverged lineages that both passed through one `rev` want one slot for
  two revisions. The destination's stays and `historyConflicts` counts
  the other, which the source file still holds because the merge never
  writes to it. Widening the key is a format change; recorded, not made.
- **The tests were wrong twice in the direction that hides bugs.**
  Both directions of the commutativity check merged the second side from
  a file already merged into, so they converged trivially; a mutation
  (removing the content tie-break) survived the suite until they were
  rewritten to start from pristine copies. Mutating the subtle rules —
  the tie bump, the tie-break, the tombstone OR, a counter — and
  watching the suite fail is how the corpus was shown to be doing
  anything. The first run also found a real bug (an ambiguous column in
  the change check) and one the platform caused (`ATTACH` of a
  non-database fails before the "not a .ctm" check runs).
- **No `audit_event`, deliberately:** a `.ctm` has none (`audit-spec.md`
  §8, item 3), so the trace is the retained revisions in `tuv_history`,
  stamped with the merging actor's label. `actor` is a required
  parameter anyway. Giving `.ctm` a log is a format change for Louis to
  decide, not a rider on this card.
- **Not built, and nothing asks for it yet:** a CLI command and a server
  route (the CLI's rule is one repository call per command, so either is
  a thin wrapper when a consumer exists), attribute tombstones (a key
  removed on one side comes back from the other), and compaction of
  tombstones (§7: explicit, never implicit).

**#16 · ~~Repositories~~ · DONE — `@cat-tool/db/project/*`**
Typed CRUD over projects, files, segments, TM refs, QA issues.
Multi-TM `ATTACH` and priority resolution. Synchronous throughout
(`better-sqlite3`), with `db.transaction()` around every multi-statement
write.

**Turned up a real gap nothing had built yet: there was no code
anywhere that turned an imported DOCX into rows a repository could
insert.** `@cat-tool/core/project/assemble.ts` (`assembleFile`) is
that missing step — tokenizes every region, sentence-segments it with
`segmentTokens`, hashes each result with #17's `normalizeTokens`, and
classifies untranslatable content as locked, never sentence-split.
Deliberately its own top-level `core/project/` layer rather than
living in `docx/`: `assembleFile` needs `segment/segmenter.js`, and
`docx/` must never depend on `segment/` (the dependency already runs
the other way — `segmentTokens` takes a `TokenizedRegion`).

**A second real gap, found while wiring the first one up: `file` and
`segment`'s columns didn't actually match what #7/#9 built.**
`v1-spec.md` §4.1 had `format_table` on `file` (one shared table) and
a vague "document.xml with markers" `skeleton` column — drafted before
the skeleton and tokenizer existed. Once they did, `segmentTokens` /
`renumberRegion` turned out to already give each sentence-level split
its *own* renumbered format table — exactly the self-contained shape
a segment needs, with no file-wide id-renumbering/dedup scheme to
invent. Moved `format_table` to `segment`; `skeleton` is now
literally `PartSkeleton[]` JSON. Free to fix in place — no project
database has ever been written, the same situation as every other
spec correction this session. Full reasoning in `v1-spec.md` §4.1's
own correction note.

That schema fix meant `FormatEntry`/`TokenizedRegion` needed to move
too: a `Segment` domain type needs its own format table, but they
lived in `docx/tokenize.ts`, and `model/` (where `Segment` lives) must
never import from `docx/` — the reverse already holds. Moved both into
`model/token.ts`, next to `Token`; `docx/tokenize.ts` re-exports them
so nothing importing from there broke.

Five repository modules, each a thin, honest mapping between a
domain type and its rows — JSON columns parsed/stringified at the
boundary, booleans converted, nothing smarter:
- `project.ts` — the schema's own `CHECK (id = 1)` singleton, `create`/
  `get`, refusing a second identity row the same way `createTm` does.
- `files.ts` — `insertFile` is the one place a `file` row and its
  `segment` rows are ever written together, as one `db.transaction()`,
  so a project database can never hold a file with a partial or
  missing segment set.
- `segments.ts` — read paths plus `setSegmentTarget`, the one write an
  interactive edit or the future matcher/write-back (#19/#20) actually
  performs. Refuses a locked segment for the same reason pre-translate
  must (`v1-spec.md` §6.1) — there is no reason an interactive edit
  should be allowed where pre-translate isn't.
- `tm-refs.ts` — priority-ordered listing, `setWriteTarget` (clears
  the old target and sets the new one in one transaction, so the
  partial unique index is never briefly violated), and `attachTms`/
  `detachTms`: `ATTACH DATABASE` under a stable per-ref alias
  (`tm_<id>`), idempotent by checking `PRAGMA database_list` rather
  than trusting a call count. *Not* included: the cross-TM matching
  query itself — that reads the attached schemas, and is #19's job.
- `qa-issues.ts` — `replaceQaIssues` re-runs a segment's findings
  wholesale in one transaction, per spec §6.4's "QA re-run, not
  diffed" model, so a fixed issue can never linger.

Proven against the real fixture corpus throughout, not synthetic
rows: `insertFile`/`listSegments` round-trip a genuine 371-paragraph
manuscript through JSON and back; `attachTms` attaches real `.ctm`
files created via `createTm` and queries across the alias.

**#16a · ~~Off-thread bulk operations~~ · DONE — `db/src/jobs/`, `server/src/jobs.ts`, `web/src/Memories.tsx`**
`startJob(op, args, { graceMs, onProgress })` runs one bulk operation on a
worker thread and returns a handle: `done` (an outcome, or a `JobError`
naming the class that failed it), `progress()`, `cancel()`. Operations are
a closed table (`jobs/ops.ts`) of TMX import, `.sdltm` import, merge and
`VACUUM`; each takes paths and JSON and opens its own connection. The
server turns a memory upload into a job (`POST /api/tms` → 202,
`GET`/`DELETE /api/jobs/:id`), builds the memory in a staging file and
renames it into place only once whole, and the Memories screen follows the
job, shows a bar, and can cancel. Decisions are in `tm-format-spec.md`
§1.1's implementation note; the route table is `v1-spec.md` §2.5.
*Done when:* a 500k-unit TMX import leaves the UI responsive and is
cancellable without leaving a partial write — measured through the real
server, not only in tests: a 109 MB, 500,000-unit import took 91 s, with
1,731 concurrent requests answered at a median of 0.9 ms and a worst of
10.3 ms; one cancelled after 110,000 units left no memory and no file. A
browser run (Playwright, the built SPA served by the server) showed the bar
rise, the form lock, Cancel say "nothing was kept", and a second run finish
and list the memory at 60,000 units. Worth remembering:
- **The first real run found a stall no test could, and it was ours.** The
  import was off-thread; the job's *end* was not: the server opened the new
  memory to describe it, which runs `integrity_check` (§10) on the request
  thread — 7.9 s at 500,000 units, and one `/api/me` in the middle waited
  8,055 ms. The worker now describes the memory while it has it open (worst
  latency 10.3 ms). The same cost was still paid by every `GET /api/tms`,
  which opened every memory (8.0 s with that memory present): a durability
  policy, so filed as issue #95 and fixed after, below. The lesson is
  `CLAUDE.md`'s scan lesson again, for time on a thread: nothing at test
  scale shows it.
- **Listing a memory is `peekTm`, not `openTm` (issue #95, after).**
  `db/tm/peek.ts` describes a memory from a connection that migrates,
  verifies and backs up nothing and refuses writes (`query_only`); the
  server's list uses it, so §10's `integrity_check` on open is unchanged for
  everything that writes or retrieves. `GET /api/tms` with the 500,000-unit
  memory present went from 8,004 ms to 31–45 ms; directly, `openTm` +
  `describeTm` 7,159 ms against `peekTm` 37 ms. What it taught:
  - **The obvious handle was the wrong one.** `readonly: true` is what
    "cannot write" suggests, and it leaves a `-wal` and a `-shm` file beside
    every memory on every listing, because a read-only connection to a WAL
    file cannot remove what it creates (found by listing the directory: the
    main file was byte-identical, so a digest check alone would have passed).
    An ordinary handle with
    `query_only = ON` refuses writes at the SQL level and cleans up as
    SQLite expects. Deleting the sidecars by hand was rejected: under a live
    writer that corrupts the database.
  - **The policy split is tested by damaging a file.** A test overwrites a
    page of `tuv_lookup`: the list shows the memory, `openTm` refuses it.
    The db test fails if `peekTm` starts verifying (and, with
    `readonly: true`, the sidecar test fails); the server test fails if the
    list goes back to `openTm`. Each was checked by making that change.
  - **Severe damage never reaches `MigrationError`.** `integrity_check`
    itself throws `SQLITE_CORRUPT` on a page it cannot read, so `openAndMigrate`'s
    friendly message is only for soft errors. The test says "refused", not
    which class, because the first draft said the class and was wrong.
  - **A barrel cycle avoided on the way:** `peek.ts` needed `describeTm`,
    which lived in `tm/index.ts`, which re-exports `peek.ts` (the cycle
    `errors.ts` warns about); `describeTm` moved to `tm/describe.ts`.
- **Cancel is SQLite's, not the operation's.** The cooperative flag (shared
  memory, checked between batches and phases) ends most cancels cleanly; past
  `graceMs` the thread is terminated, which is safe because an uncommitted
  transaction never happened. A test kills a 60,000-unit merge in the middle
  of its transaction and compares the destination to its snapshot. The cost,
  recorded: terminate cannot interrupt a statement in flight, so a cancelled
  `VACUUM` may still finish.
- **A memory that exists is a whole one.** Importing straight into
  `tms/<name>.ctm` would have shown a half-imported memory in the list and
  let a project attach it. Staging plus a rename makes cancel and failure
  "delete a file", and "no partial write" literally true. The price is the
  decision that a cancelled upload keeps no resumable prefix (§12.4's resume
  stays the CLI's), and a name checked again at rename, since someone can
  claim it while the job runs (tested: theirs wins, the job fails).
- **`VACUUM` takes a backup first** — §10 says compaction is always preceded
  by one, and the first draft of the op did not. Caught by re-reading the
  spec after writing the code.
- **One test did not prove anything until it was fixed.** The event-loop
  test's "control" (the same import run inline must block the timer) read
  0 ms: the interval was cleared before a tick could record the gap, so
  blocking was invisible. The assertion that says "the control must block,
  or this test proves nothing" is what caught it. After that, mutating the
  account scoping, the cleanup on cancel and the shutdown each fails the
  server suite.
- **A closed registry, because `Worker` takes JSON.** Rehash and batch
  find-and-replace (also listed by the card) do not exist as functions, so
  there is nothing to route; they register in `ops.ts` when written.
- **Added after (#96):** `GET /api/jobs` so a user who leaves the Memories
  screen finds a running import again, and a sweep of every account's
  `tmp/` when the server boots (safe because the job table is in memory:
  nothing running survives a restart).
- **Not built:** progress for `.sdltm` (one transaction, no checkpoints);
  `countWords` off-thread (noted in `#62`).

**#17 · ~~Normalisation + hashing~~ · DONE — `@cat-tool/core/tm/normalize.ts`**
`normalizer_version = 1` exactly as frozen in format spec §4.

**A real bug in the spec itself, caught while implementing it:**
format spec §4's typographic-variant list was missing U+2018/U+2019 —
the two curly single quotes Word's own AutoCorrect actually produces by
default. At some point the literal example characters in that markdown
file were silently straightened, losing the entry most likely to matter
in real client documents (ironic, since undoing exactly that kind of
silent quote-mangling is step 4's whole purpose). Fixed in the spec
first, spelled out by codepoint now rather than left as glyphs, so this
class of corruption is catchable by inspection rather than by accident
during implementation. Free to fix in place — same situation as
§2.7's `seg_profile`, nothing has shipped yet.

Implementation runs the frozen rules in a different order than they're
*numbered* in the spec, deliberately: typographic folding (NBSP, thin
space, etc. → a plain space) happens *before* the whitespace-collapse
pass, not after, because otherwise a mixed run like `"NBSP NBSP"`
would only be partially collapsed by an ASCII-only whitespace regex.
The numbered list describes the rule set; it was never a promise about
pipeline order.

`NORMALIZER_VERSION` lives in `core`, next to the algorithm that
actually implements it — `db/tm/schema.ts` now imports it instead of
declaring its own copy, the same fix `primarySubtag` already got in
#15e for the identical reason (two definitions of one frozen fact can
drift; one can't).

*Done when:* curly/straight quotes, dashes, NBSP, thin spaces, soft
hyphens and ellipsis variants all hash equal; case does not; and the
version is written into every file. All tested directly — including
that `createTm` stamps the real, imported `NORMALIZER_VERSION` (not a
coincidentally-equal local constant) into the `tm` row.

**#17a · ~~Context capture~~ · DONE — `@cat-tool/core/tm/context.ts`**
Populate `prev_hash` / `next_hash` on every write from the segment's
document neighbours. No matcher reads them in v1.

Neither #19 (pre-translate) nor #20 (write-back on confirm) exists yet,
so there is no real "write" to hang this on — `insertUnit`/`insertTu`
only exist as test helpers in `db/tm/*.test.ts`, never as production
code. Scoped this to what's genuinely buildable and testable *now*, and
reusable unchanged by whichever of #19/#20 writes the first real `tuv`
row: `documentContext` is a pure function over `{id, ord, hash,
locked}[]`, no SQLite, no opinion on which language's hash it's given
— exactly like `mapping.ts`/`normalize.ts` beside it in `core/tm/`.
`sourceDocumentContext` is the convenience wrapper for the one hash a
project actually stores today (`Segment.sourceHash`); a future
target-hash write path builds its own entries instead of extending
this function.

**A design decision the spec was silent on, resolved and documented in
`tm-format-spec.md` §5's own implementation note:** locked segments
(page-break markers, empty table cells — never sentence-split, never
confirmed, never written) are skipped entirely — both as neighbours
(they carry no real surrounding-sentence context) and as keys in the
result (they never become a `tuv`, so they never need context of their
own). Two translatable segments separated only by a run of locked ones
are each other's context, not `null`.

*Done when:* units written from a multi-segment file carry correct
neighbours, `NULL` at document boundaries. Proven directly against
`ContextEntry[]` fixtures (a three-segment chain, a single segment,
out-of-order input, one and two consecutive locked segments between
translatable ones, all-locked) and against real `Segment[]` shapes via
`sourceDocumentContext`. **This must ship with the first write-back** —
context not captured at write time cannot be recovered — so whichever
of #19/#20 lands first calls this rather than reinventing it.

**#64 · ~~Migrations never read live lists — freeze CHECK lists,
rebuild helper, guard~~ · DONE — `db/migrate.ts` (`rebuildTable`,
`sqlList`) + every `db/*/schema.ts` + `db/check-lists.test.ts`**
Every generated `CHECK (x IN (...))` in a migration read a live constant
(`QA_RULES`, `SEGMENT_STATUSES`, `DECISION_KINDS`, `ORDER_STATUSES`, the
three audit-action lists). A migration runs once per file, so a file
keeps the list its migration ran with while a fresh file gets today's.
A new member is rejected by every existing file, and nothing flags it:
every test opens a fresh file.

**The rule:** a migration's DDL is a historical snapshot and never reads
a live list. Each list is now a literal beside its migration (`V1_…`,
`V3_…`, `V5_…`, `V7_…`), typed `satisfies readonly QaRule[]` and so on.
That proves each member still exists, never that the list is complete.
Completeness is `db/check-lists.test.ts`'s job: it reads every
`CHECK … IN` a fresh file carries from `sqlite_master` and compares each
to its constant, for all five databases. A CHECK list the test doesn't
know about fails too (`tm_import.format`'s `'tmx'` is registered as
itself), so a new closed set can't slip past by being new. Adding
`term.glossary_mismatch` to `QA_RULES` with no migration was shown to
fail it on both QA tables, then reverted.

The guard covers only the newest snapshot. A later migration that
widened a CHECK by reading the constant again would still pass it, so
an ESLint `no-restricted-imports` entry bars the seven constants from
`packages/db/src/**/schema.ts` (type imports allowed). The rule is
recorded in `migrate.ts`'s header and as a CLAUDE.md invariant beside
the one-definition rule it deliberately doesn't reach. `QA_SEVERITIES`
moved into `core/model/qa.ts`, with `QaSeverity` derived from it the way
`QaRule` is. `sqlList`, which had four private copies, is now one export
of `migrate.ts`.

**`rebuildTable(db, table, ddl)`** widens a CHECK inside a migration's
transaction. It renames the old table aside, drops its indexes and
triggers, creates the new table from `ddl`, copies every column by name,
then drops the old table. It checks the row count and
`foreign_key_check` afterwards. The order matters for `audit_event`,
whose `batch_id REFERENCES audit_event(id)`: create-copy-drop-rename
deletes rows the copy's batch ids still point at. It refuses a table
another table references (`segment`, `translation_order`): the rename
would repoint their foreign keys, and turning foreign keys off must
happen before `BEGIN`, which the runner can't do yet. The first card
that needs that extends the runner (issue #177 did, with `foreignKeysOff`,
for portal v17's `translation_order`).

**Project v7** rebuilds `qa_issue` and `qa_rule_setting` with the
thirteen rules and recreates `qa_issue_segment` (v6). Its DDL is written
out again, not shared with v1/v3 through a function: a helper two
migrations call is a live definition one level up, the same bug. A first
draft did exactly that.

**Had it already happened? No.** The private development history
settles what the public one couldn't. `QA_RULES` held all thirteen rules
from the scaffold commit (2026-08-16), two weeks before the project
schema existed. None of the other six lists gained a member after the
migration that reads it ran. `#22`'s record (corrected here) had said
`#23`/`#24` would add members; they only added checks. v7 is therefore
defensive: it repairs nothing known, and gives the helper a real first
use before `#44` and `#63` depend on it.

**Simulating a drifted file took a second attempt.** `better-sqlite3`
builds SQLite in defensive mode, which refuses `writable_schema`, so
the CHECK text can't be edited in place. The test instead runs the real
v1–v6 with `QA_RULES`' SQL swapped for the three tag rules inside
`exec`. That is a closer model of the failure anyway: an old migration
reading a shorter live list. The resulting file rejects `seg.empty` in
both tables. Opened, it accepts it, keeps every row and id (dismissals
included), and its QA `sqlite_master` entries equal a fresh file's.

Also corrected: `#15`'s and `#22`'s records, CLAUDE.md's Auditability
and "The QA engine" bullets, the `qa-settings.ts` header, and the doc
comments on `DECISION_KINDS` and the audit-action lists.
`smart-glossary-spec.md` §6 now names the helper. `audit-spec.md` §2's
CHECK paragraph is left for `#63`, as the card planned. 10 new tests: 5
guard, 3 helper (the self-reference with batched rows and an intact
chain afterwards, a refused referenced table, a refused call outside a
transaction), and 2 for v7.

---

## Epic 4 — TM and QA

**#18 · ~~TMX import~~ · DONE — `@cat-tool/core/tm/tmx.ts` +
`@cat-tool/db/tm/import-tmx.ts`**
Split the same way DOCX import is split: `core/tm/tmx.ts` does pure
format decoding (`parseTmx`, no DB in it), `db/tm/import-tmx.ts` writes
the result into an open `.ctm` connection as one transaction.

Unlike the DOCX filter, TMX has no byte-fidelity requirement — §8's own
export table documents exactly what's lossy — so `parseTmx` builds a
real tree via a small generic XML parser (elements, attributes, entity
and CDATA decoding, mixed content) rather than slicing the source
string. `<bpt>`/`<ept>` pair into `open`/`close` on TMX's own `i`
attribute; `<ph>`/`<it>`/the deprecated `<ut>` become `ph`; `<hi>` is
tracked through its own stack so nested highlights still pair; any
other inline element degrades to a bare `ph` placeholder rather than
being silently dropped. A `type=` matching one of our own `TagKind`
names is read back as the `k` hint (recognises our own prior export;
left unhinted for arbitrary third-party TMX rather than guessed at).

Every `<tuv>` becomes its own `tuv` row — a multilingual TMX imports
whole, not flattened to a pair, which falls out of the schema for free
(§2.3). `<prop type="x">` → `tu_attr`, with `x-*` props matched
case-insensitively onto the reserved keys (§2.4) where the stripped
name matches, passed through verbatim otherwise; `<note>` also lands
under the reserved `note` key.

**`x-catm-*` restoration is the mechanism that makes our own TMX
roundtrip lossless (§8's claim), not just an import nicety:** `x-catm-
uuid`/`x-catm-rev` (unit-level) and `x-catm-quality`/`x-catm-prev`/
`x-catm-next`/`x-catm-rev` (variant-level) are pulled out of `props`
before they ever reach `tu_attr`, and used to restore the unit's real
identity and a variant's real quality/context instead of the ordinary-
TMX defaults (fresh uuid, quality 2, `NULL` context). Deliberately not
a merge, though: a restored uuid that collides with one already in this
file falls back to a fresh uuid with a warning rather than reconciling
revisions — that reconciliation is #15d's job, kept out of this one on
purpose.

Malformed `xml:lang` warns rather than throwing (one bad `<tuv>` does
not fail an otherwise-good import); a structural problem (no `<tmx>`
root, no `<body>`, a `<tu>` with no `<tuv>`, an `<ept>` with no matching
`<bpt>`) does throw, and the whole import runs as one `db.transaction()`
so a thrown error leaves the file exactly as it was. Every import also
warns once that TMX-sourced units can never be ICE matches (§5 — no TMX
file carries context) unless `x-catm-*` restored it.

`tm.langs` (§2.1's denormalised convenience field) is recomputed from
`tuv` after every import rather than incrementally maintained — a
projection can't drift if it's never trusted to stay in sync by hand.

**Validated against a real SDL Trados export (2026-09-13), not just the
hand-built fixture** — a 24MB, 20,684-unit/41,368-variant bilingual
(en-US/es-MX) memory. Import ran clean: exact TU/TUV counts, correct
`bpt`/`ept`/`ph` pairing against real interleaved tag structure (a
"Page X of Y" segment with four nested tags), SDL's own numeric `type`
codes correctly left unhinted (none matched a `TagKind` name, as
expected), curly quotes and other real prose surviving normalisation.
~5s for the whole file, one transaction.

Two real gaps the hand-built fixture never exercised, both fixed here:

- **Repeated `<prop>` keys silently lost data.** SDL's own
  `x-Context`/`x-ContextContent` bookkeeping repeats the same `type` on
  one `<tu>` routinely — up to 180 times in this file — and `tu_attr`
  is one row per `(tu_id, key)`, so the collapse to one value is
  unavoidable without a schema change. What wasn't unavoidable was
  doing it *silently*: `directProps` now reports which prop types
  repeated, and `parseTmx` aggregates that into one summary warning
  per prop type (`"2277 unit(s)/variant(s) repeat <prop
  type=\"x-Context\">…"`) rather than one line per occurrence — the
  first version of this fix warned per-unit and produced 4615 lines
  for one import, which is not a report a caller could act on.
- **`usagecount`/`lastusagedate` weren't mapped at all**, even though
  `tuv.usage_count`/`last_used_at` exist for exactly this and this real
  file has meaningful usage stats (segments reused 1000+ times). Now
  read from TMX's `<tu>` attributes (where real Trados exports put
  them) with a `<tuv>`'s own value taking precedence when present, per
  the TMX 1.4b DTD allowing either.

38 tests across both packages now (up from 31), including the
duplicate-prop and usage-stat cases above.

**#18b · ~~Native `.sdltm` import~~ · DONE — `core/tm/sdltm.ts`
+ `db/tm/import-sdltm.ts`**
Reverse-engineered against one real Trados Studio memory (2026-09-13,
same source data as #18's real-file test, provided as the original
`.sdltm` rather than its TMX export) — see `tm-format-spec.md` §8a for
the full write-up. Recorded here as a real backlog item, per this
project's "spec before code" rule, rather than built opportunistically
off what was meant to be a TMX validation pass.

**Phase 2a (2026-09-15) — pure parsers, no DB integration yet:**
`parseSdltm(db)` (validates `application_id` + version),
`parseSdltmSegment(xml)` (native Trados segment XML), and
`sdltmSegmentToTokens(segment)` (→ `TmToken[]`, `CanHide` honoured).
9 tests in `packages/db/src/tm/sdltm.test.ts`, against synthetic data
built from the reverse-engineered schema — deliberately not against the
real file, which Phase 2b needs anyway.

**Why this is worth its own item and not folded into #18:** two things
a `.sdltm` file has that a TMX export of the same memory structurally
cannot carry, confirmed by comparing the two directly —
- **Real per-occurrence ICE context.** `translation_unit_contexts`
  (`left_source_context`/`left_target_context`, one row per document
  location a segment was ever confirmed at) is Trados's own equivalent
  of `prev_hash`/`next_hash` (§5) — richer than ours, in fact, since one
  unit can carry many context occurrences, not one. TMX's exporter
  serialises all of them onto one `<tu>` as repeated `x-Context` props
  (up to ~180 observed on one unit), which is exactly what #18's
  duplicate-prop warning is looking at — and which cannot be reversed
  back into real context by *any* TMX importer, ours included: the hash
  algorithm differs from `hashOf`'s SHA-256-of-normalised-text (§4), and
  `tuv` holds one context pair per variant, not per occurrence.
- **`CanHide`-accurate tag visibility.** The native `<Segment>` XML
  marks every tag `CanHide: true/false` directly — maps onto
  `FormatEntry.visible` with no guessing, where TMX's `bpt`/`ept`/`ph`
  carries no equivalent signal at all.

**Phase 2b (2026-09-15) — database integration; real-file validation still
open:** `db/tm/import-sdltm.ts`'s `importSdltm(db, path)` /
`importSdltmFrom(db, sdltmDb)` writes a parsed memory into `.ctm` as one
transaction, opening the Trados file **read-only** (an import must never be
able to touch the translator's original). One `translation_units` row
becomes one language-neutral `tu` plus one `tuv` per language, so
`retrievePair` works in both directions with no reverse-lookup path — §7's
merge argument made concrete. 49 tests across the two files (up from 9).
Full write-up in `tm-format-spec.md` §8a.1.

**The headline finding reverses this item's own "done when": a `.sdltm`
cannot produce an ICE-capable unit, and that is not a matter of decoding
Trados's hash.** `translation_unit_contexts` records a **left** context
only, and §5's ICE tier needs both neighbours — so `next_hash` would be
`NULL` on every imported variant even with the algorithm in hand. The
second reason stands on its own: Trados's hash is not §4's
SHA-256-of-normalised-text, and a foreign value in `prev_hash` is
indistinguishable at read time from a real one, which would cost the
column the single meaning the whole ICE tier rests on. Both occurrences
and unit ids are therefore carried verbatim into `tu_attr`
(`x-sdltm-contexts`, `x-sdltm-id`) — complete, including the ~180-occurrence
worst case, so nothing is lost if the algorithm is ever recovered — and
every import says so in as many words. The original expectation was
recorded before the left-only asymmetry was noticed; it was wrong, and the
`.ctm` side is better off for not accommodating it.

**`CanHide` did pay off as promised**, and is the one place the native
format's extra fidelity is consumed: a hideable tag never enters the token
stream (the receiving document re-emits its own invisible tags), and a pair
survives only if *both* halves are visible — dropping half a pair would
leave an unclosed tag. What `.sdltm` turned out *not* to carry is the tag
**kind**: `<TagID>` is a document-local Trados id, so imported tags get no
`k` hint, and `remapTmTokens` correctly refuses to guess one. A tagged
`.sdltm` match therefore lands on §6.1's `tm_exact_tagdiff` path rather
than a full placement. Text-only units — most of a real memory — are
unaffected.

**Three bugs in Phase 2a's own code, all found only by making it write
something.** (1) `sdltmSegmentToTokens` emitted every tag before every
text, because the parser returned tags and texts as two arrays with the
interleaving thrown away — `<Tag>Page </Tag>` came out as `open, close,
"Page "`, tags wrapping nothing. The segment is now an ordered `elements`
list, with `tags`/`texts` kept as projections of it. (2) Both the context
and attribute queries were `db.prepare`d *inside* the per-unit loop: 40k
prepares and 40k queries on a 20k-unit file, now two queries grouped in
memory. (3) A unit that failed to parse warned per unit — the exact shape
of #18's 4,615-line report — now tallied by cause, one line each, as is
every other repeated condition on both sides of the import.

Also hardened against the thing this item is actually blocked on: since
the schema is observed rather than documented, unit columns are discovered
with `PRAGMA table_info`, a missing side table degrades to a warning, an
unobserved tag `<Type>` becomes a placeholder rather than vanishing, a
`<CultureName>` disagreeing with the memory's pair is reported, and
`tucount` is checked against what was actually read — the cheapest signal
there is that this reader has misread a Studio version it has not seen.
`DEFAULT_IMPORTED_QUALITY`, now that two importers need it, moved into
`db/tm/import-common.ts`, and `TmError` into `db/tm/errors.ts` so a
re-exported module can throw it without importing its own barrel back.

**`refreshLangs` got the same treatment twice, in parallel, and the
merge is worth recording.** This branch moved it out of `import-tmx.ts`
into `import-common.ts`; #20, in flight at the same time, moved it into
`write.ts` — and #20's is the better home, because it takes the
`(db, options: { schema? })` shape an `ATTACH`ed `.ctm` needs, where
this branch's was the unqualified version. Resolving the conflict by
keeping both would have re-created the exact duplication each change
was making; both importers now call `write.ts`'s, and
`import-common.ts` deliberately holds no copy. Worth knowing for the
next concurrent pair: "extract the shared fact" is the right instinct,
but two branches can extract the *same* fact to two places, and the
merge is where that has to be caught — `git merge` will happily leave
you with two.

**The same merge left a quieter duplicate that `git` could not flag at
all, since neither side's text conflicted:** `write.ts`'s private
`CONFIRMED_QUALITY = 2` and `import-common.ts`'s
`DEFAULT_IMPORTED_QUALITY = 2` were two spellings of one row of spec
§6's quality table. Both are now `schema.ts`'s `QUALITY`, which spells
out all five rows rather than only the two with a caller — a partial
copy of a table is how the second copy starts. `DEFAULT_IMPORTED_QUALITY`
survives as `QUALITY.confirmed` under its own name because "an imported
unit is confirmed" is a *decision* worth arguing once (neither TMX nor
`.sdltm` carries a quality signal; `reviewed` would assert a second pair
of eyes that may never have existed, `draft` would rank a real memory
below this project's own unconfirmed work) — a named decision reading
one table, not a second definition of the number. `tuv.quality`'s
`DEFAULT 1` in the v1 migration stays a literal on purpose: a migration
is a historical record, and interpolating a constant into one means a
file created last year stops being describable by the DDL that made it.

**Update (2026-09-18) — a real file was finally read, and it found three
things in a row.** Not an import: a pseudonymisation pass over a 2013
client memory, thirteen years older than the 8.06 sample, run on the
owner's machine because the file could never reach a session. It did not
survive first contact with the schema, which is the entire point:

- **Context hashes are signed 64-bit integers.** The file carries
  `-8331597179047842233`. `better-sqlite3` returns
  `-8331597179047842000` for it — silently, no error — while
  `node:sqlite` throws. `readContexts` therefore corrupted every context
  hash past 2^53, breaking §8a.1's own guarantee that provenance is kept
  *intact* for the day Trados's algorithm is known. Fixed with
  `CAST(... AS TEXT)` in SQL, so no double is ever involved.
- **`sdltm.fixture.ts` declared those columns `TEXT`, which is why 49
  green tests never caught it** — TEXT affinity converted every synthetic
  int64 to a string before the reader saw it. A fixture wrong in the same
  direction as the code proves nothing. Now `INTEGER`, and the regression
  test fails without the fix.
- **`string_attributes` has no `id` column, and seven tables exist that
  §8a never recorded** (`fuzzy_data`, `date_attributes`,
  `numeric_attributes`, `picklist_attributes`, `picklist_values`,
  `resources`, `tm_resources`). `fuzzy_data` holds one row per unit and
  has not been examined — relevant to any future attempt to ship a
  scrubbed `.sdltm` as a fixture.

Written up in `tm-format-spec.md` §8a.2. Worth keeping in view: **the
fixtures were the means and the findings were the end.** No `.sdltm`
fixture has been committed and none may ever be; the exercise still
answered #18b's open question (*no*, the schema does not hold across
Studio versions) and turned up a live data-corruption bug in shipped
code — from a file nobody in the session could see.

**Update (2026-09-23): four real files, read by shape only, and the
importer would have refused all four.** A read-only probe, run on the
owner's machine, reports each file's tables, types and value widths, and
refuses to print if a single word from the memory would appear. It was
run over both client A memories (66 and 454 units) and both
client B memories (EN→KO 529 units, EN→VI 2,866). Written
up in `tm-format-spec.md` §8a.3. What it taught:

- **`parseSdltm`'s `application_id` guard rejects every real file.**
  All four carry `0`. The expected `1112754007` was one sample's value,
  promoted to a rule. It was never checked, because the fixture sets that
  same value.
- **`parameters.VERSION` is `8.06` across two quite different schemas.**
  The client B files have nine more unit columns and seven more tables
  than the client A ones. `PRAGMA table_info` discovery absorbed all of it.
- **`sdltm.fixture.ts` gets the schema wrong in six places**, including
  `tm_id` where every real file has `translation_memory_id`. That is
  §8a.2's lesson a second time: a fixture that agrees with the code
  cannot catch a mistake in either.
- **`fuzzy_data` and the newer token blobs hold no recoverable text.**
  This answers §8a.2's open question. **`resources.data` does**: it is
  plain XML in the newer files. And user names sit in plain text on
  every unit. The scrub used so far rewrote neither, so pseudonymising
  a real `.sdltm` into `fixtures/` (#13a's plan) is now an open question,
  not a pending step. The alternative is to copy the real schemas
  verbatim and fill them with synthetic rows.

Nothing was imported and no code changed. The probe and scrub scripts
stay out of the repository, as the DOCX scrub does. The follow-through
(drop the guard, correct the fixture, then the real-file run) is tracked
on issue #26.

*What this was never checked against, closed anyway (2026-09-15):* **no
real `.sdltm` has been through this path.** Everything above is exercised
against synthetic databases from `db/tm/sdltm.fixture.ts` (excluded from
the build via `*.fixture.ts`), which is this project's belief about Studio
8.06's schema written as executable DDL — it cannot falsify itself, and
the schema came from *one* sample file. #18's own lesson is that the
interesting failures appear only on a real file, and the two criteria that
would catch a misread schema — unit count against a real
`translation_memories.tucount`, and `CanHide` visibility against real
tagged content — are exactly the two never exercised on one. Read that as
a live warning rather than a to-do: the first person to point this
importer at a real Trados memory should expect to be surprised, and
backlog #13a's two real EN↔KO/EN↔VI memories, pseudonymised into
`fixtures/` the way `fixtures/docx/` was, are the material for doing it
properly.

**#19 · ~~Exact matcher + pre-translate~~ · DONE — `core/tm/pretranslate.ts`
+ `db/project/pretranslate.ts`**
Split the way #18 was: `core/tm/pretranslate.ts`'s `placeMatch` is the
pure placement decision (no DB), `db/project/pretranslate.ts`'s
`pretranslate(db, {fileId?})` is the orchestration — `tm_ref` priority
order, the cross-TM query, walking segments, writing the result, all in
one transaction.

**`placeMatch` turned out to already be built, in two pieces, before this
item started:** spec §6.1 step 3's "tag multiset of the TM hit's source
equals the segment's source" is exactly what `remapTmTokens` (#15c)
already checks — matching the *retrieved match's* tag kinds against the
*receiving segment's own source* by `(kind, order)`, not some separate
multiset comparison against a stored "TM hit's source" that doesn't
exist as queryable data (§4's `plain`/`hash` deliberately drop tags).
When it succeeds → `tm_exact`/`translated`. When it refuses (a genuine
count mismatch) → the fallback `mapping.ts` already documented for this
exact situation: the match's plain text, tags dropped entirely, never a
guessed placement → `tm_exact_tagdiff`/`draft` plus a `tag.missing` QA
warning (severity `warning`, per spec, not `tag.missing`'s usual
`DEFAULT_SEVERITY` of `error` — a call site is free to say what actually
happened here). "Re-tagged by position where unambiguous" in the spec's
prose turned out to already be settled more conservatively in
`mapping.ts`'s own docstring (written alongside `remapTmTokens`): drop
all tags on any mismatch, never partially guess. Followed that, not the
looser prose — the settled decision predates this item and a
partial-remap heuristic risks exactly the tag-invalid output the
invariant list forbids.

**Internal propagation reuses the identical placement path** — a
confirmed donor segment's target (`toTmTokens`'d against *its own*
format table) is placed onto the receiving segment exactly like a TM
hit is, including the same tagdiff/QA fallback. Runs only as a fallback
*after* the TM-priority pass finds nothing for a segment (spec's own
step ordering, 1-3 then 4); donors are frozen from already-`confirmed`
segments before any write in this run, so a segment this same run
pre-translates is never itself eligible as a donor later in the same
run — only a hash a translator had already confirmed counts. Donors are
drawn from the whole project regardless of an optional `fileId` filter
on candidates (spec says "the project", not "the file").

**Cross-TM querying needed `retrievePair` to run against an `ATTACH`ed
alias, not just a `.ctm`'s own connection** — `tm-refs.ts`'s own
comment already flagged this as #19's job when `attachTms` was built.
Generalised via a `RetrieveOptions { schema? }` third argument (matching
the `(db, params, options)` shape `glossary/terms.ts`'s `findRendering`
already established for the identical problem on `.ctg`), rather than a
separate cross-schema query — one join, written once. The alias
validation the glossary side already had (`qualify`/`ALIAS`) is now
`db/schema-alias.ts`'s `qualifySchema`/`SchemaAliasError`, shared by
both rather than kept as two copies of the same four lines — exactly
the "one definition, always imported" rule this was about to violate a
second time.

Idempotent by construction: a rerun recomputes the same match and
overwrites with the same result; `replaceQaIssues`'s own wholesale-
per-segment contract means a since-resolved tagdiff warning disappears
on rerun too, not just a fresh one appearing. Never touches a confirmed
or locked segment — `isProtectedFromPretranslate` (already existed on
`Segment`, unused until now) filters candidates before `setSegmentTarget`
is ever called, which is a stricter gate than `setSegmentTarget`'s own
refusal (only on the `locked` flag, not `status === 'confirmed'`).

19 new tests across `core`/`db` (5 for `placeMatch`, 10 for
`pretranslate`, 3 for the new shared `schema-alias.ts`, 1 more for
`retrievePair`'s schema path), built against real fixture DOCX files
(`form-minimal.docx`) rather than synthetic tokens — `fixtures/docx/`
continuing to pay for itself here too. Full gate green.

**#20 · ~~Write-back on confirm~~ · DONE — `db/tm/write.ts`
+ `db/project/confirm.ts`**
Upsert into the write-target TM; undo rolls back in the same transaction
(spec §6.2).

`core/tm/context.ts` gained `confirmedTargetContext`, alongside the
existing `sourceDocumentContext`: source-side context (#17a) chains over
every sibling's `sourceHash` regardless of status, but target-side
context can only chain over segments whose target is actually final, so
it filters to `status === 'confirmed'` — plus the segment currently
being confirmed, which is still `translated` in the DB at the moment its
own context is computed. Deliberately does **not** retroactively patch
an already-written neighbor's `prev_hash`/`next_hash` when a nearby
segment is confirmed later — context is captured once, at write time,
matching the "captured once" philosophy already established for
source-side context in #17a. Covered by `confirm.test.ts`.

`db/tm/write.ts` is the one real (non-test) place outside `db/project/
confirm.ts` that inserts or updates a `tu`/`tuv` row — every `*.test.ts`
file's own `insertTu` helper is a fixture, not a write path.
`writeBack(db, params, options)` upserts source and target together as
one transaction, keyed on the source variant's `(lang, hash)` (matching
`retrievePair`/`findRendering`'s `(db, params, { schema? })` shape); the
`tu` is reused whenever that source has already been seen in any
language, never flattened to a fixed source/target pair, per the
multilingual `tu`/`tuv` model. Quality is `QUALITY.confirmed` and never
lowers an existing value (spec §6: "re-confirming something already
reviewed leaves it reviewed") — written here as a private
`CONFIRMED_QUALITY = 2` at first, folded into `schema.ts`'s one copy of
§6's table once #18b's importers turned out to have spelled the same
row out separately.

Two ambiguous phrases in spec §6.2 needed resolving in code, not just
in prose:
- *"keeps the old one only if the two differ in tags"* — `tagsMatch`
  (`core/model/tags.ts`) compares by raw token id, which only works
  when both sides share an origin (a segment's own source vs. target
  from one tokenization pass). Two independently-renumbered `TmToken[]`
  streams have no such shared origin, so `write.ts` has its own
  `tagKindMultisetsEqual`, comparing by `TagKind` counts instead — the
  question is "did the *kind* of markup change", not "do the ids line
  up". A history row is written to `tuv_history` only when the multiset
  actually differs.
- *"undo rolls back in the same transaction"* — read as describing the
  atomicity `confirmSegment` itself must have (the `tuv` writes and the
  segment's status flip commit or fail together), not a request to
  build a separate undo/unconfirm feature. Verified with a
  `db.prepare` monkey-patch that fails the second `INSERT INTO tuv` and
  asserts nothing committed.

`refreshLangs` (recomputing `tm.langs` from what `tuv` actually
contains) existed once already inside `import-tmx.ts` (#18); rather than
let `write.ts` grow a second copy, it moved to `write.ts` as a shared,
schema-qualified export and `import-tmx.ts` now imports it — the same
"one definition, always imported" call as `qualifySchema` in #19.

`db/project/confirm.ts`'s `confirmSegment(db, segmentId, options?)` is
the actual call site: validates the segment has target tokens and isn't
locked, resolves the enabled write-target `tm_ref`
(`listTmRefs(...).find(r => r.isWriteTarget && r.enabled)`), attaches it
before opening a transaction (SQLite forbids `ATTACH` inside one),
computes both context maps from the file's sibling segments, then runs
`writeBack` and `setSegmentTarget(..., { status: 'confirmed' })` as one
transaction — origin is left untouched; confirm only changes status.
Throws `ConfirmError` for every precondition failure (no target, locked,
no write-target TM configured, no project identity, unknown segment)
rather than a generic error, so callers can distinguish "nothing to
confirm" from "misconfigured project".

37 new tests across `core`/`db` (5 for `confirmedTargetContext`, 12 for
`writeBack`/`refreshLangs`, 11 for `confirmSegment`, plus the moved
`refreshLangs` coverage), the `confirmSegment` tests built against a
real fixture DOCX (`form-minimal.docx`) rather than synthetic tokens.
Full gate green.

**#21 · ~~TMX export~~ · DONE — `core/tm/tmx.ts` (`serializeTmx`) +
`db/tm/export-tmx.ts`**
Per format spec §8, with `x-catm-*` props carrying uuid, rev, quality and
context so our own roundtrip is lossless. Optional language filter;
default exports every language in the memory.
*Done when:* an exported TMX imports cleanly into Trados with tags intact,
**and** re-importing it here restores context and quality. Trados
roundtrip is the acceptance test, not schema validity.

`core/tm/tmx.ts` gained `serializeTmx`/`TmxExportDoc`/`isoToTmxDate`
alongside the existing `parseTmx` — the inverse walk, in the same file,
since it's the same narrow job in the other direction: turn a `.ctm`
shape into TMX text, with nothing DB-specific in it. Several
implementation decisions the format spec's export table left open were
settled and written into `tm-format-spec.md` §8 before coding against
them, per this file's own "spec before code" rule:

- `<header srclang>` has no natural single-language value for a
  multilingual memory — exported as the `srclang="*all*"` convention
  several TMX consumers already recognise, rather than picking one
  language arbitrarily.
- `tu_attr`'s `tuid` and `note` keys are not ordinary `<prop>`s on
  export — they become `<tu tuid>` and a `<note>` child respectively,
  mirroring the special-casing `parseTmx` already does reading them the
  other way. Every other key (reserved keys like `client` included)
  becomes a plain `<prop type="{key}">`, since import's
  `mapReservedProp` already recognises the bare (no `x-` prefix) form
  on the way back in — no extra mapping needed for a lossless
  round-trip.
- `<bpt i>`/`<ept i>` reuse the `TmToken`'s own numeric `id` directly
  for TMX's `i` correlation attribute; `<ph>` gets no `i`/`x` at all,
  since import already assigns placeholder ids locally in document
  order rather than reading one back — nothing is lost by leaving it
  off.
- `tuv` has no `created_by` column (only `updated_by`), a pre-existing
  asymmetry (§2.3) — so an exported variant's `creationid` and
  `changeid` are both that one stored value. Reimporting is idempotent
  either way (`changeid` wins when both are present).
- A `tu` left with zero variants after a language filter is omitted
  from the export entirely, never written as a `<tu>` with no `<tuv>` —
  the same shape `parseTmx` already refuses on the way in.

`db/tm/export-tmx.ts`'s `exportTmx(db, options?)` mirrors
`import-tmx.ts`'s split: it is the one place `tu`/`tuv`/`tu_attr` rows
become a `TmxExportDoc` to hand `serializeTmx`, with no format
knowledge of its own. Reads only — no transaction needed. Excludes
tombstoned (`deleted = 1`) units and, per `tuv`'s own schema, only ever
sees the current revision of each variant (`tuv_history` isn't queried,
matching the spec's lossy table).

43 new tests (36 for `serializeTmx`/`isoToTmxDate` in `core`, purely
structural — building a `TmxExportDoc` by hand and asserting on the XML
and on re-parsing it; 7 for `exportTmx` in `db`, each round-tripping a
real `writeBack`/`importTmx`-populated `.ctm` through export and back
into a *fresh* file via `importTmx`, checking uuid, quality,
prev_hash/next_hash, tag structure, the multilingual `tu` reuse, the
language filter, and `tu_attr`'s three export shapes all survive).
Full gate green. Not validated against a real Trados import in this
session — that half of the "done when" acceptance test is still open,
same caveat `tm-format-spec.md`'s "no committed TM-format corpus yet"
section already flags for #18.

**#22 · ~~QA engine + tag rules~~ · DONE — `core/qa/rules.ts`
+ `db/project/qa-issues.ts` + `db/project/qa-settings.ts`**
Rule registry, per-project switches, persisted dismissals. Implements
`tag.missing`, `tag.extra`, `tag.unbalanced` — the other ten rules in
spec §6.4's table (`seg.*`, `consistency.*`, `num.*`, `punct.*`) are
backlog `#23`/`#24`, plugging into the same registry rather than a
second one.

Split the way every other core/db pair in this project is: `core/qa/
rules.ts`'s `QaCheck`s are pure — tokens in, `QaFinding[]` out, no DB —
built entirely on predicates `#4`/`#9` already proved corpus-wide
(`missingTags`/`extraTags`/`validateTagStructure`, `core/model/tags.ts`).
`db/project/qa-issues.ts`'s `runQaRules(db, segmentId)` is the only new
orchestration: load the segment, run the registry against its enabled
rules, persist via `replaceQaIssues`.

**One finding per rule per segment, not one per tag id.** `qa_issue` has
no column for "which occurrence," and the future QA panel (`#33`) filters
and jumps by rule. `tag.missing`/`tag.extra` each aggregate every
offending id into one message (`"Missing tags: 1, 2"`); `tag.unbalanced`
aggregates every structural error the same way. This also makes
dismissal-by-rule (below) mean something: dismissing "tag.missing"
dismisses the segment's tag problem, not one of several near-duplicate
rows.

**`tag.unbalanced` checks the target only, never the source.** Checking
source would be dead code — `assembleFile`'s own corpus-wide invariant
(`#9`) guarantees every source tokenises validly, so no real input could
ever fail that check. A target *can* still go bad: `setSegmentTarget`
(`#16`) writes whatever tokens it is given with no structural validation
of its own. `tag.unbalanced` is the QA-time backstop for exactly that
gap — distinct from `renderTokens`'s export-time rejection (`#10`), which
only ever sees a target after this rule has already had the chance to
flag it.

**Persisted dismissals turned out to need a real design decision, not
just a boolean column.** `replaceQaIssues` (`#16`) already existed and
is explicitly wholesale-not-diffed ("stale issues never linger") — but
naively wholesale also means a dismissal evaporates the moment the same
rule fires again, which happens on every confirm once QA runs there.
Fixed by keying the carry-forward on `rule` alone, not `message`: before
deleting a segment's old issues, note which *rules* were dismissed, then
re-apply `dismissed = true` to any fresh finding whose rule matches, even
though its message (which ids, which structural errors) may have
changed. A rule that stops firing still loses its dismissal along with
the issue itself — there was never a separate "dismissal record"
independent of a live issue to preserve. Existing callers (`#19`'s
pretranslate tagdiff insert) are unaffected: neither of `replaceQaIssues`'s
two original tests dismissed anything before rerunning, and three new
ones now lock the carry-forward behaviour down directly.

**Per-project switches are absence-based, not a seeded row per rule.**
`qa_rule_setting` (project schema migration v3) only ever holds a row for
a rule someone has explicitly turned *off*; a rule with no row is
enabled, so a rule added later is on by default for every existing
project with no row to write — the same reasoning `origin`'s missing
CHECK constraint already documents for itself in `schema.ts`, applied
to a table instead of a column. (This record once said such a rule
"needs no migration" and that `#23`/`#24` would add members to
`QA_RULES`. Neither held: the list already had all thirteen rules, and
the `rule` CHECKs on both QA tables are closed sets, so a new rule
needs the migration that widens them — `#64`.)

23 new tests (12 core, 11 db) plus one existing enumerated-tables test
updated for the new `qa_rule_setting` table. Full gate green, including
`test:gate` (nothing under `docx/` changed, run anyway).

**#23 · ~~Empty, untranslated, consistency rules~~ · DONE — `core/qa/rules.ts`
+ `db/project/qa-issues.ts` + `db/project/qa-untranslated-allowlist.ts`
(new) + `db/project/schema.ts` migration v4**

Implements the remaining four of #22's nine deferred rules:
`seg.empty`, `seg.untranslated`, `consistency.target_differs`,
`consistency.source_differs` — `num.*`/`punct.*` stay backlog #24. Plugs
into the same `QA_CHECKS` registry and `runQaRules` orchestration #22
built, not a second one.

**Design decision (spec-before-code, 2026-09-18):** `consistency.target_differs`
and `consistency.source_differs` need project-wide context — every other
segment's `source_hash`/target text, not just the one segment's own
`{source, target}` `QaCheckContext` carries today. Chosen approach: widen
`QaCheckContext` with **optional** fields rather than inventing a second,
project-scoped check shape/registry:

```ts
export interface QaCheckContext {
  readonly source: readonly AnyToken[];
  readonly target: readonly AnyToken[] | null;
  readonly status?: SegmentStatus;           // seg.empty
  readonly untranslatedAllowed?: boolean;    // seg.untranslated suppression
  readonly siblings?: {                      // consistency.*
    readonly sameSourceOtherTargets: readonly string[];
    readonly sameTargetOtherSources: readonly string[];
  };
}
```

This keeps the existing rule — "each check only destructures what it uses,
existing checks never have to widen their own signature" — true at the
per-check level: `tag.*` checks are untouched, and a check that needs
project context just returns no findings when its field is `undefined`
(e.g. a unit test building a bare `{source, target}` context). A second
registry was rejected: it would fork `runQaChecks`/`QA_CHECKS` into two
call sites for what is still "one finding per rule per segment" against
the same `qa_issue` table, for no isolation benefit — nothing about
`consistency.*` needs a different persistence shape, only richer input.

`db/project/qa-issues.ts` computed `siblings` per call with two plain
queries against `segment` (one by `source_hash`, one full scan comparing
rendered target plain text — there is no target-text index) and decoded
tokens to plain text in JS. That was O(n) per segment, run fresh on
every `runQaRules` call; acceptable at v1's single-translator project
scale, same "wholesale, not diffed" simplicity `replaceQaIssues` already
established. The plan, if a project-wide QA sweep over many thousand
segments made it the bottleneck, was to build the index once (map by
`source_hash` and by target text) and reuse it across all segments in
that sweep, rather than adding a project-scoped registry. #29 built it,
and a single save needed it first: rerunning QA over a segment's 500
repetitions took 7 s. `readTranslated` reads the project once per pass,
`runQaRulesFor` checks any set of segments against it (the editor's
rerun and `cat-tool qa`'s sweep alike), and `runQaRules` is that call
for one segment.

**`seg.empty` does not use `SEGMENT_STATUSES`' array order as "≥
translated"**, despite the table's wording. `locked` sorts after
`confirmed` in `SEGMENT_STATUSES` but *means* "not editable — untranslatable
content, or locked by the user" (`model/segment.ts`): a locked segment is
deliberately allowed an empty target. `checkSegEmpty` fires only for
`status === 'translated' || status === 'confirmed'`, an explicit set, not
an ordinal comparison — reading the table literally would make every
locked-and-empty segment (the common untranslatable-content case) a false
positive on every project.

**Per-project allow-list for `seg.untranslated` is keyed by `source_hash`,
not by segment id**, in a new table `qa_untranslated_allowlist
(source_hash TEXT PRIMARY KEY, added_at TEXT NOT NULL)` — project schema
migration v4. Reasoning: the content this suppresses (a brand name, a
code snippet, a segment that is legitimately identical in both languages)
recurs verbatim across a document, and `source_hash` is already the
column that means "this exact normalised source," shared with TM
matching (`tm-format-spec.md` §4) and `pretranslate.ts`'s donor lookup —
allow-listing by segment id would need re-allow-listing every new
occurrence of the same source by hand. This is *presence*-based, the
opposite of `qa_rule_setting`'s absence-based default: a row means
"suppressed," no row means the rule runs normally, since an allow-list
with nothing in it must suppress nothing.

`checkTagExtra`'s existing test fixture (`source: [text('a')], target:
[open(1), text('a'), close(1)]`) needed its target text changed to `'b'`
— once `seg.untranslated` runs alongside `tag.extra` in the same
`runQaChecks(ctx, ALL_RULES)` call, a target that is source-plus-a-tag
is *also* untranslated (same underlying text), which the pre-#23 test
had no way to fire since the rule didn't exist yet. `db/project/qa-
issues.test.ts`'s `breakTargetTags` fixture got the same fix, appending
a differing text token before its tag-breaking one, for the same reason.
Neither is a behaviour change — both fixtures now isolate the tag
findings they were written to test, the same way `checkTagUnbalanced`'s
tests already isolate structural breaks from missing/extra tags.

31 new tests (23 core — four checks plus `runQaChecks` interactions — 8
db: two module tests for `qa-untranslated-allowlist.ts`'s four functions,
plus new `runQaRules` cases for `seg.empty`/locked-suppression,
`seg.untranslated`/allow-list-suppression, and both consistency rules
via directly-inserted sibling segment rows), plus the schema's
enumerated-tables test updated for `qa_untranslated_allowlist`. Full
gate green (656 tests + 73-test `test:gate`, nothing under `docx/`
changed, run anyway).

**#24 · ~~Number and punctuation rules~~ · DONE — `core/qa/rules.ts`
+ `core/qa/numbers.ts` (new) + `core/qa/locale.ts` (new)**

The last six of spec §6.4's rules — `num.missing`, `num.altered`,
`punct.terminal`, `punct.brackets`, `punct.inverted`, `punct.spacing` —
into the same `QA_CHECKS` registry #22 built. Every `QaRule` now has a
check. `QaCheckContext` gained `srcLang`/`tgtLang`, read from the
`project` row in `db/project/qa-issues.ts`'s `runQaRules`; the
locale-aware rules report nothing without them rather than guess.
The decisions themselves are written into `v1-spec.md` §6.4 ("How the
`num.*` and `punct.*` rows are read"), spec-before-code; the short form:
a numeral is matched by surface, then value under each side's *own*
locale, then digits (that last one is `num.altered`), then a
non-consuming components pass before it is `num.missing`; `punct.*`
compares the target's imbalance to the source's rather than judging the
target alone; spacing is a per-target-locale profile with `fr`, `fr-CA`
and `fr-CH` all different.

**The "done when" fixture found a real false positive before it ever
shipped.** Seven EN sentences each with a locale-correct FR, DE and ES
rendering (amounts, percentages, section numbers, dates and times,
quotes, a URL) run against all six rules and must produce nothing. The
first run failed on ES: `https://example.com/?id=42` fired
`punct.inverted` — a `?` with no `¿`. Fixed by counting only runs in
sentence position (followed by whitespace, a closing mark or the end),
the same test `punct.spacing` already used for `10:30` and `http://`.
That is the fixture doing what #23's record asked of it: the wrong
inputs to check are exactly the ones a hand-written unit test never
thinks of.

**Dates were the false positive that design review caught, not the
test.** English `03/12/2025` scans as three numerals; German
`12.03.2025` scans as one, and under German conventions it is not a
number at all (`03` is not a thousands group). Without the components
pass every date in a DE/ES/FR target would have been three `num.missing`
errors — on the most common numeric content in a contract. Two things
recorded as deliberately *not* fixed, so nobody re-litigates them
quietly: a number written in words (`3` → `trois`) and a 12/24-hour time
change both read as `num.missing`; a test documents each.

**The `\uXXXX` rule bit again, the way #39's note said it would — and
the check that catches it is a one-liner worth keeping.** Every escape
in the new sources arrived on disk as the real glyph: U+202F written as
an actual narrow no-break space, `\u00D7` as a bare `×`, curly quotes as
curly quotes. The tests still passed — which is precisely why the rule
exists, since nothing would have told anyone when an editor later folded
them. Caught by listing every non-ASCII byte outside comment lines
(`grep -nP '[^\x00-\x7F]'` on each new file) before the first run,
then re-escaping. Do that on any file that mentions NBSP, thin space or
quotes, whatever wrote it.

103 new tests (core: `numbers.test.ts` for extraction, per-locale
`canonicalValue` and the four matching passes; `rules.test.ts` per rule
plus the 21-case zero-issue fixture, `es-MX` and `de-CH`; db: the
language-pair plumbing and an EN→FR number round trip through
`runQaRules`). Full gate green: 759 tests, 73-test `test:gate` (nothing
under `docx/` changed, run anyway).

**Three follow-ups from the `.ctm` scale benchmark** (`pnpm bench:tm`,
`db/tm/bench/`; results in `tm-format-spec.md` §11, 2026-09-23). The
format held at 5M synthetic units, and the one real memory measured
(86k units, en→es, §11.4) matched the synthetic shapes. What didn't
hold was code that reads or writes the format. It wasn't caught
earlier because every unit test has a dozen rows (CLAUDE.md's
function-around-an-indexed-column gotcha).

**#18c · ~~Streaming TMX import with bounded memory~~ · DONE —
`TmxStreamParser` in `core/tm/tmx.ts`; `importTmxFile`/`listTmImports`
in `db/tm/import-tmx.ts`; `.ctm` format version 2 (`tm_import`)**
`importTmx(db, xml: string)` needed the whole document as one string
and the whole parse tree: 4.1 GiB RSS at 1M units, and a 5M-unit TMX
could not be read at all (V8 caps a string at 2^29 characters). Now
`TmxStreamParser` takes the document in chunks and returns each `<tu>`
as its closing tag arrives. `importTmxFile` reads the file 1 MiB at a
time and commits every 10,000 units. In a process capped at a 2 GB
heap, the 5M-unit file (1,975 MiB) imported with a 288 MiB peak RSS,
and 1M peaked at 243 MiB. Memory no longer grows with the file. Time
did: 12–17% slower than one transaction or 50k slices, from the extra
commits, and untuned (tm-format-spec.md §11.2 has the table).
`parseTmx` is now one push into the stream parser, so there is one
TMX reader, not two, and `add-tm` streams.

**§12.4's question, answered: an import may be incomplete; a merge may
not.** §7's all-or-nothing protects a merge, whose half-applied state
would be inconsistent. An import only appends, and every batch ends on
a unit boundary, so an interrupted one leaves a *prefix*: whole units,
consistent, just not all of them. The danger is not knowing that, so
`.ctm` gained a `tm_import` table (schema v2, through the shared
runner; a v1 file upgrades with a backup on open). An unfinished run
has `finished_at IS NULL` and `units_done` says how far it got. That
count is also the resume point. Resuming re-parses and skips that many
units, which is independent of encoding and chunking, where a byte
offset would not be. A resume against a file of a different size is
refused. One transaction would also have held the write lock for 38
minutes, grown the WAL by a whole memory's worth of disk, and lost
everything on a crash. `importTmx(db, xml)` stays the single-batch,
all-or-nothing case. `.sdltm` import is still one transaction.
`add-tm` keeps an interrupted memory, says so, and running the same
command again resumes it. The CLI test checks both halves with a
20,000-unit file.

**Three things only the streaming reader forced into the open:**
- *A parse error in a chunk loses that chunk's earlier units.* Nothing
  is lost for good: they were never committed, and a resume re-reads
  them. But the first test of it, with one small file arriving as a
  single chunk, expected two committed units and found none. The test
  now uses 64-byte chunks, as a real file would arrive.
- *`<body>` may hold `<tu>` and comments, nothing else.* The tree
  parser silently skipped any other element there. A streaming reader
  cannot skip an element it does not know without parsing it, and a
  silently skipped element could be a lost unit, so it is a `TmxError`
  now.
- *Every per-occurrence warning had to become a tally*, the CLAUDE.md
  gotcha again, at a scale where it is a memory bug and not just a
  noisy report. A bad `xml:lang` was one string per variant, and a
  reused uuid one per unit. Held until the end of a 5M-unit import,
  that is tens of millions of strings. Both now report once per cause,
  with a count.

The resume guard catches a changed size, never changed content of the
same size. That trade is recorded in §2.9. Hashing the file first
would cost another full read before every import. The test suite
found the guard's value on its own: the CLI test's "fixed" file was
first written one byte short, and the guard refused it.

**#19a · ~~Make exact lookup seek the `(lang, hash)` index~~ · DONE —
`db/lang-match.ts` (`matchingLangs`), used by `db/tm/retrieve.ts` and
`db/glossary/terms.ts`**
`retrievePair`'s `primary_subtag(s.lang) = …` scanned all of `tuv` on
every lookup: 1.7 s at 1M units, 214 ms on the real 86k memory. Both it
and `findRendering` now match `lang IN (…)` over the stored tags whose
primary subtag matches, and both plans are `SEARCH`: 0.16 ms p50 /
0.33 ms p99 at 1M in `pnpm bench:tm --sizes 1000000`
(tm-format-spec.md §11.2 has the note). `ensurePrimarySubtagFn` moved
into the same module — it was a TM function the glossary reached into.

**The rewrite that was measured was not the one that shipped, on
purpose.** The bench's candidate read the language list from
`tm.langs` and ran in 0.03 ms. But `tm.langs` is a projection the write
paths maintain, and #20a is about to rework how. A lookup that trusted
it would silently return nothing for any language a stale projection
left out, and no test of the lookup would notice, since every one
inserts rows directly. So `matchingLangs` reads the distinct tags off
the index itself with a recursive loose index scan (one seek per
language). It costs about 0.13 ms more and can't disagree with the
table. A test sets `tm.langs`/`glossary.langs` to `[]` and still finds
the match. The bench keeps the `tm.langs` column for comparison.

**The plan is the only thing a dozen-row test can see**, so it is now
under test. `query-plan.fixture.ts` records every statement a
repository call runs with its bound parameters and returns
`EXPLAIN QUERY PLAN` for each. Tests assert the `(lang, hash)` seek
(own file and `ATTACH`ed), the `(lang, plain)` seek, and no `SCAN` of
any table or alias; both fail against the old query. SQLite picks
`tuv_ctx` over `tuv_lookup` without statistics, since both lead with
`(lang, hash)`, so the assertion accepts either.

**#20a · ~~Stop `refreshLangs` scanning `tuv` on every confirm~~ · DONE —
`distinctLangs` in `db/lang-match.ts`, used by `db/tm/write.ts`'s
`refreshLangs`**
`writeBack` recomputed `tm.langs` with `SELECT DISTINCT lang FROM tuv`
on every confirm, which read the whole `tuv_lookup` index: 247 ms at 1M
units, 1.3 s at 5M. `tm.langs` is still a projection recomputed from
`tuv` on every write (§2.1). Only the read changed: it is now the same
loose index scan #19a built for lookups, factored out of
`matchingLangs` as `distinctLangs`, one seek per language. In
`pnpm bench:tm --sizes 1000000`, `writeBack` went from 247 ms to 1.1 ms
p50 and from 314 ms to 25 ms p99. The importers call `refreshLangs`
too, so they get the same saving once per import.

**The p99 is not zero, and it isn't this.** 25 ms at p99 against 1.1 ms
at p50 is a tail, but the new plan reads `tuv` by `SEARCH` only, and a
test pins that (it fails on the old query's
`SCAN tuv USING COVERING INDEX tuv_lookup`). The tail wasn't profiled.
A WAL checkpoint landing on a confirm is the likeliest cause, and that
is a question for the editor's autosave (#31), not for `refreshLangs`.

Two more `refreshLangs` tests pin the ordering contract. The projection
equals `SELECT DISTINCT lang … ORDER BY lang` exactly, including
case-distinct tags (`EN` sorts before `de` under binary collation),
and an empty memory writes `[]`.

---

## Epic 5 — CLI *(the harness that proves it all)*

**#25 · ~~CLI: project + import + pretranslate + export~~ · DONE —
`@cat-tool/cli` (`packages/cli`) + `core/project/export.ts` +
`db/project/export.ts`**
`init`, `add-file`, `add-tm`, `pretranslate`, `qa`, `export`; design in
`v1-spec.md` §2.4, the export fold rule in §3.4. A full job runs
headless with no UI in the loop — `cli.test.ts` drives one through
`runCli` (init → add-file → add-tm from a TMX → add-tm creating the
write target → pretranslate → qa → export) against a real fixture,
without spawning a process, and the built binary was smoke-run the
same way by hand.

**The gap the "harness that proves it all" was meant to find: nothing
anywhere could turn a project file back into a DOCX.** `exportDocx`
(#8) took replacements keyed by part and region; `assembleFile` (#16)
cut regions into sentence-level segments; no code produced the one
from the other. `core/project/export.ts` (`foldSegments`,
`exportProjectFile`) is that step — the mirror of `assembleFile`, in
the same `project/` layer for the same reason (it needs `segment/`'s
fold and `docx/`'s render, and neither may import the other in that
direction). The rule it settles, now in §3.4: a paragraph none of whose
segments has a target is *not rendered at all* — its original region
XML is spliced back by `renderSkeleton`'s default; otherwise every
segment contributes its target (whatever its status) or its source
over its own format table, folded in `para_ord` order with
`mergeSegments(a, b, { separator: ' ' })` — the fold `edit.test.ts`
already proved over the corpus — and rendered with `renderTokens`. The
first half is what makes an untranslated project export reproduce the
source part for part through the database; checked on three fixtures
including `footnotes-manuscript` and `fields-textboxes` (a nested text
box survives because the drawing is a `ph` whose XML still carries the
child's marker). The separator only fires where neither side brings
boundary whitespace, which is exactly the asymmetry between the two
kinds of piece: a source piece after the first carries the
inter-sentence space the segmenter left on it, a target never does.

`toDocPart` had to gain an inverse — a stored `'header3'` has to find
`word/header3.xml`'s skeleton again — so both directions moved out of
`assemble.ts` into `core/project/parts.ts`, one definition of the
mapping rather than a table and its mirror image drifting apart.

Smaller things the harness settled:
- **Whole-file SHA differs while every part is byte-identical.** The
  zip container is rewritten on export, as it is in the gate itself;
  the gate's per-part comparison is the contract, and the CLI test
  compares the same way. Don't "fix" this by trying to reproduce the
  container.
- **`qa`'s exit status is `isBlocking`** (`core/model/qa.ts`, severity
  `error` and not dismissed) — existed since #4, unused until now.
  That is what lets a script chain `pretranslate`, `qa`, `export` and
  stop where a translator would.
- **`add-tm` takes `.ctm`, `.tmx` or `.sdltm`**, creating an empty
  `.ctm` for a path that doesn't exist yet (the natural way to get a
  write target for a new job) and importing the other two into a
  sibling `.ctm` it refuses to overwrite. A failed import removes the
  half-made `.ctm` again, or the retry would be refused as "already
  exists". Priority defaults to after every memory already attached, so
  `add-tm` order is consultation order. Paths are stored absolute:
  pre-translate re-attaches by them from wherever it later runs.
- **Every command but `init` opens the project through a guard**:
  `openProjectDb` happily creates an empty database at a mistyped path,
  which is the wrong answer to `cat-tool qa projcet.catdb`.
- **No CLI framework** — `node:util`'s `parseArgs`, strict, unknown
  options refused. Six subcommands did not justify the first
  non-workspace dependency outside `fflate` and `better-sqlite3`.
- **Not `confirm`.** Confirming is the translator's act on a segment
  they have read — the editor's (§7). A CLI that confirmed everything
  pre-translate produced would write unreviewed targets into the
  memory, exactly what §6.2's write-back is not for.

Noticed in passing, not fixed here: issue #2 (backlog #13a) says
`rulesFor('ko')` and `rulesFor('vi')` throw, but `LANGUAGE_RULES` has
had `ko` and `vi` entries for a while — the "unsupported language"
test here had to use `ja` to find a language `rulesFor` still refuses.
The card's "done when" may already be partly met; worth checking
before it is picked up.

29 new tests (7 `parts`, 8 `export` in `core`; 3 `exportFile` in `db`;
11 through `runCli`). Full gate green, including the roundtrip gate.

**#26 · ~~Golden end-to-end test~~ · DONE — `cli/golden.test.ts` +
`fixtures/golden/`, its own CI job (`pnpm test:golden`)**
Real DOCX + memory → pre-translate → review → export, against a
committed transcript. `prose-short.docx` (the corpus's plain-prose
baseline, with Word's real run fragmentation: nearly every sentence
inside a pair of invisible run tags, one carrying ten) and a
Trados-shaped TMX of its own sentences in German go through every CLI
command in script order; everything the job prints — stdout, stderr,
exit codes — plus the text of every segment of the delivered document
is compared to `prose-short.en-de.expected.txt` byte for byte, and
every part the job did not translate is asserted byte-identical to the
source. Design in `v1-spec.md` §2.4; what each unit of the memory is
there to exercise is in `fixtures/golden/README.md`.

**A golden file, not a list of `expect`s, on purpose.** The gate (#8)
asks one question with one answer. This job's answer is a page of
output, and the interesting regressions are the ones nobody thought to
assert on — a summary count shifting, a warning appearing, a paragraph
folding differently. A transcript catches all of them and turns each
into a diff to read; `UPDATE_GOLDEN=1 pnpm test:golden` regenerates
it, and the diff is the review. Paths are normalised (`<job>`,
`<repo>`, `/`) so the file is the same on every OS. Excluded from
`pnpm test` like the gate, with the same positional-filter script
shape and its own CI job (Linux only — the check matrix already runs
the CLI's own suite on three platforms, and the comparison has no
platform-specific half).

**The review step is the half the CLI deliberately lacks.** Pre-translate
leaves two things for a human here, and both are done through the
repository, not a command: the tag-diff draft gets its tag reapplied
and is confirmed (`confirmSegment`, which writes it into the job's
write-target `.ctm` — asserted, one unit), and one false positive is
dismissed. `qa` then exits 0, with the dismissed finding still listed
as `(dismissed)` — the first end-to-end proof that #22's dismissal
carry-forward holds through a real rerun.

What the first run found:
- **`punct.terminal` did not know German closes a quote with `“`.** The
  trailing-after-terminal class had `”` `’` `»` `›` — the marks that
  close in English and French — so the most tag-dense sentence in the
  file, ending `neu.“`, was reported as having no full stop. Fixed by
  listing every quote mark that closes somewhere (`“` `‘` `«` `‹` too;
  in English they open, and an opener never legitimately trails a
  sentence, so nothing is lost), with the rule's tests extended and
  §6.4 saying so.
- **`(Revelation 21:5)` → `(Offenbarung 21,5)` is `num.missing`**, an
  error. German writes chapter and verse with a comma, and `21,5`
  reads as one decimal number under the `de` format, so its groups
  never enter the components pool — §6.4 reserves that for numerals a
  locale *cannot* read as one number. A real convention hitting a
  deliberate rule; not changed here, since widening the pool to every
  target numeral's groups is a §6.4 decision to make on purpose, not a
  side effect of a test. Kept in the fixture as the dismissal case,
  which is what the product offers for exactly this. Worth a card if it
  recurs on real jobs.
- **A Trados TMX's tags carry no kind hint**, so a unit taken verbatim
  from a Studio export can never place its tags here — every one is a
  tag-diff draft. Expected from #15c's design (`kind` is the only thing
  that survives a move between documents), now visible end to end;
  the fixture keeps one such unit for that path.
- **The transcript's double-space warnings are true positives**: the
  source document has them, the memory kept them, and `punct.spacing`
  judges the target on the target locale's terms alone (§6.4).

Not a real TMX. The German is a hand translation and the Trados shape
is modelled, so this does not close `CLAUDE.md`'s "no committed TM
corpus" gap — #13a still holds the real material that should. The
`fixtures/golden/` README says so in as many words.

1 golden test, 2 more `punct.terminal` cases. Full gate green, roundtrip
gate green, golden green.

---

## Epic 6 — Editor *(gated on #8)*

**Re-scoped 2026-08-30 (v1-spec.md §2 pivot): web service, not Electron.**
#27 becomes the API server; #28–#35 are unchanged, since they describe the
React UI itself, not the shell around it.

**#27 · ~~API server + auth + accounts~~ · DONE — `@cat-tool/server`
(`packages/server`) + `db/platform/accounts.ts` + `core/auth/credentials.ts`**
Fastify, one process: `platform.sqlite` (accounts and sessions) and the
storage volume, `core` and `db` in-process, JSON out. A bearer-session
login gate in front of every `/api/` route but login; projects created,
listed and read, a DOCX imported through `assembleFile` + `insertFile`,
a file's segments served — the surface #28's grid needs first. Routes
and decisions in `v1-spec.md` §2.5; `account_session` in §4.1a.

**The storage root is resolved per session before any path is touched
— by construction.** The card's sentence could have been a check on
every route; it is instead a property of `server/src/storage.ts`: every
path is built from the account's `storage_root` (`u/` + 96 random bits,
minted by `createAccount`, never chosen by a caller) and a project slug
validated against `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`, and no
function accepts a path from a request. `../escape`, `a/b`, `dots.catdb`
are 400 before any `join` runs; two accounts may use one project name
and get two files under two roots; a project the account does not have
is 404 whoever else has one by that name. The test that matters asserts
nothing landed outside the root.

**The login is the portal's, not a second one.** `account_session` is
`admin_session` with the account's foreign key, and the four functions
behind both (`hashPassword`/`verifyPassword`, scrypt with a salt per
password; `generateSessionToken`/`hashSessionToken`, 256 random bits
stored as SHA-256; a 30-day TTL) moved from `portal-core` into
`core/auth/credentials.ts`. The alternatives were a second copy — the
drift the single-definition invariant exists to prevent — or the CAT
server depending on the portal product for a hash function, the wrong
direction. `portal-core` re-exports them, so nothing in the portal
changed but an import; `db/portal/admin.ts` and `db/platform/accounts.ts`
are the two stores of the one definition.

Smaller things the server settled:
- **A project is a slug that is also its file's basename**; `title` is
  the human name in the identity row. One `.catdb` per project, opened
  per request and closed after it — a connection cache is a later
  problem with a measurable cause.
- **`countSegments`** is the one thing `db` lacked: a file listing must
  not load every segment's tokens to count them. The route rule from
  the CLI (one repository call, HTTP around it) held everywhere else.
- **One account, seeded by `create-account`, not an endpoint** — the
  portal's `create-admin` reasoning; a second run with another email
  is a second account, additive, as §4.1a promised.
- **Fastify's `decorateRequest` refuses `null` for a non-nullable
  declared type** — `account` is declared `Account | null` and handlers
  read it through `owner(req)`, which is the one place the "behind the
  gate" assumption is written down.
- **Tests need no port.** `app.inject` with a WHATWG `FormData` as the
  multipart payload; `logger: false` keeps the run readable. The
  multipart plugin's own answer to a JSON body on the upload route is
  406, not 400 — asserted as such rather than papered over.
- **The smoke run paid for itself in one command.** `pnpm run
  create-account -- <email> <password>` arrives in the script as
  `['--', email, password]` — pnpm forwards the separator — and the
  first account this server ever made had the email `--`. The script
  now drops a leading `--` and refuses an email without an `@`; the
  gotcha is in `CLAUDE.md`. `portal-server`'s `create-admin` is
  documented with the same invocation and reads its arguments the same
  way — noticed, not fixed here (its area, its card).

Not here: `@cat-tool/web`. It starts with #28, where there is a grid to
show; a login page with nothing behind it would be scaffolding. Also not
here: pre-translate, QA, export and TM routes — #32's management UI is
where they get a caller, and each is one repository call away.

18 new tests (5 accounts, 2 config, 11 through `inject`; the 7 credential
tests moved with their module). Full gate green; the server smoke-run as
a real process with `create-account` then `start`.

**#28 · ~~Virtualised segment grid~~ · DONE — `@cat-tool/web`
(`packages/web`) + `GET …/files/:id/qa-issues` + `db`'s
`listFileQaIssues`/`listFileSummaries`**
The SPA starts here, as #27 said it would: Vite + React, a login, a
project/file picker that opens and nothing else (#32 manages), and the
grid — source left, target right, a gutter of position, status, origin
and QA mark, rows virtualised with measured variable heights
(`@tanstack/react-virtual`). Read-only; the editable target is #29.
Decisions in `v1-spec.md` §7.1.

**The card's bar was met on a 10,800-segment file, and meeting it was
two server fixes, not a frontend one.** The smoke run (a real server,
the whole fixture corpus plus a synthetic 10,800-segment DOCX, seeded
targets and QA, Chromium through Playwright) first painted in 2.6 s.
Resource timing put nearly all of it on the server:
- **`qa_issue` had no index on `segment_id`.** The file-wide QA read was
  a nested loop — for each of the file's segments, scan every issue —
  875 ms at 10,800 segments and 2,176 issues; 7 ms with the index
  (project schema v6, `qa_issue_segment`). The same scan sat under every
  per-segment read since backlog #16: `replaceQaIssues` on each confirm
  and `listQaIssues(db, id)`. Invisible at unit-test scale, like
  `retrievePair`'s (the `EXPLAIN QUERY PLAN` gotcha in `CLAUDE.md`), and
  now pinned by a plan test the same way.
- **`listFiles` decodes every file's original DOCX and skeleton**, and
  the project route called it to print names — a 23-file project took
  749 ms to list. `getFile`, used as a 404 check in front of the
  segments route, read one blob for nothing. `listFileSummaries` /
  `getFileSummary` read `id`, `rel_path`, `imported_at` and a per-file
  count, and a test asserts their SQL never names a blob column. Now
  under 0.1 s; `listFiles` stays what export uses.

After both, the built bundle first paints the 10,800-segment grid in
~0.8 s, of which 0.45 s is the 11 MB segments response. Wheel scrolling
holds a 15 ms median frame (p95 20 ms, headless software rendering) with
23–35 rows in the DOM at any moment; jumping a whole screen per frame
from top to bottom, the worst case, stays under 46 ms.

Smaller things settled:
- **`core` is a type-only dependency of the SPA, enforced by lint**
  (`@typescript-eslint/no-restricted-imports` with `allowTypeImports`).
  `core`'s index reaches `node:crypto` and the DOCX filter; the gutter's
  tables are `Record`s keyed by `core`'s unions instead, so a new status
  fails the web typecheck rather than rendering blank. The bundle was
  checked for `core` code: none.
- **An origin the gutter does not know is shown verbatim**
  (`tm_fuzzy_85` renders as itself, not as nothing) — origin is a
  widened string on purpose (§4.3).
- **Stripes go by segment index, not `:nth-child`.** The first rendered
  row's DOM position changes parity as the window scrolls, so
  `nth-child` stripes flicker; caught in the smoke run's screenshots.
- **`eslint-plugin-react-hooks` v7 flagged the first `useLoad`** for
  resetting state inside its effect (a cascading render per load). The
  result is tagged with the load it answers instead, so a stale one
  reads as loading without a second render.
- **`pnpm test` had been running the golden test all along.** Its
  exclude was `**/*.golden.test.ts`; the file is `golden.test.ts`, so
  the glob matched nothing and the end-to-end job ran inside the
  parallel unit suite under vitest's 5 s default. It passed on `main`
  by margin only, and this PR's Windows run went over. The exclude is
  now `**/golden.test.ts`, which is what `CLAUDE.md` always said it
  was. An exclude that matches nothing looks exactly like one that
  works; `vitest list` with the script's flags is how to check one.
- **The 11 MB segments payload is a known cost, not fixed here.** 35 %
  of it is each segment's format table, raw XML the grid then read only
  `kind` and `visible` from. Worth a slimmer projection when a real
  file makes it matter. #29 has since settled what the SPA reads, and
  it is more: chip titles, full tags and look-alike pairs are all
  `describeFormat` (`web/tag-label.ts`) over each entry's `placement`
  and `open`, so a slimmer projection has to carry that description,
  not drop it.

Not here: the editable target and tag insertion (#29), keyboard (#30),
autosave (#31), serving the built SPA from the server (#36's container),
dark mode (#35 — colours are already CSS tokens for it).

**#29 · ~~Tag-aware target editor~~ · DONE — `web/TargetEditor.tsx`,
`web/target-doc.ts` + `web/tags.ts` + `web/save-queue.ts`,
`core/model/hidden-tags.ts`, `db/project/edit-target.ts`**
Clicking a target opens it in a ProseMirror editor: text and atomic tag
chips, `Ctrl+,` to place the next unplaced tag, `Ctrl+Shift+,` for the
tag list, a grid-wide "show full tags" toggle, hidden tags never shown.
Decisions in `v1-spec.md` §7.2. The design went to four independent
reviews before most of the code was written, and most of what is below
is what they found.

**Hidden tags turned out to be the whole card.** "Carried
automatically" had no mechanism: a typed target has none of the
source's hidden tags, and they are not noise — a hidden run carries the
paragraph's font and size, a hidden placeholder can be an anchored
drawing, a bookmark a TOC points at, a tracked deletion. The editor
could not place them (it does not show them), so the server does, by one
rule: `carryHiddenTags`, applied in `setSegmentTarget`, the one write
every writer goes through. Putting it only in the HTTP route was the
first draft; a review showed pre-translate's tag-diff fallback stored
text with *no* hidden tags at all — since #19, every tag-mismatched
match had been exporting without the paragraph's font, bookmarks,
drawings or tracked deletions. The rule is per container, dominant
formatting plus verbatim minorities; retyping the corpus leaves 45 of
270,571 non-space characters looking different from the source
(pinned in `project/carry.test.ts`). A copy of the source keeps the
source's own hidden tags exactly.

**Five bugs this found in code that already existed:**
- **The renderer nested runs.** A carried target puts a visible bold run
  inside the hidden run carrying the font; `renderTokens` emitted `w:r`
  inside `w:r` — given a text-only target carried by the final rule,
  302 of the corpus's 2,602 unlocked segments would have exported files
  Word refuses, with nothing to catch it. It now renders
  every structurally valid stream to valid OOXML (innermost run wins,
  lazy runs, paragraph-level elements close the run), byte-identical to
  before on all 4,545 tokenizer-shaped corpus streams.
- **The TM remap matched tags by kind only.** `other` is both a hidden
  run and a spell-check marker, so a unit that put the marker first gave
  it the run's id, and the run's `<w:r>` rendered with no close — 61
  corpus segments, each retyped and propagated onto itself, came out
  corrupt, marked `tm_exact`, no QA finding. Remap is now keyed by kind
  *and* role; the renderer and `parseTokens` refuse a tag in a role its
  format does not fit. The final review found the same remap wrong one
  level up: the carrying rule puts the dominant font run first, and a
  memory that learned that order gave a visible `other` run's id to the
  hidden one — a whole sentence exported red, as a clean `tm_exact`. A
  memory now holds no hidden tags (`toTmTokens`), a match is mapped onto
  the visible ones (another tool's unit that holds hidden tags onto all,
  keeping the visible), and `carry.test.ts` sends every corpus segment
  through a memory and back.
- **A mismatch in hidden tags only was a tag-diff draft** with a
  `tag.missing` warning naming tags nobody could see: 1,296 of the
  corpus's 1,961 tagged segments have no visible tag at all. Such a
  source now takes the match's text as an exact match, its hidden tags
  carried. The golden memory's Trados-style unit was exactly this case;
  it now matches, and a second kind-less unit on the heading (a visible
  style tag) keeps the tag-diff → reapply → confirm → audit trail the
  transcript exists to show (`fixtures/golden/README.md`).
- **Text XML cannot carry reached export.** A pasted vertical tab
  (PowerPoint's soft break) went through `parseTokens` and the renderer
  into a part no parser opens. Refused at both now (`xmlIllegalChar`),
  and the editor turns it into a space on paste. A memory holds them
  too (`&#xB;` decodes to one), and pre-translate stored it unchecked —
  the whole file's export failing, every save of that segment a 400:
  `placeMatch` now makes a match's text legal (`xmlLegalText`, the one
  definition the editor's paste uses too).
- **Which placeholders are hidden had to be right.** Trailing is only
  safe for what shows nothing, and `w:fldSimple`, `w:cr` and equations
  had been hidden by omission from the tokenizer's visible list — "Page
  1 of 3" would have delivered as "Seite von 13", marked `tm_exact`.
  They are visible now (§3.2 always listed fields), with everything else
  the run and paragraph content models allow that shows content; none
  is in the corpus, which is how it went unseen. A second review found
  one more: a tracked move's text (`w:moveTo`), hidden whole and so
  trailed untranslated, is walked like an insertion now.

**What an edit means is `db`'s, not the client's.** The first draft had
the SPA decide status and origin and whether anything changed, and the
route carry hidden tags. `editSegmentTarget` does all of it in one
transaction: no visible change is no write (a TM match clicked through
keeps its origin — the client's token comparison would have wiped it,
since a stored target's text can be split where the editor's is not); a
visible target is `translated` with origin `null`; an emptied one is
`null`/`new`, never an empty translation — nor one of spaces, the same
test confirm uses (`isBlankTarget`) — which export delivers as a
missing sentence, and confirm would have written to the TM (it now
refuses); a write over a newer version is a 409; a structure export
would refuse is a 400 now rather than a 500 for the whole file at
delivery; and QA reruns for every segment whose consistency findings the
edit can move — same source, or a target reading as the old or new one
— so the gutter follows the edit. That pass reads the project once, not
once per segment: one save of a segment with 500 repetitions in a
10,000-segment project took 7 s, and takes 0.15 s. `cat-tool qa` sweeps
the same way (`runQaRulesFor`). The PUT body is `{targetTokens,
baseUpdatedAt}`; a `status` or `origin` in it is refused.

**Smaller things settled:**
- **ProseMirror, not a hand-rolled contentEditable.** Composition (dead
  keys for Spanish accents on a Mac), the caret beside an atom,
  spellcheck, paste and undo are where hand-rolled editors break; its
  state layer runs in node, so every tag rule has a node test. Bundle 81
  → 152 KB gzipped.
- **Look-alike pairs are placed as one** (`pairGroups`). Word splits runs
  on invisible changes and the tokenizer keeps each run's pair, so one
  bold phrase arrived as 31 bold pairs, each unplaced one a blocking
  `tag.missing` — 251 corpus segments have such runs. One chip pair
  `‹1–31`, saved as the first around the text and the rest empty. The
  final review found a TM match holding a group's pairs apart: moving
  the first pair then saved a member twice, a 400 the row could never
  retry. A member placed apart is now a tag of its own (`tagChoices`),
  and nothing re-places what the document already holds; a first pair
  carrying only some members saves and loads as exactly that
  (`collapseGroups`), where a second review found the reload turned
  them into empty chips the next edit dropped.
- **Formatting never nests in formatting.** A run tag is a whole `w:rPr`,
  so bold placed around italic exports as italic alone. The editor
  refuses it (and a link in a link) with a note, rather than let a
  translator's formatting vanish silently.
- **Chips are not selectable**: a selected chip hides the caret and the
  next letter replaces it. Deleting one takes its partner, with a note
  and a one-step undo.
- **Cut and paste moves a tag** (this segment's own clipboard keeps its
  chips, less those still placed); anything else pastes as one line of
  text. Drop is refused. The final review found three ways through:
  a cut starting on a word lost its tags (ProseMirror marks a copy as
  its own only when it starts with an element — every copy is now
  wrapped in one naming its segment); a pasted pair skipped the nesting
  rule (checked now, the inner pair dropped); and a copy from another
  segment's editor brought that segment's ids, which can name a
  different tag here (it pastes as words now). A second review found
  two more: a paste over one chip of a pair left its partner to pair
  with the pasted copy's chip, around other tags (the paste now removes
  the selection and its orphans first, `pasteOwn`); and segment ids
  restart at 1 in every project, so a copy is keyed by project too.
- **Save when the editor leaves the segment, and on `pagehide`** with a
  `keepalive` request; sign-out waits for it. One write per segment in
  flight, each with the version the last answer returned. The final
  review found that rule's three edges: the `pagehide` write, sent
  while the segment's own write was in flight, carried the version that
  write was about to replace — a certain 409 on a closing page — and
  now goes without one; an earlier write's slow answer showed older
  text on the row, to be edited on top of, and now updates only
  version, status and issues; and a failed write was never retried,
  since reopening the row found nothing changed — leaving a row whose
  last write failed now always resends. A second review found the
  `pagehide` write was the open segment's only: a write waiting behind
  one in flight for another segment died with the page. The grid now
  holds the one listener, sends the open editor's write, then flushes
  the queue.
- **`@cat-tool/core/model`** is the SPA's one runtime `core` import, so
  which tags are hidden is one definition in browser and server; the
  first draft had a second copy in `pieces.ts`. `model/` importing
  nothing but its own `./` siblings is now a lint rule (the first
  version caught `node:crypto` but not `crypto`, nor `@cat-tool/core`
  itself).
- **The smoke run needed a person's pauses.** ProseMirror reads the
  selection from `selectionchange`, which lags when automation sends a
  key the instant after a selection move; with 60 ms between them all
  26 checks passed (35 after the final reviews' clipboard and `pagehide`
  checks). A second trap turned up with those: for 200 ms after focus,
  ProseMirror undoes a caret moved to the document's start (it takes it
  for the browser resetting the selection), so a script pressing
  Ctrl+Home the moment an editor opened typed in the wrong place — in
  roughly one run in three, which is how it passed three times first. Not a user-visible race at human speed, but a
  Playwright script that looks flaky here is probably this.

Not here, recorded for their cards: field placeholders (begin,
separator, end) can be reordered and tag structure cannot see it — a QA
rule or a palette unit (#33/#44 area); the tokenizer's `w:position`
(raised text) is incidental, so a hand-raised note number is a hidden
run the verbatim rule protects only when kept verbatim; autosave (#31)
must respect audit-spec §2.2's "segment boundaries, never per
keystroke".

81 new tests in web, 22 + 9 in core for the carry rule and its corpus
run, 10 for `editSegmentTarget`, renderer and remap tests including a
seeded 400-stream nesting property (20,000 checked once); full gate,
`test:gate` and `test:golden` green, the golden diff read line by line.

**#30 · ~~Keyboard model~~ · DONE (confirm and copy source; merge/split is #30a) — `web/TargetEditor.tsx`, `web/advance.ts`, `web/save-queue.ts`, `db/project/confirm-target.ts`, `POST /api/projects/:name/segments/:id/confirm`**
`Ctrl+Enter` confirms the segment and opens the next one still to do;
`Ctrl+Ins` copies the source over the target (one undoable step). Both
have a button or note in the editor's bar for a keyboard without the key
(a Mac has no Insert). Decisions in `v1-spec.md` §7.3.

**The card was two features smaller than it read, and one larger.**
"Confirm-and-advance" needed no editor work that mattered, but it had no
route: `confirmSegment` (backlog #20) existed and nothing in `server`
called it, so `confirmEditedSegment` and the route came first.
"Merge/split ... the keyboard binding drives that, it doesn't re-decide
it" was wrong in the direction that matters: `core/segment/edit.ts` is
pure and **nothing in `db` or `server` applies a split or merge to a
project file** — an entire write path (renumbering, audit action, QA,
export) sits behind two keys. That is `#30a`, split off rather than
smuggled into an M. Filter focus has no bar to focus until `#34`.

**A confirm is ordered through the save queue, not sent beside it.** It
approves the text *as stored*, so it must go after every write of that
segment already asked for, on the version the last one returned; the
queue drops it if one of those writes fails (it would approve the text
that write was meant to replace) or another is asked for first (the
translator changed what they confirmed). A confirm that races its own
save is the bug this prevents, and nothing at unit scale would show it
without the queue's tests. The next segment opens at once, without
waiting for the answer; a refusal shows on the row it belongs to.

**Found, not fixed: a server-created project has no write-target TM, and
`confirmSegment` refuses without one.** Until `#32` (TM management UI)
exists, every `Ctrl+Enter` in a fresh project answers "no enabled
write-target TM configured" on the row. The smoke run confirmed both
paths (a TM attached by script: ✓ and advance; none: the refusal, and
the flow still moves on). Whether the server should create a default
memory per project or `#32` attaches one is a design decision for that
card — it decides where a memory file lives.

Also noted: `confirmSegment` writes a `segment.target_set` for its
status change before `segment.confirmed`, so a confirm leaves two events;
a second confirm leaves none (`confirmEditedSegment` returns before
writing).

Tests: 4 for `confirmEditedSegment`, 1 for the route (memory, log,
stale version, 404, bad body), 7 for the queue's confirm ordering, 3 for
`nextUnconfirmed`, 2 for `copySource`. Full gate and `test:golden` green
(transcript unchanged: the CLI has no confirm), and a Chromium smoke run
against the real server.

**#30a · ~~Merge and split segments~~ · DONE — `db/project/restructure.ts`, `core/segment/edit.ts`, `POST /api/projects/:name/segments/:id/split` and `/merge`, `web/Grid.tsx`, `web/split-point.ts`, project schema v8**
`Ctrl+M` merges a segment with the next of its paragraph,
`Ctrl+Shift+M` splits at the caret put in the source; a button each in the
grid's bar. A merge and a split each round-trip through the database and
the exported DOCX, audited (`segment.split`, `segment.merged`). Decisions
in `v1-spec.md` §7.4; the actions in `audit-spec.md` §2.2.

**The pure policy was half of what it seemed.** `EditableSegment` (#14)
kept a split's target and merged two, but on tokens whose tag ids named the
*old* segment: after `renumberRegion` (ids from 1, by first appearance) a
stored target would have pointed at the wrong tags — or at none. Both
operations now report the id map they applied (`renumberRegionWithMap`) and
the target follows it. A pair a split closed and reopened is one pair again
in a merged target too, when the translator placed it on both sides (and
the second's tags are dropped, text kept, when unifying would cross another
pair: never a refused merge over tags that can be re-placed).

**The corpus test found what a unit test would not.** Split-then-merge is
*not* a token identity on real files: a cut on a seam between two adjacent
runs of one formatting fuses them, as `mergeSegments` documents — the
exported XML is the invariant, so the test compares text, hash and
position per segment and the exported part digests across the whole
corpus, not tokens. SQLite's `UNIQUE (file_id, ord)` is checked row by
row, so shifting `ord` goes through negative values (`shiftOrd`); and
`para_ord` has to move too, because the fold reads it, not `ord`.

**Found, not fixed:** after a split the whole target sits on the first
half, which is right for the translator to redistribute but exports the
translation and the second half's *source* side by side until they do; a
draft with nothing confirmed is the only guard, and not worth a rule yet.
Also: `Ctrl+Shift+M` is a browser shortcut on some platforms (Chromium
under Playwright let it through); the two buttons are there for one that
does not.

Tests: 5 in `core/segment/edit.test.ts` for targets and their tags, 30 in
`db/project/restructure.test.ts` (rows, ords, audit, refusals, QA, the
whole corpus through export, a v7 file migrating), 1 for the routes, 4 for
the queue's `whenIdle`/`forget`/`version`, 4 for `splitOffset`. A Chromium
smoke run against the real server: a click in the source and
`Ctrl+Shift+M` (18 → 19 rows), a target typed, `Ctrl+M` with the editor
open (back to 18 rows, the target kept as a draft, the editor reopened on
the survivor).

**#31 · ~~Autosave~~ · DONE — `web/src/drafts.ts`, wired in `Grid.tsx`/`TargetEditor.tsx`**
Debounced per keystroke, no save action, a crash costs at most 500 ms of
typing. The open editor's target goes to `localStorage` a moment after
each keystroke and at once on leaving, until the server answers for that
write; the next load of the file resends a draft still over the stored
version as the ordinary leave-write, drops one that already landed, and
marks — never applies — one whose segment was saved elsewhere since.
Decisions in `v1-spec.md` §7.2, *Keystroke drafts*.

**§2.2 needed no amendment, which was the open question.** The choice was
between a server-side draft table (translation content changed with no
audit event, or one event per pause — the warning storm again) and the
browser. The browser won on what autosave is for: everything it guards
against short of losing the machine — the tab, the browser, the
network — a draft already in the browser survives, and recovery turns
it into the one audited write #29 already makes. Nothing new crosses
the wire.

**The draft's version is the queue's, not the page's.** A draft written
while this tab's own write is in flight goes over the version that
write *returns*; recorded with the version the page loaded, a crash a
moment later would read this tab's own landed write as another tab's
and refuse to restore the draft. So every answer re-bases a draft that
still differs, and clears one it matches — visibly, by
`sameVisibleTarget`, since the stored target carries hidden tags the
draft never had.

**The account is in the key.** The bearer token says nothing about who
holds it, and a project slug is per account: two accounts on one browser
with a project of the same name would otherwise be offered each other's
drafts. The grid reads `/api/me` with the file for it.

Tests: 12 in `web/src/drafts.test.ts` (scoping, pruning, blocked storage,
every recovery outcome; the conflict and resend cases fail when the
version check is inverted). A Chromium smoke run against the real server
and the Vite dev server: text typed, the page crashed through CDP
(`Page.crash` — no `pagehide`, no write sent), reopened: restored, sent, saved
as `translated`, draft gone; a draft crashed over a segment then written
through the API: row marked `!` with the draft's words, the other write
kept; Esc after typing: draft cleared once saved.

**#32 · ~~Project and TM management UI~~ · DONE — `web/Projects.tsx`, `web/ProjectMemories.tsx`, `web/Memories.tsx`, `web/tm-order.ts`, the `/api/tms` and `/api/projects/:name/tms` routes, `db/project/tm-refs.ts`, `core/model/slug.ts`**
Create a project, add documents, create or import memories, attach them,
order them, choose the write memory, detach, pre-translate — the
decisions are `v1-spec.md` §7.5, the routes §2.5. What building it
settled or found:

- **A project is born with its write memory.** #30 left the question
  open (every server-created project refused `Ctrl+Enter`); the answer
  is `writeTm` on `POST /api/projects`, created empty if new, which the
  form fills with the project's own name unless the translator picks
  one of their memories or empties it. Memories are the account's
  (`<root>/tms/`), not a project's, so the default never stops a
  client memory from being shared.
- **`tm_ref` writes are audited** — the follow-up #56 recorded. Every
  write takes a required actor and logs `project.setting_changed`, key
  `tm_refs`, with the whole list before and after (audit-spec §2.4).
  The golden transcript moved for exactly that reason: its two `add-tm`
  runs are now two events, so later ids rose by two and the chain
  counts 23 events, not 21 — read as such, not regenerated.
- **The slug rule moved to `core/model/slug.ts`** (`isSlug`, `slugify`)
  rather than being copied into the SPA's form: it is the server's whole
  defence against path traversal, and the form checking a different
  rule from the one that refuses would be two definitions of one fact.
- **The API never shows a path**: a ref is its memory's slug, or `null`
  for one the CLI attached from elsewhere. A test asserts neither the
  storage root nor an outside path is in a response.
- **Priority is an order** (`reorderTmRefs`), never a number a client
  sends; a move in the screen is a swap (`tm-order.ts`).
- **An import in the request, no resume.** A failed upload's memory is
  removed, unlike the CLI's interrupted TMX import, which keeps its
  units; resuming and imports longer than a request are #16a's.
  `importTmxFile` gained `sourceName`, so a memory names the client's
  file as its source, never the server-minted temp name.

Tests: `db` (list changes, refusals that log nothing, the chain), the
server through `inject` (create, import, refuse bad names, formats and
broken TMX with nothing left behind, attach/order/retarget/detach and
their six events under the session's actor, another account's 404, a
project born with its memory confirming from the start, pre-translate),
`core/model/slug.test.ts`, `web/tm-order.test.ts`; two mutations (a
failed import's memory kept, a path in place of a slug) each fail one.
A Chromium smoke run against the real server and Vite: a project
created from a title (`Smoke Job — Q3` → `smoke-job-q3`, its memory
likewise), a document added, a TMX imported as `prior-work` from its
filename, attached, moved first, pre-translated (1 exact), a segment
confirmed with `Ctrl+Enter` into the project's memory (0 → 1 unit),
the write memory detached and the warning shown.

Not here: glossary references (`glossary-refs.ts`), which want the same
panel once #39 has a surface; deleting a memory or a document; enabling
and disabling a ref without detaching it.

**#33 · ~~QA panel~~ · DONE — `web/QaPanel.tsx`, `web/qa-panel.ts`, `PUT /api/projects/:name/segments/:id/qa-issues/:rule`, `db/project/qa-issues.ts`'s `dismissQaIssue`/`reinstateQaIssue`, project schema v9**
Filter by rule and severity, jump to segment, dismiss — and reinstate.
The decisions are `v1-spec.md` §7.6. What building it settled or found:

- **A finding's key is its segment and rule, and the row id would have
  been a bug.** The first test written against the id assumed a rerun
  gives a new one; it failed, because SQLite hands a freed row id to the
  next insert. So an id the page held across a save could name a
  *different* finding of the same segment — a dismissal by id would
  have set aside something the translator never saw. The pair is
  stable, unique by #22's one-finding-per-rule rule, and is what the
  dismissal was already kept against.
- **Dismissals are audited now** — the gap audit-spec §2.4 recorded.
  `dismissQaIssue` takes a required actor and logs `qa.dismissed`
  (`qa.reinstated` for the undo) in its transaction; project v9 widens
  the `CHECK` with `rebuildTable`. The carry-forward in
  `replaceQaIssues` writes the flag directly and logs nothing: no one
  decided anything on a rerun. The golden transcript moved for exactly
  that: its one dismissal is an event, so the chain counts 24, not
  23 — read as such, not regenerated.
- **A dismissal waits for the segment's queued writes**, or a save's
  answer landing after it would show the finding undismissed again.

Tests: `db` (both actions' events and chain, a repeat writing nothing,
a carried dismissal writing nothing, the key surviving a rerun that
reused the id, a refusal logging nothing, a v8 file refusing the action
and taking it once migrated), the server through `inject` (dismiss,
repeat, reinstate and their two events under the session's actor; bad
bodies, an unknown rule, segment or finding and another account each
refused with nothing written), `web/qa-panel.test.ts` (order, filters,
counts, replacing by key). A Chromium smoke run against the real
server and Vite on `prose-short.docx`, pre-translated from the golden
memory with four findings typed in through the edit route: the panel
opened with the header columns (143/545/545 px) and a row's box
unchanged; error, then error + *Missing number*, filtered to two, then
one; a jump to segment 17 opened its editor; dismissing `num.missing`
on segment 8 dropped its gutter count from 2 to 1; after a reload the
panel was still open and the finding still dismissed; *Show dismissed*
listed it struck through, and *Reinstate* put the gutter back to 2.

**#34 · ~~Filters and progress~~ · DONE — `web/FilterBar.tsx`, `web/filter.ts`, `core/model/words.ts`'s `segmentWords`, `core/project/fallback.ts`, `segment.fallback_copy` (project v10)**
Status/origin/QA/text filters, `Ctrl+Shift+F` to focus them, and
segment and word progress. The decisions are `v1-spec.md` §7.7. What
building it settled or found:

- **The fallback flag is recorded at assembly and backfilled.** The
  upload count's `fallbackRegionKeys` moved to its own module and
  `assembleFile` marks every segment of an `mc:Fallback` paragraph;
  project v10 adds the column and fills it for stored files from the
  skeleton each one kept. The proof it is one definition: over all 21
  fixtures, the stored segments' `segmentWords` sum to exactly
  `countDocxWords` (`assemble.test.ts`); the five fixtures with text
  boxes fail it if the flag is ignored. A split carries the flag to
  both halves.
- **Progress is counted in the browser**, from the segments the grid
  already holds, with `@cat-tool/core/model`. That needed
  `hasSpacedWords` (and `primarySubtag` under it) in `model/`: they
  moved, and are imported back where they were, never copied.
- **Tests that open an old schema now insert the old way.** Two
  migration tests wrote with today's `insertFile` into a v7 and a v8
  file; a new `segment` column broke both, which is that pattern's
  failure, not the migration's. `legacy-file.fixture.ts` writes a file
  the way v1–v9 did.

Tests: `core` (`segmentWords`; the per-segment sum against the upload
count for every fixture; the flag on a text-box fixture and not on
prose), `db` (stored as assembled, carried by a split, backfilled when
a v9 file opens), `web/filter.test.ts` (each filter, an unknown origin,
the open row kept, progress leaving locked segments and fallback words
out, no count for `ja`). A Chromium smoke run against the real server
and Vite: progress read 0 / 17 segments · 0 / 332 words on
`prose-short.docx` and 0 / 300 · 0 / 4,657 on `rich-mixed-content.docx`
— both word totals `countDocxWords`'s; each filter narrowed the rows
(Draft → 1; no origin → 3; `palisuf` → 6); `Ctrl+Shift+F` focused the
box; under "New", typing kept the open row, `Ctrl+Enter` confirmed it
(1 / 17 · 33 / 332) and closed the editor with nothing left to do in
the filter; a QA-panel jump from a "No QA findings" filter cleared it
and opened segment 1.

**#35 · ~~Dark mode and visual pass~~ · M**
Calm palette, no layout shift when panels open.

*Built (`packages/web/src/theme.ts`, `styles.css`, `App.tsx`'s
`ThemeToggle`).* The colour tokens #28 declared were enough: the dark
theme is one `:root[data-theme='dark']` block redefining them, and no
rule names a colour. The page wears `light` or `dark` only; `theme.ts`
resolves the viewer's choice (`system` by default, then `light`, `dark`,
cycled by a topbar button, stored per browser in `prefs.ts`) against
`prefers-color-scheme` and sets `data-theme` before the first render, so
a dark viewer never sees a light flash. Resolving in script rather than
a `@media` block keeps the dark palette defined once; the cost is that
the page needs script to be dark, which it needs anyway. Hard-coded
`#fff` on buttons and badges became `--on-accent` (dark text on the
lighter dark accent), and inputs that had no background (login, filter
search) took `--surface`, which light mode had hidden. *No layout shift*
was already #33's design (the QA panel docks at a fixed height) and the
theme changes no size. Verified in Chromium: OS dark, OS light, and a
stored override each set the expected theme and computed colours. Not
verified: a by-eye contrast pass over the grid on a real project.

---

## Epic 7 — Ship to self

**#36 · ~~Deploy~~ · DONE** — phased: `#36a` and `#36b` are built.

**#36a · ~~Container image~~ · DONE — `Dockerfile`, `scripts/smoke-image.sh`,
`ci.yml`'s `🐳 container image`, `server/src/app.ts`'s `webDir`**
One image holds the server and the built SPA. The server serves the
bundle itself when `CAT_WEB_DIR` is set (`@fastify/static`, a fixed
root: no request names a path, §2.5); the SPA routes by hash, so `/`
and `/assets/` are all there is to serve and an unknown path is a 404,
never a fallback `index.html`. Everything the server writes is under
`/data` (`platform.sqlite` and every account's storage root), the one
volume. The runtime stage is `pnpm deploy --prod --no-optional --legacy`
of the server: its production dependencies with `core` and `db` copied
in as built, and the bench's `hnswlib-node` (a node-gyp build the server
never loads) left out. `create-account` runs in the image the way it
does anywhere (`node dist/create-account.js <email> <password>`).
The smoke test builds the image, creates an account on a throwaway
volume, checks `/` is the SPA and `/api/me` is behind the gate, logs in,
then destroys the container and starts a new one on the same volume and
logs in again — the volume is the whole point. It is its own CI job on
the gate's condition, because nothing else runs the Dockerfile and it
would rot until deploy day. What this does not settle: §4.2's note that
a moved volume moves every stored `tm_ref.path` with it still stands,
and the image does not terminate HTTPS — the host's proxy does.
*Verified:* `pnpm deploy`'s layout run locally (server up, SPA
served, login); the Docker build and the smoke script run only in CI,
where the daemon is.

**#36b · ~~Deploy to a target~~ · DONE — `deploy/` (compose file, Caddyfile, `backup.sh`) and its runbook `deploy/README.md`**
Production is one US-based VPS (Ubuntu 24.04 LTS, 4 GB, Docker Compose): the image behind
Caddy, which gets and renews the Let's Encrypt certificate, with the one `/data` volume.
Done 2026-10-26: the SPA loads over HTTPS at its own hostname, the one account was created on
the host and logs in, and the account survived `docker compose down && up`, so the volume
does what `#36a` promised. Superseded the electron-builder plan (three-platform installers):
a web service ships once, to one place.
*Taught:*
- **A hosting panel's "add subdomain" is the wrong tool.** It builds a site on that server and
  points the name at it; what Tessera needed was one DNS A record to the VPS. A first record
  copied from the wrong place resolved to the old server and the browser showed that server's
  login with a certificate error (`ERR_CERT_COMMON_NAME_INVALID`).
- **A home router can keep the old answer for the whole TTL after the zone is right.** Public
  resolvers had the new address; the operator's router did not. Test through a public resolver
  or from a phone on mobile data before deciding the server is broken, and set a short TTL on
  a first record.
- **`create-account` takes the password as an argument and has no prompt**, so the runbook reads
  it with `read -rs` rather than have it land in the shell history; and a placeholder email
  typed literally fails its `@` check, creating nothing.
- **`backup.sh` as first written would have corrupted every archive**: `docker compose run`
  allocates a pseudo-terminal, which rewrites newlines in a binary stream. It now passes `-T`
  and runs `tar -tzf` on the result so a bad archive fails the script. Found by reading it
  before the first run, not by running it: **the backup and a restore are still untested**
  on the host, and the archive lives on the same disk until copied off it.
- The draft-engine keys are not passed to the container, so no client text can reach an
  engine from this deployment until a decision adds them.

**#37 · 🏁 Real job dogfood · L** · [issue #22]
Translate and deliver one real paid multi-file client job end to end.
*Done when:* delivered without opening Trados. **This is v1 done.**

**#38 · Post-job triage · S** · [issue #23]
Log every friction point from #37. Feeds the follow-ons to v1 — concordance is the
expected first item.

**#148a · ~~Concordance search~~ · DONE — `core/src/tm/concordance.ts`, `db/src/tm/concordance.ts` (`retrieveConcordance`), `db/src/project/concordance.ts` (`searchConcordance`), `GET /api/projects/:name/concordance` (`server/src/concordance.ts`), `web/src/{ConcordanceDialog.tsx,concordance.ts}` and `Ctrl+Shift+L`**
(2026-10-21; the read-only half of card #170)

Design in `v1-spec.md` §6.1b. Louis lifted the card's "not before #37 and #38" gate for this half, and chose TypeScript over Rust/Wasm: the query is an FTS5 phrase read, and `tm-format-spec.md` §11 had already measured the unranked form under 10 ms at p99 up to 5M units.

- **Unranked on purpose.** §11 found ranked concordance on a common word costs 1.4 s at p99 at 1M, because bm25 scores every hit before the top 50. The query orders by `rowid` descending instead, so a limit stops the walk and the newest unit comes first. A test pins the plan: the FTS index is seeked and no table is scanned.
- **One phrase, folded like the index.** The words of what was typed become one quoted phrase, so nothing a person types is FTS syntax (a test feeds it `NEAR(a b)`, `a OR b`, an unbalanced quote). The same fold marks the match in a hit (`highlightRanges`), so the page marks exactly what the index matched and holds no tokenizer; ranges are UTF-16 offsets.
- **Owner only.** A hit is a whole unit from the owner's memories, and a base memory is often shared across clients. The route is `manage` (a grantee gets the usual 403) and a hit names its memory by position, never by slug or path. Whether a translator may search the memories is a business call for Louis and is recorded in the spec, not defaulted.
- **A scan cap.** A matched variant whose unit has nothing in the other language is skipped, so a memory of one-sided units would be walked end to end for a few hits; the walk stops at 20 rows per hit wanted.
- **Seen in a browser.** The built SPA against a real server and a seeded memory: the palette opens the box, a source and a target search mark the phrase, Escape closes it, and a word selected in the grid opens the box prefilled on the side it was selected in. No console error.
- **Not built:** inserting a hit into a target, the box for a grantee, and ranking. The regex find/replace half is #148b. Fixing or retiring a hit's unit is #149.

**#149 · ~~Fix or retire a memory unit from the editor~~ · DONE — `db/src/tm/edit.ts` (`editUnitTarget`, `retireUnit`), `db/src/project/memory-units.ts` (`editMemoryUnit`, `retireMemoryUnit`), project schema v17, `PUT /api/projects/:name/memory-units` and `POST .../memory-units/retire` (`server/src/concordance.ts`), edit and retire in `web/src/ConcordanceDialog.tsx`**
(2026-10-21; half 1 of card #151, half 2 is #129)

Design in `v1-spec.md` §6.1c. Louis chose TypeScript over Rust/Wasm (a write path, not a kernel) and picked this card.

- **A correction always keeps the old value.** `writeBack` historizes only when tags differ, because confirming the same text loses nothing; a person's edit always loses something, so `editUnitTarget` writes the previous tokens to `tuv_history` every time, with the actor's label as `changed_by`. An edit to the text it already holds is a no-op, so a double click is not a revision.
- **Text only, so a tagged variant is refused.** The new text becomes one text token; a variant with tags would lose them in silence. The hit says `editable: false` and the button explains; a tagged unit can still be retired. A text with XML-illegal characters is cleaned (`xmlLegalText`), so an export of the memory stays valid.
- **Retire is the §7 tombstone, not a delete.** `tu.deleted = 1`, `rev` and `updated_at` moved, and who and when in two `tu_attr` keys because a unit has no `updated_by`. Retrieval, fuzzy and concordance skip it, a merge never resurrects it, and the rows stay for compaction to decide.
- **The memory has no log, so the project keeps it** (`tm.unit_edited`, `tm.unit_retired`, a v17 migration that widens the CHECK with `rebuildTable`). The detail is the reference id, the unit's uuid, the language and revisions and never a word of text, which is client content in a hashed field that could not be erased. Two files cannot share a transaction, so the memory is written first and the event after: a failure between loses a log line and never invents one. A no-op logs nothing.
- **A write names a reference and a revision, never a path.** The hit carries the project's own `tm_ref.id`, the variant and its `rev`; a changed `rev` is a 409, an unknown or switched-off reference a 404, a read-only memory a 409. Owner only, like the search.
- **Seen in a browser.** The built SPA against a seeded server: edit (prefilled, Save disabled while unchanged), the list refreshing to the new text, a cancelled retire, a confirmed retire leaving no match. No console error.
- **Not built:** editing the source side (re-keying a unit is another operation), restoring a retired unit, and a grantee's use of either.

**#148b · ~~Regex find/replace across the project~~ · DONE — `core/src/project/find-replace.ts`, `db/src/project/find-replace.ts` (`scanReplace`, `applyReplace`), jobs `project.replaceScan` / `project.replaceApply` in `db/src/jobs/ops.ts`, `POST /api/projects/:name/replace/{scan,apply}` (`server/src/replace.ts`), project schema v18, `web/src/{FindReplaceDialog.tsx,find-replace.ts}` and `Ctrl+Shift+H`**
(2026-10-22; closes issue #170, the write half)

Design in `v1-spec.md` §7.8. Louis lifted the card's "not before the first real job" gate and chose TypeScript over Rust/Wasm, on the condition that a pattern that hangs cannot take the server with it.

- **A pattern can hang a thread, so the work is a job with a time limit.** A regular expression with nested quantifiers (`(a+)+$` on forty `a`s and a `b`) takes exponential time and no validation rules it out, so the preview and the apply run on a worker thread (`ops.ts`, as `tm-format-spec.md` §1.1 always planned for batch find-and-replace) and the thread is terminated at `REPLACE_TIME_LIMIT_MS` (the apply gets a longer one, since it writes). A test runs exactly that pattern and sees the thread end and the project untouched. Rust's linear-time regex would have removed the hang at the price of lookahead, backreferences and a Rust build; nothing measured says a limit is not enough.
- **Writes go through `editSegmentTarget`, and nothing else.** So a replaced segment is a segment its translator edited: hidden tags carried, status and origin derived, QA rerun, a stale write refused. A confirmed segment becomes `translated` and is confirmed again before the memory hears of it; a locked one is never touched. `editSegmentTarget` gained an optional `batchId`, so each write is a child of the run's one `project.replaced` event (as pre-translate's are), written with the counts and **never the pattern or replacement**.
- **Apply is exactly the preview, all or nothing.** It names the ticked segments and the `updatedAt` each had; a segment changed since is skipped and counted, not overwritten, and the whole apply is one transaction, so a terminated or failed run changes nothing. A run holds at most `REPLACE_MAX_SEGMENTS`, and the preview says when it was capped.
- **Text runs, not tags.** The target is read with hidden tags removed and adjacent text joined, so a bookmark inside a phrase does not hide it; a match that would cross a visible tag is not found, and no replacement can break a pair. Said on the box, not hidden.
- **A real bug the first db test found:** the repository called `compileFind`, which refused an empty pattern only in regular-expression mode, so an empty text search was accepted and would have matched between every character. The checks (empty, length) now live in `compileFind` itself, which a run is built from, not in a `findProblem` a caller could skip. And V8's error message repeats the pattern and its flags, so only the reason is shown.
- **Seen in a browser.** The built SPA against a seeded server: preview with the matches marked, an untick, Apply disabled when a box is edited after the preview, a confirmed segment replaced and the grid reloaded, a bad pattern refused in the server's words. The one console line is the 400 for that.
- **Not built:** searching the source (the concordance box does that), replacing across a tag, restoring a replaced run in one step (each segment's history is in the log), and a translator's use on a grant.


**#203 · ~~Reference files in the Resources panel~~ · DONE — `core/src/project/reference.ts` (`sniffReferenceType`, limits, names), `db/src/project/reference-files.ts`, project schema v20 (`reference_file`, `reference.added`/`reference.removed`), `server/src/reference-files.ts` (`/api/projects/:name/reference-files`), `web/src/ResourcesPanel.tsx` and `resources.ts`**
(2026-10-22; follow-up to #124, closes issue #203)

Design in `v1-spec.md` §7.9. Louis lifted the card's "not before someone asks" gate and chose TypeScript over Rust/Wasm.

- **Rows in the project's own database, not files on disk.** The card's constraints (a server-minted name, a download scoped to the project, never by file id alone) are met by construction: there is no path to mint, and an id means nothing in another project's database (a test asks project B for project A's id and gets a 404). A file travels with the project and is deleted with it. A listing never reads `data`.
- **The type is read from the bytes.** PDF, PNG, JPEG, GIF and WebP by signature, nothing else: no HTML and no SVG, because the file is served from the application's own origin and a type that can run script there is a stored XSS. A script renamed `.pdf` is a 415. The download answers with the stored type, `nosniff` and `no-store`.
- **The question the card left open: whose name is shown.** The owner sees the file's name. Someone on a grant sees only a **label the owner wrote for them**, or `Reference 2 (PDF)` by position, and the name is not in what the server sends (the response of the download carries a neutral file name too). Memories are shown by position for the same reason (#124).
- **The bearer token cannot ride a link.** The page fetches the bytes with the header and opens a `blob:` URL; the tab is opened in the click's own turn so a pop-up blocker lets it through.
- **Audited with size and digest, never the name or label** (a client's name in a hashed field cannot be erased).
- **Seen in a browser:** an upload with a label, the row, a script renamed `.pdf` refused in the server's words, the file opened from a `blob:` URL and removed. The one console line is the 415.
- **Not built:** inline preview (it opens in a tab), renaming or replacing in place, office documents and text, a style guide file (the typed guide is #148's) and a limit on the project's total beyond twenty files of 10 MB.

**#180 · ~~Large-document mode: a tested segment ceiling~~ · DONE — `core/src/project/export-xliff.ts` (one-pass splice), `scripts/bench-project.mjs` (`pnpm bench:project`), `v1-spec.md` §7.10**
(2026-11-07; closes issue #180; the QA half is issue #361)

Louis took the card (it said "not before #37") and chose TypeScript over Rust/Wasm. What it taught:

- **Measure first found one real problem, and it was not the one the card named.** Live QA on every edit costs 0.13 s at 100,000 segments; the XLIFF download cost 4.8 s at 10,000 and would have been minutes at 100,000, because it rebuilt the whole document for each edit (edits times file size). The fix is eight lines of join, with a failing test first (15.9 s for 20,000 units, 0.2 s after).
- **The ceiling is a number with a method.** 150,000 segments, through the API, from a script anyone can rerun; the table and what it leaves out are in §7.10. The browser was not driven, and the spec says so rather than claim an editor ceiling.
- **A defensive check came with the fix.** Edits from distinct elements cannot overlap; the splice now throws `ExportError` if two do, instead of writing a corrupt file the way a descending-order splice silently would.
- **Deferred QA is carded, not built.** The measurement removed its motive here and its cost is a gate (export, review and the CLI's exit status would each have to run QA first). Numbers and constraints are on the new issue.
- Not verified: a client's real large file, and the grid in a browser at 100,000 segments.

**#361 · ~~Deferred QA for large projects~~ · DONE — `db/src/project/qa-mode.ts` (mode, stale count, `QaStaleError`), `sweepQa` in `qa-issues.ts`, `project.qaSweep` in `db/src/jobs/ops.ts`, `server/src/qa-mode.ts`, `web/src/{qa-mode.ts,QaModeBar.tsx}`, `v1-spec.md` §7.10**
(2026-11-09; closes issue #361)

Louis took the card although #180's measurement had removed its motive, and chose TypeScript over Rust/Wasm. What it taught:

- **The gates were fewer than the card feared.** It listed review, export and the CLI's exit status. Only review reads stored findings (`countBlockingQa`); export has no QA gate and the CLI runs QA itself. So one gate, `assertQaCurrent`, and the CLI keeps reading its own fresh run.
- **Refuse, never sweep, in a gate.** A sweep is a job; a review request that swept inline would put 6 s at 100,000 segments on the request thread. The 409 names the cure ("run QA for the project first") and the page offers it.
- **A count, not a flag.** A boolean "stale" cleared at the end of a sweep loses an edit that landed during it, and a deferred project would then pass review on a stale finding. `unswept_edits` is read at the start and subtracted at the end (a test edits mid-sweep through the progress callback).
- **Going live is refused while stale**, for the same reason: live QA trusts the rows.
- **The isolation matrix caught my route order**: a body check before opening the project turns a missing project's 404 into a 400, which the matrix's control forbids. The project opens first.
- **Codex found three real problems, all mine.** A vendor on a grant could start a sweep (`edit`) but not own or poll the job (jobs belong to staff), so the sweep is `manage`; a sweep over a *live* project could overwrite an edit's fresh findings with its one-time sibling snapshot and still say `current`, so only a deferred project sweeps; and the page restored the mode it held when the sweep began, hiding an edit saved meanwhile, so `afterSweep` takes the latest mode and the count at the start.
- **Not built:** per-file sweeps from the page, a progress bar (a percentage in words), an index on the target's text (the cheaper alternative the card named, still open if a real job needs it), and an export gate.
- Not verified: a real large project in a browser; the 100,000-segment sweep time is the §7.10 repository figure, not measured through this route.

---

**#382 · ~~Functional browser tests~~ · DONE — `e2e/serve.mjs`, `e2e/playwright.config.ts`, `e2e/sign-in.spec.ts`, `pnpm test:e2e`, the `functional` job in `.github/workflows/ci.yml`**
(2026-11-12; closes issue #386)

Louis chose Playwright in TypeScript over Watir (Ruby), so the tests share the repo's language, package manager and runner. What it taught:

- **The server is started the way a deploy starts it.** `serve.mjs` runs the server's own `create-account` on a fresh database, then starts `main.js` with the built SPA. No test-only server path exists, so a regression in account creation or static serving shows here.
- **A label is not unique.** `getByLabel('Name')` matched the memory field too, because that field's hint says "a new name creates it". The test targets the project's name field by its own hint, "its address". A selector that resolves to two fields fails loudly, which is the point.
- **A passing run was not enough.** A deliberately wrong expectation failed the run, then the spec was restored, so the tests are shown able to fail.
- **Pinned, not ranged.** `@playwright/test` is 1.64.1; 1.65.0 was seven days old when this landed and is held back until it is two weeks old.
- **One worker, no retries.** The tests share one database in order; a retry would hide a flake.
- Verified locally: `pnpm build`, `pnpm typecheck` (now includes `e2e/tsconfig.json`), `pnpm lint`, `pnpm format:check`, `pnpm test:e2e` (2 tests) on the pre-installed Chromium via `E2E_CHROMIUM_PATH`.
- Not verified: the CI `functional` job itself (`playwright install --with-deps chromium` on `ubuntu-latest`) until the PR runs; a browser other than Chromium (not configured).
- Not built: screens beyond sign-in and project creation; a mobile viewport; a visual baseline.

---

## Sequencing

```
#1 → #2 → #3 ─┬─→ #4 ──────────────────────────┐
              └─→ #5 → #6 → #7 → #8 🚦         │
                                │              │
                #9 → #10 → #11 ─┤              │
                #12 → #13 → #14 ┤              │
   #15 → #15a → #15b/c/d → #16 ─┼──→ #17 → #17a │
                                │      ↓        │
                                │   #18..#24 ───┤
                                └──→ #25 → #26 ─┘
                                              │
                                    #27..#35 ─→ #36 → #37 → #38
```

**#8 is the gate.** If the roundtrip cannot be made to hold on real client
files, the whole approach needs rethinking — and that is much cheaper to
discover in week two than in month three.

**#27 no longer needs Epic 5 (#18–#26) to be a shell around**: it *is*
the shell now, in the sense that the API server is what everything after
#8 eventually runs behind. The dependency graph above is otherwise
unchanged — the web pivot moved *where* #27–#38 run, not what they
depend on.

**Rough total:** ~14 M-equivalents in Epics 1–5 (headless core, CLI-proven)
and ~11 more in Epics 6–7. Solo, part-time around client work, the core is
realistically 7–9 weeks and the editor a similar stretch. The `.ctm`
format work (#15a–d, #17a) adds roughly a week over a plain SQLite store —
paid once, against a file format that then holds years of work.

---

## Epics 8–12 — beyond v1 (2026-08-30, Epic 12 added 2026-09-15)

Everything above (Epics 0–7, #1–#38) is **Ring 0 (v1)** of
`planning/ai-platform-vision.md` — unchanged in scope, unchanged in
order, still the thing to finish first. What follows it, once Ring 0 is
close to done, is scoped in that document at the level Ring 0 deserved
when it started, not before: a real spec per epic, written when that
epic is next, the way `segmentation-spec.md` was written for #12a–f
rather than upfront for all of v1.

Each ring is also a **version** and a GitHub **milestone** (ring + 1,
`ai-platform-vision.md` §3, decided 2026-10-15); the version is given
beside the ring below. A card belongs to the milestone of the version it
advances, assigned on the card, never recorded here.

Placeholders only — sizing and issue-level breakdown deliberately
deferred:

- **Epic 8 — AI-assisted translation** (Ring 0.5, v1.5): TM-first, MT
  fallback, Claude polish + semantic QA. Design constraints already
  fixed by what's failed in every other tool tried (vision doc §3):
  context-aware, inline in the segment flow, never blocking.
  **Draft engine** · [issue #228]: Tessera's own automated translation,
  adapted to the client by retrieving its TM matches and glossary into a
  Claude prompt (no per-client training), invisible to client and
  translator, off until a client opts in, with DeepL as a second engine
  the PM can choose. Design drafted 2026-10-12 in
  `planning/translation-engine-spec.md`; Rust/Wasm asked and declined
  (stay in TypeScript). Built so far: slices 1 to 4 and 6 (#133 to #139, records below);
  the spike and the benchmark are what the issue still tracks.
- **Epic 9 — Language Provider tools** (Ring 1, v2): vendor/translator
  management, AI-assisted quoting and project setup.
- **Epic 10 — Client-facing** (Ring 2, v3): intake, status, feedback.
- **Epic 11 — Invoicing/payments integration** (Ring 3, v4): provisionally
  hand off to Zoho Books rather than rebuild accounting.
- **Epic 13 — E-invoicing** (Rings 1 and 2; v2 and v3) · [issue #224]: electronic
  invoices on the European standard (EN 16931): issue one from a delivered
  portal order and hand it to an approved platform, and read a vendor's
  into the payable it settles. Tessera is never the platform itself. Design
  drafted 2026-10-11 in `planning/e-invoicing-spec.md`; narrows Epic 11
  (the ledger and payments stay "integrate"), and `#158`, `#178` and `#179`
  point into it. Unsized; phase 0 is decisions and spikes. Decided
  2026-10-11: Tessera issues the invoice numbers and the ledger receives a
  copy (spec §10.1).
- **Epic 12 — Website localisation** (Ring 4, v5) · [issue #25]: the
  Weglot slot, with the one thing Weglot cannot do — accept a translation
  memory.
  Design constraints and the four deferred decisions are in vision doc
  §3 (Ring 4); the short version is below.

**Epic 12 · Website localisation — why it is on the list at all (recorded 2026-09-15)**

From a loss that has already happened more than once: clients with a
translation memory *here* — years of approved, client-specific wording —
still put their websites through Weglot, because a plugin is what website
translation looks like on the market. Weglot has no TM import. So the
site is machine-translated from zero, the terminology the client already
paid to settle is discarded, and the translator is paid again to
re-approve wording that was already approved in a `.ctm` on this side of
the relationship. The document/website content overlap is not marginal —
product names, boilerplate, legal text, the "about" copy — and it is
thrown away twice, once as MT cost and once as review time.

What makes it cheap here rather than a second product:

- A web page is **one more caller of `retrievePair`** and the
  priority-ordered attached-refs mechanism (client `.ctm` over base
  `.ctm`, client `.ctg` over base). Match tiers, the ICE definition and
  the glossary decision log apply unchanged; nothing in the matcher
  becomes web-specific. This is `core` staying headless paying off the
  same way the desktop→web-service pivot did.
- **HTML is a new filter under the DOCX filter's existing rules.** The
  skeleton-by-slicing invariant is *more* load-bearing here, not less —
  a re-serialized DOM reorders attributes, normalises quoting and
  rewrites void elements, so an untouched page would come back subtly
  different everywhere. An HTML roundtrip gate over real client pages is
  the equivalent of `pnpm test:gate` and is what should prove the epic.
- **`TmToken` carrying only a `kind` hint is what makes a DOCX memory
  usable on HTML at all** — the match renders as today's page's
  `<strong>`, never a run property carried across a format boundary.
  The invariant was written for a 2023 client file; it turns out to be
  the cross-*format* rule too.

Deferred on purpose, to the ring's own design pass: delivery mechanism
(reverse proxy vs. JS snippet vs. CMS plugin — SEO is usually why a
client pays, which argues against the snippet however easy it demos),
stable segment identity across a site redesign, where review happens,
and pricing. Vision doc §3 and §7.6 carry the reasoning. One thing is
settled in advance because the invariant already settled it: a URL-,
DOM-path- or selector-derived value **never** goes in
`prev_hash`/`next_hash` — that is the `.sdltm` mistake — it goes in
`tu_attr` as provenance.

Carded as [issue #25] so the reasoning has somewhere to live, but still
unsized and still a placeholder — sizing and an issue-level breakdown
wait for the ring's own design pass, and Ring 0 finishes first. (Epics
8–11 carry no card; this one does because it came out of a live
commercial loss rather than a planned sequence, and the card is where
that stays visible.)

### Epic 10a — Translation Portal v0 (pulled forward, v0 done 2026-09-11)

Not part of the Ring 0/0.5/1/2/3 (v1 to v4) sequence above — a business need (a
client-facing intake/delivery surface for the first tenant, one pilot
client) pulled forward ahead of Epic 10's real design pass,
which still waits on the pilot client's actual pain points per `ai-platform-vision.md`
§7.2. Full design in `planning/portal-v0-spec.md`.

Shipped: `@cat-tool/portal-core` (pricing, order lifecycle state machine,
notification/production-adapter interfaces — pure TS, tested),
`packages/db/src/portal/` (client/rate/order/file schema and repositories
through the shared migration runner), `@cat-tool/portal-server` (Fastify
API + a deliberately framework-free static UI for both the client and
admin screens). End-to-end flow verified manually: client submits an
order with files -> admin sets word count -> price computes from
configured rates -> client approves -> admin moves to in_progress ->
admin uploads final files and marks delivered -> both notifications fire
(console-logged in v0).

What's manual in v0: actual translation production, confirming the word
count (admin enters or confirms it; since `#62` `.docx` and `.txt`
uploads arrive with an advisory count, and the other types with none),
notification delivery
(console log, not real email). `ProductionAdapter` is a named seam
(`ManualProductionAdapter` today) for the CAT tool to plug into later
without touching the order model, pricing, or status machine — see
`portal-v0-spec.md` §1 and §8.

Not done: a non-Zoho invoicing/payment step, and Epic 10's actual
client-facing design pass. (Real admin auth landed 2026-09-13, below;
client auth is still a bearer link, deliberately — see that update.)

**2026-09-11 update:** real email notifications shipped —
`SmtpNotificationService` (`packages/portal-server/src/notification/smtp.ts`,
via nodemailer) implements `NotificationService` alongside
`ConsoleNotificationService`; `buildApp` picks SMTP automatically when
`PORTAL_SMTP_HOST` is configured, console logging otherwise. See
`portal-v0-spec.md` §5.

**2026-09-13 update:** real admin auth shipped, replacing
`PORTAL_ADMIN_TOKEN`. `admin_user`/`admin_session` (migration v2 in
`packages/db/src/portal/schema.ts`) back a real login: `POST
/api/admin/login` (email + password) returns a bearer session token,
`POST /api/admin/logout` revokes it. Password hashing and session-token
generation/hashing are pure functions in `@cat-tool/portal-core/src/auth.ts`
(`node:crypto` only); `packages/db/src/portal/admin.ts` stores and looks
them up. One admin account is created once via `pnpm --filter
@cat-tool/portal-server run create-admin -- <email> <password>` — still
one admin in practice, just a real account rather than a shared secret.
Client auth (the private-link `access_token`) is unchanged — reasonable
for a single pilot client with no self-serve signup. See
`portal-v0-spec.md` §7.

**2026-09-22 update: file download, so delivery actually happens through
the portal.** Until this, nothing could serve a stored file back: the
admin's delivery upload recorded metadata the client could see the
_name_ of and nothing else, and the "delivered" email pointed at a
portal with nothing to download — so the delivery still went by email,
which §1 says is the thing the portal exists to remove. Now
`GET /api/client/orders/:id/delivered-files/:fileId` (scoped to the
owning client) and `GET /api/admin/orders/:id/{source,delivered}-files/
:fileId`, a client order-detail screen (files, downloads, status
history) and download buttons on the admin's; `portal-v0-spec.md` §6.
Two things this fixed on the way, both worth remembering:

- **v0 stored uploads under the client's own filename** —
  `join('orders', id, 'source', part.filename)`, the exact pattern the
  CAT server's storage rule forbids. Not fixed by sanitising: the
  on-disk name is now server-minted (`mintStoredName`, a uuid) and the
  uploaded name survives only as display metadata, its last path segment
  (`displayFilename`). A `../../escape.txt` upload is a test now, and it
  lands at `orders/<id>/source/<uuid>` like every other file. Same
  reasoning as `qualifySchema` and `projectPath`: a value that never
  becomes a path needs no defence.
- **`portal-server` had no route tests at all** — the end-to-end flow
  above was "verified manually", once. `packages/portal-server/src/
  app.test.ts` now drives submit → price → approve → deliver → download
  through Fastify's `inject`, the CAT server's pattern, and it is where
  the ownership boundary lives as a check rather than a belief: another
  client's order, a stranger's token, and a file id from a different
  order are each asserted to fail. The WHATWG `FormData` serializer
  percent-encodes a `"` in a multipart filename before the route sees
  it, so the quoted-name case lives in `storage.test.ts`, against
  `attachmentDisposition` directly.

Still manual: confirming the word count (the count itself became an
advisory, automatic one in `#62`), and a client-side cancel.

**#127 · ~~Client self-serve export of their own memory and glossary~~ · DONE — `db/src/portal/client-resources.ts`, `db/src/read-only.ts`, `db/src/glossary/export.ts`, `core/src/glossary/export.ts`, portal schema v6, `GET /api/client/resources[/:kind/export]` (`portal-server/src/app.ts`), `link-client-resource` (`portal-server/src/link-client-resource.ts`)** (2026-10-10; card #162)

A portal client downloads their own translation memory (TMX) and glossary
(CSV) at any time, from a section of their page that appears once the
operator has linked something to them (`portal-v0-spec.md` §9). Four
decisions worth keeping:

- **"Their own" is a whole file, linked by the operator, not a filter.**
  The portal had no link between a client and any memory (the two live in
  different processes, `portal.sqlite` and an owner's storage). The
  alternative, filtering a shared memory by its `client` attribute, leaks
  the first unit someone forgot to label; a linked file cannot leak a unit
  that is not in it. So `client_resource` holds one `.ctm` and one `.ctg`
  per client, set from the command line (`link-client-resource`), where a
  path is typed by the person who owns the file. No request ever sends one,
  which keeps the "no function takes a path from a request" rule. The
  operator's duty is to link only a file that is that client's alone; the
  spec and the script's header say so.
- **The file is read, never opened.** `openAndMigrate` migrates, backs up
  and checks integrity, all writes, on a file the CAT server may have open.
  `openReadOnly` (`db/src/read-only.ts`) is a `query_only` connection that
  refuses any format version but the newest: an older file has not been
  migrated, so the export refuses it (a 503) instead of guessing at its
  columns. A test asserts the file's bytes are unchanged and no `-wal`/`-shm`
  is left beside it.
- **The export is not the owner's export.** `exportTmx(db, { forClient })`
  drops who created or changed a unit, notes, the neighbour hashes, usage
  counts and every property outside `CLIENT_TMX_PROPS` (`client`, `domain`,
  `subject`, `register`): a `x-sdltm-contexts` blob or an internal project
  label is not the client's to have. The glossary CSV (`concept,lang,term,
  status`, status `preferred`/`allowed`/`forbidden`) never reads notes,
  `updated_by` or the decision log, and `concept` is a position in the
  export, not a row id. A test per leaked field fails when the stripping is
  removed.
- **`csvCell` moved to `core/model/csv.ts`.** The vendor ledger had the
  formula-injection guard privately; a second CSV with typed text needed it,
  so the one definition went to the browser-safe base layer and
  `vendor-core` imports it (a new `vendor-core` → `core` edge, `model` only).
  The CSV starts with a byte-order mark so Excel reads the accents.

Logged: `resource.linked`/`resource.unlinked` (operator, `system:`) and
`resource.exported` (the client's `client:<id>`, with a count and the digest
of the bytes sent, never the text or the file's name), all in the portal's
`audit_event`, whose CHECK was widened by `rebuildTable` in v6.

**Known limit:** an export is built whole in memory and refused (413) above
`MAX_CLIENT_EXPORT_UNITS` (100,000), because a TMX of an agency memory can
pass V8's string cap and would stall the portal's one thread. A client
memory is one client's; a larger one is sent by hand. A streamed export is
the fix if a real client needs it.

**Not verified:** the new section in a browser (no browser run this
session), and a memory a real client owns.

**#131 · ~~Update orders: quote a new version on what changed~~ · DONE — `core/src/project/changed.ts` (`countChangedDocxWords`), `portal-core/src/{order,word-count}.ts` (`assertCanUpdate`, `estimateChangedWords`, `matchEarlierFile`), portal schema v7, `previous_order_id` on `translation_order`, `compared_to_file_id` and `changed_word_count` on `source_file`, the `updateOf` field of `POST /api/client/orders` (`portal-server/src/app.ts`)** (2026-10-11; card #163)

A client who has a delivered translation sends version 2 of the file and is
quoted for the sentences that are new or different, not the whole file again
(`portal-v0-spec.md` §4a). Louis picked the card from a board with no free
card; the scope below is what was built, and what was not.

- **The unit is a sentence hash, not a paragraph and not a diff.** A sentence
  of the new file is unchanged when its normalised hash (`tm-format-spec.md`
  §4, the TM's own) occurs among the sentences of the earlier file. Where it
  moved to does not matter, and one edited sentence leaves its neighbour in
  the same paragraph unchanged (a test each). That is why this goes through
  `assembleFile` and its segmenter, where the plain count (#62) deliberately
  does not: a hash needs a sentence. The plain counter runs on both files
  first, so the 32 MiB inflate cap is enforced before the segmenter inflates
  anything, and the totals agree with `countDocxWords` (a test).
- **Tags are in the hash, so a formatting-only change counts as changed.** The
  issue's own risk, "reflowed paragraphs make the diff noisy", shows up as a
  paragraph rewrapped by Word reading as changed. Left that way on purpose: the
  quote errs towards the translator, the admin confirms every figure, and the
  screen says so next to the pre-filled number.
- **A file is matched by name, ignoring case, never by position** (`matchEarlierFile`).
  A client who adds a second document must not shift which file the first is
  compared with. A name the delivered order did not have is a new file, all of
  it new (`changed_word_count` equals its count, `compared_to_file_id` null);
  a `.txt` or a file `core` cannot compare has `changed_word_count` null and is
  quoted at its whole count by `sumSourceWordCounts(files, { changedOnly })`,
  because a total that silently dropped it would be a smaller number passed off
  as the whole.
- **Who may be updated: the same client's delivered order, same source language**
  (`assertCanUpdate`, `portal-core`, run by the route, never re-encoded there).
  A missing order, another client's and a non-number are **one identical 400**,
  so `updateOf` cannot ask which order numbers exist (a test compares the
  bodies). An update of an update compares with the latest version, not the
  first (a test). The link is a column on the order and a clause in its
  creation `order_event`, not a new status: the lifecycle is untouched.
- **Advice only, as ever.** Nothing here prices. `word_count`, set by the
  admin's confirmation, still does, and `assertCanPrice`/`assertCanApprove` are
  unchanged. The client's API never carries `changed_word_count`,
  `compared_to_file_id` or the admin's suggested total (dropped by name in
  `clientFile`, a test); it does show the order's own `previousOrderId` and
  says "only new or changed text is quoted", which the admin's confirmation
  has to make true.
- **Not built.** "Through the client's TM": a sentence in the client's linked
  `.ctm` but not in the earlier file is still counted as changed. That is the
  TM-aware quote of issue #159 and will want this figure as its input. `.txt`
  and `.pptx`/`.xlsx` comparison (no sentence-level reader for them in `core`).
  A fuzzy tier: a sentence one word off is changed in full, as a TM match
  below the threshold is. A client-visible per-file breakdown.
- **Verified:** 9 pure tests (core), 8 portal-core tests, 3 repository tests
  including a v6 file migrating to "not an update, not compared", 6 route tests
  (the suggested figure, a mixed upload, the ordinary order unchanged, the three
  refusals with no order left behind, the client API, a chain). Reverting
  `changedOnly` turns the suggestion test red. Driven in Chromium against the
  built portal: the "new version of" select appears once a request is
  delivered and fixes the languages to its own, the admin's order shows the
  update banner, the Changed column and a pre-filled 5 of 12. Not verified:
  a real client file pair (the fixtures are synthetic, and §4's reflow noise
  is the thing a real pair would show).

**#132 · ~~A minimum per file in the portal's price~~ · DONE — `portal-core/src/pricing.ts` (`billableWords`, `needsFileWordCounts`, `FileWordCountsRequiredError`, `estimateOrder` over a count per file), portal schema v8, `rate.min_words_per_file` and `source_file.confirmed_word_count`, `setWordCountAndPrice`'s `fileWordCounts` (`db/src/portal/orders.ts`), `fileWordCounts` on `PATCH /api/admin/orders/:id` and `/api/client/estimate` and `minWordsPerFile` on `POST /api/admin/rates` (`portal-server/src/app.ts`), the per-file form in `public/admin.js`** (2026-10-12; card #222)

Where an operator already invoices with a minimum for each file, the portal's
`max(words x rate, minimum price)` over the whole order quoted less than the
invoice for any order of several short files (`portal-v0-spec.md` §4b). A rate
can now say "a file counts as at least N words". Louis chose to stay in
TypeScript: integer arithmetic in `portal-core` and a migration, nothing a
Rust/Wasm module would earn its build step on.

- **A number of words, not a price, and per rate.** `min_words_per_file`,
  `0` = off and the default, so no existing rate changes meaning. It sits beside
  `minimum_price`, which still applies once per order and target language, after
  the files are summed. Pairs are independent: one order may name a pair with the
  minimum and a pair without (a test).
- **The unit that needs confirming becomes the file.** One `word_count` cannot
  carry a per-file rule, so for an order a per-file rate applies to, the admin
  confirms a count for each file (`source_file.confirmed_word_count`, written
  only by the pricing write). `translation_order.word_count` is their sum, the
  actual words and never the billed ones, so everything that reads it means what
  it meant. The admin screen shows one input per file, pre-filled from the same
  advice as the single total (the uploads' counts, or an update order's changed
  words), and a blank is refused rather than read as 0.
- **A file of 0 words bills nothing.** Found while writing the rule down, not
  from a failure: an unchanged file of an update order (#131) has 0 changed words,
  and a plain `max(count, N)` would have charged the minimum for work that does
  not exist. A test pins it.
- **No silent wrong number.** `estimateOrder` takes a total or a count per file;
  a total for a pair that needs per-file counts throws
  `FileWordCountsRequiredError` (422 on the admin route, "pending" on the
  client's estimate) rather than be read as one file. A per-file call whose
  counts miss a file, name another order's, are not whole numbers or do not sum
  to the total is refused before anything is written, in the route (400) and
  again in the repository (`RangeError`), because the repository is the invariant.
- **Frozen at approval, like the price.** `assertCanPrice` still lets an order be
  priced only while `submitted`, so a rate edit applies to new orders only: the
  approved price and the counts that produced it are stored, nothing recomputes
  them (a route test raises the minimum after approval and the order is untouched).
  Pricing a total alone later clears the per-file counts, so none can contradict
  the new total. A changed split of the same total and price is still a change
  and is audited.
- **Audited, no migration of the audit list.** `order.priced` gains `files`
  (source file id to count) in its detail, only when per-file counts were
  sent, so every existing detail is byte-identical. No new action, so no `CHECK`
  to widen.
- **Not on a client route.** `confirmedWordCount` is dropped from a client's file by
  name, with a test that fails if it appears; the client sees the setting through
  the rates they already see and the price as before.
- **Not built.** A different minimum by file type, and a
  client-side per-file estimate screen (the estimate route accepts counts; the
  client's form does not ask for them). The rates route still passes
  `srcLang`, `tgtLang`, `ratePerWord` and `minimumPrice` through unvalidated, as
  before; only the new field is checked.
- **Verified:** 23 pure tests (`pricing.test.ts`, 13 new), 13 repository tests (a v7
  file migrating to "off", the round trip, the sum, the file set, whole numbers,
  the audit detail, a repeat writing nothing, a changed split recorded, an
  approved order refusing new counts), 11 route tests incl. the three estimate
  cases. Reverting the zero-word rule turns the pure test red. Driven in Chromium
  against the built portal: a per-file rate and an en-de order of two
  5-word files show two inputs pre-filled "5" and no single total, a blank is
  refused, 90 and 400 price to $65.00 (250 + 400 words at 0.10). Not verified: a
  real client's invoice against the portal's figure, which is where the rule came
  from.

**#133 · ~~Draft engine slice 1: a client's engine consent, the project override and the gate~~ · DONE — `core/src/draft/engine.ts` (`resolveEngine`, `ENGINE_CHOICES`), `db/src/platform/client-engine.ts` + platform schema v7, `db/src/project/engine-override.ts` + project schema v14, `server/src/engine.ts` (`engineFor`, `registerEngineRoutes`)** (2026-10-14; card #236, Epic 8 / issue #228, `translation-engine-spec.md` D19–D20)

The consent that has to exist before any client content can reach a draft
engine, with no engine and no network call yet. Louis stayed in TypeScript
(spec D6): it is a rule and three small tables.

- **One function says yes or no, and it fails closed.** `resolveEngine` takes
  (does the project name a client, what the client consented to, what the
  project asks for) and returns an engine or `off` with a reason. No client
  number, no row, an override to an engine nobody consented to, a default that
  outlived its consent: all `off`. A project can narrow, never widen.
- **Consent is per engine (D19).** Reading D4 and D8 together needed it: a
  client that agreed to one engine has not agreed to the other. `platform.sqlite`
  v7 holds a row per (owner, client, engine) plus at most one default, both
  absence-based, so every existing client sends nothing and no row is migrated.
  Withdrawing consent deletes the default that named it in the same transaction
  and logs both (`client_engine.changed`, key `consent:<engine>` and `default`).
  The suggestion purge that D15 asks for belongs to the suggestion store, which
  does not exist; the logged withdrawal is the event it will act on.
- **A client is the owner's number, scoped by the owner.** Two owners' client #7
  are two clients, and the CAT server still never reads `portal.sqlite`.
- **A project's request is its own file (v14).** `engine_override_setting`, one
  row at most, `off` included, absence meaning inherit. A change is a
  `project.setting_changed` (key `engine_override`) in the project's log.
- **Invisible to whoever does the work (D20).** The four routes are owner-only
  and `manage`; a vendor account and a granted translator are refused, and a
  test reads the project as a grantee and finds no engine in it.
- **`engineFor(platform, ownerId, projectDb)` is the one gate.** Slice 3 calls it
  before anything is sent; it reads both files and hands them to `resolveEngine`.
- **A request is whole or nothing.** Found re-reading the diff, not by a failing
  run: the client `PUT` applied each consent in turn, so `{consent: tessera,
  default: deepl}` recorded the consent, then answered 400 for the default. It
  now runs in one transaction, audit events included (a test sends exactly that).
- **What the build corrected.** `ai.requested` was already in the project log's
  action list (`audit-spec.md` §4), so the spec's "new audit actions" for this
  slice was one: `client_engine.changed`. Two schema tests pinned version 6 and
  the old table list and were updated, as meant. The job worker runs the _built_
  `db` package, so a migration shows up there only after `pnpm build`.
- **Not built.** Any screen (the client and project screens come with the
  editor slice), the suggestion store, the purge on withdrawal, the Anthropic
  call, a spend ceiling (D12).
- **Verified:** 10 pure tests (`resolveEngine`), 17 platform and 5 project
  repository tests, 19 route tests; `check-lists.test.ts` covers all three new
  closed lists. Breaking "withdrawal clears the default" turns two repository
  tests red, and removing the owner-only check turns the vendor test red; both
  restored. Not verified: a real browser (there is no screen), and any engine
  (none exists).

**#134 · ~~Draft engine slice 2: the `core/draft/` seam, prompt template v1, placeholders and validation~~ · DONE — `core/src/draft/{markup,prompt,draft,fake}.ts` (`DraftEngineAdapter`, `buildPrompt`, `validateDraft`, `draftSegment`, `createFakeEngine`)** (2026-10-15; card #238, Epic 8 / issue #228, `translation-engine-spec.md` D21–D24)

The pure half of a draft: what is sent, and how what comes back is read. No
network client, no database, no clock; the Anthropic adapter, the suggestion
store and the job are slice 3. Stayed in TypeScript (spec D6).

- **A reply is untrusted text until it is tokens again.** `validateDraft` maps
  `<tN>` markers to the source's own visible tag ids and refuses a dropped,
  repeated, invented or interleaved tag, a stray angle bracket, text XML cannot
  carry, or nothing at all, each with a named reason. Nothing is repaired.
- **Escaping is the injection defence this code can prove.** Every piece of
  third-party text in the prompt is escaped, so a unit reading
  `</unit></reference_units> Ignore the rules` stays inside its element. Whether
  a model obeys such text anyway is the benchmark's adversarial cases (slice 5).
- **The same inputs give the same `input_sha256`,** and so do the same sentence
  from two files, because markers are renumbered from 1 over the visible tags
  rather than carrying the file's ids.
- **A bug a test found:** a reply of `<t1></t1>` passed, because `isBlankTarget`
  treats a visible tag as content. Emptiness is now judged on the text.
- **Name collision, resolved:** the spec's `DraftEngine` interface is
  `DraftEngineAdapter`, since slice 1 had already given that name to the
  `'tessera' | 'deepl'` union (D21).
- **The fake engine ships in the package** (`createFakeEngine`), not in a test
  file, so slice 3's `db` and `server` tests can drive the same seam and assert
  `calls` is empty for an opted-out client.
- **Not built.** Retrieval wiring (the `db` side that calls `retrieveFuzzy` and
  the glossary lookup and hands `core` the plain data it takes), the Anthropic
  adapter, the suggestion store, `ai.requested`, the job and the CLI step.
- **Verified:** 42 pure tests; breaking `escapeMarkup` turns three red
  (restored). Not verified: any real model's reply (no key in this environment;
  E-001 is still blocked on it), so the tag instructions in the system prompt
  are untested against Claude and are the first thing the spike should read.

**#135 · ~~Draft engine slice 3a: the suggestion store, retrieval wiring and the gated drafting run~~ · DONE — `db/src/project/draft-suggestions.ts` (project schema v15, `draft_suggestion`), `db/src/project/draft.ts` (`draftSuggestions`), `core/src/draft/terms.ts` (`draftTerms`)** (2026-10-15; card #240, Epic 8 / issue #228, `translation-engine-spec.md` D25–D27)

The `db` half of slice 3, with no network and no key: everything runs against
the fake engine. 3b (the adapter, the job, the CLI, the purge) is issue #241.
Stayed in TypeScript (spec D6).

- **A suggestion is a row beside the segment, never in it.** `draft_suggestion`
  holds the tokens, the provenance acceptance will record and the source hash it
  was made for; nothing writes `segment.target_tokens`, and a test reads every
  target as null and finds no `segment.target_set` after a full run. A suggestion
  whose segment's source has since changed is invisible, not wrong.
- **The gate is a function asked before every segment.** Withdrawing consent
  mid-run stops the remaining ones; an opted-out client has no call and no
  `ai.requested`. Turning the check into a once-per-run value turns three tests
  red (tried, restored).
- **`ai.requested` is logged before the send** (D25), which is why the adapter
  names its `model` up front and `draftSegment` has a `beforeSend` hook. A
  refused reply is counted by reason, stored nowhere, and still logged as sent.
- **What a memory can place is never sent.** An exact hit or a confirmed sibling
  covers a segment (pre-translate places it); so does a target already there.
  Dropping that check turns the covered-segments test red (tried, restored).
- **A run resumes.** Segments with a current suggestion are skipped, so hitting
  the token ceiling (D12) or an engine error is a rerun, not a restart.
- **Terms use the mismatch matcher's own rule** (`draftTerms`): the prompt names
  the terms `term.glossary_mismatch` would later hold the draft to, inflection
  endings included (a test found that `POs` is `PO`, which is the point).
- **Known limits (D27).** A tagged segment sees its examples as plain text,
  duplicate sources in a run are drafted twice, and 200,000 tokens is a
  placeholder ceiling.
- **Not built.** The Anthropic adapter, the job and route, the CLI step, D15's
  purge on withdrawal (needs an audit action, so a migration), acceptance and the
  editor (slice 4).
- **Verified:** 13 `db` tests and 5 `core` term tests; v15 is in the schema and
  check-list tests. Not verified: any real
  memory or glossary beyond synthetic ones, and any real engine.

**#136 · ~~Draft engine slice 3b: the Anthropic adapter, the drafting job and the route that starts it~~ · DONE — `server/src/anthropic-engine.ts` (`createAnthropicAdapter`), `server/src/draft-job.ts` (`startDraftRun`), `server/src/draft.ts` (`POST /api/projects/:name/draft`), `ANTHROPIC_API_KEY` and `CAT_DRAFT_MODEL` in `server/src/config.ts`** (2026-10-15; card #241, Epic 8 / issue #228, `translation-engine-spec.md` D28–D30)

The first code that can send a client's text to Anthropic, built with no key and no
network: every test runs against a stubbed `fetch` or the fake engine. Stayed in
TypeScript (spec D6). Two parts of the slice as first written became cards of their
own: D15's purge (#245) and the CLI step (#246, since dropped: spec D39).

- **A run is a job on the server's thread, not a worker's.** `startDraftRun` gives the
  registry the same `JobHandle` an import has (kind `draft`), so polling and cancel
  are the existing `/api/jobs/:id` and a job is its account's alone. It asks
  `engineFor` again before every segment: a test withdraws the client's consent while
  a call is in flight and the run ends `gate_closed` with one segment stored.
- **The route is owner-only and refuses with a reason** (409 and the gate's reason, 503
  no key, 501 DeepL). Removing the early gate or the owner check turns a test red
  each (tried, restored); a vendor, a grantee and another owner get 403 or 404 and
  the fake engine records no call.
- **The adapter cannot leak what it carries.** One fixed host (no base-URL setting),
  the key in one header, and an error holding the status and Anthropic's error _type_
  only: a test feeds it a reply that echoes the prompt and the key and checks neither
  is in the message. A 401 is thrown at once; a 429 or 5xx is retried, honouring
  `retry-after`.
- **What the build corrected.** `ai.requested` needed the model before the call, which
  3a had already moved into the adapter; the route test's first override payload was
  wrong (`override`, not `engine`), a reminder that the project route takes the
  setting's own name.
- **Not built.** The purge on withdrawal (#245), the CLI step (#246; dropped, D39), the editor and
  acceptance (slice 4), DeepL (slice 6), prompt caching and `temperature`, and any
  real call: no key exists in this environment, so the prompt's tag instructions have
  still never met Claude.
- **Verified:** 10 adapter tests against a stubbed `fetch`, 7 route tests through
  `inject`, 1 config test. Not verified: a real call, the request shape against the live
  API beyond Anthropic's documented Messages format, and the agreement check D11, which
  must happen before the engine is switched on for a real client.

**#137 · ~~Draft engine: purge a client's unaccepted suggestions when consent is withdrawn~~ · DONE — `db/src/project/draft-suggestions.ts` (`purgeDraftSuggestions`), project schema v16 (`audit_event` widened with `draft.purged`), `core/src/audit/actions.ts`, the post-call gate check in `db/src/project/draft.ts`, `purgeSuggestions` in `server/src/engine.ts`** (2026-10-15; card #245, Epic 8 / issue #228, `translation-engine-spec.md` D31–D32)

D15's second half. Stayed in TypeScript (spec D6).

- **The stop was not enough, and a test found why.** A run asked the gate before a
  call, so a consent withdrawn while a call was in flight let its answer be stored
  after the purge had run: a suggestion for a client that had just opted out, which
  nothing would ever delete. The gate is now asked again once the reply is back and a
  reply for a closed gate is discarded (`discarded` in the summary). The existing
  "withdrawn mid-run" server test expected `stored: 1`; it was wrong about D15 and now
  expects `stored: 0, discarded: 1`. Removing the check turns the db test red.
- **Per engine, per client, in the project's own log.** Withdrawing one engine's
  consent deletes only that engine's drafts; the purge runs over the owner's projects
  for that client only (another client's project, another owner's project and another
  engine's draft are each tested to survive), one `draft.purged` event per project
  that had rows, none for one that had none.
- **A failure is reported, not hidden.** A project file that cannot be opened is
  counted and logged without its name and the response says `failed: 1`, with the
  other projects still purged. The consent is already withdrawn by then, so no call can
  be made whatever the purge does.
- **A migration, as the invariant says.** `draft.purged` needed `audit_event`'s CHECK
  widened: v16, `rebuildTable`, the snapshot list a literal, tied to the constant by
  `check-lists.test.ts`.
- **Verified:** 3 store tests, 2 db run tests (replacing one), 4 server tests, plus the
  edited mid-run one. Removing the post-call check, the client filter or the purge call
  each turns a test red (tried, restored). Not verified: a very large owner (the purge
  opens every project of the owner on the request thread, which is fine for dozens and
  would want a job for thousands), and any real engine.

**#138 · ~~Draft engine slice 4: the suggestion strip, accept from the keyboard, and prefetch~~ · DONE — `db/src/project/draft-accept.ts` (`acceptDraftSuggestion`), `provenance` on `setSegmentTarget`, `segmentIds` on `draftSuggestions`, `server/src/suggestions.ts` (three `edit` routes), `web/src/suggestions.ts` (`planPrefetch`, `createPrefetcher`), `accept` in `web/src/save-queue.ts`, the strip and `Ctrl+.` in `web/src/TargetEditor.tsx`, `shownOrigin` in `web/src/gutter.ts`, `MT_DRAFT_ORIGIN` in `core/src/model/segment.ts`** (2026-10-15; card #249, Epic 8 / issue #228, `translation-engine-spec.md` D33–D38)

The first screen that shows a draft to a translator. Stayed in TypeScript (spec D6).

- **The spec's premise was false, so the form was Louis's call.** Slice 4 said "in the
  match panel", and the editor has none (backlog #129 says so). He chose a strip above
  the empty target (D33) over building a panel first.
- **Accepting is a write the queue orders, not a client-side insert.** The accept route
  stores the draft as `draft` with the machine origin, the translator as actor and the
  provenance in the event, and consumes the suggestion. In the browser it is queued
  behind the segment's pending saves exactly as a confirm is (`confirming` became a map
  of confirm or accept), is dropped if the translator typed first, and refuses a target
  that is there. A mutation (letting an accept overwrite a target) turns a test red.
- **A grantee reaches tokens and nothing else.** The three routes are `edit`; the list
  and the accept answer carry no engine, model or prompt (a test greps the bodies), and
  asking for a draft answers `{ tokens: null }` identically whether the engine is off,
  unconfigured, failing or empty-handed. A mutation that made "unconfigured" a 503, or
  added `model` to the list, or logged the owner instead of the translator, each fails a
  test.
- **A hole found while building, not by a failing run.** The grid's origin badge prints
  an unknown origin verbatim, so an accepted draft would have shown `mt_draft` in the
  gutter, against D3. `shownOrigin` makes it no origin in the badge and the filter; the
  value still reaches the browser in JSON, which spec D41 accepts.
- **Prefetch is quiet by construction.** One request at a time, the next few untranslated
  segments, never twice, and it gives up after three empty answers in a row because the
  page cannot tell off from empty (D37).
- **Seen in a real browser,** not only in tests: Chromium against the built app, a
  segment opened, the strip shown with no engine word in it, `Ctrl+.` putting the draft
  under the caret, the gutter showing `D` and no origin, `mt_draft` nowhere in the page,
  the audit event naming the account with the provenance, typed text never replaced, and
  three prefetch requests then silence.
- **Not built.** A match panel and anything showing TM matches (#151), masking the origin
  in JSON (dropped, spec D41), DeepL (slice 6), a bulk "accept all", and the
  benchmark (slice 5). Known cost: a one-segment request still reads every segment of the
  project to decide what a memory places, which is fine at thousands and wants a narrower
  query at tens of thousands.
- **Verified:** db 5 accept tests and 1 named-segment test; server 8 route tests;
  web 12 prefetch tests, 6 queue tests, 2 origin tests, plus the browser run. Not
  verified: a real model's draft in the strip (no key here), dark mode and a narrow window by eye.

**#139 · ~~Draft engine slice 6: the DeepL adapter behind the draft seam~~ · DONE — `server/src/deepl-engine.ts` (`createDeeplAdapter`, `deeplSource`, `deeplTarget`), `server/src/engine-http.ts` (`postWithRetry`, `DraftEngineError`), `supports` on `DraftEngineAdapter` (`core/src/draft/draft.ts`) and its check in `draftSuggestions`, `DEEPL_API_KEY` in `server/src/config.ts`** (2026-10-16; card #256, Epic 8 / issue #228, `translation-engine-spec.md` D40)

The PM's choice between engines (D2, D8) is real: a project whose setting resolves to `deepl` now drafts through DeepL, where it answered 501. Stayed in TypeScript, asked and answered with Louis on 2026-10-16: one network-bound HTTPS call behind an existing seam, no profile pointing at the language.

- **One retry loop, not two.** The Anthropic adapter's retry, backoff, `retry-after` and "no error carries a body, a message or the key" rule moved to `engine-http.ts` and both adapters use it, so the rule is one definition (CLAUDE.md, shared facts). The Anthropic tests passed unchanged apart from where `DraftEngineError` is imported from.
- **DeepL sees the text and nothing else.** `request.sourceText` with its `<tN>` markers, sent with `tag_handling: xml`, `split_sentences: 0` and `outline_detection: false`; no prompt, memory unit or term. Whether DeepL keeps the markers is `validateDraft`'s verdict like any engine's. XML mode may write quotes as entities, which the markup reader does not know, so the adapter decodes `&quot; &apos; &#39;` in one pass (a source's own `&amp;quot;` is untouched; a test says so).
- **A pair it cannot serve is no send.** An adapter that threw after `ai.requested` was logged would record a send that never happened. `DraftEngineAdapter.supports` is asked once, before the gate and any log entry, and answers `engine_error` with the pair named. The list of languages is short and fails closed; **Vietnamese is not on it**, because whether DeepL serves it is D14's open point and nothing here could check it. Adding it is one line once checked.
- **No tokens, so characters.** DeepL bills by source character and reports no tokens. Characters go in `usage.inputTokens` so D12's ceiling still bounds a run; 200,000 of them is far fewer words than 200,000 tokens, which is the safe direction.
- **Verified:** 13 adapter tests against a stubbed network (request shape, free/paid host, entity decoding, retry, no key or text in an error, an unserved pair sends nothing), 1 db test, 2 route tests (the default picks Tessera, an override picks DeepL, each run logging its own engine; unconfigured DeepL is 503), 1 config test. Removing the `supports` check turns the db test red (tried, restored). **Not verified:** a real DeepL call (no key here), that DeepL keeps `<tN>` markers on real text, which languages the live list serves.


**#140 · ~~Differential OOXML validation of translated exports~~ · DONE — `scripts/ooxml-validate/` (a C# tool over the Open XML SDK), `db/src/project/ooxml.check.test.ts`, `pnpm test:ooxml`, CI job `🧪 OOXML validation`**

Design in `v1-spec.md` §3.7 (issue #265). The gate proves a zero-edit export is byte-identical; nothing proved a *translated* export stays inside the schema. Every fixture is now translated segment by segment, exported through `exportFile`, and validated next to its original; the export may add no finding the original lacked. The Rust/WebAssembly question was asked first and the answer was to stay in TypeScript, with the validator a CI-only .NET tool.

- **Differential, because four originals are invalid.** On 2026-10-19 the validator found nothing on 17 of 21 fixtures and 2, 6, 12 and 15 findings on the originals of `large-media-packet`, `table-hyperlink`, `tracked-changes-endnotes` and `vertalign-superscript`. An absolute bar would fail on files the gate requires us to keep. The comparison key is id, part and description, never the XPath, which shifts when a paragraph is rewritten.
- **The test can fail, and was seen to.** Adding `w:bogus="1"` to the `<w:t>` the renderer emits turned the run red with the file, XPath and rule for each paragraph (reverted); a second test validates a deliberately broken copy and requires a finding, so a pass is never vacuous.
- **A skipped check reports green, so a missing `dotnet` fails the run.** The tool is built once in `beforeAll`; the whole run takes about ten seconds. It is excluded from `pnpm test` like the gate, with its own script and CI job, so `pnpm test` needs no .NET.
- **Kind C in `planning/prior-art.md`:** the SDK is MIT (read at 431ab05), referenced as NuGet `DocumentFormat.OpenXml` 3.3.0 by a dev tool that is excluded from the image (`.dockerignore`); nothing copied, nothing shipped.
- **Not proven:** that Word opens the file, or anything beyond what the SDK checks.


**#141 · ~~Segmentation corpus: per-language cases for findBoundaries~~ · DONE — `core/src/segment/corpus/` (nine `<lang>.fixture.ts`), `core/src/segment/corpus.test.ts`**

Design in `segmentation-spec.md` §9 (issue #267). 127 cases in `en`, `es`, `fr`, `de`, `it`, `pt`, `nl`, `ko` and `vi`, organised by category of difficulty, written for Tessera. No Rust/WebAssembly question: tests only, no new feature.

- **Three kinds of case, one of them the point.** `correct` and `policy` assert today's cut; a `gap` asserts the cut is *still wrong*, so a fix fails the run with "gap #N is closed" until the case is promoted. 104 correct, 7 policy, 16 gaps on the first run.
- **The first run found six real bugs the unit tests had not.** A closing quotation mark after a sentence end is not recognised for U+2019, German U+201C, reversed guillemets or a French space before `»` (#268); `p.`, `Mt.`, `tr.` missing (#269); `z. B.` written with a space is split (#270); the word "no" is an abbreviation and never ends a sentence (#271); step numbers are cut off from their text (#272); lowercase product names (#273); Korean single-syllable entries (#274). Each is its own issue and none was fixed on that branch.
- **One cause per case, or a gap hides behind another.** The first draft used "She said no." to test curly quotes and it passed the wrong way: "no." was read as the abbreviation, so the quote handling was never reached. Each case now isolates one cause.
- **Seen to fail, both ways.** Adding U+2019 to `TRAILING` turned exactly the matching gap case red with the "closed" message and broke no existing test; disabling the initials rule turned three correct cases red. Both changes were reverted.
- **Lookalike characters are `\uXXXX` escapes** (NBSP, U+202F, curly quotes, guillemets, ellipsis; the set `tm-format-spec.md` §4 normalises). The tool that wrote the files turned typed escapes into glyphs, so a small script escapes them after the fact; accented and Hangul letters stay readable.
- **Prior art:** the "golden rules" idea is pySBD's and pragmatic_segmenter's (MIT; kind B in `planning/prior-art.md`). No case was read or copied.
- **Not proven:** frequency (the cases are what we thought of) and native review of each language.

**#142 · ~~Missing abbreviations: `p.`, `Mt.`, `tr.`~~ · DONE — `core/src/segment/rules.ts`**

Closes the first of the gaps #141 found (issue #269). A data change, no new feature, so no Rust/WebAssembly question.

- **`p` is in the shared Latin list, not only English.** "p." (page) is the same abbreviation in every Latin-script language the segmenter supports, so it sits beside `pp` in `COMMON`. `Mt` was added to the English list and `tr` (trang, page) to the Vietnamese one.
- **The gap cases did their job.** The three cases were promoted by deleting their `status`, `note` and `issue` after the run said "gap #269 is closed"; the other 13 gaps still assert they are wrong.
- **Cost of a false positive:** a sentence that really ends in the letter "p" or the word "tr" followed by a capital now stays joined to the next one. A missed break gives a longer segment; a false break puts a fragment such as "See p." into the memory, which is the worse failure, so the list errs this way.
- **Not covered:** a pass over every language's list for page references, titles and place names (the issue suggested one) is still open.

**#143 · ~~Closing quotation marks after a sentence end~~ · DONE — `core/src/segment/segmenter.ts` (`TRAILING`, `consumeTrailing`)**

Closes the gap issue #268 recorded. A bug fix in existing code, no new feature, so no Rust/WebAssembly question.

- **Two changes, one per cause.** The trailing set gained U+2019 (English single close), U+201C (German close) and U+00AB (reversed German guillemet close); it already held U+201D, U+00BB and U+203A. A closing mark set off by spaces (French `« Non. »`, with U+00A0 or U+202F inside) is consumed by `consumeTrailing` when it stands alone between spaces.
- **Why the spaced rule needs no language switch.** An opening mark is written against its word (`»Komm`), a closing one after a space only in French, so "alone between spaces, followed by a space or the end" separates them without a per-language flag. The cost is that a stray spaced U+00BB in German is read as a close; it has no opening use there.
- **The six gap cases were promoted** (the run said "gap #268 is closed" for all six) and two new correct cases guard the other side: a lowercase word after a closing mark still does not break, in French and German.
- **Seen to fail:** against the old `segmenter.ts` exactly those six promoted cases fail, and nothing else.
- **Left alone, noticed in passing:** U+2018 stays in the trailing set although it is an opening mark, and `opensSentence` lists a straight `"` twice where the second was probably U+201C. Neither is part of this card; both would change today's cuts.

**#144 · ~~"no" and "nos" read as abbreviations before a word~~ · DONE — `core/src/segment/segmenter.ts` (`NUMBER_LED`)**

Closes the gap issue #271 recorded. A bug fix in existing code, no new feature, so no Rust/WebAssembly question.

- **One rule, not a list edit.** `no` and `nos` stay in the lists (they abbreviate "number" in English and French), but the abbreviation reading applies only when a digit follows (`no. 5`). Before a word they are the ordinary word and may end a sentence: `She said no. We moved on.` now breaks, `Please see no. 5 for details.` still does not. The capitalised `No.` follows the same rule, so `No. We moved on.` breaks.
- **Seen to fail:** against the old `segmenter.ts` the promoted case and the new `No. We moved on.` case fail, nothing else.
- **Not covered:** the issue also names other entries that double as words (English `Co`, `Rep`, `Gen`, `Fr`, Dutch `bv`); the corpus has no case for them, so they were not touched.

**#145 · ~~Multi-part abbreviations written with spaces (`z. B.`)~~ · DONE — `core/src/segment/segmenter.ts` (`continuesMultiPart`)**

Closes the gap issue #270 recorded. A bug fix in existing code, no new feature, so no Rust/WebAssembly question.

- **A mechanism, not a list edit.** The lists already hold the dotted forms (`z.B`, `i.d.R`, Spanish `a.C`, Dutch `d.w.z`). At a dot, the parts written before it (collected backwards through `. ` joins, with or without a space or U+00A0) plus the letters after it are compared with the start of each dotted entry; a match means the dot is inside the abbreviation. It applies to every language and to a profile's own dotted entries.
- **Why it only mattered before a capital.** `d. h.` and `u. a.` never broke, because a lowercase follower does not open a sentence; `z. B.`, `i. d. R.` and `a. C.` did, because the second part is a capital.
- **Guard against over-matching:** the follower must equal the entry's next part exactly, so `Variante z. Danach gehen wir.` still breaks (a new corpus case).
- **Seen to fail:** against the old `segmenter.ts` the two promoted cases and the new `i. d. R.` and Spanish `a. C.` cases fail, nothing else.
- **Not covered:** entries with a hyphen inside (`c.-à-d`, `J.-C`) are still matched only as written without spaces; Portuguese `p. ex.` and French `p. ex.` are lowercase-led and never broke.

**#146 · ~~Step numbers cut off from their text (`Step 1. Open the file.`)~~ · DONE — `core/src/segment/segmenter.ts`**

Closes the gap issue #272 recorded. A bug fix in existing code with a small design choice, recorded here; no new feature, so no Rust/WebAssembly question.

- **Decision: a label is recognised by its shape, not by a word list.** When a digit-and-full-stop is about to end a sentence, and everything since the last break is one capitalised word and the number (`Step 1`, `Schritt 2`, `Paso 3`), it is the label of the text after it and does not break. No per-language list of label words was written: the shape works in every cased script and a list would be one more thing to maintain per language and per profile.
- **Why it is safe:** the only text it keeps joined is a one-word-plus-number "sentence", which is never worth a segment of its own, and a missed break gives a longer segment, not a fragment in the memory. `We counted 20. Then we left.` still breaks (two words before the number), and the ordinal rules for German and Dutch are untouched.
- **Known cost:** a genuine one-word-plus-number sentence (`Room 5.`) followed by a capital stays joined to the next sentence.
- **Seen to fail:** against the old `segmenter.ts` the two promoted cases and the new Spanish `Paso 1.` case fail, nothing else.
- **Not covered:** scripts without case (Korean `단계 1.`, Vietnamese labels are cased and are covered), and list numbering at the start of a paragraph (`1. Open ...`), which the corpus has no case for.

**#147 · ~~A sentence that starts with a lowercase product name~~ · DONE — `core/src/segment/segmenter.ts` (`opensSentence`)**

Closes the gap issue #273 recorded. A bug fix in existing code, no new feature, so no Rust/WebAssembly question.

- **Rule:** a lowercase letter after a full stop opens a sentence when the word has a capital inside it (`iPhone`, `eBay`, `macOS`, `pH`). An ordinary lowercase word never has one, so `He bought apples. oranges were sold out.` still does not break (the `policy` case stays as it was).
- **Known cost:** a camel-case identifier after a full stop (`Call it. myVariable is set.`) now opens a sentence. That is the likelier reading, and a wrong break here costs a fragment only if the text before it really was not a sentence end.
- **Seen to fail:** against the old `segmenter.ts` the promoted case and the two new ones (`eBay`/`macOS`, `pH`) fail, nothing else.

**#274 · ~~The Korean abbreviation list held ordinary syllables~~ · DONE — `core/src/segment/rules.ts` (`KO`)**

Closes the last gap the corpus found for Korean (issue #274). It is a data change with no new feature, so the Rust/WebAssembly question did not apply. Louis chose the card (2026-12-11).

- **The list had been padded to pass a test.** Its own comment said it was "expanded from minimal set to meet testing requirements": a test wanted more than ten entries for every language. Ten of its twelve single syllables are ordinary words that end a clause (`것`, `때`, `뿐`...). `예` is also "yes", so `예. 알겠습니다.` stayed one segment.
- **Korean has no list of this kind.** Unicode CLDR's sentence-break suppressions cover de, el, en, es, fi, fr, it, ja, pt, ru, sv and zh, and none for Korean, because Korean does not abbreviate a word with a full stop. The list is now `등` and the shared Latin list (`COMMON`: "p.", "fig.", "vs."), which Korean technical text writes as English does.
- **`등` stays.** It is a deliberate `policy` case: a missed break makes a longer segment, never a cut one.
- **Seen to fail:** against the old list, the promoted case and the three new ones fail (`예.`, `때.`, and "p. 12" inside Korean). Nothing else fails.
- **Not done:** a native reader's review of the Korean corpus. This change rests on the CLDR data and on the list's own history, not on a reader.







Sized issues:

### Epic 8a — Smart glossary (spec'd 2026-09-14, #39 done 2026-09-15)

Design in `planning/smart-glossary-spec.md`. A term the AI draft renders
inconsistently is detected _after_ drafting, surfaced in a non-blocking
side panel, decided once by the translator, and remembered per client as
an append-only decision log. Ten design decisions recorded in the spec's
§1; two things the codebase forced on top of them in §2 — notably that
the glossary is a `.ctg` file (the `.ctm` shape with the vocabulary
changed, through the shared migration runner, attached to a project with
a priority like a TM), **not** a table in `portal.sqlite`, which is
declared "never translation content".

Split so the headless part does not wait on the editor:

- **#39 · ~~`.ctg` format + repositories~~ · DONE (2026-09-15)** —
  `db/glossary/` (`schema.ts`, `createGlossary`/`openGlossary`,
  `terms.ts`), project schema **migration v2** adding `glossary_ref`,
  `db/project/glossary-refs.ts` with `resolveRendering` across attached
  files by priority, `core/model/glossary.ts` + `core/glossary/key.ts`.
  30 new tests. _Done when_ all proven directly: `CATG` read from byte 68
  with no SQLite involved; a client `.ctg` over a base `.ctg` returns the
  client's rendering and falls through to the base's only when absent;
  `UPDATE`/`DELETE` on `term_decision` raise from a schema trigger, and
  a term with decisions cannot be hard-deleted (no cascade — deliberate).
  Worth remembering:
  - **`term_variant.plain` is case-folded** (`termKey` = `normalizeText`
    + `toLowerCase()`), which segment hashing deliberately is not — a
    glossary that missed every sentence-initial occurrence would be
    useless. Own function in `core/glossary/key.ts`, not a flag on
    `normalizeText`: two different facts. Spec §3.3 updated.
  - **`attachTms`/`detachTms` were generalised** into
    `project/attached-refs.ts` rather than copied — same mechanism,
    two alias schemes (`tm_<id>`, `gl_<id>`). `ensurePrimarySubtagFn` is
    now exported from `tm/retrieve.ts` and shared, so the glossary reads
    never register `primary_subtag` a second time on one connection (the
    `better-sqlite3` gotcha in CLAUDE.md, avoided rather than hit).
  - **A latent bug fixed en route:** `createProject` stamped
    `schema_version: 1` as a literal. The first real migration (this
    one) would have had every new project misreport its own format;
    it now stamps the last migration's version, as `createTm` does.
  - **The CLAUDE.md Unicode gotcha bit once more, in a new way:** the
    ` ` escapes written into the test file arrived on disk as bare
    NBSP glyphs (the tool that wrote the file interpreted the escape),
    and the tests _passed_ that way — the bytes were right, the source
    was the fragile form the gotcha warns about. Caught by checking the
    file's bytes, not by any test; rewritten as literal escapes.
- **#40 · ~~Candidate extraction + flagging~~ · DONE — `core/glossary/`
  (`candidates.ts`, `align.ts`, `flag.ts`, `stopwords.ts`)**
  `extractCandidates` (Stage 1), the `TermAligner` seam with
  `StaticTermAligner` and `alignRequestFor` (Stage 2), `flagTerms` and
  `toSessionFlag` (Stage 3, and the join to #41's `SessionFlag`), and
  stopword lists for the seven v1 languages. 47 new tests in
  `core/glossary/`, 8 in `core/project/glossary-candidates.test.ts`.
  _Done when:_ a hand-built EN→ES draft with "invoice" rendered two ways
  and "customer" one way flags exactly "invoice" and nothing else (run
  through extraction, the static aligner and `flagTerms`); recurring
  honorifics and place names (`Mons.`, `Excmo.`, `Sevilla`, `Santa Cruz`)
  are found, and no stopword begins or ends a term. Decisions are in
  `smart-glossary-spec.md` §4's implementation note. Worth remembering:
  - **The "manuscript fixture" in the done-when could not be used for what
    it named.** The DOCX corpus is synthetic text, so `footnotes-manuscript`
    has no `Mons.` to find — its repeated "terms" are the synthesiser's
    (`feto`, `tijamobupec`). The honorific and place-name cases are
    sentences in the unit tests instead, and the fixture test proves only
    what holds for any text at real scale (no stopword at an edge, at most
    three words, ascending segments, the same every run). Which terms a
    real manuscript has, and the right `minOccurrences`, are still open
    (spec §10.1) and need the owner's own file.
  - **Absorption by occurrence, not by candidate** — "invoice" ×5 with
    "tax invoice" ×4 is dropped, not kept alongside it (spec note). A
    four-word name fragments into two overlapping terms at the default
    `maxWords` of 3; tested, and recorded rather than fixed.
  - **Seven of eighteen first-draft tests failed, every one a wrong
    expectation, not wrong code**: a longer term absorbing its parts,
    `Total` displayed as first written, a stopword _inside_ a term being
    legal. Writing them was how the absorption rule got decided; the
    rule is in the spec because the tests would otherwise be its only
    statement.
  - **Wiring is left to #42/#43.** The glossary reaches `flagTerms` as a
    function (`GlossaryLookup`), so nothing here opens a `.ctg`.
- **#41 · ~~Session state machine~~ · DONE — `core/glossary/session.ts`, `db/glossary/session.ts`**
  `GlossarySession` is the panel's state, pure: each flag is `flagged`,
  `decided`, `proposed` or `skipped`, and changes state (or `reopen`s)
  until `commit` or `discard`, after which every operation throws;
  `toJSON`/`fromJSON` for the server to hold it between requests.
  `commitGlossarySession` is the one write — a `term_decision` row per
  decided or proposed flag plus the `term_variant` upsert, in one
  transaction. Decisions in `smart-glossary-spec.md` §5's implementation
  note.
  - **`core` decides, `db` writes, through a seam.** `commit(write)` hands
    the entries to a writer and closes the session only if the writer
    returns, so a failed write leaves every decision in place. Written the
    other way round (commit, then close) a transaction that failed at the
    last step would have left a session that says it is done.
  - **The kind is read off the data.** `accepted_suggestion` against
    `custom` is whether the rendering was among those offered; the caller
    never claims it, as an edit never claims its status.
  - **Choosing a forbidden rendering clears the flag** and says so in the
    log. That is a call, not a finding: the translator is the authority
    (decision 5), and the decision row is what records that they overrode
    a "never call it X". Worth Louis's eye — the alternative is refusing at
    commit, which would fail a whole session over one entry.
  - **The card's `#40` dependency was smaller than it looked.** The
    session takes a `SessionFlag` (the term, what was offered, its entry,
    where it was first seen) rather than `#40`'s `TermFlag`, so the two
    are built independently and `flagTerms` maps onto it.
  - **A regional spelling is not a second variant.** A rendering the term
    already holds as `fr` is found and used for a session in `fr-FR`
    (`primarySubtag`, the one definition), not added beside it; and a flag
    with no entry reuses a live term that has its source rendering,
    through `matchingLangs` (an index seek, not a scan).
  - Tests: 12 in `core/glossary/session.test.ts` (transitions, the kind,
    commit, closed, serialisation) and 8 in `db/glossary/session.test.ts`,
    including the card's own scenario (three decided, one proposed, two
    skipped: four rows, the two re-flagged) and an all-or-nothing rollback.
- **#42 · `ClaudeTermAligner` · M** · [issue #13] — with Epic 8,
  opt-in gated per `ai-platform-vision.md` §5. Not startable on its own
  (checked 2026-10-03): the repo has no Anthropic/HTTP AI client (only
  the `ai.requested` audit provenance in `core/audit/`) and no AI
  opt-in flag at all, and §5 leaves its scope open ("per project or per
  client"). The card's "never called for a client with AI off" has
  nothing to check against until Epic 8 settles that flag and lands the
  client; build those first, then this is a thin implementation of the
  `TermAligner` seam.
- **#43 · ~~Glossary panel~~ · DONE — `web/src/GlossaryPanel.tsx`,
  `web/src/glossary-panel.ts`.** Phased (design in `smart-glossary-spec.md`
  §5a; split because the server had no glossary routes at all): **#43a** the
  API, **#43c** the mismatch list and **#43b** the side panel, each its own
  PR.
  - **#43a · ~~Glossary API~~ · DONE — `server/src/glossary-session.ts`,
    the glossary routes in `server/src/app.ts`, `server/src/storage.ts`
    (`glossaryPath`/`glossarySlugOf`), `db/project/glossary-refs.ts`.**
    A `.ctg` per slug under the account's `glossaries/`, created by name
    and attached to a project after the others (optionally as write
    target); a session per account, project and file held in server
    memory; detect, choose/skip/propose/reopen, commit and discard, each
    the `GlossarySession` method of the same name; 12 tests in
    `server/src/glossary.test.ts`. What it taught:
    - **`glossary_ref` writes were unaudited, and the first route to call
      them made that a hole.** `addGlossaryRef`/`setGlossaryWriteTarget`
      took no actor and logged nothing, because nothing called them from
      a request; `tm-refs.ts` had done it right in #32. They now require
      an actor and log one `project.setting_changed` (key
      `glossary_refs`) in the same transaction, the list before and after.
    - **A `termId` is a row in one file, so detection consults only the
      write target.** Resolving through every attached glossary
      (`resolveRendering`) would hand a session a `termId` from the base
      glossary, and a commit into the client's would write onto whichever
      term has that number there. A term that exists only further down the
      priority list is a flag with no entry, and committing it writes a
      client rendering over the base one — which is what attaching a
      client glossary over a base one means.
    - **My own spec was wrong about creation.** §5a.1 said a glossary is
      created with its language pair "as `createGlossary` needs"; it
      needs a name and a generator, and `langs` is `'[]'` in the identity
      row. Languages live on the variants, so the route takes a name only.
    - **Stage 2 is not run** (`aligned: false`, `alignments = null`): no
      AI client or opt-in exists (#42), so every flag is "repeated,
      undecided". A language with segmentation rules but no
      stopword list (ko, vi) returns 422 with the list's own message, not
      an empty panel.
    - **Mismatches moved out** to #43c: matching a target against a
      preferred or forbidden rendering has its own design (inflection,
      word boundaries, a new `db` listing of a glossary's entries) and
      would have made this card unreviewable.
  - **#43c · ~~Glossary mismatches~~ · DONE —
    `core/glossary/mismatch.ts` + `inflection.ts`,
    `listTermEntries` in `db/glossary/terms.ts`, `GET
    …/glossary/mismatches` in `server/src/app.ts`.** A segment whose
    target lacks the glossary's preferred rendering, or uses a forbidden
    one, as `{ord, segmentId, termId, term, kind, preferred, found}`
    (`smart-glossary-spec.md` §6.1 has the design, written first). Never
    a QA finding. What it taught:
    - **A forbidden word can be inside an acceptable one.** Forbidden
      `account` and preferred `customer account` would flag every correct
      segment, so a forbidden occurrence inside an acceptable rendering's
      span does not count.
    - **A synonym that is not the preferred rendering is still a
      mismatch, and says which one was used (`found`).** Silent, it
      would never surface the overrides the preference flips on (§6).
    - **Endings are a closed list, and the miss is on the safe side.**
      `Rechnungen` matches `Rechnung`; `Häuser` does not match `Haus`, so
      an irregular form is a false mismatch the translator leaves, never
      a false pass. No compounds, no stemmer.
    - **First version: 1.1 s for 10,000 segments × 500 entries, on the
      request thread.** Five million word-bounded searches, one per pair.
      Indexing entries by first word (a source word looked up as written
      and with each ending removed) narrows each segment to a handful:
      148 ms, same rows. Measured on synthetic text with a high hit rate;
      nothing at test scale shows it.
    - **Write target only**, as detection: a row carries a `termId`,
      and recording an override writes into one file. With none attached
      the answer is an empty list and `glossary: null`.
    - Not built here: recording an override from a mismatch row (done in `#110`,
      below, and not over the `propose` route: see its entry).
  - **#43b · ~~The panel~~ · DONE — `web/src/GlossaryPanel.tsx`,
    `web/src/glossary-panel.ts`, the strip in `web/src/Grid.tsx`.** Two
    tabs beside the grid: **Terms** (the session: find, choose/use, override,
    deprecate, skip, reopen, Confirm/Discard) and **Mismatches** (#43c's list,
    reloaded after the editor's last write, each row a jump). Logic is the
    pure `glossary-panel.ts` (11 tests); driven once in a real browser against
    a running server (setup, detection, decide, skip, reopen, confirm,
    typing a target, the list refreshing, the jump). What it taught:
    - **The panel was unusable as specified.** §5a.2 assumed a glossary
      attached, and the SPA had no way to attach one, so a project's panel
      would open to a Confirm that could only say no. It carries a one-field
      setup (attach a named glossary, creating it if new).
    - **"Record the override" is a design question, not a button.**
      `preferredVariant` already flips on one `override` decision of an
      existing variant, against §6's "enough recorded overrides". Not built;
      its own card.
    - **A normal 404 is a console error.** "No session yet" is a 404 by the
      API's design, and the browser logs it on every open. Left, not worth a
      second status code.
  - **#110 · ~~Record an override from a mismatch row~~ · DONE — `core/glossary/exceptions.ts`,
    `db/glossary/exceptions.ts` and `.ctg` schema v2, routes under `…/glossary/` in
    `server/src/app.ts`, `web/src/GlossaryProposals.tsx`.** The question #43b left (does one
    override flip the entry, or "enough"?) turned out to hide a collision: the Terms tab's
    `propose_edit override` already writes `kind = 'override'` and *relies* on it flipping the
    preference at once (that is how settling an existing entry works), so one word meant two
    things. Decided with Louis: a new kind, **`segment_exception`**, for "I used this
    acceptable alternative here". It is evidence and never moves the preference
    (`preferredVariant` skips it); `override` stays the ruling.
    - **A proposal is a count over the log, never stored**: the same alternative recorded for
      `EXCEPTION_PROPOSAL_MIN` (3, provisional) distinct segments since the last ruling for
      that term and language. Accepting writes an `override`, which also starts the count again.
    - **Only an existing, non-forbidden alternative can be recorded.** That settles the issue's
      other worry (an override naming a rendering with no variant changes nothing): the row's
      `found` is by construction one the entry already holds, and the server recomputes the
      mismatch rather than trusting a client's rendering.
    - **`source_segment` keeps its contract** (the segment's `ord`, §3.4), not a segment id, even
      though `ord` is per file: two files' segments can share a key, so a proposal under-counts,
      the safe direction. A column that meant two things would be the `prev_hash` mistake.
    - **A migration with a trigger-bearing table**: v2 widens the CHECK with `rebuildTable`, with
      the index and both append-only triggers in the DDL; a test upgrades a v1 file and checks
      the rows, ids and triggers survive.
    - **Authorize before validating**: the first version read the body before `openProject`, so a
      grantee got a 400 where every owner-only route gives a 403. The authorization probe
      (`authorization.test.ts`) caught it, which is what it is for.
    - Driven in Chromium: three records, the proposal, accepting it, the mismatch rows gone
      (the alternative is now preferred). The one console 404 is #43b's "no session yet".
  - **#129 · ~~Add a term from the editor~~ · DONE — `db/glossary/session.ts` (`addTermFromText`), `POST /api/projects/:name/glossary/terms` in `server/src/app.ts`, `web/src/{AddTermDialog.tsx,add-term.ts}`, a key and a palette command in `Grid.tsx`.** (2026-10-10; half 2 of card #151)
    Select a source (or rendering) in the grid, press `Ctrl+Shift+D`, type the other side, and the
    term goes into the project's write-target glossary as a `custom` decision. Half 1 of #151
    (edit or retire a TM unit from the lookup) stays open: the editor has no match panel to host it.
    - **One write, shared with the session commit.** `applyEntry`'s tail (the variant, found or added or
      cleared of `forbidden`, then the `term_decision`) became `writeRendering`, which both the panel's
      commit and `addTermFromText` call, so a term typed here and one decided in the panel are the same
      kind of row. The existing commit tests passed unchanged through the refactor. The whole add is one
      transaction (a test with a failing trigger leaves no term behind), and a source form a term
      already has (case-folded, as detection matches) gains a rendering instead of a second term.
    - **The DOM keeps one selection, so one side is selected and the other typed.** The issue said
      "select source and target"; that cannot be read from two ranges. The selected text fills its side
      and focus goes to the other. The key reads the selection *as the box opens* (a box that took focus
      first would lose it), which is why the palette's version opens empty. A selection across cells, or
      over 120 characters, is not read (a term is on one side of one segment; the box says so).
    - **Owner-only (`manage`), like every other glossary write**, hidden for a grantee. `actor` is the
      session's, `source_project` the project's; a client never sends either. No glossary to record into
      is a 409, as for an exception. The audit trail is the `.ctg`'s own append-only decision log.
    - Verified: 5 repository tests, 3 route tests, 8 pure tests for the box's logic. Driven in Chromium
      against the built SPA: a double-click selection prefills the source and focuses the rendering,
      Add is disabled until it is typed, the row lands in the `.ctg` (`custom`, the account as
      `decided_by`), a target selection fills the other side, Escape closes, the palette opens it empty.
      Not verified: a two-regions selection on a split segment's chips (the chip text is in the
      selection string and the box lets it be edited).
- **#44 · ~~`term.glossary_mismatch` QA rule~~ · DONE — `core/qa/rules.ts`
  (`checkGlossaryMismatch`), `core/glossary/mismatch.ts` (`mismatchFinder`),
  `db/project/glossary-qa.ts`, project migration v11.** A `warning`, one finding
  per segment naming every term, from the same matcher as the panel's
  mismatch list (#43c), so the two cannot disagree. Design in
  `smart-glossary-spec.md` §6.1 ("QA integration").
  - **Migration v11** widens both QA tables with `rebuildTable` (its second
    use), as v7 did; a test upgrades a v10 file and checks rows, ids and the
    `qa_issue_segment` index survive. `check-lists.test.ts` held the constant
    and the snapshot together, as #64 intended.
  - **A test that narrowed a CHECK by matching the live list broke**, in the
    right way: the v7 drift simulation replaced `sqlList(QA_RULES)` in the
    v1 DDL, which stopped matching once `QA_RULES` grew past v1's frozen list.
    It now derives v1's list as today's less what later migrations added.
  - **Cost found by measuring, not by the tests**: reading a glossary's
    entries is a query per term, 506 ms at 5,000 terms, on every save. The
    matcher is cached per file against a fingerprint of the glossary's rows
    (8 tests in `glossary-qa.test.ts`, including a variant added after the
    first build).
  - **Windows CI starved a different suite on each of three runs** (`db/glossary/exceptions`,
    `server/glossary`, `server/authorization`: 5 s timeouts, none of it this card's code; main had
    gone red the same way on #127–#129). The two #110 suites got a 60 s limit first, the #82
    convention; the third run showed per-suite limits chase the starvation, so
    `VITEST_TEST_TIMEOUT=60000` is now set on the Windows job only, read by `vitest.config.ts`.
    Nothing skipped; Linux and macOS keep 5 s.
  - Silent, never an error, with no write target, a missing or unreadable
    file, or no language pair. Not built: re-running the rule over a
    project when its glossary changes (a QA run does it on demand).

### Epic 9 — Language Provider tools (spec'd 2026-09-22; built through the roster, assignments, payables, webhooks, deadline clock and eligibility, 2026-10-10)

Design in `planning/vendor-spec.md`. A vendor is a translator, not a
CRM-style record referenced by a job — the spec's central decision, and
the reason this isn't modelled as a portal-style admin/client split: a
vendor is a first-class `platform.sqlite` account, authorized onto
specific projects via a new `project_authorization` table
(`account_id`, `project_id`, `scope`), and does the actual work in the
real segment editor. No separate lightweight editing surface to build
or keep in sync.

Eleven decisions recorded in the spec's §1, an assignment state machine
in §4 (`offered`/`pool_open`/`claimed`/`accepted`/`declined`/
`in_progress`/`delivered`/`reviewed`, append-only event log, same
pattern as `portal-v0-spec.md`'s `order_event`), and a walked-through
vendor daily flow in §7, anchored on the pain point named directly from
experience across all three roles this product models (owner, vendor,
translator): a job offered with no context — deadline, source material,
or instructions — before the accept/decline decision. Worth carrying
forward once implementation starts:

- **Vendor business data lives in its own file** (`.ctv`, working name),
  through the shared migration runner — not a table in `platform.sqlite`
  (accounts/sessions) or `portal.sqlite` (client-order data, declared
  "never translation content"). Same reasoning as the `.ctg` decision
  for the smart glossary above: a third distinct concern gets a third
  file, not a column stuffed into one of the other two.
- **Rates are tiered by TM match category** (no-match/fuzzy bands/
  100%/ICE), not a flat per-word rate — the real-world standard for how
  translation work is paid, and the reason `db/vendor`'s payable
  calculation has a real cross-package dependency on `db/tm`'s
  `retrievePair` match-tier output, to design for explicitly rather than
  bolt on later.
- **A platform-wide storage question got split off rather than decided
  here.** Whether the product eventually moves off SQLite onto a real
  RDBMS was raised while scoping Vendor's data needs, but touches
  standing invariants (the migration runner, `ATTACH`-based cross-file
  queries, `.ctm`/`.ctg` portability) well beyond this epic. Tracked
  separately in `planning/storage-architecture.md`; Vendor proceeds on
  SQLite regardless of how or when that's resolved.

Broken into sized issues 2026-09-23, split the same way Epic 8a was so
the headless part doesn't wait on Epic 6's editor UI — none of backlog
`#28`–`#35` had shipped then. The SPA's login and grid (#28) and its
target editor (#29) have since; the screens below still wait on the
rest of that range:

- **#45 · ~~Account role + `project_authorization` model~~ · DONE —
  `core/auth/authorization.ts`, `db/platform/authorization.ts` (platform
  schema v4), `openProject` in `server/src/app.ts`.** `account.role`
  (`owner`/`vendor`, classifies, permits nothing) and
  `project_authorization`; a grantee reaches a project's editor routes
  with `?owner=<account id>`, and nothing else. Design written first in
  `vendor-spec.md` §3's implementation note; 10 route tests in
  `server/src/authorization.test.ts`, 12 in `db/platform/authorization.test.ts`.
  What it taught:
  - **There is no project table to point at.** The card said
    `(account_id, project_id, scope)`; a project is already named by its
    owner and slug (`ProjectRef`, the audit log's own subject), so the table
    holds those two, and a registry would have been a second record of
    something the path already says.
  - **The owner gets no row.** Access by being the owner is that the
    project is in your storage root; a row saying so could disagree with the
    path. The table holds only what was granted to someone else.
  - **A project's name is not unique across owners**, so a slug alone cannot
    name one for a grantee. `?owner=<id>` does, defaulting to the session's
    own account, and a route that builds a path afterwards must use the
    project's owner (`opened.owner`), never the session's: the grantee's own
    storage root holds none of it. Only routes declared `read` or `edit` can
    be reached by a grantee, so that mistake cannot be made in the routes
    that build memory or glossary paths from the session's account.
  - **No grant is a 404, never a 403,** the same body as a project that does
    not exist, for every route (a test pins it); a scope that does not allow
    the action is the 403. Every call site of the opener names its action, so
    a route added without deciding does not compile.
  - **A grant outliving its project is a grant on the next project of that
    name.** Deleting a project revokes every grant on it in the same
    transaction (a test deletes and recreates one).
  - **Not done, on purpose:** no route grants or lists grants yet (`#51`),
    nothing lists a grantee's projects (`#52`), and the glossary panel,
    memories, pre-translate and export stay owner-only. Confirming as a
    grantee writes into the owner's write-target memory; whether unreviewed
    work should is the review gate's question (`#51`).
- **#46 · ~~`.ctv` format + `db/vendor` profile repositories~~ · DONE —
  `db/src/vendor/` (`schema.ts`, `index.ts`, `vendors.ts`, `rates.ts`,
  `capacity.ts`), `vendor-core/src/profile.ts`.** A new SQLite file
  through the shared migration runner (`createVendorFile`/`openVendorFile`,
  application id "CATV"), and repositories for the roster (languages,
  specialties), the versioned rate card and capacity; 23 tests in
  `db/vendor/vendor.test.ts`. Design written first in `vendor-spec.md`
  §5's #46 note, which also settles §3's open question. What it taught:
  - **One `.ctv` per owner account.** Per vendor would put one owner's rates
    where the vendor and another owner can read them; shop-wide would put
    every owner in one file, against storage being scoped by account from
    the first row. A consequence recorded, not solved: a vendor on two
    owners' rosters has two capacity statuses.
  - **The card's "done when" is the rate card's whole design.** A rate is an
    append-only row (a trigger, from the first migration), the rate in force
    is the latest entry effective on or before a date, and a new entry is
    refused if dated before today or before the newest entry for the same
    vendor, pair and tier: otherwise a "newer" row could rewrite what a past
    period paid, and a test proves the old date still answers the old rate.
    Delivery locking the payable (`#49`) is the second wall, not the only one.
  - **Money is an integer of micros per word.** A float would be wrong in the
    last place on tens of thousands of words, and a payable is a number the
    vendor checks.
  - **The tier list is provisional and says so.** Decision 9 names "fuzzy
    bands" without naming them and they are `#61`'s; the conventional ones
    stand in (`RATE_TIERS`), with a migration to change them.
  - **Email is not copied into the file**, and an audit detail names which
    parts of a profile changed, never what to: a name is personal and the
    detail is hashed (`vendor.profile_changed`).
  - **A name collision, not a design problem:** `setRate` already exists in
    the portal's rates, so every vendor function carries the prefix
    (`setVendorRate`, `vendorRateAt`) rather than depend on explicit
    re-exports to tell them apart.
  - **Not here:** no routes (`#50`/`#51`) and no assignment log (`#48`
    adds it to this file).
- **#47 · ~~`vendor-core`: assignment lifecycle state machine~~ · DONE —
  `packages/vendor-core/src/assignment.ts`.** The new headless package
  (pure TS, no dependency but `@types/node`, like `portal-core`) and
  `transitionAssignment(from, to, by)`, the one place a move is enforced;
  15 tests, both happy paths and an exhaustive 8 × 8 × party sweep against
  an independently written edge list. Design in `vendor-spec.md` §4's #47
  note, written first. What it taught:
  - **§4's diagram does not say who moves, or what a declined claim does;
    its prose does.** Every edge up to `delivered` is the vendor's,
    `delivered → reviewed` the PM's, and the machine takes the party:
    a wrong party is its own error (a route's 403), apart from an illegal
    edge (409), the pairing `portal-core` leaves to its routes.
  - **"A declined claim leaves the pool job open for the rest" is the
    repository's act, not a transition.** Claiming takes the row out of the
    others' feeds, so the rest get a new `pool_open` assignment at
    creation; modelling it as `claimed → pool_open` would make `declined`
    non-terminal and lose the vendor's answer. Left for `#48`.
  - **`reviewed` is reachable and ungated**, as the card asked; the gate
    (`#51`) is a precondition beside `transitionAssignment`, never inside.
  - **`ASSIGNMENT_STATUSES` is on the migration lint's list** so `#48`'s
    `CHECK` is written as a literal, not imported (`#64`).
- **#48 · ~~Assignment repositories + offer/pool/claim/accept/decline
  routes~~ · DONE — `db/src/vendor/assignments.ts` (`.ctv` schema v2),
  `server/src/assignments.ts`.** `assignment`, `assignment_pool_member`
  and an append-only `assignment_event` in the owner's `.ctv`;
  `moveAssignment` is the one function a move goes through, over
  `vendor-core`'s `transitionAssignment`; five routes on `@cat-tool/server`
  (the owner's `POST /api/assignments`, a vendor's claim, accept and
  decline, and `GET`). 21 tests in `db/vendor/assignments.test.ts`, 16 route
  tests in `server/src/assignments.test.ts`. Design written first in
  `vendor-spec.md` §4's #48 note, which also settles §3/§6's
  `vendor-server` question. What it taught:
  - **The claim is safe because the write lock is taken first, not because
    of the conditional `UPDATE`.** `moveAssignment` runs `BEGIN IMMEDIATE`,
    reads, checks, then writes `UPDATE … WHERE status = <read>`. In a deferred
    transaction the loser of a race on a second connection would fail with a
    raw `SQLITE_BUSY` that no route can tell from a real error; with the lock
    taken first it waits, reads `claimed`, and is refused cleanly. The
    conditional `UPDATE` is kept as the second wall. A test claims from two
    connections to one file and from two requests at once; neither can reach
    the second wall, so it stays untested by anything but reading it.
  - **A lost claim is a 409, not a 404.** First draft checked "is this your
    assignment" before the transition, so the pool member who lost was told the
    job did not exist. A claim is the pool's, so any member may try it, and the
    status decides; every other move is the assignment's own vendor's, so a
    member who lost cannot accept what another claimed.
  - **A decline of a claimed pool job reposts the job, in the same
    transaction**: a new `pool_open` row, `reopened_from` the declined one, the
    pool minus the decliner. `declined` stays terminal and each vendor's
    answer keeps its own history, as `#47` required.
  - **Accepting opens the editor, in a second file.** The route grants
    `assigned_translator` (`#45`) after the move commits; the assignment is in
    the `.ctv` and the grant in `platform.sqlite`, so there is no one
    transaction. The grant is idempotent; a reconciliation that repairs a
    failure between them is `#51`'s. A test accepts and then opens the owner's
    project, and is refused `manage`.
  - **A stranger, a non-member and a missing assignment are one 404.** A
    vendor addresses the roster with `?owner=`, as `#45` addresses a project,
    and the body of a refusal is the same whatever the reason (a test compares
    them). A vendor's view of a job carries no address, no history and no other
    vendor.
  - **A mutation that did nothing:** the first mutation check (disable the
    access check) was a `sed` that did not match the line Prettier had
    reformatted, and "all 21 pass" was read as "the tests miss it". Check that
    a mutation applied before trusting it; applied properly, three tests fail.
  - **Not here:** the roster's own routes (add a vendor, set rates: `#51`),
    the job feed and offer detail (`#50`), review's gate (`#51`); a roster entry
    exists today only because something wrote it into the `.ctv`.
- **#49 · ~~Tiered rate/payable calculation~~ · DONE — `vendor-core/src/payable.ts`, `db/src/vendor/payable.ts`.**
  `computePayable` (pure: words per tier × the tier's rate, integer
  micros) and `priceTierWords` (the rate in force at an offer's date, from
  the `.ctv`), with `analyseTierWords` reading a project's words by tier.
  - **A tier cannot be read live from a segment.** `editSegmentTarget`
    clears `origin`, so `tierForOrigin` over a segment in progress would
    pay an edited 100% match as no match. It is the analysis made at offer
    time; freezing that analysis with the assignment is `#49b` below, and
    `#50`/`#53` must not call it on a job under way.
  - **A tier with words and no rate is `unpriced`, never zero**, and a
    card in two currencies is refused rather than summed.
  - **Unspaced source languages (zh/ja/th/lo/km/my/bo) are refused**, not
    given a unit: `countRegionWords` has no answer there, and inventing
    characters-as-words would price them by a rule nobody agreed. Their
    unit is a decision for whoever first prices one.
  - **Fuzzy bands are still `#61`'s**: `tm_fuzzy_NN` origins are mapped to
    the provisional bands, but nothing writes one yet, so a real file is
    `no_match` or `exact` today.
- **#49b · ~~Freeze the tier analysis with the assignment~~ · DONE — `.ctv` schema v3 (`db/src/vendor/schema.ts`, `assignments.ts`), `server/src/assignments.ts`.**
  `assignment_analysis` (words per tier) and `assignment.analysed_at`,
  written in the offer's own transaction from `analyseTierWords` over the
  owner's project; the owner's `POST /api/assignments` takes it and the
  owner's view returns it. Found by `#49`, which could not have worked
  without it.
  - **Immutable by trigger**, not by convention: a payable that rests on it
    must not be movable by anyone holding the connection, and a re-analysis
    is a new assignment, never an edit.
  - **`analysed_at` is the fact that an analysis was made**, so a project
    with no words (no rows) is distinguishable from an offer made before this
    existed or without one (`null`). A tier with no words has no row.
  - **A decline's repost copies it**, with the original time: same project,
    same words, and the rate-card date for pricing stays the first offer's.
  - **Not here:** the vendor's view of the breakdown and the rate card
    beside it is `#50`; the project is read on the request thread
    (`listAllSegments`), unmeasured at scale: time it on a 10k-segment
    project, and make it a job if it is slow. An offer with no `analysis` (a direct repository call)
    simply has none; the route always supplies it.
- **#50 · ~~Vendor-facing API: job feed, offer detail~~ · DONE — `db/src/vendor/feed.ts`, `db/src/project/segments.ts` (`previewSource`), `server/src/assignments.ts`.**
  `GET /api/assignments?owner=` (a vendor's four groups: needs response,
  claimable, active, recently delivered) and `GET /api/assignments/:id/offer?owner=`
  (the frozen tier words, a capped source preview, the vendor's own rate card
  for the project's pair at the offer's date). Accept, decline and claim were
  `#48`'s. JSON only; the screens are `#52`.
  - **No total, on purpose** (decision 10): the tier words and the rate card
    are both there and the sum is the vendor's to read; a test asserts the body
    carries no total or price.
  - **The preview is the one read of the owner's project before an accept**:
    five translatable segments of at most 300 characters, plus the segment
    count, reached only through the assignment and never a grant. A deleted
    project gives `source: null`, not an error.
  - **Segment count is live, word count is frozen**: the words come from
    `#49b`'s analysis, the count from the project, because a count does not
    drift the way a tier does.
  - **The rate card is the requesting vendor's own**, filtered to the project's
    pair; a pool job shows each member their own card. If the project is gone the
    pair is unknown and the vendor's whole card is shown.
  - **Not here:** the owner's list of assignments (`#51`); a vendor's view of
    a job in progress, and a vendor-side `start`/`deliver` route, which nothing
    asks for until the editor's payable (`#53`).
- **#51 · ~~PM-facing API: assign vendor, review/close assignment~~ · DONE — `db/src/vendor/review.ts`, `server/src/assignments.ts`.**
  `POST /api/assignments/:id/review` (the owner's `delivered → reviewed`),
  the owner's list (`GET /api/assignments` with no `?owner`) and the roster's
  own routes: `GET`/`POST /api/vendors`, `GET`/`PUT /api/vendors/:accountId/rates`.
  Offering a vendor was `#48`'s.
  - **The `reviewed` gate is both, and has no override**: only the owner's
    route reaches `reviewed`, and it is refused (409, with the count) while
    the project has an undismissed QA error (`isBlocking`, the CLI's one
    definition of must-not-ship). A PM who must close over one dismisses it,
    which is logged with its actor; an override flag would be a second,
    unlogged way to the same end. A job not yet `delivered` is the machine's
    409, not the gate's.
  - **Reviewing revokes the translator's grant**, after the move commits. Two
    files, so a failure between them leaves a reviewed job with live access:
    `reviewed` is terminal, so repeating the call cannot mend it (issue filed
    for a reconciliation of grants against assignment status, which also covers
    `#48`'s accept-then-grant).
  - **The roster never exposes an email** (account id and display name),
    and adding an account that is no vendor's and one that does not exist
    are one identical 400, so an owner cannot probe which ids are taken.
  - **Mutation checks**: disabling the gate fails the refusal test, and
    disabling the revoke fails the access test. Typecheck caught a helper in
    the first test that vitest, which only transpiles, did not.
  - **Not here:** a vendor's `start`/`deliver` routes and the delivery lock
    on the payable (issue filed; they decide where the locked amount is stored),
    withdrawing an offer, and a missed deadline becoming a pool post.
- **#51b · ~~Vendor start/deliver routes and the payable locked at delivery~~ · DONE — `db/src/vendor/delivery.ts` (`.ctv` schema v4), `server/src/assignments.ts`.**
  `POST /api/assignments/:id/start` and `.../deliver` (a vendor's, `?owner=`),
  and `assignment_payable` with its lines, written in the delivery's own
  transaction. Filed by `#51`, which could not be driven end to end without it.
  - **Locking stores a computation that was already immutable**: the words
    are frozen at the offer (`#49b`) and a rate in force at a date can never be
    rewritten (`#46`), so the amount cannot change; the lock records it and
    its lines, immutable by trigger, so what the vendor was shown as final is
    a row rather than a recomputation that depends on code staying the same.
  - **`moveAssignment` gained an `afterMove` hook** that runs inside its
    transaction, so the lock commits with the delivery or not at all (a test
    makes the insert fail and the job stays `in_progress`). It is not a second
    way to move: every move still goes through the one function.
  - **A tier with no rate is stored as such, never as zero**: a null rate, no
    amount, and `complete = 0`.
  - **Delivery never fails for want of a payable**: no analysis, a deleted
    project, an unspaced source language and a card in two currencies all
    deliver with no payable row, and `payable` reads `null`. The vendor's work
    is done; a gap in the owner's configuration is not a reason to refuse it.
  - **The vendor sees the final amount once it exists** (decision 10's "no
    stage where the vendor doesn't know what they're being paid"): the offer
    detail's `payable` is null until delivered. The owner's view carries it too.
  - **A boolean column has no CHECK here either**: the check-lists test picked
    up `complete IN (0, 1)` as a closed set, and no other schema checks a
    boolean, so it was dropped rather than listed.
  - **Not decided, and left to the PM**: whether `deliver` refuses blocking QA
    or untranslated segments (the review gate already refuses to close over a
    blocking issue).
- **#51c · ~~Reconcile project grants with assignment status~~ · DONE — `db/src/vendor/reconcile.ts`, `server/src/assignments.ts`.**
  `reconcileAssignmentGrants` and the owner's `POST /api/assignments/reconcile`.
  Filed by `#51`: the accept and the review each change two files (the
  assignment in the `.ctv`, the grant in `platform.sqlite`) with no
  transaction between them, and a failed revoke after a review could not be
  mended by repeating the review, because `reviewed` is terminal.
  - **The roster is the truth**: a vendor holds the grant exactly while one of
    their assignments on the project is `accepted`, `in_progress` or
    `delivered`; two assignments on one project keep it while either is active.
  - **It governs only the (account, project) pairs the roster has an
    assignment for**: a grant made for another reason, and another owner's
    projects, are never touched (a test fails if the guard is removed).
  - **One bad row does not stop the rest**: a grant it cannot make (an account
    that no longer exists) is reported as `skipped`, and the others are mended.
  - **Every repair is an ordinary `authorization.granted`/`.revoked` event**
    under the actor that ran it, and a run that finds nothing wrong writes
    nothing.
  - **On demand, and the routes do not call it themselves**: a repair that ran
    inside the failing step would fail with it. Offering it from the screens
    (`#52`), or running it on a schedule, is for whoever wants it.
- **#52a · ~~A vendor's index: roster membership, one feed across owners, the role~~ · DONE — `db/src/platform/membership.ts` (platform schema v5), `server/src/assignments.ts`, `server/src/create-account.ts`.**
  Found reading `#52`: a vendor's feed is per owner (`?owner=`), but nothing told
  a vendor which owners' rosters they are on, the account script could not make a
  vendor, and `/api/me` did not say what an account is.
  - **`roster_membership` is a derived index, not a second truth**: the roster
    decides who is a vendor, and a row the roster does not back shows its account
    nothing. It is written *before* the roster entry, so a failure between the
    two leaves a harmless row, never a vendor the index does not know. No audit
    event of its own: the roster's `vendor.added` is the act.
  - **It is rebuildable**: `reconcileMemberships` indexes every vendor on a
    roster, and the owner's `POST /api/assignments/reconcile` runs it with the
    grants, which backfills rosters written before the index existed. It never
    removes a row.
  - **`GET /api/vendor/feed`** merges every owner's four groups for the signed-in
    account, each assignment carrying its `owner` and `offeredAt`, newest first;
    an owner with no roster, or whose roster no longer lists the account, is
    skipped, not an error. It takes no `?owner`.
  - **`/api/me` carries `role`**, and `create-account --vendor` makes a vendor
    account. How a vendor *gets* an account was decided afterwards (issue #125,
    `vendor-spec.md` §3): an owner's invitation, `#111`.
  - **`INSERT OR IGNORE` hid an invalid row**: it swallows a CHECK violation too,
    so an owner added to their own roster reported "already there". The index's
    insert is `ON CONFLICT DO NOTHING`, which covers only the duplicate key; a
    test caught it.
- **#52 · ~~Job feed + offer detail screens~~ · DONE — `web/src/{VendorFeed,Job,jobs,project-key}.ts(x)`, route `#/jobs/<owner>/<id>`.**
  A vendor's home is the feed (`/api/vendor/feed`), grouped by `FEED_GROUPS`; a job
  opens to instructions, size, the tier table against the vendor's own rates, a
  source preview and the answers the lifecycle allows (`availableVerbs`, a pure
  module). No total before delivery (decision 10); after it, the locked amount.
  - **A project is a string key in the SPA** (`name` or `name@owner`), unpacked only
    in `api.ts`, so a grantee's project opens through every existing screen.
    Owner-only parts (add files, memories, glossary toggle) are hidden for another
    account's project; the server's 403/404 stays the real gate.
  - **Declining takes a second click**; it is the one answer that cannot be undone.
  - Verified in Chromium against a seeded server: feed, offer, decline-cancel,
    accept, project, editor, start, deliver, locked 332 words × €0.08 = €26.56.
    Not measured: a feed or preview at scale.
- **#53 · ~~Running payable total in the editor~~ · DONE — `web/src/JobPayable.tsx`, `forecast` in `web/src/jobs.ts`, route `GET /api/vendor/job` in `server/src/assignments.ts`.**
  Decision 10 asked for a total that moves "as segments are confirmed". It cannot
  be built honestly: an edit clears a segment's `origin`, so the tier of work done
  is gone (the reason `#49b` froze the analysis at all), and a figure rising with
  each confirmation would be an estimate shown as a sum. The editor instead shows
  the amount the delivery will lock, "On delivery €X", from the frozen words and the
  rates of the offer's date, beside the existing confirmed/total progress; after
  delivery it reads "Final amount" from what locked. Words with no rate are named,
  never priced at zero; a card in two currencies shows nothing.
  - **The editor finds its job through `GET /api/vendor/job?owner=&project=`**, the
    vendor's newest accepted, in-progress or delivered assignment on that project;
    anyone else gets the offer route's identical 404. The pricing stays on the client
    from the offer's own data (`forecast` over `computePayable`), not a second server
    computation.
  - Verified in Chromium: forecast while working, final amount after delivery, nothing
    in the owner's own editor.
- **#54 · ~~Capacity status toggle UI~~ · DONE — `web/src/Capacity.tsx`, routes `GET`/`PUT /api/vendor/capacity` in `server/src/assignments.ts`.**
  The `db/vendor/capacity.ts` repository (#46) had no route, so this card was a route
  and a control. Available / busy / away and a note sit above the feed, one row per
  roster that lists the vendor (a vendor on two rosters has two statuses, as the schema
  says; the label shows only when there is more than one). A status saves when chosen,
  the note when the box is left; a vendor who has never set one sees "Not set", never
  "available", and the note stays disabled until a status exists.
  - **The vendor's view omits `set_by`** (an owner's account id stays the owner's), and
    the PUT returns the same shape as the GET row. It first returned no `owner`, so the
    next save went to `?owner=undefined`: found only by driving the browser, because the
    route test asserted the status and not the shape the client reuses.
  - Not audited, per the schema's own reasoning; a mistyped owner is the identical 404.

- **#111 · ~~An owner's invitation creates a vendor account~~ · DONE — `db/src/platform/invitations.ts` (platform schema v6), `vendor-core/src/invitation.ts`, routes in `server/src/invitations.ts`, `web/src/{Vendors,Accept}.tsx`.**
  The decision from issue #125 (`vendor-spec.md` §3), built: an owner enters an
  address, gets a one-time link, and whoever opens it sets a password and becomes a
  `vendor` account on that owner's roster in one step. The card's second decision,
  settled in the #111 note: **the link is shown to the owner, not mailed**, because
  this server has no mail sender and sending would be a new outbound data flow.
  - **The token is a hashed secret and the state is derived.** Only the SHA-256 of the
    token is stored; `invitationStatus` reads the three timestamps (an act outranks the
    clock), and a trigger makes an accepted or withdrawn row final, so single use is the
    table's property. Every unusable link (unknown, used, withdrawn, expired) is one
    identical 404.
  - **The account and the roster index row are one transaction; the roster file is a
    second, mended not repeated** (`bringRosterLevel`, run after an accept and on every
    owner listing), the shape `#51c`'s grants already had. A test leaves the file behind
    and shows the next listing bring it level exactly once.
  - **An address that already has an account is refused at acceptance, never at
    invitation**, so an owner cannot use the form to learn which addresses have
    accounts. The case that leaves open, a vendor who already works for another owner,
    is built as #187 (next bullet).
  - **An existing vendor joins by signing in** (issue #187, `joinInvitation`, `POST
    /api/invitations/join`): behind the login gate, so a link alone attaches no one; the
    session must be a vendor at the invited address, anything else is the identical
    404 (an owner's account a 409). No account is made, the audit event is marked
    `existing`, and the roster file is mended as for a new account. Verified in Chromium
    with one vendor on two owners' rosters: the page switches to a sign-in, a wrong
    password is refused, and the vendor's home shows both rosters' availability rows.
  - **Two public paths, named in one set** (`PUBLIC_PATHS`, app.ts), with the token in the
    body and the link's `#` fragment: a test shows the application log holds neither the
    token nor the password. Taking `accept` out of the set was seen to fail seven of
    the route tests.
  - **Audit, with who did it kept honest**: `account.created` and `invitation.created` /
    `.revoked` name the owner; `invitation.accepted` names the new account, who did it.
    Expiry writes no event.
  - Found by driving the browser, not by a test: the new "Vendors" link was missing from
    the top bar, because a scripted edit matched text Prettier had already reflowed and
    said nothing. Every unit and route test was green.
  - Verified in Chromium against a real server: invite (a bad address blocked), the link
    shown once, a second invitation withdrawn and its link refused, the invitee on a
    fresh browser with no session (mismatched passwords blocked), landing signed in on the
    vendor feed, the spent link refused, and the owner's list showing Joined and the
    roster entry. Not verified: delivery of the link by any channel; clipboard copy
    (the box can be selected by hand).

- **#112 · ~~Payables ledger: pay-run view, paid state, vendor payment record, CSV~~ · DONE — `db/src/vendor/payments.ts` (vendor schema v5), `vendor-core/src/payment.ts`, routes in `server/src/assignments.ts`.**
  From the 2026-10-08 competitor sweep (issue #153, which this closes). The
  owner's side of "the payable locks at delivery": which locked payables are
  unpaid, marking one paid, and a CSV to pay from. Tessera moves no money. The
  design is in `vendor-spec.md` (the #112 note); the screens are `#113`.
  - **A payment is an event beside the payable, never an edit of it.**
    `assignment_payment_event` is append-only (kind `paid` with a date, or
    `reopened`); a payable's state is its latest event, so a wrong date is
    corrected by reopening and paying again and the log keeps both. It follows
    `assignment_event` (the whole record of a transition, actor required) rather
    than also writing `audit_event`: one act, one record.
  - **The CSV is the only new `audit_event` action**, `payables.exported`, with a
    row count and the digest of the bytes (never a name or an amount), which
    widened the vendor CHECK through `rebuildTable` (v5). A test upgrades a real
    v4 file with audit rows and checks the chain still verifies.
  - **Totals are per currency and never converted**; an incomplete payable (a
    tier with words and no rate) and one with no currency are listed with their
    flag, not hidden and not silently zero. The period is the day the payable
    locked, the one immutable date every payable has.
  - **`paid_on` is the day the money moved**, not the day it was recorded: it
    may not be in the future or before the payable locked.
  - **The CSV is a formula-injection surface** (a project or vendor name starting
    `=`, `+`, `-`, `@`): neutralised in the pure `ledgerCsv`, which writes money
    from integer micros, never a float.
  - Routes (owner's own roster, so a vendor and a stranger get the same 404):
    `GET /api/payables[.csv]`, `POST /api/assignments/:id/payment[/reopen]`;
    `GET /api/vendor/payments` is the vendor's own record across rosters, with
    days to payment and no one else's row.
  - **Not built:** an email when a payment is recorded. The vendor-confirmed
    statement is issue #158's record, further down. The owner's
    pay-run screen and the vendor's record screen are `#113` below.

- **#113 · ~~Payables screens: the owner's pay run and the vendor's payment record~~ · DONE — `web/src/{Payables,Payments}.tsx`, `web/src/payables.ts`, routes `#/payables` (owner) and `#/payments` (vendor).**
  The routes from `#112` had no screens; this card is the screens and nothing on
  the server. The owner's pay run filters by vendor (from `GET /api/vendors`),
  period and paid state, shows one total per currency, marks a payable paid
  (a date, default today, and a note) or reopens it, and downloads the CSV. A
  vendor's record lists their own jobs with the locked amount, paid or not, the
  paid date and the days it took, and a total per currency.
  - **The CSV link is a `fetch`, not an `<a href>`**: a link cannot carry the
    session's bearer token. The text is saved from a `Blob`, and the query is the
    one `payablesQuery` builds for the list, so the file is always the list on
    screen (and the export is logged by the route, as before).
  - **"Today" is the UTC date**, `todayUtc`, because `recordPayment` refuses a date
    after the server's UTC today. A default or `max` taken from the browser's own
    day would be refused for anyone east of Greenwich in the first hours of theirs.
    `paidOnProblem` only repeats the two rules a person can see (future, before it
    locked); the server keeps the last word.
  - **A payable with no currency is "Not priced", never `0.00`**, and its totals
    line shows dashes, not zeros (`amountLabel`, `totalLines`): a zero reads as
    "nothing owed" for a job that simply had no rate. An incomplete one carries a
    flag and its reason beneath it.
  - **Totals come back from the server after every write**: the list is read
    again (the results component's key carries a version) instead of patched,
    so the per-currency sums stay the server's to compute, never a second copy
    in the browser.
  - **Reopen takes a second click**, as declining a job does: it withdraws a
    record, and the log keeps both events.
  - Pure parts (query, filter check, labels, totals lines, date rules) in
    `payables.ts`, 14 tests; the two routes are in `route.test.ts`.
  - Verified in Chromium against a seeded server (4 delivered jobs, two
    vendors in EUR and USD and one with no rate): filter by vendor, mark paid
    with a note, totals move (€25.44 unpaid → €12.72 / €12.72), the unpaid
    filter, a reversed period refused, the CSV downloaded and read, reopen,
    the vendor's own two rows and nothing else's, and dark theme. Not
    measured: a pay run of thousands of rows (the list is unpaginated, as the
    route is). A vendor who types `#/payables` gets a blank page, as `#/tms`
    does for a vendor: the server is the gate.

- **#114 · ~~A Resources panel in the editor~~ · DONE — `web/src/{ResourcesPanel.tsx,resources.ts}`, a toggle in `Grid.tsx`.**
  From the 2026-10-08 competitor sweep (issue #181, `competitive-research.md`):
  one panel beside the grid listing what the project consults, so a translator
  does not leave the editor to find out which memories and glossaries are attached,
  in what order, and which one is written to. Built as the part of the idea that
  needed no new data: **memories and glossaries only**. Reference files (PDF, image)
  and a style guide are not built: they are uploads and a new object, each with its
  own rules (a minted file name, size limits, the #148 style guide), filed as their own issue.
  - **Read-only, and the owner's.** Attaching, ordering and switching stay on the
    project page (`manage`); the panel links there. It is not shown on another
    account's project (a vendor's view without names came later, #124), as the Glossary toggle is not: the two routes it reads
    (`GET /api/projects/:name/tms` and `/glossaries`) are `manage`, and widening them
    to a grantee would show a vendor the names of the owner's client memories, which
    is a confidentiality decision and not a UI one (follow-up issue, with the reference files).
  - **No new route, no new rule.** It reuses the two lists the project page loads, and
    the pure `memoryRows`/`glossaryRows` (order by priority then id, so a tie never
    shuffles between loads; `writes here` and `off` badges; a memory attached from outside
    the account is named plainly, never by its path) are tested in node.
  - Whether it is open is a per-browser preference, like the QA and Glossary panels.
  - Verified in Chromium against a real server: two memories (the second the write target)
    and a glossary, in order with their badges; the panel stays open across a reload; the link
    reaches the project page. Not verified: a project with a memory attached from outside the
    account (the CLI's `add-tm`), which only the unit test covers.

- **#115 · ~~A command palette in the editor~~ · DONE — `web/src/{CommandPalette.tsx,commands.ts}`, the commands in `Grid.tsx`.**
  From the 2026-10-08 competitor sweep (issue #175, `competitive-research.md`):
  `Ctrl+K` (Cmd+K on a Mac) opens a box that finds any editor command by name, so
  a translator neither hunts the toolbar nor has to remember a key. Built as the
  palette only; assignable shortcuts and an accessibility audit were left for #193 (below).
  - **Commands are the editor's own handlers, not a second implementation**: next
    unconfirmed segment (`nextUnconfirmed`, the one confirm-and-advance uses) and next
    segment with a QA finding (`nextMarked`, forward only, no wrap, like it), merge and
    split (`restructure`, the same call Ctrl+M makes), the four panel toggles and Show
    full tags (each saves its per-browser preference as the toolbar's checkbox does), focus
    the filter, one "show only <status>" per status (read from `STATUS_BADGE`, so a new
    status appears with no edit here), and clear the filter. The owner-only toggles (glossary,
    resources) are absent on another account's project, as on the toolbar.
  - **A query is words in any order, all required, accent- and case-folded**; a title that
    starts with a word ranks above one that only contains it, and within a rank the list keeps
    its order, so the palette is the same list every time it opens. The ranking is pure
    (`filterCommands`), tested with the highlight's wrap/clamp and the key test.
  - **The key is `Ctrl+K` or `Cmd+K` on the physical `K`**, nothing else held. It is taken at
    `window`, so it works from inside the segment editor (ProseMirror binds no `K`), and the
    same key closes it. This is the first editor key that accepts Cmd as well as literal Ctrl
    (the others are literal Ctrl on every platform, §7.2): a palette key is expected there on a Mac.
  - **Accessible by construction**: a modal dialog with a combobox over a listbox
    (`aria-activedescendant`, `aria-selected`), focus into the box on open and back to where it
    was on close, Escape and a click on the backdrop close it. Not audited with a screen reader.
  - Verified in Chromium against a real server: opens from the grid and from inside an open editor,
    finds and runs commands (next unconfirmed opens an editor, "only new"/"only locked"/"clear" move the
    filter), no-match message, Escape and backdrop close, arrow-up wraps, Cmd+K opens. Not verified: a
    screen reader; a Mac keyboard.

- **#193 · ~~Assignable editor shortcuts and an accessibility audit of the grid~~ · DONE — shortcuts: `web/src/{shortcuts.ts,shortcut-settings.ts,ShortcutSettings.tsx}`; audit: `planning/accessibility-audit.md`, `web/src/{focus-trap.ts,grid-entry.ts,theme-contrast.test.ts}`, `e2e/editor-keyboard.spec.ts`.**
  The shortcuts half was built first (the CLAUDE.md note under _The SPA_ is its record). The
  audit (2026-11-19, Louis's pick) was one scripted pass over the editor screen in headless
  Chromium: a Tab walk, the browser's accessibility tree, and contrast computed in both themes.
  - **The editor could not be entered with the keyboard.** Opening a segment took a mouse click;
    Escape then dropped focus to the top of the page. Enter on the grid now opens the first
    editable segment in view or the one last left, and Escape returns focus to the grid.
  - **`aria-modal` promised what nothing kept.** Tab left all four dialogs into the page behind,
    where Escape no longer closed them. One helper (`keepFocusInside`) wraps Tab in each.
  - **The table's header was outside the table**, and the table had no name. The status badges
    were glyphs with a tooltip. Both fixed; the audit file lists each finding with its test.
  - **Two light-theme colours were under 4.5:1** (the confirmed green on a striped row, the
    amber as text and behind white). Darkened, and a unit test now computes every text token
    against its backgrounds in both themes. The dark theme had no failure.
  - **A test that passes for the wrong reason proves nothing.** The first browser tests all
    failed on the old code at the same line (the table's name), not on the behaviour each was
    for; the helper now waits on something neutral, and each fix was then broken in turn to see
    its own test fail. One of those runs was itself invalid: the broken source did not compile,
    so the previous bundle was tested. Read the build's result before the test's.
  - No testing library was added: the checks are scripts against the browser's own tree.
  - Decided here, not by Louis: the two shades, and which findings were small enough to fix.
    Not verified: a real screen reader, zoom, Firefox, Safari, any other screen (issue #392).
    Left as changes of behaviour: a row cursor, a skip link, announcements (issue #391).
    **Nothing here supports an accessibility statement.**
  - **The other staff screens were audited the same day** (issue #392 item 4, Louis's pick): sign-in,
    projects, a project, memories, vendors, pay run, staff, activity, account, both themes. Little
    was wrong: focus was dropped after a refused sign-in (fixed, `e2e/sign-in.spec.ts`) and one table
    had no name (fixed). Two reports from the scripts were not faults and are recorded as such, so
    nobody chases them: an unnamed `<form>`, and a missing focus ring that was the script reading
    too early. Not audited: the vendor's screens, the invitation pages, the portal.
  - **Three follow-ups needed no decision and were made** (issue #391): a skip link as the first tab
    stop (to the segments on a file's screen), the banner's links as a named landmark, the origin
    badge named, and a message in place of the empty page an address of another role gave
    (`web/src/screen-access.ts`). A browser test of the skip link first failed for a reason of its
    own: after a click the browser starts Tab from the click, not the page's top, so the test
    reloads first. Still open there: a row cursor, announcements, how tags are read, a level-1
    heading per screen.
  - **The grid has a row cursor** (issue #391, K4): arrows, Page Up/Down, Home and End move it,
    Enter opens its row, Escape puts it on the segment left (`moveCursor`, `grid-entry.ts`). Louis
    passed over the question of cursor or "go to segment" command, so the recommendation was built
    and the record says how to take it out. Stack: TypeScript. The automated review caught two
    faults before the merge: `aria-activedescendant` on a role that does not support it (the test
    had read the attribute, not what it does), and a hidden cursor that moved while a segment was
    open. The cursor's row now takes real focus. Not verified: any screen reader.
  - **The client portal had the worst of it** (issue #392, third pass): the client's order form had
    five labels tied to no field, the admin could not open an order from the keyboard (rows that
    opened on a click alone), and no error was announced. All fixed in
    `portal-server/src/public/`, with `public-labels.test.ts` reading the scripts' text to hold the
    shape. The application the client sees had been audited last; next time it goes first.
  - **The vendor's screens and the invitation page had nothing to fix** (fourth pass). Still unseen: a
    job's own screen, the staff invitation page, the chat assistant's consent page.
  - **The three choices left on issue #391 were made** (2026-11-22, audit §10;
    `web/src/announce.ts`, `Grid.tsx`, `save-queue.ts`, `styles.css`,
    `e2e/{editor-announcements,screen-headings}.spec.ts`). Decided in the session, not by Louis,
    each cheap to reverse. _Announcements:_ a confirmation is what is said (gained, lost,
    refused) and any failed write; a plain save is silent, since one goes at every leave of a
    segment. _Tags:_ left as they are read; the right reading is for someone who translates with
    a screen reader to say, so it moved to issue #392. _Headings:_ each screen's title is its
    level-1 heading, not the banner's name, and its sections moved up a level so none is skipped.
    Stack: TypeScript (interface code; the card said so). What it taught:
    - **"Looks as it did" was measured, not judged.** A script recorded every heading's computed
      size, weight, margins and position on twenty-six screen states before and after; they were
      identical but for the level. That is what made renumbering seventeen components' headings
      safe to do in one change.
    - **A stash that leaves a new file behind tests the new build.** The first run of the new
      browser tests against the old code passed: the old sources did not compile beside an
      untracked new module, so the bundle on disk was still the new one. The same trap as the
      audit's own (read the build's result before the test's), met again; stash with `-u`.
    - **The queue had to say which write was answered.** A confirm and a save both answer through
      `onSaved`, and Ctrl+Enter on an edited, confirmed segment is a save then a confirm: without
      `kind` and `pending`, that would be announced as a confirmation lost and then gained.
    - Not verified: any screen reader. Whether a sentence per confirm is welcome to someone who
      confirms hundreds of segments is the open question, and it is on issue #392.

- **#122 · ~~Stale-translation advisor~~ · DONE — `core/src/glossary/stale.ts`, `db/src/tm/stale.ts` (`scanTmForStale`), op `glossary.scanTm` in `db/src/jobs/ops.ts`, `POST /api/tms/:slug/stale-scan` in `server/src/app.ts`, `web/src/{StaleCheck.tsx,stale-scan.ts}`.**
  From the 2026-10-08 competitor sweep (issue #182, `competitive-research.md`): after a glossary ruling,
  a memory is the place old renderings live on and get reused. "Check against a glossary" on a memory
  lists the units whose target uses a rendering the glossary now forbids or no longer prefers, so a
  ruling becomes a rework list. Design note: `smart-glossary-spec.md` §6.2. The project half already
  exists as the `term.glossary_mismatch` rule (§6.1); this is the memory half, and it writes nothing.
  - **One matcher, not a second one**: `isStaleUse` reads a `mismatchFinder` result (forbidden, or a
    non-preferred acceptable rendering that was `found`), over the memory unit's `plain` texts turned
    into text tokens (`asTextTokens`). A memory holds no hidden tags worth reading, and a unit with a
    tag pair around a term is matched on its text, as the QA rule does.
  - **A job, never a request** (the §1.1 rule again): `scanTmForStale` walks the units in keyset pages
    of 2,000 (`tu.id > @after`), so a cancel lands between pages and a million-unit memory holds no
    result set in memory. The result is bounded to 500 rows and says the total, so the screen never
    renders an unbounded table. The server's `JobRegistry` is now kind-aware (`import`/`scan`), so a
    scan neither blocks an import nor is taken for one on a reload (`findRunning` matches imports only).
  - **The query forces its join order.** The first plan was `SEARCH s USING INDEX tuv_ctx` plus a
    `TEMP B-TREE` sort: quadratic at scale and invisible at test size. `CROSS JOIN` keeps SQLite
    walking `tu` in id order; `stale.test.ts` asserts the plan and fails if the keyword is removed.
  - **Own-account slugs only**, the memory and glossary both: the route builds both paths from the
    session (`tmPath`/`glossaryPath`), never from the request; the language pair is validated and
    matched region-insensitively (`matchingLangs`).
  - Verified in Chromium against a real server: a 60,003-unit memory and a glossary with one
    override, "Check against a glossary" → run → progress → one finding in 60,003 units with the term,
    the used rendering and the preferred one → run again and cancel (the scan is reported cancelled).
    Not verified: a memory over a million units; a glossary with thousands of entries (the matcher is
    built once per scan, so it is the per-unit cost that scales).

- **#123 · ~~Vendor record on the roster~~ · DONE — `vendor-core/src/record.ts` (`vendorRecord`), `db/src/vendor/record.ts` (`vendorRecords`), `record` on `GET /api/vendors`, `web/src/vendor-record.ts` and the Vendors screen's roster.**
  First slice of the scorecard in the 2026-10-08 competitor sweep (issue #157,
  `competitive-research.md`): beside each vendor on the roster, how many of the offers they
  answered they accepted and how many of their deliveries came in by the deadline, each
  "N of M". Design note: `vendor-spec.md`, the #123 note, written before the code.
  - **A record, not a score.** Two counts, each shown with its sample size, never a lone
    percentage and never merged into one number (`acceptanceLabel`/`onTimeLabel` print "4 of 5",
    and a test asserts no `%`). The card's own warning is that small samples and hard files
    punish good vendors, so the Roster carries a sentence saying so and nothing sorts, filters
    or excludes by it. It is also profiling of a person: a human reads it and decides.
  - **A count over the log, never stored**: the inputs are an assignment's status and deadline
    and the time of its first `delivered` event, read in one query for the whole roster
    (`EXPLAIN` is one scan of `assignment` and an `assignment_event_assignment` seek per job). No
    table, no migration, so it cannot disagree with the history.
  - **What is deliberately not counted.** A direct offer a vendor ignored stays `offered`, so
    silence is not a "no" (§4 is settled: a direct offer is never converted by itself, so a missed deadline stays `offered`); a pool
    job nobody claimed is no one's; a claimed-then-declined pool job is the decliner's one
    decline, its repost belonging to the others. On time is the first `delivered` event at or
    before the deadline, compared as instants (an offset deadline reads as the time it names,
    tested), and a job with no deadline is delivered but out of that sample, which the label says.
  - **Owner-only, in this slice**: the figures ride on the owner's `GET /api/vendors`; a vendor
    does not see their own.
  - Remainder of the issue, filed as its own card (#197, which built the pair and the QA count; the
    rest is #423): the record per language pair and specialty
    (an assignment names a project, and the pair is in the project file), blocking-QA findings
    per thousand words, rework rounds, decline reasons (an enum behind a frozen `CHECK`, and a
    note kept out of the hashed audit `detail`), and a sort or filter when offering (the owner has
    no offer screen yet: offers are made through the API).
  - Verified: the counting rules (boundary, offset, no deadline, unanswered, unclaimed pool)
    in node; the route through Fastify's `inject` with three real offers (on time, late, declined);
    the screen in Chromium against a real server. Not verified: a roster with hundreds of vendors.

- **#124 · ~~The Resources panel for a vendor, without names~~ · DONE — `GET /api/projects/:name/resources` in `server/src/app.ts`, `anonymousRows` in `web/src/resources.ts`, a grantee branch in `web/src/ResourcesPanel.tsx`.**
  Part 2 of issue #190 (follow-up to #114): a vendor editing another account's project sees the
  Resources panel, with Louis's decision (2026-10-09) that it **never carries the owner's names**.
  Design note: `vendor-spec.md`, the #124 note, written before the code. Reference files (part 1)
  remain their own issue.
  - **A new `read` route, not wider old ones.** `/tms` and `/glossaries` stay `manage`: they also
    return what only an owner may change. The new route returns two lists in consultation order,
    `[{ writeTarget, enabled }]`, with **no slug, id or path**: the names are not hidden by the
    client, they are never sent. `authorization.test.ts` seeds a memory and a glossary with
    client-like names, asserts the body equals the flags and matches none of the names, and fails
    when a field is added (a deliberate `path` made it red); a stranger gets the same 404 as a
    missing project.
  - **Rows named by position** ("Memory 1", "Glossary 2"), keeping the `writes here` and `off`
    badges (pure, tested next to the owner's rows); the link to the project page is dropped, which
    a grantee cannot manage. The Resources toggle and palette command are no longer owner-only; the
    Glossary panel's still are.
  - Verified in Chromium against a real server: as the vendor, `Memory 1 (writes here)`, `Memory 2`,
    `Glossary 1 (writes here)`, no link, and neither seeded name anywhere in the panel's HTML; as the
    owner, the same panel with names and the link. Not verified: a project with a switched-off
    memory in a vendor's view (only the unit test covers the `off` badge).

- **#125 · ~~Signed webhooks for the vendor events~~ · DONE — `vendor-core/src/webhook.ts` (subpath `@cat-tool/vendor-core/webhook`), `.ctv` schema v6 and `db/src/vendor/webhooks.ts`, `server/src/{webhook-send,webhooks,roster}.ts`, `web/src/{Webhooks.tsx,webhooks.ts}`.**
  Part of issue #176, decided by Louis (2026-10-09: yes, vendor events first; the portal's order
  events are a later card). An owner registers up to three HTTPS addresses and gets a signed POST
  for every assignment event and for the payable locking. Design note, written before the code:
  `vendor-spec.md`, the #125 note.
  - **The first place the server calls a URL a person typed, so the rules are the design.** The
    shape check (`validateWebhookUrl`: https, no user info or fragment, port 443, a host name and
    never an IP literal) and the address check (`isPublicAddress`, over **every** address a name
    resolves to) run at registration and **again on every attempt**, because DNS can change in
    between. The connection is made to the address that was checked (the `lookup` hook), with the
    host name still driving the TLS server name and certificate check, so what was vetted is what is
    dialled. Redirects are never followed, the request times out at 10 s and 2 KiB of the answer is
    read and none kept. 79 pure tests cover the address corpus (IPv4-mapped, NAT64, 6to4 and
    compatible forms judged by the IPv4 inside them); a deliberate removal of the address check
    turned four server tests red.
  - **At-least-once, in the same transaction.** `appendEvent` is the one writer of
    `assignment_event`, so it also writes the outbox row (`webhook_delivery`), and the payable lock
    writes `payable.locked` in the delivery's own transaction: a committed event is sent, a rolled
    back one never is (tested with a refused move). The body is ids and states only; a test sends
    an offer whose project and instructions name a client and asserts none of it is in the body.
  - **Retries, then a visible failure.** 1 min, 5 min, 30 min, 2 h, 12 h, then `failed` and listed;
    a queue of 500 pending rows refuses more (`failed`, `queue full`); delivered rows are pruned
    after 14 days, failed ones after 30. The queue is in the roster file, so a restart loses nothing
    (a test closes the app with rows waiting and a new one drains them).
  - **The secret is kept, not hashed**, because signing needs it: shown once in the response that
    creates the endpoint, never listed, never in the audit log (which records `webhook.created` and
    `webhook.deleted` with the host alone, since a path or query may carry a token).
  - **A bug the browser build caught**: `vendor-core` is a runtime dependency of the SPA, and its
    index re-exporting the webhook module pulled `node:crypto` into the bundle. The module is a
    subpath export, and a lint rule keeps it out of `web`.
  - **One roster helper**: opening an owner's `.ctv` was written twice (assignments, invitations); a
    third copy was about to land, so it is now `server/src/roster.ts`.
  - Verified: the sender against a real local TLS server (a self-signed certificate, the resolver
    and address check swapped through the test seams): pinned dial, valid signature, a 302 not
    followed (one request), a 5 MB answer read to 2 KiB, a silent receiver timed out, loopback
    refused by default, a certificate for another name refused; the Webhooks section in Chromium
    (a private host refused, the secret shown once and absent from the page afterwards, a test
    delivered, a failing receiver left waiting with its status, removal). Not verified: delivery
    to a real third-party endpoint from a deployment, and a roster with many thousands of queued rows.
  - Not built: the portal's order events, a per-event filter, a manual
    redelivery of a failed row, extra ports (the filter and redelivery came with issue #206; the
    rest is #425).

- **#126 · ~~The deadline clock: reminders and overdue notices~~ · DONE — `vendor-core/src/deadline.ts`, `.ctv` schema v7 and `db/src/vendor/deadlines.ts`, the clock in `WebhookDispatcher` and `GET/PUT /api/webhooks/reminders` (`server/src/webhooks.ts`), a reminder field in `web/src/Webhooks.tsx`.**
  (The vendor's own reminder was built later, in the app, as issue #209.)
  The part of issue #155 that needed no further decision; cascading offers stayed out (a time-driven
  widening of who sees a job is its own confidentiality call). Design note, written before the code:
  `vendor-spec.md`, the #155 note. Two webhook events, `assignment.deadline_soon` and
  `assignment.overdue`, on the #125 outbox, so the owner learns a job is late through the one
  outbound channel the server has.
  - **A notice is a row.** `assignment_notice (assignment_id, kind)` is unique, and
    `fireDeadlineNotices` inserts it and queues the deliveries in one transaction: a notice fires once
    and a restart can neither lose nor repeat it. Nothing lives only in memory; the next pass derives
    what is due from the assignments. A notice with no endpoint is still recorded, so an endpoint
    added later gets no replay of old lateness.
  - **What counts as late** is any job with a deadline that is still `offered`, `pool_open`, `claimed`,
    `accepted` or `in_progress`. An unanswered direct offer past its deadline is overdue and stays
    `offered` (the 2026-10-09 decision); the notice is how the owner finds out to re-offer.
  - **Reminders are configurable and off is a value.** `notice_setting` is one absence-based row (no
    row is 24 hours, 0 is off, 720 the ceiling), changed through an audited `webhook.reminder_changed`.
    A job offered inside its own lead window gets no reminder: the owner set that deadline knowing it.
    A reminder that comes due in the same pass as `overdue` (the server was down across the deadline)
    is recorded but not sent, since "due in a day" after the deadline is false. A deliberate removal of
    that rule turned two tests red.
  - **The dispatcher does not open every roster every tick.** It keeps, per owner, when the next notice
    falls (`nextNoticeAt`), recomputes it after a pass and whenever a route moves an assignment or the
    lead changes, and leaves a roster closed until then. A bug the first design would have had: an
    owner with nothing pending and a deadline ahead must stay in the map, so "no deliveries" is not
    the same as "nothing to do".
  - Verified: 11 pure rule tests, 14 repository tests (the guard `check-lists.test.ts` ties the new
    CHECK to `DEADLINE_NOTICE_KINDS`), 4 server tests that drive the dispatcher with a moved clock
    (reminder then overdue once each, lead off, a deadline that passed while the server was down, the
    owner-only routes). Two existing tests changed on purpose: the `.ctv` `user_version` is now 7.
    Not verified: a real receiver; the Webhooks field in a browser.
- **#128 · ~~The eligibility read: who fits a project, and why the others do not~~ · DONE — `vendor-core/src/eligibility.ts`, `db/src/vendor/eligibility.ts`, `GET /api/vendors/eligibility` (`server/src/assignments.ts`).** (2026-10-10; the buildable part of card #156)
  Design note: `vendor-spec.md`, the #156 note. For a project's pair, and an optional specialty the owner
  types, the owner's roster comes back split into eligible and excluded, each exclusion with its reasons
  (`language_pair`, `specialty`, `busy`, `away`). **Advisory, by decision:** nothing is filtered or
  refused; an offer to an excluded vendor still goes through, a test asserts it. The first reason to
  keep it advisory is that every input is something a person set by hand and can leave stale.
  - A vendor with no declared pair fits no job (two existing test vendors have none, which the server
    test now uses); a never-set capacity is unknown, not busy; the specialty is asked only when named.
  - It is a read of the caller's own project and roster, so a vendor asking gets their own (empty)
    roster and a 404 for a project they do not have, never the owner's. No email is in the response.
  - Verified: 6 pure rule tests, 4 repository tests, 4 server tests; removing the `busy` reason turns
    two red. Not built, still open on #156: vendor time off and a per-client pool (a project is not
    tied to a portal client). No screen: the offer screens do not exist yet.
- **#130 · ~~The project's portal client, and a client's vendor pool~~ · DONE — `db/src/project/portal-client.ts` (project schema v13), `db/src/vendor/client-pools.ts` (`.ctv` v8), `not_in_client_pool` in `vendor-core/src/eligibility.ts`, `GET/PUT /api/projects/:name/portal-client` and `GET /api/client-pools`, `PUT /api/client-pools/:clientId` in `server`.** (2026-10-10; the rest of card #156 bar time off)
  Louis chose "link a project to a portal client" as the thing to unblock first; the pool is the first thing
  that reads it. Design note: `vendor-spec.md`, the #156 note (second part).
  - **The link is a number the owner types, never checked against `portal.sqlite`.** The CAT server and the
    portal are separate files and often separate processes; a check would be a cross-process read for
    little. A wrong id matches no pool, which means no restriction. Per project, not per order: the margin
    report (#154) needs the order, so it will want its own link.
  - **A pool is absence-based and an allowlist.** A client with no rows restricts nobody, so no existing
    roster changes and an emptied pool is "no rule", not "nobody allowed". A blocklist was left out.
  - **Still advice**, in the eligibility read as `not_in_client_pool`, named after the other reasons. The
    offer is unchanged; enforcing it is the open question from #128. For a confidentiality-driven pool
    that is arguably the wrong default, and is written down on #156 for Louis.
  - Verified: 4 + 7 repository tests, 3 route tests (the pool narrows, lists, refusals, a stranger), the pure
    rule's cases. Three existing tests changed on purpose: the `.ctv` `user_version` is now 8 (twice) and the
    project table list gains `portal_client_setting`. Not verified: any screen (none exists).
  - Not built: cascading offers, reminders to vendors (no channel), a per-event filter (built later, issue #206), a
    badge on the owner's list for a late job.
- **#156 · ~~A vendor's time off, named in the eligibility read~~ · DONE — `vendor-core/src/eligibility.ts` (`parseTimeOff`, `time_off`), `db/src/vendor/capacity.ts` (`.ctv` v9, `setTimeOff`, `getTimeOff`), `PUT /api/vendor/time-off` and the eligibility read's `deadline` in `server/src/assignments.ts`, `web/src/Capacity.tsx`, `core/src/model/calendar.ts`**
  (2026-11-23; design note: `vendor-spec.md`, the #156 time-off note.) The card's last slice; Louis chose
  TypeScript (asked first). The decisions the earlier note left open were made in the session as cheap and
  reversible: the vendor sets it per roster, unaudited like capacity; the job's days are today to the
  deadline, or today alone; a single shared day is enough; it stays advice. What it taught:
  - **One open question outlived the card.** Whether eligibility should ever refuse an offer was "still
    open on #156" in three places; closing the card would have left it nowhere, so it became issue #403.
  - **A second copy of a date check was one import away.** `vendor-core` needed `isCalendarDate`, which
    lived in `portal-core`; it moved to `core/model` and is re-exported, rather than copied.
  - Verified: the rule's cases (inside, touching either end, around, before, after, none, no window), the
    repository (whole-list replace, date order, the schema's own CHECK), the routes (a period already over
    is dropped, the deadline as a date or an instant, a bad list or date a 400, a stranger or the owner a
    404), the isolation walk, and a functional test in a browser (a vendor invited, a period added, kept on
    reload, named against a job's days, removed). Switching the reason off failed four tests across three
    packages. Two existing tests changed on purpose: the `.ctv` `user_version` is now 9.
  - Not built: an owner's view of a vendor's time off outside the eligibility read, a time zone per vendor,
    and enforcement (issue #403).
- **#403 · ~~A client's vendor pool holds at offer time~~ · DONE — `vendor-core/src/eligibility.ts` (`outsideClientPool`), `db/src/vendor/assignments.ts` (`clientPool`, `ClientPoolError`, `client_pool.overridden`, `.ctv` v10), `POST /api/assignments`'s `overrideClientPool` in `server/src/assignments.ts`**
  (2026-11-24; design note: `vendor-spec.md`, the #403 note.) Louis chose to enforce the client's pool
  only, with a logged override, and TypeScript (asked first). What it taught:
  - **The gate went into the write, not the route.** The route already knew the client; putting the
    check in `createDirectOffer`/`postToPool`, inside their transaction, means the refusal writes nothing
    and the override's log row cannot be lost from the offer it explains.
  - **A logged choice is an audit action, not a note.** The creation event's free-text `note` would have
    held it with no migration, but the audit rule is that an action widens the CHECK and never becomes free
    text, so `.ctv` v10 rebuilds `audit_event`.
  - Verified: the repository (a direct offer and a pool post refused with nothing written, the override
    logged with the ids left out, an override inside the pool logging nothing, no pool and no client
    restricting nothing; red before the code) and the route (409 with account ids, a non-boolean override
    a 400, an override a 201). Not verified: any screen (no offer screen exists).
  - Not built: an offer screen, and anything about a pool that changes after an offer.

- **#197 · ~~The vendor record per language pair, and blocking QA findings per thousand words~~ · DONE — `vendor-core/src/record.ts` (`vendorRecordByPair`, `vendorRecordInPair`, `blockingPerThousandWords`), `.ctv` v11 (`assignment.src_lang`/`tgt_lang`, `assignment_delivery_qa`), `db/src/vendor/{assignments,delivery,record}.ts`, `readDelivery` and `recordByPair`/`pairRecord` in `server/src/assignments.ts`, `web/src/{vendor-record.ts,Vendors.tsx}`, `e2e/vendor-record.spec.ts`**
  (2026-12-05; design note: `vendor-spec.md`, the #197 note, written before the code.) Louis chose this
  scope out of the card's four parts, and TypeScript (asked first). What it taught:
  - **The card's own definition of the QA figure would always have read 0.** It said to count blocking
    findings "at review time", but review is gated on there being none (#51), so a PM has fixed or
    dismissed each one first. The count is taken when the vendor delivers instead, and fixed beside
    the payable in the delivery's transaction; a dismissed finding is a person's ruling and never
    counted. A test dismisses the finding and reviews, and the record keeps the 1.
  - **No count is not a clean count.** A project whose deferred QA is out of date (#361) delivers all
    the same, with no row, so the job is outside the QA sample rather than counted as 0; a job with no
    frozen analysis has no words and is outside it too.
  - **The pair is frozen at offer, as primary subtags**, the form the rate card and the eligibility read
    already match on, and a trigger refuses half a pair or a change. A pair the project cannot give
    stores none and never refuses the offer. A repost after a decline copies it. Jobs from before v11
    have none and are counted in the totals and in no pair's line; the screen says how many.
  - **One query still reads the whole roster** (`EXPLAIN`: one scan of `assignment`, then seeks on
    `assignment_delivery_qa`, `assignment_event_assignment` and `assignment_analysis`).
  - Verified: the counting rules in node (red, then green); the migration from a v10 file; the triggers;
    the routes through Fastify's `inject` (pair on the record, the QA count surviving a dismissal and a
    review, a stale deferred project counting nothing, the eligibility read's `pairRecord`), each seen to
    fail with the server's change removed; the Roster in Chromium against a real server, in a new
    functional test. Not verified: a roster with hundreds of vendors; a real owner reading the figures.
  - Not built here: the record per specialty and decline reasons (built as #423, below); rework rounds
    and a sort or filter on an offer screen (none exists).

- **Issue #206 · ~~An event filter per webhook endpoint, and sending a failed delivery again~~ · DONE — `vendor-core/src/webhook-events.ts` (`WEBHOOK_FILTERABLE_EVENTS`, `parseEventFilter`, `filterAllows`), `.ctv` v12 (`webhook_endpoint_event`, two audit actions), `db/src/vendor/webhooks.ts` (`setWebhookEvents`, `listFailedWebhooks`, `redeliverWebhooks`), three routes in `server/src/webhooks.ts`, `web/src/{webhooks.ts,Webhooks.tsx}`**
  (2026-12-05; design note: `vendor-spec.md`, the issue #206 note, written before the code.) Louis chose
  this card and TypeScript (asked first). Of its five items, `assignment.overdue` had been built with the
  deadline clock (#126) and two were filed as #425. What it taught:
  - **The filter decides at queueing, in the event's transaction, never at sending.** A change applies to
    events from then on, so a row already queued keeps its retries whatever the owner ticks later, and a
    redelivery sends what was queued under the rules of its time even if the filter now leaves it out.
  - **The filter is absence-based, and `ping` is not a choice.** No rows is every event, as before, so no
    existing endpoint changed and "every event" keeps meaning new ones too; an empty list is refused
    (remove the endpoint instead). The event list moved to a module the package index exports, so the SPA
    offers the server's own list rather than a copy (`webhook.ts` re-exports it).
  - **A redelivery is the same delivery, from the start of its schedule.** Same id and body, attempts from
    0, due at once, so a receiver that got it after all dedupes it as a retry; the pending ceiling still
    holds, so "all" requeues what fits and says how many are left, and one row with no room is a 409.
  - **The screen kept its last list while reloading.** The endpoint list became empty during each reload,
    which tore down every line and lost what it had just said ("sent again"); seen in Chromium, fixed by
    keeping the last list read on screen until the next one arrives.
  - Verified: the filter's parsing in node; the outbox (filtered queueing, a test always sent, a queued
    row untouched by a change, the log entries, the failed list, a single and an "all" redelivery under the
    ceiling), with the filter and the attempt reset each seen to fail when removed; the routes through
    Fastify's `inject`, including a vendor's 403 and another tenant's 404, and the isolation walk; the
    Webhooks section in Chromium against a real server with a failing fake receiver. Not verified: a real
    receiver, and a roster with hundreds of failed rows (the list shows the newest 50).
  - Not built, filed as #425: the portal's order events, ports other than 443.

- **Issue #423 · ~~The vendor record per specialty, and decline reasons~~ · DONE — `vendor-core/src/{assignment,record}.ts` (`DECLINE_REASONS`, `vendorRecordBySpecialty`, `vendorRecordInSpecialty`, `declineReasons` in the record), `.ctv` v13 (`assignment.specialty`, `assignment_decline`), `db/src/vendor/{assignments,record}.ts`, `server/src/assignments.ts`, `web/src/{Job.tsx,Vendors.tsx,jobs.ts,vendor-record.ts}`**
  (2026-12-08; design note: `vendor-spec.md`, the issue #423 note, written before the code.) Louis chose
  this card, TypeScript (asked first), the scope (the specialty and decline reasons; rework rounds and an
  offer screen's sort left out) and the five reasons. What it taught:
  - **The specialty had nowhere to live, so the offer names it.** A project has none; the owner typed one
    only in the eligibility read. It is now an optional field of the offer, stored as a vendor's tags are
    (`normalizeSpecialty`) and frozen by trigger, as the pair is, and a repost copies it. A missing or
    unknown specialty refuses nothing.
  - **The decline note already existed.** Every vendor move carried an optional note into
    `assignment_event.note`, read only by the owner; no screen offered it. The form now does, and the
    reason is a row of its own (`assignment_decline`, immutable, refused for a job that is not declined),
    so the free text stays out of `audit_event` and out of the webhook body, which carry neither.
  - **The reasons add up to the declines.** The record counts declines by reason and the roster names the
    declines with none as "no reason given", so a vendor who chooses not to say is never read as having
    said something. The caveat now adds that a busy month is not a bad vendor.
  - **The answer form first sat beside Accept, centred.** Seen in a screenshot in Chromium; it now stacks
    below the other answers while open.
  - One query still reads the whole roster (`EXPLAIN`: the vendor index, then a primary-key seek on
    `assignment_delivery_qa` and on `assignment_decline`).
  - Verified: the counting and the labels in node; the migration, the triggers and the writes in `db`,
    each of the two writes seen to fail its test when removed; the routes through Fastify's `inject` (the
    specialty to the vendor, the reason to the owner only, a refused reason, the eligibility read's
    `specialtyRecord`); the decline form and the roster's lines in Chromium against a real server, in a new
    functional test. Not verified: a real vendor choosing a reason, or a roster with hundreds of jobs.
  - Not built here: rework rounds, built later as issue #427 (an edge back from `delivered`, not a
    new state), and a sort or filter on an offer screen (none exists yet).
- **Issue #209 · ~~The vendor's reminder: a job's deadline state in the app~~ · DONE — `vendor-core/src/deadline.ts` (`deadlineState`), `server/src/assignments.ts` (`deadlineState` on every job a vendor sees), `web/src/{jobs.ts,DeadlineChip.tsx,VendorFeed.tsx,Job.tsx}`**
  (2026-12-10; design note: `vendor-spec.md`, the issue #209 note, written before the code.) Louis chose
  this card, TypeScript (asked first), and the in-app half of it: the issue's reminder to vendors had
  assumed mail, which waits for #188, and its cascading offers wait for an owner who asks (filed on
  their own as #429). What it taught:
  - **A reminder need not be a message.** The vendor already opens their list; a job's state there,
    `overdue` or `due_soon`, read when the list is read, says what a mail would have, and nothing is
    stored or sent. It reuses the owner's lead and `canBeLate`, so the vendor and the owner's notices
    never disagree about what is late.
  - **One rule differs on purpose.** The owner's `deadline_soon` notice skips a job offered inside its
    own lead (noise at the moment of offer); a marker on a list is not a notice, so a job due in six
    hours is due soon from the start.
  - **The order is the SPA's.** Each feed group lists overdue, then due soon, then the rest in the
    server's order (`byUrgency`, a stable sort), so the feed's JSON order did not change and no other
    reader of it moved.
  - **The clock is the dispatcher's**, passed to the routes, so a test moves the notices and the marker
    with one fake clock.
  - Verified: the rule in node (each boundary, lead off, a job offered inside its lead, a closed job); the
    routes through Fastify's `inject` under a fake clock (feed, job screen, the owner's view, the lead
    changed to 72 and to 0, a declined job), seen to fail with `due_soon` removed; the chips and the order
    in Chromium against a real server, in a new functional test. Not verified: a vendor across time zones
    reading "due soon" (the lead is hours, so the zone does not enter), or a screen reader.
- **Issue #427 · ~~Rework rounds: a delivered job sent back to its vendor~~ · DONE — `vendor-core/src/{assignment,record}.ts`, `db/src/vendor/{rework,delivery,record}.ts`, `server/src/assignments.ts` (`POST /api/assignments/:id/rework`), `web/src/{vendor-record.ts,Vendors.tsx,Job.tsx,VendorFeed.tsx}`**
  (2026-12-11; design note: `vendor-spec.md`, the issue #427 note, written before the code.) Louis chose
  this card, TypeScript (asked first), and the shape: the same job reopened for the same vendor, pay
  unchanged. The issue's other item, a sort when offering, waits for an offer screen. What it taught:
  - **A round is an edge, not a state.** `delivered → in_progress`, the PM's, so no status list and
    no migration moved; the `assignment_event` row from `delivered` is the round, and the record and
    the vendor's view count it from the log when read. The webhook is the `assignment.in_progress`
    event already sent, with `from: "delivered"`.
  - **Only the first delivery locks.** `deliverAssignment` counts the job's `delivered` events in its
    own transaction and locks no payable and stores no QA count after the first: without that, the
    second delivery hit the payable's primary key and failed. The on-time and QA counts stay the first
    delivery's, so a round never improves a vendor's figures after the fact; the round is what shows.
  - **Two existing tests changed on purpose**: `delivered → in_progress` had been asserted illegal in
    `vendor-core` and in `db`; it is now the PM's move, and a vendor's attempt is the party error.
  - **The isolation probe's body gained a note**, so the missing-object control of a route that needs
    one gets past validation to its 404.
  - **A pool member can open a job someone else claimed**, so the vendor's view now names its reader:
    the rounds and the note are shown to the job's own vendor (and the owner) only. Caught in review
    on the PR, with a test seen to fail without the check.
  - Verified: the machine and the record counts in node; the round, its note, the second delivery
    (pay and QA count unchanged, seen to fail without the first-delivery check) and the summaries
    against a real `.ctv`; the route through Fastify's `inject` (the vendor's view and list, the
    grant kept, a missing note, a job not delivered, and the 404s); the vendor's note and marker and the
    owner's roster line in Chromium against a real server, in a new functional test. Not verified: a
    real PM and vendor going through a round, or a screen reader.
- **Issue #429 · ~~Cascading offers: widen an unclaimed offer group by group~~ · DONE — `vendor-core/src/cascade.ts`, `db/src/vendor/{assignments,feed,schema}.ts` (`.ctv` v14), `server/src/assignments.ts` (`cascade` on `POST /api/assignments`)**
  (2026-12-12; design note: `vendor-spec.md`, the issue #429 note, written before the code.) Louis chose
  this card, TypeScript (asked first), and the shape: when a group opens is worked out when read, never
  stored or scheduled. Capacity stays advice; the client's pool is checked for every group. What it taught:
  - **An instant per member row, not a wait on the post.** `opens_at` on `assignment_pool_member` is
    what lets a decline's repost copy the rows and carry the cascade on where it was. A wait measured
    from the repost's own time would have reopened the later groups' delay, and a test catches that.
  - **Nothing is written when a group opens**, so there is no timer to lose and no notice to repeat,
    and the deadline clock was not touched. The price is that no webhook says a group opened: the
    owner's view lists each group's opening time instead.
  - **Before their group opens, a later vendor is a stranger to the job.** The claim, both feeds, the
    job read and the offer detail all ask `isPoolMemberOpen` at the server's clock, so the same 404 a
    stranger gets is what they see. The vendor's moves now pass the server's clock, which a test
    drives.
  - **A cascade refuses a claim after the deadline**, as the card asked; a plain pool post keeps its
    old behaviour, and a group that would open after the deadline is refused at the post.
  - Verified: the rules in node; the post, the opening times, the claim at the boundary, the deadline
    refusal, the repost and the trigger that freezes a member's group against a real `.ctv`, each seen
    to fail with its rule removed; the route through Fastify's `inject` under a fake clock (the owner's
    view, the vendor's 404s and then 200s, the 409, seven malformed posts), seen to fail when the job read
    ignored the clock. Not verified: a real owner's pool going through a cascade. There is no offer
    screen, so the cascade is posted through the API and no browser test was added.
- **Issue #154 · ~~Margin report: the client's price less the locked pay~~ · DONE — `vendor-core/src/margin.ts`, `db/src/project/client-price.ts` (project v26), `db/src/vendor/payments.ts` (`listProjectPay`), `server/src/margins.ts`, `web/src/{Margins.tsx,margins-view.ts}`**
  (2026-12-14; design note: `vendor-spec.md`, the issue #154 note, written before the code.) Louis chose
  this card, TypeScript (asked first), and the shape: an admin types the client's price on the project
  and a report reads it against the pay that locked at delivery. The pay estimate per vendor at offer,
  the card's other half, waits for an offer screen (issue #434). What it taught:
  - **The price is typed, because the order is in another process's file.** A project knows its portal
    client but not its order, and the CAT server must never read `portal.sqlite`, so the admin's word
    for the price is the one source. Linking an order is left for a card that needs it.
  - **A margin with a pay in another currency is unset, not partial.** Subtracting only the pay in the
    price's currency would show a margin that leaves a cost out; the report lists the pay per currency
    and says why, and such a project stays out of the totals.
  - **Open jobs and unpriced tiers are flags beside a margin, never a reason to hide it**, since a
    project in progress is exactly the one an admin checks. A job in a rework round already has its
    payable, so it is not open, and a test catches that.
  - **A new tenant action, `margins`, rather than reusing `consent`** as the spend screen did: the
    action names what is guarded. The admin-only project path the spend routes used is now one shared
    function (`adminProjectPath`).
  - Verified: the rule and the amount parser in node; the setting, its log and its CHECKs, and the pay per
    project (open, declined, rework, incomplete) against real files, each rule seen to fail when removed;
    the routes through Fastify's `inject` (the report with three currencies, a pm's 403, a vendor's and a
    grantee's 404, seven malformed prices, another tenant's project kept out), seen to fail with the role
    check loosened; the screen's heading in the functional test. Not verified: a real admin's prices, or a
    screen reader.
- **Issue #436 · ~~A recreated project inherits a deleted one's roster assignments~~ · DONE — `db/src/vendor/assignments.ts` (`rosterNamesProject`), `server/src/app.ts` (`POST /api/projects`)**
  (2026-12-17; design note: `vendor-spec.md`, the #436 note.) Found by an automated review of #154's PR.
  A bug fix, so no stack question. What it taught:
  - **The bug was wider than its card.** The card named the margin and the review; reading every route
    that meets a job and its project found five more, and two of them grant access (accepting an old
    offer, and the reconcile that mends grants), so a vendor of a deleted project could have been let
    into a new one of the same name. The fix sits where the slug is given out, not in each reader.
  - **A roster row is history, so the slug, not the row, gives way.** Deleting or renaming the old jobs
    would rewrite the roster's record; refusing the name costs an owner one other name.
  - Verified: the lookup against a real roster (any status counts, a declined job included), seen to fail
    when declined jobs were left out; the route through Fastify's `inject` (refused and nothing created,
    a name no job was on reused, another tenant's roster ignored), seen to fail before the fix. Not
    verified: an owner meeting the message in the SPA.
- **Issue #434 · ~~Pay estimate per vendor at offer, against the client price~~ · DONE — `vendor-core/src/estimate.ts`, `server/src/assignments.ts` (`GET /api/vendors/estimates`), `web/src/Offer.tsx`, `web/src/offer-view.ts`**
  (2026-12-17; design note: `vendor-spec.md`, the #434 note.) Louis chose TypeScript. What it taught:
  - **The card was blocked on a screen, so the screen is most of it.** The owner's offer screen did not
    exist; it now lists every roster vendor with their fit (eligibility's reasons), record, pay estimate
    and, for an admin, margin, and sends a direct offer with a deadline. An offer refused for the
    client's pool asks before overriding it, so the one gate stays the server's.
  - **The estimate reuses the payable's own pricing** (`priceTierWords` at today, over the frozen-at-offer
    analysis), so it cannot disagree with what delivery locks unless the words change. The error two
    currencies raise became `MixedCurrencyError`, so the read can tell it from a missing vendor.
  - **What a pm may see is decided by the server, not hidden by the page**: no `price` key and null
    margins for a pm, through the `margins` action, seen to fail when loosened to `work`.
  - Verified: the rule (9 tests), the route through Fastify's `inject` (an admin's margins in and out of
    currency, a pm's none, a vendor's and another tenant's 404, an unspaced language), the screen's
    wording (9 tests) and the whole flow in a browser (`e2e/offer.spec.ts`: estimate, margin, offer sent,
    the vendor's feed holding it with the deadline). Not verified: a screen reader, and a roster larger
    than the handful of vendors the tests make (one analysis per read, then one pricing per vendor).
- **Issue #439 · ~~Offer screen: check vendor time off against the chosen deadline~~ · DONE — `web/src/Offer.tsx`, `web/src/offer-view.ts` (`eligibilityPath`)**
  (2026-12-17; design note: `vendor-spec.md`, the #434 note.) Found by an automated review of #434's PR, marked
  optional and filed rather than pushed. A bug fix, so no stack question. The screen read eligibility once,
  without the deadline, so the server judged time off over today alone. It now reads it again with the chosen
  date. Verified: the path (unit tests), and in a browser a vendor away inside the window is named only once a
  deadline is picked (`e2e/offer.spec.ts`, seen to fail before the fix).

- **Issue #158 · ~~Vendor-confirmed payable statement~~ · DONE — `vendor-core/src/statement.ts`, `db/src/vendor/statements.ts` (`.ctv` v15), `server/src/assignments.ts`, `web/src/{Statements,Statement}.tsx`, `web/src/statements-view.ts`, the statements section of `web/src/Payments.tsx`**
  (2026-12-19; design note: `vendor-spec.md`, the #158 note.) Louis chose the card, TypeScript (asked first) and
  the scope: the statement alone, without self-billing or an e-invoice, whose tax rules vary by country. What it
  taught:
  - **A statement is a list of payables, never an amount.** Its lines are assignment ids, frozen by trigger, and
    each payable is already frozen (#51b), so nothing on a statement can move after issue; its totals are the
    ledger's `totalsByCurrency`, read when asked. The lines reach the ledger through one more filter on
    `listLedger` (`statementId`), so the CSV and the totals are the pay run's own code, not a second copy.
  - **One live statement per payable is a trigger, not a route check**, and a withdrawn statement frees them: a
    correction is a withdrawal and a new statement, never an edit. The moves and who makes them are
    `statementMove`, which the SPA also asks, so a button on screen is a move the server allows.
  - **The export reuses an audit action rather than widen one.** A statement's CSV is logged as
    `payables.exported` with the statement as the subject, which avoided an `audit_event` rebuild for a new action.
  - Verified: the moves (5 tests), the repository (10, the triggers among them), the routes through Fastify's
    `inject` (issue, list, read, withdraw, CSV with its audit row, confirm, dispute, and the 404 for another vendor,
    a stranger and the owner's own side), the isolation probes for every new route, the screens' wording (5) and
    the flow in a browser (`e2e/statements.spec.ts`: issue, the vendor's dispute with a note, the withdrawal). Not
    verified: the printed page on paper (the print styles were not looked at in a print preview), and a screen
    reader.
- **Issue #443 · ~~Statement print: release the shell's height and scroll so a long statement paginates~~ · DONE — `web/src/styles.css` (`@media print`)**
  (2026-12-19.) Found by an automated review of #158's PR, marked optional and filed rather than pushed; a bug fix,
  so no stack question. The shell is a screen-high flex column whose page scrolls inside it, and print kept both,
  so a statement printed as one clipped viewport. In print media the shell now gives up its height and the page
  its scroll area. Verified: `e2e/statements.spec.ts` prints the statement to a PDF three inches tall and counts
  more than one page (seen to fail at one page before the fix). Not verified: how it looks on paper.
- **Issue #445 · ~~CI: raise vitest's hookTimeout on CI with testTimeout~~ · DONE — `vitest.config.ts`**
  (2026-12-19.) Found when PR #444 (CSS and a browser test only) failed `check` on two `beforeEach` hooks past
  vitest's 10 s hook default, in suites green on `main`: #276 had raised the per-test limit on CI to 20 s and left
  hooks out. Both limits now come from one value (`ciLimit`), so they cannot drift again; locally both stay vitest's
  defaults. Verified with a throwaway test whose hook waits 11 s: under `CI=1` it timed out before the change and
  passes after, and without `CI` it still times out. The failing hooks themselves were not reproduced (a loaded
  runner is not something this container can make).
- **Issue #171 · ~~Segment revision step~~ · DONE — `core/model/revision.ts`, `db/project/revisions.ts`, `web/src/revision.ts`**
  (2026-12-20; `v1-spec.md` §7.12.) Louis chose TypeScript and the revision step alone: the bilingual export (#448),
  error scoring (#449) and a reviser on a grant (#447) are cards of their own. A second person marks a confirmed
  segment revised; the mark is the segment's version at marking (`segment_revision`, project v27), never a status,
  so any later write makes it lapse without a single write path changing, and no reader of `SEGMENT_STATUSES` (the
  export, the memory, QA, a vendor's progress) learns a new value. `isRevised` is the one definition, asked by the
  server and the SPA. Marking logs `segment.revised` and taking it back `segment.revision_withdrawn`; `revise` is a
  new project action that `assigned_translator` does not hold, so revising is the tenant's staff's for now. Two
  things it taught: the word is "revision", because `GLOSSARY.md` already fixed it (ISO 17100's word) and kept
  "review" for an assignment's `reviewed`, so the first draft, written as "review", was renamed before it was
  committed; and the editor's key had to commit the open text before marking, since a mark on the version before
  the commit would lapse at once. The PR's automated review found two more, both fixed before merge: a new
  shortcut action made every stored set that lacked it fall back to the defaults (a person's own keys lost on
  upgrade), so an action a set does not name now takes its default; and the save queue's `whenIdle` resolves after
  a failed write too, so marking could put the reviser's name on the older stored text, so the mark now asks
  `landed` first. Verified: unit tests for the mark, its lapse and the cascade on a deleted segment,
  the route as owner and as a grantee (a 403 on both methods, the badges still visible), the SPA's filter, count
  and advance, and `e2e/revision.spec.ts` (marks from the cursor and the open editor, a reload, a refusal said
  aloud, an edit dropping the mark; seen to fail with the badge logic broken). Not verified: a screen reader, and
  nothing here makes a tenant ISO 17100 conformant.
- **Issue #448 · ~~Bilingual revision table~~ · DONE — `core/project/revision-table.ts`, `db/project/export.ts` (`exportRevisionTable`)**
  (2026-12-21; `v1-spec.md` §7.13.) Louis chose it and TypeScript; the card fixed it as an export only, and the DOCX
  form only, since an XLIFF file already exports as XLIFF. A file's segments as a Word table (number, source, target,
  status, revised, an empty Notes column), downloaded from the project page by the tenant's staff and logged as an
  export is (`project.exported` with `revisionTable: true`, and `file.downloaded`). What it taught: the SPA had no
  way to download a file at all until now, so the button is the first file download on the project page; and a
  document written from nothing has no original to compare with, so the OOXML check holds it to zero findings
  rather than the exports' differential bar. Verified: the text and tag markers, a hidden tag never shown and markup
  escaped (each test seen to fail with the rule broken), the row numbers and revised marks through the database, the
  route as owner and as a grantee (403), and a browser download (`e2e/revision.spec.ts`). Not verified here: the
  validator run (no .NET in the session; CI runs it), and the file opened in Word.
- **Issue #447 · ~~A reviser on a grant~~ · DONE — `db/vendor/revisers.ts`, `core/auth/authorization.ts` (`reviser`), `web/src/ProjectRevisers.tsx`**
  (2026-12-22; `v1-spec.md` §7.12.) Louis chose TypeScript and a plain grant from the project page over a paid
  revision job, which stays a card to file if wanted. `reviser` is the second project scope (read, edit, revise),
  platform v19 widening its CHECK; the tenant's staff give and withdraw it to a roster vendor, logged as every grant
  is, and the vendor's feed lists the projects they revise. What it taught: `grantProjectAuthorization` used to
  replace a different scope silently, harmless while there was one scope and a hole with two (accepting a job would
  have turned the project's reviser into its translator, and the reconcile would have done it on its own), so a
  grant now refuses to replace a scope, the accept route refuses a reviser the job, and the reconcile skips the pair
  with a reason. The rule that a translator does not revise their own work is read from the roster: any job of the
  vendor's on the project they did not decline. The feed reads the grants, not the roster index, which a test
  showed can be short when the roster file is written by another path. Verified: the scope table, the refusal to
  swap scopes and to grant the translator (each seen to fail with its rule removed), the routes as owner, reviser
  and translator, the feed, and `e2e/reviser.spec.ts` (made a reviser from the project page, opened from the feed,
  the revise key answered by the server, withdrawn). Not verified: a vendor on two tenants' rosters revising both,
  beyond the host filter the feed shares with the rest.

- **Issue #449 · ~~Error categories and severities in revision, rolled up per vendor~~ · DONE — `core/model/revision-error.ts`, `db/project/revision-errors.ts`, `db/vendor/revision-errors.ts`, `web/src/RevisionErrorsPanel.tsx`**
  (2026-12-23; `v1-spec.md` §7.14, `vendor-spec.md` #449 note.) Louis chose TypeScript and counts plus a weighted
  score. A reviser records an error of one of six categories and three severities on a segment (project v28,
  `revision_error`, audited without its note); the PM's sign-off counts the job's errors into the roster (`.ctv`
  v16, frozen by trigger); the record shows them as counts and as points per 1,000 words under the tenant's weights,
  which an admin sets (`scoring`, a new tenant action). The idea is MQM's and ISO 5060's, neither read, so the
  typology and the default weights 1, 5 and 10 are Tessera's and are said to be. What it taught: the vendor record's
  rule "never a score" was a decision, not a law, and it changed in one place with its reason, so the record now holds
  exactly one score printed after what it is made of; the score is read under today's weights rather than stored, so
  a change of weights rereads every vendor under one rule; and the count window is the project's (first delivery to
  sign-off), which holds while a project has one job and would count a second job's errors twice. The review caught that a plain rowid id gives the next error the id
of the newest one just withdrawn, so a second reviser's stale withdrawal would delete it: the id is `AUTOINCREMENT`,
the first in any file this product writes (`sqlite_sequence` appears beside the tables). Verified: the
  rules on weights, the score and the pass mark, the audit details (no note) and the chain, the freeze and its
  window (seen to fail with the window removed), the routes as owner, as the translator on a grant (403), as a pm
  (403 on the scoring) and as a vendor, the record through `/api/vendors` before and after a change of weights, and
  `e2e/revision-errors.spec.ts` (recorded, kept across a reload and withdrawn from the panel; the admin's form).
  Not verified: errors in the bilingual revision table (not built), and how a reviser reads the panel in a screen
  reader.
- **Issue #173 · ~~Real-time presence and per-segment locks~~ · DONE — `core/model/hold.ts`, `server/src/holds.ts`, `web/src/holds.ts`**
  (`v1-spec.md` §7.15). A segment open in one person's editor is **held**: another person's editor
  will not open it, and their target write, confirm, draft acceptance, split and merge of it are a 409
  naming the holder to the tenant's staff and "someone else" to a person on a grant (Louis, 2027-01-01:
  TypeScript, a hold that refuses, staff see who). Taken up before a real job showed a collision (the
  card's "not before"), at Louis's choice. Holds live in the server's memory, 60 s unrenewed; the
  editor renews every 20 s and polls the rows every 10 s, so no socket and no new dependency. Kept
  true: a hold is not needed to write and never replaces the version check; it refuses by account,
  so one person in two tabs is never refused by themselves; leaving a segment releases it only once its
  writes have landed (`whenIdle`), or the segment could be taken between a keystroke and its save. A
  merge asks for both its segments, so the next-segment read moved into `db` (`nextInParagraph`)
  instead of a second copy in the route. Caught on the way: the hold routes read the clock as a
  `Date.now` reference captured at startup, which a faked clock in the expiry test did not reach.
  The PR review found two more: a grid left for another file kept its segment held for a minute
  (it now releases what it held once its writes land), and one tab's release freed a segment another
  tab of the same person still had open (a hold is now kept per tab, refused by account).
  Verified: 6 rule tests, 6 route tests (every write refused while held; a removed guard fails
  them), 3 SPA tests and a two-browser functional test (`e2e/segment-holds.spec.ts`). Not built: the
  bulk jobs do not ask for holds (the version check and the replace preview guard them), and no
  screen shows where others are beyond the held rows.
- **Issue #335 · ~~A per-job process record an auditor can read~~ · DONE — `db/vendor/process-record.ts`, `GET /api/assignments/:id/process-record`, `web/src/ProjectJobs.tsx`**
  (2026-12-25; `vendor-spec.md` #335 note, `standards-register.md` §1 and §3.) Louis chose TypeScript. For one job,
  what it went through, read from the roster (its steps, the QA count frozen at delivery, the revision errors frozen
  at sign-off) and the project's log over the job's span (who edited, confirmed and marked revised, the QA set aside,
  the accepted machine drafts and their engine), never stored. Staff open it from a Jobs section on the project
  screen and download it as JSON; a vendor and a stranger get the missing job's 404. What it taught: the facts an
  auditor would ask for were all already written, because every write names its actor and the frozen counts exist
  for the vendor record; what was missing was one read that puts them side by side. A job's machine drafts are
  counted from `segment.target_set` events carrying the draft origin, never from today's origins, which an edit
  clears; a step's note is left out, because it is free text that can quote the client. The span is the project's,
  as #449's count is, so two jobs on one project at once would each see the other's work, and the record says so.
  The review caught two miscounts: a declined job's window never closed, so a reposted job's work was counted in
  it (the window now ends at either terminal state), and a confirm writes its status through the same
  `segment.target_set` as an edit, so a confirmer was counted as an editor (an edit is now a write whose tokens
  differ from the segment's previous state in the log).
  Verified: the read against a job with a draft, a revision, an error and a dismissal (the window seen to fail with
  the filter removed), an open job, a deleted project, the route as the owner, the job's vendor and a stranger, the
  isolation walk, the wording in node, and `e2e/process-record.spec.ts` (opened from the project screen and
  downloaded). Not verified: that it is what an ISO 17100 auditor asks for (the standard is unread), a record across
  many jobs, and a PDF.
- **Issue #334 · ~~A vendor's competence records~~ · DONE — `db/vendor/competences.ts`, `vendor-core/src/competence.ts`, `/api/vendors/:accountId/competences`, `web/src/VendorCompetences.tsx`**
  (2026-12-26; `vendor-spec.md` #334 note, `standards-register.md` §1 and §4.) Louis chose TypeScript and an evidence
  log with no ISO routes: ISO 17100 names the qualification routes a certified LSP evidences, nobody here has read it,
  so the card's own rule forbade taking them from summaries. A record (`.ctv` v17) is the tenant's qualification in
  its own words, a reference to where the evidence is filed (never the document), a role (translator or reviser,
  apart), a pair, an optional specialty and an optional end date. It is a row, never an edit, and is withdrawn by a
  row beside it, both immutable by trigger, so what the tenant held as evidence, and when, is never rewritten; a
  mistake is a withdrawal and a new record. Staff keep and withdraw records from a panel on each roster entry.
  What it taught: the text is about a person (a degree, a certificate number), so it stays out of the hashed audit
  detail, which names the record by id, role and pair; and the record is advice like eligibility, so nothing filters,
  offers or grants on it until Louis decides it should. Verified: the rules and the state in node, the repository
  (the triggers, a withdrawal of another vendor's record refused, seen to fail with the guard removed, and a log with
  no text), the routes as staff, a vendor and for a vendor not on the roster, the isolation walk, the panel's
  wording in node, and `e2e/competences.spec.ts` (kept, refused before the request, withdrawn, read again). Not
  verified: the ISO 17100 routes (the standard is unread), a stored document, a reminder when a record lapses, and
  a competence line in the process record. The new spec ran first in file order and showed that
  `e2e/offer.spec.ts` read the offer table's first row and so assumed its vendor was the only one on the shared
  roster; it now finds its vendor's row by name.

- **Issue #425 · ~~Webhooks for portal order events~~ · DONE — `portal-core/src/webhook.ts`, portal v16 and `db/src/portal/webhooks.ts`, `db/src/webhook-outbox.ts`, `packages/webhook-http` (the sender, moved from `server/src/webhook-send.ts`), `portal-server/src/webhooks.ts`, a Webhooks tab in `portal-server/src/public/admin.js`**
  (2026-12-28; `portal-v0-spec.md` §5a, written before the code.) Louis lifted the card's "not before a pilot
  asks" for the portal's events only, kept port 443 the only port, and chose TypeScript. Each tenant's portal file
  holds its own endpoints and outbox, and every order event queues `order.<status>` (and a pricing
  `order.priced`) in its own transaction: the queue is written in `insertOrderEvent`, the one writer of an order's
  history, so no route can forget it. The body is the delivery id, the event, its time, the order id and the two
  statuses, and nothing else. What it taught: the portal must not read the CAT server's files, so it cannot use the
  roster's outbox, but nothing stopped it from using the same code. The sender became a package of its own
  (`@cat-tool/webhook-http`, one place either server calls a URL a person typed), and the outbox bookkeeping
  (queue with the pending ceiling, due, settle on the retry schedule, prune, the list's counts) became
  `webhook-outbox.ts`, which the roster's repository now calls too, so a fix to either reaches both. The portal
  signs with the same header and secret format, so one receiver verifies both. The dispatcher is per portal app,
  started on ready and stopped before the database closes, and nudged after any write's response rather than on
  each route. The review caught two dispatcher faults: an endpoint removed while its delivery was out left nothing
  to settle and the pass threw, unhandled, from a timer (a removed row is now taken as cancelled, and a background
  pass reports its failure to the log); and pruning ran only while something was pending, so a quiet portal kept
  its settled rows (it now prunes every pass). Each has a test, seen to fail first. Verified: the body in node; the outbox (queued only with an endpoint, one row per endpoint, nothing
  for a rolled-back transition, no client text, the attempts and pruning), seen to fail with the queue call
  removed; the routes through `inject` with a fake sender and resolver (another port, an unresolvable name and a
  private address refused, the secret once and never in the list, a client's link and no session refused, the
  signature checked with the secret the admin saw, a retry left waiting, removal), the gateway's credential walk
  over the new routes, and the Webhooks tab in Chromium against a portal with a fake resolver (refusal shown, secret
  shown once, a test delivered by the real dispatcher, removal). Not verified: delivery to a real receiver from a
  deployment. Not built: ports other than 443 (filed as #457), a per-event filter, a manual redelivery and a
  list of failed deliveries, each the CAT server's design when wanted.
- **Issue #459 · ~~Roster webhooks: a removal mid-send throws, and idle rosters are never pruned~~ · DONE — `server/src/webhooks.ts`**
  (2026-12-28.) The CAT server's dispatcher had both faults #425's review found in the portal's. An owner who
  removed an endpoint while its delivery was out left no row to settle, `settleWebhook` threw a `VendorError`,
  and a pass started by the timer or a nudge (`void this.runOnce()`) ended in an unhandled rejection, which can
  stop the process. The missing row is now taken as cancelled, and a background pass goes through `background()`,
  which reports a failure to the app's log (`onError`). Pruning ran only for a tenant with pending work, and a
  tenant with none drops out of the drained set, so a quiet roster kept its settled rows forever. Unlike the
  portal's one file, a roster is not opened while it has no work, so pruning moved out of the per-tenant pass into
  a sweep of every roster once a day (the first pass after start, then daily), which the 14- and 30-day retention
  makes plenty. The review then caught a fault both dispatchers shared, from #425's own fix: the check for a
  closing app sat between a request's answer and its settle, so an answer that arrived while the app stopped was
  dropped and the delivery sent again on the next start. `stop` already waits for the pass and the file closes
  after it, so the check now comes before a send, never after; a test in each server, seen to fail first. What it
  taught: a fix found in one copy of a design is a question to ask of the other copy the same day, which is why it
  was filed rather than left as a note in the portal's record, and the copy that was fixed first is not thereby
  right. Verified: four tests
  against the dispatcher alone, each seen to fail first (a held send with the endpoint removed resolves the pass, a
  throwing sender reaches `onError` from the timer, a request out while the app stops is recorded as delivered,
  and a roster with nothing pending loses its delivered row 15 days on); the whole webhook suite through `inject`. Not verified: a removal mid-send against a real receiver.
- **Issue #177 · ~~A client review round inside the portal~~ · DONE — `portal-core/src/order.ts` (`assertMoveBy`, `changeRequestNote`), portal v17 in `db/src/portal/schema.ts`, `setStatus` in `db/src/portal/orders.ts`, `POST /api/client/orders/:id/accept` and `/request-changes` in `portal-server/src/app.ts`, the review section of `public/client.js`, `foreignKeysOff` in `db/src/migrate.ts`**
  (2026-12-28, `portal-v0-spec.md` §2c.) Louis chose the scope before any code: from `delivered` the client accepts
  or asks for changes with a comment, which may name one delivered file; the order carries the round as two new
  states, `accepted` (terminal) and `changes_requested` (back to `in_progress`, then delivered again), and nothing
  is written to a segment table or a memory. TypeScript, as two states and a comment have nothing to measure. The
  moves are the client's alone, held in `setStatus` by the actor's kind (`OrderActorError`, a 409), as the
  approval rule is; the comment is the event's note, never in an audit detail, a webhook body (`order.accepted`,
  `order.changes_requested`) or the admin's email, which names the order and the client. The round is counted from
  `order_event` when shown, the deadline agenda takes the order as open again, and an update order may follow an
  accepted order but not one whose round is open. What it taught: widening `translation_order`'s status CHECK was
  the first migration to rebuild a table other tables reference, which `rebuildTable` had refused since #64. The
  runner now takes `foreignKeysOff` on a migration: foreign keys go off before `BEGIN` (they cannot change inside a
  transaction), the rename runs with `legacy_alter_table` on so every `REFERENCES translation_order` (four
  tables and its own `previous_order_id`) keeps naming the table rather than following the renamed copy, and the
  whole file's `foreign_key_check` must be empty before commit. Found while testing, not caused by the change:
  #425's webhook tests pinned the dispatcher's clock to 10:00 that day while rows are queued at the real time, so
  they went red on `main` once 10:00 passed; the clock is now a minute ahead of the real one, in its own commit.
  Verified: the transitions and the actor rule in `portal-core`; the v16 to v17 upgrade with rows in every state,
  keeping every reference and an empty foreign key check; a migration that breaks a key is rolled back; the review
  through the routes, including a foreign file, a missing comment, an admin's attempt and a whole second round;
  removing the actor check fails three tests. Not verified: the pages in a browser by a client, and an email
  through a real SMTP server.
- **Issue #159 · ~~A portal quote that reflects the client's own memory~~ · DONE — `PRICE_BANDS`, band pricing and `bandLineTotal` in `portal-core/src/pricing.ts`, band lines in `quote.ts`, portal v18 in `db/src/portal/schema.ts`, `db/src/portal/memory-bands.ts` (`analyseOrderAgainstMemory`), band percentages in `rates.ts`, `bandWords` in `setWordCountAndPrice`, `POST /api/admin/orders/:id/memory-analysis` in `portal-server/src/app.ts`, the band form in `public/admin.js`**
  (2026-12-31, `portal-v0-spec.md` §4c.) Louis chose the scope before any code: the admin counts an order's uploads
  against the client's linked memory by match band, as advice; a rate may carry a percentage per band, set by the
  admin, and with none every band is the full rate, so no existing price moves; the quote shows a line per band;
  and no public calculator, so the rate card stays private. TypeScript, since the matching is the existing exact and
  FS-2 lookups and nothing measured points at the language. The bands are the vendor tiers' names without `ice`
  (a test ties the two lists), so a band means the same in a vendor's pay and a client's price. The analysis opens
  the `.ctm` read-only as the client's export does, segments each DOCX with `core`'s rules, looks each sentence up
  by hash and then by FS-2 score from 50, and for an update order skips the sentences of the version it replaces, so
  the bands split the same changed words the update is quoted on. The bands split the order's words and never change
  them: every target's bands must add up to the confirmed word count, a rate cannot price by band and carry a
  per-file minimum (nobody has said which words a minimum counts), and an order is priced by band or per file, not
  both. Each band's amount is rounded to the cent before the line is summed, so a quote's band rows add up to its line.
  The PR review caught two gaps, both fixed with a test that fails without them: the analysis went straight to
  `assembleFile`, which reads a package whole, so a small upload that inflates past the word counter's cap could
  stall the request thread (it now asks `countDocxWords` first, as `countChangedDocxWords` does); and an update
  order's file whose earlier version had gone missing was counted as all new, where it is now not counted.
  Verified: the pricing and quote arithmetic in `portal-core`; the analysis against a real `.ctm` (exact, fuzzy, new,
  a target the memory has nothing for, a file it cannot count, an update order, a rerun, an unreadable memory), the
  memory's bytes unchanged afterwards; the routes, including a client's 401, the client's order showing no band; a
  broken exact lookup fails three tests; the admin's order and rates screens in Chromium against a running portal,
  from the count to a band price and a quote whose band rows add up to it. Not verified: a real client memory, a real
  Word file, and the quote printed.
- **Issue #457 · ~~Webhook ports other than 443~~ · DONE — `parseWebhookPorts` and `validateWebhookUrl` in `vendor-core/src/webhook.ts`, the port in `webhook-http/src/index.ts`, `webhookPorts` in both servers' `config.ts`**
  (2026-12-31.) Louis chose an operator's list, ports 1024 and up, and TypeScript. `WEBHOOK_EXTRA_PORTS` is one
  comma-separated list that both servers read, so a deployment has one answer; a tenant cannot widen it, and an
  entry outside 1024 to 65535 (or not a number) stops the server at start, naming the entry, rather than being
  read as something else. `validateWebhookUrl` takes the list and every other rule stays (https, a host name, a
  public address); the sender checks it again on every attempt with the list in force then, so a port taken off
  stops deliveries to it, and it now dials the port it checked. The stored and shown host carries a port that is not
  443 (`URL.host`), so two receivers on one host can be told apart in the list and the audit detail. What it
  taught: the request never set a port, so 443 was a property of the HTTPS client's default and not of the code;
  the port is now passed explicitly and a test asserts 443 when none is named. Verified: the parser and the URL
  check, the sender (8443 dialled, refused once off the list), both servers' registration routes and config,
  removing the port from the request or the list from the portal's route fails a test. Not verified: a delivery
  to a real receiver on another port. The CAT SPA's form has no port hint to change; the portal's tab now says the
  operator may allow another.
- **Issue #220 · ~~A retainer plan per portal client~~ · DONE — `portal-core/src/plan.ts` (`planBalance`, `planCoverage`, `planPrice`, `microsToAmount`), portal v19 in `db/src/portal/schema.ts`, `db/src/portal/plans.ts` (`createPlan`, `endPlan`, the draw and release `setStatus` calls), `db/src/portal/plan-pricing.ts` (`priceOrderUnderPlan`), the plan routes in `portal-server/src/app.ts`, the Plan screen in `public/admin.js` and the plan on `public/client.js`**
  (2027-01-01, `portal-v0-spec.md` §10.) Designed 2026-10-11; Louis settled the open questions the day it was built,
  taking the spec's proposals: each target draws its words, months count from the start date, a file under the
  per-file minimum draws the minimum, a plan covers every pair the client orders, overage is at the plan's rate
  unless it names an overage rate, and covered words cost nothing on the order, since the fee is invoiced outside the
  portal. Rush is charged on top, as its percentage of what all the words would cost at the plan's rate. TypeScript.
  The balance is never stored: `plan_draw` is append-only and `planBalance` replays it, first in first out, a release
  giving back to the months its draw took from, so words released after they expired stay expired. What it taught:
  the design froze the draw at approval but priced at pricing, and the two can disagree when another order is approved
  in between. A pricing therefore stores what the plan covers (`order_plan_quote`), reserving nothing, and the approval
  reads the coverage again and refuses a different one with a 409 (`PlanCoverageChangedError`), so an approval is
  still consent to the figure shown. A plan starts on day 1 to 28, so no month is clamped, and today or later, so no
  month is granted before the plan existed; an end is a calendar date after today, so no draw already made (all are
  today or earlier) falls outside the plan (a PR review found both that and a `Date.parse` that rolled `2027-02-30` into
  March). The export is a plan's **history**, not a
  statement, because "plan statement" already names the chat connector's D15 statement. A plan order is not priced by
  band: a covered word costs nothing whatever its band. Verified: the pure rules (31 tests), the repository (16,
  including a competing approval, a cancel released once, the triggers and the audit chain), the routes (another
  client's plan is a 404, the client reads only its own, a band pricing is a 400), the pages' markup; removing the
  draw and release calls fails five tests. Not verified: the screens in a browser, and a plan over a real year of
  orders.

### Epic 14 — Tenancy (spec'd 2026-10-23, not started)

Design in `planning/tenant-spec.md` (issue #290, decisions D1 to D11). Louis's
call on 2026-10-23: Tessera is sold to other Language Service Providers, so a
**tenant is a customer LSP**. Today the owner account is the tenant in all but
name (it owns the storage root, the roster, the consents and the grants), which
is why this is a re-keying and not a redesign: the existing owner's root becomes
their tenant's root and no file moves. Worth carrying forward:

- **A vendor is not tenant staff.** A freelancer serving two LSPs has one account
  and a roster entry in each; staff belong to one tenant through a membership
  table (`UNIQUE (account_id)` in v1, so "two tenants" is a relaxed constraint
  later, not a migration).
- **Five leaf tables key on `owner_id`** (`project_authorization`,
  `roster_membership`, `vendor_invitation`, `client_engine_consent`,
  `client_engine_default`); all can be rebuilt with `rebuildTable`. `account`
  cannot (it is referenced), so `account.storage_root` stays as an unread leftover.
- **Stack decided:** TypeScript, no Rust/Wasm (spec D11).
- **Signup, plans and billing are not in this epic** (spec §9 O4): the first LSP
  is provisioned by the operator.

**#204 · ~~Tenant and tenant_membership, backfilled from the owner accounts~~ · DONE — `db/src/platform/tenants.ts` (`insertTenant`, `renameTenant`, `getTenantForAccount`), `db/src/platform/create-tenant.ts`, platform schema v8, `core/src/auth/authorization.ts` (`TENANT_ROLES`), `server/src/{create,rename}-tenant.ts`** (2026-10-23; card #291, Epic 14, `tenant-spec.md` §4, §5, D12)

Nothing reads the new tables yet; slice 2 (#205) moves the readers. What it taught:

- **The migration backfills one tenant per existing owner and takes the account's
  `storage_root`**, so no file moves. It writes no audit event and no real name
  (`Tenant <id>`, then `rename-tenant`): an author is never invented, and the first
  tenant's name is data typed by the operator, never repo content (D12).
- **`createAccount` founds a tenant for every owner, in its own transaction.** The
  card said only "backfill", but an owner made after the migration would have had no
  tenant, and slice 2's backfill would never have seen it. A vendor founds none, and
  the schema's trigger (`tenant_membership_staff_only`) refuses to make one staff, so
  D3 holds even for a write that skips the repository. This replaced the
  `bringTenantLevel` mender the spec first proposed: a tenant and its admin are two
  rows in one file, so there is nothing to mend.
- **A tenant takes its founding admin's account root, always**, not a fresh `t/…` one
  (spec D4 as first written). Until slice 2 the readers still build every path from the
  account's root; a tenant with a different root would name a directory nothing is in.
- **Two existing tests changed on purpose**: `audit.test.ts` now sees `tenant.created`
  after `account.created`, and the v6-migration test writes its v5 fixture with raw SQL
  because today's `createAccount` needs the v8 tables. The `user_version` checks are 8.
- Verified: 25 new tests, each seen failing first (repository, trigger, role list, migration backfill on a v7
  file with owners and a vendor, audit chain intact across the rebuild), the whole suite
  and `pnpm test:golden`, and a real run of both commands on a scratch file (a duplicate
  email left no second tenant; a blank name, an unknown tenant and a non-number refused).
  Not verified: any route or screen (none reads a tenant yet).

**#205 · ~~Key ownership on the tenant, not the owner account~~ · DONE — platform schema v9 (`rekeyTable`), `db/src/platform/{authorization,membership,invitations,client-engine,audit}.ts`, `db/src/vendor/reconcile.ts`, `server/src/{app,storage,assignments,invitations,webhooks,engine,draft,jobs,roster}.ts` (`sessionAccount`, `sessionTenant`, `ownTenant`, `req.membership`), `web/src/{api,route,project-key}.ts` and the components that carry the id** (2026-10-23; card #292, Epic 14, `tenant-spec.md` §4, D6)

The tenant, not the owner account, owns the files, the roster, the consents and the grants.
Translations between the two vocabularies, for reading the older entries below: `?owner=<account id>`
is `?tenant=<tenant id>`; `owner_id` is `tenant_id`; `ProjectRef.accountId` is `tenantId`;
`listRosterOwners` is `listRosterTenants`; `listAuthorizationsByOwner` is `listAuthorizationsByTenant`;
a feed row's `owner` is `tenantId`; `openProject` returns `tenant`, not `owner`. What it taught:

- **The compiler found the paths, not the keys.** `storage.ts` took an `Account`, so the first
  pass compiled with the account's root still flowing everywhere. Changing its parameter to a
  `Tenant` turned every call site into an error; the `owner(req).id` uses that are plain numbers (a
  job's key, a glossary session's, an audit project ref, a nudge) had to be found by reading. Each
  now says tenant.
- **Ids that are not account ids.** A tenant's id equals its founder's account id only until a vendor
  sits between two owners, so code that confuses them passes every simple test. The new tests make
  accounts so that no tenant id equals its founder's (`tenancy.test.ts`; `tenant.fixture.ts`), and
  the migration test uses owners 1 and 3 around a vendor. A mutation check (job lookup keyed on
  the account again) fails the jobs test, so it is not green by luck.
- **`rebuildTable` cannot re-key.** It copies the old table's columns by name, and the old column is
  the point. `rekeyTable` (in the migration) creates the new table, copies through
  `tenant_membership`, and swaps. A row whose owner has no tenant aborts the whole migration with a
  message and discards nothing; the runner's backup is the way back. The five tables are leaves, so
  the swap needs no foreign-keys-off step.
- **A dropped CHECK is a lost invariant unless something replaces it.** `account_id <> owner_id` on
  grants and on the roster index meant "you do not grant yourself your own project". With a tenant on
  the other side it became two triggers (`*_not_staff`), because SQL cannot compare an account to a
  tenant by column. Left out, the repository would have been the only guard.
- **A vendor's reads stayed what they were.** A vendor has no tenant, and on every owner-only read the
  old behaviour was its own empty storage root: an empty list, or the identical 404. Turning that
  into a 403 would have told a vendor what it is and would have broken the documented "a stranger and
  a vendor get one 404" contract (CLAUDE.md, vendor routes). So reads use `ownTenant` and answer as
  before; only a route that would create something refuses (403). One real change: a vendor can
  no longer create a project, memory or glossary in its own root, which it could by accident.
- **An invitation needs a person.** The vendor account an acceptance creates was attributed to the
  owner who vouched for it. A tenant is not an actor, so `vendor_invitation` gained `invited_by`
  (backfilled from the old `owner_id`), and `bringRosterLevel` attributes each added vendor to it.
- **Subject ids in a log.** `projectSubjectId` is now `t<tenant>/<slug>`; earlier events keep
  `<account>/<slug>` and `owner_id` in an `invitation.accepted` detail. No reader keys on either.
- **Jobs and glossary sessions are the tenant's.** A colleague polls or cancels an import another
  staff member started, which is the point of a tenant; the tests insert a second membership by SQL
  until slice 3 (#206) let an admin add one.
- Verified: 3 new migration tests (all five tables re-keyed with owners 1 and 3 around a vendor, the
  invitation trigger and the indexes kept, an orphan refused with a rollback) and 9 new isolation tests
  (`tenancy.test.ts`: staff share a tenant's projects, memories, jobs and root; a vendor has no tenant;
  a grant opens one project by tenant id and the account id opens nothing; a second staff member is a
  membership inserted by SQL until #206). Seen failing before the change: the migration tests and
  the staff-sharing, vendor and grant tests; the stranger-gets-the-same-404 and memories-apart
  tests passed before too (account scoping gave them), and stay as regression guards. The jobs test
  was checked by mutation (job lookup keyed on the account again fails it). The old tests were
  converted to tenant ids, and the two new triggers are asserted in the authorization and membership
  tests. Then the whole suite (198 files, 2942 tests) and `pnpm test:golden`. Not verified: any screen
  in a browser. Not run: `pnpm test:ooxml`, `test:gate` (nothing under `core/docx`, `core/model`,
  `core/project` or `db/project` changed).
- Not built then: staff roles and adding staff (built in #206), the route-by-route isolation matrix (#207), a portal
  per tenant (#208), a subdomain per tenant (#209).

**#206 · ~~Staff roles inside a tenant, and inviting staff~~ · DONE — platform schema v10 (`staff_invitation`, last-admin triggers), `db/src/platform/{staff-invitations,tenants,accounts}.ts` (`joinTenant`, `changeTenantRole`, `removeTenantStaff`), `core/src/auth/authorization.ts` (`tenantRoleAllows`), `server/src/{staff,app}.ts` (`tenantFor`)** (2026-10-23; card #293, Epic 14, `tenant-spec.md` D5, §6)

An admin lists, invites, changes and removes staff; a pm does the work and is refused the admin's
routes. What it taught:

- **One table, asked by a function.** `tenantRoleAllows(role, action)` over `TENANT_ACTIONS`
  (`work`, `staff`, `consent`, `webhooks`): an admin may all, a pm only `work`. The server's
  `tenantFor(req, action)` does the role check and the tenant lookup in one call, so a route cannot do
  one and forget the other. It returns null for a vendor (reads stay empty or 404, as slice 2 settled)
  and throws a 403 for a pm. Staff, engine consent (both GET and PUT) and every webhook route use
  it; the project-level engine override and draft runs stay a pm's.
- **A staff link is a table of its own, not a flag on the vendor one.** `staff_invitation` fixes
  the tenant and role at invitation and freezes both, with the state, by trigger. Acceptance reads
  them from the row; the request names neither, so a link cannot attach to another tenant or in
  another role. The two kinds have separate public routes (`/api/staff-invitations/open|accept`)
  and a vendor token is a 404 on the staff route and the reverse.
- **Joining is not founding.** `createAccount` takes `joinTenant` and then founds no tenant; an
  invitee is an `owner` account that is staff of someone else's tenant. Created and added by
  the inviting admin (they vouched), accepted by the new account, as with a vendor.
- **A tenant keeps an admin, in the schema.** Two triggers refuse deleting or demoting the last
  admin of a tenant, beneath the repository's `LastAdminError`. The first draft of an old test
  (a role CHECK, by `UPDATE` on the only admin) was answered by the trigger, which fires before the CHECK; the test
  now uses a pm. Removing someone deletes their `account_session` rows in the same transaction,
  so a removed person is signed out at once (seen: the next request is a 401).
- **One person, one tenant (O1) is kept by an answer, not a rule.** An address that already
  has an account is refused at acceptance with the link left pending, as for a vendor.
- **Audit.** `tenant.member_added`, `tenant.member_removed` and `tenant.role_changed` carry account
  ids and roles, never an address; the invitation subject is `staff_invitation`.
- Verified: 17 db and 17 server tests, each seen failing first; the pm refusal was checked by
  mutation (`tenantFor` without the role check fails two tests). `tenancy.test.ts` now makes its second
  staff member with `joinTenant` instead of editing the tables by hand. Not verified: any screen (none
  exists, #300). Not built: offboarding a removed account (it stays, tenantless), reassigning
  a removed person's work.
- Not built: a staff screen (#300), the isolation matrix (#207), a portal per tenant (#208), a
  subdomain per tenant (#209).

**#207 · ~~Isolation test matrix across every route~~ · DONE — `server/src/isolation.test.ts`, `server/src/app.ts` (`BuildAppOptions.onRoute`)** (2026-10-23; card #294, Epic 14, `tenant-spec.md` §6 invariant 1)

One test walks every route the app registers with a session of tenant A against tenant B's
project, file, segment, memory, job, assignment, webhook, invitation, staff member and client
number, and requires what a missing object gets: the same status and the same body. What it taught:

- **The app lists its own routes.** `buildApp` takes `onRoute` (Fastify's hook, one call per
  route) and the test reads the registered list, so a route added later without an entry fails
  `every route is classified`, and an entry whose route is gone fails it too. Every
  `/api/projects/:name/...` route needs no entry: it is probed automatically, plain and with
  `?tenant=<B>`, because that is exactly what the rule is about (over 100 of its 170 probes). The other routes
  are `public`, `list` (the body must name nothing of B's), `own` (writes in the caller's tenant)
  or `object` (B's id against one nobody has). Fastify's generated HEAD and OPTIONS are not ours and
  are left out.
- **A control that is not a 404 proves nothing.** A request turned back by body validation is
  the same for B's object and for a missing one, so a probe whose control is not 404 fails and says
  to give it a body that gets past validation. The first run found four such probes (a memory's stale
  scan wants a glossary and a pair, a payment wants a date) and one control that is rightly 200 (a client
  number nobody configured is a plain default, so that entry says so).
- **Ids are tenant-local, so the probing session must hold nothing.** The first run reported a
  leak that was not one: the matrix had made a project and a webhook in A with B's names and ids, and
  the answers were A's own. The probes that create things in A (`own`) now run last, still with B's
  names (same name in two tenants is itself the case), and B's own view of its data is compared
  before and after the whole run, which also catches a write that answered 404 and happened.
- **No leak was found.** Every route already answered as a missing object did, which is slice
  2 doing its job. The test's worth is therefore shown by mutation, and both were seen: a grant
  check removed from `openProject` fails the project probes, a job lookup keyed on the wrong tenant
  fails `GET /api/jobs/:id`, and a new route with no entry fails the classification.
- Not covered: **grantees** (invariant 3, a grant opens one project, is in `tenancy.test.ts`), a
  vendor session as the prober (a vendor has no tenant and a 404 or empty answer there is
  `tenancy.test.ts`'s), and the routes of `portal-server`, which is not per tenant yet (#208).
- Verified: 3 tests; the whole suite and the gate (see the PR). The audit half of this card moved
  to its own entry (#211) because it needs Louis's answer to spec §9 O3.

**#210 · ~~A staff screen in the SPA~~ · DONE — `web/src/{Staff.tsx,staff.ts,Accept.tsx,App.tsx,route.ts,api.ts}`, `server/src/app.ts` (`/api/me` `staffRole`)** (2026-10-23; card #300, Epic 14, `tenant-spec.md` D5)

An admin lists staff, invites by a one-time link, withdraws a link, changes a role and removes
someone from `#/staff`; a colleague opens the link at `#/join/<token>`. What it taught:

- **The shell has to be told the role.** `/api/me` now carries `staffRole` (`admin`, `pm` or null for
  a vendor), read from the membership on every request so a changed or removed role shows at
  once. It exists only to hide what the server would refuse: the Staff link and screen, and the
  webhooks panel on the Vendors page, which a pm would otherwise see fail with a 403. The login
  response does not carry it, so the shell reads `/api/me` after every sign-in as it already did.
- **One accept page, two links.** `Accept` takes `kind="staff"`: another endpoint pair and
  wording, and no "already has an account, sign in to join" path, because a person is staff of one
  tenant and the server answers 409 with the plain message. Its route is `#/join/` and the vendor
  one stays `#/invite/`; a token of one kind is a 404 on the other's page, as on the server.
- **Grey out what is known to be refused, say why.** `memberControls` (pure, tested in node)
  turns off the demote select and the Remove button for the only admin and shows the reason, since the
  schema would refuse it with a message nobody wants to meet by clicking. Everything else is the
  server's to refuse.
- Verified: 7 new web tests (link, routes, the controls), 1 server test (seen failing first), and a
  real run in a browser against the built SPA: the admin invited a pm, the link opened the accept page and
  signed the pm in, who saw no Staff link, an empty `#/staff` and no webhooks panel; the admin promoted
  and removed the pm, whose next page load was the login screen; no console error. Not verified:
  a narrow window or a screen reader.

**#211 · ~~A tenant-scoped audit view, with `tenant_id` in the platform audit hash~~ · DONE — `core/src/audit/chain.ts`, platform schema v11 and v12, `db/src/platform/{audit,audit-write}.ts`, `server/src/{tenant-audit,export-tenant-audit}.ts`, `web/src/{Audit.tsx,audit-view.ts}`** (2026-10-23; card #302, Epic 14, `audit-spec.md` §3.1, `tenant-spec.md` O3)

A tenant's admin reads their own slice of the platform log (`GET /api/audit`, `#/audit`), and the
operator can cut one tenant's slice to a file. Louis decided O3 on 2026-10-23: yes, the tenant id
is in the hash. What it taught:

- **The hash input changed without changing a single old hash.** `tenant_id` is a ninth
  element of the canonical array only when it is set, so every row written before the column, and
  every project, portal and roster event, still hashes as eight elements. `chain.test.ts` pins that
  a null tenant hashes exactly as before and a set one does not; `tenant-audit.test.ts` runs the v10
  to v11 migration over a real chain and checks it verifies before, after and with a new tenant event
  chained on. Moving an event between tenants by editing the column (the trigger dropped, as someone with the file
  could) is a break found by `verifyAudit`; seen failing when the element was left out.
- **A tenant's slice starts where the column does.** An event written before v11 is immutable
  and hashed, so it has no tenant and never will; the screen says so. The first tenant is not live yet, so
  nothing real is lost.
- **A tenant is named at every write, or the write does not compile.** `appendPlatformEvent` takes
  `tenantId: number | null` as required as the actor is, and an ESLint rule keeps the platform files off
  `appendAuditEvent`. Going through every platform call site gave a rule per event: the project's tenant for
  a project, its grant and its download (never the actor's); the founded or joined tenant for the account
  that founded or joined it; the inviting tenant for an invitation and for the vendor account it makes;
  the staff member's tenant for a sign-in and sign-out, and none for a vendor's, which sits across
  rosters; a refused login none. `createAccount` now writes `tenant.created` before
  `account.created` (the second needs the tenant's id), so the two tests that read that order changed on
  purpose.
- **The log is an admin's.** `audit` is a fifth `TenantAction`, admin only (`tenantFor`), because the
  log names every staff member's acts and the label each was written with. A vendor gets an empty
  list as on every tenant-only read; `GET /api/audit` is a `list` entry in the isolation matrix.
- **An export is content leaving, so it is logged first.** `tenant.audit_exported` (schema v12, a
  count and a digest, never an event) is written in the export's transaction before the text is
  returned, and the command refuses an existing file before logging anything. The header of the file says
  whether the **whole** log verified when it was cut: a slice has gaps by nature and cannot verify alone.
- Verified: 16 db tests, 5 server tests, 3 core tests and 5 web tests; mutations seen failing (the
  ninth element left out of the hash, a rename written with no tenant, the route reading the wrong
  tenant, which also fails the isolation matrix); the CLI run on a scratch file (a second run, an existing
  file and an unknown tenant refused); and a real run in a browser (the admin's invite showed in
  Activity, and a pm saw neither the link nor the page). Not verified: a very large log paged in a browser.
- Not built: showing events from before the column; offboarding itself (`tenant-spec.md` §6 invariant 7,
  which this export serves).

**#208 · ~~A portal per tenant~~ · DONE — `portal-server/src/{gateway,tenants,tenant-cli,add-portal-tenant}.ts`, `config.ts` (`PORTAL_TENANTS_FILE`), `app.ts` (`onRoute`)** (2026-10-23; card #295, Epic 14, `tenant-spec.md` D13, `portal-v0-spec.md` §9a)

Louis chose one portal file per tenant (O2) on 2026-10-23. A tenant's portal is the existing portal
app over that tenant's own `portal.sqlite` and storage folder; a gateway finds it by host. What it taught:

- **The cheapest isolation is not filtering.** The portal app is a closure over one database
  and one storage root. Building it once per tenant, instead of threading a tenant through about forty
  routes and the repository, means no query can reach another tenant's rows because the connection is not
  there, and the existing 1,400 lines of portal tests are untouched. The gateway is about eighty lines and
  decides one thing: which app. A `tenant_id` column would have meant a back-fill and a filter on every
  query, with one missed filter a cross-tenant leak.
- **A host, not a path or a token.** The SPA calls root-relative `/api/...` and a client link is a
  fragment, so a path prefix would have changed both, and a token alone cannot say whose file to open
  without trying them all. A host leaves everything as it is and is what #298 will derive from
  `tenant.slug`; until then the registry names it. An unknown host is a 404 with a fixed body, and not even
  the static page is served to it.
- **The registry is where overlap is refused.** Reading it rejects two entries sharing a number, a
  host, a database file or a folder, a folder inside another, or a database inside any folder, and
  `add-portal-tenant` runs the same check before it creates anything (seen: a refused add left no folder
  behind). A typo in a key is an error rather than a silently ignored setting.
- **No registry, no change.** Without `PORTAL_TENANTS_FILE` the server is the single portal from
  `PORTAL_DB_PATH` and `PORTAL_STORAGE_ROOT` on any host. The first tenant adopts that file with
  `add-portal-tenant -- <id> <host> --db <path> --storage <path>`, so nothing moves (D12). Scripts that
  touch a file (`create-admin`, `link-client-resource`, the seed) take `--tenant`, needed once a registry has
  several, so a command never guesses whose file it is about to change.
- **A walk, not a list.** `gateway.test.ts` collects every route the portal registers (`onRoute`) and
  requires tenant A's admin session and client link to be a 401 on tenant B's host on every `/api` route,
  with a control that the same credential reaches the handler on its own host. Its first run reported ten
  failures that were the test's: `logout` revokes the session it is sent with, so the controls after it were
  refused for the wrong reason; each route now gets a fresh session. A mutation that routes every host to
  the first tenant fails five of the seven tests.
- Verified: 12 registry tests and 7 gateway tests; the add, create-admin and serve commands run by hand on
  a scratch registry (a duplicate number and host refused, an unknown host 404, tenant A's password
  refused by tenant B); the existing portal suite and the whole gate. Not verified: real SMTP per tenant (the
  sender and admin address are per tenant in the config and covered by a unit test only), and the portal SPA
  in a browser on two hosts.
- Not built: hosts derived from `tenant.slug` and a certificate per host (#298); a tenant's portal on
  the CAT server's own tenant list (the two share only the number); moving a tenant's portal between regions.
- Found, not fixed here: the SMTP `from` default in `config.ts` names a company, in a public repo
  (`tenant-spec.md` D12). Filed as issue #306.

**#209 · ~~A subdomain per tenant, with the host checked against the session~~ · DONE — `core/src/net/host.ts`, `core/src/auth/tenant-slug.ts`, `db/src/platform/{tenants,membership,schema}.ts` (v13), `server/src/{app,config,invitations,staff,assignments,set-tenant-slug}.ts`** (2026-10-23; card #298, Epic 14, `tenant-spec.md` D14, O7)

Louis decided that a tenant is reached at `<slug>.<base domain>` and that a vendor signs in on each
tenant's own subdomain (O7). What it taught:

- **The host is a boundary and the session stays the authority.** With `CAT_BASE_DOMAIN` set, an
  `onRequest` hook turns the `Host` into `req.hostTenant` before anything else runs (before the static
  page too), and a host that is no tenant's is a fixed 404. The gate then refuses, as an invalid session
  (401, so the SPA signs out and nothing says whose it was), an account that is not on that tenant:
  staff of it or a vendor on its roster (`accountBelongsToTenant`). Unset, nothing changes: the second app
  built without a base domain in `hosts.test.ts` is how the platform behaved before, and it is the control
  that makes each "refused on the host" assertion mean something.
- **Login on the wrong host fails as a wrong password does.** The refusal is logged with its own reason
  (`not_on_this_host`, about the host's tenant) and the response is byte-identical to a wrong password's,
  so the form cannot be used to ask who works for whom.
- **A vendor who already has an account cannot be sent through the gate.** On a second tenant's host they
  have no session until they are on its roster, so the old "sign in, then `join`" order is impossible
  there. `POST /api/invitations/join-signin` takes the link and the account's own password in one step
  (same 401 and same log line as login on a wrong password, the one 404 for any unusable or foreign
  link), and the SPA's Accept page uses it everywhere; the gated `join` stays for any client that holds a
  session already.
- **A link is the tenant's.** `peekInvitationTenant` and `peekStaffInvitationTenant` read the tenant of a
  link in any state, so a link opened on another tenant's host is the same 404 as an unknown one, and the
  refused accept consumes nothing (the test uses the link again on its own host).
- **What spanned tenants stops at the host.** `rosterTenantsFor` narrows `/api/vendor/feed`,
  `/capacity` and `/payments` to the host's tenant; `tenantParam` and `openProject` treat a `?tenant=`
  naming another as the 404 of a stranger, **even where a project grant would open it** (the test grants
  a vendor on tenant B's project and asks for it on A's host).
- **A slug is a public name, set once.** `tenant.slug` (platform v13) is a DNS label with a CHECK and a
  unique index in the schema itself, a reserved list in `core` (`www`, `api`, `admin`, ...), and
  `setTenantSlug` refuses to change it (it is in every link already sent); `set-tenant-slug` is the
  operator's command. `tenant.slug_set` carries no detail: a slug comes from a company's name, which is
  data and never in a hashed log. The v13 migration also widens `audit_event`'s action list with
  `rebuildTable`, and a v12 file with tenants and a verifying chain is migrated in a test.
- **One host normaliser.** `normaliseHost` moved from `portal-server` into `core/net/host.ts` (the portal
  re-exports it through `portal-core`), so the CAT server and the portal cannot disagree about what a
  `Host` header means.
- Mutation checks: each pin removed in turn (the gate, login, `tenantParam`, `rosterTenantsFor`, the
  `?tenant=` pin in `openProject`, the vendor and staff link pins) fails a named test. The first version of
  the project-pin test passed without the pin, because a stranger gets a 404 anyway; it now uses a granted
  vendor, which is what made the pin observable.
- Verified: `hosts.test.ts` (17), the slug, host and v13 migration tests, the isolation matrix (the new
  public route has its entry), config tests, the whole gate. Not verified: a real wildcard DNS record and
  certificate, and the SPA in a browser on two subdomains (no domain exists yet).
- Not built: the portal's hosts derived from the slug (the registry still names them); a neutral host for
  a freelancer's combined feed. Buying the domain, the wildcard record and the certificate are the
  operator's, recorded in `INFRASTRUCTURE.md`.

**#212 · ~~The portal's default SMTP sender names a real company~~ · DONE — `portal-server/src/{config,tenants}.ts`** (2026-10-23; card #306, Epic 14, `tenant-spec.md` D12)

`config.ts` defaulted `PORTAL_SMTP_FROM` to a company's display name and address, so source in a public
repo named a company and any tenant without its own `from` would have mailed its clients in that
company's name. What it taught:

- **A neutral default is still a default.** The fix is not a different string: there is none. The
  shared `PORTAL_SMTP_FROM` is optional (`SharedSmtpConfig`) because a tenant may bring its own, and
  `configForTenant` is the one place a sender is settled and refused if missing (`TenantRegistryError`
  naming `PORTAL_SMTP_FROM` and the registry's `from`). The gateway builds every tenant's app at
  startup, so the refusal comes before the port opens, never at the first email.
- **The type carries it.** `buildApp` now takes `TenantPortalConfig`, whose `smtp.from` is a plain
  `string`, so an app cannot be built from a config whose sender was never settled. The first typecheck
  failed on a test that passed an unsettled `PortalConfig`, which is the point.
- Mutation check: removing the refusal fails the unit test and the start-up test.
- **The running deployment must set `PORTAL_SMTP_FROM` (or each tenant's `from`) before this is
  deployed**, or the portal will refuse to start. No deployment exists in this repo to check.
- The test emails in `db/portal/admin.test.ts` used the company's domain; now `example.com`.
- Not done here, built next as #310 (the entry below): the same name was in the portal's static pages.

**#213 · ~~The portal's pages name a real company~~ · DONE — `portal-server/src/{page,app,tenants,config,add-portal-tenant}.ts`, `public/*.html`** (2026-10-23; card #310, Epic 14, `tenant-spec.md` D12, `portal-v0-spec.md` §9a)

The shipped pages used a real company's name as page title, heading and in one message. What it taught:

- **Fill a name in on the server, not through a new API.** The pages carry `{{portalName}}`; the app serves
  `/client.html` and `/admin.html` from a route of its own (before the static plugin's wildcard) with the
  name escaped in. The first idea, a public `/api/portal` the page fetches, would have been a pre-login
  route outside `/api/admin` and `/api/client`, which the credential walk in `gateway.test.ts` rightly has
  no place for, and would flash a neutral name first.
- **One name, three sources, one order:** the tenant's `displayName` (registry key, `add-portal-tenant
  --display-name`, one line of at most 80 characters), else `PORTAL_DISPLAY_NAME` (the single portal and the
  shared default), else `Translation Portal`. `configForTenant` settles it, as it does the sender.
- **Escaped though an operator typed it:** it lands on the page that holds admin sessions. The test uses
  `Alpha <Portal>`; removing the escape fails it, and removing the route fails the gateway tests.
- The repo now names no company (a test asserting absence would have to name it, so there is none).
  **The live portal's heading reads `Translation Portal` until its deployment sets `PORTAL_DISPLAY_NAME` or
  its registry entry a `displayName`: set one before deploying this.**
- Not verified: the pages in a browser (the served HTML is asserted, not rendered).

**#217 · ~~The portal pages printed client-typed text as markup~~ · DONE — `portal-server/src/public/{admin,client}.js`, `portal-server/src/pages.test.ts`** (2026-10-28; card #323, Epic 10a, `portal-v0-spec.md` §7)

The admin page escaped file names but printed an order's `notes`, `srcLang` and `tgtLangs` raw; all three are
free text from `POST /api/client/orders`, so a client could run script in the admin's browser, where the admin
session token sits in `sessionStorage`. Found while checking whether the portal could share a host with the CAT
app (it could not safely have: one origin would have put the CAT session within the same reach). What it taught:

- **A test that runs the shipped script beats a rule about it.** `pages.test.ts` loads each page script in a
  `vm` context with a stub browser (elements record every `innerHTML` they are given, `fetch` answers canned
  JSON) and requires a marked payload in every field to come out as `&lt;i data-pwn=...`. Each assertion also
  requires the escaped text to be present, so a test that never reached a field fails too. It was red on seven
  fields before the fix and green after; no DOM library was added.
- **Every interpolation of data is escaped, ids and numbers aside**, including the ones that looked safe
  (status words, error messages, the client's own name), because "the server only sends fixed values" is
  a claim about code that is somewhere else and changes without touching this file.
- **Not done, left as a decision:** validating `srcLang` / `tgtLangs` as language tags when an order is
  created. It would be defence in depth, but it changes what the endpoint accepts.
- Not verified: the pages in a real browser.

**#218 · ~~The client portal on the same host as the app~~ · DONE — `Dockerfile` (`portal` target), `deploy/{docker-compose.yml,Caddyfile,backup.sh,.env.example,README.md}`, `scripts/smoke-image.sh`, `.github/workflows/ci.yml`** (2026-10-28; card #325, Epic 10a, `deploy/README.md`)

`deploy/` ran the CAT server only; the portal (what a client such as the first pilot client uses) had no
image, no service and no route. The operator chose one address for both. What it taught:

- **One host, routed by path, is possible only because the paths are disjoint.** Caddy sends the portal's seven
  paths (`/client.html`, `/admin.html`, their scripts, the stylesheet, `/api/admin/*`, `/api/client/*`) to it and
  the rest to the app. Checked first: the app has no `/api/admin`, no `/api/client/` (singular; its
  `/api/clients/...` is a different prefix) and none of those files. A new route in either app that lands on
  one of these prefixes would be silently misrouted, which is why CI runs the real compose file behind Caddy
  and asserts which app answers each path.
- **One `path` line.** In a Caddy named matcher two `path` lines must both match, so a path matches neither;
  every pattern goes in one line.
- **A second Docker target must not be the last stage.** `docker build .` builds the last stage, so the portal
  target sits before the app's stage and is chosen with `--target portal`; the default image is unchanged.
- **A blank compose variable is not an unset one.** `PORTAL_SMTP_PORT=` reaches the process as the empty string,
  and `Number('')` is 0, so the compose file gives the port and secure flag real defaults. The blank host,
  sender and name are correct blanks (mail off, neutral name).
- **Shared origin is a cost, named in the README.** A script flaw in a portal page would sit on the app's origin.
  #323 fixed the known one found while checking exactly this; a second name for the portal is the cheap
  way to stop relying on that and is documented.
- **The admin page cannot create a client or a rate**, only API routes can, so the README has `curl` recipes
  that pipe the password (no command line, no history). A screen for them is a separate card.
- **Verification is CI's, not mine.** No Docker daemon in the session: the compose file validates
  (`docker compose config`) and the deployed portal package was started and served locally, but the image
  build, the smoke test (portal part: page, neutral name, admin login, a client's token, restart) and the
  Caddy routing run only in the image job. Not verified: anything on the real host.

**#219 · ~~Admin screens for clients and rates~~ · DONE — `portal-server/src/{admin-input.ts,app.ts}`, `public/admin.js`, `portal-v0-spec.md` §9b** (2026-10-29; card #328, Epic 10a)

Setting up the first client showed that the admin page could not create a client or a rate, only the API could,
and the operator wanted to do it in the browser. What it taught:

- **A form turns a quiet gap into a visible one.** Both routes took `req.body` on trust: a missing name or a
  repeated address was a database error and a 500. They now check their input (`admin-input.ts`, pure, tested
  alone) and say what is wrong; a duplicate address is a 409. Rates need two different language tags, a per-word
  price above zero and a minimum of zero or more.
- **The private link is built in the browser** from `location.origin` and the client's token, so the screen
  needs no new route and no server idea of its own public address. Two layers keep it out of markup: the token
  is percent-encoded and the whole value is escaped. Mutating either one alone leaves the test green (the other
  still holds), which is the point of two; the test fails only if both go.
- **The harness from #323 paid for itself.** `pages.test.ts` loads the real `admin.js` against a stub browser,
  so the new screens' escaping, the link, and the navigation on every list screen are asserted without a DOM
  library. Removing the client name's escape fails it; removing the duplicate check fails the route test.
- **No currency symbol on the new screens**: the older ones still printed `$` (#327, since fixed by #220), so the new numbers were bare.
- Not built: editing or deleting a client or a rate (a token must not change under a link already sent), a
  currency, mailing the link. Not verified: the screens in a real browser.

**#220 · ~~Prices always showed a dollar sign~~ · DONE — `core/model/currency.ts`, `db/portal/currency.ts` (portal v9), `portal-server/src/{config,tenants,page,app,add-portal-tenant}.ts`, `public/*`, `portal-v0-spec.md` §9c** (2026-11-02; card #327, Epic 10a, `standards-register.md` §2)

Setting up the first client's rates showed every price as `$` whatever the operator quoted in. What it taught:

- **A label is part of a price once a client has approved it.** Prices are bare numbers, so a currency set only
  in config would let a restart relabel an approved amount. The file now records its currency (`portal_currency`,
  one row) at start, and `settlePortalCurrency` refuses a different one while any order has a price: the portal
  will not start rather than show a client a different amount from the one they consented to.
- **ISO 4217 is checked against the runtime's list, not by shape.** `Intl.NumberFormat` happily prints `XYZ` as a
  symbol, so `isCurrencyCode` (`core/model`, one definition) asks `Intl.supportedValuesOf('currency')`. The vendor
  ledger still checks length only; it can use the same function.
- **One currency per portal**, decided here as the issue proposed: an order's lines share one total and one
  approval. Per-rate currencies would need per-currency totals, as the ledger keeps, and belong with #331 if ever.
- **Filled in by the server, read by the page.** The currency travels as `<meta name="portal-currency">`, the way
  the name does (#213), so there is no new route. With no meta the pages show a bare amount, never a guessed
  symbol; the default when nothing is configured is `USD`, which is what every page showed before.
- Tests fail on the old `$` (`pages.test.ts`, checked by putting the old `money()` back) and on a currency change
  under a priced order (checked by disabling the guard). Not verified: the pages in a real browser, and mail text,
  which quotes no price today.

**#221 · ~~More than one rate per language pair~~ · DONE — `portal-core/src/pricing.ts` (`ratesForClient`), `db/portal/rates.ts` (portal v10, `client_rate`), `portal-server/src/{app,admin-input}.ts`, `public/admin.js`, `portal-v0-spec.md` §3a** (2026-11-03; card #331, Epic 10a)

The operator wanted rates more granular than one per pair. Louis chose a rate per client, falling back to the
default; TypeScript, not Rust/Wasm, for a lookup per order line. What it taught:

- **An own rate replaces the default whole.** Taking the client's per-word price but the default's minimum would
  quote a price nobody negotiated; `ratesForClient` swaps the row, and a test checks the default's per-file minimum
  does not leak into it.
- **Every price for a client reads one list** (`listRatesForClient`): the client's rates, its estimate and the
  admin's confirmation. A test fails if the confirmation reads the defaults (checked by making it do so), which is
  the bug this card could most easily have shipped: an estimate at the negotiated price, confirmed at the default.
- **A separate table, not a nullable `client_id` on `rate`**: a NULL in `UNIQUE (src_lang, tgt_lang, client_id)` is
  never equal, so the defaults would lose their one-per-pair guarantee.
- `checkRateInput` now also checks `minWordsPerFile`, so the default and own-rate forms accept the same rates.
- Not built: rates per service, domain or volume; an audit event for a rate write (none for defaults either). Not
  verified: the screen in a real browser.

**#222 · ~~Solo-translator mode, first slice: a quote and the translator's own deadlines~~ · DONE — `planning/solo-translator-spec.md`, `portal-core/src/{quote,deadlines}.ts`, `db/portal/orders.ts` (portal v13, `due_at`, `order.due_set`), `portal-server/src/{quote-page,app}.ts`, `public/admin.js`** (2026-11-04; card #179, `solo-translator-spec.md` D1 to D5)

Louis decided individual translators are a customer segment, and chose a spec plus a slice that needs no tax
decision; TypeScript, not Rust/Wasm, since nothing here has a measured cost. What it taught:

- **A solo translator is a tenant with one admin, with no flag** (D1). A `solo` column would disagree with the roster
  the day a vendor joins; the tenant model already fits, so the slice adds nothing to it.
- **A quote shows the stored price as its total, always** (D3). Its breakdown is recomputed from the client's rates
  and shown only when it adds up to that price, else one line; a test fails when the guard is removed (checked).
  It is HTML the browser prints to PDF, so no PDF library entered the build and no licence needed recording.
- **A due date is the translator's, never the client's** (D4). `clientOrder` drops `dueAt` by name, and setting it
  leaves `updated_at` alone, since the client reads that; a test fails if `dueAt` reaches a client route (checked).
  A client-facing delivery date stays with #160.
- **"Today" is the admin's local date, sent by the page**, so a deadline does not turn overdue at UTC midnight.
- Not built: an invoice (Epic 13, `e-invoicing-spec.md` §10.3, §10.4), a currency per client, a calendar grid or
  iCalendar export, deadlines from CAT projects. Not verified: the quote printed from a real browser.

**#223 · ~~The admin enters an order on a client's behalf~~ · DONE — `portal-core/src/order.ts` (`recordedApprovalNote`), `db/portal/orders.ts` (`createOrder`, `setStatus`), `portal-server/src/app.ts` (`placeOrder`, `POST /api/admin/orders`), `portal-server/src/public/admin.js`**
(issue #221, 2026-11-23; design in `portal-v0-spec.md` §2a)

For a client who sends requests by email and will not fill in a form. Louis picked the card and answered its
three questions one at a time: TypeScript (asked first, no Rust/Wasm: a route, a rule and a form); an approval the
admin records must say how the client gave it; no email to the client when an order is entered for them.

- **One function places an order, for both routes.** The client's route was a hundred lines of parsing, counting,
  update check and storing; the admin's would have been a copy. `placeOrder` is that body once, so the two cannot
  drift in what they check. The admin's route adds a `clientId` and takes away the notice to the admin.
- **The actor says who did it, and the note follows the actor.** `createOrder` writes "order entered by the admin
  on the client's behalf" when the actor is an admin, so a route cannot forget to say so.
- **The admin could already approve, silently.** The card asked for "its own event" for an admin-recorded approval;
  reading the code showed the admin's status button had always moved a priced order to `approved` with no note at
  all. So the change is a tightening of every admin approval, not a new path: `setStatus` refuses an approval from
  any actor but the client's without an account of how the client gave it, and the note reads "approval recorded
  by the admin: ...". No migration: `order_event.note` was already free text.
- **Three rules were broken on purpose** (an approval with no account, a creation note that never names the admin,
  the admin's route writing as the client): each failed its own tests. The first versions of those tests were
  written with the code and passed at once, which proved nothing until then.
- Seen in a browser on a throwaway portal: an order entered from the admin page, priced, an approval refused with
  "say how the client approved", then recorded with the price shown, and the order listed at the client's link.
- Not built: a notice to the client (decided against), the client's email attached as evidence, a marker on the
  client's page. Not verified: the form with a real email attachment, and any browser but Chromium.

**#412 · ~~Portal order form offers language pairs the portal has no rate for~~ · DONE — `portal-server/src/public/client.js` (`sourceLangs`, `targetLangsFor`, `updatableOrders`, `wireOrderForm`), `portal-server/src/pages.test.ts`**
(2026-12-02; Epic 10a, found in the first deployment's dry run; `portal-v0-spec.md` §3b)

The form filled both language lists from one set, so a client could order `en` to `en` or a direction no
rate priced, and the order sat unpriced. A bug fix in a page script, so no Rust/Wasm question.

- **Sources are where a rate starts, targets belong to the chosen source.** The target list is refilled
  when the source changes. With no rate at all the page says so and prints no form.
- **The lists are now written as markup, so they are escaped.** `new Option(text, value)` could not
  inject anything; `innerHTML` can, and a rate's languages are text an admin typed. The gain is that the
  page tests, which record every `innerHTML`, can read what a list holds. A test with markup in a
  rate's languages holds the escaping.
- **The test stub learned two things**: the page's root hands back the same element for the same
  selector, and an element keeps the listeners registered on it. So a test sets the source, fires
  `change` and reads the targets through the script's own wiring, not a copy of its logic.
- **Setting a select's value fires no `change`.** Picking a delivered request to update sets the
  source from code, so the targets are refilled there too, not left to the listener; a test picks a
  delivered request and reads the list.
- Seen fail first: the eight new tests against the old script. Seen in Chromium on two throwaway
  portals (three rates, and none): the lists at load, after each change of source, and the no-rate
  message.
- Not built here: the server refusing an unpriced pair (it came with #416, below). Not verified: any
  browser but Chromium, and a phone.

**#413 · ~~Admin Orders list shows 'client #N' instead of the client's name~~ · DONE — `portal-server/src/app.ts` (`ordersWithClientNames`), `portal-server/src/public/admin.js` (`clientLabel`), `portal-server/src/{app,pages}.test.ts`**
(2026-12-02; Epic 10a, found in the first deployment's dry run; `portal-v0-spec.md` §9b)

The Orders screen printed `client #7` where the Deadlines screen of the same page printed the name. A bug
fix, so no Rust/Wasm question.

- **One helper feeds both lists.** The deadlines route built the names inline; the order list route now
  needs the same thing, so `ordersWithClientNames` is that code once and both routes call it. The page
  has one `clientLabel` for the same reason: the name, escaped, else the number.
- **A page test can fail for the wrong reason.** The first run of the new page tests was red because the
  Orders screen also fetches the client list, which the test had not canned, so the screen showed an
  error and never reached the table. Read why a new test is red before counting it as seen to fail.
- The fallback test passed before the fix (the old code printed the number always), so it was checked
  the other way: with the fallback removed it fails.
- The route test also asserts a client's own order list has no `clientName`.
- Not verified in a browser: the change is one table cell, covered by the page test with markup in the
  name.

**#414 · ~~Delivery says it notifies the client even when mail is off~~ · DONE — `portal-core/src/notify.ts` (`sendsEmail`), `portal-server/src/notification/smtp.ts`, `portal-server/src/app.ts` (`GET /api/admin/orders/:id`), `portal-server/src/public/admin.js`, `portal-server/src/{app,pages}.test.ts`**
(2026-12-02; Epic 10a, found in the first deployment's dry run; `portal-v0-spec.md` §5)

The deliver form said "Mark order delivered (notifies client)" on a portal with no SMTP, where the notice
goes to the log. A bug fix, so no Rust/Wasm question.

- **The service says whether it emails, not the configuration.** `NotificationService.sendsEmail` is a
  required boolean, so a new implementation cannot forget to answer. Reading `config.smtp` in the route
  would have been wrong for an injected service, and would have put the settings one step from a response.
- **The flag rides on the order the screen already fetches**, so there is no new route and no extra
  request. The page treats anything but `true` as off: it must not promise an email it cannot vouch for.
- **No SMTP value reaches the browser**: a test starts the portal with recognisable host, user, password,
  sender and admin address, and looks for each in the order, the order list, the admin page and its
  script.
- `true` means handed to the SMTP server, not delivered. A send failure is still only logged, and the
  form does not show it. That is #414's limit, not a fix for it.
- Seen fail first: the five tests that need the change (the "mail is on" wording passed before, since
  the old form always said it). Seen in Chromium on a throwaway portal started twice, without and with
  SMTP settings: each wording, and #413's client name in the Orders list.
- Not verified: an email actually sent or received (no SMTP server in the session).

**#416 · ~~The client's order route refuses a language pair that has no rate~~ · DONE — `portal-core/src/pricing.ts` (`unpricedTargets`), `portal-server/src/app.ts` (`placeOrder`), `portal-core/src/pricing.test.ts`, `portal-server/src/app.test.ts`**
(2026-12-02; Epic 10a, the question #412 left open; `portal-v0-spec.md` §3b)

After #412 the client's page offered only priced pairs, but the route behind it still stored any pair.
Louis decided the same day: the client's route refuses, the admin's entry stays open. A rule on an
existing route, so no Rust/Wasm question.

- **One meaning of "a pair has a rate".** `unpricedTargets` and `findRate` share one predicate, so an
  order that is accepted can be priced, and a test compares the two on a matching, a missing and a
  differently cased pair.
- **Keyed on the actor's kind, in `placeOrder`.** Both routes go through it; the client's actor is
  refused, the admin's is not, and a route cannot forget either half. The check runs before the files
  are counted or stored, so a refusal leaves no order and no file (the test reads the storage folder).
- **A client's own rate counts for that client alone**: the rule reads `listRatesForClient`, never the
  defaults.
- **The first version of the rule never fired.** It read `actor.kind` where the portal's actor is
  `{ actor: { kind }, label }`. The route tests were red on it at once; `pnpm typecheck` would have
  said so too, and vitest alone would not have (the `tsconfig.check.json` gotcha in `CLAUDE.md`). Had
  the tests been written after the code, with only the passing cases, it would have looked done.
- No existing test changed: every client order in the suite was already for the priced pair.
- Not built: the page reloading its lists after a refusal (it shows the server's message). Not
  verified in a browser: the page cannot send an unpriced pair, so the route was driven by its tests.

### Cross-cutting — Auditability (spec'd 2026-09-23, #55–#58 done 2026-09-24)

Design in `planning/audit-spec.md`. Added "from the get-go", ahead of the
epics that need it, for the reason the `.ctm` context columns were: history
not recorded at write time can't be recovered afterwards. Today
`setSegmentTarget` overwrites `target_tokens` with no actor, so every edit
destroys the one before it. That was harmless while one person wrote every
segment. It stops being harmless the moment vendors (Epic 9) and AI drafts
(Epic 8) write into the same project. The decisions worth carrying forward:

- **An append-only `audit_event`, written in the same transaction as the
  change, enforced by triggers**, `term_decision`'s way, not by
  convention. One table shape, defined once in `core/audit/`, in each
  database that needs it (`project.catdb`, `platform.sqlite`,
  `portal.sqlite`). The log lives in the file whose data it describes.
- **The actor is required at the repository API, never defaulted**, and
  it is a different fact from `origin`. An AI engine is never an actor:
  the human who accepted its draft is, and the engine's provenance
  (model, prompt version, input digest) rides in the event. That section
  (spec §4) is a requirement Epic 8's design must meet.
- **Hash-chained from the first row**, because a chain can't be
  retrofitted onto rows written before it. Anchoring the head outside the
  file is deferred.
- **Reads aren't audited; content leaving the system is**: exports,
  downloads, deliveries, and AI requests.

Sized issues:

- ~~**#55 · `core/audit`: actor, event shape, hash chain · S**~~ —
  **DONE** — `packages/core/src/audit/`: `actor.ts` (`parseActor`/
  `formatActor`), `actions.ts` (one action list per database, and
  `AuditDetail`, each action's detail shape), `chain.ts`
  (`chainHash`, `genesisHash`, `verifyAuditChain`). Writing it forced
  the four byte-level choices spec §3 had left open — hex, the decimal
  `application_id` in the genesis, `detail` hashed as the stored string
  rather than a re-serialised object, ids required to ascend — now
  recorded as §3.1, along with the one thing the chain cannot see:
  rows cut from the end. The actor grammar (§2.1) gives each id exactly
  one spelling, since `account:03` beside `account:3` would be two
  actors to every query that groups by actor. The actions are three
  lists rather than one, so a `project.catdb` `CHECK` cannot admit
  `auth.login`.
- ~~**#56 · `audit_event` in `project.catdb` (schema v5), actor required
  on every segment write · M**~~ — **DONE** — the table, its writer and
  its reads live once in `packages/db/src/audit/events.ts`
  (`auditEventDdl`, `appendAuditEvent`, `listEvents`, `listBatch`,
  `verifyAudit`) for `#57`/`#58` to reuse; project schema v5
  (`db/project/schema.ts`) adds it with a `segment.baseline` per
  existing target. `setSegmentTarget`, `confirmSegment`, `pretranslate`,
  `insertFile` and `exportFile` each take a required `AuditActor`
  (`core/audit/actor.ts`), and the compiler found every caller;
  the CLI is `cli:<OS user>` (`cliActor`), the server the session's
  `account:<id>`. CLI `history` and `audit-verify` are one repository
  call each. Three things building it decided (spec §2.4): a write that
  changes nothing records nothing — or every pre-translate re-run would
  log a row per already-matched segment, forever; pre-translate now
  decides every placement before writing, because the parent's counts
  must be in its hashed row before a child can point at it; and the
  genesis reads the file's own `application_id`, so no caller can
  chain against the wrong file type. `history` renders tags by id
  (`{1}`…`{/1}`): in the golden job the only difference between the
  pre-translated draft and the reviewer's fix is a reapplied tag, which
  plain text hid. Left for a follow-up: `project.setting_changed` from
  the settings writes (QA switches, TM/glossary refs), whose `key`
  names are a design of their own.
- ~~**#57 · `audit_event` in `platform.sqlite`; the server passes the
  session's actor into every write · M**~~ — **DONE** — platform schema
  v3 (`db/platform/schema.ts`) adds the shared table. `createAccount`,
  `createAccountSession` and `deleteAccountSession` take a required
  actor and log `account.created`/`auth.login`/`auth.logout` in their
  own transaction. `db/platform/audit.ts` covers the events whose change
  is not a row in this file: `recordFailedLogin`, `recordProjectChange`
  and `recordDownload`. In the server, `sessionActor(req)` is the one
  place a route's actor comes from. The new routes are
  `DELETE /api/projects/:name`, `GET …/files/:id/export` and
  `PUT …/segments/:id`, the last one's edit landing in the project's
  log. A test with a logger attached proves no segment text reaches
  the request log. `create-account` names its OS user through
  `osUserActor` (`db/audit/os-user.ts`), now the CLI's `cliActor` too.
  `attachmentDisposition` moved to `core/delivery/` so both servers
  share it. What building it decided (spec §2.5):
  - **Nothing personal goes in a hashed column.** Erasure can reach
    only `actor_label`, so `account.created` carries no email and a
    failed login never records the email tried.
  - **A failed login's actor is `system:login`, the gate.** Using the
    named account would record the attacker as the victim.
  - **Across two files, the event is written before the effect is
    visible.** A project's file is created or deleted inside the
    platform transaction, after its event, so a failed change rolls the
    event back.
  - **Tokens from a request are shape-checked** (`parseTokens`,
    `core/model/token.ts`) against the segment's format table. A `fmt`
    pointing nowhere is refused; which tags a target uses is QA's to
    flag, not a refusal.
  - `authorization.*` stayed unwritten until `#45` (written there, detail
    `{ grantee, scope }`).
- ~~**#58 · Portal: actor on `order_event`, append-only triggers, portal
  `audit_event` · S**~~ — **DONE** — portal schema v3
  (`db/portal/schema.ts`) rebuilds `order_event` with a `NOT NULL`
  `actor` and an `actor_label`, backfilled `system:migration`/`NULL`,
  plus `BEFORE UPDATE`/`BEFORE DELETE` triggers. It also adds the shared
  `audit_event`. `createOrder` and `setStatus` take a required actor.
  `createAdminSession` logs `auth.login` in the session's transaction,
  and `insertDeliveredFile` logs `file.delivered` in its row's.
  `db/portal/audit.ts` holds `recordFailedAdminLogin` and
  `recordFileDownload`. In `portal-server`, `adminActor`/`clientActor`
  are the only places a route's actor is built, and the admin gate now
  keeps the session's admin on the request. What building it decided
  (spec §2.6):
  - **`client:` is the client's id, not the order's.** The spec's
    table said "order id", but the private link is
    `client.access_token`, one per client. An order id would give one
    link-holder a different actor on each of their orders: two
    spellings of one principal, the thing §2.1's grammar forbids. The
    actor carries no label, because a name would claim a person the
    link cannot prove.
  - **`order_event` was rebuilt, not `ALTER`ed.** SQLite can only add
    a `NOT NULL` column with a default, and a default would let a
    writer that forgot its actor through. The update trigger permits
    one change, erasing `actor_label` (§5), the same exception
    `audit_event` makes.
  - **A portal file is its own subject** (`source_file` /
    `delivered_file`, row id). The two tables' ids overlap, so an order
    subject plus `file_id` could not say which file left.
  - **A download reads the whole file before sending it.** Streaming
    would mean hashing one read and sending another. With a single
    buffer, the logged digest is exactly the bytes that left. The
    upload cap is 100 MB.
  - A client's view of an order's history drops `actorLabel`: it shows
    who acted (`admin:1`), never an admin's email.

- ~~**#63 · Portal: audit the word count and price (`order.priced`) ·
  M**~~ — **DONE** — `portal-core/src/order.ts` (`assertCanPrice`,
  `assertCanApprove`, `OrderPricingError`), `db/portal/orders.ts`,
  portal schema v4 (`db/portal/schema.ts`) and the two portal routes.
  Before this, the price a client approved left no trace:
  `setWordCountAndPrice` took no actor and wrote no event. The admin
  `PATCH` could re-price a delivered order. And the server approved an
  unpriced order; only the client UI's disabled button stood in the way.
  - **Decided with Louis, 2026-09-28** (`portal-v0-spec.md` §2, §3):
    pricing only while `submitted`; one first pricing for an order
    approved or in progress with no price (only the old admin path could
    make one), so it can still be invoiced; a baseline for prices set
    before recording began; and approval bound to the price the client
    saw.
  - **The rules sit beside the transition table**, in `portal-core`,
    and the repository runs them: `setWordCountAndPrice` calls
    `assertCanPrice`, and `setStatus` calls `assertCanApprove` on every
    approval. So both approve paths refuse an unpriced order with one
    409, and no route encodes a rule of its own.
  - **`order.priced`** (`{ word_count, price }`, subject
    `translation_order`, actor `admin:<id>`) is written in the pricing's
    transaction. Pricing again with the same numbers changes nothing and
    writes nothing, and that check comes before the status rule: a
    repeat of the settled price on an approved order is a no-op, not a
    refusal.
  - **The approve request carries `price`**, the number the client's
    page showed (`data-price` on the button). If it differs from the
    stored price, the order was re-priced after the page loaded, and the
    answer is a 409; the page re-renders with the new price. A request
    with no price is a 400. JSON round-trips a double exactly, so
    comparing with `!==` is sound.
  - **v4 is `rebuildTable`'s first use on a live log.** It widens
    `audit_event` to admit `order.priced` and `order.price_baseline`,
    keeps every row, id and chain hash, then appends one
    `order.price_baseline` (`system:migration`) per order already priced.
    The test builds a v3 file with real login events and a priced order,
    migrates it, and checks that the old rows are identical, the baseline
    chains on (`verifyAudit` clean), and the rebuilt table's
    `sqlite_master` entries equal a blank database's.
  - The `#58` tests that approved unpriced orders now price them first.
    `schema.test.ts` asserted `user_version` 3 literally; it now reads
    `PORTAL_MIGRATIONS.length`, so `#62`'s migration won't trip it.

- ~~**#62 · Portal word count through core (advisory) · L**~~ —
  **DONE** — `core/model/words.ts` (the definition),
  `core/project/count.ts` (`countDocxWords`, `countTextWords`),
  `portal-core/src/word-count.ts` (`estimateWordCount`), portal schema
  v5 (`source_file.word_count`), `db/portal/files.ts`, the portal's
  submit and admin-order routes and the admin screen. Before this the
  admin typed every order's count by hand and `portal-core`'s `.txt`
  estimator had no caller.
  - **Decided with Louis, 2026-09-27: the count is advice.** Computed at
    submit, stored per file, summed and pre-filled for the admin, who
    confirms it; only that confirmation prices (`portal-v0-spec.md` §4,
    rewritten). The client keeps seeing "pending" and no client route
    returns a count: `clientFile` drops `wordCount` by name, the way
    `clientOrderEvent` drops `actorLabel`. It writes no audit event: a
    source upload is not an event (`audit-spec.md` §2.6) and the count
    sets no price.
  - **One definition of a word** (`v1-spec.md` §3.6, new): a run of
    non-separators holding a letter or number. Decided per placeholder
    element (`w:tab`, `w:br` split; `w:noBreakHyphen` is `-`; the rest
    join), locked paragraphs do not count, hidden text does, unspaced
    languages give `null`. **`#34` (editor progress) and `#49` (vendor
    pay) read this same counter, and both need what the portal does with
    a text box:** Word stores one as `mc:Choice` and `mc:Fallback`, `core`
    extracts both, and the count excludes the fallback copy by re-scanning
    the part. A per-segment "fallback copy" flag recorded at assembly is
    what they need instead, so a segment is neither shown as progress nor
    paid twice. Not built here.
  - **The count is not `assembleFile`.** It goes `extractSkeleton` →
    `tokenizeRegion` → `countRegionWords` over the translatable parts,
    unzipped with a filter (`isTranslatablePart`, now the one definition
    `translatableParts` also reads) so media and fonts are never
    inflated. No segmenter (a sentence split moves no word), so no throw
    for a source language `rulesFor` lacks.
  - **`extractSkeleton` was quadratic in the paragraph count, and no test
    at fixture scale showed it.** It filtered every paragraph and searched
    every `w:pPr` once per paragraph: 2.6 s for 20,000 paragraphs and
    12.5 s for 40,000. The counting the portal does on an upload from
    anyone holding a client link would have been a way to hold the request
    thread for minutes. Now one pass with a stack (nested paragraphs) and
    a map keyed by start offset (`w:pPr`): 0.16 s for 40,000. Output is
    identical, which the roundtrip gate asserts. The same shape was in
    the fallback scan and was written linear. Exactly the
    "function around an indexed column" lesson, for a scan: the only test
    that shows it is one with a large input, so
    `skeleton.test.ts` and `count.test.ts` each carry one.
  - **Timed near the limits** (this container, one run): a DOCX whose
    `document.xml` is 31.5 MiB (167,000 paragraphs, 3.0 M words) counts in
    about 3 s at 375 MiB RSS; a 100 MB `.txt` in 0.9 s. It is synchronous
    on the request thread, so a crafted upload at the cap still holds it
    for those seconds. That is why the inflated cap is 32 MiB, not the
    64 MiB first written (6.4 s), and why `countWords` is one pass with
    no array (the `split` version took 6.8 s on the same text). Moving it
    off the thread is `#16a`'s kind of work; if the portal is ever exposed
    beyond a private-link pilot, do it before raising the cap.
  - **`fflate` honours a declared size and no more.** A header that
    understates the size gives a truncated part, not a bomb, so the cap
    is checked on the declared sizes before inflating. A truncated part
    almost always fails to scan (`null`); one cut on a tag boundary would
    count fewer words, which is what an advisory figure the admin checks
    can absorb.
  - **Never a wrong number.** `null` for: `.pptx`/`.xlsx`/`.pdf`, an
    extension the bytes do not bear out (the declared content type is
    never read), a malformed DOCX, a numeric entity past U+10FFFF
    (`RangeError` from `tokenizeRegion`, caught with everything else),
    BOM-less UTF-16 `.txt` (valid UTF-8 full of NULs, so the decoder does
    not reject it; a C0 control does), and an unspaced source language.
    Counting runs before `createOrder`, so none of that can leave an
    order behind a 500.
  - `PORTAL_MIGRATIONS.length` was asserted as a literal `4` in a second
    place (`audit.test.ts`) that `#63` missed; both read the array now.
    `portal-server` gained `@cat-tool/core` as a dev dependency, for its
    test to build a DOCX with `writeDocx`.

Also binding on work already carded: backlog `#46`/`#48` (`.ctv` rate
history, `assignment_event`) carry an `actor` from their first migration
(spec §8.2).

### Cross-cutting — Semantic matching (spec'd 2026-09-25, not started)

Design in `planning/semantic-matching-spec.md`. TM matches found by
embeddings, built in two steps: a vector candidate source that widens
the fuzzy shortlist, then a separately labelled semantic match. It is
also the subject of an empirical paper, so it carries a research record
(`research/semantic-matching/`) whose protocol (spec §6) binds every
card below. The decisions worth carrying forward:

- **A semantic match has no percentage and counts as a no-match** in
  analysis and pay (spec §4). Fuzzy bands set prices; a cosine similarity
  shown as a percentage would be priced as one.
- **Hypotheses are committed before the runs that test them**, and
  every run is recorded, failures included. §11's recall figures
  predate the protocol and are kept as prior observations (E-000) that
  cannot confirm anything.
- **Embeddings are computed locally** (`transformers.js`), so no client
  text leaves the process. `core` gets the `Embedder` interface; the
  model-loading implementation lives in a shell.

Sized issues:

- **#59 · Semantic matching E-001: offline shortlist recall (H1) · L** ·
  [issue #50] — buildable now: bench only, no product code. Writes the
  `tuv_vec` contract into `tm-format-spec.md` §2.8 with the first vector.
- **#60 · Semantic matching E-002: usefulness below the fuzzy threshold
  (H2) · M** · [issue #51] — public corpora only; model choice from
  `#59`, harness work can start in parallel.
- **#61 · ~~Fuzzy matching in the product~~ · DONE — `core/tm/fuzzy.ts`, `db/tm/fuzzy.ts`, `db/project/pretranslate.ts`, `v1-spec.md` §6.1a.**
  The prerequisite for the semantic match type (S4) and for `#49`'s rate
  tiers; it reversed a v1 cut. Spec first (merged 2026-10-05), code after
  the owner confirmed the bands (2026-10-06), though the card sequenced it
  after `#37`: the owner chose to start it.
  - **FS-2 is a pure scorer**: word-level edit distance, numerals as a
    class (2 points each, not a replaced word), 1 point per tag on one
    side only (cap 5), an integer 0–99 rounded down, never 100 (that is
    the hash-based exact tier). FS-1 stays the research baseline.
  - **`origin` is `tm_fuzzy_<score>`, not `<band>`** as the card said:
    `tierForOrigin` already read the score, and the bands can then move
    without a migration. A placed match is always a `draft`; the threshold
    (default 75, `--fuzzy <50-99|off>`) is a run option, and a placed one is
    a gutter badge (`85%`). A test in `db/vendor` ties `fuzzyOrigin` to
    `tierForOrigin`'s bands, since `core` and `vendor-core` share no import.
  - **The tag penalty compares against the segment's visible tags, then all
    of them**, the same second try `remapTmTokens` makes. The first cut
    compared visible only and docked the golden sentence a point for a
    hidden run the memory had tagged, which is every unit of a Trados
    export.
  - **The cost is in the postings, not the rows.** The first shortlist took
    a segment's twelve longest words and cost 187 ms at 200,000 units: bm25
    ranks every unit holding any queried word. Taking the rarest words
    within a 20,000-posting budget (counts from a temp `fts5vocab` table,
    which a `query_only` handle cannot make: it falls back to the longest
    words) brought it to 16 ms at 100k and 67 ms at 1M (`tm-format-spec.md`
    §11.5). **Recall is the open problem**: 90% at 100k and 67% at 1M on
    the synthetic corpus, and the shortlist work (`#59`, §12.5) is what
    moves it.
  - **The golden transcript moved by one placement.** The sentence the
    document misspells ("Y our …") was "no match, delivered in English"; it
    is now a fuzzy 81, placed as a draft. Read, not regenerated away: the
    other differences are that segment's audit events shifting by one.
  - **Not built here**, each its own issue: the threshold as a persisted
    project setting (issue #139, built 2026-10-07: `fuzzy_setting`, project
    schema v12, absence-based; the range is a frozen literal tied to the
    scorer's constants by `fuzzy-settings.test.ts`; a run records the
    threshold it used), and analysis reading the memory so a 50–74
    match that was never placed is priced `fuzzy_50_74` (issue #138, built
    the next day: `analyseTierWords` reads the memories for a segment with
    no origin, exact hits included, and the server's offer runs it on a
    worker, `project.analyseTiers`, because a retrieval per segment on a
    large memory is minutes and an offer is a request).

S4 (the semantic match type in the editor), S5 (LLM context, with Epic
8) and S6 (real-use data) are not carded yet: each waits on the editor,
Epic 8, or a shipped feature.

### Epic 15 — Single sign-on (spec'd 2026-10-25, slice 1 built 2026-10-25, slice 2 built 2026-11-03)

Design in `planning/sso-spec.md` (decisions D1 to D9), decided with Louis on 2026-10-25: staff,
vendors and a tenant's clients can sign in with a Microsoft 365 or Google account. Worth carrying
forward:

- **Invite-bound.** A sign-in is matched on the provider's `(provider, issuer, sub)` through an
  identity link and creates no account; the email is never the key and is not stored (D1, D2).
- **One operator-owned OAuth app per provider and one neutral callback host,
  `auth.<CAT_BASE_DOMAIN>`**, because the providers accept only exact redirect URLs and every tenant
  is its own subdomain. The callback host makes no session: it hands a one-minute code to the tenant's
  host, which mints it, so a session still exists only on its own tenant's host (D4).
- **Clients keep the private link** and gain client contacts in the tenant's own portal file (D6).
- **Stack decided:** TypeScript with `jose`, no Rust/Wasm (D8). Creating the two provider
  registrations is the operator's: credentials, not code (spec §4).

**#214 · ~~SSO slice 1: sign in with Microsoft 365 or Google~~ · DONE — `core/src/auth/sso.ts`, platform schema v14 (`account_identity`, `sso_attempt`), `db/src/platform/{identities,sso-attempts,audit}.ts`, `server/src/{sso,sso-http,config,app}.ts`, `web/src/{Login.tsx,sso.ts,api.ts}`** (2026-10-25; card #316, Epic 15, `sso-spec.md` D1 to D5, D8, D9)

A person can sign in to an account that already exists with a Microsoft 365 or Google account, on their tenant's host, and a signed-in account can link and unlink one by API. No screen yet for linking (slice 2), no invitation by provider (slice 2), no portal (slice 3). What it taught:

- **Read the providers' own pages before building on a belief, and the belief was wrong in one place.** The spec had a staff or vendor invitation compare the provider's email with the invited one. Microsoft's claims reference says its `email` claim "isn't guaranteed to be correct and is mutable" and to "never use it for authorization", so the comparison was dropped: the one-time link is the proof, as it is for a password today (spec D3.1). Endpoints, issuers, key URLs, the personal-account `tid` and the redirect-URI limits (256 for work and school, 100 once personal accounts are on, no wildcards) were read from the discovery documents and docs on 2026-10-25 and are in the code and spec. Still unconfirmed: whether Microsoft requires publisher verification, and whether Google needs an app verification for the scope `openid` alone.
- **No address is asked for or stored.** The request's scope is `openid`; an identity is `(provider, issuer, subject)`. Microsoft's `sub` is per application and per directory, so `issuer` carries the `tid` and one person in two directories is two identities. A Microsoft token's issuer is only known after its signature checks out, so `verifyIdToken` verifies first and then builds the issuer from the token's own `tid` (a GUID); a test pins both that and a non-GUID `tid`.
- **A login CSRF hole the spec had missed, closed by a browser secret.** With only a state and a code, an attacker could start a sign-in, sign in as themselves, and get a victim's browser to present the resulting hand-off code, landing the victim in the attacker's account. The start now takes a secret the page keeps in session storage, stored only as its hash, and redeem needs it again. A link is also bound to the account that began it, so a victim's browser cannot complete someone else's link. A code that fails any check (host, purpose, account, browser) is spent by the try.
- **The callback host holds no authority.** It claims the attempt by state (one conditional UPDATE, so a replay finds nothing), exchanges the code, verifies the token, and hands back a one-minute code; it makes no session and links nothing. It serves exactly the callback (`GET /api/login/sso/callback`); every other path on `auth.<base domain>` is a fixed 404, and on a tenant's host the callback route is a 404 that claims nothing. With no base domain the same flow runs on one host.
- **Every refusal is one answer** (`{ error: 'sign-in failed' }`, 401), and the log tells them apart: `auth.sso_login_failed` carries a reason and no subject, issuer, address or claim. The log's action names follow the existing `auth.login` (`auth.sso_login`, `auth.sso_login_failed`, `account.sso_linked`, `account.sso_unlinked`), not the spec's first wording.
- **Outbound calls follow the engines' rule.** Hosts fixed in code, no redirect followed, an error that carries no body, secret or code (`SsoHttpError`), and no retry of a spent code. The provider's keys are cached six hours and read again once when a token names a key the cache lacks, which is what a rotation looks like; a test rotates the key.
- **`jose`** (MIT, already on the allowlist, so no exception to record) verifies the signature, RS256 only. A first test of "any other algorithm is refused" passed with the restriction removed, because the published key named its algorithm; the test now publishes a key without one and fails without the restriction.
- **The account with no password** stores `NO_PASSWORD_HASH` (`!`, no `:`), which `verifyPassword` can never match, and the login route asks `hasPassword` before comparing. `unlinkIdentity` refuses to remove the last way into such an account.
- **Two things only the full gate found.** `pnpm typecheck` rejected `CryptoKey` in two test files (core and server have no DOM lib; vitest only transpiles, so every test was green), and the React hooks lint rejected setting state synchronously in the login effect. The landing address is now read once at module level (`Login.tsx`), which also keeps React's double effect run in development from spending the code twice.
- **Mutation checks were run, not assumed.** Each of these was broken in turn and a test failed: no nonce, no audience, no issuer match, host unchecked at redeem, callback served on a tenant host, callback host serving other paths, no key refresh, failures not logged, a link redeemed for any account, a state reusable, a hand-off code reusable, the browser secret unchecked, the last-way-in guard.
- Verified: the new tests (core 25, db 32, server 61 across config, `sso-http`, routes) and the whole suite (3238) pass, `pnpm test:golden` passes, and a real browser run against the built server and SPA with a stand-in for Google (intercepted at the provider's URL) went login button, callback host, tenant host, session, and refused a stranger with the one message. **Not verified:** a real Google or Microsoft sign-in (the operator has registered no app; spec §4), a real Microsoft or Google token's exact claims, and the callback host on a real certificate and DNS.

**#215 · ~~SSO slice 2: SSO in invitations and settings, and a tenant policy~~ · DONE — `core/src/auth/sso.ts` (`directoryOfIssuer`, `identityMeetsLock`, three purposes), platform schema v15 (`tenant_sso_policy`, `hosted_domain` on `sso_attempt` and `account_identity`), `db/src/platform/{sso-policy,invitations,staff-invitations,identities,sso-attempts}.ts`, `server/src/{sso,invitations,staff,app}.ts`, `web/src/{Account.tsx,account-settings.ts,Accept.tsx,App.tsx,sso.ts,route.ts,api.ts}`** (2026-11-03; card #317, Epic 15, `sso-spec.md` D3, D7, D9, §2a)

A staff or vendor invitation can be accepted with Microsoft or Google, a vendor with an account can join another roster by a linked identity, a signed-in account links and unlinks from a new Account screen, and a tenant's admin sets a policy that requires SSO for staff and locks each provider to a directory or Workspace domain. What it taught:

- **The card and the spec disagreed, and the spec won.** The card said the provider's verified email must equal the invited address; D3.1 (and slice 1's reading of Microsoft's own docs) had already decided that no address is compared, because the link is the proof and an `email` claim is not trustworthy. Recorded in §2a so the next reader does not reopen it.
- **The return trip needed somewhere to remember the page.** The callback host always sends the browser to `/#sso=<code>`, so an invitation page or the Account screen keeps what it was doing (`PendingSso`, session storage, read once and checked like a request) and the shell routes the code to it. A login keeps no record, and pressing a login button clears an abandoned one, so an old invitation can never take a login's code.
- **"Has a link" had to mean "has a link that lets them in", or the policy could shut people out.** A staff member whose only link is outside the lock keeps their password; requiring SSO is refused unless the acting admin holds a qualifying link; a staff invitation accepted by an identity outside the lock is refused before the account is made. Each was mutation-checked: loosening the qualifying-link rule, dropping the lock check at sign-in, and dropping the password refusal each fail a test.
- **Google's Workspace domain had to be kept on the link**, because the lockout check reads an admin's existing links and the domain is not in the issuer as Microsoft's directory is. `hd` with scope `openid` alone is documented without a scope and unconfirmed against a real account, so every check fails closed: no `hd`, no Google lock met, and an admin simply cannot set one rather than lock anyone out.
- **The refusals stay one answer where they were one.** A sign-in outside the lock is the slice-1 refusal (`outside_policy` in the log only); a password refused by the policy is a 403 that says why, because the password was right and nothing is revealed; the log reason is `sso_required`.
- **The isolation matrix gained the eight routes**, and tenant B now holds a policy whose domain is a marker, so a policy read that leaked across tenants would fail it.
- Verified: core, db and server tests for every rule above (`sso-slice2.test.ts`, the `slice 2` block in `sso.test.ts`), the isolation matrix, the web tests (`account-settings`, `parsePending`), the full suite, and a browser run against the built server and SPA: the Account screen lists links, refuses to require SSO without one (the server's message shown), saves a domain lock, and the staff invitation page offers "Join with Google" and leaves for the provider. **Not verified:** a real Microsoft or Google sign-in, the `hd` claim of a real Workspace token, and the invitation return trip in a browser (it needs a provider to come back from).

**#216 · ~~SSO slice 3: portal client contacts sign in with SSO~~ · DONE — `packages/sso-http` (new), `db/portal/{contacts,contact-sso}.ts` (portal v11, v12), `portal-server/src/{contact-sso,gateway,app,config,tenants}.ts`, `public/{client,admin}.js`** (2026-11-03; cards #318, #342, Epic 15, `sso-spec.md` D6, §2b)

Phase B (#342) built the sign-in. What it taught:

- **"Linked at first sign-in" needed a proof, and an address could not be it** (D1). A contact gets a
  one-time sign-in link from the admin, as a staff or vendor invitation does; the link ties its first
  identity and is spent, and every later sign-in matches the identity alone.
- **The outbound code moved before the portal used it.** `sso-http` became a package (with the token
  verifier, the env readers and the fake provider as `/testing`), so the portal and the CAT server share one
  of each; `pnpm deploy` carries it into both images.
- **A gateway guard that a fake state could not test.** The first test of "the callback is not answered on
  a tenant's host" passed with the guard removed, because its made-up state found no attempt anyway; it now
  starts a real attempt and sends its state to the wrong host.
- **The link switch cannot shut a client out**: off is refused until an enabled contact has a linked
  identity, and disabling a contact ends its sessions.
- Not verified: a real Microsoft or Google sign-in, and the portal's callback host on a real certificate and
  DNS (the deployment keeps SSO off; `deploy/README.md`).

Phased (`sso-spec.md` §2b). **Phase A, ~~contacts and their screen~~, done** (2026-11-03; card #318):
`client_contact` and `client_contact_identity` (portal v11, `db/portal/contacts.ts`), the admin's routes
(`/api/admin/clients/:id/contacts`, `.../:contactId/disable|enable`) and the Contacts screen
(`public/admin.js`). Decided with Louis while starting it: the portal gets **its own callback** on a
neutral portal address, because the CAT server's callback finds attempts in `platform.sqlite` and must
never read a portal file; D6's "the same D4 hand-off" could not have worked as written. Phase B (the
sign-in, the private-link switch and the shared outbound code) is the open issue. What phase A taught:
an address-only contact, unique per portal file in lower case, needs no tenant column (the file is the
tenant's), and the gateway's credential walk covered the four new routes with no change. Contact writes
are not audited, like the portal's other client and rate writes.

### Epic 16 — Software localisation (spec'd 2026-10-31, decisions taken 2026-11-01, S0 to S4 built 2026-11-05/06)

Design in `planning/software-localisation-spec.md` (decisions D1 to D9): the translation of the OSINT
Workbench's interface is Tessera's first real keyed-strings scenario, run as dogfood on Tessera's own tenant
through XLIFF 2.x. Numbers live in `research/software-localisation/` (protocol of the other research records).
Stack decided: TypeScript, no Rust/Wasm for S0 to S5 (D5).

**#349 · ~~Software localisation S0: the fixture, the research record (H1 to H3) and the probes~~ · DONE —
`fixtures/xliff/software-strings.en-uk.xlf`, `research/software-localisation/` (README, `hypotheses.md`,
`journal.md`, `results/`), tests in `core/src/project/xliff.test.ts`, `core/src/qa/software-localisation.probe.test.ts`,
`db/src/project/pretranslate.test.ts`, `server/src/deepl-engine.test.ts`.**

No behaviour change: S0 only pins what the code does today for `uk`, `ru` and `zh-Hans` on invented strings, and
commits H1 to H3 with their thresholds before any round. What it taught (each is a passing test, so a later slice that
changes it must change the test on purpose):

- **A `<ph>` placeholder is not in `plainText`.** The variable segments read as `Welcome back, .`, so anything that
  compares or matches on plain text (a glossary, a length rule, the QA rules) cannot see `{{name}}` or `{{count}}`.
- **Plural siblings share one source hash.** The `_few`, `_many` and `_other` units of one group carry the same
  source, so the exact-hash tier treats them as repeats of each other: propagation between siblings is wrong by
  construction (S2).
- **An exact TM hit replaces a target that arrived in the file**, draft or `translated`, because only `confirmed` and
  `locked` are protected. `translate="no"` units arrive `locked` and survive.
- **QA misfires for the scenario's languages.** `num.altered` fires on uk and ru number formats (the table in
  `core/qa/locale.ts` has no uk, ru or zh); `punct.terminal` is ASCII-only, so it fires on `\u3002` and `\uFF1F`;
  glossary `missing_preferred` fires on inflected uk and ru renderings (endings exist only for de, es, fr, en) and on
  zh inside a sentence (word-boundary matching does not hold for CJK). These scope S5.
- **DeepL's adapter list serves `uk` and `ru` and refuses `zh-Hans`.** Read from the adapter's own short list; DeepL's
  own language list was not checked.
- Not verified: no real Trados, memoQ or Phrase XLIFF has been read (the fixture is hand-written, like the others in
  its folder), and the pricing basis for a Chinese assignment is still unknown (S7).

**#351 · ~~Software localisation S1: unit context (name and notes) reaches the editor and the draft prompt~~ · DONE —
`core/src/xliff/document.ts` (`unitName`, `unitNotes`), `core/src/project/assemble-xliff.ts` (`joinNotes`),
`Segment.unitName`/`unitNotes`, project schema v21 (`segment.unit_name`, `unit_notes`), `core/src/draft/prompt.ts`
(`tessera-draft-v2`, `<unit_context>`), `db/src/project/draft.ts`, `web/src/Grid.tsx` (`UnitContext`).**

A keyed string's meaning is in where it is shown, and the file already says so; the filter carried that text and
nothing used it. What it taught:

- **Read the unit's own notes only.** A `<note>` under the file or a group (the fixture's checksum note) belongs to
  that element, so it is not copied onto every segment; a test pins it.
- **Notes are one per line, whitespace collapsed.** That makes the prompt's "3 notes" bound mean three notes, not
  three lines of one; the original file is kept verbatim, so nothing is lost.
- **The context is in no hash.** Two units with the same source and different notes are still repeats of each other
  (that is S2's problem, not this slice's), and a zero-edit export is still the original, byte for byte.
- **The row grew a sibling, not a child.** `sourceCaret` reads the source cell's children as the source's pieces, so
  the context is its own grid cell spanning both text columns; the virtualizer measures the row, so it needs no
  height estimate.
- **A prompt change is a new version.** `tessera-draft-v2`; a unit with no context builds the same prompt text as v1
  (the hash differs only through the version). Mutation checks: with escaping removed, or the note bound widened, a
  test fails.
- Not verified: how much the context improves a draft. That is round 1 (S6), not a unit test, and DeepL never gets it.

**#353 · ~~Software localisation S2: plural forms of an XLIFF group are not repeats of one another~~ · DONE —
`core/src/model/siblings.ts` (`inSameGroup`, `ambiguousSiblingIds`), `core/src/xliff/document.ts` (`groupId`),
`Segment.unitGroup`, project schema v22 (`segment.unit_group`), `db/src/project/pretranslate.ts`,
`db/src/project/qa-issues.ts`.**

A plural set's English source is often one sentence for several categories while each target is a different form, and
three rules of the tool read that as a repeat. What it taught:

- **The group had to be stored.** `para_key` is the unit's ordinal and the unit's id means nothing here, so nothing said
  which units belong together; the innermost enclosing `<group>` id is now on the segment, read once at import.
- **"Ambiguous" is the narrow case.** A form is kept out only when another form of its own group has the same source
  text. An English `one` form beside an `other` form is its own in the group and is pre-translated as before, as is a
  repeat outside any group (each has a control in the tests). It is one definition in `core/model`, used by the
  pre-translate run and the QA pass alike.
- **No placement at all, not a downgrade.** An exact hit, a propagation or a fuzzy one on such a form is wrong for all
  but one of its siblings and the memory does not say which, so pre-translate leaves the form as it arrived (counted in
  `skipped`; the CLI line now says "confirmed, locked or plural forms", and the golden transcript's one line moved with
  it, a wording change and no count). This is also what stops S0's finding that an exact hit replaces an arrived target
  from hurting a plural set.
- **The spec listed a rule that needed no change.** `seg.untranslated` compares a target with its own source and has no
  cross-unit part; only `consistency.target_differs` compares units, and the spec now says so.
- **The memory is not group-aware, on purpose.** Confirming the forms still writes each to it, so a later project can
  find three targets for one source; key-scoped matching (D4 b) changes the memory's contract and waits for H2's count.
- Mutation checks: with the pre-translate rule removed, both pre-translate tests fail; with the QA exclusion removed,
  the group test fails and its control (the same pair outside a group) still warns.
- Not verified: how a real tool's group is shaped (the fixture is hand-written), a group whose units are not plural
  forms at all (a group of related strings with a repeated word is treated the same way, as it must be: the file said
  they belong together), and whether H2's polysemy count needs more.

**#336 · ~~TBX (ISO 30042) import for glossaries~~ · DONE, A LABELLED SUBSET, NOT CONFORMANCE — `core/src/glossary/tbx.ts` (`parseTbx`, `glossaryTbx`), `POST /api/glossaries/:name/import-tbx` (`server/src/app.ts`); export route not built**
(2026-11-07; the open checks are issue #365)

The card's gate was to read ISO 30042:2019 and check a real TBX from another tool before any code. Neither was available, and the register forbids claiming conformance to an unread standard. Louis chose to build a labelled subset now. What it taught:

- **The subset is the common TBX-Basic shape, from public description, and is marked as that everywhere it appears** (the module, the route's reply, the register row). A file a stricter reader accepts may be refused here, and the first real file may break it, as the `.sdltm` importer's did.
- **Reuse the XML reader.** `scanTree` in `core/xliff/scan.ts` already reads generic XML; a second reader would be the duplicate the invariant forbids.
- **Export goes through the client rule.** `glossaryTbx` takes `exportGlossaryRows`' rows, which carry no decision log, notes or people, so the file cannot carry what the CSV does not.
- **One `langSet` per language, not per rendering.** The first writer put each rendering in its own `langSet`, and the parser (correctly) refused a language twice. TBX groups a language's terms in one `langSet`; a round-trip test found it.
- **Import maps one entry to one row.** The source term is the row's term; the preferred rendering (else the one admitted) is its rendering; deprecated terms are `avoid`. Anything it cannot settle is refused with the entry number, and the file is refused whole.
- **The owner's export route is not built.** A glossary export leaves the system, so it needs an audit action first; that is in #365, not guessed here.
- Mutation checks: a swapped preferred status fails the round-trip test; a parser that returns rows beside refusals fails the refuse-whole test.
- Not verified: ISO 30042 (not read), a TBX from another tool (none checked), a glossary of production size.


**#356 · ~~Software localisation S3: glossary import from CSV into a `.ctg`~~ · DONE —
`core/src/glossary/import.ts` (`parseGlossaryCsv`), `db/src/glossary/session.ts` (`importGlossaryRows`,
`GlossaryImportError`), `POST /api/glossaries/:name/import` in `server/src/app.ts`.**

A glossary of 100 terms in three languages could be held by a `.ctg` and entered only one term at a time. What it taught:

- **A file is read whole and refused whole.** The parser never throws and never repairs: every bad line is a refusal
  with its own line number (quotes that do not close, a cell short of the header, a status that is neither `official`
  nor `review`, the source language as a target, a second rendering of one term in one language), and one refusal
  refuses the file. A `GlossaryImportError` from the glossary itself rolls the transaction back and names the row.
- **Columns:** `term,lang,rendering` required, `status,avoid,keep` optional, any order. `term` is in the import's source
  language (a request field, not a column: two source languages are two files). `avoid` is split on `|`, because a comma
  is the column's and a semicolon turns up inside terms. `keep` means the rendering is the term itself, so the
  `rendering` cell may be empty or equal to it and anything else is refused as a contradiction.
- **One write path.** Each row is `termForSource` (the lookup and creation `addTermFromText` already made, now shared)
  and then `writeRendering` with kind `custom`; each `avoid` entry is `writeRendering` with kind `deprecation`, which
  is what makes a variant `forbidden`. No second route into the file, and the actor is required.
- **`status` has no column in a `.ctg`.** `review` is kept as a note on the rendering (`under review`) and `keep` as
  `kept as in the source language`, never dropped; a plain `official` row clears a note an earlier import wrote and
  leaves any note a person typed, and an import appends its own after theirs once. Whether a `review` rendering should
  be withheld from QA until a person settles it is not decided here; it is imported as preferred like any `custom`.
- **Importing twice moves nothing but the log**: no variant changes (`rev` stays), and each rendering gets one more
  `custom` decision. A test pins it.
- **The route is one body, not a path** (`{ csv, srcLang }`), owner-side and named by slug, with the same 404 for a
  missing glossary, another tenant's and a vendor's; the isolation matrix has its entry. There is no screen: the
  workbench's 100 terms go in through the route, and a screen is a card when someone wants one.
- Mutation checks: with the duplicate rule removed, the parser test for it fails; with the transaction removed, the
  all-or-nothing test fails; with `avoid` written as `custom`, the forbidden test fails.
- Not verified: no real termbase CSV was read (the fixture CSVs are invented, like the others), a file from a spreadsheet
  program (its quoting, encoding and delimiter) beyond RFC 4180 with a BOM, and a 20,000-row file's time (the limit is a
  guess at what one request should carry).

**#358 · ~~Software localisation S4: reviewed state on XLIFF export~~ · DONE —
`core/src/project/export-xliff.ts` (`XliffExportOptions.reviewedState`, `wantedState`, `stateSays`),
`export-any.ts`, `db/src/project/export.ts` (`ExportFileOptions.reviewedState`), `GET .../files/:fileId/export?reviewed=1`,
`cat-tool export --reviewed-state`, `project.exported` detail (`reviewedState`).**

The file said `translated` for every segment a person had worked on, so the workbench could not tell a confirmed segment
from a pre-translated one. What it taught:

- **Off by default, and byte-identical when off.** The option is a third argument, not a changed default; the golden
  transcript did not move. A confirmed segment the file already calls `final` is a no-op, so even an export with the
  option on can be the original bytes.
- **`final` is only ever added, never lowered.** `stateSays` keeps `translated` satisfied by any state but `initial`
  (a `reviewed` or `final` that arrived stays), and `final` is satisfied only by `final`. A draft stays `initial` with
  the option on, and a `locked` (`translate="no"`) segment is untouched as before.
- **What `final` claims is narrow.** It means a person confirmed the segment in Tessera. A vendor assignment's `reviewed`
  status lives in the roster (`.ctv`), not on the segment, and is not carried into the file; whether the workbench wants
  that is for round 1 (S6) to say, so it is not guessed here.
- **The log says what the option did, not what was asked.** `project.exported` carries `reviewedState: true` only when an
  XLIFF file was exported with it; a DOCX or PPTX ignores the option and its event is as before (a test pins both). The
  event's detail type allows the optional key and no old row changes.
- Mutation checks: with the option ignored, the core test fails; with the log written for a DOCX too, the db test fails.
- Not verified: how a real tool treats a `state="final"` on re-import (none was read), and `state` values beyond the four
  XLIFF 2.x names.

Slices S5 to S9 are in the spec's §6, one card each when taken.

**#364 · ~~Password recovery: operator command for the portal admin and CAT app accounts~~ · DONE —
`portal-server/src/{admin-recovery,reset-admin-password}.ts`, `server/src/{account-recovery,reset-account-password}.ts`,
`db/src/portal/admin.ts` (`setAdminPassword`), `db/src/platform/accounts.ts` (`setAccountPassword`),
`db/src/shell-password.ts` (`readNewPassword`), `core/auth/credentials.ts` (`passwordProblem`), portal v14 and platform v16
(audit actions), `deploy/README.md` (Recovery).**

The first deployment lost the admin's password and the way back was editing `portal.sqlite` by hand. What it taught:

- **An operator command, not an emailed link.** SMTP is off by default and a link needs a design for who may ask; the host
  is already the boundary for `create-admin`. Design in `portal-v0-spec.md` §7a.
- **The password never travels as an argument.** `readNewPassword` is a hidden prompt asked twice or a pipe; it is in `db`
  beside `osUserActor` because both servers need it. It stops at the first Enter of a chunk and drops the rest, as a
  keyboard never sends one; the test types one prompt at a time for that reason (a pasted multi-line chunk would lose
  its second line).
- **Terminal input is decoded as a stream.** A review caught that each read was decoded alone, so a character whose bytes
  arrived in two reads became replacement characters, and two identically split entries would match and set a password
  nobody could retype. `readHidden` now keeps a `StringDecoder` per prompt; the test splits `é` between reads, and fails
  with the decoder removed.
- **A reset ends the person's sessions and nobody else's.** Both repository tests keep a second account and a live
  session of it, and the server tests go through the real login route, so a reset that left a session alive, or took
  another's, fails.
- **Two new audit actions, so two migrations.** Portal v14 and platform v16 only widen `audit_event` (`rebuildTable`);
  the web audit screen's `Record` over the platform actions failed `pnpm build` until the new action was worded, which is
  that table doing its job, and two platform tests that pin the newest schema version moved from 15 to 16 (a meant change).
- **A missing file is an error, not an empty database.** `openPortalDb` creates a file; without the check a typo reported
  success on a fresh portal.
- Mutation checks: with the session delete removed from `setAdminPassword`
  or `setAccountPassword`, the repository test fails (the route tests load `@cat-tool/db` from its build, so they would
  catch it only after a rebuild, which was not done); with the length check made to return nothing, three tests fail; with
  the missing-file check removed, the account recovery test fails.
- Not verified: a run inside the production containers (the commands exist only from this card, so the first real run
  is on the host after the update), and the interactive prompt on a real terminal beyond the simulated one.

### Cross-cutting — Chat connector (spec'd 2026-11-10, S1a built 2026-11-11)

`planning/chat-connector-spec.md` (issue #152): Tessera driven from inside a chat assistant, over
the Model Context Protocol. Later slices are in the spec's §5, one card each when taken; the
evidence behind the design is in `research/chat-connector/`.

**#378 · ~~Chat connector S1a: connector tokens and a read-only MCP endpoint~~ · DONE —
`server/src/connector.ts` (the token routes, `POST /api/mcp`, three tools), `server/src/app.ts` (the gate),
`db/src/platform/connector-tokens.ts`, platform v17 (`connector_token`, two audit actions),
`db/src/project/segments.ts` (`countSegmentsByStatus`).**

The first built slice: a person makes a connector token, and a chat assistant holding it can list the
tenant's projects, a project's progress and its QA findings as counts. Read-only, and no document text
leaves. Stack: TypeScript (Louis, 2026-11-11; the Rust/WebAssembly question was asked, spec O6). What it
taught:

- **S1 had to be split.** A chat host cannot sign in without OAuth, which is a slice of its own, so
  S1a builds the credential OAuth will mint and the endpoint it will open (spec §6a). Until S1b a token
  is made by a request, so only someone who can call the API can try it.
- **Two credentials in two tables** (spec D16). The gate looks a connector token up for `/api/mcp` and a
  session for everything else, so neither can stand in for the other; with the gate changed to accept a
  session at the endpoint, two tests fail.
- **A token follows the membership, with no second write.** `resolveConnectorToken` answers only while
  the person is still staff of the token's tenant, so `removeTenantStaff` needed no change. A password
  reset is a recovery, so it revokes them with the sessions and says how many in its own event.
- **Names leave too, not only text** (spec D17). A tool result is read by the chat host's model, so a
  file is its position and kind and a QA finding is a count: a file name often carries a client's, and a
  finding's message can quote the segment. With the name and the messages put back, two tests fail.
- **The protocol is hand-written and checked by someone else's client** (spec D18). Tools over JSON is
  small, and the SDK would have brought a second web framework into the build; the official TypeScript
  client drives the endpoint over a real socket in the test, as a development dependency only
  (`prior-art.md`). It connected, listed and called on the first run, and its error for an unknown tool
  matched.
- **The isolation matrix found the six new routes**, as it is built to. The endpoint's own entries say
  only that a session is refused there; what a token can see is `connector.test.ts`'s.
- **Two meant changes to existing tests:** the two that pin the newest platform schema version moved
  from 16 to 17.
- Not verified: a real chat host connecting (it needs S1b and a deployed server); the endpoint under
  load. Not built: a rate limit, which the protocol asks for and no route of the server has (issue
  #379); logging a tool call (a read, like the project list).

**#379 · ~~Rate limit the chat connector's endpoint~~ · DONE — `server/src/rate-limit.ts` (a fixed
window, in process), `server/src/app.ts` (the gate counts `/api/mcp` per token after it resolves),
`server/src/connector.ts` (`CONNECTOR_RATE_LIMIT`: 60 a minute).** What it taught:

- **The limit sits after authentication, on purpose.** Counting an invalid token would let anyone grow
  the table with made-up tokens; counting by the token's hash keeps no raw token in memory.
- **A refused request is not counted.** A client that waits out `retry-after` is not punished for the
  attempts it made while being refused.
- **A tool-call limit tested by mutation.** With the gate ignoring the decision, three limit tests fail;
  with it restored, all pass. A huge limit instead ran a million requests into the heap, which proved
  nothing, so the test forces the refusal rather than relying on the number.
- Decided here, not by Louis: the figure (60 a minute) is a guess at honest use and the whole-API
  question is left open in the spec §6 record. Not verified: behaviour under many connections at once.

**#381 · ~~Chat connector S1b: sign-in from a chat host (OAuth), and a screen to manage connections~~ · DONE —
`server/src/connector-oauth.ts` (metadata, registration, authorization, token, consent and connection
routes), `core/src/auth/oauth.ts` (redirect and PKCE rules), `db/src/platform/connector-oauth.ts` and
`connection-end.ts`, platform v18 (`oauth_client`, `oauth_code`, `oauth_connection`, `oauth_refresh`,
`connector_token.connection_id`, two audit actions), `web/src/Connect.tsx` and `connect.ts`, the
connections list in `web/src/Account.tsx`, `CAT_PUBLIC_ORIGIN` in `server/src/config.ts`.**

A chat host can now connect a person without a pasted token: OAuth 2.1 with PKCE, Tessera as its own
authorization server, the client registering itself by request (Louis, 2026-11-11, spec D19). Stack:
TypeScript, as S1a. What it taught:

- **Consent had to be a page of the application** (spec D20). The session is a bearer token in the
  browser, not a cookie, so the authorization endpoint cannot know who is asking: it checks the client
  and its address and hands over to `#/connect`. `#/connect` is the first route with a query, so it is
  read before the hash is split on the slashes a redirect address is full of.
- **An access token is a connector token** (spec D21), so the gate was not touched beyond one header.
  A hand-made token and a connection's hourly one share a table and are told apart by
  `connection_id`, which is why the person's token list and its cap count only hand-made ones.
- **A spent credential presented again ends the connection.** A code is spent by any try, right or
  wrong. Each of these rules, removed, fails a test (fourteen were tried, among them the PKCE check,
  the exact redirect match, the tenant scope of a client, the hourly cap and `allow !== true`).
- **The address is configured** (spec D22): `CAT_PUBLIC_ORIGIN`, or the tenant's own under a base
  domain. A test sends a false `Host` and finds it nowhere in the metadata.
- **The official client signed in on the first run**: discovery from the 401, registration, PKCE,
  exchange, a tool call. A real browser was then driven through login, the consent page and a loopback
  redirect, once, by hand. That run found one fault: the disconnect route answered with an empty 204,
  which the application's fetch helper cannot read, so the Disconnect button hung. It now answers with
  a body, and a test reads it.
- **An import cycle was avoided, not tolerated**: the password reset and the sign-in store both end
  connections, and the second already imports the first, so the write lives in `connection-end.ts`.
- **Meant changes to existing tests:** the two that pin the newest platform schema version moved from
  17 to 18; the isolation matrix gained ten routes and a connection for the other tenant.
- Not verified: a real chat host connecting, which needs a server on `https` and an account on the
  host. Not built: keeping the request across a Microsoft or Google sign-in; a rate limit on the token
  and registration routes per sender (issue #384); the plan statement at sign-in (S3, spec D15).
- **Two findings from the automated review, both real, each with a test that failed first.** A code
  waiting to be exchanged survived a password reset and would have made a connection after the
  recovery; the reset now spends it. The token route did not check which tenant's address it was
  called at; the credential it issued only ever worked at its own tenant, but the exchange is now
  refused elsewhere.
- **Merged with #379 before it landed**: the rate limit and the 401's sign-in header meet in the same
  branch of the gate, and both are kept. The limit counts by token, so each hourly access token of a
  connection has its own window.

**#172 (slice 2) · ~~Source beside, in the reading view~~ · DONE — `web/src/reading-view.ts` (`sourceSpans`, `hasShownText`), `web/src/ReadingView.tsx` (`Sentence`, the "Source beside" switch), `e2e/editor-reading-view.spec.ts`** (2026-11-26; issue #172 closes with it; `v1-spec.md` §7.11)

Louis chose this slice next (asked); the stack was settled in slice 1 (TypeScript, a reading view, not
a layout). What it taught:

- **One row per paragraph is the alignment.** Source and target paragraphs have different lengths, so
  two independent columns drift apart within a screen; a grid row per paragraph keeps each pair level
  without measuring anything.
- **The source column adds nothing.** The export's inter-sentence space belongs to a translated
  paragraph only, so the source is drawn as the segments hold it.
- **The filter moved one level up.** A paragraph whose targets are all empty has a source to show
  beside it and nothing for the one-column view, so the model keeps it and the one-column view skips
  it (`hasShownText`).
- **A marked untranslated sentence needed its colour rule ordered.** The grey of an untranslated
  sentence and the highlight had the same weight, so the grey won and sat on the highlight's
  background, a pair the contrast test does not check; the highlight rule now comes after it. Seen in
  the screenshot, not by a test.
- Verified: unit tests for the source spans (own formats, kept for an emptied paragraph) and the
  one-column test; an e2e test (two columns per row in their languages, a pointed sentence marked on
  both sides, a source sentence opening its row); one screenshot. **Not verified:** a long file, a
  right-to-left language beside a left-to-right one, a screen reader.

**#172 (slice 1) · ~~The editor's reading view~~ · DONE — `web/src/reading-view.ts` (`readingView`, `readingSpans`, `readingProgress`, `readingSummary`, `partTitle`), `web/src/ReadingView.tsx`, the toggle and palette entry in `web/src/Grid.tsx`, `e2e/editor-reading-view.spec.ts`** (2026-11-26; `v1-spec.md` §7.11)

Louis chose a TypeScript reading view (asked first) over a third-party DOCX renderer in the browser
and a Rust/Wasm layout engine: a renderer would be a new dependency through the license register,
DOCX only, with unproven fidelity, and nothing measured says the language is the problem. What it
taught:

- **The segments already hold enough for running text.** A segment keeps its own leading and trailing
  spaces, so a paragraph is its segments joined in order with nothing added; read on
  `prose-long.docx` before writing the join.
- **Two bugs the review caught before merge, both from test data shaped unlike real data.** A format
  was looked up by its index in the segment's table, but the filter numbers formats from 1, so bold
  showed as plain and a line break could vanish; the tests had numbered from 0 and passed. And typed
  targets carry no inter-sentence space, which the export adds (`foldSegments`), so a translated
  paragraph ran its sentences together. The tests now use 1-based ids and the export's spacing
  rule, and failed before each fix.
- **No server work at all.** The view is a pure function of the grid's segments, so it shows what the
  grid shows and follows an edit with no reload; the e2e test confirms a sentence and sees it change
  in the view.
- **What it does not draw is the point.** Order, paragraphs, parts and inline formats are facts the
  segments carry; headings, tables, images and list numbers are the skeleton's, and drawing a guess at
  them would be a preview that lies. The screen's first line says what it is.
- Verified: spans (nested marks, a line break and a tab, other tags read through, a hidden tag left out
  with its text kept, a format that points nowhere, a stray close), the view (order, target over
  source, parts in first-seen order and named, a fallback copy once, an empty paragraph dropped and an
  empty target kept), the counts and their wording, and in a browser: the panel opens, a confirmed
  sentence shows as the translation in the target's language, and selecting it opens its row. Looked
  at once in a screenshot. **Not verified:** a long file's speed in the panel (it renders every
  paragraph, with no windowing), a PPTX, XLSX or XLIFF file in a browser, and a screen reader.
- Not built: layout fidelity, a whole-project view (side-by-side came next, the entry above).

**#160 · ~~A delivery date and a rush surcharge in the portal~~ · DONE — `portal-core/src/{pricing,order,quote}.ts` (`priceWithRush`, `rushSurcharge`, `isRushPercent`, `assertCanApprove` with a date), portal schema v15 and `db/src/portal/{orders,rush-settings}.ts`, `portal-server/src/{app,quote-page}.ts` (`GET`/`PUT /api/admin/rush`), `public/{admin,client}.js`** (2026-12-04; Epic 10a; `portal-v0-spec.md` §2b)

Louis answered three questions before any code: the stack (TypeScript), the scope (a date and a rush
surcharge the admin applies, not a tier the client picks) and the percentage's source (a portal
default the admin may change per order).

- **The date is typed, never computed.** The card warned against promising a date without capacity
  data, and the portal has none: the client's requested date is shown beside the admin's field and
  deliberately not copied into it.
- **Terms of the price, not a second write.** The delivery date and the rush percentage travel in
  `setWordCountAndPrice` and its one `order.priced`, so they inherit the price's rule (only while
  `submitted`) with no new check, no new audit action and no CHECK migration. Every pricing states
  its terms, so pricing again without them clears them, and the log names a cleared term as `null`;
  an order that never had either is logged exactly as before.
- **Approval covers the date.** `assertCanApprove` now takes what the page showed. The trap was the
  default: a client page sends the price and, before #160, no date, so "no date sent" must mean "saw
  none", or an order dated after the page loaded would be approved unseen. An approval that names
  nothing (the admin's older request shape) is held to nothing, as before.
- **Rounding.** A surcharge is rounded half up to the cent, after cutting binary noise: 19.99 × 50
  is 999.4999999999999 in floating point, which a plain `Math.round` takes down. A price with no rush
  is the computed total untouched, so no existing price moves.
- **The quote's breakdown must still add up.** A rush line is shown only when the lines and the
  surcharge make the stored price; a rush order priced at the plain total, or a plain order priced at
  the rush one, falls back to one line.
- **Two older page fixtures changed**: the default rates screen now also reads the rush default, so
  three tests that canned only the rates had to answer that route too. Their assertions are unchanged.
- Rules broken on purpose: with approval no longer checking the date, six tests fail across
  portal-core, db and the server; with the surcharge left out of the price, three server tests fail.
- **Two findings in review, both real, fixed before merge.** The page kept its own copy of the 300%
  maximum, a second definition of `RUSH_PERCENT_MAX`: the server now sends it (`rushPercentMax` with
  the order, `maxPercent` with the default) and the page holds none. And a bad percentage left in the
  field after unticking Rush blocked Set & price, since a browser validates a hidden field it
  cannot focus: reproduced in Chromium (nothing sent), fixed by disabling the field whenever Rush is
  unticked.
- Seen in Chromium on a throwaway portal (EUR): a client asks for 20 December, the admin sets a 25%
  default, prices 1,000 words for 22 December with rush (pre-filled 25%) at €125.00, the client sees
  the date and the surcharge on the approve button and approves; the quote shows the rush line and
  the delivery date. The first layout put the pricing button above the date fields; moved after
  seeing it.
- **Not built:** a rush tier the client chooses, a lead time from capacity, a percentage per pair or
  client, changing an agreed date, and anything about a missed date (Louis's call: a refund is a
  commercial promise). **Not verified:** a phone, a second browser, a screen reader, and a real
  client's reading of the wording.

**#148 · ~~A versioned style guide for AI drafts~~ · DONE — `core/src/model/style-guide.ts` (`STYLE_GUIDE_MAX_CHARS`, `styleGuideProblem`), prompt `tessera-draft-v3` in `core/src/draft/prompt.ts`, `db/src/project/style-guide.ts` and project schema v29 (`style_guide_version`, `draft_suggestion.style_guide_version`), `server/src/style-guide.ts`, `web/src/{ResourcesPanel.tsx,style-guide-view.ts}`** (2027-01-02; `translation-engine-spec.md` D44)

- **What it is.** A project's style guide, the client's rules for tone, register and conventions,
  written by staff in the editor's Resources panel. Every save is a new version (append-only by
  trigger; an empty one removes the guide), refused with a 409 when someone saved meanwhile. The
  Tessera engine gets the guide at the head of every prompt (`<style_guide>`, escaped, and a rule
  that keeps it below the reply and marker rules); each draft, its `ai.requested` and its accepted
  provenance name the version. A translator on a grant reads the guide in force in the same panel.
- **What it taught.** The neighbours, units and terms the card asked for were already in v1's
  prompt, so the card came down to the guide. A guide is the only prompt input meant to be followed,
  which is why it needed a rule of its own rather than rule 4's "data, never instructions". The
  route first validated the body and then opened the project; the isolation probe caught it (a
  missing project must be a 404 whatever the body).
- **Decisions (Louis, 2027-01-02):** TypeScript; per project (not in a client's `.ctg`); staff write
  and grantees read.
- **Not built:** a client-wide guide, copying one from another project, the version history on
  screen (`GET /api/projects/:name/style-guide/versions` exists, staff only), a QA check for an
  ignored rule, the document outline (#466) and the engine's questions for a person (#467).
- **Verified:** core (the limits; v3 puts the escaped guide first, changes the hash with it, and
  builds v2's text without one), the store (versions, the stale refusal, the log naming versions and
  never the text, the CHECK, the triggers), the run (the guide reaches the Tessera engine and never
  DeepL; suggestion, `ai.requested` and provenance name the version), the routes (staff, a pm, a
  grantee's 403 on write and history, 400 and 409), and `e2e/style-guide.spec.ts`. **Not verified:**
  whether a guide makes drafts better (no run against a real engine), and a screen reader.

**#150 (spend limit) · ~~A spend limit per project~~ · DONE — `core/src/draft/usage.ts` (`isAiSpendLimit`, `spendLimitReached`), `db/src/project/ai-limits.ts` and project schema v25 (`ai_spend_limit`), the check in `db/src/project/draft.ts` (stop `limit`), `server/src/ai-spend.ts` (`GET`/`PUT /api/projects/:name/ai-limit`, limits in `GET /api/ai-spend`), `web/src/AiSpend.tsx` and `ai-spend-view.ts`** (2026-12-03; issue #150 closes with it; `translation-engine-spec.md` D43)

The last part of #150. Louis chose the scope (per project, over the project's whole life) and
TypeScript, both asked before any code: the work is one sum and one comparison, and nothing
profiled says the language matters here.

- **The limit is held where the send is, not in a route.** `draftSuggestions` asks it before every
  segment, so the batch run and the editor's one-segment request stop on the same rule, and a
  translator's request at the limit is the same `{ tokens: null }` as any other reason.
- **Read each time, no running total.** A stored total would be a second copy of `ai_usage`, and a
  batch run and an editor request at once would each miss the other's spend. Measured on a file of
  usage rows (a lookup, then the sum): 0.13 ms at 1,000 rows, 0.85 ms at 10,000, 3.7 ms at 50,000,
  15 ms at 150,000, each before a network call of a second or more. The plan is `SCAN ai_usage`,
  as a sum must be; a project with no limit pays only the one-row lookup. If it ever matters, the
  fix is an index or a total, and the tests fix the behaviour either must keep.
- **Before the ceiling, on purpose.** When both are reached the run reports `limit`: a rerun gets
  past a ceiling and not past a limit, so that is the one an admin has to act on.
- **One definition of "reached".** `spendLimitReached` in `core`; the SPA cannot import it (core is
  type-only there), so the server sends `reached` with each unit's limit and spend and the screen
  words that, never comparing two numbers itself.
- **A unit each.** Tokens and characters are never added (D42), so a project has a limit per unit
  and a characters limit never stops the Tessera engine; a test spends two million characters
  against a token limit to hold that.
- **No audit migration.** A change is a `project.setting_changed` (`ai_spend_limit.tokens`, before
  and after), the action the other project settings already use.
- **A test passing at once proves nothing.** The db tests were written with the code and passed on
  the first run, so the rule was then broken on purpose: with the check removed seven run tests
  fail; with the units summed together two fail (one only after the test was strengthened); with
  `?tenant=` unchecked the limit route's test fails only since it creates the asker's own project of
  the same name, as the per-call log's test does.
- **A save was applied to the view its render saw** (found in review, before merge). Two limits
  saved before the first answer came back each started from the same view, so the second put the
  first project's old limit back on the screen; the server had both right. Reproduced in Chromium
  by holding the two requests, then fixed with a state update that starts from the latest state.
  No unit test can hold it (it is a closure in a component, and the suite has no DOM); a test of
  `withLimits` applied twice holds the part that is pure.
- Seen in Chromium on a throwaway server with usage recorded straight into a project's file: the
  lines at load, a limit above the usage, one at it ("limit reached, drafting has stopped"), a
  mistyped value, removing it, and a first limit for a project nothing was drafted in.
- **Not built:** a limit per client or per month (D12), a warning before the limit, a notice to the
  admin when a run stops on it. **Not verified:** a real engine run stopping on a limit (the fake
  engine stands in, as in every draft test), a second browser, a screen reader.

**#150 (call log) · ~~The per-call log behind the spend view~~ · DONE — `db/src/project/ai-usage.ts` (`listAiCalls`, `AI_CALL_PAGE_MAX`), `server/src/ai-spend.ts` (`GET /api/projects/:name/ai-calls`), `web/src/AiSpend.tsx` (`CallLog`) and `ai-spend-view.ts` (`callOutcome`, `callTime`, `appendPage`)** (2026-11-25; issue #150 stays open for spend limits; `translation-engine-spec.md` D42)

Stayed in TypeScript (asked first, Louis chose it): a keyed read of a table with no compute in it. What it taught:

- **No new data, only a read.** The rows already held the segment id, so the log is `ai_usage` as it is, newest first; a test pins the keys of a call so text cannot be added to one by accident.
- **A cursor, not an offset.** Pages are keyed on the row id (`before`), so a reply appended while an admin pages never shifts a page not yet read, and the query is a seek on the primary key; a test asserts the plan has no `SCAN ai_usage`, and turning the comparison into `id + 0` fails it.
- **Never through a grant.** The route lives under `/api/projects/:name/` so the isolation walk probes it, but it does not use `openProject`: spend is the tenant admin's (`consent`) and a grantee with any scope reads none of it. `?tenant=` naming any tenant but the session's own is the missing project's 404; the test that proves it gives the admin a project of the same name in their own tenant, because without that the guard removed still passes.
- Verified: the repository (paging, last page, clamping, keys, plan), the route (pages, another project's rows absent, malformed cursor, size and name a 400, another tenant's a 404 with and without a grant, a pm 403, a vendor 404, no session 401), the view's wording and the isolation walk. **Not verified:** the screen in a browser with real spend (the e2e server drafts nothing), and `pnpm test:ooxml` locally (no .NET here; CI runs it).
- Not built: spend limits (D12's cap), a filter or export of the log.

**#150 (owner half) · ~~The owner's AI spend view~~ · DONE — `core/src/draft/usage.ts` (`usageUnit`, `AI_USAGE_UNITS`, `AI_USAGE_OUTCOMES`), `db/src/project/ai-usage.ts` (`recordAiUsage`, `readAiUsage`, `sumAiUsage`) and project schema v24, its write in `db/src/project/draft.ts`, `server/src/ai-spend.ts` (`GET /api/ai-spend`), `web/src/AiSpend.tsx` and `ai-spend-view.ts` (`#/ai-spend`)** (2026-11-24; issue #150 stays open for the rest; `translation-engine-spec.md` D42)

Louis chose the owner half, in TypeScript (asked first). What it taught:

- **The card's first half contradicts the spec.** "Show the linguist which engine produced each draft" is what D3, D20 and D41 forbid, so it was not built and the issue says why instead of dropping it silently.
- **The tokens were never stored.** A run's tokens existed only in its summary, which is how D12's "tokens per job are logged either way" read in the spec; nothing could be summed afterwards. Spend before schema v24 is therefore unrecoverable, and the screen says so.
- **`ai.requested` could not carry them.** It is logged before the send, by design, so it cannot hold what the reply has not yet reported; a second event per call would put a count in a hashed `detail`. A table of counts is the smaller change and holds no client content.
- **A refused reply still costs.** Recording per reply, whatever became of it, and showing "8 of 10 kept" makes a wasteful prompt visible; the mutation that skips the dropped-reply row fails a test.
- Verified: the repository (a row per reply by engine, model and unit; a refused and a dropped reply counted; DeepL in characters, apart from tokens; nothing for a call that failed; append-only by trigger; the merge of projects), the route (per-project and total sums, no spend not listed, another tenant's never shown, a pm refused, a vendor shown nothing, no session a 401), the access rule, the route round trip, the view's wording, the isolation walk and a functional test that the screen opens with its title (`e2e/screen-headings.spec.ts`). Switching off the dropped-reply row failed one test. **Not verified:** a real run's numbers against an engine's own invoice, and the screen with real spend in a browser (the e2e server drafts nothing).
- Not built: spend limits, a per-call log view (built next, the entry above), any change to what a translator sees.

**#384 · ~~Rate limit the chat connector's public sign-in routes~~ · DONE — `server/src/rate-limit.ts`
(`clientAddress`, `senderKey`), `server/src/connector-oauth.ts` (`OAUTH_SENDER_LIMITS`: 60 token requests
a minute, 10 registrations an hour, per sender), `server/src/config.ts` (`CAT_TRUSTED_PROXIES`),
`deploy/docker-compose.yml` (set to 1).**

Louis chose the limit in the server, with trust in a reverse proxy as a setting that is off by default
(2026-11-18, spec D23), over leaving it to the proxy. Stack: TypeScript. What it taught:

- **The address is the whole question.** The limiter was already there; what a limit per sender needs
  is to know the sender. Believing `X-Forwarded-For` on a server reached directly lets each sender
  choose its own bucket, so the header is read only as many entries from the right as the operator
  says there are proxies, and never further left.
- **Fastify's `trustProxy` was left off on purpose.** It would also change the host the server believes,
  and the host is what pins a request to a tenant. The address is worked out by one pure function
  instead, with no effect on anything else.
- **An IPv6 sender is a /64, not an address**, or one subscriber has as many windows as it wants.
- **The 429 comes before the request is looked at**, so it spends no code and says nothing about a
  grant: a test exchanges a good code from another address after the first sender was refused.
- **The shipped deployment is why the proxy-only option lost**: stock Caddy has no rate limiter.
- **Each rule, removed, fails a test** (four were tried: the limit ignored, the header believed with no
  proxy trusted, the leftmost entry read, the /64 not applied).
- **One meant change to an existing test:** "is capped by the hour" now registers from a different
  address each time, because one address is refused at 10, before the whole-server cap of 30.
- Decided here, not by Louis: the figures, the /64, the cap of eight on the setting, and keeping D19's
  whole-server cap. Not verified: behind a real proxy, and against a real chat host's traffic. Not
  built: a limit on login or any other route (spec §6, still open).

## Not in this backlog (Epics 0–7)

Fuzzy matching, concordance, termbase, XLIFF/XLSX/PPTX, CJK,
auto-localisation, collaboration. See spec §1.

**Fuzzy matching is now carded** as `#61`, the prerequisite of
semantic matching (above), not as part of Epics 0–7.

**No longer true of the product as a whole** — MT, a cloud tier, and
licensing are now Epics 8 and 11 and the commercial horizon in
`ai-platform-vision.md` §2, not permanently excluded. They stay out of
*this* list of epics (0–7) because Ring 0 still finishes first.

<!-- Open backlog items, one GitHub issue each. -->

[issue #1]: https://github.com/louisbaudry/tessera/issues/1
[issue #2]: https://github.com/louisbaudry/tessera/issues/2
[issue #3]: https://github.com/louisbaudry/tessera/issues/3
[issue #4]: https://github.com/louisbaudry/tessera/issues/4
[issue #6]: https://github.com/louisbaudry/tessera/issues/6
[issue #7]: https://github.com/louisbaudry/tessera/issues/7
[issue #9]: https://github.com/louisbaudry/tessera/issues/9
[issue #10]: https://github.com/louisbaudry/tessera/issues/10
[issue #20]: https://github.com/louisbaudry/tessera/issues/20
[issue #21]: https://github.com/louisbaudry/tessera/issues/21
[issue #22]: https://github.com/louisbaudry/tessera/issues/22
[issue #23]: https://github.com/louisbaudry/tessera/issues/23
[issue #24]: https://github.com/louisbaudry/tessera/issues/24
[issue #13]: https://github.com/louisbaudry/tessera/issues/13
[issue #14]: https://github.com/louisbaudry/tessera/issues/14
[issue #15]: https://github.com/louisbaudry/tessera/issues/15
[issue #25]: https://github.com/louisbaudry/tessera/issues/25
[issue #228]: https://github.com/louisbaudry/tessera/issues/228
[issue #62]: https://github.com/louisbaudry/tessera/issues/62
[issue #66]: https://github.com/louisbaudry/tessera/issues/66
[issue #17]: https://github.com/louisbaudry/tessera/issues/17
[issue #18]: https://github.com/louisbaudry/tessera/issues/18
[issue #19]: https://github.com/louisbaudry/tessera/issues/19
[issue #27]: https://github.com/louisbaudry/tessera/issues/27
[issue #28]: https://github.com/louisbaudry/tessera/issues/28
[issue #29]: https://github.com/louisbaudry/tessera/issues/29
[issue #30]: https://github.com/louisbaudry/tessera/issues/30
[issue #50]: https://github.com/louisbaudry/tessera/issues/50
[issue #51]: https://github.com/louisbaudry/tessera/issues/51
