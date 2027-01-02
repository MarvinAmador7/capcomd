// What src/engine/engine-wrapper.sh hands the engine: the settings a start on an old, busy database needs, and the same
// ones in the launch record serve restarts it from.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WRAPPER = new URL("../../src/engine/engine-wrapper.sh", import.meta.url).pathname;
let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "capcomd-wrapper-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function launch(extra: Record<string, string> = {}): { given: string; recorded: string[] } {
  const engine = join(dir, "engine.sh");
  writeFileSync(engine, "#!/bin/sh\nprintf '%s' \"$RIVET__STORAGE__COMMAND_TIMEOUT_MS\"\n");
  chmodSync(engine, 0o755);
  const r = Bun.spawnSync(["/bin/sh", WRAPPER, "--config", "x"], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", CAPCOMD_ENGINE_DATA: join(dir, "data"), CAPCOMD_REAL_ENGINE: engine, ...extra },
  });
  expect(r.exitCode).toBe(0);
  return { given: r.stdout.toString(), recorded: readFileSync(join(dir, "data", "engine-launch.env"), "utf8").split("\0") };
}

test("a storage command gets a minute, not the engine's five seconds, and a restart in place keeps it", () => {
  const { given, recorded } = launch();
  expect(given).toBe("60000");
  expect(recorded).toContain("RIVET__STORAGE__COMMAND_TIMEOUT_MS=60000");
});

test("CAPCOMD_ENGINE_COMMAND_TIMEOUT_MS overrides it", () => {
  expect(launch({ CAPCOMD_ENGINE_COMMAND_TIMEOUT_MS: "9000" }).given).toBe("9000");
});
