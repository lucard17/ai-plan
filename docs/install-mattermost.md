# Installing ai-plan inside Mattermost

Result: a **Plan** entry in Mattermost's product switcher opens the full page: Gantt, Hanging, Done, Feed, Questions, Pilots,
Goals. A right-hand panel opens from the App Bar. Mattermost is the only login. The page takes the Mattermost theme, light or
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

Build the plugin and upload it, then set its two settings:

```bash
cd poc/mm-embed/plugin/server && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o dist/plugin-linux-amd64 .
cd ../.. && rm -rf .bundle && mkdir -p .bundle/ai-plan/server \
  && cp -r plugin/plugin.json plugin/webapp .bundle/ai-plan/ && cp -r plugin/server/dist .bundle/ai-plan/server/ \
  && tar -C .bundle -czf ai-plan.tar.gz ai-plan          # Mattermost needs a tar entry for every directory
```

- **System Console → Plugins → Plugin Management → Upload Plugin**: `ai-plan.tar.gz`. Or use `mmctl plugin add ai-plan.tar.gz`.
- **System Console → Plugins → ai-plan**:
  - *plan service URL*: `http://plan:7400`, or wherever Mattermost reaches the service;
  - *plan service key*: the `PLAN_SERVICE_KEY` from step 1.
- Enable the plugin.

Check, as any user (in a browser, or with curl and that user's session cookie): `/plugins/ai-plan/whoami` must name you.
`/plugins/ai-plan/plan/api/plans` without a login must answer 401. `poc/mm-embed/check.sh` runs these checks and the
forged-identity checks.

## 3. People and admins

- Every Mattermost user who opens the page becomes a person in plan on first use. Their account id is the Mattermost user id,
  and their key is the part of the email before `@`.
- Mattermost **system admins** get plan's `admin` role: the people directory, the calendar, the access list.
- To limit who may use plan: `aiplan access add <mattermost user id>… --why "…"`, then `aiplan access on --why "…"`. Run these as
  an admin, through the CLI or the page.

## 4. The CLI for people and agents

Each person runs the CLI against the same service through Mattermost. The token is a Mattermost **personal access
token**. Allow them in **System Console → Integrations → Integration Management → Enable Personal Access Tokens**
(`ServiceSettings.EnableUserAccessTokens`). Then each person creates one under **Profile → Security**, or an admin runs
`mmctl token generate <user> aiplan`. Mattermost resolves the token to the user, and the plugin passes the user on as
`x-acting-*`. This path is tested on the proof stand: a log written by the CLI is recorded as that user with `via = cli`.

```bash
mkdir -p ~/.config/aiplan && umask 077 && cat > ~/.config/aiplan/env <<EOF
PLAN_URL=https://chat.example.com/plugins/ai-plan/plan
PLAN_TOKEN=<a Mattermost personal access token>
EOF
aiplan plans
```

Agents (Claude Code sessions) write as their owner's account, with `PLAN_VIA=agent` and their session name as the agent
([agents.md](agents.md)). Agents as Mattermost bots of [ai-most](https://github.com/lucard17/ai-most) roles come with the production
plugin.

## Try it on a disposable stand

`poc/mm-embed/up.sh` builds all of the above on one machine with Docker. The data lives in tmpfs, Mattermost is on
`127.0.0.1:8077`, and the users are `alice` and `admin`:

```bash
PLAN_SRC=$PWD/src poc/mm-embed/up.sh      # open http://127.0.0.1:8077, log in as alice / Alice-poc-1!, product switcher → Plan
poc/mm-embed/check.sh                     # identity and forged-header checks
poc/mm-embed/down.sh                      # wipe
```
