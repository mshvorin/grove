"""Run: python test_router.py  (stdlib only; no network, no LLM turns, no credentials read)."""
import os
import time
import unittest
from unittest import mock

import router

NOW = 1_000_000.0


def acct(id, remaining, **kw):
    return {"id": id, "provider": "codex", "authenticated": True, "remaining": remaining, **kw}


class RouterContract(unittest.TestCase):
    def test_quota_semantics(self):
        w = lambda used, resets=NOW + 1000: {"used": used, "resetsAt": resets}
        fresh = {"quotaAt": NOW - 10, "windows": [w(30), w(80)]}
        self.assertEqual(router.remaining(fresh, NOW, 300), 20)             # tightest window wins
        self.assertIsNone(router.remaining({**fresh, "quotaAt": NOW - 999}, NOW, 300))  # stale = unknown
        self.assertIsNone(router.remaining({"quotaAt": NOW, "windows": [w(10, NOW - 1)]}, NOW, 300))  # reset passed
        self.assertIsNone(router.remaining({"quotaAt": NOW, "windows": []}, NOW, 300))
        self.assertEqual(router.remaining({"quotaAt": NOW, "windows": [w(120)]}, NOW, 300), 0)  # clamped

    def test_chooser_requires_ready_capacity_and_login(self):
        pool = [acct("unready", 100, ready=False), acct("a", 1), acct("b", 40, duplicate=True),
                acct("c", 50, limited=True), acct("d", None, authenticated=False), acct("ok", 35)]
        self.assertEqual(router.choose(pool, "coding", 20)["id"], "ok")   # not-ready account never wins, even at 100%
        with self.assertRaises(RuntimeError):
            router.choose(pool, "coding", 20, exclude={"ok"})
        # unknown quota is allowed only when nothing with known headroom exists
        self.assertEqual(router.choose([acct("u", None), acct("k", 60)], "coding", 20)["id"], "k")

    def test_environment_isolation(self):
        keys = ("OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN")
        cfg = router.config()
        a = next(x for x in cfg["accounts"] if x["id"] == "codex-b")
        with mock.patch.dict(os.environ, {k: "secret" for k in keys}):
            env = router.environment(a)
        self.assertFalse(any(k in env for k in keys))
        self.assertEqual(env["CODEX_HOME"], a["home"])
        self.assertEqual(env["HERDR_ACCOUNT"], "codex-b")
        self.assertNotEqual(a["home"], next(x for x in cfg["accounts"] if x["id"] == "codex-a")["home"])
        claude = next(x for x in cfg["accounts"] if x["provider"] == "claude")
        self.assertNotIn("CLAUDE_CONFIG_DIR", router.environment(claude))

    def test_launch_and_login_bypass_shared_daemon(self):
        a = next(x for x in router.config()["accounts"] if x["provider"] == "codex")
        with mock.patch.object(router, "prompt_for", return_value="p"):
            self.assertIn("--no-daemon", router.launch_command(a, "x", "worker"))
        self.assertIn("--no-daemon", router.login_command(a))

    def test_worker_prompt_points_at_worktree_not_project(self):
        project = {"name": "P", "path": "C:/proj"}
        with mock.patch.object(router, "project", return_value=project), \
             mock.patch.object(router, "session_dir", return_value=router.ROOT / "data"):
            text = router.prompt_for("x", "worker", "t", workdir="C:/proj-worktree")
        self.assertIn("C:/proj-worktree", text)
        self.assertIn("Do not start agents", text)
        self.assertNotIn("delegate command", text)       # workers get no delegation instructions

    def test_readiness_requires_native_sandbox_proof(self):
        with mock.patch.object(router, "execution", return_value={"unready": {"ready": False}}):
            self.assertFalse(router.execution_ready("unready"))
            self.assertTrue(router.execution_ready("other"))
        with mock.patch.object(router, "refresh_one", return_value={"authenticated": True}), \
             mock.patch.object(router, "run", return_value=mock.Mock(returncode=0, stdout="unrelated")) as run, \
             mock.patch.object(router, "save_json") as save:
            with self.assertRaises(RuntimeError):
                router.mark_ready("codex-b")
            self.assertIn("sandbox", run.call_args.args[0])
            self.assertIn("--no-daemon", run.call_args.args[0])
            save.assert_not_called()

    def test_role_helpers_preserve_worker_recursion_guard(self):
        with mock.patch.object(router, "project", return_value={"name": "P", "path": "C:/proj"}), \
             mock.patch.object(router, "session_dir", return_value=router.ROOT / "data"):
            for role in ("coordinator", "chat", "named-role"):
                prompt = router.prompt_for("x", role)
                self.assertIn("delegate command", prompt)
                self.assertNotIn("Do not start agents", prompt)
                self.assertIn("review each helper's report", prompt)
        with mock.patch.dict(os.environ, {"HERDR_ROLE": "worker"}):
            with self.assertRaisesRegex(RuntimeError, "Workers cannot"):
                router.delegate(None)

    def test_bookkeeping_roles_use_light_model_and_wait(self):
        a = next(x for x in router.config()["accounts"] if x["provider"] == "codex")
        with mock.patch.object(router, "project", return_value={"name": "P", "path": "C:/proj"}), \
             mock.patch.object(router, "session_dir", return_value=router.ROOT / "data"):
            for role in ("deliverables", "backlog"):
                command = router.launch_command(a, "x", role)
                self.assertEqual(command[command.index("-m") + 1], "gpt-6-luna")
                self.assertIn('model_reasoning_effort="low"', command)
                self.assertIn("Do not delegate, start agents, or start work yourself", command[-1])
                self.assertIn("Never edit project code", command[-1])
                self.assertNotIn("runner delegate command", command[-1])


if __name__ == "__main__":
    unittest.main()
