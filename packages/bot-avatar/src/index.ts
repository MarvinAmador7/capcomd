// @capcomd/bot-avatar: deterministic bot avatars (v1 pixel bots + v2 multi-collection 2.5D shaded engine with
// surfaces, textures, and backdrops). Pure functions, no I/O, no dependencies.
export * from "./types";
export * from "./v2-types";
export { CATALOG } from "./catalog";
export { CATALOG_V2 } from "./v2-catalog";
export { ANTENNA_MARK, MENU_BAR_MARK, RING_MARK, markSvg } from "./marks";
export { h32, hkey, fnv1a32, fmix32, mulberry32, rng, SEP } from "./hash";
export {
	botTraits, botName, botGrid, botSvg, botTeam, gridSvg, gridRows, gridRects, withOverrides, withPart, distinct, normalizeRole, weightOf, compatible, candidates, rendezvous, tone, artFor,
	countCombinations, constrainedSlots, MOODS, TEAM_TRIES, type Mood, type Overrides, type Rendered, type SvgOptions, type AvatarInput,
} from "./engine";
export {
	normalizeCollection, normalizeSurface, parseProfileAvatar, migrateV1ToV2, paletteColors,
	resolveAvatar, withAvatarTrait, switchCollection, pixelTraitsOf, withAvatarOverrides,
	avatarDistinct, avatarTeam, toProfileAvatarSpec, avatarScene, textureDots,
	type AvatarTeamMember,
} from "./v2-engine";
export { sceneSvg, avatarSvg, type AvatarV2SvgInput } from "./v2-render";
