# Task report dashboard

## Why

A section of the team reports tasks to its manager from plan journals: for a period it wants, per plan, the
readiness (by stages and by effort), the planned date, the forecast, a traffic-light indicator, the assignee, the
stage counts and what changed over the period. Today this is assembled by hand from `aiplan export`, `aiplan ls`,
`aiplan slip` and `aiplan offline`: the numbers live nowhere in the tool, so two readers get different numbers, and
there is no screen to open in the chat host.

This change adds the calculation to the core (one logic for a page and for a script), a read-only page that shows
it, and an entry point in the Mattermost product switcher.

## What changes

- **Calculation in the core**: `taskReportView(s, ctx, { from, to, area })` — a report over the plans visible to
  the reader in the period `from…to` with the snapshot `asOf = min(to, today)`. Formulas: working days on the
  Mon–Fri calendar minus the shared days off (and the assignee's own days when the task has one assignee); the
  drop event excludes a stage from every sum; readiness by stages and by effort (`dur`); the plan date is the
  latest baseline end (`baseEnd`, the forecast end when a stage has no baseline); the linear forecast from the
  done share and the elapsed working days; the network forecast from the forecast ends of the stages not closed
  at `asOf`; `forecast = max(linear, network)`; the buffer is the working days between the forecast and the plan;
  the indicator is 🔴 / 🟡 / 🟢 / ⚪ by the rules below; the assignee list, the stage counts and the dynamics over
  the period (readiness, closed stages, forecast change, blockers) come from the journal at `asOf` and at `from−1`.
- **Route and REST**: `GET /api/task-report?from=&to=&area=` (shared service and local `serve`), the CLI
  `aiplan task-report [--from D --to D] [--area A] [--json]`; a missing period means the current calendar week
  (Mon–Sun in the plan time zone). `area` is an area token (a ` | `-separated part of `plans.area`, compared
  case-insensitively); a period and an area are both optional.
- **The page** `/task-report[?from=&to=&area=]` in `src/ui/`: a form with the period presets (this week, this
  month, custom dates) and the area select, a "Show" button, a short summary above the table
  (`Tasks: N · 🔴 a · 🟡 b · 🟢 c · ⚪ d` and the "Attention" line when there are risks), and the table
  `Task | Readiness | Plan | Forecast | Indicator | Assignee | Stages | Dynamics`. Sorting: 🔴 → 🟡 → ⚪ → 🟢 by
  the indicator, then by the plan date, closed tasks at the end. The URL is the state: a link opens the same
  report, F5 keeps it, Back works. Opened by anyone in the chat; only the plans visible to the reader (same rights
  as the planner); read-only.
- **Entry point**: an item of the Mattermost product switcher (`registerProductSwitcherMenuItem`), next to the
  planner and the other products, opening `/task-report` in the planner's product page.
- `docs/reference.md`: the command, the endpoints, the route and the view.

## Out of scope

- Background refresh: only the "Show" button and the page's live poll.
- Changes to the rights, the directory of people or the REST contract beyond the new read route.
- Installing or upgrading the plugin on a server (a deployment step after the code).

## How to check

- Core: the report on a plan shaped like the source example (seven stages, durations 1+2+2+5+1+1+3, three closed
  in the period) gives `43 % (3/7 stages) · 33 % (5/15 d)`, the plan and forecast dates, 🟡, the assignee, the
  stage counts `3 done · 0 in progress · 4 waiting` and the dynamics with the three closed keys.
- Page: opens from the switcher item; changing the period or the area changes the address and the table; a link
  with `?from=&to=&area=` opens the same report after a reload and the Back button returns to the previous one;
  an empty period gives a clear message.
- `GET /api/task-report` and the CLI return the same numbers as the page (one function in the core).
