# Design: task report dashboard

## Period, snapshot, area

- `from` and `to` are calendar dates (`YYYY-MM-DD`, inclusive). Neither — the current calendar week (Monday to
  Sunday) containing today in the plan time zone (`PLAN_TZ`); one without the other, `from > to` or a period longer
  than `TASK_REPORT_MAX_DAYS` (366 days) — `invalid`.
- The snapshot day `asOf = min(to, today)`: only events, questions and plan closes dated `asOf` or earlier count.
  "Was" is the state at the end of the day before `from` (`from − 1 day`).
- Plans: visible to the reader (`planNames`), without drafts and published copies; a plan closed before `from` is
  outside the report, a plan closed in `[from, asOf]` is included. The `area` filter compares the query with the
  ` | `-separated tokens of `plans.area` case-insensitively; a token matches when it equals the query or one is a
  prefix of the other of at least 2 characters (so an abbreviation such as `OZ` and its full name match the same
  query). The area options of the page are the tokens present in the visible plans, with a token that is a prefix
  of a longer token folded into the longer one. `area` passes the same rule as `aiplan area` (`areaOk`; 400 on a
  bad value); an unknown area gives an empty report.
- A plan closed before the period is not included; `closed` in the report means "all stages (except dropped) are
  done at `asOf`" (a plan may have all stages done without being closed, and may be closed with open stages).

## The calculation (`taskReportView` in `src/core.mjs`)

Working days follow the core calendar (`calendar(s)`): Mon–Fri minus shared days off; when the task has exactly one
assignee, that person's own days off are used too (`days_off` / `people_off`; several assignees — the shared
calendar only, never mixed).

Per plan, over the stages not dropped at `asOf` (a `drop` event dated `asOf` or earlier), using the event journal
with its fixes (`loadEvents`; a stage is done at a day D when the fold of events with `at ≤ D` has status `done` —
a `done` report of a stage with a check that waits for acceptance is not done, `reported` counts as in progress):

- **readiness** at a day D: stages done / all, `Math.round` per cent; by effort: sum of `dur` of done stages / sum
  of `dur` of all stages (stages without an estimate are out of both sums and counted as "unestimated"; no
  estimates at all — `null`, the page says "no effort data"; no stages — both zero).
- **stage counts** at `asOf`: done; in progress — not done but has one of `start`/`mr`/`deployed`/`done`/`accept`/
  `wait` dated `≤ asOf`; waiting — the rest.
- **plan date**: the latest `baseEnd` among the stages; `baseEnd` is the baseline end (`baseOf`; `b.end`) when the
  stage has a baseline row, otherwise the forecast end from today's calculation (`rowsOf`; a stage dropped after
  `asOf` is scheduled over the stages alive at `asOf`). A parked plan has no dates at all.
- **forecast**: actual close date (the latest `done`/`accept` dated `≤ asOf` over the stages) for a closed task;
  otherwise needs a linear forecast: no done stages, no elapsed working days or no effort of done stages → no
  data (`none`). Otherwise `T` = working days from the earliest `start`/`mr`/`deployed`/`done`/`accept`/`wait` to
  `asOf` inclusive, `R = ceil((Σdur all − Σdur done) × T / Σdur done)`, `F_lin` = `asOf` plus `R` working days
  (the first working day after `asOf` is `+1`), `F_net` = the latest `end` of the stages not closed at `asOf`,
  `F = max(F_lin, F_net)`. Open and `F ≤ plan` → the forecast is the plan date; open and `F > plan` → `F`.
  `asOf < today` is not an error: the network dates are today's state.
- **buffer** = working days in `(F; plan]`; for a closed task `F` is the fact (close date); `F > plan` or the fact
  later than the plan — no buffer (`null`, and the indicator is red).
- **indicator**, in order: no stages, no plan date, no forecast data or a parked plan → ⚪; closed — fact later
  than the plan → 🔴, buffer ≥ 2 → 🟢, otherwise 🟡; open — `F > plan` or `plan < asOf` → 🔴; otherwise buffer ≥ 2
  and no open blocker and no overdue stage → 🟢, else 🟡.
  - open blocker at `asOf` on an unfinished stage: an open question on the stage (`questionsOf` with `asOf`), or
    the last of the stage's `wait`/`start`/`deployed`/`done`/`review` events dated `≤ asOf` is `wait`;
  - overdue stage: a stage not done at `asOf` whose `baseEnd < asOf`.
- **assignee**: the unique `who` of the stages in the order of appearance; a time-bound stage without one — the
  page shows `—`.
- **dynamics** (`from`…`asOf`): readiness at `from−1` → at `asOf` (by stages; the by-effort per cents are added
  in parentheses when they differ); stages done at `asOf` and not done at `from−1` (the keys; over five — the
  count and the first three keys with `…`); a `drop` in the period; the forecast at `from−1` → at `asOf` when it
  differs ("no data" when there was none); blockers arose (`wait` events, questions asked in the period) and
  lifted (`answer`/`drop` question events, `start`/`deployed`/`done` after a `wait`); nothing changed — "no
  changes".
- **summary**: total and counts by indicator; attention — red and yellow tasks with reason codes (overdue, late,
  buffer, blocker keys, overdue stage keys); nearest deadlines — open tasks with a plan date within 7 working
  days after `asOf`. Sort: 🔴 → 🟡 → ⚪ → 🟢, inside by plan date, closed tasks at the end.

Dates are returned as `YYYY-MM-DD`; the page and the CLI print `DD.MM` in the snapshot's year and `DD.MM.YYYY`
otherwise. The view is language-neutral: counts, dates, keys and reason codes; the texts are the page's (`T`, the
catalog in `ui/i18n.js`) and the CLI's.

## Entry points and addresses

- REST: `GET /api/task-report?from=&to=&area=` (`shared.mjs` whitelist `["from","to","area"]`; `from`/`to` by `Q.date`,
  `area` by `areaParam`); the same path on the local `serve` (`taskReportParams`); the shared and the local
  answers are the same view (`GET /api/task-report` is cached in the shared service like the other GET views,
  ETag/304 and gzip included).
- Route: `ui/route.mjs` `shellRoute` maps `/task-report` to `{ title: "Task report", live: "/api/task-report…" }`;
  `taskReportQueryOf` keeps only well-formed `from`, `to` (both, `from ≤ to`) and `area` in the live address — a
  malformed value in the page address is dropped as for the feed filters, the server falls back to the defaults.
  Local `serve` serves `/task-report` with the same normalized query and the live address.
- CLI: `aiplan task-report [--from D] [--to D] [--area A] [--json]` uses the same core view (local base) or
  `GET /api/task-report` (server); both places as the other plan-less commands; prints the summary and the
  Markdown table with the same columns (English).
- Mattermost: the webapp part of the plugin (`mattermost/webapp/main.js`) adds a product switcher menu item
  (`registry.registerProductSwitcherMenuItem`, present since the version that hosts the `mp-links` plugin) that
  calls the same `open("/task-report")` as the "Open plan" entries — the planner's product page shows the report
  route. `registerProduct` is called once for the `/plan` product (a second product would need a second base URL
  and a second page ticket); the switcher item is the intended second entry point next to the other products and
  menu links. When the API is absent, a main menu item "Task report" is registered as the fallback.

## Page (`src/ui/lists.js`, `renderTaskReport`)

- Heading (`Task report`, period and snapshot) and the form: period preset links (`This week` — Monday–Sunday of
  today; `This month` — the calendar month of today; both keep the selected area), custom `from`/`to` date inputs
  (pre-filled from the address), the area select (all + the view's `areas`) and the `Show` button which navigates
  to `/task-report?from=&to=&area=` (an ordinary navigation: a new history entry, Back returns to the previous
  report). The form values live in the screen state so a 10-second redraw does not clear what is being typed.
- Above the table: `Tasks: N · 🔴 a · 🟡 b · 🟢 c · ⚪ d`; `Attention: …` (nothing — `No risks`); an empty result —
  `No tasks for this period`.
- Table columns exactly: `Task | Readiness | Plan | Forecast | Indicator | Assignee | Stages | Dynamics for the
  period`; the first cell is the plan title and its name (a link to the plan's Gantt); the readiness cell is
  `43 % (3/7 stages) · 33 % (5/15 d)` (or `no effort data`); the stage cell `3 done · 0 in progress · 4 waiting`;
  the dynamics cell is the change list with `; ` (see above); an indicator emoji carries the reasons in its title.
  Russian texts come from the catalog (`i18n.js`), including the plural of "stage" in "closed N stages".
- No writes from the page; the view is polled like the other screens.

## Security review of the UI diff (D12)

The page adds no HTML from the data: all cells are text nodes and DOM properties built by `h(...)`; the plan
title/name come from the view JSON as text, the link address encodes the plan name (`encodeURIComponent`); no
`innerHTML`; no new token or write path; the existing CSP, the shared `/ui` (no database touch, route and title
from the static table of `ui/route.mjs`) and the REST whitelist are unchanged; the plugin menu item is a static
label and icon and calls the existing `open()` (the host's own history) — no data from the server in the menu.

## Tests (D10)

- `core.test.mjs`: the calculation (numbers exactly as in the example-shaped plan; yellow/red/green/grey; closed
  tasks; dropped stage; area token filter and its folding; private plan of another account absent; empty plan;
  dynamics with closed keys, forecast change, blocker arose/lifted; validation of the period and the area;
  `taskReportView` reaches the same result from an account with restricted visibility); `ui/route.mjs` —
  `taskReportQueryOf` and the `shellRoute` mapping.
- `plan.test.sh`: REST `/api/task-report` shape, area filter, 400 on bad parameters, 422 on a bad period; private plan hidden; local `serve`
  `/task-report` page with the live address and `/api/task-report`; shared and local answers agree; CLI
  `task-report --json` and `--from/--to/--area` (numbers and markdown).
- Browser (`test/lib/browser.mjs`, mode `taskreport`): the page opens with the table, the preset/form changes the
  address and the table, a reload keeps the state, Back returns to the previous period and the form follows the
  address, an empty area shows the message.
