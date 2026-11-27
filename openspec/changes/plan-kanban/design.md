# Design (draft; depends on the spaces model)

## Storage (append-only)
- `boards` — `uid, space_uid, key, title, at, recorded_at, actor…`; an edit of a board is `board_marks` (`amend` with fields: title,
  scope, columns), folded in journal order. The scope is a list of plan uids or the whole space.
- Columns live in the folded board: `[{ uid, title, base: 'plan'|'progress'|'observe'|'done', default?: true }]`; each `base` has
  exactly one default column; removing a column that holds stages is refused (move them first).
- `board_moves` — `uid, board_uid, item_uid, column_uid, why?, event_uid?, at, recorded_at, actor…`: the stage's current column on a
  board is the last entry; an entry that crossed a status boundary carries the uid of the stage event written in the same step.

- `board_move_fixes` — `uid, move_uid, ev in ('at','column','annul'), at_new?, column_uid?, why, at, recorded_at, actor…`: a fix of a
  move; for a move with a stage event, the fix writes a fix of the event in the same step (`fix-event`). The current column and the
  history are a fold of moves with fixes; the card shows the history: the original move, the fix, who and why.
- Rights: moving — as a stage event; editing history — the board right "edit history" (from the spaces rights model).

## Computing the column
A stage on a board: the last `board_moves` entry of this board, if its `base` matches the stage's current base status; otherwise (the
status changed by an event past the board — CLI, a hook, another board) — the default column of the new status. This way a board
never contradicts the status from events.
"Waits for a decision / for something external" is a badge on the card, not a column: it is waiting, not a step of the life cycle.

## Dragging
`aiplan board move <board> <plan>/<stage> <column> [--effect "…"] [--why]` and REST — one transaction: a check of event rights; if
the column's `base` differs — the event (`start`/`deployed`/`done --effect`), then `board_moves`. Back to `plan` — refused with a hint.

## View
`boardView` — columns in order, stage cards: key, title, plan, assignee and agent, "remaining" and the forecast (overdue), badges (MR,
pilot, questions, "works towards G-n"), "waits"; filters by plan, assignee, agent. The "Boards" window (`/boards`, `/b/<board>`):
dragging by mouse and keyboard, a click opens the stage panel; the effect form on a move into "done".

## Security
As with the "Pilots" and "Goals" windows: only `h()`/text, writes through `PLAN_WRITE`, no data in `style`.
