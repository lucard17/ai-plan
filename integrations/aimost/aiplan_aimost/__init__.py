"""ai-most plugin "plan": questions of aiplan answered with buttons in Mattermost.

- An answer to an aiplan question → ``aiplan answer <plan>/Q-<n> --part N [--option M] "<text>"`` under the account of the
  connection (aiplan's environment comes from the connection: PLAN_URL, PLAN_TOKEN, PLAN_DB, PLAN_BIN); aiplan's refusal is
  raised as ``SinkRefused`` and the bridge posts "⚠️ plan refused: …" in the thread.
- New questions: ``aimost post --ask <spec>.json --sink plan --ref <plan>/Q-<n>``.
- Peer turns (a session answering somebody else in the chat): the bridge lets ``aiplan`` (and the ``plan`` wrapper)
  run only read commands — ``reg.read_rule("aiplan", read_rule)`` and ``reg.read_rule("plan", read_rule)``; the allowed
  commands and the refused ones are in ``read_rule.py``.
- Questions posted before the sink existed (id ``<plan>/Q-<n>`` as the question key) are taken by ``claims``.
- "Waiting for you": aiplan's open questions to the owner, ``aiplan questions --open --mine --json``, at most every
  PLAN_WAITING_S seconds (300).

- Buttons: with ``PLAN_PLUGIN`` set (the bridge's environment or the connection; the aiplan Mattermost plugin's id, ``ai-plan``), ``buttons`` gives each
  option a button whose action is the plugin's ``/plugins/<id>/actions/answer``, and one more button "own answer" (``custom``) that
  makes the plugin open a dialog for a free text: the plugin writes the answer as the person who pressed and marks the post
  ``done`` (ai-most then does not call ``answer``). Without it — ai-most's own buttons, and
  ``answer`` writes under the connection's account (docs/design-mattermost.md, "The button contract").

Enable: install this package next to ai-most (``pip install ./integrations/aimost``) and list ``plan`` in the connection's
``PLUGINS``.
"""

from __future__ import annotations

import calendar
import json
import os
import re
import subprocess
import time

from .read_rule import read_rule

NAME = "plan"
VERSION = "0.3.0"
KINDS = ("answer_sink",)

QID = re.compile(r"[a-z0-9][a-z0-9_.~-]*/Q-\d+")
CONN_KEYS = ("PLAN_URL", "PLAN_TOKEN", "PLAN_DB", "PLAN_BIN")
PLUGIN_ID = re.compile(r"[a-z][a-z0-9_.-]{0,63}")
NAME_MAX = 60   # a button label
CUSTOM = "✍️ own answer"   # the button of one's own text; the plugin opens a dialog for it (its context carries "custom")


def waiting_s() -> float:
    return float(os.environ.get("PLAN_WAITING_S", "300"))


def plan_env(conn) -> dict:
    """aiplan's environment for a connection: the connection's keys win over the process environment."""
    env = dict(os.environ)
    for k in CONN_KEYS:
        if conn.get(k) is not None:
            env[k] = conn[k]
    return env


def run_plan(conn, *args, timeout: float = 30) -> subprocess.CompletedProcess:
    env = plan_env(conn)
    return subprocess.run([env.get("PLAN_BIN", "aiplan"), *args], capture_output=True, text=True, env=env, timeout=timeout)


class Sink:
    def __init__(self, run=run_plan):
        self._rows: dict = {}
        self._run = run

    def claims(self, q: str) -> bool:
        return bool(QID.fullmatch(q or ""))

    def buttons(self, spec, part, conn=None):
        """Buttons of item ``part`` (from 1) that the aiplan plugin answers; ``None`` — ai-most's own buttons. ai-most calls
        ``buttons(spec, part)``: ``PLAN_PLUGIN`` comes from the connection when given, else from the bridge's environment.
        Each option gets a button, and the last one is "own answer" (``custom``): the plugin opens a dialog for the text."""
        pid = (conn.get("PLAN_PLUGIN") if conn is not None else None) or os.environ.get("PLAN_PLUGIN") or ""
        ref = spec.get("ref") or ""
        parts = spec.get("parts") or []
        if not PLUGIN_ID.fullmatch(pid) or not QID.fullmatch(ref) or not 0 < part <= len(parts):
            return None
        opts = [str(o) for o in parts[part - 1].get("options") or []]
        if not opts:
            return None
        cut = lambda t: t if len(t) <= NAME_MAX else t[:NAME_MAX - 1] + "…"
        url = f"/plugins/{pid}/actions/answer"
        out = [{"name": cut(" ".join(o.split())) or str(m), "integration": {"url": url,
                "context": {"v": 1, "q": ref, "part": part, "option": m}}} for m, o in enumerate(opts, 1)]
        out.append({"name": CUSTOM, "integration": {"url": url, "context": {"v": 1, "q": ref, "part": part, "custom": True}}})
        return out

    def answer(self, conn, q, part, a, title, ref=None):
        from aimost.plugins import SinkRefused
        qid = ref or q
        if not QID.fullmatch(qid or ""):
            raise SinkRefused(f"not an aiplan question id: {qid}")
        me = conn.get("OWNER", "")
        args = ["answer", qid, "--part", str(part)] + (["--option", str(a["option"])] if a.get("option") else [])
        args.append(f"{a['text']} (@{me} in Mattermost)" if a.get("text") else f"answered in Mattermost: @{me}")
        r = self._run(conn, *args)
        if r.returncode != 0:
            raise SinkRefused((r.stderr or r.stdout).strip()[:300] or f"aiplan rc={r.returncode}")
        return "recorded in aiplan"

    def rows(self, conn):
        """Open aiplan questions to the owner; aiplan unreachable or not JSON — the previous list."""
        name = conn.get("NAME", "")
        at, rows = self._rows.get(name, (0.0, []))
        if time.time() - at < waiting_s():
            return rows
        try:
            r = self._run(conn, "questions", "--open", "--mine", "--json", timeout=20)
            got = (json.loads(r.stdout).get("rows") or []) if r.returncode == 0 else None
        except Exception:
            got = None
        if got is None:
            self._rows[name] = (time.time(), rows)
            return rows
        out = []
        for q in got:
            out.append({"key": str(q.get("id")), "title": " ".join(str(q.get("first") or q.get("text") or q.get("id")).split())[:100],
                        "at": _ms(q) or int(time.time() * 1000), "link": q.get("url"), "blocking": False})
        self._rows[name] = (time.time(), out)
        return out


def _ms(q) -> int:
    for k in ("recordedAt", "at"):
        v = str(q.get(k) or "")
        try:   # recordedAt is UTC (…Z), at is a day in the plan time zone
            if "T" in v:
                return int(calendar.timegm(time.strptime(v[:19], "%Y-%m-%dT%H:%M:%S")) * 1000)
            return int(time.mktime(time.strptime(v, "%Y-%m-%d")) * 1000)
        except ValueError:
            pass
    return 0


SINK = Sink()


def register(reg) -> None:
    reg.answer_sink("plan", SINK)
    reg.read_rule("aiplan", read_rule)
    reg.read_rule("plan", read_rule)
