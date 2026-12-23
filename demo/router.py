"""The demo's stand-in for router.py: the real one, with every reading and every message replaced by samples."""
import json
import math
import datetime
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import grove_router as grove   # noqa: E402  the real router.py, copied under this name by demo.py

SCENES = json.loads((HERE / "scenes.json").read_text(encoding="utf-8"))
ALLOWED = {"snapshot", "refresh", "install", "stats", "deliver", "image-queue", "inbox", "chat-transcript", "pet-dex", "project", "chats", "team", "role"}


def usage(account):
    now, row = time.time(), next(a for a in SCENES["accounts"] if a["id"] == account["id"])
    value = {"authenticated": True, "email": row["email"], "plan": row["plan"], "checkedAt": now, "quotaAt": now, "windows": [
        {"name": name, "minutes": minutes, "used": used, "resetsAt": now + left, "observedAt": now}
        for (name, minutes, left), used in zip((("five_hour", 300, 9200), ("seven_day", 10080, 310000)), row["used"])]}
    grove.save_json(grove.quota_path(account["id"]), value)
    return value


def stats(days=30):
    today = datetime.date.today()
    wave = lambda i, k: 0 if (i + k) % 11 == 4 else int(9e5 + 7e5 * math.sin(i / (2.3 + k)) + 9e4 * ((i * (k + 3)) % 7))
    accounts = [{"id": a["id"], "name": a["name"], "provider": a["provider"], "daily": [max(0, wave(i, k)) for i in range(days)]} for k, a in enumerate(SCENES["accounts"])]
    total = sum(sum(a["daily"]) for a in accounts)
    names = [p["name"] for p in SCENES["projects"][1:]]
    agents = list(SCENES["agents"].values())
    return {"days": [(today - datetime.timedelta(days=days - 1 - i)).isoformat() for i in range(days)], "accounts": accounts,
            "workMinutes": [40 + (i * 37) % 160 for i in range(days)],
            "weekly": [{"id": a["id"], "name": a["name"], "values": [min(96, 8 + (i % 7) * (9 + k)) for i in range(days)]} for k, a in enumerate(SCENES["accounts"])],
            "chats": [{"title": a["title"], "project": names[i % 3], "account": a["account"], "tokens": 4_200_000 - i * 410_000, "minutes": 95 - i * 9, "automated": False} for i, a in enumerate(agents)],
            "projects": [{"name": n, "tokens": int(total * share), "sessions": s, "minutes": m} for n, share, s, m in zip(names, (.46, .33, .21), (31, 24, 12), (1260, 840, 410))],
            "yours": {"tokens": int(total * .9), "sessions": 58}, "automated": {"tokens": int(total * .1), "sessions": 9}, "updated": time.time()}


def transcript(_target):
    now = datetime.datetime.now(datetime.timezone.utc)
    return {"address": _target, "account": "Codex A", "accountId": "codex-a", "state": "working", "activity": {"calls": 14, "compactions": 0}, "context": [48200, 272000],
            "messages": [{"role": r, "text": t, "timestamp": (now - datetime.timedelta(minutes=8 - i * 2)).isoformat()} for i, (r, t) in enumerate(SCENES["chat"])]}


grove.refresh_one, grove.usage_stats, grove.chat_transcript, grove.codex_sessions = usage, stats, transcript, lambda query="": []

if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command not in ALLOWED or command == "image-queue" and sys.argv[2:3] != ["list"] and sys.argv[2:3] != ["drain"]:
        print(json.dumps({"error": "This is the demo: nothing is signed in, sent or launched. Run setup to use Grove for real."}), file=sys.stderr)
        sys.exit(1)
    if command in ("team", "role"):
        sys.modules["router"] = grove
        import share
        sys.exit(share.main(sys.argv[1:]))
    grove.main()
