import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, testPort } from "../../../tests/helpers/test-engine";
import { capcomd } from "../../../tests/helpers/engine";

// The live arm grades data, never executable model output. Each candidate has
// its own branch, contract, named check and receipt on a private daemon.
export async function liveVerifier() {
  const port = await testPort();
  const root = mkdtempSync(join(tmpdir(), "wf-"));
  const repo = join(root, "origin.git");
  const env = {
    HOME: root, CAPCOMD_NO_CONFIG: "1", CAPCOMD_HOME: join(root, "home"),
    CAPCOMD_HARNESS_SOCKET: join(root, "h.sock"), CAPCOMD_ENDPOINT: "http://127.0.0.1:" + port,
    CAPCOMD_REPO: repo, CAPCOMD_MERGE_MODE: "direct", CAPCOMD_MERGE_TARGET: "trunk",
    CAPCOMD_WORKDIR: join(root, "work"), CAPCOMD_CHECKS_REUSE: "0", CAPCOMD_SANDBOX: "host",
    CAPCOMD_HOST_PATH: process.env.PATH!, CAPCOMD_NO_ENGINE_AUTOSTART: "1",
    CAPCOMD_COMMIT_NAME: "marvinamador7", CAPCOMD_COMMIT_EMAIL: "marvin.ac.cr@gmail.com",
  };
  const engine = new Engine("workforce", { port, dataDir: join(root, "engine"), env });
  const seed = join(root, "seed");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=" + env.CAPCOMD_COMMIT_NAME,
    "-c", "user.email=" + env.CAPCOMD_COMMIT_EMAIL, ...args], { cwd: seed, encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  async function close() {
    try { await engine.stop(); } finally { rmSync(root, { recursive: true, force: true }); }
  }
  try {
    mkdirSync(seed);
    git("init", "-q", "--bare", "-b", "trunk", repo);
    git("init", "-q", "-b", "trunk");
    git("commit", "--allow-empty", "-qm", "fixture: seed workforce check");
    git("remote", "add", "origin", repo);
    git("push", "-q", "origin", "trunk");
    await engine.start(null);
  } catch (error) { await close(); throw error; }
  async function cli(...args: string[]) {
    const r = await capcomd([...args, "--json"], env);
    if (args[0] === "verify" && r.code === 1) {
      const result = JSON.parse(r.stdout);
      if (result.state === "failed" && result.check === "exact" && result.result?.pass === false) return result;
    }
    assert.equal(r.code, 0, (r.stderr + r.stdout).slice(-500));
    return JSON.parse(r.stdout);
  }
  let i = 0;
  async function verify(artifact: string, expected: string) {
    const ref = "candidate-" + (++i);
    const target = "trunk", check = "exact", task = "wrk-evidence";
    git("checkout", "-qb", ref, target);
    writeFileSync(join(seed, "answer.txt"), artifact);
    git("add", "answer.txt");
    git("commit", "-qm", "fixture: submit answer");
    git("push", "-q", "origin", ref);
    const commit = git("rev-parse", "HEAD");
    assert.match(expected, /^[a-zA-Z0-9/-]+$/);
    const { runId } = await cli("run", "new", "--sandbox", "host", "--key", ref,
      "--checks-set", "exact=printf %s '" + expected + "' | cmp - answer.txt");
    const data = (x: object) => ["--data", JSON.stringify(x)];
    const op = (verb: string, value: object) => cli("task", verb, runId, task, ...data(value));
    await cli("task", "plan", runId, ...data({ version: 2, tasks: [{ task, title: "Check answer", workers: ["driver"],
      outcomes: [{ id: "answer", expect: "Exact answer", verify: { ref, target, check } }] }] }));
    const { epoch } = await op("claim", {});
    await op("submit", { outcome: "answer", revision: 1, epoch, artifact: "answer.txt", commit });
    const proof = await cli("verify", runId, "--ref", ref, "--target", target, "--check", check, "--key", ref);
    if (proof.state === "failed") return false;
    assert.equal(proof.state, "passed");
    const ready = await op("recover", { outcome: "answer", vfy: proof.id });
    assert.equal(ready.commit, commit);
    assert.equal(ready.accept.data.vfy, proof.id);
    assert.equal((await op("accept", ready.accept.data)).status, "done");
    return true;
  }
  return { verify, close };
}
