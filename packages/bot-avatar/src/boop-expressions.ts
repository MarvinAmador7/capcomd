// 36 Canonical Expressions for the Unified Boop-Style Avatar Engine.
// Includes dynamic rounded eyelid half-plane clipping, special eye glyphs (happy arc, X, spiral, heart, star),
// and special center overlays (input bars, voice-listen rings, orbit dots, wave, bloom, pulse).
import type {
	ExpressionDef,
	ExpressionGroupId,
	ExpressionId,
	ExpressionPose,
	EyeBaseSpec,
	SpecialOverlayKind,
} from "./boop-types";

const r2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export const EXPRESSION_DEFS: readonly ExpressionDef[] = [
	// Basics (6)
	{ id: "idle",          label: "Idle",      group: "basics",   previewTime: 0 },
	{ id: "bored",         label: "Bored",     group: "basics",   previewTime: 0.4 },
	{ id: "observe",       label: "Observe",   group: "basics",   previewTime: 0.35 },
	{ id: "input",         label: "Input",     group: "basics",   previewTime: 0.25 },
	{ id: "sleep",         label: "Sleep",     group: "basics",   previewTime: 0 },
	{ id: "wake",          label: "Wake",      group: "basics",   previewTime: 0.55 },
	// Agent States (11)
	{ id: "thinking",      label: "Thinking",  group: "agent",    previewTime: 0.3 },
	{ id: "ponder",        label: "Ponder",    group: "agent",    previewTime: 0.3 },
	{ id: "waiting-orbit", label: "Orbit",     group: "agent",    previewTime: 0.35 },
	{ id: "waiting-wave",  label: "Wave",      group: "agent",    previewTime: 0.3 },
	{ id: "waiting-bloom", label: "Bloom",     group: "agent",    previewTime: 0.2 },
	{ id: "waiting-pulse", label: "Pulse",     group: "agent",    previewTime: 0.35 },
	{ id: "tool-run",      label: "Tool Run",  group: "agent",    previewTime: 0.12 },
	{ id: "approval",      label: "Approval",  group: "agent",    previewTime: 0.25 },
	{ id: "streaming",     label: "Streaming", group: "agent",    previewTime: 0.15 },
	{ id: "listening",     label: "Listening", group: "agent",    previewTime: 0.2 },
	{ id: "speaking",      label: "Speaking",  group: "agent",    previewTime: 0.18 },
	// Feedback (8)
	{ id: "affirm",        label: "Affirm",    group: "feedback", previewTime: 0.16 },
	{ id: "success",       label: "Success",   group: "feedback", previewTime: 0.16 },
	{ id: "failure",       label: "Failure",   group: "feedback", previewTime: 0.05 },
	{ id: "refuse",        label: "Refuse",    group: "feedback", previewTime: 0.09 },
	{ id: "inspect",       label: "Inspect",   group: "feedback", previewTime: 0.2 },
	{ id: "wary",          label: "Wary",      group: "feedback", previewTime: 0.4 },
	{ id: "bow",           label: "Bow",       group: "feedback", previewTime: 0.7 },
	{ id: "shake",         label: "Shake",     group: "feedback", previewTime: 0.06 },
	// Emotions (11)
	{ id: "love",          label: "Love",      group: "emotions", previewTime: 0.2 },
	{ id: "surprise",      label: "Surprise",  group: "emotions", previewTime: 0.05 },
	{ id: "angry",         label: "Angry",     group: "emotions", previewTime: 0.1 },
	{ id: "smug",          label: "Smug",      group: "emotions", previewTime: 0 },
	{ id: "wink",          label: "Wink",      group: "emotions", previewTime: 0 },
	{ id: "dizzy",         label: "Dizzy",     group: "emotions", previewTime: 0.2 },
	{ id: "bounce",        label: "Bounce",    group: "emotions", previewTime: 0.14 },
	{ id: "puppy",         label: "Puppy",     group: "emotions", previewTime: 0 },
	{ id: "sneeze",        label: "Sneeze",    group: "emotions", previewTime: 1.25 },
	{ id: "beat",          label: "Beat",      group: "emotions", previewTime: 0.12 },
	{ id: "celebrate",     label: "Celebrate", group: "emotions", previewTime: 0.12 },
];

export const EXPRESSION_MAP = Object.fromEntries(EXPRESSION_DEFS.map((e) => [e.id, e])) as Record<ExpressionId, ExpressionDef>;

export const EXPRESSION_GROUPS: ReadonlyArray<{ id: ExpressionGroupId; label: string; items: readonly ExpressionDef[] }> = [
	{ id: "basics",   label: "Basics",   items: EXPRESSION_DEFS.filter((e) => e.group === "basics") },
	{ id: "agent",    label: "Agent",    items: EXPRESSION_DEFS.filter((e) => e.group === "agent") },
	{ id: "feedback", label: "Feedback", items: EXPRESSION_DEFS.filter((e) => e.group === "feedback") },
	{ id: "emotions", label: "Emotions", items: EXPRESSION_DEFS.filter((e) => e.group === "emotions") },
];

/** Normalize any expression string (supports legacy prototype alias `"puppy-eyes"` → `"puppy"`). */
export function normalizeExpression(raw?: string | null): ExpressionId {
	if (!raw) return "idle";
	const k = raw.trim().toLowerCase();
	if (k === "puppy-eyes") return "puppy";
	if (Object.hasOwn(EXPRESSION_MAP, k)) return k as ExpressionId;
	return "idle";
}

/** Map capcomd runtime agent states to canonical Boop expressions. */
export function expressionForAgentState(state?: string | null): ExpressionId {
	if (!state) return "idle";
	switch (state.trim().toLowerCase()) {
		case "idle":
		case "ready":
			return "idle";
		case "typing":
		case "input":
		case "composing":
			return "input";
		case "thinking":
		case "planning":
		case "reasoning":
			return "thinking";
		case "ponder":
		case "analyzing":
			return "ponder";
		case "waiting":
		case "queued":
		case "pending":
		case "starting":
		case "booting":
			return "waiting-orbit";
		case "waiting-orbit":
		case "waiting-wave":
		case "waiting-bloom":
		case "waiting-pulse":
			return state.trim().toLowerCase() as ExpressionId;
		case "tool":
		case "tool-run":
		case "running":
		case "working":
		case "executing":
			return "tool-run";
		case "streaming":
		case "responding":
			return "streaming";
		case "approval":
		case "awaiting-approval":
		case "needs-approval":
		case "ask":
		case "blocked":
			return "approval";
		case "listening":
			return "listening";
		case "speaking":
			return "speaking";
		case "done":
		case "completed":
		case "passed":
		case "success":
		case "merged":
			return "success";
		case "error":
		case "failed":
		case "failure":
		case "crashed":
			return "failure";
		case "refused":
		case "refuse":
		case "rejected":
		case "denied":
		case "canceled":
		case "cancelled":
			return "refuse";
		case "sleep":
		case "sleeping":
		case "paused":
		case "parked":
			return "sleep";
		case "wake":
		case "waking":
		case "resumed":
			return "wake";
		case "inspect":
		case "reviewing":
		case "review":
			return "inspect";
		case "celebrate":
			return "celebrate";
		default:
			return normalizeExpression(state);
	}
}

/** Map legacy v1 Mood values (`"happy" | "sleepy" | "oops" | "love"`) to canonical expressions. */
export function moodToExpression(mood?: string | null): ExpressionId {
	switch (mood) {
		case "happy": return "success";
		case "sleepy": return "sleep";
		case "oops": return "surprise";
		case "love": return "love";
		default: return normalizeExpression(mood);
	}
}

interface ClipPt {
	x: number;
	y: number;
	corner: boolean;
}

function clipHalfPlane(poly: ClipPt[], a: number, b: number, c: number): ClipPt[] {
	const out: ClipPt[] = [];
	const n = poly.length;
	for (let i = 0; i < n; i++) {
		const cur = poly[i]!;
		const prev = poly[(i - 1 + n) % n]!;
		const dc = a * cur.x + b * cur.y + c;
		const dp = a * prev.x + b * prev.y + c;
		if (dc >= 0) {
			if (dp < 0) {
				const t = dp / (dp - dc);
				out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t, corner: true });
			}
			out.push(cur);
		} else if (dp >= 0) {
			const t = dp / (dp - dc);
			out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t, corner: true });
		}
	}
	return out;
}

/** Build a silky-smooth rounded SVG path for an eye ellipse/capsule clipped by top & bottom angled eyelids. */
export function buildClippedEyePath(
	rx: number,
	ry: number,
	topClose = 0,
	topTiltDeg = 0,
	botClose = 0,
	botTiltDeg = 0,
): string {
	const tc = clamp(topClose, 0, 0.96);
	const bc = clamp(botClose, 0, 0.96);
	if (tc + bc >= 0.96) {
		const midY = (tc - bc) * ry * 0.45;
		const w = rx * 0.92;
		const h = 3.2;
		return `M ${r2(-w + h)} ${r2(midY - h)} L ${r2(w - h)} ${r2(midY - h)} A ${h} ${h} 0 0 1 ${r2(w - h)} ${r2(midY + h)} L ${r2(-w + h)} ${r2(midY + h)} A ${h} ${h} 0 0 1 ${r2(-w + h)} ${r2(midY - h)} Z`;
	}
	if (tc < 0.01 && bc < 0.01) {
		if (ry / rx > 1.7) {
			const r = rx;
			const straight = Math.max(0.5, ry - r);
			return `M ${r2(-r)} ${r2(-straight)} A ${r2(r)} ${r2(r)} 0 0 1 ${r2(r)} ${r2(-straight)} L ${r2(r)} ${r2(straight)} A ${r2(r)} ${r2(r)} 0 0 1 ${r2(-r)} ${r2(straight)} Z`;
		}
		return `M ${r2(-rx)} 0 A ${r2(rx)} ${r2(ry)} 0 1 0 ${r2(rx)} 0 A ${r2(rx)} ${r2(ry)} 0 1 0 ${r2(-rx)} 0 Z`;
	}

	const N = 56;
	let poly: ClipPt[] = [];
	if (ry / rx > 1.7) {
		const r = rx;
		const straight = Math.max(0.5, ry - r);
		const half = N / 2;
		for (let i = 0; i < half; i++) {
			const a = Math.PI + (i / (half - 1)) * Math.PI;
			poly.push({ x: Math.cos(a) * r, y: -straight + Math.sin(a) * r, corner: false });
		}
		for (let i = 0; i < half; i++) {
			const a = (i / (half - 1)) * Math.PI;
			poly.push({ x: Math.cos(a) * r, y: straight + Math.sin(a) * r, corner: false });
		}
	} else {
		for (let i = 0; i < N; i++) {
			const a = (i / N) * Math.PI * 2;
			poly.push({ x: Math.cos(a) * rx, y: Math.sin(a) * ry, corner: false });
		}
	}

	if (tc > 0.01) {
		const yCut = -ry + tc * 2 * ry;
		const rad = (topTiltDeg * Math.PI) / 180;
		const nx = -Math.sin(rad);
		const ny = Math.cos(rad);
		poly = clipHalfPlane(poly, nx, ny, -(ny * yCut));
	}
	if (bc > 0.01) {
		const yCut = ry - bc * 2 * ry;
		const rad = (botTiltDeg * Math.PI) / 180;
		const nx = Math.sin(rad);
		const ny = -Math.cos(rad);
		poly = clipHalfPlane(poly, nx, ny, -(ny * yCut));
	}
	if (poly.length < 3) return "M 0 0 Z";

	const cornerRad = Math.min(rx * 0.42, ry * (1 - tc - bc) * 0.52, 9);
	const m = poly.length;
	const parts: string[] = [];
	for (let i = 0; i < m; i++) {
		const prev = poly[(i - 1 + m) % m]!;
		const cur = poly[i]!;
		const next = poly[(i + 1) % m]!;
		if (cur.corner && cornerRad > 0.8) {
			const d1 = Math.hypot(cur.x - prev.x, cur.y - prev.y) || 1;
			const d2 = Math.hypot(next.x - cur.x, next.y - cur.y) || 1;
			const r = Math.min(cornerRad, d1 * 0.45, d2 * 0.45);
			const ax = cur.x - ((cur.x - prev.x) / d1) * r;
			const ay = cur.y - ((cur.y - prev.y) / d1) * r;
			const bx = cur.x + ((next.x - cur.x) / d2) * r;
			const by = cur.y + ((next.y - cur.y) / d2) * r;
			parts.push(i === 0 ? `M ${r2(ax)} ${r2(ay)}` : `L ${r2(ax)} ${r2(ay)}`);
			parts.push(`Q ${r2(cur.x)} ${r2(cur.y)} ${r2(bx)} ${r2(by)}`);
		} else {
			parts.push(i === 0 ? `M ${r2(cur.x)} ${r2(cur.y)}` : `L ${r2(cur.x)} ${r2(cur.y)}`);
		}
	}
	return `${parts.join(" ")} Z`;
}

/** Smooth joyful crescent arc (`^`) for happy / affirm / success / wink / bow / sneeze states. */
export function buildHappyArcPath(rx: number): string {
	const w = rx * 0.92;
	const h = rx * 0.58;
	return `M ${r2(-w)} ${r2(h * 0.35)} Q 0 ${r2(-h * 1.15)} ${r2(w)} ${r2(h * 0.35)}`;
}

/** Plush heart glyph for `love` eye expression. */
export function buildHeartEyePath(s = 23): string {
	return `M 0 ${r2(s * 0.85)} C ${r2(-s * 1.15)} ${r2(s * 0.15)}, ${r2(-s * 1.15)} ${r2(-s * 0.85)}, ${r2(-s * 0.48)} ${r2(-s * 0.85)} C ${r2(-s * 0.15)} ${r2(-s * 0.85)}, 0 ${r2(-s * 0.45)}, 0 ${r2(-s * 0.35)} C 0 ${r2(-s * 0.45)}, ${r2(s * 0.15)} ${r2(-s * 0.85)}, ${r2(s * 0.48)} ${r2(-s * 0.85)} C ${r2(s * 1.15)} ${r2(-s * 0.85)}, ${r2(s * 1.15)} ${r2(s * 0.15)}, 0 ${r2(s * 0.85)} Z`;
}

/** 4-point sparkle star glyph for `celebrate`. */
export function buildStarEyePath(s = 24): string {
	const k = s * 0.34;
	return `M 0 ${r2(-s)} Q ${r2(k * 0.4)} ${r2(-k * 0.4)} ${r2(s)} 0 Q ${r2(k * 0.4)} ${r2(k * 0.4)} 0 ${r2(s)} Q ${r2(-k * 0.4)} ${r2(k * 0.4)} ${r2(-s)} 0 Q ${r2(-k * 0.4)} ${r2(-k * 0.4)} 0 ${r2(-s)} Z`;
}

/** Evaluate deterministic procedural pose for any of the 36 expressions at local elapsed time `t` (seconds). */
export function evaluateExpression(rawExpr: ExpressionId | string, t: number, blinkAmt = 0): ExpressionPose {
	const expr = normalizeExpression(rawExpr);
	const pose: ExpressionPose = {
		headX: 0, headY: 0, headRot: 0, headSx: 1, headSy: 1,
		yawAdd: 0, pitchAdd: 0,
		pipX: 0, pipY: 0, pipRot: 0,
		eyeDx: 0, eyeDy: 0,
		L: { dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, top: blinkAmt, topTilt: 0, bot: 0, botTilt: 0, mode: "normal" },
		R: { dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, top: blinkAmt, topTilt: 0, bot: 0, botTilt: 0, mode: "normal" },
		special: null,
		specialPhase: t,
	};

	const s = (freq: number, phase = 0) => Math.sin(t * freq * Math.PI * 2 + phase);
	const c = (freq: number, phase = 0) => Math.cos(t * freq * Math.PI * 2 + phase);

	switch (expr) {
		case "idle":
			pose.headY = s(0.32) * 1.8;
			pose.pipY = s(0.32, -0.4) * 1.5;
			break;

		case "bored":
			pose.L.top = Math.max(blinkAmt, 0.46);
			pose.R.top = Math.max(blinkAmt, 0.46);
			pose.eyeDx = s(0.22) * 9;
			pose.eyeDy = 4;
			pose.headRot = -4 + s(0.22) * 2;
			pose.headY = 3;
			break;

		case "observe":
			pose.L.sx = 1.12; pose.L.sy = 1.12;
			pose.R.sx = 1.12; pose.R.sy = 1.12;
			pose.eyeDx = s(0.45) * 14;
			pose.eyeDy = c(0.45) * 5 - 3;
			pose.yawAdd = s(0.45) * 11;
			break;

		case "input":
			pose.special = "input";
			pose.headY = s(2.4) * 1.5;
			break;

		case "sleep":
			pose.L.top = 0.88; pose.R.top = 0.88;
			pose.L.bot = 0.1; pose.R.bot = 0.1;
			pose.headY = 6 + s(0.35) * 2.5;
			pose.headSx = 1 + s(0.35) * 0.025;
			pose.headSy = 1 - s(0.35) * 0.025;
			pose.headRot = -6;
			pose.pitchAdd = -6;
			break;

		case "wake": {
			const k = clamp(t / 1.1, 0, 1);
			const open = 1 - Math.pow(1 - k, 3);
			pose.L.top = (1 - open) * 0.85;
			pose.R.top = (1 - open) * 0.85;
			pose.headY = (1 - open) * 8 - Math.sin(k * Math.PI) * 9;
			pose.headSy = 1 + Math.sin(k * Math.PI) * 0.07;
			pose.headSx = 1 - Math.sin(k * Math.PI) * 0.05;
			break;
		}

		case "thinking":
			pose.eyeDx = 10 + s(0.5) * 4;
			pose.eyeDy = -10 + c(0.5) * 2;
			pose.L.top = Math.max(blinkAmt, 0.24);
			pose.R.top = Math.max(blinkAmt, 0.1);
			pose.headRot = 7 + s(0.5) * 2;
			pose.yawAdd = 10;
			pose.pitchAdd = 7;
			pose.pipRot = s(1.1) * 14;
			break;

		case "ponder":
			pose.eyeDx = -9 + s(0.35) * 5;
			pose.eyeDy = -8;
			pose.L.bot = 0.28; pose.R.bot = 0.28;
			pose.L.top = Math.max(blinkAmt, 0.18);
			pose.headRot = -8;
			pose.yawAdd = -9;
			pose.pitchAdd = 5;
			break;

		case "waiting-orbit":
			pose.special = "orbit";
			pose.headRot = s(0.6) * 3;
			pose.pipY = -2 + s(1.2) * 3;
			break;

		case "waiting-wave":
			pose.special = "wave";
			pose.headY = s(1.0) * 2;
			break;

		case "waiting-bloom":
			pose.special = "bloom";
			pose.headSx = 1 + s(0.7) * 0.025;
			pose.headSy = 1 - s(0.7) * 0.025;
			break;

		case "waiting-pulse":
			pose.special = "pulse";
			break;

		case "tool-run":
			pose.L.sy = 0.56; pose.R.sy = 0.56;
			pose.L.sx = 1.12; pose.R.sx = 1.12;
			pose.eyeDx = s(2.1) * 13;
			pose.headY = Math.abs(s(2.1)) * -3;
			pose.yawAdd = s(2.1) * 9;
			pose.pipRot = s(4.2) * 16;
			break;

		case "approval":
			pose.L.sx = 1.12; pose.L.sy = 1.16;
			pose.R.sx = 0.94; pose.R.sy = 0.96;
			pose.L.top = Math.max(blinkAmt, 0.1);
			pose.R.top = Math.max(blinkAmt, 0.32);
			pose.R.topTilt = -12;
			pose.headRot = 6 + s(0.5) * 2;
			pose.eyeDy = -3;
			break;

		case "streaming":
			pose.L.sy = 0.85 + Math.abs(s(3.2)) * 0.25;
			pose.R.sy = 0.85 + Math.abs(s(3.2, 0.9)) * 0.25;
			pose.eyeDx = s(1.4) * 6;
			pose.headY = s(2.6) * 2;
			pose.pipY = -2 - Math.abs(s(3.2)) * 3;
			break;

		case "listening":
			pose.special = "voice-listen";
			pose.headSx = 1 + s(1.3) * 0.03;
			pose.headSy = 1 - s(1.3) * 0.03;
			break;

		case "speaking": {
			const e1 = 0.68 + Math.abs(s(3.6)) * 0.45;
			const e2 = 0.68 + Math.abs(s(3.6, 1.3)) * 0.45;
			pose.L.sy = e1; pose.L.sx = 1.06 - (e1 - 0.9) * 0.2;
			pose.R.sy = e2; pose.R.sx = 1.06 - (e2 - 0.9) * 0.2;
			pose.headY = -Math.abs(s(2.4)) * 3;
			pose.headRot = s(1.2) * 3.5;
			break;
		}

		case "affirm": {
			const nod = Math.sin(t * Math.PI * 3.2) * Math.exp(-t * 0.7);
			pose.headY = nod * 11;
			pose.pitchAdd = -nod * 14;
			pose.L.mode = "happy"; pose.R.mode = "happy";
			break;
		}

		case "success": {
			const hop = Math.abs(s(1.6)) * 12;
			pose.headY = -hop;
			pose.headSy = 1 + (hop / 12) * 0.07;
			pose.headSx = 1 - (hop / 12) * 0.05;
			pose.L.mode = "happy"; pose.R.mode = "happy";
			pose.pipY = -hop * 0.35;
			break;
		}

		case "failure":
			pose.L.mode = "x"; pose.R.mode = "x";
			pose.headX = s(4.5) * 4 * Math.exp(-((t % 2) * 1.4));
			pose.headY = 5;
			pose.headRot = -6;
			pose.pitchAdd = -7;
			break;

		case "refuse":
			pose.headX = s(2.8) * 11;
			pose.yawAdd = s(2.8) * 15;
			pose.L.top = 0.38; pose.L.topTilt = 16;
			pose.R.top = 0.38; pose.R.topTilt = -16;
			break;

		case "inspect":
			pose.L.sx = 1.24; pose.L.sy = 1.24;
			pose.R.sx = 0.82; pose.R.sy = 0.82;
			pose.R.top = 0.25; pose.R.bot = 0.2;
			pose.eyeDx = s(0.55) * 10;
			pose.headRot = -6;
			pose.yawAdd = -8;
			break;

		case "wary":
			pose.L.top = 0.44; pose.R.top = 0.44;
			pose.L.bot = 0.26; pose.R.bot = 0.26;
			pose.eyeDx = s(0.45) * 15;
			pose.yawAdd = s(0.45) * 10;
			break;

		case "bow": {
			const b = 0.5 - 0.5 * Math.cos(clamp(t * 2.2, 0, Math.PI * 2));
			pose.headY = b * 16;
			pose.pitchAdd = -b * 18;
			pose.L.mode = "happy"; pose.R.mode = "happy";
			break;
		}

		case "shake":
			pose.headX = s(4.0) * 13;
			pose.headRot = s(4.0) * 6;
			pose.yawAdd = s(4.0) * 16;
			pose.L.top = 0.45; pose.R.top = 0.45;
			break;

		case "love":
			pose.L.mode = "heart"; pose.R.mode = "heart";
			pose.headSy = 1 + Math.abs(s(1.5)) * 0.05;
			pose.headSx = 1 - Math.abs(s(1.5)) * 0.03;
			pose.headRot = s(0.75) * 6;
			pose.pipY = -Math.abs(s(1.5)) * 4;
			break;

		case "surprise": {
			const pop = 1 + 0.14 * Math.exp(-((t % 1.8) * 3.5));
			pose.L.sx = 1.2 * pop; pose.L.sy = 1.24 * pop;
			pose.R.sx = 1.2 * pop; pose.R.sy = 1.24 * pop;
			pose.L.top = 0; pose.R.top = 0;
			pose.headY = -7 * Math.exp(-((t % 1.8) * 3));
			pose.headSy = 1.07; pose.headSx = 0.94;
			pose.pipY = -7;
			break;
		}

		case "angry":
			pose.L.top = 0.48; pose.L.topTilt = 24;
			pose.R.top = 0.48; pose.R.topTilt = -24;
			pose.L.bot = 0.12; pose.R.bot = 0.12;
			pose.headX = s(9) * 2.2;
			pose.headSy = 0.95; pose.headSx = 1.05;
			pose.pitchAdd = -6;
			break;

		case "smug":
			pose.L.top = 0.48; pose.L.topTilt = 10;
			pose.R.top = 0.34; pose.R.topTilt = -6;
			pose.L.bot = 0.18; pose.R.bot = 0.24;
			pose.eyeDx = 9;
			pose.headRot = -7;
			pose.yawAdd = 9;
			break;

		case "wink":
			pose.R.mode = "happy";
			pose.L.sx = 1.06; pose.L.sy = 1.06;
			pose.headRot = 7;
			pose.headY = -2;
			break;

		case "dizzy":
			pose.L.mode = "spiral"; pose.R.mode = "spiral";
			pose.headRot = s(1.1) * 12;
			pose.headX = c(1.1) * 6;
			pose.headY = s(2.2) * 4;
			pose.pipRot = t * 240;
			break;

		case "bounce": {
			const b = Math.abs(s(1.8));
			pose.headY = -b * 18 + 4;
			pose.headSy = 0.9 + b * 0.2;
			pose.headSx = 1.1 - b * 0.16;
			pose.pipY = -b * 6;
			break;
		}

		case "puppy":
			pose.L.sx = 1.24; pose.L.sy = 1.26;
			pose.R.sx = 1.24; pose.R.sy = 1.26;
			pose.L.top = 0.14; pose.L.topTilt = -16;
			pose.R.top = 0.14; pose.R.topTilt = 16;
			pose.eyeDy = 4;
			pose.headRot = 7;
			pose.pitchAdd = 9;
			break;

		case "sneeze": {
			const cyc = t % 2.1;
			if (cyc < 1.1) {
				const u = cyc / 1.1;
				pose.headY = -u * 9;
				pose.headSy = 1 + u * 0.08;
				pose.headSx = 1 - u * 0.06;
				pose.L.top = u * 0.6; pose.L.topTilt = -14 * u;
				pose.R.top = u * 0.6; pose.R.topTilt = 14 * u;
				pose.pitchAdd = u * 12;
			} else {
				const u = clamp((cyc - 1.1) / 0.35, 0, 1);
				const snap = Math.sin(u * Math.PI);
				pose.headY = snap * 15;
				pose.headSx = 1 + snap * 0.14;
				pose.headSy = 1 - snap * 0.13;
				pose.L.mode = "happy"; pose.R.mode = "happy";
				pose.pitchAdd = -snap * 18;
			}
			break;
		}

		case "beat": {
			const beat = Math.pow(Math.max(0, s(2.0)), 2);
			pose.headY = beat * 10 - 3;
			pose.headSx = 1 + beat * 0.07;
			pose.headSy = 1 - beat * 0.07;
			pose.headRot = s(1.0) * 6;
			pose.L.top = beat * 0.32;
			pose.R.top = beat * 0.32;
			pose.pipY = -beat * 5;
			break;
		}

		case "celebrate": {
			const b = Math.abs(s(2.1));
			pose.L.mode = "star"; pose.R.mode = "star";
			pose.headY = -b * 15;
			pose.headRot = s(1.05) * 9;
			pose.headSy = 0.94 + b * 0.14;
			pose.headSx = 1.06 - b * 0.11;
			pose.pipY = -b * 7;
			break;
		}
	}

	return pose;
}

/** Render special centered animated overlays (`input`, `voice-listen`, `orbit`, `wave`, `bloom`, `pulse`) as SVG markup. */
export function renderSpecialOverlaySvg(
	kind: SpecialOverlayKind,
	t: number,
	fill: string,
	strokeColor: string,
	eyeSpec: EyeBaseSpec,
): string {
	if (!kind) return "";
	const cx = (eyeSpec.lx + eyeSpec.rxPos) / 2;
	const cy = (eyeSpec.ly + eyeSpec.ryPos) / 2;
	switch (kind) {
		case "input": {
			const h1 = 18 + Math.abs(Math.sin(t * 7.5)) * 26;
			const h2 = 18 + Math.abs(Math.sin(t * 7.5 + 1.1)) * 26;
			const h3 = 18 + Math.abs(Math.sin(t * 7.5 + 2.2)) * 26;
			return (
				`<rect x="${r2(cx - 32)}" y="${r2(cy - h1 / 2)}" width="12" height="${r2(h1)}" rx="6" fill="${fill}"/>` +
				`<rect x="${r2(cx - 6)}" y="${r2(cy - h2 / 2)}" width="12" height="${r2(h2)}" rx="6" fill="${fill}"/>` +
				`<rect x="${r2(cx + 20)}" y="${r2(cy - h3 / 2)}" width="12" height="${r2(h3)}" rx="6" fill="${fill}"/>`
			);
		}
		case "voice-listen": {
			const r = 24 + Math.sin(t * 6.5) * 6;
			return (
				`<circle cx="${r2(cx)}" cy="${r2(cy)}" r="${r2(r)}" fill="${fill}"/>` +
				`<circle cx="${r2(cx)}" cy="${r2(cy)}" r="${r2(r + 12)}" fill="none" stroke="${strokeColor}" stroke-width="3.5" opacity="${r2(0.45 - Math.sin(t * 6.5) * 0.25)}"/>`
			);
		}
		case "orbit": {
			let dots = "";
			for (let i = 0; i < 3; i++) {
				const a = t * 4.4 + (i * Math.PI * 2) / 3;
				const x = cx + Math.cos(a) * 28;
				const y = cy + Math.sin(a) * 18;
				const rad = 8.5 + (Math.sin(a) + 1) * 2.5;
				dots += `<circle cx="${r2(x)}" cy="${r2(y)}" r="${r2(rad)}" fill="${fill}"/>`;
			}
			return dots;
		}
		case "wave": {
			let bars = "";
			for (let i = 0; i < 4; i++) {
				const off = (i - 1.5) * 22;
				const y = cy + Math.sin(t * 6.2 - i * 0.85) * 11;
				bars += `<circle cx="${r2(cx + off)}" cy="${r2(y)}" r="8.5" fill="${fill}"/>`;
			}
			return bars;
		}
		case "bloom": {
			const ang = (t * 85) % 360;
			const sc = 0.86 + Math.sin(t * 3.6) * 0.14;
			return (
				`<g transform="translate(${r2(cx)} ${r2(cy)}) rotate(${r2(ang)}) scale(${r2(sc)})">` +
				`<ellipse cx="0" cy="0" rx="32" ry="13" fill="${fill}" opacity="0.92"/>` +
				`<ellipse cx="0" cy="0" rx="13" ry="32" fill="${fill}" opacity="0.92"/>` +
				`</g>`
			);
		}
		case "pulse": {
			const r1 = 14 + ((t * 28) % 30);
			const op1 = clamp(1 - (r1 - 14) / 30, 0, 1);
			return (
				`<circle cx="${r2(cx)}" cy="${r2(cy)}" r="13" fill="${fill}"/>` +
				`<circle cx="${r2(cx)}" cy="${r2(cy)}" r="${r2(r1)}" fill="none" stroke="${strokeColor}" stroke-width="5" opacity="${r2(op1)}"/>`
			);
		}
	}
}
