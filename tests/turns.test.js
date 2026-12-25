// bun test tests/turns.test.js
import { expect, test } from "bun:test";
import { elapsed, lineDiff, merge, modelName, rows, sender, stepsSummary, userText } from "../mods/chat-view/turns.js";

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
