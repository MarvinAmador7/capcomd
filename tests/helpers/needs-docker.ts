// The one place a test learns whether this machine has a Docker daemon: `docker info`, run once per test file and cached.
// A test that really calls docker is declared with `testNeedsDocker` / `describeNeedsDocker`: it skips ONLY when `docker info`
// fails (a clean VM), with "needs Docker" in its name, so bun's `(skip)` line says why; with a daemon (CI) it runs as always.
// `enabled: false` is a gate of the test's own (e.g. CAPCOMD_TEST_DOCKER): it skips quietly, as it did before.
import { describe, test } from "bun:test";
import { dockerBin } from "../../src/providers/docker";

let cached: boolean | undefined;
export function dockerAvailable(): boolean {
  cached ??= (() => {
    try { return Bun.spawnSync([dockerBin(), "info"], { timeout: 15_000, stdout: "ignore", stderr: "ignore" }).exitCode === 0; } catch { return false; }
  })();
  return cached;
}

type Opts = { enabled?: boolean };
const label = (name: string, o?: Opts) => (o?.enabled === false || dockerAvailable() ? name : `${name} (needs Docker)`);
const skip = (o?: Opts) => o?.enabled === false || !dockerAvailable();

export const testNeedsDocker = (name: string, fn: () => unknown | Promise<unknown>, timeout?: number, o?: Opts) =>
  test.skipIf(skip(o))(label(name, o), fn as () => void, timeout);
export const describeNeedsDocker = (name: string, fn: () => void, o?: Opts) => describe.skipIf(skip(o))(label(name, o), fn);
