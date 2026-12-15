// Verify on This Mac (the host sandbox, ADR-028), through a daemon: the checks run as its agents do, in a real git
// checkout of the branch merged with the target, with the user's own HOME and PATH, and nothing is left afterwards.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { world, newRun, type World } from "./harness";

let w: World;
// A tool only the user's PATH has, and where the check writes what it saw.
const bin = realpathSync(mkdtempSync(join(tmpdir(), "capcomd-scn-hostbin-")));
const seen = join(bin, "seen.txt");
const CHECK = `mytool && { git rev-parse --is-inside-work-tree; ls target.txt src/p.txt | wc -l; printf '%s\\n' "$HOME" "$PWD"; } > ${seen} && grep -qx good src/p.txt`;

beforeAll(async () => {
  writeFileSync(join(bin, "mytool"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "mytool"), 0o755);
  w = await world("host-checks", { CAPCOMD_SANDBOX: "host", CAPCOMD_HOST_ANY_OS: "1", CAPCOMD_HOST_PATH: `${bin}:/usr/bin:/bin`, CAPCOMD_TEST_COMMAND: CHECK, CAPCOMD_CHECKS_REUSE: "0" });
}, 120_000);
afterAll(async () => { await w?.stop(); rmSync(bin, { recursive: true, force: true }); });

/** A branch pushed to the project's remote, cut from the target before the target moved (so the checks' tree is a merge). */
async function pushed(branch: string, content: string) {
  const g = w.repo.seed;
  await g.ok(["checkout", "-q", "-B", branch, "main"]);
  mkdirSync(join(g.cwd, "src"), { recursive: true });
  writeFileSync(join(g.cwd, "src", "p.txt"), `${content}\n`);
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", `${branch}: p.txt`]);
  await g.ok(["push", "-q", "origin", branch]);
  await g.ok(["checkout", "-q", "main"]);
  return branch;
}

test("a verify on This Mac runs the checks in a real checkout of the merged branch, as the user, and removes it", async () => {
  const run = await newRun(w);
  const good = await pushed("feature-good", "good");
  const bad = await pushed("feature-bad", "bad");
  // The target moves after the branches were cut.
  writeFileSync(join(w.repo.seed.cwd, "target.txt"), "moved\n");
  await w.repo.seed.ok(["add", "."]);
  await w.repo.seed.ok(["commit", "-q", "-m", "the target moved"]);
  await w.repo.seed.ok(["push", "-q", "origin", "main:trunk"]);

  const v = (await w.cj(["verify", run, "--ref", good, "--key", "v-good"])).j;
  if (v.state !== "passed") console.log(JSON.stringify(v).slice(-3000));
  expect(v).toMatchObject({ state: "passed" });
  const [inside, sides, home, cwd] = (await Bun.file(seen).text()).trim().split("\n").map((l) => l.trim());
  expect(inside).toBe("true");
  expect(Number(sides)).toBe(2);              // the branch's file and the moved target's: the merged tree
  expect(home).toBe(process.env.HOME!);       // the user's, not the agent home under the work folder
  expect(cwd).toMatch(/\/checks-[0-9a-f]{32}\/repo$/);
  // The checkout is gone, pass or fail.
  const work = join(cwd!, "..", "..");
  const left = () => (existsSync(work) ? readdirSync(work).filter((n) => n.startsWith("checks-")) : []);
  expect(left()).toEqual([]);
  const vb = (await w.cj(["verify", run, "--ref", bad, "--key", "v-bad"])).j;
  expect(vb).toMatchObject({ state: "failed" });
  expect(vb.result?.checks?.kind).toBeUndefined(); // the check ran and failed: not an environment failure
  expect(left()).toEqual([]);
}, 180_000);
