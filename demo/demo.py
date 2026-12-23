"""Try Grove with sample projects and pretend agents, in its own window. Nothing is signed in and nothing real is read.

    python demo/demo.py            # open the demo
    python demo/demo.py --stop     # close its agents and delete its folder

The demo has its own Herdr home and its own herdr-core session, so your terminals and settings are never involved.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = next(p for p in HERE.parents if (p / "router.py").exists())
sys.path.insert(0, str(ROOT))
import router   # noqa: E402
import share    # noqa: E402

# In your home folder because Herdr cannot open its window socket when the path is longer than about 100 characters,
# and Python from the Microsoft Store hides what it writes under AppData.
DEMO = Path(os.environ.get("GROVE_DEMO_DIR") or Path.home() / ".grove-demo")
OWNED = DEMO / "made-by-grove-demo.txt"   # only a folder with this file is ever changed or deleted
HOME, APP = DEMO / "home", DEMO / "grove"
TEAM = next(p for p in (ROOT / "team.starter.json", ROOT / "share" / "team.starter.json") if p.exists())
SESSION = "grove-demo-" + hashlib.sha1(os.path.normcase(DEMO.resolve()).encode()).hexdigest()[:8]   # one per folder
LABEL = "grove.demo=" + SESSION
DROP = ("HC_SESSION", "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SCOPE", "HC_SOCKET")
ENV = {**{k: v for k, v in os.environ.items() if k not in DROP and not k.startswith("HERDR_")},
       "HC_SESSION": SESSION, "HERDR_APP_HOME": str(HOME), "HERDR_APP_NO_UPDATE": "1", "HERDR_APP_NO_SOUND": "1", "DO_NOT_TRACK": "1"}


def programs():
    cfg = router.config() or {}
    local = Path(os.environ.get("LOCALAPPDATA", ""))
    find = lambda key, name, fallback: next((str(p) for p in (cfg.get(key), shutil.which(name), local / fallback) if p and Path(p).exists()), None)
    hc, app = find("hc", "hc", "Programs/herdr-core/hc.exe"), find("app", "herdr-app", "Programs/herdr-app/herdr-app.exe")
    if not hc or not app:
        raise RuntimeError("The demo needs Herdr: https://herdr.dev")
    return hc, app


def core(hc, *args, check=True):
    r = subprocess.run([hc, *args], env=ENV, capture_output=True, text=True, encoding="utf-8", timeout=60)
    if check and r.returncode:
        raise RuntimeError((r.stderr or r.stdout).strip())
    return json.loads(r.stdout) if r.stdout.strip().startswith("{") else {}


def art(scenes):
    """Copy the sprites the demo uses, not a whole downloaded library."""
    want = {"treecko", "grovyle", "sceptile", "pikachu", "eevee", *(p["pokemon"] for p in scenes["projects"])}
    want |= {r["pokemon"] for r in json.loads(TEAM.read_text(encoding="utf-8"))["roles"]}
    lib, dest = ROOT / "mascot" / "library", APP / "mascot" / "library"
    dest.mkdir(parents=True, exist_ok=True)
    library = router.read_json(lib / "library.json", {"species": []})
    library["species"] = [s for s in library["species"] if s["id"] in want]
    router.save_json(dest / "library.json", library)
    for folder in (s["id"] for s in library["species"]):
        shutil.copytree(lib / folder, dest / folder, dirs_exist_ok=True)
    if (lib / "dex.json").exists():
        shutil.copy2(lib / "dex.json", dest / "dex.json")
    if (ROOT / "mascot" / "ui").exists():
        shutil.copytree(ROOT / "mascot" / "ui", APP / "mascot" / "ui", dirs_exist_ok=True)


def build(hc, app):
    """A complete little Grove of its own: real interface, sample data."""
    if DEMO.exists() and not OWNED.exists() and any(DEMO.iterdir()):
        raise RuntimeError(f"{DEMO} already exists and was not made by the demo. Set GROVE_DEMO_DIR to another folder.")
    DEMO.mkdir(parents=True, exist_ok=True)
    OWNED.write_text("The Grove demo made this folder. python router.py demo --stop deletes it.\n", encoding="utf-8")
    for folder in (HOME, APP / "data"):
        folder.mkdir(parents=True, exist_ok=True)
    scenes = json.loads((HERE / "scenes.json").read_text(encoding="utf-8"))
    for name in ("add_pokemon.py", "build_pixel_sprites.py", "share.py"):
        shutil.copy2(ROOT / name, APP / name)
    shutil.copy2(ROOT / "router.py", APP / "grove_router.py")
    for name in ("router.py", "agent.py", "scenes.json"):
        shutil.copy2(HERE / name, APP / name)
    source = ROOT / "mods" / "grove" if (ROOT / "mods" / "grove").exists() else ROOT / "grove"
    shutil.copytree(source, APP / "mods" / "grove", dirs_exist_ok=True)
    main_js = APP / "mods" / "grove" / "main.js"
    text = main_js.read_text(encoding="utf-8")
    for name, value in (("PYTHON", Path(sys.executable)), ("SCRIPT", APP / "router.py")):
        text = re.sub(rf'const {name} = "[^"]*";', lambda _m: f'const {name} = "{value.as_posix()}";', text, count=1)
    main_js.write_text(text, encoding="utf-8")
    (APP / "layouts").mkdir(exist_ok=True)
    shutil.copy2(next(p for p in (ROOT / "layouts" / "grove.json", ROOT / "grove.json") if p.exists()), APP / "layouts" / "grove.json")
    if (ROOT / "mascot").exists():
        art(scenes)
    projects = []
    for p in scenes["projects"]:
        folder = DEMO / "projects" / p["name"]
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "README.md").write_text(f"# {p['name']}\n\n{p['notes']}\n", encoding="utf-8")
        projects.append({**p, "path": str(folder), "status": "active", "links": []})
    save, now = router.save_json, time.time()
    accounts = [{k: a[k] for k in ("id", "name", "plan", "provider", "model")} | {"home": str(DEMO / "none")} for a in scenes["accounts"]]
    save(APP / "config.json", {"python": sys.executable, "hc": hc, "app": app, "codex": "", "claude": "", "appHome": str(HOME), "memory": "", "ponytail": "",
                               "reservePercent": 20, "maxWorkers": 2, "quotaMaxAgeSeconds": 300, "accounts": accounts})
    save(APP / "data" / "projects.json", {"projects": projects})
    team = share.read_team(TEAM)
    save(APP / "data" / "roles.json", {"roles": [{**r, "project": "herdr-workspace", "logins": [a["id"] for a in accounts]} for r in team]})
    save(APP / "data" / "deliverables.json", [{**{k: d[k] for k in ("title", "project", "kind", "status", "note")}, "id": f"demo{i:04d}",
         "path": str(DEMO / "projects" / d["project"]), "created": now - d["days"] * 86400 - i * 1500, "updated": now - d["days"] * 86400} for i, d in enumerate(scenes["deliverables"])])
    save(HOME / "settings.json", {"zoom": 1.0, "sounds": {"enabled": False}, "updates": "off", "appearance": "dark"})
    save(HOME / "shared.json", {"frame.welcomed": True})
    version = re.search(r"\d+(\.\d+)+", subprocess.run([app, "--version"], capture_output=True, text=True).stdout or "")
    if version:   # no "what changed" note over the demo
        save(HOME / "update-notes.json", {"last_run": version.group(), "presented": []})
    save(HOME / "window.json", {"state": "windowed", "bounds": [40, 40, 1600, 900]})
    run = lambda *a: subprocess.run([sys.executable, str(APP / "router.py"), *a], env=ENV, check=True, capture_output=True, text=True, timeout=90)
    run("refresh")
    run("install")
    return scenes


def start():
    hc, app = programs()
    scenes = build(hc, app)
    core(hc, "server", "start", "--json", check=False)
    live = {t.get("name") for t in core(hc, "ls", "--json", "--label", LABEL).get("terminals", []) if t["state"] == "live"}
    kinds = {r["id"]: r["kind"] for r in json.loads((APP / "data" / "roles.json").read_text(encoding="utf-8"))["roles"]}
    for role, agent in scenes["agents"].items():
        if role not in live:
            core(hc, "run", "--bg", "--json", "--no-parent", "--no-notify", "--name", role, "--cwd", str(DEMO / "projects" / "My workspace"),
                 "--label", "herdr.project=herdr-workspace", "--label", "herdr.role=" + kinds[role], "--label", "herdr.role-id=" + role, "--label", "herdr.account=" + agent["account"], "--label", LABEL,
                 "--", sys.executable, str(APP / "agent.py"), role)
    subprocess.Popen([app], env=ENV, cwd=HOME, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(40):
        time.sleep(0.5)
        if subprocess.run([app, "do", "layout.switch", "--name", "grove"], env=ENV, capture_output=True).returncode == 0:
            print("The Grove demo is open. Close it with: python demo/demo.py --stop")
            return
    raise RuntimeError("Herdr opened, but the Grove layout did not load. Run: python router.py doctor")


def running(hc):
    """Is the demo's own session up? Only hc saying it cannot be reached counts as stopped; anything unclear raises."""
    r = subprocess.run([hc, "server", "status", "--json"], env=ENV, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)
    try:
        said = json.loads(r.stdout.strip() or r.stderr)
    except ValueError:
        said = {}
    if said.get("pid"):
        return True
    if (said.get("error") or {}).get("kind") == "unavailable":
        return False
    raise RuntimeError("Could not tell whether the demo's session is running, so nothing was deleted. Run this again.")


def stop():
    if not OWNED.exists():
        print("The demo is not open.")
        return
    hc, app = programs()
    # The command goes to the window whose home is the demo's folder, so it cannot reach another Herdr.
    subprocess.run([app, "do", "window.close"], env=ENV, capture_output=True)
    for _ in range(20):   # only Herdr saying there is no window counts; any other failure is not proof
        r = subprocess.run([app, "status"], env=ENV, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode and "no Herdr window" in (r.stderr or "") + (r.stdout or ""):
            break
        time.sleep(0.5)
    else:
        raise RuntimeError("Could not confirm that the demo window closed, so nothing was stopped or deleted. Close it and run this again.")
    if running(hc):
        live = lambda *only: [t for t in core(hc, "ls", "--json", *only)["terminals"] if t["state"] == "live"]   # raises if it cannot be read
        for t in live("--label", LABEL):
            core(hc, "kill", t["address"])
        for _ in range(20):
            if not live():
                break
            time.sleep(0.5)
        else:
            raise RuntimeError("Something is still running in the demo, so nothing was deleted. Close it and run this again.")
        core(hc, "server", "stop", "--json")
        for _ in range(20):
            if not running(hc):
                break
            time.sleep(0.5)
        else:
            raise RuntimeError("The demo's session did not stop, so nothing was deleted. Run this again.")
    for _ in range(20):   # Windows frees the files a moment after the window closes
        shutil.rmtree(DEMO, ignore_errors=True)
        if not DEMO.exists():
            print("The demo is closed.")
            return
        OWNED.parent.mkdir(exist_ok=True)
        OWNED.write_text("The Grove demo made this folder.\n", encoding="utf-8")
        time.sleep(0.5)
    print(f"The demo is closed. Some files are still in use in {DEMO}; run this again later.")


if __name__ == "__main__":
    stop() if "--stop" in sys.argv else start()
