// A run's setup that its planner doesn't wait for. On This Mac the project is already here, so the planner starts from
// the checkout's own copy of the base while the remote work (the base's policy, the goal branch) goes on beside it.
// Whatever needs that work (a helper's spawn, a fetch, a check) waits for it here (`runSetupDone`).
import { existingActor } from "../core/relay";
import { RelayError } from "../core/errors";

/** Written as the operator by the process that starts the run. No entry: the run was set up before its first agent. */
export const SETUP_KV = "_setup";
/** `checkout` and `sha`: the project's checkout and its copy of the base, which the planner starts from. */
export interface RunSetup { state: "pending" | "ready" | "failed"; branch: string; base: string; checkout: string; sha: string; error?: string }

const POLL_MS = 150;
/** Its git calls are each bounded; past this the process doing it is gone. */
const WAIT_MS = 180_000;

export async function runSetup(runId: string): Promise<RunSetup | null> {
  const v = ((await (await existingActor("scope", [runId]))?.kvGet({ k: SETUP_KV })) as { value?: unknown } | null | undefined)?.value as RunSetup | undefined;
  return v && typeof v === "object" && typeof v.state === "string" ? v : null;
}

/** Wait until the run's goal branch and policy are in place; throws when they couldn't be. */
export async function runSetupDone(runId: string, waitMs = WAIT_MS): Promise<void> {
  const until = Date.now() + waitMs;
  for (;;) {
    const s = await runSetup(runId);
    if (!s || s.state === "ready") return;
    if (s.state === "failed") throw new RelayError("conflict", `the run couldn't be set up: ${s.error ?? "unknown error"}`, "Start the run again once that is fixed.", { code: "setup" });
    if (Date.now() >= until) throw new RelayError("conflict", `the run's goal branch ${s.branch} isn't ready yet`, "Try again in a moment.", { retryable: true, code: "setup" });
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/**
 * The project's checkout at `cwd` and its commit of `origin/<base>`, when a planner can start from it: the run is on
 * This Mac and the checkout is of the run's repository. Null: set the run up first, as everywhere else.
 */
export async function localStart(cwd: string, base: string, remote: string): Promise<{ checkout: string; sha: string } | null> {
  try {
    if ((await import("../providers/registry")).sandboxName(process.env) !== "host") return null;
    const checkout = await (await import("../worktrees/service")).mainCheckout(cwd);
    const git = (await import("../merge/host-git")).hostGit(checkout);
    const url = (await git.run(["remote", "get-url", "origin"])).stdout.trim();
    if (!(await import("../agents/workspace")).sameRepo(url, remote)) return null;
    const r = await git.run(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}^{commit}`]);
    const sha = r.stdout.trim();
    return r.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? { checkout, sha } : null;
  } catch { return null; }
}
