import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostname } from "node:os";
import { stateDir } from "../utils/home";
import { killpoint } from "../utils/killpoint";
import type { BunRecipe } from "./policy-types";
import { incomplete, observeFile, type Observation, type Runner } from "./bun-runner";
import { openStore } from "./store";

export type ManagedCheck = {
	runId: string; vfyId: string; check: string; commit: string; target: string; tree: string; recipe: BunRecipe;
};
export type CaseReport = {
	version: 1; fingerprint: string; status: "pass" | "hold" | "fail";
	files: (Observation & { resumed: boolean })[];
};

const hash = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const folder = (run: string, id: string) => join(stateDir(), "bun-progress", hash([run, id]));
export function retireProgress(run: string, id: string) {
	rmSync(folder(run, id), { recursive: true, force: true });
}

export function recipeCommand(recipe: BunRecipe) {
	return ["bun test --isolate", ...recipe.files.map(f => "./" + f.path)].join(" ");
}

/** Dispatch already serializes (run, verification). Never carry progress over to another
 * verification, another check, another tree, or a changed runner/fixture revision.
 * A durable intent with no answer is uncertain. Replaying it could erase an assertion.
 */
export async function runManaged(check: ManagedCheck, runner: Runner, limit: number) {
	const { runId, vfyId, recipe } = check;
	const dir = folder(runId, vfyId);
	const store = openStore(stateDir());
	const fingerprint = hash(["bun-cases-v1", check, hostname(), process.platform, process.arch,
		Bun.version, Bun.revision, runner.bun, runner.env, limit]);
	const files: CaseReport["files"] = [];
	let log = "";
	const began = performance.now();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	for (const [index, file] of recipe.files.entries()) {
		const record = join(dir, String(index));
		const save = (result: Observation | null) => {
			const payload = JSON.stringify({ fingerprint, index, result });
			const tmp = join(dir, randomUUID());
			writeFileSync(tmp, JSON.stringify({ payload, seal: store.checkpointSeal(payload) }), { flag: "wx", mode: 0o600 });
			renameSync(tmp, record);
		};
		if (existsSync(record)) {
			try {
				const { payload, seal } = JSON.parse(readFileSync(record, "utf8"));
				const prior = JSON.parse(payload);
				if (store.checkpointSeal(payload) !== seal || prior.fingerprint !== fingerprint || prior.index !== index)
					throw new Error("invalid checkpoint");
				files.push({ ...(prior.result ?? incomplete(file, "interrupted")), resumed: true });
			} catch {
				files.push({ ...incomplete(file, "checkpoint_mismatch"), resumed: false });
			}
			continue;
		}
		const left = limit ? Math.ceil(limit - (performance.now() - began)) : 0;
		if (limit && left <= 0) {
			files.push({ ...incomplete(file, "timeout"), resumed: false });
			continue;
		}
		save(null);
		const observed = await observeFile(file, runner, left);
		save(observed.result);
		files.push({ ...observed.result, resumed: false });
		log = (log + observed.log).slice(-1_048_576);
		killpoint("verify.file_recorded");
	}
	const status = files.some(f => f.status === "fail") ? "fail" :
		files.length && files.every(f => f.status === "pass") ? "pass" : "hold";
	const report: CaseReport = { version: 1, fingerprint, status, files };
	return { report, log };
}
