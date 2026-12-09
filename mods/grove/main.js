import { View, div, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { layout, theme, run, agents, terminals, spaces, focused, exec, checking, shared, setShared, props, openOverlay, closeOverlay, pickFolder, window, notify, nextCommand } from "herdr";

const PYTHON = "__GROVE_PYTHON__";
const SCRIPT = "__GROVE_SCRIPT__";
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
const STATE_MOVE = { working: "Walk", blocked: "Pain", error: "Pain", done: "Pose", idle: "Sleep" };
const DIRECTIONS = ["Down", "DownRight", "Right", "UpRight", "Up", "UpLeft", "Left", "DownLeft"];
const nice = name => String(name).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
// Integer upscale when it fits the box, integer 1/n downscale when it does not.
const fit = (w, h, box) => { const f = box / Math.max(w, h); const k = f >= 1 ? Math.min(4, Math.floor(f)) : 1 / Math.ceil(1 / f); return { w: Math.round(w * k), h: Math.round(h * k) }; };
const baseName = path => (path ?? "").replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "Project";
const text = (value, size = 12, color = null) => div().text_size(size).when(Boolean(color), e => e.text_color(color)).child(String(value));
const live = () => terminals().filter(t => t.state === "live" && (t.reported || t.program?.agent || t.status));
const label = (t, key) => t.labels?.[`herdr.${key}`] ?? null;
const chatTitle = t => agents().find(a => a.address === t.address)?.title || t.title || t.name || t.address;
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
function swapMain(node, replacement) {
  if (node.id === "main") return replacement;
  return node.children ? { ...node, children: node.children.map(c => swapMain(c, replacement)) } : node;
}
function openSplit(terminals, preset = "grid") {
  if (!terminals.length) return;
  const saved = shared(SAVED) ?? layout();
  if (!saved || typeof saved !== "object") { notify({ title: "Split view", body: `layout() gave ${typeof saved}`, level: "error" }); return; }
  setShared(SAVED, saved);
  setShared(SEL, terminals);
  setShared(PRESET, preset);
  try { run("layout.set", { layout: swapMain(saved, { ...splitTree(terminals, preset), id: "split-root" }) }); }
  catch (e) { notify({ title: "Split view", body: String(e.message ?? e), level: "error" }); }
}
// Put one more chat on the right of what is on screen (used when a chat is asked for by name).
function pullChat(address) {
  if (!address) return;
  const sel = shared(SEL) ?? [];
  if (shared(SAVED) && sel.length) { openSplit(sel.includes(address) ? sel : [...sel, address], shared(PRESET) ?? "cols"); return; }   // re-apply: the saved flag can outlive a reinstall
  const here = focused()?.terminal;
  if (here && here !== address) openSplit([here, address], "cols");
  else run("agent.focus", { terminal: address });
}
function closeSplit() {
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
const parentOf = c => label(c, "role") === "chat" ? null : (c.parent || label(c, "coordinator"));   // chats you pulled up by name are top-level   // sub-agent of a chat, or a worker of a coordinator
function groupAgents(chats) {
  const has = a => chats.some(c => String(c.address) === String(a));
  const kids = c => chats.filter(k => parentOf(k) && String(parentOf(k)) === String(c.address)).sort(byUrgency);
  const urgency = c => Math.min(ORDER[chatState(c)] ?? 5, ...kids(c).map(k => ORDER[chatState(k)] ?? 5));
  return chats.filter(c => !parentOf(c) || !has(parentOf(c))).sort((a, b) => urgency(a) - urgency(b)).flatMap(c => [c, ...kids(c)]);
}
const stateColor = s => s === "working" ? GREEN : s === "blocked" || s === "error" ? AMBER : s === "done" ? "#A1B4ED" : theme().dim;

export default class Grove extends View {
  init(_props, cx) {
    this.data = shared(DATA) ?? { accounts: [], projects: [], reservePercent: 20 };
    this.width = props()?.view === "dashboard" ? 900 : 320;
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
    this.handle = cx.focus_handle();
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
    if ((props()?.view ?? "sidebar") === "sidebar") this.commands(cx);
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
        } else if (name === "tracker") run("tab.new", { name: "Project tracker", mod: "grove", props: { view: "dashboard" } });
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
    return h_flex().id(id).h(29).px(10).items_center().justify_center().rounded(7).text_size(11.5)
      .bg(primary ? "#244F3C" : t.raised).border_1().border_color(primary ? "#3C7A59" : t.border)
      .text_color(primary ? "#BCEBD2" : t.foreground).cursor_pointer()
      .transition("opacity", EASE)
      .hover(s => s.opacity(0.85)).active(s => s.opacity(0.62))
      .on_click(fn).child(title);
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

  openTracker() {
    const open = spaces().flatMap(sp => sp.tabs).find(t => t.name === "Project tracker");
    if (open) run("tab.select", { id: open.id });
    else run("tab.new", { name: "Project tracker", mod: "grove", props: { view: "dashboard" } });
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
    const resets = w.resetsAt ? new Date(w.resetsAt * 1000) : null;
    const resetLabel = resets ? resets.toLocaleString(undefined, { weekday: w.minutes === 10080 ? "short" : undefined, hour: "numeric", minute: "2-digit" }) : "unknown";
    return v_flex().gap(4).mt(7)
      .child(h_flex().justify_between().items_center()
        .child(text(name, 10.5, t.muted).tooltip(`Resets ${resetLabel}`))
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
    const apply = (list, id) => list.length ? openSplit(list, id) : closeSplit();
    const toggle = a => () => apply(sel.includes(a) ? sel.filter(x => x !== a) : [...sel, a], preset);
    const chips = chats.map(chat => {
      const picked = sel.includes(chat.address);
      const color = ACCOUNT_COLOR[label(chat, "account")] ?? GREEN;
      return h_flex().id(`strip-${chat.address}`).flex_none().h(26).px(9).gap(6).items_center().rounded(13).cursor_pointer()
        .border_1().border_color(["blocked", "error"].includes(chatState(chat)) ? AMBER : picked ? color : t.border).bg(picked ? t.selected : t.surface)
        .hover(s => s.bg(t.raised)).on_click(toggle(chat.address))
        .child(div().size(7).rounded(4).bg(stateColor(chatState(chat))))
        .when(["blocked", "error"].includes(chatState(chat)), e => e.child(text("needs you", 10, AMBER).font_semibold().flex_none()))
        .child(text(chatTitle(chat), 11, picked ? t.foreground : t.muted).max_w(170).truncate());
    });
    const presets = [["single", "Single"], ["rows", "Stack"], ["cols", "Side"], ["grid", "Grid"], ["main-left", "Main L"], ["main-top", "Main T"], ["center", "Center"]];
    return h_flex().size_full().px(10).gap(8).items_center().bg(t.chrome).text_color(t.foreground)
      .child(h_flex().flex_none().gap(4).children(presets.map(([id, title]) => {
        const active = id === "single" ? !on : on && preset === id;
        return div().id(`strip-preset-${id}`).h(26).px(9).flex().items_center().rounded(7).cursor_pointer().text_size(11)
          .bg(active ? "#244F3C" : t.surface).border_1().border_color(active ? t.accent : t.border)
          .text_color(active ? t.foreground : t.muted).hover(s => s.bg(t.raised))
          .on_click(() => id === "single" ? closeSplit() : apply(sel.length ? sel : chats.map(c => c.address), id)).child(title);
      })))
      .child(div().w(1).h(18).bg(t.border).flex_none())
      .when(this.needy().length > 0, e => e.child(div().id("strip-needs").flex_none().h(26).px(10).flex().items_center().rounded(13).cursor_pointer()
        .bg("#3A2E14").border_1().border_color(AMBER).text_size(11).text_color(AMBER).font_semibold()
        .hover(s => s.opacity(0.85)).on_click(() => this.focusNeedy()).child(`⚑ ${this.needy().length} need${this.needy().length === 1 ? "s" : ""} you`)))
      .child(h_flex().id("strip-chats").flex_1().min_w(0).gap(6).items_center().overflow_x_scroll().children(chips))
      .child(div().id("strip-more").flex_none().text_size(11).text_color(t.dim).cursor_pointer().on_click(() => this.openPicker()).child("Order…"));
  }

  splitBar() {
    const t = theme();
    const p = props();
    return h_flex().size_full().px(8).gap(6).items_center().bg(t.chrome).text_color(t.foreground)
      .child(text(`Split view · ${p.terminals.length}`, 11.5, t.dim).font_semibold().px(4))
      .children(PRESETS.map(([id, title]) => this.button(`split-${id}`, title, () => openSplit(p.terminals, id), id === p.preset)))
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
          openSplit(sel, preset);
        }, true)));
  }

  petMenu(preview = {}) {
    openOverlay({ mod: "grove", kind: "dialog", width: 640, height: 580, props: { view: "pet-library", ...preview } });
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
    const count = st => chats.filter(x => chatState(x) === st).length;
    const needs = count("blocked") + count("error");
    const head = [needs ? `${needs} need${needs === 1 ? "s" : ""} you` : "", count("working") ? `${count("working")} working` : "", count("done") ? `${count("done")} done` : "", count("idle") ? `${count("idle")} idle` : ""].filter(Boolean).join(" · ");
    return v_flex().flex_none().relative().child(this.patrol()).when(chats.length > 0, e => e.child(v_flex().rounded(12).bg(t.surface).px(4).pb(6).gap(1)
      .border_1().border_color(needs ? AMBER : t.border)
      .child(this.petClicks(div().id("pet-heading").tooltip("Click to wave · right-click to switch or browse")).child(text(`◆ AGENTS · ${head}`, 9.5, needs ? AMBER : t.dim).font_semibold().px(8).py(4)))
      .children(chats.slice(0, 5).map(x => this.chatRow(x)))
      .when(chats.length > 5, e => e.child(text(`+${chats.length - 5} more · open Chats & Agents`, 10, t.dim).px(8).py(4)))));
  }

  // One Pokemon per chat (auto-assigned, click to change); its animation follows the chat's state.
  // Each agent gets its own Pokemon: saved choice first, otherwise the first species nobody else has.
  petMap() {
    const all = this.species();
    const saved = shared(CHATPETS) ?? {};
    const chats = [...live()].sort((x, y) => String(x.address).localeCompare(String(y.address), undefined, { numeric: true }));
    const out = {}, used = new Set();
    for (const c of chats) {                       // keep valid, non-duplicate choices
      const id = saved[c.address];
      if (all.some(x => x.id === id) && !used.has(id)) { out[c.address] = id; used.add(id); }
    }
    for (const c of chats) {                       // everyone else gets the first free species
      if (out[c.address]) continue;
      const free = all.find(x => !used.has(x.id)) ?? all[Object.keys(out).length % all.length];
      if (free) { out[c.address] = free.id; used.add(free.id); }
    }
    return out;
  }

  petMapHas(chat) { return live().some(c => String(c.address) === String(parentOf(chat))); }

  chatPetId(chat) { return this.petMap()[chat.address] ?? null; }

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
      .tooltip(`${sp.name} · click to switch Pokémon`)
      .on_click((_e, cx) => { setShared(CHATPETS, { ...this.petMap(), [chat.address]: next }); cx.notify(); })
      .child(image(clip.file).w(d.w).h(d.h));
  }

  chatRow(chat, assignable = false) {
    const t = theme();
    const p = this.data.projects.find(p => p.id === label(chat, "project"));
    const a = this.data.accounts.find(a => a.id === label(chat, "account"));
    const status = chatState(chat);
    const sp = this.species().find(x => x.id === this.chatPetId(chat));
    const sub = Boolean(parentOf(chat)) && this.petMapHas(chat);
    return h_flex().gap(9).items_center().py(6).px(8).rounded(7).hover(s => s.bg(t.raised))
      .when(sub, e => e.ml(14))
      .when(status === "blocked" || status === "error", e => e.bg("#3A2E14").border_1().border_color(AMBER))
      .child(this.chatPet(chat))
      .child(v_flex().flex_1().min_w(0).gap(3).id(`chat-${chat.address}`).cursor_pointer().on_click(() => this.focusChat(chat))
        .child(h_flex().gap(6).items_baseline()
          .when(Boolean(sp), e => e.child(text(sp.name, 11.5, ACCOUNT_COLOR[label(chat, "account")] ?? GREEN).font_semibold().flex_none()))
          .child(text(`${sub ? (chat.parent ? "↳ sub-agent · " : "↳ worker · ") : ""}${chatTitle(chat)}`, 11, t.muted).truncate()))
        .child(h_flex().gap(5).child(text(STATE_LABEL[status] ?? status, 10, stateColor(status)).font_semibold().flex_none())
          .child(text(`· ${a?.name ?? "Unassigned"} · ${p?.name ?? "No project"}`, 10, t.dim).truncate())))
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
        .child(this.button("open-tracker", "Open project tracker  ↗", () => this.openTracker()))
        .child(this.button("open-split", "Split view of chats  ⊞", () => this.openPicker()))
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
        .child(this.button("new-coordinator", "Start coordinator", (_e, cx) => this.menu("coordinate", {}, 340, 300, cx), true)))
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
      if (r.built) { setShared(PET, r.id); cx.notify(); return; }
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
      .child(text(this.adding ? `Downloading ${this.adding}… this takes a few seconds` : this.dex ? "Click a Pokémon to download its original Mystery Dungeon sprites" : "Loading the Pokémon list…", 10.5, t.dim))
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
      const d = fit(size.width, size.height, 200);
      preview = image(file).w(d.w).h(d.h);
    } else if (face) preview = image(face.file).w(160).h(160);
    const items = isMoves ? moves : faces;
    const chosen = isMoves ? move?.name : face?.name;
    const pick = name => (_e, cx) => { if (isMoves) { this.petMove = name; this.petDir = null; } else this.petFace = name; cx.notify(); };
    const chooseSpecies = x => (_e, cx) => { setShared(PET, x.id); this.petMove = null; this.petFace = null; this.petDir = null; cx.notify(); };
    const portraitOf = x => (x.portraits ?? []).find(f => f.name === "Normal") ?? (x.portraits ?? [])[0];
    const cards = all.map(x => {
      const on = x.id === sp.id, pf = portraitOf(x);
      return v_flex().id(`pet-${x.id}`).w(104).flex_none().items_center().gap(4).py(8).rounded(10).cursor_pointer()
        .bg(on ? t.selected : t.surface).border_2().border_color(on ? t.accent : t.border)
        .hover(s => s.bg(t.raised)).on_click(chooseSpecies(x))
        .child(pf ? image(pf.file).w(80).h(80) : div().w(80).h(80))
        .child(text(x.name, 12, on ? t.foreground : t.muted).font_semibold());
    });
    const usingFace = face && shared(FACE) === face.name;
    const usingMove = move && shared(CLICK) === move.name;
    const tab = (id, title) => div().id(`pet-tab-${id}`).px(14).py(7).cursor_pointer().text_size(12).font_semibold()
      .border_b_2().border_color(this.tab === id ? t.accent : "#00000000").text_color(this.tab === id ? t.foreground : t.dim)
      .on_click((_e, cx) => { this.tab = id; cx.notify(); }).child(title);
    return v_flex().size_full().p(18).gap(14).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(text("Choose your companion", 15).font_semibold().flex_1())
        .child(this.button("pet-size", `Size: ${scaleNow() < 1 ? "Small" : "Large"}`, (_e, cx) => { setShared(SIZE, scaleNow() < 1 ? "large" : "small"); cx.notify(); })))
      .child(h_flex().gap(10).overflow_x_scroll().children(cards))
      .child(h_flex().gap(4).child(tab("moves", "Moves")).child(tab("faces", "Expressions")).child(tab("more", "More Pokémon")))
      .child(this.tab === "more" ? this.petSearch(cx) : h_flex().flex_1().min_h(0).gap(12)
        .child(v_flex().id("pet-list").w(200).flex_none().min_h(0).overflow_y_scrollbar().gap(2)
          .children(items.map(x => h_flex().id(`pet-item-${x.name}`).px(10).py(7).rounded(7).cursor_pointer().text_size(12)
            .bg(x.name === chosen ? t.selected : t.popover).hover(s => s.bg(t.raised)).on_click(pick(x.name)).child(nice(x.name)))))
        .child(v_flex().flex_1().min_w(0).gap(10).items_center().justify_center().rounded(10).bg(t.surface).p(10)
          .child(div().flex_1().flex().items_center().justify_center().child(preview ?? text("Nothing to preview.", 11, t.dim)))
          .when(isMoves && dirs.length > 1, e => e.child(h_flex().flex_wrap().justify_center().gap(4)
            .children(dirs.map(d => this.button(`pet-dir-${d}`, nice(d), (_e, cx) => { this.petDir = d; cx.notify(); }, d === dir)))))
          .child(isMoves
            ? this.button("pet-use-move", usingMove ? "✓ Plays when clicked" : `Play when I click ${sp.name}`, (_e, cx) => { setShared(CLICK, usingMove ? null : move.name); cx.notify(); }, usingMove)
            : this.button("pet-use-face", usingFace ? "✓ Showing beside Grove" : "Show beside Grove", (_e, cx) => { setShared(FACE, face.name); cx.notify(); }, usingFace))));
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
    const content = view === "edit" ? this.editor(cx) : view === "menu" ? this.menuView(cx) : view === "pet-library" ? this.petLibrary(cx) : view === "project-pet" ? this.projectPetPicker(cx) : view === "split-bar" ? this.splitBar() : view === "layout-bar" ? this.layoutBar() : view === "split-picker" ? this.splitPicker(cx) : view === "dashboard" ? this.dashboard(cx) : this.sidebar(cx);
    return content.id(`grove-${view}`).on_size_change((size, cx) => {
      if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); }
    });
  }
}
