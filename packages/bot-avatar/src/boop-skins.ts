// 12 Flat Swatches (11 vibrant swatches from Marvin's reference + Obsidian)
// + 45 Original Curated Pure-SVG Tactile & Luminous Material Skins across 6 families:
// Luminous Mineral (10), Glaze (6), Glass & Jelly (8), Hardware (7), Craft (7), Organic (7).
// Zero feGaussianBlur; 100% declarative pattern/optical/decoration descriptors for 1:1 Swift CoreGraphics parity.
import {
	GAUSSIAN_STOPS,
	type AvatarSkinId,
	type FlatColorDef,
	type FlatColorId,
	type SkinCategory,
	type SkinDef,
} from "./boop-types";

export const FLAT_COLORS: readonly FlatColorDef[] = [
	{ id: "white",     label: "White",     hex: "#FFFFFF", eye: "#141418", side: "#B8BDC8" },
	{ id: "caramel",   label: "Caramel",   hex: "#9B7043", eye: "#141418", side: "#654625" },
	{ id: "coral",     label: "Coral",     hex: "#EA484A", eye: "#141418", side: "#9E2326" },
	{ id: "tangerine", label: "Tangerine", hex: "#EB7231", eye: "#141418", side: "#A64615" },
	{ id: "amber",     label: "Amber",     hex: "#E9993A", eye: "#141418", side: "#A4631A" },
	{ id: "mint",      label: "Mint",      hex: "#59BE77", eye: "#141418", side: "#2D7E47" },
	{ id: "teal",      label: "Teal",      hex: "#56B7A6", eye: "#141418", side: "#29796B" },
	{ id: "sky",       label: "Cobalt",    hex: "#4285F4", eye: "#141418", side: "#1E51AE" },
	{ id: "violet",    label: "Violet",    hex: "#8B60F4", eye: "#141418", side: "#5432AE" },
	{ id: "pink",      label: "Magenta",   hex: "#E94A99", eye: "#141418", side: "#9E2060" },
	{ id: "slate",     label: "Slate",     hex: "#777777", eye: "#141418", side: "#48484D" },
	{ id: "obsidian",  label: "Obsidian",  hex: "#1C1C22", eye: "#FFFFFF", side: "#0D0D12" },
];

export const FLAT_COLOR_MAP = Object.fromEntries(FLAT_COLORS.map((c) => [c.id, c])) as Record<FlatColorId, FlatColorDef>;

export const SKIN_CATEGORIES: ReadonlyArray<{ id: SkinCategory; label: string }> = [
	{ id: "mineral",  label: "Luminous Mineral" },
	{ id: "glaze",    label: "Glaze" },
	{ id: "glass",    label: "Glass & Jelly" },
	{ id: "hardware", label: "Hardware" },
	{ id: "craft",    label: "Craft" },
	{ id: "organic",  label: "Organic" },
];

const V_DIR: readonly [number, number, number, number] = [0, 0, 0, 1];
const DIAG_DIR: readonly [number, number, number, number] = [0, 0, 1, 1];

export const SKINS: readonly SkinDef[] = [
	// === 0. LUMINOUS MINERAL (10) — Moonstone-inspired zero-blur additive glass-stone optics ===
	{
		id: "adularia-moon", name: "Adularia Moon", category: "mineral", featured: true,
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#D6E2FF"], [1, "#BCCBFF"]],
		darkBaseGrad: [[0, "#C9D8FF"], [1, "#AEC0FF"]],
		sideColors: ["#B9C9F5", "#9AAEE8", "#778AD4"],
		eyeColor: "#182459",
		eyeGrad: ["#182459", "#2B3D8C"],
		eyeShadow: { color: "#1B2E80", op: 0.24 },
		rimTop: "rgba(158,232,255,0.88)", rimBot: "rgba(230,59,255,0.36)",
		glossOpacity: 0.24, glowColor: "rgba(36,84,255,0.36)", bounceColor: "rgba(28,232,255,0.44)",
		haloColor: "#2454FF", haloLightOp: 0.22, haloDarkOp: 0.58,
		caustic: { color: "#1CE8FF", addOp: 0.24, screenOp: 0.66, cx: 130, cy: 204, rx: 86, ry: 54 },
		zenith: { color: "#FFE0C2", op: 0.12 },
		fresnel: { color: "#E63BFF", op: 0.34 },
		meniscus: { color: "#9EE8FF", lightTopOp: 0.26, darkTopOp: 0.52 },
	},
	{
		id: "black-labradorite", name: "Black Labradorite", category: "mineral", featured: true,
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#171C29"], [1, "#121724"]],
		darkBaseGrad: [[0, "#1D2436"], [1, "#161B2B"]],
		sideColors: ["#25334C", "#192236", "#101624"],
		eyeColor: "#F5FAFF",
		eyeGrad: ["#F5FAFF", "#C9D7E8"],
		eyeShadow: { color: "#101A33", op: 0.34 },
		rimTop: "rgba(127,167,184,0.85)", rimBot: "rgba(138,63,168,0.46)",
		glossOpacity: 0.22, glowColor: "rgba(42,78,140,0.42)", bounceColor: "rgba(44,139,158,0.44)",
		haloColor: "#2A4E8C", haloLightOp: 0.22, haloDarkOp: 0.6,
		caustic: { color: "#2C8B9E", addOp: 0.88, screenOp: 0.12, cx: 130, cy: 204, rx: 88, ry: 56 },
		zenith: { color: "#BFA98E", op: 0.22 },
		fresnel: { color: "#8A3FA8", op: 0.86 },
		meniscus: { color: "#7FA7B8", lightTopOp: 0.28, darkTopOp: 0.56 },
		decorations: [{ kind: "labradorite-flecks" }],
	},
	{
		id: "fire-opal", name: "Fire Opal", category: "mineral", featured: true,
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#FF9E7D"], [1, "#F77E63"]],
		darkBaseGrad: [[0, "#F5835E"], [1, "#E86448"]],
		sideColors: ["#EB8268", "#CE5D46", "#A43E2D"],
		eyeColor: "#571A2B",
		eyeGrad: ["#571A2B", "#7D2B39"],
		eyeShadow: { color: "#7A1E1E", op: 0.26 },
		rimTop: "rgba(255,166,190,0.88)", rimBot: "rgba(255,41,156,0.42)",
		glossOpacity: 0.24, glowColor: "rgba(255,77,26,0.38)", bounceColor: "rgba(255,212,31,0.46)",
		haloColor: "#FF4D1A", haloLightOp: 0.22, haloDarkOp: 0.58,
		caustic: { color: "#FFD41F", addOp: 0.28, screenOp: 0.64, cx: 130, cy: 204, rx: 86, ry: 54 },
		zenith: { color: "#C8FFF4", op: 0.12 },
		fresnel: { color: "#FF299C", op: 0.36 },
		meniscus: { color: "#FFA6BE", lightTopOp: 0.26, darkTopOp: 0.52 },
		decorations: [{ kind: "fire-flash" }],
	},
	{
		id: "sea-glass-jade", name: "Sea-Glass Jade", category: "mineral", featured: true,
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#28C281"], [1, "#1CAD72"]],
		darkBaseGrad: [[0, "#0FB871"], [1, "#0A9E60"]],
		sideColors: ["#2AA874", "#188A5B", "#0F6642"],
		eyeColor: "#FFFFFF",
		eyeGrad: ["#FFFFFF", "#D9F7E7"],
		eyeShadow: { color: "#0B5C3A", op: 0.28 },
		rimTop: "rgba(153,232,200,0.88)", rimBot: "rgba(122,224,235,0.42)",
		glossOpacity: 0.22, glowColor: "rgba(11,184,117,0.36)", bounceColor: "rgba(156,242,196,0.44)",
		haloColor: "#0BB875", haloLightOp: 0.22, haloDarkOp: 0.58,
		caustic: { color: "#9CF2C4", addOp: 0.46, screenOp: 0.18, cx: 130, cy: 204, rx: 86, ry: 54 },
		zenith: { color: "#8BE398", op: 0.16 },
		fresnel: { color: "#7AE0EB", op: 0.36 },
		meniscus: { color: "#99E8C8", lightTopOp: 0.26, darkTopOp: 0.52 },
		pattern: { kind: "sea-glass-stipple", minSize: 48 },
	},
	{
		id: "rose-kunzite", name: "Rose Kunzite", category: "mineral",
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#F7B8D4"], [1, "#EA9BC0"]],
		darkBaseGrad: [[0, "#EE9CC2"], [1, "#DF7EAE"]],
		sideColors: ["#E4A1C2", "#C97CA3", "#A45B84"],
		eyeColor: "#4A1432",
		eyeGrad: ["#4A1432", "#6E244D"],
		eyeShadow: { color: "#6E1848", op: 0.24 },
		rimTop: "rgba(255,209,235,0.88)", rimBot: "rgba(185,107,255,0.4)",
		glossOpacity: 0.22, glowColor: "rgba(230,72,154,0.36)", bounceColor: "rgba(255,224,184,0.42)",
		haloColor: "#E6489A", haloLightOp: 0.22, haloDarkOp: 0.58,
		caustic: { color: "#FFE0B8", addOp: 0.34, screenOp: 0.48, cx: 130, cy: 204, rx: 86, ry: 54 },
		zenith: { color: "#D9EEFF", op: 0.14 },
		fresnel: { color: "#B96BFF", op: 0.36 },
		meniscus: { color: "#FFD1EB", lightTopOp: 0.28, darkTopOp: 0.54 },
		decorations: [{ kind: "kunzite-silk", minSize: 48 }],
	},
	{
		id: "glacier-fluorite", name: "Glacier Fluorite", category: "mineral",
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#8CC9F2"], [1, "#7E96D9"]],
		darkBaseGrad: [[0, "#6FB8EB"], [1, "#667ECC"]],
		sideColors: ["#7EB2DF", "#5D82C4", "#435E9E"],
		eyeColor: "#FFFFFF",
		eyeGrad: ["#FFFFFF", "#DCF0FF"],
		eyeShadow: { color: "#274E8A", op: 0.28 },
		rimTop: "rgba(181,240,255,0.88)", rimBot: "rgba(194,155,255,0.42)",
		glossOpacity: 0.24, glowColor: "rgba(46,140,255,0.36)", bounceColor: "rgba(107,240,255,0.44)",
		haloColor: "#2E8CFF", haloLightOp: 0.22, haloDarkOp: 0.58,
		caustic: { color: "#6BF0FF", addOp: 0.38, screenOp: 0.42, cx: 130, cy: 204, rx: 86, ry: 54 },
		zenith: { color: "#E6F9FF", op: 0.18 },
		fresnel: { color: "#C29BFF", op: 0.34 },
		meniscus: { color: "#B5F0FF", lightTopOp: 0.26, darkTopOp: 0.54 },
		decorations: [{ kind: "fluorite-bands" }],
	},
	{
		id: "amethyst-phantom", name: "Amethyst Phantom", category: "mineral", featured: true,
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#7A52E8"], [1, "#623BD4"]],
		darkBaseGrad: [[0, "#6B42E0"], [1, "#512BC4"]],
		sideColors: ["#6C49D4", "#5031B0", "#392185"],
		eyeColor: "#FFFFFF",
		eyeGrad: ["#FFFFFF", "#E6DEFF"],
		eyeShadow: { color: "#2E1575", op: 0.3 },
		rimTop: "rgba(179,196,255,0.88)", rimBot: "rgba(242,158,255,0.42)",
		glossOpacity: 0.24, glowColor: "rgba(106,43,255,0.38)", bounceColor: "rgba(156,184,255,0.42)",
		haloColor: "#6A2BFF", haloLightOp: 0.22, haloDarkOp: 0.58,
		caustic: { color: "#9CB8FF", addOp: 0.46, screenOp: 0.24, cx: 130, cy: 204, rx: 86, ry: 54 },
		zenith: { color: "#8A9CFF", op: 0.16 },
		fresnel: { color: "#F29EFF", op: 0.38 },
		meniscus: { color: "#B3C4FF", lightTopOp: 0.26, darkTopOp: 0.54 },
		decorations: [{ kind: "amethyst-chevron", minSize: 48 }],
	},
	{
		id: "sunstone-aventurine", name: "Sunstone Aventurine", category: "mineral",
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#F29B4B"], [1, "#DF7A2E"]],
		darkBaseGrad: [[0, "#EB8B34"], [1, "#D1681D"]],
		sideColors: ["#DF873C", "#BE6422", "#8E4412"],
		eyeColor: "#3D1A08",
		eyeGrad: ["#3D1A08", "#612E12"],
		eyeShadow: { color: "#6E3008", op: 0.24 },
		rimTop: "rgba(255,210,158,0.88)", rimBot: "rgba(255,179,209,0.4)",
		glossOpacity: 0.24, glowColor: "rgba(240,120,24,0.38)", bounceColor: "rgba(255,224,115,0.44)",
		haloColor: "#F07818", haloLightOp: 0.22, haloDarkOp: 0.58,
		caustic: { color: "#FFE073", addOp: 0.44, screenOp: 0.3, cx: 130, cy: 204, rx: 86, ry: 54 },
		zenith: { color: "#FFC4B0", op: 0.16 },
		fresnel: { color: "#FFB3D1", op: 0.32 },
		meniscus: { color: "#FFD29E", lightTopOp: 0.26, darkTopOp: 0.52 },
		decorations: [{ kind: "aventurine-spangles", minSize: 44 }],
	},
	{
		id: "smoky-obsidian", name: "Smoky Quartz", category: "mineral",
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#383A44"], [1, "#2B2D36"]],
		darkBaseGrad: [[0, "#555966"], [1, "#454957"]],
		sideColors: ["#4B4F5C", "#383B46", "#262830"],
		eyeColor: "#FFFFFF",
		eyeGrad: ["#FFFFFF", "#D6DCE6"],
		eyeShadow: { color: "#151820", op: 0.32 },
		rimTop: "rgba(184,196,214,0.86)", rimBot: "rgba(153,168,191,0.38)",
		glossOpacity: 0.2, glowColor: "rgba(78,90,112,0.36)", bounceColor: "rgba(168,156,142,0.36)",
		haloColor: "#4E5A70", haloLightOp: 0.22, haloDarkOp: 0.56,
		caustic: { color: "#A89C8E", addOp: 0.42, screenOp: 0, cx: 130, cy: 204, rx: 84, ry: 52 },
		zenith: { color: "#8E99AD", op: 0.16 },
		fresnel: { color: "#99A8BF", op: 0.34 },
		meniscus: { color: "#B8C4D6", lightTopOp: 0.28, darkTopOp: 0.58 },
	},
	{
		id: "borealis-tourmaline", name: "Borealis Tourmaline", category: "mineral", featured: true,
		lightingModel: "translucent", gradDir: DIAG_DIR,
		baseGrad: [[0, "#49C6B8"], [1, "#5D6ED1"]],
		darkBaseGrad: [[0, "#2BB8A8"], [1, "#4A59C4"]],
		sideColors: ["#47A5BA", "#3B70B0", "#324991"],
		eyeColor: "#09313B",
		eyeGrad: ["#09313B", "#154A59"],
		eyeShadow: { color: "#0B3B45", op: 0.26 },
		rimTop: "rgba(158,247,220,0.88)", rimBot: "rgba(255,71,200,0.42)",
		glossOpacity: 0.24, glowColor: "rgba(26,209,184,0.38)", bounceColor: "rgba(110,255,184,0.46)",
		haloColor: "#1AD1B8", haloLightOp: 0.22, haloDarkOp: 0.58,
		caustic: { color: "#6EFFB8", addOp: 0.26, screenOp: 0.56, cx: 130, cy: 204, rx: 86, ry: 54 },
		zenith: { color: "#FFB8DF", op: 0.14 },
		fresnel: { color: "#FF47C8", op: 0.36 },
		meniscus: { color: "#9EF7DC", lightTopOp: 0.26, darkTopOp: 0.54 },
	},

	// === 1. GLAZE / CERAMIC (6) ===
	{
		id: "obsidian-glaze", name: "Obsidian Glaze", category: "glaze", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#3C404B"], [0.22, "#1A1C22"], [0.68, "#0D0E12"], [1, "#262933"]],
		sideColors: ["#343844", "#16181E", "#07080A"],
		eyeColor: "#FFFFFF", rimTop: "rgba(255,255,255,0.68)", rimBot: "rgba(180,195,220,0.22)",
		glossOpacity: 0.62, glowColor: "rgba(210,220,240,0.22)", bounceColor: "rgba(165,180,210,0.28)",
		haloColor: "#5C6680",
	},
	{
		id: "cobalt-glaze", name: "Cobalt Glaze", category: "glaze", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#6BB6FF"], [0.28, "#2C75F2"], [0.76, "#1544A8"], [1, "#2B6CE2"]],
		sideColors: ["#458EF5", "#1B4CB8", "#0D296E"],
		eyeColor: "#FFFFFF", rimTop: "rgba(210,240,255,0.8)", rimBot: "rgba(120,190,255,0.34)",
		glossOpacity: 0.68, glowColor: "rgba(66,133,244,0.32)", bounceColor: "rgba(130,210,255,0.42)",
		haloColor: "#2C75F2",
	},
	{
		id: "amber-glaze", name: "Amber Glaze", category: "glaze", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#FFCC75"], [0.26, "#F48A25"], [0.76, "#B8470B"], [1, "#E06E1A"]],
		sideColors: ["#F29432", "#B54B0E", "#6B2805"],
		eyeColor: "#FFFDF8", rimTop: "rgba(255,244,210,0.84)", rimBot: "rgba(255,180,90,0.36)",
		glossOpacity: 0.64, glowColor: "rgba(244,138,37,0.34)", bounceColor: "rgba(255,205,115,0.42)",
		haloColor: "#F48A25",
	},
	{
		id: "matcha-glaze", name: "Matcha Glaze", category: "glaze", gradDir: V_DIR,
		baseGrad: [[0, "#C8F0A0"], [0.28, "#7AC95B"], [0.78, "#3B7D34"], [1, "#5FA84A"]],
		sideColors: ["#82CC64", "#46873B", "#244D20"],
		eyeColor: "#132612", rimTop: "rgba(240,255,220,0.82)", rimBot: "rgba(170,240,140,0.32)",
		glossOpacity: 0.58, glowColor: "rgba(122,201,91,0.28)", bounceColor: "rgba(195,248,150,0.38)",
		haloColor: "#5FA84A",
	},
	{
		id: "crimson-glaze", name: "Crimson Lacquer", category: "glaze", gradDir: V_DIR,
		baseGrad: [[0, "#FF8B8B"], [0.26, "#E83947"], [0.78, "#8E1123"], [1, "#C42336"]],
		sideColors: ["#E64754", "#9A1527", "#590814"],
		eyeColor: "#FFFFFF", rimTop: "rgba(255,225,225,0.82)", rimBot: "rgba(255,130,145,0.34)",
		glossOpacity: 0.7, glowColor: "rgba(232,57,71,0.32)", bounceColor: "rgba(255,155,165,0.36)",
		haloColor: "#E83947",
	},
	{
		id: "pearl-glaze", name: "Porcelain Pearl", category: "glaze", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#FFFFFF"], [0.32, "#F0EEF6"], [0.76, "#C8C5D8"], [1, "#E6E1F2"]],
		sideColors: ["#E3E0EE", "#B4AFC8", "#7D7893"],
		eyeColor: "#181822", rimTop: "rgba(255,255,255,0.95)", rimBot: "rgba(200,190,235,0.45)",
		glossOpacity: 0.62, glowColor: "rgba(220,215,245,0.28)", bounceColor: "rgba(215,230,255,0.45)",
		haloColor: "#ABA4CC",
	},

	// === 2. GLASS / JELLY / IRIDESCENT (8) ===
	{
		id: "candy-sunset", name: "Candy Sunset", category: "glass", featured: true, gradDir: [0.15, 0.05, 0.85, 0.95],
		baseGrad: [[0, "#FFE4A8"], [0.28, "#FF6EB4"], [0.64, "#7E5BFF"], [1, "#4AD8FF"]],
		sideColors: ["#FF82C0", "#7B54F5", "#3A94D6"],
		eyeColor: "#1B1136", rimTop: "rgba(255,252,240,0.92)", rimBot: "rgba(130,235,255,0.65)",
		glossOpacity: 0.78, glowColor: "rgba(255,110,180,0.38)", bounceColor: "rgba(110,235,255,0.58)",
		haloColor: "#FF6EB4",
		decorations: [{ kind: "radial-glow", cx: 170, cy: 175, rx: 68, ry: 52, color: "#69F0FF", opacity: 0.7 }],
	},
	{
		id: "prism-sky", name: "Prism Sky", category: "glass", featured: true, gradDir: [0.1, 0, 0.9, 1],
		baseGrad: [[0, "#C2FFF9"], [0.3, "#5CE1FF"], [0.68, "#4F7EFF"], [1, "#A463FF"]],
		sideColors: ["#6BE3FF", "#4772EE", "#6A3AD4"],
		eyeColor: "#FFFFFF", rimTop: "rgba(235,255,255,0.92)", rimBot: "rgba(185,140,255,0.55)",
		glossOpacity: 0.8, glowColor: "rgba(92,225,255,0.38)", bounceColor: "rgba(195,155,255,0.5)",
		haloColor: "#5CE1FF",
	},
	{
		id: "frosted-ice", name: "Frosted Ice", category: "glass", gradDir: V_DIR,
		baseGrad: [[0, "#ECF9FF"], [0.35, "#B7E6F9"], [0.78, "#73B9DE"], [1, "#A5DCF2"]],
		sideColors: ["#BEE9FA", "#7BBDE0", "#4A89AD"],
		eyeColor: "#133044", rimTop: "rgba(255,255,255,0.92)", rimBot: "rgba(210,244,255,0.55)",
		glossOpacity: 0.42, glowColor: "rgba(165,220,245,0.32)", bounceColor: "rgba(225,250,255,0.48)",
		haloColor: "#73B9DE",
		pattern: { kind: "frost" },
	},
	{
		id: "liquid-violet", name: "Liquid Violet", category: "glass", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#F0BFFF"], [0.28, "#B85CFF"], [0.74, "#641EE0"], [1, "#9848F5"]],
		sideColors: ["#C06CFF", "#6F26E0", "#3F108F"],
		eyeColor: "#FFFFFF", rimTop: "rgba(252,235,255,0.88)", rimBot: "rgba(215,155,255,0.5)",
		glossOpacity: 0.76, glowColor: "rgba(184,92,255,0.38)", bounceColor: "rgba(235,175,255,0.48)",
		haloColor: "#9848F5",
	},
	{
		id: "gummy-lime", name: "Gummy Lime", category: "glass", gradDir: V_DIR,
		baseGrad: [[0, "#EAFF8A"], [0.3, "#8CF238"], [0.78, "#36AD1C"], [1, "#6EE02B"]],
		sideColors: ["#95F244", "#3BB820", "#1E6E0E"],
		eyeColor: "#0E2D0A", rimTop: "rgba(248,255,210,0.9)", rimBot: "rgba(195,255,115,0.5)",
		glossOpacity: 0.74, glowColor: "rgba(140,242,56,0.34)", bounceColor: "rgba(215,255,120,0.5)",
		haloColor: "#6EE02B",
	},
	{
		id: "amber-honey", name: "Amber Honey", category: "glass", gradDir: V_DIR,
		baseGrad: [[0, "#FFF1A8"], [0.3, "#FFBE2E"], [0.75, "#CC6B00"], [1, "#F29D12"]],
		sideColors: ["#FFC43D", "#C96D06", "#7A3D00"],
		eyeColor: "#2B1600", rimTop: "rgba(255,250,220,0.9)", rimBot: "rgba(255,215,100,0.5)",
		glossOpacity: 0.74, glowColor: "rgba(255,190,46,0.34)", bounceColor: "rgba(255,230,130,0.52)",
		haloColor: "#F29D12",
	},
	{
		id: "mirror-chrome", name: "Mirror Chrome", category: "glass", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#FFFFFF"], [0.22, "#C8D0DF"], [0.48, "#535B6E"], [0.54, "#242834"], [0.78, "#9AA6BE"], [1, "#E6ECF7"]],
		sideColors: ["#B4BECE", "#5A6375", "#272B36"],
		eyeColor: "#FFFFFF", rimTop: "rgba(255,255,255,0.95)", rimBot: "rgba(220,235,255,0.65)",
		glossOpacity: 0.84, glowColor: "rgba(200,215,240,0.32)", bounceColor: "rgba(230,240,255,0.5)",
		haloColor: "#8E9BB5",
	},
	{
		id: "aurora", name: "Aurora Glass", category: "glass", gradDir: [0.1, 0.1, 0.9, 0.9],
		baseGrad: [[0, "#62FFD6"], [0.36, "#1CB5B8"], [0.7, "#3447B8"], [1, "#8D36D6"]],
		sideColors: ["#4DE8C5", "#2A55B8", "#521E88"],
		eyeColor: "#FFFFFF", rimTop: "rgba(195,255,240,0.88)", rimBot: "rgba(190,125,255,0.55)",
		glossOpacity: 0.72, glowColor: "rgba(56,232,195,0.34)", bounceColor: "rgba(130,255,220,0.45)",
		haloColor: "#1CB5B8",
	},

	// === 3. HARDWARE / TERMINAL (7) ===
	{
		id: "crt-green", name: "Oscilloscope CRT", category: "hardware", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#1C4030"], [0.35, "#0F261C"], [0.8, "#081510"], [1, "#143325"]],
		sideColors: ["#1C4030", "#0D2118", "#06100B"],
		eyeColor: "#72FFAA", rimTop: "rgba(130,255,180,0.62)", rimBot: "rgba(70,220,130,0.28)",
		glossOpacity: 0.45, glowColor: "rgba(74,245,148,0.3)", bounceColor: "rgba(90,255,160,0.22)",
		haloColor: "#32C773",
		pattern: { kind: "scanlines", color: "#4AF594", opacity: 0.14, darkOpacity: 0.28, crosshair: true, glowColor: "#5BFF9E", glowOpacity: 0.26 },
	},
	{
		id: "ember-terminal", name: "Ember Terminal", category: "hardware", gradDir: V_DIR,
		baseGrad: [[0, "#3D2412"], [0.35, "#221308"], [0.82, "#120A04"], [1, "#2D190A"]],
		sideColors: ["#402512", "#211208", "#0D0602"],
		eyeColor: "#FFB347", rimTop: "rgba(255,190,100,0.62)", rimBot: "rgba(255,140,40,0.26)",
		glossOpacity: 0.44, glowColor: "rgba(255,160,50,0.32)", bounceColor: "rgba(255,175,70,0.24)",
		haloColor: "#E08724",
		pattern: { kind: "scanlines", color: "#FFA834", opacity: 0.14, darkOpacity: 0.3 },
	},
	{
		id: "brushed-titanium", name: "Brushed Titanium", category: "hardware", featured: true, gradDir: DIAG_DIR,
		baseGrad: [[0, "#D2D6DE"], [0.3, "#9BA2B0"], [0.68, "#6B7280"], [1, "#AEB5C2"]],
		sideColors: ["#B0B6C2", "#707786", "#424752"],
		eyeColor: "#111318", rimTop: "rgba(255,255,255,0.82)", rimBot: "rgba(200,210,225,0.35)",
		glossOpacity: 0.48, glowColor: "rgba(180,190,210,0.22)", bounceColor: "rgba(220,230,245,0.3)",
		haloColor: "#7E8696",
		pattern: { kind: "brushed", lightColor: "#FFFFFF", lightOpacity: 0.14, darkOpacity: 0.1, spacing: 4 },
	},
	{
		id: "anodized-copper", name: "Anodized Copper", category: "hardware", gradDir: [0.1, 0, 0.9, 1],
		baseGrad: [[0, "#FFC49C"], [0.28, "#D97B48"], [0.68, "#8C401E"], [1, "#C46C3C"]],
		sideColors: ["#D97F4E", "#8F4320", "#54230D"],
		eyeColor: "#1E0D05", rimTop: "rgba(255,232,210,0.84)", rimBot: "rgba(255,175,120,0.38)",
		glossOpacity: 0.6, glowColor: "rgba(217,123,72,0.3)", bounceColor: "rgba(255,190,145,0.36)",
		haloColor: "#D97B48",
		pattern: { kind: "brushed", lightColor: "#FFF3E0", lightOpacity: 0.12, darkOpacity: 0, spacing: 4 },
	},
	{
		id: "carbon-weave", name: "Carbon Weave", category: "hardware", gradDir: V_DIR,
		baseGrad: [[0, "#363A44"], [0.35, "#20232A"], [0.85, "#121419"], [1, "#272B33"]],
		sideColors: ["#31353E", "#191C22", "#0B0C10"],
		eyeColor: "#FF8426", rimTop: "rgba(210,220,235,0.52)", rimBot: "rgba(140,150,170,0.2)",
		glossOpacity: 0.44, glowColor: "rgba(255,132,38,0.24)", bounceColor: "rgba(160,175,200,0.2)",
		haloColor: "#505666",
		pattern: { kind: "carbon" },
	},
	{
		id: "blueprint-grid", name: "Blueprint Grid", category: "hardware", gradDir: V_DIR,
		baseGrad: [[0, "#1B4B8A"], [0.4, "#103163"], [0.85, "#091E40"], [1, "#153F7A"]],
		sideColors: ["#1C4D8E", "#0F2E5C", "#071936"],
		eyeColor: "#7BE8FF", rimTop: "rgba(130,235,255,0.85)", rimBot: "rgba(90,200,255,0.4)",
		glossOpacity: 0.25, glowColor: "rgba(100,225,255,0.28)", bounceColor: "rgba(110,225,255,0.25)",
		haloColor: "#2673C9",
		pattern: { kind: "grid", color: "#7BE8FF", spacing: 18, opacity: 0.22 },
	},
	{
		id: "gold-bullion", name: "Gold Bullion", category: "hardware", featured: true, gradDir: [0.1, 0, 0.9, 1],
		baseGrad: [[0, "#FFF5B8"], [0.25, "#F5C443"], [0.55, "#B87B14"], [0.8, "#E6AD32"], [1, "#FFE68A"]],
		sideColors: ["#F0BD3C", "#A66C10", "#5E3B04"],
		eyeColor: "#1F1402", rimTop: "rgba(255,252,225,0.94)", rimBot: "rgba(255,220,120,0.5)",
		glossOpacity: 0.72, glowColor: "rgba(245,196,67,0.34)", bounceColor: "rgba(255,235,145,0.5)",
		haloColor: "#E6AD32",
	},

	// === 4. TACTILE / CRAFT (7) ===
	{
		id: "denim-stitch", name: "Denim Stitch", category: "craft", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#5A84B8"], [0.35, "#3A5E91"], [0.8, "#233D66"], [1, "#36588A"]],
		sideColors: ["#4B73A8", "#2C4B78", "#192E4D"],
		eyeColor: "#F9F5EB", rimTop: "rgba(205,225,250,0.45)", rimBot: "rgba(130,165,215,0.25)",
		glossOpacity: 0.14, glowColor: "rgba(75,115,168,0.28)", bounceColor: "rgba(155,195,240,0.22)",
		haloColor: "#3A5E91",
		pattern: { kind: "denim-twill" },
		decorations: [{ kind: "contour-stroke", scale: 0.87, stroke: "#F0B15A", strokeWidth: 3.2, dash: [9, 6], opacity: 0.9 }],
	},
	{
		id: "corduroy-rib", name: "Corduroy Rib", category: "craft", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#DFAC72"], [0.35, "#C0864A"], [0.82, "#8C5B2B"], [1, "#AF7740"]],
		sideColors: ["#C78F52", "#8F5E2E", "#5C3A19"],
		eyeColor: "#2B190B", rimTop: "rgba(255,235,205,0.52)", rimBot: "rgba(220,175,120,0.28)",
		glossOpacity: 0.15, glowColor: "rgba(192,134,74,0.28)", bounceColor: "rgba(245,205,150,0.26)",
		haloColor: "#B07740",
		pattern: { kind: "corduroy" },
	},
	{
		id: "warm-oak", name: "Warm Oak", category: "craft", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#DFB47C"], [0.35, "#BA864C"], [0.8, "#855829"], [1, "#A97740"]],
		sideColors: ["#C48F55", "#8C5E2D", "#573717"],
		eyeColor: "#362110", rimTop: "rgba(255,240,210,0.55)", rimBot: "rgba(215,170,110,0.28)",
		glossOpacity: 0.22, glowColor: "rgba(186,134,76,0.26)", bounceColor: "rgba(245,205,150,0.25)",
		haloColor: "#A97740",
		decorations: [{ kind: "wood-grain" }],
	},
	{
		id: "starlight-glitter", name: "Starlight Glitter", category: "craft", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#3D3D4E"], [0.3, "#1A1B26"], [0.78, "#0D0E15"], [1, "#262538"]],
		sideColors: ["#343548", "#171822", "#090910"],
		eyeColor: "#FFFFFF", rimTop: "rgba(255,244,215,0.72)", rimBot: "rgba(235,205,130,0.34)",
		glossOpacity: 0.64, glowColor: "rgba(245,210,120,0.26)", bounceColor: "rgba(245,215,140,0.28)",
		haloColor: "#6B618C",
		decorations: [{ kind: "starlight-glitter" }],
	},
	{
		id: "holo-foil", name: "Holographic Foil", category: "craft", gradDir: DIAG_DIR,
		baseGrad: [[0, "#C7F9FF"], [0.25, "#FFD1F6"], [0.5, "#FFF5B8"], [0.75, "#B7FFD8"], [1, "#C5C9FF"]],
		sideColors: ["#E2D8FF", "#A7C8E8", "#7888B8"],
		eyeColor: "#19182B", rimTop: "rgba(255,255,255,0.95)", rimBot: "rgba(215,220,255,0.65)",
		glossOpacity: 0.72, glowColor: "rgba(210,230,255,0.34)", bounceColor: "rgba(255,225,250,0.48)",
		haloColor: "#A5B8FF",
	},
	{
		id: "matte-clay", name: "Terracotta Clay", category: "craft", gradDir: V_DIR,
		baseGrad: [[0, "#EB9B7E"], [0.35, "#D47353"], [0.85, "#9F4A30"], [1, "#BE6144"]],
		sideColors: ["#D97D5E", "#9E4C32", "#662E1C"],
		eyeColor: "#26100A", rimTop: "rgba(255,230,215,0.45)", rimBot: "rgba(235,165,135,0.2)",
		glossOpacity: 0.12, glowColor: "rgba(212,115,83,0.26)", bounceColor: "rgba(245,180,150,0.22)",
		haloColor: "#C76848",
	},
	{
		id: "terrazzo", name: "Terrazzo Stone", category: "craft", gradDir: V_DIR,
		baseGrad: [[0, "#FAF5EC"], [0.4, "#ECE4D7"], [0.85, "#CFC4B2"], [1, "#E2D8C8"]],
		sideColors: ["#E4DCCF", "#BFB4A2", "#8C8170"],
		eyeColor: "#1F1C18", rimTop: "rgba(255,255,255,0.8)", rimBot: "rgba(215,200,180,0.35)",
		glossOpacity: 0.24, glowColor: "rgba(236,228,215,0.24)", bounceColor: "rgba(250,240,225,0.35)",
		haloColor: "#B8AA96",
		decorations: [{ kind: "terrazzo-chips" }],
	},

	// === 5. ORGANIC / PLAYFUL (7) ===
	{
		id: "citrus-slice", name: "Citrus Slice", category: "organic", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#FFC45E"], [0.35, "#FF9321"], [0.8, "#D95D00"], [1, "#F57C12"]],
		sideColors: ["#FF9C2E", "#CC5A06", "#823300"],
		eyeColor: "#FFFFFF", rimTop: "rgba(255,248,225,0.88)", rimBot: "rgba(255,205,120,0.45)",
		glossOpacity: 0.62, glowColor: "rgba(255,147,33,0.36)", bounceColor: "rgba(255,220,135,0.45)",
		haloColor: "#FF9321",
		decorations: [
			{ kind: "citrus-segments" },
			{ kind: "contour-stroke", stroke: "#FFF3D6", strokeWidth: 9, opacity: 0.52 },
		],
	},
	{
		id: "kiwi-pop", name: "Kiwi Pop", category: "organic", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#D9F97C"], [0.35, "#92D93B"], [0.8, "#4E8F1F"], [1, "#77BF2E"]],
		sideColors: ["#9EE046", "#569922", "#2E590F"],
		eyeColor: "#FFFFFF", rimTop: "rgba(245,255,215,0.85)", rimBot: "rgba(195,245,120,0.42)",
		glossOpacity: 0.54, glowColor: "rgba(146,217,59,0.34)", bounceColor: "rgba(220,255,145,0.42)",
		haloColor: "#77BF2E",
		decorations: [{ kind: "kiwi-seeds" }],
	},
	{
		id: "watermelon", name: "Watermelon", category: "organic", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#FF93A8"], [0.35, "#F84A6E"], [0.82, "#C72248"], [1, "#E6385E"]],
		sideColors: ["#4EC266", "#2B8E42", "#175425"],
		eyeColor: "#FFFFFF", rimTop: "rgba(255,235,240,0.85)", rimBot: "rgba(130,235,145,0.55)",
		glossOpacity: 0.56, glowColor: "rgba(248,74,110,0.34)", bounceColor: "rgba(255,165,185,0.38)",
		haloColor: "#F84A6E",
		decorations: [
			{ kind: "contour-stroke", stroke: "#E9F9D4", strokeWidth: 18, opacity: 0.88 },
			{ kind: "contour-stroke", stroke: "#36AD4F", strokeWidth: 11, opacity: 1 },
			{ kind: "watermelon-seeds" },
		],
	},
	{
		id: "cozy-calico", name: "Cozy Calico", category: "organic", featured: true, gradDir: V_DIR,
		baseGrad: [[0, "#FFF8EE"], [0.45, "#F5E8D5"], [0.88, "#D8C5AA"], [1, "#E8DAC4"]],
		sideColors: ["#E6D5BE", "#B89E7C", "#7D654A"],
		eyeColor: "#231912", rimTop: "rgba(255,255,255,0.85)", rimBot: "rgba(240,210,175,0.35)",
		glossOpacity: 0.28, glowColor: "rgba(245,190,125,0.28)", bounceColor: "rgba(255,235,205,0.35)",
		haloColor: "#D6A16B",
		decorations: [{ kind: "calico-patches" }],
	},
	{
		id: "midnight-nebula", name: "Midnight Nebula", category: "organic", gradDir: [0.1, 0, 0.9, 1],
		baseGrad: [[0, "#2B2468"], [0.4, "#181442"], [0.82, "#0B0A24"], [1, "#251754"]],
		sideColors: ["#312875", "#171342", "#09071C"],
		eyeColor: "#E8F7FF", rimTop: "rgba(185,205,255,0.72)", rimBot: "rgba(225,120,255,0.42)",
		glossOpacity: 0.56, glowColor: "rgba(150,95,255,0.34)", bounceColor: "rgba(175,125,255,0.32)",
		haloColor: "#7848E8",
		decorations: [
			{ kind: "radial-glow", cx: 76, cy: 156, rx: 70, ry: 52, color: "#FF5CC8", opacity: 0.58 },
			{ kind: "radial-glow", cx: 166, cy: 76, rx: 64, ry: 50, color: "#3FE8FF", opacity: 0.5 },
			{ kind: "nebula-stars" },
		],
	},
	{
		id: "sakura-bloom", name: "Sakura Bloom", category: "organic", gradDir: V_DIR,
		baseGrad: [[0, "#FFEBF2"], [0.34, "#FFB8D2"], [0.8, "#E0759D"], [1, "#F59CBE"]],
		sideColors: ["#F5A7C4", "#C9638B", "#8A395B"],
		eyeColor: "#3B1424", rimTop: "rgba(255,250,252,0.9)", rimBot: "rgba(255,200,225,0.48)",
		glossOpacity: 0.48, glowColor: "rgba(255,160,198,0.34)", bounceColor: "rgba(255,220,235,0.45)",
		haloColor: "#F59CBE",
		decorations: [{ kind: "sakura-petals" }],
	},
	{
		id: "matcha-latte", name: "Matcha Latte", category: "organic", gradDir: V_DIR,
		baseGrad: [[0, "#FFFDF7"], [0.24, "#F5EEDB"], [0.54, "#95CE66"], [1, "#4C8B35"]],
		sideColors: ["#DCE2C8", "#7FB855", "#3F732B"],
		eyeColor: "#1C2E14", rimTop: "rgba(255,255,250,0.9)", rimBot: "rgba(175,230,135,0.4)",
		glossOpacity: 0.36, glowColor: "rgba(156,211,108,0.28)", bounceColor: "rgba(215,248,180,0.36)",
		haloColor: "#7FB855",
		decorations: [{ kind: "latte-foam" }],
	},
];

export const SKIN_MAP = Object.fromEntries(SKINS.map((s) => [s.id, s])) as Record<AvatarSkinId, SkinDef>;

/** Compute WCAG-friendly dark/light eye color for any custom `#RRGGBB` flat swatch. */
export function autoContrastEye(hex: string): string {
	const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
	if (!m) return "#141418";
	const n = parseInt(m[1]!, 16);
	const chan = (c: number) => {
		const v = c / 255;
		return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
	};
	const lum = 0.2126 * chan((n >> 16) & 0xff) + 0.7152 * chan((n >> 8) & 0xff) + 0.0722 * chan(n & 0xff);
	return lum > 0.22 ? "#141418" : "#FFFFFF";
}

/** Darken a custom `#RRGGBB` color for 3D side slabs. */
export function darkenHex(hex: string, factor = 0.68): string {
	const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
	if (!m) return "#333338";
	const n = parseInt(m[1]!, 16);
	const ch = (c: number) => Math.max(0, Math.min(255, Math.round(c * factor))).toString(16).padStart(2, "0");
	return `#${ch((n >> 16) & 0xff)}${ch((n >> 8) & 0xff)}${ch(n & 0xff)}`.toUpperCase();
}

/** Build the 6-stop analytic Gaussian `<stop>` elements (`e^(-2t^2)`, zero `feGaussianBlur`). */
export function buildGaussianStopsSvg(color: string, opacityScale = 1): string {
	return GAUSSIAN_STOPS.map(([off, op]) => {
		const a = Math.round(op * opacityScale * 1000) / 1000;
		return `<stop offset="${Math.round(off * 100)}%" stop-color="${color}" stop-opacity="${a}"/>`;
	}).join("");
}

/** Compile a skin's declarative pattern & decorations into pure-SVG `<defs>` + overlay markup, respecting LOD `pxSize`. */
export function compileSkinSvgLayers(
	skin: SkinDef,
	uid: string,
	shapeD: string,
	pxSize = 64,
): { defs: string; overlay: string } {
	const defs: string[] = [];
	const overlay: string[] = [];

	if (skin.pattern) {
		const p = skin.pattern;
		switch (p.kind) {
			case "frost":
				defs.push(
					`<pattern id="${uid}-pat" width="12" height="12" patternUnits="userSpaceOnUse">` +
						`<circle cx="2" cy="3" r="0.8" fill="#ffffff" opacity="0.28"/>` +
						`<circle cx="8" cy="7" r="0.6" fill="#0e3b56" opacity="0.08"/>` +
						`<circle cx="10" cy="2" r="0.7" fill="#ffffff" opacity="0.22"/>` +
						`<circle cx="4" cy="10" r="0.6" fill="#ffffff" opacity="0.18"/>` +
						`</pattern>`,
				);
				overlay.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-pat)"/>`);
				break;
			case "sea-glass-stipple":
				if (pxSize >= (p.minSize ?? 48)) {
					defs.push(
						`<pattern id="${uid}-pat" width="14" height="14" patternUnits="userSpaceOnUse">` +
							`<circle cx="3" cy="4" r="0.85" fill="#FFFFFF" opacity="0.14"/>` +
							`<circle cx="10" cy="3" r="0.65" fill="#08422B" opacity="0.09"/>` +
							`<circle cx="7" cy="10" r="0.75" fill="#D9FFF0" opacity="0.14"/>` +
							`<circle cx="12" cy="11" r="0.6" fill="#FFFFFF" opacity="0.11"/>` +
							`</pattern>`,
					);
					overlay.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-pat)"/>`);
				}
				break;
			case "scanlines":
				defs.push(
					`<pattern id="${uid}-pat" width="8" height="6" patternUnits="userSpaceOnUse">` +
						`<rect x="0" y="0" width="8" height="2" fill="${p.color}" opacity="${p.opacity}"/>` +
						`<rect x="0" y="3" width="8" height="1" fill="#000000" opacity="${p.darkOpacity}"/>` +
						`</pattern>`,
				);
				if (p.glowColor && p.glowOpacity) {
					defs.push(
						`<radialGradient id="${uid}-patg" cx="50%" cy="50%" r="55%">` +
							`<stop offset="0%" stop-color="${p.glowColor}" stop-opacity="${p.glowOpacity}"/>` +
							`<stop offset="100%" stop-color="${p.glowColor}" stop-opacity="0"/>` +
							`</radialGradient>`,
					);
					overlay.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-patg)"/>`);
				}
				overlay.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-pat)"/>`);
				if (p.crosshair) {
					overlay.push(
						`<line x1="20" y1="126" x2="220" y2="126" stroke="${skin.eyeColor}" stroke-width="1" opacity="0.18"/>` +
							`<line x1="120" y1="26" x2="120" y2="226" stroke="${skin.eyeColor}" stroke-width="1" opacity="0.18"/>`,
					);
				}
				break;
			case "brushed":
				defs.push(
					`<pattern id="${uid}-pat" width="40" height="${p.spacing}" patternUnits="userSpaceOnUse">` +
						`<line x1="0" y1="1" x2="40" y2="1" stroke="${p.lightColor}" stroke-width="0.7" opacity="${p.lightOpacity}"/>` +
						(p.darkOpacity > 0 ? `<line x1="0" y1="3" x2="40" y2="3" stroke="#000000" stroke-width="0.6" opacity="${p.darkOpacity}"/>` : "") +
						`</pattern>`,
				);
				overlay.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-pat)"/>`);
				break;
			case "carbon":
				defs.push(
					`<pattern id="${uid}-pat" width="12" height="12" patternUnits="userSpaceOnUse">` +
						`<rect x="0" y="0" width="6" height="6" fill="#ffffff" opacity="0.07"/>` +
						`<rect x="6" y="6" width="6" height="6" fill="#ffffff" opacity="0.07"/>` +
						`<path d="M0 6 L6 0 M6 12 L12 6" stroke="#000000" stroke-width="1" opacity="0.35"/>` +
						`</pattern>`,
				);
				overlay.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-pat)"/>`);
				break;
			case "grid":
				defs.push(
					`<pattern id="${uid}-pat" width="${p.spacing}" height="${p.spacing}" patternUnits="userSpaceOnUse">` +
						`<path d="M ${p.spacing} 0 L 0 0 0 ${p.spacing}" fill="none" stroke="${p.color}" stroke-width="0.7" opacity="${p.opacity}"/>` +
						`</pattern>`,
				);
				overlay.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-pat)"/>`);
				break;
			case "denim-twill":
				defs.push(
					`<pattern id="${uid}-pat" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">` +
						`<line x1="0" y1="2" x2="8" y2="2" stroke="#ffffff" stroke-width="1" opacity="0.1"/>` +
						`<line x1="0" y1="6" x2="8" y2="6" stroke="#0d1e38" stroke-width="1" opacity="0.16"/>` +
						`</pattern>`,
				);
				overlay.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-pat)"/>`);
				break;
			case "corduroy":
				defs.push(
					`<pattern id="${uid}-pat" width="12" height="12" patternUnits="userSpaceOnUse">` +
						`<rect x="0" y="0" width="6" height="12" fill="#fff2de" opacity="0.14"/>` +
						`<rect x="6" y="0" width="3" height="12" fill="#3a2008" opacity="0.22"/>` +
						`<rect x="9" y="0" width="3" height="12" fill="#3a2008" opacity="0.08"/>` +
						`</pattern>`,
				);
				overlay.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-pat)"/>`);
				break;
		}
	}

	let glowSeq = 0;
	for (const dec of skin.decorations ?? []) {
		switch (dec.kind) {
			case "radial-glow": {
				const gid = `${uid}-dg${++glowSeq}`;
				defs.push(
					`<radialGradient id="${gid}" cx="50%" cy="50%" r="55%">` +
						`<stop offset="0%" stop-color="${dec.color}" stop-opacity="${dec.opacity}"/>` +
						`<stop offset="100%" stop-color="${dec.color}" stop-opacity="0"/>` +
						`</radialGradient>`,
				);
				overlay.push(`<ellipse cx="${dec.cx}" cy="${dec.cy}" rx="${dec.rx}" ry="${dec.ry}" fill="url(#${gid})"/>`);
				break;
			}
			case "contour-stroke": {
				const dashAttr = dec.dash ? ` stroke-dasharray="${dec.dash[0]} ${dec.dash[1]}" stroke-linecap="round"` : "";
				const opAttr = dec.opacity !== undefined && dec.opacity < 1 ? ` opacity="${dec.opacity}"` : "";
				const strokeEl = `<path d="${shapeD}" fill="none" stroke="${dec.stroke}" stroke-width="${dec.strokeWidth}"${dashAttr}${opAttr}/>`;
				if (dec.scale && dec.scale !== 1) {
					overlay.push(`<g transform="translate(120 126) scale(${dec.scale}) translate(-120 -126)">${strokeEl}</g>`);
				} else {
					overlay.push(strokeEl);
				}
				break;
			}
			case "wood-grain":
				overlay.push(
					`<g fill="none" stroke="#5A3614" stroke-linecap="round" opacity="0.22">` +
						`<path d="M 10 55 Q 120 35 230 60" stroke-width="5"/>` +
						`<path d="M 10 88 Q 115 68 230 92" stroke-width="3.5"/>` +
						`<path d="M 10 124 Q 125 144 230 118" stroke-width="4.5"/>` +
						`<path d="M 10 158 Q 120 176 230 152" stroke-width="4"/>` +
						`<path d="M 10 190 Q 120 202 230 185" stroke-width="5"/>` +
						`<ellipse cx="168" cy="76" rx="18" ry="8" stroke-width="2.5" opacity="0.65"/>` +
						`</g>`,
				);
				break;
			case "starlight-glitter":
				overlay.push(
					`<g>` +
						`<circle cx="58" cy="64" r="2.2" fill="#FFE082" opacity="0.9"/>` +
						`<circle cx="178" cy="56" r="1.8" fill="#FFFFFF" opacity="0.85"/>` +
						`<circle cx="92" cy="48" r="1.4" fill="#FFD56B" opacity="0.75"/>` +
						`<circle cx="146" cy="70" r="2.1" fill="#FFF3C4" opacity="0.8"/>` +
						`<circle cx="48" cy="148" r="2.4" fill="#FFD265" opacity="0.85"/>` +
						`<circle cx="190" cy="140" r="2" fill="#FFFFFF" opacity="0.8"/>` +
						`<circle cx="72" cy="182" r="1.6" fill="#FFE082" opacity="0.9"/>` +
						`<circle cx="132" cy="188" r="2.3" fill="#FFD265" opacity="0.85"/>` +
						`<circle cx="166" cy="176" r="1.5" fill="#FFFFFF" opacity="0.8"/>` +
						`<circle cx="110" cy="170" r="1.3" fill="#FFE8A3" opacity="0.7"/>` +
						`<path d="M180 86 l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2z" fill="#FFE28A" opacity="0.92"/>` +
						`<path d="M62 170 l1.5 4.5 4.5 1.5 -4.5 1.5 -1.5 4.5 -1.5 -4.5 -4.5 -1.5 4.5 -1.5z" fill="#FFFFFF" opacity="0.88"/>` +
						`</g>`,
				);
				break;
			case "terrazzo-chips":
				overlay.push(
					`<g opacity="0.82">` +
						`<polygon points="48,66 64,58 68,72 54,78" fill="#E66C4E"/>` +
						`<polygon points="168,54 186,62 176,76 162,68" fill="#5CA887"/>` +
						`<polygon points="104,44 120,40 124,52 108,54" fill="#E8AE46"/>` +
						`<polygon points="56,162 72,156 76,174 58,178" fill="#3B4252"/>` +
						`<polygon points="172,154 190,164 180,180 164,172" fill="#E66C4E"/>` +
						`<polygon points="118,176 138,170 144,186 122,190" fill="#5CA887"/>` +
						`<polygon points="42,118 52,110 56,126 44,128" fill="#E8AE46"/>` +
						`<polygon points="186,112 198,108 202,124 188,124" fill="#3B4252"/>` +
						`</g>`,
				);
				break;
			case "citrus-segments":
				overlay.push(
					`<g opacity="0.22" stroke="#FFF6DF" stroke-width="4" stroke-linecap="round">` +
						`<line x1="120" y1="30" x2="120" y2="222"/>` +
						`<line x1="24" y1="126" x2="216" y2="126"/>` +
						`<line x1="52" y1="58" x2="188" y2="194"/>` +
						`<line x1="188" y1="58" x2="52" y2="194"/>` +
						`</g><circle cx="120" cy="126" r="14" fill="#FFF4D6" opacity="0.26"/>`,
				);
				break;
			case "kiwi-seeds":
				overlay.push(
					`<ellipse cx="120" cy="126" rx="48" ry="44" fill="#F2FFBF" opacity="0.52"/>` +
						`<g fill="#212E12" opacity="0.72">` +
						`<ellipse cx="120" cy="60" rx="2.4" ry="4.8"/>` +
						`<ellipse cx="156" cy="70" rx="2.4" ry="4.8" transform="rotate(34 156 70)"/>` +
						`<ellipse cx="180" cy="100" rx="2.4" ry="4.8" transform="rotate(68 180 100)"/>` +
						`<ellipse cx="176" cy="146" rx="2.4" ry="4.8" transform="rotate(112 176 146)"/>` +
						`<ellipse cx="150" cy="176" rx="2.4" ry="4.8" transform="rotate(148 150 176)"/>` +
						`<ellipse cx="120" cy="186" rx="2.4" ry="4.8"/>` +
						`<ellipse cx="90" cy="176" rx="2.4" ry="4.8" transform="rotate(-148 90 176)"/>` +
						`<ellipse cx="64" cy="146" rx="2.4" ry="4.8" transform="rotate(-112 64 146)"/>` +
						`<ellipse cx="60" cy="100" rx="2.4" ry="4.8" transform="rotate(-68 60 100)"/>` +
						`<ellipse cx="84" cy="70" rx="2.4" ry="4.8" transform="rotate(-34 84 70)"/>` +
						`</g>`,
				);
				break;
			case "watermelon-seeds":
				overlay.push(
					`<g fill="#251018" opacity="0.72">` +
						`<ellipse cx="76" cy="72" rx="2.8" ry="5.2" transform="rotate(-24 76 72)"/>` +
						`<ellipse cx="164" cy="74" rx="2.8" ry="5.2" transform="rotate(24 164 74)"/>` +
						`<ellipse cx="64" cy="156" rx="2.8" ry="5.2" transform="rotate(26 64 156)"/>` +
						`<ellipse cx="176" cy="156" rx="2.8" ry="5.2" transform="rotate(-26 176 156)"/>` +
						`<ellipse cx="120" cy="178" rx="2.8" ry="5.2"/>` +
						`</g>`,
				);
				break;
			case "calico-patches":
				overlay.push(
					`<g opacity="0.92">` +
						`<ellipse cx="64" cy="64" rx="54" ry="44" fill="#E68A3C" transform="rotate(-14 64 64)"/>` +
						`<ellipse cx="182" cy="72" rx="46" ry="40" fill="#3B302A" transform="rotate(18 182 72)"/>` +
						`<ellipse cx="174" cy="176" rx="44" ry="34" fill="#E68A3C" opacity="0.78"/>` +
						`</g>`,
				);
				break;
			case "nebula-stars":
				overlay.push(
					`<g fill="#FFFFFF">` +
						`<circle cx="66" cy="66" r="1.8" opacity="0.9"/>` +
						`<circle cx="152" cy="54" r="1.4" opacity="0.8"/>` +
						`<circle cx="182" cy="158" r="2" opacity="0.85"/>` +
						`<circle cx="114" cy="182" r="1.5" opacity="0.75"/>` +
						`</g>`,
				);
				break;
			case "sakura-petals":
				overlay.push(
					`<g fill="#FFFFFF" opacity="0.34">` +
						`<ellipse cx="64" cy="64" rx="13" ry="7" transform="rotate(-32 64 64)"/>` +
						`<ellipse cx="176" cy="68" rx="11" ry="6" transform="rotate(26 176 68)"/>` +
						`<ellipse cx="168" cy="176" rx="12" ry="6.5" transform="rotate(-22 168 176)"/>` +
						`<ellipse cx="72" cy="172" rx="10" ry="5.5" transform="rotate(38 72 172)"/>` +
						`</g>`,
				);
				break;
			case "latte-foam":
				overlay.push(`<path d="M 10 92 Q 70 74, 120 90 T 230 86 L 230 0 L 10 0 Z" fill="#FFFDF8" opacity="0.34"/>`);
				break;
			// --- Luminous Mineral Pure-SVG Inclusions (zero blur, LOD-gated) ---
			case "labradorite-flecks":
				overlay.push(
					`<g fill="#F0D8A8" opacity="0.45">` +
						`<circle cx="68" cy="76" r="1.6"/>` +
						`<circle cx="174" cy="84" r="1.2"/>` +
						`<circle cx="84" cy="178" r="2"/>` +
						`<circle cx="162" cy="166" r="1.4"/>` +
						`</g>`,
				);
				break;
			case "fire-flash": {
				const gid = `${uid}-dg${++glowSeq}`;
				defs.push(
					`<radialGradient id="${gid}" cx="50%" cy="50%" r="50%">` +
						buildGaussianStopsSvg("#FFF2A6", 0.22) +
						`</radialGradient>`,
				);
				overlay.push(
					`<ellipse cx="146" cy="144" rx="64" ry="30" fill="url(#${gid})" transform="rotate(-24 146 144)" style="mix-blend-mode:plus-lighter"/>`,
				);
				break;
			}
			case "kunzite-silk":
				if (pxSize >= (dec.minSize ?? 48)) {
					overlay.push(
						`<g fill="none" stroke="#FFF4FA" stroke-width="1.4" stroke-linecap="round" opacity="0.16">` +
							`<path d="M 38 82 Q 118 62 198 92"/>` +
							`<path d="M 32 138 Q 120 118 206 146"/>` +
							`<path d="M 48 184 Q 122 168 192 188"/>` +
							`</g>`,
					);
				}
				break;
			case "fluorite-bands":
				overlay.push(
					`<g transform="rotate(-22 120 126)" fill="#E8FBFF" opacity="0.14">` +
						`<rect x="0" y="72" width="240" height="22"/>` +
						`<rect x="0" y="148" width="240" height="16"/>` +
						`</g>`,
				);
				break;
			case "amethyst-chevron":
				if (pxSize >= (dec.minSize ?? 48)) {
					overlay.push(
						`<g fill="none" stroke="#E8DBFF" stroke-width="3" stroke-linejoin="round" opacity="0.14">` +
							`<path d="M 48 156 L 120 96 L 192 156"/>` +
							`<path d="M 68 182 L 120 138 L 172 182"/>` +
							`</g>`,
					);
				}
				break;
			case "aventurine-spangles":
				if (pxSize >= (dec.minSize ?? 44)) {
					overlay.push(
						`<g opacity="0.55">` +
							`<polygon points="68,66 72,70 68,74 64,70" fill="#FFF0B3"/>` +
							`<polygon points="172,62 175,65 172,68 169,65" fill="#FFAD5C"/>` +
							`<polygon points="56,154 60,158 56,162 52,158" fill="#FFF0B3"/>` +
							`<polygon points="180,150 184,154 180,158 176,154" fill="#FFF0B3"/>` +
							`<polygon points="118,184 121,187 118,190 115,187" fill="#FFAD5C"/>` +
							`<polygon points="148,174 151,177 148,180 145,177" fill="#FFF0B3"/>` +
							`</g>`,
					);
				}
				break;
		}
	}

	return { defs: defs.join(""), overlay: overlay.join("") };
}
