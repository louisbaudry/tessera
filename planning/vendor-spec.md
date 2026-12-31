# Vendor Component — spec (draft)

Status: draft, decisions recorded from a scoping conversation on
2026-09-21 — not yet broken into issues. This is Epic 9
(`v1-backlog.md`, Ring 1: "Language Provider tools") getting its first
real design pass, the way `segmentation-spec.md` and
`portal-v0-spec.md` were written before their epics started.

Extends: `v1-spec.md`, `ai-platform-vision.md` §2–3, `portal-v0-spec.md`.

**Since 2026-10-23 (backlog #205, `tenant-spec.md`) the owner is a tenant.** Read "owner"
below as the tenant, or the staff member acting for it. The API addresses a roster and a
project by `?tenant=<tenant id>`, not `?tenant=<tenant id>`; `owner_id` columns are
`tenant_id`; a feed row carries `tenantId`, not `owner`. The decisions are unchanged and the
older text is left as it was written.

## 0. Why this is heavy, and why it's a separate component

A vendor is a translator. Not a business record referenced by a job —
the same person who opens the segment editor and does the work. That
single fact is why this can't be modelled as a CRM-style profile bolted
onto the portal: it needs a real, authenticated seat inside
`@cat-tool/server`, with real authorization into `core`/`db/project`,
not a portal-style access token that only ever sees a submission form.

This is written from direct experience in all three roles this product
models — owner, vendor, and translator — specifically because the
tooling available to a vendor today (across every tool tried) has been
poor. Vendor v1 is scoped to fix that experience first (see §7), not to
build a matching/marketplace engine first.

## 1. Decisions already made (2026-09-21)

Recorded here so the reasoning survives past this conversation, the same
way `ai-platform-vision.md` §5 records its own deferred-scope decisions.

1. **A vendor is a first-class account**, not a separate identity system.
   Vendors log into the same `@cat-tool/server` as owners/PMs and use the
   real segment editor — not a lighter, vendor-specific editing surface.
   Rejected alternative: a portal-style admin/client split (own login,
   own limited UI). That would mean building and maintaining a second
   editing surface, which duplicates work `core`/`db/project` already
   does for the owner-facing editor.
2. **One `account` table, a role, and a project-scoped authorization
   table** — not a separate `vendor_account` table. `account.role`
   distinguishes owner/PM from vendor; `project_authorization`
   (`account_id`, `project_id`, `scope`) is what actually gates access,
   independent of role. This is deliberate: an owner can also be a
   vendor on their own projects (true of this product's real triangle —
   Louis is both), so "vendor" is a scope a project grants an account,
   not a fixed identity an account has.
3. **Vendor business data lives in its own SQLite file** (working
   extension `.ctv`), through the shared migration runner
   (`packages/db/src/migrate.ts`), not as tables in `platform.sqlite`
   or `portal.sqlite`. Same reasoning as the `.ctg` decision recorded in
   `CLAUDE.md`: `platform.sqlite` is accounts/sessions, `portal.sqlite`
   is client-order business data, and vendor rates/capacity/performance
   is neither — a third thing gets a third file, not a column stuffed
   into one of the other two.
4. **Storage stays SQLite for now.** A move to Postgres/MySQL was raised
   during scoping but is a platform-wide decision (it would touch
   `.ctm`/`.ctg` portability, the migration runner, and `ATTACH`-based
   cross-file queries — several standing invariants in `CLAUDE.md`), not
   a Vendor-scoped one. It is **out of scope for this document** —
   tracked separately in `planning/storage-architecture.md` (§0 there).
   Vendor's `.ctv` schema is designed to be one bounded, portable schema
   specifically so that a later RDBMS migration (if it happens) can take
   it as a self-contained unit rather than untangling it from
   `platform.sqlite`.
5. **New packages**: `packages/vendor-core` (headless domain logic,
   same discipline as `core`/`portal-core` — no DB, no HTTP, no
   Electron/DOM) and `packages/vendor-server` (or, if the surface turns
   out small, routes added directly to `@cat-tool/server` — see §6)
   for the vendor- and PM-facing HTTP surface. `.ctv` schema and
   repositories live in `packages/db/src/vendor/`, alongside
   `db/tm`, `db/glossary`, `db/portal`.
6. **v1 ships manual assignment, through two offer channels: direct and
   pool.** A PM can push an offer straight to one named vendor, or post
   a job open to a set of eligible vendors who see it in a shared pool
   and claim it first-come. Both are still manual — no scoring or
   recommendation picks the vendor in either path (see decision 11).
   Matching/scoring (which vendor best fits a job — language pair,
   specialty, capacity, past QA performance) stays real, designed-for
   work but deferred to Ring 1's "AI-assisted quoting and project setup"
   per `ai-platform-vision.md` §3 and `v1-backlog.md`'s Epic 9
   placeholder — not pulled into v1 just because the data model will
   eventually need to support it.
7. **Landing screen is a single job feed**: offered jobs needing a
   response at the top, active (in-progress) jobs below, recently
   delivered further down. One place answering "what do I have and
   what's new" — not a separate capacity/calendar view or a multi-panel
   dashboard.
8. **Capacity/availability is a vendor-set status toggle**
   (available / busy / away) plus a free-text note, not a maintained
   words-per-day number or a blocked-dates calendar. A number the
   vendor has to keep accurate goes stale; a status they flip themselves
   doesn't. A real capacity number can layer on top later once there's
   real data to calibrate it against — this is deliberately the cheap,
   honest version first.
9. **Rates are tiered by TM match category** (no-match / fuzzy bands /
   100% / ICE — repetitions and exact matches), not a single flat
   per-word rate and not a per-job negotiated figure. This is the
   real-world standard for how translation work is paid, matches your
   own experience being paid this way, and is why a running payable
   total is worth building at all: it has to read match tier off the
   same TM retrieval `core`'s `retrievePair` already computes
   (`db/tm/retrieve.ts`), not a flat word count. `db/vendor`'s
   assignment/payable calculation depends on `db/tm`'s retrieval output
   — a real cross-package dependency to design for explicitly, not an
   accident of two packages happening to both touch match data.
10. **Payable amount is visible in three stages, reconciled as
    follows**: at offer time the vendor sees their rate card and the
    job's match-tier word breakdown (so they can judge the job, not a
    single precomputed total — see decision 11, the offer screen
    deliberately doesn't show one aggregate number); once work starts,
    a running total is computed live inside the editor from
    tier-weighted word count × rate as segments are confirmed; at
    delivery, that total locks as the final payable amount. No stage
    where the vendor doesn't know what they're being paid, which is the
    point (see decision 11).
11. **The top vendor-experience pain point to fix in v1: jobs offered
    with no context.** From direct experience, being asked to accept a
    job before seeing the deadline, the source material, or the PM's
    instructions is the single worst part of existing tooling. An
    offer — whether pushed directly or posted to the pool — must carry,
    before accept/decline: deadline, estimated word/segment count,
    a source-material preview, the applicable TM/glossary match-tier
    breakdown (decision 9's rate tiers, so the vendor can judge pay and
    effort together), and any PM instructions/notes specific to the job
    (style, terminology, client preferences) — the free-text brief that
    would otherwise arrive by separate email, possibly after
    acceptance. See §7.

## 2. Package responsibilities

Following the `core`/`db`/HTTP split already established for every other
epic in this repo (QA engine, smart glossary, portal):

- **`vendor-core`** — pure TS, no I/O. Vendor profile shape (languages,
  specialties, rate card, capacity/availability); the assignment
  lifecycle state machine (§4); rate/payable calculation (distinct from
  `portal-core`'s client-facing `pricing.ts`, though the two may share
  primitives — worth checking once both exist rather than assuming);
  authorization-scope helpers (what `project_authorization.scope`
  values mean and what they permit). Testable with no DB or server in
  the loop, same rule as `core` and `portal-core`.
- **`db/vendor`** (inside `packages/db`) — `.ctv` schema and versioning
  through the shared migration runner; repositories for vendor profiles,
  rate history, assignment records, performance history. Also owns the
  `account`/`project_authorization` reads and writes that live in
  `platform.sqlite` (account role is identity, not vendor business data,
  so it stays in the existing accounts file — see decision 3 above for
  why the split is at "business data" rather than "everything
  vendor-related").
- **`vendor-server`** (or routes on `@cat-tool/server` — see §6) — one
  repository call per route, the same rule `CLAUDE.md` states for the
  CLI and the API server. Two audiences: PM-facing routes (manage
  vendor profiles, assign jobs, review performance) and vendor-facing
  routes (see offered/active jobs, accept/decline, view rates and
  earnings — the vendor's own dashboard, distinct from the segment
  editor itself, which is `@cat-tool/server`'s existing surface).
- **`@cat-tool/server`** — unchanged in shape, extended in
  authorization: a vendor account opening a project's segment editor is
  authorized via `project_authorization`, the same way an owner account
  is today. No new editing surface.

## 3. Open questions (not yet decided)

- ~~Exact `project_authorization.scope` values~~ — decided in backlog `#45`,
  see the implementation note after this list: `assigned_translator` is
  the only scope in v1, a reviewer/proofreader scope is Ring 1. The segment revision
  step is built for the tenant's staff (issue #171, `v1-spec.md` §7.12), and `reviser` is
  the second scope (issue #447): read, edit and revise, given by the tenant's staff from the
  project page, refused to the project's translator, never swapped with
  `assigned_translator` by a later grant.
- ~~Whether `vendor-server` is its own deployable service or a route module
  mounted into `@cat-tool/server`~~ — decided in backlog `#48`: routes on
  `@cat-tool/server`, see the §4 implementation note (#48) below.
- ~~Whether `.ctv` is per-account or a single shop-wide file~~ — decided in
  backlog `#46`, see the implementation note after the §5 field list: one
  per **owner** account.
- ~~How a vendor gets an account (signup, an owner's invitation, or only an
  operator)~~ — decided 2026-10-08 (issue #125), see the note after this list:
  an **owner's invitation**, built as backlog `#111`; the operator script is
  all there is until then.

**Decision: how a vendor gets an account (2026-10-08, issue #125).**
A vendor is a platform account with `role = vendor` that an owner puts on
their roster; the question was how that account comes to exist. Three
options, one chosen:

- **Operator-only** (`create-account --vendor`, what exists since `#52a`) is
  kept as the only path for now. It is fine for a pilot with a handful of
  vendors the operator already knows, and costs nothing to keep.
- **Self-signup is rejected.** It needs a public registration endpoint with
  nothing behind it (spam, abuse, a bot filling the roster picker), and
  `v1-spec.md` §4.1a deliberately ships with no registration flow. A vendor
  also has no use for an account until an owner has put them on a roster, so
  an account nobody invited gives them nothing.
- **An owner's invitation is the target**, built as backlog `#111`, not now.
  The owner is the one who knows the vendor, so the invitation is the
  owner vouching for an email, which keeps "the roster decides who is a
  vendor" (`#52a`) true: the invited address becomes an account and a roster
  member in one step, and an account the roster does not list stays invisible
  to every owner. The link is a hashed, expiring, single-use token, so the
  platform stores no password-setting capability in the clear.

Why not build it now: it needs a token store and email delivery, and
`@cat-tool/server` has no mail sender (the SMTP service is
`portal-server`'s), so the card carries a second decision (a sender in the
server, or the link shown to the owner to pass on) that nothing yet forces.
The pilot has no vendor the operator would not create by hand. Cheap to
reverse: the invitation is additive to `create-account`, which stays as the
operator's path, and nothing in the roster or the index changes.

**Implementation note (#111, issue #145), written with the code (2026-10-09).**
The invitation the decision above chose, and the second decision it left to this
card: **the link is shown to the owner to pass on; the server sends no mail.**
`@cat-tool/server` has no mail sender, and sending would be a new outbound data
flow that nothing in the pilot asks for. The cost is that the owner copies a link
into their own mail or chat; nothing else in the design depends on it, so a sender
is additive later (a follow-up issue).

- **A token is a 256-bit random secret kept only as its SHA-256 hash**
  (`generateSessionToken`/`hashSessionToken`, the sessions' way), in
  `vendor_invitation` (platform schema v6). It is returned once, in the response
  that creates it; a lost link is replaced by inviting the address again, which
  withdraws the earlier pending one (logged `invitation.revoked`, `superseded`).
- **The state is derived, not stored.** `invitationStatus` (`vendor-core`) reads
  `accepted_at`, `revoked_at` and `expires_at`: an act outranks the clock, so a used
  link stays `accepted` after its date and a withdrawn one stays `revoked`. A trigger
  makes those columns final once a row is accepted or revoked, so single use is the
  table's property and not a route's habit. A link lives seven days.
- **One refusal for every link that cannot be used**, unknown, used, withdrawn or
  expired: a 404 with one message, so a stranger learns nothing about which tokens
  were ever real. Likewise `POST /api/invitations/:id/revoke` is a 404 for another
  owner's invitation and for a missing one.
- **An address that already has an account is refused at acceptance, never at
  invitation.** Refusing at invitation would let an owner ask which addresses have
  accounts. The invitee is told to sign in; the link stays pending, and what then
  happens is the #187 note below.
- **One transaction makes the account.** `acceptInvitation` creates the `vendor`
  account, writes the `roster_membership` index row and marks the link used together.
  The roster file's own entry is a second file no transaction covers, so it is written
  after, and **mended against the invitations rather than repeated**:
  `bringRosterLevel` adds the vendor of any accepted invitation the roster lacks, after
  an accept and whenever the owner lists their invitations. The index row comes first,
  as `#52a` requires: a failure between leaves a row that shows its account nothing.
- **The invitee is signed in on acceptance** and lands on the vendor feed with the
  owner's roster entry in place (the owner's name for them becomes its display name).
  A password is 10 to 200 characters (`passwordProblem`); the operator script has no rule.
- **Two `/api/` paths answer without a session**, besides login: `POST
  /api/invitations/open` (the address the link was made for) and `.../accept`. They are
  exact paths in one `PUBLIC_PATHS` set, so a route added later is behind the gate
  unless named there. The token travels in the request body and in the link's `#`
  fragment (`#/invite/<token>`), never a path or a query, so no access log, proxy or
  `Referer` header holds it; a test pins that the log holds neither the token nor the
  password.
- **Audit** (`audit-spec.md` §2.5): `invitation.created`, `.accepted` and `.revoked`,
  subject the invitation, in the transaction of the change. `created` and `revoked` have
  the owner as actor. `account.created` names the owner as actor too, because they
  vouched for the account; `invitation.accepted` names the **new account**, because they
  are the one who did it. The invitee's email is in `vendor_invitation` and `account`,
  never in a hashed `detail`. Expiry writes no event: nothing happens when a link's date
  passes, and the status is read from the date.
- **Screens:** `#/vendors` for an owner (the invite form, the link shown once, the
  invitations with Withdraw, the roster) and `#/invite/<token>`, the one screen reached
  without a session.

**Implementation note (#187), written with the code (2026-10-09).**
A vendor who works for one owner is invited by another: the address already has an
account, so acceptance cannot make one (the #111 note). They **sign in as themselves and
join**, which is a membership and no new account.

- **The link alone never attaches anyone to an account.** `POST /api/invitations/join`
  is behind the login gate, not in `PUBLIC_PATHS`, and the signed-in session is what
  proves who is joining: a vendor who knows the password of the account at the invited
  address. If the page only needed the link, anyone holding it, or an owner who guessed
  an address, could put a stranger's account on a roster.
- **Both must hold:** the session's account has the invited address **and** is a vendor.
  A link tried by a session at any other address is the same `InvitationUnusableError`
  (the identical 404) as a link that never existed, so holding a link and trying it from
  an account of one's own teaches nothing. An owner's account is refused with a 409
  (`InvitationRoleError`) and the link stays pending: the roster decides who is a vendor,
  and an owner is not one.
- **Same single transaction, same mend.** `joinInvitation` marks the link used and writes
  the `roster_membership` row together; the roster file's entry is written after by
  `bringRosterLevel`, which already handles a vendor the roster lacks. Joining twice, or a
  vendor the owner had already added by hand, is idempotent at the roster.
- **Audit:** the same `invitation.accepted`, the vendor as actor, its detail marked
  `existing: true`; no `account.created`, because no account was created.
- **The page** keeps one entry point: the invitee types a password for a new account, the
  server answers 409 for an address that has one, and the page turns into a sign-in for that
  address (the address is shown, never typed) which logs in and joins. A failed join signs
  that session out again, so a refused link leaves no session behind.

**Implementation note (#45), written before the code (2026-10-03).**
What `#45` settled that decision 2 left open:

- **A project is named by its owner and its slug, and there is no project
  table.** `ProjectRef` (`db/platform/audit.ts`) is already the platform's
  name for one: the owner's account id and the slug, the two coordinates
  its path is built from. `project_authorization` is therefore
  `(account_id, owner_id, project_name, scope)`, not `(account_id,
  project_id, scope)`: a registry of projects would be a second record of a
  fact the filesystem and the audit log already agree on.
- **`owner` is not a scope and has no row.** An owner's access is that the
  project is in their own storage root; a row saying so would be a second
  source of truth that could disagree with the path. The table holds only
  what an owner has granted to someone else. A grantee is never the owner
  (`CHECK (account_id <> owner_id)`).
- **`assigned_translator` is the only scope in v1.** A reviewer or
  proofreader scope is Ring 1, and when it exists it is a migration that
  widens the `CHECK` with `rebuildTable` (nothing references this table).
  What a scope permits is `core/auth/authorization.ts`, three actions:
  `read` (the project, its files, segments and QA findings), `edit` (save,
  confirm, split, merge, dismiss a finding) and `manage` (everything
  else: settings, memories, glossaries, files, export, pre-translate,
  delete). `assigned_translator` may `read` and `edit`; the owner may do
  all three. Export is the owner's: a file leaving the system is audited
  against the person who sends it, and a translator delivers through the
  assignment (§4), not by downloading.
- **`role` classifies; it never permits.** `account.role` is `owner` (the
  default: owner or PM) or `vendor`, and gates nothing: decision 2 says
  `project_authorization` is what gates, independent of role, and an owner
  can be a vendor on someone else's project. The role is for the vendor
  features that list or offer work (`#46` onward), which need to know who
  is a vendor without reading every grant. The core constants are
  `ACCOUNT_ROLES` and `PROJECT_SCOPES`, each a frozen literal in the
  migration (backlog `#64`).
- **Where the helpers live.** §2 puts "authorization-scope helpers" in
  `vendor-core`, which does not exist until `#47`. They are in
  `core/auth/` instead, next to the credentials: what an account may do to
  a project is about accounts, not vendor business, and the server needs it
  now. If `vendor-core` wants them, moving a pure module is cheap.
- **A project is addressed by `?tenant=<tenant id>`** on the project
  routes, defaulting to the session's own account. A vendor may be on two
  owners' projects with the same slug, so the slug alone cannot name one.
  The route resolves the project from the owner named, then asks the table;
  **no row is a 404, never a 403** (another account's project is "no such
  project", whether or not it exists), and a row whose scope does not allow
  the action is a 403, since the project is theirs to know about. Every
  call site of the opener names the action it needs, so adding a route
  without deciding is a type error.
- **Only the editor routes are reachable by a grantee.** Project detail,
  file segments and QA findings (`read`); saving a target, confirming,
  splitting, merging and dismissing a finding (`edit`). The glossary panel,
  memories, pre-translate and export stay `manage`, owner-only, until a
  card says otherwise.
- **A grantee's edits land in the owner's project, under the grantee's
  actor.** `account:<id>` with their email as label, in the project's own
  log (audit-spec §2.5), so the log says who wrote each target. A confirmed
  segment writes to the project's write-target memory as the owner has set
  it: whether a vendor's unreviewed work should reach a memory is the
  review gate's question (`#51`), not this card's.
- **Grants are audited, and deleting a project revokes them.**
  `authorization.granted` / `.revoked` (already in the platform vocabulary)
  are written in the transaction of the row, subject the project, detail
  `{ grantee, scope }` (an account id is installation-local, not personal,
  audit-spec §2.5). A grant outliving its project would hand a deleted
  project's name, and so its next owner's work, to whoever held it:
  deleting a project revokes every grant on it in the same transaction.
- **No route grants yet.** Granting and revoking are `db` functions; the
  PM-facing route that calls them is `#51`. Until then the table is
  written only by tests, and the enforcement is what this card proves.

## 4. Assignment lifecycle

An `assignment_event`-style append-only history, same pattern as
`portal-v0-spec.md` §2's `order_event`, but with a required actor and
append-only triggers from its first migration (`planning/audit-spec.md`
§8.2): every transition is a row, legal
transitions enforced in `vendor-core` (`transitionAssignment` or
equivalent), not scattered across routes. This is what the job-feed
screens in §7 read from, and — same reasoning as `order_event` — the
hook a future notification-on-every-transition feature needs without a
schema change.

```
                    +-> declined (terminal)
                    |
pool_open -> claimed --> accepted -> in_progress -> delivered -> reviewed
    ^            |            |
    |            +-> declined |
    |                         |
offered -----------------------
    |
    +-> declined (terminal)
```

- `offered`: PM pushed this job to one named vendor (decision 6, direct
  channel). Only that vendor can act on it.
- `pool_open`: PM posted this job to the set of eligible vendors
  (decision 6, pool channel). Any of them can claim it; claiming removes
  it from the others' feeds.
- `claimed`: a vendor claimed a pool job but hasn't yet accepted — kept
  as a distinct state from `accepted` in case claim and accept end up
  needing to be separate steps (e.g. a claim window); collapse the two
  if that distinction turns out not to matter once this is built.
- `accepted` / `declined`: vendor's response to an `offered` or claimed
  `pool_open` job. `declined` is terminal — for a pool job, it does not
  reopen `pool_open` for that vendor but leaves it open for the rest.
- `in_progress`: vendor is working in the segment editor. This is where
  the running payable total (decision 10) is live.
- `delivered`: vendor has finished; payable amount locks (decision 10).
- `reviewed`: terminal. The PM has signed off (a reviser on a grant, issue #447, marks
  segments revised and never moves an assignment). What "reviewed" requires — QA gate, PM read, both — is
  not yet decided; the QA engine's `isBlocking` (`core/model/qa.ts`) is
  the likely dependency, same "one definition of must-not-ship" rule
  the CLI's `qa` command already follows.

**Decided (2026-10-09, Louis): a direct offer never converts to `pool_open`
by itself.** A `declined` direct offer stays declined, and a missed deadline
leaves the job `offered`; the owner chooses the next vendor, or posts the job
to a pool, by a new offer. Reasons, kept with the decision: a named vendor
was a deliberate choice (decision 6), and an automatic repost would put a
client's work in front of vendors the owner never picked, which is a
confidentiality call the owner makes each time, not a default. It is also the
cheapest option to reverse: a per-offer "post to the pool if declined" flag
can be added later without changing what a decline means. What this settles
downstream: a missed deadline is not a decline (it stays `offered`, so the
vendor record counts only answered offers), and a time-driven widening of
offers (issue #155's cascade) is a separate decision, not implied here.

**Implementation note (#47), written before the code (2026-10-03).** The
diagram above leaves four edges to be read off its prose; reading them
once, here, is what `vendor-core/src/assignment.ts` encodes:

- **One state machine per assignment, and an assignment is one job with at
  most one vendor.** A direct offer is born `offered` (one named vendor); a
  pool post is born `pool_open` (no vendor yet). `initialStatus(channel)` is
  the only way in; nothing transitions *into* `offered` or `pool_open`.
- **The legal edges:** `offered → accepted | declined`; `pool_open →
  claimed`; `claimed → accepted | declined`; `accepted → in_progress →
  delivered → reviewed`. `declined` and `reviewed` are terminal. That is
  the whole table; `offered → delivered`, or any move back, throws.
- **A declined claim does not reopen the assignment.** §4's "leaves it open
  for the rest" is about the *job*, not the row: claiming takes the row out
  of the others' feeds (decision 6), so the row has a vendor and is no
  longer pool-open. The rest get a **new `pool_open` assignment** that
  excludes the decliner, which is the repository's act at creation
  (`#48`), not a transition. Keeping this out of the machine is what keeps
  `declined` terminal and the history of each vendor's answer intact.
- **Each edge names who makes it.** `vendor` for every move up to and
  including `delivered`, `pm` for `delivered → reviewed`. The function
  takes the party (`pm` | `vendor`) and a vendor cannot review, nor a PM
  accept on a vendor's behalf: that is a different error from an illegal
  edge, because a route answers one with 403 and the other with 409. It
  is only the *kind* of party: that the vendor is the one named on an offer,
  or the PM is the project's, is the repository's check (`#48`), as the
  portal's `assertCanApprove` leaves "is it this client's order" to its
  route.
- **`reviewed` is reachable and ungated.** What it requires (a QA gate via
  `isBlocking`, a PM read, both) is `#51`'s decision; this card ships the
  state and the edge, as the issue asked, with the gate to be added as a
  precondition beside `transitionAssignment`, never inside it.
- **Not in the machine, because §4 does not decide them:** a PM
  withdrawing an offer or pool post (no `cancelled` state), a missed
  deadline, and a failed direct offer becoming `pool_open`. Each, when
  decided, is a new status (a migration that widens the `CHECK` with
  `rebuildTable`, since `ASSIGNMENT_STATUSES` is frozen into it like every
  closed set) and a row in the table.

**Implementation note (#48), written before the code (2026-10-03).** What
`#48` settled that §4 and §7 left open:

- **An assignment is one job for one project, and lives in the owner's
  `.ctv`.** `assignment` holds the project's slug (the owner is the file's),
  the channel, the status, the vendor (null only while `pool_open`: a
  `CHECK` says so), an optional deadline and the PM's instructions. Scope
  is the whole project, not a file; per-file assignments are a later
  question, and the estimates, preview and tier breakdown §7 wants on an
  offer are `#50`'s read, not stored here.
- **The pool is a set of eligible vendors, kept.** `assignment_pool_member`
  records who may claim a `pool_open` job, and stays after the claim as the
  record of who was eligible. Only a member can claim.
- **`assignment_event` is the log**, as `order_event` is the portal's
  (decision 7 there): `from_status`, `to_status`, a required actor
  (`NOT NULL`, no default) and its label, a note and when, append-only by
  trigger from the first migration (`audit-spec.md` §8.2). It is the whole
  record of a transition; there is no second `audit_event` row for the same
  fact.
- **One function moves an assignment.** `moveAssignment` reads the row,
  asks `vendor-core`'s `transitionAssignment` whether the edge exists and
  whose it is, checks that the vendor acting is the one on the row (or, for
  a claim, a pool member), then makes the move with `UPDATE … WHERE
  status = <the status it read>` and checks one row changed. **That
  conditional `UPDATE`, not the read, is what makes a claim safe**: two
  vendors claiming one pool job at once resolve to exactly one claim and
  one rejection (`AssignmentConflictError`, a route's 409), on one
  connection or two, in one process or two. Everything the other routes do
  (`accept`, `decline`, and the later `start`, `deliver`, `review`) is the
  same function with a different edge.
- **A declined claim reposts the job to the rest.** `#47` kept `declined`
  terminal; the pool job's reopening is done here, in the same transaction
  as the decline: a new `pool_open` assignment with the same project,
  deadline and instructions, `reopened_from` pointing at the declined one,
  and the same pool minus the decliner. Each vendor's answer stays in its
  own row's history.
- **Accepting gives access to the project, and it is not atomic.** On
  `accept` the route grants the vendor `assigned_translator` on the owner's
  project (`#45`), so the editor opens. The assignment is in the `.ctv` and
  the grant in `platform.sqlite`, two files no one transaction spans: the
  move is committed first and the grant, which is idempotent, follows. A
  failure between them leaves an accepted assignment with no access, which
  repeating the grant mends; a reconciliation that does it on its own is
  `#51`'s. The grant is not revoked at delivery here either (`#51`).
- **The routes are the owner's and the vendor's, and addressed the way
  projects are.** The owner (PM) creates an assignment with `POST
  /api/assignments`, on their own roster, naming the project, the channel
  and the vendors by account id. A vendor acts with `POST
  /api/assignments/:id/claim|accept|decline?tenant=<account id>`: the
  roster is the owner's, found by `?tenant=` as a project is (`#45`), and a
  vendor who is not on that roster, or on it but not eligible for that
  assignment, gets the **same 404 as an assignment that does not exist**.
  `GET /api/assignments/:id` answers the assignment as that party may
  see it; the richer offer detail of §7 is `#50`.
- **Not in `#48`:** the roster's own management routes (adding a vendor,
  setting rates: `#51`), the job feed (`#50`), and review's gate (`#51`).
  A roster entry exists today only because something wrote it into the
  `.ctv`.

## 5. Vendor profile fields

Grounded in §7's daily experience and decisions 8–9 above, not a guess:

- **Identity/contact** — name, email (this is an `account` row per
  decision 2, so these may already exist there rather than being
  duplicated into `.ctv`; resolve when the schema is written).
- **Languages** — source/target pairs the vendor works in.
- **Specialties** — tags (legal, medical, marketing, technical, ...);
  free-form initially, controlled vocabulary later if it needs
  filtering/matching (Ring 1).
- **Rate card** — per language pair, a rate for each match tier
  (decision 9): no-match, fuzzy bands, 100%, ICE. Versioned/dated
  (`rate history`, per §2's `db/vendor` responsibilities) rather than a
  single current value, since a rate change shouldn't retroactively
  change what a past delivered job paid.
- **Capacity status** — the available/busy/away toggle plus free-text
  note (decision 8). Vendor-set, timestamped, no history requirement
  beyond "what is it right now" unless a later need for a capacity
  audit trail shows up.
- **Performance history** — read-only from the vendor's own perspective;
  written by whatever QA/review process closes out an assignment (§4's
  `reviewed` state). Not designed yet — depends on §4's open question
  about what "reviewed" actually checks.

**Implementation note (#46), written before the code (2026-10-03).** What
`#46` settled that §3 and §5 left open:

- **One `.ctv` per owner account, never per vendor and never shop-wide.**
  It is the *owner's* roster: the vendors this owner engages and what this
  owner pays them. Per vendor would put one owner's rates in a file the
  vendor can see and another owner can't; shop-wide would put every
  owner's in one file, against the rule that storage is scoped by account
  from the first row (`v1-spec.md` §4.1a) which is what lets opening
  registration later be additive. It lives beside the owner's other files
  (`<storage root>/<account root>/vendors.ctv`) and is the owner's to
  carry, as `.ctm` and `.ctg` are, which is the portability decision 3 and
  decision 4 want. One consequence, recorded not solved: a vendor working
  for two owners has two roster entries, so two capacity statuses. v1 has
  one owner; flipping it everywhere is a later problem.
- **A vendor is a roster entry keyed by its platform account.** `vendor`
  holds the `account_id` (installation-local, like an audit actor id) and a
  display name. **Email is not copied**: §5 asked this be resolved, and a
  second copy of an address is one the account can disagree with. The
  roster shows the display name, falling back to the account's email, which
  the server reads from `platform.sqlite`.
- **Languages are pairs of primary subtags; so are rates.** `en-GB` and
  `en-US` into `de` are one pair and one rate: agencies price by language,
  not region, and a region-keyed rate card would need a row per region for
  the same price. Writes normalise with `primarySubtag`; there is no
  region-insensitive SQL to get wrong (`CLAUDE.md`'s indexed-column gotcha),
  because every one of these tables is one vendor's rows.
- **A rate is a row, never an edit.** `rate_card_entry` is append-only by
  trigger, from its first migration: `(vendor, pair, tier)` with a rate
  and an `effective_from` date. The rate in force at a date is the latest
  entry effective on or before it (`vendorRateAt`). **A new entry may not be
  dated before today, nor before the newest entry already there for the
  same vendor, pair and tier**: otherwise a "newer" row could rewrite what
  a past period paid, which is the one thing §5 says a rate history must
  not do. A job's payable is also locked at delivery (decision 10, `#49`),
  so this is the second wall, not the only one. A mistaken entry is
  corrected by a later one, never by deleting.
- **Money is an integer: `rate_micros`, millionths of a currency unit per
  word**, with the currency beside it. A float would be wrong in the last
  place on a total of tens of thousands of words, and a payable is a
  number a vendor checks against their own.
- **The tier vocabulary is the conventional one, and the owner confirmed
  the fuzzy bands** (2026-10-06, `v1-spec.md` §6.1a). Decision 9 says "no-match /
  fuzzy bands / 100% / ICE" and does not name them: they are `no_match`,
  `fuzzy_50_74`, `fuzzy_75_84`, `fuzzy_85_94`, `fuzzy_95_99`, `exact`
  (100% and repetitions) and `ice` (101%). `RATE_TIERS` in `vendor-core`
  is the one definition, and a pre-translate writes `tm_fuzzy_<score>`,
  which `tierForOrigin` maps onto it. Changing a band later is a migration
  that rebuilds `rate_card_entry` (nothing references it) and a mapping for
  the rows already there.
- **Capacity is one row per vendor, current only** (decision 8: no history
  until a need shows up): `available`, `busy` or `away`, a free-text note,
  when, and who set it (an account id: the vendor's own, or an owner's on
  their behalf). It is not audited: a toggle flipped many times a day is
  not a change that matters, and a log of it is the capacity history
  decision 8 declines to build.
- **Rates and the roster are audited; the `.ctv` has its own
  `audit_event`**, the shared table (`audit-spec.md` §2), in the same
  transaction as the row it describes, actor required: `vendor.added`,
  `vendor.profile_changed` (detail: which of name, languages, specialties,
  never their text, since a name is personal and the detail is hashed) and
  `vendor.rate_set` (the pair, tier, rate, currency and date: a price, not
  a person). A rate is what an owner pays someone; "who set it and when"
  is a question that will be asked.
- **Specialties are free-form tags**, lower-cased and trimmed, as §5 says
  for v1.
- **No server routes in this card.** It is the file and its repositories:
  `createVendorFile`/`openVendorFile` through the shared migration runner,
  and the reads and writes above. `#48` adds the assignment log to this
  file; `#50`/`#51` put it behind HTTP.

## 6. `vendor-server` vs. routes on `@cat-tool/server`

Decided in backlog `#48`: **routes on `@cat-tool/server`.** The surface is
small (five write routes in `#48`, two reads in `#50`, a few in `#51`),
the vendor and the owner share the one process, the one session and the
one editor, and a second deployable would have to re-implement login and
`project_authorization`. `portal-server` is separate because its clients
are not accounts; vendors are. Revisit if notifications or a dashboard make
the surface large (§7 lists both as not designed).

## 7. The vendor's daily experience

The actual point of this component, per §0. Decisions 6–11 above came
from walking through this directly; this section is where they resolve
into an actual flow.

**The core failure this fixes:** being asked to accept a job before
seeing what it actually is. Decision 11 names this as the single
biggest pain point from direct experience across all three roles this
product models — worse than rate ambiguity, worse than unclear status.
An offer that arrives as a bare accept/decline prompt forces a decision
on faith; everything below exists to make that decision informed
instead.

**Login → job feed.** One screen (decision 7): offered jobs needing a
response at the top, active jobs below, recently delivered further
down. A pool-posted job the vendor hasn't claimed appears here too,
distinguishable from a direct offer — the vendor can see both what's
been sent to them specifically and what's generally available to claim.

**Opening an offer (direct or pool).** Before accept/decline/claim, the
vendor sees, per decision 11:

- Deadline and estimated word/segment count
- A preview of the source material
- The TM/glossary match-tier breakdown for the job (how much is
  no-match, fuzzy, 100%, ICE) — this is the same data the running
  payable total will later be computed from, shown here so the vendor
  can judge both effort and pay before committing
- The rate card that applies (decision 9), so the tier breakdown is
  legible as a payable range, not just a percentage split
- Any PM instructions/notes specific to this job — style, terminology,
  client preferences — attached to the offer itself rather than arriving
  separately by email, possibly after acceptance

Deliberately absent: a single precomputed "this job pays $X" number
(decision 10). The vendor has the rate card and the tier breakdown and
can read the total off those directly; the system doesn't collapse it
into one figure at this stage. Revisit if usage shows people want the
arithmetic done for them.

**As built (backlog #52).** The feed is the vendor's home screen and the job
opens at `#/jobs/<owner>/<id>`. The offer shows the tier table and the vendor's
own rates side by side with no total; once delivered, the same screen shows
what locked. Declining asks twice. "Open the project" reaches the owner's
project through the ordinary editor, with owner-only controls hidden.

**As built (backlog #53): a forecast, not a running sum.** Decision 10's
"running total as segments are confirmed" needs each confirmed segment's tier,
and an edit clears it (§7, `#49`). So the editor shows what delivery will lock
(frozen words × the rates at the offer), labelled as such, and reads the locked
figure after delivery. Revisit only if per-segment tiers are ever frozen too.

**As built (backlog #54).** Capacity is on the home screen, above the feed: the
three statuses and a note, saved as they are chosen, one row per roster the vendor
is on. Unset reads "Not set" and is never defaulted to available.

**Accepting.** Moves the assignment to `accepted` (§4). For a pool job,
this also removes it from other eligible vendors' feeds — needs a
concurrency-safe claim (two vendors accepting the same pool job at
once must resolve to exactly one acceptance), a `db/vendor` repository
concern, not a UI one.

**Working.** Vendor opens the real segment editor (`@cat-tool/server`,
authorized via `project_authorization` per decision 1–2 — no separate
vendor editing surface). A running payable total is visible somewhere
in that view, computed live from confirmed segments' match tier × rate
(decision 10) — the implementation detail worth flagging now: this
means the editor UI needs a read on `db/vendor`'s rate card and the
segment-level match-tier data as segments are confirmed, not just at
export time. Capacity status (decision 8) is a toggle the vendor can
flip from anywhere, not tied to any specific job.

**Delivering.** Vendor marks the job delivered; the running total locks
as the final payable amount (§4 `delivered`, decision 10). What happens
between `delivered` and `reviewed` — PM read, QA gate, both — is §4's
open question, not resolved here.

**What this deliberately does not cover yet:** notifications/alerting
when a job is offered or a deadline approaches; the PM-facing side of
posting to the pool vs. pushing directly; performance-history display.
Each needs its own pass once the flow above is validated against real
use, not designed speculatively here.

**Implementation note (#49), 2026-10-03.** The payable is arithmetic over
two inputs kept apart: words per tier (`analyseTierWords`, from a project)
and a rate per tier (`vendorRateAt`, from the `.ctv`, at the offer's date,
so a later rate never moves it). A segment's tier is `tierForOrigin` of the
origin it was pre-translated with and is **only meaningful at analysis
time**, because a translator's edit clears `origin`: decision 10's running
total therefore needs the analysis frozen with the assignment, not re-read
from live segments. A tier with words and no rate is reported unpriced, a
card in two currencies is refused, and an unspaced source language has no
per-word payable until its unit is decided.

**Implementation note (#49b), 2026-10-04.** The analysis `#49` said must be
frozen is: `assignment_analysis` (tier, words > 0) and
`assignment.analysed_at`, v3 of the `.ctv`, written by `createDirectOffer`/
`postToPool` in the offer's transaction and copied to a reposted job. The
table refuses an `UPDATE` or `DELETE` by trigger. The owner's route reads
the project's words by tier at the moment of the offer; the owner's view
carries `{ at, words }`, a vendor's does not yet (`#50`). The rate card to
price it with is the one in force at the offer's date, which the assignment's
`created_at` already records.

**Implementation note (#50), written before the code (2026-10-04).** The
vendor's two reads, JSON only (the screens are `#52`); accept, decline and
claim already exist (`#48`).

- **The feed is `GET /api/assignments?tenant=<id>`**, a vendor's, on the
  roster `?tenant=` names (the owner's own id is not a vendor's feed and gets
  the same 404 as a roster the caller is not on; the owner's list is `#51`).
  Four groups, newest first: `needsResponse` (`offered`, and `claimed`, a
  pool claim not yet accepted), `claimable` (the pool jobs they may claim),
  `active` (`accepted`, `in_progress`) and `delivered` (`delivered`,
  `reviewed`, the latest twenty). `declined` is a vendor's own answer and
  is not a job to act on, so it is not listed.
- **The offer detail is `GET /api/assignments/:id/offer?tenant=<id>`**, for
  the assignee or a pool member, and the same identical 404 for anyone else.
  It carries what decision 11 asks for before an answer: deadline and the
  PM's instructions; the words by tier **from the frozen analysis**
  (`#49b`) with their total as the job's estimated size; a **source
  preview** (the first five translatable segments, each capped at 300
  characters, with the project's translatable segment count); and the
  vendor's **own rate card for the project's pair, as it stood at the
  offer's date** (`vendorRateCardAt`), so the tier words are legible as pay.
  **Deliberately no total:** decision 10's "no single precomputed number".
  An offer made without an analysis has `analysis: null` and says so rather
  than showing a breakdown that was never taken.
- **The preview is the one place a vendor reads the owner's project
  before accepting**, so it is capped, plain text, and reached only through
  the assignment (never a project route, never a grant): a vendor who
  declines has seen five sentences, not the file. A project the owner has
  since deleted gives an offer with no preview, not an error.
- **The rate card is the vendor's own** (a pool job: the requesting
  vendor's), never the roster's.

**Implementation note (#51), written before the code (2026-10-04).** The
owner's side of the lifecycle, and the decision `#47` left to it.

- **The `reviewed` gate is both, and it has no override.** §4 asked
  "QA gate, PM read, or both". Both: only the owner's route moves
  `delivered → reviewed` (the machine already makes `reviewed` the PM's
  edge, so a vendor cannot reach it), **and** the move is refused while the
  project has an issue `isBlocking` calls blocking (`core/model/qa.ts`: an
  undismissed error): one definition of must-not-ship, as the CLI's `qa`
  uses. The refusal is a 409 that says how many. There is **no override**:
  a PM who must close over a blocking issue dismisses it, which is a
  decision logged with its actor (`qa.dismissed`), where an override flag
  would be a second, unlogged way to the same end. The gate is
  `reviewAssignment`'s precondition, beside `transitionAssignment`, never
  inside it (`#47`). Asked of an assignment not yet `delivered` it is the
  machine's 409, not the gate's.
- **Reviewing ends the vendor's access.** `reviewed` is terminal, so the
  `assigned_translator` grant (`#45`, given at accept) is revoked after the
  move commits: two files again, so not one transaction, and
  `revokeProjectAuthorization` is idempotent. A failure between them leaves
  a reviewed job whose translator can still open the editor; the
  reconciliation that mends it (this and `#48`'s accept-then-grant) is not
  built, and is an issue.
- **The owner lists their own assignments**: `GET /api/assignments` with no
  `?tenant` (a vendor's feed names the owner it is on), newest first, in the
  owner's view.
- **The roster's own routes** are the owner's, on their `.ctv`:
  `GET`/`POST /api/vendors` (adding an account that exists and has the
  `vendor` role; the list carries the account id and the display name, never
  an email) and `GET`/`PUT /api/vendors/:accountId/rates` (a rate is a row:
  the `PUT` adds one, with `#46`'s rules). A rate's refusals are 400s.
- **Not here:** a vendor's `start` and `deliver` routes (nothing in `#50` or
  `#51` asks for them; they belong with the running payable and the delivery
  lock, `#53`), withdrawing an offer, and a missed deadline or declined offer
  becoming a pool post (settled in §4: neither does, the owner re-offers).

**Implementation note (#120), written before the code (2026-10-04).** The
vendor's last two moves and what "the payable locks at delivery" (decision
10) means once the inputs are already frozen.

- **Both moves are explicit vendor acts, over HTTP**: `POST
  /api/assignments/:id/start` (`accepted → in_progress`) and `.../deliver`
  (`in_progress → delivered`), through `moveAssignment` like every other
  move, addressed `?tenant=` with the same identical 404 for a stranger.
  `start` is not implied by a first confirmed segment: an act the machine
  already has an edge for, and one the editor's UI (`#52`/`#53`) can call
  when the vendor opens the job, is simpler than inferring it from segment
  writes.
- **What locks is a record, not a number that could change.** The words are
  frozen at the offer (`#49b`) and a rate in force at a date can never be
  rewritten (`#46`), so the amount at the offer's date is already
  immutable. Locking at delivery stores that computation (`assignment_payable`
  and its lines, immutable by trigger) in the delivery's own transaction, so
  what the vendor was shown as final is a row, not a recomputation that
  depends on code and tier mapping staying the same. The words priced are
  the frozen analysis; the rates are those of the offer's date
  (`assignment.created_at`, which for a reposted pool job is the repost's);
  the pair is the project's.
- **A tier with no rate is stored as such, never as zero**: its line has a
  null rate and no amount, and the payable is marked `complete = 0`, so the
  PM reads that the vendor was not fully priced rather than a total that
  silently omits them (`computePayable`'s `unpriced`).
- **Delivery never fails for want of a payable.** An offer made without an
  analysis, a project that has since been deleted (no pair), and a source
  language with no per-word count have **no payable row**: the job is still
  delivered, and `payable` reads `null`. The vendor's work is done; a gap in
  the owner's configuration is the owner's to see and fix, not a reason to
  refuse the delivery.
- **The vendor sees the final amount once it exists**, which is what
  decision 10 asks ("no stage where the vendor does not know what they are
  being paid"): the offer detail carries `payable` (null until delivered),
  as does the owner's view. Decision 10's "no precomputed total" is about the
  offer, before an answer; after delivery the total is a fact.
- **Not decided here, and left to the PM**: whether `deliver` refuses a
  project with blocking QA (the review gate, `#51`, already refuses to close
  over one) and whether it requires every segment translated. Each, if wanted,
  is a precondition beside `transitionAssignment`, never inside it.

**Implementation note (#121), written before the code (2026-10-04).** The
accept and the review each change two files with no transaction between them
(the assignment in the owner's `.ctv`, the grant in `platform.sqlite`), done
as "commit the move, then the idempotent grant or revoke". Repeating an
accept mends a failed grant; **nothing mends a failed revoke**, because
`reviewed` is terminal. The repair is a reconciliation, not a retry.

- **What should exist is derived from the roster.** A vendor's account has
  an `assigned_translator` grant on the owner's project exactly while some
  assignment of theirs on it is `accepted`, `in_progress` or `delivered`; an
  assignment that is `reviewed` or `declined` gives none, and two assignments
  on one project keep the grant while either is active.
- **It governs only the pairs the roster knows.** A grant is reconciled only if
  the roster has at least one assignment for that (account, project); a grant
  the roster has never heard of is not this function's to remove, so a grant
  made for another reason is safe from it.
- **It reports what it did, and names an actor.** The result is the grants it
  added and the ones it removed; each goes through the ordinary
  `grantProjectAuthorization`/`revokeProjectAuthorization`, so each is its own
  `authorization.*` event in the platform's log under the owner's actor. A
  grant it cannot make (an account that no longer exists) is reported as
  skipped, not thrown: one bad row must not stop the rest being mended.
- **It is on demand, the owner's:** `POST /api/assignments/reconcile`. It
  is idempotent, so a run that finds nothing wrong writes nothing. Running it
  on a schedule, or after a failed grant, is for whoever wants it (`#52`'s
  screens can offer it); the routes do not call it themselves, since a repair
  that ran inside the failing step would fail with it.

**Implementation note (#52a), written before the code (2026-10-04).** `#52`'s
screens turned out to need a backend `#50` did not give them: a vendor's feed
is read per owner (`?tenant=`), but a vendor has no way to learn *which*
owners' rosters they are on, and §7 wants one feed across all of them. The
roster is each owner's own file, so the answer cannot be a query.

- **A membership index in `platform.sqlite`** (v5, `roster_membership`:
  `(owner_id, account_id)`), written when an owner adds a vendor. It is a
  **derived index of the rosters, not a second truth**: the roster decides who
  is a vendor, and a membership that has no roster entry behind it shows its
  vendor nothing (the feed finds no vendor on that roster). So it is written
  *before* the roster entry: a failure between the two leaves a harmless
  index row, never a vendor on a roster the index does not know. It records
  no audit event of its own, the roster's `vendor.added` being the act.
- **It is rebuildable.** `reconcileMemberships` derives it from the roster
  (every vendor on it gets a row) and the owner's `POST
  /api/assignments/reconcile` runs it with the grants, which also backfills
  rosters written before the index existed.
- **One feed across owners: `GET /api/vendor/feed`**, the signed-in account's
  own. For each owner whose roster lists them it reads `vendorFeed` and merges
  the four groups, each assignment carrying its `owner` (an account id) and
  `offeredAt`, newest first. An owner with no roster file, or whose roster no
  longer lists the account, is skipped, never an error. It takes no `?tenant`:
  a vendor cannot be asked to name the owners who engage them.
- **`/api/me` says what the account is** (`role`), so the SPA can send a vendor
  to the feed and an owner to their projects without guessing.
- **A vendor account can be created**: `create-account` takes `--vendor`.
  There was no way to make one outside a test. How a vendor *gets* an account
  was decided separately (§3: an owner's invitation, backlog `#111`; the script
  stays the operator's path until then).

**Implementation note (#112, issue #153), written before the code (2026-10-08).**
The owner's side of "locked at delivery": which locked payables are unpaid,
marking one paid, and getting the list out. Tessera moves no money; this is
the record of it.

- **A payment is an event, never an edit of the payable.** `assignment_payable`
  stays immutable by trigger. A new `assignment_payment_event` (vendor schema
  v5) is append-only like `assignment_event`, with a required actor: kind
  `paid` (with the date it was paid) or `reopened` (a correction, no date).
  The state of a payable is its **latest** event: none or `reopened` is
  unpaid, `paid` is paid. Recording a payment on a paid payable, or reopening
  an unpaid one, is a 409, so a wrong date is corrected by reopening and
  paying again, and the log keeps both. The two kinds are a frozen literal in
  the migration (`PAYMENT_KINDS` in `vendor-core`, tied by
  `check-lists.test.ts`).
- **Why not `audit_event`.** `assignment_event` is already "the whole record
  of a transition" in this file, with the actor on the row; a payment is the
  same kind of fact, and putting it in `audit_event` too would be two records
  of one act. The one thing that is not a change to the roster but leaves it
  is the CSV, so **`payables.exported`** is a new `audit_event` action
  (widened by migration, `rebuildTable`): its detail is the row count and the
  digest of the bytes sent, never a name or an amount, as `project.exported`
  records the digest of the document.
- **A date, not a timestamp, and not before the payable.** `paid_on` is a
  `YYYY-MM-DD` the owner states: the day the money moved, which is not the
  day they clicked. It may not be in the future and may not precede the day
  the payable locked (a payment cannot settle what did not yet exist).
- **Totals are per currency and never converted.** A list reports one total
  per currency (and one for a payable with no currency: its tiers had no
  rate, so it is `complete = 0` and 0 owed), split into unpaid and paid. No
  exchange rate exists in this product, and a sum across currencies is a
  number in none. An incomplete payable is **listed with its flag, never
  hidden and never counted as zero owed without saying so**: the owner pays
  what was priced and sees what was left out.
- **The period is the day the payable locked** (`locked_at`), inclusive on
  both ends, optional on both. It is the one date every payable has, and it
  is immutable, so a period's list never moves under a reader once the
  period is over. "Paid in this period" is a different question and not
  asked here.
- **A vendor sees their own record and nothing else**: `GET
  /api/vendor/payments`, across every roster that lists them (the feed's
  shape): per job the locked amount, whether it is paid, the paid date and
  the days from locking to payment. Never another vendor's row, and never
  an owner's total.
- **The CSV is a formula-injection surface.** A project or vendor name that
  begins `=`, `+`, `-`, `@`, tab or carriage return runs as a formula in a
  spreadsheet. `payablesCsv` (pure, `vendor-core`) prefixes such a cell with
  `'` and quotes per RFC 4180; money is written from the integer micros as a
  decimal string, never through a float.
- **Routes, all the owner's own roster** (`openRoster(me)`: a vendor reaches
  nothing): `GET /api/payables`, `GET /api/payables.csv` (`?vendor=<account
  id>&from=&to=&status=paid|unpaid`), `POST /api/assignments/:id/payment`
  (`{ paidOn, note? }`) and `.../payment/reopen`. A vendor and a stranger get
  the identical 404.
- **Not built here:** a payment note shown to the vendor, an email when a payment is
  recorded. (The vendor-confirmed statement came later: the #158 note below.) The routes are
  the contract the screens use.

**The screens (#113, issue #167).** `#/payables` for an owner (a "Pay run" link
in the top bar) and `#/payments` for a vendor. They add no route and no rule;
the decisions worth keeping are in the backlog entry: the CSV is fetched with the
token and saved from a `Blob`, "today" is the UTC date the server counts, an
unpriced payable is "Not priced" and never `0.00`, and the list is read again after
every write so the totals stay the server's.

**Implementation note (#123, issue #157), written before the code (2026-10-09).** What the
scorecard of decision 6's deferred "scoring" is, in its first slice:

- **A record, not a score.** Per vendor, two counts the roster already holds: of the offers a
  vendor answered, how many they accepted (`accepted`, `in_progress`, `delivered`, `reviewed`
  against `declined`); of the jobs they delivered that had a deadline, how many were delivered
  by it. Each is shown as "4 of 5", never as a lone percentage and never merged into one number:
  a rate without its sample size is the thing the card warns against, and a combined score is a
  ranking that nothing here has earned. `vendorRecord` is pure (`vendor-core`) and returns
  `null` rates for an empty sample.
- **Advisory by construction.** Nothing reads the record to filter, rank or exclude a vendor, and
  no screen sorts by it: a small sample, a hard file or a tight deadline set by the owner punishes
  a good vendor, and automated profiling of a person has a GDPR angle (a human decides). The
  Roster says so beside the numbers.
- **A count over the log, never stored** (as an override proposal is, §3 of the glossary spec).
  The inputs are the assignment's status and deadline and the time of its first `delivered`
  event, so the record can never disagree with the history; there is no table and no migration.
  `vendorRecords` reads them in one query for the whole roster.
- **What counts, exactly.** An offer is *answered* once its vendor has accepted or declined it;
  a pending offer, and a pool job nobody claimed, are in no one's sample. A pool job claimed and
  then declined is that vendor's decline, and its repost goes to the rest, so the decliner is
  counted once. *On time* is the first `delivered` event at or before the deadline (both parsed
  as instants); a job with no deadline is not in that sample. A direct offer a vendor ignored
  stays `offered` until someone moves it, so silence is not counted as a decline: recording a
  missed offer is out by design (§4 is settled: a direct offer is never converted by itself, so a
  missed deadline stays `offered`), and would need the owner to mark an offer lapsed, which nothing
  models yet.
- **Owner-only**: the figures ride on `GET /api/vendors` (the owner's own roster); a vendor sees
  none of them, not even their own, in this slice.
- **Not built here, filed as the remainder of #157:** the record per language pair and specialty
  (an assignment names a project, and its pair lives in the project file, not the roster),
  blocking-QA findings per thousand words, rework rounds, and decline reasons (a short enum plus
  an optional note, which needs a frozen `CHECK` and a migration, and a note that stays out of
  the hashed audit `detail`). A sort or filter "when offering" waited on an owner-side offer screen,
  which #434 built; it sorts by nothing (the #123 rule).

**Implementation note (issue #197), written before the code (2026-12-05).** The second slice of
the record, scoped by Louis: the record per language pair, and blocking QA findings per thousand
words. Stack: TypeScript (asked, 2026-12-05: a count over a few hundred rows has nothing for Wasm to
speed up). The #123 rules hold unchanged: counts with their samples, read when asked, advisory only.

- **The pair is frozen on the assignment at offer** (`.ctv` v11, `assignment.src_lang`/`tgt_lang`),
  as the tier analysis is (#116): the project file can be renamed, deleted or changed, and the record
  must not move with it. It is stored as primary subtags, lower-case (`primarySubtag`), the form the
  rate card and the eligibility read already match on, so `en-GB → fr` and `en-US → fr` are one pair.
  Both or neither, never changed once written (a trigger). A repost after a decline copies it. Jobs
  offered before v11 have none: they stay in the vendor's totals and in no pair's line, and the screen
  says how many such jobs there are rather than guessing a pair from a project that may be gone.
- **Blocking findings are counted at delivery, not at review.** The card said "read at review time",
  but review is gated on there being no blocking issue (#51), so at review the count is always 0:
  a PM fixes or dismisses each one first. The figure that says something about the vendor's work is
  what they handed over: `countBlockingQa` read from the project when the vendor delivers, stored in
  `assignment_delivery_qa` (immutable by trigger) in the delivery's own transaction, as the payable is.
  A dismissed finding was a person's ruling that it was not an error, so it is not counted, then or
  later. A project whose QA is deferred and out of date (`QaStaleError`, issue #361), or that cannot
  be read, gets no row: that job is outside the QA sample, never counted as 0.
- **Per thousand words, always beside its counts.** The words are the job's frozen analysis (the
  words the vendor was paid for); a job with no analysis is outside the sample. The screen shows
  "3 blocking findings in 12,400 words (4 jobs)", and the rate per thousand only next to those counts.
  The finding is the project's, not strictly the vendor's: a project shared by two jobs, or an
  error the source already carried, shows up here too. That is one more reason the figure informs a
  person and decides nothing.
- **Where it shows:** the Roster lists, under each vendor, a line per pair they have answered an offer
  in; `GET /api/vendors` carries `recordByPair`; the eligibility read gives each candidate their record
  in the project's pair (`pairRecord`), since that read is where an owner asks who to offer a job to.
  Still owner-only.
- **Not built, filed as issue #423:** the record per specialty (a project has no specialty; the owner
  types one only in the eligibility read, so it would have to be named at offer), rework rounds (no
  state sends a delivered job back yet), decline reasons, and a sort or filter on an offer screen
  (there is none). The first two of those that need no new state are built: see the #423 note
  below.

**Implementation note (issue #423), written before the code (2026-12-08).** The third slice of the
record, scoped by Louis: **the record per specialty, and decline reasons**. Stack: TypeScript (asked,
2026-12-08: counts over the same rows as #197). Rework rounds (a new state after `delivered`) and a
sort or filter on an offer screen (there is none) are left out, filed as issue #427. The #123 rules
hold unchanged: counts with their samples, read when asked, owner-only, advisory only.

- **A specialty is named at offer and frozen on the job** (`.ctv` v13, `assignment.specialty`), as the
  pair is: the project has no specialty of its own, so the owner names one in the offer
  (`POST /api/assignments`, `specialty`), in the same form a vendor's tags are stored
  (`normalizeSpecialty`: trimmed, lower-case, inner spaces collapsed), at most 100 characters. Optional:
  an offer with none stores null, and nothing is refused for a missing or unknown specialty (a record's
  input never gates an offer). A trigger refuses an empty string and any change once written; a repost
  after a decline copies it. The vendor sees the specialty on the job, as they see the instructions.
- **By specialty, like by pair.** `vendorRecordBySpecialty` groups the vendor's jobs by the specialty
  frozen on each, ordered by name (never by figure), and says how many answered offers named none
  (offered without one, or before v13), which are in the totals only. The Roster shows the lines
  under "By specialty" beside "By language pair"; the eligibility read, when the owner types a
  specialty, gives each candidate their record in it (`specialtyRecord`) beside `pairRecord`.
- **A decline may give one reason from a closed list**, approved by Louis (2026-12-08): `no_capacity`
  (busy, or the deadline is too tight), `rate` (the pay is too low), `subject` (outside my field),
  `language_pair` (not my pair), `other`. `DECLINE_REASONS` in `vendor-core` is the one definition; the
  migration writes the list as a frozen literal (`db/check-lists.test.ts` ties the two). It is stored
  in `assignment_decline` (one row per declined job, immutable by trigger), written in the decline's
  own transaction by `moveAssignment`, and only for a move to `declined`. Giving no reason is allowed
  and stores no row; a declined job with no row is "no reason given", never guessed.
- **The note is the event's note, as it already was.** A vendor's move already carried an optional
  note into `assignment_event.note`, which only the owner reads in the job's history; the decline form
  now offers it. It is free text and may hold personal data, so it stays out of `audit_event` and out of
  the webhook body (ids and states only, the #125 rule), and the reason is not added to the webhook
  either.
- **In the record, the reasons are counts of declines.** `VendorRecord.declineReasons` counts the
  declines by reason; the screen reads "Declined 3: 2 no capacity, 1 rate" and names the declines with
  no reason given, so the parts always add up to the declines. A reason says why one job was turned
  down; a vendor who often says `no_capacity` is a busy vendor, not a bad one, and the caveat says so.
  A direct offer left unanswered is still no decline and has no reason (§4, settled).

**Implementation note (#124, issue #190 part 2), written before the code (2026-10-09).** Whether a
vendor editing a project sees the editor's Resources panel (backlog #114), decided by Louis:

- **Yes, without names.** A translator who is matched against attached memories and a glossary
  should be able to see that they exist, in what order they are consulted and which one new work
  is written to. The owner's names for them are a different matter: a client's name is often in a
  memory's or glossary's, and a vendor may not be told who the client is, so the panel never
  shows one.
- **A new read-level route, not wider old ones.** `GET /api/projects/:name/resources` (`read`, so
  an `edit` grant reaches it too) returns two lists in consultation order,
  `{ memories: [{ writeTarget, enabled }], glossaries: [...] }`. It carries **no slug, no id and no
  path**, and the names are not stripped on the client: they are never sent. The owner's
  `/tms` and `/glossaries` stay `manage`, because they also return what only an owner may change.
- **The panel names the rows by position** ("Memory 1", "Glossary 2"), keeps the `writes here` and
  `off` badges, and drops the link to the project page, which a grantee cannot manage. The pure
  row builder is `resources.ts`'s, next to the owner's.
- **Not built here:** reference files (issue #190 part 1), which stay their own card.

**Implementation note (#125, issue #176), written before the code (2026-10-09).** Signed webhooks
for the vendor events, decided by Louis (2026-10-09: yes, vendor events first; the portal's order
events are a later card). This is the first time the server calls a URL a person typed, so the
rules below are the design, not the detail.

- **What is sent, and nothing else.** One JSON body per event with ids and states only:
  `{ id, type, createdAt, assignmentId, from, to, vendorAccountId }` (`payable.locked` carries just
  the `assignmentId`). No project name, instructions, note, email, rate or amount: the receiver
  reads those from the API with its own session, so the webhook cannot leak what the API would not
  show it. `type` is `assignment.<status>` for each status an assignment can enter
  (`offered`, `pool_open`, `claimed`, `accepted`, `declined`, `in_progress`, `delivered`,
  `reviewed`), plus `payable.locked` and `ping` (the test event). A closed list in `vendor-core`,
  a frozen literal in the migration. **`overdue` and `deadline_soon` came after,
  with their clock (the #155 note below)**; an endpoint gets all of them unless it has a filter (the
  issue #206 note below).
- **One roster, one outbox.** An endpoint belongs to the owner's roster (`.ctv`, schema v6): `url`,
  a `secret`, `created_at`. At most three per owner. A delivery is a row in `webhook_delivery`
  inserted **in the same transaction as the `assignment_event`** it reports (`appendEvent` is the
  one place that writes one), so an event that committed is delivered at least once and one that
  rolled back never is. A receiver dedupes on the delivery `id`.
- **The secret is kept, not hashed**, because signing needs it: 32 random bytes, shown once in the
  response that creates the endpoint (as an invitation link is) and never listed again. It sits in
  the roster file beside the rates, which is the same exposure class as the file's other contents.
  Rotating is deleting the endpoint and creating another.
- **Signature.** Headers `X-Tessera-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of
  "<t>.<body>" under the secret>`, `X-Tessera-Event`, `X-Tessera-Delivery`. The timestamp is inside
  the signed text so a replay outside the receiver's window (we document five minutes) fails.
- **The server never trusts a URL it was given.** Two checks, both repeated on **every attempt**
  because DNS can change between registration and delivery (rebinding):
  1. *Shape* (`validateWebhookUrl`, pure): `https` only, no userinfo, no fragment, port 443 or one
     the operator lists, a host name and never an IP literal, at most 2,048 characters. The list is
     `WEBHOOK_EXTRA_PORTS` (issue #457, Louis 2026-12-31): comma-separated, each from 1024 to 65535,
     read by both servers at start (a bad entry stops the server), never set by a tenant. Checked at
     registration and on every attempt with the list in force then, so a port taken off stops its
     deliveries; the sender dials the port it checked, and the shown host carries it when not 443.
  2. *Address* (`isPublicAddress`, pure, and a resolver): the name is resolved once, **every**
     address it resolves to must be public, and the connection is made to the address that was
     checked (the `lookup` hook of the HTTPS request), so what was vetted is what is dialled. Not
     public means loopback, private, link-local, carrier-grade NAT, multicast, reserved and
     documentation ranges, IPv4-mapped and 6to4/NAT64 forms judged by the IPv4 inside them.
  Redirects are never followed (a `3xx` is a failed attempt), TLS is verified against the host
  name, the request times out at 10 s, and at most 2 KiB of the response is read and none is kept
  beyond the status code and a short error class.
- **Retries, then a visible failure.** Any non-`2xx` or error retries after 1 min, 5 min, 30 min,
  2 h and 12 h (six attempts in all), then the row is `failed` and stays listed. A queue of more
  than 500 pending rows for an endpoint refuses new ones (`failed`, `queue full`) rather than
  growing without bound. Delivered rows are pruned after 14 days and failed ones after 30.
- **The dispatcher lives in the server and the queue in the file**, so a restart loses nothing: at
  boot it looks for owners with due rows (one pass over the accounts that have a roster), then a
  timer drains the owners that have work, and a route that moves an assignment nudges its owner
  at once. The HTTP sender is injected, so tests prove the queue, the signature and the address
  rules without a network. Every roster is pruned once a day whether or not it has work, since a
  roster with nothing pending drops out of the drained set; a delivery whose endpoint was removed
  while it was out is taken as cancelled; and a pass the timer or a nudge started reports a failure
  to the log rather than leaving it unhandled (issue #459, the portal's dispatcher's fixes from #425).
- **Audit.** Creating and deleting an endpoint are `audit_event`s with the session as actor
  (`webhook.created`, `webhook.deleted`, a widened CHECK through `rebuildTable`); the URL goes in
  the event's detail only as its host, never the path or query, which may hold a token. A delivery
  attempt is operational state in `webhook_delivery`, not an audited decision.
- **Owner only.** `POST/GET /api/webhooks`, `DELETE /api/webhooks/:id`, `POST
  /api/webhooks/:id/test`, all on the session's own roster; an account that is not an owner gets a
  403. The list shows the host, the counts of pending, delivered and failed deliveries and the last
  status code, never the secret. A "Webhooks" section on the owner's Vendors screen registers,
  tests and removes endpoints and shows the secret once.
- **Where the code lives.** The wire format, signature, URL and address rules are
  `@cat-tool/vendor-core/webhook`, **a subpath and not the package index**: they use `node:crypto`
  and `node:net`, which the SPA, a runtime importer of `vendor-core`, must never bundle (a lint rule
  keeps it out of `web`). The outbox is `db/vendor/webhooks.ts`; the request is
  `server/src/webhook-send.ts`, the one place the server calls a URL a person typed (since issue #425 the
  package `@cat-tool/webhook-http`, which the portal shares).
- **Not built here:** the portal's order events (built later, issue #425, `portal-v0-spec.md` §5a), a
  per-event filter, a manual redelivery of a failed row, and an allow-list of extra ports. The filter and the redelivery came with issue #206 (its note
  below).

**Implementation note (#155 slice: the deadline clock), written before the code (2026-10-10).**
Louis chose the part of issue #155 that needs no further decision: a reminder before a deadline and
an `overdue` notice. Cascading offers stay out (a time-driven widening of who sees a job is its own
confidentiality call, as the 2026-10-09 decision above says), and so does any automatic repost.

- **Two notices, each once per assignment.** `assignment.deadline_soon` fires when the deadline is
  within the owner's reminder lead; `assignment.overdue` fires when the deadline has passed. Both are
  webhook events (the only outbound channel the server has; there is no mail sender, issue #188) on
  the existing outbox, with the same body shape: `from` is null and `to` is the status the job is
  in, which is how a receiver tells a late `offered` from a late `in_progress`.
- **What counts as late.** A job with a deadline that is still `offered`, `pool_open`, `claimed`,
  `accepted` or `in_progress` at that instant. `delivered` and `reviewed` are done and `declined` is
  the vendor's answer, so none of them is late. An unanswered offer past its deadline is overdue: it
  stays `offered` (the 2026-10-09 decision), and the notice is how the owner finds out to re-offer.
  The deadline compared is the one the job carries (a re-offer is a new assignment with its own).
- **A notice is a row, so it fires once and survives a restart.** `assignment_notice
  (assignment_id, kind)` is unique; the clock inserts the row and queues the deliveries in one
  transaction, so a crash between the two can neither lose a notice nor repeat one. Nothing is held
  in memory that a restart would forget: the next pass derives what is due from the assignments.
  A notice with no endpoint registered is still recorded, so adding an endpoint later does not
  replay old lateness.
- **The reminder is configurable, and off is a value.** `notice_setting` holds one row at most,
  `reminder_lead_hours`; no row means 24, `0` means no reminders, the ceiling is 720 (30 days). It is
  absence-based like `qa_rule_setting`, so an existing roster changes nothing. A job offered inside
  its own lead (a 6-hour job offered with a 24-hour lead) gets no `deadline_soon`: the owner set that
  deadline knowing it, and a reminder at the moment of offer is noise. `overdue` is not configurable.
  Changing the lead is an audit event (`webhook.reminder_changed`, from and to).
- **The clock lives in the dispatcher.** Each pass, for an owner whose next notice time has come
  (kept per owner in memory, recomputed after a pass and whenever a route moves an assignment), it
  runs `fireDeadlineNotices`. At boot the same scan finds the owners with a deadline ahead, so no
  owner's roster is opened every tick for nothing. The pure rules (which notices an assignment is
  due, and when the next one is) are `vendor-core/src/deadline.ts`.
- **The vendor is not messaged.** The vendor sees the deadline in their own list; a reminder to the
  vendor needs a channel the server does not have. **Not built here:** cascading offers, reminders to
  vendors, per-event filters (built later, issue #206), and a badge on the owner's list for a late job.
- **Where the code lives.** The rules are `vendor-core/src/deadline.ts`; the tables (`.ctv` v7) and
  `fireDeadlineNotices`/`nextNoticeAt`/`setReminderLead` are `db/vendor/deadlines.ts`; the clock is in
  `WebhookDispatcher` (`server/src/webhooks.ts`), with `GET/PUT /api/webhooks/reminders` (owner only,
  `leadHours` a whole number from 0 to 720).

**Implementation note (issue #429: cascading offers), written before the code (2026-12-12).** Louis
chose this card, TypeScript, and the shape (2026-12-12): a cascade's widening is worked out when it is
read, never stored or scheduled.

- **A cascade is a pool post whose members come in groups.** The owner names two to four groups of
  vendors (`MAX_CASCADE_GROUPS`) and one wait, a whole number of hours from 1 to 168
  (`MAX_CASCADE_WAIT_HOURS`), on that post and never as a default: the 2026-10-09 decision holds,
  since nothing widens that the owner did not list at the offer. Group 1 may claim at once; group *k*
  from the post's time plus (*k* − 1) waits. Earlier groups can still claim. The groups are disjoint,
  and a group that would open after the job's deadline is refused at the post (a 400), since it could
  never claim.
- **Each member row carries its group and the instant it opens** (`.ctv` v14:
  `assignment_pool_member.cascade_group` and `opens_at`, both null on a plain post). An instant, not a
  wait, so a decline's repost (#48) copies the rows as they are and the cascade carries on where it
  was, rather than starting again from the repost.
- **Before its group opens, a vendor is not in the pool.** The claim, the vendor's feed, the vendor's
  read of the job and the offer detail all ask `isPoolMemberOpen` at the server's clock; until then a
  group-2 vendor gets the same 404 as a stranger, so nothing tells them a job is waiting for others
  first. The rule is `poolMemberOpen` (`vendor-core/src/cascade.ts`), one definition. Since nothing
  is written when a group opens, a restart can neither lose a widening nor repeat one, and no timer
  holds one.
- **A cascade refuses a claim after the deadline** (a 409), as the card asked (Smartcat's own docs note
  that a cascade does not check the deadline). A plain pool post is unchanged. Capacity is not checked:
  only the client's pool is a gate (#403), and every vendor of every group is checked against it at
  the post, with the same override.
- **The owner sees the groups**: the owner's view of an assignment has `cascade`, each group's
  vendors by account id and when it opens, or null for a plain post. No webhook fires when a group
  opens (nothing is written then); the post's own `assignment.pool_open` event is unchanged.
- **Not built:** an offer screen (none exists, so a cascade is posted through the API, as a rework is),
  a different wait per group, and telling a vendor by mail that their group opened (no mail sender,
  #188).

**Implementation note (issue #427: a rework round), written before the code (2026-12-11).** Louis
chose this card, TypeScript, and the shape of a round (2026-12-11): the job is reopened for the same
vendor, and what it pays does not change. The issue's other item, a sort when offering, waits for an
offer screen and stays out.

- **A round is one new edge, `delivered → in_progress`, made by the PM** (`TRANSITIONS` in
  `vendor-core/src/assignment.ts`). No new status, so no migration of any status list: the
  `assignment_event` row says `from_status = 'delivered'`, and that row is the round. The webhook
  is the `assignment.in_progress` event the move already sends, with `from: "delivered"`, which is
  how a receiver tells a round from a start.
- **The PM says why, and only the vendor and the PM read it.** The note is required (the vendor
  cannot redo what nobody named), at most 2,000 characters, kept in `assignment_event.note` like a
  decline's note: never in `audit_event` or a webhook body. The vendor's view of a job carries the
  number of rounds and the latest note, for the job's own vendor only: a pool member who did not
  claim the job can still open it, and reads no round (found in review on the PR).
- **What the job pays locked at the first delivery and stays locked.** A rework is part of the job,
  not a second one: a later delivery locks no payable and counts no QA (`deliverAssignment` reads
  whether a `delivered` event came before this one). The QA count in the record stays the one from
  the first delivery, as the on-time count does, so a round never improves a vendor's figures after
  the fact; the round itself is what shows.
- **The vendor keeps access**: the grant follows `accepted`, `in_progress` and `delivered` alike
  (`reconcileAssignmentGrants`), and only the review revokes it. A round after the deadline shows
  the job as overdue to the vendor (issue #209's state): the deadline has passed and a round sets no
  new one. The owner's deadline notices fired once and do not fire again.
- **The record counts rounds over deliveries**: of the jobs delivered, how many came back at least
  once, and the rounds in all, always with that sample (`reworked`, `reworkRounds` on
  `VendorRecord`). A job in a round still counts as delivered, since it was: its first delivery is
  what the on-time and QA counts read. Advisory like every other count: a hard file or a client
  who changed their mind is not a bad vendor, and nothing sorts or excludes by it.
- **Where it is**: `POST /api/assignments/:id/rework` (owner only, as the review is, `{ note }`), the
  rework count in `db/src/vendor/record.ts`, the label on the Vendors screen and the note on the
  vendor's job screen. The owner has no screen for an assignment yet, so the round is sent through
  the API, as a review is today.

**Implementation note (issue #209: the vendor's reminder, in the app), written before the code
(2026-12-10).** Louis chose this card, TypeScript, and the in-app half only (2026-12-10). The issue's
other half, cascading offers, is not built: it waits, as the issue says, for an owner with a real pool
to ask, and is filed on its own as issue #429. A reminder by mail waits for a mail sender (#188).

- **The vendor's reminder is a state on the job, read when the list is read, never a message.** Every
  job a vendor sees carries `deadlineState`: `overdue` once its deadline has passed, `due_soon` inside
  the owner's reminder lead, else null. It is `deadlineState` in `vendor-core/src/deadline.ts`, the
  same file and the same rules as the owner's notices: only a job that can still be late
  (`canBeLate`), the lead from `notice_setting` (0 is off, and then nothing is `due_soon`; `overdue`
  is not configurable), the deadline the job carries. Nothing is stored, so it cannot disagree with
  the clock, and nothing is sent.
- **One difference from the notice, on purpose.** The owner's `deadline_soon` is skipped for a job
  offered inside its own lead, because a notice at the moment of offer is noise. A marker on a list
  is not a notice, and a job due in six hours is due soon to the person doing it, so `due_soon` has
  no such exception.
- **The list puts the urgent jobs first in each of its groups**: overdue, then due soon, then the
  rest in the order they were (newest offer first). The groups keep their order (what needs an
  answer first), and the sort is the SPA's (`byUrgency`, `web/src/jobs.ts`), so the feed's JSON
  order does not change. The job's own screen shows the same state beside its deadline.
- **The owner sees it too**, because the owner's view of a job is the vendor's plus more; a badge on
  the owner's list is not built here.
- **The clock is the server's**, the dispatcher's injected one (`webhooks.now`), so a test moves both
  the notices and the marker with one clock.

**Implementation note (issue #206: an event filter per endpoint and a manual redelivery), written
before the code (2026-12-05).** Louis chose this card and TypeScript (2026-12-05). Of the issue's five
items, `assignment.overdue` was already built by the #155 note above; the portal's order events and
ports other than 443 are left for a later card (below), since the first needs the portal's own outbox
and the second widens what the server will dial.

- **A filter is a list of event types per endpoint, and absence-based.** `webhook_endpoint_event
  (endpoint_id, event_type)` (`.ctv` v12): no rows is every event, as before, so no existing endpoint
  changes; rows are the only events that endpoint is sent. The types offered are every event but
  `ping` (`WEBHOOK_FILTERABLE_EVENTS`): a test is sent because the owner asked for it on that
  endpoint, so no filter stops it. An empty list is refused (removing the endpoint is how to stop
  everything), and so is an unknown type; the list is stored once per type whatever order it came in.
- **The filter decides at queueing, never at sending.** `enqueueWebhook`, inside the transaction of
  the event, skips an endpoint whose list does not hold the event's type. A change applies to events
  from then on: a row already queued is sent as it was queued, so a filter can never strand a
  delivery half-way through its retries.
- **The owner sets it at registration or later.** `POST /api/webhooks` takes an optional `events`
  (absent or null is every event), and `PUT /api/webhooks/:id/events` replaces it whole. A change is
  `webhook.events_changed` with the old and new lists (null for every event); a registration with a
  list carries it in `webhook.created`'s detail. Event types are names from a closed list, so the
  detail holds nothing personal.
- **A redelivery sends a failed row again, as the same delivery.** Only a `failed` row can be sent
  again. It goes back to `pending`, its attempts start again from 0 (the full retry schedule), and it
  is due at once. Its id and body are unchanged, so a receiver that did get it after all dedupes it
  as it would a retry; the signature's timestamp is taken at sending, so it is fresh. The filter does
  not apply: the owner is sending again what was queued under the rules of its time.
- **One row or all of an endpoint's failed rows**, `POST /api/webhooks/:id/redeliver` with an
  optional `delivery` id. The pending ceiling (500 per endpoint) still holds: "all" sends the oldest
  failed rows first, as many as fit, and answers how many were sent again and how many are left; a
  single row with no room is a 409. A row pruned after 30 days is gone and cannot be sent. Logged as
  `webhook.redelivered` with the endpoint, the count, and the delivery id for a single row (a random
  id, never a name or a body).
- **The owner sees what failed.** `GET /api/webhooks/:id/failed` lists the 50 newest failed rows:
  delivery id, event type, the assignment it is about, when it was queued and given up on, attempts,
  last status and the short error class, never the body or the URL. The Webhooks section shows them under an endpoint that has failures,
  with "Send again" per row and for all of them, and a choice of events per endpoint.
- **Owner only, as the rest.** The three new routes are on the session's own roster behind the same
  `webhooks` role check; a missing endpoint and another tenant's are one 404. A delivery id from
  another endpoint is the same 404 as a missing one (the row is found by endpoint and id together).
- **Not built here, filed as issue #425:** the portal's order events (their own outbox in the
  portal's file, never the roster's) and an allow-list of ports other than 443, each only on a
  stated need.

**Implementation note (#156 slice: the eligibility read), 2026-10-10.** Louis chose the part of issue
#156 buildable from data the roster already holds, and **advisory** over enforced.

- **A read that filters nothing.** `GET /api/vendors/eligibility?project=&specialty=` answers, for the
  caller's own project and roster, who fits and who does not with the reasons. An offer or a pool post
  still goes to anyone on the roster. Reason: a stale toggle or a missing tag would otherwise silently
  exclude the right vendor, and the answer to a wrong exclusion must be "offer anyway", not "edit the
  profile first". So the excluded list is always in the response, never dropped.
- **The reasons** are `language_pair` (the project's pair by primary subtag, direction mattering; a
  vendor with no declared pair fits nothing), `specialty` (asked only when the owner names one, compared
  as a stored tag is), `busy` and `away` (the capacity toggle, decision 8; "never set" is unknown, not
  busy). A vendor can have several. The rule is pure, `vendor-core/src/eligibility.ts`; `assessRoster`
  (`db/vendor/eligibility.ts`) loads each vendor's profile and capacity for it. A project carries no
  specialty of its own, so the tag is the owner's to type.
- **Not built, still #156:** vendor time off (built later, the time-off note below). Enforcing at offer
  time stays open until a pilot owner asks for it (now issue #403). No screen
  yet either (the offer screens are not built). The client allowlist is the next note.

**Implementation note (#156 slice: the project's portal client and a client's pool), 2026-10-10.** Louis
chose to link a project to a portal client first, which also unblocks the margin report (#154).

- **A project carries an optional portal client id.** `portal_client_setting` (project schema v13), one row
  at most, **absence-based** like `fuzzy_setting`: no row is "not for a portal client". It is a number the
  owner types (`GET/PUT /api/projects/:name/portal-client`, `manage`, `{ clientId }` a positive whole
  number or null), logged as `project.setting_changed` with key `portal_client`. **It is never checked
  against `portal.sqlite`**: that is another file, often another process, and the CAT server must not
  reach into it. A wrong id matches no pool, which is no restriction, the safe direction. It is
  per-project, not per-order, so a margin report that needs the order will want a second link (the
  order or a project's order id), which is #154's to decide.
- **A client's pool is an allowlist of roster vendors.** `client_pool_member (portal_client_id, vendor_id)`
  (`.ctv` v8), **absence-based**: a client with no rows restricts nobody. `GET /api/client-pools` and
  `PUT /api/client-pools/:clientId` (`{ vendors }`, account ids, the whole set replaced) are the owner's
  own roster only; an account that is not on it is one 400. One `client_pool.changed` per real change in
  the roster's own log, the vendor ids that joined and left (a roster number, never a name). A blocklist
  was not built: an allowlist is what XTRF's restricted pool is, and an empty list already means "no rule".
- **Still advice.** A project with a client whose pool is non-empty gets `not_in_client_pool` on every
  vendor outside it, in the same eligibility read. It is not a gate: the offer and the pool post are
  unchanged, so enforcing the pool at offer time is the same open question as for the other reasons.
  The reason is pure (`vendor-core/src/eligibility.ts`, `inClientPool`); `assessRoster` takes the project's
  `portalClientId` and loads the pool.

**Implementation note (#156 slice: vendor time off), 2026-11-23.** Louis picked the last slice of the card
and chose TypeScript over Rust/Wasm (asked first). The decisions the earlier note left open, made here as
cheap and reversible:

- **The vendor sets it, per roster, as they set their capacity.** `time_off (vendor_id, starts_on, ends_on)`
  (`.ctv` v9), calendar days with both ends included, checked by the schema (`ends_on >= starts_on`) and
  by `parseTimeOff` (real dates, at most 20 periods, never repaired). `PUT /api/vendor/time-off?tenant=`
  replaces the whole list (`{ timeOff: [{ from, to }] }`), the vendor's own on that roster only, and is
  **not audited**, for decision 8's reason: a list someone edits as plans change is not a change that
  matters, and a log of it is the capacity history decision 8 declines. Periods that have already ended
  are dropped on save and not listed, so the list cannot grow with the past. An owner cannot set it.
- **It shows as a reason, `time_off`, in the same advisory read.** The job's days are today to its
  deadline: `GET /api/vendors/eligibility` takes an optional `deadline` (a date, or an instant read as its
  day), and with none the job is today alone, so time off that covers today is still named. The answer
  now says which `window` it compared. A period that shares one day with the job is enough; it sits beside
  `busy` and `away`, since a vendor can be available today and off next week, which a status cannot say.
- **The vendor sees and edits it on the availability panel** of their home screen, under each roster's
  status: the periods still to come, each removable, and two date fields to add one. The owner sees it
  only as a reason in the eligibility read (no offer screen exists yet).
- **Still advice.** Nothing refuses an offer for it. Whether any reason should ever refuse one (the client's
  pool first) became issue #403, decided below.
- **"Today" is the server's UTC date.** A vendor whose time off starts tomorrow in their own time zone may
  see it named a few hours early or late. Not worth a time zone per vendor until someone notices.
- The calendar-date check moved from `portal-core` to `core/model` (`calendar.ts`), one definition for the
  portal's due dates and this; `portal-core` re-exports it.

**#403 note (2026-11-24): a client's pool holds at offer time; every other reason stays advice.**
Louis chose this of three options (every reason advice; the pool only; several reasons with an
override). A pool is the owner's own standing rule for one client, often for confidentiality, so an
offer outside it is more likely a mistake than a judgement; a capacity toggle, a time-off entry or a
language tag is a hand-set value that goes stale, so those still only inform.

- **What is refused.** `POST /api/assignments` reads the project's portal client
  (`portal_client_setting`) and that client's pool. A direct offer or a pool post naming any vendor
  outside a non-empty pool is a 409 whose body lists them (`outsideClientPool`, account ids, as the
  request named them), and nothing is written. A project with no client, a client with no pool, and an
  offer inside the pool are unchanged.
- **The override is explicit and logged.** `overrideClientPool: true` (a boolean; anything else is a
  400) lets the offer through and writes `client_pool.overridden` to the roster's `audit_event` in the
  offer's own transaction: the assignment, the client and the vendor ids left out, never a name. An
  override that lets no one through (everyone was in the pool) logs nothing.
- **Where it lives.** The rule is `outsideClientPool` (`vendor-core/src/eligibility.ts`); it is held in
  `createDirectOffer` and `postToPool` (`db/vendor/assignments.ts`, `clientPool`, `ClientPoolError`),
  not in the route, so a later caller gets the same check. Omitting `clientPool` checks nothing (a
  project that is no client's work); the server always passes it. `.ctv` v10 widens the action list.
- **Not built:** an offer screen to show the refusal and tick the override (no offer screen exists), and
  a check on the pool changing after an offer (an offer made inside the pool stays valid). The
  eligibility read still lists `not_in_client_pool` like the other reasons.


**#154 note (2026-12-14): the margin report, a price the admin types against the locked pay.**
Louis chose this card, TypeScript (asked first), and the shape: the client's price is typed on the
project, as the portal client number is, and a report sets it against the pay that locked at delivery.
The estimated pay per vendor at offer, the card's other half, waits for an offer screen (issue #434).

- **The price is typed, never read from the portal.** The CAT server must never read `portal.sqlite`, and
  a project is linked to a portal client, not to an order (the #156 note). So an admin types what the
  client pays for the project: `client_price_setting` (project schema v26), one row at most,
  **absence-based** (no row is no price), an amount in integer micros (0 or more) and an ISO 4217 code
  (`isCurrencyCode`). `GET/PUT /api/projects/:name/client-price` (`{ amountMicros, currency }`, or null
  to clear); a change is one `project.setting_changed` with key `client_price`, from and to.
- **The margin is the price less the pay that locked, in the price's currency, and nothing is
  converted.** The pay is every `assignment_payable` of the project's assignments in the tenant's roster
  (matched by the project's name), summed per currency. A payable in a currency other than the price's
  leaves the margin unset (`currency_mismatch`), and the pay is still listed per currency. A payable with
  no currency (no tier had a rate) owes nothing and blocks nothing. A payable missing a tier's rate is
  counted as incomplete, and the margin is shown with that flag, since it is then too high. A job not
  delivered yet has no payable: it is counted as open, and the margin is provisional until it is.
  A rework round changes nothing, since pay locks at the first delivery (#427).
- **Totals are per currency of the price**, over the projects whose margin is set; a project with no
  price or a currency mismatch is counted apart, never folded in. The rule is pure
  (`vendor-core/src/margin.ts`), so the screen never subtracts.
- **Only an admin sees a price or a margin.** A new tenant action, `margins`, admin only: a pm gets the
  403 the other admin routes give, a vendor an empty report, and neither route opens through a grant (a
  `?tenant=` naming another tenant is a missing project's 404). `GET /api/margins` lists every project of
  the tenant with its client number, pair, price, pay and margin. The Margins screen sets the client
  number and the price on each project.
- **Not built:** a link to the portal order (a second process's file), and any margin by vendor (a
  vendor's record is counts, never money, #197). The pay estimate per vendor at offer is the #434 note.

**#158 note (2026-12-19): a statement of locked payables the vendor confirms or disputes.** Louis chose
this card, TypeScript (asked first) and the scope: the statement alone. Self-billing (a per-vendor flag
backed by an agreement) and a structured e-invoice are left out, since tax rules on both vary by country
and neither is a claim this product makes yet.

- **A statement is a frozen list of payables, never an amount.** The owner issues one per vendor and
  period (`payable_statement`, `.ctv` v15): every locked payable of that vendor whose lock day falls in
  the period and that is on no live statement. Its lines (`payable_statement_line`) are the assignment
  ids and are immutable by trigger, and each payable is itself immutable (#51b), so a statement's
  amounts cannot move after it is issued. Its totals are read when asked, per currency and never
  converted (`totalsByCurrency`, the ledger's), with an incomplete payable flagged, never hidden. A
  period is two dates, the end no later than today; a period with nothing to state is refused.
- **A payable is on one live statement at most**, held by a trigger on the line, not by the route: a
  withdrawn statement frees its payables to be stated again.
- **The state is the latest event, and the log is append-only** (`payable_statement_event`, with a
  required actor, the payment events' way). `issued` is the statement's own row; then the vendor
  `confirmed` or `disputed` it (a dispute needs a note), and the owner may `withdraw` an issued or
  disputed one. Confirmed and withdrawn are final: a correction is a withdrawal and a new statement.
  `statementMove` (`vendor-core/src/statement.ts`) is the one place the moves and who makes them are
  checked.
- **What it is, and is not.** A confirmation is the vendor's statement that the amounts are right, kept
  with who and when; it is not an invoice, a tax document or a payment. Payment stays the ledger's
  (#112): a line shows its live payment state beside the frozen amount.
- **Who sees it.** The owner's staff list, issue, read and withdraw on their own roster (the payables'
  reach); a vendor sees and answers their own statements across every roster that lists them (the
  payments' shape), addressed `?tenant=`; anyone else gets the stranger's 404. A dispute note is the
  owner's and the vendor's, and stays out of `audit_event`.
- **Exports.** The CSV is `ledgerCsv` over the statement's lines, logged as `payables.exported` with the
  statement's id, a count and a digest. The document is a printable page in the SPA (the portal quote's
  way: no PDF library).
- **Routes and screens.** The owner's: `GET /api/statements[?vendor=<account id>]`, `POST /api/statements`
  (`{ vendor, from, to }`), `GET /api/statements/:id`, `GET /api/statements/:id/csv` and
  `POST /api/statements/:id/withdraw`, on the screens `#/statements` (list and issue) and `#/statements/<id>`
  (the printable copy: the browser's print, the shell hidden by print styles and its screen height and scroll released so a long statement runs onto further sheets, issue #443). The vendor's:
  `GET /api/vendor/statements` and `POST /api/vendor/statements/:id/confirm|dispute?tenant=`, as a section of
  `#/payments`. The vendor's view carries no staff label. A statement is named by its id, which only means
  something in its own roster, so a probe from another tenant meets the stranger's 404.
- **Not built:** self-billing, an e-invoice, a webhook for a statement's events, and mail to the vendor
  when one is issued (#188).

**#434 note (2026-12-17): the offer screen, with each vendor's pay estimate and, for an admin, the
margin.** Louis chose this card and TypeScript (asked first). There was no owner-side offer screen, so
the card builds one: `#/p/<project>/offer`, linked from the project's files, owner staff only.

- **One read, `GET /api/vendors/estimates?project=`**, beside the eligibility read it sits next to. The
  project's tier words are analysed once per read by the `project.analyseTiers` job, awaited, never
  inline; each roster vendor's rate card is then priced over them with `priceTierWords`, the function
  the payable at delivery uses, at today's date (the offer's date when it is sent now). So the
  estimate is the payable the job would lock if the words did not change before delivery, and nothing
  more: a segment confirmed before the offer changes the frozen analysis, so the estimate is advice.
- **Advice, never a gate.** It filters and refuses nothing, and the offer goes through the existing
  `POST /api/assignments`, client pool and its override included. A vendor with no rate for a tier the
  job has is listed with that tier named (`no_rate` when nothing is priced, `incomplete` otherwise); a
  vendor whose tiers are in two currencies for the pair is `mixed_currency`, the error delivery would
  raise, and never summed.
- **Nothing is converted.** The margin is `projectMargin` (the #154 rule) over the one estimate, so a
  pay in another currency than the price is `currency_mismatch`, and an incomplete estimate gives a
  margin flagged as too high. `offerEstimate` (`vendor-core/src/estimate.ts`) is the one definition;
  the screen only words it (`web/src/offer-view.ts`).
- **Only an admin sees the price or a margin** (`margins` in `tenantRoleAllows`). The route sends the
  `price` key only to an admin and leaves every margin null for a pm, who still sees the pay estimate
  and makes the offer. Nothing opens through a grant: the read is the session's own tenant's, and a
  vendor or another tenant's project is a missing project's 404.
- **A language written without spaces has no per-word estimate** (`perWord: false`), as delivery
  prices none: the words cannot be counted, so the screen says so instead of showing zero.
- **The owner's screen shows one total per vendor; the vendor's does not.** Decision 10 keeps the
  vendor's offer to the tier breakdown and their rate card; this screen is the owner's choice of
  vendor, so it shows the total each would cost. The vendor's record is shown as its counts beside it,
  and nothing is sorted or filtered by it (the #123 rule).
- **The fit follows the deadline the owner picks** (issue #439, found by review after merge): the
  eligibility read is asked again with the chosen date whenever it changes (`eligibilityPath`), so time
  off before the deadline is named, not only time off today. The estimate does not depend on it.
- **Not built:** a pool post from this screen (a direct offer only), a cascade, a per-vendor deadline,
  and an estimate that follows the words as segments are confirmed after the offer.

**#436 note (2026-12-17): a slug the roster names stays taken.** An assignment names its project by slug
(`assignment.project_name`), and deleting a project removes its file and its grants but never a roster
row, which is the roster's history. So a new project under the old slug would have inherited the old
jobs: their locked pay in its margin (#154), the review checking its QA, and, worse, a vendor accepting
an old offer (or `reconcileAssignmentGrants` mending one) would have been granted the new project.
Every one of those reads the slug, so the fix is at the one place a slug is given out: creating a
project is a 409 while any assignment on the tenant's roster, in any status, names it
(`rosterNamesProject`). The two other shapes the issue named were weighed: a stored project
incarnation on each assignment needs a `.ctv` migration and leaves older rows matching nothing, and a
read-side filter by creation date would have to be repeated in every route that meets a job and its
project (seven today), so the next route would forget it. The cost is that a name once given to a job
is not reused; an owner picks another, and a name no job was on is free as before. Another tenant's
roster blocks nothing, since slugs are per tenant.

**#449 note (2026-12-23): revision errors in the record, counted and scored.** Louis chose on 2026-12-23
counts plus a weighted score, in TypeScript. This is the one place the #123 rule "a record, not a score"
gives way, and only so far: the record gains **one** score, the revision errors', always printed after
the counts, the points and the words it is made of; every other line stays a count with its sample. What
a revision error is and how it is recorded is `v1-spec.md` §7.14. For the record:

- **Counted at the PM's sign-off, frozen in the roster.** `reviewAssignment` counts the project's errors
  recorded after the job's first delivery and up to the sign-off and writes them, by category and
  severity, in the sign-off's own transaction (`assignment_revision_count`, `assignment_revision_error`,
  `.ctv` v16, immutable by trigger). The project's errors can be withdrawn later; the job's count cannot,
  so the record never changes under a signed-off job. A job with no count row (not signed off, or before
  v16) is outside the sample; one with a count row and no errors is in it with none.
- **The score is read, never stored.** `revisionScore` weighs the summed counts by the tenant's current
  weights over the frozen words of the counted jobs, per 1,000 words; `scoreRecord` adds it and whether
  it meets the pass mark to each record the server sends. Changing the weights rereads every vendor
  under the new rule, which is the point: one rule for all at any moment.
- **The weights and the pass mark are the tenant's** (`error_scoring_setting`, absence-based, defaults
  1, 5 and 10 with no pass mark, Tessera's choice from no standard). An admin sets them (`scoring`); the
  change is `vendor.error_scoring_changed`. A pass mark is shown beside the score and gates nothing.
- **Advisory, as the rest of the record.** Nothing sorts, filters or excludes a vendor by the score; the
  Roster says beside it that one reviser's reading of one job is a small sample and that the weights are
  the tenant's.

**#335 note (2026-12-25): a per-job process record, read from the logs.** Louis chose this card and TypeScript on
2026-12-25. For one job, the process it went through, put together when asked from what is already recorded and
never stored as a second copy: `assignment_event` in the roster, `audit_event` and the revision marks in the
project, and the counts frozen at delivery and sign-off. It is the record a tenant shows an auditor that its
process ran; **it proves nothing about Tessera and makes no ISO claim** (`standards-register.md` §0): ISO 17100
has not been read here, so the record lists facts, not clauses.

- **What it holds** (`processRecord`, `db/vendor/process-record.ts`): the job (project, pair, specialty, channel,
  status, offer and deadline); its steps, each state change with who made it and when, never its note (a note is
  free text and can quote the client); the translator, the vendor who accepted; the work in the project during
  the job, per person, as distinct segments edited (a write that changed the text; a confirm that leaves it
  unchanged is a confirmation, not an edit) and confirmed; the revision, per person, as segments marked
  revised, the segments revised now out of those confirmed, and the revision errors frozen at sign-off (#449);
  QA, as the blocking count frozen at delivery and the dismissals by rule during the job (release itself requires
  none blocking, `reviewAssignment`); machine drafts, as the segments whose accepted target was a draft and the
  engines and models that drafted them; and the release, the PM's sign-off with who and when.
- **The job's window is its offer to its sign-off or its decline** (or to now, while open), across the whole project: the same
  window and the same limit as #449 (two jobs on one project at once would each see the other's work), stated in
  the record. Nothing is read from a file or a segment's current origin, which an edit clears.
- **Machine drafts are counted from the log, never from today's origins.** An accepted draft is a
  `segment.target_set` whose state names the `mt_draft` origin, and its provenance names the engine and model.
  The record says whether drafts were used and which engine; whether the job then falls under ISO 18587 rather
  than ISO 17100 is the tenant's call, not the record's.
- **Staff only.** `GET /api/assignments/:id/process-record` takes the tenant's `work` action (an admin or a pm),
  never through a grant; a vendor or a stranger gets the same 404 as a missing job. The engine stays invisible to
  whoever does the work (`translation-engine-spec.md` D3): the vendor never reaches this route. People are named
  as the job's history already names them to staff: by the label the log kept (an account's address at the
  time), else the actor.
- **No client text and no file names.** Counts, ids, actors and times only, so the downloaded JSON can go to an
  auditor without carrying the client's content; reading it is not logged, as reading a job is not.
- **Not built:** a record across many jobs, a PDF, and the competence of each person (#334).

**#334 note (2026-12-26): a vendor's competence records, as evidence a tenant keeps.** Louis chose this card,
TypeScript, and an evidence log with no ISO routes on 2026-12-26. ISO 17100 asks a certified LSP to evidence the
competence of its translators and revisers by one of the qualification routes the standard names; **nobody here
has read that text**, so Tessera names no route. A tenant records the qualification in its own words, and the
mapping to the standard's routes waits for someone holding the text (`standards-register.md` §0.1).

- **A competence record is a row, never an edit** (`competence_record`, `.ctv` v17, `db/vendor/competences.ts`):
  the vendor, the role it evidences (`translator` or `reviser`, recorded apart, as the card asks), a language
  pair, an optional specialty (normalised as the roster's are), the qualification as the tenant names it, a
  reference to the evidence (a document's number or where the tenant files it, never the document), an optional
  date it holds until, and who recorded it and when. Immutable by trigger, like a rate.
- **A record is withdrawn by a row beside it** (`competence_withdrawal`, one per record at most, immutable): who
  and when. A mistake is a withdrawal and a new record, so the history of what the tenant held as evidence, and
  when, is never rewritten. A record is current while it is not withdrawn and its date, if any, has not passed;
  `competenceState` (`vendor-core/src/competence.ts`) is the one definition, and the screen asks it.
- **The text stays out of the log.** The qualification and the evidence reference are about a person (a degree,
  a school, a certificate number), so `vendor.competence_recorded` and `vendor.competence_withdrawn` carry the
  record's id, role and pair only: erasure can reach a roster row and never a hashed detail.
- **Staff only, and advice.** The routes are the rates' (`/api/vendors/:accountId/competences`, any staff role):
  a vendor reads none of it here. Nothing filters, sorts or gates on a competence: eligibility (#128) and the
  offer are unchanged; a reviser grant (#447) asks nothing either. Whether to gate is a decision for Louis.
- **Not built:** the standard's routes, a stored document, a reminder when a record lapses, a vendor's own view,
  and a competence line in the process record (#335).
