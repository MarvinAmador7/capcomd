// Avatar Engine v2 tests: determinism, v1 backward compatibility, all 4 collections × 5 roles × 3 sizes,
// surfaces/textures/backdrops, WCAG contrast, SVG sanitization & unique defs IDs, moments, and teams.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	BACKDROPS, CATALOG_V2, COLLECTIONS, ROLES, SIZES, SURFACE_FINISHES, SURFACE_TEXTURES,
	avatarDistinct, avatarScene, avatarSvg, avatarTeam, botSvg, botTraits, migrateV1ToV2,
	parseProfileAvatar, resolveAvatar, switchCollection, toProfileAvatarSpec, withAvatarOverrides, withAvatarTrait,
} from "../src/index";
import { catalogV2Json, goldenV2Json } from "./golden-lib";

const fixtures = join(import.meta.dir, "..", "fixtures");
const seeds = (n: number, p = "agt-") => Array.from({ length: n }, (_, i) => `${p}${(Math.imul(i + 1, 0x9e3779b1) >>> 0).toString(36)}${i}`);

describe("avatar/2 resolution & v1 compatibility", () => {
	test("pixel collection with default surface produces identical SVG to v1 botSvg", () => {
		for (const s of seeds(30)) for (const r of ROLES) for (const z of SIZES) {
			const v1 = botSvg({ seed: s, role: r, size: z });
			const v2 = avatarSvg({ avatar: migrateV1ToV2({ seed: s, role: r }), size: z });
			expect(v2).toBe(v1);
		}
	});

	test("every collection × role × seed is deterministic", () => {
		for (const collection of COLLECTIONS) {
			for (const s of seeds(20)) for (const r of ROLES) {
				const a = resolveAvatar({ format: "avatar/2", collection, seed: s, role: r });
				const b = resolveAvatar({ format: "avatar/2", collection, seed: s, role: r });
				expect(a).toEqual(b);
				expect(a.name).toBe(botTraits(s, r).name);
			}
		}
	});

	test("parseProfileAvatar accepts v1 { seed } and v2 full specs, rejects invalid input", () => {
		expect(parseProfileAvatar({ seed: "sec-1" })).toEqual({ format: "avatar/2", version: 1, collection: "pixel", seed: "sec-1" });
		expect(parseProfileAvatar({ version: 2, seed: "sec-1", collection: "sculpted", palette: "mint", surface: { finish: "ceramic", texture: "grain", textureIntensity: "high", backdrop: "squircle" }, traits: { form: "dome", invalid: "x" } }))
			.toEqual({ format: "avatar/2", version: 2, collection: "sculpted", seed: "sec-1", palette: "mint", surface: { finish: "ceramic", texture: "grain", textureIntensity: "high", backdrop: "squircle" }, traits: { form: "dome" } });
		expect(parseProfileAvatar({ seed: "" })).toBeNull();
		expect(parseProfileAvatar(null)).toBeNull();
		expect(parseProfileAvatar("not-an-object")).toBeNull();
	});

	test("switchCollection adopts next default surface when on previous default, preserves explicit surface otherwise", () => {
		const pix = resolveAvatar({ format: "avatar/2", collection: "pixel", seed: "agt-1", role: "worker" });
		const sc = switchCollection(pix, "sculpted");
		expect(sc.surface).toEqual(CATALOG_V2.collections.sculpted.defaultSurface);

		const custom = resolveAvatar({ format: "avatar/2", collection: "sculpted", seed: "agt-1", role: "worker", surface: { finish: "blueprint", texture: "grid" } });
		const geo = switchCollection(custom, "geometric");
		expect(geo.surface.finish).toBe("blueprint");
		expect(geo.surface.texture).toBe("grid");
	});

	test("withAvatarTrait pins traits and roundtrips via toProfileAvatarSpec", () => {
		const base = resolveAvatar({ format: "avatar/2", collection: "sculpted", seed: "agt-2", role: "critic" });
		const edited = withAvatarTrait(withAvatarTrait(base, "form", "cube-soft"), "palette", "cobalt");
		expect(edited.traits.form).toBe("cube-soft");
		expect(edited.palette).toBe("cobalt");
		expect(edited.overrides).toContain("form");
		expect(edited.overrides).toContain("palette");
		const spec = toProfileAvatarSpec(edited);
		expect(spec.version).toBe(2);
		expect(spec.collection).toBe("sculpted");
		expect(spec.palette).toBe("cobalt");
		expect(spec.traits?.form).toBe("cube-soft");
		const restored = resolveAvatar({ ...spec, role: "critic" });
		expect(restored.traits).toEqual(edited.traits);
		expect(restored.palette).toBe(edited.palette);
	});
});

describe("avatar/2 scene & SVG rendering", () => {
	test("renders all 4 collections × all finishes × all textures × all backdrops safely within byte budgets", () => {
		for (const collection of COLLECTIONS) {
			for (const finish of SURFACE_FINISHES) {
				const resolved = resolveAvatar({
					format: "avatar/2", collection, seed: "agt-render-1", role: "planner",
					surface: { finish, texture: "grain", backdrop: "squircle" },
				});
				for (const size of SIZES) {
					const svg = avatarSvg({ avatar: resolved, size, scale: 2 });
					expect(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg"`)).toBe(true);
					expect(svg.endsWith(`</svg>`)).toBe(true);
					expect(svg).not.toMatch(/<script|href=|javascript:|on\w+=|<image|<foreignObject/i);
					expect(svg.length).toBeLessThan(28_000);
				}
			}
			for (const texture of SURFACE_TEXTURES) {
				for (const backdrop of BACKDROPS) {
					const svg = avatarSvg({
						avatar: { format: "avatar/2", collection, seed: "agt-tex-1", role: "worker", surface: { finish: "ceramic", texture, backdrop } },
						size: "full",
					});
					expect(svg.startsWith(`<svg`)).toBe(true);
					expect(svg).not.toMatch(/<script|javascript:|on\w+=/i);
				}
			}
		}
	});

	test("distinct avatars emit non-colliding SVG defs IDs", () => {
		const a = avatarSvg({ avatar: { format: "avatar/2", collection: "aura", seed: "seed-alpha", role: "worker" }, size: "full" });
		const b = avatarSvg({ avatar: { format: "avatar/2", collection: "aura", seed: "seed-beta", role: "worker" }, size: "full" });
		const idsA = new Set([...a.matchAll(/id="([^"]+)"/g)].map((m) => m[1]!));
		const idsB = new Set([...b.matchAll(/id="([^"]+)"/g)].map((m) => m[1]!));
		expect(idsA.size).toBeGreaterThan(0);
		for (const id of idsA) expect(idsB.has(id)).toBe(false);
	});

	test("moments (moods, pose, party) apply cleanly across all 4 collections", () => {
		for (const collection of COLLECTIONS) {
			const base = resolveAvatar({ format: "avatar/2", collection, seed: "agt-mom", role: "worker" });
			for (const mood of ["happy", "sleepy", "oops", "love"] as const) {
				const m = withAvatarOverrides(base, { mood, pose: "cheer", accessory: "party" });
				const scene = avatarScene(m, "full");
				expect(scene.collection).toBe(collection);
				expect(avatarSvg({ avatar: m, size: "full" })).toContain("</svg>");
			}
		}
	});

	test("avatarTeam keeps unpinned siblings distinct and preserves pinned profile avatars verbatim", () => {
		const pinned = { format: "avatar/2" as const, version: 2 as const, collection: "aura" as const, seed: "sec-pin", palette: "mint", surface: { finish: "glass" as const, texture: "holo" as const } };
		const team = avatarTeam(
			[
				{ seed: "agt-1", role: "planner" },
				{ seed: "agt-2", role: "worker", avatar: pinned },
				{ seed: "agt-3", role: "worker" },
				{ seed: "agt-3", role: "worker" },
			],
			{ collection: "sculpted", surface: { finish: "matte", texture: "grain" } },
		);
		expect(team[0]!.collection).toBe("sculpted");
		expect(team[1]!.collection).toBe("aura");
		expect(team[1]!.palette).toBe("mint");
		expect(avatarDistinct(team[2]!, team[3]!)).toBe(true);
	});
});

describe("avatar/2 contrast", () => {
	const lum = (hex: string) => {
		const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
		return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
	};
	const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
	const HUD = "#2E3B39";

	test("every v2 palette meets HUD silhouette contrast (>= 4.5:1 highlight, >= 2.5:1 base) and eye/visor contrast (>= 4.4:1)", () => {
		for (const p of CATALOG_V2.palettes) {
			expect([p.id, "body0", ratio(p.colors.body0, HUD) >= 4.5]).toEqual([p.id, "body0", true]);
			expect([p.id, "body1", ratio(p.colors.body1, HUD) >= 2.5]).toEqual([p.id, "body1", true]);
			expect([p.id, "eye/visor", ratio(p.colors.eye, p.colors.visor) >= 4.4]).toEqual([p.id, "eye/visor", true]);
		}
	});
});

describe("avatar/2 golden fixtures", () => {
	test("fixtures/catalog-v2.json and fixtures/golden/avatars-v2.json are up to date", () => {
		expect(readFileSync(join(fixtures, "catalog-v2.json"), "utf8")).toBe(catalogV2Json());
		expect(readFileSync(join(fixtures, "golden", "avatars-v2.json"), "utf8")).toBe(goldenV2Json());
	});
});
