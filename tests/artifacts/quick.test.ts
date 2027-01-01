// Small changes asked for on the page: several at once, put together, with a stand-in for the person's Claude Code.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as Q from "../../src/artifacts/quick";
import * as A from "../../src/artifacts/service";
import * as S from "../../src/artifacts/store";

// The first page here installs what pages are built with.
setDefaultTimeout(120_000);

mkdirSync(join(homedir(), ".cache"), { recursive: true });
const root = mkdtempSync(join(homedir(), ".cache/capcomd-quick-")), home = join(root, ".capcomd"), bin = join(root, "bin");
const before = { home: process.env.CAPCOMD_HOME, path: process.env.CAPCOMD_HOST_PATH };
const me: A.Maker = { runId: "run-1", agentId: "agt-1", agent: "Selene", project: "/p/orchard" };
const handed: string[] = [], hand: Q.Hand = async (_, c) => { handed.push(c.want); };
/** What it answers depends on what is wanted; "slow" ones take a while. */
const CLAUDE = `#!${process.execPath}
const all = await Bun.stdin.text(), want = /What they want: (.*)/.exec(all)[1];
const edit = (path, from, to, note) => "DOING: On it\\n<<<< " + path + "\\n" + from + "\\n====\\n" + to + "\\n>>>>\\nNOTE: " + note;
const says = async () => {
  if (want.startsWith("slow")) await Bun.sleep(want === "slow" ? 700 : 5000);
  if (want === "title") return edit("page.html", "<h1>Figs</h1>", "<h1>Ripe figs</h1>", "It says ripe now");
  if (want === "slow") return edit("page.html", "<p>One</p>", "<p>First</p>", "It says first");
  if (want === "stale") return all.includes("didn't work") ? edit("page.html", "<p>Two</p>", "<p>Second</p>", "It says second") : edit("page.html", "<p>Gone</p>", "x", "no");
  if (want === "color") return all.includes("They answered: “Green”") ? edit("page.html", "<p>Two</p>", "<p class=green>Two</p>", "It's green now") : "ASK: Which color? | Green | Blue";
  if (want === "big") return "BIG";
  if (want === "same") return "SAME: It says figs already";
  return "DOING: x\\nno";
};
const text = await says();
console.log(JSON.stringify({ type: "stream_event", event: { delta: { type: "text_delta", text: text.slice(0, 20) } } }));
console.log(JSON.stringify({ type: "result", is_error: false, result: text }));
`;
beforeAll(() => {
	process.env.CAPCOMD_HOME = home; process.env.CAPCOMD_HOST_PATH = bin;
	mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, "claude"), CLAUDE); chmodSync(join(bin, "claude"), 0o755);
});
afterAll(async () => {
	for (const a of S.list()) await A.drop(a.id);
	for (const [k, v] of [["CAPCOMD_HOME", before.home], ["CAPCOMD_HOST_PATH", before.path]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
	rmSync(root, { recursive: true, force: true });
});
const fresh = async () => (await A.make(me, { name: `Figs ${Math.random()}`, files: [{ path: "page.html", text: "<!doctype html><title>Figs</title>\n<h1>Figs</h1>\n<p>One</p>\n<p>Two</p>\n" }] })).id;
const part = (where: string) => ({ where, words: where });
const text = (id: string) => S.readSource(join(S.versionDir(id, S.get(id)!.current), "source"))[0]!.text!;
async function until(id: string, ok: (all: Q.Change[]) => boolean) { for (let i = 0; i < 400; i++) { const all = Q.changes(id); if (ok(all)) return all; await Bun.sleep(20); } throw new Error(JSON.stringify(Q.changes(id))); }
const over = (all: Q.Change[]) => all.every((c) => c.state === "done");

test("an answer in its form is read, and edits go in only where they fit", () => {
	const r = Q.parse("DOING: Making it big\n<<<< a.css\nh1 {}\n====\nh1 { color: red }\n>>>>\n<<<< a.css\nold\n====\n>>>>\nNOTE: It's big now\n");
	expect(Q.parse("<<<< a.md\nold\n====\nNOTE: not this\n>>>>\nNOTE: This one").note).toBe("This one");
	expect(r.edits).toEqual([{ path: "a.css", from: "h1 {}", to: "h1 { color: red }" }, { path: "a.css", from: "old", to: "" }]);
	expect(r.note).toBe("It's big now");
	const css = [{ path: "a.css", text: "h1 {}\nold\n" }, { path: "artifact.json", text: "{}" }];
	expect(Q.applied(css, r.edits)![0]!.text).toBe("h1 { color: red }\n\n");
	expect(Q.applied(css, [{ path: "a.css", from: "gone", to: "" }])).toBeNull();
	expect(Q.applied(css, [{ path: "artifact.json", from: "{}", to: "{\"needs\":{}}" }])).toBeNull();
	expect(Q.parse("ASK: Which? | One | Two")).toMatchObject({ ask: { question: "Which?", answers: ["One", "Two"] }, big: false });
	expect(Q.parse("BIG").big).toBe(true);
});
test("several at once: each lands when it is ready, and none undoes another", async () => {
	const id = await fresh();
	Q.start(id, { part: part("p1"), want: "slow" }, hand); Q.start(id, { part: part("h1"), want: "title" }, hand); Q.start(id, { part: part("p2"), want: "stale" }, hand);
	const first = await until(id, (all) => all.some((c) => c.state === "done"));
	expect(first.find((c) => c.want === "slow")!.state).toBe("working");
	const all = await until(id, over);
	expect(all.map((c) => c.says).sort()).toEqual(["It says first", "It says ripe now", "It says second"]);
	expect(text(id)).toContain("<h1>Ripe figs</h1>\n<p>First</p>\n<p>Second</p>");
	expect(S.get(id)!.versions.slice(1).every((v) => v.quick && v.agentId === "agt-1")).toBe(true);
}, 20_000);
test("the same part waits its turn, a question waits for its answer, and one stops alone", async () => {
	const id = await fresh();
	Q.start(id, { part: part("p2"), want: "color" }, hand);
	const [c] = await until(id, (all) => all[0]!.state === "asking");
	expect(c!.ask).toEqual({ question: "Which color?", answers: ["Green", "Blue"] });
	const long = Q.start(id, { part: part("h1"), want: "slower" }, hand)!, after = Q.start(id, { part: part("h1"), want: "title" }, hand)!;
	expect(after.state).toBe("waiting");
	Q.answer(id, c!.id, "Green", hand);
	await until(id, (all) => all.find((x) => x.id === c!.id)!.state === "done");
	expect(text(id)).toContain("class=green");
	Q.stop(id, long.id);
	const rest = await until(id, over);
	expect(rest.map((x) => x.want).sort()).toEqual(["color", "title"]);
}, 20_000);
test("what the page already does changes nothing", async () => {
	const id = await fresh();
	Q.start(id, { part: part("h1"), want: "same" }, hand);
	expect((await until(id, over))[0]).toMatchObject({ says: "It says figs already", version: 1 });
	expect(S.get(id)!.current).toBe(1);
}, 20_000);
test("what is too big, or that no helper gets right, goes to whoever made it", async () => {
	const id = await fresh();
	Q.start(id, { want: "big" }, hand); Q.start(id, { part: part("h1"), want: "nonsense" }, hand);
	await until(id, (all) => all.every((c) => c.state === "handed"));
	expect(handed.sort()).toEqual(["big", "nonsense"]);
	await A.make(me, { id, name: "Figs", note: "All new", files: [{ path: "page.html", text: "<title>Figs</title><h1>New</h1>" }] });
	expect(Q.changes(id).map((c) => [c.state, c.says])).toEqual([["done", "All new"], ["done", "All new"]]);
}, 20_000);
test("whoever made it can't undo what the person changed, by id or by name", async () => {
	const id = await fresh(), name = S.get(id)!.name, files = [{ path: "page.html", text: "<title>Figs</title><h1>Mine</h1>" }];
	Q.start(id, { part: part("h1"), want: "title" }, hand);
	await until(id, over);
	for (const by of [{ id }, {}]) expect(A.make(me, { ...by, name, files, had: () => 0 })).rejects.toThrow("the person changed it");
	expect((await A.make(me, { name, files, had: () => 2 })).version).toBe(3);
}, 20_000);
test("deleting it ends who is at work on it, with all they started", async () => {
	const id = await fresh();
	Q.start(id, { part: part("h1"), want: "slower" }, hand); Q.start(id, { part: part("h1"), want: "title" }, hand);
	await Bun.sleep(400);
	const out = () => Bun.spawnSync(["pgrep", "-f", join(bin, "claude")]).stdout.toString().trim();
	expect(out()).not.toBe("");
	Q.stopAll(id); await A.drop(id); await Bun.sleep(200);
	expect(out()).toBe("");
	await A.restore(id);
	expect(Q.changes(id)).toEqual([]);
}, 20_000);
test("a version the person went back to during a build stays", async () => {
	const id = await fresh();
	Q.start(id, { part: part("h1"), want: "title" }, hand);
	await until(id, over);
	const v = S.get(id)!.versions[0]!, files = [{ path: "page.html", text: "<title>Figs</title><h1>Late</h1>" }];
	const late = A.make(me, { id, files, quick: { base: 2, still: () => { A.update(id, { version: v.n }); return true; } } });
	expect(late).rejects.toBeInstanceOf(A.Moved);
	await late.catch(() => {});
	expect(S.get(id)!.current).toBe(1);
}, 20_000);
