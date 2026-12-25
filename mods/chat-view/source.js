// Where the chat's data comes from and where its actions go. Reading: locate.py
// finds the terminal's session file, bin/chat-helper reads it (and waits for it
// to change). Acting: `hc`. Nothing here opens a port or stays running.
import { exec, hc, appHome, home } from "herdr";

const dir = () => `${appHome()}/mods/chat-view`;
const FORMATS = new Set(["claude", "codex", "pi", "agy"]);

async function json(command, args, timeout) {
  const r = await exec(command, args, { timeout }).catch(async (e) => {
    const missing = command.endsWith("/chat-helper") && (await exec("test", ["-x", command])).code !== 0;
    throw missing ? new Error(`Chat's session reader isn't built yet. Run ${dir()}/build.sh (it needs Go).`) : e;
  });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || `${command} exited with ${r.code}`);
  const out = JSON.parse(r.stdout);
  if (out?.error) throw new Error(out.error);
  return out;
}

async function act(args) {
  const r = await hc(args);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `hc ${args[0]} exited with ${r.code}`);
  return r.stdout;
}

export async function locate(terminal) {
  const s = await json("python3", ["-I", `${dir()}/locate.py`, terminal], 10000);
  return s.agent && FORMATS.has(s.agent) ? s : { agent: s.agent, path: null };
}

/** @param {any} session @param {{limit?: number, before?: number, since?: number, size?: number, wait?: number}} [page] */
export function read(session, { limit = 60, before, since, size, wait } = {}) {
  const args = [session.agent, session.path, "-limit", String(limit)];
  if (before !== undefined) args.push("-before", String(before));
  if (since !== undefined) args.push("-since", String(since));
  if (wait) args.push("-size", String(size), "-wait", `${wait}s`);
  return json(`${dir()}/bin/chat-helper`, args, 60000);
}

export const commands = (agent, cwd) => json("python3", ["-I", `${dir()}/locate.py`, "--commands", agent, cwd ?? ""], 10000);
export const screen = (terminal) => act(["read", terminal]);
export const send = (terminal, text, force = false) => act(["send", ...(force ? ["--force"] : []), "--", terminal, text]);
export const keys = (terminal, list) => act(["keys", terminal, ...list]);
export const interrupt = (terminal) => act(["interrupt", terminal]);
/** Herdr's own mark, in no document of its: the last turn someone looked at, shared by its windows. */
export const seen = (terminal, turn) => act(["label", terminal, `herdr.seen=${turn}`]);

// The app draws pictures only from under its own folder, and reloads a mod when a
// file in it changes, hidden ones aside: a hidden link leads to where they are kept.
const CACHE = () => `${home()}/Library/Caches/herdr-chat-view`;
const linkOf = (path) => `links/${[...path].reduce((h, c) => (Math.imul(h, 31) + c.codePointAt(0)) >>> 0, 7).toString(36)}-${path.split("/").pop()}`;

export const preparePictures = () =>
  exec("sh", ["-c", 'mkdir -p "$1/links" "$1/pasted" "$1/images" "$1/scaled" && find "$1/scaled" -type f -mtime +30 -delete; ln -sfn "$1" "$2"', "sh", CACHE(), `${dir()}/.pictures`]);
/** Makes those of `paths` that are files drawable, as `drawn(path)`; resolves with them. */
export async function linkPictures(paths) {
  const args = paths.flatMap((p) => [p, `${CACHE()}/${linkOf(p)}`]);
  const r = await exec("sh", ["-c", 'while [ $# -gt 1 ]; do [ -f "$1" ] && ln -sfn "$1" "$2" && printf "%s\\n" "$1"; shift 2; done; true', "sh", ...args]);
  return r.stdout.split("\n").filter(Boolean);
}
export const drawn = (path) =>
  `mods/chat-view/.pictures/${path.startsWith(CACHE() + "/") ? path.slice(CACHE().length + 1) : linkOf(path)}`;

/** See scaled.sh: {draw, width, height}, the size being the original's. */
export async function scaled(path, height) {
  const r = await exec(`${dir()}/scaled.sh`, [path, String(Math.round(height))]);
  const [, width, tall, draw] = /^(\d+) (\d+) (.+)/.exec(r.stdout) ?? [];
  if (!draw) throw new Error(r.stderr.trim() || "not a picture");
  return { draw, width: Number(width), height: Number(tall) };
}

/** Saves the clipboard's picture as a PNG and returns its path; null when it holds none. */
export async function clipboardImage() {
  const path = `${CACHE()}/pasted/${Date.now()}.png`;
  const r = await exec("osascript", [
    "-e", "on run argv",
    "-e", "set png to (the clipboard as «class PNGf»)",
    "-e", "set f to open for access POSIX file (item 1 of argv) with write permission",
    "-e", "write png to f",
    "-e", "close access f",
    "-e", "end run",
    path,
  ]);
  return r.code === 0 ? path : null;
}
