# A lighter plan view: the cross-plan parts as separate cached requests

## Why

Every plan page polls its view every 10 seconds (a hidden tab does not poll; gzip and ETag/304 have been in place since 0.4.1).
The view still carries data that is not about this plan:

- `plans` — the side panel's list of every visible plan with its hanging counters (plans, people, areas, questions, pilots);
- `loadAll` — the load of every person across all open plans (the "this plan / total" column);
- `people` — the whole people directory.

Measured on the team server on 11.12: the view of `pm-pilot` is 134 KB, of it `loadAll` 59 KB, `people` 13 KB, `plans` 10 KB. The more
plans and stages the base has, the more every plan page carries on every poll, in the HTML the server embeds into the first response,
and in every "relatively fresh" read. The data is cross-plan: the same three blobs are rebuilt and shipped in the answer to every
plan page and to every other screen (Hanging, Done, Feed, …).

## What changes

- **A view is only what its screen shows.** The views no longer carry `plans`, `loadAll` and `people`. A view keeps the keys of the
  people it names (assignee keys, author keys) and everything else as today; the stage, plan, hanging, done, feed, question, pilot,
  goal, "for me" and board views all lose these three fields.
- **Three separate GET endpoints**, under the reader's rights, with the same caching as the views (ETag/304, gzip; local serve — plain
  JSON as today):
  - `GET /api/plans-index` — the side panel's list of plans with their hanging counters (today's `plans` field);
  - `GET /api/load-all` — the load of every person across all open plans (today's `loadAll` field);
  - `GET /api/people` — the people directory (the shared service has the route already; the page starts to use it).
- **The page** loads the three once per page life and revalidates them by ETag (a 304 costs no body): after a write made from the page,
  on a slow cadence (every sixth view poll, about a minute), and when a tab comes back into view. The 10-second poll of a screen fetches
  its view only. The first copy of the three is embedded into the boot of a served page, so the first draw is complete and no name
  flickers; in the embedded shell (Mattermost) the page fetches them once the token arrives, together with the first view.
- **The build file** (`aiplan build`) is one offline HTML: it keeps `people` inline in its single embedded view — no requests to make.
- REST clients of the views read the new endpoints; `docs/reference.md` describes them.

## Out of scope

- The weight of the "All plans" view's stages (the journals of every plan stay in that view) — a separate change: a rollup first, the
  stages of a plan on demand.
- Stage journals inside a plan view (a stage's `events` stay in the view) — a later change if the numbers ask for it.
- Rights, the view cache, the database schema: none of them change.
