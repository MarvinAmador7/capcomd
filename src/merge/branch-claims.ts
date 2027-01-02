// Goal branch names that runs of this machine picked a moment ago. A run's branch reaches the remote a little after the
// run starts, and the list of the remote's branches may be minutes old, so neither says that the name is taken. A claim
// does, at once and for every process: a file made only if it isn't there.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../utils/home";
import { normalizeRemote } from "./config";

/** Longer than a remembered list is used (goal.ts LISTED_MS) and than a run takes to cut its branch. */
const CLAIM_MS = 60 * 60_000;
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
const dirOf = (remote: string) => join(stateDir(), "goal-branches", hash(normalizeRemote(remote)));

/** The names claimed for a repository, but not `runId`'s own. Old claims are dropped. */
export function claimedBranches(remote: string, runId: string, now = Date.now()): string[] {
  const dir = dirOf(remote), out: string[] = [];
  let files: string[];
  try { files = readdirSync(dir); } catch { return out; }
  for (const f of files) {
    const path = join(dir, f);
    try {
      if (now - statSync(path).mtimeMs > CLAIM_MS) { unlinkSync(path); continue; }
      const c = JSON.parse(readFileSync(path, "utf8")) as { branch?: unknown; runId?: unknown };
      if (typeof c.branch === "string" && c.runId !== runId) out.push(c.branch);
    } catch { /* being written, or dropped by another process: claiming it still tells */ }
  }
  return out;
}

/** Claim a name for a run. False: another run has it. */
export function claimBranch(remote: string, branch: string, runId: string): boolean {
  const dir = dirOf(remote), path = join(dir, hash(branch.toLowerCase()));
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, JSON.stringify({ branch, runId }), { flag: "wx", mode: 0o600 });
    return true;
  } catch (e) {
    // Where claims can't be written, names are picked as without them: cutting the branch still checks the remote.
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") return true;
    try { return (JSON.parse(readFileSync(path, "utf8")) as { runId?: unknown }).runId === runId; } catch { return false; }
  }
}
