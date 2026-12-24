"""The read rule of a peer turn for aiplan: lists, views, reports and searches pass; writes and unknown commands do not.

A peer turn is a session answering somebody else in the chat: the bridge checks every command before it runs and refuses
anything that could change state. aiplan is not in the bridge's own read-only list (its commands mix reads, writes and
local files), so the plugin gives the bridge the rule: ``read_rule(args, ctx)`` gets the words after the executable and
returns ``None`` (a read command, passes) or a short refusal reason.

Arguments are split the way the CLI splits them: a token starting with ``--`` is a flag; it takes the next token as its
value when that token does not start with ``--`` (this is how ``src/plan.mjs`` builds ``flags`` and ``pos``, the command
being the first positional argument). So a write cannot hide behind a flag or an unexpected flag order.

What passes:
- read commands: plans, ls, show, slip, hanging, find, feed, export, report, task-report, questions, pilots, outcomes,
  people, help;
- ``log`` without positional arguments (the list of entries; ``--plan``/``--since``/``--limit`` are fine);
- ``off`` without positional arguments and without ``--rm`` (the calendar; ``--who`` is fine);
- ``card`` without ``link``/``unlink`` (viewing a card), ``cards`` without ``refresh``;
- ``board``/``kcard`` with ``ls``, ``show`` or no subcommand.

Everything else — add, set, done, now, measure, ask, answer, sql, serve, build, init, import, migrate, close, reopen,
park, snap, track, promise, … — is refused; an empty call too.
"""

from __future__ import annotations

READ_SUBCOMMANDS = (
    "plans", "ls", "show", "slip", "hanging", "find", "feed", "export", "report", "task-report",
    "questions", "pilots", "outcomes", "people", "help",
)
BOARD_READ = ("ls", "show")


def _split(args):
    """(positionals, flags) from the words after the executable, as src/plan.mjs splits them."""
    pos, flags = [], {}
    i, n = 0, len(args)
    while i < n:
        a = str(args[i])
        if a.startswith("--") and len(a) > 2:
            nxt = str(args[i + 1]) if i + 1 < n else None
            if nxt is not None and not nxt.startswith("--"):
                flags[a[2:]] = nxt
                i += 2
                continue
            flags[a[2:]] = True
        else:
            pos.append(a)
        i += 1
    return pos, flags


def read_rule(args, ctx=None):
    """Peer turn: ``None`` when the command only reads, else a short reason like ``aiplan log``."""
    pos, flags = _split(args or ())
    sub = pos[0] if pos else ""
    rest = pos[1:]
    if sub in READ_SUBCOMMANDS:
        return None
    if sub == "log" and not rest:
        return None
    if sub == "off" and not rest and "rm" not in flags:
        return None
    if sub == "card" and not (rest and rest[0] in ("link", "unlink")):
        return None
    if sub == "cards" and not (rest and rest[0] == "refresh"):
        return None
    if sub in ("board", "kcard") and (not rest or rest[0] in BOARD_READ):
        return None
    return f"aiplan {sub}".strip() if sub else "aiplan"
