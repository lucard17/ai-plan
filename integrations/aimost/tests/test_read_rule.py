"""The peer-turn read rule: which aiplan commands pass and which are refused. No aiplan and no ai-most needed: the
registrar is stubbed, and the check against the real ai-most Registrar runs only when ai-most is installed."""
import os
import unittest

import aiplan_aimost as A


class Reg:
    """A stub registrar: records what the plugin registers."""

    def __init__(self):
        self.sinks, self.rules = [], []

    def answer_sink(self, key, sink):
        self.sinks.append((key, sink))
        return sink

    def read_rule(self, head, fn):
        self.rules.append((head, fn))
        return fn


class ReadRuleTest(unittest.TestCase):
    ALLOWED = (
        ["plans"], ["plans", "--all"],
        ["ls"], ["ls", "--plan", "p"],
        ["show", "p/k"], ["show", "p/Q-1"],
        ["slip"], ["hanging"], ["hanging", "--plain"], ["find", "text"], ["feed"], ["export", "--structure"],
        ["report"], ["report", "--day"], ["report", "--week"],
        ["task-report", "--from", "2026-12-01", "--to", "2026-12-24", "--json"],
        ["questions"], ["questions", "--open", "--mine", "--json"],
        ["pilots"], ["outcomes"], ["people"], ["help"],
        # read forms of mixed commands
        ["log"], ["log", "--plan", "p"], ["log", "--since", "7d", "--limit", "5"],
        ["off"], ["off", "--who", "person"],
        ["card", "p/K-1"], ["cards"], ["cards", "--plan", "p"],
        ["board"], ["board", "ls"], ["board", "show", "space/board"],
        ["kcard"], ["kcard", "show", "K-1"],
        # a flag before the command is parsed like the CLI does
        ["--plan", "p", "ls"],
    )

    REFUSED = (
        [], ["--plan", "p"],
        ["add", "k", "t", "Stage", "1"], ["set", "p/k", "--title", "x"], ["describe", "p/k", "text"],
        ["about", "text"], ["drop", "p/k", "--why", "x"], ["rm", "p/k"], ["milestone", "p/k"],
        ["area", "area"], ["set-plan", "--agent", "a"], ["start", "p/k"], ["now", "p/k", "--now", "x"],
        ["wait", "p/k", "--why", "x"], ["review", "p/k"], ["mr", "p/k", "repo!1"], ["done", "p/k"],
        ["deployed", "p/k"], ["accept", "p/k"], ["reject", "p/k", "--why", "x"], ["shift", "p/k", "1"],
        ["hitch", "p/k"], ["fix", "p/k"], ["check", "p/P-1", "ok"],
        ["pilot"], ["pilot-close", "p/P-1"], ["pilot-resume", "p/P-1"], ["pilot-next", "p/P-1", "--next", "2026-12-25"],
        ["pilot-pause", "p/P-1", "--why", "x"], ["pilot-amend", "p/P-1", "--why", "x"], ["pilot-reopen", "p/P-1"],
        ["outcome"], ["outcome", "add", "G-1", "--why", "x"], ["outcome", "set", "G-1", "--why", "x"],
        ["outcome", "reach", "G-1", "--why", "x"], ["outcome", "cancel", "G-1", "--why", "x"],
        ["outcome", "pause", "G-1", "--why", "x"], ["outcome", "resume", "G-1"], ["outcome", "reopen", "G-1", "--why", "x"],
        ["outcome", "close", "G-1", "--why", "x"], ["outcome", "link", "G-1", "p/k"], ["outcome", "unlink", "G-1", "p/k"],
        ["outcome", "skip", "G-1", "k", "--why", "x"], ["outcome", "unskip", "G-1", "k"],
        ["measure", "G-1", "3", "--source", "x"],
        ["ask", "text"], ["answer", "p/Q-1", "--part", "1", "yes"], ["drop-question", "p/Q-1"],
        ["redirect", "p/Q-1", "who"], ["reopen-question", "p/Q-1"],
        ["sql", "select 1"], ["serve"], ["build"], ["migrate"], ["migrate-identity"], ["init", "p", "title"],
        ["import", "file.json"], ["publish", "p"], ["mirror", "p"], ["draft", "p"], ["rename", "p", "q"],
        ["rekey", "p/k", "x"], ["access", "ls"], ["access", "add", "id", "--why", "x"], ["person", "k", "Name"],
        ["log", "text"], ["log", "--plan", "p", "text"], ["log", "text", "--plan", "p"],
        ["off", "2026-12-25"], ["off", "--rm", "2026-12-25"], ["off", "--rm", "2026-12-25", "--who", "x"],
        ["off", "--who", "x", "2026-12-25"],
        ["card", "link", "p/k", "123", "--why", "x"], ["card", "unlink", "p/k", "--why", "x"],
        ["cards", "refresh"],
        ["board", "add", "space/board", "Title"], ["board", "set", "space/board", "--title", "T"],
        ["board", "col", "add", "space/board", "Col"],
        ["kcard", "add", "space/board", "Title"], ["kcard", "set", "K-1", "--title", "T"],
        ["kcard", "move", "K-1", "col"], ["kcard", "comment", "K-1", "text"],
        ["kcard", "archive", "K-1"], ["kcard", "restore", "K-1"],
        ["backup"], ["close", "p", "--why", "x"], ["reopen", "p", "--why", "x"], ["move", "p", "space", "--why", "x"],
        ["owner", "add", "p", "person", "--why", "x"], ["ref", "kind:id"], ["promise", "p", "--why", "x"],
        ["snap", "p", "name"], ["snap", "ls", "p"], ["track", "t", "Title"], ["rebaseline", "--why", "x"],
        ["apply", "file.json"], ["park", "p", "--why", "x"], ["unpark", "p"], ["build", "--out", "x"],
        ["unknown"], ["goal", "add", "G-1"], ["goals"],
    )

    def test_read_commands_pass(self):
        for args in self.ALLOWED:
            self.assertIsNone(A.read_rule(args, None), args)
            self.assertIsNone(A.read_rule(args), args)

    def test_writes_unknown_and_empty_are_refused_with_a_reason(self):
        for args in self.REFUSED:
            why = A.read_rule(args, None)
            self.assertTrue(isinstance(why, str) and why.strip(), args)

    def test_reasons_name_the_command(self):
        self.assertEqual(A.read_rule([]), "aiplan")
        self.assertEqual(A.read_rule(["log", "text"]), "aiplan log")
        self.assertEqual(A.read_rule(["off", "--rm", "2026-12-25"]), "aiplan off")
        self.assertEqual(A.read_rule(["card", "link", "p/k", "1", "--why", "x"]), "aiplan card")
        self.assertEqual(A.read_rule(["cards", "refresh"]), "aiplan cards")
        self.assertEqual(A.read_rule(["board", "add", "b"]), "aiplan board")
        self.assertEqual(A.read_rule(["measure", "G-1", "3", "--source", "x"]), "aiplan measure")

    def test_a_flag_value_is_not_read_as_a_command(self):
        # --plan takes the next word as its value: the command is ls, not the plan name
        self.assertIsNone(A.read_rule(["--plan", "p", "ls"]))
        self.assertEqual(A.read_rule(["--plan", "p", "log", "text"]), "aiplan log")

    def test_register_puts_the_rule_on_both_names(self):
        reg = Reg()
        A.register(reg)
        self.assertIn(("plan", A.SINK), reg.sinks)
        self.assertIn(("aiplan", A.read_rule), reg.rules)
        self.assertIn(("plan", A.read_rule), reg.rules)

    def test_real_registrar_installs_the_rule_when_the_plugin_is_enabled(self):
        try:
            from aimost.plugins import Plugin, Registrar
            from aimost import hooks
        except Exception:
            self.skipTest("aimost is not installed")
        saved = {k: hooks.READ_RULES.get(k) for k in ("aiplan", "plan")}
        old = os.environ.get("AIMOST_PLUGINS")
        os.environ["AIMOST_PLUGINS"] = "plan"
        try:
            reg = Registrar(Plugin("plan", "test", False))
            A.register(reg)
            reg.apply()
            self.assertIs(hooks.READ_RULES.get("aiplan"), A.read_rule)
            self.assertIs(hooks.READ_RULES.get("plan"), A.read_rule)
        finally:
            if old is None:
                os.environ.pop("AIMOST_PLUGINS", None)
            else:
                os.environ["AIMOST_PLUGINS"] = old
            for k, v in saved.items():
                if v is None:
                    hooks.READ_RULES.pop(k, None)
                else:
                    hooks.READ_RULES[k] = v


if __name__ == "__main__":
    unittest.main()
