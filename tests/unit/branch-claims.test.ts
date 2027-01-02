// Two runs that start together never get the same goal branch (src/merge/branch-claims.ts), whatever the list of the
// remote's branches says: it can be minutes old, and a run's branch reaches the remote only after it started.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { claimBranch, claimedBranches } from "../../src/merge/branch-claims";
import { resolveGoalBranch } from "../../src/merge/goal";

const remote = "https://github.com/acme/orchard.git";
const listing = { defaultBranch: "main", branches: ["main"], source: "git", note: null };
const home = mkdtempSync(join(tmpdir(), "capcomd-claims-"));
const before = process.env.CAPCOMD_HOME;
beforeAll(() => { process.env.CAPCOMD_HOME = home; });
afterAll(() => {
	if (before === undefined) delete process.env.CAPCOMD_HOME; else process.env.CAPCOMD_HOME = before;
	rmSync(home, { recursive: true, force: true });
});
const start = async (goal: string, runId: string, at = remote) => (await resolveGoalBranch({ goal, remote: at, cwd: home, listing, runId })).goalBranch;

describe("goal branch claims", () => {
	test("runs with the same goal and the same old list get a name each", async () => {
		const names = await Promise.all(Array.from({ length: 8 }, (_, i) => start("Look at both files", `run-${i}`)));
		expect(new Set(names).size).toBe(8);
		expect(names).toContain("feat/look-both-files");
		expect(names).toContain("feat/look-both-files-8");
	});
	test("a run asking again keeps its name, and another repository isn't affected", async () => {
		const name = await start("Write the fig card", "run-a");
		expect(await start("Write the fig card", "run-a")).toBe(name);
		expect(await start("Write the fig card", "run-b", "https://github.com/acme/other.git")).toBe(name);
	});
	test("a name the user gave is theirs: it isn't renamed", async () => {
		await start("Ship pears", "run-c");
		const r = await resolveGoalBranch({ goal: "x", goalBranch: "feat/ship-pears", remote, cwd: home, listing, runId: "run-d" });
		expect(r.goalBranch).toBe("feat/ship-pears");
	});
	test("an old claim is dropped", () => {
		const at = "https://github.com/acme/old.git";
		expect(claimBranch(at, "feat/a", "run-1")).toBe(true);
		expect(claimBranch(at, "FEAT/a", "run-2")).toBe(false);
		expect(claimedBranches(at, "run-2")).toEqual(["feat/a"]);
		expect(claimedBranches(at, "run-2", Date.now() + 2 * 60 * 60_000)).toEqual([]);
		expect(claimBranch(at, "feat/a", "run-2")).toBe(true);
	});
	test("separate processes never share a name", async () => {
		const code = `const { resolveGoalBranch } = await import(${JSON.stringify(resolve("src/merge/goal.ts"))});
			const r = await resolveGoalBranch({ goal: "Say hi", remote: ${JSON.stringify(remote)}, cwd: ${JSON.stringify(home)}, listing: ${JSON.stringify(listing)}, runId: process.env.RUN });
			console.log(r.goalBranch);`;
		const names = await Promise.all(Array.from({ length: 6 }, async (_, i) => {
			const p = Bun.spawn([process.execPath, "-e", code], { env: { ...process.env, CAPCOMD_HOME: home, RUN: `proc-${i}` }, stdout: "pipe" });
			return (await new Response(p.stdout).text()).trim();
		}));
		expect(new Set(names).size).toBe(6);
		expect(names.every((n) => /^feat\/say-hi/.test(n))).toBe(true);
	});
});
