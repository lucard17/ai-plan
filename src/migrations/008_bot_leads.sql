-- additive
-- 008_bot_leads.sql — the lead journal of bots (plan-bot-reader): a bot acts through a person (its lead) and its right is never more
-- than the lead's. The row is appended when a bot comes with a lead different from its last one (or there is none yet), so the journal
-- tells whom a bot worked under at any moment: a view names the lead of an entry as of the entry's time (the last row with
-- since <= the entry's recorded_at). Append-only like the others: a lead change is a new row, a mistake is another change.
-- Only adds a table: code of the previous version never reads it.

create table bot_leads (id bigint generated always as identity primary key, bot_user_id text not null, lead_user_id text not null,
  since text not null, recorded_at text not null);

create index bot_leads_bot on bot_leads (bot_user_id, id);

-- append-only (as in 001 and 005)
create trigger bot_leads_append_update before update on bot_leads for each row execute function plan_journal_append_only('bot_leads: journal is append-only');
create trigger bot_leads_append_delete before delete on bot_leads for each row execute function plan_journal_append_only('bot_leads: journal is append-only');

-- database generation (as in 001 and 005): a write bumps plan_gen.n, so every connection drops its cached views
create trigger bot_leads_gen after insert or update or delete on bot_leads for each statement execute function plan_gen_bump();
