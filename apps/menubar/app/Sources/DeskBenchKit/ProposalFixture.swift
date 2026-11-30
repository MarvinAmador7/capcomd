import Foundation
import CapcomdStore
import CapcomdThread

// Profile proposals (capability profiles.propose; ProfilePropose.dc.html): a run whose agent proposed a profile, as the
// daemon serves it (snapshot.agents with `asked`, snapshot.approvals of kind profile, the `question` items of kind
// profile in the asker's thread and the root's). `asker`: the planner itself (board 1), or its worker (then the card is
// in the planner's thread and the worker's has the line). `powers`: the proposal asks for more than its proposer has
// (board 5). client/mock/proposals.ts serves the same proposal to the app.

public enum ProposalFixture {
  public enum Asker: Sendable { case root, child }
  public static let runId = "run-pp"
  public static let approvalId = "apr-pp1"
  public static let questionId = "prp-1"
  public static let persona = "You are load-checker. You run the project's k6 scripts against staging, read the report, and say whether p95 latency and the error rate stay inside the limits the goal names. You never edit code and never touch production."
  public static let why = "The load tests need a reviewer that only runs k6 against staging and reads the report. None of capcomd's profiles can, so I drafted one."

  static func j(_ v: String?) -> String { v.map { #""\#($0)""# } ?? "null" }

  /// The approval's `subject.proposal`.
  public static func proposal(powers: Bool, project: String? = "capcomd") -> String {
    let fields = [
      field("identity.title", "text", "Title", nil, "Its name", untrusted: true),
      field("identity.avatar.seed", "text", "Bot", nil, "Each agent's own", untrusted: true),
      field("description", "text", "Description", "Runs k6 against staging and reads the report", "Runs k6 against staging and reads the report", untrusted: true),
      field("extends", "info", "Extends", "reviewer", "reviewer"),
      field("harness.provider", "choice", "Agent", "claude", "Claude Code", choices: [("claude", "Claude Code"), ("codex", "Codex")]),
      field("harness.model", "text", "Model", "claude-sonnet-5-5", "claude-sonnet-5-5"),
      field("harness.effort", "choice", "Effort", "medium", "Medium", choices: [("low", "Low"), ("medium", "Medium"), ("high", "High")]),
      field("tools.mode", "choice", "Works by", nil, "Executing", choices: [("execute", "Executing: edits and runs code"), ("orchestrate", "Orchestrating: sees everything, runs nothing")]),
      field("tools.allowed", "list", "Allowed tools", powers ? nil : #"[\"Read\",\"Grep\",\"Bash(k6 run:*)\"]"#, powers ? "The agent's own" : "Read, Grep, Bash(k6 run:*)"),
      field("limits.maxTurns", "number", "Turns", "20", "20 turns"),
      field("sandbox.egress", "list", "Network", powers ? nil : #"[\"staging.example.com\"]"#, powers ? "Open" : "staging.example.com"),
      field("children.allowSpawn", "toggle", "May spawn agents", nil, "No"),
    ].joined(separator: ",")
    let model = powers ? "claude-opus-5-5" : "claude-sonnet-5-5"
    let profile = #"{"name":"\#(powers ? "deployer" : "load-checker")","version":1,"source":"project","provider":"claude","model":"\#(model)","effort":"\#(powers ? "high" : "medium")","toolMode":"execute","canSpawn":false,"canLead":null,"does":"\#(powers ? "edits and runs code" : "read-only; answers with a report")","fit":"\#(powers ? "edits and runs code" : "read-only; answers with a report")","tags":["\#(powers ? "deploy" : "review")"],"ready":true,"canReport":true,"title":null,"avatarSeed":null,"skills":[]}"#
    let pw = powers ? #"[{"kind":"network","text":"network to any host"},{"kind":"secret","text":"the DEPLOY_TOKEN secret"}]"# : "[]"
    let values = powers ? #"{"harness.model":"claude-opus-5-5","harness.effort":"high","limits.maxTurns":"40"}"#
      : #"{"harness.model":"claude-sonnet-5-5","harness.effort":"medium","limits.maxTurns":"20","tools.allowed":"[\"Read\",\"Grep\",\"Bash(k6 run:*)\"]","sandbox.egress":"[\"staging.example.com\"]"}"#
    return #"{"name":"\#(powers ? "deployer" : "load-checker")","extends":"reviewer","why":"\#(why)","holds":"run load tests","persona":"\#(powers ? "You are deployer. You ship the build to production." : persona)","values":\#(values),"place":"project","project":\#(j(project)),"profile":\#(profile),"fields":[\#(fields)],"powers":\#(pw)}"#
  }

  static func field(_ id: String, _ type: String, _ label: String, _ value: String?, _ display: String, choices: [(String, String)] = [], untrusted: Bool = false) -> String {
    let c = choices.map { #"{"value":"\#($0.0)","label":"\#($0.1)"}"# }.joined(separator: ",")
    return #"{"id":"\#(id)","type":"\#(type)","label":"\#(label)","help":null,"value":\#(j(value)),"display":"\#(display)","choices":[\#(c)],"source":"\#(value == nil ? "unset" : "profile")","from":\#(value == nil ? "null" : "1"),"editable":\#(type != "info"),"untrusted":\#(untrusted)}"#
  }

  /// The `question` item of kind profile in `agent`'s thread.
  public static func item(_ agent: String, asker: String, state: String = "open", answer: String? = nil, note: String? = nil, place: String? = nil,
                          edited: Bool? = nil, name: String = "load-checker", seq: Int = 5, at: String = "2026-11-27T11:40:00.000Z", decidedAt: String? = nil) -> String {
    let id = agent == asker ? "itm-\(agent)-question-\(questionId)" : "itm-\(agent)-asked-\(questionId)"
    return #"{"id":"\#(id)","rev":1,"seq":\#(seq),"order":\#(seq),"agentId":"\#(agent)","kind":"question","status":"done","at":"\#(at)","durationMs":null,"text":"Asked: Create profile \#(name)?","blocks":[],"format":"blocks/1","redacted":false,"tool":null,"error":null,"truncated":null,"child":null,"question":{"questionId":"\#(questionId)","asker":"\#(asker)","state":"\#(state)","question":"Create profile \#(name)?","options":[{"label":"Create","recommended":true},{"label":"Decline","recommended":false}],"why":null,"holds":"run load tests","to":null,"passedBy":[],"answer":\#(j(answer)),"recommended":null,"by":\#(state == "answered" ? #""client:desk""# : "null"),"note":\#(j(note)),"replaces":null,"reason":null,"askedAt":"2026-11-27T11:40:00.000Z","decidedAt":\#(j(decidedAt)),"kind":"profile","proposal":{"name":"\#(name)","project":"capcomd","place":\#(j(place)),"edited":\#(edited.map(String.init) ?? "null")}}}"#
  }

  public static func say(_ id: String, _ agent: String, seq: Int, at: String, _ text: String) -> String {
    #"{"id":"\#(id)","rev":1,"seq":\#(seq),"order":\#(seq),"agentId":"\#(agent)","kind":"say","status":"done","at":"\#(at)","durationMs":null,"text":"\#(text)","blocks":[{"t":"paragraph","children":[{"t":"text","text":"\#(text)"}]}],"format":"blocks/1","redacted":false,"tool":null,"error":null,"truncated":null,"child":null}"#
  }

  /// A store with the run, its agents, the pending proposal (unless `pending` is false) and the threads' items. Its
  /// daemon is the Team fixture's (the profile routes, for the draft page), with profiles.propose unless `capability` is
  /// false (an older daemon).
  @MainActor
  public static func store(asker: Asker = .root, powers: Bool = false, pending: Bool = true, capability: Bool = true, project: String? = "capcomd",
                           items: [String: [String]]? = nil, decider: ApprovalDeciding? = nil) async -> CapcomdStore {
    let daemon = TeamFixtureDaemon(capabilities: capability ? TeamFixtureDaemon.all.union([Capability.profilesPropose, Capability.agentsIdle]) : TeamFixtureDaemon.all.union([Capability.agentsIdle]))
    let s = CapcomdStore(decider: decider, daemonInfo: daemon)
    await s.refreshDaemonInfo()
    let askerId = asker == .root ? "agt-p" : "agt-w"
    let name = powers ? "deployer" : "load-checker"
    let asked = #"{"questionId":"\#(questionId)","question":"Create profile \#(name)?","recommend":"Create","options":["Create","Decline"],"why":null,"holds":"run load tests","to":null,"at":"2026-11-27T11:40:00.000Z","kind":"profile"}"#
    let agent = { (id: String, profile: String, parent: String?, title: String) in
      #"{"id":"\#(id)","runId":"\#(runId)","parent":\#(j(parent)),"depth":\#(parent == nil ? 0 : 1),"profile":"\#(profile)","status":"\#(id == askerId ? "done" : "running")","text":"x","task":"Rate limit the public API per key","taskAttachment":null,"result":null,"updatedAt":null,"createdAt":"2026-11-27T11:30:00.000Z","provider":"claude","title":"\#(title)","asked":\#(id == askerId && pending ? asked : "null")}"#
    }
    let agents = [agent("agt-p", "planner", nil, "rate limit api"), agent("agt-w", "worker", "agt-p", "load tests")].joined(separator: ",")
    let approvals = pending ? #"[{"approvalId":"\#(approvalId)","kind":"profile","status":"pending","question":"Create profile \#(name)?","requestedBy":{"agentId":"\#(askerId)","runId":"\#(runId)"},"subject":{"questionId":"\#(questionId)","proposal":\#(proposal(powers: powers, project: project))},"requestedAt":"2026-11-27T11:40:00.000Z"}]"# : "[]"
    let scope = "lifecycle:\(runId)"
    for (e, d) in [("snapshot.run", #"{"run":{"id":"\#(runId)","projectId":"prj-pp","label":null,"state":"running","goal":"Rate limit the public API per key","sandbox":"boxd"}}"#),
                   ("snapshot.agents", #"{"agents":[\#(agents)]}"#), ("snapshot.approvals", #"{"approvals":\#(approvals)}"#), ("snapshot.end", #"{"snapshotSeq":3}"#)] {
      s.receive(StreamFrame.parse(event: e, data: d), scope: scope)
    }
    s.followThreads(runId: runId, holder: CapcomdStore.reelHolder)
    let threads = items ?? defaultItems(asker: asker, name: name)
    var seq = 100
    for (agentId, list) in threads.sorted(by: { $0.key < $1.key }) {
      for it in list { seq += 1; s.receive(.event(threadFrame(agentId, it, seq: seq)), scope: runId) }
    }
    return s
  }

  /// approval.requested for the proposal, asked by `agentId`.
  public static func requested(agentId: String, runId: String = runId, seq: Int, powers: Bool = false) -> Envelope {
    let subject = try! JSONDecoder().decode(JSONValue.self, from: Data(proposal(powers: powers).utf8))
    let name = powers ? "deployer" : "load-checker"
    return Envelope(id: "propose-\(seq)", scope: runId, seq: seq, entity: agentId, type: "approval.requested", epochMs: Int(Date().timeIntervalSince1970 * 1000),
                    projectId: nil, runId: runId, agentId: agentId,
                    data: ["approvalId": .string(approvalId), "kind": .string("profile"), "question": .string("Create profile \(name)?"),
                           "requestedBy": .object(["agentId": .string(agentId), "runId": .string(runId)]),
                           "subject": .object(["questionId": .string(questionId), "proposal": subject])])
  }

  /// `agent.thread_item_changed` with one item (as `?thread=1` streams it).
  public static func threadFrame(_ agentId: String, _ item: String, seq: Int, runId: String = runId) -> Envelope {
    Envelope(id: "thr-\(seq)", scope: runId, seq: seq, entity: agentId, type: "agent.thread_item_changed", epochMs: Int(Date().timeIntervalSince1970 * 1000),
             projectId: nil, runId: runId, agentId: agentId, data: ["item": try! JSONDecoder().decode(JSONValue.self, from: Data(item.utf8))])
  }

  /// The planner's words, then the proposal where it reached each thread.
  public static func defaultItems(asker: Asker, name: String) -> [String: [String]] {
    let askerId = asker == .root ? "agt-p" : "agt-w"
    var out: [String: [String]] = [
      "agt-p": [say("p1", "agt-p", seq: 1, at: "2026-11-27T11:35:00.000Z", why), item("agt-p", asker: askerId, name: name, seq: 2)],
    ]
    if asker == .child {
      out["agt-w"] = [say("w1", "agt-w", seq: 3, at: "2026-11-27T11:38:00.000Z", "k6 is in scripts/load; none of the profiles may run it."),
                      item("agt-w", asker: askerId, name: name, seq: 4)]
    }
    return out
  }
}
