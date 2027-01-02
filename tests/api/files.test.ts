// Capability files: a file the user gives an agent with a message or a goal, from the upload to the agent's own machine.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addClient, loadClients } from "../../src/api/clients";
import { harnessApp } from "../../src/api/server";
import { harnessState } from "../../src/api/state";
import { memorySource } from "../../src/api/source";
import { filePlacer } from "../../src/files/place";
import { FILE_MAX_BYTES, diskName, filePath, fileMark, imageSize, putFile, putPath, withFiles } from "../../src/files/store";

const dir = mkdtempSync(join(tmpdir(), "capcomd-files-"));
const had = process.env.CAPCOMD_HOME;
beforeAll(() => { process.env.CAPCOMD_HOME = join(dir, "home"); });
afterAll(() => { if (had === undefined) delete process.env.CAPCOMD_HOME; else process.env.CAPCOMD_HOME = had; rmSync(dir, { recursive: true, force: true }); });

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAADklEQVR42mP4z8AARgAAIf0D/WYyT1cAAAAASUVORK5CYII=", "base64");
const path = join(dir, "clients.json");
const reader = addClient("reader", ["read"], path).token, steer = addClient("app", ["read", "steer", "configure"], path).token, plugin = addClient("plugin", ["read", "steer"], path).token;
function setup() {
	const agents = [{ id: "a1", runId: "run-1", parent: null, depth: 0, profile: "worker", status: "running", text: "", task: "t", taskAttachment: null, result: null, updatedAt: null }] as any[];
	const src = memorySource({ runs: [{ id: "run-1", projectId: null, label: "demo", state: "running", goal: null, repo: "/r", createdAt: "2026-10-25T07:00:00.000Z" }], agents: { "run-1": agents }, events: { "run-1": [] } });
	const app = harnessApp({ source: src, clients: () => loadClients(path), pollMs: 20, state: harnessState(null) });
	const call = async (method: string, p: string, body?: string | Buffer, o: { token?: string; key?: string } = {}) =>
		app.request(p, { method, headers: { authorization: `Bearer ${o.token ?? steer}`, ...(o.key ? { "idempotency-key": o.key } : {}) }, ...(body !== undefined ? { body: body as string } : {}) });
	const json = async (r: Response | Promise<Response>) => { const x = await r; return { status: x.status, body: await x.json() as any }; };
	return { src, call, json };
}

describe("keeping a file", () => {
	test("a file is text when its bytes are, whatever its name says", async () => {
		const { call, json } = setup();
		const type = async (name: string, body: Buffer) => (await json(call("POST", `/v1/files?name=${name}`, body))).body.mediaType;
		expect(await type("notes.zzz", Buffer.from("Precio: 5 €\n"))).toBe("text/plain");
		expect(await type("data.zzz", Buffer.from([1, 0, 2, 255]))).toBe("application/octet-stream");
		// Cut in the middle of a character, at the part that is read to tell.
		expect(await type("long.zzz", Buffer.from("€".repeat(100_000)))).toBe("text/plain");
	});
	test("its bytes come back, with a picture's size and one id for the same file", async () => {
		const { call, json } = setup();
		const a = await json(call("POST", "/v1/files?name=Screenshot%202026%20at%203.41%E2%80%AFPM.png", PNG));
		expect(a).toMatchObject({ status: 201, body: { name: "Screenshot 2026 at 3.41 PM.png", mediaType: "image/png", bytes: PNG.length, width: 3, height: 2 } });
		expect(a.body.path).toBeUndefined();
		expect((await json(call("POST", "/v1/files?name=Screenshot%202026%20at%203.41%E2%80%AFPM.png", PNG))).body.id).toBe(a.body.id);
		const got = await call("GET", `/v1/files/${a.body.id}/content`);
		expect(got.headers.get("content-type")).toBe("image/png");
		expect(Buffer.from(await got.arrayBuffer()).equals(PNG)).toBe(true);
	});
	test("over the limit is refused and leaves nothing; reading needs no steer, sending does", async () => {
		const { call, json } = setup();
		const mb = new Uint8Array(1024 * 1024);
		const big = (async function* () { for (let i = 0; i <= FILE_MAX_BYTES / mb.length; i++) yield mb; })();
		expect(putFile("big.bin", big)).rejects.toThrow("over 100 MB");
		expect((await call("POST", "/v1/files?name=a.txt", "a", { token: reader })).status).toBe(403);
		expect((await json(call("POST", "/v1/files", "a"))).status).toBe(422);
	});
	test("only a client that may change settings names a path of this machine", async () => {
		const { call } = setup();
		writeFileSync(join(dir, "secret.txt"), "s");
		const body = JSON.stringify({ path: join(dir, "secret.txt") });
		expect((await call("POST", "/v1/files/local", body, { token: plugin })).status).toBe(403);
		expect((await call("POST", "/v1/files", "a", { token: plugin })).status).not.toBe(403);
	});
	test("a path: a file is copied, a folder is pointed at", async () => {
		const { call, json } = setup();
		const at = join(dir, "brand kit");
		mkdirSync(join(at, "node_modules"), { recursive: true });
		writeFileSync(join(at, "logo.svg"), "<svg/>"); writeFileSync(join(at, "node_modules", "x"), "x");
		const folder = await json(call("POST", "/v1/files/local", JSON.stringify({ path: at })));
		expect(folder).toMatchObject({ status: 201, body: { name: "brand kit", folder: { files: 1 } } });
		expect(filePath(folder.body.id)!.path).toBe(at);
		const file = await json(call("POST", "/v1/files/local", JSON.stringify({ path: join(at, "logo.svg") })));
		expect(filePath(file.body.id)!.path).not.toContain("brand kit");
		// Never shown as a page: an SVG is served as text.
		expect((await call("GET", `/v1/files/${file.body.id}/content`)).headers.get("content-type")).toContain("text/plain");
		expect((await json(call("POST", "/v1/files/local", JSON.stringify({ path: join(dir, "nope") })))).status).toBe(404);
	});
	test("names a shell can repeat", () => {
		expect(diskName("Screenshot 2026-12-28 at 3.41.00 PM.png")).toBe("Screenshot-2026-12-28-at-3.41.00-PM.png");
		expect(diskName("../../etc/$(x).sh")).not.toContain("$");
		expect(diskName("日本.pdf")).toBe("file.pdf");
	});
	test("a JPEG's size", () => {
		expect(imageSize(Buffer.from("ffd8ffe000104a46494600010100000100010000ffc0001108012c019003012200021101031101", "hex"))).toEqual({ width: 400, height: 300 });
	});
});

describe("sending it", () => {
	test("a message carries it, words or not; the same key with other files is a conflict", async () => {
		const { src, call, json } = setup();
		const f = await putFile("notes.txt", (async function* () { yield Buffer.from("hi"); })());
		const send = (key: string, body: unknown) => json(call("POST", "/v1/runs/run-1/agents/a1/messages", JSON.stringify(body), { key }));
		expect((await send("files-key-1", { body: "", files: [f.id] })).status).toBe(200);
		expect((await send("files-key-1", { body: "", files: [f.id] })).status).toBe(200);
		expect((await send("files-key-1", { body: "" })).status).toBe(422);
		expect((await send("files-key-1", { body: "x", files: [f.id] })).status).toBe(409);
		expect((src as any).delivered).toHaveLength(1);
		const m = await json(call("GET", "/v1/runs/run-1/messages"));
		expect((m.body.messages ?? m.body)[0].files).toEqual([f]);
		expect(await send("files-key-2", { body: "x", files: [`fil-${"0".repeat(32)}`] })).toMatchObject({ status: 422, body: { field: "files" } });
		expect(await send("files-key-3", { body: "x", files: ["../x"] })).toMatchObject({ status: 422, body: { field: "files" } });
	});
	test("a new thread takes them with its goal", async () => {
		const { call, json } = setup();
		const f = await putFile("notes.txt", (async function* () { yield Buffer.from("hi"); })());
		const r = await json(call("POST", "/v1/runs", JSON.stringify({ goal: "Read it", files: [`fil-${"0".repeat(32)}`] }), { key: "files-run-1" }));
		expect(r).toMatchObject({ status: 422, body: { field: "files" } });
		expect((await json(call("POST", "/v1/runs", JSON.stringify({ goal: "Read it", files: [f.id] }), { key: "files-run-2" }))).status).toBe(201);
	});
});

describe("in the agent's machine", () => {
	const local = (root: string) => ({
		exec: async (cmd: string[]) => { const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" }); return { code: await p.exited, stdout: await new Response(p.stdout).text(), stderr: await new Response(p.stderr).text() }; },
		upload: async (to: string, data: Uint8Array) => { expect(to.startsWith(root)).toBe(true); mkdirSync(join(to, ".."), { recursive: true }); writeFileSync(to, data); },
	});
	test("This Mac reads it where it is; another machine gets a copy; a path handed on works there too", async () => {
		const f = await putFile("shot 1.png", (async function* () { yield PNG; })());
		const text = withFiles("Look", [f]);
		expect(text).toContain(fileMark(f.id));
		const here = await filePlacer(null, "/w")(text);
		expect(here).toContain(filePath(f.id)!.path);
		expect(here).not.toContain("capcomd-file:");
		const w1 = join(dir, "w1"), w2 = join(dir, "w2");
		const there = await filePlacer(local(w1), w1)(text), at = `${w1}/files/${f.id}/shot-1.png`;
		expect(there).toContain(at);
		expect(readFileSync(at).equals(PNG)).toBe(true);
		expect(await filePlacer(local(w2), w2)(`Compare ${at}, please.`)).toBe(`Compare ${w2}/files/${f.id}/shot-1.png, please.`);
	});
	test("a folder goes whole, without its packages", async () => {
		const at = join(dir, "kit");
		mkdirSync(join(at, "node_modules"), { recursive: true }); writeFileSync(join(at, "a.txt"), "a"); writeFileSync(join(at, "node_modules", "x"), "x");
		const f = await putPath(at), w = join(dir, "w3");
		await filePlacer(local(w), w)(fileMark(f.id));
		expect(readFileSync(`${w}/files/${f.id}/kit/a.txt`, "utf8")).toBe("a");
		expect(existsSync(`${w}/files/${f.id}/kit/node_modules`)).toBe(false);
	});
	test("one that can't be copied is said, and the words still go", async () => {
		const f = await putFile("a.txt", (async function* () { yield Buffer.from("a"); })());
		const out = await filePlacer({ exec: async () => ({ code: 1, stdout: "", stderr: "disk full" }), upload: async () => {} }, "/w")(withFiles("Look", [f]));
		expect(out).toStartWith("Look");
		expect(out).toContain("couldn't copy it to your machine: disk full");
	});
});
