-- additive
-- 005_draft_shares.sql — read-only links to a draft (aiplan draft share): anyone logged in to the service who has the link sees the draft's
-- current state, nobody else. Only the sha256 of the token is stored. One active link per draft: issuing a new one sets revoked_at on the
-- previous one, --rm sets it too; an expired or revoked row stays as the record of who shared what and when. Only adds a table: code of the
-- previous version never reads it.

create table draft_shares (id bigint generated always as identity primary key, uid text not null, plan_uid text not null, token_hash text not null,
  created_at text not null, expires_at text not null, revoked_at text, actor_user_id text, via text, actor_agent text);

create unique index draft_shares_uid on draft_shares (uid);
create unique index draft_shares_token on draft_shares (token_hash);
create index draft_shares_plan on draft_shares (plan_uid, id);

-- database generation (as in 001): a write bumps plan_gen.n, so every connection drops its cached views
create trigger draft_shares_gen after insert or update or delete on draft_shares for each statement execute function plan_gen_bump();
