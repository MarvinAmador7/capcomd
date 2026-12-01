import { PatternPicker } from "./PatternPicker";
import "./patterns.css";

export function Patterns() {
  return (
    <section className="patterns" id="patterns" aria-labelledby="pt-title">
      <header className="patterns__header">
        <h2 id="pt-title">Seven patterns.</h2>
        <p>Start with the shape of the work. The orchestration skill helps your agent choose a pattern.</p>
      </header>
      <PatternPicker />
      <p className="patterns__report">For research or triage, <code>spawn --report</code> gives an agent a read-only checkout. Its final message is the result.</p>
    </section>
  );
}
