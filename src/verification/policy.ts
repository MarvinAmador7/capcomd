// The run's verification policy: `.capcomd/verify.json` read from the
// run's base commit, pinned for the run in kv `_policy` (reserved: an agent can't write it), and what it allows.
import { createHash } from "crypto";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { join } from "path";
import type { Git } from "../merge/git";
import type { MergeConfig } from "../merge/config";
import { DEFAULT_POLICY, Policy } from "./policy-types";

export const POLICY_FILE = ".capcomd/verify.json";
export const POLICY_KV = "_policy";

/** A policy file that doesn't parse: `pointer` (RFC 6901, "" for the whole file) names its first problem. */
export class PolicyError extends Error {
	constructor(readonly pointer: string, readonly problem: string) {
		super(`${POLICY_FILE}: ${pointer || "(the file)"}: ${problem}`);
		this.name = "PolicyError";
	}
}

/** What a run keeps in kv `_policy`. */
export interface PinnedPolicy {
	policy: Policy;
	/** The policy file's blob hash, or "default" (`VerificationDecision.policy`). */
	source: string;
	/** The commit the file was read from; null when none was read. */
	base: { branch: string; sha: string } | null;
	/** Why the default was pinned without reading the base (no repository, a remote that didn't answer). */
	note?: string;
}

const pointerOf = (path: ReadonlyArray<PropertyKey>) => path.map((k) => `/${String(k).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/** `text` as a policy. Throws PolicyError at the first problem. */
function parsePolicy(text: string): Policy {
	let raw: unknown;
	try { raw = JSON.parse(text); } catch (e) { throw new PolicyError("", `not JSON (${(e as Error).message})`); }
	const r = Policy.safeParse(raw);
	if (r.success) return r.data;
	const first = r.error.issues[0]!;
	// An unknown key is reported at the object that holds it: point at the key.
	const path = first.code === "unrecognized_keys" && first.keys.length ? [...first.path, first.keys[0]!] : first.path;
	throw new PolicyError(pointerOf(path), first.code === "unrecognized_keys" ? "unknown key" : first.message);
}

/** The blob of the policy file in commit `sha` (null: the commit has none). Reads trees only. Throws when git fails. */
async function policyBlob(git: Git, sha: string): Promise<string | null> {
	const out = await git.ok(["ls-tree", sha, "--", POLICY_FILE]);
	return /^\d+ blob ([0-9a-f]{40,64})\t/.exec(out)?.[1] ?? null;
}

/**
 * The policy of commit `baseSha`, in a repository that has it: its `.capcomd/verify.json`, or the built-in
 * DEFAULT_POLICY (that object) without one. An invalid file throws PolicyError; a commit git can't read, GitError.
 */
export async function loadPolicy(git: Git, baseSha: string): Promise<Policy> {
	const blob = await policyBlob(git, baseSha);
	return blob ? parsePolicy(await git.ok(["cat-file", "blob", blob])) : DEFAULT_POLICY;
}

/**
 * What a run on `branch` (absent: the repository's default target) of `cfg`'s remote pins. It asks the remote where the
 * branch is (`ls-remote`), fetches that one commit with its trees and, where the remote can leave them out, no file
 * contents, and fetches the policy file's contents only when the commit has the file; all in scratch repositories that
 * are removed again. No repository, a branch the remote doesn't have and a remote that doesn't answer (each call within
 * `timeoutMs`) give the default policy and a `note` that says why: a run starts without its remote. An invalid file
 * throws PolicyError.
 */
export async function basePolicy(cfg: MergeConfig | null, branch: string | undefined, o: { timeoutMs?: number } = {}): Promise<PinnedPolicy> {
	const unread = (note: string): PinnedPolicy => ({ policy: DEFAULT_POLICY, source: "default", base: null, note: `${note}: the built-in default policy` });
	if (!cfg) return unread("no repository (CAPCOMD_REPO)");
	const name = branch ?? cfg.target;
	const timeoutMs = o.timeoutMs ?? 20_000;
	const last = (e: unknown) => String((e as Error)?.message ?? e).trim().split("\n").pop()!.slice(-200);
	let dir: string | null = null;
	try {
		const { remoteBranchSha } = await import("../merge/repo");
		const sha = await remoteBranchSha(cfg, name, timeoutMs);
		if (!sha) return unread(`branch ${name} isn't on ${cfg.remote}`);
		const H = await import("../merge/host-git");
		const parent = join(cfg.workdir, createHash("sha1").update(cfg.remote).digest("hex").slice(0, 12));
		mkdirSync(parent, { recursive: true });
		dir = mkdtempSync(join(parent, "_policy-"));
		// One scratch repository per fetch: a fetch that left file contents out marks its repository as partial.
		const fetched = async (sub: string, args: string[]) => {
			const git = await H.initHostRepo(join(dir!, sub));
			const r = await H.remoteGit(git, ["fetch", "-q", "--no-tags", ...args], cfg.remote, { timeoutMs });
			return { git, r };
		};
		const local = { env: { GIT_NO_LAZY_FETCH: "1" } };
		// git ends a fetch without file contents from a URL with an error after the objects arrived (the remote isn't a
		// named one), so what counts is whether the commit's trees can be read, not how the fetch exited.
		let { git, r } = await fetched("trees", ["--depth", "1", "--filter=blob:none", cfg.remote, sha]);
		let blob = await policyBlob(git, sha).catch(() => undefined);
		if (blob === undefined) {
			// A remote that won't give a commit by its id, or filter: the branch's tip, whole.
			({ git, r } = await fetched("tip", ["--depth", "1", cfg.remote, `refs/heads/${name}`]));
			blob = await policyBlob(git, sha).catch(() => undefined);
			if (blob === undefined) return unread(`couldn't read ${name} from ${cfg.remote} (${last(r.stderr || r.stdout) || "the branch moved"})`);
		}
		if (!blob) return { policy: DEFAULT_POLICY, source: "default", base: { branch: name, sha } };
		const has = async (g: Git) => (await g.run(["cat-file", "-e", blob!], local)).code === 0;
		if (!(await has(git))) ({ git } = await fetched("file", [cfg.remote, blob]));
		if (!(await has(git))) ({ git } = await fetched("tip-file", ["--depth", "1", cfg.remote, sha]));
		if (!(await has(git))) return unread(`couldn't read ${POLICY_FILE} of ${name} from ${cfg.remote}`);
		return { policy: parsePolicy(await git.ok(["cat-file", "blob", blob], local)), source: blob, base: { branch: name, sha } };
	} catch (e) {
		if (e instanceof PolicyError) throw e;
		return unread(`couldn't read ${cfg.remote} (${last(e)})`);
	} finally {
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
}

const isPin = (v: unknown): v is PinnedPolicy => !!v && typeof v === "object" && "policy" in v && typeof (v as PinnedPolicy).source === "string";

/** The pin of run `runId` as recorded (null: none). */
async function pinned(runId: string): Promise<PinnedPolicy | null> {
	const got = await (await import("../primitives/state")).kvGet(runId, POLICY_KV) as { value?: unknown; deleted?: boolean };
	return !got.deleted && isPin(got.value) ? got.value : null;
}

/**
 * Pin `policy` for run `runId` (kv `_policy`, written as the operator), once: a run that has a pin keeps it, and that
 * one is returned. `from` says where the policy came from (default: the built-in one).
 */
export async function pinPolicy(runId: string, policy: Policy, from: Omit<PinnedPolicy, "policy"> = { source: "default", base: null }): Promise<PinnedPolicy> {
	const prior = await pinned(runId);
	if (prior) return prior;
	const pin: PinnedPolicy = { policy, ...from };
	await (await import("../primitives/state")).kvWrite(runId, { k: POLICY_KV, value: pin, writer: "operator" });
	return pin;
}

/** The policy run `runId` was started with; the built-in default for a run that pinned none (one from before the pin). */
export async function runPolicy(runId: string): Promise<Policy> {
	await (await import("../primitives/run-setup")).runSetupDone(runId);
	const pin = await pinned(runId);
	return pin ? Policy.parse(pin.policy) : DEFAULT_POLICY;
}

/**
 * `run new`: pin the policy of the run's base branch (`baseBranch`; absent: the repository's default target), once: a
 * retry keeps the first pin and reads nothing. An invalid policy file refuses the run; a base that can't be read
 * doesn't (basePolicy).
 */
export async function pinRunPolicy(runId: string, baseBranch: string | undefined): Promise<void> {
	if (await pinned(runId)) return;
	const { loadMergeConfig } = await import("../merge/config");
	const cfg = (() => { try { return loadMergeConfig(); } catch { return null; } })();
	let pin: PinnedPolicy;
	try { pin = await basePolicy(cfg, baseBranch); } catch (e) {
		if (!(e instanceof PolicyError)) throw e;
		const { RelayError } = await import("../core/errors");
		throw new RelayError("config", `${e.message} (on ${baseBranch ?? cfg?.target ?? "the base"})`, `Fix ${POLICY_FILE} on the run's base branch, or remove it to use the built-in default policy, then start the run again.`, { code: "policy" });
	}
	const { policy, ...from } = pin;
	await pinPolicy(runId, policy, from);
}

/**
 * Whether `command` is an allowed narrowing of check `check` (policies.md §3): the policy's `narrow` pattern for that
 * check matches the whole command. No pattern for the check, or one that isn't a regular expression, allows nothing.
 */
export function narrowAllowed(policy: Policy, check: string, command: string): boolean {
	const pattern = policy.narrow && Object.hasOwn(policy.narrow, check) ? policy.narrow[check] : undefined;
	if (pattern === undefined) return false;
	try { return new RegExp(`^(?:${pattern})$`).test(command); } catch { return false; }
}
