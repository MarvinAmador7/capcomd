// Avatar Engine v2: deterministic resolver, v1 migration, collection switching, moments, team distinctness,
// and declarative AvatarScene IR compilation for all 4 collections (Pixel, Sculpted, Geometric, Aura).
import { CATALOG } from "./catalog";
import { botGrid, botName, botTraits, normalizeRole, rendezvous, withOverrides, withPart, type Overrides } from "./engine";
import { h32, hkey } from "./hash";
import type { BotTraits, Catalog, Role, Size, Slot } from "./types";
import { CATALOG_V2 } from "./v2-catalog";
import {
	BACKDROPS, COLLECTIONS, SURFACE_FINISHES, SURFACE_TEXTURES, TEXTURE_INTENSITIES,
	type AvatarFill, type AvatarPaletteColors, type AvatarScene, type AvatarShape, type AvatarSpec,
	type BackdropStyle, type CatalogV2, type ClipShape, type CollectionId, type DefaultAvatarStyle,
	type ResolvedAvatar, type ResolvedSurface, type SurfaceFinish, type SurfaceSpec, type SurfaceTexture,
	type TextureIntensity, type V2PartOption,
} from "./v2-types";

const isIn = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

export function normalizeCollection(c?: string | null): CollectionId {
	return isIn(COLLECTIONS, c) ? c : "pixel";
}

export function normalizeSurface(collection: CollectionId, s?: Partial<SurfaceSpec> | null, catalog: CatalogV2 = CATALOG_V2): ResolvedSurface {
	const def = catalog.collections[collection].defaultSurface;
	return {
		finish: isIn(SURFACE_FINISHES, s?.finish) ? s!.finish : def.finish,
		texture: isIn(SURFACE_TEXTURES, s?.texture) ? s!.texture : def.texture,
		textureIntensity: isIn(TEXTURE_INTENSITIES, s?.textureIntensity) ? s!.textureIntensity : def.textureIntensity,
		backdrop: isIn(BACKDROPS, s?.backdrop) ? s!.backdrop : def.backdrop,
	};
}

/** Validate and normalize an untrusted `identity.avatar` object (v1 `{ seed }` or v2 `{ version: 2, seed, collection, ... }`). */
export function parseProfileAvatar(raw: unknown, catalog: CatalogV2 = CATALOG_V2): AvatarSpec | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const o = raw as Record<string, unknown>;
	if (typeof o.seed !== "string" || !o.seed.trim()) return null;
	const collection = normalizeCollection(typeof o.collection === "string" ? o.collection : "pixel");
	const palette = typeof o.palette === "string" && catalog.palettes.some((p) => p.id === o.palette) ? o.palette : undefined;
	let surface: Partial<SurfaceSpec> | undefined;
	if (o.surface && typeof o.surface === "object" && !Array.isArray(o.surface)) {
		const so = o.surface as Record<string, unknown>;
		const next: Partial<SurfaceSpec> = {};
		if (isIn(SURFACE_FINISHES, so.finish)) next.finish = so.finish;
		if (isIn(SURFACE_TEXTURES, so.texture)) next.texture = so.texture;
		if (isIn(TEXTURE_INTENSITIES, so.textureIntensity)) next.textureIntensity = so.textureIntensity;
		if (isIn(BACKDROPS, so.backdrop)) next.backdrop = so.backdrop;
		if (Object.keys(next).length) surface = next;
	}
	let traits: Record<string, string> | undefined;
	if (o.traits && typeof o.traits === "object" && !Array.isArray(o.traits)) {
		const slotMap = new Map(catalog.collections[collection].slots.map((s) => [s.id, new Set(s.parts.map((p) => p.id))]));
		const next: Record<string, string> = {};
		for (const [k, v] of Object.entries(o.traits as Record<string, unknown>)) {
			if (typeof v === "string" && slotMap.get(k)?.has(v)) next[k] = v;
		}
		if (Object.keys(next).length) traits = next;
	}
	const isV2 = o.version === 2 || o.collection !== undefined || palette !== undefined || surface !== undefined || traits !== undefined;
	return {
		format: "avatar/2",
		version: isV2 ? 2 : 1,
		collection,
		seed: o.seed,
		...(palette ? { palette } : {}),
		...(surface ? { surface } : {}),
		...(traits ? { traits } : {}),
	};
}

/** Migrate a v1 `{ seed, role?, traits? }` input into an exact-parity v2 `AvatarSpec`. */
export function migrateV1ToV2(input: { seed: string; role?: string | null; traits?: Partial<BotTraits> }): AvatarSpec {
	const role = normalizeRole(input.role ?? input.traits?.role);
	const traits: Record<string, string> = {};
	if (input.traits) {
		for (const slot of CATALOG_V2.collections.pixel.slots) {
			const val = (input.traits as Record<string, unknown>)[slot.id];
			if (typeof val === "string") traits[slot.id] = val;
		}
	}
	return {
		format: "avatar/2",
		version: 1,
		collection: "pixel",
		seed: input.seed,
		role,
		...(input.traits?.palette ? { palette: input.traits.palette } : {}),
		surface: CATALOG_V2.collections.pixel.defaultSurface,
		...(Object.keys(traits).length ? { traits } : {}),
	};
}

function v2Weight(p: V2PartOption, role: Role): number {
	return p.roles?.[role] ?? p.weight ?? 4;
}

function pickPalette(seed: string, role: Role, collection: CollectionId, catalog: CatalogV2): string {
	// Pixel uses v1's exact 7 palettes via v1 rendezvous so pixel bots keep 100% v1 identity.
	if (collection === "pixel") return botTraits(seed, role).palette;
	const cands = catalog.palettes.filter((p) => v2Weight(p, role) > 0);
	const idx = rendezvous(seed, `${collection}:palette`, cands.map((p) => ({ id: p.id, w: v2Weight(p, role) })));
	return cands[idx]!.id;
}

export function paletteColors(id: string, catalog: CatalogV2 = CATALOG_V2): AvatarPaletteColors {
	return (catalog.palettes.find((p) => p.id === id) ?? catalog.palettes[0]!).colors;
}

/** Resolve any `AvatarSpec` into a complete, deterministic `ResolvedAvatar`. */
export function resolveAvatar(spec: AvatarSpec, catalog: CatalogV2 = CATALOG_V2): ResolvedAvatar {
	const collection = normalizeCollection(spec.collection);
	const role = normalizeRole(spec.role);
	const name = botName(spec.seed);
	const surface = normalizeSurface(collection, spec.surface, catalog);
	const validPalette = spec.palette && catalog.palettes.some((p) => p.id === spec.palette) ? spec.palette : undefined;
	const palette = validPalette ?? pickPalette(spec.seed, role, collection, catalog);
	const overrides: string[] = [];
	if (validPalette) overrides.push("palette");

	if (collection === "pixel") {
		let base = botTraits(spec.seed, role);
		if (validPalette && CATALOG.slots.palette.some((p) => p.id === validPalette)) {
			base = withPart(base, "palette", validPalette);
		}
		if (spec.traits) {
			for (const slot of catalog.collections.pixel.slots) {
				const want = spec.traits[slot.id];
				if (want && slot.parts.some((p) => p.id === want)) {
					base = withPart(base, slot.id as Exclude<Slot, "name">, want);
					overrides.push(slot.id);
				}
			}
		}
		const traits: Record<string, string> = {};
		for (const slot of catalog.collections.pixel.slots) {
			traits[slot.id] = (base as unknown as Record<string, string>)[slot.id]!;
		}
		return { format: "avatar/2", collection, seed: spec.seed, role, name, palette, surface, traits, overrides };
	}

	const colDef = catalog.collections[collection];
	const traits: Record<string, string> = {};
	for (const slot of colDef.slots) {
		const want = spec.traits?.[slot.id];
		if (want && slot.parts.some((p) => p.id === want)) {
			traits[slot.id] = want;
			overrides.push(slot.id);
		} else {
			const cands = slot.parts.filter((p) => v2Weight(p, role) > 0);
			const list = cands.length ? cands : slot.parts;
			const picked = list[rendezvous(spec.seed, `${collection}:${slot.id}`, list.map((p) => ({ id: p.id, w: Math.max(1, v2Weight(p, role)) })))]!;
			traits[slot.id] = picked.id;
		}
	}
	return { format: "avatar/2", collection, seed: spec.seed, role, name, palette, surface, traits, overrides };
}

/** Swap a single trait slot on a `ResolvedAvatar` (keeping compatibility for pixel). */
export function withAvatarTrait(avatar: ResolvedAvatar, slot: string, id: string, catalog: CatalogV2 = CATALOG_V2): ResolvedAvatar {
	const overrides = new Set(avatar.overrides);
	if (slot === "palette") {
		if (!catalog.palettes.some((p) => p.id === id)) throw new Error(`bot-avatar: unknown palette "${id}"`);
		overrides.add("palette");
		return resolveAvatar({
			format: "avatar/2", collection: avatar.collection, seed: avatar.seed, role: avatar.role,
			palette: id, surface: avatar.surface, traits: pickOverrides(avatar.traits, overrides),
		}, catalog);
	}
	const colDef = catalog.collections[avatar.collection];
	const slotDef = colDef.slots.find((s) => s.id === slot);
	if (!slotDef || !slotDef.parts.some((p) => p.id === id)) throw new Error(`bot-avatar: unknown ${avatar.collection}.${slot} "${id}"`);
	const nextTraits = { ...avatar.traits, [slot]: id };
	overrides.add(slot);
	if (avatar.collection === "pixel") {
		const bt = pixelTraitsOf(avatar);
		const patched = withPart(bt, slot as Exclude<Slot, "name">, id);
		const synced: Record<string, string> = {};
		for (const s of colDef.slots) synced[s.id] = (patched as unknown as Record<string, string>)[s.id]!;
		return { ...avatar, traits: synced, overrides: [...overrides] };
	}
	return { ...avatar, traits: nextTraits, overrides: [...overrides] };
}

function pickOverrides(traits: Record<string, string>, overrides: Set<string>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const k of overrides) if (k !== "palette" && traits[k] !== undefined) out[k] = traits[k]!;
	return out;
}

/** Switch collection while preserving seed, role, palette override, explicit surface choices, and optional remembered traits. */
export function switchCollection(
	avatar: ResolvedAvatar,
	nextCollection: CollectionId,
	rememberedTraits?: Record<string, string>,
	catalog: CatalogV2 = CATALOG_V2,
): ResolvedAvatar {
	if (avatar.collection === nextCollection) return avatar;
	const prevDefault = catalog.collections[avatar.collection].defaultSurface;
	const onPrevDefault =
		avatar.surface.finish === prevDefault.finish &&
		avatar.surface.texture === prevDefault.texture &&
		avatar.surface.textureIntensity === prevDefault.textureIntensity &&
		avatar.surface.backdrop === prevDefault.backdrop;
	const nextSurface = onPrevDefault ? catalog.collections[nextCollection].defaultSurface : avatar.surface;
	return resolveAvatar({
		format: "avatar/2",
		collection: nextCollection,
		seed: avatar.seed,
		role: avatar.role,
		...(avatar.overrides.includes("palette") ? { palette: avatar.palette } : {}),
		surface: nextSurface,
		...(rememberedTraits ? { traits: rememberedTraits } : {}),
	}, catalog);
}

/** Convert a pixel `ResolvedAvatar` back into v1 `BotTraits` (always using a valid v1 palette id for slot compatibility). */
export function pixelTraitsOf(avatar: ResolvedAvatar): BotTraits {
	const v1Pal = CATALOG.slots.palette.some((p) => p.id === avatar.palette) ? avatar.palette : "orange";
	const base = botTraits(avatar.seed, avatar.role);
	return {
		...base,
		palette: v1Pal,
		antenna: avatar.traits.antenna ?? base.antenna,
		accessory: avatar.traits.accessory ?? base.accessory,
		head: avatar.traits.head ?? base.head,
		ears: avatar.traits.ears ?? base.ears,
		screen: avatar.traits.screen ?? base.screen,
		eyes: avatar.traits.eyes ?? base.eyes,
		mouth: avatar.traits.mouth ?? base.mouth,
		blush: avatar.traits.blush ?? base.blush,
		torso: avatar.traits.torso ?? base.torso,
		plate: avatar.traits.plate ?? base.plate,
		pose: avatar.traits.pose ?? base.pose,
		legs: avatar.traits.legs ?? base.legs,
		dither: avatar.traits.dither ?? base.dither,
	};
}

/** Apply moment overrides (mood, pose, party accessory) consistently across all 4 collections. */
export function withAvatarOverrides(avatar: ResolvedAvatar, o: Overrides = {}, catalog: CatalogV2 = CATALOG_V2): ResolvedAvatar {
	if (!o.mood && !o.pose && !o.accessory) return avatar;
	if (avatar.collection === "pixel") {
		const patched = withOverrides(pixelTraitsOf(avatar), o);
		const traits: Record<string, string> = {};
		for (const s of catalog.collections.pixel.slots) traits[s.id] = (patched as unknown as Record<string, string>)[s.id]!;
		return { ...avatar, traits };
	}
	const traits = { ...avatar.traits };
	if (avatar.collection === "sculpted") {
		if (o.mood === "happy") { traits.eyes = "happy-arcs"; traits.mouth = "grin"; }
		else if (o.mood === "sleepy") { traits.eyes = "sleepy"; traits.mouth = "line"; }
		else if (o.mood === "oops") { traits.eyes = "ring-optic"; traits.mouth = "minimal"; }
		else if (o.mood === "love") { traits.eyes = "stars"; traits.mouth = "smile"; }
		if (o.pose && catalog.collections.sculpted.slots.find((s) => s.id === "pose")?.parts.some((p) => p.id === o.pose)) {
			traits.pose = o.pose;
		}
		if (o.accessory === "party" && traits.topper !== "crown" && traits.topper !== "flag") {
			traits.topper = "halo";
		}
	} else if (avatar.collection === "geometric") {
		if (o.mood === "happy" || o.mood === "love") traits.core = "prism";
		else if (o.mood === "sleepy") traits.core = "dot";
		else if (o.mood === "oops") traits.core = "crosshair";
		if (o.accessory === "party") traits.orbit = "satellites";
	} else if (avatar.collection === "aura") {
		if (o.mood === "happy" || o.mood === "love") traits.core = "spark";
		else if (o.mood === "sleepy") traits.core = "pure";
		else if (o.mood === "oops") traits.core = "pulse-ring";
		if (o.accessory === "party" && traits.accent !== "halo" && traits.accent !== "beacon") traits.accent = "orbit-dot";
	}
	return { ...avatar, traits };
}

/** Whether two avatars read as distinct siblings at a glance. */
export function avatarDistinct(a: ResolvedAvatar, b: ResolvedAvatar): boolean {
	if (a.name === b.name) return false;
	if (a.collection !== b.collection) return true;
	const keys = Object.keys(a.traits);
	const diffs = keys.filter((k) => a.traits[k] !== b.traits[k]).length;
	return a.palette !== b.palette ? diffs >= 1 : diffs >= 3;
}

export interface AvatarTeamMember {
	seed: string;
	role?: string | null;
	/** Optional pinned v2 avatar (e.g. from profile.yaml `identity.avatar`). */
	avatar?: AvatarSpec | null;
}

/**
 * Resolve a team of agents in spawn order: pinned profile avatars are respected verbatim; unpinned agents use
 * `defaultStyle` (or pixel) and stay pairwise distinct via `#k` variant seeds without repainting earlier siblings.
 */
export function avatarTeam(
	members: AvatarTeamMember[],
	defaultStyle?: DefaultAvatarStyle | null,
	catalog: CatalogV2 = CATALOG_V2,
): ResolvedAvatar[] {
	const defCol = normalizeCollection(defaultStyle?.collection ?? "pixel");
	const out: ResolvedAvatar[] = [];
	for (const m of members) {
		if (m.avatar && (m.avatar.version === 2 || m.avatar.collection !== "pixel" || m.avatar.palette || m.avatar.surface || m.avatar.traits)) {
			out.push(resolveAvatar({ ...m.avatar, role: normalizeRole(m.role ?? m.avatar.role) }, catalog));
			continue;
		}
		const seed = m.avatar?.seed ?? m.seed;
		let pick: ResolvedAvatar | null = null;
		for (let k = 0; k < 16 && !pick; k++) {
			const cand = resolveAvatar({
				format: "avatar/2",
				collection: defCol,
				seed: k ? `${seed}#${k}` : seed,
				role: normalizeRole(m.role),
				...(defaultStyle?.surface ? { surface: defaultStyle.surface } : {}),
			}, catalog);
			if (out.every((o) => avatarDistinct(o, cand))) pick = { ...cand, seed };
		}
		out.push(pick ?? resolveAvatar({
			format: "avatar/2", collection: defCol, seed, role: normalizeRole(m.role),
			...(defaultStyle?.surface ? { surface: defaultStyle.surface } : {}),
		}, catalog));
	}
	return out;
}

/** Export a compact `AvatarSpec` suitable for storing in `profile.yaml` (`identity.avatar`). */
export function toProfileAvatarSpec(avatar: ResolvedAvatar): AvatarSpec {
	const pinnedTraits: Record<string, string> = {};
	for (const k of avatar.overrides) {
		if (k !== "palette" && avatar.traits[k] !== undefined) pinnedTraits[k] = avatar.traits[k]!;
	}
	return {
		version: 2,
		seed: avatar.seed,
		collection: avatar.collection,
		...(avatar.overrides.includes("palette") ? { palette: avatar.palette } : {}),
		surface: avatar.surface,
		...(Object.keys(pinnedTraits).length ? { traits: pinnedTraits } : {}),
	};
}

// ====================================================================================================================
// AvatarScene IR Compiler (Procedural 2.5D Shaded Vector + Pixel Engine)
// ====================================================================================================================

const r2 = (n: number) => Math.round(n * 100) / 100;
const solid = (color: string, opacity?: number): AvatarFill => (opacity === undefined ? { kind: "solid", color } : { kind: "solid", color, opacity });
const linGrad = (x1: number, y1: number, x2: number, y2: number, stops: Array<[number, string, number?]>): AvatarFill => ({
	kind: "gradient",
	gradient: { type: "linear", x1, y1, x2, y2, stops: stops.map(([offset, color, opacity]) => (opacity === undefined ? { offset, color } : { offset, color, opacity })) },
});
const radGrad = (cx: number, cy: number, r: number, stops: Array<[number, string, number?]>, fx?: number, fy?: number): AvatarFill => ({
	kind: "gradient",
	gradient: { type: "radial", cx, cy, r, ...(fx !== undefined ? { fx } : {}), ...(fy !== undefined ? { fy } : {}), stops: stops.map(([offset, color, opacity]) => (opacity === undefined ? { offset, color } : { offset, color, opacity })) },
});

const BP_BG = "#0B192C";
const BP_STROKE = "#5EE6FF";
const BP_DIM = "#295C88";

function lodScale(size: Size): number {
	return size === "xs" ? 0.28 : size === "small" ? 0.65 : 1.0;
}

function backdropShapes(style: BackdropStyle, pal: AvatarPaletteColors, finish: SurfaceFinish, vb: number): AvatarShape[] {
	if (style === "none") return [];
	const s = vb / 100;
	const bgFill = finish === "blueprint"
		? solid("#081424")
		: linGrad(0, 0, 1, 1, [[0, pal.deep, 0.96], [1, "#0B0D14", 0.96]]);
	const stroke = finish === "blueprint" ? BP_STROKE : pal.body0;
	if (style === "squircle") {
		return [
			{ kind: "rect", x: r2(3 * s), y: r2(3 * s), w: r2(94 * s), h: r2(94 * s), rx: r2(22 * s), fill: bgFill, stroke, strokeWidth: r2(1.4 * s), opacity: 0.95 },
		];
	}
	if (style === "disc") {
		return [
			{ kind: "ellipse", cx: r2(50 * s), cy: r2(50 * s), rx: r2(47 * s), ry: r2(47 * s), fill: bgFill, stroke, strokeWidth: r2(1.4 * s), opacity: 0.95 },
		];
	}
	// plinth: subtle architectural pedestal beneath the avatar
	return [
		{ kind: "ellipse", cx: r2(50 * s), cy: r2(89 * s), rx: r2(34 * s), ry: r2(7 * s), fill: solid("#05070B", 0.48) },
		{ kind: "ellipse", cx: r2(50 * s), cy: r2(86 * s), rx: r2(32 * s), ry: r2(6.5 * s), fill: linGrad(0, 0, 1, 0, [[0, pal.body2, 0.9], [0.5, pal.body0, 0.95], [1, pal.deep, 0.9]]), stroke, strokeWidth: r2(0.9 * s) },
	];
}

function bodyMaterialFill(finish: SurfaceFinish, pal: AvatarPaletteColors): AvatarFill {
	switch (finish) {
		case "flat":
			return solid(pal.body1);
		case "matte":
			return radGrad(0.34, 0.28, 0.8, [[0, pal.body0], [0.55, pal.body1], [1, pal.body2]], 0.3, 0.24);
		case "ceramic":
			return radGrad(0.3, 0.22, 0.82, [[0, "#FFFFFF", 0.92], [0.16, pal.body0], [0.56, pal.body1], [0.92, pal.body2], [1, pal.deep]], 0.28, 0.2);
		case "metallic":
			return linGrad(0.1, 0.05, 0.92, 0.95, [[0, pal.body2], [0.22, pal.body0], [0.4, "#FFFFFF", 0.94], [0.56, pal.body1], [0.8, pal.body2], [1, pal.body0]]);
		case "glass":
			return radGrad(0.32, 0.26, 0.8, [[0, "#FFFFFF", 0.62], [0.25, pal.body0, 0.62], [0.68, pal.body1, 0.56], [1, pal.body2, 0.78]]);
		case "blueprint":
			return solid(BP_BG, 0.96);
	}
}

function finishOverlay(finish: SurfaceFinish, clip: ClipShape, pal: AvatarPaletteColors, size: Size): AvatarShape[] {
	const out: AvatarShape[] = [];
	const strokeScale = size === "xs" ? 1.4 : 1;
	if (finish === "ceramic") {
		out.push(
			{ kind: "ellipse", cx: 36, cy: 29, rx: 14, ry: 7.5, fill: radGrad(0.5, 0.4, 0.6, [[0, "#FFFFFF", 0.78], [1, "#FFFFFF", 0]]), clipToBody: true },
			{ kind: "ellipse", cx: 66, cy: 76, rx: 22, ry: 8, fill: radGrad(0.5, 0.5, 0.6, [[0, pal.body0, 0.42], [1, pal.body0, 0]]), clipToBody: true },
		);
	} else if (finish === "metallic") {
		out.push(
			{ kind: "polygon", points: [[10, 0], [34, 0], [72, 100], [48, 100]], fill: linGrad(0, 0, 1, 0, [[0, "#FFFFFF", 0], [0.5, "#FFFFFF", 0.34], [1, "#FFFFFF", 0]]), clipToBody: true },
		);
	} else if (finish === "glass") {
		out.push(
			{ kind: "ellipse", cx: 35, cy: 28, rx: 18, ry: 9, fill: linGrad(0, 0, 0, 1, [[0, "#FFFFFF", 0.72], [1, "#FFFFFF", 0]]), clipToBody: true },
			{ kind: "ellipse", cx: 50, cy: 84, rx: 28, ry: 9, fill: radGrad(0.5, 0.5, 0.6, [[0, pal.eye, 0.38], [1, pal.eye, 0]]), clipToBody: true },
		);
	} else if (finish === "blueprint") {
		// Subtle technical crosshairs
		out.push(
			{ kind: "line", x1: 50, y1: 6, x2: 50, y2: 94, stroke: BP_DIM, strokeWidth: 0.6, opacity: 0.6, clipToBody: true },
			{ kind: "line", x1: 6, y1: 50, x2: 94, y2: 50, stroke: BP_DIM, strokeWidth: 0.6, opacity: 0.6, clipToBody: true },
		);
	}

	// Fresnel / outer crisp rim matching the body silhouette
	const rimColor = finish === "blueprint" ? BP_STROKE : finish === "glass" ? "#FFFFFF" : finish === "metallic" ? "#F8FAFC" : finish === "ceramic" ? "#FFFFFF" : pal.deep;
	const rimOpacity = finish === "blueprint" ? 0.95 : finish === "glass" ? 0.75 : finish === "metallic" ? 0.55 : finish === "ceramic" ? 0.34 : 0.25;
	const rimWidth = (finish === "blueprint" ? 1.8 : finish === "glass" ? 1.6 : 1.1) * strokeScale;
	if (clip.kind === "rect") {
		out.push({ kind: "rect", x: clip.x, y: clip.y, w: clip.w, h: clip.h, rx: clip.rx, stroke: rimColor, strokeWidth: rimWidth, opacity: rimOpacity });
	} else if (clip.kind === "ellipse") {
		out.push({ kind: "ellipse", cx: clip.cx, cy: clip.cy, rx: clip.rx, ry: clip.ry, stroke: rimColor, strokeWidth: rimWidth, opacity: rimOpacity });
	} else {
		out.push({ kind: "polygon", points: clip.points, stroke: rimColor, strokeWidth: rimWidth, opacity: rimOpacity });
	}
	return out;
}

// 1. Pixel Scene Compiler --------------------------------------------------------------------------------------------

function buildPixelScene(avatar: ResolvedAvatar, size: Size, catalog: CatalogV2): AvatarScene {
	const pal = paletteColors(avatar.palette, catalog);
	const bt = pixelTraitsOf(avatar);
	// Support the 3 new v2 palettes inside pixel bots by passing a thin extended v1 catalog when needed.
	let v1Cat: Catalog = CATALOG;
	if (!CATALOG.slots.palette.some((p) => p.id === avatar.palette)) {
		v1Cat = {
			...CATALOG,
			slots: {
				...CATALOG.slots,
				palette: [
					...CATALOG.slots.palette,
					{
						id: avatar.palette,
						label: avatar.palette,
						colors: {
							body0: pal.body0, body1: pal.body1, body2: pal.body2,
							accent0: pal.accent0, accent1: pal.accent1, accent2: pal.accent2,
							trim0: pal.trim0, trim1: pal.trim1, deep: pal.deep, plateInk: pal.plateInk,
						},
					},
				],
			},
		};
		bt.palette = avatar.palette;
	}
	const grid = botGrid(bt, size, v1Cat);
	const vb = grid.w;
	const back = backdropShapes(avatar.surface.backdrop, pal, avatar.surface.finish, vb);
	const finishShapes: AvatarShape[] = [];
	const s = vb / 100;
	if (avatar.surface.finish === "ceramic") {
		finishShapes.push({ kind: "ellipse", cx: r2(36 * s), cy: r2(28 * s), rx: r2(14 * s), ry: r2(7 * s), fill: radGrad(0.5, 0.5, 0.6, [[0, "#FFFFFF", 0.36], [1, "#FFFFFF", 0]]) });
	} else if (avatar.surface.finish === "metallic") {
		finishShapes.push({ kind: "polygon", points: [[r2(16 * s), 0], [r2(38 * s), 0], [r2(72 * s), vb], [r2(50 * s), vb]], fill: linGrad(0, 0, 1, 0, [[0, "#FFFFFF", 0], [0.5, "#FFFFFF", 0.22], [1, "#FFFFFF", 0]]) });
	} else if (avatar.surface.finish === "glass") {
		finishShapes.push({ kind: "rect", x: r2(4 * s), y: r2(4 * s), w: r2(92 * s), h: r2(92 * s), rx: r2(18 * s), fill: linGrad(0, 0, 0, 1, [[0, "#FFFFFF", 0.16], [0.5, "#FFFFFF", 0], [1, pal.eye, 0.12]]), stroke: "#FFFFFF", strokeWidth: r2(1.2 * s), opacity: 0.55 });
	} else if (avatar.surface.finish === "blueprint") {
		finishShapes.push({ kind: "rect", x: r2(3 * s), y: r2(3 * s), w: r2(94 * s), h: r2(94 * s), rx: r2(12 * s), stroke: BP_STROKE, strokeWidth: r2(1.5 * s), opacity: 0.72 });
	}
	return {
		format: "avatar-scene/2",
		collection: "pixel",
		size,
		viewBox: vb,
		surface: avatar.surface,
		palette: pal,
		pixelGrid: grid,
		backdropShapes: back,
		shapes: [],
		finishShapes,
		texturePass: {
			// Pixel's default "dither" is already baked into the pixel grid cells; don't double-overlay it.
			texture: avatar.surface.texture === "dither" ? "none" : avatar.surface.texture,
			intensity: avatar.surface.textureIntensity,
			seedHash: h32(avatar.seed),
			tint: avatar.surface.finish === "blueprint" ? BP_STROKE : pal.eye,
			lodScale: lodScale(size),
		},
		visorCenter: size === "xs" ? [0.5, 0.58] : size === "small" ? [0.5, 0.45] : [0.5, 0.38],
		accentGlowColor: pal.eye,
	};
}

// 2. Sculpted 3D Toy Bot Scene Compiler ------------------------------------------------------------------------------

function buildSculptedScene(avatar: ResolvedAvatar, size: Size, catalog: CatalogV2): AvatarScene {
	const pal = paletteColors(avatar.palette, catalog);
	const t = avatar.traits;
	const fin = avatar.surface.finish;
	const isBp = fin === "blueprint";
	const strokeCol = isBp ? BP_STROKE : "#0E0818";
	const back = backdropShapes(avatar.surface.backdrop, pal, fin, 100);
	const shapes: AvatarShape[] = [];

	// Geometry scales cleanly by LOD size: xs fills canvas with head; small shows head + bust; full shows full figurine.
	const hx = size === "xs" ? 13 : size === "small" ? 18 : 23;
	const hy = size === "xs" ? 20 : size === "small" ? 16 : 14;
	const hw = size === "xs" ? 74 : size === "small" ? 64 : 54;
	const hh = size === "xs" ? 64 : size === "small" ? 54 : 44;
	const hcx = hx + hw / 2;
	const hcy = hy + hh / 2;

	// Ground contact shadow (full size)
	if (size === "full" && avatar.surface.backdrop !== "plinth") {
		shapes.push({ kind: "ellipse", cx: 50, cy: 93, rx: 24, ry: 4.5, fill: solid("#000000", 0.34) });
	}

	const bodyFill = bodyMaterialFill(fin, pal);
	const accentFill = isBp
		? solid(BP_BG, 0.9)
		: radGrad(0.32, 0.28, 0.78, [[0, pal.accent0], [0.58, pal.accent1], [1, pal.accent2]]);
	const trimFill = isBp
		? solid(BP_BG, 0.9)
		: radGrad(0.32, 0.25, 0.8, [[0, pal.trim0], [0.85, pal.trim1], [1, pal.deep]]);

	// Full & small torso + floating 3D pill mitts
	if (size !== "xs") {
		const ty = hy + hh - 3;
		const tw = size === "small" ? 48 : t.torso === "barrel" ? 38 : t.torso === "collar" ? 36 : 34;
		const th = size === "small" ? 28 : 27;
		const tx = 50 - tw / 2;
		const trx = t.torso === "egg" ? tw * 0.44 : t.torso === "collar" ? 11 : 9;

		// Feet / boots at full
		if (size === "full") {
			shapes.push(
				{ kind: "rect", x: 36, y: ty + th - 3, w: 11, h: 10, rx: 5, fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.4 : 1 },
				{ kind: "rect", x: 53, y: ty + th - 3, w: 11, h: 10, rx: 5, fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.4 : 1 },
			);
		}
		// Torso
		shapes.push({ kind: "rect", x: tx, y: ty, w: tw, h: th, rx: trx, fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.5 : 1.1 });
		if (t.torso === "collar") {
			shapes.push({ kind: "rect", x: tx + 5, y: ty + 1, w: tw - 10, h: 5.5, rx: 2.8, fill: trimFill, stroke: isBp ? BP_STROKE : undefined, strokeWidth: isBp ? 1 : undefined });
		}
		// Emblem
		const ecy = ty + th * 0.54;
		if (t.emblem === "capcomd-ring") {
			shapes.push({ kind: "ellipse", cx: 50, cy: ecy, rx: 6, ry: 6, stroke: isBp ? BP_STROKE : pal.eye, strokeWidth: 2.2 });
		} else if (t.emblem === "heart") {
			shapes.push({ kind: "path", d: `M 50 ${r2(ecy + 5)} C 43 ${r2(ecy + 1)} 43 ${r2(ecy - 5)} 47 ${r2(ecy - 5)} C 49 ${r2(ecy - 5)} 50 ${r2(ecy - 3)} 50 ${r2(ecy - 3)} C 50 ${r2(ecy - 3)} 51 ${r2(ecy - 5)} 53 ${r2(ecy - 5)} C 57 ${r2(ecy - 5)} 57 ${r2(ecy + 1)} 50 ${r2(ecy + 5)} Z`, fill: solid(isBp ? BP_STROKE : pal.blush) });
		} else if (t.emblem === "pulse-bar") {
			shapes.push({ kind: "rect", x: 42, y: r2(ecy - 2.2), w: 16, h: 4.4, rx: 2.2, fill: solid(pal.visor), stroke: isBp ? BP_STROKE : undefined, strokeWidth: isBp ? 0.8 : undefined });
			shapes.push({ kind: "rect", x: 44, y: r2(ecy - 1), w: 10, h: 2, rx: 1, fill: solid(pal.eye) });
		} else if (t.emblem === "initial") {
			shapes.push({ kind: "text", x: 50, y: r2(ecy + 3.5), text: avatar.name[0]!.toUpperCase(), size: 10, color: isBp ? BP_STROKE : pal.plateInk, weight: "bold" });
		}
		// Floating 3D mitts (full size)
		if (size === "full") {
			const pose = t.pose ?? "float";
			const lPos: [number, number] = pose === "cheer" ? [14, 29] : [18, 67];
			const rPos: [number, number] = pose === "cheer" || pose === "wave" || pose === "spark" ? [86, 29] : [82, 70];
			shapes.push(
				{ kind: "ellipse", cx: lPos[0], cy: lPos[1], rx: 6.2, ry: 6.2, fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.4 : 1 },
				{ kind: "ellipse", cx: rPos[0], cy: rPos[1], rx: 6.2, ry: 6.2, fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.4 : 1 },
			);
			if (pose === "spark") {
				shapes.push(
					{ kind: "polygon", points: [[86, 13], [88.2, 18.5], [93.5, 20.5], [88.2, 22.5], [86, 28], [83.8, 22.5], [78.5, 20.5], [83.8, 18.5]], fill: solid(pal.eye) },
				);
			}
		}
	}

	// Ears
	if (t.ears !== "none") {
		const ey = hcy + 1;
		if (t.ears === "pods") {
			shapes.push(
				{ kind: "rect", x: r2(hx - 6.5), y: r2(ey - 9), w: 9, h: 18, rx: 4.5, fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.3 : 1 },
				{ kind: "rect", x: r2(hx + hw - 2.5), y: r2(ey - 9), w: 9, h: 18, rx: 4.5, fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.3 : 1 },
			);
		} else if (t.ears === "rings") {
			shapes.push(
				{ kind: "ellipse", cx: r2(hx - 3), cy: ey, rx: 6, ry: 8, stroke: isBp ? BP_STROKE : pal.accent0, strokeWidth: 3 },
				{ kind: "ellipse", cx: r2(hx + hw + 3), cy: ey, rx: 6, ry: 8, stroke: isBp ? BP_STROKE : pal.accent0, strokeWidth: 3 },
			);
		} else if (t.ears === "fins") {
			shapes.push(
				{ kind: "polygon", points: [[hx + 1, ey - 10], [hx - 8, ey - 3], [hx - 5, ey + 9], [hx + 1, ey + 8]], fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.9 },
				{ kind: "polygon", points: [[hx + hw - 1, ey - 10], [hx + hw + 8, ey - 3], [hx + hw + 5, ey + 9], [hx + hw - 1, ey + 8]], fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.9 },
			);
		}
	}

	// Head silhouette + bodyClip
	let clip: ClipShape;
	if (t.form === "cube-soft") {
		clip = { kind: "rect", x: hx, y: hy, w: hw, h: hh, rx: r2(hw * 0.24) };
		shapes.push({ kind: "rect", x: hx, y: hy, w: hw, h: hh, rx: clip.rx, fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1 });
	} else if (t.form === "capsule") {
		clip = { kind: "rect", x: hx + 2, y: hy - 1, w: hw - 4, h: hh + 2, rx: r2((hw - 4) * 0.48) };
		shapes.push({ kind: "rect", x: clip.x, y: clip.y, w: clip.w, h: clip.h, rx: clip.rx, fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1 });
	} else if (t.form === "pebble") {
		clip = { kind: "ellipse", cx: hcx, cy: hcy, rx: r2(hw * 0.52), ry: r2(hh * 0.5) };
		shapes.push({ kind: "ellipse", cx: hcx, cy: hcy, rx: clip.rx, ry: clip.ry, fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1 });
	} else if (t.form === "totem") {
		clip = { kind: "polygon", points: [[hx + 8, hy], [hx + hw - 8, hy], [hx + hw, hy + 10], [hx + hw - 3, hy + hh], [hx + 3, hy + hh], [hx, hy + 10]] };
		shapes.push({ kind: "polygon", points: clip.points, fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1 });
	} else {
		// dome & helm
		clip = { kind: "rect", x: hx, y: hy, w: hw, h: hh, rx: r2(hh * 0.46) };
		shapes.push({ kind: "rect", x: hx, y: hy, w: hw, h: hh, rx: clip.rx, fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1 });
		if (t.form === "helm") {
			shapes.push({ kind: "rect", x: r2(hcx - 5), y: r2(hy - 2.5), w: 10, h: 9, rx: 4, fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.9 });
		}
	}

	// Glass inner glowing core behind visor
	if (fin === "glass") {
		shapes.push({ kind: "ellipse", cx: hcx, cy: hcy + 3, rx: r2(hw * 0.34), ry: r2(hh * 0.3), fill: radGrad(0.5, 0.5, 0.65, [[0, pal.eye, 0.55], [1, pal.accent1, 0]]), clipToBody: true });
	}

	// Recessed dark glass visor
	const vw = t.visor === "wide" ? hw * 0.78 : t.visor === "round" ? hw * 0.64 : hw * 0.72;
	const vh = t.visor === "round" ? hh * 0.56 : hh * 0.48;
	const vx = hcx - vw / 2;
	const vy = hcy - vh / 2 + 2;
	const vrx = t.visor === "round" ? vh * 0.5 : t.visor === "pill" ? vh * 0.48 : 8;
	const visorFill = isBp
		? solid("#071526")
		: linGrad(0, 0, 0, 1, [[0, "#050A14"], [0.55, pal.visor], [1, "#142238"]]);

	if (t.visor === "split") {
		const sw = (vw - 3) / 2;
		shapes.push(
			{ kind: "rect", x: r2(vx), y: r2(vy), w: r2(sw), h: r2(vh), rx: r2(vh * 0.4), fill: visorFill, stroke: isBp ? BP_STROKE : "#FFFFFF", strokeWidth: isBp ? 1.2 : 0.7, opacity: 0.98 },
			{ kind: "rect", x: r2(vx + sw + 3), y: r2(vy), w: r2(sw), h: r2(vh), rx: r2(vh * 0.4), fill: visorFill, stroke: isBp ? BP_STROKE : "#FFFFFF", strokeWidth: isBp ? 1.2 : 0.7, opacity: 0.98 },
		);
	} else {
		shapes.push({ kind: "rect", x: r2(vx), y: r2(vy), w: r2(vw), h: r2(vh), rx: r2(vrx), fill: visorFill, stroke: isBp ? BP_STROKE : pal.deep, strokeWidth: isBp ? 1.3 : 1.1 });
		// Glossy visor top reflection strip
		if (!isBp && fin !== "flat") {
			shapes.push({ kind: "rect", x: r2(vx + 5), y: r2(vy + 2.2), w: r2(vw - 10), h: r2(vh * 0.18), rx: 2, fill: solid("#FFFFFF", 0.16) });
		}
	}

	// Glowing OLED Eyes
	const eyeCol = isBp ? BP_STROKE : pal.eye;
	const ey = vy + vh * 0.46;
	const elx = hcx - vw * 0.22;
	const erx = hcx + vw * 0.22;
	const es = size === "xs" ? 1.25 : 1;
	if (t.eyes === "dots") {
		shapes.push(
			{ kind: "ellipse", cx: r2(elx), cy: r2(ey), rx: r2(3.4 * es), ry: r2(3.4 * es), fill: solid(eyeCol) },
			{ kind: "ellipse", cx: r2(erx), cy: r2(ey), rx: r2(3.4 * es), ry: r2(3.4 * es), fill: solid(eyeCol) },
		);
	} else if (t.eyes === "happy-arcs") {
		shapes.push(
			{ kind: "arc", cx: r2(elx), cy: r2(ey + 1.5), r: r2(4.2 * es), startDeg: 200, endDeg: 340, stroke: eyeCol, strokeWidth: r2(2.6 * es), cap: "round" },
			{ kind: "arc", cx: r2(erx), cy: r2(ey + 1.5), r: r2(4.2 * es), startDeg: 200, endDeg: 340, stroke: eyeCol, strokeWidth: r2(2.6 * es), cap: "round" },
		);
	} else if (t.eyes === "wink") {
		shapes.push(
			{ kind: "ellipse", cx: r2(elx), cy: r2(ey), rx: r2(3.6 * es), ry: r2(4.8 * es), fill: solid(eyeCol) },
			{ kind: "arc", cx: r2(erx), cy: r2(ey + 1), r: r2(4 * es), startDeg: 200, endDeg: 340, stroke: eyeCol, strokeWidth: r2(2.4 * es), cap: "round" },
		);
	} else if (t.eyes === "scanner") {
		shapes.push(
			{ kind: "rect", x: r2(elx - 5), y: r2(ey - 2), w: r2(erx - elx + 10), h: r2(4 * es), rx: 2, fill: linGrad(0, 0, 1, 0, [[0, eyeCol, 0.4], [0.5, pal.eyeGlint], [1, eyeCol, 0.4]]) },
		);
	} else if (t.eyes === "sleepy") {
		shapes.push(
			{ kind: "line", x1: r2(elx - 4), y1: r2(ey), x2: r2(elx + 4), y2: r2(ey), stroke: eyeCol, strokeWidth: r2(2.4 * es), cap: "round" },
			{ kind: "line", x1: r2(erx - 4), y1: r2(ey), x2: r2(erx + 4), y2: r2(ey), stroke: eyeCol, strokeWidth: r2(2.4 * es), cap: "round" },
		);
	} else if (t.eyes === "ring-optic") {
		shapes.push(
			{ kind: "ellipse", cx: r2(elx), cy: r2(ey), rx: r2(4.2 * es), ry: r2(4.2 * es), stroke: eyeCol, strokeWidth: r2(2 * es) },
			{ kind: "ellipse", cx: r2(erx), cy: r2(ey), rx: r2(4.2 * es), ry: r2(4.2 * es), stroke: eyeCol, strokeWidth: r2(2 * es) },
			{ kind: "ellipse", cx: r2(elx), cy: r2(ey), rx: r2(1.4 * es), ry: r2(1.4 * es), fill: solid(pal.eyeGlint) },
			{ kind: "ellipse", cx: r2(erx), cy: r2(ey), rx: r2(1.4 * es), ry: r2(1.4 * es), fill: solid(pal.eyeGlint) },
		);
	} else if (t.eyes === "stars") {
		for (const cx of [elx, erx]) {
			const r = 4.6 * es, ir = 1.8 * es;
			shapes.push({
				kind: "polygon",
				points: [[cx, ey - r], [cx + ir, ey - ir], [cx + r, ey], [cx + ir, ey + ir], [cx, ey + r], [cx - ir, ey + ir], [cx - r, ey], [cx - ir, ey - ir]].map(([x, y]) => [r2(x!), r2(y!)]),
				fill: solid(eyeCol),
			});
		}
	} else {
		// glow-ovals
		shapes.push(
			{ kind: "ellipse", cx: r2(elx), cy: r2(ey), rx: r2(3.6 * es), ry: r2(5 * es), fill: solid(eyeCol) },
			{ kind: "ellipse", cx: r2(erx), cy: r2(ey), rx: r2(3.6 * es), ry: r2(5 * es), fill: solid(eyeCol) },
			{ kind: "ellipse", cx: r2(elx - 1), cy: r2(ey - 1.6), rx: r2(1.2 * es), ry: r2(1.5 * es), fill: solid(pal.eyeGlint) },
			{ kind: "ellipse", cx: r2(erx - 1), cy: r2(ey - 1.6), rx: r2(1.2 * es), ry: r2(1.5 * es), fill: solid(pal.eyeGlint) },
		);
	}

	// Mouth (subtle at xs, crisp at small/full)
	const my = vy + vh * 0.77;
	if (t.mouth !== "none" && size !== "xs") {
		if (t.mouth === "smile") {
			shapes.push({ kind: "arc", cx: hcx, cy: r2(my - 2), r: 4.5, startDeg: 25, endDeg: 155, stroke: eyeCol, strokeWidth: 2, cap: "round" });
		} else if (t.mouth === "grin") {
			shapes.push({ kind: "path", d: `M ${r2(hcx - 5.5)} ${r2(my - 1.5)} Q ${hcx} ${r2(my + 5.5)} ${r2(hcx + 5.5)} ${r2(my - 1.5)} Z`, fill: solid(eyeCol) });
		} else if (t.mouth === "cat") {
			shapes.push({ kind: "path", d: `M ${r2(hcx - 5)} ${r2(my - 1)} Q ${r2(hcx - 2.5)} ${r2(my + 2.5)} ${hcx} ${r2(my - 0.5)} Q ${r2(hcx + 2.5)} ${r2(my + 2.5)} ${r2(hcx + 5)} ${r2(my - 1)}`, stroke: eyeCol, strokeWidth: 1.7 });
		} else if (t.mouth === "line") {
			shapes.push({ kind: "line", x1: r2(hcx - 4.5), y1: r2(my), x2: r2(hcx + 4.5), y2: r2(my), stroke: eyeCol, strokeWidth: 2, cap: "round" });
		} else {
			// minimal
			shapes.push({ kind: "arc", cx: hcx, cy: r2(my - 1.2), r: 3, startDeg: 30, endDeg: 150, stroke: eyeCol, strokeWidth: 1.8, cap: "round" });
		}
	}

	// Cheek blush glow on non-blueprint
	if (!isBp && size !== "xs") {
		shapes.push(
			{ kind: "ellipse", cx: r2(elx - 4), cy: r2(ey + 6.5), rx: 3.2, ry: 1.8, fill: solid(pal.blush, 0.42) },
			{ kind: "ellipse", cx: r2(erx + 4), cy: r2(ey + 6.5), rx: 3.2, ry: 1.8, fill: solid(pal.blush, 0.42) },
		);
	}

	// Topper (role cues: crown for planner, flag for lead)
	const topY = hy;
	if (t.topper === "crown") {
		shapes.push({
			kind: "polygon",
			points: [[hcx - 12, topY + 2], [hcx - 10, topY - 10], [hcx - 4, topY - 4], [hcx, topY - 12], [hcx + 4, topY - 4], [hcx + 10, topY - 10], [hcx + 12, topY + 2]].map(([x, y]) => [r2(x!), r2(y!)]),
			fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.3 : 1,
		});
	} else if (t.topper === "flag") {
		shapes.push(
			{ kind: "line", x1: r2(hcx - 2), y1: r2(topY + 1), x2: r2(hcx - 2), y2: r2(topY - 13), stroke: isBp ? BP_STROKE : "#CBD5E1", strokeWidth: 2.2, cap: "round" },
			{ kind: "polygon", points: [[hcx - 1, topY - 13], [hcx + 14, topY - 9], [hcx - 1, topY - 4]].map(([x, y]) => [r2(x!), r2(y!)]), fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.8 },
		);
	} else if (t.topper === "orb-antenna") {
		shapes.push(
			{ kind: "line", x1: hcx, y1: r2(topY + 1), x2: hcx, y2: r2(topY - 8), stroke: isBp ? BP_STROKE : "#CBD5E1", strokeWidth: 2.2, cap: "round" },
			{ kind: "ellipse", cx: hcx, cy: r2(topY - 10), rx: 4.5, ry: 4.5, fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.9 },
		);
	} else if (t.topper === "dual-pins") {
		shapes.push(
			{ kind: "line", x1: r2(hcx - 9), y1: r2(topY + 2), x2: r2(hcx - 13), y2: r2(topY - 8), stroke: isBp ? BP_STROKE : "#CBD5E1", strokeWidth: 2, cap: "round" },
			{ kind: "line", x1: r2(hcx + 9), y1: r2(topY + 2), x2: r2(hcx + 13), y2: r2(topY - 8), stroke: isBp ? BP_STROKE : "#CBD5E1", strokeWidth: 2, cap: "round" },
			{ kind: "ellipse", cx: r2(hcx - 13), cy: r2(topY - 9), rx: 3.2, ry: 3.2, fill: accentFill },
			{ kind: "ellipse", cx: r2(hcx + 13), cy: r2(topY - 9), rx: 3.2, ry: 3.2, fill: accentFill },
		);
	} else if (t.topper === "halo") {
		shapes.push({ kind: "ellipse", cx: hcx, cy: r2(topY - 7), rx: 14, ry: 3.6, stroke: isBp ? BP_STROKE : pal.eye, strokeWidth: 2.4 });
	} else if (t.topper === "beanie") {
		shapes.push(
			{ kind: "path", d: `M ${r2(hx + 6)} ${r2(topY + 8)} Q ${hcx} ${r2(topY - 11)} ${r2(hx + hw - 6)} ${r2(topY + 8)} Z`, fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.3 : 1 },
			{ kind: "ellipse", cx: hcx, cy: r2(topY - 4), rx: 4, ry: 4, fill: solid(isBp ? BP_STROKE : pal.body0) },
		);
	}

	return {
		format: "avatar-scene/2",
		collection: "sculpted",
		size,
		viewBox: 100,
		surface: avatar.surface,
		palette: pal,
		backdropShapes: back,
		bodyClip: clip,
		shapes,
		finishShapes: finishOverlay(fin, clip, pal, size),
		texturePass: {
			texture: avatar.surface.texture,
			intensity: avatar.surface.textureIntensity,
			seedHash: h32(avatar.seed),
			tint: isBp ? BP_STROKE : pal.eye,
			lodScale: lodScale(size),
		},
		visorCenter: [0.5, r2((vy + vh / 2) / 100)],
		accentGlowColor: pal.eye,
	};
}

// 3. Geometric Bauhaus / Architectural Scene Compiler ----------------------------------------------------------------

function geoPolygon(base: string): Array<[number, number]> {
	if (base === "hexagon") return [[50, 9], [86, 29.5], [86, 70.5], [50, 91], [14, 70.5], [14, 29.5]];
	if (base === "diamond") return [[50, 8], [92, 50], [50, 92], [8, 50]];
	if (base === "iso-cube") return [[50, 10], [86, 29], [86, 71], [50, 90], [14, 71], [14, 29]];
	return [[14, 14], [86, 14], [86, 86], [14, 86]];
}

function buildGeometricScene(avatar: ResolvedAvatar, size: Size, catalog: CatalogV2): AvatarScene {
	const pal = paletteColors(avatar.palette, catalog);
	const t = avatar.traits;
	const fin = avatar.surface.finish;
	const isBp = fin === "blueprint";
	const back = backdropShapes(avatar.surface.backdrop, pal, fin, 100);
	const shapes: AvatarShape[] = [];
	const strokeW = t.stroke === "bold-ink" ? 3.2 : t.stroke === "hairline" ? 1.2 : 0;
	const ink = isBp ? BP_STROKE : "#0E0818";
	const baseFill = bodyMaterialFill(fin, pal);

	// Base shape & clip
	let clip: ClipShape;
	if (t.base === "circle") {
		clip = { kind: "ellipse", cx: 50, cy: 50, rx: 39, ry: 39 };
		shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: 39, ry: 39, fill: baseFill, stroke: strokeW ? ink : undefined, strokeWidth: strokeW || undefined });
	} else if (t.base === "squircle") {
		clip = { kind: "rect", x: 12, y: 12, w: 76, h: 76, rx: 22 };
		shapes.push({ kind: "rect", x: 12, y: 12, w: 76, h: 76, rx: 22, fill: baseFill, stroke: strokeW ? ink : undefined, strokeWidth: strokeW || undefined });
	} else if (t.base === "arch") {
		clip = { kind: "rect", x: 14, y: 12, w: 72, h: 76, rx: 36 };
		shapes.push({ kind: "path", d: "M 14 88 L 14 48 A 36 36 0 0 1 86 48 L 86 88 Z", fill: baseFill, stroke: strokeW ? ink : undefined, strokeWidth: strokeW || undefined });
	} else {
		const pts = geoPolygon(t.base ?? "hexagon");
		clip = { kind: "polygon", points: pts };
		shapes.push({ kind: "polygon", points: pts, fill: baseFill, stroke: strokeW ? ink : undefined, strokeWidth: strokeW || undefined });
	}

	// Interior geometric divisions (clipped inside base)
	const divFill1 = isBp ? solid(BP_DIM, 0.42) : linGrad(0, 0, 1, 1, [[0, pal.accent0, 0.92], [1, pal.accent2, 0.92]]);
	const divFill2 = isBp ? solid(BP_STROKE, 0.16) : solid(pal.deep, 0.84);
	const divFill3 = isBp ? solid(BP_STROKE, 0.28) : solid(pal.trim0, 0.9);
	const flip = t.symmetry === "asymmetric" ? 8 : 0;

	if (t.base === "iso-cube") {
		// Isometric 3-face architectural shading
		shapes.push(
			{ kind: "polygon", points: [[50, 10], [86, 29], [50, 48], [14, 29]], fill: isBp ? solid(BP_STROKE, 0.14) : solid(pal.body0, 0.9), clipToBody: true },
			{ kind: "polygon", points: [[14, 29], [50, 48], [50, 90], [14, 71]], fill: divFill1, clipToBody: true },
			{ kind: "polygon", points: [[86, 29], [50, 48], [50, 90], [86, 71]], fill: divFill2, clipToBody: true },
		);
	} else if (t.division === "half-split") {
		if (t.symmetry === "stacked") {
			shapes.push({ kind: "rect", x: 0, y: 50 + flip, w: 100, h: 50, fill: divFill2, clipToBody: true });
		} else {
			shapes.push({ kind: "rect", x: 50 + flip, y: 0, w: 50, h: 100, fill: divFill1, clipToBody: true });
		}
	} else if (t.division === "quarter-arcs") {
		shapes.push(
			{ kind: "ellipse", cx: 14, cy: 14, rx: 40, ry: 40, fill: divFill1, clipToBody: true },
			{ kind: "ellipse", cx: 86, cy: 86, rx: 40, ry: 40, fill: divFill2, clipToBody: true },
		);
	} else if (t.division === "diagonal-slice") {
		shapes.push(
			{ kind: "polygon", points: [[0, 100], [100, 0], [100, 100]], fill: divFill2, clipToBody: true },
			{ kind: "polygon", points: [[0, 0], [64 + flip, 0], [0, 64 + flip]], fill: divFill1, clipToBody: true },
		);
	} else if (t.division === "concentric") {
		shapes.push(
			{ kind: "ellipse", cx: 50, cy: 50, rx: 28, ry: 28, fill: divFill1, clipToBody: true },
			{ kind: "ellipse", cx: 50, cy: 50, rx: 18, ry: 18, fill: divFill2, clipToBody: true },
		);
	} else if (t.division === "tri-facet") {
		shapes.push(
			{ kind: "polygon", points: [[50, 0], [100, 100], [0, 100]], fill: divFill1, clipToBody: true },
			{ kind: "polygon", points: [[50, 50], [100, 100], [50, 100]], fill: divFill2, clipToBody: true },
		);
	} else {
		// nested-grid
		shapes.push(
			{ kind: "rect", x: 14, y: 14, w: 36, h: 36, fill: divFill1, clipToBody: true },
			{ kind: "rect", x: 50, y: 50, w: 36, h: 36, fill: divFill2, clipToBody: true },
			{ kind: "rect", x: 50, y: 14, w: 36, h: 36, fill: divFill3, opacity: 0.45, clipToBody: true },
		);
	}

	// Focal Core (high contrast on dark backing medallion)
	const coreBg = isBp ? BP_BG : pal.visor;
	const coreCol = isBp ? BP_STROKE : pal.eye;
	const cr = size === "xs" ? 18 : 15;
	shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: cr, ry: cr, fill: solid(coreBg), stroke: isBp ? BP_STROKE : pal.body0, strokeWidth: 1.4 });
	if (t.core === "dot") {
		shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: 6.5, ry: 6.5, fill: solid(coreCol) });
	} else if (t.core === "aperture") {
		shapes.push(
			{ kind: "ellipse", cx: 50, cy: 50, rx: 8.5, ry: 8.5, stroke: coreCol, strokeWidth: 2.6 },
			{ kind: "ellipse", cx: 50, cy: 50, rx: 3.2, ry: 3.2, fill: solid(pal.eyeGlint) },
		);
	} else if (t.core === "crosshair") {
		shapes.push(
			{ kind: "line", x1: 40, y1: 50, x2: 60, y2: 50, stroke: coreCol, strokeWidth: 2.4, cap: "round" },
			{ kind: "line", x1: 50, y1: 40, x2: 50, y2: 60, stroke: coreCol, strokeWidth: 2.4, cap: "round" },
			{ kind: "ellipse", cx: 50, cy: 50, rx: 3, ry: 3, fill: solid(pal.eyeGlint) },
		);
	} else if (t.core === "prism") {
		shapes.push({ kind: "polygon", points: [[50, 39], [60, 56], [40, 56]], fill: solid(coreCol) });
	} else if (t.core === "minimal-eyes") {
		shapes.push(
			{ kind: "ellipse", cx: 44.5, cy: 50, rx: 3, ry: 4.2, fill: solid(coreCol) },
			{ kind: "ellipse", cx: 55.5, cy: 50, rx: 3, ry: 4.2, fill: solid(coreCol) },
		);
	} else {
		// initial
		shapes.push({ kind: "text", x: 50, y: 55, text: avatar.name[0]!.toUpperCase(), size: 15, color: coreCol, weight: "bold" });
	}

	// Orbit frame (subtle at small/full; skipped at xs to stay crisp)
	if (size !== "xs" && t.orbit !== "none") {
		const orbCol = isBp ? BP_STROKE : pal.body0;
		if (t.orbit === "ring") {
			shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: 45, ry: 45, stroke: orbCol, strokeWidth: 1.5, opacity: 0.72 });
		} else if (t.orbit === "satellites") {
			shapes.push(
				{ kind: "ellipse", cx: 50, cy: 50, rx: 45, ry: 45, stroke: orbCol, strokeWidth: 1, opacity: 0.45 },
				{ kind: "ellipse", cx: 88, cy: 25, rx: 4, ry: 4, fill: solid(pal.eye) },
				{ kind: "ellipse", cx: 12, cy: 75, rx: 3.2, ry: 3.2, fill: solid(pal.trim0) },
			);
		} else if (t.orbit === "brackets") {
			shapes.push(
				{ kind: "path", d: "M 18 8 L 8 8 L 8 20 M 82 8 L 92 8 L 92 20 M 8 80 L 8 92 L 18 92 M 92 80 L 92 92 L 82 92", stroke: orbCol, strokeWidth: 2.2, opacity: 0.85 },
			);
		} else if (t.orbit === "corner-ticks") {
			shapes.push(
				{ kind: "line", x1: 50, y1: 3, x2: 50, y2: 9, stroke: orbCol, strokeWidth: 2.2, cap: "round" },
				{ kind: "line", x1: 50, y1: 91, x2: 50, y2: 97, stroke: orbCol, strokeWidth: 2.2, cap: "round" },
				{ kind: "line", x1: 3, y1: 50, x2: 9, y2: 50, stroke: orbCol, strokeWidth: 2.2, cap: "round" },
				{ kind: "line", x1: 91, y1: 50, x2: 97, y2: 50, stroke: orbCol, strokeWidth: 2.2, cap: "round" },
			);
		}
	}

	// Role mark (crown bars for planner, chevron for lead, lens notch for critic, modular stud for worker)
	const markCol = isBp ? BP_STROKE : pal.trim0;
	if (t.roleMark === "crown-bars") {
		shapes.push(
			{ kind: "rect", x: 37, y: 4, w: 6, h: 7, rx: 2, fill: solid(markCol) },
			{ kind: "rect", x: 47, y: 2, w: 6, h: 9, rx: 2, fill: solid(markCol) },
			{ kind: "rect", x: 57, y: 4, w: 6, h: 7, rx: 2, fill: solid(markCol) },
		);
	} else if (t.roleMark === "flag-chevron") {
		shapes.push({ kind: "polygon", points: [[42, 4], [58, 4], [50, 14]], fill: solid(markCol) });
	} else if (t.roleMark === "lens-notch") {
		shapes.push({ kind: "ellipse", cx: 79, cy: 21, rx: 5.5, ry: 5.5, fill: solid(pal.visor), stroke: markCol, strokeWidth: 2.2 });
	} else if (t.roleMark === "modular-stud") {
		shapes.push({ kind: "rect", x: 43, y: 4, w: 14, h: 5.5, rx: 2.5, fill: solid(markCol) });
	}

	return {
		format: "avatar-scene/2",
		collection: "geometric",
		size,
		viewBox: 100,
		surface: avatar.surface,
		palette: pal,
		backdropShapes: back,
		bodyClip: clip,
		shapes,
		finishShapes: finishOverlay(fin, clip, pal, size),
		texturePass: {
			texture: avatar.surface.texture,
			intensity: avatar.surface.textureIntensity,
			seedHash: h32(avatar.seed),
			tint: isBp ? BP_STROKE : pal.eye,
			lodScale: lodScale(size),
		},
		visorCenter: [0.5, 0.5],
		accentGlowColor: pal.eye,
	};
}

// 4. Aura Luminous Glass & Iridescent Orb Scene Compiler -------------------------------------------------------------

function buildAuraScene(avatar: ResolvedAvatar, size: Size, catalog: CatalogV2): AvatarScene {
	const pal = paletteColors(avatar.palette, catalog);
	const t = avatar.traits;
	const fin = avatar.surface.finish;
	const isBp = fin === "blueprint";
	const back = backdropShapes(avatar.surface.backdrop, pal, fin, 100);
	const shapes: AvatarShape[] = [];

	// Depth backing
	if (t.depth === "floating" && size !== "xs" && avatar.surface.backdrop !== "plinth") {
		shapes.push({ kind: "ellipse", cx: 50, cy: 92, rx: 24, ry: 4.5, fill: solid("#000000", 0.32) });
	} else if (t.depth === "layered") {
		shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: 46, ry: 46, fill: radGrad(0.5, 0.5, 0.55, [[0.55, pal.body1, 0.34], [1, pal.body1, 0]]) });
	}

	// Orb silhouette + clip
	let clip: ClipShape;
	const orbBase = isBp
		? solid(BP_BG, 0.96)
		: radGrad(0.32, 0.28, 0.85, [[0, pal.body0], [0.5, pal.body1], [1, pal.deep]]);
	if (t.silhouette === "squircle-orb") {
		clip = { kind: "rect", x: 11, y: 11, w: 78, h: 78, rx: 28 };
		shapes.push({ kind: "rect", x: 11, y: 11, w: 78, h: 78, rx: 28, fill: orbBase });
	} else if (t.silhouette === "faceted-gem") {
		const pts: Array<[number, number]> = [[50, 9], [82, 26], [89, 58], [68, 89], [32, 89], [11, 58], [18, 26]];
		clip = { kind: "polygon", points: pts };
		shapes.push({ kind: "polygon", points: pts, fill: orbBase });
	} else if (t.silhouette === "droplet") {
		clip = { kind: "ellipse", cx: 50, cy: 53, rx: 38, ry: 40 };
		shapes.push({ kind: "path", d: "M 50 9 C 74 32 88 47 88 61 A 38 30 0 1 1 12 61 C 12 47 26 32 50 9 Z", fill: orbBase });
	} else {
		// sphere & ring-torus
		clip = { kind: "ellipse", cx: 50, cy: 50, rx: 40, ry: 40 };
		shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: 40, ry: 40, fill: orbBase });
	}

	// Atmospheric Mesh Gradient Flows (clipped inside silhouette)
	if (!isBp) {
		if (t.flow === "aurora") {
			shapes.push(
				{ kind: "ellipse", cx: 30, cy: 30, rx: 34, ry: 28, fill: radGrad(0.5, 0.5, 0.55, [[0, pal.eye, 0.85], [1, pal.eye, 0]]), clipToBody: true },
				{ kind: "ellipse", cx: 74, cy: 68, rx: 34, ry: 30, fill: radGrad(0.5, 0.5, 0.55, [[0, pal.accent0, 0.88], [1, pal.accent1, 0]]), clipToBody: true },
				{ kind: "ellipse", cx: 68, cy: 26, rx: 24, ry: 22, fill: radGrad(0.5, 0.5, 0.55, [[0, pal.trim0, 0.72], [1, pal.trim0, 0]]), clipToBody: true },
			);
		} else if (t.flow === "eclipse") {
			shapes.push(
				{ kind: "ellipse", cx: 56, cy: 54, rx: 31, ry: 31, fill: radGrad(0.45, 0.45, 0.6, [[0, "#080B14", 0.94], [0.74, pal.deep, 0.9], [1, pal.eye, 0]]), clipToBody: true },
				{ kind: "ellipse", cx: 32, cy: 30, rx: 24, ry: 24, fill: radGrad(0.5, 0.5, 0.6, [[0, "#FFFFFF", 0.78], [0.45, pal.body0, 0.55], [1, pal.body0, 0]]), clipToBody: true },
			);
		} else if (t.flow === "nebula") {
			shapes.push(
				{ kind: "ellipse", cx: 35, cy: 68, rx: 34, ry: 28, fill: radGrad(0.5, 0.5, 0.55, [[0, pal.blush, 0.82], [1, pal.blush, 0]]), clipToBody: true },
				{ kind: "ellipse", cx: 68, cy: 34, rx: 30, ry: 26, fill: radGrad(0.5, 0.5, 0.55, [[0, pal.eye, 0.82], [1, pal.eye, 0]]), clipToBody: true },
			);
		} else if (t.flow === "horizon") {
			shapes.push(
				{ kind: "rect", x: 0, y: 50, w: 100, h: 50, fill: linGrad(0, 0, 0, 1, [[0, pal.accent0, 0.9], [0.35, pal.deep, 0.92], [1, "#070910", 0.96]]), clipToBody: true },
				{ kind: "ellipse", cx: 50, cy: 48, rx: 36, ry: 12, fill: radGrad(0.5, 0.5, 0.6, [[0, "#FFFFFF", 0.75], [0.5, pal.eye, 0.45], [1, pal.eye, 0]]), clipToBody: true },
			);
		} else if (t.flow === "prism-band") {
			shapes.push(
				{ kind: "polygon", points: [[0, 22], [100, 56], [100, 82], [0, 48]], fill: linGrad(0, 0, 1, 0, [[0, pal.eye, 0.82], [0.5, "#FFFFFF", 0.85], [1, pal.blush, 0.82]]), clipToBody: true },
			);
		} else {
			// radial-core
			shapes.push(
				{ kind: "ellipse", cx: 50, cy: 50, rx: 32, ry: 32, fill: radGrad(0.5, 0.5, 0.55, [[0, "#FFFFFF", 0.9], [0.36, pal.eye, 0.78], [0.75, pal.accent1, 0.42], [1, pal.deep, 0]]), clipToBody: true },
			);
		}
	}

	if (t.silhouette === "ring-torus") {
		shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: 16, ry: 16, fill: solid(isBp ? BP_BG : "#0C101A", 0.92), stroke: isBp ? BP_STROKE : "#FFFFFF", strokeWidth: 1.6, opacity: 0.85 });
	}
	if (t.depth === "recessed") {
		shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: 39, ry: 39, fill: radGrad(0.5, 0.5, 0.55, [[0.58, "#000000", 0], [1, "#000000", 0.48]]), clipToBody: true });
	}

	// Luminous Core Mark (ensuring high contrast against orb interior)
	const coreCol = isBp ? BP_STROKE : "#FFFFFF";
	if (t.core === "minimal-eyes") {
		shapes.push(
			{ kind: "ellipse", cx: 50, cy: 50, rx: 18, ry: 11, fill: solid(pal.visor, 0.72), stroke: "#FFFFFF", strokeWidth: 0.8, opacity: 0.9 },
			{ kind: "ellipse", cx: 44, cy: 50, rx: 3, ry: 4.5, fill: solid(pal.eye) },
			{ kind: "ellipse", cx: 56, cy: 50, rx: 3, ry: 4.5, fill: solid(pal.eye) },
		);
	} else if (t.core === "spark") {
		shapes.push({
			kind: "polygon",
			points: [[50, 32], [54.5, 45.5], [68, 50], [54.5, 54.5], [50, 68], [45.5, 54.5], [32, 50], [45.5, 45.5]],
			fill: solid(coreCol, 0.96),
		});
	} else if (t.core === "pulse-ring") {
		shapes.push(
			{ kind: "ellipse", cx: 50, cy: 50, rx: 14, ry: 14, stroke: coreCol, strokeWidth: 2.6, opacity: 0.92 },
			{ kind: "ellipse", cx: 50, cy: 50, rx: 5, ry: 5, fill: solid(pal.eye) },
		);
	} else if (t.core === "constellation") {
		shapes.push(
			{ kind: "line", x1: 37, y1: 56, x2: 49, y2: 41, stroke: coreCol, strokeWidth: 1.5, opacity: 0.75 },
			{ kind: "line", x1: 49, y1: 41, x2: 63, y2: 53, stroke: coreCol, strokeWidth: 1.5, opacity: 0.75 },
			{ kind: "ellipse", cx: 37, cy: 56, rx: 3.2, ry: 3.2, fill: solid(coreCol) },
			{ kind: "ellipse", cx: 49, cy: 41, rx: 4, ry: 4, fill: solid(pal.eye) },
			{ kind: "ellipse", cx: 63, cy: 53, rx: 3.2, ry: 3.2, fill: solid(coreCol) },
		);
	} else if (t.core === "initial") {
		shapes.push(
			{ kind: "ellipse", cx: 50, cy: 50, rx: 15, ry: 15, fill: solid(pal.visor, 0.65) },
			{ kind: "text", x: 50, y: 55.5, text: avatar.name[0]!.toUpperCase(), size: 16, color: coreCol, weight: "bold" },
		);
	}

	// Rim treatment
	if (t.rim === "crisp-glass") {
		shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: 39.5, ry: 39.5, stroke: "#FFFFFF", strokeWidth: 1.8, opacity: 0.72 });
	} else if (t.rim === "soft-bloom") {
		shapes.push({ kind: "ellipse", cx: 50, cy: 50, rx: 42, ry: 42, stroke: pal.eye, strokeWidth: 3.2, opacity: 0.42 });
	} else if (t.rim === "double-ring") {
		shapes.push(
			{ kind: "ellipse", cx: 50, cy: 50, rx: 39.5, ry: 39.5, stroke: "#FFFFFF", strokeWidth: 1.4, opacity: 0.7 },
			{ kind: "ellipse", cx: 50, cy: 50, rx: 44.5, ry: 44.5, stroke: pal.body0, strokeWidth: 1.1, opacity: 0.55 },
		);
	}

	// Role accent
	if (t.accent === "halo") {
		shapes.push({ kind: "ellipse", cx: 50, cy: 9, rx: 16, ry: 3.6, stroke: isBp ? BP_STROKE : pal.trim0, strokeWidth: 2.5 });
	} else if (t.accent === "beacon") {
		shapes.push({ kind: "polygon", points: [[50, 2], [56, 11], [44, 11]], fill: solid(isBp ? BP_STROKE : pal.trim0) });
	} else if (t.accent === "focus-ring" && size !== "xs") {
		shapes.push({ kind: "arc", cx: 50, cy: 50, r: 45, startDeg: -45, endDeg: 45, stroke: pal.trim0, strokeWidth: 2.4, cap: "round" });
	} else if (t.accent === "orbit-dot" && size !== "xs") {
		shapes.push({ kind: "ellipse", cx: 84, cy: 20, rx: 4.5, ry: 4.5, fill: solid(pal.eye), stroke: "#FFFFFF", strokeWidth: 1 });
	}

	return {
		format: "avatar-scene/2",
		collection: "aura",
		size,
		viewBox: 100,
		surface: avatar.surface,
		palette: pal,
		backdropShapes: back,
		bodyClip: clip,
		shapes,
		finishShapes: finishOverlay(fin, clip, pal, size),
		texturePass: {
			texture: avatar.surface.texture,
			intensity: avatar.surface.textureIntensity,
			seedHash: h32(avatar.seed),
			tint: isBp ? BP_STROKE : pal.eye,
			lodScale: lodScale(size),
		},
		visorCenter: [0.5, 0.5],
		accentGlowColor: pal.eye,
	};
}

/** Compile any `ResolvedAvatar` at any size (`xs`, `small`, `full`) into the shared `AvatarScene` IR. */
export function avatarScene(avatar: ResolvedAvatar, size: Size, catalog: CatalogV2 = CATALOG_V2): AvatarScene {
	switch (avatar.collection) {
		case "pixel": return buildPixelScene(avatar, size, catalog);
		case "sculpted": return buildSculptedScene(avatar, size, catalog);
		case "geometric": return buildGeometricScene(avatar, size, catalog);
		case "aura": return buildAuraScene(avatar, size, catalog);
	}
}

/** Seeded deterministic texture coordinate helper (shared logic ported 1:1 to Swift CoreGraphics). */
export function textureDots(seedHash: number, count: number): Array<[number, number, number]> {
	const pts: Array<[number, number, number]> = [];
	for (let i = 0; i < count; i++) {
		const h = hkey(String(seedHash), "tex", i);
		const x = (h & 0x3ff) / 1023 * 92 + 4;
		const y = ((h >>> 10) & 0x3ff) / 1023 * 92 + 4;
		const r = 0.45 + (((h >>> 20) & 0xf) / 15) * 0.75;
		pts.push([r2(x), r2(y), r2(r)]);
	}
	return pts;
}
