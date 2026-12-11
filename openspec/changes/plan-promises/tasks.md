# Tasks

- [ ] 1. Migration `009_promises.sql`, CODE_VERSION 9; tests `pgschema` (TABLES/JOURNALS), `migrate` (008 → 009, append-only refused).
- [ ] 2. Core: `parseDue` (all forms of the table in design.md, DST, unknown zone refused); `promiseSet`, `promiseOf`, `promiseHistory`;
      `--hours`/`--due` in `initPlan`, `addItemTx`, `ask`; rights (structure for plan/stage, author/addressee for a question);
      the view fields (`promise`, `promiseLate`, plan `hours`); tests in `core.test.mjs`.
- [ ] 3. Hanging rows 1–4 of design.md, with "For me"; tests: forecast later than the promise before it passes, a passed promise,
      plan level, question overdue, a withdrawn promise gives no row, a parked stage only rule 1, hours never move dates.
- [ ] 4. CLI `promise`, `--hours`/`--due` on `add`/`init`, `--due` on `ask`; REST `/api/plans/<plan>/promise` and creation bodies;
      `export`/`import`/`sync`/mirror carry `promises`; `plan.test.sh`.
- [ ] 5. Page: the promise line and history in the stage panel, the tick on the Gantt, the plan-level row in Hanging; browser test.
- [ ] 6. Docs: `docs/model.md`, `docs/reference.md`, `docs/gateway.md` (REST), glossary.
