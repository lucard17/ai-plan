#!/usr/bin/env bash
# Regression of the plan CLI on a temporary base (import of src/example): date calculation, shift cascade, write refusals, immutable journal,
# report, build, read-only sql, days off, edit/drop/erase of a stage, "hanging", serve (home page, plan page, view,
# fresh data without a restart), closing a plan (close/reopen: refusals, plans/hanging/serve, report and "Done").
set -u
here="$(cd "$(dirname "$0")" && pwd)"; root="$(cd "$here/.." && pwd)"; P="$root/bin/aiplan"
# the run directory is removed on any exit (tmpfs: moving it to /tmp/rm used to pile up gigabytes of memory); PLAN_TEST_KEEP=1 keeps it
. "$here/lib/tmpdir.sh"; plan_tmpdir; T="$PLAN_TEST_T"
# ── the regression base is Postgres: the run's base is its own PG database made from a template (once
# per run, the schema by aiplan migrate), all bases are dropped from the server on any exit (hook in tmpdir.sh). PLAN_TEST_PG_URL
# is required; PLAN_TEST_ENGINE is the old switch: only pg is allowed (or unset) ──
case "${PLAN_TEST_ENGINE:-pg}" in pg) ;; *) echo "PLAN_TEST_ENGINE=$PLAN_TEST_ENGINE — the regression engine is pg only" >&2; exit 1 ;; esac
if [ -z "${PLAN_TEST_PG_URL:-}" ]; then echo "plan.test: PLAN_TEST_PG_URL is required (postgres://…/postgres)" >&2; exit 1; fi
skip() { echo "SKIP: $1"; }
# newdb <name> — a run base from the template, once per name (a repeat gives the same url).
# The call also lives inside $(…) (CS/PX wrappers), where the NEWDB cache is lost: the PG name is deterministic from the run and the name
# (plan_sh_<pid>_<name>), createdb is idempotent: a repeat returns the same url, not "already exists"
declare -A NEWDB; PG_T=""
newdb() {
    local name="$1"
    [ -n "${NEWDB[$name]:-}" ] && { printf '%s\n' "${NEWDB[$name]}"; return 0; }
    local id="plan_sh_${$}_$(printf '%s' "$name" | tr -c 'a-z0-9' '_' | tr -d '\n')"
    node "$here/lib/pgdb.mjs" createdb "$PLAN_TEST_PG_URL" "$id" "$PG_T" || exit 1
    NEWDB[$name]="$(node "$here/lib/pgdb.mjs" url "$PLAN_TEST_PG_URL" "$id")"
    printf '%s\n' "${NEWDB[$name]}"
}
# dbx <base> "<SQL>" — edits/checks bypassing the CLI (pgsync, helper lib/pgdb.mjs); dbx_get — the first
# value of the first row; dbx_loop — N insert runs in a transaction (tokens __I__/__ISO__/__UUID__)
dbx() { node "$here/lib/pgdb.mjs" exec "$1" "$2"; }
dbx_get() { node "$here/lib/pgdb.mjs" get "$1" "$2"; }
dbx_loop() { node "$here/lib/pgdb.mjs" loop "$1" "$2" "$3"; }
# run bases do not stay on the server: plan_sh_<pid>_* are removed by the run's prefix (newdb is called from $(…), so
# a recorded list cannot be relied on; the prefix with the pid finds the own run and leaves others alone); $T/pgdbs holds
# the template and whatever else was recorded explicitly; on a normal exit it is explicit, before the summary; the hook in cleanup (tmpdir.sh)
# is the safety net for a crash/signal, silent on an empty prefix/list
plan_pg_cleanup() {
    local f="$T/pgdbs" names bad=0
    node "$here/lib/pgdb.mjs" droplike "$PLAN_TEST_PG_URL" "plan_sh_${$}_" || bad=1
    if [ -f "$f" ] && [ -n "$(cat "$f" 2>/dev/null)" ]; then
        names="$(cat "$f")"
        # the list is cleared only after a successful drop: a dropdb failure keeps the names for a retry from the EXIT hook
        # shellcheck disable=SC2086  # base names, one per line, no spaces
        if node "$here/lib/pgdb.mjs" dropdb "$PLAN_TEST_PG_URL" $names; then : > "$f"; else bad=1; fi
    fi
    # own ones removed; next, the sweep of dead runs: killed (SIGKILL) sessions do not run the EXIT hook, and their bases
    # plan_sh_*/plan_tmpl_<pid>/plan_m*/plan_t_*/plan_s_*/plan_cp_*/plan_core_* stay on the server until cleaned by hand,
    # and get into the final 'plan%' count of the MR check
    plan_pg_sweep_dead || bad=1
    return $bad
}
# sweep of dead runs: a test base has its owner's pid in the name (plan_sh_<pid>_…, plan_mw_<pid>_… and so on
# from plan.core/pgmigrate/pgsync/pgschema/pgcopy); a base is dropped only when no such process exists on the machine
# (live parallel runs are left alone, the same principle as droplike "leaves others alone"; the pid may be
# taken by another process: then the base stays, quiet garbage is safer than someone else's run). The bare plan_tmpl (plan.core.test,
# a name without a pid) is not swept: its owner cannot be told, a race with a live core run
plan_pg_sweep_dead() {
    [ -n "${PLAN_TEST_PG_URL:-}" ] || return 0
    local n
    n="$(node --input-type=module -e 'const { openPgSync } = await import("file://" + process.argv[1] + "/src/pgsync.mjs");
const RX = /^plan_(?:sh|tmpl|core|mr|mw|ma|mg|m|t|s|cp)_([0-9]+)/;
const db = openPgSync(process.argv[2]);
try {
    let gone = 0;
    for (const r of db.prepare("select datname from pg_database where datname ~ ?").all("^plan_(?:sh|tmpl|core|mr|mw|ma|mg|m|t|s|cp)_[0-9]")) {
        const m = RX.exec(r.datname);
        if (!m) continue;
        const pid = Number(m[1]);
        if (pid < 2) continue;
        let alive = true;
        try { process.kill(pid, 0); } catch (e) { alive = e.code === "EPERM"; }
        if (alive) continue;
        db.exec("drop database if exists " + r.datname + " (force)");
        gone++;
    }
    console.log(String(gone));
} finally { db.close(); }' "$root" "$PLAN_TEST_PG_URL" 2>&1)" || { echo "plan.test: ⚠️ the sweep of dead runs failed: $n" >&2; return 1; }
    # the line format is like ok(): the sweep is also called from plan_pg_cleanup before ok/bad are defined, where ok does not exist yet
    if [ -n "$n" ] && [ "$n" != "0" ]; then echo "ok   pg sweep: bases of dead runs removed: $n"; fi
    return 0
}
plan_tmpdir_hook() { plan_pg_cleanup || echo "plan.test: ⚠️ not all run bases were removed from the server" >&2; }
# one template per run: a base from template0, the schema by aiplan migrate (a name with the pid: parallel runs do not get in each other's way)
PG_T="plan_tmpl_$$"
node "$here/lib/pgdb.mjs" createdb "$PLAN_TEST_PG_URL" "$PG_T" template0 || exit 1
printf '%s\n' "$PG_T" >> "$T/pgdbs"
PLAN_PG_URL="$(node "$here/lib/pgdb.mjs" url "$PLAN_TEST_PG_URL" "$PG_T")" "$P" migrate >/dev/null \
    || { echo "plan.test: aiplan migrate on the template $PG_T failed" >&2; plan_tmpdir_hook; exit 1; }
export PLAN_DB="$(newdb plan)"
# hermetic: the server is only an explicit PLAN_URL in the "two places" checks (the environment wins over $XDG_CONFIG_HOME/aiplan/env); the token is in the temporary directory
umask 077 # personal cache directories (XDG_RUNTIME_DIR) are 0700, as in real life
export PLAN_URL= XDG_RUNTIME_DIR="$T/rt" XDG_CONFIG_HOME="$T/cfg"; export PLAN_TZ=Europe/Moscow PLAN_MR_URL="https://git.example.com/group/{repo}/-/merge_requests/{n}"; unset PLAN_TOKEN PLAN_ENV_FILE PLAN_CMD PLAN_PUBLIC_URL PLAN_SERVICE_KEY PLAN_REMOTE_ACTOR PLAN_AGENT PLAN_ACTOR PLAN_NAME PLAN_VIA CLAUDECODE CLAUDE_CODE_SESSION_ID CLAUDE_CONFIG_DIR; mkdir -p "$T/rt" "$T/cfg"
fail=0; ok() { echo "ok   $1"; }; bad() { echo "FAIL $1"; fail=1; }
# a log entry without a stage in a program plan is only unplanned (--unplanned --why not shorter than WHY_MIN): this is how checks of other properties write it
UW="a regression record outside a stage: where from: a check, called by plan.test.sh; cannot wait: a test step"
expect() { local name="$1" want="$2"; shift 2; local got; got="$("$@" 2>&1)"; case "$got" in *"$want"*) ok "$name";; *) bad "$name — no «${want}» in: $got";; esac; }
# the tool's "today" is the day in the plan time zone (todayTz, PLAN_TZ=Europe/Moscow here), not the machine clock: after 21:00 UTC they differ
msk_today() { node -e 'process.stdout.write(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" }))'; }
# browser (headless Chrome/Chromium, $CHROME): missing or not starting is a visible SKIP; with PLAN_REQUIRE_BROWSER=1 (CI) the same is a FAIL.
# The check is a real launch (probe mode in browser.mjs), not just command -v: in sandboxes the binary is found, but Chrome
# crashes on start (read-only HOME, seccomp), and have_browser=1 on a dead browser also breaks the data expectations after page actions
have_browser=0; why_browser="not found"
if command -v "${CHROME:-google-chrome}" >/dev/null 2>&1; then
    why_browser="does not start"
    node "$here/lib/browser.mjs" "http://127.0.0.1:9" probe >/dev/null 2>&1 && have_browser=1
fi
if [ "$have_browser" = 0 ]; then
    if [ "${PLAN_REQUIRE_BROWSER:-}" = 1 ]; then bad "browser ${CHROME:-google-chrome} $why_browser, but PLAN_REQUIRE_BROWSER=1"; else echo "SKIP: browser (${CHROME:-google-chrome}) $why_browser — pages in the browser not checked"; fi
fi
browser() { local line; while IFS= read -r line; do case "$line" in ok*) echo "$line";; *) echo "$line"; fail=1;; esac; done \
    < <(node "$here/lib/browser.mjs" "$@" 2>&1 || echo "FAIL browser $2: the check crashed"); }
# test servers: the port is a free one from the kernel (not random: a taken port broke the start silently); readiness by polling the port up to 10 s
# in 0.1 s steps; the process died or did not come up is a loud FAIL (not a quiet pass onward with connection refusals)
freeport() { node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })'; }
ready() { local port="$1" pid="$2" what="$3" n; for n in $(seq 100); do (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && return 0
        kill -0 "$pid" 2>/dev/null || { bad "$what: process $pid exited without opening port $port"; return 1; }; sleep 0.1; done
    bad "$what: port $port not ready in 10 s"; return 1; }
ev() { "$P" sql "select count(*) n from my_events" | grep -oE '│ [0-9]+ +│ [0-9]+' | awk '{print $4}'; }
expect "import"                    "stages 4, events 2"  "$P" import "$root/src/example/plan.json" --events "$root/src/example/events.jsonl" --plan ex
expect "check clean"               "ok"                   "$P" check
"$P" add nn A "no context" 1 2>&1 | grep -q "no context: aiplan describe" && ok "add without --note: a warning" || bad "add without context is silent"
expect "check: stage without context" "nn: no context"   "$P" check
"$P" rm nn >/dev/null
expect "ls: goal on the critical path" "● c"              "$P" ls
expect "done without effect: refused" "--effect is required" "$P" done b
expect "mr of a wrong form: refused" "<repo!N> is required" "$P" mr b nope
expect "cycle: refused"            "dependency cycle"     "$P" add z A "cycle" 1 --waits z
expect "link to nowhere: refused"  "waits for a non-existent" "$P" add z A "hanging" 1 --waits nope
n0=$(ev); "$P" done b >/dev/null 2>&1; [ "$(ev)" = "$n0" ] && ok "a refusal does not write to the journal" || bad "a refusal wrote an event"
"$P" start x --at 2026-11-04 >/dev/null
expect "close before the start: refused" "before the start" "$P" done x --effect e --at 2026-11-01
# the goal's slip against the baseline before the shift depends on today's date (unstarted work moves from today): compare the increase
slipc() { "$P" slip | awk '$1 == "c" { print $2 + 0; f = 1 } END { if (!f) print 0 }'; }
sc0=$(slipc); c0=$("$P" show c | grep '"end"'); "$P" shift b +2 --why test >/dev/null
c1=$("$P" show c | grep '"end"'); [ "$c0" != "$c1" ] && ok "a cascading shift moves the goal" || bad "the goal did not move: $c0"
sc1=$(slipc); [ $((sc1 - sc0)) = 2 ] && ok "slip sees the goal's shift" || bad "goal slip: was $sc0, now $sc1, expected +2"
expect "report: milestone with effect" "an example effect" "$P" report
expect "sql on the rollup"         "Goal"                 "$P" sql "select title from state where critical = 1 and key = 'c'"
expect "sql is read-only"          "readonly"             "$P" sql "delete from items"
expect "the journal does not change" "append-only"        dbx "$PLAN_DB" "update events set ev='x'"
"$P" describe c "goal description" >/dev/null
expect "describe shows in show" "goal description" "$P" show c
# a Postgres base has no "file next to it": write the output explicitly into the run directory
expect "build"                     "ex.gantt.html"        "$P" build --out "$T/ex.gantt.html"
grep -q 'renderGantt(document' "$T/ex.gantt.html" && ok "gantt.html is self-contained" || bad "gantt.html has no render call"
# days off: three days from tomorrow (three in a row always contain a working day): past days do not move unstarted work
dplus() { node -e 'process.stdout.write(new Date(Date.now() + process.argv[1] * 864e5).toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" }))' "$1"; }
off1=$(dplus 1); off2=$(dplus 2); off3=$(dplus 3)
c2=$("$P" show c | grep '"end"'); "$P" off "$off1" "$off3" --why test >/dev/null
c3=$("$P" show c | grep '"end"'); [ "$c2" != "$c3" ] && ok "days off move dates" || bad "days off did not move the goal: $c2"
expect "off: list"                 "$off3  test"          "$P" off
"$P" off --rm "$off3" >/dev/null; "$P" off | grep -q "$off3" && bad "off --rm did not remove the day" || ok "off --rm removes a day"
"$P" off --rm "$off1" >/dev/null; "$P" off --rm "$off2" >/dev/null
expect "set: edit a stage"         '"dur": 3'             sh -c "\"$P\" set x --dur 3 >/dev/null && \"$P\" show x"
expect "set: cycle: refused"       "dependency cycle"     "$P" set a --waits c
expect "drop of what others wait for: refused" "waits for the dropped" "$P" drop b --why test
"$P" add y B "extra" 1 >/dev/null; "$P" start y >/dev/null
expect "rm with events: refused"   "drop --why"           "$P" rm y
"$P" drop y --why "not needed" >/dev/null
expect "drop: the stage leaves ls" "Parallel"             sh -c "\"$P\" ls | grep -c extra; \"$P\" ls"
"$P" ls | grep -q extra && bad "a dropped stage in ls" || ok "a dropped stage is not in ls"
"$P" add q B "typo" 1 >/dev/null; expect "rm without events" "erased q" "$P" rm q
"$P" review x --why "decide app!7 https://example.kaiten.ru/space/1/card/73584279" >/dev/null
expect "hanging: waits for a decision" "waits for a decision (1)" "$P" hanging
"$P" person bob "Bob" >/dev/null; "$P" set c --who bob >/dev/null
# the off day is the stage's own start day: the dates follow today, a fixed range would fall out of the stage's dates
a0=$("$P" show c | grep '"end"'); cst=$("$P" show c | grep '"start"' | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}' | head -1); "$P" off "$cst" "$cst" --who bob >/dev/null
a1=$("$P" show c | grep '"end"'); [ "$a0" != "$a1" ] && ok "an assignee's own day off moves their stage" || bad "bob's day off on $cst did not move c: $a0"
expect "set: assignee without person: refused" "no assignee" "$P" set a --who nobody
expect "id <plan>/<key> instead of --plan" '"key": "c"' "$P" show ex/c
# an address without a key gives a hint, not a stack: an empty address reached parameter binding and crashed the command
expect "show without a key: hint"      "what to show?"       "$P" show --plan ex
expect "show without a key: no stack"  "aiplan ls --plan ex"   "$P" show --plan ex
"$P" wait b --why "queue" >/dev/null
expect "hanging: waits for something external" "waits for something external (1)" "$P" hanging
expect "log: a log entry on a stage" "L-1"                "$P" log "fixed a typo https://example.kaiten.ru/space/1/card/7358427" --item ex/a --mr app!9
expect "log without a plan: refused" "what is the entry for" "$P" log "x"
expect "log: bad MR: refused"      "repo!N"               "$P" log "x" --plan ex --mr nope
expect "log: list"                 "ex/a"                 "$P" log
expect "report: log entry and Kaiten" "[Kaiten 7358427]"  "$P" report --plan ex
expect "report: milestone without a card" "⚠️ none"       "$P" report --plan ex
"$P" export --structure > "$T/s.json"
expect "apply: no changes"         "add: —"               "$P" apply "$T/s.json"
node -e "const f='$T/s.json',j=JSON.parse(require('fs').readFileSync(f));j.items=j.items.filter(i=>i.key!=='x');j.items.find(i=>i.key==='c').waits=['b'];j.items.push({key:'n',track:'B',title:'new',dur:2,waits:['c']});require('fs').writeFileSync(f,JSON.stringify(j))"
expect "apply: difference"         "drop (has events): x" "$P" apply "$T/s.json"
expect "apply: drop without --why: refused" "--why is required" "$P" apply "$T/s.json" --yes
expect "apply --yes"               "applied"              "$P" apply "$T/s.json" --why "rebuild" --yes
expect "apply: new stage in the plan" "new"               "$P" ls
"$P" ls | grep -q "Parallel" && bad "apply: dropped x stayed in ls" || ok "apply: the dropped stage left the calculation"
expect "apply: the dropped stage's journal is intact" "drop" "$P" show x
expect "rebaseline without --why: refused" "--why is required" "$P" rebaseline
"$P" rebaseline --why test >/dev/null; expect "rebaseline: slip is empty after fixing" "" "$P" slip
[ -z "$("$P" slip)" ] && ok "rebaseline reset the difference" || bad "after rebaseline slip is not empty"
expect "track: rename"             "track B changed"      "$P" track B "Track B2"
expect "track --rm of a non-empty one: refused" "move them" "$P" track B --rm
"$P" add w1 A "question before the start" 1 >/dev/null; "$P" review w1 --why "what to do?" --at 2026-10-01 >/dev/null
expect "review does not start a stage" '"status": "plan"' "$P" show w1
"$P" show w1 | grep -q "\"start\": \"2026-10-01\"" && bad "a stage with a question froze on the question's date" || ok "an unstarted stage with a question moves from today"
"$P" add w2 A "closed without a start" 5 --after 2026-12-01 >/dev/null; "$P" done w2 --effect e --at 2026-11-02 >/dev/null
s2=$("$P" show w2 | grep -o '"start": "[0-9-]*"' | cut -d'"' -f4); [ "$s2" \< "2026-11-03" ] && ok "closed without start: the start is not after the end" || bad "start $s2 is after the close 2026-11-02"
"$P" add w3 A "input" 3 >/dev/null; "$P" add w4 A "started early" 1 --waits w3 >/dev/null; "$P" start w4 >/dev/null
expect "check: started before its input: a warning" "w4 started, but w3" "$P" check
port=$(freeport); "$P" serve --port "$port" >/dev/null 2>&1 & spid=$!
ready "$port" "$spid" "serve"
expect "serve: home page is For me" '"/api/for-me"'          curl -s "127.0.0.1:$port/"
expect "serve: /hanging is the full Hanging" '"/api/hanging"' curl -s "127.0.0.1:$port/hanging"
expect "serve: For me without an account — nothing is mine" '"kind":"me","title":"For me"' curl -s "127.0.0.1:$port/api/for-me"
curl -s "127.0.0.1:$port/api/for-me" | grep -q '"me":null,"questions":\[\],"asked":\[\],"stages":\[\]' && ok "serve: For me without an account has empty lists" || bad "serve: For me without an account — $(curl -s "127.0.0.1:$port/api/for-me" | head -c 300)"
expect "serve: hanging in the view" '"kind":"external"'   curl -s "127.0.0.1:$port/api/hanging"
expect "serve: plan page"          "renderGantt"          curl -s "127.0.0.1:$port/p/ex"
expect "serve: goal in the view"   '"goal":{"key":"c"'    curl -s "127.0.0.1:$port/api/p/ex"
expect "serve: milestone in the view" '"milestone":{"key":"c"' curl -s "127.0.0.1:$port/api/p/ex"
expect "serve: all plans"          '"groups":[{"key":"ex"' curl -s "127.0.0.1:$port/api/all"
expect "serve: milestone in groups" '"milestone":{"key":"c"' curl -s "127.0.0.1:$port/api/all"
expect "serve: log in the stage journal" "L-1@local: fixed" curl -s "127.0.0.1:$port/api/p/ex"
expect "serve: done"               '"kind":"log"'         curl -s "127.0.0.1:$port/api/done?since=2020-01-01"
expect "serve: no plan: 404"       "no plan"              curl -s "127.0.0.1:$port/p/nope"
"$P" deployed b >/dev/null
expect "serve: fresh data without a restart" '"key":"b","track":"A","title":"Delivery","status":"observe"' curl -s "127.0.0.1:$port/api/p/ex"
# the author in views: an agent's write (PLAN_AGENT) and writes without an account (the base owner); imported ones are "before the move"
PLAN_AGENT=bot "$P" log "agent's write" --item ex/b >/dev/null
# an account's agent has an owner: "agent helper · for Anna"
PLAN_ACTOR='{"id":"501","email":"ann@x.ru","name":"Anna"}' PLAN_AGENT=helper "$P" log "Anna's agent's write" --item ex/b >/dev/null
expect "feed: agent with an owner" "agent helper · for Anna" "$P" feed --plan ex
expect "feed: --who ~base is the base owner" "base owner · cli" "$P" feed --plan ex --who "~base"
"$P" feed --plan ex --who "~base" | grep -q "for Anna\|before the move" && bad "feed --who ~base: others' writes" || ok "feed --who ~base: only writes without an account"
expect "feed: --who local agent"   "agent bot" "$P" feed --plan ex --who bot
expect "view: agent author of a log entry" '"actor":{"key":"bot","name":"bot","kind":"agent","owner_key":null},"via":"cli"' curl -s "127.0.0.1:$port/api/p/ex"
expect "view: imported is before the move" '"actor":null,"via":"legacy"' curl -s "127.0.0.1:$port/api/p/ex"
# program areas: aiplan area (owner), in the plan index and in the plan view; "-" removes it
expect "area: set"                 "area of plan ex: Check" "$P" area "  Check " --plan ex
expect "area: in plans"            "area Check"           "$P" plans
expect "area: no argument: refused" "aiplan area -"         "$P" area --plan ex
expect "area: too long: refused"   "up to 64 characters"  "$P" area "$(printf 'x%.0s' $(seq 1 65))" --plan ex
expect "serve: area in the plan view" '"area":"Check"'    curl -s "127.0.0.1:$port/api/p/ex"
expect "feed: CLI shows agent and base owner" "agent bot" "$P" feed --plan ex
expect "feed: CLI before the move" "before the move"      "$P" feed --plan ex --via legacy
"$P" feed --via agent | grep -q "base owner" && bad "feed --via agent: a person's write" || ok "feed --via agent: only agents"
expect "feed: bad via: refused"    "via: human|agent"     "$P" feed --via zz
expect "feed: --since"             "no writes"            "$P" feed --since 2099-01-01
# "more" carries the filters: the next page has the same selection
expect "feed: \"more\" with filters" "more: aiplan feed --plan ex --who ~base --via cli --kind event --limit 1 --before" "$P" feed --plan ex --who "~base" --via cli --kind event --limit 1
nx="$("$P" feed --plan ex --who "~base" --via cli --kind event --limit 1 | sed -n 's/^… more: aiplan //p')"
pg2="$([ -n "$nx" ] && eval "\"\$P\" $nx" | grep -v '^… more')"
[ -n "$pg2" ] && ! echo "$pg2" | grep -qv "base owner · cli" && ok "feed: the next page by the hint has the same selection" || bad "feed: the next page by «${nx}» — $pg2"
expect "serve: feed"               '"kind":"feed"'         curl -s "127.0.0.1:$port/api/feed"
expect "serve: feed page with a filter" '"/api/feed?via=agent"' curl -s "127.0.0.1:$port/feed?via=agent&junk=1"
for q in via=zz limit=0 limit=x since=2026-13-01 x=1 before=x; do expect "serve: feed ?$q: 400" "400" curl -s -o /dev/null -w '%{http_code}' "127.0.0.1:$port/api/feed?$q"; done
expect "serve: feed limit"         '"next":"' curl -s "127.0.0.1:$port/api/feed?limit=1"
curl -s "127.0.0.1:$port/api/feed?since=2099-01-01" | grep -q '"rows":\[\]' && ok "serve: feed since" || bad "serve: feed since does not filter"
expect "serve: feed has the base owner among authors" '"baseOwner":true' curl -s "127.0.0.1:$port/api/feed"
# /ui/vendor — the page's libraries by a whitelist of names: the request path does not reach the fs (--path-as-is: curl does not collapse ../)
vh() { curl -s --path-as-is -o /dev/null -w '%{http_code}' "$@"; }
expect "serve: /ui/vendor serves mermaid" "200" vh "127.0.0.1:$port/ui/vendor/mermaid-12.3.0.min.js"
curl -s -D - -o /dev/null "127.0.0.1:$port/ui/vendor/marked-18.1.3.umd.js" | grep -qi '^cache-control: public, max-age=31536000, immutable' && ok "serve: /ui/vendor is cached for a year" || bad "serve: /ui/vendor without a long cache"
for v in "../core.mjs" "%2e%2e/core.mjs" "..%2fcore.mjs" "README.md" "marked.LICENSE" "mermaid.min.js" "mermaid-12.3.0.min.js/"; do
    expect "serve: /ui/vendor/$v: 404" "404" vh "127.0.0.1:$port/ui/vendor/$v"; done
grep -q '"/ui/vendor/marked-18.1.3.umd.js"' <(curl -s "127.0.0.1:$port/p/ex") && ok "serve: the page takes marked from /ui/vendor" || bad "serve: the page without /ui/vendor"
# the page's CSP: a header on every HTML response, the nonce is new on every response and matches the scripts' nonce; JSON gets default-src 'none'
. "$here/lib/csp-check.sh"
csp_check "serve" "127.0.0.1:$port/p/ex"; csp_check "serve: home page" "127.0.0.1:$port/"; csp_check "serve: hanging" "127.0.0.1:$port/hanging"; csp_check "serve: feed" "127.0.0.1:$port/feed"
curl -s -D - -o /dev/null "127.0.0.1:$port/api/hanging" | grep -qi "^content-security-policy: default-src 'none'; frame-ancestors 'none'" && ok "serve: JSON has CSP default-src 'none'" || bad "serve: JSON without CSP"
curl -s -D - -o /dev/null "127.0.0.1:$port/nope" | grep -qi "^x-content-type-options: nosniff" && ok "serve: 404 has nosniff" || bad "serve: 404 without nosniff"
# pages in the browser: a JS error (an undeclared variable and so on) gives an empty screen with a green HTML response; only this catches it
if [ "$have_browser" = 1 ]; then
    browser "http://127.0.0.1:$port" pages / /hanging /all /done /feed /p/ex "/p/ex#b"
    # "For me" without an account (local serve without PLAN_ACTOR): a note and the link to the full Hanging
    browser "http://127.0.0.1:$port" me / anon
    browser "http://127.0.0.1:$port" feed /feed
    browser "http://127.0.0.1:$port" done "/done?since=2020-01-01"
    # a stage panel with a long journal and a line without spaces: it scrolls to the last entry and is not wider than itself
    for n in $(seq 1 25); do "$P" log "journal entry $n https://example.com/$(printf 'a%.0s' $(seq 1 160))" --item ex/c >/dev/null; done
    for sz in "1440 900" "1024 768"; do browser "http://127.0.0.1:$port" panel "/p/ex#c" $sz; done
    browser "http://127.0.0.1:$port" author "/p/ex#b" "agent bot" "agent helper · owner Anna" "base owner · cli"; browser "http://127.0.0.1:$port" author "/p/ex#a" "before the move"
    browser "http://127.0.0.1:$port" frame "/p/ex#b" ex "$("$P" export --plan ex --structure | node -e 'let b="";process.stdin.on("data",(d)=>b+=d).on("end",()=>console.log(JSON.parse(b).tracks.map((t)=>t.key).join(",")))')"
    # a panel opened by #key survives someone else's write: polling is sped up (?poll), the write is a log entry on the same stage
    browser "http://127.0.0.1:$port" live "/p/ex#b" "browser-marker" "\"$P\" log browser-marker --item ex/b"
    # stage description in markdown: markup, XSS, MR links, mermaid (lazy loading, an error, duplicates, a race); width and full screen
    "$P" add md A "markdown description" 1 --note "$(cat "$here/lib/md-desc.md")" >/dev/null
    "$P" add md2 A "second diagram" 1 --note "$(cat "$here/lib/md-desc2.md")" >/dev/null
    browser "http://127.0.0.1:$port" md "/p/ex#md" a md2
    browser "http://127.0.0.1:$port" wide "/p/ex#c"
    # inputs/outputs of c come from the plan structure (the checks above rebuild it): inputs are c's waits, outputs are stages with c in waits
    # an input hidden by a filter: the assignee of c (?who=) differs from the input's, so the input is not in the filtered view
    fl="$("$P" export --plan ex --structure | node -e 'let b="";process.stdin.on("data",(d)=>b+=d).on("end",()=>{const it=JSON.parse(b).items,c=it.find((i)=>i.key==="c");
        const w=c.waits??[],o=it.filter((i)=>(i.waits??[]).includes("c")).map((i)=>i.key),h=w.find((k)=>it.find((i)=>i.key===k)?.who!==c.who);
        console.log([w.join(","),o.join(","),c.who??"",h??""].join("|"))})')"
    IFS='|' read -r fin fout fwho fhid <<<"$fl"
    "$P" mr c app!11 >/dev/null
    browser "http://127.0.0.1:$port" flow "/p/ex#c" ex "$fin" "$fout"
    # "All plans": the first stage is opened by a click on the row (without a history entry); "back" after following an input returns to it
    browser "http://127.0.0.1:$port" flow "/all" ex "$(echo "$fin" | sed 's/[^,]\+/ex\/&/g')" "$(echo "$fout" | sed 's/[^,]\+/ex\/&/g')" ex/c
    if [ -n "$fwho" ] && [ -n "$fhid" ]; then browser "http://127.0.0.1:$port" flowhidden "/p/ex?who=$fwho#c" "$fhid"; else bad "flowhidden: no input of c with another assignee ($fl)"; fi
    "$P" build --out "$T/md.gantt.html" >/dev/null; browser "file://" build "$T/md.gantt.html#md"
    "$P" rm md >/dev/null; "$P" rm md2 >/dev/null
    # CSP is the second wall behind DOMPurify: harmful markdown in a stage description, a journal and a question (own base); a plan page with
    # the panel and a diagram, "Hanging", "Feed", "All plans". clean is as is; blocked is a copy without DOMPurify (CSP holds alone);
    # exec is a copy without DOMPurify and without CSP (the probe must catch execution, otherwise blocked proves nothing).
    # In md-csp.md: javascript: goes through void() (a result string would replace the document, and exec would not see execution); there is no HTML comment:
    # without DOMPurify it reaches the UI, which does not expect comments
    CS() { PLAN_DB="$(newdb cs)" "$P" "$@"; }
    mcsp="$(cat "$here/lib/md-csp.md")"
    CS init cs "CSP" >/dev/null; CS track A "Track" --plan cs >/dev/null
    CS add ev A "harmful markdown" 1 --plan cs --note "$mcsp" >/dev/null
    CS log "$mcsp" --item cs/ev >/dev/null; CS review cs/ev --why "$mcsp" >/dev/null
    # a question with harmful markdown in all fields (text, options, recommendation, cost of waiting) and an answer: the "Questions" window
    CS ask cs/ev "$mcsp" --option "$mcsp" --option "second" --rec "$mcsp" --cost "$mcsp" >/dev/null; CS ask cs "$mcsp" >/dev/null; CS answer cs/Q-3 "$mcsp" >/dev/null
    # a board with harmful text in the titles and a comment: the "Boards" pages put it as text (no markdown there)
    bx='<img src=x onerror=window.__xss="board-img"> <script>window.__xss="board-script"</script> <a href="javascript:void(window.__xss=\x27board-link\x27)">x</a>'
    CS space add x "X" >/dev/null; CS board add x/board "$bx" >/dev/null; CS kcard add x/board "$bx" --labels "<img src=x onerror=alert(1)>" >/dev/null; CS kcard comment K-1 "$mcsp" >/dev/null
    cspruns() { local want="$1" dir="$2" pt cpid; pt=$(freeport); PLAN_DB="$(newdb cs)" node "$dir/plan.mjs" serve --port "$pt" >/dev/null 2>&1 & cpid=$!
        ready "$pt" "$cpid" "serve csp ($want)" && browser "http://127.0.0.1:$pt" csp "$want" "/p/cs#ev" / /feed /all /questions /boards /b/x/board; kill "$cpid" 2>/dev/null; wait "$cpid" 2>/dev/null; }
    cspruns clean "$root/src"
    rm -rf "$T/mut1" "$T/mut2"; cp -r "$root/src" "$T/mut1"
    node -e 'const f=process.argv[1],fs=require("fs"),a="    return (MD = { md, pure, svg, inl, pureInl });",t=fs.readFileSync(f,"utf8");if(!t.includes(a))process.exit(1);
        fs.writeFileSync(f,t.replace(a,"    for (const p of [pure, svg, pureInl]) p.sanitize = (t) => document.createRange().createContextualFragment(String(t));\n"+a))' "$T/mut1/ui/panel.js" \
        && ok "csp: a copy without DOMPurify is built" || bad "csp: the DOMPurify mutation did not apply (mdEngine changed?)"
    cp -r "$T/mut1" "$T/mut2"
    # without CSP: a page policy that lets everything in (just dropping the header is not possible: local serve sets a non-HTML default policy)
    node -e 'const f=process.argv[1],fs=require("fs"),a="const cspOf = (nonce, { meta = false } = {}) => [",t=fs.readFileSync(f,"utf8");if(!t.includes(a))process.exit(1);
        fs.writeFileSync(f,t.replace(a,"const cspOf = () => \"default-src * data: blob: \x27unsafe-inline\x27 \x27unsafe-eval\x27\";\nconst cspWas = (nonce, { meta = false } = {}) => ["))' "$T/mut2/core.mjs" \
        && ok "csp: a copy without DOMPurify and without CSP is built" || bad "csp: the CSP mutation did not apply (pageHeaders changed?)"
    cspruns blocked "$T/mut1"
    cspruns exec "$T/mut2"
    rm -rf "$T/mut1" "$T/mut2"
    # markdown outside the panel, own base: the plan description and the close reason (block), "Hanging"/"Done"/"Feed"/hint (inline)
    PX() { PLAN_DB="$(newdb mx)" "$P" "$@"; }
    mi="$(cat "$here/lib/md-inline.txt")"; mb="$(cat "$here/lib/md-plan.md")"
    PX init mx "Markdown everywhere" >/dev/null; PX track A "Track" --plan mx >/dev/null
    PX about "$mb" --plan mx >/dev/null
    PX add a A "inline" 1 --plan mx --note "$mi" >/dev/null; PX add b A "milestone" 1 --plan mx --note "$mi" >/dev/null
    PX add c A "parked" 1 --plan mx --note "c" >/dev/null
    cut="$(printf 'y%.0s' $(seq 140)) [a link across the edge](https://example.com/cut2) $(printf 'x%.0s' $(seq 40)) [a long link to the end](https://example.com/cut) tail"
    PX add d A "cut" 1 --plan mx --note "$cut" >/dev/null
    PX add e A "bold on the edge" 1 --plan mx --note "**$(printf 'z%.0s' $(seq 200))**" >/dev/null
    PX add f A "emoji on the edge" 1 --plan mx --note "$(printf '😀%.0s' $(seq 200))" >/dev/null
    PX review mx/a --why "$mi" >/dev/null; PX review mx/d --why "$cut" >/dev/null
    PX done mx/b --effect "$mi" >/dev/null; PX log "$mi" --item mx/b >/dev/null; PX park mx/c --why "$mi" >/dev/null
    PX init mc "Closed" >/dev/null; PX track T "Track" --plan mc >/dev/null; PX add k T "stage" 1 --plan mc --note k >/dev/null
    PX done mc/k --effect e >/dev/null; PX close mc --why "$mb" >/dev/null
    mport=$(freeport); PLAN_DB="$(newdb mx)" "$P" serve --port "$mport" >/dev/null 2>&1 & mpid=$!
    if ready "$mport" "$mpid" "serve markdown"; then browser "http://127.0.0.1:$mport" mdall mx mc; fi
    kill "$mpid" 2>/dev/null; wait "$mpid" 2>/dev/null
    PX build --plan mx --out "$T/mx.gantt.html" >/dev/null; browser "file://" mdbuild "$T/mx.gantt.html"
fi
kill "$spid" 2>/dev/null; wait "$spid" 2>/dev/null
# the calendar by prefix sums and the view cache give byte-identical views to a direct pass over the days
browser_like() { local line; while IFS= read -r line; do case "$line" in ok*) echo "$line";; *) echo "$line"; fail=1;; esac; done < <(node "$here/lib/views-equal.mjs" "$@" 2>&1 || echo "FAIL views: the check crashed"); }
browser_like "$PLAN_DB"
"$P" init other "Second" >/dev/null
expect "two plans: --plan is needed" "which plan?"        "$P" ls
# milestone: milestone is the name, goal is the former one: the CLI prints "milestone", goal is the same, with a warning in stderr
expect "plans: \"milestone\" in the plan line" "· milestone c" "$P" plans
expect "milestone CLI: prints \"milestone:\"" "milestone: c" "$P" milestone c --plan ex
expect "milestone: no such stage: refused" "no stage q"   "$P" milestone q --plan ex
expect "goal <stage>: the milestone is only milestone, refused with a hint" "the plan's milestone — aiplan milestone" "$P" goal c --plan ex
"$P" goal c --plan ex >/dev/null 2>&1 && bad "goal <stage>: exit code 0" || ok "goal <stage>: non-zero exit code"
MS_DB="$(newdb milestone-cli)"
env PLAN_DB="$MS_DB" "$P" init msi "Milestone" --milestone k >/dev/null
expect "init --milestone: both columns" "'k/k'" env PLAN_DB="$MS_DB" "$P" sql --plan msi "select goal || '/' || milestone a from plans"
expect "init --goal: refused with a --milestone hint" "--milestone k" env PLAN_DB="$MS_DB" "$P" init msg "Former name" --goal k
# closing a plan: close / reopen, the plan_closes journal, append-only
expect "close without --why: refused" "--why"             "$P" close ex
expect "close with open stages: refused with a list" "ex/b  deployed" "$P" close ex --why "test"
"$P" plans | grep -q "^ex " && ok "a refused close did not close the plan" || bad "ex closed by a refused close"
"$P" init cl "Being closed" >/dev/null; "$P" track T "Track" --plan cl >/dev/null; "$P" add k T "the only one" 1 --plan cl >/dev/null
"$P" done cl/k --effect "effect of the closed" >/dev/null; "$P" log "log entry of the closed" --plan cl --unplanned --why "$UW" >/dev/null
"$P" init cl2 "Abandoned" >/dev/null; "$P" track T "Track" --plan cl2 >/dev/null; "$P" add r T "with a question" 1 --plan cl2 >/dev/null
"$P" review cl2/r --why "a question before closing" >/dev/null
expect "hanging: visible before closing" "cl2/r"          "$P" hanging
expect "close: everything is done" "plan cl closed"       "$P" close cl --why "the program is finished"
expect "close --force: open ones in the answer" "open: r" "$P" close cl2 --why "abandoned" --force
expect "close again: refused"      "already closed"       "$P" close cl --why "more"
"$P" plans | grep -q "^cl " && bad "a closed plan in plans" || ok "plans: no closed plan"
expect "plans --all: a mark"       "closed 20"            sh -c "\"$P\" plans --all | grep '^cl '"
"$P" hanging | grep -q "cl2/r" && bad "hanging: a closed plan hangs" || ok "hanging: no closed plan"
expect "start in a closed plan: refused" "aiplan reopen cl" "$P" add k2 T "more" 1 --plan cl
expect "event in a closed plan: refused" "aiplan reopen cl2" "$P" start cl2/r
expect "log in a closed plan: refused" "aiplan reopen cl"   "$P" log "more" --plan cl --unplanned --why "$UW"
expect "ls of a closed plan reads" "closed"               "$P" ls --plan cl
expect "show of a closed plan reads" '"status": "done"'   "$P" show cl/k
expect "export of a closed plan reads" '"title": "Being closed"' "$P" export --plan cl
expect "report: milestone of the closed" "effect of the closed" "$P" report
expect "report: log entry of the closed" "log entry of the closed" "$P" report --plan cl
expect "the close journal does not change" "append-only"  dbx "$PLAN_DB" "delete from plan_closes"
port=$(freeport); "$P" serve --port "$port" >/dev/null 2>&1 & spid=$!
ready "$port" "$spid" "serve"
# a closed plan does not hang; it is in the page's plan list (/api/plans-index), with the close date (the "closed" group at the bottom of the side list)
hang_rows="$(curl -s "127.0.0.1:$port/api/hanging" | node -e 'let b="";process.stdin.on("data",(d)=>b+=d).on("end",()=>{const v=JSON.parse(b);
    console.log(v.rows.some((r)=>r.plan==="cl"||r.plan==="cl2")?"hangs":"")})')"
hang_plans="$(curl -s "127.0.0.1:$port/api/plans-index" | node -e 'let b="";process.stdin.on("data",(d)=>b+=d).on("end",()=>{const v=JSON.parse(b);
    console.log(v.filter((p)=>p.closed).map((p)=>p.name).sort().join(","))})')"
[ "$hang_rows" = "" ] && [ "$hang_plans" = "cl,cl2" ] && ok "serve: a closed plan is not in Hanging, it is closed in the plan list" || bad "serve: closed plans in Hanging/the list — «$hang_rows» / «$hang_plans»"
curl -s "127.0.0.1:$port/api/all" | grep -q '"key":"cl"\|"key":"cl2"' && bad "serve: a closed plan on /all" || ok "serve: no closed plan on /all"
expect "serve: /all has the open ones" '"key":"ex"'       curl -s "127.0.0.1:$port/api/all"
expect "serve: direct address of a closed plan" '"closed":{"at"' curl -s "127.0.0.1:$port/api/p/cl"
expect "serve: page of a closed plan" "renderGantt"       curl -s "127.0.0.1:$port/p/cl2"
# the area screen (plan-area-view): /api/all?area=<name> — only the open plans of the area (ex is "Check", other has none); an unknown area
# is an empty Gantt; a bad area is 400; the load is over the area's plans; the page embeds the view and polls /api/all?area=<name>
expect "serve: /api/all?area: the area's plans" '"groups":[{"key":"ex"' curl -s "127.0.0.1:$port/api/all?area=Check"
expect "serve: /api/all?area: the title and the name" '"title":"Area: Check","area":"Check"' curl -s "127.0.0.1:$port/api/all?area=Check"
curl -s "127.0.0.1:$port/api/all?area=Check" | grep -q '"key":"other"' && bad "serve: /all?area=Check has a plan of another area" || ok "serve: /all?area=Check has no plan of another area"
expect "serve: /api/all?area: an unknown area is empty" '"groups":[],' curl -s "127.0.0.1:$port/api/all?area=Nope"
expect "serve: /api/all?area: an unknown area still names the screen" '"title":"Area: Nope"' curl -s "127.0.0.1:$port/api/all?area=Nope"
[ "$(curl -s -o /dev/null -w '%{http_code}' "127.0.0.1:$port/api/all?area=a%0Ab")" = 400 ] && ok "serve: /api/all?area two lines: 400" || bad "serve: /api/all?area two lines is not 400"
[ "$(curl -s -o /dev/null -w '%{http_code}' "127.0.0.1:$port/api/all?area=$(printf 'x%.0s' $(seq 1 65))")" = 400 ] && ok "serve: /api/all?area over 64: 400" || bad "serve: /api/all?area over 64 is not 400"
[ "$(curl -s "127.0.0.1:$port/api/load-all?area=Check")" = "$(curl -s "127.0.0.1:$port/api/load-all?plans=ex")" ] && ok "serve: /api/load-all?area: the load of the area's plans" || bad "serve: /api/load-all?area differs from the same plans"
expect "serve: page /all?area: the view"        '"area":"Check"' curl -s "127.0.0.1:$port/all?area=Check"
expect "serve: page /all?area: polling the area" 'fetch("/api/all?area=Check"' curl -s "127.0.0.1:$port/all?area=Check"
[ "$(curl -s -o /dev/null -w '%{http_code}' "127.0.0.1:$port/all?area=a%0Ab")" = 400 ] && ok "serve: page /all?area bad: 400" || bad "serve: page /all?area bad is not 400"
expect "serve: Done has the closed plan's milestone" '"id":"cl/k"' curl -s "127.0.0.1:$port/api/done?since=2020-01-01"
expect "serve: Done has the closed plan's log entry" "log entry of the closed" curl -s "127.0.0.1:$port/api/done?since=2020-01-01"
# task report (task-report-dashboard): the API and the page of the local serve, the CLI (the same view)
expect "serve: /api/task-report"            '"kind":"task-report"' curl -s "127.0.0.1:$port/api/task-report"
expect "serve: /api/task-report: the area filter" '"area":"Check"' curl -s "127.0.0.1:$port/api/task-report?area=Check"
expect "serve: /api/task-report: the plan row" '"plan":"ex"' curl -s "127.0.0.1:$port/api/task-report?area=Check"
expect "serve: /api/task-report: unknown area is empty" '"rows":[]' curl -s "127.0.0.1:$port/api/task-report?area=Nope"
expect "serve: /api/task-report: a bad date is 400" "400" sh -c "curl -s -o /dev/null -w '%{http_code}' '127.0.0.1:$port/api/task-report?from=nope'"
expect "serve: /api/task-report: an unknown parameter is 400" "400" sh -c "curl -s -o /dev/null -w '%{http_code}' '127.0.0.1:$port/api/task-report?junk=1'"
expect "serve: /api/task-report: from > to is 400" "400" sh -c "curl -s -o /dev/null -w '%{http_code}' '127.0.0.1:$port/api/task-report?from=2026-12-21&to=2026-12-20'"
expect "serve: /api/task-report: the two indicators" '"status":null' curl -s "127.0.0.1:$port/api/task-report?area=Check"
expect "serve: /api/task-report: the assignee names" '"assigneeNames":' curl -s "127.0.0.1:$port/api/task-report?area=Check"
expect "serve: /api/task-report: the summary fields" '"noForecast":' curl -s "127.0.0.1:$port/api/task-report?area=Check"
expect "serve: /api/task-report: a period over 366 days is 400" "400" sh -c "curl -s -o /dev/null -w '%{http_code}' '127.0.0.1:$port/api/task-report?from=2000-01-01&to=2026-01-01'"
expect "serve: page /task-report: the view" '"kind":"task-report"' curl -s "127.0.0.1:$port/task-report?area=Check"
expect "serve: page /task-report: polling"  'fetch("/api/task-report?area=Check"' curl -s "127.0.0.1:$port/task-report?area=Check"
expect "serve: page /task-report drops a bad date" 'fetch("/api/task-report", {' curl -s "127.0.0.1:$port/task-report?from=bad&to=2026-12-20"
expect "serve: page /task-report: a period over 366 days falls back to the week" '"kind":"task-report"' curl -s "127.0.0.1:$port/task-report?from=2000-01-01&to=2026-01-01"
expect "serve: page /task-report: a period over 366 days: polling without the dates" 'fetch("/api/task-report", {' curl -s "127.0.0.1:$port/task-report?from=2000-01-01&to=2026-01-01"
expect "task-report: the summary"           "Done: " "$P" task-report --area Check
expect "task-report: the summary: open counts" "In progress: " "$P" task-report --area Check
expect "task-report: the table header"      "| Status | Forecast | Task | Readiness | Plan | Forecast date | Assignee | Stages | Dynamics |" "$P" task-report --area Check
expect "task-report: the plan row"          "(ex)" "$P" task-report --area Check
expect "task-report: the task is a link to the plan" "](/p/ex)" "$P" task-report --area Check
expect "task-report: the assignee name from the directory" "| Bob |" "$P" task-report --area Check
expect "task-report: an empty area"         "| no tasks for the period |" "$P" task-report --area Nope
expect "task-report: --json"                '"kind": "task-report"' "$P" task-report --area Check --json
expect "task-report: --json: the two indicators" '"status": null' "$P" task-report --area Check --json
expect "task-report: --json: the forecast indicator" '"forecastIndicator":' "$P" task-report --area Check --json
expect "task-report: --json: the assignee names" '"assigneeNames": [' "$P" task-report --area Check --json
expect "task-report: --json: the summary"   '"noForecast":' "$P" task-report --area Check --json
# task report on a separate base: a blocker marks the stages cell with ⛔, the link takes PLAN_PUBLIC_URL, an open task has an empty status
# cell and a closed one an empty forecast cell
TRB="$(newdb trblk)"
tb() { env PLAN_DB="$TRB" "$P" "$@"; }
tb init trblk "Blocked plan" >/dev/null
tb track A "Track" --plan trblk >/dev/null
tb add s0 A "Done stage" 1 --plan trblk >/dev/null
tb add s1 A "Waiting stage" 1 --waits s0 --plan trblk >/dev/null
tb area "Blocked" --plan trblk >/dev/null
tb person dana "Dana Smith" >/dev/null
tb set trblk/s1 --who dana >/dev/null
tb done trblk/s0 --effect "the first stage is done for the task report check" >/dev/null
tb wait trblk/s1 --why "waiting for an external dependency to deliver the data we need" >/dev/null
tb init trdone "Done plan" >/dev/null
tb track A "Track" --plan trdone >/dev/null
tb add d1 A "Only stage" 1 --plan trdone >/dev/null
tb area "Closed" --plan trdone >/dev/null
tb done trdone/d1 --effect "the only stage is done for the task report check" >/dev/null
expect "task-report: the ⛔ mark on a blocker" "⛔ 1 done · 1 in progress · 0 waiting" env PLAN_DB="$TRB" PLAN_PUBLIC_URL=https://chat.example.com/plan "$P" task-report --area Blocked
expect "task-report: the task link with PLAN_PUBLIC_URL" "[Blocked plan (trblk)](https://chat.example.com/plan/p/trblk)" env PLAN_DB="$TRB" PLAN_PUBLIC_URL=https://chat.example.com/plan "$P" task-report --area Blocked
expect "task-report: the assignee is the name from the directory" "Dana Smith" env PLAN_DB="$TRB" "$P" task-report --area Blocked
tbline=$(env PLAN_DB="$TRB" "$P" task-report --area Blocked)
printf '%s\n' "$tbline" | grep -Eq '^\|  \| (🟢|🟡|🔴|⚪) \| \[Blocked plan \(trblk\)\]' && ok "task-report: an open task has an empty status cell and the forecast mark" || bad "task-report: open row — $tbline"
tbline=$(env PLAN_DB="$TRB" "$P" task-report --area Closed)
printf '%s\n' "$tbline" | grep -Eq '^\| (🟢|🟡|🔴|⚪) \|  \| \[Done plan \(trdone\)\]' && ok "task-report: a closed task has the status mark and an empty forecast cell" || bad "task-report: closed row — $tbline"
expect "task-report: --from without --to"   "--from and --to together" "$P" task-report --from 2026-12-01
expect "task-report: --from > --to"         "from ≤ to" "$P" task-report --from 2026-12-21 --to 2026-12-20
expect "task-report: an unknown flag"       "unknown flag" "$P" task-report --bogus 1
# "Areas": ex is in its own, other is in "other", no closed ones
[ "$have_browser" = 1 ] && browser "http://127.0.0.1:$port" areas /p/ex "Check" ex
# the area screen: the heading links to /all?area=Check — only ex there, the title, no "Show together"; the menu's area link; a link; "Views"
[ "$have_browser" = 1 ] && browser "http://127.0.0.1:$port" areaview /p/ex "Check" ex
# the plan's uid and permanent link next to the title: "⧉ id" copies the uid, "⧉ link" copies /s/<uid> (leads to the plan); "All plans" has none
[ "$have_browser" = 1 ] && browser "http://127.0.0.1:$port" taskreport Check ex
[ "$have_browser" = 1 ] && browser "http://127.0.0.1:$port" uicopy /p/ex ex
# the cross-plan parts apart from the view (plan-view-light): boot copy names, poll cadence, the endpoints
[ "$have_browser" = 1 ] && browser "http://127.0.0.1:$port" sideload /p/ex Bob
# a plan's load lists only its own people: Dora is loaded only in "other", so she is not a load row of ex (loadAll gives the "total" only)
for c in "person dora Dora" "track T Track --plan other" "add ld T elsewhere 3 --plan other" "set ld --who dora --plan other" "start ld --plan other"; do
    out=$("$P" $c 2>&1) || bad "load fixture: $c — $out"; done
[ "$have_browser" = 1 ] && browser "http://127.0.0.1:$port" loadwho /p/ex ex Dora
# promises (009) on the page, written with the CLI `promise`: x has a plain promise (hours and a due after its forecast end), c a promise
# that has passed (red on the page), and the plan itself a passed promise (a plan-level row on /hanging). The dates are relative to today,
# so the promise moments stay inside the Gantt canvas
pdue() { node -e 'process.stdout.write(new Date(Date.now() + Number(process.argv[1]) * 864e5).toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" }) + " 18:00 Europe/Moscow")' -- "$1"; }
for c in "promise ex/w4 --hours 6 --due \"$(pdue 9)\" --why page-check" "promise ex/c --due \"$(pdue -3)\" --why page-check" "promise ex --due \"$(pdue -40)\" --why page-check"; do
    out=$(eval "\"\$P\" $c" 2>&1) || bad "promises fixture: $c — $out"; done
[ "$have_browser" = 1 ] && browser "http://127.0.0.1:$port" promises /p/ex w4 c
# acceptance (010) on the page, written with the CLI on an own base: r1 names a check and reports (done → reported, hangs as a
# "check" row), r2 is accepted by the checker with the evidence (a URL — a link in the panel journal), r3 is rejected back to work
# (the panel's rejected line with the reason). The checker is a person with an account (PLAN_ACTOR): the right to accept goes by it
if [ "$have_browser" = 1 ]; then
    AB_DB="$(newdb ac-page)"
    ABCHK='{"id":"9101","email":"chkx@x.ru","name":"Checker"}'
    for c in "person chkx \"Checker\""; do
        out=$(eval "PLAN_DB=\"$AB_DB\" PLAN_ACTOR='$ABCHK' \"\$P\" $c" 2>&1) || bad "accept fixture (checker): $c — $out"; done
    for c in "init ab \"Acceptance page\"" "track T \"Track\" --plan ab" "add r1 T \"Reported\" 1 --check mr --checker chkx --plan ab" "add r2 T \"Accepted\" 1 --check protocol --checker chkx --plan ab" "add r3 T \"Rejected\" 1 --check mr --checker chkx --plan ab" \
        "start ab/r1" "done ab/r1 --effect \"the MR is open\"" "start ab/r2" "done ab/r2 --effect \"the protocol is ready\"" "start ab/r3" "done ab/r3 --effect \"the draft\""; do
        out=$(eval "PLAN_DB=\"$AB_DB\" \"\$P\" $c" 2>&1) || bad "accept fixture: $c — $out"; done
    for c in "accept ab/r2 --evidence \"https://git.example.com/group/repo/-/merge_requests/12\" --basis \"answer:7q\"" "reject ab/r3 --why \"the protocol is not the one we agreed\""; do
        out=$(eval "PLAN_DB=\"$AB_DB\" PLAN_ACTOR='$ABCHK' \"\$P\" $c" 2>&1) || bad "accept fixture (checker): $c — $out"; done
    abport=$(freeport); PLAN_DB="$AB_DB" "$P" serve --port "$abport" >/dev/null 2>&1 & abpid=$!
    ready "$abport" "$abpid" "serve accept" && browser "http://127.0.0.1:$abport" accept /p/ab r1 r2 r3
    kill "$abpid" 2>/dev/null; wait "$abpid" 2>/dev/null
fi
# several plans in one Gantt (own base: three plans with stages): select sa and sc → "Show together" → only they are on the canvas;
# "All plans" shows all three
if [ "$have_browser" = 1 ]; then
    SB_DB="$(newdb subset)"; for n in sa sb sc; do PLAN_DB="$SB_DB" "$P" init $n "Plan $n" >/dev/null; PLAN_DB="$SB_DB" "$P" track A "Track" --plan $n >/dev/null
        PLAN_DB="$SB_DB" "$P" add a A "stage $n" 2 --plan $n >/dev/null; done
    sbport=$(freeport); PLAN_DB="$SB_DB" "$P" serve --port "$sbport" >/dev/null 2>&1 & sbpid=$!
    ready "$sbport" "$sbpid" "serve subset" && browser "http://127.0.0.1:$sbport" subset /p/sa sa,sc sa,sb,sc
    kill "$sbpid" 2>/dev/null; wait "$sbpid" 2>/dev/null
fi
# the lead of a bot in the People section, the "who" picker and the Feed's author picker (own base): a lead (account 81) and a bot
# (account 83, a bot_leads row) are people; the bot starts a stage and the lead leaves a log entry on it
if [ "$have_browser" = 1 ]; then
    BL_DB="$(newdb botlead)"
    for c in "init bp \"Bot lead\"" "track T \"Track\" --plan bp" "add s T \"stage\" 1 --plan bp"; do
        out=$(eval "PLAN_DB=\"$BL_DB\" \"\$P\" $c" 2>&1) || bad "botlead fixture: $c — $out"; done
    BL_LEAD='{"id":"81","email":"sam@x.ru","name":"Sam Lee"}'
    BL_BOT='{"id":"83","email":"pmbot@x.ru","name":"pm-bot","roles":["bot"],"bot":true,"lead":{"id":"81","name":"Sam Lee"}}'
    out=$(PLAN_DB="$BL_DB" PLAN_ACTOR="$BL_LEAD" "$P" log "the lead's entry" --item bp/s 2>&1) || bad "botlead fixture (lead): $out"
    out=$(PLAN_DB="$BL_DB" PLAN_ACTOR="$BL_BOT" "$P" start bp/s 2>&1) || bad "botlead fixture (bot): $out"
    dbx "$BL_DB" "insert into bot_leads (bot_user_id, lead_user_id, since, recorded_at) values ('83', '81', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')"
    blp=$(freeport); PLAN_DB="$BL_DB" "$P" serve --port "$blp" >/dev/null 2>&1 & blpid=$!
    ready "$blp" "$blpid" "serve bot lead" && browser "http://127.0.0.1:$blp" botlead /p/bp s
    kill "$blpid" 2>/dev/null; wait "$blpid" 2>/dev/null
fi
kill "$spid" 2>/dev/null; wait "$spid" 2>/dev/null
expect "reopen without --why: refused" "--why"            "$P" reopen cl
expect "reopen of an open plan: refused" "is not closed"  "$P" reopen ex --why "test"
expect "reopen"                    "reopened"             "$P" reopen cl2 --why "back again"
expect "reopen: in plans again"    "cl2"                  "$P" plans
expect "reopen: hangs again"       "cl2/r"                "$P" hanging
expect "reopen: writing is allowed again" "recorded"      "$P" start cl2/r
# spaces in the CLI (local base: no actor, no checks): the tree, init --space, move, close/open
expect "space ls: only the root" "root" "$P" space ls
expect "space add"          "space root/dept created" "$P" space add dept "Department"
expect "space add: nested closed" "closed" "$P" space add dept/sec "Secret" --closed
expect "space add: bad key" "space key" "$P" space add "Bad Key" "x"
expect "init --space"       "plan spc created" "$P" init spc "In space" --space dept
expect "space show: the plan is there" "plans: spc" "$P" space show dept
expect "space rm: has subspaces" "has subspaces" "$P" space rm dept --why "x"
expect "move: needs --why"  "--why" "$P" move spc dept/sec
expect "move: a plan"       "moved: root/dept → root/dept/sec" "$P" move spc dept/sec --why "secret"
expect "space close/open"   "now open" "$P" space open dept/sec --why "ok"
expect "space rename"       "space renamed: root/dept/sec2" "$P" space rename dept/sec --key sec2 --why "r"
expect "space ls: all of them" "root/dept/sec2" "$P" space ls
# boards in the CLI (local base): the board's own columns, K-n cards, rank order, filters, WIP
expect "board add"           "board root/dept/sprint created" "$P" board add dept/sprint "Sprint" --cols "Backlog,Doing,Done"
expect "board add: duplicate" "already exists" "$P" board add dept/sprint "Again"
expect "kcard add"            "card K-1 added" "$P" kcard add dept/sprint "First card" --labels bug,ui --due 2999-01-01
expect "kcard add: column"    "card K-2 added to root/dept/sprint [local] (doing)" "$P" kcard add dept/sprint "Second" --col doing
"$P" kcard add dept/sprint "Third" >/dev/null
expect "kcard move: after"    "card K-3 → backlog" "$P" kcard move K-3 backlog --before K-1
expect "board show: order"   "K-3  Third" "$P" board show dept/sprint
expect "board show: search"  "K-2  Second" "$P" board show dept/sprint --q second
"$P" board show dept/sprint --label bug | grep -q "K-2" && bad "board show: label filter leaks" || ok "board show: label filter"
expect "kcard set"            "card K-1 updated: title, labels" "$P" kcard set K-1 --title "First!" --add-label urgent
expect "kcard comment"        "comment added to K-1 (1)" "$P" kcard comment K-1 "check the footer"
expect "kcard show"           "check the footer" "$P" kcard show K-1
expect "board col wip"       "updated" "$P" board col wip dept/sprint doing 1
expect "kcard move: wip"      "over WIP" "$P" kcard move K-1 doing
expect "board col rm: held"  "holds" "$P" board col rm dept/sprint doing
expect "kcard archive"        "card K-1 archived" "$P" kcard archive K-1
expect "board ls"            "root/dept/sprint" "$P" board ls
# external references (ext_refs), on their own base — the boards above belong to the gateway checks further down: --ref on
# init/add/kcard add — a retry returns the existing object and says so; ref / ref add / ref ls
RF() { PLAN_DB="$(newdb rf)" "$P" "$@"; }
RF space add dept "Dept" >/dev/null
RF board add dept/sprint "Sprint" --cols "Backlog,Doing,Done" >/dev/null
expect "init --ref"               "plan refp created" RF init refp "Referenced" --ref mm-post:101
expect "init --ref: retry"        "plan refp already exists (ref mm-post:101)" RF init refq "Other" --ref mm-post:101
RF plans | grep -q "^refq " && bad "init --ref: a retry made a second plan" || ok "init --ref: plans shows one plan"
RF track TR "Track" --plan refp >/dev/null
expect "add --ref"                "added refp/s1" RF add s1 TR "Stage" 1 --plan refp --ref mm-post:201
expect "add --ref: retry"         "stage refp/s1 already exists (ref mm-post:201)" RF add s9 TR "Other" 2 --plan refp --ref mm-post:201
expect "kcard add --ref"          "added to root/dept/sprint [local]" RF kcard add dept/sprint "Ref card" --ref gitlab-issue:77
expect "kcard add --ref: retry"   "already exists on root/dept/sprint (ref gitlab-issue:77)" RF kcard add dept/sprint "Other" --ref gitlab-issue:77
expect "ref: the plan"            "mm-post:101 → plan refp" RF ref mm-post:101
expect "ref: the stage"           "mm-post:201 → stage refp/s1" RF ref mm-post:201
expect "ref: the plan's title"    "plan refp — Referenced" RF ref mm-post:101
expect "ref: a card with its board" "card K-1 (root/dept/sprint" RF ref gitlab-issue:77
RF ref gitlab-issue:77 | grep -q undefined && bad "ref: a card line prints undefined" || ok "ref: a card line has no undefined"
expect "ref add"                  "attached to a plan" RF ref add refp jira:5
expect "ref add: the same again"  "already refers to a plan" RF ref add refp jira:5
expect "ref ls: the count"        "2 references" RF ref ls refp
expect "ref ls: the rows"         "jira:5" RF ref ls refp
expect "ref ls: a stage"          "mm-post:201" RF ref ls refp/s1
expect "ref: a bad reference"     "is lowercase letters" RF ref "MM:1"
expect "ref of another type: conflict" "already refers to a plan" RF kcard add dept/sprint "X" --ref mm-post:101
# promises (009), on their own base — a promise of a plan, a stage and a question: the hours and the promised deadline in every
# --due form (a wall time in the plan zone, a named zone, a bare day), the carry-over and the withdrawal, the show with the
# history and --json, the refusals; --hours/--due at creation (init, add), --due on ask and review
PF() { PLAN_DB="$(newdb pf)" "$P" "$@"; }
PF init pf "Promise" --hours 40 --due "2030-06-01 18:00" >/dev/null
expect "promise: init --hours --due wrote it" "promise: 40 h · by 01.06 18:00" PF promise pf
expect "promise: the history says so" "set at creation" PF promise pf
PF promise pf --json | grep -q '"current"' && PF promise pf --json | grep -q '"history"' && ok "promise: show --json has current and history" || bad "promise: show --json"
PF promise pf --hours 41 --why "one more hour of work" >/dev/null
expect "promise: the due carries over" "promise: 41 h · by 01.06 18:00" PF promise pf
expect "promise: two records" "2 records" PF promise pf
PF track T "Track" --plan pf >/dev/null
PF add s1 T "S1" 2 --plan pf --hours 5 --due "2030-05-01 12:00" >/dev/null
expect "promise: add --hours --due" "promise: 5 h · by 01.05 12:00" PF promise pf/s1
expect "promise: set on a stage" "promise: 6 h" PF promise pf/s1 --hours 6 --due "2030-05-02 12:00" --why "the stage moved"
PF promise pf/s1 --due "2030-09-01 12:00 America/New_York" --why "a zone form" >/dev/null
expect "promise: a named zone" "by 01.09 12:00 EDT" PF promise pf/s1
PF promise pf/s1 --due "2030-10-01" --why "a day form" >/dev/null
expect "promise: a bare day is its end" "by 01.10 23:59" PF promise pf/s1
PF promise pf/s1 --due none --why "no deadline now" >/dev/null
expect "promise: --due none withdraws the due" "promise: 6 h" PF promise pf/s1
PF promise pf/s1 --hours none --why "nothing promised" | grep -q "withdrawn" && ok "promise: both fields empty withdraw" || bad "promise: withdrawal"
expect "promise: withdrawn shows no promise" "no promise" PF promise pf/s1
PF ask pf/s1 "when should the stage be ready, it is not clear from the plan alone" --due "2030-07-01 12:00" >/dev/null
expect "promise: ask --due" "promise: by 01.07 12:00" PF promise pf/Q-1
PF promise pf/Q-1 --json | grep -q '"current"' && ok "promise: a question's show --json" || bad "promise: question --json"
PF review s1 --why "what should we do with this stage, the plan does not say" --plan pf --due "2030-08-01 12:00" >/dev/null
expect "promise: review --due" "promise: by 01.08 12:00" PF promise pf/Q-2
expect "promise: without --why refused" "--why" PF promise pf --hours 1
expect "promise: a bad --due refused" "promise --due" PF promise pf --due "tomorrow" --why "x"
expect "promise: hours 0 refused" "--hours" PF promise pf --hours 0 --why "x"
expect "promise: a question has no hours" "no hours" PF promise pf/Q-1 --hours 2 --why "x"
# acceptance (010), on their own base: a stage that names a check (--check / --checker) does not close on done — it reports and waits
# for a check; its checker accepts the report with the evidence (done, verified) or rejects it (back to work, a new done reports again).
# The assignee does not accept its own stage; a stage that names no check refuses accept / reject (conflict) and closes on done as before.
# PLAN_ACTOR makes the person of the directory with this account, and the right to accept goes by it (the checker, not the assignee)
ACD="$(newdb ac)"
ACW='{"id":"9201","email":"wrk@x.ru","name":"Worker"}'; ACC='{"id":"9101","email":"chk@x.ru","name":"Checker"}'; AXS='{"id":"9301","email":"str@x.ru","name":"Stranger"}'
AC() { PLAN_DB="$ACD" "$P" "$@"; }
AW() { PLAN_DB="$ACD" PLAN_ACTOR="$ACW" "$P" "$@"; }
AK() { PLAN_DB="$ACD" PLAN_ACTOR="$ACC" "$P" "$@"; }
AX() { PLAN_DB="$ACD" PLAN_ACTOR="$AXS" "$P" "$@"; }
AW init ac "Acceptance" >/dev/null
AK person chk "Checker" >/dev/null
AW track T "Track" --plan ac >/dev/null
expect "add --check --checker"       "added ac/a · check mr by chk"        AW add a T "Stage with a check" 1 --who wrk --check mr --checker chk --plan ac
expect "add --checker without --check: refused" "needs --check" AW add z T "No check" 1 --who wrk --checker chk --plan ac
AW add b T "Set later" 1 --who wrk --plan ac >/dev/null
AW add c T "No check at all" 1 --who wrk --plan ac >/dev/null
expect "set --check --checker"       "changed b · check protocol by chk" AW set ac/b --check protocol --checker chk --plan ac
expect "set: a kind the design does not name: refused" "set --check: mr | protocol" AW set ac/b --check mail --plan ac
expect "set: --check - clears"       "changed b"                           AW set ac/b --check - --plan ac
AW set ac/b --check protocol --checker chk --plan ac >/dev/null
AW start ac/a >/dev/null
AW done ac/a --effect "the MR is open" >/dev/null
AC ls --plan ac | grep -q "reported" && ok "done on a stage that names a check reports: ls shows reported" || bad "ls: no reported status"
AC ls --plan ac | grep -q "check mr by chk, reported" && ok "ls: the check, the checker and the report" || bad "ls: no check line for a"
expect "accept: the evidence is required" "--effect is required"          AW accept ac/a --evidence ""
expect "accept by the assignee: refused"  "not for the stage's assignee"  AW accept ac/a --evidence "merged: repo!12"
expect "accept by a stranger: refused"    "for its checker"               AX accept ac/a --evidence "merged: repo!12"
expect "accept: the checker closes the report" "recorded" AK accept ac/a --evidence "merged: repo!12"
AK show ac/a | grep -q '"status": "done"' && ok "show: an accepted stage is done" || bad "show: not done after accept"
AK show ac/a | grep -q '"evidence": "merged: repo!12"' && ok "show: the evidence of the acceptance (JSON)" || bad "show: no evidence"
AK show ac/a | grep -q "check mr by chk, accepted" && ok "show: the check line with the acceptance" || bad "show: no check line for a"
AC ls --plan ac | grep -q "accepted" && ok "ls: the accepted stage carries the evidence" || bad "ls: no accepted line"
AW start ac/b >/dev/null
AW done ac/b --effect "the draft protocol" >/dev/null
expect "reject: the checker sends the report back" "recorded" AK reject ac/b --why "the protocol is not the one we agreed"
AC ls --plan ac | grep -q "rejected" && ok "ls: the rejection with its reason" || bad "ls: no rejection line for b"
AC show ac/b | grep -q '"status": "progress"' && ok "show: a rejected stage is back in work" || bad "show: not progress after reject"
AW done ac/b --effect "the protocol, fixed" >/dev/null
AC ls --plan ac | grep -q "check protocol by chk, reported" && ok "a new done reports again" || bad "no second report for b"
AW start ac/c >/dev/null
AW done ac/c --effect "the work" >/dev/null
AC show ac/c | grep -q '"status": "done"' && ok "a stage without a check closes as before" || bad "show: c did not close"
expect "accept on a stage without a check: refused" "does not name a check" AK accept ac/c --evidence "x"
expect "reject on a stage without a check: refused" "does not name a check" AK reject ac/c --why "x"
expect "accept of what does not wait: refused"      "is not reported"       AK accept ac/a --evidence "x"
# export → import: the structure carries the check and the checker, the journal carries the acceptance; in the copy a reported stage
# is reported (the status comes from the journal, not from the file)
AC export --plan ac --structure > "$T/ac-struct.json"
grep -q '"check": "mr"' "$T/ac-struct.json" && grep -q '"checker": "chk"' "$T/ac-struct.json" && ok "export --structure: the check and the checker" || bad "export --structure: no check / checker"
AC export --plan ac > "$T/ac.json"
ACD2="$(newdb ac-dst)"
PLAN_DB="$ACD2" "$P" person wrk "Worker" >/dev/null
PLAN_DB="$ACD2" "$P" person chk "Checker" >/dev/null
expect "import: the plan with the acceptance journal" "imported ac" env PLAN_DB="$ACD2" "$P" import "$T/ac.json" --plan ac
PLAN_DB="$ACD2" "$P" ls --plan ac | grep -q "check protocol by chk, reported" && ok "import: a reported stage is reported in the copy" || bad "import: no reported status in the copy"
PLAN_DB="$ACD2" "$P" show ac/a | grep -q '"evidence": "merged: repo!12"' && ok "import: the evidence came back" || bad "import: no evidence in the copy"
PLAN_DB="$ACD2" "$P" ls --plan ac | grep -q "check mr by chk, accepted" && ok "import: the accepted stage is accepted in the copy" || bad "import: no acceptance in the copy"
# named snapshots (plan_snaps), on their own base — snap: the plan fixed at this moment under a name (unique per plan forever,
# "now" reserved); a duration change and an added stage are named by snap diff; snap ls lists, snap show prints the rows;
# two plans in one command — one snapshot each
SN() { PLAN_DB="$(newdb sn)" "$P" "$@"; }
SN init sp "Snap" >/dev/null
SN track T "Track" --plan sp >/dev/null
SN add a T "A" 2 --plan sp >/dev/null
SN add b T "B" 1 --waits a --plan sp >/dev/null
expect "snap: taken"               'snapshot "s1" taken' SN snap sp "s1" --why "at the start"
SN set a --dur 5 --plan sp >/dev/null
SN add d T "D" 1 --plan sp >/dev/null
expect "snap diff: the duration"   "a: dur 2 → 5" SN snap diff sp "s1"
SN snap diff sp "s1" | grep -q "+ d" && ok "snap diff: the added stage" || bad "snap diff: the added stage is missing"
SN snap diff sp "s1" | grep -q "a: end +3 wd" && ok "snap diff: the moved end" || bad "snap diff: the moved end is missing"
expect "snap diff: no changes"     "no changes" SN snap diff sp "s1" "s1"
SN snap diff sp "s1" --json | grep -q '"added"' && ok "snap diff: --json" || bad "snap diff: --json has no added"
expect "snap ls: the count"        "1 snapshot" SN snap ls sp
expect "snap ls: the row"          "at the start" SN snap ls sp
expect "snap show: the header"     'snapshot "s1"' SN snap show sp "s1"
SN snap show sp "s1" | grep -q "^  a " && ok "snap show: a row" || bad "snap show: no row for a"
SN snap show sp "s1" --json | grep -q '"rows"' && ok "snap show: --json" || bad "snap show: --json has no rows"
expect "snap: a taken name"        "already taken" SN snap sp "s1"
expect "snap: now is reserved"     "reserved" SN snap sp "now"
SN init sq "Other" >/dev/null
SN track T "Track" --plan sq >/dev/null
SN add z T "Z" 1 --plan sq >/dev/null
# the take runs once and both lines are checked in the captured output: taking the same name a second time is refused
two="$(SN snap sp,sq "both" 2>&1)"
case "$two" in *'snapshot "both" taken [local]: plan sp'*) ok "snap: two plans";; *) bad "snap: two plans — missing in: $two";; esac
case "$two" in *"plan sq — 1 stage"*) ok "snap: the second plan";; *) bad "snap: the second plan is missing — in: $two";; esac
# the "Boards" page on the loopback serve (its own base): columns, ranks, WIP, overdue, labels; Alt+arrows and drag and drop, "+", the card panel,
# filters; harmful text in titles and a comment stays text (lib/browser.mjs boards)
if [ "$have_browser" = 1 ]; then
    KB() { PLAN_DB="$(newdb kb)" "$P" "$@"; }
    KB space add dept "Dept" >/dev/null; KB board add dept/sprint "Sprint <img src=x onerror=window.__xss=1>" --cols "Backlog,Doing,Done" >/dev/null
    KB kcard add dept/sprint "First <img src=x onerror=window.__xss=2>" --labels bug,ui --due 2020-01-01 >/dev/null
    KB kcard add dept/sprint "Second" --col doing >/dev/null; KB kcard add dept/sprint "Third" >/dev/null
    KB kcard comment K-1 "<img src=x onerror=window.__xss=3>" >/dev/null; KB board col wip dept/sprint doing 1 >/dev/null
    KB init bs "Stages" >/dev/null; KB track T "Track" --plan bs >/dev/null; KB add s1 T "Linked <img src=x onerror=window.__xss=5>" 1 --plan bs >/dev/null
    kbp=$(freeport); PLAN_DB="$(newdb kb)" "$P" serve --port "$kbp" >/dev/null 2>&1 & kbpid=$!
    ready "$kbp" "$kbpid" "serve (boards)" && browser "http://127.0.0.1:$kbp" boards /b/dept/sprint
    kill "$kbpid" 2>/dev/null; wait "$kbpid" 2>/dev/null
    # the same board on a Russian page: the stage field and the linked stage in Russian
    kbp=$(freeport); PLAN_DB="$(newdb kb)" PLAN_LANG=ru "$P" serve --port "$kbp" >/dev/null 2>&1 & kbpid=$!
    ready "$kbp" "$kbpid" "serve (boards, ru)" && browser "http://127.0.0.1:$kbp" boardsru /b/dept/sprint K-2 bs/s1
    expect "kcard show: the linked stage" "stage bs/s1" KB kcard show K-2
    kill "$kbpid" 2>/dev/null; wait "$kbpid" 2>/dev/null
    # the same board for an account without the "board" role (no grant — DEV): cards yes, column tools no, a column write by hand is refused
    kbp=$(freeport); PLAN_DB="$(newdb kb)" PLAN_ACTOR='{"id":"7001","name":"Dev"}' "$P" serve --port "$kbp" >/dev/null 2>&1 & kbpid=$!
    ready "$kbp" "$kbpid" "serve (boards, DEV)" && browser "http://127.0.0.1:$kbp" boardsdev /b/dept/sprint dept/sprint
    expect "boards: DEV's columns unchanged" "[backlog · doing · done]" KB board ls
    kill "$kbpid" 2>/dev/null; wait "$kbpid" 2>/dev/null
fi
# identity: PLAN_ACTOR is the author of a write; draft visibility; the owner's rights
A1='{"id":"101","email":"me@x.ru","name":"Me","roles":["admin"]}'; A2='{"id":"102","email":"bob2@x.ru","name":"Bob","roles":["support_read"]}'
PLAN_ACTOR="$A1" "$P" init shr "Shared" --inbox >/dev/null; PLAN_ACTOR="$A1" "$P" track T "Track" --plan shr >/dev/null
expect "the owner adds a stage"    "added shr/k"        env PLAN_ACTOR="$A1" "$P" add k T "stage" 1 --plan shr
expect "not the owner: structure refused" "no rights: add" env PLAN_ACTOR="$A2" "$P" add k2 T "someone else's" 1 --plan shr
PLAN_ACTOR="$A1" "$P" add k0 T "second" 1 --plan shr >/dev/null
expect "not the owner: stage order refused" "no rights: set" env PLAN_ACTOR="$A2" "$P" set shr/k0 --before k
expect "the owner: stage order"    "changed k0"         env PLAN_ACTOR="$A1" "$P" set shr/k0 --before k
PLAN_ACTOR="$A1" "$P" rm shr/k0 >/dev/null
expect "not the owner: an event is allowed" "recorded [local]" env PLAN_ACTOR="$A2" PLAN_VIA=agent "$P" start shr/k
expect "event author is the account" "102"              "$P" sql --plan shr "select actor_user_id from my_events"
expect "event via"                 "agent"              "$P" sql --plan shr "select via from my_events"
expect "a person is created by the account" "bob2"      "$P" people
# case form: PG returns a boolean as true; expect a number on both engines
expect "an event has a uid"        "1"                  "$P" sql --plan shr "select case when count(distinct uid) = count(*) and count(*) > 0 then 1 else 0 end n from my_events"
expect "the journal still does not change" "append-only" dbx "$PLAN_DB" "update events set ev='x'"
expect "local id with the place"   "@local"             "$P" log "place probe" --plan shr --unplanned --why "$UW"
dbx "$PLAN_DB" "update plans set visibility = 'private' where name = 'shr'"
env PLAN_ACTOR="$A2" "$P" plans | grep -q "^shr " && bad "someone else's private plan is visible in plans" || ok "plans: someone else's private plan is not visible"
env PLAN_ACTOR="$A1" "$P" plans | grep -q "^shr " && ok "plans: the owner sees their private plan" || bad "plans: the owner does not see their private plan"

# the move (§6): migrate-identity gives people accounts, sets the owner of own plans without an owner, merges an agent assignee into a person (with uid)
MI_DB="$(newdb mi)"; mi() { PLAN_DB="$MI_DB" "$P" "$@"; }
mi person me "Me" >/dev/null; mi person zed "Zed" >/dev/null; mi person cl "Claude" >/dev/null 2>&1; mi init mi "Migration" >/dev/null; mi track T "T" --plan mi >/dev/null
mi add a T "agent's" 1 --who cl --plan mi >/dev/null; mi log "agent's log entry" --plan mi --unplanned --why "$UW" --who cl >/dev/null
expect "migrate-identity: without --owner with plans without an owner: refused" "name the owner: --owner" mi migrate-identity --map me=101:me@x.ru --merge cl=me
expect "migrate-identity: a refusal writes nothing" "1" mi sql --plan mi "select count(*) from people where key = 'me' and account_id is null"
expect "migrate-identity"          "recorded [local]: me → 101 (me@x.ru) · plan owner (me): mi · merged: cl → me (stages 1) · cl is an agent of me" mi migrate-identity --map me=101:me@x.ru --owner me --merge cl=me
expect "migrate-identity: repeat makes no changes" "recorded [local]: me → 101 (me@x.ru) · plan owner (me): — (all have one already)" mi migrate-identity --map me=101:me@x.ru --owner me
expect "migrate-identity: the merged one is the owner's agent" "agent|me" mi sql --plan mi "select kind || '|' || owner_key k from people where key = 'cl'"
expect "migrate-identity: people shows the merged one as the owner's agent" "Claude  · agent me" mi people
expect "migrate-identity: a merged agent is never an assignee" "no assignee cl" mi set mi/a --who cl
expect "migrate-identity: the merged one's log entry is an agent's write with an owner" '"key":"cl","name":"Claude","color":"#94a3b8","kind":"agent","owner_key":"me"' node --input-type=module -e "const c = await import('$root/src/core.mjs'); const s = c.openStore('$MI_DB'); const v = c.people(s, { actor: null, via: 'cli' }); console.log(JSON.stringify(v), JSON.stringify(c.planView(s, { actor: null, via: 'cli' }, 'mi').logs ?? ''))"
expect "migrate-identity: a person with an account is not merged" "we do not merge people" mi migrate-identity --merge me=zed
expect "migrate-identity: an agent in --merge: refused" "is an agent, not a person" mi migrate-identity --merge cl=me
expect "the agent assignee is merged" '"who": "me"'     mi show mi/a
expect "merging changes the assignee's uid too" "1"     mi sql --plan mi "select count(*) from items i join people p on p.uid = i.who_uid where i.key = 'a' and p.key = 'me'"
expect "the plan owner is set"     "101"                mi sql --plan mi "select owner_user_id from plans where name = 'mi'"
expect "a person's account and email" "me@x.ru"         mi sql --plan mi "select email from people where account_id = '101'"
expect "the journal is untouched: the log entry stays with the former one" "cl" mi sql --plan mi "select p.key from logs l join people p on p.uid = l.who_uid"
mi check --plan mi | grep -q "uid link" && bad "migrate-identity: check — $(mi check --plan mi)" || ok "migrate-identity: uid ⇔ key agree"
# the account changed: plans of the former one move to the new one (and back)
expect "migrate-identity: account change moves plans to the new one" "me → 102 (was 101) · plans of account 101 → 102 (1)" mi migrate-identity --map me=102
expect "migrate-identity: owner after the account change" "102" mi sql --plan mi "select owner_user_id from plans where name = 'mi'"
expect "migrate-identity: account back" "plans of account 102 → 101 (1)" mi migrate-identity --map me=101
expect "migrate-identity: plans have no old account" "0" mi sql --plan mi "select count(*) from plans where owner_user_id = '102'"
expect "migrate-identity: bad email: refused" "an email of the form name@domain" mi migrate-identity --map me=101:notmail
expect "migrate-identity: repeated --map: refused" "--map repeated" mi migrate-identity --map me=101 --map cl=5
expect "migrate-identity: --owner without an account: refused" "has no account; add --map zed=" mi migrate-identity --owner zed
expect "migrate-identity under an actor: refused" "no rights" env PLAN_ACTOR="$A1" PLAN_DB="$MI_DB" "$P" migrate-identity --map me=1:x
expect "migrate-identity: the account is taken: refused" "already belongs to me" mi migrate-identity --map zed=101
expect "migrate-identity: no person: refused" "no person zz" mi migrate-identity --merge zz=me

# stop on SIGTERM: local serve and serve --shared exit with code 0 quickly (the container does not wait for SIGKILL); /healthz without a key and without the base
sig_stop() { local what="$1" pid="$2" t0 rc; t0=$(date +%s%N); kill -TERM "$pid"; wait "$pid"; rc=$?
    local ms=$(( ($(date +%s%N) - t0) / 1000000 )); [ "$rc" = 0 ] && [ "$ms" -lt 2000 ] && ok "$what: SIGTERM exits 0 in ${ms} ms" || bad "$what: SIGTERM gave code $rc in ${ms} ms"; }
port=$(freeport); PLAN_DB="$MI_DB" "$P" serve --port "$port" >/dev/null 2>&1 & spid=$!; ready "$port" "$spid" "serve (SIGTERM)" && { curl -s "127.0.0.1:$port/api/hanging" >/dev/null; sig_stop "serve" "$spid"; }
HKEY="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
port=$(freeport); PLAN_DB="$MI_DB" PLAN_SERVICE_KEY="$HKEY" "$P" serve --shared --port "$port" >/dev/null 2>"$T/sig.err" & spid=$!
if ready "$port" "$spid" "serve --shared (SIGTERM)"; then
    expect "shared: /healthz without a key: alive and a version" '"ok":true,"version":"' curl -s "127.0.0.1:$port/healthz"
    # the base's backup is external (pg_dump by a timer on the host): /healthz does not judge freshness: backup_at null, backup external
    expect "shared: /healthz: backup is external" '"backup_at":null,"backup":"external"' curl -s "127.0.0.1:$port/healthz"
    expect "shared: anything else without a key: 401" "401" curl -s -o /dev/null -w '%{http_code}' "127.0.0.1:$port/api/me"
    # an open idle connection (keep-alive) does not hold the stop
    (exec 3<>"/dev/tcp/127.0.0.1/$port"; sleep 5) & idle=$!
    sleep 0.2; sig_stop "serve --shared" "$spid"; kill "$idle" 2>/dev/null; wait "$idle" 2>/dev/null
fi
# the serve --shared start says nothing about SQLite snapshots (there are none); aiplan backup refuses in favour of pg_dump
grep -qiE "sqlite|vacuum" "$T/sig.err" && bad "serve --shared: start lines mention SQLite/VACUUM: $(cat "$T/sig.err")" || ok "serve --shared: start without SQLite snapshots"
expect "backup: refused, pg_dump" "pg_dump" "$P" backup

# order of log entries within a day is by number: L-2 before L-10 (with the @local suffix too)
ORD_DB="$(newdb ord)"; PLAN_DB="$ORD_DB" "$P" init o "Order" >/dev/null
for n in 1 2 3 4 5 6 7 8 9 10; do PLAN_DB="$ORD_DB" "$P" log "entry $n" --plan o --unplanned --why "$UW" --at 2026-11-02 >/dev/null; done
PLAN_DB="$ORD_DB" "$P" log | grep -o 'L-[0-9]*@local' | tr '\n' ' ' | grep -q '^L-1@local L-2@local L-3@local .*L-9@local L-10@local $' && ok "log: within a day by number (L-2 before L-10)" || bad "log: order — $(PLAN_DB="$ORD_DB" "$P" log | grep -o 'L-[0-9]*@local' | tr '\n' ' ')"
PLAN_DB="$ORD_DB" "$P" report | grep -o 'L-[0-9]*@local' | tr '\n' ' ' | grep -q '^L-1@local L-2@local L-3@local .*L-9@local L-10@local $' && ok "report: within a day by number" || bad "report: order — $(PLAN_DB="$ORD_DB" "$P" report | grep -o 'L-[0-9]*@local' | tr '\n' ' ')"
# day and week report: unplanned is only by hand (--why ≥ WHY_MIN, --from), the "Unmarked" hint, hitches (hitch, cost), a log entry is
# on a stage or unplanned (an "outside programs" plan is inbox), sections of report --day / --week
RP_DB="$(newdb rep)"; rp() { PLAN_DB="$RP_DB" "$P" "$@"; }
RW1="a stage from the incident of 04.11: origin: analysis of a history deletion, called by the owner; cannot wait: cleanup"
rp init rp "Report" >/dev/null; rp track A "Track" --plan rp >/dev/null
for k in a b c; do rp add $k A "scheduled $k" 1 --plan rp >/dev/null; done
rp rebaseline --plan rp --why "baseline" >/dev/null
rp add d A "post-baseline" 1 --plan rp >/dev/null
expect "add --unplanned without --why: refused" "is needed" rp add f A "no reason" 1 --plan rp --unplanned
expect "add --unplanned: --why shorter than WHY_MIN: refused" "no shorter than" rp add f A "short" 1 --plan rp --unplanned --why "incident"
expect "add --from without --unplanned: refused" "a source only for an unplanned one" rp add f A "source" 1 --plan rp --from app!1
expect "add --unplanned --why --from" "added rp/e"        rp add e A "from an incident" 1 --plan rp --unplanned --why "$RW1" --from app!4451
expect "ls: unplanned explicitly"  "unplanned: $RW1"      rp ls --plan rp
rp ls --plan rp | grep 'post-baseline' | grep -q unplanned && bad "ls: an automatic \"after the baseline\" mark exists" || ok "ls: no automatic mark, only by hand"
rp ls --plan rp | grep 'scheduled a' | grep -q unplanned && bad "ls: a stage from the baseline is unplanned" || ok "ls: a stage from the baseline is planned"
rp set rp/a --unplanned --why "$RW1" >/dev/null; expect "set --unplanned" "unplanned: $RW1" sh -c "PLAN_DB='$RP_DB' '$P' ls --plan rp | grep 'scheduled a'"
rp set rp/a --unplanned - >/dev/null; rp ls --plan rp | grep 'scheduled a' | grep -q unplanned && bad "set --unplanned - did not remove the mark" || ok "set --unplanned -: the mark is removed"
rp export --plan rp --structure > "$T/rp.json"
grep -q '"unplanned_from": "app!4451"' "$T/rp.json" && grep -q "\"unplanned\": \"$RW1\"" "$T/rp.json" && ok "export --structure: the mark and the source" || bad "export --structure: no unplanned / unplanned_from"
expect "apply: the mark, no changes" "change: —"          rp apply "$T/rp.json" --plan rp
node -e "const f=process.argv[1],j=JSON.parse(require('fs').readFileSync(f));j.items.find(i=>i.key==='c').unplanned='from the file: origin: a rebuild, called by the owner; cannot wait: a customer deadline';require('fs').writeFileSync(f,JSON.stringify(j))" "$T/rp.json"
expect "apply: the mark is a change" "change: c"          rp apply "$T/rp.json" --plan rp
rp apply "$T/rp.json" --plan rp --yes >/dev/null; expect "apply --yes: the mark is written" "unplanned: from the file" sh -c "PLAN_DB='$RP_DB' '$P' ls --plan rp | grep 'scheduled c'"
node -e "const f=process.argv[1],j=JSON.parse(require('fs').readFileSync(f));j.items.find(i=>i.key==='c').unplanned='short';require('fs').writeFileSync(f,JSON.stringify(j))" "$T/rp.json"
rp apply "$T/rp.json" --plan rp --yes >/dev/null; expect "check: unplanned without context" "c: unplanned without context" rp check --plan rp
rp set rp/c --unplanned - >/dev/null
expect "hitch without text: refused" "what got in the way" rp hitch rp/e
expect "hitch: bad cost: refused"  "--cost"                rp hitch rp/e "x" --cost halfday
expect "hitch: cost 0: refused"    "> 0"                   rp hitch rp/e "x" --cost 0
expect "hitch: recorded"           "rp/e hitch"            rp hitch rp/e "false finding" --cost 0.5d --at 2026-11-04
rp hitch rp/e "CI flake" --at 2026-11-05 >/dev/null
expect "hitch does not change the status" '"status": "plan"' rp show rp/e
expect "show: hitch cost"          "cost 0.5 work days"    rp show rp/e
expect "feed: a hitch with a cost" "cost 0.5 work days · false finding" rp feed --plan rp --ev hitch
# a log entry in a program plan is on a stage or unplanned; neither is refused (a stage hint by the key at the start)
expect "log without --item in a program plan: refused" "which stage is it for?" rp log "log entry outside stages" --plan rp
expect "log without --item: a stage hint by the key" "looks like stage rp/b" rp log "b: started the research" --plan rp
expect "log --unplanned: --why shorter than WHY_MIN: refused" "no shorter than" rp log "x" --plan rp --unplanned --why "short"
expect "log --unplanned with --item: refused" "a log entry without a stage" rp log "x" --item rp/a --unplanned --why "$RW1"
rp start rp/a --at 2026-11-04 >/dev/null; rp log "log entry for a" --item rp/a --at 2026-11-04 >/dev/null
expect "log --unplanned --why --from" "(unplanned)"         rp log "unplanned log entry" --plan rp --unplanned --why "$RW1" --from https://example.kaiten.ru/space/1/card/7358427 --at 2026-11-04
expect "feed: an unplanned log entry with a mark" "⚡ unplanned: $RW1" rp feed --plan rp --kind log
rp done rp/a --effect "effect a" --at 2026-11-04 >/dev/null
rp review rp/b --why "a question to the owner about b: option 1 or 2, I recommend 1, without a decision the wave stands" --at 2026-11-04 >/dev/null
# a record from "before the rule": without a stage and without a mark (old code)
NOWI="$(node -e 'process.stdout.write(new Date().toISOString())')"; UU1="$(node -e 'process.stdout.write(crypto.randomUUID())')"
dbx "$RP_DB" "insert into logs (plan, at, text, recorded_at, uid, plan_uid) values ('rp', '2026-11-04', 'old log entry without a stage', '$NOWI', '$UU1', (select uid from plans where name = 'rp'))"
RD="$(rp report --day 2026-11-04 --plan rp 2>&1)"
for sec in "### Done" "### In progress" "### Unplanned" "### Hitches" "### Time" "### Waits for a decision" "### Log entries without a stage (before the rule)"; do
    case "$RD" in *"$sec"*) ok "report --day: section ${sec#\#\#\# }";; *) bad "report --day: no section $sec — $RD";; esac; done
printf '%s\n' "$RD" | grep -A1 '`rp/a`' | grep -q "log entries 1: L-[0-9]*@local log entry for a" && ok "report --day: log entries folded under the stage" || bad "report --day: log entry under the stage — $RD"
printf '%s\n' "$RD" | sed -n '/### Unplanned/,/### Hitches/p' | grep -q "unplanned log entry — origin: $RW1 · source: \[Kaiten 7358427\]" && ok "report --day: an unplanned log entry with a reason and a source" || bad "report --day: unplanned log entry — $RD"
printf '%s\n' "$RD" | grep -A2 '### Log entries without a stage (before the rule)' | grep -q "old log entry without a stage" && ok "report --day: an old log entry is \"before the rule\"" || bad "report --day: before the rule — $RD"
printf '%s\n' "$RD" | sed -n '/### Unplanned/,/### Hitches/p' | grep -q '`rp/e`' && bad "report --day: a stage created after the period is in \"Unplanned\"" || ok "report --day: unplanned only has what appeared in the period"
expect "report --day today: unplanned with a reason and a source" "\`rp/e\` from an incident — origin: $RW1 · source: [app!4451]" rp report --day --plan rp
expect "report --day today: \"Unmarked\"" '`rp/d` post-baseline — created' sh -c "PLAN_DB='$RP_DB' '$P' report --day --plan rp | sed -n '/### Unmarked/,/###  /p'"
rp set rp/d --planned >/dev/null
rp report --day --plan rp | grep -q '`rp/d` post-baseline — created' && bad "set --planned did not remove the \"Unmarked\" hint" || ok "set --planned removes the \"Unmarked\" hint"
printf '%s\n' "$RD" | grep -q 'Hitches — ≈ 0.5 work days' && ok "report --day: the sum of hitch costs" || bad "report --day: hitches — $RD"
printf '%s\n' "$RD" | grep -q 'CI flake' && bad "report --day: a hitch of another day" || ok "report --day: only its own day"
printf '%s\n' "$RD" | grep -A2 '### Waits for a decision' | grep -q '`rp/b`' && ok "report --day: waits for a decision" || bad "report --day: waits for a decision — $RD"
RW="$(rp report --week 2026-11-06 --plan rp 2>&1)"
printf '%s\n' "$RW" | grep -q "week Mon 02.11 – Sun 08.11.2026" && ok "report --week: the Mon–Sun week by a day" || bad "report --week: heading — $(printf '%s\n' "$RW" | head -2)"
printf '%s\n' "$RW" | grep -q "≈ 0.5 work days (unpriced: 1)" && ok "report --week: the week's hitches summed" || bad "report --week: hitches — $RW"
printf '%s\n' "$RW" | grep -q "by day (writes): Mon 0 · Tue 0 · Wed [1-9]" && ok "report --week: by day" || bad "report --week: by day — $(printf '%s\n' "$RW" | grep 'by day')"
expect "report --day and --week: refused" "not both"        rp report --day --week
expect "report --since: the old format" "### Milestones"    rp report --since 2026-11-04 --plan rp
rp report --since 2026-11-04 --plan rp | grep -q '### Done' && bad "report --since: the format changed" || ok "report --since: the format of milestones and log entries is the old one"
expect "report: bad day: refused"  "report --day"          rp report --day 2026-13-01
# --json: the same data as markdown (the heading numbers and sections match); a large output into a pipe is not cut; without --day/--week it is refused
RJ="$T/rp-day.json"; rp report --day 2026-11-04 --plan rp --json > "$RJ"
node -e "JSON.parse(require('fs').readFileSync(process.argv[1]))" "$RJ" && ok "report --json: JSON is valid" || bad "report --json: not JSON — $(head -c 300 "$RJ")"
node -e '
const v = JSON.parse(require("fs").readFileSync(process.argv[1]));
const need = ["from", "to", "asOf", "plans", "done", "progress", "planParks", "unplanned", "unplannedLogs", "unmarked", "hitches", "time", "owner", "closedLogs", "inboxLogs", "loose", "days", "place", "period"];
const miss = need.filter((k) => !(k in v)); if (miss.length) { console.log("missing fields: " + miss.join(", ")); process.exit(1); }
if (v.period !== "day" || v.place !== "local" || v.from !== "2026-11-04") { console.log("period/place/from: " + [v.period, v.place, v.from]); process.exit(1); }' "$RJ" && ok "report --json: section fields, place, period" || bad "report --json: fields — $(node -e 'console.log(Object.keys(JSON.parse(require("fs").readFileSync(process.argv[1]))).join(","))' "$RJ")"
# the markdown heading "closed N · moved N · unplanned N · hitches N … · log entries N" comes from the same JSON fields
JH="$(node -e '
const v = JSON.parse(require("fs").readFileSync(process.argv[1]));
const logs = [...v.done, ...v.progress, ...v.closedLogs].reduce((n, r) => n + r.logs.length, 0) + v.loose.length + v.unplannedLogs.length + v.inboxLogs.length;
console.log(`closed ${v.done.length} · moved ${v.progress.length + v.planParks.length} · unplanned ${v.unplanned.length + v.unplannedLogs.length} · hitches ${v.hitches.length} ${logs} ${v.owner.length} ${v.time.length}`)' "$RJ")"
MH="$(printf '%s\n' "$RD" | sed -n 3p | sed 's/ (≈[^)]*)//; s/ · log entries / /') $(printf '%s\n' "$RD" | sed -n '/### Waits for a decision/,/^### /p' | grep -c '^- `') $(printf '%s\n' "$RD" | sed -n '/### Time/,/^### /p' | grep -c '^| `')"
[ "$JH" = "$MH" ] && ok "report --json: numbers match markdown ($JH)" || bad "report --json: numbers — json «${JH}», markdown «${MH}»"
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));process.exit(v.done.some((r)=>r.id==="rp/a"&&r.effect==="effect a")&&v.owner.some((r)=>/^rp\/Q-\d+$/.test(r.id)&&r.stages.includes("rp/b"))&&v.hitches.some((h)=>h.cost===0.5)?0:1)' "$RJ" && ok "report --json: done, waits for a decision, hitch cost" || bad "report --json: section contents — $(head -c 600 "$RJ")"
expect "report --week --json: period week" '"period": "week"'  rp report --week 2026-11-06 --plan rp --json
expect "report --json without --day/--week: refused" "is only for the day / week report" rp report --plan rp --json
BJ_DB="$(newdb bigj)"; PLAN_DB="$BJ_DB" "$P" init bj "Big" --inbox >/dev/null
HH120="$(printf 'x%.0s' $(seq 1 120))"
dbx_loop "$BJ_DB" 3000 "insert into logs (plan, at, text, recorded_at, uid, plan_uid) values ('bj', '2026-11-04', 'log entry __I__ $HH120', '__ISO__', '__UUID__', (select uid from plans where name = 'bj'))"
BN="$(PLAN_DB="$BJ_DB" "$P" report --day 2026-11-04 --plan bj --json | node -e 'let b="";process.stdin.on("data",(c)=>b+=c).on("end",()=>{const v=JSON.parse(b);console.log(b.length > 65536 ? v.inboxLogs.length : "too little: " + b.length)})' 2>&1)"
[ "$BN" = 3000 ] && ok "report --json: a large output in a pipe is not cut (> 64 KB)" || bad "report --json in a pipe: $BN"
# an "outside programs" plan: init --inbox allows a log entry without a stage and without a mark; owner is the sign set by the migration
expect "init --inbox"              "plan ib created"        rp init ib "Outside programs" --inbox
expect "log into an \"outside programs\" plan" "recorded [local]" rp log "log entry outside programs" --plan ib
expect "report: log entries outside programs" "### Log entries outside programs" rp report --day
# report, round 1: a shifted clock (lib/clock.mjs, tests only): "today" is N days ago
at() { local n="$1"; shift; NODE_OPTIONS="--import=$here/lib/clock.mjs" PLAN_TEST_SHIFT_DAYS="$n" "$@"; }
mskd() { PLAN_TEST_SHIFT_DAYS="$1" node --import="$here/lib/clock.mjs" -e 'process.stdout.write(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" }))'; }
# "Unmarked" without a snapshot: created after the baseline date (and the plan's creation day); one that came with the plan and has no created_at gets no hint
NB_DB="$(newdb nb)"; nb() { PLAN_DB="$NB_DB" "$P" "$@"; }
at -20 nb init nb "No snapshot" >/dev/null; at -20 nb track A "Track" --plan nb >/dev/null; at -20 nb add p1 A "with the plan" 1 --plan nb >/dev/null
nb add p2 A "later than base" 1 --plan nb >/dev/null; nb add p3 A "old code" 1 --plan nb >/dev/null
dbx "$NB_DB" "update items set created_at = null where plan = 'nb' and key = 'p3'"
NBR="$(nb report --day --plan nb 2>&1)"
printf '%s\n' "$NBR" | grep -q '`nb/p2` later than base — created' && ok "no snapshot: \"Unmarked\" is created after the baseline date" || bad "no snapshot: \"Unmarked\" — $NBR"
printf '%s\n' "$NBR" | grep -q '`nb/p3`.*created' && bad "no snapshot: a stage without created_at is in \"Unmarked\"" || ok "no snapshot: a stage without created_at gets no hint"
nb ls --plan nb | grep -q unplanned && bad "no snapshot: an automatic mark exists" || ok "no snapshot: no automatic mark"
# a baseline without a snapshot is not for late and unplanned stages; an unplanned stage without an estimate (dur -) is measured by actual: no baseline, no deviation, one bar
NE_DB="$(newdb ne)"; ne() { PLAN_DB="$NE_DB" "$P" "$@"; }
# baseline and stage dates: rows (ls) and the Gantt view (planView) as "key:baseStart:baseEnd:est" ("-" if missing, "null" if est is null)
nev() { PLAN_DB="$NE_DB" node --input-type=module -e '
const c = await import(process.argv[1]); const s = c.openStore(process.env.PLAN_DB), ctx = { actor: null, via: "cli" };
const f = (x) => (x === undefined ? "-" : x === null ? "null" : x);
const r = process.argv[2] === "view" ? c.planView(s, ctx, "ne").items : c.rows(s, ctx, "ne").rows;
console.log(r.map((i) => [i.key, f(i.baseStart), f(i.baseEnd), f(i.est), f(i.start), f(i.end), f(i.days)].join(":")).join(" "))' "$root/src/core.mjs" "$@"; }
nek() { nev "${2:-rows}" | tr ' ' '\n' | grep "^$1:"; }
NEW="export breakage on 09.11: origin: a monitoring alert, called by the on-call; cannot wait: customers without a report"
at -20 ne init ne "Baseline without a snapshot" >/dev/null; at -20 ne track A "Track" --plan ne >/dev/null
at -20 ne add p0 A "before the baseline" 3 --plan ne >/dev/null; at -20 ne add p1 A "before the baseline, then waits for a late one" 2 --plan ne >/dev/null
ne add late A "post-baseline" 2 --plan ne >/dev/null; ne add u A "unplanned one" 2 --plan ne --unplanned --why "$NEW" >/dev/null
nek p0 | grep -qE '^p0:[0-9-]{10}:[0-9-]{10}:' && ok "no snapshot: a stage before the baseline has a baseline" || bad "no snapshot: stage before the baseline — $(nek p0)"
nek late | grep -q '^late:null:null:' && ok "no snapshot: created after the baseline has no baseline" || bad "no snapshot: late — $(nek late)"
nek u | grep -q '^u:null:null:' && ok "no snapshot: an unplanned one has no baseline" || bad "no snapshot: unplanned — $(nek u)"
nek late view | grep -q '^late:-:-:' && nek u view | grep -q '^u:-:-:' && nek p0 view | grep -qE '^p0:[0-9-]{10}:' && ok "no snapshot: the Gantt view has no baseline for late and unplanned, has one before the baseline" || bad "no snapshot: Gantt view — $(nev view)"
ne slip --plan ne | grep -qE '^(late|u) ' && bad "slip: late / unplanned slip against an invented baseline" || ok "slip: late and unplanned have no slip against the baseline"
pb0="$(nek p1 | cut -d: -f2,3)"; ne set ne/p1 --waits late >/dev/null
[ "$(nek p1 | cut -d: -f2,3)" = "$pb0" ] && ok "no snapshot: one depending on a late one keeps its baseline (without the unplanned)" || bad "no snapshot: the dependent's baseline drifted — was $pb0, now $(nek p1)"
# a cross-plan target that did not exist at the baseline date (unplanned in its plan) also has no dates in the dependent's baseline
at -20 ne init nx "Neighbour plan" >/dev/null; at -20 ne track A "Track" --plan nx >/dev/null; at -20 ne add z A "waits for another plan's unplanned" 2 --plan nx >/dev/null
nxb() { PLAN_DB="$NE_DB" node --input-type=module -e 'const c = await import(process.argv[1]); const r = c.rows(c.openStore(process.env.PLAN_DB), { actor: null, via: "cli" }, "nx").rows[0]; console.log(`${r.baseStart}:${r.baseEnd}`)' "$root/src/core.mjs"; }
zb0="$(nxb)"; ne set nx/z --waits ne/u >/dev/null
[ "$(nxb)" = "$zb0" ] && ok "no snapshot: one depending on another plan's unplanned keeps its baseline" || bad "no snapshot: cross-plan — the baseline was $zb0, now $(nxb)"
ne set ne/p0 --unplanned --why "$NEW" >/dev/null; nek p0 | grep -q '^p0:null:null:' && ok "no snapshot: a stage before the baseline marked unplanned has no baseline" || bad "no snapshot: marked — $(nek p0)"
ne set ne/p0 --unplanned - >/dev/null; nek p0 | grep -qE '^p0:[0-9-]{10}:' && ok "no snapshot: the mark removed, the baseline is back" || bad "no snapshot: removed mark — $(nek p0)"
# no estimate: add … - only with --unplanned
expect "add without an estimate without --unplanned: refused" "only for an unplanned" ne add ne1 A "no estimate" - --plan ne
expect "add without an estimate --unplanned" "added ne/ne1" ne add ne1 A "by actual" - --plan ne --unplanned --why "$NEW"
nek ne1 | grep -q '^ne1:null:null:null:' && ok "no estimate: est null, no baseline" || bad "no estimate: rows — $(nek ne1)"
IFS=: read -r _ _ _ _ s1 e1 d1 <<< "$(nek ne1)"; [ "$s1" = "$e1" ] && [ "$d1" = 1 ] && [[ ! "$s1" < "$(msk_today)" ]] && ok "no estimate, not started: from today for 1 working day" || bad "no estimate, not started — $(nek ne1)"
expect "ls: no estimate"              "· no estimate"          ne ls --plan ne
expect "shift without an estimate: refused" "nothing to shift"  ne shift ne/ne1 +2 --why "test"
at -3 ne start ne/ne1 >/dev/null
IFS=: read -r _ _ _ _ s1 e1 d1 <<< "$(nek ne1)"; [ "$s1" = "$(mskd -3)" ] && [[ ! "$e1" < "$(msk_today)" ]] && [ "$d1" -ge 1 ] && ok "no estimate, in progress: from start to today (≥ 1 working day)" || bad "no estimate, in progress — $(nek ne1), start $(mskd -3)"
nek ne1 view | grep -q '^ne1:-:-:null:' && ok "Gantt view: no estimate is est null, no baseline" || bad "Gantt view: no estimate — $(nek ne1 view)"
expect "set --planned without an estimate: refused" "the «unplanned» mark cannot be cleared" ne set ne/ne1 --planned
expect "set --dur - of a planned one: refused" "set --dur -: no estimate" ne set ne/p0 --dur -
ne set ne/ne1 --dur 3 >/dev/null; nek ne1 | grep -q '^ne1:null:null:-:' && ok "set --dur N: the estimate is back" || bad "set --dur N — $(nek ne1)"
ne set ne/u --dur - >/dev/null; nek u | grep -q '^u:null:null:null:' && ok "set --dur -: an unplanned one without an estimate" || bad "set --dur - — $(nek u)"
# with a snapshot: without an estimate there is no baseline in the snapshot either (rebaseline does not take it), an unplanned one with an estimate from the snapshot keeps its baseline
ne init ns "With a snapshot" >/dev/null; ne track A "Track" --plan ns >/dev/null; ne add v A "unplanned one" 2 --plan ns --unplanned --why "$NEW" >/dev/null
ne rebaseline --plan ns --why "agreed" >/dev/null
nsb() { PLAN_DB="$NE_DB" node --input-type=module -e 'const c = await import(process.argv[1]); const r = c.rows(c.openStore(process.env.PLAN_DB), { actor: null, via: "cli" }, "ns").rows[0]; console.log(r.baseEnd ?? "none")' "$root/src/core.mjs"; }
[ "$(nsb)" != none ] && ok "snapshot: an unplanned one with an estimate in the snapshot has a baseline" || bad "snapshot: unplanned — no baseline"
ne set ns/v --dur - >/dev/null; [ "$(nsb)" = none ] && ok "snapshot: without an estimate there is no baseline, even though the stage is in the snapshot" || bad "snapshot: no estimate — baseline $(nsb)"
ne rebaseline --plan ns --why "once more" >/dev/null
expect "rebaseline: without an estimate it is outside the snapshot" "'{}'" ne sql --plan ns "select data from baselines where plan_uid = (select uid from plans where name = 'ns') order by id desc limit 1"
ne set ne/ne1 --dur - >/dev/null
ne export --plan ne --structure > "$T/ne.json"
node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1]));process.exit(j.items.find(i=>i.key==="ne1").dur===null&&"dur" in j.items.find(i=>i.key==="ne1")?0:1)' "$T/ne.json" && ok "export --structure: no estimate is dur null" || bad "export: dur without an estimate — $(grep -A3 '"ne1"' "$T/ne.json")"
expect "apply: no estimate, no changes" "change: —" ne apply "$T/ne.json" --plan ne
node -e 'const f=process.argv[1],j=JSON.parse(require("fs").readFileSync(f));j.items.find(i=>i.key==="p0").dur=null;require("fs").writeFileSync(f+".p",JSON.stringify(j));delete j.items.find(i=>i.key==="p0").dur;j.items.find(i=>i.key==="p0").dur=undefined;require("fs").writeFileSync(f+".x",JSON.stringify(j))' "$T/ne.json"
expect "apply: dur null on a planned one: refused" "only for an unplanned" ne apply "$T/ne.json.p" --plan ne
expect "apply: no dur field: refused (missing ≠ null)" "dur is an integer" ne apply "$T/ne.json.x" --plan ne
at 0 ne "done" ne/ne1 --effect "the export is fixed" >/dev/null
IFS=: read -r _ _ _ _ s1 e1 d1 <<< "$(nek ne1)"; [ "$s1" = "$(mskd -3)" ] && [ "$e1" = "$(msk_today)" ] && ok "no estimate, closed: actual start → done" || bad "no estimate, closed — $(nek ne1)"
NEJ="$T/ne-day.json"; ne report --day --plan ne --json > "$NEJ"
node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1])).time.find(r=>r.id==="ne/ne1");process.exit(t&&t.est===null&&t.fact>=1&&!("slip" in t)&&!("baseEnd" in t)&&!t.over?0:1)' "$NEJ" && ok "report --json: no estimate is est null, there is an actual, no deviation" || bad "report --json: no estimate — $(node -e 'console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1])).time))' "$NEJ")"
ne report --day --plan ne | grep '^| `ne/ne1`' | grep -q '| none (by actual) |.*| — |$' && ok "report --day: \"Time\" without an estimate is none (by actual), no deviation" || bad "report --day: the line without an estimate — $(ne report --day --plan ne | grep 'ne/ne1')"
# REST: dur null only for an unplanned one; the field is required
NSKEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; NKH="$T/nekey.h"; (umask 077; printf 'x-service-key: %s\n' "$NSKEY" > "$NKH")
nport=$(freeport); PLAN_DB="$(newdb nesrv)" PLAN_SERVICE_KEY="$NSKEY" "$P" serve --shared --port "$nport" >/dev/null 2>"$T/nesrv.err" & npid=$!
if ready "$nport" "$npid" "serve --shared (no estimate)"; then
    NU="127.0.0.1:$nport"; NH=(-H @"$NKH" -H "x-acting-user-id: 301" -H "x-acting-user-email: ne@x.ru" -H 'content-type: application/json')
    curl -s "${NH[@]}" -d '{"name":"nes","title":"No estimate"}' "$NU/api/plans" >/dev/null; curl -s "${NH[@]}" -d '{"key":"A","title":"Track"}' "$NU/api/plans/nes/tracks" >/dev/null
    expect "REST: dur null without unplanned: 422" '"code":"invalid"' curl -s "${NH[@]}" -d '{"key":"a","track":"A","title":"x","dur":null}' "$NU/api/plans/nes/items"
    expect "REST: without the dur field: 400" 'no field dur'     curl -s "${NH[@]}" -d '{"key":"a","track":"A","title":"x"}' "$NU/api/plans/nes/items"
    expect "REST: dur null of an unplanned one" '"dur":null'     curl -s "${NH[@]}" -d "{\"key\":\"a\",\"track\":\"A\",\"title\":\"x\",\"dur\":null,\"unplanned\":\"$NEW\"}" "$NU/api/plans/nes/items"
    expect "REST: patch dur N"          '"dur":2'               curl -s "${NH[@]}" -X PATCH -d '{"dur":2}' "$NU/api/plans/nes/items/a"
    expect "REST: patch dur null"       '"dur":null'            curl -s "${NH[@]}" -X PATCH -d '{"dur":null}' "$NU/api/plans/nes/items/a"
    kill "$npid" 2>/dev/null; wait "$npid" 2>/dev/null
fi
# the page: without an estimate, one actual bar without a baseline shadow, the panel without "estimate / deviation"; before the baseline the shadow is there (control)
if [ "$have_browser" = 1 ]; then
    neport=$(freeport); PLAN_DB="$NE_DB" "$P" serve --port "$neport" >/dev/null 2>"$T/neserve.err" & nepid=$!
    ready "$neport" "$nepid" "serve no estimate" && browser "http://127.0.0.1:$neport" noest "/p/ne#ne1" p0
    kill "$nepid" 2>/dev/null; wait "$nepid" 2>/dev/null
fi
# row order: inside a track an input is above the one waiting (a late-created input goes above the waiting one), unrelated ones follow the manual order; the manual
# order is set/add --before|--after-item, inside a track, the rule wins; the journal is untouched; export → apply keeps the order
OR_DB="$(newdb order)"; po() { PLAN_DB="$OR_DB" "$P" "$@"; }
# a snapshot of the track's sorts: string_agg with an order inside the aggregate (the subquery is named)
SRTQ="select string_agg(key || ':' || sort, ',' order by key) s from (select key, sort from items where plan = 'or' and removed_at is null) z"
lso() { po ls --plan or | awk -v t="$1" '/^[^ ]/ { on = ($0 == t) } on && NF >= 2 && /^ / { print ($1 == "●" ? $2 : $1) }' | tr '\n' ' ' | sed 's/ $//'; }
po init or "Row order" >/dev/null; po track A "Lane A" --plan or >/dev/null; po track B "Lane B" --plan or >/dev/null
po add a A "input" 1 --plan or >/dev/null; po add b A "waits for a" 2 --plan or --waits a >/dev/null; po add c A "waits for b" 1 --plan or --waits b >/dev/null
po add n A "unrelated" 1 --plan or >/dev/null; po add x B "another lane" 1 --plan or >/dev/null
po add b0 A "late input of b" 1 --plan or >/dev/null; po start or/a >/dev/null; po log "log entry" --item or/a >/dev/null
evn() { po sql "select (select count(*) from events) + (select count(*) from logs) + (select count(*) from plan_parks) n" | grep -oE '│ +[0-9]+ +│ +[0-9]+' | awk '{print $4}'; }
ev0="$(evn)"
[ "$(lso "Lane A")" = "a b c n b0" ] && ok "order: the chain a ← b ← c, unrelated ones by the manual order" || bad "order: before the late input — $(lso "Lane A")"
po set or/b --waits a,b0 >/dev/null
[ "$(lso "Lane A")" = "a b0 b c n" ] && ok "order: a late-created input went above the waiting one (ls)" || bad "order: late input — $(lso "Lane A")"
expect "order: set --before" "changed n" po set or/n --before a
[ "$(lso "Lane A")" = "n a b0 b c" ] && ok "order: set --before is in place" || bad "order: set --before — $(lso "Lane A")"
po set or/n --after-item c >/dev/null
[ "$(lso "Lane A")" = "a b0 b c n" ] && ok "order: set --after-item is in place" || bad "order: set --after-item — $(lso "Lane A")"
expect "order: before a pulled-up input goes above the waiting one, the anchor is named" "landed above b: b0 is an input of b" po set or/n --before b0
[ "$(lso "Lane A")" = "a n b0 b c" ] && ok "order: before a pulled-up input is above it" || bad "order: before a pulled-up input — $(lso "Lane A")"
expect "order: add --before goes right into place" "added or/m" po add m A "new before c" 1 --plan or --before c
expect "order: add --after-item" "added or/z" po add z A "new after a" 1 --plan or --after-item a
[ "$(lso "Lane A")" = "a z n b0 b m c" ] && ok "order: add --before / --after-item" || bad "order: add — $(lso "Lane A")"
# refusals are clear and write nothing
srt0="$(po sql "$SRTQ")"
expect "order: before its own input: refused" "c waits for b: an input stands above the one waiting" po set or/c --before b
expect "order: after its own waiting one: refused" "c waits for a: an input stands above the one waiting" po set or/a --after-item c
expect "order: another lane: refused" "the order is inside a track" po set or/n --before x
expect "order: no neighbour: refused" "no stage nope in the plan" po set or/n --before nope
expect "order: a stage of another plan: refused" "the order is inside the plan" po set or/n --before ex/a
expect "order: both flags: refused" "--before or --after-item, not both" po set or/n --before a --after-item c
expect "order: a flag without a key: refused" "--before <key of a stage in the same track>" po set or/n --before
po add q A "refusal" 1 --plan or --waits c --before c >/dev/null 2>&1 && bad "order: add before its own input accepted" || ok "order: add before its own input refused"
po show or/q >/dev/null 2>&1 && bad "order: a refused add was written" || ok "order: a refused add was not written"
[ "$(po sql "$SRTQ")" = "$srt0" ] && ok "order: refusals did not touch the order" || bad "order: a refusal changed sort"
[ "$(evn)" = "$ev0" ] && ok "order: the journal is untouched (events, log entries and parked: $ev0)" || bad "order: journal — was $ev0, now $(evn)"
# export → apply: the same file gives the same order, without "order changes"; one reordered in the file changes and applies
po export --plan or --structure > "$T/order.json"; ord0="$(lso "Lane A")"
po apply "$T/order.json" --plan or | grep -q "stage order" && bad "order: apply of the same file says \"order changes\"" || ok "order: apply of the same file does not change the order"
po apply "$T/order.json" --plan or --yes >/dev/null
[ "$(lso "Lane A")" = "$ord0" ] && ok "order: export → apply keeps the order" || bad "order: export → apply — $(lso "Lane A") (was $ord0)"
node -e 'const f=process.argv[1],j=JSON.parse(require("fs").readFileSync(f,"utf8"));const i=j.items.findIndex((x)=>x.key==="c");j.items.unshift(...j.items.splice(i,1));require("fs").writeFileSync(f,JSON.stringify(j))' "$T/order.json"
expect "order: apply of a reordered file shows a difference" "stage order: changes" po apply "$T/order.json" --plan or
po apply "$T/order.json" --plan or --yes >/dev/null
[ "$(lso "Lane A")" = "a b0 b c z n m" ] && ok "order: c first in the file is first of the unrelated ones, the chain's inputs are above it" || bad "order: apply of the reordering — $(lso "Lane A")"
[ "$(evn)" = "$ev0" ] && ok "order: apply did not touch the journal" || bad "order: apply — journal $(evn) (was $ev0)"
# the page and the Gantt have the same order (one source: the core's rows)
pv_ord="$(PLAN_DB="$OR_DB" node -e "import('$root/src/core.mjs').then((c)=>{const s=c.openStore(process.env.PLAN_DB);console.log(c.planView(s,{actor:null,via:'cli'},'or').items.filter((i)=>i.track==='A').map((i)=>i.key).join(' '))})")"
[ "$pv_ord" = "a b0 b c z n m" ] && ok "order: the page view (planView) is as ls" || bad "order: page view — $pv_ord"
if [ "$have_browser" = 1 ]; then
    orport=$(freeport); PLAN_DB="$OR_DB" "$P" serve --port "$orport" >/dev/null 2>"$T/orserve.err" & orpid=$!
    ready "$orport" "$orpid" "serve order" && browser "http://127.0.0.1:$orport" order "/p/or" "a,b0,b,c,z,n,m,x"
    kill "$orpid" 2>/dev/null; wait "$orpid" 2>/dev/null
fi
# a report for the last week does not change after the fact: events after the period (done, review) and "today" are not in it; observation lasts until the deploy
IV_DB="$(newdb iv)"; iv() { PLAN_DB="$IV_DB" "$P" "$@"; }
# the scenario's days are shifted so that "−16" is a Wednesday: "−16" and "−15" are in one report week on any run day
ivw=$(( ( $(date -d "$(mskd -16)" +%u) - 3 + 7 ) % 7 ))
at $((-21-ivw)) iv init iv "After the fact" >/dev/null; at $((-21-ivw)) iv track A "Track" --plan iv >/dev/null
for k in a b c; do at $((-21-ivw)) iv add $k A "stage $k" 3 --plan iv >/dev/null; done
at $((-16-ivw)) iv start iv/a >/dev/null; at $((-16-ivw)) iv hitch iv/a "got in the way" --cost 0.333 >/dev/null; at $((-16-ivw)) iv log "a: log entry" --item iv/a >/dev/null
at $((-16-ivw)) iv start iv/c >/dev/null; at $((-15-ivw)) iv deployed iv/c >/dev/null; at $((-15-ivw)) iv log "for c" --item iv/c >/dev/null
at $((-2-ivw)) iv done iv/a --effect "after the period" >/dev/null; at $((-2-ivw)) iv review iv/b --why "a question after the period: option 1 or 2, I recommend 1, cost of waiting: a day" >/dev/null; at $((-1-ivw)) iv done iv/c --effect "closed later" >/dev/null
W1="$(at $((-9-ivw)) iv report --week "$(mskd $((-16-ivw)))" --plan iv 2>&1)"; W2="$(iv report --week "$(mskd $((-16-ivw)))" --plan iv 2>&1)"; W3="$(at 30 iv report --week "$(mskd $((-16-ivw)))" --plan iv 2>&1)"
[ "$W1" = "$W2" ] && [ "$W2" = "$W3" ] && ok "report --week for the last week: today and in N days it is the same" || bad "report changed after the fact: $(diff <(printf '%s\n' "$W1") <(printf '%s\n' "$W3") | head -20)"
printf '%s\n' "$W2" | grep -q 'after the period\|a question after the period' && bad "the last week's report sees events after the period" || ok "the last week's report is the state at the end of the period"
printf '%s\n' "$W2" | grep '`iv/c`' | grep -q '| deployed\|→ ' && ok "report: observation is a \"Time\" line" || bad "report: iv/c — $(printf '%s\n' "$W2" | grep 'iv/c')"
printf '%s\n' "$W2" | grep '^| `iv/c`' | grep -q '(running)' && bad "report: observation counts as \"running\" until today" || ok "report: the actual of observation lasts until the deploy"
expect "hitch cost: to 0.1"        "0.3 work days"          iv show iv/a
iv hitch iv/b "small" --cost 0.04 >/dev/null
expect "cost below 0.1 is \"< 0.1\"" "cost < 0.1 work days"  iv show iv/b
# a hitch does not move the "last event": stalling is visible
ST_DB="$(newdb st)"; stt() { PLAN_DB="$ST_DB" "$P" "$@"; }
at -12 stt init st "Stalled" >/dev/null; at -12 stt track A "Track" --plan st >/dev/null; at -12 stt add a A "stuck" 9 --plan st >/dev/null; at -12 stt start st/a >/dev/null
stt hitch st/a "in the way" >/dev/null
expect "hitch does not clear stalling" "stalled (1)"        stt hanging
# a log entry for a stage closed before the period is a separate line, not "In progress"; a park in the period is "moved"
rp add cfg A "config" 1 --plan rp >/dev/null; rp start rp/cfg --at 2026-11-02 >/dev/null; rp done rp/cfg --effect "done" --at 2026-11-02 >/dev/null
rp log "log entry for the closed one" --item rp/cfg --at 2026-11-04 >/dev/null
RD2="$(rp report --day 2026-11-04 --plan rp 2>&1)"
printf '%s\n' "$RD2" | grep -A2 '### Log entries on stages closed earlier' | grep -q '`rp/cfg` (closed 02.11) — log entries 1' && ok "report: a log entry for a stage closed earlier is a separate line" || bad "report: log entries for closed ones — $RD2"
printf '%s\n' "$RD2" | sed -n '/### In progress/,/### Unplanned/p' | grep -q 'rp/cfg' && bad "report: a stage closed earlier with one log entry is in \"In progress\"" || ok "report: closed earlier is not in \"In progress\""
rp park rp/c --why "not now" >/dev/null
expect "report: a park in the period is moved" "parked"     sh -c "PLAN_DB='$RP_DB' '$P' report --day --plan rp | sed -n '/### In progress/,/### Unplanned/p' | grep 'rp/c'"
rp unpark rp/c >/dev/null
rp export --plan rp --structure > "$T/rp2.json"
node -e "const f=process.argv[1],j=JSON.parse(require('fs').readFileSync(f));j.items.find(i=>i.key==='b').unplanned=null;require('fs').writeFileSync(f,JSON.stringify(j))" "$T/rp2.json"
expect "apply: unplanned null = no field" "change: —"       rp apply "$T/rp2.json" --plan rp
# environment: PLAN_VIA outside the list is cli; a bad PLAN_ACTOR is a clear refusal without a stack
PLAN_DB="$ORD_DB" PLAN_VIA=root "$P" log "via" --plan o --unplanned --why "$UW" >/dev/null
expect "PLAN_VIA outside the list is cli" "'cli'" env PLAN_DB="$ORD_DB" "$P" sql --plan o "select via from logs order by id desc limit 1"
out="$(PLAN_DB="$ORD_DB" PLAN_ACTOR='{x' "$P" plans 2>&1)"; rc=$?
[ "$rc" = 2 ] && [ "$out" = "aiplan: PLAN_ACTOR is not JSON" ] && ok "PLAN_ACTOR not JSON: code 2, no stack" || bad "PLAN_ACTOR not JSON — code $rc: $out"

# uid through export/import: into a NEW base the uid is the same (a mirror); into another plan of THIS base it is fresh (unique index)
# a separate small plan without --who: the export of cl2 needs no assignee, an import into a clean base without people will not fail
"$P" export --plan cl2 > "$T/cl2.json"
uid0=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$T/cl2.json')).events[0].uid)")
node -e "const j=JSON.parse(require('fs').readFileSync('$T/cl2.json')); require('fs').writeFileSync('$T/cl2.events.jsonl', j.events.map(e=>JSON.stringify(e)).join('\n'))"
OTHER_DB="$(newdb other)"
PLAN_DB="$OTHER_DB" "$P" import "$T/cl2.json" --plan m1 >/dev/null 2>&1
uid_mirror="$(dbx_get "$OTHER_DB" "select uid from events where plan = 'm1' order by id limit 1")"
[ "$uid0" = "$uid_mirror" ] && ok "export → import into a new base keeps the uid" || bad "export → import into a new base changed the uid: $uid0 vs $uid_mirror"
PLAN_DB="$OTHER_DB" "$P" import "$T/cl2.json" --plan m2 >/dev/null 2>&1
uid_dup="$(dbx_get "$OTHER_DB" "select uid from events where plan = 'm2' order by id limit 1")"
[ "$uid_dup" != "$uid0" ] && ok "a repeated import into another plan of the same base gets a fresh uid" || bad "a repeated import into another plan of the same base did not get a fresh uid"

# ── exportlogs: export without --structure is the whole transfer form (like publish), import takes all the file's journals.
# Before 2026-11-21 an export → import transfer silently lost log entries, baseline snapshots and close marks ──
ELD="$(newdb el-dst)"; ELO="$(newdb el-old)"; ELS="$(newdb el-src)"
el() { PLAN_DB="$ELS" "$P" "$@"; }
ecount() { PLAN_DB="$1" "$P" sql "select count(*) n from $2" | grep -oE '[0-9]+' | tail -1; }
el init el "Journal transfer" >/dev/null
el track A "Lane" --plan el >/dev/null
el add a A "Stage a — analysis" 2 --plan el >/dev/null
el add b A "Stage b — deploy" 1 --plan el >/dev/null
el start el/a >/dev/null; el mr el/a app!701 >/dev/null; el done el/a --effect "minus 20 percent of load" >/dev/null
el park el/b --why "parked by the test, back after stage a" >/dev/null
el unpark el/b --why "a deadline is set: back into dates" >/dev/null
el start el/b >/dev/null
el now el/b "deploy the second host" --by "$(dplus 1)" >/dev/null
el pilot el/b "Rolling out on one host" --where "host 42" --next "$(dplus 1)" --criterion "zero errors in an hour" >/dev/null
el check el/P-1 "zero errors in an hour" --next "$(dplus 2)" >/dev/null
el ask el "When to deploy the rest: today or tomorrow, I recommend today, cost of waiting: a working day" --option today --option tomorrow >/dev/null
el answer el/Q-1 --option 1 >/dev/null
el log "log entry with a stage: rechecked the counters after the deploy" --plan el --item el/a >/dev/null
el log "log entry without a stage" --plan el --unplanned --why "$UW" >/dev/null
el pilot-close el/P-1 --accept --why "the deploy is accepted as successful by the test" >/dev/null
el rebaseline --plan el --why "baseline before the transfer" >/dev/null
el done el/b --effect "deployed on all hosts" >/dev/null
el close el --why "the program is finished by the transfer test" >/dev/null
el reopen el --why "a tail came back: checking the counters" >/dev/null
el fix el/a 1 --at "$(date -d yesterday +%F)" --why "started a day earlier than recorded" >/dev/null
el export --plan el > "$T/el1.json"
grep -q '"logs": \[' "$T/el1.json" && grep -q '"baselines": \[' "$T/el1.json" && grep -q '"closes": \[' "$T/el1.json" \
    && grep -q '"pilots": \[' "$T/el1.json" && grep -q '"event_fixes": \[' "$T/el1.json" \
    && ok "exportlogs: export has all journals" || bad "exportlogs: export does not have all journals"
expect "exportlogs: import into a fresh base" "imported el" env PLAN_DB="$ELD" "$P" import "$T/el1.json" --plan el
PLAN_DB="$ELD" "$P" export --plan el > "$T/el2.json"
# two exports are equal after removing what legitimately differs: the plan uid, the transfer's recorded_at, row ids and plan_uid
eldiff() { node -e 'const fs=require("fs");
const drop=(o,root)=>Array.isArray(o)?o.map((x)=>drop(x,false)):(o&&typeof o==="object")?Object.fromEntries(Object.entries(o).filter(([k])=>!(root&&k==="uid")&&!["recorded_at","id","plan_uid"].includes(k)).map(([k,v])=>[k,drop(v,false)])):o;
const a=drop(JSON.parse(fs.readFileSync(process.argv[1],"utf8")),true),b=drop(JSON.parse(fs.readFileSync(process.argv[2],"utf8")),true);
let first=null;
(function cmp(x,y,p){if(first)return;if(x===y)return;
 if(Array.isArray(x)&&Array.isArray(y)){if(x.length!==y.length){first=p+": length "+x.length+" ≠ "+y.length+" :: "+JSON.stringify(x).slice(0,300)+" ≠ "+JSON.stringify(y).slice(0,300);return;}for(let i=0;i<x.length&&!first;i++)cmp(x[i],y[i],p+"["+i+"]");return;}
 if(x&&y&&typeof x==="object"&&typeof y==="object"){for(const k of new Set([...Object.keys(x),...Object.keys(y)])){if(first)return;if(!(k in x)){first=(p?p+".":"")+k+": missing in the first — "+JSON.stringify(y[k]).slice(0,300);return;}if(!(k in y)){first=(p?p+".":"")+k+": missing in the second — "+JSON.stringify(x[k]).slice(0,300);return;}cmp(x[k],y[k],(p?p+".":"")+k);}return;}
 first=(p||"root")+": "+JSON.stringify(x)+" ≠ "+JSON.stringify(y);})(a,b,"");
if(first)console.log(first);' "$1" "$2"; }
diff1="$(eldiff "$T/el1.json" "$T/el2.json")"; [ -z "$diff1" ] && ok "exportlogs: a repeated export matches the first" || bad "exportlogs: the exports differ: $diff1"
[ "$(ecount "$ELD" logs)" = "$(ecount "$ELS" logs)" ] && ok "exportlogs: log entries arrived" || bad "exportlogs: log entries — $(ecount "$ELS" logs) in the source, $(ecount "$ELD" logs) in the transfer"
[ "$(ecount "$ELD" baselines)" = "$(ecount "$ELS" baselines)" ] && ok "exportlogs: the baseline arrived" || bad "exportlogs: baseline — $(ecount "$ELS" baselines) in the source, $(ecount "$ELD" baselines) in the transfer"
[ "$(ecount "$ELD" plan_closes)" = "$(ecount "$ELS" plan_closes)" ] && ok "exportlogs: closes arrived" || bad "exportlogs: closes — $(ecount "$ELS" plan_closes) in the source, $(ecount "$ELD" plan_closes) in the transfer"
# an old file (events only through --events, without logs) imports as before
node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));for(const k of ["events","logs","baselines","closes"])delete j[k];require("fs").writeFileSync(process.argv[2],JSON.stringify(j))' "$T/el1.json" "$T/el-old-struct.json"
node -e 'for(const e of JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).events)console.log(JSON.stringify(e))' "$T/el1.json" > "$T/el-events.jsonl"
expect "exportlogs: old file + --events" "imported elold" env PLAN_DB="$ELO" "$P" import "$T/el-old-struct.json" --events "$T/el-events.jsonl" --plan elold
[ "$(ecount "$ELO" events)" = "$(ecount "$ELS" events)" ] && ok "exportlogs: old file, events through --events" || bad "exportlogs: old file — events $(ecount "$ELO" events), expected $(ecount "$ELS" events)"
# a file and --events with the same uids: refused with the record's name, the plan is not created
out="$(PLAN_DB="$ELO" "$P" import "$T/el1.json" --events "$T/el-events.jsonl" --plan eldup 2>&1)"
case "$out" in *"uid"*"twice"*) ok "exportlogs: a repeated uid of the file and --events: refused";; *) bad "exportlogs: repeated uid — not refused: $out";; esac
[ "$(PLAN_DB="$ELO" "$P" sql "select count(*) n from plans where name = 'eldup'" | grep -oE '[0-9]+' | tail -1)" = "0" ] && ok "exportlogs: refusal, the plan is not created" || bad "exportlogs: after the refusal the plan is created"
# the same file a second time into the same base: refused "plan already exists", the journal is not extended
n_ev=$(ecount "$ELD" events); n_lg=$(ecount "$ELD" logs)
out="$(PLAN_DB="$ELD" "$P" import "$T/el1.json" --plan el 2>&1)"; rc=$?
[ "$rc" != 0 ] && case "$out" in *"already exists"*) ok "exportlogs: a repeated import is refused \"plan already exists\"";; *) bad "exportlogs: repeated import — wrong refusal: $out";; esac || bad "exportlogs: the repeated import was not refused"
[ "$(ecount "$ELD" events)" = "$n_ev" ] && [ "$(ecount "$ELD" logs)" = "$n_lg" ] && ok "exportlogs: refusal, the journal is not extended" || bad "exportlogs: the refusal appended to the journal"

# repeated keys in a structure: CLI apply/import/add give a check refusal, not a crash on UNIQUE
"$P" export --structure --plan ex | node -e 'let b="";process.stdin.on("data",d=>b+=d).on("end",()=>{const j=JSON.parse(b);j.tracks.push(j.tracks[0]);console.log(JSON.stringify(j))})' > "$T/dup-tracks.json"
expect "CLI apply: a repeated track: refused" "track A repeats" "$P" apply "$T/dup-tracks.json" --plan ex --yes
node -e "require('fs').writeFileSync('$T/dup-mr.json', JSON.stringify({title:'D',tracks:[{key:'A',title:'A'}],items:[{key:'a',track:'A',title:'E',dur:1,mr:['r!1','r!1'],waits:[]}]}))"
node -e "require('fs').writeFileSync('$T/suid.json', JSON.stringify({title:'With uid',source_uid:'foreign-uid',tracks:[{key:'A',title:'A'}],items:[]}))"
"$P" import "$T/suid.json" --plan suid >/dev/null
expect "import: source_uid is not taken from the file" "'none'" "$P" sql --plan suid "select coalesce(source_uid, 'none') u from plans where name = 'suid'"
expect "CLI import: a repeated mr: refused" "a: mr r!1 repeats" "$P" import "$T/dup-mr.json" --plan dupmr
expect "CLI add: repeated waits: refused" "z: waits a repeats" "$P" add z A "repeat" 1 --waits a,a --plan ex

# serve --shared: the key, the author from headers, REST over the core (the body is JSON with checked fields), a shell without data
# shr is back to shared for now: its privacy is already checked above, here the HTTP layer is checked
dbx "$PLAN_DB" "update plans set visibility = 'shared' where name = 'shr'"
KEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
# the key goes to curl through a header file (-H @file, 0600), not in argv: argv is visible in ps
KH="$T/key.h"; KHX="$T/keyx.h"; (umask 077; printf 'x-service-key: %s\n' "$KEY" > "$KH"; printf 'x-service-key: %sx\n' "$KEY" > "$KHX")
expect "shared does not start without a key" "PLAN_SERVICE_KEY" env -u PLAN_SERVICE_KEY "$P" serve --shared --port 1
port=$(freeport); PLAN_SERVICE_KEY="$KEY" "$P" serve --shared --port "$port" >/dev/null 2>"$T/srv.err" & spid=$!
ready "$port" "$spid" "serve --shared"
U="127.0.0.1:$port"
H=(-H @"$KH" -H "x-acting-user-id: 102" -H "x-acting-user-email: bob2@x.ru" -H "x-acting-roles: support_read")
HOWN=(-H @"$KH" -H "x-acting-user-id: 101" -H "x-acting-user-email: me@x.ru")
J=(-H 'content-type: application/json')
st() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
expect "without a key: 401"        "401"   st "$U/api/hanging"
expect "without a key /ui: 401"    "401"   st "$U/ui/"
expect "a wrong key: 401"          "401"   st -H @"$KHX" -H "x-acting-user-id: 102" "$U/api/hanging"
expect "without identity /api: 401" "401"  st -H @"$KH" "$U/api/hanging"
expect "without identity, unknown /api: 401 (the route table is not visible)" "401" st -H @"$KH" "$U/api/nope/route"
expect "a bad identity: 401"       "401"   st -H @"$KH" -H "x-acting-user-id: ../1" "$U/api/hanging"
expect "with a key: reading"       '"kind":"hanging"' curl -s "${H[@]}" "$U/api/hanging"
expect "without identity /api/for-me: 401" "401" st -H @"$KH" "$U/api/for-me"
expect "REST: For me of the account" '"kind":"me","title":"For me","today":' curl -s "${H[@]}" "$U/api/for-me"
expect "REST: For me — the account's key" '"me":"bob2"' curl -s "${H[@]}" "$U/api/for-me"
expect "REST: For me takes no parameters: 400" "400" st "${H[@]}" "$U/api/for-me?mine=1"
expect "REST: an event with an author" '"ev":"start"'  curl -s "${H[@]}" "${J[@]}" -H 'x-plan-via: agent' -d '{"ev":"start"}' "$U/api/plans/shr/items/k/events"
expect "REST: author and via of the event" "'102/agent'" "$P" sql --plan shr "select actor_user_id || '/' || via a from my_events order by id desc limit 1"
curl -s "${H[@]}" "${J[@]}" -H 'x-plan-via: root' -d '{"ev":"start"}' "$U/api/plans/shr/items/k/events" >/dev/null
expect "REST: via not from the list is ui" "'102/ui'"  "$P" sql --plan shr "select actor_user_id || '/' || via a from my_events order by id desc limit 1"
curl -s "${H[@]}" "${J[@]}" -H 'x-plan-via: chat' -d '{"ev":"start"}' "$U/api/plans/shr/items/k/events" >/dev/null
expect "REST: via chat (a gateway's chat action)" "'102/chat'"  "$P" sql --plan shr "select actor_user_id || '/' || via a from my_events order by id desc limit 1"
expect "REST: log on the server"   '"id":'             curl -s "${H[@]}" "${J[@]}" -d '{"text":"through the server"}' "$U/api/plans/shr/logs"
expect "REST: structure by a non-owner: 403" "403"     st "${H[@]}" "${J[@]}" -d '{"key":"z","track":"T","title":"x","dur":1}' "$U/api/plans/shr/items"
expect "REST: 403 is {error:{code}}" '"error":{"code":"forbidden","message":"no rights: add' curl -s "${H[@]}" "${J[@]}" -d '{"key":"z","track":"T","title":"x","dur":1}' "$U/api/plans/shr/items"
expect "REST: done without effect: 422" "422"          st "${H[@]}" "${J[@]}" -d '{"ev":"done"}' "$U/api/plans/shr/items/k/events"
# acceptance (010) through the service: the event takes accept / reject with the body (effect — the evidence, why), a stage takes
# check / checker. The refusals below prove the fields arrive: an unknown ev or an extra field is 400 of the shape, these are the core's
expect "REST: accept without evidence: 422" "422"          st "${H[@]}" "${J[@]}" -d '{"ev":"accept"}' "$U/api/plans/shr/items/k/events"
expect "REST: accept on a stage without a check: 409" "409" st "${H[@]}" "${J[@]}" -d '{"ev":"accept","effect":"merged"}' "$U/api/plans/shr/items/k/events"
expect "REST: a bad check kind: refused" "check: mr | protocol" curl -s -X PATCH "${H[@]}" "${J[@]}" -d '{"check":"mail"}' "$U/api/plans/shr/items/k"
expect "REST: body null: 400"      "400"               st "${H[@]}" "${J[@]}" -d 'null' "$U/api/plans/shr/logs"
expect "REST: body null: text"     '"code":"bad_request","message":"body is a JSON object' curl -s "${H[@]}" "${J[@]}" -d 'null' "$U/api/plans/shr/logs"
expect "REST: body array: 400"     '"code":"bad_request","message":"body is a JSON object' curl -s "${H[@]}" "${J[@]}" -d '[]' "$U/api/plans/shr/logs"
expect "REST: body string: 400"    "400"               st "${H[@]}" "${J[@]}" -d '"x"' "$U/api/plans/shr/logs"
expect "REST: body not JSON: 400"  '"code":"bad_request","message":"body is not JSON' curl -s "${H[@]}" "${J[@]}" -d '{x' "$U/api/plans/shr/logs"
expect "REST: the service is alive after a bad body" "200" st -H @"$KH" "$U/ui/"
expect "REST: apply dry"           '"added":[]'        sh -c "\"$P\" export --structure --plan shr | node -e 'let b=\"\";process.stdin.on(\"data\",d=>b+=d).on(\"end\",()=>process.stdout.write(JSON.stringify({structure:JSON.parse(b)})))' | curl -s -X PUT -H @$KH -H 'x-acting-user-id: 101' -H 'content-type: application/json' -d @- '$U/api/plans/shr/structure?dry=1'"
expect "REST: /api/cmd is gone: 404" "404"             st "${H[@]}" "${J[@]}" -d '{"argv":["plans"]}' "$U/api/cmd"
expect "REST: an unknown field: 400" "400"             st "${H[@]}" "${J[@]}" -d '{"text":"x","db":"/etc/x"}' "$U/api/plans/shr/logs"
expect "REST: an unknown field is named" 'db'          curl -s "${H[@]}" "${J[@]}" -d '{"text":"x","db":"/etc/x"}' "$U/api/plans/shr/logs"
# field types and formats
expect "REST: dur as a string: 400" "400"  st "${HOWN[@]}" "${J[@]}" -d '{"key":"z","track":"T","title":"x","dur":"1"}' "$U/api/plans/shr/items"
expect "REST: dur 0: 400"          "400"   st "${HOWN[@]}" "${J[@]}" -d '{"key":"z","track":"T","title":"x","dur":0}' "$U/api/plans/shr/items"
expect "REST: fractional dur: 400" "400"   st "${HOWN[@]}" "${J[@]}" -d '{"key":"z","track":"T","title":"x","dur":1.5}' "$U/api/plans/shr/items"
expect "REST: a nonexistent date: 400" "400" st "${H[@]}" "${J[@]}" -d '{"text":"x","at":"2026-13-01"}' "$U/api/plans/shr/logs"
expect "REST: February 31: 400"    "400"   st "${H[@]}" "${J[@]}" -d '{"ev":"start","at":"2026-02-31"}' "$U/api/plans/shr/items/k/events"
expect "REST: mr not repo!N: 400"  "400"   st "${H[@]}" "${J[@]}" -d '{"ev":"mr","mr":"nope"}' "$U/api/plans/shr/items/k/events"
expect "REST: an event not from the list: 400" "400" st "${H[@]}" "${J[@]}" -d '{"ev":"hack"}' "$U/api/plans/shr/items/k/events"
expect "REST: text as a number: 400" "400" st "${H[@]}" "${J[@]}" -d '{"text":123}' "$U/api/plans/shr/logs"
long="$(node -e "console.log('x'.repeat(4001))")"
expect "REST: text > 4000: 400"    "400"   st "${H[@]}" "${J[@]}" -d "{\"text\":\"$long\"}" "$U/api/plans/shr/logs"
expect "REST: body > 1 MB: 413"    "413"   sh -c "node -e 'process.stdout.write(JSON.stringify({text:\"x\".repeat(1100000)}))' | curl -s -o /dev/null -w '%{http_code}' -H @$KH -H 'x-acting-user-id: 102' -H 'content-type: application/json' --data-binary @- '$U/api/plans/shr/logs'"
expect "REST: an unknown query parameter: 400" "400" st "${H[@]}" "$U/api/hanging?db=/etc/x"
expect "REST: broken percent-encoding: 400" "400"  st "${H[@]}" "$U/api/plans/%E0%A4%A"
expect "REST: broken percent-encoding /ui: 400" "400" st -H @"$KH" "$U/ui/p/%E0%A4%A"
# a plan name has one format on input (path, body): no paths, no leading dot, not empty
expect "REST: name ../x in the path: 422" "422" st "${H[@]}" "$U/api/plans/..%2Fx"
expect "REST: a name starting with a dot: 422" "422" st "${H[@]}" "$U/api/plans/.x"
expect "REST: init ../x: 422"         "422" st "${HOWN[@]}" "${J[@]}" -d '{"name":"../x","title":"t"}' "$U/api/plans"
expect "REST: init with an empty name: 422" "422" st "${HOWN[@]}" "${J[@]}" -d '{"name":"","title":"t"}' "$U/api/plans"
expect "REST: init"                   '"name":"r1"' curl -s "${HOWN[@]}" "${J[@]}" -d '{"name":"r1","title":"Via REST"}' "$U/api/plans"
expect "REST: init with ~: 422"       '"code":"invalid","message":"plan name r1~me: ~ in a name is only for drafts' curl -s "${HOWN[@]}" "${J[@]}" -d '{"name":"r1~me","title":"Draft"}' "$U/api/plans"
expect "REST: draft x~me goes through drafts" '"name":"r1~me"' curl -s "${HOWN[@]}" "${J[@]}" -d '{}' "$U/api/plans/r1/drafts"
expect "REST: init of an existing one: 409" "409" st "${HOWN[@]}" "${J[@]}" -d '{"name":"r1","title":"duplicate"}' "$U/api/plans"
expect "REST: init makes the author the owner" "r1" curl -s "${HOWN[@]}" "$U/api/me"
# import: structure, journal and log entries; a path to a server file instead of an object is refused
expect "REST: import as a path string: 400" "400" st "${HOWN[@]}" "${J[@]}" -d '{"name":"z1","plan":"/etc/hostname"}' "$U/api/plans"
expect "REST: import tracks not an array: 400" "400" st "${HOWN[@]}" "${J[@]}" -d '{"name":"z1","plan":{"title":"x","tracks":"x","items":[]}}' "$U/api/plans"
expect "REST: import title together with plan: 400" "400" st "${HOWN[@]}" "${J[@]}" -d '{"name":"z1","title":"t","plan":{"title":"x","tracks":[],"items":[]}}' "$U/api/plans"
IMP='{"name":"z3","plan":{"title":"I","goal":"a","tracks":[{"key":"A","title":"A"}],"items":[{"key":"a","track":"A","title":"Stage","dur":1}]},"events":[{"at":"2026-11-02","key":"a","ev":"start","uid":"u-imp-1"}],"logs":[{"at":"2026-11-02","text":"import log entry","item":"a","uid":"u-imp-log-1"}]}'
expect "REST: import"                 '"name":"z3"' curl -s "${HOWN[@]}" "${J[@]}" -d "$IMP" "$U/api/plans"
expect "REST: import: a log entry with uid, legacy, the author is the account" "'u-imp-log-1/legacy/101'" "$P" sql --plan z3 "select uid || '/' || via || '/' || coalesce(actor_user_id, '-') a from logs where plan = 'z3'"
expect "REST: import: an event legacy, the author is the account" "'u-imp-1/legacy/101'" "$P" sql --plan z3 "select uid || '/' || via || '/' || coalesce(actor_user_id, '-') a from my_events"
expect "REST: import with the old goal fills milestone" "'a/a'" "$P" sql --plan z3 "select goal || '/' || milestone a from plans where name = 'z3'"
expect "REST: import of an existing one: 409" "409" st "${HOWN[@]}" "${J[@]}" -d "$IMP" "$U/api/plans"
expect "REST: import does not accept the journal's author: 400" "400" st "${HOWN[@]}" "${J[@]}" -d '{"name":"z5","plan":{"title":"x","tracks":[],"items":[]},"logs":[{"at":"2026-11-02","text":"x","actor_user_id":"1"}]}' "$U/api/plans"
# plan: edit, tracks, stages, closing
expect "REST: empty patch: 422"    "422" st -X PATCH "${HOWN[@]}" "${J[@]}" -d '{}' "$U/api/plans/z3"
expect "REST: patch goal null: 400" "400" st -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"goal":null}' "$U/api/plans/z3"
expect "REST: patch milestone: 200" '"milestone":"a"' curl -s -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"milestone":"a"}' "$U/api/plans/z3"
expect "REST: milestone writes both columns" "'a/a'" "$P" sql --plan z3 "select goal || '/' || milestone a from plans where name = 'z3'"
expect "REST: milestone and goal differ: refused" "milestone and goal differ" curl -s -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"goal":"a","milestone":"zz"}' "$U/api/plans/z3"
expect "REST: init with milestone" '"name":"r9"'          curl -s "${HOWN[@]}" "${J[@]}" -d '{"name":"r9","title":"t","milestone":"k"}' "$U/api/plans"
expect "REST: init milestone: both columns" "'k/k'"       "$P" sql --plan r9 "select goal || '/' || milestone a from plans where name = 'r9'"
expect "REST: patch title"         '"title":"Import"' curl -s -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"title":"Import"}' "$U/api/plans/z3"
expect "REST: patch by a non-owner: 403" "403" st -X PATCH "${H[@]}" "${J[@]}" -d '{"title":"x"}' "$U/api/plans/z3"
expect "REST: track"               '"created":true' curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"B","title":"Bee"}' "$U/api/plans/z3/tracks"
expect "REST: track again: 409"    "409" st "${HOWN[@]}" "${J[@]}" -d '{"key":"B","title":"Bee"}' "$U/api/plans/z3/tracks"
expect "REST: track color"         '"created":false' curl -s -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"color":"#ff0000"}' "$U/api/plans/z3/tracks/B"
expect "REST: track color not hex: 400" "400" st -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"color":"red;}"}' "$U/api/plans/z3/tracks/B"
expect "REST: no track: 404"       "404" st -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"title":"x"}' "$U/api/plans/z3/tracks/NOPE"
expect "REST: stage"               '"key":"b"' curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"b","track":"B","title":"Second","dur":2,"waits":["a"],"mr":["app!1"]}' "$U/api/plans/z3/items"
expect "REST: stage edit"          '"dur":3'   curl -s -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"dur":3,"after":null}' "$U/api/plans/z3/items/b"
expect "REST: stage view"          '"key":"b"' curl -s "${HOWN[@]}" "$U/api/plans/z3/items/b"
expect "REST: stage: remove the description" '"key":"b"' curl -s -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"note":null}' "$U/api/plans/z3/items/b"
# manual order over REST: add {before} / patch {after_item} is the owner's right; breaking the rule and another lane is 422, a wrong form is 400
rord() { curl -s "${HOWN[@]}" "$U/api/plans/z3/rows" | node -e 'let b="";process.stdin.on("data",(d)=>b+=d).on("end",()=>console.log(JSON.parse(b).rows.filter((r)=>r.track==="A").map((r)=>r.key).join(" ")))'; }
expect "REST: add before"          '"key":"c"' curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"c","track":"A","title":"Before a","dur":1,"before":"a"}' "$U/api/plans/z3/items"
[ "$(rord)" = "c a" ] && ok "REST: add before: the row is in place" || bad "REST: add before — $(rord)"
expect "REST: patch after_item"    '"key":"c"' curl -s -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"after_item":"a"}' "$U/api/plans/z3/items/c"
[ "$(rord)" = "a c" ] && ok "REST: patch after_item: the row is in place" || bad "REST: patch after_item — $(rord)"
expect "REST: order by a non-owner: 403" "403" st -X PATCH "${H[@]}" "${J[@]}" -d '{"before":"a"}' "$U/api/plans/z3/items/c"
expect "REST: order not a string: 400" "400" st -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"after_item":5}' "$U/api/plans/z3/items/c"
expect "REST: order in another lane: 422" "422" st -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"before":"b"}' "$U/api/plans/z3/items/c"
expect "REST: add before its own input: 422" '"code":"invalid","message":"add --before a: d waits for a' curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"d","track":"A","title":"x","dur":1,"waits":["a"],"before":"a"}' "$U/api/plans/z3/items"
expect "REST: before in a structure: 400" "400" st -X PUT "${HOWN[@]}" "${J[@]}" -d '{"structure":{"items":[{"key":"a","track":"A","title":"Stage","dur":1,"before":"c"}]}}' "$U/api/plans/z3/structure"
[ "$(rord)" = "a c" ] && ok "REST: refusals did not touch the order" || bad "REST: after the refusals — $(rord)"
expect "REST: the order's stage: erase" "200" st -X DELETE "${HOWN[@]}" "$U/api/plans/z3/items/c"
# repeats in body arrays are 422, not 500
expect "REST: add a repeated mr: 422"   "422" st "${HOWN[@]}" "${J[@]}" -d '{"key":"d1","track":"A","title":"x","dur":1,"mr":["r!1","r!1"]}' "$U/api/plans/z3/items"
expect "REST: add repeated waits: 422"  "422" st "${HOWN[@]}" "${J[@]}" -d '{"key":"d2","track":"A","title":"x","dur":1,"waits":["a","a"]}' "$U/api/plans/z3/items"
expect "REST: patch repeated waits: 422" "422" st -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"waits":["a","a"]}' "$U/api/plans/z3/items/b"
expect "REST: apply repeated tracks: 422" "422" st -X PUT "${HOWN[@]}" "${J[@]}" -d '{"structure":{"tracks":[{"key":"A","title":"A"},{"key":"A","title":"A"}],"items":[{"key":"a","track":"A","title":"Stage","dur":1}]}}' "$U/api/plans/z3/structure"
expect "REST: apply repeated waits: 422" "422" st -X PUT "${HOWN[@]}" "${J[@]}" -d '{"structure":{"items":[{"key":"a","track":"A","title":"Stage","dur":1},{"key":"q","track":"A","title":"Q","dur":1,"waits":["a","a"]}]}}' "$U/api/plans/z3/structure"
expect "REST: import repeated tracks: 422" "422" st "${HOWN[@]}" "${J[@]}" -d '{"name":"d3","plan":{"title":"x","tracks":[{"key":"T","title":"t"},{"key":"T","title":"t"}],"items":[]}}' "$U/api/plans"
expect "REST: import a repeated mr: 422" "422" st "${HOWN[@]}" "${J[@]}" -d '{"name":"d4","plan":{"title":"x","tracks":[{"key":"T","title":"t"}],"items":[{"key":"a","track":"T","title":"x","dur":1,"mr":["r!1","r!1"]}]}}' "$U/api/plans"
expect "REST: repeats: the service is alive" "200" st "${HOWN[@]}" "$U/api/plans/z3"
expect "REST: stage: erase"        "200" st -X DELETE "${HOWN[@]}" "$U/api/plans/z3/items/b"
expect "REST: track: remove"       "200" st -X DELETE "${HOWN[@]}" "$U/api/plans/z3/tracks/B"
expect "REST: track: remove a missing one: 404" "404" st -X DELETE "${HOWN[@]}" "$U/api/plans/z3/tracks/B"
expect "REST: plan rows"           '"rows":[' curl -s "${HOWN[@]}" "$U/api/plans/z3/rows"
expect "REST: check"               '"errors":[]' curl -s "${HOWN[@]}" "$U/api/plans/z3/check"
expect "REST: rebaseline"          '"items":1' curl -s "${HOWN[@]}" "${J[@]}" -d '{"why":"probe"}' "$U/api/plans/z3/rebaseline"
expect "REST: close without force: 409" "409" st "${HOWN[@]}" "${J[@]}" -d '{"why":"probe"}' "$U/api/plans/z3/close"
expect "REST: close --force"       '"closed":true' curl -s "${HOWN[@]}" "${J[@]}" -d '{"why":"probe","force":true}' "$U/api/plans/z3/close"
expect "REST: write to a closed plan: 409" "409" st "${H[@]}" "${J[@]}" -d '{"text":"x"}' "$U/api/plans/z3/logs"
expect "REST: reopen"              '"closed":false' curl -s "${HOWN[@]}" "${J[@]}" -d '{"why":"probe"}' "$U/api/plans/z3/reopen"
expect "REST: reopen with force: 400" "400" st "${HOWN[@]}" "${J[@]}" -d '{"why":"probe","force":true}' "$U/api/plans/z3/reopen"
# program area: PATCH {area} by the owner; null removes it; in the plan list and in the page's index
expect "REST: area by a non-owner: 403" "403" st -X PATCH "${H[@]}" "${J[@]}" -d '{"area":"Foreign"}' "$U/api/plans/z3"
expect "REST: area"                '"area":"Storage"' curl -s -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"area":" Storage "}' "$U/api/plans/z3"
expect "REST: area in the plan list" '"name":"z3","title":"' curl -s "${HOWN[@]}" "$U/api/plans?all=1"
curl -s "${HOWN[@]}" "$U/api/plans?all=1" | grep -q '"area":"Storage"' && ok "REST: area in /api/plans" || bad "REST: no area in /api/plans"
curl -s "${HOWN[@]}" "$U/api/plans-index" | grep -q '"name":"z3","title":"[^"]*","area":"Storage"' && ok "REST: area in the page's plan index" || bad "REST: no area in the page's index"
expect "REST: area not a string: 400" "400" st -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"area":5}' "$U/api/plans/z3"
expect "REST: area in two lines: 422" "422" st -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"area":"a\nb"}' "$U/api/plans/z3"
expect "REST: area null removes it" '"area":null' curl -s -X PATCH "${HOWN[@]}" "${J[@]}" -d '{"area":null}' "$U/api/plans/z3"
# directories
# directories (for now, until the role model): one's own people row and own days off are for the person; others' and the shared calendar are for admin
HADM=("${HOWN[@]}" -H "x-acting-roles: support_read,admin")
expect "REST: person of someone else, not admin: 403" "403" st -X PUT "${H[@]}" "${J[@]}" -d '{"name":"Ex"}' "$U/api/people/xx"
expect "REST: person by a plan owner, not admin: 403" "403" st -X PUT "${HOWN[@]}" "${J[@]}" -d '{"name":"Ex"}' "$U/api/people/xx"
expect "REST: person renaming another, not admin: 403" "403" st -X PUT "${H[@]}" "${J[@]}" -d '{"name":"Hack"}' "$U/api/people/me"
expect "REST: person oneself: 200" "200" st -X PUT "${H[@]}" "${J[@]}" -d '{"name":"Bob the Second"}' "$U/api/people/bob2"
expect "REST: person admin: 200"   '"key":"xx"' curl -s -X PUT "${HADM[@]}" "${J[@]}" -d '{"name":"Ex","color":"#123456"}' "$U/api/people/xx"
expect "REST: person super_admin is not an admin role: 403" "403" st -X PUT "${H[@]}" -H "x-acting-roles: super_admin" "${J[@]}" -d '{"name":"Ex"}' "$U/api/people/xx"
expect "REST: people"              '"key":"xx"' curl -s "${H[@]}" "$U/api/people"
expect "REST: people: renamed oneself" 'Bob the Second' curl -s "${H[@]}" "$U/api/people"
expect "REST: off day 2026-13-01: 400" "400" st -X PUT "${HADM[@]}" "${J[@]}" -d '{}' "$U/api/off/2026-13-01"
curl -s "${HOWN[@]}" "$U/api/plans/shr" >/dev/null
expect "REST: a shared day off by a plan owner, not admin: 403" "403" st -X PUT "${HOWN[@]}" "${J[@]}" -d '{}' "$U/api/off/2026-12-30"
expect "REST: a shared day off by admin" '"added":1' curl -s -X PUT "${HADM[@]}" "${J[@]}" -d '{"why":"holiday"}' "$U/api/off/2026-12-30"
offs() { curl -s "${HOWN[@]}" "$U/api/plans/shr" | node -e 'let b="";process.stdin.on("data",d=>b+=d).on("end",()=>console.log("daysOff=" + JSON.parse(b).daysOff.join(",")))'; }
expect "REST: off shows in the view at once" '2026-12-30' offs
expect "REST: off of someone else, not oneself: 403" "403" st -X PUT "${H[@]}" "${J[@]}" -d '{}' "$U/api/off/2026-12-29?who=xx"
expect "REST: off for oneself"     '"added":1' curl -s -X PUT "${H[@]}" "${J[@]}" -d '{}' "$U/api/off/2026-12-29?who=bob2"
expect "REST: off list"            '"2026-12-29"' curl -s "${H[@]}" "$U/api/off?who=bob2"
expect "REST: off list without write rights" '"common":[' curl -s "${H[@]}" "$U/api/off"
expect "REST: off remove a shared one, not admin: 403" "403" st -X DELETE "${HOWN[@]}" "$U/api/off/2026-12-30"
expect "REST: off remove"          '"removed":true' curl -s -X DELETE "${HADM[@]}" "$U/api/off/2026-12-30"
offs | grep -q '2026-12-30' && bad "REST: a removed off stayed in the view" || ok "REST: a removed off left the view"
expect "me"                        '"key":"bob2"' curl -s "${H[@]}" "$U/api/me"
expect "REST: logs as a list"      'through the server' curl -s "${H[@]}" "$U/api/logs?plan=shr"
expect "REST: plan is a Gantt view" '"kind":"gantt"' curl -s "${H[@]}" "$U/api/plans/shr"
expect "REST: all"                 '"groups":[' curl -s "${H[@]}" "$U/api/all"
# a set of plans on "All plans" (?plans=a,b): only they; a bad name and > PLANS_MAX are 400; a nonexistent and
# an invisible one is dropped silently, the answer with it and without it is the same (it does not tell "missing" from "not visible")
grp() { curl -s "$@" | node -e 'let b="";process.stdin.on("data",d=>b+=d).on("end",()=>{const v=JSON.parse(b);const g=v.groups.map(x=>x.key);
  console.log(`groups=${[...g].sort().join(",")} title=${v.title} subset=${(v.subset??[]).join(",")}`)})'; }
expect "REST: all?plans: only the set" 'groups=r1 title=Selected plans subset=r1' grp "${HOWN[@]}" "$U/api/all?plans=r1"
expect "REST: all?plans: two plans" 'groups=r1,shr ' grp "${HOWN[@]}" "$U/api/all?plans=r1,shr"
expect "REST: all without plans: all, no subset" 'title=All plans subset=' grp "${HOWN[@]}" "$U/api/all"
expect "REST: all?plans: no such plan → empty, 200" 'groups= title=Selected plans' grp "${HOWN[@]}" "$U/api/all?plans=nope"
expect "REST: all?plans bad name: 400" "400" st "${HOWN[@]}" "$U/api/all?plans=..%2Fx"
expect "REST: all?plans more than 50: 400" "400" st "${HOWN[@]}" "$U/api/all?plans=$(seq -s, -f 'p%g' 1 51)"
[ "$(curl -s "${H[@]}" "$U/api/all?plans=shr,nope")" = "$(curl -s "${H[@]}" "$U/api/all?plans=shr")" ] \
  && ok "REST: all?plans: a nonexistent one does not change the answer" || bad "REST: all?plans: the answer with a nonexistent plan differs"
# the cross-plan parts of the screens, out of the views (plan-view-light): their own endpoints, same rights and the same ETag/304
expect "REST: plans-index: the list of plans with counters" '"name":"r1"' curl -s "${HOWN[@]}" "$U/api/plans-index"
expect "REST: load-all: an object" '"bob":{' curl -s "${HOWN[@]}" "$U/api/load-all"
expect "REST: load-all?plans: a set" '{}' curl -s "${HOWN[@]}" "$U/api/load-all?plans=r1"
expect "REST: load-all?plans bad name: 400" "400" st "${HOWN[@]}" "$U/api/load-all?plans=..%2Fx"
curl -s "${HOWN[@]}" "$U/api/plans/shr" | grep -q '"people":\|"plans":\|"loadAll":' && bad "REST: the plan view carries people, plans or loadAll" || ok "REST: the plan view has no people, plans or loadAll"
expect "REST: done"                '"kind":"done"' curl -s "${H[@]}" "$U/api/done?since=2020-01-01"
expect "REST: done since not a date: 400" "400" st "${H[@]}" "$U/api/done?since=2020-99-01"
# task report (task-report-dashboard): the same view over REST, parameters by the same whitelist
expect "REST: task report"         '"kind":"task-report"' curl -s "${H[@]}" "$U/api/task-report"
expect "REST: task report: the area filter" '"area":"Release"' curl -s "${H[@]}" "$U/api/task-report?area=Release"
expect "REST: task report: unknown area is empty" '"rows":[]' curl -s "${H[@]}" "$U/api/task-report?area=Nope"
expect "REST: task report: a bad date is 400" "400" st "${H[@]}" "$U/api/task-report?from=2026-99-01"
expect "REST: task report: an unknown parameter is 400" "400" st "${H[@]}" "$U/api/task-report?junk=1"
expect "REST: task report: from > to is 422" "422" st "${H[@]}" "$U/api/task-report?from=2026-12-21&to=2026-12-20"
expect "REST: task report: a period over a year is 422" "422" st "${H[@]}" "$U/api/task-report?from=2020-01-01&to=2026-01-01"
expect "REST: task report: the two indicators" '"status":' curl -s "${H[@]}" "$U/api/task-report?area=Check"
expect "REST: task report: the forecast indicator" '"forecastIndicator":' curl -s "${H[@]}" "$U/api/task-report?area=Check"
expect "REST: task report: the summary" '"noForecast":' curl -s "${H[@]}" "$U/api/task-report?area=Check"
# feed: events and log entries by write time, strict filters (unknown is 400), pages by the cursor next → before
curl -s "${H[@]}" "${J[@]}" -H 'x-plan-agent: robo' -d '{"text":"agent log entry of bob2"}' "$U/api/plans/shr/logs" >/dev/null
expect "REST: feed"                '"kind":"feed"'     curl -s "${H[@]}" "$U/api/feed"
expect "REST: feed: a plan's log entry" 'through the server' curl -s "${H[@]}" "$U/api/feed?ev=log&plan=shr"
expect "REST: feed: author is an account" '"actor":{"key":"bob2","name":"Bob the Second","kind":"human","owner_key":null},"via":"ui"' curl -s "${H[@]}" "$U/api/feed?actor=bob2&ev=log"
expect "REST: feed: an account's agent with an owner" '"actor":{"key":"bob2.robo","name":"robo","kind":"agent","owner_key":"bob2"}' curl -s "${H[@]}" "$U/api/feed?actor=bob2"
curl -s "${H[@]}" "$U/api/feed?actor=bob2.robo" | grep -q 'through the server' && bad "feed: the agent filter took a person's write" || ok "feed: the agent filter gives only its writes"
curl -s "${H[@]}" "$U/api/feed?via=human" | grep -q 'agent log entry of bob2' && bad "feed: via=human took an agent's write" || ok "feed: via=human has no agents"
expect "REST: feed via=agent"      'agent log entry of bob2' curl -s "${H[@]}" "$U/api/feed?via=agent"
for q in via=robot ev=hack kind=hack kind= before=x limit=0 limit=501 since=2026-13-01 x=1 "plan=..%2Fx"; do expect "REST: feed ?$q: 400" "400" st "${H[@]}" "$U/api/feed?$q"; done
expect "REST: feed no person: 404" "404" st "${H[@]}" "$U/api/feed?actor=nobody"
expect "REST: feed no plan: 404"   "404" st "${H[@]}" "$U/api/feed?plan=nope"
feed1="$(curl -s "${H[@]}" "$U/api/feed?limit=1")"
next="$(node -e "console.log(JSON.parse(process.argv[1]).next ?? '')" "$feed1")"
feed2="$(curl -s "${H[@]}" "$U/api/feed?limit=1&before=$next")"
node -e "const a=JSON.parse(process.argv[1]),b=JSON.parse(process.argv[2]);process.exit(a.rows.length===1&&b.rows.length===1&&a.rows[0].t+a.rows[0].text!==b.rows[0].t+b.rows[0].text&&b.rows[0].t<=a.rows[0].t&&b.before===process.argv[3]?0:1)" "$feed1" "$feed2" "$next" \
    && ok "feed: the next page by the cursor is older and different" || bad "feed: pages — $feed1 / $feed2"
# view cache: a write through the service and a CLI write to the same file show on the next poll; a view is not shared between accounts
curl -s "${H[@]}" "$U/api/done?since=2020-01-01" >/dev/null
curl -s "${H[@]}" "${J[@]}" -d '{"text":"service write after the cache"}' "$U/api/plans/shr/logs" >/dev/null
expect "cache: a service write is visible" 'service write after the cache' curl -s "${H[@]}" "$U/api/done?since=2020-01-01"
"$P" log "external CLI write" --plan shr --unplanned --why "$UW" >/dev/null
expect "cache: a CLI write to the file is visible" 'external CLI write' curl -s "${H[@]}" "$U/api/done?since=2020-01-01"
# ui is a shell without data; links under the prefix; polling uses the new REST paths
expect "ui: a shell without data"  'tool-token-request' curl -s -H @"$KH" -H "x-tools-base: /api/tools/plan" "$U/ui/p/shr"
curl -s -H @"$KH" "$U/ui/p/shr" | grep -q '"items"' && bad "ui: data in the shell" || ok "ui: no data in the shell"
expect "ui: the base comes from the page address, not the gateway header" 'new URL("../", location.href)' curl -s -H @"$KH" -H "x-tools-base: /tools/plan" "$U/ui/"
expect "ui: plan polling is /api/plans/<p>" '"/api/plans/shr"' curl -s -H @"$KH" "$U/ui/p/shr"
expect "ui: polling /all"          '"/api/all"' curl -s -H @"$KH" "$U/ui/all"
expect "ui: polling the set /all?plans" '"/api/all?plans=r1%2Cshr"' curl -s -H @"$KH" "$U/ui/all?plans=r1,shr"
expect "ui: polling the area /all?area" '"/api/all?area=Release"' curl -s -H @"$KH" "$U/ui/all?area=Release"
expect "ui: polling the area and the set" '"/api/all?plans=r1%2Cshr&area=Release"' curl -s -H @"$KH" "$U/ui/all?area=Release&plans=r1,shr"
expect "ui: polling /task-report with the state" '"/api/task-report?from=2026-12-14&to=2026-12-20&area=Release"' curl -s -H @"$KH" "$U/ui/task-report?from=2026-12-14&to=2026-12-20&area=Release"
expect "ui: /task-report without parameters" 'viewUrl = "/api/task-report"' curl -s -H @"$KH" "$U/ui/task-report"
expect "ui: /task-report drops a malformed filter" 'viewUrl = "/api/task-report"' curl -s -H @"$KH" "$U/ui/task-report?from=bad&to=2026-12-20&area=a%0Ab"
expect "ui: /task-report drops a period over 366 days" 'viewUrl = "/api/task-report"' curl -s -H @"$KH" "$U/ui/task-report?from=2000-01-01&to=2026-01-01"
expect "ui: the task report route is in the page table" 'title: "Task report", live:' curl -s -H @"$KH" "$U/ui/"
expect "ui: a bad /all?plans is 422, like a bad plan name" "422" st -H @"$KH" "$U/ui/all?plans=..%2Fx"
expect "ui: polling /done with since" '"/api/done?since=2026-01-05"' curl -s -H @"$KH" "$U/ui/done?since=2026-01-05"
expect "ui: /done without since: the server counts the period start" '"/api/done"' curl -s -H @"$KH" "$U/ui/done?since=2026-02-31"
expect "ui: the route table is in the page (soft navigation)" 'function shellRoute(' curl -s -H @"$KH" "$U/ui/"
expect "ui: the Hanging tab"       '"/api/hanging"' curl -s -H @"$KH" "$U/ui/hanging"
expect "ui: the first page is For me" '"/api/for-me"' curl -s -H @"$KH" "$U/ui/"
expect "ui: /ui without a slash is For me too" '"/api/for-me"' curl -s -H @"$KH" "$U/ui"
expect "ui: feed polling: filters from the address, bad ones dropped" '"/api/feed?plan=shr&actor=bob2&via=agent"' curl -s -H @"$KH" "$U/ui/feed?plan=shr&who=bob2&via=agent&ev=hack&junk=1&before=x&kind=hack"
expect "ui: feed without filters"  '"/api/feed"' curl -s -H @"$KH" "$U/ui/feed"
expect "ui: feed polling: kind"    '"/api/feed?kind=park"' curl -s -H @"$KH" "$U/ui/feed?kind=park"
expect "ui: name ../ is 422"       "422" st -H @"$KH" "$U/ui/p/..%2Fx"
expect "ui: polling /boards"       '"/api/boards"' curl -s -H @"$KH" "$U/ui/boards"
expect "ui: polling a board with filters" '"/api/boards/view?board=dept%2Fsprint&q=a+b&overdue=1"' curl -s -H @"$KH" "$U/ui/b/dept/sprint?q=a%20b&overdue=1&assignee=%3Cx%3E&junk=1"
for b in "dept/..%2Fx" "dept/../x" "Dept/sprint" "dept//sprint" "a/b/c/d/e/f/g/h/i"; do expect "ui: board address $b is 422" "422" st --path-as-is -H @"$KH" "$U/ui/b/$b"; done
# /ui/vendor of the shared service is under the same key as /ui/*; only names from the whitelist
expect "ui: /ui/vendor without a key: 401" "401" st "$U/ui/vendor/purify-3.4.17.min.js"
expect "ui: /ui/vendor with a key: 200" "200" st -H @"$KH" "$U/ui/vendor/purify-3.4.17.min.js"
for v in "../core.mjs" "%2e%2e/core.mjs" "..%2fshared.mjs" "nope.js" "vendor/README.md"; do expect "ui: /ui/vendor/$v: 404" "404" st --path-as-is -H @"$KH" "$U/ui/vendor/$v"; done
expect "ui: the shell's libraries are relative to the page" '"../../ui/vendor/purify-3.4.17.min.js"' curl -s -H @"$KH" -H "x-tools-base: /tools/plan" "$U/ui/p/shr"
# the shell in the browser: an iframe under a gateway stub, the token by postMessage from the parent (like a tab of the host app)
if [ "$have_browser" = 1 ]; then
    gport=$(freeport); GATE_PORT="$gport" GATE_UPSTREAM="$port" PLAN_SERVICE_KEY="$KEY" GATE_USER="$A1" node "$here/lib/gate.mjs" >/dev/null 2>&1 & gpid=$!
    ready "$gport" "$gpid" "gateway stub (gate.mjs)"
    browser "http://127.0.0.1:$gport" shell / /all /done /feed /p/shr /pilots
    # the aiplan-host bridge: the shell address follows navigation inside, the shell's "back", echo, a foreign source, "⧉ link" is the shell address;
    # navigation inside is soft (the same document, the screen does not go blank), a plan change goes to r1
    browser "http://127.0.0.1:$gport" sync shr k r1
    # "Boards" in the shell: the board of the CLI checks above (K-3 in backlog, K-2 in doing), a move and the card panel through the gateway
    browser "http://127.0.0.1:$gport" boardsshell /b/dept/sprint
    kill "$gpid" 2>/dev/null; wait "$gpid" 2>/dev/null
fi
# questions through REST: anyone who sees the plan may ask; the addressee or the owner may answer (otherwise 403); the asker may also drop;
# redirect; the body form is a whitelist (extra is 400), the meaning is 422, a repeated answer is 409; a list and one question
QJ='{"text":"REST question: a window on Saturday or Sunday? I recommend Saturday, waiting costs a day","items":["k"],"options":["yes","no"]}'
expect "REST: ask gives an id"       '"id":"shr/Q-1"'      curl -s "${H[@]}" "${J[@]}" -d "$QJ" "$U/api/plans/shr/questions"
expect "REST: ask with an extra field: 400" "400"          st "${H[@]}" "${J[@]}" -d '{"text":"x","junk":1}' "$U/api/plans/shr/questions"
expect "REST: ask with no stage: 404" "404"                st "${H[@]}" "${J[@]}" -d '{"text":"x","items":["zz"]}' "$U/api/plans/shr/questions"
expect "REST: answer not by the addressee: 403" "403"      st "${H[@]}" "${J[@]}" -d '{"option":1}' "$U/api/plans/shr/questions/Q-1/answer"
expect "REST: 403 text"              "answering the question" curl -s "${H[@]}" "${J[@]}" -d '{"option":1}' "$U/api/plans/shr/questions/Q-1/answer"
expect "REST: an option outside the list: 422" "422"       st "${HOWN[@]}" "${J[@]}" -d '{"option":5}' "$U/api/plans/shr/questions/Q-1/answer"
expect "REST: the owner's answer"    '"state":"answered"'  curl -s "${HOWN[@]}" "${J[@]}" -d '{"option":1}' "$U/api/plans/shr/questions/Q-1/answer"
expect "REST: question: the answer"  '"answer":{"text":"yes","option":1' curl -s "${H[@]}" "$U/api/plans/shr/questions/Q-1"
expect "REST: the answer's author is the account, via ui" "'101/ui'" "$P" sql --plan shr "select actor_user_id || '/' || via a from question_events order by id desc limit 1"
# change an answer (a new record, the previous one visible) and reopen: rights are the same as for an answer (change) and a drop (reopen); prev is which
# answer is being changed (changed: 409); an answer to a dropped one is 409 with a hint; an extra field is 400
H3=(-H @"$KH" -H "x-acting-user-id: 103" -H "x-acting-user-email: c3@x.ru")
expect "REST: change an answer not by the addressee: 403" "403" st "${H[@]}" "${J[@]}" -d '{"text":"more"}' "$U/api/plans/shr/questions/Q-1/answer"
expect "REST: change an answer, wrong prev: 409" "409"     st "${HOWN[@]}" "${J[@]}" -d '{"text":"more","prev":"none"}' "$U/api/plans/shr/questions/Q-1/answer"
expect "REST: the same answer: 422"  "422"                 st "${HOWN[@]}" "${J[@]}" -d '{"option":1}' "$U/api/plans/shr/questions/Q-1/answer"
qa1="$("$P" sql --plan shr "select uid from question_events where ev = 'answer' order by id desc limit 1" | grep -oE '[0-9a-f]{8}-[0-9a-f-]{27}' | head -1)"
expect "REST: change an answer by the owner (prev is the current one)" '"changed":true' curl -s "${HOWN[@]}" "${J[@]}" -d "{\"text\":\"no, differently after all\",\"prev\":\"$qa1\"}" "$U/api/plans/shr/questions/Q-1/answer"
expect "REST: question: the previous answer in past" '"past":[{"kind":"answer","at":' curl -s "${H[@]}" "$U/api/plans/shr/questions/Q-1"
expect "REST: question: the current answer is the last" '"answer":{"text":"no, differently after all"' curl -s "${H[@]}" "$U/api/plans/shr/questions/Q-1"
expect "REST: reopen with an extra field: 400" "400"      st "${H[@]}" "${J[@]}" -d '{"why":"x","junk":1}' "$U/api/plans/shr/questions/Q-1/reopen"
expect "REST: reopen without a reason: 400" "400"         st "${H[@]}" "${J[@]}" -d '{}' "$U/api/plans/shr/questions/Q-1/reopen"
expect "REST: reopen by a stranger: 403" "403"             st "${H3[@]}" "${J[@]}" -d '{"why":"not my question"}' "$U/api/plans/shr/questions/Q-1/reopen"
expect "REST: reopen: 403 text"      "reopening the question" curl -s "${H3[@]}" "${J[@]}" -d '{"why":"not my question"}' "$U/api/plans/shr/questions/Q-1/reopen"
expect "REST: the asker reopens their own" '"was":"answered"' curl -s "${H[@]}" "${J[@]}" -d '{"why":"the answer did not fit: needs discussion"}' "$U/api/plans/shr/questions/Q-1/reopen"
expect "REST: reopen of an open one: 409" "409"           st "${H[@]}" "${J[@]}" -d '{"why":"once more"}' "$U/api/plans/shr/questions/Q-1/reopen"
expect "REST: the stage waits again: Hanging" '"questions":["shr/Q-1"]' curl -s "${H[@]}" "$U/api/hanging"
expect "REST: answer after reopen"   '"state":"answered"'  curl -s "${HOWN[@]}" "${J[@]}" -d '{"option":2}' "$U/api/plans/shr/questions/Q-1/answer"
expect "REST: the asker asks"        '"id":"shr/Q-2"'      curl -s "${H[@]}" "${J[@]}" -d '{"text":"second REST question: the asker drops it, there will be no answer"}' "$U/api/plans/shr/questions"
expect "REST: drop without a reason: 400" "400"            st "${H[@]}" "${J[@]}" -d '{}' "$U/api/plans/shr/questions/Q-2/drop"
expect "REST: the asker drops their own" '"state":"dropped"' curl -s "${H[@]}" "${J[@]}" -d '{"why":"figured it out myself"}' "$U/api/plans/shr/questions/Q-2/drop"
expect "REST: answer to a dropped one: 409, reopen first" "reopen it first" curl -s "${HOWN[@]}" "${J[@]}" -d '{"text":"too late"}' "$U/api/plans/shr/questions/Q-2/answer"
expect "REST: a question to an addressee" '"to":"bob2"'    curl -s "${HOWN[@]}" "${J[@]}" -d '{"text":"third REST question, to Bob: take stage k or not, I recommend taking it","to":"bob2"}' "$U/api/plans/shr/questions"
expect "REST: the addressee redirects to the owner" '"from":"bob2"' curl -s "${H[@]}" "${J[@]}" -d '{"to":"owner","why":"the owner decides"}' "$U/api/plans/shr/questions/Q-3/redirect"
expect "REST: after the redirect the former addressee: 403" "403" st "${H[@]}" "${J[@]}" -d '{"text":"me"}' "$U/api/plans/shr/questions/Q-3/answer"
expect "REST: redirect history"      '"routes":[{"at":'   curl -s "${H[@]}" "$U/api/plans/shr/questions/Q-3"
expect "REST: question list"         '"kind":"questions"'  curl -s "${H[@]}" "$U/api/questions?state=all"
expect "REST: list ?state=zz: 400"   "400"                 st "${H[@]}" "$U/api/questions?state=zz"
expect "REST: list ?x=1: 400"        "400"                 st "${H[@]}" "$U/api/questions?x=1"
expect "REST: no question: 404"      "404"                 st "${H[@]}" "$U/api/plans/shr/questions/Q-99"
expect "REST: Hanging has the stage's question" '"questions":["shr/Q-3"]' curl -s "${H[@]}" "$U/api/hanging"
expect "ui: the Questions window polls" '"/api/questions?state=all"' curl -s -H @"$KH" "$U/ui/questions"
expect "ui: tab ?state=done polls all states" '"/api/questions?state=all"' curl -s -H @"$KH" "$U/ui/questions?state=done"
# "For me" in the shell (the first page /ui/): the gateway's account A1 owns plan mez — its question to the plan owner (= to A1) waits for A1's decision,
# its question to bob2 is "mine without an answer", its stage in progress is "my stage"; harmful markup in the question and the stage title stays text.
# The plan is closed with --force after the check: closed plans are out of the open views of the checks below
curl -s "${HOWN[@]}" "${J[@]}" -d '{"name":"mez","title":"For me <b>plan</b>"}' "$U/api/plans" >/dev/null
curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"T","title":"Track"}' "$U/api/plans/mez/tracks" >/dev/null
curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"h1","track":"T","title":"<img src=x onerror=window.__xss=3> my stage","dur":2,"who":"me"}' "$U/api/plans/mez/items" >/dev/null
curl -s "${HOWN[@]}" "${J[@]}" -d '{"ev":"start"}' "$U/api/plans/mez/items/h1/events" >/dev/null
meq1="$(curl -s "${HOWN[@]}" "${J[@]}" -d '{"text":"<img src=x onerror=window.__xss=4> for me: yes or no?","options":["yes","no"]}' "$U/api/plans/mez/questions" | grep -o '"id":"mez/Q-[0-9]*"' | cut -d'"' -f4)"
meq2="$(curl -s "${HOWN[@]}" "${J[@]}" -d '{"text":"a question of mine to bob2, still without an answer","to":"bob2"}' "$U/api/plans/mez/questions" | grep -o '"id":"mez/Q-[0-9]*"' | cut -d'"' -f4)"
curl -s "${HOWN[@]}" "$U/api/for-me" | node -e 'let b="";process.stdin.on("data",(d)=>b+=d).on("end",()=>{const v=JSON.parse(b),[q1,q2]=process.argv.slice(1);
    process.exit(v.me==="me"&&v.questions.some((r)=>r.id===q1)&&v.asked.some((r)=>r.id===q2)&&!v.asked.some((r)=>r.id===q1)&&v.stages.some((r)=>r.plan==="mez"&&r.key==="h1"&&r.kind==="progress")?0:1)})' "$meq1" "$meq2" \
    && ok "REST: For me — a question to me, my question to bob2, my stage in progress" || bad "REST: For me — $(curl -s "${HOWN[@]}" "$U/api/for-me" | head -c 600)"
curl -s "${H[@]}" "$U/api/for-me" | grep -q "\"$meq1\"" && bad "REST: For me of bob2 has A1's question" || ok "REST: For me of bob2 has no question addressed to A1"
if [ "$have_browser" = 1 ]; then
    gport=$(freeport); GATE_PORT="$gport" GATE_UPSTREAM="$port" PLAN_SERVICE_KEY="$KEY" GATE_USER="$A1" node "$here/lib/gate.mjs" >/dev/null 2>&1 & gpid=$!
    ready "$gport" "$gpid" "gateway stub (For me)" && browser "http://127.0.0.1:$gport" me / "$meq1" "$meq2" mez/h1 shell
    kill "$gpid" 2>/dev/null; wait "$gpid" 2>/dev/null
    expect "For me: the answer from the first page is A1's, via ui" "'101/ui/1'" "$P" sql --plan mez "select actor_user_id || '/' || via || '/' || option a from question_events where ev = 'answer'"
fi
curl -s "${HOWN[@]}" "${J[@]}" -d '{"why":"the For me check is over","force":true}' "$U/api/plans/mez/close" >/dev/null
# the Questions window in the shell: an answer from the window goes with a Bearer through the gateway, the author is the gateway's account (A1 owns shr), via ui; in another
# person's plan (Bob is the owner and the addressee) there are no write buttons
curl -s "${HOWN[@]}" "${J[@]}" -d '{"text":"a question for the **shell** window: Saturday or Sunday, I recommend Saturday","items":["k"],"options":["Saturday","Sunday"]}' "$U/api/plans/shr/questions" >/dev/null
curl -s "${HOWN[@]}" "${J[@]}" -d '{"text":"a question for one own answer from the shell window: as text"}' "$U/api/plans/shr/questions" >/dev/null
curl -s "${H[@]}" "${J[@]}" -d '{"name":"qother","title":"Bob'"'"'s plan"}' "$U/api/plans" >/dev/null
curl -s "${H[@]}" "${J[@]}" -d '{"text":"a question in Bob'"'"'s plan, to him: the gateway owner may not answer"}' "$U/api/plans/qother/questions" >/dev/null
# the stage panel in the shell's Questions window: stage m is the target of a link from k's description; k's description has a link to m and something harmful (it will not run)
curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"m","track":"T","title":"stage m for the window panel","dur":1}' "$U/api/plans/shr/items" >/dev/null
curl -s "${HOWN[@]}" "${J[@]}" -X PATCH -d '{"note":"Description of stage k for the window panel («Questions»): **done when** the panel shows this text; next to it is stage shr/m; harmful <img src=x onerror=window.__xss=1> must not run"}' "$U/api/plans/shr/items/k" >/dev/null
if [ "$have_browser" = 1 ]; then
    gport=$(freeport); GATE_PORT="$gport" GATE_UPSTREAM="$port" PLAN_SERVICE_KEY="$KEY" GATE_USER="$A1" node "$here/lib/gate.mjs" >/dev/null 2>&1 & gpid=$!
    ready "$gport" "$gpid" "gateway stub (questions)" && browser "http://127.0.0.1:$gport" questions /questions shr/Q-4 shr/Q-5 qother/Q-1 shell dropped=shr/Q-2
    kill "$gpid" 2>/dev/null; wait "$gpid" 2>/dev/null
    expect "shell window: the answer's author is the gateway's account, via ui" "'101/ui'" "$P" sql --plan shr "select actor_user_id || '/' || via a from question_events where question_uid = (select uid from questions where plan = 'shr' and n = 4)"
fi
# /api/plans/<p>/sync: journal records newer than after, cursor is the new maxima over three journals
sync0="$(curl -s "${H[@]}" "$U/api/plans/shr/sync?after=%7B%22e%22%3A0%2C%22l%22%3A0%2C%22c%22%3A0%7D")"
case "$sync0" in *'"logs":['*'"text":"through the server"'*) ok "sync: a log written through the server is visible with after=0";; *) bad "sync: no log in $sync0";; esac
cursor="$(node -e "console.log(JSON.stringify(JSON.parse(process.argv[1]).cursor))" "$sync0")"
sync1="$(curl -s "${H[@]}" "$U/api/plans/shr/sync?after=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$cursor")")"
case "$sync1" in *'"logs":[]'*) ok "sync: with the cursor there are no more logs";; *) bad "sync: with the cursor there are logs again — $sync1";; esac
expect "sync: broken after: 400"   "400" st "${H[@]}" "$U/api/plans/shr/sync?after=%7Bx"
expect "sync: after not a number: 400" "400" st "${H[@]}" "$U/api/plans/shr/sync?after=%7B%22e%22%3A%22x%22%7D"
expect "export"                    '"logs":[' curl -s "${H[@]}" "$U/api/plans/shr/export"
expect "export --structure"        '"items":[' curl -s "${H[@]}" "$U/api/plans/shr/export?structure=1"

# someone else's private plan: every route is 404 without a name/title/journal, it is not in lists
env PLAN_ACTOR="$A1" "$P" init priv1 "Secret program of the owner" --db "$PLAN_DB" >/dev/null
dbx "$PLAN_DB" "update plans set visibility = 'private' where name = 'priv1'"
PLAN_ACTOR="$A1" "$P" track T "Track" --plan priv1 >/dev/null; PLAN_ACTOR="$A1" "$P" add k T "stage" 1 --plan priv1 >/dev/null
expect "cache: the owner sees their private plan" '"name":"priv1"' curl -s "${HOWN[@]}" "$U/api/plans?all=1"
curl -s "${H[@]}" "$U/api/plans?all=1" | grep -q 'priv1' && bad "cache/visibility: someone else's private plan in the list" || ok "cache/visibility: no one else's private plan in the list"
for r in "" /export /build /rows /check /items/k "/sync?after=%7B%7D"; do
    expect "GET$r of someone else's private plan: 404" "404" st "${H[@]}" "$U/api/plans/priv1$r"
done
expect "an event into someone else's private plan: 404" "404" st "${H[@]}" "${J[@]}" -d '{"ev":"start"}' "$U/api/plans/priv1/items/k/events"
expect "a log into someone else's private plan: 404" "404" st "${H[@]}" "${J[@]}" -d '{"text":"x"}' "$U/api/plans/priv1/logs"
expect "a patch of someone else's private plan: 404" "404" st -X PATCH "${H[@]}" "${J[@]}" -d '{"title":"x"}' "$U/api/plans/priv1"
expect "apply into someone else's private plan: 404" "404" st -X PUT "${H[@]}" "${J[@]}" -d '{"structure":{"items":[]}}' "$U/api/plans/priv1/structure?dry=1"
expect "close of someone else's private plan: 404" "404" st "${H[@]}" "${J[@]}" -d '{"why":"x","force":true}' "$U/api/plans/priv1/close"
curl -s "${H[@]}" "$U/api/plans/priv1" | grep -q "Secret" && bad "the 404 of someone else's private plan carries the title" || ok "the 404 of someone else's private plan has no title"
curl -s "${H[@]}" "$U/api/done?since=2020-01-01" | grep -q "priv1" && bad "done: someone else's private plan leaked" || ok "done: no one else's private plan"
curl -s "${H[@]}" "$U/api/task-report" | grep -q '"plan":"priv1"' && bad "task report: someone else's private plan leaked" || ok "task report: no one else's private plan"
expect "task report: one's own private plan is visible" '"plan":"priv1"' curl -s "${HOWN[@]}" "$U/api/task-report"
PLAN_ACTOR="$A1" "$P" log "secret log entry" --plan priv1 --unplanned --why "$UW" >/dev/null
curl -s "${H[@]}" "$U/api/feed?limit=500" | grep -q "secret log entry" && bad "feed: someone else's private plan leaked" || ok "feed: no one else's private plan"
expect "feed: ?plan= of someone else's private plan: 404" "404" st "${H[@]}" "$U/api/feed?plan=priv1"
expect "feed: one's own private plan is visible" "secret log entry" curl -s "${HOWN[@]}" "$U/api/feed?plan=priv1"
# parking someone else's private plan is not in the feed; one's own is visible; a park write resets the view cache (the same URL before and after)
curl -s "${HOWN[@]}" "$U/api/feed?kind=park" | grep -q "secretly parked" && bad "feed: park before the write" || ok "feed: before park there is no line"
PLAN_ACTOR="$A1" "$P" park priv1 --why "secretly parked" >/dev/null
expect "feed: one's own private park is visible (cache reset)" "secretly parked" curl -s "${HOWN[@]}" "$U/api/feed?kind=park"
curl -s "${H[@]}" "$U/api/feed?limit=500" | grep -q "secretly parked" && bad "feed: a park of someone else's private plan leaked" || ok "feed: no park of someone else's private plan"
curl -s "${H[@]}" "$U/api/feed?kind=park&limit=500" | grep -q "priv1" && bad "feed ?kind=park: someone else's private plan leaked" || ok "feed ?kind=park: no one else's private plan"
PLAN_ACTOR="$A1" "$P" unpark priv1 >/dev/null

# /ui does not go to the base: someone else's private plan and a nonexistent plan give the same shell (the plan name in the URL is what the
# client asked for itself, not a secret; compare after replacing the name and the CSP nonce: the markup has no secrets and no sign of existence)
raw_priv="$(curl -s -w '%{http_code}' -H @"$KH" -H 'x-tools-base: /x' "$U/ui/p/priv1")"
raw_none="$(curl -s -w '%{http_code}' -H @"$KH" -H 'x-tools-base: /x' "$U/ui/p/nonexistent-plan-zzz")"
[ "$(echo "$raw_priv" | sed 's/priv1/_N_/g; s/nonce="[^"]*"/nonce/g')" = "$(echo "$raw_none" | sed 's/nonexistent-plan-zzz/_N_/g; s/nonce="[^"]*"/nonce/g')" ] && case "$raw_priv" in *200) true;; *) false;; esac \
    && ok "ui: someone else's private plan and a nonexistent plan give the same shell (200)" || bad "ui: the shells differ: existence/name leaks"
echo "$raw_priv" | grep -qi "secret" && bad "ui: the private plan's title leaked into the shell" || ok "ui: no private plan title in the shell"

# stored XSS: a plan title with markup does not run in the <title> of the build page (not a shell, embeds v directly)
env PLAN_ACTOR="$A1" "$P" init evilx "</title><script>alert(1)</script>" --db "$PLAN_DB" >/dev/null
xssbody="$(curl -s "${HOWN[@]}" "$U/api/plans/evilx/build")"
echo "$xssbody" | grep -q 'renderGantt' && ok "build: the plan page" || bad "build: no page — $xssbody"
echo "$xssbody" | grep -q '</title><script>alert(1)</script>' && bad "build: the plan title is not escaped in <title>" || ok "build: the plan title is escaped in <title>"
# CSP of the shared service: the shell and build (the view from the cache is the second request; the nonce is new anyway); JSON is default-src 'none'
csp_check "shared: shell" -H @"$KH" "$U/ui/p/shr"; csp_check "shared: For me" -H @"$KH" "$U/ui/"; csp_check "shared: build (view cache)" "${HOWN[@]}" "$U/api/plans/evilx/build"
curl -s -D - -o /dev/null "${HOWN[@]}" "$U/api/plans/evilx" | grep -qi "^content-security-policy: default-src 'none'; frame-ancestors 'none'" && ok "shared: JSON has CSP default-src 'none'" || bad "shared: JSON without CSP"

kill "$spid" 2>/dev/null; wait "$spid" 2>/dev/null

# ── two storage places: the local base ($PLAN_DB) and the shared service on a separate base srv, routing by plan ──
SKEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
SKH="$T/skey.h"; (umask 077; printf 'x-service-key: %s\n' "$SKEY" > "$SKH")
SRV_DB="$(newdb srv)" # the shared service's base is its own (a PG base from the template); edits bypassing the CLI go through dbx
sport=$(freeport); PLAN_DB="$SRV_DB" PLAN_SERVICE_KEY="$SKEY" "$P" serve --shared --port "$sport" >/dev/null 2>"$T/srv2.err" & spid=$!
ready "$sport" "$spid" "shared service (srv)"
SURL="http://127.0.0.1:$sport"
r1() { PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
r2() { PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A2" "$P" "$@"; }
srvsql() { PLAN_DB="$SRV_DB" "$P" sql "$@"; }
# exit code and output in one command: rcof <expected code> <name> <command…>
# environment for a wrapper function: e1 VAR=value <command…>
e1() { local v="$1"; shift; ( export "$v"; "$@" ); }
rcof() { local want="$1" name="$2"; shift 2; local out rc; out="$("$@" 2>&1)"; rc=$?; [ "$rc" = "$want" ] && ok "$name" || bad "$name — code $rc (expected $want): $out"; }
expect "init --shared"             "[server]"            r1 init srv "Server-side" --shared
expect "init with ~: refused"      "only for drafts"     "$P" init a~b "Tilde"
expect "init --shared with ~: refused" "only for drafts" r1 init a~b "Tilde" --shared
"$P" export --plan ex > "$T/ex-tilde.json"
expect "import with ~: refused"    "only for drafts"     "$P" import "$T/ex-tilde.json" --plan a~b
expect "init --shared of a taken name: the server refuses" "already exists" r1 init srv "Duplicate" --shared
r1 track T "Track" --plan srv >/dev/null
expect "a write to a server plan goes there" "recorded [server]" r1 log "x" --plan srv --unplanned --why "$UW"
expect "a write to a local plan stays local" "recorded [local]" r1 log "y" --plan ex --unplanned --why "$UW"
expect "plans: both places"        "[server]"            r1 plans
# the plan base is only Postgres: a file path is refused with a hint; without PLAN_DB there is no local place, only the server
rcof 2 "PLAN_DB as a file: refused, code 2" env PLAN_DB="$T/plan.db" "$P" ls
expect "PLAN_DB as a file: hint PLAN_DB=postgres://" "PLAN_DB=postgres://" env PLAN_DB="$T/plan.db" "$P" ls
expect "--db as a file: the same refusal" "Postgres only" "$P" --db "$T/x.db" plans
# an empty PLAN_DB in the environment is "no local base", not a refusal (a project clears a stale one this way); an empty --db is a mistake
env PLAN_DB= PLAN_URL= "$P" plans 2>&1 | grep -q -- '--db postgres://' && bad "an empty PLAN_DB: refused like an empty --db" || ok "an empty PLAN_DB: no local base, no refusal"
expect "an empty --db: refused" "--db postgres://user@host:5432/plan" "$P" --db "" plans
# PLAN_CMD: the command's name in what the CLI prints (a team wrapper named "plan"); agents run the hints as written
env PLAN_CMD=plan "$P" --db "$T/x.db" plans 2>&1 | grep -q '^plan: the plan base is Postgres only' && ok "PLAN_CMD: refusals name the wrapper" || bad "PLAN_CMD: refusal — $(env PLAN_CMD=plan "$P" --db "$T/x.db" plans 2>&1 | head -1)"
PLAN_CMD=plan "$P" help 2>&1 | grep -qE '(^|[^\w./-])aiplan [a-z-]' && bad "PLAN_CMD: help still names aiplan <cmd>" || ok "PLAN_CMD: help names the wrapper"
rcof 2 "without PLAN_DB and PLAN_URL: refused, code 2" env -u PLAN_DB PLAN_URL= "$P" plans
expect "without PLAN_DB and PLAN_URL: one line about the local base" "no local base: set PLAN_DB=postgres://" env -u PLAN_DB PLAN_URL= "$P" plans
nolocal="$(env -u PLAN_DB PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" plans 2>&1)"
case "$nolocal" in *"srv "*"[server]"*) case "$nolocal" in *"[local]"*|*"ex "*) bad "without PLAN_DB: plans showed a local one — $nolocal";; *) ok "without PLAN_DB: plans shows only the server";; esac;; *) bad "without PLAN_DB: plans without the server's srv — $nolocal";; esac
expect "without PLAN_DB: a server plan reads" "Track" env -u PLAN_DB PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" export --structure --plan srv
rcof 2 "without PLAN_DB: sql refused, code 2" env -u PLAN_DB PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" sql "select 1"
expect "without PLAN_DB: sql says no local base" "no local base" env -u PLAN_DB PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" sql "select 1"
expect "without PLAN_DB: init without --shared says no local base" "no local base" env -u PLAN_DB PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" init nol "No base"
# views of both places without a local base: only the server, code 0 (hanging is the path of the plan-accounting-guard hooks in every session)
NL=(env -u PLAN_DB PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1")
for c in "hanging --plain" "hanging --kind observe --older-than 1 --plain" "hanging --kind pilot --overdue --plain" "questions" "pilots" "goals" "feed" "report --day"; do
    # shellcheck disable=SC2086
    "${NL[@]}" "$P" $c >/dev/null 2>"$T/nl.err" && ! grep -q "no local base" "$T/nl.err" && ok "without PLAN_DB: $c — only the server, code 0" || bad "without PLAN_DB: $c — $(head -2 "$T/nl.err")"
done
"${NL[@]}" "$P" questions --json | node -e 'let b="";process.stdin.on("data",(c)=>b+=c).on("end",()=>{const v=JSON.parse(b);process.exit(v.rows.every((r)=>r.place==="server")?0:1)})' \
    && ok "without PLAN_DB: questions --json has only server rows" || bad "without PLAN_DB: questions --json — $("${NL[@]}" "$P" questions --json 2>&1 | head -c 300)"
"${NL[@]}" "$P" cards 2>&1 | grep -q "no local base" && bad "without PLAN_DB: cards asks for a local base" || ok "without PLAN_DB: cards shows only the server"
"${NL[@]}" "$P" people >/dev/null 2>"$T/nl.err" && ok "without PLAN_DB: people is the service's directory" || bad "without PLAN_DB: people — $(head -2 "$T/nl.err")"
expect "without PLAN_DB: log without a plan hints \"the plan, explicitly\"" "the plan — explicitly" "${NL[@]}" "$P" log "log entry without a plan"
# questions by the remote CLI: ask, answer (not the addressee: code 3), drop one's own, list and show, through REST
expect "remote: ask"               "recorded [server]: srv/Q-1 · addressee"   r1 ask srv "remote question: a window on Saturday or Sunday, I recommend Saturday, waiting costs a day" --option Saturday --option Sunday
rcof 3 "remote: answer not by the addressee: no rights (code 3)" r2 answer srv/Q-1 --option 2
expect "remote: answer by the owner" "recorded [server]: srv/Q-1 answered (option 1)" r1 answer srv/Q-1 --option 1
expect "remote: ask by the second" "srv/Q-2"             r2 ask srv "the second one's question: they drop it, there will be no answer; a check of dropping one's own"
expect "remote: drop-question of one's own" "srv/Q-2 dropped" r2 drop-question srv/Q-2 --why "figured it out myself"
expect "remote: questions --all"   "→ [1] Saturday"      r1 questions --all --plan srv
expect "remote: show <plan>/Q-<n>" "answer"              r1 show srv/Q-1
rcof 3 "remote: change an answer not by the addressee: no rights (code 3)" r2 answer srv/Q-1 "otherwise"
expect "remote: change an answer"  "recorded [server]: srv/Q-1 answer changed" r1 answer srv/Q-1 "Sunday after all"
expect "remote: show the previous answer" "earlier answer (" r1 show srv/Q-1
expect "remote: reopen-question of one's own" "recorded [server]: srv/Q-2 reopened (was dropped)" r2 reopen-question srv/Q-2 --why "came back: not figured out"
expect "remote: a reopened one is among the open" "srv/Q-2 " r1 questions --plan srv
r2 drop-question srv/Q-2 --why "figured it out now" >/dev/null
r1 plans | grep -q "^ex .*\[local\]" && ok "plans: the local one is marked" || bad "plans: no local mark — $(r1 plans)"
r1 plans | grep -q "^srv .*\[server\]" && ok "plans: the server one is marked" || bad "plans: no server mark"
expect "the server's refusal comes with the same text" "no rights: add in plan srv" r2 add z T "x" 1 --plan srv
rcof 3 "the server's rights refusal: code 3" r2 add z T "x" 1 --plan srv
r1 add a T stage 1 --plan srv >/dev/null
expect "ls of a server plan is like a local one" "Track" r1 ls --plan srv
expect "an event into a server plan" "recorded [server]" r1 start srv/a
expect "show of a server plan"     '"status": "progress"' r1 show srv/a
r1 export --structure --plan srv > "$T/srv.json"
expect "apply of a server plan: the client reads the file" "add: —" r1 apply "$T/srv.json" --plan srv
expect "nowhere: a clear message"  "no plan nope"        r1 ls --plan nope
rcof 2 "nowhere: code 2" r1 ls --plan nope
r1 log --plan srv | grep -q "@local" && bad "log of a server plan: id with @local" || ok "log of a server plan: id without @local"
expect "log of a server plan as a list" "L-1 "           r1 log --plan srv
# a server plan has no "next to the base" either (default is cwd): write the output explicitly
expect "build of a server plan"    "srv.gantt.html"      r1 build --plan srv --out "$T/srv.gantt.html"
grep -q 'renderGantt(document' "$T/srv.gantt.html" && ok "build of a server plan: the page is self-contained" || bad "build of a server plan: no render"
expect "sql of a server plan: refused" "is local only"   r1 sql --plan srv "select 1"
# the same output: the same plan locally (lp) and on the server (rp) prints the same, except the place
for pl in lp rp; do sh_="$([ "$pl" = rp ] && echo --shared)"; r1 init "$pl" "Parity" $sh_ >/dev/null; r1 track T "Track" --plan "$pl" >/dev/null
    r1 add a T "stage" 2 --plan "$pl" >/dev/null; r1 add b T "second" 1 --waits a --plan "$pl" >/dev/null; r1 start "$pl/a" >/dev/null; done
for c in ls slip check "show a" export "export --structure"; do
    # the copies' uids differ: a uuid becomes the address of the entity of the same output (links by the target's key: waits_uid { a: "item:a" }), others become "uuid"
    [ "$(r1 $c --plan lp 2>&1 | node "$here/lib/uid-norm.mjs" | sed 's/lp/X/g')" = "$(r1 $c --plan rp 2>&1 | node "$here/lib/uid-norm.mjs" | sed 's/rp/X/g')" ] && ok "output parity: $c" || bad "output parity $c: $(r1 $c --plan lp 2>&1 | node "$here/lib/uid-norm.mjs") ≠ $(r1 $c --plan rp 2>&1 | node "$here/lib/uid-norm.mjs")"
done
[ "$(r1 mr lp/a app!1 | sed 's/lp/X/; s/local/P/')" = "$(r1 mr rp/a app!1 | sed 's/rp/X/; s/server/P/')" ] && ok "output parity: an event" || bad "output parity of an event"
[ "$(r1 log "m" --plan lp --unplanned --why "$UW" | sed 's/lp/X/; s/local/P/; s/L-[0-9]*@local/L-N/')" = "$(r1 log "m" --plan rp --unplanned --why "$UW" | sed 's/rp/X/; s/server/P/; s/L-[0-9]*/L-N/')" ] && ok "output parity: log" || bad "output parity of log"
# hanging over both places; --plain is the contract of the plan-accounting-guard hook: "plan/key<TAB>kind<TAB>date<TAB>title", no headers
r1 add d T "deployed long ago" 1 --plan srv >/dev/null; r1 deployed srv/d --at 2026-01-05 >/dev/null
expect "hanging: a server plan in the common list" "srv/d" r1 hanging
expect "hanging: the place header" "── server ──"         r1 hanging
plain="$(r1 hanging --kind observe --older-than 1 --plain)"
printf '%s\n' "$plain" | grep -qx "srv/d	observe	2026-01-05	deployed long ago" && ok "hanging --plain: a server line in the hook format" || bad "hanging --plain: no srv/d line — $plain"
printf '%s\n' "$plain" | grep -qvE '^[^	/]+/[^	]+	(owner|external|observe|stale|late)	[0-9-]*	[^	]+$' && bad "hanging --plain: a line not in the format — $plain" || ok "hanging --plain: all lines in the format (no headers)"
[ "$(printf '%s\n' "$plain" | awk -F'\t' '$1 == "srv/d" { printf "%s — deployed %s, %s", $1, $3, $4 }')" = "srv/d — deployed 2026-01-05, deployed long ago" ] && ok "hanging --plain: the hook reads the fields" || bad "hanging --plain: the hook's fields"
expect "report: both places"       "── server ──"         r1 report
# agents: PLAN_AGENT → actor_agent. Locally the name is as is, the directory is untouched. On the server it is a compound key <account>.<name>,
# created on the first write; two accounts each have their own claude; someone else's compound key is 403; an agent is not an assignee; a refused write leaves
# no agent row; a bad name breaks writing, not reading
PLAN_AGENT=claude "$P" log "agent locally" --plan ex --unplanned --why "$UW" >/dev/null
expect "agent locally: actor_agent" "'claude'"           "$P" sql --plan ex "select actor_agent from logs order by id desc limit 1"
expect "agent locally: the directory is untouched" "'n=0'" "$P" sql --plan ex "select 'n=' || count(*) a from people where key like '%claude%'"
PLAN_AGENT=claude PLAN_VIA=agent r1 log "agent on the server" --plan srv --unplanned --why "$UW" >/dev/null
expect "agent on the server: <account>.<name>, the owner's agent" "'agent/me'" srvsql "select kind || '/' || owner_key a from people where key = 'me.claude'"
expect "agent on the server: actor_agent and via" "'me.claude/agent'" srvsql "select actor_agent || '/' || via a from logs order by id desc limit 1"
PLAN_AGENT=claude PLAN_VIA=agent r1 start srv/d >/dev/null
expect "agent on the server: an event" "'me.claude/agent'" srvsql "select actor_agent || '/' || via a from events order by id desc limit 1"
expect "an agent of the second account with the same name writes" "recorded [server]" e1 PLAN_AGENT=claude r2 log "by the second account's agent" --plan srv --unplanned --why "$UW"
expect "the second account's agent has its own key" "'bob2.claude/agent/bob2'" srvsql "select l.actor_agent || '/' || p.kind || '/' || p.owner_key a from logs l join people p on p.key = l.actor_agent order by l.id desc limit 1"
PLAN_AGENT=me.claude r2 log "by someone else's agent" --plan srv --unplanned --why "$UW" 2>&1 | grep -q "agent me.claude is an agent of another account" && ok "someone else's compound agent key: refused" || bad "someone else's compound agent key: not refused"
expect "an agent is not an assignee" "no assignee me.claude" r1 set srv/a --who me.claude
PLAN_AGENT=ghost r1 done srv/a >/dev/null 2>&1
expect "a refused write does not create an agent" "'n=0'" srvsql "select 'n=' || count(*) a from people where key = 'me.ghost'"
rcof 0 "a bad agent name: reading works" env PLAN_AGENT='bad name!' "$P" ls --plan ex
rcof 0 "a bad agent name: reading the server works" e1 PLAN_AGENT='bad name' r1 ls --plan srv
expect "a bad agent name: writing refused" "agent: a name" env PLAN_AGENT='bad name!' "$P" log "x" --plan ex --unplanned --why "$UW"
expect "a bad agent name: writing to the server refused" "agent: a name" e1 PLAN_AGENT='bad name' r1 log "x" --plan srv --unplanned --why "$UW"
# the agent from the Claude Code session name (session.mjs): the journal <CLAUDE_CONFIG_DIR>/projects/*/<id>.jsonl, the last custom-title line
CC="$T/cc"; SID=11111111-2222-3333-4444-555555555555; mkdir -p "$CC/projects/-w"
printf '%s\n' '{"type":"custom-title","customTitle":"old-name","sessionId":"x"}' '{"type":"user","message":"custom-title"}' '{"type":"custom-title","customTitle":"lane-a","sessionId":"x"}' '{"type":"assistant"}' > "$CC/projects/-w/$SID.jsonl"
cc() { ( export CLAUDECODE=1 CLAUDE_CONFIG_DIR="$CC" CLAUDE_CODE_SESSION_ID="$SID"; "$@" ); }
cc r1 log "by the session name" --plan srv --unplanned --why "$UW" >/dev/null
expect "session: the last name is the agent, via agent" "'me.lane-a/agent'" srvsql "select actor_agent || '/' || via a from logs order by id desc limit 1"
cc e1 PLAN_AGENT=explicit r1 log "PLAN_AGENT wins" --plan srv --unplanned --why "$UW" >/dev/null
expect "session: PLAN_AGENT wins over the name" "'me.explicit'" srvsql "select actor_agent a from logs order by id desc limit 1"
expect "session without a journal: a warning on write" "session without a name" cc e1 CLAUDE_CODE_SESSION_ID=99999999-2222-3333-4444-555555555555 r1 log "no name" --plan srv --unplanned --why "$UW"
expect "session without a journal: a write without an agent" "'none/agent'" srvsql "select coalesce(actor_agent, 'none') || '/' || via a from logs order by id desc limit 1"
printf '%s\n' '{"type":"custom-title","customTitle":"plan de travail"}' >> "$CC/projects/-w/$SID.jsonl"
expect "session: an unfit name gives a warning" "does not fit an agent name" cc r1 log "Cyrillic" --plan srv --unplanned --why "$UW"
expect "session: an unfit name, no agent" "'none'" srvsql "select coalesce(actor_agent, 'none') a from logs order by id desc limit 1"
[ -z "$(cc r1 ls --plan srv 2>&1 >/dev/null)" ] && ok "session: reading without a warning" || bad "session: reading warns"
expect "person with a dot: refused" "a key without a dot" "$P" person a.b "Ex"
expect "people: a person is human by default" "'human'" srvsql "select kind from people where key = 'me'"
# ── fixes of stage events: CLI aiplan fix, the history view in show, the same path through the shared service and REST ──
D8="$(mskd -8)"; D7="$(mskd -7)"; D9="$(mskd -9)"; TOM="$(mskd 1)"; NOW="$(msk_today)"
"$P" init fxc "Fixes" >/dev/null; "$P" track T "Track" --plan fxc >/dev/null
"$P" add q T "Stage q" 2 --plan fxc >/dev/null; "$P" add w T "Stage w" 2 --plan fxc >/dev/null
"$P" start fxc/q --at "$D8" >/dev/null
expect "event fix: annul, the write line"        "recorded [local]: fxc/q event 1 start — annulled" "$P" fix fxc/q 1 --annul --why "wrong stage"
expect "event fix: show, a struck-through event" "~~$D8 start~~"  "$P" show fxc/q
expect "event fix: show, the \"annulled by whom\" footnote" "(annulled base owner $NOW: wrong stage)" "$P" show fxc/q
expect "event fix: show, the status is plan again" '"status": "plan"' "$P" show fxc/q
"$P" start fxc/w --at "$D8" >/dev/null; "$P" mr fxc/w x!1 --at "$(mskd -6)" >/dev/null
expect "event fix: at between neighbours, the write" "recorded [local]: fxc/w event 2 mr — time $D7" "$P" fix fxc/w 2 --at "$D7" --why "mr moved by a day"
expect "event fix: show, history numbers"        "  2. $D7 mr x!1" "$P" show fxc/w
expect "event fix: show, the \"was the time\" footnote" "(was $(mskd -6) · base owner: mr moved by a day)" "$P" show fxc/w
expect "event fix: a double annul is 409 with the state" "is already annulled" "$P" fix fxc/q 1 --annul --why "again"
expect "event fix: at before the previous one, the text names the neighbour" "is earlier than the previous event in force ($D8)" "$P" fix fxc/w 2 --at "$D9" --why "x"
expect "event fix: at in the future: refused"   "is in the future" "$P" fix fxc/w 1 --at "$TOM" --why "x"
expect "event fix: no event with that number"  "no event 9"  "$P" fix fxc/q 9 --annul --why "x"
rcof 2 "event fix: no --why — refused"             "$P" fix fxc/q 1 --annul
expect "event fix: no --why — usage"             "fix <plan>/<key> <n>" "$P" fix fxc/q 1 --annul
rcof 2 "event fix: two modes at once — refused"      "$P" fix fxc/q 1 --annul --restore --why "x"
expect "event fix: --at without a time — usage"      "fix <plan>/<key> <n>" "$P" fix fxc/w 1 --at --why "x"
# the same scenario through the shared service: stage address, record and refusal texts come from the server, the place is "server"
r1 init fxs "Fixes server" --shared >/dev/null; r1 track T "Track" --plan fxs >/dev/null; r1 add f T "Stage f" 2 --plan fxs >/dev/null
r1 start fxs/f --at "$D8" >/dev/null
expect "event fix: server — annul with the place text" "recorded [server]: fxs/f event 1 start — annulled" r1 fix fxs/f 1 --annul --why "wrong stage"
expect "event fix: server show — struck through with the author" "(annulled Me $NOW: wrong stage)" r1 show fxs/f
expect "event fix: server — double annul in the service's text" "is already annulled" r1 fix fxs/f 1 --annul --why "again"
fuid="$(srvsql --plan fxs "select uid from my_events order by id limit 1" | grep -oE "'[^']+'" | head -1 | tr -d "'")"
FXH=(-H @"$SKH" -H "x-acting-user-id: 101" -H "x-acting-user-email: me@x.ru" -H 'content-type: application/json')
expect "event fix: REST — annul of an annulled one — 409 with text" "is already annulled" curl -s "${FXH[@]}" -X POST "$SURL/api/plans/fxs/items/f/events/$fuid/fix" -d '{"ev":"annul","why":"again"}'
expect "event fix: REST — the same refusal as code 409"  "HTTP 409" curl -s -o /dev/null -w 'HTTP %{http_code}' "${FXH[@]}" -X POST "$SURL/api/plans/fxs/items/f/events/$fuid/fix" -d '{"ev":"annul","why":"again"}'
expect "event fix: REST — restore — success"          '"ev":"restore"' curl -s "${FXH[@]}" -X POST "$SURL/api/plans/fxs/items/f/events/$fuid/fix" -d '{"ev":"restore","why":"straight through rest"}'
expect "event fix: REST — no event — 404"        "HTTP 404" curl -s -o /dev/null -w 'HTTP %{http_code}' "${FXH[@]}" -X POST "$SURL/api/plans/fxs/items/f/events/00000000-0000-4000-8000-000000000000/fix" -d '{"ev":"annul","why":"check"}'
expect "event fix: REST — 404 in the service's text"      "no event" curl -s "${FXH[@]}" -X POST "$SURL/api/plans/fxs/items/f/events/00000000-0000-4000-8000-000000000000/fix" -d '{"ev":"annul","why":"check"}'
expect "event fix: REST — extra body field — 400"   "HTTP 400" curl -s -o /dev/null -w 'HTTP %{http_code}' "${FXH[@]}" -X POST "$SURL/api/plans/fxs/items/f/events/$fuid/fix" -d '{"ev":"annul","why":"x","extra":1}'
expect "event fix: REST — another stage's event — 404" "HTTP 404" curl -s -o /dev/null -w 'HTTP %{http_code}' "${FXH[@]}" -X POST "$SURL/api/plans/fxs/items/f/events/$(srvsql "select uid from events order by id limit 1" | grep -oE "'[^']+'" | head -1 | tr -d "'")/fix" -d '{"ev":"annul","why":"not ours"}'
# fix rights through the service (1c): neither the author nor the owner — 403 and the rights text
FXH2=(-H @"$SKH" -H "x-acting-user-id: 102" -H "x-acting-user-email: bob2@x.ru" -H "x-acting-roles: support_read" -H 'content-type: application/json')
expect "event fix: REST — someone else's fix — 403" "HTTP 403" curl -s -o /dev/null -w 'HTTP %{http_code}' "${FXH2[@]}" -X POST "$SURL/api/plans/fxs/items/f/events/$fuid/fix" -d '{"ev":"annul","why":"not mine"}'
expect "event fix: REST — 403 in the rights text" "a fix of an event is for its author or the plan owner" curl -s "${FXH2[@]}" -X POST "$SURL/api/plans/fxs/items/f/events/$fuid/fix" -d '{"ev":"annul","why":"not mine"}'
# through the service: moving the time and restoring an annulled one (review note 1b)
FXY="$(date -d yesterday +%F)"
expect "event fix: server — time between neighbours" "fxs/f event 1 start — time $FXY" r1 fix fxs/f 1 --at "$FXY" --why "started yesterday"
expect "event fix: server show — the old time next to it" "· was " r1 show fxs/f
r1 fix fxs/f 1 --annul --why "to restore" >/dev/null
expect "event fix: server — restoring an annulled one" "fxs/f event 1 start — restored" r1 fix fxs/f 1 --restore --why "annulled by mistake"
expect "event fix: server show — restore with the author" "(restored Me: annulled by mistake" r1 show fxs/f
# rights on the service (1c): the event's author fixes their own, the plan owner any; a third party is refused, the journal untouched
r1 add g T "Stage g" 2 --plan fxs >/dev/null; r2 start fxs/g --at "$D8" >/dev/null
expect "event fix: service — the author fixes their own event" "recorded [server]: fxs/g event 1 start — annulled" r2 fix fxs/g 1 --annul --why "wrong event"
expect "event fix: service — the fix journal carries the author" "'102'" srvsql "select actor_user_id a from event_fixes order by id desc limit 1"
expect "event fix: service — the plan owner fixes someone else's" "restored" r1 fix fxs/g 1 --restore --why "needed in the plan"
fxn="$(srvsql "select count(*) n from event_fixes" | grep -oE '[0-9]+' | tail -1)"
expect "event fix: service — someone else's fix: rights text" "a fix of an event is for its author or the plan owner" r2 fix fxs/f 1 --annul --why "not my event"
[ "$(srvsql "select count(*) n from event_fixes" | grep -oE '[0-9]+' | tail -1)" = "$fxn" ] && ok "event fix: service — refused, the fix journal untouched" || bad "event fix: service — the refusal appended to event_fixes"
# moving fixes export→import (1c): the export carries event_fixes, import puts them by uid, the history matches
"$P" export --plan fxc > "$T/fxc1c.json"
grep -q '"event_fixes"' "$T/fxc1c.json" && ok "event fix: export — fixes in the export" || bad "event fix: export — no fixes"
FXI_DB="$(newdb fximp1c)"
PLAN_DB="$FXI_DB" "$P" import "$T/fxc1c.json" --plan fxc >/dev/null
[ "$(PLAN_DB="$FXI_DB" "$P" sql "select count(*) n from event_fixes" | grep -oE '[0-9]+' | tail -1)" = "$("$P" sql "select count(*) n from event_fixes where plan = 'fxc'" | grep -oE '[0-9]+' | tail -1)" ] && ok "event fix: import — fixes moved" || bad "event fix: import — the fix count differs"
expect "event fix: import — the stage history with fixes is the same" "(annulled base owner $NOW: wrong stage)" env PLAN_DB="$FXI_DB" "$P" show fxc/q
# publish is one idempotent operation PUT /api/plans/<p>: absent — create; the same source_uid and owner — compare (structure as apply,
# journal — the missing ones by uid); otherwise "name taken". The publish_pending mark is set before sending, any failure leaves it
"$P" rebaseline --plan shr --why "baseline before the move" >/dev/null; "$P" shift shr/k +3 --why "shift before the move" >/dev/null
slip_l="$("$P" slip --plan shr)"; [ -n "$slip_l" ] && ok "publish: there is slip against the baseline before the move" || bad "publish: slip is empty before the move"
uid_l="$("$P" sql --plan shr "select uid from my_events order by id limit 1" | grep -oE "'[^']+'" | head -1)"
# a real lost response: the proxy forwards the publish to the service and drops the connection without returning the response
proxy_up() { pport=$(freeport); DROPS="${1:-1}" node "$here/lib/drop-proxy.mjs" "$pport" "$sport" & ppid=$!
    ready "$pport" "$ppid" "drop-proxy"; }
proxy_down() { kill "$ppid" 2>/dev/null; wait "$ppid" 2>/dev/null; }
rp() { PLAN_URL="http://127.0.0.1:$pport" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
pending() { "$P" sql --plan "$1" "select coalesce(publish_pending, 'none') p from plans where name = '$1'"; }
"$P" area "Move" --plan shr >/dev/null
proxy_up
out="$(rp publish shr 2>&1)"
case "$out" in *"the server's response was lost"*"retry: aiplan publish shr"*) ok "publish: response lost — retry";; *) bad "publish: response lost — $out";; esac
expect "publish: after the drop — a mark with the address" "127.0.0.1:$pport" pending shr
expect "publish: after the drop — a publish hint, not a duplicate" "unfinished publish: aiplan publish shr" rp ls --plan shr
expect "publish: retry from another address — refused" "started on http://127.0.0.1:$pport" r1 publish shr
expect "publish: first attempt — area on the server" "'Move'" srvsql "select area from plans where name = 'shr'"
# while the response is lost, local writes are closed — change the area around it, the publish retry updates it
dbx "$PLAN_DB" "update plans set area='Move-2' where name='shr'"
expect "publish: the retry compares"   "was already there, compared" rp publish shr
expect "publish: the retry updated the area" "'Move-2'"   srvsql "select area from plans where name = 'shr'"
# exportlogs: an export with log entries, a baseline and closes — to the server via import --shared (the server's strict schema: only fields of the move form)
expect "exportlogs: import --shared — accepted by the server" "imported elsrv [server]" r1 import "$T/el1.json" --plan elsrv --shared
expect "exportlogs: import --shared — log entries on the server" "'2'" srvsql "select count(*) || '' n from logs where plan = 'elsrv'"
expect "exportlogs: import --shared — baselines and closes" "'2/2'" srvsql "select (select count(*) from baselines b join plans p on p.uid = b.plan_uid where p.name = 'elsrv') || '/' || (select count(*) from plan_closes where plan = 'elsrv') a"
proxy_down
# a plan without a journal too (recognized by the plan uid)
"$P" init bare "Empty" >/dev/null; "$P" track T "Track" --plan bare >/dev/null
proxy_up
expect "publish of an empty one: response lost" "retry: aiplan publish bare" rp publish bare
expect "publish of an empty one: the retry compares" "was already there, compared" rp publish bare
proxy_down
# S8: drop → the retry fails with 401 (the mark stays) → a local set is refused → (around the mark) a local stage and records → a successful retry
# moves both the structure and the journal
"$P" init s8 "Scenario S8" >/dev/null; "$P" track T "Track" --plan s8 >/dev/null; "$P" add a T "stage" 1 --plan s8 >/dev/null
proxy_up
expect "S8: response lost"         "retry: aiplan publish s8" rp publish s8
expect "S8: retry 401 — refused"    "publishing is not finished" env PLAN_URL="http://127.0.0.1:$pport" PLAN_SERVICE_KEY="${SKEY}bad" PLAN_REMOTE_ACTOR="$A1" "$P" publish s8
expect "S8: after 401 the mark is in place" "127.0.0.1:$pport" pending s8
expect "S8: local set — refused" "is being published"           "$P" set s8/a --title "new name"
expect "S8: the refusal names the way out"  "--abandon"             "$P" set s8/a --title "new name"
# set/clear the publish_pending mark around the CLI (dbx — the same SQL on both engines)
setpend() { if [ -n "$2" ]; then dbx "$PLAN_DB" "update plans set publish_pending = '$2' where name = '$1'"; else dbx "$PLAN_DB" "update plans set publish_pending = null where name = '$1'"; fi; }
# around the mark with a structure change: the server sees the difference — 409 with the diff, nothing is lost (the mark and the local stage stay)
setpend s8 ""; "$P" add b T "stage after the drop" 1 --plan s8 >/dev/null; setpend s8 "http://127.0.0.1:$pport"
out="$(rp publish s8 2>&1)"; rc=$?
[ "$rc" = 2 ] && case "$out" in *"add: b"*"changed after the first publish attempt"*"publishing is not finished"*) true;; *) false;; esac && ok "S8: the structure differs — 409 with the diff" || bad "S8: $rc: $out"
expect "S8: after 409 the mark is in place" "127.0.0.1:$pport" pending s8
expect "S8: the local stage is intact"    "stage after the drop"    "$P" ls --plan s8
expect "S8: no stage on the server"  "'n=0'"                srvsql "select 'n=' || count(*) a from items where plan = 's8' and key = 'b'"
# journal only (the stage erased, a log entry and an event recorded): the retry appends them, the count is the server's
setpend s8 ""; "$P" rm s8/b >/dev/null; "$P" log "log entry after the drop" --plan s8 --unplanned --why "$UW" >/dev/null; "$P" start s8/a >/dev/null; setpend s8 "http://127.0.0.1:$pport"
out="$(rp publish s8 2>&1)"
case "$out" in *"compared, records appended: 2"*"stages 1, events 1, log entries 1"*) ok "S8: the retry appended the journal, the count is the server's";; *) bad "S8: $out";; esac
expect "S8: the log entry on the server"     "log entry after the drop"   srvsql "select text from logs where plan = 's8'"
expect "S8: the author of the upload — the account, legacy" "'101/legacy'" srvsql "select actor_user_id || '/' || via a from logs where plan = 's8'"
proxy_down
# did not compare (a log entry with an assignee the server does not have) — refused, the copy not closed, the mark in place; in the "unreachable" window and
# without PLAN_URL local writes are closed; --abandon removes the mark and records the reason
"$P" init pend2 "Publishing 2" >/dev/null; "$P" track T "Track" --plan pend2 >/dev/null; "$P" add a T "stage" 1 --plan pend2 >/dev/null
proxy_up
expect "pend2: response lost"      "retry: aiplan publish pend2" rp publish pend2
dbx "$PLAN_DB" "update plans set publish_pending=null where name='pend2'"
"$P" log "by an assignee the server does not have" --plan pend2 --unplanned --why "$UW" --who bob >/dev/null
dbx "$PLAN_DB" "update plans set publish_pending='http://127.0.0.1:$pport' where name='pend2'"
out="$(rp publish pend2 2>&1)"
case "$out" in *"no assignee bob"*"publishing is not finished"*) ok "pend2: did not compare — refused";; *) bad "pend2: $out";; esac
expect "pend2: the copy is not closed"   "'n=0'"                 "$P" sql --plan pend2 "select 'n=' || count(*) a from plan_closes where plan = 'pend2'"
expect "pend2: the mark is in place"   "127.0.0.1:$pport"      pending pend2
proxy_down
expect "pend2: a write in the \"unreachable\" window — refused" "is being published" rp log "after the drop" --plan pend2 --unplanned --why "$UW"
expect "pend2: an event without PLAN_URL — refused" "is being published" "$P" start pend2/a
expect "pend2: reading — allowed"     "stage"                  "$P" ls --plan pend2
expect "--abandon without --why — refused" "--why"               "$P" publish pend2 --abandon
out="$("$P" publish pend2 --abandon --why "move abandoned" 2>&1)"
case "$out" in *"ambiguous"*"removed"*) ok "--abandon: removed, an ambiguity warning";; *) bad "--abandon: $out";; esac
expect "--abandon: the reason is in the journal" "move abandoned"  "$P" log --plan pend2
expect "--abandon: local writes allowed again" "recorded [local]" "$P" log "writable again" --plan pend2 --unplanned --why "$UW"
# the server directly: a repeat of the same body is idempotent; the same uid with other content — 409; a duplicate uid in the body — 400; another
# owner of the same name and source_uid — "taken"; event requirements hold on import and publish
HS1=(-H @"$SKH" -H "x-acting-user-id: 101" -H "x-acting-user-email: me@x.ru")
HS2=(-H @"$SKH" -H "x-acting-user-id: 102" -H "x-acting-user-email: bob2@x.ru")
UB='{"plan":{"uid":"5a1d0c3e-0000-4000-8000-00000000a001","title":"U","tracks":[{"key":"A","title":"A"}],"items":[{"key":"a","track":"A","title":"S","dur":1}]},"events":[{"at":"2026-11-02","key":"a","ev":"review","why":"first question","uid":"ev-u1"}]}'
expect "PUT: creates"              '"created":true'  curl -s -X PUT "${HS1[@]}" "${J[@]}" -d "$UB" "$SURL/api/plans/uidp"
expect "PUT: repeat — idempotent" '"created":false,"added":0' curl -s -X PUT "${HS1[@]}" "${J[@]}" -d "$UB" "$SURL/api/plans/uidp"
expect "PUT: the same uid, other content — 409" "uid ev-u1 is taken by another record" curl -s -X PUT "${HS1[@]}" "${J[@]}" -d "${UB/first question/another question}" "$SURL/api/plans/uidp"
UBD='{"plan":{"uid":"5a1d0c3e-0000-4000-8000-00000000a001","title":"U","tracks":[{"key":"A","title":"A"}],"items":[{"key":"a","track":"A","title":"S","dur":1}]},"events":[{"at":"2026-11-02","key":"a","ev":"start","uid":"ev-d1"},{"at":"2026-11-03","key":"a","ev":"deployed","uid":"ev-d1"}]}'
expect "PUT: a duplicate uid in the body — 400" "400" st -X PUT "${HS1[@]}" "${J[@]}" -d "$UBD" "$SURL/api/plans/uidp3"
expect "PUT: a duplicate uid in the body — named" "uid ev-d1 repeats in the body" curl -s -X PUT "${HS1[@]}" "${J[@]}" -d "$UBD" "$SURL/api/plans/uidp3"
expect "PUT: another owner — taken" "is taken by another plan" curl -s -X PUT "${HS2[@]}" "${J[@]}" -d "$UB" "$SURL/api/plans/uidp"
expect "PUT: review without why — 422" "422" st -X PUT "${HS1[@]}" "${J[@]}" -d "${UB/,\"why\":\"first question\"/}" "$SURL/api/plans/uidp2"
expect "import: review without why — 422" "422" st "${HS1[@]}" "${J[@]}" -d '{"name":"evs1","plan":{"title":"x","tracks":[{"key":"A","title":"A"}],"items":[{"key":"a","track":"A","title":"S","dur":1}]},"events":[{"at":"2026-11-02","key":"a","ev":"review"}]}' "$SURL/api/plans"
expect "import: shift without days — 422" "±N working days is required" curl -s "${HS1[@]}" "${J[@]}" -d '{"name":"evs2","plan":{"title":"x","tracks":[{"key":"A","title":"A"}],"items":[{"key":"a","track":"A","title":"S","dur":1}]},"events":[{"at":"2026-11-02","key":"a","ev":"shift","why":"x"}]}' "$SURL/api/plans"
for evb in '{"ev":"drop"}|drop: --why is required' '{"ev":"review"}|review: --why is required' '{"ev":"wait"}|wait: --why is required' '{"ev":"shift","why":"x"}|shift: ±N working days is required' '{"ev":"shift","days":1}|shift: --why is required' '{"ev":"done"}|done: --effect is required'; do
    expect "REST event ${evb%%|*} — form refusal" "${evb#*|}" curl -s "${HS1[@]}" "${J[@]}" -d "${evb%%|*}" "$SURL/api/plans/srv/items/a/events"
done
expect "after publish — to the server" "recorded [server]"   r1 log "after" --plan shr --unplanned --why "$UW"
expect "publish: uid kept"     "$uid_l"               srvsql "select uid from events where plan = 'shr' order by id limit 1"
expect "publish: journal legacy"    "'legacy'"             srvsql "select distinct via from events where plan = 'shr'"
[ "$(r1 slip --plan shr)" = "$slip_l" ] && ok "publish: the same slip (the baseline moved)" || bad "publish: slip — was \"${slip_l}\", now \"$(r1 slip --plan shr)\""
expect "publish: the local copy is closed" "published on the server" "$P" sql --plan shr "select why from plan_closes order by id desc limit 1"
expect "publish again — refused"  "no plan shr"        r1 publish shr
OTH2_DB="$(newdb other2)" # "other people's" local bases: the client has another PLAN_DB, the server is one (srv)
OTH3_DB="$(newdb other3)"; OTH4_DB="$(newdb other4)"
"$P" init taken "Own" >/dev/null; PLAN_DB="$OTH2_DB" r1 init taken "Someone else's" --shared >/dev/null
expect "publish: the name is taken by another plan — refused" "is taken by another plan" r1 publish taken
# someone else's private plan on the server with the same name is also "taken by another plan", not "no plan"
"$P" init privx "Own" >/dev/null; PLAN_DB="$OTH3_DB" r2 init privx "Someone else's private" --shared >/dev/null
dbx "$SRV_DB" "update plans set visibility='private' where name='privx'"
expect "publish: the name is taken by someone else's private plan — refused" "is taken by another plan" r1 publish privx
# a first publish attempt with a known outcome (a 4xx refusal of the service; the request did not leave) — the mark is removed; an unknown outcome — it stays
"$P" init a3 "First attempt" >/dev/null; PLAN_DB="$OTH4_DB" r1 init a3 "Someone else's" --shared >/dev/null
expect "A3: first attempt, 409 — refused" "is taken by another plan" r1 publish a3
expect "A3: first attempt, 409 — the mark removed" "'none'" pending a3
"$P" init a3c "No connection" >/dev/null
expect "A3: first attempt, no connection — refused" "ECONNREFUSED" env PLAN_URL="http://127.0.0.1:$pport" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" publish a3c
expect "A3: first attempt, no connection — the mark removed" "'none'" pending a3c
# a published copy without PLAN_URL: readable, not writable, not reopened
expect "copy without PLAN_URL — write refused" "set PLAN_URL" "$P" log "past" --plan shr --unplanned --why "$UW"
expect "copy without PLAN_URL — event refused" "set PLAN_URL" "$P" start shr/k
expect "copy without PLAN_URL — readable" "closed"           "$P" ls --plan shr
expect "copy — reopen refused"      "is not reopened"       "$P" reopen shr --why "bring back"
"$P" init moved "Moved" >/dev/null; dbx "$PLAN_DB" "update plans set published_to='http://old.example/plan' where name='moved'"
expect "copy with another address — hint" "not to the current PLAN_URL" r1 ls --plan moved
# ambiguity is caught on creation; one created around it (another base, the same account) — on access
expect "init: the name exists on the server — refused" "already exists on the server" r1 init srv "Duplicate"
expect "init --shared: the name exists locally — refused" "already exists locally" r1 init ex "Duplicate" --shared
"$P" init shr2 "Duplicate" >/dev/null; PLAN_DB="$OTH2_DB" r1 init shr2 "Duplicate" --shared >/dev/null
expect "a name in both places — refused" "exists both locally and on the server" r1 ls --plan shr2
expect "a name in both places — a write too" "exists both locally and on the server" r1 log "x" --plan shr2 --unplanned --why "$UW"
expect "close --at of a server plan — refused" "--at is local only" r1 close srv --why x --at 2026-11-01
# hanging --mine: on the server — stages where the assignee is the account (or its agent), or the last event was recorded by it; locally — unchanged
r1 add e T "Bob's stage" 1 --who bob2 --plan srv >/dev/null; r1 deployed srv/e --at 2026-01-05 >/dev/null
r1 review srv/d --why "a question to the plan owner: someone else's stage for the second account's --mine, by the last event it is the first one's" >/dev/null
mine2="$(r2 hanging --plain --mine)"
case "$mine2" in *"srv/e	"*) ok "hanging --mine: own by assignee";; *) bad "hanging --mine: no srv/e — $mine2";; esac
case "$mine2" in *"srv/d	"*) bad "hanging --mine: someone else's srv/d — $mine2";; *) ok "hanging --mine: nobody else's";; esac
expect "hanging --mine: own by the last event" "srv/d	owner" r1 hanging --plain --mine
[ "$("$P" hanging --plain --mine)" = "$("$P" hanging --plain)" ] && ok "hanging --mine locally — unchanged" || bad "hanging --mine changes the output locally"
t0=$(date +%s%N); out="$(timeout 5 env PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" hanging --kind observe --older-than 1 --plain --mine 2>&1)"; rc=$?; t1=$(date +%s%N)
[ "$rc" = 0 ] && case "$out" in *"srv/e	observe	2026-01-05"*) true;; *) false;; esac && ok "hook: hanging --mine under timeout 5 — $(( (t1 - t0) / 1000000 )) ms" || bad "hook: rc $rc: $out"
# secrets: neither the key nor the token is printed in any refusal branch
out="$(PLAN_URL="$SURL" PLAN_SERVICE_KEY="${SKEY}bad" PLAN_REMOTE_ACTOR="$A1" "$P" ls --plan srv 2>&1)"; rc=$?
[ "$rc" = 3 ] && case "$out" in *"$SKEY"*) false;; *401*) true;; *) false;; esac && ok "a wrong key — 401, code 3, no key in the output" || bad "a wrong key — $rc: $out"
out="$(env -u PLAN_TOKEN XDG_CONFIG_HOME="$T/nocfg" PLAN_URL="$SURL" "$P" ls --plan srv 2>&1)"
case "$out" in *"PLAN_TOKEN"*) ok "no key and no token — a clear refusal";; *) bad "no token: $out";; esac
mkdir -p "$T/tokcfg/aiplan"; printf 'PLAN_TOKEN=tok-SECRET-%s\n' "$sport" > "$T/tokcfg/aiplan/env"; chmod 600 "$T/tokcfg/aiplan/env"
out="$(env -u PLAN_TOKEN XDG_CONFIG_HOME="$T/tokcfg" PLAN_URL="$SURL" "$P" ls --plan srv 2>&1)"; rc=$?
[ "$rc" = 3 ] && case "$out" in *"tok-SECRET"*) false;; *401*"PLAN_TOKEN"*) true;; *) false;; esac && ok "token not accepted — code 3, no token in the output" || bad "token: $rc: $out"
[ -e "$T/rt/plan.token" ] && bad "a token cache written after a refused token" || ok "a refused token writes no cache"
# drafts (§5a): a private copy of a plan — on the server (<plan>~<account key>) or in the local base (<plan>~local, draft_src = server);
# diff/apply — against the current source, apply is the source owner's right, after apply/drop the draft is closed; events do not go to the source
r1 init dsrc "Drafts source" --shared >/dev/null; r1 track T "Track" --plan dsrc >/dev/null
r1 add a T "source stage" 1 --plan dsrc >/dev/null; r1 start dsrc/a >/dev/null; r1 log "source log entry" --plan dsrc --unplanned --why "$UW" >/dev/null
expect "draft"                     "draft dsrc~me"    r1 draft dsrc
expect "draft: the place is the server"     "[server]"            r1 draft dsrc --as dsrc-try
expect "draft of a taken name — refused" "is already open"       r1 draft dsrc
expect "draft --as: the name is checked" "plan name"         r1 draft dsrc --as ../x
expect "draft of a draft — refused"   "is not created"        r1 draft dsrc~me
expect "a draft is not visible to another" "no plan dsrc~me"   r2 ls --plan dsrc~me
r2 plans | grep -q "dsrc~me" && bad "a draft is visible to another in plans" || ok "plans: no one else's draft"
r1 plans | grep -q "^dsrc~me .*draft of dsrc" && ok "plans: own draft is marked" || bad "plans: no draft mark — $(r1 plans)"
expect "a draft carries the journal"     '"status": "progress"' r1 show dsrc~me/a
expect "draft: journal uids are fresh" "'n=0'"            srvsql "select 'n=' || count(*) a from events e join events f on e.uid = f.uid and e.id <> f.id"
expect "a draft is private, draft_of" "'private/dsrc/101'" srvsql "select visibility || '/' || draft_of || '/' || owner_user_id a from plans where name = 'dsrc~me'"
r1 add dk T "from the draft" 1 --plan dsrc~me >/dev/null; r1 start dsrc~me/dk >/dev/null; r1 log "draft log entry" --plan dsrc~me --unplanned --why "$UW" >/dev/null
expect "draft diff"                "add: dk"        r1 draft diff dsrc~me
expect "draft apply without --yes — the diff" "dry run"  r1 draft apply dsrc~me
expect "draft diff of a non-draft — refused" "is not a draft"  r1 draft diff dsrc
# a draft does not enter the feed: neither for others nor for the author (it is "what if", not facts); ?plan=<draft> — as no plan
r2 feed --since 2020-01-01 | grep -q "draft log entry" && bad "feed: someone else's draft is visible" || ok "feed: no events of someone else's draft"
# the feed of both places: the server part is printed only under the header "── server ──"; no header means the server part was skipped (the "unreachable" window
# in the names cache or a failed request — remotePart), and the check "no draft" would pass for nothing. For a flaky FAIL here we print the code,
# the headers and stderr, so the cause is visible in the run log
fout="$(r1 feed --since 2020-01-01 2>"$T/feed-src.err")"; frc=$?
case "$fout" in *"── server ──"*) ok "feed of both places: the server part is there";; *) bad "feed of both places: no server part — code $frc, stderr: $(cat "$T/feed-src.err"), names cache: $(cat "$T"/rt/plan.names.* 2>/dev/null | head -c 300)";; esac
case "$fout" in *"draft log entry"*) bad "feed: own draft in the feed";; *) ok "feed: own draft does not enter the feed";; esac
case "$fout" in *"source log entry"*) ok "feed: the draft's source is in the feed";; *) bad "feed: no source records — code $frc, stderr: $(cat "$T/feed-src.err"); output: $(echo "$fout" | tail -5)";; esac
expect "feed: --plan of a draft — refused" "drafts are not in it" r1 feed --plan dsrc~me
# not the source owner: creates a draft, cannot apply it (403, code 3)
expect "draft of a non-owner"        "draft dsrc~bob2"  r2 draft dsrc
expect "journal copy — the source's authors" "'101/cli'"   srvsql "select actor_user_id || '/' || via a from events where plan = 'dsrc~bob2' order by id limit 1"
expect "draft --as in someone else's space — refused" "is the space of the account" r2 draft dsrc --as dsrc~me~x
rcof 3 "draft --as in someone else's space — code 3" r2 draft dsrc --as dsrc~me
out="$(r2 draft dsrc --as dsrc-try 2>&1)"; case "$out" in *"name dsrc-try is taken"*) case "$out" in *draft*) bad "invisible name: the refusal gives away a draft — $out";; *) ok "invisible name: \"taken\", no sign of a draft";; esac;; *) bad "invisible name: $out";; esac
r2 add bk T "someone else's edit" 1 --plan dsrc~bob2 >/dev/null
expect "draft diff by a non-owner of the source — the diff is visible" "add: bk" r2 draft diff dsrc~bob2
rcof 3 "draft apply by a non-owner of the source — code 3" r2 draft apply dsrc~bob2 --yes
expect "draft apply by a non-owner — rights refusal" "no rights: apply in plan dsrc" r2 draft apply dsrc~bob2 --yes
expect "draft apply --yes"         "applied to dsrc"    r1 draft apply dsrc~me --yes
expect "apply: the draft's stage in the source" "dk"          r1 ls --plan dsrc
expect "the draft's event did not go" '"status": "plan"'    r1 show dsrc/dk
expect "the source journal untouched" "'e=1/l=1'"          srvsql "select 'e=' || (select count(*) from events where plan = 'dsrc') || '/l=' || (select count(*) from logs where plan = 'dsrc') a"
expect "the draft is closed after apply" "'close/applied to dsrc'" srvsql "select ev || '/' || why a from plan_closes where plan = 'dsrc~me' order by id desc limit 1"
expect "a closed draft — apply again refused" "closed" r1 draft apply dsrc~me --yes
expect "a new draft after a closed one — the next name" "draft dsrc~me~2" r1 draft dsrc
A3='{"id":"103","email":"me-2@x.ru","name":"Dash"}'
expect "a key with a hyphen — own default name" "draft dsrc~me-2 " env PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A3" "$P" draft dsrc
r1 hanging --plain | grep -q "~" && bad "a draft in Hanging" || ok "no draft in Hanging"
r1 report --plan dsrc | grep -q "draft log entry" && bad "a draft log entry in the source report" || ok "a draft log entry is not in the report"
r1 report | grep -q "draft log entry" && bad "a draft log entry in the report" || ok "the report has no drafts"
expect "REST: draft — extra field 400" "400"          st -H @"$SKH" -H 'x-acting-user-id: 101' -H 'content-type: application/json' -d '{"as":"dsrc-x","db":"/etc/x"}' "$SURL/api/plans/dsrc/drafts"
expect "REST: diff — a draft of another source 404" "404" st -H @"$SKH" -H 'x-acting-user-id: 101' "$SURL/api/plans/srv/drafts/dsrc-try/diff"
expect "REST: draft drop"          '"closed":true'       curl -s -X DELETE -H @"$SKH" -H 'x-acting-user-id: 101' "$SURL/api/plans/dsrc/drafts/dsrc-try"
# a local draft of a server plan: edits locally, diff/apply against the current server
expect "draft --local"             "draft dsrc~local" r1 draft dsrc --local
expect "draft --local: the place is local" "'server/dsrc'" "$P" sql --plan dsrc~local "select draft_src || '/' || draft_of a from plans where name = 'dsrc~local'"
expect "a local draft is local" "recorded [local]" r1 log "probe" --plan dsrc~local --unplanned --why "$UW"
r1 add lk T "local edit" 1 --plan dsrc~local >/dev/null
r1 add sk T "server edit after the copy" 1 --plan dsrc >/dev/null
expect "draft diff of a local one — against the server" "add: lk" r1 draft diff dsrc~local
expect "draft diff of a local one — the current server" "erase (no events): sk" r1 draft diff dsrc~local
expect "draft drop"                "draft dsrc~local thrown away" r1 draft drop dsrc~local
expect "a thrown-away one is closed"      "'close/discarded'"     "$P" sql --plan dsrc~local "select ev || '/' || why a from plan_closes order by id desc limit 1"
r1 person zed "Zed" --shared >/dev/null; r1 set dsrc/sk --who zed >/dev/null
r1 draft dsrc --local >/dev/null
expect "draft --local: the server's assignee is created locally" "Zed" "$P" people
r1 add lk2 T "local edit 2" 1 --plan dsrc~local~2 >/dev/null
expect "draft apply of a local one to the server" "applied to dsrc" r1 draft apply dsrc~local~2 --yes --why "from a local draft"
expect "apply of a local one: the stage on the server" "lk2"          r1 ls --plan dsrc
srvsql "select name from plans" | grep -q "local" && bad "a local draft got to the server" || ok "a local draft did not get to the server"
# draft share: a read-only link to a server draft for anyone logged in who has it; --days 1…90; a new link revokes the previous one; --rm; the owner only
expect "draft share: no draft — usage"      "draft share <draft>"      r1 draft share
expect "draft share --days 0 — refused"      "an integer 1…90"         r1 draft share dsrc~me~2 --days 0
expect "draft share --days 91 — refused"     "an integer 1…90"         r1 draft share dsrc~me~2 --days 91
expect "draft share --days x — refused"      "an integer 1…90"         r1 draft share dsrc~me~2 --days x
expect "draft share --rm --days — refused"   "not for a revocation"    r1 draft share dsrc~me~2 --rm --days 3
expect "draft share: not a draft — refused"  "is not a draft"          r1 draft share dsrc
sh1="$(r1 draft share dsrc~me~2 2>&1)"
link1="$(printf '%s\n' "$sh1" | head -1)"; tok1="${link1##*/s/}"
case "$link1" in "$SURL/ui/s/"???????????????????????????????????????????) ok "draft share: the link is <page>/s/<token>";; *) bad "draft share: the link — $sh1";; esac
case "$sh1" in *"draft dsrc~me~2 of dsrc: read-only"*"until $(TZ=Europe/Moscow date -d '+14 days' +%Y-%m-%d)"*) ok "draft share: the expiry — 14 days";; *) bad "draft share: the expiry — $sh1";; esac
expect "draft share: the reader's view by the link"  '"draft":"dsrc~me~2"'  curl -s -H @"$SKH" -H 'x-acting-user-id: 102' "$SURL/api/share/$tok1"
expect "draft share: no identity — 401"      "401"                     st -H @"$SKH" "$SURL/api/share/$tok1"
expect "draft share: the draft itself stays 404 for the reader" "404"  st -H @"$SKH" -H 'x-acting-user-id: 102' "$SURL/api/plans/dsrc~me~2"
r2 plans --all | grep -q "dsrc~me~2" && bad "draft share: the shared draft is in the reader's plans" || ok "draft share: not in the reader's plans"
expect "draft share: the owner's plans — shared until" "shared until $(TZ=Europe/Moscow date -d '+14 days' +%Y-%m-%d)" r1 plans
expect "draft share: another account cannot share — the draft does not exist for it" "no plan dsrc~me~2" r2 draft share dsrc~me~2
expect "draft share: only the hash is stored"  "'n=1'"  srvsql "select 'n=' || count(*) a from draft_shares where token_hash = encode(sha256('$tok1'::bytea), 'hex')"
sh2="$(r1 draft share dsrc~me~2 --days 3 2>&1)"; tok2="$(printf '%s\n' "$sh2" | head -1)"; tok2="${tok2##*/s/}"
case "$sh2" in *"until $(TZ=Europe/Moscow date -d '+3 days' +%Y-%m-%d)"*"the previous link is revoked"*) ok "draft share --days 3: a new link revokes the previous one";; *) bad "draft share --days 3 — $sh2";; esac
expect "draft share: the previous link — 404" "404"  st -H @"$SKH" -H 'x-acting-user-id: 102' "$SURL/api/share/$tok1"
expect "draft share: the new link — 200"      "200"  st -H @"$SKH" -H 'x-acting-user-id: 102' "$SURL/api/share/$tok2"
expect "draft share --rm: not the owner — the draft does not exist for it" "no plan dsrc~me~2" r2 draft share dsrc~me~2 --rm
expect "draft share --rm"                     "the share link is revoked" r1 draft share dsrc~me~2 --rm
expect "draft share --rm: the link — 404"     "404"  st -H @"$SKH" -H 'x-acting-user-id: 102' "$SURL/api/share/$tok2"
expect "draft share --rm again"               "no active share link" r1 draft share dsrc~me~2 --rm
# a draft of a local plan without a server and without an account: <plan>~me in the same base; excluded from Hanging, /all and Done
DL_DB="$(newdb dl)"; dl() { PLAN_DB="$DL_DB" "$P" "$@"; }
dl init dl "Local source" >/dev/null; dl track T "Track" --plan dl >/dev/null; dl add a T "stage" 1 --plan dl >/dev/null
expect "draft locally"            "draft dl~me"      dl draft dl
expect "draft locally — the place"    "[local]"          dl draft dl --as dl-alt
dl start dl~me/a >/dev/null; dl review dl~me/a --why "a question in a draft: check that a draft never gets into the shared Hanging list on any event" >/dev/null
dl log "log entry in a draft" --plan dl~me --unplanned --why "$UW" >/dev/null
dl hanging --plain | grep -q "dl~me" && bad "a local draft in Hanging" || ok "a local draft does not hang"
dl report | grep -q "log entry in a draft" && bad "a local draft in the report" || ok "a local draft is not in the report"
dl add n T "new" 2 --plan dl~me >/dev/null
expect "draft diff locally"       "add: n"         dl draft diff dl~me
expect "draft apply locally"      "applied to dl"      dl draft apply dl~me --yes
expect "draft apply locally: the event did not go" '"status": "plan"' dl show dl/a
expect "draft --local without a server — refused" "PLAN_URL"   dl draft dl --local
expect "draft share of a local draft — refused: the server is needed" "a share link needs the server" dl draft share dl-alt
expect "draft drop locally"       "draft dl-alt thrown away" dl draft drop dl-alt
expect "draft drop again — refused" "is already closed"        dl draft drop dl-alt
# ── a read mirror (aiplan mirror): a copy of a server plan in the local base; loading more by cursor and uid, writes go to the server ──
# its own cache window ($T/rtm): the mirror's "unreachable" does not affect the checks below; another client of the server has its own base oth
mkdir -p "$T/rtm"
m1() { XDG_RUNTIME_DIR="$T/rtm" r1 "$@"; }
OTH_DB="$(newdb oth)"; o1() { PLAN_DB="$OTH_DB" r1 "$@"; }
cnt() { PLAN_DB="${3:-$PLAN_DB}" "$P" sql "select count(*) n from $1 where plan = 'srv'${2:+ and $2}" | grep -oE '[0-9]+' | tail -1; }
same() { local t; for t in events logs plan_closes; do [ "$(cnt $t)" = "$(cnt $t "" "$SRV_DB")" ] || { echo "$t: local $(cnt $t), server $(cnt $t "" "$SRV_DB")"; return 1; }; done; }
expect "mirror without a server — refused" "PLAN_URL"           "$P" mirror srv
expect "mirror: a local plan — refused" "exists in the local base" m1 mirror ex
expect "mirror: not on the server — refused" "no plan"     m1 mirror nope-x
expect "mirror"                    "mirror srv"         m1 mirror srv
expect "mirror again — refused"   "is already a mirror"         m1 mirror srv
expect "mirror: list"            "srv"                 m1 mirror
expect "mirror: list with the refresh date" "mirror as of 20" m1 mirror
why="$(same)" && ok "mirror: journals copied whole" || bad "mirror: $why"
au="select uid || '|' || at || '|' || coalesce(actor_user_id, '-') || '|' || coalesce(via, '-') || '|' || coalesce(actor_agent, '-') || '|' || recorded_at a from events where plan = 'srv' order by uid"
[ "$("$P" sql "$au")" = "$(PLAN_DB="$SRV_DB" "$P" sql "$au")" ] && ok "mirror: author, via, agent, at, recorded_at — the originals" || bad "mirror: event authors differ"
o1 log "new on the server" --plan srv --unplanned --why "$UW" >/dev/null
expect "reading the mirror — loaded" "new on the server"   m1 log --plan srv
m1 log --plan srv | grep -q "@local" && bad "mirror: log entry id with @local" || ok "mirror: log entry ids are the server's"
[ "$(m1 log --plan srv | grep "new on the server" | awk '{print $2}')" = "$(o1 log --plan srv | grep "new on the server" | awk '{print $2}')" ] && ok "mirror: log entry id as on the server" || bad "mirror: log entry id is not the server's"
n1=$(cnt logs); m1 ls --plan srv >/dev/null; m1 show srv/d >/dev/null
n2=$(cnt logs); [ "$n1" = "$n2" ] && ok "a repeated load without duplicates" || bad "duplicates: $n1 → $n2"
o1 add mz T "mirror stage" 1 --plan srv >/dev/null
expect "mirror: the structure is replaced" "mirror stage"      m1 ls --plan srv
o1 rebaseline --plan srv --why "a snapshot for the mirror" >/dev/null; m1 ls --plan srv >/dev/null
[ "$(cnt baselines)" = "$(cnt baselines "" "$SRV_DB")" ] && [ "$(cnt baselines)" -ge 1 ] && ok "mirror: baseline snapshots loaded" || bad "mirror: snapshots $(cnt baselines), on the server $(cnt baselines "" "$SRV_DB")"
"$P" check --plan srv 2>&1 | grep -q "no assignee" && bad "mirror: the server's assignees not created" || ok "mirror: the server's assignees created"
expect "a write to a mirrored one — to the server" "recorded [server]" m1 log "through the mirror" --plan srv --unplanned --why "$UW"
[ "$(cnt logs "text = 'through the mirror'")" = 1 ] && ok "a write through the mirror — in the copy at once" || bad "a write through the mirror: in the copy $(cnt logs "text = 'through the mirror'")"
expect "an event to a mirrored one — to the server" "recorded [server]" m1 start srv/mz
expect "an event through the mirror — in the copy" '"status": "progress"' "$P" show srv/mz
# event fixes through the mirror (1c): the write goes to the server, it is loaded into the copy by uid, a repeat does not duplicate
expect "event fix: mirror — the fix goes to the server" "recorded [server]" m1 fix srv/mz 1 --at "$(mskd -1)" --why "started yesterday"
m1 ls --plan srv >/dev/null
[ "$(cnt event_fixes)" = "$(cnt event_fixes "" "$SRV_DB")" ] && [ "$(cnt event_fixes)" -ge 1 ] && ok "event fix: mirror — the fix loaded by uid" || bad "event fix: mirror — fixes $(cnt event_fixes), on the server $(cnt event_fixes "" "$SRV_DB")"
expect "event fix: mirror — the \"was time\" footnote in the copy" "was " "$P" show srv/mz
o1 fix srv/mz 1 --annul --why "annulled on the server" >/dev/null; m1 ls --plan srv >/dev/null
expect "event fix: mirror — the server's fix is visible in the copy" "~~$(mskd -1) start~~" "$P" show srv/mz
n1=$(cnt event_fixes); m1 show srv/mz >/dev/null; m1 ls --plan srv >/dev/null; n2=$(cnt event_fixes)
[ "$n1" = "$n2" ] && ok "event fix: a repeated mirror load — fixes without duplicates" || bad "event fix: duplicate fixes: $n1 → $n2"
expect "event fix: a fix straight into the mirror — write to the server" "mirror" "$P" fix srv/mz 1 --annul --why "around it"
expect "a write to the mirror without a server — refused" "mirror of $SURL" "$P" log "x" --plan srv --unplanned --why "$UW"
expect "publish of a mirror — refused"   "mirror"             m1 publish srv
expect "plans: the mirror is marked"   "mirror as of"          "$P" plans
[ "$(m1 hanging --plain | grep -c '^srv/d	')" = 1 ] && ok "hanging: the mirror does not repeat the server line" || bad "hanging: srv/d — $(m1 hanging --plain | grep -c '^srv/d	') times"
rep_m="$(m1 report 2>&1)"
[ "$(printf '%s\n' "$rep_m" | grep -c 'through the mirror')" = 1 ] && ok "report: a mirror record is not counted twice" || bad "report: \"through the mirror\" — $(printf '%s\n' "$rep_m" | grep -c 'through the mirror') times: $rep_m"
"$P" hanging --plain | grep -q '^srv/d	' && ok "hanging without a server: the mirror in the local part" || bad "hanging without a server: no srv/d"
"$P" report | grep "through the mirror" | grep -q "@local" && bad "report without a server: mirror id with @local" || ok "report without a server: the mirror id is the server's"
fd="$("$P" feed --plan srv --ev log 2>/dev/null)"; case "$fd" in *"@local"*) bad "mirror feed: id with @local — $fd";; *"L-"*"through the mirror"*) ok "mirror feed: the log entry id is the server's";; *) bad "mirror feed: no record — $fd";; esac
# local serve: mirrors in the lists (mirror: true — the "mirrors" group), loading in the background (PLAN_MIRROR_MS instead of a minute)
lport=$(freeport); XDG_RUNTIME_DIR="$T/rtm" PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" PLAN_MIRROR_MS=300 "$P" serve --port "$lport" >/dev/null 2>"$T/lserve.err" & lpid=$!
ready "$lport" "$lpid" "local serve with mirrors"
curl -s "127.0.0.1:$lport/api/plans-index" | node -e 'let b="";process.stdin.on("data",d=>b+=d).on("end",()=>{const p=JSON.parse(b).find(x=>x.name==="srv");process.exit(p&&p.mirror===true&&p.owner===false?0:1)})' && ok "serve: the mirror in the plan list (mirror: true)" || bad "serve: no mirror srv in plans"
curl -s "127.0.0.1:$lport/api/all" | grep -q '"key":"srv"' && ok "serve: the mirror on \"All plans\"" || bad "serve: no mirror on /all"
o1 log "background load" --plan srv --unplanned --why "$UW" >/dev/null
got=0; for _ in $(seq 100); do curl -s "127.0.0.1:$lport/api/done?since=2020-01-01" | grep -q "background load" && { got=1; break; }; sleep 0.1; done
[ "$got" = 1 ] && ok "serve: the mirror loads in the background" || bad "serve: no background load — $(cat "$T/lserve.err")"
kill "$lpid" 2>/dev/null; wait "$lpid" 2>/dev/null
# remove and bring back: journal rows stay (triggers), the plan leaves the lists; a repeated mirror loads by cursor without duplicates
expect "mirror --rm (server is there)" "mirror srv removed"   m1 mirror --rm srv
expect "mirror --rm: the list is empty"  "no mirrors"          m1 mirror
"$P" plans | grep -q "^srv " && bad "a removed mirror in plans" || ok "a removed mirror is not in plans"
"$P" hanging --plain | grep -q '^srv/' && bad "a removed mirror in hanging" || ok "a removed mirror is not in hanging"
expect "a removed mirror: a write goes to the server" "recorded [server]" m1 log "after removal" --plan srv --unplanned --why "$UW"
expect "a removed mirror without a server — no plan" "the mirror is removed" "$P" ls --plan srv
expect "mirror: bring back a removed one"    "mirror srv brought back" m1 mirror srv
why="$(same)" && ok "a returned mirror loaded by uid without duplicates" || bad "returned: $why"
expect "returned: the record after removal is visible" "after removal" "$P" sql "select text from logs where plan = 'srv' and text = 'after removal'"
expect "mirror of a draft — refused"  "is not mirrored"       m1 mirror srv~x
# parallel reads of a mirror that has something to load (a new assignee on the server): begin immediate — they wait, not fail
r1 person np "New" --shared >/dev/null; o1 set srv/a --who np >/dev/null
pids=(); for n in $(seq 10); do ( m1 ls --plan srv > "$T/par$n.out" 2>&1; echo $? > "$T/par$n.rc" ) & pids+=($!); done; wait "${pids[@]}"
[ "$(cat "$T"/par*.rc | sort -u)" = 0 ] && ! grep -qi "locked\|at .*\.mjs" "$T"/par*.out && ok "10 parallel mirror reads — no \"database is locked\"" || bad "parallel reads: codes $(cat "$T"/par*.rc | tr '\n' ' ') — $(grep -hi "locked" "$T"/par*.out | head -2)"
# someone else's stage for --mine without a server: assignee bob2, the last event is the second account's
o1 add bx T "Bob's stage in the mirror" 1 --who bob2 --plan srv >/dev/null; PLAN_DB="$OTH_DB" r2 deployed srv/bx --at 2026-01-05 >/dev/null; m1 ls --plan srv >/dev/null
# access loss: the plan became invisible to the account (403/404) — a mark, out of the views; the copy only for explicit ls/show; a repeated mirror checks again
r1 init lostp "Access loss" --shared >/dev/null; r1 track T "Loss track" --plan lostp >/dev/null; r1 add a T "stage" 1 --plan lostp >/dev/null; r1 deployed lostp/a --at 2026-01-05 >/dev/null
m1 mirror lostp >/dev/null
"$P" hanging --plain | grep -q '^lostp/a	' && ok "mirror lostp in hanging" || bad "mirror lostp not in hanging"
# visibility/owner are changed around the CLI (dbx — the same SQL on both engines; owner_user_id is text, set as a string)
vis() { dbx "$SRV_DB" "update plans set visibility = '$1', owner_user_id = '$2' where name = 'lostp'"; }
vis private 999
out="$(m1 ls --plan lostp 2>&1)"
case "$out" in *"access lost"*"Loss track"*|*"Loss track"*"access lost"*) ok "access lost: ls — the copy with a mark";; *) bad "access lost: ls — $out";; esac
"$P" hanging --plain | grep -q '^lostp/' && bad "access lost: the mirror in hanging" || ok "access lost: the mirror left hanging"
expect "access lost: export — refused" "access to mirror lostp lost" m1 export --plan lostp
expect "access lost: show — the copy" '"title": "stage"' "$P" show lostp/a
expect "access lost: mirror — a mark" "access lost" m1 mirror
expect "access lost: plans — a mark" "access lost" "$P" plans
expect "access lost: mirror again — the server refuses" "no plan" m1 mirror lostp
vis shared 101
expect "access back: mirror again" "access restored" m1 mirror lostp
"$P" hanging --plain | grep -q '^lostp/a	' && ok "access back: in hanging again" || bad "access back: not in hanging"
expect "outcome: the old command name — a goal hint" "aiplan goal" "$P" outcome add "x" --metric m --base 1 --target 2 --better more
# ── goals above plans (20.11, plan-outcomes): CLI of the local base and the shared service, rights by goal, the REST boundary ──
# local base: the spec's calculation (405→0, point 295 → 27.2 %), a duplicate measurement, kinds, closing, stale, ratio, stage links
expect "outcome: add locally" "recorded [local]: G-1" "$P" goal add "Fewer errors" --metric errors_per_day --unit "errors" --base 405 --target 0 --better less
expect "outcome: measure — 27.2 %" "· 27.2 %" "$P" measure G-1 295 --source logs
expect "outcome: duplicate measurement — \"already recorded\", no new row" "already recorded [local]: G-1" "$P" measure G-1 295 --source logs
rcof 2 "outcome: a ratio measurement for a goal in values — code 2" "$P" measure G-1 10/21 --source x
expect "outcome: kinds — no denominator needed" "no denominator needed" "$P" measure G-1 10/21 --source x
expect "outcome: the base equals the goal — refused" "the base equals the goal" "$P" goal add "same meaning" --metric m --base 5 --target 5 --better more
expect "outcome: ratio — denominators together" "the denominator is given on the base and the goal together" "$P" goal add "bad ratio" --metric m --base 0/21 --target 21 --better more
expect "outcome: set without --reason — refused" "no --reason" "$P" goal set G-1 --target 0.5
# goal states (21.11, plan-goal-states): no more close — reach/cancel/pause/resume/reopen; measurements are accepted while paused
expect "goal states: close — refused with a reach/cancel hint" "there is no goal close any more" "$P" goal close G-1 --why "reached"
expect "goal states: reach before getting there — refused with the current percent" "now 27.2 %" "$P" goal reach G-1
expect "goal states: pause — paused" "G-1 paused" "$P" goal pause G-1 --why "waiting"
expect "goal states: pause without --why — refused" "no --why" "$P" goal pause G-1
expect "goal states: goals — a paused goal is visible and named" "paused" "$P" goals
expect "goal states: a measurement while paused is accepted" "290 errors" "$P" measure G-1 290 --source "while paused"
expect "goal states: resume — set again" "G-1 set" "$P" goal resume G-1 --why "back"
expect "goal states: resume of a set goal — refused" "goal resume only for a paused goal" "$P" goal resume G-1
expect "goal states: reopen of a set goal — refused" "nothing to reopen" "$P" goal reopen G-1 --why "nowhere"
expect "goal states: cancel — cancelled" "G-1 cancelled" "$P" goal cancel G-1 --why "changed our minds"
expect "goal states: cancel without --why — refused" "no --why" "$P" goal cancel G-1
expect "goal states: cancel of a cancelled one — refused" "cancel only for a set" "$P" goal cancel G-1 --why "again"
expect "goal states: a measurement of a cancelled one — reopen hint" "reopen G-1" "$P" measure G-1 300 --source x
expect "goal states: reopen — set again" "G-1 set again" "$P" goal reopen G-1 --why "the work is back"
expect "goal states: show — state history with reasons" "state " "$P" show G-1
expect "outcome: reopen — measuring is allowed again" "296 errors" "$P" measure G-1 296 --source "after reopen"
expect "outcome: add a ratio with every — G-2" "G-2" "$P" goal add "All hosts" --metric cabinet_share --base 0/21 --target 21/21 --better more --every 1
D3="$(node -e 'const d = new Date(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" }) + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 3); process.stdout.write(d.toISOString().slice(0, 10))')"
expect "outcome: measure --at in the past — 47.6 %" "47.6 %" "$P" measure G-2 10/21 --at "$D3" --source run
expect "outcome: stale — no measurement for 3 d" "no measurement 3 d" "$P" goals
expect "outcome: outcomes --json" '"kind":"outcomes"' "$P" goals --json
expect "outcome: show — owner" "owner" "$P" show G-1
expect "outcome: show — uid" "uid " "$P" show G-1
"$P" init ocp "Goals check" >/dev/null
"$P" track A "Track" --plan ocp >/dev/null
"$P" add s A "Stage for a goal" 1 --plan ocp >/dev/null
expect "outcome: link — the stage in show" "stage: ocp/s" sh -c "\"$P\" goal link G-1 ocp/s >/dev/null && \"$P\" show G-1"
expect "outcome: unlink" "stage unlinked ocp/s" "$P" goal unlink G-1 ocp/s --why "changed my mind"
# ── goal × pilot × Hanging (21.11, plan-outcomes group 2): a check metric is a goal point, goal rows, the stage panel ──
"$P" init ocg "Goal and pilot" >/dev/null
"$P" track A "Track" --plan ocg >/dev/null
"$P" add s A "Rollout" 1 --plan ocg >/dev/null
expect "goal links: add — G-3" "recorded [local]: G-3" "$P" goal add "Check goal" --metric pcheck --base 100 --target 0 --better less
expect "goal links: link — the stage in show" "stage: ocg/s" sh -c "\"$P\" goal link G-3 ocg/s >/dev/null && \"$P\" show G-3"
expect "goal links: pilot on a linked stage" "ocg/P-1" "$P" pilot ocg/s "wave 1" --where host-3 --criterion "no errors" --next 2027-01-31
expect "goal links: check --metric — a goal point" "goal point G-3: 40" "$P" check ocg/P-1 "first numbers" --metric pcheck=40
expect "goal links: a point with the check as source" "ocg/P-1" "$P" sql "select source from outcome_points"
out="$("$P" check ocg/P-1 "timer repeat" --metric pcheck=40 2>&1)"; case "$out" in *"goal point"*) bad "goal links: a repeated check — a second point: $out";; *check*) ok "goal links: a repeated check — no second point";; *) bad "goal links: a repeated check — output: $out";; esac
out="$("$P" check ocg/P-1 "a metric past the goal" --metric other=1 2>&1)"; case "$out" in *"goal point"*) bad "goal links: another metric name — a point: $out";; *) ok "goal links: a metric without a stage goal — no point";; esac
DUE="$(node -e 'const d = new Date(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" }) + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); process.stdout.write(d.toISOString().slice(0, 10))')"
expect "goal links: add with a past due date — G-4" "recorded [local]: G-4" "$P" goal add "Overdue" --metric late8 --base 0 --target 100 --better more --due "$DUE"
expect "goal links: hanging — stale goal G-2" "goal G-2: no measurement for 3 d." "$P" hanging
expect "goal links: hanging — late goal G-4" "goal G-4: due ${DUE:8:2}.${DUE:5:2} has passed, 0 %" "$P" hanging
expect "goal links: hanging --kind goal — goals only" "goals (2)" "$P" hanging --kind goal
want="$(printf 'G-2\tgoal\t%s\tAll hosts' "$D3")"; expect "goal links: hanging --plain — a goal row" "$want" "$P" hanging --plain
# ── goal units (20.11, plan-goal-units): CLI of the local base — --units, measuring --items from a file and stdin, show, skip/unskip, converting a goal ──
"$P" init ogu "Goal units" >/dev/null
"$P" track A "Track" --plan ogu >/dev/null
"$P" add c A "Rollout" 1 --plan ogu >/dev/null
expect "goal units: add --units — G-5" "recorded [local]: G-5" "$P" goal add "Roll out all hosts" --metric units_cab --unit "pcs" --units
expect "goal units: add --units with numbers — refused" "--base/--target/--better are not needed" "$P" goal add "bad" --metric m5u --units --base 1 --target 2 --better more
printf '[{"key":"cab-1","title":"Host 1","status":"done","item":"ogu/c"},{"key":"cab-2","title":"Host 2","status":"todo","item":"ogu/c"},{"key":"cab-3","status":"todo"}]' > "$T/units1.json"
printf '[{"key":"cab-1","title":"Host 1","status":"done","item":"ogu/c"},{"key":"cab-2","title":"Host 2","status":"done","item":"ogu/c"},{"key":"cab-3","status":"todo"},{"key":"cab-4","title":"Host 4","status":"todo"}]' > "$T/units2.json"
expect "goal units: measure --items file — k/N and percent" "33.3 %" "$P" measure G-5 --items "$T/units1.json" --at "$D3 10:00" --source run
expect "goal units: duplicate list — \"already recorded\"" "already recorded [local]: G-5" "$P" measure G-5 --items "$T/units1.json" --at "$D3 10:00" --source run
# converting a "number, less is better" goal into a list (G-2 hash: 45 tables with processed_at → 0): k/N by done, more is better, 9 of 45 is 20 %
# the goal address comes from the output of add itself (not by rereading goals --json: an add broken by a transient went silently to /dev/null,
# GPA became empty and three cascading FAILs followed without a cause); "database is locked" — retry, the plan convention ("locked — retry")
GP=""; for _ in 1 2 3; do GP="$("$P" goal add "No dataset writes processed_at" --metric tables_pa --unit "tables" --base 45 --base-at 2026-10-30 --target 0 --better less 2>&1)" && break; case "$GP" in *"database is locked"*) sleep 0.5;; *) break;; esac; done
GPA="$(printf '%s\n' "$GP" | sed -n 's/^recorded \[local\]: \(G-[0-9][0-9]*\).*/\1/p')"
[ -n "$GPA" ] || bad "goal units: add tables_pa — output: $GP"
"$P" measure "$GPA" 36 --source census >/dev/null
expect "goal units: converting a \"less is better\" number into a list" "kind → unit list" "$P" goal set "$GPA" --units --reason "convert to a list"
node -e 'console.log(JSON.stringify(Array.from({length:45},(_,i)=>({key:"t"+i,status:i<9?"done":"todo"}))))' > "$T/pa45.json"
expect "goal units: after converting — 9/45, 20 %" "9/45 tables" "$P" measure "$GPA" --items "$T/pa45.json" --source collector
expect "goal units: after converting — a number is refused" "unit list" "$P" measure "$GPA" 30 --source by-hand
rcof 2 "goal units: a number for such a goal — code 2" "$P" measure G-5 5 --source x
expect "goal units: a number — refused with an --items hint" "goal G-5 has a unit list: aiplan measure G-5 --items" "$P" measure G-5 5 --source x
printf '[{"key":"z","status":"todo","item":"ogu/nope"}]' > "$T/units-bad.json"
expect "goal units: an unknown stage — refused with the list" "unknown stage — ogu/nope" "$P" measure G-5 --items "$T/units-bad.json" --source x
expect "goal units: show — remaining only undone (2 of 3)" "remaining 2:" "$P" show G-5
"$P" show G-5 | grep -q "^remaining 3:" && bad "goal units: show — a done unit in \"remaining\"" || ok "goal units: show — a done unit is not in \"remaining\""
expect "goal units: show — a unit with a stage" "cab-2 — Host 2 · stage ogu/c" "$P" show G-5
expect "goal units: show — a unit without a stage" "cab-3 · no stage" "$P" show G-5
expect "goal units: show — the shift has nothing to compare with" "nothing to compare with" "$P" show G-5
expect "goal units: measure the second list — 2/4" "· 50 %" "$P" measure G-5 --items "$T/units2.json" --source "run today"
expect "goal units: measure --items - — stdin" "2/4" sh -c "cat '$T/units2.json' | \"$P\" measure G-5 --items - --source stdin-run"
expect "goal units: show — shift over a day" "shift over a day: +done 1 · returned 0 · new 1 · removed 0" "$P" show G-5
expect "goal units: skip — the unit left N" "unit cab-3 skipped — archived host · remaining 2/3" "$P" goal skip G-5 cab-3 --why "archived host"
expect "goal units: repeated skip — already skipped" "is already skipped" "$P" goal skip G-5 cab-3 --why "again"
expect "goal units: skip without --why — refused" "no --why" "$P" goal skip G-5 cab-2
expect "goal units: skip — a key outside the last list" "is not in the last list" "$P" goal skip G-5 "no-such" --why "x"
expect "goal units: show — skipped with the reason" "skipped 1: cab-3 (archived host)" "$P" show G-5
expect "goal units: unskip — back in work" "unit cab-3 back in work · remaining 2/4" "$P" goal unskip G-5 cab-3
expect "goal units: set --units — a numeric goal converted" "kind → unit list" "$P" goal set G-1 --units --reason "moved to units"
expect "goal units: converting — the old point stays" "296 — after reopen" "$P" show G-1
expect "goal units: a number for a converted goal — refused" "goal G-1 has a unit list: aiplan measure G-1 --items" "$P" measure G-1 290 --source x
expect "goal units: skip of an ordinary goal — refused" "is not a unit list" "$P" goal skip G-2 cab-1 --why "x"
# shared service: the write place [server], measuring — anyone, amending — only the owner (code 3), linking — whoever writes events
expect "outcome: remote add — [server]" "recorded [server]: G-1" r1 goal add "Server goal" --metric m1 --base 10 --target 20 --better more
expect "outcome: r2 measure — anyone signed in" "recorded [server]: G-1" r2 measure G-1 12 --source bob
expect "outcome: r2 set — only the goal owner" "is only for the goal owner" r2 goal set G-1 --target 30 --reason "not mine"
rcof 3 "outcome: r2 set — code 3" r2 goal set G-1 --target 30 --reason "not mine"
r1 add ocs T "Stage for a goal" 1 --plan srv >/dev/null
expect "outcome: r2 link — writes the plan's events" "stage linked srv/ocs" r2 goal link G-1 srv/ocs
expect "outcome: link to an invisible plan — no plan" "no plan priv1" r2 goal link G-1 priv1/x
expect "goal states: r1 close — refused by the core" "there is no goal close any more" r1 goal close G-1 --why "done"
expect "goal states: r1 cancel — cancelled" "G-1 cancelled" r1 goal cancel G-1 --why "done"
expect "outcome: a measurement of a cancelled one on the server — refused" "reopen" r2 measure G-1 13 --source x
expect "goal states: goals --all — a cancelled one is visible" "cancelled" r1 goals --all
expect "goal states: goals by default — no cancelled one" "no set or paused goals" r1 goals
expect "goal states: server: a cancel mark in the state journal" "'1'" srvsql "select count(*) || '' a from outcome_state_marks where ev = 'cancel'"
expect "goal states: server: no new old-style close" "'0'" srvsql "select count(*) || '' a from outcome_marks where ev = 'close'"
expect "outcome: REST GET — the view envelope" '"kind":"outcomes"' curl -s "${HS1[@]}" "$SURL/api/outcomes"
expect "outcome: REST — extra field 400" "400" st -H @"$SKH" -H 'x-acting-user-id: 101' "${J[@]}" -d '{"title":"x","metric":"m","base":1,"target":2,"better":"more","evil":1}' "$SURL/api/outcomes"
expect "outcome: REST — the extra field is named" "extra fields" curl -s -H @"$SKH" -H 'x-acting-user-id: 101' "${J[@]}" -d '{"title":"x","metric":"m","base":1,"target":2,"better":"more","evil":1}' "$SURL/api/outcomes"
expect "outcome: REST — G-0 in the path 400" "400" st "${HS1[@]}" "$SURL/api/outcomes/G-0"
expect "outcome: REST — close someone else's 403" "403" st -X POST "${HS2[@]}" "${J[@]}" -d '{"why":"not mine"}' "$SURL/api/outcomes/G-1/close"
expect "goal states: REST pause of a cancelled one — 409" "409" st -X POST "${HS1[@]}" "${J[@]}" -d '{"why":"window"}' "$SURL/api/outcomes/G-1/pause"
expect "goal states: REST reopen — set again" '"state":"set"' curl -s -X POST "${HS1[@]}" "${J[@]}" -d '{"why":"back"}' "$SURL/api/outcomes/G-1/reopen"
expect "goal states: REST pause — paused" '"state":"paused"' curl -s -X POST "${HS1[@]}" "${J[@]}" -d '{"why":"waiting"}' "$SURL/api/outcomes/G-1/pause"
expect "goal states: REST pause without why — 400" "400" st -X POST "${HS1[@]}" "${J[@]}" -d '{}' "$SURL/api/outcomes/G-1/pause"
expect "goal states: REST resume with a due date — set and due" '"due":"2027-01-31"' curl -s -X POST "${HS1[@]}" "${J[@]}" -d '{"due":"2027-01-31","why":"back"}' "$SURL/api/outcomes/G-1/resume"
expect "goal states: REST reach of someone else's goal — 403" "403" st -X POST "${HS2[@]}" "${J[@]}" -d '{"why":"not mine"}' "$SURL/api/outcomes/G-1/reach"
expect "goal states: REST reach of a goal without measurements — refused with a number" "the goal is not reached" curl -s -X POST "${HS1[@]}" "${J[@]}" -d '{"why":"too early"}' "$SURL/api/outcomes/G-1/reach"
expect "goal states: goals by default — the returned one is visible" "G-1" r1 goals
# Hanging of goals on the shared service: the stale row is the owner's (--mine), another account does not have it; --plain — the contract G-<n><TAB>goal
r1 goal add "Hanging goal" --metric hang1 --base 100 --target 0 --better less --every 1 >/dev/null
r1 measure G-2 90 --at "$D3" --source back >/dev/null
want="$(printf 'G-2\tgoal\t%s\tHanging goal' "$D3")"; mine="$(r1 hanging --plain --mine 2>/dev/null)"; case "$mine" in *"$want"*) ok "goal links: r1 --mine — own hanging goal in --plain";; *) bad "goal links: r1 --mine — no goal row: $mine";; esac
mine2="$(r2 hanging --plain --mine 2>/dev/null)"; case "$mine2" in *"Hanging goal"*) bad "goal links: r2 --mine — someone else's goal hangs: $mine2";; *) ok "goal links: someone else's goal is not in the neighbour's --mine";; esac
expect "goal links: r1 hanging --mine --kind goal — the goals section" "goals (" r1 hanging --kind goal --mine
# goal units (20.11, plan-goal-units) on the shared service: measure --items — anyone, skip/unskip — only the owner (CLI and REST)
printf '[{"key":"cab-1","title":"Host 1","status":"done","item":"srv/ocs"},{"key":"cab-2","status":"todo"}]' > "$T/sunits.json"
expect "goal units: r1 add --units — [server]" "recorded [server]: G-3" r1 goal add "Server units" --metric sunits --units
expect "goal units: r2 measure --items — anyone signed in" "recorded [server]: G-3" r2 measure G-3 --items "$T/sunits.json" --source bob
expect "goal units: REST measure items — k/N" '"value":1,"total":2' curl -s -X POST "${HS2[@]}" "${J[@]}" -d '{"items":[{"key":"cab-1","status":"done"},{"key":"cab-2","status":"todo"}],"source":"rest-run"}' "$SURL/api/outcomes/G-3/points"
expect "goal units: REST items — extra field 400" "400" st -X POST "${HS1[@]}" "${J[@]}" -d '{"items":[{"key":"z","status":"todo","evil":1}],"source":"x"}' "$SURL/api/outcomes/G-3/points"
expect "goal units: r1 skip — the unit left N" "unit cab-2 skipped — host frozen · remaining 1/1" r1 goal skip G-3 cab-2 --why "host frozen"
expect "goal units: r2 skip — only the goal owner" "is only for the goal owner" r2 goal skip G-3 cab-1 --why "not mine"
rcof 3 "goal units: r2 skip — code 3" r2 goal skip G-3 cab-1 --why "not mine"
expect "goal units: r2 unskip — only the owner" "is only for the goal owner" r2 goal unskip G-3 cab-2
expect "goal units: r1 unskip — back" "back in work · remaining 1/2" r1 goal unskip G-3 cab-2
expect "goal units: REST skip of someone else's — 403" "403" st -X POST "${HS2[@]}" "${J[@]}" -d '{"key":"cab-1","why":"not mine"}' "$SURL/api/outcomes/G-3/skip"
expect "goal units: REST skip — ok for the owner" '"skipped":true' curl -s -X POST "${HS1[@]}" "${J[@]}" -d '{"key":"cab-1","why":"frozen"}' "$SURL/api/outcomes/G-3/skip"
expect "goal units: REST unskip — ok for the owner" '"unskipped":true' curl -s -X POST "${HS1[@]}" "${J[@]}" -d '{"key":"cab-1"}' "$SURL/api/outcomes/G-3/unskip"
expect "goal units: REST skip without why — 400" "400" st -X POST "${HS1[@]}" "${J[@]}" -d '{"key":"cab-2"}' "$SURL/api/outcomes/G-3/skip"
kill "$spid" 2>/dev/null; wait "$spid" 2>/dev/null
m1 hanging >/dev/null 2>&1 # another command opens the "unreachable" window — the mirror mark is printed anyway
out="$(m1 ls --plan srv 2>&1)"
case "$out" in *"mirror as of"*"Track"*|*"Track"*"mirror as of"*) ok "the server is down — reading the mirror";; *) bad "the server is down — reading the mirror: $out";; esac
mine="$(timeout 5 env XDG_RUNTIME_DIR="$T/rtm" PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" hanging --plain --mine 2>/dev/null)"
case "$mine" in *"srv/bx	"*) bad "the server is down — hanging --mine: someone else's mirror stage — $mine";; *"srv/d	owner"*) ok "the server is down — hanging --mine: only own in the mirror";; *) bad "the server is down — hanging --mine: no own srv/d — $mine";; esac
expect "the server is down — hanging without --mine: others' in the mirror are visible" "srv/bx	observe" m1 hanging --plain
[ -z "$(m1 ls --plan srv 2>&1 >/dev/null)" ] && ok "the server is down — one mirror mark per window" || bad "the server is down — the mark repeated"
expect "the server is down — a write refused" "unreachable"   m1 log "x" --plan srv --unplanned --why "$UW"
expect "mirror --rm"               "mirror srv removed"   "$P" mirror --rm srv
expect "the server is down — an explicit refusal"  "unreachable"   r1 log "z" --plan srv --unplanned --why "$UW"
rcof 2 "the server is down — code 2" r1 log "z" --plan srv --unplanned --why "$UW"
expect "the server is down — a local plan is writable" "recorded [local]" r1 log "w" --plan ex --unplanned --why "$UW"
out="$(r1 hanging 2>&1)"; rc=$?
[ "$rc" = 0 ] && case "$out" in *"server part skipped"*) true;; *) false;; esac && case "$out" in *"── local ──"*) true;; *) false;; esac && ok "the server is down — hanging: local, one warning, code 0" || bad "the server is down — hanging $rc: $out"
# the cost of the route check: the server accepts the connection and stays silent. One command per cache window (60 s) pays the timeout, one warning;
# a plan that is not local is not decided by the cache — a live request and an explicit refusal; hanging (the hook) — no longer than 3 s of the server part
bport=$(freeport)
node -e 'require("node:net").createServer(() => {}).listen(Number(process.argv[1]), "127.0.0.1")' "$bport" & bpid=$!
ready "$bport" "$bpid" "silent server"
mkdir -p "$T/rt2"
bh() { XDG_RUNTIME_DIR="${BH_RT:-$T/rt2}" PLAN_URL="http://127.0.0.1:$bport" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
# the threshold comes from the cost of the same 5 commands without a server on this machine (a slow CI runner went over an absolute 4 s): the route timeout (2 s) —
# once per cache window, plus a margin; without the cache 5 timeouts would give ≥ base + 10 s
t0=$(date +%s%N); for n in 1 2 3 4 5; do PLAN_URL= "$P" ls --plan ex >/dev/null 2>&1; done; t1=$(date +%s%N); base=$(( (t1 - t0) / 1000000 )); lim=$(( base + 3500 ))
t0=$(date +%s%N); for n in 1 2 3 4 5; do bh ls --plan ex > "$T/bh$n.out" 2>&1; done; t1=$(date +%s%N); ms=$(( (t1 - t0) / 1000000 ))
[ "$ms" -lt "$lim" ] && ok "silent server: 5 local commands in $ms ms (< $lim: without a server $base + one timeout)" || bad "silent server: 5 local commands — $ms ms (threshold $lim, without a server $base)"
[ "$(cat "$T"/bh?.out | grep -c "server not checked")" = 1 ] && ok "silent server: one warning per window" || bad "silent server: warnings $(cat "$T"/bh?.out | grep -c "server not checked")"
grep -q "timeout 2 s" "$T/bh1.out" && ok "silent server: \"timeout N s\", not an exception name" || bad "silent server: $(cat "$T/bh1.out")"
grep -q "Track B" "$T/bh5.out" && ok "silent server: the local command worked" || bad "silent server: ls — $(cat "$T/bh5.out")"
expect "silent server: a non-local plan — a live request, refused" "unreachable" bh log "x" --plan nope --unplanned --why "$UW"
ONE_DB="$(newdb one)"; PLAN_DB="$ONE_DB" "$P" init solo "Solo" >/dev/null; PLAN_DB="$ONE_DB" "$P" track T "Solo track" --plan solo >/dev/null
PLAN_DB="$ONE_DB" "$P" add a T "stage" 1 --plan solo >/dev/null
t0=$(date +%s%N); for n in 1 2 3 4 5; do BH_RT="$T/rt5" PLAN_DB="$ONE_DB" bh ls > "$T/bhn$n.out" 2>&1; done; t1=$(date +%s%N); ms=$(( (t1 - t0) / 1000000 ))
[ "$ms" -lt "$lim" ] && ok "silent server: 5 commands without --plan in $ms ms (< $lim)" || bad "silent server without --plan — $ms ms (threshold $lim, without a server $base)"
[ "$(cat "$T"/bhn?.out | grep -c "server not checked")" = 1 ] && ok "silent server without --plan: one warning" || bad "without --plan: warnings $(cat "$T"/bhn?.out | grep -c "server not checked")"
grep -q "Solo track" "$T/bhn5.out" && ok "silent server without --plan: the default plan is local" || bad "without --plan: $(cat "$T/bhn5.out")"
expect "init in the \"unreachable\" window — the name is not checked" "name loc2 not checked on the server" env XDG_RUNTIME_DIR="$T/rt5" PLAN_DB="$(newdb loc2)" PLAN_URL="http://127.0.0.1:$bport" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" init loc2 "Second"
expect "XDG_RUNTIME_DIR is created" "server not checked" env XDG_RUNTIME_DIR="$T/rt-new/sub" PLAN_DB="$ONE_DB" PLAN_URL="http://127.0.0.1:$bport" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" ls --plan solo
[ -d "$T/rt-new/sub" ] && [ "$(stat -c %a "$T/rt-new/sub")" = 700 ] && ls "$T/rt-new/sub" | grep -q "^plan.names." && ok "XDG_RUNTIME_DIR: created 0700, the cache written" || bad "XDG_RUNTIME_DIR: $(ls -la "$T/rt-new/sub" 2>&1)"
t0=$(date +%s%N); out="$(timeout 5 env XDG_RUNTIME_DIR="$T/rt3" PLAN_URL="http://127.0.0.1:$bport" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" hanging --kind observe --plain --mine 2>&1)"; rc=$?; t1=$(date +%s%N)
[ "$rc" = 0 ] && [ $(( (t1 - t0) / 1000000 )) -lt 4500 ] && case "$out" in *"timeout 3 s"*) true;; *) false;; esac && case "$out" in *"ex/b	observe"*) true;; *) false;; esac && ok "silent server: hanging — local and a warning within 3 s, code 0" || bad "silent server: hanging rc $rc in $(( (t1 - t0) / 1000000 )) ms: $out"
kill "$bpid" 2>/dev/null; wait "$bpid" 2>/dev/null
# ── chat bridge (plan-chat-answer): a separate key PLAN_BRIDGE_KEY on the shared service — the chat bridge answers questions for the addressee.
# Identity only from the directory by x-bridge-user-email (email case-insensitive, a person with a gateway account), routes — an allow
# list (questions), the write is via chat; x-acting-*, x-plan-via, x-plan-agent are ignored in the bridge branch ──
CBKEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; CBRIDGE="b$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
CBKH="$T/cbkey.h"; BRH="$T/cbbridge.h"; (umask 077; printf 'x-service-key: %s\n' "$CBKEY" > "$CBKH"; printf 'x-bridge-key: %s\n' "$CBRIDGE" > "$BRH")
expect "chat bridge: a short PLAN_BRIDGE_KEY — the service does not start" "PLAN_BRIDGE_KEY" env PLAN_DB="$(newdb cb0)" PLAN_SERVICE_KEY="$CBKEY" PLAN_BRIDGE_KEY="too-short-for-bridge" "$P" serve --shared --port 1
CB_DB="$(newdb cb)"
cbport=$(freeport); PLAN_DB="$CB_DB" PLAN_SERVICE_KEY="$CBKEY" PLAN_BRIDGE_KEY="$CBRIDGE" "$P" serve --shared --port "$cbport" >/dev/null 2>"$T/cb.err" & cbpid=$!
ready "$cbport" "$cbpid" "serve --shared (chat bridge)"
CBU="http://127.0.0.1:$cbport"
cbsql() { PLAN_DB="$CB_DB" "$P" sql "$@"; }
cbget() { curl -s -H @"$BRH" -H "x-bridge-user-email: $1" "${@:2}"; }
cbst() { curl -s -o /dev/null -w '%{http_code}' -H @"$BRH" -H "x-bridge-user-email: $1" "${@:2}"; }
# service people are created by signing in through the gateway (withActor): ivan is the plan owner, olga the addressee, eva an outsider
curl -s -H @"$CBKH" -H 'x-acting-user-id: 101' -H 'x-acting-user-email: ivan@x.ru' "$CBU/api/me" >/dev/null
expect "chat bridge: the addressee in the directory" '"key":"olga"' curl -s -H @"$CBKH" -H 'x-acting-user-id: 102' -H 'x-acting-user-email: olga@x.ru' -H 'x-acting-user-name: Olga' "$CBU/api/me"
curl -s -H @"$CBKH" -H 'x-acting-user-id: 103' -H 'x-acting-user-email: eva@x.ru' "$CBU/api/me" >/dev/null
curl -s -H @"$CBKH" -H 'x-acting-user-id: 101' -H 'x-acting-user-email: ivan@x.ru' "${J[@]}" -d '{"name":"cb","title":"Chat bridge"}' "$CBU/api/plans" >/dev/null
QT="a question to Olga: ship the release on Saturday or wait for Monday, recommendation — Saturday, waiting costs a working day"
expect "chat bridge: a question to the addressee is created" '"id":"cb/Q-1"' curl -s -H @"$CBKH" -H 'x-acting-user-id: 101' -H 'x-acting-user-email: ivan@x.ru' "${J[@]}" -d "{\"text\":\"$QT\",\"to\":\"olga\"}" "$CBU/api/plans/cb/questions"
expect "chat bridge: a second question to the addressee" '"id":"cb/Q-2"' curl -s -H @"$CBKH" -H 'x-acting-user-id: 101' -H 'x-acting-user-email: ivan@x.ru' "${J[@]}" -d "{\"text\":\"$QT, the second is about a rollback\", \"to\":\"olga\"}" "$CBU/api/plans/cb/questions"
# the directory has an agent with an email and a person without a gateway account: the bridge must not answer for either
dbx "$CB_DB" "insert into people (key, name, sort, kind, email, account_id) values ('bot','Bot',97,'agent','bot@x.ru','901'),('noacc','No account',98,'human','noacc@x.ru',null)"
expect "chat bridge: the addressee answers through the bridge — answered" '"state":"answered"' cbget olga@x.ru -X POST "${J[@]}" -d '{"text":"we ship on Saturday"}' "$CBU/api/plans/cb/questions/Q-1/answer"
expect "chat bridge: journal — the addressee's account, via chat" "'102/chat'" cbsql "select actor_user_id || '/' || via a from question_events where ev = 'answer' order by id desc limit 1"
expect "chat bridge: show — the \"via chat\" label" "Olga · via chat" env PLAN_DB="$CB_DB" "$P" show cb/Q-1
# x-acting-*, x-plan-via, x-plan-agent are ignored in the bridge branch: the identity is the email, via is chat
expect "chat bridge: x-acting-* ignored — olga answers" '"state":"answered"' curl -s -H @"$BRH" -H 'x-bridge-user-email: olga@x.ru' -H 'x-acting-user-id: 101' -H 'x-acting-user-email: ivan@x.ru' -H 'x-plan-via: cli' -H 'x-plan-agent: claude' "${J[@]}" -d '{"text":"we wait for Monday"}' "$CBU/api/plans/cb/questions/Q-2/answer"
expect "chat bridge: the second answer's journal — olga and chat again" "'102/chat'" cbsql "select actor_user_id || '/' || via a from question_events where ev = 'answer' order by id desc limit 1"
# an outsider (not the addressee) — 403 from the core, the journal untouched
n0=$(cbsql "select count(*) from question_events" | grep -oE '[0-9]+' | tail -1)
expect "chat bridge: not the addressee — 403" "403" cbst eva@x.ru -X POST "${J[@]}" -d '{"text":"I decide for Olga"}' "$CBU/api/plans/cb/questions/Q-1/answer"
[ "$(cbsql "select count(*) from question_events" | grep -oE '[0-9]+' | tail -1)" = "$n0" ] && ok "chat bridge: not the addressee — the journal untouched" || bad "chat bridge: not the addressee wrote to the journal"
# allow list: questions are allowed, the rest is "not available to the bridge"
expect "chat bridge: the question list — allowed" '"kind":"questions"' cbget olga@x.ru "$CBU/api/questions"
expect "chat bridge: a question view — allowed" '"id":"cb/Q-1"' cbget olga@x.ru "$CBU/api/plans/cb/questions/Q-1"
expect "chat bridge: the email in another case — the same identity" "200" cbst OLGA@X.RU "$CBU/api/plans/cb/questions/Q-1"
expect "chat bridge: another route (a plan) — 403" "403" cbst olga@x.ru "$CBU/api/plans/cb"
expect "chat bridge: another route — the text \"not available to the bridge\"" "not available to the bridge" cbget olga@x.ru "$CBU/api/plans/cb"
expect "chat bridge: the plan list route — 403" "403" cbst olga@x.ru "$CBU/api/plans"
expect "chat bridge: the page shell — 403" "403" cbst olga@x.ru "$CBU/ui/p/cb"
expect "chat bridge: creating a question by the bridge — 403" "403" cbst olga@x.ru -X POST "${J[@]}" -d "{\"text\":\"$QT\"}" "$CBU/api/plans/cb/questions"
expect "chat bridge: an event fix by the bridge — 403" "403" cbst olga@x.ru -X POST "${J[@]}" -d '{"ev":"annul","why":"x"}' "$CBU/api/plans/cb/items/q/events/00000000-0000-4000-8000-000000000000/fix"
expect "chat bridge: an event fix — the text \"not available to the bridge\"" "not available to the bridge" cbget olga@x.ru -X POST "${J[@]}" -d '{"ev":"annul","why":"x"}' "$CBU/api/plans/cb/items/q/events/00000000-0000-4000-8000-000000000000/fix"
# identity only from the directory: an unknown email, an agent, a person without an account, an empty header — 403 "no account", the domain is not disclosed
expect "chat bridge: an unknown email — 403 \"no account\"" "bridge: no account with this email" cbget nosuch@x.ru "$CBU/api/questions"
out="$(cbget nosuch@x.ru "$CBU/api/questions")"; case "$out" in *"@"*) bad "chat bridge: the refusal discloses the email: $out";; *) ok "chat bridge: the refusal does not print the email";; esac
expect "chat bridge: a directory agent — not a bridge identity" "403" cbst bot@x.ru "$CBU/api/questions"
expect "chat bridge: a person without a gateway account — 403" "403" cbst noacc@x.ru "$CBU/api/questions"
expect "chat bridge: without x-bridge-user-email — 403 \"no account\"" "403" curl -s -o /dev/null -w '%{http_code}' -H @"$BRH" "$CBU/api/questions"
# keys: a wrong bridge key — 401 (not the bridge branch), a service without PLAN_BRIDGE_KEY — bridge headers give 401, the service key — as before
expect "chat bridge: a wrong x-bridge-key — 401" "401" curl -s -o /dev/null -w '%{http_code}' -H "x-bridge-key: not-the-key-not-the-key-not!" -H 'x-bridge-user-email: olga@x.ru' "$CBU/api/questions"
expect "chat bridge: the service key — routes as before" "200" st -H @"$CBKH" -H 'x-acting-user-id: 101' "$CBU/api/plans"
cb2port=$(freeport); PLAN_DB="$(newdb cb2)" PLAN_SERVICE_KEY="$CBKEY" "$P" serve --shared --port "$cb2port" >/dev/null 2>"$T/cb2.err" & cb2pid=$!
ready "$cb2port" "$cb2pid" "serve --shared (no bridge key)"
expect "chat bridge: a service without PLAN_BRIDGE_KEY — bridge headers 401" "401" curl -s -o /dev/null -w '%{http_code}' -H @"$BRH" -H 'x-bridge-user-email: olga@x.ru' "http://127.0.0.1:$cb2port/api/questions"
kill "$cb2pid" 2>/dev/null; wait "$cb2pid" 2>/dev/null
kill "$cbpid" 2>/dev/null; wait "$cbpid" 2>/dev/null
# ── access list (plan-access): access to the service — the mode and the list in the plan base (access_marks on/off, access_grants grant/revoke), not env
# and not the gateway's user list. No mode records — off, the gateway lets in. On: a granted id or the admin role;
# others get 403 before any route (and before a people row is created). Changing the mode and the list — admin only ──
ACKEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; ACBR="b$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
ACKH="$T/ackey.h"; ACBH="$T/acbridge.h"; (umask 077; printf 'x-service-key: %s\n' "$ACKEY" > "$ACKH"; printf 'x-bridge-key: %s\n' "$ACBR" > "$ACBH")
acst() { curl -s -o /dev/null -w '%{http_code}' -H @"$ACKH" "$@"; }
AC_DB="$(newdb ac)"
acport=$(freeport); PLAN_DB="$AC_DB" PLAN_SERVICE_KEY="$ACKEY" PLAN_BRIDGE_KEY="$ACBR" "$P" serve --shared --port "$acport" >/dev/null 2>"$T/ac.err" & acpid=$!
ready "$acport" "$acpid" "serve --shared (access)"; ACU="http://127.0.0.1:$acport"
acsql() { node "$here/lib/pgdb.mjs" rows "$AC_DB" "$1"; } # access journal checks — a JSON array of rows, one output on both engines
acr() { PLAN_URL="$ACU" PLAN_SERVICE_KEY="$ACKEY" PLAN_REMOTE_ACTOR='{"id":"103","email":"adm@x.ru","roles":["admin"]}' "$P" "$@"; }
acu() { PLAN_URL="$ACU" PLAN_SERVICE_KEY="$ACKEY" PLAN_REMOTE_ACTOR='{"id":"101","email":"ivan@x.ru"}' "$P" "$@"; }
# off by default: any gateway account passes
expect "access list: off by default — any gateway account passes" "200" acst -H 'x-acting-user-id: 102' -H 'x-acting-user-email: olga@x.ru' "$ACU/api/plans"
# ivan (101) is created in the directory with an email on the first sign-in — the chat bridge below knows him by it
expect "access list: off by default — ivan signs in" "200" acst -H 'x-acting-user-id: 101' -H 'x-acting-user-email: ivan@x.ru' "$ACU/api/plans"
expect "access list: off by default — ls shows the mode" "mode [server]: off" acr access ls
# granting before switching on — the list is ready in advance
expect "access list: admin grants through the CLI [server]" "recorded [server]: access granted: 101" acr access add 101 --why "seed from the old gateway list"
expect "access list: a repeated grant — no record" "already granted: 101" acr access add 101 --why "once more"
expect "access list: add without --why — refused" "--why" acr access add 107
expect "access list: non-admin cannot grant (403)" "403" acst -H 'x-acting-user-id: 101' "${J[@]}" -X POST -d '{"ids":["102"],"why":"to myself"}' "$ACU/api/access/grant"
expect "access list: non-admin cannot switch on (403)" "403" acst -H 'x-acting-user-id: 101' "${J[@]}" -X POST -d '{"why":"myself"}' "$ACU/api/access/on"
expect "access list: non-admin CLI on — refused" "no rights: access to plan" acu access on --why "myself"
expect "access list: the body is an allow list" "400" acst -H 'x-acting-user-id: 103' -H 'x-acting-roles: admin' "${J[@]}" -X POST -d '{"ids":["102"],"why":"x","extra":1}' "$ACU/api/access/grant"
expect "access list: id — an account id string" "400" acst -H 'x-acting-user-id: 103' -H 'x-acting-roles: admin' "${J[@]}" -X POST -d '{"ids":["10 2!"],"why":"x"}' "$ACU/api/access/grant"
expect "access list: on without --why — refused" "--why" acr access on
expect "access list: admin switches on" "recorded [server]: access mode on" acr access on --why "access by the list in the base"
expect "access list: a repeated on — no record" "mode already on" acr access on --why "once more"
expect "access list: /healthz without an identity — as before" "200" curl -s -o /dev/null -w '%{http_code}' "$ACU/healthz"
expect "access list: on — a granted one passes" "200" acst -H 'x-acting-user-id: 101' -H 'x-acting-user-email: ivan@x.ru' "$ACU/api/plans"
expect "access list: on — a non-granted one 403" "403" acst -H 'x-acting-user-id: 106' -H 'x-acting-user-email: nina@x.ru' "$ACU/api/plans"
out="$(curl -s -H @"$ACKH" -H 'x-acting-user-id: 106' -H 'x-acting-user-email: nina@x.ru' "$ACU/api/me")"
case "$out" in *"no access to plan"*"aiplan access add 106"*) case "$out" in *"@"*) bad "access list: 403 prints the email: $out";; *) ok "access list: 403 — a hint with the id, without the email";; esac;; *) bad "access list: 403 without a hint: $out";; esac
expect "access list: one that did not pass — no people row" "[]" acsql "select key from people where account_id = '106'"
expect "access list: a permanent link — 403 too" "403" acst -H 'x-acting-user-id: 106' "$ACU/s/00000000-0000-4000-8000-000000000000"
expect "access list: admin passes without grant" "200" acst -H 'x-acting-user-id: 103' -H 'x-acting-roles: admin' "$ACU/api/plans"
expect "access list: super_admin gives no admin rights" "403" acst -H 'x-acting-user-id: 104' -H 'x-acting-roles: support_read,super_admin' "$ACU/api/plans"
expect "access list: another gateway role gives no access" "403" acst -H 'x-acting-user-id: 106' -H 'x-acting-roles: support_lead' "$ACU/api/plans"
expect "access list: non-admin does not see the list" "403" acst -H 'x-acting-user-id: 101' "$ACU/api/access"
expect "access list: admin grants while on — lets in at once" "recorded [server]: access granted: 102" acr access add 102 --why "a new colleague in the tracker"
expect "access list: a granted one passes" "200" acst -H 'x-acting-user-id: 102' -H 'x-acting-user-email: olga@x.ru' "$ACU/api/plans"
out="$(acr access ls)"
case "$out" in *"mode [server]: by list"*"access by the list in the base"*) ok "access list: ls — mode on, when, who, why";; *) bad "access list: ls without the mode: $out";; esac
case "$out" in *"102"*"olga"*"a new colleague in the tracker"*) ok "access list: ls — id, person, reason";; *) bad "access list: ls: $out";; esac
expect "access list: revoke through the CLI" "recorded [server]: access revoked: 102" acr access rm 102 --why "left the team"
expect "access list: revoke takes effect" "403" acst -H 'x-acting-user-id: 102' "$ACU/api/plans"
expect "access list: the grant journal — under the admin's account" '[{"a":"grant/103/cli"},{"a":"revoke/103/cli"}]' acsql "select ev || '/' || actor_user_id || '/' || via a from access_grants where account_id = '102' order by id"
# chat bridge: the identity is a directory person by email; access goes by their account_id, as for a sign-in through the gateway
expect "access list: bridge user without grant 403" "403" curl -s -o /dev/null -w '%{http_code}' -H @"$ACBH" -H 'x-bridge-user-email: olga@x.ru' "$ACU/api/questions"
expect "access list: bridge user with grant — 200" "200" curl -s -o /dev/null -w '%{http_code}' -H @"$ACBH" -H 'x-bridge-user-email: ivan@x.ru' "$ACU/api/questions"
# off — the gateway lets in again; the mode record is under the admin's account
expect "access list: admin switches off" "recorded [server]: access mode off" acr access off --why "back to the gateway"
expect "access list: off — lets a non-granted one in again" "200" acst -H 'x-acting-user-id: 102' "$ACU/api/plans"
expect "access list: the mode journal — on and off under the admin's account" '[{"a":"on/103/cli"},{"a":"off/103/cli"}]' acsql "select ev || '/' || actor_user_id || '/' || via a from access_marks order by id"
# the mode is read from the base: a write by another process (CLI on the same base) is seen by the service from the next request
PLAN_DB="$AC_DB" "$P" access on --why "switched on locally on the service's base" >/dev/null
expect "access list: on by a write to the base — the service sees it" "403" acst -H 'x-acting-user-id: 102' "$ACU/api/plans"
kill "$acpid" 2>/dev/null; wait "$acpid" 2>/dev/null
# local base: without an account — the base owner; switching on with an empty list — with a warning
ACL_DB="$(newdb acl)"
expect "access list: locally — on with an empty list warns" "the access list is empty" env PLAN_DB="$ACL_DB" "$P" access on --why "probe"
expect "access list: locally — recorded [local]" "recorded [local]: access granted: 7, 8" env PLAN_DB="$ACL_DB" "$P" access add 7 8 --why "local probe"
expect "access list: local ls — the granted ones" "local probe" env PLAN_DB="$ACL_DB" "$P" access ls
# not configured (neither a key nor a token): a local command — one line in stderr per window, no request with credentials
mkdir -p "$T/rt4"
nc_() { env -u PLAN_TOKEN XDG_RUNTIME_DIR="$T/rt4" XDG_CONFIG_HOME="$T/nocfg" PLAN_URL="http://127.0.0.1:$bport" "$P" "$@"; }
o1="$(nc_ ls --plan ex 2>&1 >/dev/null)"; o2="$(nc_ ls --plan ex 2>&1 >/dev/null)"
case "$o1" in *"server not configured"*) [ -z "$o2" ] && ok "not configured: one line per window" || bad "not configured: the second call — $o2";; *) bad "not configured: $o1";; esac
rcof 0 "not configured: a command without --plan — over the local ones" env -u PLAN_TOKEN PLAN_DB="$ONE_DB" XDG_RUNTIME_DIR="$T/rt6" XDG_CONFIG_HOME="$T/nocfg" PLAN_URL="http://127.0.0.1:$bport" "$P" ls
# XDG_RUNTIME_DIR wider than 0700 — a warning and the fallback /tmp/plan-<uid>
mkdir -p "$T/rtw"; chmod 755 "$T/rtw"
out="$(XDG_RUNTIME_DIR="$T/rtw" PLAN_FALLBACK_DIR="$T/fb" PLAN_URL="$SURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" ls --plan ex 2>&1)"
[ "$(printf '%s\n' "$out" | grep -c "XDG_RUNTIME_DIR is not yours or is wider than 0700")" = 1 ] && [ -z "$(ls -A "$T/rtw")" ] && ls "$T/fb" | grep -q "^plan.names." && ok "XDG_RUNTIME_DIR wider than 0700 — one warning, the cache in the fallback directory" || bad "XDG wider than 0700: $out"
# a response not from the plan service (the gateway returns a 404 page): like an unreachable server — local commands and views work, code 0,
# one warning per window
hport=$(freeport)
node -e 'require("node:http").createServer((q, r) => r.writeHead(404, { "content-type": "text/html" }).end("<html>Not Found</html>")).listen(Number(process.argv[1]), "127.0.0.1")' "$hport" & hpid=$!
ready "$hport" "$hpid" "the gateway's 404 page"
h404() { XDG_RUNTIME_DIR="$T/rt404" PLAN_DB="$ONE_DB" PLAN_URL="http://127.0.0.1:$hport/api/tools/plan" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
rcs=""; : > "$T/h404.err"
for c in "ls --plan solo" "log probe --item solo/a" "start solo/a" "plans" "hanging"; do h404 $c >/dev/null 2>>"$T/h404.err"; rcs="$rcs$?"; done
[ "$rcs" = 00000 ] && [ "$(grep -c '⚠️' "$T/h404.err")" = 1 ] && ok "the gateway's 404 page: ls/log/start/plans/hanging — code 0, one warning" || bad "404 page: codes $rcs, stderr: $(cat "$T/h404.err")"
kill "$hpid" 2>/dev/null; wait "$hpid" 2>/dev/null
# through the gateway (Bearer): a fake gateway — /gw/api/plans lets in only with one fixed bearer, it has no login route; a wrong
# token → 401 with no retry; the token comes from env or the config file and is never printed; env PLAN_TOKEN beats the file
gport=$(freeport)
node -e '
const http = require("node:http");
http.createServer((q, r) => {
  if (q.url === "/api/auth/login") return r.writeHead(404).end(); // no login route: the client never posts credentials
  // the gateway accepts one fixed bearer (like lib/gate.mjs)
  const a = q.headers.authorization ?? ""; if (a !== "Bearer tok-ok") return r.writeHead(401).end();
  if (q.url.startsWith("/gw/api/plans")) return r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ name: "gwp", title: "Gateway plan", goal: null, items: 0, events: 0, closed: null }]));
  r.writeHead(404).end();
}).listen(Number(process.argv[1]), "127.0.0.1");' "$gport" & gpid=$!
ready "$gport" "$gpid" "fake bearer gateway"
mkdir -p "$T/gwcfg/aiplan"; printf 'PLAN_TOKEN=tok-ok\n' > "$T/gwcfg/aiplan/env"; chmod 600 "$T/gwcfg/aiplan/env"
printf 'tok-stale' > "$T/rt/plan.token" # a leftover token cache file from the old login is ignored
gw() { env -u PLAN_TOKEN XDG_CONFIG_HOME="$T/gwcfg" PLAN_URL="http://127.0.0.1:$gport/gw" "$P" "$@"; }
out="$(gw plans 2>&1)"
case "$out" in *"gwp"*"Gateway plan"*"[server]"*) ok "gateway: the token from the config file is accepted";; *) bad "gateway: $out";; esac
case "$out" in *tok-*) bad "gateway: the token in the output";; *) ok "gateway: no secrets in the output";; esac
out="$(env PLAN_TOKEN=tok-stale XDG_CONFIG_HOME="$T/gwcfg" PLAN_URL="http://127.0.0.1:$gport/gw" "$P" plans 2>&1)"; case "$out" in *"the gateway did not accept PLAN_TOKEN"*) case "$out" in *tok-stale*) bad "gateway: a wrong token is printed";; *) ok "gateway: env PLAN_TOKEN beats the file, a wrong one — 401, not printed";; esac;; *) bad "gateway: a wrong token: $out";; esac
expect "gateway: a second call — accepted again" "Gateway plan" gw plans
kill "$gpid" 2>/dev/null; wait "$gpid" 2>/dev/null

# ── identity: entity uids, renaming (an alias of the old address), removal as a mark, uid through publish ──
ID_DB="$(newdb id)"; ISRV_DB="$(newdb idsrv)"; mkdir -p "$T/id" # the shared service's server — its own base (srv.err — in the id directory)
i1() { PLAN_DB="$ID_DB" "$P" "$@"; }
i1 init idp "Identity" >/dev/null; i1 track T "Track" --plan idp >/dev/null
i1 add a T "first" 2 --plan idp >/dev/null; i1 add b T "second" 1 --waits a --plan idp >/dev/null; i1 milestone b --plan idp >/dev/null
i1 start idp/a --at 2026-11-02 >/dev/null; i1 rebaseline --plan idp --why "baseline" >/dev/null; i1 shift idp/a +2 --why "longer" >/dev/null
i1 log "for the first" --item idp/a >/dev/null
slip0="$(i1 slip --plan idp)"; nev0="$(i1 sql --plan idp "select count(*) n from my_events" | grep -oE '│ +[0-9]+ +│ +[0-9]+' | awk '{print $4}')"
expect "rename"                       "plan idp → idp2"     i1 rename idp idp2
expect "rename: the old name leads to the plan, prints the new one" "now idp2" i1 ls --plan idp
expect "rekey of a stage"                  "idp2/a → idp2/aa"    i1 rekey idp2/a aa
[ "$(i1 slip --plan idp2)" = "$(printf '%s' "$slip0" | sed 's/^a  /aa /')" ] && ok "rekey: slip kept" || bad "rekey: slip — was \"${slip0}\", now \"$(i1 slip --plan idp2)\""
[ "$(i1 sql --plan idp2 "select count(*) n from my_events" | grep -oE '│ +[0-9]+ +│ +[0-9]+' | awk '{print $4}')" = "$nev0" ] && ok "rename/rekey: the journal is in place" || bad "rename/rekey: events are not $nev0"
expect "rekey: the old key leads to the stage" '"key": "aa"'   i1 show idp/a
expect "rekey: an event by the old address — written to the stage, prints the current one" "idp2/aa deployed" i1 deployed idp/a
i1 report --plan idp2 | grep -q "for the first | idp2/aa " && ok "rekey: the log entry follows the stage (new address)" || bad "rekey: log entry — $(i1 report --plan idp2 | grep 'for the first')"
expect "rekey of a track"                  "idp2:T → idp2:TT"    i1 rekey idp2:T TT
# draft: a rekey in a draft — draft diff shows the rename, apply renames the source, the history is intact
i1 draft idp2 --as idp2~d >/dev/null; i1 rekey idp2~d/aa a9 >/dev/null
expect "draft diff: rename"   "rename: aa → a9" i1 draft diff idp2~d
expect "draft apply: applied"       "applied to idp2"    i1 draft apply idp2~d --yes
expect "draft apply: the source stage renamed, the journal in place" '"status": "observe"' i1 show idp2/a9
i1 rekey idp2/a9 aa >/dev/null
expect "rename: a name in uuid form — refused" "uuid form"      i1 rename idp2 0b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c
expect "add: a key in uuid form — refused" "uuid form"        i1 add 0b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c TT "x" 1 --plan idp2
expect "init: a name in uuid form — refused" "uuid form"        i1 init 0b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c "x"
# the slug is taken again — the alias is removed: the old name is a new plan, the old key a new stage without someone else's history
i1 init idp "New idp" >/dev/null
i1 ls --plan idp 2>&1 | grep -q "now idp2" && bad "rename: the alias lives after the name was taken" || ok "rename: the name taken again — the alias removed"
i1 add a TT "new a" 1 --plan idp2 >/dev/null
i1 show idp2/a | grep -q "for the first" && bad "rekey: the old stage's history stuck to the new a" || ok "rekey: a new stage with the old key — without someone else's history"
# removal is a mark: a removed one is not in ls / hanging, its log entry is in the feed with the last key
i1 add x TT "to be removed" 1 --plan idp2 >/dev/null; i1 log "for the removed one" --item idp2/x >/dev/null; i1 rm idp2/x >/dev/null
i1 ls --plan idp2 | grep -q "to be removed" && bad "rm: a removed one in ls" || ok "rm: a removed one is not in ls"
expect "rm: the removed one's log entry — in the feed with its key" "idp2/x" i1 feed --plan idp2
expect "rm: the key is taken anew"   "added idp2/x"     i1 add x TT "new x" 1 --plan idp2
i1 show idp2/x | grep -q "for the removed one" && bad "rm: the removed one's log entry stuck to the new x" || ok "rm: the new x — without the removed one's log entry"
# a person: the key changed — the assignee and the log entry follow it
i1 person bob "Bob" >/dev/null; i1 set idp2/b --who bob >/dev/null; i1 log "bob did it" --plan idp2 --unplanned --why "$UW" --who bob >/dev/null
expect "person --rekey"               "person bob → bobby" i1 person bob --rekey bobby
expect "person --rekey: the stage assignee" '"who": "bobby"' i1 show idp2/b
expect "person --rekey: log entry — the new key" "bobby"        i1 sql --plan idp2 "select coalesce(w.key, l.who) k from logs l left join people w on w.uid = l.who_uid where l.text = 'bob did it'"
# a uuid address: aiplan show <uuid> — a plan, a stage, a removed stage, a journal record; stage commands — by the stage uid
iu() { i1 sql "$1" | grep -oE "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}" | head -1; }
u_plan="$(iu "select uid from plans where name = 'idp2'")"; u_aa="$(iu "select uid from items where plan = 'idp2' and key = 'aa'")"
u_ev="$(iu "select e.uid from events e join items i on i.uid = e.item_uid where i.key = 'aa' order by e.id limit 1")"; u_x="$(iu "select uid from items where removed_key = 'x'")"
expect "show <plan uuid>"            "plan idp2 — Identity" i1 show "$u_plan"
expect "show <stage uuid>"            '"key": "aa"'          i1 show "$u_aa"
expect "show <record uuid>"           "record of an event idp2/aa" i1 show "$u_ev"
expect "show <removed stage uuid>" "stage idp2/x removed"   i1 show "$u_x"
expect "show <uuid>: no such thing"      "no 0b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c" i1 show 0b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c
expect "an event by stage uuid (review — a question to the stage)" "→ idp2/aa"  i1 review "$u_aa" --why "a question by stage uuid: options, a recommendation and the cost of waiting — a test"
# the permanent link /s/<uuid> of a local serve: 302 to the current address; after a rename — to the new one; an unknown one — 404
lsp=$(freeport); PLAN_DB="$ID_DB" "$P" serve --port "$lsp" >/dev/null 2>&1 & lspid=$!
ready "$lsp" "$lspid" "serve ($ID_DB)"
loc() { curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$@"; }
expect "/s/<stage uuid> — 302 to the stage" "302 http://127.0.0.1:$lsp/p/idp2#aa" loc "127.0.0.1:$lsp/s/$u_aa"
expect "/s/<plan uuid> — 302 to the plan" "302 http://127.0.0.1:$lsp/p/idp2" loc "127.0.0.1:$lsp/s/$u_plan"
expect "/s/<record uuid> — 302 to its stage" "302 http://127.0.0.1:$lsp/p/idp2#aa" loc "127.0.0.1:$lsp/s/$u_ev"
expect "/s/<unknown> — 404"       "404"                  loc "127.0.0.1:$lsp/s/0b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c"
[ "$have_browser" = 1 ] && browser "http://127.0.0.1:$lsp" link "/p/idp2#aa" "/p/idp2#aa"
i1 rekey idp2/aa a5 >/dev/null
expect "/s/<stage uuid> after rekey — to the new key" "302 http://127.0.0.1:$lsp/p/idp2#a5" loc "127.0.0.1:$lsp/s/$u_aa"
kill "$lspid" 2>/dev/null; wait "$lspid" 2>/dev/null
# server: rename/rekey through REST, the address by the old name and uuid, rights, publish keeps the uid
ipt=$(freeport); PLAN_DB="$ISRV_DB" PLAN_SERVICE_KEY="$SKEY" "$P" serve --shared --port "$ipt" >/dev/null 2>"$T/id/srv.err" & ipid=$!
ready "$ipt" "$ipid" "shared service ($ISRV_DB)"
IURL="http://127.0.0.1:$ipt"
is1() { PLAN_DB="$ID_DB" PLAN_URL="$IURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
is2() { PLAN_DB="$ID_DB" PLAN_URL="$IURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A2" "$P" "$@"; }
is1 init sp "Server" --shared >/dev/null; is1 track T "Track" --plan sp >/dev/null; is1 add a T "stage" 1 --plan sp >/dev/null; is1 start sp/a >/dev/null
expect "rename on the server"            "recorded [server]: plan sp → sp2" is1 rename sp sp2
expect "server: the old name — to the plan, prints the new one" "now sp2" is1 ls --plan sp
expect "rekey on the server"             "recorded [server]: stage sp2/a → sp2/a1" is1 rekey sp/a a1
expect "server: an event by the old key" "sp2/a1 deployed"   is1 deployed sp2/a
expect "server: rename by a non-owner — refused" "no rights: rename" is2 rename sp2 sp3
rcof 3 "server: rename by a non-owner — code 3" is2 rename sp2 sp3
spu="$(PLAN_DB="$ISRV_DB" "$P" sql "select uid from plans where name = 'sp2'" | grep -oE "[0-9a-f]{8}-[0-9a-f-]{27}")"
expect "REST: a plan by uuid"           '"plan":"sp2"'        curl -s -H @"$SKH" -H "x-acting-user-id: 101" "$IURL/api/plans/$spu"
expect "REST: a plan by the old name" '"plan":"sp2"'        curl -s -H @"$SKH" -H "x-acting-user-id: 101" "$IURL/api/plans/sp"
expect "REST: resolve of a stage by old addresses" '"key":"a1"' curl -s -H @"$SKH" -H "x-acting-user-id: 101" "$IURL/api/resolve/sp%2Fa"
# publish: the plan and stage uids are the same on the server
pu_l="$(i1 sql --plan idp2 "select uid from plans where name = 'idp2'" | grep -oE "[0-9a-f]{8}-[0-9a-f-]{27}")"
is1 person bobby "Bob" --shared >/dev/null
expect "publish"                      "published [server]" is1 publish idp2
[ "$(PLAN_DB="$ISRV_DB" "$P" sql "select uid from plans where name = 'idp2'" | grep -oE "[0-9a-f]{8}-[0-9a-f-]{27}")" = "$pu_l" ] && ok "publish: the plan uid is the same" || bad "publish: the plan uid on the server differs"
# comparing the set of stage uids — pgdb rows: a JSON array of the select's rows, one output
pub_uids_s="$(node "$here/lib/pgdb.mjs" rows "$ISRV_DB" "select uid from items where plan = 'idp2' order by uid")"
pub_uids_l="$(node "$here/lib/pgdb.mjs" rows "$ID_DB" "select uid from items where plan = 'idp2' order by uid")"
[ -n "$pub_uids_s" ] && [ "$pub_uids_s" != "[]" ] && [ "$pub_uids_s" = "$pub_uids_l" ] && ok "publish: stage uids (and removed ones) are the same" || bad "publish: stage uids differ"
expect "publish: slip on the server — as in the copy" "$(i1 slip --plan idp2 | head -1)" env PLAN_DB="$ISRV_DB" "$P" slip --plan idp2
# the shared service's permanent link: /s/<uuid> — 302 to the shell page; someone else's private one (a draft) — 404, like a missing one
is1 draft sp2 >/dev/null
u_sa="$(PLAN_DB="$ISRV_DB" "$P" sql "select uid from items where plan = 'sp2' and key = 'a1'" | grep -oE "[0-9a-f]{8}-[0-9a-f-]{27}")"
u_dr="$(PLAN_DB="$ISRV_DB" "$P" sql "select uid from plans where draft_of = 'sp2'" | grep -oE "[0-9a-f]{8}-[0-9a-f-]{27}")"
expect "shared /s/<stage uuid> — 302 relative to the link" "302 ../ui/p/sp2#a1" sh -c "curl -s -o /dev/null -D - -H @'$SKH' -H 'x-acting-user-id: 101' -H 'x-tools-base: /api/tools/plan' '$IURL/s/$u_sa' | tr -d '\r' | awk '/^HTTP/{c=\$2} tolower(\$1)==\"location:\"{print c, \$2}'"
expect "shared /s/<own draft> — 302" "302"           loc -H @"$SKH" -H "x-acting-user-id: 101" "$IURL/s/$u_dr"
expect "shared /s/<someone else's private> — 404" "404"         loc -H @"$SKH" -H "x-acting-user-id: 102" "$IURL/s/$u_dr"
expect "shared /s/ without an identity — 404" "404"             loc -H @"$SKH" "$IURL/s/$u_sa"
expect "shared /s/ without a key — 401" "401"                loc "$IURL/s/$u_sa"
expect "ui: /ui/s/<uuid> — the shell, polling /api/link" "\"/api/link/$u_sa\"" curl -s -H @"$SKH" "$IURL/ui/s/$u_sa"
if [ "$have_browser" = 1 ]; then
    igp=$(freeport); GATE_PORT="$igp" GATE_UPSTREAM="$ipt" PLAN_SERVICE_KEY="$SKEY" GATE_USER="$A1" node "$here/lib/gate.mjs" >/dev/null 2>&1 & igpid=$!
    ready "$igp" "$igpid" "gateway stub (gate.mjs)"
    browser "http://127.0.0.1:$igp" shelllink "$u_sa" "/api/tools/plan/ui/p/sp2#a1"
fi
# a shared draft's page (aiplan draft share): /s/<token> → 302 to /ui/s/<token>; the shell polls /api/share/<token>
sp_tok="$(is1 draft share sp2~me | head -1)"; sp_tok="${sp_tok##*/s/}"
expect "shared /s/<share token> — 302 to the read-only page" "302 ../ui/s/$sp_tok" sh -c "curl -s -o /dev/null -D - -H @'$SKH' -H 'x-acting-user-id: 102' '$IURL/s/$sp_tok' | tr -d '\r' | awk '/^HTTP/{c=\$2} tolower(\$1)==\"location:\"{print c, \$2}'"
expect "ui: /ui/s/<share token> — the shell, polling /api/share" "\"/api/share/$sp_tok\"" curl -s -H @"$SKH" "$IURL/ui/s/$sp_tok"
if [ "$have_browser" = 1 ]; then
    # the owner (A1) with the control on their own page of the draft, then another account (A2) — the same read-only page
    browser "http://127.0.0.1:$igp" sharepage "$sp_tok" "sp2~me" "sp2" "a1" "sp2~me"
    kill "$igpid" 2>/dev/null; wait "$igpid" 2>/dev/null
    igp2=$(freeport); GATE_PORT="$igp2" GATE_UPSTREAM="$ipt" PLAN_SERVICE_KEY="$SKEY" GATE_USER="$A2" node "$here/lib/gate.mjs" >/dev/null 2>&1 & igpid2=$!
    ready "$igp2" "$igpid2" "gateway stub (gate.mjs)"
    browser "http://127.0.0.1:$igp2" sharepage "$sp_tok" "sp2~me" "sp2" "a1"
    kill "$igpid2" 2>/dev/null; wait "$igpid2" 2>/dev/null
fi
# the name directory: names of server plans and stages from its answers (ls, plans, hanging, feed, show) — name ↔ uid ↔ place
is1 init nm "Directory" --shared >/dev/null; is1 track T "Track" --plan nm >/dev/null; is1 add k T "stage" 1 --plan nm >/dev/null; is1 start nm/k >/dev/null
is1 ls --plan nm >/dev/null
nmq() { i1 sql "select slug || ':' || current s from names where place = '$IURL' and kind = '$1' and slug in ($2) order by slug"; }
expect "directory: a plan and a stage from the ls answer" "'k:1'"     nmq item "'k'"
is1 rekey nm/k k2 >/dev/null; is1 rename nm nm2 >/dev/null; is1 ls --plan nm2 >/dev/null; is1 plans >/dev/null
expect "directory: the plan's new name — current" "'nm2:1'"  nmq plan "'nm', 'nm2'"
expect "directory: the plan's old name — an alias" "'nm:0'" nmq plan "'nm', 'nm2'"
expect "directory: the stage's old key — an alias" "'k:0'" nmq item "'k', 'k2'"
# mirror: a rename on the server — the copy under the new name, the same uid; the old name leads to it
is1 mirror nm2 >/dev/null
is1 rename nm2 nm3 >/dev/null
expect "mirror: after a rename on the server — loaded under the new name" "now nm3" is1 ls --plan nm2
expect "mirror: the copy is renamed" "'nm3'"             i1 sql "select name from plans where mirror_of is not null and name like 'nm%'"
expect "mirror: the old name leads to the copy" "Track"       is1 ls --plan nm2
# the server is down: a name from the directory — "on the server, the server is unreachable", not "no such thing" (plan, stage, old key, uuid)
is1 init dn "Will fall" --shared >/dev/null; is1 track T "Track" --plan dn >/dev/null; is1 add a T "stage" 1 --plan dn >/dev/null; is1 ls --plan dn >/dev/null
is1 rekey dn/a a2 >/dev/null; is1 ls --plan dn >/dev/null
u_dn="$(i1 sql "select uid from names where place = '$IURL' and kind = 'item' and slug = 'a2'" | grep -oE "[0-9a-f]{8}-[0-9a-f-]{27}")"
# "plan/key" links of a server plan on the local page: the view carries names from the directory, /p/<server plan> — to the server's page
dsp=$(freeport); PLAN_DB="$ID_DB" PLAN_URL="$IURL" PLAN_SERVICE_KEY="$SKEY" PLAN_REMOTE_ACTOR="$A1" PLAN_MIRROR_MS=600000 "$P" serve --port "$dsp" >/dev/null 2>&1 & dspid=$!
ready "$dsp" "$dspid" "serve with the directory"
expect "view: server plans from the directory" '"remotePlans":[' curl -s "127.0.0.1:$dsp/api/hanging"
curl -s "127.0.0.1:$dsp/api/hanging" | grep -q '"remotePlans":\[[^]]*"dn"' && ok "view: dn — in remotePlans" || bad "view: no dn in remotePlans — $(curl -s "127.0.0.1:$dsp/api/hanging" | grep -o '"remotePlans":\[[^]]*\]')"
expect "/p/<server plan> — to the server's page" "302 $IURL/ui/p/dn" loc "127.0.0.1:$dsp/p/dn"
expect "/p/<nowhere> — 404" "404" loc "127.0.0.1:$dsp/p/nope-zz"
kill "$dspid" 2>/dev/null; wait "$dspid" 2>/dev/null
kill "$ipid" 2>/dev/null; wait "$ipid" 2>/dev/null
expect "the server is down: a stage from the directory"      "stage dn/a2 is on the server, the server is unreachable" is1 show dn/a2
expect "the server is down: the old key — with the current one" "stage dn/a2 (address dn/a is old) is on the server, the server is unreachable" is1 show dn/a
expect "the server is down: a plan from the directory"      "plan dn is on the server, the server is unreachable" is1 ls --plan dn
expect "the server is down: a stage uuid"               "stage dn/a2 — on the server $IURL, the server is unreachable" is1 show "$u_dn"
expect "without PLAN_URL: a name from the directory — where it is" "is on the server $IURL (name directory), and PLAN_URL is not set" i1 ls --plan dn
expect "the server is down: an unfamiliar name — the old text" "unreachable" is1 ls --plan nope-zz

# ── parked (§5g): aiplan park / unpark — a plan and a stage without dates, out of Hanging, load and slip; the plan_parks journal goes by uid in moves ──
KDB="$(newdb park)"; PSRV_DB="$(newdb psrv)"; PARK2_DB="$(newdb park2)" # psrv — the shared service, park2 — someone else's client base
k() { PLAN_DB="$KDB" "$P" "$@"; }
kcnt() { PLAN_DB="${2:-$KDB}" "$P" sql "select count(*) n from $1" | grep -oE '[0-9]+' | tail -1; }
k init pk "Parked" >/dev/null; k track A "Track" --plan pk >/dev/null; k person kim "Kim" >/dev/null
k add a A "First" 2 --who kim --plan pk >/dev/null; k add b A "Second" 3 --waits a --who kim --plan pk >/dev/null
k add c A "Independent" 4 --who kim --plan pk >/dev/null; k add d A "Third" 1 --waits b --plan pk >/dev/null
expect "park without --why — refused"    'park <plan>'           k park pk
expect "park of a plan"                "recorded [local]: $(msk_today) pk park" k park pk --why "not a priority — as needed"
expect "park again — refused"     "is already parked"         k park pk --why "more"
expect "plans: parked"          "parked since"           k plans
out="$(k ls --plan pk)"
case "$out" in *"→"*) bad "ls of a parked one: there are dates — $out";; *"plan pk parked"*"≈ 6 work d if started"*"parked"*) ok "ls: no dates, ≈ N — the longest chain";; *) bad "ls of a parked one: $out";; esac
[ -z "$(k hanging --plain)" ] && ok "hanging: a parked plan does not hang" || bad "hanging: $(k hanging --plain)"
[ -z "$(k slip --plan pk)" ] && ok "slip: parked — no slip" || bad "slip: $(k slip --plan pk)"
k review pk/b --why "which comes first: growing the disks or removing them — the order of stages depends on it" >/dev/null 2>&1
expect "hanging: a question of a parked one hangs" "pk/b	owner"   k hanging --plain
expect "hanging: the \"parked\" mark" "(parked)"      k hanging
# the hook: the output has exactly the stage under observation of another plan — parked stages do not get into it
k init obs "Observation" >/dev/null; k track A "Track" --plan obs >/dev/null; k add x A "Deployed" 1 --plan obs >/dev/null; k deployed obs/x >/dev/null
hk="$(k hanging --kind observe --plain --mine | cut -f1,2)"
[ "$hk" = "obs/x	observe" ] && ok "hook: hanging --kind observe --plain --mine — exactly the stage under observation, no parked stages" || bad "hook: \"${hk}\""
# park is one transaction: 8 parallel parks of a plan — one recorded, the rest refused "is already parked"
k init race "Race" >/dev/null; k track A "Track" --plan race >/dev/null; k add a A "stage" 1 --plan race >/dev/null
pids=(); for n in 1 2 3 4 5 6 7 8; do k park race --why "race $n" >/dev/null 2>"$T/prace.$n.err" & pids+=($!); done; wait "${pids[@]}"
[ "$(kcnt "plan_parks where plan = 'race'")" = 1 ] && [ "$(cat "$T"/prace.*.err | grep -c "is already parked")" = 7 ] && ok "park: 8 in parallel — one record, 7 refusals" || bad "park in parallel: records $(kcnt "plan_parks where plan = 'race'"), $(cat "$T"/prace.*.err | sort | uniq -c)"
expect "the parked journal is not edited" "is append-only" dbx "$KDB" "update plan_parks set why='x'"
expect "the parked journal is not deleted" "is append-only" dbx "$KDB" "delete from plan_parks"
nb=$(kcnt baselines)
expect "start in a parked plan — the plan is back in work" "plan pk is back in work" k start pk/c
[ "$(kcnt baselines)" = $((nb + 1)) ] && ok "start: a baseline taken" || bad "start: snapshots $(kcnt baselines), were $nb"
expect "start: the snapshot is today"   "$(msk_today)"           k sql --plan pk "select at from baselines order by id desc limit 1"
k ls --plan pk | grep -q "$(msk_today) →" && ok "ls: dates from today" || bad "ls after start: $(k ls --plan pk)"
expect "an implicit unpark — in the journal" "implicit: start c"      k sql --plan pk "select why from plan_parks where key is null order by id desc limit 1"
expect "park of a stage"                "pk/a park"             k park pk/a --why "a disk is needed first, there is none yet"
out="$(k ls --plan pk)"
case "$out" in *" a "*"parked"*) ok "ls: a parked stage";; *) bad "ls of a parked stage: $out";; esac
pst() { k show "pk/$1" | node -e 'let b="";process.stdin.on("data",(d)=>b+=d).on("end",()=>{const j=JSON.parse(b.slice(0,b.indexOf("\n}")+2));console.log(j.start===null?"-":j.start)})'; }
# the start of a stage by show (JSON): "-" — parked
got="$(for x in a b c d; do printf '%s=%s ' "$x" "$(pst $x)"; done)"
case "$got" in "a=- b=- c=20"*" d=- ") ok "show: a, b, d — no dates (itself and by the chain), c — with a date";; *) bad "show after park pk/a: $got";; esac
expect "show: parked"           '"parked": "self"'      k show pk/a
expect "show: the park record in the journal" "park — a disk is needed first" k show pk/a
# park of a started stage (plan-park-started): the start stays a fact, dates/Load/Hanging are gone, the chain behind it is parked, return is unpark or work
k init ps "Park started" >/dev/null; k track A "Track" --plan ps >/dev/null; k person lia "Lia" >/dev/null
k add a A "Started" 3 --who lia --plan ps >/dev/null; k add b A "Behind" 2 --waits a --plan ps >/dev/null; k add c A "Other" 2 --who lia --plan ps >/dev/null
k start ps/a >/dev/null; k start ps/c >/dev/null; k done ps/c --effect "ok" >/dev/null
expect "park of a done stage — refused"       "only an unstarted or an in-progress stage can be parked" k park ps/c --why "closed"
expect "park of a started stage"              "ps/a park"            k park ps/a --why "no assignee, prototype not continued"
expect "show: a parked started stage"         '"parked": "self"'     k show ps/a
expect "show: b is parked by the chain"       '"parked": "chain"'    k show ps/b
k hanging --plain | grep -q 'ps/a' && bad "hanging: a parked started stage hangs" || ok "hanging: a parked started stage is absent"
expect "plan park: a parked started stage does not block it" "ps park" k park ps --why "whole plan on hold"
k unpark ps >/dev/null
expect "unpark of a started stage"            "ps/a unpark"          k unpark ps/a
expect "show: the stage is back in dates"     '"status": "progress"' k show ps/a
k park ps/a --why "again" >/dev/null; k mr ps/a app!1 >/dev/null
expect "an event of work returns it (implicit unpark)" "implicit: mr a" k sql --plan ps "select why from plan_parks where key = 'a' order by id desc limit 1"
expect "unpark by the chain — refused"     "by the chain"            k unpark pk/b
expect "unpark of a stage"              "pk/a unpark"           k unpark pk/a
got="$(for x in a b d; do pst $x; done | grep -c '^20[0-9][0-9]-')"
[ "$got" = 3 ] && ok "unpark: a, b, d got dates" || bad "unpark: with a date $got of 3 — $(for x in a b d; do printf '%s=%s ' "$x" "$(pst $x)"; done)"
expect "unpark with an empty --why — refused" "unpark <plan>"    k unpark pk/a --why ""
# feed: explicit park / unpark — lines with the author; an implicit return (start pk/c) — a mark on the event line, not a line of its own
fd="$(k feed --plan pk)"
case "$fd" in *"base owner · cli"*"⏸ parked plan pk — «not a priority — as needed»"*) ok "feed: park of a plan — a line with the author and via";; *) bad "feed: no park of the plan — $fd";; esac
case "$fd" in *"▶ unparked stage pk/a"*) ok "feed: unpark of a stage — a line";; *) bad "feed: no unpark of the stage — $fd";; esac
case "$fd" in *"pk/c"*"started"*"back in dates (plan)"*) ok "feed: an implicit return — a mark on the start line";; *) bad "feed: no \"back in dates\" mark — $fd";; esac
case "$fd" in *"implicit:"*) bad "feed: an implicit return — as a line of its own — $fd";; *) ok "feed: an implicit return is not shown as a line of its own";; esac
[ "$(printf '%s\n' "$fd" | grep -c '▶ unparked')" = 1 ] && ok "feed: exactly one explicit unpark" || bad "feed: \"▶ unparked\" lines — $(printf '%s\n' "$fd" | grep -c '▶ unparked')"
# the kind and author filter on the new lines; an agent parked and unparked a stage
PLAN_AGENT=kbot k park pk/d --why "the agent parked it" >/dev/null; PLAN_AGENT=kbot k unpark pk/d --why "the agent brought it back" >/dev/null
fd="$(k feed --plan pk --kind park)"
case "$fd" in *"started"*|*" log "*) bad "feed --kind park: events or log entries — $fd";; *"▶ unparked stage pk/a"*"⏸ parked plan pk"*) ok "feed --kind park — only parked/unparked";; *) bad "feed --kind park: $fd";; esac
k feed --plan pk --kind event | grep -q "⏸\|▶" && bad "feed --kind event: parked lines" || ok "feed --kind event — no parked lines"
expect "feed --kind event — events with the mark" "back in dates" k feed --plan pk --kind event
expect "feed: a bad --kind — refused" "kind: event|log|park" k feed --kind zz
expect "feed --ev park"           "⏸ parked stage pk/d — «the agent parked it»" k feed --plan pk --ev park
fd="$(k feed --plan pk --who kbot)"
case "$fd" in *"not a priority"*|*"started"*) bad "feed --who agent: others' lines — $fd";; *"agent kbot"*"▶ unparked stage pk/d — «the agent brought it back»"*"⏸ parked stage pk/d"*) ok "feed: the author filter — the agent's park/unpark";; *) bad "feed --who kbot: $fd";; esac
k feed --plan pk --via human | grep -q "the agent parked it" && bad "feed --via human: the agent's park" || ok "feed --via human — without the agent's park"
k feed --plan pk --via agent | grep -q "not a priority" && bad "feed --via agent: a person's park" || ok "feed --via agent — without a person's park"
# event_uid: an implicit return knows its event — two mrs by one author on one day, the first one brought it back; after import (fresh recorded_at,
# in the same base — fresh event uids) the mark is on the same event
k init m2 "Two MRs" >/dev/null; k track A "Track" --plan m2 >/dev/null; k add x A "stage" 1 --plan m2 >/dev/null
k park m2/x --why "later" >/dev/null; k mr m2/x app!101 >/dev/null; k mr m2/x app!102 >/dev/null
backon() { local fd; fd="$(k feed --plan "$1" --kind event)"; printf '%s\n' "$fd" | grep 'app!101' | grep -q "back in dates" && ! printf '%s\n' "$fd" | grep 'app!102' | grep -q "back in dates"; }
[ "$(kcnt "plan_parks where plan = 'm2' and event_uid = (select uid from events where plan = 'm2' and mr = 'app!101')")" = 1 ] && ok "event_uid: an implicit unpark writes the uid of its event" || bad "event_uid: $(k sql --plan m2 "select event_uid from plan_parks")"
backon m2 && ok "feed: two mrs in a day — \"back in dates\" on the first" || bad "feed: two mrs — $(k feed --plan m2 --kind event)"
k export --plan m2 > "$T/m2.json"; grep -q '"event_uid"' "$T/m2.json" && ok "export: event_uid in the parked journal" || bad "export: no event_uid"
k import "$T/m2.json" --plan m3 >/dev/null
[ "$(kcnt "plan_parks where plan = 'm3' and event_uid = (select uid from events where plan = 'm3' and mr = 'app!101')")" = 1 ] && ok "import: event_uid mapped to the event's fresh uid" || bad "import: event_uid m3 — $(k sql --plan m3 "select event_uid from plan_parks")"
backon m3 && ok "feed after import: the mark on the first mr" || bad "feed after import: $(k feed --plan m3 --kind event)"
k export --plan pk > "$T/pk.json"
grep -q '"parks"' "$T/pk.json" && ok "export: the parked journal" || bad "export: no parks"
expect "import moves the parked journal" "stages 4" k import "$T/pk.json" --plan pk2
[ "$(k sql "select count(*) n from plan_parks where plan = 'pk2'" | grep -oE '[0-9]+' | tail -1)" = "$(k sql "select count(*) n from plan_parks where plan = 'pk'" | grep -oE '[0-9]+' | tail -1)" ] && ok "import: as many parked records" || bad "import: the number of parked records differs"
# the page: the "parked" group, a Gantt without a date axis, the stage panel; a parked stage in a live plan (pk/a), a parked question in Hanging
k init pz "Postponed" >/dev/null; k track A "Track" --plan pz >/dev/null; k add a A "Disks" 3 --plan pz >/dev/null; k add b A "Move" 2 --waits a --plan pz >/dev/null
k describe pz/a "Add a disk for a tablespace: why — growth without downtime, done when — the disk is mounted and seen by PG, where — temp/pg-tablespaces." >/dev/null
k park pz --why "as needed" >/dev/null; k review pz/b --why "move the hot tables or only the archive — the amount of work depends on it" >/dev/null 2>&1
k park pk/a --why "a disk is needed first" >/dev/null
if [ "$have_browser" = 1 ]; then
    kport=$(freeport); PLAN_DB="$KDB" "$P" serve --port "$kport" >/dev/null 2>"$T/kserve.err" & kpid=$!
    ready "$kport" "$kpid" "serve parked" && browser "http://127.0.0.1:$kport" parked /p/pz pz "/p/pz#b" "/p/pk#a" 5
    expect "serve: feed ?kind=park" '"src":"park"' curl -s "127.0.0.1:$kport/api/feed?kind=park"
    expect "serve: feed ?kind=zz — 400" "400" curl -s -o /dev/null -w '%{http_code}' "127.0.0.1:$kport/api/feed?kind=zz"
    expect "serve: an implicit return — back on the event" '"back":["plan"]' curl -s "127.0.0.1:$kport/api/feed?plan=pk&kind=event"
    browser "http://127.0.0.1:$kport" feedpark "/feed?plan=pk"
    kill "$kpid" 2>/dev/null; wait "$kpid" 2>/dev/null
fi
# shared service: rights, REST bodies, publish, mirror — by uid without duplicates
KSKEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; KKH="$T/kkey.h"; (umask 077; printf 'x-service-key: %s\n' "$KSKEY" > "$KKH")
kport=$(freeport); PLAN_DB="$PSRV_DB" PLAN_SERVICE_KEY="$KSKEY" "$P" serve --shared --port "$kport" >/dev/null 2>"$T/psrv.err" & kpid=$!
ready "$kport" "$kpid" "shared service parked"
mkdir -p "$T/rtk"
k1() { XDG_RUNTIME_DIR="$T/rtk" PLAN_DB="$KDB" PLAN_URL="http://127.0.0.1:$kport" PLAN_SERVICE_KEY="$KSKEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
k2() { XDG_RUNTIME_DIR="$T/rtk" PLAN_DB="$PARK2_DB" PLAN_URL="http://127.0.0.1:$kport" PLAN_SERVICE_KEY="$KSKEY" PLAN_REMOTE_ACTOR="$A2" "$P" "$@"; }
k1 init sp "Server parked" --shared >/dev/null; k1 track A "Track" --plan sp >/dev/null; k1 add a A "stage" 2 --plan sp >/dev/null; k1 add b A "next" 1 --waits a --plan sp >/dev/null
expect "server: park by a non-owner — refused" "no rights: park in plan sp" k2 park sp --why "not mine"
rcof 3 "server: park by a non-owner — code 3" k2 park sp --why "not mine"
expect "server: park by the owner"   "recorded [server]"     k1 park sp --why "not a priority"
KU="127.0.0.1:$kport"; KH1=(-H @"$KKH" -H "x-acting-user-id: 101"); KJ=(-H 'content-type: application/json')
kst() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
expect "REST unpark: extra field — 400" "400" kst "${KH1[@]}" "${KJ[@]}" -d '{"why":"x","at":"2026-01-01"}' "$KU/api/plans/sp/unpark"
expect "REST park: extra field — 400" "400"  kst "${KH1[@]}" "${KJ[@]}" -d '{"why":"x","at":"2026-01-01"}' "$KU/api/plans/sp/items/a/park"
expect "REST park: extra field — named" "extra fields key" curl -s "${KH1[@]}" "${KJ[@]}" -d '{"why":"x","key":"a"}' "$KU/api/plans/sp/park"
expect "REST unpark: empty why — 400" "400" kst "${KH1[@]}" "${KJ[@]}" -d '{"why":""}' "$KU/api/plans/sp/unpark"
expect "REST park: without why — 400"   "400"    kst "${KH1[@]}" "${KJ[@]}" -d '{}' "$KU/api/plans/sp/park"
expect "REST park: no plan — 404" "404"    kst "${KH1[@]}" "${KJ[@]}" -d '{"why":"x"}' "$KU/api/plans/nope/park"
expect "REST park: no stage — 404" "404"    kst "${KH1[@]}" "${KJ[@]}" -d '{"why":"x"}' "$KU/api/plans/sp/items/zz/park"
expect "REST park: again — 409"  "409"    kst "${KH1[@]}" "${KJ[@]}" -d '{"why":"x"}' "$KU/api/plans/sp/park"
expect "REST park of a stage in a parked plan — 409" "409" kst "${KH1[@]}" "${KJ[@]}" -d '{"why":"x"}' "$KU/api/plans/sp/items/a/park"
expect "REST: view — parked"     '"parked":{"at"'        curl -s "${KH1[@]}" "$KU/api/plans/sp"
expect "server: ls parked"      "≈ 3 work d"          k1 ls --plan sp
expect "mirror of a parked plan"   "mirror sp"            k1 mirror sp
[ "$(kcnt "plan_parks where plan = 'sp'")" = "$(kcnt "plan_parks where plan = 'sp'" "$PSRV_DB")" ] && ok "mirror: the parked journal moved" || bad "mirror: parked records $(kcnt "plan_parks where plan = 'sp'"), on the server $(kcnt "plan_parks where plan = 'sp'" "$PSRV_DB")"
expect "mirror: ls parked"     "parked"             k1 ls --plan sp
expect "unpark through the mirror — to the server" "recorded [server]" k1 unpark sp --why "got to it"
k1 ls --plan sp >/dev/null; k1 ls --plan sp >/dev/null
[ "$(kcnt "plan_parks where plan = 'sp'")" = 2 ] && [ "$(kcnt "plan_parks where plan = 'sp'" "$PSRV_DB")" = 2 ] && ok "mirror: loading the parked journal without duplicates" || bad "mirror: parked records $(kcnt "plan_parks where plan = 'sp'") / $(kcnt "plan_parks where plan = 'sp'" "$PSRV_DB")"
k1 ls --plan sp | grep -q "→" && ok "mirror: after unpark — dates" || bad "mirror after unpark: $(k1 ls --plan sp)"
expect "server: a snapshot on unpark"  "unpark sp: got to it" env PLAN_DB="$PSRV_DB" "$P" sql --plan sp "select why from baselines order by id desc limit 1"
# the mirror moves the event_uid of an implicit return: an mr of a parked stage on the server, loading — the same link to the event
k1 park sp/b --why "later" >/dev/null; k1 mr sp/b app!7 >/dev/null; k1 ls --plan sp >/dev/null
eu() { PLAN_DB="$1" "$P" sql "select coalesce(max(event_uid), '-') eu from plan_parks where plan = 'sp' and event_uid is not null" | grep -oE '[0-9a-f-]{36}' | head -1; }
[ -n "$(eu "$PSRV_DB")" ] && [ "$(eu "$PSRV_DB")" = "$(eu "$KDB")" ] && [ "$(kcnt "events where uid = '$(eu "$KDB")' and mr = 'app!7'")" = 1 ] && ok "mirror: the event_uid of an implicit return moved" || bad "mirror: event_uid — server \"$(eu "$PSRV_DB")\", mirror \"$(eu "$KDB")\""
# publish: a parked local plan moves with its journal
k init pp "Published" >/dev/null; k track A "Track" --plan pp >/dev/null; k add a A "stage" 1 --plan pp >/dev/null; k park pp --why "as needed" >/dev/null
expect "publish of a parked plan"   "published [server]"  k1 publish pp
[ "$(kcnt "plan_parks where plan = 'pp'" "$PSRV_DB")" = 1 ] && ok "publish: the parked journal on the server" || bad "publish: parked records on the server $(kcnt "plan_parks where plan = 'pp'" "$PSRV_DB")"
expect "publish: parked on the server" "parked since"      k1 plans
expect "publish of a plan with an implicit return" "published [server]" k1 publish m2
node -e 'const v=JSON.parse(process.argv[1]);const b=(m)=>v.rows.find((r)=>r.mr.includes(m))?.back;process.exit(JSON.stringify(b("app!101"))==="[\"item\"]"&&b("app!102")===undefined?0:1)' "$(curl -s "${KH1[@]}" "$KU/api/feed?plan=m2&kind=event")" \
    && ok "feed after publish: the mark on the first mr" || bad "feed after publish: $(curl -s "${KH1[@]}" "$KU/api/feed?plan=m2&kind=event" | head -c 600)"
k1 init sob "Observation on the server" --shared >/dev/null; k1 track A "Track" --plan sob >/dev/null; k1 add x A "Deployed" 1 --plan sob >/dev/null; k1 deployed sob/x >/dev/null
hk="$(k1 hanging --kind observe --plain --mine | cut -f1,2 | sort | tr '\n' ' ')"
[ "$hk" = "obs/x	observe sob/x	observe " ] && ok "hook with a server: exactly the stages under observation (local and server), no parked stages" || bad "hook with a server: \"${hk}\""
# report and hitches on the server: a hitch with a cost, an unplanned stage, REST /api/report, the allow list of an event body
expect "server: a hitch with a cost"      "recorded [server]"      k1 hitch sob/x "server: a hitch" --cost 1.5
expect "server: add --unplanned"   "added sob/y"         k1 add y A "unplanned on the server" 1 --plan sob --unplanned --why "came from support: source — a customer request, raised by support, cannot be postponed"
expect "server: ls of an unplanned one"   "unplanned: came from support" k1 ls --plan sob
expect "REST: the day's report"           '"hitchCost":1.5'        curl -s "${KH1[@]}" "$KU/api/report?from=$(msk_today)&plan=sob"
expect "REST: a report without from — refused" "422"                 kst "${KH1[@]}" "$KU/api/report?plan=sob"
expect "REST: cost as a string — 400"  "400"                    kst "${KH1[@]}" "${KJ[@]}" -d '{"ev":"hitch","why":"x","cost":"0.5d"}' "$KU/api/plans/sob/items/x/events"
expect "REST: an extra event field — 400" "400"              kst "${KH1[@]}" "${KJ[@]}" -d '{"ev":"hitch","why":"x","price":1}' "$KU/api/plans/sob/items/x/events"
expect "server: report --day"      "≈ 1.5 work days"         k1 report --day --plan sob
expect "REST: cost on a non-hitch — refused" "422"                kst "${KH1[@]}" "${KJ[@]}" -d '{"ev":"start","cost":1}' "$KU/api/plans/sob/items/x/events"
kill "$kpid" 2>/dev/null; wait "$kpid" 2>/dev/null

# ── dependencies between plans (§5d): waits <plan>/<key> — CLI locally, dates by the chain, a cycle, parked, export → apply; the shared
# service — REST and visibility (another account's private plan is not a target, one that became private is "unavailable" without a leak); the page
XDB="$(newdb cross)"; XXSRV_DB="$(newdb xsrv)"; XL1_DB="$(newdb xloc1)"; XL2_DB="$(newdb xloc2)"
xx() { PLAN_DB="$XDB" "$P" "$@"; }
xx init xa "Target" >/dev/null; xx track A "Track" --plan xa >/dev/null; xx add a A "Another plan's target" 3 --plan xa >/dev/null
xx init xb "Dependent" >/dev/null; xx track A "Track" --plan xb >/dev/null; xx add b A "Waits for xa/a" 1 --plan xb >/dev/null; xx add c A "Next" 1 --waits b --plan xb >/dev/null
expect "cross: set --waits <plan>/<key>" "changed b" xx set xb/b --waits xa/a
expect "cross: show — the target in full form" '"xa/a"' xx show xb/b
xend() { xx show "$1" | node -e 'let b="";process.stdin.on("data",(d)=>b+=d).on("end",()=>{const j=b.slice(0,b.lastIndexOf("}")+1);const v=JSON.parse(j);console.log(v.start+" "+v.end)})'; }
read -r _ ae <<<"$(xend xa/a)"; read -r bs _ <<<"$(xend xb/b)"
[ -n "$ae" ] && [ "$(node -e "let t=new Date('${ae}T00:00:00Z');do t=new Date(+t+864e5);while([0,6].includes(t.getUTCDay()));console.log(t.toISOString().slice(0,10))")" = "$bs" ] && ok "cross: the stage starts after the end of another plan's target" || bad "cross: xa/a until $ae, xb/b from $bs"
expect "cross: add --waits <plan>/<key>" "added xb/d" xx add d A "Second dependent" 1 --waits xa/a --plan xb
expect "cross: a cycle across plans — refused with the chain" "dependency cycle across plans: xa/a → xb/b → xa/a" xx set xa/a --waits xb/b
rcof 2 "cross: a cycle across plans — code 2, nothing written" xx set xa/a --waits xb/c
xx show xa/a | grep -q '"waits"' && bad "cross: a refused cycle wrote \"waits\"" || ok "cross: a refused cycle — xa/a has no \"waits\""
expect "cross: no target — refused with a hint" "the target is a stage of the same base" xx set xb/d --waits nope/a
xx check --plan xb | grep -q "uid link differs" && bad "cross: check xb — $(xx check --plan xb | grep 'uid link differs')" || ok "cross: check xb without \"uid link differs\""
xx export --plan xb --structure > "$T/xb.json"
grep -q '"xa/a": "' "$T/xb.json" && ok "cross: export — the uid of a cross-plan target" || bad "cross: export without waits_uid xa/a"
expect "cross: apply of its own export — no changes" "change: —" xx apply "$T/xb.json" --plan xb
expect "cross: rename of the target plan — the address follows it" '"xa2/a"' sh -c "PLAN_DB='$XDB' '$P' rename xa xa2 >/dev/null; PLAN_DB='$XDB' '$P' show xb/b"
xx park xa2/a --why "a parked target — dependent stages of another plan are parked by the chain" >/dev/null
expect "cross: a parked target — the dependent is parked by the chain" "parked (chain)" xx ls --plan xb
xx unpark xa2/a >/dev/null
xx ls --plan xb | grep -q "parked" && bad "cross: unpark of the target — the dependent stayed parked" || ok "cross: unpark of the target — the dependent is in dates again"
# shared service: REST bodies, visibility
XSKEY="x$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; XKH="$T/xkey.h"; (umask 077; printf 'x-service-key: %s\n' "$XSKEY" > "$XKH")
xport=$(freeport); PLAN_DB="$XXSRV_DB" PLAN_SERVICE_KEY="$XSKEY" "$P" serve --shared --port "$xport" >/dev/null 2>"$T/xsrv.err" & xpid=$!
ready "$xport" "$xpid" "shared service for cross-plan"
mkdir -p "$T/rtx"
xs1() { XDG_RUNTIME_DIR="$T/rtx" PLAN_DB="$XL1_DB" PLAN_URL="http://127.0.0.1:$xport" PLAN_SERVICE_KEY="$XSKEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
xs2() { XDG_RUNTIME_DIR="$T/rtx" PLAN_DB="$XL2_DB" PLAN_URL="http://127.0.0.1:$xport" PLAN_SERVICE_KEY="$XSKEY" PLAN_REMOTE_ACTOR="$A2" "$P" "$@"; }
xs2 init sec "The second's secret plan" --shared >/dev/null; xs2 track A "Track" --plan sec >/dev/null; xs2 add s A "Secret stage" 2 --plan sec >/dev/null
xs2 init op2 "The second's shared plan" --shared >/dev/null; xs2 track A "Track" --plan op2 >/dev/null; xs2 add o A "Shared stage" 2 --plan op2 >/dev/null
dbx "$XXSRV_DB" "update plans set visibility='private' where name='sec'"
xs1 init my1 "The first's plan" --shared >/dev/null; xs1 track A "Track" --plan my1 >/dev/null; xs1 add m A "Waiting" 1 --plan my1 >/dev/null
expect "cross REST: an invisible target — as missing" "waits for a nonexistent sec/s" xs1 set my1/m --waits sec/s
expect "cross REST: a shared one from a private one (own) — refused" "is private, readers of plan op2 cannot see it" xs2 add q A "to the secret" 1 --waits sec/s --plan op2
expect "cross REST: set --waits <plan>/<key>" "changed m" xs1 set my1/m --waits op2/o
XU="127.0.0.1:$xport"; XH1=(-H @"$XKH" -H "x-acting-user-id: 101"); XJ=(-H 'content-type: application/json')
expect "cross REST: waits — a bad address — 400" "400" curl -s -o /dev/null -w '%{http_code}' "${XH1[@]}" "${XJ[@]}" -X PATCH -d '{"waits":["a/b/c"]}' "$XU/api/plans/my1/items/m"
expect "cross REST: waits_unavailable — not a uuid — 400" "400" curl -s -o /dev/null -w '%{http_code}' "${XH1[@]}" "${XJ[@]}" -X PUT -d '{"structure":{"items":[{"key":"m","track":"A","title":"t","dur":1,"waits_unavailable":["x"]}]}}' "$XU/api/plans/my1/structure?dry=1"
dbx "$XXSRV_DB" "update plans set visibility='private' where name='op2'"
out="$(curl -s "${XH1[@]}" "$XU/api/plans/my1"; curl -s "${XH1[@]}" "$XU/api/plans/my1/items/m"; curl -s "${XH1[@]}" "$XU/api/plans/my1/export"; xs1 show my1/m; xs1 check --plan my1; xs1 ls --plan my1)"
case "$out" in *op2*|*"Shared stage"*|*"The second's shared plan"*) bad "cross REST: a target that became private — the name/title leaks: $(echo "$out" | grep -o '.\{30\}op2.\{30\}' | head -2)";; *) ok "cross REST: a target that became private — neither name nor title for a reader without access";; esac
expect "cross REST: unavailable — a mark without a key" '"key": null' xs1 show my1/m
expect "cross REST: the target's owner sees what is unavailable" '"key": "op2/o"' xs2 show my1/m
expect "cross REST: the outgoing link in the target's card" '"key": "my1/m"' xs2 show op2/o
kill "$xpid" 2>/dev/null; wait "$xpid" 2>/dev/null
# the page: the ghost bar of an incoming link, an incoming link with a plan mark, the outgoing link in the target's card, an unavailable incoming link
if [ "$have_browser" = 1 ]; then
    xx add e A "Waits for a removed one" 1 --plan xb >/dev/null; xx add gone A "To be removed" 1 --plan xa2 >/dev/null; xx set xb/e --waits xa2/gone >/dev/null; xx rm xa2/gone >/dev/null
    xport=$(freeport); PLAN_DB="$XDB" "$P" serve --port "$xport" >/dev/null 2>"$T/xserve.err" & xpid=$!
    ready "$xport" "$xpid" "serve for cross-plan" && browser "http://127.0.0.1:$xport" cross xb b xa2/a xa2 a e
    xx park xa2/a --why "a parked target — a ghost incoming link without a bar" >/dev/null
    browser "http://127.0.0.1:$xport" crossparked xb b xa2/a
    xx unpark xa2/a >/dev/null
    kill "$xpid" 2>/dev/null; wait "$xpid" 2>/dev/null
fi

# ── find and show by a key prefix: own local base and own shared service (visibility by the account on the server) ──
FD="$(newdb find)"; FSRV_DB="$(newdb fsrv)"; FIND2_DB="$(newdb find2)" # fsrv — the shared service, find2 — someone else's client base
fd() { PLAN_DB="$FD" "$P" "$@"; }
fd init fp "Search" >/dev/null; fd track W "Data loaders" --plan fp >/dev/null; fd track O "Other" --plan fp >/dev/null
fd add t1a W "Moving Stocks" 1 --plan fp --note "$(printf 'start %.0s' {1..20})key phrase Order Hashes$(printf ' tail%.0s' {1..20})" >/dev/null
fd add t1b O "Second stage" 1 --plan fp >/dev/null; fd add gd O "Done stage" 1 --plan fp >/dev/null; fd start fp/gd >/dev/null; fd done fp/gd --effect "done" >/dev/null
fd add dr O "Dropped stage" 1 --plan fp >/dev/null; fd drop fp/dr --why "not needed" >/dev/null
fd add rmd O "Erased stage" 1 --plan fp >/dev/null; fd rm fp/rmd >/dev/null
fd init fq "Second plan" >/dev/null; fd track A "Track" --plan fq >/dev/null; fd add q1 A "stocks in the second" 1 --plan fq >/dev/null
fd init fz "Closed" >/dev/null; fd track A "Track" --plan fz >/dev/null; fd add z1 A "STOCKS in the closed one" 1 --plan fz >/dev/null; fd close fz --why "test" --force >/dev/null
out="$(fd find sTOCK)"; rc=$?
[ "$rc" = 0 ] && case "$out" in *"fp/t1a · planned · "*" · Moving Stocks"*) true;; *) false;; esac && case "$out" in *"fq/q1"*) true;; *) false;; esac && ok "find: another letter case — both open plans, the line format" || bad "find with another case: rc $rc — $out"
case "$out" in *fz/z1*) bad "find: a closed plan without --all";; *) ok "find: no closed plan without --all";; esac
out="$(fd find "order hashes")"
printf '%s\n' "$out" | grep -q '^    ….*Order Hashes.*…$' && ok "find: a match in the description — a fragment with … at the edges" || bad "find: description fragment — $out"
[ "$(printf '%s\n' "$out" | sed -n 2p | wc -m)" -le 90 ] && ok "find: a fragment ≈ 80 characters" || bad "find: the fragment is long — $(printf '%s\n' "$out" | sed -n 2p | wc -m)"
out="$(fd find "data loaders")"; [ "$out" = "$(fd find "Moving" | head -1)" ] && ok "find: by track title" || bad "find by track — $out"
expect "find: --plan — one plan" "fq/q1" fd find stock --plan fq
fd find stock --plan fq | grep -q fp/ && bad "find --plan: another plan in the output" || ok "find --plan: only this plan"
rcof 1 "find: done without --all — not found, code 1" fd find "done stage"
expect "find: not found — as text" "not found: done stage" fd find "done stage"
fd find "done stage" 2>/dev/null | grep -q . && bad "find: \"not found\" not in stderr" || ok "find: \"not found\" — in stderr"
out="$(fd find stage --all)"
case "$out" in *"fp/gd · done · "*) true;; *) false;; esac && case "$out" in *"fp/dr · dropped · dropped "*) true;; *) false;; esac && ok "find --all: done and dropped ones" || bad "find --all: $out"
case "$out" in *rmd*) bad "find --all: an erased stage found";; *) ok "find --all: an erased one (rm) is not searched";; esac
expect "find --all: a closed plan" "fz/z1" fd find stock --all
rcof 1 "find: nothing — code 1" fd find "no-such-text-zz"
# show by a key prefix: one — the stage; several — candidates in stderr, code ≠0; none — an error in stderr; a plan name — a hint
expect "show by prefix: one — the stage" '"key": "gd"' fd show fp/g
expect "show by prefix: a line in stderr" "by key prefix: fp/gd" fd show fp/g
fd show fp/t1 >"$T/sh.out" 2>"$T/sh.err"; rc=$?; out="$(grep -c . "$T/sh.out")"
( set -o pipefail; fd show fp/t1 2>/dev/null | grep -q . ) && bad "show several: in a pipe | grep — code 0" || ok "show several: in a pipe | grep (pipefail) — code ≠0"
[ "$rc" = 2 ] && [ "$out" = 0 ] && grep -q "fp/t1a · " "$T/sh.err" && grep -q "fp/t1b · " "$T/sh.err" && ok "show by prefix: several — candidates in stderr, code 2, stdout empty" || bad "show several: rc $rc stdout $out — $(cat "$T/sh.err")"
fd show fp/zz 2>/dev/null | grep -q . && bad "show none: in stdout" || ok "show none: stdout empty"
expect "show none — clearly" "no such key and no keys starting with «zz»" fd show fp/zz
rcof 2 "show none — code 2" fd show fp/zz
expect "show <plan name> — an ls hint" "aiplan ls --plan fq" fd show fq
rcof 2 "show <plan name> — code 2" fd show fq
fd show fq 2>/dev/null | grep -q . && bad "show <plan name>: in stdout" || ok "show <plan name>: the hint in stderr"
expect "show an exact key — as before" '"key": "t1a"' fd show fp/t1a
# shared service: find over both places, visibility by account (someone else's private is not searched, --plan — "no plan"), REST /api/find
FKEY="f$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; FKH="$T/fkey.h"; (umask 077; printf 'x-service-key: %s\n' "$FKEY" > "$FKH")
fport=$(freeport); PLAN_DB="$FSRV_DB" PLAN_SERVICE_KEY="$FKEY" "$P" serve --shared --port "$fport" >/dev/null 2>"$T/fsrv.err" & fpid=$!
if ready "$fport" "$fpid" "shared service find"; then
    mkdir -p "$T/rtf1" "$T/rtf2"
    fs1() { XDG_RUNTIME_DIR="$T/rtf1" PLAN_DB="$FD" PLAN_URL="http://127.0.0.1:$fport" PLAN_SERVICE_KEY="$FKEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
    fs2() { XDG_RUNTIME_DIR="$T/rtf2" PLAN_DB="$FIND2_DB" PLAN_URL="http://127.0.0.1:$fport" PLAN_SERVICE_KEY="$FKEY" PLAN_REMOTE_ACTOR="$A2" "$P" "$@"; }
    fs1 init fsrv "Search server" --shared >/dev/null; fs1 track A "Track" --plan fsrv >/dev/null; fs1 add s1 A "Stocks on the server" 1 --plan fsrv >/dev/null
    fs2 init fsec "The second's secret" --shared >/dev/null; fs2 track A "Track" --plan fsec >/dev/null; fs2 add k A "Stocks secret" 1 --plan fsec >/dev/null
    dbx "$FSRV_DB" "update plans set visibility='private' where name='fsec'"
    out="$(fs1 find stock 2>&1)"
    case "$out" in *"── local ──"*"fp/t1a"*"── server ──"*"fsrv/s1"*) true;; *) false;; esac && ok "find: both places under headers" || bad "find both places: $out"
    case "$out" in *fsec*|*secret*) bad "find: someone else's private plan leaked — $out";; *) ok "find: someone else's private one on the server is not visible";; esac
    expect "find: own private — visible to the owner" "fsec/k" fs2 find stock
    expect "find --plan of someone else's private — no plan" "no plan fsec" fs1 find stock --plan fsec
    expect "find --plan of a server plan" "fsrv/s1" fs1 find stock --plan fsrv
    expect "show of a server plan by prefix" '"key": "s1"' fs1 show fsrv/s
    FU="127.0.0.1:$fport"; FH=(-H @"$FKH" -H "x-acting-user-id: 101")
    expect "REST find: someone else's private by plan — 404" "404" curl -s -o /dev/null -w '%{http_code}' "${FH[@]}" "$FU/api/find?q=x&plan=fsec"
    curl -s "${FH[@]}" "$FU/api/find?q=stock&all=1" | grep -q fsec && bad "REST find: someone else's private in the answer" || ok "REST find: no one else's private in the answer"
    expect "REST find: a percent-encoded query in another case" '"key":"s1"' curl -s "${FH[@]}" "$FU/api/find?q=%53%54%4F%43%4B"
    for q in "q=" "prefix=a/b" "all=2" "x=1" ""; do expect "REST find: ?$q — 400" "400" curl -s -o /dev/null -w '%{http_code}' "${FH[@]}" "$FU/api/find?$q"; done
    kill "$fpid" 2>/dev/null; wait "$fpid" 2>/dev/null
    # the server is down: a warning and local results, code 0
    out="$(XDG_RUNTIME_DIR="$T/rtf3" PLAN_DB="$FD" PLAN_URL="http://127.0.0.1:$fport" PLAN_SERVICE_KEY="$FKEY" PLAN_REMOTE_ACTOR="$A1" "$P" find stock 2>&1)"; rc=$?
    [ "$rc" = 0 ] && case "$out" in *"server part skipped"*"fp/t1a"*|*"fp/t1a"*"server part skipped"*) true;; *) false;; esac && ok "find: the server is down — local results and a warning, code 0" || bad "find: the server is down — rc $rc: $out"
fi

# ── questions to the owner (locally): the entity and id, the addressee (by default and --to), the answer, dropping, redirecting, "waits for a decision" from open
# questions (start / wait do not clear it; two questions — until the last one), review is compatible, views and the report, the journal is immutable, moving, the Questions window
QD="$(newdb q)"; qq() { PLAN_DB="$QD" "$P" "$@"; }
QT="take the window on Saturday or on Sunday? options below, recommendation — Saturday, waiting costs a day of the deadline"
qq init qp "Questions" >/dev/null; qq track A "Track" --plan qp >/dev/null
for k in a b c; do qq add $k A "stage $k" 1 --plan qp >/dev/null; done
qq person bob "Bob" >/dev/null
expect "ask: stages, options — id and addressee"   "recorded [local]: qp/Q-1 → qp/a, qp/b · addressee plan owner" qq ask qp/a,b "$QT" --option Saturday --option Sunday --rec Saturday --cost "a day of the deadline"
expect "ask: without a stage"                         "recorded [local]: qp/Q-2 · addressee plan owner" qq ask qp "a plan question without a stage: the program's priority for November — high or medium, I recommend high"
expect "ask --to: the addressee is a person"            "qp/Q-3 → qp/c · addressee bob" qq ask qp/c "a question to Bob: take stage c now, I recommend taking it, waiting costs a day" --to bob
expect "ask: an agent without an account — the addressee is the owner" "qp/Q-4 · addressee plan owner" env PLAN_DB="$QD" PLAN_VIA=agent PLAN_AGENT=claude "$P" ask qp "an agent's question: the owner is the base owner, the addressee is the plan owner"
expect "ask --to an agent — refused"                "no person" qq ask qp "x" --to claude
expect "ask without text — a hint"             "ask <plan>"  qq ask qp
expect "ls: waits for a decision by a question"          "waits for a decision" sh -c "PLAN_DB='$QD' '$P' ls --plan qp | grep ' a '"
expect "ls: waits for the addressee"                      "waits for bob" sh -c "PLAN_DB='$QD' '$P' ls --plan qp | grep ' c '"
qq start qp/a >/dev/null; qq wait qp/a --why "a queue for the test bench: waiting for it to free up, the stage will not move without it" >/dev/null
expect "start and wait do not clear \"waits for a decision\"" "waits for a decision" sh -c "PLAN_DB='$QD' '$P' ls --plan qp | grep ' a '"
expect "hanging: a question without a stage — a line"     "qp/Q-2"   qq hanging
qq hanging --plain | grep -q "^qp/Q-2	owner	" && ok "hanging --plain: a question without a stage — by the question's address" || bad "hanging --plain: $(qq hanging --plain)"
expect "hanging: the addressee at the stage"                "waits for bob" qq hanging
expect "show <plan>/Q-<n>"                       "recommendation: Saturday" qq show qp/Q-1
qu1="$(qq show qp/Q-1 | awk '/^uid /{print $2}')"
expect "show <question uuid>"                     "question qp/Q-1" qq show "$qu1"
qq ask qp/a "a second question to stage a: it hangs until the last one is answered — a check of two questions" >/dev/null
expect "answer: an option"                         "qp/Q-1 answered (option 1)" qq answer qp/Q-1 --option 1
expect "answer: the same answer — refused"            "the answer is the same" qq answer qp/Q-1 --option 1
qq ls --plan qp | grep ' b ' | grep -q "waits" && bad "the answer did not clear the wait at b" || ok "the answer to the only question cleared the wait at b"
expect "a: two questions — hangs until the last one (Q-1 answered, Q-5 open)" "waits for a decision" sh -c "PLAN_DB='$QD' '$P' ls --plan qp | grep ' a '"
expect "redirect: addressee → owner"            "qp/Q-3 → plan owner (was bob)" qq redirect qp/Q-3 --to owner --why "the owner decides"
expect "redirect: to the same one — refused"               "is already addressed" qq redirect qp/Q-3 --to owner
expect "show: the redirect history"             "redirected" qq show qp/Q-3
expect "drop-question without --why — a hint"     "drop-question <plan>" qq drop-question qp/Q-2
expect "drop-question"                           "qp/Q-2 dropped" qq drop-question qp/Q-2 --why "the question is outdated: the priority was already decided at the planning meeting"
expect "questions: a dropped one — the line \"dropped: reason\""  "dropped: the question is outdated: the priority was already decided" qq questions --plan qp --all
expect "the number is not reused"               "qp/Q-6"   qq ask qp "after a drop the number is the next one — running through the plan, not reused"
expect "review — a question to the stage (compatible)"      "qp/Q-7 → qp/b" qq review qp/b --why "a compatible review: is the customer's approval needed before rolling out stage b?"
qq sql --plan qp "select count(*) n from my_events where ev = 'review'" | grep -qE '│ +0 +│' && ok "review no longer writes an event" || bad "review wrote an event: $(qq sql --plan qp "select count(*) n from my_events where ev = 'review'")"
qq answer qp/Q-5 "an answer to the second" >/dev/null
expect "a: the answer to the last question — the wait for a decision cleared (waits for something external remains)" "waits for something external" sh -c "PLAN_DB='$QD' '$P' ls --plan qp | grep ' a '"
expect "questions: open ones"                     "qp/Q-7"   qq questions
qq questions | grep -q "qp/Q-1 " && bad "questions: an answered one among the open ones" || ok "questions: no answered one among the open ones"
expect "questions --all: the history with the answer"      "→ [1] Saturday" qq questions --all
expect "questions --to bob — empty after the redirect" "no open questions" qq questions --to bob
expect "questions --mine (locally — the plan owner)" "qp/Q-7" qq questions --mine
# --json (the chat bridge): rows of both places, the first line of the text and a link to the Questions window
qq questions --mine --json | node -e 'let b="";process.stdin.on("data",(c)=>b+=c).on("end",()=>{const v=JSON.parse(b),r=v.rows.find((x)=>x.id==="qp/Q-7");process.exit(v.state==="open"&&r&&r.place==="local"&&r.first&&!r.first.includes("\n")&&r.url.endsWith("/questions?state=open#q-qp-7")&&r.asker&&r.at&&!v.rows.some((x)=>x.id==="qp/Q-1")?0:1)})' \
    && ok "questions --mine --json: Q-7 with place/first/url, no answered one" || bad "questions --json: $(qq questions --mine --json | head -c 600)"
expect "questions --all --json: an answered one — url to the Answered tab" "questions?state=done#q-qp-1" qq questions --all --json
# PLAN_PUBLIC_URL also from the config file (like PLAN_URL and PLAN_TOKEN): the chat bridge's "Waiting for you" links
mkdir -p "$XDG_CONFIG_HOME/aiplan" && printf 'PLAN_PUBLIC_URL=https://chat.example.com/plan/\n' > "$XDG_CONFIG_HOME/aiplan/env"
expect "questions --json: url from PLAN_PUBLIC_URL of the config file" '"url": "https://chat.example.com/plan/questions?state=open#q-qp-7"' qq questions --mine --json
expect "questions --json: the environment wins over the file" '"url": "https://env.example.com/p/questions?state=open#q-qp-7"' env PLAN_PUBLIC_URL=https://env.example.com/p "$P" --db "$QD" questions --mine --json
rm -f "$XDG_CONFIG_HOME/aiplan/env"
# PLAN_ENV_FILE: another connection file instead of ~/.config/aiplan/env (personal vs team), the environment still wins
printf 'PLAN_PUBLIC_URL=https://personal.example.com/plan\n' > "$T/personal.env"
expect "PLAN_ENV_FILE: read instead of the default file" '"url": "https://personal.example.com/plan/questions?state=open#q-qp-7"' env PLAN_ENV_FILE="$T/personal.env" "$P" --db "$QD" questions --mine --json
expect "PLAN_ENV_FILE: an empty variable in the environment counts as unset" '"url": "https://personal.example.com/plan/questions?state=open#q-qp-7"' env PLAN_ENV_FILE="$T/personal.env" PLAN_PUBLIC_URL= "$P" --db "$QD" questions --mine --json
expect "PLAN_ENV_FILE: the environment still wins" '"url": "https://env.example.com/p/questions?state=open#q-qp-7"' env PLAN_ENV_FILE="$T/personal.env" PLAN_PUBLIC_URL=https://env.example.com/p "$P" --db "$QD" questions --mine --json
expect "stage journal: the answer"                     "answer — Q-1: Saturday" qq show qp/a
expect "feed: questions"                          "answer"    qq feed --plan qp --kind question
expect "feed: redirect"                    "→ plan owner" qq feed --plan qp --ev redirect
expect "report --day: \"waits for a decision\" — by a question" "\`qp/Q-7\` (\`qp/b\`)" qq report --day --plan qp
expect "report --day: questions in the period"         "### Questions in the period" qq report --day --plan qp
qq report --day --plan qp --json | node -e 'let b="";process.stdin.on("data",(c)=>b+=c).on("end",()=>{const v=JSON.parse(b);process.exit(v.owner.some((r)=>r.id==="qp/Q-7"&&r.stages[0]==="qp/b"&&r.to.owner)&&v.questions.resolved.some((r)=>r.id==="qp/Q-1"&&r.answer==="Saturday")&&v.questions.redirected.length===1?0:1)})' \
    && ok "report --json: owner — questions with id, stages and addressee; resolved and redirected" || bad "report --json: questions — $(qq report --day --plan qp --json | head -c 400)"
expect "the question journal is not edited"  "is append-only" dbx "$QD" "update questions set text='x'"
expect "the question journal is not deleted" "is append-only" dbx "$QD" "delete from question_events"
expect "rm of a stage with a question — refused"  "has a question" qq rm qp/c
qq export --plan qp > "$T/qp.json"
expect "import: questions move"  "imported qp2" qq import "$T/qp.json" --plan qp2
expect "import: answers and numbers"      "→ [1] Saturday" qq questions --all --plan qp2
# the Questions window of a local serve: drawn without errors and CSP violations, an answer by an option button and by own text arrives; a write from
# the page — only with the process token, its own Origin and JSON (otherwise 403)
qq ask qp/c "a question for the window: **Saturday** or Sunday? I recommend Saturday" --option Saturday --option Sunday >/dev/null
qq ask qp "a question for an own answer from the window — as text" >/dev/null
# the stage panel in the Questions window: description c — to check the panel; a link to qp/a and a harmful one (will not run)
qq describe qp/c "Description of stage c for the window panel (Questions): **done when** the panel shows this text; next to it is stage qp/a; the harmful <img src=x onerror=window.__xss=1> must not run" >/dev/null
qport=$(freeport); PLAN_DB="$QD" "$P" serve --port "$qport" >/dev/null 2>"$T/qserve.err" & qpid=$!
if ready "$qport" "$qpid" "serve of questions"; then
    QU="127.0.0.1:$qport"
    expect "serve: /api/questions"             '"kind":"questions"' curl -s "$QU/api/questions"
    expect "serve: /questions — the page"      "renderQuestions"    curl -s "$QU/questions"
    expect "serve: a write without a token — 403"    "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "origin: http://$QU" -d '{"option":1}' "$QU/api/plans/qp/questions/Q-8/answer"
    wtok="$(curl -s "$QU/questions" | grep -o '"x-plan-write": "[^"]*"' | head -1 | sed 's/.*: "//; s/"$//')"
    [ -n "$wtok" ] && ok "serve: the write token is in the page" || bad "serve: no write token in the page"
    expect "serve: another Origin — 403"         "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://evil.example" -d '{"option":1}' "$QU/api/plans/qp/questions/Q-8/answer"
    expect "serve: without Origin — 403"           "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -d '{"option":1}' "$QU/api/plans/qp/questions/Q-8/answer"
    expect "serve: a form (not JSON) — 403"      "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: text/plain' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"option":1}' "$QU/api/plans/qp/questions/Q-8/answer"
    expect "serve: another Host — 421"           "421" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "host: evil.example:$qport" -H "origin: http://evil.example:$qport" -d '{"option":1}' "$QU/api/plans/qp/questions/Q-8/answer"
    expect "serve: an extra field — 400"          "400" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"option":1,"junk":1}' "$QU/api/plans/qp/questions/Q-8/answer"
    expect "serve: the wrong write route — 404" "404" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"text":"x"}' "$QU/api/plans/qp/items/a/now"
    # stage events of the panel (ui-act) go through the same write check; the body is narrower than REST: start · deployed · done · wait only
    EVW=(-H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU")
    expect "serve: a stage event without the token — 403" "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "origin: http://$QU" -d '{"ev":"start"}' "$QU/api/plans/qp2/items/a/events"
    expect "serve: a stage event, another Origin — 403"   "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://evil.example" -d '{"ev":"start"}' "$QU/api/plans/qp2/items/a/events"
    expect "serve: a stage event as a form — 403"         "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: text/plain' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"ev":"start"}' "$QU/api/plans/qp2/items/a/events"
    expect "serve: a stage event, an extra field — 400"   "400" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"start","junk":1}' "$QU/api/plans/qp2/items/a/events"
    expect "serve: a stage event with a time — 400"       "400" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"start","at":"2026-01-01"}' "$QU/api/plans/qp2/items/a/events"
    expect "serve: drop is not a page event — 400"        "400" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"drop","why":"x"}' "$QU/api/plans/qp2/items/a/events"
    expect "serve: done without an effect — 422"          "422" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"done"}' "$QU/api/plans/qp2/items/a/events"
    expect "serve: a stage event from the page — written" '"ev":"start"' curl -s "${EVW[@]}" -d '{"ev":"start"}' "$QU/api/plans/qp2/items/a/events"
    expect "serve: the page's event is via ui" "'start/ui'" qq sql --plan qp2 "select ev || '/' || via a from events where item_uid = (select uid from items where plan = 'qp2' and key = 'a') order by id desc limit 1"
    # a fix of a stage event (the panel's "fix" form) goes through the same write check; the body is the REST one, rights and 409/404 are the core's
    fxu="$(qq sql --plan qp2 "select uid from events where item_uid = (select uid from items where plan = 'qp2' and key = 'a') order by id desc limit 1" | grep -oE '[0-9a-f]{8}-[0-9a-f-]{27}' | head -1)"
    FXP="$QU/api/plans/qp2/items/a/events/$fxu/fix"
    expect "serve: an event fix without the token — 403" "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "origin: http://$QU" -d '{"ev":"annul","why":"x"}' "$FXP"
    expect "serve: an event fix, another Origin — 403"   "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://evil.example" -d '{"ev":"annul","why":"x"}' "$FXP"
    expect "serve: an event fix as a form — 403"         "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: text/plain' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"ev":"annul","why":"x"}' "$FXP"
    expect "serve: an event fix, an extra field — 400"   "400" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"annul","why":"x","junk":1}' "$FXP"
    expect "serve: an event fix not from the list — 400" "400" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"erase","why":"x"}' "$FXP"
    expect "serve: an event fix without a reason — 400"  "400" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"annul"}' "$FXP"
    expect "serve: a fix of an unknown event — 404"      "404" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"annul","why":"x"}' "$QU/api/plans/qp2/items/a/events/00000000-0000-4000-8000-000000000000/fix"
    expect "serve: a trailing slash in the fix route — 404" "404" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"annul","why":"x"}' "$FXP/"
    expect "serve: an event fix from the page — written" '"annulled":true' curl -s "${EVW[@]}" -d '{"ev":"annul","why":"a wrong button"}' "$FXP"
    expect "serve: the same fix again — 409 (the core's order)" "409" curl -s -o /dev/null -w '%{http_code}' "${EVW[@]}" -d '{"ev":"annul","why":"a wrong button"}' "$FXP"
    expect "serve: the page's fix is via ui" "'annul/ui'" qq sql --plan qp2 "select ev || '/' || via a from event_fixes where event_uid = '$fxu' order by id desc limit 1"
    expect "serve: a GET path with PUT — 405" "405" curl -s -o /dev/null -w '%{http_code}' -X PUT "$QU/api/hanging"
    expect "serve: a read by another Host (DNS rebinding) — 421" "421" curl -s -o /dev/null -w '%{http_code}' -H "host: evil.example:$qport" "$QU/questions"
    expect "serve: broken percent-encoding in a write path — 400" "400" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"option":1}' "$QU/api/plans/%E0/questions/Q-1/answer"
    expect "serve: /api/questions?plan=none — 404" "404" curl -s -o /dev/null -w '%{http_code}' "$QU/api/questions?plan=nope"
    # the card writes of the boards page go through the same write check as answers
    expect "serve: a card write without the token — 403"  "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "origin: http://$QU" -d '{"board":"x","title":"t"}' "$QU/api/kcards"
    expect "serve: a card write, another Origin — 403"    "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://evil.example" -d '{"board":"x","title":"t"}' "$QU/api/kcards"
    expect "serve: a card write as a form — 403"          "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: text/plain' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"board":"x","title":"t"}' "$QU/api/kcards"
    expect "serve: a card write, an extra field — 400"    "400" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"board":"x","title":"t","junk":1}' "$QU/api/kcards"
    # the column writes of the boards page (POST /api/boards/col) — the same write check; the body is colBody (op from the list), GET is no route
    expect "serve: a column write without the token — 403" "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "origin: http://$QU" -d '{"board":"x","op":"add","title":"t"}' "$QU/api/boards/col"
    expect "serve: a column write, another Origin — 403"   "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://evil.example" -d '{"board":"x","op":"add","title":"t"}' "$QU/api/boards/col"
    expect "serve: a column write as a form — 403"         "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: text/plain' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"board":"x","op":"add","title":"t"}' "$QU/api/boards/col"
    expect "serve: a column write, an op not from the list — 400" "400" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"board":"x","op":"drop","col":"a"}' "$QU/api/boards/col"
    expect "serve: a column write, an extra field — 400"   "400" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"board":"x","op":"add","title":"t","junk":1}' "$QU/api/boards/col"
    expect "serve: a column write to no board — 404 (the core's)" "404" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"board":"nope/x","op":"add","title":"t"}' "$QU/api/boards/col"
    qq space add qs "QS" >/dev/null; qq board add qs/cols "Cols" --cols "A,B" >/dev/null
    expect "serve: a column added from the page — written" '"column":"c"' curl -s -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"board":"qs/cols","op":"add","title":"C","wip":2}' "$QU/api/boards/col"
    expect "serve: the page's column is in the board" "[a · b · c]" qq board ls
    expect "serve: GET of the column route — 404"           "404" curl -s -o /dev/null -w '%{http_code}' "$QU/api/boards/col"
    expect "serve: card archive is not a page write — 404" "404" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{}' "$QU/api/kcards/K-1/archive"
    expect "serve: a stage event with --take is not a page write — 400" "400" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"ev":"start","take":true}' "$QU/api/plans/qp/items/a/events"
    expect "serve: a stage event with days/cost is not a page write — 400" "400" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"ev":"done","effect":"x","days":3,"cost":1}' "$QU/api/plans/qp/items/a/events"
    expect "serve: a NUL in the effect — 400" "400" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"ev":"done","effect":"a\u0000b"}' "$QU/api/plans/qp/items/a/events"
    expect "serve: a trailing slash in the events route — 404" "404" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"ev":"start"}' "$QU/api/plans/qp/items/a/events/"
    expect "serve: boards are not a page write — 404"     "404" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://$QU" -d '{"space":"root","key":"x","title":"t"}' "$QU/api/boards"
    [ "$have_browser" = 1 ] && browser "http://$QU" questions /questions qp/Q-8 qp/Q-9 dropped=qp/Q-2
    # links to a question and the confirmation of an answer (28.12): a link #q-<plan>-<n> marks the card .tgt (the :target of a card drawn after the
    # page loaded is not relied on), brings it into view and focuses it — on the first draw and on a step to another question, to another tab;
    # a link to a question that is not in the list is said. An answer written from the page is recorded at once ("recorded: …"), the answer
    # controls are off until the fresh view shows it (one POST, not two); a failed read is said and retried; a poll in flight that answers with
    # the old list is dropped and the fresh read follows at once
    if [ "$have_browser" = 1 ]; then
        for i in 1 2 3; do qq ask qp "filler question for the links check number $i: yes or no?" --option yes --option no >/dev/null; done
        qq ask qp/a "answer target A: choose alpha or beta" --option alpha --option beta >/dev/null
        qq ask qp/a "answer target B: choose gamma or delta" --option gamma --option delta >/dev/null
        browser "http://$QU" qfocus '/questions?state=open#q-qp-14' q-qp-13 q-qp-8 q-ghost-99
        curl -s "$QU/api/questions?state=all" > "$T/qold.json"
        browser "http://$QU" qanswer '/questions?state=open&poll=60000' qp/Q-13 qp/Q-14 "$T/qold.json"
        expect "qanswer: one answer record for Q-13 (a second click cannot write again)" "│ 1 │" qq sql --plan qp "select count(*) c from question_events where ev = 'answer' and question_uid = (select uid from questions where plan = 'qp' and n = 13)"
        expect "qanswer: one answer record for Q-14 (the answer made while a poll was in flight)" "│ 1 │" qq sql --plan qp "select count(*) c from question_events where ev = 'answer' and question_uid = (select uid from questions where plan = 'qp' and n = 14)"
    fi
    kill "$qpid" 2>/dev/null; wait "$qpid" 2>/dev/null
    # serve not on loopback (--host 0.0.0.0): any network client would get the page — it has no write token, a write is 403
    hport=$(freeport); PLAN_DB="$QD" "$P" serve --host 0.0.0.0 --port "$hport" >/dev/null 2>"$T/qserve0.err" & hpid=$!
    if ready "$hport" "$hpid" "serve --host 0.0.0.0"; then
        curl -s "127.0.0.1:$hport/questions" | grep -q 'x-plan-write' && bad "serve --host 0.0.0.0: a write token in the page" || ok "serve --host 0.0.0.0: no write token in the page"
        expect "serve --host 0.0.0.0: a write — 403" "403" curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "x-plan-write: $wtok" -H "origin: http://127.0.0.1:$hport" -d '{"option":1}' "127.0.0.1:$hport/api/plans/qp/questions/Q-8/answer"
    fi
    kill "$hpid" 2>/dev/null; wait "$hpid" 2>/dev/null
    if [ "$have_browser" = 1 ]; then
        expect "window: an answer by option recorded, via ui" "'answer/ui/1'" qq sql --plan qp "select ev || '/' || via || '/' || option a from question_events where question_uid = (select uid from questions where plan = 'qp' and n = 8)"
        expect "window: own text recorded"           "from the window" qq show qp/Q-9
    fi
fi

# change an answer and reopen (the owner's decision of 09.11): an answer to an answered one is a new record, the current one is the last, the earlier one
# is visible in show, the stage journal, the feed and the report; reopening — the stage waits again; an answer to a dropped one — refused with a hint; a move keeps the order
qq add d A "stage d" 1 --plan qp >/dev/null
qn="$(qq ask qp/d "$QT" --option Saturday --option Sunday | grep -o 'qp/Q-[0-9]*')"
qq answer "$qn" --option 1 >/dev/null
expect "answer: to an answered one — the answer changes" "$qn answer changed (option 2) · earlier" qq answer "$qn" --option 2
expect "show: the earlier answer (dd.mm, who)"        "earlier answer ($(msk_today | awk -F- '{print $3"."$2}'), base owner): [option 1] Saturday" qq show "$qn"
expect "show: the current answer — the last"         "base owner): [option 2] Sunday" sh -c "PLAN_DB='$QD' '$P' show '$qn' | grep '^answer '"
expect "questions --answered: the current answer"     "→ [2] Sunday" qq questions --answered --plan qp
qq ls --plan qp | grep '^ *d ' | grep -q "waits" && bad "changing the answer set a wait — $(qq ls --plan qp | grep ' d ' | tr '\n' '|' | cut -c1-400)" || ok "changing the answer sets no wait"
expect "reopen-question without --why — a hint"   "reopen-question <plan>" qq reopen-question "$qn"
expect "reopen-question"                         "$qn reopened (was answered) · waits for the plan owner" qq reopen-question "$qn" --why "the answer is outdated: the window moved, decide again"
expect "reopen: the stage waits for a decision again"       "waits for a decision" sh -c "PLAN_DB='$QD' '$P' ls --plan qp | grep ' d '"
expect "reopen: of an open one — refused"               "is already open" qq reopen-question "$qn" --why "once more"
expect "reopen: among the open ones"                  "$qn " qq questions --plan qp
expect "answer after reopen"                     "$qn answered" qq answer "$qn" "after reopening — Sunday, the window at 10:00"
qq ls --plan qp | grep '^ *d ' | grep -q "waits" && bad "the answer after reopen did not clear the wait — $(qq ls --plan qp | grep ' d ' | tr '\n' '|' | cut -c1-400)" || ok "the answer after reopen cleared the wait"
expect "show: the reopening in the history"            "reopened (" qq show "$qn"
qd="$(qq ask qp/d "a second question to stage d: drop, then answer — an answer to a dropped one is refused" | grep -o 'qp/Q-[0-9]*')"
qq drop-question "$qd" --why "gone: decided on a call" >/dev/null
expect "answer to a dropped one — refused, reopen first" "reopen it first (aiplan reopen-question $qd" qq answer "$qd" "too late"
expect "reopen of a dropped one"                          "$qd reopened (was dropped)" qq reopen-question "$qd" --why "back: the call did not decide"
expect "answer after reopening a dropped one"       "$qd answered" qq answer "$qd" "decided by email"
expect "stage journal: a changed answer"          "reanswer — ${qn#qp/}: Sunday" qq show qp/d
expect "stage journal: a reopening"              "reopen — ${qn#qp/}: the answer is outdated" qq show qp/d
expect "feed: --ev reanswer"                    "$qn" qq feed --plan qp --ev reanswer
expect "feed: --ev reopen"                      "reopened" qq feed --plan qp --ev reopen
expect "report --day: answer changed"             "- answer changed" qq report --day --plan qp
expect "report --day: reopened"                "- reopened" qq report --day --plan qp
qq report --day --plan qp --json | node -e 'let b="";process.stdin.on("data",(c)=>b+=c).on("end",()=>{const v=JSON.parse(b),q=v.questions,id=process.argv[1],d=process.argv[2];
    process.exit(q.changed.some((r)=>r.id===id&&r.was==="Saturday"&&r.wasOption===1&&r.answer==="Sunday"&&r.option===2)&&q.reopened.some((r)=>r.id===id&&r.was==="answered")&&q.reopened.some((r)=>r.id===d&&r.was==="dropped")
        &&q.resolved.filter((r)=>r.id===id).length===2&&v.totals.questions.changed>=1&&v.totals.questions.reopened>=2?0:1)})' "$qn" "$qd" \
    && ok "report --json: changed (was/now) and reopened (from which state) in the period" || bad "report --json: question changes — $(qq report --day --plan qp --json | node -e 'let b="";process.stdin.on("data",(c)=>b+=c).on("end",()=>{const q=JSON.parse(b).questions;console.log(JSON.stringify({changed:q.changed,reopened:q.reopened}).slice(0,600))})')"
qq export --plan qp > "$T/qp3.json"
expect "import: changes and reopenings move" "reopened (" sh -c "PLAN_DB='$QD' '$P' import '$T/qp3.json' --plan qp3 >/dev/null && PLAN_DB='$QD' '$P' show 'qp3/${qn#qp/}'"
expect "import: the current answer — the last"       "after reopening" sh -c "PLAN_DB='$QD' '$P' show 'qp3/${qn#qp/}' | grep '^answer '"
# a move with a broken order (an answer to a dropped one without a reopen) — refused
node -e 'const f=process.argv[1],x=JSON.parse(require("fs").readFileSync(f,"utf8"));const q=x.questions.find((q)=>!x.question_events.some((e)=>e.question_uid===q.uid));x.question_events.push({question_uid:q.uid,ev:"drop",at:q.at,text:"dropped"},{question_uid:q.uid,ev:"answer",at:q.at,text:"on a dropped one"});require("fs").writeFileSync(f+".bad",JSON.stringify(x))' "$T/qp3.json"
expect "import: an answer to a dropped one in a move — refused" "needs a reopen first" qq import "$T/qp3.json.bad" --plan qp4

# ── a question of points (18.11): the question's points (title, options with explanations, multi, recommendation), an answer by points, a partial
# answer ("answered k of n", the stage waits), meaning refusals, --parts-file, REST of the shared service (allow list, 400 of an old server) and
# old code on a base where the new one already wrote a multi-point question
PTD="$(newdb qparts)"; QPSRV_DB="$(newdb qpsrv)"; QPLOC_DB="$(newdb qplocal)" # qpsrv — the shared service, qplocal — the bridge's client base
qp2() { PLAN_DB="$PTD" "$P" "$@"; }
qp2 init qpt "Points" >/dev/null; qp2 track A "Track" --plan qpt >/dev/null; qp2 add a A "stage a" 1 --plan qpt >/dev/null; qp2 add b A "stage b" 1 --plan qpt >/dev/null
PASK=(--part "Rollout window" --title "Window" --option "Saturday :: lighter load" --option "Sunday" --rec 1
      --part "Where to roll out" --option "host-1" --option "host-2" --multi --rec 1,2)
expect "points: ask — \"points 2\" in the output" "recorded [local]: qpt/Q-1 → qpt/a · addressee plan owner · points 2" qp2 ask qpt/a "context: the November wave layout" "${PASK[@]}"
qp2 show qpt/Q-1 --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);process.exit(v.id==="qpt/Q-1"&&v.total===2&&Array.isArray(v.parts)&&v.parts.length===2&&v.parts.every(p=>Array.isArray(p.options))&&v.to&&v.asker&&Array.isArray(v.items)&&v.items[0].id==="qpt/a"?0:1)})' && ok "show Q --json: the whole question view — points, options, addressee, asker, stages (chat bridge)" || bad "show Q --json — $(qp2 show qpt/Q-1 --json | head -c 300)"
expect "points: show — the point's title and text" "1. [Window] Rollout window" qp2 show qpt/Q-1
expect "points: show — an option's explanation" "1) Saturday — lighter load" qp2 show qpt/Q-1
expect "points: show — a recommendation by numbers" "recommendation: host-1, host-2" qp2 show qpt/Q-1
expect "points: show — the common context" "context: the November wave layout" qp2 show qpt/Q-1
expect "points: show — the state \"answered 0 of 2\"" "answered 0 of 2" qp2 show qpt/Q-1
expect "points: questions — each point" "2. Where to roll out" qp2 questions --plan qpt
expect "points: questions — \"answered 0 of 2\"" "answered 0 of 2" qp2 questions --plan qpt
expect "points: Hanging — the first unanswered point" "Window · answered 0 of 2" qp2 hanging
expect "points: --title before --part — refused" "ask: --title belongs to a point, after --part" qp2 ask qpt/a "context" --title "x" --part "point"
expect "points: --option before --part — refused" "--option before the first --part" qp2 ask qpt/a "context" --option "x" --part "point"
expect "points: an empty point text — refused" "part 1: text 1…4000 characters" qp2 ask qpt/a "context" --part ""
expect "points: labels repeat — refused" "part 1: option labels repeat" qp2 ask qpt/a "context" --part "point" --option "yes" --option "yes"
expect "points: a recommendation outside the options — refused" "part 1: recommendation: option numbers 1…2" qp2 ask qpt/a "context" --part "point" --option "yes" --option "no" --rec 3
expect "points: several recommendations without multi — refused" "several recommendations without multi" qp2 ask qpt/a "context" --part "point" --option "yes" --option "no" --rec 1,2
qp2 ask qpt/b "context" --part "Who decides" --rec "ask the owner" >/dev/null
expect "points: a recommendation as text" "recommendation: ask the owner" qp2 show qpt/Q-2
expect "points: an answer without --part — refused with a hint" "the question has 2 parts — answer by part: --part N" qp2 answer qpt/Q-1 "a common answer"
expect "points: a partial answer" "recorded [local]: qpt/Q-1 answer by points 1 · answered 1 of 2" qp2 answer qpt/Q-1 --part 1 --option 2
expect "points: questions — \"answered 1 of 2\"" "answered 1 of 2" qp2 questions --plan qpt
expect "points: Hanging — the next unanswered one" "Where to roll out · answered 1 of 2" qp2 hanging
qp2 ls --plan qpt | grep ' a ' | grep -q "waits for a decision" && ok "points: a partial answer — the stage still waits" || bad "points: a partial answer cleared the wait: $(qp2 ls --plan qpt)"
expect "points: the same answer — refused" "the answer is the same — nothing to change" qp2 answer qpt/Q-1 --part 1 --option 2
expect "points: an option outside the point — refused" "part 1: options are numbers 1…2" qp2 answer qpt/Q-1 --part 1 --option 3
expect "points: an answer as text only" "answer by points 2 · answered 2 of 2" qp2 answer qpt/Q-1 --part 2 "decide in C"
expect "points: show — a point's answer by option" "answer $(msk_today | awk -F- '{print $3"."$2}') (base owner): [2] Sunday" qp2 show qpt/Q-1
expect "points: show — a point's answer as text" "base owner): decide in C" qp2 show qpt/Q-1
expect "points: the question is answered" "answered" sh -c "PLAN_DB='$PTD' '$P' questions --answered --plan qpt | grep 'qpt/Q-1'"
qp2 ls --plan qpt | grep '^ *a ' | grep -q "waits" && bad "points: the last point did not clear the wait — $(qp2 ls --plan qpt | grep ' a ' | tr '\n' '|' | cut -c1-400)" || ok "points: all points answered — the stage does not wait"
# --parts-file — the same JSON array (the REST form); an answer to two points with one command
node -e "require('fs').writeFileSync('$T/qparts.json', JSON.stringify([{text:'Window from a file', title:'File', options:[{label:'yes', description:'checked'},{label:'no'}], rec:{options:[1]}},{text:'Point text', multi:true}]))"
node -e "require('fs').writeFileSync('$T/qparts11.json', JSON.stringify(Array.from({length:11},(_,i)=>({text:'point '+(i+1)}))))"
node -e "require('fs').writeFileSync('$T/qparts-obj.json', '{}')"
expect "points: --parts-file — points from JSON" "· points 2" qp2 ask qpt/a "context from a file" --parts-file "$T/qparts.json"
expect "points: --parts-file and --part — refused" "one of the two" qp2 ask qpt/a "context" --parts-file "$T/qparts.json" --part "point"
expect "points: --parts-file not an array — refused" "a JSON array of points" qp2 ask qpt/a "context" --parts-file "$T/qparts-obj.json"
expect "points: 11 points — refused" "parts: 1…10" qp2 ask qpt/a "context" --parts-file "$T/qparts11.json"
expect "points: two points with one command" "answer by points 1, 2 · answered 2 of 2" qp2 answer qpt/Q-3 --part 1 --option 1 --part 2 "own text"
expect "parts: part answers in show" "answer $(msk_today | awk -F- '{print $3"."$2}') (base owner): [1] yes" qp2 show qpt/Q-3
# shared service: parts through PLAN_URL (client), REST view, an extra field in a part is 400, a body with parts to an old server is a clear refusal
QPK="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
qpport=$(freeport); PLAN_DB="$QPSRV_DB" PLAN_SERVICE_KEY="$QPK" "$P" serve --shared --port "$qpport" >/dev/null 2>"$T/qpsrv.err" & qppid=$!
if ready "$qpport" "$qppid" "shared service (parts)"; then
    QPU="http://127.0.0.1:$qpport"
    xq() { XDG_RUNTIME_DIR="$T/rtq" PLAN_DB="$QPLOC_DB" PLAN_URL="$QPU" PLAN_SERVICE_KEY="$QPK" PLAN_REMOTE_ACTOR='{"id":"71","email":"own@x.ru","name":"Olga"}' "$P" "$@"; }
    qcurl() { curl -s -H "x-service-key: $QPK" -H "x-acting-user-id: 71" -H 'content-type: application/json' "$@"; }
    xq init prt "Server parts" --shared >/dev/null; xq track A "Track" --plan prt >/dev/null; xq add a A "stage a" 1 --plan prt >/dev/null
    expect "REST: ask with parts — server" "recorded [server]: prt/Q-1 → prt/a · addressee own · points 2" xq ask prt/a "context of the server question" "${PASK[@]}"
    expect "REST: partial answer by part" "answer by points 1 · answered 1 of 2" xq answer prt/Q-1 --part 1 --option 1
    expect "REST: questions — answered 1 of 2" "answered 1 of 2" xq questions --plan prt
    expect "REST: question view — parts and answer" '"answered":1' qcurl "$QPU/api/plans/prt/questions/Q-1"
    expect "REST: question view — part title" '"title":"Window"' qcurl "$QPU/api/plans/prt/questions/Q-1"
    expect "REST: extra field in a part — 400" "400" qcurl -o /dev/null -w '%{http_code}' -d '{"text":"x","parts":[{"text":"p","junk":1}]}' "$QPU/api/plans/prt/questions"
    expect "REST: extra field in a part answer — 400" "400" qcurl -o /dev/null -w '%{http_code}' -d '{"parts":[{"n":1,"options":[1],"junk":1}]}' "$QPU/api/plans/prt/questions/Q-1/answer"
    expect "REST: >10 parts — 400" "400" qcurl -o /dev/null -w '%{http_code}' -d "{\"text\":\"x\",\"parts\":$(node -e 'process.stdout.write(JSON.stringify(Array.from({length:11},(_,i)=>({text:"p"+(i+1)}))))')}" "$QPU/api/plans/prt/questions"
    expect "REST: answer by parts — server" "answer by points 2 · answered 2 of 2" xq answer prt/Q-1 --part 2 "decide in C"
    # publish of a local plan with a multi-part question and a part answer: parts and answers reach the server
    xq init lpq "Local parts" >/dev/null; xq track A "Track" --plan lpq >/dev/null; xq add a A "stage a" 1 --plan lpq >/dev/null
    xq ask lpq/a "context of the local question" "${PASK[@]}" >/dev/null; xq answer lpq/Q-1 --part 1 --option 1 >/dev/null
    expect "publish: plan with parts accepted by the server" "lpq" xq publish lpq
    expect "publish: on the server — parts and the partial answer" '"answered":1' qcurl "$QPU/api/plans/lpq/questions/Q-1"
    expect "publish: on the server — part title" '"title":"Window"' qcurl "$QPU/api/plans/lpq/questions/Q-1"
    node -e "require('fs').writeFileSync('$T/qparts-bad.json', JSON.stringify([{text:'p', junk:1}]))"
    expect "REST: body with parts to an old server — clear refusal" "the server does not know question parts; update the server first" xq ask prt/a "context" --parts-file "$T/qparts-bad.json"
    expect "REST: the old server did not record the question" "1" sh -c "curl -s -H \"x-service-key: $QPK\" -H 'x-acting-user-id: 71' '$QPU/api/questions?state=all&plan=prt' | node -e 'let b=\"\";process.stdin.on(\"data\",c=>b+=c).on(\"end\",()=>process.stdout.write(String(JSON.parse(b).rows.length)))'"
fi
kill "$qppid" 2>/dev/null; wait "$qppid" 2>/dev/null

# Questions window: three parts with explanations and recommendations, a harmful label as text; parts 1+3 in one record, then part 2.
qptui="$(qp2 ask qpt/a "Shared context for checking three related decisions in the questions window" \
    --part "First part **with markup**" --title "P1" \
    --option 'option `<img src=x onerror=window.__xss=7>` :: explanation of the **first**' --option "another :: second text" --rec 1 \
    --part "Second part" --title "P2" --option "one" --option "two" --multi --rec 1,2 \
    --part "Third part, free text" --title "P3")" >/dev/null
qptid="$(printf '%s\n' "$qptui" | grep -o 'qpt/Q-[0-9]*' | head -1)"
qtport=$(freeport); PLAN_DB="$PTD" "$P" serve --port "$qtport" >/dev/null 2>"$T/qptserve.err" & qtpid=$!
if ready "$qtport" "$qtpid" "serve of the parts window"; then
    [ "$have_browser" = 1 ] && browser "http://127.0.0.1:$qtport" qparts "/questions?plan=qpt" "$qptid" "/p/qpt#a"
fi
kill "$qtpid" 2>/dev/null; wait "$qtpid" 2>/dev/null

# ── a stage's "remaining" (10.11): aiplan now / start --now / log --item --now — locally and on the shared service (REST, rights), Hanging by "when",
# ls, show (current and history), feed (--kind now), transfer, the journal is immutable; page: panel, Hanging, link to the question
ND="$(newdb now)"; NSRV_DB="$(newdb nsrv)"; NLOC_DB="$(newdb nlocal)" # nsrv is the shared service, nlocal the client base
nn() { PLAN_DB="$ND" "$P" "$@"; }
nn init nw "Remaining" >/dev/null; nn track A "Track" --plan nw >/dev/null
for k in a b c d; do nn add $k A "stage $k" 1 --plan nw >/dev/null; done
nn deployed nw/b >/dev/null; nn deployed nw/d >/dev/null
nn ask nw/c "a question that the remaining refers to: a window on Saturday or Sunday, I recommend Saturday" >/dev/null 2>&1
expect "now: set"                           "recorded [local]: $(msk_today) nw/b remaining — observe for a day · held by: nw/Q-1" nn now nw/b "observe for a day" --held "nw/Q-1"
expect "now: with a date"                   "nw/d remaining — close with an effect · by 15.11" nn now nw/d "close with an effect" --by 2026-11-15
expect "now: bad date — refused"            "date YYYY-MM-DD" nn now nw/d "x" --by 2026-13-01
expect "now: no text — hint"                "now <plan>/<key>" nn now nw/d
expect "now: remove with --by — hint"       "without --by and --held" nn now nw/d - --by 2026-11-15
expect "now: the same — refused"            "nothing to change" nn now nw/d "close with an effect" --by 2026-11-15
expect "start --now — event and remaining"  "nw/a remaining — build the stand" nn start nw/a --now "build the stand" --by 2026-11-12
expect "start --by without --now — hint"    "go together with --now" nn start nw/c --by 2026-11-12
expect "log --item --now"                    "nw/a remaining — run A/B" nn log "stand built" --item nw/a --now "run A/B" --by 2026-11-13
expect "log --now without --item — refused"  "only with --item" nn log "x" --plan nw --unplanned --why "$UW" --now "y"
expect "ls: remaining in short"              "remaining: run A/B (by 13.11)" nn ls --plan nw
expect "show: current and history"           "was $(msk_today): build the stand · by 12.11" nn show nw/a
expect "show: current"                       "remaining: run A/B · by 13.11" nn show nw/a
# Hanging: the line carries the remaining; inside a kind, ordered by "when" (d by 15.11 before b without a date)
expect "hanging: remaining on the line"      "remaining: close with an effect · by 15.11" nn hanging
[ "$(nn hanging --plain | awk -F'\t' '$2 == "observe" { print $1 }' | tr '\n' ' ')" = "nw/d nw/b " ] && ok "hanging: inside a kind — by when, no date last" || bad "hanging: order — $(nn hanging --plain)"
expect "now: remove"                         "nw/d remaining — removed" nn now nw/d -
expect "now: remove removed — refused"       "nothing to withdraw" nn now nw/d -
expect "feed: --kind now"                    "remaining removed" nn feed --plan nw --kind now
expect "feed: --ev now"                      "observe for a day · held by: nw/Q-1" nn feed --plan nw --ev now
nn feed --plan nw --kind event | grep -q "remaining" && bad "feed: --kind event has remaining" || ok "feed: --kind event — no remaining"
expect "remaining journal is not updated"    "append-only" dbx "$ND" "update item_now set text='x'"
expect "remaining journal is not deleted"    "append-only" dbx "$ND" "delete from item_now"
nn add e A "stage e" 1 --plan nw >/dev/null; nn now nw/e "x" >/dev/null
expect "rm of a stage with remaining — refused" "has «remaining» records" nn rm nw/e
nn export --plan nw > "$T/nw.json"
expect "import: remaining is carried over"   "remaining: run A/B" sh -c "PLAN_DB='$ND' '$P' import '$T/nw.json' --plan nw2 >/dev/null && PLAN_DB='$ND' '$P' show nw2/a"
# shared service: REST POST …/items/<k>/now, rights as for an event (a non-owner writes), private means no plan, the shape is a whitelist
NKEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
nsport=$(freeport); PLAN_DB="$NSRV_DB" PLAN_SERVICE_KEY="$NKEY" "$P" serve --shared --port "$nsport" >/dev/null 2>"$T/nsrv.err" & nspid=$!
if ready "$nsport" "$nspid" "shared service (remaining)"; then
    NU="http://127.0.0.1:$nsport"
    n1() { PLAN_DB="$NLOC_DB" PLAN_URL="$NU" PLAN_SERVICE_KEY="$NKEY" PLAN_REMOTE_ACTOR='{"id":"31","email":"own@x.ru","name":"Olga"}' "$P" "$@"; }
    n2() { PLAN_DB="$NLOC_DB" PLAN_URL="$NU" PLAN_SERVICE_KEY="$NKEY" PLAN_REMOTE_ACTOR='{"id":"32","email":"bob@x.ru","name":"Bob"}' "$P" "$@"; }
    ncurl() { curl -s -H "x-service-key: $NKEY" -H "x-acting-user-id: $1" -H 'content-type: application/json' "${@:2}"; }
    n1 init ns "Server" --shared >/dev/null; n1 track A "Track" --plan ns >/dev/null; n1 add a A "stage" 1 --plan ns >/dev/null
    expect "remote: now — a non-owner writes (like an event)" "recorded [server]: $(msk_today) ns/a remaining — finish the rollout" n2 now ns/a "finish the rollout" --by 2026-11-20 --held "ns/Q-1"
    expect "remote: ls — remaining"            "remaining: finish the rollout (by 20.11)" n1 ls --plan ns
    expect "remote: show — remaining author"   "remaining: finish the rollout · by 20.11 · held by: ns/Q-1 ($(msk_today), Bob)" n1 show ns/a
    expect "remote: start --now"               "ns/a remaining — second" n1 start ns/a --now "second"
    expect "REST: plan view — now on the stage" '"now":{"text":"second","by":null,"held":null' ncurl 31 "$NU/api/plans/ns"
    expect "REST: extra field — 400"           "400" ncurl 31 -o /dev/null -w '%{http_code}' -d '{"text":"x","junk":1}' "$NU/api/plans/ns/items/a/now"
    expect "REST: no text — 400"               "400" ncurl 31 -o /dev/null -w '%{http_code}' -d '{"by":"2026-11-20"}' "$NU/api/plans/ns/items/a/now"
    expect "REST: bad date — 400"              "400" ncurl 31 -o /dev/null -w '%{http_code}' -d '{"text":"x","by":"20.11"}' "$NU/api/plans/ns/items/a/now"
    expect "REST: text null — remove"          '"now":null' ncurl 32 -d '{"text":null}' "$NU/api/plans/ns/items/a/now"
    expect "REST: feed kind=now"               '"src":"now"' ncurl 31 "$NU/api/feed?plan=ns&kind=now"
    n1 init nsp "Private" --shared >/dev/null; n1 track A "Track" --plan nsp >/dev/null; n1 add a A "stage" 1 --plan nsp >/dev/null
    dbx "$NSRV_DB" "update plans set visibility = 'private' where name = 'nsp'"
    expect "REST: private to another — 404"    "404" ncurl 32 -o /dev/null -w '%{http_code}' -d '{"text":"x"}' "$NU/api/plans/nsp/items/a/now"
    expect "REST: private to the owner — written" '"now":{"text":"mine"' ncurl 31 -d '{"text":"mine"}' "$NU/api/plans/nsp/items/a/now"
fi
kill "$nspid" 2>/dev/null; wait "$nspid" 2>/dev/null
# page: stage panel — the Remaining block (current, "by", "held by" with a link to the question, history folded), Hanging — the remaining line
if [ "$have_browser" = 1 ]; then
    nport=$(freeport); PLAN_DB="$ND" "$P" serve --port "$nport" >/dev/null 2>"$T/nserve.err" & npid=$!
    ready "$nport" "$npid" "serve remaining" && browser "http://127.0.0.1:$nport" now "/p/nw#a" "run A/B" "build the stand" "/p/nw#b" "nw/Q-1" "observe for a day"
    kill "$npid" 2>/dev/null; wait "$npid" 2>/dev/null
fi

# ── cut (plan-cut-lint): a started stage ends earlier than its open inputs — the line "cut: waits for …" in Hanging, the cut field in views ──
CT="$(newdb cut)"; ct() { PLAN_DB="$CT" "$P" "$@"; }
ct init cl "Cut" >/dev/null; ct track A "Track" --plan cl >/dev/null
ct init cl2 "Another plan" >/dev/null; ct track T "Track" --plan cl2 >/dev/null
ct add z T "zed" 5 --plan cl2 >/dev/null
ct add a2 A "a two" 3 --plan cl >/dev/null
ct add a3 A "a three" 2 --plan cl >/dev/null
ct add b A "bee" 1 --plan cl --waits a2 >/dev/null
ct add c A "cee" 1 --plan cl --waits b >/dev/null
ct add d A "dee" 1 --plan cl --waits a2 >/dev/null
ct add e A "ee" 1 --plan cl --waits a2,a3 >/dev/null
ct add p A "parked input" 2 --plan cl >/dev/null
ct add f A "ef" 1 --plan cl --waits p >/dev/null
ct add g A "gee" 1 --plan cl --waits cl2/z >/dev/null
for x in b c e f g; do ct start "cl/$x" >/dev/null; done
ct park cl/p --why "cut test: a parked input has no forecast" >/dev/null
expect "cutlint: hanging — the cut line"           "cut: waits for a2 (forecast" ct hanging
expect "cutlint: hanging — two inputs, and 1 more" "but itself ends" ct hanging
expect "cutlint: hanging — and more"               "and 1 more" ct hanging
expect "cutlint: hanging --plain — late line"      "cl/b	late" ct hanging --plain
expect "cutlint: show — cut with a2"               '"id": "a2"' ct show cl/b
expect "cutlint: transitive — cut of c through b"  '"id": "a2"' ct show cl/c
ct show cl/c | sed -n '/"cut": \[/,/\]/p' | grep -q '"b"' && bad "cutlint: a same-day input got into cut" || ok "cutlint: an input ending no later than the stage — outside cut"
expect "cutlint: cross-plan — address cl2/z"       '"id": "cl2/z"' ct show cl/g
expect "cutlint: cross-plan — line in Hanging"     "cl/g	late" ct hanging --plain
ct hanging --plain | grep -q "^cl/d	" && bad "cutlint: an unstarted stage hangs" || ok "cutlint: an unstarted stage — no line"
ct hanging --plain | grep -q "^cl/f	" && bad "cutlint: a parked input gave a line" || ok "cutlint: a parked input — no forecast, no lines"
ct deployed cl2/z >/dev/null
ct hanging --plain | grep -q "^cl/g	" && bad "cutlint: a deployed cross-plan input gave a line" || ok "cutlint: a cross-plan input under observation — no cut"
ct deployed cl/a3 >/dev/null
ct hanging | grep "cut:" | grep -q "a3" && bad "cutlint: deployed input a3 in the reason" || ok "cutlint: an input under observation — not an input"
ct done cl/a2 --effect "input closed — no cut" >/dev/null
ct hanging --plain | grep -qE "^cl/(b|c)	" && bad "cutlint: closed input — lines remain: $(ct hanging --plain)" || ok "cutlint: closed input — no more cut"
# page (plan-cut-lint, group 2): bar b has class cut and the line "cut: waits for a2 (forecast dd.mm)" in the tooltip, bar a2 has no cut;
# panel b has a "cut:" block with a link to a2 (a click opens a2 in the same panel); the harmful title of a2 does not run; checks "cutlint ui: …"
if [ "$have_browser" = 1 ]; then
    CUI="$(newdb cutui)"; cu() { PLAN_DB="$CUI" "$P" "$@"; }
    cu init cut "Cut UI" >/dev/null; cu track A "Track" --plan cut >/dev/null
    cu add a2 A "a two <img src=x onerror=window.__xss=1>" 3 --plan cut >/dev/null
    cu add b A "bee" 1 --plan cut --waits a2 >/dev/null
    cu start cut/b >/dev/null
    cu show cut/b | grep -q '"id": "a2"' || bad "cutlint ui: fixture — cut/b has no cut, the page has nothing to show"
    uport=$(freeport); PLAN_DB="$CUI" "$P" serve --port "$uport" >/dev/null 2>"$T/cutui.err" & upid=$!
    ready "$uport" "$upid" "serve cut" && browser "http://127.0.0.1:$uport" cutlint "/p/cut#b" a2 "a two <img src=x onerror=window.__xss=1>"
    kill "$upid" 2>/dev/null; wait "$upid" 2>/dev/null
fi
# page: "program state" in the "about the plan" box (plan page only) — the critical path to the milestone in date order, the stage in progress
# with its remaining (overdue), the open pilot and question with their links, incidental stages folded and capped; a harmful title stays text;
# "All plans" summary has no section. Checks "progstate ui: …"
if [ "$have_browser" = 1 ]; then
    PSD="$(newdb progstate)"; psq() { PLAN_DB="$PSD" "$P" "$@"; }
    PSE="end <img src=x onerror=window.__xss=1>"
    psq init ps "Program state" >/dev/null; psq track A "Track" --plan ps >/dev/null
    psq add a A "alpha" 2 --plan ps >/dev/null
    psq add b A "$PSE" 2 --plan ps --waits a >/dev/null
    psq add p A "piloted" 1 --plan ps >/dev/null
    psq add c A "side with a question" 1 --plan ps >/dev/null
    for k in 1 2 3 4 5 6 7 8 9 10; do psq add "s$k" A "side $k" 1 --plan ps >/dev/null; done
    psq milestone b --plan ps >/dev/null
    psq start ps/a --at 2026-01-05 --now "finish the **rollout**" --by 2026-01-06 >/dev/null
    psq pilot ps/p "canary for the program state" --where "host-1" --criterion "0 errors per day" --next "2999-01-01 10:00" >/dev/null
    psq ask ps/c "a question for the program state: Saturday or Sunday? I recommend Saturday" >/dev/null
    psport=$(freeport); PLAN_DB="$PSD" "$P" serve --port "$psport" >/dev/null 2>"$T/psserve.err" & pspid=$!
    ready "$psport" "$pspid" "serve program state" && browser "http://127.0.0.1:$psport" progstate ps "alpha|$PSE" a "finish the rollout" ps/P-1 ps/Q-1 11
    kill "$pspid" 2>/dev/null; wait "$pspid" 2>/dev/null
fi
# page: "Hanging" — the "who" column (the assignee by name, "—" without one) and the ?who= filter (one person's rows, in the address; an unknown or
# malformed key is dropped); a harmful person name stays text. Checks "hangwho ui: …"
if [ "$have_browser" = 1 ]; then
    HWD="$(newdb hangwho)"; hwq() { PLAN_DB="$HWD" "$P" "$@"; }
    HWE="<img src=x onerror=window.__xss=1>"
    hwq person ann "Ann Lee" >/dev/null; hwq person eve "$HWE" >/dev/null
    hwq init hw "Hanging who" >/dev/null; hwq track A "Track" --plan hw >/dev/null
    hwq add a A "ann one" 2 --plan hw --who ann >/dev/null; hwq add b A "ann two" 2 --plan hw --who ann >/dev/null
    hwq add e A "eve one" 2 --plan hw --who eve >/dev/null; hwq add n A "nobody's" 1 --plan hw >/dev/null
    for k in a b e; do hwq start "hw/$k" --at 2026-01-05 >/dev/null; done
    hwq ask hw/n "a question without an assignee: yes or no? I recommend yes" >/dev/null 2>&1
    hwport=$(freeport); PLAN_DB="$HWD" "$P" serve --port "$hwport" >/dev/null 2>"$T/hwserve.err" & hwpid=$!
    ready "$hwport" "$hwpid" "serve hanging who" && browser "http://127.0.0.1:$hwport" hangwho ann "Ann Lee" eve "$HWE"
    kill "$hwpid" 2>/dev/null; wait "$hwpid" 2>/dev/null
fi
# page: Gantt zoom (?zoom=day|week|month) — header and bars at each level, the today line by the formula, the default geometry, ?zoom=bogus → day,
# the choice in the address and the browser, "All plans" and the stage panel at each level. Checks "zoom ui: …"
if [ "$have_browser" = 1 ]; then
    ZMD="$(newdb zoom)"; zmq() { PLAN_DB="$ZMD" "$P" "$@"; }
    zmq init zm "Zoom" >/dev/null; zmq track A "Track" --plan zm >/dev/null
    zmq add a A "started today" 3 --plan zm >/dev/null
    zmq add b A "one day" 1 --plan zm --waits a >/dev/null
    zmq milestone b --plan zm >/dev/null
    zmq start zm/a >/dev/null
    zmport=$(freeport); PLAN_DB="$ZMD" "$P" serve --port "$zmport" >/dev/null 2>"$T/zmserve.err" & zmpid=$!
    ready "$zmport" "$zmpid" "serve zoom" && browser "http://127.0.0.1:$zmport" zoom zm a b
    kill "$zmpid" 2>/dev/null; wait "$zmpid" 2>/dev/null
fi
# page: "All plans" rollup — "plans only" / "expand all", ?collapse= in the address, the plan's dates in its row, the milestone and its slip,
# arrows between folded plans, the plan tooltip with planned and forecast dates. ru/a grows 2 → 40 days after the baseline: the milestone ru/m
# slips by +38 working days whatever the weekday, and ru is the rightmost bar of the canvas (its slip label must fit). Only ru/a has an assignee
# (rp): ?who=rp must not change ru's dates and slip. rw's milestone z is added after the baseline (no baseline of its own) and rw/c grows 1 → 3:
# rw's slip is its last end against the latest baseline end, +3 working days whatever the weekday. Checks "rollup ui: …"
if [ "$have_browser" = 1 ]; then
    RUD="$(newdb rollup)"; ruq() { PLAN_DB="$RUD" "$P" "$@"; }
    ruq person rp "Rollup Person" >/dev/null
    ruq init ru "Rollup A" >/dev/null; ruq track A "Track" --plan ru >/dev/null
    ruq add a A "first of A" 2 --plan ru --who rp >/dev/null; ruq add m A "milestone of A" 1 --plan ru --waits a >/dev/null; ruq milestone m --plan ru >/dev/null
    ruq init rv "Rollup B" >/dev/null; ruq track B "Track" --plan rv >/dev/null; ruq add b B "waits for A" 2 --plan rv --waits ru/m >/dev/null
    ruq init rw "Rollup C" >/dev/null; ruq track C "Track" --plan rw >/dev/null; ruq add c C "on its own" 1 --plan rw >/dev/null
    for p in ru rv rw; do ruq rebaseline --plan "$p" --why "baseline" >/dev/null; done
    ruq set ru/a --dur 40 >/dev/null
    ruq add z C "late milestone" 1 --plan rw --waits c --unplanned --why "$UW" >/dev/null; ruq milestone z --plan rw >/dev/null; ruq set rw/c --dur 3 >/dev/null
    ruport=$(freeport); PLAN_DB="$RUD" "$P" serve --port "$ruport" >/dev/null 2>"$T/ruserve.err" & rupid=$!
    ready "$ruport" "$rupid" "serve rollup" && browser "http://127.0.0.1:$ruport" rollup ru rv rw 38 3 rp
    kill "$rupid" 2>/dev/null; wait "$rupid" 2>/dev/null
fi
# ── pilots inside a stage (10.11): aiplan pilot / check / pilot-close / pilots / show — locally and on the shared service (REST, close rights),
# stage under observation, Hanging (nearest check on top, overdue), feed (--kind pilot), permanent link, transfer; the Pilots window
PD="$(newdb pilot)"; pq() { PLAN_DB="$PD" "$P" "$@"; }
pq init pi "Pilots" >/dev/null; pq track A "Track" --plan pi >/dev/null
for k in a b c; do pq add $k A "stage $k" 1 --plan pi >/dev/null; done
PF=(--where "host-3, customers 42 and 77" --criterion "0 errors per day, p95 no worse than the baseline")
expect "pilot: open — id and check"          "recorded [local]: pi/P-1 → pi/a · check 11.12 10:00" pq pilot pi/a "canary on **host-3**" "${PF[@]}" --next "2099-12-11 10:00"
expect "pilot: no --criterion — hint (the stage has no pilots yet)"   "no --criterion" pq pilot pi/b "x" --where w --next 2027-01-11
expect "pilot: bad check — refused"           "YYYY-MM-DD HH:MM" pq pilot pi/a "x" "${PF[@]}" --next "11.01.2026"
expect "pilot: second on the stage (overdue)" "pi/P-2 → pi/a" pq pilot pi/a "second pilot of the stage" "${PF[@]}" --next 2026-11-01
expect "ls: a stage with a pilot — deployed"  "deployed" sh -c "PLAN_DB='$PD' '$P' ls --plan pi | grep ' a '"
expect "hanging: pilots"                      "pilots (2)" pq hanging
expect "hanging: overdue is marked"           "pi/P-2         01.11        ⚠️ overdue" pq hanging
[ "$(pq hanging --plain | awk -F'\t' '$2 == "pilot" { print $1 }' | tr '\n' ' ')" = "pi/P-2 pi/P-1 " ] && ok "hanging --plain: pilots — nearest check on top, by pilot address" || bad "hanging --plain: pilots — $(pq hanging --plain)"
[ "$(pq hanging --kind pilot --overdue --plain | cut -f1 | tr '\n' ' ')" = "pi/P-2 " ] && ok "hanging --overdue: only the pilot with a past check" || bad "hanging --overdue — $(pq hanging --kind pilot --overdue --plain)"
expect "hanging --plain: pilot — next check and title · stage" "pi/P-2	pilot	2026-11-01	second pilot of the stage · pi/a" pq hanging --plain
expect "hanging: unknown flag — refused, not everything" "unknown flag --overdue-zzz" pq hanging --kind pilot --overdue-zzz --plain
pq hanging --kind pilot --overdue-zzz --plain >/dev/null 2>&1 && bad "hanging: unknown flag — exit 0" || ok "hanging: unknown flag — nonzero exit"
pq hanging --plan-accounting-guard-probe >/dev/null 2>&1 && bad "hanging: plan-accounting-guard hook probe — exit 0 (the hook would go silent on pilots)" || ok "hanging: plan-accounting-guard hook probe — refused"
expect "hanging: unknown --kind — refused" "hanging --kind" pq hanging --kind pilots
pq hanging --plain | grep -q "^pi/a	observe" && bad "hanging: a stage under a pilot — deployed, not closed" || ok "hanging: a stage under a pilot — no deployed-not-closed line"
expect "check: check and next"                "pi/P-1 check · next: 12.01" pq check pi/P-1 "errors 0, p95 120 ms" --next 2027-01-12
expect "check: no --next — waits for a decision" "next: waits for a decision" pq check pi/P-1 "ok, decide"
expect "check: no result — hint"              "check <plan>/P-<n>" pq check pi/P-1
expect "aiplan check (plan) — still checks the plan" "no context" pq check --plan pi
expect "hanging: pilot without a check — waits for a decision" "waits for a decision" sh -c "PLAN_DB='$PD' '$P' hanging | grep 'pi/P-1'"
expect "done with an open pilot — refused"    "set the outcome first" pq done pi/a --effect "x"
expect "pilot-close: no outcome — hint"       "exactly one outcome" pq pilot-close pi/P-1 --why "x"
expect "pilot-close --accept without --why — hint" "pilot-close <plan>" pq pilot-close pi/P-2 --accept
expect "pilot-close --extend"                 "pi/P-1 extended → pi/P-3 · check 14.01 12:00" pq pilot-close pi/P-1 --extend "rollout to host-4" --next "2027-01-14 12:00"
expect "pilot-close --rollback"               "pi/P-2 rolled back" pq pilot-close pi/P-2 --rollback --why "errors on 77"
expect "pilot-close --accept of the last — done hint" "aiplan done pi/a --effect" pq pilot-close pi/P-3 --accept --why "criterion met"
expect "hanging: accepted — close with an effect" "pilot pi/P-3 accepted: close with an effect" pq hanging
expect "show <plan>/P-<n> — history"          "check $(msk_today | awk -F- '{print $3"."$2}') (base owner): errors 0, p95 120 ms · next: 12.01" pq show pi/P-1
expect "show: extended → next"                "→ pi/P-3" pq show pi/P-1
expect "show: continuation"                   "continues pi/P-1" pq show pi/P-3
pu3="$(pq show pi/P-3 | awk '/^uid /{print $2}')"
expect "show <pilot uuid>"                    "pilot pi/P-3" pq show "$pu3"
expect "pilots: no open ones"                 "no open pilots" pq pilots --plan pi
expect "pilots --all"                         "pi/P-2           rolled back" pq pilots --all --plan pi
expect "feed: --kind pilot"                   "extended" pq feed --plan pi --kind pilot
expect "feed: --ev check"                     "errors 0, p95 120 ms" pq feed --plan pi --ev check
pq feed --plan pi --kind now | grep -q "pilot" && bad "feed: --kind now has pilots" || ok "feed: --kind now — no pilots"
expect "done after acceptance"                "recorded [local]" pq done pi/a --effect "pilot effect: errors 0"
expect "pilot journal is not updated"         "append-only" dbx "$PD" "update pilots set title='x'"
expect "pilot journal is not deleted"         "append-only" dbx "$PD" "delete from pilot_events"
expect "stage key of the form P-<n> — refused" "a pilot's address" pq add P-9 A "x" 1 --plan pi
pq export --plan pi > "$T/pi.json"
expect "import: pilots are carried over"      "→ pi2/P-3" sh -c "PLAN_DB='$PD' '$P' import '$T/pi.json' --plan pi2 >/dev/null && PLAN_DB='$PD' '$P' show pi2/P-1"
# pilot status operations (20.11): pause/resume/move/amend/reopen — in the pilot_marks journal; a check while paused,
# Hanging without overdue, amending fields, reopening by a continuation — locally
PO="$(newdb pops)"; poq() { PLAN_DB="$PO" "$P" "$@"; }
poq init po "Pilot operations" >/dev/null; poq track A "Track" --plan po >/dev/null
poq add a A "stage a" 1 --plan po >/dev/null; poq add b A "stage b" 1 --plan po >/dev/null
poq pilot po/a "canary" --where "host-5" --criterion "0 errors" --next 2027-01-11 >/dev/null
poq pilot po/b "overdue" --where "host-6" --criterion "0 errors" --next 2026-11-01 >/dev/null
expect "ops: pause without --why — hint"            "(no --why)" poq pilot-pause po/P-1
expect "ops: pilot-pause — pause recorded"          "po/P-1 paused: waiting for the release window" poq pilot-pause po/P-1 --why "waiting for the release window"
expect "ops: second pause — refused"                "is already paused" poq pilot-pause po/P-1 --why "again"
expect "ops: move while paused — refused"           "a move needs a pilot that is not paused" poq pilot-next po/P-1 --next 2027-01-12 --why "I want to"
expect "ops: resume without --next — hint"          "(no --next)" poq pilot-resume po/P-1
expect "ops: a check while paused — keeps the pause" "po/P-1 check · next: 12.01" poq check po/P-1 "check while paused" --next 2027-01-12
expect "ops: show — pause in the status"            "paused: waiting for the release window" poq show po/P-1
expect "ops: accept from a pause — allowed"         "po/P-1 accepted" poq pilot-close po/P-1 --accept --why "criterion met"
expect "ops: reopen — reopened by a continuation"   "reopened → po/P-3" poq pilot-reopen po/P-1 --why "summed up too early"
expect "ops: show of the closed one — reopened →"   "reopened → P-3" poq show po/P-1
expect "ops: pilots --all — reopened on the closed one" "reopened → P-3" poq pilots --all --plan po
expect "ops: continuation — on the same stage"      "continues po/P-1" poq show po/P-3
expect "ops: reopen of an open one — refused"       "nothing to reopen" poq pilot-reopen po/P-3 --why "not allowed"
expect "ops: second reopen — refused"               "is already reopened" poq pilot-reopen po/P-1 --why "again"
poq hanging --overdue --plain | grep -q "^po/P-2	" && ok "ops: --overdue — the overdue one is visible before the pause" || bad "ops: --overdue before the pause — $(poq hanging --overdue --plain)"
expect "ops: pause of an overdue one"               "po/P-2 paused: sleeping till Monday" poq pilot-pause po/P-2 --why "sleeping till Monday"
expect "ops: hanging — pause instead of overdue"    "paused: sleeping till Monday" sh -c "PLAN_DB='$PO' '$P' hanging | grep 'po/P-2'"
poq hanging | grep "po/P-2" | grep -qE "overdue ([0-9]|since)" && bad "ops: the pause did not hide overdue — $(poq hanging | grep "po/P-2" | tr '\n' '|' | cut -c1-400)" || ok "ops: pause in Hanging — without overdue"
poq hanging --overdue --plain | grep -q "^po/P-2	" && bad "ops: --overdue — a paused pilot is visible" || ok "ops: --overdue — a paused pilot is not visible"
expect "ops: resume — resumed"                      "resumed · next: 14.01" poq pilot-resume po/P-2 --next 2027-01-14 --why "the window opened"
expect "ops: resume without a pause — refused"      "is not paused" poq pilot-resume po/P-2 --next 2027-01-16 --why "no time"
expect "ops: move after resume"                     "moved · next: 15.01" poq pilot-next po/P-2 --next 2027-01-15 --why "shifted"
expect "ops: amend without fields — hint"           "no field to amend" poq pilot-amend po/P-2 --why "empty"
expect "ops: amend --target without --unit — refused" "--target and --unit go together" poq pilot-amend po/P-2 --target 10 --why "too few"
expect "ops: pilot-amend — amendment recorded"      "po/P-2 amended · where: host-6, host-7" poq pilot-amend po/P-2 --where "host-6, host-7" --why "customers clarified"
expect "ops: show — amendment in the fields"        "where: host-6, host-7" poq show po/P-2
expect "ops: show — amendment history"              "customers clarified" poq show po/P-2
expect "pilot marks journal is not updated"         "append-only" dbx "$PO" "update pilot_marks set why='x'"
expect "pilot marks journal is not deleted"         "append-only" dbx "$PO" "delete from pilot_marks"
# pilot coverage (18.11): a target at creation, k[/n] in a check, display and inheritance on extend
CD="$(newdb coverage)"; cq() { PLAN_DB="$CD" "$P" "$@"; }
cq init cv "Coverage" >/dev/null; cq track A "Track" --plan cv >/dev/null; cq add a A "stage a" 1 --plan cv >/dev/null; cq add b A "stage b" 1 --plan cv >/dev/null
CF=(--where "host-12, host-8, host-10" --criterion "mismatch 0" --next 2027-01-11)
expect "coverage CLI: pilot --target/--unit"   "cv/P-1 → cv/a" cq pilot cv/a "cards, wave 1" "${CF[@]}" --target 538 --unit "hosts"
expect "coverage CLI: pilot without a target"  "cv/P-2 → cv/b" cq pilot cv/b "no target" "${CF[@]}"
expect "coverage CLI: covered k without a target" "--covered k/n" cq check cv/P-2 "no target" --covered 10
expect "coverage CLI: covered above the target" "is more than the target" cq check cv/P-1 "too many" --covered 540/538
expect "coverage CLI: covered k by the pilot's target" "coverage 537/538 hosts, 99.8 %" cq check cv/P-1 "second pass" --covered 537
expect "coverage CLI: covered k/n changes the target" "coverage 1638/1699 hosts, 96.4 %" cq check cv/P-1 "all hosts" --covered 1638/1699
expect "coverage CLI: pilot show"              "coverage: 1638 of 1699 hosts · 96.4 %" cq show cv/P-1
expect "coverage CLI: stage show"              "cv/P-1 · coverage: 1638 of 1699 hosts · 96.4 %" cq show cv/a
expect "coverage CLI: pilot list"              "coverage: 1638 of 1699 hosts · 96.4 %" cq pilots --plan cv
expect "coverage CLI: bad covered"             "check --covered k[/n]" cq check cv/P-1 "fraction" --covered 1.5/2
expect "coverage CLI: extend"                  "cv/P-1 extended → cv/P-3" cq pilot-close cv/P-1 --extend "cards, wave 2" --next 2027-01-12
expect "coverage CLI: extend inherits the target" "coverage 1/1699 hosts, 0.1 %" cq check cv/P-3 "inheritance" --covered 1
cq export --plan cv > "$T/cv.json"
expect "coverage CLI: export/import carries coverage" "coverage: 1638 of 1699 hosts · 96.4 %" sh -c "PLAN_DB='$CD' '$P' import '$T/cv.json' --plan cv2 >/dev/null && PLAN_DB='$CD' '$P' show cv2/P-1"
# metrics and thresholds (19.11): --threshold at creation, --metric in a check, the verdict in the display, inheritance on extend
MT="$(newdb metrics)"; mq() { PLAN_DB="$MT" "$P" "$@"; }
mq init mt "Metrics" >/dev/null; mq track A "Track" --plan mt >/dev/null; mq add a A "stage a" 1 --plan mt >/dev/null; mq add b A "stage b" 1 --plan mt >/dev/null
MF=(--where "db-1" --criterion "a metric threshold" --next 2027-01-11)
expect "help: --threshold"                    "--threshold" "$P" help
expect "metrics CLI: pilot --threshold"       "thresholds 2" mq pilot mt/a "graph on the engine" "${MF[@]}" --threshold "errors=0" --threshold "latency_s <= 60"
expect "metrics CLI: unknown operator"        "the operator is = <= >= < >" mq pilot mt/b "duplicate" "${MF[@]}" --threshold "x<>1"
expect "metrics CLI: check --metric, verdict" "thresholds 1 of 2 ✓" mq check mt/P-1 "many errors" --metric errors=2 --metric latency_s=12.5
expect "metrics CLI: comma — refused"         "the decimal sign is a dot" mq check mt/P-1 "comma" --metric "latency_s=12,5"
expect "metrics CLI: repeated metric name"    "repeats" mq check mt/P-1 "duplicate" --metric m=1 --metric m=2
expect "metrics CLI: show threshold ✗"        "threshold errors = 0 → 2 ✗" mq show mt/P-1
expect "metrics CLI: show threshold ✓"        "threshold latency_s <= 60 → 12.5 ✓" mq show mt/P-1
expect "metrics CLI: show last verdict"       "verdict 1 of 2 ✓" mq show mt/P-1
expect "metrics CLI: show metric series"      "series errors:" mq show mt/P-1
expect "metrics CLI: missing metric — no number" "no number" sh -c "PLAN_DB='$MT' '$P' check mt/P-1 'no errors' --metric errors=0 >/dev/null && PLAN_DB='$MT' '$P' show mt/P-1"
expect "metrics CLI: pilot list — thresholds" "thresholds 1 of 2 ✓" mq pilots --plan mt
expect "metrics CLI: stage show — thresholds" "mt/P-1 · thresholds 1 of 2 ✓" mq show mt/a
expect "metrics CLI: extend --threshold sets them" "thresholds 1 of 1 ✓" sh -c "PLAN_DB='$MT' '$P' pilot-close mt/P-1 --extend 'wave 2' --next 2027-01-12 --threshold 'cpu>=90' >/dev/null && PLAN_DB='$MT' '$P' check mt/P-2 'engine' --metric cpu=95"
mq pilot-close mt/P-2 --extend "wave 3" --next 2027-01-13 >/dev/null
expect "metrics CLI: extend inherits thresholds" "thresholds 1 of 1 ✓" mq check mt/P-3 "engine again" --metric cpu=91
expect "metrics CLI: --threshold without --extend — refused" "only with --extend" mq pilot-close mt/P-3 --accept --why "ok" --threshold "x=1"
# for the page: open pilots with a future check and an overdue one; remaining on the pilot's stage; P-4 also has thresholds with metrics (window display)
pq pilot pi/b "window for the page <img src=x onerror=window.__xss=1>" --where "host-3, customers 42 and 77" --criterion "0 errors, p95 no worse than the baseline, <img src=x onerror=window.__xss=1>" --next "2999-01-01 10:00" --target 538 --unit "hosts" --threshold "errors=0" --threshold "latency_s<=60" >/dev/null
pq check pi/P-4 "coverage for the page" --covered 537 --next "2999-01-02 10:00" >/dev/null
expect "metrics page: check — all thresholds ok" "thresholds 2 of 2 ✓" pq check pi/P-4 "metrics: all normal" --metric latency_s=30 --metric errors=0 --next "2999-01-02 10:00"
expect "metrics page: check — 1 of 2"        "thresholds 1 of 2 ✓" pq check pi/P-4 "metrics: errors grew" --metric latency_s=12.5 --metric errors=2 --next "2999-01-03 10:00"
pq pilot pi/c "overdue for the page" "${PF[@]}" --next 2026-11-01 --target 5 --unit '<img src=x onerror=window.__xss=1>' >/dev/null
pq add d A "stage d" 1 --plan pi >/dev/null; pq pilot pi/d "a stage pilot without events" "${PF[@]}" --next 2999-01-01 >/dev/null
expect "rm of a stage with a pilot (no events) — refused" "has a pilot" pq rm pi/d
pq check pi/P-6 "coverage without a unit" --covered 10/15 --next 2999-01-01 >/dev/null # a pilot without a target: coverage k/n without a unit — no "null" on the page
# rollout in waves for the page (19.11): stage e has a target of 1,699 hosts and waves 538 + 318 + 782 (extend P-8 → P-9 is the same wave 2),
# the fourth wave is in "servers" (outside the sum, named); stage f has a target with a harmful unit (shown as text); stage b has one pilot without a rollout
pq add e A "rollout in waves" 1 --plan pi >/dev/null
pq set e --plan pi --rollout 1699 --unit "hosts" >/dev/null
RWPG=(--where "host-9, host-10" --criterion "0 errors" --next 2999-01-05)
pq pilot pi/e "host-9, hosts" "${RWPG[@]}" --target 538 --unit "hosts" >/dev/null   # P-7 — wave 1
pq check pi/P-7 "hosts 538" --covered 538 --next 2999-01-05 >/dev/null
pq pilot pi/e "host-10, hosts" "${RWPG[@]}" --target 318 --unit "hosts" >/dev/null  # P-8 — wave 2
pq check pi/P-8 "hosts 318" --covered 318 --next 2999-01-05 >/dev/null
pq pilot-close pi/P-8 --extend "host-10, continued" --next 2999-01-06 >/dev/null         # P-9 — the same wave 2
pq pilot pi/e "host-11, hosts" "${RWPG[@]}" --target 782 --unit "hosts" >/dev/null  # P-10 — wave 3
pq check pi/P-10 "hosts 782" --covered 782 --next 2999-01-05 >/dev/null
pq pilot pi/e "servers, not hosts" "${RWPG[@]}" --target 10 --unit "servers" >/dev/null   # P-11 — wave 4, another unit
pq check pi/P-11 "servers 5" --covered 5 --next 2999-01-05 >/dev/null
expect "rollout page: CLI — sum 96.4 %, wave 4 of 4" "rollout 1,638 of 1,699 hosts · 96.4 % · wave 4 of 4" pq show pi/e
pq add f A "rollout with a harmful unit" 1 --plan pi >/dev/null
pq set f --plan pi --rollout 100 --unit '<img src=x onerror=window.__xss=1>' >/dev/null
# pilot state badge (20.11, plan-pilot-badge): stage g has pilots in all nine display states (badge and label on the page,
# the same label in the cli); "overdue N d" counts whole days in the plan time zone: the fixture is three (mskd -3), "today" is mskd 0; the title has a harmful payload (as text)
pq add g A "stage of pilot states" 1 --plan pi >/dev/null
PG3="$(mskd 3) 10:00"; PN3="$(mskd -3) 10:00"; PNOW="$(mskd 0)"
pq pilot pi/g "st: running" "${PF[@]}" --next "$PG3" >/dev/null                                                  # P-12 going
pq pilot pi/g "st: today" "${PF[@]}" --next "$PNOW" >/dev/null                                        # P-13 today
pq pilot pi/g "st: overdue by three days <img src=x onerror=window.__xss=1>" "${PF[@]}" --next "$PN3" >/dev/null  # P-14 late, three days, xss in the title
pq pilot pi/g "st: waits for a decision" "${PF[@]}" --next "$PG3" >/dev/null; pq check pi/P-15 "decide" >/dev/null    # P-15 waiting (a check without --next)
pq pilot pi/g "st: paused" "${PF[@]}" --next "$PN3" >/dev/null; pq pilot-pause pi/P-16 --why "waiting for the owner's decision" >/dev/null  # P-16 paused
pq pilot pi/g "st: rolled back" "${PF[@]}" --next "$PG3" >/dev/null; pq pilot-close pi/P-17 --rollback --why "errors on g" >/dev/null  # P-17 rolled_back
pq pilot pi/g "st: accepted" "${PF[@]}" --next "$PG3" >/dev/null; pq pilot-close pi/P-18 --accept --why "criterion met" >/dev/null  # P-18 accepted
pq pilot pi/g "st: extended" "${PF[@]}" --next "$PG3" >/dev/null; pq pilot-close pi/P-19 --extend "st: continuation" --next "$PG3" >/dev/null  # P-19 extended → P-20
pq pilot-reopen pi/P-18 --why "summed up too early" --next "$PG3" >/dev/null                                         # P-18 reopened → P-21
expect "badge CLI: pilots — overdue label" "overdue 3 d" pq pilots --plan pi
expect "badge CLI: pilots — reopened (wins over accepted)" "reopened → P-21" pq pilots --all --plan pi
expect "badge CLI: pilots — extended → continuation" "extended → P-20" pq pilots --all --plan pi
expect "badge CLI: hanging — overdue with days" "⚠️ overdue 3 d" pq hanging
expect "badge CLI: hanging — running for a pilot with a future check" "· running" pq hanging   # review 20.11: the label was empty
# a check today at 00:00 — its time has passed: "overdue since 00:00", not "today" (rehearsal 20.11 on a production copy)
pq pilot pi/g "st: today, time passed" "${PF[@]}" --next "$PNOW 00:00" >/dev/null
expect "badge CLI: pilots — today, but the time passed — overdue" "overdue since 00:00" pq pilots --plan pi
# shared service: REST, close rights (stage assignee, opener, plan owner), body whitelist
PKEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; PLOCAL_DB="$(newdb plocal)" # client bases of Olga's account with the shared service (psrv)
psport=$(freeport); PLAN_DB="$PSRV_DB" PLAN_SERVICE_KEY="$PKEY" "$P" serve --shared --port "$psport" >/dev/null 2>"$T/psrv.err" & pspid=$!
if ready "$psport" "$pspid" "shared service (pilots)"; then
    PU="http://127.0.0.1:$psport"
    p1() { PLAN_DB="$PLOCAL_DB" PLAN_URL="$PU" PLAN_SERVICE_KEY="$PKEY" PLAN_REMOTE_ACTOR='{"id":"51","email":"own@x.ru","name":"Olga"}' "$P" "$@"; }
    p2() { PLAN_DB="$PLOCAL_DB" PLAN_URL="$PU" PLAN_SERVICE_KEY="$PKEY" PLAN_REMOTE_ACTOR='{"id":"52","email":"bob@x.ru","name":"Bob"}' "$P" "$@"; }
    p3() { PLAN_DB="$PLOCAL_DB" PLAN_URL="$PU" PLAN_SERVICE_KEY="$PKEY" PLAN_REMOTE_ACTOR='{"id":"53","email":"eve@x.ru","name":"Eve"}' "$P" "$@"; }
    pcurl() { curl -s -H "x-service-key: $PKEY" -H "x-acting-user-id: $1" -H 'content-type: application/json' "${@:2}"; }
    p1 init ps "Server" --shared >/dev/null; p1 track A "Track" --plan ps >/dev/null; p1 add a A "stage" 1 --plan ps >/dev/null; p3 plans >/dev/null
    expect "remote: pilot — a non-owner opens it"  "recorded [server]: ps/P-1 → ps/a" p2 pilot ps/a "server pilot" "${PF[@]}" --next "2099-12-11 10:00"
    expect "remote: check — anyone who sees it"    "recorded [server]: ps/P-1 check" p3 check ps/P-1 "checked by Eve" --next 2027-01-12
    rcof_p() { local want="$1" name="$2"; shift 2; local out rc; out="$("$@" 2>&1)"; rc=$?; [ "$rc" = "$want" ] && ok "$name" || bad "$name — exit $rc (wanted $want): $out"; }
    rcof_p 3 "remote: pilot-close by another — no rights (exit 3)" p3 pilot-close ps/P-1 --rollback --why "not mine"
    expect "remote: pilot-close by the opener"     "recorded [server]: ps/P-1 extended → ps/P-2" p2 pilot-close ps/P-1 --extend "second server one"
    expect "remote: pilot-close by the plan owner" "ps/P-2 accepted" p1 pilot-close ps/P-2 --accept --why "ok"
    expect "remote: pilot show"                    "checked by Eve" p1 show ps/P-1
    expect "remote: pilots --all"                  "ps/P-2           accepted" p1 pilots --all --plan ps
    p1 add b A "coverage stage" 1 --plan ps >/dev/null
    expect "remote coverage: pilot --target/--unit" "recorded [server]: ps/P-3 → ps/b" p2 pilot ps/b "server coverage" "${PF[@]}" --next 2027-01-11 --target 538 --unit "hosts"
    expect "remote coverage: check covered k"      "coverage 537/538 hosts, 99.8 %" p3 check ps/P-3 "second pass" --covered 537
    expect "remote coverage: check covered k/n"    "coverage 1638/1699 hosts, 96.4 %" p3 check ps/P-3 "all hosts" --covered 1638/1699
    expect "remote coverage: pilot show"           "coverage: 1638 of 1699 hosts · 96.4 %" p1 show ps/P-3
    expect "REST coverage: target and coverage"    '"target":1699,"unit":"hosts","coverage":{"covered":1638,"total":1699,"unit":"hosts","pct":96.4' pcurl 51 "$PU/api/plans/ps/pilots/P-3"
    expect "REST coverage: covered > total — 422"  "422" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"text":"too many","covered":540,"total":538}' "$PU/api/plans/ps/pilots/P-3/check"
    expect "REST coverage: non-integer covered — 400" "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"text":"fraction","covered":1.5}' "$PU/api/plans/ps/pilots/P-3/check"
    expect "remote coverage: extend"               "ps/P-3 extended → ps/P-4" p2 pilot-close ps/P-3 --extend "second coverage wave" --next 2027-01-12
    expect "remote coverage: extend inherits the target" "coverage 1/1699 hosts, 0.1 %" p3 check ps/P-4 "inheritance" --covered 1
    expect "remote metrics: pilot --threshold"     "thresholds 2" p2 pilot ps/b "server thresholds" "${PF[@]}" --next 2027-01-11 --threshold "errors=0" --threshold "latency_s<=60"
    expect "remote metrics: check --metric, thresholds" "thresholds 0 of 2 ✓" p3 check ps/P-5 "many errors" --metric errors=2 --metric latency_s=70
    expect "remote metrics: pilot show"            "threshold latency_s <= 60 → 70 ✗" p1 show ps/P-5
    expect "REST metrics: thresholds in the pilot view" '"thresholds":[{"metric":"errors","op":"=","value":0}' pcurl 51 "$PU/api/plans/ps/pilots/P-5"
    expect "REST metrics: bad metric name — 400"   "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"text":"x","metrics":[{"name":"m n","value":1}]}' "$PU/api/plans/ps/pilots/P-5/check"
    expect "REST metrics: metric with a string — 400" "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"text":"x","metrics":[{"name":"m","value":"1"}]}' "$PU/api/plans/ps/pilots/P-5/check"
    expect "REST metrics: threshold with a string value — 400" "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"title":"x","where":"w","next":"2027-01-11","criterion":"c","thresholds":[{"metric":"m","op":"=","value":"1"}]}' "$PU/api/plans/ps/items/b/pilots"
    p2 pilot-close ps/P-5 --extend "second server wave" --next 2027-01-12 >/dev/null
    expect "remote metrics: extend inherits thresholds" "thresholds 1 of 2 ✓" p3 check ps/P-6 "no errors" --metric errors=0
    # status operations (20.11) through the service: pause is a check right, amend is an outcome right, body whitelist
    expect "remote ops: pause — anyone who sees it"   "recorded [server]: ps/P-6 paused: waiting for the window" p3 pilot-pause ps/P-6 --why "waiting for the window"
    expect "remote ops: amend by another — no rights" "no rights: amending the pilot" p3 pilot-amend ps/P-6 --where "host-9" --why "I want to"
    expect "remote ops: amend by the opener"          "ps/P-6 amended · where: host-9" p2 pilot-amend ps/P-6 --where "host-9" --why "clarified"
    expect "remote ops: resume — resumed"             "ps/P-6 resumed · next: 13.01" p2 pilot-resume ps/P-6 --next 2027-01-13 --why "window"
    expect "REST ops: pause without why — 400"        "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{}' "$PU/api/plans/ps/pilots/P-6/pause"
    expect "REST ops: resume without next — 400"      "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"why":"ok"}' "$PU/api/plans/ps/pilots/P-6/resume"
    expect "REST ops: extra field — 400"              "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"why":"x","junk":1}' "$PU/api/plans/ps/pilots/P-6/pause"
    expect "REST ops: pause of a closed one — 409"    "409" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"why":"x"}' "$PU/api/plans/ps/pilots/P-1/pause"
    # rights for actions from the page (pilot-ops page): Eve (id 53) sees the plan but is neither the owner nor the opener — in the window through the gateway
    # there are check/pause/move, no amend/accept/rollback/extend/reopen; a pause from the window passes the gateway with her account
    if [ "$have_browser" = 1 ]; then
        g2p=$(freeport); GATE_PORT="$g2p" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"53","email":"eve@x.ru","name":"Eve"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & g2pid=$!
        if ready "$g2p" "$g2pid" "gateway (pilot actions)"; then
            browser "http://127.0.0.1:$g2p" pilotopsrights /pilots ps/P-6 ps/P-2
            expect "pilot-ops page: pause from the window through the gateway — Eve, via ui" "pause/ui/53" env PLAN_DB="$PSRV_DB" "$P" sql --plan ps "select ev || '/' || via || '/' || actor_user_id a from pilot_marks where ev = 'pause' and why = 'waiting from the window'"
        fi
        kill "$g2pid" 2>/dev/null; wait "$g2pid" 2>/dev/null
    fi
    # the full flow of pilot writes from the page (pilot-ops page): pilot write routes belong to the shared service, so through
    # the gateway stub on behalf of the plan owner (Olga, id 51, all rights): pause (harmful reason), resume with a date,
    # amend "where", a check with coverage and a metric against a threshold, accept and reopen with a continuation; data in psrv.db
    if [ "$have_browser" = 1 ]; then
        p1 init po "Pilots from the window (server)" --shared >/dev/null; p1 track A "Track" --plan po >/dev/null
        p1 add a A "stage a" 1 --plan po >/dev/null; p1 add b A "stage b" 1 --plan po >/dev/null
        p1 pilot po/a "overdue" --where "host-1" --criterion "0 errors" --next 2026-11-01 >/dev/null
        p1 pilot po/b "to accept" --where "host-2" --criterion "0 errors" --next 2027-01-11 >/dev/null
        p1 pilot po/b "paused from cli" --where "host-3" --criterion "0 errors" --next 2026-11-02 >/dev/null
        p1 pilot-pause po/P-3 --why "waiting from cli" >/dev/null
        p1 pilot po/b "with a threshold" --where "host-4" --criterion "0 errors" --next 2027-01-11 --target 7 --unit "servers" --threshold "errors=0" >/dev/null
        g3p=$(freeport); GATE_PORT="$g3p" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"51","email":"own@x.ru","name":"Olga"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & g3pid=$!
        if ready "$g3p" "$g3pid" "gateway (pilot actions from the page)"; then
            browser "http://127.0.0.1:$g3p" pilotopsflow /pilots po/P-1 po/P-2 po/P-3 po/P-4
            psh() { env PLAN_DB="$PSRV_DB" "$P" "$@"; }
            expect "pilot-ops page: pause from the window through the gateway — via ui, actor 51"   "pause/ui/51" psh sql --plan po "select ev || '/' || via || '/' || actor_user_id a from pilot_marks where ev = 'pause' and why like 'waiting for a window%'"
            expect "pilot-ops page: pause reason kept as written"                  "paused: waiting for a window <img src=x onerror=window.__xss=1>" psh show po/P-1
            expect "pilot-ops page: resume from the window — via ui, actor 51"     "resume/ui/51" psh sql --plan po "select ev || '/' || via || '/' || actor_user_id a from pilot_marks where ev = 'resume' and plan = 'po'"
            expect "pilot-ops page: next check from the window"                    "25.01" psh show po/P-3
            expect "pilot-ops page: amend from the window — via ui, actor 51"      "amend/ui/51" psh sql --plan po "select ev || '/' || via || '/' || actor_user_id a from pilot_marks where ev = 'amend' and plan = 'po'"
            expect "pilot-ops page: amended where from the window in the fields"   "where: host-4, host-5 <img src=x onerror=window.__xss=2>" psh show po/P-4
            expect "pilot-ops page: amendment in the show history"                 "narrowed the window" psh show po/P-4
            expect "pilot-ops page: check from the window — coverage"              "5 of 7" psh show po/P-4
            expect "pilot-ops page: check from the window — metric and threshold"  "threshold errors = 0 → 0 ✓" psh show po/P-4
            expect "pilot-ops page: accept from the window"                        "accepted" psh show po/P-2
            expect "pilot-ops page: reopen from the window → continuation"         "reopened → P-5" psh show po/P-2
            expect "pilot-ops page: reopen recorded — via ui, actor 51"            "reopen/ui/51" psh sql --plan po "select ev || '/' || via || '/' || actor_user_id a from pilot_marks where ev = 'reopen' and plan = 'po'"
            expect "pilot-ops page: continuation — same where and the window date" "05.01" psh show po/P-5
            expect "pilot-ops page: continuation — link to the original"           "continues po/P-2" psh show po/P-5
        fi
        kill "$g3pid" 2>/dev/null; wait "$g3pid" 2>/dev/null
    fi
    # rollout (19.11): remote set, the stage view and the body whitelist (rollout_target/rollout_unit, null removes)
    expect "remote rollout: set --rollout/--unit"        "rollout 1,699 hosts" p1 set a --plan ps --rollout 1699 --unit "hosts"
    expect "remote rollout: stage show — wave"           "wave 1 of 1" p1 show ps/a
    expect "REST rollout: rollout in the stage view"     '"rollout":{"target":1699,"unit":"hosts","covered":0' pcurl 51 "$PU/api/plans/ps/items/a"
    expect "REST rollout: rollout_target 0 — 400"        "400" pcurl 51 -X PATCH -o /dev/null -w '%{http_code}' -d '{"rollout_target":0,"rollout_unit":"hosts"}' "$PU/api/plans/ps/items/a"
    expect "REST rollout: rollout_target as a string — 400" "400" pcurl 51 -X PATCH -o /dev/null -w '%{http_code}' -d '{"rollout_target":"1699","rollout_unit":"hosts"}' "$PU/api/plans/ps/items/a"
    expect "REST rollout: unit without rollout — 422"    "422" pcurl 51 -X PATCH -o /dev/null -w '%{http_code}' -d '{"rollout_unit":"hosts"}' "$PU/api/plans/ps/items/a"
    expect "REST rollout: null — remove the target (200)" "200" pcurl 51 -X PATCH -o /dev/null -w '%{http_code}' -d '{"rollout_target":null,"rollout_unit":null}' "$PU/api/plans/ps/items/a"
    # publish carries thresholds and metrics: a local plan with a threshold moves to the server whole
    p1 init mpub "Threshold publishing" >/dev/null; p1 track A "Track" --plan mpub >/dev/null; p1 add a A "stage" 1 --plan mpub >/dev/null
    p1 pilot mpub/a "thresholds in publish" "${PF[@]}" --next 2027-01-11 --threshold "errors=0" >/dev/null
    p1 check mpub/P-1 "check before the move" --metric errors=2 >/dev/null
    p1 pilot-pause mpub/P-1 --why "window paused" >/dev/null # the pilot mark moves in publish too
    expect "metrics publish: verdict on the server" "verdict 0 of 1 ✓" sh -c "PLAN_DB='$PLOCAL_DB' PLAN_URL='$PU' PLAN_SERVICE_KEY='$PKEY' PLAN_REMOTE_ACTOR='{\"id\":\"51\",\"email\":\"own@x.ru\",\"name\":\"Olga\"}' '$P' publish mpub >/dev/null && PLAN_DB='$PLOCAL_DB' PLAN_URL='$PU' PLAN_SERVICE_KEY='$PKEY' PLAN_REMOTE_ACTOR='{\"id\":\"51\",\"email\":\"own@x.ru\",\"name\":\"Olga\"}' '$P' show mpub/P-1"
    expect "marks publish: pause carried over" "paused: window paused" p1 show mpub/P-1
    expect "marks publish: resume on the server" "recorded [server]: mpub/P-1 resumed" p1 pilot-resume mpub/P-1 --next 2027-01-13 --why "the window opened"
    expect "REST: pilot list"                     '"kind":"pilots"' pcurl 51 "$PU/api/pilots?state=all"
    expect "REST: one pilot"                      '"id":"ps/P-1"' pcurl 51 "$PU/api/plans/ps/pilots/P-1"
    expect "REST: pilot — extra field 400"        "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"title":"x","where":"w","next":"2027-01-11","criterion":"c","junk":1}' "$PU/api/plans/ps/items/a/pilots"
    expect "REST: pilot — no criterion 400"       "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"title":"x","where":"w","next":"2027-01-11"}' "$PU/api/plans/ps/items/a/pilots"
    expect "REST: check — bad check 400"          "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"text":"x","next":"tomorrow"}' "$PU/api/plans/ps/pilots/P-1/check"
    expect "REST: close — bad outcome 400"        "400" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"outcome":"maybe","why":"x"}' "$PU/api/plans/ps/pilots/P-1/close"
    expect "REST: close of a closed one — 409"    "409" pcurl 51 -o /dev/null -w '%{http_code}' -d '{"outcome":"accept","why":"again"}' "$PU/api/plans/ps/pilots/P-1/close"
    expect "REST: pilots?state=answered — 422"    "422" pcurl 51 -o /dev/null -w '%{http_code}' "$PU/api/pilots?state=answered"
    expect "REST: feed kind=pilot"                '"src":"pilot"' pcurl 51 "$PU/api/feed?plan=ps&kind=pilot"
    pu_s="$(pcurl 51 "$PU/api/plans/ps/pilots/P-1" | node -e 'let b="";process.stdin.on("data",(c)=>b+=c).on("end",()=>console.log(JSON.parse(b).uid))')"
    expect "permanent pilot link — 302 to the Pilots window" "location: ../ui/pilots?state=closed#p-ps-1" sh -c "curl -s -o /dev/null -D - -H 'x-service-key: $PKEY' -H 'x-acting-user-id: 51' '$PU/s/$pu_s' | tr -d '\r' | grep -i '^location:'"
    expect "shell /ui/pilots — polls all states" '"/api/pilots?state=all"' curl -s -H "x-service-key: $PKEY" "$PU/ui/pilots?state=closed"
    p1 init psp "Private" --shared >/dev/null; p1 track A "Track" --plan psp >/dev/null; p1 add a A "stage" 1 --plan psp >/dev/null
    dbx "$PSRV_DB" "update plans set visibility = 'private' where name = 'psp'"
    expect "REST: pilot in a private plan to another — 404" "404" pcurl 53 -o /dev/null -w '%{http_code}' -d '{"title":"x","where":"w","next":"2027-01-11","criterion":"c"}' "$PU/api/plans/psp/items/a/pilots"
    # the Goals window from the page (20.11, plan-outcomes group 3): goal write routes belong only to the shared service, so the full
    # flow goes through the gateway stub. The goal owner is Olga (51): a measurement as a number and a share, amending the measure (a harmful title as text),
    # pause/resume, reach/reopen, link/unlink a stage; Eve (53) only measures and links. Data in psrv.db,
    # evidence via ui
    p1 init gop "Goals from the window" --shared >/dev/null; p1 track A "Track" --plan gop >/dev/null
    p1 add t1 A "stage t1" 1 --plan gop >/dev/null
    p1 goal add "Fewer errors" --metric errors --unit "errors" --base 10 --target 20 --better more --why "fewer failures" >/dev/null  # G-1
    p1 goal add "All hosts" --metric share --base 0/21 --target 21/21 --better more >/dev/null                                       # G-2
    p1 goal add "Close and bring back" --metric m2 --base 5 --target 10 --better more >/dev/null                                            # G-3
    p1 goal add "Cancelled, someone else's" --metric m3 --base 5 --target 10 --better more >/dev/null                                             # G-4
    p1 goal cancel G-4 --why "not needed" >/dev/null
    p1 measure G-3 10 --source "before the goal" >/dev/null   # reach from the window becomes possible (9.9 in the window is not enough)
    gsq() { env PLAN_DB="$PSRV_DB" "$P" sql "$1"; }
    if [ "$have_browser" = 1 ]; then
        gg1p=$(freeport); GATE_PORT="$gg1p" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"51","email":"own@x.ru","name":"Olga"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & gg1pid=$!
        if ready "$gg1p" "$gg1pid" "gateway (goals from the page)"; then
            browser "http://127.0.0.1:$gg1p" goalsflow /goals G-1 G-2 G-3
            expect "goals ui: measurement from the window — Olga, via ui" "ui/51" gsq "select p.via || '/' || p.actor_user_id a from outcome_points p join outcomes o on o.uid = p.outcome_uid where o.n = 1 order by p.id desc limit 1"
            expect "goals ui: measure amended from the window — via ui, actor 51" "amend/ui/51" gsq "select m.ev || '/' || m.via || '/' || m.actor_user_id a from outcome_marks m join outcomes o on o.uid = m.outcome_uid where o.n = 1 and m.ev = 'amend'"
            expect "goals ui: new goal title after the amendment" "goal <img src=x onerror=window.__xss=2>" gsq "select m.fields from outcome_marks m join outcomes o on o.uid = m.outcome_uid where o.n = 1 and m.ev = 'amend'"
            expect "goal states: reach mark from the window — via ui, actor 51" "reach/ui/51" gsq "select m.ev || '/' || m.via || '/' || m.actor_user_id a from outcome_state_marks m join outcomes o on o.uid = m.outcome_uid where o.n = 3 and m.ev = 'reach'"
            expect "goal states: reopen from the window — via ui, actor 51" "reopen/ui/51" gsq "select m.ev || '/' || m.via || '/' || m.actor_user_id a from outcome_state_marks m join outcomes o on o.uid = m.outcome_uid where o.n = 3 and m.ev = 'reopen'"
            expect "goal states: pause from the window — via ui, actor 51" "pause/ui/51" gsq "select m.ev || '/' || m.via || '/' || m.actor_user_id a from outcome_state_marks m join outcomes o on o.uid = m.outcome_uid where o.n = 2 and m.ev = 'pause'"
            expect "goal states: resume from the window — via ui, actor 51" "resume/ui/51" gsq "select m.ev || '/' || m.via || '/' || m.actor_user_id a from outcome_state_marks m join outcomes o on o.uid = m.outcome_uid where o.n = 2 and m.ev = 'resume'"
            expect "goals ui: stage linked from the window — via ui, actor 51" "link/ui/51" gsq "select m.ev || '/' || m.via || '/' || m.actor_user_id a from outcome_marks m join outcomes o on o.uid = m.outcome_uid where o.n = 1 and m.ev = 'link'"
            expect "goals ui: stage unlinked from the window — via ui, actor 51" "unlink/ui/51" gsq "select m.ev || '/' || m.via || '/' || m.actor_user_id a from outcome_marks m join outcomes o on o.uid = m.outcome_uid where o.n = 1 and m.ev = 'unlink'"
            expect "goal states: goal after reopening — set" '"state":"set"' pcurl 51 "$PU/api/outcomes/G-3"
            expect "goals ui: measurement survives the unlink, the stage is unlinked" "'0'" gsq "select count(*) || '' a from outcome_marks where ev = 'link' and outcome_uid = (select uid from outcomes where n = 1) and id > (select coalesce(max(id), 0) from outcome_marks where ev = 'unlink' and outcome_uid = (select uid from outcomes where n = 1))"
        fi
        kill "$gg1pid" 2>/dev/null; wait "$gg1pid" 2>/dev/null
        # rights without owning the goal (Eve): measure/link/unlink are there, amend/pause/cancel/reach/reopen are not;
        # a measurement passes the gateway; a cancelled goal of someone else has no buttons
        if [ "$have_browser" = 1 ]; then
            gg2p=$(freeport); GATE_PORT="$gg2p" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"53","email":"eve@x.ru","name":"Eve"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & gg2pid=$!
            if ready "$gg2p" "$gg2pid" "gateway (goal rights)"; then
                browser "http://127.0.0.1:$gg2p" goalsrights /goals G-1 G-4
                expect "goals ui: measurement from the window — Eve, via ui" "ui/53" gsq "select p.via || '/' || p.actor_user_id a from outcome_points p join outcomes o on o.uid = p.outcome_uid where o.n = 1 order by p.id desc limit 1"
                expect "goals ui: Eve's amendments not recorded (refused before the write)" "amend/ui/51" gsq "select m.ev || '/' || m.via || '/' || m.actor_user_id a from outcome_marks m join outcomes o on o.uid = m.outcome_uid where o.n = 1 and m.ev = 'amend' order by m.id desc limit 1"
            fi
            kill "$gg2pid" 2>/dev/null; wait "$gg2pid" 2>/dev/null
        fi
    fi
    expect "goals ui: shell /ui/goals — polls all states" '"/api/outcomes?state=all"' curl -s -H "x-service-key: $PKEY" "$PU/ui/goals?state=cancelled"
    expect "goals ui: REST without the right — amending another's goal 403" "403" pcurl 53 -o /dev/null -w '%{http_code}' -d '{"target":30,"reason":"not mine"}' "$PU/api/outcomes/G-1/amend"
    # goal units in the window (21.11, plan-goal-units group 2): the goal owner (Olga) skips a unit from the window through the gateway with a reason
    # and brings it back; Eve sees the remaining but has no skip/return. The unit-list goal is in psrv.db (G-5 continues the
    # numbering G-1…G-4), evidence via ui in outcome_unit_marks
    printf '[{"key":"u-1","title":"Unit one","status":"todo","item":"gop/t1"},{"key":"u-2","title":"Unit two","status":"todo"},{"key":"u-3","title":"Unit three","status":"done"}]' > "$T/wu.json"
    expect "goal units ui: unit-list goal through the service — G-5" "recorded [server]: G-5" p1 goal add "Units from the window" --metric wunits --unit "pcs" --units
    expect "goal units ui: measure --items through the service"   "recorded [server]: G-5" p1 measure G-5 --items "$T/wu.json" --source "window fixture"
    expect "goal units ui: REST skip without the right — Eve 403"  "403" pcurl 53 -o /dev/null -w '%{http_code}' -d '{"key":"u-1","why":"not mine"}' "$PU/api/outcomes/G-5/skip"
    if [ "$have_browser" = 1 ]; then
        gg3p=$(freeport); GATE_PORT="$gg3p" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"51","email":"own@x.ru","name":"Olga"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & gg3pid=$!
        if ready "$gg3p" "$gg3pid" "gateway (goal units from the page)"; then
            browser "http://127.0.0.1:$gg3p" goalunitsflow /goals G-5
            expect "goal units ui: skip from the window — Olga, via ui"        "skip/ui/51" gsq "select ev || '/' || via || '/' || actor_user_id a from outcome_unit_marks where ev = 'skip' order by id desc limit 1"
            expect "goal units ui: skip reason kept as written" "<img src=x onerror=window.__xss=3>" gsq "select why from outcome_unit_marks where ev = 'skip' order by id desc limit 1"
            expect "goal units ui: unskip from the window — via ui, actor 51"    "unskip/ui/51" gsq "select ev || '/' || via || '/' || actor_user_id a from outcome_unit_marks where ev = 'unskip' order by id desc limit 1"
        fi
        kill "$gg3pid" 2>/dev/null; wait "$gg3pid" 2>/dev/null
        gg4p=$(freeport); GATE_PORT="$gg4p" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"53","email":"eve@x.ru","name":"Eve"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & gg4pid=$!
        if ready "$gg4p" "$gg4pid" "gateway (unit rights)"; then
            browser "http://127.0.0.1:$gg4p" goalunitsrights /goals G-5
        fi
        kill "$gg4pid" 2>/dev/null; wait "$gg4pid" 2>/dev/null
    fi
    # stage event fixes — panel and feed (21.11, plan-event-fixes group 2): the write lives at the shared service, so the browser
    # runs go through the gateway stub with the shell /tools/plan/<route> (unlike /?path= it carries the hash to the inner
    # page, so the panel opens on the target stage). The owner is Olga (51), the events are hers, so she has fix rights; Eve (53) does not.
    # The mirror of ps (efm.db, a plain serve) has no "fix", whatever the rights. Data in psrv.db, evidence via ui
    FE_A="$(mskd -5)"; FE_B="$(mskd -9)"; FE_P="$(date -d "$FE_B" +%d.%m)"; FE_W="$(date -d "$FE_A" +%d.%m)"
    p1 add e A "fixes stage" 1 --plan ps >/dev/null
    p1 add f A "move stage" 1 --plan ps >/dev/null
    p1 add g A "conflict stage" 1 --plan ps >/dev/null
    p1 add h A "form stage" 1 --plan ps >/dev/null
    p1 start ps/e --at "$FE_A" >/dev/null
    p1 start ps/f --at "$FE_A" >/dev/null
    p1 start ps/g --at "$FE_A" >/dev/null
    p1 start ps/h --at "$FE_A" >/dev/null
    p1 fix ps/e 1 --annul --why "started on the wrong day <img src=x onerror=window.__xss=3>" >/dev/null
    p1 fix ps/f 1 --at "$FE_B" --why "started earlier: the date in the journal is wrong" >/dev/null
    p1 fix ps/g 1 --annul --why "annulled from cli" >/dev/null
    if [ "$have_browser" = 1 ]; then
        efp=$(freeport); GATE_PORT="$efp" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"51","email":"own@x.ru","name":"Olga"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & efpid=$!
        if ready "$efp" "$efpid" "gateway (event fixes)"; then
            browser "http://127.0.0.1:$efp" eventfix annulled "browser event fix: an annulled event is struck through, note \"annulled <who> <when>: <why>\"" /p/ps#e "Olga" "started on the wrong day <img src=x onerror=window.__xss=3>"
            browser "http://127.0.0.1:$efp" eventfix retimed "browser event fix: a moved event — \"was <previous> · <who>: <why>\"" /p/ps#f "$FE_P" "$FE_W" "started earlier: the date in the journal is wrong"
            browser "http://127.0.0.1:$efp" eventfix conflict "browser event fix: the server's 409 refusal is shown in the panel (already annulled)" "/p/ps?poll=3600000#g" "why again"
            expect "event fix: 409 from the form — the second annul is not written" "empty" gsq "select case when count(*) = 0 then 'empty' else 'written' end a from event_fixes where why = 'why again'"
            expect "event fix: restore from cli (the feed sees both annul and restore)" "recorded [server]" p1 fix ps/e 1 --restore --why "restored from cli"
            browser "http://127.0.0.1:$efp" eventfix form "browser event fix: the fix form annulled the event, the panel refreshed" "browser event fix: restore from the form brings the event back into force" "/p/ps?poll=400#h" "annulled from the window <img src=x onerror=window.__xss=4>" "restored from the form"
            expect "event fix: annul from the window — Olga, via ui"     "annul/ui/51"    gsq "select ev || '/' || via || '/' || actor_user_id a from event_fixes where why like 'annulled from the window%'"
            expect "event fix: restore from the window — via ui, actor 51"  "restore/ui/51"  gsq "select ev || '/' || via || '/' || actor_user_id a from event_fixes where why = 'restored from the form'"
            browser "http://127.0.0.1:$efp" eventfix feedfix "browser event fix: feed — an event fix line with the author" "browser event fix: feed — filters kind: fixes and event: fix" "/feed?plan=ps"
        fi
        kill "$efpid" 2>/dev/null; wait "$efpid" 2>/dev/null
        # no right means no form: a non-author in the shell and a aiplan mirror (nobody has rights there, writes go to the server)
        if [ "$have_browser" = 1 ]; then
            egp=$(freeport); GATE_PORT="$egp" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"53","email":"eve@x.ru","name":"Eve"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & egpid=$!
            if ready "$egp" "$egpid" "gateway (fixes: non-author)"; then
                browser "http://127.0.0.1:$egp" eventfix hidden "browser event fix: no fix for a non-author" /p/ps#e shell
            fi
            kill "$egpid" 2>/dev/null; wait "$egpid" 2>/dev/null
        fi
        # stage events from the panel (ui-act): Bob (52) is the assignee of ps/ev1 in Olga's plan — he starts and closes it from the panel;
        # Eve (53) is neither the assignee nor the owner — no buttons (can.event comes from the server); the events are written via ui
        p1 add ev1 A "panel events stage" 1 --plan ps --who bob >/dev/null
        expect "panel events: can.event — the assignee"  '"event":true'  pcurl 52 "$PU/api/plans/ps/items/ev1"
        expect "panel events: can.event — a stranger"    '"event":false' pcurl 53 "$PU/api/plans/ps/items/ev1"
        p1 init pev "Private for panel events" --shared >/dev/null; p1 track A "Track" --plan pev >/dev/null; p1 add k A "stage" 1 --plan pev >/dev/null
        dbx "$PSRV_DB" "update plans set visibility = 'private' where name = 'pev'"
        expect "panel events: REST — the owner's write to the private plan passes" '"ev":"start"' pcurl 51 -d '{"ev":"start"}' "$PU/api/plans/pev/items/k/events"
        expect "panel events: REST — a stranger's write to a private plan — 404" "404" pcurl 53 -o /dev/null -w '%{http_code}' -d '{"ev":"done","effect":"x"}' "$PU/api/plans/pev/items/k/events"
        expect "panel events: REST — a stranger's read of its stage — 404" "404" pcurl 53 -o /dev/null -w '%{http_code}' "$PU/api/plans/pev/items/k"
        if [ "$have_browser" = 1 ]; then
            eap=$(freeport); GATE_PORT="$eap" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"52","email":"bob@x.ru","name":"Bob"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & eapid=$!
            if ready "$eap" "$eapid" "gateway (panel events: assignee)"; then
                browser "http://127.0.0.1:$eap" eventfix evflow "browser panel events" "/p/ps?poll=400#ev1" "measured <img src=x onerror=window.__xss=5>"
                expect "panel events: start from the panel — Bob, via ui" "start/ui/52" gsq "select ev || '/' || via || '/' || actor_user_id a from events where ev = 'start' and item_uid = (select uid from items where plan = 'ps' and key = 'ev1')"
                expect "panel events: done from the panel — Bob, via ui"  "done/ui/52"  gsq "select ev || '/' || via || '/' || actor_user_id a from events where ev = 'done' and item_uid = (select uid from items where plan = 'ps' and key = 'ev1')"
                expect "panel events: the effect is kept as written" "measured <img src=x onerror=window.__xss=5>" gsq "select effect from events where ev = 'done' and item_uid = (select uid from items where plan = 'ps' and key = 'ev1')"
            fi
            kill "$eapid" 2>/dev/null; wait "$eapid" 2>/dev/null
            ehp=$(freeport); GATE_PORT="$ehp" GATE_UPSTREAM="$psport" PLAN_SERVICE_KEY="$PKEY" GATE_USER='{"id":"53","email":"eve@x.ru","name":"Eve"}' node "$here/lib/gate.mjs" >/dev/null 2>&1 & ehpid=$!
            if ready "$ehp" "$ehpid" "gateway (panel events: stranger)"; then
                p1 add ev2 A "a stage of Bob in progress" 1 --plan ps --who bob >/dev/null; p2 start ps/ev2 >/dev/null
                browser "http://127.0.0.1:$ehp" eventfix evhidden "browser panel events: no buttons for a stranger" /p/ps#ev2
            fi
            kill "$ehpid" 2>/dev/null; wait "$ehpid" 2>/dev/null
        fi
        EFM_DB="$(newdb efm)"; PLAN_DB="$EFM_DB" PLAN_URL="$PU" PLAN_SERVICE_KEY="$PKEY" PLAN_REMOTE_ACTOR='{"id":"51","email":"own@x.ru","name":"Olga"}' "$P" mirror ps >/dev/null
        emp=$(freeport); PLAN_DB="$EFM_DB" "$P" serve --port "$emp" >/dev/null 2>&1 & empid=$!
        if ready "$emp" "$empid" "mirror (fixes)"; then
            browser "http://127.0.0.1:$emp" eventfix hidden "browser event fix: no fix in a mirror" /p/ps#e
        fi
        kill "$empid" 2>/dev/null; wait "$empid" 2>/dev/null
    fi
fi
kill "$pspid" 2>/dev/null; wait "$pspid" 2>/dev/null
# panel events on parked stages (local serve, a page in Russian): the core takes events of a parked stage (a start is an implicit unpark) — the
# buttons stay with a note; a parked plan has no buttons (can.event false) — a note why; the fix form of the local page writes through the serve's fix route
if [ "$have_browser" = 1 ]; then
    EPK_DB="$(newdb epk)"; epk() { PLAN_DB="$EPK_DB" "$P" "$@"; }
    epk init pk "Parked stages" >/dev/null; epk track A "Track" --plan pk >/dev/null
    epk add s A "a parked stage" 1 --plan pk >/dev/null; epk add w A "waits for the parked one" 1 --plan pk --waits s >/dev/null
    epk park pk/s --why "later" >/dev/null
    epk init pq "A parked plan" >/dev/null; epk track A "Track" --plan pq >/dev/null; epk add a A "a stage" 1 --plan pq >/dev/null
    epk park pq --why "later" >/dev/null
    epkp=$(freeport); PLAN_DB="$EPK_DB" PLAN_LANG=ru "$P" serve --port "$epkp" >/dev/null 2>&1 & epkpid=$!
    if ready "$epkp" "$epkpid" "serve (parked stage events)"; then
        browser "http://127.0.0.1:$epkp" eventfix evparked "browser panel events: parked" pk s w pq a "a wrong button"
        expect "panel events: start of a parked stage from the page — via ui, unparked" "'start/ui/unpark'" epk sql --plan pk "select e.ev || '/' || e.via || '/' || p.ev a from events e join plan_parks p on p.event_uid = e.uid where e.item_uid = (select uid from items where plan = 'pk' and key = 's')"
        expect "panel events: the fix from the local page — via ui" "'annul/ui'" epk sql --plan pk "select ev || '/' || via a from event_fixes where item_uid = (select uid from items where plan = 'pk' and key = 's')"
    fi
    kill "$epkpid" 2>/dev/null; wait "$epkpid" 2>/dev/null
fi
# page styles (20.11): a "//" line inside a CSS literal is not a CSS comment, the parser drops the next rule (✓ of thresholds without color)
css_bad=$(for f in "$root"/src/ui/*.js; do awk -v F="$(basename "$f")" '/_CSS *= *`/{c=1} c && /^[[:space:]]*\/\//{print F":"NR} c && /`;?[[:space:]]*$/ && !/_CSS *= *`/{c=0}' "$f"; done)
[ -z "$css_bad" ] && ok "ui: no // lines in CSS literals" || bad "ui: a // line in a CSS literal — $css_bad"
# rollout target and waves (19.11): set --rollout/--unit, display and inheritance, another unit, removal, transfer
RW="$(newdb rollout)"; rwq() { PLAN_DB="$RW" "$P" "$@"; }
rwq init rw "Rollout" >/dev/null; rwq track A "Track" --plan rw >/dev/null; rwq add a A "stage a" 1 --plan rw >/dev/null; rwq add b A "stage b" 1 --plan rw >/dev/null
RWPF=(--where "host-12, host-8" --next 2027-01-11)
expect "rollout: help — --rollout"                             "--rollout" "$P" help
expect "rollout CLI: --unit without --rollout"                 "only together with --rollout" rwq set a --plan rw --unit "hosts"
expect "rollout CLI: --rollout without --unit"                 "needs a unit" rwq set a --plan rw --rollout 1699
expect "rollout CLI: --rollout without a value"                "--rollout N" rwq set a --plan rw --rollout
expect "rollout CLI: removing an unset target — nothing to change" "nothing to change" rwq set a --plan rw --rollout -
expect "rollout CLI: --rollout - with --unit — refused"        "is not needed" rwq set a --plan rw --rollout - --unit "hosts"
expect "rollout CLI: set --rollout/--unit"                     "rollout 1,699 hosts" rwq set a --plan rw --rollout 1699 --unit "hosts"
expect "rollout CLI: non-integer rollout"                      "an integer" rwq set a --plan rw --rollout 1.5 --unit "hosts"
expect "rollout CLI: pilot without --criterion — a stage without pilots" "no --criterion" rwq pilot rw/b "first" "${RWPF[@]}"
rwq pilot rw/a "wave 1" "${RWPF[@]}" --criterion "0 errors" --target 538 --unit "hosts" >/dev/null
rwq pilot rw/a "wave 2" "${RWPF[@]}" --target 318 --unit "hosts" >/dev/null
rwq check rw/P-1 "done" --covered 538 --next 2027-01-11 >/dev/null
rwq check rw/P-2 "part" --covered 318 --next 2027-01-11 >/dev/null
rwq pilot-close rw/P-1 --accept --why "criterion met" >/dev/null
rwq pilot-close rw/P-2 --extend "wave 2, continued" --next 2027-01-12 >/dev/null # P-3 — the same wave 2
expect "rollout CLI: show — sum and wave"                      "rollout 856 of 1,699 hosts · 50.4 % · wave 2 of 2" rwq show rw/a
rwq pilot rw/a "wave 3" "${RWPF[@]}" --target 782 --unit "hosts" >/dev/null # P-4 — without a criterion
expect "rollout CLI: pilot without --criterion inherits"       "criterion: 0 errors" rwq show rw/P-4
rwq check rw/P-4 "done" --covered 782 --next 2027-01-11 >/dev/null
expect "rollout CLI: sum of waves — 96.4 %"                    "rollout 1,638 of 1,699 hosts · 96.4 % · wave 3 of 3" rwq show rw/a
rwq pilot rw/a "wave in servers" "${RWPF[@]}" --criterion "10 servers" --target 10 --unit "servers" >/dev/null # P-5
rwq check rw/P-5 "servers" --covered 5 --next 2027-01-11 >/dev/null
expect "rollout CLI: another unit — named"                     "wave 4: another unit (servers)" rwq show rw/a
expect "rollout CLI: a foreign unit is outside the sum"        "rollout 1,638 of 1,699 hosts · 96.4 % · wave 4 of 4" rwq show rw/a
expect "rollout CLI: ls — stage rollout"                       "rollout 1,638 of 1,699" rwq ls --plan rw
rwq export --plan rw > "$T/rw.json"
expect "rollout CLI: export/import carries the target"         "rollout 1,638 of 1,699 hosts" sh -c "PLAN_DB='$RW' '$P' import '$T/rw.json' --plan rw2 >/dev/null && PLAN_DB='$RW' '$P' show rw2/a"
rwq set a --plan rw --rollout - >/dev/null
rwq show rw/a | grep -qE "rollout [0-9,]+ of" && bad "rollout CLI: --rollout - did not remove the target — $(rwq show rw/a | tr '\n' '|' | cut -c1-400)" || ok "rollout CLI: --rollout - — target removed"
expect "rollout CLI: waves remain after the target is removed" "wave 4 of 4" rwq show rw/a
rwq pilot rw/b "the only one" "${RWPF[@]}" --criterion "0 errors" >/dev/null # no target and one wave — no noise in ls
rwq ls --plan rw | grep "stage b" | grep -q "wave" && bad "rollout CLI: ls — wave 1 of 1 on a stage without a target" || ok "rollout CLI: ls — without a target one wave is not printed"
rwq show rw/b | grep -q "^wave" && bad "rollout CLI: show — wave 1 of 1 without a target" || ok "rollout CLI: show — without a target one wave is not printed"
rwq set a --plan rw --rollout 1699 --unit "hosts" >/dev/null
# page: the Pilots window (tabs, cards, harmful content did not run), Hanging (overdue marked), stage panel — pilots, permanent link
# stage panel in the Pilots window: the description of b is for the panel check; a link to pi/a and harmful content (will not run)
pq describe pi/b "Description of stage b for the window panel (Pilots): **done when** the panel shows this text; next to it stage pi/a; harmful <img src=x onerror=window.__xss=1> must not run" >/dev/null
pport=$(freeport); PLAN_DB="$PD" "$P" serve --port "$pport" >/dev/null 2>"$T/pserve.err" & ppid=$!
if ready "$pport" "$ppid" "serve pilots"; then
    PL="127.0.0.1:$pport"
    expect "serve: /api/pilots"                   '"kind":"pilots"' curl -s "$PL/api/pilots"
    expect "serve: /pilots — page"                "renderPilots" curl -s "$PL/pilots"
    expect "serve: /pilots?plan=none — 404"       "404" curl -s -o /dev/null -w '%{http_code}' "$PL/api/pilots?plan=nope"
    pu_l="$(pq show pi/P-1 | awk '/^uid /{print $2}')"
    expect "serve: /s/<pilot uuid> — 302"         "location: /pilots?state=closed#p-pi-1" sh -c "curl -s -o /dev/null -D - '$PL/s/$pu_l' | tr -d '\r' | grep -i '^location:'"
    [ "$have_browser" = 1 ] && browser "http://$PL" pilots "pi/P-4" "pi/P-5" "pi/P-1" "/p/pi#b" "$pu_l" "/p/pi#e" "/p/pi#f" \
        "pi/P-12" "pi/P-13" "pi/P-14" "pi/P-15" "pi/P-16" "pi/P-3" "pi/P-17" "pi/P-18" "pi/P-21" "pi/P-19" "pi/P-20"
fi
kill "$ppid" 2>/dev/null; wait "$ppid" 2>/dev/null

# ── pilot-ops page (20.11, plan-pilot-ops): drawing the Pilots window on the loopback page — buttons by can, the overdue one marked,
# a pilot paused from cli shows "paused: <why>" (card, Hanging, panel and Gantt: badge and tooltip), a harmful reason as text;
# a page without a token (serve --host 0.0.0.0) has no buttons or fields. Pilot WRITE routes exist only at the shared service
# (serve loopback writes only questions), so the full write flow and its data are in the "shared service" block:
# the gateway stub with GATE_USER = plan owner, browser mode pilotopsflow (plus pilotopsrights: rights without the outcome right)
PT="$(newdb pops-ui)"; pu2() { PLAN_DB="$PT" "$P" "$@"; }
pu2 init pt "Pilots from the window" >/dev/null; pu2 track A "Track" --plan pt >/dev/null
pu2 add a A "stage a" 1 --plan pt >/dev/null; pu2 add b A "stage b" 1 --plan pt >/dev/null
pu2 pilot pt/a "overdue, open" --where "host-1" --criterion "0 errors" --next 2026-11-01 >/dev/null
pu2 pilot pt/b "paused from cli" --where "host-3" --criterion "0 errors" --next 2026-11-02 >/dev/null
pu2 pilot-pause pt/P-2 --why 'waiting from cli <img src=x onerror=window.__xss=1>' >/dev/null
pu2 pilot pt/b "with a threshold" --where "host-4" --criterion "0 errors" --next 2027-01-11 --threshold "errors=0" >/dev/null
pu2 pilot pt/b "to accept" --where "host-2" --criterion "0 errors" --next 2027-01-12 >/dev/null
# 20.11 (plan-pilot-badge): stage b has a pilot taken off checks (waits for a decision): the Gantt badge takes the worst of the open ones, waiting for a decision beats a pause
pu2 pilot pt/b "waits for a decision" --where "host-6" --criterion "0 errors" --next 2027-01-15 >/dev/null
pu2 check pt/P-5 "decide" >/dev/null
ptport=$(freeport); PLAN_DB="$PT" "$P" serve --port "$ptport" >/dev/null 2>"$T/ptserve.err" & ptpid=$!
ptnport=$(freeport); PLAN_DB="$PT" "$P" serve --host 0.0.0.0 --port "$ptnport" >/dev/null 2>"$T/ptserve0.err" & ptnpid=$!
if ready "$ptport" "$ptpid" "serve pilot-ops" && ready "$ptnport" "$ptnpid" "serve pilot-ops without a token"; then
    [ "$have_browser" = 1 ] && browser "http://127.0.0.1:$ptport" pilot-ops "pt/P-1" "pt/P-2" "/p/pt#b" "$ptnport"
fi
kill "$ptpid" 2>/dev/null; wait "$ptpid" 2>/dev/null; kill "$ptnpid" 2>/dev/null; wait "$ptnpid" 2>/dev/null

# ── goals page (20.11, plan-outcomes group 3; goal states 21.11): the Goals window on the loopback page — tabs
# Set/Paused/Reached/Cancelled, cards
# with a base→now→target bar (the width is clamped to 0…100 for drawing, the number is the real pct), "no measurement N d", behind/on track
# (only for set ones), a sparkline of measurements, a stage as a link (a click opens the stage panel), buttons by can and state, a harmful title
# and a harmful why as text. Goal write
# routes belong only to the shared service: the write flow and the via ui evidence are in the "shared service" block above (modes goalsflow/goalsrights)
GOU="$(newdb goals-ui)"; gqu() { PLAN_DB="$GOU" "$P" "$@"; }
gqu init go-plan "Goals from the window" >/dev/null; gqu track A "Track" --plan go-plan >/dev/null
gqu add t1 A "stage t1" 1 --plan go-plan >/dev/null
gqu goal add "Errors in production" --metric errors_per_day --unit "errors" --base 405 --target 0 --better less --why "fewer failures" >/dev/null   # G-1
gqu measure G-1 295 --source logs >/dev/null                                                                                                   # 27.2 %
gqu goal add "More hosts" --metric share --unit "pcs" --base 10 --target 20 --better more >/dev/null                                      # G-2
gqu measure G-2 25 --source run >/dev/null                                                                                                  # 150.0 %, goal reached
gqu goal add "All hosts" --metric cabinets --base 0/21 --target 21/21 --better more --every 1 >/dev/null                                    # G-3
gqu measure G-3 10/21 --at "$D3" --source run >/dev/null                                                                                    # 47.6 %, "no measurement 3 d"
gqu goal add '<img src=x onerror=window.__xss=1>' --metric lag --base 10 --target 20 --better more --due "$(mskd -1)" >/dev/null               # G-4 behind, xss title
gqu goal add "On track for the date" --metric speed --base 10 --target 20 --better more --due "$(mskd 7)" >/dev/null                                # G-5 on track
gqu goal add "Reached" --metric done --base 10 --target 20 --better more >/dev/null                                                           # G-6
gqu measure G-6 20 --source "result" >/dev/null                                                                                                   # 100.0 %
gqu goal reach G-6 --why "met without the window" >/dev/null
gqu goal add "Paused" --metric pause1 --base 10 --target 20 --better more --due "$(mskd -1)" --every 1 >/dev/null                             # G-7: the date passed, the measurement is old — a paused goal does not hang
gqu measure G-7 12 --at "$D3" --source long-ago >/dev/null                                                                                           # 3 d ago with every 1
gqu goal pause G-7 --why 'waiting <img src=x onerror=window.__xss=3>' >/dev/null                                                                   # why with XSS — as text
gqu goal add "Cancelled" --metric canc1 --base 10 --target 20 --better more >/dev/null                                                           # G-8
gqu goal cancel G-8 --why "changed our minds" >/dev/null
gqu goal link G-1 go-plan/t1 >/dev/null
gport=$(freeport); PLAN_DB="$GOU" "$P" serve --port "$gport" >/dev/null 2>"$T/goserve.err" & gpid=$!
if ready "$gport" "$gpid" "serve goals"; then
    expect "goals ui: serve: /api/outcomes — view"              '"kind":"outcomes"' curl -s "127.0.0.1:$gport/api/outcomes"
    expect "goals ui: serve: /goals — page"                     "renderGoals" curl -s "127.0.0.1:$gport/goals"
    expect "goals ui: serve: /api/outcomes?state=krivoe — 400"  "400" curl -s -o /dev/null -w '%{http_code}' "127.0.0.1:$gport/api/outcomes?state=krivoe"
    [ "$have_browser" = 1 ] && browser "http://127.0.0.1:$gport" goals G-1 G-2 G-3 G-4 G-5 G-6 G-7 G-8 "/p/go-plan#t1"
fi
kill "$gpid" 2>/dev/null; wait "$gpid" 2>/dev/null

# ── goal units in the window (21.11, plan-goal-units group 2): a unit-list goal on the loopback page — the remaining list with stages
# (a click on a unit's stage opens the panel in the same window), "no stage" highlighted, folded done/skipped (reason and date)
# and "change over a day" (two lists ≥ 24 h apart, --at); a numeric goal has no unit blocks; a harmful unit title as text.
# The skip flow (skip/return through the gateway) is in the "shared service" block above (modes goalunitsflow/goalunitsrights)
GUU="$(newdb gunits-ui)"; gux() { PLAN_DB="$GUU" "$P" "$@"; }
gux init gou "Units from the window" >/dev/null; gux track A "Track" --plan gou >/dev/null
gux add u1 A "stage u1" 1 --plan gou >/dev/null
gux goal add "Roll out to all hosts" --metric cab_units --unit "pcs" --units >/dev/null   # G-1 — a unit-list goal
printf '[{"key":"cab-1","title":"Host 1","status":"done","item":"gou/u1"},{"key":"cab-2","title":"Host 2","status":"todo","item":"gou/u1"},{"key":"cab-3","title":"<img src=x onerror=window.__xss=1>","status":"todo"},{"key":"cab-9","title":"Host 9","status":"todo"}]' > "$T/gu1.json"
gux measure G-1 --items "$T/gu1.json" --at "$D3 10:00" --source "first list" >/dev/null                                                # cab-1 done, cab-2/3/9 todo
printf '[{"key":"cab-1","title":"Host 1","status":"todo","item":"gou/u1"},{"key":"cab-2","title":"Host 2","status":"done","item":"gou/u1"},{"key":"cab-3","title":"<img src=x onerror=window.__xss=1>","status":"todo"},{"key":"cab-5","title":"Host 5","status":"todo"}]' > "$T/gu2.json"
gux measure G-1 --items "$T/gu2.json" --at "$(msk_today) 09:00" --source "second list" >/dev/null                                       # cab-1 came back, cab-2 done, cab-5 new, cab-9 removed
gux goal skip G-1 cab-5 --why "an archived host" >/dev/null                                                                                # cab-5 is among the skipped
gux goal add "Numeric goal" --metric plain8 --base 1 --target 2 --better more >/dev/null                                                 # G-2 — control: no unit blocks
guport=$(freeport); PLAN_DB="$GUU" "$P" serve --port "$guport" >/dev/null 2>"$T/guserve.err" & gupid=$!
if ready "$guport" "$gupid" "serve of the unit-list goal"; then
    expect "goal units ui: serve: /api/outcomes — view with units" '"units":{' curl -s "http://127.0.0.1:$guport/api/outcomes"
    [ "$have_browser" = 1 ] && browser "http://127.0.0.1:$guport" goalunits G-1 G-2
fi
kill "$gupid" 2>/dev/null; wait "$gupid" 2>/dev/null

# ── agent of a plan, a track and a stage (10.11): the "whose hands" field, level resolution stage → track → plan → last start, refusal to another
# agent (409 / code 2), --take --why (records and moves the stage assignment, the reason as a log entry), a silent agent (PLAN_AGENT_SILENT_H),
# Hanging in an agent session, transfer through export / apply / import / draft / publish / mirror, REST and rights, migration with old code
AD="$(newdb agent)"; aq() { PLAN_DB="$AD" "$P" "$@"; }
aev() { dbx_get "$AD" "select count(*) n from events"; }
aq init ag "Agents" --agent pl1 >/dev/null; aq track A "Track A" --plan ag >/dev/null; aq track B "Track B" --agent trk --plan ag >/dev/null
for k in a b c d e f; do aq add $k A "stage $k" 1 --plan ag >/dev/null 2>&1; done
aq add g B "stage g" 1 --plan ag >/dev/null 2>&1; aq set b --agent foo --plan ag >/dev/null
expect "agent: plan — by the plan"           "agent: pl1 (assigned: plan)" aq show ag/a
expect "agent: stage beats plan"             "agent: foo (assigned: stage)" aq show ag/b
expect "agent: track beats plan"             "agent: trk (assigned: track)" aq show ag/g
expect "agent: ls — short"                   "agent foo" aq ls --plan ag
expect "agent: created by an agent without an owner" "'agent'" aq sql "select kind from people where key = 'foo'"
expect "set-plan --agent - — removed"        "agent of plan ag removed" aq set-plan --agent - --plan ag
aq show ag/a | grep -q "^agent:" && bad "agent: the removed plan agent still applies" || ok "agent: plan agent removed — the stage is nobody's"
n0=$(aev)
expect "agent: another's stage — refused"    "is a stage of agent foo (assigned on the stage): to take it: --take" env PLAN_AGENT=bar "$P" --db "$AD" start ag/b
PLAN_AGENT=bar "$P" --db "$AD" start ag/b >/dev/null 2>&1; [ $? = 2 ] && ok "agent: refusal — exit 2" || bad "agent: refusal — not exit 2"
[ "$(aev)" = "$n0" ] && ok "agent: refusal writes no event" || bad "agent: refusal wrote an event"
expect "agent: own stage — written"          "ag/b start" env PLAN_AGENT=foo "$P" --db "$AD" start ag/b
expect "agent: a person writes into another's stage" "ag/b mr" aq mr ag/b x!1
expect "agent: nobody's — written"           "ag/a start" env PLAN_AGENT=bar "$P" --db "$AD" start ag/a
expect "agent: nobody's is held by the start agent" "is a stage of agent bar (assigned by the last start)" env PLAN_AGENT=foo "$P" --db "$AD" mr ag/a x!2
expect "agent: show — start agent"           "agent: bar (assigned: last start)" aq show ag/a
expect "agent: --take without a reason — refused" "--take --why" env PLAN_AGENT=foo "$P" --db "$AD" mr ag/a x!2 --take
expect "agent: --take by a person — refused" "is for an agent's session" aq mr ag/a x!2 --take --why "a person has no need"
expect "agent: --take on shift — refused"    "--take is only for" env PLAN_AGENT=foo "$P" --db "$AD" shift ag/a +1 --why "shift" --take "so"
expect "agent: --take — records and moves"   "stage taken from agent bar — now agent foo" env PLAN_AGENT=foo "$P" --db "$AD" mr ag/a x!2 --take --why "bar ended the session, foo finishes the stage"
expect "agent: after --take — stage agent"   "agent: foo (assigned: stage)" aq show ag/a
expect "agent: --take reason — in show"      "took the stage from agent bar: bar ended the session" aq show ag/a
expect "agent: --take reason — in the feed"  "took the stage from agent bar" aq feed --plan ag
expect "agent: the previous one — now refused" "is a stage of agent foo" env PLAN_AGENT=bar "$P" --db "$AD" deployed ag/a
expect "agent: --take from a track — stage"  "now agent foo" env PLAN_AGENT=foo "$P" --db "$AD" start ag/g --take --why "track trk — handing over stage g"
aq add h B "stage h" 1 --plan ag >/dev/null 2>&1
expect "agent: --take does not touch the track" "agent: trk (assigned: track)" aq show ag/h
expect "agent: now of another's — refused"   "is a stage of agent foo" env PLAN_AGENT=bar "$P" --db "$AD" now ag/b "finish the rollout"
expect "agent: wait of another's — refused"  "is a stage of agent foo" env PLAN_AGENT=bar "$P" --db "$AD" wait ag/b --why "waiting for a window from the stand owner, answers by Friday"
expect "agent: pilot of another's — refused" "is a stage of agent foo" env PLAN_AGENT=bar "$P" --db "$AD" pilot ag/b "pilot" --where "host-3" --next 2027-01-01 --criterion "0 errors"
expect "agent: pilot of own"                 "ag/P-1" env PLAN_AGENT=foo "$P" --db "$AD" pilot ag/b "pilot" --where "host-3" --next 2027-01-01 --criterion "0 errors"
expect "agent: check of another's — refused" "is a stage of agent foo" env PLAN_AGENT=bar "$P" --db "$AD" check ag/P-1 "0 errors"
expect "agent: pilot-close of another's — refused" "is a stage of agent foo" env PLAN_AGENT=bar "$P" --db "$AD" pilot-close ag/P-1 --rollback --why "rollback"
expect "agent: check --take"                 "now agent bar" env PLAN_AGENT=bar "$P" --db "$AD" check ag/P-1 "0 errors" --take --why "foo left, bar watches the pilot"
expect "agent: log --item of another's — no check" "recorded" env PLAN_AGENT=foo "$P" --db "$AD" log "foo's note on bar's stage" --item ag/b
expect "agent: ask of another's — no check"  "ag/Q-1" env PLAN_AGENT=foo "$P" --db "$AD" ask ag/b "a question on another agent's stage: roll out on Saturday, I recommend yes"
expect "agent: done of another's — refused"  "is a stage of agent foo" env PLAN_AGENT=bar "$P" --db "$AD" done ag/a --effect "x"
# silent: with a 0 h threshold any agent with records is "silent"; the write passes with a warning, the assignment does not change
expect "agent: silent — the write passes"    "silent since" env PLAN_AGENT_SILENT_H=0 PLAN_AGENT=foo "$P" --db "$AD" now ag/b "finish the rollout after the pilot"
expect "agent: silent — the same assignment" "agent: bar (assigned: stage)" aq show ag/b
expect "agent: not silent — refused"         "is a stage of agent bar" env PLAN_AGENT=foo "$P" --db "$AD" now ag/b "again"
aq person ivan "Ivan" >/dev/null
expect "agent: --agent with a person's key — refused" "is a person, not an agent" aq set ag/c --agent ivan
expect "agent: --agent full key — only an existing one" "no agent x.y" aq set ag/c --agent x.y
# Hanging: in an agent session — own and nobody's, another's as a counter line; --all-agents — everything; --agent K — one; --plain — the same selection (the hook contract)
aq deployed ag/c >/dev/null; aq set ag/c --agent zed >/dev/null; aq deployed ag/d >/dev/null; aq deployed ag/e >/dev/null; aq set ag/e --agent foo >/dev/null
h_foo="$(PLAN_AGENT=foo "$P" --db "$AD" hanging)"
case "$h_foo" in *"ag/e "*) ok "agent hanging: own";; *) bad "agent hanging: no own — $h_foo";; esac
case "$h_foo" in *"ag/d "*) ok "agent hanging: nobody's";; *) bad "agent hanging: no nobody's — $h_foo";; esac
case "$h_foo" in *"ag/c "*) bad "agent hanging: another's shown — $h_foo";; *) ok "agent hanging: no another's";; esac
expect "agent hanging: another's — as a counter" "agent zed: 1" env PLAN_AGENT=foo "$P" --db "$AD" hanging
expect "hanging --all-agents — everything"   "ag/c " env PLAN_AGENT=foo "$P" --db "$AD" hanging --all-agents
h_only="$(aq hanging --agent zed)"; case "$h_only" in *"ag/c "*"ag/d "*|*"ag/d "*) bad "hanging --agent: extra — $h_only";; *"ag/c "*) ok "hanging --agent: only the agent's stages";; *) bad "hanging --agent: no stage — $h_only";; esac
p_foo="$(PLAN_AGENT=foo "$P" --db "$AD" hanging --plain 2>/dev/null)"
case "$p_foo" in *"ag/c	"*) bad "agent hanging --plain: another's shown (the hook would block the session on another's stage) — $p_foo";; *) ok "agent hanging --plain: no another's";; esac
case "$p_foo" in *"ag/e	observe"*) ok "agent hanging --plain: own";; *) bad "agent hanging --plain: no own — $p_foo";; esac
case "$p_foo" in *"ag/d	observe"*) ok "agent hanging --plain: nobody's";; *) bad "agent hanging --plain: no nobody's — $p_foo";; esac
case "$p_foo" in *"agent zed:"*) bad "hanging --plain: counter of others in stdout (hook contract) — $p_foo";; *) ok "hanging --plain: no counter of others in stdout";; esac
expect "hanging --plain --all-agents — everything" "ag/c	observe" env PLAN_AGENT=foo "$P" --db "$AD" hanging --plain --all-agents
expect "hanging --plain without an agent — everything" "ag/c	observe" "$P" --db "$AD" hanging --plain
o_foo="$(PLAN_AGENT=foo "$P" --db "$AD" hanging --plain --own 2>/dev/null)"
case "$o_foo" in *"ag/e	observe"*) ok "hanging --own: own";; *) bad "hanging --own: no own — $o_foo";; esac
case "$o_foo" in *"ag/d	"*|*"ag/c	"*) bad "hanging --own: nobody's or another's shown (the hook would block a new session not on its stage) — $o_foo";; *) ok "hanging --own: neither nobody's nor another's";; esac
o_silent="$(PLAN_AGENT_SILENT_H=0 PLAN_AGENT=foo "$P" --db "$AD" hanging --plain --own 2>/dev/null)"
case "$o_silent" in *"ag/c	"*) bad "hanging --own: a silent agent's stage shown — $o_silent";; *) ok "hanging --own: no silent agent's stage";; esac
expect "hanging --own without an agent — everything" "ag/c	observe" "$P" --db "$AD" hanging --plain --own
expect "hanging of a person — everything"    "ag/c " aq hanging
# page: the agent in the stage panel and the Gantt tooltip
aport=$(freeport); PLAN_DB="$AD" "$P" serve --port "$aport" >/dev/null 2>"$T/aserve.err" & apid=$!
if ready "$aport" "$apid" "serve agents"; then
    expect "serve: agent in the stage view" '"agent":{"key":"bar","name":"bar","from":"item"}' curl -s "127.0.0.1:$aport/api/p/ag"
    [ "$have_browser" = 1 ] && browser "http://127.0.0.1:$aport" agent "/p/ag#b" "bar · assigned to the stage" f
fi
kill "$apid" 2>/dev/null; wait "$apid" 2>/dev/null
# transfer: export --structure → apply; import into another base; draft
aq export --structure --plan ag > "$T/ag.json"
grep -q '"agent": "zed"' "$T/ag.json" && ok "agent: export --structure carries the agent" || bad "agent: export without the agent"
sed 's/"agent": "zed"/"agent": "foo"/' "$T/ag.json" > "$T/ag2.json"
expect "agent: apply — diff"                 "change: c" aq apply "$T/ag2.json" --plan ag
aq apply "$T/ag2.json" --plan ag --yes >/dev/null
expect "agent: apply — written"              "agent: foo (assigned: stage)" aq show ag/c
sed 's/"agent": "foo"/"agent": "nobody.x"/' "$T/ag2.json" > "$T/ag3.json"
expect "agent: apply — unknown key — refused" "no agent nobody.x" aq apply "$T/ag3.json" --plan ag --yes
aq export --plan ag > "$T/agx.json"
AGENT2_DB="$(newdb agent2)"; PLAN_DB="$AGENT2_DB" "$P" import "$T/agx.json" --plan agi >/dev/null
expect "agent: import into another base"     "agent: foo (assigned: stage)" env PLAN_DB="$AGENT2_DB" "$P" show agi/c
expect "agent: import — track"               "agent: trk (assigned: track)" env PLAN_DB="$AGENT2_DB" "$P" show agi/h
aq draft ag >/dev/null 2>&1
expect "agent: the draft carries the agent"  "agent: foo (assigned: stage)" aq show "ag~me/c"
expect "agent: draft — track agent"          "agent: trk (assigned: track)" aq show "ag~me/h"
aq draft apply "ag~me" --yes >/dev/null 2>&1
expect "agent: draft apply — track agent intact" "agent: trk (assigned: track)" aq show ag/h
# REST and rights: shared service — the account's agent <key>.<name>, the plan owner assigns, refusal to another agent — 409
AKEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
ASRV_DB="$(newdb asrv)"; ALOCAL_DB="$(newdb alocal)"; ALOCAL2_DB="$(newdb alocal2)"; AFOREIGN_DB="$(newdb aforeign)" # the agents server and client bases of an account/copy
asport=$(freeport); PLAN_DB="$ASRV_DB" PLAN_SERVICE_KEY="$AKEY" "$P" serve --shared --port "$asport" >/dev/null 2>"$T/asrv.err" & aspid=$!
if ready "$asport" "$aspid" "serve --shared (agents)"; then
    AU="http://127.0.0.1:$asport"
    a1() { PLAN_DB="$ALOCAL_DB" PLAN_URL="$AU" PLAN_SERVICE_KEY="$AKEY" PLAN_REMOTE_ACTOR='{"id":"61","email":"own@x.ru","name":"Olga"}' "$P" "$@"; }
    a2() { PLAN_DB="$ALOCAL2_DB" PLAN_URL="$AU" PLAN_SERVICE_KEY="$AKEY" PLAN_REMOTE_ACTOR='{"id":"62","email":"pet@x.ru","name":"Peter"}' "$P" "$@"; }
    a2b() { PLAN_AGENT=bar a2 "$@"; }
    acurl() { curl -s -H "x-service-key: $AKEY" -H "x-acting-user-id: $1" -H 'content-type: application/json' "${@:2}"; }
    a1 init as "Agents on the server" --shared >/dev/null; a1 track A "Track" --plan as >/dev/null
    for k in a b c d; do a1 add $k A "stage $k" 1 --plan as >/dev/null 2>&1; done
    a1 set as/b --agent foo >/dev/null
    expect "server: --agent — the account's agent" "agent: own.foo (assigned: stage)" a1 show as/b
    expect "server: assign — non-owner 403"     "is for the owner" a2 set as/c --agent bar
    expect "server: plan agent — non-owner 403" "is for the owner" a2 set-plan --agent bar --plan as
    expect "server: track — non-owner 403"      "is for the owner" a2 track A --agent bar --plan as
    expect "server: nonexistent key — refused"   "no agent pet.zz" a1 set as/c --agent pet.zz
    expect "server: another's stage — refused"   "is a stage of agent own.foo" a2b start as/b
    expect "REST: another's stage — 409"         "409" acurl 62 -H "x-plan-agent: bar" -o /dev/null -w '%{http_code}' -d '{"ev":"start"}' "$AU/api/plans/as/items/b/events"
    expect "REST: own agent — 200"               "200" acurl 61 -H "x-plan-agent: foo" -o /dev/null -w '%{http_code}' -d '{"ev":"start"}' "$AU/api/plans/as/items/b/events"
    expect "REST: take — handover"               '"took":{"from":"own.foo","to":"pet.bar"}' acurl 62 -H "x-plan-agent: bar" -d '{"ev":"mr","mr":"x!3","take":"own.foo left, pet.bar finishes"}' "$AU/api/plans/as/items/b/events"
    expect "REST: take — bad body 400"           "400" acurl 62 -H "x-plan-agent: bar" -o /dev/null -w '%{http_code}' -d '{"ev":"mr","mr":"x!4","take":1}' "$AU/api/plans/as/items/b/events"
    expect "server: an existing agent by key"    "changed d" a1 set as/d --agent pet.bar
    expect "REST: agent in views"                '"agent":{"key":"pet.bar","name":"bar","from":"item"}' acurl 61 "$AU/api/plans/as/items/b"
    expect "REST: plan agent PATCH"              '"agent":"own.pl"' acurl 61 -X PATCH -d '{"agent":"pl"}' "$AU/api/plans/as"
    expect "REST: track agent PATCH"             '"agent":"own.tr"' acurl 61 -X PATCH -d '{"agent":"tr"}' "$AU/api/plans/as/tracks/A"
    expect "REST: stage agent — track"           '"from":"track"' acurl 61 "$AU/api/plans/as/items/c"
    expect "REST: patchItem agent — bad 400"     "400" acurl 61 -o /dev/null -w '%{http_code}' -X PATCH -d '{"agent":"a b"}' "$AU/api/plans/as/items/c"
    a1 deployed as/a >/dev/null; a1 deployed as/c >/dev/null
    expect "REST: agent hanging — another's as a counter" '"hidden":[{"key":"own.tr"' acurl 62 "$AU/api/hanging?agent=bar"
    expect "REST: hanging for — agent"           '"key":"c"' acurl 62 "$AU/api/hanging?for=own.tr"
    expect "REST: hanging — bad agent 400"       "400" acurl 62 -o /dev/null -w '%{http_code}' "$AU/api/hanging?agent=a%20b"
    expect "server: hanging in an agent session" "agent own.tr: 2" a2b hanging
    # mirror: the server's agent goes by address (the local base does not have it)
    a1 mirror as >/dev/null 2>&1
    expect "mirror: the server's agent"          "agent: pet.bar (assigned: stage)" env PLAN_DB="$ALOCAL_DB" PLAN_URL= "$P" show as/b
    # publish: a local agent's short name becomes the account's agent on the server
    a1 init apub "Publishing with an agent" >/dev/null; a1 track A "Track" --plan apub >/dev/null; a1 add a A "stage" 1 --plan apub --agent loc >/dev/null 2>&1
    a1 publish apub >/dev/null 2>&1
    expect "publish: agent — the account's agent" '"agent":{"key":"own.loc"' acurl 61 "$AU/api/plans/apub/items/a"
    # a copy of a server plan in another base: the server's agent goes by address and does not hold the stage; its own export passes apply
    a1 export --plan as > "$T/asx.json"; PLAN_DB="$AFOREIGN_DB" PLAN_URL= "$P" import "$T/asx.json" --plan asx >/dev/null
    expect "copy: agent of another base — by address" "agent: pet.bar (assigned: stage)" env PLAN_DB="$AFOREIGN_DB" PLAN_URL= "$P" show asx/b
    expect "copy: agent of another base does not hold" "is not from this base" env PLAN_DB="$AFOREIGN_DB" PLAN_URL= PLAN_AGENT=foo "$P" start asx/b
    PLAN_DB="$AFOREIGN_DB" PLAN_URL= "$P" export --structure --plan asx > "$T/asx2.json"
    expect "copy: its own export — apply"        "applied to asx" env PLAN_DB="$AFOREIGN_DB" PLAN_URL= "$P" apply "$T/asx2.json" --plan asx --yes
fi
kill "$aspid" 2>/dev/null; wait "$aspid" 2>/dev/null

# ── cards (22.11, plan-cards): CLI link/unlink/card/cards, add --card — reading Kaiten through a stub on 127.0.0.1 ──
# The key is only in the process env (its value must not be in the output — checked); the stub answers 403 without the header,
# the log records only a boolean that the key was accepted, not the key itself
KPORT="$(freeport)"; KLOG="$T/kaiten.log"
# group 2: external-links — POST/DELETE with a call log (post/del lines); the files kaiten.postfail (POST 500), kaiten.name
# (rename 73584006), kaiten.done (73584007 becomes Done) — for refreshing and for a back link refusal
node -e '
const http = require("node:http"), fs = require("node:fs");
const ok = "Bearer test-kaiten-token";
const card = (id, name, col, type, url) => ({ id: Number(id), name, type: "card", url,
    board: { name: "Board" }, column: { name: col, type }, users: [{ id: 5, name: "Bob" }], due_date: "2027-01-01", updated_at: "2026-11-20T10:00:00Z" });
// 73584003..05 — cards for the screens: a done card with a real kaiten.ru host and a harmful title (checked as text, not as an element)
// and trap links in the snapshot url (javascript:, a foreign host) — the UI must not turn them into links
const CARDS = { "73584001": card(73584001, "Card 73584001", "In progress", 2, "https://kaiten.test/card/73584001"),
    "73584002": card(73584002, "Card 73584002", "Queue", 1, "https://kaiten.test/card/73584002"),
    "73584003": card(73584003, "Card <img src=x onerror=\"window.__xss=1\"> Done", "Done", 3, "https://example.kaiten.ru/space/1/card/73584003"),
    "73584004": card(73584004, "Card 73584004", "In progress", 2, "javascript:alert(1)"),
    "73584005": card(73584005, "Card 73584005", "In progress", 2, "https://evil.example/x"),
    // group 2: 006 changes its name from a file (refresh), 007 becomes Done from a file (Hanging clears),
    // 008 is a plain one for the "stages done" line, 009 a done one for the "done in Kaiten, stage open" line
    "73584006": card(73584006, "Card 73584006", "In progress", 2, "https://kaiten.test/card/73584006"),
    "73584007": card(73584007, "Card 73584007", "In progress", 2, "https://kaiten.test/card/73584007"),
    "73584008": card(73584008, "Card 73584008", "Queue", 1, "https://kaiten.test/card/73584008"),
    "73584009": card(73584009, "Card 73584009", "Done", 3, "https://kaiten.test/card/73584009"),
    // 010 — a link by a REST answer (the CLI performs the put), 011 — a refused one (failed → retry on refresh),
    // 012 — the put form in the answer on a new card (the old ones already have set in the journal → noop)
    "73584010": card(73584010, "Card 73584010", "In progress", 2, "https://kaiten.test/card/73584010"),
    "73584011": card(73584011, "Card 73584011", "In progress", 2, "https://kaiten.test/card/73584011"),
    "73584012": card(73584012, "Card 73584012", "In progress", 2, "https://kaiten.test/card/73584012") };
let linkSeq = 5000;
http.createServer((q, r) => {
    const m = /^\/api\/latest\/cards\/([0-9]+)$/.exec(q.url);
    const pm = /^\/api\/latest\/cards\/([0-9]+)\/external-links(?:\/([0-9]+))?$/.exec(q.url);
    const id = m ? m[1] : pm ? pm[1] : "?";
    fs.appendFileSync(process.argv[2], (q.headers.authorization === ok ? "auth-ok" : "auth-bad") + " " + id + (q.method === "GET" ? "" : " " + q.method) + "\n");
    if (q.headers.authorization !== ok) { r.writeHead(403).end(); return; }
    if (pm && q.method === "POST") {
        let body = "";
        q.on("data", (c) => { body += c; });
        q.on("end", () => {
            let j = {}; try { j = JSON.parse(body); } catch { /* the body did not parse — record empty fields */ }
            fs.appendFileSync(process.argv[2], "post " + pm[1] + " " + (j.url ?? "?") + " " + (j.description ?? "?") + "\n");
            if (fs.existsSync(process.argv[3] + "/kaiten.postfail")) { r.writeHead(500).end(); return; }
            r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: ++linkSeq }));
        });
        return;
    }
    if (pm && q.method === "DELETE") {
        fs.appendFileSync(process.argv[2], "del " + pm[1] + " " + pm[2] + "\n");
        r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
        return;
    }
    if (q.method !== "GET" || !m || !CARDS[m[1]]) { r.writeHead(404).end(); return; }
    let c = CARDS[m[1]];
    if (m[1] === "73584006" && fs.existsSync(process.argv[3] + "/kaiten.name")) c = { ...c, name: fs.readFileSync(process.argv[3] + "/kaiten.name", "utf8").trim(), updated_at: "2026-11-23T10:00:00Z" };
    if (m[1] === "73584007" && fs.existsSync(process.argv[3] + "/kaiten.done")) c = { ...c, column: { name: "Done", type: 3 }, updated_at: "2026-11-23T11:00:00Z" };
    r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(c));
}).listen(Number(process.argv[1]), "127.0.0.1");
' "$KPORT" "$KLOG" "$T" >/dev/null 2>&1 &
KPID=$!
ready "$KPORT" "$KPID" "Kaiten stub"
export PLAN_KAITEN_URL="http://127.0.0.1:$KPORT/api/latest" PLAN_KAITEN_TOKEN=test-kaiten-token PLAN_PUBLIC_URL="http://plan.test/tp"
"$P" init cp "Card plan" >/dev/null; "$P" track T "Lane" --plan cp >/dev/null
for k in s1 s2 s3; do "$P" add $k T "stage $k" 1 --plan cp >/dev/null; done
expect "cards: link — card created" "card C-1 «Card 73584001» (card created)" "$P" card link cp/s1 73584001 --why "a stage by a Kaiten card"
expect "cards: the Kaiten key goes in the header" "auth-ok" grep -m1 auth-ok "$KLOG"
expect "cards: repeat — already linked" "already linked" "$P" card link cp/s1 73584001 --why "repeat"
expect "cards: no reason — refused" "no --why" "$P" card link cp/s1 73584001
expect "cards: a card is an id or a link" "a numeric id or a Kaiten link" "$P" card link cp/s1 abc --why "bad format"
expect "cards: another card — refused" "is already linked to C-1" "$P" card link cp/s1 73584002 --why "another"
expect "cards: --move — moved" "moved from C-1" "$P" card link cp/s1 73584002 --move --why "moving to a new card"
expect "cards: the same card on a second stage" "C-1 «Card 73584001»" "$P" card link cp/s2 73584001 --why "the same snapshot"
cardcnt() { local v; v="$("$P" sql "select count(*) n from $1" 2>&1 | grep -oE '[0-9]+' | tail -1)"; [ "$v" = "$2" ] && ok "cards: $1 — $2 rows" || bad "cards: $1 — $v, wanted $2"; }
cardcnt cards 2
cardcnt card_snaps 2
cardcnt item_cards 4
expect "cards: a Kaiten link — the same id" "already linked" "$P" card link cp/s1 "https://kaiten.test/space/card/73584002" --why "by link, not id"
expect "cards: 404 — the refusal is enough" "card 999000 is missing or there is no access" "$P" card link cp/s3 999000 --why "no such card"
cardcnt item_cards 4
expect "cards: unlink" "link to C-1 «Card 73584001» removed" "$P" card unlink cp/s2 --why "removed the link"
expect "cards: unlink again — nothing to do" "is not linked to a card" "$P" card unlink cp/s2 --why "once more"
cardcnt item_cards 5
expect "cards: add --card — stage and link" "card C-2 «Card 73584002»" "$P" add s4 T "stage with a card" 1 --plan cp --card 73584002
expect "cards: add --card 404 — refused" "card 999001 is missing or there is no access" "$P" add s5 T "will not be created" 1 --plan cp --card 999001
expect "cards: add --card 404 — no stage" "no stage" "$P" show cp/s5
expect "cards: show — card field on the stage" '"card"' "$P" show cp/s1
expect "cards: card C-2" "«Card 73584002»" "$P" card C-2
expect "cards: card — stage and rollup" "rollup: planned" "$P" card C-2
expect "cards: card by Kaiten id" "C-2" "$P" card 73584002
expect "cards: card --json" '"ext_id": "73584002"' "$P" card C-2 --json
expect "cards: card of a nonexistent one" "is neither on the server nor local" "$P" card C-9
expect "cards: cards — a card with a live link" "C-2 «Card 73584002»" "$P" cards
expect "cards: cards --plan" "stages 2: cp/s1, cp/s4" "$P" cards --plan cp
expect "cards: cards --open" "C-2" "$P" cards --open
expect "cards: cards --json" '"kind": "cards"' "$P" cards --json
OUT="$T/cards.out"; { "$P" card C-1; "$P" cards; "$P" card link cp/s1 73584001 --why "once more"; } > "$OUT" 2>&1
grep -q "test-kaiten-token" "$OUT" && bad "cards: the Kaiten key in the output" || ok "cards: no Kaiten key in the output"
grep -q "auth-bad" "$KLOG" && bad "cards: a request without the key" || ok "cards: all requests carry the key"
# card links for the screens (below): C-1 on a live stage (a kaiten.test link is not a real host, a block without a link), C-3 is a done card
# with kaiten.ru and a harmful title on an open stage (warn badge), C-4/C-5 are trap links in url (there must be no links in the DOM)
for k in s6 s7 s8; do "$P" add $k T "stage $k" 1 --plan cp >/dev/null; done
expect "cards: screens — C-1 on a live stage" "C-1 «Card 73584001»" "$P" card link cp/s3 73584001 --why "the same snapshot, the stage is open"
expect "cards: screens — a done card, the stage is open" "card C-3" "$P" card link cp/s6 73584003 --why "done in Kaiten, the stage is still open"
expect "cards: screens — javascript: url trap" "card C-4" "$P" card link cp/s7 73584004 --why "a link from the snapshot — javascript:"
expect "cards: screens — url of a foreign host" "card C-5" "$P" card link cp/s8 73584005 --why "a link from the snapshot — a foreign host"
# ── cards, group 2 (23.11): a back link in Kaiten, refreshing linked cards, a mismatch in Hanging ─────────
# The first link is exactly one POST with the plan address (PLAN_PUBLIC_URL) and the description "plan: stages"; while a link exists — no duplicates
# and no removal; the last unlink is a DELETE. A Kaiten refusal keeps the plan link, records failed, the retry is aiplan cards refresh.
# The service timer (startCardPoll) and the back link state are in plan.core.test.mjs; here it is the CLI against the stub
for k in u1 u2 u3 u4 u5; do "$P" add $k T "stage $k" 1 --plan cp >/dev/null; done
kc() { local v; v="$(grep -c "$1" "$KLOG" 2>/dev/null || true)"; [ "${v:-0}" = "$2" ] && ok "cards 2: $1 — $2" || bad "cards 2: $1 — ${v:-0}, wanted $2"; }
clrow() { local v; v="$("$P" sql "select state from card_links l join cards c on c.uid = l.card_uid where c.ext_id = '$1' order by l.id desc limit 1" 2>&1 | grep -oE '(set|failed|removed)' | tail -1)"; [ "$v" = "$2" ] && ok "cards 2: card_links $1 — $2" || bad "cards 2: card_links $1 — $v, wanted $2"; }
gcnt() { grep -cE "^auth-ok 735840[0-9]+$" "$KLOG" 2>/dev/null || true; }
snapsn() { "$P" sql "select count(*) n from card_snaps" 2>&1 | grep -oE '[0-9]+' | tail -1; }
expect "cards 2: first link — card created" "card C-6 «Card 73584006»" "$P" card link cp/u1 73584006 --why "work by the card"
expect "cards 2: back link — plan address and description" "post 73584006 http://plan.test/tp/c/C-6 plan: stages" grep -m1 "post 73584006 " "$KLOG"
kc "post 73584006 " 1
clrow 73584006 set
expect "cards 2: the card shows the link" "backlink: set" "$P" card C-6
expect "cards 2: a second stage of the same card" "C-6 «Card 73584006»" "$P" card link cp/u2 73584006 --why "the same snapshot"
kc "post 73584006 " 1
expect "cards 2: move to a new card" "moved from C-6" "$P" card link cp/u1 73584007 --move --why "move"
kc "post 73584007 " 1
kc "del 73584006 " 0
expect "cards 2: removing the last stage of C-6" "link to C-6" "$P" card unlink cp/u2 --why "removed"
kc "del 73584006 " 1
clrow 73584006 removed
touch "$T/kaiten.postfail"
expect "cards 2: Kaiten refusal — a warning on link" "not set" "$P" card link cp/u3 73584006 --why "a refused link"
expect "cards 2: refusal — the stage and the card are linked" "card C-6" "$P" card link cp/u3 73584006 --why "retry"
expect "cards 2: card — link not set" "link in Kaiten not set" "$P" card C-6
expect "cards 2: on refusal the plan link lives" "73584006" "$P" show cp/u3
expect "cards 2: the card has a stage with a refused link" "cp/u3" "$P" card C-6
clrow 73584006 failed
kc "post 73584006 " 3
rm "$T/kaiten.postfail"
expect "cards 2: refresh retries back links" "backlinks: retried 1, set 1" "$P" cards refresh
clrow 73584006 set
expect "cards 2: after the retry — set" "backlink: set" "$P" card C-6
expect "cards 2: another card to refresh" "C-8 «Card 73584008»" "$P" card link cp/u2 73584008 --why "second card"
g0="$(gcnt)"; s0="$(snapsn)"
expect "cards 2: refresh without changes" "snapshots written 0" "$P" cards refresh
g1="$(gcnt)"; [ "${g1:-0}" -gt "${g0:-0}" ] && ok "cards 2: refresh — linked cards read" || bad "cards 2: refresh: there was no GET"
s1="$(snapsn)"; [ "$s1" = "$s0" ] && ok "cards 2: no field change — no snapshot" || bad "cards 2: snapshots became $s1, were $s0"
echo "Name from Kaiten" > "$T/kaiten.name"
expect "cards 2: a field change — a snapshot" "snapshots written 1" "$P" cards refresh
expect "cards 2: the reread name is visible" "«Name from Kaiten»" "$P" card C-6
g2="$(gcnt)"
expect "cards 2: refresh budget" "reread 1 cards" "$P" cards refresh --limit 1
g3="$(gcnt)"; [ "$((g3 - g2))" = 1 ] && ok "cards 2: --limit 1 — exactly one GET" || bad "cards 2: --limit 1 gave GET: $((g3 - g2))"
expect "cards 2: bad limit — refused" "a positive integer" "$P" cards refresh --limit 0
expect "cards 2: no key — refused with a hint" "PLAN_KAITEN_TOKEN" env PLAN_KAITEN_TOKEN= "$P" cards refresh
expect "cards 2: Hanging — card done, stage open" "done in Kaiten, a stage is open: cp/s6" "$P" hanging --kind card
expect "cards 2: Hanging — the line names the card" "C-3" "$P" hanging --kind card
HP="$("$P" hanging --kind card --plain)"
printf '%s\n' "$HP" | grep -q $'^C-3\tcard' && ok "cards 2: --plain — line C-3 card" || bad "cards 2: --plain has no line C-3 card: $HP"
[ "$(printf '%s\n' "$HP" | grep -c "^C-3")" = 1 ] && ok "cards 2: one line per card" || bad "cards 2: more than one C-3 line"
expect "cards 2: Hanging — a fresh done card" "card C-9" "$P" card link cp/u5 73584009 --why "Kaiten says done"
expect "cards 2: Hanging — a new stage under a done card" "a stage is open: cp/u5" "$P" hanging --kind card
"$P" done cp/u5 --effect "done" >/dev/null && ok "cards 2: stage done" || bad "cards 2: done cp/u5"
HP="$("$P" hanging --kind card --plain)"
case "$HP" in
*C-9*) bad "cards 2: line C-9 remained after the stage was done";;
*) ok "cards 2: stage done removes the done-stage-open line";;
esac
D10="$(date -d "-10 days" +%F)"
"$P" done cp/u1 --effect "done long ago" --at "$D10" >/dev/null && ok "cards 2: stage done ten days ago" || bad "cards 2: done cp/u1 --at"
expect "cards 2: Hanging — stages done, card not closed" "stages done, the card is not closed in Kaiten" "$P" hanging --kind card
expect "cards 2: the line — count of working days" "working days" "$P" hanging --kind card
printf '%s\n' "$("$P" hanging --kind card --plain)" | grep -q "^C-7" && ok "cards 2: --plain — line C-7" || bad "cards 2: --plain has no line C-7"
touch "$T/kaiten.done"
"$P" cards refresh >/dev/null
HP="$("$P" hanging --kind card --plain)"
case "$HP" in
*C-7*) bad "cards 2: line C-7 remained after the card was closed";;
*) ok "cards 2: the card is closed in Kaiten — line removed";;
esac
OUT2="$T/cards2.out"; { "$P" card C-6; "$P" card C-7; "$P" cards; "$P" cards refresh; "$P" hanging --kind card; "$P" hanging --kind card --plain; } > "$OUT2" 2>&1
grep -q "test-kaiten-token" "$OUT2" && bad "cards 2: the Kaiten key in the output" || ok "cards 2: no Kaiten key in the output"
grep -q "auth-bad" "$KLOG" && bad "cards 2: a request without the key" || ok "cards 2: all group 2 requests carry the key"

# card REST (24.11): the service has NO Kaiten key — serve runs without PLAN_KAITEN_* and accepts
# ready snapshots in the body (the schema is checked before the core), and only DECIDES about the back link: the CLI performs it with its own key
# and reports the outcome. No request to the stub may come from the service — KLOG does not grow during REST calls.
CPORT=$(freeport); env -u PLAN_KAITEN_URL -u PLAN_KAITEN_TOKEN PLAN_SERVICE_KEY="$KEY" "$P" serve --shared --port "$CPORT" >/dev/null 2>"$T/csrv.err" & cspid=$!
if ready "$CPORT" "$cspid" "serve --shared (cards)"; then
    CU="127.0.0.1:$CPORT"
    ksnap() { node --input-type=module -e "const k = await import('file://$root/src/kaiten.mjs'); process.stdout.write(JSON.stringify(await k.fetchCard(process.argv[1])))" "$1"; }
    # the own plan of owner 101 (visibility shared: reader 102 sees the stage but may not link it)
    curl -s "${HOWN[@]}" "${J[@]}" -d '{"name":"crest","title":"Cards REST"}' "$CU/api/plans" >/dev/null
    dbx "$PLAN_DB" "update plans set visibility='shared' where name='crest'"
    curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"T","title":"Lane"}' "$CU/api/plans/crest/tracks" >/dev/null
    curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"k","track":"T","title":"a stage by a card","dur":1}' "$CU/api/plans/crest/items" >/dev/null
    for kk in k2 k3 k4; do curl -s "${HOWN[@]}" "${J[@]}" -d "{\"key\":\"$kk\",\"track\":\"T\",\"title\":\"stage $kk\",\"dur\":1}" "$CU/api/plans/crest/items" >/dev/null; done
    expect "REST cards: the reader sees the plan" '"plan":"crest"' curl -s "${H[@]}" "$CU/api/plans/crest"
    sn1="$(ksnap 73584001)"; sn10="$(ksnap 73584010)"
    kn0=$(wc -l < "$KLOG")
    expect "REST cards: neither holder nor owner — 403" "403" st "${H[@]}" "${J[@]}" -d "{\"snap\":$sn1,\"why\":\"another's stage\"}" "$CU/api/plans/crest/items/k2/card"
    [ "$(wc -l < "$KLOG")" = "$kn0" ] && ok "REST cards: rights refusal — no request to Kaiten" || bad "REST cards: a request to Kaiten before the rights check"
    # the snapshot schema comes before the core: the old body, a bad ext_id, an extra field, too long text/url, no why
    expect "REST cards: old body with ref — 400" "400" st "${HOWN[@]}" "${J[@]}" -d '{"ref":"73584001","why":"the old way is not allowed"}' "$CU/api/plans/crest/items/k2/card"
    expect "REST cards: snap with a non-numeric ext_id — 400" "400" st "${HOWN[@]}" "${J[@]}" -d '{"snap":{"ext_id":"abc"},"why":"bad id"}' "$CU/api/plans/crest/items/k2/card"
    expect "REST cards: snap with an extra field — 400" "400" st "${HOWN[@]}" "${J[@]}" -d '{"snap":{"ext_id":"73584010","nope":1},"why":"extra field"}' "$CU/api/plans/crest/items/k2/card"
    expect "REST cards: snap with a too large title — 400" "400" st "${HOWN[@]}" "${J[@]}" -d "{\"snap\":{\"ext_id\":\"73584010\",\"title\":\"$(printf 'x%.0s' {1..1001})\"},\"why\":\"long text\"}" "$CU/api/plans/crest/items/k2/card"
    expect "REST cards: snap with a too long url — 400" "400" st "${HOWN[@]}" "${J[@]}" -d "{\"snap\":{\"ext_id\":\"73584010\",\"url\":\"http://x/$(printf 'y%.0s' {1..2100})\"},\"why\":\"long url\"}" "$CU/api/plans/crest/items/k2/card"
    expect "REST cards: without why — 400" "400" st "${HOWN[@]}" "${J[@]}" -d '{"snap":{"ext_id":"73584010"}}' "$CU/api/plans/crest/items/k2/card"
    [ "$(wc -l < "$KLOG")" = "$kn0" ] && ok "REST cards: schema refusals — no request to Kaiten" || bad "REST cards: a request to Kaiten before the core"
    # the owner links a card by a SNAPSHOT from the body: the card is created, the service did not go to Kaiten, it only decided the back link
    expect "REST cards: owner — a link with the client's snapshot" '"card":{"n":' curl -s "${HOWN[@]}" "${J[@]}" -d "{\"snap\":$sn10,\"why\":\"the client brought the snapshot\"}" "$CU/api/plans/crest/items/k2/card"
    [ "$(wc -l < "$KLOG")" = "$kn0" ] && ok "REST cards: link with a snapshot — the service did not touch Kaiten" || bad "REST cards: the service went to Kaiten itself"
    expect "REST cards: the answer decides the back link (put)" '"backlink":{"action":"put","card":"C-11","ext_id":"73584012","url":"http://plan.test/tp/c/C-11"}' curl -s "${HOWN[@]}" "${J[@]}" -d '{"snap":{"ext_id":"73584012"},"why":"a new card by snapshot"}' "$CU/api/plans/crest/items/k/card"
    expect "REST cards: GET by Kaiten id" '"ext_id":"73584001"' curl -s "${H[@]}" "$CU/api/cards/73584001"
    expect "REST cards: GET list" '"kind":"cards"' curl -s "${H[@]}" "$CU/api/cards?open=1"
    expect "REST cards: bad open — 400" "400" st "${H[@]}" "$CU/api/cards?open=2"
    curl -s "${H[@]}" "$CU/api/cards?open=1" "$CU/api/cards/73584001" | grep -q "test-kaiten-token" && bad "REST cards: the Kaiten key in the answer" || ok "REST cards: no Kaiten key in the answer"
    expect "REST cards: unlink" '"was":1' curl -s -X DELETE "${HOWN[@]}" "${J[@]}" -d '{"why":"removed over REST"}' "$CU/api/plans/crest/items/k/card"
    # the back link executor is the CLI with its own key: exactly one link and a set report; a Kaiten refusal → failed
    # (the plan link lives), the retry is cards refresh; removing the last link is a DELETE
    CSRVCLI_DB="$(newdb csrv-cli)" # its own client base (a base from the template)
    srvcli() { PLAN_DB="$CSRVCLI_DB" PLAN_URL="http://$CU" PLAN_SERVICE_KEY="$KEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
    kc "post 73584010 " 0
    expect "REST cards: the CLI sets the back link" "recorded [server]" srvcli card link crest/k3 73584010 --why "the executor is the CLI"
    kc "post 73584010 " 1
    clrow 73584010 set
    expect "REST cards: the card on the server — the link is set" "backlink: set" srvcli card C-10
    touch "$T/kaiten.postfail"
    expect "REST cards: Kaiten refusal — failed report" "not set" srvcli card link crest/k4 73584011 --why "a refused link"
    expect "REST cards: refusal — the stage stays linked" "73584011" srvcli show crest/k4
    clrow 73584011 failed
    rm "$T/kaiten.postfail"
    expect "REST cards: cards refresh retries failed" "backlinks: retried 1, set 1" srvcli cards refresh
    clrow 73584011 set
    expect "REST cards: refresh writes only changed ones" "snapshots written 0" srvcli cards refresh
    expect "REST cards: refresh --limit — candidate budget" "candidates 1" srvcli cards refresh --limit 1
    srvcli2() { PLAN_DB="$CSRVCLI_DB" PLAN_URL="http://$CU" PLAN_SERVICE_KEY="$KEY" PLAN_REMOTE_ACTOR="$A1" PLAN_KAITEN_TOKEN= KAITEN_TOKEN= "$P" "$@"; }
    expect "REST cards: refresh without a key — refused with a hint" "PLAN_KAITEN_TOKEN" srvcli2 cards refresh
    expect "REST cards: the CLI removed a link (not the last)" "link to C-10" srvcli card unlink crest/k2 --why "removed by the executor"
    kc "del 73584010 " 0
    expect "REST cards: removing the last link — DELETE" "link to C-10" srvcli card unlink crest/k3 --why "and the second stage removed"
    kc "del 73584010 " 1
    clrow 73584010 removed
    OUT3="$T/rest-cards.out"; { srvcli card C-12; srvcli cards; srvcli hanging --kind card --plain; } > "$OUT3" 2>&1
    grep -q "test-kaiten-token" "$OUT3" && bad "REST cards: the Kaiten key in the CLI output" || ok "REST cards: no Kaiten key in the CLI output"
    # Hanging from a local mirror does not duplicate the server's card line (review g2): kind card lines carry
    # the plans of the linked stages; when the server answered, the mirror copy is hidden like the other mirror lines
    curl -s "${HOWN[@]}" "${J[@]}" -d '{"name":"cmir","title":"A card in a mirror"}' "$CU/api/plans" >/dev/null
    curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"T","title":"Lane"}' "$CU/api/plans/cmir/tracks" >/dev/null
    curl -s "${HOWN[@]}" "${J[@]}" -d '{"key":"q","track":"T","title":"a stage under a done card","dur":1}' "$CU/api/plans/cmir/items" >/dev/null
    curl -s "${HOWN[@]}" "${J[@]}" -d "{\"snap\":$(ksnap 73584009),\"why\":\"Kaiten says done\"}" "$CU/api/plans/cmir/items/q/card" >/dev/null
    CMIR_DB="$(newdb cards-mir)" # the local mirror base (a base from the template)
    cm() { PLAN_DB="$CMIR_DB" PLAN_URL="http://$CU" PLAN_SERVICE_KEY="$KEY" PLAN_REMOTE_ACTOR="$A1" "$P" "$@"; }
    cm mirror cmir >/dev/null
    cmn() { cm "$@" 2>/dev/null | grep -c '^C-9'; }
    [ "$(cmn hanging --kind card --plain)" = 1 ] && ok "hanging: the mirror does not repeat the server's card line" || bad "hanging: card C-9 — $(cmn hanging --kind card --plain) times, wanted 1"
    [ "$(PLAN_DB="$CMIR_DB" "$P" hanging --kind card --plain | grep -c '^C-9')" = 1 ] && ok "hanging without a server: the mirror's mismatch is not lost" || bad "hanging without a server: no C-9 line from the mirror"
    # the webhook with NO secret set — 404 (even on the "right" path: there is nothing to compare with)
    HOOKSEC="webhook-secret-for-tests-0123456789abcdef"
    expect "webhook: secret not set — 404" "404" st "${J[@]}" -d '{"id":73584001}' "$CU/api/hooks/kaiten/$HOOKSEC"
    kill "$cspid" 2>/dev/null; wait "$cspid" 2>/dev/null
fi
grep -qi kaiten "$T/csrv.err" && bad "REST cards: serve mentioned Kaiten in the log" || ok "REST cards: serve log — not a word about Kaiten"
# Kaiten webhook (24.11): POST /api/hooks/kaiten/<secret> — entry by a secret in the URL, without the gateway and without the service key
WPORT=$(freeport)
env -u PLAN_KAITEN_URL -u PLAN_KAITEN_TOKEN PLAN_SERVICE_KEY="$KEY" PLAN_KAITEN_HOOK_SECRET="$HOOKSEC" "$P" serve --shared --port "$WPORT" >/dev/null 2>"$T/hook.err" & wpid=$!
if ready "$WPORT" "$wpid" "serve --shared (Kaiten webhook)"; then
    WH="127.0.0.1:$WPORT"
    kn=$(wc -l < "$KLOG")
    expect "webhook: right secret — a snapshot of a linked card" '"ok":true' curl -s "${J[@]}" -d '{"data":{"id":73584009,"name":"Name from the webhook","type":"card","url":"https://kaiten.test/card/73584009","board":{"name":"Board"},"column":{"name":"Done","type":3},"users":[{"id":5,"name":"Bob"}],"due_date":"2027-01-01","updated_at":"2026-11-24T10:00:00Z"}}' "$WH/api/hooks/kaiten/$HOOKSEC"
    expect "webhook: the snapshot is visible in the card" '"title":"Name from the webhook"' curl -s "${HOWN[@]}" "$WH/api/cards/73584009"
    expect "webhook: snapshot source — hook" '"via":"hook"' curl -s "${HOWN[@]}" "$WH/api/cards/73584009"
    snA="$(snapsn)"
    curl -s "${J[@]}" -d '{"data":{"id":73584009,"name":"Name from the webhook","type":"card","url":"https://kaiten.test/card/73584009","board":{"name":"Board"},"column":{"name":"Done","type":3},"users":[{"id":5,"name":"Bob"}],"due_date":"2027-01-01","updated_at":"2026-11-24T10:00:00Z"}}' "$WH/api/hooks/kaiten/$HOOKSEC" >/dev/null
    [ "$(snapsn)" = "$snA" ] && ok "webhook: no field change — no new snapshot row" || bad "webhook: snapshots became $(snapsn), were $snA"
    expect "webhook: card not in a plan — 200, skipped" '"ok":true' curl -s "${J[@]}" -d '{"id":73584099,"name":"Not in a plan","type":"card","column":{"name":"Queue","type":1}}' "$WH/api/hooks/kaiten/$HOOKSEC"
    expect "webhook: the skipped card is not created" "404" st "${HOWN[@]}" "$WH/api/cards/73584099"
    expect "webhook: wrong secret — 404, not a line" "404" st "${J[@]}" -d '{"id":73584009,"name":"another secret"}' "$WH/api/hooks/kaiten/not-the-real-secret-0123456789abcdef0123456789"
    expect "webhook: bad body — 200, nothing to write" '"ok":true' curl -s "${J[@]}" -d 'this is not json' "$WH/api/hooks/kaiten/$HOOKSEC"
    [ "$(wc -l < "$KLOG")" = "$kn" ] && ok "webhook: receiving a snapshot — the service did not go to Kaiten" || bad "webhook: the service went to Kaiten"
    OUTW="$T/webhook.out"; { curl -s "${HOWN[@]}" "$WH/api/cards/73584009"; curl -s "${J[@]}" -d '{"id":73584001}' "$WH/api/hooks/kaiten/not-secret-0123456789abcdef0123456789abcdef"; } > "$OUTW" 2>&1
    kill "$wpid" 2>/dev/null; wait "$wpid" 2>/dev/null
fi
grep -qi kaiten "$T/hook.err" && bad "webhook: serve mentioned Kaiten in the log" || ok "webhook: serve log — not a word about Kaiten"
[ -f "$OUTW" ] && { grep -qE "test-kaiten-token|$HOOKSEC" "$OUTW" && bad "webhook: secrets in the output" || ok "webhook: no secrets in the output"; }
grep -q "auth-bad" "$KLOG" && bad "REST cards: a request to Kaiten without a key" || ok "REST cards: all requests to Kaiten carry the CLI key"
kill "$KPID" 2>/dev/null
unset PLAN_KAITEN_URL PLAN_KAITEN_TOKEN
i=0
for q in "update cards set url = 'x'" "update card_snaps set title = 'x'" "delete from item_cards" \
         "insert into card_links (card_uid, at, state) values ('probe', '2026-11-22T12:00:00Z', 'set'); delete from card_links"; do
    i=$((i + 1))
    expect "cards: the journal does not change ($i)" "append-only" dbx "$PLAN_DB" "$q"
done

# ── cards on screen (plan-cards, group 3): the panel has a Card block (C-n, title, column, state, "in Kaiten" only on
# *.kaiten.ru), the Gantt has a C-n badge with warn on "done in Kaiten, stage open"; a harmful title as text, trap links without links.
# Checked by a separate CDP driver in the temporary directory (lib/browser.mjs has no "cards" modes) on the same headless Chrome ──
if [ "$have_browser" = 1 ]; then
    cat > "$T/cards-ui.mjs" <<'CARDEOF'
// cards-ui — the card block of the panel and the Gantt badge in headless Chrome (called from plan.test.sh; bootstrap as in browser.mjs)
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
const ok = (m) => console.log(`ok   ${m}`);
const bad = (m) => { console.log(`FAIL ${m}`); failed = true; };
const dir = mkdtempSync(join(tmpdir(), "plan-cards-chrome-"));
const rootFlags = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
const chrome = spawn(process.env.CHROME ?? "google-chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run",
    "--no-default-browser-check", "--disable-gpu", "--disable-extensions", "--disable-dev-shm-usage", ...rootFlags, "--window-size=1440,900", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error(`the browser did not answer: ${buf.slice(-400)}`)), 15000);
    chrome.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); res(m[1]); } });
    chrome.on("exit", (c) => rej(new Error(`the browser exited (${c}): ${buf.slice(-400)}`)));
});
const done = (code) => { try { chrome.kill("SIGKILL"); } catch {} setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} process.exit(code); }, 300); };
const ws = new WebSocket(wsUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const waiters = new Map(), listeners = [];
ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiters.has(msg.id)) { const w = waiters.get(msg.id); waiters.delete(msg.id); msg.error ? w.rej(new Error(msg.error.message)) : w.res(msg.result); }
    else for (const l of listeners) l(msg);
};
// each CDP call has a 20 s timeout; closing the socket (the browser crashed) rejects all waiting ones: the regression does not hang
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq;
    const t = setTimeout(() => { waiters.delete(id); rej(new Error(`CDP ${method}: no answer in 20 s`)); }, 20000);
    waiters.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
    try { ws.send(JSON.stringify({ id, method, params, sessionId })); } catch (e) { waiters.get(id)?.rej(e); waiters.delete(id); } });
ws.onclose = () => { for (const w of waiters.values()) w.rej(new Error("CDP: the connection to the browser is closed")); waiters.clear(); };
// the driver's overall limit: whatever happens, exit with code 1 after 120 s, not an endless wait
setTimeout(() => { console.log("FAIL cards on screen: the driver did not finish in 120 s"); done(1); }, 120000).unref();
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const page = (method, params) => send(method, params, sessionId);
const errors = [];
listeners.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Runtime.exceptionThrown") { const d = m.params.exceptionDetails; errors.push(d.exception?.description ?? d.text); }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
});
await page("Runtime.enable"); await page("Page.enable");
// __xss: any assignment means a harmful payload ran; CSP violations go to __cspv (reports about the fixture carry a marker)
await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }
    addEventListener("securitypolicyviolation", (e) => { const v = { dir: e.effectiveDirective || e.violatedDirective, sample: String(e.sample ?? "").slice(0, 80) };
        v.fixture = /__xss|alert\\(|evil/.test(v.sample); (window.__cspv ??= []).push(v); if (!v.fixture) console.error("CSP: " + v.dir + " " + v.sample); }, true);` });
const evalJs = async (expr) => { const r = await page("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
const until = async (expr, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr).catch(() => false)) return true; await sleep(100); } return false; };
const go = async (path) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0;
    await page("Page.navigate", { url: base + path }); await until("document.readyState === 'complete'", 10000); await until("!!document.querySelector('.pg')", 5000); await sleep(300); };
try {
    // Gantt: C-n badges on linked stages; warn only on "done card, stage open"; the tooltip has the title and the column
    await go("/p/cp");
    const g = await evalJs(`(() => { const b = (k) => { const e = document.querySelector('.lrow[data-key="' + k + '"] .own.card');
        return e ? { t: e.textContent, w: e.classList.contains("warn"), ti: e.getAttribute("title") ?? "" } : null; };
        return { c1: b("s3"), c2: b("s1"), c3: b("s6"), c4: b("s7"), c5: b("s8"), s2: b("s2"), js: document.querySelectorAll('a[href^="javascript:"]').length }; })()`);
    g.c1?.t === "C-1" && !g.c1.w ? ok("cards ui: Gantt badge on the stage with C-1") : bad(`cards ui: badge s3 — ${JSON.stringify(g.c1)}`);
    g.c2?.t === "C-2" && g.c2.ti.includes("Card 73584002") && g.c2.ti.includes("Queue") && !g.c2.w
        ? ok("cards ui: badge C-2, the tooltip has the title and the column") : bad(`cards ui: badge s1 — ${JSON.stringify(g.c2)}`);
    g.c3?.t === "C-3" && g.c3.w && g.c3.ti.includes("done in Kaiten, stage open") && g.c3.ti.includes("Card <img") && g.c3.ti.includes("Done")
        ? ok("cards ui: badge C-3 warn — done in Kaiten, stage open; title and column in the tooltip") : bad(`cards ui: badge s6 — ${JSON.stringify(g.c3)}`);
    g.c4?.t === "C-4" && !g.c4.w && g.c5?.t === "C-5" && !g.c5.w && !g.s2 ? ok("cards ui: badges C-4/C-5 without warn, a stage without a card has no badge")
        : bad(`cards ui: badges s7/s8/s2 — ${JSON.stringify([g.c4, g.c5, g.s2])}`);
    g.js === 0 ? ok("cards ui: Gantt — not a single javascript: link") : bad(`cards ui: javascript: links on the page — ${g.js}`);
    if (errors.length) bad(`cards ui: page error on the Gantt — ${errors[0].split("\n")[0]}`);
    // panel /p/cp#s6: a done card — the Card block, C-3, the harmful title as text, the "in Kaiten" link to example.kaiten.ru
    await go("/p/cp#s6");
    const p3 = await until("!!document.querySelector('.side.open .cflow')", 5000) && await evalJs(`(() => { const f = document.querySelector('.side.open .cflow'); const a = f.querySelector("a.klnk");
        return { head: f.querySelector(".fh")?.textContent, code: f.querySelector("code")?.textContent, ft: f.querySelector(".ft")?.textContent,
            imgs: f.querySelectorAll("img").length, fd: f.querySelector(".fd")?.textContent, pill: f.querySelector(".cst")?.textContent,
            href: a?.getAttribute("href") ?? null, target: a?.getAttribute("target") ?? null, rel: a?.getAttribute("rel") ?? null,
            js: document.querySelectorAll('a[href^="javascript:"]').length, xss: window.__xss ?? null }; })()`);
    p3 && p3.head === "Card" && p3.code === "C-3" ? ok("cards ui: panel — the Card block, C-3") : bad(`cards ui: panel s6 — ${JSON.stringify(p3)}`);
    p3 && p3.ft?.includes("<img src=x onerror=") && p3.imgs === 0 && p3.xss === null
        ? ok("cards ui: harmful card title — text, no element created, __xss not set") : bad(`cards ui: title of C-3 — ${JSON.stringify(p3 && [p3.ft, p3.imgs, p3.xss])}`);
    p3 && p3.fd?.includes("Done") && p3.pill === "done" ? ok("cards ui: column and the state pill done") : bad(`cards ui: column/state of C-3 — ${JSON.stringify(p3 && [p3.fd, p3.pill])}`);
    p3 && p3.href === "https://example.kaiten.ru/space/1/card/73584003" && p3.target === "_blank" && p3.rel === "noopener noreferrer"
        ? ok("cards ui: the in Kaiten link — https://*.kaiten.ru, a new tab, noopener noreferrer") : bad(`cards ui: link of C-3 — ${JSON.stringify(p3 && [p3.href, p3.target, p3.rel])}`);
    p3 && p3.js === 0 ? ok("cards ui: panel s6 — not a single javascript: link") : bad(`cards ui: javascript: links — ${p3?.js}`);
    if (errors.length) bad(`cards ui: page error in panel s6 — ${errors[0].split("\n")[0]}`);
    // panel /p/cp#s3: there is a card, url is kaiten.test (not a real host) → the block as text, without links
    await go("/p/cp#s3");
    const p1 = await until("!!document.querySelector('.side.open .cflow')", 5000) && await evalJs(`(() => { const f = document.querySelector('.side.open .cflow');
        return { code: f.querySelector("code")?.textContent, ft: f.querySelector(".ft")?.textContent, links: f.querySelectorAll("a").length }; })()`);
    p1 && p1.code === "C-1" && p1.ft === "Card 73584001" && p1.links === 0
        ? ok("cards ui: panel — C-1 «Card 73584001», url not kaiten.ru → a block without a link, text") : bad(`cards ui: panel s3 — ${JSON.stringify(p1)}`);
    // panel /p/cp#s7: snapshot url javascript:alert(1) → no links; /p/cp#s8: a foreign host → no links
    await go("/p/cp#s7");
    const p4 = await until("!!document.querySelector('.side.open .cflow')", 5000) && await evalJs(`(() => { const f = document.querySelector('.side.open .cflow');
        return { code: f.querySelector("code")?.textContent, ft: f.querySelector(".ft")?.textContent, links: f.querySelectorAll("a").length,
            js: document.querySelectorAll('a[href^="javascript:"]').length, xss: window.__xss ?? null }; })()`);
    p4 && p4.code === "C-4" && p4.ft === "Card 73584004" && p4.links === 0 && p4.js === 0 && p4.xss === null
        ? ok("cards ui: url javascript:alert(1) — no link, the block as text") : bad(`cards ui: panel s7 — ${JSON.stringify(p4)}`);
    await go("/p/cp#s8");
    const p5 = await until("!!document.querySelector('.side.open .cflow')", 5000) && await evalJs(`(() => { const f = document.querySelector('.side.open .cflow');
        return { code: f.querySelector("code")?.textContent, links: f.querySelectorAll("a").length, evil: document.querySelectorAll('a[href*="evil.example"]').length }; })()`);
    p5 && p5.code === "C-5" && p5.links === 0 && p5.evil === 0 ? ok("cards ui: url https://evil.example/ — no link") : bad(`cards ui: panel s8 — ${JSON.stringify(p5)}`);
    const viol = await evalJs("(window.__cspv ?? []).filter((v) => !v.fixture)");
    !viol.length ? ok("cards ui: no CSP violations") : bad(`cards ui: CSP violations — ${JSON.stringify(viol.slice(0, 4))}`);
} catch (e) { bad(`cards ui: ${e.message}`); }
done(failed ? 1 : 0);
CARDEOF
    cbport=$(freeport); "$P" serve --port "$cbport" >/dev/null 2>"$T/cards-serve.err" & cbpid=$!
    if ready "$cbport" "$cbpid" "serve cards (screens)"; then
        while IFS= read -r line; do case "$line" in ok*) echo "$line";; *) echo "$line"; fail=1;; esac; done \
            < <(node "$T/cards-ui.mjs" "http://127.0.0.1:$cbport" 2>&1 || echo "FAIL browser cards: the check crashed")
    fi
    kill "$cbpid" 2>/dev/null; wait "$cbpid" 2>/dev/null
fi
# removed in the port (D9): the old-code-through-git migration scenario (old_pg_scenario, PLAN_OLD_PGREF) is not ported
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:
:

# co-owners (REST, two accounts): an epic of two — both add stages, either removes the other, the primary owner stays
COKEY="k$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; COKH="$T/cokey.h"; (umask 077; printf 'x-service-key: %s\n' "$COKEY" > "$COKH")
coport=$(freeport); PLAN_DB="$(newdb cosrv)" PLAN_SERVICE_KEY="$COKEY" "$P" serve --shared --port "$coport" >/dev/null 2>"$T/cosrv.err" & copid=$!
if ready "$coport" "$copid" "serve --shared (co-owners)"; then
    CU="127.0.0.1:$coport"
    COA=(-H @"$COKH" -H "x-acting-user-id: 401" -H "x-acting-user-email: ann@x.ru" -H 'content-type: application/json')
    COB=(-H @"$COKH" -H "x-acting-user-id: 402" -H "x-acting-user-email: ben@x.ru" -H 'content-type: application/json')
    curl -s "${COB[@]}" "$CU/api/hanging" >/dev/null   # the second account appears in the directory on the first request
    curl -s "${COA[@]}" -d '{"name":"epic","title":"Epic"}' "$CU/api/plans" >/dev/null; curl -s "${COA[@]}" -d '{"key":"A","title":"Track"}' "$CU/api/plans/epic/tracks" >/dev/null
    expect "co-owners: a stranger cannot add a stage" '"code":"forbidden"' curl -s "${COB[@]}" -d '{"key":"b1","track":"A","title":"B","dur":1}' "$CU/api/plans/epic/items"
    expect "co-owners: a stranger cannot grant" '"code":"forbidden"' curl -s "${COB[@]}" -d '{"person":"ben","why":"me"}' "$CU/api/plans/epic/owners"
    expect "co-owners: why is required" '"code"' curl -s "${COA[@]}" -d '{"person":"ben"}' "$CU/api/plans/epic/owners"
    expect "co-owners: the owner grants" '"granted":true' curl -s "${COA[@]}" -d '{"person":"ben","why":"the epic is shared"}' "$CU/api/plans/epic/owners"
    expect "co-owners: the second adds a stage" '"key":"b1"' curl -s "${COB[@]}" -d '{"key":"b1","track":"A","title":"B","dur":1}' "$CU/api/plans/epic/items"
    expect "co-owners: the list" '"co":[{' curl -s "${COA[@]}" "$CU/api/plans/epic/owners"
    expect "co-owners: the primary owner is not removed" '"code":"conflict"' curl -s "${COB[@]}" -d '{"person":"ann","why":"x"}' "$CU/api/plans/epic/owners/rm"
    expect "co-owners: a co-owner revokes themselves" '"revoked":true' curl -s "${COB[@]}" -d '{"person":"ben","why":"done"}' "$CU/api/plans/epic/owners/rm"
    expect "co-owners: after revoke, no rights" '"code":"forbidden"' curl -s "${COB[@]}" -d '{"key":"b2","track":"A","title":"B2","dur":1}' "$CU/api/plans/epic/items"
    # spaces: a tree above plans (admin of the gateway makes it; roles narrow the rights)
    COADM=(-H @"$COKH" -H "x-acting-user-id: 400" -H "x-acting-user-email: root@x.ru" -H "x-acting-roles: admin" -H 'content-type: application/json')
    curl -s "${COADM[@]}" "$CU/api/hanging" >/dev/null
    expect "spaces: ann has no right to add a space" '"code":"forbidden"' curl -s "${COA[@]}" -d '{"key":"team","title":"Team"}' "$CU/api/spaces"
    expect "spaces: admin adds a space" '"space":"root/team"' curl -s "${COADM[@]}" -d '{"key":"team","title":"Team"}' "$CU/api/spaces"
    expect "spaces: a closed subspace" '"visibility":"closed"' curl -s "${COADM[@]}" -d '{"parent":"team","key":"vault","title":"Vault","visibility":"closed"}' "$CU/api/spaces"
    expect "spaces: the list of admin" 'root/team/vault' curl -s "${COADM[@]}" "$CU/api/spaces"
    expect "spaces: the closed one is hidden from ann" '"code":"not_found"' curl -s "${COA[@]}" "$CU/api/spaces/show?space=team/vault"
    expect "spaces: a plan is born in a space" '"space":"root/team"' curl -s "${COADM[@]}" -d '{"name":"tp","title":"TP","space":"team"}' "$CU/api/plans"
    expect "spaces: grant a role" '"granted":true' curl -s "${COADM[@]}" -d '{"space":"team/vault","person":"ann","role":"reader","why":"peek"}' "$CU/api/spaces/grant"
    expect "spaces: ann sees the closed space now" '"role":"reader"' curl -s "${COA[@]}" "$CU/api/spaces/show?space=team/vault"
    expect "spaces: the owner moves their plan" '"was":"root"' curl -s "${COA[@]}" -d '{"space":"team","why":"to the team"}' "$CU/api/plans/epic/move"
    expect "spaces: revoke" '"revoked":true' curl -s "${COADM[@]}" -d '{"space":"team/vault","person":"ann","why":"done"}' "$CU/api/spaces/revoke"
    # boards over REST: roles of the space decide (a reader reads, DEV writes cards, admin makes boards), a closed space hides its board
    expect "boards: DEV cannot make a board" '"code":"forbidden"' curl -s "${COA[@]}" -d '{"space":"team","key":"b1","title":"B"}' "$CU/api/boards"
    expect "boards: admin makes a board" '"board":"root/team/b1"' curl -s "${COADM[@]}" -d '{"space":"team","key":"b1","title":"B"}' "$CU/api/boards"
    expect "boards: DEV adds a card" '"card":"K-1"' curl -s "${COA[@]}" -d '{"board":"team/b1","title":"From REST"}' "$CU/api/kcards"
    expect "boards: a move" '"column":"doing"' curl -s "${COA[@]}" -d '{"col":"doing"}' "$CU/api/kcards/K-1/move"
    expect "boards: the view" '"title":"From REST"' curl -s "${COA[@]}" "$CU/api/boards/view?board=team/b1"
    expect "boards: search" '"card":"K-1"' curl -s "${COA[@]}" "$CU/api/boards/view?board=team/b1&q=rest"
    expect "boards: comment" '"comments":1' curl -s "${COA[@]}" -d '{"text":"hello"}' "$CU/api/kcards/K-1/comment"
    expect "boards: the closed space's board is hidden" '"code":"not_found"' curl -s "${COB[@]}" "$CU/api/boards/view?board=team/vault/none"
    kill "$copid" 2>/dev/null; wait "$copid" 2>/dev/null
fi
# basis (011): --basis on an event command is stored and shown by show; an empty or valueless one is refused; an event without it is as before
BS_DB="$(newdb basis)"
bq() { PLAN_DB="$BS_DB" "$P" "$@"; }
bq init bq "Basis" >/dev/null; bq track T "Track" --plan bq >/dev/null; bq add a T "stage a" 1 --plan bq >/dev/null; bq add b T "stage b" 1 --plan bq >/dev/null
expect "basis CLI: start with a basis"       "recorded"          bq start bq/a --basis "https://chat.example/pl/abc123"
expect "basis CLI: show prints the basis"    "basis: https://chat.example/pl/abc123" bq show bq/a
expect "basis CLI: a flag without a value"   "--basis needs a value" bq start bq/b --basis
expect "basis CLI: an empty basis"           "--basis needs a value" bq start bq/b --basis "  "
expect "basis CLI: too long"                 "--basis is a non-empty string of at most 500" bq start bq/b --basis "$(printf 'x%.0s' $(seq 1 501))"
expect "basis CLI: done keeps a basis"       "recorded"          bq done bq/a --effect "done for sure" --basis "answer:42"
expect "basis CLI: show prints the second"   "basis: answer:42"  bq show bq/a
expect "basis CLI: an event without one"     "recorded"          bq start bq/b
if bq show bq/b 2>&1 | grep -q "basis:"; then bad "basis CLI: an event without a basis prints none"; else ok "basis CLI: an event without a basis prints none"; fi
# draft fingerprint (plan-draft-expect): diff prints it, apply --expect refuses a draft changed after the question, the matching one applies
bq draft bq >/dev/null; bq add nd T "new in the draft" 1 --plan "bq~me" >/dev/null
BFP="$(bq draft diff "bq~me" 2>&1 | sed -n 's/^fingerprint: //p')"
case "$BFP" in [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ok "draft CLI: diff prints a fingerprint";; *) bad "draft CLI: diff prints a fingerprint — got «$BFP»";; esac
expect "draft CLI: the fingerprint of the same draft is stable" "fingerprint: $BFP" bq draft diff "bq~me"
expect "draft CLI: a changed draft is refused"  "changed after the question" bq draft apply "bq~me" --yes --expect 0000000000000000
expect "draft CLI: --expect needs a value"       "--expect needs the fingerprint" bq draft apply "bq~me" --yes --expect
expect "draft CLI: the reviewed version applies" "applied to bq" bq draft apply "bq~me" --yes --expect "$BFP"
# summary: on PG the run's bases leave the server before the summary (the fallback for a crash/signal is plan_tmpdir_hook in cleanup, tmpdir.sh);
# the summary line (compare "core ok"/"authz ok" of the core and rights suites)
plan_pg_cleanup || bad "pg cleanup: the run's bases were not removed from the server"
[ "$fail" = 0 ] && echo "sh ok"
exit $fail
