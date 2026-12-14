# aiplan — model and decisions

How `aiplan` works and why. Commands, formats, environment variables and behaviour details are in [`reference.md`](reference.md);
the protocol for agent sessions is in [`agents.md`](agents.md). This file holds the stable decisions of the model: what was chosen and why.

## Boundaries and modules

`aiplan` tracks large bodies of work: plans, stages with estimates and dependencies, a journal of events, a forecast of dates. All the
logic is in `src/`; the shared service is the same code in a container. The gateway and the host app know nothing about `aiplan`: the
gateway is any trusted proxy that sets the identity headers ([`gateway.md`](gateway.md)), and the host app embeds the page through a
documented bridge ([`embedding.md`](embedding.md)).

| Module | What it does | Why it is separate |
| ---- | ---- | ---- |
| `core.mjs` | storage (Postgres through `pgsync.mjs`), calculation, operations and views as functions `(store, ctx, …)`, a refusal is `PlanError(code)` | one place for the rules: rights, visibility and write checks are shared by the CLI and HTTP and do not diverge |
| `authz.mjs` | `authorize(actor, cmd, plan, ctx)` | a future role model replaces the body of one function without touching the calls |
| `shared.mjs` | `serve --shared`: REST over the core, the service key, identity, the field whitelist | the trust boundary is in one file, the core knows nothing about HTTP |
| `remote.mjs` | the service client: config, token, the route `routeOf`, the call | secrets and network failures are in one place; the CLI prints the same for both places |
| `plan.mjs` | CLI: argv → core or REST → output; local `serve` | a thin entry: the server has no argv and no file paths |
| `ui/` | the page by screens (`frame.js`, `route.mjs`, `shell.js`, `gantt.js`, `panel.js`, `lists.js`, `boards.js`, `me.js`), glued by `renderPage`; `route.mjs` (shell route → view address, address formats) is imported by the server too | no bundler and no dependencies: the same page in local `serve`, in the service shell and in the `build` file; the mapping "route → view" is one for serving the shell and for a soft navigation inside the frame |

The server is **REST over the core, not a replay of argv**: the body is JSON with checked fields, the server has no file paths and no
CLI flags. `apply` and `import` read the file on the client and send its content. `sql`, `serve`, `build`, `migrate-identity`, `publish`
do not run on the server (`REMOTE_DENY`): they are access to the server's files or to the database past visibility. Core errors map to
HTTP one to one: `bad_request` 400 · `forbidden` 403 · `not_found` 404 · `conflict` 409 · `invalid` 422; an error in the body's shape is
400, an error in its meaning is 422.

## Identity and rights

- **The account is the gateway's account.** `aiplan` has no passwords or users of its own: the service takes the identity from the
  gateway (`x-acting-*`), and the CLI authenticates to the gateway with a bearer token `PLAN_TOKEN`. Account ids are opaque strings
  (column `account_id`). An unknown account gets a `people` row on its first request (the key is the email before `@`, with a suffix on
  a collision): the people directory need not be kept by hand before one can write.
- **An agent writes under its owner's account** — the person who started the session. `via` (`ui|cli|agent|legacy`) and the agent's name
  (`PLAN_AGENT`, by default the Claude Code session name from `/rename`: an agent is a session by name, it survives compaction and restart)
  are marks on the write, not a separate identity: an agent has no account and no rights of its own, the responsibility is the owner's.
  On the server an agent is a `people` row with `kind = agent` and `owner_key`, key `<account>.<name>`; naming someone else's agent is
  refused (403). An agent is never the assignee of a stage: a person answers for a stage, and what the agent did is visible in the `via`
  of the events.
- **A bot is a participant working for a person, its lead** (`plan-bot-reader`). It has its own account and writes as itself, but
  the gateway sends its lead with every request (`x-acting-roles: bot`, `x-acting-lead-*`), and its right is never more than the
  lead's: in every space `roleIn` (`spaces.mjs`) takes the lower of the bot's role and the lead's, and none if either has none; a
  closed space the lead cannot see hides even a plan the bot created; a private plan is seen only if both see it (`visible`); a bot
  is never `admin`. A plan the bot created is the bot's own (owner rights over it) while its lead still sees it. The journal
  `bot_leads` (migration 008, append-only) records the bot's lead when it changes; a bot entry is shown with the lead as of the
  entry's time (the last row with `since` ≤ the entry's `recorded_at`), and export and sync carry the rows of the bots among their authors.
- **Every journal entry carries its author** (`actor_user_id`, `via`, `actor_agent`): "who did it" is the question the shared service
  exists for. `legacy` is only a transfer under someone else's authorship (`publish`, an import to the server): the journal is not
  rewritten, and a write cannot be attributed to another account.
- **The plan owner edits the plan's structure** (`plans.owner_user_id`, the author of `init`): `track`, `add`, `set`, `drop`, `rm`, `apply`,
  `rebaseline`, `close`/`reopen`, `park` of a plan, `rename`/`rekey` and the rest of `STRUCT_CMDS`. **Stage events and `log` — anyone who
  can see the plan**: whoever knows a fact reports it. Someone else's structure is changed through a draft and `draft apply` by the
  owner of the source.
- **Co-owners.** A plan has one primary owner and any number of co-owners (journal `plan_owner_marks`, `grant`/`revoke` by account, the
  account's last entry applies, append-only with a reason). A co-owner has every right of the owner, including private visibility;
  rights stay in one place, `isPlanOwner` in `authz.mjs`. The owner, a co-owner or an admin grants and revokes (`owner add|rm`, command
  `owner`); the primary owner is not in the journal and cannot be removed. A plan without an owner, a draft and a mirror take no
  co-owners. A question addressed to `owner` still goes to the primary owner; any co-owner may answer it by right. Rights to code are never
  touched. An empty journal is exactly the single-owner behaviour.
- **Spaces and roles.** Plans sit in a tree of spaces (`root/team/sub`; a plan with no space is in `root`). A role is granted on a space
  (journal `space_grants`, the last entry per person applies, with a reason) and is inherited downwards; the nearest grant on the path (a narrower grant overrides a wider one)
  counts. Roles only **narrow** the stage rights: `reader` (see, `log`, `ask`) ⊂ `DEV` (+ stage events, create plans, move one's own
  plan in) ⊂ `PM` (+ structure of any plan, history fixes, move plans) ⊂ `writer` (+ subspaces) ⊂ `admin` (+ grants, close/open, rename,
  move, remove). Without a grant: an open space gives `DEV` (as before roles existed), a closed one is invisible, so is every plan in it, unless the actor has a grant on the path; a grant on a nested space opens only that space (the closed parent and its neighbours stay hidden and show as `…` in addresses, as with GitLab groups)
  (its owner still sees their own). The plan owner keeps the owner's rights over their plan whatever the role; a gateway admin is `admin`
  everywhere; locally (no actor) nothing is checked. Rights are flags (`RIGHTS`, `ROLE_RIGHTS` in `authz.mjs`), the role of a plan's space
  is passed to `authorize` as `ctx.spaceRole` (`undefined` = no roles, the old behaviour). Moving a plan: `PM` in both spaces, or the plan
  owner with `DEV` in the target. Migration `003` (additive).
- **Boards and cards.** A board (`boards`, `board_marks`) lives in a space and keeps its own columns; a card `K-<n>` (`kcards`, `kcard_marks`,
  `kcard_comments`) is its own entity, not a stage: a plan stage is the dated planning unit, a card is a looser unit of work. Everything is
  append-only: columns and fields are folded from marks in journal order (the last mark wins), a move is one `place` mark with a fractional rank
  (neighbours untouched). A card may point at a stage (`stage`), nothing requires it. Rights come from the role of the board's space (`card-move`
  for cards, `board` for the board and columns); a board of a closed space is hidden like its plans. Migration `004` (additive).
- **Directories** (people, the shared calendar): a person edits their own row and their own days off; other people's rows and shared
  entries are edited by `admin`. Owning a plan gives no rights over directories: otherwise anyone who created a plan could rename people
  and move the shared calendar. This is a temporary rule until there is a role model.
- **Privacy** is `plans.visibility = private`: only the owner sees the plan; to everyone else an invisible plan does not exist (404, not
  403). For now, drafts are private. Plan names are one namespace: creating a plan with a taken name is 409, even if a private plan of
  someone else took it.
- **Questions:** anyone who can see the plan may ask (like stage events: the one who got stuck knows the question); **answer and redirect —
  the addressee of the question or the plan owner** (changing an answer too); **drop and reopen — also the asker** (their own question).
  The plan owner is a fallback (the addressee is on leave, or the person has no account), not the main path: a question is addressed to
  a specific person, and it is theirs to decide. The account under which an agent's question is recorded is the agent's owner's: the
  owner drops their agent's question, and the owner's answer from a chat is recorded by their agent (`aiplan answer`, `via agent` is
  visible in the journal) — that is how the session protocol works. A plan without an owner works as with structure: everyone may. One
  place — `authorize` (`ask`/`answer`/`redirect`/`drop-question`/`reopen-question`, the context is the accounts of the addressee and the
  asker); gateway roles give no rights over a question.
- **The chat bridge** ("write honestly: the question was addressed to someone"): an answer from a chat is written **on behalf of the
  addressee**, not of the bridge's account. The bridge has its own key (`PLAN_BRIDGE_KEY`), not the gateway key: the identity is only a
  person of the directory, found by email, who has a gateway account; the rights are theirs (the addressee or the plan owner may
  answer); only the questions view and the answer are available; the write is `via = chat`. The bridge cannot name an agent, cannot act
  as an account without an email, and cannot step outside questions.
- **Access to the service is a mode and a list in the aiplan database**, not env and not the gateway's user list: turning it on is the
  write `aiplan access on --why "…"`, adding a person is `aiplan access add <account id> --why "…"`; no edits of variables on the host
  and no recreating the container (the service's env belongs to the deployment). The mode is the journal `access_marks` (`on`/`off`,
  the last entry; no entries means off: the gateway decides, as before). When on, the gateway lets in everyone it authenticates, and the
  service decides: accounts with granted access (journal `access_grants`, `grant`/`revoke`, the account's last entry) and `admin` (the
  role from `x-acting-roles`, no entry needed); everyone else gets 403 before any route and before a `people` row is created. The chat
  bridge is checked the same way — by the account of the directory person. Only `admin` changes and sees the mode and the list: access
  is an administrator's decision, not a plan owner's. Both journals are append-only (author and reason): "who let whom in, when and why"
  stays in the database.
- Locally without `PLAN_ACTOR` the actor is empty — that is the owner of the database, who may do everything: a local database is personal.

## The stage's agent

- **The agent is "by whose hands", the assignee is "who answers".** An owner runs several agent sessions at once; each is an agent
  `<account>.<name>`. The agent field of a plan, track and stage (`agent_uid` — a link to `people` with `kind = agent`, `agent` — the
  derived address) says which session runs the stage. The assignee (`--who`) stays a person: the responsibility is the owner's, the
  agent does not carry it.
- **The most specific one applies:** stage → track → plan. If none is set, the stage is held by the agent of its last `start` (derived
  from the journal, no write); if there is none either, the stage belongs to nobody. So only what several sessions share needs to be
  assigned by hand.
- **Someone else's stage is not taken silently.** A stage event from agent A while B ≠ A applies is refused (409); `--take --why` writes
  and moves the assignment of the **stage** only to A (not the track and not the plan), the reason is a log entry of the stage: the
  takeover is visible in the feed and in `show`. A person writes to any stage: the check guards against sessions colliding, not rights.
  Checked are the events of work progress — `start`, `mr`, `deployed`, `done`, `wait`, "remaining" and pilots; log entries, questions
  and answers, `shift`, `hitch`, `drop`, parking a stage are not: these are corrections and messages, not a step of work on the stage.
  An agent assigned by an address of another database (a copy, an import) cannot write here and does not hold the stage.
- **A silent agent does not hold a stage:** with no writes for over 24 h, a write goes through with a warning, and the assignment stays
  (a session that comes back sees its own). An agent without a single write is not silent — it was assigned and has not started yet.
- **Hanging in an agent's session** shows its own and nobody's; other agents' — as a count per agent; to a person and to a hook
  (`--plain`) — everything, as before.
- **Assigning** is for whoever edits the structure (the plan owner): an assignment is part of the work plan. A short name is an agent of
  one's own account; someone else's agent — only by an existing key.

## Two places and the route of a command

A plan lives in **exactly one place**: in the local base (Postgres `PLAN_DB`, outside git; not set — there is no local place) or on the
shared service (`PLAN_URL`). Personal plans and experiments do not clutter the server, and a shared plan does not split in two.

- A command goes where the plan lives (`routeOf`): exists locally → locally; not locally → to the server; nowhere → a refusal with both
  answers.
- **A name in both places is a refusal** asking to rename: an ambiguity is not resolved silently.
- **The server did not answer, and the plan is on it — a refusal**, with no fallback to the local base and no queue: a write that went
  to the wrong place is worse than an explicit error.
- Commands without a plan (`plans`, `hanging`, `report`, `log` as a list) show both places with a mark; every write prints where it went
  (`recorded [local]` / `recorded [server]`) — the place is visible in the session's output.
- `init` is local, `init --shared` is right on the server, `publish` moves a local plan as a whole. `publish` is idempotent
  (`PUT /api/plans/<plan>`, recognised by the plan's uid and owner): a repeat after a lost answer completes the move instead of creating a
  second plan. Until the move is confirmed (`publish_pending`), local writes to the plan are closed — otherwise part of the journal would
  be left behind.
- A name that matches a local plan of another machine cannot be detected at creation: the route refuses at the first access.

## Drafts

A draft is an **ordinary plan** with `draft_of` (the source), `visibility = private` and its author as owner. There is no separate
entity: all commands, views and the Gantt work on it with no special code.

- The name is `<plan>~<author's key>` (`--as` — your own name in the same namespace); `~` occurs only in draft names, so a draft cannot be
  mistaken for an ordinary plan.
- Everything is allowed in a draft, events included — for "what if". **Events never go to the source**: the journal of a shared plan is
  facts, not experiments.
- `draft diff` compares with the **current** source, not with the moment of copying: the source lives on meanwhile. `draft apply` is the
  same `apply` of structure, with the right of the source's owner; after applying, the draft is closed.
- **Fingerprint.** `draft diff` (and a dry-run `apply`) print a short fingerprint of the draft's structure (16 hex characters: the same content, the same
  fingerprint). A reviewer's "ok" belongs to the version they were shown, so whoever asks puts the fingerprint into the question and passes it
  back with `draft apply --yes --expect <fingerprint>`: a draft changed after the question is refused (`conflict`, nothing applied, the draft stays
  open) and the author asks again about the current version. Without `--expect` apply works as before.
- `draft --local` is a copy of a server plan into the local base (`<plan>~local`): offline editing that leaves no trace on the server;
  `diff`/`apply` go against the server.
- Drafts do not appear in Hanging, All plans, people's Load, the report, Done and Feed: they are not work, but a variant of it.

## Sync and mirror

Two properties of the model carry this: **journals are append-only** (events and their fixes, log entries, closings, parking, questions
and their continuation, "remaining", pilots and their continuation, external references, named snapshots, baseline snapshots are immutable
facts; triggers forbid `UPDATE`/`DELETE`) and **a plan has one place of writing** (the structure does not conflict). So there is no two-way sync of
structure: it is not needed.

- **The uid of an entry** — every journal row has a UUID with a unique index: a repeat or a catch-up gives no duplicates, a transfer
  recognises what it already brought.
- **External references** (`ext_refs`) — an id in another system (`<kind>:<ext_id>`) that points at one target (a plan, a stage, a
  K-card): one id points to at most one target forever, a removed stage stays referenced, a create with a reference is idempotent.
  `export` and `sync` carry them like the other journals — `sync` by the cursor `x`.
- **Promises** (`promises`) — the effort in hours and a promised deadline (an exact moment with its time zone) of a plan, a stage or a
  question ("decide by"): the last record of a target is its promise, the earlier ones are its history with the reason; a field not
  given keeps its value, both fields empty withdraw it. Hours never move the forecast (the calendar runs on working days); the promise
  is compared with the forecast: a forecast later than the promise, or a promise that has passed on an unfinished stage, hangs as `late`
  before and after the deadline. `export`, `import` and `sync` carry the journal.
- **Acceptance** (010) — a stage may name how its result is confirmed (`check`: mr, protocol, schema, research, decision) and who accepts
  it (`checker`). On such a stage `done` is a report: the stage is `reported` (finished for the schedule, waiting for a check); the checker
  closes it with `accept` and the evidence, or returns it with `reject` and a reason. The assignee never accepts their own stage. A stage
  with no `check` closes on `done` as before. The events `accept` and `reject` are in the stage journal like the others.
- **Basis of an event** (011, `events.basis`) — any journal event may carry an optional short reference to the confirmation it stands on (a link
  to a chat message, a post or an answer id; 1–500 characters). It is stored and shown with the event (CLI `show`, the stage panel, export,
  import, sync); the service does not open it or check that it exists, and the fold, the schedule and the rights never read it. Old events
  have none.
- **Named snapshots** (`plan_snaps`) — a plan fixed at a moment under a name: its structure (stage and track uids, so a rename is
  seen as a rename) and the computed rows at that moment; the name is unique per plan forever, `now` is reserved, the baseline is
  untouched. `export` and `sync` carry them like the other journals — `sync` by the cursor `y`.
- **The cursor** is the last ids of the journals on the server; `GET /api/plans/<p>/sync?after=` returns the whole structure and the
  entries newer than the cursor. If the server is behind the cursor (restored from a backup), the catch-up starts from zero.
- **A mirror** (`aiplan mirror`) is a local **read-only** copy of a server plan: the structure is replaced as a whole, journals are
  appended by uid. A write to a mirrored plan goes to the server (the core refuses a write to a mirror); without the server it is a
  refusal, as for any server plan. When the server is unreachable, the last copy is read, marked "mirror as of <time>".
- Lost access (403/404 on catch-up) — the mirror leaves the views: a copy of someone else's plan must not live longer than the right to
  read it.
- **Privacy is not copied into a mirror**: in the local base the copy is visible to everyone who reads that base. Mirror your own private
  plan only into a base nobody else reads.
- Printed entry ids are `L-<n>` (server) and `L-<n>@local` (local base): a person sees where the entry lives; a mirror's log entry has the
  server id.
- Not done: an outgoing queue of writes while the server is unreachable, and "results upward" (milestones of a personal plan in the
  shared Done without publishing).

## Identity of entities

A plan, track, stage and person have a **uid (UUID v4), unchanged since birth**; a plan's name and keys are **changeable addresses**.
While the key was the address, renaming was impossible (the journal is append-only), a name conflict at `publish` could not be resolved,
and the link between copies rested on ad hoc fields.

- **Links inside the base go by uid**: journals (`*_uid`), baseline snapshots (by stage uid), draft → source (`draft_of_uid`) and
  **structure links** — "waits" (both ends), a stage's MR, a stage's track and assignee, a person's days off. The text key next to it is
  a derived address: it is written from the uid, `rename`/`rekey` change only it. `check` compares "uid ⇔ key" and fails on a mismatch:
  a link that drifted silently is worse than a loud error.
- **Removing a stage or track is a mark** (`removed_at`), not `delete`: the journal and the snapshots refer to them. The key is freed;
  taken again, it is a new entity with a new uid, and old history does not stick to it.
- **Aliases and the name directory** are one table `names`: former addresses of one's own entities (`place = 'local'`) and names met in
  the server's answers (`place = <server>`). The record is the same — a slug in its place → uid; the only difference is the place, so
  resolving is one query, own names before foreign ones. Old links (`hash/t1b` in commits and merge requests) find the entity until the
  slug is taken again; without the server, a known name prints "is on the server, the server is unreachable" rather than "no such".
- **A copy has no names of its own**: a mirror and a published copy carry the server's uids and names — `hash/t2b` is the same stage for
  everyone. A draft has its own uids and a `draft_of_uid` on each entity: `draft diff` sees a rename, `apply` renames the source's stage,
  and the history is intact.
- **An address is a slug or a uuid** in the CLI and REST; a slug in uuid form is forbidden by the format, so that an address cannot be
  mistaken for a uid. The permanent link `/s/<uuid>` (plan, stage, entry) survives a rename — a 302 to the current address; the panel's
  "⧉ link" button gives it.
- **Structure (`export --structure`, `apply`, sync, `publish`, a draft) carries uids** in addition to keys: `apply` matches by uid (another
  key with the same uid is a rename, not "delete + add"), input without uids is matched by keys. A key fixed by hand beats a stale uid:
  otherwise a manual edit of the file would be ignored silently.
- People are per database: on a transfer, the assignee is linked by key.

## Fixes of events

A wrong stage event (wrong stage, wrong day) is not rewritten or deleted — a **fix** is written to it (`event_fixes`, a journal,
append-only): `annul` — the event does not count, `restore` — undoing a wrong annulment, `at` — another time. A reason is required, the
author is recorded as for any write.

- Calculations (status, Gantt, Hanging, the stage's agent, reports) read events **with their fixes**; the order is the order of writing:
  a time fix changes the date but cannot move an event past its neighbour (409).
- The history is honest: an annulled event is shown struck through, a moved one with its former time, next to it the fix — who, when, why.
- Only the annulment and the time are edited; the text of an event (effect, reason, MR) is not.
- **Rights:** one's own event — its author (an agent's event — the agent's owner); any event of the plan — the plan owner. With spaces,
  the plan owner is replaced by the right to "edit history" (administrator, project manager). The chat bridge writes no fixes.
- Fixes are transferred and mirrored with the events (by uid).

## Parked

The mode "stages and estimates exist, dates do not": the work is named but not a priority. Two levels — a plan (`park <plan>`, the
owner's right) and a stage (`park <plan>/<key>`, the right as for stage events).

- **What stays:** structure, the estimate `dur`, dependencies, the journal and questions (an open question hangs as a question). **What is
  gone:** dates, slack, the critical path, slip, a place in people's Load and in Hanging: parked work has nothing to slip against. Instead
  of dates — "≈ N work d if started" — the length of the chain by estimates without a calendar.
- A stage depending on a parked stage is parked too (along the chain); independent stages are counted as usual.
- A stage in progress can be parked too (a stalled prototype with no assignee): its start stays in the journal as a fact, but while parked it has
  no dates and no place in Load and Hanging, and the stages behind it are parked along the chain. Deployed, reported and done stages are not parked:
  their state is a fact the plan stands on.
- **Return** is an explicit `unpark` or the first event that starts work (`start`, `mr`, `deployed`). An implicit return **materialises as
  a journal entry** with the event's author and that event's uid (`event_uid`): the state folds over one table, and Feed shows it as a
  mark on the event, not as a separate line. On return, a baseline of that day is taken: slip is measured from the real start, not from
  the day the stage was created.
- park/unpark is a journal (append-only, author, `via`, `why`, uid): who parked and returned, when and why, is visible. It is transferred
  and mirrored like the other journals.

## Questions

Until 2026-11-09 a question to a decider was a `review --why` event of a stage: one question per stage, no question without a stage (such
questions stayed in the chat), and no answer as an entity — the stage "waited for the owner" even after the answer, until someone
recorded `start`. Now **a question is a journal entity**.

- **A question** (`questions`): a uid; a number in the plan — the address `<plan>/Q-<n>`, running and never reused (the journal is not
  erased, the number is the next after the largest); the plan is required; stages — 0..n, by uid (a snapshot of the keys next to them);
  text, options, recommendation, cost of waiting — what a reader without the session needs in order to decide; the author
  (`actor_user_id` / `via` / `actor_agent`, as in journals); the day and time of the write. The text is not edited: a clarification is
  an answer or a new question.
- **The continuation** (`question_events`): an answer (text, option number), a drop (why), a redirect (to whom, why) — **separate entries,
  not UPDATE**; any number of redirects, the history is visible. The state: open → answered | dropped; **an answer is changed by a new
  entry** (the current one is the last, earlier ones stay visible), an answered or dropped question **is reopened** (open again, the
  stages wait again) — answering a dropped question without reopening it is refused. The order is kept by one write transaction (the
  writer lock); an edit from the window carries which answer it changes (if that changed, it is refused). Both tables are append-only
  (triggers), transferred and mirrored by uid, like the other journals.
- **The addressee** is a person (a `people` row, by uid; a snapshot of the key next to it) or "the plan owner" (`~owner`, stored
  explicitly — a local base may have no people). By default: when an agent asks — **its owner** (the account it writes under: an agent
  asks the one who started it); when a person asks — **the plan owner**; with no people — "the plan owner". An agent is never an
  addressee. The current addressee is the last redirect.
- **"Waits for a decision" is derived, not an event:** a stage waits while it has at least one open question; it is cleared by answering
  or dropping the question, not by `start`/`wait`/`done` — starting work does not mean getting an answer. Waiting for a decision and for
  something external can now be at once (the question is open, and the stage waits in a queue): the views show "waits for a decision",
  the reason is the question's text, `wait` is in the journal. A question to a closed stage (asked after `done`) hangs as a question line:
  before, such a `review` was visible nowhere but in the Gantt. The reason and the addressees of the wait come from the open questions
  (in Hanging, `ls`, the report — "waits for <addressee>"). A dropped stage does not wait. A question with no stage among the rows (a
  question of the plan, or its stages dropped or done) hangs as a line of its own.
- **The `review` event stays a fact of the journal** (the journal is not rewritten): it no longer sets a wait for a decision; "waits for
  something external" and the reason work as before. `review` in the CLI and REST is a compatible entry: a question to the stage.
- **Transfer:** a `review` that hangs by the former folding (after it the stage has no `start`/`deployed`/`done`/`wait`/`review`, the stage
  was not dropped and is alive, the plan belongs to this base) becomes an open question of the stage — the event's text, day and author,
  the addressee is the plan owner, a link to the event's uid; reviews cleared by later events **are not converted**: they have no answer,
  there is nothing to invent, and the wait was already cleared by the former rules. This happens in the same transaction as the transfer
  (`import`/`publish` of an old client), with a check of the rows of each table (exactly as many questions as were created) and of the
  triggers — at once, without restarting the service.
  A mirror does not create questions — it gets them from the server (the server is upgraded before the clients); a draft copies them with
  the source. Closing a plan with an open question is refused (a closed plan is read-only — it could not be answered in it), `--force` —
  deliberately.
- **Parts** (the reason: five decisions packed in one line): a question is a shared context and 1…10 parts; a part has a text, a title,
  options (a label and an explanation), "several allowed", a recommendation. An answer is an entry over some of the parts
  (`question_events.parts`), the current answer of a part is the last one after the last reopening; reopening resets all. A question is
  answered when all parts are answered — until then the stages "wait for a decision, k of n answered": the decision is not taken as a
  whole, and that is the truth. Storage is `questions.parts` JSON; `null` is a question of the former shape, one part (old entries are not
  rewritten, old code reads them); an old answer entry is an answer to part 1.
- **The Questions window** is the first write from the page (tabs "Open" and "Answered and dropped"): answering and changing an answer,
  redirecting, dropping and reopening through the same REST paths as the CLI; in the shell — a bearer token through the gateway (the
  identity is the gateway's), in local `serve` — the process token in the page plus a check of `Origin`/`Host`/JSON (a write from someone
  else's page or from a form is impossible). The rights are the same `authorize`, the buttons follow them.

## Remaining and pilots

- **"Remaining" is a journal entry, not a stage field** (`item_now`): text, "when" (a day in `PLAN_TZ`), "what holds it", author and uid.
  The current one is the stage's last entry, clearing is an entry without text: the history of "what remains" is visible (panel, `show`,
  feed), and the journal is not rewritten — like all journals, it is transferred and mirrored by uid. The rights are as for a stage event:
  whoever knows what remains reports it. A link `<plan>/Q-<n>` in the text is not stored as a relation — it is computed on display: "holds
  it" is an explanation for a person, not a wait (waiting for a decision is an open question).
- In Hanging, "remaining" refines what hangs (inside a view — by "when"), and creates a line by itself only when **overdue**: "when" has
  passed, and since then the stage has had no event, no log entry and no new "remaining" — a "behind" line with the number of days (the
  case: a stage with "close by the 12th" and an end on the 18th looked "in progress" for six days). Any write after "when" clears it: the
  sign is silence on the stage, not a missed date — whoever writes about the work's progress is in touch.
- **A pilot is a journal entity of a stage**, like a question: a number in the plan (`<plan>/P-<n>`), a uid (`/s/<uuid>`), a title, where,
  since, the next check, a criterion; the continuation (check, accepted, rolled back, extended) is separate `pilot_events` entries, the
  outcome is one (a unique index). The next check is a fold: the last check moves it or clears it ("waits for a decision"). An extension
  is a closing and a new pilot in one transaction with links both ways: the pilot's history is not rewritten but continued by the next one.
- **Pilot coverage:** the target is a number and a unit on the pilot, covered is on the check; a denominator in a check becomes the target
  from then on (the rollout grows — the target grows). The current coverage is the last check with `covered`, the percentage to one
  decimal. The sum of pilots' coverage is not counted by itself: without a shared target it lies.
- **Pilot status:** pause (the check does not become overdue), moving without a check, editing fields with a journal entry, and reopening —
  **as a continuation** (a new pilot of the same wave; the outcome of the reopened one stays in the history): the outcomes journal is
  strict (a pilot has one outcome), and migrations are only additive — a new journal `pilot_marks`, not a rebuild of `pilot_events`.
- **Rollout in waves:** there is no separate "rollout" object — the rollout target (number and unit) is a stage field, an edit of
  structure; the waves are the stage's pilots in order, an extension is the same wave; the total coverage is the sum of the waves'
  coverage against the target, a wave in another unit is not included and is named. The next wave inherits the criterion and the
  thresholds of the last one.
- **Pilot metrics and thresholds:** thresholds are on the pilot (part of the criterion, the journal does not change them; an extension
  inherits them), metrics are on the check; the comparison is computed on read against the pilot's thresholds and is not stored. Numbers
  only: "latency ≤ the old queue's" (two metrics) stays the text of the criterion. Thresholds do not replace the criterion's text.
- **Pilot and `deployed`:** an open pilot puts the stage under observation (`observe`), even without a `deployed` event: a pilot is a
  rollout to a part, and the observation goes by its checks, not by "deployed a day ago". So the line "deployed, not closed" (and a
  session hook that reads it) stays silent for such a stage — the pilots' lines hang instead. When the last one is accepted and none is
  open, the observation stays until `done` (acceptance is a decision on the pilot, not a measured effect of the stage); a rollback or an
  extension does not hold the status. Observation without pilots works as before: `deployed` → `observe` until `done`. `done` and `drop`
  with an open pilot are refused: the pilot's outcome comes before the stage's closing, otherwise the pilot would stay open on a closed
  stage, invisible in Hanging. An overdue pilot check is not caught by such a hook yet (it reads `observe`) — it is visible in Hanging as
  a pilot line.
- **Rights:** create and check — as a stage event (whoever knows a fact reports it); close — the stage's assignee, the one who created it,
  or the plan owner: an outcome is a decision, not a fact. Pilots are not written from the page (CLI and REST only).

## The plan's milestone

The stage up to which slack and the critical path are counted is the **milestone** (`milestone`), not the "goal": a goal is a result in
the world with a measure (section "Goals"). The former name `goal` is accepted during the transition in REST and the structure JSON and is
returned alongside (old clients); in the CLI `goal` already means goals (`aiplan goal …`), the milestone is `aiplan milestone`; in the
database both columns hold one value, and if they diverge, `goal` wins (the former image wrote it after a rollback). Removing `goal` is a
separate step.

## Goals

A **goal** is a result in the world with a measure, above plans: "the ingest job no longer writes `processed_at`", "all reports filter by
the new key". Its owner sets and runs it; it is visible to everyone who is signed in.

- **The measure is one main indicator**: name, unit, base (a number and the date of measuring), target value, direction; the kind is
  "number" or "k of N" (the denominator comes from the point: when it grows, the percentage honestly drops, like pilot coverage). The
  achievement is `(now − base)/(target − base)`. Only a goal has an indicator: plans and stages have none of their own (one place for the
  measure).
- **Points** are a journal (value, date, source, who); they are written by a collector of the session that owns the subject (a script
  run by a timer), by a pilot check with the indicator's metric, or by a person by hand. **The aiplan server measures and runs nothing by
  itself** — it needs no access to production.
- **A due date is optional**: with one — a line from the base to the target and "are we on time"; without — the percentage and the trend.
- **The link to work** — stages of any plans "work towards the goal" if one wishes; the measure does not depend on the link.
- **A goal as a list of units:** a measurement of such a goal is the whole list of units (key, name, done/not, stage); k/N comes only
  from the list (a manual number is refused, one source of truth); skipping a unit with a reason is the goal owner's decision by a
  separate command, lives between measurements and takes the unit out of N; "remaining", the change over a day and the stage of each unit
  are visible. A unit ≠ a stage.
- **States:** set · paused · achieved · cancelled. Achieved — only by the number (the measurement reached the target; for a list — all
  done or skipped); paused is an explicit state set by the owner: measurements are accepted, there are no signals "no measurement" and
  "due date passed"; from a final state — "set again" with a reason. The journal of states is not rewritten.
- **The goal graph** ("contributes to") is the next step, when a real pair appears: no automatic roll-up of the percentage from below
  (a parent has its own measure), no cycles.

## Cards

**A card is an aiplan entity of its own**, for now a mirror of a Kaiten card. Not a link string in a stage's text: the address `C-n` lives
in the database, the card is read as a whole (a snapshot), it has its own view and summary, and it survives the transfer of a plan.
Boards and columns as entities of their own come later; for now only the cards a stage is linked to (the scope is only linked cards:
there is no point in pulling everything at once).

Why at all: a team may work in a Kaiten board while developers and agents work in aiplan. The link "card → its stages" is needed either
way: whether aiplan grows to replace the board or stays for development linked to it. A kanban of its own right away is expensive and
early, so a card mirrors the Kaiten card, and aiplan writes only what is its own — the link of stages to the card.

| Table | What | Write |
| ---- | ---- | ---- |
| `cards` | a card: `uid`, `n` (the number `C-n`), `source` (`kaiten`), `ext_id`, `url`, `created_at` | created once, never changed |
| `card_snaps` | a snapshot of the source's fields: `card_uid`, `at`, `title`, `type`, `board`, `column`, `state` (`queued`/`in_progress`/`done` — by the Kaiten column type), `members` (json), `due`, `src_updated_at`, `via` (`link`/`poll`/`hook`) | appended only if the fields changed; the current one is the last |
| `item_cards` | the link: `item_uid`, `card_uid` (null — removed), `at`, `why`, author | append-only; the current one is the stage's last entry |
| `card_links` | the back link in the source: `card_uid`, `ext_link_id`, `at`, `state` (`set`/`failed`/`removed`), `error` | appended |

Snapshots are not a history of work but a copy of someone else's data: a reader sees the current one; the history of snapshots is needed to
tell "changed in Kaiten" from "read again".

- **Why a snapshot and not a live read.** The core does not go to the network: whoever writes (the CLI, a service route) brings the
  snapshot; the core checks its shape, creates the card by `(source, ext_id)` and appends a snapshot **only when the fields changed** —
  reading again does not multiply rows, the history of the card's changes is itself a journal (`card_snaps`), the current snapshot is the
  last. Parsing a Kaiten answer is one function (`core.kaitenCardSnap`), and the webhook uses it too.
- **Journals.** `item_cards` is the stage's link as an append-only journal: removing it is a new entry (`card_uid null`), earlier rows are
  not rewritten (like stage events); a stage is linked by its last entry. A stage → at most one card: linking to a second one is refused,
  moving is `--move --why` (two entries — a removal and a new link; the old one stays). A card has any number of stages from different
  plans.
- **Linking.** `aiplan add … --card <id|Kaiten link>`, `aiplan card link <plan>/<stage> <id|link> --why`, `aiplan card unlink
  <plan>/<stage> --why`. If the card is not in aiplan yet, it is created and read from Kaiten at once with the person's key (no such card,
  or the key has no access — a refusal, and the link is not written; for a server plan the snapshot is read before the write is sent, and
  goes in the body of `POST …/items/<stage>/card` `{ snap, why, move? }`).
- **Rights** — as an edit of the stage (the holder — the account of the stage's assignee — or the plan owner); the card's summary and
  stages are built only from plans visible to the reader: a private plan does not leak through someone else's card. The chat bridge does
  not link (there is no route in `BRIDGE_ROUTES`). Reporting a snapshot or the result of a back link is a wider right: a visible plan with
  a stage that was **ever** linked (the removal of the last link happens before the reporter is left with nothing: after `unlink` the
  card has no current links).
- **The secret.** The Kaiten key (`PLAN_KAITEN_TOKEN`, `KAITEN_TOKEN`) is an environment variable **of the person who reads and edits**
  (CLI): the aiplan service has no key and never will — the service takes ready snapshots in the body and from the webhook, and decides
  the back link but does not set it. So access to someone else's board is not concentrated in a container, and a card is edited by the
  one who answers for it. The value never appears in argv, output, logs or error texts; a 404 and a 403 refuse with one text ("is missing
  or there is no access"), without telling them apart. The webhook secret (`PLAN_KAITEN_HOOK_SECRET`) is not a key to Kaiten: it only
  proves that Kaiten sent the body; the webhook gives nothing out. There is no default Kaiten server: `PLAN_KAITEN_URL` is required to use
  cards, and without it the card commands refuse with a hint.
- **Transfer.** `export` / `import` / `publish`, the mirror and `sync` carry the link entries by entry uid, cards and snapshots by
  `(source, ext_id)`: one Kaiten card is one `cards` row in any base; the address `C-n` is kept when it is free in the receiving base.
- **The back link in Kaiten** (`card_links`; the executor is the CLI): a card with current stage links has exactly **one** external link
  to aiplan (`…/c/C-n` under `PLAN_PUBLIC_URL`, "plan: stages"; `POST /cards/<id>/external-links`), one per card (to the card view), not
  one per stage link; the link id is in the journal `card_links` (`set` with an id / `failed` with a text / `removed`); "alive" means the
  last entry is not `removed` and has an id. For a server plan the service decides by the journal (`core.cardBacklinkAction`, atomically
  with the write of the link) and returns the action in its answer (`backlink`/`backlinkFrom`); the CLI executes it with its own key and
  reports the result (`POST /api/cards/<C-n>/backlink`, the error text without the key) — the state is decided by whoever holds the
  database, and the network is used by whoever holds the key. In the local base the CLI runs the same core directly (a promise chain per
  uid — two simultaneous links give exactly one POST). A Kaiten refusal does not roll back the plan: the link stays, the card view and the
  CLI say `failed` ("link in Kaiten not set: <error>"), and `cards refresh` retries (both ways: set and remove) — a failure of an external
  system must not stop the write to one's own base. When the last link is removed, the back link is removed (`DELETE` by the saved id). If
  the POST failed and there are no stages any more, `removed` is appended without a new request: there is nothing to remove in Kaiten, and
  the view and the retry must read "removed". The write in Kaiten is made on behalf of the person who linked the stage (their key) —
  visible in the card; no service owner appears.
- **Reading again:** `aiplan cards refresh` — only linked cards whose snapshot is not `done` or younger than a week, oldest first, up to
  `--limit` (50) per call: a budget, so that long-closed cards do not eat Kaiten's quota. The service has no timer (just as it has no
  key): an agent reads again with its own key (for server plans the service hands out the candidates and the `failed` actions,
  `POST /api/cards/refresh`, and the snapshot comes back with `POST /api/cards/<C-n>/snap`), and between runs freshness is kept by the
  Kaiten webhook (`via=hook`, only known cards). A snapshot is `via=poll`/`hook` and is also written only when the fields changed.
- **The webhook** — `POST /api/hooks/kaiten/<secret>`: the body is a card (Kaiten's shape, at the top level or under `data`/`card`); the
  service does not read the card again (it has nothing to read with) and **trusts the body**: it updates only cards already linked, when
  the fields changed, and gives nothing out — the secret in the URL is ≥ 32 characters (`PLAN_KAITEN_HOOK_SECRET`; not set → 404), a
  correct secret always gets 200, even on a malformed body, so that Kaiten does not retry. The entry bypasses the gateway's session: it is
  reachable from Kaiten's cloud only when the deployment exposes that route; aiplan needs no setting for it. Kaiten webhooks are set per
  space (`/spaces/<id>/webhooks`), by an administrator of the space.
- **Views.** `aiplan card <C-n|id|link>` — the card: fields from Kaiten (with the snapshot time), its stages by plan with statuses, the
  summary. `aiplan cards [--open] [--plan P]` — linked cards and the summary. A stage: `card: { n, title, column, state, url }` in `show`,
  a card icon on the Gantt. The page `…/c/C-n` is the card view. The card's summary: `in_progress` — there is a started stage; `done` —
  all stages done or dropped; `waiting` — stages wait; otherwise `planned`.
- **Hanging:** a mismatch between the card and its stages is a line of `kind card` in Hanging, not a new state of the card or the stage:
  both sides live by their own journals, and the view shows the mismatch (in Kaiten the card is `done` while stages are open; all stages
  are done while in Kaiten the card is not `done`). The threshold "stages done, card not closed" is two **working** days: a stage closed
  yesterday must not shout before the next read, and two days of silence in Kaiten is already a drift.

## Baseline and unplanned

- **The baseline** is the last `rebaseline` snapshot (the agreed layout). Without a snapshot — a calculation of the current structure from
  the plan's base date; it leaves out stages that did not exist on that date: unplanned ones and those created after it (`created_at`).
  Otherwise the baseline of such a stage would be earlier than its appearance and would drift with every edit of the structure: slip
  against something invented. Stages that depend on them keep their baseline — without these edges: on the base date there was no
  dependency, and the shift of the dependent is the visible cost of the unplanned work, not a reason to erase its baseline.
- **Unplanned work without an estimate** is not measured against the plan: there is no `dur` (`-`, `null` in the structure), the measure
  is the fact (from start to closing, a running one — until today), and there is no baseline, deviation or shift. Only for unplanned
  work: a planned stage is a promise, and a promise has an estimate.

## Dependencies between plans

A stage waits for a stage of another plan: `--waits <plan>/<key>` (a short key is the same plan). The link is stored by the target's uid,
and the address is printed in full form.

- **Dates** — as for a target of its own: after the end of the other stage, by its assignee's calendar; a parked target — the dependent
  is parked along the chain. Slack and the critical path are counted only to the plan's own milestone: another plan does not decide what
  is critical in this one.
- **Availability is a property of the pair of plans, not of the reader.** A target is available if its plan is visible to **every** reader
  of the source plan: shared → shared, private → shared, private → private of the same owner. A shared plan does not depend on a private
  one. The reason: a plan's dates are the same for everyone; a rule "by reader" would give everyone their own dates and would leak the
  dates of someone else's private plan through a shift.
- **An unavailable link** (the target's plan became private, the mirror lost access or was removed, the plan was moved, the stage was
  deleted, the target is not in the base) is stored by uid, sets no dates and is shown as a key without a link; to a reader who cannot
  see the target's plan — without a name. When the target appears in the base, the link comes alive by uid.
- **One base**: the target is in the same base. A local plan depends on a server stage through a mirror of the server plan; a link to a
  stage of the other place is refused with a hint. There are no links across bases, because the target's date must be available to the
  calculation without the network.
- **Cycles** are checked across all plans of the base; a cycle through plans is `conflict` with the chain. A loop that already exists in
  the data (mirrors, a transfer) is a `check` warning, and the edge that closes it sets no dates.
- A dropped (`drop`) target in another plan is a warning, not an error: otherwise someone else's `drop` would make the plan uneditable.
- **"Waits" means only "cannot start".** A started stage is not moved by an unclosed input; if its acceptance really needs an unclosed
  input, that is a cutting error, and it is fixed by cutting (split the stage, move the work), not by a second kind of link "ends no earlier
  than". The tool shows such an error: a started unclosed stage whose forecast is earlier than the forecast of an unclosed input
  (transitively) — a line "cut" in Hanging, and a mark on the Gantt.

## Order of rows

A plan's rows — ls, the page, the Gantt, the panel — go in one order, built by the core (`rowOrder`), not by a screen: otherwise ls and the
Gantt would diverge.

- **An input goes above the stage waiting for it** inside a track — by "waits" directly and along a chain through stages of the plan in
  any tracks; the input is pulled up to the first stage waiting for it. The reason: an input added late (`add` puts it at the end) would
  otherwise stand under its consumers, and the chain on the Gantt would read bottom up.
- **What "waits" does not link goes by the manual order** (`items.sort`): `set`/`add --before|--after-item`, the order of `items` in
  `apply`.
- **The rule beats the manual order**: a move that would break it is refused with the chain, not an edit ignored silently; a neighbour
  pulled up as an input stands in a chain above the stage waiting for it — `--before` puts the stage above that chain, `--after-item`
  right under it: the nearest places where the stage is visible above / below the neighbour. So a manual move is always visible — on the
  side of the neighbour that was asked for.
- The order is structure (the owner's right, the journal does not change), only inside a track: between tracks the order is set by the
  track. Cross-plan targets do not set the order: another plan does not rearrange the rows of this one.

## Report and rules of writing

What to write and when is the protocol in [`agents.md`](agents.md) ("How a session works with it", "Stage context — the reader is not in
the session"): the sign of a write is a change in the world; something large is a stage and its events, a small thing is a `log` in the
same turn; a stage and a question are written for a reader without the session's context.

`aiplan report [--since D] [--plan P]` builds markdown from milestones (closed stages with an effect) and log entries with merge requests
and Kaiten — the report is not written by hand but folded from the journal, so an incomplete journal shows as an incomplete report. The
report's content and flags are in [`reference.md`](reference.md).
A report of a day / week has two layers: the tool folds the facts (`report --day|--week`, `--json`), and the meaning — what matters, where
the time went, risks, gaps in tracking — is written by an agent on top of the facts, with a link to an id for each claim.

## Security

- **The trust boundary is the service key** `x-service-key` (`PLAN_SERVICE_KEY`, ≥ 32 characters, env only; without it `--shared` does
  not start). The identity from `x-acting-*` is accepted only together with the key; the key is checked on every request, `/ui/*`
  included. From outside, the service is unreachable by topology (a network without published ports): the gateway is the only path, and
  it strips incoming `x-acting-*` and the key. Without the key only `GET /healthz` answers. With the access mode on (`aiplan access on`)
  there is a second check behind the key: the identity must be in the access list or have the role `admin` ("Identity and rights"); the
  shell `/ui/*` carries no data and does not go through this check.
- **The input shape** is checked in `shared.mjs` by a strict whitelist of fields, types and formats; an extra field or parameter is 400. A
  body over 1 MB is 413; an unexpected error is 500 with no text outside (the details go to the service's stderr).
- **The shell `/ui/*` does not touch the database**: no plan name in the title, no 404 by name. Otherwise the page would reveal that
  someone else's plan exists without checking the actor, and would give a stored XSS through the title. Data comes only through `/api/*`
  with an identity. A soft navigation inside the frame keeps the same rule: the title and the view address come only from the table in
  `ui/route.mjs` (static strings, the plan name by format and through `encodeURIComponent`), navigation goes only under `<service>/ui`
  of its own origin (not `ui/vendor`), and nothing goes from the address into the DOM.
- **Static files** — `GET /ui/vendor/<file>` serves only the names in `VENDOR` (`core.mjs`); the request path never reaches the file
  system. Versions, licenses and checksums of the libraries are in [`src/ui/vendor/README.md`](../src/ui/vendor/README.md).
- **Markdown** (descriptions, the journal, reasons) — `marked` → `DOMPurify` by a whitelist of tags: no `style`, `iframe`, `form`, `img`,
  `on*`; links only http/https/mailto, `noopener noreferrer`; inline markdown has an even narrower list. `mermaid` — `securityLevel:
  strict`, the SVG goes through `DOMPurify` again and into the block's shadow root. Links `repo!N`, Kaiten and `<plan>/<key>` are added on
  text nodes after sanitizing: the sanitizer sees the text before links appear in it.
- **The UI trust boundary is the same origin.** The host app embeds the page in an iframe without a sandbox on its own origin: a script
  executed in it reads the session of the signed-in user (up to `admin`), and any participant writes markdown. So behind DOMPurify there
  is **a second wall, CSP** on every HTML answer of both servers (`cspOf` / `htmlResponse` in `core.mjs`): `script-src` is only the nonce
  of this answer (new on every answer, HTML with a nonce is not cached — the view is cached), without `'unsafe-inline'`/`'unsafe-eval'`/
  hosts: a handler in the markup, `javascript:` and an inserted `<script>` do not run even if DOMPurify let them through; `connect-src` is
  its own origin, images are only `data:`, fonts and the rest are `default-src 'none'`: there is nothing to carry data out with (or to
  reach its own origin through CSS); `frame-ancestors 'self'` — only the same origin may embed it. Styles are `'unsafe-inline'` (mermaid
  itself creates `<style>` and `style` attributes): a CSS injection runs no code and goes nowhere outside. Non-HTML answers are
  `default-src 'none'; frame-ancestors 'none'`, everywhere `nosniff` and `Referrer-Policy: same-origin`. Checked by mutation: a copy
  without DOMPurify under CSP does not run the harmful code, without CSP it does (the CLI regression, mode `csp`).
- The shell in an iframe gets its token from the parent through `postMessage` with a strict `origin` check and keeps it in memory
  ([`embedding.md`](embedding.md)).
- **A write from the page** (the Questions window: answer, redirect, drop) is a `fetch` POST of JSON to its own origin (`connect-src
  'self'`), the handlers are DOM properties, not markup. The shell uses a bearer token (not a cookie: a forged request from another page
  does not carry the token). Local `serve` without an account uses the process token (random, in the page; only its own origin can read
  it) in `x-plan-write`, plus `Origin` = its own and `content-type: application/json` (a form and `no-cors` cannot set it); the body has
  the same whitelist as REST. `Host` is only `127.0.0.1`/`localhost`/`[::1]` of this port on **every** request (DNS rebinding: a foreign
  name does not read the base and does not get the token); with `--host` not on loopback there are no writes from the page (no token is
  given out). Local `serve` accepts no other writes.
- **Secrets** (the key, the token) go only in request headers and body: never in argv, in output, or in an error text. The token comes
  from `PLAN_TOKEN` (env or `~/.config/aiplan/env`) and is not cached; the route cache (the server's plan names) is a `0600` file in
  `$XDG_RUNTIME_DIR`.

## Storage and migrations

**Postgres everywhere**: the shared service, the local base and the tests. Earlier versions ran on SQLite; the planned growth (many
simultaneous writers, rights in the database, a tree of spaces, full-text search, notifications for live windows, migrations without
SQLite's workarounds, backups to the minute) would have meant writing that code twice. An embedded Postgres (PGlite) was measured and
rejected: 0.3–2.5 s to start, about 1 GB per process, and silent data loss with two processes on one base — unfit for a CLI and tests.

- **A synchronous adapter, not an asynchronous core.** Node has no synchronous Postgres client, and the core is synchronous. Instead of
  making every function of the core, CLI and service `async` (hundreds of call sites), `pgsync.mjs` runs the driver in a worker thread,
  and the main thread waits for the answer on `Atomics.wait` over a `SharedArrayBuffer`; only the store changes. The service blocked on
  every request before as well — the execution model is the same (one writer). Measured: ≈110 µs an empty query, ≈180 µs an insert,
  ≈360 µs a select over TCP. The time of a view is decided by the number of queries, not by async (in an async core the queries would
  also run one after another), so the hot views (Hanging, the plan view, the report) are built in batches — tens of queries instead of
  hundreds or thousands.
- **The driver** is one package without dependencies, pinned and vendored in `src/vendor/postgres` (`postgres` 3.4.9): there is no
  `npm install`. One connection; a dropped connection is recreated on the next call; a timeout drops the connection by force.
- **The cache generation** — a counter `plan_gen` raised by triggers on any write from any connection (the CLI on the same base included):
  the service and the view cache see a write by another process.

The schema is `src/migrations/NNN_*.sql` + the journal `plan_schema`; `aiplan migrate` applies it (or the process itself with
`PLAN_MIGRATE=auto`), opening a base only runs `checkSchema` (the base's version against the code's). It is a separate step, not "migrate
on open": the schema of one base on the server is run by one command under an advisory lock, not by every process that opens it. A new
installation starts from one baseline migration `001_base.sql`; later migrations are numbered from `002`.

- The schema changes **only by adding**: `add column`, indexes, new tables with their own triggers; an applied file is not edited.
- Journals are append-only by triggers (`before update or delete … raise exception`).
- **Version compatibility goes through the schema version:** a base newer than the code is accepted only if every migration above the
  code's version is marked `-- additive` in its header (a promise: the migration only adds objects, the same "only add column / indexes /
  tables"): what the previous code sees does not change, and an image that knows this rule keeps working on the new base — "rollback =
  the previous image" survives such a migration. A migration without the mark is legal, but rolling back through it means restoring a
  dump. The regression is in the CLI suite.
- **Rollout order:** **the server before the clients** — REST checks bodies by a strict whitelist, and a new client with an old server gets
  "extra fields", while a new server accepts the bodies of old clients. A new capability of the model (for example, the first cross-plan
  link) is used in a shared base only after all its readers are upgraded.
- Writing operations are a read of the plan and a write in one transaction under the writer's advisory lock: between reading the keys and
  writing, a neighbour cannot rename or delete a stage; the write goes by the uid taken at the read.
- **Tests** run on one Postgres server (`PLAN_TEST_PG_URL`, or the disposable container `test/pg/compose.yaml`): a template database with
  the migrations applied, and each check is `create database … template …` (tens of ms) and `drop` afterwards.
- The schema regression is `test/schema.test.mjs` (what `migrate` gives on an empty base) together with the cases of the migrate runner
  (the mechanics of `migrate`/`checkSchema`).

## Service and image

- **The image** — `Dockerfile`: the `test` stage runs the regression under the same user as the service — an image with a broken tool is
  not built; the regression's engine is a Postgres next to the stage (`postgresql16` from apk, `initdb` in `/tmp`: insurance for the build
  is worth a minute or two; PG does not get into the final image); the final stage holds only `bin/aiplan` and `src/`. There is no CI yet;
  the full regression is local, before a merge.
- **The version** is `PLAN_VERSION` in `core.mjs`; tags `:<major>` (what the host pulls) and `:<version>-<sha>` (rollback). The major grows
  with an incompatible change of REST or the schema that an old client does not expect.
- **The database** is a Postgres `plan-db` next to the service (the example compose), outside the image and the checkout: replacing the
  image does not touch the data.
- **`/healthz`** — without the key and without touching the database (`{ ok, version, backup_at: null, backup: "external" }`): a liveness
  check must not depend on the key or on database locks; the backup is not taken by the service, and the service does not judge its
  freshness.
- **Stopping** — on SIGTERM the service stops accepting connections, waits for the running requests (the handlers are synchronous — a
  transaction is not cut in the middle), after 1 s drops the rest, closes the base and exits 0. Without this, `node` as PID 1 ignores the
  signal and gets SIGKILL.
- **Backup** — `pg_dump` by a host timer (`plan-pg-backup`, an example every 15 minutes) to storage off the host, with an alert when the
  dump goes stale: the dump is taken by whoever sees the whole base, not by the service process; the copy lives off the host.
- The cache of GET views is by (account, day, URL) and is reset on any write to the base, by another process too. Under it is the core's
  view cache (`memo`) — a slot per account, LRU up to `PLAN_MEMO_ACTORS` (16): requests of different people interleave and do not evict
  each other.

## Where it is heading

Not implemented:

- **The Mattermost plugin as the reference gateway** — it authenticates the user (a personal access token for the CLI, the session for
  the page), strips incoming `x-acting-*`, adds the identity and the service key, and hosts the page in a tab through the host bridge
  ([`gateway.md`](gateway.md), [`embedding.md`](embedding.md)).
- **Moving local plans to a shared service** — `migrate-identity` on the local base (people → gateway accounts), the base on the
  service's volume, `PLAN_URL` in env or `~/.config/aiplan/env`, shared programs — `publish`. The steps are in
  [`reference.md`](reference.md).
- Spaces (roles in a space) and a kanban — as OpenSpec changes.
- A role model for `aiplan` (instead of the temporary rule for directories), editing from the page over the same REST (except questions —
  they are already written from the Questions window), an outgoing queue of writes.
