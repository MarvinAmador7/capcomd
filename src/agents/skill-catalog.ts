// Every skill there is to use in a project, whichever agent reads it. Claude Code, Codex and fx each look in folders of
// their own; capcomd reads them all, so a team shares one list: the project's, the user's, their Claude plugins', and
// capcomd's own. Read from disk each time: a skill added or edited is there at once.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { stateDir } from "../utils/home";

export type SkillSource = "bundled" | "project" | "user" | "plugin";
export interface SkillInfo {
  /** What names it in a request: its name, or `user/<name>` when the project has another by that name. */
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  plugin?: string;
  /** What it comes with besides its SKILL.md. */
  scripts: number;
  guides: number;
  /** Turned off in this project. */
  off?: true;
}
export interface Skill extends SkillInfo {
  /** Its folder, links followed; null for a bundled one. */
  dir: string | null;
  /** Only the user may pick it (`disable-model-invocation`), or only an agent (`user-invocable: false`). */
  only?: "user" | "agent";
  read: () => string;
}
export const info = ({ dir: _d, read: _r, only: _o, ...s }: Skill): SkillInfo => s;

const NAME = /^[a-z0-9][a-z0-9._-]*$/;
/** The folders the agents read skills from, in a project and in the user's home. */
const FOLDERS = [".claude", ".agents", ".codex", ".fx"].map((d) => join(d, "skills"));
const FILES_MAX = 200;

/** A SKILL.md's top fields. Many have a colon in an unquoted description, which YAML refuses: read by line instead. */
export function frontmatter(md: string): { name?: string; description?: string; [k: string]: string | undefined } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  const out: Record<string, string> = {};
  let key: string | null = null, folded = false;
  for (const l of (m?.[1] ?? "").split(/\r?\n/)) {
    const k = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(l);
    if (k) {
      key = k[1]!;
      folded = /^[>|][+-]?\d?$/.test(k[2]!);
      out[key] = folded ? "" : k[2]!;
    } else if (key && /^\s+\S/.test(l)) out[key] = `${out[key]} ${l.trim()}`.trim();
    else if (l.trim()) key = null;
  }
  for (const k of Object.keys(out)) out[k] = out[k]!.trim().replace(/^(["'])([\s\S]*)\1$/, "$2");
  return out;
}

/** What a skill's folder holds besides its SKILL.md, by path. */
export function filesOf(dir: string): Array<{ path: string; bytes: number }> {
  const out: Array<{ path: string; bytes: number }> = [], todo = [""];
  while (todo.length && out.length < FILES_MAX) {
    const at = todo.shift()!;
    let list: import("node:fs").Dirent[] = [];
    try { list = readdirSync(join(dir, at), { withFileTypes: true }); } catch { continue; }
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = at ? `${at}/${e.name}` : e.name;
      if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "__pycache__" || path === "SKILL.md") continue;
      if (e.isDirectory()) todo.push(path);
      else if (e.isFile() && out.length < FILES_MAX) try { out.push({ path, bytes: statSync(join(dir, path)).size }); } catch { /* gone meanwhile */ }
    }
  }
  return out;
}
const SCRIPT = new Set([".sh", ".bash", ".zsh", ".py", ".js", ".mjs", ".cjs", ".ts", ".rb", ".pl", ".swift"]);
const GUIDE = new Set([".md", ".mdx", ".txt"]);

/** The skills in one folder of skills. `within`: a project's own must not lead outside it. */
function inFolder(folder: string, source: SkillSource, o: { within?: string; plugin?: string } = {}): Skill[] {
  let names: string[] = [];
  try { names = readdirSync(folder).filter((n) => !n.startsWith(".")).sort(); } catch { return []; }
  const out: Skill[] = [];
  for (const n of names) {
    try {
      const dir = realpathSync(join(folder, n)), md = realpathSync(join(dir, "SKILL.md"));
      if (!md.startsWith(dir + sep) || (o.within && !dir.startsWith(o.within + sep))) continue;
      const f = frontmatter(readFileSync(md, "utf8"));
      const own = (f.name ?? n).toLowerCase();
      if (!NAME.test(own)) continue;
      const name = o.plugin ? `${o.plugin}:${own}` : own;
      const files = filesOf(dir), ext = (s: Set<string>) => files.filter((x) => s.has(extname(x.path).toLowerCase())).length;
      out.push({
        id: name, name, description: f.description ?? "", source, ...(o.plugin ? { plugin: o.plugin } : {}), scripts: ext(SCRIPT), guides: ext(GUIDE), dir, read: () => readFileSync(md, "utf8"),
        ...(f["user-invocable"] === "false" ? { only: "agent" as const } : f["disable-model-invocation"] === "true" ? { only: "user" as const } : {}),
      });
    } catch { /* no SKILL.md, or it can't be read */ }
  }
  return out;
}

/** The skills of the Claude Code plugins the user has on, each named `<plugin>:<skill>` as Claude Code names it. */
function plugins(project: string | null): Skill[] {
  const home = join(homedir(), ".claude");
  const json = (p: string): any => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };
  const on: Record<string, unknown> = { ...json(join(home, "settings.json"))?.enabledPlugins, ...(project ? { ...json(join(project, ".claude", "settings.json"))?.enabledPlugins, ...json(join(project, ".claude", "settings.local.json"))?.enabledPlugins } : {}) };
  const out: Skill[] = [];
  for (const [key, installs] of Object.entries(json(join(home, "plugins", "installed_plugins.json"))?.plugins ?? {})) {
    if (on[key] !== true || !Array.isArray(installs)) continue;
    const at = installs.find((i) => typeof i?.installPath === "string" && (!i.projectPath || (project && resolve(i.projectPath) === project)));
    const plugin = key.split("@")[0]!.toLowerCase();
    // capcomd's own plugin is for driving it from outside; its agents get that skill from capcomd itself.
    if (at && NAME.test(plugin) && plugin !== "capcomd") out.push(...inFolder(join(at.installPath, "skills"), "plugin", { plugin }));
  }
  return out;
}

const offPath = () => join(stateDir(), "skills-off.json");
const readOff = (): Record<string, string[]> => { try { return JSON.parse(readFileSync(offPath(), "utf8")); } catch { return {}; } };
const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
const offKey = (s: Pick<SkillInfo, "source" | "name">) => `${s.source}/${s.name}`;

/** Turn a skill off in one project, or on again. Kept in capcomd's state: neither the project nor the skill changes. */
export function setSkillOff(project: string, id: string, off: boolean): boolean {
  const root = real(project), s = findSkill(catalog(root), id);
  if (!s || s.source === "bundled") return false;
  const all = readOff(), now = new Set(all[root]);
  if (off) now.add(offKey(s)); else now.delete(offKey(s));
  if (now.size) all[root] = [...now]; else delete all[root];
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(`${offPath()}.tmp`, JSON.stringify(all), { mode: 0o600 });
  renameSync(`${offPath()}.tmp`, offPath());
  return true;
}

/** Everything there is to use in `project` (null: outside any). A name found twice in one place is one skill; one the
 *  project and the user both have is the project's, and the user's goes by `user/<name>`. */
export function catalog(project: string | null): Skill[] {
  const { ORCHESTRATION_SKILL } = require("../utils/assets") as typeof import("../utils/assets");
  const f = frontmatter(ORCHESTRATION_SKILL);
  const out: Skill[] = f.name ? [{ id: f.name.toLowerCase(), name: f.name.toLowerCase(), description: f.description ?? "", source: "bundled", scripts: 0, guides: 0, dir: null, read: () => ORCHESTRATION_SKILL }] : [];
  const taken = new Set(out.map((s) => s.name)), root = project && existsSync(project) ? real(project) : null;
  const layer = (list: Skill[]) => {
    const here = new Set<string>();
    for (const s of list) {
      if (here.has(s.name) || out[0]?.name === s.name) continue;
      here.add(s.name);
      out.push(taken.has(s.name) ? { ...s, id: `${s.source}/${s.name}` } : s);
    }
    for (const n of here) taken.add(n);
  };
  if (root) layer(FOLDERS.flatMap((d) => inFolder(join(root, d), "project", { within: root })));
  if (root !== real(homedir())) layer(FOLDERS.flatMap((d) => inFolder(join(homedir(), d), "user")));
  if (root) layer(plugins(root));
  const off = new Set(root ? readOff()[root] : []);
  return off.size ? out.map((s) => (off.has(offKey(s)) ? { ...s, off: true as const } : s)) : out;
}

/** The skill a request names: by its id, or by whose it is and its name (`user/tdd`). */
export const findSkill = (list: Skill[], id: string): Skill | undefined => list.find((s) => s.id === id.toLowerCase()) ?? list.find((s) => `${s.source}/${s.name}` === id.toLowerCase());

/** A skill's description as a list says it: its first sentence, short. */
const brief = (s: string) => { const one = s.replace(/\s+/g, " ").trim(), end = /[.!?](?= )/.exec(one); const cut = end ? one.slice(0, end.index + 1) : one; return cut.length > 160 ? `${cut.slice(0, 159)}…` : cut; };
/** The folders each agent's own CLI reads skills from, as paths under a project or a home. */
const OWN: Record<string, string[]> = { claude: [".claude"], codex: [".agents"], fx: [".agents", ".fx"] };

/**
 * What an agent is told of the skills its own CLI doesn't show it: names and where each is, to open when a task calls
 * for one. Empty when it sees them all. `host`: it runs on this machine; anywhere else only the project's exist, which
 * its checkout has, and nothing of the user's is named there.
 */
export function skillIndex(project: string, provider: string, host: boolean): string {
  const root = real(project), home = real(homedir()), mine = OWN[provider] ?? [];
  const sees = (s: Skill, base: string) => mine.some((d) => existsSync(join(base, d, "skills", s.name, "SKILL.md")));
  const list = catalog(root).filter((s) => s.dir && s.only !== "user");
  const off = list.filter((s) => s.off && (host || s.source === "project"));
  const lines: string[] = [], byPlugin = new Map<string, Skill[]>();
  for (const s of list) {
    if (s.off || s.id !== s.name) continue;
    if (s.source === "project" && !sees(s, root)) {
      const at = s.dir!.slice(root.length + 1);
      lines.push(`- ${s.name}: ${brief(s.description)} (${at}/SKILL.md)`);
    } else if (host && s.source === "user" && !sees(s, home)) lines.push(`- ${s.name}: ${brief(s.description)} (${s.dir}/SKILL.md)`);
    else if (host && s.source === "plugin" && provider !== "claude") byPlugin.set(s.plugin!, [...byPlugin.get(s.plugin!) ?? [], s]);
  }
  for (const [plugin, l] of byPlugin) lines.push(`- From the ${plugin} plugin, each in ${dirname(l[0]!.dir!)}/<name>/SKILL.md: ${l.map((s) => basename(s.dir!)).join(", ")}`);
  return [
    lines.length ? `# More skills\nBesides the skills you already know of, these are here too. When a task calls for one, read its SKILL.md first and follow it; files it mentions are beside it.\n${lines.join("\n")}` : "",
    off.length ? `The user turned these skills off in this project: don't use ${off.map((s) => s.name).join(", ")}.` : "",
  ].filter(Boolean).join("\n\n");
}
