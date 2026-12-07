/**
 * The Live view against a run with a ~19 KB multi-paragraph goal (test/long-goal-data.ts).
 *   bun scripts/long-goal.tsx            print frames at 120x40 and 80x24, and the goal panel (g)
 *   bun scripts/long-goal.tsx --open     open it in this terminal, keys and all (q quits)
 */
import { render as inkRender } from "ink";
import { render } from "ink-testing-library";
import { App } from "../src/app";
import { longGoalRun } from "../test/long-goal-data";

const data = longGoalRun();
const live = () => () => {}; // reads as a live run, nothing streams

if (Bun.argv.includes("--open")) {
  await inkRender(<App data={data} initialTab="live" subscribe={live} />).waitUntilExit();
  process.exit(0);
}

console.log(`goal: ${Buffer.byteLength(data.goal!)} bytes, ${data.goal!.split("\n").length} lines`);
for (const [w, h, goal] of [[120, 40, false], [80, 24, false], [80, 24, true], [120, 40, true]] as const) {
  const r = render(<App data={data} initialTab="live" width={w} height={h} subscribe={live} liveGoalOpen={goal} />);
  await new Promise((res) => setTimeout(res, 30));
  const f = r.lastFrame() ?? "";
  console.log(`\n── ${w}x${h}${goal ? " · goal panel (g)" : ""} · ${f.split("\n").length} lines ${"─".repeat(40)}`);
  console.log(f);
  r.unmount();
}
process.exit(0);
