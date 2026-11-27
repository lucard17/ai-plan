#!/usr/bin/env bash
# Gate checks over HTTP: who plan sees through the plugin gateway, and that forged identity does not pass.
set -uo pipefail
B="http://127.0.0.1:${AIPLAN_POC_PORT:-8077}"; J=$(mktemp); trap 'rm -f "$J"' EXIT
c() { curl -s --noproxy '*' "$@"; }
code() { c -o /dev/null -w '%{http_code}' "$@"; }
c -o /dev/null -c "$J" -H "X-Requested-With: XMLHttpRequest" -X POST "$B/api/v4/users/login" -d "{\"login_id\":\"${1:-alice}\",\"password\":\"${2:-Alice-poc-1!}\"}"
X=(-b "$J" -H 'X-Requested-With: XMLHttpRequest')
echo "whoami (cookie):        $(c "${X[@]}" "$B/plugins/ai-plan/whoami")"
T=$(c "${X[@]}" "$B/plugins/ai-plan/token" | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
echo "ticket:                 ${T:0:22}…"
echo "ui shell:               $(code "$B/plugins/ai-plan/plan/ui/")  (no login needed: shell has no data)"
echo "api, cookie:            $(code "${X[@]}" "$B/plugins/ai-plan/plan/api/plans/example")"
echo "api, bearer+cookie:     $(code -b "$J" -H "authorization: Bearer $T" "$B/plugins/ai-plan/plan/api/plans/example")  (what the iframe sends)"
echo "api, bearer only:       $(code -H "authorization: Bearer $T" "$B/plugins/ai-plan/plan/api/plans/example")"
echo "whoami, bearer only:    $(c -H "authorization: Bearer $T" "$B/plugins/ai-plan/whoami")"
echo "api, nothing:           $(code "$B/plugins/ai-plan/plan/api/plans/example")  (expect 401)"
echo "api, forged ticket:     $(code -H "authorization: Bearer aiplan.${T#aiplan.}x" "$B/plugins/ai-plan/plan/api/plans/example")  (expect 401)"
echo "api, forged x-acting:   $(code -H 'x-acting-user-id: someone' -H 'x-service-key: guess' "$B/plugins/ai-plan/plan/api/plans/example")  (expect 401)"
# write through the gateway: the journal records the Mattermost user as author
c -o /dev/null -w "write log (ticket):     %{http_code}\n" -H "authorization: Bearer $T" -H 'content-type: application/json' \
  -X POST "$B/plugins/ai-plan/plan/api/plans/example/logs" -d '{"text":"written from Mattermost through the plugin gateway","item":"b"}'
echo "feed, last entry:       $(c -H "authorization: Bearer $T" "$B/plugins/ai-plan/plan/api/feed?plan=example&limit=1" | python3 -c 'import json,sys; d=json.load(sys.stdin); r=(d.get("rows") or d.get("items") or d.get("feed") or [d])[0]; print({k: r.get(k) for k in ("src","text","actor","via")})' 2>&1 | cut -c1-300)"
