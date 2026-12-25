// What the chat shows of a session's items: runs of steps folded to a line, how
// long a turn took, the words for a tool. Pure functions, tested in tests/turns.test.js.
// The rules are those of alma's herdr chat (desktop-native/internal/app/hdc_items.go).

const KINDS = {
  command: ["bash", "bashoutput", "shell", "exec", "exec_command", "local_shell", "run_command", "terminal"],
  edit: ["edit", "multiedit", "write", "notebookedit", "apply_patch", "edit_file", "write_file", "write_to_file", "replace_file_content", "multi_replace_file_content"],
  read: ["read", "view", "read_file", "view_file", "view_file_outline", "view_code_item", "list_dir"],
  search: ["grep", "glob", "ls", "find", "search", "grep_search", "find_by_name", "search_files", "ripgrep"],
  web: ["webfetch", "websearch", "web_search", "search_web", "read_url_content", "fetch_url"],
  agent: ["task", "agent", "invoke_subagent", "subagent"],
};
const KIND_OF = new Map(Object.entries(KINDS).flatMap(([k, names]) => names.map((n) => [n, k])));
const WORDS = {
  command: (n) => `ran ${n} command${n > 1 ? "s" : ""}`,
  edit: (n) => `edited ${n} file${n > 1 ? "s" : ""}`,
  read: (n) => `read ${n} file${n > 1 ? "s" : ""}`,
  search: (n) => (n > 1 ? `searched ${n} times` : "searched once"),
  web: (n) => `looked up ${n} page${n > 1 ? "s" : ""}`,
  agent: (n) => `ran ${n} subagent${n > 1 ? "s" : ""}`,
  other: (n) => `${n} other step${n > 1 ? "s" : ""}`,
};
const ICONS = { command: "terminal", edit: "pencil", read: "file-text", search: "search", web: "globe", agent: "users" };

const plain = (name) => name.replace(/^(default_api:|functions\.|mcp_tools_)/, "");
export const toolKind = (name) => KIND_OF.get(plain(name).toLowerCase()) ?? "other";
export const isTodo = (name) => ["TodoWrite", "todo_write", "todowrite", "update_plan", "update_steps"].includes(name);

export function toolIcon(name) {
  if (isTodo(name)) return "list-checks";
  if (name.startsWith("mcp__")) return "puzzle";
  return ICONS[toolKind(name)] ?? "wrench";
}

export function toolName(name) {
  const s = plain(name).replace(/^mcp__.+?__/, "").replace(/[_-]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : name;
}

const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const oneLine = (s, max) => {
  const line = s.split(/\s+/).join(" ").trim();
  return line.length > max ? line.slice(0, max) + "…" : line;
};

/** The files a Codex patch touches. */
const patched = (tool) => [...(tool.input?.input ?? "").matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1].trim());

/** One line on what a call does. Codex's `exec` is a script: the command in it says most. */
export function toolSummary(tool) {
  if (tool.summary) return tool.summary.split("\n")[0];
  const script = tool.input?.input;
  if (typeof script !== "string") return "";
  if (toolKind(tool.name) === "edit") return patched(tool).join(", ");
  const code = script.replace(/^\s*\/\/.*\n/, "");
  const said = /\bcmd["']?\s*:\s*(["'`])((?:\\.|(?!\1)[^\\])+)\1/s.exec(code)?.[2] ?? /`((?:\\.|[^`\\])+)`/s.exec(code)?.[1] ?? code;
  return oneLine(said.trim().split(/\n|\\n/)[0], 200);
}

/** The first `most` lines or so of a long text, as they wrap in a bubble; null when it is short. */
export function shorten(text, most = 12) {
  let line = 0, column = 0, i = 0, cut = 0;
  for (const c of text) {
    const wide = c > "\u2e7f" ? 2 : 1;
    if (c === "\n" || column + wide > 100) line++, column = 0;
    if (c !== "\n") column += wide;
    if (line >= most && !cut) cut = i;
    if (line >= most + 4) return text.slice(0, cut).trimEnd() + "…"; // a few lines more aren't worth a click
    i += c.length;
  }
  return null;
}

/** "Ran 4 commands, edited 2 files". */
export function stepsSummary(tools) {
  const counts = {}, files = new Set(), others = [];
  for (const t of tools) {
    const k = toolKind(t.name);
    if (k === "edit") {
      const paths = [t.input?.file_path ?? t.input?.path ?? patched(t)].flat(), fresh = paths.filter((p) => !files.has(p));
      fresh.forEach((p) => files.add(p));
      counts[k] = (counts[k] ?? 0) + (paths.length ? fresh.length : 1);
      continue;
    }
    if (k === "other") others.push(t);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const other = () => {
    const names = new Set(others.map((t) => toolName(t.name)));
    if (others.length === 1) return [toolName(others[0].name), oneLine(others[0].summary ?? "", 56)].filter(Boolean).join(": ");
    return names.size === 1 ? `${[...names][0]} ×${others.length}` : WORDS.other(others.length);
  };
  return capital(Object.keys(WORDS).filter((k) => counts[k]).map((k) => (k === "other" ? other() : WORDS[k](counts[k]))).join(", "));
}

export function elapsed(seconds) {
  const s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, "0");
  if (h) return `${h}h ${pad(m)}m`;
  return m ? `${m}m ${pad(s % 60)}s` : `${s}s`;
}

const at = (it) => (it?.time ? Date.parse(it.time) : NaN);
export const isAsk = (it) => it.tool?.name === "AskUserQuestion";
// A subagent and a question to the person stand on lines of their own.
const isStep = (it) => it.kind === "thinking" || (it.kind === "tool" && toolKind(it.tool.name) !== "agent" && !isAsk(it));

/**
 * The chat's rows: {type: "steps", id, items, tools, seconds} for a run of thinking and
 * tool calls, {type: "item", id, item} for the rest, and {type: "end", id, text, time, seconds}
 * under the last reply of each finished turn.
 */
export function rows(items, working) {
  const out = [];
  let run = null, turnStart = NaN, last = NaN, before = NaN, texts = [], reply = null;
  const closeRun = (next) => {
    if (!run) return;
    const end = next?.kind === "assistant" && at(next) ? at(next) : last;
    const seconds = (end - before) / 1000;
    run.seconds = seconds >= 1 && seconds < 12 * 3600 ? seconds : 0;
    run = null;
  };
  const closeTurn = () => {
    if (reply) out.push({ type: "end", id: `end-${reply.id}`, text: texts.join("\n\n"), time: at(reply), seconds: (last - turnStart) / 1000 || 0 });
    texts = [];
    reply = null;
  };
  for (const it of items) {
    if (isStep(it)) {
      if (!run) {
        run = { type: "steps", id: `steps-${it.id}`, items: [], tools: [], seconds: 0 };
        before = last;
        out.push(run);
      }
      run.items.push(it);
      if (it.tool) run.tools.push(it.tool);
    } else {
      closeRun(it);
      if (it.kind === "user") {
        closeTurn();
        turnStart = at(it);
      }
      out.push({ type: "item", id: it.id, item: it });
      if (it.kind === "assistant" && it.text?.trim()) {
        texts.push(it.text);
        reply = it;
      }
    }
    if (at(it)) last = at(it);
  }
  closeRun(null);
  if (!working) closeTurn();
  return out;
}

/** One line, cut where it is `columns` wide; a Chinese character takes two. */
function glance(text, columns) {
  const line = oneLine(text.slice(0, 1000), 1000);
  let i = 0;
  for (const c of line) {
    if ((columns -= c > "\u2e7f" ? 2 : 1) < 0) return line.slice(0, i) + "…";
    i += c.length;
  }
  return line;
}

/** Each message of the person's own with the reply its turn ended on, as plain text to glance at;
 *  `size`, 0 to 1, is how much was said in it beside the long ones. */
export function turns(items) {
  const out = [];
  for (const it of items) {
    if (it.kind === "user" && !sender(it.text)) out.push({ id: it.id, text: glance(userText(it.text), 90) || "Image", reply: "", length: it.text?.length ?? 0 });
    else if (it.kind === "assistant" && it.text?.trim() && out.length) {
      out.at(-1).reply = it.text;
      out.at(-1).length += it.text.length;
    }
  }
  const lengths = out.map((x) => x.length).sort((a, b) => a - b), long = lengths[Math.floor(lengths.length * 0.9)] || 1; // one huge turn would dwarf the rest
  const bare = (s) => s.replace(/^\s*(?:`{3,}.*|[-|: ]+$|#+ |> |[-*] )/gm, "").replace(/\*\*|`|\[([^\]]*)\]\([^)]*\)/g, "$1");
  return out.map((x) => ({ id: x.id, text: x.text, size: Math.min(1, Math.sqrt(x.length / long)), reply: glance(bare(x.reply.slice(0, 1000)), 145) }));
}

/** When the turn under way began, ms since the epoch; null when unknown. */
export function turnStart(items) {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === "user" && !items[i].queued) return at(items[i]) || null;
  return null;
}

/** `fresh` put over `items` by id, new ones at the end. */
export function merge(items, fresh) {
  const out = items.slice(), index = new Map(out.map((it, i) => [it.id, i]));
  for (const it of fresh) {
    if (index.has(it.id)) out[index.get(it.id)] = it;
    else {
      index.set(it.id, out.length);
      out.push(it);
    }
  }
  return out;
}

export const userText = (text) => (text ?? "").replace(/<\/?pasted_content[^>]*>/g, "").replace(/^\s*<hc from="[^"]*"[^>]*>([\s\S]*)<\/hc>\s*$/, "$1").trim();

/** The terminal whose agent sent this message with `hc send`; null for the person's own. */
export const sender = (text) => /^\s*<hc from="([^"]*)"/.exec(text ?? "")?.[1] ?? null;

/** Paths of image files a message names, code blocks aside. */
export const imagePaths = (text) =>
  [...new Set((text ?? "").replace(/^(`{3,}|~{3,})[\s\S]*?^\1/gm, "").match(/(?<![\w:/.])(?:~|\/[^\s`"'<>()|:*，。；：、！？（）【】「」“”\/]+)\/[^\s`"'<>()|:*，。；：、！？（）【】「」“”]*\.(?:png|jpe?g|gif|webp)\b/gi) ?? [])];

/** A message's Markdown cut where a code block or a table stands on its own, for those to be
 *  copied alone: [{kind: "text" | "code" | "table", source, copy, lang}]. */
export function pieces(text) {
  const out = [], lines = text.split("\n");
  const add = (kind, from, to, more = {}) => {
    const source = lines.slice(from, to).join("\n");
    if (kind !== "text" || source.trim()) out.push({ kind, source, copy: source, ...more });
  };
  let from = 0;
  for (let i = 0; i < lines.length; i++) {
    const fence = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/.exec(lines[i]);
    let to = i + 1, more, kind;
    if (fence) {
      while (to < lines.length && !(lines[to].trim().startsWith(fence[1]) && !lines[to].trim().replaceAll(fence[1][0], ""))) to++;
      [kind, more] = ["code", { copy: lines.slice(i + 1, to).join("\n"), lang: fence[2] }];
      to = Math.min(lines.length, to + 1); // one still being written has no end yet
    } else if (/^ {0,3}\|/.test(lines[i]) && /^[\s|:-]*-[\s|:-]*$/.test(lines[to] ?? "")) {
      while (/^ {0,3}\|/.test(lines[to] ?? "")) to++;
      kind = "table";
    } else continue;
    add("text", from, i);
    add(kind, i, to, more);
    from = to;
    i = to - 1;
  }
  add("text", from, lines.length);
  return out;
}

/** About how tall a row of rows() will be, for the scroll bar until it is drawn. */
export function guess(r) {
  if (r.type !== "item") return r.type === "end" ? 30 : 37;
  const mine = r.item.kind === "user";
  let sum = mine ? 44 : 16;
  for (const p of pieces((r.item.text ?? "").slice(0, 20000))) {
    const lines = p.copy.split("\n");
    if (p.kind === "code") sum += 38 + lines.length * 21;
    else if (p.kind === "table") sum += 10 + (lines.length - 1) * 37;
    else for (const l of lines) if (l.trim()) sum += (mine ? 22 : 23) * Math.ceil((l.length + (l.match(/[\u2e80-\uffef]/g)?.length ?? 0)) * 7.2 / (mine ? 680 : 780)) + (/^\s*([-*]|\d+\.) /.test(l) ? 2 : mine ? 0 : 11);
  }
  return mine ? Math.min(sum, 340) : sum;
}

/** Markdown the way this app draws it best: a language on a fence only adds an empty line, and
 *  a <br> in a table shows as written. */
export const plainFences = (text) => text.replace(/^(\s*(?:`{3,}|~{3,}))[^\n`]+$/gm, "$1").replace(/^\|.*<br.*$/gim, (row) => row.replace(/<br\s*\/?>/gi, " "));

/** The lines of a change: {op: " " | "-" | "+", text}. */
export function lineDiff(before, after) {
  const a = before ? before.split("\n") : [], b = after ? after.split("\n") : [];
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e), y = b.slice(s, b.length - e), mid = [];
  if (x.length * y.length > 250000) {
    mid.push(...x.map((text) => ({ op: "-", text })), ...y.map((text) => ({ op: "+", text })));
  } else {
    const w = y.length + 1, lcs = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) mid.push({ op: " ", text: x[i++] }), j++;
      else if (i < x.length && (j === y.length || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) mid.push({ op: "-", text: x[i++] });
      else mid.push({ op: "+", text: y[j++] });
    }
  }
  const same = (text) => ({ op: " ", text });
  return [...a.slice(Math.max(0, s - 3), s).map(same), ...mid, ...a.slice(a.length - e, a.length - e + 3).map(same)];
}

/** "claude-opus-5-6[1m]" (with any gateway prefix) reads "Opus 5.6 (1M)". */
export function modelName(model) {
  const id = (model ?? "").split("/").pop();
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/i.exec(id);
  return m ? `${capital(m[1])} ${m[2]}${m[3] ? "." + m[3] : ""}${m[4] ? " (1M)" : ""}` : id;
}

export const tokens = (n) => (n < 1000 ? `${n}` : n < 1e6 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`);
