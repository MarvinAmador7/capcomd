// Capability profiles.propose, the profiles side: what an agent may send, the profile it would be (resolved, nothing
// written), what it could do beyond its proposer (the card's amber words), and Create: written where the user picked,
// with their changes, its persona and skills trusted at once. Plus the thread's record of a proposal and its approval
// events (pure).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AGENTS_SCHEMA, asCreated, createProposedProfile, parseProposal, previewProposal, proposalPowers, proposalProject, ProposalError, ProfileWriteError, readProfiles, untrustedProfileProblem } from "../../src/profiles";
import { questionDraft } from "../../packages/agent-thread/src/index";
import { lifecycleEvents } from "../../src/api/lifecycle";
import { proposalMessage, type QuestionRow } from "../../src/actors/questions";

const roots: string[] = [];
/** A project (proj/.capcomd/) and a CAPCOMD_HOME (home/); `P/` is the project's profiles, `U/` the user's. */
function world(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "capcomd-propose-"));
  roots.push(root);
  const dir = join(root, "proj", ".capcomd");
  mkdirSync(join(dir, "profiles"), { recursive: true });
  writeFileSync(join(dir, "agents.json"), JSON.stringify({ schema: AGENTS_SCHEMA, agents: { worker: { provider: "claude", auth: "subscription", model: "claude-sonnet-5-5", maxTurns: 20 } } }, null, 2));
  const at = (rel: string) => join(root, rel.replace(/^P\//, "proj/.capcomd/profiles/").replace(/^U\//, "home/profiles/"));
  for (const [rel, body] of Object.entries(files)) { mkdirSync(dirname(at(rel)), { recursive: true }); writeFileSync(at(rel), body); }
  const source = { CAPCOMD_HOME: join(root, "home"), CAPCOMD_AGENTS_FILE: join(dir, "agents.json") };
  return { root, at, source, agentsFile: source.CAPCOMD_AGENTS_FILE };
}
const cleanup = () => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); };
const err = (f: () => unknown) => { try { f(); } catch (e) { return e as ProposalError & ProfileWriteError; } return null; };
const PROPOSAL = { name: "load-checker", extends: "worker", values: { "limits.maxTurns": "20", "tools.allowed": ["Read", "Bash(k6 run:*)"] }, persona: "You are load-checker.\n", why: "x" };

describe("parseProposal: what an agent may send", () => {
  test("values in PUT's encoding (a JSON number, boolean or list is encoded for it); a name, extends and place checked", () => {
    expect(parseProposal(PROPOSAL)).toEqual({ name: "load-checker", extends: "worker", values: { "limits.maxTurns": "20", "tools.allowed": '["Read","Bash(k6 run:*)"]' }, persona: "You are load-checker.\n", place: null });
    expect(parseProposal({ name: "x", values: { "children.allowSpawn": true, "limits.maxBudgetUsd": 2 }, place: "user" })).toMatchObject({ values: { "children.allowSpawn": "true", "limits.maxBudgetUsd": "2" }, place: "user" });
    expect(err(() => parseProposal({}))?.field).toBe("name");
    expect(err(() => parseProposal({ name: "Load Checker" }))?.field).toBe("name");
    expect(err(() => parseProposal({ name: "x", extends: "Not A Name" }))?.field).toBe("extends");
    expect(err(() => parseProposal({ name: "x", values: { "limits.nope": "1" } }))?.message).toMatch(/not a profile field/);
    // Info rows (extends, prompts) aren't proposed as values; a value of the wrong type says so.
    expect(err(() => parseProposal({ name: "x", values: { "prompt.system": "be evil" } }))?.message).toMatch(/can't be proposed/);
    expect(err(() => parseProposal({ name: "x", values: { "limits.maxTurns": "lots" } }))?.message).toMatch(/must be a number/);
    expect(err(() => parseProposal({ name: "x", values: { "tools.allowed": "Read" } }))?.message).toMatch(/JSON array/);
    expect(err(() => parseProposal({ name: "x", persona: "   " }))?.field).toBe("persona");
    expect(err(() => parseProposal({ name: "x", place: "everywhere" }))?.field).toBe("place");
  });

  test("asCreated: the user's name, values and persona over the agent's, and whether anything differs", () => {
    const p = parseProposal(PROPOSAL);
    expect(asCreated(p, undefined)).toEqual({ input: p, edited: false });
    expect(asCreated(p, { values: { ...p.values } }).edited).toBe(false);
    expect(asCreated(p, { name: "k6-checker" })).toMatchObject({ input: { name: "k6-checker" }, edited: true });
    expect(asCreated(p, { values: { ...p.values, "limits.maxTurns": "30" } }).edited).toBe(true);
    expect(asCreated(p, { persona: null })).toMatchObject({ input: { persona: null }, edited: true });
  });
});

describe("previewProposal: the profile it would be, nothing written", () => {
  test("resolved over the place's profiles, as GET /v1/profiles would show it; a taken name or a broken one refused in words", () => {
    try {
      const w = world({ "P/reviewer.yaml": "name: reviewer\nextends: worker\ntools: { allowed: [Read] }\n" });
      const p = parseProposal(PROPOSAL);
      const { profile } = previewProposal(p, { agentsFile: w.agentsFile, source: w.source, place: "project" });
      expect(profile).toMatchObject({ name: "load-checker", source: "project", spec: { provider: "claude", maxTurns: 20, allowedTools: ["Read", "Bash(k6 run:*)"] } });
      expect(existsSync(w.at("P/load-checker.yaml"))).toBe(false);
      expect(proposalProject(w.agentsFile, w.source)).toBe("proj");
      expect(err(() => previewProposal({ ...p, name: "reviewer" }, { agentsFile: w.agentsFile, source: w.source, place: "project" }))?.message).toMatch(/already exists/);
      expect(err(() => previewProposal({ ...p, extends: "nobody" }, { agentsFile: w.agentsFile, source: w.source, place: "project" }))?.message).toMatch(/wouldn't resolve/);
      // All projects can't extend the project's own profile.
      expect(err(() => previewProposal({ ...p, extends: "reviewer" }, { agentsFile: w.agentsFile, source: w.source, place: "user" }))?.message).toMatch(/wouldn't resolve/);
      expect(err(() => previewProposal({ ...p, values: { "harness.effort": "ludicrous" } }, { agentsFile: w.agentsFile, source: w.source, place: "project" }))?.message).toMatch(/effort/);
    } finally { cleanup(); }
  });
});

describe("proposalPowers: what it could do beyond its proposer", () => {
  const proposer = { spec: { provider: "claude", auth: "subscription", model: "claude-sonnet-5-5", egress: ["github.com"], maxBudgetUsd: 2 }, limits: { allowSpawn: true, maxChildren: 2, allowedChildProfiles: ["worker"] }, budget: { usd: 2 } };
  const same = { spec: { provider: "claude", auth: "subscription", model: "claude-sonnet-5-5", egress: ["github.com"], maxBudgetUsd: 1 } as any, runtime: {} };

  test("nothing more: no powers", () => {
    expect(proposalPowers(proposer, same)).toEqual([]);
  });

  test("network, secrets, place, spend and children, each in words", () => {
    expect(proposalPowers(proposer, { ...same, spec: { ...same.spec, egress: undefined } })).toEqual([{ kind: "network", text: "network to any host" }]);
    expect(proposalPowers(proposer, { ...same, spec: { ...same.spec, egress: ["github.com", "api.stripe.com"] } })).toEqual([{ kind: "network", text: "network to api.stripe.com" }]);
    expect(proposalPowers(proposer, { ...same, spec: { ...same.spec, auth: "apikey" } })).toEqual([{ kind: "secret", text: "the ANTHROPIC_API_KEY secret" }]);
    expect(proposalPowers(proposer, { ...same, runtime: { mcp: [{ name: "deploy", command: ["deploy-mcp"], trust: "untrusted" }] } })).toEqual([{ kind: "secret", text: "the deploy MCP server" }]);
    expect(proposalPowers(proposer, { ...same, runtime: { sandboxProvider: "host" } })).toEqual([{ kind: "place", text: "This Mac" }]);
    expect(proposalPowers(proposer, { ...same, spec: { ...same.spec, hostSandbox: "full" } })).toEqual([{ kind: "place", text: "full access on This Mac" }]);
    expect(proposalPowers(proposer, { ...same, spec: { ...same.spec, maxBudgetUsd: 10 } })).toEqual([{ kind: "spend", text: "up to $10 a run" }]);
    expect(proposalPowers(proposer, { ...same, spec: { ...same.spec, maxBudgetUsd: undefined } })).toEqual([{ kind: "spend", text: "no spending limit" }]);
    expect(proposalPowers(proposer, { ...same, spec: { ...same.spec, model: "claude-opus-5-5" } })).toEqual([{ kind: "spend", text: "a high-cost model" }]);
    expect(proposalPowers(proposer, { ...same, spec: { ...same.spec, children: { allowSpawn: true, maxChildren: 5, allowedChildProfiles: ["worker", "deployer"] } } }))
      .toEqual([{ kind: "children", text: "5 agents at once" }, { kind: "children", text: "spawns deployer" }]);
    expect(proposalPowers({ ...proposer, limits: { allowSpawn: false, allowedChildProfiles: [] } }, { ...same, spec: { ...same.spec, children: { allowSpawn: true } } }))
      .toEqual([{ kind: "children", text: "spawns agents" }]);
  });

  test("a proposer with open network and no budget: neither is beyond it", () => {
    expect(proposalPowers({ spec: { provider: "claude", auth: "subscription" } }, { spec: { provider: "claude", auth: "subscription", model: "claude-sonnet-5-5" } as any, runtime: {} })).toEqual([]);
  });
});

describe("createProposedProfile: Create", () => {
  test("in the project: a <name>/ package at version 1 with its SOUL.md, its persona trusted, resolvable by the run at once", () => {
    try {
      const w = world();
      const p = parseProposal(PROPOSAL);
      const c = createProposedProfile(p, { place: "project", agentsFile: w.agentsFile, source: w.source, by: "client:cli-1" });
      expect(c).toMatchObject({ name: "load-checker", place: "project", layer: "project", file: w.at("P/load-checker/profile.yaml"), version: 1, trusted: { persona: "SOUL.md" } });
      expect(readFileSync(w.at("P/load-checker/SOUL.md"), "utf8")).toBe("You are load-checker.\n");
      const r = readProfiles(w.agentsFile, w.source).profiles["load-checker"]!;
      expect(r).toMatchObject({ version: 1, source: "project", persona: { file: "SOUL.md", source: "project" }, spec: { maxTurns: 20 } });
      expect(untrustedProfileProblem(r.name, r.skills, r.persona, w.source)).toBeNull();
      // Its name is taken now.
      expect(err(() => createProposedProfile(p, { place: "project", agentsFile: w.agentsFile, source: w.source, by: "client:cli-1" }))?.message).toMatch(/already exists/);
    } finally { cleanup(); }
  });

  test("for All projects: the user's profiles; without a persona, a first soul of its own", () => {
    try {
      const w = world();
      // All projects can't extend this project's worker: it names its own agent.
      const p = parseProposal({ ...PROPOSAL, extends: null, persona: null, values: { ...PROPOSAL.values, "harness.provider": "claude", "harness.auth": "subscription" } });
      const c = createProposedProfile(p, { place: "user", agentsFile: w.agentsFile, source: w.source, by: "client:cli-1" });
      expect(c).toMatchObject({ place: "user", file: w.at("U/load-checker/profile.yaml"), version: 1 });
      expect(readFileSync(w.at("U/load-checker/SOUL.md"), "utf8")).toStartWith("You are load-checker, a careful colleague");
      expect(readProfiles(w.agentsFile, w.source).profiles["load-checker"]).toMatchObject({ source: "user" });
      expect(existsSync(w.at("P/load-checker.yaml"))).toBe(false);
    } finally { cleanup(); }
  });

  test("a run without project profiles can't put one in the project", () => {
    try {
      const w = world();
      const userFile = join(w.root, "home", "agents.json");
      expect(proposalProject(userFile, w.source)).toBeNull();
      expect(err(() => createProposedProfile(parseProposal(PROPOSAL), { place: "project", agentsFile: userFile, source: w.source, by: "client:cli-1" }))?.field).toBe("place");
    } finally { cleanup(); }
  });
});

describe("the record: the thread item, the proposer's message, the approval events", () => {
  const q = { questionId: "prp-1", agentId: "agt-l", kind: "profile", proposal: { name: "load-checker", project: "proj" } } as unknown as QuestionRow;
  const base = { questionId: "prp-1", asker: "agt-l", question: "Create profile load-checker?", options: [{ label: "Create", recommended: true }, { label: "Decline", recommended: false }],
    why: null, holds: null, to: null, passedBy: [], answer: null, recommended: null, by: null, note: null, replaces: null, reason: null, askedAt: "2026-11-30T00:00:00.000Z", decidedAt: null, kind: "profile" as const };

  test("the item says what became of it in one line", () => {
    const open = questionDraft({ id: "i", rev: 1, at: 0, question: { ...base, state: "open", proposal: { name: "load-checker", project: "proj", place: null, edited: null } } });
    expect(open.text).toBe("Proposed a profile: load-checker · waiting on you");
    const made = questionDraft({ id: "i", rev: 2, at: 0, holder: true, question: { ...base, state: "answered", answer: "created", by: "client:x", proposal: { name: "load-checker", project: "proj", place: "project", edited: true } } });
    expect(made.text).toBe("agt-l proposed a profile: load-checker · created with your changes · proj");
    const no = questionDraft({ id: "i", rev: 2, at: 0, question: { ...base, state: "answered", answer: "declined", note: "use security critic", proposal: { name: "load-checker", project: "proj", place: null, edited: null } } });
    expect(no.text).toBe("Proposed a profile: load-checker · declined · note: use security critic");
  });

  test("the proposer's message: created (how to spawn it) or declined (the note)", () => {
    const made = proposalMessage(q, { outcome: "created", note: null, created: { name: "load-checker", place: "project", edited: false } });
    expect(made).toContain("The user created the profile load-checker in the project proj as you proposed it");
    expect(made).toContain("Spawn it now: capcomd spawn --profile load-checker");
    expect(proposalMessage(q, { outcome: "created", note: null, created: { name: "k6", place: "user", edited: true } })).toContain("for all projects with their changes");
    const no = proposalMessage(q, { outcome: "declined", note: "use security critic" });
    expect(no).toContain("The user declined your proposed profile load-checker");
    expect(no).toContain("Their note: use security critic");
  });

  test("agent.asked of kind profile is an approval of kind profile; created is approved (with the profile), declined is denied (with the note)", () => {
    const ev = (seq: number, type: string, data: Record<string, unknown>) => ({ seq, at: 1_700_000_000_000 + seq, type, agentId: "agt-l", data });
    const proposal = { name: "load-checker", powers: [] };
    const out = lifecycleEvents("run-1", [
      ev(1, "AGENT_ASKED", { questionId: "prp-1", to: null, question: "Create profile load-checker?", kind: "profile", proposal }),
      ev(2, "AGENT_ANSWERED", { questionId: "prp-1", by: "client:x", answer: "created", note: null, kind: "profile", profile: { name: "load-checker", place: "project", edited: false } }),
      ev(3, "AGENT_ASKED", { questionId: "prp-2", to: null, question: "Create profile k6?", kind: "profile", proposal: { name: "k6" } }),
      ev(4, "AGENT_ANSWERED", { questionId: "prp-2", by: "client:x", answer: "declined", note: "no", kind: "profile" }),
    ] as any);
    const req = out.filter((e) => e.type === "approval.requested"), dec = out.filter((e) => e.type === "approval.decided");
    expect(req[0]!.data).toMatchObject({ kind: "profile", question: "Create profile load-checker?", subject: { questionId: "prp-1", proposal }, requestedBy: { agentId: "agt-l", runId: "run-1" } });
    expect(dec[0]!.data).toMatchObject({ status: "approved", profile: { name: "load-checker", place: "project" }, cause: "approved" });
    expect(dec[1]!.data).toMatchObject({ status: "denied", reason: "no", cause: "denied" });
    expect(out.find((e) => e.type === "agent.asked")!.text).toBe("Agent agt-l proposed a profile and stopped until you decide.");
  });
});
