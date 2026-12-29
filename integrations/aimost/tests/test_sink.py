"""The answer sink: aiplan's command line, refusals, the "Waiting for you" rows. No aiplan and no ai-most needed:
the runner is faked and ``aimost.plugins.SinkRefused`` is stubbed when ai-most is not installed."""
import json
import sys
import types
import unittest
from subprocess import CompletedProcess

try:
    from aimost.plugins import SinkRefused
except ImportError:
    m = types.ModuleType("aimost.plugins"); p = types.ModuleType("aimost")
    class SinkRefused(Exception): pass
    m.SinkRefused = SinkRefused; p.plugins = m
    sys.modules["aimost"] = p; sys.modules["aimost.plugins"] = m

import aiplan_aimost as A


class Runner:
    def __init__(self, rc=0, out="", err=""):
        self.calls, self.rc, self.out, self.err = [], rc, out, err

    def __call__(self, conn, *args, timeout=30):
        self.calls.append(args)
        return CompletedProcess(args, self.rc, self.out, self.err)


class SinkTest(unittest.TestCase):
    def test_claims_plan_question_ids_only(self):
        s = A.Sink()
        self.assertTrue(s.claims("hash/Q-3"))
        self.assertTrue(s.claims("x~me/Q-12"))
        self.assertFalse(s.claims("Q-3"))
        self.assertFalse(s.claims("hash/q-3"))
        self.assertFalse(s.claims(""))

    def test_answer_runs_aiplan_answer_with_part_option_and_author(self):
        r = Runner(); s = A.Sink(run=r)
        self.assertEqual(s.answer({"OWNER": "alice"}, "k", 2, {"option": 1, "text": "yes"}, "t", ref="hash/Q-3"), "recorded in aiplan")
        self.assertEqual(r.calls, [("answer", "hash/Q-3", "--part", "2", "--option", "1", "yes (@alice in Mattermost)")])

    def test_answer_without_text_and_option(self):
        r = Runner(); s = A.Sink(run=r)
        s.answer({"OWNER": "bob"}, "hash/Q-4", 1, {}, "t")
        self.assertEqual(r.calls, [("answer", "hash/Q-4", "--part", "1", "answered in Mattermost: @bob")])

    def test_refusal_is_raised_with_aiplans_text(self):
        s = A.Sink(run=Runner(rc=3, err="aiplan: no rights: answering the question\n"))
        with self.assertRaises(SinkRefused) as e:
            s.answer({}, "hash/Q-3", 1, {"text": "x"}, "t")
        self.assertIn("no rights", str(e.exception))

    def test_not_a_question_id_is_refused_without_running(self):
        r = Runner(); s = A.Sink(run=r)
        with self.assertRaises(SinkRefused):
            s.answer({}, "not-an-id", 1, {"text": "x"}, "t")
        self.assertEqual(r.calls, [])

    SPEC = {"ref": "hash/Q-3", "parts": [{"title": "Which?", "options": ["Postgres", "SQLite " * 20]}, {"title": "When?", "options": ["now", "later"]}]}

    def test_buttons_point_to_the_plugin_action_with_the_question_part_and_option(self):
        got = A.Sink().buttons(self.SPEC, 2, conn={"PLAN_PLUGIN": "ai-plan"})
        self.assertEqual(got, [
            {"name": "now", "integration": {"url": "/plugins/ai-plan/actions/answer", "context": {"v": 1, "q": "hash/Q-3", "part": 2, "option": 1}}},
            {"name": "later", "integration": {"url": "/plugins/ai-plan/actions/answer", "context": {"v": 1, "q": "hash/Q-3", "part": 2, "option": 2}}},
            {"name": "✍️ own answer", "integration": {"url": "/plugins/ai-plan/actions/answer", "context": {"v": 1, "q": "hash/Q-3", "part": 2, "custom": True}}}])
        long = A.Sink().buttons(self.SPEC, 1, conn={"PLAN_PLUGIN": "ai-plan"})[1]["name"]
        self.assertEqual(len(long), A.NAME_MAX)
        self.assertTrue(long.endswith("…"))

    def test_the_own_answer_button_comes_after_the_options(self):
        got = A.Sink().buttons(self.SPEC, 1, conn={"PLAN_PLUGIN": "ai-plan"})
        self.assertEqual(got[0]["name"], "Postgres")
        self.assertTrue(got[1]["name"].startswith("SQLite "))
        self.assertEqual(got[2]["name"], "✍️ own answer")
        self.assertEqual(got[2]["integration"]["context"], {"v": 1, "q": "hash/Q-3", "part": 1, "custom": True})

    def test_buttons_from_the_environment_as_ai_most_calls_them(self):
        import os
        old = os.environ.get("PLAN_PLUGIN")
        os.environ["PLAN_PLUGIN"] = "ai-plan"
        try:
            self.assertEqual(len(A.Sink().buttons(self.SPEC, 1)), 3)
        finally:
            os.environ.pop("PLAN_PLUGIN") if old is None else os.environ.__setitem__("PLAN_PLUGIN", old)

    def test_no_buttons_without_the_plugin_a_question_id_or_options(self):
        import os
        os.environ.pop("PLAN_PLUGIN", None)
        s = A.Sink()
        self.assertIsNone(s.buttons(self.SPEC, 1))
        self.assertIsNone(s.buttons(self.SPEC, 1, conn={"PLAN_PLUGIN": "../x"}))
        self.assertIsNone(s.buttons({**self.SPEC, "ref": "Q-3"}, 1, conn={"PLAN_PLUGIN": "ai-plan"}))
        self.assertIsNone(s.buttons(self.SPEC, 3, conn={"PLAN_PLUGIN": "ai-plan"}))
        self.assertIsNone(s.buttons({"ref": "hash/Q-3", "parts": [{"title": "free text"}]}, 1, conn={"PLAN_PLUGIN": "ai-plan"}))

    def test_rows_from_questions_json_and_cached(self):
        out = json.dumps({"rows": [{"id": "hash/Q-3", "first": "Which  window?", "recordedAt": "2026-11-28T10:00:00.000Z", "url": "https://x/q"}]})
        r = Runner(out=out); s = A.Sink(run=r)
        rows = s.rows({"NAME": "c"})
        self.assertEqual(rows, [{"key": "hash/Q-3", "title": "Which window?", "at": 1795860000000, "link": "https://x/q", "blocking": False}])
        self.assertEqual(s.rows({"NAME": "c"}), rows)
        self.assertEqual(len(r.calls), 1, "a second call inside the window uses the cache")

    def test_rows_keep_the_previous_list_when_aiplan_fails(self):
        s = A.Sink(run=Runner(rc=2, err="down"))
        self.assertEqual(s.rows({"NAME": "c"}), [])

    def test_connection_keys_win_over_environment(self):
        env = A.plan_env({"PLAN_URL": "https://chat/plugins/ai-plan/plan", "PLAN_BIN": "/opt/aiplan"})
        self.assertEqual((env["PLAN_URL"], env["PLAN_BIN"]), ("https://chat/plugins/ai-plan/plan", "/opt/aiplan"))


if __name__ == "__main__":
    unittest.main()
