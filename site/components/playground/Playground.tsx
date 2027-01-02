"use client";

// The Bot Avatar Studio: unified Boop-style avatars (16 silhouettes, 12 flat swatches, 45 skins,
// 3 eye styles, 2D/3D, 36 expressions), crew builder, SVG/PNG/YAML export, and share links.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AVATAR_EYE_STYLES,
  AVATAR_SHAPES,
  EXPRESSION_GROUPS,
  FLAT_COLORS,
  ROLES,
  SHAPE_SPEC_MAP,
  SKIN_CATEGORIES,
  SKINS,
  SKIN_MAP,
  expressionForAgentState,
  renderAvatarSvg,
  resolveAvatar,
  resolveTeamAvatars,
  withAvatarTrait,
  type AvatarAppearance,
  type AvatarEyeStyle,
  type AvatarShapeId,
  type AvatarSkinId,
  type ExpressionId,
  type FlatColorId,
  type ResolvedAvatar,
  type Role,
  type SkinCategory,
} from "@/lib/vendor/bot-avatar.js";
import {
  DEFAULT_HERO_SPEC,
  decodeBoopHash,
  describeAvatar,
  download,
  encodeBoopHash,
  exportAvatarPng,
  exportAvatarSvg,
  exportCrewPng,
  fileNameAvatar,
  randomSeed,
  toProfileYaml,
  type StudioViewId,
} from "@/lib/playground";
import { LiveBoopAvatar } from "./LiveBoopAvatar";

const STORE = "capcomd.bots.crew.v2";
const CREW_MAX = 12;
const VIEWS: Array<[StudioViewId, string]> = [
  ["stage", "Stage"],
  ["app", "Capcomd App Preview"],
  ["shapes", "All 16 Shapes"],
  ["skins", "All 45 Skins"],
];
const EYE_LABEL: Record<AvatarEyeStyle, string> = { classic: "Classic", capsule: "3/4 Capsule", wide: "Wide" };
const AGENT_TURN: Array<[string, ExpressionId]> = [
  ["thinking", "thinking"],
  ["tool", "tool-run"],
  ["approval", "approval"],
  ["streaming", "streaming"],
  ["done", "success"],
];

function specOf(av: ResolvedAvatar) {
  return {
    format: "avatar/2" as const,
    version: 2 as const,
    seed: av.seed,
    role: av.role,
    shape: av.shape,
    roundness: av.roundness,
    mode: av.mode,
    color: av.color,
    skin: av.skin,
    view: av.view,
    eyeStyle: av.eyeStyle,
    eyeTint: av.eyeTint,
    knockoutEyes: av.knockoutEyes,
    crest: av.crest,
    expression: av.expression,
  };
}

function thumb(av: ResolvedAvatar, size: number, appearance: AvatarAppearance = "dark"): string {
  return renderAvatarSvg(av, { size, appearance, decorative: true, lite: size < 40, groundShadow: false });
}

export function Playground({ initialSeed }: { initialSeed: string; counts?: Record<Role, number> }) {
  const [view, setView] = useState<StudioViewId>("stage");
  const [av, setAv] = useState<ResolvedAvatar>(() => resolveAvatar({ ...DEFAULT_HERO_SPEC, seed: initialSeed }));
  const [expr, setExpr] = useState<ExpressionId>("idle");
  const [exprNonce, setExprNonce] = useState(0);
  const [appearance, setAppearance] = useState<AvatarAppearance>("dark");
  const [stageBg, setStageBg] = useState<"dark" | "light" | "aurora">("dark");
  const [inspector, setInspector] = useState<"look" | "skins" | "agent">("look");
  const [skinFilter, setSkinFilter] = useState<SkinCategory | "all">("all");
  const [shapeEye, setShapeEye] = useState<AvatarEyeStyle>("capsule");
  const [shapeView, setShapeView] = useState<"2d" | "3d">("2d");
  const [shapeColor, setShapeColor] = useState<FlatColorId>("amber");
  const [skinShape, setSkinShape] = useState<AvatarShapeId>("squircle");
  const [seedDraft, setSeedDraft] = useState(initialSeed);
  const [crew, setCrew] = useState<ResolvedAvatar[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBg, setExportBg] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [agentStep, setAgentStep] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

  const commit = useCallback((next: ResolvedAvatar) => {
    setAv(next);
    setSeedDraft(next.seed);
    const hash = encodeBoopHash(next);
    history.replaceState(null, "", `#${hash}`);
  }, []);

  const patch = useCallback((key: string, value: string | number | boolean | null) => {
    commit(withAvatarTrait(av, key, value));
  }, [av, commit]);

  const play = useCallback((next: ExpressionId) => {
    setExpr(next);
    setExprNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const decoded = decodeBoopHash(location.hash);
    if (decoded.view) setView(decoded.view);
    if (decoded.avatar) {
      setAv(decoded.avatar);
      setSeedDraft(decoded.avatar.seed);
      setExpr(decoded.avatar.expression);
    }
    try {
      const raw = localStorage.getItem(STORE);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          setCrew(parsed.slice(0, CREW_MAX).map((item) => resolveAvatar(item as { seed: string })));
        }
      }
    } catch { /* ignore corrupt crew */ }
  }, []);

  useEffect(() => {
    try { localStorage.setItem(STORE, JSON.stringify(crew.map(specOf))); } catch { /* quota */ }
  }, [crew]);

  const glow = av.mode === "flat" ? av.colorHex : (SKIN_MAP[av.skin].haloColor ?? SKIN_MAP[av.skin].glowColor);
  const filteredSkins = useMemo(
    () => (skinFilter === "all" ? SKINS : SKINS.filter((s) => s.category === skinFilter)),
    [skinFilter],
  );
  const appTeam = useMemo(
    () => resolveTeamAvatars([
      { seed: `${av.seed}/bolt`, role: "planner" },
      { seed: `${av.seed}/nova`, role: "lead" },
      { seed: `${av.seed}/chip`, role: "worker" },
      { seed: `${av.seed}/lumen`, role: "worker" },
      { seed: `${av.seed}/hex`, role: "critic" },
      { seed: `${av.seed}/echo`, role: "other" },
    ]),
    [av.seed],
  );

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 1400);
    } catch { /* clipboard blocked */ }
  };

  const addCrew = () => {
    setCrew((cur) => (cur.length >= CREW_MAX || cur.some((c) => c.seed === av.seed && c.shape === av.shape && c.skin === av.skin && c.color === av.color)
      ? cur
      : [...cur, av]));
  };

  const simulateTurn = () => {
    const next = (agentStep + 1) % AGENT_TURN.length;
    setAgentStep(next);
    play(AGENT_TURN[next]![1]);
  };

  return (
    <div className="bs">
      <div className="bs__bar">
        <div className="bs__tabs" role="tablist" aria-label="Studio views">
          {VIEWS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? "is-on" : ""} onClick={() => setView(id)}>
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="bs__export" onClick={() => setExportOpen(true)}>Export SVG / PNG</button>
      </div>

      {view === "stage" && (
        <div className="bs__stage">
          <div className="bs__left">
            <div className="bs__canvas" data-bg={stageBg}>
              <div className="bs__glow" style={{ background: glow }} />
              <p className="bs__hint bs__hint--pet">Wiggle forehead to pet</p>
              <p className="bs__hint bs__hint--drag">Drag or press &amp; hold</p>
              {av.crest && <p className="bs__hint bs__hint--pip">Tug the crest pip</p>}
              <div className="bs__hero">
                <LiveBoopAvatar
                  avatar={av}
                  expression={expr}
                  expressionNonce={exprNonce}
                  appearance={stageBg === "light" ? "light" : "dark"}
                  sizePx={244}
                  interactive
                  animated
                  idleGaze
                  pointerFollow
                  groundShadow
                />
              </div>
              <div className="bs__chip">{expr}</div>
              <div className="bs__stagebar">
                <div className="bs__seg">
                  <button type="button" className={av.mode === "skin" ? "is-on" : ""} onClick={() => patch("mode", "skin")}>Skins</button>
                  <button type="button" className={av.mode === "flat" ? "is-on" : ""} onClick={() => patch("mode", "flat")}>Flat</button>
                </div>
                <div className="bs__seg">
                  <button type="button" className={av.view === "2d" ? "is-on" : ""} onClick={() => patch("view", "2d")}>2D</button>
                  <button type="button" className={av.view === "3d" ? "is-on" : ""} onClick={() => patch("view", "3d")}>3D</button>
                </div>
                <div className="bs__bgs">
                  {(["dark", "light", "aurora"] as const).map((bg) => (
                    <button key={bg} type="button" data-bg={bg} className={stageBg === bg ? "is-on" : ""} aria-label={`${bg} stage`} onClick={() => { setStageBg(bg); setAppearance(bg === "light" ? "light" : "dark"); }} />
                  ))}
                </div>
                <button type="button" className="bs__mini" onClick={() => commit(resolveAvatar({ format: "avatar/2", version: 2, seed: randomSeed(), role: av.role }))}>Random</button>
                <button type="button" className="bs__mini" onClick={() => { commit(resolveAvatar({ ...DEFAULT_HERO_SPEC, seed: initialSeed })); play("idle"); }}>Reset</button>
              </div>
            </div>

            <section className="bs__dock" aria-label="Expressions">
              <header>
                <strong>Expressions</strong>
                <span>36 states</span>
                <label className="bs__toggle"><input type="checkbox" defaultChecked /> Idle gaze</label>
              </header>
              {EXPRESSION_GROUPS.map((g) => (
                <div key={g.id} className="bs__exprrow">
                  <small>{g.label}</small>
                  <div>
                    {g.items.map((item) => (
                      <button key={item.id} type="button" className={expr === item.id ? "is-on" : ""} onClick={() => { play(item.id); patch("expression", item.id); }}>
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </section>
          </div>

          <aside className="bs__insp">
            <div className="bs__itabs">
              {(["look", "skins", "agent"] as const).map((id) => (
                <button key={id} type="button" className={inspector === id ? "is-on" : ""} onClick={() => setInspector(id)}>{id[0]!.toUpperCase() + id.slice(1)}</button>
              ))}
            </div>
            <div className="bs__ihead">
              <span className="bs__ithumb" dangerouslySetInnerHTML={{ __html: thumb(av, 44) }} />
              <div>
                <strong>{av.mode === "flat" ? FLAT_COLORS.find((c) => c.id === av.color)?.label ?? av.color : SKIN_MAP[av.skin].name}</strong>
                <small>{SHAPE_SPEC_MAP[av.shape].label} · {av.view.toUpperCase()} · {EYE_LABEL[av.eyeStyle]}</small>
              </div>
              <button type="button" className="bs__mini" onClick={() => commit(resolveAvatar({ format: "avatar/2", version: 2, seed: randomSeed(), role: av.role }))}>Shuffle</button>
            </div>

            {inspector === "look" && (
              <>
                <fieldset>
                  <legend>Flat palette <small>12 swatches</small></legend>
                  <div className="bs__swatches">
                    {FLAT_COLORS.map((c) => (
                      <button key={c.id} type="button" title={c.label} aria-label={c.label} className={av.mode === "flat" && av.color === c.id ? "is-on" : ""} style={{ background: c.hex }} onClick={() => { commit(withAvatarTrait(withAvatarTrait(av, "mode", "flat"), "color", c.id)); }} />
                    ))}
                  </div>
                </fieldset>
                <fieldset>
                  <legend>Eyes</legend>
                  <div className="bs__seg">
                    {AVATAR_EYE_STYLES.map((id) => (
                      <button key={id} type="button" className={av.eyeStyle === id ? "is-on" : ""} onClick={() => patch("eyeStyle", id)}>{EYE_LABEL[id]}</button>
                    ))}
                  </div>
                  <label className="bs__check"><input type="checkbox" checked={av.knockoutEyes} onChange={(e) => patch("knockoutEyes", e.target.checked)} /> See-through knockout eyes</label>
                </fieldset>
                <fieldset>
                  <legend>Head shape <small>16 silhouettes</small></legend>
                  <div className="bs__shapes">
                    {AVATAR_SHAPES.map((id) => {
                      const preview = resolveAvatar({ ...specOf(av), shape: id });
                      return (
                        <button key={id} type="button" className={av.shape === id ? "is-on" : ""} onClick={() => patch("shape", id)}>
                          <span dangerouslySetInnerHTML={{ __html: thumb(preview, 40) }} />
                          <small>{SHAPE_SPEC_MAP[id].label}</small>
                        </button>
                      );
                    })}
                  </div>
                  {av.shape === "squircle" && (
                    <label className="bs__range">Roundness
                      <input type="range" min={0} max={100} value={av.roundness} onChange={(e) => patch("roundness", Number(e.target.value))} />
                      <span>{av.roundness}</span>
                    </label>
                  )}
                  <label className="bs__check"><input type="checkbox" checked={av.crest} onChange={(e) => patch("crest", e.target.checked)} /> Capcomd crest pip</label>
                </fieldset>
              </>
            )}

            {inspector === "skins" && (
              <fieldset>
                <legend>Skins <small>45 curated</small></legend>
                <div className="bs__filters">
                  <button type="button" className={skinFilter === "all" ? "is-on" : ""} onClick={() => setSkinFilter("all")}>All</button>
                  {SKIN_CATEGORIES.map((c) => (
                    <button key={c.id} type="button" className={skinFilter === c.id ? "is-on" : ""} onClick={() => setSkinFilter(c.id)}>{c.label}</button>
                  ))}
                </div>
                <div className="bs__skins">
                  {filteredSkins.map((s) => {
                    const preview = resolveAvatar({ ...specOf(av), mode: "skin", skin: s.id, view: "3d" });
                    return (
                      <button key={s.id} type="button" className={av.mode === "skin" && av.skin === s.id ? "is-on" : ""} onClick={() => { commit(withAvatarTrait(withAvatarTrait(av, "mode", "skin"), "skin", s.id)); }}>
                        <span dangerouslySetInnerHTML={{ __html: thumb(preview, 56) }} />
                        <small>{s.name}</small>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            )}

            {inspector === "agent" && (
              <fieldset>
                <legend>Agent identity</legend>
                <label className="bs__field">Agent id or any text
                  <span>
                    <input value={seedDraft} onChange={(e) => setSeedDraft(e.target.value)} />
                    <button type="button" className="bs__mini" onClick={() => commit(resolveAvatar({ ...specOf(av), seed: seedDraft.trim() || av.seed }))}>Pull</button>
                  </span>
                </label>
                <label className="bs__field">Role
                  <select value={av.role} onChange={(e) => commit(resolveAvatar({ ...specOf(av), role: e.target.value as Role }))}>
                    {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
                <p className="bs__meta">{describeAvatar(av)}</p>
                <div className="bs__row">
                  <button type="button" className="bs__mini" onClick={addCrew}>Add to crew</button>
                  <button type="button" className="bs__mini" onClick={() => copyText("link", `${location.origin}/bots/#${encodeBoopHash(av)}`)}>{copied === "link" ? "Copied" : "Copy link"}</button>
                </div>
              </fieldset>
            )}

            {crew.length > 0 && (
              <section className="bs__crew" aria-label="Crew">
                <header>
                  <strong>Crew · {crew.length}</strong>
                  <button type="button" className="bs__mini" onClick={async () => download(await exportCrewPng(crew, appearance), "capcomd-crew.png")}>Crew PNG</button>
                </header>
                <ul>
                  {crew.map((c, i) => (
                    <li key={`${c.seed}-${i}`}>
                      <button type="button" onClick={() => commit(c)} dangerouslySetInnerHTML={{ __html: thumb(c, 40) }} aria-label={`Open ${c.name}`} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        </div>
      )}

      {view === "app" && (
        <div className="bs__app">
          <section className="bs__desk">
            <header>
              <span className="bs__dots" />
              <strong>capcomd Desktop · Run #412</strong>
              <button type="button" className="bs__mini" onClick={simulateTurn}>Simulate Agent Turn</button>
            </header>
            <div className="bs__deskgrid">
              <ul className="bs__tree">
                {appTeam.map((bot, i) => (
                  <li key={bot.seed}>
                    <span dangerouslySetInnerHTML={{ __html: thumb(bot, i === 0 ? 24 : 24) }} />
                    <div>
                      <strong>{bot.name}</strong>
                      <small>{bot.role} · {i === agentStep % appTeam.length ? AGENT_TURN[agentStep]![0] : "idle"}</small>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="bs__chat">
                {appTeam.slice(0, 4).map((bot, i) => (
                  <article key={bot.seed}>
                    <span dangerouslySetInnerHTML={{ __html: thumb(bot, 32) }} />
                    <div>
                      <strong>{bot.name}</strong>
                      <p>{i === 0 ? "Split the avatar engine into cubic-Bezier silhouettes, 45 SVG skins, and a 36-state eyelid animator." : `${bot.role} is ${expressionForAgentState(i === agentStep % 4 ? AGENT_TURN[agentStep]![0] : "idle")}.`}</p>
                    </div>
                  </article>
                ))}
              </div>
            </div>
            <div className="bs__sizes">
              {(["dark", "light"] as const).map((ap) => (
                <div key={ap} data-ap={ap}>
                  <small>{ap} · 14 / 24 / 32 / 48 / 64 px</small>
                  <div>
                    {[14, 24, 32, 48, 64].map((px) => (
                      <span key={px} dangerouslySetInnerHTML={{ __html: thumb(av, px, ap) }} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
          <aside className="bs__create">
            <header>
              <strong>Create new Bot</strong>
              <button type="button" aria-label="Open create modal" onClick={() => setCreateOpen(true)}>Open</button>
            </header>
            <div className="bs__createhero" dangerouslySetInnerHTML={{ __html: thumb(resolveAvatar({ ...specOf(av), mode: "flat", view: "2d", eyeStyle: "capsule", knockoutEyes: true }), 120) }} />
            <label>Name<input defaultValue={av.name} /></label>
            <div className="bs__creategrid">
              {AVATAR_SHAPES.slice(0, 14).map((id) => {
                const preview = resolveAvatar({ seed: av.seed, role: av.role, shape: id, mode: "flat", color: "amber", view: "2d", eyeStyle: "capsule", knockoutEyes: true, crest: false });
                return (
                  <button key={id} type="button" className={av.shape === id ? "is-on" : ""} onClick={() => patch("shape", id)} dangerouslySetInnerHTML={{ __html: thumb(preview, 44) }} aria-label={SHAPE_SPEC_MAP[id].label} />
                );
              })}
            </div>
            <div className="bs__swatches">
              {FLAT_COLORS.slice(0, 11).map((c) => (
                <button key={c.id} type="button" className={av.color === c.id ? "is-on" : ""} style={{ background: c.hex }} aria-label={c.label} onClick={() => commit(withAvatarTrait(withAvatarTrait(av, "mode", "flat"), "color", c.id))} />
              ))}
            </div>
            <div className="bs__row">
              <button type="button" className="bs__mini" onClick={() => patch("view", av.view === "2d" ? "3d" : "2d")}>Toggle 2D / 3D</button>
              <button type="button" className="bs__go" onClick={() => setView("stage")}>Open in Stage</button>
            </div>
          </aside>
        </div>
      )}

      {view === "shapes" && (
        <section className="bs__sheet">
          <header>
            <div>
              <h2>16 Hand-Tuned Vector Silhouettes</h2>
              <p>Smooth closed cubic-Bezier geometry, 1:1 Swift CoreGraphics portable. Zero outlines.</p>
            </div>
            <div className="bs__seg">
              {AVATAR_EYE_STYLES.map((id) => (
                <button key={id} type="button" className={shapeEye === id ? "is-on" : ""} onClick={() => setShapeEye(id)}>{EYE_LABEL[id]}</button>
              ))}
            </div>
            <div className="bs__seg">
              <button type="button" className={shapeView === "2d" ? "is-on" : ""} onClick={() => setShapeView("2d")}>Flat 2D</button>
              <button type="button" className={shapeView === "3d" ? "is-on" : ""} onClick={() => setShapeView("3d")}>3D Depth</button>
            </div>
          </header>
          <div className="bs__swatches">
            {FLAT_COLORS.map((c) => (
              <button key={c.id} type="button" className={shapeColor === c.id ? "is-on" : ""} style={{ background: c.hex }} aria-label={c.label} onClick={() => setShapeColor(c.id)} />
            ))}
          </div>
          <div className="bs__cards">
            {AVATAR_SHAPES.map((id) => {
              const preview = resolveAvatar({
                seed: av.seed, role: av.role, shape: id, mode: "flat", color: shapeColor,
                view: shapeView, eyeStyle: shapeEye, knockoutEyes: shapeEye === "capsule", crest: false, roundness: 52,
              });
              return (
                <button key={id} type="button" className="bs__card" onClick={() => { commit(preview); setView("stage"); }}>
                  <span className="bs__cardhero" dangerouslySetInnerHTML={{ __html: thumb(preview, 96) }} />
                  <strong>{SHAPE_SPEC_MAP[id].label}</strong>
                  <span className="bs__micros">
                    <span dangerouslySetInnerHTML={{ __html: thumb(preview, 14) }} />
                    <span dangerouslySetInnerHTML={{ __html: thumb(preview, 24) }} />
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {view === "skins" && (
        <section className="bs__sheet">
          <header>
            <div>
              <h2>45 Original Curated Pure-SVG Material Skins</h2>
              <p>Luminous Mineral, Glaze, Glass &amp; Jelly, Hardware, Craft, and Organic — zero feGaussianBlur.</p>
            </div>
            <div className="bs__filters">
              <button type="button" className={skinFilter === "all" ? "is-on" : ""} onClick={() => setSkinFilter("all")}>All</button>
              {SKIN_CATEGORIES.map((c) => (
                <button key={c.id} type="button" className={skinFilter === c.id ? "is-on" : ""} onClick={() => setSkinFilter(c.id)}>{c.label}</button>
              ))}
            </div>
            <label className="bs__field">Shape
              <select value={skinShape} onChange={(e) => setSkinShape(e.target.value as AvatarShapeId)}>
                {AVATAR_SHAPES.map((id) => <option key={id} value={id}>{SHAPE_SPEC_MAP[id].label}</option>)}
              </select>
            </label>
          </header>
          <div className="bs__cards bs__cards--skins">
            {filteredSkins.map((s) => {
              const preview = resolveAvatar({
                seed: av.seed, role: av.role, shape: skinShape, mode: "skin", skin: s.id as AvatarSkinId,
                view: "3d", eyeStyle: "classic", knockoutEyes: false, crest: true,
              });
              return (
                <button key={s.id} type="button" className="bs__card" onClick={() => { commit(preview); setView("stage"); }}>
                  <span className="bs__cardhero" dangerouslySetInnerHTML={{ __html: thumb(preview, 88) }} />
                  <strong>{s.name}</strong>
                  <small>{s.category}</small>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {exportOpen && (
        <div className="bs__modal" role="dialog" aria-modal="true" aria-label="Export avatar">
          <div className="bs__dialog">
            <header>
              <strong>Export</strong>
              <button type="button" onClick={() => setExportOpen(false)}>Close</button>
            </header>
            <div className="bs__expreview" dangerouslySetInnerHTML={{ __html: thumb(av, 128, appearance) }} />
            <div className="bs__sizestrip">
              {[16, 24, 32, 48, 64].map((px) => <span key={px} dangerouslySetInnerHTML={{ __html: thumb(av, px, appearance) }} />)}
            </div>
            <label className="bs__check"><input type="checkbox" checked={exportBg} onChange={(e) => setExportBg(e.target.checked)} /> Solid background</label>
            <div className="bs__row">
              <button type="button" className="bs__mini" onClick={() => copyText("svg", exportAvatarSvg(av, 512, exportBg ? (appearance === "dark" ? "#0b0b0e" : "#eef0f4") : null, appearance))}>{copied === "svg" ? "Copied" : "Copy SVG"}</button>
              <button type="button" className="bs__mini" onClick={() => download(new Blob([exportAvatarSvg(av, 512, exportBg ? (appearance === "dark" ? "#0b0b0e" : "#eef0f4") : null, appearance)], { type: "image/svg+xml" }), `${fileNameAvatar(av)}.svg`)}>Download SVG</button>
              <button type="button" className="bs__mini" onClick={async () => download(await exportAvatarPng(av, 512, exportBg ? (appearance === "dark" ? "#0b0b0e" : "#eef0f4") : null, appearance), `${fileNameAvatar(av)}.png`)}>Download PNG</button>
              <button type="button" className="bs__mini" onClick={() => copyText("yaml", toProfileYaml(av))}>{copied === "yaml" ? "Copied" : "Copy YAML"}</button>
            </div>
          </div>
        </div>
      )}

      {createOpen && (
        <div className="bs__modal" role="dialog" aria-modal="true" aria-label="Create new Bot">
          <div className="bs__dialog">
            <header>
              <strong>Create new Bot</strong>
              <button type="button" onClick={() => setCreateOpen(false)}>Close</button>
            </header>
            <p>{describeAvatar(av)}</p>
            <button type="button" className="bs__go" onClick={() => { setCreateOpen(false); setView("stage"); }}>Open in Stage</button>
          </div>
        </div>
      )}
    </div>
  );
}
