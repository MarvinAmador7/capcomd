// The @orpc packages peer-depend on each other at one exact version. A range on any direct @orpc dependency lets a
// consumer's npm resolve a newer one than the rest, and `npm install --strict-peer-deps capcomd` then fails ERESOLVE.
// So they share one exact version, the one bun.lock resolves (the set our tests run against).
import { expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");

test("the direct @orpc dependencies share one exact version, the one bun.lock resolves", async () => {
	const manifest = (await Bun.file(join(root, "package.json")).json()) as { dependencies?: Record<string, string> };
	const lock = Bun.JSONC.parse(await Bun.file(join(root, "bun.lock")).text()) as { packages: Record<string, [string]> };
	const orpc = Object.entries(manifest.dependencies ?? {}).filter(([name]) => name.startsWith("@orpc/"));
	expect(orpc.length).toBeGreaterThan(0);
	const version = orpc[0]![1];
	for (const [name, spec] of orpc) {
		const why = `${name} must be pinned to the exact version all @orpc packages share, or strict peer installs of capcomd fail`;
		expect(spec, `${why}: "${spec}" is not an exact version`).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
		expect(spec, `${why}: "${spec}" differs from ${orpc[0]![0]} "${version}"`).toBe(version);
		expect(lock.packages[name]?.[0], `${why}: bun.lock resolves another version`).toBe(`${name}@${spec}`);
	}
});
