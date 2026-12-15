// The service definitions restart `capcomd serve` when it exits non-zero. Without a pause between starts that is a
// restart loop when serve exits at once (after a sleep: the previous engine still held its ports). Only the generated
// text is checked: no launchd job or systemd unit is installed or loaded.
import { expect, test } from "bun:test";
import { serviceFile, type ServiceSpec } from "../../src/cli/commands/service";

const spec = (platform: NodeJS.Platform, atLogin?: boolean): ServiceSpec => ({ platform, argv: ["/home/me/.capcomd/bin/capcomd", "serve", "--port", "6420"], port: 6420, home: "/home/me", logFile: "/home/me/.capcomd/engine.log", path: "/usr/bin:/bin", atLogin });

test("macOS: launchd waits at least 30 s between two starts of a serve it keeps alive", () => {
  const body = serviceFile(spec("darwin")).body;
  expect(body).toContain("<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>");
  const m = /<key>ThrottleInterval<\/key>\s*<integer>(\d+)<\/integer>/.exec(body);
  expect(m).not.toBeNull();
  expect(Number(m![1])).toBe(30);
  // Still one well-formed plist: every key once, inside the top-level dict.
  expect(body.match(/<key>ThrottleInterval<\/key>/g)).toHaveLength(1);
  expect(body.indexOf("ThrottleInterval")).toBeLessThan(body.lastIndexOf("</dict>"));
  if (process.platform === "darwin") {
    const lint = Bun.spawnSync(["plutil", "-lint", "-"], { stdin: Buffer.from(body) });
    expect(lint.stdout.toString()).toContain("OK");
  }
});

test("macOS, not at login: nothing restarts it, so no throttle either", () => {
  const body = serviceFile(spec("darwin", false)).body;
  expect(body).not.toContain("KeepAlive");
  expect(body).not.toContain("ThrottleInterval");
});

test("Linux: systemd pauses between restarts too", () => {
  const body = serviceFile(spec("linux")).body;
  expect(body).toContain("Restart=on-failure");
  expect(Number(/^RestartSec=(\d+)$/m.exec(body)?.[1])).toBeGreaterThanOrEqual(3);
});

test("a refused bootstrap reloads the previous launch agent from its original bytes", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import("fs");
  const { dirname, join } = await import("path");
  const { replaceLaunchAgent } = await import("../../src/cli/commands/service");
  const home = mkdtempSync(join((await import("os")).tmpdir(), "service-fixture-"));
  const current = { ...spec("darwin"), home, logFile: join(home, "logs", "engine.log") };
  const path = serviceFile(current).path;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "previous");
    const calls: string[] = [];
    const run = (_cmd: string, args: string[]) => {
      calls.push(args[0]!);
      const denied = args[0] === "bootstrap" && readFileSync(path, "utf8") !== "previous";
      return { code: denied ? 1 : 0, out: denied ? "refused" : "" };
    };
    await expect(replaceLaunchAgent(current, run)).rejects.toThrow("refused");
    expect(readFileSync(path, "utf8")).toBe("previous");
    expect(calls).toEqual(["print", "bootout", "bootstrap", "bootstrap", "kickstart"]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
