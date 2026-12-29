// Files the user gives an agent with a message or a goal (capability files): dropped, pasted or picked in an app, or
// named with `capcomd run --file`. Each is kept once in the daemon's state (never in the repository), and a message
// carries its record only. What an agent reads names the file by a mark (`fileMark`), which the runner turns into a path
// in that agent's own machine as the text goes in (src/files/place.ts): prompts, messages, wakes and forks alike.
import { createHash, randomUUID } from "node:crypto";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, extname, isAbsolute, join } from "node:path";
import { mediaOfPath, sniffImage } from "../../packages/agent-thread/src/index";
import { stateDir } from "../utils/home";

export const FILE_MAX_BYTES = 100 * 1024 * 1024;
export const FILES_PER_MESSAGE_MAX = 50;
/** A file nobody sent (dropped, then removed again) is deleted after this long. */
const UNSENT_MS = 24 * 3600_000;
export const FILE_ID = /^fil-[0-9a-f]{32}$/;

/** A file as a message, an event and the API carry it. */
export interface SentFile {
  id: string;
  /** As the user has it; for display. */
  name: string;
  mediaType: string;
  bytes: number;
  /** A picture's size in pixels, so a client can leave room for it. */
  width?: number;
  height?: number;
  /** A folder on the daemon's machine, read where it is: how many files are in it (counted up to a limit). */
  folder?: { files: number };
}
interface Meta extends SentFile { path: string; at: number; sent?: true }

export class FileRefused extends Error {
  constructor(readonly code: "too_large" | "invalid" | "not_found", message: string) { super(message); }
}

const root = () => join(stateDir(), "files");
const metaPath = (id: string) => join(root(), id, "meta.json");
const cleanName = (n: string) => (basename(n.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\u00a0\u202f]/g, " ")).trim() || "file").slice(0, 200);
/** Its name on disk: what a shell command or a model can repeat without a mistake (a Mac's screenshots have a space no
 *  keyboard types). */
export const diskName = (name: string) => {
  const ext = extname(name).replace(/[^A-Za-z0-9.]/g, "").slice(0, 16);
  const stem = name.slice(0, name.length - extname(name).length).normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 80);
  return `${stem || "file"}${ext}`;
};

function read(id: string): Meta | null {
  if (!FILE_ID.test(id)) return null;
  try { return JSON.parse(readFileSync(metaPath(id), "utf8")) as Meta; } catch { return null; }
}
const pub = ({ path: _p, at: _a, sent: _s, ...f }: Meta): SentFile => f;
function save(m: Meta) {
  const p = metaPath(m.id), tmp = `${p}.${randomUUID()}`;
  writeFileSync(tmp, JSON.stringify(m), { mode: 0o600 });
  renameSync(tmp, p);
}

/** A picture's width and height, from its header; null when this isn't one capcomd shows. */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), kind = sniffImage(b);
  try {
    if (kind === "image/png") return { width: v.getUint32(16), height: v.getUint32(20) };
    if (kind === "image/gif") return { width: v.getUint16(6, true), height: v.getUint16(8, true) };
    if (kind === "image/webp") {
      const t = String.fromCharCode(...b.subarray(12, 16));
      if (t === "VP8X") return { width: 1 + (v.getUint32(24, true) & 0xffffff), height: 1 + (v.getUint32(26, true) >>> 8) };
      if (t === "VP8L") { const n = v.getUint32(21, true); return { width: 1 + (n & 0x3fff), height: 1 + ((n >>> 14) & 0x3fff) }; }
      return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
    }
    if (kind === "image/jpeg") {
      for (let i = 2; i + 9 < b.length;) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1]!;
        if (m === 0xff || (m >= 0xd0 && m <= 0xd9) || m === 1) { i += m === 0xff ? 1 : 2; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: v.getUint16(i + 7), height: v.getUint16(i + 5) };
        i += 2 + v.getUint16(i + 2);
      }
    }
  } catch { /* cut short */ }
  return null;
}

/** Whether a file whose name says nothing is words: notes, code, a log. */
function isText(head: Uint8Array, bytes: number): boolean {
  if (!head.length || head.includes(0)) return false;
  try {
    // A longer file may be cut in the middle of a character.
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: head.length < bytes });
    return true;
  } catch { return false; }
}

/** Keep the bytes of one file, as they arrive (never whole in memory). Over the limit: refused, and nothing is left. */
export async function putFile(name: string, body: AsyncIterable<Uint8Array>): Promise<SentFile> {
  name = cleanName(name);
  prune();
  mkdirSync(root(), { recursive: true, mode: 0o700 });
  const tmp = join(root(), `.in-${randomUUID()}`), hash = createHash("sha256").update(`${name}\0`);
  let bytes = 0;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      for await (const chunk of body) {
        if ((bytes += chunk.byteLength) > FILE_MAX_BYTES) throw new FileRefused("too_large", `${name} is over ${FILE_MAX_BYTES / 1024 / 1024} MB`);
        hash.update(chunk);
        for (let o = 0; o < chunk.byteLength;) o += writeSync(fd, chunk, o);
      }
    } finally { closeSync(fd); }
    const id = `fil-${hash.digest("hex").slice(0, 32)}`, have = read(id);
    if (have && existsSync(have.path)) { save({ ...have, at: Date.now() }); return pub(have); }
    const head = new Uint8Array(Math.min(bytes, 256 * 1024)), r = openSync(tmp, "r");
    try { readSync(r, head, 0, head.length, 0); } finally { closeSync(r); }
    const dir = join(root(), id), path = join(dir, diskName(name));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    renameSync(tmp, path);
    const m: Meta = { id, name, mediaType: sniffImage(head) ?? mediaOfPath(name)?.mime ?? (isText(head, bytes) ? "text/plain" : "application/octet-stream"), bytes, ...(imageSize(head) ?? {}), path, at: Date.now() };
    save(m);
    return pub(m);
  } finally { rmSync(tmp, { force: true }); }
}

const COUNT_MAX = 10_000;
function countFiles(dir: string): number {
  let n = 0;
  const todo = [dir];
  while (todo.length && n < COUNT_MAX) {
    let list: import("node:fs").Dirent[] = [];
    try { list = readdirSync(todo.pop()!, { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      if (e.isDirectory()) { if (e.name !== ".git" && e.name !== "node_modules") todo.push(join(e.parentPath, e.name)); }
      else if (e.name !== ".DS_Store") n++;
    }
  }
  return n;
}

/** A path on the daemon's machine: a file is copied in, a folder is only pointed at (the agent reads it as it is then). */
export async function putPath(path: string): Promise<SentFile> {
  if (!isAbsolute(path)) throw new FileRefused("invalid", "path must be absolute");
  let st: ReturnType<typeof statSync>;
  try { st = statSync(path); } catch (e) { throw new FileRefused("not_found", (e as { code?: string }).code === "ENOENT" ? `${path} doesn't exist` : `${path} can't be read`); }
  if (st.isFile()) {
    if (st.size > FILE_MAX_BYTES) throw new FileRefused("too_large", `${basename(path)} is over ${FILE_MAX_BYTES / 1024 / 1024} MB`);
    return putFile(basename(path), createReadStream(path) as AsyncIterable<Uint8Array>).catch((e) => { throw e instanceof FileRefused ? e : new FileRefused("invalid", `${basename(path)} can't be read`); });
  }
  if (!st.isDirectory()) throw new FileRefused("invalid", `${basename(path)} is neither a file nor a folder`);
  prune();
  const id = `fil-${createHash("sha256").update(`folder\0${path}`).digest("hex").slice(0, 32)}`;
  mkdirSync(join(root(), id), { recursive: true, mode: 0o700 });
  const m: Meta = { id, name: cleanName(path), mediaType: "inode/directory", bytes: 0, folder: { files: countFiles(path) }, path, at: Date.now(), ...(read(id)?.sent ? { sent: true as const } : {}) };
  save(m);
  return pub(m);
}

/** Where a kept file (or the folder it stands for) is on this machine; null when capcomd doesn't have it. */
export function filePath(id: string): (SentFile & { path: string }) | null {
  const m = read(id);
  return m && existsSync(m.path) ? { ...pub(m), path: m.path } : null;
}

/** The files a request names, now sent (kept from here on), or why not. */
export function resolveFiles(ids: string[]): { files: SentFile[] } | { error: string } {
  ids = [...new Set(ids)];
  if (ids.length > FILES_PER_MESSAGE_MAX) return { error: `At most ${FILES_PER_MESSAGE_MAX} files can go with one message (got ${ids.length}).` };
  const files: SentFile[] = [];
  for (const id of ids) {
    const m = read(id);
    if (!m || !existsSync(m.path)) return { error: `There is no file ${id.slice(0, 64)}: send it with POST /v1/files first.` };
    if (!m.sent) save({ ...m, sent: true });
    files.push(pub(m));
  }
  return { files };
}

function prune() {
  let ids: string[] = [];
  try { ids = readdirSync(root()); } catch { return; }
  for (const id of ids) {
    const m = read(id);
    if (m && !m.sent && Date.now() - m.at > UNSENT_MS) rmSync(join(root(), id), { recursive: true, force: true });
  }
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
/** How text for an agent names a file until the runner puts it in the agent's machine. */
export const fileMark = (id: string) => `capcomd-file:${id}`;
/** What a goal's or a message's words end with when files came with it. */
export const FILES_MARK = "\n\n[capcomd: files from the user]\n";
/** Words as the agent reads them: the text, then each file with where it is. */
export function withFiles(text: string, files: SentFile[] | null | undefined): string {
  if (!files?.length) return text;
  const line = (f: SentFile) => `- ${f.name} (${f.folder ? `a folder, ${f.folder.files} files` : `${f.mediaType}, ${size(f.bytes)}`}): ${fileMark(f.id)}`;
  return `${text}${FILES_MARK}The user attached ${files.length === 1 ? "this" : `these ${files.length}`}. Open what the request needs from the path given (you can view pictures by reading the file). They aren't in the repository: copy one in only if the task calls for it. To hand one to another agent, give it the same path.\n${files.map(line).join("\n")}`;
}
