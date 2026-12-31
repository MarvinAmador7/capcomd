// Canonical machine-readable Boop Avatar Catalog (format "avatar-catalog-boop/2").
// Exported verbatim to `fixtures/catalog-boop.json` for 1:1 Web SVG & Swift CoreGraphics parity.
import {
	AVATAR_BASE_Y,
	AVATAR_CENTER,
	AVATAR_VIEWBOX,
	DEFAULT_ROUNDNESS,
	FRESNEL_RINGS,
	GAUSSIAN_STOPS,
	MENISCUS_MIN_SIZE,
	type BoopCatalog,
} from "./boop-types";
import { EXPRESSION_DEFS } from "./boop-expressions";
import { SHAPES, SQUIRCLE_PARAMS, getShapeGeometry } from "./boop-shapes";
import { FLAT_COLORS, SKIN_CATEGORIES, SKINS } from "./boop-skins";

export function buildBoopCatalog(): BoopCatalog {
	return {
		format: "avatar-catalog-boop/2",
		viewBox: AVATAR_VIEWBOX,
		center: AVATAR_CENTER,
		baseY: AVATAR_BASE_Y,
		defaultRoundness: DEFAULT_ROUNDNESS,
		optics: {
			gaussianStops: GAUSSIAN_STOPS,
			fresnelRings: FRESNEL_RINGS,
			meniscusMinSize: MENISCUS_MIN_SIZE,
		},
		squircleParams: {
			...SQUIRCLE_PARAMS,
			defaultRoundness: DEFAULT_ROUNDNESS,
		},
		shapes: SHAPES.map((spec) => {
			const g = getShapeGeometry(spec.id, DEFAULT_ROUNDNESS);
			return {
				...spec,
				start: g.start,
				segments: g.segments,
				d: g.d,
				minX: g.minX,
				maxX: g.maxX,
				minY: g.minY,
				maxY: g.maxY,
				pipY: g.pipY,
			};
		}),
		flatColors: [...FLAT_COLORS],
		skinCategories: [...SKIN_CATEGORIES],
		skins: [...SKINS],
		eyeStyles: [
			{ id: "classic", label: "Classic" },
			{ id: "capsule", label: "Capsule" },
			{ id: "wide", label: "Wide" },
		],
		expressions: [...EXPRESSION_DEFS],
		defaults: {
			shape: "squircle",
			roundness: DEFAULT_ROUNDNESS,
			mode: "skin",
			color: "amber",
			skin: "adularia-moon",
			view: "3d",
			eyeStyle: "classic",
			knockoutEyes: false,
			crest: false,
			expression: "idle",
		},
	};
}

export const CATALOG_BOOP: BoopCatalog = buildBoopCatalog();
