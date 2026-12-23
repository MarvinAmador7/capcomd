// A host whose PATH has agent CLIs a test must not find: fake `codex`, `hermes` (and `claude`) in one directory beside
// a `node`, the way Homebrew keeps node and codex together in /opt/homebrew/bin, put first on this process's PATH.
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

export interface LeakyPath { dir: string; restore: () => void }

/** Each fake tool prints `LEAKED <name>` and exits 0, so a test that runs one by mistake also shows it. */
export function leakyHostPath(tools = ["codex", "hermes", "claude"]): LeakyPath {
  const dir = mkdtempSync(join(tmpdir(), "capcomd-leakypath-"));
  for (const t of tools) {
    writeFileSync(join(dir, t), `#!/bin/sh\necho "LEAKED ${t} 9.9.9"\n`);
    chmodSync(join(dir, t), 0o755);
  }
  // node: the host's own if it has one, else bun (which runs as node under that name).
  symlinkSync(Bun.which("node") ?? process.execPath, join(dir, "node"));
  const saved = process.env.PATH;
  process.env.PATH = `${dir}:${saved ?? "/usr/bin:/bin"}`;
  return {
    dir,
    restore: () => {
      if (saved === undefined) delete process.env.PATH; else process.env.PATH = saved;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
