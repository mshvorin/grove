"""Checks for setup, team sharing and the demo's guard rails. No app, network or account access."""
import importlib
import json
import os
import sys
import tempfile
import types
from pathlib import Path

import router
import share

HERE = Path(__file__).resolve().parent
STARTER = next(p for p in (HERE / "team.starter.json", HERE / "share" / "team.starter.json") if p.exists())
DEMO = next(p for p in (HERE / "demo", HERE / "share" / "demo") if (p / "demo.py").exists())


def fails(call, *args):
    try:
        call(*args)
    except ValueError:
        return True
    return False


with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    share.ROOT, router.DATA, share.ROLES = tmp, tmp / "data", tmp / "data" / "roles.json"
    share.fetch, share.drag_helper = lambda names: [], lambda: True
    accounts = [{"id": "codex-a", "provider": "codex"}, {"id": "claude-pro", "provider": "claude"}]
    router.config = lambda: {"accounts": accounts}
    (tmp / "team.starter.json").write_text(STARTER.read_text(encoding="utf-8"), encoding="utf-8")

    # First run: a home project and the whole team; a second run changes nothing.
    assert "treecko" in share.starter() and len(share.current()) == 8
    assert all(r["logins"] == ["codex-a", "claude-pro"] and r["project"] == "herdr-workspace" for r in share.current())
    before = share.ROLES.read_bytes()
    share.starter()
    assert share.ROLES.read_bytes() == before
    # Without a Claude login there is no dispatcher.
    share.ROLES.unlink()
    accounts.pop()
    share.starter()
    assert "dispatcher" not in {r["id"] for r in share.current()}

    # Export leaves out everything personal.
    roles = share.current()
    roles[0].update(session="SECRET-SESSION", prefer="t12", previous={"terminal": "t1"}, account="SECRET-ACCOUNT", project="SECRET-PROJECT")
    share.save(roles)
    out = Path(share.export(tmp / "team.json")["file"])
    text = out.read_text(encoding="utf-8")
    assert "SECRET" not in text and '"t12"' not in text
    assert {k for r in json.loads(text)["roles"] for k in r} == {"id", "title", "pokemon", "kind", "responsibilities"}

    # Import adds only what is new, keeps yours, and backs the old team up.
    team = json.loads(text)
    team["roles"].append({"id": "writer", "title": "Writer", "pokemon": "mew", "kind": "chat", "responsibilities": ["Writes notes"]})
    out.write_text(json.dumps(team), encoding="utf-8")
    result = share.import_team(out)
    assert result["added"] == ["Writer"] and "Lead" in result["skipped"]
    assert share.current()[0]["session"] == "SECRET-SESSION"
    assert list((tmp / "backup").glob("roles-*.json"))

    # A team without a lead can be added but cannot replace yours; words that look personal are pointed out.
    out.write_text(json.dumps({"format": share.FORMAT, "roles": [team["roles"][-1]]}), encoding="utf-8")
    assert fails(share.import_team, out, True) and any(r["id"] == "coordinator" for r in share.current())
    for words in ("Mail sam@example.com", r"Files in D:\\Work", "See https://example.com", "Account 791234567"):
        roles = share.current()
        roles[-1]["responsibilities"] = [words]
        share.save(roles)
        assert share.export(tmp / "again.json")["check"] == [roles[-1]["title"]], words

    # Builder and Designer are both chats: the role id decides, and an ordinary chat is never adopted.
    builder, designer = ({"id": x, "kind": "chat"} for x in ("builder", "designer"))
    assert router.holds(builder, {"herdr.role-id": "builder"}) and not router.holds(designer, {"herdr.role-id": "builder"})
    assert not router.holds(builder, {}) and router.holds({**builder, "prefer": "t9"}, {})

    # Files from other people are checked.
    good = team["roles"][-1]
    for bad in ({"id": "../x"}, {"id": "t12"}, {"pokemon": "../../etc"}, {"kind": "admin"}, {"kind": "coordinator"}, {"id": "coordinator"}, {"title": ""}, {"title": "x" * 99}, {"title": "a\x1b[2J"},
                {"responsibilities": "text"}, {"responsibilities": ["x" * 999]}, {"responsibilities": ["a\nb"]}):
        assert fails(share.clean, {**good, **bad}), bad
    for body in ("not json", "[]", '{"format":"other","roles":[]}', json.dumps({"format": share.FORMAT, "roles": [good, good]})):
        out.write_text(body, encoding="utf-8")
        assert fails(share.read_team, out), body

# Stopping the demo deletes nothing until its terminals are known to be gone.
with tempfile.TemporaryDirectory() as tmp:
    os.environ["GROVE_DEMO_DIR"] = str(Path(tmp) / "x")
    sys.path.insert(0, str(DEMO))
    import demo
    real_run = demo.subprocess.run
    demo.DEMO.mkdir()
    demo.programs = lambda: ("hc", "app")
    demo.core = lambda *a, **k: 1 / 0
    demo.stop()                            # no ownership file: nothing is even asked
    demo.OWNED.write_text("x", encoding="utf-8")

    def unreadable(_hc, *args, check=True):
        assert args[0] == "ls", "stopped without a confirmed empty list"
        raise RuntimeError("unreadable")

    empty = lambda _hc, *args, check=True: {"terminals": []}
    def says(status):
        """The window is closed; the session answers like this."""
        return lambda argv, **k: types.SimpleNamespace(returncode=1, stdout=status if argv[0] == "hc" else "", stderr="no Herdr window at x")

    demo.time = types.SimpleNamespace(sleep=lambda _s: None)
    answer = lambda code, words: lambda *a, **k: types.SimpleNamespace(returncode=code, stderr=words, stdout="")
    try:   # window still open; its state unknown; closed but the terminals cannot be listed
        for run, core in ((answer(0, ""), lambda *a, **k: 1 / 0), (answer(1, "timed out"), lambda *a, **k: 1 / 0), (says('{"pid": 1}'), unreadable),
                          (says(""), empty), (says('{"error": {"kind": "timeout"}}'), empty), (says('{"pid": 1}'), empty)):   # unknown session; one that will not stop
            demo.subprocess.run, demo.core = run, core
            try:
                demo.stop()
                raise AssertionError("must not finish")
            except RuntimeError:
                assert demo.OWNED.exists()
        demo.subprocess.run = says('{"error": {"kind": "unavailable"}}')
        demo.stop()
        assert not demo.DEMO.exists()   # everything confirmed: now it is deleted
    finally:
        demo.subprocess.run = real_run
    first = demo.SESSION
    os.environ["GROVE_DEMO_DIR"] = str(Path(tmp) / "y")
    assert importlib.reload(demo).SESSION != first

# The demo may only read samples: every command that signs in, sends or launches is refused.
source = (DEMO / "router.py").read_text(encoding="utf-8")
allowed = eval(source.split("ALLOWED = ")[1].splitlines()[0])
assert not allowed & {"login", "launch", "coordinator", "send", "delegate", "wake", "agentify", "resume", "resume-run", "switch", "switch-provider", "queue-chat", "queue-image", "open", "account"}
scenes = json.loads((DEMO / "scenes.json").read_text(encoding="utf-8"))
assert set(scenes["agents"]) == {r["id"] for r in share.read_team(STARTER)}
assert all(a["email"].endswith("@example.com") for a in scenes["accounts"])
print("Setup, team sharing and demo checks passed.")
