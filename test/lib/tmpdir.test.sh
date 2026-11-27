#!/usr/bin/env bash
# regression of tmpdir.sh: the run directory disappears on a normal exit, an error, SIGTERM; stays with PLAN_TEST_KEEP=1; a foreign path is not touched
here="$(cd "$(dirname "$0")" && pwd)"; fail=0
ok() { echo "ok   $1"; }; bad() { echo "FAIL $1"; fail=1; }
# in a child bash: the directory is made, alive while working (touch), the path goes to stdout; then the exit scenario $1
run() { bash -c ". '$here/tmpdir.sh'; plan_tmpdir; T=\"\$PLAN_TEST_T\"; echo \"\$T\"; touch \"\$T/x\" || echo DEAD; $1"; }
alive() { case "$1" in *DEAD*) return 1;; esac; [ -n "$1" ]; }
d=$(run 'exit 0'); alive "$d" && [ ! -e "$d" ] && ok "tmpdir: normal exit: removed" || bad "tmpdir: normal exit: left $d"
d=$(run 'false; exit 3'); alive "$d" && [ ! -e "$d" ] && ok "tmpdir: exit with an error: removed" || bad "tmpdir: error: left $d"
d=$(run 'kill -TERM $$; sleep 5'); alive "$d" && [ ! -e "$d" ] && ok "tmpdir: SIGTERM: removed" || bad "tmpdir: SIGTERM: left $d"
d=$(PLAN_TEST_KEEP=1 run 'exit 0' 2>/dev/null); [ -d "$d" ] && ok "tmpdir: PLAN_TEST_KEEP=1: kept" || bad "tmpdir: KEEP: removed"; rm -rf -- "$d"
o=$(mktemp -d); touch "$o/keep"; bash -c ". '$here/tmpdir.sh'; plan_tmpdir; rmdir \"\$PLAN_TEST_T\"; PLAN_TEST_T='$o'; exit 0"; [ -e "$o/keep" ] && ok "tmpdir: a foreign path is not touched" || bad "tmpdir: a foreign path was removed"; rm -rf -- "$o"
# hook: plan_tmpdir_hook is called from cleanup (PG cleanup of the run's databases), the directory path is available to the hook
m=$(mktemp -u); d=$(bash -c ". '$here/tmpdir.sh'; plan_tmpdir; T=\"\$PLAN_TEST_T\"; plan_tmpdir_hook() { echo \"\$T\" > '$m'; }; echo \"\$T\"; exit 0"); [ "$(cat "$m" 2>/dev/null)" = "$d" ] && ok "tmpdir: cleanup hook called with the directory path" || bad "tmpdir: cleanup hook: «$(cat "$m" 2>/dev/null)», expected $d"; rm -f "$m"
[ $fail = 0 ] && echo "tmpdir ok"; exit $fail
