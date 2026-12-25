// Pictures at full size, opened by chat-view as a dialog with props
// { images: [{ path, draw }], index }: `path` is the file, `draw` what image() takes.
// Left and right page, a click switches between fitted and actual size, Esc closes.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, exec, theme, notify } from "herdr";

const icon = (name, color) => svg(`mods/chat-view/icons/${name}.svg`).size(14).flex_none().text_color(color);

export default class ImageView extends View {
  init(_props, cx) {
    this.index = props()?.index ?? 0;
    this.actual = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  page(by, cx) {
    const n = props().images.length;
    this.index = (this.index + by + n) % n;
    this.actual = false;
    cx.notify();
  }

  open(path) {
    exec("open", [path]).catch((e) => notify({ title: "Couldn't open the image", body: String(e?.message ?? e), level: "error" }));
  }

  render(_cx) {
    const t = theme(), { images = [], overlay } = props() ?? {}, now = images[this.index];
    const name = now?.path.split("/").pop() ?? ""; // a session's own pictures are named by hash
    const close = () => closeOverlay(overlay);
    const button = (id, name, tip, action) =>
      h_flex().id(id).size(28).flex_none().items_center().justify_center().rounded(7).cursor_pointer().tooltip(tip).hover((s) => s.bg(t.hover)).on_click(action).child(icon(name, t.muted));
    const side = (id, name, tip, by) =>
      h_flex().w(44).flex_none().items_center().justify_center().when(images.length > 1, (el) => el.child(button(id, name, tip, (_e, cx) => this.page(by, cx))));
    const picture = () => now && image(now.draw);
    return v_flex().id("image-view").size_full().min_h(0).rounded(12).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" || e.key === "space") close();
        else if (e.key === "left" || e.key === "right") this.page(e.key === "left" ? -1 : 1, cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().w_full().h(42).flex_none().px(8).pl(16).gap(4).items_center().text_size(12.5)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(/^[0-9a-f]{16,}\./.test(name) ? "Image" : name))
        .when(images.length > 1, (el) => el.child(div().px(8).text_color(t.dim).child(`${this.index + 1} / ${images.length}`)))
        .child(button("open", "monitor", "Open in Preview", () => this.open(now.path)))
        .child(button("close", "x", "Close", close)))
      .when(Boolean(now), (el) => el.child(this.actual
        ? div().id("actual").flex_1().min_h(0).w_full().overflow_scroll().cursor_pointer().on_click((_e, cx) => { this.actual = false; cx.notify(); }).child(picture().flex_none())
        : h_flex().flex_1().min_h(0).w_full().mb(16).items_stretch().overflow_hidden()
          .child(side("previous", "chevron-left", "Previous", -1))
          .child(div().id("fitted").flex_1().min_w(0).min_h(0).cursor_pointer().tooltip("Actual size").on_click((_e, cx) => { this.actual = true; cx.notify(); }).child(picture().size_full()))
          .child(side("next", "chevron-right", "Next", 1))));
  }
}
