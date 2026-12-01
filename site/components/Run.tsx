import { GoalComposer } from "./crew";
import { RunTabs } from "./RunTabs";
import "./run.css";

export function Run() {
  return (
    <section className="walk" id="run" aria-labelledby="run-title">
      <h2 id="run-title">Follow a run.</h2>
      <div className="walk__goal">
        <label htmlFor="goal" aria-label="Edit the example goal">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="m4 16-1 5 5-1L21 7l-4-4L4 16Zm10-10 4 4M4 16l4 4" />
          </svg>
        </label>
        <GoalComposer />
      </div>
      <RunTabs />
    </section>
  );
}
