// This Mac's stand-ins for GNU `setsid` and `timeout` (src/providers/fake.ts hostShimDir) must outlive a cleanup of the
// folder they are in: a daemon runs for days, and every agent launch runs `setsid nohup run.sh &`. Before, they were in
// a TMPDIR folder made once per process: with it deleted, `setsid` was "not found" in the background, the launch line
// still printed "started", and run.sh never ran (2026-12-14).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { hostShimDir } from "../../src/providers/fake";
import { HostProvider } from "../../src/providers/host";

const saved = { ...process.env };
let dir = "", provider: HostProvider, id = "", W = "";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "capcomd-host-shims-"));
  // Its own home and TMPDIR, and a PATH without any daemon's stand-ins (an agent running this has its daemon's).
  process.env.CAPCOMD_HOME = join(dir, "home");
  process.env.TMPDIR = join(dir, "tmp");
  mkdirSync(process.env.TMPDIR, { recursive: true });
  process.env.PATH = (process.env.PATH ?? "").split(":").filter((p) => !/capcomd-hostshims-|\/host\/shims$/.test(p)).join(":");
  provider = new HostProvider({ env: { ...process.env, CAPCOMD_HOST_ANY_OS: "1" } });
  id = (await provider.ensure({ idemKey: "host-shims-test", egressAllow: ["*"], ttlSeconds: 600, labels: {} } as any)).id;
  W = join(dir, "home", "host", "work", "agt-shims");
  mkdirSync(W, { recursive: true });
  writeFileSync(join(W, "run.sh"), `#!/bin/sh\necho $$ > ${W}/agent.pid\n`);
  chmodSync(join(W, "run.sh"), 0o755);
});

afterAll(async () => {
  await provider?.destroy(id).catch(() => {});
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** The runner's way of starting an agent in the background; whether run.sh ran (its pid file). */
async function launch(): Promise<boolean> {
  rmSync(join(W, "agent.pid"), { force: true });
  const r = await provider.exec(id, ["sh", "-c", `setsid nohup ${W}/run.sh > /dev/null 2>&1 < /dev/null & wait; echo started`]);
  expect(r.code).toBe(0);
  return existsSync(join(W, "agent.pid"));
}

test.skipIf(process.platform === "linux")("the stand-ins come back when their folder is deleted under a running process", async () => {
  expect(await launch()).toBe(true);
  const d = hostShimDir()!;
  expect(d.startsWith(join(dir, "home"))).toBe(true); // capcomd's own home, not TMPDIR
  chmodSync(join(d, "setsid"), 0o600);
  expect(await launch()).toBe(true);
  writeFileSync(join(d, "setsid"), "#!/bin/sh\nexit 1\n");
  expect(await launch()).toBe(true);
  rmSync(d, { recursive: true, force: true });
  expect(await launch()).toBe(true);
  expect(existsSync(join(d, "setsid")) && existsSync(join(d, "timeout"))).toBe(true);
});
