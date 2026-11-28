#!/usr/bin/env bash
# The answer button end to end on the proof stand: a question in aiplan → a post with the sink's buttons (as ai-most posts it)
# → alice presses → the answer is in aiplan as alice (via chat) and the post carries ai-most's done mark. Run after ./up.sh.
set -euo pipefail
cd "$(dirname "$0")"
B="http://127.0.0.1:${AIPLAN_POC_PORT:-8077}"
fail=0
ok() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want [$3] got [$2]"; fail=1; fi; }
login() { curl -s -D - -o /dev/null -H 'Content-Type: application/json' -d "{\"login_id\":\"$1\",\"password\":\"$2\"}" "$B/api/v4/users/login" | tr -d '\r' | awk -F': ' 'tolower($1)=="token"{print $2}'; }
ADM="$(login admin 'Admin-poc-1!')"; ALI="$(login alice 'Alice-poc-1!')"
api() { local t="$1"; shift; curl -s -H "Authorization: Bearer $t" -H 'Content-Type: application/json' "$@"; }
plan() { local t="$1"; shift; api "$t" "$@"; }
mm() { docker compose -p aiplan-poc exec -T app /mattermost/bin/mmctl --local "$@"; }
# the asking role's bot (ai-most posts from it): created once, a fresh token each run
api "$ADM" "$B/api/v4/users/username/askbot" | grep -q '"is_bot":true' || { mm config set ServiceSettings.EnableBotAccountCreation true >/dev/null
  api "$ADM" -d '{"username":"askbot","display_name":"Ask bot"}' "$B/api/v4/bots" >/dev/null; }
BI="$(api "$ADM" "$B/api/v4/users/username/askbot" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
BOT="$(api "$ADM" -d '{"description":"answer-check"}' "$B/api/v4/users/$BI/tokens" | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')"

# alice opens aiplan once (she becomes a person there); the people key is the email's local part
plan "$ALI" "$B/plugins/ai-plan/plan/api/hanging" >/dev/null
# 1. a two-part question to alice, asked by admin
Q="$(plan "$ADM" -d '{"text":"Storage and timing","to":"alice","parts":[{"text":"Which base?","options":[{"label":"Postgres"},{"label":"SQLite"}]},{"text":"When?","options":[{"label":"now"},{"label":"later"}]}]}' \
  "$B/plugins/ai-plan/plan/api/plans/example/questions" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
echo "question $Q"
# 2. the post, as ai-most makes it: <prefix>_ask with the ref, the sink's actions (integrations/aimost: Sink.buttons)
ME="$(api "$ADM" "$B/api/v4/users/me" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
AL="$(api "$ADM" "$B/api/v4/users/username/alice" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
CH="$(api "$BOT" -d "[\"$BI\",\"$AL\"]" "$B/api/v4/channels/direct" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
ACTS="$(PLAN_PLUGIN=ai-plan PYTHONPATH=../../integrations/aimost python3 -c '
import json, sys, aiplan_aimost as A
spec = {"ref": sys.argv[1], "parts": [{"title": "Which base?", "options": ["Postgres", "SQLite"]}, {"title": "When?", "options": ["now", "later"]}]}
atts = []
for n in (1, 2):
    acts = [{"id": f"p{n}s{m}", "type": "button", **a} for m, a in enumerate(A.Sink().buttons(spec, n), 1)]
    atts.append({"text": spec["parts"][n - 1]["title"], "actions": acts})
    spec["parts"][n - 1]["actions"] = acts   # ai-most keeps the sink buttons in the spec (props <prefix>_ask)
print(json.dumps({"attachments": atts, "aimost_ask": {"ref": sys.argv[1], "parts": spec["parts"]}, "agent": "x"}))' "$Q")"
POST="$(api "$BOT" -d "{\"channel_id\":\"$CH\",\"message\":\"❓ $Q\",\"props\":$ACTS}" "$B/api/v4/posts" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
press() { api "$1" -d '{}' "$B/api/v4/posts/$POST/actions/$2"; }
# 3. alice presses "SQLite" on part 1 (a refusal would come as an ephemeral post, not in this response: checked by the effects)
press "$ALI" p1s2 >/dev/null
J="$(plan "$ADM" "$B/plugins/ai-plan/plan/api/plans/example/questions/${Q#*/}")"
ok "aiplan: part 1 answered with option 2" "$(node -pe 'JSON.stringify(JSON.parse(require("fs").readFileSync(0)).parts[0].answer?.options)' <<<"$J")" "[2]"
FEED="$(plan "$ADM" "$B/plugins/ai-plan/plan/api/feed?plan=example&limit=5")"
ok "aiplan: written by alice via chat" "$(node -pe 'const r=JSON.parse(require("fs").readFileSync(0)).rows.find(r=>r.ev==="answer"); `${r?.actor?.key}/${r?.via}`' <<<"$FEED")" "alice/chat"
P="$(api "$ADM" "$B/api/v4/posts/$POST")"
ok "post: done mark of part 1" "$(node -pe 'const m=JSON.parse(require("fs").readFileSync(0)).props.aimost_answers["1"]; `${m.option}/${m.by}/${m.done}`' <<<"$P")" "2/alice/plan"
ok "post: other props kept" "$(node -pe 'const p=JSON.parse(require("fs").readFileSync(0)).props; `${p.agent}/${p.aimost_ask.ref}`' <<<"$P")" "x/$Q"
# 4. part 2, then the same press again (aiplan: nothing to change → a refusal, the post unchanged)
press "$ALI" p2s1 >/dev/null
P="$(api "$ADM" "$B/api/v4/posts/$POST")"
ok "post: both parts marked" "$(node -pe 'Object.keys(JSON.parse(require("fs").readFileSync(0)).props.aimost_answers).sort().join()' <<<"$P")" "1,2"
AT2="$(node -pe 'JSON.parse(require("fs").readFileSync(0)).props.aimost_answers["2"].at' <<<"$P")"
press "$ALI" p2s1 >/dev/null
P="$(api "$ADM" "$B/api/v4/posts/$POST")"
ok "same answer again: aiplan refuses, the mark is not rewritten" "$(node -pe 'JSON.parse(require("fs").readFileSync(0)).props.aimost_answers["2"].at' <<<"$P")" "$AT2"
ok "same answer again: no new aiplan event" "$(plan "$ADM" "$B/plugins/ai-plan/plan/api/feed?plan=example&limit=20" | node -pe 'JSON.parse(require("fs").readFileSync(0)).rows.filter(r=>r.id===process.argv[1]&&r.ev!=="ask").length' "$Q")" "2"
# 5. a post whose ask is another question: the button is refused before aiplan is called
BAD="$(api "$BOT" -d "{\"channel_id\":\"$CH\",\"message\":\"x\",\"props\":$(sed "s#\"aimost_ask\": {\"ref\": \"$Q\"#\"aimost_ask\": {\"ref\": \"example/Q-999\"#" <<<"$ACTS")}" "$B/api/v4/posts" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
api "$ALI" -d '{}' "$B/api/v4/posts/$BAD/actions/p1s1" >/dev/null
ok "foreign ask: the post is not marked" "$(api "$ADM" "$B/api/v4/posts/$BAD" | node -pe 'String(!!JSON.parse(require("fs").readFileSync(0)).props.aimost_answers)')" "false"
# 6. a person's post with the same buttons and props (anyone can post attachments): never trusted
ADM_CH="$(api "$ADM" -d "[\"$ME\",\"$AL\"]" "$B/api/v4/channels/direct" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
Q2="$(plan "$ADM" -d '{"text":"Storage and timing","to":"alice","parts":[{"text":"Which base?","options":[{"label":"Postgres"},{"label":"SQLite"}]},{"text":"When?","options":[{"label":"now"},{"label":"later"}]}]}' \
  "$B/plugins/ai-plan/plan/api/plans/example/questions" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
PP="$(api "$ADM" -d "{\"channel_id\":\"$ADM_CH\",\"message\":\"x\",\"props\":${ACTS//$Q/$Q2}}" "$B/api/v4/posts" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
api "$ALI" -d '{}' "$B/api/v4/posts/$PP/actions/p1s1" >/dev/null
ok "a person's post: not answered in aiplan" "$(plan "$ADM" "$B/plugins/ai-plan/plan/api/plans/example/questions/${Q2#*/}" | node -pe 'JSON.parse(require("fs").readFileSync(0)).answered')" "0"
# 7. a direct call with an option the post does not offer (part 1 has options 1–2): refused
curl -s -o /dev/null -H "Authorization: Bearer $ALI" -H 'Content-Type: application/json' -H 'X-Requested-With: XMLHttpRequest' \
  -d "{\"user_id\":\"$AL\",\"post_id\":\"$POST\",\"context\":{\"v\":1,\"q\":\"$Q\",\"part\":1,\"option\":1}}" "$B/plugins/ai-plan/actions/answer"
ok "direct call, an option of the post: answered" "$(plan "$ADM" "$B/plugins/ai-plan/plan/api/plans/example/questions/${Q#*/}" | node -pe 'JSON.stringify(JSON.parse(require("fs").readFileSync(0)).parts[0].answer.options)')" "[1]"
curl -s -o /dev/null -H "Authorization: Bearer $ALI" -H 'Content-Type: application/json' -H 'X-Requested-With: XMLHttpRequest' \
  -d "{\"user_id\":\"$AL\",\"post_id\":\"$POST\",\"context\":{\"v\":1,\"q\":\"$Q\",\"part\":1,\"option\":3}}" "$B/plugins/ai-plan/actions/answer"
ok "direct call, an option not on the post: refused" "$(plan "$ADM" "$B/plugins/ai-plan/plan/api/plans/example/questions/${Q#*/}" | node -pe 'JSON.stringify(JSON.parse(require("fs").readFileSync(0)).parts[0].answer.options)')" "[1]"
# 7b. a post that offers only option 1 of part 1 (aiplan would take option 2): a direct call with option 2 is refused by the plugin
Q3="$(plan "$ADM" -d '{"text":"One button","to":"alice","parts":[{"text":"Which base?","options":[{"label":"Postgres"},{"label":"SQLite"}]},{"text":"When?","options":[{"label":"now"},{"label":"later"}]}]}' \
  "$B/plugins/ai-plan/plan/api/plans/example/questions" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
ONE="$(node -pe 'const p=JSON.parse(process.argv[1].split(process.argv[2]).join(process.argv[3])); p.aimost_ask.parts[0].actions=p.aimost_ask.parts[0].actions.slice(0,1); p.attachments[0].actions=p.attachments[0].actions.slice(0,1); JSON.stringify(p)' "$ACTS" "$Q" "$Q3")"
P3="$(api "$BOT" -d "{\"channel_id\":\"$CH\",\"message\":\"x\",\"props\":$ONE}" "$B/api/v4/posts" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')"
curl -s -o /dev/null -H "Authorization: Bearer $ALI" -H 'Content-Type: application/json' -H 'X-Requested-With: XMLHttpRequest' \
  -d "{\"user_id\":\"$AL\",\"post_id\":\"$P3\",\"context\":{\"v\":1,\"q\":\"$Q3\",\"part\":1,\"option\":2}}" "$B/plugins/ai-plan/actions/answer"
ok "direct call, an option aiplan has but the post does not offer: refused" "$(plan "$ADM" "$B/plugins/ai-plan/plan/api/plans/example/questions/${Q3#*/}" | node -pe 'JSON.parse(require("fs").readFileSync(0)).answered')" "0"
# 8. the action URL without Mattermost (no session): 401
ok "action without a session: 401" "$(curl -s -o /dev/null -w '%{http_code}' -d '{}' "$B/plugins/ai-plan/actions/answer")" "401"
exit $fail
