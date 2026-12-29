// A file the user sent, in the machine of the agent that reads about it: where it is on This Mac, a copy anywhere else.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { uploadFile, type SandboxGit } from "../merge/transfer";
import { FILE_MAX_BYTES, filePath } from "./store";

/** A mark (fileMark), or a path an agent gave another one for the same file: every machine has its own. */
const NAMED = /(?:capcomd-file:|(?:\/[\w.@+~-]+)+\/files\/)(fil-[0-9a-f]{32})(?:\/[\w.-]*[\w-])?/g;
const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export type Machine = Pick<SandboxGit, "exec" | "upload">;

/** `text` with every file it names in place in the agent's machine. `machine` null: This Mac, which reads them where
 *  they are. A file that can't be copied is said so in its place: the message still goes. */
export function filePlacer(machine: Machine | null, dir: string) {
  const placed = new Map<string, Promise<string>>();
  const put = async (id: string): Promise<string> => {
    const f = filePath(id);
    if (!f) return "(capcomd no longer has this file: ask for it again if you need it)";
    if (!machine) return f.path;
    const at = `${dir}/files/${id}`, to = `${at}/${basename(f.path).replace(/[^\w.-]+/g, "-")}`;
    const run = async (script: string) => { const r = await machine.exec(["sh", "-c", script]); if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || `exit ${r.code}`); };
    try {
      if (!f.folder) { await run(`mkdir -p ${sq(at)}`); await uploadFile(machine as SandboxGit, f.path, to, () => {}); return to; }
      const tmp = mkdtempSync(join(tmpdir(), "capcomd-folder-"));
      try {
        const tar = join(tmp, "f.tgz");
        await pack(f.path, tar);
        await run(`mkdir -p ${sq(to)}`);
        await uploadFile(machine as SandboxGit, tar, `${at}/f.tgz`, () => {});
        await run(`tar -xzf ${sq(`${at}/f.tgz`)} -C ${sq(to)} --strip-components=1 && rm -f ${sq(`${at}/f.tgz`)}`);
      } finally { rmSync(tmp, { recursive: true, force: true }); }
      return to;
    } catch (e) {
      placed.delete(id);
      return `(capcomd couldn't copy it to your machine: ${(e as Error).message.slice(0, 200)})`;
    }
  };
  return async (text: string): Promise<string> => {
    const ids = [...new Set([...text.matchAll(NAMED)].map((m) => m[1]!))];
    if (!ids.length) return text;
    const at = new Map<string, string>();
    for (const id of ids) {
      if (!placed.has(id)) placed.set(id, put(id));
      at.set(id, await placed.get(id)!);
    }
    return text.replace(NAMED, (_all, id: string) => at.get(id)!);
  };
}

/** The folder as one archive, without its git history and installed packages; stopped once it is over the limit. */
async function pack(folder: string, to: string): Promise<void> {
  const over = () => { try { return statSync(to).size > FILE_MAX_BYTES; } catch { return false; } };
  const p = spawn("tar", ["-czf", to, "--exclude", ".git", "--exclude", "node_modules", "-C", dirname(folder), basename(folder)], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, COPYFILE_DISABLE: "1" } });
  let said = "", big = false;
  p.stderr.on("data", (b) => { said = `${said}${b}`.slice(-2000); });
  const watch = setInterval(() => { if (over()) { big = true; p.kill("SIGKILL"); } }, 200);
  const code = await new Promise<number | null>((r) => { p.once("error", () => r(1)); p.once("close", r); }).finally(() => clearInterval(watch));
  if (big || over()) throw new Error(`the folder is over ${FILE_MAX_BYTES / 1024 / 1024} MB`);
  if (code !== 0) throw new Error(said.trim().split("\n").at(-1) || "it can't be read");
}
