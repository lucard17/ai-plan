-- additive
-- 006_ext_refs.sql — external references (aiplan ext-refs): (kind, ext_id) → target (a plan, a stage or a board card) by uid. One external id
-- points to at most one target, forever (the unique index on (kind, ext_id)); a removed target stays referenced and is returned with its
-- removed state, so a retry never re-creates something that was deliberately removed. An append-only journal like the others: a reference is
-- never re-pointed, a mistake is fixed by a new external id. Only adds a table: code of the previous version never reads it.

create table ext_refs (id bigint generated always as identity primary key, uid text not null, kind text not null, ext_id text not null,
  target_type text not null check (target_type in ('plan', 'stage', 'kcard')), target_uid text not null,
  recorded_at text not null, actor_user_id text, via text, actor_agent text);

create unique index ext_refs_uid on ext_refs (uid);
create unique index ext_refs_ext on ext_refs (kind, ext_id);
create index ext_refs_target on ext_refs (target_uid);

-- append-only (as in 001 and 005)
create trigger ext_refs_append_update before update on ext_refs for each row execute function plan_journal_append_only('ext_refs: journal is append-only');
create trigger ext_refs_append_delete before delete on ext_refs for each row execute function plan_journal_append_only('ext_refs: journal is append-only');

-- database generation (as in 001 and 005): a write bumps plan_gen.n, so every connection drops its cached views
create trigger ext_refs_gen after insert or update or delete on ext_refs for each statement execute function plan_gen_bump();