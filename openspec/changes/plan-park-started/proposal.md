## Why

A stage that was started and then stalled (no assignee, no priority, the prototype was never continued) cannot leave the live plan: `park` refuses
anything but an unstarted stage, `done` falsifies the fact, `drop` loses the stage. The stage keeps hanging as "in progress" (stale, late) and the
plan cannot be parked as a whole. A real case: a prototype stage started in November, silent since, with no one assigned.

## What changes

- `park <plan>/<key>` accepts a stage in progress (status `progress`) as well as an unstarted one. Deployed (`observe`), reported and done stages
  are still refused: their state is a fact the plan is waiting on or has finished.
- A parked started stage has no dates, no slack, no place in Load and Hanging (the same as any parked stage); its start stays in the journal as a fact.
- A stage depending on it is parked along the chain (as today for unstarted stages).
- Return is an explicit `unpark` or the first event of work (`start`, `mr`, `deployed`; a `done` simply closes the stage): the implicit return
  materialises as a journal entry with the event's uid, as today.
- A plan with only parked and finished stages can be parked as a whole.

No new event, no migration: `plan_parks` already stores `park`/`unpark` per stage.
