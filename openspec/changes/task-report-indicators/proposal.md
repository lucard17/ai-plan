# Task report indicators — status and forecast

## Why

The first version of the task report showed one traffic-light indicator per task, mixed from several signals:
a buffer of two or more working days, an open blocker, an overdue stage, and the fact or the forecast against
the plan date. A closed task closed later than planned was always red regardless of the delay, an open task on
the plan date was yellow, and a blocker or an overdue stage changed the colour without saying by how much. The
reader asked for two separate indicators in working days — how the finished task closed against its plan
(status) and how the open task forecast stands against its plan (forecast indicator) — with the blocker shown
next to the stages, so that the colour means one thing and the mark means another.

The change replaces the single indicator in the calculation, the API and the page by the two indicators, moves
the columns next to the task, changes the summary and the attention reasons, and fixes the page behaviour for
a period longer than the calculation accepts.

## What changes

- **Two indicators in the core**: `status` of a closed task (fact against the plan) and `forecastIndicator` of an
  open task (`F` against the plan), both in working days: `green` on time or within the plan, `yellow` by one
  working day, `red` by more than one; `grey` when there is no data; the cell of the other state is `null`
  (empty). `indicator` stays as the worst of the two for sorting and counts.
- **Blocker is a flag, not a colour**: an open question or a `wait` on an unfinished stage sets `blocker` and the
  reasons list; the page marks the stages cell with `⛔`. A buffer of two working days and an overdue stage no
  longer change the colour; the overdue stage stays in the row data.
- **Assignee names and the plan link**: `assigneeNames` carries the `people.name` of each assignee (the keys
  stay in `assignees`); the page and the CLI show the names. The task cell is a link to `<base>/p/<plan>`
  (`PLAN_PUBLIC_URL`, otherwise `<PLAN_URL>/ui`).
- **Summary**: `done` by status (on time, +1 day, later, no plan), `open` by forecast indicator (to plan, ≤1 day,
  >1 day, no forecast) and `noForecast` — rows without forecast data.
- **Attention**: the reasons are the status lag, the forecast lag and the blocker — in working days.
- **Columns**: the page and the CLI table start with the two indicators, then the task:
  `Status | Forecast | Task | Readiness | Plan | Forecast date | Assignee | Stages | Dynamics for the period`.
  The indicators are an emoji only (`🟢`/`🟡`/`🔴`/`⚪`, the same colour scale for both) and the cell of the other
  state is empty (not `—`); `Forecast date` is the forecast of an open task and the actual close date of a closed
  one. The address of the page, the form and the entry point in the chat product do not change.
- **Page period limit**: a page address with a period longer than 366 days falls back to the default week
  instead of opening the API refusal; the API itself still refuses it (422).

## Out of scope

- The formulas of readiness, the plan date, the linear and network forecast, the buffer and the dynamics do not
  change.
- The period presets, the area selector, the route, the entry point and the access rules do not change.

## Risks

- The indicators are read by the CLI and the page: an existing reader of `indicator` still gets a value (the worst
  of the two), while the two new fields and the new summary fields are added next to it.
