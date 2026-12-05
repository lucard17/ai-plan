# aiplan — working with tasks from an agent session

**What.** Plans of large work and their journal. **Two places**, and a plan lives in exactly one:
- **the shared service** — `serve --shared` behind a trusted gateway (`PLAN_URL` and `PLAN_TOKEN` in env or `~/.config/aiplan/env`; the
  CLI authenticates with the gateway token): the team's programs (`hash`, `owner` and so on), seen and written by everyone the gateway
  lets in;
- **the local base** — Postgres **outside git** (plans are not versioned): `--db` / `PLAN_DB=postgres://…` (a file path is refused: there is
  no SQLite engine) — personal plans, `--local` drafts, mirrors of server plans. Not set — there is no local place: the CLI works with the
  server, and commands of the local base refuse with "no local base: set PLAN_DB=postgres://…" (code 2).

The address belongs to the plan: a command goes where the plan lives (a name in both places is refused; the server did not answer and the
plan is on it — refused, with no fallback to the local base). The place of a write is printed: `recorded [local]: …` / `recorded [server]: …`.
- **Structure** is edited: tracks, stages (`dur` — working days, `-` for unplanned work — no estimate, the measure is the fact; `waits`,
  `after` — not before a date, `mr`, `who`), the milestone `milestone` (former name `goal`), the baseline.
  The structure is edited by **the plan owner** (`authz.mjs`); stage events and `log` — by anyone who can see the plan.
- **Journals are append-only** — the database forbids `UPDATE`/`DELETE` by triggers: stage events (`start`, `wait --why`, `mr`,
  `deployed`, `done --effect`, `shift ±N --why`, `drop --why`), log entries `log`, plan closings (`close`/`reopen`), parking
  (`park`/`unpark`), questions (`ask` and its continuation), baseline snapshots. Every entry carries its author: the account, `via`
  (`ui|cli|agent|legacy`), the agent. `rm` — only a stage without events.
- **ids**: a plan — its name (`hash`), a stage — `<plan>/<key>` (`hash/t1a`, link `/p/hash#t1a`), a track — `<plan>:<track>`, a question —
  `<plan>/Q-<n>`, a person — a key. These are addresses; the identity is the uid (the journal and the structure links go by it, `check`
  compares "uid ⇔ key"): `rename`/`rekey` change the address, the former one leads to the entity until it is taken; `/s/<uuid>` survives
  a rename.
- **A key always comes with its title**: in answers, chat posts and docs — `hash/ucq1 "Recompute unit totals without the queue"`, not a bare
  `hash/ucq1`; the key is an address, the title carries the meaning.
- **Dependencies between plans** — `--waits <plan>/<key>` (a stage of another plan in the same base; a short key is the same plan): dates
  come from its current ones, parked — along the chain, a cycle through plans is refused; a target that became invisible or was deleted
  is "unavailable" (sets no dates, without leaking someone else's private plan); a local plan depends on a server stage through a mirror
  ([`reference.md`](reference.md), "Dependencies between plans").

Status, the forecast of dates (working days by the assignee's calendar), slack and the critical path are a fold of the journal on top of
the calculation by dependencies; the baseline is the last `rebaseline` snapshot. A write is checked (keys, links, cycles, milestone,
effect, dates) and does not reach the base on an error. Commands, closing, parking, drafts, the mirror, moving to a shared service —
[`reference.md`](reference.md).

The model and its decisions — why it works this way — [`model.md`](model.md).

**Layout** (in detail — [`reference.md`](reference.md)):
- `src/core.mjs` — the core: storage (Postgres, `pgsync.mjs`), calculation, operations and views as functions `(store, ctx, …)`; it checks
  rights and visibility itself. It does not create the schema: `src/migrations/*.sql` + `aiplan migrate`, on open — only `checkSchema`.
- `src/plan.mjs` — the CLI: argv → core (a local plan) or REST (a server plan) → output; `serve` — the local page (`127.0.0.1`).
- `src/shared.mjs` — `serve --shared`: REST over the core and **the trust boundary** (the gateway key `PLAN_SERVICE_KEY`, the identity from
  `x-acting-*`, a whitelist of body fields; the access mode and list are in the base: `aiplan access on|off`, `aiplan access add|rm <id>
  --why`, changed by `admin`). The route table is the header and `ROUTES` in `shared.mjs`; `sql`, `serve`, `migrate-identity`, `publish`
  are not in HTTP.
- `src/remote.mjs` — the service client: config, token, the route `routeOf`, the call. `src/authz.mjs` — rights (one function `authorize`).
- The service image is the `Dockerfile` (the base is `PLAN_DB=postgres://…`, `plan-db` in the example compose).
  Backup is `pg_dump` by a host timer `plan-pg-backup`; `/healthz` says `backup: external`, the service does not judge its freshness.
- The core's view cache (`memo`) is a slot per account, LRU up to `PLAN_MEMO_ACTORS` (16), the base generation is shared; the slot key is
  only the account: a view that depends on anything else (role, via) must not go into `memo`.

The regression runs on Postgres, `PLAN_TEST_PG_URL=postgres://…/postgres` is required (or the container `test/pg/compose.yaml`):
`bash test/plan.test.sh` (helpers — `test/lib/`; pages — headless Chrome, without a browser `SKIP`, with `PLAN_REQUIRE_BROWSER=1` — FAIL),
the core — `node test/core.test.mjs`, rights — `node test/authz.test.mjs`; schema and adapter — `test/schema.test.mjs`,
`test/pgsync.test.mjs`. Run all of them locally before a merge request, with `PLAN_REQUIRE_BROWSER=1` (≈10 min, Chrome); put the result
in the merge request description.

🔴 **UI and vendor changes — after a review of the diff, not on a green run.** The page is embedded by the host app on the same origin
without a sandbox: an XSS in it is the signed-in user's session (up to `admin`), and any participant writes markdown. A change to
`src/ui/*.js`, `src/ui/vendor/`, `renderPage`/`cspOf` (`core.mjs`) or the servers' HTML answers is merged only after a review of the diff
by a person or a security subagent (DOMPurify, CSP, the token bridge). Update the vendor deliberately (`src/ui/vendor/README.md`); do not
loosen the CSP for a library or a feature ([`model.md`](model.md), "Security").

## How a session works with it

One protocol for all agent sessions. They write in parallel and from different machines.

1. **Start.** `aiplan check --plan <yours>` — are there stages without context; `aiplan hanging` — what hangs across all plans (both
   places); `aiplan ls --plan <yours>`. The agent of a write is the session name (`/rename`); `hanging` shows your own and nobody's,
   someone else's stage — `--take --why`.
   The session's working notes keep a line "plan: `hash` · stage: `hash/t1b`"; if there is none, find the plan or create it.
2. **What goes where.** The sign of a write is **something changed in the world**: a commit, a merge request, a write to production, a
   decision of the owner, a config, a cause found.
   - something large (two working days or more, or there are dependencies, or a deadline) — a stage in the program's plan (`add`,
     `describe`, `--who`); with no program — `init <slug>` creates a plan **locally**; a team program — `init <slug> --shared` right on
     the server, a local one is moved with `aiplan publish <slug>`;
   - **work on a Kaiten card is a stage with `--card`** (`add … --card <id|link>`, a later link — `aiplan card link`; a stage has at most
     one card; a card and its stages — `aiplan card`, the list — `aiplan cards`);
   - a small thing — `aiplan log "<what was done, with a number>"` in the same turn. In a program's plan — only with `--item
     <plan>/<key>`; tied to no stage — unplanned: `--plan <p> --unplanned --why "…" [--from …]`; without a stage and a mark — only in a plan
     "outside programs" (`--plan owner`; the sign is `init --inbox`). A merge request — `--mr repo!N`, Kaiten — a link in the text;
   - unplanned work — **only by hand and in detail**: a stage that was not in the plan — `add … --unplanned --why "<where from · who/what
     caused it · why it cannot wait>" [--from plan/key|repo!N|link]` (`--why` no shorter than a question); one added after the baseline
     without a mark is shown by the report under "Unmarked" — mark it `--unplanned` or `--planned`;
   - not recorded: an explanation, reading, exploration without a conclusion.
3. **Events of your stage — in the same turn as the fact:** `start` · `mr` · `deployed` · `done --effect` (a measured effect) ·
   `wait --why "<what we wait for>"` · `shift ±N --why` when the estimate broke ·
   `hitch <plan>/<key> "<what got in the way>" [--cost 0.5d]` — a false trail, a flaky CI, an incident on the way (does not change status).
   A wrong event — `fix <plan>/<stage> <n> --annul|--at <time> --why`, not a new event (the number — `show`).
   In progress — `now <stage> "<what remains>" --by D`; deployed to a part — `pilot <stage> "…" --where --next --criterion` → `P-<n>`,
   a check `check P-<n> "<numbers>" --next`, the outcome `pilot-close`. Do not keep a brief outside aiplan.
   Where it went — the line `recorded [local|server]`.
   **A question to a decider — `aiplan ask`** (in the chat — with its id): `ask <plan>[/<stage>,…] "<question>" --option "…"… --rec "…"
   --cost "…"` → id `hash/Q-3`; the addressee is the session's owner (otherwise `--to`). An answer in the chat — **`aiplan answer <id> "…"
   [--option N]` in the same turn** (only it clears "waits"); no longer needed — `drop-question <id> --why`, someone else decides —
   `redirect --to`. Several decisions — parts `--part` of one question, not a list in the text ([`reference.md`](reference.md)); open
   ones — `aiplan questions`.
4. **Restructuring.** A small one — `set` / `add` / `drop --why` / `track`. A large one — `export --structure > f.json` → edit → `apply
   f.json` (a dry run — the difference to the owner) → `apply f.json --why "…" --yes`; an agreed layout — `rebaseline --why`, do not fix
   it without agreement.
   - **"what if" and editing someone else's plan** — in a draft: `aiplan draft <plan>` (or `--local` — offline, no trace on the server) →
     commands on `<plan>~<key>` → `aiplan draft diff` (show the owner) → `aiplan draft apply --yes` (the right of the source's owner) or
     `aiplan draft drop`; a draft's events do not go to the source.
   - **a step of a program goes in its plan**: a rollout, a decision, a check — an event or an `ask` on the stage they block, not a stage
     in `owner`; side work — a track "Side work" in the program's plan. Blocks several stages — `ask hash/t4a,t4b`; stages of different
     plans — a question in each.
   - **parked** — `aiplan park <plan>[/<key>] --why "<why, when to return>"`, only when the owner said so (not to hide slip — that is
     `shift`/`ask`/`wait`); the first `start` returns it by itself, `aiplan unpark` — when a date is set before the start.
5. **Someone else's.** Do not restructure someone else's program: a draft and `draft diff` to its owner; events of your own stages and
   `log` — in any plan.
6. **Who recorded it.** An agent session writes under **its owner's account** (the one who started it) with `PLAN_VIA=agent` (and
   `PLAN_AGENT=<name>` when there are several agents): the journal and Feed show "agent X · for Y". The stage's assignee (`--who`) is the
   person who answers for the stage (usually the session's owner); there is no assignee `claude` — what the agent did is visible in the
   `via` of the events.
7. **In conversation** a stage, an entry and a question go by id: `hash/t1b`, `L-12` (server), `L-<n>@local` (local base), `hash/Q-3`.
   "`hash/Q-3` yes" — `aiplan answer`; "`hash/t1b` yes" — an event with the owner's wording.
8. **A mirror** (`aiplan mirror <plan>`) is a copy of a server plan for reading without the network; a write always goes to the server.
9. **Report and finishing.** A report of a day / week — `aiplan report --day [D]` / `--week [D]` (sections and rules —
   [`reference.md`](reference.md), "Day and week report"). A report for a period — `aiplan report --since <start>` (or Done → "⧉ report");
   "⚠️ none" in the Kaiten column — create a card. A program is finished — `aiplan close <plan> --why "<how it ended, where the result
   is>"` (open stages first `done`/`drop`; `--force` — only an abandoned one, and that goes in `--why`); work came back — `aiplan reopen`.

## Spaces and boards for agents

- A plan lives in a space (`aiplan space ls`, `aiplan init … --space team`, `aiplan move <plan> <space> --why "…"`). Your role in the space is shown
  by `space show`; a refusal names the missing right ("needs the space role with …"). A space you cannot see is "not found", not "forbidden".
- Work items that are looser than a plan stage go on a board: `aiplan board show team/main`, `aiplan kcard add team/main "title" --assignee <person> --due 2026-12-31`,
  `aiplan kcard move K-3 doing`, `aiplan kcard comment K-3 "…"`. A card is `K-<n>`; `card` is the Kaiten mirror, not this. `DEV` writes cards.
- Everything an agent writes is recorded as the agent's mark (`via`, `actor_agent`), like stage events.

## Stage context — the reader is not in the session

An owner runs many parallel sessions; a stage is read without their context. A jargon label ("the cleanup slot of the batch", "the
neighbours' watermark") is not a stage. `check` warns about empty context, the Gantt underlines such a stage with a dashed line, the panel
says "no context".

- **A plan** — `aiplan about`: what the program is in plain words, why (what it gives: money, load, risk, customers), how it ends, where
  its working notes are.
- **A stage's title** — what we do, in human words, without flags and ids; names from the code and flags go in the description.
- **The description** (`add --note` / `describe`, 120 characters or more) — four things: **what** (with the terms explained) · **why**
  (the effect, with a number if there is one) · **done when** (a checkable sign) · **where** (working notes, merge request, a Kaiten card
  as a link).
- **A question** (`aiplan ask`, 60 characters or more) — the question itself · `--option` · `--rec` · `--cost` (what it costs while
  undecided). **Waiting for something external** (`wait --why`) — what we wait for, from whom, when to expect it, what happens if it does
  not come.
- It is written for whoever opens the page a week later: if it is unclear what to do with the stage without reading the session's notes,
  there is not enough context.

**Its place.** Not a knowledge base and not a replacement for working notes: aiplan holds **state and history**; knowledge goes in docs,
artifacts in the work's own place.

**Not covered.** There is no role model: the structure is edited by the plan owner, directories (people, the shared calendar) — by
`admin` (a temporary rule, `authz.mjs`). From the page — only questions (the Questions window), the rest — by commands from the chat.
People's Load is only shown — dates are not levelled by it; holidays are entered by hand (`off`).
