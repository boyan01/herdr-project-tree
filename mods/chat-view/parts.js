// Drawing without state: icons, a tool's detail, the lines under a composer.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { settings, theme } from "herdr";
import { isTodo, lineDiff } from "./turns.js";

export const icon = (name, size, color) => svg(`mods/chat-view/icons/${name}.svg`).size(size).flex_none().text_color(color);
export const spinner = (size, color) => svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(color).spin(900);
export const mono = () => settings().font_family ?? "JetBrains Mono";

const MAX_LINES = 200;
const clip = (s, n = 6000) => (s.length > n ? s.slice(0, n) + "\n…" : s);

/** A Markdown fence no run of backticks inside `code` can close. */
function fenced(code) {
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${code}\n${fence}`;
}

const diff = (t, id, before, after) => changes(t, id, lineDiff(before ?? "", after ?? ""));
const patch = (t, id, text) => changes(t, id, text.split("\n").map((l) => (/^[-+]/.test(l) ? { op: l[0], text: l.slice(1) } : { op: " ", text: l.replace(/^ /, "") })));

function changes(t, id, lines) {
  const ink = { "-": t.ansi1, "+": t.ansi2, " ": t.muted };
  return v_flex().id(id).w_full().rounded(8).border_1().border_color(t.border).overflow_hidden().py(4)
    .font_family(mono()).text_size(11.5).children(
      lines.slice(0, MAX_LINES).map((l, i) =>
        h_flex().id(`${id}-${i}`).w_full().px(8).gap(8).items_start()
          .when(l.op !== " ", (el) => el.bg(/** @type {any} */ (ink[l.op] + "1c")))
          .child(div().w(8).flex_none().text_color(ink[l.op]).child(l.op))
          .child(div().flex_1().min_w(0).text_color(l.op === " " ? t.muted : t.foreground).child(l.text || " "))))
    .when(lines.length > MAX_LINES, (el) => el.child(div().px(8).text_color(t.muted).child(`… ${lines.length - MAX_LINES} more lines`)));
}

export function todoList(t, id, todos, working) {
  return v_flex().w_full().gap(5).children(todos.map((td, i) => {
    const now = td.status === "in_progress", done = td.status === "completed";
    return h_flex().id(`${id}-${i}`).w_full().gap(8).items_start().text_size(12.5)
      .child(div().pt(3).flex_none().child(
        now && working ? spinner(12, t.working) : icon(done ? "circle-check" : now ? "circle-dot" : "circle", 12, done ? t.done : now ? t.foreground : t.dim)))
      .child(div().flex_1().min_w(0).text_color(done ? t.dim : t.foreground).when(done, (el) => el.line_through())
        .child((now && working && td.activeForm) || td.content));
  }));
}

/** `copyable(id, text, child)` puts a copy button on what can be copied. */
export function toolDetail(t, id, tool, copyable) {
  const codeBlock = (key, code) => copyable(key, code, div().w_full().text_size(12).child(TextView.markdown(key, fenced(clip(code))).selectable(true)));
  const input = tool.input ?? {}, path = input.file_path ?? input.path;
  const body = v_flex().w_full().gap(6);
  if (typeof input.command === "string") body.child(codeBlock(`${id}-cmd`, input.command));
  else if (typeof input.input === "string") body.child(/^\*\*\* \w+ File: /m.test(input.input) ? patch(t, `${id}-patch`, input.input) : codeBlock(`${id}-in`, input.input));
  else if (tool.name === "Edit") body.child(diff(t, `${id}-diff`, input.old_string, input.new_string));
  else if (tool.name === "MultiEdit") body.children((input.edits ?? []).map((e, i) => diff(t, `${id}-diff${i}`, e.old_string, e.new_string)));
  else if (tool.name === "Write") body.child(codeBlock(`${id}-file`, input.content ?? ""));
  else if (isTodo(tool.name)) return body.child(todoList(t, id, (input.todos ?? input.plan ?? input.steps ?? []).map((x) => ({ ...x, content: x.content ?? x.step ?? x.title })), false));
  else {
    body.children(Object.entries(input).filter(([, v]) => v !== null && v !== "" && v !== tool.summary).map(([k, v]) =>
      h_flex().id(`${id}-in-${k}`).w_full().gap(10).items_start().text_size(12)
        .child(div().w(80).flex_none().truncate().text_color(t.muted).child(k))
        .child(div().flex_1().min_w(0).font_family(mono()).text_size(11.5).text_color(t.muted).child(clip(typeof v === "string" ? v : JSON.stringify(v), 2000)))));
  }
  if (path && path !== tool.summary) body.child(div().font_family(mono()).text_size(11).text_color(t.muted).child(path));
  if (tool.result) {
    body.child(copyable(`${id}-out`, tool.result, div().id(`${id}-result`).w_full().max_h(260).overflow_y_scrollbar().rounded(8).bg(t.surface).px(10).py(8)
      .font_family(mono()).text_size(11.5).text_color(tool.is_error ? t.blocked : t.muted).child(clip(tool.result))));
  }
  return body;
}

/** `made` is source.scaled()'s answer; null while it is being made. */
export const picture = (id, made, height, widest, open) => {
  const ratio = made ? made.width / made.height : 1.5, h = Math.round(Math.min(height, made ? made.height : height, widest / ratio)), w = Math.round(h * ratio);
  return div().id(id).w(w).h(h).flex_none().bg(theme().raised).rounded(8).border_1().border_color(theme().border).overflow_hidden().cursor_pointer().hover((s) => s.opacity(0.85)).on_click(open)
    .when(Boolean(made), (el) => el.child(image(made.draw).w(w).h(h).rounded(8)));
};
