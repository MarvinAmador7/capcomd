// `capcomd artifact connect` and `read` with a key, from the agent's own command to the service and back.
import { afterAll, beforeAll, expect, mock, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as relay from "../../src/core/relay";

// The first page here installs what pages are built with.
setDefaultTimeout(120_000);

// No engine here: who the agent is comes from this.
mock.module("../../src/core/relay", () => ({ ...relay, client: () => ({ scope: { getOrCreate: () => ({ getAgent: async () => null }) } }) }));
const ops = await import("../../src/primitives/ops");
mock.module("../../src/primitives/ops", () => ({ ...ops, recentRuns: () => [{ runId: "run-1", repo: "/p/orchard" }] }));
const { artifactOp } = await import("../../src/artifacts/op");
const { decideKey, keyAsks } = await import("../../src/artifacts/keys");
const { LocalSpool } = await import("../../src/subagents/spool");
const { pretend } = await import("../../src/vault/call");
const K = await import("../../src/vault/keys");
const { read } = await import("../../src/vault/store");

const KEY = "sk_made_up_Zq81kPw0Xy", SITE = "api.fakepay.test", home = mkdtempSync(join(tmpdir(), "capcomd-keys-op-")), before = process.env.CAPCOMD_HOME;
const service = http.createServer((q, s) => { s.writeHead(q.headers.authorization === `Bearer ${KEY}` ? 200 : 401, { "content-type": "application/json" }); s.end(JSON.stringify({ data: [q.method, q.url, q.headers.authorization] })); });
beforeAll(async () => {
	process.env.CAPCOMD_HOME = home;
	await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
	pretend.set(SITE, `http://127.0.0.1:${(service.address() as AddressInfo).port}`);
});
afterAll(() => {
	service.closeAllConnections(); service.close(); pretend.delete(SITE); mock.restore();
	if (before === undefined) delete process.env.CAPCOMD_HOME; else process.env.CAPCOMD_HOME = before;
	rmSync(home, { recursive: true, force: true });
});

test("it asks for a page, tries a request, and never shows the key", async () => {
	const dir = join(home, "rpc"), spool = new LocalSpool(dir);
	let on = true;
	const answer = (async () => {
		while (on) {
			for (const { file, req } of await spool.take()) {
				const res = await artifactOp("run-1", "agt-1", req!.args as any).then((result) => ({ id: req!.id, ok: true as const, result }), (e) => ({ id: req!.id, ok: false as const, error: { code: e.code, message: e.message, hint: e.hint } }));
				await spool.answer([{ file, res: res as any }]);
			}
			await Bun.sleep(20);
		}
	})();
	let all = "";
	const cli = async (...args: string[]) => {
		const p = Bun.spawn(["node", join(import.meta.dir, "../../src/subagents/vm-cli.mjs"), "artifact", ...args], { env: { ...process.env, CAPCOMD_RPC_DIR: dir }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const [out, bad] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
		all += out + bad;
		return JSON.parse(out);
	};
	try {
		const connect = ["connect", "fakepay", "--page", "Charges", "--why", "Adds up the charges"], url = `https://${SITE}/v1/charges?limit=2`;
		expect(await cli(...connect)).toMatchObject({ ok: false, error: { hint: expect.stringContaining("capcomd vault ask fakepay") } });
		expect(await cli("read", "fakepay", url)).toMatchObject({ ok: false, error: { message: 'this project has no key "fakepay"' } });
		K.add({ name: "Fakepay", sites: [SITE], projects: ["/p/orchard"], value: KEY });
		expect(await cli("connect", "fakepay", "--why", "x")).toMatchObject({ ok: false, error: { message: "which page?" } });
		const { asked } = await cli(...connect);
		expect(keyAsks()).toMatchObject([{ id: asked, page: "Charges", project: "/p/orchard" }]);
		// Trying one needs only what the vault already allows, and counts as a use of it.
		expect(await cli("read", "fakepay", url)).toMatchObject({ ok: true, value: { data: ["GET", "/v1/charges?limit=2", "Bearer [Fakepay key]"] } });
		expect(read().keys[0]).toMatchObject({ uses: 1, last: { runId: "run-1" } });
		expect(await cli("read", "fakepay", url, "--args", '{"auth":"basic"}')).toMatchObject({ ok: false, error: { message: expect.stringContaining("refused the Fakepay key") } });
		expect(await cli("read", "fakepay", url, "--args", '{"method":"POST"}')).toMatchObject({ ok: false, error: { message: expect.stringContaining("only reads") } });
		expect(await cli("read", "fakepay", "https://evil.example/")).toMatchObject({ ok: false, error: { message: expect.stringContaining("may not go to evil.example") } });
		expect(await cli("read", "fakepay")).toMatchObject({ ok: false, error: { message: "which address?" } });
		await decideKey(asked, true, async () => {});
		expect(await cli(...connect)).toMatchObject({ ok: true, allowed: true, key: "fakepay" });
		expect(all).not.toContain(KEY);
		expect(readFileSync(join(home, "vault-log.jsonl"), "utf8")).not.toContain(KEY);
	} finally { on = false; await answer; }
}, 60_000);
