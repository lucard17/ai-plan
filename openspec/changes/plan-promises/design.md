# Design: promises

## Data — migration `009_promises.sql`, CODE_VERSION 9

```sql
create table promises (id bigint generated always as identity primary key, uid text not null,
  target_type text not null check (target_type in ('plan', 'stage', 'question')), target_uid text not null, plan_uid text not null,
  hours numeric check (hours is null or (hours > 0 and hours <= 10000)),
  due text,              -- an ISO moment with its offset: "2026-12-15T18:00:00+03:00"
  due_tz text,           -- the IANA zone the person meant ("Europe/Moscow"); shown next to the time
  why text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);
create unique index promises_uid on promises (uid);
create index promises_target on promises (target_uid, id);
create index promises_plan on promises (plan_uid, id);
```

Append-only triggers and the `plan_gen` bump trigger exactly as in `006_ext_refs.sql`. Only adds a table: the code of the
previous version never reads it (rollback = the previous image). `hours` is null for a question (checked in the core, not in SQL).

- **Current promise** of a target = its last row. Both `hours` and `due` null = withdrawn (the target has no promise).
- **A field not given keeps its value**: `promise x --hours 6` after `--due …` keeps the due; the core copies the previous values
  into the new row, so the last row is always complete.
- `why` is required (as for every structure change); `add` / `init` / `ask` with `--hours`/`--due` write `why = "set at creation"`.

## Parsing `<when>` (core, one function `parseDue(text, tz = PLAN_TZ)`)

| Input | Meaning |
|---|---|
| `2026-12-15 18:00` | 18:00 in the plan zone (`PLAN_TZ`) |
| `2026-12-15 18:00 Europe/Moscow` | 18:00 in that zone; `due_tz` = it |
| `2026-12-15T18:00+03:00` / `…Z` | that moment; `due_tz` = PLAN_TZ (shown in the plan zone) |
| `2026-12-15` | the end of that day in the plan zone: stored as `2026-12-15T23:59:00<offset>` |
| `none` | withdraw this field |

Anything else, an unknown zone, or a moment before 2000 — `invalid` with the accepted forms in the message. Uses `tzMs` from
`src/tz.mjs` (DST-safe) generalised to a zone argument.

## Rights

`promise` is a structure command for plans and stages (`STRUCT_CMDS`: plan owner, co-owner or the `structure` right — like
`set`). For a question: its author, its addressee or whoever may change the plan's structure. A bot: as any actor, under its lead.

## Hanging rows (core `hanging`, after the "remaining overdue" check and before the "cut" check)

Let `F` = the forecast end day of a stage (`iso(r.end)`, a working day; the stage is done by the end of it), `P` = its promise
moment, `now` = the current moment, `Pday` = the day of `P` in the plan zone.

1. Stage not done and `P < now` → `late`, `since = Pday`, why `promised <dd.mm HH:MM zone>, not done`, extra `promise`.
2. Else stage not done and `F > Pday` → `late`, `since = today`, why `forecast <dd.mm>, promised <dd.mm HH:MM zone>`, extra `promise`.
3. Plan: not closed, has a promise, the latest forecast end of its not-done stages `> Pday` (or `P < now` with not-done stages)
   → one row with `key: null`, `kind: "late"`, `planLevel: true`, the same wording with "plan". The page shows it as a plan row
   (no stage link); "For me" shows it to the plan owner and co-owners.
4. Question open with `due < now`: its existing `owner` row gets `overdue: true` and why prefixed with `decide by <dd.mm HH:MM> — overdue`.

`extra.promise = { due, due_tz, hours, by: "<dd.mm HH:MM zone>" }`. A parked stage: only rule 1 (a promise passed) applies.
The zone label: the short name from `Intl` (`MSK`, `UTC+3` when there is none).

## View and export

- Stage in the view: `promise: { hours, due, due_tz } | undefined`, `promiseLate: "forecast" | "passed" | undefined`.
  Plan view: `promise` of the plan, `hours: { open, all }` — the sums over stages with hours.
- Stage panel (UI): a line "promised 15.12 18:00 MSK · 6 h" (red when late) and the history under "Promise history" in the
  journal section. Gantt: a thin vertical tick at the promise moment on the stage row (red if the forecast is later).
- `show`: the current promise and its history. `export`: `promises: [...]` — all rows of the plan (with `target_type`,
  `target_uid`); `import` replays them; `sync?after=` carries new rows. Mirror: loads them like other journals.

## Not changed

The forecast, the critical path, the baseline and `dur` are unchanged; hours never move dates.
