"use client";

// Live 60fps interactive Boop Avatar powered directly by the canonical vendored packages/bot-avatar engine.
// Supports both Moonstone translucent mineral optics (6-stop Gaussian caustics, 8-ring Fresnel, >=40px meniscus,
// chromatic ground halos, 2-stop tinted eyes) and tactile enamel 3D depth with pointer tracking, jelly drag,
// press-and-hold squish, forehead wiggle petting, springy crest pip tug, and all 36 animated expressions.
import { useEffect, useId, useRef } from "react";
import {
  AVATAR_BASE_Y,
  AVATAR_CENTER,
  FLAT_COLOR_MAP,
  FRESNEL_RINGS,
  MENISCUS_MIN_SIZE,
  SKIN_MAP,
  buildClippedEyePath,
  buildGaussianStopsSvg,
  buildHappyArcPath,
  buildHeartEyePath,
  buildStarEyePath,
  compileSkinSvgLayers,
  darkenHex,
  evaluateExpression,
  getEyeBaseSpec,
  getShapeGeometry,
  renderSpecialOverlaySvg,
  type AvatarAppearance,
  type ExpressionId,
  type EyePose,
  type FlatColorId,
  type ResolvedAvatar,
} from "@/lib/vendor/bot-avatar.js";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface LiveBoopAvatarProps {
  avatar: ResolvedAvatar;
  expression?: ExpressionId;
  expressionNonce?: number;
  appearance?: AvatarAppearance;
  sizePx?: number;
  interactive?: boolean;
  animated?: boolean;
  lite?: boolean;
  idleGaze?: boolean;
  pointerFollow?: boolean;
  groundShadow?: boolean;
  initialPose?: { yaw: number; pitch: number; lookX?: number; lookY?: number };
  onTriggerExpression?: (expr: ExpressionId) => void;
  onPointerLight?: (lxPct: number, lyPct: number) => void;
  className?: string;
}

function buildInteractiveSvgMarkup(
  av: ResolvedAvatar,
  uid: string,
  appearance: AvatarAppearance,
  pxSize: number,
  groundShadow: boolean,
  lite: boolean,
): string {
  const geom = getShapeGeometry(av.shape, av.roundness);
  const isFlat = av.mode === "flat";
  const is3D = av.view === "3d";
  const skin = SKIN_MAP[av.skin];
  const isTranslucent = !isFlat && skin.lightingModel === "translucent";
  const flatDef = FLAT_COLOR_MAP[av.color as FlatColorId];
  const flatSide = flatDef?.side ?? darkenHex(av.colorHex, 0.66);
  const sideCols: readonly [string, string, string] = isFlat ? [flatSide, flatSide, flatSide] : skin.sideColors;
  const activeBaseGrad = !isFlat && appearance === "dark" && skin.darkBaseGrad ? skin.darkBaseGrad : skin.baseGrad;

  const defs: string[] = [];
  defs.push(`<path id="${uid}-sh" d="${geom.d}"/>`);
  defs.push(`<clipPath id="${uid}-clip"><use href="#${uid}-sh"/></clipPath>`);

  if (!isFlat) {
    const [gx1, gy1, gx2, gy2] = skin.gradDir;
    const stops = activeBaseGrad.map(([off, col]) => `<stop offset="${Math.round(off * 100)}%" stop-color="${col}"/>`).join("");
    defs.push(`<linearGradient id="${uid}-base" x1="${gx1}" y1="${gy1}" x2="${gx2}" y2="${gy2}">${stops}</linearGradient>`);
  }

  const useEyeGrad = !av.knockoutEyes && !isFlat && av.eyeTint === "auto" && Boolean(skin.eyeGrad);
  if (useEyeGrad && skin.eyeGrad) {
    defs.push(
      `<linearGradient id="${uid}-eyeG" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0%" stop-color="${skin.eyeGrad[0]}"/>` +
        `<stop offset="100%" stop-color="${skin.eyeGrad[1]}"/>` +
        `</linearGradient>`,
    );
  }
  const eyeFill = av.knockoutEyes ? "#000000" : useEyeGrad ? `url(#${uid}-eyeG)` : av.resolvedEyeColor;
  const eyeStroke = av.knockoutEyes ? "#000000" : av.resolvedEyeColor;
  const eyeShadow = !av.knockoutEyes && !isFlat && av.eyeTint === "auto" && skin.eyeShadow && pxSize >= 24 ? skin.eyeShadow : null;

  const rimTop = isFlat ? "rgba(255,255,255,0.45)" : skin.rimTop;
  const rimBot = isFlat ? "rgba(0,0,0,0.22)" : skin.rimBot;

  let shadingMarkup = "";
  if (isTranslucent) {
    const skinExtra = compileSkinSvgLayers(skin, uid, geom.d, pxSize);
    if (skinExtra.defs) defs.push(skinExtra.defs);
    const layers: string[] = [];
    if (skinExtra.overlay) layers.push(skinExtra.overlay);

    if (skin.caustic) {
      const c = skin.caustic;
      defs.push(`<radialGradient id="${uid}-cau" cx="50%" cy="50%" r="50%">${buildGaussianStopsSvg(c.color, 1)}</radialGradient>`);
      const addOp = appearance === "dark" && c.addOp < 0.7 ? r2(c.addOp * 0.85) : r2(c.addOp);
      layers.push(
        `<ellipse data-caustic="add" cx="${c.cx}" cy="${c.cy}" rx="${c.rx}" ry="${c.ry}" fill="url(#${uid}-cau)" opacity="${addOp}" style="mix-blend-mode:plus-lighter"/>`,
      );
      if (c.screenOp > 0) {
        const scrOp = appearance === "dark" ? r2(c.screenOp * 0.9) : r2(c.screenOp);
        layers.push(
          `<ellipse data-caustic="screen" cx="${c.cx}" cy="${c.cy}" rx="${c.rx}" ry="${c.ry}" fill="url(#${uid}-cau)" opacity="${scrOp}" style="mix-blend-mode:screen"/>`,
        );
      }
    }

    if (skin.zenith) {
      defs.push(`<radialGradient id="${uid}-zen" cx="50%" cy="50%" r="50%">${buildGaussianStopsSvg(skin.zenith.color, 1)}</radialGradient>`);
      layers.push(
        `<ellipse data-zenith cx="${AVATAR_CENTER}" cy="48" rx="62" ry="32.2" fill="url(#${uid}-zen)" opacity="${r2(skin.zenith.op)}" style="mix-blend-mode:plus-lighter"/>`,
      );
    }

    if (skin.fresnel) {
      defs.push(
        `<linearGradient id="${uid}-fr" x1="0" y1="0" x2="1" y2="1">` +
          `<stop offset="0%" stop-color="${skin.fresnel.color}" stop-opacity="1"/>` +
          `<stop offset="100%" stop-color="${skin.fresnel.color}" stop-opacity="0.25"/>` +
          `</linearGradient>`,
      );
      const rings = FRESNEL_RINGS.map(
        ([w, op]) => `<use href="#${uid}-sh" fill="none" stroke="url(#${uid}-fr)" stroke-width="${w}" opacity="${op}"/>`,
      ).join("");
      layers.push(`<g opacity="${r2(skin.fresnel.op)}" style="mix-blend-mode:plus-lighter">${rings}</g>`);
    }

    if (skin.meniscus && pxSize >= MENISCUS_MIN_SIZE) {
      const topOp = appearance === "dark" ? skin.meniscus.darkTopOp : skin.meniscus.lightTopOp;
      defs.push(
        `<mask id="${uid}-menM" maskUnits="userSpaceOnUse" x="0" y="0" width="240" height="240" style="mask-type:luminance">` +
          `<rect x="0" y="0" width="240" height="240" fill="#000000"/>` +
          `<use href="#${uid}-sh" fill="none" stroke="#FFFFFF" stroke-width="10" opacity="0.45"/>` +
          `<use href="#${uid}-sh" fill="none" stroke="#FFFFFF" stroke-width="8.5" opacity="1"/>` +
          `<use href="#${uid}-sh" fill="none" stroke="#000000" stroke-width="3.3" opacity="1"/>` +
          `</mask>`,
      );
      defs.push(
        `<linearGradient id="${uid}-menG" x1="0" y1="0" x2="0" y2="1">` +
          `<stop offset="0%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp)}"/>` +
          `<stop offset="18%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp * 0.08)}"/>` +
          `<stop offset="50%" stop-color="${skin.meniscus.color}" stop-opacity="0"/>` +
          `<stop offset="82%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp * 0.08)}"/>` +
          `<stop offset="94%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp * 0.38)}"/>` +
          `<stop offset="100%" stop-color="${skin.meniscus.color}" stop-opacity="${r2(topOp * 0.65)}"/>` +
          `</linearGradient>`,
      );
      layers.push(`<rect x="0" y="0" width="240" height="240" fill="url(#${uid}-menG)" mask="url(#${uid}-menM)" style="mix-blend-mode:plus-lighter"/>`);
    }

    shadingMarkup = `<g clip-path="url(#${uid}-clip)" style="isolation:isolate">${layers.join("")}</g>`;
  } else if (!isFlat || is3D) {
    const glossOp = isFlat ? 0.24 : skin.glossOpacity;
    const bounceCol = isFlat ? "rgba(255,255,255,0.18)" : skin.bounceColor;
    defs.push(
      `<linearGradient id="${uid}-gl" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0%" stop-color="#FFFFFF" stop-opacity="${r2(glossOp)}"/>` +
        `<stop offset="55%" stop-color="#FFFFFF" stop-opacity="${r2(glossOp * 0.25)}"/>` +
        `<stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>` +
        `</linearGradient>`,
    );
    defs.push(
      `<linearGradient id="${uid}-bn" x1="0" y1="1" x2="0" y2="0">` +
        `<stop offset="0%" stop-color="${bounceCol}"/>` +
        `<stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>` +
        `</linearGradient>`,
    );
    defs.push(
      `<linearGradient id="${uid}-rm" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0%" stop-color="${rimTop}"/>` +
        `<stop offset="48%" stop-color="rgba(255,255,255,0.08)"/>` +
        `<stop offset="100%" stop-color="${rimBot}"/>` +
        `</linearGradient>`,
    );
    defs.push(
      `<mask id="${uid}-cm" maskUnits="userSpaceOnUse" x="0" y="0" width="240" height="240">` +
        `<rect x="0" y="0" width="240" height="240" fill="black"/>` +
        `<use href="#${uid}-sh" transform="translate(120 126) scale(0.935) translate(-120 -126)" fill="white"/>` +
        `<use href="#${uid}-sh" transform="translate(120 144) scale(0.925) translate(-120 -126)" fill="black"/>` +
        `</mask>`,
    );

    let skinOverlay = "";
    if (!isFlat) {
      const skinExtra = compileSkinSvgLayers(skin, uid, geom.d, pxSize);
      if (skinExtra.defs) defs.push(skinExtra.defs);
      skinOverlay = skinExtra.overlay;
    }

    shadingMarkup =
      `<g clip-path="url(#${uid}-clip)">` +
      skinOverlay +
      `<use href="#${uid}-sh" fill="none" stroke="rgba(0,0,0,${isFlat ? "0.16" : "0.28"})" stroke-width="14"/>` +
      `<rect x="0" y="135" width="240" height="105" fill="url(#${uid}-bn)" opacity="${isFlat ? "0.35" : "0.85"}"/>` +
      `<g data-specular mask="url(#${uid}-cm)"><rect x="0" y="0" width="240" height="135" fill="url(#${uid}-gl)"/></g>` +
      `<use href="#${uid}-sh" fill="none" stroke="url(#${uid}-rm)" stroke-width="${isFlat ? "2.4" : "3.2"}"/>` +
      `</g>`;
  }

  const slabCount = is3D ? (lite || pxSize <= 24 ? 5 : geom.spec.slabCount) : 0;
  let slabsMarkup = "";
  if (slabCount > 0) {
    const parts: string[] = [];
    for (let i = slabCount; i >= 1; i--) {
      const frac = i / slabCount;
      const fill = frac > 0.72 ? sideCols[2] : frac > 0.34 ? sideCols[1] : sideCols[0];
      parts.push(`<use data-slab="${i}" href="#${uid}-sh" fill="${fill}"/>`);
    }
    slabsMarkup = `<g>${parts.join("")}</g>`;
  }

  const eyeShadowPair = (side: "L" | "R") =>
    eyeShadow
      ? `<g transform="translate(0 2.2)" opacity="${r2(eyeShadow.op)}">` +
        `<path data-eye-sh-fill="${side}" fill="${eyeShadow.color}"/>` +
        `<path data-eye-sh-stroke="${side}" fill="none" stroke="${eyeShadow.color}" stroke-linecap="round" stroke-linejoin="round" opacity="0"/>` +
        `</g>`
      : "";

  const eyesSlot =
    `<g data-eye="L">${eyeShadowPair("L")}<path data-eye-fill="L" fill="${eyeFill}"/><path data-eye-stroke="L" fill="none" stroke="${eyeStroke}" stroke-linecap="round" stroke-linejoin="round" opacity="0"/></g>` +
    `<g data-eye="R">${eyeShadowPair("R")}<path data-eye-fill="R" fill="${eyeFill}"/><path data-eye-stroke="R" fill="none" stroke="${eyeStroke}" stroke-linecap="round" stroke-linejoin="round" opacity="0"/></g>` +
    `<g data-special opacity="0"></g>`;

  if (av.knockoutEyes) {
    defs.push(
      `<mask id="${uid}-ko" maskUnits="userSpaceOnUse" x="-40" y="-40" width="320" height="320" style="mask-type:luminance">` +
        `<rect x="-40" y="-40" width="320" height="320" fill="#FFFFFF"/>` +
        `<g data-eyes-ko>${eyesSlot}</g>` +
        `</mask>`,
    );
  }

  const headFill = isFlat ? av.colorHex : `url(#${uid}-base)`;
  let pipMarkup = "";
  if (av.crest) {
    pipMarkup =
      `<g data-pip transform="translate(${AVATAR_CENTER} ${r2(geom.pipY)})" style="cursor:grab">` +
      (is3D ? `<rect x="-17" y="-4" width="34" height="14" rx="7" fill="${sideCols[1]}"/>` : "") +
      `<rect x="-17" y="-7" width="34" height="14" rx="7" fill="${headFill}"/>` +
      (!isFlat || is3D
        ? `<rect x="-15.5" y="-5.5" width="31" height="11" rx="5.5" fill="none" stroke="${rimTop}" stroke-width="1.9" opacity="0.92"/>`
        : "") +
      `</g>`;
  }

  let shadowMarkup = "";
  if (is3D && groundShadow) {
    const haloHex = isFlat ? av.colorHex : (skin.haloColor ?? skin.sideColors[1]);
    const haloOp =
      appearance === "dark"
        ? (skin.haloDarkOp ?? (isTranslucent ? 0.58 : 0.42))
        : (skin.haloLightOp ?? (isTranslucent ? 0.22 : 0.24));
    defs.push(`<radialGradient id="${uid}-halo" cx="50%" cy="50%" r="50%">${buildGaussianStopsSvg(haloHex, haloOp)}</radialGradient>`);
    shadowMarkup = `<ellipse data-shadow cx="${AVATAR_CENTER}" cy="222" rx="66" ry="12" fill="url(#${uid}-halo)"/>`;
  }

  const faceGroup = av.knockoutEyes
    ? `<g data-face mask="url(#${uid}-ko)"><use href="#${uid}-sh" fill="${headFill}"/>${shadingMarkup}</g>`
    : `<g data-face><use href="#${uid}-sh" fill="${headFill}"/>${shadingMarkup}<g data-eyes-vis>${eyesSlot}</g></g>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" style="overflow:visible;display:block;width:100%;height:100%">` +
    `<defs>${defs.join("")}</defs>` +
    shadowMarkup +
    `<g data-head>${slabsMarkup}${faceGroup}${pipMarkup}</g>` +
    `</svg>`
  );
}

function updateEyeDom(
  gEl: Element | null,
  fillEl: Element | null,
  strokeEl: Element | null,
  shFillEl: Element | null,
  shStrokeEl: Element | null,
  baseX: number,
  baseY: number,
  baseRot: number,
  eye: EyePose,
  rx: number,
  ry: number,
  lookX: number,
  lookY: number,
) {
  if (!gEl || !fillEl || !strokeEl) return;
  const x = baseX + lookX + eye.dx;
  const y = baseY + lookY + eye.dy;
  const rot = baseRot + eye.rot;
  gEl.setAttribute("transform", `translate(${r2(x)} ${r2(y)}) rotate(${r2(rot)}) scale(${r2(eye.sx)} ${r2(eye.sy)})`);

  const setFillPath = (d: string) => {
    strokeEl.setAttribute("opacity", "0");
    fillEl.setAttribute("opacity", "1");
    fillEl.setAttribute("d", d);
    if (shStrokeEl) shStrokeEl.setAttribute("opacity", "0");
    if (shFillEl) {
      shFillEl.setAttribute("opacity", "1");
      shFillEl.setAttribute("d", d);
    }
  };
  const setStrokePath = (d: string, sw: string) => {
    fillEl.setAttribute("opacity", "0");
    strokeEl.setAttribute("opacity", "1");
    strokeEl.setAttribute("stroke-width", sw);
    strokeEl.setAttribute("d", d);
    if (shFillEl) shFillEl.setAttribute("opacity", "0");
    if (shStrokeEl) {
      shStrokeEl.setAttribute("opacity", "1");
      shStrokeEl.setAttribute("stroke-width", sw);
      shStrokeEl.setAttribute("d", d);
    }
  };

  if (eye.mode === "happy") {
    setStrokePath(buildHappyArcPath(Math.max(rx, 18)), rx < 15 ? "8.5" : "11");
  } else if (eye.mode === "x") {
    const s = Math.max(rx, 18) * 0.72;
    setStrokePath(`M ${r2(-s)} ${r2(-s)} L ${r2(s)} ${r2(s)} M ${r2(s)} ${r2(-s)} L ${r2(-s)} ${r2(s)}`, "9.5");
  } else if (eye.mode === "spiral") {
    const r = Math.max(rx, 18) * 0.85;
    setStrokePath(
      `M 0 0 m ${r2(-r)} 0 a ${r2(r)} ${r2(r)} 0 1 0 ${r2(r * 2)} 0 a ${r2(r * 0.7)} ${r2(r * 0.7)} 0 1 0 ${r2(-r * 1.4)} 0 a ${r2(r * 0.35)} ${r2(r * 0.35)} 0 1 0 ${r2(r * 0.7)} 0`,
      "6.5",
    );
  } else if (eye.mode === "heart") {
    setFillPath(buildHeartEyePath(Math.max(rx, 20) * 1.05));
  } else if (eye.mode === "star") {
    setFillPath(buildStarEyePath(Math.max(rx, 20) * 1.15));
  } else {
    setFillPath(buildClippedEyePath(rx, ry, eye.top, eye.topTilt, eye.bot, eye.botTilt));
  }
}

export function LiveBoopAvatar({
  avatar,
  expression,
  expressionNonce = 0,
  appearance = "dark",
  sizePx = 244,
  interactive = true,
  animated = true,
  lite = false,
  idleGaze = true,
  pointerFollow = true,
  groundShadow = true,
  initialPose,
  onTriggerExpression,
  onPointerLight,
  className,
}: LiveBoopAvatarProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rawId = useId();
  const uid = "lb" + rawId.replace(/[^a-zA-Z0-9]/g, "");

  // Mutable physics state kept across config/expression updates so motion stays silky smooth
  const physRef = useRef({
    yaw: initialPose?.yaw ?? 0,
    pitch: initialPose?.pitch ?? 0,
    targetYaw: initialPose?.yaw ?? 0,
    targetPitch: initialPose?.pitch ?? 0,
    lookX: initialPose?.lookX ?? 0,
    lookY: initialPose?.lookY ?? 0,
    targetLookX: initialPose?.lookX ?? 0,
    targetLookY: initialPose?.lookY ?? 0,
    expr: (expression ?? avatar.expression ?? "idle") as ExpressionId,
    exprStart: 0,
    nextBlink: 2200,
    blinkStart: 0,
    nextGlance: 2800,
    glanceX: 0,
    glanceY: 0,
    pressing: false,
    squeeze: 0,
    dragging: false,
    dragX: 0,
    dragY: 0,
    dragVx: 0,
    dragVy: 0,
    pipDragging: false,
    pipX: 0,
    pipY: 0,
    pipVx: 0,
    pipVy: 0,
    petting: 0,
    petTimer: 0,
    petReversals: 0,
    lastPetDir: 0,
    lastPetX: 0,
    lastPetAt: 0,
  });

  const optsRef = useRef({ idleGaze, pointerFollow, onTriggerExpression, onPointerLight });
  optsRef.current = { idleGaze, pointerFollow, onTriggerExpression, onPointerLight };

  // Reset expression timer whenever expression or nonce changes
  const activeExpr: ExpressionId = expression ?? avatar.expression ?? "idle";
  useEffect(() => {
    physRef.current.expr = activeExpr;
    physRef.current.exprStart = performance.now();
    physRef.current.glanceX = 0;
    physRef.current.glanceY = 0;
  }, [activeExpr, expressionNonce]);

  useEffect(() => {
    if (!idleGaze) {
      physRef.current.glanceX = 0;
      physRef.current.glanceY = 0;
    }
  }, [idleGaze]);

  useEffect(() => {
    if (!pointerFollow) {
      physRef.current.targetYaw = initialPose?.yaw ?? 0;
      physRef.current.targetPitch = initialPose?.pitch ?? 0;
      physRef.current.targetLookX = initialPose?.lookX ?? 0;
      physRef.current.targetLookY = initialPose?.lookY ?? 0;
    }
  }, [pointerFollow, initialPose?.yaw, initialPose?.pitch, initialPose?.lookX, initialPose?.lookY]);

  // Mount SVG + drive 60fps loop & pointer physics
  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const geom = getShapeGeometry(avatar.shape, avatar.roundness);
    const eyeSpec = getEyeBaseSpec(avatar.eyeStyle, geom);
    const skin = SKIN_MAP[avatar.skin];
    const isFlat = avatar.mode === "flat";
    const is3D = avatar.view === "3d";
    const useEyeGrad = !avatar.knockoutEyes && !isFlat && avatar.eyeTint === "auto" && Boolean(skin.eyeGrad);
    const eyeFill = avatar.knockoutEyes ? "#000000" : useEyeGrad ? `url(#${uid}-eyeG)` : avatar.resolvedEyeColor;
    const eyeStroke = avatar.knockoutEyes ? "#000000" : avatar.resolvedEyeColor;

    container.innerHTML = buildInteractiveSvgMarkup(avatar, uid, appearance, sizePx, groundShadow, lite);
    const svg = container.querySelector("svg");
    if (!svg) return;

    const eyeRoot = svg.querySelector("[data-eyes-ko]") || svg.querySelector("[data-eyes-vis]");
    const refs = {
      head: svg.querySelector("[data-head]"),
      slabs: Array.from(svg.querySelectorAll("[data-slab]")),
      specular: svg.querySelector("[data-specular]"),
      causticAdd: svg.querySelector('[data-caustic="add"]'),
      causticScreen: svg.querySelector('[data-caustic="screen"]'),
      zenith: svg.querySelector("[data-zenith]"),
      shadow: svg.querySelector("[data-shadow]"),
      pip: svg.querySelector("[data-pip]"),
      eyeL: eyeRoot?.querySelector('[data-eye="L"]') ?? null,
      eyeR: eyeRoot?.querySelector('[data-eye="R"]') ?? null,
      eyeFillL: eyeRoot?.querySelector('[data-eye-fill="L"]') ?? null,
      eyeFillR: eyeRoot?.querySelector('[data-eye-fill="R"]') ?? null,
      eyeStrokeL: eyeRoot?.querySelector('[data-eye-stroke="L"]') ?? null,
      eyeStrokeR: eyeRoot?.querySelector('[data-eye-stroke="R"]') ?? null,
      eyeShFillL: eyeRoot?.querySelector('[data-eye-sh-fill="L"]') ?? null,
      eyeShFillR: eyeRoot?.querySelector('[data-eye-sh-fill="R"]') ?? null,
      eyeShStrokeL: eyeRoot?.querySelector('[data-eye-sh-stroke="L"]') ?? null,
      eyeShStrokeR: eyeRoot?.querySelector('[data-eye-sh-stroke="R"]') ?? null,
      special: eyeRoot?.querySelector("[data-special]") ?? null,
    };

    const st = physRef.current;
    const now0 = performance.now();
    if (st.exprStart === 0) st.exprStart = now0;
    if (st.nextBlink < now0) st.nextBlink = now0 + 1800 + Math.random() * 2400;
    if (st.nextGlance < now0) st.nextGlance = now0 + 2600 + Math.random() * 2800;

    const reduceMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const runAnim = animated && !reduceMotion;

    const applyFrame = (now: number, dt: number) => {
      const damp = 1 - Math.exp(-dt / 120);
      let blinkAmt = 0;

      if (runAnim) {
        if (now >= st.nextBlink && st.blinkStart === 0) st.blinkStart = now;
        if (st.blinkStart > 0) {
          const bAge = (now - st.blinkStart) / 170;
          if (bAge >= 1) {
            st.blinkStart = 0;
            st.nextBlink = now + 2200 + Math.random() * 3400;
          } else {
            blinkAmt = Math.sin(bAge * Math.PI);
          }
        }
        if (optsRef.current.idleGaze && st.expr === "idle" && !st.dragging && !st.pressing && now >= st.nextGlance) {
          st.nextGlance = now + 2200 + Math.random() * 3000;
          if (Math.random() < 0.4) {
            st.glanceX = 0;
            st.glanceY = 0;
          } else {
            st.glanceX = (Math.random() - 0.5) * 20;
            st.glanceY = (Math.random() - 0.5) * 11;
          }
        }
      }

      if (st.petTimer > 0) {
        st.petTimer = Math.max(0, st.petTimer - dt);
        st.petting = lerp(st.petting, st.petTimer > 0 ? 1 : 0, damp * 1.2);
      } else {
        st.petting = lerp(st.petting, 0, damp);
      }

      st.squeeze = lerp(st.squeeze, st.pressing ? 1 : 0, 1 - Math.exp(-dt / 75));

      if (!st.dragging) {
        const k = 0.014;
        const c = 0.82;
        st.dragVx = (st.dragVx - st.dragX * k * dt) * Math.pow(c, dt / 16);
        st.dragVy = (st.dragVy - st.dragY * k * dt) * Math.pow(c, dt / 16);
        st.dragX += st.dragVx;
        st.dragY += st.dragVy;
        if (Math.abs(st.dragX) < 0.05 && Math.abs(st.dragVx) < 0.05) st.dragX = st.dragVx = 0;
        if (Math.abs(st.dragY) < 0.05 && Math.abs(st.dragVy) < 0.05) st.dragY = st.dragVy = 0;
      }

      if (!st.pipDragging) {
        const k = 0.018;
        const c = 0.8;
        st.pipVx = (st.pipVx - st.pipX * k * dt) * Math.pow(c, dt / 16);
        st.pipVy = (st.pipVy - st.pipY * k * dt) * Math.pow(c, dt / 16);
        st.pipX += st.pipVx;
        st.pipY += st.pipVy;
        if (Math.abs(st.pipX) < 0.05 && Math.abs(st.pipVx) < 0.05) st.pipX = st.pipVx = 0;
        if (Math.abs(st.pipY) < 0.05 && Math.abs(st.pipVy) < 0.05) st.pipY = st.pipVy = 0;
      }

      const exprT = runAnim ? (now - st.exprStart) / 1000 : 0.45;
      const pose = evaluateExpression(st.expr, exprT, blinkAmt);

      const wantYaw = clamp(st.targetYaw + pose.yawAdd + st.glanceX * 0.45, -20, 20);
      const wantPitch = clamp(st.targetPitch + pose.pitchAdd - st.glanceY * 0.4, -14, 14);
      st.yaw = runAnim ? lerp(st.yaw, wantYaw, damp) : wantYaw;
      st.pitch = runAnim ? lerp(st.pitch, wantPitch, damp) : wantPitch;

      const wantLookX = clamp(st.targetLookX + pose.eyeDx + st.glanceX, -22, 22);
      const wantLookY = clamp(st.targetLookY + pose.eyeDy + st.glanceY, -16, 16);
      st.lookX = runAnim ? lerp(st.lookX, wantLookX, damp * 1.4) : wantLookX;
      st.lookY = runAnim ? lerp(st.lookY, wantLookY, damp * 1.4) : wantLookY;

      if (st.petting > 0.25) {
        pose.L.mode = "happy";
        pose.R.mode = "happy";
        pose.headRot += Math.sin(now * 0.012) * 5 * st.petting;
        pose.headSy *= 1 - 0.05 * st.petting;
        pose.headSx *= 1 + 0.05 * st.petting;
      }

      const sqSx = 1 + st.squeeze * 0.14;
      const sqSy = 1 - st.squeeze * 0.13;
      if (st.squeeze > 0.35) {
        pose.L.mode = "happy";
        pose.R.mode = "happy";
      }

      const dragStretchX = 1 + Math.min(0.1, Math.abs(st.dragX) * 0.0022) - Math.min(0.06, Math.abs(st.dragY) * 0.0014);
      const dragStretchY = 1 + Math.min(0.1, Math.abs(st.dragY) * 0.0022) - Math.min(0.06, Math.abs(st.dragX) * 0.0014);
      const hx = pose.headX + st.dragX;
      const hy = pose.headY + st.dragY + st.squeeze * 8;
      const hRot = pose.headRot + st.yaw * 0.22 + st.dragX * 0.16;
      const hsx = pose.headSx * sqSx * dragStretchX;
      const hsy = pose.headSy * sqSy * dragStretchY;

      if (refs.head) {
        refs.head.setAttribute(
          "transform",
          `translate(${r2(AVATAR_CENTER + hx)} ${r2(AVATAR_CENTER + hy)}) rotate(${r2(hRot)}) scale(${r2(hsx)} ${r2(hsy)}) translate(${-AVATAR_CENTER} ${-AVATAR_CENTER})`,
        );
      }

      if (is3D) {
        const nSlabs = Math.max(1, refs.slabs.length);
        const maxX = -st.yaw * 0.58;
        const maxY = 5.5 + st.pitch * 0.44;
        for (const slab of refs.slabs) {
          const idx = Number(slab.getAttribute("data-slab")) || 1;
          const frac = idx / nSlabs;
          const sc = r2(1 - frac * 0.018);
          const ox = r2(AVATAR_CENTER + maxX * frac);
          const oy = r2(AVATAR_BASE_Y + maxY * frac);
          slab.setAttribute("transform", `translate(${ox} ${oy}) scale(${sc} ${sc}) translate(${-AVATAR_CENTER} ${-AVATAR_BASE_Y})`);
        }
        if (refs.specular) {
          refs.specular.setAttribute("transform", `translate(${r2(st.yaw * 0.55)} ${r2(-st.pitch * 0.45)})`);
        }
        if (skin.caustic) {
          const cx = String(r2(skin.caustic.cx + st.yaw * 0.7));
          const cy = String(r2(skin.caustic.cy - st.pitch * 0.55));
          refs.causticAdd?.setAttribute("cx", cx);
          refs.causticAdd?.setAttribute("cy", cy);
          refs.causticScreen?.setAttribute("cx", cx);
          refs.causticScreen?.setAttribute("cy", cy);
        }
        if (refs.zenith) {
          refs.zenith.setAttribute("cx", String(r2(AVATAR_CENTER + st.yaw * 0.5)));
          refs.zenith.setAttribute("cy", String(r2(48 - st.pitch * 0.35)));
        }
        if (refs.shadow) {
          const shScale = 1 - clamp(-hy / 80, -0.15, 0.25);
          refs.shadow.setAttribute("cx", String(r2(AVATAR_CENTER + hx * 0.6)));
          refs.shadow.setAttribute("rx", String(r2(66 * shScale * hsx)));
        }
      }

      if (refs.pip) {
        const px = AVATAR_CENTER + pose.pipX + st.pipX + st.yaw * 0.45;
        const py = geom.pipY + pose.pipY + st.pipY - st.pitch * 0.25;
        const pr = pose.pipRot + st.pipX * 0.6 + st.yaw * 0.35;
        refs.pip.setAttribute("transform", `translate(${r2(px)} ${r2(py)}) rotate(${r2(pr)})`);
      }

      const parallaxX = is3D ? st.yaw * 0.65 : 0;
      const parallaxY = is3D ? -st.pitch * 0.55 : 0;
      const ex = st.lookX * 0.8 + parallaxX;
      const ey = st.lookY * 0.75 + parallaxY;

      if (pose.special && refs.special) {
        refs.eyeL?.setAttribute("opacity", "0");
        refs.eyeR?.setAttribute("opacity", "0");
        refs.special.setAttribute("opacity", "1");
        refs.special.setAttribute("transform", `translate(${r2(ex * 0.6)} ${r2(ey * 0.6)})`);
        refs.special.innerHTML = renderSpecialOverlaySvg(pose.special, pose.specialPhase, eyeFill, eyeStroke, eyeSpec);
      } else {
        refs.eyeL?.setAttribute("opacity", "1");
        refs.eyeR?.setAttribute("opacity", "1");
        refs.special?.setAttribute("opacity", "0");
        updateEyeDom(
          refs.eyeL, refs.eyeFillL, refs.eyeStrokeL, refs.eyeShFillL, refs.eyeShStrokeL,
          eyeSpec.lx, eyeSpec.ly, eyeSpec.rot, pose.L, eyeSpec.rx, eyeSpec.ry, ex, ey,
        );
        updateEyeDom(
          refs.eyeR, refs.eyeFillR, refs.eyeStrokeR, refs.eyeShFillR, refs.eyeShStrokeR,
          eyeSpec.rxPos, eyeSpec.ryPos, eyeSpec.rot, pose.R, eyeSpec.rx, eyeSpec.ry, ex, ey,
        );
      }
    };

    // Interactive pointer gestures
    let dragStart: { x: number; y: number } | null = null;
    let pipStart: { x: number; y: number } | null = null;

    const onPipMove = (ev: PointerEvent) => {
      if (!st.pipDragging || !pipStart) return;
      st.pipX = clamp((ev.clientX - pipStart.x) * 0.6, -42, 42);
      st.pipY = clamp((ev.clientY - pipStart.y) * 0.6, -38, 22);
    };
    const onPipUp = () => {
      window.removeEventListener("pointermove", onPipMove);
      const pulled = Math.hypot(st.pipX, st.pipY);
      st.pipDragging = false;
      st.pipVx = -st.pipX * 0.25;
      st.pipVy = -st.pipY * 0.25;
      pipStart = null;
      if (pulled > 18) {
        st.expr = "dizzy";
        st.exprStart = performance.now();
        optsRef.current.onTriggerExpression?.("dizzy");
      }
    };
    const onPipDown = (ev: Event) => {
      const pe = ev as PointerEvent;
      pe.stopPropagation();
      st.pipDragging = true;
      pipStart = { x: pe.clientX, y: pe.clientY };
      window.addEventListener("pointermove", onPipMove);
      window.addEventListener("pointerup", onPipUp, { once: true });
    };

    const onDragMove = (ev: PointerEvent) => {
      if (!dragStart) return;
      const dx = ev.clientX - dragStart.x;
      const dy = ev.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 8) {
        st.pressing = false;
        st.dragX = clamp(dx * 0.42, -46, 46);
        st.dragY = clamp(dy * 0.42, -46, 46);
      }
    };
    const onDragUp = () => {
      window.removeEventListener("pointermove", onDragMove);
      st.pressing = false;
      st.dragging = false;
      dragStart = null;
    };
    const onPointerDown = (ev: PointerEvent) => {
      if (st.pipDragging) return;
      st.pressing = true;
      st.dragging = true;
      dragStart = { x: ev.clientX, y: ev.clientY };
      window.addEventListener("pointermove", onDragMove);
      window.addEventListener("pointerup", onDragUp, { once: true });
    };

    const onGlobalPointerMove = (ev: PointerEvent) => {
      if (!optsRef.current.pointerFollow) return;
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const nx = clamp((ev.clientX - cx) / (rect.width * 1.6), -1, 1);
      const ny = clamp((ev.clientY - cy) / (rect.height * 1.6), -1, 1);
      st.targetYaw = nx * 16;
      st.targetPitch = -ny * 11;
      st.targetLookX = nx * 14;
      st.targetLookY = ny * 10;
      optsRef.current.onPointerLight?.(50 + nx * 24, 50 + ny * 24);

      const rx = (ev.clientX - rect.left) / rect.width;
      const ry = (ev.clientY - rect.top) / rect.height;
      if (rx > 0.15 && rx < 0.85 && ry > 0.08 && ry < 0.42 && !st.dragging) {
        const now = performance.now();
        const dx = ev.clientX - st.lastPetX;
        if (Math.abs(dx) > 5) {
          const dir = Math.sign(dx);
          if (st.lastPetDir && dir !== st.lastPetDir && now - st.lastPetAt < 450) {
            st.petReversals++;
            if (st.petReversals >= 3) {
              st.petTimer = 1400;
              st.petReversals = 0;
            }
          } else if (now - st.lastPetAt > 600) {
            st.petReversals = 0;
          }
          st.lastPetDir = dir;
          st.lastPetX = ev.clientX;
          st.lastPetAt = now;
        }
      }
    };

    if (interactive) {
      refs.pip?.addEventListener("pointerdown", onPipDown);
      container.addEventListener("pointerdown", onPointerDown);
      window.addEventListener("pointermove", onGlobalPointerMove);
    }

    let rafId = 0;
    let lastTs = performance.now();
    let destroyed = false;

    applyFrame(lastTs, 16);
    const tick = (now: number) => {
      if (destroyed) return;
      const dt = clamp(now - lastTs, 4, 48);
      lastTs = now;
      applyFrame(now, dt);
      rafId = requestAnimationFrame(tick);
    };
    if (runAnim) rafId = requestAnimationFrame(tick);

    return () => {
      destroyed = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (interactive) {
        refs.pip?.removeEventListener("pointerdown", onPipDown);
        container.removeEventListener("pointerdown", onPointerDown);
        window.removeEventListener("pointermove", onGlobalPointerMove);
        window.removeEventListener("pointermove", onDragMove);
        window.removeEventListener("pointermove", onPipMove);
      }
    };
  }, [
    avatar.shape,
    avatar.roundness,
    avatar.mode,
    avatar.color,
    avatar.colorHex,
    avatar.skin,
    avatar.view,
    avatar.eyeStyle,
    avatar.eyeTint,
    avatar.resolvedEyeColor,
    avatar.knockoutEyes,
    avatar.crest,
    appearance,
    sizePx,
    groundShadow,
    lite,
    interactive,
    animated,
    uid,
  ]);

  return <div ref={hostRef} className={className} />;
}
