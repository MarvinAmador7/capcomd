// Unified Boop-Style Avatar Engine (format "avatar/2", version 2):
// - Deterministic seed + role resolver with team distinctness
// - Backward-compatible parser/migrator for legacy v1 { seed } & legacy v2 { collection, palette, surface, traits }
// - Zero-dependency, zero-feGaussianBlur pure-SVG renderer supporting 2D flat, 3D multi-slab enamel, and Moonstone translucent mineral optics
import {
	AVATAR_BASE_Y,
	AVATAR_CENTER,
	AVATAR_EYE_STYLES,
	AVATAR_EXPRESSIONS,
	AVATAR_FLAT_COLORS,
	AVATAR_MODES,
	AVATAR_SHAPES,
	AVATAR_SKINS,
	AVATAR_VIEWBOX,
	AVATAR_VIEWS,
	DEFAULT_ROUNDNESS,
	FRESNEL_RINGS,
	MENISCUS_MIN_SIZE,
	type AvatarAppearance,
	type AvatarEyeStyle,
	type AvatarMode,
	type AvatarShapeId,
	type AvatarSkinId,
	type AvatarSpec,
	type AvatarTeamMember,
	type AvatarView,
	type DefaultAvatarStyle,
	type ExpressionId,
	type EyeBaseSpec,
	type EyePose,
	type FlatColorId,
	type RenderAvatarOptions,
	type ResolvedAvatar,
	type ShapeGeometry,
	type SkinDef,
} from "./boop-types";
import {
	EXPRESSION_MAP,
	buildClippedEyePath,
	buildHappyArcPath,
	buildHeartEyePath,
	buildStarEyePath,
	evaluateExpression,
	moodToExpression,
	normalizeExpression,
	renderSpecialOverlaySvg,
} from "./boop-expressions";
import { SHAPES, SHAPE_MAP, getShapeGeometry } from "./boop-shapes";
import {
	FLAT_COLORS,
	FLAT_COLOR_MAP,
	SKINS,
	SKIN_MAP,
	autoContrastEye,
	buildGaussianStopsSvg,
	compileSkinSvgLayers,
	darkenHex,
} from "./boop-skins";
import { botName, normalizeRole, type Overrides } from "./engine";
import { hkey } from "./hash";
import type { Role, Size } from "./types";

const r2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const SIZE_PX: Record<Size, number> = {
	xs: 14,
	small: 24,
	full: 64,
};

function escXml(s: string): string {
	return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function normalizeShape(raw?: string | null): AvatarShapeId | undefined {
	if (!raw) return undefined;
	const k = raw.trim().toLowerCase();
	return (AVATAR_SHAPES as readonly string[]).includes(k) ? (k as AvatarShapeId) : undefined;
}

export function normalizeRoundness(raw?: number | null): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_ROUNDNESS;
	return Math.round(clamp(raw, 0, 100));
}

export function normalizeMode(raw?: string | null): AvatarMode | undefined {
	if (!raw) return undefined;
	const k = raw.trim().toLowerCase();
	return (AVATAR_MODES as readonly string[]).includes(k) ? (k as AvatarMode) : undefined;
}

export function normalizeView(raw?: string | null): AvatarView | undefined {
	if (!raw) return undefined;
	const k = raw.trim().toLowerCase();
	return (AVATAR_VIEWS as readonly string[]).includes(k) ? (k as AvatarView) : undefined;
}

export function normalizeEyeStyle(raw?: string | null): AvatarEyeStyle | undefined {
	if (!raw) return undefined;
	const k = raw.trim().toLowerCase();
	return (AVATAR_EYE_STYLES as readonly string[]).includes(k) ? (k as AvatarEyeStyle) : undefined;
}

export function normalizeSkin(raw?: string | null): AvatarSkinId | undefined {
	if (!raw) return undefined;
	const k = raw.trim().toLowerCase();
	return (AVATAR_SKINS as readonly string[]).includes(k) ? (k as AvatarSkinId) : undefined;
}

export function normalizeFlatColor(raw?: string | null): { color: string; hex: string } | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	const lower = trimmed.toLowerCase();
	if ((AVATAR_FLAT_COLORS as readonly string[]).includes(lower)) {
		const def = FLAT_COLOR_MAP[lower as FlatColorId];
		return { color: def.id, hex: def.hex };
	}
	if (HEX_RE.test(trimmed)) {
		const upper = trimmed.toUpperCase();
		return { color: upper, hex: upper };
	}
	return undefined;
}

export function normalizeEyeTint(raw?: string | null): string | undefined {
	if (raw === undefined || raw === null) return undefined;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.toLowerCase() === "auto") return "auto";
	if (HEX_RE.test(trimmed)) return trimmed.toUpperCase();
	return undefined;
}

/** Deterministic rendezvous pick over weighted candidates (adding new items preserves existing assignments). */
function pickWeighted<T extends string>(seed: string, slot: string, items: readonly T[], weightOfItem?: (id: T) => number): T {
	let best = items[0]!;
	let bestScore = -1;
	for (const id of items) {
		const w = weightOfItem ? weightOfItem(id) : 4;
		if (w <= 0) continue;
		const u = (hkey(seed, "boop", slot, id) + 1) / 0x100000001;
		const score = Math.pow(u, 1 / w);
		if (score > bestScore) {
			bestScore = score;
			best = id;
		}
	}
	return best;
}

function shapeWeight(role: Role, shape: AvatarShapeId): number {
	switch (role) {
		case "planner":
			return (["squircle", "cloud", "star", "clover", "flower", "visor"] as const).includes(shape as never) ? 7 : 3;
		case "lead":
			return (["hexagon", "squircle", "diamond", "house", "burst", "visor"] as const).includes(shape as never) ? 7 : 3;
		case "critic":
			return (["diamond", "hexagon", "visor", "onigiri", "cat", "ghost"] as const).includes(shape as never) ? 7 : 3;
		default:
			return 4;
	}
}

function skinWeight(role: Role, skin: SkinDef): number {
	switch (role) {
		case "planner":
			return skin.category === "mineral" ? 7 : skin.category === "glass" || skin.category === "glaze" ? 5 : 3;
		case "lead":
			return skin.category === "mineral" || skin.category === "glaze" ? 6 : skin.category === "hardware" ? 5 : 3;
		case "critic":
			return skin.category === "hardware" || skin.category === "mineral" ? 6 : 3;
		default:
			return skin.featured ? 5 : 4;
	}
}

function flatColorWeight(id: FlatColorId): number {
	if (id === "white" || id === "obsidian") return 2;
	return 5;
}

// Legacy palette → Boop flat color & skin mapping for graceful migration of old v2 manifests.
const LEGACY_PALETTE_TO_COLOR: Record<string, FlatColorId> = {
	"orange-purple": "tangerine",
	orange: "tangerine",
	amber: "amber",
	gold: "amber",
	cobalt: "sky",
	blue: "sky",
	sky: "sky",
	cyan: "teal",
	teal: "teal",
	mint: "mint",
	sage: "mint",
	emerald: "mint",
	coral: "coral",
	crimson: "coral",
	red: "coral",
	rose: "pink",
	pink: "pink",
	magenta: "pink",
	violet: "violet",
	purple: "violet",
	indigo: "violet",
	slate: "slate",
	obsidian: "obsidian",
	caramel: "caramel",
	warm: "caramel",
	pearl: "white",
	white: "white",
};

const LEGACY_PALETTE_TO_SKIN: Record<string, AvatarSkinId> = {
	"orange-purple": "fire-opal",
	amber: "amber-glaze",
	cobalt: "cobalt-glaze",
	sky: "glacier-fluorite",
	teal: "borealis-tourmaline",
	mint: "sea-glass-jade",
	sage: "matcha-glaze",
	coral: "fire-opal",
	crimson: "crimson-glaze",
	rose: "rose-kunzite",
	violet: "amethyst-phantom",
	slate: "smoky-obsidian",
	obsidian: "black-labradorite",
	pearl: "adularia-moon",
};

/**
 * Parse `identity.avatar` from profile.yaml / wire payloads into a canonical `AvatarSpec`.
 * Accepts:
 *  - Unified Boop `AvatarSpec` (`shape`, `roundness`, `mode`, `color`, `skin`, `view`, `eyeStyle`, `eyeTint`, `knockoutEyes`, `crest`, `expression`)
 *  - Legacy v1 `{ seed }` / `{ version: 1, seed }`
 *  - Legacy v2 `{ version: 2, seed, collection, palette, surface, traits }` (migrates deterministically without crashing)
 */
export function parseProfileAvatar(raw: unknown): AvatarSpec | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const o = raw as Record<string, unknown>;
	if (typeof o.seed !== "string" || !o.seed.trim()) return null;
	const seed = o.seed;

	const shape = typeof o.shape === "string" ? normalizeShape(o.shape) : undefined;
	const roundness = typeof o.roundness === "number" && Number.isFinite(o.roundness) ? normalizeRoundness(o.roundness) : undefined;
	const mode = typeof o.mode === "string" ? normalizeMode(o.mode) : undefined;
	const colorNorm = typeof o.color === "string" ? normalizeFlatColor(o.color) : undefined;
	const skin = typeof o.skin === "string" ? normalizeSkin(o.skin) : undefined;
	const view = typeof o.view === "string" ? normalizeView(o.view) : undefined;
	const eyeStyle = typeof o.eyeStyle === "string" ? normalizeEyeStyle(o.eyeStyle) : undefined;
	const eyeTint = typeof o.eyeTint === "string" ? normalizeEyeTint(o.eyeTint) : undefined;
	const knockoutEyes = typeof o.knockoutEyes === "boolean" ? o.knockoutEyes : undefined;
	const crest = typeof o.crest === "boolean" ? o.crest : undefined;
	const expression =
		typeof o.expression === "string" &&
		((AVATAR_EXPRESSIONS as readonly string[]).includes(o.expression.trim().toLowerCase()) ||
			o.expression.trim().toLowerCase() === "puppy-eyes")
			? normalizeExpression(o.expression)
			: undefined;

	const hasBoopFields =
		shape !== undefined ||
		roundness !== undefined ||
		mode !== undefined ||
		colorNorm !== undefined ||
		skin !== undefined ||
		view !== undefined ||
		eyeStyle !== undefined ||
		eyeTint !== undefined ||
		knockoutEyes !== undefined ||
		crest !== undefined ||
		expression !== undefined;

	if (hasBoopFields) {
		return {
			format: "avatar/2",
			version: 2,
			seed,
			...(shape !== undefined ? { shape } : {}),
			...(roundness !== undefined ? { roundness } : {}),
			...(mode !== undefined ? { mode } : {}),
			...(colorNorm !== undefined ? { color: colorNorm.color } : {}),
			...(skin !== undefined ? { skin } : {}),
			...(view !== undefined ? { view } : {}),
			...(eyeStyle !== undefined ? { eyeStyle } : {}),
			...(eyeTint !== undefined ? { eyeTint } : {}),
			...(knockoutEyes !== undefined ? { knockoutEyes } : {}),
			...(crest !== undefined ? { crest } : {}),
			...(expression !== undefined ? { expression } : {}),
		};
	}

	// Graceful legacy v2 migration (`collection`, `palette`, `surface`, `traits`)
	const hasLegacyV2 =
		typeof o.collection === "string" ||
		typeof o.palette === "string" ||
		(o.surface && typeof o.surface === "object") ||
		(o.traits && typeof o.traits === "object");

	if (hasLegacyV2) {
		const spec: AvatarSpec = { format: "avatar/2", version: 2, seed };
		const col = typeof o.collection === "string" ? o.collection.toLowerCase() : undefined;
		const pal = typeof o.palette === "string" ? o.palette.toLowerCase() : undefined;
		const surf = o.surface && typeof o.surface === "object" && !Array.isArray(o.surface)
			? (o.surface as Record<string, unknown>)
			: undefined;
		const finish = typeof surf?.finish === "string" ? surf.finish.toLowerCase() : undefined;

		if (col === "geometric") spec.shape = "hexagon";
		else if (col === "sculpted") spec.shape = "squircle";
		else if (col === "aura") spec.shape = "cloud";

		if (finish === "flat") {
			spec.mode = "flat";
			spec.view = "2d";
		} else if (finish === "blueprint") {
			spec.mode = "skin";
			spec.skin = "blueprint-grid";
			spec.view = "3d";
		} else if (finish === "metallic") {
			spec.mode = "skin";
			spec.skin = "brushed-titanium";
			spec.view = "3d";
		} else if (finish === "glass") {
			spec.mode = "skin";
			spec.skin = (pal && LEGACY_PALETTE_TO_SKIN[pal]) || "adularia-moon";
			spec.view = "3d";
		} else if (finish === "ceramic") {
			spec.mode = "skin";
			spec.skin = (pal && LEGACY_PALETTE_TO_SKIN[pal]) || "cobalt-glaze";
			spec.view = "3d";
		} else if (col === "aura") {
			spec.mode = "skin";
			spec.skin = (pal && LEGACY_PALETTE_TO_SKIN[pal]) || "borealis-tourmaline";
			spec.view = "3d";
		}

		if (pal && LEGACY_PALETTE_TO_COLOR[pal]) {
			spec.color = LEGACY_PALETTE_TO_COLOR[pal];
			if (!spec.skin && LEGACY_PALETTE_TO_SKIN[pal]) {
				spec.skin = LEGACY_PALETTE_TO_SKIN[pal];
			}
		}

		return spec;
	}

	// Plain legacy v1 `{ seed }`
	return {
		format: "avatar/2",
		version: o.version === 2 ? 2 : 1,
		seed,
	};
}

/** Migrate a legacy v1 `{ seed, role }` input into a canonical unified Boop `AvatarSpec`. */
export function migrateV1ToV2(input: { seed: string; role?: string | null; defaultStyle?: DefaultAvatarStyle }): AvatarSpec {
	const role = normalizeRole(input.role);
	return {
		format: "avatar/2",
		version: 2,
		seed: input.seed,
		role,
		...(input.defaultStyle?.mode ? { mode: input.defaultStyle.mode } : {}),
		...(input.defaultStyle?.view ? { view: input.defaultStyle.view } : {}),
		...(input.defaultStyle?.eyeStyle ? { eyeStyle: input.defaultStyle.eyeStyle } : {}),
		...(input.defaultStyle?.knockoutEyes !== undefined ? { knockoutEyes: input.defaultStyle.knockoutEyes } : {}),
		...(input.defaultStyle?.crest !== undefined ? { crest: input.defaultStyle.crest } : {}),
	};
}

/**
 * Resolve any `AvatarSpec` deterministically into a complete `ResolvedAvatar`.
 * Every field is validated, normalized, and deterministic for `(seed, role, overrides)`.
 */
export function resolveAvatar(spec: AvatarSpec, defaultStyle?: DefaultAvatarStyle): ResolvedAvatar {
	const seed = spec.seed.trim() ? spec.seed : "capcomd-bot";
	const role = normalizeRole(spec.role);
	const overrides: string[] = [];

	const pinnedShape = normalizeShape(spec.shape);
	if (pinnedShape) overrides.push("shape");
	const shape: AvatarShapeId =
		pinnedShape ?? pickWeighted(seed, `shape:${role}`, AVATAR_SHAPES, (id) => shapeWeight(role, id));

	const hasRoundness = typeof spec.roundness === "number" && Number.isFinite(spec.roundness);
	if (hasRoundness) overrides.push("roundness");
	const roundness = hasRoundness ? normalizeRoundness(spec.roundness) : DEFAULT_ROUNDNESS;

	const pinnedMode = normalizeMode(spec.mode);
	if (pinnedMode) overrides.push("mode");
	const mode: AvatarMode = pinnedMode ?? normalizeMode(defaultStyle?.mode) ?? "skin";

	const pinnedColor = normalizeFlatColor(spec.color);
	if (pinnedColor) overrides.push("color");
	const pickedColorId: FlatColorId = pickWeighted(seed, `color:${role}`, AVATAR_FLAT_COLORS, flatColorWeight);
	const color = pinnedColor?.color ?? pickedColorId;
	const colorHex = pinnedColor?.hex ?? FLAT_COLOR_MAP[pickedColorId].hex;

	const pinnedSkin = normalizeSkin(spec.skin);
	if (pinnedSkin) overrides.push("skin");
	const skin: AvatarSkinId =
		pinnedSkin ?? pickWeighted(seed, `skin:${role}`, AVATAR_SKINS, (id) => skinWeight(role, SKIN_MAP[id]));

	const pinnedView = normalizeView(spec.view);
	if (pinnedView) overrides.push("view");
	const view: AvatarView = pinnedView ?? normalizeView(defaultStyle?.view) ?? (mode === "flat" ? "2d" : "3d");

	const pinnedEyeStyle = normalizeEyeStyle(spec.eyeStyle);
	if (pinnedEyeStyle) overrides.push("eyeStyle");
	const eyeStyle: AvatarEyeStyle =
		pinnedEyeStyle ??
		normalizeEyeStyle(defaultStyle?.eyeStyle) ??
		(mode === "flat"
			? pickWeighted(seed, `eye:${role}`, AVATAR_EYE_STYLES, (id) => (id === "capsule" ? 6 : id === "classic" ? 4 : 2))
			: pickWeighted(seed, `eye:${role}`, AVATAR_EYE_STYLES, (id) => (id === "classic" ? 5 : id === "capsule" ? 5 : 2)));

	const pinnedEyeTint = normalizeEyeTint(spec.eyeTint);
	if (pinnedEyeTint && pinnedEyeTint !== "auto") overrides.push("eyeTint");
	const eyeTint = pinnedEyeTint ?? "auto";

	const skinDef = SKIN_MAP[skin];
	const flatDef = (AVATAR_FLAT_COLORS as readonly string[]).includes(color)
		? FLAT_COLOR_MAP[color as FlatColorId]
		: undefined;
	const autoEye = mode === "flat" ? (flatDef?.eye ?? autoContrastEye(colorHex)) : skinDef.eyeColor;
	const resolvedEyeColor = eyeTint === "auto" ? autoEye : eyeTint;

	const hasKnockout = typeof spec.knockoutEyes === "boolean";
	if (hasKnockout) overrides.push("knockoutEyes");
	const knockoutEyes = hasKnockout ? Boolean(spec.knockoutEyes) : (defaultStyle?.knockoutEyes ?? false);

	const hasCrest = typeof spec.crest === "boolean";
	if (hasCrest) overrides.push("crest");
	const defaultCrest =
		defaultStyle?.crest !== undefined
			? defaultStyle.crest
			: role === "planner" || role === "lead"
				? true
				: role === "critic"
					? false
					: SHAPE_MAP[shape].defaultCrest;
	const crest = hasCrest ? Boolean(spec.crest) : defaultCrest;

	const hasExpr = typeof spec.expression === "string" && spec.expression.trim().length > 0;
	if (hasExpr) overrides.push("expression");
	const expression: ExpressionId = hasExpr ? normalizeExpression(spec.expression) : "idle";

	return {
		format: "avatar/2",
		version: 2,
		seed,
		role,
		name: botName(seed),
		shape,
		roundness,
		mode,
		color,
		colorHex,
		skin,
		view,
		eyeStyle,
		eyeTint,
		resolvedEyeColor,
		knockoutEyes,
		crest,
		expression,
		overrides,
	};
}

/** Serialize a `ResolvedAvatar` into a clean, compact `AvatarSpec` suitable for profile.yaml persistence. */
export function toProfileAvatarSpec(avatar: ResolvedAvatar): AvatarSpec {
	return {
		format: "avatar/2",
		version: 2,
		seed: avatar.seed,
		shape: avatar.shape,
		...(avatar.shape === "squircle" || avatar.roundness !== DEFAULT_ROUNDNESS ? { roundness: avatar.roundness } : {}),
		mode: avatar.mode,
		...(avatar.mode === "flat" ? { color: avatar.color } : { skin: avatar.skin }),
		view: avatar.view,
		eyeStyle: avatar.eyeStyle,
		...(avatar.eyeTint !== "auto" ? { eyeTint: avatar.eyeTint } : {}),
		...(avatar.knockoutEyes ? { knockoutEyes: true } : {}),
		crest: avatar.crest,
		...(avatar.expression !== "idle" ? { expression: avatar.expression } : {}),
	};
}

/** Return a new `ResolvedAvatar` with one Boop field updated and recorded in `overrides`. */
export function withAvatarTrait(avatar: ResolvedAvatar, key: string, value: string | number | boolean | null): ResolvedAvatar {
	const patch: Partial<AvatarSpec> = {};
	switch (key) {
		case "shape": patch.shape = normalizeShape(String(value)); break;
		case "roundness": patch.roundness = normalizeRoundness(Number(value)); break;
		case "mode": patch.mode = normalizeMode(String(value)); break;
		case "color":
		case "palette":
			patch.color = String(value);
			break;
		case "skin": patch.skin = normalizeSkin(String(value)); break;
		case "view": patch.view = normalizeView(String(value)); break;
		case "eyeStyle":
		case "eyes":
			patch.eyeStyle = normalizeEyeStyle(String(value));
			break;
		case "eyeTint": patch.eyeTint = value === null ? "auto" : String(value); break;
		case "knockoutEyes": patch.knockoutEyes = Boolean(value); break;
		case "crest": patch.crest = Boolean(value); break;
		case "expression": patch.expression = normalizeExpression(String(value)); break;
	}
	return resolveAvatar({
		format: "avatar/2",
		version: 2,
		seed: avatar.seed,
		role: avatar.role,
		shape: avatar.shape,
		roundness: avatar.roundness,
		mode: avatar.mode,
		color: avatar.color,
		skin: avatar.skin,
		view: avatar.view,
		eyeStyle: avatar.eyeStyle,
		eyeTint: avatar.eyeTint,
		knockoutEyes: avatar.knockoutEyes,
		crest: avatar.crest,
		expression: avatar.expression,
		...patch,
	});
}

/** Apply legacy moment overrides (`mood`, `pose`, `accessory`) cleanly to a `ResolvedAvatar`. */
export function withAvatarOverrides(avatar: ResolvedAvatar, overrides: Overrides = {}): ResolvedAvatar {
	let expression = avatar.expression;
	if (overrides.mood) expression = moodToExpression(overrides.mood);
	else if (overrides.pose === "cheer") expression = "celebrate";
	else if (overrides.accessory === "party") expression = "celebrate";
	if (expression === avatar.expression) return avatar;
	return { ...avatar, expression };
}

/** True when two resolved avatars read as visually distinct at a glance (different material/color, or different silhouette + eye style). */
export function avatarDistinct(a: ResolvedAvatar, b: ResolvedAvatar): boolean {
	if (a.mode !== b.mode) return true;
	const sameSurface = a.mode === "flat" ? a.color === b.color : a.skin === b.skin;
	if (!sameSurface) return true;
	return a.shape !== b.shape;
}

const TEAM_TRIES = 32;

/**
 * Resolve a team of avatars in spawn order so unpinned siblings are pairwise distinct
 * while preserving pinned profile avatars verbatim and never repainting earlier members.
 */
export function resolveTeamAvatars(
	members: readonly AvatarTeamMember[],
	defaultStyle?: DefaultAvatarStyle,
): ResolvedAvatar[] {
	const out: ResolvedAvatar[] = [];
	for (let idx = 0; idx < members.length; idx++) {
		const m = members[idx]!;
		const role = normalizeRole(m.role);
		if (m.avatar) {
			out.push(resolveAvatar({ ...m.avatar, role: m.avatar.role ?? role }, defaultStyle));
			continue;
		}
		let picked: ResolvedAvatar | null = null;
		for (let attempt = 0; attempt < TEAM_TRIES; attempt++) {
			const derivedSeed = attempt === 0 ? m.seed : `${m.seed}#${attempt}`;
			const cand = resolveAvatar({ format: "avatar/2", version: 2, seed: derivedSeed, role }, defaultStyle);
			if (out.every((prev) => avatarDistinct(cand, prev))) {
				picked = { ...cand, seed: m.seed, name: botName(m.seed) };
				break;
			}
		}
		out.push(picked ?? resolveAvatar({ format: "avatar/2", version: 2, seed: m.seed, role }, defaultStyle));
	}
	return out;
}

export const avatarTeam = resolveTeamAvatars;

/** Compute base eye positions, radii, and tilt for `classic` | `capsule` | `wide` eye styles. */
export function getEyeBaseSpec(eyeStyle: AvatarEyeStyle, geom: ShapeGeometry): EyeBaseSpec {
	const s = geom.spec.eyeScale || 1;
	const baseY = AVATAR_BASE_Y + (geom.spec.eyeY || 0);
	if (eyeStyle === "capsule") {
		const bias = geom.spec.capsuleBias;
		const rx = 9.4 * s;
		const ry = 27.0 * s;
		const sep = 42 * s;
		const axisRad = (-31 * Math.PI) / 180;
		const cx = AVATAR_CENTER + bias.dx;
		const cy = baseY + bias.dy;
		return {
			lx: cx - Math.cos(axisRad) * (sep / 2),
			ly: cy - Math.sin(axisRad) * (sep / 2),
			rxPos: cx + Math.cos(axisRad) * (sep / 2),
			ryPos: cy + Math.sin(axisRad) * (sep / 2),
			rx,
			ry,
			rot: bias.tilt,
		};
	}
	if (eyeStyle === "wide") {
		const sep = 62 * s;
		return {
			lx: AVATAR_CENTER - sep / 2,
			ly: baseY,
			rxPos: AVATAR_CENTER + sep / 2,
			ryPos: baseY,
			rx: 20.5 * s,
			ry: 28 * s,
			rot: 0,
		};
	}
	const sep = 66 * s;
	return {
		lx: AVATAR_CENTER - sep / 2,
		ly: baseY,
		rxPos: AVATAR_CENTER + sep / 2,
		ryPos: baseY,
		rx: 24 * s,
		ry: 26 * s,
		rot: 0,
	};
}

function renderEyeSvg(
	baseX: number,
	baseY: number,
	baseRot: number,
	eye: EyePose,
	rx: number,
	ry: number,
	lookX: number,
	lookY: number,
	fill: string,
	strokeColor: string,
	shadow?: { color: string; op: number } | null,
): string {
	const x = r2(baseX + lookX + eye.dx);
	const y = r2(baseY + lookY + eye.dy);
	const rot = r2(baseRot + eye.rot);
	const sx = r2(eye.sx);
	const sy = r2(eye.sy);
	const xform = `translate(${x} ${y}) rotate(${rot}) scale(${sx} ${sy})`;

	const drawShape = (f: string, sc: string) => {
		if (eye.mode === "happy") {
			const sw = rx < 15 ? 8.5 : 11;
			return `<path d="${buildHappyArcPath(Math.max(rx, 18))}" fill="none" stroke="${sc}" stroke-width="${sw}" stroke-linecap="round"/>`;
		}
		if (eye.mode === "x") {
			const s = Math.max(rx, 18) * 0.72;
			return `<path d="M ${r2(-s)} ${r2(-s)} L ${r2(s)} ${r2(s)} M ${r2(s)} ${r2(-s)} L ${r2(-s)} ${r2(s)}" fill="none" stroke="${sc}" stroke-width="9.5" stroke-linecap="round"/>`;
		}
		if (eye.mode === "spiral") {
			const r = Math.max(rx, 18) * 0.85;
			return `<path d="M 0 0 m ${r2(-r)} 0 a ${r2(r)} ${r2(r)} 0 1 0 ${r2(r * 2)} 0 a ${r2(r * 0.7)} ${r2(r * 0.7)} 0 1 0 ${r2(-r * 1.4)} 0 a ${r2(r * 0.35)} ${r2(r * 0.35)} 0 1 0 ${r2(r * 0.7)} 0" fill="none" stroke="${sc}" stroke-width="6.5" stroke-linecap="round"/>`;
		}
		if (eye.mode === "heart") {
			return `<path d="${buildHeartEyePath(Math.max(rx, 20) * 1.05)}" fill="${f}"/>`;
		}
		if (eye.mode === "star") {
			return `<path d="${buildStarEyePath(Math.max(rx, 20) * 1.15)}" fill="${f}"/>`;
		}
		return `<path d="${buildClippedEyePath(rx, ry, eye.top, eye.topTilt, eye.bot, eye.botTilt)}" fill="${f}"/>`;
	};

	const main = drawShape(fill, strokeColor);
	if (shadow) {
		const sh = drawShape(shadow.color, shadow.color);
		return `<g transform="${xform}"><g transform="translate(0 2.2)" opacity="${r2(shadow.op)}">${sh}</g>${main}</g>`;
	}
	return `<g transform="${xform}">${main}</g>`;
}

/**
 * Render any `AvatarSpec` or `ResolvedAvatar` into a self-contained, XSS-safe, zero-`feGaussianBlur` pure SVG string.
 * Supports flat 2D, 3D multi-slab enamel, and Moonstone translucent mineral optics with size-responsive LOD (`>= 40px` meniscus).
 */
export function renderAvatarSvg(
	input: AvatarSpec | ResolvedAvatar,
	options: RenderAvatarOptions = {},
): string {
	const avatar: ResolvedAvatar =
		"resolvedEyeColor" in input && input.format === "avatar/2" ? input : resolveAvatar(input);

	const rawSize = options.size ?? "full";
	const basePx = typeof rawSize === "number" ? rawSize : SIZE_PX[rawSize];
	if (!Number.isFinite(basePx) || basePx <= 0) throw new Error(`size must be positive, got ${rawSize}`);
	const scale = options.scale ?? 1;
	if (!Number.isFinite(scale) || scale <= 0) throw new Error(`scale must be positive, got ${scale}`);
	const pxSize = Math.round(basePx * scale);

	const appearance: AvatarAppearance = options.appearance === "dark" ? "dark" : "light";
	const geom = getShapeGeometry(avatar.shape, avatar.roundness);
	const eyeSpec = getEyeBaseSpec(avatar.eyeStyle, geom);

	const isFlat = avatar.mode === "flat";
	const is3D = avatar.view === "3d";
	const skin = SKIN_MAP[avatar.skin];
	const isTranslucent = !isFlat && skin.lightingModel === "translucent";
	const flatDef = (AVATAR_FLAT_COLORS as readonly string[]).includes(avatar.color)
		? FLAT_COLOR_MAP[avatar.color as FlatColorId]
		: undefined;
	const flatSide = flatDef?.side ?? darkenHex(avatar.colorHex, 0.66);

	const exprDef = EXPRESSION_MAP[avatar.expression];
	const evalTime = options.time !== undefined && Number.isFinite(options.time) ? options.time : exprDef.previewTime;
	const pose = evaluateExpression(avatar.expression, evalTime, 0);

	const yaw = clamp((options.yaw ?? 0) + pose.yawAdd, -20, 20);
	const pitch = clamp((options.pitch ?? 0) + pose.pitchAdd, -14, 14);
	const lookX = clamp((options.lookX ?? 0) + pose.eyeDx, -22, 22);
	const lookY = clamp((options.lookY ?? 0) + pose.eyeDy, -16, 16);

	// Deterministic non-colliding defs prefix
	const uid =
		options.uid ??
		`cb${hkey(
			avatar.seed,
			avatar.role,
			avatar.shape,
			avatar.roundness,
			avatar.mode,
			avatar.color,
			avatar.skin,
			avatar.view,
			avatar.eyeStyle,
			avatar.eyeTint,
			avatar.knockoutEyes ? 1 : 0,
			avatar.crest ? 1 : 0,
			avatar.expression,
			appearance,
			pxSize,
			r2(yaw),
			r2(pitch),
			r2(evalTime),
		).toString(36)}`;

	const defs: string[] = [];
	defs.push(`<path id="${uid}-sh" d="${geom.d}"/>`);
	defs.push(`<clipPath id="${uid}-clip"><use href="#${uid}-sh"/></clipPath>`);

	const sideCols: readonly [string, string, string] = isFlat
		? [flatSide, flatSide, flatSide]
		: skin.sideColors;

	// Body base gradient (light vs dark mineral calibration)
	const activeBaseGrad = !isFlat && appearance === "dark" && skin.darkBaseGrad ? skin.darkBaseGrad : skin.baseGrad;
	if (!isFlat) {
		const [gx1, gy1, gx2, gy2] = skin.gradDir;
		const stops = activeBaseGrad
			.map(([off, col]) => `<stop offset="${Math.round(off * 100)}%" stop-color="${col}"/>`)
			.join("");
		defs.push(`<linearGradient id="${uid}-base" x1="${gx1}" y1="${gy1}" x2="${gx2}" y2="${gy2}">${stops}</linearGradient>`);
	}

	// Eye fill (optional 2-stop vertical gradient for translucent/mineral skins when eyeTint === "auto")
	const useEyeGrad = !avatar.knockoutEyes && !isFlat && avatar.eyeTint === "auto" && Boolean(skin.eyeGrad);
	if (useEyeGrad && skin.eyeGrad) {
		defs.push(
			`<linearGradient id="${uid}-eyeG" x1="0" y1="0" x2="0" y2="1">` +
				`<stop offset="0%" stop-color="${skin.eyeGrad[0]}"/>` +
				`<stop offset="100%" stop-color="${skin.eyeGrad[1]}"/>` +
				`</linearGradient>`,
		);
	}
	const eyeFill = avatar.knockoutEyes ? "#000000" : useEyeGrad ? `url(#${uid}-eyeG)` : avatar.resolvedEyeColor;
	const eyeStroke = avatar.knockoutEyes ? "#000000" : avatar.resolvedEyeColor;
	const eyeShadow =
		!avatar.knockoutEyes && !isFlat && avatar.eyeTint === "auto" && skin.eyeShadow && pxSize >= 24
			? skin.eyeShadow
			: null;

	// Shading layers: either Moonstone Translucent Mineral optics OR tactile Enamel crescent + bevel
	let shadingMarkup = "";
	const rimTop = isFlat ? "rgba(255,255,255,0.45)" : skin.rimTop;
	const rimBot = isFlat ? "rgba(0,0,0,0.22)" : skin.rimBot;

	if (isTranslucent) {
		const skinExtra = compileSkinSvgLayers(skin, uid, geom.d, pxSize);
		if (skinExtra.defs) defs.push(skinExtra.defs);

		const layers: string[] = [];
		if (skinExtra.overlay) layers.push(skinExtra.overlay);

		// 1. Lower transmitted caustic (6-stop analytic Gaussian, plus-lighter + optional screen pass)
		if (skin.caustic) {
			const c = skin.caustic;
			defs.push(
				`<radialGradient id="${uid}-cau" cx="50%" cy="50%" r="50%">` +
					buildGaussianStopsSvg(c.color, 1) +
					`</radialGradient>`,
			);
			const cx = r2(c.cx + yaw * 0.7);
			const cy = r2(c.cy - pitch * 0.55);
			const addOp = appearance === "dark" && c.addOp < 0.7 ? r2(c.addOp * 0.85) : r2(c.addOp);
			layers.push(
				`<ellipse cx="${cx}" cy="${cy}" rx="${c.rx}" ry="${c.ry}" fill="url(#${uid}-cau)" opacity="${addOp}" style="mix-blend-mode:plus-lighter"/>`,
			);
			if (c.screenOp > 0) {
				const scrOp = appearance === "dark" ? r2(c.screenOp * 0.9) : r2(c.screenOp);
				layers.push(
					`<ellipse cx="${cx}" cy="${cy}" rx="${c.rx}" ry="${c.ry}" fill="url(#${uid}-cau)" opacity="${scrOp}" style="mix-blend-mode:screen"/>`,
				);
			}
		}

		// 2. Soft overhead zenith wash (6-stop analytic Gaussian, plus-lighter)
		if (skin.zenith) {
			defs.push(
				`<radialGradient id="${uid}-zen" cx="50%" cy="50%" r="50%">` +
					buildGaussianStopsSvg(skin.zenith.color, 1) +
					`</radialGradient>`,
			);
			const zx = r2(AVATAR_CENTER + yaw * 0.5);
			const zy = r2(48 - pitch * 0.35);
			layers.push(
				`<ellipse cx="${zx}" cy="${zy}" rx="62" ry="32.2" fill="url(#${uid}-zen)" opacity="${r2(skin.zenith.op)}" style="mix-blend-mode:plus-lighter"/>`,
			);
		}

		// 3. 8-ring concentric additive inner Fresnel rim in cross-spectrum hue (zero black inner shadow)
		if (skin.fresnel) {
			defs.push(
				`<linearGradient id="${uid}-fr" x1="0" y1="0" x2="1" y2="1">` +
					`<stop offset="0%" stop-color="${skin.fresnel.color}" stop-opacity="1"/>` +
					`<stop offset="100%" stop-color="${skin.fresnel.color}" stop-opacity="0.25"/>` +
					`</linearGradient>`,
			);
			const rings = FRESNEL_RINGS.map(
				([w, op]) =>
					`<use href="#${uid}-sh" fill="none" stroke="url(#${uid}-fr)" stroke-width="${w}" opacity="${op}"/>`,
			).join("");
			layers.push(`<g opacity="${r2(skin.fresnel.op)}" style="mix-blend-mode:plus-lighter">${rings}</g>`);
		}

		// 4. Size-responsive offset hairline glass meniscus (ONLY when rendered >= 40px so 14-32px icons stay razor sharp!)
		if (skin.meniscus && pxSize >= MENISCUS_MIN_SIZE) {
			const topOp = appearance === "dark" ? skin.meniscus.darkTopOp : skin.meniscus.lightTopOp;
			defs.push(
				`<mask id="${uid}-menM" maskUnits="userSpaceOnUse" x="0" y="0" width="240" height="240" style="mask-type:luminance">` +
					`<rect x="0" y="0" width="240" height="240" fill="#000000"/>` +
					`<use href="#${uid}-sh" fill="none" stroke="#FFFFFF" stroke-width="10" opacity="0.45"/>` +
					`<use href="#${uid}-sh" fill="none" stroke="#FFFFFF" stroke-width="8.5" opacity="1"/>` +
					`<use href="#${uid}-sh" fill="none" stroke="#000000" stroke-width="3.3" opacity="1"/>` +
					`</mask>`,
			);
			defs.push(
				`<linearGradient id="${uid}-menG" x1="0" y1="0" x2="0" y2="1">` +
					`<stop offset="0%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp)}"/>` +
					`<stop offset="18%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp * 0.08)}"/>` +
					`<stop offset="50%" stop-color="${skin.meniscus.color}" stop-opacity="0"/>` +
					`<stop offset="82%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp * 0.08)}"/>` +
					`<stop offset="94%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp * 0.38)}"/>` +
					`<stop offset="100%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp * 0.65)}"/>` +
					`</linearGradient>`,
			);
			layers.push(
				`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-menG)" mask="url(#${uid}-menM)" style="mix-blend-mode:plus-lighter"/>`,
			);
		}

		shadingMarkup = `<g clip-path="url(#${uid}-clip)" style="isolation:isolate">${layers.join("")}</g>`;
	} else if (!isFlat || is3D) {
		const glossOp = isFlat ? 0.24 : skin.glossOpacity;
		const bounceCol = isFlat ? "rgba(255,255,255,0.18)" : skin.bounceColor;
		defs.push(
			`<linearGradient id="${uid}-gl" x1="0" y1="0" x2="0" y2="1">` +
				`<stop offset="0%" stop-color="#FFFFFF" stop-opacity="${r2(glossOp)}"/>` +
				`<stop offset="55%" stop-color="#FFFFFF" stop-opacity="${r2(glossOp * 0.25)}"/>` +
				`<stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>` +
				`</linearGradient>`,
		);
		defs.push(
			`<linearGradient id="${uid}-bn" x1="0" y1="1" x2="0" y2="0">` +
				`<stop offset="0%" stop-color="${bounceCol}"/>` +
				`<stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>` +
				`</linearGradient>`,
		);
		defs.push(
			`<linearGradient id="${uid}-rm" x1="0" y1="0" x2="0" y2="1">` +
				`<stop offset="0%" stop-color="${rimTop}"/>` +
				`<stop offset="48%" stop-color="rgba(255,255,255,0.08)"/>` +
				`<stop offset="100%" stop-color="${rimBot}"/>` +
				`</linearGradient>`,
		);
		defs.push(
			`<mask id="${uid}-cm" maskUnits="userSpaceOnUse" x="0" y="0" width="240" height="240">` +
				`<rect x="0" y="0" width="240" height="240" fill="black"/>` +
				`<use href="#${uid}-sh" transform="translate(120 126) scale(0.935) translate(-120 -126)" fill="white"/>` +
				`<use href="#${uid}-sh" transform="translate(120 144) scale(0.925) translate(-120 -126)" fill="black"/>` +
				`</mask>`,
		);

		let skinOverlay = "";
		if (!isFlat) {
			const skinExtra = compileSkinSvgLayers(skin, uid, geom.d, pxSize);
			if (skinExtra.defs) defs.push(skinExtra.defs);
			skinOverlay = skinExtra.overlay;
		}

		const specTx = r2(yaw * 0.55);
		const specTy = r2(-pitch * 0.45);
		const specTransform = specTx !== 0 || specTy !== 0 ? ` transform="translate(${specTx} ${specTy})"` : "";

		shadingMarkup =
			`<g clip-path="url(#${uid}-clip)">` +
			skinOverlay +
			`<use href="#${uid}-sh" fill="none" stroke="rgba(0,0,0,${isFlat ? "0.16" : "0.28"})" stroke-width="14"/>` +
			`<rect x="0" y="135" width="240" height="105" fill="url(#${uid}-bn)" opacity="${isFlat ? "0.35" : "0.85"}"/>` +
			`<g${specTransform} mask="url(#${uid}-cm)"><rect x="0" y="0" width="240" height="135" fill="url(#${uid}-gl)"/></g>` +
			`<use href="#${uid}-sh" fill="none" stroke="url(#${uid}-rm)" stroke-width="${isFlat ? "2.4" : "3.2"}"/>` +
			`</g>`;
	}

	// 3D multi-slab depth extrusion
	const slabCount = is3D ? (options.lite || pxSize <= 24 ? 5 : geom.spec.slabCount) : 0;
	let slabsMarkup = "";
	if (slabCount > 0) {
		const maxX = -yaw * 0.58;
		const maxY = 5.5 + pitch * 0.44;
		const parts: string[] = [];
		for (let i = slabCount; i >= 1; i--) {
			const frac = i / slabCount;
			const fill = frac > 0.72 ? sideCols[2] : frac > 0.34 ? sideCols[1] : sideCols[0];
			const sc = r2(1 - frac * 0.018);
			const ox = r2(AVATAR_CENTER + maxX * frac);
			const oy = r2(AVATAR_BASE_Y + maxY * frac);
			parts.push(`<use href="#${uid}-sh" fill="${fill}" transform="translate(${ox} ${oy}) scale(${sc} ${sc}) translate(-120 -126)"/>`);
		}
		slabsMarkup = `<g>${parts.join("")}</g>`;
	}

	// Eyes or special overlay
	const parallaxX = is3D ? yaw * 0.65 : 0;
	const parallaxY = is3D ? -pitch * 0.55 : 0;
	const ex = lookX * 0.8 + parallaxX;
	const ey = lookY * 0.75 + parallaxY;

	const eyesInner = pose.special
		? `<g transform="translate(${r2(ex * 0.6)} ${r2(ey * 0.6)})">${renderSpecialOverlaySvg(pose.special, pose.specialPhase, eyeFill, eyeStroke, eyeSpec)}</g>`
		: renderEyeSvg(eyeSpec.lx, eyeSpec.ly, eyeSpec.rot, pose.L, eyeSpec.rx, eyeSpec.ry, ex, ey, eyeFill, eyeStroke, eyeShadow) +
			renderEyeSvg(eyeSpec.rxPos, eyeSpec.ryPos, eyeSpec.rot, pose.R, eyeSpec.rx, eyeSpec.ry, ex, ey, eyeFill, eyeStroke, eyeShadow);

	if (avatar.knockoutEyes) {
		defs.push(
			`<mask id="${uid}-ko" maskUnits="userSpaceOnUse" x="-40" y="-40" width="320" height="320" style="mask-type:luminance">` +
				`<rect x="-40" y="-40" width="320" height="320" fill="#FFFFFF"/>` +
				`<g>${eyesInner}</g>` +
				`</mask>`,
		);
	}

	// Optional Capcomd floating capsule crest pip
	const headFill = isFlat ? avatar.colorHex : `url(#${uid}-base)`;
	let pipMarkup = "";
	if (avatar.crest) {
		const px = r2(AVATAR_CENTER + pose.pipX + yaw * 0.45);
		const py = r2(geom.pipY + pose.pipY - pitch * 0.25);
		const pr = r2(pose.pipRot + yaw * 0.35);
		const rotStr = pr !== 0 ? ` rotate(${pr})` : "";
		pipMarkup =
			`<g transform="translate(${px} ${py})${rotStr}">` +
			(is3D ? `<rect x="-17" y="-4" width="34" height="14" rx="7" fill="${sideCols[1]}"/>` : "") +
			`<rect x="-17" y="-7" width="34" height="14" rx="7" fill="${headFill}"/>` +
			(!isFlat || is3D
				? `<rect x="-15.5" y="-5.5" width="31" height="11" rx="5.5" fill="none" stroke="${rimTop}" stroke-width="1.9" opacity="0.92"/>`
				: "") +
			`</g>`;
	}

	// Chromatic caustic ground halo (6-stop analytic Gaussian radial, zero feGaussianBlur!)
	let shadowMarkup = "";
	if (is3D && options.groundShadow) {
		const haloHex = isFlat ? avatar.colorHex : (skin.haloColor ?? skin.sideColors[1]);
		const haloOp =
			appearance === "dark"
				? (skin.haloDarkOp ?? (isTranslucent ? 0.58 : 0.42))
				: (skin.haloLightOp ?? (isTranslucent ? 0.22 : 0.24));
		defs.push(
			`<radialGradient id="${uid}-halo" cx="50%" cy="50%" r="50%">` +
				buildGaussianStopsSvg(haloHex, haloOp) +
				`</radialGradient>`,
		);
		const shScale = 1 - clamp(-pose.headY / 80, -0.15, 0.25);
		const shCx = r2(AVATAR_CENTER + pose.headX * 0.6);
		const shRx = r2(66 * shScale * pose.headSx);
		shadowMarkup = `<ellipse cx="${shCx}" cy="222" rx="${shRx}" ry="12" fill="url(#${uid}-halo)"/>`;
	}

	// Head transform
	const hRot = r2(pose.headRot + yaw * 0.22);
	const hx = r2(AVATAR_CENTER + pose.headX);
	const hy = r2(AVATAR_CENTER + pose.headY);
	const hsx = r2(pose.headSx);
	const hsy = r2(pose.headSy);
	const needsHeadXform = pose.headX !== 0 || pose.headY !== 0 || hRot !== 0 || hsx !== 1 || hsy !== 1;
	const headAttr = needsHeadXform
		? ` transform="translate(${hx} ${hy}) rotate(${hRot}) scale(${hsx} ${hsy}) translate(-120 -120)"`
		: "";

	const bgMarkup =
		options.bgColor && HEX_RE.test(options.bgColor)
			? `<rect width="${AVATAR_VIEWBOX}" height="${AVATAR_VIEWBOX}" fill="${options.bgColor}"/>`
			: "";

	const a11y = options.decorative
		? ` aria-hidden="true"`
		: ` role="img" aria-label="${escXml(options.label ?? `${avatar.name}, ${avatar.role}`)}"`;

	const faceGroup =
		`<g${avatar.knockoutEyes ? ` mask="url(#${uid}-ko)"` : ""}>` +
		`<use href="#${uid}-sh" fill="${headFill}"/>` +
		shadingMarkup +
		`</g>`;

	const visibleEyes = !avatar.knockoutEyes
		? `<g clip-path="url(#${uid}-clip)">${eyesInner}</g>`
		: "";

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${AVATAR_VIEWBOX} ${AVATAR_VIEWBOX}" width="${pxSize}" height="${pxSize}"${a11y}>` +
		`<defs>${defs.join("")}</defs>` +
		bgMarkup +
		shadowMarkup +
		`<g${headAttr}>${pipMarkup}${slabsMarkup}${faceGroup}${visibleEyes}</g>` +
		`</svg>`
	);
}

/** Alias for `renderAvatarSvg` accepting either `{ avatar, ...options }` or `(spec, options)`. */
export interface AvatarSvgInput extends RenderAvatarOptions {
	avatar: AvatarSpec | ResolvedAvatar;
}

export function avatarSvg(input: AvatarSvgInput): string {
	const { avatar, ...opts } = input;
	return renderAvatarSvg(avatar, opts);
}

/** Convenience alias matching the Wave 1 API spec (`avatarToSvg(spec, opts?)`). */
export function avatarToSvg(spec: AvatarSpec | ResolvedAvatar, options?: RenderAvatarOptions): string {
	return renderAvatarSvg(spec, options);
}

/** Legacy `botSvg` input shape — now renders the unified Boop-style SVG! */
export interface BoopBotSvgInput extends RenderAvatarOptions {
	seed: string;
	role?: string | null;
	mood?: Overrides["mood"];
	pose?: Overrides["pose"];
	accessory?: Overrides["accessory"];
	avatar?: AvatarSpec | ResolvedAvatar | null;
}

/**
 * Legacy-compatible `botSvg(input)` entrypoint, upgraded to render the unified Boop-style SVG.
 * Keeps `seed`, `role`, `size`, `scale`, `label`, `decorative`, and `mood` working seamlessly.
 */
export function botSvg(input: BoopBotSvgInput): string {
	const { seed, role, mood, pose, accessory, avatar, ...opts } = input;
	if (opts.scale !== undefined && (!Number.isFinite(opts.scale) || opts.scale <= 0)) {
		throw new Error(`scale must be positive, got ${opts.scale}`);
	}
	let resolved = avatar
		? ("resolvedEyeColor" in avatar && avatar.format === "avatar/2"
			? avatar
			: resolveAvatar({ ...avatar, role: avatar.role ?? normalizeRole(role) }))
		: resolveAvatar({ format: "avatar/2", version: 2, seed, role: normalizeRole(role) });
	if (mood || pose || accessory) {
		resolved = withAvatarOverrides(resolved, { mood, pose, accessory });
	}
	return renderAvatarSvg(resolved, opts);
}
