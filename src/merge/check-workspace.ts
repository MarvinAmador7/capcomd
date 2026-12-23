import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";

export type CheckAttempt = { workspaceId: string; subject: string; runId?: string; taskId?: string };

/** Only the allocator can retire this checkout. A replaced folder leaves the manifest for inspection.
 * The checkout has its own Git directory, so teardown never runs Git against project-controlled settings. */
export function allocateCheck(root: string, attempt: CheckAttempt) {
  mkdirSync(root, { recursive: true });
  if (!/^[a-f0-9]{32}$/.test(attempt.workspaceId)) throw new Error("Invalid check workspace ID");
  const dir = join(realpathSync(root), "checks-" + attempt.workspaceId);
  mkdirSync(dir, { mode: 0o700 });
  const owned = lstatSync(dir);
  const manifest = join(dir, "attempt.json");
  const receipt = JSON.stringify(attempt);
  writeFileSync(manifest, receipt, { flag: "wx", mode: 0o600 });
  const repo = join(dir, "repo");
  const archive = join(dir, "source.tar");
  const tmp = join(dir, "tmp");
  mkdirSync(tmp, { mode: 0o700 });
  const scratch = lstatSync(tmp);
  mkdirSync(repo, { mode: 0o700 });
  const checkout = lstatSync(repo);
  let retiring = false;
  function owns() {
    const s = lstatSync(dir, { throwIfNoEntry: false });
    return s?.ino === owned.ino && s?.dev === owned.dev && realpathSync(dir) === dir &&
      lstatSync(manifest).isFile() && readFileSync(manifest, "utf8") === receipt;
  }
  return {
    repo, archive, tmp,
    retire() {
      if (retiring || !owns()) return;
      retiring = true;
      const tree = lstatSync(repo, { throwIfNoEntry: false });
      if (tree) {
        if (!tree.isDirectory() || tree.dev !== checkout.dev || tree.ino !== checkout.ino) return;
        rmSync(repo, { recursive: true });
      }
      if (!owns()) return;
      if (lstatSync(archive, { throwIfNoEntry: false })) unlinkSync(archive);
      const current = lstatSync(tmp, { throwIfNoEntry: false });
      if (current) {
        if (!current.isDirectory() || current.dev !== scratch.dev || current.ino !== scratch.ino) return;
        rmSync(tmp, { recursive: true });
      }
      unlinkSync(manifest);
      rmdirSync(dir);
    },
  };
}
