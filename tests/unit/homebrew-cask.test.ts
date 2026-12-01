// The Homebrew cask the release workflow commits to the tap (scripts/homebrew-cask.ts): one zip per architecture, each
// carrying its capcomd, so no dependency on the CLI's formula and no `binary` link that would clash with it; the
// first-open steps while it isn't notarized.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CASK, cask, zipName } from "../../scripts/homebrew-cask";

const arm = "a".repeat(64), intel = "b".repeat(64);
const sha = { arm, intel };

describe("homebrew cask", () => {
	test("per-architecture zips of the release, Sonoma or later, the Open Anyway steps", () => {
		const c = cask("0.15.0", sha);
		expect(CASK).toBe("capcomd-app");
		expect(c).toContain('cask "capcomd-app" do');
		expect(c).toContain('arch arm: "arm64", intel: "x64"');
		expect(c).toContain('version "0.15.0"');
		expect(c).toContain(`sha256 arm:   "${arm}",\n         intel: "${intel}"`);
		expect(c).toContain('url "https://github.com/MarvinAmador7/capcomd/releases/download/v#{version}/capcomd-app-#{version}-#{arch}.zip"');
		expect(c).toContain("depends_on macos: :sonoma");
		expect(c).toContain('app "capcomd.app"');
		expect(c).toContain('uninstall quit: "dev.capcomd.app"');
		expect(c).toContain("System Settings > Privacy & Security");
		expect(c).toContain("Open Anyway");
		expect(c).not.toContain("~/.capcomd");   // zap never takes the CLI's state
		expect(zipName("0.15.0", "x64")).toBe("capcomd-app-0.15.0-x64.zip");
	});

	test("the app carries its capcomd: no formula dependency, no binary link to clash with the formula's", () => {
		const c = cask("0.15.0", sha);
		expect(c).not.toMatch(/depends_on\s+formula/);
		expect(c).not.toMatch(/^\s*binary\s/m);
		expect(c).not.toMatch(/conflicts_with/);
		expect(c).not.toContain("brew install MarvinAmador7/tap/capcomd");
		expect(c).toContain("Settings > General > Command Line Tool > Install");
	});

	test("a throwaway tap: file:// zips", () => {
		const c = cask("0.15.0", sha, { base: "file:///tmp/build" });
		expect(c).toContain('url "file:///tmp/build/capcomd-app-#{version}-#{arch}.zip"');
	});

	test("the script reads both .sha256 files build-app.sh wrote, and refuses a missing or empty one", async () => {
		const dir = mkdtempSync(join(tmpdir(), "capcomd-cask-"));
		try {
			writeFileSync(join(dir, "capcomd-app-0.15.0-arm64.zip.sha256"), `${arm}  capcomd-app-0.15.0-arm64.zip\n`);
			expect(Bun.spawnSync(["bun", "scripts/homebrew-cask.ts", "0.15.0", dir]).exitCode).not.toBe(0);   // no x64 yet
			writeFileSync(join(dir, "capcomd-app-0.15.0-x64.zip.sha256"), `${intel}  capcomd-app-0.15.0-x64.zip\n`);
			const ok = Bun.spawnSync(["bun", "scripts/homebrew-cask.ts", "v0.15.0", dir]);
			expect(ok.exitCode).toBe(0);
			expect(ok.stdout.toString()).toBe(cask("0.15.0", sha));
			writeFileSync(join(dir, "capcomd-app-0.15.0-x64.zip.sha256"), "\n");
			expect(Bun.spawnSync(["bun", "scripts/homebrew-cask.ts", "0.15.0", dir]).exitCode).not.toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.if(!!Bun.which("ruby"))("it's valid Ruby", () => {
		const dir = mkdtempSync(join(tmpdir(), "capcomd-cask-"));
		try {
			const f = join(dir, "capcomd-app.rb");
			writeFileSync(f, cask("0.15.0", sha));
			const r = Bun.spawnSync(["ruby", "-c", f]);
			expect(r.stdout.toString()).toContain("Syntax OK");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
