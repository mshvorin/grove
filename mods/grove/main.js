import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle, Scrollbar, TextView, Textarea, TextareaState } from "gpui-base";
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
let colorAccounts = [];
const ACCOUNT_COLOR = new Proxy({}, { get: (_t, id) => {
  const all = colorAccounts;
  const a = all.find(x => x.id === id);
  if (!a) return undefined;
  const palette = a.provider === "claude" ? CLAUDE_COLORS : CODEX_COLORS;
  return palette[all.filter(x => x.provider === a.provider).findIndex(x => x.id === id) % palette.length];
} });
const AMBER = "#E5B870";
const RED = "#EC8D90";
const DATA = "grove.snapshot";
const IMAGE_QUEUE = "grove.imageQueue";
const PET = "grove.pet.species";
const CHAT_PORTRAIT = "grove.chat.userPortrait";
const ROLE_SPRITES = "grove.roleSprites";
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
// Same rule as holds() in router.py: the role id on a terminal decides between roles of one kind.
const holds = (r, c) => { const id = label(c, "role-id"); return id ? id === r.id : r.kind !== "chat" || Boolean(r.session || r.prefer); };
const roleHolders = (roles, chats) => {
  const out = {}, taken = new Set();
  for (const r of roles ?? []) {
    const fits = chats.filter(c => !temporaryHelper(c) && !taken.has(c.address) && label(c, "project") === r.project && (label(c, "role") ?? "chat") === r.kind && holds(r, c));
    const c = r.session ? (fits.find(c => c.address === r.prefer && label(c, "session") === r.session)
                          ?? fits.find(c => label(c, "session") === r.session))
      : r.prefer ? fits.find(c => c.address === r.prefer) : fits[0];
    if (c) { out[c.address] = r; taken.add(c.address); }
  }
  return out;
};
const rolePet = r => shared(ROLE_SPRITES)?.[r.id] ?? r.pokemon ?? shared(PET) ?? "treecko";
const agentTitle = (chat, role) => role ? `${nice(role.pokemon).replace(/^./, c => c.toUpperCase())} - ${role.title}` : chatTitle(chat);
const temporaryHelper = c => label(c, "role") === "worker" && Boolean(label(c, "coordinator"));
const chatState = t => typeof t.status === "string" ? t.status : t.status?.state ?? "idle";
const roleHash = id => [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
const ledgeState = c => !c ? "offline" : ["blocked", "approval", "waiting"].includes(chatState(c)) ? "blocked" : chatState(c);
const ledgeClip = (sp, state) => {
  const names = state === "idle" || state === "offline" ? ["Sleep", "EventSleep", "Idle"]
    : state === "error" ? ["Laying", "Sleep", "Idle"] : state === "blocked" ? ["Pose", "Rotate", "Idle"]
    : state === "done" ? ["Hop", "Pose", "Idle"] : state === "working" ? ["Walk", "Idle"] : ["Idle", "Sit"];
  return names.map(n => sp.animations.find(a => a.name === n)).find(Boolean) ?? sp.animations[0];
};
const travelFacing = (from, to) => to > from ? "Right" : to < from ? "Left" : "Down";
const ledgeDirection = (clip, facing) => clip.directions > 1 ? Math.max(0, Math.min(DIRECTIONS.indexOf(facing), clip.directions - 1)) : 0;
const ledgeDepth = state => ({ offline: 0, idle: 0, error: 1, done: 2, working: 3, blocked: 4 })[state] ?? 0;
// The library is baked at 2x; half is the original pixel size, independent of preview size controls.
const ledgeSize = clip => Math.max(clip.width, ...(clip.directionSizes ?? []).map(s => s.width)) / 2;
function ledgeRoutes(team, width) {
  const available = Math.max(0, width - 24);
  return team.map(({ role, sp }, i) => {
    const size = Math.max(...["working", "idle", "blocked", "done", "error", "offline", "posed"].map(s => ledgeSize(ledgeClip(sp, s))));
    const low = Math.min(available / 2, size / 2 + 4), high = Math.max(low, available - size / 2 - 4);
    const hash = roleHash(role.id), count = 3 + hash % 2;
    // Every route spans the ledge; distinct hashed middle points and start indices let walkers cross.
    const points = Array.from({ length: count }, (_, n) => {
      const fraction = n === 0 ? (hash % 13) / 100 : n === 1 ? 1 - ((hash >>> 5) % 13) / 100 : ((hash >>> (n * 6)) % 81 + 10) / 100;
      return low + (high - low) * fraction;
    });
    const rest = low + (high - low) * (i + .25 + (hash % 50) / 100) / Math.max(1, team.length);
    return { low, high, rest, points, startIndex: hash % count, phase: hash % 1000, width: size,
      speed: sp.id === "metagross" ? 15 : sp.id === "bulbasaur" ? 27 : 18 + hash % 10 };
  });
}
// Split view: a window overlay whose layout tree holds the chosen live terminals in many arrangements.
const PRESETS = [["cols", "Columns"], ["rows", "Rows"], ["grid", "Grid"], ["grid3", "Grid 3-wide"], ["grid2", "Grid 2-wide"], ["main-left", "Main left"], ["main-top", "Main top"], ["center", "Main center"]];
function splitTree(a, preset) {
  const b = (x, w) => ({ type: "column", ...(w ? { size: { weight: w } } : {}), children: [
    { type: "block", size: { px: 28 }, content: { mod: "grove", props: { view: "terminal-header", terminal: x } } },
    { type: "block", content: { terminal: x } }
  ] });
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
function reconcileHandoffs(roles) {
  const chats = live(), replacements = {}, oldKeys = {};
  for (const r of roles ?? []) {
    const old = r.previous?.terminal, next = r.prefer;
    if (old && next && old !== next && chats.some(c => c.address === next)) {
      replacements[old] = next;
      oldKeys[old] = r.previous?.session;   // stable identity survives even when the old terminal is already gone
    }
  }
  if (!Object.keys(replacements).length) return;
  const sel = shared(SEL) ?? [], want = [...new Set(sel.map(a => replacements[a] ?? a))];
  const keys = {};
  for (const [old, next] of Object.entries(replacements)) {
    const a = chats.find(c => c.address === old), b = chats.find(c => c.address === next);
    const from = a ? pinKey(a) : oldKeys[old];
    if (b && from && from !== pinKey(b)) keys[from] = pinKey(b);
  }
  const replaceKeys = list => [...new Set(list.map(k => keys[k] ?? k))];
  const replaceTree = (node, seen = new Set()) => {
    const terminal = node.children?.find(c => c.content?.terminal)?.content.terminal;
    if (terminal) {
      const next = replacements[terminal] ?? terminal;
      if (seen.has(next)) return null;
      seen.add(next);
    }
    const content = node.content;
    return { ...node, ...(content ? { content: { ...content,
      ...(content.terminal ? { terminal: replacements[content.terminal] ?? content.terminal } : {}),
      ...(content.props?.terminal ? { props: { ...content.props, terminal: replacements[content.props.terminal] ?? content.props.terminal } } : {}) } } : {}),
      ...(node.children ? { children: node.children.map(c => replaceTree(c, seen)).filter(Boolean) } : {}) };
  };
  // Never return early on an unchanged selection: the live tree, saved layout and pins can still hold the old refs.
  // Each store is rewritten only when it really changes, and a failed layout write leaves every other store alone.
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const cur = layout(), next = cur && flattenSplitLayout(replaceTree(cur));
  if (next && !same(cur, next)) {
    try { run("layout.set", { layout: next }); }
    catch (e) { notify({ title: "Hand-off", body: "Pane move failed, nothing else changed: " + String(e.message ?? e), level: "error" }); return; }
  }
  if (!same(sel, want)) setShared(SEL, want);
  const saved = shared(SAVED);
  if (saved) { const s2 = replaceTree(saved); if (!same(saved, s2)) setShared(SAVED, s2); }
  const pins = pinnedKeys(), p2 = replaceKeys(pins);
  if (!same(pins, p2)) setShared(PIN, p2);
  const pin = shared(LPIN);
  if (pin) { const c2 = replaceKeys(pin.chats); if (!same(pin.chats, c2)) setShared(LPIN, { ...pin, chats: c2 }); }
}
function swapMain(node, replacement) {
  if (node.id === "main") return replacement;
  return node.children ? { ...node, children: node.children.map(c => swapMain(c, replacement)) } : node;
}
function flattenSplitLayout(node) {
  const children = node.children?.map(flattenSplitLayout);
  // The work-body row only adds fixed margins around the sheet row. One row suffices.
  if (node.id === "work-body" && node.type === "row") {
    const sheet = children?.find(c => c.id === "sheet");
    if (sheet?.type === "row" && JSON.stringify(sheet).includes('"split-root"') &&
        children.every(c => c === sheet || (c.type === "row" && !c.children?.length && c.size?.px !== undefined))) {
      return { ...sheet, children: children.flatMap(c => c === sheet ? c.children :
        [{ ...c, min: c.size.px, max: c.size.px }]) };
    }
  }
  return children ? { ...node, children } : node;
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
  try { run("layout.set", { layout: flattenSplitLayout(swapMain(saved, { ...splitTree(terminals, preset), id: "split-root" })) }); }
  catch (e) { notify({ title: "Split view", body: String(e.message ?? e), level: "error" }); }
}
// Put one more chat on the right of what is on screen (used when a chat is asked for by name).
function pullChat(address) {
  if (!address) return;
  const available = new Set(live().map(c => c.address));
  const sel = (shared(SEL) ?? []).filter(a => available.has(a));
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
function conversationExpression(message) {
  const prose = message.replace(/```[\s\S]*?```/g, "");
  if (/\b(sad|sorry|disappointed)\b/i.test(prose)) return "Sad";
  if (/\b(blocked|failed|stuck|unavailable)\b/i.test(prose)) return "Worried";
  if (/\b(fixed|installed|verified|passed|done|completed)\b/i.test(prose)) return "Happy";
  if (/\b(found|traced|learned|diagram|explains?)\b/i.test(prose)) return "Inspired";
  if (/\b(check|review|working|build|try|investigate)\b/i.test(prose)) return "Determined";
  return "Normal";
}

// Line diff for the Statistics "File Diff" tab. Returns {ops:[[" "|"-"|"+", line]], added, removed, changed} or {error}.
// ponytail: plain LCS table (trimmed common ends first), capped; Myers if bigger inputs ever matter.
const DIFF_MAX_LINES = 5000, DIFF_MAX_CELLS = 6e6;
function diffLines(a, b) {
  const A = a.split(/\r?\n/), B = b.split(/\r?\n/);
  if (A.length > DIFF_MAX_LINES || B.length > DIFF_MAX_LINES) return { error: `Too large: each file is limited to ${DIFF_MAX_LINES} lines.` };
  let lo = 0; while (lo < A.length && lo < B.length && A[lo] === B[lo]) lo++;
  let ea = A.length, eb = B.length; while (ea > lo && eb > lo && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const n = ea - lo, m = eb - lo;
  if (n * m > DIFF_MAX_CELLS) return { error: "Too many differing lines to compare here (limit about 2,400 changed lines per file)." };
  const w = m + 1, L = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i * w + j] = A[lo + i] === B[lo + j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  const ops = A.slice(0, lo).map(s => [" ", s]);
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[lo + i] === B[lo + j]) { ops.push([" ", A[lo + i]]); i++; j++; }
    else if (i < n && (j >= m || L[(i + 1) * w + j] >= L[i * w + j + 1])) ops.push(["-", A[lo + i++]]);
    else ops.push(["+", B[lo + j++]]);
  }
  for (let k = ea; k < A.length; k++) ops.push([" ", A[k]]);
  // A run of removals followed by additions counts as changed lines: min(del, add) of each block.
  let added = 0, removed = 0, changed = 0;
  for (let k = 0; k < ops.length;) {
    if (ops[k][0] === " ") { k++; continue; }
    let d = 0, p = 0; while (k < ops.length && ops[k][0] !== " ") { if (ops[k][0] === "-") d++; else p++; k++; }
    const c = Math.min(d, p); changed += c; removed += d - c; added += p - c;
  }
  return { ops, added, removed, changed };
}

export default class Grove extends View {
  init(_props, cx) {
    this.data = shared(DATA) ?? { accounts: [], projects: [], reservePercent: 20 };
    this.width = ["dashboard", "stats"].includes(props()?.view) ? 900 : 320;
    if (props()?.view === "terminal-header") return;
    this.refreshing = false;
    this.snapshotBusy = false;
    this.done = false;
    this.entered = false;
    this.error = "";
    if (props()?.view === "pet-library" || props()?.view === "project-pet") {
      this.search = InputState.new({ placeholder: "Search by name or number" });
      this.search.on("change", (_e, cx) => cx.notify());
    }
    const view0 = props()?.view;
    if ((view0 ?? "sidebar") === "sidebar") this.agentsScroll = ScrollHandle.new();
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
    if (view0 === "conversation") {
      this.conversationTarget = props()?.target ?? "coordinator";
      this.showExample = Boolean(props()?.example);
      this.showChatPortraits = Boolean(props()?.portraits);
      this.composer = TextareaState.new({ placeholder: "Write a message…", rows: 3,
        value: shared(`grove.draft.${this.conversationTarget}`) ?? "" });
      this.composer.on("change", (_event, cx) => {
        setShared(`grove.draft.${this.conversationTarget}`, this.composer.value());
        cx.notify();
      });
      this.composer.on("submit", (event, cx) => {
        if (event.secondary && !event.shift) this.sendConversation(cx);
      });
      this.composer.on("paste_other", (_event, cx) => this.attachConversationImage(["paste"], cx));
      this.chatScroll = ScrollHandle.new();
      if (!checking()) {
        this.readConversation(cx);
        cx.timer.every(3000, cx => this.readConversation(cx));
      }
      return;
    }
    if (view0 === "deliverables") {
      exec(DRAG_HELPER, ["--serve", DRAG_ARM], { timeout: 4 * 3600000 }).catch(() => {});   // exits at once if already running
      this.armWrite = readTextFile(DRAG_ARM).then(t => { this.armText = t; }).catch(() => { this.armText = null; });
      this.delivSearch = InputState.new({ placeholder: "Search this view" });
      this.delivSearch.on("change", (_e, cx) => cx.notify());
    }
    if (view0 === "stats") {
      this.diff = { mode: "unified", a: null, b: null, name: ["", ""], err: "" };
      this.diffPath = [InputState.new({ placeholder: "Path to the first file" }), InputState.new({ placeholder: "Path to the second file" })];
      this.diffPath.forEach(x => x.on("change", (_e, cx) => cx.notify()));
      this.diffScroll = ScrollHandle.new();
    }
    if (view0 === "images") {
      this.imgNote = InputState.new({ placeholder: "Add a message (optional)" });
      this.imgQueueScroll = ScrollHandle.new();
      this.imgNote.on("change", (_e, cx) => cx.notify());
      if (!checking()) {
        this.imageQueueDo("list", cx);
        cx.timer.every(800, cx => {
          const queue = shared(IMAGE_QUEUE);
          if (JSON.stringify(queue) !== JSON.stringify(this.imgQueueSeen)) {
            this.imgQueueSeen = queue;
            cx.notify();
          }
        });
      }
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
      const key = [shared(PET), shared(FACE), shared(CLICK), shared(SIZE), shared(PRESET), JSON.stringify(shared(CHATPETS)), JSON.stringify(shared(ROLE_SPRITES)), JSON.stringify(shared(SEL)), shared(SAVED) ? 1 : 0].join("|");
      if (key !== this.petKey) { this.petKey = key; cx.notify(); }
      if ((props()?.view ?? "sidebar") === "sidebar") {
        this.syncEnsemble(cx);
        this.watchUsage(); this.trackRecent(); this.pollDeliveries();
      }
    });
    if (["split-bar", "split-picker", "layout-bar"].includes(props()?.view)) {
      const available = new Set(live().map(c => c.address));
      this.sel = [...new Set(shared(SEL) ?? [])].filter(a => available.has(a));
      this.preset = shared(PRESET) ?? "grid";
      return;
    }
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
      this.imageQueueDo("drain", cx);
      cx.timer.every(4000, cx => this.imageQueueDo("drain", cx));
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
        else if (name?.startsWith("split-preset:") && PRESETS.some(([id]) => id === name.slice(13))) openSplit(shared(SEL) ?? [], name.slice(13), true);
        else if (name === "reconcile-handoffs") reconcileHandoffs(this.data?.roles);
        else if (name === "split-exit") closeSplit();
        else if (/^split-all/.test(name)) openSplit(live().map(x => x.address), name.split(":")[1] ?? "grid");
        else if (name === "split-auto") openSplit(live().filter(x => chatState(x) === "working").map(x => x.address), "grid");
        else if (name === "pet-random-portrait") this.randomizeCompanions([], cx);
        else if (/^pet-face-/.test(name ?? "")) setShared(FACE, name.slice(9));
        else if (name === "pet-menu") this.petMenu();
        else if (name === "needs-me") this.focusNeedy();
        else if (name === "pet-size-large" || name === "pet-size-small") setShared(SIZE, name.slice(9));
        else if (name === "pet-more") this.petMenu({ tab: "more" });
        else if (name === "pet-expressions") this.petMenu({ tab: "faces" });
        else if (name === "pet-right") this.petMenu({ move: "Walk", direction: "Right" });
        else if (/^pet-/.test(name ?? "")) {
          const pose = name.slice(4);
          if (this.species().some(x => x.id === pose)) setShared(PET, pose);
        } else if (name === "stats") this.openStats();
        else if (name === "chats") this.openChats();
        else if (name === "deliverables") this.openDeliverables();
        else if (name === "images") this.openImages();
        else if (name === "conversation") this.openConversation();
        else if (name === "conversation-example") this.openConversation(undefined, true);
        else if (name === "conversation-portrait") this.openConversation(undefined, false, true);
        else if (name.startsWith("stats:")) openOverlay({ mod: "grove", kind: "dialog", width: 1180, height: 840, props: { view: "stats", tab: name.slice(6) } });
        else if (name.startsWith("deliv-open:")) openOverlay({ mod: "grove", kind: "dialog", width: 1480, height: 820, props: { view: "deliverables", open: name.slice(11) } });
        else if (/^pin:/.test(name)) { const c = live().find(x => x.address === name.slice(4)); if (c) { setPin(c, true); cx.notify(); } }
        else if (name === "free") freePanes(shared(SEL) ?? [], shared(PRESET) ?? "cols");
        else if (name === "agents-all") { this.agentsAll = !this.agentsAll; cx.notify(); }
        else if (name === "agents-top" || name === "agents-bottom") {
          this.agentsScroll.scroll_to_item(name === "agents-top" ? 0 : Math.max(0, live().length - 1)); cx.notify();
        }
        else if (name === "agents-up" || name === "agents-down") this.scrollAgents(name === "agents-up" ? -1 : 1, cx);
        else if (name === "worktree") { const p = this.data.projects.find(p => /dashboard/i.test(p.name)) ?? this.data.projects[0]; openOverlay({ mod: "worktree", kind: "dialog", width: 520, height: 400, props: { folder: p.path } }); }
        else if (name === "layouts") this.openLayouts();
        else if (name === "share-team") this.shareTeam();
        else if (name === "import-team") this.importTeam(cx);
        else if (/^nick:/.test(name)) { const [, a, ...n] = name.split(":"); setShared(NICK, { ...(shared(NICK) ?? {}), [a]: n.join(":") }); cx.notify(); }
        else if (/^save-layout:/.test(name)) { const sel = shared(SEL) ?? [], chats = live(); setShared(LAYOUTS, [...(shared(LAYOUTS) ?? []).filter(l => l.name !== name.slice(12)), { name: name.slice(12), preset: shared(PRESET) ?? "grid", chats: sel.map(a => ({ address: a, title: chatTitle(chats.find(c => c.address === a) ?? { address: a }) })) }]); }
        else if (name === "tracker") this.openTracker();
        cx.notify();
      }
    });
  }

  // Sharing: roles and their Pokemon only. share.py leaves out logins, chats, projects and paths.
  shareTeam() {
    exec(PYTHON, [SCRIPT, "team", "export"], { timeout: 20000 }).then(r => {
      if (r.code !== 0) throw new Error(JSON.parse(r.stderr).error);
      const out = JSON.parse(r.stdout);
      notify({ title: "Team saved", body: out.check.length ? `Look at ${out.check.join(", ")} before you send it: an email, link or folder may be in there.` : `${out.roles} roles in ${baseName(out.file)}. Read it before you send it.` });
      exec("explorer.exe", [`/select,${out.file}`]).catch(() => {});
      return exec("notepad.exe", [out.file], { timeout: 3600000 });
    }).catch(e => notify({ title: "Share team", body: String(e.message ?? e), level: "error" }));
  }

  importTeam(cx) {
    cx.spawn(async cx => {
      try {
        const files = await pickFiles({ prompt: "Choose a Grove team file" });
        if (!files?.length) return;
        const r = await exec(PYTHON, [SCRIPT, "team", "import", files[0]], { timeout: 90000 });
        if (r.code !== 0) throw new Error(JSON.parse(r.stderr).error);
        const out = JSON.parse(r.stdout);
        notify({ title: "Team added", body: out.added.length ? `Added ${out.added.join(", ")}.` : "You already have every role in that file." });
        this.reload(cx, "snapshot");
      } catch (e) { notify({ title: "Import team", body: String(e.message ?? e), level: "error" }); }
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

  // Grove Chat: replace the terminal that holds this role with another login. The router checks idle/empty prompt/quota;
  // Grove's reconcile then moves the replacement into the old pane and split slot.
  async switchProvider(chat, account, cx) {
    if (this.switching) { notify({ title: "Switch login", body: "A switch is already running. Wait for its result." }); return; }
    this.switching = true; cx?.notify();
    notify({ title: "Switch login", body: `Switching to ${account}…` });
    try {
      const r = await this.api(["switch-provider", chat.address, account]);
      notify({ title: "Switch login", body: r.message });
      await this.reloadNow();
      reconcileHandoffs(this.data.roles);
      if (this.conversationTarget === chat.address && r.terminal && r.terminal !== chat.address) {
        const draft = this.composer.value();
        this.conversationTarget = r.terminal;
        setShared(`grove.draft.${r.terminal}`, draft);
        this.conversation = null;
        this.readConversation(cx);
      }
    }
    catch (e) { try { notify({ title: "Switch login", body: String(e.message ?? e), level: "error" }); } catch {} }
    finally { this.switching = false; cx?.notify(); }   // never leave the buttons dead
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
        if ((props()?.view ?? "sidebar") === "sidebar") reconcileHandoffs(this.data.roles);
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

  openConversation(target, example = false, portraits = false) {
    openOverlay({ mod: "grove", kind: "dialog", width: 1040, height: 860,
      props: { view: "conversation", target: target ?? "coordinator", example, portraits } });
  }

  readConversation(cx) {
    if (this.readingConversation) return;
    const target = this.conversationTarget;
    this.readingConversation = true;
    cx.spawn(async cx => {
      try {
        const next = await this.api(["chat-transcript", target]);
        if (target !== this.conversationTarget) return;
        const firstLoad = !this.conversation;
        const changed = JSON.stringify(next.messages) !== JSON.stringify(this.conversation?.messages);
        const atBottom = this.chatScroll.offset().y + this.chatScroll.viewport_size().height >=
          this.chatScroll.content_size().height - 40;
        this.conversation = next;
        if (!this.showExample && (firstLoad || (changed && atBottom))) this.scrollConversationToBottom();
        this.conversationError = "";
      } catch (error) { if (target === this.conversationTarget) this.conversationError = error.message; }
      finally {
        this.readingConversation = false;
        if (target !== this.conversationTarget) this.readConversation(cx);
        cx.notify();
      }
    });
  }

  scrollConversationToBottom() {
    // The plain ScrollHandle can reveal a direct child. Use a sentinel after the transcript.
    this.chatScroll.scroll_to_item(1);
  }

  conversationComposerHeight() {
    // The retained textarea's auto-grow counts hard lines in this Herdr build.
    // Budget for soft-wrapped text too, using conservative average glyph width.
    const columns = Math.max(24, Math.floor(((this.composerWidth || 620) - 28) / 9));
    const rows = this.composer.value().split(/\r?\n/)
      .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / columns)), 0);
    const visibleRows = this.expandComposer ? 12 : Math.max(4, Math.min(8, rows + 1));
    return visibleRows * 24 + 18;
  }

  attachConversationImage(args, cx) {
    if (this.chatBusy) return;
    this.chatBusy = true;
    cx.spawn(async cx => {
      try {
        const result = await this.api(["inbox", ...args]);
        this.chatAttachment = result.items.find(item => result.added.includes(item.path));
        this.chatFeedback = "";
      } catch (error) { this.chatFeedback = error.message; }
      finally { this.chatBusy = false; cx.notify(); }
    });
  }

  sendConversation(cx) {
    const message = this.composer.value().trim();
    const target = this.conversation?.address;
    const attachment = this.chatAttachment?.path;
    if (this.chatBusy || this.showExample || !target || (!message && !attachment)) return;
    const signature = JSON.stringify([target, message, attachment]);
    if (this.chatRequest?.signature !== signature) {
      this.chatRequest = { signature, id: `${Date.now()}-${Math.random().toString(36).slice(2)}` };
    }
    const args = ["queue-chat"];
    if (attachment) args.push("--image", attachment);
    args.push("--", target, message, this.chatRequest.id);
    this.chatBusy = true;
    cx.spawn(async cx => {
      try {
        const item = await this.api(args);
        const queue = shared(IMAGE_QUEUE) ?? [];
        if (!queue.some(entry => entry.id === item.id)) setShared(IMAGE_QUEUE, [...queue, item]);
        if (this.composer.value().trim() === message) {
          this.composer.set_value("");
          setShared(`grove.draft.${this.conversationTarget}`, "");
        }
        this.chatAttachment = null;
        this.chatRequest = null;
        this.chatFeedback = "Queued";
        this.imageQueueDo("drain", cx, undefined, target);
      } catch (error) { this.chatFeedback = error.message; }
      finally { this.chatBusy = false; cx.notify(); }
    });
  }

  wakeConversation(role, cx) {
    const waking = this.wakingAgents ??= new Set();
    if (waking.has(role.id)) return;
    waking.add(role.id);
    this.chatFeedback = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        await this.api(["wake", role.id]);
        this.chatFeedback = `${nice(role.pokemon)} is awake`;
      } catch (error) { this.chatFeedback = error.message; }
      finally { waking.delete(role.id); cx.notify(); }
    });
  }

  conversationBody(markdown, key) {
    const t = theme();
    return markdown.split(/(```mermaid\s*\n[\s\S]*?\n```)/g).filter(Boolean).map((part, index) => {
      if (part.startsWith("```mermaid")) {
        const lines = part.split("\n");
        const edges = lines.slice(2, -1).map(line => line.trim()).filter(Boolean);
        // Render common flowchart edges as native cards. Preserve Markdown for other Mermaid syntax.
        const parsed = edges.map(line => line.match(/^([\w]+)(?:\[([^\]]+)\])?\s*-->\s*([\w]+)(?:\[([^\]]+)\])?$/));
        if (/^(flowchart|graph) (LR|RL|TB|TD|BT)\s*$/.test(lines[1]) && parsed.length && parsed.every(Boolean)) {
          const names = {};
          for (const [, left, leftName, right, rightName] of parsed) {
            if (leftName) names[left] = leftName;
            if (rightName) names[right] = rightName;
          }
          const node = id => div().px(12).py(9).rounded(7).border_1().border_color("#526F9A")
            .bg("#20375F").child(text(names[id] ?? id, 12).font_semibold());
          const panel = v_flex().gap(8).p(14).rounded(10).border_1().border_color("#526F9A").bg("#0F1E35");
          if (/^(flowchart|graph) LR\s*$/.test(lines[1]) && parsed.every((edge, i) => !i || parsed[i - 1][3] === edge[1])) {
            return panel.child(h_flex().gap(8).items_center().flex_wrap().child(node(parsed[0][1]))
              .children(parsed.flatMap(([, , , right]) => [text("→", 15, GREEN), node(right)])));
          }
          return panel.children(parsed.map(([, left, , right]) =>
            h_flex().gap(8).items_center().flex_wrap().child(node(left)).child(text("→", 14, GREEN)).child(node(right))));
        }
      }
      return TextView.markdown(`chat-text-${key}-${index}`, part).raw_html(false).selectable(true);
    });
  }

  conversationButton(id, label, action, selected = false, icon, hint) {
    return h_flex().id(id).flex_none().h(32).px(10).gap(7).items_center().justify_center()
      .rounded(7).border_1().border_color(selected ? "#F0C879" : "#536481")
      .bg(selected ? "#F5D791" : "#1B2A42").text_color(selected ? "#33220C" : "#EBF1FC")
      .text_size(12).font_semibold().cursor_pointer()
      .hover(e => e.bg(selected ? "#FFE7AE" : "#2B4160").border_color(selected ? "#FFEAB7" : "#7696BD"))
      .active(e => e.opacity(.76)).on_click(action)
      .when(Boolean(icon), e => e.child(image(`mods/grove/ui/${icon}.None.png`).size(17).flex_none()))
      .child(label)
      .when(Boolean(hint), e => e.child(text(hint, 10, "#63471C").px(4).py(2).rounded(4).bg("#E7BF6E")));
  }

  conversationView(cx) {
    const t = theme(), chat = this.conversation ?? {};
    const chats = live();
    const roles = roleHolders(this.data.roles, chats);
    const activeRole = this.conversationTarget === "coordinator" ?
      (this.data.roles ?? []).find(role => role.id === "coordinator") : roles[this.conversationTarget];
    const library = this.species().filter(sp => sp.portraits?.length);
    const partner = library.find(entry => entry.id === activeRole?.pokemon);
    const preference = shared(CHAT_PORTRAIT) ?? {};
    const player = library.find(entry => entry.id === preference.species) ??
      library.find(entry => entry.id === "pikachu") ?? library[0];
    const portrait = (id, sp, size, expression = "Normal") => {
      const faces = sp?.portraits ?? [];
      const face = faces.find(p => p.name === expression) ?? faces.find(p => p.name === "Normal") ?? faces[0];
      return face ? div().size(size).flex_none().rounded(5).overflow_hidden()
        .tooltip(`${sp.name} · ${nice(face.name)}`)
        .child(image(face.file).id(`chat-portrait-${id}-${face.file}`).size(size)) :
        div().size(size).flex_none().rounded(5).bg("#20375F");
    };
    const pickPortrait = (species, expression, cx) => {
      setShared(CHAT_PORTRAIT, { species, expression });
      cx.notify();
    };
    const mood = this.showExample ? "Inspired" : {
      working: "Determined", done: "Happy", blocked: "Worried", error: "Sad", idle: "Normal",
    }[chat.state] ?? "Normal";
    const name = this.conversationTarget === "coordinator" ? "Treecko" :
      agentTitle(chats.find(c => c.address === this.conversationTarget) ?? { address: this.conversationTarget },
        roles[this.conversationTarget]);
    const exit = () => closeOverlay(props().overlay);
    const messages = this.showExample ? [
      { role: "user", text: "How does a Grove request get to the right agent?" },
      { role: "assistant", text: "**Treecko** clarifies your request. **Metagross** routes specialist work and checks the result.\n\n```mermaid\nflowchart LR\nA[You] --> B[Treecko]\nB --> C[Metagross]\nC --> D[Specialist]\nD --> E[Verified result]\n```" },
    ] : chat.messages ?? [];
    const pending = (shared(IMAGE_QUEUE) ?? []).filter(i => i.target === chat.address &&
      (i.status === "pending" || i.status === "held"));
    const next = pending.find(i => i.status === "pending");
    const contextPercent = chat.context?.[1] ? Math.min(100, Math.round(100 * chat.context[0] / chat.context[1])) : null;
    const press = this.conversationButton.bind(this);
    return v_flex().size_full().bg("#101A2D").text_color("#F5F1EB")
      .child(h_flex().relative().overflow_hidden().flex_none().items_center().gap(13).mx(18).mt(14).p(12).rounded(15)
        .bg("#222B48").border_1().border_color("#646084").shadow_md()
        .child(div().absolute().right(0).top(0).h_full().w(260).overflow_hidden()
          .child(image("mods/grove/ui/BG/Dawn.1.png").w(260).h(178).opacity(.33)))
        .child(div().p(3).rounded(9).bg("#F0CD81").shadow_sm().child(portrait("header", partner, 72, mood))
          .tooltip(`${name} · ${mood}`))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().font_family("VT323").text_size(32).text_color("#F8D85A").child(name))
          .child(h_flex().gap(6).items_center()
            .when(Boolean(!this.showExample && chat.state), e => e.child(div().size(6).rounded(3).bg(stateColor(chat.state))))
            .child(text(this.showExample ? "Diagram preview" :
              [chat.account, chat.state && nice(chat.state)].filter(Boolean).join(" · "), 12, "#B8D5F5")))
          .when(contextPercent !== null && !this.showExample, e => e.child(h_flex().items_center().gap(7).mt(4)
            .child(h_flex().gap(2).children(Array.from({ length: 10 }, (_, i) =>
              div().w(8).h(4).rounded(1).bg(i < Math.round(contextPercent / 10) ? "#E9C879" : "#4C526D"))))
            .child(text(`${contextPercent}% context`, 10, "#B8D5F5")))))
        .when(!this.showExample, e => e.child(press("chat-agents", this.showAgents ? "Hide agents" : "Agents", (_e, cx) => {
          this.showAgents = !this.showAgents; cx.notify();
        }, Boolean(this.showAgents), "Object/Tile_Compass")))
        .child(press("chat-avatar", this.showChatPortraits ? "Done" : "Your portrait", (_e, cx) => {
          this.showChatPortraits = !this.showChatPortraits;
          cx.notify();
        }, Boolean(this.showChatPortraits), "Item/Apple_Gold"))
        .child(press("chat-example", this.showExample ? "Live conversation" : "Diagram example", (_e, cx) => {
          this.showExample = !this.showExample; cx.notify();
          if (!this.showExample) this.scrollConversationToBottom();
        }))
        .child(press("chat-terminal", "Terminal", () => {
          exit();
          if (chat.address) run("terminal.peek", { terminal: chat.address });
        }))
        .child(press("chat-close", "Close", exit)))
      .when(!this.showExample && (roles[chat.address]?.logins?.length ?? 0) > 1, e => e.child(h_flex().flex_none().flex_wrap().items_center().gap(6).px(22).pt(8)
        .child(text("Login", 11, "#B8D5F5"))
        .children(roles[chat.address].logins.map(id => {
          const here = id === chat.accountId, a = this.data.accounts.find(a => a.id === id), name = a ? a.name + (a.lastResort ? " · last resort" : "") : id;
          const queued = this.data.pendingSwitches?.[chat.address] === id && !here;
          return press(`chat-login-${id}`, queued ? `${name} (queued)` : name, (_e, cx) => { if (!here) this.switchProvider(chat, id, cx); }, here);
        }))))
      .when(Boolean(this.showAgents && !this.showExample), e => e.child(h_flex().gap(6).px(22).py(10).flex_wrap()
        .child(this.button("chat-treecko", "Treecko", () => { exit(); this.openConversation(); }, this.conversationTarget === "coordinator"))
        .children(chats.filter(c => roles[c.address] && roles[c.address].id !== "coordinator").map(c =>
          this.button(`chat-agent-${c.address}`, nice(roles[c.address].pokemon), () => { exit(); this.openConversation(c.address); }, c.address === chat.address)))
        .children((this.data.roles ?? []).filter(role => role.pokemon && role.id !== "coordinator" &&
          !Object.values(roles).some(liveRole => liveRole.id === role.id)).map(role =>
          this.button(`chat-wake-${role.id}`, this.wakingAgents?.has(role.id) ? `Waking ${nice(role.pokemon)}…` : `Wake ${nice(role.pokemon)}`,
            (_e, cx) => this.wakeConversation(role, cx))))))
      .when(Boolean(this.showChatPortraits && player), e => e.child(v_flex().mx(18).mt(8).p(10).gap(8).rounded(8)
        .bg("#17284A").border_1().border_color("#526F9A")
        .child(h_flex().gap(15).items_center().child(portrait("selection", player, 52, preference.expression))
          .child(v_flex().flex_1().min_w(0).gap(8)
            .child(text(player.name, 13, "#F8D85A").font_semibold())
            .child(h_flex().id("chat-avatar-species").gap(6).overflow_x_scroll().children(library.map(sp =>
              press(`chat-avatar-${sp.id}`, h_flex().items_center().gap(6)
                .child(portrait(`pick-${sp.id}`, sp, 22)).child(text(sp.name, 12)),
                (_e, cx) => pickPortrait(sp.id, "Normal", cx), sp.id === player.id))))
            .child(h_flex().id("chat-avatar-faces").gap(5).overflow_x_scroll().children(
              player.portraits.filter(face => !face.name.endsWith("^") || !player.portraits.some(p => p.name === face.name.slice(0, -1)))
                .map(face => press(`chat-avatar-face-${face.name}`, h_flex().items_center().gap(6)
                  .child(portrait(`pick-face-${face.name}`, player, 22, face.name)).child(text(nice(face.name), 12)), (_e, cx) =>
                  pickPortrait(player.id, face.name, cx), face.name === (preference.expression ?? "Normal")))))))))
      .child(v_flex().id("chat-messages").flex_1().min_h(0).items_center().px(22).py(24).overflow_y_scroll().track_scroll(this.chatScroll)
        .child(v_flex().w_full().max_w(760).gap(22)
        .when(Boolean(this.conversationError || chat.notice), e => e.child(text(this.conversationError || chat.notice, 12, t.dim)))
        .children(messages.map((m, i) => {
          const user = m.role === "user";
          const face = div().p(3).rounded(8).shadow_sm().bg(user ? "#74ACB7" : "#E1BD78")
            .child(portrait(`message-${i}`, user ? player : partner, 46,
              user ? preference.expression : conversationExpression(m.text)));
          return h_flex().w_full().gap(10).items_start()
            .when(user, e => e.self_end().max_w(595))
            .when(!user, e => e.child(face))
            .child(v_flex().flex_1().min_w(0).gap(8).px(15).py(12).rounded(12).border_1().shadow_sm()
              .bg(user ? "#1D3B46" : "#202E47")
              .border_color(user ? "#406873" : "#455675")
              .child(text(user ? "You" : name, 12, user ? "#AEE9DD" : "#F8D85A").font_semibold())
              .children(this.conversationBody(m.text, `${i}-${m.role}`)))
            .when(user, e => e.child(face));
        }))).child(div().id("chat-end").h(1).flex_none()))
      .when(!this.showExample, e => e.child(v_flex().items_center().px(22).pb(16)
        .child(v_flex().w_full().max_w(760).gap(7)
        .child(h_flex().items_center().gap(8)
        .child(press("chat-activity", "Activity", (_e, cx) => { this.showActivity = !this.showActivity; cx.notify(); }, Boolean(this.showActivity)))
        .child(text(this.showActivity && chat.activity ?
          `${chat.activity.calls} tool calls · ${chat.activity.compactions} compactions in recent history` : "", 11, t.dim).flex_1())
        .child(press("chat-latest", "↓ Bottom", () => this.scrollConversationToBottom())))
        .when(pending.length > 0, e => e.child(v_flex().rounded(9).border_1().border_color("#48648A").bg("#111F36")
          .child(h_flex().px(10).py(5).items_center()
            .child(text(`Queued messages · ${pending.length}`, 12, "#B8D5F5").font_semibold().flex_1())
            .child(press("chat-queue-toggle", this.hideChatQueue ? "Show" : "Collapse", (_e, cx) => {
              this.hideChatQueue = !this.hideChatQueue; cx.notify();
            })))
          .when(!this.hideChatQueue, e => e.child(v_flex().id("chat-outbox").max_h(178).min_h(0).overflow_y_scrollbar()
            .children(pending.map(item => {
              const held = item.status === "held";
              const expanded = this.openQueuedMessage === item.id;
              const body = item.note?.trim() || "Image attachment";
              return h_flex().id(`chat-queued-${item.id}`).px(10).py(6).gap(8).items_start()
                .border_t_1().border_color("#304565")
                .child(v_flex().flex_1().min_w(0).gap(2).cursor_pointer()
                  .tooltip(expanded ? "Collapse message" : "Read full message")
                  .on_click((_e, cx) => { this.openQueuedMessage = expanded ? null : item.id; cx.notify(); })
                  .child(text(held ? "Held" : item === next ? "Up next" : "Waiting", 10, held ? AMBER : "#B8D5F5"))
                  .child(text(body, 13, "#F1EEDC").when(!expanded, e => e.truncate()))
                  .when(Boolean(item.image && item.note?.trim()), e => e.child(text("Image attached", 10, "#B8D5F5")))
                  .when(Boolean(item.reason), e =>
                    e.child(text(item.reason, 11, held ? AMBER : "#A3B8D4").truncate())))
                .child(press(`chat-cancel-${item.id}`, held ? "Dismiss" : "Remove", (_e, cx) => this.imageQueueDo("cancel", cx, item.id)));
            }))))))
        .child(v_flex().gap(6).p(9).rounded(13).border_1().border_color("#596D8E").bg("#1D2A44").shadow_md()
        .child(div().id("chat-compose-width").w_full().flex_none()
          .on_size_change(({ width }, cx) => {
            if (Math.abs((this.composerWidth ?? 0) - width) > 2) {
              this.composerWidth = width;
              cx.notify();
            }
          })
          .child(Textarea.new(this.composer).w_full().h(this.conversationComposerHeight())
            .px(10).py(8).rounded(8).bg("#141F34").text_color("#F1EEDC")))
        .child(h_flex().gap(7).items_center()
          .child(press("chat-paste", "Paste image", (_e, cx) => this.attachConversationImage(["paste"], cx)))
          .child(press("chat-attach", "Attach image", (_e, cx) => cx.spawn(async cx => {
            const paths = await pickFiles({ multiple: false, prompt: "Attach image" });
            if (paths?.length) this.attachConversationImage(["add", ...paths], cx);
          }), false, "Item/Box_Yellow"))
          .when(Boolean(this.chatAttachment), e => e.child(this.button("chat-remove-image", `${this.chatAttachment.name} ×`, (_e, cx) => {
            this.chatAttachment = null; cx.notify();
          })))
          .child(text(this.chatFeedback ?? this.imgError ?? "", 11, t.dim).flex_1())
          .child(press("chat-expand-compose", this.expandComposer ? "Compact" : "Expand", (_e, cx) => {
            this.expandComposer = !this.expandComposer;
            this.composer.focus();
            cx.notify();
          }))
          .child(press("chat-send", this.chatBusy ? "Working…" : "Send", (_e, cx) => this.sendConversation(cx), true,
            "Item/Orb_Green", "Ctrl+Enter")))))));
  }

  inboxDo(args, cx) {
    if (this.imgBusy) return;
    this.imgBusy = true; this.imgError = "";
    cx.spawn(async cx => {
      try {
        const r = await this.api(["inbox", ...args]);
        this.imgs = r.items;
        if (r.added?.length) { this.imgSel = r.added[r.added.length - 1]; this.imgFull = false; }
      } catch (e) { this.imgError = String(e.message ?? e); }
      this.imgBusy = false; cx.notify();
    });
  }

  imageQueueDo(action, cx, requestId, target) {
    const key = JSON.stringify([action, requestId, target]);
    const running = this.imgQueueRequests ??= new Set();
    if (running.has(key)) return;
    running.add(key);
    cx.spawn(async cx => {
      try {
        const args = ["image-queue", action];
        if (requestId) args.push(requestId);
        if (target) args.push("--target", target);
        setShared(IMAGE_QUEUE, await this.api(args));
      } catch (e) {
        if (action !== "drain") this.imgError = String(e.message ?? e);
      } finally {
        running.delete(key);
        cx.notify();
      }
    });
  }

  imagesView(cx) {
    const t = theme();
    if (!this.imgs && !this.imgBusy && !this.imgError) this.inboxDo(["list"], cx);
    const items = this.imgs ?? [];
    const sel = items.find(i => i.path === this.imgSel) ?? items[0];
    const chats = live();
    const roles = roleHolders(this.data?.roles, chats);
    const nameOf = c => agentTitle(c, roles[c.address]);
    const target = this.imgTo ? chats.find(c => c.address === this.imgTo) : chats.find(c => roles[c.address]?.id === "coordinator");
    const rank = c => roles[c.address]?.id === "coordinator" ? 0 : roles[c.address] ? 1 : 2;
    const recipients = [...chats].sort((a, b) => rank(a) - rank(b));
    const BW = 740, BH = 520, fit = sel ? (this.imgFull ? 1 : Math.min(1, BW / sel.w, BH / sel.h)) : 1;
    const kb = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
    const send = cx => {
      if (!sel || !target || this.imgBusy) return;
      const note = (this.imgNote.value() ?? "").trim();
      const to = target.address;
      const payload = JSON.stringify([to, sel.path, note]);
      let request = shared("grove.image.request");
      if (request?.payload !== payload) {
        request = { payload, id: `${Date.now()}-${Math.random().toString(36).slice(2)}` };
        setShared("grove.image.request", request);
      }
      this.imgBusy = true; this.imgError = "";
      cx.notify();
      cx.spawn(async cx => {
        try {
          const queued = await this.api(["queue-image", to, sel.path, note, request.id]);
          const queue = shared(IMAGE_QUEUE) ?? [];
          if (!queue.some(i => i.id === queued.id)) setShared(IMAGE_QUEUE, [...queue, queued]);
          this.imgNote.set_value("");
          setShared("grove.image.request", null);
        } catch (e) { this.imgError = String(e.message ?? e); }
        this.imgBusy = false;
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
    const imageQueue = (shared(IMAGE_QUEUE) ?? []).filter(i => i.image && i.status !== "cancelled").reverse();
    const side = v_flex().w(300).flex_none().h_full().min_h(0).p(14).gap(8).bg(t.surface).border_l_1().border_color(t.border)
      .child(text("SEND TO", 10, t.dim))
      .child(v_flex().id("img-targets").flex_1().min_h(0).overflow_y_scrollbar().gap(2).children(recipients.map(c => {
        const on = target?.address === c.address;
        return h_flex().id(`img-to-${c.address}`).gap(8).px(8).py(6).rounded(7).items_center().cursor_pointer()
          .bg(on ? t.selected : "#00000000").when(!on, e => e.hover(s => s.bg(t.hover)))
          .on_click((_e, cx) => { this.imgTo = c.address; cx.notify(); })
          .child(text(on ? "●" : "○", 11, on ? GREEN : t.dim))
          .child(v_flex().flex_1().min_w(0).child(text(nameOf(c), 12).truncate()).child(text(`${STATE_LABEL[chatState(c)] ?? chatState(c)} · ${c.address}`, 10, t.dim)));
      })))
      .child(Input.new(this.imgNote).h(34).px(10).w_full().rounded(7).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))
      .child(this.button("img-send", this.imgBusy ? "Working…" : target ? `Send to ${nameOf(target)}` : "Select a chat", (_e, cx) => send(cx), Boolean(sel && target)))
      .when(imageQueue.length > 0, e => e
        .child(text(`IMAGE QUEUE (${imageQueue.length})`, 10, t.dim).flex_none())
        .child(div().relative().flex_1().min_h(0)
          .child(v_flex().id("img-queue").h_full().min_h(0).pr(10).overflow_y_scroll().track_scroll(this.imgQueueScroll).gap(5)
            .children(imageQueue.map(i => {
              const c = chats.find(c => c.address === i.target);
              const active = i.status === "pending" || i.status === "held";
              return v_flex().id(`img-queue-${i.id}`).flex_none().px(8).py(5).rounded(5).bg(t.raised).gap(3)
                .child(text(`${i.status === "sent" ? "Sent" : i.status === "pending" ? "Queued" : "Held"} · ${c ? nameOf(c) : i.target}`, 11.5, i.status === "sent" ? GREEN : t.foreground))
                .when(Boolean(i.reason), e => e.child(text(i.reason, 10.5, t.muted)))
                .when(active, e => e.child(h_flex().gap(4)
                  .when(i.hold === "target" || i.hold === "legacy", e => e.child(this.button(`retry-${i.id}`, "Retry", (_e, cx) => this.imageQueueDo("resume", cx, i.id))))
                  .child(this.button(`cancel-${i.id}`, i.status === "held" ? "Dismiss" : "Cancel", (_e, cx) => this.imageQueueDo("cancel", cx, i.id)))));
            })))
          .child(Scrollbar.vertical("img-queue").absolute().inset_0().mode("always"))))
      .when(Boolean(this.imgError), e => e.child(text(this.imgError, 11.5, AMBER)))
      .child(text("Grove keeps a copy and asks the chat to inspect it.", 10.5, t.dim));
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
    const SECTIONS = [["team", "Team", "Grove Base"], ["roster", "Roster", "Explorer Camp"], ["map", "Dungeon Map", "Ledger Woods"], ["dungeons", "Dungeons", "Project Caverns"], ["jobs", "Job List", "Job Board"], ["badges", "Badges", "Badge Hall"], ["diff", "File Diff", "Diff Lab"]];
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
    const MEMBER = Object.fromEntries(d.accounts.map((a, i, all) => [a.id, a.provider === "claude" ? leader : ["pikachu", "eevee"][all.slice(0, i).filter(x => x.provider !== "claude").length % 2]]));
    const snapAcc = id => (this.data?.accounts ?? shared(DATA)?.accounts ?? []).find(a => a.id === id);
    const left = (a, minutes) => { const w = (a?.windows ?? []).find(x => x.minutes === minutes); return w ? 100 - w.used : null; };
    const projPet = name => (this.data?.projects ?? shared(DATA)?.projects ?? []).find(p => p.name === name)?.pokemon;
    const level = tok => Math.min(100, 1 + Math.floor(Math.sqrt(tok / 2e5)));
    const day = i => { const [y, m, dd] = (d.days[i] ?? "").split("-"); return d.days[i] ? `${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][+m - 1]} ${+dd}` : ""; };
    const chats = d.chats ?? [];
    const BADGES = [
      ["First Steps", "Any adventure in 30 days", total > 0, "✦"], ["Full Team", "Every account explored", d.accounts.every(a => a.daily.some(x => x > 0)), "♣"],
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
      diff: [["Normal", "Give me two text files and I'll show what changed. Nothing is uploaded or saved."],
        ["Determined", "Drop files here, type a path, or paste text from the clipboard."]],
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
          .when(today, e => e.child(h_flex().absolute().top(-24).gap(1).children(d.accounts.slice(0, 4).map(a => portrait(MEMBER[a.id], 18))))));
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
    } else if (tab === "diff") {
      body = this.diffBody(tx, frame, FONT, { GOLDT, SKY, HPC, RED, DIM, NAVY2, WHITE }, cx);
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

  // ---- File Diff (Statistics): read-only, local, text only.
  diffSet(side, text, name, cx) {
    const D = this.diff; D.err = "";
    if (text == null) D.err = `Could not read ${name}.`;
    else if (text.includes("\0")) D.err = `${name} is not a text file.`;
    else if (text.length > 2e6) D.err = `${name} is over 2 MB; the diff tool is limited to smaller text files.`;
    else { D[side ? "b" : "a"] = text; D.name[side] = name; }
    cx.notify();
  }
  diffLoad(side, path, cx) {
    path = path.trim().replace(/^"|"$/g, "");
    if (!path) return;
    readTextFile(path).then(t => this.diffSet(side, t, path.split(/[\\/]/).pop(), cx)).catch(() => this.diffSet(side, null, path, cx));
  }
  diffPaste(side, cx) {   // read-only clipboard text via PowerShell; the host's own read API is not used
    exec("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], { timeout: 5000 })
      .then(r => this.diffSet(side, r.stdout ? r.stdout.replace(/\r?\n$/, "") : null, "clipboard", cx))
      .catch(() => this.diffSet(side, null, "clipboard", cx));
  }
  diffDrop(paths, cx) {
    (paths ?? []).slice(0, 2).forEach((p, k) => { const side = paths.length > 1 ? k : (this.diff.a == null ? 0 : 1); this.diffLoad(side, p, cx); });
  }
  diffBody(tx, frame, FONT, C, cx) {
    const t = theme(), D = this.diff, MAXROWS = 800;
    const both = D.a != null && D.b != null;
    const res = both ? (D.cache?.a === D.a && D.cache?.b === D.b ? D.cache.r : (D.cache = { a: D.a, b: D.b, r: diffLines(D.a, D.b) }).r) : null;
    const slot = side => v_flex().flex_1().min_w(0).gap(6)
      .child(tx(side ? "Second file (new)" : "First file (old)", 14, C.GOLDT))
      .child(h_flex().gap(6).child(Input.new(this.diffPath[side]).h(32).px(10).flex_1().rounded(6).border_1().border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))
        .child(this.button(`diff-load-${side}`, "Load", (_e, cx) => this.diffLoad(side, this.diffPath[side].value(), cx)))
        .child(this.button(`diff-paste-${side}`, "Paste", (_e, cx) => this.diffPaste(side, cx))))
      .child(tx(D[side ? "b" : "a"] == null ? "Empty" : `${D.name[side]} · ${D[side ? "b" : "a"].split(/\r?\n/).length} lines`, 12, D[side ? "b" : "a"] == null ? C.DIM : C.SKY));
    const head = frame(v_flex().gap(10)
      .child(h_flex().gap(14).items_start().child(slot(0)).child(slot(1)))
      .child(h_flex().gap(8).items_center()
        .child(this.button("diff-unified", "Unified", () => { D.mode = "unified"; }, D.mode === "unified"))
        .child(this.button("diff-side", "Side by side", () => { D.mode = "side"; }, D.mode === "side"))
        .child(this.button("diff-clear", "Clear", () => { D.a = D.b = null; D.name = ["", ""]; D.err = ""; this.diffPath.forEach(x => x.set_value("")); }))
        .child(div().flex_1())
        .child(tx("Local and read-only: files are only read, never uploaded or written. Text files up to 2 MB / 5,000 lines.", 12, C.DIM))), 12);
    if (!both || res?.error || D.err) return v_flex().gap(12).on_drop(({ paths }) => this.diffDrop(paths, cx)).child(head)
      .child(frame(tx(D.err || res?.error || "Drop two files here (or one at a time), type paths, or use Paste.", 14, D.err || res?.error ? C.RED : C.SKY), 12));
    const { ops, added, removed, changed } = res;
    const same = !added && !removed && !changed;
    // Collapse long unchanged runs to a marker, keep 3 lines of context.
    const items = []; let ln = [0, 0];
    const keep = ops.map((o, k) => o[0] !== " " || ops.slice(Math.max(0, k - 3), k + 4).some(x => x[0] !== " "));
    ops.forEach((o, k) => {
      if (o[0] !== "+") ln[0]++; if (o[0] !== "-") ln[1]++;
      if (keep[k]) items.push({ op: o[0], s: o[1], a: o[0] === "+" ? "" : ln[0], b: o[0] === "-" ? "" : ln[1] });
      else if (items.at(-1)?.gap) items.at(-1).gap++; else items.push({ gap: 1 });
    });
    const col = op => op === "+" ? C.HPC : op === "-" ? C.RED : C.WHITE, bg = op => op === "+" ? "#14351F" : op === "-" ? "#3B1A22" : "#00000000";
    const num = v => tx(String(v), 12, C.DIM).w(44).flex_none();
    const rowU = r => r.gap ? h_flex().px(6).child(tx(`··· ${r.gap} unchanged line${r.gap > 1 ? "s" : ""} ···`, 12, C.DIM))
      : h_flex().gap(6).px(6).bg(bg(r.op)).child(num(r.a)).child(num(r.b)).child(tx(r.op === " " ? " " : r.op, 14, col(r.op)).w(14).flex_none()).child(tx(r.s || " ", 14, col(r.op)).flex_1().min_w(0));
    // Side by side: pair each removed block with the added block that follows it.
    const sides = [];
    for (let k = 0; k < items.length;) {
      const r = items[k];
      if (r.gap || r.op === " ") { sides.push(r); k++; continue; }
      const dels = [], adds = [];
      while (k < items.length && !items[k].gap && items[k].op !== " ") { (items[k].op === "-" ? dels : adds).push(items[k]); k++; }
      for (let q = 0; q < Math.max(dels.length, adds.length); q++) sides.push({ l: dels[q], r: adds[q] });
    }
    const half = (x, op) => h_flex().flex_1().min_w(0).gap(6).px(6).bg(x ? bg(op) : "#00000000").child(num(x ? (op === "-" ? x.a : x.b) : ""))
      .child(tx(x ? (x.s || " ") : " ", 14, col(op)).flex_1().min_w(0));
    const rowS = r => r.gap ? rowU(r) : r.op === " " ? h_flex().child(half(r, " ")).child(half({ ...r, a: r.b }, " "))
      : h_flex().child(half(r.l, "-")).child(half(r.r, "+"));
    const list = (D.mode === "side" ? sides : items);
    const shown = list.slice(0, MAXROWS);
    return v_flex().gap(12).on_drop(({ paths }) => this.diffDrop(paths, cx)).child(head)
      .child(frame(h_flex().gap(22).child(tx(`+ ${added} added`, 16, C.HPC)).child(tx(`− ${removed} removed`, 16, C.RED)).child(tx(`~ ${changed} changed`, 16, C.GOLDT))
        .child(tx(same ? "The files are identical." : "Changed lines are counted once; they are not also in added or removed.", 12, C.DIM)), 12))
      .child(frame(v_flex().gap(1).children(shown.map(D.mode === "side" ? rowS : rowU))
        .when(list.length > MAXROWS, e => e.child(tx(`Showing the first ${MAXROWS} of ${list.length} rows.`, 12, C.GOLDT))), 8));
  }

  // Fade to black, show the floor name, swap the section underneath, fade back in.
  floorTo(id, cx) {
    if ((this.statsTab ?? props()?.tab ?? "team") === id || this.floorFx) return;
    const names = { team: ["Grove Base", 1], roster: ["Explorer Camp", 2], map: ["Ledger Woods", 3], dungeons: ["Project Caverns", 4], jobs: ["Job Board", 5], badges: ["Badge Hall", 6], diff: ["Diff Lab", 7] };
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

  connect(id, cx) {
    // A tab can be hidden behind the shared split. Show one login terminal over it.
    const name = `grove-login-${id}`;
    const open = terminals().find(t => t.state === "live" && t.name === name);
    if (open) return run("terminal.peek", { terminal: open.address });
    if (this.connecting) return;
    this.connecting = true;
    cx.spawn(async () => {
      try {
        const space = spaces().find(s => s.active), tab = space.tabs.find(t => t.active);
        const r = await hc(["run", "--bg", "--json", "--no-parent", "--name", name,
          "--label", "herdr.space=" + space.id, "--label", "herdr.tab=" + tab.id,
          "--", PYTHON, SCRIPT, "login", id]);
        if (r.code !== 0) throw new Error(r.stderr || "Could not open sign-in");
        run("terminal.peek", { terminal: JSON.parse(r.stdout).address });
      } catch (e) { notify({ title: "Sign-in", body: String(e.message ?? e), level: "error" }); }
      finally { this.connecting = false; }
    });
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
    const expired = Boolean(w.resetsAt && w.resetsAt * 1000 <= Date.now());
    const left = Math.max(0, Math.min(100, 100 - w.used));
    const color = stale || expired ? t.dim : left <= 20 ? AMBER : accent;
    const name = w.minutes === 300 ? "5 hours" : w.minutes === 10080 ? "Weekly" : w.minutes ? `${w.minutes} min` : w.name;
    // Countdown to the reset, shown beside the name; the exact time is on hover (formatted by hand:
    // this runtime ignores toLocaleString options).
    const resets = w.resetsAt ? new Date(w.resetsAt * 1000) : null;
    const mins = resets ? Math.max(0, Math.ceil((resets - Date.now()) / 60000)) : null;
    const countdown = expired ? "Reset passed · pending" : stale ? "Reading stale" : mins == null ? "" : mins < 60 ? `resets in ${mins}m`
      : mins < 1440 ? `resets in ${Math.floor(mins / 60)}h ${mins % 60}m` : `resets in ${Math.floor(mins / 1440)}d ${Math.floor(mins % 1440 / 60)}h`;
    const h = resets?.getHours();
    const resetLabel = resets ? `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][resets.getDay()]} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][resets.getMonth()]} ${resets.getDate()}, ${h % 12 || 12}:${String(resets.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` : "unknown";
    return v_flex().gap(4).mt(7)
      .child(h_flex().justify_between().items_center()
        .child(h_flex().gap(6).items_baseline().min_w(0).tooltip(`Resets ${resetLabel}`)
          .child(text(name, 10.5, t.muted).flex_none())
          .when(Boolean(countdown), e => e.child(text(`· ${countdown}`, 10, mins != null && mins < 60 ? GREEN : t.dim).truncate())))
        .child(text(stale || expired ? "Unknown" : `${left.toFixed(0)}% left`, 11, color).font_medium()))
      .child(div().w_full().h(4).rounded(2).bg(t.border)
        .child(div().h(4).w(this.entered && !stale && !expired ? Math.max(1, width * left / 100) : 0).rounded(2).bg(color)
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
      .child(h_flex().items_center().gap(5).min_w(0)
        .child(image(a.provider === "claude" ? "icons/claude.svg" : "icons/codex.svg").size(18).flex_none())
        .child(text(a.name, 12.5).font_semibold().flex_none())
        .child(text(connected ? a.email || "Email unavailable" : "", 10, t.muted).flex_1().min_w(0).truncate()
          .tooltip(connected ? a.email || "Refresh account connection to read its email" : "Not connected"))
        .child(div().size(6).rounded(3).bg(working ? GREEN : connected ? t.dim : AMBER)))
      .child(h_flex().child(this.pill(a.plan, t.dim)))
      .when(Boolean(a.duplicate), e => e.child(text("Same login as another account", 10.5, AMBER)))
      .when(a.ready === false, e => e.child(text(a.readyReason ?? "Setup required", 10.5, AMBER).mt(5)))
      .when(!connected, e => e.child(h_flex().mt(8).items_center().justify_between()
        .child(text(a.checkedAt ? "Not connected" : "Checking connection…", 10.5, t.dim))
        .child(this.button(`connect-${a.id}`, "Connect", (_e, cx) => this.connect(a.id, cx)))))
      .when(connected && (a.windows ?? []).length > 0, e => e.children((a.windows ?? []).slice(0, 2).map(w => {
        const at = w.observedAt ?? a.quotaAt;
        const stale = !at || Date.now() / 1000 - at > (this.data.quotaMaxAgeSeconds ?? 300);
        return this.quota(w, width - 26, stale, ACCOUNT_COLOR[a.id] ?? GREEN);
      })))
      .when(connected && !(a.windows ?? []).length, e => e.child(text("Usage not available yet", 11, t.dim).mt(9)
        .tooltip(a.message ?? "Usage becomes available after a response in a Grove Claude session.")))
      .child(h_flex().mt(8).items_center().justify_between()
        .child(div().id(`chats-${a.id}`).text_size(10.5).text_color(chats.length ? GREEN : t.dim).cursor_pointer()
          .hover(s => s.text_color(t.foreground)).on_click((_e, cx) => this.menu("chats", { account: a.id }, 360, 320, cx))
          .child(`${chats.length} chat${chats.length === 1 ? "" : "s"}${working ? ` · ${working} working` : ""}  ▾`))
        .child(div().id(`new-${a.id}`).text_size(10.5).text_color(usable ? t.foreground : t.dim).cursor_pointer()
          .on_click((_e, cx) => a.ready === false && a.setupTerminal ? run("agent.focus", { terminal: a.setupTerminal }) : usable ? this.menu("start", { account: a.id }, 340, 300, cx) : this.connect(a.id, cx))
          .child(usable ? "New chat  +" : "Sign in  ↗")))
      .when(connected && unknown && (a.windows ?? []).length > 0, e => e.child(text(a.provider === "claude" ? "Awaiting Claude usage reading" : "Refresh usage to confirm", 9.5, t.dim).mt(3)))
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

  ensemble(chats = live()) {
    const holders = roleHolders(this.data.roles, chats);
    const team = (this.data.roles ?? []).filter(r => r.pokemon).map(role => ({ role,
      sp: this.species().find(s => s.id === rolePet(role)),
      chat: chats.find(c => holders[c.address] === role) })).filter(x => x.sp);
    const routes = ledgeRoutes(team, this.width);
    return team.map((entry, i) => ({ ...entry, route: routes[i], state: ledgeState(entry.chat) }));
  }

  // Sample a native linear transition only at status changes/route endpoints, never every frame.
  ledgePosition(motion) {
    const f = motion.duration ? Math.max(0, Math.min(1, (Date.now() - motion.at) / motion.duration)) : 1;
    return motion.from + (motion.x - motion.from) * f;
  }

  syncEnsemble(cx) {
    this.ledge ??= {};
    const team = this.ensemble();
    const active = new Set(team.map(e => e.role.id));
    for (const id of Object.keys(this.ledge)) if (!active.has(id)) delete this.ledge[id];
    for (const { role, sp, route, state } of team) {
      const key = [sp.id, state, route.low, route.high, route.rest].join("|");
      const previous = this.ledge[role.id];
      if (previous?.key === key) continue;
      const x = previous ? Math.max(route.low, Math.min(route.high, this.ledgePosition(previous))) : route.rest;
      const m = this.ledge[role.id] = { key, state, clipState: state, from: x, x, at: Date.now(), duration: 0, facing: "Down" };
      const valid = () => this.ledge[role.id] === m;
      const move = (to, cx) => {
        m.from = this.ledgePosition(m); m.x = to; m.at = Date.now();
        m.duration = Math.max(250, Math.abs(to - m.from) / route.speed * 1000);
        m.facing = travelFacing(m.from, to); cx.notify();
      };
      if (state === "done") {
        cx.timer.after(ledgeClip(sp, "done").durationMs ?? 500, cx => {
          if (!valid()) return;
          m.clipState = "posed"; cx.notify();
        });
      } else if (state === "idle") {
        if (Math.abs(x - route.rest) > .5) {
          m.clipState = "working";
          cx.timer.after(16, cx => {
            if (!valid()) return;
            move(route.rest, cx);
            cx.timer.after(m.duration, cx => { if (valid()) { m.clipState = "idle"; m.facing = "Down"; cx.notify(); } });
          });
        }
      } else if (state === "working") {
        let next = route.startIndex;
        const advance = cx => {
          if (!valid()) return;
          if (Math.abs(m.x - route.points[next]) < 1) next = (next + 1) % route.points.length;
          move(route.points[next], cx);
          next = (next + 1) % route.points.length;
          cx.timer.after(m.duration, advance);
        };
        m.facing = travelFacing(x, route.points[next]);
        // One hashed start delay; only waypoint arrivals re-enter JS, GPUI paints each transition.
        cx.timer.after(previous ? 16 : 16 + route.phase, advance);
      }
      cx.notify();
    }
  }

  // The chats waiting on a decision from you, most urgent first.
  needy() { return live().filter(x => ["blocked", "error"].includes(chatState(x))); }

  focusNeedy() {
    const list = this.needy();
    if (!list.length) { notify({ title: "Nothing needs you", body: "No chat is waiting on a go-ahead.", level: "success" }); return; }
    run("agent.focus", { terminal: list[0].address });
  }

  openPicker() {
    openOverlay({ mod: "grove", kind: "dialog", width: 720, height: 640, props: { view: "split-picker" } });
  }

  // Always-visible strip under the tabs: toggle chats in and out, pick an arrangement; the main area follows.
  layoutBar() {
    const t = theme();
    const chats = live();
    const roles = roleHolders(this.data.roles, chats);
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
          .child(text(agentTitle(chat, roles[chat.address]), 11, t.foreground).max_w(160).truncate()))
        .child(btn("out", "×", toggle(chat.address), "Remove from view"));
    };
    const ordered = groupAgents(chats).filter(c => !on || !sel.includes(c.address));
    const chips = on ? sel.map((a, i) => viewChip(chats.find(c => c.address === a), i)) : ordered.map(chat => {
      const picked = sel.includes(chat.address);
      const color = ACCOUNT_COLOR[label(chat, "account")] ?? GREEN;
      return h_flex().id(`strip-${chat.address}`).flex_none().h(26).px(9).gap(6).items_center().rounded(13).cursor_pointer()
        .border_1().border_color(["blocked", "error"].includes(chatState(chat)) ? AMBER : picked ? color : t.border).bg(picked ? t.selected : t.surface)
        .hover(s => s.bg(t.raised)).on_click(toggle(chat.address))
        .child(div().size(7).rounded(4).bg(stateColor(chatState(chat))))
        .when(["blocked", "error"].includes(chatState(chat)), e => e.child(text("needs you", 10, AMBER).font_semibold().flex_none()))
        .child(text(agentTitle(chat, roles[chat.address]), 11, picked ? t.foreground : t.muted).max_w(170).truncate());
    });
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
      .child(ghost("strip-more", `Choose terminals (${on ? sel.length : 1})`, "Choose which terminals are shown; edits apply only when you click Open", () => this.openPicker()));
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
    const roles = roleHolders(this.data.roles, chats);
    const toggle = a => (_e, cx) => { this.sel = this.sel.includes(a) ? this.sel.filter(x => x !== a) : [...this.sel, a]; cx.notify(); };
    const selectedOrder = new Map(this.sel.map((a, i) => [a, i]));
    const ordered = [...chats].sort((a, b) => (selectedOrder.get(a.address) ?? chats.length) - (selectedOrder.get(b.address) ?? chats.length));
    const rows = ordered.map(chat => {
      const n = this.sel.indexOf(chat.address) + 1;
      const acct = this.data.accounts.find(a => a.id === label(chat, "account"));
      const proj = this.data.projects.find(p => p.id === label(chat, "project"));
      return h_flex().id(`split-pick-${chat.address}`).gap(9).items_center().px(10).py(8).rounded(7).cursor_pointer()
        .bg(n ? t.raised : t.popover).hover(s => s.bg(t.raised)).on_click(toggle(chat.address))
        .child(div().size(20).rounded(10).flex().items_center().justify_center().text_size(10.5).border_1().border_color(n ? GREEN : t.border)
          .text_color(n ? GREEN : t.dim).child(n ? String(n) : ""))
        .child(div().size(6).rounded(3).bg(stateColor(chatState(chat))))
        .child(v_flex().flex_1().min_w(0).gap(2).child(text(agentTitle(chat, roles[chat.address]), 11.5).truncate())
          .child(text(`${acct?.name ?? "Unassigned"} · ${proj?.name ?? "No project"} · ${chatState(chat)} · ${chat.address}`, 10, t.dim).truncate()));
    });
    return v_flex().size_full().p(16).gap(12).bg(t.popover).text_color(t.foreground)
      .child(text("Split view", 16).font_semibold())
      .child(text(`${this.sel.length} selected. Pick terminals in order, then an arrangement. For six terminals, use Grid 3-wide or Grid 2-wide.`, 11, t.dim))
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

  // Agent names and routing always come from roles.json, independent of the sprites.
  petClicks(el) {
    return el.cursor_pointer().on_click(() => this.petMenu()).on_mouse_down("right", () => this.petMenu());
  }

  // Zero layout height; moving sprite-sized hit targets cross in a stable status-based depth order.
  patrol(team = this.ensemble()) {
    const height = 60;
    const ordered = [...team].sort((a, b) => ledgeDepth(a.state) - ledgeDepth(b.state));
    return div().absolute().left(0).top(-height).w_full().h(height).children(ordered.map(({ role, sp, chat, route, state }) => {
      const m = this.ledge?.[role.id];
      const clipState = m?.state === state ? m.clipState : state;
      const clip = ledgeClip(sp, clipState);
      const facing = clipState === "working" ? m?.facing ?? "Down" : "Down";
      const direction = ledgeDirection(clip, facing);
      const size = clip.directionSizes?.[direction] ?? clip;
      const file = clip.pathPattern ? clip.pathPattern.replace("{direction}", direction) : clip.file;
      const w = size.width / 2, h = size.height / 2;
      // A directional clip has its own native image identity, so a turn cannot retain the old WebP.
      const body = image(file).id(`ledge-image-${role.id}-${file}`).w(w).h(h)
        .opacity(state === "offline" ? .3 : state === "error" ? .45 : 1);
      return div().id(`ledge-route-${role.id}`).absolute().left(m?.x ?? route.rest).top(0).h(height)
        .transition("left", { duration: m?.duration ?? 0, easing: "linear" })
        .child(div().id(`ledge-body-${role.id}`).absolute().left(-w / 2).bottom(0).w(w).h(h).child(body)
          .tooltip(`${sp.name} ? ${role.title}\n${(role.responsibilities ?? []).join("\n")}\n${STATE_LABEL[state] ?? state}`)
          .when(Boolean(chat), e => e.cursor_pointer().on_click(() => this.focusChat(chat)))
          .on_mouse_down("right", () => this.petMenu({ species: sp.id, role: role.id }))
          .when(state === "blocked", e => e.child(div().absolute().right(0).top(0).size(4).rounded(2).bg(AMBER)))
          .when(state === "idle" && clipState === "idle", e => e.child(text("zzz", 7, theme().dim).absolute().right(0).top(0))));
    }));
  }

  scrollAgents(direction, cx) {
    const handle = this.agentsScroll, count = live().length;
    if (!handle || !count) return;
    const rowHeight = handle.content_size().height / count;
    if (!rowHeight) return;
    const y = handle.offset().y;
    const index = direction < 0 ? Math.floor(y / rowHeight) - 1 : Math.floor((y + handle.viewport_size().height) / rowHeight);
    handle.scroll_to_item(Math.max(0, Math.min(count - 1, index)));
    cx.notify();
  }

  activity() {
    const t = theme();
    const current = live();
    const held = roleHolders(this.data.roles, current);
    const permanent = (this.data.roles ?? []).map(r => current.find(c => held[c.address] === r)).filter(Boolean);
    const others = groupAgents(current.filter(c => !held[c.address]));
    // The list is the roles (one row each, with their logins). Every other chat hides behind one toggle.
    const chats = [...permanent, ...(this.agentsAll ? others : [])];
    const main = mainAgent(chats);
    const count = st => chats.filter(x => chatState(x) === st).length;
    const needs = count("blocked") + count("error");
    const head = [needs ? `${needs} need${needs === 1 ? "s" : ""} you` : "", count("working") ? `${count("working")} working` : "", count("done") ? `${count("done")} done` : "", count("idle") ? `${count("idle")} idle` : ""].filter(Boolean).join(" · ");
    const LIMIT = 7, all = Boolean(this.agentsAll) && others.length > 0;
    const toggle = label => div().id("agents-toggle").px(8).py(5).text_size(10.5).text_color(t.muted).cursor_pointer().hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => { this.agentsAll = !this.agentsAll; cx.notify(); }).child(label);
    const roster = this.roster(chats);
    const rows = chats.map(x => this.chatRow(x, false, main && x.address === main.address, roster).flex_none());
    return v_flex().flex_none().relative().child(this.patrol(this.ensemble(current))).when(chats.length > 0, e => e.child(v_flex().rounded(12).bg(t.surface).px(4).pb(6).gap(1)
      .border_1().border_color(needs ? AMBER : t.border)
      .child(this.petClicks(div().id("pet-heading").tooltip("Click to wave · right-click to switch or browse")).child(text(`◆ AGENTS · ${head}`, 9.5, needs ? AMBER : t.dim).font_semibold().px(8).py(4)))
      .child(div().relative().flex_none()
        .child(v_flex().id("agents-scroll").flex_none().min_h(0).max_h(all ? 420 : 260)
          .when(chats.length > LIMIT, e => e.h(all ? 420 : 260)).overflow_y_scroll().track_scroll(this.agentsScroll).gap(1).children(rows))
        .child(Scrollbar.vertical("agents-scroll").absolute().inset_0().mode("always")))
      .when(others.length > 0 || chats.length > LIMIT, e => e.child(h_flex().items_center().justify_between()
        .child(toggle(all ? "Hide other chats ▴" : `Other chats (${others.length}) ▾`))
        .child(h_flex().gap(2).children([-1, 1].map(direction => div().id(direction < 0 ? "agents-up" : "agents-down")
          .px(7).py(5).text_size(12).text_color(t.muted).cursor_pointer().hover(s => s.bg(t.input))
          .tooltip(direction < 0 ? "Scroll agents up" : "Scroll agents down").child(direction < 0 ? "↑" : "↓")
          .on_click((_e, cx) => this.scrollAgents(direction, cx)))))))));
  }

  // One Pokemon per chat (auto-assigned, click to change); its animation follows the chat's state.
  // Each agent gets its own Pokemon: saved choice first, otherwise the first species nobody else has.
  petMap(list = live(), held = roleHolders(this.data?.roles, list)) {
    const all = this.species();
    const saved = shared(CHATPETS) ?? {};
    const chats = [...list].sort((x, y) => String(x.address).localeCompare(String(y.address), undefined, { numeric: true }));
    const out = {}, used = new Set([(this.currentSpecies()?.id ?? "treecko"), ...(this.data?.roles ?? []).map(rolePet)]);
    for (const c of chats) if (held[c.address]) { out[c.address] = rolePet(held[c.address]); used.add(out[c.address]); }
    for (const c of chats.filter(temporaryHelper)) {   // helpers pick before new ordinary chats, so those can't take their pet
      if (held[c.address] || out[c.address]) continue;
      // Pseudo-random but deterministic from the address: stable across every view, with no shared writes during render.
      const h = [...String(c.address)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
      const pick = all.map((_, i) => all[(h + i) % all.length]).find(x => !used.has(x.id));
      if (pick) { out[c.address] = pick.id; used.add(pick.id); }
    }
    for (const c of chats) {                       // keep valid, non-duplicate choices
      if (held[c.address] || out[c.address]) continue;
      if (temporaryHelper(c)) continue;           // helpers borrow a free pet only while live
      const id = saved[c.address];
      if (all.some(x => x.id === id) && !used.has(id)) { out[c.address] = id; used.add(id); }
    }
    for (const c of chats) {                       // ordinary chats cannot take a live helper's pet
      if (temporaryHelper(c)) continue;
      if (held[c.address] || out[c.address]) continue;
      const free = all.find(x => !used.has(x.id));
      if (free) { out[c.address] = free.id; used.add(free.id); }
    }
    return out;
  }

  // Read the native lists once per roster, including expanded views.
  roster(chats = live()) {
    const roles = roleHolders(this.data?.roles, chats);
    const pets = this.petMap(chats, roles);
    const titles = Object.fromEntries(agents().map(a => [a.address, a.title]));
    return { roles, pets, titles, nicks: shared(NICK) ?? {}, pins: pinnedKeys(), chats };
  }

  roleOf(chat) { return roleHolders(this.data?.roles, live())[chat.address] ?? null; }

  // Bring a chat to the front: in split view it joins (or is already in) the split; otherwise its tab shows.
  focusChat(chat) {
    if (props()?.overlay) closeOverlay(props().overlay);
    const sel = shared(SEL) ?? [];
    if (shared(SAVED) && !sel.includes(chat.address)) openSplit([...sel, chat.address], shared(PRESET) ?? "grid");
    else run("agent.focus", { terminal: chat.address });
  }

  chatPet(chat, sp, role) {
    const all = this.species();
    if (!sp) return div().size(6).rounded(3).bg(stateColor(chatState(chat)));
    const clip = sp.animations.find(a => a.name === STATE_MOVE[chatState(chat)]) ?? sp.animations.find(a => a.name === "Idle") ?? sp.patrol;
    const small = scaleNow() < 1;
    const box = small ? 30 : 48;
    const d = small ? { w: px(clip.width), h: px(clip.height) } : fit(clip.width, clip.height, 48);
    const next = all[(all.indexOf(sp) + 1) % all.length].id;
    return div().id(`pet-of-${chat.address}`).w(box).h(box).flex_none().flex().items_end().justify_center().cursor_pointer()
      .tooltip(role ? `${sp.name} · right-click to customize` : temporaryHelper(chat) ? `${sp.name} · temporary helper` : `${sp.name} · click to switch Pokémon`)
      .when(Boolean(role), e => e.on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.petMenu({ species: sp.id, role: role.id });
      }))
      .on_click((_e, cx) => { if (this.roleOf(chat) || temporaryHelper(chat)) return; setShared(CHATPETS, { ...this.petMap(), [chat.address]: next }); cx.notify(); })
      .child(image(clip.file).w(d.w).h(d.h));
  }

  chatRow(chat, assignable = false, isMain = false, roster = this.roster()) {
    const t = theme();
    const p = this.data.projects.find(p => p.id === label(chat, "project"));
    const a = this.data.accounts.find(a => a.id === label(chat, "account"));
    const status = chatState(chat);
    const sp = this.species().find(x => x.id === roster.pets[chat.address]);
    const sub = Boolean(parentOf(chat)) && roster.chats.some(c => c.address === parentOf(chat));
    const role = roster.roles[chat.address];
    const title = roster.nicks[chat.address] || roster.titles[chat.address] || chat.title || chat.name || chat.address;
    const pinned = roster.pins.includes(pinKey(chat));
    return h_flex().gap(9).items_center().py(6).px(8).rounded(7).hover(s => s.bg(t.raised))
      .when(sub, e => e.ml(14))
      .when(status === "blocked" || status === "error", e => e.bg("#3A2E14").border_1().border_color(AMBER))
      .child(this.chatPet(chat, sp, role))
      .child(v_flex().flex_1().min_w(0).gap(3).id(`chat-${chat.address}`).cursor_pointer().on_click(() => this.focusChat(chat))
        .when(Boolean(role), e => e.tooltip(`${sp?.name ?? ""} · ${role.title}\n${role.responsibilities.map(x => `• ${x}`).join("\n")}\nNow: ${title}`))
        .on_mouse_down("right", () => openOverlay({ mod: "grove", kind: "dialog", width: 420, height: 190, props: { view: "nickname", address: chat.address, current: (shared(NICK) ?? {})[chat.address] ?? "" } }))
        .child(h_flex().gap(6).items_baseline()
          .when(isMain, e => e.child(text("★", 11, GOLD).flex_none().tooltip("Main agent")))
          .when(Boolean(sp), e => e.child(text(sp.name, 11.5, ACCOUNT_COLOR[label(chat, "account")] ?? GREEN).font_semibold().flex_none()))
          .child(text(`${temporaryHelper(chat) ? "↳ temporary helper · " : sub && !role ? (chat.parent ? "↳ sub-agent · " : "↳ worker · ") : ""}${role ? role.title : title}`, 11, role ? t.foreground : t.muted).truncate()))
        .child(h_flex().gap(5).child(text(STATE_LABEL[status] ?? status, 10, stateColor(status)).font_semibold().flex_none())
          .child(text(`· ${a?.name ?? "Unassigned"} · ${p?.name ?? "No project"}`, 10, t.dim).truncate()))
        .when((role?.logins?.length ?? 0) > 1, e => e.child(h_flex().gap(4).children(role.logins.map(id => {
          const acct = this.data.accounts.find(x => x.id === id), here = id === label(chat, "account");
          const queued = this.data.pendingSwitches?.[chat.address] === id && !here;
          return div().id(`login-${chat.address}-${id}`).px(6).py(1).rounded(8).text_size(9.5).border_1()
            .border_color(here ? (ACCOUNT_COLOR[id] ?? GREEN) : t.border).text_color(here ? t.foreground : t.dim).cursor_pointer()
            .tooltip(here ? `${acct?.name ?? id}: current login` : `Switch this agent to ${acct?.name ?? id}`)
            .on_click((_e, cx) => { cx.stop_propagation(); if (!here) this.switchProvider(chat, id, cx); })
            .child(queued ? `${acct?.name ?? id}…` : acct?.name ?? id);
        })))))
      .child(div().id(`pin-${chat.address}`).cursor_pointer().text_size(10).text_color(pinned ? GOLD : t.dim).hover(s => s.text_color(t.foreground))
        .tooltip(pinned ? "Pinned as main · click to unpin" : "Pin as the main chat: always first, stays main").on_click((_e, cx) => { setPin(chat, !isPinned(chat)); cx.notify(); }).child(pinned ? "pinned" : "pin"))
      .child(div().id(`peek-${chat.address}`).cursor_pointer().text_size(10).text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Peek at this terminal without moving panes")
        .on_click(() => run("terminal.peek", { terminal: chat.address })).child("peek"))
      .when(assignable, e => e.child(div().id(`assign-${chat.address}`).cursor_pointer().text_size(11).text_color(GREEN)
        .on_click((_e, cx) => this.menu("assign", { terminal: chat.address }, 320, 300, cx)).child("Project ▾")));
  }

  agentify(cx) {
    if (this.waking) return;
    this.waking = true;
    this.wakeError = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        const { terminal, reused } = await this.api(["agentify"]);
        if (reused && (!shared(SAVED) || (shared(SEL) ?? []).includes(terminal))) run("pane.focus", { terminal });
        else pullChat(terminal);
      } catch (e) { this.wakeError = String(e.message); }
      finally { this.waking = false; cx.notify(); }
    });
  }

  sidebar(cx) {
    const t = theme();
    const active = this.data.projects.filter(p => p.status !== "done");
    const activeCount = active.filter(p => p.status === "active").length;
    return v_flex().size_full().min_h(0).bg(t.chrome).text_color(t.foreground).px(12).pb(10)
      .child(h_flex().h(54).flex_none().items_center().gap(8)
        .child(div().id("grove-portrait").flex_none().cursor_pointer().tooltip("Customize the Grove portrait")
          .on_click(() => this.petMenu({ tab: "faces" })).child(this.facePortrait()))
        .child(v_flex().gap(1).flex_1().child(text("Grove", 18).font_semibold()).child(text("YOUR AGENT WORKSPACE", 9, GOLD)))
        .child(div().id("grove-settings").text_size(15).text_color(t.dim).cursor_pointer().child("⚙")
          .on_click(() => run("app.settings", { section: "look" }))))
      .child(v_flex().id("grove-sidebar-scroll").flex_1().min_h(0).overflow_y_scrollbar().gap(10).pb(56)
        .child(this.tile("open-conversation", "▤", "Grove Chat", "Talk to Treecko", GREEN, () => this.openConversation()))
        .child(this.button("agentify", this.waking ? "Finding Treecko…" : "Wake or focus Treecko", (_e, cx) => this.agentify(cx), true))
        .when(Boolean(this.wakeError), e => e.child(text(this.wakeError, 11, AMBER)))
        .child(this.heading("CONNECTED ACCOUNTS", this.refreshButton("refresh-usage", "Refresh")))
        .children(this.data.accounts.map(a => this.accountCard(a, this.width - 24)))
        .child(h_flex().mt(8).justify_between().items_center().child(text("◆ PROJECTS", 10.5, GOLD).font_semibold())
          .child(div().id("add-project").text_size(11).text_color(GREEN).cursor_pointer().on_click((_e, cx) => this.add(cx)).child("+ Add")))
        .children(active.map(p => this.projectCard(p, true)))
        .child(v_flex().gap(8).mt(4)
          .child(h_flex().gap(8)
            .child(this.tile("open-tracker", "▦", "Project tracker", `${activeCount} active · capacity`, GREEN, () => this.openTracker()))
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
        .child(this.data.ponytail ? text("● Ponytail required", 10, GREEN).tooltip("All Codex coding sessions launched by Grove must apply Ponytail.") : text(""))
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
    return face ? image(face.file).id(`grove-face-${face.file}`).w(40).h(40).flex_none() : div().w(40).h(40);
  }

  selectPortrait(sp, expression) {
    const faces = sp.portraits ?? [];
    const face = faces.find(f => f.name === expression) ?? faces.find(f => f.name === "Normal") ?? faces[0];
    if (!face) throw new Error("This Pokémon has no portrait available.");
    this.previewSpecies = sp.id;
    this.petFace = face.name;
    setShared(PET, sp.id);
    setShared(FACE, face.name);
  }

  randomizeCompanions(roles, cx) {
    if (this.randomizing || this.adding) return;
    const excluded = new Set([this.currentSpecies()?.id, ...(this.data.roles ?? []).map(rolePet)].filter(Boolean));
    const picks = { ...(shared(ROLE_SPRITES) ?? {}) };
    this.randomizing = true;
    this.randomResult = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        let last, reused = 0;
        for (const role of roles.length ? roles : [null]) {
          this.randomResult = role ? `Picking a sprite for ${agentTitle(null, role)}…` : "Picking a new portrait…";
          cx.notify();
          const args = ["pet-random", ...excluded];
          if (!role) args.push("--previous-face", shared(FACE) ?? "Normal");
          last = await this.api(args);
          excluded.add(last.id);
          if (role) picks[role.id] = last.id;
          if (last.fallback) reused++;
        }
        await this.reloadNow();
        if (roles.length) setShared(ROLE_SPRITES, picks);
        else {
          this.selectPortrait(this.species().find(s => s.id === last.id), last.face);
          this.tab = "faces";
        }
        this.previewSpecies = last.id;
        this.petMove = this.petDir = null;
        if (roles.length) this.petFace = null;
        this.randomResult = reused ? `Updated. ${reused} used an installed sprite because a new download was unavailable.` : "Pokémon updated.";
      } catch (e) {
        this.randomResult = String(e.message ?? e);
      } finally {
        this.randomizing = false;
        cx.notify();
      }
    });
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
      if (this.adding || this.randomizing) return;
      const installed = this.species().find(x => x.id === r.id);
      if (installed) { this.selectPortrait(installed, shared(FACE)); cx.notify(); return; }
      this.adding = r.id; this.addError = ""; cx.notify();
      cx.spawn(async cx => {
        try {
          await this.api(["pet-add", r.id]);
          r.built = true;
          await this.reloadNow();
          this.selectPortrait(this.species().find(x => x.id === r.id), shared(FACE));
        }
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
    const roles = (this.data.roles ?? []).filter(r => r.pokemon);
    const selectedRole = roles.find(r => r.id === props()?.role);
    const sp = all.find(s => s.id === (this.previewSpecies ?? props()?.species)) ?? this.currentSpecies();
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
    const pick = name => (_e, cx) => {
      if (isMoves) { this.petMove = name; this.petDir = null; }
      else this.selectPortrait(sp, name);
      cx.notify();
    };
    const chooseSpecies = x => (_e, cx) => {
      this.selectPortrait(x, shared(FACE));
      this.petMove = this.petDir = null;
      cx.notify();
    };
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
        .children(dirs.map(d => this.button(`pet-dir-${d}`, nice(d), (_e, cx) => { this.petDir = d; cx.notify(); }, d === dir)))));
    return v_flex().size_full().p(22).gap(14).bg(t.popover).text_color(t.foreground)
      .child(h_flex().flex_none().items_center().gap(12)
        .child(v_flex().flex_1().gap(2).child(text("Team move library", 18).font_semibold())
          .child(text("Browse sprites and expressions for Grove and its agents.", 11.5, t.dim)))
        .child(sizeToggle)
        .child(this.button("pet-close", "Done", () => closeOverlay(props().overlay), true)))
      .child(h_flex().flex_none().gap(6).flex_wrap()
        .child(this.button("pet-random-portrait", "Randomize portrait", (_e, cx) => this.randomizeCompanions([], cx)))
        .when(roles.length > 0, e => e.child(this.button("pet-random-team", "Randomize team", (_e, cx) => this.randomizeCompanions(roles, cx))))
        .when(Boolean(selectedRole), e => e.child(this.button("pet-random-role", `Randomize ${nice(selectedRole.pokemon)}`, (_e, cx) => this.randomizeCompanions([selectedRole], cx)))))
      .when(Boolean(this.randomResult), e => e.child(text(this.randomResult, 11, t.muted)))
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

  terminalHeader() {
    const t = theme(), address = props().terminal;
    const chats = live(), chat = chats.find(c => c.address === address);
    const role = roleHolders(this.data.roles, chats)[address];
    const account = chat && this.data.accounts?.find(a => a.id === label(chat, "account"));
    const name = role ? agentTitle(chat, role)
      : chat ? `${account?.provider === "claude" ? "Claude" : "Codex"} - ${chatTitle(chat)}` : address;
    return h_flex().h_full().px(9).gap(8).items_center().bg(t.raised).text_color(t.foreground)
      .child(div().size(6).rounded(3).bg(stateColor(chatState(chat ?? {}))).flex_none())
      .child(text(name, 11.5).font_semibold().flex_1().truncate().tooltip(name))
      .child(text(account?.name ?? "", 10, t.dim).flex_none())
      .child(text(address, 10, t.dim).flex_none());
  }

  render(cx) {
    this.data = shared(DATA) ?? this.data;
    colorAccounts = this.data?.accounts ?? [];   // reuse this render's snapshot; rereading it per row exceeds the native render budget
    const view = props()?.view ?? "sidebar";
    if (view === "terminal-header") return this.terminalHeader();
    if (view === "conversation") return this.conversationView(cx);
    const content = view === "edit" ? this.editor(cx) : view === "menu" ? this.menuView(cx) : view === "pet-library" ? this.petLibrary(cx) : view === "project-pet" ? this.projectPetPicker(cx) : view === "split-bar" ? this.splitBar() : view === "layout-bar" ? this.layoutBar() : view === "split-picker" ? this.splitPicker(cx) : view === "dashboard" ? this.dashboard(cx) : view === "stats" ? this.statsView(cx) : view === "nickname" ? this.nicknameView() : view === "layouts" ? this.layoutsView(cx) : view === "chat-browser" ? this.chatBrowser(cx) : view === "deliverables" ? this.deliverablesView(cx) : view === "images" ? this.imagesView(cx) : this.sidebar(cx);
    return content.id(`grove-${view}`).on_size_change((size, cx) => {
      if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); }
    });
  }
}
