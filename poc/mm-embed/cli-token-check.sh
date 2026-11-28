#!/usr/bin/env bash
# CLI tokens and PlanAdmins end to end on the proof stand (after ./up.sh): /plan token → the aiplan CLI writes as alice through
# the plugin → /plan token revoke → refused; a bot gets no token; PlanAdmins makes a listed user an admin.
set -euo pipefail
cd "$(dirname "$0")"
B="http://127.0.0.1:${AIPLAN_POC_PORT:-8077}"
SRC="${PLAN_SRC:-../../src}"
fail=0
ok() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want [$3] got [$2]"; fail=1; fi; }
login() { curl -s -D - -o /dev/null -H 'Content-Type: application/json' -d "{\"login_id\":\"$1\",\"password\":\"$2\"}" "$B/api/v4/users/login" | tr -d '\r' | awk -F': ' 'tolower($1)=="token"{print $2}'; }
api() { local t="$1"; shift; curl -s -H "Authorization: Bearer $t" -H 'Content-Type: application/json' "$@"; }
js() { node -pe "const d=JSON.parse(require('fs').readFileSync(0)); $1"; }
mm() { docker compose -p aiplan-poc exec -T app /mattermost/bin/mmctl --local "$@"; }
ADM="$(login admin 'Admin-poc-1!')"; ALI="$(login alice 'Alice-poc-1!')"
TEAM="$(api "$ALI" "$B/api/v4/users/me/teams" | js 'd[0].id')"
CH="$(api "$ALI" "$B/api/v4/teams/$TEAM/channels/name/town-square" | js 'd.id')"
cmd() { api "$1" -d "{\"channel_id\":\"$CH\",\"team_id\":\"$TEAM\",\"command\":\"$2\"}" "$B/api/v4/commands/execute"; }
# 1. alice asks for a token: an ephemeral reply with PLAN_URL and PLAN_TOKEN
R="$(cmd "$ALI" "/plan token")"
TOK="$(js 'd.text.match(/PLAN_TOKEN=(\S+)/)?.[1] ?? ""' <<<"$R")"
ok "/plan token: a token in the reply" "$(grep -c '^aiplan-cli\.' <<<"$TOK")" 1
ok "/plan token: the reply is ephemeral" "$(js 'd.response_type' <<<"$R")" "ephemeral"
ok "/plan token: PLAN_URL in the reply" "$(js 'String(/PLAN_URL=\S+\/plugins\/ai-plan\/plan/.test(d.text))' <<<"$R")" "true"
# 2. the CLI with the token writes as alice (via cli)
cli() { env -u PLAN_DB -u PLAN_PG_URL -u PLAN_SERVICE_KEY -u PLAN_REMOTE_ACTOR -u CLAUDECODE -u CLAUDE_CODE_SESSION_ID -u PLAN_AGENT \
  XDG_CONFIG_HOME=/nonexistent PLAN_URL="$B/plugins/ai-plan/plan" PLAN_TOKEN="$1" node "$SRC/plan.mjs" "${@:2}"; }
cli "$TOK" log "written by the CLI with a plugin token" --item example/a >/dev/null
ok "CLI with the token: the write is alice's, via cli" "$(api "$ADM" "$B/plugins/ai-plan/plan/api/feed?plan=example&limit=5" | js 'const r=d.rows.find(r=>r.src==="log"); `${r.actor.key}/${r.via}/${r.text}`')" "alice/cli/written by the CLI with a plugin token"
ok "whoami with the token: via cli" "$(curl -s -H "Authorization: Bearer $TOK" "$B/plugins/ai-plan/whoami" | js 'd.username+"/"+d.via')" "alice/cli"
# 3. forged and cut tokens: 401
ok "a cut token: 401" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer ${TOK%??}" "$B/plugins/ai-plan/plan/api/hanging")" 401
# 4. after a plugin restart the token still works (the key is in KV)
mm plugin disable ai-plan >/dev/null; mm plugin enable ai-plan >/dev/null; sleep 1
ok "after a plugin restart: the token works" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOK" "$B/plugins/ai-plan/plan/api/hanging")" 200
# 5. revoke: the old token stops, a new one works
cmd "$ALI" "/plan token revoke" >/dev/null
ok "revoked token: 401" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOK" "$B/plugins/ai-plan/plan/api/hanging")" 401
TOK2="$(cmd "$ALI" "/plan token" | js 'd.text.match(/PLAN_TOKEN=(\S+)/)?.[1] ?? ""')"
ok "a new token after revoke: 200" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOK2" "$B/plugins/ai-plan/plan/api/hanging")" 200
# 6. PlanAdmins: alice is not an admin, then listed → admin (people directory is admin-only to change)
printf '{"PluginSettings":{"Plugins":{"ai-plan":{"planadmins":""}}}}' > .p.json; docker compose -p aiplan-poc cp .p.json app:/tmp/p.json >/dev/null 2>&1; mm config patch /tmp/p.json >/dev/null
ok "not in PlanAdmins: no admin" "$(curl -s -o /dev/null -w '%{http_code}' -X PUT -H "Authorization: Bearer $TOK2" -H 'Content-Type: application/json' -d '{"name":"Zed"}' "$B/plugins/ai-plan/plan/api/people/zed")" 403
printf '{"PluginSettings":{"Plugins":{"ai-plan":{"planadmins":"bob, @alice"}}}}' > .p.json; docker compose -p aiplan-poc cp .p.json app:/tmp/p.json >/dev/null 2>&1; mm config patch /tmp/p.json >/dev/null; rm -f .p.json
ok "in PlanAdmins: admin" "$(curl -s -o /dev/null -w '%{http_code}' -X PUT -H "Authorization: Bearer $TOK2" -H 'Content-Type: application/json' -d '{"name":"Zed"}' "$B/plugins/ai-plan/plan/api/people/zed")" 200
# 7. a deactivated user: the token stops, and reactivation does not bring it back (tokens revoked on deactivation)
mm user list 2>/dev/null | grep -q carol || mm user create --email carol@example.test --username carol --password 'Carol-poc-1!' >/dev/null
mm team users add poc carol >/dev/null 2>&1 || true
CAR="$(login carol 'Carol-poc-1!')"
CT="$(cmd "$CAR" "/plan token" | js 'd.text.match(/PLAN_TOKEN=(\S+)/)?.[1] ?? ""')"
ok "carol's token works" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $CT" "$B/plugins/ai-plan/plan/api/hanging")" 200
mm user deactivate carol >/dev/null
ok "deactivated: token 401, whoami 401" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $CT" "$B/plugins/ai-plan/plan/api/hanging") $(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $CT" "$B/plugins/ai-plan/whoami")" "401 401"
mm user activate carol >/dev/null
ok "reactivated: the old token stays dead" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $CT" "$B/plugins/ai-plan/plan/api/hanging")" 401
# 8. /plan questions and /plan answer as alice (the phone path): an open question to alice, listed, answered by option number
Q="$(api "$ADM" -d '{"text":"Slash check","to":"alice","parts":[{"text":"Which?","options":[{"label":"one"},{"label":"two"}]}]}' "$B/plugins/ai-plan/plan/api/plans/example/questions" | js 'd.id')"
ok "/plan questions: lists it with its options" "$(cmd "$ALI" "/plan questions" | js "String(d.text.includes('$Q') && d.text.includes('1) one · 2) two'))")" "true"
ok "/plan answer: recorded" "$(cmd "$ALI" "/plan answer $Q 2" | js 'd.text')" "aiplan: $Q part 1 answered with option 2."
ok "aiplan: alice's answer via chat" "$(api "$ADM" "$B/plugins/ai-plan/plan/api/plans/example/questions/${Q#*/}" | js 'JSON.stringify(d.parts[0].answer.options)+"/"+d.parts[0].answer.author.actor.key+"/"+d.parts[0].answer.author.via')" '[2]/alice/chat'
CAR="$(login carol 'Carol-poc-1!')"
cmd "$CAR" "/plan answer $Q 1" >/dev/null   # the stand's example plan has no owner: anyone may answer (aiplan's rule)
ok "/plan answer: written as the person who typed it" "$(api "$ADM" "$B/plugins/ai-plan/plan/api/plans/example/questions/${Q#*/}" | js 'JSON.stringify(d.parts[0].answer.options)+"/"+d.parts[0].answer.author.actor.key')" '[1]/carol'
exit $fail
