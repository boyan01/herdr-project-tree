// bun test tests/turns.test.js
import { guess, expect, test } from "bun:test";
import { elapsed, imagePaths, lineDiff, merge, modelName, pieces, rows, sender, shorten, stepsSummary, toolSummary, turns, userText } from "../mods/chat-view/turns.js";

const time = (s) => new Date(1.7e12 + s * 1000).toISOString();
const tool = (id, name, s, extra = {}) => ({ id, kind: "tool", time: time(s), tool: { id, name, done: true, input: {}, ...extra } });

const turn = [
  { id: "u", kind: "user", text: "fix it", time: time(0) },
  { id: "t", kind: "thinking", text: "hm", time: time(2) },
  tool("a", "Bash", 4),
  tool("b", "Read", 6),
  { id: "r", kind: "assistant", text: "Found it.", time: time(10) },
  tool("c", "Agent", 12),
  { id: "s", kind: "assistant", text: "Done.", time: time(75) },
];

test("thinking and tools fold into one run; a subagent stands alone", () => {
  const got = rows(turn, false);
  expect(got.map((r) => r.type)).toEqual(["item", "steps", "item", "item", "item", "end"]);
  expect(got[1].tools.map((t) => t.name)).toEqual(["Bash", "Read"]);
  expect(got[1].seconds).toBe(10);
});

test("a finished turn ends with all its replies and its length", () => {
  const end = rows(turn, false).at(-1);
  expect(end.text).toBe("Found it.\n\nDone.");
  expect(end.seconds).toBe(75);
  expect(rows(turn, true).some((r) => r.type === "end")).toBe(false);
});

test("the summary counts an edited file once", () => {
  const edit = (p) => ({ name: "Edit", input: { file_path: p } });
  expect(stepsSummary([{ name: "Bash" }, edit("a"), edit("a"), edit("b")])).toBe("Ran 1 command, edited 2 files");
  expect(stepsSummary([{ name: "mcp__x__memory_search" }, { name: "mcp__x__memory_search" }])).toBe("Memory search ×2");
});

test("merge replaces by id and appends the rest", () => {
  expect(merge([{ id: "1", v: 0 }, { id: "2" }], [{ id: "1", v: 1 }, { id: "3" }])).toEqual([{ id: "1", v: 1 }, { id: "2" }, { id: "3" }]);
});

test("lineDiff rebuilds both sides", () => {
  const a = "one\ntwo\nthree\nfour", b = "one\n2\nthree\nfour\nfive", d = lineDiff(a, b);
  const side = (op) => d.filter((l) => l.op !== op).map((l) => l.text).join("\n");
  expect(side("+")).toBe(a);
  expect(side("-")).toBe(b);
});

test("words", () => {
  expect(modelName("macmini/claude/claude-opus-5-6[1m]")).toBe("Opus 5.6 (1M)");
  expect(elapsed(59.7)).toBe("1m 00s");
  expect(elapsed(3700)).toBe("1h 01m");
});

test("a message another agent sent", () => {
  const text = '<hc from="t7">look at\nthis</hc>';
  expect([userText(text), sender(text)]).toEqual(["look at\nthis", "t7"]);
  expect([userText("a <hc> tag"), sender("a <hc> tag")]).toEqual(["a <hc> tag", null]);
});

test("a picture's path ends at Chinese punctuation", () => {
  expect(imagePaths("/tmp/截图.png，和/tmp/b.png。见（~/c/d.jpg）")).toEqual(["/tmp/截图.png", "/tmp/b.png", "~/c/d.jpg"]);
});

test("Codex scripts and patches say what they do", () => {
  const exec = (input) => toolSummary({ name: "exec", input: { input } });
  expect(exec("// @exec: {}\nawait eval(load('r'))(`git status\nls`)")).toBe("git status");
  expect(exec('await tools.exec_command({"cmd":"rg -n \'x\' src","workdir":"/"})')).toBe("rg -n 'x' src");
  expect(exec("text(1)")).toBe("text(1)");
  const patch = { name: "apply_patch", input: { input: "*** Begin Patch\n*** Update File: a.md\n+x\n*** Add File: b.md\n" } };
  expect(toolSummary(patch)).toBe("a.md, b.md");
  expect(stepsSummary([patch, patch, { name: "exec", input: {} }])).toBe("Ran 1 command, edited 2 files");
});

test("only a really long message is cut", () => {
  expect(shorten("一行\n".repeat(14))).toBe(null);
  expect(shorten("line\n".repeat(40))).toBe("line\n".repeat(12).trimEnd() + "…");
  expect(shorten("字".repeat(5000)).length).toBe(601);
});

test("each message with the reply its turn ended on", () => {
  const got = turns([...turn, { id: "v", kind: "user", text: "", time: time(80) }, { id: "w", kind: "assistant", text: "## 好\n- **a** `b` [c](http://d)\n|--|--|" }]);
  expect(got.map((x) => [x.id, x.text, x.reply])).toEqual([["u", "fix it", "Done."], ["v", "Image", "好 a b c"]]);
  expect(turns([...turn, { id: "x", kind: "user", text: '<hc from="t7">done</hc>' }]).length).toBe(1);
});

test("code blocks and tables are cut out of a message", () => {
  const text = "a\n```js\nlet x\n\n| not | a table |\n```\nb\n\n| h | i |\n|---|:-:|\n| 1 | 2 |\nc | d\n~~~\nopen";
  expect(pieces(text).map((p) => [p.kind, p.copy, p.lang])).toEqual([
    ["text", "a", undefined], ["code", "let x\n\n| not | a table |", "js"], ["text", "b\n", undefined],
    ["table", "| h | i |\n|---|:-:|\n| 1 | 2 |", undefined], ["text", "c | d", undefined], ["code", "open", ""]]);
  expect(pieces(text).map((p) => p.source).join("\n")).toBe(text);
  expect(pieces("just text").length).toBe(1);
});

test("a row's height is guessed near what it is drawn at", () => {
  const row = (kind, text) => ({ type: "item", id: "x", item: { kind, text } });
  expect(guess(row("user", "短"))).toBe(66); // measured in the window, as are the others
  expect(guess({ type: "end" })).toBe(30);
  expect(guess(row("user", "长\n".repeat(200)))).toBe(340); // cut, with "Show all"
  expect(guess(row("assistant", "```\na\nb\n```"))).toBeLessThan(guess(row("assistant", "```\na\nb\nc\n```")));
});
