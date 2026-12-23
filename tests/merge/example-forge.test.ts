// The GitHub forge example (packages/plugin/examples/forge-github) lands a pull request the way ADR-013 says a landing
// is recorded: the squash or merge commit carries the request's trailers, its `Capcomd-Head:` included. Driven against
// the local fake GitHub (tests/merge/fake-github.ts) over the fixture's bare repo; nothing reaches github.com.
import { afterEach, expect, test } from "bun:test";
import { rmSync } from "fs";
import { bareRepo, withoutEngine } from "./gitfixture";
import { fakeGitHub } from "./fake-github";
import { Git } from "../../src/merge/git";
import { plugin } from "../../packages/plugin/examples/forge-github/index";
import type { Forge, SeamCall } from "../../packages/plugin/src/seams";

const roots: string[] = [];
const servers: Array<{ stop(): void }> = [];
withoutEngine();
afterEach(() => {
  while (servers.length) servers.pop()!.stop();
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

for (const strategy of ["squash", "merge"] as const) {
  test(`${strategy}: the example's merge commit records the landing's trailers (Capcomd-Head: the head it merged)`, async () => {
    const r = await bareRepo({ mode: "pr", strategy });
    roots.push(r.root);
    const gh = fakeGitHub(r.bare);
    servers.push(gh);
    let forge: Forge | null = null;
    // Only what the example's activate reads: its config, its secret and the forge seam.
    plugin.activate({ config: { get: () => ({ api: gh.url, pollMs: 20, timeoutMs: 10_000 }), secret: async () => "fake-token" }, seams: { forge: (f: Forge) => { forge = f; } } } as never);
    expect(forge).not.toBeNull();

    const g = r.seed, branch = "capcomd/ex/t", key = "ex/t";
    await g.ok(["checkout", "-q", "-B", "work", "origin/main"]);
    await Bun.write(`${g.cwd}/ex.txt`, "ex\n");
    await g.ok(["add", "ex.txt"]);
    await g.ok(["commit", "-q", "-m", `t: work\n\nCapcomd-Task: ${key}`]);
    await g.ok(["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
    const head = await g.ok(["rev-parse", "HEAD"]);

    const c: SeamCall = { signal: new AbortController().signal, deadline: new Date(Date.now() + 20_000).toISOString(), trace: { traceId: "t", spanId: "s" } };
    const out = await forge!.land({ runId: "run-ex", mrgId: "mrg-ex", repo: "o/r", targetSha: (await r.sha("main"))!, remote: "https://github.com/o/r.git", target: "main", branch, sha: head, branchSha: head, mode: "pr", strategy, subject: "t: work", body: "Opened by capcomd.", trailers: { "Capcomd-Task": key, "Capcomd-Head": head }, workdir: g.cwd }, c);
    expect(out).toMatchObject({ status: "merged", already: false, pr: 1 });
    const remote = new Git(r.bare);
    expect(await remote.ok(["log", "-1", "--format=%(trailers:key=Capcomd-Head,valueonly)", "main"])).toBe(head);
    expect(await remote.ok(["log", "-1", "--format=%(trailers:key=Capcomd-Task,valueonly)", "main"])).toBe(key);
  }, 60_000);
}
