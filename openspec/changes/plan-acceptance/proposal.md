# Acceptance: "reported" is not "verified" for a stage that names its evidence

## Why

A stage closed by its assignee ("done") and a stage whose result someone else has checked look the same today. A summary cannot
tell "the developer says the backend of the filter is ready" from "the tech lead checked the MR and accepted it". A research stage
has no MR at all, yet it also needs an accepted result. A coordinating agent records what people report; it must not turn a report
into a verified fact by itself.

## What changes

- A stage may declare **how its result is confirmed** — `check: mr | protocol | schema | research | decision` — and **who
  accepts it** — `checker: <person>`. Without `checker`, the plan owner and co-owners accept. Both are structure fields
  (`add … --check mr --checker lead`, `set <key> --check … --checker …`).
- A stage **with** `check`: `done` by anyone records **"reported"** — the work is finished for the schedule (stages that wait for
  it may start, the forecast treats it as finished), but the stage is not closed: status `reported`, "waits for a check".
  - `accept <key> --evidence "<link or text>" [--why …]` by the checker closes it (status `done`, `verified`).
  - `reject <key> --why "…"` by the checker returns it to `progress`; the reason is in the journal.
  - The assignee cannot accept their own stage (also not through their agent).
- A stage **without** `check` behaves exactly as today: `done` closes it. Existing plans do not change.
- Hanging: a `reported` stage gives a `check` row "reported <dd.mm>, waits for a check by <checker>"; "For me" shows it to the
  checker (to the owners when there is none).
- The view, the stage panel, `show`, reports, `export`/`sync`/`import` carry `check`, `checker`, the evidence and who accepted;
  summaries count `reported` and `verified` apart.

## Out of scope

- The service does not look at the evidence (does not call GitLab or open the link): it stores what the checker gives.
- The basis of a record ("written by the confirmation X", gap Р4) — a separate change.
