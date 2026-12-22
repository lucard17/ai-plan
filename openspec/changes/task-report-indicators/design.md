# Design: task report indicators

The calculation, the period, the snapshot, the area rule and the dynamics are those of `task-report-dashboard`
(see its design). This change replaces the single indicator with two and adjusts what depends on it.

## Working days

The lag of an indicator is the number of working days in an interval of the core calendar (`calendar(s)`):
Mon–Fri minus the shared days off; when the task has exactly one assignee, that person's own days off are used
too (several assignees — the shared calendar only). The end of the interval is inclusive.

## Status (a closed task)

A task is closed at `asOf` when all stages, except dropped ones, are done.

- `closeDate` — the latest `done`/`accept` event dated `asOf` or earlier; `planDate` — the latest `baseEnd`.
- `statusLag = closeDate > planDate ? workingDays(planDate + 1 day, closeDate) : 0`.
- `status = green` when `statusLag = 0`, `yellow` when `1`, `red` when more than 1; `grey` when the task is closed
  but has no plan date or no close date; `null` for an open task (the cell is empty).
- Reason when `statusLag > 0`: `{ code: "late", lag: statusLag, fact: closeDate, plan: planDate }`.

## Forecast indicator (an open task)

- `F` is the forecast before clamping to the plan date — `forecastRaw` (the maximum of the linear and network
  forecasts of the base calculation).
- No data (`grey`): no stages, a parked plan, no plan date, or the forecast kind is not a date (no done stages,
  no elapsed working days or no effort of done stages).
- Otherwise `forecastLag = F > planDate ? workingDays(planDate + 1 day, F) : 0`; `forecastIndicator = green` when
  `forecastLag = 0`, `yellow` when `1`, `red` when more than 1. `F ≤ planDate` is `green` regardless of the buffer.
- A closed task has `forecastIndicator = null` (the cell is empty).
- Reason when `forecastLag > 0`: `{ code: "forecast-lag", lag: forecastLag, forecast: F, plan: planDate }`.

## Assignee names and the plan link

`assigneeNames` is the `people.name` of each key in `assignees`, in the same order (a key without a directory row
falls back to the key). The page shows the names and the task cell is the planner link `<base>/p/<plan>` (on the
page — the relative address of the planner; the CLI prints a Markdown link with `PLAN_PUBLIC_URL`, otherwise
`<PLAN_URL>/ui`). `forecast` is the forecast date of an open task and the actual close date of a closed one.

## Blocker, buffer, overdue stage

- `blocker` is true when an unfinished stage at `asOf` has an open question or its last `wait`/`start`/`deployed`/
  `done`/`review` event is `wait`; `blockers` keeps the keys. It adds the reason `{ code: "blocker", keys }` and
  the `⛔` prefix in the stages column of the page and the CLI, and does not change either colour.
- The buffer and the overdue stages (`baseEnd < asOf`) stay in the row (`buffer`, `overdueStages`) but no longer
  change the colour or add reasons.

## Worst indicator, sorting, summary

- `indicator` is `closed ? status : forecastIndicator`; it drives the counts in the summary and the sort order:
  closed tasks at the end, then 🔴 → 🟡 → ⚪ → 🟢, then the plan date, then the plan name.
- `summary`: counts `red`/`yellow`/`green`/`grey` by `indicator`; `done { total, onTime, plus1, later, grey }`
  (closed tasks by `status`); `open { total, toPlan, upTo1, over1, grey }` (open tasks by `forecastIndicator`);
  `noForecast = done.grey + open.grey`; `attention` — rows with at least one reason
  (`{ plan, title, indicator, status, forecastIndicator, reasons }`); `nearest` unchanged.
- The page and the CLI print the summary line `Done: S (on time a · +1 d b · later c) · In progress: M (to plan d ·
  ≤1 d e · >1 d f) · no forecast k` (Russian from the catalog); the attention line lists the reasons
  `late by N d`, `forecast +N d`, `blocker` (Russian: `просрочено на N д`, `прогноз +N д`, `блокер`).

## Page

- Nine columns in this order: `Status | Forecast | Task | Readiness | Plan | Forecast date | Assignee | Stages |
  Dynamics for the period`.
- Both indicator cells are an emoji only (`🟢`/`🟡`/`🔴`/`⚪`, the same colour scale, no day counts or words): the
  status cell is filled for a closed task and empty for an open one; the forecast cell is filled for an open task
  and empty for a closed one; `⚪` — no data; an empty cell is the empty string, not `—`. The reasons relevant to
  a cell are in its `title`.
- The task cell is the plan title and its name as a link to `/p/<plan>`; the assignee cell lists `assigneeNames`
  (comma-separated); the forecast date cell shows the forecast of an open task or the close date of a closed one.
- The stages cell is prefixed with `⛔ ` when `blocker` is true: `⛔ 3 done · 0 in progress · 4 waiting`.
- The summary line above the table is the new one; the header line and the form are unchanged.

## Period limit on the page

`taskReportQueryOf` (`ui/route.mjs`) keeps `from`/`to` only when both are valid dates, `from ≤ to` and the period
is no longer than `TASK_REPORT_MAX_DAYS` (366 days); otherwise both are dropped and the page opens the default
week. The constant moves to `ui/route.mjs` (imported and re-exported by the core) so the page and the core share
it. The API (`GET /api/task-report`) still answers 422 for a period over 366 days; the local `serve` page uses the
same `taskReportQueryOf` and falls back to the default week as the shell does.

## Security (D12)

No new data source and no write path: the page adds two table cells built as text nodes by `h(...)`, the reasons
are plain text in the cell title, the indicator emoji and the link address are encoded or fixed strings. The
query normalisation only drops values. The REST whitelist and the HTML escaping are unchanged.

## Tests (D10)

- `core.test.mjs`: closed on time / one working day late / later; a Friday plan closed on Monday counts one
  working day; open forecast one and two working days behind the plan; `grey` without data; empty cells (`null`)
  of the other state; a blocker is a flag and a reason, not a colour; an overdue stage and a buffer of two do not
  change the colour and stay in the row; the summary (`done`, `open`, `noForecast`), attention order, the
  worst-of-two sorting, `assigneeNames` from the people directory; the page query drops a period over 366 days
  while 366 days stays and `TASK_REPORT_MAX_DAYS` is shared.
- `plan.test.sh`: local `serve` and REST expose the two indicator fields, the names and the new summary; a period
  over 366 days on the page (local `serve` and `/ui/task-report`) falls back to the default week while the API
  still answers 422; the CLI prints the new summary and the nine-column table with the link (`PLAN_PUBLIC_URL`),
  the directory name, the `⛔` mark and the empty cells, and its `--json` carries the fields.
- Browser (`taskreport`): the nine columns with status and forecast first, the row's empty status cell, forecast
  mark, task link and assignee name, the new summary line, and a page with a period over 366 days opening the
  default week (not the error stub).
