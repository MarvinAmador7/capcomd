import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockKey, withTargetLock } from "../../src/merge/lock";

test("processes racing to recover a torn lease never enter the same target together", async () => {
  const dir = mkdtempSync(join(tmpdir(), "capcomd-lock-"));
  const jobs: ReturnType<typeof Bun.spawn>[] = [];
  try {
    writeFileSync(join(dir, lockKey("repo", "main") + ".lock"), '{"pid":');
    const code = `
      import { withTargetLock } from "./src/merge/lock";
      import { appendFileSync } from "node:fs";
      const dir = process.env.TEST_DIR;
      await withTargetLock(dir, "repo", "main", async () => {
        appendFileSync(dir + "/events", "+");
        await Bun.sleep(50);
        appendFileSync(dir + "/events", "-");
      });
    `;
    for (let i = 0; i < 8; i++) jobs.push(Bun.spawn([process.execPath, "-e", code], {
      cwd: join(import.meta.dir, "../.."), env: { ...process.env, TEST_DIR: dir }, stderr: "inherit",
    }));
    expect(await Promise.all(jobs.map(j => j.exited))).toEqual(Array(8).fill(0));
    expect(readFileSync(join(dir, "events"), "utf8")).toBe("+-".repeat(8));
    await expect(withTargetLock(dir, "repo", "main", async () => { throw new Error("failed"); })).rejects.toThrow("failed");
    expect(await withTargetLock(dir, "repo", "main", async () => true)).toBe(true);
  } finally {
    for (const job of jobs) if (job.exitCode == null) job.kill();
    await Promise.allSettled(jobs.map(job => job.exited));
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
