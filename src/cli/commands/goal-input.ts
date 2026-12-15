import { closeSync, fsyncSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { RelayError } from "../../core/errors";

/** Publish the complete input before handing a detached child its path. Never overwrite a previous
 * launch's input, even if two drivers race to start the same run. */
export function pinGoal(dir: string, runId: string, goal: string) {
  const path = join(dir, runId + ".goal");
  const tmp = join(dir, randomUUID() + ".tmp");
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeFileSync(fd, goal);
    fsyncSync(fd);
    try { linkSync(tmp, path); }
    catch (e: any) {
      if (e.code !== "EEXIST") throw e;
      if (readFileSync(path, "utf8") !== goal)
        throw new RelayError("conflict", "This run already has a different goal.", "Use a new run ID or resend the original goal.");
    }
    return path;
  } finally {
    closeSync(fd);
    unlinkSync(tmp);
  }
}
