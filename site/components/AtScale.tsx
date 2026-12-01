import "./at-scale.css";

const EXAMPLES = [
  {
    title: "Parallel agents collide.",
    answer: "A worker can lead its own crew. Each agent gets its own sandbox and branch.",
    image: "delegation",
  },
  {
    title: "Agents claim success.",
    answer: "Your checks and a read-only reviewer decide what merges.",
    image: "review",
  },
  {
    title: "Crashes end long runs.",
    answer: "The run resumes from its last recorded step.",
    image: "recovery",
  },
];

const MORE = [
  ["Flat teams stall", "A planner owns the goal and hands out tasks; each worker owns one, with limits that only narrow down the tree."],
  ["Planners don't hear back", "A parent awaits its children and wakes on their events, not on a poll."],
  ["Agents run too long", "Budgets in dollars, turns and time, carved from the parent's; idle agents are flagged, their work checkpointed."],
  ["Half-built environments", "Each agent starts from a snapshot with the agent CLIs and your repo's dependencies baked in."],
  ["Nobody sees what happened", "A live agent tree, timelines and costs per agent and subtree."],
  ["Machines are left behind", "Every sandbox is destroyed when its work is done, or reaped once idle."],
];

export function AtScale() {
  return (
    <section className="scale" id="scale" aria-labelledby="scale-title">
      <h2 id="scale-title">What breaks at scale.<br />What holds it.</h2>
      <ul className="scale__examples">
        {EXAMPLES.map(({ title, answer, image }) => (
          <li key={image}>
            <img src={`/scale/${image}.webp`} alt="" width={500} height={378} loading="lazy" />
            <div>
              <h3>{title}</h3>
              <p>{answer}</p>
            </div>
          </li>
        ))}
      </ul>
      <details className="scale__more">
        <summary>Six more ways capcomd keeps a run on track</summary>
        <dl>
          {MORE.map(([problem, answer]) => (
            <div key={problem}><dt>{problem}</dt><dd>{answer}</dd></div>
          ))}
        </dl>
      </details>
    </section>
  );
}
