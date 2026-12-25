// bun test tests/track.test.js: the chat's scrolling played without a window. A row's real height
// is told only once it was drawn, as in the app, and is not what was guessed.
import { expect, test } from "bun:test";
import { Track, TAIL } from "../mods/chat-view/track.js";

const VIEW = 640;
let seed = 1;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function chat(count) {
  seed = 7;
  const rows = [], real = new Map(), track = new Track();
  const add = (id) => { rows.push({ type: "item", id, item: { kind: random() < 0.4 ? "user" : "assistant", text: "word ".repeat(1 + random() * 400) } }); };
  for (let i = 0; i < count; i++) add(`r${i}`);
  const height = (r) => { if (!real.has(r.id)) real.set(r.id, Math.max(24, track.tall(r) * (0.6 + random() * 0.9))); return real.get(r.id); };
  const at = { y: 0 };
  const total = () => track.over + (track.to ? track.under : track.span(track.drawn().after[0], rows.length)) + TAIL;
  /** Draws a frame: where each row drawn stands on screen, by its real height. */
  const frame = (list = rows) => {
    track.set(list);
    const { before, after } = track.drawn(), tops = new Map();
    let y = track.over;
    for (const i of before.toReversed()) tops.set(list[i].id, y -= height(list[i]));
    y = track.over;
    for (const i of after) { tops.set(list[i].id, y); y += height(list[i]); }
    if (track.keep !== null) at.y = track.over + track.keep;
    track.keep = null;
    for (const i of [...before, ...after]) track.heights.set(list[i].id, height(list[i]));
    at.y = Math.max(0, Math.min(at.y, total() - VIEW));
    return new Map([...tops].map(([id, top]) => [id, top - at.y + track.shift]).filter(([id, top]) => top < VIEW && top + real.get(id) > 0));
  };
  /** At rest: the room is then what the rows take. */
  const settle = () => {
    for (let i = 0; i < 20; i++) { track.look(at.y, VIEW); frame(); }
    expect(Math.abs(track.over - track.span(0, track.rows.findIndex((r) => r.id === track.pivot)))).toBeLessThan(1);
  };
  frame();
  at.y = Infinity;
  frame();
  settle();
  return { rows, track, at, total, frame, settle, height };
}

/** How far what is in both frames went, at most and at least. */
const moves = (a, b) => [...a.keys()].filter((id) => b.has(id)).map((id) => b.get(id) - a.get(id));

for (const steps of [150, 2000]) test(`a drag of ${steps} steps to the first row and back never jumps`, () => {
  const c = chat(600), all = c.total();
  let was = c.frame(), pointer = 1;
  const drag = (to) => {
    const before = c.at.y;
    pointer = to;
    c.at.y = pointer * (c.total() - VIEW);
    const by = c.at.y - before;
    for (let i = 0; i < 3 && c.track.look(c.at.y, VIEW, { dragging: true }); i++) c.frame();
    const now = c.frame();
    expect(now.size).toBeGreaterThan(0);
    for (const m of moves(was, now)) expect(Math.abs(m + by)).toBeLessThan(8 + Math.abs(by) * 0.5);
    was = now;
  };
  for (let i = 1; i <= steps; i++) drag(1 - i / steps);
  expect(Math.abs(c.total() - all)).toBeLessThan(all * 0.01);
  expect(Math.abs(was.get("r0"))).toBeLessThan(1);
  for (let i = 1; i <= steps; i++) drag(i / steps);
  expect(was.has("r599")).toBe(true);
});

test("setting the room right after a drag moves nothing in view", () => {
  const c = chat(600);
  c.at.y = 0.4 * c.total();
  for (let i = 0; i < 4; i++) { c.track.look(c.at.y, VIEW, { dragging: true }); c.frame(); }
  const was = c.frame();
  c.settle();
  const by = moves(was, c.frame());
  expect(by.length).toBe(was.size);
  for (const m of by) expect(Math.abs(m)).toBeLessThan(1);
});

test("older messages coming move nothing in view", () => {
  const c = chat(200);
  c.at.y = 0.5 * c.total();
  c.settle();
  const was = c.frame(), older = Array.from({ length: 150 }, (_, i) => ({ type: "item", id: `o${i}`, item: { kind: "assistant", text: "older ".repeat(i) } }));
  const list = [...older, ...c.rows];
  for (let i = 0; i < 5; i++) { c.frame(list); c.track.look(c.at.y, VIEW); }
  for (const m of moves(was, c.frame(list))) expect(Math.abs(m)).toBeLessThan(1);
});

test("a jump starts from what is in view, goes one way, and ends at its row", () => {
  const c = chat(600);
  for (const to of [3, 300, 301, 295, 0, 599, 598, 420]) {
    const was = c.frame(), id = `r${to}`;
    const [a, b] = c.track.near(to, VIEW);
    for (let i = a; i < b; i++) c.track.heights.set(`r${i}`, c.height(c.rows[i])); // drawn unseen
    c.track.jump(to, c.at.y, VIEW);
    const start = c.frame(), by = moves(was, start);
    expect(by.length).toBe(was.size);
    for (const m of by) expect(Math.abs(m)).toBeLessThan(1);
    const far = Math.abs(c.track.shift);
    c.track.shift = 0;
    const end = c.frame();
    expect(end.has(id)).toBe(true);
    if (c.at.y + VIEW < c.total() - 1) expect(Math.abs(end.get(id) + 8)).toBeLessThan(1);
    expect(far).toBeLessThan(VIEW * 8);
    c.track.land();
    for (const m of moves(end, c.frame())) expect(Math.abs(m)).toBeLessThan(1);
    c.settle();
    for (const m of moves(end, c.frame())) expect(Math.abs(m)).toBeLessThan(1);
  }
});
