# Design: plan-snapshots

## Data

Migration `007_plan_snaps.sql` (additive; code of the previous version never reads it):

```sql
create table plan_snaps (id bigint generated always as identity primary key, uid text not null, plan_uid text not null, name text not null,
  at text not null, why text, structure text not null, rows text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);
create unique index plan_snaps_uid on plan_snaps (uid);
create unique index plan_snaps_name on plan_snaps (plan_uid, name);
-- append-only triggers and the plan_gen bump, as for the other journals
```

- `name`: 1–80 characters, no control characters; unique per plan forever (a removed or misnamed snapshot is superseded by a new name).
- `structure`: the export form of the plan's structure (`exportPlan(…, { structure: true })` without journals) — stage and track uids,
  so a rename is seen as a rename. Cross-plan "waits" keep `{ plan_uid, item_uid, addr }`.
- `rows`: the `rows` answer at the moment (dates, days, slack, critical, status, baseline dates), keyed by stage uid.
- `at`: the time of the snapshot (ISO, UTC); the plan's time zone is in the structure.

## Behaviour

- `snap`: the right to read the plan is enough to look; to make a snapshot — the plan owner, a co-owner or `PM` in its space (the same right
  as `rebaseline`). Several plans: all-or-nothing in one transaction; a name taken in any of them — `conflict` naming the plan.
- `snap diff a b`: `b` defaults to `now` (the current structure and rows). Stages are matched by uid. Output (JSON and a text form):
  `added`, `removed`, `renamed` (`from → to`), `changed` (per field: `dur`, `who`, `track`, `waits`, `after`, `title`), `moved`
  (start and end shift in working days, by the plan calendar), `status` (`planned → done` …). Cross-plan links compare by
  `item_uid`. Reuse the difference logic of `draft diff` where it fits.
- Visibility: as for `show` of the plan; a closed plan's snapshots stay readable.
- `export` and `sync` carry snapshots (sync by a new cursor `y`); a mirror stores them.

## Tests

Core: snapshot then change duration, add, remove and rename stages and a cross-plan wait → `diff` names each change; `diff` of two
snapshots; name unique per plan, same name in two plans fine; rights; append-only; multi-plan all-or-nothing. CLI round trip in
`plan.test.sh`; migration and schema tests.
