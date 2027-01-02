<!-- claude-shared:begin (managed by claude-shared sync; do not edit) -->

@.claude/shared/UNIVERSAL.md
@.claude/shared/CODING.md

<!-- claude-shared:end -->

# Working in this repo

An AI-native CAT tool and translation-business platform, built outward
from a headless engine. Full context lives in `planning/`; this file is
the fast-orientation layer — conventions and gotchas that aren't obvious
from the code alone. (`AGENTS.md` is a one-paragraph pointer to this
file, for tools that specifically look for that name — not a second
copy. Add new agent-facing guidance here, never there.)

Continuous mode: true

**Read first, in this order:** `planning/v1-backlog.md` (what's been
built and what it taught) and the repo's open GitHub issues (what's
next — one per open backlog entry, labelled by epic and size), then the
specific spec section for whatever you're about to touch
(`v1-spec.md`, `tm-format-spec.md`, `segmentation-spec.md`,
`ai-platform-vision.md`, `smart-glossary-spec.md`,
`software-localisation-spec.md` for the keyed-strings scenario,
`chat-connector-spec.md` for Tessera used from a chat assistant). Don't start
implementing a backlog item without reading its spec section — several
early mistakes here came from coding against an assumption the spec had
already settled differently.

Before filing an `Idea:` issue from competitor research, read
`planning/competitive-research.md` (the method, what the first sweep
found, and which issue each idea became), so nothing is filed twice.

## Shared rules

How to work with Louis is shared across all his repos and lives once, in
the private `louisbaudry/claude-shared`.
A sync copies the rules into `.claude/shared/` and imports them at the top
of this file (the managed block above), so every session loads them
without fetching anything. Never edit those copies here; change the rules
in `shared/` of `claude-shared`.

Continuous mode (trial started 2026-10-01; see the shared
rules' _Continuous mode_ section). Take cards one after another:
merge each PR yourself once the full gate passes, CI is green and nothing
in it needs Louis, then take the next. Stop and ask Louis only in the
cases the shared rules list. Any other question becomes an issue, not a
stop. A card session whose PR is merged, with nothing unpushed, no open
PR, no running job and no pending question, may archive itself without
asking.

Louis's private profile (`ai_profile.md`) is loaded alongside it when a
session can reach it. This file adds only what is specific to tessera
and never contradicts the shared rules: a rule here that does is a bug
in this file, so fix it or flag it to Louis rather than follow it.

## This repository is public

Everything pushed here is readable by anyone, so the shared
_Public repositories_ rules apply in full: **no personal data and no
client data, ever, in any form**, fixtures and "just a snippet"
included.

The rules here are how this is kept, not exceptions to it: a real
document becomes a fixture only through
`scripts/synthesize-fixtures.py` (see _Fixture corpus_ below — a hand
scrub has leaked before); a real memory contributes numbers only,
under opaque ids (`research/`, `pnpm bench:tm --sdltm`).

## Prior art and third-party code

`planning/prior-art.md` (issue #259) is the register and the rules. Before
anything from outside enters the repo or the build, read that file: **its
license is read at a pinned commit and recorded first.** An idea is cited,
copied code, data and assets follow their source's license and are listed in
`THIRD-PARTY-NOTICES.md`, and a copyleft source cannot be combined with
Tessera's code. `pnpm licenses:check` (run inside `pnpm test`) fails on a
production dependency outside the allowlist in `scripts/license-policy.mjs`;
an exception is a named entry there with its reason, never a looser list.
Tessera itself is Apache-2.0 (`LICENSE`, `NOTICE`; decided 2026-10-19,
issue #261), so a GPL or AGPL source cannot be combined with it; the
copyright holder in `NOTICE` is "The Tessera authors" (Louis's decision,
2026-10-19), so no personal or company name goes in the repo.

## ISO and other standards

`planning/standards-register.md` (2026-11-02) maps each ISO standard that
applies to a CAT and translation-business tool to what Tessera does and the
card for each gap. Keep true:

- **A process standard certifies a tenant, never Tessera.** ISO 17100 and
  ISO 18587 are audited against an LSP; Tessera lets a tenant run that process
  and prove it ran. No text, UI or website says Tessera is "ISO compliant" or
  "ISO certified".
- **No card claims conformance to a standard nobody has read.** The ISO texts
  are sold per copy and none has been read here yet; a card cites the clauses
  it meets once the text is in hand, never a summary.
- **Cite, never quote** (register §5). A standard is copyrighted and this repo
  is public: a clause is cited by number and edition, restated in our words in
  the clause map, and tied to its spec and a test. A row counts only once someone
  holding the text has reviewed the paraphrase.

## Code comments

Code comments rule synced: 2026-10-11

How this repo applies the shared "Code comments" rule
(`.claude/shared/CODING.md`). The codebase already follows it (all but a
handful of the non-test source files open with a doc block), so this
records the convention rather than asking for a rewrite:

- Exported functions, types and modules in `packages/*/src` carry a
  JSDoc/TSDoc block saying what they do, their parameters, what they
  return and what they throw. A module opens with a block naming its job
  and the spec section or backlog entry it implements
  (`core/tm/fuzzy.ts` is the model).
- Inline comments say why — a constraint, a trade-off, a trap — not what.
  The long comments that cite an incident, a spec section or a backlog
  number are the model.
- A change to behavior changes its comment in the same commit.
- Invisible or lookalike Unicode in a comment follows the escape rule
  under _Gotchas_ below, as it does in code.

## Versions and milestones

The roadmap's rings are **versions**, and each version is a GitHub
**milestone** named `v<n> · <name>` (decided 2026-10-15, table in
`planning/ai-platform-vision.md` §3): v1 = Ring 0 (the CAT tool), v1.5 =
Ring 0.5 (AI drafts), v2 = Ring 1 (Language Provider tools), v3 = Ring 2
(client-facing), v4 = Ring 3 (invoicing and payments), v5 = Ring 4
(website localisation). The version is the ring plus one. When you take or
file a card, set its milestone to the version of the work it advances;
status still lives on the card, never in the docs. Write the version in new
text (`v2 (Ring 1)` where the ring helps); existing "Ring N" text is not
wrong and is not swept.

## Tenants

Tessera is to be sold to other Language Service Providers, so a **tenant** is
one customer LSP (`planning/tenant-spec.md`, Epic 14, whose slices are all built). `tenant` and `tenant_membership` (platform schema
v8, backlog #204) own what an owner account used to (backlog #205, schema v9): the
storage root, the `.ctv` roster, client engine consent, project grants, roster
membership, invitations and jobs. Where older text below says "owner" it means
the tenant (or the staff member acting for it); where it says `?owner=<account id>`
it is now `?tenant=<tenant id>`. Keep true:

- **Every owner account is staff of exactly one tenant, from creation.**
  `createAccount` founds a tenant in the same transaction (its first admin), or with
  `joinTenant` joins an existing one in a role; a vendor does neither. A tenant
  takes its founding admin's `storage_root` (spec D4). Provision with `create-tenant`,
  name it with `rename-tenant`, give it an address with `set-tenant-slug`.
- **A tenant is reached at `<slug>.<CAT_BASE_DOMAIN>`, and the host pins the request, never names it**
  (backlog #209, spec D14). `req.hostTenant` is set by an `onRequest` hook; a host that is no tenant's is a
  fixed 404, and unset `CAT_BASE_DOMAIN` means no host check at all. The gate refuses a session whose
  account is not staff of, or on the roster of, the host's tenant (a 401), login there fails as a wrong
  password, a link for another tenant is the one 404, and `?tenant=` naming another is a stranger's 404
  even through a grant. **A new route that reads across tenants (a vendor's roster list) goes through
  `rosterTenantsFor`, never `listRosterTenants` directly.** A slug is a public name set once
  (`setTenantSlug`), never in an audit detail; a vendor who already has an account joins a second tenant
  with `POST /api/invitations/join-signin`, since they hold no session on its host yet.
- **Two roles, one table** (backlog #206, spec D5). `tenantRoleAllows(role, action)` in
  `core/auth` over `work`, `staff`, `consent`, `webhooks`, `audit`, `margins`: an admin may all, a pm only `work`. A
  server route gets its tenant from `tenantFor(req, action)`, never `ownTenant` plus a hand-written
  role test: null for a vendor, a 403 `{ error }` for a pm. **A tenant keeps an admin**: two
  triggers refuse removing or demoting the last one. Staff join by `staff_invitation`, a table
  of its own (tenant and role frozen at invitation, read from the row at acceptance, never from the
  request), through `/api/staff-invitations/open|accept`, not the vendor routes. Removing staff
  ends their sessions in the same transaction. The SPA learns the role from `/api/me`'s `staffRole`
  and uses it only to hide what the server would refuse (`#/staff`, the webhooks panel).
- **A new server route needs an entry in `server/src/isolation.test.ts`** (backlog #207, spec §6):
  the test lists the app's routes through `buildApp`'s `onRoute` and fails on one it has no entry
  for. A `/api/projects/:name/...` route is probed automatically (B's project against a missing
  one, plain and with `?tenant=`); any other is `public`, `list`, `own` or an `object` pair. An
  object probe's control must itself be a 404, so give it a body that gets past validation.
- **A vendor is never tenant staff** (spec D3), refused by a trigger in the schema.
- **A tenant's name is data, never repo content** (spec D12): this repo is public.
  No real company or person name in a test, fixture, doc, issue or commit; tests use
  invented names, and no audit detail carries a name.
- **The tenant comes from the session, never the request** (spec D6): `req.membership`,
  set by the gate beside `req.account`; `sessionTenant(req)` for a write (a 403, in the
  app's `{ error }` shape, for an account with none), `ownTenant(req)` for a read. The one
  thing a request names is another tenant's id, `?tenant=`, and that opens a project only
  through a grant. **A tenantless session (a vendor) gets what its empty storage root always
  gave it** on a read or a list (an empty list, or the 404 of a missing object) and a 403 only
  where it would create something; don't turn a vendor's 404 into a 403 on an owner-only route.
- **A tenant's id is not its founder's account id**, and no code or test may rely on the two
  being equal: they differ the moment a vendor sits between two owners. A test that makes
  accounts makes a vendor first (`server/src/tenant.fixture.ts`, `tenantOf`).
- **A project is named `t<tenant id>/<slug>` in a log** (`projectSubjectId`). Events written
  before backlog #205 carry `<owner account id>/<slug>` and `owner_id` in an
  `invitation.accepted` detail: a log is never rewritten, and the `t` prefix is what keeps the
  two from being mistaken.
- A grant or a roster row for staff of the same tenant is refused by a trigger
  (`project_authorization_not_staff`, `roster_membership_not_staff`), as a vendor on staff is
  (D3): the schema, not a route, holds each.

## Single sign-on (slices 1 to 3 built)

`planning/sso-spec.md` (Epic 15, backlog #214 to #216 built): Microsoft 365 and Google
sign-in. Slice 1 signs in an account that exists, by `server/src/sso.ts`; slice 2 accepts staff and vendor
invitations by a provider, adds the Account screen and a tenant's policy (§2a); slice 3 signs the portal's
client contacts in (§2b). Keep true:

- **SSO signs in someone who exists and creates no one** (D1). A sign-in is matched on the provider's
  `(provider, issuer, sub)` through `account_identity` (`db/platform/identities.ts`), never on an email, and
  no email, subject or claim is stored beyond that row or put in an audit detail. The request asks for
  the scope `openid` alone. Microsoft's own docs say never to authorize on its `email` claim.
- **A session exists only on its own tenant's host.** Every provider callback goes to one neutral host,
  `auth.<CAT_BASE_DOMAIN>`, which serves that one route and a fixed 404 for everything else, mints a
  one-minute hand-off code and **no session**; the tenant's host redeems it (D4,
  `db/platform/sso-attempts.ts`). A code is spent by any failed try: wrong host, purpose, account or
  browser. The browser secret (`web/src/sso.ts`) is what stops a login CSRF; don't drop it.
- **Every failure is one answer** (`sign-in failed`, 401); the log tells them apart
  (`auth.sso_login_failed`, a reason and nothing from the provider). The provider hosts are fixed in
  code (`SSO_ENDPOINTS`) and `sso-http.ts` follows no redirect and puts no body, code or secret in an
  error. A new provider is one entry there, one literal in a migration, and a label in `web/src/sso.ts`.
- **An account with no password stores `NO_PASSWORD_HASH`**, never an empty or random hash; the login
  route asks `hasPassword`, and `unlinkIdentity` refuses to remove the last way into one.
- **An invitation accepted by a provider compares no address** (D3.1, §2a): the link is the proof, the
  account gets `NO_PASSWORD_HASH`, and the account, its link and the invitation's use are one transaction.
  The invitation page keeps what it was doing (`PendingSso`, `web/src/sso.ts`) for the return trip; a login
  keeps nothing.
- **A tenant's policy never shuts anyone out** (`db/platform/sso-policy.ts`, D7): staff only, never a vendor; a
  password is refused only to staff holding a link that meets the locks; requiring SSO is refused unless the
  acting admin holds one; a staff invitation outside the lock is refused before the account exists. A lock
  check fails closed (a Google token with no `hd` meets no Google lock). Every staff sign-in by a provider
  asks `staffIdentityAllowed`.
- **A client keeps the private link** and gains client contacts in the tenant's own portal file (D6, §2b).
  **The portal signs its contacts in through its own callback** (Louis 2026-11-03), never the CAT server's,
  which reads `platform.sqlite` and must never read a portal file: the gateway answers that host with the
  callback alone and hands it to the tenant its state names (`<registry number>.<random>`). A contact is
  linked by a **one-time sign-in link** the admin copies, never by an address (`db/portal/contact-sso.ts`);
  `requireClient` accepts the private link while `client.link_enabled` holds or an enabled contact's
  session, and the link can be turned off only once a contact can sign in.
- **The outbound half of SSO is one package, `@cat-tool/sso-http`**: the code exchange, the key fetch,
  the cached token verifier (`createTokenVerifier`), the reading of the provider variables and of a callback
  origin, and the fake provider for tests (`@cat-tool/sso-http/testing`). Neither server keeps a copy.

## The working rhythm

1. **Spec before code.** A design decision (a new data model, a new file
   format detail, a product-scope change) gets written into the relevant
   `planning/*.md` file before or alongside the implementation, not after.
   `segmentation-spec.md` and `ai-platform-vision.md` were both written
   this way — reasoning kept on the record, not just the conclusion.
2. **One card, one branch, one PR.** Take a single issue from the board,
   branch for it, and end with a PR whose body says `Closes #NN` — on
   merge that closes the issue and moves its card, so the board stays
   true with no bookkeeping. Run the full gate before calling it done:
   `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`,
   `pnpm test`, `pnpm test:gate` if anything under
   `packages/core/src/docx` changed, `pnpm test:ooxml` if anything under
   `packages/core/src/docx`, `core/model`, `core/project` or `db/project`
   changed (it needs the .NET 8 SDK), and `pnpm test:golden` if anything
   under `packages/cli`, `core/model`, `core/qa`, `core/project`,
   `core/tm`, `db/project`, `db/tm` or `fixtures/golden` changed (its
   transcript is what those deliver, so a change there is a diff to
   read, not a red run to regenerate away). Rewrite the backlog entry as
   _record_ in the same change — strike the title through, say where the
   code lives, keep what it taught (a bug caught, a design choice made),
   and drop the issue link. Its **status** is the issue's job, never the
   file's; `v1-backlog.md`'s own header states the two heading forms.
3. **Merge your own ready PR (`Continuous mode: true`, above); branch from
   `main`** — both shared rules. The branch one was learned here: `main` quietly
   stopped being trunk once already — a PR reading "closed unmerged"
   while its code was live, and `main` a whole epic behind the real
   backlog until someone went looking.
4. **One session at a time on one area.** Every session writes its
   record into `planning/v1-backlog.md`, which makes that file a single
   point of contention by design. Two sessions on the same epic conflict
   there, in entries neither was editing on purpose. Phased work across
   several sessions runs one phase at a time, each branched from `main`
   (`planning/multi-session-workflow.md`).
5. **After each merge, judge whether the public GitHub website is worth
   updating with the new developments.** Don't stop to ask: if it is, add
   the merge to the single open "website update" issue (create it if none
   is open). Publishing the site update itself is outward-facing, so that
   is a stop-and-ask.
6. **Before building any new feature, discuss with Louis whether it is
   worth doing in Rust / WebAssembly.** Louis's standing instruction
   (2026-10-11): the default stack is TypeScript, but the question is
   asked every time, not assumed away. Ask it with `AskUserQuestion`
   (options plus a recommendation, per the shared rules) before the
   first line of the feature, and say what each option costs. The usual
   options: stay in TypeScript; a Rust/Wasm module for one pure hot
   kernel behind the same `core` function signature; or a Rust/Wasm
   component (e.g. a sandboxed plugin). Weigh it with evidence, not
   fashion: has a profile or `pnpm bench:tm` shown the language, not a
   query shape or a missing index, to be the bottleneck (every slowdown
   found so far was the latter)? Would the Wasm module stay headless and
   be checked by the existing gate and golden tests? Record the decision,
   including "stay in TypeScript", in the feature's spec section or
   backlog entry. This is a discussion with Louis, so it is a stop in
   `Continuous mode: true`; bug fixes and edits to existing code that add
   no new feature do not need it.

## Non-negotiable invariants

- **Skeletons are built by slicing the original XML string, never by
  re-serializing a parsed tree.** A serializer drops namespaces only
  referenced via `mc:Ignorable`, silently breaking documents that use
  them. This is why the roundtrip gate can require byte-identical output.
- **A PPTX is the DOCX filter with DrawingML text, not a second filter**
  (issue #169, `v1-spec.md` §3.9). What differs is data: the paragraph and text
  element names (`SkeletonDialect`), the text node a run is written with
  (`RenderDialect`) and how a part is named (`OoxmlFormat`,
  `project/ooxml-format.ts`), so segmenting, hashing, the hidden-tag rule and
  the fold are written once. Slides are read in **play order** (`p:sldIdLst`),
  then notes; masters, layouts, charts and SmartArt are not extracted. The
  gate (`pptx/roundtrip.gate.test.ts`) is as load-bearing as the DOCX one.
  `fixtures/pptx/` has one LibreOffice-written deck and one built by
  `scripts/make-pptx-fixture.py`: **no file PowerPoint wrote has been read.**
- **An XLSX's paragraphs are its strings, and only the parts that hold strings are rewritten**
  (issue #169, `v1-spec.md` §3.10). The regions are the shared strings (`si`) and inline strings
  (`is`); a sheet with no inline string is read for its order and never touched, and a string's index
  never moves. Segments follow the reader (tab order from the workbook, row by row, a string where a
  cell first shows it: `xlsxSegments`), never the shared strings' own order. **A table's header and
  totals cells are locked** (`tableLockedRanges`): the table part repeats their text, and translating
  them needs the table and every structured reference rewritten, which is not built; don't unlock them
  without that. A cell's line break is a character and becomes a visible `br` tag (`LINE_BREAK_OPEN`,
  `core/model/token.ts`); a string renders as one `t` or as runs, never both (`xlsx/render.ts`); a
  phonetic guide is dropped from a translated string. A workbook written with a namespace prefix is
  refused by name. The gate (`xlsx/roundtrip.gate.test.ts`) is as load-bearing as the other two.
  `fixtures/xlsx/` has one LibreOffice-written workbook and one built by
  `scripts/make-xlsx-fixture.py`: **no file Excel wrote has been read, and no export opened in Excel.**
- **A file's name picks its filter in one place** (`assembleNamed`, `core/project/assemble.ts`, for the
  sentence-segmented formats; `assembleXliff` for XLIFF), and its kind picks its export in one
  (`exportFileBytes`). A new format is an `OoxmlFormat` and a case in each, never a ternary in the CLI
  or the server.
- **An XLIFF 2.x file is edited as a string and found again by position**
  (issue #169, `v1-spec.md` §3.8). Its segments are the file's own
  `<segment>`s, never re-segmented; `para_key` is the unit's ordinal and
  `para_ord` the segment's index, so no id is trusted and no skeleton stored.
  Export slices the original by offsets from `core/src/xliff/scan.ts` and skips
  a segment whose target is the one the file arrived with, so a zero-edit
  export is byte-identical. Merge and split are refused on it. A target that
  arrives is never `confirmed`. `file.kind` (`FILE_KINDS`) picks the filter,
  `exportFileBytes` dispatches on it, and the column has no CHECK on purpose
  (`file` is referenced, so a CHECK would make every new kind a rebuild with
  foreign keys off). The fixtures in
  `fixtures/xliff/` are hand-written: no real tool's XLIFF has been read.
- **An XLIFF export writes `final` for a confirmed segment only when asked** (issue #358,
  `XliffExportOptions.reviewedState`, `?reviewed=1`, `--reviewed-state`). Off by default, so a
  zero-edit export stays the original bytes; it never lowers an arrived `final` or `reviewed`;
  `project.exported` records it only for an XLIFF export that applied it. `final` means a person
  confirmed the segment in Tessera, not that a vendor review passed.
- **A translated export is validated differentially, never against an
  absolute bar** (issue #265, `v1-spec.md` §3.7, `pnpm test:ooxml`). The Open
  XML SDK validator (`scripts/ooxml-validate`, a CI-only .NET tool) must find
  nothing in an export that it did not already find in the original, because
  four fixtures are invalid in their original form and the gate requires us to
  keep them so. Don't "fix" a fixture to reach zero findings, and don't loosen
  the comparison key (`id`, part, description; never the XPath, which shifts).
- **The roundtrip gate (`pnpm test:gate`) is load-bearing.** Zero-edit
  DOCX import → export must reproduce every part byte-for-byte across the
  real-world corpus in `fixtures/docx/`. If a change breaks it, the change
  is wrong, not the gate.
- **`.ctm` (and every other SQLite file this product writes) goes through
  the shared migration runner** (`packages/db/src/migrate.ts`), not a
  bespoke migration path. It already implements the format-version guard,
  the pre-migration backup, and the integrity check — extend it, don't
  duplicate it.
- **`@cat-tool/core` stays headless:** no Electron, no DOM, no HTTP.
  Every filter, segmenter, matcher, and QA rule must be provable from a
  test with no UI or server in the loop. This is also what made the
  desktop-to-web-service pivot cost nothing — `core` never knew which
  shell was calling it, and it still shouldn't.
- **Compare binary payloads by digest (SHA-256), never `toEqual()`.** Deep
  equality on a multi-megabyte `Uint8Array` is slow enough to matter
  across a whole fixture corpus.
- **`TextDecoder` needs `{ ignoreBOM: true, fatal: true }`** wherever DOCX
  XML is decoded — the defaults silently strip a leading BOM and turn
  malformed UTF-8 into replacement characters instead of an error.
- **A TM match applies the _receiving_ document's formatting, never the
  origin document's.** `TmToken` deliberately carries no format payload,
  only a `kind` hint (`core/tm/mapping.ts`) — a bold span from a 2023
  client file must render with today's document's bold, not a run
  property carried over from wherever the memory entry came from.
- **Hidden tags are never a writer's to place.** Every stored target
  gets its source's hidden tags from `carryHiddenTags`
  (`core/model/hidden-tags.ts`), applied in `setSegmentTarget` — the one
  write the editor, pre-translate and propagation all go through
  (backlog #29). A client sends what the translator placed, nothing
  more. `renderTokens` renders any structurally valid stream to valid
  OOXML (a run tag nested in one: innermost wins), so no writer shapes
  nesting for the renderer either. What it refuses is a tag in a role
  its format doesn't fit and text XML cannot carry (`xmlIllegalChar`),
  which is why `placeMatch` makes a match's text legal first
  (`xmlLegalText`). Before #29, pre-translate's
  tag-diff fallback stored text with no hidden tags at all, and exports
  lost fonts, bookmarks and drawings, flagged only as a `tag.missing`
  naming tags nobody could see. A memory this tool writes holds no
  hidden tags either (`toTmTokens`): where the carrying rule put them
  is not a position worth learning, and a remap by order once took it
  for one. A unit that does hold them, written before #29 or by another
  tool, is matched against all of the source's tags when the visible
  ones do not correspond, and keeps only the visible ones it placed
  (`remapTmTokens`).
- **A column with a frozen contract never receives a value computed some
  other way — carry the foreign value as provenance instead.**
  `prev_hash`/`next_hash` mean "SHA-256 of the normalised neighbouring
  segment" (`tm-format-spec.md` §4, §5) and nothing else; the ICE tier
  is only trustworthy because that is the column's single meaning. A
  Trados `.sdltm` has its own per-occurrence context hashes, and backlog
  #18b's "done when" asked for them to be written there — they are not.
  They go into `tu_attr` (`x-sdltm-contexts`) verbatim, and the import
  says plainly that no `.sdltm`-sourced unit can be an ICE match. Two
  reasons, either fatal alone: the algorithm is Trados's, not §4's, and
  a foreign value there is indistinguishable at read time from a real
  one; and Trados records a _left_ context only, so §5's both-neighbours
  condition could never be met from it however the hash were decoded.
  Provenance loses nothing — the raw occurrences are all still there if
  the algorithm is ever recovered — where a column that means two things
  loses the feature it exists for.
- **A frozen, cross-package fact gets exactly one definition, always
  imported, never duplicated.** `primarySubtag` (segmentation and TM
  retrieval need the same BCP-47 split) and `NORMALIZER_VERSION`
  (`db/tm/schema.ts` imports it from `core/tm/normalize.ts` rather than
  declaring its own) are both fixes for the same mistake made twice —
  two definitions of one fact can drift silently; one can't. Same
  reasoning caught `qualifySchema`/`ALIAS` (`db/schema-alias.ts`) about
  to become a _third_ copy of an identical four-line regex check —
  `glossary/terms.ts` had it once already for `.ctg`, backlog #19
  needed the same thing for `.ctm`, so it moved to one shared module
  before landing twice.
- **A migration's DDL is a historical snapshot and never reads a live
  list** — the one place the rule above deliberately does not reach
  (backlog #64, `db/migrate.ts`). A migration runs once per file, so a
  `CHECK (x IN (...))` built from `QA_RULES` or an audit-action list
  means today's list in a fresh file and the old one in every existing
  file: a new member is then rejected everywhere but in files nobody
  has used yet. So each migration writes its closed set as a literal,
  the constant in `core` stays the one definition, and
  `db/check-lists.test.ts` ties the newest snapshot of each list to its
  constant. An ESLint rule keeps the constants out of every
  `schema.ts`; don't "fix" a literal back into an import. A new member
  is a migration that widens the CHECK with `rebuildTable`
  (`db/migrate.ts`), which renames first so `audit_event`'s
  self-reference survives. A table other tables reference is rebuilt only
  in a migration marked `foreignKeysOff` (issue #177, portal v17's
  `translation_order`): the runner turns foreign keys off before `BEGIN`,
  the rename keeps every reference naming the table, and the whole file's
  `foreign_key_check` must be empty before commit; without the mark
  `rebuildTable` refuses.
- **A repository read that can also run against an `ATTACH`ed file uses
  `(db, params, options: { schema? })`** — a third argument, not a field
  stuffed into `params` — matching `qualifySchema` above. `tm/retrieve.ts`'s
  `retrievePair` and `glossary/terms.ts`'s `findRendering` both follow
  this; a new priority-ordered cross-file query should too, rather than
  inventing its own shape. (`mergeTm` is the exception that proves it: a
  merge is a _write_ into one file from another, so it takes the source's
  path and attaches it under its own alias, read-only by construction.)
- **`core`'s internal layering is one-directional: `model/` → (`docx/`,
  `segment/`) → `project/`.** `model/` is the base layer — nothing may be
  imported into it from any other `core` module, Node or a package (a
  lint rule since #29, as it is also the SPA's `@cat-tool/core/model`). `docx/` and `segment/`
  each import from `model/` but never from each other in the forbidden
  direction (`segment/` imports `docx/`'s tokenizer types, so `docx/`
  must never import from `segment/`). Anything that needs both — like
  `assembleFile`, which tokenizes a DOCX region and then segments it —
  goes in `project/`, a layer above both, rather than being bolted onto
  either. This came up twice in backlog #16 alone: `FormatEntry`/
  `TokenizedRegion` had to move from `docx/tokenize.ts` into
  `model/token.ts` before `model/segment.ts` could reference them without
  creating `model/` → `docx/`, and `assembleFile` had to become its own
  `project/` module rather than living in `docx/document.ts`, which would
  have created `docx/` → `segment/`. Work out the dependency direction
  before writing the glue code, not after the cycle shows up.

## Auditability

`planning/audit-spec.md` (backlog #55–#58). Designed before most of it
is built, because history not recorded at write time is gone. Before
writing any new write path, know these three rules:

- **A change that matters writes an `audit_event` in the same
  transaction**, in the same file as the data it describes. The table is
  append-only by trigger. Its row type, action list and hash chain live
  once, in `core/audit/`. A new action widens the `CHECK`; it never
  becomes free text: each file's list is a frozen literal in its
  migration, so a new action is a migration that widens it with
  `rebuildTable` (see the snapshot invariant above).
- **The actor is a required parameter, never optional or defaulted.**
  A write that can't name who caused it shouldn't compile. In `db` it is
  an `AuditActor` (`core/audit/actor.ts`), written through
  `appendAuditEvent` (`db/audit/events.ts`) — the one writer every
  database's log shares; tests pass `TEST_ACTOR`
  (`db/audit/actor.fixture.ts`).
- **Actor and `origin` are separate facts.** An AI engine or a TM match
  is an `origin`, never an actor. The accountable human (or a named
  `system:` job) is the actor.
- **A platform write names its tenant** (backlog #211, `audit-spec.md` §3.1):
  `appendPlatformEvent` (`db/platform/audit-write.ts`) takes `tenantId: number | null` as required
  as the actor is, and a lint rule keeps `db/platform` off `appendAuditEvent`. The column is hashed as a
  ninth element **only when set**, so every older row still verifies; the tenant is the one the event is
  about (a project's, a grant's and a download's own, never the actor's; none for a refused login or a
  vendor's session). A tenant's admin reads `GET /api/audit` (`audit` in `tenantRoleAllows`), and the
  operator cuts a slice with `export-tenant-audit`, which logs `tenant.audit_exported` first.

## The smart glossary (`.ctg`)

Epic 8a (`planning/smart-glossary-spec.md`) is a `.ctm`-shaped SQLite
format for glossaries, through the same shared migration runner —
`db/glossary/schema.ts`, `createGlossary`/`openGlossary` mirroring
`createTm`/`openTm`. Two things worth knowing before touching it:

- **A glossary is a `.ctg` file, never a table in `portal.sqlite`.**
  `db/portal/schema.ts` declares that database "never translation
  content"; a glossary is. A client glossary attached over a base
  glossary is `priority` resolution — the same mechanism `tm_ref` already
  has (`db/project/glossary-refs.ts` shares `attached-refs.ts`'s
  `ATTACH`/`DETACH` plumbing with `tm-refs.ts` rather than duplicating it).
- **`term_decision` is an append-only log, enforced by the schema itself**
  (`BEFORE UPDATE`/`BEFORE DELETE` triggers that `RAISE(ABORT, ...)`), not
  by repository convention. The current preferred rendering of a term
  (`preferredVariant` in `db/glossary/terms.ts`) is _derived_ from that
  log, never stored — it can never disagree with the history that
  justifies it. Glossary term matching is case-folded (`termKey`,
  `core/glossary/key.ts`), which segment hashing deliberately is not
  (`tm-format-spec.md` §4) — the two are different facts, kept as two
  functions.
- **`override` is a ruling and `segment_exception` is evidence** (backlog #110,
  `db/glossary/exceptions.ts`). An `override` decision moves the preferred
  rendering at once (`preferredVariant`); a `segment_exception` never does, and
  only enough of them for distinct segments _propose_ an `override`, which a
  person accepts. A proposal is a count over the log, never stored. Don't
  record an exception as an `override`: the Terms tab relies on that kind to
  settle an entry.
- **A term the translator already knows is not a session flag** (backlog #129,
  `addTermFromText`, `POST /api/projects/:name/glossary/terms`): it is one
  `custom` decision written through `writeRendering`, the same write a session
  commit makes, never a second path into the `.ctg`. The editor's `Ctrl+Shift+D`
  reads the DOM selection as the box opens (one selection exists, so one side is
  selected and the other typed).
- **A glossary CSV enters through `importGlossaryRows`, all or nothing** (backlog #356,
  `core/glossary/import.ts`, `POST /api/glossaries/:name/import`). The parser refuses with a
  line for each problem and never repairs; the write is `termForSource` then `writeRendering`
  (`custom` for a rendering, `deprecation` for each `avoid`), the one write path, so a second
  way into the `.ctg` is a bug. A `.ctg` has no term status: `review` and `keep` are notes on
  the rendering.
- **TBX is a labelled subset, never ISO 30042 conformance** (backlog #336, `core/glossary/tbx.ts`).
  The standard has not been read and no other tool's TBX has been checked (#365). Import maps one
  `termEntry` to one row through `importGlossaryRows`; export takes `exportGlossaryRows`' rows, so
  the client rule holds. Nothing says the product is TBX-compliant.
- **A glossary session is held in server memory, and detection consults
  only the project's write-target `.ctg`** (backlog #43a,
  `smart-glossary-spec.md` §5a.1). A `termId` is a row in one file;
  `resolveRendering`'s walk over every attached glossary is for drafting
  and would hand a flag another file's term number. Attaching a glossary
  or moving its write target is logged in the project
  (`glossary_refs`), as memories are.

## The vendor roster (`.ctv`) and Language Provider tools

Epic 9 (`planning/vendor-spec.md`): `vendor-core` is the headless domain
(the assignment state machine, the rate-tier and capacity vocabularies),
`db/vendor` the `.ctv` through the shared migration runner. Keep true:

- **A `.ctv` is the tenant's roster, one per tenant** (backlog #46, #205):
  never per vendor, never shop-wide. A vendor is a roster entry keyed by
  its platform account id; the email stays in the account.
- **A rate is a row, never an edit** (`rate_card_entry` is append-only by
  trigger). The rate in force at a date is `vendorRateAt`, and a new
  entry may not be dated before today or before the newest one for the
  same vendor, pair and tier, so a later row can never change what a past
  period paid. Money is `rate_micros`, an integer. `RATE_TIERS` holds the
  fuzzy bands `#61` fixed (`v1-spec.md` §6.1a); a revision is a migration.
- **An assignment moves only through `moveAssignment`** (`db/vendor/assignments.ts`,
  backlog #48), over `transitionAssignment`. It takes the write lock first
  (`BEGIN IMMEDIATE`): that, not the conditional `UPDATE`, is what makes two
  vendors claiming one pool job resolve to one claim and one 409, and a deferred
  transaction would fail the loser with a raw `SQLITE_BUSY`. `assignment_event`
  is the log (append-only, actor required). The vendor routes are on
  `@cat-tool/server` (`server/src/assignments.ts`), addressed `?tenant=`; a
  stranger, a non-member and a missing assignment are one identical 404.
- **A job's match-tier words are frozen at offer** (backlog #49b):
  `assignment_analysis`, immutable by trigger. A segment's tier can't be
  read later, because an edit clears its `origin`, so `analyseTierWords` is
  only for the moment of an offer, never a job in progress. A segment with
  no origin is read from the attached memories (exact, else fuzzy band;
  `v1-spec.md` §6.1a, 4), which is a retrieval per segment: the server runs
  it as the `project.analyseTiers` job and awaits it, never inline.
- **The payable locks at delivery, in the delivery's own transaction**
  (backlog #51b, `deliverAssignment`): `assignment_payable` and its lines,
  immutable by trigger, from the frozen analysis and the rates of the
  offer's date. A tier with no rate is a null rate, never zero; a job with
  nothing to price is delivered with no payable, not refused.
- **A payment is an event beside the locked payable, never an edit of it**
  (backlog #112, `db/vendor/payments.ts`): `assignment_payment_event` is
  append-only with a required actor, and the state is the latest event, so a
  wrong date is reopened and paid again. A ledger total is **per currency and
  never converted**, and an incomplete payable is listed with its flag, never
  hidden. The CSV (`ledgerCsv`) neutralises formula-injection cells, writes money
  from integer micros, and logs `payables.exported` with a count and a digest.
- **A payable statement is a frozen list of payables, never an amount or an invoice** (issue #158,
  `db/vendor/statements.ts`, `.ctv` v15): its lines are assignment ids, immutable by trigger, and a
  payable is on one live statement at most (a trigger, not a route). Its state is the latest event in
  `payable_statement_event` (append-only, actor required): the vendor confirms or disputes (with a
  note), the owner withdraws an issued or disputed one, and a correction is a withdrawal and a new
  statement. `statementMove` (`vendor-core`) is the one check, and the SPA asks it too. Its CSV is the
  ledger's, logged as `payables.exported` with the statement as subject. Self-billing and an e-invoice
  are not built.
- **An owner's invitation makes a vendor account** (backlog #111,
  `db/platform/invitations.ts`, `server/src/invitations.ts`): a one-time link,
  stored only as its hash, **shown to the owner and never mailed**, whose state is
  derived from three timestamps and frozen by trigger once used or withdrawn. Every
  unusable link is one identical 404, and an address that already has an account is
  refused at acceptance, never at invitation, so the form cannot be used to ask which
  addresses exist. The account and its `roster_membership` row are one transaction; the
  roster file is a second step, mended by `bringRosterLevel`, never repeated. The two
  public paths are named in `PUBLIC_PATHS` (app.ts); the token travels in a body and a
  `#` fragment, never a path or query. A vendor who already has an account joins a
  second owner's roster through `joinInvitation` (#187), **behind the login gate**:
  the link alone never attaches anyone, the session must be a vendor at the invited
  address.
- **A vendor finds their owners through `roster_membership`, a derived
  index** (backlog #52a, platform schema v5): the roster decides who is a
  vendor, so a row nothing backs shows its account nothing, and the index
  is written before the roster entry. Use `ON CONFLICT DO NOTHING` for it,
  never `INSERT OR IGNORE`, which also swallows a CHECK violation.
- **Eligibility is advice and filters nothing, except a client's pool** (backlog #128,
  `vendor-core/src/eligibility.ts`, `GET /api/vendors/eligibility`): who fits a
  project's pair, an optional specialty and the capacity toggle, with every
  exclusion named. The excluded list is always returned and an offer to an
  excluded vendor still goes through, because each input is a hand-set value that
  goes stale. **The one gate is the client's pool** (issue #403, Louis 2026-11-24): an
  offer or pool post naming a vendor outside the project's client's non-empty pool is
  a 409 unless `overrideClientPool: true`, logged as `client_pool.overridden` in the
  offer's transaction; it is held in `createDirectOffer`/`postToPool`, never a route.
  Don't make another reason a gate without a decision. A vendor's **time off** (`time_off`, `.ctv` v9, issue #156) is theirs to set per
  roster and is not audited, like capacity; it is named as `time_off` when a period shares a day with
  the job's window (today to the read's `deadline`, else today), and refuses nothing.
- **A project's portal client is a number the owner typed, never checked against
  `portal.sqlite`** (backlog #130, `portal_client_setting`, project v13): the CAT
  server must not reach into the portal's file. A client's vendor pool is an
  absence-based allowlist (`client_pool_member`, `.ctv` v8): no rows is no
  restriction, and a wrong client id simply matches none. Both are inputs to the
  advisory eligibility read, not gates.
- **A vendor's record is counts over the log, and one score only** (backlog #123, issue #197,
  `vendor-core/src/record.ts`, `db/src/vendor/record.ts`): of the offers answered how
  many were accepted, of the deliveries with a deadline how many were on time, and the
  blocking QA findings at delivery over the words paid, each shown with its sample and
  never a lone percentage or one merged number. The one score is the revision errors'
  (issue #449, Louis 2026-12-23): counted at the PM's sign-off into `.ctv` v16, weighed by the
  tenant's weights at read (`scoreRecord`, never stored), and printed after the counts it is made of;
  don't add a second score or merge the lines into one, overall, per language pair and per specialty
  (issue #423), with the declines by reason. It is read
  when asked and never stored, so it cannot disagree with `assignment_event`, and it is
  advisory: nothing sorts, filters or excludes a vendor by it. Its two inputs that cannot be
  read later are frozen (`.ctv` v11): the pair on the assignment at offer, and the QA count
  in `assignment_delivery_qa` at delivery, never at review (review requires none left), and
  a count that could not be taken is no row, never 0. The specialty the owner names at offer
  is frozen the same way (`.ctv` v13). A decline's reason is one of `DECLINE_REASONS`, optional,
  a row in `assignment_decline` written in the decline's transaction; its note is the event's
  note, which stays out of `audit_event` and the webhook body. Silence on a direct
  offer is not a decline, and §4 is settled (2026-10-09): a declined or missed direct offer
  is never converted to a pool post by itself, the owner re-offers.
- **A webhook is the only call either server makes to a URL a person typed, and it
  trusts none of it** (backlog #125, the sender `@cat-tool/webhook-http`, vendor-spec.md's
  #125 note). The URL's shape and every address its name resolves to are checked
  at registration and **again on every attempt** (`validateWebhookUrl`,
  `isPublicAddress`), the connection goes to the address that was checked, a
  redirect is never followed, and the body is ids and states only. The outbox row
  is written in the transaction of the event it reports (`appendEvent`), and the
  secret is kept (signing needs it), shown once and never logged. These rules
  live in `@cat-tool/vendor-core/webhook`, a **subpath, not the package index**:
  they use `node:crypto` and `node:net`, and the SPA imports `vendor-core` at
  runtime, so a lint rule keeps the subpath out of `web`. A new outbound call
  gets the same checks, never its own. **An endpoint's event filter decides at
  queueing, never at sending** (issue #206, `webhook_endpoint_event`, absence-based:
  no rows is every event, `ping` is never filtered), and a redelivery puts a
  `failed` row back as the same delivery (same id and body, attempts from 0) under
  the pending ceiling. The event names are `vendor-core/src/webhook-events.ts`, in
  the package index, so the SPA offers the server's list.
- **The portal's order webhooks share the CAT server's rules and code, never its files** (issue #425,
  `portal-v0-spec.md` §5a). Each tenant's portal file holds its own endpoints and outbox (portal v16); a
  delivery is queued in `insertOrderEvent` (every creation and transition) and in the pricing's transaction,
  and its body is ids and statuses only (`serializePortalWebhookBody`). There is one sender for both servers,
  `@cat-tool/webhook-http`, and one outbox bookkeeping, `db/src/webhook-outbox.ts`: a third outbox uses both,
  never a copy. Port 443, or one in the operator's `WEBHOOK_EXTRA_PORTS` (issue #457: 1024 and up, both servers,
  never a tenant's setting, rechecked on every attempt); admin only, under `/api/admin/webhooks`.
- **A deadline notice is a row, fired once, never held in memory** (backlog #126,
  `db/src/vendor/deadlines.ts`, vendor-spec.md's #155 note): `assignment_notice` is unique per
  (assignment, kind) and is written in the transaction that queues its webhook, so a restart
  neither loses nor repeats one, and a notice with no endpoint is still recorded (no replay for an
  endpoint added later). The clock lives in `WebhookDispatcher`, which keeps each owner's next
  notice time and leaves a roster closed until then. An unanswered offer past its deadline is
  overdue and stays `offered`; nothing reposts or reassigns it on a timer.
- **The vendor's reminder is a state on the job, never a message** (issue #209, `deadlineState` in
  `vendor-core/src/deadline.ts`): `overdue` or `due_soon`, read at the server's clock with the owner's
  lead whenever a job is read, never stored. The feed puts those jobs first in each group in the SPA
  (`byUrgency`), not in its JSON. A reminder by mail waits for a mail sender (#188).
- **A cascade opens by reading the clock, never by a write or a timer** (issue #429,
  `vendor-core/src/cascade.ts`): a pool post with two to four groups, each member row holding its group
  and the instant it opens (`.ctv` v14), copied as they are by a decline's repost. Until their group opens
  a vendor is not in the pool for any read or claim (`isPoolMemberOpen`, the stranger's 404); a cascade
  refuses a claim after the deadline. The owner names the groups on each post, never as a default.
- **A rework round is an edge, never a state or a second job** (issue #427, `db/src/vendor/rework.ts`):
  `delivered → in_progress`, the PM's, with a required note kept in `assignment_event` only. The pay and
  the QA count lock at the first delivery alone (`deliverAssignment` checks for an earlier `delivered`
  event), the grant stays until the review, and the record counts rounds from the log when read.
- **A job's process record is read from the logs, never stored** (issue #335, `db/vendor/process-record.ts`,
  `GET /api/assignments/:id/process-record`): the roster's steps and frozen counts beside the project's
  `audit_event` over the job's span, staff only (a vendor's 404 is a stranger's). Machine drafts are counted from
  `segment.target_set` events with the draft origin, never from today's origins; no note, no client text, no file
  name. It states what was recorded and claims no ISO 17100 conformance; don't store it or add a second copy.
- **A competence record is the tenant's evidence, in its own words, and names no ISO route** (issue #334,
  `db/vendor/competences.ts`, `vendor-core/src/competence.ts`, `.ctv` v17): a role (translator or reviser, apart), a
  pair, the qualification as the tenant writes it and where the evidence is filed, never the document. A row, never
  an edit, withdrawn by a row beside it (both immutable by trigger); `competenceState` is the one definition of
  current, lapsed and withdrawn. The text stays out of the audit detail (id, role and pair only). Staff only, through
  the rates' routes, and advice: nothing filters, offers or grants on it. Don't add the standard's routes until
  someone has read ISO 17100.
- **A margin is a typed price less the locked pay, and nothing is converted** (issue #154,
  `vendor-core/src/margin.ts`, `server/src/margins.ts`). The client price is an admin's setting on the
  project (`client_price_setting`, project v26), never read from `portal.sqlite`; a pay in another currency
  leaves the margin unset (`currency_mismatch`), and totals are per currency of the price. Only an admin
  (`margins` in `tenantRoleAllows`), never through a grant. `projectMargin` is the one definition: the
  screen never subtracts.
- **A pay estimate at offer is the payable's own pricing, as advice** (issue #434, `vendor-core/src/estimate.ts`,
  `GET /api/vendors/estimates`, the offer screen `#/p/<project>/offer`). The tier words come from the
  `project.analyseTiers` job, awaited, and each vendor is priced with `priceTierWords` at today, never a second
  pricing. It filters nothing; the price and every margin go to an admin only (`margins`), a pm gets the estimate
  alone. `offerEstimate` is the one definition and the screen never subtracts.
- **A project's slug stays taken while the roster names it** (issue #436, `rosterNamesProject`). A job
  names its project by slug and outlives the project's deletion, and the margin, the review, the accept's
  grant and the reconcile all read that slug, so creating a project under it is a 409. Don't move the
  check into the readers, and don't delete or rename roster rows to free a name: they are history.
- **A grant is mended against the roster, never by repeating a step**
  (backlog #51c, `reconcileAssignmentGrants`): accept and review each
  change two files, and a failed revoke after a review cannot be retried
  (`reviewed` is terminal). Reconcile governs only the (account, project)
  pairs the roster has an assignment for, so a grant made for another
  reason is safe from it.
- **`reviewed` is gated by `isBlocking` and has no override** (backlog
  #51, `reviewAssignment`): a PM who must close over a blocking QA issue
  dismisses it, which is logged. The review also revokes the vendor's
  project grant, in a second file after the move commits.
- **`vendor-core` stays headless**, as `core` and `portal-core`: the only
  place a transition is enforced is `transitionAssignment`, never a route.
  Its closed sets (`ASSIGNMENT_STATUSES`, `RATE_TIERS`, `CAPACITY_STATUSES`)
  are frozen literals in a migration, never imported into a `schema.ts`.

## The draft engine (Epic 8)

`planning/translation-engine-spec.md` (issue #228): Tessera's own machine
drafts from a client's TM plus Claude, or DeepL, chosen by the PM. Slices 1 to 4
and 6 (backlog #133 to #139) are built: the consent gate, the `core/draft/` seam,
the Anthropic and DeepL adapters, the drafting job, the suggestion store and the
editor strip. The benchmark (slice 5) is not. Keep true:

- **A client's content leaves only through `engineFor`** (`server/src/engine.ts`),
  which reads the project's client and override and the tenant's consent and
  hands them to `resolveEngine` (`core/src/draft/engine.ts`). That function fails
  closed: no client number, no consent row, an override to an engine the client
  did not consent to, or a default that outlived its consent is `off`. A new
  outbound call to an engine goes through the gate, never around it.
- **Consent is per engine and absence-based** (`platform.sqlite` v7,
  `client_engine_consent`/`client_engine_default`): no row is no consent. A
  project's request (`engine_override_setting`, project v14) can narrow what
  the client allows, never widen it. A client is the owner's number, scoped by
  owner; the CAT server never reads `portal.sqlite`.
- **`core/draft/` reads a reply back or refuses it, never repairs it** (backlog
  #134). `buildPrompt` is a pure, versioned function of plain data; every piece
  of third-party text in it is escaped, and tags are `<tN>` markers numbered
  over the segment's _visible_ tags only. `validateDraft` maps markers to the
  source's own ids or returns a named reason, and an accepted draft holds no
  hidden tag (`carryHiddenTags` supplies them at write). Raising a prompt bound
  or changing the wording is a new `PROMPT_VERSION` (v2 since #351). The
  interface is `DraftEngineAdapter`: `DraftEngine` is the `tessera`/`deepl` union.
- **A unit's key and notes are context, never text** (backlog #351, spec G1).
  The XLIFF filter reads a unit's `name` and its own `<note>`s into
  `segment.unit_name`/`unit_notes` (project schema v21), the editor shows them
  read-only under the row (`UnitContext`, a sibling of the cells so
  `sourceCaret`'s children stay the source's pieces), and `buildPrompt` sends them
  escaped and bounded in `<unit_context>`. They enter no hash, match or QA rule;
  DeepL never gets them; no portal or client-facing route returns a segment.
- **Plural forms of an XLIFF group are not repeats of one another** (backlog #353,
  spec G2). The filter stores the innermost enclosing `<group>` id on each segment
  (`segment.unit_group`, project schema v22). `ambiguousSiblingIds` (`core/model/siblings.ts`,
  the one definition) names the forms of a group that share a source text with another
  form of it; pre-translate places nothing on them (they count as `skipped`), and
  `consistency.target_differs` does not compare units of one group (`inSameGroup`).
  A unit that is its own in its group, and a repeat outside any group, are untouched.
  The memory is not group-aware: confirming the forms still writes each to it, and
  key-scoped matching stays a decision for H2's count (spec D4).
- **DeepL is sent the marked text and nothing else, and only for a pair it is
  known to serve** (backlog #139, spec D40). `supports` on the adapter is asked
  once per run before the gate and any `ai.requested`, so an unserved pair is no
  send. The language list is short and fails closed; Vietnamese is left out
  until checked against DeepL's list (D14), and adding it is one line. It reports
  no tokens, so characters stand in for them in the run's ceiling.
- **A draft is a suggestion beside the segment, never in it** (backlog #135,
  `db/project/draft-suggestions.ts`, `draft.ts`). `draftSuggestions` asks the
  gate (a function, not a value) before every segment, logs `ai.requested`
  _before_ the send, skips what a memory or a confirmed sibling places, and
  stores a valid reply in `draft_suggestion`; only acceptance writes a target
  (slice 4). A new run over the same project resumes, because a segment with a
  current suggestion is skipped. Don't make the gate a once-per-run value.
- **A client's text reaches Anthropic or DeepL through `startDraftRun` only**
  (backlog #136, #139, `server/src/{anthropic-engine,deepl-engine,engine-http,draft-job,draft}.ts`).
  The host is fixed in code (no base-URL setting), the key is `ANTHROPIC_API_KEY`
  or `DEEPL_API_KEY` and nothing else, and an error never carries a message or a
  body: one retry loop (`postWithRetry`) holds that for both, so a third engine
  uses it rather than writing its own. A run is an in-process job with the
  registry's own handle (kind `draft`), owner-only and `manage`; do not move it to a
  worker thread, which cannot await a network call, and do not add a second way to
  call the adapter. The CLI has no drafting step and never will without a card
  that moves the adapter first (spec D39): it depends on `core` and `db` only and
  runs synchronously, and a second process able to send client text is a second
  gate.
- **A withdrawn consent deletes what its engine drafted, and nothing lands after
  it** (backlog #137). `draftSuggestions` asks the gate again once a reply is back
  and drops it if the gate has closed; `PUT /api/clients/:clientId/engine` purges
  that engine's unaccepted suggestions in the owner's projects for that client
  (`purgeDraftSuggestions`, one `draft.purged` event each). Keep no `await` between the
  post-call check and `putDraftSuggestion`: that is what makes the purge airtight.
- **A translator sees a draft as tokens and a strip, nothing more** (backlog #138,
  `server/src/suggestions.ts`, `web/src/suggestions.ts`). Their three routes are `edit`
  and return no engine, model or prompt; asking for a draft answers `{ tokens: null }`
  alike whatever the reason, so the page cannot tell off from empty. Accepting is
  `acceptDraftSuggestion` through the save queue (`accept`, ordered like a confirm), never
  a client-side insert, and it never replaces a target that is there. The accepted
  origin (`MT_DRAFT_ORIGIN`) is hidden by `shownOrigin` in every screen that names an
  origin; a new one goes through it too.
- **What drafts used is recorded per reply, in units, and shown only to an admin** (issue #150,
  spec D42, `db/project/ai-usage.ts`, `GET /api/ai-spend`, and its per-call log
  `GET /api/projects/:name/ai-calls`, which never opens through a grant). `ai_usage` (project v24) is written
  where `draftSuggestions` knows the reply (a refused or dropped one too, a failed call none),
  append-only, no text and no price; DeepL is `characters`, never added to tokens. It is admin
  only (`consent`), and what a translator sees did not change: a "translated via" column would
  reverse the next bullet.
- **A project's spend limit is per unit, absence-based, and held by the run, never by a route**
  (issue #150, spec D43, `db/project/ai-limits.ts`, `ai_spend_limit`, project v25). `draftSuggestions`
  asks it before every segment, before the ceiling, from a sum over `ai_usage` read each time (no
  running total: two runs at once must see each other's spend), and ends with the stop `limit`; the
  reply that crosses it is made. `spendLimitReached` (`core/draft/usage.ts`) is the one definition,
  and the server sends `reached` so the screen never compares the numbers. The two routes (`GET`
  and `PUT` on `/api/projects/:name/ai-limit`) are admin only and never open through a grant; a
  change is a `project.setting_changed`. A translator's request at the limit is `{ tokens: null }`
  like any other.
- **The engine is invisible to whoever does the work.** Its routes are
  owner-only and `manage`; no route a vendor or grantee can reach returns an
  engine, model or prompt, and no screen shows a draft marker. The
  stored origin `mt_draft` does reach a translator's browser in segment JSON: it is one
  word for every engine and names none, and masking it was decided against (spec D3,
  D20, D41). Never add an origin that names an engine.
- **A style guide is a project's, a list of versions, and a draft names the one it used**
  (issue #148, spec D44, `db/project/style-guide.ts`, project v29). Saving is a new version (append-only
  by trigger, an empty one removes the guide), refused when `baseVersion` is stale; the log names
  versions, never the text. It opens the Tessera prompt in `<style_guide>` (v3) with its own rule,
  below the reply and marker rules; DeepL never gets it. Staff write it (`manage`); a grantee reads
  the version in force (`read`), and nothing they see names an engine.
- **A research record, not a feature, for the numbers.** The spike and the
  benchmark follow the semantic-matching protocol in `research/translation-engine/`
  (hypothesis before the run, every run recorded, no client text).

## Semantic matching is research-tracked

`planning/semantic-matching-spec.md` (embeddings in TM retrieval, and a
semantic match type with no percentage) is also the subject of an
empirical paper. Its evidence lives in `research/semantic-matching/`,
and the protocol in the spec's §6 binds any session that touches it:

- **A hypothesis is committed before the run that tests it.** A result
  seen first is exploratory, never confirmatory.
- **Every run gets a results file, failures included**, with the commit,
  corpus digest, model and parameters. No client text in `research/`,
  ever: private memories give numbers only, under opaque ids.
- **`journal.md` and `hypotheses.md` are append-only.** End every
  session on this feature with a journal entry, even when nothing was
  measured.
- **A semantic match never gets a percentage and never counts in
  analysis or pay** (spec §4). Fuzzy bands set prices; a cosine
  similarity shown as one would be priced as one.

## Software localisation is research-tracked

`planning/software-localisation-spec.md` (Epic 16: the OSINT Workbench's interface
as Tessera's first keyed-strings scenario, through the existing XLIFF filter) is
run under the same protocol as semantic matching, in
`research/software-localisation/`:

- **H1 to H3 are committed with their thresholds before round 1** and are not
  edited afterwards (a revision gets a new id). A result seen first is exploratory.
- **Numbers only, no strings and no reviewer's name**, even though the strings are
  public; the reviewer stays in Tessera's audit log.
- **Every session on this feature ends with a `journal.md` entry**, append-only,
  even when nothing was measured. Slices S0 to S4 are built; S5 to S9 are in the
  spec's §6, one card each.
- **The fixtures are invented and the output of no tool**, so they prove the
  filter agrees with the shape the spec describes and nothing more.

## The chat connector (slices S1a and S1b built), and research-tracked

`planning/chat-connector-spec.md` (issue #152): Tessera driven from a chat assistant, whose own
model drafts. Slice S1a is built (backlog #378): connector tokens and a read-only MCP endpoint,
`server/src/connector.ts`. Slice S1b is built (backlog #381): sign-in from a chat host,
`server/src/connector-oauth.ts`. **Every other decision in the spec is a proposal** but D15, D19
and §6's O1, O2, O5 and O6, which Louis decided; don't implement a later slice before he rules on
the rest.
Keep true:

- **Two credentials, and each opens one thing** (D16). The gate authenticates `/api/mcp` with a
  connector token (`connector_token`, platform v17, `db/platform/connector-tokens.ts`) and nothing
  else, and every other route with a session and nothing else. Don't make either accept the other.
  A token follows its person's membership (`resolveConnectorToken`): removed staff hold a token
  that opens nothing. A vendor gets none.
- **A tool result is where data leaves** (D6, D17). The three tools are read-only and return no
  document text, **no file name** (a file is its position and kind) and **no QA message** (counts
  by rule). A new tool that returns text, a memory match or a glossary rendering goes through
  `engineFor` and D15, never around them. Only the token's own tenant's projects; a grant opens
  nothing.
- **A client's text reaches a chat host only with the client's consent to that engine and the
  connected person's recorded statement that their chat account is on a business plan** (D15): a
  statement, never a check, and nothing may call it verified. Not built yet.
- **The protocol is hand-written (MCP 2025-06-18, JSON responses, tools only) and checked by the
  official client** in `connector.test.ts`, a development dependency only (D18). A change to the
  protocol code is checked by that test, not by a hand-built request alone.
- **A chat host signs in by OAuth 2.1 with PKCE, and the client registers itself by request**
  (D19 to D22, spec §6b). An access token **is a connector token** (an hour, `connection_id` set),
  so the gate keeps one lookup; a refresh token rotates on every use, and a spent code or refresh
  token presented again ends the connection. A code only ever goes to an address the client
  registered (`redirectMatches`, `core/auth/oauth.ts`; loopback on any port), and only
  `allow: true` from a signed-in member of staff causes one. Every refusal at the token endpoint
  is `invalid_grant`. A client's name and addresses are a stranger's claim: never in a log.
- **The server's address is configured, never read from `Host`**: the tenant's own under a base
  domain, else `CAT_PUBLIC_ORIGIN`; with neither, sign-in is off. **The flow makes no outbound
  call**; a change that fetches something a client names needs the webhook sender's checks and a
  decision first.
- **The endpoint is rate limited per connector token, 60 requests a minute** (backlog #379,
  `CONNECTOR_RATE_LIMIT`, `server/src/rate-limit.ts`). It is counted after the token resolves, so an
  invalid token is never counted or held in memory. Only `/api/mcp` is limited; a whole-API limit
  is still open (issue #379 asked for that decision).
- **The token and registration routes are limited per sender, and the sender is never taken from a
  header the operator did not vouch for** (backlog #384, spec D23, `OAUTH_SENDER_LIMITS`). The address
  is `clientAddress` (`rate-limit.ts`): the connection's peer, or with `CAT_TRUSTED_PROXIES` set, that
  many entries from the right of `X-Forwarded-For` and nothing further left. Don't turn on Fastify's
  `trustProxy` for this: it also changes the host, which pins the tenant. A new route counted by
  sender uses `clientAddress` and `senderKey` (an IPv6 sender is its /64), never `req.ip` or the
  header directly.
- **No tool confirms a segment, approves a price or changes access** (D9, D11), in any slice.
- Its evidence is in `research/chat-connector/`, under the semantic-matching protocol. E-001 and
  E-002 used a model with a shell as a stand-in for a chat host, on synthetic text, and both ended
  at the ceiling: they support the loop's mechanism and say nothing about a real host's speed,
  quota or quality. Don't add a third experiment of that shape; what is left needs a real host or
  a person reading drafts.

## The translation portal (`portal-core`/`portal-server`)

Epic 10a (`planning/portal-v0-spec.md`) pulled a client-facing intake/
delivery surface forward, ahead of the v1-v4 (Ring 0-3) sequence, for a
real pilot client. It's a separate product surface from the CAT
engine, but follows the same discipline:

- **`@cat-tool/portal-core` stays headless**, same rule as `core` above —
  pricing (`pricing.ts`), the order lifecycle state machine (`order.ts`),
  and the `NotificationService`/`ProductionAdapter` interfaces
  (`notify.ts`/`adapter.ts`) are pure TS, no DB/HTTP/SMTP. An
  implementation that needs real I/O (SQLite repositories, the SMTP
  notification sender) lives in `packages/db/src/portal/` or
  `packages/portal-server/` instead — see `SmtpNotificationService`
  (`portal-server/src/notification/smtp.ts`) next to
  `ConsoleNotificationService` (`portal-core/src/notify.ts`) for the
  pattern: same interface, the I/O-bearing implementation in the shell,
  not the core.
- Its `.sqlite` file goes through the same shared migration runner as
  everything else — no bespoke portal migration path.
- **A tenant's portal is its own file, folder and app** (backlog #208, `tenant-spec.md` D13,
  `portal-v0-spec.md` §9a). `portal-server/src/gateway.ts` builds one `buildApp` per entry of the
  tenant registry (`PORTAL_TENANTS_FILE`, written by `add-portal-tenant`) and routes by `Host`; an
  unknown host is a 404 that names nothing. Isolation is by construction (the closure that holds one
  tenant's database is not in another's), so route code never filters by tenant: **don't add a
  `tenant_id` to a portal table or query**. Without a registry the portal is the single one it
  always was. A script that touches a portal file takes `--tenant` (`tenant-cli.ts`). The
  credential walk in `gateway.test.ts` lists the routes through `onRoute`, and a new `/api` route
  must sit under `/api/admin` or `/api/client`.
- **A portal names its tenant's name, never the repo's** (backlog #213, `portal-v0-spec.md` §9a). The pages
  carry `{{portalName}}`, filled (escaped) by the app from the tenant's `displayName`, else
  `PORTAL_DISPLAY_NAME`, else `Translation Portal`; no company name is in the code, and there is no
  default SMTP sender either: `configForTenant` refuses SMTP with no sender at startup.
- **An approved price never changes currency** (issue #327, `portal-v0-spec.md` §9c). A price is a bare
  number; the portal's ISO 4217 code (`currency` in the registry, else `PORTAL_CURRENCY`, else `USD`, checked by
  `isCurrencyCode`) is recorded in its file at start by `settlePortalCurrency`, which refuses a different one
  once any order has a price. The pages format amounts from `<meta name="portal-currency">`; no page script
  writes a symbol of its own.
- **A client's own rate replaces the default whole, and every price for a client reads one list**
  (issue #331, `portal-v0-spec.md` §3a). `client_rate` (portal v10) holds a client's negotiated rate per
  pair; `ratesForClient` puts it in place of the default, never field by field, and `listRatesForClient`
  is what the client's rates, its estimate and the admin's confirmation all read. Don't price a client
  from `listRates` alone.
- **The client's order form offers only pairs its rates price** (issue #412, `portal-v0-spec.md` §3b):
  sources from `sourceLangs`, targets from `targetLangsFor` for the chosen source, refilled on every
  change of source, and no form at all with no rate. The lists are written with `innerHTML`, so a
  language goes through `escapeHtml`. The client's route refuses the same pairs (issue #416,
  `unpricedTargets`, a 400 that stores nothing), keyed on the actor's kind in `placeOrder`; the
  admin's entry stays open on purpose. One meaning of "a pair has a rate": `findRate`'s.
- **A notification service says whether it emails** (issue #414, `portal-v0-spec.md` §5):
  `NotificationService.sendsEmail` is required, `false` for the console one. The admin's order route
  returns that one boolean and the deliver form words itself from it (anything but `true` is "mail is
  off"). No SMTP setting goes to the browser; a screen that mentions a notice asks the service, never
  `config.smtp`.
- **The portal's pages were audited for accessibility once, by script** (issue #392,
  `planning/accessibility-audit.md` §7): a label names its field (`for` and `id`, or it wraps the
  field), an error is `role="alert"`, and a row that opens something holds a real button
  (`openOrderButton`), never a click handler alone. `public-labels.test.ts` reads the two scripts and
  fails on any of the three. No screen reader, no phone: nothing may call the portal accessible.
- **An uploaded filename never becomes a path.** The API server's rule
  ("no function takes a path from a request") holds here too, and v0
  broke it once: `portal-server/src/storage.ts` stored uploads under
  `part.filename` until 2026-09-22. The on-disk name is server-minted
  (`mintStoredName`); the client's name survives only as display
  metadata (`displayFilename`, its last path segment) and in the
  download's `Content-Disposition`. A download route takes an order id
  and a file id and looks the file up scoped to that order
  (`getSourceFile`/`getDeliveredFile`), so a file id from another order
  is a 404 — never a lookup by file id alone.
- **Admin auth is a real account, not a shared-secret env var**:
  `admin_user`/`admin_session` (schema migration v2), a bearer session
  token from `POST /api/admin/login`. Password hashing and session-token
  generation/hashing are pure functions in `portal-core/src/auth.ts`
  (`node:crypto` only — same headless rule as everything else in
  `portal-core`); `db/src/portal/admin.ts` is the repository that stores
  and looks them up. One admin account exists in practice, created once
  via `pnpm --filter @cat-tool/portal-server run create-admin`, not an
  HTTP endpoint. A lost password is recovered from the host with
  `reset-admin-password` (and `reset-account-password` for the CAT app; `portal-v0-spec.md` §7a): the
  password is read from a hidden prompt or a pipe, never an argument, and every session of that person ends. Client auth is still a private-link `access_token`,
  deliberately — see `portal-v0-spec.md` §7 before changing either.
- **Every portal transition, login, delivery and download names its
  actor** (backlog #58, `audit-spec.md` §2.6). `adminActor`/`clientActor` in
  `portal-server/src/app.ts` are where a route's actor is built.
  `client:` is the client's id with no label, because the link proves
  the link and not a person. `order_event` is append-only by trigger
  and is the only record of a transition. Logins, deliveries,
  downloads and pricing (`order.priced`, backlog `#63`) go to
  `audit_event`. Not yet covered: rate and client writes.
- **A client's own memory and glossary are whole files linked to them,
  read and never opened** (backlog #127, `portal-v0-spec.md` §9).
  `client_resource` holds one `.ctm` and one `.ctg` per client, set from
  the command line (`link-client-resource`), never by a request: a path
  typed by the file's owner is the only kind this server accepts. The
  export reads the file through `openReadOnly` (`db/read-only.ts`,
  `query_only`, newest format only, no migration or backup), because the
  CAT server may have it open. It is not the owner's export:
  `exportTmx({ forClient })` and `exportGlossaryRows` leave out who made a
  unit, notes, neighbour hashes and the decision log, and a test per field
  fails if one comes back. A base memory shared with other clients is never
  linked: a client takes the whole file. The CSV cell guard is
  `core/model/csv.ts`, shared with the vendor ledger.
- **A word count is advice, and there is one definition of a word.**
  `source_file.word_count` is what `core`'s counter made of an upload
  (backlog `#62`, `v1-spec.md` §3.6), summed and pre-filled for the
  admin, who confirms it; only that confirmation prices. It is never on
  a client route (`clientFile` drops it by name) and is `null` rather
  than wrong (`.pptx`, a bad DOCX, zh/ja/th…). The editor's progress and
  vendor pay count words with the same `countRegionWords` — a stored
  segment through `segmentWords`, which counts a text box's
  `mc:Fallback` copy once (`segment.fallback_copy`, backlog #34) —
  never a splitter of their own.
- **An update order is quoted on what changed, as advice** (backlog #131,
  `portal-v0-spec.md` §4a). `previous_order_id` links a new order to the
  same client's delivered one (`assertCanUpdate`; a missing order, another
  client's and a non-number are one identical 400). Each upload is matched
  to an earlier file by name and compared sentence by sentence by hash
  (`core/project/changed.ts`), tags included, so a reflowed or reformatted
  paragraph reads as changed. `changed_word_count` pre-fills the admin's
  total and is never on a client route (`clientFile` drops it by name);
  `word_count`, confirmed by the admin, still alone prices.
- **A minimum per file is priced from a confirmed count per file, never from
  a total** (backlog #132, `portal-v0-spec.md` §4b). A rate's
  `min_words_per_file` makes a file count as at least that many words, a file
  of 0 words bills nothing, and `estimateOrder` throws
  `FileWordCountsRequiredError` for a single total on such a pair rather than
  read it as one file. The admin confirms each file
  (`source_file.confirmed_word_count`, dropped from a client's file by name in
  `clientFile`); `translation_order.word_count` stays their sum, the actual
  words, so the billed words exist only in the price.
- **A quote by match band splits the confirmed words and never changes them** (issue #159,
  `portal-v0-spec.md` §4c). The admin counts an order's uploads against the client's linked `.ctm`
  (`analyseOrderAgainstMemory`, read through `openReadOnly`, exact by hash then FS-2 from 50, never a
  semantic match): advice, stored per file and target, never on a client route. A rate's percentage per
  band (`rate_band`, `client_rate_band`, portal v18) is absence-based, so no row is the full rate and no
  price moved; a client's own rate brings its own. Every target's confirmed bands must add up to the
  order's `word_count`, a rate prices by band or with a per-file minimum and never both, and the bands
  are `PRICE_BANDS`, the vendor tiers' names without `ice` (a test ties them). No public calculator.
- **A delivery's review is the client's alone** (issue #177, `portal-v0-spec.md` §2c). `delivered →
accepted` and `delivered → changes_requested` are refused from any actor but the client's
  (`assertMoveBy` in `setStatus`, keyed on the actor's kind), and `changes_requested → in_progress` from
  the client. The comment is the event's note and may name one of the order's delivered files
  (`order_event.delivered_file_id`, portal v17); it never goes in an audit detail, a webhook body or an
  email. The round is counted from `order_event`, never stored, and is not priced.
- **An order has one way in, and an approval recorded for a client says how the client gave it**
  (issue #221, `portal-v0-spec.md` §2a). The client's route and the admin's `POST /api/admin/orders` both go
  through `placeOrder` (`portal-server/src/app.ts`); the admin's writes as `admin:<id>`, its creation note
  says the admin entered it, and it notifies nobody. `setStatus` refuses an approval from any actor but the
  client's without `recordedApprovalNote`'s account (a 400), keyed on the actor's kind so no route can leave it
  out; don't add a way to approve that carries neither the client's link nor that account. It records what the
  admin says the client agreed to: a statement, never a proof.
- **A quote's total is the order's stored price, and a due date is the translator's alone**
  (issue #179, `planning/solo-translator-spec.md`). `quoteFor` shows a breakdown only when it adds
  up to the price, else one line; the quote is HTML the browser prints, so no PDF library. `due_at`
  (portal v13) is dropped from every client route by name (`clientOrder`) and leaves `updated_at`
  alone. A solo translator is a tenant with one admin, never a flag.
- **A delivery date and a rush surcharge are terms of the price** (issue #160, `portal-v0-spec.md`
  §2b, portal v15). `requested_date` is the client's wish from the order form and only that;
  `delivery_date` and `rush_percent` are written by `setWordCountAndPrice` with the price, logged in
  the same `order.priced`, and settled with it. Every pricing states its terms: none given clears
  them. Rush is `priceWithRush` on the computed total, never a second rate; the order keeps its own
  percentage, so `rush_setting` (absence-based) is only the form's default. An approval names the
  date it saw (`assertCanApprove`): a page that showed a price and no date saw none. Nothing computes
  a date or does anything about a missed one.
- **A client plan's balance is replayed, never stored, and an approval draws only what the pricing
  said it covers** (issue #220, `portal-v0-spec.md` §10, portal v19). `plan_draw` is append-only (one draw
  and one release per order and target), `planBalance` (`portal-core/src/plan.ts`) is the one reading of
  it, first in first out, and a plan is never edited: it ends and a new one is made. A pricing stores what
  the plan covers (`order_plan_quote`) and reserves nothing; `setStatus` writes the draw at approval and
  refuses one whose coverage changed (`PlanCoverageChangedError`, a 409), and gives it back at cancellation.
  Covered words cost nothing on the order, rush is its percentage of all the words at the plan's rate, and
  money is micros converted once, by `microsToAmount`. Its CSV is the plan's _history_: "plan statement"
  is the chat connector's.
- **A price is set only while `submitted`, and approval is consent to
  that price** (backlog `#63`, `portal-v0-spec.md` §2–§3). The rules
  are `assertCanPrice`/`assertCanApprove` in `portal-core`, run by
  `setWordCountAndPrice` and `setStatus`, never re-encoded in a route.
  The client's approve request carries the price its page showed, and a
  different stored price is a 409.

## The QA engine

Backlog #22 (`v1-spec.md` §6.4) is another instance of the core/db split
above, not a new pattern: `core/qa/rules.ts` holds pure `QaCheck`s (tokens
in, `QaFinding[]` out, no DB); `db/project/qa-issues.ts`'s `runQaRules`
is the orchestration (load the segment, run the registry, persist);
`runQaRulesFor` is the same for many segments, reading the project
once, not once per segment (that cost seconds for one save of a
much-repeated segment, backlog #29), and `rerunQaAfterEdit` reruns an
edit and every segment whose `consistency.*` findings it can move;
`db/project/qa-settings.ts` is the per-project switches. All fourteen
§6.4 rules are in the one `QA_CHECKS` registry (backlog #22 the tag
rules, #23 `seg.*`/`consistency.*`, #24 `num.*`/`punct.*`, #44
`term.glossary_mismatch`, a `warning` that reads the project's
write-target `.ctg` once per pass: `db/project/glossary-qa.ts`); a new rule
goes there, never into a second one. The locale-aware rules keep their
tables as data in `core/qa/locale.ts` (number formats, French spacing
profiles) and their numeral matching in `core/qa/numbers.ts`; the
decisions behind both — surface, then value under each side's own
locale, then digits, then components; French groups by space, never
point; a verbatim copy never fires — are recorded in `v1-spec.md` §6.4,
so read that before "fixing" a case one of them deliberately lets
through. Those rules also need the project's language pair
(`QaCheckContext.srcLang`/`tgtLang`) and are silent without it.

- **One finding per rule per segment, not one per occurrence.**
  `tag.missing` on a target missing three tags is one row naming all
  three ids, not three rows. `qa_issue` has no per-occurrence column,
  the QA panel (backlog #33) filters and jumps by rule, and — the part
  that makes this load-bearing rather than cosmetic — it is what makes
  dismissal-by-rule (below) mean anything at all.
- **A dismissal must survive the rule firing again, or "persisted
  dismissals" (spec §6.4) is a lie.** `replaceQaIssues` (backlog #16)
  was already wholesale-not-diffed — delete a segment's issues, insert
  the fresh run — which quietly stopped being safe once QA started
  running on every confirm: a naive rewrite reset `dismissed` to
  `false` on every single rerun, so dismissing anything would have
  been pointless the moment the same rule fired again. Fixed by keying
  the carry-forward on **rule alone, not message** — note which rules
  were dismissed before deleting, reapply `dismissed = true` to any
  fresh finding with a matching rule even though its wording (which
  ids, which structural errors) may have changed. A rule that stops
  firing still loses its dismissal along with the issue — there is no
  dismissal record independent of a live issue to preserve. Don't
  "simplify" `replaceQaIssues` back to a plain delete-and-reinsert;
  that silently reintroduces this bug with nothing loud enough to
  necessarily catch it in review.
- **A finding is named by its segment and rule, never its `qa_issue`
  id** (backlog #33). That rewrite gives a segment's findings new rows,
  and SQLite reuses a freed id, so an id held across a rerun can name
  a _different_ finding. `dismissQaIssue`/`reinstateQaIssue` take the
  pair and an actor, and log `qa.dismissed`/`qa.reinstated`; the
  carry-forward above is not a decision and logs nothing.
- **Deferred QA keeps the gates honest by refusing, never by sweeping** (issue #361, `db/project/qa-mode.ts`,
  `v1-spec.md` §7.10). `qa_mode_setting` is absence-based (no row is live, so no project changes); a deferred
  project reruns no QA on an edit and counts it (`unswept_edits`). A gate that reads findings calls
  `assertQaCurrent` and gets a `QaStaleError` (a 409) instead of stale rows; only review does so today
  (`countBlockingQa`), and the CLI's `qa` runs its own fresh pass. A sweep is the `project.qaSweep` job, never a
  request, and clears the edits it saw, not later ones: don't turn the count into a flag.
- **`qa_rule_setting` is absence-based**, the same reasoning `origin`'s
  missing CHECK constraint gets a bullet for above, applied to a table
  instead of a column: a rule with no row is enabled, so a rule added
  to `QA_RULES` later is on by default for every existing project with
  no migration touching their data. The CHECKs on `qa_issue.rule` and
  `qa_rule_setting.rule` are a different matter: each is a frozen
  literal in its migration, so a new rule needs a migration that
  widens both, as project v7 did with `rebuildTable` (backlog #64).
  Adding the rule without one fails `db/check-lists.test.ts`.

## The CLI (`@cat-tool/cli`)

Backlog #25 (`v1-spec.md` §2.4) is the headless driver §2.3 promised —
`init`, `add-file`, `add-tm`, `pretranslate`, `qa`, `export`, and since
backlog #56 `history`/`audit-verify` — and the proof that `core` and
`db` are complete on their own. Two rules keep it that:

- **Each command is one repository call, never a second implementation
  of one.** The CLI parses arguments, opens the database, prints, and
  sets the exit status. Logic it would need that `core`/`db` lack goes
  into `core`/`db`, where the editor (Epic 6) reaches it too — that is
  how `core/project/export.ts` and `db/project/export.ts` came to exist
  (nothing could turn a project file back into a DOCX before #25).
- **Export never re-renders an untouched paragraph.** A paragraph none
  of whose segments has a target is spliced from its original XML; only
  a paragraph with a target is folded from tokens (`v1-spec.md` §3.4,
  the fold rule). That is what keeps the roundtrip gate's property
  holding through the database, and it is deliberate: re-rendering an
  unedited paragraph gives a normal form, not the original bytes.

`qa`'s exit status comes from `isBlocking` (`core/model/qa.ts`), the one
definition of "must not ship"; don't invent a second one in the server.

**The golden end-to-end test (backlog #26) is the gate's sibling, not a
unit test.** `packages/cli/src/golden.test.ts` runs one real job through
every command and compares everything it prints, plus the delivered
document's text, to `fixtures/golden/prose-short.en-de.expected.txt`
byte for byte. It is excluded from `pnpm test` like the gate and has its
own script (`pnpm test:golden`, a positional filter like `test:gate`)
and its own CI job. When it goes red, read the diff before touching
anything: a changed transcript line is the pipeline saying or delivering
something different, which is either the point of your change or a
regression. `fixtures/golden/README.md` says what each unit of the memory is
there to exercise, so a new case goes into that file and that README
together.

**The functional tests (backlog #382) drive the built SPA in a real
browser.** `pnpm test:e2e` builds, then Playwright runs `e2e/*.spec.ts`
against the real server, started by `e2e/serve.mjs` on a fresh database
holding one account made by the server's own `create-account`. Keep true:
they are excluded from `pnpm test` (vitest collects only `packages/*/src`
and `scripts`) and run in their own CI job (`functional`); they share one
server and one database, one worker, in file order, so a test may rely on
what an earlier one created and never on a parallel one. `@playwright/test`
is pinned exactly, not a range: a newer release is checked against the
specs before its pin moves. Locally, `E2E_CHROMIUM_PATH` points at a
pre-installed Chromium. No retries: a flaky test is fixed, never retried
green.

## The API server (`@cat-tool/server`)

Backlog #27 (`v1-spec.md` §2.5) is the shell everything after #8 runs
behind: Fastify, `platform.sqlite` (accounts, sessions and their audit
log, never translation data) and the storage volume, with `core` and
`db` in-process and JSON to the SPA. Five things to keep true:

- **No function takes a path from a request.** `server/src/storage.ts`
  builds every path from the tenant's `storage_root` (minted for its founding admin) and a
  project slug it validates; that alphabet is the whole defence against
  traversal, and there is nothing to sanitise because nothing arrives.
  A new route that reads or writes a file goes through `projectPath`
  (or `tmPath` for a memory, backlog #32, `glossaryPath` for a glossary,
  #43a), never `join` on something
  the client sent. The slug alphabet is `isSlug` (`core/model/slug.ts`),
  shared with the SPA's forms; and a response names a memory by slug,
  never by its path.
- **Password and session primitives have one home,
  `core/auth/credentials.ts`.** They began in `portal-core`, which now
  re-exports them; `db/portal/admin.ts` and `db/platform/accounts.ts`
  are the two stores. Don't add a third copy for the next login.
- **Each route is a repository call with HTTP around it** — the CLI rule
  (§2.4) again. `countSegments` is the model: when a route needs
  something `db` lacks, add it to `db`, where the CLI and the editor
  reach it too.
- **A revision mark is a version, never a status** (issue #171, `v1-spec.md` §7.12,
  `db/project/revisions.ts`). `segment_revision` holds the segment's `updated_at` at marking, and
  `isRevised` (`core/model/revision.ts`, the one definition) is true only while that is still the
  segment's version and it is confirmed and unlocked, so any write makes it lapse and no write path
  clears it. Only a confirmed segment is marked, under the `revise` action, which the
  `reviser` scope holds and `assigned_translator` does not (issue #447); nothing gates on a mark.
  **A grant never replaces one scope by the other** (`grantProjectAuthorization` refuses it): the
  project's translator is refused the reviser scope (`translatesProject`), and its reviser is
  refused a job on it at accept and skipped by the reconcile, so one person never revises their
  own translation through a grant. **A revision error is a row beside the segment, never a status**
  (issue #449, §7.14, `db/project/revision-errors.ts`): a category and a severity from `core/model`'s
  lists, recorded under `revise`, outliving later edits; its note is never in an audit detail. The
  idea is MQM's and ISO 5060's, neither read, so the categories and the default weights (1, 5, 10)
  are Tessera's and nothing may claim conformance. A file's bilingual revision table (issue #448, §7.13,
  `revisionTableDocx`) is an export like any other: `manage`, logged as `project.exported` and
  `file.downloaded`, hidden tags never shown, and read by people, never parsed back in.
- **A segment hold refuses the second person, and is never an access rule** (issue #173,
  `v1-spec.md` §7.15, `core/model/hold.ts`, `server/src/holds.ts`). It lives in server memory only
  (60 s unrenewed), refuses by account but is kept per tab (one tab's release never frees another's),
  and is not needed to write: only another account's hold refuses one. A new route that writes one segment's target or status asks `refuseHeld` first;
  the version check stays. Who holds it is named to the tenant's staff only, never to a grantee.
- **What a segment edit means is `db`'s** (`editSegmentTarget`,
  `v1-spec.md` §7.2): hidden tags carried, status and origin derived, a
  visible no-change written as nothing, a stale version refused, QA
  rerun. The PUT route parses and calls it; a client never sends status
  or origin.
- **Bulk work is a job, never a request** (backlog #16a, `tm-format-spec.md`
  §1.1). A memory import is `startJob` on a worker thread, kept in
  `server/src/jobs.ts` by an unguessable id the tenant alone can poll or
  cancel; the memory is built in a staging file and renamed into place only
  once whole. **Never `openTm` on the request thread to describe a
  memory:** it runs `integrity_check`, 7.9 s at 500,000 units, and the first
  version stalled every request for 8 s when an import ended, and again on
  every `GET /api/tms`. A job's worker takes the summary while it has the
  connection; a list of memories uses `peekTm` (`db/tm/peek.ts`), which checks
  nothing by design (§10: only an open that uses a memory verifies it) and is
  an ordinary handle under `query_only`, never `readonly: true`, which leaves
  `-wal`/`-shm` files beside every memory. A new bulk operation is an entry in
  `db/src/jobs/ops.ts`; a read-only scan of a memory (`glossary.scanTm`, backlog #122) is
  one too, and `JobRegistry` keeps it apart from an import by `kind`.
- **A big file's cost is measured, not guessed** (issue #180, `v1-spec.md` §7.10,
  `pnpm bench:project`, kept out of `pnpm test` and the build like `bench:tm`). Tested to 150,000
  segments through the API (not in a browser). An XLIFF export joins the original and its edits in
  one pass: it once rebuilt the document per edit, 16 s for 20,000 units, and a test fails if that
  returns. A change to what a confirm or an edit reads is worth one run of the script before and after.
- **A project route opens its project with `openProject(req, reply, name,
action)`, and names the action** (`read`, `edit` or `manage`,
  `core/auth/authorization.ts`; backlog #45). A project is the session's own
  tenant's unless `?tenant=<tenant id>` names another's, which only a grant
  (`project_authorization`) opens: no grant is a 404 identical to a missing
  project, a scope that lacks the action a 403. **A path built afterwards
  uses `opened.tenant`, never the session's own tenant**: a grantee's storage
  root holds none of the owner's files. Only `read`/`edit` routes may be
  reached by a grantee; a route that builds a memory or glossary path from
  the session stays `manage`. What a grantee may see of the memories and
  glossaries is `GET /api/projects/:name/resources` (backlog #124): order and
  write/on-off flags, never a slug, id or path, because the owner's names
  often carry a client's.
- **A pattern someone typed runs on a thread with a time limit, never on the
  request thread** (backlog #148b, `v1-spec.md` §7.8). Find-and-replace is two jobs
  (`project.replaceScan`, `project.replaceApply`), terminated at
  `REPLACE_TIME_LIMIT_MS`, because a regular expression can take exponential time and
  no validation rules that out. The apply writes only through `editSegmentTarget`, in
  one transaction under one `project.replaced` event that carries counts and never the
  pattern or replacement, for exactly the segments the preview showed (a changed one is
  skipped). The checks on a pattern live in `compileFind`, which a run is built from; a
  new caller must not rely on `findProblem` alone. Both routes are `manage`.
- **A reference file is a row in the project's database, typed by its bytes,
  and its name is the owner's alone** (issue #203, `v1-spec.md` §7.9,
  `server/src/reference-files.ts`). `sniffReferenceType` accepts a PDF or
  an image by signature and nothing that can run script (no HTML, no SVG): the
  file is served from the application's origin. Someone on a grant is sent the
  owner's label or nothing (`Reference 2 (PDF)` by position), never the name,
  which may carry a client's; the audit detail carries size and digest, not the
  name either. An id is only meaningful in its own project's database, so a
  download cannot cross projects.
- **A route's actor is `sessionActor(req)`, never built in the
  handler** (`audit-spec.md` §2.5). A write in the project goes to the
  project's log; one about the platform (login, a project's creation or
  deletion, a download) to `platform.sqlite`'s, and nothing personal
  goes in either log's hashed `detail` — erasure can only reach
  `actor_label`.

Tests drive the app through Fastify's `inject` — no port, no browser:
`buildApp({ config, logger: false })`, then `app.inject(...)`. A WHATWG
`FormData` is accepted as the payload for a multipart upload.

## The SPA (`@cat-tool/web`)

Backlog #28 (`v1-spec.md` §7.1): Vite + React, `/api/` only, no router
or state library until a screen needs one. Three things to keep true:

- **`@cat-tool/core` is a type-only import here**, enforced by
  `@typescript-eslint/no-restricted-imports` in `eslint.config.js`.
  `core`'s runtime (credentials, the DOCX filter) is not a browser
  dependency. The one exception is `@cat-tool/core/model` — the token
  model and tag rules (which tags are hidden, what a valid target is) —
  so the editor applies the server's definitions instead of copying
  them. A display table keyed by a `core` union is a `Record` over that
  union, so a new value in `core` fails this typecheck.
- **Logic worth testing is a `.ts` module, not a component.** The root
  vitest config runs `*.test.ts` in node; `route.ts`, `pieces.ts`,
  `gutter.ts`, `layout.ts` and the editor's `target-doc.ts`, `tags.ts`,
  `tag-label.ts`, `save-queue.ts`, `drafts.ts`, `tm-order.ts`, `qa-panel.ts`, `filter.ts`, `glossary-panel.ts`, `payables.ts`, `resources.ts`, `stale-scan.ts`, `vendor-record.ts`, `webhooks.ts`, `staff.ts`, `commands.ts`, `add-term.ts`, `concordance.ts`, `find-replace.ts`, `shortcuts.ts`, `shortcut-settings.ts`, `qa-mode.ts`, `focus-trap.ts`, `grid-entry.ts`, `screen-access.ts`, `announce.ts`, `suggestions.ts`, `reading-view.ts`, `margins-view.ts`, `offer-view.ts`, `statements-view.ts`, `revision.ts`, `revision-errors.ts`, `holds.ts`, `style-guide-view.ts` and `process-record-view.ts` and `competence-view.ts` are pure and tested there. A
  component holds rendering and nothing that needs a DOM to prove.
- **The editor's keys are bindings, not literals** (issue #193, `web/src/shortcuts.ts`, `loadShortcuts`
  in `prefs.ts`). `Grid.tsx` resolves a key press through one listener (`resolveKey`) and
  `TargetEditor.tsx` builds its keymap from the same set (`pmKeyName`); a new editor key is an entry
  in `SHORTCUT_ACTIONS` with a default, never a `e.code === …` in a component. A stored set that
  breaks any rule falls back to the defaults as a whole; an action it does not name (added after
  it was saved) takes its default, so a new action never resets anyone's keys. Undo, redo and the browser's own keys are
  reserved (Meta counts as Ctrl). The Account screen lists and changes them (`ShortcutSettings.tsx`, rules and key capture in `shortcut-settings.ts`), kept in this browser only and read when a file opens.
- **The editor was audited for accessibility once, by script, and that is all** (issue #193,
  `planning/accessibility-audit.md`; the other staff screens the same day, issue #392): no screen reader,
  no zoom, one browser, and not the vendor's screens, so nothing may say the product is accessible or
  conformant. What it left to keep true: a new dialog calls
  `keepFocusInside` (`focus-trap.ts`) from its `onKeyDown`; the grid's rows stay inside the one
  `role="table"` and `aria-rowindex` counts the header; a badge whose meaning is a glyph or a colour is
  `role="img"` with a name, never a `title` alone; a new colour token that carries text goes into
  `PAIRS` in `theme-contrast.test.ts`. Enter on the grid opens a segment (`grid-entry.ts`) and Escape
  returns focus to it; the arrow keys move a row cursor there (`moveCursor`), which a locked row can
  hold but Enter does not open, whose row takes real focus (not `aria-activedescendant`, which a
  `rowgroup` does not support) and which is left alone while a segment is open; `e2e/editor-keyboard.spec.ts` holds all three. The first tab stop is a skip link (a
  button: a `#` target would change the route), and a screen only some accounts have goes into
  `screenAllowed` (`screen-access.ts`) so the others get a message, never an empty page; that function
  explains and is not the access check.
- **A screen's title is its one `<h1>`, and the editor says a confirmation aloud** (issue #391, audit
  §10). Sections under a title are `<h2>`, no level skipped, and a new screen goes into
  `e2e/screen-headings.spec.ts`; a title's size is written in `styles.css` (`.screen h1` or the screen's
  own rule), never the browser's. What is said about a write is `announce.ts`'s: a confirmation gained,
  lost or refused, and any failed write, through the grid's two live regions, which are in the page
  before anything is said; a plain save is silent, and making it speak is a decision, not a fix. The
  save queue tells `onSaved` which request was answered (`kind`, `pending`). None of it was heard in a
  screen reader.
- **A screen that is slow is usually the server.** Both fixes #28's
  10k-segment bar needed were in `db` (a missing index, a listing that
  read every DOCX blob), found through the browser's resource timing.
  Measure a real run against the fixture corpus plus a synthetic 10k
  file before optimising a component.

Develop with the server running (`pnpm --filter @cat-tool/server start`,
port 3400) and `pnpm --filter @cat-tool/web dev`, which proxies `/api`.

## TM-format parsers (TMX and native formats)

Both TMX (interchange) and native Trados `.sdltm` (SQLite) follow a
three-layer pattern, split across `core` and `db` to respect the headless
constraint and dependency isolation:

- **`core/tm/parse*.ts`** — Pure parsing logic, no I/O. `TmxStreamParser`
  takes a TMX document in string chunks and returns each `<tu>` as it
  completes; `parseTmx(xmlString)` is its one-push convenience, not a
  second reader. `parseSdltm(db)` accepts a Database handle (not a file
  path). These return strongly-typed interfaces (`ParsedTmx`, `ParsedSdltm`).
  Tests in this layer use synthetic data (hand-built XML, in-memory SQLite).
- **`db/tm/import-*.ts`** — Database integration layer. `importTmxFile`
  reads a file in chunks and writes batches, each its own transaction
  that also advances the file's `tm_import` row; `importTmx` is the
  in-memory, one-transaction case. This is where real-file I/O, schema
  decisions, and error handling live. Tests here validate against real
  pseudonymised fixtures (see `fixtures/` and
  `planning/tm-format-spec.md` §2).
- **An import is bounded by a batch, never by the file** (backlog #18c).
  A TMX importer that needs the whole document as one string cannot
  read an agency memory at all: V8 caps a string at 2^29 characters.
  A batch ends on a unit boundary, so an interrupted import leaves whole
  units and an incomplete `tm_import` row (`finished_at IS NULL`), which
  `resume` continues. Why an import may be incomplete when a merge may
  not is `tm-format-spec.md` §12.4; don't "restore" one transaction.
- **A `.ctm` merge (`mergeTm`, backlog #15d) is one transaction and never
  writes its source**; `tm-format-spec.md` §7's implementation note has
  every rule. The two that cost a design pass: a variant's winner is the
  greater by `rev`, then `updated_at`, then _content_ (so the outcome never
  depends on which file is the destination), and a diverged tie at the
  same `rev` is stored at `rev + 1` — retaining the loser at the shared
  `rev` would put a `tuv_history` row at the slot `writeBack`'s next edit
  retains into, and that insert would throw. Anything new that writes
  `tuv_history` must respect the `(tuv_id, rev)` key the same way. A
  `.ctm` has no `audit_event`, so a merge leaves its trace in the
  retained revisions only.
- **Fuzzy matching (backlog #61, `v1-spec.md` §6.1a) is two stages and one
  scale rule.** `core/tm/fuzzy.ts` is the pure FS-2 scorer, an integer 0–99
  that is never 100 (that is the exact, hash-based tier); `db/tm/fuzzy.ts`'s
  `retrieveFuzzy` is an FTS5 shortlist in front of it. A fuzzy match's
  `origin` is `tm_fuzzy_<score>`, never the band (`fuzzyOrigin`), so the
  bands can move without a migration, and a placed one is always a `draft`.
  The pre-translate threshold is a project setting (`fuzzy_setting`, one
  absence-based row, no row is 75: `getFuzzyThreshold`), which a run's own
  option overrides.
  **The shortlist is bounded by postings, not by rows:** bm25 ranks every
  unit holding any queried word, so the query takes the rarest words that
  fit `POSTING_BUDGET` (their counts from a temp `fts5vocab` table). The
  first version took the twelve longest words and cost 187 ms a segment at
  200,000 units; `retrieveFuzzy` is the one place to change this, and
  `pnpm bench:tm`'s product-path row is how to check it. FS-1 stays the
  research scorer (`db/tm/bench/stats.ts`) and is never "fixed" into FS-2.
- **Concordance (backlog #148a, `v1-spec.md` §6.1b) is an unranked FTS5 phrase
  read, and owner-only.** `db/tm/concordance.ts` orders by `rowid` descending
  because ranked concordance on a common word scores every hit (1.4 s at p99 at
  1M, `tm-format-spec.md` §11); don't add `ORDER BY rank`. What a text asks for
  and where it matches in a hit are `core/tm/concordance.ts`'s (one fold, shared
  with the index), so the SPA holds no tokenizer. The route is `manage` and names
  a memory by position, never slug or path: a hit is a whole unit from the
  owner's memories, and opening it to a translator on a grant is a decision for
  Louis, not a default.
- **A correction to a memory unit keeps the old value, is a tombstone and is
  logged in the project** (backlog #149, `v1-spec.md` §6.1c). `db/tm/edit.ts`
  always writes the previous tokens to `tuv_history` (`writeBack`'s only-if-tags-
  differ rule does not apply to a person's fix), refuses a tagged variant rather
  than lose its tags, and retires with `tu.deleted = 1`, never a delete. A `.ctm`
  has no `audit_event`, so `db/project/memory-units.ts` writes `tm.unit_edited` /
  `tm.unit_retired` in the project, after the memory, with ids and revisions and
  **never the text** (client content in a hashed detail cannot be erased). A write
  names the project's `tm_ref.id` and the `rev` the hit carried, never a path; both
  routes are `manage`.
- **Schema and repository** — `db/tm/schema.ts` owns `.ctm` schema versioning
  and writes through the shared migration runner. Pair retrieval
  (`retrievePair`) lives in `db/tm/retrieve.ts`, not in `core`.

Why this split? Because:

1. `core/tm/` can be tested without `better-sqlite3` or file I/O
2. Real file validation (catching real-world quirks) happens in `db/tm/`
3. A future different storage backend (cloud, API) can implement new
   `db/tm/import-*.ts` without touching the core parsers

See backlog #18 (TMX import, now complete) and #18b (`.sdltm` import —
built, and since 2026-09-18 read against one real file, which broke it
three ways; see `tm-format-spec.md` §8a.2) for worked examples of this
pattern.

- **`*.fixture.ts` is test scaffolding that the build excludes** (see
  `packages/db/tsconfig.json`; it is still typechecked). There is one:
  `db/tm/sdltm.fixture.ts`, the reverse-engineered `.sdltm` schema as
  executable DDL. It exists because two test files needed it and a
  `CREATE TABLE` block copy-pasted into each is a second definition of
  a fact — the mistake the invariant above names. Reach for the same
  pattern before duplicating a schema into a test.

- **The `.ctm` scale benchmark is `pnpm bench:tm`** (`db/tm/bench/`,
  tm-format-spec.md §11), kept out of `pnpm test` and out of the build:
  it runs from source under Node's type stripping against the built
  `@cat-tool/db`, which is why `db/tsconfig.check.json` allows `.ts`
  import specifiers. It writes multi-GB files to the OS temp dir and
  deletes them; its numbers are synthetic, and §11 says what that
  leaves unproven. A change to a TM query's shape is worth one
  `pnpm bench:tm --sizes 1000000` before and after. With
  `--sdltm <file> --src en --tgt es` it measures a real Trados memory
  instead, imported whole through `importSdltm`: client data, so it
  runs on the owner's machine and only the numbers (its results files
  hold no text) come back into §11.

## Gotchas that have already cost time once

- `pnpm test:gate` is `vitest run gate.test` — a **positional filter**,
  not a glob. Passing a glob here silently matches nothing and exits
  non-zero looking like a real failure.
- `tsconfig.check.json` (not `tsconfig.json`) includes test files —
  vitest only transpiles, so a type error inside a `*.test.ts` file is
  invisible to `pnpm build` and only caught by `pnpm typecheck`.
- pnpm 10 blocks postinstall scripts for native modules unless listed
  under `onlyBuiltDependencies` in `pnpm-workspace.yaml`
  (`better-sqlite3`, `electron`, `esbuild` are there already — add a new
  native dependency there too, or its install silently no-ops).
- Prettier will happily rewrite `cat-tool-project.code-workspace` and
  break it; it's excluded via `.prettierignore`. Don't remove that
  entry without checking why it's there.
- `better-sqlite3`'s `db.function(name, fn)` throws if the same name is
  registered twice on one `Database` — guard a per-connection custom SQL
  function's registration (e.g. with a module-level `WeakSet<Database>`),
  or a second call on an already-open connection blows up. See
  `db/lang-match.ts`'s `primary_subtag` registration for the pattern.
- **`packages/db` cannot typecheck or build against `@cat-tool/core`
  until `core` has been built.** `core`'s `package.json` resolves its own
  types through `"./dist/index.d.ts"`, which only exists once `tsc` has
  run — a fresh checkout has no `dist/` yet. So `pnpm build` comes before
  `pnpm typecheck`, which is the order `ci.yml`'s `check` job uses; run
  the same order locally after a clean clone or a `git clean -fdx`, or a
  `db` file importing `@cat-tool/core` fails `TS2307` with nothing at all
  wrong in your code. This failed identically on six consecutive `main`
  merges before anyone ran a truly clean checkout and saw why.
- **`.gitattributes` forces LF on checkout (`* text=auto eol=lf`)**, for
  every text file on every platform, because Windows git defaults
  `core.autocrlf=true` and otherwise rewrites the whole working tree to
  CRLF on checkout — at which point `prettier --check` (its `endOfLine`
  defaults to `"lf"`) flags every file in the repo at once. Found only
  after fixing the build-order gotcha above let the Windows CI job reach
  the format-check step for the first time. The `*.docx binary` rule
  below it is deliberate and order-dependent: last match wins, so the
  fixtures keep their bytes.
- **Invisible or lookalike Unicode characters** (NBSP, curly quotes, thin
  space, soft hyphen — anything `tm-format-spec.md` §4 normalises) go in
  source as explicit `\uXXXX` escapes, never as bare glyphs. A bare glyph
  can be silently re-mangled by an editor, a terminal, or a copy-paste —
  which is exactly how `tm-format-spec.md`'s own normalisation rule list
  once lost its two most common curly-quote entries. Verify a suspect
  file's actual bytes with `[...s].map(c => c.codePointAt(0))` rather
  than trusting what's rendered on screen.
- **`pnpm run <script> -- <args>` forwards the `--` itself.** The script
  sees `['--', ...args]`, so a naive `process.argv.slice(2)` takes `--`
  as its first argument — backlog #27's `create-account` smoke run made
  an account whose email was `--` before anyone noticed. Strip a leading
  `--` in any script that takes positional arguments (`create-account`
  does; `portal-server`'s `create-admin` is documented with the same
  `--` and has the same exposure).
- **A warning that fires once per occurrence, not once per report, is a
  bug even when it's technically correct.** Backlog #18's TMX importer
  first warned per repeated `<prop>` key as soon as it saw one — correct,
  but a real 20k-unit Trados export produced 4,615 near-identical lines,
  which is not a report anyone could act on. Tally across the whole
  import and emit one summary line per distinct cause instead. Any
  per-item warning path needs to be sanity-checked against something
  larger than a hand-built test fixture before it ships, or the failure
  mode only shows up on a real file.
- **CI runs on Linux only since backlog #3** (the container's own platform); the Windows/macOS notes below are history, kept for the lessons. **`github.base_ref` is empty on `push` events**, and a workflow
  expression that reads it will quietly choose the wrong branch of a
  ternary on every push. Combined with a job-level `if:` that skipped the
  `pull_request` run as a duplicate, this disabled `ci.yml`'s three-OS
  matrix outright: the push run saw no `base_ref` and picked Linux, the
  PR run that would have expanded it never executed, and **three PRs
  merged into `main` having never run on macOS or Windows** — days after
  `check (windows-latest)` had been the only job to catch a Windows-only
  file-locking bug. Key a matrix off `github.event_name` instead, which
  is true on the event carrying it and cannot be disarmed by whether some
  other event ran. The wider lesson is the nastier half: **a skipped job
  still reports a green check**, so CI that silently stopped running looks
  exactly like CI that passed. When a workflow's coverage changes, read
  the job list on a real PR rather than the colour of the summary.
- **A function around an indexed column turns a lookup into a table
  scan, and nothing at test scale shows it.** `retrievePair` matched
  `primary_subtag(s.lang) = primary_subtag(@srcLang)` so region-
  insensitive matching could live in SQL — which also meant the
  `(lang, hash)` index could never seek, and every exact lookup scanned
  all of `tuv`, calling a JS function per row: 161 ms at 100k units,
  1.7 s at 1M (tm-format-spec.md §11). Every unit test was green
  because every unit test had a dozen rows. Read `EXPLAIN QUERY PLAN`
  for any new query on a table that grows with the customer, and look
  for `SCAN` where you expected `SEARCH`. Region-insensitive language
  matching against an indexed `lang` goes through `matchingLangs`
  (`db/lang-match.ts`, backlog #19a), and `query-plan.fixture.ts`
  lets a test assert the plan rather than trusting a green run.
- **A timestamp is not a version unless every write moves it.** A
  segment's `updated_at` is the version an edit checks against
  (`baseUpdatedAt`), at millisecond resolution; on a fast macOS runner
  an import and an edit landed in one millisecond, so a stale write
  carried a "current" version and went through. Writes now store
  `nextVersion` (`db/project/segments.ts`), never a bare
  `new Date()`; a test freezes the clock to prove it.
- **`Timeout calling "onTaskUpdate"` on `check (windows-latest)` is the
  runner starving, not a test** (#82). Four vitest forks of SQLite-heavy
  suites on the 4-vCPU Windows runner slowed millisecond tests to
  seconds; `ci.yml` now caps Windows at two (`VITEST_MAX_FORKS`). If it
  comes back, look at that cap before at any test it names. The cap does
  not make the job fast, only less starved: `db/jobs/run.test.ts`'s
  worker tests still take 40–120 s on Windows against about a second
  elsewhere, so a test there with a tight timeout is a flake waiting
  (#105: the 120 s cancel test passed at 117.6 s on one run and timed
  out on the next). Give a slow worker test a limit several times its
  Windows time, never a skip. `ci.yml` also sets `VITEST_TEST_TIMEOUT=60000` on Windows only
  (read by `vitest.config.ts`), because the starved test changes from run to
  run (#131 hit three different suites in three runs) and per-suite limits
  chase it; Linux and macOS keep the strict 5 s.
- **On CI a test's limit is 20 s, not vitest's 5 s** (issue #276, `vitest.config.ts`: `CI` set, which
  GitHub Actions does). Two server suites each timed out once on a loaded shared runner in a PR that
  did not touch them; they take about half a second on a quiet machine, so the cause was the runner,
  not the code, and the fix is a limit several times the quiet time, never a skip. Locally the 5 s
  stays, so a test that becomes slow is still seen. A test that fails at 20 s is slow, not starved.
  **A hook has the same 20 s on CI** (issue #445, `hookTimeout`): #276 raised the test limit only, and
  a `beforeEach` that makes accounts and builds the app then timed out at vitest's 10 s hook default.
  Locally a hook keeps the 10 s.
- **A matrix job's real check name is the expanded one.**
  `name: 🚦 roundtrip gate` with a two-OS matrix produces
  `🚦 roundtrip gate (ubuntu-latest)` and `(windows-latest)`; the bare
  string only ever appears on a _skipped_ run. Branch protection asking
  for the bare name would be satisfied by a job that did nothing — worth
  checking the settings against the names GitHub actually reports before
  trusting a required check.

- **ProseMirror reads the selection from `selectionchange`, which lags
  a key sent the instant after a selection move.** A Playwright script
  that selects with Shift+Arrow and immediately presses a command key
  acts on the old selection and looks flaky; pause ~60 ms after moving
  the selection, as a person does (backlog #29's smoke run). Worse, for
  200 ms after the editor takes focus ProseMirror undoes a caret moved
  to the document's start, taking it for the browser resetting the
  selection (`prosemirror-view`'s `DOMObserver.flush`): a script that
  opens an editor and presses Ctrl+Home at once types everything after
  it in the wrong place. Wait 250 ms after an editor opens.

## Fixture corpus

`fixtures/docx/` is real Word documents' structure with synthetic
content — real documents are what actually break a DOCX filter, but
their words, images and links are not ours to publish. Every word, image
and link target was replaced by `scripts/synthesize-fixtures.py`, which
leaves parts, runs, tags and attributes exactly as Word wrote them.
Pseudonymisation alone was tried first and leaked (names, a logo,
photographs, a real URL — `fixtures/docx/README.md` has the story), so
**a new fixture goes through that script before it is committed, never
a hand scrub.** See the same README for per-file provenance and known
quirks (a couple of fixtures fail strict XSD validation _in their
original form_ and are kept that way on purpose — the gate must
preserve them, not repair them).

**TM-format work (TMX, `.ctm`) has no equivalent committed corpus yet.**
Backlog #18 was validated against real Trados exports and native
`.sdltm` files ad hoc, in-session, not against anything checked in —
which is exactly how it found bugs a hand-built fixture never would
(see the gotcha above). Backlog #13a records real reference material
(two more real `.sdltm` files) that should be pseudonymised into
`fixtures/` the way `fixtures/docx/` was, before that item is picked
up — don't assume TM-format code is real-file-tested just because
`core/tm/tmx.test.ts` is green. The same warning applies twice over to
`.sdltm`: `db/tm/sdltm.fixture.ts` builds synthetic databases from a
schema reverse-engineered from _one_ file, so a green
`import-sdltm.test.ts` proves the importer writes correctly given that
belief — never that the belief is right.

**That stopped being hypothetical on 2026-09-18.** The first real
`.sdltm` ever read — a 2013 client memory, thirteen years older
than the file the schema came from — produced three differences before
it produced a single unit: int64 context hashes that `better-sqlite3`
truncates _silently_, a `string_attributes` table with no `id` column,
and seven tables nobody had recorded. Written up in `tm-format-spec.md`
§8a.2.

The transferable lesson is about the fixture, not the format:
**`sdltm.fixture.ts` declared those context columns `TEXT`, and that is
precisely why forty-nine green tests missed the bug.** SQLite's TEXT
affinity converted every synthetic int64 to a string before the reader
saw it, so no test ever handed the code the value that breaks it. A
fixture that is wrong in the same direction as the code proves nothing,
however green it is — which is the failure mode a synthetic corpus has
and a real one does not. When a fixture encodes a belief about someone
else's format, the belief is the thing under test; check it against a
real file before trusting the tests that rest on it.

**The segmentation corpus** (issue #267, `segmentation-spec.md` §9,
`core/src/segment/corpus/`) keeps cases of three kinds. A `gap` case asserts the
segmenter is _still wrong_; if your change makes it right, the run fails with
"gap #N is closed", and you promote the case by deleting its `status`, `note`
and `issue` (and close the issue). Don't weaken a `correct` case to pass. A new
language in `SUPPORTED_LANGUAGES` fails the run until it has a corpus. Lookalike
characters in a case are `\uXXXX` escapes like everywhere else.

## Current status

Don't trust this file for "what's done" — that goes stale immediately.

Two places, deliberately split: **open GitHub issues** carry status,
ordering and what's in flight (one per open backlog entry, linked from
that entry); **`planning/v1-backlog.md`** carries the record of what
shipped and why.
Check the issues before assuming what's left, and the backlog before
assuming a decision was never made. Updating a backlog entry's _status_
in markdown is the thing not to do — move the card instead.
