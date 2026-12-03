-- additive
-- 002_co_owners.sql — co-owners of a plan: a journal of grants and revocations (append-only). The current co-owners of a plan are
-- the accounts whose last entry for it is 'grant'. An empty table changes nothing: a plan has its single owner, as before.
-- Only adds a table, so code of the previous version keeps working on the database (it never reads this table).

create table plan_owner_marks (id bigint generated always as identity primary key, uid text not null, plan_uid text not null, account_id text not null,
  ev text not null check (ev in ('grant', 'revoke')), why text not null, at text not null, recorded_at text not null,
  actor_user_id text, via text, actor_agent text);

create unique index plan_owner_marks_uid on plan_owner_marks (uid);
create index plan_owner_marks_plan on plan_owner_marks (plan_uid, account_id, id);
create index plan_owner_marks_account on plan_owner_marks (account_id);

create trigger plan_owner_marks_append_update before update on plan_owner_marks for each row execute function plan_journal_append_only('plan_owner_marks: journal is append-only');
create trigger plan_owner_marks_append_delete before delete on plan_owner_marks for each row execute function plan_journal_append_only('plan_owner_marks: journal is append-only');

-- database generation (as in 001): a write bumps plan_gen.n, so every connection drops its cached views and rights
create trigger plan_owner_marks_gen after insert or update or delete on plan_owner_marks for each statement execute function plan_gen_bump();
