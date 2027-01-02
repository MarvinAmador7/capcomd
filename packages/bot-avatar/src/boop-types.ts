// Unified Boop-Style Avatar Engine types (format "avatar/2", version 2).
// Pure TypeScript, zero dependencies, 1:1 portable to Swift CoreGraphics (CGPath/CGContext) and Web SVG.
import type { Role, Size } from "./types";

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

export const AVATAR_SKIN_CATEGORIES = ["mineral", "glaze", "glass", "hardware", "craft", "organic"] as const;
export type SkinCategory = (typeof AVATAR_SKIN_CATEGORIES)[number];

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
	// Luminous Mineral (10) — zero-blur Moonstone optical glass-stone family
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
	// Basics (6)
	"idle",
	"bored",
	"observe",
	"input",
	"sleep",
	"wake",
	// Agent States (11)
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
	// Feedback (8)
	"affirm",
	"success",
	"failure",
	"refuse",
	"inspect",
	"wary",
	"bow",
	"shake",
	// Emotions (11)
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
export type ExpressionId = (typeof AVATAR_EXPRESSIONS)[number];

export type ExpressionGroupId = "basics" | "agent" | "feedback" | "emotions";
export type AvatarAppearance = "light" | "dark";
export type SkinLightingModel = "enamel" | "translucent";

export const AVATAR_VIEWBOX = 240;
export const AVATAR_CENTER = 120;
export const AVATAR_BASE_Y = 126;
export const DEFAULT_ROUNDNESS = 52;

/** Analytic 6-stop Gaussian falloff e^(-2t^2) for zero-feGaussianBlur subsurface caustics. */
export const GAUSSIAN_STOPS: ReadonlyArray<readonly [number, number]> = [
	[0.0, 1.0],
	[0.2, 0.882],
	[0.4, 0.607],
	[0.6, 0.325],
	[0.8, 0.135],
	[1.0, 0.0],
];

/** 8-ring concentric inner Fresnel widths (in 240 viewBox units) and bell-curve opacities. */
export const FRESNEL_RINGS: ReadonlyArray<readonly [number, number]> = [
	[60.0, 0.013],
	[52.5, 0.031],
	[45.0, 0.076],
	[37.5, 0.151],
	[30.0, 0.251],
	[22.5, 0.361],
	[15.0, 0.457],
	[7.5, 0.453],
];

/** Size-responsive LOD threshold (px/pt) below which hairline meniscus is disabled. */
export const MENISCUS_MIN_SIZE = 40;

/** Input specification for the unified Boop-style Avatar Engine (`format: "avatar/2"`, `version: 2`). */
export interface AvatarSpec {
	format?: "avatar/2";
	version?: 1 | 2;
	seed: string;
	role?: Role;
	shape?: AvatarShapeId;
	/** Continuous squircle roundness `0..100` (0 = crisp rounded square, 52 = Boop cushion, 100 = circle). */
	roundness?: number;
	mode?: AvatarMode;
	/** Flat color swatch id (`"amber"`, `"sky"`, …) or explicit `#RRGGBB` hex. */
	color?: string;
	skin?: AvatarSkinId;
	view?: AvatarView;
	eyeStyle?: AvatarEyeStyle;
	/** `"auto"` (or null/undefined) picks skin/swatch contrast eye color; otherwise `#RRGGBB`. */
	eyeTint?: string | null;
	/** Cuts eyes cleanly through the head silhouette via luminance mask. */
	knockoutEyes?: boolean;
	/** Optional capcomd floating capsule crest pip above the head. */
	crest?: boolean;
	expression?: ExpressionId;
}

/** Global default style applied to unpinned agents. */
export interface DefaultAvatarStyle {
	mode?: AvatarMode;
	view?: AvatarView;
	eyeStyle?: AvatarEyeStyle;
	knockoutEyes?: boolean;
	crest?: boolean;
}

/** Complete resolved avatar: deterministic, validated, ready for Web SVG or Swift CoreGraphics rendering. */
export interface ResolvedAvatar {
	format: "avatar/2";
	version: 2;
	seed: string;
	role: Role;
	name: string;
	shape: AvatarShapeId;
	roundness: number;
	mode: AvatarMode;
	/** Normalized flat color id (`"amber"`) or uppercase `#RRGGBB`. */
	color: string;
	/** Concrete `#RRGGBB` hex color for flat mode. */
	colorHex: string;
	skin: AvatarSkinId;
	view: AvatarView;
	eyeStyle: AvatarEyeStyle;
	/** `"auto"` or uppercase `#RRGGBB`. */
	eyeTint: string;
	/** Effective eye color after auto-contrast resolution. */
	resolvedEyeColor: string;
	knockoutEyes: boolean;
	crest: boolean;
	expression: ExpressionId;
	/** Keys explicitly pinned by the caller. */
	overrides: string[];
}

export interface Point2D {
	x: number;
	y: number;
}

/** Single cubic Bezier curve segment (`addCurve(to:control1:control2:)` in Swift CGPath, `C` in SVG). */
export interface CubicSegment {
	cp1: [number, number];
	cp2: [number, number];
	to: [number, number];
}

export interface CapsuleBias {
	dx: number;
	dy: number;
	tilt: number;
}

export interface ShapeSpec {
	id: AvatarShapeId;
	label: string;
	supportsRoundness?: boolean;
	defaultCrest: boolean;
	eyeY: number;
	eyeScale: number;
	capsuleBias: CapsuleBias;
	slabCount: number;
}

export interface ShapeGeometry {
	spec: ShapeSpec;
	pts: Point2D[];
	start: [number, number];
	segments: CubicSegment[];
	/** Closed cubic-Bezier SVG path (`M … C … Z`) in 240×240 viewBox. */
	d: string;
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
	pipY: number;
}

export interface FlatColorDef {
	id: FlatColorId;
	label: string;
	hex: string;
	eye: string;
	side: string;
}

export type SkinPatternSpec =
	| { kind: "frost" }
	| { kind: "sea-glass-stipple"; minSize?: number }
	| { kind: "scanlines"; color: string; opacity: number; darkOpacity: number; crosshair?: boolean; glowColor?: string; glowOpacity?: number }
	| { kind: "brushed"; lightColor: string; lightOpacity: number; darkOpacity: number; spacing: number }
	| { kind: "carbon" }
	| { kind: "grid"; color: string; spacing: number; opacity: number }
	| { kind: "denim-twill" }
	| { kind: "corduroy" };

export type SkinDecoration =
	| { kind: "radial-glow"; cx: number; cy: number; rx: number; ry: number; color: string; opacity: number }
	| { kind: "contour-stroke"; scale?: number; stroke: string; strokeWidth: number; dash?: [number, number]; opacity?: number }
	| { kind: "wood-grain" }
	| { kind: "starlight-glitter" }
	| { kind: "terrazzo-chips" }
	| { kind: "citrus-segments" }
	| { kind: "kiwi-seeds" }
	| { kind: "watermelon-seeds" }
	| { kind: "calico-patches" }
	| { kind: "nebula-stars" }
	| { kind: "sakura-petals" }
	| { kind: "latte-foam" }
	| { kind: "labradorite-flecks" }
	| { kind: "fire-flash" }
	| { kind: "kunzite-silk"; minSize?: number }
	| { kind: "fluorite-bands" }
	| { kind: "amethyst-chevron"; minSize?: number }
	| { kind: "aventurine-spangles"; minSize?: number };

export interface SkinCausticSpec {
	color: string;
	/** Primary `plus-lighter` additive opacity (`0..1`). */
	addOp: number;
	/** Secondary `screen` internal-fire pass opacity (`0..1`, `0` disables). */
	screenOp: number;
	/** Center X in 240×240 viewBox (default ~130, i.e. 54%). */
	cx: number;
	/** Center Y in 240×240 viewBox (default ~211, i.e. 88%). */
	cy: number;
	rx: number;
	ry: number;
}

export interface SkinZenithSpec {
	color: string;
	op: number;
}

export interface SkinFresnelSpec {
	color: string;
	op: number;
}

export interface SkinMeniscusSpec {
	color: string;
	lightTopOp: number;
	darkTopOp: number;
}

export interface SkinEyeShadowSpec {
	color: string;
	op: number;
}

export interface SkinDef {
	id: AvatarSkinId;
	name: string;
	category: SkinCategory;
	featured?: boolean;
	/** `"enamel"` (conformal crescent + bevel) or `"translucent"` (Moonstone zero-blur additive mineral optics). */
	lightingModel?: SkinLightingModel;
	/** Linear gradient stops `[offset (0..1), hex]` for light/default appearance. */
	baseGrad: ReadonlyArray<readonly [number, string]>;
	/** Optional calibrated dark-mode linear gradient stops (deepened saturated cores, lifted dark stones). */
	darkBaseGrad?: ReadonlyArray<readonly [number, string]>;
	/** Gradient direction `[x1, y1, x2, y2]` in 0..1 objectBoundingBox coordinates. */
	gradDir: readonly [number, number, number, number];
	/** `[light, mid, dark]` 3D depth slab colors. */
	sideColors: readonly [string, string, string];
	eyeColor: string;
	/** Optional subtle 2-stop vertical eye gradient `[topHex, botHex]` when `eyeTint` is `"auto"`. */
	eyeGrad?: readonly [string, string];
	/** Optional soft tinted eye shadow (`color`, `op`) to embed eyes inside translucent glass volume. */
	eyeShadow?: SkinEyeShadowSpec;
	rimTop: string;
	rimBot: string;
	glossOpacity: number;
	glowColor: string;
	bounceColor: string;
	/** Chromatic caustic ground halo hex color (replaces flat black drop shadow). */
	haloColor?: string;
	haloLightOp?: number;
	haloDarkOp?: number;
	/** Translucent optical layers (used by `mineral` skins, zero `feGaussianBlur`). */
	caustic?: SkinCausticSpec;
	zenith?: SkinZenithSpec;
	fresnel?: SkinFresnelSpec;
	meniscus?: SkinMeniscusSpec;
	pattern?: SkinPatternSpec;
	decorations?: readonly SkinDecoration[];
}

export interface ExpressionDef {
	id: ExpressionId;
	label: string;
	group: ExpressionGroupId;
	/** Peak static preview timestamp in seconds for single-frame SVG/CoreGraphics renders. */
	previewTime: number;
}

export type EyeRenderMode = "normal" | "happy" | "x" | "spiral" | "heart" | "star";
export type SpecialOverlayKind = "voice-listen" | "orbit" | "wave" | "bloom" | "pulse" | "input" | null;

export interface EyePose {
	dx: number;
	dy: number;
	sx: number;
	sy: number;
	rot: number;
	top: number;
	topTilt: number;
	bot: number;
	botTilt: number;
	mode: EyeRenderMode;
}

export interface ExpressionPose {
	headX: number;
	headY: number;
	headRot: number;
	headSx: number;
	headSy: number;
	yawAdd: number;
	pitchAdd: number;
	pipX: number;
	pipY: number;
	pipRot: number;
	eyeDx: number;
	eyeDy: number;
	L: EyePose;
	R: EyePose;
	special: SpecialOverlayKind;
	specialPhase: number;
}

export interface EyeBaseSpec {
	lx: number;
	ly: number;
	rxPos: number;
	ryPos: number;
	rx: number;
	ry: number;
	rot: number;
}

export interface RenderAvatarOptions {
	/** Named size (`"xs"` = 14px, `"small"` = 24px, `"full"` = 64px) or explicit pixel width/height. */
	size?: Size | number;
	/** Multiplier applied to `size` (default 1). */
	scale?: number;
	/** UI surface appearance for mineral optical calibration (`"light"` | `"dark"`, default `"light"`). */
	appearance?: AvatarAppearance;
	/** Optional 3D yaw angle in degrees (`-20..20`). */
	yaw?: number;
	/** Optional 3D pitch angle in degrees (`-14..14`). */
	pitch?: number;
	/** Optional eye look offset X (`-22..22`). */
	lookX?: number;
	/** Optional eye look offset Y (`-16..16`). */
	lookY?: number;
	/** Optional animation timestamp in seconds (defaults to expression's peak `previewTime`). */
	time?: number;
	/** Optional background rect hex color (null/undefined = transparent). */
	bgColor?: string | null;
	/** Include chromatic caustic ambient ground halo ellipse in 3D mode (default false for clean inline icons). */
	groundShadow?: boolean;
	/** Lite 3D slab count (5 vs 10) for dense grids/small badges. */
	lite?: boolean;
	/** Accessible label (`aria-label`). */
	label?: string;
	/** When true, marks SVG `aria-hidden="true"` without `role="img"`. */
	decorative?: boolean;
	/** Override deterministic `<defs>` id prefix (mostly internal). */
	uid?: string;
}

export interface AvatarTeamMember {
	seed: string;
	role?: string | null;
	/** Optional pinned avatar specification (e.g. from profile.yaml `identity.avatar`). */
	avatar?: AvatarSpec | null;
}

/** Machine-readable canonical catalog serialized to `fixtures/catalog-boop.json` for 1:1 Swift CoreGraphics parity. */
export interface BoopCatalog {
	format: "avatar-catalog-boop/2";
	viewBox: number;
	center: number;
	baseY: number;
	defaultRoundness: number;
	optics: {
		gaussianStops: ReadonlyArray<readonly [number, number]>;
		fresnelRings: ReadonlyArray<readonly [number, number]>;
		meniscusMinSize: number;
	};
	squircleParams: { width: number; height: number; dy: number; defaultRoundness: number };
	shapes: Array<
		ShapeSpec & {
			start: [number, number];
			segments: CubicSegment[];
			d: string;
			minX: number;
			maxX: number;
			minY: number;
			maxY: number;
			pipY: number;
		}
	>;
	flatColors: FlatColorDef[];
	skinCategories: ReadonlyArray<{ id: SkinCategory; label: string }>;
	skins: SkinDef[];
	eyeStyles: Array<{ id: AvatarEyeStyle; label: string }>;
	expressions: ExpressionDef[];
	defaults: {
		shape: AvatarShapeId;
		roundness: number;
		mode: AvatarMode;
		color: FlatColorId;
		skin: AvatarSkinId;
		view: AvatarView;
		eyeStyle: AvatarEyeStyle;
		knockoutEyes: boolean;
		crest: boolean;
		expression: ExpressionId;
	};
}
