import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RelayError } from "../../src/core/errors";
import { addClient, loadClients } from "../../src/api/clients";
import { BoardPage } from "../../src/api/contract";
import { harnessApp } from "../../src/api/server";
import { memorySource } from "../../src/api/source";
import { harnessState } from "../../src/api/state";

test("the board is a scoped read with the driver's decision filter and cursor", async () => {
	const dir = mkdtempSync(join(tmpdir(), "board-api-"));
	try {
		const clients = join(dir, "clients.json");
		const token = addClient("desktop", ["read"], clients).token;
		const source = memorySource({});
		const calls: unknown[] = [];
		source.board = async (run, since, next) => {
			if (since === 888) throw new RelayError("engine_recovering", "Restarting", "");
			if (since === 999) throw new RelayError("conflict", "Cursor ahead of this run", "");
			calls.push([run, since, next]);
			return run === "run-a" ? { tasks: [], cursor: 45, more: true } : null;
		};
		const app = harnessApp({ source, clients: () => loadClients(clients), state: harnessState(null) });
		const get = (path: string) => app.request(path, { headers: { authorization: "Bearer " + token } });
		const path = "/v1/runs/run-a/board";
		expect(await (await get("/v1/health")).json()).toMatchObject({ capabilities: expect.arrayContaining(["runs.board"]) });
		expect((await app.request(path)).status).toBe(401);
		const conflict = await get(path + "?since=999");
		expect(conflict.status).toBe(409);
		expect(await conflict.json()).toMatchObject({ code: "conflict" });
		const busy = await get(path + "?since=888");
		expect(busy.status).toBe(503);
		expect(await busy.json()).toMatchObject({ code: "unavailable" });
		expect((await get(path + "?since=-1")).status).toBe(422);
		expect((await get(path + "?next=accept")).status).toBe(422);
		expect((await get("/v1/runs/run-missing/board")).status).toBe(404);
		expect(await (await get(path + "?next=decision&since=42")).json()).toEqual({ tasks: [], cursor: 45, more: true });
		expect(calls).toEqual([["run-missing", 0, undefined], ["run-a", 42, "decision"]]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("board projection omits private requests, artifacts and draft commands", () => {
	const row = {
		taskId: "wrk-a", title: "Review", status: "claimed", holder: "driver", owner: "driver",
		next: ["accept", "reject"], blockedBy: [],
		outcomes: [{ id: "api", state: "submitted", revision: 2, submission: "act-a", blockers: [] }],
		decisions: { count: 1, outcomes: 1, oldestAt: null },
	};
	const projected = BoardPage.parse({ cursor: 2, more: false, tasks: [{
		...row, requests: ["private"], decisions: { ...row.decisions, items: ["draft"] },
		outcomes: [{ ...row.outcomes[0], accept: {}, artifact: "private" }],
	}] });
	expect(projected.tasks).toEqual([row]);
});
