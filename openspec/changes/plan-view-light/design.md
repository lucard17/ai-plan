# Design: a lighter plan view

## Data

No migration and no schema change: all three parts are computed from the tables as today (`plansIndex`, `loadAll`, `peopleList` in
`src/core.mjs`, each already memoised by generation through `memo`/`smemo`).

## Core

- `ganttView`, `planView0`, `allView`, `hangingView`, `doneView0`, `feedView`, `questionsView`, `pilotsView`, `outcomesView`,
  `meView`, `boardList`/`boardView`, `cardsView` stop adding `people`, `plans`, `loadAll` to their answer. `peopleList`,
  `plansIndex` and `loadAll` stay as they are and become the content of the three endpoints:
  - `plansIndexView(s, ctx)` → the same array `plansIndex(s, ctx)` returned today in a view's `plans` field;
  - `loadAllView(s, ctx)` → the same `{ who: { "<key>": { "<YYYY-MM-DD>": ["plan/key — title"…] } } }` object `loadAll` returns today;
  - `core.people(s, ctx)` → `peopleList(s)` (exists; `/api/people` serves it).
- `planView0(…, { standalone: true })` (the build file) keeps `people` inside the returned view: the build file is one offline HTML
  with no requests to make. It already had no `plans` and no `loadAll`.
- The plan staying the same, `ganttView` still resolves authors, assignees and owners as before — only the directory moves out.
- `me`, `plans`, `hanging`, `done`, `feed`, `questions`, `pilots`, `outcomes`, `boards`, `all` views keep every other field untouched:
  `views-equal.mjs` (both calendars, cache and direct pass) must stay byte-identical.

## REST

- Shared service (`src/shared.mjs`):
  - `GET /api/plans-index` → `core.plansIndexView(s, ctx)`; `GET /api/load-all` → `core.loadAllView(s, ctx)`; `GET /api/people`
    exists (`core.people`).
  - The three go through the same answer path as the views: weak ETag of the body, `cache-control: private, no-cache`, `304` on
    `If-None-Match`, gzip over `GZIP_MIN`. Nothing new there.
  - Rights: the reader's, exactly as today — `plansIndex` is built from the plans visible to the actor with its counters, `loadAll`
    from the open names visible to the actor.
- Local serve (`src/plan.mjs`): the same three paths for the page (`/api/plans-index`, `/api/load-all`; `/api/people` is added —
  it exists only on the shared service today). Plain JSON, `no-store`, as the other local routes.
- Mattermost plugin: the proxy forwards everything under `/plan/*`; nothing to change.
- `docs/reference.md`: the views' fields and the new endpoints.

## Page (`src/ui/`)

- A store `SIDE = { people, plans, loadAll, at }` shared by the page life:
  - served page (local serve and shell): the boot carries the first copy — in the embedded document `first` is the view, and the boot
    script gets `side` as a separate JSON constant (local serve); in the shell, where the first view comes by token, the page fetches
    the three right after the token, in parallel with the first view, and the first draw waits for people (a few milliseconds);
  - `drawView`: `v.people ??= SIDE.people; v.plans ??= SIDE.plans; v.loadAll ??= SIDE.loadAll` before dispatching to the screen
    (the screens do not change); `PLAN_READ` results (the stage panel on the Questions/Pilots windows) get the same merge.
- Polling: `live()` fetches the view only, every 10 s as today. The store is revalidated by its own ETag request
  (`cache: "no-cache"`, `PLAN_GET`) — after a write made from the page (`state.refresh()`), on every sixth view poll, and when a
  hidden tab becomes visible again. A 304 leaves the store untouched; a failure leaves the previous copy.
- The soft navigation inside the shell keeps the store (one document); a new document loads it again.
- The build file (`renderGantt` from the embedded view) is unchanged: its view still carries `people`.

## Tests

- `core.test.mjs`: the views have no `plans`, `loadAll`, `people` keys; `plansIndexView`/`loadAllView`/`people` return the same
  content the views carried before (same counters, same load lines, same directory, including a bot's lead).
- `views-equal.mjs`: byte-identical as before.
- `plan.test.sh`: the view checks that read these fields take them from the new endpoints; new REST checks — `/api/plans-index`
  (visible plans, an invisible private plan is absent), `/api/load-all` (lines of open plans), `/api/people`; `304` on `If-None-Match`
  for the new paths in the shared service; the local serve routes.
- Browser: the first draw has assignee and author names (from the boot copy); two polls fetch the view URL only; a write from the
  page re-requests the store; a hidden tab polls nothing (already checked in `live`).
- Size: a check that a plan view answer has no `"plans":`, `"loadAll":`, `"people":` keys and that `/api/load-all` is non-empty; the
  "several times smaller" is measured on the team stand (the 11.12 audit numbers) and written into `docs/reference.md` notes if needed.
