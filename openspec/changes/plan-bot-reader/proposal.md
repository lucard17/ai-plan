# Bots as participants: a bot works in plans like a subordinate of its lead

## Why

Agents and bots are participants of the work process, not only readers: a planning bot creates stages, marks them done, asks
questions; an outside system (a CRM) reads plans on a schedule. Today the Mattermost plugin lets only people in (`IsBot` is refused at
the proxy, at `/whoami` and at `/plan token`); an agent can only act through its owner's personal token, so the journal shows the person,
and the bot cannot be given less than the person has. A bot should be its own account with its own roles, answerable to a person — its
lead — and never able to do more than that lead.

## What changes

- **A bot token with a lead.** `/plan token for @<bot>` issues a token for a bot account. The lead is the bot's owner in
  Mattermost (a person); an admin may name another lead (`lead @<person>`), e.g. for a bot owned by a plugin. The issuer must be the
  bot's owner in Mattermost or a plugin admin (system admin or `PlanAdmins`). The reply is ephemeral to the
  issuer and holds `PLAN_URL` and `PLAN_TOKEN`. `/plan token revoke @<bot>` (the lead or an admin) ends the bot's tokens. A new token
  with another lead moves the lead.
- **Own roles, capped by the lead.** The bot gets roles in spaces like a person (`space grant <addr> <bot> DEV --why "…"`). Its
  effective right everywhere is the lower of its own and its lead's: a bot granted `PM` where its lead is `DEV` acts as `DEV`; where the
  lead sees nothing, the bot sees nothing. A lead who loses access takes it from the bot at once.
- **The bot writes as itself.** Journal entries are authored by the bot account; every view and export that names an author shows
  the lead next to a bot ("pm-bot, lead sam_daniel"), as it was at the time of the entry.
- **Never more than a person.** A bot is never an admin of ai-plan (even if named in `PlanAdmins`), never a lead of another bot, and a
  bot's own Mattermost session (not the token) stays refused. A deactivated bot or a deactivated lead — the bot is refused.
- A read-only integration is the same thing with a `reader` role: a CRM bot with `reader` in `sales` reads plans of `sales` and
  nothing else, and any write is refused by the role check.

## Out of scope

- Bots issuing tokens or granting roles (a bot is never `admin` of a space either).
- A REST route to mint tokens (only the plugin's command and settings).
- Per-token scopes finer than the account's roles.
