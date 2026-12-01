import { Fragment } from "react";

const VIEWS = [
  { id: "workspace", label: "Crew", title: "Follow any agent.", description: "Open a project in the sidebar. Pick an agent to read its thread, inspect a diff, or send it a message.", alt: "The project tree beside a worker’s thread, with a code change and a handoff from Spark." },
  { id: "split", label: "Split panes", title: "Keep two threads in view.", description: "Leave the planner open while you read a lead’s changes alongside it. Each pane keeps its own conversation.", alt: "The planner and lead open in separate panes beside the project tree, each showing its own code changes and tool calls." },
  { id: "decision", label: "Needs you", title: "Go straight to the question.", description: "Needs you gathers open decisions across projects. Press ⌘J to jump to the next agent waiting for an answer. You can also approve or deny from the menu bar.", alt: "Three pending decisions from different projects in the Needs you reel, with Deny and Approve controls." },
  { id: "search", label: "Search", title: "Find your way back.", description: "Press ⌘K and type a few letters to find a project or agent. Open the match to pick up its thread.", alt: "The native search panel over the workspace, listing matches grouped by project and agent." },
];

export function WorkspaceTour() {
  return (
    <section className="desk-tour" id="today" aria-labelledby="tour-title">
      <div className="desk-section-head" id="start">
        <h2 id="tour-title">Inside the workspace.</h2>
        <p>Pick a repository, give the crew a goal, and choose where it runs. Here’s the Mac app with an example project open.</p>
      </div>
      <fieldset className="desk-views">
        <legend className="sr-only">Choose a workspace view</legend>
        {VIEWS.map(({ id, label, title, description, alt }, index) => (
          <Fragment key={id}>
            <input className="sr-only" type="radio" name="desk-view" id={`choose-${id}`} aria-controls={`view-${id}`} defaultChecked={index === 0} />
            <label htmlFor={`choose-${id}`}>{label}</label>
            <figure className="desk-view" id={`view-${id}`}>
              <div className="desk-screen">
                <picture><source media="(max-width: 700px)" srcSet={`/desktop/${id}-detail.webp`} />
                <img src={`/desktop/${id}.webp`} width={1440} height={888} loading="lazy" decoding="async" alt={alt} /></picture>
              </div>
              <figcaption>
                <div><h3>{title}</h3><p>{description}</p></div>
                <a className="desk-link" href={`/desktop/${id}.webp`}>Full capture <span aria-hidden="true">↗</span></a>
              </figcaption>
            </figure>
          </Fragment>
        ))}
      </fieldset>
    </section>
  );
}
