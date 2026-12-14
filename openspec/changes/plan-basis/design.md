# Design: basis

## Data — migration `011_basis.sql`, CODE_VERSION 11

- `events`: `basis text check (basis is null or length(basis) between 1 and 500)`. Additive; code of the previous version ignores it.
- No new table, no change to the status fold: `basis` never affects scheduling or rights.

## Core

- The event insert accepts `basis` (trimmed; empty string → refused `invalid`; longer than 500 → refused `invalid`) for every event
  kind that already accepts free text (`why`/`effect`). Kinds that take no text (if any) refuse it with `invalid`.
- `show` and the journal of a stage list `basis` with the entry; `rows` carries `basis` of the last event of the stage as
  `lastBasis`; reports and `export` carry it; `import`/`sync` read it back (older exports without it import as before).

## CLI / REST

- `--basis` flag on the event commands listed in proposal.md; the value is a single string (a flag without a value → usage error).
- REST: event body field `basis` (string), validated like in the core.

## Page

- Journal line of the stage panel: "· basis: <link|text>". A value starting with `http://` or `https://` is a link (rel
  noopener, new tab); anything else — escaped text. Never rendered as HTML.

## Tests

- Core: event with and without basis; empty and 501-char basis refused; fold unchanged.
- CLI: `done --basis`, `accept --basis`, `show` prints it; import of an old export.
- Page (browser): the link and the plain text render, `<script>` in a basis is shown as text.
