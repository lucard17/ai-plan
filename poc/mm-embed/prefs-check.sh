#!/usr/bin/env bash
# Settings → Plugin preferences → aiplan end to end on the proof stand (after ./up.sh): the language preference reaches aiplan,
# the settings' CLI token works and is revoked, only a Mattermost session mints one; whoami tells admin and language.
set -euo pipefail
cd "$(dirname "$0")"
B="http://127.0.0.1:${AIPLAN_POC_PORT:-8077}"
fail=0
ok() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want [$3] got [$2]"; fail=1; fi; }
login() { curl -s -D - -o /dev/null -H 'Content-Type: application/json' -d "{\"login_id\":\"$1\",\"password\":\"$2\"}" "$B/api/v4/users/login" | tr -d '\r' | awk -F': ' 'tolower($1)=="token"{print $2}'; }
api() { local t="$1"; shift; curl -s -H "Authorization: Bearer $t" -H 'Content-Type: application/json' -H 'X-Requested-With: XMLHttpRequest' "$@"; }
code() { local t="$1"; shift; curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $t" -H 'X-Requested-With: XMLHttpRequest' "$@"; }
js() { node -pe "const d=JSON.parse(require('fs').readFileSync(0)); $1"; }
ALI="$(login alice 'Alice-poc-1!')"
UID_A="$(api "$ALI" "$B/api/v4/users/me" | js 'd.id')"
setlang() { api "$ALI" -X PUT -d "[{\"user_id\":\"$UID_A\",\"category\":\"pp_ai-plan\",\"name\":\"language\",\"value\":\"$1\"}]" "$B/api/v4/users/me/preferences" >/dev/null; }
lang() { api "$ALI" "$B/plugins/ai-plan/plan/ui" | grep -oE '<html lang="[a-z]+"' | head -1; }
# 1. language: the preference wins over the Mattermost locale, "mattermost" gives it back
setlang ru; ok "language ru: the page is Russian" "$(lang)" '<html lang="ru"'
ok "language ru: whoami tells it" "$(api "$ALI" "$B/plugins/ai-plan/whoami" | js 'd.locale')" ru
setlang en; ok "language en: the page is English" "$(lang)" '<html lang="en"'
setlang mattermost; ok "language as in Mattermost (en on the stand)" "$(api "$ALI" "$B/plugins/ai-plan/whoami" | js 'd.locale||"en"')" en
# 2. the settings' CLI token: POST only, a Mattermost session only; it works, revoke ends it
ok "cli-token: GET refused" "$(code "$ALI" "$B/plugins/ai-plan/prefs/cli-token")" 405
R="$(api "$ALI" -X POST "$B/plugins/ai-plan/prefs/cli-token")"
TOK="$(js 'd.env.match(/PLAN_TOKEN=(\S+)/)[1]' <<<"$R")"
ok "cli-token: the env lines" "$(js 'String(/^PLAN_URL=\S+\/plugins\/ai-plan\/plan\nPLAN_TOKEN=aiplan-cli\.\S+\nPLAN_PUBLIC_URL=\S+\/plan\n$/.test(d.env) && /^\d{4}-\d\d-\d\d$/.test(d.expires))' <<<"$R")" true
ok "cli-token: the token opens aiplan" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOK" "$B/plugins/ai-plan/plan/api/hanging")" 200
ok "cli-token: a CLI token cannot mint another" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOK" "$B/plugins/ai-plan/prefs/cli-token")" 401
ok "cli-revoke: a CLI token cannot revoke" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOK" "$B/plugins/ai-plan/prefs/cli-revoke")" 401
ok "cli-revoke: done" "$(api "$ALI" -X POST "$B/plugins/ai-plan/prefs/cli-revoke" | js 'd.revoked')" all
ok "cli-revoke: the token is dead" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOK" "$B/plugins/ai-plan/plan/api/hanging")" 401
# 3. whoami: the admin flag (alice is not a system admin; PlanAdmins may list her — the previous check leaves it so)
ok "whoami: admin is a boolean" "$(api "$ALI" "$B/plugins/ai-plan/whoami" | js 'typeof d.admin')" boolean
exit $fail
