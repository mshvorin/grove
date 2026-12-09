# Grove

![Grove](preview.png)

A personal native [Herdr](https://herdr.dev) layout: usage-aware account router, project tracker, a
split-screen strip for chats, and a Mystery Dungeon Pokemon companion per agent.

Subscription logins only (Codex Plus, Claude Pro). No API keys, no copied tokens.

## Layout of this repo (Herdr shared-layout format)
- `layouts/grove.json` - the layout (forest-green theme, sidebar, split-screen strip under the tabs).
- `mods/grove/` - the mod: accounts and usage, project tracker, agents card, per-agent Pokemon, split strip.
- `router.py` and friends - the Python backend the mod runs (usage probes, account chooser, setup).
- `RECIPE.md` - the brief to rebuild it from scratch.

**Heads up:** the mod runs programs (`exec`): it calls `router.py`, which in turn runs `codex`, `claude`, `hc`
and `git`, and it downloads sprites from github.com. It reads files outside its own folder (each account's
login/usage folders, project paths you add). Read `router.py` before installing.

## Install
Needs Herdr, Python 3.11+, Pillow (`pip install pillow`), and the Codex and/or Claude CLIs you plan to use.

    python router.py setup                  # one Codex account + one Claude account
    python router.py setup --codex 2 --claude 1

`setup` detects tool paths, writes `config.json`, installs the layout into Herdr, and downloads the original
Mystery Dungeon sprites on your machine (they are not part of this repo). Then open Herdr, switch to the
**Grove** layout and press **Connect** on each account card to sign in.

## Accounts are a list
    python router.py account list
    python router.py account add --provider codex            # Codex B, C, ...
    python router.py account add --provider claude --plan Max
    python router.py account remove --id codex-b
    python router.py install                                  # refresh the app after changing accounts

Each extra account gets its own isolated login folder under `data/accounts/`.

## Pokemon
Right-click the agents heading in the sidebar -> **More Pokemon** to download any species. Each agent gets its own.

## Privacy
`data/` holds login state and is git-ignored. Never commit it.

Sprites and item art are (c) Nintendo / Chunsoft, collected by the PMDCollab community; they are downloaded
from https://github.com/PMDCollab on demand and are not redistributed here.
