// Golden fixtures generator & schema builders for cross-language parity (Web SVG & Swift CoreGraphics).
// - fixtures/catalog-boop.json: full canonical Boop catalog (16 shapes, 12 swatches, 45 skins, 3 eye styles, 36 expressions, Moonstone optical constants)
// - fixtures/golden/avatars-boop.json: deterministic Boop resolution, team, legacy migration, and multi-size SVG test vectors
// - fixtures/catalog.json & fixtures/golden/bots.json: legacy pixel-grid fixtures preserved intact for menu bar mark & compatibility
import {
	AVATAR_SHAPES,
	CATALOG,
	CATALOG_BOOP,
	MENU_BAR_MARK,
	ROLES,
	SIZES,
	botGrid,
	botTeam,
	botTraits,
	gridRows,
	gridSvg,
	h32,
	mulberry32,
	parseProfileAvatar,
	renderAvatarSvg,
	resolveAvatar,
	resolveTeamAvatars,
	toProfileAvatarSpec,
	withOverrides,
	type AvatarSpec,
	type RenderAvatarOptions,
} from "../src/index";

export const HASH_VECTORS = ["", "a", "agt-pl01", "agt-mh2x4k1a9b3c7d", "agt-k3f9a0c1d2e4b5a6", "héllo wörld ✓", "agt-wk03\u001fhead\u001fdome\u001f0"];
export const SEEDS = ["agt-pl01", "agt-ld01", "agt-wk01", "agt-wk02", "agt-wk03", "agt-cr01", "agt-mh2x4k1a9b3c7d", "agt-k3f9a0c1d2e4b5a6", "sup-7", "x"];

export function catalogJson(): string {
	return `${JSON.stringify(CATALOG, null, 1)}\n`;
}

export function catalogBoopJson(): string {
	return `${JSON.stringify(CATALOG_BOOP, null, 1)}\n`;
}

export function golden() {
	const cases = SEEDS.flatMap((seed, i) =>
		[ROLES[i % ROLES.length]!, ...(i < 2 ? ROLES.filter((r) => r !== ROLES[i % ROLES.length]) : [])].map((role) => {
			const traits = botTraits(seed, role);
			return {
				seed,
				role,
				traits,
				sizes: Object.fromEntries(
					SIZES.map((z) => {
						const g = botGrid(traits, z);
						return [z, { palette: g.palette, rows: gridRows(g) }];
					}),
				),
			};
		}),
	);
	const r = mulberry32(h32("agt-pl01"));
	const team = botTeam([
		{ seed: "agt-pl01", role: "planner" },
		{ seed: "agt-ld01", role: "lead" },
		{ seed: "agt-wk01", role: "worker" },
		{ seed: "agt-wk01", role: "worker" },
		{ seed: "agt-wk02", role: "worker" },
	]);
	const legacyPixelSvg = (seed: string, role: string, size: "xs" | "small" | "full", scale = 1, decorative = false) => {
		const t = botTraits(seed, role);
		return gridSvg(botGrid(t, size), { scale, decorative, label: `${t.name}, ${t.role}` });
	};
	const moment = withOverrides(botTraits("agt-wk02", "worker"), { mood: "happy", pose: "cheer", accessory: "party" });
	return {
		format: "bot-golden/1",
		catalog: CATALOG.format,
		hash: HASH_VECTORS.map((s) => ({ s, h32: h32(s) })),
		mulberry32: { seed: h32("agt-pl01"), first: Array.from({ length: 8 }, () => r()) },
		cases,
		team: team.map((t) => ({ seed: t.seed, name: t.name, palette: t.palette, head: t.head, eyes: t.eyes, antenna: t.antenna })),
		moment: { traits: moment, full: gridRows(botGrid(moment, "full")) },
		svg: [
			{ input: { seed: "agt-pl01", role: "planner", size: "xs" as const }, svg: legacyPixelSvg("agt-pl01", "planner", "xs") },
			{ input: { seed: "agt-wk03", role: "worker", size: "small" as const, scale: 2 }, svg: legacyPixelSvg("agt-wk03", "worker", "small", 2) },
			{ input: { seed: "agt-cr01", role: "critic", size: "full" as const, scale: 2, decorative: true }, svg: legacyPixelSvg("agt-cr01", "critic", "full", 2, true) },
		],
		menuBarMark: MENU_BAR_MARK,
	};
}

export function goldenJson(): string {
	return `${JSON.stringify(golden(), null, 1)}\n`;
}

interface BoopRenderVector {
	id: string;
	spec: AvatarSpec;
	options: RenderAvatarOptions;
}

const RENDER_VECTORS: readonly BoopRenderVector[] = [
	// 14px, 24px, 64px, 240px across 2d/3d, flat/skin, classic/capsule/wide, enamel & Moonstone mineral
	{
		id: "flat-2d-capsule-14",
		spec: { format: "avatar/2", version: 2, seed: "vec-flat-14", shape: "squircle", roundness: 52, mode: "flat", color: "amber", view: "2d", eyeStyle: "capsule", crest: false, expression: "idle" },
		options: { size: 14, appearance: "light" },
	},
	{
		id: "flat-2d-knockout-24",
		spec: { format: "avatar/2", version: 2, seed: "vec-ko-24", shape: "hexagon", mode: "flat", color: "sky", view: "2d", eyeStyle: "capsule", knockoutEyes: true, crest: false, expression: "thinking" },
		options: { size: 24, appearance: "dark" },
	},
	{
		id: "mineral-adularia-light-64",
		spec: { format: "avatar/2", version: 2, seed: "vec-moon-64", shape: "squircle", roundness: 58, mode: "skin", skin: "adularia-moon", view: "3d", eyeStyle: "classic", crest: true, expression: "idle" },
		options: { size: 64, appearance: "light", groundShadow: true },
	},
	{
		id: "mineral-labradorite-dark-240",
		spec: { format: "avatar/2", version: 2, seed: "vec-lab-240", shape: "cat", mode: "skin", skin: "black-labradorite", view: "3d", eyeStyle: "capsule", crest: true, expression: "observe" },
		options: { size: 240, appearance: "dark", groundShadow: true, yaw: 8, pitch: 4 },
	},
	{
		id: "mineral-tourmaline-small-24",
		spec: { format: "avatar/2", version: 2, seed: "vec-tour-24", shape: "cloud", mode: "skin", skin: "borealis-tourmaline", view: "3d", eyeStyle: "wide", crest: false, expression: "success" },
		options: { size: 24, appearance: "dark" },
	},
	{
		id: "mineral-fire-opal-240",
		spec: { format: "avatar/2", version: 2, seed: "vec-opal-240", shape: "star", mode: "skin", skin: "fire-opal", view: "3d", eyeStyle: "classic", crest: false, expression: "celebrate" },
		options: { size: 240, appearance: "dark", groundShadow: true },
	},
	{
		id: "enamel-crt-green-64",
		spec: { format: "avatar/2", version: 2, seed: "vec-crt-64", shape: "visor", mode: "skin", skin: "crt-green", view: "3d", eyeStyle: "wide", crest: true, expression: "tool-run" },
		options: { size: 64, appearance: "dark", groundShadow: true },
	},
	{
		id: "craft-denim-stitch-64",
		spec: { format: "avatar/2", version: 2, seed: "vec-denim-64", shape: "house", mode: "skin", skin: "denim-stitch", view: "3d", eyeStyle: "classic", crest: false, expression: "approval" },
		options: { size: 64, appearance: "light" },
	},
	{
		id: "organic-watermelon-64",
		spec: { format: "avatar/2", version: 2, seed: "vec-melon-64", shape: "heart", mode: "skin", skin: "watermelon", view: "3d", eyeStyle: "classic", crest: false, expression: "love" },
		options: { size: 64, appearance: "light" },
	},
	{
		id: "glass-candy-sunset-240",
		spec: { format: "avatar/2", version: 2, seed: "vec-candy-240", shape: "flower", mode: "skin", skin: "candy-sunset", view: "3d", eyeStyle: "capsule", crest: true, expression: "waiting-orbit" },
		options: { size: 240, appearance: "dark", groundShadow: true },
	},
];

export function goldenBoop() {
	// Deterministic seed × role resolution vectors (every role, multiple seeds)
	const resolvedCases = SEEDS.slice(0, 6).flatMap((seed, i) => {
		const roles = i < 2 ? ROLES : [ROLES[i % ROLES.length]!];
		return roles.map((role) => {
			const resolved = resolveAvatar({ format: "avatar/2", version: 2, seed, role });
			return {
				seed,
				role,
				resolved,
				profileSpec: toProfileAvatarSpec(resolved),
			};
		});
	});

	// All 16 silhouettes sanity table
	const shapeSamples = AVATAR_SHAPES.map((shape) => {
		const resolved = resolveAvatar({ format: "avatar/2", version: 2, seed: `shape-${shape}`, shape, mode: "skin", skin: "adularia-moon", view: "3d" });
		const svg64 = renderAvatarSvg(resolved, { size: 64 });
		return {
			shape,
			svgHash: h32(svg64),
			svgLength: svg64.length,
		};
	});

	// Team distinctness vectors (including pinned profile avatar)
	const team = resolveTeamAvatars([
		{ seed: "agt-pl01", role: "planner" },
		{
			seed: "agt-ld01",
			role: "lead",
			avatar: { format: "avatar/2", version: 2, seed: "sec-pin", shape: "hexagon", mode: "skin", skin: "black-labradorite", view: "3d", eyeStyle: "capsule", crest: true },
		},
		{ seed: "agt-wk01", role: "worker" },
		{ seed: "agt-wk01", role: "worker" },
		{ seed: "agt-cr01", role: "critic" },
	]);

	// Legacy migration vectors (v1 { seed } & old v2 { collection, palette, surface, traits })
	const migrations = [
		{ raw: { seed: "legacy-v1" }, parsed: parseProfileAvatar({ seed: "legacy-v1" }) },
		{
			raw: { version: 2, seed: "legacy-sculpted", collection: "sculpted", palette: "cobalt", surface: { finish: "ceramic", texture: "grain" }, traits: { shell: "orb" } },
			parsed: parseProfileAvatar({ version: 2, seed: "legacy-sculpted", collection: "sculpted", palette: "cobalt", surface: { finish: "ceramic", texture: "grain" }, traits: { shell: "orb" } }),
		},
		{
			raw: { version: 2, seed: "legacy-aura", collection: "aura", palette: "mint", surface: { finish: "glass", texture: "holo" } },
			parsed: parseProfileAvatar({ version: 2, seed: "legacy-aura", collection: "aura", palette: "mint", surface: { finish: "glass", texture: "holo" } }),
		},
		{
			raw: { version: 2, seed: "legacy-geo", collection: "geometric", palette: "slate", surface: { finish: "blueprint", texture: "grid" } },
			parsed: parseProfileAvatar({ version: 2, seed: "legacy-geo", collection: "geometric", palette: "slate", surface: { finish: "blueprint", texture: "grid" } }),
		},
	];

	// Exact render vectors with deterministic SVG hashes, lengths, and exact SVG strings for 1:1 parity
	const renders = RENDER_VECTORS.map((v) => {
		const resolved = resolveAvatar(v.spec);
		const svg = renderAvatarSvg(resolved, v.options);
		return {
			id: v.id,
			spec: v.spec,
			options: v.options,
			resolved,
			svgHash: h32(svg),
			svgLength: svg.length,
			hasMeniscus: svg.includes("-menM"),
			hasCaustic: svg.includes("-cau"),
			hasFresnel: svg.includes("-fr"),
			hasHalo: svg.includes("-halo"),
			svg,
		};
	});

	return {
		format: "avatar-golden-boop/2",
		catalog: CATALOG_BOOP.format,
		hash: HASH_VECTORS.map((s) => ({ s, h32: h32(s) })),
		resolvedCases,
		shapeSamples,
		team,
		migrations,
		renders,
	};
}

export function goldenBoopJson(): string {
	return `${JSON.stringify(goldenBoop(), null, 1)}\n`;
}
