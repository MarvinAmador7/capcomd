// Types for packages/bot-avatar as vendored in bot-avatar.js (see packages/bot-avatar/src for the source and docs).

// Core shared types ---------------------------------------------------------------------------------------------------
export type Role = "planner" | "lead" | "worker" | "critic" | "other";
export type Size = "xs" | "small" | "full";
export type Slot =
  | "palette" | "antenna" | "accessory" | "head" | "ears" | "screen" | "eyes"
  | "mouth" | "blush" | "torso" | "plate" | "pose" | "legs" | "dither" | "name";
export type PartSlot = Exclude<Slot, "name">;
export type Mood = "happy" | "sleepy" | "oops" | "love";

export interface Part {
  id: string;
  label: string;
  weight?: number;
  roles?: Partial<Record<Role, number>>;
  occupies?: string[];
  requires?: Partial<Record<Slot, string[]>>;
  excludes?: Partial<Record<Slot, string[]>>;
  keep?: boolean;
  colors?: Record<string, string>;
  style?: "flat" | "checker" | "bayer" | "scan";
}

export interface Catalog {
  format: "bot-catalog/1";
  frames: Record<Size, { w: number; h: number; outline: boolean; shadow: boolean }>;
  constants: Record<string, string>;
  slots: Record<PartSlot, Part[]>;
  names: string[];
  bayer4: number[][];
}

export interface BotTraits {
  format: "bot/1";
  seed: string;
  role: Role;
  name: string;
  palette: string;
  antenna: string;
  accessory: string;
  head: string;
  ears: string;
  screen: string;
  eyes: string;
  mouth: string;
  blush: string;
  torso: string;
  plate: string;
  pose: string;
  legs: string;
  dither: string;
}

export interface BotGrid {
  w: number;
  h: number;
  palette: string[];
  px: number[];
}

export interface AvatarInput {
  seed: string;
  role?: string | null;
  size: Size;
  scale?: number;
  label?: string;
  decorative?: boolean;
  mood?: Mood;
  pose?: string;
  accessory?: string;
  traits?: BotTraits;
}

// Unified Boop-Style Avatar Engine (format "avatar/2", version 2) -----------------------------------------------------
export type AvatarShapeId =
  | "squircle" | "hexagon" | "cloud" | "diamond" | "star" | "clover" | "heart" | "flower"
  | "drop" | "bean" | "onigiri" | "house" | "burst" | "ghost" | "cat" | "visor";

export type AvatarMode = "flat" | "skin";
export type AvatarView = "2d" | "3d";
export type AvatarEyeStyle = "classic" | "capsule" | "wide";
export type SkinCategory = "mineral" | "glaze" | "glass" | "hardware" | "craft" | "organic";
export type FlatColorId =
  | "white" | "caramel" | "coral" | "tangerine" | "amber" | "mint"
  | "teal" | "sky" | "violet" | "pink" | "slate" | "obsidian";

export type AvatarSkinId =
  // Luminous Mineral (10)
  | "adularia-moon" | "black-labradorite" | "fire-opal" | "sea-glass-jade" | "rose-kunzite"
  | "glacier-fluorite" | "amethyst-phantom" | "sunstone-aventurine" | "smoky-obsidian" | "borealis-tourmaline"
  // Glaze / Ceramic (6)
  | "obsidian-glaze" | "cobalt-glaze" | "amber-glaze" | "matcha-glaze" | "crimson-glaze" | "pearl-glaze"
  // Glass / Jelly / Iridescent (8)
  | "candy-sunset" | "prism-sky" | "frosted-ice" | "liquid-violet" | "gummy-lime"
  | "amber-honey" | "mirror-chrome" | "aurora"
  // Hardware / Terminal (7)
  | "crt-green" | "ember-terminal" | "brushed-titanium" | "anodized-copper"
  | "carbon-weave" | "blueprint-grid" | "gold-bullion"
  // Tactile / Craft (7)
  | "denim-stitch" | "corduroy-rib" | "warm-oak" | "starlight-glitter" | "holo-foil" | "matte-clay" | "terrazzo"
  // Organic / Playful (7)
  | "citrus-slice" | "kiwi-pop" | "watermelon" | "cozy-calico" | "midnight-nebula" | "sakura-bloom" | "matcha-latte";

export type ExpressionId =
  | "idle" | "bored" | "observe" | "input" | "sleep" | "wake"
  | "thinking" | "ponder" | "waiting-orbit" | "waiting-wave" | "waiting-bloom" | "waiting-pulse"
  | "tool-run" | "approval" | "streaming" | "listening" | "speaking"
  | "affirm" | "success" | "failure" | "refuse" | "inspect" | "wary" | "bow" | "shake"
  | "love" | "surprise" | "angry" | "smug" | "wink" | "dizzy" | "bounce" | "puppy" | "sneeze" | "beat" | "celebrate";

export type ExpressionGroupId = "basics" | "agent" | "feedback" | "emotions";
export type AvatarAppearance = "light" | "dark";
export type SkinLightingModel = "enamel" | "translucent";
export type EyeRenderMode = "normal" | "happy" | "x" | "spiral" | "heart" | "star";
export type SpecialOverlayKind = "voice-listen" | "orbit" | "wave" | "bloom" | "pulse" | "input" | null;

export interface AvatarSpec {
  format?: "avatar/2";
  version?: 1 | 2;
  seed: string;
  role?: Role;
  shape?: AvatarShapeId;
  roundness?: number;
  mode?: AvatarMode;
  color?: string;
  skin?: AvatarSkinId;
  view?: AvatarView;
  eyeStyle?: AvatarEyeStyle;
  eyeTint?: string | null;
  knockoutEyes?: boolean;
  crest?: boolean;
  expression?: ExpressionId;
}

export interface DefaultAvatarStyle {
  mode?: AvatarMode;
  view?: AvatarView;
  eyeStyle?: AvatarEyeStyle;
  knockoutEyes?: boolean;
  crest?: boolean;
}

export interface ResolvedAvatar {
  format: "avatar/2";
  version: 2;
  seed: string;
  role: Role;
  name: string;
  shape: AvatarShapeId;
  roundness: number;
  mode: AvatarMode;
  color: string;
  colorHex: string;
  skin: AvatarSkinId;
  view: AvatarView;
  eyeStyle: AvatarEyeStyle;
  eyeTint: string;
  resolvedEyeColor: string;
  knockoutEyes: boolean;
  crest: boolean;
  expression: ExpressionId;
  overrides: string[];
}

export interface Point2D {
  x: number;
  y: number;
}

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

export interface SkinCausticSpec {
  color: string;
  addOp: number;
  screenOp: number;
  cx: number;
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
  lightingModel?: SkinLightingModel;
  baseGrad: ReadonlyArray<readonly [number, string]>;
  darkBaseGrad?: ReadonlyArray<readonly [number, string]>;
  gradDir: readonly [number, number, number, number];
  sideColors: readonly [string, string, string];
  eyeColor: string;
  eyeGrad?: readonly [string, string];
  eyeShadow?: SkinEyeShadowSpec;
  rimTop: string;
  rimBot: string;
  glossOpacity: number;
  glowColor: string;
  bounceColor: string;
  haloColor?: string;
  haloLightOp?: number;
  haloDarkOp?: number;
  caustic?: SkinCausticSpec;
  zenith?: SkinZenithSpec;
  fresnel?: SkinFresnelSpec;
  meniscus?: SkinMeniscusSpec;
}

export interface ExpressionDef {
  id: ExpressionId;
  label: string;
  group: ExpressionGroupId;
  previewTime: number;
}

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
  size?: Size | number;
  scale?: number;
  appearance?: AvatarAppearance;
  yaw?: number;
  pitch?: number;
  lookX?: number;
  lookY?: number;
  time?: number;
  bgColor?: string | null;
  groundShadow?: boolean;
  lite?: boolean;
  label?: string;
  decorative?: boolean;
  uid?: string;
}

export interface AvatarTeamMember {
  seed: string;
  role?: string | null;
  avatar?: AvatarSpec | null;
}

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
  shapes: Array<ShapeSpec & { start: [number, number]; segments: CubicSegment[]; d: string; minX: number; maxX: number; minY: number; maxY: number; pipY: number }>;
  flatColors: FlatColorDef[];
  skinCategories: ReadonlyArray<{ id: SkinCategory; label: string }>;
  skins: SkinDef[];
  eyeStyles: Array<{ id: AvatarEyeStyle; label: string }>;
  expressions: ExpressionDef[];
}

export interface AvatarSvgInput extends RenderAvatarOptions {
  avatar: AvatarSpec | ResolvedAvatar;
}

export interface BoopBotSvgInput {
  seed: string;
  role?: string | null;
  size: Size | number;
  scale?: number;
  label?: string;
  decorative?: boolean;
  mood?: Mood;
  pose?: string;
  accessory?: string;
  traits?: BotTraits;
  avatar?: AvatarSpec | ResolvedAvatar | null;
  appearance?: AvatarAppearance;
  expression?: ExpressionId;
  groundShadow?: boolean;
}

// Constants
export const AVATAR_SHAPES: readonly AvatarShapeId[];
export const AVATAR_MODES: readonly AvatarMode[];
export const AVATAR_VIEWS: readonly AvatarView[];
export const AVATAR_EYE_STYLES: readonly AvatarEyeStyle[];
export const AVATAR_SKIN_CATEGORIES: readonly SkinCategory[];
export const AVATAR_FLAT_COLORS: readonly FlatColorId[];
export const AVATAR_SKINS: readonly AvatarSkinId[];
export const AVATAR_EXPRESSIONS: readonly ExpressionId[];
export const AVATAR_VIEWBOX: number;
export const AVATAR_CENTER: number;
export const AVATAR_BASE_Y: number;
export const DEFAULT_ROUNDNESS: number;
export const GAUSSIAN_STOPS: ReadonlyArray<readonly [number, number]>;
export const FRESNEL_RINGS: ReadonlyArray<readonly [number, number]>;
export const MENISCUS_MIN_SIZE: number;

export const SHAPES: readonly ShapeSpec[];
export const SHAPE_MAP: Record<AvatarShapeId, ShapeSpec>;
export const SHAPE_SPECS: readonly ShapeSpec[];
export const SHAPE_SPEC_MAP: Record<AvatarShapeId, ShapeSpec>;
export const FLAT_COLORS: readonly FlatColorDef[];
export const FLAT_COLOR_MAP: Record<FlatColorId, FlatColorDef>;
export const SKIN_CATEGORIES: ReadonlyArray<{ id: SkinCategory | "all"; label: string }>;
export const SKINS: readonly SkinDef[];
export const SKIN_MAP: Record<AvatarSkinId, SkinDef>;
export const EXPRESSION_DEFS: readonly ExpressionDef[];
export const EXPRESSION_MAP: Record<ExpressionId, ExpressionDef>;
export const EXPRESSION_GROUPS: ReadonlyArray<{ id: ExpressionGroupId; label: string; items: ExpressionDef[] }>;
export const CATALOG_BOOP: BoopCatalog;

// Boop functions
export function getShapeGeometry(shapeId: AvatarShapeId, roundness?: number): ShapeGeometry;
export function autoContrastEye(hex: string): string;
export function darkenHex(hex: string, factor?: number): string;
export function buildGaussianStopsSvg(hex: string, maxOp?: number): string;
export function compileSkinSvgLayers(skin: SkinDef, uid: string, shapePath: string, pxSize?: number): { defs: string; overlay: string };
export function normalizeExpression(value?: string | null): ExpressionId;
export function expressionForAgentState(state?: string | null): ExpressionId;
export function moodToExpression(mood?: Mood | null): ExpressionId;
export function buildClippedEyePath(rx: number, ry: number, top?: number, topTilt?: number, bot?: number, botTilt?: number): string;
export function buildHappyArcPath(rx: number): string;
export function buildHeartEyePath(s: number): string;
export function buildStarEyePath(r: number): string;
export function evaluateExpression(expr: ExpressionId, tSec: number, blinkAmt?: number): ExpressionPose;
export function renderSpecialOverlaySvg(kind: Exclude<SpecialOverlayKind, null>, phase: number, fill: string, stroke: string, eyeSpec: EyeBaseSpec): string;

export function normalizeShape(value?: string | null): AvatarShapeId;
export function normalizeRoundness(value?: number | null): number;
export function normalizeMode(value?: string | null): AvatarMode;
export function normalizeView(value?: string | null): AvatarView;
export function normalizeEyeStyle(value?: string | null): AvatarEyeStyle;
export function normalizeSkin(value?: string | null): AvatarSkinId;
export function normalizeFlatColor(value?: string | null): string;
export function normalizeEyeTint(value?: string | null): string;
export function parseProfileAvatar(raw: unknown, fallbackSeed?: string, fallbackRole?: string | null): AvatarSpec | null;
export function migrateV1ToV2(seed: string, role?: string | null, defaultStyle?: DefaultAvatarStyle): AvatarSpec;
export function resolveAvatar(input: AvatarSpec | { seed: string; role?: string | null }, defaultStyle?: DefaultAvatarStyle): ResolvedAvatar;
export function toProfileAvatarSpec(avatar: ResolvedAvatar): AvatarSpec;
export function withAvatarTrait(avatar: ResolvedAvatar, trait: string, value: string | number | boolean | null): ResolvedAvatar;
export function withAvatarOverrides(avatar: ResolvedAvatar, overrides?: { mood?: Mood; pose?: string; accessory?: string }): ResolvedAvatar;
export function avatarDistinct(a: ResolvedAvatar, b: ResolvedAvatar): boolean;
export function resolveTeamAvatars(members: readonly AvatarTeamMember[], defaultStyle?: DefaultAvatarStyle): ResolvedAvatar[];
export function avatarTeam(members: readonly AvatarTeamMember[], defaultStyle?: DefaultAvatarStyle): ResolvedAvatar[];
export function getEyeBaseSpec(eyeStyle: AvatarEyeStyle, geom: ShapeGeometry): EyeBaseSpec;
export function renderAvatarSvg(input: AvatarSpec | ResolvedAvatar, options?: RenderAvatarOptions): string;
export function avatarSvg(input: AvatarSvgInput): string;
export function avatarToSvg(avatar: AvatarSpec | ResolvedAvatar, options?: RenderAvatarOptions): string;
export function botSvg(input: BoopBotSvgInput): string;

// Legacy exports preserved for backward compatibility
export const CATALOG: Catalog;
export const ROLES: readonly Role[];
export const SIZES: readonly Size[];
export const SLOTS: readonly Slot[];
export const MOODS: Record<Mood, { eyes: string; mouth: string }>;
export const MENU_BAR_MARK: string[];
export function botTraits(seed: string, role?: string | null): BotTraits;
export function botTeam(members: Array<{ seed: string; role?: string | null }>): BotTraits[];
export function botGrid(traits: BotTraits, size: Size): BotGrid;
export function gridSvg(g: BotGrid, o: { scale?: number; label: string; decorative?: boolean }): string;
export function withPart(t: BotTraits, slot: PartSlot, id: string): BotTraits;
export function withOverrides(t: BotTraits, o?: { mood?: Mood; pose?: string; accessory?: string }): BotTraits;
export function compatible(cand: Part, slot: Slot, chosen: Array<[Slot, Part]>): boolean;
export function candidates(slot: PartSlot, role: Role, chosen: Array<[Slot, Part]>): Part[];
export function weightOf(part: Part, role: Role): number;
export function normalizeRole(role?: string | null): Role;
export function countCombinations(role: Role): number;
export function botName(seed: string): string;
export function h32(s: string): number;
export function hkey(...parts: Array<string | number>): number;
export function artFor(p: Part, size: Size): unknown;
export function tone(lx: number, ly: number, w: number, h: number, x: number, y: number, style: "flat" | "checker" | "bayer" | "scan", bayer: number[][]): 0 | 1 | 2;
export function rng(seed: string, stream: string): () => number;
export function markSvg(rows: string[], o?: { scale?: number; color?: string; label?: string }): string;
