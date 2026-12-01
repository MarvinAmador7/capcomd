"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

interface Stage {
  id: string;
  name: string;
  title: string;
  description: string;
  command: string;
  rows: [string, string][];
}

const stages: Stage[] = [
  {
    id: "ask", name: "Ask", title: "Give your agent a goal.",
    description: "Your project sets the checks, reviewer, and target branch for the run.",
    command: "capcomd run new", rows: [["check", "unit"], ["reviewer", "Mica"], ["target", "main"]],
  },
  {
    id: "swarm", name: "Swarm", title: "Give each worker a branch.",
    description: "The planner splits the goal into tasks. Each worker gets its own sandbox and branch.",
    command: 'capcomd tui "$RUN"', rows: [["worker 01", "parser"], ["worker 02", "router"], ["worker 03", "cache"]],
  },
  {
    id: "verify", name: "Verify", title: "Test the merge candidate.",
    description: "Your checks run on the worker’s changes combined with the latest target, in a fresh VM with no credentials.",
    command: 'capcomd verify "$RUN" --ref "$A"', rows: [["worker 01", "unit passed"], ["worker 02", "unit running"], ["worker 03", "queued"]],
  },
  {
    id: "review", name: "Review", title: "Give the commit a second reader.",
    description: "A read-only reviewer checks the tested commit against the acceptance criteria.",
    command: 'capcomd inspect "$RUN" "$A"', rows: [["commit", "a7c21ef"], ["unit", "passed"], ["review", "approved"]],
  },
  {
    id: "merge", name: "Merge", title: "Land the exact tested commit.",
    description: "A protected branch waits for your approval. Only the commit that passed checks and review can land.",
    command: 'capcomd merge "$RUN" --ref "$A" --require "$V"', rows: [["commit", "a7c21ef → main"], ["checks", "passed"]],
  },
];

function Terminal({ stage }: { stage: Stage }) {
  const [decision, setDecision] = useState<"merged" | "denied" | null>(null);
  const merge = stage.id === "merge";
  return (
    <div className="transcript" role="group" aria-label={stage.name + " example terminal"}>
      <div className="transcript__bar">
        <span className="transcript__dots" aria-hidden="true"><i /><i /><i /></span>
        <span>my-app — zsh</span>
      </div>
      <div className="transcript__body">
        <code className="transcript__command"><span aria-hidden="true">$ </span>{stage.command}</code>
        <dl>
          {stage.rows.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd data-state={value.split(" ").at(-1)}>{value}</dd></div>
          ))}
          {merge && <div><dt>status</dt><dd aria-live="polite">{decision ?? "awaiting approval"}</dd></div>}
        </dl>
        {merge ? (
          <div className="transcript__actions" aria-label="Example merge decision">
            {decision ? <button onClick={() => setDecision(null)}>Reset example</button> : <>
              <button onClick={() => setDecision("denied")}>Deny</button>
              <button onClick={() => setDecision("merged")}>Approve merge</button>
            </>}
          </div>
        ) : <span className="transcript__cursor" aria-hidden="true">▍</span>}
      </div>
    </div>
  );
}

export function RunTabs() {
  const [active, setActive] = useState(1);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    const requested = new URLSearchParams(location.hash.slice(1)).get("open");
    const index = stages.findIndex(stage => stage.id === requested);
    if (index >= 0) setActive(index);
  }, []);

  function navigate(event: KeyboardEvent, index: number) {
    const positions: Record<string, number> = {
      ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: stages.length - 1,
    };
    const target = positions[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = (target + stages.length) % stages.length;
    setActive(next);
    tabs.current[next]?.focus();
  }

  return <>
    <div className="walk__tabs" role="tablist" aria-label="Run stages">
      {stages.map(({ id, name }, index) => (
        <button key={id} id={`t-${id}`} type="button" role="tab" aria-selected={active === index}
          aria-controls={`s-${id}`} tabIndex={active === index ? 0 : -1}
          ref={el => { tabs.current[index] = el; }} onClick={() => setActive(index)} onKeyDown={e => navigate(e, index)}>
          {name}
        </button>
      ))}
    </div>
    {stages.map((stage, index) => (
      <div key={stage.id} id={`s-${stage.id}`} className="walk__panel" role="tabpanel"
        aria-labelledby={`t-${stage.id}`} tabIndex={0}
        data-active={active === index}>
        <div className="walk__copy">
          <h3 id={`heading-${stage.id}`}>{stage.title}</h3>
          <p>{stage.description}</p>
          <Terminal stage={stage} />
        </div>
        <img className="walk__art" src={`/run/${stage.id}.webp`} width={829} height={590} alt="" loading="lazy" />
      </div>
    ))}
  </>;
}
