// @capcomd/bot-avatar: Unified Boop-Style Avatar Engine (format "avatar/2", version 2).
// 16 cubic-Bezier silhouettes, 12 flat swatches, 45 curated pure-SVG skins (incl. 10 Luminous Mineral
// Moonstone-inspired zero-blur translucent stones), 3 eye styles, 2D/3D render modes, toggleable crest pip,
// and 36 canonical expressions. Pure TypeScript, zero dependencies, 1:1 portable to Swift CoreGraphics.
export * from "./types";
export * from "./boop-types";
export {
	SHAPES,
	SHAPE_MAP,
	SHAPE_SPECS,
	SHAPE_SPEC_MAP,
	SQUIRCLE_PARAMS,
	getShapeGeometry,
	pointsToSmoothSegments,
	pointsToSmoothPath,
	segmentsToSvgPath,
} from "./boop-shapes";
export {
	FLAT_COLORS,
	FLAT_COLOR_MAP,
	SKIN_CATEGORIES,
	SKINS,
	SKIN_MAP,
	autoContrastEye,
	darkenHex,
	buildGaussianStopsSvg,
	compileSkinSvgLayers,
} from "./boop-skins";
export {
	EXPRESSION_DEFS,
	EXPRESSION_MAP,
	EXPRESSION_GROUPS,
	normalizeExpression,
	expressionForAgentState,
	moodToExpression,
	buildClippedEyePath,
	buildHappyArcPath,
	buildHeartEyePath,
	buildStarEyePath,
	evaluateExpression,
	renderSpecialOverlaySvg,
} from "./boop-expressions";
export {
	normalizeShape,
	normalizeRoundness,
	normalizeMode,
	normalizeView,
	normalizeEyeStyle,
	normalizeSkin,
	normalizeFlatColor,
	normalizeEyeTint,
	parseProfileAvatar,
	migrateV1ToV2,
	resolveAvatar,
	toProfileAvatarSpec,
	withAvatarTrait,
	withAvatarOverrides,
	avatarDistinct,
	resolveTeamAvatars,
	avatarTeam,
	getEyeBaseSpec,
	renderAvatarSvg,
	avatarSvg,
	avatarToSvg,
	botSvg,
	type AvatarSvgInput,
	type BoopBotSvgInput,
} from "./boop-engine";
export { CATALOG_BOOP, buildBoopCatalog } from "./boop-catalog";

// Legacy helpers preserved for backward compatibility (pixel grid helpers, deterministic names, menu bar mark, hashing).
export { CATALOG } from "./catalog";
export { ANTENNA_MARK, MENU_BAR_MARK, RING_MARK, markSvg } from "./marks";
export { h32, hkey, fnv1a32, fmix32, mulberry32, rng, SEP } from "./hash";
export {
	botTraits,
	botName,
	botGrid,
	botTeam,
	gridSvg,
	gridRows,
	gridRects,
	withOverrides,
	withPart,
	distinct,
	normalizeRole,
	weightOf,
	compatible,
	candidates,
	rendezvous,
	tone,
	artFor,
	countCombinations,
	constrainedSlots,
	MOODS,
	TEAM_TRIES,
	type Mood,
	type Overrides,
	type Rendered,
	type SvgOptions,
	type AvatarInput,
} from "./engine";
