"""Subscription-only account routing and the data bridge for the native Grove mod."""
import argparse
import concurrent.futures
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return default


def save_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        temp.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def config():
    return read_json(ROOT / "config.json")


def account(account_id):
    return next(a for a in config()["accounts"] if a["id"] == account_id)


@contextlib.contextmanager
def locked(name):
    # ponytail: one short file lock; split only if launch traffic ever warrants it.
    import msvcrt
    DATA.mkdir(exist_ok=True)
    with (DATA / (name + ".lock")).open("a+b") as f:
        f.seek(0)
        if not f.read(1):
            f.write(b"0")
            f.flush()
        f.seek(0)
        # LK_LOCK retries for ~10s, so short writers wait instead of failing; a long holder raises OSError.
        msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)
        try:
            yield
        finally:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)


def environment(a):
    env = os.environ.copy()
    # A subscription login must never silently fall back to metered API access.
    for key in ("OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN",
                "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
                "OPENAI_BASE_URL", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK",
                "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"):
        env.pop(key, None)
    if a["provider"] == "codex":
        env["CODEX_HOME"] = a["home"]
    elif Path(a["home"]).resolve() == (Path.home() / ".claude").resolve():
        # An explicit default directory moves Claude's .claude.json and repeats onboarding.
        env.pop("CLAUDE_CONFIG_DIR", None)
    else:
        env["CLAUDE_CONFIG_DIR"] = a["home"]
    env["HERDR_ACCOUNT"] = a["id"]
    env["PATH"] = str(Path(config()["hc"]).parent) + os.pathsep + env.get("PATH", "")
    return env


def run(argv, *, env=None, cwd=None, timeout=30, check=True):
    r = subprocess.run([str(x) for x in argv], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=timeout,
                       env=env, cwd=cwd, creationflags=subprocess.CREATE_NO_WINDOW)
    if check and r.returncode:
        raise RuntimeError(r.stderr.strip() or r.stdout.strip() or f"Command failed ({r.returncode})")
    return r


def hc(*args):
    r = run([config()["hc"], *args], timeout=35)
    return json.loads(r.stdout) if r.stdout.strip() else {}


def core_terminals():
    return hc("ls", "--json").get("terminals", [])


def windows_from_codex(result):
    buckets = result.get("rateLimitsByLimitId") or {"codex": result.get("rateLimits")}
    windows = []
    for key, bucket in buckets.items():
        if not bucket:
            continue
        for name in ("primary", "secondary"):
            w = bucket.get(name)
            if w and isinstance(w.get("usedPercent"), (int, float)):
                windows.append({"name": name, "bucket": key, "used": w["usedPercent"],
                                "minutes": w.get("windowDurationMins"), "resetsAt": w.get("resetsAt")})
    return windows


def probe_codex(a):
    """Read only official account methods; never start an LLM thread/turn."""
    p = subprocess.Popen([config()["codex"], "app-server", "--stdio"],
                         env=environment(a), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
                         creationflags=subprocess.CREATE_NO_WINDOW)
    messages = queue.Queue()

    def reader():
        for line in p.stdout:
            try:
                messages.put(json.loads(line))
            except ValueError:
                pass
        messages.put(None)

    threading.Thread(target=reader, daemon=True).start()
    deadline = time.monotonic() + 22

    def send(value):
        p.stdin.write(json.dumps(value) + "\n")
        p.stdin.flush()

    def call(i, method, params=None):
        send({"id": i, "method": method, **({"params": params} if params is not None else {})})
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Account check timed out")
            message = messages.get(timeout=remaining)
            if message is None:
                raise RuntimeError("Account service closed")
            if message.get("id") == i:
                if "error" in message:
                    raise RuntimeError("Account service could not return usage")
                return message["result"]

    result = {"authenticated": False, "windows": [], "checkedAt": time.time()}
    try:
        call(1, "initialize", {"clientInfo": {"name": "herdr_grove", "version": "0.1.0"}})
        send({"method": "initialized"})
        info = call(2, "account/read", {"refreshToken": False}).get("account")
        if not info:
            result["message"] = "Sign in to connect this account"
            return result
        if info.get("type") != "chatgpt":
            result["message"] = "A ChatGPT subscription login is required"
            return result
        result.update(authenticated=True, plan=info.get("planType"))
        limits = call(3, "account/rateLimits/read")
        identity = limits.get("accountId") or info.get("email")
        result.update(windows=windows_from_codex(limits), quotaAt=time.time(),
                      identity=hashlib.sha256(str(identity).lower().encode()).hexdigest() if identity else None,
                      source="Codex account limits")
        if limits.get("ordinaryUsageAllowed") is False:
            result["limited"] = True
        return result
    finally:
        p.terminate()
        try:
            p.wait(timeout=3)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
        p.stdin.close()
        p.stdout.close()


def quota_path(account_id):
    return DATA / "usage" / (account_id + ".json")


def refresh_one(a):
    old = read_json(quota_path(a["id"]), {})
    try:
        if a["provider"] == "codex":
            value = probe_codex(a)
        else:
            auth = json.loads(run([config()["claude"], "auth", "status"], env=environment(a)).stdout)
            value = {**old, "checkedAt": time.time(),
                     "authenticated": bool(auth.get("loggedIn") and auth.get("authMethod") == "claude.ai"),
                     "plan": auth.get("subscriptionType"), "windows": old.get("windows", [])}
            if not value["authenticated"]:
                value["message"] = "Sign in with Claude Pro"
            elif not value["windows"]:
                value["message"] = "Usage arrives after a response in a Grove Claude chat"
        value.pop("probeError", None)
    except (RuntimeError, OSError, ValueError, queue.Empty, TimeoutError, subprocess.TimeoutExpired):
        value = {**old, "checkedAt": time.time(), "probeError": "Could not refresh usage; last reading retained"}
    save_json(quota_path(a["id"]), value)
    return value


def remaining(value, now=None, max_age=None):
    now = time.time() if now is None else now
    max_age = config()["quotaMaxAgeSeconds"] if max_age is None else max_age
    if not value.get("quotaAt") or now - value["quotaAt"] > max_age:
        return None
    windows = value.get("windows", [])
    if not windows or any(w.get("resetsAt") and w["resetsAt"] <= now for w in windows):
        return None
    return max(0, min(100 - w["used"] for w in windows))


def execution():
    """Per-account execution readiness (e.g. first-use Windows sandbox setup), kept apart from auth/quota."""
    return read_json(DATA / "execution.json", {})


def execution_ready(account_id):
    entry = execution().get(account_id)
    return entry is None or entry.get("ready") is True


def mark_ready(account_id):
    """Verify the native sandbox itself, rather than accepting an arbitrary successful command."""
    a = account(account_id)
    if a["provider"] != "codex":
        raise ValueError("This setup check is for Codex accounts")
    if not refresh_one(a).get("authenticated"):
        raise RuntimeError("This account is not signed in")
    powershell = str(Path(os.environ.get("SystemRoot", "C:/Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe")
    command = [config()["codex"], "--no-daemon", "sandbox", "--permission-profile", ":read-only", "-C", str(ROOT), "--",
               powershell, "-NoProfile", "-Command", "Write-Output GROVE_SANDBOX_OK"]
    r = run(command, env=environment(a), timeout=45, check=False)
    if r.returncode or "GROVE_SANDBOX_OK" not in r.stdout:
        raise RuntimeError(f"The native sandbox check failed; {a['name']} stays not ready. Finish its Windows setup first.")
    with locked("execution"):
        state = execution()
        state[account_id] = {"ready": True, "checkedAt": time.time(), "evidence": "Native Codex sandbox executed the read-only check"}
        save_json(DATA / "execution.json", state)
    return {"account": account_id, "ready": True}


def mascot_file():
    """The real companion asset (GIF/PNG). The retired hand-drawn SVGs are never selected."""
    folder = ROOT / "mascot"
    if (folder / "library" / "library.json").exists():
        return "companions/treecko/patrol.webp"
    if (folder / "treecko-pixel-idle.webp").exists():
        return "treecko-pixel-idle.webp"
    if (folder / "treecko-pixel-idle.gif").exists():
        return "treecko-pixel-idle.gif"
    for pattern in ("treecko*.gif", "treecko*.png"):
        found = sorted(folder.glob(pattern))
        if found:
            return found[0].name
    return None


def snapshot():
    cfg = config()
    accounts = []
    seen = set()
    state = execution()
    for a in cfg["accounts"]:
        value = read_json(quota_path(a["id"]), {})
        ident = value.get("identity")
        duplicate = bool(ident and ident in seen)
        if ident:
            seen.add(ident)
        entry = state.get(a["id"])
        ready = entry is None or entry.get("ready") is True
        accounts.append({**{k: a[k] for k in ("id", "name", "plan", "provider", "model")},
                         **{k: v for k, v in value.items() if k != "identity"},
                         "plan": a["plan"], "remaining": remaining(value), "duplicate": duplicate,
                         "ready": ready,
                         "readyReason": None if ready else (entry.get("reason") or "Setup required"),
                         "setupTerminal": None if ready else entry.get("terminal")})
    mascot = mascot_file()
    return {"accounts": accounts, "projects": read_json(DATA / "projects.json", {"projects": []})["projects"],
            "reservePercent": cfg["reservePercent"], "maxWorkers": cfg["maxWorkers"],
            "python": cfg["python"], "script": str(Path(__file__)), "root": str(ROOT),
            "mascot": mascot, "mascotReady": mascot is not None,
            "companionLibrary": read_json(ROOT / "mascot" / "library" / "library.json", {"species": []}),
            "roles": read_json(DATA / "roles.json", {"roles": []})["roles"],   # one Pokemon per job; see Grove roleHolders
            "at": time.time()}


def refresh():
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(refresh_one, config()["accounts"]))
    return snapshot()


def choose(accounts, kind, reserve, exclude=()):
    # Signed in + quota is not enough: the account must also be able to execute (ready is not False).
    candidates = [a for a in accounts if a.get("authenticated") and not a.get("duplicate")
                  and not a.get("limited") and a.get("ready", True) and a["id"] not in exclude
                  and (a.get("remaining") is None or a["remaining"] > reserve)]
    if not candidates:
        raise RuntimeError("No connected account has confirmed capacity above the reserve. Check Usage or wait for a reset.")
    preferred = "claude" if kind in ("design", "review", "art") else "codex"
    # Known headroom wins; task preference wins among accounts with headroom.
    return max(candidates, key=lambda a: (a.get("remaining") is not None,
                                         a["provider"] == preferred, a.get("remaining") or 0))


def project(project_id):
    return next(p for p in snapshot()["projects"] if p["id"] == project_id)


DELIVERABLES = DATA / "deliverables.json"
DELIVERY_STATES = ("ready", "live", "done")   # ready: finished, waiting on you; live: installed/deployed; done: put away


def _tree_size(path, budget=1.5):
    """Size of a file or folder in bytes; a very large folder returns what it counted so far."""
    p = Path(path)
    if p.is_file():
        return p.stat().st_size
    total, stop = 0, time.time() + budget
    stack = [str(p)]
    while stack and time.time() < stop:
        try:
            with os.scandir(stack.pop()) as it:
                for e in it:
                    if e.is_dir(follow_symlinks=False):
                        stack.append(e.path)
                    else:
                        total += e.stat().st_size
        except OSError:
            pass
    return total


def deliverables(action="list", **kw):
    """Finished work handed to the user: packages, builds, reports, deployments."""
    items = json.loads(DELIVERABLES.read_text(encoding="utf-8")) if DELIVERABLES.exists() else []
    now = time.time()
    if action == "add":
        title = (kw.get("title") or "").strip()
        if not title:
            raise ValueError("A deliverable needs a title")
        status = kw.get("status") or "ready"
        if status not in DELIVERY_STATES:
            raise ValueError("status must be ready, live or done")
        item = next((i for i in items if i["title"] == title and i.get("path") == kw.get("path")), None)
        if item is None:
            item = {"id": uuid.uuid4().hex[:8], "created": now}
            items.append(item)
        item.update({"title": title, "project": kw.get("project") or "", "path": kw.get("path") or "", "kind": kw.get("kind") or "package",
                     "note": kw.get("note") or "", "status": status, "updated": now})
    elif action in ("set", "remove"):
        item = next((i for i in items if i["id"] == kw.get("id")), None)
        if item is None:
            raise ValueError("No deliverable with that id")
        if action == "remove":
            items.remove(item)
        else:
            if kw.get("status") not in DELIVERY_STATES:
                raise ValueError("status must be ready, live or done")
            item.update({"status": kw["status"], "updated": now})
    if action == "ls":
        target = Path(kw.get("path") or "").resolve()
        roots = [Path(i["path"]).resolve() for i in items if i.get("path")]
        roots = [r if r.is_dir() else r.parent for r in roots]
        if not any(r == target or r in target.parents for r in roots):
            raise ValueError("That folder is not inside a deliverable")
        entries = []
        with os.scandir(target) as it:
            for e in it:
                try:
                    st = e.stat()
                    folder = e.is_dir()
                    entries.append({"name": e.name, "path": e.path, "dir": folder, "size": None if folder else st.st_size, "mtime": st.st_mtime})
                except OSError:
                    pass
        entries.sort(key=lambda x: (not x["dir"], x["name"].lower()))
        return {"path": str(target), "entries": entries[:2000], "truncated": len(entries) > 2000}
    if action != "list":
        DELIVERABLES.write_text(json.dumps(items, indent=2), encoding="utf-8")
    out = []
    for i in items:
        row = dict(i)
        path = i.get("path")
        row["exists"] = bool(path) and Path(path).exists()
        row["dir"] = row["exists"] and Path(path).is_dir()
        row["size"] = _tree_size(path) if row["exists"] else None
        out.append(row)
    out.sort(key=lambda r: (DELIVERY_STATES.index(r["status"]), -r["updated"]))
    projects = sorted({p["name"] for p in snapshot()["projects"]} | {i["project"] for i in items if i.get("project")})
    return {"items": out, "projects": projects}


def sync_companions():
    """Copy the active Pokemon (library.json) and their images into the app. Downloaded-but-unused ones stay out."""
    lib = ROOT / "mascot" / "library"
    dest = Path(config()["appHome"]) / "mods" / "grove" / "companions"
    dest.mkdir(parents=True, exist_ok=True)
    for name in ("library.json", "dex.json"):
        if (lib / name).exists():
            shutil.copy2(lib / name, dest / name)
    for sp in read_json(lib / "library.json", {"species": []})["species"]:
        if (lib / sp["id"]).is_dir():
            shutil.copytree(lib / sp["id"], dest / sp["id"], dirs_exist_ok=True, ignore=shutil.ignore_patterns("entry.json"))


def ensure_species(species_id):
    """Make sure a Pokemon's sprites are built and copied into the app; returns its id."""
    sys.path.insert(0, str(ROOT))
    import add_pokemon
    lib = ROOT / "mascot" / "library" / "library.json"
    built = {x["id"] for x in read_json(lib, {"species": []})["species"]}
    if species_id not in built:
        add_pokemon.add(species_id)      # downloads if needed, then makes it active
        sync_companions()
    return species_id


def resolve_pokemon(value):
    """'random' picks any Pokemon from the whole dex (downloading it); falls back to one already built if offline."""
    if value in (None, ""):
        return ""
    if value != "random":
        return ensure_species(value)
    import random
    sys.path.insert(0, str(ROOT))
    import add_pokemon
    try:
        return ensure_species(random.choice(add_pokemon.dex())["id"])
    except Exception:
        built = read_json(ROOT / "mascot" / "library" / "library.json", {"species": []})["species"]
        return random.choice(built)["id"] if built else ""


def project_edit(args):
    path = Path(args.path).expanduser().resolve() if args.path else None
    if path and not path.is_dir():
        raise ValueError("Choose an existing project folder")
    if args.status and args.status not in ("active", "paused", "done"):
        raise ValueError("Unknown project status")
    with locked("projects"):
        state = read_json(DATA / "projects.json", {"projects": []})
        p = next((p for p in state["projects"] if p["id"] == args.id), None)
        if p is None:
            if path is None:
                raise ValueError("A project needs a folder")
            existing = next((p for p in state["projects"] if Path(p["path"]).resolve() == path), None)
            if existing:
                return existing
            p = {"id": uuid.uuid4().hex[:12], "name": args.name or path.name,
                 "path": str(path), "status": "active", "notes": "", "links": [],
                 "pokemon": resolve_pokemon(args.pokemon or "random")}
            args.pokemon = None
            state["projects"].append(p)
        if args.pokemon not in (None, ""):
            args.pokemon = resolve_pokemon(args.pokemon)
        for k in ("name", "status", "notes", "pokemon"):
            val = getattr(args, k, None)
            if val is not None:
                p[k] = val
        if path:
            p["path"] = str(path)
        save_json(DATA / "projects.json", state)
    return p


def assign(terminal, project_id):
    project(project_id)
    hc("label", terminal, "herdr.project=" + project_id)
    return {"terminal": terminal, "project": project_id}


def session_dir(project_id):
    path = DATA / "sessions" / project_id
    path.mkdir(parents=True, exist_ok=True)
    handoff = path / "HANDOFF.md"
    if not handoff.exists():
        handoff.write_text("# Coordinator handoff\n\nNo task has been recorded yet. Read the project notes and inspect current files and live workers before acting.\n", encoding="utf-8")
    return path


def prompt_for(project_id, role, task="", workdir=None):
    cfg = config()
    p = project(project_id)
    state = session_dir(project_id)
    where = f"Project path: {p['path']}. "
    if workdir and Path(workdir).resolve() != Path(p["path"]).resolve():
        where += f"Your working directory is the isolated Git worktree {workdir}; edit files only there, never in the project path. "
    return (f"Read {ROOT / 'POLICY.md'} first. You are the {role} for project {p['name']}. "
            f"{where}Shared handoff: {state / 'HANDOFF.md'}. "
            f"Read project AGENTS.md and existing project notes. "
            + (f"Shared cross-project memory: {cfg['memory']}. " if cfg.get("memory") else "")
            + (f"For EVERY coding task in Codex, first read and apply {cfg['ponytail']}; this is mandatory. " if cfg.get("ponytail") else "")
            + f"Runner command: {cfg['python']} {ROOT / 'router.py'}. "
            + ("Maintain the handoff before finishing a task and before delegating. Use the runner delegate command for actual Codex/Claude workers. "
               "Check usage and task fit. Write a short brief and review each helper's report; workers must not delegate. " if role == "coordinator" else
               "Stay within your assigned scope. Do not start agents. Report results and exact changed files to your parent with hc send. " if role == "worker" else
               "This is bookkeeping only. Do not delegate, start agents, or start work yourself. Never edit project code. "
               "Maintain only your assigned records when asked, report to your parent with hc send, then wait. " if role in ("deliverables", "backlog") else
               "Stay within your assigned scope. When a task splits cleanly, you may start temporary helpers with the runner delegate command. "
               "Write a short brief first and review each helper's report. Preserve the maxWorkers cap, account reserve, and isolated Git worktrees for --write; workers must not delegate. ")
            + f"\nTask: {task or 'Read the handoff and existing project notes, then wait for the user to give the next task.'}")


def launch_command(a, project_id, role, task="", model=None, workdir=None):
    cfg = config()
    prompt = prompt_for(project_id, role, task, workdir)
    if a["provider"] == "codex":
        instructions = ((f"All coding work MUST read and follow {cfg['ponytail']}. " if cfg.get("ponytail") else "")
                        + f"Read and follow the coordination policy at {ROOT / 'POLICY.md'}.")
        light = role in ("deliverables", "backlog")   # bookkeeping only: lightest model and reasoning to save the user's limits
        return [cfg["codex"], "--no-daemon", "-m", model or ("gpt-6-luna" if light else a["model"]),
                *(["-c", "model_reasoning_effort=\"low\""] if light else []),
                "-c", "forced_login_method=\"chatgpt\"",
                "-c", "developer_instructions=" + json.dumps(instructions), prompt]
    settings = {"statusLine": {"type": "command", "command":
                f'"{Path(cfg["python"]).as_posix()}" "{(ROOT / "router.py").as_posix()}" statusline {a["id"]}'}}
    return [cfg["claude"], "--model", model or a["model"], "--permission-mode", "acceptEdits",
            *(["--add-dir", cfg["memory"]] if cfg.get("memory") else []),
            "--settings", json.dumps(settings), prompt]


def launch(account_id, project_id, role, task="", model=None, supervise=False, workdir=None):
    a = account(account_id)
    if workdir and (role != "worker" or not Path(workdir).is_dir()):
        raise ValueError("Only workers may use an existing separate work directory")
    # Plain chats stay allowed so first-use sandbox setup can happen; automated roles need a ready account.
    if role != "chat" and not execution_ready(account_id):
        raise RuntimeError(f"{a['name']} has not finished first-use setup, so it cannot run workers yet.")
    if not refresh_one(a).get("authenticated"):
        raise RuntimeError("This account needs a subscription sign-in first. Use its Connect button.")
    current = os.environ.get("HC_TERMINAL_ID")
    if current:
        for key, value in (("account", account_id), ("project", project_id), ("role", role)):
            hc("label", current, f"herdr.{key}={value}")
    env = environment(a)
    env["HERDR_ROLE"] = role
    env["HERDR_PROJECT"] = project_id
    env["HERDR_SESSION"] = str(session_dir(project_id))
    command = launch_command(a, project_id, role, task, model, workdir)
    cwd = workdir or project(project_id)["path"]
    if not supervise:
        return subprocess.call(command, env=env, cwd=cwd)
    # The supervisor stays in this tab; a replacement reads the same on-disk handoff.
    with contextlib.ExitStack() as stack:
        try:
            stack.enter_context(locked("coordinator-" + project_id))
        except OSError:
            raise RuntimeError("A coordinator is already running for this project")
        return supervise_loop(a, env, command, cwd, role, project_id, current)


def supervise_loop(a, env, command, cwd, role, project_id, current):
    excluded = set()
    while True:
        stop = threading.Event()
        rollover = session_dir(project_id) / "rollover.json"
        rollover.unlink(missing_ok=True)
        p = subprocess.Popen(command, env=env, cwd=cwd)
        switched = []

        def monitor(selected=a, child=p, stop_event=stop, marker=rollover, skip=frozenset(excluded)):
            while not stop_event.wait(30):
                try:
                    value = refresh_one(selected)
                    terminal = hc("get", current, "--json") if current else {}
                    raw = terminal.get("status")
                    status = raw if isinstance(raw, str) else (raw or {}).get("state")
                    requested = marker.exists()
                    depleted = value.get("limited") or remaining(value) == 0
                    # Never stop an agent that is working or waiting for a real approval.
                    if status not in ("idle", "done", "error") or not (requested or depleted):
                        continue
                    target = choose(refresh()["accounts"], "coding", config()["reservePercent"], skip | {selected["id"]})
                except Exception:
                    continue  # transient hc/probe failure or no target; the thread must not die silently
                # Check the child again before recording a switch, so a normal exit is never restarted.
                if stop_event.is_set() or child.poll() is not None:
                    return
                switched.append(target)
                child.terminate()
                return

        threading.Thread(target=monitor, daemon=True).start()
        try:
            code = p.wait()
        finally:
            stop.set()
        if not switched:
            return code
        excluded.add(a["id"])
        a = account(switched[0]["id"])
        if current:
            hc("label", current, "herdr.account=" + a["id"])
        env = environment(a)
        env.update(HERDR_ROLE=role, HERDR_PROJECT=project_id, HERDR_SESSION=str(session_dir(project_id)))
        command = launch_command(a, project_id, role, "Continue from the shared handoff. Inspect existing workers before starting more work.")
        print(f"\nGrove: coordinator continued on {a['name']} from its saved handoff.\n", flush=True)


def delegate(args):
    if os.environ.get("HERDR_ROLE") == "worker":
        raise RuntimeError("Workers cannot start more workers")
    brief = Path(args.brief).resolve()
    if not brief.is_file():
        raise ValueError("Provide an existing brief file")
    with locked("launch"):
        live = core_terminals()
        workers = [t for t in live if t.get("state") == "live"
                   and hc("get", t["address"], "--json").get("labels", {}).get("herdr.role") == "worker"]
        if len(workers) >= config()["maxWorkers"]:
            raise RuntimeError("Two workers are already running. Collect one before starting another.")
        s = refresh()
        chosen = account(args.account) if args.account else account(choose(s["accounts"], args.kind, config()["reservePercent"])["id"])
        status = next(a for a in s["accounts"] if a["id"] == chosen["id"])
        if (not status.get("authenticated") or status.get("duplicate") or status.get("limited")
                or not status.get("ready", True) or (status.get("remaining") is not None and status["remaining"] <= config()["reservePercent"])):
            raise RuntimeError("Requested account is unavailable, not ready to execute, or below the reserve")
        p = project(args.project)
        cwd = p["path"]
        branch = None
        if args.write:
            git = run(["git", "rev-parse", "--show-toplevel"], cwd=cwd).stdout.strip()
            if run(["git", "status", "--porcelain"], cwd=git).stdout.strip():
                raise RuntimeError("The repo has uncommitted changes. Save a clean checkpoint before starting a writing worktree.")
            branch = "grove/" + uuid.uuid4().hex[:10]
            cwd = str(DATA / "worktrees" / branch.split("/")[1])
            run(["git", "worktree", "add", "-b", branch, cwd], cwd=git)
        task = (f"Read your task brief at {brief}. "
                + ("Writing is allowed only in this worktree. Do not merge it yourself." if args.write else
                   "This is research/review. Do not edit project source files; write findings only to the report path in the brief."))
        argv = [config()["hc"], "run", "--bg", "--json", "--outlive-parent", "--cwd", cwd,
                "--name", "grove-" + uuid.uuid4().hex[:8],
                "--label", "herdr.account=" + chosen["id"], "--label", "herdr.project=" + args.project,
                "--label", "herdr.role=worker",
                *(["--label", "herdr.coordinator=" + os.environ["HC_TERMINAL_ID"]] if os.environ.get("HC_TERMINAL_ID") else []),
                config()["python"], str(ROOT / "router.py"),
                "launch", chosen["id"], "--project", args.project, "--role", "worker", "--workdir", cwd, "--task", task]
        if args.model:
            argv.extend(["--model", args.model])
        try:
            result = json.loads(run(argv).stdout)
        except Exception:
            # Keep a created worktree for recovery; never discard unreviewed agent changes.
            if branch:
                print(f"Launch failed; retained worktree {cwd} ({branch})", file=sys.stderr)
            raise
        result.update(account=chosen["id"], worktree=cwd if branch else None, branch=branch)
        return result


def statusline(account_id=None):
    data = json.load(sys.stdin)
    account_id = account_id or next((a["id"] for a in config()["accounts"] if a["provider"] == "claude"), "claude-pro")
    rate = data.get("rate_limits") or {}
    windows = []
    for key, minutes in (("five_hour", 300), ("seven_day", 10080)):
        w = rate.get(key)
        if w and isinstance(w.get("used_percentage"), (int, float)):
            windows.append({"name": key, "bucket": "claude", "used": w["used_percentage"],
                            "minutes": minutes, "resetsAt": w.get("resets_at")})
    if windows:
        value = {"authenticated": True, "plan": "pro", "windows": windows,
                 "checkedAt": time.time(), "quotaAt": time.time(), "source": "Claude status line"}
        save_json(quota_path(account_id), value)
    parts = [f"{'5h' if w['minutes'] == 300 else '7d'} {100-w['used']:.0f}% left" for w in windows]
    print("Grove | " + (" · ".join(parts) if parts else "usage pending"))


def login_command(a):
    if a["provider"] == "codex":
        # Login must bypass the shared daemon too, so it saves in this CODEX_HOME.
        return [config()["codex"], "--no-daemon", "login", "-c", 'cli_auth_credentials_store="file"']
    return [config()["claude"], "auth", "login"]


IMAGE_TYPES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"}


def inbox(action, paths=()):
    """Images to send to a chat. Kept under the app's mods/grove/inbox so Grove can show them;
    a chat gets the absolute path. paste: the clipboard's image; add: copies of picked or dropped files."""
    from PIL import Image, ImageGrab
    app = Path(config()["appHome"])
    box = app / "mods" / "grove" / "inbox"
    box.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    added = []
    if action == "paste":
        grabbed = ImageGrab.grabclipboard()
        if isinstance(grabbed, list):                      # copied files rather than pixels
            paths = [p for p in grabbed if Path(p).suffix.lower() in IMAGE_TYPES]
        elif grabbed is not None:
            dest = box / f"{stamp}-pasted.png"
            grabbed.save(dest)
            added.append(dest)
        if not added and not paths:
            raise ValueError("The clipboard has no image. Copy a screenshot or an image first.")
    for i, src in enumerate(paths):
        src = Path(src)
        if src.suffix.lower() not in IMAGE_TYPES or not src.is_file():
            continue
        dest = box / f"{stamp}-{i}-{src.name}"
        shutil.copy2(src, dest)
        added.append(dest)
    if action in ("paste", "add") and not added:
        raise ValueError("None of those are images (png, jpg, gif, webp, bmp).")
    items = []
    for f in sorted(box.iterdir(), key=lambda f: f.stat().st_mtime, reverse=True)[:40]:
        if f.suffix.lower() not in IMAGE_TYPES:
            continue
        try:
            with Image.open(f) as im:
                w, h = im.size
        except Exception:
            continue
        items.append({"name": re.sub(r"^\d{8}-\d{6}-(\d+-)?", "", f.name), "path": str(f), "file": f"mods/grove/inbox/{f.name}",
                      "w": w, "h": h, "size": f.stat().st_size, "mtime": f.stat().st_mtime})
    return {"items": items, "added": [str(a) for a in added]}


def install():
    cfg = config()
    app = Path(cfg["appHome"])
    dest = app / "mods" / "grove"
    dest.mkdir(parents=True, exist_ok=True)
    (app / "layouts").mkdir(parents=True, exist_ok=True)
    mod_src = ROOT / "mods" / "grove" if (ROOT / "mods" / "grove").exists() else ROOT / "grove"   # shared-repo or dev layout
    for file in mod_src.iterdir():
        if file.is_file():
            if file.name == "main.js":
                text = file.read_text(encoding="utf-8").replace("__GROVE_PYTHON__", Path(cfg["python"]).as_posix()).replace("__GROVE_SCRIPT__", (ROOT / "router.py").as_posix())
                (dest / file.name).write_text(text, encoding="utf-8")
            else:
                shutil.copy2(file, dest / file.name)
    if (mod_src / "fonts").is_dir():                # pixel font for the Statistics report (OFL, loads at start)
        shutil.copytree(mod_src / "fonts", dest / "fonts", dirs_exist_ok=True)
    # Real companion assets only; the retired hand-drawn SVGs are not installed.
    for pattern in ("*.gif", "*.png", "*.webp"):
        for file in (ROOT / "mascot").glob(pattern):
            shutil.copy2(file, dest / file.name)
    if (ROOT / "mascot" / "ui").exists():
        shutil.copytree(ROOT / "mascot" / "ui", dest / "ui", dirs_exist_ok=True)
    if (ROOT / "mascot" / "library").exists():
        sync_companions()
    layout_src = ROOT / "layouts" / "grove.json" if (ROOT / "layouts" / "grove.json").exists() else ROOT / "grove.json"
    shutil.copy2(layout_src, app / "layouts" / "grove.json")
    programs_path = app / "programs.json"
    programs = read_json(programs_path, {"programs": {}})
    entries = programs.setdefault("programs", {})
    codex_accounts = [x for x in cfg["accounts"] if x["provider"] == "codex"]
    if codex_accounts:
        entries.setdefault("codex", {})["run"] = [cfg["python"], str(ROOT / "router.py"), "launch", codex_accounts[0]["id"]]
    items = [("grove", "Grove coordinator", ["coordinator"], "codex")]
    items += [(x["id"], f"{x['name']} · {x['plan']}" + (" · Ponytail" if x["provider"] == "codex" and cfg.get("ponytail") else ""), ["launch", x["id"]], x["provider"]) for x in cfg["accounts"]]
    for key, name, command, provider in items:
        entries[key] = {"name": name, "icon": "icons/claude.svg" if provider == "claude" else "icons/codex.svg",
                        "run": [cfg["python"], str(ROOT / "router.py"), *command], "tile": "#38745B"}
    if programs_path.exists():
        backup = ROOT / "backup" / str(int(time.time()))
        backup.mkdir(parents=True, exist_ok=True)
        shutil.copy2(programs_path, backup / "programs.json")
    save_json(programs_path, programs)
    return {"installed": True, "layout": "grove"}


def accounts_list():
    return config()["accounts"]


def account_add(provider, name=None, plan="Plus", model=None, home=None, account_id=None):
    """Add an account of any provider. Codex/Claude each get their own isolated login folder, except the first of
    each, which uses the tool's default folder so an existing sign-in is reused."""
    cfg = config()
    same = [a for a in cfg["accounts"] if a["provider"] == provider]
    n = len(same) + 1
    letter = chr(ord("A") + len(same))
    account_id = account_id or (f"{provider}-{letter.lower()}" if provider == "codex" else f"claude-{n}" if n > 1 else "claude-pro")
    if any(a["id"] == account_id for a in cfg["accounts"]):
        raise ValueError(f"An account with id {account_id} already exists")
    default_home = Path.home() / (".codex" if provider == "codex" else ".claude")
    home = home or (str(default_home) if not same else str(ROOT / "data" / "accounts" / account_id))
    cfg["accounts"].append({"id": account_id, "name": name or (f"Codex {letter}" if provider == "codex" else "Claude" if n == 1 else f"Claude {n}"),
                            "plan": plan, "provider": provider, "home": home,
                            "model": model or ("gpt-6.1-sol" if provider == "codex" else "sonnet")})
    save_json(ROOT / "config.json", cfg)
    return {"added": account_id, "next": "Run router.py install, then press Connect on the account card."}


def account_remove(account_id):
    cfg = config()
    if not any(a["id"] == account_id for a in cfg["accounts"]):
        raise ValueError(f"No account {account_id}")
    cfg["accounts"] = [a for a in cfg["accounts"] if a["id"] != account_id]
    save_json(ROOT / "config.json", cfg)
    return {"removed": account_id, "note": "Its login folder and sign-in were left untouched."}


def _local_day(stamp):
    return datetime.datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d")


STATS_VERSION = 2


def _summarize_session(path, provider):
    """One transcript -> tokens, working seconds and limit readings per day, plus its folder. Reads only the lines that matter."""
    daily, work, weekly, fivehour, cwd, first, last_stamp = {}, {}, {}, {}, None, None, None
    needle = '"token_count"' if provider == "codex" else '"usage"'
    with open(path, encoding="utf-8", errors="ignore") as handle:
        for n, line in enumerate(handle):
            if n == 0 and provider == "codex":
                try:
                    cwd = (json.loads(line).get("payload") or {}).get("cwd")
                except ValueError:
                    pass
            if provider == "codex" and '"task_complete"' in line:
                try:
                    p = json.loads(line).get("payload") or {}
                    day = datetime.datetime.fromtimestamp(p["completed_at"]).strftime("%Y-%m-%d")
                    work[day] = work.get(day, 0) + max(0, p["completed_at"] - p["started_at"])
                except (ValueError, KeyError, TypeError):
                    pass
                continue
            if needle not in line:
                if cwd is None and provider == "claude" and '"cwd"' in line:
                    try:
                        cwd = json.loads(line).get("cwd")
                    except ValueError:
                        pass
                continue
            try:
                row = json.loads(line)
                if provider == "codex":
                    payload = row.get("payload") or {}
                    use = (payload.get("info") or {}).get("last_token_usage") or {}
                    tokens = max(0, use.get("input_tokens", 0) - use.get("cached_input_tokens", 0)) + use.get("output_tokens", 0)
                    day = _local_day(row["timestamp"])
                    limits = payload.get("rate_limits") or {}
                    for store, key in ((fivehour, "primary"), (weekly, "secondary")):
                        pct = (limits.get(key) or {}).get("used_percent")
                        if isinstance(pct, (int, float)):
                            store[day] = max(store.get(day, 0), pct)
                else:
                    use = (row.get("message") or {}).get("usage") or {}
                    tokens = use.get("input_tokens", 0) + use.get("cache_creation_input_tokens", 0) + use.get("output_tokens", 0)
                    cwd = cwd or row.get("cwd")
                    day = _local_day(row["timestamp"])
                    stamp = datetime.datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00")).timestamp()
                    if last_stamp is not None and 0 < stamp - last_stamp <= 120:   # no explicit work time: count short gaps between replies
                        work[day] = work.get(day, 0) + stamp - last_stamp
                    last_stamp = stamp
            except (ValueError, KeyError, AttributeError, TypeError):
                continue
            first = first or day
            daily[day] = daily.get(day, 0) + tokens
    return {"daily": daily, "work": work, "weekly": weekly, "fivehour": fivehour, "cwd": cwd, "first": first, "v": STATS_VERSION}


def usage_stats(days=30):
    """Tokens per day per account, split by project and by automated vs hand-started work. Cached per transcript."""
    cache_path = DATA / "stats-cache.json"
    cache = read_json(cache_path, {})
    cutoff = time.time() - days * 86400
    today = datetime.date.today()
    day_list = [(today - datetime.timedelta(days=i)).isoformat() for i in range(days - 1, -1, -1)]
    totals = {a["id"]: dict.fromkeys(day_list, 0) for a in config()["accounts"]}
    worked = {a["id"]: dict.fromkeys(day_list, 0.0) for a in config()["accounts"]}
    weekly = {a["id"]: dict.fromkeys(day_list, None) for a in config()["accounts"]}
    chats = []
    projects, kinds = {}, {"yours": [0, 0], "automated": [0, 0]}   # [tokens, sessions]
    tracked = [(Path(p["path"]).resolve(), p["name"]) for p in snapshot()["projects"]]
    live_keys = set()
    for a in config()["accounts"]:
        if a["provider"] == "codex":
            root, glob = Path(a["home"]) / "sessions", "*/*/*/rollout-*.jsonl"
            titles = {}
            index = Path(a["home"]) / "session_index.jsonl"
            for line in (index.read_text(encoding="utf-8", errors="ignore").splitlines() if index.exists() else []):
                try:
                    row = json.loads(line)
                    titles[row["id"]] = row["thread_name"]
                except (ValueError, KeyError):
                    pass
        else:
            root, glob, titles = Path(a["home"]) / "projects", "*/*.jsonl", {}
        if not root.exists():
            continue
        # Several accounts may share one login folder (the default ~/.claude): count each folder once.
        if any(Path(o["home"]).resolve() == Path(a["home"]).resolve() and o["id"] != a["id"] and o["id"] in live_keys for o in config()["accounts"]):
            continue
        live_keys.add(a["id"])
        for path in root.glob(glob):
            long = "\\\\?\\" + os.path.abspath(path) if os.name == "nt" else str(path)   # past Windows' 260-character limit
            try:
                stat = os.stat(long)
            except OSError:
                continue
            if stat.st_mtime < cutoff:
                continue
            key = f"{a['id']}|{path}"
            hit = cache.get(key)
            if not hit or hit["mtime"] != stat.st_mtime or hit["size"] != stat.st_size or hit.get("v") != STATS_VERSION:
                try:
                    hit = {"mtime": stat.st_mtime, "size": stat.st_size, **_summarize_session(long, a["provider"])}
                except OSError:
                    continue
                cache[key] = hit
            sid = re.search(r"([0-9a-f]{8}-[0-9a-f-]{27})", path.name)
            automated = bool(sid and titles.get(sid.group(1), "").startswith(("Guardian review", "Daily Note")))
            session_tokens, session_work = 0, 0.0
            for day, tokens in hit["daily"].items():
                if day in totals[a["id"]]:
                    totals[a["id"]][day] += tokens
                    session_tokens += tokens
            for day, secs in hit["work"].items():
                if day in worked[a["id"]]:
                    worked[a["id"]][day] += secs
                    session_work += secs
            for day, pct in hit["weekly"].items():
                if day in weekly[a["id"]]:
                    weekly[a["id"]][day] = max(weekly[a["id"]][day] or 0, pct)
            if session_tokens or hit["first"] in day_list:
                kind = kinds["automated" if automated else "yours"]
                kind[0] += session_tokens
                kind[1] += 1
                cwd = hit.get("cwd")
                name = next((n for p, n in tracked if cwd and Path(cwd).resolve().is_relative_to(p)), None) or (Path(cwd).name if cwd else "Unknown")
                row = projects.setdefault(name, [0, 0, 0.0])
                row[0] += session_tokens
                row[1] += 1
                row[2] += session_work
                if session_tokens:
                    chats.append({"title": titles.get(sid.group(1)) if sid and titles.get(sid.group(1)) else name, "project": name, "account": a["name"],
                                  "tokens": session_tokens, "minutes": round(session_work / 60), "automated": automated})
    save_json(cache_path, cache)
    return {"days": day_list,
            "accounts": [{"id": a["id"], "name": a["name"], "provider": a["provider"], "daily": [totals[a["id"]][d] for d in day_list]}
                         for a in config()["accounts"] if a["id"] in live_keys],
            "workMinutes": [round(sum(worked[i][d] for i in worked) / 60) for d in day_list],
            "weekly": [{"id": a["id"], "name": a["name"], "values": [weekly[a["id"]][d] for d in day_list]}
                       for a in config()["accounts"] if a["id"] in live_keys and any(v is not None for v in weekly[a["id"]].values())],
            "chats": sorted([c for c in chats if not c["automated"]], key=lambda c: -c["tokens"])[:8],
            "projects": [{"name": n, "tokens": v[0], "sessions": v[1], "minutes": round(v[2] / 60)} for n, v in sorted(projects.items(), key=lambda x: -x[1][0])[:8]],
            "yours": {"tokens": kinds["yours"][0], "sessions": kinds["yours"][1]},
            "automated": {"tokens": kinds["automated"][0], "sessions": kinds["automated"][1]},
            "updated": time.time()}


def codex_sessions(query=""):
    """Saved Codex chats across every Codex account, newest first. A query must match every word in the title or folder."""
    found = {}
    for a in config()["accounts"]:
        if a["provider"] != "codex":
            continue
        index = Path(a["home"]) / "session_index.jsonl"
        if not index.exists():
            continue
        for line in index.read_text(encoding="utf-8", errors="ignore").splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            old = found.get(row["id"])
            if not old or row["updated_at"] > old["updated"]:
                found[row["id"]] = {"id": row["id"], "title": row["thread_name"], "updated": row["updated_at"], "account": a["id"], "home": a["home"]}
    words = query.lower().split()
    rows = sorted(found.values(), key=lambda r: r["updated"], reverse=True)
    folders_path = DATA / "chat-folders.json"
    folders = read_json(folders_path, {})
    dirty = False
    hit = lambda r: all(w in f"{r['title']} {r['cwd'] or ''}".lower() for w in words)
    for r in rows:
        if r["id"] not in folders:
            files = list((Path(r["home"]) / "sessions").glob(f"*/*/*/*{r['id']}*.jsonl"))
            folders[r["id"]] = None
            if files:
                try:
                    first = json.loads(files[0].open(encoding="utf-8").readline())
                    folders[r["id"]] = (first.get("payload") or first).get("cwd")
                except (ValueError, OSError):
                    pass
            dirty = True
        r["cwd"] = folders[r["id"]]
    if dirty:
        save_json(folders_path, folders)
    # Automated runs (guardian reviews, daily notes) are not chats you would ask for by name.
    automated = lambda r: r["title"].startswith(("Guardian review", "Daily Note")) and not any(w in ("guardian", "daily") for w in words)
    return [r for r in rows if hit(r) and not automated(r)]


def resume_chat(query, account_id=None):
    """Bring a saved Codex chat back as a live Herdr terminal (or reuse the one already open for it)."""
    if re.fullmatch(r"[0-9a-f-]{36}", query):
        matches = [r for r in codex_sessions() if r["id"] == query]
    else:
        matches = codex_sessions(query)
    if account_id:
        matches = [r for r in matches if r["account"] == account_id]
    if not matches:
        raise ValueError(f"No saved Codex chat matches {query!r}")
    bases = {re.sub(r"\s*\(\d+\)$", "", r["title"]) for r in matches}
    if len(bases) > 1:
        return {"ambiguous": [{k: r[k] for k in ("id", "title", "updated", "cwd")} for r in matches[:10]]}
    chat = matches[0]   # newest session with that name
    for t in core_terminals():
        if t.get("state") == "live" and hc("get", t["address"], "--json").get("labels", {}).get("herdr.session") == chat["id"]:
            return {"terminal": t["address"], "title": chat["title"], "reused": True}
    cwd = chat["cwd"] if chat["cwd"] and Path(chat["cwd"]).is_dir() else str(Path.home())
    owner = next((p for p in snapshot()["projects"] if chat["cwd"] and Path(chat["cwd"]).resolve().is_relative_to(Path(p["path"]).resolve())), None)
    labels = ["--label", "herdr.account=" + chat["account"], "--label", "herdr.role=chat", "--label", "herdr.session=" + chat["id"]]
    if owner:
        labels += ["--label", "herdr.project=" + owner["id"]]
    argv = [config()["hc"], "run", "--bg", "--json", "--outlive-parent", "--cwd", cwd, "--name", "chat-" + chat["id"][:8], *labels,
            config()["python"], str(ROOT / "router.py"), "resume-run", chat["id"], "--account", chat["account"]]
    result = json.loads(run(argv).stdout)
    return {"terminal": result.get("address"), "title": chat["title"], "account": chat["account"], "project": owner["id"] if owner else None, "reused": False}


def resume_run(session_id, account_id):
    a = account(account_id)
    cfg = config()
    instructions = ((f"All coding work MUST read and follow {cfg['ponytail']}. " if cfg.get("ponytail") else "")
                    + f"Read and follow the coordination policy at {ROOT / 'POLICY.md'}.")
    command = [cfg["codex"], "--no-daemon", "resume", session_id, "-c", "forced_login_method=\"chatgpt\"",
               "-c", "developer_instructions=" + json.dumps(instructions)]
    return subprocess.call(command, env=environment(a))


def setup():
    """First run on a new machine: detect tools, write config.json, install the layout, fetch starter Pokemon."""
    home = Path.home()
    local = Path(os.environ.get("LOCALAPPDATA", home / "AppData/Local"))
    def find(name, *fallbacks):
        found = shutil.which(name)
        return found or next((str(f) for f in fallbacks if Path(f).exists()), str(fallbacks[0]) if fallbacks else name)
    config_path = ROOT / "config.json"
    if not config_path.exists():
        example = read_json(ROOT / "config.example.json")
        counts = {"codex": 1, "claude": 1}
        for flag in ("codex", "claude"):
            if f"--{flag}" in sys.argv:
                counts[flag] = int(sys.argv[sys.argv.index(f"--{flag}") + 1])
        example["accounts"] = []
        example.update(python=sys.executable,
                       hc=find("hc", local / "Programs/herdr-core/hc.exe"),
                       codex=find("codex", local / "Programs/OpenAI/Codex/bin/codex.exe"),
                       claude=find("claude", home / ".local/bin/claude.exe"),
                       app=find("herdr-app", local / "Programs/herdr-app/herdr-app.exe"),
                       appHome=str(home / ".config/herdr-app"))
        save_json(config_path, example)
        for provider in ("codex", "claude"):
            for _ in range(counts[provider]):
                account_add(provider, plan="Plus" if provider == "codex" else "Pro")
        print("Wrote config.json - edit the account names/plans in it if they differ from yours.")
    print(json.dumps(install()))
    sys.path.insert(0, str(ROOT))
    import add_pokemon
    for name in ("treecko", "grovyle", "sceptile"):
        try:
            print(json.dumps(add_pokemon.add(name)))
        except Exception as exc:  # offline or rate-limited: the picker can download later
            print(f"Could not fetch {name} now ({exc}); use the Pokemon picker's More tab later.")
    add_pokemon.fetch_ui()
    sync_companions()
    print("Done. Open Herdr and switch to the Grove layout. Sign each account in with its Connect button.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("snapshot", "refresh", "install", "rollover"):
        sub.add_parser(name)
    sub.add_parser("statusline").add_argument("account", nargs="?")
    login = sub.add_parser("login")
    login.add_argument("account", choices=[a["id"] for a in config()["accounts"]])
    for name in ("launch", "coordinator"):
        p = sub.add_parser(name)
        if name == "launch":
            p.add_argument("account", choices=[a["id"] for a in config()["accounts"]])
        else:
            p.add_argument("--account", choices=[a["id"] for a in config()["accounts"]])
        p.add_argument("--project", default="herdr-workspace")
        p.add_argument("--role", choices=["coordinator", "worker", "chat", "deliverables", "backlog"], default="coordinator" if name == "coordinator" else "chat")
        p.add_argument("--task", default="")
        p.add_argument("--model")
        p.add_argument("--workdir")
    p = sub.add_parser("ready", help="verify a Codex account's native sandbox after first-use setup")
    p.add_argument("account", choices=[a["id"] for a in config()["accounts"]])
    p = sub.add_parser("account", help="list, add or remove accounts")
    p.add_argument("action", choices=["list", "add", "remove"])
    p.add_argument("--provider", choices=["codex", "claude"])
    p.add_argument("--id")
    p.add_argument("--name")
    p.add_argument("--plan", default="Plus")
    p.add_argument("--model")
    p.add_argument("--home")
    p = sub.add_parser("chats", help="search saved Codex chats")
    p.add_argument("query", nargs="?", default="")
    p.add_argument("--limit", type=int, default=25)
    p = sub.add_parser("resume", help="bring a saved Codex chat back as a live Herdr terminal")
    p.add_argument("query")
    p.add_argument("--account")
    p = sub.add_parser("resume-run")
    p.add_argument("session")
    p.add_argument("--account", required=True)
    sub.add_parser("stats")
    d = sub.add_parser("deliver", help="finished work for the user: list, add, set status, remove")
    d.add_argument("action", choices=["list", "add", "set", "remove", "ls"])
    d.add_argument("--id")
    d.add_argument("--title")
    d.add_argument("--project")
    d.add_argument("--path")
    d.add_argument("--kind", choices=["package", "report", "deploy", "files"])
    d.add_argument("--note")
    d.add_argument("--status", choices=list(DELIVERY_STATES))
    p = sub.add_parser("inbox", help="images to send to a chat: list, paste the clipboard's image, or add files")
    p.add_argument("action", choices=["list", "paste", "add"])
    p.add_argument("paths", nargs="*")
    sub.add_parser("pet-dex")
    p = sub.add_parser("pet-add", help="download and build one Pokemon's original sprites into the companion library")
    p.add_argument("query")
    p = sub.add_parser("open")
    p.add_argument("--project", required=True)
    p = sub.add_parser("project")
    for name in ("id", "name", "path", "status", "notes", "pokemon"):
        p.add_argument("--" + name)
    p = sub.add_parser("assign")
    p.add_argument("terminal")
    p.add_argument("project")
    p = sub.add_parser("delegate")
    p.add_argument("--project", required=True)
    p.add_argument("--brief", required=True)
    p.add_argument("--kind", choices=["coding", "research", "design", "review", "art"], default="coding")
    p.add_argument("--account")
    p.add_argument("--model")
    p.add_argument("--write", action="store_true")
    args = parser.parse_args()
    if args.command == "snapshot":
        result = snapshot()
    elif args.command == "refresh":
        result = refresh()
    elif args.command == "statusline":
        statusline(args.account)
        return
    elif args.command == "install":
        result = install()
    elif args.command == "project":
        result = project_edit(args)
    elif args.command == "assign":
        result = assign(args.terminal, args.project)
    elif args.command == "ready":
        result = mark_ready(args.account)
    elif args.command == "account":
        if args.action == "list":
            result = [{k: a[k] for k in ("id", "name", "provider", "plan", "home")} for a in accounts_list()]
        elif args.action == "add":
            if not args.provider:
                raise ValueError("Give --provider codex or claude")
            result = account_add(args.provider, args.name, args.plan, args.model, args.home, args.id)
        else:
            result = account_remove(args.id)
    elif args.command == "chats":
        result = [{k: r[k] for k in ("id", "title", "updated", "account", "cwd")} for r in codex_sessions(args.query)[:args.limit]]
    elif args.command == "resume":
        result = resume_chat(args.query, args.account)
    elif args.command == "resume-run":
        sys.exit(resume_run(args.session, args.account))
    elif args.command == "stats":
        result = usage_stats()
    elif args.command == "deliver":
        result = deliverables(args.action, id=args.id, title=args.title, project=args.project, path=args.path, kind=args.kind, note=args.note, status=args.status)
    elif args.command == "inbox":
        result = inbox(args.action, args.paths)
    elif args.command == "pet-dex":
        sys.path.insert(0, str(ROOT))
        import add_pokemon
        built = add_pokemon.downloaded()
        result = [{**r, "built": r["id"] in built} for r in add_pokemon.dex()]
    elif args.command == "pet-add":
        sys.path.insert(0, str(ROOT))
        import add_pokemon
        result = add_pokemon.add(args.query)
        sync_companions()
    elif args.command == "open":
        os.startfile(project(args.project)["path"])
        result = {"opened": args.project}
    elif args.command == "delegate":
        result = delegate(args)
    elif args.command == "rollover":
        folder = os.environ.get("HERDR_SESSION")
        if not folder:
            raise RuntimeError("Run rollover from a Grove coordinator")
        save_json(Path(folder) / "rollover.json", {"at": time.time()})
        result = {"requested": True, "note": "Save the handoff and finish your turn; the supervisor switches once idle."}
    elif args.command == "login":
        a = account(args.account)
        code = subprocess.call(login_command(a), env=environment(a))
        if code == 0:
            value = refresh_one(a)
            if not value.get("authenticated"):
                raise RuntimeError("Sign-in returned but this isolated profile still has no subscription login")
            print(f"\n{a['name']} connected. The account card will update automatically.\n")
        sys.exit(code)
    else:
        if args.command == "coordinator":
            s = refresh()
            eligible = [a for a in s["accounts"] if not args.account or a["id"] == args.account]
            args.account = choose(eligible, "coding", config()["reservePercent"])["id"]
        sys.exit(launch(args.account, args.project, args.role, args.task, args.model, args.command == "coordinator", args.workdir))
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        if len(sys.argv) > 1 and sys.argv[1] == "setup":
            setup()
            sys.exit(0)
        main()
    except (RuntimeError, ValueError, OSError, StopIteration, subprocess.TimeoutExpired) as exc:
        print(json.dumps({"error": str(exc) or "Unknown account or project"}), file=sys.stderr)
        sys.exit(1)
