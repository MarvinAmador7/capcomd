// A project that is only a folder (src/folders): capcomd's own copy of it, and results put back without losing
// anything of the user's. Real folders and git in a scratch CAPCOMD_HOME; engine-free.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { addToFolder, folderView, offLimits, settle, undoInFolder } from "../../src/folders/deliver";
import { folderAt, folderOfRepo, lookAtFolder, makeFolder, refreshFolder, type FolderResults } from "../../src/folders/store";

const root = realpathSync(mkdtempSync(join(tmpdir(), "capcomd-folders-")));
const env = { ...process.env, CAPCOMD_HOME: join(root, "home") };
afterAll(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
const write = (dir: string, files: Record<string, string>) => {
	for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text); }
};
const read = (dir: string, p: string) => readFileSync(join(dir, p), "utf8");
async function project(files: Record<string, string>, results: FolderResults = "ask") {
	const dir = join(root, `recipes-${++n}`);
	mkdirSync(dir);
	write(dir, files);
	return { dir, repo: await open(dir, results) };
}
async function open(dir: string, results: FolderResults = "ask", allow?: string[]) {
	const m = await makeFolder(dir, { results, ...(allow ? { allow } : {}) }, env);
	write(dir, { ".capcomd/config.json": JSON.stringify({ env: { CAPCOMD_REPO: m.repo }, folder: m.folder }) });
	return m.repo;
}
const git = (cwd: string, ...args: string[]) => {
	const r = Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
	if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.toString().trim();
};
/** What an agent does: a clone, a branch, a commit, a push. */
function work(repo: string, branch: string, change: (dir: string) => void) {
	const at = mkdtempSync(join(root, "agent-"));
	git(at, "clone", "-q", repo, ".");
	const has = git(at, "branch", "-r").includes(`origin/${branch}`);
	git(at, "checkout", "-q", ...(has ? [branch] : ["-b", branch, "origin/main"]));
	change(at);
	git(at, "add", "-A");
	git(at, "commit", "-qm", "work");
	git(at, "push", "-q", "origin", branch);
}
const files = (repo: string, ref = "main") => git(repo, "ls-tree", "-r", "--name-only", ref).split("\n").filter(Boolean);

describe("the copy agents work on", () => {
	test("holds the folder's files, never its secrets, and leaves the folder alone", async () => {
		const { dir, repo } = await project({ "index.html": "hi", ".env": "KEY=abc", "server.key": "x", "node_modules/a/i.js": "1", ".gitignore": "tmp/\n", "tmp/x": "1" });
		expect(files(repo).sort()).toEqual([".gitignore", "index.html"]);
		expect(git(repo, "cat-file", "--batch-check", "--batch-all-objects").split("\n").length).toBe(4); // two blobs, a tree, a commit
		expect(existsSync(join(dir, ".git"))).toBe(false);
		expect((await lookAtFolder(dir, env)).secrets).toEqual([".env", "server.key"]);
	});
	test("a file the user allows goes in", async () => {
		const { dir } = await project({ "a.txt": "a", ".env": "KEY=abc" });
		const repo = await open(dir, "ask", [".env"]);
		expect(files(repo)).toContain(".env");
		expect((await lookAtFolder(dir, env)).secrets).toEqual([]);
	});
	test("looking at a folder leaves nothing behind", async () => {
		const dir = join(root, "plain"); mkdirSync(dir); write(dir, { "a.txt": "a" });
		expect(await lookAtFolder(dir, env)).toEqual({ files: 1, secrets: [], tooBig: false });
		expect(readdirSync(dir)).toEqual(["a.txt"]);
		expect(readdirSync(join(root, "home", "folders")).filter((x) => x.startsWith(".look"))).toEqual([]);
	});
	test("is brought up to date before a run: edits, new files and deletions", async () => {
		const { dir, repo } = await project({ "a.txt": "a", "b.txt": "b" });
		write(dir, { "a.txt": "a2", "c/d.txt": "d" }); rmSync(join(dir, "b.txt"));
		await refreshFolder(repo, env);
		expect(files(repo)).toEqual(["a.txt", "c/d.txt"]);
		expect(git(repo, "show", "main:a.txt")).toBe("a2");
	});
	test("an empty folder is a project too, and a folder with its own git keeps it untouched", async () => {
		expect(files((await project({})).repo)).toEqual([]);
		const { dir } = await project({ "a.txt": "a" });
		git(dir, "init", "-q"); const head = read(dir, ".git/HEAD"), all = readdirSync(join(dir, ".git")).sort();
		const repo = await open(dir);
		expect(files(repo)).toEqual(["a.txt"]);
		expect(read(dir, ".git/HEAD")).toBe(head); expect(readdirSync(join(dir, ".git")).sort()).toEqual(all);
	});
	test("a moved folder keeps its copy; a duplicate gets its own", async () => {
		const { dir, repo } = await project({ "a.txt": "a" });
		const moved = `${dir}-moved`; renameSync(dir, moved);
		expect(folderOfRepo(repo, env)?.missing).toBe(true);
		await expect(refreshFolder(repo, env)).rejects.toThrow("any more");
		expect(await open(moved)).toBe(repo);
		expect(folderOfRepo(repo, env)?.dir).toBe(moved);
		const twin = `${dir}-twin`; cpSync(moved, twin, { recursive: true });
		expect(await open(twin)).not.toBe(repo);
		expect(folderOfRepo(repo, env)?.dir).toBe(moved);
	});
	test("a config that names another repository isn't believed", async () => {
		const { dir, repo } = await project({ "a.txt": "a" });
		const id = folderAt(dir, env)!.id;
		for (const c of [{ env: { CAPCOMD_REPO: "/tmp/other.git" }, folder: { id, results: "straight" } }, { env: { CAPCOMD_REPO: repo }, folder: { id: "../../x", results: "straight" } }]) {
			write(dir, { ".capcomd/config.json": JSON.stringify(c) });
			expect(folderAt(dir, env)).toBeNull();
		}
	});
});

describe("results", () => {
	test("wait for the user in their own folder, then go in, and come out again", async () => {
		const { dir, repo } = await project({ "a.txt": "a\n", "old.txt": "old\n" });
		work(repo, "goal", (d) => { write(d, { "a.txt": "A\n", "sub/new.txt": "new\n" }); rmSync(join(d, "old.txt")); });
		await settle(repo, "run-1", "goal", env);
		expect(read(dir, "a.txt")).toBe("a\n");
		expect(await folderView(repo, "run-1", "goal", env)).toMatchObject({ state: "waiting", both: [], left: [], results: "ask", path: dir });
		expect(await addToFolder(repo, "run-1", "goal", { by: "me" }, env)).toEqual({ added: 3, both: [], left: [] });
		expect([read(dir, "a.txt"), read(dir, "sub/new.txt"), existsSync(join(dir, "old.txt"))]).toEqual(["A\n", "new\n", false]);
		expect((await folderView(repo, "run-1", "goal", env))?.state).toBe("added");
		expect(await undoInFolder(repo, "run-1", env)).toEqual({ undone: 3, changed: [] });
		expect([read(dir, "a.txt"), read(dir, "old.txt"), existsSync(join(dir, "sub"))]).toEqual(["a\n", "old\n", false]);
		expect((await folderView(repo, "run-1", "goal", env))?.state).toBe("undone");
		await addToFolder(repo, "run-1", "goal", { by: "me" }, env);
		expect(read(dir, "a.txt")).toBe("A\n");
	});
	test("go straight into a folder capcomd made, turn after turn, until one is taken back", async () => {
		const { dir, repo } = await project({}, "straight");
		work(repo, "goal", (d) => write(d, { "index.html": "one\n" }));
		void settle(repo, "run-1", "goal", env);
		expect((await folderView(repo, "run-1", "goal", env))?.state).toBe("added");
		expect(read(dir, "index.html")).toBe("one\n");
		work(repo, "goal", (d) => write(d, { "index.html": "two\n" }));
		await settle(repo, "run-1", "goal", env);
		expect(read(dir, "index.html")).toBe("two\n");
		await undoInFolder(repo, "run-1", env);
		expect(read(dir, "index.html")).toBe("one\n");
		await settle(repo, "run-1", "goal", env);
		expect(read(dir, "index.html")).toBe("one\n");
	});
	test("edits to different lines are merged; the same lines keep both, only when the user says so", async () => {
		const lines = "1\n2\n3\n4\n5\n6\n7\n8\n";
		const { dir, repo } = await project({ "far.txt": lines, "same.md": "x\n" });
		work(repo, "goal", (d) => write(d, { "far.txt": lines.replace("8", "eight"), "same.md": "agent\n" }));
		write(dir, { "far.txt": lines.replace("1", "one"), "same.md": "mine\n" });
		expect((await folderView(repo, "run-1", "goal", env))?.both).toEqual(["same.md"]);
		expect(await addToFolder(repo, "run-1", "goal", { by: "me" }, env)).toMatchObject({ added: 0, both: ["same.md"] });
		expect(read(dir, "far.txt")).toBe(lines.replace("1", "one"));
		await addToFolder(repo, "run-1", "goal", { by: "me", keepBoth: true }, env);
		expect(read(dir, "far.txt")).toBe(lines.replace("1", "one").replace("8", "eight"));
		expect([read(dir, "same.md"), read(dir, "same (new).md")]).toEqual(["mine\n", "agent\n"]);
		expect(await folderView(repo, "run-1", "goal", env)).toMatchObject({ state: "added", kept: [{ path: "same.md", as: "same (new).md" }] });
	});
	test("a secret agents never saw is never written over", async () => {
		const { dir, repo } = await project({ "a.txt": "a", ".env": "KEY=real" });
		work(repo, "goal", (d) => write(d, { ".env": "KEY=example" }));
		expect((await folderView(repo, "run-1", "goal", env))?.both).toEqual([".env"]);
		await addToFolder(repo, "run-1", "goal", { by: "me", keepBoth: true }, env);
		expect(read(dir, ".env")).toBe("KEY=real");
	});
	test("nothing is written through a link, outside the folder, or into git's and capcomd's files", async () => {
		const out = join(root, "outside"); mkdirSync(out);
		const { dir, repo } = await project({ "a.txt": "a" });
		symlinkSync(out, join(dir, "docs"));
		work(repo, "goal", (d) => { write(d, { "docs/x.txt": "x", ".capcomd/config.json": "{}", "ok.txt": "ok" }); symlinkSync("/etc/hosts", join(d, "hosts")); });
		const before = read(dir, ".capcomd/config.json");
		const r = await addToFolder(repo, "run-1", "goal", { by: "me" }, env);
		expect(r.left.sort()).toEqual(["docs/x.txt", "hosts"]);
		expect([readdirSync(out), read(dir, ".capcomd/config.json"), read(dir, "ok.txt"), existsSync(join(dir, "hosts"))]).toEqual([[], before, "ok", false]);
		for (const p of [".git/hooks/x", "a/.GIT/x", "../x", "/x", ".capcomd/x", ".g\u200bit/x", "git~1/x", ".git./x"]) expect(offLimits(p)).toBe(true);
		for (const p of [".github/x", "a.git/x", ".gitignore"]) expect(offLimits(p)).toBe(false);
	});
	test("undo leaves what the user changed since", async () => {
		const { dir, repo } = await project({ "a.txt": "a", "b.txt": "b" });
		work(repo, "goal", (d) => write(d, { "a.txt": "A", "b.txt": "B" }));
		await addToFolder(repo, "run-1", "goal", { by: "me" }, env);
		write(dir, { "b.txt": "mine" });
		expect(await undoInFolder(repo, "run-1", env)).toEqual({ undone: 1, changed: ["b.txt"] });
		expect([read(dir, "a.txt"), read(dir, "b.txt")]).toEqual(["a", "mine"]);
	});
	test("a run with nothing made has nothing to add", async () => {
		const { repo } = await project({ "a.txt": "a" });
		expect((await folderView(repo, "run-1", "goal", env))?.state).toBe("none");
		await expect(addToFolder(repo, "run-1", "goal", { by: "me" }, env)).rejects.toThrow("nothing to add");
	});
});
