// Writes fixtures/catalog.json, fixtures/golden/bots.json, fixtures/catalog-v2.json, and fixtures/golden/avatars-v2.json.
// --check fails when any fixture is stale (refresh: bun packages/bot-avatar/scripts/golden.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalogJson, catalogV2Json, goldenJson, goldenV2Json } from "../test/golden-lib";

const dir = join(import.meta.dir, "..", "fixtures");
const out = [
	[join(dir, "catalog.json"), catalogJson()],
	[join(dir, "golden", "bots.json"), goldenJson()],
	[join(dir, "catalog-v2.json"), catalogV2Json()],
	[join(dir, "golden", "avatars-v2.json"), goldenV2Json()],
] as const;
if (process.argv.includes("--check")) {
	const stale = out.filter(([p, c]) => { try { return readFileSync(p, "utf8") !== c; } catch { return true; } }).map(([p]) => p);
	if (stale.length) { console.error(`stale golden files (run bun packages/bot-avatar/scripts/golden.ts):\n${stale.join("\n")}`); process.exit(1); }
	console.log(`golden files are up to date (${out.length})`);
} else for (const [p, c] of out) writeFileSync(p, c);
