<h1 align="center">Grove</h1>

<p align="center"><b>One calm window for your whole team of coding agents.</b><br>
A <a href="https://herdr.dev">Herdr</a> layout for people who run Codex and Claude side by side.</p>

<p align="center"><a href="docs/grove-showcase.mp4"><img src="docs/showcase.webp" alt="Grove in motion: agents, accounts, layouts, chat, deliverables and statistics" width="900"></a></p>
<p align="center"><a href="docs/grove-showcase.mp4"><b>Watch the full video</b></a></p>

Grove gives every agent a job, a login and a Pokémon. You see who is working, who is waiting for you and how much of
each subscription is left. It uses the logins you already pay for: no API keys and no copied tokens.

## Try it first

No sign-in needed. The demo opens in its own window with made-up projects and pretend agents.

```powershell
python router.py demo          # open it
python router.py demo --stop   # close it and delete its files
```

You need [Herdr](https://herdr.dev), Python 3.11 or newer and Pillow (`python -m pip install pillow`).

## Install

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

Then open Herdr, press **Ctrl+Shift+L** until you see Grove, and press **Connect** on each account.

| You have | Run |
|---|---|
| One Codex and one Claude login | `install.ps1` |
| Two Codex logins and one Claude | `install.ps1 -Codex 2 -Claude 1` |
| A team file from a friend | `install.ps1 -Team my-grove-team.json` |

Something not working? `python router.py doctor` lists what is missing and how to fix it.

**Good to know:** Grove is Windows-only for now, and its lead agent runs on Codex, so you need at least one Codex login.

## What you get

| | |
|---|---|
| ![Agents and layouts](docs/team.png) | **Your team, side by side.** One click for columns, grids or a main chat with helpers around it. Amber means someone needs you. |
| ![Grove Chat](docs/chat.png) | **Grove Chat.** Talk to your lead with real tables and diagrams. Paste a screenshot and it goes along. |
| ![Deliverables](docs/deliverables.png) | **Deliverables.** Finished work in one list: Ready, Live or Done. Drag files straight out. |
| ![Statistics](docs/stats.png) | **Statistics.** Thirty days of work as an adventure: team report, dungeon map and badges. |
| ![Projects](docs/tracker.png) | **Projects.** Each one with its folder, next step and chats, beside the logins that can run it. |
| ![Pokémon](docs/pets.png) | **Pokémon.** Pick any of about 960. They walk, rest or call for you depending on what the agent is doing. |

**Behind the scenes**
- New long jobs go to a login with enough left. Grove keeps 20% in reserve and shows unknown readings as unknown.
- The lead can move to another Codex login when one runs low. Its notes go with it.
- Messages to a busy agent wait in line. Grove never answers an approval prompt for you.

## The starter team

| Role | Pokémon | Job |
|---|---|---|
| Lead | Treecko | Talks with you, writes the brief, checks the result |
| Dispatcher | Metagross | Splits bigger jobs. Needs a Claude login |
| Builder | Bulbasaur | Writes and fixes code |
| Designer | Smeargle | Looks after how pages look and read |
| Reviewer | Noctowl | Reviews work it did not write |
| Tester | Golett | Runs the checks |
| Deliverables | Delibird | Keeps the list of finished work |
| Backlog | Xatu | Keeps ideas for later |

```powershell
python router.py role add --id writer --title Writer --pokemon mew --does "Writes the release notes"
python router.py role remove --id writer
```

## Share your team

Press **Ctrl+Shift+P** in Herdr and choose **Grove: share my team**, or run:

```powershell
python router.py team export                      # makes my-grove-team.json
python router.py team import my-grove-team.json   # adds the roles you don't have yet
```

The file holds role names, Pokémon and job descriptions. Grove leaves out your logins, chats, projects and folders.
**Job descriptions are your own words, so read the file before you send it.** Grove points out any that seem to contain an
email, link, folder or long number.

## Accounts

```powershell
python router.py account add --provider codex              # another Codex login
python router.py account add --provider claude --plan Max
python router.py account remove --id codex-b
python router.py install                                   # refresh Grove after a change
```

Each extra login gets its own folder under `data/accounts/`.

## Privacy and safety

- `data/`, `config.json` and `mascot/` stay on your PC and are ignored by git. **`data/` holds sign-ins: never share it.**
- Grove runs programs: `router.py`, which runs `codex`, `claude` and `hc`. It reads your Codex and Claude folders to show
  usage and chats, and downloads sprites from GitHub. Read `router.py` before installing, as you would with anything like this.
- Agents keep their normal approval prompts.

## For tinkerers

| Path | What it is |
|---|---|
| `layouts/grove.json` | The window layout and colors |
| `mods/grove/` | The interface |
| `router.py` | Accounts, roles, queue and setup |
| `share.py` | `doctor`, `team` and `role` |
| `demo/` | The demo's sample data and pretend agents |
| `RECIPE.md` | The brief for rebuilding Grove from scratch |

After setup, run the tests with `python test_router.py` and `python test_share.py`.

## Credits

Sprites and item art are © Nintendo, Creatures, GAME FREAK and Chunsoft, collected by the
[PMDCollab](https://github.com/PMDCollab/SpriteCollab) community. They are downloaded to your PC when needed and are not
part of this repo, apart from what appears in the pictures and video. Grove is a fan project with no link to those companies.
The pixel font is [VT323](https://fonts.google.com/specimen/VT323) (SIL Open Font License).
