import { Fragment, type ReactNode } from "react";

interface Pattern {
  id: string;
  name: string;
  fit: string;
  example: string;
  recipe: ReactNode[];
}

// The seven recipes in plugins/capcomd/skills/capcomd-orchestration/SKILL.md.
const patterns: Pattern[] = [
  {
    id: "loop", name: "Single loop", fit: "One focused change",
    example: "Give one worker the empty-file bug. Send back any failing checks so the same worker can fix them.",
    recipe: [
      <>Use <code>spawn</code> for the fix and <code>await</code> its branch.</>,
      <>Run <code>verify</code>. If a check fails, <code>send</code> the failure to the worker and verify its revision.</>,
      <>Use <code>merge</code> with the passing verification.</>,
    ],
  },
  {
    id: "fan", name: "Fan-out, fan-in", fit: "Independent changes",
    example: "Fix the parser, router, and cache in parallel. Verify each branch, merge them one at a time, then check the target.",
    recipe: [
      <>Create one <code>task add</code> entry per independent module and <code>spawn</code> a worker for each.</>,
      <>Use <code>wait-any</code> to pick up finished branches and <code>verify</code> each one.</>,
      <>Run <code>merge</code> for one passing branch at a time. Finish with <code>verify</code> on the target.</>,
    ],
  },
  {
    id: "queue", name: "Supervisor and workers", fit: "A growing queue",
    example: "A supervisor adds file migrations to a shared board. Each free worker claims the next file. If a worker stops, its lease expires and another can take over.",
    recipe: [
      <>The supervisor adds work with <code>task add</code>. Workers use <code>task claim</code> to lease an item.</>,
      <>Each worker calls <code>task renew</code> while it works and <code>task done</code> with its lease epoch when it finishes.</>,
      <>Use <code>kv cas</code> when multiple workers update the same shared decision.</>,
    ],
  },
  {
    id: "critic", name: "Critic loop", fit: "Work that needs judgment",
    example: "Tinker writes a parser error message. Mica checks whether it tells the reader how to fix the input, then sends back a specific revision.",
    recipe: [
      <>Set the reviewer with <code>run new --reviewer</code>. Give the coder the task and the reviewer clear acceptance criteria.</>,
      <>Use <code>verify</code> and <code>send</code> the reviewer’s reasons back to the coder when a revision is needed.</>,
      <>Set a round limit. Use <code>merge</code> once the revision passes.</>,
    ],
  },
  {
    id: "best", name: "Best of n", fit: "Competing solutions",
    example: "Ask three workers to speed up the same parser. A judge compares the passing implementations against the benchmark. Only the winner lands.",
    recipe: [
      <>Use <code>spawn</code> for each attempt and divide the budget among them.</>,
      <>Use <code>await</code> and <code>verify</code> on each branch. Give a judge agent the passing refs and the selection criteria.</>,
      <>Run <code>merge</code> on the winner and <code>cancel</code> the remaining attempts.</>,
    ],
  },
  {
    id: "tree", name: "Hierarchical planner", fit: "Teams within teams",
    example: "A planner splits a release between the API and CLI leads. Each lead assigns its own workers and brings their verified changes back together.",
    recipe: [
      <>Start a planner with <code>capcomd run "&lt;goal&gt;"</code>.</>,
      <>Allow lead profiles to <code>spawn</code> helpers within their configured depth and worker limits.</>,
      <>Each lead uses <code>verify</code> and <code>merge</code> for its children. The planner integrates the leads’ work.</>,
    ],
  },
  {
    id: "iface", name: "Interface first", fit: "A shared contract",
    example: "Land the parser’s result type first. The parser and CLI workers can then build against the same type in parallel.",
    recipe: [
      <>Use <code>verify</code> and <code>merge</code> to land the shared contract.</>,
      <>Use <code>spawn</code> for the provider and its consumers, each starting from the updated target.</>,
      <>Verify and merge the provider first. Run the consumers’ integration checks against that target before merging them.</>,
    ],
  },
];

function IndexEntry({ pattern }: { pattern: Pattern }) {
  return <><span>{pattern.name}</span><small>{pattern.fit}</small></>;
}

function PatternBody({ pattern }: { pattern: Pattern }) {
  return (
    <>
      <p>{pattern.example}</p>
      <img src={`/patterns/${pattern.id}.webp`} width={1120} height={550} loading="lazy" alt="" />
      <details className="patterns__recipe">
        <summary>View the recipe</summary>
        <ol>{pattern.recipe.map((step, index) => <li key={index}>{step}</li>)}</ol>
      </details>
    </>
  );
}

export function PatternPicker() {
  return (
    <>
      <fieldset className="patterns__picker">
        <legend className="sr-only">Orchestration patterns</legend>
        {patterns.map(pattern => (
          <Fragment key={pattern.id}>
            <input id={`pick-${pattern.id}`} className="sr-only" type="radio" name="pattern"
              aria-controls={`pattern-${pattern.id}`} defaultChecked={pattern.id === "fan"} />
            <label className="patterns__entry" htmlFor={`pick-${pattern.id}`}><IndexEntry pattern={pattern} /></label>
            <article id={`pattern-${pattern.id}`} className="patterns__panel" aria-labelledby={`title-${pattern.id}`}>
              <h3 id={`title-${pattern.id}`}>{pattern.name}</h3>
              <PatternBody pattern={pattern} />
            </article>
          </Fragment>
        ))}
      </fieldset>
      <div className="patterns__accordion">
        {patterns.map(pattern => (
          <details className="patterns__item" name="mobile-pattern" key={pattern.id} open={pattern.id === "fan"}>
            <summary className="patterns__entry"><IndexEntry pattern={pattern} /></summary>
            <div className="patterns__body"><PatternBody pattern={pattern} /></div>
          </details>
        ))}
      </div>
    </>
  );
}
