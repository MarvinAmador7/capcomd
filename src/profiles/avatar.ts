// Profile avatar specification (capability profiles.avatar & profiles.avatar.v2): validates and normalizes
// `identity.avatar` in capcomd.profile/v2 manifests for the unified Boop-style Avatar Engine (format "avatar/2"),
// while remaining backward-compatible with legacy v1 `{ seed }` and legacy v2 `{ collection, palette, surface, traits }` manifests.
// Kept self-contained inside src/ so the published npm package and standalone binary need no workspace import.
import { z } from "zod";

export const AVATAR_SHAPES = [
	"squircle",
	"hexagon",
	"cloud",
	"diamond",
	"star",
	"clover",
	"heart",
	"flower",
	"drop",
	"bean",
	"onigiri",
	"house",
	"burst",
	"ghost",
	"cat",
	"visor",
] as const;
export type AvatarShapeId = (typeof AVATAR_SHAPES)[number];

export const AVATAR_MODES = ["flat", "skin"] as const;
export type AvatarMode = (typeof AVATAR_MODES)[number];

export const AVATAR_VIEWS = ["2d", "3d"] as const;
export type AvatarView = (typeof AVATAR_VIEWS)[number];

export const AVATAR_EYE_STYLES = ["classic", "capsule", "wide"] as const;
export type AvatarEyeStyle = (typeof AVATAR_EYE_STYLES)[number];

export const AVATAR_FLAT_COLORS = [
	"white",
	"caramel",
	"coral",
	"tangerine",
	"amber",
	"mint",
	"teal",
	"sky",
	"violet",
	"pink",
	"slate",
	"obsidian",
] as const;
export type FlatColorId = (typeof AVATAR_FLAT_COLORS)[number];

export const AVATAR_SKINS = [
	// Luminous Mineral (10)
	"adularia-moon",
	"black-labradorite",
	"fire-opal",
	"sea-glass-jade",
	"rose-kunzite",
	"glacier-fluorite",
	"amethyst-phantom",
	"sunstone-aventurine",
	"smoky-obsidian",
	"borealis-tourmaline",
	// Glaze / Ceramic (6)
	"obsidian-glaze",
	"cobalt-glaze",
	"amber-glaze",
	"matcha-glaze",
	"crimson-glaze",
	"pearl-glaze",
	// Glass / Jelly / Iridescent (8)
	"candy-sunset",
	"prism-sky",
	"frosted-ice",
	"liquid-violet",
	"gummy-lime",
	"amber-honey",
	"mirror-chrome",
	"aurora",
	// Hardware / Terminal (7)
	"crt-green",
	"ember-terminal",
	"brushed-titanium",
	"anodized-copper",
	"carbon-weave",
	"blueprint-grid",
	"gold-bullion",
	// Tactile / Craft (7)
	"denim-stitch",
	"corduroy-rib",
	"warm-oak",
	"starlight-glitter",
	"holo-foil",
	"matte-clay",
	"terrazzo",
	// Organic / Playful (7)
	"citrus-slice",
	"kiwi-pop",
	"watermelon",
	"cozy-calico",
	"midnight-nebula",
	"sakura-bloom",
	"matcha-latte",
] as const;
export type AvatarSkinId = (typeof AVATAR_SKINS)[number];

export const AVATAR_EXPRESSIONS = [
	"idle",
	"bored",
	"observe",
	"input",
	"sleep",
	"wake",
	"thinking",
	"ponder",
	"waiting-orbit",
	"waiting-wave",
	"waiting-bloom",
	"waiting-pulse",
	"tool-run",
	"approval",
	"streaming",
	"listening",
	"speaking",
	"affirm",
	"success",
	"failure",
	"refuse",
	"inspect",
	"wary",
	"bow",
	"shake",
	"love",
	"surprise",
	"angry",
	"smug",
	"wink",
	"dizzy",
	"bounce",
	"puppy",
	"sneeze",
	"beat",
	"celebrate",
] as const;
export type AvatarExpressionId = (typeof AVATAR_EXPRESSIONS)[number];

// Legacy v2 enums accepted during YAML parsing & migrated deterministically into unified Boop fields.
const LEGACY_COLLECTIONS = ["pixel", "sculpted", "geometric", "aura"] as const;
const LEGACY_FINISHES = ["flat", "matte", "ceramic", "metallic", "glass", "blueprint"] as const;
const LEGACY_TEXTURES = ["none", "grain", "dither", "scanline", "brushed", "grid", "holo"] as const;
const LEGACY_INTENSITIES = ["low", "med", "high"] as const;
const LEGACY_BACKDROPS = ["none", "squircle", "disc", "plinth"] as const;

export interface ProfileAvatar {
	version?: 1 | 2;
	seed: string;
	shape?: AvatarShapeId;
	roundness?: number;
	mode?: AvatarMode;
	color?: string;
	skin?: AvatarSkinId;
	view?: AvatarView;
	eyeStyle?: AvatarEyeStyle;
	eyeTint?: string;
	knockoutEyes?: boolean;
	crest?: boolean;
	expression?: AvatarExpressionId;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const VAL_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const MAX_TRAITS = 24;

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isIn = <T extends string>(list: readonly T[], v: unknown): v is T =>
	typeof v === "string" && (list as readonly string[]).includes(v);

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

/** JSON Schema for `identity.avatar` in `capcomd.profile/v2` manifests (unified Boop avatar/2 + v1 `{ seed }`). */
export const AVATAR_JSON_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["seed"],
	properties: {
		version: { enum: [1, 2] },
		seed: { type: "string", minLength: 1 },
		shape: { enum: [...AVATAR_SHAPES] },
		roundness: { type: "number", minimum: 0, maximum: 100 },
		mode: { enum: [...AVATAR_MODES] },
		color: { type: "string", minLength: 1 },
		skin: { enum: [...AVATAR_SKINS] },
		view: { enum: [...AVATAR_VIEWS] },
		eyeStyle: { enum: [...AVATAR_EYE_STYLES] },
		eyeTint: { type: "string", minLength: 1 },
		knockoutEyes: { type: "boolean" },
		crest: { type: "boolean" },
		expression: { enum: [...AVATAR_EXPRESSIONS] },
	},
};

export const BOOP_AVATAR_KEYS = new Set([
	"shape",
	"roundness",
	"mode",
	"color",
	"skin",
	"view",
	"eyeStyle",
	"eyeTint",
	"knockoutEyes",
	"crest",
	"expression",
]);

const ALLOWED_KEYS = new Set([
	"format",
	"version",
	"seed",
	...BOOP_AVATAR_KEYS,
	// Legacy v2 keys accepted for seamless migration
	"collection",
	"palette",
	"surface",
	"traits",
]);

const ALLOWED_LEGACY_SURFACE_KEYS = new Set(["finish", "texture", "textureIntensity", "backdrop"]);

/** Validate `identity.avatar` in a profile manifest. Returns null when valid, else an error message. */
export function checkAvatarBlock(raw: unknown): string | null {
	if (!isMap(raw)) {
		return "must be { seed: <text> } (or a v2 Boop avatar spec with shape, mode, color/skin, view, eyeStyle, crest, expression)";
	}
	for (const k of Object.keys(raw)) {
		if (!ALLOWED_KEYS.has(k)) {
			return `unknown key "${k}" (allowed: version, seed, shape, roundness, mode, color, skin, view, eyeStyle, eyeTint, knockoutEyes, crest, expression)`;
		}
	}
	if (typeof raw.seed !== "string" || !raw.seed.trim()) return "seed must be a non-empty string";
	if (raw.format !== undefined && raw.format !== "avatar/2") return 'format must be "avatar/2"';
	if (raw.version !== undefined && raw.version !== 1 && raw.version !== 2) return "version must be 1 or 2";

	if (raw.shape !== undefined && !isIn(AVATAR_SHAPES, raw.shape)) {
		return `shape must be one of ${AVATAR_SHAPES.join(", ")}`;
	}
	if (raw.roundness !== undefined) {
		if (typeof raw.roundness !== "number" || !Number.isFinite(raw.roundness) || raw.roundness < 0 || raw.roundness > 100) {
			return "roundness must be a number from 0 to 100";
		}
	}
	if (raw.mode !== undefined && !isIn(AVATAR_MODES, raw.mode)) {
		return `mode must be one of ${AVATAR_MODES.join(", ")}`;
	}
	if (raw.color !== undefined) {
		if (
			typeof raw.color !== "string" ||
			(!isIn(AVATAR_FLAT_COLORS, raw.color.toLowerCase()) && !HEX_RE.test(raw.color))
		) {
			return `color must be a flat swatch (${AVATAR_FLAT_COLORS.join(", ")}) or #RRGGBB hex`;
		}
	}
	if (raw.skin !== undefined && !isIn(AVATAR_SKINS, raw.skin)) {
		return `skin must be one of ${AVATAR_SKINS.join(", ")}`;
	}
	if (raw.view !== undefined && !isIn(AVATAR_VIEWS, raw.view)) {
		return `view must be one of ${AVATAR_VIEWS.join(", ")}`;
	}
	if (raw.eyeStyle !== undefined && !isIn(AVATAR_EYE_STYLES, raw.eyeStyle)) {
		return `eyeStyle must be one of ${AVATAR_EYE_STYLES.join(", ")}`;
	}
	if (raw.eyeTint !== undefined && raw.eyeTint !== null) {
		if (
			typeof raw.eyeTint !== "string" ||
			(raw.eyeTint.toLowerCase() !== "auto" && !HEX_RE.test(raw.eyeTint))
		) {
			return 'eyeTint must be "auto" or #RRGGBB hex';
		}
	}
	if (raw.knockoutEyes !== undefined && typeof raw.knockoutEyes !== "boolean") {
		return "knockoutEyes must be a boolean";
	}
	if (raw.crest !== undefined && typeof raw.crest !== "boolean") {
		return "crest must be a boolean";
	}
	if (raw.expression !== undefined) {
		const norm = typeof raw.expression === "string" ? (raw.expression === "puppy-eyes" ? "puppy" : raw.expression) : null;
		if (!norm || !isIn(AVATAR_EXPRESSIONS, norm)) {
			return `expression must be one of ${AVATAR_EXPRESSIONS.join(", ")}`;
		}
	}

	// Legacy v2 validation (so old manifests migrate cleanly while still catching typos)
	if (raw.collection !== undefined && !isIn(LEGACY_COLLECTIONS, raw.collection)) {
		return `collection must be one of ${LEGACY_COLLECTIONS.join(", ")}`;
	}
	if (raw.palette !== undefined && (typeof raw.palette !== "string" || !VAL_RE.test(raw.palette))) {
		return "palette must be a palette id (letters, digits, - and _)";
	}
	if (raw.surface !== undefined) {
		if (!isMap(raw.surface)) return "surface must be a map of { finish?, texture?, textureIntensity?, backdrop? }";
		for (const k of Object.keys(raw.surface)) {
			if (!ALLOWED_LEGACY_SURFACE_KEYS.has(k)) return `surface.${k}: unknown key`;
		}
		if (raw.surface.finish !== undefined && !isIn(LEGACY_FINISHES, raw.surface.finish)) {
			return `surface.finish must be one of ${LEGACY_FINISHES.join(", ")}`;
		}
		if (raw.surface.texture !== undefined && !isIn(LEGACY_TEXTURES, raw.surface.texture)) {
			return `surface.texture must be one of ${LEGACY_TEXTURES.join(", ")}`;
		}
		if (raw.surface.textureIntensity !== undefined && !isIn(LEGACY_INTENSITIES, raw.surface.textureIntensity)) {
			return `surface.textureIntensity must be one of ${LEGACY_INTENSITIES.join(", ")}`;
		}
		if (raw.surface.backdrop !== undefined && !isIn(LEGACY_BACKDROPS, raw.surface.backdrop)) {
			return `surface.backdrop must be one of ${LEGACY_BACKDROPS.join(", ")}`;
		}
	}
	if (raw.traits !== undefined) {
		if (!isMap(raw.traits)) return "traits must be a map of slot → part id";
		const entries = Object.entries(raw.traits);
		if (entries.length > MAX_TRAITS) return `traits has too many entries (at most ${MAX_TRAITS})`;
		for (const [k, v] of entries) {
			if (!KEY_RE.test(k)) return `traits.${k}: invalid slot name`;
			if (typeof v !== "string" || !VAL_RE.test(v)) return `traits.${k}: invalid part id`;
		}
	}

	return null;
}

/** Normalize a manifest's `identity.avatar` block into a clean `ProfileAvatar` (or null when unset/invalid). */
export function normalizeProfileAvatar(raw: unknown): ProfileAvatar | null {
	if (checkAvatarBlock(raw) !== null) return null;
	const o = raw as Record<string, unknown>;
	const seed = o.seed as string;

	const hasBoop = [...BOOP_AVATAR_KEYS].some((k) => o[k] !== undefined && o[k] !== null);
	if (hasBoop) {
		const out: ProfileAvatar = { version: 2, seed };
		if (isIn(AVATAR_SHAPES, o.shape)) out.shape = o.shape;
		if (typeof o.roundness === "number") out.roundness = Math.round(o.roundness);
		if (isIn(AVATAR_MODES, o.mode)) out.mode = o.mode;
		if (typeof o.color === "string") {
			const lower = o.color.toLowerCase();
			out.color = isIn(AVATAR_FLAT_COLORS, lower) ? lower : o.color.toUpperCase();
		}
		if (isIn(AVATAR_SKINS, o.skin)) out.skin = o.skin;
		if (isIn(AVATAR_VIEWS, o.view)) out.view = o.view;
		if (isIn(AVATAR_EYE_STYLES, o.eyeStyle)) out.eyeStyle = o.eyeStyle;
		if (typeof o.eyeTint === "string") {
			out.eyeTint = o.eyeTint.toLowerCase() === "auto" ? "auto" : o.eyeTint.toUpperCase();
		}
		if (typeof o.knockoutEyes === "boolean") out.knockoutEyes = o.knockoutEyes;
		if (typeof o.crest === "boolean") out.crest = o.crest;
		if (typeof o.expression === "string") {
			const expr = o.expression === "puppy-eyes" ? "puppy" : o.expression;
			if (isIn(AVATAR_EXPRESSIONS, expr)) out.expression = expr;
		}
		return out;
	}

	// Graceful legacy v2 migration (`collection`, `palette`, `surface`, `traits`)
	const hasLegacyV2 =
		(o.collection !== undefined && o.collection !== "pixel") ||
		o.palette !== undefined ||
		(isMap(o.surface) && Object.keys(o.surface).length > 0) ||
		(isMap(o.traits) && Object.keys(o.traits).length > 0);

	if (hasLegacyV2) {
		const out: ProfileAvatar = { version: 2, seed };
		const col = typeof o.collection === "string" ? o.collection.toLowerCase() : undefined;
		const pal = typeof o.palette === "string" ? o.palette.toLowerCase() : undefined;
		const surf = isMap(o.surface) ? o.surface : undefined;
		const finish = typeof surf?.finish === "string" ? surf.finish.toLowerCase() : undefined;

		if (col === "geometric") out.shape = "hexagon";
		else if (col === "sculpted") out.shape = "squircle";
		else if (col === "aura") out.shape = "cloud";

		if (finish === "flat") {
			out.mode = "flat";
			out.view = "2d";
		} else if (finish === "blueprint") {
			out.mode = "skin";
			out.skin = "blueprint-grid";
			out.view = "3d";
		} else if (finish === "metallic") {
			out.mode = "skin";
			out.skin = "brushed-titanium";
			out.view = "3d";
		} else if (finish === "glass") {
			out.mode = "skin";
			out.skin = (pal && LEGACY_PALETTE_TO_SKIN[pal]) || "adularia-moon";
			out.view = "3d";
		} else if (finish === "ceramic") {
			out.mode = "skin";
			out.skin = (pal && LEGACY_PALETTE_TO_SKIN[pal]) || "cobalt-glaze";
			out.view = "3d";
		} else if (col === "aura") {
			out.mode = "skin";
			out.skin = (pal && LEGACY_PALETTE_TO_SKIN[pal]) || "borealis-tourmaline";
			out.view = "3d";
		}

		if (pal && LEGACY_PALETTE_TO_COLOR[pal]) {
			out.color = LEGACY_PALETTE_TO_COLOR[pal];
			if (!out.skin && LEGACY_PALETTE_TO_SKIN[pal]) {
				out.skin = LEGACY_PALETTE_TO_SKIN[pal];
			}
		}

		return out;
	}

	return {
		version: o.version === 2 ? 2 : 1,
		seed,
	};
}

/** Wire Zod schema for harness.v1 (capability profiles.avatar.v2). Open for forward-compatible clients. */
export const ProfileAvatarSchema = z.object({
	version: z.number().int().optional(),
	seed: z.string(),
	shape: z.enum(AVATAR_SHAPES).optional(),
	roundness: z.number().min(0).max(100).optional(),
	mode: z.enum(AVATAR_MODES).optional(),
	color: z.string().optional(),
	skin: z.enum(AVATAR_SKINS).optional(),
	view: z.enum(AVATAR_VIEWS).optional(),
	eyeStyle: z.enum(AVATAR_EYE_STYLES).optional(),
	eyeTint: z.string().optional(),
	knockoutEyes: z.boolean().optional(),
	crest: z.boolean().optional(),
	expression: z.enum(AVATAR_EXPRESSIONS).optional(),
});
