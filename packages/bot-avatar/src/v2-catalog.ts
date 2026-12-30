// Avatar Engine v2 catalog: 10 high-contrast palettes, 4 starter collections (Pixel, Sculpted, Geometric, Aura),
// 6 surface finishes, 7 textures, 4 backdrops, and curated presets. Exported to fixtures/catalog-v2.json for Swift.
import { CATALOG } from "./catalog";
import type { CatalogV2, CollectionDef, V2PaletteDef, V2SlotDef } from "./v2-types";

const V1_PALETTES = new Map(CATALOG.slots.palette.map((p) => [p.id, p]));

function v1Pal(id: string, visor: string, eye: string, eyeGlint: string, blush: string): V2PaletteDef {
	const p = V1_PALETTES.get(id)!;
	const c = p.colors!;
	return {
		id: p.id,
		label: p.label,
		weight: p.weight ?? 2,
		...(p.roles ? { roles: p.roles } : {}),
		colors: {
			body0: c.body0!, body1: c.body1!, body2: c.body2!,
			accent0: c.accent0!, accent1: c.accent1!, accent2: c.accent2!,
			trim0: c.trim0!, trim1: c.trim1!,
			deep: c.deep!, plateInk: c.plateInk!,
			visor, eye, eyeGlint, blush,
		},
	};
}

const palettes: V2PaletteDef[] = [
	v1Pal("orange", "#07101A", "#36D6DE", "#ECFFFE", "#F472B6"),
	v1Pal("purple", "#07101A", "#36D6DE", "#ECFFFE", "#F472B6"),
	v1Pal("orange-purple", "#07101A", "#36D6DE", "#ECFFFE", "#F472B6"),
	v1Pal("purple-orange", "#07101A", "#36D6DE", "#ECFFFE", "#F472B6"),
	v1Pal("lavender", "#1B0B36", "#5EE6FF", "#FFFFFF", "#F7A3DA"),
	v1Pal("steel", "#07101A", "#36D6DE", "#ECFFFE", "#F472B6"),
	v1Pal("ivory", "#1B0B36", "#36D6DE", "#FFFFFF", "#F078C8"),
	// Three surface-forward v2 palettes, all verified >= 4.5:1 highlight & >= 2.5:1 base against HUD #2E3B39.
	{
		id: "mint", label: "Mint", weight: 2, roles: { planner: 0, lead: 1, worker: 2 },
		colors: {
			body0: "#B5FCE8", body1: "#3AD8B2", body2: "#198B72",
			accent0: "#FFB566", accent1: "#FF7410", accent2: "#B84708",
			trim0: "#9457DC", trim1: "#5E2BA8",
			deep: "#0B3A32", plateInk: "#B5FCE8",
			visor: "#061614", eye: "#7BFCE2", eyeGlint: "#FFFFFF", blush: "#FF85C0",
		},
	},
	{
		id: "cobalt", label: "Cobalt", weight: 2, roles: { planner: 1, lead: 2, critic: 2 },
		colors: {
			body0: "#BDD9FF", body1: "#5C9CFF", body2: "#265BC4",
			accent0: "#7BFCE2", accent1: "#36D6DE", accent2: "#158B94",
			trim0: "#FF8533", trim1: "#C8530E",
			deep: "#10214A", plateInk: "#BDD9FF",
			visor: "#081226", eye: "#6EE7FF", eyeGlint: "#FFFFFF", blush: "#F472B6",
		},
	},
	{
		id: "rose", label: "Rose", weight: 2, roles: { planner: 0, lead: 1, critic: 2 },
		colors: {
			body0: "#FFC9E4", body1: "#F06CB2", body2: "#A62F70",
			accent0: "#CDAAF5", accent1: "#9457DC", accent2: "#5E2BA8",
			trim0: "#FF8C3B", trim1: "#C8530E",
			deep: "#42102C", plateInk: "#FFE0F0",
			visor: "#180814", eye: "#7CEBFF", eyeGlint: "#FFFFFF", blush: "#FFB3D9",
		},
	},
];

// Pixel slots mirror the v1 catalog slots (excluding palette & name, which live at top level of ResolvedAvatar).
const PIXEL_SLOT_ORDER = ["antenna", "accessory", "head", "ears", "screen", "eyes", "mouth", "blush", "torso", "plate", "pose", "legs", "dither"] as const;
const PIXEL_SLOT_LABELS: Record<(typeof PIXEL_SLOT_ORDER)[number], string> = {
	antenna: "Antenna", accessory: "Accessory", head: "Head", ears: "Ears", screen: "Screen", eyes: "Eyes",
	mouth: "Mouth", blush: "Blush", torso: "Torso", plate: "Chest plate", pose: "Pose", legs: "Legs", dither: "Dither",
};

const pixelSlots: V2SlotDef[] = PIXEL_SLOT_ORDER.map((id) => ({
	id,
	label: PIXEL_SLOT_LABELS[id],
	parts: CATALOG.slots[id].map((p) => ({
		id: p.id,
		label: p.label,
		...(p.weight !== undefined ? { weight: p.weight } : {}),
		...(p.roles ? { roles: p.roles } : {}),
	})),
}));

const sculptedSlots: V2SlotDef[] = [
	{
		id: "form", label: "Form",
		parts: [
			{ id: "dome", label: "Dome", weight: 6, roles: { planner: 8, lead: 5 } },
			{ id: "capsule", label: "Capsule", weight: 5 },
			{ id: "cube-soft", label: "Soft cube", weight: 4, roles: { critic: 6 } },
			{ id: "pebble", label: "Pebble", weight: 4 },
			{ id: "helm", label: "Helm", weight: 3, roles: { lead: 5 } },
			{ id: "totem", label: "Totem", weight: 3, roles: { worker: 5 } },
		],
	},
	{
		id: "visor", label: "Visor",
		parts: [
			{ id: "pill", label: "Pill", weight: 6 },
			{ id: "wide", label: "Wide", weight: 5, roles: { critic: 6 } },
			{ id: "round", label: "Round", weight: 4 },
			{ id: "split", label: "Split", weight: 3 },
		],
	},
	{
		id: "eyes", label: "Eyes",
		parts: [
			{ id: "glow-ovals", label: "Glow ovals", weight: 7 },
			{ id: "dots", label: "Dots", weight: 5 },
			{ id: "happy-arcs", label: "Happy arcs", weight: 4 },
			{ id: "wink", label: "Wink", weight: 3 },
			{ id: "scanner", label: "Scanner", weight: 3, roles: { critic: 6 } },
			{ id: "sleepy", label: "Sleepy", weight: 2 },
			{ id: "ring-optic", label: "Ring optic", weight: 3, roles: { critic: 5 } },
			{ id: "stars", label: "Stars", weight: 2, roles: { planner: 4 } },
		],
	},
	{
		id: "mouth", label: "Mouth",
		parts: [
			{ id: "smile", label: "Smile", weight: 6 },
			{ id: "minimal", label: "Minimal", weight: 5 },
			{ id: "grin", label: "Grin", weight: 3 },
			{ id: "cat", label: "Cat", weight: 2 },
			{ id: "line", label: "Flat", weight: 3, roles: { critic: 5 } },
			{ id: "none", label: "None", weight: 2 },
		],
	},
	{
		id: "ears", label: "Ears",
		parts: [
			{ id: "pods", label: "Pods", weight: 6 },
			{ id: "rings", label: "Rings", weight: 4 },
			{ id: "fins", label: "Fins", weight: 3 },
			{ id: "none", label: "None", weight: 3 },
		],
	},
	{
		id: "topper", label: "Topper",
		parts: [
			{ id: "orb-antenna", label: "Orb antenna", weight: 5, roles: { planner: 0, lead: 0 } },
			{ id: "dual-pins", label: "Dual pins", weight: 4, roles: { planner: 0, lead: 0 } },
			{ id: "halo", label: "Halo", weight: 3, roles: { planner: 0, lead: 0 } },
			{ id: "crown", label: "Crown", weight: 0, roles: { planner: 10 } },
			{ id: "flag", label: "Flag", weight: 0, roles: { lead: 10 } },
			{ id: "beanie", label: "Beanie", weight: 3, roles: { planner: 0, lead: 0, worker: 5 } },
			{ id: "none", label: "None", weight: 3, roles: { planner: 0, lead: 0 } },
		],
	},
	{
		id: "torso", label: "Torso",
		parts: [
			{ id: "egg", label: "Egg", weight: 5 },
			{ id: "barrel", label: "Barrel", weight: 4 },
			{ id: "collar", label: "Collar", weight: 4 },
		],
	},
	{
		id: "emblem", label: "Emblem",
		parts: [
			{ id: "heart", label: "Heart", weight: 4 },
			{ id: "capcomd-ring", label: "capcomd ring", weight: 5, roles: { planner: 8, lead: 6 } },
			{ id: "initial", label: "Initial", weight: 4 },
			{ id: "pulse-bar", label: "Pulse bar", weight: 4 },
			{ id: "none", label: "None", weight: 2 },
		],
	},
	{
		id: "pose", label: "Pose",
		parts: [
			{ id: "float", label: "Float", weight: 7 },
			{ id: "wave", label: "Wave", weight: 4 },
			{ id: "spark", label: "Spark", weight: 3, roles: { critic: 5 } },
			{ id: "cheer", label: "Cheer", weight: 0 },
		],
	},
];

const geometricSlots: V2SlotDef[] = [
	{
		id: "base", label: "Base",
		parts: [
			{ id: "circle", label: "Circle", weight: 5 },
			{ id: "squircle", label: "Squircle", weight: 6 },
			{ id: "hexagon", label: "Hexagon", weight: 5, roles: { critic: 6 } },
			{ id: "diamond", label: "Diamond", weight: 4, roles: { planner: 6 } },
			{ id: "arch", label: "Arch", weight: 4 },
			{ id: "iso-cube", label: "Iso cube", weight: 4, roles: { worker: 6 } },
		],
	},
	{
		id: "division", label: "Division",
		parts: [
			{ id: "half-split", label: "Half split", weight: 5 },
			{ id: "quarter-arcs", label: "Quarter arcs", weight: 5 },
			{ id: "diagonal-slice", label: "Diagonal slice", weight: 5 },
			{ id: "concentric", label: "Concentric", weight: 5 },
			{ id: "tri-facet", label: "Tri-facet", weight: 4 },
			{ id: "nested-grid", label: "Nested grid", weight: 4 },
		],
	},
	{
		id: "core", label: "Core",
		parts: [
			{ id: "dot", label: "Dot", weight: 5 },
			{ id: "aperture", label: "Aperture", weight: 5, roles: { critic: 6 } },
			{ id: "crosshair", label: "Crosshair", weight: 4 },
			{ id: "prism", label: "Prism", weight: 4, roles: { planner: 6 } },
			{ id: "minimal-eyes", label: "Minimal eyes", weight: 5 },
			{ id: "initial", label: "Initial", weight: 4 },
		],
	},
	{
		id: "orbit", label: "Orbit",
		parts: [
			{ id: "ring", label: "Ring", weight: 5 },
			{ id: "satellites", label: "Satellites", weight: 5 },
			{ id: "brackets", label: "Brackets", weight: 4 },
			{ id: "corner-ticks", label: "Corner ticks", weight: 4 },
			{ id: "none", label: "None", weight: 3 },
		],
	},
	{
		id: "roleMark", label: "Role mark",
		parts: [
			{ id: "crown-bars", label: "Crown bars", weight: 1, roles: { planner: 10, lead: 0, worker: 0, critic: 0 } },
			{ id: "flag-chevron", label: "Flag chevron", weight: 1, roles: { lead: 10, planner: 0, worker: 0, critic: 0 } },
			{ id: "lens-notch", label: "Lens notch", weight: 2, roles: { critic: 8, planner: 0, lead: 0 } },
			{ id: "modular-stud", label: "Modular stud", weight: 4, roles: { worker: 8, planner: 0, lead: 0 } },
		],
	},
	{
		id: "symmetry", label: "Symmetry",
		parts: [
			{ id: "bilateral", label: "Bilateral", weight: 5 },
			{ id: "rotational-90", label: "Rotational 90°", weight: 4 },
			{ id: "asymmetric", label: "Asymmetric", weight: 4 },
			{ id: "stacked", label: "Stacked", weight: 4 },
		],
	},
	{
		id: "stroke", label: "Stroke",
		parts: [
			{ id: "clean", label: "Clean", weight: 5 },
			{ id: "hairline", label: "Hairline", weight: 5 },
			{ id: "bold-ink", label: "Bold ink", weight: 4 },
		],
	},
];

const auraSlots: V2SlotDef[] = [
	{
		id: "silhouette", label: "Silhouette",
		parts: [
			{ id: "sphere", label: "Sphere", weight: 6 },
			{ id: "squircle-orb", label: "Squircle orb", weight: 5 },
			{ id: "droplet", label: "Droplet", weight: 4 },
			{ id: "faceted-gem", label: "Faceted gem", weight: 4, roles: { critic: 6 } },
			{ id: "ring-torus", label: "Ring torus", weight: 4, roles: { planner: 6 } },
		],
	},
	{
		id: "flow", label: "Flow",
		parts: [
			{ id: "aurora", label: "Aurora", weight: 6 },
			{ id: "eclipse", label: "Eclipse", weight: 5 },
			{ id: "nebula", label: "Nebula", weight: 5 },
			{ id: "horizon", label: "Horizon", weight: 4 },
			{ id: "prism-band", label: "Prism band", weight: 4 },
			{ id: "radial-core", label: "Radial core", weight: 5 },
		],
	},
	{
		id: "core", label: "Core",
		parts: [
			{ id: "minimal-eyes", label: "Minimal eyes", weight: 6 },
			{ id: "spark", label: "Spark", weight: 5 },
			{ id: "pulse-ring", label: "Pulse ring", weight: 5 },
			{ id: "constellation", label: "Constellation", weight: 4 },
			{ id: "initial", label: "Initial", weight: 4 },
			{ id: "pure", label: "Pure", weight: 3 },
		],
	},
	{
		id: "rim", label: "Rim",
		parts: [
			{ id: "crisp-glass", label: "Crisp glass", weight: 6 },
			{ id: "soft-bloom", label: "Soft bloom", weight: 5 },
			{ id: "double-ring", label: "Double ring", weight: 4 },
			{ id: "none", label: "None", weight: 2 },
		],
	},
	{
		id: "accent", label: "Accent",
		parts: [
			{ id: "halo", label: "Halo", weight: 1, roles: { planner: 10, lead: 0 } },
			{ id: "beacon", label: "Beacon", weight: 1, roles: { lead: 10, planner: 0 } },
			{ id: "focus-ring", label: "Focus ring", weight: 3, roles: { critic: 8, planner: 0, lead: 0 } },
			{ id: "orbit-dot", label: "Orbit dot", weight: 5, roles: { planner: 0, lead: 0 } },
			{ id: "none", label: "None", weight: 3, roles: { planner: 0, lead: 0 } },
		],
	},
	{
		id: "depth", label: "Depth",
		parts: [
			{ id: "floating", label: "Floating", weight: 5 },
			{ id: "recessed", label: "Recessed", weight: 4 },
			{ id: "layered", label: "Layered", weight: 5 },
		],
	},
];

const collections: Record<CollectionDef["id"], CollectionDef> = {
	pixel: {
		id: "pixel",
		label: "Pixel",
		tagline: "Classic retro pixel bots with optional surface passes",
		defaultSurface: { finish: "flat", texture: "dither", textureIntensity: "med", backdrop: "none" },
		slots: pixelSlots,
	},
	sculpted: {
		id: "sculpted",
		label: "Sculpted",
		tagline: "Tactile 3D vinyl, ceramic, and metallic figurine bots",
		defaultSurface: { finish: "ceramic", texture: "none", textureIntensity: "med", backdrop: "none" },
		slots: sculptedSlots,
	},
	geometric: {
		id: "geometric",
		label: "Geometric",
		tagline: "Bauhaus & architectural modernist marks",
		defaultSurface: { finish: "matte", texture: "grain", textureIntensity: "med", backdrop: "none" },
		slots: geometricSlots,
	},
	aura: {
		id: "aura",
		label: "Aura",
		tagline: "Luminous frosted glass & iridescent mesh orbs",
		defaultSurface: { finish: "glass", texture: "grain", textureIntensity: "med", backdrop: "none" },
		slots: auraSlots,
	},
};

export const CATALOG_V2: CatalogV2 = {
	format: "avatar-catalog/2",
	palettes,
	collections,
	finishes: [
		{ id: "flat", label: "Flat", summary: "Crisp graphic blocks, zero specular" },
		{ id: "matte", label: "Matte", summary: "Soft diffuse vinyl / paper shading" },
		{ id: "ceramic", label: "Ceramic", summary: "Glossy glaze, specular catchlight & bounce rim" },
		{ id: "metallic", label: "Metallic", summary: "Anodized brushed sheen & crisp chrome rim" },
		{ id: "glass", label: "Glass", summary: "Frosted translucent shell & inner glow" },
		{ id: "blueprint", label: "Blueprint", summary: "Technical cyan drafting wireframe" },
	],
	textures: [
		{ id: "none", label: "None", summary: "Pure clean surface" },
		{ id: "grain", label: "Grain", summary: "Fine risograph / film stipple" },
		{ id: "dither", label: "Dither", summary: "4×4 Bayer ordered halftone" },
		{ id: "scanline", label: "Scanline", summary: "CRT horizontal phosphor lines" },
		{ id: "brushed", label: "Brushed", summary: "Directional metallic micro-striations" },
		{ id: "grid", label: "Grid", summary: "Architectural drafting lattice" },
		{ id: "holo", label: "Holo", summary: "Prismatic spectral sheen bands" },
	],
	backdrops: [
		{ id: "none", label: "None" },
		{ id: "squircle", label: "Squircle" },
		{ id: "disc", label: "Disc" },
		{ id: "plinth", label: "Plinth" },
	],
	presets: [
		{ id: "classic-pixel", label: "Classic Pixel", collection: "pixel", surface: { finish: "flat", texture: "dither", textureIntensity: "med", backdrop: "none" } },
		{ id: "crt-arcade", label: "CRT Arcade", collection: "pixel", surface: { finish: "ceramic", texture: "scanline", textureIntensity: "high", backdrop: "squircle" } },
		{ id: "ceramic-toy", label: "Glazed Toy", collection: "sculpted", surface: { finish: "ceramic", texture: "none", textureIntensity: "med", backdrop: "none" } },
		{ id: "vinyl-matte", label: "Soft Vinyl", collection: "sculpted", surface: { finish: "matte", texture: "grain", textureIntensity: "med", backdrop: "plinth" } },
		{ id: "anodized-metal", label: "Anodized Metal", collection: "sculpted", surface: { finish: "metallic", texture: "brushed", textureIntensity: "med", backdrop: "disc" } },
		{ id: "bauhaus-riso", label: "Bauhaus Riso", collection: "geometric", surface: { finish: "matte", texture: "grain", textureIntensity: "high", backdrop: "none" } },
		{ id: "cad-blueprint", label: "CAD Blueprint", collection: "geometric", surface: { finish: "blueprint", texture: "grid", textureIntensity: "med", backdrop: "squircle" } },
		{ id: "liquid-glass", label: "Liquid Glass", collection: "aura", surface: { finish: "glass", texture: "grain", textureIntensity: "low", backdrop: "none" } },
		{ id: "iridescent-orb", label: "Holo Orb", collection: "aura", surface: { finish: "ceramic", texture: "holo", textureIntensity: "high", backdrop: "disc" } },
	],
};
