-- additive
-- 003_spaces.sql — spaces above plans: a tree (address root/team/…), a journal of role grants and a journal of changes of a space.
-- Only adds objects and one nullable column, so code of the previous version keeps working on the database: it never reads them, and
-- a plan with space_uid null (a plan the old code created after this migration) belongs to the root space.

create table spaces (uid text primary key, key text not null, parent_uid text references spaces(uid), title text not null, note text,
  visibility text not null default 'open' check (visibility in ('open', 'closed')), owner_user_id text, created_at text not null,
  removed_at text, removed_key text);

-- the key is unique among living siblings; the root (parent null) is the only living space with parent null
create unique index spaces_sibling_key on spaces (parent_uid, key) where removed_at is null and parent_uid is not null;
create unique index spaces_one_root on spaces ((1)) where parent_uid is null;
create index spaces_parent on spaces (parent_uid);

insert into spaces (uid, key, parent_uid, title, created_at) values ('00000000-0000-4000-8000-000000000001', 'root', null, 'Root', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

alter table plans add column space_uid text references spaces(uid);
create index plans_space on plans (space_uid);

create table space_grants (id bigint generated always as identity primary key, uid text not null, space_uid text not null,
  person_uid text not null, role text not null check (role in ('reader', 'DEV', 'PM', 'writer', 'admin')),
  ev text not null check (ev in ('grant', 'revoke')), why text not null, at text not null, recorded_at text not null,
  actor_user_id text, via text, actor_agent text);
create unique index space_grants_uid on space_grants (uid);
create index space_grants_space on space_grants (space_uid, person_uid, id);
create index space_grants_person on space_grants (person_uid, id);

create table space_marks (id bigint generated always as identity primary key, uid text not null, space_uid text not null,
  ev text not null check (ev in ('close', 'open', 'rename', 'move', 'remove')), value text, why text not null, at text not null, recorded_at text not null,
  actor_user_id text, via text, actor_agent text);
create unique index space_marks_uid on space_marks (uid);
create index space_marks_space on space_marks (space_uid, id);

create trigger space_grants_append_update before update on space_grants for each row execute function plan_journal_append_only('space_grants: journal is append-only');
create trigger space_grants_append_delete before delete on space_grants for each row execute function plan_journal_append_only('space_grants: journal is append-only');
create trigger space_marks_append_update before update on space_marks for each row execute function plan_journal_append_only('space_marks: journal is append-only');
create trigger space_marks_append_delete before delete on space_marks for each row execute function plan_journal_append_only('space_marks: journal is append-only');

-- database generation (as in 001): a write bumps plan_gen.n, so every connection drops its cached views and rights
create trigger spaces_gen after insert or update or delete on spaces for each statement execute function plan_gen_bump();
create trigger space_grants_gen after insert or update or delete on space_grants for each statement execute function plan_gen_bump();
create trigger space_marks_gen after insert or update or delete on space_marks for each statement execute function plan_gen_bump();
