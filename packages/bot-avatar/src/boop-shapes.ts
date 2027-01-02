// Pure deterministic cubic-Bezier vector silhouette engine for capcomd Boop-style avatars.
// All 16 silhouettes live in a 240×240 coordinate space and emit closed cubic-Bezier curves (M/C/Z),
// making every head shape 1:1 portable to Swift CoreGraphics (CGMutablePath.addCurve).
import {
	AVATAR_BASE_Y,
	AVATAR_CENTER,
	DEFAULT_ROUNDNESS,
	type AvatarShapeId,
	type CubicSegment,
	type Point2D,
	type ShapeGeometry,
	type ShapeSpec,
} from "./boop-types";

const CENTER = AVATAR_CENTER;
const BASE_Y = AVATAR_BASE_Y;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Convert a closed ring of 2D points into C1-smooth Catmull-Rom cubic Bezier segments. */
export function pointsToSmoothSegments(pts: Point2D[], tension = 1 / 6): { start: [number, number]; segments: CubicSegment[] } {
	const n = pts.length;
	if (n < 3) return { start: [0, 0], segments: [] };
	const start: [number, number] = [r2(pts[0]!.x), r2(pts[0]!.y)];
	const segments: CubicSegment[] = [];
	for (let i = 0; i < n; i++) {
		const p0 = pts[(i - 1 + n) % n]!;
		const p1 = pts[i]!;
		const p2 = pts[(i + 1) % n]!;
		const p3 = pts[(i + 2) % n]!;
		const c1x = p1.x + (p2.x - p0.x) * tension;
		const c1y = p1.y + (p2.y - p0.y) * tension;
		const c2x = p2.x - (p3.x - p1.x) * tension;
		const c2y = p2.y - (p3.y - p1.y) * tension;
		segments.push({
			cp1: [r2(c1x), r2(c1y)],
			cp2: [r2(c2x), r2(c2y)],
			to: [r2(p2.x), r2(p2.y)],
		});
	}
	return { start, segments };
}

/** Serialize cubic Bezier segments to a closed SVG path (`M … C … Z`). */
export function segmentsToSvgPath(start: [number, number], segments: CubicSegment[]): string {
	if (!segments.length) return "";
	let d = `M ${start[0]} ${start[1]}`;
	for (const seg of segments) {
		d += ` C ${seg.cp1[0]} ${seg.cp1[1]}, ${seg.cp2[0]} ${seg.cp2[1]}, ${seg.to[0]} ${seg.to[1]}`;
	}
	return `${d} Z`;
}

/** Convert a closed ring of 2D points directly into a smooth SVG cubic-Bezier path. */
export function pointsToSmoothPath(pts: Point2D[], tension = 1 / 6): string {
	const { start, segments } = pointsToSmoothSegments(pts, tension);
	return segmentsToSvgPath(start, segments);
}

function smoothRadii(arr: number[], radius: number, passes = 2): number[] {
	if (radius <= 0) return arr;
	let cur = arr.slice();
	const n = cur.length;
	for (let p = 0; p < passes; p++) {
		const next = new Array<number>(n);
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (let k = -radius; k <= radius; k++) sum += cur[(i + k + n) % n]!;
			next[i] = sum / (2 * radius + 1);
		}
		cur = next;
	}
	return cur;
}

function smoothPoints(pts: Point2D[], radius: number, passes = 2): Point2D[] {
	if (radius <= 0) return pts;
	let cur = pts.map((p) => ({ x: p.x, y: p.y }));
	const n = cur.length;
	for (let p = 0; p < passes; p++) {
		const next = new Array<Point2D>(n);
		for (let i = 0; i < n; i++) {
			let sx = 0;
			let sy = 0;
			for (let k = -radius; k <= radius; k++) {
				const q = cur[(i + k + n) % n]!;
				sx += q.x;
				sy += q.y;
			}
			next[i] = { x: sx / (2 * radius + 1), y: sy / (2 * radius + 1) };
		}
		cur = next;
	}
	return cur;
}

function resampleClosed(pts: Point2D[], count: number): Point2D[] {
	const n = pts.length;
	const lens = new Array<number>(n);
	let total = 0;
	for (let i = 0; i < n; i++) {
		const a = pts[i]!;
		const b = pts[(i + 1) % n]!;
		lens[i] = Math.hypot(b.x - a.x, b.y - a.y);
		total += lens[i]!;
	}
	const out: Point2D[] = [];
	let idx = 0;
	let acc = 0;
	for (let k = 0; k < count; k++) {
		const target = (k * total) / count;
		while (idx < n - 1 && acc + lens[idx]! < target) acc += lens[idx++]!;
		const segLen = lens[idx] || 1;
		const t = Math.max(0, Math.min(1, (target - acc) / segLen));
		const a = pts[idx]!;
		const b = pts[(idx + 1) % n]!;
		out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
	}
	return out;
}

function rotatePts(pts: Point2D[], deg: number, cx = 0, cy = 0): Point2D[] {
	if (!deg) return pts;
	const rad = (deg * Math.PI) / 180;
	const c = Math.cos(rad);
	const s = Math.sin(rad);
	return pts.map((p) => {
		const dx = p.x - cx;
		const dy = p.y - cy;
		return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
	});
}

function fitByMass(pts: Point2D[], targetSize: number, dy = 0): Point2D[] {
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (const p of pts) {
		if (p.x < minX) minX = p.x;
		if (p.x > maxX) maxX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.y > maxY) maxY = p.y;
	}
	const scale = targetSize / Math.max(maxX - minX, maxY - minY);
	let area2 = 0;
	let cx = 0;
	let cy = 0;
	const n = pts.length;
	for (let i = 0; i < n; i++) {
		const a = pts[i]!;
		const b = pts[(i + 1) % n]!;
		const cross = a.x * b.y - b.x * a.y;
		area2 += cross;
		cx += (a.x + b.x) * cross;
		cy += (a.y + b.y) * cross;
	}
	if (Math.abs(area2) > 1e-4) {
		cx /= 3 * area2;
		cy /= 3 * area2;
	} else {
		cx = (minX + maxX) / 2;
		cy = (minY + maxY) / 2;
	}
	const bx = (minX + maxX) / 2;
	const by = (minY + maxY) / 2;
	const ox = cx * 0.65 + bx * 0.35;
	const oy = cy * 0.65 + by * 0.35;
	return pts.map((p) => ({
		x: CENTER + (p.x - ox) * scale,
		y: BASE_Y + dy + (p.y - oy) * scale,
	}));
}

/**
 * Exact analytical corner-fillet polygon builder: keeps polygon edges crisp and unmistakable
 * (with optional subtle organic edge bow) while rounding vertices with smooth fillets.
 */
function filletPolygon(verts: Point2D[], radius: number, bow = 0.03): Point2D[] {
	const n = verts.length;
	const pts: Point2D[] = [];
	for (let i = 0; i < n; i++) {
		const prev = verts[(i - 1 + n) % n]!;
		const cur = verts[i]!;
		const next = verts[(i + 1) % n]!;
		const v1x = prev.x - cur.x;
		const v1y = prev.y - cur.y;
		const v2x = next.x - cur.x;
		const v2y = next.y - cur.y;
		const l1 = Math.hypot(v1x, v1y) || 1;
		const l2 = Math.hypot(v2x, v2y) || 1;
		const u1x = v1x / l1;
		const u1y = v1y / l1;
		const u2x = v2x / l2;
		const u2y = v2y / l2;
		const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
		const halfAngle = Math.acos(dot) / 2;
		const maxTrim = Math.min(l1, l2) * 0.44;
		const trim = Math.min(maxTrim, radius / Math.max(0.15, Math.tan(halfAngle)));

		const ax = cur.x + u1x * trim;
		const ay = cur.y + u1y * trim;
		const bx = cur.x + u2x * trim;
		const by = cur.y + u2y * trim;

		const arcSteps = 8;
		for (let s = 0; s <= arcSteps; s++) {
			const t = s / arcSteps;
			const omt = 1 - t;
			pts.push({
				x: omt * omt * ax + 2 * omt * t * cur.x + t * t * bx,
				y: omt * omt * ay + 2 * omt * t * cur.y + t * t * by,
			});
		}

		const nxPrev = cur;
		const nxCur = next;
		const nxNext = verts[(i + 2) % n]!;
		const w1x = nxPrev.x - nxCur.x;
		const w1y = nxPrev.y - nxCur.y;
		const w2x = nxNext.x - nxCur.x;
		const w2y = nxNext.y - nxCur.y;
		const wl1 = Math.hypot(w1x, w1y) || 1;
		const wl2 = Math.hypot(w2x, w2y) || 1;
		const nDot = Math.max(-1, Math.min(1, (w1x / wl1) * (w2x / wl2) + (w1y / wl1) * (w2y / wl2)));
		const nTrim = Math.min(Math.min(wl1, wl2) * 0.44, radius / Math.max(0.15, Math.tan(Math.acos(nDot) / 2)));
		const ex = nxCur.x + (w1x / wl1) * nTrim;
		const ey = nxCur.y + (w1y / wl1) * nTrim;

		const edx = ex - bx;
		const edy = ey - by;
		const edLen = Math.hypot(edx, edy);
		if (edLen > 4) {
			const outX = edy / edLen;
			const outY = -edx / edLen;
			const midSteps = 3;
			for (let s = 1; s < midSteps; s++) {
				const t = s / midSteps;
				const bulge = Math.sin(t * Math.PI) * edLen * bow;
				pts.push({
					x: bx + edx * t + outX * bulge,
					y: by + edy * t + outY * bulge,
				});
			}
		}
	}
	return pts;
}

function rayCircle(circle: { x: number; y: number; r: number }, ux: number, uy: number): number {
	const proj = circle.x * ux + circle.y * uy;
	const disc = circle.r * circle.r - (circle.x * circle.x + circle.y * circle.y - proj * proj);
	return disc >= 0 ? proj + Math.sqrt(disc) : -1;
}

function rayPoly(poly: Point2D[], ux: number, uy: number): number {
	let best = -1;
	const n = poly.length;
	for (let i = 0; i < n; i++) {
		const a = poly[i]!;
		const b = poly[(i + 1) % n]!;
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const denom = ux * dy - uy * dx;
		if (Math.abs(denom) < 1e-9) continue;
		const t = (a.x * dy - a.y * dx) / denom;
		const u = (a.x * uy - a.y * ux) / denom;
		if (t > 0 && u >= 0 && u <= 1 && t > best) best = t;
	}
	return best;
}

type PolarFn = (ux: number, uy: number, angle: number) => number;

function tracePolar(fns: PolarFn[], samples = 200, smoothRad = 3, passes = 2): Point2D[] {
	const rs = new Array<number>(samples);
	for (let i = 0; i < samples; i++) {
		const a = -Math.PI / 2 + (i * 2 * Math.PI) / samples;
		const ux = Math.cos(a);
		const uy = Math.sin(a);
		let r = 0;
		for (const fn of fns) {
			const v = fn(ux, uy, a);
			if (v > r) r = v;
		}
		rs[i] = r;
	}
	const s = smoothRadii(rs, smoothRad, passes);
	return s.map((r, i) => {
		const a = -Math.PI / 2 + (i * 2 * Math.PI) / samples;
		return { x: Math.cos(a) * r, y: Math.sin(a) * r };
	});
}

// --- 16 Hand-Tuned Silhouettes ---

function makeSquircle(roundness = DEFAULT_ROUNDNESS, width = 178, height = 162, dy = 2): Point2D[] {
	const t = Math.max(0, Math.min(100, roundness)) / 100;
	const exp = 2.0 + Math.pow(1 - t, 1.35) * 4.4;
	const rx = width / 2;
	const ry = (height + (width - height) * Math.pow(t, 1.35)) / 2;
	const count = 64;
	const pts: Point2D[] = [];
	for (let i = 0; i < count; i++) {
		const a = -Math.PI / 2 + (i * 2 * Math.PI) / count;
		const ca = Math.cos(a);
		const sa = Math.sin(a);
		pts.push({
			x: CENTER + Math.sign(ca) * Math.pow(Math.abs(ca), 2 / exp) * rx,
			y: BASE_Y + dy + Math.sign(sa) * Math.pow(Math.abs(sa), 2 / exp) * ry,
		});
	}
	return pts;
}

function makeHexagon(): Point2D[] {
	const verts: Point2D[] = [];
	for (let i = 0; i < 6; i++) {
		const a = -Math.PI / 2 + (i * Math.PI) / 3;
		verts.push({ x: Math.cos(a) * 92, y: Math.sin(a) * 96 });
	}
	const rounded = filletPolygon(verts, 20, 0.035);
	const rotated = rotatePts(rounded, -17, 0, 0);
	return resampleClosed(fitByMass(rotated, 174, 0), 64);
}

function makeCloud(): Point2D[] {
	const circles = [
		{ x: -46, y: 16, r: 42 },
		{ x: 46, y: 16, r: 42 },
		{ x: -16, y: -22, r: 42 },
		{ x: 22, y: -16, r: 38 },
	];
	const baseBox: PolarFn = (ux, uy) => {
		const rx = Math.abs(ux) > 1e-6 ? 48 / Math.abs(ux) : 999;
		const ry = uy > 1e-6 ? 58 / uy : uy < -1e-6 ? 24 / -uy : 999;
		return Math.min(rx, ry);
	};
	const pts = tracePolar([baseBox, ...circles.map((c): PolarFn => (ux, uy) => rayCircle(c, ux, uy))], 200, 3, 2);
	return resampleClosed(fitByMass(pts, 184, 3), 64);
}

function makeTiltBox(): Point2D[] {
	const s = 76;
	const verts: Point2D[] = [
		{ x: -s, y: -s },
		{ x: s, y: -s },
		{ x: s, y: s },
		{ x: -s, y: s },
	];
	const rounded = filletPolygon(verts, 24, 0.025);
	const rotated = rotatePts(rounded, -17, 0, 0);
	return resampleClosed(fitByMass(rotated, 172, 0), 60);
}

function makeSpark(): Point2D[] {
	const pts = tracePolar(
		[
			(_ux, _uy, a) => {
				const wave = 0.5 + 0.5 * Math.cos((a + Math.PI / 2) * 4);
				return 62 + 38 * Math.pow(wave, 1.7);
			},
		],
		200,
		4,
		2,
	);
	const rotated = rotatePts(pts, -6, 0, 0);
	return resampleClosed(fitByMass(rotated, 186, 0), 64);
}

function makeClover(): Point2D[] {
	const d = 34;
	const r = 50;
	const circles = [
		{ x: -d, y: -d, r },
		{ x: d, y: -d, r },
		{ x: d, y: d, r },
		{ x: -d, y: d, r },
	];
	const pts = tracePolar(
		circles.map((c): PolarFn => (ux, uy) => rayCircle(c, ux, uy)),
		200,
		3,
		2,
	);
	const rotated = rotatePts(pts, -9, 0, 0);
	return resampleClosed(fitByMass(rotated, 176, 0), 64);
}

function makeHeart(): Point2D[] {
	const pts: Point2D[] = [];
	const N = 140;
	for (let i = 0; i < N; i++) {
		const t = (i / N) * Math.PI * 2;
		const x = 16.5 * Math.pow(Math.sin(t), 3);
		const y = -(13 * Math.cos(t) - 4.2 * Math.cos(2 * t) - 1.4 * Math.cos(3 * t) - 0.4 * Math.cos(4 * t));
		pts.push({ x: x * 5.2, y: y * 4.9 });
	}
	const smoothed = smoothPoints(pts, 5, 3);
	const rotated = rotatePts(smoothed, -11, 0, 0);
	return resampleClosed(fitByMass(rotated, 176, 2), 60);
}

function makeFlower(): Point2D[] {
	const circles: Array<{ x: number; y: number; r: number }> = [];
	for (let i = 0; i < 5; i++) {
		const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
		circles.push({ x: Math.cos(a) * 40, y: Math.sin(a) * 40, r: 44 });
	}
	const pts = tracePolar(
		circles.map((c): PolarFn => (ux, uy) => rayCircle(c, ux, uy)),
		220,
		3,
		2,
	);
	const rotated = rotatePts(pts, -8, 0, 0);
	return resampleClosed(fitByMass(rotated, 180, 0), 64);
}

function makeDrop(): Point2D[] {
	const pts: Point2D[] = [];
	const N = 140;
	for (let i = 0; i < N; i++) {
		const t = -Math.PI / 2 + (i / N) * Math.PI * 2;
		const sn = Math.sin(t);
		const widthScale = 0.56 + 0.5 * (0.5 + 0.5 * sn) - 0.08 * Math.pow(Math.max(0, sn), 3);
		pts.push({
			x: Math.cos(t) * 86 * widthScale,
			y: Math.sin(t) * 94 + (sn < 0 ? sn * 10 : 0),
		});
	}
	const smoothed = smoothPoints(pts, 3, 2);
	const rotated = rotatePts(smoothed, -10, 0, 0);
	return resampleClosed(fitByMass(rotated, 174, 0), 56);
}

function makeBean(): Point2D[] {
	const pts: Point2D[] = [];
	const N = 80;
	const rx = 96;
	const ry = 60;
	const exp = 2.8;
	for (let i = 0; i < N; i++) {
		const a = -Math.PI / 2 + (i * 2 * Math.PI) / N;
		const ca = Math.cos(a);
		const sa = Math.sin(a);
		const x = Math.sign(ca) * Math.pow(Math.abs(ca), 2 / exp) * rx;
		const y = Math.sign(sa) * Math.pow(Math.abs(sa), 2 / exp) * ry + (x / rx) * (x / rx) * 6;
		pts.push({ x, y });
	}
	const rotated = rotatePts(pts, -11, 0, 0);
	return resampleClosed(fitByMass(rotated, 184, 2), 56);
}

function makeOnigiri(): Point2D[] {
	const verts: Point2D[] = [
		{ x: 0, y: -90 },
		{ x: 92, y: 66 },
		{ x: -92, y: 66 },
	];
	const rounded = filletPolygon(verts, 30, 0.045);
	const rotated = rotatePts(rounded, -14, 0, 0);
	return resampleClosed(fitByMass(rotated, 178, 3), 60);
}

function makeHouse(): Point2D[] {
	const verts: Point2D[] = [
		{ x: 0, y: -88 },
		{ x: 76, y: -24 },
		{ x: 72, y: 74 },
		{ x: -72, y: 74 },
		{ x: -76, y: -24 },
	];
	const rounded = filletPolygon(verts, 20, 0.025);
	const rotated = rotatePts(rounded, -13, 0, 0);
	return resampleClosed(fitByMass(rotated, 174, 1), 60);
}

function makeBurst(): Point2D[] {
	const pts = tracePolar(
		[
			(_ux, _uy, a) => {
				const wave = 0.5 + 0.5 * Math.cos((a + Math.PI / 2) * 6);
				return 64 + 34 * Math.pow(wave, 1.45);
			},
		],
		220,
		3,
		2,
	);
	const rotated = rotatePts(pts, -12, 0, 0);
	return resampleClosed(fitByMass(rotated, 184, 0), 64);
}

function makeGhost(): Point2D[] {
	const pts: Point2D[] = [];
	for (let i = 0; i <= 36; i++) {
		const a = Math.PI + (i / 36) * Math.PI;
		pts.push({ x: Math.cos(a) * 72, y: -14 + Math.sin(a) * 72 });
	}
	for (let i = 1; i <= 8; i++) pts.push({ x: 72, y: -14 + (i / 8) * 74 });
	const waveN = 48;
	for (let i = 1; i <= waveN; i++) {
		const t = i / waveN;
		const x = 72 - t * 144;
		const y = 62 + Math.sin(t * Math.PI * 3) * 16;
		pts.push({ x, y });
	}
	for (let i = 1; i < 8; i++) pts.push({ x: -72, y: 60 - (i / 8) * 74 });
	const smoothed = smoothPoints(pts, 2, 2);
	return resampleClosed(fitByMass(smoothed, 174, 0), 64);
}

function makeCat(): Point2D[] {
	const headPoly = filletPolygon(
		[
			{ x: -64, y: -52 },
			{ x: 64, y: -52 },
			{ x: 84, y: 12 },
			{ x: 58, y: 68 },
			{ x: -58, y: 68 },
			{ x: -84, y: 12 },
		],
		22,
		0.03,
	);
	const ears = [
		{ x: -50, y: -60, r: 28 },
		{ x: 50, y: -60, r: 28 },
	];
	const pts = tracePolar([(ux, uy) => rayPoly(headPoly, ux, uy), ...ears.map((e): PolarFn => (ux, uy) => rayCircle(e, ux, uy))], 200, 3, 2);
	return resampleClosed(fitByMass(pts, 180, 2), 64);
}

function makeVisor(): Point2D[] {
	return makeSquircle(58, 190, 128, 4);
}

interface InternalShapeSpec extends ShapeSpec {
	build: (roundness?: number) => Point2D[];
}

const INTERNAL_SHAPES: readonly InternalShapeSpec[] = [
	{
		id: "squircle",
		label: "Cushion",
		supportsRoundness: true,
		defaultCrest: true,
		eyeY: 2,
		eyeScale: 1.0,
		capsuleBias: { dx: 15, dy: -3, tilt: -23 },
		slabCount: 10,
		build: (roundness = DEFAULT_ROUNDNESS) => makeSquircle(roundness, 178, 162, 2),
	},
	{
		id: "hexagon",
		label: "Hex",
		defaultCrest: false,
		eyeY: 0,
		eyeScale: 0.96,
		capsuleBias: { dx: 17, dy: -2, tilt: -24.5 },
		slabCount: 10,
		build: makeHexagon,
	},
	{
		id: "cloud",
		label: "Cloud",
		defaultCrest: false,
		eyeY: 13,
		eyeScale: 0.92,
		capsuleBias: { dx: 17, dy: 5, tilt: -21 },
		slabCount: 10,
		build: makeCloud,
	},
	{
		id: "diamond",
		label: "Tilt Box",
		defaultCrest: false,
		eyeY: 0,
		eyeScale: 0.94,
		capsuleBias: { dx: 14, dy: -2, tilt: -22 },
		slabCount: 10,
		build: makeTiltBox,
	},
	{
		id: "star",
		label: "Spark",
		defaultCrest: false,
		eyeY: 1,
		eyeScale: 0.85,
		capsuleBias: { dx: 11, dy: -1, tilt: -23 },
		slabCount: 9,
		build: makeSpark,
	},
	{
		id: "clover",
		label: "Clover",
		defaultCrest: false,
		eyeY: 0,
		eyeScale: 0.92,
		capsuleBias: { dx: 14, dy: -2, tilt: -23 },
		slabCount: 10,
		build: makeClover,
	},
	{
		id: "heart",
		label: "Heart",
		defaultCrest: false,
		eyeY: -3,
		eyeScale: 0.88,
		capsuleBias: { dx: 16, dy: -5, tilt: -23 },
		slabCount: 9,
		build: makeHeart,
	},
	{
		id: "flower",
		label: "Bloom",
		defaultCrest: false,
		eyeY: 2,
		eyeScale: 0.91,
		capsuleBias: { dx: 14, dy: 0, tilt: -23 },
		slabCount: 10,
		build: makeFlower,
	},
	{
		id: "drop",
		label: "Drop",
		defaultCrest: false,
		eyeY: 14,
		eyeScale: 0.88,
		capsuleBias: { dx: 15, dy: 4, tilt: -23 },
		slabCount: 9,
		build: makeDrop,
	},
	{
		id: "bean",
		label: "Bean",
		defaultCrest: false,
		eyeY: 1,
		eyeScale: 0.88,
		capsuleBias: { dx: 18, dy: -3, tilt: -22 },
		slabCount: 10,
		build: makeBean,
	},
	{
		id: "onigiri",
		label: "Onigiri",
		defaultCrest: false,
		eyeY: 15,
		eyeScale: 0.86,
		capsuleBias: { dx: 15, dy: 3, tilt: -24 },
		slabCount: 9,
		build: makeOnigiri,
	},
	{
		id: "house",
		label: "House",
		defaultCrest: false,
		eyeY: 8,
		eyeScale: 0.9,
		capsuleBias: { dx: 15, dy: 3, tilt: -23 },
		slabCount: 10,
		build: makeHouse,
	},
	{
		id: "burst",
		label: "Burst",
		defaultCrest: false,
		eyeY: 1,
		eyeScale: 0.86,
		capsuleBias: { dx: 14, dy: -1, tilt: -23 },
		slabCount: 9,
		build: makeBurst,
	},
	{
		id: "ghost",
		label: "Ghost",
		defaultCrest: false,
		eyeY: -8,
		eyeScale: 0.92,
		capsuleBias: { dx: 15, dy: -8, tilt: -21 },
		slabCount: 9,
		build: makeGhost,
	},
	{
		id: "cat",
		label: "Cat",
		defaultCrest: false,
		eyeY: 12,
		eyeScale: 0.92,
		capsuleBias: { dx: 15, dy: 6, tilt: -21 },
		slabCount: 9,
		build: makeCat,
	},
	{
		id: "visor",
		label: "Bot Shell",
		defaultCrest: true,
		eyeY: 5,
		eyeScale: 0.92,
		capsuleBias: { dx: 16, dy: 1, tilt: -21 },
		slabCount: 10,
		build: makeVisor,
	},
];

export const SQUIRCLE_PARAMS = { width: 178, height: 162, dy: 2 } as const;

export const SHAPE_SPECS: readonly ShapeSpec[] = INTERNAL_SHAPES.map(({ build: _build, ...spec }) => spec);
export const SHAPES = SHAPE_SPECS;

const INTERNAL_SHAPE_MAP = Object.fromEntries(INTERNAL_SHAPES.map((s) => [s.id, s])) as Record<AvatarShapeId, InternalShapeSpec>;
export const SHAPE_SPEC_MAP = Object.fromEntries(SHAPE_SPECS.map((s) => [s.id, s])) as Record<AvatarShapeId, ShapeSpec>;
export const SHAPE_MAP = SHAPE_SPEC_MAP;

const _cache = new Map<string, ShapeGeometry>();

/** Compute (and cache) deterministic closed cubic-Bezier geometry for any of the 16 silhouettes. */
export function getShapeGeometry(shapeId: AvatarShapeId, roundness = DEFAULT_ROUNDNESS): ShapeGeometry {
	const internal = INTERNAL_SHAPE_MAP[shapeId] ?? INTERNAL_SHAPE_MAP.squircle;
	const rKey = internal.supportsRoundness ? Math.max(0, Math.min(100, Math.round(roundness))) : 0;
	const key = `${internal.id}:${rKey}`;
	const hit = _cache.get(key);
	if (hit) return hit;

	const pts = internal.build(rKey);
	const { start, segments } = pointsToSmoothSegments(pts);
	const d = segmentsToSvgPath(start, segments);
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (const p of pts) {
		if (p.x < minX) minX = p.x;
		if (p.x > maxX) maxX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.y > maxY) maxY = p.y;
	}
	const { build: _build, ...spec } = internal;
	const geom: ShapeGeometry = {
		spec,
		pts,
		start,
		segments,
		d,
		minX: r2(minX),
		maxX: r2(maxX),
		minY: r2(minY),
		maxY: r2(maxY),
		pipY: r2(Math.max(22, minY - 16)),
	};
	_cache.set(key, geom);
	return geom;
}
