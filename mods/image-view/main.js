// Pictures large, opened by chat-view as a dialog with props
// { images: [{ path, draw }], index }: `path` is the file, `draw` what image() takes.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, exec, appHome, theme, notify, settings } from "herdr";

const LEAST = 0.1, MOST = 12, STEP = 1.4, CLICK = 2.5;
// Bound rather than heard in on_key_down: the app's own keys (Cmd+= zooms it) come before that.
const KEYS = {
  "cmd-c": (v, cx) => v.copy(cx),
  "cmd-=": (v, cx) => v.zoomTo(v.zoom * STEP, cx),
  "cmd-+": (v, cx) => v.zoomTo(v.zoom * STEP, cx),
  "cmd--": (v, cx) => v.zoomTo(v.zoom / STEP, cx),
  "cmd-0": (v, cx) => v.zoomTo(1, cx),
};
const icon = (name, color) => svg(`mods/chat-view/icons/${name}.svg`).size(14).flex_none().text_color(color);
const px = (n) => n / (settings().zoom ?? 1); // events and sizes come in window px

// As in chat-view/source.js: a mod can't import from another.
async function scaled(path, height) {
  const r = await exec(`${appHome()}/mods/chat-view/scaled.sh`, [path, String(Math.round(height))]);
  const [, width, tall, draw] = /^(\d+) (\d+) (.+)/.exec(r.stdout) ?? [];
  if (!draw) throw new Error(r.stderr.trim() || "not a picture");
  return { draw, width: Number(width), height: Number(tall) };
}

export default class ImageView extends View {
  init(_props, cx) {
    this.index = props()?.index ?? 0;
    this.box = { width: 0, height: 0 };
    this.made = new Map(); // "height path" -> scaled(); null while it is being made
    this.fit();
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.bind_keys(Object.keys(KEYS).map((keystroke) => ({ keystroke, action: `image-view-${keystroke}`, context: "ImageView" })));
  }

  now() { return props()?.images?.[this.index]; }

  // ---- where the picture lies: `zoom` times the fitted size, x and y off the middle ----

  fit() { Object.assign(this, { zoom: 1, x: 0, y: 0, drag: null }); }

  /** The picture's size on screen when fitted; null until its own size is known. */
  fitted() {
    const { width, height } = this.box, size = this.size;
    if (!size || !width || !height) return null;
    const k = Math.min(width / size.width, height / size.height, 1);
    return { width: size.width * k, height: size.height * k };
  }

  move(x, y) {
    const f = this.fitted();
    if (!f) return;
    const over = (side) => Math.max(0, (f[side] * this.zoom - this.box[side]) / 2);
    const keep = (n, most) => Math.max(-most, Math.min(most, n));
    this.x = keep(x, over("width"));
    this.y = keep(y, over("height"));
  }

  /** Zooms so that what lies at `at` (from the box's corner; default its middle) stays there. */
  zoomTo(zoom, cx, at) {
    const next = Math.max(LEAST, Math.min(MOST, Math.abs(zoom - 1) < 0.04 ? 1 : zoom)), k = next / this.zoom;
    const px = at ? at.x - this.box.width / 2 : 0, py = at ? at.y - this.box.height / 2 : 0;
    this.zoom = next;
    this.move(px - (px - this.x) * k, py - (py - this.y) * k);
    cx.notify();
  }

  point(e) { return e.local_position && { x: px(e.local_position.x), y: px(e.local_position.y) }; }

  wheel(e, cx) {
    cx.stop_propagation();
    if (e.delta_lines || e.modifiers.platform || e.modifiers.control) return this.zoomTo(this.zoom * Math.exp(Math.max(-60, Math.min(60, px(e.delta.y))) / 200), cx, this.point(e));
    this.move(this.x + px(e.delta.x), this.y + px(e.delta.y)); // a trackpad: two fingers move, a pinch zooms
    cx.notify();
  }

  press(e) { this.drag = { from: e.position, x: this.x, y: this.y, at: this.point(e), moved: false }; }

  dragged(e, cx) {
    const d = this.drag;
    if (!d) return;
    const dx = px(e.position.x - d.from.x), dy = px(e.position.y - d.from.y);
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    this.move(d.x + dx, d.y + dy);
    cx.notify();
  }

  released(cx) {
    const d = this.drag;
    this.drag = null;
    if (!d || d.moved) return;
    if (this.zoom !== 1) this.fit();
    else this.zoomTo(CLICK, cx, d.at);
    cx.notify();
  }

  // ---- what is shown ----

  page(by, cx) {
    const n = props().images.length;
    this.index = (this.index + by + n) % n;
    this.fit();
    this.size = null;
    this.prepare(cx);
    cx.notify();
  }

  /** The picture's size, and a copy that looks right at the fitted one. */
  prepare(cx) {
    const now = this.now(), { width, height } = this.box;
    if (!now || !height) return;
    const known = this.made.get(now.path);
    if (known) this.size = known;
    if (known !== undefined) return;
    this.made.set(now.path, null);
    cx.spawn(async (cx) => {
      try {
        const first = await scaled(now.path, height);
        const tall = Math.min(height, (first.height * width) / first.width);
        this.made.set(now.path, tall < height * 0.98 ? await scaled(now.path, tall) : first);
      } catch (e) { notify({ title: "Couldn't show the image", body: String(e?.message ?? e), level: "error" }); }
      if (this.now()?.path === now.path) this.size = this.made.get(now.path) ?? this.size;
      cx.notify();
    });
  }

  resized({ width, height }, cx) {
    const first = !this.box.height, mine = (this.sizing = (this.sizing ?? 0) + 1);
    this.box = { width: px(width), height: px(height) };
    this.move(this.x, this.y);
    cx.notify();
    if (first) return this.prepare(cx);
    cx.spawn(async (cx) => { // new copies once the window holds still
      await cx.sleep(200);
      if (mine !== this.sizing) return;
      this.made.clear();
      this.prepare(cx);
    });
  }

  // As a PNG, which is what other apps paste.
  copy(cx) {
    const now = this.now();
    if (!now || this.copied === "copying") return;
    this.copied = "copying";
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", `
          set -e # full paths: GNU versions of these may come first
          png=$(/usr/bin/mktemp -t herdr-image)
          trap 'rm -f "$png"' EXIT
          /usr/bin/sips -s format png "$1" --out "$png" >/dev/null
          /usr/bin/osascript -e 'on run argv' -e 'set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)' -e 'end run' "$png"`, "sh", now.path]);
        if (r.code !== 0) throw new Error(r.stderr.trim());
        this.copied = now.path;
      } catch (e) {
        this.copied = null;
        notify({ title: "Couldn't copy the image", body: String(e?.message ?? e), level: "error" });
      }
      cx.notify();
      await cx.sleep(1500);
      if (this.copied === now.path) { this.copied = null; cx.notify(); }
    });
  }

  open(path) {
    exec("open", [path]).catch((e) => notify({ title: "Couldn't open the image", body: String(e?.message ?? e), level: "error" }));
  }

  key(e, cx) {
    const zoom = { "=": STEP, "+": STEP, "-": 1 / STEP }[e.key], by = { left: -1, right: 1 }[e.key];
    if (e.key === "escape" || e.key === "space") closeOverlay(props().overlay);
    else if (zoom) this.zoomTo(this.zoom * zoom, cx);
    else if (e.key === "0") this.zoomTo(1, cx);
    else if (by) this.page(by, cx);
    else return;
    cx.stop_propagation();
  }

  render(_cx) {
    const t = theme(), { images = [], overlay } = props() ?? {}, now = images[this.index], f = this.fitted();
    const name = now?.path.split("/").pop() ?? ""; // a session's own pictures are named by hash
    const press = (id, tip, action, child) =>
      h_flex().id(id).h(28).min_w(28).flex_none().items_center().justify_center().rounded(7).cursor_pointer().tooltip(tip).hover((s) => s.bg(t.hover)).on_click(action).child(child);
    const button = (id, glyph, tip, action) => press(id, tip, action, icon(glyph, t.muted));
    const side = (id, glyph, tip, by) =>
      h_flex().w(44).flex_none().items_center().justify_center().when(images.length > 1, (el) => el.child(button(id, glyph, tip, (_e, cx) => this.page(by, cx))));
    const w = f ? f.width * this.zoom : 0, h = f ? f.height * this.zoom : 0;
    return v_flex().id("image-view").size_full().min_h(0).rounded(12).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .track_focus(this.handle).key_context("ImageView").on_key_down((e, cx) => this.key(e, cx))
      .map((el) => Object.entries(KEYS).reduce((out, [key, act]) => out.on_action(`image-view-${key}`, (_e, cx) => act(this, cx)), el))
      .child(h_flex().w_full().h(42).flex_none().px(8).pl(16).gap(4).items_center().text_size(12.5)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(/^[0-9a-f]{16,}\./.test(name) ? "Image" : name))
        .when(images.length > 1, (el) => el.child(div().px(8).text_color(t.muted).child(`${this.index + 1} / ${images.length}`)))
        .child(button("smaller", "minus", "Zoom out (-)", (_e, cx) => this.zoomTo(this.zoom / STEP, cx)))
        .child(press("fit", "Fit (0)", (_e, cx) => this.zoomTo(1, cx), div().w(44).text_center().text_color(t.muted).child(this.zoom === 1 ? "Fit" : `${this.zoom.toFixed(this.zoom < 1 ? 2 : 1)}×`)))
        .child(button("larger", "plus", "Zoom in (+)", (_e, cx) => this.zoomTo(this.zoom * STEP, cx)))
        .child(button("copy", this.copied === now?.path ? "check" : "copy", "Copy image (Cmd+C)", (_e, cx) => this.copy(cx)))
        .child(button("open", "monitor", "Open in Preview", () => this.open(now.path)))
        .child(button("close", "x", "Close (Esc)", () => closeOverlay(overlay))))
      .child(h_flex().flex_1().min_h(0).w_full().mb(16).items_stretch().overflow_hidden()
        .child(side("previous", "chevron-left", "Previous", -1))
        .child(div().id("canvas").relative().flex_1().min_w(0).min_h(0).overflow_hidden()
          .on_size_change((size, cx) => this.resized(size, cx))
          .on_scroll_wheel((e, cx) => this.wheel(e, cx))
          .on_pinch((e, cx) => this.zoomTo(this.zoom * (1 + e.delta), cx, this.point(e)))
          .on_mouse_down("left", (e) => this.press(e))
          .on_window_mouse_move((e, cx) => this.dragged(e, cx))
          .on_window_mouse_up("left", (_e, cx) => this.released(cx))
          .when(this.zoom > 1, (el) => (this.drag ? el.cursor_grabbing() : el.cursor_grab())).when(this.zoom <= 1, (el) => el.cursor_pointer())
          .when(Boolean(f), (el) => el.child(div().absolute().left((this.box.width - w) / 2 + this.x).top((this.box.height - h) / 2 + this.y).w(w).h(h)
            .child(image(this.zoom <= 1 ? this.size.draw : now.draw).w(w).h(h)))))
        .child(side("next", "chevron-right", "Next", 1)));
  }
}
