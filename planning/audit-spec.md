# Auditability — spec

Status: design, 2026-09-23. Written now, ahead of
the epics that need it, for the same reason the `.ctm` context columns
were populated before any feature read them (`v1-spec.md` §4.3): **history
not recorded at write time cannot be recovered afterwards.** The context
hash of a segment whose document is gone is lost; so is the name of whoever
changed a segment that was simply overwritten.

**Confirmed with Louis, 2026-09-23:** the hash chain from day one (§3),
a full snapshot of the target after each change rather than a diff (§2.2),
logs kept in each data file rather than a central store (decision 5),
logging reads only when content leaves the system (decision 9), and
erasure by pseudonymised label (§5). **Sequencing:** `#55`/`#56` are built
next, ahead of the editor (`#28`–`#35`) and vendor work (`#45`+). That way
the editor's and vendor routes' write paths are written against a
required actor from their first line, and every edit made on real jobs
from then on keeps its history.

Extends: `v1-spec.md` §4, `tm-format-spec.md` §2.5, `smart-glossary-spec.md`
§3.4, `portal-v0-spec.md` §2, `vendor-spec.md` §4, `ai-platform-vision.md`
§3 (Ring 0.5) and §5.

## 0. Why now, not later

Today one person writes every segment, so "who changed this?" has one
answer. Three things already on the backlog end that:

1. **Vendors edit project files** (Epic 9, `vendor-spec.md` decision 1). A
   vendor is a real account in the real editor, so a project will have
   several authors — and `vendor-spec.md` §4's `reviewed` state and
   "performance history" both need to know which of them wrote which
   target, and what the reviewer changed.
2. **AI writes drafts** (Epic 8, Ring 0.5). `ai-platform-vision.md` §5
   commits to *disclosure* and to a per-client *opt-out*. Neither is
   provable after the fact unless each AI-produced target is recorded as
   such at the moment it lands, with the engine that produced it.
3. **Clients see deliveries** (Epic 10a/10). "What exactly did we send
   them, when, and who approved it" is a question a client dispute asks
   of the record, not of anyone's memory.

What the product records today is uneven:

| Store | What it keeps | Actor? | Enforced append-only? |
|---|---|---|---|
| `.ctm` — `tuv_history` | every prior variant revision | `changed_by`, free text | no (repository convention) |
| `.ctg` — `term_decision` | every glossary decision | `decided_by`, free text | **yes**, triggers |
| `portal.sqlite` — `order_event` | every order transition | **no** | no |
| `project.catdb` — `segment` | **current state only**: `target_tokens` is overwritten, `updated_at` is the only trace | **no** | — |
| `platform.sqlite` | accounts, sessions | — | — |

(That table is the state this spec started from. Since `#56`–`#58`,
every row it marks "no" has an actor and schema-enforced append-only
history. `project.catdb` is covered by §2.4, `platform.sqlite` by §2.5,
and `portal.sqlite` by §2.6. The exceptions left are `tuv_history`
(§8.3) and the portal's word count and price (§8.4).)

`term_decision` is the model to copy (`smart-glossary-spec.md` §3.4): a log
enforced by the schema, current state derived from or consistent with it.
The project database — where the translation actually happens — is the
biggest gap: every edit destroys the one before it. That is the thing this
spec exists to close first.

## 1. Decisions

1. **Every change that matters is an append-only event, written in the
   same transaction as the change.** Not a log shipped afterwards, not an
   application log line: a row that commits or rolls back together with
   the state it describes. If the change happened, its event exists;
   if the event is missing, the change did not happen.
2. **Append-only is enforced by the schema**, `term_decision`'s way:
   `BEFORE UPDATE` / `BEFORE DELETE` triggers that `RAISE(ABORT, ...)`.
   Repository convention is not enforcement — `replaceQaIssues` (CLAUDE.md,
   the QA engine) is the standing example of a convention quietly
   broken by a later, reasonable-looking change. The single exception is
   erasure of a person's label (§5), and the trigger itself says so.
3. **The actor is required, never defaulted.** Every repository function
   that writes an audited change takes an `actor` — a required field, not
   an optional one filled with `'unknown'`. A write path that forgets its
   actor must fail to compile, not produce an anonymous row. (`confirmSegment(..., { confirmedBy? })`, as it stood before
   backlog #56, was exactly the optional shape this rules out.)
4. **Actor and origin are different facts, kept in different fields.**
   The *actor* is the accountable principal who caused the change — a
   person, or a named unattended job. The *origin* is the mechanism that
   produced the content — `tm_exact`, `propagated`, `mt_draft`
   (`segment.origin`, `v1-spec.md` §4.3). **An AI engine is never an
   actor.** A translator who accepts a DeepL draft is the actor; DeepL is
   the origin, with its provenance in the event's detail (§4). This is
   what lets "who is answerable for this sentence" and "how was it
   produced" both have one true answer.
5. **The log lives in the file whose data it describes.** A project's
   history is in `project.catdb`, travelling with the project; a TM's is
   in the `.ctm`; account and access events are in `platform.sqlite`. No
   central audit database. Same reasoning as `.ctg` not being a table in
   `portal.sqlite`: a log in a different file from its data can be
   separated from it — by a backup, a hand-off, a restore — and then
   describes nothing.
6. **One event shape, one definition.** Every database that gains a log
   gains the *same* `audit_event` table (§2), and its row type, action
   vocabulary, and chain function live once in `core/audit/`. Per the
   one-definition invariant: a second hand-written copy of the table or
   the hash is the mistake `qualifySchema` was moved to prevent.
7. **Existing logs are extended, not duplicated.** `tuv_history`,
   `term_decision` and `order_event` stay the record of their facts. The
   new table covers what none of them does; it never re-records an order
   transition or a TM revision a second way.
8. **Hash-chained from the first row.** Each `audit_event` carries
   `chain_hash = SHA-256(prev.chain_hash ‖ canonical(row))`. Cheap now;
   impossible to add meaningfully later, because rows written before the
   chain existed can never be proven untouched. §3 says what it does and
   does not prove.
9. **Reads are not audited; content leaving the system is.** Opening a
   segment in the editor is not an event — per-view logging is the
   4,615-line warning storm (backlog #18) waiting to happen. An export,
   a download, a delivery, and an AI request (client content sent to a
   third party) *are* events: they are the moments data leaves.

## 2. `audit_event`

The same table in `project.catdb` (schema v5), `platform.sqlite` and
`portal.sqlite`, through the shared migration runner in each case:

```sql
CREATE TABLE audit_event (
  id           INTEGER PRIMARY KEY,
  at           TEXT    NOT NULL,          -- ISO-8601 UTC
  actor        TEXT    NOT NULL,          -- §2.1, e.g. 'account:3'
  actor_label  TEXT,                      -- display snapshot; erasable, §5
  action       TEXT    NOT NULL,          -- §2.2 vocabulary, CHECKed
  subject_type TEXT    NOT NULL,          -- 'segment' | 'file' | 'project' | 'account' | ...
  subject_id   TEXT,                      -- id within this file; TEXT so non-integer keys fit
  batch_id     INTEGER REFERENCES audit_event(id),  -- the batch-level event, §2.3
  detail       TEXT,                      -- JSON, shape fixed per action in core/audit
  chain_hash   TEXT    NOT NULL           -- §3
);
CREATE INDEX audit_event_subject ON audit_event(subject_type, subject_id, id);
CREATE INDEX audit_event_batch   ON audit_event(batch_id) WHERE batch_id IS NOT NULL;

CREATE TRIGGER audit_event_no_delete BEFORE DELETE ON audit_event
BEGIN SELECT RAISE(ABORT, 'audit_event is append-only'); END;

-- The one permitted UPDATE: erasing a person's display label (§5).
-- actor_label is outside the chain for exactly this reason.
CREATE TRIGGER audit_event_no_update BEFORE UPDATE ON audit_event
WHEN NEW.id IS NOT OLD.id OR NEW.at IS NOT OLD.at
  OR NEW.actor IS NOT OLD.actor OR NEW.action IS NOT OLD.action
  OR NEW.subject_type IS NOT OLD.subject_type OR NEW.subject_id IS NOT OLD.subject_id
  OR NEW.batch_id IS NOT OLD.batch_id OR NEW.detail IS NOT OLD.detail
  OR NEW.chain_hash IS NOT OLD.chain_hash
  OR NEW.actor_label IS NOT '[erased]'
BEGIN SELECT RAISE(ABORT, 'audit_event is append-only'); END;
```

`action` gets a `CHECK (action IN (...))` admitting that file's actions,
and adding an action is a migration that widens the CHECK, deliberately:
an action nobody declared is a write path nobody reviewed. The list in
each migration is a frozen literal, a snapshot of `core`'s list as it
stood when that migration was written, never the live constant (backlog
`#64`, `db/migrate.ts`). A migration runs once per file, so a list read
live would mean today's actions in a fresh file and the old ones in
every existing file. `db/check-lists.test.ts` ties each file's newest
snapshot to `core`'s list. A widening rebuilds the table with
`rebuildTable`, rename-first, so `batch_id`'s self-reference survives;
portal schema v4 (`order.priced`, backlog `#63`) was the first.

### 2.1 Actor

A string `kind:id`, parsed and formatted only by `core/audit/actor.ts`
(pure — the CLI and server supply the facts, `core` never calls `os`):

| Kind | Id | Strength |
|---|---|---|
| `account` | `platform.sqlite` `account.id` | authenticated session |
| `admin` | `portal.sqlite` `admin_user.id` | authenticated session |
| `client` | portal `client.id` | **the private link, not a person** — whoever holds it (`portal-v0-spec.md` §7) |
| `cli` | OS user name | **self-asserted** — the CLI has no login |
| `system` | a named job, e.g. `system:migration` | unattended; the job's name is the answer |

**The grammar** (backlog #55, `core/audit/actor.ts`). The string splits
on its *first* `:`, so a `cli:` user name may itself contain one. Each
kind's id has exactly one spelling, because two spellings of one
principal would be two actors to every query that groups by `actor`:

- `account`, `admin`, `client`: a positive decimal integer, no sign, no
  leading zero (`account:3`, never `account:03`) — they are all
  `INTEGER PRIMARY KEY`s.
- `cli`: any non-empty name with no control character and no leading
  or trailing whitespace. Windows user names contain spaces; the CLI
  passes what the OS gives it and `core` refuses only what could not
  be a name at all.
- `system`: `[a-z][a-z0-9._-]*` — a job name is this codebase's own
  constant, never input, so it gets the narrow alphabet.

Anything else — an unknown kind, an empty id, `account:0` — is rejected
by `parseActor`, which throws rather than returning a best guess.

**`client` is the client's id, not an order's** (backlog #58). The
first draft of this table said "portal order id". But the private link
is `client.access_token`, one per client, and it opens every order that
client has. An order id would give one link-holder a different actor
on each order: two spellings of one principal. It would also leave a
new order's creation with no id to name until the row existed.

The table says what each identity is worth rather than pretending they
are equal: a `cli:` actor is a claim, a `client:` actor is a link. An
audit trail that overstates its own certainty is worse than one that
states its limits.

`actor` ids are installation-local, which is why `actor_label` exists: it
snapshots a human-readable name (an email, a display name) at the moment
of the event, so the record still reads after the account is gone or the
file has moved. `.ctm` and `.ctg` are portable across installations and
their `*_by` columns have always been free text; writers pass the
**label** there, and those formats do not change.

### 2.2 Actions (first cut)

`project.catdb`:

| Action | Subject | Detail |
|---|---|---|
| `segment.target_set` | segment | `{ status, origin, target_tokens }` — the state **after**; the state before is the previous event |
| `segment.confirmed` | segment | `{ tm_write: { tu_uuid, rev } \| null }` |
| `segment.locked` / `segment.unlocked` | segment | — |
| `segment.baseline` | segment | as `target_set`; §6 |
| `segment.split` | segment (the first half, which keeps its row) | `{ new_segment_id, offset, first, second }` — both states after, as `target_set` (`v1-spec.md` §7.4) |
| `segment.merged` | segment (the survivor) | `{ removed_segment_id, state }` — the removed row's history stays in the log under its id |
| `file.added` | file | `{ rel_path, sha256 }` |
| `project.pretranslate` | project | `{ tm_refs, counts }` — batch parent |
| `project.exported` | file | `{ sha256 }` of the DOCX produced — what exactly was delivered; `revisionTable: true` when it was the file's bilingual revision table instead (issue #448, `v1-spec.md` §7.13) |
| `project.setting_changed` | project | `{ key, from, to }` — QA switches, AI opt-out, TM/glossary refs |
| `segment.revised` / `segment.revision_withdrawn` | segment | `{ version }` / — — a second person's revision mark given at that version, or taken back (issue #171, `v1-spec.md` §7.12) |
| `segment.error_recorded` / `segment.error_withdrawn` | segment | `{ error, category, severity, version }` / `{ error, category, severity }` — a revision error recorded on a segment at that version, or withdrawn; never its note, which can quote the text (issue #449, `v1-spec.md` §7.14) |
| `qa.dismissed` / `qa.reinstated` | segment | `{ rule }` — a finding set aside, or counted again (backlog #33, `v1-spec.md` §7.6) |
| `draft.purged` | project | `{ engine, count, reason }` — unaccepted engine suggestions deleted on a withdrawn consent (backlog #137, `translation-engine-spec.md` D15) |
| `ai.requested` | segment | §4 |
| `tm.unit_edited` | project | `{ tm_ref, tu_uuid, lang, from_rev, to_rev }` — a memory translation corrected from the concordance box; never the text, the old revision is in the memory's `tuv_history` (issue #151, `v1-spec.md` §6.1c) |
| `tm.unit_retired` | project | `{ tm_ref, tu_uuid }` — a memory unit tombstoned from the concordance box (issue #151) |
| `project.replaced` | project | `{ regex, case_sensitive, segments, matches, stale, locked }` — one find-and-replace run, the batch parent of its `segment.target_set` events; never the pattern or the replacement (backlog #148b, `v1-spec.md` §7.8) |

`platform.sqlite`: `auth.login`, `auth.login_failed`, `auth.logout`,
`account.created`, `authorization.granted` / `authorization.revoked`
(`vendor-spec.md`'s `project_authorization`), `project.created`,
`project.deleted`, `file.downloaded`, and since backlog #111 `invitation.created`,
`invitation.accepted` and `invitation.revoked` (an owner's invitation to a vendor,
`vendor-spec.md` §3; the invitation is the subject and no email is in a detail), and
since backlog #209 `tenant.slug_set` (a tenant's address label, set once; no detail, because a
slug comes from a company's name).
Since backlog #214 the single sign-on actions: `auth.sso_login` (`{ provider }`) in place of `auth.login`
for a session a provider started, `auth.sso_login_failed` (`{ provider, reason }`, the reason told apart
here and never in the response), and `account.sso_linked` / `account.sso_unlinked` (`{ provider }`, the
account the subject). A detail never carries a provider's subject, issuer, address or claim: it is
hashed, so erasure could not reach it.

`vendors.ctv` (backlog #46, `vendor-spec.md` §5): `vendor.added`,
`vendor.profile_changed` and `vendor.rate_set`, with the shared table and
a required actor like the others; since `.ctv` v16 also `vendor.error_scoring_changed`
(`{ from, to }`, each the weights and the pass mark, issue #449). A detail never carries a name or an
address: it is hashed, so erasure could not reach it.

`portal.sqlite`: `auth.login` / `auth.login_failed` for admins,
`file.downloaded` (by client or admin), `file.delivered`, and since
schema v4 `order.priced` and `order.price_baseline` (backlog `#63`).
Order transitions stay in `order_event` (decision 7), which gains
`actor` and `actor_label` columns and the same append-only triggers.

**In code** (backlog #55, `core/audit/actions.ts`): one list per
database — `PROJECT_AUDIT_ACTIONS`, `PLATFORM_AUDIT_ACTIONS`,
`PORTAL_AUDIT_ACTIONS` — because each file's `CHECK` should admit only
the actions that can happen *in that file*; `auth.login` in a
`project.catdb` is a write path that should not exist. An action in two
lists (`file.downloaded`) has one detail type. `AuditDetail` maps each
action to its detail shape; keys are snake_case because they are
stored JSON, not TypeScript. The `project.catdb` details are the table
above; the `platform.sqlite` ones are fixed in §2.5, the
`portal.sqlite` ones in §2.6.

Snapshotting the full target after each change (not a diff) is
deliberate: a segment is a few hundred bytes of JSON, a diff format would
be a second tokens-comparison to specify and maintain, and "what did it
say at 14:02" becomes one row lookup. The editor saves at segment
boundaries (leave, confirm), never per keystroke — an event per keystroke
would be the warning-storm lesson again. Autosave (backlog #31) keeps
this: keystroke drafts stay in the browser and reach the server only as
that same segment-boundary write, on the next load after a crash
(`v1-spec.md` §7.2, *Keystroke drafts*).

### 2.3 Batches

A bulk operation — pre-translate over 5,000 segments, a find-and-replace,
propagation — writes one parent event (`project.pretranslate`) and one
child event per segment it changes, each with `batch_id` pointing at the
parent. That makes "what did this batch touch" one indexed query, and it
is the foundation a batch undo would stand on, the way `tuv_history`
already is for the TM.

### 2.4 In `project.catdb` (backlog #56)

What the first file to carry the log settled, for `#57`/`#58` to reuse
rather than re-decide:

- **One writer, in `db/audit/events.ts`**, shared by every database:
  the table's DDL (`auditEventDdl(actions)`, the `CHECK` built from the
  action list its migration passes — a frozen snapshot, `#64`), `appendAuditEvent`, `listEvents`,
  `listBatch` and `verifyAudit`. The genesis reads the file's own
  `PRAGMA application_id`, so no caller can chain a log against the
  wrong kind of file. The next id is `max(id) + 1`, read inside the
  write's transaction — it has to be known before the row is hashed.
- **The actor travels as `AuditActor { actor, label }`**
  (`core/audit/actor.ts`): the principal, plus the display label
  snapshotted into `actor_label`. The label is required-but-nullable:
  a caller must say it has none (`system:` jobs), not forget it. The
  `.ctm`'s `updated_by`/`changed_by` receive the label (§2.1).
- **Subjects**: `segment` and `file` use the row id as decimal text;
  `project` has `subject_id` `NULL` — the file *is* the project.
- **A write that changes nothing records nothing.** `setSegmentTarget`
  compares the new target, status and origin with the stored ones and
  returns `false` without an `UPDATE` or an event when all three are
  equal. Without it, every pre-translate re-run would log one event
  per already-matched segment — thousands of rows saying nothing
  happened, the warning-storm lesson in a table that can never be
  pruned. A confirm still logs `segment.confirmed`, because the TM
  write happened even when the segment's state did not change.
- **Confirming writes two events**: `segment.target_set` (the state
  now reads `confirmed` — the snapshot rule needs it) and then
  `segment.confirmed` with the TM unit's `uuid` and the target
  variant's `rev`.
- **Pre-translate plans, then writes.** The parent's `counts` must be
  in its row before any child can point at it, and a hashed row cannot
  be amended afterwards. So the run decides every placement first,
  writes `project.pretranslate` with the final counts and the attached
  TMs' paths in priority order, then writes the children — all in one
  transaction, as before. A run that changes nothing still writes its
  parent: the run happened.
- **Export records at production.** `exportFile` returns the bytes and
  writes `project.exported` with their SHA-256; what the caller does
  with them is outside the file.
- **`tm_ref` writes** (backlog #32, the first settings write with a
  server route) are one `project.setting_changed` each, key `tm_refs`,
  `from` and `to` the whole list — `{id, path, priority, write_target,
  enabled}` per row, in consultation order. A whole-list snapshot rather
  than a key per row or per field: the list is one setting (its order
  *is* the priority), each event starts where the previous one ended,
  and "which memories did this project use on that day" is one row
  lookup. The CLI's `add-tm --write-target` is one event, not two.
- **QA dismissals** (backlog #33, project v9) are `qa.dismissed` and
  `qa.reinstated`, subject the segment and detail `{ rule }` — a
  segment's finding is named by its rule, which every rerun keeps, never
  by the `qa_issue` row id, which a rerun replaces (and SQLite reuses).
  Not a `project.setting_changed`: it is a decision about one segment,
  not a project setting. A rerun carrying a dismissal forward logs
  nothing; a dismissal asked for twice logs once.
- **Not yet audited**: the other settings writes (`qa_rule_setting`,
  `glossary_ref`, the untranslated allowlist). Their `key` names are a
  design of their own; `tm_refs` is the pattern to weigh first, not a
  rule already made.

### 2.5 In `platform.sqlite` (backlog #57)

Platform schema v3 adds the same table through `auditEventDdl`, its
`CHECK` admitting `PLATFORM_AUDIT_ACTIONS` as they stood then (a frozen
snapshot since `#64`). No baseline: nothing
before v3 recorded who created an account, and §6's rule is never to
invent an author. What the second file to carry the log settled:

- **Nothing personal goes in `detail` or `subject_id`.** Both are
  inside the chain, and erasure (§5) can only touch `actor_label`. An
  email in a hashed column could never be erased without breaking the
  chain. So `account.created` is subject `account`, id the account's
  row id, detail `null`: the email is in the `account` row, which the
  erasure feature can delete. The same holds for every file that
  gains the log.
- **A failed login has no authenticated principal**, so its actor is
  `system:login` (label `NULL`), the gate that refused it. It is never
  the account the request named: that would record the attacker as
  the victim. The subject is that account when the email matched one,
  `NULL` otherwise. Detail is `{ reason: 'unknown_email' |
  'wrong_password' | 'not_on_this_host' }` (the last: right password, but the account is not on
  the tenant whose subdomain it was tried on, `tenant-spec.md` D14; the event carries that tenant), which the log keeps but the HTTP response never
  distinguishes. The email that was tried is not recorded (see the
  first bullet).
- **Login and logout are the account's own acts**: actor and subject
  are both `account:<id>`. Each is written inside the same transaction
  as the session row it creates or deletes. A logout that finds no
  session writes nothing.
- **A project in this file is `subject_type` `project`, `subject_id`
  `t<tenant id>/<name>`**: the two coordinates its path is built from. (Before backlog #205
  it was `<owner account id>/<name>`; those events are immutable and keep it, and the `t`
  keeps an old account id from being read as a tenant's.)
  It is never the storage root, which is a capability, not a name. A
  name reused after a deletion is the same subject by design: it is
  the history of that slot.
- **`file.downloaded` is `{ file_id, name, sha256 }`**: the file's id
  and name in the file it came from, and the digest of the bytes sent.
  A download from a project also leaves `project.exported` in the
  project's own log (the document was produced), and `file.downloaded`
  here (it left, to whom). These are two facts in two files, not one
  fact recorded twice. `#58`'s portal downloads reuse the same shape.
- **Across two files, the event is written before the effect is
  visible.** A project's creation or deletion is a filesystem change
  that no SQLite transaction covers. So `recordProjectChange` appends
  the event and then makes the change *inside* the platform
  transaction: if the change throws, the event rolls back. The one
  unrecorded window left is a failed `COMMIT` after a successful
  change. A download commits `file.downloaded` before the first byte
  is sent, so a failed write means the bytes never leave.
- **The server resolves the actor once.** The session gate sets the
  request's account, and `auditActor(account)` is the one place an
  `AuditActor` is built from it: `account:<id>`, labelled with the
  email. Every route passes that to the `db` write it wraps. The
  failed-login actor is the one other constant in the file.
- **The segment-write route writes into the project's log, never
  this one** (decision 5). `PUT /api/projects/:name/segments/:id` is
  `editSegmentTarget` with the session's actor (since backlog #29; it
  writes through `setSegmentTarget`). Fastify's request
  logging carries method, URL and status, never a body. A test pins
  that: it writes a target through the route with a logger attached
  and asserts the target's text is absent from every line.
- **`authorization.granted` / `.revoked`** are written by `#45`
  (`project_authorization`, `vendor-spec.md` §3): subject the project
  (`t<tenant id>/<name>`, as `project.created`), detail `{ grantee, scope }`,
  in the transaction of the grant. A re-grant of the same scope writes
  nothing; deleting a project writes one `.revoked` per grant it removes.
  The grantee is an account id, installation-local and not personal.

### 2.6 In `portal.sqlite` (backlog #58)

Portal schema v3 does two things. It gives `order_event` its actor and
the append-only triggers. It also adds `audit_event` through
`auditEventDdl`, with a `CHECK` admitting `PORTAL_AUDIT_ACTIONS` as
they stood then (a frozen snapshot since `#64`; v4 widened it). The
third file to carry the log settled these points:

- **`order_event` is rebuilt, not `ALTER`ed.** `actor` is `NOT NULL`
  with no default. SQLite adds a `NOT NULL` column only with a default,
  and a default would let a writer that forgot its actor through
  silently (decision 3). Rows from before v3 get `system:migration`
  with a `NULL` label (§6). The update trigger rejects every change
  except `actor_label` becoming `'[erased]'`, the same single
  exception `audit_event` makes (§5).
- **Transitions are recorded once**, in `order_event` (decision 7).
  There is no `audit_event` baseline for them and no second copy.
  `createOrder` and `setStatus` take a required actor: `client:<id>`
  when the client submits or approves, `admin:<id>` for every admin
  move.
- **Actors.** An admin is `admin:<admin_user.id>`, labelled with its
  email, the same as an `account:` in §2.5. A client is
  `client:<client.id>` (§2.1) with a `NULL` label. It stands for whoever
  holds the link, and a name would claim more than that. A refused admin
  login is `system:login`, the gate, as in §2.5.
- **Subjects.** Logins name `admin_user` (with a `NULL` id when the
  email matched nobody). A file names its own row: `source_file` or
  `delivered_file`, with the row id. The two tables' ids overlap, so an
  `order` subject with a `file_id` in the detail could not say which
  file left. An order's file events are one join away through the file
  row's `order_id`.
- **`file.downloaded`** reuses §2.5's `{ file_id, name, sha256 }`, where
  `name` is the display filename. It covers a client fetching a
  delivered file and an admin fetching either kind. The server reads
  the stored file whole, hashes it, commits the event, and only then
  sends those same bytes. Hashing a read and then streaming a second
  read could log a digest of something other than what left.
- **`file.delivered`** is `{ order_id, name, sha256 }`: the digest of
  the stored bytes, written in the same transaction as the
  `delivered_file` row. It records what exactly the client was given
  and who put it there. Marking the order `delivered` is a separate
  fact, and a transition, so it is in `order_event`.
- **Source uploads are not events.** Content arriving is not content
  leaving (decision 9). The order's creation, with its actor, already
  says who submitted it.
- **A client's view of an order's history carries `actor` and drops
  `actor_label`.** It shows that `admin:1` moved the order, never the
  admin's email.
- **Pricing is `order.priced`** (schema v4, backlog `#63`). The subject
  is `translation_order` and the order's row id, the table-name
  convention of `admin_user`, `source_file` and `delivered_file`. The
  detail is `{ word_count, price }`: the count the admin confirmed and
  the total it priced to; for an order a per-file minimum applies to it
  also carries `files`, each source file's confirmed count by file id
  (`portal-v0-spec.md` §4b, idea `#222`). The actor is `admin:<id>`. Pricing
  is not a transition, so it belongs here, not in `order_event` (decision 7).
  Pricing again with the same count, price and per-file counts writes
  nothing (§2.4).
- **`order.price_baseline`** has the same subject and detail, actor
  `system:migration`, one per order already priced when v4 ran (§6).
- **Widening the `CHECK` rebuilt the table.** v4 is `rebuildTable`'s
  first use on `audit_event`: every row, id and chain hash is copied,
  so `verifyAudit` still passes, and the baselines chain on after
  them.

## 3. The chain, and what it proves

```
chain_hash(row) = SHA-256( prev_chain_hash ‖ canonical(row) )
prev_chain_hash of the first row = SHA-256('CATA:' ‖ application_id)
canonical(row) = JSON of [id, at, actor, action, subject_type,
                          subject_id, batch_id, detail] — fixed order,
                          no whitespace, detail as stored
                 plus, in platform.sqlite only and only when set,
                          a ninth element: tenant_id (§3.1)
```

`actor_label` is deliberately **outside** the canonical form (§5).
`verifyAuditChain(rows)` in `core/audit/chain.ts` is pure: rows in,
first broken id out — provable from a test with no database, per the
headless rule.

What it proves: no row was edited, removed, or inserted between two
others **since the head hash was last seen**. What it does not prove:
that someone with the file and `sqlite3` did not rewrite the whole chain
from some point on. Anchoring the head hash outside the file (in
`platform.sqlite`, in an export, on a delivered job) is what closes that,
and is deferred until a real need names where the anchor should live.
The chain is written now because it is the part that cannot be added
retroactively; the anchor can.

### 3.1 The bytes (backlog #55)

The formula above leaves four choices open; `core/audit/chain.ts` fixes
them, and this is their record:

- **Hashes are lowercase hex**, and `‖` is string concatenation: the
  hash input is the UTF-8 encoding of `prev_chain_hash` (64 hex
  characters) followed by `canonical(row)`.
- **`application_id` is written in decimal** — the integer
  `PRAGMA application_id` returns, as `String(n)` spells it. The
  genesis therefore differs per kind of database, so a chain lifted
  from a `platform.sqlite` into a `project.catdb` fails at its first
  row.
- **`canonical(row)` is `JSON.stringify` of the eight-element array**,
  with SQL `NULL` as JSON `null`. `detail` goes in as the *string*
  stored in the column, never re-parsed: re-serialising a parsed object
  could reorder its keys, and the chain must depend only on bytes that
  are actually in the file. The writer hashes the exact string it
  stores.
- **`tenant_id` is a ninth element, only when there is one** (backlog #211, `tenant-spec.md`
  §9 O3, decided 2026-10-23). `platform.sqlite` is the one log that holds many tenants'
  events, so from platform v11 its `audit_event` has a nullable `tenant_id`: the tenant the
  event is about, `null` for an event about none (a refused login, an operator's own vendor
  account, a vendor's own session). It is **inside the hash** because a tenant's admin
  reads their slice by it and an operator hands it over on offboarding: a column outside
  the chain could be edited to move an event into or out of a slice without a trace. It
  is appended to the array **only when set**, so every row written before the column, and
  every project, portal and roster event, still has the eight elements it was hashed with and
  keeps verifying (`chain.test.ts` pins this, and `tenant-audit.test.ts` runs the v10 → v11
  migration over a log). What it cannot do is reach back: an event written before v11 has no
  tenant and cannot be given one (it is immutable and hashed), so a tenant's slice starts
  where the column does. There is no foreign key: the log outlives a tenant. **Which tenant**
  is the one the event is about, decided at the write: the project's for a project, its grant
  and its download (never the actor's), the founded or joined tenant for the account that
  founded or joined it, the inviting tenant for an invitation and the vendor account it makes,
  the staff member's tenant for a sign-in or sign-out (a vendor's session is on no tenant's
  slice), the client's tenant for a consent. `appendPlatformEvent` makes it a required argument
  (`null` is an answer, leaving it out does not compile) and an ESLint rule keeps the platform
  files off the shared writer.
- **`verifyAuditChain` reads rows in ascending `id`** and reports the
  first row whose stored `chain_hash` differs from the recomputed one,
  or whose `id` does not exceed the previous row's. An edited row is
  reported as itself; a deleted row as the row after it (whose hash was
  chained from the missing one); an inserted row as itself, or as the
  row after it if the insert was hashed correctly. **Removing rows from
  the end is invisible** — the surviving prefix is a valid chain — which
  is exactly the gap the deferred anchor closes.

## 4. AI provenance (a requirement on Epic 8)

Epic 8's design is `translation-engine-spec.md` (issue #228; `ai-platform-vision.md`
§3 has the wider vision). This section fixes what it must record, so it cannot be
built without it:

- **A suggestion is not a write.** Prefetched drafts live outside the
  segment until accepted. Acceptance is a `segment.target_set` with
  `origin` `mt_draft` / `mt_claude_polished` and the human who accepted
  it as actor; later edits are later events. "Was the MT reviewed?" is
  then answerable per segment: an accept followed by a confirm, with or
  without an edit in between.
- **`detail.provenance`** on that event: `{ engine, model, prompt_version,
  input_sha256 }` — the engine (`deepl`, `anthropic`), the exact model
  id, the version of the prompt template (a named, versioned artefact,
  never an inline string), and the digest of the assembled input. Not
  the prompt itself: it contains the TM matches and glossary and would
  copy client content into the log a second time for no gain the digest
  does not give.
- **`ai.requested`** is written when client content is sent to an
  engine, whether or not the result is accepted — that is the
  data-leaving event (decision 9), and it is what shows a per-client
  opt-out (`ai-platform-vision.md` §5.2) was honoured: a project with AI
  switched off has a `project.setting_changed` recording it and no
  `ai.requested` after it.

## 5. Personal data and retention

- **Retention: never pruned automatically.** An audit log follows its
  file: deleting a project deletes its log (and `platform.sqlite`
  records `project.deleted`). Compaction, as for the TM
  (`tm-format-spec.md` §10), is explicit and never touches
  `audit_event`. The Enterprise-tier promise in `pricing-model.md` §3
  (12-month retention, export) is met by export (§7), not a separate
  store.
- **Erasure pseudonymises, it does not delete.** A GDPR erasure request
  for a person sets their `actor_label` to `'[erased]'` in every file
  their account touched — the one UPDATE the trigger allows — and leaves
  `actor` (`account:3`) and every event intact. That is why the label is
  outside the chain: erasure must not look like tampering. Whether the
  platform keeps a tombstone `account` row mapping the id to nothing is
  for the erasure feature to decide; the log does not depend on it.
- **Audit rows are client content** where `detail` carries target
  tokens. They inherit the confidentiality of the file they sit in —
  which, per decision 5, they do automatically.
- **Application logs are not the audit trail** and must never carry
  segment text or tokens. The Fastify logger is operational, may be
  dropped or rotated, and runs outside any transaction.

## 6. Migration of existing data

`project.catdb` v5 creates `audit_event` and writes one
`segment.baseline` event per existing segment that has a target, actor
`system:migration`, with the segment's current state. The history is
then complete from the migration forward and honest about before: a
baseline says "this is what it was when recording began", never
inventing an author. The same pattern applies to `order_event` rows
that predate the `actor` column: `actor` is `system:migration`,
`actor_label` is NULL. And to prices set before `order.priced`
existed: portal v4 writes one `order.price_baseline` per priced order,
`system:migration`, with the count and price as they stood (§2.6).

## 7. Reading it back

The minimum, so a log is not write-only:

- `db`: `listEvents(db, { subjectType, subjectId })`, `listBatch(db,
  batchId)`, `verifyAudit(db)` — repository calls, per the CLI/server
  rule that each route or command is one of them.
- CLI: `cat-tool history <project> <segment-id>` and
  `cat-tool audit-verify <project>`.
- An export (JSON Lines, one event per line, chain hashes included) is
  the interchange format, the way TMX is for the TM.

The editor's per-segment history panel and a PM-facing audit view are UI
work, gated behind Epic 6 like every other screen.

A tenant's own slice of the platform log (backlog #211): `GET /api/audit` for its admin
(`listTenantEvents`, newest first, paged by id; a pm is refused), the SPA's `#/audit`, and for
the operator `pnpm --filter @cat-tool/server run export-tenant-audit -- <tenant-id> <file>`:
JSON lines, rows as stored with a header saying whether the **whole** log verified when it was
cut, since a slice has gaps and cannot verify alone. That export is itself logged
(`tenant.audit_exported`: a count and a digest, no event) before the file is written, because
content leaving the system is audited (decision 9).

## 8. Open, deliberately deferred

1. **Anchoring the chain head** outside the file (§3). Needs a named
   consumer first.
2. **Audit for `.ctv`** (vendor data). `vendor-spec.md` already plans
   rate history and an `assignment_event` log; backlog `#46`/`#48` must
   give both an `actor` from their first migration and use `audit_event`
   for anything else — noted here so the vendor schema is written with
   it, not retrofitted.
3. **Whether `tuv_history` gets append-only triggers.** It is the right
   thing, but `.ctm` is a frozen, specified format (`tm-format-spec.md`)
   and triggers are part of the file; it needs a `user_version` bump and
   its own spec change, not a rider on this one.
4. ~~**Pricing in `portal.sqlite`.**~~ Closed by backlog `#63`
   (`order.priced`, §2.6). Still unaudited there: rate and client
   writes.
