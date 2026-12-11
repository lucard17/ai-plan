-- additive
-- 007_plan_snaps.sql — named plan snapshots (aiplan snap): the plan's structure and rows at a moment, under a name. A name is unique
-- per plan forever (the unique index on (plan_uid, name)): a removed or misnamed snapshot is superseded by a new name. An append-only
-- journal like the others: a snapshot is never re-taken under the same name, a mistake is a new name. Only adds a table: code of the
-- previous version never reads it.

create table plan_snaps (id bigint generated always as identity primary key, uid text not null, plan_uid text not null, name text not null,
  at text not null, why text, structure text not null, rows text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create unique index plan_snaps_uid on plan_snaps (uid);
create unique index plan_snaps_name on plan_snaps (plan_uid, name);

-- append-only (as in 001 and 005)
create trigger plan_snaps_append_update before update on plan_snaps for each row execute function plan_journal_append_only('plan_snaps: journal is append-only');
create trigger plan_snaps_append_delete before delete on plan_snaps for each row execute function plan_journal_append_only('plan_snaps: journal is append-only');

-- database generation (as in 001 and 005): a write bumps plan_gen.n, so every connection drops its cached views
create trigger plan_snaps_gen after insert or update or delete on plan_snaps for each statement execute function plan_gen_bump();