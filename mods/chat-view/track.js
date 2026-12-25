// Where the chat's rows are: which of them are drawn, the room there is for all, and where the
// view goes. Nothing is drawn here, so tests/track.test.js can scroll, drag and jump without a window.
import { guess } from "./turns.js";

const FIRST = 40; // rows drawn at the end of a chat
const MOST = 120; // and left drawn there: a redraw takes about 0.15 ms each, and Herdr stops long ones
export const TAIL = 20; // the room below the last row

/** The row with this id. A run of steps is named after its first, which older messages can change. */
export const place = (rows, id) => (id ? rows.findIndex((r) => r.id === id || r.items?.some((it) => `steps-${it.id}` === id)) : -1);

/**
 * Rows are laid out from one of them, the pivot: those before it stand on the floor of a box
 * `over` tall, it and the others hang from the ceiling of one `under` tall. The boxes keep their
 * height while rows come, go and find theirs, so nothing in view moves and the scroll bar stays
 * under the pointer.
 */
export class Track {
  constructor() { this.clear(); }

  clear() {
    this.rows = [];
    this.first = this.last = 0; // drawn from `first` up to `last`
    this.from = this.to = null; // the ids of those: null for the last FIRST, and to the end and what comes
    this.pivot = null; // its id
    this.over = this.under = 0;
    this.heights = new Map(); // row id -> its height, once drawn
    this.guesses = new Map(); // row id -> guess() of it, until then
    this.keep = null; // where the view is to go in the next frame, from the pivot
    this.lastY = 0;
    this.leaving = []; // ids of rows drawn only until a jump has left them
    this.shift = 0; // how far off its place all is drawn, at the start of a jump
  }

  /** The rows as they are now. */
  set(rows) {
    this.rows = rows;
    const first = place(rows, this.from), end = place(rows, this.to);
    this.first = first < 0 ? Math.max(0, rows.length - FIRST) : first;
    this.last = end < this.first ? rows.length : end + 1;
    if (this.last === rows.length) this.to = null;
    if (!rows.length) return void (this.pivot = null);
    this.from = rows[this.first].id;
    const p = place(rows, this.pivot), at = Math.max(this.first, Math.min(this.last - 1, p));
    if (p < 0) [this.over, this.under] = [this.span(0, at), this.span(at, rows.length)];
    else {
      const by = this.span(p, at) - this.span(at, p);
      this.over += by;
      this.under -= by;
    }
    this.pivot = rows[at].id;
  }

  /** The rows to draw, in the order they stand: before the pivot, and from it on. */
  drawn() {
    const { rows, first, last } = this, p = place(rows, this.pivot), left = this.leaving.map((id) => place(rows, id)).filter((i) => i >= 0 && (i < first || i >= last));
    const range = (a, b) => Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);
    return { before: [...left.filter((i) => i < first), ...range(first, p)], after: [...range(Math.max(p, first), last), ...left.filter((i) => i >= last)] };
  }

  tall(r) {
    if (!this.heights.has(r.id) && !this.guesses.has(r.id)) this.guesses.set(r.id, guess(r));
    return this.heights.get(r.id) ?? this.guesses.get(r.id);
  }

  /** The height of the rows from..to. */
  span(from, to) {
    let sum = 0;
    for (let i = from; i < to; i++) sum += this.tall(this.rows[i]);
    return sum;
  }

  /** Where row `i` begins, counted along the rows between it and the pivot. */
  top(i) {
    const p = place(this.rows, this.pivot);
    return this.over - this.span(i, p) + this.span(p, i);
  }

  // ---- scrolling ----

  /** The view, `height` tall, is at `y`: sees to it that rows are drawn there. True: draw again. */
  look(y, height, { dragging = false, end = false } = {}) {
    const { rows, first, last } = this, resting = y === this.lastY;
    if (!rows.length || this.keep !== null || this.leaving.length) return false;
    const p = place(rows, this.pivot), eased = dragging && this.ease(p, y, height);
    if (!dragging) this.lastY = y;
    const top = this.top(first), bottom = this.top(last), ahead = height * (dragging ? 1 : 2); // fewer rows are drawn sooner
    if ((first > 0 && y < top - height) || (last < rows.length && y > bottom)) this.far(y, height, top, bottom, dragging);
    else if ((first > 0 && y < top + ahead) || (last < rows.length && y + height > bottom - ahead)) this.around(p, y - this.over, height, dragging);
    else if (last - first > MOST && end) this.toEnd();
    else return eased || (!dragging && (resting || top < height * 2) && this.trueUp(p, y));
    return true;
  }

  /** Draws the last rows only. */
  toEnd() {
    this.from = this.to = null;
    this.land();
  }

  // Heights turned out other than guessed, or older messages came: the room is set right,
  // what is in view staying where it is. Not under a drag, which counts on the room as it is.
  trueUp(p, y) {
    const over = this.span(0, p), under = this.span(p, this.rows.length), moved = Math.abs(over - this.over) >= 1;
    if (!moved && Math.abs(under - this.under) < 1) return false;
    if (moved) {
      this.keep = y - this.over;
      this.over = over;
    }
    this.under = under;
    return true;
  }

  // Under a drag, what the guesses were off by goes a little with every move, as a share of the
  // way left to that end: the chat's first and last rows meet the ends of the bar.
  ease(p, y, height) {
    const by = y - this.lastY, { over, under } = this;
    const off = by < 0 ? over - this.span(0, p) : under - this.span(p, this.rows.length);
    const shift = off * by / Math.max(1, Math.abs(by), by < 0 ? this.lastY : over + under - height - this.lastY);
    if (Math.abs(shift) < 4 && Math.abs(off) >= 4 && y > 0) return false; // wait for more of a move
    this.lastY = y;
    this.over += shift;
    this.under -= shift;
    return shift !== 0;
  }

  /** Draws the rows in view and some screens of them before and after; the view is at `y` from row `p`. */
  around(p, y, height, dragging) {
    const { rows } = this, more = height * (dragging ? 2 : 4);
    let from = p, to, at = 0; // where `from`, then `to`, begins
    while (from > 0 && at > y - more) at -= this.tall(rows[--from]);
    while (from < rows.length - 1 && at + this.tall(rows[from]) < y - more) at += this.tall(rows[from++]);
    for (to = from; to < rows.length && at < y + height + more; to++) at += this.tall(rows[to]);
    this.draw(from, Math.max(to, from + 1));
  }

  /** Draws the rows around `y`, far from those drawn from `top` to `bottom`: found by its share of the room there. */
  far(y, height, top, bottom, dragging) {
    const { rows, first, last } = this, all = this.over + this.under, before = y < top;
    const from = before ? 0 : last, to = before ? first : rows.length, room = before ? top : all - bottom;
    let left = (before ? y : y - bottom) * this.span(from, to) / Math.max(1, room), i = from;
    while (i < to - 1 && left > this.tall(rows[i])) left -= this.tall(rows[i++]);
    this.pivot = rows[i].id;
    this.over = Math.max(0, y - left);
    this.under = all - this.over;
    this.around(i, left, height, dragging);
  }

  draw(from, to) {
    this.from = this.rows[from].id;
    this.to = to < this.rows.length ? this.rows[to - 1].id : null;
  }

  // ---- jumping ----

  /** The rows a view tall before and after row `i`. */
  near(i, height) {
    let from = i, to = i;
    for (let at = 0; from > 0 && at < height; ) at += this.tall(this.rows[--from]);
    for (let at = 0; to < this.rows.length && at < height + 8; ) at += this.tall(this.rows[to++]);
    return [from, to];
  }

  /**
   * Goes from `y` to row `i`, or as near as the end lets it. The rows in view stay drawn next to
   * those there, without the ones between, and `shift` is how far off all must be drawn for them
   * to be where they were: letting it go to 0 rolls the view over, however far it is.
   */
  jump(i, y, height) {
    const { rows } = this, [from, to] = this.near(i, height);
    let a = this.first;
    while (a < this.last - 1 && this.top(a + 1) <= y) a++;
    let b = a + 1;
    while (b < this.last && this.top(b) < y + height) b++;
    const was = this.top(a) - y, apart = b < from || a > to;
    this.leaving = apart ? rows.slice(a, b).map((r) => r.id) : [];
    if (apart) this.draw(from, to);
    else this.draw(Math.min(from, a), Math.max(to, b));
    this.pivot = rows[i].id;
    this.over = this.span(0, i);
    this.under = this.span(i, rows.length);
    this.keep = Math.max(-this.over, Math.min(8, this.under + TAIL - height));
    const now = !apart ? this.top(a) : a > to ? this.top(to) : this.top(from) - this.span(a, b);
    this.shift = was - (now - this.over - this.keep);
  }

  /** The jump is over. */
  land() {
    this.leaving = [];
    this.shift = 0;
  }
}
