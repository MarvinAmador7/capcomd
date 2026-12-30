// Avatar Engine v2 (format "avatar/2"): collections, surfaces, textures, backdrops, and the declarative
// AvatarScene intermediate representation shared identically between TypeScript (SVG/Canvas) and Swift (CoreGraphics).
import type { BotGrid, Role, Size } from "./types";

export const COLLECTIONS = ["pixel", "sculpted", "geometric", "aura"] as const;
export type CollectionId = (typeof COLLECTIONS)[number];

export const SURFACE_FINISHES = ["flat", "matte", "ceramic", "metallic", "glass", "blueprint"] as const;
export type SurfaceFinish = (typeof SURFACE_FINISHES)[number];

export const SURFACE_TEXTURES = ["none", "grain", "dither", "scanline", "brushed", "grid", "holo"] as const;
export type SurfaceTexture = (typeof SURFACE_TEXTURES)[number];

export const TEXTURE_INTENSITIES = ["low", "med", "high"] as const;
export type TextureIntensity = (typeof TEXTURE_INTENSITIES)[number];

export const BACKDROPS = ["none", "squircle", "disc", "plinth"] as const;
export type BackdropStyle = (typeof BACKDROPS)[number];

export interface SurfaceSpec {
	finish: SurfaceFinish;
	texture: SurfaceTexture;
	textureIntensity?: TextureIntensity;
	backdrop?: BackdropStyle;
}

export interface ResolvedSurface {
	finish: SurfaceFinish;
	texture: SurfaceTexture;
	textureIntensity: TextureIntensity;
	backdrop: BackdropStyle;
}

/** Input specification for Engine v2. Stored in profile.yaml (`identity.avatar`) and transmitted over harness.v1. */
export interface AvatarSpec {
	format?: "avatar/2";
	version?: 1 | 2;
	collection: CollectionId;
	seed: string;
	role?: Role;
	palette?: string;
	surface?: Partial<SurfaceSpec>;
	traits?: Record<string, string>;
}

/** Global default avatar style (user preference, applied to profiles/agents without a pinned v2 avatar). */
export interface DefaultAvatarStyle {
	collection: CollectionId;
	surface?: Partial<SurfaceSpec>;
}

/** Complete resolved avatar: deterministic, validated, ready for scene compilation in TS or Swift. */
export interface ResolvedAvatar {
	format: "avatar/2";
	collection: CollectionId;
	seed: string;
	role: Role;
	name: string;
	palette: string;
	surface: ResolvedSurface;
	traits: Record<string, string>;
	/** Slot keys explicitly pinned by the caller (for builder UI badges and reset actions). */
	overrides: string[];
}

export interface AvatarPaletteColors {
	body0: string;
	body1: string;
	body2: string;
	accent0: string;
	accent1: string;
	accent2: string;
	trim0: string;
	trim1: string;
	deep: string;
	plateInk: string;
	visor: string;
	eye: string;
	eyeGlint: string;
	blush: string;
}

export interface V2PartOption {
	id: string;
	label: string;
	weight?: number;
	roles?: Partial<Record<Role, number>>;
}

export interface V2SlotDef {
	id: string;
	label: string;
	parts: V2PartOption[];
}

export interface V2PaletteDef {
	id: string;
	label: string;
	weight: number;
	roles?: Partial<Record<Role, number>>;
	colors: AvatarPaletteColors;
}

export interface CollectionDef {
	id: CollectionId;
	label: string;
	tagline: string;
	defaultSurface: ResolvedSurface;
	slots: V2SlotDef[];
}

export interface AvatarPreset {
	id: string;
	label: string;
	collection: CollectionId;
	surface: ResolvedSurface;
	palette?: string;
}

export interface CatalogV2 {
	format: "avatar-catalog/2";
	palettes: V2PaletteDef[];
	collections: Record<CollectionId, CollectionDef>;
	finishes: Array<{ id: SurfaceFinish; label: string; summary: string }>;
	textures: Array<{ id: SurfaceTexture; label: string; summary: string }>;
	backdrops: Array<{ id: BackdropStyle; label: string }>;
	presets: AvatarPreset[];
}

// Declarative AvatarScene IR -----------------------------------------------------------------------------------------
// Pure JSON-serializable 2.5D shaded scene graph on a 0..100 normalized coordinate space (or integer cell grid for pixel).

export interface GradientStop {
	offset: number;
	color: string;
	opacity?: number;
}

export type AvatarGradient =
	| { type: "linear"; x1: number; y1: number; x2: number; y2: number; stops: GradientStop[] }
	| { type: "radial"; cx: number; cy: number; r: number; fx?: number; fy?: number; stops: GradientStop[] };

export type AvatarFill =
	| { kind: "solid"; color: string; opacity?: number }
	| { kind: "gradient"; gradient: AvatarGradient };

export type ClipShape =
	| { kind: "rect"; x: number; y: number; w: number; h: number; rx: number }
	| { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number }
	| { kind: "polygon"; points: Array<[number, number]> };

export type AvatarShape =
	| { kind: "rect"; x: number; y: number; w: number; h: number; rx?: number; fill?: AvatarFill; stroke?: string; strokeWidth?: number; opacity?: number; clipToBody?: boolean }
	| { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number; fill?: AvatarFill; stroke?: string; strokeWidth?: number; opacity?: number; clipToBody?: boolean }
	| { kind: "polygon"; points: Array<[number, number]>; fill?: AvatarFill; stroke?: string; strokeWidth?: number; opacity?: number; clipToBody?: boolean }
	| { kind: "line"; x1: number; y1: number; x2: number; y2: number; stroke: string; strokeWidth: number; opacity?: number; cap?: "round" | "butt"; clipToBody?: boolean }
	| { kind: "arc"; cx: number; cy: number; r: number; startDeg: number; endDeg: number; stroke: string; strokeWidth: number; opacity?: number; cap?: "round" | "butt"; clipToBody?: boolean }
	| { kind: "path"; d: string; fill?: AvatarFill; stroke?: string; strokeWidth?: number; opacity?: number; clipToBody?: boolean }
	| { kind: "text"; x: number; y: number; text: string; size: number; color: string; weight?: "bold" | "semibold"; opacity?: number; clipToBody?: boolean };

export interface TexturePass {
	texture: SurfaceTexture;
	intensity: TextureIntensity;
	seedHash: number;
	tint: string;
	/** 0..1 LOD multiplier: attenuated at xs so 14 pt icons stay razor-sharp. */
	lodScale: number;
}

export interface AvatarScene {
	format: "avatar-scene/2";
	collection: CollectionId;
	size: Size;
	/** Coordinate width/height of the scene: 100 for vector collections, 14/24/32 for pixel. */
	viewBox: number;
	surface: ResolvedSurface;
	palette: AvatarPaletteColors;
	pixelGrid?: BotGrid;
	backdropShapes: AvatarShape[];
	bodyClip?: ClipShape;
	shapes: AvatarShape[];
	finishShapes: AvatarShape[];
	texturePass: TexturePass;
	/** Normalized 0..1 visor/core focal center for working-state glow effects. */
	visorCenter: [number, number];
	accentGlowColor: string;
}
