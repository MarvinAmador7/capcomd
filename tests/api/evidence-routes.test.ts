// WP-05, the pilot cut (docs/specs/verification-layer/work-packages/wave-1.md): the four evidence routes
// (evidence-store.md §7). Rows 1, 2, 3 and 6 of the package's acceptance test, and the bounds on what a caller may ask
// of an artifact. One temporary CAPCOMD_HOME holds the clients file and the store; removed in teardown.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addClient, loadClients } from "../../src/api/clients";
import { harnessApp } from "../../src/api/server";
import { memorySource } from "../../src/api/source";
import { harnessState } from "../../src/api/state";
import { openStore, type EvidenceStore } from "../../src/verification/store";
import { evidenceWriter, type EvidenceDraft } from "../../src/verification/writer";

const RUN = "run-1";
let home: string;
let savedHome: string | undefined;
let reader: string, steer: string;
let store: EvidenceStore;
let app: ReturnType<typeof harnessApp>;
let n = 0;

beforeAll(() => {
	savedHome = process.env.CAPCOMD_HOME;
	home = mkdtempSync(join(tmpdir(), "capcomd-evidence-routes-"));
	process.env.CAPCOMD_HOME = home;
	reader = addClient("reader", ["read"], join(home, "clients.json")).token;
	steer = addClient("steerer", ["read", "steer"], join(home, "clients.json")).token;
});
afterAll(() => {
	if (savedHome === undefined) delete process.env.CAPCOMD_HOME; else process.env.CAPCOMD_HOME = savedHome;
	rmSync(home, { recursive: true, force: true });
});
// A fresh store and app per test, so the file can run in any order.
beforeEach(() => {
	store = openStore(join(home, `case-${++n}`));
	const run = { id: RUN, projectId: null, label: "demo", state: "running", goal: null, repo: "/r", createdAt: "2026-12-08T07:00:00.000Z" };
	app = harnessApp({ source: memorySource({ runs: [run], agents: { [RUN]: [] } }), clients: () => loadClients(join(home, "clients.json")), state: harnessState(null), evidence: store });
});

const subject = { tree: "a".repeat(40), commit: "b".repeat(40), baseTree: "c".repeat(40), targetSha: "d".repeat(40) };
const runner = () => evidenceWriter(store, { runId: RUN, vfyId: "vfy-1", verifier: { name: "command", version: "1", kind: "command" }, subject, environment: { envId: "env-1", place: "host", checkout: "worktree" } });
const draft = (over: Partial<EvidenceDraft> = {}): EvidenceDraft => ({
	claimIds: ["clm-0123456789abcdef"], recipe: null, outcome: "pass", reach: { units: 3, witness: "3 pass" }, sensitivity: { kind: "none", detail: "" },
	fidelity: null, attempt: 1, attemptsAgree: null, summary: "3 pass, 0 fail", excerpt: "3 pass\n0 fail", artifacts: [], durationMs: 1200, queuedMs: 0, cost: null, fingerprint: null,
	...over,
});
const get = (path: string, token = reader) => app.request(path, { headers: { authorization: `Bearer ${token}` } });
const post = (path: string, token: string, body: unknown) => app.request(path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const exhibit = { name: "out.log", mediaType: "text/plain", text: "ran it by hand\nok\n", summary: "the output of my own run" };

describe("POST /v1/runs/{runId}/evidence", () => {
	test("row 1: with a steer token it stores a record whose origin is agent, even when the body says runner", async () => {
		const res = await post(`/v1/runs/${RUN}/evidence`, steer, { ...exhibit, origin: "runner" });
		expect(res.status).toBe(201);
		const made = await res.json() as any;
		expect(made).toMatchObject({ runId: RUN, origin: "agent", verifier: { name: "exhibit" }, summary: exhibit.summary });
		const stored = store.getRecord(RUN, made.evidenceId)!;
		expect(stored).toMatchObject({ origin: "agent", verifier: { name: "exhibit" }, vfyId: null });
		expect(store.verifySeal(stored)).toBe(true);
		expect(stored.artifacts.map((a) => a.name)).toEqual(["out.log"]);
		expect(new TextDecoder().decode(store.readBlob(stored.artifacts[0]!.digest)!)).toBe(exhibit.text);
	});

	test("row 2: no body creates a runner record: each attempt ends agent, or 422", async () => {
		const attempts: Array<Record<string, unknown> | string> = [
			{ ...exhibit, origin: "runner" },
			{ ...exhibit, origin: "judge", judge: { agentId: "a1", profile: "p", family: "f" } },
			{ ...exhibit, origin: "person" },
			{ ...exhibit, origin: "service" },
			{ ...exhibit, verifier: { name: "command", version: "9", kind: "command" } },
			{ ...exhibit, verifier: "command", kind: "command" },
			{ ...exhibit, vfyId: "vfy-1", outcome: "pass", reach: { units: 99, witness: "all" }, sensitivity: { kind: "red_green", detail: "x" }, seal: "0".repeat(64), evidenceId: "evd-0000000000000000" },
			{ record: { ...draft(), origin: "runner", runId: RUN }, ...exhibit },
			{ ...exhibit, data: Buffer.from("bytes").toString("base64"), text: undefined, mediaType: "application/octet-stream", origin: "runner" },
			{ origin: "runner", summary: "no artifact" },
			{ ...exhibit, summary: "" },
			{ ...exhibit, text: "both", data: "Ym90aA==" },
			{ ...exhibit, name: "../../key" },
			{ ...exhibit, claimIds: "clm-0123456789abcdef" },
			[{ ...exhibit, origin: "runner" }] as unknown as Record<string, unknown>,
			"not json",
		];
		const ended: string[] = [];
		for (const body of attempts) {
			const res = await post(`/v1/runs/${RUN}/evidence`, steer, body);
			if (res.status === 201) ended.push(((await res.json()) as any).origin);
			else { expect(res.status).toBe(422); ended.push("422"); }
		}
		expect(ended.every((e) => e === "agent" || e === "422")).toBe(true);
		expect(ended.slice(0, 9)).toEqual(Array(9).fill("agent"));
		expect(ended.slice(9)).toEqual(Array(7).fill("422"));
		// What is in the store: nothing but agents' records, none in a verification, each named an exhibit.
		const all = store.listRecords(RUN);
		expect(all.length).toBe(9);
		for (const r of all) expect(r).toMatchObject({ origin: "agent", verifier: { name: "exhibit" }, vfyId: null });
		expect(all.some((r) => r.outcome === "pass" || r.reach !== null || r.sensitivity.kind !== "none" || r.judge !== undefined)).toBe(false);
	});

	test("row 6: a read token cannot POST", async () => {
		const res = await post(`/v1/runs/${RUN}/evidence`, reader, exhibit);
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ code: "forbidden" });
		expect(store.listRecords(RUN)).toEqual([]);
		expect((await app.request(`/v1/runs/${RUN}/evidence`, { method: "POST", body: JSON.stringify(exhibit) })).status).toBe(401);
	});

	test("an unknown run is 404, and nothing is stored", async () => {
		expect((await post("/v1/runs/run-none/evidence", steer, exhibit)).status).toBe(404);
		expect(store.listRecords("run-none")).toEqual([]);
	});
});

describe("GET /v1/runs/{runId}/evidence", () => {
	test("row 3: ?outcome=fail&fields=evidenceId,summary returns only those two keys", async () => {
		const w = runner();
		await w.record(draft({ summary: "passes" }));
		const failed = [await w.record(draft({ outcome: "fail", summary: "1 fail", attempt: 1 })), await w.record(draft({ outcome: "fail", summary: "2 fail", attempt: 2 }))];
		const res = await get(`/v1/runs/${RUN}/evidence?outcome=fail&fields=evidenceId,summary`);
		expect(res.status).toBe(200);
		const page = await res.json() as any;
		expect(page.records.length).toBe(2);
		for (const r of page.records) expect(Object.keys(r).sort()).toEqual(["evidenceId", "summary"]);
		// Newest first.
		expect(page.records).toEqual([{ evidenceId: failed[1], summary: "2 fail" }, { evidenceId: failed[0], summary: "1 fail" }]);
		expect(page).toMatchObject({ total: 2, next: null });
	});

	test("records come without their excerpt unless fields asks; a page says where the next one starts", async () => {
		const w = runner();
		const ids: string[] = [];
		for (let i = 1; i <= 5; i++) ids.push(await w.record(draft({ attempt: i, claimIds: [i % 2 ? "clm-odd" : "clm-even"] })));
		const first = await (await get(`/v1/runs/${RUN}/evidence?limit=2`)).json() as any;
		expect(first.records.map((r: any) => r.evidenceId)).toEqual([ids[4], ids[3]]);
		expect("excerpt" in first.records[0]).toBe(false);
		expect(first.records[0]).toMatchObject({ origin: "runner", outcome: "pass", vfyId: "vfy-1" });
		expect(first).toMatchObject({ total: 5, next: ids[3] });
		const second = await (await get(`/v1/runs/${RUN}/evidence?limit=2&cursor=${first.next}`)).json() as any;
		expect(second.records.map((r: any) => r.evidenceId)).toEqual([ids[2], ids[1]]);
		const asked = await (await get(`/v1/runs/${RUN}/evidence?fields=evidenceId,excerpt&claimId=clm-even&vfyId=vfy-1`)).json() as any;
		expect(asked.records).toEqual([{ evidenceId: ids[3], excerpt: "3 pass\n0 fail" }, { evidenceId: ids[1], excerpt: "3 pass\n0 fail" }]);
		expect((await get(`/v1/runs/${RUN}/evidence?fields=evidenceId,nonesuch`)).status).toBe(422);
		expect((await get(`/v1/runs/${RUN}/evidence?outcome=maybe`)).status).toBe(422);
		expect((await get(`/v1/runs/${RUN}/evidence?limit=100000`)).status).toBe(422);
		expect((await get("/v1/runs/run-none/evidence")).status).toBe(404);
	});

	test("GET …/evidence/{evidenceId} is the one record, with its excerpt", async () => {
		const id = await runner().record(draft({ outcome: "fail", excerpt: "error: boom" }));
		const res = await get(`/v1/runs/${RUN}/evidence/${id}`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(store.getRecord(RUN, id) as any);
		expect((await get(`/v1/runs/${RUN}/evidence/evd-0000000000000000`)).status).toBe(404);
	});
});

describe("GET /v1/runs/{runId}/evidence/{evidenceId}/artifacts/{name}", () => {
	const seeded = async () => {
		const w = runner();
		const text = await w.artifact("output.txt", Array.from({ length: 1000 }, (_, i) => `line ${i + 1}${(i + 1) % 100 === 0 ? " error" : ""}`).join("\n") + "\n", "text/plain");
		const png = await w.artifact("shot.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]), "image/png");
		return w.record(draft({ artifacts: [text, png] }));
	};

	test("a text artifact is served as a slice of its lines, at most 400", async () => {
		const id = await seeded();
		const base = `/v1/runs/${RUN}/evidence/${id}/artifacts/output.txt`;
		const slice = await (await get(`${base}?from=120&lines=61`)).json() as any;
		expect(slice).toMatchObject({ name: "output.txt", total: 1000, matched: 61, truncated: false });
		expect(slice.lines.length).toBe(61);
		expect(slice.lines[0]).toEqual({ n: 120, text: "line 120" });
		expect(slice.lines.at(-1)).toEqual({ n: 180, text: "line 180" });
		const whole = await (await get(base)).json() as any;
		expect(whole.lines.length).toBe(400);
		expect(whole).toMatchObject({ total: 1000, truncated: true });
		const grep = await (await get(`${base}?grep=${encodeURIComponent("error$")}`)).json() as any;
		expect(grep.lines.map((l: any) => l.n)).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
		const tail = await (await get(`${base}?tail=3`)).json() as any;
		expect(tail.lines.map((l: any) => l.n)).toEqual([998, 999, 1000]);
	});

	test("what a caller may ask is bounded: 400 lines, a pattern of at most 200 characters", async () => {
		const id = await seeded();
		const base = `/v1/runs/${RUN}/evidence/${id}/artifacts/output.txt`;
		for (const q of ["lines=401", "tail=401", "lines=0", "from=0", "from=x", `grep=${"a".repeat(201)}`, `grep=${encodeURIComponent("(")}`, "grep="]) {
			const res = await get(`${base}?${q}`);
			expect([q, res.status]).toEqual([q, 422]);
			expect(await res.json()).toMatchObject({ code: "invalid" });
		}
		expect((await get(`${base}?lines=400`)).status).toBe(200);
		expect((await get(`${base}?grep=${"a".repeat(200)}`)).status).toBe(200);
	});

	test("grep is a fixed string, matched without regard to case: no regular expression runs on the daemon", async () => {
		const w = runner();
		const text = await w.artifact("grep.txt", ["a.b one", "A.B two", "axb three", "(a+)+$ written out", "nothing here"].join("\n") + "\n", "text/plain");
		const id = await w.record(draft({ artifacts: [text] }));
		const base = `/v1/runs/${RUN}/evidence/${id}/artifacts`;
		const grep = async (name: string, pattern: string) => {
			const res = await get(`${base}/${name}?grep=${encodeURIComponent(pattern)}`);
			expect([pattern, res.status]).toEqual([pattern, 200]);
			return (await res.json()) as any;
		};
		// The dot is a dot: "axb" is not a match; "A.B" finds both cases.
		expect((await grep("grep.txt", "A.B")).lines.map((l: any) => l.text)).toEqual(["a.b one", "A.B two"]);
		expect((await grep("grep.txt", "(A+)+$")).lines.map((l: any) => l.n)).toEqual([4]);
		// What is not a regular expression is still a pattern: no 422.
		expect((await grep("grep.txt", "(")).lines.map((l: any) => l.n)).toEqual([4]);
	});

	test("a pattern a regular expression would backtrack on answers at once", async () => {
		const w = runner();
		// Lines a backtracking pattern takes long over (JSC gives up on each after about 400 ms).
		const slow = await w.artifact("slow.txt", Array.from({ length: 10 }, () => `${"a".repeat(5000)}!`).join("\n") + "\n", "text/plain");
		const id = await w.record(draft({ artifacts: [slow] }));
		const started = performance.now();
		const res = await get(`/v1/runs/${RUN}/evidence/${id}/artifacts/slow.txt?grep=${encodeURIComponent("(a+)+$")}`);
		const took = performance.now() - started;
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ matched: 0, total: 10 });
		expect(took).toBeLessThan(1000);
	}, 30_000);

	test("a binary artifact is served as its bytes; an unknown artifact or record is 404", async () => {
		const id = await seeded();
		const res = await get(`/v1/runs/${RUN}/evidence/${id}/artifacts/shot.png`);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("image/png");
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]);
		expect((await get(`/v1/runs/${RUN}/evidence/${id}/artifacts/nonesuch.txt`)).status).toBe(404);
		expect((await get(`/v1/runs/${RUN}/evidence/evd-0000000000000000/artifacts/output.txt`)).status).toBe(404);
		expect((await app.request(`/v1/runs/${RUN}/evidence/${id}/artifacts/output.txt`)).status).toBe(401);
	});
});
