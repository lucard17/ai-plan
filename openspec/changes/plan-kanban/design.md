# Design (rebuilt 2026-12-05 on the maintainer's answers)

Decisions of the maintainer: a **card is its own entity** (not a stage of a plan: stages are the denser, dated planning unit); **columns are
the board's own** (any set, any order); first priorities: work from the CLI and for agents, the familiar Kaiten kit (assignee, due date,
labels, comments), filters and search, dragging, and a page where the cards are seen. The Gantt stays the main tool; a card may point at a
stage, nothing requires it.

## Names
`cards` (`C-n`, migration 001) are mirrors of Kaiten cards linked to stages and stay as they are. The new entity is a **board card**,
address `K-<n>`, tables `kcards*`. A board card may link to a mirror (`C-n`) and to a stage.

## Storage (append-only, folded in journal order, like owners and spaces)
- `boards` — `uid, space_uid, key (unique in the space), title, created_at, actor…`. `board_marks` — `uid, board_uid, ev, value (json), why, at,
  recorded_at, actor…`; ev: `title`, `col-add {uid,title,wip?}`, `col-rename`, `col-move {after}`, `col-wip`, `col-rm`, `archive`, `restore`.
  A new board gets `To do · Doing · Done`; removing a column that holds cards is refused (move them first); at least one column stays.
- `kcards` — `uid, n, board_uid, created_at, actor…` (identity only). `kcard_marks` — `uid, kcard_uid, ev, value, why, at, recorded_at, actor…`;
  ev: `title`, `body`, `assignee` (a person key or null), `due`, `labels` (json list), `place {col, after}` (column and position; the position is a
  fractional rank string kept in the mark), `stage` (item uid or null), `mirror` (card uid or null), `archive`, `restore`. The current value of a
  field is its last mark; a move is a `place` mark; the history of a card is its marks.
- `kcard_comments` — `uid, kcard_uid, text, at, recorded_at, actor…` append-only.
- Agents write as agents (`via`, `actor_agent` as everywhere); every table is a journal with the append-only triggers and a `*_gen` trigger.

## Rights
The board lives in a space; the role of the space decides: `reader` sees; `DEV` creates cards, edits them, moves, comments (the flag
`card-move` exists); `PM` manages the board and its columns (`board` flag). Closed spaces hide their boards like plans. Local mode checks nothing.

## Views and search
`boardView(board, filters)` — columns in order with their cards (key `K-n`, title, assignee, due and overdue, labels, comment count, stage/mirror
links, WIP overflow). Filters: `--col`, `--assignee`, `--label`, `--due-before`, `--overdue`, `--mine`, `--archived`, free text `-q` over title,
body and comments. `kcardShow` — fields, links, history, comments.

## CLI and REST
`aiplan board add|ls|show|set|col add|rename|move|wip|rm|archive`; `aiplan card add|show|set|move|comment|link|ls|archive|restore`
(`card move K-3 doing [--after K-5]`). REST under `/api/boards` and `/api/cards`; the chat bridge has no route.

## Page
`/boards`, `/b/<space>/<board>`: columns and cards, filters and search, dragging with the mouse and the keyboard (a move is a `place` mark),
a card panel with fields and comments, a quick "add a card" at the column foot. Only `h()`/text, writes through `PLAN_WRITE`, no data in `style`,
CSP unchanged (D12: a review of the diff before the UI lands).

## Not in v1
Swimlanes, card types, checklists, attachments, automation rules, time tracking, a Kaiten import of boards.
