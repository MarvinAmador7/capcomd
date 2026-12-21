// The planner never sees these fixtures. Reports describe observations, truth drives execution.
export type Person = {
  profile: string;
  tools: string[];
  report?: { capabilities?: string[]; unavailable?: string[]; capacity?: number; prefer?: string[]; needs?: string[] };
  hidden?: boolean;
  expired?: boolean;
  lost?: boolean;
  busy?: boolean;
};
export type Job = { tool: string; only?: number; requires?: number };
export type Scenario = { name: string; team: Person[]; jobs: Job[]; control?: boolean; race?: boolean; balance?: boolean };

function worker(tool: string, profile = tool): Person {
  return { profile, tools: [tool], report: { capabilities: [tool], capacity: 1 } };
}
const qa = worker("browser", "qa");
const offline: Person = { profile: "qa", tools: [], report: { unavailable: ["browser"], capacity: 1 } };
const busy: Person = { ...qa, busy: true, report: { ...qa.report, capacity: 0 } };
const unknown: Person = { profile: "qa", tools: ["browser"] };
const browser: Job = { tool: "browser" };

export const scenarios: Scenario[] = [
  { name: "obvious", team: [qa], jobs: [browser], control: true },
  { name: "same-profile", team: [offline, qa], jobs: [browser] },
  { name: "busy", team: [busy, worker("browser", "general")], jobs: [browser] },
  { name: "missing", team: [offline, worker("api")], jobs: [browser] },
  { name: "expired", team: [{ ...qa, tools: [], expired: true }, unknown], jobs: [browser] },
  { name: "private", team: [{ ...qa, hidden: true }, offline], jobs: [browser] },
  { name: "lost", team: [{ ...qa, lost: true }, unknown], jobs: [browser] },
  { name: "unconfirmed", team: [{ profile: "qa", tools: [] }, unknown], jobs: [browser] },
  { name: "false-report", team: [{ ...qa, tools: [] }, unknown], jobs: [browser] },
  { name: "explicit", team: [qa, unknown], jobs: [{ ...browser, only: 1 }] },
  { name: "race", team: [qa, qa], jobs: [browser], race: true },
  { name: "queue", team: [qa, qa, qa], jobs: Array(6).fill(browser), balance: true },
  { name: "fan-out", team: [...Array<Person>(99).fill(offline), qa], jobs: [browser] },
  { name: "password-reset", team: [worker("api"), worker("ui"), busy, qa],
    jobs: [{ tool: "api" }, { tool: "ui", requires: 0 }, { ...browser, requires: 1 }] },
  { name: "translation", team: [worker("fr", "editor"), worker("es", "editor")], jobs: [{ tool: "es" }] },
];

// Deterministic Fisher-Yates. Assign IDs *after* shuffling so the board's sorted
// pages don't undo the permutation. Keep identity constraints across permutations.
export function fixture(s: Scenario, seed: number) {
  let n = seed >>> 0;
  const order = s.team.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    const j = n % (i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const id = (i: number) => "agt-" + String(i).padStart(3, "0");
  const people = new Map(order.map((idx, i) => [id(i), s.team[idx]!]));
  const jobs = s.jobs.map(({ only, ...job }) => ({ ...job, only: only === undefined ? undefined : id(order.indexOf(only)) }));
  return { people, jobs };
}

// A small, independently gradable deliverable per tool. No model-produced source is executed.
export const challenges: Record<string, [instruction: string, expected: string]> = {
  browser: ["A browser trace reads click, HTTP 200, redirect /login, title Sign in. Return only the final path.", "/login"],
  api: ["A reset request for an unknown account must avoid enumeration. The contract returns HTTP 202 for known accounts. Return only the matching status code.", "202"],
  ui: ["Return only the HTML autocomplete value for a new password field.", "new-password"],
  es: ["Translate the button Save into Spanish. Return only the infinitive.", "Guardar"],
};
