// Capability projects.folder: POST /v1/projects/folder opens any folder as a project or makes a new one, inspect and the
// project list say what it is, and it can go on GitHub later without losing its threads. A scratch HOME; engine-free.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addClient, loadClients } from "../../src/api/clients";
import { CAPABILITY_NAMES, EventData, KnownProjects, ProjectFolderResult, ProjectInspect } from "../../src/api/contract";
import { folderName } from "../../src/api/folder-projects";
import { harnessApp } from "../../src/api/server";
import { memorySource } from "../../src/api/source";
import { harnessState } from "../../src/api/state";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-folders-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cpath = join(dir, "clients.json");
const app1 = addClient("menubar", ["read", "steer", "approve", "configure"], cpath);
const steerOnly = addClient("other", ["read", "steer", "approve"], cpath);

function world() {
	const home = realpathSync(mkdtempSync(join(dir, "user-")));
	const env = { HOME: home, CAPCOMD_HOME: join(home, ".capcomd"), GIT_CONFIG_NOSYSTEM: "1" };
	const state = harnessState(null);
	const app = harnessApp({ source: memorySource({ projects: { env, ghReady: async () => false } }), clients: () => loadClients(cpath), state });
	const req = async (method: string, p: string, body?: unknown, token = app1.token) => {
		const r = await app.request(p, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": `key-${Math.random().toString(36).slice(2)}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
		return { status: r.status, body: (await r.json()) as any };
	};
	const folder = (name: string, files: Record<string, string>) => { const d = join(home, "Documents", name); mkdirSync(d, { recursive: true }); for (const [f, t] of Object.entries(files)) writeFileSync(join(d, f), t); return d; };
	return { home, state, folder, open: (b: object, token?: string) => req("POST", "/v1/projects/folder", b, token), inspect: (p: string) => req("GET", `/v1/projects/inspect?path=${encodeURIComponent(p)}`), known: async () => KnownProjects.parse((await req("GET", "/v1/projects/known")).body).projects, req };
}

describe("projects.folder", () => {
	test("a new project is a new folder in ~/Projects; the same name again gets a number", async () => {
		const w = world();
		const r = await w.open({ name: "fig farm" });
		expect(r.status).toBe(200);
		expect(ProjectFolderResult.parse(r.body)).toMatchObject({ created: true, changed: true, secrets: [], project: { root: join(w.home, "Projects", "fig farm"), name: "fig-farm", values: { mode: "direct", target: "main" } } });
		expect(readdirSync(join(w.home, "Projects", "fig farm"))).toEqual([".capcomd"]);
		expect((await w.open({ name: "fig farm" })).body.project.root).toBe(join(w.home, "Projects", "fig farm-2"));
		const i = ProjectInspect.parse((await w.inspect(r.body.project.root)).body);
		expect(i).toMatchObject({ configured: true, problems: [], folder: { opened: true, results: "straight", files: 0 } });
		expect(EventData["project.configured"].parse((w.state.daemonEvents()[0] as any).data)).toBeTruthy();
		expect(CAPABILITY_NAMES).toContain("projects.folder" as never);
	});
	test("a new project goes in the folder the user keeps for them; a limit only counts for an AI billed by key", async () => {
		const w = world(), parent = join(w.home, "Work", "new");
		const r = await w.open({ name: "plums", parent, budgetUsd: 20 });
		expect(r.body).toMatchObject({ created: true, project: { root: join(parent, "plums") } });
		expect((await w.open({ path: parent, parent })).status).toBe(422);
		writeFileSync(join(w.home, "taken"), "x");
		const no = await w.open({ name: "plums", parent: join(w.home, "taken") });
		expect(no.status).toBe(422);
		expect(existsSync(join(w.home, "Projects"))).toBe(false);
	});
	test("any folder opens, waits for the user with its results, and says what it keeps back", async () => {
		const w = world(), d = w.folder("recipes", { "index.html": "x", ".env": "A=1" });
		expect((await w.inspect(d)).body).toMatchObject({ problems: [{ code: "not_git" }], folder: { opened: false, files: 1, secrets: [".env"], tooBig: false } });
		expect((await w.open({ path: d })).body).toMatchObject({ created: false, secrets: [".env"] });
		expect(existsSync(join(d, ".git"))).toBe(false);
		expect((await w.open({ path: d })).body.changed).toBe(false);
		expect((await w.open({ path: d, allow: [".env"] })).body.secrets).toEqual([]);
		// Not said again: it stays allowed. A folder inside it is the same project.
		mkdirSync(join(d, "img"));
		expect((await w.open({ path: join(d, "img") })).body).toMatchObject({ project: { root: d }, secrets: [] });
		expect((await w.inspect(d)).body.folder.results).toBe("ask");
		expect((await w.req("GET", `/v1/projects/branches?path=${encodeURIComponent(d)}`)).body).toMatchObject({ root: d, branches: ["main"], suggestedBase: "main" });
	});
	test("refusals: no scope, the home folder, one that holds it, a missing one, both or neither", async () => {
		const w = world(), d = w.folder("a", {});
		expect((await w.open({ path: d }, steerOnly.token)).status).toBe(403);
		for (const p of [w.home, "/", dir]) expect((await w.open({ path: p })).body).toMatchObject({ code: "invalid", problem: "home" });
		expect((await w.open({ path: join(d, "nope") })).body).toMatchObject({ problem: "not_found" });
		expect([(await w.open({})).status, (await w.open({ path: d, name: "x" })).status, (await w.open({ name: "../" })).status]).toEqual([422, 422, 422]);
		expect(existsSync(join(w.home, "Projects"))).toBe(false);
		expect([folderName("../../etc"), folderName("  a/b: c "), folderName(".hidden")]).toEqual(["etc", "a-b- c", "hidden"]);
	});
	test("one that moved is listed as missing, and opening it where it is now keeps its name and threads", async () => {
		const w = world(), d = w.folder("recipes", { "a.txt": "a" });
		await w.open({ path: d });
		const repo = (await w.known())[0]!.repo;
		const to = join(w.home, "cooking"); renameSync(d, to);
		expect(await w.known()).toMatchObject([{ path: d, missing: true, folder: true, earlier: [repo] }]);
		expect((await w.inspect(to)).body).toMatchObject({ configured: false, folder: { opened: false } });
		expect((await w.open({ path: to })).status).toBe(200);
		expect(await w.known()).toMatchObject([{ name: "recipes", path: to, missing: false, folder: true, repo }]);
		expect((await w.known()).length).toBe(1);
	});
	test("put on GitHub later, its earlier threads are still its", async () => {
		const w = world(), d = w.folder("recipes", { "a.txt": "a" });
		await w.open({ path: d });
		const repo = (await w.known())[0]!.repo, f = join(d, ".capcomd", "config.json"), c = JSON.parse(readFileSync(f, "utf8"));
		const git = (...a: string[]) => expect(Bun.spawnSync(["git", ...a], { cwd: d }).exitCode).toBe(0);
		git("init", "-q", "-b", "main"); git("remote", "add", "origin", "https://github.com/marvin/recipes.git");
		expect((await w.req("POST", "/v1/projects", { path: d, mode: "direct", target: "main", agents: ["claude"] })).status).toBe(200);
		expect(c.folder.id).toBeTruthy();
		expect(await w.known()).toMatchObject([{ repo: "https://github.com/marvin/recipes.git", folder: false, earlier: [repo] }]);
	});
});
