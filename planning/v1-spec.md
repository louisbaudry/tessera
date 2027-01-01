# v1 Technical Spec — Personal Trados Substitute

**Status:** draft for review
**Date:** 2026-08-11
**Goal:** a tool the author can use for real paid client work instead of Trados.

v1 is deliberately *not* the commercial MVP. It is the translation engine
proven on real jobs. The commercial wedge (transferable licences, agency
pool) rides on top later and is out of scope here.

---

## 1. Scope

### In

| Area | Decision |
|---|---|
| Source format | DOCX, import **and** export. (Added after v1 shipped as DOCX only: XLIFF 2.x, §3.8, and PPTX, §3.9.) |
| Inline formatting | Full Trados-style protected inline tags |
| Working unit | Project: many files, many TMs, one write-back target |
| TM matching | **Exact matches only** (100%) |
| TM lifecycle | Write-back on confirm; TMX import and export |
| QA checks | Tags, empty/untranslated, inconsistency, numbers & punctuation |
| Languages | Western European: EN, FR, DE, ES, IT, PT, NL |
| First pair | **EN → ES** — hardened and dogfooded first |
| TM shape | **Multilingual** — one memory, any pair retrievable |
| TM scale | Under 100k units on day one |

### Out (and why)

| Deferred | Reason |
|---|---|
| Bilingual review export (DOCX table / XLIFF) | Confirmed: no one reviews the work before delivery. Clean follow-on to v1 if that changes — the segment table already holds everything it needs. (A revision mark per segment is now §7.12, and a bilingual revision table §7.13.) |
| Fuzzy matching | Explicit v1 cut. Schema is built fuzzy-ready (§4.3) so it lands later without migration. Designed in §6.1a (backlog #61); not built. |
| Concordance search | Falls out almost free once the TM index exists — first follow-on to v1. |
| Termbase / MT / QA against glossary | No user need yet. |
| TXT | DOCX is the whole job. XLIFF 2.x (§3.8), PPTX (§3.9) and XLSX (§3.10) are built (issue #169); XLIFF 1.2 is not. |
| CJK, Cyrillic, Nordic, Eastern European | Different tokenizer (CJK) or more abbreviation lists; neither is needed. |
| Auto-localisation of numbers/dates | Real Trados feature, but it interacts with matching in ways worth designing once fuzzy exists. |
| Cloud tier, licensing, collaboration | Separate product surface; a prototype already exists (§2.1). |
| Track changes, comments | Comment text and tracked deletions (a move's origin included) are not extracted; a tracked insertion's text, or a move's destination's, is. Footnote/endnote **bodies** *are* extracted — see §3.5. |

### Definition of done

The author translates a real, paid, multi-file DOCX client job end to end
in this tool — import, translate against an imported TMX, run QA, export —
and delivers the exported DOCX without opening Trados. Anything that blocks
that is v1; anything that does not is not.

---

## 2. Stack — pivot: web service (2026-08-30)

**Superseded below.** v1 moves from an installed Electron app to a
browser-accessed web service: a Node/TypeScript API server plus a React
SPA, both served over the internet so the tool is reachable from any
device with fiber and a browser — no install, no per-OS packaging.

This does not touch `@cat-tool/core`, `@cat-tool/db`'s schema, the tag
model, the segmentation engine, or the `.ctm` format: all of it was
built dependency-light and headless from the start (§2.3), specifically
so a hosting reversal would not touch accumulated user data or proven
logic. What changes:

| | Electron plan (superseded) | Web service |
|---|---|---|
| Shell | `desktop/` — Electron main + preload + IPC | `server/` — Node/TypeScript API (Fastify, matching the platform stack already locked for the licensing tier in `conversation-context.md`) |
| UI | `ui/` — React renderer inside Electron | `web/` — the same React SPA, served over HTTP instead of loaded by Chromium |
| File access | Renderer asks main via IPC; main touches disk directly | Browser calls the API; the server touches disk on the user's behalf |
| Storage location | One local folder the desktop app owns | A persistent volume the server owns, one storage root per account (§4.1a) |
| Distribution | electron-builder installers, three platforms | One container image, one deployment target |
| Auth | None — the OS session is the boundary | A login, however minimal, becomes the boundary — see §4.1a |

Nothing about the DOCX filter, segmentation, TM matching, or QA changes.
Epic 6 (editor) and Epic 7 (ship) are re-scoped in the backlog; the epics
before them are untouched.

None of the reasoning in §2.2 was wrong at the time — it compared
Electron against Tauri for a *desktop* build, and cross-platform
rendering consistency was the deciding point either way. A web service
resolves that comparison a different way: one Chromium (or the user's
own browser) renders the editor identically for everyone, with zero
install and zero packaging matrix, which is a stronger version of
"first-class cross-platform" than either desktop option offered. The
original comparison is kept below for the record.

## 2. Stack — decided: Electron (superseded — see pivot above)

**Electron + React + TypeScript, confirmed.** The reasoning is kept below
because the decision was contested by what is on disk, and the
counter-argument is worth being able to revisit deliberately rather than
rediscover.

`planning/conversation-context.md` locks:

- Electron + React + TypeScript (renderer)
- Node.js + TypeScript (main)
- SQLite via better-sqlite3
- pnpm workspaces monorepo, `@cat-tool/*`

The `code/` tree on disk does **none** of that:

| Locked | On disk (`code/`) |
|---|---|
| Electron + Node | Tauri 2 + Rust (`code/desktop/src-tauri`) |
| TypeScript | plain JSX, no TS anywhere |
| better-sqlite3 | `rusqlite` |
| Fastify + Postgres | FastAPI + SQLAlchemy (`code/cloud_backend`) |

The planning doc also says *"Code: not started"*, which is stale.

### 2.1 What the existing code actually is

~450 lines of desktop code plus a FastAPI backend, all aimed at the
**licensing** wedge, not translation:

- `src-tauri/src/commands/license.rs` — licence verification with offline grace
- `cloud_frontend/` — vendor dashboard, licence management, auth
- `cloud_backend/` — auth, licences, billing
- `desktop/src/components/TranslatorEditor.jsx` — two textareas and a
  debounced TM lookup. **No file import, no segmentation, no tags, no QA.**

It is codenamed "Blue Ball" and its `requirements.txt` pulls `openai`, not
the Anthropic SDK the planning doc assumes.

### 2.2 Why Electron

**Decision: keep the Electron + TypeScript lock. `code/` is parked as a
licensing spike and is not carried into the build repo.**

Reasoning, in order of weight:

1. **Differentiator #1 is "first-class cross-platform."** Tauri ships the
   OS webview — WebKitGTK on Linux, WebView2 on Windows, WKWebView on
   macOS. A dense, virtualised, keyboard-driven editor grid is exactly the
   kind of UI where those three diverge. Electron ships one Chromium and
   renders identically everywhere. Choosing Tauri means fighting your own
   headline claim.
2. **The hard part of v1 is the DOCX tag filter, and it is a solo build.**
   Velocity in TypeScript beats velocity in Rust for one person, and the
   filter is ~all of the risk.
3. **Nothing is lost.** The prototype contains zero CAT logic. The licence
   flow it does contain is a different milestone and can be ported or
   rewritten against the Node main process when the commercial tier starts.

The counter-argument is real and worth recording: Tauri binaries are
~10 MB against Electron's ~150 MB, with materially lower idle memory, and
"fast and calm" is differentiator #2. The decision weighs render
consistency above bundle size. If real-world memory use on the editor grid
turns out to undercut differentiator #2, that is the signal to revisit —
not before.

**Everything below is stack-neutral.** The data model, tag model,
segmentation rules, QA rules, and the entire TM format hold under either
choice, so a future reversal would not touch accumulated user data.

### 2.3 Target layout

```
packages/
  core/          @cat-tool/core       pure TS, no Electron, no DOM, no HTTP
    docx/        filter: parse, skeleton, render
    segment/     SRX-lite segmenter + abbreviation lists
    tm/          TMX read/write, exact matcher
    qa/          QA rule engine
    model/       shared types, tag rules; the SPA's @cat-tool/core/model
  db/            @cat-tool/db         better-sqlite3, migrations, repos
  cli/           @cat-tool/cli        headless driver — the test harness
  server/        @cat-tool/server     Fastify API — auth, uploads, project/TM
                                       access, calls into core and db
  web/           @cat-tool/web        React SPA, talks to server over HTTP
```

`core` must stay dependency-light and headless: every filter, segmenter,
matcher, and QA rule is testable from `cli` with no UI, no server, and no
DOM in the loop. This is what makes the tag roundtrip provable, and what
made the desktop-to-web pivot (§2, 2026-08-30) free — `core` never knew
which shell called it.

### 2.4 The CLI (`@cat-tool/cli`, backlog #25)

The headless driver §2.3 promises: a full job — project, files, memory,
pre-translate, QA, export — with no UI, no server and no DOM in the loop.
It is the proof that `core` and `db` are complete on their own; if a
step needs something only a shell can do, that is the finding, not a
feature request for the CLI.

```
cat-tool init         <project.catdb> --src <lang> --tgt <lang> [--name <n>]
cat-tool add-file     <project.catdb> <file.docx> [--rel-path <name>]
cat-tool add-tm       <project.catdb> <memory.ctm|file.tmx|file.sdltm>
                                      [--priority <n>] [--write-target]
cat-tool pretranslate <project.catdb> [--file <id>]
cat-tool qa           <project.catdb> [--file <id>]
cat-tool export       <project.catdb> [--out <dir>] [--file <id>]
cat-tool history      <project.catdb> <segment-id>
cat-tool audit-verify <project.catdb>
```

Decisions, so they are not re-derived:

- **Each command is one repository call, never a second implementation
  of one.** `init` is `createProject`; `add-file` is `assembleFile` +
  `insertFile`; `add-tm` is `addTmRef` (plus `createTm`/`importTmx`/
  `importSdltm` when the memory has to be made first); `pretranslate`
  is `pretranslate`; `qa` is `runQaRulesFor` over every segment; `export`
  is `exportFile` (§3.4); `history` is `listEvents` and `audit-verify`
  is `verifyAudit` (`audit-spec.md` §7, backlog #56). The CLI parses arguments, opens the database,
  prints, and sets the exit status — nothing else. Any logic it would
  need that `core`/`db` lack goes into `core`/`db`, where the editor
  (Epic 6) can reach it too.
- **`add-tm` takes the memory in whatever form the translator has.** A
  `.ctm` is attached as it is, or created empty first when the path does
  not exist yet (the usual way to get a write target for a new job). A
  `.tmx` or `.sdltm` is imported into a fresh `.ctm` beside it (same
  basename), which is then attached; an existing `.ctm` at that path is
  refused, never overwritten. Priority defaults to "after every memory
  already attached", so the order of `add-tm` calls is the consultation
  order unless said otherwise.
- **Segmentation uses `rulesFor(project.srcLang)`.** A stored
  `seg_profile` lives in a `.ctm` (tm-format-spec.md), not in the
  project, and the CLI does not consult one yet; a language `rulesFor`
  has no rules for refuses `add-file` too, with `rulesFor`'s own
  message.
- **`qa` exits non-zero when a blocking issue remains** — `isBlocking`
  (`core/model/qa.ts`: severity `error`, not dismissed), the one
  definition of "this must not ship". Warnings and dismissed findings
  never fail the run. That is what lets a script chain `pretranslate`,
  `qa` and `export` and stop where a translator would.
- **`export` writes every file (or one, with `--file`) under its original
  `rel_path` in `--out`** (default: the working directory), and reports
  per file how many paragraphs were rebuilt and how many segments carried
  a target. An untouched paragraph is spliced from its original XML
  (§3.4), so a project exported before anything is translated reproduces
  every part of the source byte for byte — the roundtrip gate's own
  per-part property (the zip container around them is rewritten, as it
  is in the gate), now holding through the database.
- **Every write names its actor, `cli:<OS user>`** (backlog #56,
  `audit-spec.md` §2.1) — self-asserted, since the CLI has no login, and
  refused outright when the process has no user name to give rather than
  logged as someone made up. `history` prints one line per event (id,
  time, actor, action, the state it recorded, tags marked `{1}`…`{/1}`);
  `audit-verify` exits 1 when the hash chain is broken.
- **No CLI framework.** Arguments go through `node:util`'s `parseArgs`;
  a dependency for eight subcommands would be the first non-workspace
  dependency outside `core`'s `fflate` and `db`'s `better-sqlite3`.
  Human-readable lines on stdout, one per outcome; errors on stderr with
  exit status 1.

Not here: `confirm`. Confirming is the translator's act on a segment
they have read, which is the editor's job (§7) — a CLI that confirms
everything pre-translate produced would write unreviewed targets into
the memory, exactly what §6.2's write-back is not for.

**The golden end-to-end test (backlog #26, `cli/golden.test.ts`,
`fixtures/golden/`).** The roundtrip gate (§3.1) proves a zero-edit
export is byte-identical; this proves the rest of the pipeline with a
memory in the loop and a translator's edits applied. One real document
(`prose-short.docx`) and a Trados-shaped TMX of its own sentences in
German go through every command above in script order; the two things
pre-translate leaves for a human — reapplying a dropped tag on a
tag-diff draft and confirming it, dismissing a false positive — are done
through the repository, since the CLI has no `confirm` by the decision
above; and everything the job prints, plus the text of every segment of
the delivered document, is compared to a committed transcript, byte for
byte. Since backlog #56 the transcript ends with the reviewed segment's
`history` and an `audit-verify` of the whole job. A golden file rather than a list of assertions on purpose: a
change to what the pipeline says or delivers becomes a diff to read and
approve, not a test nobody wrote. Its own CI job, for the gate's
reason: drift in what is delivered should be unmistakable.

### 2.5 The API server (`@cat-tool/server`, backlog #27)

The shell everything after #8 runs behind: one Fastify process that owns
`platform.sqlite` (§4.1a) and the storage volume, runs `core` and `db`
in-process, and speaks JSON to the SPA (`@cat-tool/web`, from #28). The
browser never touches SQLite.

| Route | |
|---|---|
| `POST /api/login` `{email, password}` | → `{token, expiresAt, account}`; the one `/api/` path outside the gate |
| `POST /api/logout` | revokes the bearer session |
| `GET /api/me` | the account, without its password hash or storage root |
| `GET /api/projects` | every project under the account's root: `{name, project, fileCount}` |
| `POST /api/projects` `{name, srcLang, tgtLang, title?, writeTm?}` | creates `<root>/projects/<name>.catdb` with its identity row (`createProject`); 409 if it exists. `writeTm` (backlog #32) attaches that memory first, as the write target, creating it empty if the account has none by that name (§7.5) |
| `GET /api/projects/:name` | identity plus files (`id`, `relPath`, `importedAt`, `segmentCount`) |
| `POST /api/projects/:name/files` (multipart: one DOCX, optional `relPath` field) | `assembleFile` + `insertFile`, exactly `add-file` (§2.4); 409 on a duplicate `rel_path`, 422 on a source language `rulesFor` refuses |
| `GET /api/projects/:name/files/:id/segments` | the file's `Segment[]` as stored |
| `GET /api/projects/:name/files/:id/qa-issues` | every `QaIssue` on the file's segments, dismissed ones included — the grid's QA gutter (backlog #28), and #33's panel |
| `PUT /api/projects/:name/segments/:id/qa-issues/:rule` `{dismissed}` | sets that finding aside, or counts it again: `dismissQaIssue`/`reinstateQaIssue`, logged as `qa.dismissed`/`qa.reinstated`; asking for the state it is in writes nothing; 404 a rule not firing on the segment; → `{issue}` — backlog #33, §7.6 |
| `DELETE /api/projects/:name` | deletes the `.catdb` (and its log with it); 204 — backlog #57 |
| `GET /api/projects/:name/files/:id/export` | the delivered DOCX, `exportFile`, exactly `export` (§2.4) — backlog #57 |
| `PUT /api/projects/:name/segments/:id` `{targetTokens, baseUpdatedAt?}` | the translator's edit: `editSegmentTarget` (§7.2) — what they placed, hidden tags carried, status and origin derived, QA rerun; tokens shape-checked (`parseTokens`); a `status` or `origin` in the body refused (400), a tag structure export could not render refused (400), a write over a newer version refused (409, with the segment as it is), a locked segment 409; → `{segment, changed, rerun, issues}` — backlog #57, reshaped by #29 |
| `GET /api/tms` | the account's memories: `{slug, uuid, name, langs, units, createdAt}` (`peekTm`: described without opening, so no integrity check — a damaged memory lists and is refused when used; backlog #95) — backlog #32, §7.5 |
| `POST /api/tms` `{name}` | a new, empty memory `<root>/tms/<name>.ctm`: 201 with its summary; 409 if it exists |
| `POST /api/tms` multipart `name` + one `.tmx`/`.sdltm` | **202 with a job** (backlog #16a): the import runs on a worker thread into a staging file, renamed to `<root>/tms/<name>.ctm` only once it is whole. 409 if the name exists or this account already has an import running (503 if the server is full), 415 another format, 413 too large |
| `GET /api/jobs` | `{jobs: [...]}`: the account's own jobs as below, running first then newest first |
| `GET /api/jobs/:id` | the account's own job: `{id, kind, tm, state: running\|done\|failed\|cancelled, progress: {stage, fraction, units}\|null, result, error}`; `result` is the new memory's summary and the importer's warnings once `done`, `error` a message with no server path in it; 404 for any other account's id |
| `DELETE /api/jobs/:id` | asks a running job to stop (202; it stops at a safe point or its thread is ended); a failed or cancelled import leaves no memory, no staging file and no upload; 200 and the job as it is if it has already ended |
| `GET /api/projects/:name/tms` | the attached memories in consultation order: `{id, tm, priority, writeTarget, enabled}`, `tm` a slug or `null`, never a path |
| `POST /api/projects/:name/tms` `{tm, writeTarget?}` | attaches one after the rest (`addTmRef`); 404 no such memory, 409 already attached |
| `PUT /api/projects/:name/tms` `{order}` | every ref id once, first consulted first (`reorderTmRefs`); 400 otherwise |
| `POST /api/projects/:name/tms/:refId/write-target` | `setWriteTarget` |
| `DELETE /api/projects/:name/tms/:refId` | `removeTmRef`; the memory itself stays |
| `POST /api/projects/:name/pretranslate` | `pretranslate` over the whole project, exactly `pretranslate` (§2.4); → its counts |

Decisions, so they are not re-derived:

- **One login gate, the portal's mechanism.** A bearer session token,
  stored only as its SHA-256 hash, 30-day TTL: `account_session` (§4.1a)
  is `admin_session` (`portal-v0-spec.md` §7) with the account's foreign
  key, and the password and token functions are the same four, moved
  from `portal-core` into `core/auth/credentials.ts` so that both
  products import one definition (`CLAUDE.md`'s rule; the alternative
  was the CAT server depending on the portal product for a hash
  function). An `onRequest` hook answers 401 to every `/api/` path but
  login without a live session, before any handler runs.
- **The storage root is resolved per session before any path is
  touched — by construction, not by checking.** Every path is built by
  `server/src/storage.ts` from two things the server minted itself: the
  account's `storage_root` (`u/` + 96 random bits, hex, minted by
  `createAccount` and never chosen by a caller) and a project name
  validated against `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`. No function
  accepts a path from a request, so there is nothing to sanitise. Two
  accounts may use the same project name: the files are under different
  roots. A project the account does not have is a 404 whoever else has
  one by that name.
- **A project is addressed by a slug that is also its file's basename.**
  `title` is the human name in the identity row; the slug is the URL and
  the filename. One `.catdb` per project, opened per request and closed
  after it — no connection cache until there is a reason for one.
- **One account, seeded by a script, not an endpoint.**
  `pnpm --filter @cat-tool/server run create-account -- <email> <password>`,
  the portal's `create-admin` reasoning. Running it again with another
  email is how a second account arrives: additive, as §4.1a promised.
- **Each route is a repository call or two with HTTP around it**, the
  CLI's discipline (§2.4). `countSegments` was the one thing `db` lacked
  — a file listing must not load every segment's tokens to count them.
- **Every write names the session's account** (backlog #57,
  `audit-spec.md` §2.5). `auditActor(account)` builds the one
  `AuditActor` a route passes to the `db` write it wraps; no handler
  builds its own. Logins (and refused ones), logouts, project creation
  and deletion, and downloads are `audit_event`s in `platform.sqlite`;
  a segment edit or an export is one in the project's own file. The
  request logger carries method, URL and status, never a body.

Not here: the SPA. `@cat-tool/web` starts with #28, where there is a
grid to show; a login page with nothing behind it would be scaffolding.
Pre-translate and the TM routes arrived with #32's management UI
(§7.5), their first caller; a whole-project QA run is still the CLI's. Export, project deletion and the segment write arrived with
backlog #57, whose audit trail needed a download and an edit to
record; the editor (#28+) is the segment route's real caller.

---

## 3. The DOCX filter

The riskiest component. Everything else is bookkeeping.

### 3.1 Skeleton + payload

Do **not** rebuild the document on export. Preserve it.

1. Unzip the DOCX; keep every part byte-identical except the ones holding
   translatable text — `word/document.xml`, headers, footers, and
   `word/footnotes.xml` / `word/endnotes.xml` (§3.5). Each such part gets
   its own skeleton; a real manuscript can carry ten or more footers.
2. Walk `w:body`. For each `w:p`, collect its `w:r` children in order.
3. Replace each translatable text region with a marker; the resulting
   XML is the **skeleton**, stored per file.
4. Extracted content becomes **segments**; the run properties (`w:rPr`)
   they came from are stored in a per-file **format table**, keyed by id.

Export splices rendered targets back into the skeleton. Any part of the
document not extracted is returned untouched — that is what protects
styles, numbering, tables, images, and everything else v1 never models.

### 3.2 Paragraph → tagged text

Within a paragraph, each run with properties becomes a tag pair, one
per run: the tokenizer merges nothing. Adjacent runs sharing identical
`w:rPr` are merged when a target is rendered (§3.4), and the editor
places look-alike neighbours as one (§7.2). Concretely:

| DOCX construct | Becomes |
|---|---|
| `w:rPr` change (b, i, u, vertAlign, color, rStyle, …) | paired tag `<g id=n>` … `</g>` |
| Hyperlink (`w:hyperlink`) | paired tag, target URL held in format table |
| Footnote / endnote reference | standalone `<ph id=n>` |
| Field (`w:fldSimple`, `w:instrText`/`w:fldChar` runs, `w:pgNum`, date elements) | standalone `<ph id=n>` |
| Bookmark start/end, comment anchors, proofing marks | standalone `<ph id=n>`, hidden (§3.3) |
| Inline drawing / image, `w:contentPart`, equation (`m:oMath`, `m:oMathPara`), ruby | standalone `<ph id=n>` |
| `w:customXml`, `w:dir`, `w:bdo`, `w:subDoc` (not walked) | standalone `<ph id=n>`; the text inside is not translated |
| `w:br`, `w:cr`, `w:tab` | standalone `<ph id=n>` |
| Tracked insertion or move destination (`w:ins`, `w:moveTo`), content control (`w:sdt`) | paired tag, hidden; the text inside is translated |
| Tracked deletion or move origin (`w:del`, `w:moveFrom`), floating shape | standalone `<ph id=n>`, hidden, kept whole (§3.5) |
| Soft hyphen, non-breaking space | literal characters, not tags |

Tag ids are numbered per segment, starting at 1, in source order. They are
stable across a reopen of the same file — ids derive from position in the
segment, not from a global counter.

### 3.3 Segment token model

A segment's source and target are each an ordered token array, stored as
JSON:

```ts
type Token =
  | { t: 'text'; v: string }
  | { t: 'open';  id: number; fmt: number }   // fmt → file format table
  | { t: 'close'; id: number }
  | { t: 'ph';    id: number; fmt: number }
```

Rules the editor and validator both enforce:

- `open`/`close` are matched pairs and must nest, never interleave.
- The target's tag multiset must equal the source's (§6.1).
- Target tag *order* may differ from source — word order changes between
  languages. Order is never enforced; nesting validity and multiset
  equality are, and the editor also nests a pair only as a source's do
  — no formatting in formatting, no link in a link (§7.2).
- Tags are atomic in the editor: never editable as text, deleted whole.
- Hidden tags (`FormatEntry.visible` false) are never a writer's to
  place: every stored target carries its source's by one rule, and any
  structurally valid stream renders to valid OOXML — both §7.2.
- A tag's `fmt` is its own id, its role fits its format (a pair is a
  `run` or `inline` tag, a placeholder `in-run` or `block`), and text
  holds nothing XML cannot carry (`xmlIllegalChar`): `parseTokens`
  refuses anything else at the door (§7.2).

### 3.4 Paragraph vs segment

One paragraph yields one or more segments (§5). A tag pair opened in one
sentence and closed in another is **split at the boundary**: each resulting
segment gets a balanced pair. On export, adjacent identical formatting is
re-merged, so the split is invisible in the output.

**Export folds a paragraph back from its segments (backlog #25,
`core/project/export.ts`).** The rule has two halves, and the first is
what keeps the roundtrip gate true through the database:

- A paragraph none of whose segments has a target is **not rendered at
  all** — its original region XML is spliced back verbatim
  (`renderSkeleton`'s default). Re-rendering an unedited paragraph from
  tokens would be a normal form, not the original bytes, and
  `segmentTokens` drops whitespace-only groups, so the segments alone
  cannot reproduce it anyway. Untouched means untouched.
- Otherwise every segment of the paragraph contributes one region —
  its target tokens when it has any, its source tokens when it has
  none, each over the segment's own format table — and the regions are
  folded in `para_ord` order with `mergeSegments(a, b, { separator:
  ' ' })` (the same fold `edit.test.ts` already proves over the corpus),
  then rendered with `renderTokens`. A target is used whatever its
  status — draft, translated or confirmed — because that is what the
  segment says its target is; deciding otherwise is a review question,
  not an export one. The separator is inserted only when neither side
  brings boundary whitespace, which is exactly the asymmetry between the
  two kinds of piece: a source piece after the first carries the
  inter-sentence space the segmenter left on it, a target typed or
  matched into a segment does not.

A nested region (a text box inside a drawing) survives either way: the
drawing is a `ph` whose XML carries the child's marker, so the marker is
still there for `renderSkeleton` to resolve after the fold.

### 3.5 Extraction boundaries

Extracted: body paragraphs, table cell paragraphs, headers, footers,
text boxes, SmartArt text, alt-text on images, **and footnote / endnote
bodies**.

As built (checked 2026-09-27): `core` extracts neither SmartArt text
nor image alt-text. Nothing reads `word/diagrams/` or a `descr`
attribute. Treat those two as not yet extracted. The word count (§3.6)
counts what `core` actually extracts.

Footnote bodies are in scope because the source texts this tool is built
for — scholarly, legal, religious — carry real content in their notes. A
DOCX handed back with translated body text and untranslated footnotes is
not deliverable, and doing them by hand in Word afterwards puts the job
outside the tool exactly where it is most tedious.

This has three consequences the design must carry:

1. **Skeletons are per part, not per document.** `word/footnotes.xml` and
   `word/endnotes.xml` each get their own skeleton alongside
   `word/document.xml`, headers and footers (§3.1).
2. **Segments record which part they came from** (`segment.part`, §4.1), so
   export splices each target back into the right skeleton.
3. **Note references remain inline `ph` tags** in the referring segment
   (§3.2). The reference and the note body are separate segments; the
   reference must survive in the body text regardless of what happens to
   the note.

Ordering: footnote bodies sort after all body segments, in note-number
order, so the editor presents the document then its notes rather than
interleaving them mid-sentence.

Still not extracted in v1: comment text, tracked deletions (`w:del`, and
a move's origin, `w:moveFrom` — kept whole, hidden), document
properties, embedded objects. Each is a known gap, listed here so it is a
decision rather than a surprise. A tracked insertion (`w:ins`) or a
move's destination (`w:moveTo`) is current text, and is extracted
inside a hidden tag that keeps the revision (§3.2).

Skipped as untranslatable: paragraphs whose extracted text, with tags
removed, is empty or contains no letter in any supported language
(pure numbers, punctuation, whitespace). These are locked, not shown as
segments, and pass through the skeleton unchanged.

### 3.6 What a word is

Decided 2026-09-29 (backlog `#62`). One definition, frozen, in `core`
(`model/words.ts`: `countWords`, `readingText`, `countRegionWords`),
read by everything that quotes, shows or pays by a count: the portal's
advisory estimate (`portal-v0-spec.md` §4), the editor's "words
confirmed / total" (§7, backlog `#34`) and vendor pay (`#49`). Two
splitters had already drifted apart: the portal's `\s+`, and the TM
bench's `[^\p{L}\p{N}]+` (`db/tm/bench/stats.ts`), which reads
`e-mail` as two words and `1,000.50` as three. The bench measures TM
size, not a count anyone is charged for, so it keeps its own splitter;
it is not this definition.

**A word is a run of non-separator characters that holds at least one
letter or number.** A separator is any Unicode whitespace (which
includes a no-break space, U+202F and a byte-order mark) or U+200B, the
zero-width space. Written test vectors (`words.test.ts`):

| Text | Words | Why |
|---|---|---|
| `e-mail` | 1 | a hyphen is not a separator |
| `l'homme` | 1 | nor is an apostrophe |
| `1,000.50` | 1 | nor a thousands or decimal mark |
| `one<TAB>two` | 2 | a tab is whitespace |
| `10<NBSP>000` | 2 | a no-break space separates: a French number is two words, a conservative over-count the admin can see |
| `a — b`, `• item`, `« bonjour »` | 2, 1, 1 | a run with no letter or number is not read as a word |
| `<BOM>one two` | 2 | a byte-order mark neither counts nor joins |

**Placeholders are decided per element, not by whether the translator
sees them** (`readingText`). `visibleText` (`qa/rules.ts`) turns every
placeholder into U+FFFC whatever it is, and `num.*`/`punct.*` rely on
that, so QA keeps its own; a counter that reused it would treat a hidden
`w:proofErr` mid-word like a visible tab. Instead:

| Element | Reads as |
|---|---|
| `w:tab`, `w:ptab`, `w:br`, `w:cr` | a space: it splits |
| `w:noBreakHyphen` | `-`: `e<noBreakHyphen/>mail` is one word |
| `w:softHyphen`, `w:sym` | nothing: they join |
| hidden placeholders (`w:bookmarkStart`, `w:proofErr`, …) | nothing: they join |
| anything else (a drawing, a note reference, a field) | nothing: it joins, so an unlisted element can only under-count |

The counter therefore takes a `TokenizedRegion` (tokens *and* formats),
because the element is in the format entry. A paired tag (bold,
hyperlink) puts nothing between the text on either side of it.

Five further decisions, each the conservative or the consistent one:

- **Locked paragraphs do not count.** A paragraph with no letter (§3.5)
  is locked, never translated and never priced, so a paragraph of
  `2024` or `1,000.50` is zero words. A paragraph with any letter counts
  every word in it, numbers included.
- **Hidden text counts.** Direct `w:vanish` is in the run's format
  entry; a style-inherited one is unreachable, because `core` never
  reads `styles.xml`. A definition that excluded one and counted the
  other would depend on how the author applied the formatting. Hidden
  text is extracted, shown in the editor and translated, so it is a word.
- **A source language that does not space its words has no count.** zh,
  ja, th, lo, km, my and bo (`UNSPACED_LANGUAGES`, by primary subtag)
  give `null`, never a wrong number. What a "word" is for them, or
  whether pay is by character, is a decision for `#49`, not a
  whitespace split.
- **A text box counts once.** Word stores a text box twice, as DrawingML
  in `mc:Choice` and as VML in `mc:Fallback`, and `core` extracts both
  copies as regions. That is right for translation, where both must be
  rendered, and wrong for a count, since the reader sees the text once.
  The count excludes every region inside an `mc:Fallback`, transitively,
  and does so *in the counter*, never in the filter. **`#34` and `#49`
  need the same exclusion** and must not repeat the count's
  by-re-scan, so since `#34` each segment carries it:
  `segment.fallback_copy` (project v10), set at assembly from the same
  scan (`fallbackRegionKeys`, `project/fallback.ts`) and backfilled for
  files stored before. A stored segment's words are `segmentWords`
  (zero for a locked segment or a fallback copy), and over every
  fixture they sum to exactly what the upload count says.
- **The count follows what `core` extracts** (§3.5): body, tables, text
  boxes, headers, footers, footnotes and endnotes. SmartArt text and
  image alt-text are listed in §3.5's first paragraph but nothing reads
  either, so they are not in any count. A count is a lower bound by
  that much, and says so rather than silently inheriting the gap.

---

### 3.7 Validating a translated export

Decided 2026-10-19 (issue #265). The roundtrip gate (§3.1) proves a
zero-edit export is byte-identical. It says nothing about a *translated*
one, where `renderTokens` rewrites every paragraph that has a target: that
output was checked by eye, or by a one-off XSD run on six fixtures.

**The check is differential.** Every fixture is translated segment by
segment (each visible token's text changed, a non-ASCII letter and `&<`
added so escaping is on the path), exported through `exportFile`, and
validated together with its original. The export may add **no finding the
original did not already have**. The comparison key is the finding's id, part
and description; the XPath is left out because a rewritten paragraph can
shift the position of a finding that is otherwise the same one.

An absolute bar ("no findings") is wrong here. On 2026-10-19 the Open XML
SDK validator reported nothing on 17 of the 21 fixtures and, on the originals
of the other four, `Sem_UniqueAttributeValue` twice (`large-media-packet`)
and `Sch_UndeclaredAttribute` 6, 12 and 15 times (`table-hyperlink`,
`tracked-changes-endnotes`, `vertalign-superscript`). Those are Word's own
output, kept as it is (`fixtures/docx/README.md`), and the gate requires us to
preserve them. (`media-heavy-packet`, which fails the strict XSD, is clean
under the SDK, which models Markup Compatibility.)

**The validator is the Open XML SDK** (MIT, read at 431ab05), run as a small
C# console tool under `scripts/ooxml-validate` that prints findings as JSON.
It is a CI-only dev tool that ships nowhere (`planning/prior-art.md`, kind C).
Options weighed, with the Rust/WebAssembly question asked first:

| Option | Why not |
|---|---|
| Rust/Wasm validator | no mature OOXML validator exists in Rust, so it would be written from scratch, and no profile shows TypeScript is the bottleneck |
| `xmllint` and the ECMA-376 schemas | no schema files in the repo (each would need its license read first), and a structure-only check |
| **Open XML SDK in CI (chosen)** | Tessera's code stays TypeScript; costs a .NET 8 SDK in one CI job (an infrastructure change) and a NuGet dependency of the tool |

**It proves** that the renderer's output stays inside the schema the SDK
knows, for every paragraph the fixtures exercise; the test also validates a
deliberately broken copy and requires a finding, so a pass is not vacuous
(and breaking the renderer on purpose turns the run red with the file, XPath
and rule). **It does not prove** that Word opens the file (no Word is in the
loop), that the synthetic translation looks like real content, or anything
about semantics the SDK does not check.

Run with `pnpm test:ooxml` (needs the .NET 8 SDK; it fails loudly without it,
because a skipped check reports green). Its own CI job, excluded from
`pnpm test` like the gate and the golden test.

### 3.8 The XLIFF 2.x filter (issue #169)

Decided 2026-10-22. The first file type after DOCX, and the way work moves to
and from other CAT tools and client pipelines. Rust/Wasm was asked first and
the answer was to stay in TypeScript: the filter is XML scanning and tag
mapping, no profile points at the language, and it stays headless in `core`
under the same gate-style tests.

**What it takes.** XLIFF 2.0, 2.1 and 2.2 (`.xlf`, `.xliff`; the same
namespace, told by `version`). XLIFF 1.2, the Trados and memoQ default, is
**refused by name** ("XLIFF 1.2 is not supported; export 2.x"): its inline
elements and states are a different filter, and nothing here pretends to read it.

**The same two rules as the DOCX filter.**

- **The original is never re-serialised.** The file's bytes are stored as they
  came (`file.original_blob`) and export edits the string: a located `<target>`
  or `<segment>` start tag is replaced by slicing, everything else, namespaces,
  modules, `<notes>`, `<originalData>`, attribute order and self-closing style,
  stays byte for byte. A scanner that reports offsets
  (`core/src/xliff/scan.ts`) says where things are; it rewrites nothing.
- **Export never re-renders what the project did not change.** A segment whose
  target is the one the file arrived with is not touched, so a **zero-edit
  import → export is byte-identical**, including a file that came with targets
  (the gate's property, tested on the fixtures in `fixtures/xliff/`).

**One `<segment>` is one segment.** XLIFF is already segmented by whoever
made it, and export finds a segment again by its position, so Tessera does
**not** sentence-segment it (its rules are not consulted, so any source
language imports). A segment is stored with `part = 'xliff'`, `para_key` =
the unit's ordinal in the document (every `<unit>` counted across `<file>` and
`<group>`, never its `id`, which a sloppy producer repeats) and `para_ord` =
the segment's index in the unit. `<ignorable>` is not a segment and is never
touched. A segment is **locked** when `translate="no"` holds on its unit or an
enclosing group or file, or when its source is empty. **Merge and split are
refused** on an XLIFF file (§7.4): they would break the position a segment is
found by.

**Languages.** The file's `srcLang` must match the project's source language
and its `trgLang`, when it has one, the target's, compared on the primary subtag
(`primarySubtag`, as retrieval does). A mismatch is refused with both pairs
named, because a memory match across the wrong pair is worse than no import.

**Inline content → tokens.** A segment's source is read into the project's
tokens (§3.3) and a per-segment format table whose `open`/`close` hold the
original element text, so export writes the tag back as it was.

| XLIFF | Tokens | Placement | Kind |
|---|---|---|---|
| `<pc id>…</pc>` | `open` … `close` | `inline` | `link` for `type="link"`, else `other` |
| `<ph id/>` | `ph` | `in-run` | `image` for `type="image"`, else `other` |
| `<sc id/>` … `<ec startRef/>` in the same segment | `open` … `close` | `inline` | `other` |
| an `<sc>`, `<ec>`, `<sm>` or `<em>` with no partner in the segment | `ph` | `in-run` | `other` |
| `<mrk id>…</mrk>` | `open` … `close` | `inline` | `other` |
| `<sm id/>` … `<em startRef/>` | as `<sc>`/`<ec>` | | |
| `<cp hex="…"/>` | `ph` | `in-run` | `other` |

Text is read with its entities decoded and written with `&`, `<`, `>` escaped;
whitespace is kept exactly (no collapsing). Every tag of this filter is
**visible**: nothing in a segment is a spell-check marker, so nothing is
hidden. A tag whose end is in another segment is a placeholder in this one;
export gives back its original text unchanged either way.

**Existing targets.** A `<target>` that arrives is read like the source (its tags
matched to the source's by element and `id`; a tag the source lacks is added to
the table, which `tag.*` QA then flags). Its status is `draft` when the segment's
`state` is `initial` or absent and `translated` for `translated`, `reviewed` and
`final`; **never `confirmed`**, because confirming is a person's act here and
writes the memory. An empty target is no target. A segment with a target that
arrives has no `origin`.

**Export of a changed target.** The segment's tokens are rendered to inline XML
from the format table, the existing `<target>` content replaced (a self-closing
`<target/>` opened) or, when there was none, a `<target>` inserted just after
`</source>` with the source element's own prefix. The `<segment>` start tag's
`state` is set to `translated` (or `initial` for a `draft`); a start tag with no
`state` gets one. A segment without a target is left alone.

**The reviewed-state option** (issue #358, `software-localisation-spec.md` G5). The
state a segment gets is `translated` whatever a person did, so a file cannot say which
segments were confirmed. An export may be asked (`reviewedState`, `?reviewed=1` on the
download route, `--reviewed-state` on the CLI) to write `final` for a `confirmed`
segment instead; every other segment is exactly as above, an arrived `final` or
`reviewed` is never lowered, and without the option nothing changes (a zero-edit export is
still the original bytes). It applies to XLIFF only, and `project.exported` records
`reviewedState: true` in its detail only for an export that applied it. `final` here
means "a person confirmed this segment in Tessera", not that a reviewer approved it: a
vendor assignment's `reviewed` status (`vendor-spec.md`) is not carried into the file.

**A unit's context is read and shown, never interpreted** (issue #351,
`software-localisation-spec.md` G1). The unit's `name` and the text of the
`<note>`s directly under its own `<notes>` (not a group's or the file's) are
stored on each of its segments (`segment.unit_name`, `unit_notes`, project schema
v21; notes one per line, whitespace inside a note collapsed). They are shown
read-only under the row in the editor and sent, escaped and bounded, in the
draft prompt (`translation-engine-spec.md` D24); they take no part in a hash, a
match, a QA rule or an export, which still slices the original.

**What it does not do** (named so a pass is not read as more): it does not
interpret the modules (Translation Candidates is not imported as a memory, the
Glossary module not as a glossary, `fs`/`its` markup is carried and not
understood); it does not resegment on `canResegment`; it does not read XLIFF 1.2;
it does not validate against the XLIFF schema or the specification's
processing requirements; the portal's order intake still takes DOCX only.

**What proves it, and what does not.** Hand-written fixtures in
`fixtures/xliff/` (synthetic text, written to the specification's examples'
shapes; the OASIS XLIFF 2.1 text is the reference and was not copied) and tests
that the roundtrip is byte-identical, that every inline element round-trips
through tokens, and that a translated export parses again and holds the new
targets. **No real Trados, memoQ, Phrase or Smartling XLIFF has been read**, so
the fixtures encode a belief about other tools' output, exactly the risk the
repo's fixture rule names; a real sample from a client pipeline is the next check.

### 3.9 The PPTX filter (issue #169, second phase)

Decided 2026-10-23. Slides are the second thing clients send after documents,
and PPTX is OOXML like DOCX, so the filter is the DOCX filter's shape with
DrawingML text. Louis chose TypeScript over Rust/Wasm: it is ZIP, XML scanning
by offsets and tag mapping, with no kernel and no profile pointing at the
language.

**The two rules of §3.1 carry over unchanged.** A part's skeleton is its
original XML sliced around the paragraphs (`extractSkeleton` takes the
paragraph and paragraph-properties element names, `a:p` and `a:pPr` here,
`w:p` and `w:pPr` for DOCX), so a zero-edit export is each part byte for byte
(`pnpm test:gate` covers `fixtures/pptx/`). And an untouched paragraph is never
re-rendered: only a paragraph with a target is folded from tokens.

**What is extracted.** Slides (`ppt/slides/slide<n>.xml`) and notes pages
(`ppt/notesSlides/notesSlide<n>.xml`), every `a:p` in them: titles, text boxes,
placeholders, table cells, grouped shapes. Reading order is **presentation
order**, read from `ppt/presentation.xml` and its relationships, not the file
numbers (a deck written by another tool need not number its slides in order);
notes follow all the slides, as footnotes follow the body in a DOCX (§3.5). A
part whose order cannot be read falls back to its number. A segment's `part` is
`slide<n>` or `notes<n>`. A paragraph with no letter is locked, as in §3.5: a
slide number field, a bare year.

**What is not extracted, and said so.** Slide masters and layouts (their text is
prompt text such as "Click to edit Master title style", not content), charts
(`ppt/charts/`), SmartArt (`ppt/diagrams/`), comments, alt text on pictures and
shapes, and the text inside embedded objects. A deck whose words live there
imports without them. `mc:AlternateContent` text in a slide is read as DOCX
reads it, both copies, the second counted once (`fallback_copy`, §3.6).

**Runs and tags.** Text sits in `a:r` runs (`a:rPr` attributes plus children,
then `a:t`), and, unlike Word, a paragraph's content is flat: no hyperlink,
insertion or content-control wrapper. A run is a paired tag around its text,
visible only when its properties are formatting a translator would recognise:
`b`, `i`, `u`, `strike`, `baseline` (superscript, subscript), `cap`, a
highlight or a hyperlink. Colour is not on that list (PowerPoint puts a colour
on nearly every run, and the tag would be noise); size, spacing, `lang`,
`dirty`, `err` and the like are incidental. An incidental run still has a tag,
hidden, so the run can be rebuilt. A hyperlink is a run property
(`a:hlinkClick`), so a link is a run tag of kind `link` and its relationship id
keeps pointing at the same target, because the slide's relationships are never
touched.

| DrawingML | Token | Visible | Kind |
|---|---|---|---|
| `a:r` | `open` … `close` around its text | when its properties are formatting | `b`, `i`, `u`, `strike`, `sup`, `sub`, `link`, else `other` |
| `a:br` | `ph` | yes | `br` |
| `a:fld` (slide number, date) | `ph`, kept whole | yes | `field` |
| `a:endParaRPr` | `ph` | no | `other` |
| anything else | `ph` | no | `other` |

All the paragraph-level elements are `block` placeholders (they may not sit
inside a run); a run is `run`. There is no `in-run` placement in DrawingML, and
the renderer is the DOCX renderer's (`renderTokens`) with the text node `a:t`
and no `xml:space`: DrawingML keeps edge whitespace as it is.

**Segmentation, fold and the rest are DOCX's.** A paragraph is cut into
sentences by the language's rules (§5) and folded back with the same separator
rule (§3.4); `file.kind` is `pptx`, so no migration is needed (`file.kind` has no
CHECK, §3.8). Export is dispatched by the kind (`exportFileBytes`).

**What proves it, and what does not.** The roundtrip gate over two decks: one
**written by LibreOffice 24.2** from a flat ODP authored for this repository
(real producer output: master, layouts, theme, fields, a table, notes), and one
**built by `scripts/make-pptx-fixture.py`** for the constructs a producer rarely
emits (slides out of file order, a hyperlink, line breaks, a fallback copy, an
empty run, entities). The translated export is opened by LibreOffice and rendered
to a PDF whose text is read back (a manual check, not in CI: the CI image has no
Office), and the Open XML SDK validator runs differentially over the decks as it
does over DOCX (§3.7). **No file written by PowerPoint itself has been read**, so
the fixtures encode a belief about its output where LibreOffice's differs from it,
and the Open XML SDK is not PowerPoint: a deck that validates can still need a
repair prompt. A real sample is the next check, and needs Louis.

**Not built:** the unextracted parts above, a PPTX in the portal's order intake
(`countDocxWords` stays DOCX-only, so the upload's word count is `null`),
`.ppt`, `.potx` and `.ppsx`, and slide-level context (the editor shows a
paragraph, not the slide it sits on).

### 3.10 The XLSX filter (issue #169, third phase)

Decided 2026-11-22. Louis picked the card's last phase and chose TypeScript over
Rust/Wasm, as for XLIFF and PPTX (asked first): it is ZIP, XML scanning by
offsets and tag mapping, with no kernel and no profile pointing at the language.

**A workbook's text is not where its cells are.** A cell holds an index into
`xl/sharedStrings.xml`, and one string may serve many cells; a few writers put
the text in the cell instead (an inline string, `<is>`). So the "paragraphs" of
this format are the **shared strings** (`si`) and the **inline strings** (`is`),
and the two rules of §3.1 carry over unchanged: a part's skeleton is its
original XML sliced around them (`extractSkeleton` with the element name, and no
properties element: a string has none), so a zero-edit export is each part byte
for byte (`pnpm test:gate` covers `fixtures/xlsx/`), and a string nobody
translated is never re-rendered.

**Only the parts that hold strings are ever rewritten.** That is the shared
strings part and, when a sheet holds inline strings, that sheet. A sheet with
none is read for its order and never touched, so cells, formulas, styles, the
workbook and its tables come back as they were. A string's **index never
moves**: a translated string is written in the place of its source, strings no
cell uses stay where they are, and no cell is renumbered.

**Reading order is the reader's, not the file's.** The shared strings sit in the
order they were first typed, which is no order a translator can follow. Segments
are listed sheet by sheet as the tabs stand (`xl/workbook.xml` and its
relationships, not the file numbers: `sheetOrder`), each sheet row by row, a
string where a cell **first** shows it. A string shown by forty cells is one
segment, translated once. A segment's `part` is `strings`, or `sheet<n>` for an
inline string.

**What is extracted, and what is not.**

| | |
|---|---|
| Extracted | text cells: shared strings and inline strings, plain or rich |
| Locked | a string with no letter (§3.5); a string shown in a **table's header row or totals row** |
| Not listed | a shared string no cell shows; an empty string |
| Not extracted | sheet names, a formula's text and its cached result, comments and notes, text boxes and shapes, charts, headers and footers, data-validation lists and messages, defined names, pivot tables, the document's properties |

**A table's header and totals cells are locked, on purpose.** A table part
(`xl/tables/table<n>.xml`) repeats its header cells' text as `tableColumn/@name`
and its totals label as `totalsRowLabel`. Translating the cell and not the table
part leaves the two disagreeing. What a spreadsheet application does then has not
been seen here; the one source read says it matters: openpyxl 3.1.5's own code
states that a table's column headings "must match cells in the worksheet" and
warns that the file "may not be readable" when they are not what it expects
(`worksheet/table.py`, `worksheet/_writer.py`, read as installed). Keeping the two
in step would mean rewriting the table part and every structured reference to the
column in every formula, so this phase does not: the string is shown, locked, and
stays as it is, **wherever else it is also shown** (it is one string). The totals
row is locked by the same reasoning with no source that says it must be; that
half is caution, not knowledge. A cell's reference and a row's number are optional
in the format, so the lock works out every cell's position itself (`cellStrings`:
a cell with none is the one after the cell before it, a row with none follows the
row before it) and never depends on a writer having spelled it out.

**Strings and tags.** A string is one `t`, or rich-text runs (`r`: an optional
`rPr`, then one `t`), then the phonetic guide East Asian text may carry.

| SpreadsheetML | Token | Visible | Kind |
|---|---|---|---|
| `t` directly in the string | text | | |
| `r` with an `rPr` | `open` … `close` around its text | when its properties are formatting | `b`, `i`, `u`, `strike`, `sup`, `sub`, else `other` |
| `r` with no `rPr` | text | | |
| a line break in the text | `ph` | yes | `br` |
| `rPh`, `phoneticPr` | none | | |
| a run with no text, anything else | `ph`, kept whole | no | `other` |

- **Formatting is bold, italic, underline, strikethrough, super- and subscript.**
  Font, size and colour are not: Excel and LibreOffice write them on every run of
  a rich string, and a tag for each would bury the text. Such a run still has a
  tag, hidden, so it is rebuilt. A property element switched off (`<b val="0"/>`)
  is off; LibreOffice's `<b val="true"/>` is on.
- **A line break in a cell is a character** (Alt+Enter stores a line feed in the
  text; LibreOffice writes it as `&#10;`). It becomes a visible `br` placeholder,
  so a translator places it like any tag and `tag.missing` reports one that went;
  the renderer writes the character back (`LINE_BREAK_OPEN`, `core/model/token.ts`).
  It is not a sentence boundary by itself, as a break in a DOCX is not.
- **A phonetic guide is dropped from a translated string.** It is a reading of
  the source text, and would annotate words that are no longer there. An
  untranslated string keeps it, being spliced.
- **A string renders as one `t` or as runs, never both** (`xlsx/render.ts`): text
  outside any run tag is a bare `<t>` only when the whole string is text, and a
  run of its own as soon as the string holds anything else. `xml:space="preserve"`
  is written wherever whitespace would otherwise be at risk.

**Segmentation, fold and the rest are DOCX's.** A string is cut into sentences
by the language's rules (§5) and folded back with the same separator rule
(§3.4); `file.kind` is `xlsx` (no migration, §3.8), export is dispatched by the
kind (`exportFileBytes`), and a file's name picks its filter in one place
(`assembleNamed`).

**What is refused, by name.** A workbook written with a namespace prefix
(`<x:sst>`, as some generators write it): every element here is read without
one, so it would import as no text at all. Shared strings kept anywhere but
`xl/sharedStrings.xml`, and inline strings in a sheet not named
`xl/worksheets/sheet<n>.xml`: a segment's part could not name them. `.xls`,
`.xlsm`, `.xltx` and `.xlsb` are not accepted.

**What translating a workbook can break, and this filter does not prevent.** A
formula that compares or looks up text (`=IF(A1="Yes",…)`, `VLOOKUP("Apples",…)`)
still looks for the source word; a data-validation list still offers the source
values; a pivot table's field names still say what its source headers said until
it is refreshed, and may not find them then. A formula's cached result is the
source's until the application recalculates. `_xHHHH_` escapes (Excel's way of
writing a carriage return, `_x000D_`) are shown as they are written and go back
as they are.

**What proves it, and what does not.** The roundtrip gate over two workbooks:
one **written by LibreOffice 24.2** from a flat ODS authored for this repository
(real producer output: styles, a theme, rich strings, a line break written as a
character reference, formulas), and one **built by
`scripts/make-xlsx-fixture.py`** for the constructs a producer rarely emits
together (sheets out of file order, a table with a header and a totals row, a
string on two sheets, one no cell uses, an empty one, inline strings, a phonetic
guide, a property switched off, a raw `_x000D_`). Translated exports of both
were opened by **openpyxl** (which found the table intact) and by **LibreOffice**
(rendered to a PDF and read back): a manual check, not in CI. The Open XML SDK
validator runs differentially over the workbooks as over DOCX and PPTX (§3.7),
**in CI only**. **No file written by Excel has been read, and no export has been
opened in Excel.** The table rule above rests on another project's code
comment about what a reader expects, not on having seen Excel refuse a workbook;
the Open XML SDK is not Excel, and a workbook that validates can still be repaired
on opening. A real sample, and one
translated export opened in Excel, are the next checks, and need Louis.

**Not built:** everything in the "not extracted" row, translating a table's
headers (it needs the table part and the structured references rewritten), an
XLSX in the portal's order intake (`countDocxWords` stays DOCX-only, so the
upload's word count is `null`), a prefixed workbook, `.xlsm`, and cell context
in the editor (it shows a string, not the sheet and cell it sits in).

## 4. Data model

SQLite, one file per project (`project.catdb`), plus one file per TM
(`<name>.cattm`) so TMs can be shared across projects and backed up
independently. `ATTACH` the TMs at query time.

### 4.1 Project database

```sql
CREATE TABLE project (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  name          TEXT NOT NULL,
  src_lang      TEXT NOT NULL,          -- BCP-47, e.g. 'en-GB'
  tgt_lang      TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  schema_version INTEGER NOT NULL
);

CREATE TABLE file (
  id            INTEGER PRIMARY KEY,
  rel_path      TEXT NOT NULL UNIQUE,   -- original DOCX name
  original_blob BLOB NOT NULL,          -- untouched source DOCX
  skeleton      TEXT NOT NULL,          -- JSON PartSkeleton[] (core/docx/skeleton.ts) — one per translatable part, each carrying its regions' original XML, needed to reproduce an untouched region byte-for-byte
  part_map      TEXT NOT NULL,          -- JSON string[] of part names present — a denormalised projection of skeleton, not independent data
  imported_at   TEXT NOT NULL
);

CREATE TABLE segment (
  id            INTEGER PRIMARY KEY,
  file_id       INTEGER NOT NULL REFERENCES file(id),
  part          TEXT NOT NULL,          -- 'document' | 'footnotes' | 'header3' …
  ord           INTEGER NOT NULL,       -- document order
  para_key      TEXT NOT NULL,          -- marker id in that part's skeleton
  para_ord      INTEGER NOT NULL,       -- nth segment within paragraph
  source_tokens TEXT NOT NULL,          -- JSON Token[]
  format_table  TEXT NOT NULL,          -- JSON FormatEntry[] — this segment's own table; Token.fmt indexes into it
  target_tokens TEXT,                   -- JSON Token[], NULL when untranslated
  source_hash   TEXT NOT NULL,          -- normalised, see 4.3
  status        TEXT NOT NULL,          -- new|draft|translated|confirmed|locked
  origin        TEXT,                   -- NULL|tm_exact|tm_exact_tagdiff|propagated
  locked        INTEGER NOT NULL DEFAULT 0,
  fallback_copy INTEGER NOT NULL DEFAULT 0, -- in an mc:Fallback: words counted once (§3.6, v10)
  updated_at    TEXT NOT NULL,
  UNIQUE (file_id, ord)
);
CREATE INDEX segment_hash ON segment(source_hash);

CREATE TABLE tm_ref (
  id            INTEGER PRIMARY KEY,
  path          TEXT NOT NULL,          -- path to .cattm
  priority      INTEGER NOT NULL,       -- 1 = consulted first
  is_write_target INTEGER NOT NULL DEFAULT 0,
  enabled       INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX tm_one_write_target
  ON tm_ref(is_write_target) WHERE is_write_target = 1;

CREATE TABLE qa_issue (
  id            INTEGER PRIMARY KEY,
  segment_id    INTEGER NOT NULL REFERENCES segment(id),
  rule          TEXT NOT NULL,
  severity      TEXT NOT NULL,          -- error|warning|info
  message       TEXT NOT NULL,
  dismissed     INTEGER NOT NULL DEFAULT 0,
  run_at        TEXT NOT NULL
);
```

Beyond the tables above: `glossary_ref` (v2), `qa_rule_setting` (v3),
`qa_untranslated_allowlist` (v4) and `audit_event` (v5) — the
append-only, hash-chained history of every change, specified in
`audit-spec.md` §2 and written by the same repository call as the
change it records (backlog #56).

v6 adds no table: `qa_issue_segment`, an index on `qa_issue(segment_id)`
(backlog #28). Every read of a segment's issues — the rerun on each
confirm, the grid's file-wide list — was a scan of the whole table
without it; the file-wide one, a nested loop over the file's segments,
took 0.9 s at 10,800 segments and 2,176 issues, where the index makes it
a lookup per segment.

v7 rebuilds `qa_issue` and `qa_rule_setting` from a frozen rule list
(backlog #64); v8 rebuilds `audit_event` with `segment.split` and
`segment.merged` in its action CHECK (backlog #30a, §7.4).

Multiple TMs with `priority` is what "projects, multiple TMs" buys: on a
tie between two exact hits, lowest `priority` wins. Exactly one TM may be
the write target, enforced by the partial unique index.

**Correction (2026-08-30, backlog #16):** `format_table` moved from
`file` to `segment`, and `skeleton`/`part_map` were tightened to match
what #7/#9 actually built. This table was drafted before the skeleton
and tokenizer existed; once they did, a per-region `{tokens, formats}`
pair (`TokenizedRegion`) turned out to already be the natural,
self-contained shape a segment is tokenized into (`segmentTokens` /
`renumberRegion` give each split-off sentence its *own* renumbered
format table for exactly this reason — see `segmenter.ts`). A single
file-wide format table would have meant inventing a cross-region
id-renumbering and deduplication scheme that nothing else in the
filter does or needs. Free to fix in place — no project database has
ever been written, the same situation as `tm-format-spec.md`'s
`seg_profile` and normalisation-list corrections.

### 4.1a Accounts and storage roots (web service pivot)

The schema above is unchanged: `project.catdb` and `<name>.cattm` are
still one file each, `ATTACH`ed at query time. What changes on a server
is *who may reach which files*.

```sql
-- A separate, tiny database (platform.sqlite), never attached to a
-- project or TM: it is server bookkeeping, not translation data.
CREATE TABLE account (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  storage_root  TEXT NOT NULL UNIQUE,   -- e.g. "u/3f9a2c…" under the volume
  created_at    TEXT NOT NULL
);
```

```sql
-- backlog #27: one row per login, the bearer token stored only as its
-- SHA-256 hash with a 30-day expiry — admin_session's shape
-- (portal-v0-spec.md §7), because it is the same problem, and the
-- hashing is the same code (core/auth/credentials.ts, one definition
-- for both products).
CREATE TABLE account_session (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES account(id),
  token_hash  TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
```

Schema v3 (backlog #57) adds `audit_event`, the same append-only,
hash-chained table every file with a log carries, generated by
`auditEventDdl` (`audit-spec.md` §2, §2.5). It holds logins,
refused logins, logouts, accounts and projects created or deleted,
and downloads. It never holds translation content: a segment edit is
logged in its project's own file.

Every project and TM file lives under its owner's `storage_root`; the
server resolves a path only after checking the authenticated session
against that account (how: §2.5 — the root is `u/<96 random bits>`,
minted by `createAccount`, and every path is built from it and a
validated slug, never from anything a request sent). **v1 ships with exactly one account, created at
deploy time** — this is still a personal tool, reached over the internet
rather than installed. The reason for the table is what it costs to skip:
retrofitting an owner column onto files that were never scoped means a
migration across every existing user's data. Scoping storage from the
first row costs nothing now and means opening registration later is
purely additive — a signup flow and a session-count decision, not a data
migration.

Nothing about `project`, `file`, `segment`, `tm_ref`, or `qa_issue`
changes: they stay scoped to one project file, exactly as designed.

**Tenants (2026-10-23).** Selling to other LSPs makes the owner account a tenant's
admin and adds `tenant` and `tenant_membership` beside `account`
(`planning/tenant-spec.md`; platform schema v8, backlog #204). A tenant takes its
founding admin's `storage_root`, so the paths above are unchanged. Since backlog #205
(schema v9) the server builds every path from the session's tenant, and a project of
another tenant is reached only through a grant, by `?tenant=<tenant id>`.

**Recovery (2026-11-07, issue #364).** A lost password is recovered from the host with
`reset-account-password <email>`, which sets the new password, ends the account's sessions and logs
`account.password_reset`; it is the twin of the portal admin's command and the rules are in
`planning/portal-v0-spec.md` §7a.

### 4.2 TM database — own format

The TM is **not** a loose SQLite schema. It is a specified, versioned,
proprietary format: **`planning/tm-format-spec.md`** is authoritative and
this section is a summary only.

Headline decisions from that spec:

- Single SQLite file, `.ctm`, driven by `better-sqlite3`, identified by
  `application_id = "CATM"` — chosen to be independent of the product
  name, which is not yet decided.
- **Multilingual.** A unit is a language-neutral identity (`tu`) with one
  variant per language (`tuv`), the same shape TMX itself uses. Any pair
  is retrievable, in either direction, from one memory.
- Reduced token model: TM tags are **structural**, carrying a kind hint
  (`b`, `i`, `link`, `ph`…) but never the source document's `w:rPr`.
  A match applies *this* document's formatting, not the 2023 client's.
- `prev_hash` / `next_hash` per variant, populated from the first write,
  enabling context/ICE matching later. Context not recorded at write time
  is unrecoverable — the source document is gone.
- `uuid` + per-variant `rev` + tombstones, so two copies of a memory can
  be merged — including memories covering different language sets.
- `tuv_history`, so a bad batch edit is survivable.
- `tu_attr` key/value metadata, so no new metadata field ever needs a
  schema migration.
- `tuv_vec` reserved for embeddings.
- `normalizer_version` stored in the file (§4.4).

**The project is bilingual; the memory is multilingual.** A project
declares one `src_lang` / `tgt_lang` pair (§4.1) because one job produces
one target language. The memories it attaches may hold many languages and
be shared across projects with different pairs. This keeps the editor and
matcher simple while letting one accumulated memory serve every job.

**TMX is retained permanently**, both directions, as the interchange
format. Losses on export are enumerated in the format spec §8 and are
carried in `x-catm-*` props so our own roundtrip stays lossless.
Multilingual TMX files import whole rather than being flattened to a pair.

### 4.3 Fuzzy-ready without fuzzy

Cheap decisions now that avoid a migration later:

1. `source_plain` / `target_plain` on every TU, though exact matching does
   not read them. Fuzzy and concordance both need them.
2. `tu_fts` (FTS5) exists from day one — free concordance, and the standard
   candidate-retrieval stage in front of an edit-distance scorer.
3. `segment.origin` is a free-text discriminator, not a boolean. Adding
   `tm_fuzzy_85` or `tm_ice` later needs no schema change.
4. `tu_vec` and the context columns exist and are populated or reserved
   before there is any feature reading them.

### 4.4 Normalisation (`source_hash`)

Defined normatively in the format spec §4 as **`normalizer_version = 1`**,
and frozen under that version. Summary: strip tags, NFC, collapse
whitespace, canonicalise typographic variants (curly quotes, dashes, NBSP,
ellipsis), preserve case; SHA-256.

The version number is stored in every `.ctm` file. Changing a rule without
incrementing it would silently invalidate every hash in every existing
memory — which is why the rule list is frozen rather than merely written
down.

---

## 5. Segmentation

SRX-lite. Rules are data, not code, so a language is added by adding a file.

### 5.1 Algorithm

Over the paragraph's plain text (tags ignored for boundary detection, then
mapped back onto tokens):

1. Candidate boundary after `.`, `!`, `?`, `…`, `:`, `;` — plus any run of
   closing quotes/brackets immediately following.
2. Require following whitespace, then a character that can open a sentence.
3. Apply exception rules, in order:
   - **Abbreviation list** per language — no break after `etc.`, `cf.`,
     `Dr.`, `z.B.`, `p. ej.`, `art.`, and so on.
   - **Ordinals** — DE/NL: no break on `1.` `2.` when followed by a
     lowercase word or a month name.
   - **Single initial** — no break after `J.` in `J. Smith`.
   - **Decimal / thousands** — no break inside `3.14`, `1.000`.
   - **Ellipsis** — `...` breaks only when followed by an uppercase word.
   - **Enumerations** — no break after `a)` `1.` at paragraph start.
4. `;` and `:` are candidates but **off by default** for all seven
   languages; they are per-language switches, not hardcoded.

### 5.2 Per language

**EN and ES are curated first and held to a higher bar** — they are the
working pair (§1) and the one that must survive a real job. The other five
ship with reasonable lists and are hardened when a job demands it.

| Lang | Notes |
|---|---|
| **EN** | Baseline. Abbreviations, titles, initials. **Priority.** |
| **ES** | `¿` `¡` open sentences — a boundary may be *followed* by them, which the naive "next char is uppercase" rule gets wrong. **Priority.** |
| FR | Narrow no-break space before `!?;:` and inside guillemets. `:` off. |
| DE | Ordinals are the dominant failure mode. Large abbreviation list. |
| IT | Close to EN; apostrophe elision must not break. |
| PT | Close to ES, without inverted marks. |
| NL | Ordinals like DE; `'s` at word start must not break. |

### 5.3 Re-segmentation

Segmentation is applied once at import and the result is stored. Changing
rules later does **not** silently re-split a file in progress — that would
orphan targets. Re-segmentation is an explicit, per-file action offered
only when the file has no confirmed segments, or after a confirmation that
existing targets will be dropped.

Merge and split of adjacent segments within one paragraph is a manual
editor action (§7) and is v1 scope — no rule set is ever perfect and the
translator needs an escape hatch.

---

## 6. Matching and QA

### 6.1 Exact matching

On pre-translate, for each unlocked segment:

1. Compute `source_hash`.
2. Query each enabled TM in `priority` order; first hit wins.
3. If found:
   - Tag multiset of the TM hit, by `(kind, role)`, equals that of the
     segment's *visible* source tags → insert target as-is,
     `origin = 'tm_exact'`, `status = 'translated'`.
     The hit's tags take the receiving segment's own *visible* tags' ids
     by `(kind, role, order)` (`core/tm/mapping.ts`; a placeholder only
     ever takes a placeholder's id — backlog #29 found a kind-only match
     giving a spell-check marker a run's id, which rendered a `<w:r>`
     with no close). A memory holds no hidden tags (tm-format-spec §3);
     a unit that does — another tool's — is matched against all of the
     source's tags and keeps only the visible. The match's text is made
     XML-legal (`xmlLegalText`) before it is placed.
   - Tag multiset differs → insert the target's **text**, re-tagged by
     position where unambiguous, `origin = 'tm_exact_tagdiff'`,
     `status = 'draft'`, and raise a QA warning. Never silently produce
     tag-invalid targets. **Unless the source has no visible tag**
     (backlog #29): then there is nothing to reapply, the text is the
     whole target, and it is placed as `tm_exact` — a real memory's
     mismatches are mostly hidden ones, a spell-check marker here and
     not there. Either way the stored target gets the source's hidden
     tags (`setSegmentTarget`, §7.2).
4. **Internal propagation**: two segments in the project sharing a
   `source_hash` — when one is confirmed, the other is populated with
   `origin = 'propagated'`, `status = 'draft'`. Never overwrite a
   confirmed segment.

Pre-translate is idempotent and never touches `confirmed` or `locked`
segments, nor the **plural forms of an XLIFF group** (issue #353,
`software-localisation-spec.md` G2): a unit that shares a source text with
another unit of its own `<group>` gets no exact hit, no propagation and no fuzzy
hit, so it keeps the target it arrived with. Which forms those are is
`ambiguousSiblingIds` (`core/src/model/siblings.ts`); a repeat outside a group,
or a form whose source is its own in the group, is pre-translated as before.
They are counted in `skipped`.

### 6.1a Fuzzy matching (backlog #61)

Designed 2026-10-05, built 2026-10-06; the owner confirmed the bands
(they set prices) between the two. It reverses the v1 cut in §1, and
§6.1's exact path is unchanged: fuzzy runs only for a segment the exact
path and propagation left unmatched. Where the build departed from the
design, the point says so.

**1. The scorer is FS-2, and FS-1 stays the research baseline.**
`semantic-matching-spec.md` §2 reserves "FS-2" for exactly this, and says
a new scorer is never a silent change to FS-1. So:

- **Distance.** Word-level Levenshtein over `words()` of the
  normalised plain text (§4.4, case folded for the comparison), the same
  distance FS-1 uses. Character-level costs roughly (chars/words)² more
  per comparison (`db/tm/bench/stats.ts`), which at 1M units is the
  difference between a usable and an unusable retrieval stage.
- **Numbers.** A numeral is compared as a class, not a word: two
  segments that differ only in a number's value score as if equal, minus
  a fixed 2 points per differing numeral. A translator fixes a number in
  a second; pricing it as a replaced word is the usual complaint with
  edit-distance scorers. The `num.*` QA rules (§6.4) already read the
  same numerals.
- **Tags.** Compared as in §6.1, by `(kind, role)`: the segment's visible
  tags against the unit's, and against all of the segment's tags when that
  is closer (`remapTmTokens` makes the same second try, for a unit another
  tool tagged run by run). Each tag on one side only costs 1 point,
  capped at 5. A unit with no kind hint (a Trados export) corresponds to
  nothing, and pays.
- **Case and punctuation.** Not part of the distance, so a pair that
  differs only there scores 99, never 100.
- **The score is an integer, 0–99, rounded down.** 100 is only the
  exact tier, which stays hash-based and case-sensitive (§6.1). Rounding
  down means a score never lands in a better band than it earned.
- **No score for unspaced source languages** (zh/ja/th/lo/km/my/bo):
  the same refusal as `countRegionWords`, for the same reason. A
  character-based scorer for them is its own decision.

FS-1 is not replaced: the bench keeps it, so results measured before and
after stay comparable. The bench gains an FS-2 mode, and the first
journal entry that uses it says so.

**2. Bands and threshold.** The conventional bands, which are what
`RATE_TIERS` already holds provisionally (`vendor-spec.md` decision 9):

| Score | Tier |
| ----- | ---- |
| 95–99 | `fuzzy_95_99` |
| 85–94 | `fuzzy_85_94` |
| 75–84 | `fuzzy_75_84` |
| 50–74 | `fuzzy_50_74` |
| below 50 | `no_match` |

Two thresholds, deliberately separate:

- **Analysis floor: 50.** Below it a unit is a no-match for pricing.
- **Pre-translate threshold: a project setting, default 75** (issue #139,
  built 2026-10-07). `fuzzy_setting` (project schema v12) holds at most one
  row, absence-based like `qa_rule_setting`: no row is 75, so no existing
  project changes, and a row with no threshold is fuzzy off. A run's own
  option (`pretranslate`'s `fuzzyThreshold`, the CLI's `--fuzzy
  <50-99|off>`) wins for that run; without one the project's applies. The
  server has `GET`/`PUT /api/projects/:name/fuzzy-threshold` (`read` /
  `manage`) and the Memories screen a field and an Off box. A change is one
  `project.setting_changed` (key `fuzzy_threshold`), and each run records the
  threshold it used in `project.pretranslate`'s `detail`. Below it a
  match is retrievable in the editor but never written into a segment,
  because a 60% match placed in the target is noise the translator
  deletes. A match that is placed is a `draft`, never `translated`
  (§6.1's tagdiff rule, extended): a fuzzy match is always a proposal.

**3. The `origin` is `tm_fuzzy_<score>`, not `tm_fuzzy_<band>`.** The
card proposed the band; the code already reads the score
(`tierForOrigin` parses `tm_fuzzy_NN` and maps it to a band), and the
score keeps what the band throws away. When `#61`'s bands are revised,
nothing stored needs a migration, only the mapping: the property §4.3
item 3 was designed to give. `KNOWN_ORIGINS` gains the pattern, not 50
literals. A fuzzy match whose tags did not correspond is
`tm_fuzzy_<score>` with a QA warning, as `tm_exact_tagdiff` is, not a
second family of origins.

**4. Analysis reads the memory where there is no origin (issue #138,
built 2026-10-06).** `analyseTierWords` used to read only `origin`, and an
edit clears it (§7.2), so it is right only at the moment of an offer
(`#49b`). That rule stays: a segment with an origin is priced by it. A
segment with **none** is now read from the project's enabled memories
whose file exists: an exact hash is `exact`, else the best FS-2 score at
the 50 floor, independent of the pre-translate threshold, is its band. So
a 60% match pre-translate never placed is `fuzzy_50_74`, and a project
offered before it was pre-translated is priced by what its memories hold,
exact matches included (an unplaced exact hit used to be `no_match`).
Memories are attached for the call and detached after, only those it
attached. The offer's frozen `assignment_analysis` is unchanged in shape.
A semantic match (`semantic-matching-spec.md` §4) stays a no-match here.
It is a retrieval per distinct segment, so it is bulk work: the server
runs it on a worker (`project.analyseTiers`) and an offer awaits it, never
on the request thread.

**5. Retrieval.** `retrieveFuzzy(db, params, { schema? })` in
`db/tm/fuzzy.ts`, the same three-argument shape as `retrievePair`, so an
attached TM works. Within one memory it returns up to 3 matches by score,
then quality, then recency. Across memories, pre-translate takes the
highest score, and on a tie the memory earlier in `priority`: priority
breaks a tie, it never outranks a closer match. Language match goes
through `matchingLangs`, and a test pins `EXPLAIN QUERY PLAN` to the FTS
index, with no `SCAN` of `tuv` (CLAUDE.md gotcha). The scorer is pure and
lives in `core/tm/fuzzy.ts`; the candidate stage is the only part that
touches SQLite. A segment whose source language is unspaced is not
scored.

**6. The shortlist is the open part, and `#61` shipped only an interim
one.** `tm-format-spec.md` §12.5 measured a top-50 FTS shortlist losing
the best edit-distance match 10% of the time at 100k units and a third at
1M. The options (a larger or adaptive shortlist, a length-aware rank,
n-gram terms, embeddings as a second source) are what E-001 (`#59`)
measures, and none of them is chosen here. The contract is the stage's
interface, a segment in and candidate units out, so it can change without
touching the scorer. The interim default is bounded by postings: the
segment's rarest words that fit `POSTING_BUDGET` (20,000), scored on the
best 200 by bm25. **Measured (`tm-format-spec.md` §11.5): 67 ms at p50 and
412 ms at p99 at 1M units, with recall 90% at 100k and 67% at 1M** (the
latter over 6 queries). Latency is acceptable and recall at scale is not
yet; improving it is the shortlist work above, not a change to the scorer.

**7. Out of scope here, on purpose.** Internal fuzzy (repetitions within a
project stay exact, §6.1 item 4), ICE / 101% context matches (§4.2's
context columns exist, no tier reads them), concordance search, and
auto-substitution of numbers and dates (§1).

**8. Done when** (from the card, and met by `#61` except where §4 and §6
say otherwise): a fuzzy match is retrieved, scored,
banded and recorded with its `origin` through the CLI; the golden
transcript shows it (`pnpm test:golden` moves, and its diff is read, not
regenerated); latency and recall at 1M are measured in `tm-format-spec.md`
§11; and `RATE_TIERS` is reconciled with §2's table in the same change.

### 6.1b Concordance search (issue #170)

Decided 2026-10-21. A translator selects or types a word or phrase and sees
every source/target pair in the project's attached memories that contains it.
This is the read-only half of issue #170; a project-wide regex find/replace is
a write across confirmed segments and stays out until the first real job (#37,
#38) says it is needed.

- **Stack: TypeScript.** Louis chose to stay in TypeScript (2026-10-21). The
  query is an FTS5 phrase search over `tuv_fts` (`tm-format-spec.md` §2.6), the
  same index the fuzzy shortlist uses; no profile has shown the language to be a
  bottleneck, and §11 measured the unranked query under 10 ms at p99 up to 5M
  units.
- **What is asked.** The words of the text (`[\p{L}\p{M}\p{N}]+`, so
  punctuation is never FTS syntax) joined into **one phrase**, which the
  tokenizer folds (case, diacritics: `accion` finds `acción`). A phrase, not
  "all of these words": a translator looking up "set up" wants those two words
  together. At most `CONCORDANCE_MAX_WORDS` words and
  `CONCORDANCE_MAX_CHARS` characters; no words is no query, not an error.
- **Either side.** `side: 'source'` matches the project's source language and
  returns the unit's best target variant; `'target'` the reverse. Both are
  region-insensitive (`matchingLangs`). A unit with no variant in the other
  language is skipped, a tombstoned unit never shown.
- **Unranked, newest first.** §11: ranked concordance on a common word scores
  every hit (1.4 s at p99 at 1M). The query orders by `rowid` descending, so a
  limit stops the index walk, and the newest unit comes first. Memories are
  read in `tm_ref` priority order, enabled ones only, up to
  `CONCORDANCE_LIMIT` hits in all; `more` says the cap was reached.
- **Highlighting is `core`'s** (`highlightRanges`): the offsets of each
  occurrence of the phrase in a hit's text, found with the tokenizer's own
  folding, so the page marks exactly what FTS matched and holds no tokenizer.
- **Owner only (`manage`) in this slice.** A concordance returns whole units
  from the owner's memories, and a base memory is often shared across clients;
  the grantee routes were built so a translator sees a project and nothing of
  the owner's other content (`GET /api/projects/:name/resources` returns no
  slug, id or path for that reason). Whether a translator on a grant may search
  the memories is a business call for Louis, not a default; until then the route
  is a 403 to a grantee, as every `manage` route is, and the editor shows no
  control. A hit names its memory by
  position in priority order and by the project's own reference id (§6.1c), never
  by slug or path.
- **The search writes nothing**: no event, no origin, no target. Inserting a hit
  into a target stays a later slice; correcting a unit is §6.1c.

### 6.1c Fixing or retiring a memory unit from the concordance box (issue #151)

Decided 2026-10-21. A bad match is usually found where it is looked up, so each
concordance hit (§6.1b) can have its translation corrected or its unit retired
without leaving the editor. The other half of #151, adding a term from the
editor, is backlog #129. Louis chose TypeScript (2026-10-21): this is a write
path over SQLite, not a compute kernel.

- **Owner only (`manage`), like the search.** A write into the owner's memory is
  the larger reason for that rule: a memory can be shared by many projects and
  clients, so a fix or a retirement reaches all of them.
- **Two operations, no more.** *Edit the translation* of one unit's variant in
  the project's target language, and *retire* the unit. The source side is never
  edited here: the source hash is how a unit is found, and re-keying it is a
  different operation. Deleting for good stays compaction's (`tm-format-spec.md`
  §7), never a request.
- **Edit is text only, and refused on a tagged variant.** The new text replaces
  the variant's tokens with one text token. A variant that holds tags would lose
  them silently, so it is refused (`editable: false` on the hit) and can only be
  retired. Normalisation, hash and `plain` come from `normalizeTokens`, the same
  as `writeBack`; a stored vector of the old `plain` is dropped as there.
- **The old value is kept, always.** `writeBack` historizes only when tags
  differ, because a confirm of the same text is not a loss; a person's correction
  always is one, so the previous tokens go to `tuv_history` at their `rev`, with
  the actor's label as `changed_by`, then `rev` moves on and `quality` rises to at
  least `confirmed` (a human fixed it). An unchanged text is a no-op, not a new
  revision.
- **Retire is a tombstone**, `tu.deleted = 1` with `rev` and `updated_at` moved,
  exactly the §7 tombstone: retrieval, fuzzy and concordance all skip it, a merge
  never resurrects it, and only compaction removes the rows. Who retired it and
  when are two `tu_attr` keys (`x-retired-by`, `x-retired-at`), since a unit has
  no `updated_by` and the memory is where a later reader of it will look.
- **A stale write is refused.** The hit carries the variant's `rev`; a write
  names it, and a different `rev` is a 409, as `editSegmentTarget`'s version
  check is. A memory marked `read_only` is refused.
- **Addressed by `tm_ref` id, never a path.** The write names the project's own
  reference (`tm_ref.id`, an integer in the project file) and a unit, and the
  server resolves the file from the reference, as every memory path is built.
  An id the project does not hold is a 404.
- **Logged in the project, because the memory has no log.** A `.ctm` has no
  `audit_event` (§7), so the project that acted records `tm.unit_edited` and
  `tm.unit_retired`, with the reference id, the unit's uuid and the revisions,
  and never a word of the text (a unit is client content, and a hashed `detail`
  can never be erased). The two files cannot share a transaction: the memory is
  written first and the event after, so a failure between loses the log line and
  never invents one, and for an edit `tuv_history` still names who changed what.
  The project migration widens the action list (`rebuildTable`, backlog #64).

### 6.2 Write-back

Confirming a segment upserts into the write-target TM, keyed on
`source_hash`. Same source with a different target **updates** the TU and
keeps the old one only if the two differ in tags. Undo of a confirm rolls
back the TM write in the same transaction.

### 6.3 TMX

Import: TMX 1.4b. Map `<bpt>`/`<ept>`/`<ph>`/`<it>` onto the token model;
unknown inline elements degrade to `ph`. Warn, do not fail, on language
codes that mismatch the TM's declared pair (`en-US` vs `en-GB` is a match;
`en` vs `fr` is not).

Export: TMX 1.4b with `<bpt>`/`<ept>`/`<ph>`, `creationdate`,
`changedate`, `creationid`. Must round-trip through Trados — that is the
acceptance test, not schema validity.

### 6.4 QA rules

| Rule | Severity | Fires when |
|---|---|---|
| `tag.missing` | error | Source tag id absent from target |
| `tag.extra` | error | Target has a tag id not in source |
| `tag.unbalanced` | error | `open` without `close`, or bad nesting |
| `seg.empty` | error | `status` ≥ translated with empty target |
| `seg.untranslated` | warning | Target identical to source (suppressed when source has no letters, or is on a per-project allow-list) |
| `consistency.target_differs` | warning | Same `source_hash`, different target text across the project |
| `consistency.source_differs` | info | Same target text for different sources |
| `num.missing` | error | A number in source absent from target |
| `num.altered` | warning | Number present but reformatted (`1,000` → `1 000`) — locale-aware per target language |
| `punct.terminal` | warning | Source ends in `.!?` and target does not, or vice versa |
| `punct.brackets` | error | Unbalanced `()[]{}` or quote pairs in target |
| `punct.inverted` | error | ES only: `?` without a matching `¿`, or `!` without `¡` |
| `punct.spacing` | warning | Double space, space before `,.;:`, missing FR narrow no-break space |
| `term.glossary_mismatch` | warning | Target lacks a glossary term's preferred rendering, or uses a forbidden one (`smart-glossary-spec.md` §6.1; silent with no write-target glossary) |

Rules run per segment on confirm, on every target the editor saves —
that segment and every segment whose consistency findings the edit can
move (same source, or a target reading as the old or the new one), in
the write's own transaction (`rerunQaAfterEdit`, via
`editSegmentTarget`, §7.2) — and across the project on demand
(`runQaRulesFor`, the project read once). The text rules (`num.*`, `punct.*`) read a hidden placeholder
as the nothing the reader sees, not as content (`QaCheckContext.formats`):
where it sits in a target is the carrying rule's doing, not the
translator's.

Two rules are load-bearing for **EN→ES** specifically, the working pair:

- `num.altered` must know that `1,000.50` in EN equals `1.000,50` in ES —
  decimal comma and period thousands separator. Get this wrong and it
  fires on every correctly translated number, the translator learns to
  ignore QA, and that is worse than having no QA at all. Same argument for
  FR `1 000,50` and DE `1.000,50`.
- `punct.inverted` has no analogue in the other six languages. Dropping the
  opening `¿` or `¡` is one of the easiest Spanish errors to make and one
  of the easiest to check mechanically.

**How the `num.*` and `punct.*` rows are read (backlog #24, 2026-09-19)** —
each had a false-positive trap the table alone did not settle:

- **A numeral is compared three ways, strictest first, and only the last
  resort is a finding.** *Surface*: the same characters — a number copied
  verbatim is never reported, even where the target locale would write it
  differently (version numbers, codes and dates would drown everything
  else). *Value*: the same number once each side is read under its *own*
  locale's conventions (`core/qa/locale.ts` — `en` `1,000.50`; `fr`
  `1 000,50` with U+0020, U+00A0, U+202F or U+2009 as the group; `de`,
  `es`, `it`, `pt`, `nl` `1.000,50` with spaces also accepted; `es-MX` and
  `es-US` English-style; `de-CH`, `fr-CH`, `it-CH` `1'000.50`). *Digits*:
  the same digit string with every separator removed — present that way
  but not readable as the same value under the target locale is
  `num.altered`. Anything else is `num.missing`, after one non-consuming
  *components* look: a numeral the locale could not read as one number
  (`12.03.2025`, `3.2.1`) is a sequence of digit groups, so `03/12/2025`
  is found inside German `12.03.2025`. There is no `num.extra`.
- **French groups by space, never by point** (CLDR, Imprimerie nationale):
  `1.000` in a `fr` target is `num.altered`. A translator who writes it
  that way has the per-project switch.
- **An unknown language gets a generic format** — whitespace grouping,
  no decimal separator — so the rules compare digits and never vouch for
  a separator convention they do not know.
- **Known, recorded misses**, not special-cased: a number written out in
  words (`3` → `trois`) and a 12-hour to 24-hour time change (`5 p.m.` →
  `17 h`) both read as `num.missing`. One dismissal each; the alternative
  is a lexicon per language, and guessing costs more real findings than
  it saves.
- `punct.terminal` is presence only (`.` `!` `?` `…`), looking past
  closing quotes, brackets and a trailing placeholder; a `?` rendered
  with a `.` is a translation choice. Which quote closes is the
  locale's — German closes `„…“` with U+201C and `»…«` with U+00AB, the
  marks English opens with — so every mark that closes somewhere is
  looked past (the golden test, #26, was the first German sentence to
  end in `.“` and be told it had no full stop).
- `punct.brackets` counts `()` `[]` `{}` `«»` as pairs and `"` and
  `“ ” „` as one parity family each (German `„…“`, Dutch `„…”`, reversed
  guillemets `»…«` all balance), and fires only where the target's
  imbalance differs from the source's — a segment split mid-parenthesis
  or an `a)` list style is not the translator's error. A leading `a)`
  enumerator is ignored outright.
- `punct.inverted` counts *runs* (`¡¿Qué?!`, `¡Hola!!!` balance) and only
  runs in sentence position — a URL's `?` is not a question.
- `punct.spacing` is a profile per *target* locale, never the source's:
  plain `fr` wants a no-break space (U+00A0, U+202F or U+2009) before
  `; : ! ? »` and after `«`; `fr-CA` before `:` and inside guillemets
  only (OQLF); `fr-CH` nothing. Outside French, `,` `.` `;` `:` take no
  space; with no target language known, only `,` and `.` are judged. A
  mark inside a token (`10:30`, `http://`, `?id=`) is not a sentence
  mark. Visible placeholders are opaque characters for every rule here,
  not dropped, so `word<tab>word` is not a double space and `1<tab>000`
  is not one number; a hidden one is read as nothing (above).
- The rules take the project's language pair through
  `QaCheckContext.srcLang`/`tgtLang` (from the `project` row); with no
  pair known, `num.*`, `punct.inverted` and the locale-specific half of
  `punct.spacing` report nothing rather than guess.

Every rule is individually switchable per project, and issues are
dismissible with the dismissal persisted against the segment.

---

## 7. Editor

Keyboard-first, per the locked working style. Not a full UI spec — the
behaviours v1 cannot ship without:

- Two-column grid, source left, target right, virtualised. Status,
  origin, and QA flag in a gutter.
- `Ctrl+Enter` confirm and advance to next unconfirmed.
- `Ctrl+,` insert next unplaced tag; `Ctrl+Shift+,` tag list (bound by
  #29 with the editor itself, §7.2; the other keys here are #30's).
- `Ctrl+Ins` copy source to target.
- `Ctrl+.` use the draft suggestion shown above an empty target, when there is
  one (backlog #138, `translation-engine-spec.md` D33–D36).
- `Ctrl+M` merge with next segment, `Ctrl+Shift+M` split at cursor
  (both within one paragraph only).
- Tags render as compact atomic chips; a "show full tags" toggle reveals
  the underlying formatting.
- QA panel: filter by rule and severity, jump to segment.
- Filter bar: by status, origin, QA state, and plain-text search.
- Progress: segments confirmed / total, words confirmed / total.
- Dark mode, and no layout shift when the QA panel opens.

Autosave on every keystroke, debounced (#31). There is no "save"
action; a crash must never cost more than a few seconds. The audited
write stays at segment boundaries — audit-spec §2.2; the editor saves
when it leaves a segment and on `pagehide` (§7.2) — so keystroke drafts
live outside it, in the browser (§7.2, *Keystroke drafts*), and §2.2
stands unamended.

### 7.1 The segment grid (`@cat-tool/web`, backlog #28)

The first screen of the SPA and the reason it exists: two columns, a
gutter, and nothing re-rendered that is not on screen. Decisions, so
they are not re-derived:

- **A Vite + React SPA, `packages/web`, talking only to `/api/`.** No
  router library, no state library, no component kit: three screens
  (login, project/file picker, grid) are a hash (`#/p/<name>/f/<id>`)
  and a `useState`. Each earns its dependency when a screen needs it.
  In development Vite proxies `/api` to the server on `:3400`; serving
  the built SPA from the server process is #36a's: with `CAT_WEB_DIR`
  set the server serves `/` and `/assets/` from that directory and
  nothing else, and the container image sets it.
- **`@cat-tool/web` imports `core` for types only** — except
  `@cat-tool/core/model`, the token model and tag rules, since #29
  (§7.2). `core`'s index pulls in `node:crypto` (credentials), the DOCX
  filter and the segmenter; none of it belongs in a browser bundle, and
  a runtime import would drag it there. What the grid needs at runtime — a
  status's label, an origin's abbreviation — is a `Record` keyed by
  `core`'s union types, so a status added in `core` fails the web
  typecheck instead of rendering blank.
- **The login and picker are the least that reaches the grid.** Project
  creation, uploads and TM attachment are #32's; the picker lists and
  opens, nothing else. The bearer token lives in `localStorage` — the
  server's session is 30 days, and a token that dies with the tab
  would make that a lie; a 401 from any call clears it and returns to
  login.
- **Virtualised with measured, variable row heights**
  (`@tanstack/react-virtual`). A segment is one line or twelve; a fixed
  row height either clips a long sentence or wastes most of the screen
  on short ones. Rows are estimated from their text length, measured
  once rendered, and only the visible window plus an overscan is in the
  DOM — at 10k segments that is a few dozen rows, not ten thousand.
  The fixture corpus is 2,706 segments across 21 files; 10k is the
  card's bar, and the smoke run measures it against a synthetic file.
- **The gutter is three facts, each from one field.** Status from
  `segment.status` (and `locked`); origin from `segment.origin`, known
  values abbreviated (`tm_exact` → `TM`, `tm_exact_tagdiff` → `TM≠`,
  `propagated` → `⇣`), an unknown one shown verbatim rather than hidden
  — origin is a widened string (§4.3) and a future `tm_fuzzy_85` must
  not render as nothing; QA from the worst *undismissed* severity among
  the segment's issues, with the count. A dismissed issue does not
  colour the gutter — that is what dismissing is for — but is still
  loaded, because #33's panel lists it.
- **Listing a file never reads its blob.** The project route and every
  file-id check use `listFileSummaries`/`getFileSummary` (id, path,
  import time, segment count); `listFiles`/`getFile` decode the
  original DOCX and skeleton and are export's. Measured on the smoke
  run: 749 ms to list a 23-file project before, under 0.1 s after.
- **QA arrives by its own route, not folded into `/segments`.** The
  segments route is `listSegments` as stored; the QA route is one
  `db` call (`listFileQaIssues`), which #33's panel needs anyway. The
  grid fetches both and joins by `segmentId` in the browser.
- **Tags render as read-only chips, numbered by their tag id; invisible
  ones are not rendered** (`FormatEntry.visible`, §3.3). A paired tag is
  two chips, `‹1` and `1›`; a placeholder is one, `⟨2⟩`, titled with what
  it stands for (`describeFormat`), as every chip is. Editing them —
  atomic chips in an editable target, insert-next-tag — is #29's
  (§7.2), which also shows a run of look-alike pairs as one chip pair,
  `‹1–31`, here as there; a row not being edited only shows them, and a
  missing target shows empty, never the source.


**Keyboard and screen-reader structure (issue #193, `planning/accessibility-audit.md`).** The
grid is one `role="table"` named "Segments" that holds the header row and the scrolling rows
(a `rowgroup`), and `aria-rowindex` counts the header as row 1. The scrolling rows are a tab
stop: Enter there opens the first editable segment in view, or the one last left with Escape
(`web/src/grid-entry.ts`), and Escape puts focus back on them, so leaving and returning are
two keys. A status badge is an image with the status as its name, since its glyph says nothing
by itself. With the rows focused and no segment open, the arrow keys, Page Up, Page Down, Home
and End move a row cursor (`moveCursor`), and Enter opens the row it is on; a locked row holds
the cursor and does not open. The cursor's row takes real focus (a row is focusable, never a tab
stop), and the keys are left alone while a segment is open. The list follows the cursor, so there the arrows no longer scroll
it by themselves.

**What is said aloud, and the screen's heading (issue #391, audit §10).** The file's name is
the screen's level-1 heading, as each signed-in screen's title is, and its panels and dialogs
are level 2 under it. The grid holds two regions that are read and not drawn, one polite and
one assertive, in the page from the moment the file opens. A confirmation is what they say
(`web/src/announce.ts`): "Segment 12 confirmed." when the server answers a confirm, with the
count of QA findings it left; "Segment 12 is no longer confirmed." when an edit took a
confirmation away; and, as an alert, any write that failed, with the row's own message. A
save that changes none of that is silent, because one goes each time a segment is left. How
a screen reader renders any of this has not been heard (issue #392).

### 7.2 The target editor (`@cat-tool/web`, backlog #29)

Clicking a target opens it for editing: text and atomic tag chips, one
row at a time, every other row read-only as in §7.1. The card's words —
atomic chips, insert-next-tag, tag list, full-tag toggle, tags never
editable as text, hidden tags carried and never shown — and what four
independent reviews of the first draft found wrong with it, settled as:

**Hidden tags are the server's, by one rule.** A client sends what the
translator placed: text and visible tags. `setSegmentTarget` — the one
write every writer goes through, the editor, pre-translate, propagation
— stores the target with its source's hidden tags carried by
`carryHiddenTags` (`core/model/hidden-tags.ts`), whatever tokens it was
given. So a hidden tag never reaches QA's `tag.missing` as something a
translator must place, and none is lost on export however the target
was made. A target reading exactly as the source's gets the source's
own hidden tags; any other is dressed per container (top level, each
placed visible pair) from the source's content there: the dominant
plain formatting — the hidden run over the most non-space characters,
or none — wraps it; a losing hidden run whose text the translator kept
verbatim, standing apart (a note number raised by hand, a symbol-font
checkbox), wraps that — never a digit of a number (`1` in `1,5` is
not apart); a run that came after all of its container's text, as a
note number does, wraps only an occurrence ending the target's text
there (`2021.1` ends in a note, and a `1` earlier in the sentence is
never it); a wrapper (`w:ins`, `w:moveTo`, `w:sdt`) around all of the
source's text *and every visible tag* wraps all of the target's, unless
the target moves a visible tag into it from outside (either way a link
or a field would land inside a tracked insertion, which OOXML does not
allow); a placeholder before the text, or a range start whose end
follows text, leads; everything else trails, empty. Trailing is only
safe for what shows nothing: a `w:fldSimple` page number, a `w:cr` and
an equation had been hidden by omission from the tokenizer's visible
list, and trailed — "Page 1 of 3" delivered as "Seite von 13" — and a
tracked move's text trailed untranslated. They are visible now (§3.2
lists fields), a move's text walked like an insertion's, and so is
everything else the run and paragraph content models allow that shows
content, but for what stays hidden on purpose: tracked deletions
(§3.5) and floating shapes (`tokenize.ts`). Carried tags sit just
inside the wrapping ones, so a dressed
target begins with opens and ends with closes, and export's fold fuses
neighbouring sentences' runs instead of leaving the space between them
in a bare run. Measured on the corpus: retyping every segment with its
tags in place leaves 45 of 270,571 non-space characters in a font, size
or raise other than the source's (`project/carry.test.ts` pins it).
Deliberately not placed by position: a bookmark over part of a sentence
grows to the whole sentence; a tracked insertion of part of one is
placed empty (its words are no longer knowable in translation).

**Any structurally valid stream renders to valid OOXML** (`renderTokens`).
A dressed target nests what no source does — a bold run tag inside the
hidden run carrying the paragraph's font — and `w:r` inside `w:r` is a
file Word refuses. Content takes the properties of its innermost run tag
(a run tag is a whole `w:rPr`, never a delta), looking no further out
than the nearest `inline` tag (run properties never cross a hyperlink);
run XML is emitted lazily and a paragraph-level element closes the run
first; an empty run pair renders nothing. For tokenizer-shaped streams
the output is byte-identical to before (4,545 corpus streams checked;
the roundtrip gate never renders). Before this, a text-only target
carried onto each of the corpus's 2,602 unlocked segments exported a
run inside a run in 302 of them. The renderer also
refuses a tag in a role its format does not fit and text XML cannot
carry (`xmlIllegalChar`: a vertical tab is how PowerPoint writes a soft
break), and `parseTokens` refuses both — and a `fmt` other than the
tag's own id — at the door. "Valid" means markup Word opens; a field's
begin, separator and end are separate placeholders, and their order is
not something tag structure can check.

**The interactive write is one `db` call** (`editSegmentTarget`), the
route only parsing around it (the CLI rule, §2.4):
- *No visible change, no write.* Same visible target
  (`sameVisibleTarget`: however the text is split, wherever the hidden
  tags sit) → nothing stored: a TM match clicked through keeps its
  origin, a confirmed segment stays confirmed.
- *Status and origin are derived, never sent.* Anything visible →
  `translated`, origin `null` (the translator's own; the audit log's
  previous event keeps what it was — audit-spec decision 4). Nothing
  visible but spaces → `null`, `new`: an untranslated segment again,
  never an empty translation, which export would deliver as a missing
  sentence (`isBlankTarget`, the test confirm uses too).
  Editing a confirmed segment makes it `translated`, to be confirmed
  again before the TM learns it. Accepting a suggestion (a TM hit,
  later an MT draft) will be its own write naming its origin, not this
  one (audit-spec §4).
- *A stale write is refused.* `baseUpdatedAt` is the segment as the page
  last saw it; a write over a newer one — another tab — is a 409 carrying
  the segment as it is; the row is marked not saved, with a note to
  reload the file — never a silent overwrite. Every write of a segment
  moves its version, even within one millisecond (`nextVersion`: now, or
  one past the stored version): a timestamp at that resolution once let
  an import and an edit share a value on a fast CI runner, and a stale
  write then read as current. The
  page keeps one write per segment in flight (`save-queue.ts`), each
  sent with the version the last answer returned. An answer for a write
  a later one has superseded updates the row's version, status and
  issues but not its text, so a slow answer never shows older text the
  translator could then edit on top of; a superseded write's failure is
  not shown. The one exception to the version check is the page going
  away: its write goes at once and cannot wait for the one in flight,
  whose answer would carry the version, so it goes without one and
  replaces any write still waiting. What that risks is overwriting
  another tab's write that landed just before the one in flight; what
  it saves is the last edit, which a refusal on a closing page would
  lose with nobody to see it. The other segments' writes still waiting
  behind one in flight go then too (`SaveQueue.flush`), after the open
  editor's, rather than be lost with the page.
- *A structure export would refuse is refused now* (400), not at
  delivery, where one bad segment would fail the whole file.
- *QA reruns in the same transaction* (`rerunQaAfterEdit`) for the
  segment and every segment whose consistency findings the edit can
  move: those sharing its source (`consistency.target_differs`) and
  those whose target reads as its old or new one
  (`consistency.source_differs`). The answer carries their ids and
  issues, so the gutter follows the edit (the grid takes those of its
  own file's segments; a repetition in another file is that file's
  grid's to show). The project's translated
  segments are read once per pass, not once per segment rerun: that
  was 7 s for one save of a segment with 500 repetitions in a
  10,000-segment project, and is 0.15 s.
- `confirmSegment` refuses a target with nothing visible in it but
  spaces.

**When it saves.** When the editor leaves the segment — blur, Esc, the
row unmounting, and `pagehide` (a `keepalive` request, which unlike a
beacon carries the bearer header; the grid holds the one listener, so
the open editor's write goes before the waiting ones,
`createPageHide`) — and only if the document changed
(ProseMirror document equality, so a split text node is not an edit)
— or if the segment's last write failed, changed or not, so leaving
the row again is the retry. Signing out blurs the editor and waits for
its write before revoking the session. Saving at segment boundaries, never per keystroke, is
audit-spec §2.2's rule; autosave (#31) keeps it, below.

**Keystroke drafts (backlog #31, `drafts.ts`).** Between those writes the
open editor keeps its target in the browser's `localStorage`, 500 ms
after typing pauses (`DRAFT_DELAY_MS`) and at once when it leaves the
segment, until the server answers for that write. A draft is never sent
as it is typed: it is the visible target, the version of the segment
its write would go over (the save queue's), the source's hash, and when
it was written. Decisions, so they are not re-derived:
- *The browser, not the server.* A server-side draft table would be
  translation content changed with no audit event, or §2.2's event
  storm; and what autosave guards against — the tab, the browser or the
  network going — is exactly what a draft already in the browser
  survives. What it does not survive is the machine, which the server's
  last segment-boundary write covers.
- *Recovered once, on the next load of the file, into the one audited
  write* (`recoverDrafts`). A draft over the version still stored is the
  leave-write the page never made: it goes through the save queue like
  any other, so the server derives status and origin, reruns QA and
  audits it. A draft that reads as what is stored is dropped — the
  `pagehide` write landed and nobody was left to hear the answer — and so
  is one typed against another source (a merge, a split, a project made
  again under the same name).
- *A segment saved elsewhere since is never overwritten by a draft* —
  the 409 rule again. Its row is marked not saved, the draft's words in
  the mark, the stored target kept; the draft is then forgotten, so a
  reload shows the segment as it is.
- *Scoped by account and project* (`cat-tool.draft.<account>.<project>.<segment>`;
  the grid reads the account from `/api/me`), so one person's drafts are
  never offered to another signed in on the same browser; a draft older
  than 30 days is pruned unread. Signing out does not clear them: a
  draft still there is an edit whose write failed, the only copy of it.
- *Storage that is absent or throws* (a private window, a full quota)
  is the editor as it was before #31, never an error.

**ProseMirror, not a hand-rolled contentEditable.** The job is one line
of text with atomic inline nodes — exactly ProseMirror's model — and the
hard parts are the browser's: composition (Spanish accents typed with
dead keys on macOS go through it; checked in the smoke run through CDP),
the caret beside a non-editable node, spellcheck replacement, paste,
undo. Its state layer runs in node, so every rule is tested without a
DOM (`target-doc.test.ts`). The cost: the bundle went from 81 to 152 KB
gzipped. The document is `doc(inline*)` with one `tag` atom node;
chips are not selectable (arrows step over one in a press; a selected
chip would hide the caret and be replaced by the next letter).

**What keeps it tag-valid** (`tags.ts`, pure): deleting either chip of a
pair deletes its partner, content kept, with a note saying what went and
that Ctrl+Z (one step) restores it; a stored target that is not valid
is repaired on load and saved as repaired; a pair wraps a selection only
when the selection is balanced; and a pair nests only as a source's do —
formatting holds only text and placeholders and sits in no other
formatting, no link in a link — because a run tag is a whole `w:rPr` and
bold around italic would export as italic alone, silently. Paste from
elsewhere is one line of plain text (breaks and tabs become spaces;
what XML cannot carry, `xmlLegalText`, and DEL are dropped). Paste of
this segment's own copy keeps its chips, so a cut and paste moves a
tag — the EN→ES adjective-after-noun gesture (`pasteOwn`, one undo step): the
selection goes first, and with it any pair it took one chip of, as the
integrity rule would take it; then of the copy's chips, only this
segment's tags, rebuilt from its own format table; only those not
still placed; only whole pairs, and only where they nest as a source's
do (bold pasted into italic, or a link into a link, arrives as its
words). A copy names its project and segment
(`<span data-segment-copy="project/id">`, which also makes ProseMirror
mark every copy as its own, even one that starts with a word), and any
other copy is plain text — another segment's, or segment 12 of another
project: tag ids are per segment, and the same number can be a
different tag. Drop is refused.

**Placing tags.** The palette is the source's visible tags in source
order. `Ctrl+,` places the first unplaced one — with text selected, the
first *pair*, since a selection asks to be wrapped: a pair wraps the
selection or goes in empty with the caret between; a placeholder goes
at the selection's end. `Ctrl+Shift+,` opens the tag list (arrows, Enter,
a tag's number, Esc); choosing a placed tag moves it. Both keys are
literal Ctrl on every platform (Cmd+, is the browser's own settings on a
Mac) and both have a button in the row. Each placement is its own undo
step. A pair left empty when the editor leaves is dropped — it formats
nothing — so it counts as unplaced and QA says so.

**Look-alike pairs are placed as one.** Word splits a run wherever
anything changes, seen or not, and the tokenizer keeps each run's pair
(§3.2's "merged" happens only at render). So a bold phrase can arrive
as many bold pairs side by side: one fixture sentence has 31, the corpus
has such runs in 251 of 2,602 segments, and each pair left unplaced is a
blocking `tag.missing`. Pairs that follow each other directly (only
hidden tags between) and read the same (`describeFormat`) are one
palette entry and one chip pair, numbered `‹1–31`; saved, the first
wraps the text and the rest follow it empty — export renders the text
with the first's properties, and what differed between them is what no
chip ever showed, the same trade the hidden runs make. A target can
also hold a group's pairs apart (a TM match places each by its own
id): then a member the first pair's chip does not carry is a tag of its
own in the bar and the tag list, placed or to place, and moving the
first pair never places a member twice (`tagChoices`, `expandGroups`).
A first pair carrying only some members is saved with exactly those
following it empty, and loads carrying exactly those
(`collapseGroups`), so what the bar showed survives a reload and the
next save; the grid's read-only rows show the same form.

**Full tags** (a grid-wide toggle, remembered per browser): each chip
says what it stands for — `‹1 bold italic`, `link #_Ref4`, `⟨2 footnote⟩`,
`⟨3 field PAGE⟩` — read from the format table's raw XML
(`tag-label.ts`). Both labels are always rendered; a class on the grid
picks one, so toggling re-renders nothing. The editor carries the
target language as `lang` for the browser's spell checker; source cells
carry the source's.

**`@cat-tool/core/model`** is the SPA's one runtime import from `core`:
the token model and tag rules (`token.ts`, `tags.ts`, `hidden-tags.ts`),
so which tags are hidden is one definition in the browser and on the
server. `model/` importing nothing but its own `./` siblings — no other
`core` module, no Node builtin, no package — is now a lint rule, not
just a convention, which is what keeps that entry browser-safe; the
built bundle was checked for `node:crypto` and the DOCX filter.

Measured in a Chromium smoke run against the real server (35 checks):
typing, placing and wrapping, refusal notes, the tag list, save on Esc
with the hidden tags carried and QA rerun, a click-through writing
nothing, pair deletion and its undo, paste from elsewhere, IME
composition, full tags, a 15-pair group placed with one keystroke, a
reload showing what was saved, the caret landing where the click did,
a cut starting on a word moving its tag, another segment's copy — its
tag 1 bold, like this one's — and another project's segment 1 arriving
as words, and `pagehide` saving the open edit through the grid's
listener; the exported DOCX well-formed with no run inside a run.

### 7.3 Confirm, advance and copy source (`@cat-tool/web`, backlog #30)

- **`Ctrl+Enter` confirms, then advances.** The editor first sends any
  change (§7.2), then asks the save queue to confirm; the grid opens the
  next segment that is neither `confirmed` nor `locked` (`nextUnconfirmed`
  — forward only, no wrap: at the end of the file the editor closes) and
  scrolls it into view, without waiting for the answer. `Ctrl+Enter` and
  `Cmd+Enter` both do it. A target with nothing visible in it is not
  confirmed (`isBlankTarget`, as `confirmSegment` refuses it); the editor
  says so and stays.
- **A confirm is the translator's act, and is a request of its own:**
  `POST /api/projects/:name/segments/:id/confirm` with the version the
  editor saw (`baseUpdatedAt`; a stale one is a 409, as for an edit).
  `confirmEditedSegment` (`db/project/confirm-target.ts`) is `confirmSegment`
  — the write-target memory, the audit event, the status — plus that
  version check and a QA rerun, since `seg.empty` and its kin read the
  status. Confirming a confirmed segment writes nothing (`changed:
  false`). A project with no enabled write-target memory refuses with a
  409 naming it (`ConfirmError`); a server-created project has one when
  it was created with one, as the SPA's form does by default (§7.5).
- **The save queue orders it** (`save-queue.ts`): after every write of
  that segment already asked for, on the version the last returned;
  dropped, never sent, if one of those writes fails or another is asked
  for before it goes; not sent on `pagehide`. A confirm approves the text
  as stored, so it can never run ahead of, or past the failure of, the
  write of the text.
- **`Ctrl+Ins` copies the source over the target**, one transaction — so
  `Ctrl+Z` restores the old target — with the source's visible tags as
  chips under the same ids (all placed), hidden tags left to the save
  (`carryHiddenTags`), the caret at the end. The status it leads to is
  the ordinary one: a saved target with anything visible is `translated`,
  no machine origin; it is not a confirm. Both keys have a control in the
  editor's bar (a Mac keyboard has no Insert).
- **Not here:** merge/split (`Ctrl+M`, `Ctrl+Shift+M`) is §7.4 (backlog
  #30a); filter focus is `Ctrl+Shift+F` (§7.7, backlog #34).

Measured in a Chromium smoke run against the real server: type,
`Ctrl+Enter` → segment confirmed and the next one open; `Ctrl+Ins`, then
`Ctrl+Z`; `Ctrl+Enter` on an empty target; and the same in a project with
no write-target memory, where the row carries the refusal and the flow
still advances.

### 7.4 Merge and split (`@cat-tool/db`, `@cat-tool/web`, backlog #30a)

The escape hatch §5.3 promised: `Ctrl+M` merges a segment with the next
one, `Ctrl+Shift+M` splits one at a caret. The pure policy was #14
(`core/segment/edit.ts`); this is the write path it never had.

- **Within one paragraph, never across.** A merge takes the segment and
  the one with the next `para_ord` in the same `(file, part, para_key)`;
  the last segment of a paragraph has no next and is refused. A locked
  segment, either half of a merge included, is refused.
- **What a row does.** A split keeps the row's id on the first half (its
  audit history, its QA rows, its place in the grid) and inserts a new
  row for the second; a merge keeps the first row's id and deletes the
  second's, with its `qa_issue` rows. Later segments of the paragraph
  have their `para_ord`, and of the file their `ord`, moved by one — the
  fold (§3.4) reads `para_ord`, so getting it wrong misorders the
  paragraph on export. Both halves' `source_hash` is recomputed
  (`normalizeTokens`) and their tag ids renumbered from 1, as any segment's
  are (§3.3).
- **The target is never mechanically cut** (`splitEditableSegment`,
  #14): a split leaves the whole target on the first half; the second
  starts empty. A merge joins two targets with a space. Either way the
  result is a `draft` with no `origin` — never `confirmed`, the source it
  was confirmed against is gone — and a segment with no target stays
  `new`. What is *stored* is the translator's part only: visible tags are
  kept by their id where the source still has them, and a tag that belongs
  to the half the target was not kept with is dropped from it; hidden tags
  are carried again from the new source (`carryHiddenTags`, backlog #29),
  as for any write. A pair the split closed and reopened at the seam is
  one pair again after a merge, in the target too: the first target's
  opening and the second's closing stand, the seam's close and open go.
- **A version check, as an edit's** (`baseUpdatedAt`): a stale segment is
  a 409 carrying the current one. Both segments of a merge are checked.
- **Audited, in the same transaction, actor required** (audit-spec §2.2):
  `segment.split` (subject: the row that kept its id;
  `{ new_segment_id, offset, first, second }`) and `segment.merged`
  (subject: the survivor; `{ removed_segment_id, state }`), each halves'
  or the result's state being the ordinary `SegmentStateDetail`, so "what
  did it say" stays one row lookup. The rows of a merge that disappears
  are still in the log under their old id. A new action widens the CHECK:
  project schema v8, `rebuildTable`.
- **QA reruns** for every segment the operation touched, in the same
  transaction, and the answer carries their issues.
- **Export still folds one paragraph.** A merged pair, and a split
  segment, render back into the paragraph's one marker through the same
  fold; a split then a merge returns the original XML, byte for byte
  (tested through the database, on the corpus).
- **Where the caret is.** The source cell is where a break is chosen —
  the target's caret has no place in the source. `Ctrl+Shift+M` splits at
  the caret the translator put in the *source* text (a click; chips count
  for no characters); with none there, the editor says so instead of
  guessing. `Ctrl+M` merges the open segment, or the one whose source
  holds the caret, with the next. Both have a button in the grid's bar,
  for a browser that keeps the chord (the button does not take the caret,
  so a split still finds it there).
  Pending edits of the segments involved are sent, and their answers
  awaited, before the request (the save queue's `whenIdle`), for the same
  reason a confirm is ordered after them (§7.3): the merge reads the
  target *as stored*.
- **The grid re-keys.** The answer lists the segments that now exist in
  place of the ones asked about, and those that are gone; the grid swaps
  them into its list, moves the queue's cached versions, and keeps the
  first half open when it was open.

### 7.5 Projects and memories (`@cat-tool/server`, `@cat-tool/web`, backlog #32)

The screens that make what the grid opens: a project, its documents,
and the memories it consults. Every write is a repository call with
HTTP around it (§2.5); what follows is what had to be decided.

- **A memory is the account's, not a project's.** One `.ctm` per
  memory at `<root>/tms/<slug>.ctm`, beside `projects/`, attached to
  as many projects as use it — the multilingual memory of §4.2, which
  outlives any one job. The slug alphabet is the project's, and is one
  definition (`isSlug`, `core/model/slug.ts`) for the server, which
  builds paths from it, and the SPA, which checks and suggests names.
- **The API speaks slugs, never paths.** `tm_ref.path` stays the
  absolute path the server built (the CLI's convention, which
  `attachTms` reads); a route answers with the slug that path is in the
  account's `tms/` directory, or `null` for a memory attached from
  anywhere else (by the CLI). A path would show the storage root, which
  no response does (§2.5). A deployment that moves the volume (#36)
  moves every stored path with it — recorded here, not solved.
- **A project is born with its write memory, by default.** #30 found
  every server-created project refusing `Ctrl+Enter`, because nothing
  could attach a write target; which memory, then, is the question this
  card had to settle. `POST /api/projects` takes `writeTm`, attached
  first as the write target and created empty if new, all inside the
  creation. The form proposes a new memory named after the project (the
  slug follows the title, the memory the slug, until either is edited)
  and lists the account's memories to pick one instead; emptying it
  creates the project without one, as the API does when it is left out.
  A memory per project is the default rather than the rule because a
  translator's real asset is one memory per client or domain, which
  this lets them choose from the first project on.
- **Priority is an order, not a number.** The screen moves a memory up
  or down; the server takes the whole order (`reorderTmRefs`: every ref
  once, renumbered 1…n) — a partial renumbering could leave two at one
  priority, and §4.1's tie-break would then depend on row order.
- **Every change to the list is in the project's log**
  (`project.setting_changed`, key `tm_refs`, audit-spec §2.4): the whole
  list before and after, in the same transaction as the change, its
  actor the session's. A pre-translate already named the memories it
  read; now so is every attach, move, retarget and detach between runs.
- **Detaching never deletes.** The `.ctm` may serve other projects;
  deleting a memory is not here (nor is deleting a document, nor a
  memory's resumable import): each wants its own decision about what
  depends on it.
- **An import happens in the request.** The upload streams to a file
  under the account's root with a name the server minted (the portal's
  rule: an uploaded filename never becomes a path), is imported into a
  new memory, and is deleted after. The cap is 2 GiB, against a
  document's 100 MB. An import that fails leaves no memory, unlike the
  CLI, which keeps an interrupted TMX import's units for `resume`:
  resuming across requests, and an import that outlasts one, are
  backlog #16a's (off-thread bulk operations). The memory records the
  client's filename as its import's source, not the minted one
  (`importTmxFile`'s `sourceName`).
- **Documents go up one request each**, in the order chosen, a failure
  naming its file without stopping the rest.
- **Pre-translate is the whole project**, from the project screen, and
  its counts are the answer; the grid shows the result when opened.

### 7.6 The QA panel (`@cat-tool/server`, `@cat-tool/web`, backlog #33)

The file's findings, under the grid: filter by severity and rule, jump
to the segment, dismiss. What it settled:

- **A finding is named by its segment and its rule, never its row id.**
  One rule fires at most once per segment (§6.4, backlog #22), so the
  pair names one finding; and it is what a dismissal is already kept
  against (`replaceQaIssues`). The id is not even stable across a
  rerun: QA replaces a segment's rows wholesale, and SQLite gives a
  freed row id to the next insert, so an id the page held can name a
  *different* finding of the same segment once a save has rerun QA —
  a dismissal sent by id would set aside something the translator
  never saw. The route is `…/segments/:id/qa-issues/:rule`.
- **Dismissing is a decision, so it is logged; carrying it is not.**
  `qa.dismissed` and `qa.reinstated` (audit-spec §2.4), subject the
  segment, detail `{ rule }`, in the same transaction as the write, the
  actor the session's — a dismissed error is one that no longer blocks
  export (`isBlocking`), and who decided that is the question an audit
  asks. A rerun that finds the rule again and keeps the dismissal
  records nothing: no one decided anything then.
- **A dismissal can be undone.** "Show dismissed" lists them, struck
  through, with *Reinstate* — a misclick otherwise lasts until the rule
  stops firing.
- **A dismissal waits for the segment's writes already asked for**
  (`queue.whenIdle`). Each save answers with the segment's findings as
  its rerun left them; one landing after the dismissal's answer would
  show the finding undismissed again, though the server kept it.
- **Docked under the grid at a fixed height.** Opening it shortens the
  grid's window and moves no column and no row (§7's "no layout shift";
  the smoke run measures both), where a side panel would rewrap every
  row and re-measure the virtualised heights. Its open state is a
  per-browser preference, as "show full tags" is.
- **A jump opens the segment**, as a click on its target would; a
  locked one is scrolled to and not opened. A filter's count is what
  choosing it lists: severities count within the chosen rule, rules
  within the chosen severities, and a rule with nothing to list is not
  offered (unless it is the one chosen — the list never silently widens
  under the translator).
- **No new key.** §7 names none for the panel, and its controls are
  ordinary buttons in the tab order; a shortcut can come with #34's
  filter-focus key, when there is a set to fit it into.

### 7.7 Filters and progress (`@cat-tool/core`, `@cat-tool/db`, `@cat-tool/web`, backlog #34)

A filter bar over the grid and a progress line in its header. What it
settled:

- **Four filters, all at once**: text (case-insensitive, in the source
  or the target), status (any of the five; a segment locked by the
  filter reads as `locked`, as in the gutter), origin, and QA state
  (any, with findings, with errors, none — by the gutter's mark, so a
  segment whose findings are all dismissed is clean). Logic in
  `web/filter.ts`, tested in node.
- **Origin is offered from the file, not from a list.** Origin is an
  open string (§4.3): the choices are the values the file holds, each
  with its count, `No origin` for none, a known one by its gutter title
  and an unknown one (`tm_fuzzy_85`) verbatim.
- **The open segment stays on screen whatever the filter says.** An edit
  can take a segment out of its filter (a `new` one, typed into); pulling
  the row from under the caret would unmount the editor mid-word.
- **Confirm-and-advance stays within the filter**: the next segment
  still to do *among those shown*, so "New only" is a queue to work
  through. A QA-panel jump to a segment the filter hides clears the
  filter first.
- **`Ctrl+Shift+F` focuses the text filter** — §7's "filter focus".
  Literal Ctrl on every platform, as the editor's keys; `Ctrl+F` stays
  the browser's find. Escape leaves the box (and Chromium clears a
  search box on it, which is the platform's convention).
- **The bar is always there**, so filtering never moves the grid.
- **Progress is "confirmed / to translate"**, for segments and words.
  A locked segment is in neither: it is never translated (§3.5). A text
  box's `mc:Fallback` copy is a segment to confirm, because it is
  rendered too, but its words are its twin's (`segmentWords`, §3.6). A
  source language that does not space its words shows no word count
  (`hasSpacedWords`), never a wrong one. Counted in the browser from the
  segments it already holds, with `core/model`'s functions, so it moves
  as segments are confirmed and cannot differ from the portal's
  estimate or vendor pay; `primarySubtag` moved into `model/lang.ts`
  for that, re-exported from `segment/rules.ts`, still one definition.

### 7.8 Find and replace across the project (`@cat-tool/core`, `@cat-tool/db`, `@cat-tool/server`, `@cat-tool/web`, backlog #148b; issue #170)

Decided 2026-10-22. The write half of issue #170 (the read half is the
concordance box, §6.1b). Louis lifted the card's "not before the first real
job" gate and chose TypeScript over Rust/Wasm (2026-10-22). What it settled:

- **It replaces in the target, through `editSegmentTarget`.** A bulk SQL
  update would skip everything that makes an edit mean something (§7.2): hidden
  tags carried, status and origin derived, a stale write refused, QA rerun. So
  each replaced segment is written exactly as if the translator had typed it,
  which means a confirmed segment becomes `translated` and is confirmed again
  before the memory hears of it; a locked one is never touched. The search
  reads the target only. Searching the source for a lookup is the concordance's.
- **Text, not tags.** The pattern is matched against the visible target with
  hidden tags removed and adjacent text joined, so a hidden bookmark inside a
  phrase does not hide it. A match is found inside runs of text only: one that
  would cross a visible tag (`<b>` inside the phrase) is not found, and no
  replacement can break a tag pair. That limit is shown, not hidden.
- **Literal by default, regular expression on request.** Literal is a plain
  text search whose replacement is taken verbatim (`$` is a dollar). A regular
  expression is JavaScript's, with the `u` flag, and its replacement uses
  JavaScript's `$1`, `$&` and `$$`. Case is ignored unless "match case" is set.
  A pattern that matches the empty string (`a*`, `^`) is refused, since it
  would insert the replacement between every pair of characters. At most
  `FIND_MAX_PATTERN_CHARS` for a pattern, `REPLACE_MAX_CHARS` for a replacement.
- **A pattern can hang a thread, so it runs on one, with a time limit.** A
  regular expression with nested quantifiers can take exponential time, which
  no amount of validation rules out and which would stop every other request if
  run on the server's thread. The scan and the apply are bulk jobs
  (`tm-format-spec.md` §1.1, `project.replace`): off the request thread, polled
  and cancellable, and **terminated** at `REPLACE_TIME_LIMIT_MS` (the apply gets the longer
  `REPLACE_APPLY_TIME_LIMIT_MS`, since it also writes, and is reached by a pattern that was
  never previewed), reported as "the
  pattern took too long, simplify it". Rust's linear-time regex would remove the
  hang at the price of lookahead, backreferences and a Rust build; it was not
  taken, and there is no measurement that says a limit is not enough.
- **Preview, then apply, and apply is exactly the preview.** The scan returns
  each segment it would change, with the text before and after, and writes
  nothing. Apply names the segments the owner kept (ticked) and the `updatedAt`
  each had in the preview; a segment that changed since is **skipped and
  reported**, never overwritten, so what was applied is what was seen.
  Hard cap `REPLACE_MAX_SEGMENTS` segments a run, with the cap said on the
  preview.
- **All or nothing.** An apply is one transaction: a terminated or failed run
  leaves the project as it was, and a cancel is the runner's terminate plus
  SQLite's rollback (`db/jobs/run.ts`). A stale, locked or unchanged segment is
  skipped and counted, not an error that aborts the rest.
- **One batch in the log.** A run is one `project.replaced` event with the mode
  (literal or regular expression, case) and the counts, and every segment it
  writes is a `segment.target_set` child of it (§2.3 of the audit spec), as a
  pre-translate run is. **The pattern and the replacement are not in it**: they
  are the owner's own words and may carry a client's, and a hashed detail could
  not be erased.
- **Owner only (`manage`).** A project-wide rewrite is not a translator's to
  run on a grant; the segment-by-segment edit is theirs already.

---

### 7.9 Reference files in the Resources panel (`@cat-tool/core`, `@cat-tool/db`, `@cat-tool/server`, `@cat-tool/web`; issue #203)

Decided 2026-10-22. An owner attaches reference files (a PDF style guide, a
screenshot, a client brief) to a project, and whoever works on it opens them from
the Resources panel (§7.5, backlog #114, #124) without leaving the editor. Louis
chose TypeScript over Rust/Wasm: this is storage and a download, with no kernel.

- **Stored in the project's own database, as rows.** `reference_file` (project
  schema v20): `id`, the original `name`, an optional `label`, `media_type`,
  `size`, `sha256`, `data` (BLOB), `added_at`. A project is already one file that
  holds its documents' bytes (`file.original_blob`), so a reference file travels
  with it, is deleted with it, and can only be looked up *in* it: a download route
  names a project and an id, and the id means nothing in another project's
  database, so "scoped to the project, never by file id alone" holds by
  construction. No path exists to take from a request. A listing never reads
  `data` (§4.1's lesson from #28).
- **The type is read from the bytes, never from the upload.** `sniffReferenceType`
  (`core/src/project/reference.ts`) accepts a PDF, PNG, JPEG, GIF or WebP by its
  signature and refuses everything else, so the stored `media_type` is one of five
  fixed values and is what the download answers with. HTML and SVG are not
  accepted: the file is served from the application's own origin, and a type that
  can run script there is a stored XSS. The download carries
  `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`.
- **Limits.** `REFERENCE_MAX_BYTES` (10 MiB) a file and `REFERENCE_MAX_FILES` (20) a
  project, both refused with a 413/409 naming the limit. The name is its last path
  segment with control characters removed and at most 120 characters, kept for the
  owner only.
- **What a translator sees.** The owner sees each file by its name. Someone on a grant
  sees a **label the owner chose for them** (at most 80 characters, say "Style
  guide") or, when there is none, `Reference 1 (PDF)` by position: **the original
  file name never leaves the owner's view**, because it may name the client, the
  same reason memories are shown by position (§7.5). The type and size are shown.
- **Routes.** `GET /api/projects/:name/reference-files` (`read`: owner rows with
  names, grantee rows without), `GET .../reference-files/:id/content` (`read`),
  `POST .../reference-files` (`manage`, one multipart file, optional `label`),
  `DELETE .../reference-files/:id` (`manage`). The editor sends a bearer token in a
  header, which a link or an `<iframe>` cannot, so the page fetches the bytes and
  opens them from a `blob:` URL.
- **Audited, in the same transaction, actor required** (audit-spec §2.2):
  `reference.added` and `reference.removed`, subject the row, with `size` and
  `sha256` and **never the name or the label** (a client's name in a hashed field
  cannot be erased). A new action widens the CHECK: project schema v20,
  `rebuildTable`. A download is not audited here: the file is content the owner chose
  to give whoever works on the project, not content leaving the system.
- **Not built:** previewing inline in the panel (it opens in a new tab), renaming,
  replacing a file in place (remove and add), the style guide itself (#148),
  office documents and text files, and a limit on the project's total.

### 7.10 What a large file costs (`@cat-tool/core`, `scripts/bench-project.mjs`; issue #180)

Measured 2026-11-07, on one machine, with `pnpm bench:project --sizes 10000,100000,150000 --http`
(synthetic short sentences, 5% repeats, half translated; the script says what it is). The
card asked for a ceiling "measured at 100k+, not just 10k" and for QA that can run in batch.
Louis chose TypeScript over Rust/Wasm for it; the measurement answered why that was right: the
one thing that was slow was an algorithm, not the language.

| Segments (XLIFF) | 10,000 | 100,000 | 150,000 |
|---|---|---|---|
| Import (read the file and store it) | 0.2 s | 1.3 s | 2.0 s |
| Segment list the grid loads (API) | 0.06 s, 4.6 MB | 0.8 s, 46 MB | 1.4 s, 69 MB |
| One edit, with its QA rerun (API) | 0.02 s | 0.17 s | 0.27 s |
| The file's QA list (API) | 0.01 s | 0.16 s | 0.26 s |
| Full QA sweep, all segments (repository) | 0.6 s | 6.0 s | 9.3 s |
| Download, translated file (API) | 0.09 s | 1.0 s | 1.5 s |

A DOCX of 100,000 paragraphs is the same to within a fifth (import 2.2 s, an edit 0.17 s,
download 1.1 s). **The tested ceiling is 150,000 segments** through the API, the figure the card
quotes for Phrase's web editor (a public claim, not checked here); nothing in the server broke below it, and the upload cap
(100 MB) is far above a 150,000-unit XLIFF (20 MB). **The browser is not measured**: the grid is
virtualised (§7.1), but it holds the whole 69 MB list in memory and the page was not driven at
that size, so the editor's own ceiling is not claimed.

- **What was slow, and is fixed: the XLIFF download.** It rebuilt the whole document string once per
  edit, so its cost was edits times file size: 4.8 s at 10,000 segments and 16 s for 20,000 units
  (about 8 minutes extrapolated to 100,000). It now joins the original and its edits in one pass
  (`exportXliffFile`), 1.0 s at 100,000, and a test with 20,000 units fails if the cost comes back.
  The DOCX and PPTX fold was already linear.
- **What grows with the file, and is not a problem yet.** Every edit and confirm reads the project's
  translated segments once to find the segments whose `consistency.*` findings it can move
  (`readTranslated`), so an edit costs about 1.4 ms per 1,000 segments: 0.13 s at 100,000, which a
  translator does not feel. A full QA sweep is 60 µs a segment, run by `cat-tool qa` and not on a
  request thread (no route sweeps a project). If either becomes a problem, the lever is an index on
  the target's text so an edit reads its neighbours instead of the project, not the language.
- **QA that can be turned off per confirm is built, and off by default** (issue #361; Louis took
  the card and chose TypeScript, 2026-11-09). The measurement above says it is not what makes a
  large file slow, so no project changes: `qa_mode_setting` (project schema v23) is absence-based,
  no row is live QA. A deferred project reruns no QA on an edit or a restructure and counts the
  edit instead (`unswept_edits`), so its findings read as **stale**. Three rules keep that from
  shipping a blocking issue, because `isBlocking` stays the one definition of "must not ship":
  1. **A gate refuses stale findings, never sweeps.** Review (`countBlockingQa`) throws
     `QaStaleError` (a 409 with `qaStale: true`) rather than count rows no sweep has checked; the
     CLI's `qa` takes its exit status from its own fresh run, so it needs no gate. Export has no
     QA gate today (only review does) and none was added.
  2. **A sweep is a job** (`project.qaSweep`, `POST /api/projects/:name/qa/sweep`, one per
     account at a time), never the request thread: 6 s at 100,000 segments. It reads the sibling
     index once and checks 1,000 segments per transaction, so an edit made meanwhile waits for a
     batch, not the sweep.
  3. **The count, not a flag.** A sweep clears the edits it saw when it started (`clearQaUnswept`)
     and no later one, so an edit that lands during a sweep leaves the project stale and the job's
     result says `current: false`.
  Going live again is refused while stale (live QA would trust unswept rows), and a mode change
  is one `project.setting_changed` with key `qa_mode`. The owner switches the mode (`manage`);
  the sweep is the owner's too (a job belongs to a tenant's staff, so a translator on a grant can neither own nor poll one) and only a deferred project sweeps: a live project's edits rerun QA themselves, and a sweep's one-time snapshot of the siblings could overwrite what an edit made between two batches. Verified in Chromium: live shows a finding at once;
  deferred shows none after an edit and says the findings are out of date; going live is refused;
  Run QA finishes and the finding appears; then live is allowed.
- **Not measured:** a real client's file, the browser, a segment with thousands of repeats (the
  per-edit rerun also reruns each repeat), and memories and glossaries of production size
  (`pnpm bench:tm` covers memories).

### 7.11 The reading view (`@cat-tool/web`; issue #172, slice 1)

The grid shows a file a sentence at a time; a translator checking flow, or a reviewer reading the
result, wants it as running text. The reading view is a panel below the grid (the toolbar's
"Reading view", or the command palette) that shows the file paragraph by paragraph, each
sentence in its target where it has one and in its source, greyed, where it does not.

- **A reading view, not a layout** (Louis, 2026-11-26, over a third-party DOCX renderer and a
  Rust/Wasm one). It draws what the segments carry and nothing else: document order, paragraphs
  (`paraKey`), parts (a header, a footnote part, a slide, a sheet, each titled once a file has more
  than one), and the inline formats a tag's kind names: bold, italic, underline, strike,
  superscript, subscript, a link (drawn, never followed), a line break and a tab. No page, font,
  heading style, table, image or list number, and a paragraph that holds no segment is not shown.
  The screen says so in its first line. A wrong preview is worse than none, so nothing here
  imitates a layout it cannot know.
- **Built from the grid's own segments, in the browser** (`web/src/reading-view.ts`, pure and tested
  in node; `ReadingView.tsx` renders it). No route and no server work: it shows exactly what the grid
  holds, a draft as much as a confirmed target, and follows an edit as soon as the grid has it.
  Hidden tags are left out as everywhere in the editor (`withoutHiddenTags`), and a text box's
  fallback copy (`fallbackCopy`) is shown once.
- **Sentences are joined as the export joins them.** In a paragraph with a target in it, a space goes
  between two sentences where neither brings whitespace (`mergeSegments`' rule, which `foldSegments`
  runs with a `' '` separator; the browser cannot import `core/segment`, so the rule is restated in
  `reading-view.ts` and tested there). A paragraph with no target is the original's text, as the
  export splices it, with nothing added.
- **A sentence opens its segment.** A click, or Enter on the focused sentence, calls the QA panel's
  jump: the grid scrolls to it and opens it, clearing a filter that hid it.
- **Each sentence carries its language** (`lang`, the source's while it is untranslated), so a screen
  reader and the browser's hyphenation read it right.
- **Source beside** (slice 2, 2026-11-26): a switch in the view's first line puts the source in a
  column to the left, each paragraph and its translation on one row so they start level. The source
  column is the source as the segments hold it, with its own formats and spacing and nothing added.
  Pointing at a sentence (or focusing it) marks it and its counterpart on the other side; either
  side's sentence opens its segment. A paragraph whose targets are all empty is shown here for its
  source, and left out of the one-column view, which would have nothing to draw. Not kept between
  visits, like the view.
- **Not built:** any layout fidelity (headings, tables, images), a view of a whole project across
  files. A revision mark per segment is §7.12.

### 7.12 The revision step (`@cat-tool/core`, `@cat-tool/db`, `@cat-tool/server`, `@cat-tool/web`; issue #171, slice 1)

A second person reads a confirmed segment against its source and marks it revised, or changes it
first. Revision is ISO 17100's word for this step (`GLOSSARY.md`), kept apart from an assignment's
`reviewed` state, which is a PM's sign-off on a whole job. Louis decided on 2026-12-20: TypeScript,
and this step alone. The bilingual export (#448, §7.13) and error scoring (#449, §7.14) were cards of their own,
and so was a reviser on a grant (#447, below). What it is:

- **A revision mark is a segment's version, never a status.** `segment_revision` (project v27) holds
  at most one row per segment: the segment's `updated_at` when it was marked, and when. A segment is
  revised when that version is still the segment's, it is `confirmed`, and it is not locked
  (`isRevised`, `core/model/revision.ts`, the one definition the server and the SPA both ask). So any
  later write (an edit, a re-confirm, a split or merge) makes the mark lapse by itself; nothing clears
  it, and no status is added to `SEGMENT_STATUSES`, which the export, the memory, QA and the vendor's
  progress all read.
- **Only a confirmed segment is marked.** A reviser who changes a segment edits and confirms it the
  ordinary way, then marks it: the edit is a `segment.target_set` and the confirm a
  `segment.confirmed`, both under the reviser's name, so the trace of what changed and who changed
  it is the project's log, as for any edit. Marking writes `segment.revised` (detail: the version)
  and taking a mark back `segment.revision_withdrawn` (no detail), in the same transaction as the row.
  A stale version is a 409, as for a confirm; marking a revised segment, or unmarking one that is
  not, writes nothing.
- **Who may mark: the tenant's staff on its own projects, and a reviser on a grant.** `revise` is a
  project action (`PROJECT_ACTIONS`); `assigned_translator` does not hold it, so the person who
  translated a job through a grant cannot revise it. The `reviser` scope holds `read`, `edit` and
  `revise` (issue #447, below). Nothing checks that the reviser is not the person who confirmed: a
  solo translator's tenant has one person, and four eyes is the tenant's process to run, not the
  tool's to enforce.
- **A reviser on a grant (issue #447).** A vendor engaged to revise someone else's translation is
  given the `reviser` scope on one project by its staff (`work`), from the project page: a plain
  grant, as Louis chose on 2026-12-22, with no offer, no pay and nothing in the vendor record (a
  paid revision job would be a card of its own). `PUT` and `DELETE
  /api/projects/:name/revisers/:accountId` give and withdraw it and `GET .../revisers` lists it, all
  `manage`, so never through a grant; each change is the `authorization.granted` / `.revoked` event
  every grant writes (platform v19 widens the scope's CHECK, no new action). The vendor must be on
  the tenant's roster (else the same 404 as an unknown one), and **the project's translator is
  refused** (a 409): anyone with a job on the project they did not decline, from an open offer to
  a reviewed job (`translatesProject`, `db/vendor/revisers.ts`). One account holds one scope on a
  project and **a grant never replaces one scope by the other** (`grantProjectAuthorization` refuses
  it), so the accept route refuses the project's reviser a job on it (a 409 telling them to have
  the grant withdrawn first), and the reconcile skips such a pair, naming why, rather than swap the
  scope. The vendor's feed lists the projects they revise (`revising`, read from the grants, not
  the roster index), the project detail says whether the session may revise (`canRevise`), and the
  editor offers the key and the commands from it.
- **Routes:** `POST` and `DELETE /api/projects/:name/segments/:id/revision` (`revise`), with the
  version the page saw. The segment list returns the marks beside the segments (`revisions`: segment
  id and version), so the page applies `isRevised` itself and an edit drops the badge at once.
- **The grid:** a revised segment's badge is a double tick named "Revised". `Ctrl+Shift+Enter` (a
  binding, `revise`, under §7.2's rules) marks the open segment, after sending its text, or the row
  under the cursor, and moves to the next confirmed segment not yet revised (`nextUnrevised`). The
  palette marks, unmarks and finds the next one; the filter bar can show revised segments or the
  confirmed ones still to revise; the progress line counts segments revised. A refusal (not
  confirmed, stale) is said on the page and in the alert region, and a mark given or taken back in
  the status region. A translator on a grant sees the badges and gets neither the key nor the
  commands; a reviser on a grant gets both.
- **Nothing gates on it.** Export, delivery and the assignment's `reviewed` state (`vendor-spec.md`
  §4) do not ask for marks; making one a gate is a decision for later.
- **Not built:** a paid revision job (an assignment kind with its own pay tier). The bilingual
  revision table (#448) is §7.13, and error categories and their score (#449) §7.14. Nothing here
  makes a tenant ISO 17100 conformant; it records that a second reading happened and who did it.

### 7.13 The bilingual revision table (`@cat-tool/core`, `@cat-tool/db`, `@cat-tool/server`, `@cat-tool/web`; issue #448)

For a reviser who reads outside the editor: one file's segments as a Word table. Louis chose
it on 2026-12-21, in TypeScript; the card fixes it as an export only.

- **What it holds:** a heading (the file's name and language pair), a line on the tag markers,
  then one row per segment with its number, source, target, status, whether it is revised now
  (`isRevised`, §7.12) and an empty Notes column for the reviser. Rows are numbered as the grid
  numbers them, by position in the file, fallback copies included, so a reviser's "segment 12"
  is the editor's. The source and target cells carry their language (`w:lang`) for Word's
  spelling check.
- **Tags:** a tag the translator places is a marker numbered by its tag id, as the editor's chips
  are: `{1}` opens, `{/1}` closes, `{1/}` stands alone. A hidden tag is never shown
  (`withoutHiddenTags`). Text that already holds such a marker is not told apart from one; a
  table is read, never parsed back.
- **The package is written from nothing**, the three parts Word needs (`revisionTableDocx`,
  `core/project/revision-table.ts`), never from a template file. `pnpm test:ooxml` holds it to no
  validator finding at all, over a table of every DOCX fixture.
- **Who and what is logged:** `GET /api/projects/:name/files/:fileId/revision-table`, `manage`, so
  only the tenant's staff, never a grant: it holds the whole text. It is logged as an export is,
  `project.exported` in the project with `revisionTable: true` beside the digest
  (`exportRevisionTable`, `db/project/export.ts`) and `file.downloaded` on the platform. The
  project page offers it beside each file.
- **Not built:** reading a reviser's changes back in (a table is not a round trip: a merge needs
  the segment ids, a stale-version rule and a decision on who the edit's actor is), and an XLIFF
  form (an XLIFF file already exports as XLIFF).

### 7.14 Revision errors and their score (`@cat-tool/core`, `@cat-tool/db`, `@cat-tool/vendor-core`, `@cat-tool/server`, `@cat-tool/web`; issue #449)

A reviser says not only that a segment was read (§7.12) but what was wrong with it: an error of a
category and a severity, with an optional note. At the PM's sign-off the job's errors are counted
into the vendor's record, where they are read as counts and as one weighted score. Louis decided on
2026-12-23: TypeScript, and counts plus a weighted score. The idea of an error typology with
severities and a penalty per thousand words is MQM's and ISO 5060's (kind A in `prior-art.md`, an
idea only); **neither text has been read here**, so the categories, their wording and the default
weights are Tessera's own, and nothing may call this MQM or ISO 5060 conformant.

- **Six categories and three severities, in our words** (`core/model/revision-error.ts`, the one
  definition): `accuracy` (the target says something the source does not), `terminology`,
  `language` (grammar, spelling, punctuation), `style`, `locale` (a date, number or format wrong for
  the target locale) and `markup` (a tag or formatting lost or broken); `minor`, `major`, `critical`.
  Each list is a frozen literal in its migration, tied to the constant by `db/check-lists.test.ts`.
- **An error is a row beside the segment, never a status of it.** `revision_error` (project v28):
  the segment, the category, the severity, a note of at most 500 characters, the segment's version
  the reviser read, and when. It outlives later edits (what was read is what was wrong); a merge
  that removes its segment removes it (a cascade). Withdrawing deletes the row, and the id is
  `AUTOINCREMENT`, so a withdrawn id is never given to a new error and a stale withdrawal deletes
  nothing. Recording writes
  `segment.error_recorded` (detail: the error's id, category, severity and version) and withdrawing
  `segment.error_withdrawn` (id, category, severity), in the row's transaction; **the note is never
  in the audit detail**, since it can quote the client's text. A locked segment is refused (a 409).
- **Who may record: whoever may revise** (the `revise` action, §7.12), so the project's translator
  on a grant cannot. Whoever reads the project sees the errors, notes included, in the editor.
- **Frozen at sign-off, into the roster.** `reviewAssignment` counts the project's errors recorded
  after the job's first delivery and up to the sign-off, by category and severity, and writes them in
  its own transaction to `assignment_revision_count` and `assignment_revision_error` (`.ctv` v16,
  immutable by trigger). A job signed off with nothing recorded has a count row and no error rows: it
  is in the sample with no error. A job never signed off, or signed off before v16, has no count row
  and is **outside the sample, never clean**. The window is a project's, not a file's or a person's:
  two jobs on one project in the same window would each count the other's errors; one job per
  project is the case today.
- **The score is points per 1,000 words, read under the tenant's current weights, never stored.**
  Points are each error weighed by its severity (`errorPoints`), the words are the frozen analysis of
  the jobs in the sample (`revisionWords`), and the score is `points × 1000 / words` (`errorScore`),
  null with no words. `scoreRecord` (`vendor-core/src/record.ts`) adds the points, the score and
  whether it meets the pass mark to every record the server sends (overall, by pair, by specialty and
  in eligibility), so the screen never computes it. Nothing sorts, filters or excludes a vendor by it.
- **The weights and the pass mark are the tenant's setting** (`error_scoring_setting`, `.ctv` v16,
  absence-based): no row is the defaults, minor 1, major 5, critical 10, and no pass mark. Those
  defaults are Tessera's choice, from no standard. A weight is a whole number from 0 to 100 and they
  never decrease with severity; a pass mark is a number from 0 to 1,000, read as "at most this many
  points per 1,000 words" (`errorScoringProblem`). Setting them is `scoring`, a tenant action an
  admin alone holds, logged as `vendor.error_scoring_changed` with the values before and after; any
  staff member reads them, and a vendor reads the defaults.
- **Routes:** `POST /api/projects/:name/segments/:id/errors` and `DELETE
  /api/projects/:name/revision-errors/:id` (`revise`); the segment list returns the file's errors
  (`revisionErrors`); `GET` and `PUT /api/error-scoring`; `GET /api/vendors` sends the scoring beside
  the records.
- **The screens:** the editor's "Revision errors" panel lists the file's errors by segment, each a
  jump, and for whoever may revise records one on the segment in hand (the open one, else the row
  under the cursor) and withdraws one. The Vendors screen prints the revision line after the other
  counts: the errors by severity, the words and the jobs, then the points and the score, and the pass
  mark only when one is set; an admin sets the weights there.
- **Not built:** errors in the bilingual revision table (§7.13), a severity or category per tenant,
  a reviser's own record, and any gate on the score. A score is one reviser's reading of one job: the
  screen says so beside it.

### 7.15 Segment holds (`@cat-tool/core`, `@cat-tool/server`, `@cat-tool/web`; issue #173)

Two people can already share a project (staff and a vendor on a grant), and until now a clash was
caught, not prevented: the version check (`baseUpdatedAt`, §7.2) refuses the second of two writes
over one version, after the second person has typed. A **hold** prevents it: the segment open in one
person's editor does not open in another's, and a write to it from anyone else is refused. Louis
decided on 2027-01-01: TypeScript; the hold refuses the second person's open and write (not merely a
warning); and who holds a segment is shown to the project's tenant's own staff only, while someone on
a grant is told "someone else", so a vendor learns no staff address from it.

- **A hold is a warning made firm, never an access rule.** It does not replace the version check,
  which still guards every write; it is not needed to write (a page going away sends its last write
  after its editor has closed), and only another account's hold refuses one. It refuses by account,
  so one person in two tabs is never refused by themselves, but it is kept per tab (each grid sends
  its own random `tab` id with a claim and a release): one tab leaving a segment never frees it
  under another tab of the same person, and the hold lasts while any of them renews it.
- **In the server's memory only** (`SegmentHolds`, `core/model/hold.ts`, the one definition; one
  registry per process in `server/src/holds.ts`), like a glossary session: nothing is stored or
  audited, and a restart forgets every hold, losing nothing the version check does not still catch.
  The registry is keyed by the project's tenant and slug. The holder's label is the account's
  address, held in memory and never logged.
- **Timings:** a hold lasts 60 s unrenewed (`HOLD_TTL_MS`), so a closed tab frees its segment within a
  minute; the editor renews the open one every 20 s (`HOLD_RENEW_MS`) and asks which rows are held
  every 10 s (`HOLD_POLL_MS`). Polling, not a socket: no new dependency, and ten seconds is soon
  enough to see a colleague arrive.
- **Routes:** `GET /api/projects/:name/holds` (`read`: each held segment, whether it is the caller's,
  and `by`, the holder's address for staff, else null); `PUT /api/projects/:name/holds/:segmentId`
  (`edit`, body `{ tab }`: take or renew; a 409 `{ error, heldBy }` when another has it) and `DELETE` (`edit`:
  release one's own; `{ released }`). The target write, confirm, draft acceptance, split and merge
  each ask `heldRefusal` first and answer the same 409; a merge asks for both of its segments
  (`nextInParagraph`, `db/project/restructure.ts`).
- **The editor** (`web/src/Grid.tsx`, `holds.ts`): opening a segment claims it; a refusal closes the
  editor and says whose it is. A row held by someone else shows "In use by ..." and does not open.
  Leaving a segment releases it only once every write of it has landed (`whenIdle`), so no one can
  open it between the last keystroke and its save; a grid left for another file or screen with a
  segment open releases it the same way.
- **Not covered:** the bulk writes (pre-translate, find-and-replace's apply, a draft run) do not ask
  for holds; they are `manage` jobs, and the version check and the replace preview's skip of a changed
  segment are what guard them. A revision mark, a revision error and a QA dismissal write no target
  and do not ask either. No screen shows where in the file others are beyond the held rows.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Tag roundtrip corrupts client DOCX | Skeleton preservation (§3.1) means untouched content is byte-identical. Corpus test: N real DOCX files, import → export with no edits → assert semantic XML equality. This gate exists before any UI work. |
| Segmentation wrong on real files | Rules are data; merge/split is a first-class editor action, not a v2 feature. |
| Exact-only matching feels thin in daily use | Accepted, and revisit after the first real job. FTS index (§4.3) means concordance is days, not weeks. |
| ES number QA false positives | Locale-aware `num.altered` from the start. A noisy QA panel is worse than none. |
| Multilingual schema costs more than it returns | Only EN and ES are exercised in v1. The cost is a self-join at retrieval; the schema is otherwise no harder than bilingual, and it removes the one migration that would have been genuinely painful later. |
| Solo scope creep into commercial features | Definition of done (§1) is a single real delivered job. |

---

## 9. Decisions taken

All blocking questions from the first draft are now resolved:

| Question | Decision |
|---|---|
| Stack | **Electron** — lock confirmed (§2.2). Tauri prototype parked. |
| TM driver | **better-sqlite3** (TM format spec §1.1) |
| TM shape | **Multilingual** — one memory, any pair (TM format spec §2) |
| First pair | **EN → ES** |
| Review step | **None** — direct delivery. Bilingual export stays out of v1. |
| TM scale | **Under 100k units** — no chunked import needed |
| Format magic | **`CATM`** (`0x4341544D`) — product-name-independent |

Remaining, non-blocking:

1. **Permanent file extension** — `.ctm` is working-name-derived. Free to
   change at product naming, unlike the magic number.
2. **Language variant granularity** — are `es-ES` and `es-419` one
   language or two? Current model: distinct BCP-47 codes with
   region-insensitive fallback at retrieval.
