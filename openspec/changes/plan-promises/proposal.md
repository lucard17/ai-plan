# Promises: effort in hours and a promised deadline with a time zone; a due time on a question

## Why

A coordinating agent (and any team lead) must answer "what was promised, and will it be kept?" at any moment. Today a stage has
one measure — `dur`, its length in working days — and a baseline snapshot. Three different quantities are missing or conflated:

- **effort** — how many hours of work the stage takes (a 6-hour job can stretch over 3 working days);
- **promise** — "ready by 18:00 Moscow time on 15.12": an exact moment with a time zone, given by a person, that does not move
  when the forecast moves;
- **forecast** — computed by the plan (already there).

Without the promise, "the forecast is later than the promise" cannot be computed, so the risk is visible only against the
baseline, and only after the baseline date has passed. A question has a "cost of waiting" but no "decide by", so "a decision is
needed by Thursday" never turns into an overdue item.

## What changes

- A new append-only journal `promises`: a record sets the promise of a **plan**, a **stage** or a **question** — `hours`
  (plan, stage) and `due` (an exact moment with its time zone). The last record of a target wins; earlier ones are its history
  ("the promise was moved from 15.12 18:00 to 17.12 12:00, why: …"). A record with both fields empty withdraws the promise.
- CLI: `aiplan promise <target> [--hours N] [--due "<when>"] --why "…"`, `aiplan promise <target>` shows the current promise
  and its history; `--hours` and `--due` on `add` and `init`; `--due` on `ask`. `<when>` is `YYYY-MM-DD HH:MM` in the plan time
  zone, or with an explicit zone (`… Europe/Moscow`, `…+03:00`); a bare date means the end of that day.
- Hanging (`hanging`, the page, the "For me" screen):
  - a stage whose forecast end is later than its promise: a `late` row, "forecast 17.12, promised 15.12 18:00 MSK", before the
    promise has passed (this is the point: a risk before the deadline);
  - a promise that has passed while the stage is not done: a `late` row, "promised 15.12 18:00 MSK, not done";
  - a plan whose forecast end (the latest stage) is later than the plan's promise: a plan-level `late` row (no stage key);
  - an open question past its `due`: its "waits for a decision" row says "decide by … — overdue".
- The view, the stage panel, `show`, `export` / `sync` / `import` carry the promise (current and history); the plan view carries
  the total effort in hours of its open stages.
- REST: `POST /api/plans/<plan>/promise` `{ key?, question?, hours?, due?, why }`; `hours` / `due` in the creation bodies.

## Out of scope

- Hours do not drive the calendar: the forecast still runs on `dur` (working days). Hours are an estimate of work, shown and summed.
- Notifications: the service still sends nothing; an agent reads `hanging` / `sync` and decides whom to tell.
- Snapshots (`snap`) do not compare promises in this change.
