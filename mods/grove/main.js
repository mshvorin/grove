import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { layout, theme, run, agents, terminals, spaces, focused, exec, checking, shared, setShared, props, openOverlay, closeOverlay, pickFolder, window, notify, nextCommand, readTextFile, writeTextFile, pickFiles, hc } from "herdr";

const PYTHON = "__GROVE_PYTHON__";
const SCRIPT = "__GROVE_SCRIPT__";
// Real file drag out of Deliverables (see grove/dragout.cs): one helper runs while Deliverables is open;
// a press on a row only writes this note, so clicks never start a process.
const DRAG_HELPER = SCRIPT.replace(/[\\/][^\\/]+$/, "") + "/grove/dragout.exe";
const DRAG_ARM = SCRIPT.replace(/[\\/][^\\/]+$/, "") + "/out/dragout.arm";
const GREEN = "#8BE28F";
const GOLD = "#B6E37A";
// Original Mystery Dungeon item sprites (PMDCollab RawAsset), one per project by name hash; native integer 2x.
const PROJECT_ITEMS = ["Gummi_Green", "Gummi_Blue", "Gummi_Orange", "Gummi_Purple", "Gummi_Yellow", "Gummi_Pink", "Orb_Blue", "Orb_Green", "Seed_Red", "Berry_Oran", "Berry_Sitrus", "Apple_Gold"];
const itemFor = id => PROJECT_ITEMS[[...String(id)].reduce((n, c) => n + c.charCodeAt(0), 0) % PROJECT_ITEMS.length];
// Any number of accounts: colour by provider and position among that provider's accounts.
const CODEX_COLORS = ["#5FD4B5", "#E5B45A", "#6FB1FF", "#C58BFF", "#E58BC0"];
const CLAUDE_COLORS = ["#E8785F", "#F0A35E", "#D9708F", "#C9824A"];
const ACCOUNT_COLOR = new Proxy({}, { get: (_t, id) => {
  const all = shared(DATA)?.accounts ?? [];
  const a = all.find(x => x.id === id);
  if (!a) return undefined;
  const palette = a.provider === "claude" ? CLAUDE_COLORS : CODEX_COLORS;
  return palette[all.filter(x => x.provider === a.provider).findIndex(x => x.id === id) % palette.length];
} });
const AMBER = "#E5B870";
const RED = "#EC8D90";
const DATA = "grove.snapshot";
const PET = "grove.pet.species";
const SIZE = "grove.pet.size";
// Small = the game's own pixel size (the 2x clips shown at exactly half, so every pixel is whole).
const scaleNow = () => (shared(SIZE) ?? "small") === "small" ? 0.5 : 1;
const px = n => Math.round(n * scaleNow());
const FACE = "grove.pet.face";
const CLICK = "grove.pet.click";
const CHATPETS = "grove.pet.chats";
const HELPERPETS = "grove.pet.helpers";
const STATE_MOVE = { working: "Walk", blocked: "Pain", error: "Pain", done: "Pose", idle: "Sleep" };
const DIRECTIONS = ["Down", "DownRight", "Right", "UpRight", "Up", "UpLeft", "Left", "DownLeft"];
const nice = name => String(name).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
// Integer upscale when it fits the box, integer 1/n downscale when it does not.
const fit = (w, h, box) => { const f = box / Math.max(w, h); const k = f >= 1 ? Math.min(4, Math.floor(f)) : 1 / Math.ceil(1 / f); return { w: Math.round(w * k), h: Math.round(h * k) }; };
const baseName = path => (path ?? "").replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "Project";
const text = (value, size = 12, color = null) => div().text_size(size).when(Boolean(color), e => e.text_color(color)).child(String(value));
const live = () => terminals().filter(t => t.state === "live" && (t.reported || t.program?.agent || t.status));
const label = (t, key) => t.labels?.[`herdr.${key}`] ?? null;
// A pinned chat is the main chat: always first in the agents list and the top strip, across restarts.
const PIN = "grove.pinned";
const pinKey = c => label(c, "session") || `${label(c, "project") ?? ""}:${c.title ?? c.name ?? c.address}`;
const pinnedKeys = () => shared(PIN) ?? [];
const isPinned = c => pinnedKeys().includes(pinKey(c));
function setPin(c, on) {
  const rest = pinnedKeys().filter(k => k !== pinKey(c));
  setShared(PIN, on ? [pinKey(c), ...rest] : rest);
  const sel = shared(SEL) ?? [];
  if (shared(SAVED) && sel.length) openSplit(sel, shared(PRESET) ?? "grid");   // an open split follows the pin straight away
}
const pinnedFirst = list => {
  const order = a => { const c = live().find(x => x.address === a); const i = c ? pinnedKeys().indexOf(pinKey(c)) : -1; return i < 0 ? 99 : i; };
  return [...list].sort((a, b) => order(a) - order(b));   // stable: pinned chats in pin order, then the rest as they were
};
const NICK = "grove.nicks";
const LAYOUTS = "grove.layouts";
const chatTitle = t => (shared(NICK) ?? {})[t.address] || agents().find(a => a.address === t.address)?.title || t.title || t.name || t.address;
// Roles (data/roles.json): one Pokemon per job. The live chat with the role's project and kind holds it,
// A named terminal owns its role exclusively; a stale preference leaves the role vacant.
const roleHolders = (roles, chats) => {
  const out = {}, taken = new Set();
  for (const r of roles ?? []) {
    const fits = chats.filter(c => !temporaryHelper(c) && !taken.has(c.address) && label(c, "project") === r.project && (label(c, "role") ?? "chat") === r.kind);
    const c = r.prefer ? fits.find(c => c.address === r.prefer) : fits[0];
    if (c) { out[c.address] = r; taken.add(c.address); }
  }
  return out;
};
const rolePet = r => r.pokemon ?? shared(PET) ?? "treecko";
const temporaryHelper = c => label(c, "role") === "worker" && Boolean(label(c, "coordinator"));
const chatState = t => typeof t.status === "string" ? t.status : t.status?.state ?? "idle";
// Split view: a window overlay whose layout tree holds the chosen live terminals in many arrangements.
const PRESETS = [["cols", "Columns"], ["rows", "Rows"], ["grid", "Grid"], ["grid3", "Grid 3-wide"], ["grid2", "Grid 2-wide"], ["main-left", "Main left"], ["main-top", "Main top"], ["center", "Main center"]];
function splitTree(a, preset) {
  const b = (x, w) => ({ type: "block", content: { terminal: x }, ...(w ? { size: { weight: w } } : {}) });
  // A visible seam between chats: a gap of dark desk with a brighter line down the middle.
  const box = (type, children, w) => ({ type, children, gap: 8, background: "#060b08", divider: { width: 2, color: "#7fb596", hover: "accent" }, ...(w ? { size: { weight: w } } : {}) });
  const grid = cols => box("column", Array.from({ length: Math.ceil(a.length / cols) }, (_, i) => box("row", a.slice(i * cols, i * cols + cols).map(x => b(x)))));
  if (a.length === 1) return b(a[0]);
  switch (preset) {
    case "rows": return box("column", a.map(x => b(x)));
    case "grid": return grid(Math.ceil(Math.sqrt(a.length)));
    case "grid3": return grid(3);
    case "grid2": return grid(2);
    case "main-left": return box("row", [b(a[0], 2), box("column", a.slice(1).map(x => b(x)), 1)]);
    case "main-top": return box("column", [b(a[0], 2), box("row", a.slice(1).map(x => b(x)), 1)]);
    case "center": {
      if (a.length < 3) return box("row", a.map(x => b(x)));
      const half = Math.ceil((a.length - 1) / 2);
      return box("row", [box("column", a.slice(1, 1 + half).map(x => b(x)), 1), b(a[0], 2), box("column", a.slice(1 + half).map(x => b(x)), 1)]);
    }
    default: return box("row", a.map(x => b(x)));
  }
}
// Split view replaces the main work area of the Grove layout with the chosen live terminals, in place
// (no extra window). The original tree is kept in shared() so Close restores it exactly.
const SAVED = "grove.split.saved";
const SEL = "grove.split.sel";
const PRESET = "grove.split.preset";
// A pinned layout { preset, chats: [pinKey] } is kept: automatic re-arrangements use its preset, and
// Grove brings it back after an update or reinstall resets the layout. Your own choices move the pin.
const LPIN = "grove.layout.pin";
function swapMain(node, replacement) {
  if (node.id === "main") return replacement;
  return node.children ? { ...node, children: node.children.map(c => swapMain(c, replacement)) } : node;
}
function openSplit(terminals, preset = "grid", yours = false) {
  if (!terminals.length) return;
  const pin = shared(LPIN);
  if (pin && !yours) preset = pin.preset;
  const saved = shared(SAVED) ?? layout();
  if (!saved || typeof saved !== "object") { notify({ title: "Split view", body: `layout() gave ${typeof saved}`, level: "error" }); return; }
  setShared(SAVED, saved);
  terminals = pinnedFirst(terminals);
  setShared(SEL, terminals);
  setShared(PRESET, preset);
  if (pin && yours) setShared(LPIN, { preset, chats: terminals.map(a => live().find(c => c.address === a)).filter(Boolean).map(pinKey) });
  try { run("layout.set", { layout: swapMain(saved, { ...splitTree(terminals, preset), id: "split-root" }) }); }
  catch (e) { notify({ title: "Split view", body: String(e.message ?? e), level: "error" }); }
}
// Put one more chat on the right of what is on screen (used when a chat is asked for by name).
function pullChat(address) {
  if (!address) return;
  const sel = shared(SEL) ?? [];
  if (shared(SAVED) && sel.length) { openSplit(sel.includes(address) ? sel : [...sel, address], shared(PRESET) ?? "cols"); return; }   // re-apply: the saved flag can outlive a reinstall
  // Preferred: a real pane beside the one you are in. Real panes drag, swap, resize and zoom natively.
  try { run("terminal.keep", { terminal: address, place: "right" }); return; } catch {}
  const here = focused()?.terminal;
  if (here && here !== address) openSplit([here, address], "cols");
  else run("agent.focus", { terminal: address });
}
// Turn the chosen chats into real Herdr panes: those drag by their top-centre grip, swap, resize and zoom natively.
function freePanes(list, preset) {
  const [first, ...rest] = list;
  closeSplit();
  if (first) try { run("agent.focus", { terminal: first }); } catch {}
  rest.forEach((a, i) => {
    const place = preset === "rows" || (preset === "grid" && i % 2 === 1) ? "down" : "right";
    try { run("terminal.keep", { terminal: a, place }); } catch {}
  });
}
function pinLayout(on) {
  const sel = shared(SEL) ?? [];
  setShared(LPIN, on && shared(SAVED) && sel.length ? { preset: shared(PRESET) ?? "grid", chats: sel.map(a => live().find(c => c.address === a)).filter(Boolean).map(pinKey) } : null);
}
// After an update or reinstall the layout file comes back without the split view. Put back the pinned
// layout, or else the split that was on screen, instead of leaving the bar showing a layout that is gone.
function restoreSplit() {
  const cur = layout();
  if (!cur || typeof cur !== "object") return;
  const has = JSON.stringify(cur).includes('"split-root"');
  const pin = shared(LPIN), chats = live();
  const list = pin ? pin.chats.map(k => chats.find(c => pinKey(c) === k)?.address).filter(Boolean)
    : (shared(SEL) ?? []).filter(a => chats.some(c => c.address === a));
  if (!list.length || (!pin && !shared(SAVED))) return;
  const want = pinnedFirst(list), preset = pin?.preset ?? shared(PRESET) ?? "grid";
  if (has && shared(PRESET) === preset && JSON.stringify(shared(SEL)) === JSON.stringify(want)) return;
  if (has && !pin) return;                     // a split is on screen and nothing is pinned: leave it alone
  if (!has) setShared(SAVED, cur);             // the saved original is stale after a reset; use what is on screen now
  openSplit(want, preset);
}
function closeSplit() {
  setShared(LPIN, null);                       // leaving split view is your choice, so it also unpins
  const saved = shared(SAVED);
  if (!saved) return;
  run("layout.set", { layout: saved });
  setShared(SAVED, null);
  setShared(SEL, []);
}
const EASE = { duration: 160, easing: "ease-out" };
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const STATE_LABEL = { blocked: "Needs your go-ahead", error: "Error", working: "Working", done: "Done", idle: "Idle" };
const ORDER = { blocked: 0, error: 1, working: 2, done: 3, idle: 4 };
const byUrgency = (a, b) => (ORDER[chatState(a)] ?? 5) - (ORDER[chatState(b)] ?? 5);
// Agents first, each followed by its own sub-agents; groups ordered by their most urgent member.
const parentOf = c => label(c, "coordinator") || (label(c, "role") === "chat" ? null : c.parent);   // explicit assignment wins over the terminal that launched it
const RECENT = "grove.recent";
const recency = c => (shared(RECENT) ?? {})[c.address] ?? c.status_ms ?? c.created_ms ?? 0;
// The main agent: the chat you marked main in the split strip, else the lead Claude chat, else the newest chat.
function mainAgent(chats) {
  const pinned = pinnedKeys().map(k => chats.find(c => pinKey(c) === k)).find(Boolean);
  if (pinned) return pinned;
  const sel = shared(SEL) ?? [];
  const marked = shared(SAVED) && chats.find(c => c.address === sel[0]);
  return marked || chats.find(c => c.program?.agent === "claude-code" && !parentOf(c)) || [...chats].sort((x, y) => recency(y) - recency(x))[0];
}
// Main agent first, then chats that need you, then the most recently active; sub-agents stay under their chat.
function groupAgents(chats) {
  const has = a => chats.some(c => String(c.address) === String(a));
  const kids = c => chats.filter(k => parentOf(k) && String(parentOf(k)) === String(c.address)).sort((x, y) => (ORDER[chatState(x)] ?? 5) - (ORDER[chatState(y)] ?? 5) || recency(y) - recency(x));
  const main = mainAgent(chats);
  const urgency = c => Math.min(ORDER[chatState(c)] ?? 5, ...kids(c).map(k => ORDER[chatState(k)] ?? 5));
  const stamp = c => Math.max(recency(c), ...kids(c).map(recency));
  const pinAt = c => { const i = pinnedKeys().indexOf(pinKey(c)); return i < 0 ? 99 : i; };
  const rank = c => c === main || kids(c).includes(main) ? -2 : pinAt(c) < 99 ? -1 : urgency(c) <= 1 ? 0 : 1;
  const seen = new Set();
  const family = c => {
    if (seen.has(c.address)) return [];
    seen.add(c.address);
    return [c, ...kids(c).flatMap(family)];
  };
  return chats.filter(c => !parentOf(c) || !has(parentOf(c))).sort((a, b) => rank(a) - rank(b) || (rank(a) === -1 ? pinAt(a) - pinAt(b) : rank(a) === 1 ? stamp(b) - stamp(a) : urgency(a) - urgency(b))).flatMap(family);
}
const stateColor = s => s === "working" ? GREEN : s === "blocked" || s === "error" ? AMBER : s === "done" ? "#A1B4ED" : theme().dim;

export default class Grove extends View {
  init(_props, cx) {
    this.data = shared(DATA) ?? { accounts: [], projects: [], reservePercent: 20 };
    this.width = ["dashboard", "stats"].includes(props()?.view) ? 900 : 320;
    this.refreshing = false;
    this.snapshotBusy = false;
    this.done = false;
    this.entered = false;
    this.error = "";
    this.happy = false;
    this.override = null;
    this.variant = 0;
    if (props()?.view === "pet-library" || props()?.view === "project-pet") {
      this.search = InputState.new({ placeholder: "Search by name or number" });
      this.search.on("change", (_e, cx) => cx.notify());
    }
    const view0 = props()?.view;
    if (view0 === "nickname") {
      this.nick = InputState.new({ value: props().current ?? "", placeholder: "Nickname for this chat" });
      this.nick.on("change", (_e, cx) => cx.notify()); this.nick.focus();
    }
    if (view0 === "layouts") {
      this.layoutName = InputState.new({ placeholder: "Name this arrangement" });
      this.layoutName.on("change", (_e, cx) => cx.notify());
    }
    if (view0 === "chat-browser") {
      this.chatQuery = InputState.new({ placeholder: "Search saved chats by title or folder" });
      this.chatQuery.on("change", (_e, cx) => this.searchChats(cx)); this.chatQuery.focus();
      this.chatResults = []; this.searchChats(cx);
    }
    this.handle = cx.focus_handle();
    if (view0 === "deliverables") {
      exec(DRAG_HELPER, ["--serve", DRAG_ARM], { timeout: 4 * 3600000 }).catch(() => {});   // exits at once if already running
      this.armWrite = readTextFile(DRAG_ARM).then(t => { this.armText = t; }).catch(() => { this.armText = null; });
      this.delivSearch = InputState.new({ placeholder: "Search this view" });
      this.delivSearch.on("change", (_e, cx) => cx.notify());
    }
    if (view0 === "images") {
      this.imgNote = InputState.new({ placeholder: "Add a message (optional)" });
      this.imgNote.on("change", (_e, cx) => cx.notify());
    }
    if (["nickname", "layouts", "chat-browser", "deliverables", "images"].includes(view0)) return;
    // One-time state flip; the native transitions do the animating (no polling).
    if (!checking()) cx.timer.after(16, cx => { this.entered = true; cx.notify(); });
    if (props()?.view === "edit") {
      const p = props().project ?? {};
      this.fields = {};
      for (const k of ["name", "path", "notes"]) {
        this.fields[k] = InputState.new({ value: p[k] ?? "", placeholder: k === "notes" ? "Next step or a short project note" : k });
        this.fields[k].on("change", (_e, cx) => cx.notify());
      }
      this.fields.name.focus();
      this.handle.focus();
      return;
    }
    // Cheap state check (not a frame clock): redraw as soon as another window changes the pet choices.
    cx.timer.every(400, cx => {
      const key = [shared(PET), shared(FACE), shared(CLICK), shared(SIZE), shared(PRESET), JSON.stringify(shared(CHATPETS)), JSON.stringify(shared(SEL)), shared(SAVED) ? 1 : 0].join("|");
      if (key !== this.petKey) { this.petKey = key; cx.notify(); }
      if ((props()?.view ?? "sidebar") === "sidebar") { this.watchUsage(); this.trackRecent(); this.pollDeliveries(); }
    });
    if (["split-bar", "split-picker", "layout-bar"].includes(props()?.view)) { this.sel = []; this.preset = "grid"; return; }
    if (checking()) return;
    const stale = () => Date.now() - (shared("grove.refreshedAt") ?? 0) > 120000;
    this.reload(cx, "snapshot");
    // Light snapshot poll (also picks up sign-in cache updates); network refresh only when stale.
    cx.timer.every(5000, cx => {
      if (!window()?.visible || ["menu", "pet-library", "project-pet", "split-bar", "split-picker", "layout-bar"].includes(props()?.view)) return;
      this.reload(cx, "snapshot");
      if (stale()) this.reload(cx, "auto");
    });
    if (stale()) this.reload(cx, "auto");
    if ((props()?.view ?? "sidebar") === "sidebar") {
      this.commands(cx);
      cx.timer.after(2500, () => { try { restoreSplit(); } catch {} });
      cx.timer.every(4000, () => { if (shared(LPIN)) try { restoreSplit(); } catch {} });
    }
  }

  // Sidebar-only test commands that run the same callbacks as clicks.
  commands(cx) {
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        const name = typeof command === "string" ? command : command?.name ?? command?.command;
        if (name === "account-menu") this.menu("chats", { account: this.data.accounts[0]?.id }, 360, 320, cx);
        else if (name === "project-menu") this.menu("project-chats", { project: "herdr-workspace" }, 380, 350, cx);
        else if (name === "edit-project") {
          const p = this.data.projects.find(p => p.id === "herdr-workspace") ?? this.data.projects[0];
          if (p) openOverlay({ mod: "grove", kind: "dialog", width: 520, height: 370, props: { view: "edit", project: p } });
        } else if (name === "project-pet") {
          const p = this.data.projects.find(p => p.id === "herdr-workspace") ?? this.data.projects[0];
          if (p) openOverlay({ mod: "grove", kind: "dialog", width: 640, height: 470, props: { view: "project-pet", project: p } });
        } else if (/^pull:/.test(name)) pullChat(name.split(":")[1]);
        else if (/^main:/.test(name)) { const a = name.split(":")[1], s = shared(SEL) ?? []; openSplit([a, ...s.filter(x => x !== a)], shared(PRESET) ?? "main-left"); }
        else if (/^move:/.test(name)) { const [, a, d] = name.split(":"), s = [...(shared(SEL) ?? [])], i = s.indexOf(a), j = i + Number(d); if (i >= 0 && j >= 0 && j < s.length) { [s[i], s[j]] = [s[j], s[i]]; openSplit(s, shared(PRESET) ?? "grid"); } }
        else if (name === "split") this.openPicker();
        else if (name === "split-exit") closeSplit();
        else if (/^split-all/.test(name)) openSplit(live().map(x => x.address), name.split(":")[1] ?? "grid");
        else if (name === "split-auto") openSplit(live().filter(x => chatState(x) === "working").map(x => x.address), "grid");
        else if (/^pet-face-/.test(name ?? "")) setShared(FACE, name.slice(9));
        else if (name === "pet-menu") this.petMenu();
        else if (name === "pet-report") notify({ title: "Pet resume check", body: JSON.stringify(this.lastWave ?? "no wave yet"), level: "info" });
        else if (name === "needs-me") this.focusNeedy();
        else if (name === "pet-size-large" || name === "pet-size-small") setShared(SIZE, name.slice(9));
        else if (name === "pet-more") this.petMenu({ tab: "more" });
        else if (name === "pet-expressions") this.petMenu({ tab: "faces" });
        else if (name === "pet-right") this.petMenu({ move: "Walk", direction: "Right" });
        else if (/^pet-/.test(name ?? "")) {
          const pose = name.slice(4);
          if (this.species().some(x => x.id === pose)) setShared(PET, pose);
          else if (pose === "happy") this.wave(cx);
          else if (["idle", "working", "attention", "sleep", "auto"].includes(pose)) this.override = pose === "auto" ? null : pose;
        } else if (name === "stats") this.openStats();
        else if (name === "chats") this.openChats();
        else if (name === "deliverables") this.openDeliverables();
        else if (name === "images") this.openImages();
        else if (name.startsWith("stats:")) openOverlay({ mod: "grove", kind: "dialog", width: 1180, height: 840, props: { view: "stats", tab: name.slice(6) } });
        else if (name.startsWith("deliv-open:")) openOverlay({ mod: "grove", kind: "dialog", width: 1480, height: 820, props: { view: "deliverables", open: name.slice(11) } });
        else if (/^pin:/.test(name)) { const c = live().find(x => x.address === name.slice(4)); if (c) { setPin(c, true); cx.notify(); } }
        else if (name === "free") freePanes(shared(SEL) ?? [], shared(PRESET) ?? "cols");
        else if (name === "agents-all") { this.agentsAll = !this.agentsAll; cx.notify(); }
        else if (name === "worktree") { const p = this.data.projects.find(p => /dashboard/i.test(p.name)) ?? this.data.projects[0]; openOverlay({ mod: "worktree", kind: "dialog", width: 520, height: 400, props: { folder: p.path } }); }
        else if (name === "layouts") this.openLayouts();
        else if (/^nick:/.test(name)) { const [, a, ...n] = name.split(":"); setShared(NICK, { ...(shared(NICK) ?? {}), [a]: n.join(":") }); cx.notify(); }
        else if (/^save-layout:/.test(name)) { const sel = shared(SEL) ?? [], chats = live(); setShared(LAYOUTS, [...(shared(LAYOUTS) ?? []).filter(l => l.name !== name.slice(12)), { name: name.slice(12), preset: shared(PRESET) ?? "grid", chats: sel.map(a => ({ address: a, title: chatTitle(chats.find(c => c.address === a) ?? { address: a }) })) }]); }
        else if (name === "tracker") this.openTracker();
        cx.notify();
      }
    });
  }

  async api(args) {
    const r = await exec(PYTHON, [SCRIPT, ...args], { timeout: 90000 });
    if (r.code !== 0) {
      let message = r.stderr || r.stdout;
      try { message = JSON.parse(message).error; } catch {}
      throw new Error(message || "The action could not be completed");
    }
    return JSON.parse(r.stdout);
  }

  async reloadNow() {
    this.data = await this.api(["snapshot"]);
    setShared(DATA, this.data);
  }

  // kind: "snapshot" (light local read), "auto" (background network, coalesced), "manual" (explicit click, never skipped).
  reload(cx, kind = "snapshot") {
    const net = kind !== "snapshot";
    if (net) {
      if (this.refreshing) return;
      if (kind === "auto" && shared("grove.refreshing") && Date.now() - (shared("grove.refreshStarted") ?? 0) < 90000) return;
      this.refreshing = true;
      this.done = false;
      setShared("grove.refreshing", true);
      setShared("grove.refreshStarted", Date.now());
      cx.notify();
    } else {
      if (this.snapshotBusy) return;
      this.snapshotBusy = true;
    }
    cx.spawn(async cx => {
      let ok = false;
      try {
        this.data = await this.api([net ? "refresh" : "snapshot"]);
        setShared(DATA, this.data);
        if (net) setShared("grove.refreshedAt", Date.now());
        this.error = "";
        ok = true;
      } catch (e) { this.error = String(e.message); }
      if (net) { this.refreshing = false; setShared("grove.refreshing", false); } else this.snapshotBusy = false;
      if (kind === "manual" && ok) {
        this.done = true;
        cx.timer.after(2200, cx => { this.done = false; cx.notify(); });
      }
      cx.notify();
    });
  }

  refreshButton(id, idle) {
    const t = theme();
    const icon = this.refreshing ? div().text_size(12).w(12).text_color(GREEN).frames(SPIN, 90)
      : this.done ? text("✓", 12, GREEN) : text("↻", 12);
    return this.button(id, h_flex().items_center().gap(5).child(icon)
      .child(text(this.refreshing ? "Checking…" : this.done ? "Updated" : idle, 11.5, this.done ? GREEN : null)),
      (_e, cx) => this.reload(cx, "manual"));
  }

  action(cx, args, done = null) {
    cx.spawn(async cx => {
      try {
        await this.api(args);
        const data = await this.api(["snapshot"]);
        setShared(DATA, data);
        this.data = data;
        if (done) done();
      } catch (e) { notify({ title: "Grove", body: String(e.message), level: "error" }); }
      cx.notify();
    });
  }

  button(id, title, fn, primary = false) {
    const t = theme();
    return h_flex().id(id).h(30).px(13).gap(6).items_center().justify_center().rounded(9).text_size(11.5)
      .bg(primary ? "#27603F" : t.raised)
      .border_1().border_color(primary ? "#4FA077" : t.border).shadow_sm()
      .text_color(primary ? "#DDF7E8" : t.foreground).when(primary, e => e.font_semibold()).cursor_pointer()
      .transition("opacity", EASE)
      .hover(s => s.border_color(primary ? "#8BE2AE" : "#5F9C7B").text_color(primary ? "#FFFFFF" : GREEN))
      .active(s => s.opacity(0.7))
      .on_click(fn).child(title);
  }

  // A sidebar action: colored icon badge, title and a live hint; the border lights up in its color on hover.
  tile(id, icon, title, hint, color, fn) {
    const t = theme();
    return h_flex().id(id).flex_1().min_w(0).gap(10).p(10).rounded(12).cursor_pointer()
      .bg(t.raised).border_1().border_color(t.border).shadow_sm()
      .transition("opacity", EASE).hover(s => s.border_color(color)).active(s => s.opacity(0.75))
      .on_click(fn)
      .child(div().size(32).flex_none().rounded(9).flex().items_center().justify_center()
        .bg(`${color}22`).border_1().border_color(`${color}66`).text_size(15).text_color(color).child(icon))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(text(title, 12).font_semibold().truncate())
        .child(text(hint, 10, t.dim).truncate()));
  }

  pill(value, color = GREEN) {
    return div().px(6).py(2).rounded(4).text_size(10).text_color(color).bg(theme().raised).child(value);
  }

  heading(title, right = null) {
    return h_flex().items_center().justify_between().mb(8)
      .child(text(`◆ ${title}`, 10.5, GOLD).font_semibold())
      .when(Boolean(right), e => e.child(right));
  }

  menu(view, values = {}, width = 340, height = 320, cx = null) {
    let at = "pointer";
    try {
      const m = cx.mouse_position(), v = cx.viewport_size();
      at = { x: Math.max(8, Math.min(m.x, v.width - width - 8)), y: Math.max(8, Math.min(m.y, v.height - height - 8)) };
    } catch {}
    openOverlay({ mod: "grove", kind: "popup", at, width, height, props: { view: "menu", menu: view, ...values } });
  }

  // Remember when each chat last changed state, so the agents list can show the most recently active first.
  pollDeliveries() {
    if (this.delivPolling || Date.now() - (this.delivAt ?? 0) < 20000) return;
    this.delivPolling = true; this.delivAt = Date.now();
    exec(PYTHON, [SCRIPT, "deliver", "list"], { timeout: 20000 }).then(r => {
      try { this.delivCount = JSON.parse(r.stdout).items.filter(i => i.status === "ready").length; } catch {}
    }).catch(() => {}).finally(() => { this.delivPolling = false; });
  }

  trackRecent() {
    this.lastState ??= {};
    const now = Date.now(), recent = { ...(shared(RECENT) ?? {}) };
    let changed = false;
    for (const c of live()) {
      const st = chatState(c);
      if (this.lastState[c.address] !== undefined && this.lastState[c.address] !== st) { recent[c.address] = now; changed = true; }
      this.lastState[c.address] = st;
    }
    if (changed) setShared(RECENT, recent);
  }

  watchUsage() {
    const reserve = this.data.reservePercent ?? 20;
    this.prevLeft ??= {};
    for (const a of this.data.accounts ?? []) {
      if (typeof a.remaining !== "number") continue;
      const before = this.prevLeft[a.id];
      for (const level of [reserve + 5, reserve]) {
        if (before !== undefined && before > level && a.remaining <= level)
          notify({ title: `${a.name} is at ${Math.round(a.remaining)}% left`, level: "warning", body: level === reserve ? "Below your reserve, so new work routes to another account." : "Getting close to your reserve." });
      }
      this.prevLeft[a.id] = a.remaining;
    }
  }

  openDeliverables() { openOverlay({ mod: "grove", kind: "dialog", width: 1480, height: 820, props: { view: "deliverables" } }); }
  // Send an image to a chat: paste from the clipboard, pick or drop files, preview, then send its path.
  openImages() { openOverlay({ mod: "grove", kind: "dialog", width: 1120, height: 760, props: { view: "images" } }); }

  inboxDo(args, cx) {
    this.imgBusy = true; this.imgError = ""; this.imgSent = "";
    cx.spawn(async cx => {
      try {
        const r = await this.api(["inbox", ...args]);
        this.imgs = r.items;
        if (r.added?.length) { this.imgSel = r.added[r.added.length - 1]; this.imgFull = false; }
      } catch (e) { this.imgError = String(e.message ?? e); }
      this.imgBusy = false; cx.notify();
    });
  }

  imagesView(cx) {
    const t = theme();
    if (!this.imgs && !this.imgBusy && !this.imgError) this.inboxDo(["list"], cx);
    const items = this.imgs ?? [];
    const sel = items.find(i => i.path === this.imgSel) ?? items[0];
    const chats = live();
    const roles = roleHolders(this.data?.roles, chats);
    const nameOf = c => { const r = roles[c.address]; return r ? `${this.species().find(x => x.id === rolePet(r))?.name ?? ""} · ${r.title}` : chatTitle(c); };
    const target = chats.find(c => c.address === this.imgTo) ?? chats.find(c => roles[c.address]?.id === "coordinator") ?? chats[0];
    const BW = 740, BH = 520, fit = sel ? (this.imgFull ? 1 : Math.min(1, BW / sel.w, BH / sel.h)) : 1;
    const kb = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
    const send = cx => {
      if (!sel || !target) return;
      const note = (this.imgNote.value() ?? "").trim().replace(/\s+/g, " ");
      const msg = `${note ? `${note} ` : ""}[image: ${sel.path}]`, to = target.address, who = nameOf(target);
      cx.spawn(async cx => {
        try {
          await hc(["send", to, msg]);
          run("terminal.send_key", { keys: "enter", terminal: to });
          this.imgSent = `Sent to ${who}`; this.imgError = ""; this.imgNote.set_value("");
        } catch (e) { this.imgError = `Could not send: ${e.message ?? e}`; }
        cx.notify();
      });
    };
    const head = h_flex().flex_none().h(52).px(16).gap(8).items_center().bg(t.surface).border_b_1().border_color(t.border)
      .child(text("Send an image", 15).font_semibold().flex_1())
      .child(this.button("img-paste", "⎘ Paste from clipboard", (_e, cx) => this.inboxDo(["paste"], cx)))
      .child(this.button("img-pick", "＋ Choose files", (_e, cx) => cx.spawn(async cx => { try { const p = await pickFiles({ multiple: true, prompt: "Add" }); if (p?.length) this.inboxDo(["add", ...p], cx); } catch {} })))
      .child(this.button("img-close", "Close", () => closeOverlay(props().overlay)));
    const stage = v_flex().flex_1().h_full().min_w(0).min_h(0).gap(8).p(14)
      .child(div().id("img-stage").flex_1().min_h(0).rounded(10).bg("#0B100D").border_1().border_color(t.border).overflow_scroll()
        .child(sel
          ? div().min_w_full().min_h_full().flex().items_center().justify_center().p(10).cursor_pointer()
              .on_click((_e, cx) => { this.imgFull = !this.imgFull; cx.notify(); })
              .tooltip(this.imgFull ? "Click to fit" : "Click for actual size")
              .child(image(sel.file).w(Math.round(sel.w * fit)).h(Math.round(sel.h * fit)))
          : v_flex().size_full().items_center().justify_center().gap(8)
              .child(text("◩", 40, t.dim))
              .child(text(this.imgBusy ? "Working…" : "Paste a screenshot, choose files, or drop images anywhere here.", 13, t.muted))))
      .when(Boolean(sel), e => e.child(h_flex().gap(12).child(text(sel.name, 12).truncate().flex_1())
        .child(text(`${sel.w} × ${sel.h} · ${kb(sel.size)} · ${this.imgFull ? "actual size" : fit < 1 ? `${Math.round(fit * 100)}%` : "100%"}`, 11, t.dim))));
    const side = v_flex().w(300).flex_none().h_full().p(14).gap(8).bg(t.surface).border_l_1().border_color(t.border)
      .child(text("SEND TO", 10, t.dim))
      .child(v_flex().id("img-targets").flex_1().min_h(0).overflow_y_scrollbar().gap(2).children(chats.map(c => {
        const on = target?.address === c.address;
        return h_flex().id(`img-to-${c.address}`).gap(8).px(8).py(6).rounded(7).items_center().cursor_pointer()
          .bg(on ? t.selected : "#00000000").when(!on, e => e.hover(s => s.bg(t.hover)))
          .on_click((_e, cx) => { this.imgTo = c.address; cx.notify(); })
          .child(text(on ? "●" : "○", 11, on ? GREEN : t.dim))
          .child(v_flex().flex_1().min_w(0).child(text(nameOf(c), 12).truncate()).child(text(`${STATE_LABEL[chatState(c)] ?? chatState(c)} · ${c.address}`, 10, t.dim)));
      })))
      .child(Input.new(this.imgNote).h(34).px(10).w_full().rounded(7).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))
      .child(this.button("img-send", target ? `Send to ${nameOf(target)}` : "No chat to send to", (_e, cx) => send(cx), true))
      .when(Boolean(this.imgSent), e => e.child(text(`✓ ${this.imgSent}`, 11.5, GREEN)))
      .when(Boolean(this.imgError), e => e.child(text(this.imgError, 11.5, AMBER)))
      .child(text("The chat gets the image's file path and reads it from there.", 10.5, t.dim));
    const strip = h_flex().id("img-strip").flex_none().h(84).px(14).gap(8).items_center().overflow_x_scroll().border_t_1().border_color(t.border)
      .children(items.map((i, k) => {
        const on = sel?.path === i.path, f = Math.min(64 / i.w, 56 / i.h);
        return div().id(`img-thumb-${k}`).flex_none().size(68).p(2).rounded(7).flex().items_center().justify_center().cursor_pointer()
          .bg(on ? t.selected : t.raised).border_1().border_color(on ? GREEN : t.border).tooltip(i.name)
          .on_click((_e, cx) => { this.imgSel = i.path; this.imgFull = false; cx.notify(); })
          .child(image(i.file).w(Math.max(1, Math.round(i.w * f))).h(Math.max(1, Math.round(i.h * f))));
      }));
    return v_flex().size_full().bg(t.background).text_color(t.foreground)
      .on_drop(({ paths }) => { if (paths?.length) this.inboxDo(["add", ...paths], cx); })
      .child(head)
      .child(h_flex().flex_1().min_h(0).items_stretch().child(stage).child(side))
      .when(items.length > 0, e => e.child(strip));
  }

  readyCount() { return (this.delivCount ?? 0); }

  loadDeliverables(cx) {
    this.delivLoading = true;
    cx.spawn(async cx => {
      try { this.deliv = await this.api(["deliver", "list"]); this.delivError = ""; } catch (e) { this.delivError = String(e.message); }
      this.delivLoading = false; cx.notify();
    });
  }

  setDelivery(id, status, cx) {
    cx.spawn(async cx => {
      try { await this.api(["deliver", "set", "--id", id, "--status", status]); } catch (e) { this.delivError = String(e.message); }
      this.loadDeliverables(cx);
    });
  }

  deliverablesView(cx) {
    const t = theme();
    if (!this.deliv && !this.delivLoading) this.loadDeliverables(cx);
    const all = this.deliv?.items ?? [];
    const projects = this.deliv?.projects ?? [];
    const filter = this.delivFilter ?? "active";
    const COLOR = { ready: AMBER, live: GREEN, done: t.dim };
    const WORDS = { ready: "Ready", live: "Live", done: "Done" };
    const NEXT = { ready: "live", live: "done", done: "ready" };
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const when = sec => { if (!sec) return ""; const d = new Date(sec * 1000), h = d.getHours(); return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
    const size = n => n == null ? "" : n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} bytes`;
    const extOf = name => { const m = /\.([A-Za-z0-9]{1,6})$/.exec(name || ""); return m ? m[1].toLowerCase() : ""; };
    const isFolderPath = p => Boolean(p) && !extOf(p);
    const TYPES = { exe: "Application", dll: "Application extension", json: "JSON file", txt: "Text document", md: "Markdown file", py: "Python file",
      ps1: "PowerShell script", cmd: "Windows command script", bat: "Windows batch file", zip: "Compressed (zipped) folder", pdf: "PDF document",
      csv: "CSV file", toml: "TOML file", asp: "ASP page", inc: "Include file", html: "HTML document", js: "JavaScript file", css: "Stylesheet",
      log: "Log file", spec: "PyInstaller spec", sql: "SQL file", xlsx: "Excel workbook", docx: "Word document", png: "PNG image", jpg: "JPEG image", env: "Environment file" };
    const typeOf = (name, folder, kind) => kind === "deploy" ? "Deployment" : folder ? "File folder" : TYPES[extOf(name)] ?? (extOf(name) ? `${extOf(name).toUpperCase()} file` : "File");
    const TINT = { exe: GREEN, dll: GREEN, zip: "#C9A2F0", ps1: "#8FB8F0", cmd: "#8FB8F0", bat: "#8FB8F0", py: "#8FB8F0", js: "#8FB8F0",
      json: "#7FD3D8", csv: "#7FD3D8", toml: "#7FD3D8", sql: "#7FD3D8", pdf: RED, log: t.dim };
    const SAFE_OPEN = new Set(["txt", "json", "md", "csv", "pdf", "log", "toml", "html", "png", "jpg", "xlsx", "docx", "spec"]);
    const icon = (name, folder, kind) => kind === "deploy"
      ? div().w(15).flex_none().text_size(12).text_color(GREEN).child("☁")
      : svg(folder ? "mods/files/folder.svg" : "mods/files/file.svg").size(15).flex_none().text_color(folder ? AMBER : TINT[extOf(name)] ?? t.muted);
    const reveal = p => exec("explorer.exe", [isFolderPath(p) ? p : `/select,${p}`]).catch(() => {});
    const openFile = p => exec("explorer.exe", [p]).catch(() => {});
    const dragOut = p => exec("powershell.exe", ["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass",
      "-File", SCRIPT.replace(/[\\/][^\\/]+$/, "") + "\\grove\\dragout.ps1", p], { timeout: 600000 }).catch(() => {});
    const leaf = p => (p || "").split(/[\\/]/).pop();
    // Real OS drag: tell the running helper which file this press is on; it takes over if the mouse moves.
    const realDrag = p => {
      const next = `${Date.now()}\n${p}`;
      const write = () => writeTextFile(DRAG_ARM, next, this.armText ?? null).then(() => { this.armText = next; });
      this.armWrite = (this.armWrite ?? Promise.resolve()).then(write)
        .catch(() => readTextFile(DRAG_ARM).then(t => { this.armText = t; return write(); })).catch(() => {});
    };
    const tip = (name, type, sz, mt, path) => [name, `Type: ${type}`, sz ? `Size: ${sz}` : "", mt ? `Modified: ${mt}` : "", path ? `Location: ${path.replace(/[\\/][^\\/]+$/, "")}` : ""].filter(Boolean).join("\n");
    const q = (this.delivSearch?.value() ?? "").trim().toLowerCase();
    const sort = shared("grove.deliverables.sort") ?? { key: "name", dir: 1 };

    if (props()?.open && !this.delivOpened && all.length) {          // QA/deep link: open one deliverable's folder
      this.delivOpened = true;
      const hit = all.find(i => i.title.toLowerCase().includes(props().open.toLowerCase()) && i.exists);
      if (hit) { this.delivDir = { id: hit.id, root: hit.path, path: hit.path }; this.delivFilter = "active"; this.loadListing(hit.path, cx); }
    }
    const dir = this.delivDir;                       // { id, root, path } while browsing inside a deliverable
    const item = dir ? all.find(i => i.id === dir.id) : null;
    const dragging = this.delivDrag ?? null;

    // ---- sidebar: status targets (drop a dragged ⠿ grip here) and projects
    const count = f => all.filter(i => f === "active" ? i.status !== "done" : f.startsWith("project:") ? i.project === f.slice(8) : i.status === f).length;
    const side = (id, title, f, statusTarget) => {
      const on = !dir && filter === f, over = dragging && this.delivOver === f;
      return h_flex().id(`dside-${id}`).px(10).py(6).gap(8).rounded(6).cursor_pointer().items_center()
        .bg(over ? t.accent : on ? t.selected : "#00000000").when(!on && !over, e => e.hover(s => s.bg(t.hover)))
        .when(Boolean(dragging) && statusTarget, e => e.border_1().border_color(over ? t.accent : t.border))
        .child(div().size(8).rounded(4).flex_none().bg(statusTarget ? COLOR[f] ?? t.foreground : t.dim))
        .child(text(title, 12).flex_1().truncate().text_color(over ? t.background : on ? t.foreground : t.muted))
        .child(text(String(count(f)), 10.5, over ? t.background : t.dim))
        .when(statusTarget, e => e
          .on_mouse_move((_e, cx) => { if (this.delivDrag && this.delivOver !== f) { this.delivOver = f; cx.notify(); } })
          .on_mouse_up("left", (_e, cx) => { const id = this.delivDrag; this.delivDrag = this.delivOver = null; if (id && f !== "active") this.setDelivery(id, f, cx); else cx.notify(); }))
        .on_click((_e, cx) => { if (this.delivDrag) return; this.delivFilter = f; this.delivDir = null; this.delivSel = null; cx.notify(); });
    };
    const sidebar = v_flex().w(210).flex_none().h_full().p(10).gap(2).bg(t.surface).border_r_1().border_color(t.border)
      .child(text("STATUS", 10, t.dim).px(10).pt(4).pb(4))
      .child(side("active", "Active", "active", false))
      .children(["ready", "live", "done"].map(s => side(s, WORDS[s], s, true)))
      .child(text("PROJECTS", 10, t.dim).px(10).pt(14).pb(4))
      .children(projects.filter(p => count(`project:${p}`)).map(p => side(`p-${p}`, p, `project:${p}`, false)))
      .child(div().flex_1())
      .child(text(dragging ? "Drop on Ready, Live or Done" : "Drag ⠿ onto a status · drop files anywhere to add", 10.5, dragging ? t.accent : t.dim).px(8).pb(4));

    // ---- toolbar: back, breadcrumb, search
    const crumbs = [["Deliverables", () => { this.delivDir = null; this.delivSel = null; }]];
    if (dir && item) {
      crumbs.push([item.title, () => { this.delivDir = { ...dir, path: dir.root }; this.loadListing(dir.root, cx); }]);
      const rel = dir.path.slice(dir.root.length).split(/[\\/]/).filter(Boolean);
      rel.forEach((part, k) => { const p = dir.root + "\\" + rel.slice(0, k + 1).join("\\"); crumbs.push([part, () => { this.delivDir = { ...dir, path: p }; this.loadListing(p, cx); }]); });
    }
    const up = () => {
      if (!dir) return;
      if (dir.path === dir.root) { this.delivDir = null; this.delivSel = null; return; }
      const parent = dir.path.replace(/[\\/][^\\/]+$/, ""); this.delivDir = { ...dir, path: parent }; this.loadListing(parent, cx);
    };
    const toolbar = h_flex().flex_none().h(46).px(14).gap(10).items_center().bg(t.surface).border_b_1().border_color(t.border)
      .child(div().id("dback").size(28).rounded(6).flex().items_center().justify_center().text_size(16)
        .text_color(dir ? t.foreground : t.dim).when(Boolean(dir), e => e.cursor_pointer().hover(s => s.bg(t.hover))).tooltip("Up one level")
        .on_click((_e, cx) => { up(); this.delivSel = null; cx.notify(); }).child("‹"))
      .child(h_flex().flex_1().min_w(0).h(30).px(10).gap(6).items_center().rounded(6).bg(t.background).border_1().border_color(t.border)
        .children(crumbs.flatMap(([name, go], k) => [
          ...(k ? [text("›", 12, t.dim)] : []),
          div().id(`dcrumb-${k}`).px(4).rounded(4).cursor_pointer().text_size(12).truncate()
            .text_color(k === crumbs.length - 1 ? t.foreground : t.muted).hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { go(); this.delivSel = null; cx.notify(); }).child(name)])))
      .child(h_flex().w(230).flex_none().items_center().gap(6)
        .child(text("⌕", 13, t.dim))
        .child(Input.new(this.delivSearch).h(30).px(8).flex_1().rounded(6).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12)))
      .child(this.button("deliv-close", "Close", () => closeOverlay(props().overlay)));

    // ---- rows (deliverables at the top level, files inside a folder), filtered and sorted
    let list;
    if (!dir) {
      list = all.filter(i => filter === "active" ? i.status !== "done" : filter.startsWith("project:") ? i.project === filter.slice(8) : i.status === filter)
        .map(i => { const folder = i.dir ?? (isFolderPath(i.path) && i.exists); return { key: i.id, name: i.title, folder, kind: i.kind, type: typeOf(i.path || i.title, folder, i.kind),
          created: i.created, mtime: i.updated, size: i.kind === "files" ? null : i.size, path: i.path, exists: i.exists, project: i.project || "", status: i.status, item: i }; });
    } else {
      const entries = this.delivListing?.path === dir.path ? this.delivListing.entries : null;
      list = entries == null ? null : entries.map(en => ({ key: en.path, name: en.name, folder: en.dir, type: typeOf(en.name, en.dir), mtime: en.mtime, size: en.size, path: en.path, exists: true, entry: en }));
    }
    if (list && q) list = list.filter(r => r.name.toLowerCase().includes(q) || r.type.toLowerCase().includes(q) || (r.project ?? "").toLowerCase().includes(q));
    if (list) {
      const val = r => sort.key === "size" ? (r.size ?? -1) : ["mtime", "created"].includes(sort.key) ? (r[sort.key] ?? 0) : String(r[sort.key] ?? "").toLowerCase();
      list = [...list].sort((a, b) => (dir ? (b.folder - a.folder) : 0) || (val(a) < val(b) ? -sort.dir : val(a) > val(b) ? sort.dir : 0) || (sort.key === "project" ? (b.created ?? 0) - (a.created ?? 0) : 0));
    }
    const col = (key, title, w) => h_flex().id(`dsort-${key}`).gap(4).items_center().cursor_pointer().hover(s => s.text_color(t.foreground))
      .when(w === 0, e => e.flex_1()).when(w > 0, e => e.w(w).flex_none())
      .text_color(sort.key === key ? t.foreground : t.dim)
      .on_click((_e, cx) => { setShared("grove.deliverables.sort", { key, dir: sort.key === key ? -sort.dir : (["mtime", "created", "size"].includes(key) ? -1 : 1) }); cx.notify(); })
      .child(title).when(sort.key === key, e => e.child(text(sort.dir > 0 ? "▲" : "▼", 8.5)));
    const head = h_flex().flex_none().h(28).px(12).gap(10).items_center().border_b_1().border_color(t.border).text_size(10.5)
      .child(div().w(16).flex_none()).child(col("name", "Name", 0))
      .when(!dir, e => e.child(col("project", "Project", 120)).child(col("created", "Added", 62)).child(col("status", "Status", 62)))
      .child(col("type", "Type", 130)).child(col("mtime", "Modified", 112)).child(col("size", "Size", 64));
    const open = (r, cx) => {
      if (r.item) { if (r.folder) { this.delivDir = { id: r.item.id, root: r.path, path: r.path }; this.delivSel = null; this.loadListing(r.path, cx); } }
      else if (r.folder) { this.delivDir = { ...dir, path: r.path }; this.delivSel = null; this.loadListing(r.path, cx); }
      else if (SAFE_OPEN.has(extOf(r.name))) openFile(r.path);
    };
    const rows = list == null ? [text(this.delivListError || "Loading…", 12, this.delivListError ? AMBER : t.dim).p(14)]
      : !list.length ? [text(q ? `No items match “${q}”.` : dir ? "This folder is empty." : this.delivLoading ? "Loading…" : "Nothing here.", 12, t.dim).p(14)]
      : list.map(r => {
        const sel = this.delivSel?.key === r.key;
        return h_flex().id(`drow-${r.key}`).h(30).px(12).gap(10).items_center().rounded(5)
          .bg(sel ? t.selected : "#00000000").when(!sel, e => e.hover(s => s.bg(t.hover)))
          .on_click((e, cx) => { if (this.delivDrag) return; this.delivMenu = null; if (e.click_count >= 2) open(r, cx); else this.delivSel = r; cx.notify(); })
          .on_mouse_down("right", (e, cx) => { this.delivSel = r; this.delivMenu = { row: r, x: e.position.x, y: e.position.y }; cx.notify(); })
          .when(Boolean(r.exists && r.path), e => e
            .on_mouse_down("left", () => { if (!this.delivDrag) realDrag(r.path); }))   // helper waits for movement; a click just exits
          .child(r.item
            ? div().id(`dgrip-${r.key}`).w(16).flex_none().text_size(13).text_color(t.dim).cursor_grab().hover(s => s.text_color(t.foreground)).tooltip("Drag onto Ready, Live or Done")
                .on_mouse_down("left", (_e, cx) => { this.delivDrag = r.key; this.delivOver = null; cx.stop_propagation(); cx.notify(); }).child("⠿")
            : div().w(16).flex_none())
          .child(h_flex().id(`dname-${r.key}`).flex_1().min_w(0).gap(8).items_center()
            .tooltip(tip(r.item && !r.folder && extOf(r.path) ? `${r.name} (${leaf(r.path)})` : r.name, r.type, size(r.size), when(r.mtime), r.path))
            .child(icon(r.item ? r.path || r.name : r.name, r.folder, r.kind))
            .child(text(r.name, 12.5).min_w(0).truncate().when(!r.exists && r.kind !== "deploy", e => e.text_color(t.dim)))
            .when(Boolean(r.item && !r.folder && extOf(r.path)), e => e.child(text(leaf(r.path), 11, t.dim).flex_none()))
            .child(div().flex_1()))
          .when(!dir, e => e
            .child(text(r.project, 11.5, t.muted).w(120).flex_none().truncate())
            .child(text(r.created ? `${MONTHS[new Date(r.created * 1000).getMonth()]} ${new Date(r.created * 1000).getDate()}` : "", 11, t.dim).w(62).flex_none())
            .child(h_flex().w(62).flex_none().child(div().px(7).py(1).rounded(8).text_size(10.5).font_semibold().text_color(COLOR[r.status]).border_1().border_color(COLOR[r.status]).child(WORDS[r.status]))))
          .child(text(r.type, 11, t.muted).w(130).flex_none().truncate())
          .child(text(when(r.mtime), 11, t.dim).w(112).flex_none())
          .child(text(r.folder ? "" : size(r.size), 11, t.dim).w(64).flex_none());
      });

    // ---- status bar
    const files = (list ?? []).filter(r => !r.folder && r.size != null);
    const status = h_flex().flex_none().h(26).px(14).gap(16).items_center().border_t_1().border_color(t.border).text_size(10.5).text_color(t.dim)
      .child(`${(list ?? []).length} item${(list ?? []).length === 1 ? "" : "s"}`)
      .when(Boolean(this.delivSel), e => e.child(`1 selected${this.delivSel?.size != null && !this.delivSel.folder ? ` · ${size(this.delivSel.size)}` : ""}`))
      .when(files.length > 0, e => e.child(`${size(files.reduce((a, r) => a + r.size, 0))} in files`))
      .child(div().flex_1()).child(dir ? dir.path : "");

    // ---- add form for dropped files
    const drop = this.delivDrop;
    const addForm = drop && v_flex().flex_none().m(10).p(12).gap(8).rounded(8).bg(t.raised).border_1().border_color(t.accent)
      .child(text(drop.length === 1 ? `Add “${drop[0].split(/[\\/]/).pop()}” as a deliverable` : `Add ${drop.length} dropped items as deliverables`, 12.5).font_semibold())
      .when(drop.length === 1, e => e.child(Input.new(this.delivTitle).h(32).px(10).w_full().rounded(6).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12)))
      .child(h_flex().gap(6).flex_wrap().child(text("Project", 11, t.dim).mr(4))
        .children(projects.map(p => div().id(`dproj-${p}`).px(8).py(3).rounded(10).cursor_pointer().text_size(11)
          .bg(this.delivProject === p ? t.accent : t.surface).text_color(this.delivProject === p ? t.background : t.muted)
          .border_1().border_color(t.border).on_click((_e, cx) => { this.delivProject = p; cx.notify(); }).child(p))))
      .child(h_flex().gap(8).justify_end()
        .child(this.button("ddrop-cancel", "Cancel", () => { this.delivDrop = null; }))
        .child(this.button("ddrop-add", "Add as Ready", () => this.addDropped(cx), true)));

    // ---- details pane
    const sel = this.delivSel;
    const link = (id, title, fn) => div().id(id).px(10).py(5).rounded(6).cursor_pointer().text_size(11.5).text_color(t.foreground)
      .border_1().border_color(t.border).hover(s => s.bg(t.hover)).on_click(fn).child(title);
    const fact = (k, v) => h_flex().gap(8).child(text(k, 11, t.dim).w(70).flex_none()).child(text(v, 11, t.foreground).flex_1().min_w(0));
    const details = v_flex().w(260).flex_none().h_full().p(16).gap(10).bg(t.surface).border_l_1().border_color(t.border)
      .when(!sel, e => e.child(text(dir ? "Select a file to see its details. Drag a row into FileZilla or a folder to copy it; right-click for more." : "Select a deliverable. Double-click a folder to open it. Drag a row into FileZilla or a folder to copy it; right-click for more.", 11.5, t.dim)))
      .when(Boolean(sel), e => e
        .child(h_flex().gap(8).items_center().child(icon(sel.name, sel.folder, sel.kind)).child(text(sel.name, 13.5).font_semibold().flex_1().min_w(0)))
        .when(Boolean(sel.item), e2 => e2.child(div().id("dpill").px(10).py(4).rounded(10).cursor_pointer().text_size(11).font_semibold().text_color(COLOR[sel.item.status])
          .border_1().border_color(COLOR[sel.item.status]).hover(s => s.opacity(0.8)).tooltip(`Click to mark as ${NEXT[sel.item.status]}`)
          .on_click((_e, cx) => this.setDelivery(sel.item.id, NEXT[sel.item.status], cx)).child(WORDS[sel.item.status])))
        .child(fact("Type", sel.type))
        .when(!sel.folder && sel.size != null, e2 => e2.child(fact("Size", `${size(sel.size)}${sel.size >= 1e3 ? ` (${sel.size.toLocaleString()} bytes)` : ""}`)))
        .when(Boolean(sel.mtime), e2 => e2.child(fact(sel.item ? "Updated" : "Modified", when(sel.mtime))))
        .when(Boolean(sel.project), e2 => e2.child(fact("Project", sel.project)))
        .when(Boolean(sel.path), e2 => e2.child(fact("Location", sel.exists ? sel.path : `missing · ${sel.path}`)))
        .when(Boolean(sel.item?.note), e2 => e2.child(v_flex().id("dnote").flex_1().min_h(0).overflow_y_scrollbar().pt(4).child(text(sel.item.note, 11.5, t.muted))))
        .child(h_flex().gap(6).flex_wrap()
          .when(Boolean(sel.path), e2 => e2.child(link("dcopy", this.copied === sel.path ? "Copied ✓" : "Copy path", (_e, cx) => { cx.write_to_clipboard(sel.path); this.copied = sel.path; cx.notify(); })))
          .when(Boolean(sel.exists && sel.path), e2 => e2.child(link("ddragout", "⇱ Drag out…", () => dragOut(sel.path))).child(link("dreveal", "Show in Explorer", () => reveal(sel.path))))));

    // ---- right-click menu
    const m = this.delivMenu;
    const mi = (id, title, fn, enabled = true) => div().id(`dmenu-${id}`).px(12).py(6).rounded(5).text_size(12)
      .text_color(enabled ? t.foreground : t.dim).when(enabled, e => e.cursor_pointer().hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { if (!enabled) return; this.delivMenu = null; fn(cx); cx.notify(); }).child(title);
    const menu = m && v_flex().id("dmenu").absolute().left(Math.min(m.x, 1480 - 250)).top(Math.min(m.y, 820 - 280)).w(220).p(4).gap(1)
      .rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg()
      .on_mouse_down_out((_e, cx) => { this.delivMenu = null; cx.notify(); })
      .child(mi("open", m.row.folder ? "Open" : SAFE_OPEN.has(extOf(m.row.name)) ? "Open with default app" : "Open (not for this file type)", cx => open(m.row, cx),
        m.row.folder || SAFE_OPEN.has(extOf(m.row.name))))
      .when(Boolean(m.row.exists && m.row.path), e => e.child(mi("dragout", "Drag out to FileZilla or a folder…", () => dragOut(m.row.path))).child(mi("reveal", "Show in Explorer", () => reveal(m.row.path))))
      .when(Boolean(m.row.path), e => e.child(mi("copy", "Copy path", cx => cx.write_to_clipboard(m.row.path))))
      .child(mi("copyname", "Copy name", cx => cx.write_to_clipboard(m.row.name)))
      .when(Boolean(m.row.item), e => e.child(div().h(1).my(3).bg(t.border))
        .children(["ready", "live", "done"].filter(s => s !== m.row.status).map(s => mi(`mark-${s}`, `Mark as ${WORDS[s]}`, cx => this.setDelivery(m.row.item.id, s, cx)))));

    return v_flex().relative().size_full().bg(t.popover).text_color(t.foreground)
      .when(Boolean(dragging), e => e.cursor_grabbing())
      .on_mouse_up("left", (_e, cx) => { if (this.delivDrag) { this.delivDrag = this.delivOver = null; cx.notify(); } })
      .on_drop((ev, cx) => this.startDrop(ev.paths, cx))
      .child(toolbar)
      .child(h_flex().flex_1().min_h(0)
        .child(sidebar)
        .child(v_flex().flex_1().min_w(0).h_full()
          .when(Boolean(addForm), e => e.child(addForm))
          .when(Boolean(this.delivError), e => e.child(text(this.delivError, 11, AMBER).px(14).pt(6)))
          .child(head)
          .child(v_flex().id("dlist").flex_1().min_h(0).p(4).overflow_y_scrollbar().children(rows))
          .child(status))
        .child(details))
      .when(Boolean(menu), e => e.child(menu));
  }

  loadListing(path, cx) {
    this.delivListError = "";
    cx.spawn(async cx => {
      try { this.delivListing = await this.api(["deliver", "ls", "--path", path]); } catch (e) { this.delivListError = String(e.message); }
      cx.notify();
    });
  }

  startDrop(paths, cx) {
    if (!paths?.length) return;
    this.delivDrop = paths;
    this.delivTitle = InputState.new({ value: paths[0].split(/[\\/]/).pop(), placeholder: "Deliverable title" });
    this.delivProject = this.delivFilter?.startsWith("project:") ? this.delivFilter.slice(8) : (this.delivProject ?? "");
    cx.notify();
  }

  addDropped(cx) {
    const paths = this.delivDrop ?? [];
    const single = (this.delivTitle?.value() ?? "").trim();
    cx.spawn(async cx => {
      try {
        for (const p of paths) {
          const title = paths.length === 1 && single ? single : p.split(/[\\/]/).pop();
          const kind = /\.[A-Za-z0-9]{1,5}$/.test(p) ? "package" : "files";
          await this.api(["deliver", "add", "--title", title, "--path", p, "--project", this.delivProject || "", "--kind", kind, "--status", "ready"]);
        }
        this.delivDrop = null; this.delivError = "";
      } catch (e) { this.delivError = String(e.message); }
      this.loadDeliverables(cx);
    });
  }

  openChats() { openOverlay({ mod: "grove", kind: "dialog", width: 700, height: 580, props: { view: "chat-browser" } }); }
  openLayouts() { openOverlay({ mod: "grove", kind: "dialog", width: 500, height: 440, props: { view: "layouts" } }); }

  searchChats(cx) {
    const seq = this.chatSeq = (this.chatSeq ?? 0) + 1;
    this.chatBusy = true; cx.notify();
    cx.spawn(async cx => {
      try {
        const rows = await this.api(["chats", (this.chatQuery.value() ?? "").trim(), "--limit", "40"]);
        if (seq === this.chatSeq) { this.chatResults = rows; this.chatErr = ""; }
      } catch (e) { if (seq === this.chatSeq) this.chatErr = String(e.message); }
      if (seq === this.chatSeq) this.chatBusy = false;
      cx.notify();
    });
  }

  chatBrowser(cx) {
    const t = theme();
    const open = r => (_e, cx) => {
      if (this.opening) return;
      this.opening = r.id; this.chatErr = ""; cx.notify();
      cx.spawn(async cx => {
        try { const res = await this.api(["resume", r.id]); closeOverlay(props().overlay); pullChat(res.terminal); }
        catch (e) { this.chatErr = String(e.message); }
        this.opening = null; cx.notify();
      });
    };
    const folder = c => (c ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
    const acct = id => this.data.accounts.find(a => a.id === id)?.name ?? id;
    const rows = (this.chatResults ?? []).map(r => v_flex().id(`found-${r.id}`).px(10).py(8).gap(3).rounded(7).cursor_pointer()
      .hover(s => s.bg(t.raised)).on_click(open(r))
      .child(h_flex().gap(8).items_baseline().child(text(r.title, 12.5).font_semibold().flex_1().truncate())
        .child(text(this.opening === r.id ? "Opening…" : r.updated.slice(0, 10), 10.5, this.opening === r.id ? GREEN : t.dim).flex_none()))
      .child(text(`${acct(r.account)} · ${folder(r.cwd) || "no folder recorded"}`, 10.5, t.dim).truncate()));
    return v_flex().size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(text("Saved chats", 16).font_semibold().flex_1())
        .child(this.button("chats-close", "Close", () => closeOverlay(props().overlay))))
      .child(Input.new(this.chatQuery).h(34).px(10).w_full().rounded(7).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))
      .child(text(this.chatErr || (this.chatBusy ? "Searching…" : "Click a chat to resume it in a pane on the right. A chat open in the Codex app must be closed there first."), 11, this.chatErr ? AMBER : t.dim))
      .child(v_flex().id("chat-found-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2).children(rows.length ? rows : [text(this.chatBusy ? "" : "No saved chats match.", 12, t.dim).p(10)]));
  }

  nicknameView() {
    const t = theme();
    const a = props().address;
    const save = value => { const next = { ...(shared(NICK) ?? {}) }; if (value) next[a] = value; else delete next[a]; setShared(NICK, next); closeOverlay(props().overlay); };
    return v_flex().size_full().p(20).gap(12).bg(t.popover).text_color(t.foreground)
      .child(text("Rename chat", 16).font_semibold())
      .child(Input.new(this.nick).h(34).px(10).w_full().rounded(7).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))
      .child(text("Only changes the name shown in Grove. Leave empty to use the chat's own title.", 11, t.dim))
      .child(h_flex().gap(8).justify_end().child(this.button("nick-cancel", "Cancel", () => closeOverlay(props().overlay)))
        .child(this.button("nick-save", "Save", () => save((this.nick.value() ?? "").trim()), true)));
  }

  layoutsView(cx) {
    const t = theme();
    const saved = shared(LAYOUTS) ?? [];
    const on = Boolean(shared(SAVED)) && (shared(SEL) ?? []).length > 0;
    const save = () => {
      const name = (this.layoutName.value() ?? "").trim(), sel = shared(SEL) ?? [], chats = live();
      if (!name || !sel.length) return;
      setShared(LAYOUTS, [...saved.filter(l => l.name !== name), { name, preset: shared(PRESET) ?? "grid", chats: sel.map(a => ({ address: a, title: chatTitle(chats.find(c => c.address === a) ?? { address: a }) })) }]);
      cx.notify();
    };
    const restore = l => () => {
      const chats = live();
      const list = l.chats.map(c => (chats.find(x => x.address === c.address) ?? chats.find(x => chatTitle(x) === c.title))?.address).filter(Boolean);
      closeOverlay(props().overlay);
      if (list.length) { openSplit([...new Set(list)], l.preset, true); if (l.pinIt) pinLayout(true); }
    };
    const rows = saved.map(l => h_flex().id(`layout-${l.name}`).gap(8).items_center().px(10).py(8).rounded(7).cursor_pointer().hover(s => s.bg(t.raised)).on_click(restore(l))
      .child(v_flex().flex_1().min_w(0).gap(2).child(text(l.name, 12.5).font_semibold().truncate())
        .child(text(`${l.chats.length} chat${l.chats.length === 1 ? "" : "s"} · ${(PRESETS.find(p => p[0] === l.preset) ?? [l.preset, l.preset])[1]}`, 10.5, t.dim)))
      .child(div().id(`layout-pin-${l.name}`).px(6).text_size(11).text_color(t.dim).hover(s => s.text_color(GREEN)).cursor_pointer().tooltip("Open and pin this layout")
        .on_click(() => restore({ ...l, pinIt: true })()).child("pin"))
      .child(div().id(`layout-del-${l.name}`).px(6).text_size(14).text_color(t.dim).hover(s => s.text_color(AMBER)).cursor_pointer().tooltip("Delete")
        .on_click((_e, cx) => { setShared(LAYOUTS, saved.filter(x => x !== l)); cx.notify(); }).child("×")));
    return v_flex().size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(text("Saved layouts", 16).font_semibold().flex_1()).child(this.button("layouts-close", "Close", () => closeOverlay(props().overlay))))
      .child(text(on ? "Saves the chats and arrangement currently on screen." : "Open a split view first, then save it here.", 11, t.dim))
      .child(h_flex().gap(8).child(Input.new(this.layoutName).h(34).px(10).flex_1().rounded(7).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))
        .child(this.button("layouts-save", "Save current", () => save(), true)))
      .child(v_flex().id("layouts-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2).children(rows.length ? rows : [text("Nothing saved yet.", 12, t.dim).p(10)]));
  }

  openStats() {
    const stale = spaces().flatMap(sp => sp.tabs).find(t => t.name === "Statistics");   // an older Statistics tab is replaced by the window
    if (stale) try { run("tab.close", { id: stale.id }); } catch {}
    openOverlay({ mod: "grove", kind: "dialog", width: 1180, height: 840, props: { view: "stats" } });
  }

  loadStats(cx) {
    this.statsLoading = true; this.statsError = "";
    cx.spawn(async cx => {
      try { this.stats = await this.api(["stats"]); } catch (e) { this.statsError = String(e.message); }
      this.statsLoading = false; this.statsIn = false; this.statsT = 0; this.dlgLine = 0; cx.notify(); this.statsAnimate(cx); this.statsType(cx);
    });
  }

  statsView(cx) {
    const t = theme();
    if (!this.stats && !this.statsLoading && !this.statsError) this.loadStats(cx);
    const d = this.stats;
    const FONT = "VT323", K = 1.3;   // VT323 runs small; scale every size up
    const NIGHT = "#0B1220", NAVY = "#17284A", NAVY2 = "#20375F", MID = "#4A6FA8", EDGE = "#F1EEDC", GOLDT = "#F8D85A", SKY = "#9FD3FF", HPC = "#62E46E", BELLY = "#F5A742", WHITE = "#FFFFFF", DIM = "#7F93B8";
    const fmt = n => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n));
    const ease = x => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
    const grow = ease(this.statsT ?? 0);
    const tx = (v, size = 14, color = WHITE) => div().font_family(FONT).text_size(Math.round(size * K)).text_color(color).child(String(v).replace(/[éèê]/g, "e").replace(/[ÉÈ]/g, "E"));   // VT323 has no accents
    // The game's menu window: light outer edge, blue rim, navy fill.
    const frame = (body, pad = 14) => v_flex().min_w(0).p(3).rounded(14).bg(EDGE)
      .child(v_flex().flex_1().min_w(0).min_h(0).p(2).rounded(11).bg(MID).child(v_flex().flex_1().min_w(0).min_h(0).p(pad).gap(10).rounded(9).bg(NAVY).child(body)));
    const cursor = (on, color = GOLDT) => div().w(14).flex_none().font_family(FONT).text_size(13).text_color(color).when(on, e => e.frames(["▶", " "], 420)).when(!on, e => e.child(" "));
    const bar = (id, pct, color, h = 8) => div().id(id).h(h).w_full().bg("#0A1426").border_1().border_color("#34507F")
      .child(div().h_full().bg(color).transition("width", 900).w(`${this.statsIn ? Math.max(0, Math.min(100, pct)) : 0}%`));
    const lib = this.data?.companionLibrary?.species ?? shared(DATA)?.companionLibrary?.species ?? [];
    const sp = id => lib.find(x => x.id === id);
    const portrait = (id, size, mood = "Normal") => {
      const s = sp(id), f = (s?.portraits ?? []).find(p => p.name === mood) ?? (s?.portraits ?? []).find(p => p.name === "Normal") ?? (s?.portraits ?? [])[0];
      return div().p(2).rounded(6).bg(EDGE).flex_none().child(div().size(size).rounded(4).overflow_hidden().bg("#0A1426")
        .child(f ? image(f.file).size(size) : div().size_full().flex().items_center().justify_center().font_family(FONT).text_size(size / 2).text_color(SKY).child("?")));
    };
    const SECTIONS = [["team", "Team", "Grove Base"], ["roster", "Roster", "Explorer Camp"], ["map", "Dungeon Map", "Ledger Woods"], ["dungeons", "Dungeons", "Project Caverns"], ["jobs", "Job List", "Job Board"], ["badges", "Badges", "Badge Hall"]];
    const tab = this.statsTab ?? props()?.tab ?? "team";
    const leader = shared(PET) ?? "treecko";
    const leaderName = sp(leader)?.name ?? "Partner";

    const top = h_flex().items_center().gap(12)
      .child(frame(h_flex().items_center().gap(12)
        .child(tx("TEAM GROVE", 22, WHITE)).child(tx("explorer report", 13, SKY)), 10))
      .child(div().flex_1())
      .child(this.button("stats-refresh", this.statsLoading ? "Reading…" : "↻ Refresh", (_e, cx) => { if (!this.statsLoading) this.loadStats(cx); }))
      .child(this.button("stats-close", "Close", () => closeOverlay(props().overlay), true));
    const root = inner => v_flex().relative().size_full().min_h(0).p(16).gap(12).bg(NIGHT).font_family(FONT).text_color(WHITE).child(top).child(inner);
    if (!d) return root(frame(tx(this.statsError || "Reading the adventure log… the first run takes about a minute.", 15, this.statsError ? AMBER : SKY)));

    // ---- numbers
    const perDay = d.days.map((_, i) => d.accounts.reduce((n, a) => n + a.daily[i], 0));
    const total = perDay.reduce((n, x) => n + x, 0), maxDay = Math.max(1, ...perDay);
    const active = perDay.map(x => x > 0);
    let best = 0, run = 0; active.forEach(on => { run = on ? run + 1 : 0; best = Math.max(best, run); });
    let streak = 0; for (let i = active.length - 1; i >= 0; i--) { if (active[i]) streak++; else if (i < active.length - 1) break; }
    const activeDays = active.filter(Boolean).length;
    const hours = (d.workMinutes ?? []).reduce((n, x) => n + x, 0) / 60;
    const deepest = perDay.indexOf(Math.max(...perDay));
    const RANKS = [["Normal", 0, "#C9D2E3"], ["Bronze", 2e6, "#D99A5B"], ["Silver", 10e6, "#E3E8F0"], ["Gold", 25e6, GOLDT], ["Diamond", 50e6, "#A6EEF9"],
      ["Super", 100e6, "#F79BBE"], ["Ultra", 200e6, "#CBA6FF"], ["Hyper", 400e6, "#FF9573"], ["Master", 800e6, WHITE]];
    const ri = RANKS.reduce((k, r, i) => total >= r[1] ? i : k, 0), rank = RANKS[ri], next = RANKS[ri + 1];
    const MEMBER = { "claude-pro": leader, "codex-a": "pikachu", "codex-b": "eevee" };
    const snapAcc = id => (this.data?.accounts ?? shared(DATA)?.accounts ?? []).find(a => a.id === id);
    const left = (a, minutes) => { const w = (a?.windows ?? []).find(x => x.minutes === minutes); return w ? 100 - w.used : null; };
    const projPet = name => (this.data?.projects ?? shared(DATA)?.projects ?? []).find(p => p.name === name)?.pokemon;
    const level = tok => Math.min(100, 1 + Math.floor(Math.sqrt(tok / 2e5)));
    const day = i => { const [y, m, dd] = (d.days[i] ?? "").split("-"); return d.days[i] ? `${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][+m - 1]} ${+dd}` : ""; };
    const chats = d.chats ?? [];
    const BADGES = [
      ["First Steps", "Any adventure in 30 days", total > 0, "✦"], ["Full Team", "All three accounts explored", d.accounts.every(a => a.daily.some(x => x > 0)), "♣"],
      ["Steady Hands", "Active on 20 of 30 days", activeDays >= 20, "◆"], ["Week Streak", "7 floors in a row", best >= 7, "✸"],
      ["Marathon", "One chat ran 2 hours", chats.some(c => c.minutes >= 120), "⌛"], ["Big Haul", "20M points on one floor", Math.max(...perDay) >= 20e6, "♦"],
      ["Cartographer", "4 or more dungeons", d.projects.length >= 4, "⌖"], ["Helper Team", "10 helper runs", d.automated.sessions >= 10, "⚙"],
      ["Centurion", "100M points", total >= 100e6, "♛"], ["Hard Worker", "50 hours adventuring", hours >= 50, "⚒"],
      ["Gold Team", "Reach Gold rank", ri >= 3, "★"], ["Master Rank", "Reach Master rank", ri >= 8, "✪"]];
    const earned = BADGES.filter(b => b[2]).length;

    // ---- partner dialogue, per section
    const low = d.accounts.map(a => [a, left(snapAcc(a.id), 300)]).find(([, hp]) => hp != null && hp < 25);
    const topProj = d.projects[0], topJob = chats[0], nextBadge = BADGES.find(b => !b[2]);
    const ROLES = this.data?.roles ?? shared(DATA)?.roles ?? [];
    const holders = Object.entries(roleHolders(ROLES, live()));
    const holderOf = r => live().find(c => holders.some(([a, x]) => x === r && a === c.address));
    const open = ROLES.filter(r => !holderOf(r));
    const LINES = {
      roster: [["Happy", `This is our camp. ${ROLES.length} explorers, each with their own job.`],
        open.length ? ["Worried", `Nobody is covering ${open.map(r => r.title).join(" and ")} right now.`] : ["Determined", "Every job has someone on it!"],
        ["Normal", "Hover a member in the agents list to see their jobs there too."]],
      team: [["Happy", `Team Grove's report is in! We're ${rank[0]} Rank with ${fmt(total)} exploration points.`],
        next ? ["Determined", `Only ${fmt(next[1] - total)} more points until ${next[0]} Rank. We can do it!`] : ["Joyous", "We've reached the very top rank. Incredible!"],
        low ? ["Worried", `${low[0].name}'s HP is down to ${low[1]}… maybe give it a rest for a bit.`] : ["Normal", "Everyone's HP looks good. Ready for the next expedition!"]],
      map: [["Inspired", `We explored ${activeDays} of the last ${d.days.length} floors. Each room on the map is one day.`],
        ["Surprised", `Our deepest floor was ${day(deepest)}: ${fmt(perDay[deepest])} points in one day!`],
        streak > 1 ? ["Determined", `${streak} floors cleared in a row. Let's not break the streak!`] : ["Normal", `Our longest run was ${best} floors in a row.`]],
      dungeons: topProj ? [["Happy", `${topProj.name} took the most effort: ${fmt(topProj.tokens)} points over ${topProj.sessions} visits.`],
        ["Inspired", `We've charted ${d.projects.length} dungeons this month.`]] : [["Normal", "No dungeons explored yet this month."]],
      jobs: topJob ? [["Surprised", `Our biggest job was “${topJob.title}”. Reward: ${fmt(topJob.tokens)} points!`],
        ["Normal", `It took ${topJob.minutes} minutes for ${topJob.project}.`]] : [["Normal", "The job board is empty for now."]],
      badges: [["Joyous", `We've earned ${earned} of ${BADGES.length} badges!`],
        nextBadge ? ["Determined", `Next up: ${nextBadge[0]}. ${nextBadge[1]}.`] : ["Joyous", "Every badge collected. We're legends!"]],
    };
    const lines = LINES[tab] ?? LINES.team;
    const li = Math.min(this.dlgLine ?? 0, lines.length - 1), [mood, said] = lines[li];
    const shown = said.slice(0, this.dlgChars ?? said.length), typing = shown.length < said.length;
    const dialogue = div().id("pmd-dialogue").cursor_pointer()
      .on_click((_e, cx) => { if (typing) this.dlgChars = said.length; else { this.dlgLine = (li + 1) % lines.length; this.statsType(cx); } cx.notify(); })
      .child(frame(h_flex().gap(14).items_start()
        .child(portrait(leader, 76, mood))
        .child(v_flex().flex_1().min_w(0).gap(6).h(80)
          .child(tx(`${leaderName}:`, 15, GOLDT))
          .child(tx(shown, 17, WHITE)))
        .child(v_flex().h(80).justify_end().child(typing ? div() : div().font_family(FONT).text_size(14).text_color(GOLDT).frames(["▼", " "], 380))), 12));

    // ---- side menu
    const menu = v_flex().w(210).flex_none().child(frame(v_flex().gap(2).children(SECTIONS.map(([id, title]) =>
      h_flex().id(`pmd-menu-${id}`).gap(6).py(7).px(4).rounded(5).items_center().cursor_pointer()
        .when(tab === id, e => e.bg(NAVY2)).when(tab !== id, e => e.hover(s => s.bg(NAVY2)))
        .on_click((_e, cx) => this.floorTo(id, cx))
        .child(cursor(tab === id)).child(tx(title, 16, tab === id ? GOLDT : WHITE))))
      .child(div().h(1).my(6).bg(MID))
      .child(tx(`Rank`, 12, SKY)).child(tx(rank[0], 20, rank[2]))
      .child(bar("pmd-rank", next ? (total - rank[1]) / (next[1] - rank[1]) * 100 : 100, rank[2], 7))
      .child(tx(next ? `${fmt(next[1] - total)} to ${next[0]}` : "Top rank", 11, SKY)), 12));

    // ---- sections
    const statLine = (k, v, c = WHITE) => h_flex().justify_between().child(tx(k, 14, SKY)).child(tx(v, 14, c));
    let body;
    if (tab === "team") {
      body = v_flex().gap(12)
        .children(d.accounts.map(a => {
          const sum = a.daily.reduce((n, x) => n + x, 0), s = snapAcc(a.id), hp = left(s, 300), belly = left(s, 10080);
          const mood = hp != null && hp < 25 ? "Pain" : belly != null && belly < 25 ? "Sigh" : sum > 20e6 ? "Joyous" : "Normal";
          return frame(h_flex().gap(16).items_center()
            .child(portrait(MEMBER[a.id] ?? "burmy", 64, mood))
            .child(v_flex().w(190).flex_none().gap(2).child(tx(a.name, 19, WHITE)).child(tx(`${sp(MEMBER[a.id])?.name ?? "Explorer"}  Lv. ${level(sum)}`, 14, SKY)))
            .child(v_flex().flex_1().min_w(0).gap(7)
              .child(h_flex().gap(10).items_center().child(tx("HP", 14, HPC).w(46)).child(div().flex_1().child(bar(`hp-${a.id}`, hp ?? 0, (hp ?? 0) < 25 ? RED : HPC))).child(tx(hp == null ? "??" : `${Math.round((hp) * grow)}/100`, 14).w(70)))
              .child(h_flex().gap(10).items_center().child(tx("Belly", 14, BELLY).w(46)).child(div().flex_1().child(bar(`belly-${a.id}`, belly ?? 0, BELLY))).child(tx(belly == null ? "??" : `${Math.round(belly * grow)}/100`, 14).w(70))))
            .child(v_flex().w(120).flex_none().items_end().child(tx(fmt(sum * grow), 20, GOLDT)).child(tx("points", 12, SKY))), 12);
        }))
        .child(h_flex().gap(12)
          .child(div().flex_1().child(frame(v_flex().gap(4).child(statLine("Floors cleared", `${Math.round(activeDays * grow)}/${d.days.length}`)).child(statLine("Current streak", `${streak}`, GOLDT)).child(statLine("Best streak", `${best}`)))))
          .child(div().flex_1().child(frame(v_flex().gap(4).child(statLine("Time adventuring", `${(hours * grow).toFixed(1)} h`)).child(statLine("Helper runs", `${d.automated.sessions}`)).child(statLine("Badges", `${earned}/${BADGES.length}`, GOLDT))))))
        .child(tx("HP is what's left of each 5-hour limit. Belly is what's left of the weekly limit.", 12, DIM));
    } else if (tab === "roster") {
      body = v_flex().gap(12).children(ROLES.map(r => {
        const c = holderOf(r), st = c ? chatState(c) : null, pet = rolePet(r);
        const accName = c ? ((this.data?.accounts ?? shared(DATA)?.accounts ?? []).find(a => a.id === label(c, "account"))?.name ?? "") : "";
        return frame(h_flex().w_full().min_w(0).gap(16).items_start()
          .child(portrait(pet, 64, !c ? "Sigh" : st === "working" ? "Determined" : st === "blocked" || st === "error" ? "Worried" : "Happy"))
          .child(v_flex().w(250).flex_none().gap(3)
            .child(tx(sp(pet)?.name ?? pet, 19, WHITE)).child(tx(r.title, 15, GOLDT))
            .child(tx(c ? `${STATE_LABEL[st] ?? st} · ${accName || r.account || ""}` : "No chat on this job", 13, c ? (st === "working" ? HPC : SKY) : BELLY))
            .when(Boolean(c), e => e.child(tx(`Now: ${chatTitle(c)}`, 12, DIM).truncate())))
          .child(v_flex().flex_1().min_w(0).gap(4).children(r.responsibilities.map(x => h_flex().gap(6).min_w(0).child(tx("▸", 13, GOLDT).flex_none()).child(tx(x, 14, WHITE).flex_1().min_w(0))))), 12);
      }));
    } else if (tab === "map") {
      const COLS = 6, CW = 124, CH = 92, n = d.days.length;
      const pos = i => { const r = Math.floor(i / COLS), c = r % 2 ? COLS - 1 - (i % COLS) : i % COLS; return [c * CW + CW / 2, r * CH + CH / 2]; };
      const rooms = [], halls = [];
      for (let i = 0; i < n - 1; i++) {
        const [x1, y1] = pos(i), [x2, y2] = pos(i + 1);
        halls.push(y1 === y2 ? div().absolute().left(Math.min(x1, x2)).top(y1 - 3).w(Math.abs(x2 - x1)).h(6).bg("#2B3F63")
          : div().absolute().left(x1 - 3).top(Math.min(y1, y2)).w(6).h(Math.abs(y2 - y1)).bg("#2B3F63"));
      }
      d.days.forEach((dayKey, i) => {
        const [x, y] = pos(i), v = perDay[i], on = v > 0, today = i === n - 1;
        const w = on ? 34 + 70 * Math.sqrt(v / maxDay) : 14, h = on ? Math.max(24, w * 0.68) : 14;
        const lead = d.accounts.reduce((b, a) => (a.daily[i] > (b?.daily[i] ?? 0) ? a : b), null);
        rooms.push(v_flex().id(`room-${i}`).absolute().left(x - w / 2).top(y - h / 2).w(w).h(h).rounded(on ? 3 : 7)
          .bg(on ? "#2E4A78" : "#1A2A47").border_1().border_color(today ? GOLDT : on ? (ACCOUNT_COLOR[lead?.id] ?? SKY) : "#2B3F63")
          .opacity(this.statsIn ? 1 : 0).transition("opacity", 160 + i * 45)
          .items_center().justify_center()
          .tooltip(`B${n - i}F · ${dayKey}\n${on ? fmt(v) + " points" : "No exploring"}` + d.accounts.filter(a => a.daily[i]).map(a => `\n${a.name} ${fmt(a.daily[i])}`).join("") + (i === deepest ? "\nDeepest floor ✦" : "") + (today ? "\nToday: the team is here" : ""))
          .when(on && w > 40, e => e.child(tx(i === deepest ? "✦" : `B${n - i}F`, 11, i === deepest ? GOLDT : SKY)))
          .when(today, e => e.child(h_flex().absolute().top(-24).gap(1).children(["codex-a", "codex-b", "claude-pro"].map(id => portrait(MEMBER[id], 18))))));
      });
      body = v_flex().gap(12)
        .child(frame(v_flex().gap(8)
          .child(h_flex().child(tx("Ledger Woods", 18, GOLDT)).child(div().flex_1()).child(tx(`B${n}F → B1F · one room per day`, 13, SKY)))
          .child(div().relative().w(COLS * CW).h(Math.ceil(n / COLS) * CH).children([...halls, ...rooms]))
          .child(h_flex().gap(18)
            .child(tx("■ room size = points that day", 12, SKY)).child(tx("✦ deepest floor", 12, GOLDT)).child(tx("◻ gold edge = today", 12, GOLDT))
            .children(d.accounts.map(a => tx(`■ ${a.name}`, 12, ACCOUNT_COLOR[a.id] ?? GREEN))))));
    } else if (tab === "dungeons") {
      const topT = Math.max(1, ...d.projects.map(p => p.tokens));
      body = v_flex().gap(10).children(d.projects.length ? d.projects.map((p, k) => frame(h_flex().gap(14).items_center()
        .child(portrait(projPet(p.name), 48, k === 0 ? "Determined" : "Normal"))
        .child(v_flex().flex_1().min_w(0).gap(6)
          .child(h_flex().gap(10).items_baseline().child(tx(p.name, 17, WHITE).truncate()).child(tx(projPet(p.name) ? `boss: ${sp(projPet(p.name))?.name ?? projPet(p.name)}` : "uncharted", 12, SKY)))
          .child(bar(`dg-${k}`, p.tokens / topT * 100, k === 0 ? GOLDT : SKY, 9)))
        .child(v_flex().w(140).flex_none().items_end().child(tx(fmt(p.tokens * grow), 19, GOLDT)).child(tx(`${p.sessions} visits · ${(p.minutes / 60).toFixed(1)} h`, 12, SKY))), 12))
        : [frame(tx("No dungeons explored this month.", 15, SKY))]);
    } else if (tab === "jobs") {
      const grade = n => n >= 20e6 ? ["★", GOLDT] : n >= 10e6 ? ["S", "#FF9573"] : n >= 5e6 ? ["A", "#F79BBE"] : n >= 2e6 ? ["B", "#CBA6FF"] : n >= 1e6 ? ["C", SKY] : n >= 3e5 ? ["D", HPC] : ["E", "#C9D2E3"];
      body = frame(v_flex().gap(4)
        .child(h_flex().px(4).child(tx("Job", 12, DIM).flex_1()).child(tx("Rank", 12, DIM).w(60)).child(tx("Reward", 12, DIM).w(110)))
        .children(chats.map((c, k) => { const [g, gc] = grade(c.tokens); const sel = this.jobSel === k;
          return h_flex().id(`job-${k}`).gap(10).items_center().py(7).px(4).rounded(5).cursor_pointer().when(sel, e => e.bg(NAVY2)).hover(s => s.bg(NAVY2))
            .on_click((_e, cx) => { this.jobSel = k; cx.notify(); })
            .child(cursor(sel))
            .child(v_flex().flex_1().min_w(0).child(tx(c.title, 15, WHITE).truncate()).child(tx(`Client: ${c.project} · ${c.account}${c.automated ? " · helper" : ""} · ${c.minutes} min`, 12, SKY).truncate()))
            .child(tx(g, 20, gc).w(60)).child(tx(fmt(c.tokens), 16, GOLDT).w(110)); })));
    } else {
      body = frame(v_flex().gap(10).child(tx(`${earned} of ${BADGES.length} badges earned`, 16, GOLDT))
        .child(h_flex().flex_wrap().gap(10).children(BADGES.map(([name, need, ok, glyph], k) =>
          v_flex().id(`badge-${k}`).w(176).gap(6).p(10).rounded(8).items_center().bg(ok ? NAVY2 : "#101C33").border_1().border_color(ok ? GOLDT : "#2B3F63")
            .opacity(this.statsIn ? (ok ? 1 : 0.5) : 0).transition("opacity", 250 + k * 80).tooltip(ok ? `Earned · ${need}` : `Locked · ${need}`)
            .child(div().p(2).rounded(22).bg(ok ? GOLDT : "#2B3F63").child(div().size(40).rounded(20).flex().items_center().justify_center()
              .bg(ok ? "#3A2E10" : "#101C33").font_family(FONT).text_size(20).text_color(ok ? GOLDT : DIM).child(ok ? glyph : "?")))
            .child(tx(name, 15, ok ? WHITE : DIM)).child(tx(need, 11, SKY))))));
    }

    // ---- floor transition: black screen with the section's dungeon name and floor
    const fx = this.floorFx;
    const curtain = fx && v_flex().absolute().left(0).top(0).right(0).bottom(0).items_center().justify_center().gap(8).bg("#000000")
      .opacity(fx.on ? 1 : 0).transition("opacity", 280)
      .child(tx(fx.name, 30, WHITE)).child(tx(fx.floor, 22, SKY));
    return root(v_flex().flex_1().min_h(0).gap(12)
      .child(h_flex().flex_1().min_h(0).gap(12).items_start()
        .child(menu)
        .child(v_flex().id("grove-stats-scroll").flex_1().h_full().min_h(0).overflow_y_scrollbar().child(body)))
      .child(dialogue))
      .when(Boolean(curtain), e => e.child(curtain));
  }

  // Fade to black, show the floor name, swap the section underneath, fade back in.
  floorTo(id, cx) {
    if ((this.statsTab ?? props()?.tab ?? "team") === id || this.floorFx) return;
    const names = { team: ["Grove Base", 1], roster: ["Explorer Camp", 2], map: ["Ledger Woods", 3], dungeons: ["Project Caverns", 4], jobs: ["Job Board", 5], badges: ["Badge Hall", 6] };
    const [name, f] = names[id] ?? ["Unknown", 1];
    this.floorFx = { name, floor: `B${f}F`, on: false }; cx.notify();
    cx.timer.after(20, cx => { this.floorFx.on = true; cx.notify(); });
    cx.timer.after(700, cx => { this.statsTab = id; this.dlgLine = 0; this.statsIn = false; this.statsT = 0; cx.notify(); });
    cx.timer.after(1050, cx => { this.floorFx.on = false; cx.notify(); this.statsAnimate(cx); this.statsType(cx); });
    cx.timer.after(1400, cx => { this.floorFx = null; cx.notify(); });
  }

  // Typewriter for the partner dialogue.
  statsType(cx) {
    const token = (this.dlgToken ?? 0) + 1; this.dlgToken = token; this.dlgChars = 0;
    const tick = cx => { if (this.dlgToken !== token) return; this.dlgChars += 2; cx.notify(); if (this.dlgChars < 400) cx.timer.after(28, tick); };
    cx.timer.after(120, tick);
  }

  // Bars and counters start at zero and grow in; called on open, refresh and section change.
  statsAnimate(cx) {
    const started = Date.now();
    cx.timer.after(40, cx => { this.statsIn = true; cx.notify(); });
    const tick = cx => { this.statsT = Math.min(1, (Date.now() - started) / 900); cx.notify(); if (this.statsT < 1) cx.timer.after(33, tick); };
    cx.timer.after(33, tick);
  }

  openTracker() {
    // A dialog, like Statistics: the split view of chats is shared by every tab, so a tracker tab could open but not be reached.
    const stale = spaces().flatMap(sp => sp.tabs).find(t => t.name === "Project tracker");   // an older tracker tab is replaced by the window
    if (stale) try { run("tab.close", { id: stale.id }); } catch {}
    openOverlay({ mod: "grove", kind: "dialog", width: 1240, height: 860, props: { view: "dashboard" } });
  }


  start(accountId, projectId, coordinator = false) {
    const p = this.data.projects.find(p => p.id === projectId) ?? this.data.projects[0];
    const argv = [PYTHON, SCRIPT, coordinator ? "coordinator" : "launch"];
    if (!coordinator) argv.push(accountId);
    argv.push("--project", p.id);
    run("tab.new", { name: coordinator ? `${p.name} · Lead` : `${p.name} · ${accountId}`, folder: p.path, argv });
  }

  connect(id) {
    run("tab.new", { name: `Connect ${this.data.accounts.find(a => a.id === id)?.name ?? "account"}`, argv: [PYTHON, SCRIPT, "login", id] });
  }

  add(cx) {
    cx.spawn(async cx => {
      const path = await pickFolder({ prompt: "Add project" });
      if (path) openOverlay({ mod: "grove", kind: "dialog", width: 520, height: 370,
        props: { view: "edit", project: { name: baseName(path), path, notes: "" } } });
      cx.notify();
    });
  }

  quota(w, width, stale, accent = GREEN) {
    const t = theme();
    const left = Math.max(0, Math.min(100, 100 - w.used));
    const color = stale ? t.dim : left <= 20 ? AMBER : accent;
    const name = w.minutes === 300 ? "5 hours" : w.minutes === 10080 ? "Weekly" : w.minutes ? `${w.minutes} min` : w.name;
    // Countdown to the reset, shown beside the name; the exact time is on hover (formatted by hand:
    // this runtime ignores toLocaleString options).
    const resets = w.resetsAt ? new Date(w.resetsAt * 1000) : null;
    const mins = resets ? Math.max(0, Math.round((resets - Date.now()) / 60000)) : null;
    const countdown = mins == null ? "" : mins <= 0 ? "resetting" : mins < 60 ? `resets in ${mins}m`
      : mins < 1440 ? `resets in ${Math.floor(mins / 60)}h ${mins % 60}m` : `resets in ${Math.floor(mins / 1440)}d ${Math.floor(mins % 1440 / 60)}h`;
    const h = resets?.getHours();
    const resetLabel = resets ? `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][resets.getDay()]} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][resets.getMonth()]} ${resets.getDate()}, ${h % 12 || 12}:${String(resets.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` : "unknown";
    return v_flex().gap(4).mt(7)
      .child(h_flex().justify_between().items_center()
        .child(h_flex().gap(6).items_baseline().min_w(0).tooltip(`Resets ${resetLabel}`)
          .child(text(name, 10.5, t.muted).flex_none())
          .when(Boolean(countdown), e => e.child(text(`· ${countdown}`, 10, mins != null && mins < 60 ? GREEN : t.dim).truncate())))
        .child(text(`${left.toFixed(0)}% left`, 11, color).font_medium()))
      .child(div().w_full().h(4).rounded(2).bg(t.border)
        .child(div().h(4).w(this.entered ? Math.max(1, width * left / 100) : 1).rounded(2).bg(color)
          .transition("width", { duration: 420, easing: "ease-out" })));
  }

  accountCard(a, width = 260) {
    const t = theme();
    const chats = live().filter(x => label(x, "account") === a.id);
    const working = chats.filter(x => chatState(x) === "working").length;
    const connected = a.authenticated === true;
    const unknown = a.remaining == null;
    const usable = connected && !a.duplicate && a.ready !== false;
    return v_flex().w_full().p(12).rounded(10).border_1().border_color(`${ACCOUNT_COLOR[a.id] ?? GREEN}88`).bg(t.surface).gap(2)
      .child(h_flex().items_center().gap(8)
        .child(image(a.provider === "claude" ? "icons/claude.svg" : "icons/codex.svg").size(18))
        .child(text(a.name, 12.5).font_semibold().flex_1())
        .child(this.pill(a.plan, t.dim))
        .child(div().size(6).rounded(3).bg(working ? GREEN : connected ? t.dim : AMBER)))
      .when(Boolean(a.duplicate), e => e.child(text("Same login as another account", 10.5, AMBER)))
      .when(a.ready === false, e => e.child(text(a.readyReason ?? "Setup required", 10.5, AMBER).mt(5)))
      .when(!connected, e => e.child(h_flex().mt(8).items_center().justify_between()
        .child(text(a.checkedAt ? "Not connected" : "Checking connection…", 10.5, t.dim))
        .child(this.button(`connect-${a.id}`, "Connect", () => this.connect(a.id)))))
      .when(connected && (a.windows ?? []).length > 0, e => e.children((a.windows ?? []).slice(0, 2).map(w => this.quota(w, width - 26, unknown, ACCOUNT_COLOR[a.id] ?? GREEN))))
      .when(connected && !(a.windows ?? []).length, e => e.child(text("Usage not available yet", 11, t.dim).mt(9)
        .tooltip(a.message ?? "Usage becomes available after a response in a Grove Claude session.")))
      .child(h_flex().mt(8).items_center().justify_between()
        .child(div().id(`chats-${a.id}`).text_size(10.5).text_color(chats.length ? GREEN : t.dim).cursor_pointer()
          .hover(s => s.text_color(t.foreground)).on_click((_e, cx) => this.menu("chats", { account: a.id }, 360, 320, cx))
          .child(`${chats.length} chat${chats.length === 1 ? "" : "s"}${working ? ` · ${working} working` : ""}  ▾`))
        .child(div().id(`new-${a.id}`).text_size(10.5).text_color(usable ? t.foreground : t.dim).cursor_pointer()
          .on_click((_e, cx) => a.ready === false && a.setupTerminal ? run("agent.focus", { terminal: a.setupTerminal }) : usable ? this.menu("start", { account: a.id }, 340, 300, cx) : this.connect(a.id))
          .child(usable ? "New chat  +" : "Sign in  ↗")))
      .when(connected && unknown && (a.windows ?? []).length > 0, e => e.child(text("Last reading · refresh to confirm", 9.5, t.dim).mt(3)))
      .when(Boolean(a.probeError), e => e.child(text("Refresh unavailable", 9.5, AMBER).tooltip(a.probeError)));
  }

  projectCard(p, compact = false) {
    const t = theme();
    const chats = live().filter(x => label(x, "project") === p.id);
    return v_flex().p(compact ? 10 : 16).gap(7).rounded(10).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().items_center().gap(8)
        .child(div().id(`icon-${p.id}`).w(32).h(32).flex_none().cursor_pointer().tooltip("Choose this project's Pokémon")
          .on_click(() => openOverlay({ mod: "grove", kind: "dialog", width: 640, height: 470, props: { view: "project-pet", project: p } }))
          .child(this.projectIcon(p)))
        .child(text(p.name, compact ? 12 : 15).font_semibold().flex_1().truncate())
        .child(div().id(`status-${p.id}`).cursor_pointer().on_click((_e, cx) => this.menu("status", { project: p.id }, 200, 170, cx))
          .child(this.pill(`${p.status} ▾`, p.status === "active" ? GREEN : t.dim))))
      .child(div().id(`path-${p.id}`).text_size(10.5).text_color(t.dim).truncate().tooltip(p.path).drag_paths([p.path])
        .child(p.path))
      .when(!compact && Boolean(p.notes), e => e.child(text(p.notes, 12, t.muted).line_height("18px")))
      .child(h_flex().items_center().justify_between()
        .child(div().id(`project-chats-${p.id}`).text_size(10.5).text_color(t.dim).cursor_pointer()
          .on_click((_e, cx) => this.menu("project-chats", { project: p.id }, 380, 350, cx)).child(`${chats.length} linked chat${chats.length === 1 ? "" : "s"}  ▾`))
        .child(h_flex().gap(6)
          .child(div().id(`task-${p.id}`).text_size(10.5).cursor_pointer().text_color(t.muted).tooltip("New git worktree for a task, so work stays isolated").child("New task ⎇")
            .on_click(() => openOverlay({ mod: "worktree", kind: "dialog", width: 520, height: 400, props: { folder: p.path } })))
          .child(div().id(`files-${p.id}`).text_size(10.5).cursor_pointer().text_color(t.muted).child("Files ↗")
            .on_click((_e, cx) => this.action(cx, ["open", "--project", p.id])))
          .child(div().id(`edit-${p.id}`).text_size(10.5).cursor_pointer().text_color(GREEN).child("Edit")
            .on_click(() => openOverlay({ mod: "grove", kind: "dialog", width: 520, height: 370, props: { view: "edit", project: p } })))));
  }

  projectIcon(p) {
    const sp = this.species().find(x => x.id === p.pokemon);
    const pf = sp && ((sp.portraits ?? []).find(f => f.name === "Normal") ?? (sp.portraits ?? [])[0]);
    return pf ? image(pf.file).w(32).h(32) : image(`mods/grove/ui/Item/${itemFor(p.id)}.None.png`).w(32).h(32);
  }

  projectPetPicker(cx) {
    const t = theme();
    const p = props().project;
    if (!this.dex && !this.dexLoading) {
      this.dexLoading = true;
      cx.spawn(async cx => { try { this.dex = await this.api(["pet-dex"]); } catch (e) { this.addError = String(e.message); } this.dexLoading = false; cx.notify(); });
    }
    const pick = (id, label) => (_e, cx) => {
      if (this.adding) return;
      this.adding = label ?? id; this.addError = ""; cx.notify();
      cx.spawn(async cx => {
        try { await this.api(["project", "--id", p.id, "--pokemon", id]); await this.reloadNow(); closeOverlay(props().overlay); }
        catch (e) { this.addError = String(e.message); }
        this.adding = null; cx.notify();
      });
    };
    const q = (this.search.value() ?? "").trim().toLowerCase();
    const rows = (this.dex ?? []).filter(r => !q || r.name.toLowerCase().includes(q) || r.number.includes(q) || String(Number(r.number)) === q).slice(0, 80);
    return v_flex().size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().gap(8).child(text(`Pokémon for ${p.name}`, 15).font_semibold().flex_1())
        .child(this.button("proj-pet-random", "Random", pick("random", "a random Pokémon")))
        .child(this.button("proj-pet-default", "Use game item", pick("")))
        .child(this.button("proj-pet-close", "Close", () => closeOverlay(props().overlay))))
      .child(Input.new(this.search).h(34).px(10).w_full().rounded(7).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))
      .when(Boolean(this.addError), e => e.child(text(this.addError, 11, AMBER)))
      .child(text(this.adding ? `Getting ${this.adding}… a few seconds if it must be downloaded` : this.dex ? "All Pokémon with Mystery Dungeon sprites. Click one; new ones download on demand." : "Loading the Pokémon list…", 11, t.dim))
      .child(v_flex().id("proj-pet-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .children(rows.map(r => h_flex().id(`pdex-${r.id}`).px(10).py(7).gap(10).items_center().rounded(7).cursor_pointer().text_size(12)
          .bg(r.id === p.pokemon ? t.selected : "#00000000").hover(s => s.bg(t.raised)).on_click(pick(r.id, r.name))
          .child(text(r.number, 10.5, t.dim).w(40)).child(div().flex_1().child(r.name))
          .child(text(r.id === p.pokemon ? "Current" : r.built ? "Ready" : "Download", 10.5, r.built || r.id === p.pokemon ? GREEN : t.muted)))));
  }

  species() { return this.data.companionLibrary?.species ?? []; }

  currentSpecies() {
    const all = this.species();
    return all.find(x => x.id === shared(PET)) ?? all.find(x => x.id === "treecko") ?? all[0] ?? null;
  }

  petScene() {
    const sp = this.currentSpecies();
    const needs = live().some(x => ["blocked", "error"].includes(chatState(x)));
    if (!sp) return { file: "mods/grove/treecko-pixel-idle.webp", width: 80, height: 80 };
    if (this.override === "attention" || (!this.override && needs)) { this.shownKey = null; return sp.attention; }
    const k = sp.patrol.phases ? this.variant % sp.patrol.phases : 0;
    const file = k ? sp.patrol.file.replace("patrol.webp", `patrol-p${k}.webp`) : sp.patrol.file;
    if (this.shownKey !== file) { this.shownKey = file; this.shownSince = Date.now(); }
    return { ...sp.patrol, file };
  }

  // Where the patrol is right now (centre x, facing, phase), from its baked segment timeline.
  patrolNow(sp) {
    const p = sp.patrol;
    const dur = p.durationMs, step = p.phaseMs ?? 0;
    const phase = ((this.variant % (p.phases ?? 1)) * step + Date.now() - (this.shownSince ?? Date.now())) % dur;
    const seg = p.segments.find(s => phase >= s.startMs && phase < s.endMs) ?? p.segments[0];
    const f = (phase - seg.startMs) / (seg.endMs - seg.startMs);
    const x = seg.name === "crawl-right" ? p.leftCenter + (p.rightCenter - p.leftCenter) * f
      : seg.name === "crawl-left" ? p.rightCenter - (p.rightCenter - p.leftCenter) * f
      : seg.name.endsWith("right") && seg.name !== "turn-right" ? p.rightCenter
      : seg.name === "turn-left" ? p.rightCenter : p.leftCenter;
    const facing = seg.name === "crawl-right" || seg.name === "pause-right" ? 2 : seg.name === "crawl-left" || seg.name === "pause-left" ? 6 : 0;
    return { phase, x, facing };
  }

  // Click: play the chosen move where the Pokemon stands, then resume the patrol from that same spot.
  wave(cx) {
    const sp = this.currentSpecies();
    if (!sp || this.frozen) return;
    const move = sp.animations.find(m => m.name === shared(CLICK)) ?? sp.animations.find(m => m.name === "Pose") ?? sp.animations.find(m => m.name === "Hop");
    if (!move) return;
    const now = this.patrolNow(sp);
    const idx = move.directions > 1 ? Math.min(now.facing, move.directions - 1) : 0;
    const size = move.directionSizes?.[idx] ?? move;
    this.frozen = { x: now.x, file: move.pathPattern ? move.pathPattern.replace("{direction}", idx) : move.file, width: size.width, height: size.height };
    cx.notify();
    cx.timer.after((move.durationMs ?? 1500) + 150, cx => {
      const step = sp.patrol.phaseMs || 1000;
      this.variant = Math.round(now.phase / step) % (sp.patrol.phases ?? 1);
      this.lastWave = { stoppedAtMs: Math.round(now.phase), x: Math.round(now.x), resumedAtMs: this.variant * step, errorMs: Math.abs(Math.round(now.phase) - this.variant * step) };
      this.shownKey = null;
      this.frozen = null;
      cx.notify();
    });
  }

  // The chats waiting on a decision from you, most urgent first.
  needy() { return live().filter(x => ["blocked", "error"].includes(chatState(x))); }

  focusNeedy() {
    const list = this.needy();
    if (!list.length) { notify({ title: "Nothing needs you", body: "No chat is waiting on a go-ahead.", level: "success" }); return; }
    run("agent.focus", { terminal: list[0].address });
  }

  openPicker() {
    openOverlay({ mod: "grove", kind: "dialog", width: 600, height: 520, props: { view: "split-picker" } });
  }

  // Always-visible strip under the tabs: toggle chats in and out, pick an arrangement; the main area follows.
  layoutBar() {
    const t = theme();
    const chats = live();
    const sel = (shared(SEL) ?? []).filter(a => chats.some(c => c.address === a));
    const on = Boolean(shared(SAVED));
    const preset = shared(PRESET) ?? "grid";
    const apply = (list, id) => list.length ? openSplit(list, id, true) : closeSplit();
    const toggle = a => () => apply(sel.includes(a) ? sel.filter(x => x !== a) : [...sel, a], preset);
    const reorder = list => openSplit(list, preset, true);
    const makeMain = a => () => { const c = chats.find(x => x.address === a); if (c) setPin(c, true); reorder([a, ...sel.filter(x => x !== a)]); };
    const unpin = a => () => { const c = chats.find(x => x.address === a); if (c) setPin(c, false); };
    const move = (a, d) => () => {
      const i = sel.indexOf(a), j = i + d;
      if (i < 0 || j < 0 || j >= sel.length) return;
      const next = [...sel]; [next[i], next[j]] = [next[j], next[i]]; reorder(next);
    };
    // Chats in the split view, in order, with controls: click the name to make it the main chat.
    const viewChip = (chat, i) => {
      const color = ACCOUNT_COLOR[label(chat, "account")] ?? GREEN;
      const needs = ["blocked", "error"].includes(chatState(chat));
      const btn = (id, glyph, fn, tip) => div().id(`${id}-${chat.address}`).flex_none().w(18).h(22).flex().items_center().justify_center().rounded(9)
        .cursor_pointer().text_size(12).text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.foreground)).tooltip(tip).on_click(fn).child(glyph);
      return h_flex().id(`strip-${chat.address}`).flex_none().h(28).px(4).gap(2).items_center().rounded(14)
        .border_1().border_color(needs ? AMBER : color).bg(t.selected)
        .child(div().w(2))
        .child(h_flex().id(`strip-main-${chat.address}`).gap(5).items_center().px(3).cursor_pointer()
          .tooltip(i === 0 && isPinned(chat) ? "Pinned as main · click to unpin" : "Pin as the main chat").on_click(i === 0 && isPinned(chat) ? unpin(chat.address) : makeMain(chat.address))
          .child(text(i === 0 ? "★" : String(i + 1), 10.5, i === 0 ? GOLD : t.dim).flex_none())
          .child(div().size(7).rounded(4).bg(stateColor(chatState(chat))).flex_none())
          .when(needs, e => e.child(text("needs you", 10, AMBER).font_semibold().flex_none()))
          .child(text(chatTitle(chat), 11, t.foreground).max_w(125).truncate()))
        .child(btn("out", "×", toggle(chat.address), "Remove from view"));
    };
    const MAXCHIPS = 5;
    const ordered = groupAgents(chats).filter(c => !on || !sel.includes(c.address));
    const allChips = (on ? [...sel.map((a, i) => viewChip(chats.find(c => c.address === a), i))] : []).concat(ordered.map(chat => {
      const picked = sel.includes(chat.address);
      const color = ACCOUNT_COLOR[label(chat, "account")] ?? GREEN;
      return h_flex().id(`strip-${chat.address}`).flex_none().h(26).px(9).gap(6).items_center().rounded(13).cursor_pointer()
        .border_1().border_color(["blocked", "error"].includes(chatState(chat)) ? AMBER : picked ? color : t.border).bg(picked ? t.selected : t.surface)
        .hover(s => s.bg(t.raised)).on_click(toggle(chat.address))
        .child(div().size(7).rounded(4).bg(stateColor(chatState(chat))))
        .when(["blocked", "error"].includes(chatState(chat)), e => e.child(text("needs you", 10, AMBER).font_semibold().flex_none()))
        .child(text(chatTitle(chat), 11, picked ? t.foreground : t.muted).max_w(170).truncate());
    }));
    const chips = allChips.slice(0, MAXCHIPS);
    if (allChips.length > MAXCHIPS) chips.push(div().id("strip-overflow").flex_none().h(26).px(10).flex().items_center().rounded(13).cursor_pointer()
      .border_1().border_color(t.border).bg(t.surface).text_size(11).text_color(t.muted).hover(s => s.bg(t.raised))
      .tooltip("Show every chat and choose which are on screen").on_click(() => this.openPicker()).child(`+${allChips.length - MAXCHIPS} more ▾`));
    const presets = [["single", "▢", "Single"], ["rows", "☰", "Stack"], ["cols", "◫", "Side"], ["grid", "⊞", "Grid"], ["main-left", "◧", "Main L"], ["main-top", "⬒", "Main T"], ["center", "◈", "Center"]];
    const ghost = (id, title, tip, fn) => h_flex().id(id).flex_none().h(28).px(10).gap(5).items_center().rounded(8).cursor_pointer().text_size(11)
      .bg(t.raised).border_1().border_color(t.border).text_color(t.muted)
      .hover(s => s.border_color("#5F9C7B").text_color(t.foreground)).when(Boolean(tip), e => e.tooltip(tip)).on_click(fn).child(title);
    return h_flex().size_full().px(10).gap(8).items_center().bg(t.chrome).text_color(t.foreground)
      .child(h_flex().flex_none().h(32).p(3).gap(2).items_center().rounded(10).bg(t.surface).border_1().border_color(t.border)
        .children(presets.map(([id, glyph, title]) => {
          const active = id === "single" ? !on : on && preset === id;
          return h_flex().id(`strip-preset-${id}`).h(24).px(8).gap(5).items_center().rounded(7).cursor_pointer().text_size(11)
            .when(active, e => e.bg("#27603F").border_1().border_color("#4FA077").shadow_sm().text_color("#DDF7E8").font_semibold())
            .when(!active, e => e.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
            .tooltip(`${title} layout`)
            .on_click(() => id === "single" ? closeSplit() : apply(sel.length ? sel : chats.map(c => c.address), id))
            .child(text(glyph, 12, active ? "#DDF7E8" : null)).child(title);
        })))
      .child(div().w(1).h(18).bg(t.border).flex_none())
      .when(this.needy().length > 0, e => e.child(div().id("strip-needs").flex_none().h(26).px(10).flex().items_center().rounded(13).cursor_pointer()
        .bg("#3A2E14").border_1().border_color(AMBER).text_size(11).text_color(AMBER).font_semibold()
        .hover(s => s.opacity(0.85)).on_click(() => this.focusNeedy()).child(`⚑ ${this.needy().length} need${this.needy().length === 1 ? "s" : ""} you`)))
      .child(h_flex().id("strip-chats").flex_1().min_w(0).gap(6).items_center().overflow_x_scroll().children(chips))
      .child(h_flex().id("strip-pin").flex_none().h(28).px(10).gap(5).items_center().rounded(8).cursor_pointer().text_size(11)
        .when(Boolean(shared(LPIN)), e => e.bg("#27603F").border_1().border_color("#4FA077").text_color("#DDF7E8").font_semibold())
        .when(!shared(LPIN), e => e.bg(t.raised).border_1().border_color(t.border).text_color(on ? t.muted : t.dim).hover(s => s.border_color("#5F9C7B").text_color(t.foreground)))
        .tooltip(shared(LPIN) ? "Layout pinned: Grove keeps this arrangement and brings it back after updates. Click to unpin." : on ? "Pin this layout so Grove keeps it and brings it back after updates" : "Open a layout first, then pin it")
        .on_click((_e, cx) => { pinLayout(!shared(LPIN)); cx.notify(); })
        .child(shared(LPIN) ? "◉ Pinned" : "○ Pin layout"))
      .child(ghost("strip-free", "✥ Free panes", "Turn these chats into real panes you can drag, swap and resize",
        () => freePanes(sel.length ? sel : groupAgents(chats).slice(0, 4).map(c => c.address), preset)))
      .child(ghost("strip-layouts", "☷ Layouts ▾", "Saved arrangements", () => this.openLayouts()))
      .child(ghost("strip-more", "⇅ Order", "Choose and order the chats on screen", () => this.openPicker()));
  }

  splitBar() {
    const t = theme();
    const p = props();
    return h_flex().size_full().px(8).gap(6).items_center().bg(t.chrome).text_color(t.foreground)
      .child(text(`Split view · ${p.terminals.length}`, 11.5, t.dim).font_semibold().px(4))
      .children(PRESETS.map(([id, title]) => this.button(`split-${id}`, title, () => openSplit(p.terminals, id, true), id === p.preset)))
      .child(div().flex_1())
      .child(this.button("split-edit", "Choose chats", () => this.openPicker()))
      .child(this.button("split-close", "Close split view", () => closeSplit()));
  }

  splitPicker(cx) {
    const t = theme();
    const chats = live();
    const toggle = a => (_e, cx) => { this.sel = this.sel.includes(a) ? this.sel.filter(x => x !== a) : [...this.sel, a]; cx.notify(); };
    const rows = chats.map(chat => {
      const n = this.sel.indexOf(chat.address) + 1;
      const acct = this.data.accounts.find(a => a.id === label(chat, "account"));
      const proj = this.data.projects.find(p => p.id === label(chat, "project"));
      return h_flex().id(`split-pick-${chat.address}`).gap(9).items_center().px(10).py(8).rounded(7).cursor_pointer()
        .bg(n ? t.raised : t.popover).hover(s => s.bg(t.raised)).on_click(toggle(chat.address))
        .child(div().size(20).rounded(10).flex().items_center().justify_center().text_size(10.5).border_1().border_color(n ? GREEN : t.border)
          .text_color(n ? GREEN : t.dim).child(n ? String(n) : ""))
        .child(div().size(6).rounded(3).bg(stateColor(chatState(chat))))
        .child(v_flex().flex_1().min_w(0).gap(2).child(text(chatTitle(chat), 11.5).truncate())
          .child(text(`${acct?.name ?? "Unassigned"} · ${proj?.name ?? "No project"} · ${chatState(chat)}`, 10, t.dim).truncate()));
    });
    return v_flex().size_full().p(16).gap(12).bg(t.popover).text_color(t.foreground)
      .child(text("Split view", 16).font_semibold())
      .child(text("Pick chats in the order you want them, then an arrangement.", 11, t.dim))
      .child(h_flex().gap(8)
        .child(this.button("split-working", "Select working", (_e, cx) => { this.sel = chats.filter(x => chatState(x) === "working").map(x => x.address); cx.notify(); }))
        .child(this.button("split-all", "Select all", (_e, cx) => { this.sel = chats.map(x => x.address); cx.notify(); }))
        .child(this.button("split-clear", "Clear", (_e, cx) => { this.sel = []; cx.notify(); })))
      .child(v_flex().id("split-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .children(rows.length ? rows : [text("No live chats yet.", 12, t.dim).p(10)]))
      .child(h_flex().flex_wrap().gap(6).children(PRESETS.map(([id, title]) => this.button(`pick-${id}`, title, (_e, cx) => { this.preset = id; cx.notify(); }, id === this.preset))))
      .child(h_flex().justify_end().gap(8)
        .child(this.button("split-cancel", "Cancel", () => closeOverlay(props().overlay)))
        .child(this.button("split-open", `Open ${this.sel.length || ""} in split view`, () => {
          if (!this.sel.length) return;
          const sel = [...this.sel], preset = this.preset;
          closeOverlay(props().overlay);
          openSplit(sel, preset, true);
        }, true)));
  }

  petMenu(preview = {}) {
    openOverlay({ mod: "grove", kind: "dialog", width: 780, height: 760, props: { view: "pet-library", ...preview } });
  }

  // Click-to-wave and right-click-to-browse, attached to real controls (the heading and footer) because
  // the transparent patrol overlay must not swallow clicks meant for the controls underneath it.
  petClicks(el) {
    return el.cursor_pointer()
      .on_click((_e, cx) => this.wave(cx))
      .on_mouse_down("right", () => this.petMenu());
  }

  // Zero layout height: drawn absolutely just above the dock's top edge, no handlers so clicks pass through.
  patrol() {
    const scene = this.petScene();
    const f = this.frozen;
    const k = scaleNow();
    if (f) {
      const h = Math.max(px(scene.height), px(f.height));
      return div().absolute().left(0).top(-h).w_full().h(h).flex().justify_center()
        .child(div().relative().w(px(240)).h(h).child(image(f.file).absolute().left(Math.round((f.x - f.width / 2) * k)).top(h - px(f.height)).w(px(f.width)).h(px(f.height))));
    }
    return div().absolute().left(0).top(-px(scene.height)).w_full().h(px(scene.height)).flex().items_end().justify_center()
      .child(image(scene.file).w(px(scene.width)).h(px(scene.height)));
  }

  activity() {
    const t = theme();
    const chats = groupAgents(live());
    const main = mainAgent(live());
    const count = st => chats.filter(x => chatState(x) === st).length;
    const needs = count("blocked") + count("error");
    const head = [needs ? `${needs} need${needs === 1 ? "s" : ""} you` : "", count("working") ? `${count("working")} working` : "", count("done") ? `${count("done")} done` : "", count("idle") ? `${count("idle")} idle` : ""].filter(Boolean).join(" · ");
    const LIMIT = 5, all = Boolean(this.agentsAll) && chats.length > LIMIT;
    const shown = all ? chats : chats.slice(0, LIMIT);
    const toggle = label => div().id("agents-toggle").px(8).py(5).text_size(10.5).text_color(t.muted).cursor_pointer().hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => { this.agentsAll = !this.agentsAll; cx.notify(); }).child(label);
    const rows = shown.map(x => this.chatRow(x, false, main && x.address === main.address));
    return v_flex().flex_none().relative().child(this.patrol()).when(chats.length > 0, e => e.child(v_flex().rounded(12).bg(t.surface).px(4).pb(6).gap(1)
      .border_1().border_color(needs ? AMBER : t.border)
      .child(this.petClicks(div().id("pet-heading").tooltip("Click to wave · right-click to switch or browse")).child(text(`◆ AGENTS · ${head}`, 9.5, needs ? AMBER : t.dim).font_semibold().px(8).py(4)))
      .child(all ? v_flex().id("agents-scroll").max_h(420).overflow_y_scrollbar().gap(1).children(rows) : v_flex().gap(1).children(rows))
      .when(chats.length > LIMIT, e => e.child(toggle(all ? "Show less ▴" : `View all ${chats.length} ▾`)))));
  }

  // One Pokemon per chat (auto-assigned, click to change); its animation follows the chat's state.
  // Each agent gets its own Pokemon: saved choice first, otherwise the first species nobody else has.
  petMap() {
    const all = this.species();
    const saved = shared(CHATPETS) ?? {};
    const chats = [...live()].sort((x, y) => String(x.address).localeCompare(String(y.address), undefined, { numeric: true }));
    const out = {}, used = new Set([(this.currentSpecies()?.id ?? "treecko"), ...(this.data?.roles ?? []).map(rolePet)]);
    const held = roleHolders(this.data?.roles, chats);
    for (const c of chats) if (held[c.address]) { out[c.address] = rolePet(held[c.address]); used.add(out[c.address]); }
    for (const c of chats.filter(temporaryHelper)) {   // helpers pick before new ordinary chats, so those can't take their pet
      if (out[c.address]) continue;
      // Pseudo-random but deterministic from the address: stable across every view, with no shared writes during render.
      const h = [...String(c.address)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
      const pick = all.map((_, i) => all[(h + i) % all.length]).find(x => !used.has(x.id));
      if (pick) { out[c.address] = pick.id; used.add(pick.id); }
    }
    for (const c of chats) {                       // keep valid, non-duplicate choices
      if (out[c.address]) continue;
      if (temporaryHelper(c)) continue;           // helpers borrow a free pet only while live
      const id = saved[c.address];
      if (all.some(x => x.id === id) && !used.has(id)) { out[c.address] = id; used.add(id); }
    }
    for (const c of chats) {                       // ordinary chats cannot take a live helper's pet
      if (temporaryHelper(c)) continue;
      if (out[c.address]) continue;
      const free = all.find(x => !used.has(x.id));
      if (free) { out[c.address] = free.id; used.add(free.id); }
    }
    return out;
  }

  petMapHas(chat) { return live().some(c => String(c.address) === String(parentOf(chat))); }

  chatPetId(chat) { return this.petMap()[chat.address] ?? null; }

  roleOf(chat) { return roleHolders(this.data?.roles, live())[chat.address] ?? null; }

  // Bring a chat to the front: in split view it joins (or is already in) the split; otherwise its tab shows.
  focusChat(chat) {
    if (props()?.overlay) closeOverlay(props().overlay);
    const sel = shared(SEL) ?? [];
    if (shared(SAVED) && !sel.includes(chat.address)) openSplit([...sel, chat.address], shared(PRESET) ?? "grid");
    else run("agent.focus", { terminal: chat.address });
  }

  chatPet(chat) {
    const all = this.species();
    const sp = all.find(x => x.id === this.chatPetId(chat));
    if (!sp) return div().size(6).rounded(3).bg(stateColor(chatState(chat)));
    const clip = sp.animations.find(a => a.name === STATE_MOVE[chatState(chat)]) ?? sp.animations.find(a => a.name === "Idle") ?? sp.patrol;
    const small = scaleNow() < 1;
    const box = small ? 30 : 48;
    const d = small ? { w: px(clip.width), h: px(clip.height) } : fit(clip.width, clip.height, 48);
    const next = all[(all.indexOf(sp) + 1) % all.length].id;
    return div().id(`pet-of-${chat.address}`).w(box).h(box).flex_none().flex().items_end().justify_center().cursor_pointer()
      .tooltip(this.roleOf(chat) ? `${sp.name} · ${this.roleOf(chat).title}` : temporaryHelper(chat) ? `${sp.name} · temporary helper` : `${sp.name} · click to switch Pokémon`)
      .on_click((_e, cx) => { if (this.roleOf(chat) || temporaryHelper(chat)) return; setShared(CHATPETS, { ...this.petMap(), [chat.address]: next }); cx.notify(); })
      .child(image(clip.file).w(d.w).h(d.h));
  }

  chatRow(chat, assignable = false, isMain = false) {
    const t = theme();
    const p = this.data.projects.find(p => p.id === label(chat, "project"));
    const a = this.data.accounts.find(a => a.id === label(chat, "account"));
    const status = chatState(chat);
    const sp = this.species().find(x => x.id === this.chatPetId(chat));
    const sub = Boolean(parentOf(chat)) && this.petMapHas(chat);
    const role = this.roleOf(chat);
    return h_flex().gap(9).items_center().py(6).px(8).rounded(7).hover(s => s.bg(t.raised))
      .when(sub, e => e.ml(14))
      .when(status === "blocked" || status === "error", e => e.bg("#3A2E14").border_1().border_color(AMBER))
      .child(this.chatPet(chat))
      .child(v_flex().flex_1().min_w(0).gap(3).id(`chat-${chat.address}`).cursor_pointer().on_click(() => this.focusChat(chat))
        .when(Boolean(role), e => e.tooltip(`${sp?.name ?? ""} · ${role.title}\n${role.responsibilities.map(x => `• ${x}`).join("\n")}\nNow: ${chatTitle(chat)}`))
        .on_mouse_down("right", () => openOverlay({ mod: "grove", kind: "dialog", width: 420, height: 190, props: { view: "nickname", address: chat.address, current: (shared(NICK) ?? {})[chat.address] ?? "" } }))
        .child(h_flex().gap(6).items_baseline()
          .when(isMain, e => e.child(text("★", 11, GOLD).flex_none().tooltip("Main agent")))
          .when(Boolean(sp), e => e.child(text(sp.name, 11.5, ACCOUNT_COLOR[label(chat, "account")] ?? GREEN).font_semibold().flex_none()))
          .child(text(`${temporaryHelper(chat) ? "↳ temporary helper · " : sub ? (chat.parent ? "↳ sub-agent · " : "↳ worker · ") : ""}${role ? role.title : chatTitle(chat)}`, 11, role ? t.foreground : t.muted).truncate()))
        .child(h_flex().gap(5).child(text(STATE_LABEL[status] ?? status, 10, stateColor(status)).font_semibold().flex_none())
          .child(text(`· ${a?.name ?? "Unassigned"} · ${p?.name ?? "No project"}`, 10, t.dim).truncate())))
      .child(div().id(`pin-${chat.address}`).cursor_pointer().text_size(10).text_color(isPinned(chat) ? GOLD : t.dim).hover(s => s.text_color(t.foreground))
        .tooltip(isPinned(chat) ? "Pinned as main · click to unpin" : "Pin as the main chat: always first, stays main").on_click((_e, cx) => { setPin(chat, !isPinned(chat)); cx.notify(); }).child(isPinned(chat) ? "pinned" : "pin"))
      .child(div().id(`peek-${chat.address}`).cursor_pointer().text_size(10).text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Peek at this terminal without moving panes")
        .on_click(() => run("terminal.peek", { terminal: chat.address })).child("peek"))
      .when(assignable, e => e.child(div().id(`assign-${chat.address}`).cursor_pointer().text_size(11).text_color(GREEN)
        .on_click((_e, cx) => this.menu("assign", { terminal: chat.address }, 320, 300, cx)).child("Project ▾")));
  }

  sidebar(cx) {
    const t = theme();
    const active = this.data.projects.filter(p => p.status !== "done");
    return v_flex().size_full().min_h(0).bg(t.chrome).text_color(t.foreground).px(12).pb(10)
      .child(h_flex().h(54).flex_none().items_center().gap(8)
        .child(this.facePortrait())
        .child(v_flex().gap(1).flex_1().child(text("Grove", 18).font_semibold()).child(text("YOUR AGENT WORKSPACE", 9, GOLD)))
        .child(div().id("grove-settings").text_size(15).text_color(t.dim).cursor_pointer().child("⚙")
          .on_click(() => run("app.settings", { section: "look" }))))
      .child(v_flex().id("grove-sidebar-scroll").flex_1().min_h(0).overflow_y_scrollbar().gap(10).pb(56)
        .child(this.heading("CONNECTED ACCOUNTS", this.refreshButton("refresh-usage", "Refresh")))
        .children(this.data.accounts.map(a => this.accountCard(a, this.width - 24)))
        .child(h_flex().mt(8).justify_between().items_center().child(text("◆ PROJECTS", 10.5, GOLD).font_semibold())
          .child(div().id("add-project").text_size(11).text_color(GREEN).cursor_pointer().on_click((_e, cx) => this.add(cx)).child("+ Add")))
        .children(active.map(p => this.projectCard(p, true)))
        .child(v_flex().gap(8).mt(4)
          .child(h_flex().gap(8)
            .child(this.tile("open-tracker", "▦", "Project tracker", `${active.length} active · capacity`, GREEN, () => this.openTracker()))
            .child(this.tile("open-images", "◩", "Send image", "Paste, preview, send", "#F79BBE", () => this.openImages())))
          .child(h_flex().gap(8)
            .child(this.tile("open-split", "⊞", "Split view", `${live().length} live chat${live().length === 1 ? "" : "s"}`, "#8FB8F0", () => this.openPicker()))
            .child(this.tile("open-chats", "⌕", "Find a chat", "Search saved chats", "#C9A2F0", () => this.openChats())))
          .child(h_flex().gap(8)
            .child(this.tile("open-deliverables", "▣", "Deliverables", this.readyCount() ? `${this.readyCount()} ready for you` : "Packages and builds", AMBER, () => this.openDeliverables()))
            .child(this.tile("open-stats", "▥", "Statistics", "Usage and trends", "#7FD3D8", () => this.openStats()))))
        .when(Boolean(this.error), e => e.child(text(this.error, 10.5, AMBER))))
      .child(div().pt(4).child(this.activity()))
      .child(this.petClicks(h_flex().id("pet-footer")).h(28).items_center().justify_between()
        .child(text("● Ponytail required", 10, GREEN).tooltip("All Codex coding sessions launched by Grove must apply Ponytail."))
        .child(text("2 workers max", 10, t.dim)));
  }

  dashboard(cx) {
    const t = theme();
    const chats = live();
    const active = this.data.projects.filter(p => p.status === "active").length;
    const accountWidth = Math.max(200, (this.width - 64) / 3);
    return v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).p(24)
      .child(h_flex().items_center().gap(12).mb(20)
        .child(v_flex().flex_1().gap(5).child(text("A place for every project.", 25).font_semibold())
          .child(text(`${active} active project${active === 1 ? "" : "s"} · ${chats.length} live chats · one shared workspace`, 12, t.dim)))
        .child(this.button("dash-add", "+ Add project", (_e, cx) => this.add(cx)))
        .child(this.button("new-coordinator", "Start coordinator", (_e, cx) => this.menu("coordinate", {}, 340, 300, cx), true))
        .when(Boolean(props()?.overlay), e => e.child(this.button("dash-close", "Close", () => closeOverlay(props().overlay)))))
      .child(v_flex().id("grove-dashboard-scroll").flex_1().min_h(0).overflow_y_scrollbar().gap(22)
        .child(v_flex().gap(8).child(this.heading("ACCOUNT CAPACITY", this.refreshButton("dash-refresh", "Refresh usage")))
          .child(h_flex().gap(12).children(this.data.accounts.map(a => div().flex_1().min_w(0).child(this.accountCard(a, accountWidth)))))
          .child(text(`New long tasks keep ${this.data.reservePercent}% in reserve. A stale or unavailable reading is shown as unknown.`, 10.5, t.dim)))
        .child(v_flex().gap(10).child(this.heading("PROJECT TRACKER"))
          .children(this.data.projects.map(p => this.projectCard(p))))
        .child(v_flex().gap(5).child(this.heading("CHATS & AGENTS", this.pill(`${chats.filter(x => chatState(x) === "working").length} working`)))
          .children(chats.map(chat => this.chatRow(chat, true)))
          .when(!chats.length, e => e.child(text("Start a chat or coordinator to bring a project to life.", 12, t.dim)))));
  }

  menuView(cx) {
    const p = props();
    const t = theme();
    const rows = [];
    const row = (id, title, subtitle, fn) => v_flex().id(id).px(10).py(10).gap(4).rounded(7).cursor_pointer()
      .hover(s => s.bg(t.raised)).on_click((_e, cx) => { closeOverlay(p.overlay); fn(cx); })
      .child(text(title, 12)).when(Boolean(subtitle), e => e.child(text(subtitle, 10.5, t.dim).truncate()));
    let title = "Projects";
    if (p.menu === "chats" || p.menu === "project-chats") {
      title = p.menu === "chats" ? `${this.data.accounts.find(a => a.id === p.account)?.name ?? "Account"} chats` : "Project chats";
      const chats = live().filter(x => p.menu === "chats" ? label(x, "account") === p.account : label(x, "project") === p.project);
      rows.push(...chats.map(x => this.chatRow(x, true)));
      if (!chats.length) rows.push(text("No linked chats yet.", 12, t.dim).p(10));
    } else if (p.menu === "status") {
      title = "Project status";
      rows.push(...["active", "paused", "done"].map(s => row(`set-${s}`, s[0].toUpperCase() + s.slice(1), "", cx => this.action(cx, ["project", "--id", p.project, "--status", s]))));
    } else {
      title = p.menu === "assign" ? "Link chat to project" : p.menu === "coordinate" ? "Coordinate a project" : "Start chat in project";
      rows.push(...this.data.projects.map(project => row(`pick-${project.id}`, project.name, project.path, cx => {
        if (p.menu === "assign") this.action(cx, ["assign", p.terminal, project.id]);
        else this.start(p.account, project.id, p.menu === "coordinate");
      })));
    }
    return v_flex().size_full().min_h(0).p(8).bg(t.popover).text_color(t.foreground)
      .relative().top(this.entered ? 0 : -6).opacity(this.entered ? 1 : 0)
      .transition("opacity", EASE).transition("top", EASE)
      .child(text(title, 11, t.dim).px(10).py(8).font_semibold())
      .child(v_flex().id("grove-popup-list").flex_1().min_h(0).overflow_y_scrollbar().children(rows));
  }

  facePortrait() {
    const sp = this.currentSpecies();
    const list = sp?.portraits ?? [];
    const face = list.find(f => f.name === shared(FACE)) ?? list.find(f => f.name === "Normal") ?? list[0];
    return face ? image(face.file).w(40).h(40).flex_none() : div().w(40).h(40);
  }

  petSearch(cx) {
    const t = theme();
    if (!this.dex && !this.dexLoading) {
      this.dexLoading = true;
      cx.spawn(async cx => { try { this.dex = await this.api(["pet-dex"]); } catch (e) { this.addError = String(e.message); } this.dexLoading = false; cx.notify(); });
    }
    const q = (this.search.value() ?? "").trim().toLowerCase();
    const rows = (this.dex ?? []).filter(r => !q || r.name.toLowerCase().includes(q) || r.number.includes(q) || String(Number(r.number)) === q).slice(0, 60);
    const choose = r => (_e, cx) => {
      if (r.built && this.species().some(x => x.id === r.id)) { setShared(PET, r.id); cx.notify(); return; }
      if (this.adding) return;
      this.adding = r.id; this.addError = ""; cx.notify();
      cx.spawn(async cx => {
        try { await this.api(["pet-add", r.id]); r.built = true; await this.reloadNow(); setShared(PET, r.id); }
        catch (e) { this.addError = String(e.message); }
        this.adding = null; cx.notify();
      });
    };
    return v_flex().flex_1().min_h(0).gap(8)
      .child(Input.new(this.search).h(34).px(10).w_full().rounded(7).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))
      .when(Boolean(this.addError), e => e.child(text(this.addError, 11, AMBER)))
      .child(text(this.adding ? `Downloading ${this.adding}… this takes a few seconds` : this.dex ? "Click a Pokémon to use it. Any that are not on this computer yet download first." : "Loading the Pokémon list…", 10.5, t.dim))
      .child(v_flex().id("pet-search-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .children(rows.map(r => h_flex().id(`dex-${r.id}`).px(10).py(7).gap(10).rounded(7).cursor_pointer().text_size(12)
          .hover(s => s.bg(t.raised)).on_click(choose(r))
          .child(text(r.number, 10.5, t.dim).w(40)).child(div().flex_1().child(r.name))
          .child(text(this.adding === r.id ? "Downloading…" : r.built ? "Ready" : "Download", 10.5, r.built ? GREEN : t.muted)))));
  }

  petLibrary(cx) {
    const t = theme();
    const all = this.species();
    const sp = this.currentSpecies();
    this.tab ??= props()?.tab ?? "moves";
    this.petMove ??= props()?.move;
    this.petDir ??= props()?.direction;
    if (!sp) return v_flex().size_full().p(20).bg(t.popover).text_color(t.foreground).child(text("The companion library is still being built.", 12, t.dim));
    const moves = sp.animations ?? [];
    const faces = sp.portraits ?? [];
    const move = moves.find(m => m.name === this.petMove) ?? moves[0];
    const face = faces.find(f => f.name === this.petFace) ?? faces.find(f => f.name === shared(FACE)) ?? faces.find(f => f.name === "Normal") ?? faces[0];
    const dirs = move && move.directions > 1 ? DIRECTIONS.slice(0, Math.min(8, move.directions)) : [];
    const dir = dirs.includes(this.petDir) ? this.petDir : dirs[0];
    const isMoves = this.tab === "moves";
    let preview = null;
    if (isMoves && move) {
      const index = Math.max(0, dirs.indexOf(dir));
      const file = move.pathPattern ? move.pathPattern.replace("{direction}", index) : move.file;
      const size = move.directionSizes?.[index] ?? move;
      const d = fit(size.width, size.height, 230);
      preview = image(file).w(d.w).h(d.h);
    } else if (face) preview = image(face.file).w(160).h(160);
    const items = isMoves ? moves : faces;
    const chosen = isMoves ? move?.name : face?.name;
    const pick = name => (_e, cx) => { if (isMoves) { this.petMove = name; this.petDir = null; } else this.petFace = name; cx.notify(); };
    const chooseSpecies = x => (_e, cx) => { setShared(PET, x.id); this.petMove = null; this.petFace = null; this.petDir = null; cx.notify(); };
    const portraitOf = x => (x.portraits ?? []).find(f => f.name === "Normal") ?? (x.portraits ?? [])[0];
    const avatar = (x, size) => { const pf = portraitOf(x); return div().size(size).flex_none().rounded(size / 2).overflow_hidden().bg(t.input).child(pf ? image(pf.file).w(size).h(size) : div().size(size)); };
    const cards = all.map(x => {
      const on = x.id === sp.id;
      return v_flex().id(`pet-${x.id}`).w(80).flex_none().items_center().gap(5).py(8).rounded(12).cursor_pointer()
        .bg(on ? t.selected : t.surface).border_1().border_color(on ? t.accent : t.border)
        .hover(s => s.bg(on ? t.selected : t.raised)).on_click(chooseSpecies(x))
        .child(avatar(x, 44))
        .child(text(x.name, 11.5, on ? t.foreground : t.muted).font_semibold().truncate());
    });
    const usingFace = face && shared(FACE) === face.name;
    const usingMove = move && shared(CLICK) === move.name;
    const seg = (id, title, on, fn) => div().id(id).px(16).py(6).rounded(7).cursor_pointer().text_size(12).font_semibold()
      .bg(on ? t.selected : "#00000000").text_color(on ? t.foreground : t.dim).hover(s => s.text_color(t.foreground)).on_click(fn).child(title);
    const tabs = h_flex().gap(2).p(3).rounded(10).bg(t.surface).border_1().border_color(t.border).self_start().flex_none()
      .child(seg("pet-tab-moves", "Moves", this.tab === "moves", (_e, cx) => { this.tab = "moves"; cx.notify(); }))
      .child(seg("pet-tab-faces", "Expressions", this.tab === "faces", (_e, cx) => { this.tab = "faces"; cx.notify(); }))
      .child(seg("pet-tab-more", `Browse all ${this.dex?.length || 964}`, this.tab === "more", (_e, cx) => { this.tab = "more"; cx.notify(); }));
    const big = scaleNow() >= 1;
    const sizeToggle = h_flex().gap(2).p(3).rounded(10).bg(t.surface).border_1().border_color(t.border)
      .child(seg("pet-size-small", "Small", !big, (_e, cx) => { setShared(SIZE, "small"); cx.notify(); }))
      .child(seg("pet-size-large", "Large", big, (_e, cx) => { setShared(SIZE, "large"); cx.notify(); }));
    const listRow = x => h_flex().id(`pet-item-${x.name}`).items_center().gap(8).px(10).py(7).rounded(8).cursor_pointer().text_size(12)
      .bg(x.name === chosen ? t.selected : "#00000000").text_color(x.name === chosen ? t.foreground : t.muted)
      .hover(s => s.bg(x.name === chosen ? t.selected : t.raised)).on_click(pick(x.name))
      .child(div().size(6).rounded(3).bg(x.name === chosen ? t.accent : "#00000000")).child(nice(x.name));
    const stage = v_flex().flex_1().min_w(0).min_h(0).gap(12).p(14).rounded(12).bg("#060b08").border_1().border_color(t.border)
      .child(h_flex().items_center().child(text(`${sp.name} · ${nice(chosen ?? "")}`, 12, t.muted).flex_1())
        .child(text(isMoves ? "Animation preview" : "Portrait", 10.5, t.dim)))
      .child(div().flex_1().min_h(0).flex().items_center().justify_center().child(preview ?? text("Nothing to preview.", 11, t.dim)))
      .when(isMoves && dirs.length > 1, e => e.child(h_flex().flex_wrap().justify_center().gap(4)
        .children(dirs.map(d => this.button(`pet-dir-${d}`, nice(d), (_e, cx) => { this.petDir = d; cx.notify(); }, d === dir)))))
      .child(isMoves
        ? this.button("pet-use-move", usingMove ? "✓ Plays when clicked" : `Play when I click ${sp.name}`, (_e, cx) => { setShared(CLICK, usingMove ? null : move.name); cx.notify(); }, usingMove)
        : this.button("pet-use-face", usingFace ? "✓ Showing beside Grove" : "Show beside Grove", (_e, cx) => { setShared(FACE, face.name); cx.notify(); }, usingFace));
    return v_flex().size_full().p(22).gap(14).bg(t.popover).text_color(t.foreground)
      .child(h_flex().flex_none().items_center().gap(12)
        .child(v_flex().flex_1().gap(2).child(text("Choose your companion", 18).font_semibold())
          .child(text("Pick who walks along your agents card, then how they move and look.", 11.5, t.dim)))
        .child(sizeToggle)
        .child(this.button("pet-close", "Done", () => closeOverlay(props().overlay), true)))
      .child(h_flex().id("pet-cards").flex_none().gap(8).pb(4).overflow_x_scroll().children(cards))
      .child(tabs)
      .child(this.tab === "more" ? this.petSearch(cx) : h_flex().flex_1().min_h(0).gap(14)
        .child(v_flex().id("pet-list").w(190).flex_none().min_h(0).overflow_y_scrollbar().gap(2).children(items.map(listRow)))
        .child(stage));
  }

  editor(cx) {
    const t = theme();
    const p = props().project;
    const field = (key, title) => v_flex().gap(6).child(text(title, 11, t.dim))
      .child(Input.new(this.fields[key]).h(34).px(10).w_full().rounded(7).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12));
    return v_flex().size_full().p(20).gap(15).bg(t.popover).text_color(t.foreground)
      .child(text(p.id ? "Edit project" : "Add a project", 18).font_semibold())
      .child(field("name", "Project name")).child(field("path", "Folder path")).child(field("notes", "Notes / next step"))
      .child(h_flex().flex_1().items_end().justify_end().gap(8)
        .child(this.button("edit-cancel", "Cancel", () => closeOverlay(props().overlay)))
        .child(this.button("edit-save", "Save project", (_e, cx) => {
          const args = ["project", "--name", this.fields.name.value(), "--path", this.fields.path.value(), "--notes", this.fields.notes.value()];
          if (p.id) args.push("--id", p.id);
          this.action(cx, args, () => closeOverlay(props().overlay));
        }, true)));
  }

  render(cx) {
    this.data = shared(DATA) ?? this.data;
    const view = props()?.view ?? "sidebar";
    const content = view === "edit" ? this.editor(cx) : view === "menu" ? this.menuView(cx) : view === "pet-library" ? this.petLibrary(cx) : view === "project-pet" ? this.projectPetPicker(cx) : view === "split-bar" ? this.splitBar() : view === "layout-bar" ? this.layoutBar() : view === "split-picker" ? this.splitPicker(cx) : view === "dashboard" ? this.dashboard(cx) : view === "stats" ? this.statsView(cx) : view === "nickname" ? this.nicknameView() : view === "layouts" ? this.layoutsView(cx) : view === "chat-browser" ? this.chatBrowser(cx) : view === "deliverables" ? this.deliverablesView(cx) : view === "images" ? this.imagesView(cx) : this.sidebar(cx);
    return content.id(`grove-${view}`).on_size_change((size, cx) => {
      if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); }
    });
  }
}
