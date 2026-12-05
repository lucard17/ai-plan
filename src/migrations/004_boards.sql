-- additive
-- 004_boards.sql — boards and board cards (plan-kanban): a card is its own entity with the board's own columns. Everything is an append-only journal,
-- the current state is folded from the marks in journal order. Only adds tables: code of the previous version never reads them.

create table boards (id bigint generated always as identity primary key, uid text not null, space_uid text not null, key text not null,
  created_at text not null, actor_user_id text, via text, actor_agent text);
create table board_marks (id bigint generated always as identity primary key, uid text not null, board_uid text not null,
  ev text not null check (ev in ('title', 'col-add', 'col-rename', 'col-move', 'col-wip', 'col-rm', 'archive', 'restore')), value text, why text,
  at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create table kcards (id bigint generated always as identity primary key, uid text not null, n integer not null, board_uid text not null,
  created_at text not null, actor_user_id text, via text, actor_agent text);
create table kcard_marks (id bigint generated always as identity primary key, uid text not null, kcard_uid text not null,
  ev text not null check (ev in ('title', 'body', 'assignee', 'due', 'labels', 'place', 'stage', 'mirror', 'archive', 'restore')), value text, why text,
  at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);
create table kcard_comments (id bigint generated always as identity primary key, uid text not null, kcard_uid text not null, text text not null,
  at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create unique index boards_uid on boards (uid);
create unique index boards_key on boards (space_uid, key);
create unique index board_marks_uid on board_marks (uid);
create index board_marks_board on board_marks (board_uid, id);
create unique index kcards_uid on kcards (uid);
create unique index kcards_n on kcards (n);
create index kcards_board on kcards (board_uid, id);
create unique index kcard_marks_uid on kcard_marks (uid);
create index kcard_marks_card on kcard_marks (kcard_uid, id);
create unique index kcard_comments_uid on kcard_comments (uid);
create index kcard_comments_card on kcard_comments (kcard_uid, id);

create trigger boards_append_update before update on boards for each row execute function plan_journal_append_only('boards: journal is append-only');
create trigger boards_append_delete before delete on boards for each row execute function plan_journal_append_only('boards: journal is append-only');
create trigger board_marks_append_update before update on board_marks for each row execute function plan_journal_append_only('board_marks: journal is append-only');
create trigger board_marks_append_delete before delete on board_marks for each row execute function plan_journal_append_only('board_marks: journal is append-only');
create trigger kcards_append_update before update on kcards for each row execute function plan_journal_append_only('kcards: journal is append-only');
create trigger kcards_append_delete before delete on kcards for each row execute function plan_journal_append_only('kcards: journal is append-only');
create trigger kcard_marks_append_update before update on kcard_marks for each row execute function plan_journal_append_only('kcard_marks: journal is append-only');
create trigger kcard_marks_append_delete before delete on kcard_marks for each row execute function plan_journal_append_only('kcard_marks: journal is append-only');
create trigger kcard_comments_append_update before update on kcard_comments for each row execute function plan_journal_append_only('kcard_comments: journal is append-only');
create trigger kcard_comments_append_delete before delete on kcard_comments for each row execute function plan_journal_append_only('kcard_comments: journal is append-only');

-- database generation (as in 001): a write bumps plan_gen.n, so every connection drops its cached views
create trigger boards_gen after insert or update or delete on boards for each statement execute function plan_gen_bump();
create trigger board_marks_gen after insert or update or delete on board_marks for each statement execute function plan_gen_bump();
create trigger kcards_gen after insert or update or delete on kcards for each statement execute function plan_gen_bump();
create trigger kcard_marks_gen after insert or update or delete on kcard_marks for each statement execute function plan_gen_bump();
create trigger kcard_comments_gen after insert or update or delete on kcard_comments for each statement execute function plan_gen_bump();
