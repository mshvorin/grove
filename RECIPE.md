# Grove

A forest-green Herdr layout for people running several Codex and Claude subscriptions: usage bars per account,
a project tracker, a split-screen strip for chats, and one Mystery Dungeon Pokemon per agent that crawls along
the top of the agents card. Subscription logins only; no API keys.

![Grove](preview.png)

## What you see
- **Left sidebar (about 320px, #101b15 on #0e1612, accent #7be08f):** header "Grove" with the companion's
  40x40 expression portrait on its left and a gear; a "Connected accounts" section with one card per account
  (name, plan chip, 5-hour and weekly bars with "% left", chat count, "New chat +"); a "Projects" section
  with item-art cards (Open project tracker, Add, Edit); an "Agents" card at the bottom.
- **Agents card:** one row per agent, named after its Pokemon (unique per agent), grouped by urgency (needs you,
  working, idle, done); sub-agents and workers are indented under their parent with an arrow. The Pokemon
  crawls right, pauses, turns, crawls left along the card's top edge (animated WebP, no timers).
- **Strip under the tabs (40px):** Single / Stack / Side / Grid / Main L / Main T / Center arrangements,
  a chip per chat, and a "N need you" chip that jumps to the chat waiting on you.
- **Work area:** the normal terminal tabs, Files / Changes panels on the right.

## How it behaves
- Status colours: working green, blocked amber, done light blue, idle muted.
- Left-click a Pokemon: it plays its click animation in place, then resumes patrol. Right-click the agents
  heading: library popup (Moves, Expressions, More Pokemon with search and on-demand download).
- Picking an arrangement splits chats inside the main layout (not a new window) and remembers the previous one.
- Accounts below a 20% reserve, not signed in, duplicate, or not sandbox-ready are skipped when choosing
  where to run work. Workers started by a coordinator appear under it.

## Built from
- `layouts/grove.json`: root `colors` override (forest palette), the shipped `tabs`, `files`, `changes`
  mods, and a `layout-strip` block (40px) running `mod: grove, props: {view: "layout-bar"}`.
- `mods/grove/main.js`: views `accounts`, `dashboard`, `layout-bar`, `pet-library`; uses `layout.set`, `run`
  (`agent.focus`, `tab.select`), `openOverlay`, `shared`/`setShared`, `exec` (runs `router.py`).
- `router.py`: usage probes, chooser, `account list|add|remove`, `setup`, `install`, `pet-add`.
- Art: PMDCollab SpriteCollab portraits and sprites, converted to lossless WebP by `build_pixel_sprites.py`;
  downloaded on the user's machine, never committed.

## Install
Clone, then `python router.py setup --codex N --claude M`; or copy `layouts/grove.json` to `~/.config/herdr-app/layouts/`
and `mods/grove/` to `~/.config/herdr-app/mods/`, then run setup for the paths and sprites. Switch with `layout.switch grove`.
