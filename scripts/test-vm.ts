// `bun run test:vm`: the `test:fast` suite for a clean VM (no Docker, no ~/.capcomd), then the tests it skipped, listed.
// Nothing is filtered out: a test that needs Docker, a live account or another machine skips itself (a gate in the test),
// and the junit report (written beside the normal output) names each one, which is what this lists at the end.
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
const dir = mkdtempSync(join(tmpdir(), "capcomd-test-vm-"));
const report = join(dir, "junit.xml");
const fast = (await Bun.file(`${import.meta.dir}/../package.json`).json()).scripts["test:fast"] as string;
const proc = Bun.spawn(["sh", "-c", `${fast} --reporter=junit --reporter-outfile=${report}`], { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: process.env });
const pump = async (s: ReadableStream<Uint8Array>, out: NodeJS.WriteStream) => {
  let rest = "";
  for await (const chunk of s) { const t = rest + new TextDecoder().decode(chunk); const parts = t.split("\n"); rest = parts.pop()!; for (const l of parts) { out.write(l + "\n"); } }
  if (rest) { out.write(rest + "\n"); }
};
await Promise.all([pump(proc.stdout, process.stdout), pump(proc.stderr, process.stderr)]);
const code = await proc.exited;
const xml = (() => { try { return readFileSync(report, "utf8"); } catch { return ""; } })();
rmSync(dir, { recursive: true, force: true });
const unescape = (t: string) => t.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const skipped = [...xml.matchAll(/<testcase name="([^"]*)" classname="([^"]*)"[^>]*? file="([^"]*)"[^>]*>\s*<skipped/g)].map((m) => `${m[3]}: ${unescape(m[2]!)} > ${unescape(m[1]!)}`);
console.log(`\ntest:vm: ${skipped.length} skipped${skipped.length ? ":" : ""}`);
for (const l of skipped) console.log(`  ${l}`);
process.exit(code);
