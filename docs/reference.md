# aiplan — reference

The model and the decisions behind it (how it works and why) — [`model.md`](model.md).

Rules and the session protocol — [`agents.md`](agents.md); here — commands, layout, environment variables, the page's screens and the decisions about them.

**Commands** — `aiplan` without arguments. `plans [--all]`, `init`, `draft` (a draft — "Drafts" below), `mirror` (a read-only mirror — "Mirror" below), `park`/`unpark` (parked — "Parked" below), `close`/`reopen`, `rename`/`rekey`/`person --rekey` (renaming — "Identity and addresses" below), `track`, `add`, `milestone` (the plan's milestone: slack and the critical path are counted up to it), `goal add|set|close|reopen|link|unlink`/`goals`/`measure` (goals G-n — "Goals" below), `ls [--track] [--waiting]`, `show` (and `show <uuid>`; no such key — by the start of the key: one match — the stage, several — candidates to stderr and code 2; `show <plan name>` — the hint `plan ls --plan <name>` to stderr and code 2), `find <text> [--plan P] [--all]` (stage search — "Search" below), events, `ask`/`answer`/`drop-question`/`reopen-question`/`redirect`/`questions` (questions — "Questions" below), `now` (a stage's "remaining" — below), `pilot`/`check <plan>/P-<n>`/`pilot-close`/`pilots` (pilots — below), `check`,
`set` (edit a stage; `--before K` / `--after-item K` — manual row order, `add` has them too), `drop`, `rm`, `off`, `log` (a log entry, `L-<n>`), `area` (the plan's program area, `-` — remove; plan owner), `feed [--plan] [--who] [--via] [--ev] [--kind] [--since]` (the feed: events, log entries and parking by write time — who, through what, what), `apply` (rebuild from JSON, dry run by default), `rebaseline`, `hanging` (what hangs across all plans: waits for a decision · deployed but not closed ·
in progress with no events for 5+ working days · behind the baseline · a Kaiten card disagrees with its stages — `--kind card`), `slip` (forecast against the baseline), `report [--since D] [--plan P]` (milestones and log entries — markdown with MRs and Kaiten; without `--plan` — all plans), `report --day|--week [D]` (the day / week report — "Day and week report"), `task-report [--from D --to D] [--area A] [--json]` (the task report: per plan of an area over a period — "Task report"), `hitch` (a hitch), `build` → `<plan>.gantt.html` next to
the base, `serve [--port 7400]` — a local page of all plans (only `127.0.0.1`; screens and their addresses — "Screens" below), `sql "<SQL>"` (read only: the base's tables + `state` — the fold, `my_items`/`my_events` — the current plan), `import`/`export` JSON (`export` without `--structure` is the transfer form, like `publish`: the whole plan with all journals — events, log entries, baseline
snapshots, closes, parking, questions, "remaining", pilots, event fixes, removed stages; a local plan and a server plan have the same form.
`import <file>` takes all these journals from the file; `--events f.jsonl` adds to the file's events (a repeated uid — refusal); old files without
journals import as before. `--structure` — the structure only, the input of `apply`).

**Layout.** `src/core.mjs` is the core: storage (Postgres through the synchronous adapter `src/pgsync.mjs`, the driver is vendored in `src/vendor/postgres`), calculation, write operations and views
as functions `(store, ctx, …)`, rights through `src/authz.mjs`, a refusal is a `PlanError` with a code; `src/plan.mjs` is the CLI over the core (argv → function → print) and `serve`; the browser part is
`src/ui/` by screen (`frame.js` — shared parts and the frame, `route.mjs` — the shell's routes (shared with the server), `shell.js` — the bridge to the host app's tab,
`gantt.js` — the canvas, `panel.js` — the stage panel, `lists.js` — "Hanging", "Done", "Feed", "Questions", "Pilots", `boards.js` — "Boards" and one board, `me.js` — "For me"); `renderPage` glues them into
one page without a bundler or dependencies; what is on which screen — "Screens" below.
It embeds into a web interface as it is ([`embedding.md`](embedding.md)). An example — `src/example/` (JSON for `import`).
- `src/core.mjs` — the core: storage, operations and views; it checks rights and visibility itself (`authz.mjs`), the CLI and the service are thin entries on top.
  It does not create the schema: on open it only checks the version (`checkSchema`); migrations — `aiplan migrate`.
- `src/shared.mjs` — `serve --shared`: REST over the core behind the gateway; the service key `PLAN_SERVICE_KEY` (≥ 32 characters, env only),
  identity from the gateway's `x-acting-*`; the body is JSON with a whitelist of fields; the shell `/ui/*` does not touch the base.
- `src/remote.mjs` — the service client (`PLAN_URL` from env, otherwise from `~/.config/aiplan/env`; env wins over the file): **two places to store**, a plan lives in one of them, a command
  goes where the plan is (`routeOf`); the name in both — refusal; the server did not answer while the plan is on it — refusal, with no fallback to the local base.
  `init`/`import --shared` go straight to the server, `publish <plan>` moves a local one; without a plan (`plans`, `hanging`, `report`, `log`) — both places
  under headers, `hanging --plain` — without headers (the contract of a session accounting hook). Access and secrets — the header comment of `remote.mjs`.
- Journals (`events`, `logs`, `plan_closes`, `plan_parks`, `questions`, `question_events`, `item_now`, `pilots`, `pilot_events`) carry the author: `actor_user_id` (the gateway account), `via` (`ui|cli|agent|legacy`), `actor_agent`
  (`PLAN_AGENT` / `x-plan-agent`; on the server an unknown key is an agent of the account: `people.kind = agent`, `owner_key`) and the record's `uid`
  (the basis of the mirror and of repeats without duplicates); locally the author is `PLAN_ACTOR` (JSON), otherwise empty. In the views every event and log entry has
  `actor` `{ key, name, kind, owner_key }` and `via` (`core.mjs` `authors`): an agent is "agent X · for Y"; a row without `via` (from before authors were recorded —
  `via` is empty in the base) and `via=legacy` is "before the move", `actor: null`. Only a transfer under an account writes `legacy` to the base: `publish` and `import` to
  the server (the author there is not the original one, `uploadAuthor`); a local write without an account is "base owner".
- The feed — `feedView` / `GET /api/feed?plan&actor&via&ev&kind&since&before&limit` (an unknown parameter or value — 400): events, log entries and
  explicit `park`/`unpark` (`src: "park"`, lines "⏸ parked … / ▶ returned …") of visible plans by `recorded_at`, newest on top; an implicit return
  (`start`/`mr`/`deployed` of a parked stage) is not a separate line — the event has `back: ["item"|"plan"]` ("back in dates"), the link is
  `plan_parks.event_uid` (the uid of the event that caused it, written in the same transaction, carried by export/import/publish/mirror; import
  moves it to the event's fresh uid); for records without it there is a fallback: why `implicit: <ev> <key>`, author, via, at, stage, the last
  such event no later than the journal record; `via` —
  `human|agent|ui|cli|legacy`, `ev` — the event kind, `log`, `park|unpark`; `kind` — `event|log|park|question|now|pilot` (`FEED_KINDS`, `core.mjs`); the cursor — `<recorded_at>~<source letter>~<id>`; `actor` — a person's key (their records
  and their agents', without "before the move") or an agent's; a page is `limit` (up to 500, 50 by default), the next one — `before=<next>`. The shell `/ui/feed`
  carries into the request only filters of the right format.
- The program area — `plans.area` (text up to 64 characters): `aiplan area`, `PATCH /api/plans/<p> {area}` (`null` — remove), plan owner only; in
  `/api/plans` and the page's plan index; `export`, `import` and `publish` carry it.
- **Search** — `aiplan find <text> [--plan P] [--all]` · `findView` / `GET /api/find?q&prefix&plan&all`: a case-insensitive substring
  (lowering in JS, `toLocaleLowerCase`) in the stage's key, title and description and in the key / title of
  its track. Plans — open visible plans of both places (as in "Hanging"; without drafts and published copies), `--plan` — one (rights as for `ls`:
  another's private plan — "no plan", REST — 404), `--all` — closed plans too; stages — open ones, `--all` — done / dropped too; erased (`rm`) —
  never. A line is `plan/key · status · dates · title`, under it, indented, a fragment of the description ≈ 80 characters around the first match
  (`…` at the edges), if the match was in the description. Nothing — `not found: <text>` to stderr, code 1; the server did not answer — a warning and the local part.
  `prefix` — the plan's stages whose key starts with it (exact case; closed ones too): `show` calls it when there is no exact key.
- **Row order** (ls, the page, the Gantt, the panel, people's load — one source: `rowOrder` in `rowsOf`): inside a track an input — a stage
  that is waited for directly or through a chain of the plan's stages in any tracks — stands above the one waiting and is pulled up to the first one waiting (a late-created
  input lands right above it, not at the end); what "waits" does not link goes by the manual order `items.sort`. Cross-plan targets do not set the order,
  a loop (there should be none) does not break it. Manual order — `aiplan set <k> --before K | --after-item K` and `aiplan add … --before K |
  --after-item K` (REST — fields `before` / `after_item` in `PATCH /api/plans/<p>/items/<k>` and `POST …/items`; the structure does not have them):
  the neighbour is a stage of the same track of this plan (`K`, `<plan>/K`, a uuid or a former key); the right is the plan owner's (structure); the journal does not
  change. The rule wins over manual order: standing before one's own input or after one's own waiting stage — refusal with the chain; when `K` is pulled
  up as the input of stage `R`, it stands in the chain above `R` — `--before K` puts the stage above `R`, `--after-item K` — right under `R` (prints "landed
  above / under R"); `--after-item K` when the stage is pulled up by its waiting stage above `K` — refusal "first move <the waiting one>". Another
  track and a dropped (`drop`) neighbour — refusal (to change the track — `--track`); dropped stages have no rows and do not set the order. `find` is in row order too. `export --structure` writes
  stages in manual order, `apply` takes manual order from the order of the file's `items`; a reorder in the file is a diff line "stage order: changes".
Regression — `bash test/plan.test.sh` (hundreds of checks on temporary bases: calculation, journal, `serve`, the shared service, the two places to store, sign-in, the route
cache; test helpers — `test/lib/`), the core without the CLI — `node test/core.test.mjs`; run it locally before a merge request: `bash test/plan.test.sh && node test/authz.test.mjs && node test/core.test.mjs` with `PLAN_REQUIRE_BROWSER=1` (≈4 min, needs Chrome).

## Co-owners

| Command | |
| --- | --- |
| `owner ls <plan>` | the primary owner, the co-owners (who granted, when, why), whether you may grant |
| `owner add <plan> <person> --why "…"` | grant the owner's rights on this plan (a key, an email or an account id of the directory) |
| `owner rm <plan> <person> --why "…"` | revoke; the primary owner is refused; a repeat is `unchanged` |

REST: `GET /api/plans/<p>/owners`, `POST /api/plans/<p>/owners`, `POST /api/plans/<p>/owners/rm` (`{person, why}`). Who may: the owner, a
co-owner, an admin. Refused (`conflict`): a draft, a mirror, a plan without an owner. Migration `002` (additive).

## Spaces

| Command | |
| --- | --- |
| `space ls` / `space show [<addr>]` | the spaces you see with your role and the plan count / one space: grants, subspaces, plans, last journal entries |
| `space add <addr> ["<title>"] [--closed] [--note "…"]` | a subspace (role `writer` in the parent); `<addr>` is `team` or `team/sub` |
| `space grant <addr> <person> <role> --why "…"` / `space revoke <addr> <person> --why "…"` | a role (`reader` `DEV` `PM` `writer` `admin`); `admin` of the space |
| `space close\|open <addr> --why "…"` | a closed space is seen only by those with a role on the path (and plan owners see their plans) |
| `space rename <addr> [--key K] [--title "…"] --why "…"` · `space move <addr> <to> --why "…"` · `space rm <addr> --why "…"` | `admin`; `rm` needs an empty space; the root stays |
| `move <plan> <space> --why "…"` | move a plan: `PM` in both spaces, or the plan owner with `DEV` in the target |
| `init <name> "<title>" --space <addr>` | create a plan in a space (role with plan creation) |

REST: `GET /api/spaces`, `GET /api/spaces/show?space=`, `POST /api/spaces` (`{parent?, key, title?, visibility?, note?}`), `POST /api/spaces/{grant,revoke,visibility,rename,move,rm}`
(the address in `space`), `POST /api/plans/<p>/move` (`{space, why}`), `space` in the body of plan creation. A space you cannot see is `not_found`.

## Boards and cards

A board lives in a space and has its own columns; a board card (`K-<n>`) is its own entity (not a stage of a plan; the `card` command is the Kaiten mirror).
Role of the space: `reader` reads, `DEV` creates, edits, moves and comments on cards, `PM` makes boards and manages columns. The position in a column is a fractional rank.

| Command | |
| --- | --- |
| `board ls [--archived]` | boards you see, with the card count |
| `board add <space>/<key> ["<title>"] [--cols "To do,Doing,Done"]` | a board (default columns To do, Doing, Done) |
| `board show <board> [--col C] [--assignee P\|me] [--label L] [--due-before D] [--overdue] [--q "text"] [--archived] [--json]` | columns with cards; search over title, body, comments; `⚠️ over WIP` |
| `board set <board> [--title T] [--archive\|--restore]` · `board col add\|rename\|move\|wip\|rm <board> …` | the board and its columns (a column with cards is not removed) |
| `kcard add <board> "<title>" [--col C] [--body T] [--assignee P] [--due D] [--labels a,b] [--after K-n\|--before K-n] [--stage plan/key]` | a card (to the end of the column by default) |
| `kcard show K-n` · `kcard set K-n [--title …] [--add-label L] [--rm-label L] …` (`-` clears) | read / edit; one mark per changed field |
| `kcard move K-n <col> [--after K-n\|--before K-n]` · `kcard comment K-n "text"` · `kcard archive\|restore K-n` | move (one mark), comment, archive |

REST: `GET /api/boards`, `GET /api/boards/view?board=&assignee=&label=&due_before=&overdue=&q=&archived=`, `POST /api/boards`, `/api/boards/set`, `/api/boards/col`,
`POST /api/kcards`, `GET /api/kcards/K-n`, `POST /api/kcards/K-n/{set,move,comment,archive}`. Migration `004` (additive).

## External references

An external reference is `<kind>:<ext_id>` — an id in another system (a chat post, a repository issue, a ticket) that points at one
target: a plan, a stage or a board card. The first `:` splits; `kind` is lowercase letters, digits and dashes (up to 32, starting with
a letter), `ext_id` is 1…200 characters without control characters.

| Command | |
| --- | --- |
| `ref <kind>:<ext_id>` | the target of a reference: a plan with its title, a stage with its key (a removed one stays referenced), a card with its board |
| `ref add <target> <kind>:<ext_id>` | attach a reference to an existing object (`<plan>`, `<plan>/<key>` or `K-<n>`); the same target again — no-op |
| `ref ls <target>` | the references of an object, in the order they were written |

`--ref <kind>:<ext_id>` on `init`, `add` and `kcard add` creates the object with a reference: a retry of the same reference returns the
object it already points at (`existed: true`; the CLI says "already exists"), the arguments of the retry are ignored.

REST: `GET /api/refs?ref=<kind>:<ext_id>`, `GET /api/refs/ls?target=<target>`, `POST /api/refs` (`{target, ref}`); `ref` in the bodies
of plan, stage and K-card creation.

Semantics: one external id points to at most one target, forever — the same reference on another target type is a conflict; a reference
of a target the actor cannot see (or that is gone) is `not_found`, the same text as a missing reference (no leak that it exists); a
removed stage stays referenced. `export` carries the plan's and its stages' references (`refs`), `sync` carries them after the cursor
`x`, and a mirror stores them (`ref` works on a mirror); file `import` does not carry them. Two concurrent creates with the same reference
are serialised by the service's write lock: the second returns the first one's object. Migration `006` (additive).

## Promises

A promise is the effort in hours and a promised deadline of a plan, a stage or a question. `<when>` is `YYYY-MM-DD HH:MM` in the plan
zone, with an explicit zone (`2026-12-15 18:00 Europe/Moscow`), ISO with an offset (`2026-12-15T18:00+03:00`), a bare date (the end of
that day) or `none` (withdraw); a moment before 2000 is refused.

| Command | |
| --- | --- |
| `promise <target> [--hours N] [--due "<when>"] --why "…"` | one record; a field not given keeps its value; `--due none` / `--hours none` withdraw it. Target: `<plan>`, `<plan>/<key>` or `<plan>/Q-<n>` (no hours for a question) |
| `promise <target>` | the current promise and its history (`--json`) |
| `init`, `add` `--hours N --due "<when>"` · `ask`, `review` `--due "<when>"` | the promise at creation (the reason "set at creation") |

Rights: the structure right for a plan or a stage; for a question its author, its addressee or the plan owner. REST:
`POST /api/plans/<plan>/promise` (`{key?, question?, hours?, due?, why}`; an absent field is kept, `null` withdraws),
`GET /api/plans/<plan>/promise?key=|question=`; `hours` and `due` in the creation bodies. In `hanging` and "For me": `late` rows
"forecast <date>, promised <moment>" and "promised <moment>, not done" (a plan-level row has no stage key), and an open question past its
`due` is marked `overdue`. The view carries `promise`, `promiseLate` and the plan's `hours: {open, all}`. Migration `009` (additive).

## Acceptance

| Command | |
| --- | --- |
| `add` / `set` `--check mr\|protocol\|schema\|research\|decision` `--checker <person>` | name how the result is confirmed and who accepts it (`-` clears) |
| any event command (`start`, `done`, `mr`, `wait`, `accept`, `reject`, `shift`, …) `--basis "<link or id>"` | the confirmation the entry stands on (1–500 characters): a link to a chat message, a post or an answer id. Stored with the event and shown by `show` and the stage panel; not checked, not used by the schedule |
| `done <plan>/<key>` | on a stage with a check — a report: status `reported`, the stage waits for a check (the stages that wait for it may start) |
| `accept <plan>/<key> --evidence "…" [--why "…"]` | the checker accepts: the stage is `done`, verified, with the evidence |
| `reject <plan>/<key> --why "…"` | the checker returns the stage to work |

Who accepts: the stage's checker (a bot under them too); with no checker the plan owner and co-owners; an admin always; never the
stage's assignee or their agent. `hanging` has a `check` row for a reported stage (in "For me" — the checker's); `report` lists
`reported` apart from `done`; `export` carries `check` and `checker`. Migration `010` (additive).

## Snapshots

A snapshot fixes a plan at a moment under a name: its structure (tracks, stages with their uids, durations, who, "waits",
"not before") and the computed rows (start, end, slack, critical, status, the baseline dates). The baseline stays as it
is — slip is still counted from it, a snapshot moves nothing. Cross-plan links are kept as their nature: the stage waits
for `<other plan>/<stage>`, the snapshot keeps the target's uid and the address at the moment; a wait into a plan the
reader cannot see is returned without its address and plan (as unavailable, the same rule as for the plan itself).

| Command | |
| --- | --- |
| `snap <plan>[,<plan>…] "<name>" [--why "…"]` | a snapshot of the plan (or of each plan) at this moment: one snapshot per plan, the same name and moment, one transaction — all or nothing, a name taken in any of the plans is a conflict naming it. The plans of one command live in one place. The right as `rebaseline` (the plan owner, a co-owner or a PM in its space) |
| `snap ls <plan>` (`--json`) | the plan's snapshots by the moment: name, at, why, author, the stages counted |
| `snap show <plan> "<name>"` (`--json`) | the snapshot's Gantt rows: key, title, start, end, status; `--json` — the whole answer (structure and rows) |
| `snap diff <plan> "<a>" ["<b>"\|now]` (`--json`) | the difference of two moments (`b` defaults to `now` — the current structure and rows): stages added, removed, renamed; changed fields (`dur`, `who`, `track`, `waits`, `after`, `title`); start and end moved by N working days; status changes. Stages are matched by uid, a rename is a rename |

REST: `GET /api/plans/<plan>/snaps`, `GET /api/plans/<plan>/snaps/<name>` (the name URL-encoded),
`GET /api/plans/<plan>/snaps-diff?a=&b=`, `POST /api/snaps` (`{ plans: [..], name, why? }`).

Semantics: the name is 1–80 characters without control characters, unique per plan forever (the same name in two plans
is fine; a removed or misnamed snapshot is superseded by a new name — the journal is append-only); `now` is a reserved
name (`snap diff … now` is the current state). The right to read is as for `show`: a closed plan's snapshots stay
readable. `export` carries the plan's snapshots (`plan_snaps`), `sync` carries them after the cursor `y`, and a mirror
stores them. Migration `007` (additive).

## Environment variables

| Variable | Where | What |
| ---- | ---- | ---- |
| `PLAN_DB` / `--db` | CLI, service env | the base — Postgres only, `postgres://…` (a file path — refusal with a hint); not set — there is no local place: the CLI works with the server `PLAN_URL`, local base commands refuse with "no local base: set PLAN_DB=postgres://…" (code 2) |
| `PLAN_NAME` | CLI | the default plan |
| `PLAN_URL` | env, otherwise the line `PLAN_URL` in `~/.config/aiplan/env` (`${XDG_CONFIG_HOME:-~/.config}`; the file is not executed as shell; `PLAN_URL=` — no server) | the shared service (through the gateway). An answer not from the service (a gateway page, 502–504, not JSON) counts as an unreachable server: local commands and views work, one warning per window |
| `PLAN_TOKEN` | env, otherwise the same config file | a bearer token the gateway accepts (with Mattermost as the gateway — the token from `/plan token`, or a personal access token); no sign-in and no token cache |
| `PLAN_SERVICE_KEY` + `PLAN_REMOTE_ACTOR` | env (development, tests) | the direct service key and identity (`x-service-key` + `x-acting-*`) |
| `PLAN_TZ` | env (CLI and service) | the time zone of "today" and of the day boundary, an IANA name; default `UTC`; an unknown zone refuses at start |
| `PLAN_LANG` | env (service, local serve) | the page language when the gateway sends no `x-acting-user-locale`: `ru` or `en` (default) |
| `PLAN_VIA` | session env | `agent` → `via=agent` (locally and with the header `x-plan-via`); not set — `agent` inside Claude Code (`CLAUDECODE=1`), otherwise `cli` |
| `PLAN_AGENT` | session env | the agent's name: locally — into the journal as it is; on the server — with the header `x-plan-agent`, key `<account>.<name>`. Not set — the Claude Code session name (`/rename`): `CLAUDE_CODE_SESSION_ID` → the last `custom-title` of the session transcript `<CLAUDE_CONFIG_DIR\|~/.claude>/projects/*/<id>.jsonl` (`session.mjs`); no name or it is not `[A-Za-z0-9_~-]{1,32}` — a write without an agent and a warning per write |
| `PLAN_AGENT_SILENT_H` | env | a stage's agent with no journal records for longer than N hours (24 by default) is "silent": its stages do not hold off another agent's writes |
| `PLAN_ACTOR` | env (development) | the local process acts as an account (JSON `{ id, email?, name?, roles? }`) |
| `PLAN_SERVICE_KEY` | service env | `serve --shared`: the gateway key (≥ 32 characters) |
| `PLAN_MEMO_ACTORS` | service env | the core's view cache — no more than N account slots (16 by default) |
| `PLAN_MR_URL` | env | the MR link template; no default — without it an MR prints as `repo!N` without a link |
| `PLAN_ENV_FILE` | env (CLI) | another connection file instead of `~/.config/aiplan/env` (`~/` allowed), for example a personal server next to a team one; the environment still wins key by key, but with this file named an empty variable counts as unset |
| `PLAN_CMD` | env (CLI) | the command's name in what the CLI prints (hints, usage, refusals) when it is installed under another name, for example a team wrapper `plan`; default `aiplan` |
| `PLAN_PUBLIC_URL` | env, otherwise the config file (like `PLAN_URL`) | the page address for links the CLI prints (with Mattermost: `https://<chat>/plan`); not set — `<PLAN_URL>/ui` |
| `PLAN_PG_URL` | env | the Postgres base for `aiplan migrate` (see "Postgres") |
| `PLAN_MIGRATE` | service env | `checkSchema`: the base is older than the code — apply migrations itself (`auto`), otherwise refusal with the hint `aiplan migrate` |
| `PLAN_MIRROR_MS` | env (tests) | the period of the background mirror refresh in a local `serve` instead of a minute |
| `PLAN_FALLBACK_DIR` | env (tests) | a fallback cache directory instead of `/tmp/plan-<uid>`, when `XDG_RUNTIME_DIR` is absent or not one's own |

The core's view cache (`memo` in `core.mjs`: "Hanging", load, the plan list) is one slot per account, LRU up to `PLAN_MEMO_ACTORS` (16) accounts; the generation
(the day in `PLAN_TZ`, `data_version`, `total_changes`) is shared — when it changes, the whole cache is emptied; one account's view is never given to another; inside an open transaction nothing is
cached. The limit is a number of accounts: a slot is three views of one base (≈ 55 KB on a live base), the size grows with the base, not with requests.
The route cache — `$XDG_RUNTIME_DIR/plan.names.<sha1(address+account)>` (0600): names of server plans or "unreachable/not configured" for 60 s.
**publish — states of the local row.** `publish <plan>` sends the whole plan (structure with the uids of the plan, tracks and stages, removed stages,
baselines, journals with uids) in one idempotent operation `PUT /api/plans/<plan>`: the server creates the plan with the same uid or, if a plan with this
uid already exists and has the same owner (the name on the server may have changed — the answer carries the current one),
reconciles — the server plan's structure must match the one sent (a mismatch — 409 "the server plan changed after the first attempt"
with the diff in `detail`, the CLI prints it as `apply` does; nothing is overwritten), journal records missing by uid are appended,
records that match by uid must match in content (otherwise 409). Before sending, the row gets `publish_pending = <address>`: while it is set, local writes to the plan
are closed (reading is allowed); a failure with an unknown outcome leaves the mark; on a first attempt with a known
outcome (a 4xx refusal of the service — the transaction rolled back; the request did not go out: no connection / name / credentials) the mark is removed. Ways out: repeat `aiplan publish <plan>` with the same `PLAN_URL` (it reconciles and closes
the copy: `published_to`) or `aiplan publish <plan> --abandon --why "…"` — remove the mark, writing the reason into the plan's journal (if the server did
create the plan after all, the name becomes ambiguous — the route refuses until a rename or a new publish).

A clash of a name with a local plan of **another machine** (or another base) cannot be detected at creation: `init` sees only its own base and
the server. The route refuses at the first access to a name that exists in both places; `publish` recognises its own plan on the server by
the plan's uid and owner, so a repeat after a lost answer completes the transfer, and another's plan with the same name is a refusal.

## Identity and addresses

A plan, a track, a stage and a person have a `uid` (uuid v4, unchanged from birth); a plan's name and keys are changeable addresses. Journals
reference by uid (`events.plan_uid`/`item_uid`, `logs.plan_uid`/`item_uid`/`who_uid`, `plan_closes.plan_uid`, `baselines.plan_uid`);
their text `plan`/`key`/`item`/`who` is a snapshot of "what it was called at the time of the write" and is not the source of the link. A baseline snapshot
(`baselines.data`) is written by stage uids (`keymap = 'uid'`); snapshots written by keys are read through a key → uid map stored with them
(`keymap` — JSON) and are not rewritten.

Structure links are by uid too: "waits" (`waits.item_uid` — the stage, `waits.waits_uid` — the target), a stage's MR (`item_mr.item_uid`), a stage's track and
assignee (`items.track_uid`, `items.who_uid`), a person's days off (`people_off.person_uid`). The source of the link is the uid; the text
`waits.key`/`waits`, `item_mr.key`, `items.track`/`who`, `people_off.person` are derived addresses: written from the uid, `rename`/`rekey` change
only the entity's address and these derived keys and do not touch the links. Views, date calculation, load and `export` read the link by uid. `check` verifies
"uid ⇔ key" (an address rewritten past the uid by hand or by old code, a uid pointing nowhere, a link without a uid) — a mismatch is the error
`uid link differs from the key: …`, code 1. The target of "waits" is any stage by uid (the plan is not baked into the link; the address of a target in another plan is
`<plan>/<key>`; there are no cross-plan dependencies yet — `check` does not let them through). The assignee of a mirror and of a published copy is a person of the server:
the uid is that of the person of this base with the same key, if there is one; `person --rekey` removes the uid from such stages, the server's address stays.
Reading by text remains only where there is no uid: the assignee of a mirror or a copy without a person with this key here (the server's address) and a link
that could not be bound (a target pointing nowhere — shown as written, `check` names it).

| Command | REST | What |
| ---- | ---- | ---- |
| `aiplan rename <plan> <new>` | `POST /api/plans/<p>/rename {name}` | the plan's name; the former one becomes an alias |
| `aiplan rekey <plan>/<key> <new>` | `POST …/items/<k>/rekey {key}` | a stage's key: journal, "waits", target, baseline (slip) follow the uid |
| `aiplan rekey <plan>:<track> <new>` | `POST …/tracks/<t>/rekey {key}` | a track's key |
| `aiplan person <key> --rekey <new>` (`--shared` — the server) | `POST /api/people/<key>/rekey {key}` | a person's key: assignee of stages, own days off, their agents (`<key>.<name>`) |
| `aiplan show <uuid>` | `GET /api/resolve/<address>` | a plan, a stage (a removed one too), a track, a journal record or a person by uid; REST — any address → current addresses |

Rights: plan, stage, track — the plan owner; a person — as an edit of the directory (one's own row or `admin`).

- **Address** — a slug or a uuid: the CLI (`--plan`, `<plan>/<key>`, stage commands — also a stage uid) and REST (`/api/plans/<slug|uuid>`). Resolution: own
  plans and mirrors → own aliases → the server's name directory → the server's live `/api/resolve`; found not by the current address — a line to
  stderr "`<address>` — now `<current>`", the answer prints the current one. A slug of uuid form (a plan name, a stage, track or person key) is `invalid`.
- **Aliases and the directory** — the table `names (kind, slug, scope, uid, place, current, seen_at, until)`: `place = 'local'` — former addresses
  of own entities (rename/rekey, a rename through `apply`); they live until the slug is taken again (`until`). `place = <server address>` —
  the name directory: everything met in the server's answers (`plans`, `ls`, `slip`, `hanging`, the feed, `show`, a mirror) — only name ↔ uid ↔ place;
  `current = 1` — the current name on the server, a former one — `0`. The server is unreachable (or `PLAN_URL` is not set) and the directory knows the name — "stage
  `<plan>/<key>` is on the server, the server is unreachable", not "no such". One table for both cases: the record is the same (slug → uid in its
  place), the only difference is the place; resolution reads it with one query, own entries before others'.
- **Removing a stage or a track is a mark** (`removed_at`; the key is freed: `key = uid`, the former one is `removed_key`): the journal and
  baseline snapshots reference them. Removed ones do not appear in lists, the Gantt, "Hanging", load and `report`; their log entries are in "Feed" and "Done" with the last key.
  A key taken again is a new entity with a new uid: the old history does not stick to it.
- **The structure carries uids** (`export --structure`, `apply`, mirror, draft; the format tolerates their absence — older `export` files): `apply`
  matches by uid, without it by key; another key with the same uid is a rename (`renamed` in the diff: "rename: a → b"),
  structure links to the former key are moved over. A full `export` also carries removed stages (`removed`) and `item_uid` of journal records.
- **Links in the structure input** (`export`, sync, `publish`, draft, `apply`) — in addition to keys: a stage has `track_uid`, `who_uid`,
  `waits_uid: { <target>: <uid> }`, a removed one has `track_uid`. A link (key, uid) points to the entity with this uid, if it exists in the input (stage,
  track) or in the base (person) and the key is its address: in the input, in the plan now, or a former one (alias). So a link follows a target
  renamed in the input (a swap of keys `a ↔ b` in the file too) or in the base after `export`; a link key corrected by hand wins over a
  stale uid (`waits` is edited as before, `waits_uid` may be left alone). Input without them goes by keys, as before. A draft translates link uids
  into the source's uids (`draft_of_uid`). People are separate in each base: another base's `who_uid` is not recognised, the link goes by key.
- **A transfer keeps uids:** `publish` and the mirror — the same uid of the plan and stages on the server and in the copy (`source_uid` is the plan's uid;
  the field is no longer written). A draft — its own uids of plan, tracks and stages and `draft_of_uid` on each (on the plan — the source's uid): `draft diff`
  sees a rename, `apply` renames the source's stage, the source's history is intact. `import` — a fresh plan uid, stage uids — if free.
- **A mirror uses the server's names** (a copy has no names of its own): refresh by the plan's uid (the server does not know it — 404 — by name); a plan renamed on
  the server — the copy is renamed, the former name leads to it through the directory. A mirror created before entity uids cannot be matched by uid —
  the refresh refuses with a hint. **A mirror does not copy the source plan's privacy:** in the
  local base the copy is visible as an ordinary plan.
- **A permanent link** `/s/<uuid>` (a plan, a stage, a journal record) — 302 to the current address `/p/<plan>[#<key>]`: in a local `serve` and in
  `serve --shared` (identity from the gateway; without it, absent or not visible to the account — 404, like a nonexistent one; the redirect is under `x-tools-base`).
  In the shell — `/ui/s/<uuid>`: a page without data, the address comes by token from `GET /api/link/<uuid>` (view `redirect`). "⧉ link" in the stage panel is this link.
- **A view is only what its screen shows; the cross-plan parts are their own answers** (plan-view-light): `GET /api/people` (the people
  directory), `GET /api/plans-index` (the side panel's list of plans with the hanging counters) and `GET /api/load-all[?plans=a,b,c | ?area=<name>]` (the
  load of every person across open plans; with `plans` — only these, as on "All plans"; with `area` — the area screen's plans) — the reader's rights and the same ETag/304 + gzip
  as the views (a local `serve` has the same three paths, plain JSON). The page keeps the last copy (`SIDE` in `ui/frame.js`): a local
  `serve` embeds the first copy in the page's boot, the shell fetches it with its token; it is merged into every view before drawing and
  revalidated by its ETag after a write, on every sixth view poll and when a hidden tab comes back. The views no longer carry `people`,
  `plans` and `loadAll`; the build file (`aiplan build`) keeps `people` inline in its single view.
- **The host app's tab address follows the page** (`src/ui/shell.js`, a guest of the host's tool protocol v1 — [`embedding.md`](embedding.md)):
  inside the shell's frame the page sends `hello`, on `context` — `ready` with the route, on its own navigation — `route.changed`, and accepts
  `navigate.to`. The route is the path after `<service>/ui` with parameters and `#key` (`/p/hash?who=x#t3b`, `/questions?state=all`, `/`).
  History belongs to the shell: the page's `pushState` becomes `replaceState`; "back" is a shell step (`navigate.to`), not the panel's. A move between
  screens (a link, `location.assign`/`href`, the "Feed" and "Questions" filters, `navigate.to`, the view `redirect` of `/ui/s/<uuid>`) is **soft**:
  the same document, the frame's address — `replaceState`, the view's address and title — by the table `src/ui/route.mjs` (`shellRoute`; the server calls it too
  when serving the shell `/ui/*`), the screen is built from scratch with the token already received, the previous view stays on screen until the new answer, the shell gets `route.changed`.
  A route not in the table — a new document (`location.replace`, the server's answer). Only `#key` changed — the same document, `popstate` to the screen. `context.shellBase` (for example `/tools/plan`) is
  the base of the shell's address: "⧉ link" and "⧉ link to the page" give `https://<origin>/tools/plan/s/<uuid>`; without the field — the internal address.
  The token is still `tool-token-request` → `tool-token`, outside the protocol. Regression — `browser.mjs sync` against the shell emulator in `gate.mjs`.
- **The service rollout order is server first, then clients:** REST bodies are checked against a strict whitelist of fields, a new client sends in the
  structure `track_uid`/`who_uid`/`waits_uid` — an old server answers "extra fields". A new server accepts old clients' bodies too (without them).
- **Write operations** — reading the plan and writing happen in one transaction under the writer's advisory lock: between the read (keys, uids) and the write a neighbour cannot rename,
  remove or swap the keys of stages; the write goes by the uid taken at the read (0 rows — `conflict`).
- **`plan/key` links in descriptions** point to stages of plans the page knows; a local `serve` adds to the view the names of server plans from
  the directory (`remotePlans`), and `/p/<plan>` of such a plan sends a 302 to the server's page `<PLAN_URL>/ui/p/<plan>` (the browser carries the `#key`
  anchor). Not `/s/<uuid>`: a stage uid from the directory is not always there (the stage may not have appeared in answers), while the plan's address always is.
- `plan_closes.plan` is a snapshot of the name (the journal is not rewritten, the link is `plan_uid`, there is no foreign key on the name): `rename` runs with the foreign key check deferred
  until commit, closes keep the former name.

## Event fixes

A wrong stage event (wrong stage, wrong day) is not rewritten — a fix is written against it (`model.md` "Event fixes").

- `aiplan fix <plan>/<stage> <n> --annul|--restore|--at <time> --why "…"` — `n` is the event's number in the history of `aiplan show <plan>/<stage>`
  (numbers are stable: the journal is only appended to); exactly one of the three, the reason is required. `--at` — not in the future and not past a neighbouring event
  of the stage in force (409 with the neighbours); `annul` of an annulled one, `restore` of one in force, `at` of an annulled one — 409 with the current state.
- `show` prints the history with numbers: an annulled one — `~~…~~ (annulled <who> <when>: <why>)`, a moved one — the new time and
  `was <former> · <who>: <why>`, a restore — `restored <who>: <why>`.
- REST: `POST /api/plans/<p>/items/<s>/events/<event uid>/fix` `{ ev: annul|restore|at, at?, why }`; in the stage history — `n`, `uid`,
  `state`, `at_was`, `fixes`, an event in the plan view has `can.fix`. The stage panel: strikethrough and "fix" for whoever may; the feed —
  its own line "event fix".
- Rights: the event's author (for an agent's event — its owner) or the plan owner; the chat bridge does not write fixes. Calculations (status, Gantt, "Hanging",
  the stage's agent, the report, counters) read the view `events_live`; the journal, transfer, mirror and sync use the whole `events` with `event_fixes` next to it
  (cursor `after.f`). A draft copies events in their effective form (the copy has fresh uids).

## Closing, waiting, calendar

- **Closing a plan** — `close <name> --why` (a program that has run its course): a plan-level journal `plan_closes` (`close`/`reopen`, only
  appended to); closed means the last record is `close`. Stages not in a final status (not `done` and not `drop`) — refusal with a list; `--force`
  closes anyway, their keys stay in the close record (`forced`). A closed plan leaves `plans` (in `plans --all` — "closed <date>"),
  `hanging`, the `serve` tabs, `/all` and `/hanging`; milestones and log entries stay in `report` and "Done"; `/p/<plan>` — marked "closed".
  Writes to it (events, `log`, structure) are refused until `reopen <name> --why`; `ls`, `show`, `export`, `check`, `slip`, `build`, `sql` read it.
- **Waits** — for a decision: an open question on the stage (`ask`, compatible `review --why`; lifted only by an answer or by dropping the question — "Questions"
  below); for something external — `wait --why` (a queue, another person, a date), lifted by `start`/`deployed`/`done`.
- **Days off** beyond Sat/Sun: shared ones (`off`) and an assignee's own (`off --who P`); a stage is counted by its assignee's calendar.
  Assignees (`person`, `people`) are shared by all plans of the base; an agent is never an assignee.

## Questions

A question is a **journal entity**, not a stage event: a stage may have any number of them, they may exist without a stage, a question has an addressee,
an answer is a record, and the window for reviewing them in a row and answering is "Questions". Model and rights — [`model.md`](model.md), "Questions".

| Command | What |
| ---- | ---- |
| `ask <plan>[/<stage>[,<stage>…]] "<question>" [--option "…"]… [--rec "…"] [--cost "…"] [--to <person>\|owner] [--at D]` | ask: prints the id `<plan>/Q-<n>` and the addressee. Stages — 0..n of this plan (a dropped one — refusal); `--option` — options (up to 20, in order — numbers 1…), `--rec` — a recommendation, `--cost` — the cost of waiting. The default addressee: when an agent asks — its owner (the account it writes under), when a person asks — the plan owner; without people (a local base) — "plan owner", stored explicitly |
| `ask … "<context>" --part "<text>" [--title "…"] [--option "<label>[ :: <explanation>]"]… [--multi] [--rec N[,M]\|"…"]` … · `--parts-file f.json` | a question of parts (1…10): flags after `--part` belong to it; title ≤ 60, label ≤ 200, explanation ≤ 1000 characters; `--multi` — several may be chosen; `--rec` — numbers and/or text. Options and `--rec` before the first `--part` together with parts — refusal. One part with no new properties and with text equal to the context is written in the old form |
| `answer <plan>/Q-<n> --part N [--option M[,K]] ["<text>"]`… | an answer by parts in one record; a part without `--multi` takes one option, any part may have its own text. The question is answered when all parts are answered; until then it is open, the stages wait, the view says "answered k of n". For a multi-part question an answer without `--part` is refused |
| `answer <id> "<answer>" [--option N]` | answer: with text, an option or both (without text — the option's text). The right — the addressee or the plan owner. On an answered one — **change the answer**: a new record, the current one is the last, the former one is "earlier answer (dd.mm, who)" in `show`, the window and the stage journal; the same answer — refusal. On a dropped one — refusal: first `reopen-question` |
| `drop-question <id> --why "…"` | drop (no answer needed). The right — the asker, the addressee or the plan owner |
| `reopen-question <id> --why "…"` | reopen an answered or dropped one: open again, the stages "wait" for the addressee again (the same addressee); the answer is `answer` again. The right — the asker, the addressee or the plan owner |
| `redirect <id> --to <person>\|owner [--why "…"]` | redirect: a journal record, the history is visible in `show` and in the window. The right — the addressee or the plan owner |
| `questions [--plan P] [--open\|--answered\|--dropped\|--all] [--who K] [--to K\|owner] [--mine] [--json]` | a list of both places: by default — open ones of plans that are not closed (oldest on top); `--who` — who asked (a person — with their agents), `--to` — the addressee, `--mine` — addressed to me (locally without an account — "plan owner"); `--json` — `{ state, rows }`: a row of the questions view (`id`, `plan`, `n`, `uid`, `text`, `at`, `items`, `asker`, `to`, `answer`…) and `place` (`server`\|`local`), `first` (the first line of the text), `url` (the question in the "Questions" window, from `PLAN_PUBLIC_URL`, by default `PLAN_URL`) — the chat bridge's contract |
| `show <plan>/Q-<n> [--json]` · `show <uuid>` | the whole question (`--json` — the question view for the chat bridge: parts, options, the current answer by parts, addressee, asker, stages): state, who asked, addressee, stages, text, options, recommendation, cost of waiting, redirects, earlier answers, drops and reopenings, the answer / drop |
| `review <stage> --why "…"` | compatible: a question on this stage (the text is `--why`), prints the id; the `review` event is no longer written |

- **id** — `<plan>/Q-<n>`: the number runs through the plan and is never reused (the journal is not erased); the address follows the plan (`rename` — the former name
  leads here). The question's uid — `show <uuid>`, `/s/<uuid>` (the "Questions" window at its row). A stage key of the form `Q-<n>` cannot be created.
- **"Waits for a decision"** on a stage — while it has at least one open question; lifted by an answer or a drop, not by `start`/`wait`/`done`
  (`ls` — "waits for a decision" or "waits for <addressee>", `rows.waitingFor`, `rows.questions`; Gantt — the mark "waits for a decision"; panel — the block
  "Questions" with links into the window). `hanging` — a line "waits for a decision" per stage (`questions`, `to`), a question without a stage among the rows — its own line
  (`key: null`, `question`; `--plain` — by the address `<plan>/Q-<n>`).
- **The stage journal** (panel, `show`, Gantt): `ask` (except one created by the migration from `review` — the journal already has the event), `answer`, `reanswer`
  (the answer changed), `unask` (dropped), `reopen` (reopened), `redirect`; "Feed" — the same lines (`kind=question`,
  `ev=ask|answer|reanswer|unask|reopen|redirect`), the id is `<plan>/Q-<n>`.
- **The "Questions" window** (`/questions`) — reviewing in a row and writing from the page: an answer and changing it, a redirect, a drop, a reopen —
  "Screens" → "Questions".
- **REST:** `GET /api/questions?plan=&state=&who=&to=&mine=` · `POST /api/plans/<p>/questions` `{ text, items?, options?, rec?, cost?, to?, at?, parts? }` ·
  `GET …/questions/<Q-n|n|uuid>` · `POST …/questions/<q>/answer` `{ text?, option?, at?, prev?, parts? }` (on an answered one — a change; `prev` — the uid
  of the current answer or `none`: the question has changed since — 409) · `…/drop` `{ why, at? }` · `…/redirect` `{ to, why?, at? }` ·
  `…/reopen` `{ why, at? }`. Parts: `parts: [{ text, title?, options?: [{ label, description? }], multi?, rec?: { options?, text? } }]`,
  the answer — `parts: [{ n, options?, text? }]`; in the views a question has `parts` with current answers, `answered`, `total`. The form is a whitelist (anything extra — 400), the meaning — 422, no rights — 403, the wrong state (an answer to a dropped one, a
  reopen of an open one, a drop or redirect of a closed one) — 409. `GET /api/questions` for the window is always `state=all`: the page chooses the tab.
- **Transfer:** `export` (non-empty; with the journal — always), `import`, `publish` (reconciled by uid), `sync`/mirror (cursor `q`, `a`) carry
  `questions` and `question_events`; stages — by keys and uids, the addressee — by a person's key (people are separate in each base) or `~owner`. A draft copies
  questions with their state (own uids). Closing a plan with an open question — refusal with a list (`--force` — anyway).
- **Migration** (on open): every `review` that by the earlier fold still hung (after it the stage has no `start`/`deployed`/`done`/`wait`/
  `review`, the stage is not dropped and is alive, the plan is of this base) becomes an open question on this stage: the text is `why`, the day and author are the event's, the addressee is the plan
  owner, `event_uid` is the event's uid. Those lifted by later events are not converted (there is no answer — nothing to invent). The same path takes
  a `review` written by old code (one that comes by transfer — `import`/`publish` of an old client — at once). A mirror and a draft do not create questions from
  `review`: a mirror takes them from the server, a draft — as a copy of the source. A text longer than 4000 characters is cut (the full one is in the event).
- **Changing an answer and reopening** live in the same journal `question_events`: a changed answer is one more `answer` record, a reopen is
  a `redirect` record to the current addressee with `reopen = 1`. The index `question_events_closed` is not unique. Old code works on such a base (it sees the state by the first answer or
  drop — the rollout window: server before clients); a mirror refreshed by an old client after a reopen on the server sees the reopen as a
  redirect — after updating the client, recreate it (`mirror --rm <plan>`, `mirror <plan>`).

## The stage's agent

A "whose hands" field on a plan, a track and a stage: a directory agent (`people.kind = agent`), separate from the assignee (`--who` — a person).
The most specific one applies: stage → track → plan; on no level — the agent of the stage's last `start` (from the journal, without a record); none of these —
the stage belongs to nobody. Model — [`model.md`](model.md), "The stage's agent".

| Command | What |
| ---- | ---- |
| `init … --agent A` · `set-plan --agent A\|-` · `track <key> [--agent A\|-]` · `add … --agent A` · `set <key> --agent A\|-` | assign the agent of a plan, a track, a stage; `-` — remove (the level above applies). `A` is a short name: an agent of one's own account (`<account>.<name>`, created; locally without an account — an agent without an owner `<name>`), or the key `<account>.<name>` of an existing agent. Rights — as for structure (the plan owner) |
| `start\|mr\|deployed\|done\|wait …`, `now`, `pilot`, `check P-<n>`, `pilot-close` with `--take --why "…"` (or `--take "…"`) | the session's agent writes to another's stage and takes it: the **stage's** assignment becomes its own (track and plan are not touched), the reason is a log entry of the stage "took the stage from agent B: …" (feed, `show`) |
| `hanging [--all-agents \| --agent K]` | in an agent's session — the stages of this agent, nobody's and silent agents'; others' — a line "agent X has N"; `--all-agents` — everything, `--agent K` — only K's stages, `--own` — only the session agent's stages (without a name — everything; for a session accounting hook); `--plain` (hook) — the same selection, as lines without headers |

- **Another's stage.** A stage event (`start`, `mr`, `deployed`, `done`, `wait`, `now`, `pilot`, `check`, `pilot-close`) by agent A while agent B ≠ A
  applies — refusal `conflict` (409, CLI — code 2) "is a stage of agent B (assigned …): to take it: --take --why "…"". A person (without an agent) writes to any
  stage. `log --item`, `ask` and answers, `drop`, `shift`, `hitch`, `park`/`unpark` of a stage are not checked; `--take` on these events is refused.
  An agent assigned by an address of another base (not in this base's `people`: a copy, an import) does not hold the stage (the write goes through with a warning).
- **Silent.** B has no records in any journal of its plans (not drafts, mirrors or copies) for longer than `PLAN_AGENT_SILENT_H` (24 h) — the write
  goes through with a warning "agent B has been silent since <date>: the stage counts as free", the assignment does not change. An agent without a single record is not silent
  (assigned, but has not started yet).
- **Views:** `agent: { key, name, from: "item" | "track" | "plan" | "start", silent_since? }` on a stage (Gantt `items[]`, `itemView`, `rows`, "Hanging");
  in the structure (`export --structure`, `loadPlan`) — a key: `agent` on a plan, track, stage (a stage also has `agent_uid`). A write's answer carries `agent_note`
  (silent) and `took: { from, to }` (taken).
- **Display:** `show` — the line "agent: K (assigned: stage | track | plan | last start)", a take is `take` among the events; `ls` — `· agent K`;
  "Hanging" — `· agent K (silent since …)`; the stage panel — the line "agent", the Gantt tooltip — "agent: …".
- **REST:** `agent` in `POST /api/plans` (init), `PATCH /api/plans/<p>` (`null` — remove), `POST`/`PATCH …/tracks[/<t>]`, `POST …/items`,
  `PATCH …/items/<k>`; `take` (a string) in `POST …/items/<k>/events`, `…/now`, `…/pilots`, `…/pilots/<p>/check`, `…/pilots/<p>/close`;
  `GET /api/hanging?agent=<name>` (own and nobody's, others' — `hidden: [{ key, name, n }]`), `&all_agents=1`, `?for=<key>`.
- **Rollout:** server before clients: an old server answers 400 to the field `agent` in a `publish` body and to `--agent`/`--take`; "Hanging" with
  an old server — a request without agent selection, with a warning.
- **Transfer:** `export`/`import`, `apply` (an unknown full key — refusal, except one already in the plan; the plan's agent — only if it is in the input), `publish` (the short name
  of a local agent becomes an agent of the account on the server), draft, mirror (the server's agent — by address, if it is not in the local base). An agent's key changed
  (`person --rekey` of the owner) — the assignments follow it by uid.

## A stage's "remaining"

The "what remains" line of a stage is free text with an optional "when" (a day in `PLAN_TZ`) and "what holds it". The journal `item_now` (only
appended to): the current one is the stage's last record, earlier ones are the history; removing is a record without text. Model — [`model.md`](model.md), "Remaining and pilots".

| Command | What |
| ---- | ---- |
| `now <plan>/<key> "<text>" [--by YYYY-MM-DD] [--held "…"] [--at D]` | set "remaining": prints `recorded [place]: <day> <plan>/<key> remaining — <text> · by dd.mm · held by: …`. The same text, "when" and "what holds" — refusal; a done or dropped stage — refusal |
| `now <plan>/<key> -` | remove (without `--by` and `--held`); nothing to remove — refusal |
| `start <key> --now "…" [--by D] [--held "…"]` · `log "…" --item <plan>/<key> --now "…" [--by D] [--held "…"]` | an event or a log entry and "remaining" in the same move (two records); `--now -` — remove; `--by`/`--held` without `--now` — refusal |

- **Rights** — as for a stage event: anyone who can see the plan; a closed plan and a mirror — refusal (the server writes the mirror).
- **Views:** `now: { text, by, held, overdue?, at, uid, author: { actor, via } }` on a stage (Gantt `items[]`, `itemView`, `rows`, "Hanging"), `nowLog` — the history,
  newest on top (Gantt, `itemView`; a removal is `{ text: null, at, uid, author }`). No record — no field.
- **Cut** (`model.md` "Dependencies between plans"). A started (`progress`, `observe`) unclosed stage whose
  forecast end is earlier than the forecast of an open input: the closure of `waits` over the plan's stages that are not done, not deployed and not dropped (the closure does not go through
  such an input); a cross-plan target counts only when direct and open; a parked input does not count. The stage view (Gantt, `ls`, `show`)
  has `cut: [{ id, end }]` (`id` — a key or `<plan>/<key>`, `end` — the input's forecast, the latest first). "Hanging" — a `late` line
  "cut: waits for <id> (forecast dd.mm), but itself ends dd.mm [and N more]" with the field `cut` — after an overdue "remaining", before staleness
  (one line per stage: a question, a wait and observation override it). Gantt — a dashed line at the right edge of the bar and a line in the tooltip; panel —
  "cut:" with links to the inputs. Dates and the meaning of "waits" do not change: it is fixed by cutting the work. Computed in place — it goes neither into the journal nor into `publish`.
- **Overdue:** the "when" has passed, and after it the stage has no event, no log entry and no new "remaining" record — `now.overdue`
  (calendar days from "when" to today, in `PLAN_TZ`). "Hanging" — a line of the "late" kind (`kind: late`, `overdue`, the reason "remaining by D: overdue by
  N d"), before staleness and slip against the baseline; the stage panel, the Gantt tooltip and the "remaining" lines — "overdue by N d".
  Any record on the stage after "when" or a new "remaining" lifts it; a done stage has no overdue.
- **Display:** "Hanging" — a "remaining" line under the stage's row, within the kind ordered by "when" (without a date — at the end, in the previous order); the stage panel —
  the "Remaining" block (current, "by", "held by", author; history collapsed); Gantt — the bar's tooltip and the row's caption; `ls` — short
  (`· remaining: … (by dd.mm)`), `show` — current and history; the feed — `kind=now`, `ev=now` (`aiplan feed --kind now`). `<plan>/Q-<n>` in the text
  and in "what holds" is a link into the "Questions" window to its card (on the page, by text at display).
- **REST:** `POST /api/plans/<p>/items/<k>/now` `{ text: string | null, by?, held?, at? }` (`text` is required, `null` — remove; an extra field — 400,
  the meaning — 422, the same one — 422, nothing to remove and a done stage — 409).
- **Transfer:** `export` (`nows`, with the journal — always), `import`, `publish` (reconciled by uid), `sync`/mirror (cursor `n`), draft (own uids).
  `rm` of a stage with "remaining" records — refusal (only `drop`).

## Pilots inside a stage

A pilot is a check of a rollout on a part (hosts, customers) with the date of the next check and a decision criterion; always on a stage, a stage may
have several at once. The journals `pilots` (creation) and `pilot_events` (check, outcome) are only appended to; model — [`model.md`](model.md),
"Remaining and pilots".

| Command | What |
| ---- | ---- |
| `pilot <plan>/<key> "<title>" --where "…" --next "YYYY-MM-DD[ HH:MM]" --criterion "…" [--target N --unit "…"] [--threshold "<name><op><number>"]… [--at D]` | create: prints the id `<plan>/P-<n>` (the number runs through the plan and is never reused) and the check. All fields are required; a done or dropped stage — refusal. `--target`/`--unit` — the coverage target (only together; an integer 1…10⁹, a unit of 1…40 characters) |
| `check <plan>/P-<n> "<result in one line>" [--next "…"] [--covered k[/n]] [--metric name=number]…` | a check: a line of the pilot's history and of the feed; `--next` moves the next check with the same event, without it — "waits for a decision". `--covered k` — covered of the current target (no target — refusal), `--covered k/n` — the denominator becomes the target from this check on; the pilot's coverage is the last check with `--covered` ("537 of 538 hosts · 99.8 %" and a bar in "Pilots", "Hanging", the panel, on the Gantt; `coverage` in the views). A closed one — refusal. `aiplan check` without a pilot address is still the plan check |
| `pilot-close <plan>/P-<n> --accept\|--rollback --why "…"` | the outcome: accepted · rolled back. When the stage's last open pilot is accepted — the hint `plan done <stage> --effect "…"` (the stage does not close by itself) |
| `pilot-close <plan>/P-<n> --extend "<title of the next>" [--where "…"] [--next "…"] [--why "…"] [--threshold …]…` | extended: the pilot is closed, the next one is created on the same stage with the same criterion; where and the next check — as given, otherwise the former ones; the coverage target is inherited (`--target`/`--unit` — a new one) |
| `pilot-pause <plan>/P-<n> --why "…"` · `pilot-resume <plan>/P-<n> --next D [--why "…"]` | pause: the pilot is open, the check does not become overdue and does not "wait for a decision" ("paused: <why>"); a check and an outcome from a pause are allowed; resuming — with the date of the next check |
| `pilot-next <plan>/P-<n> --next D --why "…"` | move the next check without recording a check (not on pause) |
| `pilot-amend <plan>/P-<n> [--where "…"] [--criterion "…"] [--target N --unit "…"] [--threshold …]… --why "…"` | edit an open pilot with a journal record: the view shows current values, the history of edits is in `show` and the card; `--threshold` sets the thresholds whole; a check is compared against the thresholds as of the check |
| `pilot-reopen <plan>/P-<n> --why "…" [--next D]` | reopen an accepted or rolled-back one as a continuation: creates `P-m` with the same where, criterion, thresholds and target (the same wave), `P-n` gets "reopened → P-m"; an extended one, one already reopened, a done or dropped stage — refusal |
| `pilots [--plan P] [--all]` · `show <plan>/P-<n>` · `show <uuid>` | a list of both places (open ones — by nearest check; `--all` — closed ones too) · the whole pilot: stage, where, criterion, checks with authors, outcome, predecessor and continuation |

- **Rights:** create and check — anyone who can see the plan (as for a stage event); close — the stage's assignee, the one who created it, or the plan owner
  (`authz.mjs`, `pilot-close`; an agent's account — its owner; a plan without an owner — everyone). A closed plan and a mirror — refusal.
- **The stage:** an open pilot puts the stage "under observation" (`observe`), as after `deployed`, even without the event; when the last one is accepted and none are open — observation
  until `done` ("Hanging": "pilot P-n accepted: close with an effect"); a rollback and an extension do not hold the status; the stage's start is no later than the day of the first pilot.
  `done`, `drop` and dropping through `apply` of a stage with an open pilot — refusal (first the outcome); `park` of a stage under a pilot — refusal (it is under observation);
  `rm` of a stage with a pilot or "remaining" — refusal, `apply` drops such a stage rather than erasing it; closing a plan with an open pilot — refusal (`--force` — anyway).
  A session accounting hook (`hanging --kind observe`) does not see a stage under an open pilot — the pilot lines hang instead (`--kind pilot`, `overdue`);
  `hanging --overdue` — only pilots whose check has passed (not on pause). `--plain` of a pilot is `<plan>/P-n<TAB>pilot<TAB><next
  check><TAB><title> · <plan>/<stage>`. An unknown flag or `--kind` of `hanging` — refusal with code 2 (not everything).
- **Pilot status:** pause, move, amend and reopen live in the journal `pilot_marks` (only
  appended to; `pilot_events` does not change — the CHECK of kinds and "one outcome"). The fold: events in journal order, marks between them by
  `(at, recorded_at)`. Rights: pause, resume, move — as for a check; amend and reopen — as for an outcome. The view — `paused?: { since,
  why }` (then without `overdue`/`waiting`), `amends`, `reopened?: { to, at, why }`, `can: { check, close, pause, resume, next, amend, reopen }`.
  REST — `POST …/pilots/<P-n>/pause|resume|next|amend|reopen`. The "Pilots" window — forms for these actions, the check and the outcome by `can` (writing —
  as in the "Questions" window: `PLAN_WRITE`; in a `build` file and on a page without writing there are no forms). Transfer — `pilot_marks` in export/import/publish/
  mirror/draft.
- **Rollout in waves:** the target is a field of the stage, `aiplan set <stage> --rollout 1699 --unit hosts`
  (`--rollout -` — remove; a structure edit, carried with the structure; REST `PATCH …/items/<k>` `{ rollout_target, rollout_unit }`, `null` — remove).
  Waves are the stage's pilots in creation order, an extended one and its continuation are one wave. The overall coverage is the sum of the waves' coverage
  (the coverage of the wave's last pilot with coverage; none — 0) against the target; a wave in another unit (the pilot's coverage or target) is not in the sum and is
  named. The stage view — `rollout: { target, unit, covered, pct, waves: [{ n, pilots, covered?, total?, unit?, state, excluded? }] }`, short
  pilot views have `wave: { n, of }`. The line is "rollout 1,638 of 1,699 hosts · 96.4 % · wave 3 of 3" (`show`, `ls`, the stage
  panel with a bar, the Gantt row and tooltip, "Hanging" at the pilot's line); without a target — "wave k of n", only while there is more than one wave and one is
  open. A new pilot of a stage that has pilots, without `--criterion` / `--threshold`, takes the criterion and thresholds of the last wave.
- **Metrics and thresholds:** `check … --metric name=number` (up to 20, repeatable) — the check's numbers; `pilot … --threshold "latency_s<=60"` (up to 10) —
  the criterion's thresholds, operators `=` `<=` `>=` `<` `>`. A name is 1…40 characters: letters, digits, `_`, `.`, `-`; a number uses a decimal point (a comma — refusal
  "the decimal sign is a dot"). Each check is compared per threshold: ✓ / ✗ / "no number"; the pilot view has `thresholds`, `checks[].metrics`,
  `checks[].verdicts`, `last: { ok, total, at }` (the last check with metrics), `series` (each metric's series); the stage and "Hanging" have
  `thresholdsOk: { ok, total }`, as the line "thresholds k of n ✓". `--extend` inherits the thresholds, `--threshold` with it sets new ones whole.
  The page: "Pilots" — thresholds with the last value and ✓/✗, the series — the last 8 values as mini bars; "Hanging", the panel, the Gantt — "thresholds k of n ✓".
- **The next check** — in `PLAN_TZ`: "YYYY-MM-DD HH:MM" or "YYYY-MM-DD" (a date without a time — until the end of the day). Overdue — earlier than "now" in `PLAN_TZ`
  (`overdue` in the view; the page counts by its own clock — the view is cached). No check — the pilot "waits for a decision".
- **"Hanging":** a line per open pilot (kind `pilot`, `pilot: { id, n, title, where, next, criterion, since, overdue, waiting, uid }`), within the kind — by
  the nearest check, without one — at the end; a stage under an open pilot has no "deployed, not closed" line. `hanging --plain` — by the pilot's address.
- **The page:** the "Pilots" window (`/pilots`, "Screens" → "Pilots"; no writing from the page), the stage panel — pilots as links into the window, the Gantt —
  a "pilot" badge on the row and a tooltip; the feed — `kind=pilot`, `ev=pilot|check|accept|rollback|extend`.
- **REST:** `GET /api/pilots?plan=&state=open|closed|all` · `POST /api/plans/<p>/items/<k>/pilots` `{ title, where, next, criterion, target?, unit?, thresholds?: [{ metric, op, value }], at? }` ·
  `GET …/pilots/<P-n|n|uuid>` · `POST …/pilots/<p>/check` `{ text, next?, covered?, total?, metrics?: [{ name, value }], at? }` · `POST …/pilots/<p>/close` `{ outcome: accept|rollback|extend, why?, title?,
  where?, next?, target?, unit?, thresholds?, at? }`. The form is a whitelist (400), the meaning — 422, no rights — 403, the wrong state — 409. A stage in the views has `pilots: [{ id, n, state,
  title, next, overdue?, waiting? }]`; a pilot has `can: { check, close }`.
- **Transfer:** `export` (`pilots`, `pilot_events`), `import`, `publish` (reconciled by uid), `sync`/mirror (cursor `i`, `j`), draft (own uids, extension links
  by correspondence). A record after the outcome in a transfer — refusal.

## Goals

A goal `G-<n>` is an outcome in the world with one measure, above plans (model and decisions — `model.md` "Goals"). It lives where shared
plans live: on the server with `PLAN_URL`, otherwise in the local base (`--local` — explicitly local). In code, tables and REST it is `outcome`.

| Command | What |
| --- | --- |
| `goal add "<statement>" --metric <name> --unit "…" --base N[/M] [--base-at D] --target N[/M] --better less\|more [--due D] [--every N] [--why "…"]` | create: the id `G-<n>`; `N/M` — the form "k of N" (for the base and the target together); base = target — refusal; `every` — days between measurements (7) |
| `goal set G-<n> [--title\|--unit\|--why\|--base\|--base-at\|--target\|--due\|--every …] --reason "…"` | correct the measure (owner; the history is `amends` in the view); `-` — remove the field |
| `goal reach G-<n> [--why]` · `goal cancel G-<n> --why` · `goal pause G-<n> --why` · `goal resume G-<n> [--due D] [--why]` · `goal reopen G-<n> --why` | states (owner): reached — only if a measurement has got to the target (otherwise refusal with the number); paused — measurements are accepted, not in "Hanging"; from "reached"/"cancelled" — set again; `goal close` — refusal with a hint |
| `goal add … --units` · `goal set G-<n> --units --reason "…"` | the goal is a list of units: k/N only from the list (a measurement as a number — refusal); converting a numeric goal goes whole (more is better, the target is all units) |
| `measure G-<n> --items <file.json\|-> --source "…"` | a measurement as a list: `[{ key, title?, status: "done"\|"todo", item?: "<plan>/<stage>" }]` — all units, the done ones too; repeating the same list on the same day from the same source — "already recorded" |
| `goal skip G-<n> <key> --why "…"` · `goal unskip G-<n> <key>` | skip a unit (owner): takes it out of N, lives between measurements |
| `goal link G-<n> <plan>/<stage>` · `goal unlink G-<n> <plan>/<stage> [--why]` | a stage "works for the goal" (the goal's owner or whoever writes events of the stage's plan) |
| `measure G-<n> <number>[/<N>] [--at D] --source "…"` | a point of the measure; the same day, source and value — "already recorded" without a new row (a collector's timer may restart) |
| `goals [--all] [--json]` · `show G-<n>` | the list (set and paused ones; `--all` — all) and the whole goal: points, stages, amends, the history of states; the list has "remaining" with stages, the change over a day |

- **Percentage** — `(now − base)/(target − base)` by the form's fractions, to a tenth, without clamping; `reached` — the first point that got to the target
  (the owner closes it). The due date — a line from the base to the target: `onTrack`/`late`. `stale` — days without a measurement beyond `every`.
- **Rights:** create and measure — anyone signed in; correcting the measure, closing, reopening — the owner (the author of `goal add`). A stage of an invisible plan
  in a goal's view is `{ hidden: true }`. Linking needs a plan visible to you (the goal owner too): otherwise — "no plan", the same as for a missing one;
  a stage linked earlier whose plan is now hidden from you can still be unlinked by the goal owner.
- **The collector** belongs to whoever owns the subject: a script plus a systemd timer that calls `aiplan measure … --source "<script> <version>"`; the
  aiplan server measures nothing by itself.
- **REST:** `GET /api/outcomes[?state=all]`, `GET /api/outcomes/G-<n>`, `POST /api/outcomes`, `POST /api/outcomes/G-<n>/amend|close|reopen|link|unlink|points`.
- **A point from a pilot check:** the metric of `aiplan check <plan>/P-<n> "…" --metric <name>=<number>` named as the measure of an open "number"
  goal to which the pilot's stage is linked is also a goal point (source `<plan>/P-<n>`, the check's author and time; a repeat does not duplicate);
  in the output — `goal point G-<n>: <number>`, in the REST answer — `goalPoints`. A "k of N" goal is not written from a check: a metric has no denominator.
- **"Hanging":** the kind `goal` ("goals") — the owner's open goals: "goal G-<n>: no measurement for N d" and "goal G-<n>: due dd.mm has passed, X %";
  on the server — only in one's own selection (`--mine`), locally — all. `--plain`: `G-<n><TAB>goal<TAB><day of the last point><TAB><statement>`.
- **The stage view:** `goals: [{ id, title, pct }]` — the open goals the stage works for (stage panel, `show`).
- **The "Goals" window** (`/goals`; tabs set · paused · reached · cancelled; a list goal has "remaining" with stages, collapsed done and skipped ones, the change over a day, "skip" with a reason): the card — a bar base → now → target, the percentage, the series of measurements, the age
  of the measurement, the due date ("on track" / "behind"), linked stages (a click — the stage panel), the history of amends; for the owner — forms for measuring, correcting the measure,
  closing and linking a stage (writing — as in the "Pilots" window). Data — text only (`h()`), the bar — computed numbers.
- The former "plan goal" is the **milestone** (`aiplan milestone <stage>`); `aiplan goal <stage>` — refusal with a hint.

## The shared service: the image and the move

**The image** — `Dockerfile` (built from the repository root; the base image is a build argument, by default the public `node:22-alpine`). Two stages: `test` runs
`test/plan.test.sh` (with `test/lib/`) and the core/authz tests **as `node`** — an image with a broken tool does not build (the browser checks are `SKIP` there:
no Chromium; a local run before a merge request covers them); the final one holds only `bin/aiplan` and `src/`. It runs `serve --shared --host 0.0.0.0 --port 7400` as `node`; the base is
`PLAN_DB=postgres://…` (the base `plan-db` next to it in the example compose), the backup is `pg_dump` by a timer on the host; the service does not
take it. `PLAN_SERVICE_KEY` (≥ 32 characters) is container env only; without it `--shared` does not start. The network — a service network without `ports:`, reached only by the gateway.
`HEALTHCHECK` — `GET /healthz` (no key and no base: `{ ok, version, backup_at: null, backup: "external" }` — the service does not judge the backup's freshness;
watch it with your monitoring). `docker stop` sends SIGTERM: the service (and a local `serve`) closes
connections (requests in flight are waited for, after 1 s the rest are cut), closes the base and exits 0. The time zone is `PLAN_TZ` through Node's ICU; tzdata is not needed.

**The local base** (personal accounting) is Postgres too; its backup is its owner's `pg_dump`, `aiplan backup` refuses
("backup: back up the Postgres base with pg_dump, not plan backup").
**The chat bridge** (Mattermost ↔ aiplan, `model.md` "Identity and rights"): `PLAN_BRIDGE_KEY` (≥ 32 characters, service env only; absent — the bridge
is off). A request with `x-bridge-key` and `x-bridge-user-email` — the identity: the directory person with this email and a gateway
account (an agent, no account, unknown — 403, the email is not printed in the answer); `x-acting-*`, `x-plan-via`, `x-plan-agent` are not read on this branch. Available
are only `GET /api/questions`, `GET /api/plans/<p>/questions/<Q>`, `POST …/questions/<Q>/answer` (everything else — 403 "not available to the bridge");
a write has `via = chat` ("· via chat" in the question's history, `feed --via chat`). The bridge needs a direct path to the service: through the gateway a request
comes with the gateway's key and goes as an ordinary one — under the account signed in to the gateway.

**Access to the service** (`model.md` "Identity and rights") — the mode and the list are in the base, no env needed. The mode — `aiplan access on|off --why "…"`
(the journal `access_marks`; no records — off: the gateway decides who gets in). On — accounts from the journal `access_grants` and
`admin` get in; everyone else gets 403 "no access to plan: ask an admin to grant it (plan access add <id>)" before any route
(no email in the answer). `/healthz` and `/ui/*` — as before; the chat bridge — by the account of the directory person. The service reads the mode from the base on
every request, from a cache until the base's generation changes (like the view cache): a CLI write to the base is visible from the next request.
The order of switching on: `aiplan access add <id of those who used to be let in>… --why "…"` → `aiplan access on --why "…"` (an empty
list is allowed, the CLI warns: only admins get in) → then the gateway may let all its users through to the service; from then on people are added
by a record. Rollback — `aiplan access off`.
Commands (admin; the server when `PLAN_URL` is set, `--local` — the local base):
- `aiplan access ls` — the mode (on/off, when, who, why) and to whom it was granted and revoked: id, directory person, when, who, why;
- `aiplan access add <id>… --why "…"` — grant (already granted — "already exists", no record);
- `aiplan access rm <id>… --why "…"` — revoke (never granted — refusal);
- `aiplan access on|off --why "…"` — turn the "by list" mode on or off (the same — no record).
REST: `GET /api/access` (`{ on, mode, rows }`), `POST /api/access/grant` and `/api/access/revoke` with the body `{ ids: [<id>…], why }` (up to 100 ids),
`POST /api/access/on` and `/api/access/off` with the body `{ why }`.

**Versions.** The version is `PLAN_VERSION` in `core.mjs`; tag the image `:<major>` (what the server runs) and `:<version>-<sha>` (rollback, "what it was built from").
A major bump is an incompatible change of REST or of the schema that an old client is not prepared for.

**Rolling out an update.** Announce the rollout to whoever shares the server before and after.

1. **Contents.** `git log <sha on the host>..origin/main` — what goes out. Other people's changes in the range — name them to the service's owner before the rollout
   (what they change on the server). The image on the host — `docker inspect plan --format '{{.Config.Image}}'` and the tag `<version>-<sha>`.
2. **Back up the base** — `pg_dump -Fc` from inside the base's container into a file, separate from the scheduled
   snapshots: `docker exec plan-db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" -f /tmp/pre.dump'` →
   `docker cp plan-db:/tmp/pre.dump <backup dir>/plan-<date>-before-<sha>.dump` → `chmod 600`; check that it reads — `pg_restore -l`.
   Do not print the dump to stdout (it holds agents' keys) — only to a file.
3. **Rehearsal** — when the schema (a migration) or the meaning of views changes. A fresh dump the same way → copy it to a test machine (mode `0600`) →
   `pg_restore --no-owner --no-acl` into a separate base of a test Postgres. On the copy: views by the old code (`git archive <sha on the host>`) →
   `aiplan migrate` by the new one (`PLAN_PG_URL=<copy>`) → views by the new one, `diff`; the previous image on the migrated copy either opens it (migrations
   marked `-- additive` and the image knows the rule) or refuses (then a rollback is only the dump). No trial writes to the production base.
4. **Sources.** Move the previous sources aside (not `rm`), put the new ones from `git archive <sha>`. The set of files is exactly what the `test` stage of the
   `Dockerfile` copies (`COPY`): an extra file does no harm, a missing one breaks the build.
   When the deployment files (compose, its README) changed — keep a copy of the previous ones, take the new ones from `git archive <sha>`; `.env` and the backup units are not touched; check — `docker compose config -q`.
5. **Build** (the `test` stage runs the tests — a broken image will not build):
   `docker build -q -t <image>:<major> .`, then `docker tag <image>:<major> <image>:<version>-<sha>` (rollback — `up` on the previous tag).
6. **Migration and start.** If there is a new migration — first `--dry-run`, then with a one-off container of the new image:
   `docker run --rm --network <base network> --env-file .env --entrypoint node <image> /opt/plan/src/plan.mjs migrate`
   (the address is `PLAN_PG_URL` from `.env`, do not print it). Then the tag `:<major>` on the new image and
   `docker compose up -d --no-deps plan` — `PLAN_DB` defaults to `PLAN_PG_URL`
   from `.env` (the compose file); there must be no `PLAN_DB=` line in `.env` (check — `grep -c '^PLAN_DB=' .env` = 0). The schema version —
   `select max(version) from plan_schema`.
7. **Check.** `docker inspect plan` — `healthy` and the new image; `/healthz` — `version` and `backup: external`; from a CLI — `aiplan hanging` and the view
   the change touched, through the public address.
8. **Accounting.** `aiplan deployed <plan>/<stage>` (image and sha in the text);
   `done --effect` — after the first real case, not on the rollout day.

Rollback — the previous tag `:<major>` and the same `up` (step 6), if the new migrations are marked `-- additive` and the previous image knows the rule; otherwise —
`pg_restore` from the dump of step 2 and the previous tag, losing the records after the dump.

**The move** from a local base to the shared service:
1. Stop the local `serve`, take a dump of the base (`pg_dump`).
2. `aiplan migrate-identity --map me=<account_id>:<email> --owner me --merge claude=me` — local only, without `PLAN_ACTOR` (under an account — "no rights"):
   - `--map key=id[:email][,…]` — gateway accounts for the base's people (`people.account_id`, `email`; an account already held by another — refusal, the email has the form name@domain).
     A person's account changed (a repeat with another id) — the plans of the former account (`plans.owner_user_id`) pass to the new one;
   - `--owner <key>` — the owner of own plans without an owner (mirrors and published copies are not touched); there are such plans and `--owner` is not
     named with `--map` — refusal with a list (the owner is never chosen silently); `--owner` has an account neither in the base nor in `--map` — refusal;
   - `--merge from=to[,…]` — stages of own plans with the assignee `from` (by uid) get the assignee `to` (both the address `who` and `who_uid`), `from` itself
     becomes an **agent with the owner `to`** (`kind=agent`, `owner_key`): it can no longer be a stage's assignee,
     its earlier records (log entries `--who from`, `PLAN_AGENT=from`) are shown as records of an agent with an owner. If `from` has an account, it is a
     person — refusal: people are not merged. Journals are not rewritten;
   - a flag given twice — refusal (a list goes comma-separated in one flag);
   - output: `recorded [local]: me → 101 (me@…) · plan owner (me): hash, owner, … · merged: claude → me (N stages) · claude is an agent of me`.
3. Move the plans into the service's base (`aiplan publish <plan>`) and let the gateway route to the service.
4. `PLAN_URL` — in `~/.config/aiplan/env`; the local base stays for personal plans, shared ones are moved with `aiplan publish <plan>`.

## Postgres

The aiplan base is Postgres; the schema is `src/migrations/`, the version journal is the table
`plan_schema (version, applied_at)`, the base's version is `max(version)` in it.

- **Migration files** — `src/migrations/NNN_<name>.sql`, **append-only**: an applied file is not edited, the base is not rolled back,
  old code stays compatible with a new schema through `add column`. The schema starts from one baseline `001_base.sql`; later migrations are numbered from `002`. A gap or a duplicate of `NNN` — refusal with the file names.
- **`aiplan migrate [--dry-run]`** — applies the missing migrations to the base `PLAN_PG_URL`: each migration is
  its own transaction under `pg_advisory_xact_lock`, parallel `aiplan migrate` runs from different processes do not fight (the second waits and rereads
  the version). A failed migration rolls back whole and is named by file in the error. `--dry-run` — only the list of what will be applied.
- **`checkSchema` (`migrate.mjs`)** — compares the base's version with the code's: the base is newer — refusal ("update plan"), older — refusal with the hint
  `aiplan migrate`; `PLAN_MIGRATE=auto` — apply itself.

## Drafts

An edit with no effect on the shared plan: a draft is an ordinary plan with `draft_of = <source>`, `visibility = private` and the author as owner
(everything is allowed in it, events too — "what if"). Only the author sees it; drafts do not get into "Hanging", `/all`, people's load, `report` and "Done";
in `plans` — marked "draft of <source>".

| Command | What |
| ---- | ---- |
| `aiplan draft <plan> [--as <name>]` | a copy where the plan lives: structure, journal (fresh `uid`s, authors as in the source's records) and baseline snapshots; the name is `<plan>~<account key>` (locally without an account — `~me`); taken by one's own closed draft — `~2`, `~3`… (an account key never contains `~`); by one's own open one — refusal with a hint; by another's or an invisible one — "name taken", without a sign that it is a draft. `--as` with `~` — only `<plan>~<own key>[~…]`: the space `<plan>~<key>` belongs to the account with that key |
| `aiplan draft <plan> --local` | a copy of a server plan into the local base: `<plan>~local`, `draft_src = server`; the source's missing assignees are created locally; no trace on the server |
| `aiplan draft diff <draft>` | the structure diff against the **current** source — output as of `apply` without `--yes`; for `--local` — a dry run of `PUT /api/plans/<source>/structure?dry=1` on the server |
| `aiplan draft apply <draft> [--why] [--yes] [--expect <fingerprint>]` | without `--yes` — only the diff; with `--yes` — `apply` of the draft's structure to the source (the right of the **source's** owner: not the owner — 403, code 3; dropped stages with events — by a `drop` event with `--why`, by default "from draft <name>"), then the draft is closed: "applied to <source>". `draft diff` and a dry run print `fingerprint: <16 hex>` of the draft's structure; `--expect` (REST `apply` body `expect`) refuses with `conflict` ("changed after the question") when the draft's fingerprint is not the given one — nothing is applied, the draft stays open |
| `aiplan draft drop <draft>` | close the draft ("discarded"); the source is not touched |
| `aiplan draft share <draft> [--days N]` | a read-only link to a **server** draft: prints `<page>/s/<token>` (`PLAN_PUBLIC_URL`, otherwise `<PLAN_URL>/ui`) and the expiry. Anyone logged in to the server who has the link sees the draft's **current** state (a live view, not a snapshot) on the page `/ui/s/<token>` — the Gantt with a banner "Draft … of … — read-only, shared until …", no write controls; nobody without an account. Lives 14 days by default, `--days` 1…90; a new link revokes the previous one (one active link per draft). Only the draft's author (its primary owner); a local draft — refused (a link needs the server's accounts). The banner names the source plan even to a reader who cannot see it (the draft's structure is a copy of it anyway). Closing the draft (apply, drop, close) revokes its links for good: reopening it does not bring an old link back |
| `aiplan draft share <draft> --rm` | revoke the link: it answers 404 at once |

A draft's events and log entries never go to the source: the shared plan's journal is facts, not experiments. A draft of a draft is not created.
`~` in a plan name is for drafts only: `init`, `import`, `publish` (and `POST`/`PUT /api/plans`) do not create a name with `~` (`invalid`);
a plan with `~` that already exists in the base from before this rule keeps working.
REST (`shared.mjs`): `POST /api/plans/<p>/drafts` (`{ as? }`) · `GET …/drafts/<d>/diff` · `POST …/drafts/<d>/apply` (`{ why? }`) ·
`DELETE …/drafts/<d>`; a draft not of this source or another's — 404. The core — `createDraft` · `draftOf` · `draftDiff` · `applyDraft` · `dropDraft`.

Share links: `POST …/drafts/<d>/share` (`{ days? }`, 1…90, default 14; the answer has the token once: `{ token, path, expires, until, replaced }`) ·
`DELETE …/drafts/<d>/share` (`{ revoked }`) — the draft's owner only, others get 404 · `GET /api/share/<token>` — the draft's plan view for any
logged-in account, every write capability `false` (not cached: the link expires by the clock) · `GET /s/<token>` — 302 to `/ui/s/<token>`.
An unknown, expired or revoked token, or a closed draft (applied, dropped) — 404; no identity — 401. The base keeps only the token's sha256
(`draft_shares`, migration `005`, additive). The link lifts the private visibility of that one draft for reading through `/api/share` only:
`/api/plans/<draft>/…` stays 404 for the reader (no events, log entries, questions or structure through a share), the draft gets into none of
the reader's lists (plans, "Hanging", "All plans", report, people's load), and a cross-plan link of the draft to a plan the reader cannot see is
an unavailable link without an address, as for any reader. The chat bridge has no share routes. In `plans` the owner sees "shared until <time>".
The core — `shareDraft` · `unshareDraft` · `sharedDraft` · `sharedView`.

## Mirror

A **read-only** local copy of a server plan: a `plans` row with `mirror_of = PLAN_URL`, the refresh cursor
`mirror_cursor` (JSON `{ e, l, c, b, p }` — the last ids of events, log entries, closes, baseline snapshots and the parking journal on the server), `mirror_at` (the last successful refresh),
`mirror_actor` (`{ id, key }` of the server account that created the mirror — from `GET /api/me`) and `mirror_lost_at` (the server answered 403/404).

| Command | What |
| ---- | ---- |
| `aiplan mirror <plan>` | create: the plan is on the server and not in the local base (or the mirror was removed — then it comes back and refreshes from the former cursor; access lost — checked anew, success removes the mark). Drafts (`~` in the name) are not mirrored |
| `aiplan mirror` | the list of mirrors with the date of the last refresh |
| `aiplan mirror --rm <plan>` | remove: journal rows are not deleted (triggers) — `mirror_of = null`, `published_to = mirror-removed`, the plan leaves the lists; the route leads to the server again |

- **Refresh** — `GET /api/plans/<p>/sync?after=<cursor>` (the plan's structure, journal records newer than the cursor, baseline snapshots, the plan's assignees) →
  one transaction `refreshMirror` (under the writer's lock: parallel refreshes wait for each other): the structure
  is replaced whole without content checks (the source checked it; the form of the answer is checked, a malformed one is `bad_request`), journals — `insert … on conflict do nothing`
  by `uid` with the original `at`, `actor_user_id`, `via`, `actor_agent`, `recorded_at`; missing assignees are created. A record whose `uid` is taken
  by another plan of the local base does not get into the copy — a warning with the count. The server fell behind the cursor (`max` in the answer is less than the cursor —
  restored from a backup) — refresh from scratch. Rights are not checked locally, the core does not write to the server. A refresh failure — a warning, the previous copy is read.
- **Route:** reading (`ls`, `show`, `export`, `check`, `slip`, `build`, `sql`, `log`/`report` by plan) — a refresh, then the core over the copy;
  a write — to the server (the mirror for the route "not local"), after success — a refresh. The core refuses writes to a mirror (`conflict`).
  The server is unreachable — the copy, and one line on stderr "mirror as of <time>" per cache window (60 s), whoever opened the window; a write — refusal "the server is unreachable".
- **Access lost** (sync answered 403/404): `mirror_lost_at`; the mirror leaves the views, "Hanging" and the hook, in `aiplan mirror` and `plans` —
  "access lost <date>"; the copy is read only by an explicit `ls`/`show --plan <plan>` with a mark, other reading — refusal; `aiplan mirror <plan>` — check anew.
- **`hanging --mine`** without an answer from the server: in a mirror — only the rows of `mirror_actor` (the assignee is its key or its agent, or the stage's last event is its own).
- **Views:** mirrors — in a local `serve` (the group "mirrors": `mirror: true` in the plan list), "Hanging", "All plans", people's load, "Done";
  `serve` refreshes them in the background once a minute (`PLAN_MIRROR_MS`), skipping an open "unreachable" window. A mirror's log entries print with the
  server id (`L-<n>`, `logs.remote_id`), without `@local`. In views of both places (`hanging`, `report`, `log`) the mirrors of a server that answered
  are not repeated locally — their records are in the server part; the server did not answer — mirrors are in the local part.
- **Rollout — server first, then clients.** The mirror cursor of a new client carries `p` (the parking journal), while an old server accepts in
  `?after=` only `{ e, l, c, b }` and answers 400 "extra fields p" — the mirror refresh fails until the service is updated. A new server is compatible with an old
  client (`p` is optional, an old client does not read `parks` in the answer).
- Not synchronised: the server's shared days off (the copy's dates are calculated by the local calendar).
- **Privacy is not copied.** A mirror row is `visibility = shared`, `owner_user_id` empty, whatever the source plan's visibility on
  the server: in the local base everyone who reads it sees the copy (any `PLAN_ACTOR` and a local `serve`). Another's private plan cannot be mirrored
  (the server will not give it out), and one's own private plan — only into a base nobody else reads.

## Parked

The mode "there are stages and an estimate, but no dates": not urgent, as needed. Two levels — plan and stage.

| Command | What |
| ---- | ---- |
| `aiplan park <plan> --why "…"` | park the plan; the right — the plan owner; refusal if there are stages in progress or under observation |
| `aiplan park <plan>/<key> --why "…"` | park a stage in a live plan; the right — as for stage events; an unstarted or an in-progress stage (not deployed, reported or done), not in a parked plan |
| `aiplan unpark <plan>[/<key>] [--why "…"]` | return: dates from today, the baseline is a snapshot of that day |

- **The journal** `plan_parks` (`park`/`unpark`; `item_uid` null — the plan, otherwise a stage; `why`, `uid`, `actor_user_id`, `via`, `actor_agent`, `recorded_at`)
  is only appended to (triggers `plan_parks_no_update`/`_no_delete`); the state is the last record for the stage. Links by uid (`plan_uid`,
  `item_uid`): `rename`/`rekey` do not lose parking; `plan`/`key` — a snapshot of the address at write time. In a transfer (`export`, sync, `publish`,
  draft) a record has the current `key` and `item_uid`. A stage with a parking record is not erased (`rm`, `apply` — it is dropped, like a stage with events).
- **Parked** — an unstarted (status `plan`) stage of a parked plan, parked itself or waiting for a parked stage (along the chain). It has no `start/end`,
  slack, critical path, baseline or `slip`; it has `est` (the estimate), `pos { from, len }` and `chain` — "≈ N working days to the end of the stage, if started"
  (the chain by `dur` with `shift`, without a calendar). The view and `rows` have `estimate`: the longest chain of parked stages; a parked plan has `parked { at, why, actor, via }`.
  Started, deployed and done stages do not lose their dates. Independent stages of a live plan are counted as before.
- **Implicit return:** `start`, `mr`, `deployed` of an unstarted parked stage write `unpark` of the stage (if parked itself) and of the plan (if parked) —
  a record with the event's author and `why = "implicit: <event> <key>"`. Returning the plan retakes the baseline — the forecast of all stages for that day
  (slip — from the real start); returning a stage — the previous baseline of the rest plus the forecast of those that returned.
- **Outside:** people's load, "Hanging" (except an open question — it hangs as a question, `parked` on the row, in the CLI "(parked)"), `slip`, a session accounting hook
  (`hanging --kind observe --plain --mine` does not see such stages — they are never under observation; the `--plain` format is unchanged).
- **Visible:** `plans` — "parked since <date>"; `ls` — "parked · ≈ N d, estimate D" instead of dates and a plan line with "≈ N working days if started";
  `show` — `parked`, `chain` and the `park`/`unpark` records in the journal. The page: the group "parked" in "Plans", a parked plan has a Gantt without a date axis
  (stages along the estimate chain, working day numbers from the start, without "today" and load), a mark in the header and a line in "about the plan"; a parked stage
  of a live plan — without a bar, a caption at "today" and a mark in the row; the stage panel — "parked · ≈ N working days" and who parked it, when and why.
- **REST:** `POST /api/plans/<p>/park` (`{ why }`) · `POST /api/plans/<p>/unpark` (`{ why? }`) · `POST /api/plans/<p>/items/<k>/park|unpark` —
  the same bodies; errors — 400 (body) · 403 (not the plan owner) · 404 · 409 (already / not parked, a stage in progress). Transfer: `export` (with the journal —
  `parks`; without it — only non-empty), `import`, `publish` (`PUT /api/plans/<p>`, a repeat — no duplicates by `uid`), draft (fresh uids),
  mirror (`sync` → `parks`, cursor `p`).
## Day and week report

A daily and a weekly report: the volume of work and where the time went; separately, what came up **unplanned** and what **got in the way**.
Unplanned work and which stage a log entry belongs to are written **only explicitly**: the tool guesses nothing.

### Commands

| Command | What |
| ---- | ---- |
| `aiplan report --day [D] [--plan P]` | the report of day D (default: today in the plan time zone, `PLAN_TZ`) |
| `aiplan report --week [D] [--plan P]` | the report of the Mon–Sun week that contains D (any day of the week; default: the current week) |
| `aiplan report --day\|--week [D] [--plan P] --json` | the same data as JSON: the input of an agent that writes a meaningful report (below) |
| `aiplan add <key> <track> "<title>" <dur> --unplanned --why "…" [--from S]` | an unplanned stage |
| `aiplan add <key> <track> "<title>" - --unplanned --why "…"` | an unplanned stage **without an estimate**, measured by actual (see "No estimate") |
| `aiplan set <plan>/<key> --dur -` · `--dur N` | an unplanned stage: no estimate · bring the estimate back |
| `aiplan set <plan>/<key> --unplanned --why "…" [--from S]` · `--planned` · `--unplanned -` | unplanned · explicitly planned (removes the "Unmarked" hint) · remove the mark |
| `aiplan hitch <plan>/<key> "<what got in the way>" [--cost 0.5d] [--at D]` | a hitch: an event of the stage |
| `aiplan log "…" --item <plan>/<key>` | a log entry on a stage |
| `aiplan log "…" --plan <plan> --unplanned --why "…" [--from S]` | an unplanned log entry without a stage of its own |
| `aiplan init <name> "<title>" --inbox` | a plan "outside programs": a log entry without a stage and without a mark goes only there |

Without `--plan` the report covers all visible plans (without drafts) of both places, under headers; mirrors of the server that answered
belong to the server part (and so do their writes by day). REST: `GET /api/report?from=&to=[&plan=]` (`from`/`to` are dates in the plan
time zone, inclusive; without `from` — 422).

### `--json`: facts for an agent

The report has two layers: **facts** — `aiplan report --day|--week … --json` (deterministic, from the journal); **meaning** — an agent (for
example a day-report skill): what matters, where the time went and why, risks, gaps in the record, each claim with a link to an id. `--json`
prints the `reportView` view as it is, plus `place` (`local` | `server`) and `period` (`day` | `week`): an object per storage place, an array
when both places answered without `--plan` (there are no "── local ──" headers, stdout carries only JSON and is drained before exit: a pipe
does not cut it). Without `--day`/`--week` — a refusal.

| Field | What (markdown section) |
| ---- | ---- |
| `from`, `to`, `asOf`, `plans` | the period, "state as of", the plans in the report |
| `done[]` | Done: `id`, `title`, `at`, `effect`, `mr[]`, `note`, `logs[]`, `unplanned?` |
| `progress[]`, `planParks[]` | In progress: `status`, `waitingOwner`/`waitingExternal`/`parked`, `end`, `events[]` (`ev`, `at`, `mr?`, `days?`), `hitches`, `mr[]`, `logs[]`; park/unpark of a plan |
| `unplanned[]`, `unplannedLogs[]`, `unmarked[]` | Unplanned (`why`, `from`, `appeared`) · Unmarked (`created`) |
| `hitches[]` | Hitches: `id`, `at`, `why`, `cost` (working days; absent — unpriced) |
| `time[]` | Time: `est`, `shift`, `fact`, `start`, `end`/`forecast`, `baseEnd`, `baseBy`, `slip`, `over` |
| `owner[]` | Waits for a decision: questions open at `asOf`: `id` (`<plan>/Q-<n>`), `plan`, `stages[]` (`<plan>/<key>`), `title` (of the first stage), `why` (the text), `since`, `to` (`{ key, name, owner? }`), `options?`, `rec?`, `cost?`, `asker?` |
| `questions` | Questions in the period: `asked[]` (asked; `state`), `resolved[]` (each close of an open one: answered — `answer`, `option?`; dropped — `dropWhy`; `at`, `by`), `redirected[]` (`id`, `at`, `to`, `why?`), `changed[]` (changed answers: `answer`, `option?`, `was`, `wasOption?`, `wasAt`, `at`, `by`), `reopened[]` (`id`, `at`, `was` — `answered`\|`dropped`, `why`, `by`); `totals.questions` — also `changed`, `reopened` |
| `closedLogs[]`, `inboxLogs[]`, `loose[]` | log entries on stages closed earlier · outside programs · without a stage; a log entry record is `id`, `at`, `text`, `mr[]` |
| `days[]` | by day: `at`, `n`, `by` (plan → writes) |

### Period: the plan time zone, "as of the end of the period"

- A day is the date of a write (`at`, in the plan time zone), a week is Monday to Sunday; the report takes the writes with `at` inside the
  period, inclusive.
- **The state is as of the end of the period**, `asOf = min(to, today)`: status, waiting, "parked", questions, baseline — from the journal no
  later than `asOf`. A report for a past period does not change over time (regression — with a shifted clock, `test/lib/clock.mjs`). A forecast
  is only in the report that contains today; otherwise the header says "state as of dd.mm".

### Sections

| Section | What goes in |
| ---- | ---- |
| header | closed · moved · unplanned (stages and log entries) · hitches with the sum of their cost · log entries; for a week — writes by day |
| **Done** | stages closed in the period: effect, MR, Kaiten ("⚠️ none" — no card); the stage's log entries as a folded line under it |
| **In progress** | the other stages that have in the period an event, an explicit "parked" write (park/unpark; for a plan — a line "plan parked / back in work"), a hitch or a log entry: status at `asOf`, forecast (as of today), the period's events, log entries under the stage (the first 6, "… N more") |
| **Unplanned** | stages with `--unplanned` that appeared in the period (`created_at`; for a stage from old code — the day of its first journal write, "(first write)"), and unplanned log entries of the period — with the reason and the source as a link |
| **Unmarked** | a hint, not a conclusion: a stage created in the period after the baseline (it has `created_at`, and that is later than the first baseline snapshot or, without a snapshot, later than the plan's baseline date and the day the plan was created), and marked neither `--unplanned` nor `--planned`: "planned? (`aiplan set <k> --planned` or `--unplanned --why …`)". The section is absent when there are no hints |
| **Hitches** | `hitch` events of the period: date, stage, what got in the way, cost; the heading carries the sum and how many are unpriced |
| **Time** | stages started in the period: estimate (`dur`, shift `shift`), actual — working days from start to close, for an observed one — to the rollout, for a running one — to `asOf` (at least 1); baseline → end; "⚠️" — actual over the estimate or the end later than the baseline ("already" — the baseline has passed by `asOf`). The baseline is the snapshot in force at `asOf`; without a snapshot — the structure counted from the plan's baseline date, "(by date)", without the stages created after it. An unplanned stage has no baseline — "none (unplanned)"; without an estimate, the estimate is "none (by actual)" and there is no deviation (`--json`: `est: null`) |
| **Waits for a decision** | questions open at `asOf`: question id, stages, "since dd.mm", addressee, text, recommendation, cost of waiting |
| **Questions in the period** | asked (addressee, who asked), redirected, answered (answer, option) and dropped (why), changed answers (now · previous) and reopened (from which state, why) in the period; the section is absent when there are none |
| **Log entries on stages closed earlier** | log entries of the period on stages closed before the period that have nothing else in the period |
| **Log entries outside programs** | log entries without a stage in plans "outside programs" (`inbox`) |
| **Log entries without a stage (before the rule)** | entries without a stage and without a mark, made before the rule (or on a deleted stage — with its key); no guessing, the first 12 |

### Unplanned: only by hand

- Stage columns `items.unplanned` (1 — unplanned, 0 — explicitly planned, null — unmarked), `unplanned_why`, `unplanned_from`; for a log entry —
  `logs.unplanned_why`, `logs.unplanned_from` (`add column` only; the journal was not rebuilt).
- `--why` is required and **no shorter than `WHY_MIN`** (60 characters, as `review --why`): where it came from · who or what caused it · why it
  cannot wait. Shorter — the write is refused; an unplanned stage with a short `why` that came in as structure (`apply`) gets the `check`
  warning "unplanned without context".
- `--from` is the source (optional; only for an unplanned one): a stage `plan/key`, an MR `repo!N`, a Kaiten link or URL, or free text. In the
  report — as a link (MR, Kaiten, URL) or as code (a stage); on the Gantt — in the tooltip.
- There is no automatic mark (neither by date nor by snapshot), only the "Unmarked" hint. `--planned` marks a stage as explicitly planned and
  removes the hint.
- Transfer: for a stage — the structure fields `unplanned` (a string or `false`; `null` and a missing field mean unmarked) and `unplanned_from`
  (`export --structure`, `apply`, draft, mirror, `publish`; REST — the allow list `ITEM` / `patchItem`); for a log entry — fields of the entry
  (`import`, `publish` compares them, mirror `sync`). Rights — for a stage: as a structure edit (the plan owner); for a log entry: as `log`.
- Where it shows: `ls` — "⚡ unplanned: <source>"; `show`, `rows`, Gantt — `unplanned { why, from? }` (the Gantt has an "unplanned" mark and a
  line in the tooltip); in "Feed" an unplanned log entry has the mark "⚡ unplanned".
- An unplanned stage has no baseline (nor has one created after the baseline, if there is no snapshot); see "Baseline without a snapshot"
  below.

### No estimate

Unplanned work often cannot be estimated in advance: it is measured by actual.
- `aiplan add <k> <track> "<title>" - --unplanned --why "…"` creates a stage without an estimate; `-` without `--unplanned` is refused "only
  for an unplanned stage". `aiplan set <k> --dur -` puts an existing unplanned stage into this mode (a planned one is refused), `--dur N` brings
  the estimate back. While there is no estimate the mark cannot be removed (`--planned`, `--unplanned -` are refused; together with `--dur N`
  they are allowed). `shift` without an estimate is refused: there is nothing to shift.
- Calculation: not started — from today (or after its inputs) for 1 working day; in progress — from `start`, at least 1 working day, longer —
  up to today; closed — the actual `start → done`. There is no baseline, neither by date nor from a snapshot; `rebaseline` does not take it
  into the snapshot.
- View: `ls` — "· no estimate"; Gantt — one bar (actual / forecast by actual), without the baseline shadow; panel — effort "… no estimate,
  by actual", baseline "none"; `rows` and Gantt — `est: null`; the report's "Time" — without a deviation (`est: null`, no `slip` and `over`).
- Storage: `items.no_est = 1` (`add column` only), `dur` in the row is 1. It is read only together with `unplanned = 1` and `dur = 1`: old
  code sees such a stage as a one-day one; its "planned" mark or `set --dur N` (N > 1) returns the stage to an estimate without leaving a
  record that `check` would not pass. An old `set --dur 1` cannot be told from "no estimate": set an estimate of 1 with new code.
- Transfer and REST: the structure field `dur: null` (`export --structure`, `apply`, draft, mirror, `publish`; `ITEM` / `patchItem`); a missing
  `dur` field is refused as before: a missing field ≠ `null`. An old client does not accept `dur: null` (mirror load, `draft --local` — a
  shape refusal): the first stage without an estimate in a shared base goes in after its readers are updated (as any new capability of the
  model — [`model.md`](model.md), "Migrations").

### Baseline without a snapshot

Until there was a `rebaseline`, the baseline is the current structure counted from the plan's baseline date without the journal. For a stage
that did not exist on that date, such a calculation would invent a baseline earlier than the stage appeared, drifting with every structure
edit. So there is no baseline for an unplanned stage (the mark) and for one created after the baseline — the same test as for "Unmarked"
(`created_at` later than the baseline date and the day the plan was created; a stage without `created_at` — as before, including after a
transfer: a transfer does not carry `created_at`). Stages that depend on them keep their baseline: it is counted without them (edges to them
set no dates; a cross-plan target likewise, if it is unplanned in its own plan or was created after this plan's baseline day), and the slip
against it is the cost of the unplanned work. With a snapshot — as before: the baseline comes from the snapshot, a stage after the snapshot
has no baseline. The baseline by date is counted from the current structure, so an "unplanned" mark set today changes the baseline of the
stage and of its dependents, also in the report for a past period — like any structure edit before the first `rebaseline`.

### Hitches

- A `hitch` event in the `events` journal: `why` — what got in the way (required), `cost` — the column `events.cost`, working days. It does not
  change status, start, waiting, close or the "last event" (staleness in "Hanging", own work in `--mine`); it can happen to planned work too;
  rights — as for the stage's events.
- `--cost`: a number of working days, fractional, with a point (a comma is also accepted), optionally with the suffix `d` (`0.5d`, `1`, `1.5`);
  > 0 and ≤ 1000. Printed to 0.1 working days; less than 0.05 — "< 0.1 work days". `cost` is only for `hitch`: on another event it is refused
  (write, `import`, REST — 422, `sync` — a shape refusal); a repeated `publish` compares it.
- REST: `POST /api/plans/<p>/items/<k>/events` with `{ ev: "hitch", why, cost?, at? }`.

### A log entry: where it belongs is written explicitly

- In a **program plan**, `aiplan log` takes only `--item <plan>/<key>`; a log entry that belongs to no stage is unplanned: `--plan <plan>
  --unplanned --why "…" [--from …]` (`why` — the same `WHY_MIN`). Without one or the other — a refusal: "which stage is it for? — --item
  <plan>/<key>; if it belongs to none, it is unplanned…". If the text starts with a key of this plan's stage (a key of at least 3 characters
  with a digit, or "<key>:" / "<key> —"), the refusal names it: "looks like stage <plan>/<key>". `--unplanned` together with `--item` is refused
  (for a stage's log entry the stage itself is unplanned).
- `--plan` without `--item` and without `--unplanned` works only in a **plan "outside programs"**: the plan flag `plans.inbox` (not the name).
  It is created with `aiplan init <name> "…" --inbox` (REST — `inbox: true` in the body of `POST /api/plans`). The flag moves with the plan's
  structure (`import`, `publish`, mirror).
- A write by the tool itself (`publish --abandon`) is not subject to the rule.
- Old entries without a stage and without a mark stay as they are; in the report they are the section "Log entries without a stage (before
  the rule)".

### Review: a personal plan `review-<account>`

A review of someone else's MR or an acceptance of one's own is work, and the report shows it only if it is recorded. For reviews each developer
has their own plan "outside programs" `review-<account>` (`aiplan init review-<account> "Reviews of <name>" --shared --inbox`). The plan is
personal, not shared: only its owner creates stages in it.

- **A short review** is a log entry without a stage: `aiplan log --plan review-<account> --mr <repo!N> "review: <rounds>, <findings and their
  fate: fixed / rejected / moved where>, <who found the main one>"`. In the report — the section "Log entries outside programs".
- **A long and heavy one** is a stage of the same plan: `add review-<account>/<key> … - --unplanned --why "…" --from <repo!N>`, `start`, `mr`,
  `done --effect` with the same outcome.
- A review inside a program (acceptance of its own MR) goes into the program's plan, like the rest of its work.

### Examples

```bash
aiplan add inc42 inc "Investigate history loss on db-3 after the nightly reconcile" 1 --plan hash \
  --unplanned --why "the nightly reconcile on db-3 deleted the history of archived customers — an incident; we finish it by the owner's decision" --from hash/t1d
aiplan set hash/mdfmt --planned
aiplan hitch hash/inc42 "false finding: compared against a stale copy of the registry" --cost 0.5d
aiplan log "wave 1a: 100 customers on db-1, 97 rollups in 20 min" --item hash/t2a2
aiplan log "answered a support request from customer 4965" --plan hash --unplanned --why "support request from customer 4965: their totals do not match, answer today" --from https://example.kaiten.ru/space/1/card/1001
aiplan init owner "Outside programs" --inbox      # log entries outside programs: aiplan log "…" --plan owner
aiplan report --day 2026-11-07 --plan hash
aiplan report --week --plan hash
```

Example output (`report --day`, shortened):

```markdown
## Report: Sat 07.11.2026 · hash

closed 5 · moved 6 · unplanned 6 · hitches 3 (≈ 0.5 work days) · log entries 41

### Done

- `hash/rptz` Test the order day mark by the loader's day ⚡ unplanned — **effect:** app!12 merged 07.11: … · MR [app!12](…) · Kaiten ⚠️ none

### In progress

- `hash/t2a2` Fees on the new engine for all customers — in progress, forecast until 11.11 · in the period: started 07.11
  - log entries 4: L-455 wave 1a 08:17: … · L-458 …

### Unplanned

- `hash/inc42` Investigate history loss on db-3 after the nightly reconcile — origin: the nightly reconcile on db-3 … · source: `hash/t1d` · appeared 07.11 (first write) · in progress

### Hitches — ≈ 0.5 work days (unpriced: 2)

- 07.11 `hash/inc42` false finding: compared against a stale copy of the registry … — 0.5 work days

### Time

| stage | estimate | actual | baseline → end | slipped |
| --- | --- | --- | --- | --- |
| `hash/hwm` Fix the sync mark of neighbouring sinks… | 2 | 1 | 05.11 (by date) → 07.11 | ⚠️ +1 over baseline |
| `hash/inc42` Investigate history loss on db-3… ⚡ unplanned | 1 | 1 (running) | none (unplanned) → forecast 09.11 | on time |

### Waits for a decision

- no open questions

### Log entries without a stage (before the rule)

- 26: L-437 Pulse 00:40: pilots clean… · … 14 more (plan log --since 2026-11-07)
```

`report --since` (milestones and log entries as tables, for written work reports) and the "Done" tab → "⧉ report" are unchanged.

**Rollout: the server before the clients.** "Remaining" and pilots: a new client calls `…/items/<k>/now`, `/api/pilots` and `…/pilots/*`, a
mirror cursor carries `n`, `i`, `j`, `publish` of a plan with them sends the fields `nows`, `pilots`/`pilot_events`; an old server answers 404
and 400. Questions: a new client calls `/api/questions` and `…/questions/*`, a mirror cursor carries `q`/`a`, `publish` of a plan with
questions sends the fields `questions`/`question_events`; an old server answers 404 and 400. A new client sends `cost` on an event,
`unplanned`/`unplanned_from` on a stage, `unplanned`/`from` on a log entry, `inbox` on a plan, and calls `/api/report`; a server of the old
version answers 400 (an extra field) and 404, and an old server accepts a log entry without a stage without the rule. Order: the service image
`serve --shared` first, then the CLI on the clients.

## Task report

The task report — `taskReportView` (`GET /api/task-report?from=&to=&area=`) and `aiplan task-report [--from D --to D] [--area A] [--json]`:
one row per plan visible to the reader (without drafts and published copies) in the period `from…to` (inclusive; neither — the current
calendar week, Mon–Sun in the plan time zone; longer than 366 days or `from > to` — 422). The snapshot day is `asOf = min(to, today)`:
only events, questions and plan closes dated `asOf` or earlier count. A plan closed before `from` is out; a plan closed in the period is in.
`area` is a token of `plans.area` (` | `-separated, case-insensitive; the query or the token may be a prefix of the other from 2
characters); the view lists the area options in `areas`, with a token that is a prefix of a longer one folded into it. The view is
`{ kind: "task-report", title, today, from, to, asOf, area, areas, summary, rows }` (`summary`: `total`, counts `red`/`yellow`/`green`/
`grey` by the worst of the two indicators, `done` `{ total, onTime, plus1, later, grey }`, `open` `{ total, toPlan, upTo1, over1, grey }`,
`noForecast` — rows without forecast data, `attention` — rows with reasons, `nearest` — plan dates within 7 working days); the rows are sorted
by the worst of the two indicators (closed — `status`, open — `forecastIndicator`): 🔴 → 🟡 → ⚪ → 🟢, inside by the plan date, closed tasks
at the end.

- **Working days**: Mon–Fri minus the shared days off; for a task with one assignee also that person's own days off.
- **Readiness**: by stages `Math.round(done / all × 100) %` and by effort `Σ dur done / Σ dur all` (stages without an estimate are out
  of both sums, `byDur.missing`; no estimates — `byDur: null`; no stages — zero). A stage is done at a day when the fold of the events
  up to that day has status `done` (`reported` — a done waiting for a check — counts as in progress). A `drop` event dated `asOf` or
  earlier excludes the stage from every sum and count.
- **Stage counts** at `asOf`: done; in progress — not done, with a `start`/`mr`/`deployed`/`done`/`accept`/`wait` event; waiting — the rest.
- **Plan date** (`planDate`): the latest `baseEnd` — the baseline end when the stage has one, otherwise its forecast end; a parked plan
  has no dates (⚪).
- **Forecast** (`forecast`, `forecastKind`: `date`, `none` — not enough data, `dash` — parked): a closed task — the latest
  `done`/`accept` ≤ `asOf`; an open one needs a linear forecast (no done stages, no elapsed working days or no effort of done stages —
  `none`): `F_lin` = `asOf` plus `ceil((Σdur all − Σdur done) × T / Σdur done)` working days, where `T` counts the working days from the
  earliest `start`/`mr`/`deployed`/`done`/`accept`/`wait` to `asOf`; `F_net` = the latest `end` of the stages not closed at `asOf`
  (today's calculation); `F = max(F_lin, F_net)`; open and `F ≤ plan` — the forecast is the plan date, otherwise `F`. `buffer` is the
  number of working days in `(F; plan]` (for a closed task the fact; null when the forecast or the fact is later than the plan).
- **Indicators** — two, in working days: `status` of a closed task (fact against the plan) and `forecastIndicator` of an open task (`F`
  against the plan); `indicator` is the worst of the two (`closed ? status : forecastIndicator`). `status`: `green` — the close date ≤ the
  plan date, `yellow` — `statusLag = 1` working day, `red` — `statusLag > 1` (the lag is the working days in `(plan; close]`), `grey` —
  a closed task without a plan date; `null` (`statusLag` too) for an open task. `forecastIndicator`: `green` — `F ≤ plan`, `yellow` —
  `forecastLag = 1` working day, `red` — `forecastLag > 1` (the lag is the working days in `(plan; F]`), `grey` — no stages, a parked
  plan, no plan date or no forecast data; `null` (`forecastLag` too) for a closed task. `reasons`: `late` (`lag`, the fact and the plan
  date), `forecast-lag` (`lag`, `F` and the plan date), `blocker` (stage keys). A blocker (an open question on an unfinished stage, or the
  last of its `wait`/`start`/`deployed`/`done`/`review` events is `wait`) is the `blocker` flag (the ⛔ mark in the "Stages" column), not a
  colour; a buffer ≥ 2 or an overdue stage (an unfinished stage with `baseEnd < asOf`, kept in `overdueStages`) does not change the colour.
- **Assignee names** (`assigneeNames`): the `people.name` of each `assignee`, in the same order; `assignees` keeps the keys. The page and
  the CLI show the names; the task cell is a link to `<base>/p/<plan>` (`PLAN_PUBLIC_URL`, otherwise `<PLAN_URL>/ui`; on the page — the
  relative address of the planner). `forecast` is the forecast date of an open task and the actual close date of a closed one.
- **Dynamics** (`dynamics`): readiness at `from − 1` → at `asOf` (by stages; by-effort per cents when they differ), `closedKeys` — stages
  done at `asOf` and not done at `from − 1`, `droppedKeys` — stages dropped in the period, `forecastChanged` with `forecastWas` /
  `forecastNow` (null — no data), `blockers` — `arose` (`wait` events, new questions) and `lifted` (answered/dropped questions,
  `start`/`deployed`/`done` after a `wait`), `changed` — anything changed.
- `daysToPlan` — working days from the day after `asOf` to the plan date (for the nearest deadlines).

The page shows it at `/task-report[?from=&to=&area=]` (see "Screens"); in the Mattermost plugin the product switcher has the item
"Task report" (the webapp registers it with `registerProductSwitcherMenuItem`, opening the planner's page at this route; without that
API — a main menu item). The page's form (presets this week / this month, dates, the area select, "Show") navigates to the address with
the state; a malformed filter in the address is dropped (`ui/route.mjs` `taskReportQueryOf`), the server falls back to the defaults; a
period longer than 366 days is dropped too (the page opens the default week instead of the API refusal).

## Dependencies between plans

A stage waits for a stage of another plan in the same base: `aiplan set hash/t2b --waits cold-storage/card`, `add … --waits a,<plan>/<key>`,
and the same address in `apply`/`export`. A short key means this plan (as before); `<plan>/<key>` of the own plan is a key as well. The older
addresses (plan name, stage key) and uuids work as everywhere.

- **Storage**: `waits.waits_uid` (the uid of the target stage in any plan); `waits.waits` is the derived address `<plan>/<key>`, and `rename`/`rekey`
  of the target rewrite it. In the structure (`export --structure`, sync, `publish`, draft) — `waits` as an address and `waits_uid { "<plan>/<key>": uid }`;
  an unavailable target — only its uid in `waits_unavailable: [uid]` (the address does not leave). An input without a uid goes by address; with a
  uid, the key beats the uid if the address leads to another live stage (a manual edit), the uid wins when the address leads nowhere.
- **Dates**: as with a target in the own plan: after the end of the target stage (its current dates, by its assignee's calendar); a parked
  target makes the dependent one parked along the chain ("≈ N" — with the length of the target's chain); a dropped target (`drop` in its plan)
  sets no dates — a `check` warning. Slack and the critical path are counted up to the plan's own milestone, cross-plan targets are not in them.
  Baseline without a snapshot (no `rebaseline` yet) — with the target's current dates. The calculation is the plan network `crossNet`: lazy per
  stage (the target plan may itself wait for stages of the source plan without a stage cycle), cached per base generation (as with views: any
  write to any plan, the calendar or people resets it); without cross-plan targets a plan is counted as before.
- **Available** — it sets dates and is shown with a link — only if the target's plan is visible to every reader of the source plan: a shared
  source — the target is in a shared plan; a private source — in a shared plan or in a private plan of the same owner. The rule is by plans, not
  by reader: a plan's dates are the same for everyone and do not reveal the dates of someone else's private plan. **Unavailable** (the target's
  plan became private, a mirror lost access or was removed, the plan was published from this base, the stage was deleted, the target is not in
  this base — a mirror or `publish` came before the target plan): the link is kept by uid and sets no dates; in views —
  `waitsUnavailable: [{ key, why }]`: a reader who can see the target's plan gets the key and the reason, otherwise `{ key: null }` (the name and
  title of a private plan go neither into the view, nor into `export`, nor into `check`). When the target appears in the base (mirror,
  `publish`), the link comes alive by uid.
- **Write** (`add`, `set`, `apply`, draft → `apply`): a new target must be a live stage, visible to the actor, available to the plan's readers,
  not dropped; otherwise `invalid` ("waits for a nonexistent" — also for an invisible one, with a hint: the target must be in the same base, a
  local plan reaches a server plan through a mirror). A link that already exists stays without checks; `set --waits` keeps an unavailable one (it
  cannot list it), it is removed by `apply` without its uid in `waits_unavailable`. Transfer (`import`, `publish`, draft, mirror) goes by uid as
  is.
- **Cycles** are checked across all plans of the base: a cycle through plans is `conflict` "dependency cycle across plans: a → b → a" (a stage of
  a plan invisible to the actor is shown without an address).
- **Views:** a stage's `waits` carries cross-plan addresses; the Gantt view's `external` carries the targets from other plans (title, status,
  dates), drawn as ghost bars in the track "Inputs from other plans" with a link to the stage in its plan and highlighting on hover; a target
  stage's `outs` lists dependent stages of other plans visible to the reader (without drafts; `unavailable` — the link is unavailable). Panel:
  inputs and outputs show `<plan>/<key>` with a plan mark, an unavailable input has no link. "All plans" draws the targets on the canvas as
  arrows, ghosts only for plans outside it. `slip`, "Hanging", people's load and the report count only the plan's own stages.
- **Rollout: the code before the first cross-plan link.** A core before this version reads `<plan>/<key>` as a key of its own plan: `check`
  writes "waits for a nonexistent", and the date calculation of such a plan fails. An old `hanging` counts all open plans at once, so one
  cross-plan link breaks it entirely (for all plans), and a session hook that reads a failed `hanging --plain` silently shows nothing. So first
  update every client (all sessions) and `serve`, and only then create the first link in a shared base; the server goes before the clients (an
  old server rejects REST bodies with `<plan>/<key>` and `waits_unavailable` with 400).
- **Address in the base** (`waits.waits`, derived): a live target is `<plan>/<key>`; a deleted one is `<plan>/<uid>` (its key is the uid: a new
  target under the same key is a different link, both are distinguishable, the view shows the deleted one under its last key); a target not in
  the base keeps the address from the transfer, and an unavailable one from a transfer without an address is `~/<uid>` (a plan name does not
  start with `~`). When the target appears (mirror, `publish`), the address becomes derived.
- **A cycle that is already in the base** (mirrors, a transfer that bypassed the check) gives a `check` warning; the edge that closes it sets no
  dates. A transfer (`import`, `publish`) also catches a cycle through links to stages that are not in the base yet (by the uid the stage will
  get). A target in a draft (`~`) is refused on write.

## Cards

A **card** is an entity of its own in a plan; for now it is a mirror of a Kaiten card (boards come later). A stage is linked to at most one
card, and a card carries stages of several programs: its view shows a summary over them. Kaiten is read and written **with the person's own
key**: the `aiplan` service has no Kaiten key and will not have one. It takes ready snapshots in the request body and through a webhook, and the
back link in Kaiten is set by whoever makes the link (the CLI, `kaiten.mjs`). The core does not go to the network: it takes a snapshot, creates
the card by `(source, ext_id)` and writes a snapshot only when its fields change. The key is env only: its value never appears in argv, output or
an error text.

- **`aiplan add … --card <id|Kaiten link>`**: a stage created from a card; the card is read before the stage is written (a Kaiten refusal — the
  stage is not created);
- **`aiplan card link <plan>/<key> <id|link> [--move] --why "…"`**: link (a stage that already has another card is refused; `--move` moves it
  with two journal writes); **`aiplan card unlink <plan>/<key> --why "…"`**: unlink (a new journal write, earlier rows do not change);
- **`aiplan card <C-n|id|Kaiten link> [--json]`**: the card: snapshot, stages (across the plans visible to the reader) and the summary —
  `planned` / `in progress` / `waits` / `done`; **`aiplan cards [--open] [--plan P] [--json]`**: cards with a live link (without `--plan` —
  both storage places, as in "Hanging").
- Rights are those of a stage edit: the holder (the account of the stage's assignee) or the plan owner; the chat bridge — no. `show` of a stage
  has the field `card`. Writing a snapshot and the outcome of the back link (`snap`/`backlink` below) is a wider right: anyone who can see a plan
  with a stage of this card (one ever linked — otherwise nobody could report the removal of the last link).
- **Back link in Kaiten (done by the CLI):** a card with live links has one external link to the plan (`…/c/C-n`, description "plan: stages",
  base address — `PLAN_PUBLIC_URL`): it is set on the first link and removed on the last `unlink`/when all stages leave; with `--move` — removed
  from the old card and set on the new one. For a server plan the service **decides** and puts the action into the link/unlink answer
  (`backlink`/`backlinkFrom`: `{action:"put",card,ext_id,url}` / `{action:"remove",card,ext_id,link_id}`); the CLI performs it with ITS OWN key and
  reports the outcome with `POST /api/cards/<C-n>/backlink`; in a local base the CLI does the same directly. A Kaiten refusal: the plan link stays,
  `card_links` gets `failed` with the text (without the key), the card says "link in Kaiten not set: …", the CLI prints a warning to stderr (the
  plan write is not undone); retry — `aiplan cards refresh` (the service gives the list of `failed` ones with their actions, the CLI performs
  them; both directions: set and remove). A refusal to remove (`failed` with an id) means the link lives in Kaiten: when the link comes back,
  the journal appends `set` without a new POST (otherwise the card would stay "not set" forever, and retry would chew a noop). The decision is
  the state machine `core.cardBacklinkAction` over the journal (for the server — atomically with the link write); in a local base the
  operations on one card are serialized in the process (a promise chain per uid), so two simultaneous `link` calls make exactly one POST;
- **Re-reading (no service timer):** `aiplan cards refresh [--limit N]` (default 50 per call) takes linked cards whose snapshot is not `done` or
  is younger than a week, oldest first; a snapshot is appended only when fields change (`via=poll`); failed back links are retried there too.
  For server plans the candidates and retry actions come from `POST /api/cards/refresh` (only cards of plans visible to the account), the CLI
  reads Kaiten with its own key and sends the snapshots with `POST /api/cards/<C-n>/snap`; in a local base — the same core functions directly.
  Without a key (`PLAN_KAITEN_TOKEN`/`KAITEN_TOKEN`) — a refusal before any request. There is no timer in `serve --shared`: the service does
  not go to another network; a fresh mirror comes from the webhook or `cards refresh`;
- **"Hanging":** a mismatch between a card and its stages gives rows of `kind card` with the address `C-n`: "done in Kaiten, a stage is open"
  (snapshot `done`, a stage open) and "stages done, the card is not closed in Kaiten (N working days)" (all linked stages done/drop for more
  than two working days, the card not `done`). `aiplan hanging --kind card`; in `--plain` — the line "`C-n⇥card⇥day⇥title`". Stages of
  someone else's private plans give no mismatches (visibility as in `card`);
- **Env:** `PLAN_KAITEN_TOKEN` (or the equivalent `KAITEN_TOKEN`) is the Kaiten key of the person running the CLI: the service has none
  (`serve --shared` does not use it and does not go to the network); `PLAN_KAITEN_URL` is the API address for the CLI (no default: without it
  the card commands refuse with a hint, `https://<your-space>.kaiten.ru/api/latest`; in tests — a stub on 127.0.0.1); `PLAN_PUBLIC_URL` is the
  plan's address for the back link (default — `PLAN_URL`); `PLAN_KAITEN_HOOK_SECRET` is the Kaiten webhook secret (a string of 32 characters or
  more; not set — the webhook answers 404 and writes nothing). Of the card environment the service keeps only the webhook secret. The request
  address comes only from env: only the id is taken from a link.
- **REST:** `POST /api/plans/<plan>/items/<stage>/card` `{ snap, why, move? }` (the snapshot in the body, fields as from `fetchCard`, `ext_id` —
  digits; the answer carries `backlink`/`backlinkFrom` with the action for the performer) · `DELETE …/card` `{ why }` (the answer carries the
  same action) · `POST /api/cards/refresh` `{ limit? }` — re-read candidates and `failed` ones with actions · `POST /api/cards/<C-n>/snap`
  `{ snap }` — report of a re-read snapshot (`via=poll`, written on change) · `POST /api/cards/<C-n>/backlink` `{ state: set|failed|removed,
  link_id?, error? }` — report of the back link outcome (without the key: `error` holds the text) · `GET /api/cards?open=1&plan=…` ·
  `GET /api/cards/<C-n|Kaiten id|uid>` (the CLI folds a Kaiten link into an id).
- **Kaiten webhook:** `POST /api/hooks/kaiten/<secret>` — the card in the body (as the API answer: at the top level, under `data` or `card`);
  it updates only cards that are already linked (`via=hook`, on field changes); the secret in the path is compared in constant time — wrong or
  not set → 404 without a write, right → always 200 (even on a malformed body, so that Kaiten does not retry). There are no rights: a body with
  the secret is enough, and the answer reveals nothing. The route goes **around** the gateway (no account): it is reachable from outside only
  if the deployment exposes it on a separate path; nothing in `aiplan` is configured for this.
- **Data:** `cards` (address `C-n`, one row per Kaiten card), `card_snaps` (snapshots — only on change, the current one is the last),
  `item_cards` (a stage's links — an append-only journal, the current one is the stage's last write), `card_links` (the back link in Kaiten — a
  journal of outcomes `set` (link id) / `failed` (error text) / `removed`; the live one is the last write that is not `removed` and has an id).
  Transfer (`export` / `import` / `publish`), mirror and `sync` carry the link writes by the write's uid, and cards by `(source, ext_id)`: one
  card is one row in any base, and the address `C-n` is kept.

## Screens

There is one page for all screens: `renderPage` glues `ui/*.js` together, and `drawView` (`ui/frame.js`) picks the screen by the `kind` of the
core view — `hanging`, `done`, `feed`, `questions`, `pilots`, `redirect`, `boards`/`board` (tagged on the page), otherwise Gantt. Where it opens:

- **Shared service** — a tab of the host app: an iframe with the page `<service>/ui/<route>` (the host bridge — [embedding.md](embedding.md)).
  The `/ui/*` shell does not touch the base: route → view address and title comes from the table `ui/route.mjs` (`shellRoute`, the server calls
  it too); the page fetches the view with `GET /api/…` and a Bearer token that the tab sends (`tool-token-request` → `tool-token`); outside a
  frame there is no token, and so no data. Moving between screens is soft, and the tab's address follows the page ("Identity and addresses" →
  "The host tab's address follows the page").
- **Local `serve`** — the same routes from the root (`/`, `/p/<plan>`, `/all`, …); the view comes inside the page, then it polls its own
  `/api/…`. `/p/<plan>` of a server plan from the names directory is a 302 to `<PLAN_URL>/ui/p/<plan>`.
- **`build` file** — the Gantt of one plan (`planView` with `standalone`): without the section rail, polling and writes.

| Screen | Route (after `<service>/ui`; in local `serve` — from the root) | Core view · view request |
| ---- | ---- | ---- |
| [For me](#for-me) | `/` | `meView` · `GET /api/for-me` |
| [Hanging](#hanging) | `/hanging` | `hangingView` · `GET /api/hanging` |
| [Plan Gantt](#plan-gantt) | `/p/<plan>[?who&show&hide][#<key>]` | `planView` · `GET /api/plans/<plan>` (locally `/api/p/<plan>`) |
| [All plans](#all-plans-and-selected-ones) | `/all[?who&show&zoom&collapse]` | `allView` · `GET /api/all` |
| [Selected plans](#all-plans-and-selected-ones) | `/all?plans=a,b,c` (up to 50 names) | `allView` · `GET /api/all?plans=…` |
| [Area screen](#all-plans-and-selected-ones) | `/all?area=<name>` | `allView` · `GET /api/all?area=…` |
| [Done](#done-for-a-period) | `/done[?since&plan&who&via]` | `doneView` · `GET /api/done[?since=D]` |
| [Task report](#task-report-screen) | `/task-report[?from&to&area]` | `taskReportView` · `GET /api/task-report[?from&to&area]` |
| [Feed](#feed) | `/feed[?plan&who&via&ev&kind&before]` | `feedView` · `GET /api/feed?…` (`who` → `actor`) |
| [Questions](#questions-screen) | `/questions[?plan&state&who&to&mine][#q-<plan>-<n>]` | `questionsView` · `GET /api/questions?…&state=all` |
| [Pilots](#pilots-screen) | `/pilots[?plan&state][#p-<plan>-<n>]` | `pilotsView` · `GET /api/pilots?…&state=all` |
| [Permalink](#permalink-route) | `/s/<uuid>` | `permalink` · `GET /api/link/<uuid>` (view `redirect`) |
| [Boards](#boards-screen) | `/boards` | `boardList` · `GET /api/boards` |
| [Board](#boards-screen) | `/b/<space…>/<key>[?q&assignee&label&overdue]` | `boardView` · `GET /api/boards/view?board=…` |

The stage panel is not a screen but a part of the Gantt ("[Stage panel](#stage-panel)"). A route that is not in the table gives 404 "no such
page"; a malformed plan name or more than 50 plans in `plans` is refused by `shellRoute`. Filters in a wrong format do not get into the view
request (`feedQueryOf`, `questionsQueryOf`, `pilotsQueryOf`: the shell does not touch the base and gives no error answer); the check on the
merits (the plan exists, is visible) is done by the core.

### Frame

The frame is laid out like VS Code, from left to right (`page`, `ui/frame.js`):

1. **Section rail** (44 px) — section icons with counters. A click opens the section in the panel, a second click on the same one folds it.
2. **Section panel** — 260 px, the handle on the right edge drags it within 200–420 (`tools.plan.secW`); the section — `tools.plan.sec` (default
   "Plans"), whether it is open — `tools.plan.secOpen` (default: open on a window of 1200 px or more).
3. **Work area** — the screen.
4. **Stage panel** — on the right, on the Gantt and "All plans".

**Rail sections** (`RAIL`; a new section is a line there). "Plans", "People", "Areas" and "Views" have no screen of their own: they are
navigation:

- **Hanging** — "For me" → `/`, "Everything hanging" → `/hanging`; on "Hanging" itself — its groups as anchors `#k-<kind>`, on the other screens — the plans
  where something hangs, → `/p/<plan>`. The counter on the icon is "waits for a decision", and without it — everything hanging.
- **Plans** — search by title and id; "All plans" → `/all`; groups: mine · shared · parked · drafts without a visible plan · mirrors · closed
  (a draft is a line under its plan). Folded groups — `tools.plan.grp`, closed ones folded by default; during a search everything is unfolded.
  An open plan has a checkmark: checked ones → "Show together (N)" → `/all?plans=…`, × clears the checks. A plan has the mark "no context: N"
  (`aiplan check`) and "hanging" counters. There are no plan tabs.
- **People** — only if the base has people: a person (their agents under them) → `/all?who=<key>`, a second click removes the filter; the
  numbers "in progress · waits for a decision · stale" (in progress with no events for 5+ working days) across all open plans.
- **Areas** — open plans without drafts by `plans.area`, plans without an area — "other", last; set by the plan owner (`aiplan area`). A
  named area's heading opens the area screen `/all?area=<name>` (all its plans in one Gantt; highlighted there); "other" has no screen.
- **Views** — saved views (`tools.plan.views`): "＋ save the current view" takes the address with its filters, the name — the screen title and
  the labels of the Gantt filters; ✎ edits the name in place (Enter or leaving the field — save, Esc — cancel), × deletes.
- **Questions** — "All questions" → `/questions`, "To me" → `/questions?mine=1`, plans with open questions → `/questions?plan=<plan>`. The
  counter — open questions.
- **Pilots** — "All pilots" → `/pilots`, "Closed" → `/pilots?state=closed`, plans with open pilots → `/pilots?plan=<plan>`. The counter — open
  pilots.
- **Feed** — "Whole feed" → `/feed` and "via" selections: people · agents · from the page · from cli · before the move → `/feed?via=…`.
- **Done** — for a week · 2 weeks · a month → `/done?since=<day>`.

**Common to the screens:**

- **Browser storage** — localStorage of the host page's origin, keys `tools.plan.*` (`LS`, `ui/frame.js`): `sec`, `secOpen`, `secW`, `grp`,
  `views`, `links`, `loadPin`, `loadH`, `panelWidth`. Keys from before the rename (`plan.*`) are moved on the first read; when the storage is
  unavailable (sandbox, file) — default values.
- **Filters live in the address**: a link and a saved view open with them, unknown ones are dropped. The Gantt and "Done" filter on the page
  and rewrite the address (`replaceState`); "Feed", "Questions" and "Pilots" filter on the server: a filter change is a move to the new address.
- **Live update** — the view is polled every 10 s (`?poll=<ms>`, at least 300 — for regression); the same answer — no redraw, selected text —
  until the next poll. A redraw does not reset the open panel, scroll and focus (`data-keep`), hover, filters and an open menu. When the view is
  not given (missing, no access, a failure) on a screen not yet drawn — the stub "The page did not open … (HTTP N)"; on a drawn one — the
  previous view stays and a note at the page says that it could not be refreshed (with the HTTP code), the read repeats shortly (1.5 s, then
  doubling up to 10 s) until it succeeds.
- **An author on every write**: in the stage panel's journal, in "Feed", "Done", "Questions" and "Pilots" — who wrote it and through what; an
  agent — "agent X · for Y"; "before the move" (grey) — only `via=legacy` or no `via`, a local write without an account — "base owner".
- **"Hanging" counters:** yellow — only "waits for a decision", the rest as a neutral number with a breakdown in the tooltip; red — only
  violations.
- **Esc** closes first an open menu, then the full-page stage panel (back to docked), then the panel itself.
- **Rights.** What can be read is what is visible to the account (`visible`, `authz.mjs`: a private plan — only to its owner); someone else's
  private plan and a nonexistent one are the same "no". **From the page are written:** questions ("Questions" below), board cards and columns ("Boards"), event fixes
  and events of one's own stage (the stage panel); everything else goes through the CLI and REST. A write is `PLAN_WRITE` (`renderPage`): a JSON
  `POST` to the same REST path as the service's (`…/questions/Q-<n>/answer|drop|redirect|reopen`, `/api/kcards…`, `/api/boards/col`, `…/items/<key>/events`,
  `…/events/<uid>/fix`); in the shell — with the Bearer token through the gateway (the identity is the gateway's
  `x-acting-*`, `via ui`); in local `serve` — with the process token in the header `x-plan-write` (the token is in the page), and the server
  also checks `Origin`, `Host` (`127.0.0.1`/`localhost`/`[::1]` of this port — on any request: DNS rebinding, a foreign name — 421) and
  `content-type: application/json`: a form and a foreign page cannot write; local `serve` takes no other writes than
  `POST …/questions/Q-<n>/answer|drop|redirect|reopen`, `POST /api/kcards`, `POST /api/kcards/K-<n>/set|move|comment`, `POST /api/boards/col` (board columns) and
  `POST /api/plans/<plan>/items/<key>/events` and `POST /api/plans/<plan>/items/<key>/events/<uid>/fix` (an event fix, the same body as the
  REST route); `serve --host` on a non-loopback
  address — no writes from the page. The `build` file — no writes.

### For me

`/` — the first screen: what is "mine". The view `meView` (`GET /api/for-me`, no parameters), three blocks from top to bottom:

- **Waits for my decision** — open questions addressed to me (and to "the plan owner" in my plans), oldest on top: the same card and answer
  forms as in the "Questions" window (`qCards`, `ui/lists.js`), the same write path (no write route of its own).
- **My stages** — `hanging --mine` plus my stages in progress, by group: in progress (with "waits for something external" and "waits for
  another's decision") · stale · deployed, not closed · late. Pilot, goal and card rows stay in "Hanging"; a stage whose open questions are all
  in the first block is not repeated. A plain click on a stage opens the stage panel right here.
- **My questions without an answer** — open questions I (or my agent) asked of others → the "Questions" window at the card.

"Hanging for everyone" → `/hanging`. Without an account (local `serve` without `PLAN_ACTOR`) nothing is "mine": a note and the link; nothing
waits — one line saying so.

### Hanging

`/hanging` — everything hanging, for everyone. The view `hangingView` (`GET /api/hanging` without parameters): everything hanging across the open
visible plans; there is no selection by the session's agent as in the CLI. Groups (`HANG_KINDS`) from top to bottom: waits for a decision ·
pilots · waits for something external · deployed, not closed · stale (in progress, no events for 5+ working days) · late (the end by the
baseline or the "remaining" date has passed, and there are no writes on the stage after it; "slicing" — below).

- **A stage row:** `<plan>/<key>` → the Gantt at the stage (`/p/<plan>#<key>`), ⧉ id and 🔗 link; title, why, "waits for: <addressee>" and
  questions as links into the "Questions" window, "remaining", description (cut at 220), "since dd.mm" and the forecast end or "parked".
- **A question without a stage** — a row of its own: id → the "Questions" window at its card, "plan question" on the right.
- **A pilot** — a pilot row: id → the "Pilots" window at its card, stage → Gantt, where, coverage, criterion, "remaining", the next check
  (overdue — red, none — "waits for a decision").
- **"who"** — a column on every row: the stage assignee (`who` of the row) by name from the view's `people`, otherwise the key; "—" without one
  (a question without a stage, a goal, a card).

The only filter is "who" (`?who=<key>`): one assignee's rows, the select offers only the assignees present in the rows. The page filters what it
already has — the view address stays `/api/hanging`; a malformed key (`hangingWhoOf` in `route.mjs`) or one not among the rows is dropped from the
address. No writes; empty — "nothing is hanging".

### Plan Gantt

`/p/<plan>[?who=&show=&hide=&zoom=][#<key>]`. The view `planView`: the plan's Gantt (`ganttView`) plus close, area, the plan index for the section
rail, and people's load across all plans (`loadAll`). `#<key>` opens the stage panel and scrolls to the stage; the open stage is written into
the `#` of the address.

- **Header** — one line: title, plan id, "closed dd.mm", "parked · ≈ N working days", the target against the baseline ("target dd.mm (+N
  working days)", a shift in red), "▸ about the plan" — the plan's description and the reason for closing (markdown, with diagrams), parked,
  target and summary (no description — the button is red, "aiplan about"); "?" — legend and hints; "⋯" — ⧉ link to the page, ⧉ summary
  (markdown: stages by track with status, deadline and what they wait for), the program's area (a named one is a link to the area screen).
- **Program state** — in "about the plan", under the milestone line (a plan page only; the "All plans" summary has none), from the same plan
  view, read only; each block only when it is not empty, at most 8 rows plus "and more: N": the critical path to the milestone (open stages
  in date order, status mark, end date), in progress now (started stages with "remaining": the text, "by dd.mm", overdue in red), open pilots
  by the next check (a link to the Pilots screen, state badge), open questions (a link to the Questions screen, whom they wait for, the stage),
  and "incidental" — not started stages off the critical path, folded with a count. A stage link opens the stage in the panel.
- **Controls** — one line: "who" (`?who=`), "show" — all · waits for a decision · in progress · this week (`?show=owner|active|week`),
  "tracks" — checkboxes (`?hide=<track,…>`), "scale" — days · weeks · months (`?zoom=day|week|month`: 32 · 12 · 4 px per day; day is the
  default and is not written into the address unless chosen; an unknown value is dropped; the last choice is kept in the browser,
  `tools.plan.zoom`, the address wins over it), on the right — the links icon. When nothing matches the filter — "reset".
- **Zoom** — at weeks the header shows month names and the date of each Monday, at months — month names (the year on the first month and on
  January) and Monday ticks, without off-day shading, lines at month starts; the load cells lose their numbers (the tooltip keeps them) and
  "off"; a bar is at least 4 px wide, the marks after it start past its end. Switching keeps the same middle date in view.
- **Canvas** — one scroll area: dates stick to the top, labels to the left. A stage row (a 320 px column; with the panel open — 240): status
  icon, key and title up to two lines (no description — a dotted line under the title), badges under it — pilot (an overdue check — red) and
  coverage, unplanned, parked, started before an input, waits for a decision or for something external; assignee, effort. The bar — a fill by
  status; baseline, outline, ✓, ◆, links — see the decisions below; "today" — a yellow dashed line. Hover — a tooltip (dates and status,
  effort: forecast, for a closed one — actual, the difference from the estimate in parentheses; what it waits for, baseline, slack, parked,
  unplanned, "after", "remaining", agent, open pilots, description, effect) and highlighting of the chain. A click on a row or a bar opens the
  stage panel. The track "Inputs from other plans" — ghost bars of other plans' stages this one waits for ("Dependencies between plans"); a
  click — the Gantt of that plan at the stage.
- **People's load** — a person's open stages on each of their working days: a cell "this plan / total" (total — across all plans), color by
  "total" (1 · 2 · 3+: overload is a property of the person, not of the plan), a personal day off — "off"; a click on a name — the "who"
  filter. At the bottom of the canvas or pinned as a panel under it (the pin icon, `tools.plan.loadPin`; the height is dragged by the top edge,
  80–600, `tools.plan.loadH`); horizontal scroll is shared with the Gantt. Dates are not aligned to the load.
- **A parked plan** — a canvas without a date axis: numbers of working days of the chain from the start, stages along the chain of estimates,
  without "today" and the load. A parked stage in a live plan — without a bar, the label "parked · ≈ N working days" at "today".

Structure and "remaining" go through the CLI and REST; events of one's own stage and event fixes — also from the stage panel.

### All plans and selected ones

`/all` — all open visible plans in one Gantt (drafts and published copies are not included), `/all?plans=a,b,c` — a set in the order of the
address ("Show together" in the "Plans" section); `allView` silently drops invisible and nonexistent names of the set. `/all?area=<name>` —
the area screen: only the open visible plans with `plans.area` = `<name>` (the same area rule as `aiplan area`: one line, up to 64
characters, trimmed; otherwise 400), the view carries `area` and the title `Area: <name>`, no `subset` (no ↑↓ ordering, no "Show together"
highlight); an unknown area is an empty Gantt, as a set with no visible names; `plans=` with `area=` is the set limited to the area; the load
is over the area's plans (`GET /api/load-all?area=<name>`). The same `renderGantt`, with these differences:

- a plan is a group: its heading — the title, and under it the key and the plan's dates compactly, "web · 09.12 – 25.12 · +1 wd" (first
  start – last end, the slip against the baseline in working days, a later one in red; counted over all the plan's stages — "who" and "show"
  choose the rows, not the plan's dates), ↗ — its Gantt, "waits N", "N st. · %"; a click on the heading folds
  the plan, "plans only" in the controls folds every plan, "expand all" unfolds them. The folded plans are in the address — `?collapse=*`
  (every plan) or `?collapse=a,b` (these), like the other filters: without a history entry, a link and "Views" open in the same mode; malformed
  names and plans not on the canvas are dropped from it. In a set ↑ ↓ move a plan and replace the address (without a history entry; a set with
  its order is saved in "Views" and goes out as a link);
- a plan's bar — from its first start to its last end, the fill — the share done; a folded plan also shows its baseline as a shadow (the
  earliest baseline start – the latest baseline end of its stages), the milestone as a diamond at its forecast end (red when it is later than
  its baseline) and the slip "+N wd" after the bar (the canvas is widened so that it is not cut off at the right edge); links between plans,
  when at least one of the two is folded, are arrows from the end of the input stage to the start of the stage that waits for it: a folded
  side on its plan's row (leaving under the bar, past the "+N wd" label), an expanded side on the stage's own row. Hover over a plan's bar — a tooltip like a stage's: title and key, planned (baseline) dates (no stage baselines — up to the
  milestone's baseline end), forecast dates (actual — for a started start and a closed plan), the slip in working days (of the milestone against its
  baseline; without a milestone, or for a milestone added after the baseline — of the last end against the latest baseline end; no baseline
  at all — no slip; a weekend edge is no shift: a Sunday against a Saturday is 0, a Monday against a Saturday is +1), the milestone with its date, stages and % done, how many wait for a decision;
- stages have the id `<plan>/<key>`, there is no critical path; cross-plan targets on the canvas are arrows, ghosts only for plans outside the
  canvas;
- "who", "show" and "scale" — as in a plan (`?who=` — from the "People" section), no "tracks"; instead of "about the plan" — "summary";
- the load — over the set, a cell is one number; the stage panel has a line "plan" with a link to its Gantt, the `#` of the address is not
  written (`/all#<plan>/<key>` opens the stage on load).

### Done for a period

`/done[?since=D][&plan=&who=&via=]`. The view `doneView`: milestones (stages closed `done` from `since` to today; effect and MR, if any) and
log entries of the visible plans without drafts; without `since` the server sets the start of the period — two weeks (`defaultSince`, by its
clock and the plan time zone).

- Period — chips week · 2 weeks · month (a move with a new `since`, the other parameters are kept); "⧉ report" — a markdown table of the
  period with its filters (date, id, what, effect, MR), for work reports.
- Filters plan · who · via — in the address, selection on the page; "who" is a person (not an agent): the assignee, the author of the write or
  their agent; "via" — as in "Feed".
- By plans (newest on top), inside — milestones, then stages with log entries; log entries are folded under their stage or plan ("+N log
  entries", an unfolded one survives an update), the checkbox "log entries expanded" unfolds everything. Plan → its Gantt, `<plan>/<key>` →
  the stage.

### Task report screen

`/task-report[?from=&to=&area=]` — the task report of the visible plans for a period (default — this week): the view
`taskReportView` (`GET /api/task-report?…`). The address is the state: a link opens the same report, F5 keeps it, Back returns to
the previous one; a malformed filter is dropped. Read only, for anyone who can see the plans.

- **The form**: the period preset links "This week" (Mon–Sun of today) and "This month" (the calendar month of today; both keep the
  area), the date inputs "From" / "To", the area select (all areas + the view's `areas`) and the "Show" button which navigates to
  `/task-report?from=&to=&area=`. Without a period — the current week.
- **Above the table**: `Done: S (on time a · +1 d b · later c) · In progress: M (to plan d · ≤1 d e · >1 d f) · no forecast k`; `Attention: …` —
  the reasons `late by N d`, `forecast +N d`, `blocker`, and the nearest plan dates (≤ 7 working days); nothing — `No risks`. An empty
  result — `No tasks for this period`.
- **The table**: `Status | Forecast | Task | Readiness | Plan | Forecast date | Assignee | Stages | Dynamics for the period`; the two
  indicators come first and are an emoji only (`🟢`/`🟡`/`🔴`/`⚪`, the same colour scale for both): `status` is filled for a closed task and
  empty for an open one, `forecastIndicator` is filled for an open task and empty for a closed one; `⚪` — no data. The task cell is the
  plan title and its name as a link to the plan's Gantt (`/p/<plan>`); readiness `43 % (3/7 stages) · 33 % (5/15 d.)` (or "no effort
  data"); plan and forecast date `DD.MM` of the snapshot's year or `DD.MM.YYYY` (the forecast date is the forecast of an open task and the
  actual close date of a closed one); assignees as the names from the people directory (comma-separated); stages
  `3 done · 0 in progress · 4 waiting` (or "no stages") with `⛔` in front when there is an open blocker; dynamics as a `; `-separated list
  of what changed ("no changes"); a closed stage list reads `closed 3 stages: a, b, c` (over five — the count and the first three with `…`).
  Sorted by the view: 🔴 → 🟡 → ⚪ → 🟢 (the worst of the two indicators), inside by the plan date, closed tasks at the end.

### Feed

`/feed[?plan=&who=&via=&ev=&kind=&before=]`. The view `feedView`: events, log entries, explicit `park`/`unpark`, question writes, "remaining"
and pilots of the visible plans (drafts are not included, not even for their owner: they are "what if", not facts) by write time, newest on
top, by days in the plan time zone, in pages of 50. There are no notifications.

- Filters — in the address, selection on the server (a change is a move, "reset" clears all at once): plan; author — only those who have
  writes (a person, their agents under them; writes without an account — "base owner", `~base`); via — people · agents · from the page · from
  cli · before the move; kind — events · log entries · parked/back · questions · remaining · pilots; event. Pages — "older →"
  (`before=<next>`) and "← to newest".
- A row: the write time (the tooltip — in the plan time zone; a backdated write — "for dd.mm"), author · via, `<plan>/<key>` → the Gantt at
  the stage (no stage — the plan), the event kind and text: "⏸ parked … — «why»" / "▶ brought back …"; "remaining" (or "removed"); a pilot —
  id → the "Pilots" window, where, check, continuation; otherwise the log entry id, text, "back in dates" (an implicit return), shift,
  ⚡ unplanned, cost, effect, MR.

### Questions screen

`/questions[?plan=&state=&who=&to=&mine=1][#q-<plan>-<n>]`. The view `questionsView`; the request is always `state=all`: the address's `state` is
the tab, the page picks it, and the counters are needed for both. Model and rights — "Questions" above and [`model.md`](model.md).

- **Tabs** "Open (N)" (`?state=open`, default) and "Answered and dropped (M)" (`?state=done`). A link to a question (`#q-<plan>-<n>`: "Hanging",
  the stage panel, `<plan>/Q-<n>` in a text, `/s/<uuid>`) opens its tab even if the address has a stale one. The card of the link is marked
  `.tgt` (outlined, not by `:target`: a card drawn after the page loaded gets no `:target`), brought into view and focused — on the first
  draw and on every step to another question (the `#` changes: `popstate` in the shell, `hashchange` in a page); a link to a question that
  is not in the list (another filter, a removed one) gets a line saying so and, with filters on, "show it".
- **Open** — grouped by addressee: "To me" first, "plan owner" second, people by name; inside — oldest on top, the group has "waiting longest —
  N days". Answered and dropped — newest on top.
- **Filters** — plan, addressee (`to`: a person or `owner`), "only to me" (`mine=1`); `who` (the asker) — only through the address; selection on
  the server.
- **Card:** id, plan → its Gantt, "hanging N days · since dd.mm" (or "asked"), "answered k of n" for a multi-part one, who asked, → addressee,
  "from review"; text (markdown through the same DOMPurify), options, recommendation, cost of waiting, stages → Gantt, redirects, previous
  answers, drops and reopens; a multi-part one — in blocks of parts (title, text, options with explanations, "I recommend", the part's answer).
- **Actions** — buttons by rights (the view's `can`: the plan is not a mirror and not closed, the state fits, `authorize`): answer — with an
  option button or one's own text (multi-part — choice and text per part, one "Answer" button; an answered part has "change"); an answered one
  has "change the answer" (the same input; the answer carries `prev`: if the question has changed since, 409, not a silent overwrite) and
  "reopen" (why); an open one has "redirect" (to whom, why) and "drop" (why is required); a dropped one has "reopen". The right: answer, change
  the answer, redirect — the addressee or the plan owner; drop and reopen — also the asker; a plan without an owner and a local base without an
  account — everyone. A server error — at the card.
- The card just worked on stays on its tab until a move; typed and unfolded content survives a poll update; after a write the screen updates
  at once. A write recorded from the page is said at the card at once ("recorded: …" — the option, one's text, the reason, the addressee),
  and the card has no answer controls until a view read after the write shows it (a second click cannot write twice); a poll asked before
  the write is dropped when it answers and the fresh read follows it at once. A page without writes (local `serve --host` on a non-loopback
  address) has the mark "answer — with the aiplan answer command".

### Pilots screen

`/pilots[?plan=&state=closed][#p-<plan>-<n>]`. The view `pilotsView`; the request is always `state=all`, the page picks the tab. Model —
"Pilots inside a stage" above.

- **Tabs** "Open" (`?state=open`, default; by the nearest check, without one — at the end; the header says how many are overdue) and "Closed"
  (`?state=closed`; newest outcome on top). A link to a pilot (`#p-<plan>-<n>`: "Hanging", the stage panel, "Feed", `/s/<uuid>`) opens its tab
  even if the address has a stale one. Filter — plan (`?plan=`, on the server).
- **Status — by icon and color**: one display state per pilot — going · today · overdue N days · waits for a decision · paused · accepted ·
  rolled back · extended → P-m · reopened → P-m (`pilotStatus`, `ui/frame.js`; days — in the plan time zone in the browser; a closed one — by
  outcome, reopened beats the outcome); the same icon on the card, in "Hanging", the stage panel and on the Gantt (the badge is the worst of
  the open ones: overdue > waits for a decision > today > paused > going), the same label in `aiplan pilots` and `aiplan hanging`; the legend
  — "?" in the window header.
- **Card:** id, plan → its Gantt, "since …", who created it, state; title, stage → the Gantt at the stage, where, coverage (a number and a
  bar), "wave k of n", thresholds — "thresholds k of n ✓", for each threshold the last value and ✓ / ✗ / "no number", the metric series — 8
  mini-bars (values in the tooltip), the next check (overdue — red by the browser clock, in the plan time zone; none — "waits for a
  decision"), criterion, predecessor, checks with authors, outcome with the reason and continuation; a move to the predecessor and the
  continuation — its tab and card without a new document.
- Writes from the page — the card's forms by the pilot's `can`: check, pause and continue, move, edit, accept / roll back / extend, reopen
  (`PLAN_WRITE`, as in the "Questions" window; without writes — the mark "with the aiplan … commands"). A pause shows "paused: <why>" instead
  of an overdue mark, edits — in the history, a reopened one — "reopened → P-m".

### Boards screen

`/boards` — the boards the reader sees (`boardList`); `/b/<space…>/<key>` — one board (`boardView`). The board address in the path is taken raw:
1…8 segments of `a-z 0-9 -`, up to 40 characters each (`boardAddr`, `ui/route.mjs`), otherwise 422; a board the reader cannot see — "the page did
not open" (404). The REST answers carry no `kind`: `boardsTag` (`ui/boards.js`) tags them for `drawView`. Entry — the "Boards" section of the rail.

- **Columns** with the card count, `n/WIP` with a WIP limit, red when over it; cards — title, `K-n`, assignee, due date (overdue — red, by the
  server's day), labels, comment count, ⛓ when linked to a stage. Filter bar — search (title, text, comments), assignee (incl. "me"), label,
  overdue; the filters are in the page address and the server filters (`boardQueryOf`).
- **Writes** (`PLAN_WRITE`, the space role "card-move"; without the right — "read only"): drag a card between and within columns, or Alt+←/→
  (the neighbouring column) and Alt+↑/↓ (up/down) on a focused card — `POST /api/kcards/K-n/move` with `{ col, after | before }`, the same
  place writes nothing; "+" at the foot of a column — `POST /api/kcards`; a click (or Enter) on a card opens the side panel: fields
  (`/set`, only the changed ones) and comments (`/comment`); Esc or ✕ closes it, the focus goes back to the card. A refusal — the server's text
  in an alert line. Local `serve` writes cards with its process token, like questions.
- **Column editing** (`PLAN_WRITE`, `view.can.board` — the space role "board"; not on an archived board): "⋯" in a column header opens its
  tools — rename and WIP limit (an inline field: Enter saves, Esc cancels; an empty WIP clears the limit), ← / → (move one place: `op: move`
  with `after` = the column before the new place, `null` — first), remove (the server refuses a column that holds cards, or the last column;
  its text shows in the alert line); "+ column" after the last column adds one (a title, an optional WIP limit). All of them are
  `POST /api/boards/col` `{ board, op: add | rename | move | wip | rm, col?, title?, after?, wip? }` — the same body (`colBody`) and the same
  dispatch to the core (`colWrite`, `shared.mjs`) as the shared service's route. Local `serve` accepts this route with the same write check as
  cards (its process token in `x-plan-write`, its own Origin and Host, JSON; otherwise 403); `GET /api/boards/col` is 404. The page does not
  decide rights: the flag only hides the controls, every write is checked by the core again.
- **Stage link** in the card panel: the field "stage (plan/key)" links the card to a plan stage (`/set` with `stage`; empty — `null`, unlinks (a link to a stage you cannot see shows an empty field and is not touched by Save; clear it with `kcard set K-n --stage -`);
  an unknown stage or a plan you cannot see — the server's refusal in the panel). The linked stage is shown as `<plan>/<key>`, a link to the
  stage on its plan page. `GET /api/kcards/K-n` gives `stage_ref` (`<plan>/<key>`) and `stage_title` only to a reader who can see that plan and
  only while the stage is not removed; otherwise just `stage` (an internal id) — the panel then says "linked to a plan stage" without naming it.
  `kcard show` prints `stage <plan>/<key>` the same way.

### Permalink route

`/s/<uuid>` — there is no screen, it is a move (`permalink`): a plan, a stage, a journal write → `/p/<plan>[#<key>]`; a question →
`/questions?state=…#q-<plan>-<n>`; a pilot and a write of its journal → `/pilots?state=…#p-<plan>-<n>`. How it is served (302, in the shell —
the view `redirect`), who can see it and where it comes from — "Identity and addresses" → "Permalink".

### Stage panel

In the "Questions" and "Pilots" windows a plain click on a stage link opens the same panel on the right without leaving the window: the plan's
view is `PLAN_READ(plan)` from the page (the shell — `GET /api/plans/<plan>` with the Bearer token, local `serve` — `GET /api/p/<plan>`, a
cache per plan of 10 s; in the `build` file — none, the link goes to the Gantt); links inside the panel change the stage in it; ✕ / Esc —
close; the middle button and a click with a modifier — the stage's address on the Gantt; a poll redraw of the window does not close the panel.

It opens with a click on a Gantt row or bar, with `#<key>` in the address, and with a move from the panel itself; the content is the same stage
of the Gantt view (`items[]`), there is no separate request (`fillPanel`, `ui/panel.js`). Writes from the panel: event fixes ("fix" in the
journal, [Event fixes](#event-fixes)) and events of one's own stage (below); everything else is read only.

- **Events of one's own stage** (since 2026-12-06): buttons under the stage's fields when the view gives `can.event` on the stage (in the plan view
  `items[].can.event`, in `GET /api/plans/<plan>/items/<key>` — `item.can.event`). The server computes it: the reader is the stage's assignee
  (`who` is the account's person) or the plan owner / co-owner (a plan without an owner — everyone), and `authorize` lets the stage event through (the
  space role has "event": not a reader); a closed plan, a mirror, a draft, a plan moved from this base and a parked plan — `false`; local
  `serve` without an account — `true` on every stage. The flag only narrows the page: the write itself keeps the rule of the CLI (whoever sees the
  plan and has "event" writes a stage event) and checks it again. Buttons by state: planned — "start"; in progress — "deployed" (and
  "resume work" = start while it waits for something external); not done — "done…" (a form: the effect, required, and one MR `repo!N`, optional —
  as `aiplan done --effect --mr`; not offered while a pilot is open) and, unless it already waits, "waiting…" (a required reason — `aiplan wait --why`).
  A done or dropped stage — no buttons. The write is `POST /api/plans/<plan>/items/<key>/events` with `via = ui`; while it is in flight the
  stage's buttons are disabled; a refusal is the server's text under the buttons (`role=alert`), what was typed stays; success refreshes the view.
  Local `serve` (loopback, the page's write token) takes the same route with a narrower body: `ev` ∈ start · deployed · done · wait, `why`,
  `effect`, `mr` — nothing else (no `at`, `days`, `cost`, `take`: 400).
  A parked stage keeps its buttons — the core takes its events, and a start is an implicit unpark — with a note above them: a stage parked itself —
  "start" brings it back into dates, as `unpark` does; a stage waiting for a parked one — "start" starts it anyway, the parked input stays parked.
  A stage of a parked plan has no buttons (`can.event` is `false`), a note says so instead: bring the plan back first (`aiplan unpark <plan>`).
  A repeated press after a lost response may write the event twice: the route has no idempotency key yet; check the journal before pressing again.

- **Place**: docked on the right, 340 px, the handle on the left edge drags it from 320 px to 70 % of the window, a double click — back to 340
  (`tools.plan.panelWidth`, clamped when the window resizes). At least 400 px must remain for the bars (the work area minus the label column),
  which starts at ≈1060 px: otherwise the section panel folds while the stage is open (only if that helps; the person's choice does not change),
  and if that is not enough — the stage is shown on top with a dimmed backdrop. Close — ✕, Esc or a click on the backdrop; ⛶ expands it to the
  whole page (CSS, not the Fullscreen API — inside a host iframe that one requires `allow=fullscreen`), Esc or ⛶ — back.
- **Header**, sticky: ✕, ⛶, title, id `<plan>/<key>`, ⧉ id, ⧉ link (the permanent `/s/<uuid>`), ⧉ markdown (a card: id, status, dates, MR,
  "remaining", description, effect, link), a status line with dates and the reason for waiting. A stage opened by removing a filter has a mark
  that the filter was removed.
- **Body:** description (markdown with diagrams; none — "no context"), then status, assignee, agent, plan (on "All plans"), forecast, parked
  (who, when, why parked or what it waits for), effort, baseline, slack, MR (links by the template `PLAN_MR_URL`; without it — plain `repo!N`),
  effect.
- **Blocks:** "Remaining" — the current one, "by", "holds", author, the history folded; "Questions" — rows → the "Questions" window at the card
  (the answer is there); "Pilots" — rows → the "Pilots" window at the card; "Card" — `C-n`, title, column and a state pill (queued · in
  progress · done) and the link "in Kaiten" — only to an https address `*.kaiten.ru`, the rest of the snapshot as text; a `C-n` badge on the
  Gantt row (tooltip — title and column; "done in Kaiten, stage open" — yellow); "Inputs" and "Outputs"; journal — events, log entries,
  parked and question writes by date with author and "via".
- **Inputs and outputs as lists**: "Inputs" — the stages it waits for (an unavailable cross-plan target — without a link), "Outputs" — the
  stages that wait for it (over the whole view, not by filter; from other plans — those visible to the reader); a row — a status dot (the
  waiting color or the track's), key (a stage of another plan — `<plan>/<key>`), title, dates and status; an erased key — grey, without a
  link. A row and a `<plan>/<key>` of a known plan in the description (a bare key, `code` and a foreign name stay text) are an ordinary link to
  the stage's address; a plain click opens that stage in the same panel (`pushState`, the browser's "back" — to the previous stage; inside the
  shell's frame — without a history entry), one hidden by a filter — removing the filter; hover highlights its chain on the canvas. A stage
  address is built only in `stageHref` (`ui/frame.js`).

### Gantt: decisions taken

- **All links are visible by default.** The switch "links: all / on hover" is an icon in the controls line above the chart, the choice is kept
  in the browser (`tools.plan.links`). The chain under the cursor and of the selected stage (a click pins it while the panel is open) is
  highlighted on top. Only a violation is always visible — "started before an input" (a red dashed line and a badge in the row): the stage has
  started, but its input is not deployed yet; a deployed input under observation is enough for a start.
- **A link is a vertical line without an arrowhead**, only downward: slightly left of the stage's start, from under the input's bar (with a gap
  — from a short tail after its end) to the middle of the stage's bar, and a short segment into its start from the left. A stage above its
  input (another track) — no line; the input shows by highlighting and in the tooltip.
- **An outline only for "waits"** (for a decision — yellow, for something external — light blue), offset from the bar; what it waits for — in
  the tooltip and the panel, not as a label on the canvas. Done — a checkmark inside the bar, the critical path — ◆ after it, the baseline — a
  shadow behind the bar.
- **No summary as cards**: "waits" is on the "Hanging" page and in row badges, the target against the baseline — in the header.
- **A not-started stage without `after` moves along with today**; a question (`review`/`wait`) does not start a stage. Effort is in working
  days, at least 1.
- **A stage description is markdown**: `marked` (GFM, a line break — `<br>`) → `DOMPurify` with an allow list of tags (no `style`, `iframe`,
  `form`, `img`, `on*` handlers; links — only http/https/mailto, in a new tab with `noopener noreferrer`), `repo!N` as a link over the text
  nodes after sanitizing, except in `a`/`code`/`pre`. A ` ```mermaid ` block is a diagram: `mermaid` is loaded once, only when such a block is
  open (`securityLevel: strict`, `%%{init}%%` does not change the theme, CSS and labels), the SVG goes through `DOMPurify` once more and into
  the block's shadow root; a parse error — the source and the error text. The libraries are in `ui/vendor/` (versions, licenses, sha256,
  updating — `ui/vendor/README.md`); `GET /ui/vendor/<file>` of both servers serves only the names from `VENDOR` (`core.mjs`), cached for a
  year; the `build` file inlines `marked` and `DOMPurify`, diagrams in it stay as source.
- **CSP of the pages**: the HTML answer of both servers is `script-src 'nonce-<per answer>'`, `default-src 'none'`, `frame-ancestors 'self'`,
  styles `'unsafe-inline'`; the `build` file carries the same policy in a `<meta>` (without `frame-ancestors`). Why and what it holds —
  [`model.md`](model.md), "Security"; an own `<script>` in the UI only with `PLAN_NONCE`, handlers as properties, not as string attributes.
- **Markdown wherever there is a lot of text**: the plan description and the reason for closing ("about the plan") use the same block
  `mdNode` as a stage (with diagrams). "Hanging" (why, description), "Done" (log entries, effect), "Feed" (write text, effect, park reason),
  the Gantt tooltip (description, waiting — cut at 160, effect), the stage panel (journal: why, effect, log entries; waiting and effect in the
  header) use the inline `mdInline`: `marked.parseInline` (bold, italic, `code`, links, strikethrough; heading, table, list, image — as text)
  → its own `DOMPurify`, narrower than the block one (only `em strong del s code a sub sup kbd`, no `class`); `repo!N`, Kaiten,
  `<plan>/<key>` — in the same pass outside `a`/`code`/`pre`. Cutting (220 in "Hanging", 160 in the tooltip) is by the text without markup: a
  link and `code` are whole or behind "…", the full text is in `title`. The `DOMPurify` result is cached by text; text without markup
  characters bypasses `marked`/`DOMPurify`.
- **Header and controls — one line each**, the legend and hints behind "?"; "waits for me" → "waits for a decision", dependencies are "after",
  not "waits".

## Known issues

- **uid collision when creating through publish** (not fixed): a copy of a plan moved to the server through `export` → `import --shared` takes
  along the uids of the journal writes; a later `publish` of the original creates the plan under another name, and the import silently replaces
  the matching uids with fresh ones — a repeat of such a `publish` after a broken connection will see "uid taken by another write". Workaround:
  do not move one plan by two paths.
