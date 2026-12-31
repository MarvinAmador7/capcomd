// Pure studio helpers for /bots on top of the canonical vendored packages/bot-avatar Boop engine.
import {
  AVATAR_EYE_STYLES,
  AVATAR_EXPRESSIONS,
  AVATAR_MODES,
  AVATAR_SHAPES,
  AVATAR_SKINS,
  AVATAR_VIEWS,
  CATALOG,
  FLAT_COLOR_MAP,
  ROLES,
  SHAPE_SPEC_MAP,
  SKIN_MAP,
  botTraits,
  normalizeRole,
  renderAvatarSvg,
  resolveAvatar,
  type AvatarAppearance,
  type AvatarEyeStyle,
  type AvatarMode,
  type AvatarShapeId,
  type AvatarSkinId,
  type AvatarSpec,
  type AvatarView,
  type BotTraits,
  type ExpressionId,
  type FlatColorId,
  type Part,
  type PartSlot,
  type ResolvedAvatar,
  type Role,
  type Size,
} from "./vendor/bot-avatar.js";

export { ROLES };
export type {
  AvatarAppearance,
  AvatarEyeStyle,
  AvatarMode,
  AvatarShapeId,
  AvatarSkinId,
  AvatarSpec,
  AvatarView,
  BotTraits,
  ExpressionId,
  PartSlot,
  ResolvedAvatar,
  Role,
  Size,
};

/** Legacy pixel slots kept so Exploded.tsx continues to compile if referenced. */
export const PART_SLOTS: PartSlot[] = [
  "palette", "antenna", "accessory", "head", "ears", "screen", "eyes",
  "mouth", "blush", "torso", "plate", "pose", "legs", "dither",
];
export const partOf = (slot: PartSlot, id: string): Part => CATALOG.slots[slot].find((p) => p.id === id)!;

export const randomSeed = (): string =>
  "agt-" + Array.from(crypto.getRandomValues(new Uint8Array(3)), (b) => b.toString(16).padStart(2, "0")).join(""); // taste-skill-ignore: hex agent id

export type StudioViewId = "stage" | "app" | "shapes" | "skins";

export const DEFAULT_HERO_SPEC: AvatarSpec = {
  format: "avatar/2",
  version: 2,
  seed: "agt-7e9410",
  role: "planner",
  shape: "squircle",
  roundness: 52,
  mode: "skin",
  color: "amber",
  skin: "adularia-moon",
  view: "3d",
  eyeStyle: "classic",
  eyeTint: "auto",
  knockoutEyes: false,
  crest: true,
  expression: "idle",
};

/** Encode a ResolvedAvatar into a compact, deterministic URL hash (no leading '#'). */
export function encodeBoopHash(av: ResolvedAvatar): string {
  const q = new URLSearchParams({
    v: "2",
    s: av.seed,
    r: av.role,
    sh: av.shape,
    m: av.mode,
    vw: av.view,
    ey: av.eyeStyle,
    ko: av.knockoutEyes ? "1" : "0",
    cr: av.crest ? "1" : "0",
  });
  if (av.shape === "squircle") q.set("rd", String(av.roundness));
  if (av.mode === "flat") q.set("c", av.color);
  else q.set("sk", av.skin);
  if (av.eyeTint && av.eyeTint !== "auto") q.set("et", av.eyeTint);
  if (av.expression && av.expression !== "idle") q.set("ex", av.expression);
  return q.toString();
}

/** Legacy v1 encode shim used by landing page links into /bots/. */
export function encode(t: BotTraits, _size: Size = "full"): string {
  const av = resolveAvatar({ format: "avatar/2", version: 2, seed: t.seed, role: t.role });
  return encodeBoopHash(av);
}

/** Decode either a Boop v2 share hash or a legacy v1 #s=...&r=... hash into a ResolvedAvatar. */
export function decodeBoopHash(hash: string): { avatar: ResolvedAvatar | null; view?: StudioViewId } {
  const raw = hash.replace(/^#/, "").trim();
  if (!raw) return { avatar: null };
  if (raw === "stage" || raw === "app" || raw === "shapes" || raw === "skins") {
    return { avatar: null, view: raw };
  }
  const q = new URLSearchParams(raw);
  const viewParam = q.get("tab");
  const view: StudioViewId | undefined =
    viewParam === "stage" || viewParam === "app" || viewParam === "shapes" || viewParam === "skins"
      ? viewParam
      : undefined;

  const seed = q.get("s");
  if (!seed || seed.length > 64) return { avatar: null, view };

  const role = normalizeRole(q.get("r"));
  if (q.get("v") === "2" || q.has("sh") || q.has("sk") || q.has("m")) {
    const sh = q.get("sh");
    const m = q.get("m");
    const vw = q.get("vw");
    const ey = q.get("ey");
    const sk = q.get("sk");
    const ex = q.get("ex");
    const rdRaw = q.get("rd");
    const rd = rdRaw !== null && Number.isFinite(Number(rdRaw)) ? Number(rdRaw) : undefined;

    const avatar = resolveAvatar({
      format: "avatar/2",
      version: 2,
      seed,
      role,
      shape: sh && (AVATAR_SHAPES as readonly string[]).includes(sh) ? (sh as AvatarShapeId) : undefined,
      roundness: rd,
      mode: m && (AVATAR_MODES as readonly string[]).includes(m) ? (m as AvatarMode) : undefined,
      color: q.get("c") ?? undefined,
      skin: sk && (AVATAR_SKINS as readonly string[]).includes(sk) ? (sk as AvatarSkinId) : undefined,
      view: vw && (AVATAR_VIEWS as readonly string[]).includes(vw) ? (vw as AvatarView) : undefined,
      eyeStyle: ey && (AVATAR_EYE_STYLES as readonly string[]).includes(ey) ? (ey as AvatarEyeStyle) : undefined,
      eyeTint: q.get("et") ?? undefined,
      knockoutEyes: q.has("ko") ? q.get("ko") === "1" : undefined,
      crest: q.has("cr") ? q.get("cr") === "1" : undefined,
      expression: ex && (AVATAR_EXPRESSIONS as readonly string[]).includes(ex) ? (ex as ExpressionId) : undefined,
    });
    return { avatar, view };
  }

  // Legacy v1 link fallback (#s=...&r=...)
  const legacy = botTraits(seed, role);
  return {
    avatar: resolveAvatar({ format: "avatar/2", version: 2, seed: legacy.seed, role: legacy.role }),
    view,
  };
}

/** Human-readable summary for accessible labels & UI metadata. */
export function describeAvatar(av: ResolvedAvatar): string {
  const shapeLabel = SHAPE_SPEC_MAP[av.shape].label;
  const surface =
    av.mode === "flat"
      ? `Flat ${FLAT_COLOR_MAP[av.color as FlatColorId]?.label ?? av.color}`
      : SKIN_MAP[av.skin].name;
  const eyeLabel = av.eyeStyle === "capsule" ? "3/4 Capsule" : av.eyeStyle === "wide" ? "Wide" : "Classic";
  return `${av.name} (${av.role}) — ${surface}, ${shapeLabel}, ${av.view.toUpperCase()}, ${eyeLabel} eyes`;
}

/** File-safe export basename: "ziggy-adularia-moon-squircle". */
export function fileNameAvatar(av: ResolvedAvatar): string {
  const surface = av.mode === "flat" ? av.color : av.skin;
  return `${av.name}-${surface}-${av.shape}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 64);
}

/** Valid capcomd profile.yaml identity.avatar block matching src/profiles/avatar.ts. */
export function toProfileYaml(av: ResolvedAvatar): string {
  const lines = [
    "identity:",
    "  avatar:",
    "    format: avatar/2",
    "    version: 2",
    `    seed: ${av.seed}`,
    `    shape: ${av.shape}`,
    ...(av.shape === "squircle" ? [`    roundness: ${av.roundness}`] : []),
    `    mode: ${av.mode}`,
    av.mode === "flat" ? `    color: "${av.color}"` : `    skin: ${av.skin}`,
    `    view: ${av.view}`,
    `    eyeStyle: ${av.eyeStyle}`,
    ...(av.eyeTint && av.eyeTint !== "auto" ? [`    eyeTint: "${av.eyeTint}"`] : []),
    `    knockoutEyes: ${av.knockoutEyes}`,
    `    crest: ${av.crest}`,
    ...(av.expression !== "idle" ? [`    expression: ${av.expression}`] : []),
  ];
  return lines.join("\n");
}

/** Generate clean standalone SVG string at exact pixel size with optional background fill. */
export function exportAvatarSvg(
  av: ResolvedAvatar,
  sizePx = 512,
  bgColor: string | null = null,
  appearance: AvatarAppearance = "dark",
): string {
  return renderAvatarSvg(av, {
    size: sizePx,
    appearance,
    bgColor,
    groundShadow: false,
    label: describeAvatar(av),
  });
}

function svgToImage(svg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}

/** Crisp raster PNG export at 512×512 (or custom sizePx). */
export async function exportAvatarPng(
  av: ResolvedAvatar,
  sizePx = 512,
  bgColor: string | null = null,
  appearance: AvatarAppearance = "dark",
): Promise<Blob> {
  const svg = exportAvatarSvg(av, sizePx, bgColor, appearance);
  const img = await svgToImage(svg);
  const canvas = document.createElement("canvas");
  canvas.width = sizePx;
  canvas.height = sizePx;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, 0, 0, sizePx, sizePx);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("png export failed"))), "image/png"),
  );
}

/** Export a saved crew lineup as a dark studio contact-strip PNG. */
export async function exportCrewPng(crew: ResolvedAvatar[], appearance: AvatarAppearance = "dark"): Promise<Blob> {
  const cell = 192;
  const gap = 28;
  const pad = 44;
  const w = pad * 2 + crew.length * cell + Math.max(0, crew.length - 1) * gap;
  const h = pad * 2 + cell;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = appearance === "dark" ? "#0b0b0e" : "#eef0f4";
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  for (let i = 0; i < crew.length; i++) {
    const svg = renderAvatarSvg(crew[i]!, {
      size: cell,
      appearance,
      groundShadow: crew[i]!.view === "3d",
      decorative: true,
    });
    const img = await svgToImage(svg);
    ctx.drawImage(img, pad + i * (cell + gap), pad, cell, cell);
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("crew png export failed"))), "image/png"),
  );
}

export function download(blob: Blob, filename: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
