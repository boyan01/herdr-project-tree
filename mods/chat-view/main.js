// The Chat view: the shown terminal's agent as a conversation, beside its TUI in
// `main-stack`. Laid out after alma's herdr chat (https://github.com/yetone/alma).
// source.js reads and acts, turns.js groups, prompt.js reads the question on screen,
// parts.js draws the small things; this file holds the state and the page.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { spaces, panes, terminals, focused, run, theme, layout, window, checking, notify, openOverlay, home, pickFiles, settings } from "herdr";
import * as source from "./source.js";
import { parsePrompt, samePrompt, isSameQuestion, isFreeText, rowOfOption, stepsTo, moveKeys } from "./prompt.js";
import { rows, merge, stepsSummary, toolIcon, toolKind, toolName, toolSummary, shorten, elapsed, modelName, tokens, turns, turnStart, userText, sender, isAsk, guess, imagePaths, pieces, plainFences } from "./turns.js";
import { icon, spinner, mono, toolDetail, todoList, picture } from "./parts.js";

const WIDTH = 780;
const PAGE = 60;
const OLDER = 200; // messages kept read ahead of the ones drawn
const ROWS = 40; // rows drawn at first, and added each time the top comes near
const MOST = 120; // rows left drawn at the end: a redraw takes about 0.15 ms each, and Herdr stops long ones
const LIVE_TAIL = 4;
const FONT = ".SystemUIFont"; // the app's own has no bold: **emphasis** would not show
const TURNS = 80; // of the person's messages, read ahead for the lines at the side
const MOVE = 220; // ms, for what stands above the composer to open or close
const RAIL = 300, GAP = 9; // the height those lines take at most, and each of them
const STRIP = 6; // pictures shown under folded steps
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const IMAGE_ROUTE = "/api/herdr/image/"; // how chat-helper names a session's own pictures
const NAMES = { claude: "Claude", codex: "Codex", pi: "Pi", agy: "Antigravity" };

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function activePane() {
  const tab = spaces().find((s) => s.active)?.tabs.find((x) => x.active);
  const mine = panes().filter((p) => p.tab === tab?.id), f = focused();
  return mine.find((p) => p.pane === f?.pane) ?? mine.find((p) => p.focused) ?? mine[0] ?? null;
}

const visible = () => window()?.visible !== false && find(layout(), "main-stack")?.active === "main-chat";
const chatPane = () => {
  const p = activePane();
  return p?.terminal && p.program?.agent ? p : null;
};
const showTerminal = () => run("layout.select", { stack: "main-stack", child: "main" });
const words = (e) => String(e?.message ?? e);
const squash = (s) => (s ?? "").replace(/\s+/g, " ").trim();
const base = (path) => path.split("/").pop();

/** The row with this id. A run of steps is named after its first, which older messages can change. */
const place = (groups, id) => (id ? groups.findIndex((r) => r.id === id || r.items?.some((it) => `steps-${it.id}` === id)) : -1);

/** One terminal's conversation; kept while the window is open so coming back is instant. */
const newChat = () => ({
  session: null, items: [], start: 0, end: 0, size: 0, images: "", queued: [], todos: [], settings: null,
  phase: "loading", error: null, older: false, from: null, to: null, named: new Map(), open: new Map(), draft: "", files: [], sending: [], todoOpen: false,
});

export default class ChatView extends View {
  init(_props, cx) {
    this.chats = new Map();
    this.terminal = null;
    this.chat = newChat();
    this.turn = 0; // bumped to end the follow loop under way
    this.prompt = null;
    this.answering = null;
    this.stopping = 0;
    this.commands = { key: "", list: [] };
    this.pick = 0;
    this.copied = null;
    this.scroll = ScrollHandle.new();
    this.rowCount = 0;
    this.settling = 0;
    this.groups = []; // rows(); drawn from `first` up to `last`, with `above` messages before
    this.first = this.last = this.above = 0;
    this.grouped = {}; // what `groups` and `marks` were made from
    this.marks = []; // turns(), one line each at the side
    this.railAt = Infinity; // the first line shown of them
    this.panel = { kind: null, was: null, at: 0 }; // what stands above the composer: "question", "working" or nothing
    this.sizes = {}; // the heights of what can stand there
    this.slot = null; // the height they are given; null until first known
    this.seen = null; // the terminal and turn last marked as looked at
    this.hold = null; // while that moves: {height, free, until}, see lift()
    this.status = null;
    this.heights = new Map(); // row id -> its height, once drawn
    this.guesses = new Map(); // row id -> guess() of it, until then
    this.pivot = null; // the id of the row the drawn ones are laid out from, see conversation()
    this.over = this.under = 0; // the room for all rows before it, and for it and all after
    this.keep = null; // where to scroll to in the next frame, from the pivot
    this.dragging = false; // a button is held: maybe on the scroll bar
    this.lastY = 0;
    this.mark = this.hovered = null; // the ids of the turn in view, and of the line pointed at
    this.scaled = new Map(); // "height path" -> source.scaled()
    this.toScale = [];
    this.scaling = 0;
    this.frames = 0;
    this.rest = Infinity; // where the last scroll to the end came to lie
    this.input = TextareaState.new({ placeholder: "Message…", rows: 1 });
    this.input.set_auto_grow(1, 9);
    this.input.on("change", (_e, cx) => { this.pick = 0; this.loadCommands(cx); cx.notify(); });
    this.input.on("submit", (e, cx) => { if (!e.shift) this.submit(cx, true, !e.secondary); });
    this.input.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.input.on("paste_other", (_e, cx) => this.pasteImage(cx));
    if (checking()) return;
    // The text area binds these keys itself, so on_key_down never hears them.
    cx.bind_keys(["up", "down", "tab"].map((key) => ({ keystroke: key, action: `chat-slash-${key}`, context: "ChatSlash > Input" })));
    cx.spawn(() => source.preparePictures());
    cx.timer.every(1000, (cx) => this.tick(cx));
    // Reads what the app already has in memory, so often is cheap; switching waits for it.
    cx.timer.every(100, (cx) => { this.sync(cx); this.settleDock(cx); this.markSeen(cx); this.extend(cx); this.markTurn(cx); this.scaleSome(cx); });
  }

  // ---- which conversation, and following it ----

  sync(cx) {
    const p = visible() ? chatPane() : null, terminal = p?.terminal ?? null;
    if (terminal === this.following) return;
    this.following = terminal;
    const turn = ++this.turn;
    if (!terminal) return;
    if (terminal !== this.terminal) {
      this.chat.draft = this.input.value();
      this.terminal = terminal;
      if (!this.chats.has(terminal)) this.chats.set(terminal, newChat());
      this.chat = this.chats.get(terminal);
      this.input.set_value(this.chat.draft);
      this.prompt = this.answering = this.mark = this.hovered = this.slot = this.hold = null;
      this.panel = { kind: null, was: null, at: 0 };
      this.sizes = {};
      this.heights.clear();
      this.guesses.clear();
      this.pivot = this.keep = null;
      this.railAt = Infinity;
      this.stopping = 0;
      this.toBottom(cx, true);
      const there = new Set(terminals().map((x) => x.address));
      for (const [id, chat] of this.chats) if (id !== terminal && !there.has(id) && !chat.draft) this.chats.delete(id);
    } else if (this.stuck()) this.toBottom(cx, true); // back from the terminal: where it was left
    cx.spawn((cx) => this.follow(cx, terminal, this.chat, turn));
  }

  async follow(cx, terminal, chat, turn) {
    const live = () => turn === this.turn;
    let located = 0;
    while (live()) {
      try {
        if (terminal.includes("/")) throw new Error("Chat reads session files on this computer only. Use the terminal for agents on other machines.");
        if (!chat.session?.path || Date.now() - located > 10000) {
          const s = await source.locate(terminal);
          located = Date.now();
          if (!live()) return;
          if (s.path !== chat.session?.path) Object.assign(chat, { session: s, from: null, to: null, items: [], start: 0, end: 0, size: 0, queued: [], todos: [], settings: null });
        }
        if (!chat.session.path) {
          Object.assign(chat, { phase: "empty", error: null });
          cx.notify();
          await cx.sleep(1500);
          continue;
        }
        const got = await source.read(chat.session, chat.size ? { limit: PAGE, since: chat.end, size: chat.size, wait: 8 } : { limit: PAGE });
        if (!live()) return;
        if (got.unchanged) continue;
        const first = chat.phase !== "ready", stick = first || this.stuck();
        if (got.reset) Object.assign(chat, { items: got.page.items, start: got.page.start });
        else chat.items = merge(chat.items, got.page.items);
        Object.assign(chat, { end: got.page.end, size: got.size, images: got.images, queued: got.queued, todos: got.todos, settings: got.settings, phase: "ready", error: null });
        this.settleSent(chat);
        this.findPictures(cx, chat, got.page.items);
        if (stick) this.toBottom(cx, first);
        cx.notify();
      } catch (e) {
        if (!live()) return;
        chat.error = words(e);
        chat.phase = chat.items.length ? "ready" : "failed";
        chat.size = 0; // read it whole again
        cx.notify();
        await cx.sleep(3000);
      }
    }
  }

  tick(cx) {
    const p = visible() ? chatPane() : null;
    if (!p) return;
    if (!this.atBottom() && this.stuck()) this.toBottom(cx);
    if (this.chat.sending.length) this.settleSent(this.chat), cx.notify();
    if (p.status === "blocked") this.readPrompt(cx);
    else if (this.prompt) { this.prompt = null; cx.notify(); }
    if (p.status === "working") cx.notify(); // the clock
    else this.stopping = 0;
  }

  // Herdr counts an agent as looked at only when its terminal shows; its chat does as well.
  markSeen(cx) {
    if (!this.following || this.chat.phase !== "ready" || chatPane()?.status !== "done" || !window()?.active) return;
    const turn = terminals().find((x) => x.address === this.following)?.turn, mark = `${this.following} ${turn}`;
    if (turn === undefined || mark === this.seen) return;
    this.seen = mark;
    cx.spawn(() => source.seen(this.following, turn).catch((e) => console.error("mark seen", e)));
  }

  // Everything is there to scroll to, but only the rows around are drawn: more come at the
  // end that is near, from messages read ahead, and those far off at the other end go.
  extend(cx) {
    const chat = this.chat, { groups, first, last } = this;
    if (!this.following || chat.phase !== "ready" || this.hidden) return;
    if (!this.dragging && chat.start > 0 && !chat.older && (this.above < OLDER || this.marks.length < TURNS)) this.loadOlder(cx, chat);
    const { height } = this.scroll.viewport_size(), { y } = this.scroll.offset(), resting = y === this.lastY;
    if (!height || !groups.length || this.keep !== null) return;
    const p = place(groups, this.pivot);
    if (this.dragging) this.ease(p, y, height, cx);
    else this.lastY = y;
    const top = this.over - this.span(first, p), end = this.over + this.span(p, last);
    const ahead = height * (this.dragging ? 1 : 2); // fewer rows are drawn sooner
    if ((first > 0 && y < top - height) || (last < groups.length && y > end)) this.drawAt(y, top, end, cx);
    else if ((first > 0 && y < top + ahead) || (last < groups.length && y + height > end - ahead)) this.drawAround(p, y - this.over, cx);
    else if (last - first > MOST && this.atBottom()) {
      chat.from = null; // back at the end: draw little again
      this.toBottom(cx);
    } else if (!this.dragging && (resting || top < height * 2)) this.trueUp(p, y, cx);
  }

  tall(r) {
    if (!this.heights.has(r.id) && !this.guesses.has(r.id)) this.guesses.set(r.id, guess(r));
    return this.heights.get(r.id) ?? this.guesses.get(r.id);
  }

  /** The height of the rows from..to. */
  span(from, to) {
    let sum = 0;
    for (let i = from; i < to; i++) sum += this.tall(this.groups[i]);
    return sum;
  }

  // Heights turned out other than guessed, or older messages came: the room is set right,
  // what is in view staying where it is. Not under a drag, which counts on the room as it is.
  trueUp(p, y, cx) {
    const over = this.span(0, p), under = this.span(p, this.groups.length), by = over - this.over;
    if (Math.abs(by) < 1 && Math.abs(under - this.under) < 1) return;
    if (Math.abs(by) >= 1) {
      this.keep = y - this.over;
      this.rest += by;
      this.over = over;
    }
    this.under = under;
    cx.notify();
  }

  // Under a drag, what the guesses were off by goes a little with every move, as a share of the
  // way left to that end: the chat's first and last rows meet the ends of the bar.
  ease(p, y, height, cx) {
    const by = y - this.lastY, { over, under } = this;
    const off = by < 0 ? over - this.span(0, p) : under - this.span(p, this.groups.length);
    const shift = off * by / Math.max(1, Math.abs(by), by < 0 ? this.lastY : over + under - height - this.lastY);
    if (Math.abs(shift) < 4 && Math.abs(off) >= 4 && y > 0) return; // wait for more of a move
    this.lastY = y;
    this.over += shift;
    this.under -= shift;
    if (shift) cx.notify();
  }

  /** Draws the rows in view and some screens of them before and after; the view is at `y` from row `p`. */
  drawAround(p, y, cx) {
    const { groups } = this, { height } = this.scroll.viewport_size(), more = height * (this.dragging ? 2 : 4);
    let from = p, to, at = 0; // where `from`, then `to`, begins
    while (from > 0 && at > y - more) at -= this.tall(groups[--from]);
    while (from < groups.length - 1 && at + this.tall(groups[from]) < y - more) at += this.tall(groups[from++]);
    for (to = from; to < groups.length && at < y + height + more; to++) at += this.tall(groups[to]);
    this.between(from, Math.max(to, from + 1));
    cx.notify();
  }

  /** Draws the rows around `y`, far from those drawn from `top` to `end`: found by its share of the room there. */
  drawAt(y, top, end, cx) {
    const { groups, first, last } = this, all = this.over + this.under, before = y < top;
    const from = before ? 0 : last, to = before ? first : groups.length, room = before ? top : all - end;
    let left = (before ? y : y - end) * this.span(from, to) / Math.max(1, room), i = from;
    while (i < to - 1 && left > this.tall(groups[i])) left -= this.tall(groups[i++]);
    this.pivot = groups[i].id;
    this.over = Math.max(0, y - left);
    this.under = all - this.over;
    this.drawAround(i, left, cx);
  }

  between(from, to) {
    this.chat.from = this.groups[Math.max(0, from)].id;
    this.chat.to = to < this.groups.length ? this.groups[to - 1].id : null; // null: to the end, and what comes
  }

  // ---- the lines at the side, one per message of the person's ----

  markTurn(cx) {
    if (!this.following || this.hidden) return;
    const line = this.atBottom() ? Infinity : this.scroll.offset().y + 60;
    let top = this.over - this.span(this.first, Math.max(this.first, place(this.groups, this.pivot))), mark = null;
    for (const [i, r] of this.groups.entries()) {
      if (top > line || i >= this.last) break;
      if (r.item?.kind === "user" && !sender(r.item.text)) mark = r.id;
      if (i >= this.first) top += this.tall(r);
    }
    if (mark !== this.mark) { this.mark = mark; cx.notify(); }
  }

  jump(id, cx) {
    const at = place(this.groups, id);
    if (at < 0) return;
    if (at < this.first || at >= this.last) this.between(at - ROWS / 2, at + ROWS);
    const mine = ++this.settling; // ends a scroll to the end, too
    this.hidden = false;
    this.rest = Infinity;
    this.pivot = this.groups[at].id;
    this.over = this.span(0, at);
    this.under = this.span(at, this.groups.length);
    cx.spawn(async (cx) => { // more than once: near the end there may not be room enough until all has its height
      for (let i = 0; i < 6 && mine === this.settling; i++) {
        this.keep = 8;
        cx.notify();
        await cx.sleep(40);
      }
    });
  }

  loadOlder(cx, chat) {
    chat.older = true;
    const { session, start } = chat;
    cx.spawn(async (cx) => {
      try {
        const { page } = await source.read(session, { limit: OLDER, before: start });
        while (this.dragging) await cx.sleep(100); // more of them would shift the bar under the pointer
        if (chat.session === session && chat.start === start) {
          chat.items = merge(page.items, chat.items);
          chat.start = page.start;
          this.findPictures(cx, chat, page.items);
          cx.notify();
        }
      } catch (e) {
        console.warn("chat-view older", words(e));
        await cx.sleep(5000);
      }
      chat.older = false;
    });
  }

  // ---- scrolling ----

  atBottom() {
    const view = this.scroll.viewport_size(), all = this.scroll.content_size();
    return !this.chat.to && (!all.height || this.scroll.offset().y + view.height >= all.height - 60);
  }

  /** At the end, or left there: content may have grown below since, but nobody scrolled up. */
  stuck() { return this.atBottom() || this.scroll.offset().y >= this.rest - 2; }

  // Markdown takes a few frames to reach its height: keep to the end until it holds still.
  // Only frames drawn since count, or a slow one would pass for a settled one.
  toBottom(cx, hide = false) {
    const mine = ++this.settling;
    this.hidden = hide;
    if (this.chat.to) this.chat.from = this.chat.to = null;
    cx.spawn(async (cx) => {
      let height = -1, still = 0;
      for (let i = 0; i < 40 && still < 3 && mine === this.settling; i++) {
        if (this.rowCount) this.scroll.scroll_to_item(this.rowCount - 1);
        const frame = this.frames;
        cx.notify();
        await cx.sleep(25);
        if (this.frames === frame) continue;
        const now = this.scroll.content_size().height;
        still = now === height && this.atBottom() ? still + 1 : 0;
        height = now;
      }
      if (mine !== this.settling) return;
      this.hidden = false;
      this.rest = this.scroll.offset().y;
      cx.notify();
    });
  }

  // ---- acting ----

  failed(title, e) { notify({ title, body: words(e), level: "error" }); }

  // A sent message shows at once, until the session has it.
  settleSent(chat) {
    const said = [...chat.items.filter((it) => it.kind === "user"), ...chat.queued], working = chatPane()?.status === "working";
    chat.sending = chat.sending.filter((s) => {
      const got = said.find((it) => !s.before.has(it.id) && !(Date.parse(it.time) < s.at - 5000) && userText(it.text) === s.text);
      if (got) chat.sending.forEach((x) => x.before.add(got.id)); // the same words sent twice are two messages
      return !got && (working || Date.now() - s.at < 30000); // while it works, some agents only take a message later
    });
  }

  // A plain Enter has put its newline in by the time it is told; Cmd+Enter puts none.
  submit(cx, entered = false, newline = false) {
    const chat = this.chat, terminal = this.terminal;
    let text = this.input.value();
    if (newline) {
      const at = this.input.selected_range().start;
      if (text[at - 1] === "\n") text = text.slice(0, at - 1) + text.slice(at);
    }
    const picks = this.matches(text);
    if (entered && picks.length && picks[this.pick]?.name !== text.trim().slice(1)) return this.choose(picks[this.pick], cx);
    text = text.trim();
    const message = [...chat.files.map((f) => (/\s/.test(f) ? `"${f}"` : f)), text].filter(Boolean).join(" ");
    if (!message || !terminal) { if (entered) this.input.set_value(text); return; }
    if (chatPane()?.status === "blocked") {
      this.input.set_value(text);
      return notify({ title: `${this.agentName()} is waiting for an answer`, body: "Answer the question above first.", level: "info" });
    }
    const files = chat.files, sent = { text: message, at: Date.now(), before: new Set([...chat.items.filter((it) => it.kind === "user"), ...chat.queued].map((it) => it.id)) };
    if (!message.startsWith("/")) chat.sending.push(sent);
    chat.files = [];
    this.input.set_value("");
    this.toBottom(cx);
    cx.spawn(async (cx) => {
      try { await source.send(terminal, message); } catch (e) {
        chat.sending = chat.sending.filter((s) => s !== sent);
        chat.files = files;
        if (this.chat === chat && !this.input.value()) this.input.set_value(text);
        else if (!chat.draft) chat.draft = text;
        this.failed("Couldn't send the message", e);
      }
      cx.notify();
    });
  }

  stop(cx) {
    const terminal = this.terminal;
    this.stopping = Date.now();
    cx.notify();
    cx.spawn(async (cx) => {
      try { await source.interrupt(terminal); } catch (e) { this.stopping = 0; this.failed("Couldn't stop the agent", e); }
      cx.notify();
    });
  }

  copy(id, text, cx) {
    cx.write_to_clipboard(text);
    this.copied = id;
    cx.notify();
    cx.spawn(async (cx) => {
      await cx.sleep(1500);
      if (this.copied === id) { this.copied = null; cx.notify(); }
    });
  }

  attach(paths, cx) {
    const chat = this.chat;
    cx.spawn(async (cx) => {
      await source.linkPictures(paths.filter((p) => IMAGE.test(p)));
      chat.files = [...new Set([...chat.files, ...paths])];
      cx.notify();
    });
  }

  pasteImage(cx) {
    cx.spawn(async (cx) => {
      try { const path = await source.clipboardImage(); if (path) this.attach([path], cx); } catch (e) { this.failed("Couldn't paste the image", e); }
    });
  }

  // ---- the "/" list ----

  loadCommands(cx) {
    const agent = this.chat.session?.agent, cwd = activePane()?.cwd ?? "", key = `${agent}:${cwd}`;
    if (!agent || !this.input.value().startsWith("/") || this.commands.key === key) return;
    this.commands = { key, list: [] };
    cx.spawn(async (cx) => {
      try { this.commands = { key, list: await source.commands(agent, cwd) }; } catch (e) { console.warn("chat-view commands", words(e)); }
      cx.notify();
    });
  }

  matches(text = this.input.value()) {
    const q = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase();
    if (q === undefined) return [];
    const starts = this.commands.list.filter((c) => c.name.toLowerCase().startsWith(q));
    return [...starts, ...this.commands.list.filter((c) => !starts.includes(c) && c.name.toLowerCase().includes(q))].slice(0, 8);
  }

  choose(command, cx) {
    this.input.set_value(`/${command.name} `);
    const end = command.name.length + 2;
    this.input.set_selected_range({ start: end, end });
    this.input.focus();
    cx.notify();
  }

  // ---- the question on screen ----

  readPrompt(cx) {
    if (this.reading) return;
    this.reading = true;
    const terminal = this.terminal;
    cx.spawn(async (cx) => {
      try {
        const next = parsePrompt(await source.screen(terminal));
        if (terminal === this.terminal && !samePrompt(next, this.prompt)) {
          this.prompt = next;
        }
      } catch (e) { console.warn("chat-view prompt", words(e)); }
      this.reading = false;
      cx.notify();
    });
  }

  // The screen is read again first: an answer goes only to the question it was meant for.
  answer(cx, id, seen, keysFor, typed) {
    if (this.answering) return;
    this.answering = id;
    const terminal = this.terminal;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const now = parsePrompt(await source.screen(terminal));
        if (!now || !isSameQuestion(now, seen)) notify({ title: "The question changed", body: "Nothing was sent.", level: "info" });
        else {
          const steps = keysFor(now);
          if (!steps.length) throw new Error("The choice isn't on the screen any more. Nothing was sent.");
          for (const step of steps) {
            if (step.text !== undefined) await source.send(terminal, step.text, true);
            else if (step.length) await source.keys(terminal, step);
            await cx.sleep(200);
          }
          if (typed && terminal === this.terminal && this.input.value().trim() === typed) this.input.set_value("");
        }
      } catch (e) { this.failed("Couldn't answer", e); }
      this.answering = null;
      if (terminal === this.terminal) this.readPrompt(cx);
      cx.notify();
    });
  }

  chooseOption(cx, seen, i) {
    const typed = this.input.value().trim();
    if (isFreeText(seen, i)) {
      if (seen.submit) return showTerminal(); // typed into a form: easier there
      if (!typed) {
        this.input.focus();
        return notify({ title: "Type your answer below", body: "Then pick this choice again to send it.", level: "info" });
      }
      return this.answer(cx, i, seen, (p) => {
        const n = stepsTo(p, rowOfOption(p, i));
        return n === null ? [] : [moveKeys(n), { text: typed }];
      }, typed);
    }
    this.answer(cx, i, seen, (p) => {
      if (p.options[i].keys?.length) return p.options[i].keys;
      const n = stepsTo(p, rowOfOption(p, i));
      return [n === null ? [p.options[i].number] : [...moveKeys(n), "enter"]];
    });
  }

  // ---- drawing: the conversation ----

  agentName() { return NAMES[this.chat.session?.agent] ?? chatPane()?.program.name ?? "the agent"; }

  isOpen(id, byDefault = false) { return this.chat.open.get(id) ?? byDefault; }
  // What was opened stays put, even when it pushes the end out of sight.
  toggle(id, now, cx) {
    this.chat.open.set(id, !now);
    this.settling++;
    this.hidden = false;
    this.rest = Infinity;
    cx.notify();
  }

  row(id, child, gap = 18) {
    return div().id(id).flex_none().w_full().px(24).pt(gap).child(div().w_full().max_w(WIDTH).mx_auto().child(child));
  }

  markdown(t, id, text, size = 13.8, color = t.foreground) {
    const view = (key, source) => TextView.markdown(key, plainFences(source)).selectable(true).raw_html(false), parts = pieces(text);
    const box = v_flex().w_full().gap(10).text_size(size).line_height(1.65).text_color(color);
    if (parts.length < 2 && parts[0]?.kind !== "code" && parts[0]?.kind !== "table") return box.child(view(id, text));
    return box.children(parts.map((p, i) => (p.kind === "text" ? div().w_full().child(view(`${id}-${i}`, p.source)) : this.copyable(t, `${id}-${i}`, p.copy, view(`${id}-${i}`, p.source), p.lang))));
  }

  /** `child` with a button to copy `text`, shown while the pointer is on it. */
  copyable(t, id, text, child, lang) {
    const done = this.copied === id, shown = done || this.pointed === id;
    return div().id(`${id}-box`).relative().w_full()
      .on_hover((on, cx) => { if (on) this.pointed = id; else if (this.pointed === id) this.pointed = null; cx.notify(); })
      .child(child)
      .child(h_flex().absolute().top(6).right(6).gap(7).items_center().text_size(11).line_height(1).text_color(t.muted).opacity(shown ? 1 : 0).transition("opacity", { duration: 150, easing: "ease-out" })
        .when(Boolean(lang), (el) => el.child(div().child(lang)))
        .child(h_flex().id(`${id}-copy`).size(24).items_center().justify_center().rounded(7).bg(t.raised).border_1().border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(done ? "Copied" : "Copy")
          .on_click((_e, cx) => { cx.stop_propagation(); this.copy(id, text, cx); }).child(icon(done ? "check" : "copy", 12, done ? t.done : t.muted))));
  }

  // Pictures a message names by path are shown with it, once known to exist. One named
  // again may have been made, or made anew, since.
  findPictures(cx, chat, items) {
    const paths = [...new Set(items.flatMap((it) => (it.kind === "user" || it.kind === "assistant" ? imagePaths(it.text) : [])))];
    if (!paths.length) return;
    const full = (p) => p.replace(/^~/, home());
    cx.spawn(async (cx) => {
      const found = new Set(await source.linkPictures(paths.map(full)));
      const stick = this.stuck();
      paths.forEach((p) => found.has(full(p)) && chat.named.set(p, full(p)));
      for (const key of this.scaled.keys()) {
        const [, height, path] = /^(\d+) (.+)$/s.exec(key);
        if (found.has(path)) this.toScale.push({ key, path, height: Number(height) });
      }
      if (chat === this.chat && stick) this.toBottom(cx);
      cx.notify();
    });
  }

  picturesOf(it) {
    const own = (it.tool?.result_images ?? it.images ?? []).map((im) => this.localImage(im.url));
    const named = it.kind === "tool" || it.tool ? [] : imagePaths(it.text).map((p) => this.chat.named.get(p));
    return [...new Set([...own, ...named].filter(Boolean))];
  }

  picture(id, path, height) {
    const key = `${height} ${path}`;
    if (!this.scaled.has(key)) this.scaled.set(key, null), this.toScale.push({ key, path, height });
    return picture(id, this.scaled.get(key), height, WIDTH - 60, () => {
      const all = [...new Set(this.chat.items.flatMap((it) => this.picturesOf(it)))], index = all.indexOf(path);
      const images = (index < 0 ? [path] : all).map((p) => ({ path: p, draw: source.drawn(p) }));
      openOverlay({ mod: "image-view", kind: "dialog", frame: "none", width: 0.94, height: 0.92, props: { images, index: Math.max(0, index) } });
    });
  }

  // Asked for while drawing, made after: a few at a time, the latest messages' first.
  scaleSome(cx) {
    while (this.scaling < 4 && this.toScale.length) {
      const { key, path, height } = this.toScale.pop();
      this.scaling++;
      cx.spawn(async (cx) => {
        try { this.scaled.set(key, await source.scaled(path, height)); } catch (e) {
          console.warn("chat-view picture", path, words(e));
          this.scaled.set(key, { draw: source.drawn(path), width: 1500, height: 1000 }); // the app may still know the format
        }
        this.scaling--;
        cx.notify();
      });
    }
  }

  strip(id, paths, height) {
    return h_flex().w_full().flex_wrap().gap(8).children(paths.map((p, i) => this.picture(`${id}-img${i}`, p, height)));
  }

  localImage(url) {
    return url.startsWith(IMAGE_ROUTE) ? `${this.chat.images}/${url.slice(IMAGE_ROUTE.length)}` : null;
  }

  user(t, id, item, note) {
    const pictures = this.picturesOf(item);
    // Attached files are sent as paths before the text: the picture says it already.
    const whole = userText(item.text).split(/(?<=\s)/).reduce((out, w) => (out || !this.chat.named.get(w.trim()) ? out + w : out), "");
    const short = shorten(whole), all = this.isOpen(`${id}-all`), text = short && !all ? short : whole;
    return v_flex().w_full().items_end().gap(5).pl(48)
      .children(pictures.map((p, i) => this.picture(`${id}-img${i}`, p, 200)))
      .when(Boolean(text), (el) => el.child(div().id(`${id}-b`).max_w("100%").px(14).py(9).rounded(14).bg(t.raised).text_size(13.8).line_height(1.55).text_color(t.foreground)
        .child(TextView.markdown(`${id}-t`, text.replace(/([\\`*_{}[\]()#+\-.!|<>~&$])/g, "\\$1").replace(/https?:\\?\/\/\S+/g, (u) => `<${u.replace(/\\(.)/g, "$1")}>`).replace(/\n/g, "\\\n")).selectable(true))
        .when(Boolean(short), (x) => x.child(div().id(`${id}-all`).pt(4).text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => this.toggle(`${id}-all`, all, cx)).child(all ? "Show less" : "Show all")))))
      .when(Boolean(note), (el) => el.child(h_flex().gap(4).items_center().text_size(11).text_color(t.muted).child(icon(note.startsWith("From") ? "terminal" : "clock", 10, t.dim)).child(note)));
  }

  /** @param {any} t @param {string} id @param {boolean} open @param {string} label @param {{lead?: any, tail?: any, size?: number}} [more] */
  fold(t, id, open, label, { lead, tail, size = 13 } = {}) {
    return h_flex().id(id).max_w("100%").gap(6).items_center().cursor_pointer().text_size(size).text_color(t.muted)
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => this.toggle(id, open, cx))
      .when(Boolean(lead), (el) => el.child(lead))
      .child(div().min_w(0).truncate().child(label))
      .when(Boolean(tail), (el) => el.child(div().flex_none().text_color(t.muted).child(tail)))
      .child(icon(open ? "chevron-down" : "chevron-right", 11, t.dim));
  }

  tool(t, tool) {
    const id = `tool-${tool.id}`, open = this.isOpen(id);
    const pictures = this.picturesOf({ tool });
    const state = !tool.done ? spinner(12, t.muted) : tool.is_error ? icon("circle-alert", 12, t.blocked) : icon("check", 12, t.dim);
    return v_flex().w_full()
      .child(h_flex().id(id).w_full().h(26).px(7).gap(7).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.toggle(id, open, cx))
        .child(icon(toolIcon(tool.name), 12, t.dim))
        .child(div().flex_none().text_size(12.5).font_medium().text_color(tool.is_error ? t.blocked : t.muted).child(toolName(tool.name)))
        .child(div().flex_1().min_w(0).truncate().font_family(mono()).text_size(11.5).text_color(t.muted).child(toolSummary(tool)))
        .child(state))
      .when(open, (el) => el.child(div().w_full().pl(26).pr(7).pt(3).pb(6).child(toolDetail(t, id, tool, (key, text, child) => this.copyable(t, key, text, child)))))
      .when(pictures.length > 0, (el) => el.child(div().w_full().pl(26).py(4).child(this.strip(id, pictures, 160))));
  }

  thought(t, it, live, inset = 0) {
    const id = `think-${it.id}`, open = this.isOpen(id, live);
    return v_flex().w_full().px(inset).gap(4)
      .child(h_flex().child(this.fold(t, id, open, live ? "Thinking" : "Thought", { size: 12 })))
      .when(open, (el) => el.child(this.markdown(t, `${id}-md`, it.text ?? "", 12.5, t.muted)));
  }

  steps(t, group, live) {
    const { id, items, tools } = group, open = this.isOpen(id), last = items.at(-1);
    const thinking = live && last.kind === "thinking";
    if (!tools.length) return v_flex().w_full().gap(8).children(items.map((it) => this.thought(t, it, thinking && it === last)));
    const shown = open ? items : live ? items.slice(-LIVE_TAIL) : [];
    const failed = tools.some((x) => x.is_error), pictures = shown.length ? [] : items.flatMap((it) => (it.tool ? this.picturesOf(it) : []));
    return v_flex().w_full()
      .child(h_flex().w_full().child(this.fold(t, id, open, stepsSummary(tools), {
        lead: live ? spinner(12, t.working) : failed ? icon("circle-alert", 12, t.dim) : null,
        tail: !live && group.seconds ? elapsed(group.seconds) : null,
      })))
      .when(pictures.length > 0, (el) => el.child(v_flex().w_full().pt(8).gap(6).child(this.strip(id, pictures.slice(0, STRIP), 120))
        .when(pictures.length > STRIP, (x) => x.child(div().text_size(11.5).text_color(t.muted).child(`${pictures.length - STRIP} more images inside`)))))
      .when(shown.length > 0, (el) => el.child(v_flex().w_full().mt(6).ml(5).pl(6).gap(3).border_l(1).border_color(t.border)
        .children(shown.map((it) => (it.kind === "thinking" ? this.thought(t, it, thinking && it === last, 7) : this.tool(t, it.tool))))));
  }

  // A line for something the agent was told or set going: a finished job, a teammate's word.
  event(t, id, name, text, title) {
    const open = this.isOpen(id), long = Boolean(text);
    return v_flex().w_full().rounded(10).border_1().border_color(t.border).overflow_hidden()
      .child(h_flex().id(id).w_full().px(11).py(8).gap(9).items_center()
        .when(long, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toggle(id, open, cx)))
        .child(icon(name, 13, t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12.8).text_color(t.foreground).child(title))
        .when(long, (el) => el.child(icon(open ? "chevron-down" : "chevron-right", 11, t.dim))))
      .when(open && long, (el) => el.child(div().w_full().px(12).pb(10).child(this.markdown(t, `${id}-md`, text, 12.8, t.muted))));
  }

  item(t, it) {
    const text = (it.text ?? "").trim(), id = `item-${it.id}`;
    if (it.kind === "user") return this.user(t, id, it, sender(it.text) ? `From ${sender(it.text)}` : it.queued ? "Sent while working" : null);
    if (it.kind === "assistant") {
      const pictures = this.picturesOf(it);
      return v_flex().w_full().gap(10).child(this.markdown(t, id, text)).when(pictures.length > 0, (el) => el.child(this.strip(id, pictures, 200)));
    }
    if (it.kind === "tool" && toolKind(it.tool.name) === "agent") {
      const { input = {}, result, done } = it.tool;
      return this.event(t, id, done ? "users" : "loader", [input.prompt, result].filter(Boolean).join("\n\n---\n\n"), input.description || it.tool.summary || "Subagent");
    }
    if (it.kind === "tool") return this.event(t, id, "message", it.tool.result, (it.tool.input?.questions ?? []).map((q) => q.question).join(" · ") || "Question");
    if (it.kind === "teammate") return this.event(t, id, "message", text, `Message from ${it.from || "a teammate"}`);
    if (it.kind === "recap") return this.event(t, id, "sparkles", text, "Recap");
    if (it.tool || text.includes("\n") || text.length > 90) return this.event(t, id, "layers", it.tool?.result || text, text.split("\n")[0]);
    const line = () => div().flex_1().h(1).bg(t.border);
    return h_flex().w_full().gap(10).items_center().text_size(11.5).text_color(t.muted).child(line()).child(div().max_w("70%").truncate().child(text)).child(line());
  }

  end(t, r) {
    const copied = this.copied === r.id, d = new Date(r.time), two = (n) => String(n).padStart(2, "0");
    return h_flex().w_full().gap(8).items_center().text_size(11.5).text_color(t.muted)
      .child(h_flex().id(`copy-${r.id}`).h(22).px(6).ml(-6).gap(5).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Copy the reply as Markdown").on_click((_e, cx) => this.copy(r.id, r.text, cx))
        .child(icon(copied ? "check" : "copy", 11, copied ? t.done : t.dim)).child(copied ? "Copied" : "Copy"))
      .when(Boolean(r.time), (el) => el.child(`${two(d.getHours())}:${two(d.getMinutes())}`))
      .when(r.seconds >= 10, (el) => el.child("·").child(`Worked for ${elapsed(r.seconds)}`));
  }

  conversation(t, working) {
    const chat = this.chat, out = [];
    const quiet = (id, child) => out.push(this.row(id, h_flex().w_full().gap(8).items_center().text_size(12.8).text_color(t.muted).child(child), 26));
    const asking = this.prompt && this.asking(); // shown as the card instead
    const made = this.grouped;
    if (made.items !== chat.items || made.asking !== asking || made.working !== working) {
      this.grouped = { items: chat.items, asking, working, groups: rows(asking ? chat.items.slice(0, -1) : chat.items, working) };
      this.marks = turns(chat.items);
    }
    const { groups } = this.grouped;
    let first = place(groups, chat.from);
    if (first < 0) first = Math.max(0, groups.length - ROWS);
    if (groups.length) chat.from = groups[first].id;
    const end = place(groups, chat.to), last = end < first ? groups.length : end + 1;
    if (last === groups.length) chat.to = null;
    Object.assign(this, { groups, first, last, above: groups.slice(0, first).reduce((n, r) => n + (r.items?.length ?? 1), 0) });
    if (!groups.length) this.pivot = null;
    else {
      let p = place(groups, this.pivot);
      if (p < 0) [p, this.over, this.under] = [first, this.span(0, first), this.span(first, groups.length)];
      const at = Math.max(first, Math.min(last - 1, p)), by = this.span(p, at) - this.span(at, p);
      this.over += by;
      this.under -= by;
      this.pivot = groups[at].id;
    }
    // Two boxes: rows before the pivot stand on the floor of the first, the others hang from the
    // ceiling of the second. The boxes keep their height while rows come, go and find theirs, so
    // nothing in view moves and the scroll bar stays under the pointer.
    const pivot = place(groups, this.pivot), before = v_flex().w_full().flex_none().justify_end().h(Math.max(0, this.over));
    const after = v_flex().w_full().flex_none().when(last < groups.length, (el) => el.h(Math.max(0, this.under)));
    for (let i = first; i < last; i++) {
      const r = groups[i], live = working && i === groups.length - 1;
      const body = r.type === "steps" ? this.steps(t, r, live) : r.type === "end" ? this.end(t, r) : this.item(t, r.item);
      (i < pivot ? before : after).child(this.row(`row-${r.id}`, body, r.type === "end" ? 8 : r.item?.kind === "user" ? 26 : 16).on_size_change((size) => { this.heights.set(r.id, size.height / (settings().zoom ?? 1)); }));
    }
    out.push(before, this.keeper(), after);
    if (!chat.to) this.latest(t, out, quiet);
    out.push(div().id("end-space").flex_none().h(20).w_full());
    this.rowCount = out.length;
    this.frames++;
    return out;
  }

  // An empty child as tall as the view, lying where the view is to be: scrolling to it goes
  // there in the same frame.
  keeper() {
    const { height } = this.scroll.viewport_size(), y = this.keep, el = div().id("keeper").flex_none().w(1);
    if (y === null) return el.h(0);
    this.keep = null;
    this.scroll.scroll_to_item(1);
    return el.h(height).mt(y).mb(-(height + y));
  }

  // What comes after the last message.
  latest(t, out, quiet) {
    const { chat } = this;
    chat.sending.forEach((s, i) => out.push(this.row(`sending-${i}`, this.user(t, `sending-${i}`, s, "Sending"))));
    chat.queued.forEach((q) => out.push(this.row(`queued-${q.id}`, this.user(t, `queued-${q.id}`, q, "Queued"))));
    if (chat.phase === "loading") quiet("loading", h_flex().gap(8).items_center().child(spinner(13, t.muted)).child("Loading conversation…"));
    if (chat.phase === "empty" && !chat.sending.length) quiet("empty", `No messages yet. Say something to ${this.agentName()} below.`);
    if (chat.error) quiet("error", div().w_full().text_color(t.blocked).child(chat.error));
  }

  // After alma's: longer lines are longer turns; pointed at, a line shows its message and the
  // reply, clicked, it goes there. Those that don't fit scroll, following the turn in view.
  rail(t) {
    const height = this.scroll.viewport_size().height, { marks } = this, room = Math.floor(Math.min(RAIL, height - 40) / GAP);
    if (marks.length < 3 || room < 3 || this.hidden) return [];
    const most = Math.max(0, marks.length - room), now = marks.findIndex((m) => m.id === this.mark), over = marks.findIndex((m) => m.id === this.hovered);
    if (over < 0 && now >= 0 && (now < this.railAt + 3 || now >= this.railAt + room - 3)) this.railAt = now - Math.floor(room / 2);
    const from = Math.round(this.railAt = Math.max(0, Math.min(most, this.railAt))), shown = marks.slice(from, from + room), top = (height - shown.length * GAP) / 2;
    const lines = v_flex().absolute().left(0).top(0).h_full().justify_center().child(v_flex().id("rail")
      .on_scroll_wheel((e, cx) => {
        if (!most) return;
        cx.stop_propagation();
        this.railAt = Math.max(0, Math.min(most, this.railAt - (e.delta_lines ? e.delta_lines.y : e.delta.y / GAP)));
        cx.notify();
      })
      .children(shown.map((m, i) => {
        const lit = from + i === over || from + i === now, edge = Math.min(from ? i : 3, from < most ? shown.length - 1 - i : 3); // fades where there is more
        return h_flex().id(`mark-${m.id}`).w(36).h(GAP).pl(9).items_center().cursor_pointer()
          .on_hover((on, cx) => { if (on) this.hovered = m.id; else if (this.hovered === m.id) this.hovered = null; cx.notify(); })
          .on_click((_e, cx) => this.jump(m.id, cx))
          .child(div().h(lit ? 2 : 1.5).w(5 + 14 * m.size + (lit ? 4 : 0)).rounded(1).bg(lit ? t.foreground : t.muted)
            .opacity((from + i === over ? 1 : lit ? 0.75 : 0.45) * Math.min(1, (edge + 1) / 4)));
      })));
    const m = marks[over];
    if (!m || over < from || over >= from + room) return [lines];
    return [lines, v_flex().absolute().left(38).top(Math.max(10, Math.min(height - 150, top + (over - from + 0.5) * GAP - 48))).w(360).px(14).py(11).gap(6).rounded(12).bg(t.raised).border_1().border_color(t.border).shadow_lg()
      .child(div().w_full().max_h(38).overflow_hidden().text_size(13).line_height(1.45).font_medium().text_color(t.foreground).child(m.text))
      .when(Boolean(m.reply), (el) => el.child(div().w_full().max_h(54).overflow_hidden().text_size(12.3).line_height(1.45).text_color(t.muted).child(m.reply)))];
  }

  // ---- drawing: above and in the composer ----

  card(t, id) { return v_flex().id(id).w_full().rounded(16).bg(t.surface).border_1().border_color(t.border); }

  smallButton(t, id, label, action, primary = false) {
    return h_flex().id(id).h(26).px(12).gap(6).flex_none().items_center().rounded(13).cursor_pointer().text_size(12).font_medium().border_1()
      .border_color(primary ? t.solid : t.border).bg(primary ? t.solid : t.surface).text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover))).on_click(action).child(label);
  }

  /** Which panel stands above the composer. A question waits a moment to be read, so as not to open empty. */
  wanted(pane) {
    if (pane.status !== "blocked") return pane.status === "working" ? "working" : null;
    if (this.prompt || Date.now() - this.blockedAt > 1500) return "question";
    return this.panel.kind;
  }

  // Tasks and a panel, in a drawer that opens and closes natively. A closing panel is
  // drawn until it is out of sight.
  drawer(t, pane) {
    const kind = this.wanted(pane), now = Date.now(), working = pane.status === "working";
    if (kind !== this.panel.kind) this.panel = { kind, was: this.panel.kind, at: now };
    if (this.prompt) this.asked = this.prompt;
    const leaving = !kind && now - this.panel.at < MOVE + 100 ? this.panel.was : null, shown = kind ?? leaving;
    // The terminal is in the id because a size is told once: sync() forgets the sizes, and the same element would not tell again.
    const part = (name, child, fades) => v_flex().id(`part-${this.terminal}-${name}`).flex_none().w_full().pb(8)
      .on_size_change((size, cx) => { this.sizes[name] = size.height / (settings().zoom ?? 1); cx.notify(); })
      .opacity(fades && (this.sizes[name] === undefined || name === leaving) ? 0 : 1).transition("opacity", { duration: MOVE, easing: "ease-out" }).child(child);
    const todos = this.todos(t, working), parts = [];
    if (todos) parts.push(part("todos", todos, true));
    else delete this.sizes.todos;
    if (shown) parts.push(part(shown, shown === "question" ? this.question(t, this.prompt ?? (leaving ? this.asked : null)) : this.workingBar(t), true));
    for (const name of ["question", "working"]) if (name !== shown) delete this.sizes[name];
    const height = (this.sizes.todos ?? 0) + (kind ? this.sizes[kind] ?? (this.panel.was ? this.slot ?? 0 : 0) : 0);
    this.lift(height);
    return v_flex().id(`drawer-${this.terminal}`).w_full().flex_none().overflow_hidden().h(height)
      .when(!this.hidden, (el) => el.transition("height", { duration: MOVE, easing: "ease-out" })).children(parts);
  }

  // The drawer's height goes from what it was to `height`. With the chat at its end, the list
  // must move with it: it lies on the drawer's edge, and until that has come to rest it is as
  // tall as the room at its largest, so its text only moves and is not laid out again.
  lift(height) {
    const was = this.slot;
    if (was === height) return;
    this.slot = height;
    if (was === null || this.hidden || !this.stuck()) return;
    const free = this.hold?.free ?? this.scroll.viewport_size().height + was;
    this.hold = { free, height: Math.max(this.hold?.height ?? 0, free - Math.min(was, height)), until: Date.now() + MOVE + 40 };
  }

  settleDock(cx) {
    const status = this.following ? chatPane()?.status ?? null : null;
    if (status !== this.status) {
      this.status = status;
      if (status === "blocked") { this.blockedAt = Date.now(); this.readPrompt(cx); }
      cx.notify();
    }
    if (this.hold && Date.now() > this.hold.until) {
      const end = this.stuck();
      this.hold = null;
      if (end) this.toBottom(cx);
      else cx.notify();
    } else if (!this.panel.kind && this.panel.was && Date.now() - this.panel.at > MOVE + 100) {
      this.panel.was = null; // gone
      cx.notify();
    }
  }

  workingBar(t) {
    const from = turnStart(this.chat.items), stopping = Date.now() - this.stopping < 6000;
    const now = this.chat.items.at(-1);
    const doing = !this.stuck() && now?.kind === "tool" && !now.tool.done ? toolSummary(now.tool) || toolName(now.tool.name) : "Working…"; // in sight, the step says it itself
    return h_flex().id("working").w_full().h(38).pl(14).pr(5).gap(9).items_center().rounded(19).bg(t.surface).border_1().border_color(t.border).text_size(12.8).text_color(t.foreground)
      .child(spinner(13, t.working))
      .child(div().id("doing").flex_1().min_w(0).truncate().loop("opacity", { from: 0.55, to: 1, period: 2000 }).child(stopping ? "Stopping…" : doing))
      .when(Boolean(from), (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(elapsed((Date.now() - from) / 1000))))
      .child(this.smallButton(t, "stop", h_flex().gap(6).items_center().child(div().size(7).rounded(1.5).bg(t.foreground)).child("Stop"), (_e, cx) => { if (!stopping) this.stop(cx); }));
  }

  todos(t, working) {
    const { todos, todoOpen } = this.chat, done = todos.filter((x) => x.status === "completed").length;
    if (!todos.length || done === todos.length) return null;
    const now = todos.find((x) => x.status === "in_progress") ?? todos.find((x) => x.status !== "completed");
    return this.card(t, "todos").overflow_hidden()
      .child(h_flex().id("todos-head").w_full().px(13).py(8).gap(8).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.chat.todoOpen = !todoOpen; cx.notify(); })
        .child(icon("list-checks", 13, t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(todoOpen ? "Tasks" : (working && now.activeForm) || now.content))
        .child(div().flex_none().text_size(11.5).text_color(t.muted).child(`${done}/${todos.length}`))
        .child(icon(todoOpen ? "chevron-down" : "chevron-right", 11, t.dim)))
      .when(todoOpen, (el) => el.child(div().id("todos-list").w_full().max_h(220).overflow_y_scrollbar().px(13).pb(10).child(todoList(t, "todo", todos, working))));
  }

  asking() {
    const last = this.chat.items.at(-1);
    return last && isAsk(last) && !last.tool.done ? last : null;
  }

  question(t, p) {
    // The session has what the screen leaves out of a question: each choice's description.
    const asked = this.asking()?.tool.input?.questions?.find((q) => p && squash(q.question) === squash(p.question));
    const about = (o) => asked?.options?.find((x) => x.label === o.label)?.description;
    const c = asked ? null : p?.context, command = c?.command ?? c?.raw;
    const box = this.card(t, "question").p(7).gap(6).border_color(/** @type {any} */ (t.blocked + "66"))
      .child(h_flex().w_full().h(24).pl(9).pr(2).gap(7).items_center().text_size(12).text_color(t.muted)
        .child(div().id("question-dot").size(7).flex_none().rounded(4).bg(t.blocked).loop("opacity", { from: 0.4, to: 1, period: 1600 }))
        .child(div().flex_1().min_w(0).truncate().child(`${this.agentName()} is waiting for you`))
        .child(h_flex().id("question-tui").h(24).px(7).gap(5).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(showTerminal).child(icon("terminal", 12, t.muted)).child("Terminal")));
    if (!p) {
      return box.child(h_flex().w_full().pl(9).pr(3).pb(3).gap(12).items_center()
        .child(div().flex_1().min_w(0).text_size(13).text_color(t.foreground).child("The question can't be read from the screen yet."))
        .child(this.smallButton(t, "question-open", "Open terminal", showTerminal, true)));
    }
    box.child(div().w_full().px(9).pb(2).text_size(14).line_height(1.45).font_semibold().text_color(t.foreground).child(p.question));
    if (c) {
      box.child(v_flex().w_full().px(9).pb(3).gap(6).text_size(12.3).text_color(t.muted)
        .when(Boolean(c.title), (el) => el.child(c.title))
        .children((c.detail ?? []).map((d) => div().child(d)))
        .when(Boolean(command), (el) => el.child(div().id("question-cmd").w_full().max_h(200).overflow_y_scrollbar().rounded(9).bg(t.background).border_1().border_color(t.border).px(11).py(9).font_family(mono()).text_size(12).line_height(1.5).text_color(t.foreground).child(command ?? "")))
        .children((c.notes ?? []).map((n) => h_flex().gap(6).items_start().child(div().pt(3).child(icon("alert", 11, t.blocked))).child(div().flex_1().min_w(0).child(n)))));
    }
    const chip = (o, i) => h_flex().size(20).flex_none().items_center().justify_center().rounded(6).border_1().border_color(o.selected ? t.muted : t.border).text_size(11.5).text_color(o.selected ? t.foreground : t.muted)
      .child(this.answering === i ? spinner(11, t.muted) : o.number);
    box.child(v_flex().id("question-options").w_full().max_h(290).overflow_y_scrollbar().gap(2).children(p.options.map((o, i) =>
      h_flex().id(`option-${i}`).w_full().flex_none().min_h(36).px(9).py(7).gap(10).items_center().rounded(10).cursor_pointer().text_size(13.5)
        .when(o.selected, (el) => el.bg(t.hover)).hover((s) => s.bg(t.selected)).when(this.answering !== null && this.answering !== i, (el) => el.opacity(0.5))
        .on_click((_e, cx) => this.chooseOption(cx, p, i))
        .child(chip(o, i))
        .when(o.checked !== null, (el) => el.child(icon(o.checked ? "square-check" : "square", 14, o.checked ? t.accent : t.muted)))
        .child(div().flex_1().min_w(0).text_color(t.foreground).child(o.label)
          .when(Boolean(about(o)), (el) => el.child(div().text_size(12).line_height(1.45).text_color(t.muted).child(about(o) ?? "")))))));
    if (p.submit) {
      box.child(h_flex().w_full().justify_end().px(3).pb(2).child(this.smallButton(t, "question-submit", p.submit.label, (_e, cx) => this.answer(cx, "submit", p, (now) => {
        const n = now.submit && stepsTo(now, now.submit.row);
        return typeof n === "number" ? [[...moveKeys(n), "enter"]] : [];
      }), true)));
    }
    return box;
  }

  slash(t) {
    const list = this.matches();
    if (!list.length) return null;
    return this.card(t, "slash").absolute().left(0).bottom("100%").mb(8).bg(t.popover).shadow_lg().p(5).children(list.map((c, i) =>
      h_flex().id(`slash-${c.name}`).w_full().h(30).px(9).gap(10).items_center().rounded(8).cursor_pointer()
        .when(i === this.pick, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.choose(c, cx))
        .child(div().flex_none().text_size(12.8).text_color(t.foreground).child(`/${c.name}`))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(c.description))));
  }

  step(by, cx) {
    const n = this.matches().length;
    this.pick = (this.pick + by + n) % n;
    cx.notify();
  }

  // The text, and under it a row with the rest: files, what the agent runs on, Send.
  composer(t, pane) {
    const { files, settings: s } = this.chat, ready = Boolean(this.input.value().trim() || files.length), branch = pane.branch ?? s?.gitBranch;
    const fact = (name, text) => h_flex().min_w(0).gap(5).items_center().child(icon(name, 11, t.dim)).child(div().min_w(0).truncate().child(text));
    return this.card(t, "composer").shadow_sm().when(this.focused, (el) => el.border_color(t.input)).when(this.matches().length > 0, (el) => el.key_context("ChatSlash")
      .on_action("chat-slash-up", (_e, cx) => this.step(-1, cx)).on_action("chat-slash-down", (_e, cx) => this.step(1, cx))
      .on_action("chat-slash-tab", (_e, cx) => this.choose(this.matches()[this.pick], cx))).on_drop((e, cx) => this.attach(e.paths, cx))
      .on_size_change((_size, cx) => { if (this.stuck()) this.toBottom(cx); })
      .when(files.length > 0, (el) => el.child(h_flex().w_full().flex_wrap().px(12).pt(12).gap(7).children(files.map((f, i) =>
        h_flex().id(`file-${i}`).max_w(240).h(IMAGE.test(f) ? 52 : 28).pl(IMAGE.test(f) ? 4 : 9).pr(5).gap(7).items_center().rounded(9).bg(t.raised).text_size(12).text_color(t.muted)
          .child(IMAGE.test(f) ? this.picture(`thumb-${i}`, f, 44) : icon("file-text", 12, t.muted))
          .child(div().min_w(0).truncate().child(base(f)))
          .child(div().id(`file-x-${i}`).p(3).rounded(5).cursor_pointer().hover((h) => h.bg(t.hover)).on_click((_e, cx) => { this.chat.files = files.filter((x) => x !== f); cx.notify(); }).child(icon("x", 11, t.muted)))))))
      .child(div().id("composer-text").w_full().px(14).pt(11).pb(3).on_click(() => this.input.focus())
        .child(Textarea.new(this.input).w_full().bg(t.surface).text_color(t.foreground).text_size(14)))
      .child(h_flex().w_full().h(40).pl(7).pr(7).gap(12).items_center().text_size(11.8).text_color(t.muted)
        .child(h_flex().id("attach").size(28).flex_none().items_center().justify_center().rounded(14).cursor_pointer().tooltip("Attach files").hover((h) => h.bg(t.hover)).child(icon("paperclip", 14, t.muted))
          .on_click((_e, cx) => cx.spawn(async (cx) => {
            try { this.attach((await pickFiles({ prompt: "Attach", multiple: true })) ?? [], cx); } catch (e) { this.failed("Couldn't pick files", e); }
          })))
        .when(Boolean(s?.model), (el) => el.child(fact("sparkles", `${modelName(s.model)}${s.effort ? ` · ${s.effort}` : ""}`)))
        .when(Boolean(branch) && branch !== "HEAD", (el) => el.child(fact("git-branch", branch)))
        .child(div().flex_1())
        .when(Boolean(s?.contextTokens), (el) => el.child(div().flex_none().child(`${tokens(s.contextTokens ?? 0)} context`)))
        .child(h_flex().id("send").size(28).flex_none().items_center().justify_center().rounded(14).cursor_pointer().tooltip("Send (Enter, Shift+Enter for a new line)")
          .bg(ready ? t.foreground : t.raised).when(ready, (el) => el.hover((h) => h.opacity(0.85))).on_click((_e, cx) => this.submit(cx)).child(icon("arrow-up", 15, ready ? t.background : t.dim))));
  }

  render(cx) {
    const t = theme(), pane = chatPane();
    const page = v_flex().size_full().min_h(0).font_family(FONT).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border);
    if (!pane) {
      return page.items_center().justify_center().gap(12).child(div().text_size(13).text_color(t.muted).child("No agent is running in this terminal"))
        .child(this.smallButton(t, "to-tui", "Show terminal", showTerminal));
    }
    const working = pane.status === "working", blocked = pane.status === "blocked";
    const drawer = this.drawer(t, pane), list = this.conversation(t, working || blocked), slash = this.slash(t);
    return page
      .on_window_mouse_move((e, cx) => {
        this.dragging = e.pressed_button === "left";
        if (this.dragging) this.extend(cx); // at once, for a fast one to find rows
      })
      .on_window_mouse_up("left", () => { this.dragging = false; })
      .child(div().relative().flex_1().min_h(0).w_full().overflow_hidden()
        .child(div().absolute().left(0).bottom(0).w_full().h(this.hold?.height ?? "100%")
          .child(v_flex().id("chat-scroll").size_full().when(this.hidden, (el) => el.opacity(0)).overflow_y_scrollbar().track_scroll(this.scroll).children(list)))
        .children(this.rail(t))
        .when(!this.hidden && !this.atBottom(), (el) => el.child(h_flex().absolute().bottom(10).left(0).w_full().justify_center()
          .child(h_flex().id("to-bottom").size(30).items_center().justify_center().rounded(15).cursor_pointer().bg(t.raised).border_1().border_color(t.border).hover((s) => s.bg(t.hover))
            .tooltip("Latest").on_click((_e, cx) => this.toBottom(cx)).child(icon("chevron-down", 14, t.foreground))))))
      .child(div().flex_none().w_full().px(16).pt(4).pb(12).child(v_flex().w_full().max_w(WIDTH + 16).mx_auto().child(drawer).child(div().relative().w_full().child(this.composer(t, pane)).children(slash ? [slash] : []))));
  }
}
