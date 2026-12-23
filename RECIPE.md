# Grove

A night-forest window for people who run several Codex and Claude logins. Each agent has a role, a Pokémon and its own
terminal. The sidebar shows what is left on every login and who is waiting for you. Subscription logins only, no API keys.

![Grove](preview.png)

## What you see
- **Sidebar (320px, `#101b15`, accent `#7be08f`):** the Grove header with a 40px portrait and a gear; Grove Chat; Wake or
  focus Treecko; one card per login (name, email, plan, 5-hour and weekly bars with "% left" and the reset time, chats,
  New chat); project cards; the Agents card fixed to the bottom.
- **Agents card:** one row per role: Pokémon, name, job, status, login buttons, pin and peek. Urgent rows come first.
  Helpers sit under the agent that started them. The team walks along the card's top edge without taking up space.
- **Strip under the tabs (40px):** Single, Stack, Side, Grid, Main L, Main T, Center; a "needs you" button; a chip per chat;
  Pin layout, Free panes, Layouts, Choose terminals.
- **Work area:** terminals, each with a 32px header showing the Pokémon, role, login and address. Files and Changes open on the right.
- **Dialogs:** Grove Chat (navy, tables and diagrams), project tracker, Deliverables, Statistics (pixel font, blue
  panels), Pokémon library, Send an image, saved layouts, saved chats.

## How it behaves
- Working is green and walks. Blocked is amber and comes to the front. Done is blue and poses. Idle is muted and sleeps.
- Click a Pokémon for its move. Right-click it, or the Agents heading, to change it.
- An arrangement splits the chosen chats inside the same window. Pin keeps it. Free panes gives each chat its own pane.
- Long jobs skip logins that are signed out, duplicated, not set up or below the 20% reserve. Old readings show as unknown.
- A message to a busy agent, or one with a draft in its input, is queued. Grove never answers an approval prompt.
- The lead moves to another Codex login when its own runs low, using its written handoff.

## Built from
- `layouts/grove.json`: root `colors`, the shipped `sheet-tabs`, `sheet-pane`, `files` and `changes` mods, and two `grove`
  blocks with `view: "sidebar"` and `view: "layout-bar"`.
- `mods/grove/main.js`: one `View` with roles chosen by `props.view`. Uses `terminals`, `agents`, `layout.set`, `openOverlay`,
  `shared`/`setShared`, `pickFiles`, `notify`, and `exec` to run `router.py`.
- `router.py`: usage readings, login choice, roles, queue, deliverables, statistics, setup and install. State is JSON in `data/`.
- `share.py`: `doctor`, `team` and `role`. `demo/`: a second Herdr home and a second herdr-core session with sample data.
- Art: PMDCollab sprites, converted to lossless WebP on the user's PC by `build_pixel_sprites.py`. The files are never committed.

## Watch out
- Windows only: file locks use `msvcrt`, and dragging files out uses a small helper built from `dragout.cs` during setup.
- A layout passed to `layout.set` may be at most 16 levels deep. Split layouts merge redundant rows to stay under it.
- Reading the shared snapshot once per color lookup is slow enough to interrupt a render. Read it once per render.
- Claude usage appears only after a reply in a Grove Claude chat.
- The project with id `herdr-workspace` is the home project. Keep the id; the name is yours.
- The lead needs a Codex login and the Dispatcher needs a Claude login.

## Done when
- `python router.py doctor` shows no FIX lines, and `herdr-app check` passes for `mods/grove`.
- `python router.py demo` opens eight agents with one needing you, three working, one done and three idle.
- Every arrangement in the strip works with eight chats, and Single brings back the normal view.
- `python router.py team export` makes a file with no login, chat, project or folder in it.
