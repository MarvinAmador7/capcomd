"use client";

// The Bot Avatar Studio: deterministic procedural avatars across 4 collections (Pixel, Sculpted, Geometric, Aura),
// with 6 surface finishes, 7 size-adaptive textures, 4 backdrops, 10 high-contrast palettes, curated presets,
// dynamic per-collection trait tuning, HUD scale check (14/24/64 px), crew builder, SVG/PNG export, and v1+v2 share links.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  CATALOG, CATALOG_V2, COLLECTIONS, MOODS, SURFACE_FINISHES, SURFACE_TEXTURES, TEXTURE_INTENSITIES, BACKDROPS,
  avatarSvg, botGrid, botTraits, gridSvg, paletteColors, pixelTraitsOf, resolveAvatar, rng, switchCollection,
  withAvatarOverrides, withAvatarTrait,
  type AvatarCollection, type AvatarPreset, type BackdropStyle, type Mood, type ResolvedAvatar,
  type SurfaceFinish, type SurfaceTexture, type TextureIntensity,
} from "@/lib/vendor/bot-avatar.js";
import { SITE } from "@/lib/site";
import { Exploded } from "./Exploded";
import { Dropdown } from "./Dropdown";
import {
  BACKDROP_LABEL, FINISH_LABEL, INTENSITY_LABEL, PART_SLOTS, ROLES, SLOT_LABEL, TEXTURE_LABEL,
  avatarPng, crewV2Png, decodeAny, describeV2, download, encodeV2, fileNameV2, fits, odds, partIcon, partOf,
  randomSeed, setPart, type Backdrop, type BotTraits, type PartSlot, type Role, type Size,
} from "@/lib/playground";

const STORE = "capcomd.bots.crew.v1";
const KEYS = "capcomd.bots.keys.v1";
const CREW_MAX = 12;
const SIZES: Array<[Size, string]> = [["full", "Full body"], ["small", "Head and shoulders"], ["xs", "Head"]];
const SIZE_NAME: Record<Size, string> = { full: "full body", small: "head and shoulders", xs: "head" };
const MOOD_LABEL: Record<Mood, string> = { happy: "Happy", sleepy: "Sleepy", oops: "Oops", love: "Love" };

type StudioTab = "style" | "surface" | "traits";
const TABS: Array<[StudioTab, string]> = [["style", "Style"], ["surface", "Surface"], ["traits", "Traits"]];

/** Pixel collection's 14 parts, grouped as you'd look at a bot. */
const GROUPS: Array<[string, PartSlot[]]> = [
  ["Head", ["head", "antenna", "accessory", "ears"]],
  ["Face", ["screen", "eyes", "mouth", "blush"]],
  ["Body", ["torso", "plate", "pose", "legs"]],
  ["Style", ["palette", "dither"]],
];
const ORDER: PartSlot[] = GROUPS.flatMap(([, s]) => s);
const PREVIEW: Record<PartSlot, Size> = Object.fromEntries(
  PART_SLOTS.map((s) => [s, ["torso", "plate", "pose", "legs", "dither"].includes(s) ? "full" : "small"]),
) as Record<PartSlot, Size>;

const CONFETTI = ["#FF7A10", "#9457DC", "#5EE6FF", "#F7A3DA"];

const svgOfAvatar = (av: ResolvedAvatar, size: Size) =>
  avatarSvg({ avatar: av, size, label: "", decorative: true }).replace(/ width="\d+" height="\d+"/, "");

const fmt = (n: number) => n.toLocaleString("en-US");
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function readCrew(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && decodeAny(x) !== null).slice(0, CREW_MAX) : [];
  } catch { return []; }
}
function writeCrew(c: string[]) { try { localStorage.setItem(STORE, JSON.stringify(c)); } catch { /* private mode */ } }

function pinnedTraitsOf(av: ResolvedAvatar): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of av.overrides) if (k !== "palette" && av.traits[k]) out[k] = av.traits[k]!;
  return out;
}

export function Playground({ initialSeed, counts }: { initialSeed: string; counts: Record<Role, number> }) {
  const [av, setAv] = useState<ResolvedAvatar>(() => resolveAvatar({ version: 2, collection: "pixel", seed: initialSeed, role: "worker" }));
  const [tab, setTab] = useState<StudioTab>("style");
  const [size, setSize] = useState<Size>("full");
  const [seedText, setSeedText] = useState(initialSeed);
  const [pixelSlot, setPixelSlot] = useState<PartSlot>("head");
  const [v2Slot, setV2Slot] = useState<string>("silhouette");
  const [pulls, setPulls] = useState(0);
  const [cheer, setCheer] = useState(false);
  const [crew, setCrew] = useState<string[]>([]);
  const [scale, setScale] = useState(8);
  const [bg, setBg] = useState<Backdrop>("none");
  const [status, setStatus] = useState("");
  const [canShare, setCanShare] = useState(false);
  const [origin, setOrigin] = useState("");
  const [keys, setKeys] = useState(true);
  const [pop, setPop] = useState<string | null>(null);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const remembered = useRef<Partial<Record<AvatarCollection, Record<string, string>>>>({});
  const loaded = useRef(false);
  const flashTimer = useRef<number | undefined>(undefined);
  const cheerTimer = useRef<number | undefined>(undefined);

  // Sync URL hash (supports both legacy v1 #s=...&t=... and v2 #v=2&c=...)
  useEffect(() => {
    const shared = location.hash.length > 1 ? decodeAny(location.hash) : null;
    if (shared) {
      setAv(shared.avatar);
      setSize(shared.size);
      setSeedText(shared.avatar.seed);
    }
    setCrew(readCrew());
    setCanShare(typeof navigator.share === "function");
    setOrigin(`${location.origin}${location.pathname}`);
    try { setKeys(localStorage.getItem(KEYS) !== "off"); } catch { /* default on */ }
    loaded.current = true;
    const onHash = () => {
      const sh = decodeAny(location.hash);
      if (sh) { setAv(sh.avatar); setSize(sh.size); setSeedText(sh.avatar.seed); setCheer(false); }
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.clearTimeout(flashTimer.current);
      window.clearTimeout(cheerTimer.current);
    };
  }, []);

  const code = useMemo(() => encodeV2(av, size), [av, size]);
  useEffect(() => { if (loaded.current) history.replaceState(null, "", `#${code}`); }, [code]);
  const link = `${origin}#${code}`;

  const flash = (m: string) => {
    setStatus(m);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setStatus(""), 2400);
  };

  const commit = useCallback((next: ResolvedAvatar) => {
    remembered.current[next.collection] = pinnedTraitsOf(next);
    setAv(next);
    setCheer(false);
  }, []);

  const selectCollection = useCallback((col: AvatarCollection) => {
    setAv((cur) => {
      if (cur.collection === col) return cur;
      remembered.current[cur.collection] = pinnedTraitsOf(cur);
      const next = switchCollection(cur, col, remembered.current[col]);
      const slots = CATALOG_V2.collections[col].slots;
      if (col !== "pixel" && slots.length > 0 && !slots.some((s) => s.id === v2Slot)) {
        setV2Slot(slots[0]!.id);
      }
      return next;
    });
    setCheer(false);
  }, [v2Slot]);

  const applyPreset = useCallback((preset: AvatarPreset) => {
    setAv((cur) => {
      remembered.current[cur.collection] = pinnedTraitsOf(cur);
      const next = resolveAvatar({
        version: 2,
        collection: preset.collection,
        seed: cur.seed,
        role: cur.role,
        palette: preset.palette ?? (cur.overrides.includes("palette") ? cur.palette : undefined),
        surface: preset.surface,
        traits: preset.traits,
      });
      remembered.current[next.collection] = pinnedTraitsOf(next);
      const slots = CATALOG_V2.collections[preset.collection].slots;
      if (preset.collection !== "pixel" && slots.length > 0) setV2Slot(slots[0]!.id);
      return next;
    });
    setCheer(false);
    setPulls((n) => n + 1);
  }, []);

  const pull = useCallback(() => {
    const s = randomSeed();
    remembered.current = {};
    setAv((cur) => resolveAvatar({
      version: 2,
      collection: cur.collection,
      seed: s,
      role: cur.role,
      surface: cur.surface,
    }));
    setSeedText(s);
    setCheer(false);
    setPulls((n) => n + 1);
  }, []);

  const resetToAuto = useCallback(() => {
    remembered.current[av.collection] = undefined;
    commit(resolveAvatar({ version: 2, collection: av.collection, seed: av.seed, role: av.role }));
    flash("Reset traits and surface to seed defaults.");
  }, [av.collection, av.seed, av.role, commit]);

  const save = useCallback(() => {
    const c = encodeV2(av, size);
    if (crew.includes(c)) { flash(`${av.name} is already in your crew.`); return; }
    if (crew.length >= CREW_MAX) { flash(`Your crew is full (${CREW_MAX}). Remove one first.`); return; }
    const next = [...crew, c]; setCrew(next); writeCrew(next); flash(`${av.name} joined your crew.`);
  }, [av, size, crew]);

  const copy = useCallback(async () => {
    try { await navigator.clipboard.writeText(link); flash("Link copied."); } catch { flash("Open Share and copy the link from there."); }
  }, [link]);

  const savePng = useCallback(async () => {
    const name = `${fileNameV2(av)}-${size}@${scale}x.png`;
    download(await avatarPng(av, size, scale, bg), name);
    flash(`Saved ${name}`);
  }, [av, size, scale, bg]);

  const saveSvg = () => {
    const name = `${fileNameV2(av)}-${size}.svg`;
    download(new Blob([avatarSvg({ avatar: av, size, scale, label: describeV2(av) })], { type: "image/svg+xml" }), name);
    flash(`Saved ${name}`);
  };

  const doCheer = () => {
    setCheer(true); setPulls((n) => n + 1);
    window.clearTimeout(cheerTimer.current);
    cheerTimer.current = window.setTimeout(() => setCheer(false), 2200);
  };

  const activeSlots = useMemo(() => CATALOG_V2.collections[av.collection].slots, [av.collection]);
  const viaKey = useRef(false);
  const stepPart = useCallback((d: number) => {
    viaKey.current = !!document.activeElement?.closest(".pg__panel");
    if (av.collection === "pixel") {
      setPixelSlot((s) => ORDER[(ORDER.indexOf(s) + d + ORDER.length) % ORDER.length]!);
    } else {
      setV2Slot((s) => {
        const ids = activeSlots.map((x) => x.id);
        const idx = Math.max(0, ids.indexOf(s));
        return ids[(idx + d + ids.length) % ids.length] ?? ids[0] ?? "silhouette";
      });
    }
  }, [av.collection, activeSlots]);

  useEffect(() => {
    if (!viaKey.current) return;
    viaKey.current = false;
    const val = av.collection === "pixel" ? pixelSlot : v2Slot;
    document.querySelector<HTMLInputElement>(`input[name="part"][value="${val}"]`)?.focus();
  }, [av.collection, pixelSlot, v2Slot]);

  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement;
      if (el.closest("input[type=text], input:not([type]), textarea, select, [contenteditable]")) return;
      const k = e.key.toLowerCase();
      const act: Record<string, () => void> = {
        r: pull, s: save, c: () => void copy(), d: () => void savePng(),
        "[": () => stepPart(-1), "]": () => stepPart(1), ",": () => stepPart(-1), ".": () => stepPart(1),
      };
      if (act[k] && !e.shiftKey) { e.preventDefault(); act[k](); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keys, pull, save, copy, savePng, stepPart]);

  useEffect(() => {
    if (!pop) return;
    const onDown = (e: PointerEvent) => { if (!(e.target as Element).closest(".pg__popwrap")) setPop(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { document.getElementById(`btn-${pop}`)?.focus(); setPop(null); } };
    document.addEventListener("pointerdown", onDown); document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
  }, [pop]);

  const toggle = (name: string) => setPop((cur) => (cur === name ? null : name));
  const setShortcuts = (on: boolean) => { setKeys(on); try { localStorage.setItem(KEYS, on ? "on" : "off"); } catch { /* noop */ } };

  const pixelT: BotTraits = useMemo(() => pixelTraitsOf(av), [av]);
  const p = av.collection === "pixel" ? odds(pixelT) : -1;
  const desc = describeV2(av);
  const shown = useMemo(() => {
    if (!cheer) return av;
    const orchestrator = av.role === "planner" || av.role === "lead" || av.traits.antenna === "crown" || av.traits.antenna === "flag";
    return withAvatarOverrides(av, { mood: "happy", pose: "cheer", accessory: orchestrator ? undefined : "party" });
  }, [av, cheer]);

  const big = useMemo(() => svgOfAvatar(shown, size), [shown, size]);
  const hudXs = useMemo(() => avatarSvg({ avatar: av, size: "xs", scale: 1, label: "", decorative: true }), [av]);
  const hudSmall = useMemo(() => avatarSvg({ avatar: av, size: "small", scale: 1, label: "", decorative: true }), [av]);
  const hudFull = useMemo(() => avatarSvg({ avatar: av, size: "full", scale: 2, label: "", decorative: true }), [av]);

  const colPreviews = useMemo(
    () => Object.fromEntries(COLLECTIONS.map((c) => {
      const sample = c === av.collection ? av : switchCollection(av, c, remembered.current[c]);
      return [c, svgOfAvatar(sample, "full")];
    })) as Record<AvatarCollection, string>,
    [av],
  );

  const confetti = useMemo(() => {
    if (!cheer) return [];
    const r = rng(av.seed, "confetti");
    return Array.from({ length: 26 }, () => ({ x: (r() % 10000) / 100, y: (r() % 10000) / 143, s: r() % 2 === 0 ? 0.7 : 1, c: CONFETTI[r() % CONFETTI.length]! }));
  }, [cheer, av.seed]);

  const crewBots = useMemo(() => crew.map((c) => ({ code: c, item: decodeAny(c)! })), [crew]);

  // Dropdown icons (drawn in current collection!)
  const roleIcons = useMemo(
    () => Object.fromEntries(ROLES.map((r) => [r, avatarSvg({ avatar: resolveAvatar({ version: 2, collection: av.collection, seed: av.seed, role: r, surface: av.surface }), size: "xs", scale: 2, label: "", decorative: true })])) as Record<Role, string>,
    [av.collection, av.seed, av.surface],
  );
  const sizeIcons = useMemo(
    () => Object.fromEntries(SIZES.map(([z]) => [z, avatarSvg({ avatar: av, size: z, scale: z === "xs" ? 2 : 1, label: "", decorative: true })])) as Record<Size, string>,
    [av],
  );
  const moodIcons = useMemo(
    () => ({
      ...Object.fromEntries((Object.keys(MOODS) as Mood[]).map((m) => [m, avatarSvg({ avatar: withAvatarOverrides(av, { mood: m }), size: "xs", scale: 2, label: "", decorative: true })])),
      own: avatarSvg({ avatar: av, size: "xs", scale: 2, label: "", decorative: true }),
    }) as Record<Mood | "own", string>,
    [av],
  );
  const mood = av.collection === "pixel"
    ? (Object.keys(MOODS) as Mood[]).find((m) => pixelT.eyes === MOODS[m].eyes && pixelT.mouth === MOODS[m].mouth)
    : undefined;

  const pixelIcons = useMemo(
    () => av.collection === "pixel"
      ? (Object.fromEntries(PART_SLOTS.map((sl) => [sl, partIcon(pixelT, sl)])) as Record<PartSlot, string>)
      : null,
    [av.collection, pixelT],
  );

  const pal = paletteColors(av.palette);
  const meta = CATALOG_V2.collections[av.collection];
  const sizePx = CATALOG.frames[size].w;

  const onStageMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (reduced()) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    setTilt({ x: nx * 14, y: -ny * 14 });
  };

  return (
    <>
      <section className="pg" aria-label="Bot Avatar Studio">
        <div className="pg__stage">
          <div
            className="pg__slot pg__slot--studio"
            data-load
            style={{
              ["--d" as string]: "120ms",
              ["--glow-eye" as string]: pal.eye,
              ["--glow-body" as string]: pal.body1,
            }}
            onPointerMove={onStageMove}
            onPointerLeave={() => setTilt({ x: 0, y: 0 })}
          >
            <span className="pg__ambient" aria-hidden="true" />
            <span className="floor" aria-hidden="true" />
            {confetti.length > 0 && (
              <svg className="pg__confetti" viewBox="0 0 100 70" preserveAspectRatio="none" aria-hidden="true" shapeRendering="crispEdges">
                {confetti.map((c, i) => <rect key={i} x={c.x} y={c.y} width={c.s} height={c.s * 1.4} fill={c.c} />)}
              </svg>
            )}
            <div
              key={pulls}
              className={`pg__bot pg__bot--${size} pg__bot--${av.collection}`}
              style={{ transform: `perspective(600px) rotateX(${tilt.y.toFixed(2)}deg) rotateY(${tilt.x.toFixed(2)}deg)` }}
              role="img"
              aria-label={`${av.name}, ${meta.label} ${av.role}${cheer ? ", cheering" : ""}`}
              aria-describedby="pg-desc"
              dangerouslySetInnerHTML={{ __html: big }}
            />
            <p className="pg__tag" aria-hidden="true"><b>{av.name}</b> <span>{meta.label} · {av.role}</span></p>
          </div>

          <div className="pg__id">
            <h2 className="pg__name">{av.name}</h2>
            <p className="pg__meta">
              <span className="pg__badge">{meta.label}</span>
              <span>{av.role}</span>
              <code>{av.seed}</code>
            </p>
          </div>

          <div className="pg__hud" aria-label="App scale legibility check" data-testid="hud-scale-check">
            <span className="pg__hudlabel">App sizes</span>
            <div className="pg__huditems">
              <span className="pg__huditem">
                <span className="pg__hudbox" dangerouslySetInnerHTML={{ __html: hudXs }} />
                <code>14px</code>
              </span>
              <span className="pg__huditem">
                <span className="pg__hudbox" dangerouslySetInnerHTML={{ __html: hudSmall }} />
                <code>24px</code>
              </span>
              <span className="pg__huditem">
                <span className="pg__hudbox" dangerouslySetInnerHTML={{ __html: hudFull }} />
                <code>64px</code>
              </span>
            </div>
            <span className="pg__hudmeta">
              {FINISH_LABEL[av.surface.finish]}
              {av.surface.texture !== "none" ? ` · ${TEXTURE_LABEL[av.surface.texture]}` : ""}
              {av.surface.backdrop !== "none" ? ` · ${BACKDROP_LABEL[av.surface.backdrop]}` : ""}
            </span>
          </div>

          <p className="pg__odds" data-load style={{ ["--d" as string]: "220ms" }}>
            {av.collection === "pixel"
              ? p > 0
                ? <>1 in {fmt(Math.round(1 / p))} ids draw exactly this Pixel {av.role}, of {fmt(counts[av.role])} possible.</>
                : <>Made by hand: custom Pixel {av.role}. {fmt(counts[av.role])} seeded Pixel {av.role}s are possible, plus yours.</>
              : <>{meta.tagline}. Deterministic from <code>{av.seed}</code> with {FINISH_LABEL[av.surface.finish].toLowerCase()} shading.</>}
          </p>
          <p className="sr" id="pg-desc">{desc}</p>

          <div className="pg__bar" data-load style={{ ["--d" as string]: "260ms" }} role="group" aria-label="Bot actions" data-ui>
            <button type="button" className="pg__act" onClick={doCheer}>Cheer</button>
            <button type="button" className="pg__act" onClick={save} aria-keyshortcuts="S">Add to crew <kbd aria-hidden="true">S</kbd></button>
            <Pop label="Download" kbd="D" open={pop === "download"} onToggle={() => toggle("download")}>
              <Group legend="Backdrop">
                {([["none", "None"], ["floor", "Floor"], ["paper", "Paper"]] as const).map(([v, l]) => <Seg key={v} name="bg" checked={bg === v} onChange={() => setBg(v)}>{l}</Seg>)}
              </Group>
              <label className="pg__field pg__field--inline">
                <span>Scale</span>
                <select value={scale} onChange={(e) => setScale(Number(e.target.value))}>
                  {Array.from({ length: 16 }, (_, i) => i + 1).map((s) => <option key={s} value={s}>{s}× · {sizePx * s} px</option>)}
                </select>
              </label>
              <div className="pg__row2">
                <button type="button" className="pg__btn pg__btn--primary" onClick={() => void savePng()} aria-keyshortcuts="D">PNG</button>
                <button type="button" className="pg__btn" onClick={saveSvg}>SVG</button>
              </div>
              <p className="pg__hint">The {meta.label} {SIZE_NAME[size]}, {sizePx * scale}×{sizePx * scale} px. SVGs are crisp vector/IR with transparent canvas.</p>
            </Pop>
            <Pop label="Share" kbd="C" open={pop === "share"} onToggle={() => toggle("share")}>
              <label className="pg__field">
                <span>Link to this bot</span>
                <input type="text" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
              </label>
              <div className="pg__row2">
                <button type="button" className="pg__btn pg__btn--primary" onClick={() => void copy()} aria-keyshortcuts="C">Copy link</button>
                {canShare && <button type="button" className="pg__btn" onClick={() => void navigator.share({ title: `${av.name}, a capcomd bot`, url: link }).catch(() => {})}>Share…</button>}
              </div>
              <p className="pg__hint">Encodes collection, seed, role, surface finish, texture, backdrop, palette, and traits.</p>
            </Pop>
          </div>
          <p className="pg__license">{SITE.license}</p>
        </div>

        <form className="pg__panel pg__panel--studio" data-ui data-load style={{ ["--d" as string]: "180ms" }} onSubmit={(e) => e.preventDefault()} aria-label="Bot Avatar Builder">
          {/* Always-visible 4-Collection Live Switcher */}
          <div className="pg__cols" role="radiogroup" aria-label="Avatar collection" data-testid="collection-switcher">
            {COLLECTIONS.map((col) => {
              const cm = CATALOG_V2.collections[col];
              const active = av.collection === col;
              return (
                <button
                  key={col}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`collection-${col}`}
                  className={`pg__colcard${active ? " pg__colcard--active" : ""}`}
                  onClick={() => selectCollection(col)}
                >
                  <span className="pg__colthumb" aria-hidden="true" dangerouslySetInnerHTML={{ __html: colPreviews[col] }} />
                  <span className="pg__colcopy">
                    <b>{cm.label}</b>
                    <small>{cm.tagline}</small>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Studio Mode Tabs + Reset */}
          <div className="pg__tabrow">
            <div className="pg__tabs" role="tablist" aria-label="Studio inspector tabs">
              {TABS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  data-testid={`studio-tab-${id}`}
                  className={`pg__tab${tab === id ? " pg__tab--active" : ""}`}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button type="button" className="pg__btn" onClick={resetToAuto} data-testid="reset-to-auto">Reset</button>
          </div>

          {/* Seed + Pull + Role / Size / Mood */}
          <div className="pg__pull">
            <label className="pg__field pg__field--grow" data-ui>
              <span>Agent id or any text</span>
              <input
                type="text"
                value={seedText}
                maxLength={64}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => {
                  setSeedText(e.target.value);
                  const clean = e.target.value.trim();
                  if (clean) {
                    commit(resolveAvatar({
                      version: 2,
                      collection: av.collection,
                      seed: clean,
                      role: av.role,
                      palette: av.overrides.includes("palette") ? av.palette : undefined,
                      surface: av.surface,
                      traits: pinnedTraitsOf(av),
                    }));
                  }
                }}
              />
            </label>
            <button type="button" className="button pg__pullbtn" onClick={pull} aria-keyshortcuts="R">Pull</button>
          </div>

          <div className="pg__trio">
            <Dropdown
              label="Role"
              value={av.role}
              onChange={(r) => commit(resolveAvatar({ version: 2, collection: av.collection, seed: av.seed, role: r, surface: av.surface }))}
              options={ROLES.map((r) => ({ value: r, label: r, icon: roleIcons[r] }))}
            />
            <Dropdown
              label="Size"
              value={size}
              onChange={setSize}
              options={SIZES.map(([z, l]) => ({ value: z, label: l, icon: sizeIcons[z] }))}
            />
            <Dropdown
              label="Mood"
              value={mood ?? null}
              align="right"
              placeholder={{ label: "Own face", icon: moodIcons.own }}
              onChange={(m) => commit(withAvatarOverrides(av, { mood: m }))}
              options={(Object.keys(MOODS) as Mood[]).map((m) => ({ value: m, label: MOOD_LABEL[m], icon: moodIcons[m] }))}
            />
          </div>

          {/* TAB 1: STYLE (Curated Studio Presets + Collection Notes) */}
          {tab === "style" && (
            <div className="pg__section" data-testid="panel-style">
              <div className="pg__sechead">
                <span>Curated Studio Presets</span>
                <small>One-click recipes across all 4 collections</small>
              </div>
              <div className="pg__presets">
                {CATALOG_V2.presets.map((preset) => {
                  const preview = resolveAvatar({
                    version: 2,
                    collection: preset.collection,
                    seed: av.seed,
                    role: av.role,
                    palette: preset.palette,
                    surface: preset.surface,
                    traits: preset.traits,
                  });
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className="pg__preset"
                      data-testid={`preset-${preset.id}`}
                      onClick={() => applyPreset(preset)}
                    >
                      <span className="pg__presetthumb" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svgOfAvatar(preview, "small") }} />
                      <span className="pg__presetcopy">
                        <b>{preset.label}</b>
                        <small>{CATALOG_V2.collections[preset.collection].label} · {FINISH_LABEL[preview.surface.finish]}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 2: SURFACE (Finishes, Textures + Intensity, Backdrops, 10 Palettes) */}
          {tab === "surface" && (
            <div className="pg__section pg__section--surface" data-testid="panel-surface">
              <div className="pg__subblock">
                <span className="pg__label">Surface Finish</span>
                <div className="pg__chips">
                  {SURFACE_FINISHES.map((fin: SurfaceFinish) => (
                    <button
                      key={fin}
                      type="button"
                      aria-pressed={av.surface.finish === fin}
                      data-testid={`finish-${fin}`}
                      className={`pg__schip${av.surface.finish === fin ? " pg__schip--on" : ""}`}
                      onClick={() => commit({ ...av, surface: { ...av.surface, finish: fin } })}
                    >
                      {FINISH_LABEL[fin]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pg__subblock">
                <div className="pg__labelrow">
                  <span className="pg__label">Size-Adaptive Texture</span>
                  {av.surface.texture !== "none" && (
                    <div className="pg__intseg" role="radiogroup" aria-label="Texture intensity">
                      {TEXTURE_INTENSITIES.map((inten: TextureIntensity) => (
                        <button
                          key={inten}
                          type="button"
                          role="radio"
                          aria-checked={av.surface.textureIntensity === inten}
                          data-testid={`intensity-${inten}`}
                          className={`pg__intbtn${av.surface.textureIntensity === inten ? " pg__intbtn--on" : ""}`}
                          onClick={() => commit({ ...av, surface: { ...av.surface, textureIntensity: inten } })}
                        >
                          {INTENSITY_LABEL[inten]}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="pg__chips">
                  {SURFACE_TEXTURES.map((tex: SurfaceTexture) => (
                    <button
                      key={tex}
                      type="button"
                      aria-pressed={av.surface.texture === tex}
                      data-testid={`texture-${tex}`}
                      className={`pg__schip${av.surface.texture === tex ? " pg__schip--on" : ""}`}
                      onClick={() => commit({ ...av, surface: { ...av.surface, texture: tex } })}
                    >
                      {TEXTURE_LABEL[tex]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pg__subblock">
                <span className="pg__label">Backdrop</span>
                <div className="pg__chips">
                  {BACKDROPS.map((bd: BackdropStyle) => (
                    <button
                      key={bd}
                      type="button"
                      aria-pressed={av.surface.backdrop === bd}
                      data-testid={`backdrop-${bd}`}
                      className={`pg__schip${av.surface.backdrop === bd ? " pg__schip--on" : ""}`}
                      onClick={() => commit({ ...av, surface: { ...av.surface, backdrop: bd } })}
                    >
                      {BACKDROP_LABEL[bd]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pg__subblock">
                <span className="pg__label">Palette (10 High-Contrast)</span>
                <div className="pg__swatches">
                  {CATALOG_V2.palettes.map((entry) => {
                    const active = av.palette === entry.id;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        aria-pressed={active}
                        data-testid={`palette-${entry.id}`}
                        className={`pg__swatch${active ? " pg__swatch--on" : ""}`}
                        onClick={() => commit(withAvatarTrait(av, "palette", entry.id))}
                      >
                        <span className="pg__dots" aria-hidden="true">
                          <i style={{ background: entry.colors.body1 }} />
                          <i style={{ background: entry.colors.accent0 }} />
                          <i style={{ background: entry.colors.eye }} />
                        </span>
                        <span>{entry.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: TRAITS (Pixel 14-part grouped picker OR dynamic v2 slots for Sculpted / Geometric / Aura) */}
          {tab === "traits" && av.collection === "pixel" && pixelIcons && (
            <>
              <fieldset className="pg__picker" data-testid="panel-traits-pixel">
                <legend>Part <span className="pg__keyhint" aria-hidden="true"><kbd>[</kbd> <kbd>]</kbd></span></legend>
                {GROUPS.map(([g, slots]) => (
                  <div key={g} className="pg__pgroup" role="group" aria-label={g}>
                    <span className="pg__gname" aria-hidden="true">{g}</span>
                    {slots.map((s) => (
                      <label key={s} className="pg__ptab">
                        <input type="radio" name="part" value={s} checked={pixelSlot === s} onChange={() => setPixelSlot(s)} />
                        <span>
                          <span className="pg__picon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: pixelIcons[s] }} />
                          <b>{SLOT_LABEL[s]}</b>
                          <span className="sr">: </span>
                          <i>{partOf(s, pixelT[s]).label.replace(/ \(.*\)$/, "")}</i>
                        </span>
                      </label>
                    ))}
                  </div>
                ))}
              </fieldset>
              <PixelOptions
                slot={pixelSlot}
                av={av}
                t={pixelT}
                onPick={(id) => commit(withAvatarTrait(av, pixelSlot, id))}
              />
            </>
          )}

          {tab === "traits" && av.collection !== "pixel" && (
            <div className="pg__section" data-testid="panel-traits-v2">
              <div className="pg__chips" role="radiogroup" aria-label={`${meta.label} trait slots`}>
                {activeSlots.map((sl) => {
                  const active = v2Slot === sl.id;
                  const curVal = av.traits[sl.id] ?? "";
                  const curLabel = sl.parts.find((pt) => pt.id === curVal)?.label ?? curVal;
                  return (
                    <label key={sl.id} className={`pg__slotchip${active ? " pg__slotchip--on" : ""}`}>
                      <input type="radio" name="part" value={sl.id} checked={active} onChange={() => setV2Slot(sl.id)} />
                      <span><b>{sl.label}</b> <i>{curLabel}</i></span>
                    </label>
                  );
                })}
              </div>
              <V2TraitOptions
                av={av}
                slotId={activeSlots.some((s) => s.id === v2Slot) ? v2Slot : (activeSlots[0]?.id ?? "")}
                onPick={(slotId, id) => commit(withAvatarTrait(av, slotId, id))}
              />
            </div>
          )}
        </form>
      </section>

      <section className="pg-crew" aria-labelledby="pg-crew-title">
        <div className="pg-crew__head">
          <h2 className="pg-crew__title" id="pg-crew-title">Your crew</h2>
          <p>{crewBots.length ? `${crewBots.length} of ${CREW_MAX}, kept in this browser.` : <>Empty. Pull a bot you like and press <kbd>S</kbd>.</>}</p>
          {crewBots.length > 0 && (
            <div className="pg__row2">
              <button type="button" className="pg__btn" onClick={async () => { download(await crewV2Png(crewBots.map((x) => x.item.avatar)), "capcomd-crew.png"); flash("Saved capcomd-crew.png"); }}>Crew as one PNG</button>
              <button type="button" className="pg__btn" onClick={() => { setCrew([]); writeCrew([]); }}>Clear</button>
            </div>
          )}
        </div>
        {crewBots.length > 0 && (
          <ul className="pg-crew__list">
            {crewBots.map(({ code: key, item: { avatar: c, size: cs } }) => (
              <li key={key}>
                <button type="button" className="pg-crew__bot" aria-label={`Open ${c.name}, ${CATALOG_V2.collections[c.collection].label} ${c.role}`}
                  onClick={() => { setAv(c); setSize(cs); setSeedText(c.seed); setCheer(false); setPulls((n) => n + 1); window.scrollTo({ top: 0, behavior: reduced() ? "auto" : "smooth" }); }}>
                  <span className="floor" aria-hidden="true" />
                  <span className="pg-crew__svg" dangerouslySetInnerHTML={{ __html: svgOfAvatar(c, "full") }} />
                </button>
                <span className="pg-crew__name">{c.name}</span>
                <button type="button" className="pg-crew__x" aria-label={`Remove ${c.name} from your crew`}
                  onClick={() => setCrew((cur) => { const next = cur.filter((x) => x !== key); writeCrew(next); return next; })}>×</button>
              </li>
            ))}
          </ul>
        )}
        <div className="pg__keys">
          <label className="pg__switch"><input type="checkbox" checked={keys} onChange={(e) => setShortcuts(e.target.checked)} /> <span>Single-key shortcuts</span></label>
          <p><kbd>R</kbd> pull · <kbd>[</kbd> <kbd>]</kbd> or <kbd>,</kbd> <kbd>.</kbd> part · <kbd>S</kbd> add to crew · <kbd>C</kbd> copy link · <kbd>D</kbd> PNG</p>
        </div>
      </section>

      {av.collection === "pixel" && <Exploded t={pixelT} onPull={pull} />}
      <p className="pg__status" role="status" aria-live="polite">{status}</p>
    </>
  );
}

/** Pixel collection part options with live thumbnails and compatibility indicator. */
function PixelOptions({ slot, av, t, onPick }: { slot: PartSlot; av: ResolvedAvatar; t: BotTraits; onPick: (id: string) => void }) {
  const parts = CATALOG.slots[slot];
  const thumbs = useMemo(
    () => parts.map((p) => {
      const nextAv = p.id === t[slot] ? av : withAvatarTrait(av, slot, p.id);
      return svgOfAvatar(nextAv, PREVIEW[slot]);
    }),
    [parts, slot, av, t],
  );
  return (
    <fieldset className="pg__options">
      <legend>{SLOT_LABEL[slot]}<span className="sr">, now:</span><span aria-hidden="true"> · </span><span className="pg__current">{partOf(slot, t[slot]).label}</span></legend>
      <div className="pg__grid" data-ui>
        {parts.map((p, i) => {
          const ok = fits(t, slot, p.id);
          return (
            <label key={p.id} className={`pg__part${ok ? "" : " pg__part--moves"}`}>
              <input type="radio" name={`opt-${slot}`} checked={t[slot] === p.id} onChange={() => onPick(p.id)} />
              <span className="pg__thumb" dangerouslySetInnerHTML={{ __html: thumbs[i]! }} />
              <span className="pg__plabel">{p.label.replace(/ \(.*\)$/, "")}{ok ? "" : <span className="sr"> (another part changes too)</span>}</span>
            </label>
          );
        })}
      </div>
      <p className="pg__swap"><span className="pg__swapmark" aria-hidden="true" /> Dimmed: picking it changes another part too, to keep the bot valid.</p>
    </fieldset>
  );
}

/** Dynamic per-collection trait options for Sculpted, Geometric, and Aura. */
function V2TraitOptions({ av, slotId, onPick }: { av: ResolvedAvatar; slotId: string; onPick: (slotId: string, id: string) => void }) {
  const slot = CATALOG_V2.collections[av.collection].slots.find((s) => s.id === slotId);
  if (!slot) return null;
  const current = av.traits[slot.id] ?? "";
  const currentLabel = slot.parts.find((p) => p.id === current)?.label ?? current;
  const thumbs = useMemo(
    () => slot.parts.map((p) => svgOfAvatar(p.id === current ? av : withAvatarTrait(av, slot.id, p.id), "full")),
    [slot, av, current],
  );
  return (
    <fieldset className="pg__options">
      <legend>{slot.label}<span className="sr">, now:</span><span aria-hidden="true"> · </span><span className="pg__current">{currentLabel}</span></legend>
      <div className="pg__grid pg__grid--v2" data-ui>
        {slot.parts.map((p, i) => (
          <label key={p.id} className="pg__part" data-testid={`trait-${slot.id}-${p.id}`}>
            <input type="radio" name={`opt-${slot.id}`} checked={current === p.id} onChange={() => onPick(slot.id, p.id)} />
            <span className="pg__thumb" dangerouslySetInnerHTML={{ __html: thumbs[i]! }} />
            <span className="pg__plabel">{p.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Pop({ label, kbd, open, onToggle, children }: { label: string; kbd: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const id = label.toLowerCase();
  return (
    <div className="pg__popwrap" onBlur={(e) => { if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) onToggle(); }}>
      <button type="button" id={`btn-${id}`} className="pg__act" aria-expanded={open} aria-controls={`pop-${id}`} onClick={onToggle}>
        {label} <kbd aria-hidden="true" title={`${kbd}: ${label === "Download" ? "download a PNG" : "copy the link"}`}>{kbd}</kbd> <svg className="pg__caret" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <div className="pg__pop" id={`pop-${id}`} role="group" aria-label={`${label} options`} hidden={!open}>{children}</div>
    </div>
  );
}

function Group({ legend, wide, children }: { legend: string; wide?: boolean; children: ReactNode }) {
  return (
    <fieldset className={`pg__group${wide ? " pg__group--wide" : ""}`}>
      <legend>{legend}</legend>
      <div className="pg__seg" data-ui>{children}</div>
    </fieldset>
  );
}

function Seg({ name, checked, onChange, icon, big, children }: { name: string; checked: boolean; onChange: () => void; icon?: string; big?: boolean; children: ReactNode }) {
  return (
    <label className={`pg__opt${icon ? " pg__opt--icon" : ""}`}>
      <input type="radio" name={name} checked={checked} onChange={onChange} />
      <span>{icon && <span className={`pg__oicon${big ? " pg__oicon--big" : ""}`} aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon }} />}<span className="pg__oname">{children}</span></span>
    </label>
  );
}
