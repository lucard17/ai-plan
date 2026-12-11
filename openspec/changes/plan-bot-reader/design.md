# Design: plan-bot-reader (bots as participants with a lead)

## Token (plugin, `cli.go`)

- Same HMAC key and per-account generation as the person's CLI token, a separate prefix and the lead inside:
  `aiplan-bot.<bot uid>.<lead uid>.<gen>.<exp>.<sig>`, signed over `bot.<bot uid>.<lead uid>.<gen>.<exp>`. A person's token never
  verifies as a bot's and back. Lifetime 365 days (`botTTL`). Revoke bumps the bot's generation.
- `/plan token for @<name> [lead @<person>]`: the target exists, is active and `IsBot`; the caller is a person and is the bot's
  Mattermost owner (`Bot.OwnerId`) or a plugin admin; otherwise an ephemeral refusal naming the reason. The lead: the named person
  (only a plugin admin may name someone other than themselves), else the bot's Mattermost owner if that is an active person, else the
  caller. So a role bot created by a person needs nothing more than the right owner; a bot owned by a plugin or another bot gets its
  lead named by an admin. Issuing bumps the generation first, so only
  the newest token (and its lead) is valid. The plugin log records issuer → bot (no token).
- `/plan token revoke @<name>`: the current lead or a plugin admin.

## Gateway (plugin, `main.go`)

- `who(r)`: a valid bot token → `(bot uid, "bot", lead uid)`.
- On every proxied request with a bot token: the bot is an active bot and the lead an active non-bot person, else 401.
  Headers: `setActing` for the bot (its name and id) with `x-acting-roles` = `bot` (never `admin`), plus `x-acting-lead-id`,
  `x-acting-lead-name`, `x-acting-lead-email` of the lead, and the lead's `admin` is not passed on.
- `/whoami` with a bot token: `{ id, username, bot: true, lead: { id, username }, via: "bot" }`.
- A bot's own session (`Mattermost-User-Id` of a bot) and a bot with a person's CLI token stay refused.

## Service

- `shared.mjs` identity: role `bot` with a lead → `ctx.actor = { …bot, bot: true, lead: { id, name, email } }`. `bot` without a lead
  header → 403. Incoming `x-acting-*` are the gateway's (stripped by the plugin), a client cannot set them.
- **Lead journal** (migration `008_bot_leads.sql`, append-only): `bot_leads (bot_user_id, lead_user_id, since, recorded_at)`; the
  service appends a row when a bot comes with a lead different from its last one. Views name the lead of a bot entry as of the entry's
  time (the last `since` ≤ the entry's `recorded_at`).
- **The cap.** Every right check for a bot is done twice — for the bot and for its lead — and passes only if both pass: space roles
  (`ctx.spaceRole` = the lower of the two), visibility (`visible` for both), plan ownership (a bot owns plans it created; the lead must
  still see the plan). One place: the function that builds `ctx` per request computes the bot's and the lead's role and keeps the lower;
  `visible` / `authorize` get the lead as a second actor. Admin rights of the service are never given to a bot.
- A bot can be a co-owner of a plan (a participant), capped as above. A bot cannot grant roles
  (`space grant` needs `admin` of the space, which a bot's cap never reaches because the bot is never `admin`).

## Tests

- Go: mint/verify with the lead; person token ≠ bot token; reissue by another person moves the lead and kills the old token; revoke;
  expiry; the command refuses a non-owner non-admin, a non-bot target, a deactivated bot; proxy: bot token → `bot` + lead headers,
  no `admin` for a bot in `PlanAdmins`; deactivated lead → 401.
- Service: bot `PM` + lead `DEV` → acts as `DEV` (a PM-only command refused); lead without a role in a closed space → bot sees nothing
  even with its own role; lead loses a role → the bot loses it on the next request; a bot entry shows the lead; lead change recorded once,
  old entries keep the old lead; `bot` without lead → 403; reader bot → writes refused, reads fine.
- Live check on the maintainer's server: a bot with `reader` in one space reads its plans and rows and gets 403 on a write; the same bot
  with `DEV` writes a log entry that shows "bot, lead <person>". Steps in `docs/install-mattermost.md` ("Bots").
