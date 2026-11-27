# tmpdir.sh — the run directory of the plan regression: made by mktemp and removed on ANY exit (normal, error, SIGINT/SIGTERM).
# /tmp on development machines is tmpfs (memory): the old "mv to /tmp/rm" kept directories forever (once: 99 of them, about 11 GB of RAM).
# PLAN_TEST_KEEP=1 keeps the directory for inspection (the path is printed to stderr). Usage: . tmpdir.sh; plan_tmpdir; T="$PLAN_TEST_T"
# (not in $(…): a trap in a subshell would fire when it exits and remove the directory at once)
# the caller may define plan_tmpdir_hook: cleanup calls it before removing the directory (on PG: dropping the run's databases)
plan_tmpdir() {
    PLAN_TEST_T="$(mktemp -d "${TMPDIR:-/tmp}/plan-test.XXXXXXXX")" || return 1
    trap 'plan_tmpdir_cleanup' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
}
plan_tmpdir_cleanup() {
    local d="${PLAN_TEST_T:-}"
    [ -n "$d" ] && [ -d "$d" ] || return 0
    case "$d" in "${TMPDIR:-/tmp}"/plan-test.*) ;; *) return 0 ;; esac   # only our own directory from mktemp
    # the caller's hook (plan.test.sh on PG): drop the run's databases from the server while the directory is still alive and the list of databases is in place
    declare -F plan_tmpdir_hook >/dev/null && plan_tmpdir_hook
    if [ "${PLAN_TEST_KEEP:-}" = 1 ]; then echo "plan.test: run directory kept: $d" >&2; return 0; fi
    rm -rf -- "$d"
}
