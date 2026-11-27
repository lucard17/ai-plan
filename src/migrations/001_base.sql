-- 001_base.sql — the base schema. Dates and uids are text (ISO, UTC, written by the code); journals are append-only
-- (triggers refuse UPDATE and DELETE). Later migrations are numbered from 002 and only add (see docs/model.md, "Migrations").
-- Foreign keys on current state are deferrable: renaming a plan or a person rewrites both sides in one transaction
-- (`set constraints all deferred`). Journals reference plans and stages by uid, never by a foreign key on a name.


create table plans (name text primary key, title text not null, goal text, baseline text, created_at text not null, note text, owner_user_id text, visibility text not null default 'shared', draft_of text, published_to text, source_uid text, publish_pending text, draft_src text, area text, mirror_of text, mirror_cursor text, mirror_at text, mirror_actor text, mirror_lost_at text, uid text, draft_of_uid text, inbox integer, agent text, agent_uid text, milestone text);

create table tracks (plan text not null references plans(name) deferrable initially immediate, key text not null, title text not null, color text, sort integer not null, uid text, removed_at text, removed_key text, draft_of_uid text, agent text, agent_uid text,
  primary key (plan, key));

create table items (plan text not null references plans(name) deferrable initially immediate, key text not null, track text not null, title text not null,
  dur integer not null check (dur >= 1), after text, note text, sort integer not null, who text, uid text, removed_at text, removed_key text, draft_of_uid text, track_uid text, who_uid text, unplanned integer, unplanned_why text, created_at text, unplanned_from text, no_est integer, agent text, agent_uid text, rollout_target integer, rollout_unit text,
  seq bigint generated always as identity,
  primary key (plan, key));

create table waits (plan text not null, key text not null, waits text not null, item_uid text, waits_uid text,
  primary key (plan, key, waits));

create table item_mr (plan text not null, key text not null, mr text not null, item_uid text,
  primary key (plan, key, mr));

create table events (id bigint generated always as identity primary key, plan text not null, at text not null, key text not null, ev text not null,
  mr text, why text, effect text, days integer, recorded_at text not null, actor_user_id text, via text, uid text, actor_agent text, plan_uid text, item_uid text, cost double precision);

create table days_off (day text primary key, why text);

create table people (key text primary key, name text not null, color text, sort integer not null, account_id text, email text, kind text not null default 'human', owner_key text, uid text);

create table people_off (person text not null references people(key) deferrable initially immediate, day text not null, why text, person_uid text,
  primary key (person, day));

create table logs (id bigint generated always as identity primary key, plan text not null, at text not null, item text, text text not null, mr text, who text,
  recorded_at text not null, actor_user_id text, via text, uid text, actor_agent text, remote_id integer, plan_uid text, item_uid text, who_uid text, unplanned_why text, unplanned_from text);

create table baselines (id bigint generated always as identity primary key, plan text not null, at text not null, why text not null, data text not null,
  recorded_at text not null, plan_uid text, keymap text);

create table plan_closes (id bigint generated always as identity primary key, plan text not null, at text not null,
  ev text not null check (ev in ('close', 'reopen')), why text not null, forced text, recorded_at text not null, actor_user_id text, via text, uid text, actor_agent text, plan_uid text);

create table event_fixes (id bigint generated always as identity primary key, uid text not null, event_uid text not null, plan text not null, plan_uid text not null,
  item_uid text not null, ev text not null check (ev in ('annul', 'at', 'restore')), at_new text, why text not null, at text not null,
  recorded_at text not null, actor_user_id text, via text, actor_agent text);

create table names (kind text not null check (kind in ('plan', 'item', 'track', 'person')), slug text not null, scope text not null default '',
  uid text not null, place text not null default 'local', "current" integer not null default 0, seen_at text not null, until text,
  seq bigint generated always as identity);

create table plan_parks (id bigint generated always as identity primary key, plan text not null, key text, at text not null,
  ev text not null check (ev in ('park', 'unpark')), why text, recorded_at text not null,
  actor_user_id text, via text, uid text not null, actor_agent text, plan_uid text, item_uid text, event_uid text);

create table questions (id bigint generated always as identity primary key, uid text not null, plan text not null, plan_uid text not null, n integer not null,
  item_uids text not null default '[]', item_keys text not null default '[]', text text not null, options text, rec text, cost text,
  to_uid text, to_key text not null, at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text, event_uid text, parts text);

create table question_events (id bigint generated always as identity primary key, uid text not null, question_uid text not null, plan text not null, plan_uid text not null,
  ev text not null check (ev in ('answer', 'drop', 'redirect')), text text, option integer, to_uid text, to_key text,
  at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text, reopen integer, parts text);

create table outcomes (id bigint generated always as identity primary key, uid text not null, n integer not null, title text not null, why text, metric text not null, unit text,
  kind text not null check (kind in ('value', 'ratio')), base double precision not null, base_total integer, base_at text, target double precision not null, target_total integer,
  better text not null check (better in ('less', 'more')), due text, every integer not null default 7, owner_user_id text,
  at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text, units integer);

create table outcome_marks (id bigint generated always as identity primary key, uid text not null, outcome_uid text not null, ev text not null check (ev in ('amend', 'close', 'reopen', 'link', 'unlink')),
  fields text, why text, item_uid text, at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create table outcome_points (id bigint generated always as identity primary key, uid text not null, outcome_uid text not null, value double precision not null, total integer, at text not null, source text not null,
  pilot_event_uid text, actor_user_id text, via text, actor_agent text);

create table outcome_units (id bigint generated always as identity primary key, uid text not null, point_uid text not null, outcome_uid text not null, key text not null,
  title text, status text not null check (status in ('done', 'todo')), item_uid text);

create table outcome_unit_marks (id bigint generated always as identity primary key, uid text not null, outcome_uid text not null, key text not null,
  ev text not null check (ev in ('skip', 'unskip')), why text, at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create table outcome_state_marks (id bigint generated always as identity primary key, uid text not null, outcome_uid text not null,
  ev text not null check (ev in ('reach', 'cancel', 'pause', 'resume', 'reopen')), why text, due text, at text not null,
  recorded_at text not null, actor_user_id text, via text, actor_agent text);

create table access_grants (id bigint generated always as identity primary key, uid text not null, account_id text not null, ev text not null check (ev in ('grant', 'revoke')),
  why text not null, at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create table access_marks (id bigint generated always as identity primary key, uid text not null, ev text not null check (ev in ('on', 'off')),
  why text not null, at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create table item_now (id bigint generated always as identity primary key, uid text not null, plan text not null, plan_uid text not null, item_uid text not null, key text not null,
  text text, "by" text, held text, at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create table pilots (id bigint generated always as identity primary key, uid text not null, plan text not null, plan_uid text not null, n integer not null, item_uid text not null, item_key text not null,
  title text not null, place text, next text, criterion text, since text not null, at text not null, recorded_at text not null,
  actor_user_id text, via text, actor_agent text, from_uid text, target integer, unit text, thresholds text);

create table pilot_events (id bigint generated always as identity primary key, uid text not null, pilot_uid text not null, plan text not null, plan_uid text not null,
  ev text not null check (ev in ('check', 'accept', 'rollback', 'extend')), text text, next text, to_uid text,
  at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text, covered integer, total integer, metrics text);

create table pilot_marks (id bigint generated always as identity primary key, uid text not null, pilot_uid text not null, plan text not null, plan_uid text not null,
  ev text not null check (ev in ('pause', 'resume', 'next', 'amend', 'reopen')), why text, next text, fields text, to_uid text,
  at text not null, recorded_at text not null, actor_user_id text, via text, actor_agent text);

create view events_live as
    select e.id, e.plan, coalesce((select f.at_new from event_fixes f where f.event_uid = e.uid and f.ev = 'at' order by f.id desc limit 1), e.at) as at,
        e.key, e.ev, e.mr, e.why, e.effect, e.days, e.recorded_at, e.actor_user_id, e.via, e.uid, e.actor_agent, e.plan_uid, e.item_uid, e.cost
    from events e
    where coalesce((select f.ev from event_fixes f where f.event_uid = e.uid and f.ev in ('annul', 'restore') order by f.id desc limit 1), '') <> 'annul';

create unique index plans_uid on plans (uid);
create unique index tracks_uid on tracks (uid);
create unique index items_uid on items (uid);
create index items_track_uid on items (track_uid);
create unique index items_seq on items (seq);
create index items_who_uid on items (who_uid);
create index waits_item_uid on waits (item_uid);
create index waits_waits_uid on waits (waits_uid);
create index item_mr_item_uid on item_mr (item_uid);
create unique index events_uid on events (uid);
create index events_plan_uid on events (plan_uid);
create index events_item_uid on events (item_uid);
create unique index people_uid on people (uid);
create unique index people_account on people (account_id) where account_id is not null;
create index people_off_person_uid on people_off (person_uid);
create unique index logs_uid on logs (uid);
create index logs_plan_uid on logs (plan_uid);
create index logs_item_uid on logs (item_uid);
create unique index plan_closes_uid on plan_closes (uid);
create unique index event_fixes_uid on event_fixes (uid);
create index event_fixes_event on event_fixes (event_uid);
create index names_slug on names (kind, scope, slug);
create index names_uid on names (uid);
create unique index names_seq on names (seq);
create unique index plan_parks_uid on plan_parks (uid);
create unique index questions_uid on questions (uid);
create unique index questions_n on questions (plan_uid, n);
create index questions_plan on questions (plan_uid);
create index questions_event on questions (event_uid);
create unique index question_events_uid on question_events (uid);
create index question_events_q on question_events (question_uid);
create index question_events_closed on question_events (question_uid) where ev in ('answer', 'drop');
create unique index outcomes_uid on outcomes (uid);
create unique index outcomes_n on outcomes (n);
create unique index outcome_marks_uid on outcome_marks (uid);
create index outcome_marks_outcome on outcome_marks (outcome_uid);
create unique index outcome_points_uid on outcome_points (uid);
create index outcome_points_outcome on outcome_points (outcome_uid);
create unique index outcome_units_uid on outcome_units (uid);
create index outcome_units_point on outcome_units (point_uid);
create index outcome_units_outcome on outcome_units (outcome_uid);
create unique index outcome_unit_marks_uid on outcome_unit_marks (uid);
create index outcome_unit_marks_outcome on outcome_unit_marks (outcome_uid);
create unique index outcome_state_marks_uid on outcome_state_marks (uid);
create index outcome_state_marks_outcome on outcome_state_marks (outcome_uid);
create unique index access_grants_uid on access_grants (uid);
create index access_grants_user on access_grants (account_id, id);
create unique index access_marks_uid on access_marks (uid);
create unique index item_now_uid on item_now (uid);
create index item_now_item on item_now (item_uid);
create index item_now_plan on item_now (plan_uid);
create unique index pilots_uid on pilots (uid);
create unique index pilots_n on pilots (plan_uid, n);
create index pilots_item on pilots (item_uid);
create index pilots_plan on pilots (plan_uid);
create unique index pilot_events_uid on pilot_events (uid);
create index pilot_events_p on pilot_events (pilot_uid);
create index pilot_events_plan on pilot_events (plan_uid);
create unique index pilot_events_closed on pilot_events (pilot_uid) where ev in ('accept', 'rollback', 'extend');
create unique index pilot_marks_uid on pilot_marks (uid);
create index pilot_marks_p on pilot_marks (pilot_uid);
create index pilot_marks_plan on pilot_marks (plan_uid);

create function plan_journal_append_only() returns trigger language plpgsql as $fn$
begin
    raise exception '%', tg_argv[0];
end;
$fn$;

create trigger events_no_update before update on events for each row execute function plan_journal_append_only('events: journal is append-only');
create trigger events_no_delete before delete on events for each row execute function plan_journal_append_only('events: journal is append-only');
create trigger logs_no_update before update on logs for each row execute function plan_journal_append_only('logs: journal is append-only');
create trigger logs_no_delete before delete on logs for each row execute function plan_journal_append_only('logs: journal is append-only');
create trigger baselines_no_update before update on baselines for each row execute function plan_journal_append_only('baselines: append-only');
create trigger plan_closes_no_update before update on plan_closes for each row execute function plan_journal_append_only('plan_closes: journal is append-only');
create trigger plan_closes_no_delete before delete on plan_closes for each row execute function plan_journal_append_only('plan_closes: journal is append-only');
create trigger event_fixes_append_update before update on event_fixes for each row execute function plan_journal_append_only('event_fixes: journal is append-only');
create trigger event_fixes_append_delete before delete on event_fixes for each row execute function plan_journal_append_only('event_fixes: journal is append-only');
create trigger plan_parks_no_update before update on plan_parks for each row execute function plan_journal_append_only('plan_parks: journal is append-only');
create trigger plan_parks_no_delete before delete on plan_parks for each row execute function plan_journal_append_only('plan_parks: journal is append-only');
create trigger questions_no_update before update on questions for each row execute function plan_journal_append_only('questions: journal is append-only');
create trigger questions_no_delete before delete on questions for each row execute function plan_journal_append_only('questions: journal is append-only');
create trigger question_events_no_update before update on question_events for each row execute function plan_journal_append_only('question_events: journal is append-only');
create trigger question_events_no_delete before delete on question_events for each row execute function plan_journal_append_only('question_events: journal is append-only');
create trigger outcomes_append_update before update on outcomes for each row execute function plan_journal_append_only('outcomes: journal is append-only');
create trigger outcomes_append_delete before delete on outcomes for each row execute function plan_journal_append_only('outcomes: journal is append-only');
create trigger outcome_marks_append_update before update on outcome_marks for each row execute function plan_journal_append_only('outcome_marks: journal is append-only');
create trigger outcome_marks_append_delete before delete on outcome_marks for each row execute function plan_journal_append_only('outcome_marks: journal is append-only');
create trigger outcome_points_append_update before update on outcome_points for each row execute function plan_journal_append_only('outcome_points: journal is append-only');
create trigger outcome_points_append_delete before delete on outcome_points for each row execute function plan_journal_append_only('outcome_points: journal is append-only');
create trigger outcome_units_append_update before update on outcome_units for each row execute function plan_journal_append_only('outcome_units: journal is append-only');
create trigger outcome_units_append_delete before delete on outcome_units for each row execute function plan_journal_append_only('outcome_units: journal is append-only');
create trigger outcome_unit_marks_append_update before update on outcome_unit_marks for each row execute function plan_journal_append_only('outcome_unit_marks: journal is append-only');
create trigger outcome_unit_marks_append_delete before delete on outcome_unit_marks for each row execute function plan_journal_append_only('outcome_unit_marks: journal is append-only');
create trigger outcome_state_marks_append_update before update on outcome_state_marks for each row execute function plan_journal_append_only('outcome_state_marks: journal is append-only');
create trigger outcome_state_marks_append_delete before delete on outcome_state_marks for each row execute function plan_journal_append_only('outcome_state_marks: journal is append-only');
create trigger access_grants_append_update before update on access_grants for each row execute function plan_journal_append_only('access_grants: journal is append-only');
create trigger access_grants_append_delete before delete on access_grants for each row execute function plan_journal_append_only('access_grants: journal is append-only');
create trigger access_marks_append_update before update on access_marks for each row execute function plan_journal_append_only('access_marks: journal is append-only');
create trigger access_marks_append_delete before delete on access_marks for each row execute function plan_journal_append_only('access_marks: journal is append-only');
create trigger item_now_no_update before update on item_now for each row execute function plan_journal_append_only('item_now: journal is append-only');
create trigger item_now_no_delete before delete on item_now for each row execute function plan_journal_append_only('item_now: journal is append-only');
create trigger pilots_no_update before update on pilots for each row execute function plan_journal_append_only('pilots: journal is append-only');
create trigger pilots_no_delete before delete on pilots for each row execute function plan_journal_append_only('pilots: journal is append-only');
create trigger pilot_events_no_update before update on pilot_events for each row execute function plan_journal_append_only('pilot_events: journal is append-only');
create trigger pilot_events_no_delete before delete on pilot_events for each row execute function plan_journal_append_only('pilot_events: journal is append-only');
create trigger pilot_marks_append_update before update on pilot_marks for each row execute function plan_journal_append_only('pilot_marks: journal is append-only');
create trigger pilot_marks_append_delete before delete on pilot_marks for each row execute function plan_journal_append_only('pilot_marks: journal is append-only');

-- ── cards: a mirror of an external card (Kaiten) linked to stages; links are by uid, no foreign keys ──
create table cards (id bigint generated always as identity primary key, uid text not null, n integer not null, source text not null, ext_id text not null,
  url text, created_at text not null);

create table card_snaps (id bigint generated always as identity primary key, card_uid text not null, at text not null, title text, type text, board text,
  "column" text, state text check (state is null or state in ('queued', 'in_progress', 'done')), members text, due text, src_updated_at text,
  via text not null check (via in ('link', 'poll', 'hook')));

create table item_cards (id bigint generated always as identity primary key, uid text not null, item_uid text not null, card_uid text, at text not null, why text,
  recorded_at text not null, actor_user_id text, via text, actor_agent text);

create table card_links (id bigint generated always as identity primary key, card_uid text not null, ext_link_id text, at text not null,
  state text not null check (state in ('set', 'failed', 'removed')), error text);

create unique index cards_uid on cards (uid);
create unique index cards_n on cards (n);
create unique index cards_ext on cards (source, ext_id);
create index card_snaps_card on card_snaps (card_uid, id);
create unique index item_cards_uid on item_cards (uid);
create index item_cards_item on item_cards (item_uid, id);
create index card_links_card on card_links (card_uid);

create trigger cards_append_update before update on cards for each row execute function plan_journal_append_only('cards: journal is append-only');
create trigger cards_append_delete before delete on cards for each row execute function plan_journal_append_only('cards: journal is append-only');
create trigger card_snaps_append_update before update on card_snaps for each row execute function plan_journal_append_only('card_snaps: journal is append-only');
create trigger card_snaps_append_delete before delete on card_snaps for each row execute function plan_journal_append_only('card_snaps: journal is append-only');
create trigger item_cards_append_update before update on item_cards for each row execute function plan_journal_append_only('item_cards: journal is append-only');
create trigger item_cards_append_delete before delete on item_cards for each row execute function plan_journal_append_only('item_cards: journal is append-only');
create trigger card_links_append_update before update on card_links for each row execute function plan_journal_append_only('card_links: journal is append-only');
create trigger card_links_append_delete before delete on card_links for each row execute function plan_journal_append_only('card_links: journal is append-only');

-- ── database generation: any write by any connection bumps plan_gen.n; the core drops its view cache when it changes.
-- Statement triggers on every table; a rollback rolls the counter back too. plan_gen itself and plan_schema are not counted ──
create table plan_gen (id int primary key check (id = 1), n bigint not null);
insert into plan_gen values (1, 0);

create function plan_gen_bump() returns trigger language plpgsql as $fn$
begin
    update plan_gen set n = n + 1 where id = 1;
    return null;
end;
$fn$;

create trigger plans_gen after insert or update or delete on plans for each statement execute function plan_gen_bump();
create trigger tracks_gen after insert or update or delete on tracks for each statement execute function plan_gen_bump();
create trigger items_gen after insert or update or delete on items for each statement execute function plan_gen_bump();
create trigger waits_gen after insert or update or delete on waits for each statement execute function plan_gen_bump();
create trigger item_mr_gen after insert or update or delete on item_mr for each statement execute function plan_gen_bump();
create trigger events_gen after insert or update or delete on events for each statement execute function plan_gen_bump();
create trigger days_off_gen after insert or update or delete on days_off for each statement execute function plan_gen_bump();
create trigger people_gen after insert or update or delete on people for each statement execute function plan_gen_bump();
create trigger people_off_gen after insert or update or delete on people_off for each statement execute function plan_gen_bump();
create trigger logs_gen after insert or update or delete on logs for each statement execute function plan_gen_bump();
create trigger baselines_gen after insert or update or delete on baselines for each statement execute function plan_gen_bump();
create trigger plan_closes_gen after insert or update or delete on plan_closes for each statement execute function plan_gen_bump();
create trigger event_fixes_gen after insert or update or delete on event_fixes for each statement execute function plan_gen_bump();
create trigger names_gen after insert or update or delete on names for each statement execute function plan_gen_bump();
create trigger plan_parks_gen after insert or update or delete on plan_parks for each statement execute function plan_gen_bump();
create trigger questions_gen after insert or update or delete on questions for each statement execute function plan_gen_bump();
create trigger question_events_gen after insert or update or delete on question_events for each statement execute function plan_gen_bump();
create trigger outcomes_gen after insert or update or delete on outcomes for each statement execute function plan_gen_bump();
create trigger outcome_marks_gen after insert or update or delete on outcome_marks for each statement execute function plan_gen_bump();
create trigger outcome_points_gen after insert or update or delete on outcome_points for each statement execute function plan_gen_bump();
create trigger outcome_units_gen after insert or update or delete on outcome_units for each statement execute function plan_gen_bump();
create trigger outcome_unit_marks_gen after insert or update or delete on outcome_unit_marks for each statement execute function plan_gen_bump();
create trigger outcome_state_marks_gen after insert or update or delete on outcome_state_marks for each statement execute function plan_gen_bump();
create trigger access_grants_gen after insert or update or delete on access_grants for each statement execute function plan_gen_bump();
create trigger access_marks_gen after insert or update or delete on access_marks for each statement execute function plan_gen_bump();
create trigger item_now_gen after insert or update or delete on item_now for each statement execute function plan_gen_bump();
create trigger pilots_gen after insert or update or delete on pilots for each statement execute function plan_gen_bump();
create trigger pilot_events_gen after insert or update or delete on pilot_events for each statement execute function plan_gen_bump();
create trigger pilot_marks_gen after insert or update or delete on pilot_marks for each statement execute function plan_gen_bump();
create trigger cards_gen after insert or update or delete on cards for each statement execute function plan_gen_bump();
create trigger card_snaps_gen after insert or update or delete on card_snaps for each statement execute function plan_gen_bump();
create trigger item_cards_gen after insert or update or delete on item_cards for each statement execute function plan_gen_bump();
create trigger card_links_gen after insert or update or delete on card_links for each statement execute function plan_gen_bump();

-- ── schema version (aiplan migrate writes it as well; a repeat does not conflict) ──
create table if not exists plan_schema (version integer primary key, applied_at text not null);
insert into plan_schema values (1, to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) on conflict (version) do nothing;