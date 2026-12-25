// Reads the choice an agent is waiting on from its terminal screen.
// Built from shared/lib/herdr/prompt.ts of https://github.com/yetone/alma (3ab07d1), MIT License,
// Copyright (c) its authors: see LICENSE-alma. Only graphemes() differs: this runtime has no Intl.
// terminal.ts
var JOINS = /^[\p{M}\u200d\ufe0e\ufe0f\u{1f3fb}-\u{1f3ff}]$/u;
function graphemes(s) {
  const out = [];
  let glue = false;
  for (const ch of s) {
    if (out.length && (glue || JOINS.test(ch)))
      out[out.length - 1] += ch;
    else
      out.push(ch);
    glue = ch === "‍";
  }
  return out;
}
var WIDE_RANGES = [
  [4352, 4447],
  [11904, 12350],
  [12353, 13311],
  [13312, 19903],
  [19968, 40959],
  [40960, 42191],
  [44032, 55203],
  [63744, 64255],
  [65072, 65103],
  [65280, 65376],
  [65504, 65510],
  [131072, 262141]
];
var EMOJI_PRESENTATION = /^\p{Emoji_Presentation}/u;
function cellWidth(ch) {
  const first = ch.codePointAt(0) ?? 0;
  if (/^[\x00-\x7f]*$/.test(ch))
    return 1;
  if (ch.includes("️") || EMOJI_PRESENTATION.test(ch))
    return 2;
  for (const [lo, hi] of WIDE_RANGES)
    if (first >= lo && first <= hi)
      return 2;
  return 1;
}
var textWidth = (s) => graphemes(s).reduce((n, ch) => n + cellWidth(ch), 0);

// prompt.ts
function rowOfOption(p, i) {
  return p.submit && i >= p.submit.row ? i + 1 : i;
}
function stepsTo(p, row) {
  return p.cursor === null ? null : row - p.cursor;
}
function isFreeText(p, i) {
  const option = p.options[i];
  if (option.label.startsWith("Type something"))
    return true;
  if (!p.submit || option.checked === null)
    return false;
  let last = -1;
  p.options.forEach((o, k) => o.checked !== null && (last = k));
  return i === last;
}
var optionKey = (p) => JSON.stringify(p.options.map((o) => [o.number, o.label, o.checked === null ? "-" : String(o.checked)]));
function isSameQuestion(a, b) {
  return a.question === b.question && a.submit?.label === b.submit?.label && a.submit?.row === b.submit?.row && optionKey(a) === optionKey(b);
}
function samePrompt(a, b) {
  if (!a || !b)
    return a === b;
  return isSameQuestion(a, b) && a.cursor === b.cursor && (a.hints ?? null) === (b.hints ?? null) && JSON.stringify(a.context) === JSON.stringify(b.context) && JSON.stringify(a.options) === JSON.stringify(b.options);
}
function moveKeys(n) {
  return Array.from({ length: Math.abs(n) }, () => n < 0 ? "up" : "down");
}
var FRAME = /^[│┃║\s]+|[│┃║\s]+$/g;
var OPTION = /^([❯›>]\s*)?(\d{1,2})[.)](?:\s+(.+))?$/u;
var CLOSING = /^([❯›>]\s*)?(Submit|Next)(\s{3,}.*)?$/u;
var BOX = /^\[([ xX✓✔☒])\]\s+/u;
var HC_OPEN = /<hc(\s[^>]*)?>/;
function blankHcNotes(lines) {
  let out = null;
  let inside = false;
  lines.forEach((l, i) => {
    let blank = false;
    if (inside) {
      if (/^[─━═]{3,}$/.test(l.replace(FRAME, "")))
        inside = false;
      else {
        blank = true;
        inside = !l.includes("</hc>");
      }
    } else {
      const m = HC_OPEN.exec(l);
      if (m) {
        blank = true;
        inside = !l.slice(m.index + m[0].length).includes("</hc>");
      }
    }
    if (blank) {
      out ??= lines.slice();
      out[i] = "";
    }
  });
  return out ?? lines;
}
function parsePrompt(screen) {
  let whole = blankHcNotes(screen.split(`
`));
  const omp = ompApproval(whole);
  if (omp)
    return omp;
  const off = Math.max(0, whole.length - 40);
  let raw = whole.slice(off);
  const divider = dividerColumn(raw);
  if (divider !== null) {
    whole = whole.map((l) => prefixColumns(l, divider));
    raw = whole.slice(off);
  }
  const lines = raw.map((l) => l.replace(FRAME, ""));
  let best = null;
  let current = [];
  let submit = null;
  let start = 0;
  let wrapAt = -1;
  lines.forEach((line, i) => {
    if (i === wrapAt + 1 && current.length && promptWraps(raw[i], line)) {
      const last = current[current.length - 1];
      current = [...current.slice(0, -1), { ...last, label: promptJoin(last.label, line) }];
      wrapAt = i;
      if (current.length >= 2)
        best = { start, end: i, options: current, submit };
      return;
    }
    const close = CLOSING.exec(line);
    if (close && current.length && current.some((o) => o.checked !== null)) {
      submit = { label: close[2], after: current.length, selected: close[1] !== undefined };
      if (current.length >= 2)
        best = { start, end: i, options: current, submit };
      return;
    }
    const m = OPTION.exec(line);
    if (!m)
      return;
    const n = m[2];
    if (n === "1") {
      current = [];
      submit = null;
      start = i;
    } else if (n !== String(current.length + 1)) {
      current = [];
      submit = null;
      return;
    }
    let label = m[3] ?? "";
    let checked = null;
    const box = BOX.exec(label);
    if (box) {
      checked = box[1] !== " ";
      label = label.slice(box[0].length);
    }
    current = [...current, { number: n, label, selected: m[1] !== undefined, checked }];
    wrapAt = i;
    if (current.length >= 2)
      best = { start, end: i, options: current, submit };
  });
  const found = best;
  const above = found ? lines.slice(0, found.start) : [];
  const question = [...above].reverse().find((l) => l !== "" && ![...l].every((c) => "─━═╭╮╰╯".includes(c))) ?? null;
  if (!found || !isMenu(raw, lines, found, question))
    return trustChoice(lines);
  const prompt = { question, options: found.options, context: null, submit: null, cursor: null };
  const q = question === null ? -1 : above.lastIndexOf(question);
  if (q >= 0)
    prompt.context = promptContext(whole, off + q);
  const h = hintRow(raw);
  if (h > found.start)
    prompt.hints = raw[h].replace(FRAME, "");
  if (found.submit)
    prompt.submit = { label: found.submit.label, row: found.submit.after };
  if (found.submit?.selected)
    prompt.cursor = found.submit.after;
  else {
    const i = found.options.findIndex((o) => o.selected);
    if (i >= 0)
      prompt.cursor = rowOfOption(prompt, i);
  }
  return prompt;
}
function isMenu(raw, lines, list, question) {
  if (inputBoxBelow(lines, list.end))
    return false;
  if (list.submit || list.options.some((o) => o.selected || o.checked !== null))
    return true;
  const h = hintRow(raw);
  if (h > list.start && !underInputBox(raw, h))
    return true;
  if (question !== null && QUESTION_HEADER.test(question))
    return true;
  return lines.slice(list.end + 1).every((l) => !l || isRule(l));
}
var QUESTION_HEADER = /^Question \d+\/\d+\b/;
var isRule = (t) => [...t].length >= 3 && /^[─━═]+$/.test(t);
var isBoxEdge = (t) => isRule(t) || /^[╭╰][─━]+[╮╯]$/.test(t);
var PROMPT_ROW = /^[>❯›](\s|$)/u;
function inputBoxBelow(lines, end) {
  lines = lines.map((l) => l.replace(FRAME, ""));
  for (let i = end + 1;i < lines.length; i++) {
    if (!isBoxEdge(lines[i]))
      continue;
    let j = i + 1;
    while (j < lines.length && !lines[j])
      j++;
    if (j >= lines.length || !PROMPT_ROW.test(lines[j]) || OPTION.test(lines[j]))
      continue;
    for (let k = j + 1;k < lines.length && k - i <= 10; k++)
      if (isBoxEdge(lines[k]))
        return true;
  }
  return false;
}
var AGY_TASK = /^[●○◉◌•]\s*\[\d{1,2}:\d{2}(:\d{2})?\]\s/;
function underInputBox(lines, h) {
  const trim = (s) => s.replace(FRAME, "");
  let bottom = -1;
  if (trim(lines[h]).startsWith("───"))
    bottom = h;
  else {
    for (let i = h - 1, seen = 0;i >= 0 && seen < 3; i--) {
      const t = trim(lines[i]);
      if (!t)
        continue;
      seen++;
      if (isRule(t)) {
        bottom = i;
        break;
      }
    }
  }
  for (let panels = 0;bottom >= 0 && panels < 3; panels++) {
    let top = -1;
    for (let i = bottom - 1;i >= 0 && bottom - i <= 10; i--) {
      if (isRule(trim(lines[i]))) {
        top = i;
        break;
      }
    }
    if (top < 0)
      return false;
    let tasks = false;
    for (let j = top + 1;j < bottom; j++) {
      const t = trim(lines[j]);
      if (!t)
        continue;
      if (AGY_TASK.test(t)) {
        tasks = true;
        continue;
      }
      if (tasks)
        return false;
      return t.startsWith(">") || t.startsWith("❯") || t.startsWith("›");
    }
    if (!tasks)
      return false;
    bottom = top;
  }
  return false;
}
var AGY_APPROVAL_KEYS = /^ctrl\+k approve\b.*\balt\+j manage\b/;
function agyApprovalRow(lines) {
  for (let i = lines.length - 1;i >= 0 && i >= lines.length - 40; i--) {
    if (!lines[i].trimStart().startsWith("┃") || !AGY_APPROVAL_KEYS.test(lines[i].replace(FRAME, "")))
      continue;
    for (let j = i + 1;j < lines.length; j++) {
      const t = lines[j].replace(FRAME, "");
      if (!t)
        continue;
      return isRule(t) ? i : -1;
    }
    return -1;
  }
  return -1;
}
var OMP_APPROVAL_TOP_UNI = /^[╭┌]─\s*(.*?)\s*─+[╮┐]$/;
var OMP_APPROVAL_TOP_ASCII = /^\+-\s*(.*?)\s*-+\+$/;
var OMP_APPROVAL_HINTS = /(?:\bchoose\b.*\bselect\b|\bdeny and send\b|\bapprove\b.*\bdeny\b|\bapprove\s*·)/i;
var OMP_APPROVAL_SELECT = /\b(?:choose|select|deny and send)\b/i;
var OMP_APPROVAL_DRAFTING = /\bdeny and send\b/i;
var OMP_APPROVAL_CURSOR = /^([❯›→▶➤>]|\uf054)\s+(\S.*)$/;
var OMP_APPROVAL_REMEMBER = /^(?:(☐|\[ \]|\uf096)|(☑|▣|\[[xX]\]|\uf14a))\s+(Rem\S*.*)$/;
var OMP_APPROVAL_APPROVE = /^(?:Always\s+)?Approve(?:\b|…|\.\.\.|$)/;
var OMP_APPROVAL_DENY = /^Deny(?:\b|…|\.\.\.|$)/;
function isOmpApprovalBottom(t) {
  if ([...t].length < 6)
    return { ascii: false, ok: false };
  if (t.startsWith("╰") && t.endsWith("╯"))
    return { ascii: false, ok: allIn(t.slice(1, -1), "─") };
  if (t.startsWith("└") && t.endsWith("┘"))
    return { ascii: false, ok: allIn(t.slice(1, -1), "─") };
  if (t.startsWith("+") && t.endsWith("+"))
    return { ascii: true, ok: allIn(t.slice(1, -1), "-") };
  return { ascii: false, ok: false };
}
function isOmpApprovalRule(t, ascii) {
  if ([...t].length < 6)
    return false;
  if (ascii)
    return t.startsWith("+") && t.endsWith("+") && allIn(t.slice(1, -1), "-");
  return t.startsWith("├") && t.endsWith("┤") && allIn(t.slice(1, -1), "─");
}
function ompApprovalInner(line, ascii) {
  const t = line.trim();
  const v = ascii ? "|" : "│";
  if (t.length < 2 || !t.startsWith(v) || !t.endsWith(v))
    return null;
  let s = t.slice(1, -1);
  if (s.startsWith(" "))
    s = s.slice(1);
  if (s.endsWith(" "))
    s = s.slice(0, -1);
  return s;
}
function ompApprovalTopTitle(line, ascii) {
  const t = line.trim();
  if ([...t].length < 6)
    return null;
  if (ascii) {
    const m = OMP_APPROVAL_TOP_ASCII.exec(t);
    return m ? m[1].trim() : null;
  }
  if (!(t.startsWith("╭") && t.endsWith("╮") || t.startsWith("┌") && t.endsWith("┐")))
    return null;
  const m = OMP_APPROVAL_TOP_UNI.exec(t);
  return m ? m[1].trim() : null;
}
function parseOmpApprovalChoice(inner) {
  const s = inner.replace(/[ \t]+$/, "");
  let selected = false;
  let rest;
  const cm = OMP_APPROVAL_CURSOR.exec(s);
  if (cm) {
    selected = true;
    rest = cm[2].trim();
  } else if (s.startsWith("  ") && s.length > 2 && s[2] !== " " && s[2] !== "\t") {
    rest = s.slice(2).trim();
  } else {
    return null;
  }
  if (OMP_APPROVAL_DENY.test(rest))
    return { kind: "deny", label: rest, selected, checked: null };
  if (OMP_APPROVAL_APPROVE.test(rest))
    return { kind: "approve", label: rest, selected, checked: null };
  const rm = OMP_APPROVAL_REMEMBER.exec(rest);
  if (rm)
    return { kind: "remember", label: rm[3].trim(), selected, checked: rm[2] !== undefined };
  return null;
}
function extractOmpApprovalChoices(rawInner) {
  let k = rawInner.length - 1;
  if (k < 1)
    return null;
  const deny = parseOmpApprovalChoice(rawInner[k]);
  if (!deny || deny.kind !== "deny")
    return null;
  const rev = [deny];
  k--;
  const c = parseOmpApprovalChoice(rawInner[k]);
  if (!c || c.kind !== "approve")
    return null;
  let once = c;
  if (c.label !== "Approve" && c.label !== "Approve Once") {
    rev.push(c);
    k--;
    if (k < 0)
      return null;
    const prev = parseOmpApprovalChoice(rawInner[k]);
    if (!prev || prev.kind !== "approve" || prev.label !== "Approve" && prev.label !== "Approve Once")
      return null;
    once = prev;
  }
  rev.push(once);
  k--;
  if (once.label === "Approve Once") {
    while (k >= 0) {
      const g = parseOmpApprovalChoice(rawInner[k]);
      if (!g)
        break;
      if (g.kind === "remember") {
        rev.push(g);
        break;
      }
      if (g.kind === "approve") {
        rev.push(g);
        k--;
        continue;
      }
      break;
    }
  }
  const choices = rev.reverse();
  return choices.length >= 2 ? choices : null;
}
function ompApprovalContext(details) {
  let cmd = null;
  let cmdCount = 0;
  const detail = [];
  const notes = [];
  let canExtract = true;
  for (const d of details) {
    if (d.startsWith("Command: ") && d.slice("Command: ".length).trim()) {
      cmd = d.slice("Command: ".length).trim();
      cmdCount++;
    } else if (d.startsWith("Reason: ") && d.slice("Reason: ".length).trim()) {
      notes.push(d.slice("Reason: ".length).trim());
    } else if (d.startsWith("Origin: ")) {
      detail.push(d);
    } else {
      canExtract = false;
      break;
    }
  }
  if (canExtract && cmdCount === 1 && cmd !== null) {
    return { title: "", detail, command: cmd, notes };
  }
  return { title: "", detail: [], command: null, notes: [], raw: details.join(`
`) };
}
function parseOmpApproval(lines) {
  let nonBlank = 0;
  for (let bottom = lines.length - 1;bottom >= 0 && nonBlank < 16; bottom--) {
    const t = lines[bottom].trim();
    if (!t)
      continue;
    nonBlank++;
    const { ascii, ok } = isOmpApprovalBottom(t);
    if (!ok || bottom < 5)
      continue;
    const hintIdx = bottom - 1;
    const hintInner = ompApprovalInner(lines[hintIdx], ascii);
    if (hintInner === null)
      continue;
    const hints = hintInner.trim();
    if (!OMP_APPROVAL_HINTS.test(hints))
      continue;
    const ruleIdx = bottom - 2;
    if (!isOmpApprovalRule(lines[ruleIdx].trim(), ascii))
      continue;
    let top = -1;
    let title = "";
    for (let i = ruleIdx - 1;i >= 0 && ruleIdx - i <= 32; i--) {
      const tt = ompApprovalTopTitle(lines[i], ascii);
      if (tt !== null) {
        top = i;
        title = tt;
        break;
      }
      if (ompApprovalInner(lines[i], ascii) === null)
        break;
    }
    if (top < 0 || ruleIdx - top - 1 < 2)
      continue;
    const rawInner = [];
    let valid = true;
    for (let r = top + 1;r < ruleIdx; r++) {
      const inner = ompApprovalInner(lines[r], ascii);
      if (inner === null) {
        valid = false;
        break;
      }
      rawInner.push(inner);
    }
    if (!valid)
      continue;
    const choices = extractOmpApprovalChoices(rawInner);
    if (!choices)
      continue;
    let cursor = -1;
    let cursorCount = 0;
    choices.forEach((c, idx) => {
      if (c.selected) {
        cursor = idx;
        cursorCount++;
      }
    });
    if (cursorCount !== 1)
      continue;
    const choiceStart = rawInner.length - choices.length;
    let detailRaw = rawInner.slice(0, choiceStart);
    if (detailRaw.length === 8 && detailRaw.every((d) => d.endsWith("█") || d.endsWith("│")) && detailRaw.some((d) => d.endsWith("█"))) {
      detailRaw = detailRaw.map((d) => d.slice(0, -1));
    }
    const details = detailRaw.map((d) => d.replace(/[ \t]+$/, ""));
    while (details.length > 0 && !details[0].trim())
      details.shift();
    while (details.length > 0 && !details[details.length - 1].trim())
      details.pop();
    const strict = !OMP_APPROVAL_SELECT.test(hints);
    const draftingDeny = !strict && OMP_APPROVAL_DRAFTING.test(hints) && choices[cursor].kind === "deny";
    let options;
    let finalCursor;
    if (strict || draftingDeny) {
      const onceLabel = choices.find((c) => c.label === "Approve" || c.label === "Approve Once")?.label ?? "Approve";
      const denyLabel = choices[choices.length - 1].label;
      const denyKey = draftingDeny ? "enter" : "esc";
      options = [
        { number: "1", label: onceLabel, selected: false, checked: null, keys: [["ctrl+q"]] },
        { number: "2", label: denyLabel, selected: false, checked: null, keys: [[denyKey]] }
      ];
      finalCursor = null;
    } else {
      options = choices.map((c, idx) => ({
        number: String(idx + 1),
        label: c.label,
        selected: c.selected,
        checked: c.checked
      }));
      finalCursor = cursor;
    }
    const prompt = {
      question: title || "Approve this action?",
      options,
      context: details.length > 0 ? ompApprovalContext(details) : null,
      submit: null,
      cursor: finalCursor,
      hints
    };
    return { prompt, row: hintIdx };
  }
  return null;
}
function ompApprovalRow(lines) {
  return parseOmpApproval(lines)?.row ?? -1;
}
function ompApproval(lines) {
  return parseOmpApproval(lines)?.prompt ?? null;
}
var AGY_FOOTER = /^(\? for shortcuts|Press up to edit queued messages)\b/;
function inputBoxShows(screen) {
  const lines = blankHcNotes(screen.split(/\r?\n/));
  if (agyApprovalRow(lines) >= 0 || ompApprovalRow(lines) >= 0)
    return false;
  let h = hintRow(lines);
  if (h < 0) {
    for (let i = lines.length - 1;i >= 0; i--) {
      const t = lines[i].replace(FRAME, "");
      if (!t)
        continue;
      if (AGY_FOOTER.test(t))
        h = i;
      break;
    }
  }
  return h >= 0 && underInputBox(lines, h);
}
function dialogShows(screen) {
  const lines = blankHcNotes(screen.split(/\r?\n/));
  if (agyApprovalRow(lines) >= 0 || ompApprovalRow(lines) >= 0)
    return true;
  const h = hintRow(lines);
  return h >= 0 && !underInputBox(lines, h) && !inputBoxBelow(lines, h);
}
var TRUST_OPTION = /^([❯›>]\s*)?((?:Yes|No)\b.*)$/u;
function trustChoice(lines) {
  let end = lines.length - 1;
  while (end >= 0 && !TRUST_OPTION.test(lines[end]))
    end--;
  let start = end;
  while (start > 0 && TRUST_OPTION.test(lines[start - 1]))
    start--;
  if (end < 0 || end - start < 1)
    return null;
  const options = lines.slice(start, end + 1).map((l, i) => {
    const m = TRUST_OPTION.exec(l);
    return { number: String(i + 1), label: m[2], selected: m[1] !== undefined, checked: null };
  });
  if (!options.some((o) => o.label.startsWith("Yes")) || !options.some((o) => o.label.startsWith("No")))
    return null;
  const cursor = options.findIndex((o) => o.selected);
  if (cursor < 0)
    return null;
  const asks = lines.slice(0, start).filter((l) => /\btrust\b/i.test(l) && /\b(folder|files|directory|contents|project|workspace)\b/i.test(l));
  if (!asks.length)
    return null;
  const question = [...asks].reverse().find((l) => l.includes("?")) ?? asks[asks.length - 1];
  return { question, options, context: null, submit: null, cursor };
}
function promptWraps(raw, line) {
  if (!line || !raw || /^[\s│┃║]/.test(raw) || /[│┃║]\s*$/.test(raw))
    return false;
  if (OPTION.test(line) || CLOSING.test(line) || allIn(line, "─━═╭╮╰╯"))
    return false;
  return !HINT.test(line.replace(/\([^()]*\)/g, ""));
}
function promptJoin(label, more) {
  if (!label)
    return more;
  const l = graphemes(label);
  return cellWidth(l[l.length - 1]) === 2 && cellWidth(graphemes(more)[0] ?? "") === 2 ? label + more : `${label} ${more}`;
}
var HINT = /(\b(enter|return)\b|⏎|↵)\s*(to\s+)?(select|confirm|continue|submit|choose|toggle)\b|\besc(ape)?\b\s*(to\s+)?(cancel|go back|back|close|dismiss|exit|skip)\b/i;
function hintRow(lines) {
  let seen = 0;
  for (let i = lines.length - 1;i >= 0 && seen < 6; i--) {
    const t = lines[i].replace(FRAME, "");
    if (!t)
      continue;
    seen++;
    if (HINT.test(t.replace(/\([^()]*\)/g, "")))
      return i;
  }
  return -1;
}
var allIn = (s, set) => [...s].every((c) => set.includes(c));
var isBlank = (g) => g.trim() === "";
function firstWordCells(s) {
  let n = 0;
  for (const g of graphemes(s)) {
    if (isBlank(g))
      break;
    n += cellWidth(g);
  }
  return n;
}
function lastWordCells(s) {
  const gs = graphemes(s);
  let n = 0;
  for (let k = gs.length - 1;k >= 0 && !isBlank(gs[k]); k--)
    n += cellWidth(gs[k]);
  return n;
}
function screenText(rows) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi && !rows[lo].trim())
    lo++;
  while (hi > lo && !rows[hi - 1].trim())
    hi--;
  if (lo === hi)
    return "";
  let indent = -1;
  for (const l of rows.slice(lo, hi)) {
    if (!l.trim())
      continue;
    const n = l.length - l.replace(/^ +/, "").length;
    if (indent < 0 || n < indent)
      indent = n;
  }
  return rows.slice(lo, hi).map((l) => l.replace(/ +$/, "").slice(indent)).join(`
`);
}
function promptContext(raw, q) {
  let i = q - 1;
  while (i >= 0) {
    const t = raw[i].trim();
    if (t && allIn(t, "─━═╭╮"))
      break;
    i--;
  }
  const clipped = i < 0;
  const region = raw.slice(i + 1, q);
  let boxed = !clipped && raw[i].trim().startsWith("╭");
  if (clipped) {
    const rows = region.map((l) => l.trim()).filter(Boolean);
    boxed = rows.length > 0 && rows.every((t) => t.startsWith("│") && t.endsWith("│") && [...t].length >= 2);
  }
  let width = 0;
  for (const l of raw.slice(Math.max(i, 0), q)) {
    const t = l.trim();
    if (t && allIn(t, "─━═╭╮╌┄┈╍"))
      width = Math.max(width, textWidth(l.replace(/ +$/, "")));
  }
  if (width === 0)
    for (const l of raw)
      width = Math.max(width, textWidth(l.replace(/ +$/, "")));
  width--;
  const blocks = [];
  let open = false;
  for (let line of region) {
    line = line.replace(/ +$/, "");
    let edge = width;
    let indented = /^ {3}/.test(line);
    if (boxed) {
      const lead = line.length - line.replace(/^ +/, "").length;
      line = line.slice(lead);
      if (line.startsWith("│"))
        line = line.slice(1);
      if (line.endsWith("│")) {
        line = line.slice(0, -1);
        edge = width - 2;
      }
      indented = /^ {3}/.test(line);
      line = " ".repeat(lead + 1) + line.replace(/ +$/, "");
    }
    const t = line.trim();
    if (!t || allIn(t, "╌┄┈╍")) {
      open = false;
      continue;
    }
    const quoted = t.startsWith("│");
    const text = quoted ? t.slice(1).replace(/^ /, "") : t;
    const r = { text, cells: textWidth(line) + (width - edge) };
    const last = blocks[blocks.length - 1];
    if (open && last && last.quoted === quoted)
      last.rows.push(r);
    else {
      blocks.push({ quoted, indented, rows: [r] });
      open = true;
    }
  }
  const unwrap = (rows) => {
    const out = [];
    rows.forEach((r, k) => {
      const prev = rows[k - 1];
      if (prev && prev.cells + 1 + firstWordCells(r.text) > width) {
        const full = prev.cells + cellWidth(graphemes(r.text)[0] ?? "") > width;
        const sep = full && lastWordCells(prev.text) + firstWordCells(r.text) > width - 4 ? "" : " ";
        out[out.length - 1] += sep + r.text;
      } else
        out.push(r.text);
    });
    return out;
  };
  const lines = (b) => unwrap(b.rows).join(`
`);
  const prose = (b) => b.rows.map((r) => r.text.trim()).join(" ");
  const rawText = () => {
    const text = screenText(region);
    return text ? { title: "", detail: [], command: null, notes: [], ...clipped && { clipped }, raw: text } : null;
  };
  if (!blocks.length)
    return null;
  const context = { title: "", detail: [], command: null, notes: [], ...clipped && { clipped } };
  let rest = blocks;
  if (!clipped || !blocks[0].quoted && !(boxed && blocks[0].indented)) {
    if (blocks[0].quoted)
      return rawText();
    const head = unwrap(blocks[0].rows);
    if (clipped)
      context.detail.push(...head);
    else {
      context.title = head[0];
      context.detail.push(...head.slice(1));
    }
    rest = blocks.slice(1);
  }
  const c = rest.findIndex((b) => b.quoted);
  if (c >= 0) {
    context.command = lines(rest[c]);
    for (const b of rest.slice(0, c))
      context.detail.push(prose(b));
    for (const b of rest.slice(c + 1))
      context.notes.push(prose(b));
  } else if (boxed && rest[0]?.indented) {
    context.command = clipped ? lines(rest[0]) : rest[0].rows[0].text;
    if (!clipped)
      context.detail.push(...rest[0].rows.slice(1).map((r) => r.text));
    for (const b of rest.slice(1))
      context.notes.push(prose(b));
  } else {
    return rawText();
  }
  return context;
}
var BARS = new Set("│┃║");
function dividerColumn(lines) {
  const hits = new Map;
  const texted = new Map;
  const righted = new Map;
  let rows = 0;
  for (const line of lines) {
    if (!/\S/.test(line))
      continue;
    rows++;
    let col = 0;
    let text = false;
    const pending = [];
    for (const ch of graphemes(line)) {
      if (BARS.has(ch)) {
        if (col > 0) {
          hits.set(col, (hits.get(col) ?? 0) + 1);
          pending.push(col);
        }
        if (text)
          texted.set(col, (texted.get(col) ?? 0) + 1);
      } else if (/\S/.test(ch)) {
        text = true;
        for (const pc of pending)
          righted.set(pc, (righted.get(pc) ?? 0) + 1);
        pending.length = 0;
      }
      col += cellWidth(ch);
    }
  }
  let top = null;
  for (const e of hits) {
    if ((texted.get(e[0]) ?? 0) < 2 || (righted.get(e[0]) ?? 0) < 2)
      continue;
    if (!top || e[1] > top[1] || e[1] === top[1] && e[0] < top[0])
      top = e;
  }
  if (rows < 4 || !top || top[1] * 2 < rows)
    return null;
  return top[0];
}
function prefixColumns(line, columns) {
  let col = 0;
  let out = "";
  for (const ch of graphemes(line)) {
    col += cellWidth(ch);
    if (col > columns)
      break;
    out += ch;
  }
  return out;
}
export {
  agyApprovalRow,
  blankHcNotes,
  dialogShows,
  dividerColumn,
  inputBoxBelow,
  inputBoxShows,
  isFreeText,
  isSameQuestion,
  moveKeys,
  ompApproval,
  ompApprovalRow,
  parsePrompt,
  rowOfOption,
  samePrompt,
  stepsTo,
  underInputBox
};
