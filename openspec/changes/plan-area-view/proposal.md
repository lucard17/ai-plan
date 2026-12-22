# All plans of one area on one screen

## Why

A plan can carry a program area (`aiplan area "<name>"`, the owner's command). The sidebar's "Areas" section already
groups open plans by area, and the "All plans" screen (`/all`) draws open plans in one Gantt — but to see the plans of
one area together, one has to tick each of them in "Plans" and press "Show together", or hand-write `/all?plans=a,b,c`.
The request: see all plans of one area on one screen.

## What changes

- **`/all?area=<name>`** — the "All plans" Gantt limited to the open visible plans without drafts whose area is `<name>`
  (the same area rule as `aiplan area`: one line, up to 64 characters, trimmed; control characters and bidi marks are
  refused). The view is `allView` as today — plans as groups, their tracks, stages, links, the load — with
  `area: <name>` and the title `Area: <name>`; no `subset` (it is not a hand-picked set: no ↑↓ ordering, no "Show
  together" highlight). An unknown area gives an empty Gantt, as a `plans=` set with no visible names (the answer does
  not tell "no" from "not visible"). `plans=` and `area=` together — the set limited to the area.
- **`GET /api/all?area=<name>`** — the same view over REST (shared service and local serve, same ETag/304 + gzip path
  as the other GET views; the reader's rights — only visible plans); `GET /api/load-all?area=<name>` — the load over
  those plans, so the "this plan / total" column on the area screen adds up to the area's plans.
- **The page** (`src/ui/`): the `/all?area=<name>` route (URL = state, a link and a saved "View"); the sidebar "Areas"
  heading of a named area becomes a link to it (the count stays; highlighted on its screen); in the plan's "⋯" menu the
  area name is a link to the same screen. "Other" (plans without an area) has no screen.
- `docs/reference.md`: the route, the view field, the two endpoints.

## Out of scope

- Closed plans and drafts on the area screen — the "All plans" screen is open plans only, as today.
- A screen for plans without an area ("other").
- The area field itself, the sidebar grouping, rights and the database schema: untouched.
