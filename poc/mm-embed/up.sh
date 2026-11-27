#!/usr/bin/env bash
# Bring the proof stand up, in bootstrap order: plan's Postgres → plan service (schema) → sample plan → Mattermost → plugin → users.
# Run: PLAN_SRC=<path to plan.d> ./up.sh     Open: http://127.0.0.1:${AIPLAN_POC_PORT:-8077}  (users below)
set -euo pipefail
cd "$(dirname "$0")"
export AIPLAN_POC_PORT="${AIPLAN_POC_PORT:-8077}"
[ -f .env ] || printf 'PLAN_SERVICE_KEY=%s\n' "$(head -c 32 /dev/urandom | base64 | tr -d '/+=' | head -c 40)" > .env
set -a; . ./.env; set +a
export PLAN_SRC="${PLAN_SRC:?PLAN_SRC=path to plan.d}"
dc() { docker compose -p aiplan-poc "$@"; }

# 1–2. plan's database and the service (PLAN_MIGRATE=auto creates the schema on start; explicit migrate = the bootstrap step)
mkdir -p data && cp "$PLAN_SRC/example/plan.json" "$PLAN_SRC/example/events.jsonl" data/   # sample plan shipped with plan
dc up -d plan-db
dc run --rm plan node /opt/plan/bin/plan.d/plan.mjs migrate
# sample plan (no owner = visible to everyone on the stand)
dc run --rm plan sh -c 'node /opt/plan/bin/plan.d/plan.mjs plans | grep -q "^example" || node /opt/plan/bin/plan.d/plan.mjs import /data/plan.json --events /data/events.jsonl --plan example'
dc up -d plan

# 3. Mattermost
dc up -d --wait app
mm() { dc exec -T app /mattermost/bin/mmctl --local "$@"; }
mm user list 2>/dev/null | grep -q admin || {
  mm user create --email admin@example.test --username admin --password 'Admin-poc-1!' --system-admin >/dev/null
  mm user create --email alice@example.test --username alice --password 'Alice-poc-1!' --firstname Alice --lastname Doe >/dev/null
  mm team create --name poc --display-name PoC >/dev/null
  mm team users add poc admin alice >/dev/null
}
# 4. the plugin: build, upload, configure (plan URL + service key), enable
(cd plugin/server && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 mise exec -- go build -trimpath -o dist/plugin-linux-amd64 .)
rm -rf .bundle && mkdir -p .bundle/ai-plan/server && cp -r plugin/plugin.json plugin/webapp .bundle/ai-plan/ && cp -r plugin/server/dist .bundle/ai-plan/server/
tar -C .bundle -czf plugin.tar.gz ai-plan && rm -rf .bundle   # every directory has its own entry: Mattermost extracts without MkdirAll
dc cp plugin.tar.gz app:/tmp/ai-plan.tar.gz
mm plugin add --force /tmp/ai-plan.tar.gz >/dev/null
printf '{"PluginSettings":{"Plugins":{"ai-plan":{"planurl":"http://plan:7400","servicekey":"%s"}}}}' "$PLAN_SERVICE_KEY" > .patch.json
dc cp .patch.json app:/tmp/ai-plan-config.json >/dev/null 2>&1 && rm -f .patch.json
mm config patch /tmp/ai-plan-config.json >/dev/null
mm plugin disable ai-plan >/dev/null 2>&1 || true
mm plugin enable ai-plan >/dev/null
echo "up: http://127.0.0.1:${AIPLAN_POC_PORT}  users admin/Admin-poc-1!  alice/Alice-poc-1!  full page: /plan"
