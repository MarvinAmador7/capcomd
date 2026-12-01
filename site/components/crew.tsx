"use client";

// The page's one crew, drawn from one run id, and the goal typed into the Ask stage. The static HTML is rendered
// with DEFAULT_SEED and the README's first goal; after hydration each visit draws a fresh crew (or #run=… to share
// one), and "Draw another" redraws every bot on the page at once.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { Size } from "@/lib/vendor/bot-avatar.js";
import { DEFAULT_SEED, crewSvg, crewTeam, randomRunId, type BotOpts } from "@/lib/crew";

const DEFAULT_GOAL = "Fix the failing tests in src/";
export const README_GOALS = [DEFAULT_GOAL, "Add rate limiting to the API", "Fix the off-by-one in src/pager.ts"] as const;

interface Crew {
  seed: string;
  team: ReturnType<typeof crewTeam>;
  redraw: () => void;
  goal: string;
  setGoal: (g: string) => void;
  hydrated: boolean;
}
const CrewContext = createContext<Crew | null>(null);
const useCrew = () => {
  const c = useContext(CrewContext);
  if (!c) throw new Error("useCrew outside CrewProvider");
  return c;
};

export function CrewProvider({ children }: { children: ReactNode }) {
  const [seed, setSeed] = useState(DEFAULT_SEED);
  const [goal, setGoal] = useState<string>(DEFAULT_GOAL);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(location.hash.slice(1));
    setSeed(params.get("run") || randomRunId());
    const g = params.get("goal");
    if (g) setGoal(g);
    setHydrated(true);
  }, []);
  const redraw = useCallback(() => setSeed(randomRunId()), []);
  const team = useMemo(() => crewTeam(seed), [seed]);
  const value = useMemo(() => ({ seed, team, redraw, goal, setGoal, hydrated }), [seed, team, redraw, goal, hydrated]);
  return <CrewContext.Provider value={value}>{children}</CrewContext.Provider>;
}

/** One crew member's bot. Decorative: the text beside it names the role. */
export function Bot({ i, size = "full", className, style, pose, mood, join }: { i: number; size?: Size; className?: string; style?: CSSProperties; join?: boolean } & BotOpts) {
  const { seed, team } = useCrew();
  const svg = useMemo(() => crewSvg(seed, team, i, size, { pose, mood }), [seed, team, i, size, pose, mood]);
  return <span className={className} style={style} data-join={join || undefined} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** The editable goal stays visible across all five walkthrough tabs. */
export function GoalComposer() {
  const { goal, setGoal } = useCrew();
  return <>
    <input id="goal" list="example-goals" spellCheck={false} autoComplete="off" maxLength={80}
      aria-label="Goal for the example run" value={goal} onChange={event => setGoal(event.target.value)} />
    <datalist id="example-goals">
      {README_GOALS.map(example => <option key={example} value={example} />)}
    </datalist>
  </>;
}
