# Design: all plans of one area on one screen

## Area rule and query parameter (one place)

- The area rule (one line, up to `AREA_MAX` = 64 characters after trimming spaces; control characters and bidi marks
  refused) moves from `src/core.mjs` to `src/ui/route.mjs` (`AREA_MAX`, `areaOk`), which the core already imports for the
  shared address formats. The core keeps re-exporting `AREA_MAX`; its `structureShape` and `patchPlan` call the same
  `areaOk`.
- `areaParam(v)` in `src/ui/route.mjs` — for `/all?area=…` and the REST query: `null` (no parameter or empty), the
  trimmed area name, or `{ error: ["invalid", "area is an area name on one line, up to 64 characters"] }`.
- `Q.area` in `src/shared.mjs` uses `areaParam` (an invalid value is 400, as for `plans=`).

## Core (`src/core.mjs`)

- One helper for the names of the "All plans" canvas:
  `allNames(s, ctx, { plans, area })` — the base (`plans` filtered to open visible in the set order, or all open
  visible), then, if `area != null`, kept only those with `planRow(s, n).area === area` (the trimmed name).
- `allView0(s, ctx, { logSuffix, plans, area })`: `names = allNames(...)`; the view keeps every field as today and adds
  `...(area != null ? { area } : {})`; `title` is `Area: ${area}` when `area != null`, otherwise as today
  (`Selected plans` / `All plans`); `subset` only when `plans` was passed (unchanged). Default `/api/all` (no
  parameters) is byte-identical to today: `views-equal.mjs` unchanged.
- Exported `allView` warms the reads of `allNames(...)` (not all open names when an area or a set narrows the canvas).
- `loadAllView(s, ctx, { plans, area })`: without either — `loadAll(s, ctx, null)` as today; with `plans` and/or `area`
  — `loadAll(s, ctx, allNames(s, ctx, { plans, area }))`, so the area screen's "total" is the load of the area's plans.

## REST and local serve

- Shared service (`src/shared.mjs`): `GET /api/all` query `["plans", "area"]`, `GET /api/load-all` query
  `["plans", "area"]`; both pass `area: q.area ?? null`. Same answer path (weak ETag, `cache-control: private,
  no-cache`, 304, gzip), same reader's rights.
- Local serve (`src/plan.mjs`): `/api/all`, `/all` and `/api/load-all` accept `area` validated by `areaParam` (400 on a
  bad one, as `plans=`); the page `/all?area=…` embeds the view and its live address `/api/all?area=…`.

## Page (`src/ui/`)

- `shellRoute` (`src/ui/route.mjs`): `/all[?plans=&area=]` reads both parameters through `plansParam`/`areaParam`
  (errors are returned as for `plans=`), the live address carries what was given, the title is `Area: <name>` /
  `Selected plans` / `All plans`.
- `live` / `SIDE` (`src/ui/frame.js`): the load key is `plans=<names>` for a set, `area=<name>` for an area screen, and
  empty otherwise (the default `/all`); `/api/load-all?<key>` is requested with that key, so the area screen loads the
  area's plans only.
- Sidebar "Areas" (`secAreas`): a named area's heading is a link to `/all?area=<name>` (`data-area` stays; `.on` when the
  current screen is that area — `view.plan === "/all" && view.area === k`); "other" stays a plain heading.
- Plan header menu (`src/ui/gantt.js`): `area: <b>name</b>` becomes a link to `/all?area=<name>` (a plan kept as is).
- The "who", "show", "scale", collapse and stage panel work on the area screen as on any "All plans" screen — those are
  page filters over the view.

## Tests

- `core.test.mjs`: `allView` with `area` keeps only the area's open visible plans (a private plan of the area is absent,
  a closed plan and a draft are absent), the view carries `area` and the title `Area: …`, has no `subset`; `plans` +
  `area` is the intersection; `loadAllView` with `area` covers only the area's plans; the default `/api/all` unchanged.
- `plan.test.sh`: REST `/api/all?area=` (shape, filtered plans, hidden plan absent, empty for an unknown area, 400 on a
  bad area — a newline or 65 characters), `/api/load-all?area=`, the 304 on `If-None-Match` for an area answer; local
  serve `/all?area=` (live address, boot view) and `/api/all?area=`; the shared and local paths agree.
- Browser (`test/lib/browser.mjs`): a new mode `area` — the sidebar "Areas" heading is a link to `/all?area=…`; it opens
  the area screen; the canvas has only the area's plans as groups and the title `Area: …`; the "Show together"
  highlight is not on; the plan menu's area link opens the same screen; a link to `/all?area=…` opens it directly, and
  "Views" saves it with the address.
- `views-equal.mjs`: byte-identical (the default views do not change).
