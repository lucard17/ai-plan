# Tasks

- [x] 1. Core: `plansIndexView`, `loadAllView`, `sideView` exported; the views drop `people`, `plans`, `loadAll`; the build-file view (`standalone`) keeps `people`; tests in `core.test.mjs` (views without the three keys; the new answers return the same content).
- [x] 2. REST: `GET /api/plans-index`, `GET /api/load-all[?plans=…]` in the shared service (same ETag/304 + gzip path, reader's rights) and in local serve together with `/api/people`; `plan.test.sh` REST checks; `core.test.mjs` ETag/304 checks on the three paths; CLI `feed` reads the people directory from `X.people()`.
- [x] 3. Page: the `SIDE` store, boot copy (`renderPage` `side`), first draw with names, poll of the view only, revalidation by ETag after a write, on every sixth poll and on visibility; `PLAN_READ` merge; browser check `sideload` (first-draw names, poll cadence, the view has no cross-plan parts, endpoints answer).
- [x] 4. Build file: `aiplan build` still draws names from its embedded `people`; existing build checks green.
- [x] 5. Docs: `docs/reference.md` (the views' fields, the three endpoints); the view tests (`views-equal.mjs`, all suites) green; measured on the team stand: `pm-pilot` view 115.7 thousand characters before (people 14.9, plans 14.0, loadAll 63.7), 23.2 after — about 5 times smaller.
