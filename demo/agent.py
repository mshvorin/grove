"""A pretend agent for the Grove demo: prints a short sample chat and reports a status to Herdr. It calls nothing."""
import json
import sys
import time
from pathlib import Path

GREEN, DIM, BOLD, AMBER, OFF = "\x1b[38;2;123;224;143m", "\x1b[38;2;127;154;137m", "\x1b[1m", "\x1b[38;2;242;180;90m", "\x1b[0m"


def report(state):
    sys.stdout.write(f"\x1b]7501;state={state}:app=codex\x1b\\")
    sys.stdout.flush()


def show(line):
    color = {">": BOLD, "+": GREEN, "?": AMBER, "-": DIM}.get(line[:1], "")
    print(f"{color}{line}{OFF}", flush=True)


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    me = json.loads(Path(__file__).with_name("scenes.json").read_text(encoding="utf-8"))["agents"][sys.argv[1]]
    sys.stdout.write(f"\x1b]0;{me['title']}\x07")
    for line in me["lines"]:
        show(line)
    if me["state"] != "working":
        report("working")      # a turn has to run before it can end
        time.sleep(0.5)
    report(me["state"])
    step = 0
    while True:
        time.sleep(4)
        if me["state"] == "working" and me.get("loop"):
            show(me["loop"][step % len(me["loop"])])
            step += 1


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
