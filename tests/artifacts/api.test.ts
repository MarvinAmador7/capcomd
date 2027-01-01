// The app's side of artifacts: listing, opening, changing and connecting over the daemon's API.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as A from "../../src/artifacts/service";
import * as S from "../../src/artifacts/store";
import { fakeZoho } from "./fake-zoho";
import { addClient, loadClients } from "../../src/api/clients";
import { harnessApp } from "../../src/api/server";
import { memorySource } from "../../src/api/source";
import { harnessState } from "../../src/api/state";

// The first page here installs what pages are built with.
setDefaultTimeout(120_000);

const home = mkdtempSync(join(tmpdir(), "capcomd-artifacts-api-")), before = { h: process.env.CAPCOMD_HOME, l: process.env.CAPCOMD_CONNECTION_LOCAL }, zoho = fakeZoho();
const clients = join(home, "clients.json"), full = addClient("app", ["read", "steer", "approve", "configure"], clients).token, some = addClient("other", ["read", "steer"], clients).token;
const app = harnessApp({ source: memorySource({}), clients: () => loadClients(clients), state: harnessState(null) });
async function api(method: string, path: string, body?: unknown, scopes?: string): Promise<{ status: number; body: any }> {
	const r = await app.request(path, { method, headers: { authorization: `Bearer ${scopes ? some : full}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
	return { status: r.status, body: await r.json() };
}
beforeAll(() => { process.env.CAPCOMD_HOME = home; process.env.CAPCOMD_CONNECTION_LOCAL = "1"; });
afterAll(async () => {
	for (const a of S.list()) await A.drop(a.id);
	zoho.stop();
	if (before.h === undefined) delete process.env.CAPCOMD_HOME; else process.env.CAPCOMD_HOME = before.h;
	if (before.l === undefined) delete process.env.CAPCOMD_CONNECTION_LOCAL; else process.env.CAPCOMD_CONNECTION_LOCAL = before.l;
	rmSync(home, { recursive: true, force: true });
});

test("artifacts are listed by project, opened, set back and deleted", async () => {
	const me = { runId: "run-1", agentId: "agt-1", agent: "Selene", project: "/p/orchard" }, page = (t: string) => [{ path: "page.html", text: `<title>Figs</title><h1>${t}</h1>` }];
	const { id } = await A.make(me, { files: page("one") });
	await A.make(me, { files: page("two"), note: "Second" });
	expect((await api("GET", "/v1/artifacts?repo=/p/other")).body.artifacts).toEqual([]);
	const r = await api("GET", "/v1/artifacts?repo=/p/orchard");
	expect(r.body.artifacts).toMatchObject([{ id, name: "Figs", version: 2, kind: "page", versions: [{ n: 2, note: "Second" }, { n: 1, note: null }] }]);
	expect(r.body.connections).toMatchObject([{ id: "zoho", state: "off", known: false }]);
	const { url } = (await api("POST", `/v1/artifacts/${id}/open`)).body;
	expect(url).toStartWith("http://127.0.0.1:");
	expect((await api("POST", `/v1/artifacts/${id}/open`, { version: 1 })).body.url).not.toBe(url);
	expect((await api("POST", `/v1/artifacts/${id}/open`, { version: 7 })).status).toBe(404);
	expect((await api("PATCH", `/v1/artifacts/${id}`, { version: 1 })).body.version).toBe(1);
	expect((await api("PATCH", `/v1/artifacts/${id}`, { version: 1 }, "read,steer")).status).toBe(403);
	expect((await api("DELETE", `/v1/artifacts/${id}`, undefined, "read,steer")).status).toBe(403);
	expect((await api("DELETE", `/v1/artifacts/${id}`)).body).toEqual({ deleted: true });
	expect((await api("GET", "/v1/artifacts")).body).toMatchObject({ artifacts: [], deleted: [{ id, name: "Figs" }] });
	expect((await api("POST", `/v1/artifacts/${id}/restore`, undefined, "read,steer")).status).toBe(403);
	expect((await api("POST", `/v1/artifacts/${id}/restore`)).body).toMatchObject({ id, version: 1, deletedAt: null });
	expect((await api("POST", "/v1/artifacts/art-000000000000/restore")).status).toBe(404);
	await api("POST", `/v1/artifacts/${id}/open`, { seen: true });
	expect((await api("GET", "/v1/artifacts")).body).toMatchObject({ artifacts: [{ id, seen: { version: 1 } }], deleted: [] });
});

test("a connection is signed in to from the app, and its address stays in the daemon", async () => {
	expect((await api("POST", "/v1/connections/zoho", { action: "connect", url: zoho.url }, "read,steer")).status).toBe(403);
	expect((await api("POST", "/v1/connections/nope", { action: "connect" })).status).toBe(404);
	expect(await api("POST", "/v1/connections/zoho", { action: "connect", url: "https://example.com/mcp" })).toMatchObject({ status: 422, body: { field: "url" } });
	const r = await api("POST", "/v1/connections/zoho", { action: "connect", url: zoho.url });
	expect(r.body.state).toBe("waiting");
	const listed = await api("GET", "/v1/artifacts");
	expect(listed.body.connections[0].state).toBe("waiting");
	expect(JSON.stringify(listed.body)).not.toContain("127.0.0.1");
	expect((await api("POST", "/v1/connections/zoho", { action: "cancel" })).body.state).toBe("off");
	zoho.state.deny = true;
	await fetch((await api("POST", "/v1/connections/zoho", { action: "connect", url: zoho.url })).body.signinUrl);
	expect((await api("GET", "/v1/artifacts")).body.connections[0]).toMatchObject({ state: "off", error: expect.stringContaining("didn’t let capcomd in") });
	zoho.state.deny = false;
	await fetch((await api("POST", "/v1/connections/zoho", { action: "connect", url: zoho.url })).body.signinUrl);
	expect((await api("GET", "/v1/artifacts")).body.connections[0]).toMatchObject({ state: "on", known: true });
	expect((await api("DELETE", "/v1/connections/zoho")).body).toMatchObject({ state: "off", known: false });
	expect((await api("POST", "/v1/connection-asks/cna-0", { allow: true })).status).toBe(404);
});
