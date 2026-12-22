# Tasks

- [x] 1. Core: `AREA_MAX`/`areaOk`/`areaParam` in `src/ui/route.mjs` (the core re-exports `AREA_MAX` and uses the same `areaOk`); `allNames`, `allView`/`allView0` and `loadAllView` with `area` (`area` field, title `Area: …`, no `subset`; `plans` + `area` intersection; default answer unchanged); `core.test.mjs` checks.
- [x] 2. REST and local serve: `Q.area`; `/api/all` and `/api/load-all` query `area` in `src/shared.mjs`; the same on the local `/all`, `/api/all`, `/api/load-all` in `src/plan.mjs`; `plan.test.sh` HTTP checks (filtered answer, hidden plan absent, unknown area empty, 400 on a bad area, 304 with `If-None-Match`, local serve page live address).
- [x] 3. Page: `shellRoute` `/all?area=`; `sideLoadKey`/`sideRefresh` with `area=<name>` for the load; sidebar "Areas" heading link and highlight; plan menu area link. Browser mode `areaview` in `test/lib/browser.mjs` and its call in `test/plan.test.sh`.
- [x] 4. Docs: `docs/reference.md` — `/all?area=`, the view's `area` field, the two endpoints.
- [x] 5. Full `test/run.sh` with the browser green; `views-equal.mjs` byte-identical; the diff scanned for workspace paths and names.
