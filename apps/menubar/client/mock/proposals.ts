// Profile proposals for the UI mock (capability profiles.propose; ProfilePropose.dc.html). SCENARIO=proposal: a run whose
// planner ("rate limit api") proposed load-checker (nothing beyond it) and whose worker proposed deployer (network to any
// host and a secret beyond it): approvals of kind profile with `subject.proposal`, and the `question` items of kind
// profile in the planner's thread and the worker's. POST …/decision on one answers with `profile` {name, place, edited}
// (Create) or denied (Decline); `profile.name` "taken" is refused 409. The Swift tests' ProposalFixture (app/Tests/CapcomdDeskTests/Support/ProposalFixture.swift) is the same data.

export const proposalCaps = ["profiles.propose", "profiles", "profiles.edit"];

const field = (id: string, type: string, label: string, value: string | null, display: string, choices: Array<[string, string]> = [], untrusted = false) => ({
  id, type, label, help: null, value, display, choices: choices.map(([value, label]) => ({ value, label })), source: value === null ? "unset" : "profile",
  from: value === null ? null : 1, editable: type !== "info", untrusted,
});

const PERSONA = "You are load-checker. You run the project's k6 scripts against staging, read the report, and say whether p95 latency and the error rate stay inside the limits the goal names. You never edit code and never touch production.";

/** A proposal's `subject.proposal`. */
export function proposalSubject(powers: boolean) {
  const name = powers ? "deployer" : "load-checker";
  return {
    name, extends: "reviewer",
    why: "The load tests need a reviewer that only runs k6 against staging and reads the report. None of capcomd's profiles can, so I drafted one.",
    holds: powers ? "ship the limiter" : "run load tests",
    persona: powers ? "You are deployer. You ship the build to production once the checks pass." : PERSONA,
    values: powers ? { "harness.model": "claude-opus-5-5", "harness.effort": "high", "limits.maxTurns": "40" }
      : { "harness.model": "claude-sonnet-5-5", "harness.effort": "medium", "limits.maxTurns": "20", "tools.allowed": JSON.stringify(["Read", "Grep", "Bash(k6 run:*)"]), "sandbox.egress": JSON.stringify(["staging.example.com"]) },
    place: "project", project: "capcomd",
    profile: { name, version: 1, source: "project", provider: "claude", model: powers ? "claude-opus-5-5" : "claude-sonnet-5-5", effort: powers ? "high" : "medium",
      toolMode: "execute", canSpawn: false, canLead: null, does: powers ? "edits and runs code" : "read-only; answers with a report",
      fit: powers ? "edits and runs code" : "read-only; answers with a report", tags: [powers ? "deploy" : "review"], ready: true, canReport: true, title: null, avatarSeed: null, skills: [] },
    fields: [
      field("identity.title", "text", "Title", null, "Its name", [], true),
      field("identity.avatar.seed", "text", "Bot", null, "Each agent's own", [], true),
      field("extends", "info", "Extends", "reviewer", "reviewer"),
      field("harness.model", "text", "Model", powers ? "claude-opus-5-5" : "claude-sonnet-5-5", powers ? "claude-opus-5-5" : "claude-sonnet-5-5"),
      field("harness.effort", "choice", "Effort", powers ? "high" : "medium", powers ? "High" : "Medium", [["low", "Low"], ["medium", "Medium"], ["high", "High"]]),
      field("tools.allowed", "list", "Allowed tools", powers ? null : JSON.stringify(["Read", "Grep", "Bash(k6 run:*)"]), powers ? "The agent's own" : "Read, Grep, Bash(k6 run:*)"),
      field("limits.maxTurns", "number", "Turns", powers ? "40" : "20", powers ? "40 turns" : "20 turns"),
      field("sandbox.egress", "list", "Network", powers ? null : JSON.stringify(["staging.example.com"]), powers ? "Open" : "staging.example.com"),
      field("children.allowSpawn", "toggle", "May spawn agents", null, "No"),
    ],
    powers: powers ? [{ kind: "network", text: "network to any host" }, { kind: "secret", text: "the DEPLOY_TOKEN secret" }] : [],
  };
}

/** The `question` item of kind profile in `agentId`'s thread (the asker's own, or the root's holder). */
export function proposalItem(agentId: string, asker: string, questionId: string, name: string, atMs: number) {
  return {
    id: agentId === asker ? `itm-${agentId}-question-${questionId}` : `itm-${agentId}-asked-${questionId}`, rev: 1, kind: "question", status: "done",
    at: new Date(atMs).toISOString(), durationMs: null, text: `Asked: Create profile ${name}?`, blocks: [], format: "blocks/1", redacted: false,
    tool: null, error: null, truncated: null, child: null,
    question: { questionId, asker, state: "open", question: `Create profile ${name}?`, options: [{ label: "Create", recommended: true }, { label: "Decline", recommended: false }],
      why: null, holds: null, to: null, passedBy: [], answer: null, recommended: null, by: null, note: null, replaces: null, reason: null,
      askedAt: new Date(atMs).toISOString(), decidedAt: null, kind: "profile", proposal: { name, project: "capcomd", place: null, edited: null } },
  };
}

/** POST …/decision on a proposal: Create answers with where it went; a name "taken" is the daemon's 409. */
export function proposalDecision(approvalId: string, body: any, subject: ReturnType<typeof proposalSubject>) {
  const at = new Date().toISOString(), by = { clientId: "menubar", principal: "you" };
  if (body?.decision === "deny") return { status: 200, body: { approvalId, status: "denied", decidedBy: by, decidedAt: at, reason: body?.reason ?? null } };
  if (body?.decision !== "approve") return { status: 422, body: { code: "invalid", message: "a proposal is created (approve) or declined (deny)", field: "decision" } };
  const name = body?.profile?.name ?? subject.name;
  if (name === "taken") return { status: 409, body: { code: "conflict", message: `profile "${name}" already exists` } };
  const edited = !!(body?.profile && (body.profile.name || body.profile.values || body.profile.persona));
  return { status: 200, body: { approvalId, status: "approved", decidedBy: by, decidedAt: at, reason: null, profile: { name, place: body?.place ?? subject.place, edited } } };
}
