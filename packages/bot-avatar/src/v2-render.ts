// Avatar Engine v2 renderers: compiles declarative AvatarScene IR to safe, self-contained inline SVG
// (with unique deterministic <defs> IDs so multiple avatars on one page never collide) and optional HTML Canvas.
import { gridRects, gridSvg, type Overrides, type SvgOptions } from "./engine";
import { h32 } from "./hash";
import type { Size } from "./types";
import { CATALOG_V2 } from "./v2-catalog";
import { avatarScene, resolveAvatar, textureDots, withAvatarOverrides } from "./v2-engine";
import type {
	AvatarFill, AvatarGradient, AvatarScene, AvatarShape, AvatarSpec, CatalogV2, ClipShape,
	ResolvedAvatar, TextureIntensity,
} from "./v2-types";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const r2 = (n: number) => Math.round(n * 100) / 100;

const SIZE_PX: Record<Size, number> = { xs: 14, small: 24, full: 32 };
const INTENSITY_ALPHA: Record<TextureIntensity, number> = { low: 0.45, med: 0.75, high: 1.0 };

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
	const a0 = (startDeg * Math.PI) / 180;
	const a1 = (endDeg * Math.PI) / 180;
	const x0 = r2(cx + r * Math.cos(a0)), y0 = r2(cy + r * Math.sin(a0));
	const x1 = r2(cx + r * Math.cos(a1)), y1 = r2(cy + r * Math.sin(a1));
	const large = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
	const sweep = endDeg >= startDeg ? 1 : 0;
	return `M${x0} ${y0}A${r2(r)} ${r2(r)} 0 ${large} ${sweep} ${x1} ${y1}`;
}

function clipElement(clip: ClipShape): string {
	if (clip.kind === "rect") return `<rect x="${clip.x}" y="${clip.y}" width="${clip.w}" height="${clip.h}" rx="${clip.rx}"/>`;
	if (clip.kind === "ellipse") return `<ellipse cx="${clip.cx}" cy="${clip.cy}" rx="${clip.rx}" ry="${clip.ry}"/>`;
	return `<polygon points="${clip.points.map(([x, y]) => `${x},${y}`).join(" ")}"/>`;
}

function gradientDef(id: string, g: AvatarGradient): string {
	const stops = g.stops
		.map((s) => `<stop offset="${r2(s.offset * 100)}%" stop-color="${s.color}"${s.opacity !== undefined ? ` stop-opacity="${r2(s.opacity)}"` : ""}/>`)
		.join("");
	if (g.type === "linear") {
		return `<linearGradient id="${id}" x1="${r2(g.x1 * 100)}%" y1="${r2(g.y1 * 100)}%" x2="${r2(g.x2 * 100)}%" y2="${r2(g.y2 * 100)}%">${stops}</linearGradient>`;
	}
	return `<radialGradient id="${id}" cx="${r2(g.cx * 100)}%" cy="${r2(g.cy * 100)}%" r="${r2(g.r * 100)}%"${g.fx !== undefined ? ` fx="${r2(g.fx * 100)}%"` : ""}${g.fy !== undefined ? ` fy="${r2(g.fy * 100)}%"` : ""}>${stops}</radialGradient>`;
}

function textureSvg(scene: AvatarScene, prefix: string, clipAttr: string): string {
	const { texture, intensity, seedHash, tint, lodScale } = scene.texturePass;
	if (texture === "none" || lodScale <= 0) return "";
	const vb = scene.viewBox;
	const s = vb / 100;
	const alpha = r2(INTENSITY_ALPHA[intensity] * lodScale);
	const out: string[] = [];

	if (texture === "grain") {
		const count = scene.size === "xs" ? 18 : scene.size === "small" ? 42 : 76;
		const pts = textureDots(seedHash, count);
		for (let i = 0; i < pts.length; i++) {
			const [x, y, rad] = pts[i]!;
			const c = i % 2 === 0 ? "#FFFFFF" : "#000000";
			out.push(`<circle cx="${r2(x * s)}" cy="${r2(y * s)}" r="${r2(rad * s)}" fill="${c}" fill-opacity="${r2(0.2 * alpha)}"/>`);
		}
	} else if (texture === "dither") {
		const step = scene.size === "xs" ? 10 : scene.size === "small" ? 7 : 5;
		const sz = r2(step * 0.48 * s);
		let d = "";
		for (let y = 4; y < 96; y += step) {
			for (let x = 4; x < 96; x += step) {
				if (((Math.round(x / step) + Math.round(y / step)) & 1) === 0) {
					d += `M${r2(x * s)} ${r2(y * s)}h${sz}v${sz}h-${sz}z`;
				}
			}
		}
		if (d) out.push(`<path fill="#000000" fill-opacity="${r2(0.18 * alpha)}" d="${d}"/>`);
	} else if (texture === "scanline") {
		const step = scene.size === "xs" ? 8 : scene.size === "small" ? 5 : 3.5;
		const h = r2(step * 0.42 * s);
		let d = "";
		for (let y = 2; y < 98; y += step) d += `M0 ${r2(y * s)}h${vb}v${h}h-${vb}z`;
		out.push(`<path fill="#000000" fill-opacity="${r2(0.28 * alpha)}" d="${d}"/>`);
	} else if (texture === "brushed") {
		const step = scene.size === "xs" ? 9 : scene.size === "small" ? 5.5 : 3.2;
		for (let y = 6; y < 94; y += step) {
			const c = Math.round(y) % 2 === 0 ? "#FFFFFF" : "#000000";
			out.push(`<line x1="${r2(4 * s)}" y1="${r2(y * s)}" x2="${r2(96 * s)}" y2="${r2((y - 3) * s)}" stroke="${c}" stroke-width="${r2(0.75 * s)}" stroke-opacity="${r2(0.16 * alpha)}"/>`);
		}
	} else if (texture === "grid") {
		const step = scene.size === "xs" ? 16 : scene.size === "small" ? 12 : 10;
		for (let p = step; p < 100; p += step) {
			out.push(
				`<line x1="${r2(p * s)}" y1="0" x2="${r2(p * s)}" y2="${vb}" stroke="${tint}" stroke-width="${r2(0.6 * s)}" stroke-opacity="${r2(0.28 * alpha)}"/>`,
				`<line x1="0" y1="${r2(p * s)}" x2="${vb}" y2="${r2(p * s)}" stroke="${tint}" stroke-width="${r2(0.6 * s)}" stroke-opacity="${r2(0.28 * alpha)}"/>`,
			);
		}
	} else if (texture === "holo") {
		const gid = `${prefix}-holo`;
		out.push(
			`<defs><linearGradient id="${gid}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#5EE6FF" stop-opacity="${r2(0.38 * alpha)}"/><stop offset="35%" stop-color="#F472B6" stop-opacity="${r2(0.34 * alpha)}"/><stop offset="68%" stop-color="#FACC15" stop-opacity="${r2(0.3 * alpha)}"/><stop offset="100%" stop-color="#A855F7" stop-opacity="${r2(0.38 * alpha)}"/></linearGradient></defs>`,
			`<rect x="0" y="0" width="${vb}" height="${vb}" fill="url(#${gid})"/>`,
		);
	}
	return out.length ? `<g${clipAttr}>${out.join("")}</g>` : "";
}

/** Compile an `AvatarScene` into a self-contained, sanitized inline SVG string. */
export function sceneSvg(scene: AvatarScene, o: SvgOptions & { label: string }): string {
	const scale = o.scale ?? 1;
	if (!Number.isFinite(scale) || scale <= 0 || scale > 16) throw new Error("bot-avatar: scale must be in (0, 16]");

	// Pure v1-compatible pixel fast path: identical `<path>`-only crisp output when no extra surface/backdrop overlays are active.
	if (
		scene.collection === "pixel" &&
		scene.pixelGrid &&
		scene.backdropShapes.length === 0 &&
		scene.finishShapes.length === 0 &&
		scene.texturePass.texture === "none"
	) {
		return gridSvg(scene.pixelGrid, { ...o, scale: Math.max(1, Math.round(scale)) });
	}

	const vb = scene.viewBox;
	const pxSide = Math.round(SIZE_PX[scene.size] * scale);
	const a11y = o.decorative ? `aria-hidden="true"` : `role="img" aria-label="${esc(o.label)}"`;
	const prefix = `av${h32(`${scene.collection}:${scene.size}:${scene.texturePass.seedHash}:${scene.surface.finish}:${scene.surface.texture}:${scene.palette.body1}`).toString(36)}`;
	const defs: string[] = [];
	let gCount = 0;

	const clipId = scene.bodyClip ? `${prefix}-clip` : null;
	if (scene.bodyClip && clipId) defs.push(`<clipPath id="${clipId}">${clipElement(scene.bodyClip)}</clipPath>`);

	const fillAttr = (fill?: AvatarFill): string => {
		if (!fill) return `fill="none"`;
		if (fill.kind === "solid") {
			return `fill="${fill.color}"${fill.opacity !== undefined && fill.opacity < 1 ? ` fill-opacity="${r2(fill.opacity)}"` : ""}`;
		}
		const id = `${prefix}-g${gCount++}`;
		defs.push(gradientDef(id, fill.gradient));
		return `fill="url(#${id})"`;
	};

	const renderShape = (sh: AvatarShape): string => {
		const clip = sh.clipToBody && clipId ? ` clip-path="url(#${clipId})"` : "";
		const op = sh.opacity !== undefined && sh.opacity < 1 ? ` opacity="${r2(sh.opacity)}"` : "";
		switch (sh.kind) {
			case "rect": {
				const st = sh.stroke ? ` stroke="${sh.stroke}" stroke-width="${r2(sh.strokeWidth ?? 1)}"` : "";
				const rx = sh.rx ? ` rx="${r2(sh.rx)}"` : "";
				return `<rect x="${r2(sh.x)}" y="${r2(sh.y)}" width="${r2(sh.w)}" height="${r2(sh.h)}"${rx} ${fillAttr(sh.fill)}${st}${op}${clip}/>`;
			}
			case "ellipse": {
				const st = sh.stroke ? ` stroke="${sh.stroke}" stroke-width="${r2(sh.strokeWidth ?? 1)}"` : "";
				return `<ellipse cx="${r2(sh.cx)}" cy="${r2(sh.cy)}" rx="${r2(sh.rx)}" ry="${r2(sh.ry)}" ${fillAttr(sh.fill)}${st}${op}${clip}/>`;
			}
			case "polygon": {
				const st = sh.stroke ? ` stroke="${sh.stroke}" stroke-width="${r2(sh.strokeWidth ?? 1)}" stroke-linejoin="round"` : "";
				const pts = sh.points.map(([x, y]) => `${r2(x)},${r2(y)}`).join(" ");
				return `<polygon points="${pts}" ${fillAttr(sh.fill)}${st}${op}${clip}/>`;
			}
			case "line":
				return `<line x1="${r2(sh.x1)}" y1="${r2(sh.y1)}" x2="${r2(sh.x2)}" y2="${r2(sh.y2)}" stroke="${sh.stroke}" stroke-width="${r2(sh.strokeWidth)}"${sh.cap ? ` stroke-linecap="${sh.cap}"` : ""}${op}${clip}/>`;
			case "arc":
				return `<path d="${arcPath(sh.cx, sh.cy, sh.r, sh.startDeg, sh.endDeg)}" fill="none" stroke="${sh.stroke}" stroke-width="${r2(sh.strokeWidth)}"${sh.cap ? ` stroke-linecap="${sh.cap}"` : ""}${op}${clip}/>`;
			case "path": {
				const st = sh.stroke ? ` stroke="${sh.stroke}" stroke-width="${r2(sh.strokeWidth ?? 1)}" stroke-linecap="round" stroke-linejoin="round"` : "";
				return `<path d="${sh.d}" ${fillAttr(sh.fill)}${st}${op}${clip}/>`;
			}
			case "text":
				return `<text x="${r2(sh.x)}" y="${r2(sh.y)}" fill="${sh.color}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${r2(sh.size)}" font-weight="${sh.weight === "bold" ? 700 : 600}" text-anchor="middle"${op}${clip}>${esc(sh.text)}</text>`;
		}
	};

	const parts: string[] = [];
	for (const sh of scene.backdropShapes) parts.push(renderShape(sh));

	if (scene.pixelGrid) {
		const g = scene.pixelGrid;
		const dPaths = gridRects(g).map((rs) => {
			let s = "", px = 0, py = 0;
			rs.forEach(([x, y, w, h], i) => {
				s += `${i ? `m${x - px} ${y - py}` : `M${x} ${y}`}h${w}v${h}h-${w}z`;
				px = x; py = y;
			});
			return s;
		});
		const inset = scene.backdropShapes.length && scene.surface.backdrop !== "plinth" ? ` transform="translate(${r2(vb * 0.1)} ${r2(vb * 0.1)}) scale(0.8)"` : "";
		const paths = g.palette.map((hex, i) => {
			const fill = hex.length === 9 ? `fill="${hex.slice(0, 7)}" fill-opacity="${(parseInt(hex.slice(7), 16) / 255).toFixed(2)}"` : `fill="${hex}"`;
			return `<path ${fill} d="${dPaths[i]}"/>`;
		});
		parts.push(`<g shape-rendering="crispEdges"${inset}>${paths.join("")}</g>`);
	}

	for (const sh of scene.shapes) parts.push(renderShape(sh));
	for (const sh of scene.finishShapes) parts.push(renderShape(sh));
	const texClip = clipId ? ` clip-path="url(#${clipId})"` : "";
	const tex = textureSvg(scene, prefix, texClip);
	if (tex) parts.push(tex);

	const defsBlock = defs.length ? `<defs>${defs.join("")}</defs>` : "";
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${pxSide}" height="${pxSide}" ${a11y}>${defsBlock}${parts.join("")}</svg>`;
}

export interface AvatarV2SvgInput extends SvgOptions, Overrides {
	avatar: AvatarSpec | ResolvedAvatar;
	size: Size;
}

/** High-level v2 SVG renderer: `AvatarSpec` or `ResolvedAvatar` → self-contained inline SVG string. */
export function avatarSvg(input: AvatarV2SvgInput, catalog: CatalogV2 = CATALOG_V2): string {
	const base = "overrides" in input.avatar ? input.avatar : resolveAvatar(input.avatar, catalog);
	const resolved = withAvatarOverrides(base, input, catalog);
	const scene = avatarScene(resolved, input.size, catalog);
	return sceneSvg(scene, { ...input, label: input.label ?? `${resolved.name}, ${resolved.role}` });
}
