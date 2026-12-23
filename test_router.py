"""Run: python test_router.py  (stdlib only; no network, no LLM turns, no credentials read)."""
import os
import io
import json
import time
import tempfile
import unittest
from unittest import mock

import router

NOW = 1_000_000.0


def acct(id, remaining, **kw):
    return {"id": id, "provider": "codex", "authenticated": True, "remaining": remaining, **kw}


class RouterContract(unittest.TestCase):
    def test_long_assignment_preserves_exact_brief_without_collapsed_paste(self):
        with tempfile.TemporaryDirectory() as folder, \
             mock.patch.object(router, "DATA", router.Path(folder)), \
             mock.patch.object(router, "role_memory", return_value="Role. "):
            self.assertEqual(router.assignment_text("dashboard", "Check"), "Role. Check")
            body = "White glyphs. " * 100
            pointer = router.assignment_text("dashboard", body)
            self.assertLess(len(pointer), 800)
            path = router.Path(pointer.split(": ", 1)[1])
            self.assertEqual(path.read_text(encoding="utf-8"), "Role. " + body)

    def test_wake_resumes_saved_role_instead_of_starting_new_chat(self):
        role = dict(id="dashboard", session="saved", logins=["codex-a", "codex-b"])
        owner = {"address": "t51", "labels": {"herdr.account": "claude-pro"}}
        with mock.patch.dict(os.environ, HC_TERMINAL_ID="t51"), \
             mock.patch.object(router, "message_target", side_effect=[owner, router.SleepingRole()]), \
             mock.patch.object(router, "read_json", return_value={"roles": [role]}), \
             mock.patch.object(router, "save_json"), \
             mock.patch.object(router, "refresh", return_value={"accounts": [acct("codex-a", 95), acct("codex-b", 60)], "reservePercent": 20}), \
             mock.patch.object(router, "codex_sessions", return_value=[{"id":"saved","account":"codex-b"}]), \
             mock.patch.object(router, "resume_chat", return_value={"terminal":"new"}) as resume, \
             mock.patch.object(router, "hc", return_value={"state":"live","status":{"state":"idle"}}):
            self.assertEqual(router.wake_role("dashboard"), "new")
            resume.assert_called_once_with("saved", "codex-b")

    def test_manual_wake_resumes_without_dispatcher(self):
        role = dict(id="scrapers", kind="chat", session="saved", logins=["codex-b"])
        with mock.patch.dict(os.environ, HC_TERMINAL_ID=""), \
             mock.patch.object(router, "message_target", side_effect=router.SleepingRole()) as target, \
             mock.patch.object(router, "read_json", return_value={"roles": [role]}), \
             mock.patch.object(router, "save_json"), \
             mock.patch.object(router, "refresh", return_value={
                 "accounts": [acct("codex-b", 60)], "reservePercent": 20}), \
             mock.patch.object(router, "codex_sessions", return_value=[{"id": "saved", "account": "codex-b"}]), \
             mock.patch.object(router, "resume_chat", return_value={"terminal": "new"}) as resume, \
             mock.patch.object(router, "hc", return_value={"state": "live", "status": {"state": "idle"}}):
            self.assertEqual(router.wake_role("scrapers", manual=True), "new")
            target.assert_called_once_with("scrapers")
            resume.assert_called_once_with("saved", "codex-b")

    def test_named_send_wakes_once_and_only_when_asleep(self):
        with mock.patch.object(router, "wake_role") as wake, \
             mock.patch.object(router, "send_message", side_effect=[
                 router.SleepingRole(), {"started": True}, RuntimeError("busy"),
                 RuntimeError("ambiguous"), {"started": True}]) as send:
            self.assertTrue(router.send_assignment("dispatcher", "brief")["started"])
            for reason in ("busy", "ambiguous"):
                with self.assertRaisesRegex(RuntimeError, reason):
                    router.send_assignment("dispatcher", "brief")
            self.assertTrue(router.send_assignment("t9", "direct")["started"])
            wake.assert_called_once_with("dispatcher")
            self.assertEqual(send.call_count, 5)

    def test_send_queues_when_not_ready_and_keeps_reserve(self):
        dest = {"address": "t9", "pid": 1, "state": "live", "status": {"state": "working"}, "labels": {}}
        with tempfile.TemporaryDirectory() as folder, \
             mock.patch.object(router, "DATA", router.Path(folder)), \
             mock.patch.object(router, "role_memory", return_value="Role. "), \
             mock.patch.object(router, "message_target", return_value=dest):
            result = router.send_assignment("dashboard", "brief")
            self.assertEqual((result["started"], result["queued"]), (False, True))
            router.drain_images()
            path = router.Path(folder) / "image-queue.json"
            self.assertEqual(router.read_json(path)[0]["status"], "pending")
            dest["status"] = {"state": "idle"}
            with mock.patch.object(router, "send_message", return_value={"started": True}) as send:
                router.drain_images(); router.drain_images()
            send.assert_called_once()
            self.assertEqual(send.call_args.args[:2], ("t9", "Role. brief"))
            self.assertNotIn("grove_chat", send.call_args.kwargs)
            self.assertEqual(router.read_json(path)[0]["status"], "sent")

    def test_dashboard_wake_is_dispatcher_owned_and_project_scoped(self):
        role = dict(id="dashboard", kind="chat", project="p", prefer="old", title="Dashboard",
                    pokemon="smeargle", logins=["codex-a", "claude-pro"])
        owner = {"address": "t51", "labels": {"herdr.account": "claude-pro"}}
        ready = {"state": "live", "status": {"state": "done"}, "turn": 1}
        with mock.patch.dict(os.environ, HC_TERMINAL_ID="t51"), \
             mock.patch.object(router, "message_target", side_effect=[owner, router.SleepingRole(), owner, {**owner, "address": "t50"},
                                                                        owner, {**owner, "address": "t50"}, "reused"]), \
             mock.patch.object(router, "read_json", return_value={"roles": [role]}), \
             mock.patch.object(router, "save_json"), mock.patch.object(router, "bind_session") as bind, \
             mock.patch.object(router, "config", return_value={"python": "python"}), \
             mock.patch.object(router, "refresh", return_value={"accounts": [acct("codex-a", 70)], "reservePercent": 20}), \
             mock.patch.object(router, "project", return_value={"path": "dashboard-root"}), \
             mock.patch.object(router, "hc", side_effect=[{"address": "new"}, ready]) as hc:
            self.assertEqual(router.wake_role("dashboard"), "new")
            argv = hc.call_args_list[0].args
            self.assertEqual(argv[argv.index("--cwd")+1], "dashboard-root")
            self.assertEqual(role["prefer"], "new")
            self.assertEqual(role["previous"]["terminal"], "old")
            bind.assert_called_once()
            os.environ["HC_TERMINAL_ID"] = "other"
            with self.assertRaisesRegex(RuntimeError, "current dispatcher or coordinator"):
                router.wake_role("dashboard")
            os.environ["HC_TERMINAL_ID"] = "t50"  # The interpreter may assign and wake directly.
            with self.assertRaises(TypeError):  # Reached the role lookup, past the caller check.
                router.wake_role("dashboard")

    def test_agentify_ignores_restored_shell_and_reuses_awake_chat(self):
        shell = dict(address="t1", state="live", agent="powershell.exe")
        awake = dict(address="t2", state="live", agent="codex")
        roles = {"roles": [{"id": "coordinator", "session": "saved"}]}
        with mock.patch.object(router, "read_json", return_value=roles), \
             mock.patch.object(router, "hc", side_effect=[
                 {"terminals": [shell]}, {"state": "live", "status": {"app": "codex"}},
                 {"terminals": [shell, awake]}]), \
             mock.patch.object(router, "resume_chat", return_value={"terminal": "t2"}) as resume:
            self.assertEqual(router.agentify()["terminal"], "t2")
            self.assertTrue(router.agentify()["reused"])
            resume.assert_called_once_with("saved")

    def test_switch_cli_emits_one_json_response(self):
        import sys
        from contextlib import redirect_stdout

        for args, name, response in [
            (["switch-provider", "t4f", "codex-a"], "switch_provider", {"message": "queued", "queued": True}),
            (["switch", "coordinator", "codex-a"], "switch_login", "queued"),
        ]:
            with self.subTest(command=args[0]), mock.patch.object(sys, "argv", ["router.py", *args]), \
                 mock.patch.object(router, name, return_value=response), redirect_stdout(io.StringIO()) as output:
                router.main()
                self.assertEqual(json.loads(output.getvalue()), response if isinstance(response, dict) else {"message": response})

    def test_held_text_does_not_block_image_to_current_login(self):
        import tempfile
        from pathlib import Path

        dest = {"address": "t4f", "pid": 42, "state": "live", "status": {"state": "idle"},
                "labels": {"herdr.account": "codex-b"}}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(router, "DATA", Path(tmp)), \
             mock.patch.object(router, "message_target", return_value=dest):
            asset = Path(tmp) / "test.png"
            asset.write_bytes(b"test image")
            held = router.enqueue_image("t4f", None, "Original text", "held-text", grove_chat=True)
            duplicate = router.enqueue_image("t4f", None, "Original text", "duplicate-text", grove_chat=True)
            stale = router.enqueue_image("t4f", str(asset), "Old login", "stale-image")
            image = router.enqueue_image("t4f", str(asset), "New image", "fresh-image")
            held.update(status="held", hold="uncertain")
            stale["binding"]["labels"]["herdr.account"] = "codex-c"
            path = Path(tmp) / "image-queue.json"
            router.save_json(path, [held, duplicate, stale, image])

            def send(target, message, claim):
                claim(dest)
                self.assertIn("New image", message)
                return {"terminal": target, "started": True}

            with mock.patch.object(router, "send_message", side_effect=send) as delivery:
                router.drain_images()
                router.drain_images()
                delivery.assert_called_once()
            queue = router.read_json(path)
            self.assertEqual([item["status"] for item in queue], ["held", "pending", "held", "sent"])
            self.assertEqual(queue[2]["hold"], "target")

    def test_reconcile_queue_requires_exact_later_input_on_original_chat(self):
        terminal = {"address": "t4f", "state": "live", "pid": 42, "labels": {"herdr.session": "session"}}
        item = {"target": "t4f", "transport": router.IMAGE_TRANSPORT, "binding": router.image_binding(terminal),
                "status": "held", "hold": "uncertain", "note": "Do this once", "attemptedAt": 20}
        row = {"role": "user", "text": item["note"], "timestamp": "1970-01-01T00:00:19Z"}
        with mock.patch.object(router, "message_target", return_value=terminal), \
             mock.patch.object(router, "transcript_for", return_value={"messages": [row]}):
            self.assertFalse(router.reconcile_queued_turn(item))
            row.update(timestamp="1970-01-01T00:00:21Z", text="Do this once, then again")
            self.assertFalse(router.reconcile_queued_turn(item))
            row["text"] = '<hc from="grove">Do this once</hc>'
            terminal["pid"] = 43
            self.assertFalse(router.reconcile_queued_turn(item))
            terminal["pid"] = 42
            self.assertTrue(router.reconcile_queued_turn(item))
        self.assertEqual(item["status"], "sent")
        self.assertNotIn("hold", item)

    @unittest.skipUnless((router.ROOT / "vault" / "Roles").is_dir(), "needs this workspace's role notes")
    def test_named_roles_have_distinct_obsidian_notes(self):
        roles = router.read_json(router.DATA / "roles.json")["roles"]
        prompts = [router.role_memory(role["id"]) for role in roles]
        self.assertTrue(all(prompts))
        self.assertEqual(len(set(prompts)), len(roles))
        self.assertEqual(router.role_memory("chat"), "")
        self.assertEqual(router.role_memory("worker"), "")

    def test_random_companion_prefers_unbuilt_and_falls_back_without_duplicates(self):
        import sys
        import tempfile
        from pathlib import Path
        from types import SimpleNamespace

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("mascot/library", "data"):
                (root / name).mkdir(parents=True)
            known = ["assigned", "spare"]
            router.save_json(root / "mascot/library/library.json", {"species": [{"id": sid} for sid in known]})
            dex = SimpleNamespace(downloaded=lambda: set(known),
                                  dex=lambda: [{"id": sid} for sid in [*known, "unbuilt"]])
            with mock.patch.dict(sys.modules, {"add_pokemon": dex}), \
                 mock.patch.object(router, "ROOT", root), mock.patch.object(router, "DATA", root / "data"), \
                 mock.patch.object(router, "ensure_species", side_effect=["unbuilt", OSError("offline")]) as ensure:
                self.assertEqual(router.random_companion(["assigned"]), {"id": "unbuilt", "downloaded": True})
                self.assertEqual(router.random_companion(["assigned"]),
                                 {"id": "spare", "downloaded": False, "fallback": True})
            self.assertEqual(ensure.call_args_list, [mock.call("unbuilt"), mock.call("unbuilt")])

            dex.downloaded = lambda: {*known, "unbuilt"}
            dex.entry_path = lambda sid: root / (sid + ".json")
            for sid, names in {"spare": ["Normal", "Normal^"], "unbuilt": ["Happy^", "Joyous"]}.items():
                router.save_json(dex.entry_path(sid), {"portraits": [{"name": n} for n in names]})
            with mock.patch.dict(sys.modules, {"add_pokemon": dex}), \
                 mock.patch.object(router, "ROOT", root), mock.patch.object(router, "DATA", root / "data"), \
                 mock.patch.object(router, "ensure_species", side_effect=lambda sid: sid):
                pick = router.random_companion(["assigned"], "Happy")
                self.assertEqual((pick["id"], pick["face"]), ("unbuilt", "Joyous"))

    def test_image_queue_owned_pair_busy_idle_once_and_legacy_untouched(self):
        import tempfile
        from pathlib import Path
        dest = {"address": "t-test", "pid": 9, "created_ms": 10, "turn": 1, "state": "live",
                "status": {"state": "working"}, "labels": {"herdr.account": "codex-a"}}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(router, "DATA", Path(tmp)), \
             mock.patch.object(router, "message_target", return_value=dest):
            src = Path(tmp) / "test.png"; src.write_bytes(b"owned-image")
            path = Path(tmp) / "image-queue.json"
            legacy = {"id": "legacy-id", "target": "old", "status": "pending", "note": "do not replay"}
            router.save_json(path, [legacy])
            item = router.enqueue_image("t-test", str(src), "paired note", "test-request-01")
            self.assertEqual(router.enqueue_image("t-test", str(src), "paired note", item["id"]), item)
            src.write_bytes(b"replacement")
            def send(target, message, claim):
                claim(dest)
                self.assertIn("paired note", message)
                self.assertIn("Inspect the image", message)
                self.assertIn(item["image"], message)
                self.assertEqual(Path(item["image"]).read_bytes(), b"owned-image")
                return {"started": True, "terminal": target, "turn": 2}
            with mock.patch.object(router, "send_message", side_effect=send) as send_mock:
                router.drain_images(); send_mock.assert_not_called()
                dest["status"]["state"] = "idle"
                router.drain_images(); router.drain_images()
                self.assertEqual(send_mock.call_count, 1)
            queue = router.read_json(path)
            self.assertEqual(queue[0], legacy)
            self.assertEqual(queue[1]["status"], "sent")
            self.assertTrue(queue[1]["receipt"]["started"])

    def test_image_queue_uncertainty_dead_target_and_recovery(self):
        import tempfile
        from pathlib import Path
        dest = {"address": "test", "pid": 9, "turn": 1, "state": "live", "status": {"state": "idle"}}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(router, "DATA", Path(tmp)):
            path = Path(tmp) / "image-queue.json"
            def item(id, target):
                d = {**dest, "address": target}
                asset = Path(tmp) / (id + ".png"); asset.write_bytes(b"bytes")
                return {"id": id, "target": target, "binding": router.image_binding(d), "image": str(asset),
                        "note": id, "status": "pending", "transport": "guarded-path-v2"}
            queue = [item("dead", "gone"), item("uncertain", "uncertain"), item("next", "uncertain"), item("ok", "ok")]
            router.save_json(path, queue)
            def target(address):
                if address == "gone": raise RuntimeError("no terminal")
                return {**dest, "address": address}
            def send(address, message, claim):
                claim(target(address))
                if address == "uncertain": raise RuntimeError("no receipt")
                return {"started": True, "turn": 2, "terminal": address}
            with mock.patch.object(router, "message_target", side_effect=target), \
                 mock.patch.object(router, "send_message", side_effect=send) as sent:
                router.drain_images(); router.drain_images()
                self.assertEqual(sent.call_count, 2)
            queue = router.read_json(path)
            self.assertEqual([i["status"] for i in queue], ["held", "held", "pending", "sent"])
            with self.assertRaisesRegex(ValueError, "uncertain"):
                router.image_queue_action("resume", "uncertain")
            with mock.patch.object(router, "message_target", return_value={**dest, "address": "gone"}):
                router.image_queue_action("resume", "dead")
            self.assertEqual(router.read_json(path)[0]["status"], "pending")
            queue = router.read_json(path); queue[0]["status"] = "dispatching"; router.save_json(path, queue)
            self.assertEqual(router.image_queue()[0]["status"], "held")
            self.assertEqual(router.read_json(path)[0]["status"], "dispatching")

    def test_image_queue_draft_and_approval_do_not_send(self):
        import tempfile
        from pathlib import Path
        dest = {"address": "test", "pid": 8, "state": "live", "status": {"state": "blocked"}}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(router, "DATA", Path(tmp)), \
             mock.patch.object(router, "message_target", return_value=dest):
            asset = Path(tmp) / "a.png"; asset.write_bytes(b"a")
            item = router.enqueue_image("test", str(asset), "note", "request-guard")
            with mock.patch.object(router, "send_message", side_effect=RuntimeError("may have a draft or dialog")) as send:
                router.drain_images(); send.assert_not_called()
                dest["status"]["state"] = "idle"
                router.drain_images()
            saved = router.read_json(Path(tmp) / "image-queue.json")[0]
            self.assertEqual(saved["status"], "pending")
            self.assertNotIn("attemptedAt", saved)

    def test_account_identity_and_partial_claude_quota(self):
        old = {"authenticated": True, "email": "person@example.test", "plan": "max", "quotaAt": NOW - 400,
               "windows": [{"name": "seven_day", "minutes": 10080, "used": 80, "resetsAt": NOW + 500}]}
        payload = {"rate_limits": {"five_hour": {"used_percentage": 0, "resets_at": NOW + 1000}}}
        saved = []
        cfg = router.config()
        with mock.patch.object(router, "config", return_value=cfg), \
             mock.patch.object(router, "read_json", side_effect=lambda *a: saved[-1] if saved else old), \
             mock.patch.object(router, "save_json", side_effect=lambda p, v: saved.append(v)), \
             mock.patch.object(router.time, "time", return_value=NOW) as clock, \
             mock.patch("sys.stdin", io.StringIO(json.dumps(payload))), mock.patch("sys.stdout", io.StringIO()):
            router.statusline("claude-pro")
            value = saved[-1]
            self.assertEqual((value["email"], value["plan"], value["authenticated"]),
                             (old["email"], "max", True))
            self.assertEqual(value["windows"][0]["used"], 0)
            self.assertIsNone(router.remaining(value, NOW, 300))  # Missing weekly reading remains stale.
            with mock.patch("sys.stdin", io.StringIO(json.dumps({"rate_limits": {"seven_day": {
                    "used_percentage": 10, "resets_at": NOW + 2000}}}))):
                router.statusline("claude-pro")
            self.assertEqual(router.remaining(saved[-1], NOW, 300), 90)
            with mock.patch("sys.stdin", io.StringIO('{}')):
                router.statusline("claude-pro")
            self.assertEqual(len(saved), 2)  # No quota payload cannot freshen anything.
            clock.return_value = NOW + 50
            a = {"id": "claude-pro", "provider": "claude"}
            with mock.patch.object(router, "environment", return_value={}), \
                 mock.patch.object(router, "run", return_value=mock.Mock(stdout=json.dumps({
                     "loggedIn": True, "authMethod": "claude.ai", "email": old["email"], "subscriptionType": "max"}))):
                value = router.refresh_one(a)
                self.assertEqual(value["quotaAt"], NOW)
                self.assertEqual(value["windows"], saved[-2]["windows"])
                self.assertEqual(value["email"], old["email"])
            with mock.patch.object(router, "environment", return_value={}), \
                 mock.patch.object(router, "run", return_value=mock.Mock(stdout=json.dumps({
                     "loggedIn": True, "authMethod": "claude.ai", "email": "other@example.test"}))):
                value = router.refresh_one(a)
                self.assertEqual(value["windows"], [])
                self.assertNotIn("quotaAt", value)

    def test_codex_probe_retains_official_email(self):
        responses = [{"id": 1, "result": {}}, {"id": 2, "result": {"account": {
            "type": "chatgpt", "email": "codex@example.test", "planType": "plus"}}},
            {"id": 3, "result": {"rateLimits": {"primary": {"usedPercent": 15}}}}]
        process = mock.Mock(stdin=io.StringIO(), stdout=io.StringIO('\n'.join(map(json.dumps, responses))))
        with mock.patch.object(router.subprocess, "Popen", return_value=process), \
             mock.patch.object(router, "environment", return_value={}):
            self.assertEqual(router.probe_codex({})["email"], "codex@example.test")

    def test_quota_semantics(self):
        w = lambda used, resets=NOW + 1000: {"used": used, "resetsAt": resets}
        fresh = {"quotaAt": NOW - 10, "windows": [w(30), w(80)]}
        self.assertEqual(router.remaining(fresh, NOW, 300), 20)             # tightest window wins
        self.assertIsNone(router.remaining({**fresh, "quotaAt": NOW - 999}, NOW, 300))  # stale = unknown
        self.assertIsNone(router.remaining({"quotaAt": NOW, "windows": [w(10, NOW - 1)]}, NOW, 300))  # reset passed
        self.assertIsNone(router.remaining({"quotaAt": NOW, "windows": []}, NOW, 300))
        self.assertEqual(router.remaining({"quotaAt": NOW, "windows": [w(120)]}, NOW, 300), 0)  # clamped

    def test_chooser_requires_ready_capacity_and_login(self):
        pool = [acct("jj", 100, ready=False), acct("a", 1), acct("b", 40, duplicate=True),
                acct("c", 50, limited=True), acct("d", None, authenticated=False), acct("ok", 35)]
        self.assertEqual(router.choose(pool, "coding", 20)["id"], "ok")   # not-ready JJ never wins, even at 100%
        with self.assertRaises(RuntimeError):
            router.choose(pool, "coding", 20, exclude={"ok"})
        # unknown quota is allowed only when nothing with known headroom exists
        self.assertEqual(router.choose([acct("u", None), acct("k", 60)], "coding", 20)["id"], "k")

    def test_last_resort_preserves_primary_selection_and_eligibility(self):
        c = acct("codex-c", 100, lastResort=True)
        for primary in (acct("codex-a", 21), acct("codex-b", 35), acct("codex-a", None)):
            self.assertEqual(router.choose([c, primary], "coding", 20)["id"], primary["id"])
        self.assertEqual(router.choose([c, acct("codex-a", 30), acct("codex-b", 50)], "coding", 20)["id"], "codex-b")
        for unavailable in ({"authenticated": False}, {"remaining": 20}, {"ready": False},
                            {"duplicate": True}, {"probeError": "offline"}, {"limited": True}):
            with self.subTest(unavailable=unavailable):
                primary = [{**acct(id, 60), **unavailable} for id in ("codex-a", "codex-b")]
                self.assertEqual(router.choose([*primary, c], "coding", 20)["id"], "codex-c")
                with self.assertRaises(RuntimeError):
                    router.choose([*primary, {**c, **unavailable}], "coding", 20)
        self.assertEqual(router.choose([acct("codex-a", 40), c], "coding", 20, {"codex-a"})["id"], "codex-c")
        # Explicit recipients pass only their account, so the fallback flag cannot reroute them.
        self.assertEqual(router.choose([c], "coding", 20)["id"], "codex-c")
        self.assertEqual(router.replacement_account([acct("old", 0), c, acct("codex-b", 30)], "old", 20)["id"], "codex-b")

    @unittest.skipUnless(any(a["id"] == "codex-c" for a in (router.config() or {}).get("accounts", [])), "needs a last-resort login named codex-c")
    def test_last_resort_snapshot_flag_and_duplicate_identity(self):
        cfg = router.config()
        self.assertEqual([a["id"] for a in cfg["accounts"] if a.get("lastResort")], ["codex-c"])
        def read(path, default=None):
            if path.parent == router.DATA / "usage":
                return {"authenticated": True, "identity": "same-login"}
            return default
        with mock.patch.object(router, "config", return_value=cfg), mock.patch.object(router, "read_json", side_effect=read), \
             mock.patch.object(router, "execution", return_value={}), mock.patch.object(router, "mascot_file"):
            accounts = router.snapshot()["accounts"]
        self.assertTrue(next(a for a in accounts if a["id"] == "codex-c")["lastResort"])
        self.assertEqual(sum(not a["duplicate"] for a in accounts), 1)
        self.assertEqual([a["id"] for a in accounts if not a["lastResort"]],
                         [a["id"] for a in cfg["accounts"] if a["id"] != "codex-c"])

    @unittest.skipUnless(any(a["id"] == "codex-c" for a in (router.config() or {}).get("accounts", [])), "needs a last-resort login named codex-c")
    def test_explicit_last_resort_delegate_remains_exact(self):
        from contextlib import nullcontext
        from types import SimpleNamespace
        cfg = router.config()
        args = SimpleNamespace(account="codex-c", brief=__file__, kind="coding", project="p", write=False, model=None)
        with mock.patch.dict(os.environ, {"HERDR_ROLE": "dispatcher", "HERDR_ACCOUNT": "claude-pro"}), \
             mock.patch.object(router, "locked", return_value=nullcontext()), \
             mock.patch.object(router, "core_terminals", return_value=[]), \
             mock.patch.object(router, "refresh", return_value={"accounts": [acct("codex-a", 40), acct("codex-c", 100, lastResort=True)]}), \
             mock.patch.object(router, "project", return_value={"path": str(router.ROOT)}), \
             mock.patch.object(router, "choose", side_effect=AssertionError("Explicit account must bypass automatic choice")), \
             mock.patch.object(router, "run", return_value=mock.Mock(stdout='{"address":"fake-terminal"}')) as run:
            result = router.delegate(args)
        self.assertEqual(result["account"], "codex-c")
        self.assertIn("herdr.account=codex-c", run.call_args.args[0])
        self.assertIn(cfg["python"], run.call_args.args[0])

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

    @unittest.skipUnless((router.ROOT / "vault" / "Roles").is_dir(), "needs this workspace's role notes")
    def test_tester_and_decisions_launch_with_role_notes(self):
        for role, note in (("tester", "Tester.md"), ("decisions", "Decisions.md"), ("reviewer", "Reviewer.md")):
            argv = ["router.py", "launch", "codex-a", "--role", role]
            with self.subTest(role=role), mock.patch("sys.argv", argv), \
                 mock.patch.object(router, "launch", return_value=0) as launch:
                with self.assertRaises(SystemExit) as exit_context:
                    router.main()
                self.assertEqual(exit_context.exception.code, 0)
                self.assertEqual(launch.call_args.args[:3], ("codex-a", "herdr-workspace", role))
                prompt = router.prompt_for("herdr-workspace", role)
                self.assertIn(note, prompt)
                self.assertIn("Do not delegate, start agents, or start work without an assignment.", prompt)

    def test_tester_role_resolves_alongside_direct_terminal_address(self):
        terminal = {"address": "t4y", "state": "live", "status": {"state": "idle"},
                    "labels": {"herdr.project": "herdr-workspace", "herdr.role": "tester"}}
        with mock.patch.object(router, "core_terminals", return_value=[terminal]), \
             mock.patch.object(router, "hc", return_value=terminal) as hc:
            self.assertEqual(router.message_target("tester"), terminal)
            hc.assert_called_once_with("get", "t4y", "--json")
            self.assertEqual(router.message_target("t4y"), terminal)

    def test_detached_launch_does_not_relabel_dispatcher(self):
        dispatcher = {"labels": {"herdr.role": "dispatcher"}}
        with mock.patch.dict(os.environ, HC_TERMINAL_ID="t2r"), \
             mock.patch.object(router, "hc", return_value=dispatcher) as hc, \
             mock.patch.object(router, "project", return_value={"path": str(router.ROOT)}), \
             mock.patch.object(router, "execution_ready", return_value=True), \
             mock.patch.object(router, "refresh_one", return_value={"authenticated": True}), \
             mock.patch.object(router, "launch_command", return_value=["codex"]), \
             mock.patch.object(router.subprocess, "call", return_value=0):
            self.assertEqual(router.launch("codex-a", "herdr-workspace", "tester"), 0)
            hc.assert_called_once_with("get", "t2r", "--json")

    def test_worker_prompt_points_at_worktree_not_project(self):
        project = {"name": "P", "path": "C:/proj"}
        with mock.patch.object(router, "project", return_value=project), \
             mock.patch.object(router, "session_dir", return_value=router.ROOT / "data"):
            text = router.prompt_for("x", "worker", "t", workdir="C:/proj-worktree")
        self.assertIn("C:/proj-worktree", text)
        self.assertIn("Do not start agents", text)
        self.assertNotIn("delegate command", text)       # workers get no delegation instructions

    def test_readiness_requires_native_sandbox_proof(self):
        with mock.patch.object(router, "execution", return_value={"jj": {"ready": False}}):
            self.assertFalse(router.execution_ready("jj"))
            self.assertTrue(router.execution_ready("other"))
        with mock.patch.object(router, "refresh_one", return_value={"authenticated": True}), \
             mock.patch.object(router, "run", return_value=mock.Mock(returncode=0, stdout="unrelated")) as run, \
             mock.patch.object(router, "save_json") as save:
            with self.assertRaises(RuntimeError):
                router.mark_ready("codex-b")
            self.assertIn("sandbox", run.call_args.args[0])
            self.assertIn("--no-daemon", run.call_args.args[0])
            save.assert_not_called()

    def test_only_claude_dispatches(self):
        with mock.patch.object(router, "project", return_value={"name": "P", "path": "C:/proj"}), \
             mock.patch.object(router, "session_dir", return_value=router.ROOT / "data"):
            self.assertIn("send dispatcher", router.prompt_for("x", "coordinator"))
            self.assertIn("send ROLE", router.prompt_for("x", "dispatcher"))
            self.assertIn("use your own subagents", router.prompt_for("x", "chat"))
        for role, account in [("worker", "codex-b"), ("coordinator", "codex-a"), ("dispatcher", "codex-a")]:
            with mock.patch.dict(os.environ, HERDR_ROLE=role, HERDR_ACCOUNT=account):
                with self.assertRaisesRegex(RuntimeError, "Only the Claude"):
                    router.delegate(None)
        with self.assertRaisesRegex(ValueError, "Claude Pro"):
            router.launch("codex-a", "x", "dispatcher")
        # The interpreter may run on Claude when the user selects it in Grove Chat (launch no longer forces Codex).

    def test_standard_speed_on_new_and_resumed_sessions(self):
        with mock.patch.object(router, "prompt_for", return_value="task"), \
             mock.patch.object(router.subprocess, "call", return_value=0) as call:
            new = router.launch_command(router.account("codex-a"), "x", "chat")
            router.resume_run("session", "codex-b")
            self.assertEqual(call.call_args.kwargs["env"]["CODEX_HOME"], router.account("codex-b")["home"])
            for cmd in (new, call.call_args.args[0]):
                self.assertIn("--no-daemon", cmd)
                self.assertIn('forced_login_method="chatgpt"', cmd)
                self.assertIn('service_tier="default"', cmd)
                self.assertEqual([cmd[i+1] for i, v in enumerate(cmd) if v == "--disable"], ["fast_mode", "ultrafast_mode"])

    def test_dispatch_sends_once_only_to_clean_available_terminal(self):
        dest = {"address": "t7", "pid": 777, "state": "live", "turn": 1, "labels": {"herdr.account": "a"},
                "status": {"app": "codex", "state": "idle"}}
        screen = {"text": "\u203a Ask Codex to do anything\n\n  GPT-6-Luna low \xb7 project"}
        snap = {"accounts": [acct("a", 30)], "reservePercent": 20}
        reply = {"started": True, "turn": 1}
        def core(action, *args):
            return {"get": dest, "read": screen, "send": reply}[action]
        with mock.patch.object(router, "hc", side_effect=core) as hc, \
             mock.patch.object(router, "refresh", return_value=snap), mock.patch.object(router, "snapshot", return_value=snap), \
             mock.patch.object(router, "locked"):
            self.assertTrue(router.send_message("t7", "hello")["started"])
            hc.assert_called_with("send", "--json", "--if", "idle", "t7", "hello")
            snap["accounts"][0]["remaining"] = 13
            self.assertTrue(router.send_message("t7", "hello", lambda _: None, grove_chat=True)["started"])
            snap["accounts"][0]["remaining"] = 30
            hc.reset_mock()
            reply["started"] = False
            with self.assertRaisesRegex(RuntimeError, "did not confirm"):
                router.send_message("t7", "hello")
            self.assertEqual([c.args[0] for c in hc.call_args_list].count("send"), 1)
            hc.reset_mock()
            empty = screen["text"]
            for state, text in (("blocked", empty), ("working", empty), ("idle", empty + "\n\u203a old draft"),
                                ("idle", empty.replace("low", "low fast")), ("idle", "\u203a [Pasted Content 200 chars]")):
                screen["text"] = text
                dest["status"]["state"] = state
                with self.assertRaises(RuntimeError):
                    router.send_message("t7", "hello")
            self.assertTrue(all(c.args[0] in ("get", "read") for c in hc.call_args_list))
            dest["status"] = {"app": "claude-code", "state": "done"}
            dest["labels"] = {"herdr.account": "claude-pro", "herdr.role": "dispatcher"}
            deadline = time.time() + 3600
            claude = acct("claude-pro", None, provider="claude", windows=[
                {"name": "five_hour", "used": 50, "resetsAt": deadline},
                {"name": "seven_day", "used": 87, "resetsAt": deadline},
            ])
            snap["accounts"] = [claude]
            screen["text"] = "\u2500\u2500\n\u276f\xa0"
            reply["started"] = True
            # The 20% assignment reserve is the five-hour window only: 13% weekly headroom still assigns.
            self.assertTrue(router.send_message("t7", "brief")["started"])
            claude["windows"][0]["used"] = 85
            with self.assertRaisesRegex(RuntimeError, "15% remaining"):
                router.send_message("t7", "brief")
            claude["windows"][0]["used"] = 50
            self.assertTrue(router.send_message("t7", "brief", lambda _: None, grove_chat=True)["started"])
            claude["windows"][1]["used"] = 100
            with self.assertRaisesRegex(RuntimeError, "usage limit"):
                router.send_message("t7", "brief", lambda _: None, grove_chat=True)
            claude["windows"][1]["resetsAt"] = time.time() - 1
            with self.assertRaisesRegex(RuntimeError, "usage is unknown"):
                router.send_message("t7", "brief", lambda _: None, grove_chat=True)
            claude["windows"][1].update(used=50, resetsAt=deadline)
            self.assertTrue(router.send_message("t7", "brief")["started"])
            screen["text"] += "existing draft"
            with self.assertRaisesRegex(RuntimeError, "draft"):
                router.send_message("t7", "brief")

    def test_stalled_paste_submits_only_exact_unchanged_idle_prompt(self):
        dest = {"address": "t7", "pid": 777, "state": "live", "turn": 1, "labels": {"herdr.session":"s"},
                "status": {"app": "codex", "state": "idle"}}
        ready = '\u203a <hc from="t1">Hello from\n  Claude</hc>\n\n  GPT-6-Luna low \xb7 project'
        for screen, state in [(ready.replace("Claude", "someone"), dest), (ready + "\n\u203a draft", dest),
                              (ready, dict(dest, pid=123)), (ready, dict(dest,turn=2)),
                              (ready, dict(dest,status={"app":"codex","state":"blocked"}))]:
            with mock.patch.object(router, "hc", side_effect=lambda cmd,*args: state if cmd=="get" else {"text":screen}) as mock_hc:
                self.assertFalse(router.submit_codex_draft(dest, "Hello from Claude"))
                self.assertFalse(any(c.args[0]=="keys" for c in mock_hc.call_args_list))
        with mock.patch.object(router, "hc", side_effect=[dest, {"text":ready}, dest, {"text":ready}, {}, dict(dest,status={"state":"working"})]) as mock_hc, mock.patch.object(router.time,"sleep"):
            self.assertTrue(router.submit_codex_draft(dest, "Hello from Claude"))
            self.assertEqual([c.args for c in mock_hc.call_args_list if c.args[0]=="keys"], [("keys","t7","enter")])
        narrow = '\u203a <hc from="t51 dispatcher">Read and\n  follow C:\n  \\Projects\\assignme\n  nt.md</\n  hc>\n\n\n  GPT-6.2-Sol medium \xb7 C:\n  \\Projects\\Dashboard \xb7 Read\n  project instructions'
        with mock.patch.object(router, "hc", side_effect=[dest, {"text":narrow}, dest, {"text":narrow}, {}, dict(dest,status={"state":"working"})]), mock.patch.object(router.time,"sleep"):
            self.assertTrue(router.submit_codex_draft(dest, r"Read and follow C:\Projects\assignment.md"))

    def test_handoff_requires_confirmed_alternate_codex_capacity(self):
        pools = [acct("b", 67), acct("c", 100, provider="claude"), acct("d", 90, duplicate=True)]
        for current in (acct("a", 20), acct("a", 0), acct("a", None, authenticated=False), acct("a", 50, limited=True)):
            self.assertEqual(router.replacement_account([current,*pools], "a", 20)["id"], "b")
        for current in (acct("a", 21), acct("a", None), acct("a", 0, probeError="offline"), acct("a",0,provider="claude")):
            self.assertIsNone(router.replacement_account([current,*pools], "a",20))
        with self.assertRaises(RuntimeError):
            router.replacement_account([acct("a", 0), acct("b", None)], "a",20)

    def test_supervisor_waits_for_empty_idle_prompt_and_can_return_after_reset(self):
        # Run each 30-second poll synchronously with fake children and a temporary handoff.
        import tempfile
        first, second, last = [mock.Mock() for _ in range(3)]
        for child in (first, second, last):
            child.poll.return_value = None
            child.wait.return_value = 0
        switches = []
        states = iter(["working", "blocked", "idle", "idle", "done", "done", "idle", "idle", "working"])
        clean = "\u203a Ask Codex to do anything\n\n  GPT-6-Luna low \xb7 project"
        screens = iter(["\u203a user draft\n\n  GPT-6-Luna low \xb7 project", clean, clean])
        def hc(cmd, address, *args):
            if cmd == "get":
                return {"status":{"state":next(states)}, "turn":1}
            if cmd == "read":
                return {"text":next(screens)}
            switches.append(args)
        def thread(target, daemon):
            return mock.Mock(start=target)
        def event():
            flag = mock.Mock()
            flag.is_set.return_value = False
            flag.wait.side_effect = [False]*5 + [True] if not switches else [False, True]
            return flag
        a, b = acct("a", 10, name="A"), acct("b", 80, name="B")
        back = acct("a", 75, name="A")
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(router,"session_dir",return_value=router.Path(tmp)), \
             mock.patch.object(router,"hc",side_effect=hc), mock.patch.object(router,"threading",Thread=thread,Event=event), \
             mock.patch.object(router.subprocess,"Popen",side_effect=[first,second,last]), \
             mock.patch.object(router,"refresh_one",return_value={"authenticated":True}), \
             mock.patch.object(router,"remaining",return_value=20), \
             mock.patch.object(router,"refresh",side_effect=[{"accounts":[a,b]},{"accounts":[a,b]},{"accounts":[back,b]}]), \
             mock.patch.object(router,"account",side_effect=[b,back]),mock.patch.object(router,"environment",return_value={}), \
             mock.patch.object(router,"launch_command"), mock.patch("builtins.print"):
            router.supervise_loop(a, {}, [], tmp, "coordinator","project","t7")
        self.assertEqual([x[0] for x in switches],["herdr.account=b","herdr.account=a"])
        first.terminate.assert_called_once()
        second.terminate.assert_called_once()
        last.terminate.assert_not_called()

    def test_role_handoff_starts_only_the_new_assignment(self):
        old = {"address":"t7","pid":4,"turn":1,"status":{"app":"codex","state":"idle"},
               "labels":{"herdr.role":"chat","herdr.project":"p","herdr.account":"a","herdr.session":"s1"}}
        role = {"id":"dashboard","kind":"chat","session":"s1","project":"p","pokemon":"smeargle","title":"Client dashboard"}
        def core(cmd, destination, *args):
            if cmd=="read": return {"text":"\u203a Ask Codex to do anything\n\n  GPT-6-Luna low \xb7 folder"}
            if cmd=="run": return {"address":"t8"}
            return old if destination=="t7" else {"created_ms":0,"status":{"state":"working"},"state":"live","turn":0}
        with mock.patch.object(router, "hc", side_effect=core) as hc, \
             mock.patch.object(router, "config", return_value={"python":"python"}), \
             mock.patch.object(router, "session_dir", return_value=router.ROOT), \
             mock.patch.object(router, "project", return_value={"path":"P"}), \
             mock.patch.object(router, "account", return_value={"home":"missing-profile"}), \
             mock.patch.object(router, "read_json", return_value={"roles":[role]}),mock.patch.object(router,"save_json"):
            result=router.handoff_assignment("dashboard",old,"b","do only this")
            self.assertTrue(result["started"])
            self.assertEqual(role["previous"]["session"],"s1")
            self.assertEqual(role["prefer"],"t8")
            calls=[c.args for c in hc.call_args_list if c.args[0] not in ("get","read")]
            self.assertEqual(len(calls),1)
            self.assertIn("herdr.account=b",calls[0])
            self.assertIn("do only this",calls[0][-1])
            self.assertNotIn("s1",calls[0][-1])

    def test_role_lookup_refuses_missing_and_ambiguous_owners(self):
        role = {"id": "scrapers", "project": "p", "kind": "chat"}
        live = [{"address": t, "state": "live", "status": "idle"} for t in ("t1", "t2")]
        def get(_, t, *_args):
            return {"address": t, "labels": {"herdr.project": "p", "herdr.role": "chat", "herdr.role-id": "scrapers"}}
        with mock.patch.object(router, "read_json", return_value={"roles": [role]}), \
             mock.patch.object(router, "hc", side_effect=get), mock.patch.object(router, "core_terminals", return_value=live):
            with self.assertRaisesRegex(RuntimeError, "2 live"):
                router.message_target("scrapers")
            role["prefer"] = "t3"
            with self.assertRaisesRegex(RuntimeError, "0 live"):
                router.message_target("scrapers")
            role["prefer"] = "t2"
            self.assertEqual(router.message_target("scrapers")["address"], "t2")

    def test_switch_finds_the_role_that_owns_an_unlabelled_pane(self):
        roles = [{"id": "builder", "kind": "chat", "project": "p", "logins": []}, {"id": "designer", "title": "Designer", "kind": "chat", "project": "p", "session": "s1", "logins": []}]
        pane = {"address": "t2", "state": "live", "status": {"state": "idle"}, "labels": {"herdr.project": "p", "herdr.role": "chat", "herdr.session": "s1"}}
        with mock.patch.object(router, "read_json", return_value={"roles": roles}), mock.patch.object(router, "hc", return_value=pane), \
             mock.patch.object(router, "core_terminals", return_value=[pane]):
            with self.assertRaisesRegex(ValueError, "Designer cannot run on codex-a"):   # past the ownership check
                router.switch_provider("t2", "codex-a")

    def test_role_resume_follows_session_and_ignores_a_parked_shell(self):
        sid = "00000000-1111-2222-3333-444444444444"
        chat = {"id": sid, "title": "Read project instructions", "account": "codex-a", "cwd": str(router.ROOT), "updated": "2026-12-15"}
        role = {"id": "grove-worker", "kind": "worker", "session": sid, "prefer": "t1", "project": "p"}
        terms = [{"agent": "powershell.exe", "state": "live", "address": "t1"}]
        actual_read = router.read_json
        def read(path, *args):
            return {"roles": [role]} if path == router.DATA / "roles.json" else actual_read(path, *args)
        with mock.patch.object(router, "codex_sessions", return_value=[chat, dict(chat, id="other")]), \
             mock.patch.object(router, "read_json", side_effect=read), mock.patch.object(router, "project", return_value={"id": "p"}), \
             mock.patch.object(router, "core_terminals", return_value=terms), mock.patch.object(router, "run") as run, \
             mock.patch.object(router, "hc", return_value={"labels": {"herdr.session": sid, "herdr.account": "codex-a"}}):
            run.return_value.stdout = '{"address":"t8"}'
            self.assertIn("ambiguous", router.resume_chat(chat["title"]))
            self.assertFalse(router.resume_chat("grove-worker")["reused"])
            cmd = run.call_args.args[0]
            for flag in ("--keep", "herdr.role=worker", "herdr.project=p", "herdr.session=" + sid, "resume-run"):
                self.assertIn(flag, cmd)
            self.assertNotIn("--task", cmd)
            terms.append({"agent": "codex", "state": "live", "address": "t8"})
            self.assertTrue(router.resume_chat("grove-worker")["reused"])
            run.assert_called_once()

    def test_codex_roles_use_current_defaults_and_bookkeeping_still_waits(self):
        a = next(x for x in router.config()["accounts"] if x["provider"] == "codex")
        with mock.patch.object(router, "project", return_value={"name": "P", "path": "C:/proj"}), \
             mock.patch.object(router, "session_dir", return_value=router.ROOT / "data"):
            for role in ("deliverables", "backlog", "worker", "coordinator", "chat"):
                command = router.launch_command(a, "x", role)
                self.assertEqual(command[command.index("-m") + 1], "gpt-6.2-sol")
                self.assertIn('model_reasoning_effort="medium"', command)
                self.assertIn('service_tier="default"', command)
                if role in ("deliverables", "backlog"):
                    self.assertIn("Do not delegate, start agents, or start work yourself", command[-1])
                    self.assertIn("Never edit project code", command[-1])
                    self.assertNotIn("runner delegate command", command[-1])
            explicit = router.launch_command(a, "x", "worker", model="chosen-model")
            self.assertEqual(explicit[explicit.index("-m") + 1], "chosen-model")

    def test_resume_overrides_saved_model_and_effort_without_starting_a_process(self):
        cfg = router.config()
        for a in (a for a in cfg["accounts"] if a["provider"] == "codex"):
            with mock.patch.object(router, "config", return_value=cfg), \
                 mock.patch.object(router, "environment", return_value={}), \
                 mock.patch.object(router, "read_json", return_value={"roles": []}), \
                 mock.patch.object(router.subprocess, "call", return_value=0) as call:
                router.resume_run("saved-session", a["id"])
            cmd = call.call_args.args[0]
            self.assertEqual(cmd[cmd.index("-m") + 1], "gpt-6.2-sol")
            self.assertIn('model_reasoning_effort="medium"', cmd)
            self.assertEqual(cmd[cmd.index("resume") + 1], "saved-session")
            self.assertIn('service_tier="default"', cmd)

    def test_account_defaults_and_explicit_model(self):
        cfg = router.config()
        with mock.patch.object(router, "config", return_value={**cfg, "accounts": []}), \
             mock.patch.object(router, "save_json") as save:
            router.account_add("codex")
            self.assertEqual(save.call_args.args[1]["accounts"][-1]["model"], "gpt-6.2-sol")
            router.account_add("codex", model="explicit-model")
            self.assertEqual(save.call_args.args[1]["accounts"][-1]["model"], "explicit-model")


if __name__ == "__main__":
    unittest.main()
