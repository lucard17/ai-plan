# Design: acceptance

## Data — migration `010_acceptance.sql`, CODE_VERSION 10

- `items`: `check_kind text check (check_kind in ('mr','protocol','schema','research','decision'))`, `checker text` (person key),
  `checker_uid text` — like `who` / `who_uid`. Additive columns: code of the previous version ignores them (it selects columns by name;
  verify `select *` uses — if any read `items` positionally, list them in the task and keep them working).
- Events: two new `ev` values `accept` and `reject` in the existing `events` journal. `accept` carries the evidence in `effect`
  (text, 1–2000 chars, required) and an optional `why`; `reject` requires `why`. No new table.

## Status fold (the place where `done` is folded into the stage state)

For a stage with `check_kind`:
- after `done`: `status = "reported"`, `reportedAt = done.at`, `finished = true` for scheduling (the same end as a closed stage);
- after `accept` (later than the last `done`): `status = "done"`, `verified = { at, by, evidence }`;
- after `reject`: `status = "progress"` (as after `start`), `rejected = { at, by, why }`; a new `done` reports again.
- `accept` / `reject` without a preceding unaccepted `done` → `conflict`.

A stage without `check_kind`: unchanged; `accept`/`reject` on it → `conflict` ("the stage does not name a check").
Setting `check` on an already closed stage does not reopen it (the fold reads `check_kind` of now, but a `done` recorded before the
`check` was set stays a close: compare the event time with the time the field was set — keep it simple: store `check_set_at` with the
field and treat `done` events before it as closing).

## Rights

`accept` / `reject`: the stage's `checker` (by account, or its bots under it as lead); without a checker, the plan owner and
co-owners; admin always. Never the stage's assignee (`who`) or an agent whose owner is the assignee. Add both to `EVENT_CMDS` with
this extra check in core.

## Hanging and reports

- `check` row (new kind, add to `ME_KINDS`): `since = reportedAt`, why `reported <dd.mm>, waits for a check by <checker name|plan owner>`;
  "For me" — to the checker (owners when none).
- Report of the day/week and `rows`: a stage `reported` is listed under "reported", `verified` under "done"; counts apart.
- Page: status chip "reported · waits for a check" (amber), the evidence link in the stage panel, "accepted by X" in the journal.
