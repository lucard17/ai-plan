# Kanban: space boards with their own columns

Comes after spaces (`plan-spaces`): a board lives in a space and takes its rights and visibility from it.

## Why
A stage's status today is four base values derived from events: planned → in progress (`start`/`mr`) → deployed (`deployed`,
pilots) → done (`done --effect`), plus "waits" (`wait`, a question). That is too little to run work in different areas each in its
own way: a team needs "review" and "on staging", a personal board needs "today" and "later". Kanban is **a flexible stage status,
its own on each board**, changed by dragging.

## What changes
- **A board** is an entity of a space: a name, an ordered set of columns, which plans (or the whole space) it collects, filters.
- **A column** is a substatus inside a base status: each column has one base status (`plan | progress | observe | done`); a base
  status may have several columns ("review", "on staging" — inside "in progress"). Each base status has exactly one default column.
- **A stage on a board** is the stage's column on that board (a journal of moves). One stage may stand on several boards — in
  different columns. A stage without a mark on a board is in the default column of its base status.
- **Dragging** inside a base status only changes the column on this board. Across a status boundary it also writes a stage event:
  into "in progress" — `start`, into "deployed" — `deployed`, into "done" — `done` with a required effect (a form), back into
  "planned" — refused (events are not rolled back). Rights are those of a stage event.
- Gantt, Hanging, reports and hooks stay as they were: they read the base status from events.
- **History of moves:** every move of a card is kept; an edit is a fix record to a move (another time, another column, annulment)
  with a reason and an author, the journal is not rewritten. A fix of a move across a status boundary fixes its stage event in the
  same step — through the common event fix mechanism (`fix-event`).
- **The "edit history" right** on a board is a separate right (the spaces rights model): whoever has it may edit any moves on this
  board and the events tied to them.

## Not included (maybe later)
- A priority queue inside a column, work-in-progress limits per column or per person.

## Open questions (decided together with the spaces model)
- Who edits a board: the space owner or any member with a write right in it.
- A board "over the whole space" — whether it includes nested spaces.
- A board of a personal space in the local base — the same code, its own storage place.
