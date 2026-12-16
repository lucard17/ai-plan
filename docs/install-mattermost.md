# Installing ai-plan inside Mattermost

Result: a **Plan** entry in Mattermost's product switcher opens the full page: Gantt, Hanging, Done, Feed, Questions, Pilots,
Goals. The App Bar icon opens its Questions page. Mattermost is the only login. The page takes the Mattermost theme, light or
dark, and follows it when it changes.

> Status: the plugin is still the proof from `poc/mm-embed` (`ai-plan (proof)`, version 0.0.1). It works, and the steps below
> are the real ones. The production plugin is the next step of the project; it will add packaging, settings checks and the chat
> part together with ai-most. The order of the steps will not change.

```
browser ─ Mattermost (session) ─ ai-plan plugin (gateway) ─ x-service-key + x-acting-* ─► aiplan serve --shared ─► Postgres
            └─ /plan page: iframe /plugins/ai-plan/plan/ui/… (same origin)
```

## What you need

- A Mattermost server, 10.0 or newer, that you administer. The proof ran on Team Edition 12.1.
- Docker with compose on a host that the Mattermost server can reach.
- Go 1.26 to build the plugin's server part (for example `mise use go@1.26`).

## 1. Postgres and the plan service

On the plan host:

```bash
git clone <this repo> /opt/ai-plan && cd /opt/ai-plan
docker build -t ai-plan .                       # the regression runs inside the build
cd deploy
umask 077; cat > .env <<EOF
PLAN_SERVICE_KEY=$(openssl rand -hex 32)
PLAN_PG_PASSWORD=$(openssl rand -hex 24)
PLAN_TZ=Europe/Berlin
EOF
docker compose up -d                            # plan + plan-db; the schema is applied at start (PLAN_MIGRATE=auto)
docker compose exec plan aiplan migrate --dry-run   # → nothing to apply
```

The service publishes no port. Attach the Mattermost server's container to the network `plan-gateway`, or route to the plan
container another way that is reachable **only** from Mattermost. The service key is the trust boundary
([gateway.md](gateway.md)).

Backups: copy `deploy/plan-pg-backup.{sh,service,timer}` to the host, set `PLAN_DEPLOY_DIR`, enable the timer, and ship
`/var/backups/ai-plan` off the host.

## 2. The plugin

Build the plugin (Go 1.26+) and upload it, then set its settings:

```bash
mattermost/build.sh          # → mattermost/dist/ai-plan.tar.gz (server for linux amd64 + arm64, webapp, manifest)
```

- **System Console → Plugins → Plugin Management → Upload Plugin**: `ai-plan.tar.gz`. Or use `mmctl plugin add ai-plan.tar.gz`.
- **System Console → Plugins → ai-plan**:
  - *plan service URL*: `http://plan:7400`, or wherever Mattermost reaches the service;
  - *plan service key*: the `PLAN_SERVICE_KEY` from step 1.
  - *ai-most props prefix*: the prefix of the ai-most bridge that posts aiplan questions (default `aimost`).
- Enable the plugin.

Two server settings can get in the way:
- `PluginSettings.EnableUploads = false` blocks the upload, `mmctl --local plugin add` included. Switch it on for the upload and
  back off afterwards.
- If the server's plugin states come from the environment (`MM_PLUGINSETTINGS_PLUGINSTATES`, as in some compose files),
  `mmctl plugin enable` answers "Enabled" but nothing changes: the variable wins over the saved state. Add
  `"ai-plan":{"Enable":true}` to that variable and recreate the Mattermost container.

Check, as any user (in a browser, or with curl and that user's session cookie): `/plugins/ai-plan/whoami` must name you.
`/plugins/ai-plan/plan/api/plans` without a login must answer 401. `poc/mm-embed/check.sh` runs these checks and the
forged-identity checks.

Questions from any client, the phone included (slash commands work there, plugin web code does not): `/plan questions` lists
the aiplan questions waiting for you with their options, and `/plan answer <plan>/Q-<n> [<part>] <option>` answers one as you.

## 3. People and admins

- Every Mattermost user who opens the page becomes a person in plan on first use. Their account id is the Mattermost user id,
  and their key is the part of the email before `@`.
- Mattermost **system admins** get plan's `admin` role (the people directory, the calendar, the access list), and so do the
  usernames listed in the plugin setting *aiplan admins* (`PlanAdmins`, comma-separated), from their first visit.
- To limit who may use plan: `aiplan access add <mattermost user id>… --why "…"`, then `aiplan access on --why "…"`. Run these as
  an admin, through the CLI or the page.

## 4. The CLI for people and agents

Each person runs the CLI against the same service through Mattermost, with a **CLI token from the plugin**. In any channel,
type `/plan token` (or press *Make a token* in Settings → Plugin preferences → aiplan): the reply is ephemeral (only you see it, it is not stored as a post) and holds `PLAN_URL` and `PLAN_TOKEN`.
The token opens aiplan as you and nothing in Mattermost, lasts 90 days, and survives plugin restarts; `/plan token revoke` ends
all of your tokens (so does *Revoke all my tokens* in the settings). Mattermost personal access tokens are not needed (they also work if the server allows them). Tested on the
proof stand (`poc/mm-embed/cli-token-check.sh`): a log written by the CLI is recorded as that user with `via = cli`.

```bash
mkdir -p ~/.config/aiplan && umask 077 && cat > ~/.config/aiplan/env <<EOF
PLAN_URL=https://chat.example.com/plugins/ai-plan/plan
PLAN_TOKEN=<the token from /plan token>
PLAN_PUBLIC_URL=https://chat.example.com/plan
EOF
aiplan plans
```

Agents (Claude Code sessions) write as their owner's account, with `PLAN_VIA=agent` and their session name as the agent
([agents.md](agents.md)): they use their owner's token.

### Bots

A Mattermost bot can take part in plans as itself — a participant working for a person, its **lead**. Its rights are never more
than its lead's: in every space the bot's role is the lower of its own role and its lead's role, a closed space the lead cannot
see does not exist for the bot (not even a plan the bot created), and a private plan is seen only if both see it. A bot is never
an aiplan admin, even if it is listed in *aiplan admins*. Its entries are shown as "<bot>, lead <person>".

- `/plan token for @<bot>` — a CLI token for the bot, with you as its lead. Allowed for the bot's Mattermost owner and for plugin
  admins. `/plan token for @<bot> lead @<person>` names another lead (plugin admins only). With no lead named, the lead is the
  bot's Mattermost owner if that is an active person, else you. The reply is ephemeral, like your own token.
- Issuing a new token for the bot (by anyone allowed) moves the lead and ends the bot's older tokens.
- `/plan token revoke @<bot>` ends all of the bot's tokens. Deactivating the bot ends them too; a deactivated lead makes every
  request of the bot fail (401) until a new token is issued with an active lead.
- The bot's own Mattermost session and a person's token in a bot's hands are still refused: a bot acts only with a bot token.
- Give the bot its own role in a space as for a person (`aiplan space grant <space> <bot key> <role> --why "…"`); a role bot made by a
  person usually needs nothing more than the right Mattermost owner.

The service keeps the lead of each bot in an append-only journal (`bot_leads`): a lead change is recorded once, and old entries
keep the lead they were written under. Export and sync carry this journal for the bots among their authors.

Check on a stand (done on the maintainer's server for 0.4.0): put a plan in a closed space, give the lead `DEV` there and the bot
`reader`. With the bot's token `aiplan plans` lists the plan and `aiplan ls --plan <plan>` its rows; `aiplan start <plan>/<stage>` is
refused (`reader` has no stage events; `log` and `ask` it may). Give the bot `PM`: it acts as `DEV` (the lead's role) — the event
is written, the structure of another's plan is refused — and `aiplan feed <plan>` shows its entries as "<bot>, lead <person>".
Revoke the lead's role: the plan disappears for the bot. `/plan token revoke @<bot>` ends the token (401). Run the bot's CLI
outside a Claude Code session (or set `PLAN_AGENT`): inside one, the session name is sent as an agent of the bot's account.

### Connect a person's agent to plans

A person's agent that lives in Mattermost as a bot (a Codex or Claude Code session behind a bot account) writes to plans **as that
bot**, never as the person: the account in the journal is the bot, and the person is its **lead** — "<bot>, lead <person>". Whose
lead the bot is depends on how its token was issued, so check it (step 5) instead of assuming. Steps, with the person who owns the bot:

1. **Token.** The bot's Mattermost owner (or a plugin admin) types `/plan token for @<bot>`; add `lead @<person>` (plugin admins only)
   when the lead must be someone else. The reply is ephemeral — put the token in the agent's `PLAN_TOKEN`, with `PLAN_URL` of the service
   (a file `~/.config/aiplan/env` on the agent's machine works too). No lead named: the lead is the bot's Mattermost owner, else the issuer.
2. **Plans.** Create them on the server, not in a local base: `aiplan init <name> "<title>" --shared` (a plain `init` with no `PLAN_DB`
   fails with "no local base"; with `--space <addr>` the plan goes into that space). The creator is the plan's owner — it edits the
   structure; others only write stage events and `log`.
3. **Rights.** The bot's role in a space is the lower of its own and its lead's. Open spaces and plans need nothing more; in a closed
   space give both roles: `aiplan space grant <space> <lead key> <role> --why "…"` and the same for `<bot key>`. With the access mode on
   (`aiplan access on`), the bot must also be on the list: `aiplan access add <bot id> --why "…"`.
4. **Tell the agent the protocol** — [agents.md](agents.md) ("How a session works with it"): what is a stage and what is `log`, events in
   the same turn as the fact. Run the bot's CLI outside a Claude Code session or set `PLAN_AGENT`.
5. **Test write.** With the bot's token: `aiplan plans` lists the plan, then `aiplan log "test entry" --plan <name> --unplanned --why
   "connection check"`; `aiplan feed <name>` must show the entry as "<bot>, lead <person>". A 401 — no active lead or a revoked token
   (issue a new one); a plan that is not listed — the lead or the bot has no role in its space.
6. **Explain it to the person in three lines:** the agent writes under its own name; it can do no more than they can; `/plan token
   revoke @<bot>` switches it off at once.

## Try it on a disposable stand

`poc/mm-embed/up.sh` builds all of the above on one machine with Docker. The data lives in tmpfs, Mattermost is on
`127.0.0.1:8077`, and the users are `alice` and `admin`:

```bash
PLAN_SRC=$PWD/src poc/mm-embed/up.sh      # open http://127.0.0.1:8077, log in as alice / Alice-poc-1!, product switcher → Plan
poc/mm-embed/check.sh                     # identity and forged-header checks
poc/mm-embed/down.sh                      # wipe
```
