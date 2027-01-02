// Unified Boop-Style Avatar Engine tests:
// - All 16 silhouettes + continuous squircle roundness (0..100)
// - All 12 flat swatches + custom hex + 45 curated pure-SVG skins across 6 families (incl. 10 Luminous Mineral Moonstone skins)
// - Zero feGaussianBlur, analytic 6-stop Gaussian caustics, 8-ring Fresnel, size-responsive meniscus LOD (>=40px), chromatic ground halos
// - All 3 eye styles, eyeTint, knockoutEyes, 2D/3D views, toggleable crest pip, all 36 canonical expressions & agent-state mapping
// - Determinism, role defaults, team distinctness, legacy v1 & old v2 migration, XSS safety, and golden fixture freshness
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	AVATAR_EXPRESSIONS,
	AVATAR_EYE_STYLES,
	AVATAR_FLAT_COLORS,
	AVATAR_SHAPES,
	AVATAR_SKINS,
	AVATAR_SKIN_CATEGORIES,
	CATALOG_BOOP,
	EXPRESSION_DEFS,
	EXPRESSION_GROUPS,
	FLAT_COLORS,
	MENISCUS_MIN_SIZE,
	ROLES,
	SHAPES,
	SIZES,
	SKINS,
	SKIN_CATEGORIES,
	SKIN_MAP,
	autoContrastEye,
	avatarDistinct,
	avatarSvg,
	avatarTeam,
	avatarToSvg,
	botName,
	botSvg,
	evaluateExpression,
	expressionForAgentState,
	getEyeBaseSpec,
	getShapeGeometry,
	migrateV1ToV2,
	moodToExpression,
	normalizeExpression,
	parseProfileAvatar,
	renderAvatarSvg,
	resolveAvatar,
	resolveTeamAvatars,
	toProfileAvatarSpec,
	withAvatarOverrides,
	withAvatarTrait,
} from "../src/index";
import { catalogBoopJson, goldenBoopJson } from "./golden-lib";

const fixtures = join(import.meta.dir, "..", "fixtures");
const seeds = (n: number, p = "agt-") =>
	Array.from({ length: n }, (_, i) => `${p}${(Math.imul(i + 1, 0x9e3779b1) >>> 0).toString(36)}${i}`);

describe("Boop silhouettes (16 shapes)", () => {
	test("all 16 silhouettes produce valid closed cubic-Bezier paths within 240x240 viewBox", () => {
		expect(AVATAR_SHAPES.length).toBe(16);
		expect(SHAPES.length).toBe(16);
		for (const id of AVATAR_SHAPES) {
			const g = getShapeGeometry(id);
			expect(g.spec.id).toBe(id);
			expect(g.d.startsWith("M ")).toBe(true);
			expect(g.d.endsWith(" Z")).toBe(true);
			expect(g.segments.length).toBeGreaterThanOrEqual(48);
			expect(g.minX).toBeGreaterThan(10);
			expect(g.maxX).toBeLessThan(230);
			expect(g.minY).toBeGreaterThan(10);
			expect(g.maxY).toBeLessThan(230);
			expect(g.pipY).toBeGreaterThanOrEqual(22);
		}
	});

	test("squircle supports continuous roundness 0..100", () => {
		const sq0 = getShapeGeometry("squircle", 0);
		const sq52 = getShapeGeometry("squircle", 52);
		const sq100 = getShapeGeometry("squircle", 100);
		expect(sq0.d).not.toBe(sq52.d);
		expect(sq52.d).not.toBe(sq100.d);
		// Clamping out-of-range roundness matches endpoints
		expect(getShapeGeometry("squircle", -10).d).toBe(sq0.d);
		expect(getShapeGeometry("squircle", 150).d).toBe(sq100.d);
	});
});

describe("Flat swatches (12) & curated pure-SVG skins (45 across 6 families)", () => {
	test("exact swatch & skin counts across all 6 families", () => {
		expect(AVATAR_FLAT_COLORS.length).toBe(12);
		expect(FLAT_COLORS.length).toBe(12);
		expect(AVATAR_SKIN_CATEGORIES).toEqual(["mineral", "glaze", "glass", "hardware", "craft", "organic"]);
		expect(SKIN_CATEGORIES.length).toBe(6);
		expect(AVATAR_SKINS.length).toBe(45);
		expect(SKINS.length).toBe(45);

		const byCat = Object.fromEntries(AVATAR_SKIN_CATEGORIES.map((c) => [c, SKINS.filter((s) => s.category === c).length]));
		expect(byCat).toEqual({
			mineral: 10,
			glaze: 6,
			glass: 8,
			hardware: 7,
			craft: 7,
			organic: 7,
		});
	});

	test("all 12 flat swatches & custom hex colors render clean 2D and 3D SVGs", () => {
		for (const color of AVATAR_FLAT_COLORS) {
			const svg2d = renderAvatarSvg({ seed: "sw", mode: "flat", color, view: "2d", eyeStyle: "capsule" }, { size: 24 });
			const svg3d = renderAvatarSvg({ seed: "sw", mode: "flat", color, view: "3d", eyeStyle: "classic" }, { size: 64, groundShadow: true });
			expect(svg2d.startsWith("<svg ")).toBe(true);
			expect(svg2d.endsWith("</svg>")).toBe(true);
			expect(svg2d).not.toContain("-gl"); // flat 2D has zero shading clutter
			expect(svg3d).toContain("-halo");
			expect(svg2d).not.toContain("feGaussianBlur");
			expect(svg3d).not.toContain("feGaussianBlur");
		}
		expect(autoContrastEye("#FFFFFF")).toBe("#141418");
		expect(autoContrastEye("#111118")).toBe("#FFFFFF");
		const custom = resolveAvatar({ seed: "hex", mode: "flat", color: "#2b9348" });
		expect(custom.color).toBe("#2B9348");
		expect(custom.colorHex).toBe("#2B9348");
	});

	test("all 45 skins render safely with ZERO feGaussianBlur in both light & dark appearance", () => {
		for (const skin of SKINS) {
			for (const appearance of ["light", "dark"] as const) {
				const svg = renderAvatarSvg(
					{ seed: `skin-${skin.id}`, shape: "squircle", mode: "skin", skin: skin.id, view: "3d", crest: true },
					{ size: 64, appearance, groundShadow: true },
				);
				expect(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="64" height="64"`)).toBe(true);
				expect(svg.endsWith("</svg>")).toBe(true);
				expect(svg).not.toMatch(/<script|javascript:|on\w+=|<image|<foreignObject|feGaussianBlur/i);
				expect(svg).toContain("-halo");
			}
		}
	});

	test("Luminous Mineral (10 Moonstone skins) enforce zero-blur optics, dual-pass caustics, 8-ring Fresnel, tinted eyes, and >=40px meniscus LOD", () => {
		const minerals = SKINS.filter((s) => s.category === "mineral");
		expect(minerals.length).toBe(10);
		for (const skin of minerals) {
			expect(skin.lightingModel).toBe("translucent");
			expect(skin.darkBaseGrad).toBeDefined();
			expect(skin.caustic).toBeDefined();
			expect(skin.zenith).toBeDefined();
			expect(skin.fresnel).toBeDefined();
			expect(skin.meniscus).toBeDefined();
			expect(skin.eyeGrad).toBeDefined();
			expect(skin.haloColor).toBeDefined();

			// At 64px (>= 40px): meniscus, caustic, Fresnel, eye gradient, and dark-mode base shift all active
			const light64 = renderAvatarSvg({ seed: "m", mode: "skin", skin: skin.id, view: "3d" }, { size: 64, appearance: "light", groundShadow: true });
			const dark64 = renderAvatarSvg({ seed: "m", mode: "skin", skin: skin.id, view: "3d" }, { size: 64, appearance: "dark", groundShadow: true });
			expect(light64).toContain("-cau");
			expect(light64).toContain("-zen");
			expect(light64).toContain("-fr");
			expect(light64).toContain("-menM");
			expect(light64).toContain("-eyeG");
			expect(light64).toContain("mix-blend-mode:plus-lighter");
			expect(light64).not.toContain("feGaussianBlur");
			expect(dark64).not.toBe(light64);
			if (skin.caustic!.screenOp > 0) {
				expect(light64).toContain("mix-blend-mode:screen");
			}

			// Below 40px (14px, 24px, 32px): meniscus MUST be omitted so small icons stay razor sharp
			for (const smallPx of [14, 24, 32, MENISCUS_MIN_SIZE - 1]) {
				const smallSvg = renderAvatarSvg({ seed: "m", mode: "skin", skin: skin.id, view: "3d" }, { size: smallPx });
				expect(smallSvg).not.toContain("-menM");
				expect(smallSvg).not.toContain("feGaussianBlur");
			}
		}

		// LOD-gated mineral inclusions: hidden at 24px, visible at 64px
		const jadeSmall = renderAvatarSvg({ seed: "jade", mode: "skin", skin: "sea-glass-jade", view: "3d" }, { size: 24 });
		const jadeLarge = renderAvatarSvg({ seed: "jade", mode: "skin", skin: "sea-glass-jade", view: "3d" }, { size: 64 });
		expect(jadeSmall).not.toContain("<pattern");
		expect(jadeLarge).toContain("<pattern");

		const sunSmall = renderAvatarSvg({ seed: "sun", mode: "skin", skin: "sunstone-aventurine", view: "3d" }, { size: 24 });
		const sunLarge = renderAvatarSvg({ seed: "sun", mode: "skin", skin: "sunstone-aventurine", view: "3d" }, { size: 64 });
		expect(sunSmall).not.toContain("#FFF0B3");
		expect(sunLarge).toContain("#FFF0B3");
	});
});

describe("Eye styles (3), knockout eyes, crest pip & expressions (36)", () => {
	test("all 3 eye styles compute distinct geometries; capsule applies negative tilt", () => {
		expect(AVATAR_EYE_STYLES).toEqual(["classic", "capsule", "wide"]);
		const geom = getShapeGeometry("squircle");
		const classic = getEyeBaseSpec("classic", geom);
		const capsule = getEyeBaseSpec("capsule", geom);
		const wide = getEyeBaseSpec("wide", geom);
		expect(capsule.rot).toBeLessThan(-20);
		expect(capsule.ry / capsule.rx).toBeGreaterThan(2.5);
		expect(classic.rot).toBe(0);
		expect(wide.rot).toBe(0);
		expect(wide.ry).toBeGreaterThan(classic.ry);
	});

	test("knockoutEyes emits luminance mask and eyeTint overrides auto eye color", () => {
		const ko = renderAvatarSvg({ seed: "ko", shape: "hexagon", mode: "flat", color: "coral", view: "2d", knockoutEyes: true });
		expect(ko).toContain("-ko");
		expect(ko).toContain("mask-type:luminance");

		const tinted = resolveAvatar({ seed: "tint", mode: "skin", skin: "adularia-moon", eyeTint: "#ff3366" });
		expect(tinted.eyeTint).toBe("#FF3366");
		expect(tinted.resolvedEyeColor).toBe("#FF3366");
		const tintedSvg = renderAvatarSvg(tinted, { size: 64 });
		expect(tintedSvg).toContain("#FF3366");
		expect(tintedSvg).not.toContain("-eyeG"); // custom eyeTint overrides mineral auto eye gradient
	});

	test("all 36 canonical expressions evaluate & render cleanly and agent states map deterministically", () => {
		expect(AVATAR_EXPRESSIONS.length).toBe(36);
		expect(EXPRESSION_DEFS.length).toBe(36);
		expect(EXPRESSION_GROUPS.reduce((n, g) => n + g.items.length, 0)).toBe(36);
		expect(normalizeExpression("puppy-eyes")).toBe("puppy");

		for (const expr of AVATAR_EXPRESSIONS) {
			const pose = evaluateExpression(expr, 0.25, 0);
			expect(Number.isFinite(pose.headX)).toBe(true);
			expect(Number.isFinite(pose.headY)).toBe(true);
			const svg = renderAvatarSvg({ seed: "expr", shape: "squircle", mode: "skin", skin: "adularia-moon", expression: expr }, { size: 64 });
			expect(svg.startsWith("<svg ")).toBe(true);
			expect(svg.endsWith("</svg>")).toBe(true);
			expect(svg).not.toContain("NaN");
		}

		expect(expressionForAgentState("thinking")).toBe("thinking");
		expect(expressionForAgentState("running")).toBe("tool-run");
		expect(expressionForAgentState("streaming")).toBe("streaming");
		expect(expressionForAgentState("awaiting-approval")).toBe("approval");
		expect(expressionForAgentState("completed")).toBe("success");
		expect(expressionForAgentState("failed")).toBe("failure");
		expect(expressionForAgentState("paused")).toBe("sleep");
		expect(expressionForAgentState("queued")).toBe("waiting-orbit");
		expect(moodToExpression("happy")).toBe("success");
		expect(moodToExpression("love")).toBe("love");
	});
});

describe("Deterministic resolution, roles, teams & legacy backward compatibility", () => {
	test("resolveAvatar is 100% deterministic and every role/seed keeps botName parity", () => {
		for (const s of seeds(30)) {
			for (const role of ROLES) {
				const a = resolveAvatar({ seed: s, role });
				const b = resolveAvatar({ seed: s, role });
				expect(a).toEqual(b);
				expect(a.name).toBe(botName(s));
				expect(a.format).toBe("avatar/2");
				expect(a.version).toBe(2);
			}
		}
		// Planners and leads default to crest: true; critics default to crest: false
		expect(resolveAvatar({ seed: "p-1", role: "planner" }).crest).toBe(true);
		expect(resolveAvatar({ seed: "l-1", role: "lead" }).crest).toBe(true);
		expect(resolveAvatar({ seed: "c-1", role: "critic" }).crest).toBe(false);
	});

	test("resolveTeamAvatars keeps unpinned siblings distinct, preserves pinned avatars, and is append-stable", () => {
		const pinned = {
			format: "avatar/2" as const,
			version: 2 as const,
			seed: "sec-pin",
			shape: "hexagon" as const,
			mode: "skin" as const,
			skin: "black-labradorite" as const,
			view: "3d" as const,
			eyeStyle: "capsule" as const,
			crest: true,
		};
		const members = [
			{ seed: "agt-1", role: "planner" },
			{ seed: "agt-2", role: "critic", avatar: pinned },
			{ seed: "agt-3", role: "worker" },
			{ seed: "agt-3", role: "worker" },
			{ seed: "agt-4", role: "worker" },
		];
		const team = resolveTeamAvatars(members);
		expect(avatarTeam(members)).toEqual(team);
		expect(team[1]!.shape).toBe("hexagon");
		expect(team[1]!.skin).toBe("black-labradorite");
		expect(avatarDistinct(team[2]!, team[3]!)).toBe(true);
		expect(avatarDistinct(team[0]!, team[2]!)).toBe(true);
		// Prefix stability: adding a 5th member never repaints members 0..3
		expect(resolveTeamAvatars(members.slice(0, 4))).toEqual(team.slice(0, 4));
	});

	test("parseProfileAvatar gracefully parses unified Boop specs, v1 { seed }, and legacy v2 { collection, palette, surface, traits }", () => {
		// Unified Boop spec
		const boop = parseProfileAvatar({
			version: 2,
			seed: "moon-bot",
			shape: "cat",
			roundness: 60,
			mode: "skin",
			skin: "borealis-tourmaline",
			view: "3d",
			eyeStyle: "capsule",
			eyeTint: "#09313b",
			knockoutEyes: false,
			crest: true,
			expression: "wink",
		});
		expect(boop).toEqual({
			format: "avatar/2",
			version: 2,
			seed: "moon-bot",
			shape: "cat",
			roundness: 60,
			mode: "skin",
			skin: "borealis-tourmaline",
			view: "3d",
			eyeStyle: "capsule",
			eyeTint: "#09313B",
			knockoutEyes: false,
			crest: true,
			expression: "wink",
		});

		// Legacy v1 { seed }
		expect(parseProfileAvatar({ seed: "legacy-1" })).toEqual({ format: "avatar/2", version: 1, seed: "legacy-1" });

		// Legacy v2 { collection, palette, surface, traits } migrates deterministically without crashing
		const legacyMigrated = parseProfileAvatar({
			version: 2,
			seed: "old-lead",
			collection: "sculpted",
			palette: "cobalt",
			surface: { finish: "ceramic", texture: "grain", textureIntensity: "med", backdrop: "squircle" },
			traits: { shell: "orb" },
		});
		expect(legacyMigrated).toEqual({
			format: "avatar/2",
			version: 2,
			seed: "old-lead",
			shape: "squircle",
			mode: "skin",
			skin: "cobalt-glaze",
			view: "3d",
			color: "sky",
		});
		const legacyResolved = resolveAvatar(legacyMigrated!);
		expect(renderAvatarSvg(legacyResolved, { size: 64 })).toContain("</svg>");

		// Rejects invalid inputs cleanly
		expect(parseProfileAvatar({ seed: "" })).toBeNull();
		expect(parseProfileAvatar(null)).toBeNull();
		expect(parseProfileAvatar("nope")).toBeNull();
	});

	test("withAvatarTrait, withAvatarOverrides, toProfileAvatarSpec, migrateV1ToV2, avatarSvg, avatarToSvg & botSvg stay consistent", () => {
		const migrated = migrateV1ToV2({ seed: "m-1", role: "worker" });
		const base = resolveAvatar(migrated);
		const edited = withAvatarTrait(withAvatarTrait(base, "shape", "visor"), "skin", "fire-opal");
		expect(edited.shape).toBe("visor");
		expect(edited.skin).toBe("fire-opal");

		const spec = toProfileAvatarSpec(edited);
		const restored = resolveAvatar({ ...spec, role: "worker" });
		expect(restored.shape).toBe("visor");
		expect(restored.skin).toBe("fire-opal");

		const happy = withAvatarOverrides(edited, { mood: "happy" });
		expect(happy.expression).toBe("success");

		// Alias parity & non-colliding defs IDs
		expect(avatarToSvg(edited, { size: 64 })).toBe(renderAvatarSvg(edited, { size: 64 }));
		expect(avatarSvg({ avatar: edited, size: 64 })).toBe(renderAvatarSvg(edited, { size: 64 }));
		expect(botSvg({ seed: "m-1", role: "worker", size: "small" })).toBe(
			renderAvatarSvg(resolveAvatar({ seed: "m-1", role: "worker" }), { size: "small" }),
		);

		const svgA = renderAvatarSvg({ seed: "alpha", shape: "squircle", mode: "skin", skin: "adularia-moon" }, { size: 64 });
		const svgB = renderAvatarSvg({ seed: "beta", shape: "squircle", mode: "skin", skin: "adularia-moon" }, { size: 64 });
		const idsA = new Set([...svgA.matchAll(/id="([^"]+)"/g)].map((m) => m[1]!));
		const idsB = new Set([...svgB.matchAll(/id="([^"]+)"/g)].map((m) => m[1]!));
		expect(idsA.size).toBeGreaterThan(0);
		for (const id of idsA) expect(idsB.has(id)).toBe(false);
	});

	test("every size alias (xs=14, small=24, full=64) renders crisp non-empty SVG", () => {
		const expected = { xs: 14, small: 24, full: 64 };
		for (const z of SIZES) {
			const svg = renderAvatarSvg({ seed: "sz", role: "planner" }, { size: z });
			expect(svg).toContain(`width="${expected[z]}" height="${expected[z]}"`);
		}
	});
});

describe("Canonical fixtures freshness (catalog-boop.json & golden/avatars-boop.json)", () => {
	test("fixtures/catalog-boop.json and fixtures/golden/avatars-boop.json are up to date", () => {
		expect(CATALOG_BOOP.shapes.length).toBe(16);
		expect(CATALOG_BOOP.flatColors.length).toBe(12);
		expect(CATALOG_BOOP.skins.length).toBe(45);
		expect(CATALOG_BOOP.expressions.length).toBe(36);
		expect(SKIN_MAP["adularia-moon"].category).toBe("mineral");
		expect(readFileSync(join(fixtures, "catalog-boop.json"), "utf8")).toBe(catalogBoopJson());
		expect(readFileSync(join(fixtures, "golden", "avatars-boop.json"), "utf8")).toBe(goldenBoopJson());
	});
});
