# Translation Portal v0 — spec

This is Ring 2 (`ai-platform-vision.md`
§"Client-facing") pulled forward, deliberately, ahead of Ring 0 finishing —
the CAT tool itself doesn't need to be ready until 2027, but the business
needs a client-facing intake/delivery surface now. Pilot client: one
long-standing direct client.

This document only covers v0. The full Ring 2 design pass (real client
pain points gathered from the pilot client, non-jargon UX) is deferred per
`ai-platform-vision.md` §7.2 — v0 exists to get a pilot running, not to be
the final client-facing design.

## 1. Core principle: decouple the order from the engine

A `translation_order` is a business object: client, files, languages, price,
status. How the translation is actually produced is a separate concern
behind a `ProductionAdapter` interface. v0 ships exactly one implementation,
`ManualProductionAdapter`, which does nothing but let an admin upload
finished files by hand — because the portal exists to let intake and
delivery happen without email, not to require the CAT tool to exist first.
When the CAT tool (Ring 0) is ready, it becomes a second adapter behind the
same interface; nothing about the order model, pricing, or notifications
changes.

```ts
interface ProductionAdapter {
  // v0's ManualProductionAdapter is a no-op: production happens outside
  // the system (Trados/DeepL by hand) and finishes with an admin upload.
  // A future CatToolAdapter would kick off real segmentation/MT here.
}
```

v0 does not need this interface to do anything yet — it exists as a named
seam (`packages/portal-core/src/adapter.ts`) so admin file upload has a
documented home to migrate into, not as a speculative plugin system.

## 2. Order lifecycle

```
submitted -> approved -> in_progress -> delivered -> accepted
   \-> cancelled          \-> cancelled  \-> cancelled   \-> changes_requested -> in_progress
```

- `submitted`: client created the order (or the admin entered it for them, §2a),
  has not yet approved the estimate.
- `approved`: client approved, or the admin recorded their approval (§2a); work can
  begin (manually, today).
- `in_progress`: admin has started production.
- `delivered`: admin uploaded final files and marked delivered.
- `changes_requested`: the client asked for changes to a delivery, with a comment (§2c).
- `accepted`: the client accepted the delivery (§2c). Terminal.
- `cancelled`: terminal, reachable from `submitted`, `approved` and `in_progress`.

Every transition is recorded as an `order_event` row (append-only status
history) — this is what "order status" in the UI reads from, and it's the
hook a future notification-on-every-transition feature needs without a
schema change. Since schema v3 (backlog #58) each row names its actor,
`client:<id>` or `admin:<id>`, and triggers enforce the append-only
rule. Logins, deliveries and downloads go to `audit_event`
(`audit-spec.md` §2.6).

Legal transitions are enforced in `@cat-tool/portal-core`
(`assertValidTransition`), not scattered across route handlers — the same
"one frozen fact, one definition" rule the root `CLAUDE.md` already applies
to `primarySubtag`/`NORMALIZER_VERSION`.

**Approval needs a price, and the price the client saw** (backlog
`#63`). `submitted → approved` is refused while the order has no price,
whoever asks: the client's approve route and the admin's `PATCH` alike.
That check sits beside the transition table in `portal-core`
(`assertCanApprove`), and `setStatus` runs it, so no route can skip it.
The client's approve request also carries the price its page showed.
If the admin re-priced the order after the page loaded, the numbers
differ, and the server answers 409 instead of recording an approval of
a price the client never saw. The client reloads and sees the new one.

## 2a. An order entered by the admin, and an approval recorded for a client (issue #221, 2026-11-23)

A client who already works by email will not start by filling in a form, and
until now only the client could create an order. So the portal either held none
of that client's work or the operator entered everything twice. Louis's three
answers (2026-11-23), asked one at a time: TypeScript, not Rust/Wasm (a route, a
rule and a form, with nothing to speed up); an approval the admin records must
say how the client gave it; and the client is not emailed when an order is
entered for them.

**The admin enters the order: `POST /api/admin/orders`.** The client's own form
(source language, target languages, files, a note, optionally the delivered
order it updates) with one more field, `clientId`. Both routes place the order
through one function (`placeOrder`, `portal-server/src/app.ts`), so what is
checked, counted and stored cannot differ between them; the order then follows
the normal lifecycle and appears at the client's link like any other.

- **The actor is the admin.** The creation event is `admin:<id>`, and its note
  says "order entered by the admin on the client's behalf": no event says the
  client did something they did not (`audit-spec.md` §2.6). The note is chosen
  from the actor in `createOrder`, not passed by the route.
- **Nobody is notified.** The admin is the one doing it, so the "order
  submitted" notice to the admin is not sent; and the client is told by whoever
  is already writing to them. The "delivered" notice still goes at the end.
- **A `clientId` that is no client of this portal is a 400**, with one message
  whatever was wrong with it. It is an admin's route: there is nobody to hide a
  client number from.

**An approval recorded for a client says how the client gave it.** Approval is
the client's consent to a price (§2). From the client's own link it needs
nothing more. When anyone else records it, the only trace of that consent is
what they say about it, so `setStatus` refuses an approval from any actor but
the client's without an account of how it was given (`recordedApprovalNote`,
`portal-core/src/order.ts`: non-blank, at most 500 characters), a 400 from the
admin's `PATCH`. The event's note is "approval recorded by the admin: by email,
21 November", which the history shows beside the client's own "approved by
client". The request also carries the price the admin's page showed, and a
different stored price is a 409, as for the client.

- **The rule is the actor's, not a flag's.** It lives in `setStatus`, keyed on
  the actor's kind, so no route can record a silent approval by leaving a field
  out. It holds for every order, not only the ones an admin entered.
- **This tightens what was there.** Until this change the admin's status button
  moved a priced order to `approved` with one click and no note. That is now a
  refusal with a message saying what is missing.
- **It is a statement, not a proof.** The portal records what the admin says the
  client agreed to. It cannot check it, and nothing may call it verified.

**Not built:** a notice to the client that an order was entered for them (decided
against, above); the admin attaching the client's email as evidence; entering an
order for a client that does not exist yet (add the client first, §9b); a marker
in the client's own page that an order was entered for them.

## 2b. A delivery date and a rush surcharge (issue #160, 2026-12-04)

Until now an order had no date the client could see. The translator's own due date (§9e,
`solo-translator-spec.md` D4) is a planning day kept off every client route on purpose, so that this
section could decide what a client is told. Louis decided three things on 2026-12-04, each asked
before any code: the stack (TypeScript: a few fields, one pricing rule and two forms, nothing
profiled), the scope (a date and a rush surcharge the admin applies, not a tier the client picks)
and where the percentage comes from (a portal default the admin may change for one order).

- **Three facts on an order** (portal schema v15). `requested_date`: the day the client asked for,
  optional, given on the order form and never changed afterwards. `delivery_date`: the day the
  admin commits to, set with the price. `rush_percent`: the surcharge applied, or none. All three
  are sent to the client; the translator's `due_at` still is not.
- **The date is the admin's, typed by hand.** Nothing computes or promises a date: the card's own
  warning is that a date must not be promised without capacity data, and the portal has none. The
  client's requested date only pre-fills the admin's field.
- **Set with the price, settled with the price.** The delivery date and the rush surcharge are
  part of the pricing write (`setWordCountAndPrice`, one `order.priced` event that now carries
  both), so they follow the price's rule (§3): they change only while the order is `submitted`.
  After approval the date the client agreed to is the date. Moving it later is not built: it
  would need the client's consent again.
- **Approval is consent to the price and the date.** The approve request already carries the
  price the page showed (§2); it now carries the delivery date it showed too, and a different
  stored date is the same 409 as a different price. An approval that says what price it saw and
  names no date is saying it saw none. The admin's recorded approval (§2a) carries both in the
  same way.
- **Rush is a percentage on top of the computed price**, never a second rate:
  `price = total + rushSurcharge(total, percent)`, where `total` is §3's order total and the
  surcharge is rounded to the cent. The percentage is a whole number from 1 to 300 and is stored
  on the order, so changing the portal's default later never moves a price already quoted. The
  quote (§9e) shows it as its own line, and its breakdown still has to add up to the stored price.
- **The default is one setting per portal** (`rush_setting`, absence-based: no row is no
  default, and the admin types a percentage each time). `GET` and `PUT /api/admin/rush`. Like
  rates, changing it is not audited; the percentage an order was priced with is, in
  `order.priced`.
- **A missed date changes nothing by itself.** No refund, credit or notice is built: what a late
  delivery costs is a commercial and legal promise, and none has been made. The date is recorded
  and shown, and the order's history says when it was delivered.
- **Not built:** a rush tier the client chooses, a lead time computed from capacity, a rush
  percentage per language pair or per client, changing an agreed date, and any rule for a missed
  date.

## 2c. A client review round after delivery (issue #177, 2026-12-28)

Until now an order ended at `delivered`, and a client who wanted something changed wrote an email.
Louis decided on 2026-12-28, asked before any code: the client reviews in the portal, by accepting a
delivery or asking for changes with a comment, and the order carries the round in its states; no
segment table and no write to the client's memory. The stack is TypeScript (two states and a comment,
nothing to measure). Two other options were declined: a comment that leaves the order `delivered`
(no record of whether a round is open), and reviewing by email.

- **Two states, the client's alone.** `delivered → accepted` and `delivered → changes_requested` are
  moves only the client's actor makes (`client:<id>`: the private link or a contact's session).
  `setStatus` refuses them from any other actor, keyed on the actor's kind as the approval rule is
  (§2a), so no route can leave the rule out. The admin does not record an acceptance for a client: an
  order the client never accepts stays `delivered`, which still means the work was delivered.
- **Asking for changes needs a comment**, 1 to 2,000 characters, kept as the transition's
  `order_event` note, and it may name one delivered file of the order (`order_event.delivered_file_id`,
  portal v17); a file of another order is the same 400 as a missing one. The comment is client text:
  it stays in the order's history and the admin's screens, and is never in an `audit_event` detail, a
  webhook body or an email.
- **A round goes back through the work.** `changes_requested → in_progress` is the admin's (or anyone
  but the client: the client cannot start the work), and `in_progress → delivered` is the delivery it
  always was, with the new files beside the earlier ones. The round number is a count over
  `order_event` of the moves into `changes_requested`, read when shown, never stored. Rounds are not
  limited and are not priced: whether a second round costs anything is a commercial term no one has
  set, so the price stays the approved one. An order with changes requested cannot be cancelled: its
  work was delivered once.
- **`accepted` is terminal and changes nothing else.** It is the client saying the delivery is done,
  and an update order (§4a) may follow a `delivered` or an `accepted` order, never one with changes
  requested (the round is still open).
- **Told by webhook and to the admin.** The two moves go through `insertOrderEvent` like every other,
  so a webhook endpoint gets `order.changes_requested` and `order.accepted` (§5a). The admin is
  emailed when changes are requested (when mail is on, §5), with the order's number and nothing the
  client wrote; an acceptance sends no mail.
- **The work is open again.** The translator's Deadlines view (§9e, `deadlineAgenda`) lists an order
  with changes requested beside the submitted, approved and in-progress ones; a delivered or accepted
  order is not on it.
- **The pages.** The client's order page shows a review section on a delivered order (an Accept button,
  and a form with the comment and an optional file), and the history names the file a request was
  about. The admin's order page shows the open request with its round and file, offers only
  `in_progress` from it, and says a delivered order waits on the client.
- **The runner learned to rebuild a referenced table.** `translation_order` is referenced by four
  tables and itself, so widening its status CHECK is the first migration marked `foreignKeysOff`
  (`db/migrate.ts`): foreign keys go off before the transaction, the rename keeps every reference
  pointing at the table's name, and the whole file's `foreign_key_check` must be empty before commit.
- **Not built:** a preview of a delivered file, a segment table, a client's edit, any write to the
  client's memory or glossary (the portal only reads those, §9, and the CAT server may have them open),
  a price for a round, a limit on rounds, and a deadline for acceptance.

## 3. Pricing

Simple and isolated on purpose (explicitly out of scope for v0: discounts,
retainers (a client plan, built in §10, prices its own orders), POs, payment
integration):

```
lineTotal(pair, wordCount) = max(wordCount * ratePerWord(pair), minimumPrice)
orderTotal = sum(lineTotal) over each requested target language
```

`ratePerWord` is looked up by `(srcLang, tgtLang)` from a configurable
`rate` table (`packages/db` `portal/schema.ts`); no matching row is an
error surfaced to the admin, not a silent zero. `minimumPrice` is
per-rate-row (a language pair can have its own floor), consistent with
"start simple" — one row of config to look at, not a separate global. A
rate may also say a file counts as at least N words (§4b), which changes
what `wordCount` means for that pair: the sum of the files' billable words.

Pricing logic lives in `packages/portal-core/src/pricing.ts`, pure
functions, no DB/HTTP — same headless discipline `CLAUDE.md` requires of
`@cat-tool/core`, and for the same reason: provable by a test with nothing
else in the loop.

**Setting a price is audited and bounded** (backlog `#63`, decided
2026-09-28):

- **Who and what.** `setWordCountAndPrice` takes the admin as a
  required actor and writes `order.priced` (`audit-spec.md` §2.6) in the
  same transaction. Pricing again with the same count and price
  changes nothing, so it writes nothing.
- **Only while `submitted`.** Once the client has approved, the price
  they approved is the price, so re-pricing an order in any later status
  is a 409. The rule lives in `portal-core` (`assertCanPrice`) beside the
  transition table.
- **One exception: an order approved with no price.** Before `#63`, the
  admin `PATCH` could approve an unpriced order. Such an order, if
  `approved` or `in_progress`, may be priced **once**, so it can still be
  invoiced; after that it is priced and the rule above applies. No such
  approval can happen any more.
- **Prices set before `#63`** have no author on record. Portal schema v4
  writes one `order.price_baseline` per priced order, actor
  `system:migration`: what the price was when recording began, the way
  `segment.baseline` records a segment (`audit-spec.md` §6).

## 3a. A client's own rate (issue #331, 2026-11-03)

One rate per language pair, shared by every client, was not enough: an operator negotiates prices
with some clients. Louis chose the missing dimension on 2026-11-03: **a rate per client**, falling
back to the default. Rates per service, per domain or by volume were the other candidates and are
not built. Stack: TypeScript (Louis, 2026-11-03), since pricing is one lookup per order line and no
profile shows a slow path.

- **A client's own rate replaces the default for its pair, whole.** `client_rate` (portal v10) has
  `rate`'s columns keyed by client and pair. `ratesForClient` (`portal-core/src/pricing.ts`, pure)
  makes a client's list: each default, with the client's own row in its place. Per word, minimum
  price and per-file minimum are replaced together, never field by field, because a negotiated price
  is one agreement and mixing it with a default's minimum would quote a price nobody agreed to.
- **A pair with only an own rate is that client's alone**: it appears in that client's order form and
  nowhere else.
- **One list for every price of a client.** The client's rates screen, its estimate, the admin's
  per-file prompt and the admin's confirmation all read `listRatesForClient`, so an estimate and the
  price that is confirmed never come from different lists. A rate is still advice until the admin
  confirms the price (§3), and an approved price never moves when a rate changes later.
- **A table of its own, not a `client_id` on `rate`.** `rate`'s `UNIQUE (src_lang, tgt_lang)` would
  have needed a rebuild, and a NULL in a unique key equals nothing, so two defaults for one pair could
  then coexist.
- **Removable.** Removing a client's own rate puts it back on the default (or takes the pair away, if
  there is no default). A default rate is still not removable from the screen (§9b).
- **Admin only, and not audited yet**, like the default rates and client writes (`CLAUDE.md`, the
  portal's audit note): the price an order is confirmed at is audited (`order.priced`), the rate
  behind it is not.
- **Screens.** Each client row on the Clients screen has a **Rates** button opening that client's
  rates: what it is priced at, which rates are its own, a form to set one, and **Use default** on each
  own rate. The routes are `GET`/`POST /api/admin/clients/:id/rates` and
  `DELETE /api/admin/clients/:id/rates/:srcLang/:tgtLang`; a missing client or a missing own rate is a
  404, a bad rate a 400 from the same check as a default rate (`checkRateInput`, which now also checks
  `minWordsPerFile`).

## 3b. What the client's order form offers (issue #412, 2026-12-02)

The first deployment's dry run showed the form filling both language lists from one set, every
language that was the source or the target of any rate. A client could then pick `en` to `en`, or
`es` to `en` where only `en` to `es` was priced; the order was accepted and sat with no price until
the admin sorted it out by hand.

- **The form offers only what the client's rates price** (`listRatesForClient`, §3a, so a client's
  own pair counts). The source list is the languages a rate starts from; the target list is the
  targets priced from the chosen source and is refilled when the source changes. A source is never
  its own target.
- **No rate, no form.** A client with no rate at all is told that no pair is priced for it yet,
  instead of being shown a form with two empty lists.
- **An update keeps to the same rule.** The form offers to update only a delivered request whose
  source still has a rate (an update keeps its source, §4a), and picking one selects only those of
  its targets that are still priced.
- **The client's route refuses what the page does not offer** (issue #416; Louis, 2026-12-02).
  `POST /api/client/orders` answers 400, naming the source and each target with no rate, and stores
  neither the order nor its files. This is for a request built by hand, or sent from a page loaded
  before a rate was removed: until #416 the page was the only limit, and such an order was stored
  and waited for a price. The rule is `unpricedTargets` (`portal-core/src/pricing.ts`) over the
  client's own list, with the same meaning of "a pair" as `findRate`, so what can be ordered and
  what can be priced do not disagree.
- **The admin's entry stays open** (§2a). The admin types the languages for a client who wrote by
  email, and may be entering a pair before setting its rate. `placeOrder` applies the rule by the
  actor's kind, so no route can leave it out or apply it to the admin by mistake.

## 4. Word count

**The count is advice, computed by `@cat-tool/core` (backlog `#62`,
decided 2026-09-27).** A `.docx` or `.txt` upload is counted at submit
and the figure stored on its `source_file` row (§6). The admin's screen
pre-fills the order's total from those figures, and the admin's
confirmation of a total is what sets `translation_order.word_count` and,
through §3, the price. The client sees "estimate pending" until then,
`.txt` included: the count is never shown to them, and their API never
carries it. The conservative principle stands: a wrong automated figure
on a real quote is worse than an honest "pending", so a machine's number
is something a person signs off, not something a client is quoted.

What counts as a word is defined once, in `core`
(`v1-spec.md` §3.6, `model/words.ts`), and shared with the editor's
progress and vendor pay: `portal-core`'s `countWords` is a re-export of
it, not a third splitter.

How a file is counted (`portal-core`'s `estimateWordCount`, over
`core`'s `countDocxWords` / `countTextWords`, both in `project/`):

- **The format is read from the name and the bytes, never from the
  declared content type.** `.docx` must also start with the ZIP magic;
  `.txt` is decoded as UTF-8 with `{ ignoreBOM: true, fatal: true }`. A
  client-supplied `Content-Type` is a claim, and a wrong one must not
  choose the parser.
- **`.pptx`, `.xlsx`, `.pdf` and anything else are `null`**: `core` has
  no filter for them, so there is no honest number.
- **`null`, never a wrong number**, also for: a source language that
  does not space its words (`v1-spec.md` §3.6); a DOCX that will not
  parse (not a ZIP, no `word/document.xml`, malformed XML, a numeric
  entity past U+10FFFF); a package whose translatable parts inflate past
  32 MiB; and `.txt` that is not valid UTF-8 or holds a NUL or other C0
  control (BOM-less UTF-16 of ASCII text is valid UTF-8 full of NULs, so
  the decoder alone would not reject it).
- **A DOCX is counted without the segmenter.** It goes
  `extractSkeleton` → `tokenizeRegion` → `countRegionWords` over the
  translatable parts only, which is `importDocx`'s path minus reading the
  media and fonts. `assembleFile`, which §8 first named, is the wrong
  tool: sentence splitting moves no word, `rulesFor` throws on a source
  language with no segmentation rules (an order may name any), and
  hashing every segment is cost for nothing. The parts are unzipped with a
  filter, so an upload that is mostly images costs its XML only, and the
  cap is enforced on the declared size before anything inflates
  (`fflate` writes no more than the declared size, so a lying header
  gives a truncated part and, in practice, a parse error and `null`).
- **Counting never fails an order.** It runs before the order is
  created, on the buffers already in memory, so a count that goes wrong
  cannot leave a committed order behind a 500; any error is `null` and a
  log line. It is synchronous on the request thread (timings in the
  backlog record).

## 4a. Update orders: a new version, quoted on what changed (backlog #131, 2026-10-11)

A client with a **delivered** order may send version 2 of its files as a new
order that names it (`updateOf`, a field of the multipart `POST
/api/client/orders`, and a select in the client's form that appears once a
request is delivered). The order carries `previous_order_id`; its creation
`order_event` says so. Nothing else about the lifecycle changes.

- **Who may be updated.** The same client's, `delivered`, in the same source
  language by primary subtag (`assertCanUpdate`, `portal-core`). Anything else
  is a 400 with one message for a missing order, another client's and a
  non-number, so the field cannot be used to ask which order numbers exist.
- **What is compared.** Each upload is matched, by name and ignoring case, to a
  source file of the order it updates (`matchEarlierFile`). A DOCX against a DOCX
  is compared sentence by sentence (`core`'s `countChangedDocxWords`): a sentence
  is unchanged when its normalised hash (`tm-format-spec.md` §4) is among the
  earlier file's, wherever it moved to. The words in the rest are
  `source_file.changed_word_count`, with the matched file in
  `compared_to_file_id`. A name with no earlier file is a new file, all of it
  changed. A file that cannot be compared (`.txt`, a bad DOCX, an unspaced
  language) has `NULL`, and counts at its whole word count in the total.
- **Advice, like §4.** The admin's pre-filled total for an update order is the
  sum of those figures, and the screen says it is an estimate that reads a
  reflowed paragraph, or a formatting-only change, as changed (tags are part of
  the hash). Only the admin's confirmation sets `word_count` and so the price;
  neither figure is on a client route.
- **Not built:** leverage from the client's own memory (§9; issue #159's
  TM-aware quote will take this figure as input), a fuzzy tier for a sentence
  one word off, `.txt`/`.pptx`/`.xlsx` comparison.

## 4b. A minimum per file (idea #222, 2026-10-12)

Decided 2026-10-12 (Louis: stay in TypeScript; the rule is integer arithmetic in
`portal-core`'s `pricing.ts` plus a portal migration, nothing a Rust/Wasm module
would earn its build step on). Where an operator already invoices with a minimum
for **each file**, the portal's `max(words × rate, minimumPrice)` over the whole
order (§3) quotes less than the invoice for any order of several short files.
A rate can now say "a file counts as at least N words".

- **One new rate setting, `min_words_per_file`** (integer, `0` = off, the
  default for every existing rate, so no row changes meaning). It is a number
  of words, not a price, so it follows the rate when the rate changes. It sits
  beside `minimum_price`, which still applies once per order and target language,
  after the files are summed.
- **The rule.** For a pair with `m = min_words_per_file > 0`, a file of `c`
  confirmed words is billed as `max(c, m)` words, **except that a file of 0
  words bills nothing**: an update order (§4a) can carry a file whose words did
  not change, and a minimum must not charge for work that does not exist.
  The pair's line is `max(Σ billable words × rate_per_word, minimum_price)`,
  and the order is the sum of its lines as before (§3). Pairs are independent:
  one order may name a pair with a per-file minimum and another without.
- **The unit that needs confirming becomes the file.** The order's one
  `word_count` cannot carry a per-file rule, so when any requested pair has
  `m > 0` the admin confirms a count **for each source file**
  (`source_file.confirmed_word_count`, nullable, written only by the pricing
  write), pre-filled from the advisory count (§4) or, for an update order, from
  the changed count (§4a). `translation_order.word_count` is then their sum:
  the actual words, never the billed ones, so everything that reads it
  (display, the order list) means what it meant. A file with no advisory count
  (`.pptx`, `.pdf`…) is a blank the admin fills; nothing is guessed, as in §4.
  The advisory `word_count` is still never a price input.
- **No silent wrong number.** `estimateOrder` takes either a single total or a
  count per file. A single total for a pair that needs per-file counts throws
  `FileWordCountsRequiredError` (the route answers 422 and names the fix); it is
  never read as "one file". The client's estimate route answers `pending` in
  that case, as it does with no count at all. An order that names no such pair
  is priced exactly as before, from one total.
- **Frozen at approval, like the price.** `assertCanPrice` still lets an order be
  priced only while `submitted`, so a rate edit applies to **new orders only**:
  the approved price and the per-file counts that produced it are stored, and no
  later read recomputes either. Pricing again with the same counts and price
  changes nothing and records nothing (§3); a changed per-file count with the
  same total and price is still a change and is recorded.
- **Audited.** `order.priced` (`audit-spec.md` §2.6) gains the per-file counts
  in its `detail` (`files`, an object of source-file id to count). No new
  action, so no `CHECK` migration; only the schema migration below.
- **Never on a client route.** `confirmedWordCount` is dropped from a client's
  file by name, like `wordCount` (§4). The client sees the rate's setting
  through the rates they already see, and their price as before.
- **Schema v8**: `rate.min_words_per_file INTEGER NOT NULL DEFAULT 0` and
  `source_file.confirmed_word_count INTEGER`, both additive.
- **Not built:** a per-file minimum in a client plan's allowance (§10 states
  what is left open; the confirmed per-file count it needs now exists), a different
  minimum per file type, and a client-side per-file estimate screen (the
  estimate route accepts counts; the screen does not ask for them).

## 4c. A quote by match band against the client's memory (issue #159, 2026-12-31)

Until now an order was priced on its words at one rate per pair, whatever the client's own memory
already held. Louis decided on 2026-12-31, asked before any code: the admin can have an order's uploads
counted against the client's linked memory (§9), band by band, as advice; a rate may carry a
percentage per band, which only the admin sets; with none set every band is full price, so no price
that exists today moves; and the quote shows a line per band. The stack is TypeScript: the matching
is the existing exact and FS-2 fuzzy lookups, and no measurement points at the language. Declined: a
public price calculator with no sign-in (it publishes the rate card, and what range to show is a
commercial choice not made), the calculator alone, and bands shown with no effect on price.

- **The bands are the vendor tiers' names, without the context tier.** `PRICE_BANDS`
  (`portal-core/src/pricing.ts`): `exact`, `fuzzy_95_99`, `fuzzy_85_94`, `fuzzy_75_84`, `fuzzy_50_74`
  and `no_match`, each named as in `RATE_TIERS` (`vendor-core`, a test in `db` ties the two lists) so a
  band means the same in a vendor's pay and a client's price. `ice` is left out: a portal upload is
  matched against a memory, not placed in a project, and its neighbours' hashes are not compared. A
  repeat inside the upload is not a band either (it is counted as whatever the memory says); a
  repetitions band is not built.
- **The analysis is the admin's, run on request, and only advice.** `POST
  /api/admin/orders/:id/memory-analysis` opens the client's linked `.ctm` read-only (`openReadOnly`, as
  the client's export does: the CAT server may have it open), segments each DOCX upload with `core`'s
  rules (`assembleFile`, the update order's path), and for each requested target language puts each
  countable sentence's words in a band: `exact` when the memory has the sentence by hash
  (`retrievePair`), else the band of the best FS-2 score (`retrieveFuzzy`, floor 50, only for a
  language that spaces its words), else `no_match`. A semantic match is never consulted (spec
  `semantic-matching-spec.md` §4). The counts are stored per file and target
  (`source_file_band`, portal v18), replaced whole on each run with the run's time, and shown to the
  admin per target. A client with no linked memory is a 409; a file that is not a DOCX, a language
  with no segmentation rules, a package the word counter declines (past its inflation cap), and an
  update order's file whose earlier version can no longer be read are listed as not counted, never
  counted as all new. It runs on the request thread like the word
  count (§4): one admin's request, one order. Nothing here is logged: reading is not a change, and the
  counts decide nothing until the admin confirms them.
- **A rate's percentage per band, absence-based.** `rate_band` and `client_rate_band` (portal v18) hold,
  for a pair, a whole percentage from 0 to 100 of the per-word rate for each band but `no_match`, which
  is always the full rate. No row is 100. The percentages are part of the rate: they are saved with it,
  replaced with it whole, and a client's own rate brings its own (none is all 100, never the default's,
  §3a). **A rate may price by band or carry a per-file minimum, not both** (a 400): whether a minimum
  counts raw or discounted words is a rule nobody has set.
- **Pricing by band is a confirmation, like the per-file counts.** The admin's pricing may carry
  `bandWords`, the words per band for each requested target language, pre-filled from the analysis.
  Every target's bands must add up to the same total, which is the order's `word_count` (the bands
  split the words; they never change them), and `fileWordCounts` cannot come with it. Each target's
  line is `max(minimum price, sum of words x rate x percent / 100)`, rounded to the cent
  (`estimateOrder` with band counts); rush is on top as always (§2b). The counts are stored in
  `order_band_words` (portal v18) by `setWordCountAndPrice`, in `order.priced`'s detail (`bands`), and
  cleared by a pricing that names none: every pricing states its terms. A pair whose rate has no
  percentages prices the same from bands as from the total.
- **The quote shows the bands.** `quoteFor` given the band counts recomputes the lines from them, and
  each target's line carries a sub-line per band with words, percentage and amount, shown only when they
  add up to the stored price, as before. Bands with no words are left out.
- **What the client sees.** The client's rates (`GET /api/client/rates`) carry the percentages of their
  own rates: they are the client's prices. The client's own estimate before pricing is still on the
  total at the full rate, an upper bound; the confirmed price is the binding one, approved as before.
  The analysis and the band counts are not on any client route.
- **Margins are the admin's call.** A client discount lowers the price, never a vendor's pay, which locks
  from the vendor's own rates (`vendor-spec.md`); nothing warns when a band price falls below what a
  vendor is paid for it.
- **Not built:** the public calculator, an `ice` or repetitions band, analysis of a `.txt` or another
  format, analysis at upload, a client's view of the band split, and a warning on a band price under a
  vendor's rate.

## 5. Notification

`NotificationService` interface (`packages/portal-core/src/notify.ts`) with
one interface, two implementations. `ConsoleNotificationService` (in
`portal-core`, pure/no I/O) logs what would be sent — used when no SMTP
config is present. `SmtpNotificationService`
(`packages/portal-server/src/notification/smtp.ts`, via nodemailer) sends
real email; it lives in `portal-server`, not `portal-core`, because SMTP
is an I/O dependency and `portal-core` stays the same headless, provable-
by-test layer `CLAUDE.md` requires of `@cat-tool/core`. `buildApp` picks
`SmtpNotificationService` automatically when `PORTAL_SMTP_HOST` is set
(config in `portal-server/src/config.ts`: `PORTAL_SMTP_HOST`,
`PORTAL_SMTP_PORT`, `PORTAL_SMTP_SECURE`, `PORTAL_SMTP_USER`,
`PORTAL_SMTP_PASS`, `PORTAL_SMTP_FROM`, `PORTAL_ADMIN_EMAIL` — the last is
required alongside `PORTAL_SMTP_HOST`, since the admin has no address to
notify without it; so is a sender, `PORTAL_SMTP_FROM` or, per tenant, `from` in
the registry: there is no default, and a portal with SMTP and no sender refuses to
start, issue #306), otherwise falls back to `ConsoleNotificationService`.
Triggers:

- order submitted by a client -> notify admin (not when the admin enters the
  order themselves, §2a)
- order marked delivered -> notify client
- changes requested by the client -> notify admin, with the order's number and the client's name and
  never the comment (§2c); an acceptance notifies no one

Send failures are logged, never thrown into the request path — a flaky
SMTP provider shouldn't fail the order-submit/deliver API call itself.

**The admin is told whether mail is on** (issue #414, 2026-12-02). The deliver
form said "notifies client" whatever the configuration, and with no SMTP the
notice only reaches the log, so an admin who ticked the box believed the client
had been told. `NotificationService` now carries `sendsEmail`, a required
boolean each implementation states (`false` for the console one, `true` for
SMTP). The admin's order route (`GET /api/admin/orders/:id`) returns it, and the
form reads "notifies client" only for `true`; otherwise "mail is off: the client
is not emailed". It is one boolean taken from the service, never from the SMTP
settings, none of which goes to the browser. `true` means the notice is handed
to the SMTP server, not that it arrived: a send failure is still only logged.

## 5a. Webhooks for order events (issue #425, 2026-12-28)

Louis chose (2026-12-28) to build the portal's half of issue #425 in TypeScript, with port 443 only: the
other half, ports other than 443, waits for a receiver that needs one, because each port allowed widens
what the sender can be pointed at. The CAT server's webhooks (`vendor-spec.md`, the #125 and #206 notes)
are the model, and the portal shares their rules rather than copying them.

- **The outbox is in the tenant's portal file** (`webhook_endpoint`, `webhook_delivery`, portal v16,
  `db/portal/webhooks.ts`). The CAT server never reads a portal file, so the roster's outbox cannot carry
  these events, and a tenant's endpoints are its own by construction (the gateway gives each tenant its
  own app and file, §9a): no table gains a tenant column.
- **A delivery is written in the transaction of the event it reports.** An order's creation and each
  transition go through `insertOrderEvent`, which queues `order.<status>`; a pricing queues
  `order.priced` in the transaction that logs `order.priced`. A committed event is sent at least once and a
  rolled-back one never is. A queue at `MAX_PENDING_WEBHOOKS` for an endpoint takes the row as `failed`.
- **The body is ids and states only** (`portal-core/src/webhook.ts`, `serializePortalWebhookBody`): the
  delivery's id, the event, when it happened, the order's id, and the statuses it left and entered.
  Never a client's name or address, a price, a word count, a file or a note. A receiver that wants more
  reads it from the portal with its own credentials.
- **One sender for both servers** (`@cat-tool/webhook-http`, moved out of `server/src/webhook-send.ts`):
  the URL's shape and every address its name resolves to are checked at registration and again on every
  attempt, the connection goes to the address that was checked, no redirect is followed, TLS is verified
  and at most a few KiB of the answer is read. The signature, the URL and address rules and the retry
  schedule stay in `@cat-tool/vendor-core/webhook`, which the portal now imports for that subpath alone.
  The headers are the CAT server's (`X-Tessera-Signature` and the rest), so one receiver verifies both.
- **Admin only.** `/api/admin/webhooks` lists, registers, removes and pings endpoints; the secret is in the
  registration's answer and no other, and the list shows the host, never the path or query. Registering
  and removing are logged (`webhook.created`, `webhook.deleted`, the host as detail). The admin page has a
  Webhooks section.
- **A dispatcher per portal app** sends what is due on a timer and when a write queues something; it
  stops when the app closes. A failed attempt is retried on the CAT server's schedule, then `failed`.
- **A client's review is two more events** (issue #177, §2c, portal v17): `order.changes_requested` and
  `order.accepted`, through the same `insertOrderEvent`, with the same body: never the comment or the
  file it names.
- **Ports other than 443** (issue #457, Louis 2026-12-31): the operator's `WEBHOOK_EXTRA_PORTS`, the CAT server's
  list (vendor-spec #125 note), 1024 and up, shared by every tenant of the gateway.
- **Not built:** a per-event filter, a manual redelivery of a failed row, and a list
  of failed deliveries. Each is the CAT server's design when it is wanted.

## 6. Data model (`packages/db/src/portal/schema.ts`, new `.sqlite` file,
   `PORTAL_APPLICATION_ID`, through the shared migration runner)

- `client` — id, name, email, access_token (unique, bearer for the private
  link), created_at
- `rate` — id, src_lang, tgt_lang, rate_per_word, minimum_price,
  min_words_per_file (v8; a file counts as at least this many words when
  priced, `0` = off, §4b)
- `translation_order` — id, client_id, src_lang, notes, status (v17 admits
  `changes_requested` and `accepted`, §2c; the table is referenced, so the
  migration is the runner's first with foreign keys off), word_count
  (nullable until admin sets it: the admin-confirmed figure the price
  comes from, never a file's advisory count), price (nullable until
  word_count is set), previous_order_id (v7; nullable, the delivered order
  this one is a new version of, §4a), created_at, updated_at
- `order_target_lang` — order_id, tgt_lang (an order can request more than
  one target language; one row per requested pair)
- `source_file` — id, order_id, filename, content_type, byte_size,
  storage_path, uploaded_at, word_count (v5; nullable, **advisory**: §4.
  `NULL` is "not counted". It prices nothing and no client route
  returns it), compared_to_file_id and changed_word_count (v7; update
  orders only, §4a: the earlier file compared with and the words in new or
  changed sentences, advisory and never on a client route),
  confirmed_word_count (v8; nullable, the admin's confirmed count of this
  file, written with the price of an order a per-file minimum applies to,
  §4b; never on a client route)
- `delivered_file` — id, order_id, filename, content_type, byte_size,
  storage_path, uploaded_at
- `order_event` — id, order_id, from_status (nullable, null for the
  creation event), to_status, note, created_at, actor, actor_label
  (v3; append-only by trigger), delivered_file_id (v17; nullable, the
  delivered file of the same order a request for changes is about, §2c;
  the trigger covers it)
- `audit_event` — the shared audit log (v3, `audit-spec.md` §2, §2.6);
  v4 admits `order.priced` and `order.price_baseline` (backlog `#63`); v6
  admits `resource.linked`, `resource.unlinked` and `resource.exported`
  (backlog `#127`)
- `client_resource` — id, client_id, kind (`tm` or `glossary`), path (the
  operator's absolute path, never sent to a client), name, linked_at; unique
  per (client_id, kind) (v6, backlog `#127`, §9). Paths, not translation
  content: the files stay where their owner keeps them.
- `rate_band` and `client_rate_band` — a rate's (or a client's own rate's)
  whole percentage from 0 to 100 per match band but `no_match`; no row is
  the full rate; removed with the rate (v18, issue #159, §4c)
- `order_memory_analysis` and `source_file_band` — when an order's uploads
  were last counted against the client's memory, and each file's words per
  band for each target language; advice, replaced whole on each run, never
  on a client route (v18, §4c)
- `order_band_words` — the admin's confirmed words per band for each target,
  written with the price of an order priced by band and cleared by a pricing
  that names none (v18, §4c)

Files are stored on local disk under a configurable storage root
(mirrors the existing `account.storage_root` pattern in
`platform/schema.ts`), source and delivered files in separate
subdirectories, metadata only in SQLite — same "never re-derive, one
definition" discipline as the rest of the schema.

**The on-disk name is minted by the server, never taken from the
upload** (`mintStoredName`, `packages/portal-server/src/storage.ts`):
`orders/<order id>/source/<uuid>` and `orders/<order id>/delivered/<uuid>`.
v0 first stored files under the client's own filename, which is the
pattern the CAT server's storage rule forbids ("no function takes a path
from a request", `CLAUDE.md`) — the fix is not to sanitise the name but
to never build a path from it. The uploaded name survives only as
`filename` (its last path segment, `displayFilename`), for display and
for the download's `Content-Disposition`; `storage_path` never leaves
the server (the API strips it from every file it returns).

**Downloads are the delivery** (2026-09-22): a client fetches each
delivered file of their own order from
`GET /api/client/orders/:id/delivered-files/:fileId`; an admin fetches
an order's uploads and deliveries from
`GET /api/admin/orders/:id/source-files/:fileId` and
`.../delivered-files/:fileId`. Every lookup is scoped to the order in
the URL (`getSourceFile`/`getDeliveredFile` in `db/portal/files.ts` take
both ids), so a file id from another order is a 404, the same answer as
an order the caller may not see. A file whose bytes are gone from the
volume is a 500, not a 404 — the metadata says it exists, so its absence
is the server's inconsistency to report, not the client's mistake. The
bearer token can't ride on a plain link, so both screens download with
a `fetch` and hand the browser a blob.

## 7. Auth

- **Client**: a private link containing `client.access_token` as a bearer
  token. No password, no registration flow — this is one pilot client. Good
  enough for v0; a real login system is future work, not blocking the pilot.
- **Admin** (upgraded from v0's single shared-secret env var): a real
  account — `admin_user` (email, salted/hashed password) and
  `admin_session` (a random bearer token, stored only as its SHA-256
  hash, with an expiry) in `packages/db/src/portal/schema.ts`, migration
  v2. `POST /api/admin/login` (email + password) returns a session token;
  every other `/api/admin/*` route requires it as `Authorization: Bearer
  <token>`; `POST /api/admin/logout` revokes it. Password hashing
  (`scryptSync`, a random salt per password) and session-token
  generation/hashing are pure functions (`node:crypto` only, no DB/HTTP)
  — same headless discipline as the rest of `portal-core`. They began in
  `@cat-tool/portal-core/src/auth.ts` and moved to
  `@cat-tool/core/src/auth/credentials.ts` when the CAT server's accounts
  (`v1-spec.md` §2.5, backlog #27) needed the same four functions;
  `portal-core/src/auth.ts` re-exports them, one definition for both
  products. The DB repository (`packages/db/src/portal/admin.ts`) is what
  actually stores and looks them up. There is still exactly one admin account in practice (created
  via `pnpm --filter @cat-tool/portal-server run create-admin -- <email>
  <password>`, a one-off script, not an HTTP endpoint — self-service
  admin signup isn't a v0 need with one admin), but it's a real account
  now, not a env-var secret shared with every deploy config.
  `PORTAL_ADMIN_TOKEN` is gone.

## 7a. A lost admin password (issue #364, 2026-11-07)

The first deployment lost the admin's password and the only way back was editing `portal.sqlite` by hand.
There was no recovery for this login or for the CAT app's (`v1-spec.md` §4.1a), and none can be an
emailed link yet: SMTP is off by default and a reset link needs a design for who may ask.

**Decision: an operator command, run on the host.** `reset-admin-password [--tenant <id>] <email>`
(`portal-server/src/reset-admin-password.ts`) sets a new password for an existing admin, ends every
session that admin holds, and writes `admin.password_reset` in the same transaction
(`db/portal/admin.ts` `setAdminPassword`). The CAT app has its twin, `reset-account-password <email>`
(`setAccountPassword`, `account.password_reset`, in the account's tenant's slice of the log).

- **The host is the proof.** Whoever can run a command in the container can already read the volume; the
  command asks for no old password. The log names who ran it (`cli:<OS user>`, self-asserted, like
  `create-account`).
- **The password is never an argument.** A hidden prompt asked twice on a terminal, or the first line of a
  pipe (`db/shell-password.ts`, one definition for both servers). An argument stays in shell history and the
  process list. `create-admin` and `create-account` still take one for a first password.
- **At least 12 characters** (`passwordProblem` in `core/auth/credentials.ts`), counted in characters. Only the
  recovery enforces it; an older password keeps working.
- **Sessions end with the password.** Someone who had the old password must not stay signed in.
- **Nothing personal in the log.** The detail is the number of sessions ended; no address, hash or password.
  An unknown address writes nothing and is an error to the operator only.
- **The file must exist.** Opening a mistyped path would create an empty database and report success on
  nothing, so the command refuses a missing file. Opening it runs any pending migration, as every start does
  (portal v14 widens `audit_event`; platform v16 likewise).

Not in scope: a self-service emailed link, a "change password" screen for a signed-in person, and joining the
two logins (issue #363). TypeScript, not Rust/Wasm (asked 2026-11-07: a database update, no hot kernel).

## 8. What's manual in v0 / where the CAT tool plugs in later

Manual today: actual translation production (Trados/DeepL by hand),
**confirming** the word count (the count itself is automatic for `.docx`
and `.txt`, but advisory: the admin checks the pre-filled total and
confirms it, and only that sets the price, §4; for `.pptx`, `.xlsx`,
`.pdf` and an unspaced source language there is no figure and the admin
counts by hand), deciding when to move an order to `in_progress`. Moving the files themselves is not: since 2026-09-22 the
admin downloads the client's uploads and the client downloads the
delivered translation from the portal (§6), which is what §1 said the
portal was for. Notification delivery now has a real channel
(`SmtpNotificationService`, §5) — configuring `PORTAL_SMTP_HOST` is all a
deployment needs to stop relying on console logs.

Future CAT integration point: a `CatToolProductionAdapter` implementing
`ProductionAdapter`. It is additive; it does not require touching
`translation_order`, pricing, or the status machine. The word count no
longer waits on the CAT tool: it already runs on `@cat-tool/core`, by the
lighter path §4 describes and not through `assembleFile`/the segmenter.
What a CAT project would add is a count of the *segmented* file (matches
and repetitions), which is a different number from this one and belongs
to analysis and pay (`#49`), not to the quote.

## 9. A client's own memory and glossary (backlog #127, 2026-10-10)

A client's translation memory and glossary are theirs: they can download
them whenever they like, as TMX and CSV, from their page. Decided
2026-10-10 (Louis chose the dedicated-file model over a filter):

- **A link names a whole file.** `client_resource (client_id, kind, path,
  name)`, one `.ctm` and one `.ctg` per client at most, set by the operator
  with `pnpm --filter @cat-tool/portal-server run link-client-resource --
  link <client-id> tm|glossary <absolute-path>` (also `unlink`, `list`).
  Never an HTTP endpoint: the path is typed by the person who owns the
  file. The operator links only a file that is that client's alone, since a
  client takes all of it; a base memory shared with other clients is never
  linked. A client sees a name and a download name, never the path.
- **Read, not opened.** The file belongs to the CAT server's owner. The
  portal reads it through `openReadOnly` (`query_only`, no migration, no
  backup, no integrity check) and only at the newest format version.
- **What leaves.** The memory's text, languages, dates, quality and unit
  identity; not who created or changed a unit, notes, neighbour hashes, usage
  counts or properties outside `client`/`domain`/`subject`/`register`. The
  glossary's live renderings with `preferred`/`allowed`/`forbidden`; not
  notes, authors or the decision log.
- **Routes.** `GET /api/client/resources` (kind, name, download name) and
  `GET /api/client/resources/:kind/export`, scoped by the client's token and
  the kind alone: another client's link, a kind never linked and an unknown
  kind are one identical 404; an unreadable file is a 503 and a memory above
  100,000 units a 413. Each download is logged as `resource.exported` before
  the first byte goes out.

## 9a. One portal per tenant (backlog #208, 2026-10-23)

The portal serves several Language Service Providers from one server, each with its own
`portal.sqlite`, storage folder, admin, clients and rates (`tenant-spec.md` D13, O2). Nothing in
the v0 design above changes for a tenant: **a tenant's portal is this portal, unchanged**, built
over that tenant's own file and folder. What is new is only how a request finds its tenant.

- **A host picks the tenant.** `portal-server/src/gateway.ts` builds one app per registry entry and
  routes by the request's `Host`; an unknown host is a 404 naming nothing, never a fallback. The SPA's
  root-relative `/api/...` calls and a client's `/client.html#token=...` link are untouched.
- **The registry** (`PORTAL_TENANTS_FILE`, JSON: `{ tenantId, host, dbPath, storageRoot, from?,
  adminEmail?, displayName?, currency? }` per tenant) is written by `add-portal-tenant`. Reading it refuses entries that share a
  number, host, file or folder, or put one folder inside another.
- **No registry, no change.** Without `PORTAL_TENANTS_FILE` the server is the single portal from
  `PORTAL_DB_PATH` and `PORTAL_STORAGE_ROOT` on any host, as before. The first tenant adopts that file
  by `add-portal-tenant -- <id> <host> --db <path> --storage <path>`: no data moves.
- **An admin per file.** `create-admin`, `link-client-resource` and the seed take `--tenant <id>` (needed
  once a registry has several tenants, so a command never guesses whose file it changes). The same email
  can be an admin of two tenants with two passwords; a session or client link of one is a 401 on the other.
- **The name a portal shows is the tenant's, and the repo names none** (issue #310, `tenant-spec.md`
  D12). The shipped pages carry a `{{portalName}}` placeholder in their title and heading, filled by the
  portal app when it serves `/client.html` and `/admin.html` (HTML-escaped, so a registry value cannot
  inject markup), from the tenant's `displayName` (registry key, `add-portal-tenant --display-name`),
  else `PORTAL_DISPLAY_NAME` (the single portal, and the shared default), else `Translation Portal`.
  Done by the server and not by the page, so there is no pre-login API route to guard and no flash of a
  neutral name; the two files are read once at start. The page scripts name no one.
- **Mail is the tenant's.** The SMTP transport is the operator's, shared; `from` and the admin's address
  are per tenant, so a tenant's clients are mailed in its name.

## 9b. Admin screens for clients and rates (issue #328, 2026-10-29)

The admin page lists and prices orders; until now a client and a rate could only be made with API
calls. The page gains a navigation bar and two screens over the routes that already existed
(`GET`/`POST /api/admin/clients`, `GET`/`POST /api/admin/rates`):

- **Clients.** A table of clients and a form (name, address). Each row can show and copy that client's
  private link, `<page origin>/client.html#token=<access token>`, built in the browser from the client's
  token, which the admin routes already return. The link is the client's whole credential (§7), so it is
  shown to the admin and nowhere else, and the portal mails it to no one.
- **Rates.** A table and a form (source language, target language, per word, minimum price, minimum words
  per file). Saving a pair that exists updates it. Values are shown in the portal's currency (§9c).
- **The two routes now check their input**, which a form makes necessary: a client needs a name (at most
  200 characters) and an address that has the shape of one (at most 254), and a duplicate address is a 409
  rather than a 500; a rate needs two different language tags (`en`, `pt-BR`), a per-word rate above zero and
  a minimum price of zero or more, both finite. Neither screen edits or deletes: a client's token must not
  change under a link already sent, and a rate is one row per pair that saving overwrites. A client's own
  rates (§3a) are reached from the Clients screen and can be removed.
- Not here: mailing the link, editing or deleting a client.
- **The order list names each client** (issue #413, 2026-12-02). `GET /api/admin/orders` returns each
  order with its `clientName`, as the Deadlines screen's route already did (§9e), from one helper so the
  two lists cannot differ; the Orders screen prints the name, with `client #N` as the fallback. Before,
  it printed only the number. A client's own routes never carry the field.

## 9c. The portal's currency (issue #327, 2026-11-02)

A price is a bare number (`translation_order.price`, `rate.rate_per_word`, `rate.minimum_price`); the
portal's currency is what says which money it is.

- **One currency per portal.** An order's lines add up to one total that the client approves once, so they
  share a currency. A rate per currency would need a total per currency, as the vendor ledger keeps, and is
  left to whoever needs it (#331 is the nearest card).
- **Where it comes from**: the tenant's `currency` (registry key, `add-portal-tenant --currency`), else
  `PORTAL_CURRENCY`, else `USD`, which is what every page showed before. It must be an ISO 4217 code the
  runtime knows (`isCurrencyCode`, `core/model/currency.ts`): `eur`, `€` and `XYZ` are refused at start.
- **The file remembers it, and an approved price never changes currency.** `portal_currency` (portal v9) holds
  one code, written at start by `settlePortalCurrency`. A start with a different code moves it only while no
  order has a price; otherwise the portal refuses to start, because approval is consent to an amount in one
  currency (§3) and relabelling it would show the client a different price. Not an audit event: it is
  configuration read at start, and since it cannot move under a price every `order.priced` is in the one
  currency the row names.
- **Shown by the browser's own formatting.** The server fills `<meta name="portal-currency">` (as it fills the
  name, §9a) and the pages format every amount with `Intl.NumberFormat`: the order list, an order, the approve
  button (which states the amount it approves) and the rates screen, where a per-word rate keeps up to four
  places. No page writes a symbol of its own. Mail quotes no price, so it has nothing to format.

## 9d. Client contacts (issue #318, 2026-11-03)

A client may have **contacts**: people at the client who will sign in to the tenant's portal with
Microsoft or Google, beside the private link (`sso-spec.md` D6, §2b). Phase A is built: `client_contact`
(portal v11; an address only, unique per portal file in lower case, disabled without being deleted) and
`client_contact_identity`, with the admin's Contacts screen. Phase B (#342) is built too: a contact is
linked by a one-time sign-in link the admin copies (never by an address), then signs in with Microsoft or
Google through the portal's own callback host and holds a contact session that opens that client's orders
only. The admin can turn a client's private link off once a contact can sign in (`client.link_enabled`,
portal v12); every existing client keeps its link. Decisions and refusals: `sso-spec.md` §2b.

## 9e. A quote and the translator's own due dates (issue #179, 2026-11-04)

For a solo translator, and useful to any tenant: a printable quote for a priced order, whose total is always the
order's stored price, and an admin-only due date per order (`due_at`, portal v13) with a Deadlines screen. Neither
reaches a client route. Decisions, and what waits for Epic 13, are in `solo-translator-spec.md`.

## 10. A client plan: a monthly word allowance (issue #220, built 2027-01-01)

Decided 2026-10-11 (Louis): this feature is written down now and built when
the time comes. It is generic on purpose. Nothing in it names a client, and the
terms of any particular agreement (rate, allowance, term, rollover) are set by
the operator per client, never shipped as defaults. Built 2027-01-01 with the open
questions settled by Louis the same day (below).

**What.** An operator can give a portal client a *plan*: an allowance of words
per month at a stated per-word rate, for a term, with unused words carried over
for a stated number of months. An approved order draws its confirmed word count
from the allowance. The client's page shows the plan and the balance. The portal
charges nothing for covered words: the monthly fee is invoiced outside it (§3 and
idea `#178` keep payment out of scope), and the portal only says what was drawn.

**Why it is a separate design.** §3 prices one order at a time:
`max(wordCount * ratePerWord, minimumPrice)`. A plan is a fact about *several*
orders over time, and the lifecycle in §2 links no two orders. The new thing is
the balance, so most of the design is about keeping the balance honest.

### Rules

- **A draw is a row, never an edit.** `plan_draw` (portal v19, append-only by
  trigger, actor required, the same shape as `order_event` and `assignment_payable`)
  records `(plan_id, order_id, tgt_lang, words, kind, month, created_at, actor)`
  with `kind` one of `draw` or `release`. The balance is **derived** from the plan
  and its rows when read and never stored, so it cannot disagree with the history
  that produced it. A cancelled order writes a `release` row that reverses its
  draw; nothing is deleted or updated. One draw and one release per order and
  target at most, held by a unique index, so approving twice or cancelling twice
  can never count twice.
- **A draw is frozen when the client approves.** It is written in the transaction
  of the approval (`setStatus`), from the words the pricing covered. Recomputing
  coverage later from a changing set of orders would change what an earlier
  approval covered after the client agreed to it. This is the §2 rule again:
  approval is consent to the figure that was shown, so the figure is fixed at that
  moment.
- **A pricing states what the plan covers, and an approval must find it still
  true.** Pricing an order of a client whose plan is in force stores, per target,
  the words and the words covered (`order_plan_quote`, replaced on each pricing
  like the band words), read against the balance of that moment. Other priced
  orders reserve nothing: only an approval draws. At approval the coverage is read
  again; if the plan now covers a different number of words for any target (another
  order was approved first, the plan ended, a month began), the approval is refused
  (`PlanCoverageChangedError`, a 409) and the admin prices again. An order priced
  with no plan in force draws nothing, whatever holds at approval.
- **The price shown to the client does not change meaning.** `translation_order`
  still carries a price and `assertCanApprove` still compares it with what the
  client's page showed. For a plan order that price is what the client pays on top
  of the plan: the overage and the rush surcharge (below), and 0 when neither.
  The plan adds a derived statement beside it ("covered by your plan: N words,
  M remaining") and changes neither the transition table nor the approval rule.
- **Carry-over is first in, first out.** A month's unused words stay usable for
  the plan's carry-over months and then expire. A draw takes from the oldest
  usable month first, and a release gives the words back to the months they were
  taken from, so words released after their month expired stay expired. Both
  rules are pure functions in `portal-core` (`planBalance(plan, events, at)`,
  `plan.ts`), provable with no database, like `pricing.ts`.
- **Words beyond the allowance** are priced at the plan's rate unless the plan
  names an overage rate. The balance never goes negative: the part of an order
  that exceeds it is the order's overage, stated, not hidden.
- **A plan ends, it is not edited.** Changing terms means ending the plan and
  creating a new one, so a past month is always read under the terms that held
  in it. `client_plan` and `client_plan_end` are immutable by trigger. An end
  date is the first day the plan is no longer in force, a calendar date after
  today and after the plan began, so no month already granted and no draw already
  made (all are today or earlier) falls outside the plan.
  Renewal is a new plan row; two plans of one client may not be in force on the
  same day. Notice periods and exit terms are contractual and are not enforced by
  the software.
- **Operator-written only.** Plans are created and ended through admin routes
  (`/api/admin/clients/:id/plans`). No client route can write one, and a client's
  own route (`GET /api/client/plan`) reads only the plan in force for the link's
  client, with no other client's id anywhere to name.
- **Audited.** `plan.created`, `plan.ended`, `plan.draw`, `plan.release` and
  `plan.exported` are `audit_event` actions, widened in portal v19 with
  `rebuildTable` as a literal, never an import of a live list (the snapshot
  invariant in `CLAUDE.md`), and `db/check-lists.test.ts` ties it to
  `PORTAL_AUDIT_ACTIONS`. A detail carries ids, words and terms, never a note or a
  client's name.
- **One currency per plan, never converted**, as in the vendor ledger: the
  portal's own (§9c), recorded on the plan when it is made. The plan's history
  (every draw and release with the balance after it, optionally one month) is
  exported as CSV through the shared cell guard in `core/model/csv.ts` and logs
  `plan.exported` with a count and a digest. It is called a history, not a
  statement, because "plan statement" already names the chat connector's D15
  statement (`GLOSSARY.md`).

### Decisions (Louis, 2027-01-01)

- **Several target languages.** An order with two target languages draws its words
  once per target language, since the work is done per language, taken in the
  order's target order.
- **Month boundaries.** Months count from the plan's start date, so a term is
  always whole months. A plan starts on day 1 to 28 of a month, so every month of
  it begins on the same day number and none is clamped.
- **Money type.** A plan stores integer micros (`rate_micros`,
  `overage_rate_micros`), as the vendor ledger does. The one conversion to the
  portal's price, a decimal number, is `microsToAmount` in `plan.ts`, to the cent,
  half up; the admin types a rate as a decimal and `parseAmountMicros` reads it.
- **The per-file minimum** (`#222`, §4b). A file under the minimum draws the
  minimum: a target's plan words are `billableWords` under that pair's rate when
  the rate has a per-file minimum, and the confirmed total otherwise. A pair with
  no rate is still covered, at its confirmed words.
- **Pairs.** A plan covers every language pair the client orders; it names none.
- **Covered words cost nothing on the order**, since the monthly fee is invoiced
  outside the portal; neither the rate's per-word price nor its minimum price
  applies to a plan order.
- **Rush** (`#160`, §2b). The surcharge is charged on top: its percentage of what
  all the order's plan words would cost at the plan's rate, covered words included,
  shown as its own line. The plan draws only words, never money.
- **Match bands** (`#159`, §4c). A plan order is priced from the plan, not by band:
  pricing one by band is refused (a 400), since a covered word costs nothing whatever
  its band and a band would only move the overage by an arbitrary split.
- **Orders created by an admin** (`#221`): the draw is written at approval, so
  the actor on the draw is whoever recorded that approval.

### Tests (test first, per `CODING.md`)

- The balance equals allowance minus draws plus releases, for any order of rows.
- Cancelling an approved order restores its words exactly once (idempotent).
- Words expire after the carry-over window and a draw takes the oldest first.
- Approving the same order twice writes one draw.
- A client cannot read or write another client's plan, and cannot write its own.
- The price a client approves is unchanged by the plan.
- Appending to `plan_draw` works; updating or deleting a row aborts.

### Related

`#160` (delivery date and rush), `#178` (invoicing and payment), `#221` (an admin
enters an order for a client), `#222` (minimum price per file), `#159` (a quote
that reflects the client's own memory), `#163` (update orders quoted on what
changed), `#179` (solo-translator mode).
