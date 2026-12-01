"use client";

// The install flow (README "Quickstart"): install the CLI, add capcomd to your agent, ask it to set things up.
import { Fragment, useEffect, useRef, useState } from "react";
import { AGENT_ICONS } from "@/lib/agent-icons";

const ASK = "Set up capcomd for this repository.";
// README "Quickstart", step 1 ("Add capcomd to your agent"), per agent.
const AGENTS = [
  { id: "claude", name: "Claude Code", prompt: "›", copy: "/plugin install capcomd --marketplace MarvinAmador7/capcomd", where: <>Type it in Claude Code. It adds capcomd&apos;s MCP tools and its orchestration and setup skills.</> },
  { id: "codex", name: "Codex", prompt: "$", copy: "codex plugin marketplace add MarvinAmador7/capcomd", where: <>Run it in a terminal, then install capcomd from <code>/plugins</code> in Codex.</> },
  { id: "hermes", name: "Hermes", prompt: "$", copy: "capcomd setup agent", where: <>Run it in your repository, after installing the CLI. It adds capcomd&apos;s MCP server and skills to Hermes.</> },
] as const;

async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  try {
    const t = document.createElement("textarea");
    t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
    document.body.append(t); t.select();
    const ok = document.execCommand("copy");
    t.remove();
    return ok;
  } catch { return false; }
}

type AgentId = (typeof AGENTS)[number]["id"];
const PICK = "capcomd:pick-agent";

/** An agent's name with its mark, as a button: picks that agent's tab in the install steps and brings it into view. */
export function AgentPick({ id }: { id: AgentId }) {
  const a = AGENTS.find((x) => x.id === id)!;
  return (
    <button type="button" className="pick" aria-label={`${a.name}: go to its install command`}
      onClick={() => {
        dispatchEvent(new CustomEvent(PICK, { detail: id }));
        const tab = document.querySelector<HTMLElement>(`.hero__install [data-agent="${id}"]`);
        tab?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
        tab?.focus({ preventScroll: true });
      }}>
      <svg viewBox="0 0 24 24" fillRule="evenodd" aria-hidden="true" dangerouslySetInnerHTML={{ __html: AGENT_ICONS[id] }} />
      {a.name}
    </button>
  );
}

/** The hero's compact install row: one button per agent copies that agent's command and says what to do next. Until
 *  the page script runs it keeps its space but stays invisible (no layout shift). */
export function AgentInstall() {
  const [ready, setReady] = useState(false);
  const [done, setDone] = useState<{ id: AgentId; ok: boolean } | null>(null);
  const timer = useRef(0);
  useEffect(() => { setReady(true); return () => clearTimeout(timer.current); }, []);
  const a = done && AGENTS.find((x) => x.id === done.id);
  return (
    <div className={`agents${ready ? "" : " is-waiting"}`} aria-hidden={ready ? undefined : true}>
      <div className="agents__row">
        <span className="agents__lbl">Or copy it for</span>
        {AGENTS.map((x) => (
          <button key={x.id} type="button" data-agent={x.id} className={`agents__btn${done?.id === x.id && done.ok ? " is-done" : ""}`} aria-label={`Copy the ${x.name} command`}
            onClick={async () => { const ok = await copy(x.copy); setDone({ id: x.id, ok }); clearTimeout(timer.current); timer.current = window.setTimeout(() => setDone(null), 9000); }}>
            <svg viewBox="0 0 24 24" fillRule="evenodd" aria-hidden="true" dangerouslySetInnerHTML={{ __html: AGENT_ICONS[x.id] }} />
            <span>{x.name}</span>
          </button>
        ))}
      </div>
      <p className="agents__status" role="status">
        {a ? <><b>{done!.ok ? `Copied for ${a.name}` : `Couldn't copy; for ${a.name}, use`}</b><code>{a.copy}</code>{done!.ok ? <span>{a.where} Then ask: &ldquo;{ASK}&rdquo;</span> : null}</> : null}
      </p>
    </div>
  );
}

/** The radios and their commands work before hydration. Hero picks select the same harness here. */
export function InstallFlow() {
  useEffect(() => {
    const select = (event: Event) => {
      const input = document.getElementById(`setup-${(event as CustomEvent<AgentId>).detail}`);
      if (input instanceof HTMLInputElement) input.checked = true;
    };
    addEventListener(PICK, select);
    return () => removeEventListener(PICK, select);
  }, []);

  return (
    <ol className="flow" role="list">
      <li>
        <h3>Install the CLI</h3>
        <p className="flow__where">In your terminal</p>
        <InstallCommand cmd="brew install MarvinAmador7/tap/capcomd" iconOnly />
      </li>
      <li>
        <h3>Connect your agent</h3>
        <fieldset className="flow__tabs">
          <legend className="sr-only">Your agent</legend>
          {AGENTS.map(a => (
            <Fragment key={a.id}>
              <input id={`setup-${a.id}`} type="radio" name="setup-harness" className="sr-only"
                aria-controls={`setup-instructions-${a.id}`} defaultChecked={a.id === "claude"} />
              <label className="flow__tab" htmlFor={`setup-${a.id}`}>
                <svg viewBox="0 0 24 24" fillRule="evenodd" aria-hidden="true" dangerouslySetInnerHTML={{ __html: AGENT_ICONS[a.id] }} />
                {a.name}
              </label>
              <div className="flow__instructions" id={`setup-instructions-${a.id}`}>
                <p className="flow__where">{a.where}</p>
                <InstallCommand cmd={a.copy} prompt={a.prompt === "$" ? "$" : ""} label={`the ${a.name} command`} iconOnly />
              </div>
            </Fragment>
          ))}
        </fieldset>
      </li>
      <li>
        <h3>Ask from your repository</h3>
        <InstallCommand cmd={ASK} prompt="" label="the setup request" iconOnly />
      </li>
    </ol>
  );
}

/** The install command on the page, with a Copy button (the text stays selectable without the script). */
export function InstallCommand({ cmd, prompt = "$", label = "the install command", iconOnly = false }: { cmd: string; prompt?: string; label?: string; iconOnly?: boolean }) {
  const [done, setDone] = useState<boolean | null>(null);
  const [ready, setReady] = useState(false);
  const timer = useRef(0);
  useEffect(() => { setReady(true); return () => clearTimeout(timer.current); }, []);
  return (
    <div className="cmd">
      <code className="cmd__text">{prompt && <span aria-hidden="true">{prompt} </span>}{cmd}</code>
      {ready ? (
        <button type="button" className="cmd__copy" aria-label={done ? `Copied ${label}` : `Copy ${label}`}
          onClick={async () => { const ok = await copy(cmd); setDone(ok); clearTimeout(timer.current); timer.current = window.setTimeout(() => setDone(null), 2400); }}>
          {done === null && iconOnly ? (
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <rect x="4" y="6" width="12" height="15" rx="2" /><path d="M8 6V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-2" />
            </svg>
          ) : done === null ? "Copy" : done ? "Copied" : "Select it"}
        </button>
      ) : null}
    </div>
  );
}
