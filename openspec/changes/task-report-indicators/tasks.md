# Tasks

Each group is one unit of work; its check fails on the old code (the fields and behaviour do not exist there).

- [x] 1. Core: two indicators in `taskReportView` (`src/core.mjs`) — `status`/`statusLag` of a closed task,
  `forecastIndicator`/`forecastLag` of an open one, `blocker` flag, `indicator` as the worst of the two, reasons
  `late`/`forecast-lag`/`blocker`, summary `done`/`open`/`noForecast`, attention by reasons, sorting; `TASK_REPORT_MAX_DAYS`
  shared with `ui/route.mjs`; `taskReportQueryOf` drops a period over 366 days. Check: `node test/core.test.mjs`.
- [x] 2. REST, local serve, CLI: `GET /api/task-report` and the local `serve` return the new row fields and summary;
  the local `serve` page falls back to the default week for a period over 366 days; `aiplan task-report` prints the
  new summary and the nine-column table and its `--json` carries the fields. Check: `bash test/plan.test.sh`.
- [x] 3. Page and browser: `renderTaskReport` in `src/ui/lists.js` — columns `Status | Forecast | Task | Readiness |
  Plan | Forecast date | Assignee | Stages | Dynamics for the period`, the indicators as an emoji only with the
  empty cell of the other state, assignee names, the plan link, `⛔` in stages, the new summary and attention
  reasons, Russian texts in `src/ui/i18n.js`; browser mode `taskreport` checks the columns, the indicator cells,
  the summary line and the long-period fallback. Check: `PLAN_REQUIRE_BROWSER=1 bash test/plan.test.sh`.
- [x] 4. Docs and full run: `docs/reference.md` — two indicators, fields, summary, columns, page and period limit;
  `eval "$(test/pg/up.sh)" && PLAN_REQUIRE_BROWSER=1 bash test/run.sh` green; `views-equal.mjs` unchanged. Check:
  `grep -q 'forecastIndicator' docs/reference.md && grep -q 'Forecast date' docs/reference.md`.
