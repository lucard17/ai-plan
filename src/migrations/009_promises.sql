-- additive
-- 009_promises.sql — promises: the effort in hours and a promised deadline with its time zone, of a plan, a stage or a question.
-- The last record of a target is its current promise; a record with both fields empty withdraws it; the earlier ones are its history
-- ("the promise was moved from 15.12 18:00 to 17.12 12:00, why: …"). A field not given keeps its value: the core copies the previous
-- values into the new row, so the last row is always complete. Append-only like the others: a promise is never re-pointed, a mistake
-- is fixed by a new record. Only adds a table: code of the previous version never reads it.

create table promises (id bigint generated always as identity primary key, uid text not null,
  target_type text not null check (target_type in ('plan', 'stage', 'question')), target_uid text not null, plan_uid text not null,
  hours numeric check (hours is null or (hours > 0 and hours <= 10000)),
  due text,              -- an ISO moment with its offset: "2026-12-15T18:00:00+03:00"
  due_tz text,           -- the IANA zone the person meant ("Europe/Moscow"); shown next to the time
  why text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create unique index promises_uid on promises (uid);
create index promises_target on promises (target_uid, id);
create index promises_plan on promises (plan_uid, id);

-- append-only (as in 001 and 005)
create trigger promises_append_update before update on promises for each row execute function plan_journal_append_only('promises: journal is append-only');
create trigger promises_append_delete before delete on promises for each row execute function plan_journal_append_only('promises: journal is append-only');

-- database generation (as in 001 and 005): a write bumps plan_gen.n, so every connection drops its cached views
create trigger promises_gen after insert or update or delete on promises for each statement execute function plan_gen_bump();