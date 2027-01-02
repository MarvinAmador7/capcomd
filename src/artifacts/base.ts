// The hidden base a live artifact is built on (TanStack Start), and building one. An agent writes three short files
// against capcomd's own small rules (./base/sdk-*.txt) and never sees any of this, so the base can change under them.
// It is installed the first time an artifact needs it (~/.capcomd/artifacts/base/<hash>); a plain page never does.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fence } from "./fence";
import { homeFile, withProcessHome } from "../utils/home";
import pkg from "./base/package.json.txt" with { type: "text" };
import lock from "./base/bun.lock.txt" with { type: "text" };
import vite from "./base/vite.config.ts.txt" with { type: "text" };
import router from "./base/router.tsx.txt" with { type: "text" };
import tree from "./base/routeTree.gen.ts.txt" with { type: "text" };
import root from "./base/root.tsx.txt" with { type: "text" };
import index from "./base/index.tsx.txt" with { type: "text" };
import actions from "./base/actions.ts.txt" with { type: "text" };
import sdkIndex from "./base/sdk-index.ts.txt" with { type: "text" };
import sdkCall from "./base/sdk-call.ts.txt" with { type: "text" };
import sdkServer from "./base/sdk-server.ts.txt" with { type: "text" };
import sdkUi from "./base/sdk-ui.tsx.txt" with { type: "text" };
import runner from "./base/runner.mjs.txt" with { type: "text" };

type Env = Record<string, string | undefined>;
const FILES: Record<string, string> = {
	"package.json": pkg, "bun.lock": lock, "vite.config.ts": vite, "runner.mjs": runner,
	"src/router.tsx": router, "src/routeTree.gen.ts": tree,
	"src/routes/__root.tsx": root, "src/routes/index.tsx": index, "src/routes/actions.$name.ts": actions,
	"src/sdk/index.ts": sdkIndex, "src/sdk/call.ts": sdkCall, "src/sdk/server.ts": sdkServer, "src/sdk/ui.tsx": sdkUi,
};
const HASH = createHash("sha256").update(JSON.stringify(FILES)).digest("hex").slice(0, 12);

export const artifactsDir = (env: Env = process.env) => homeFile("artifacts", withProcessHome(env));
export const baseDir = (env: Env = process.env) => join(artifactsDir(env), "base", HASH);

/** capcomd's own Bun, also from inside the single executable, with nothing of the daemon's environment in it. */
export const bun = (args: string[], o: { cwd: string; env?: Env; wrap?: string[]; /** It ends with the daemon: its input closes. */ tied?: boolean }) =>
	Bun.spawn([...(o.wrap ?? []), process.execPath, ...args], {
		cwd: o.cwd, stdin: o.tied ? "pipe" : "ignore", stdout: "pipe", stderr: "pipe",
		env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8", TMPDIR: process.env.TMPDIR ?? "/tmp", BUN_BE_BUN: "1", ...o.env },
	});
async function ran(args: string[], o: { cwd: string; env?: Env; wrap?: string[]; timeoutMs: number }): Promise<{ code: number; out: string }> {
	const p = bun(args, o), late = setTimeout(() => p.kill("SIGKILL"), o.timeoutMs);
	const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
	clearTimeout(late);
	return { code, out: `${out}\n${err}`.trim() };
}

let installing: Promise<string> | null = null;
export function ensureBase(env: Env = process.env): Promise<string> {
	const dir = baseDir(env);
	if (existsSync(join(dir, ".ready"))) return Promise.resolve(dir);
	return (installing ??= (async () => {
		const tmp = `${dir}.${process.pid}.tmp`;
		rmSync(tmp, { recursive: true, force: true });
		for (const [name, text] of Object.entries(FILES)) { mkdirSync(dirname(join(tmp, name)), { recursive: true }); writeFileSync(join(tmp, name), text); }
		const r = await ran(["install", "--frozen-lockfile", "--ignore-scripts", "--no-progress"], { cwd: tmp, env: { HOME: tmp }, timeoutMs: 180_000 });
		if (r.code !== 0) { rmSync(tmp, { recursive: true, force: true }); throw new Error(`capcomd couldn't get what live artifacts are built with (is this Mac online?): ${r.out.slice(-600)}`); }
		writeFileSync(join(tmp, ".ready"), "");
		// Another capcomd may have finished first: either copy is the same.
		try { renameSync(tmp, dir); } catch { rmSync(tmp, { recursive: true, force: true }); }
		// What was built with an older base carries all it needs. A recent one may still be another capcomd's.
		for (const old of readdirSync(dirname(dir))) { const p = join(dirname(dir), old); if (old !== HASH && Date.now() - statSync(p).mtimeMs > 14 * 86_400_000) rmSync(p, { recursive: true, force: true }); }
		return dir;
	})().finally(() => { installing = null; }));
}

/** What serves a built artifact, kept with it. */
export function runnerOf(out: string): string { const p = join(out, "runner.mjs"); if (!existsSync(p)) writeFileSync(p, runner); return p; }

// One build at a time: they share the base's folder.
let last: Promise<unknown> = Promise.resolve();
/** Build the artifact written in `source` into `out`. What went wrong is for the agent that wrote it. */
export function build(source: string, out: string, env: Env = process.env): Promise<{ ok: true } | { ok: false; error: string }> {
	const go = async () => {
		const dir = await ensureBase(env), tmp = `${out}.tmp`;
		mkdirSync(out, { recursive: true }); mkdirSync(tmp, { recursive: true });
		// It reads what the agent wrote and the base, and nothing else of this machine: what it imports ends up in the page.
		const r = await ran([join(dir, "node_modules/vite/bin/vite.js"), "build", "--configLoader", "native"], { cwd: dir, env: { HOME: tmp, TMPDIR: tmp, NODE_ENV: "production", ARTIFACT_SOURCE: source, ARTIFACT_OUT: out }, wrap: fence({ reads: [source, dir], writes: [out, tmp] }), timeoutMs: 120_000 });
		rmSync(tmp, { recursive: true, force: true });
		rmSync(join(out, ".vite"), { recursive: true, force: true });
		// What runs it goes with it: a newer capcomd still opens it.
		if (r.code === 0) { runnerOf(out); writeFileSync(join(out, ".base"), HASH); }
		return r.code === 0 && existsSync(join(out, "server/server.js")) ? { ok: true as const } : { ok: false as const, error: r.out.replaceAll(source, "").replaceAll(dir, "").slice(-3000) };
	};
	const mine = last.then(go, go);
	last = mine.catch(() => {});
	return mine;
}