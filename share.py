"""Setting Grove up on another PC and sharing a team.

    python router.py doctor                       # what is installed, what is missing and how to fix it
    python router.py team export [file]           # save your roles to a file you can send to someone
    python router.py team import file [--replace] # add the roles from a file (yours are kept unless --replace)
    python router.py role list
    python router.py role add --id writer --title Writer --pokemon mew --does "Writes the release notes"
    python router.py role remove --id writer

A team file holds role names, Pokemon and job descriptions. Logins, chats, projects and folders are never in it.
"""
import argparse
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import router

ROOT = router.ROOT
ROLES = router.DATA / "roles.json"
FORMAT = "grove-team-1"
HOME_PROJECT = "herdr-workspace"   # the project every install starts with
KINDS = ("coordinator", "dispatcher", "worker", "chat", "deliverables", "backlog", "tester", "decisions", "reviewer")
SINGLE = ("coordinator", "dispatcher")   # Grove finds these two by id, so their id and kind go together
PERSONAL = re.compile(r"\S+@\S+|https?://|www\.|[A-Za-z]:[\\/]|\\\\\w|/(?:Users|home)/|\d{7,}", re.I)
LIMITS = {"title": 40, "pokemon": 40}


def clean(role):
    """The shareable part of a role, checked: team files come from other people."""
    if not isinstance(role, dict):
        raise ValueError("Each role must be an object")
    out = {"id": str(role.get("id", "")), "title": str(role.get("title", "")).strip(),
           "pokemon": str(role.get("pokemon", "")).lower(), "kind": str(role.get("kind") or "chat")}
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,30}", out["id"]) or re.fullmatch(r"t[0-9][0-9a-z]*", out["id"]):
        raise ValueError(f"Bad role id {out['id']!r}: use small letters, digits and dashes, not a terminal name like t12")
    if not re.fullmatch(r"[a-z0-9-]{1,40}", out["pokemon"]):
        raise ValueError(f"{out['id']}: bad Pokemon name")
    if out["kind"] not in KINDS:
        raise ValueError(f"{out['id']}: unknown kind {out['kind']!r}")
    if any((out["id"] == x) != (out["kind"] == x) for x in SINGLE):
        raise ValueError(f"{out['id']}: only the role with id coordinator or dispatcher can be that kind")
    if not out["title"] or len(out["title"]) > LIMITS["title"] or not out["title"].isprintable():
        raise ValueError(f"{out['id']}: the title must be 1-{LIMITS['title']} plain characters")
    lines = role.get("responsibilities") or []
    if not isinstance(lines, list) or len(lines) > 12 or any(not isinstance(x, str) or len(x) > 200 or not x.isprintable() for x in lines):
        raise ValueError(f"{out['id']}: up to 12 responsibilities of 200 plain characters each")
    return {**out, "responsibilities": lines}


def read_team(path):
    path = Path(path)
    if path.stat().st_size > 200_000:
        raise ValueError("That file is too large to be a team file")
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except ValueError:
        raise ValueError("That is not a Grove team file") from None
    if not isinstance(data, dict) or data.get("format") != FORMAT or not isinstance(data.get("roles"), list):
        raise ValueError("That is not a Grove team file")
    roles = [clean(r) for r in data["roles"]]
    for field in ("id", "pokemon"):
        if len({r[field] for r in roles}) != len(roles):
            raise ValueError(f"Two roles in that file share the same {field}")
    return roles


def local(role):
    """A shared role on this PC: every login may hold it, and it starts in the home project."""
    return {**role, "project": HOME_PROJECT, "logins": [a["id"] for a in router.config()["accounts"]]}


def current():
    return router.read_json(ROLES, {"roles": []})["roles"]


def save(roles):
    if ROLES.exists():
        backup = ROOT / "backup" / f"roles-{time.time_ns()}.json"
        backup.parent.mkdir(exist_ok=True)
        shutil.copy2(ROLES, backup)
    router.save_json(ROLES, {"roles": roles})


def export(path=None):
    roles = [clean(r) for r in current()]
    if not roles:
        raise ValueError("There are no roles to share yet")
    path = Path(path).resolve() if path else ROOT / "data" / "shared" / "my-grove-team.json"
    router.save_json(path, {"format": FORMAT, "roles": roles})
    # Job descriptions are free text: name the roles whose words look personal.
    return {"file": str(path), "roles": len(roles), "check": [r["title"] for r in roles if PERSONAL.search("\n".join([r["title"], *r["responsibilities"]]))]}


def merge(roles, incoming):
    """Add what is new. A role you already have wins, and so does a Pokemon that is taken."""
    ids, pokemon, kinds = ({r[k] for r in roles} for k in ("id", "pokemon", "kind"))
    added, skipped = [], []
    for r in incoming:
        if r["id"] in ids or r["pokemon"] in pokemon or (r["kind"] in SINGLE and r["kind"] in kinds):
            skipped.append(r["title"])
            continue
        added.append(local(r))
        ids.add(r["id"]); pokemon.add(r["pokemon"]); kinds.add(r["kind"])
    return [*roles, *added], [r["title"] for r in added], skipped


def fetch(pokemon):
    """Download sprites that are missing. Offline is fine: the picker can get them later."""
    import add_pokemon
    have, missing = add_pokemon.downloaded(), []
    for name in pokemon:
        if name not in have:
            try:
                add_pokemon.add(name)
            except Exception:   # any network or art problem leaves the role usable, just without its sprite
                missing.append(name)
    router.sync_companions()
    return missing


def import_team(path, replace=False):
    incoming = read_team(path)
    if replace and not any(r["id"] == "coordinator" for r in incoming):
        raise ValueError("That team has no lead (coordinator), so it can only be added to yours, not replace it")
    with router.locked("role-handoff"):
        if replace:
            roles, added, skipped = [local(r) for r in incoming], [r["title"] for r in incoming], []
        else:
            roles, added, skipped = merge(current(), incoming)
        if added:
            save(roles)
    return {"added": added, "skipped": skipped, "spritesMissing": fetch([r["pokemon"] for r in incoming if r["title"] in added])}


def drag_helper():
    """Build the small drag-out window for Deliverables from its source, with the compiler Windows already has."""
    source = next(p for p in (ROOT / "mods" / "grove", ROOT / "grove") if (p / "dragout.cs").exists())
    home, compiler = ROOT / "grove", Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe")   # main.js looks in grove/
    home.mkdir(exist_ok=True)
    (ROOT / "out").mkdir(exist_ok=True)
    if source != home:
        shutil.copy2(source / "dragout.ps1", home / "dragout.ps1")
    if not (home / "dragout.exe").exists() and compiler.exists():
        subprocess.run([str(compiler), "/nologo", "/target:winexe", f"/out:{home / 'dragout.exe'}", "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
                        str(source / "dragout.cs")], capture_output=True, timeout=60)
    return (home / "dragout.exe").exists()


def starter():
    """First run: a home project and the starter team. Never touches an existing one. Returns the team's Pokemon."""
    drag_helper()
    projects = router.DATA / "projects.json"
    if not projects.exists():
        router.save_json(projects, {"projects": [{"id": HOME_PROJECT, "name": "My workspace", "path": str(ROOT), "status": "active",
                                                  "notes": "Grove's home. Add your own projects with Add in the sidebar.", "links": []}]})
    if not ROLES.exists():
        source = next(p for p in (ROOT / "team.starter.json", ROOT / "share" / "team.starter.json") if p.exists())
        claude = any(a["provider"] == "claude" for a in router.config()["accounts"])
        save([local(r) for r in read_team(source) if claude or r["kind"] != "dispatcher"])   # the dispatcher runs on Claude
    return [r["pokemon"] for r in current()]


def doctor():
    """Read-only. Every line is (ok, what, fix); a missing optional tool is not a failure."""
    cfg = router.config() or {}
    accounts = cfg.get("accounts", [])
    uses = {a["provider"] for a in accounts} or {"codex", "claude"}
    rows = [(sys.platform == "win32", "Windows", "Grove's file locks and clipboard tools are Windows-only for now"),
            (sys.version_info >= (3, 11), f"Python {sys.version.split()[0]}", "Install Python 3.11 or newer: winget install Python.Python.3.13"),
            (importlib.util.find_spec("PIL") is not None, "Pillow", f"{sys.executable} -m pip install pillow")]
    for key, name, fix in (("app", "Herdr", "Install Herdr from https://herdr.dev"), ("hc", "Herdr core (hc)", "Install Herdr from https://herdr.dev"),
                           ("codex", "Codex CLI", "Install the Codex CLI, then run setup again"), ("claude", "Claude Code", "Install Claude Code, then run setup again")):
        if key in ("codex", "claude") and key not in uses:
            continue
        program = cfg.get(key) or shutil.which("herdr-app" if key == "app" else key)
        rows.append((bool(program and Path(program).exists()), name, fix))
    rows.append((bool(accounts), f"{len(accounts)} account{'s' * (len(accounts) != 1)} set up", "python router.py setup"))
    for a in accounts:
        seen = router.read_json(router.quota_path(a["id"]), {})
        rows.append((bool(seen.get("authenticated")), f"{a['name']} signed in", "Press Connect on its card in Grove"))
    rows.append((bool(current()), f"{len(current())} roles", "python router.py setup"))
    if cfg.get("appHome"):
        mod = Path(cfg["appHome"]) / "mods" / "grove" / "main.js"
        rows.append((mod.exists(), "Grove installed in Herdr", "python router.py install"))
        if mod.exists() and Path(cfg.get("app") or "").exists():
            r = subprocess.run([cfg["app"], "check", str(mod.parent)], capture_output=True, text=True, timeout=60)
            rows.append((r.returncode == 0, "Grove loads in this version of Herdr", (r.stderr or r.stdout).strip()[:300]))
    return rows


def main(argv):
    p = argparse.ArgumentParser(prog="router.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("doctor")
    t = sub.add_parser("team")
    t.add_argument("action", choices=["export", "import"])
    t.add_argument("file", nargs="?")
    t.add_argument("--replace", action="store_true")
    r = sub.add_parser("role")
    r.add_argument("action", choices=["list", "add", "remove"])
    for name in ("id", "title", "pokemon"):
        r.add_argument("--" + name)
    r.add_argument("--kind", choices=KINDS, default="chat")
    r.add_argument("--does", action="append", default=[], help="one responsibility; repeat for more")
    a = p.parse_args(argv)
    if a.command == "doctor":
        rows = doctor()
        for ok, what, fix in rows:
            print(f"  {'ok ' if ok else 'FIX'}  {what}" + ("" if ok else f"\n         {fix}"))
        bad = sum(not ok for ok, *_ in rows)
        print(f"\n{'Everything is ready.' if not bad else f'{bad} thing(s) to fix.'}")
        return int(bool(bad))
    if a.command == "team":
        if a.action == "import" and not a.file:
            raise ValueError("Give the team file to import")
        result = export(a.file) if a.action == "export" else import_team(a.file, a.replace)
        print(json.dumps(result))
        if a.action == "export":
            for title in result["check"]:
                print(f"Check {title}: its description may hold an email, link, folder or number.", file=sys.stderr)
        return 0
    if a.action == "list":
        print(json.dumps([clean(x) for x in current()], indent=2))
        return 0
    with router.locked("role-handoff"):
        roles = current()
        if a.action == "add":
            new = clean({"id": a.id, "title": a.title or (a.id or "").title(), "pokemon": a.pokemon or "", "kind": a.kind, "responsibilities": a.does})
            roles, added, _ = merge(roles, [new])
            if not added:
                raise ValueError("That role id, Pokemon or single-holder kind is already in your team")
        else:
            role = next((x for x in roles if x["id"] == a.id), None)
            if not role:
                raise ValueError("No role with that id")
            if role["kind"] == "coordinator":
                raise ValueError("Grove needs its lead; give it another Pokemon instead")
            roles = [x for x in roles if x is not role]
        save(roles)
    print(json.dumps({"roles": [x["id"] for x in roles], "spritesMissing": fetch([new["pokemon"]]) if a.action == "add" else []}))
    return 0
