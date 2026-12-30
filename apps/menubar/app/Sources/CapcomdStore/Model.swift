import Foundation

/// Agent status per contract `agent.status_changed` / agents.tree `status` enum.
public enum AgentStatus: String, Sendable, Hashable, CaseIterable {
  case pending, running, paused, done, failed, cancelled, handedOff = "handed-off", unknown
  public init(wire: String?) { self = wire.flatMap(AgentStatus.init(rawValue:)) ?? .unknown }
  public var isTerminal: Bool { [.done, .failed, .cancelled, .handedOff].contains(self) }
}

/// Profile family → SF Symbol (SPEC §5). Agents are named by profile, never by role.
public enum ProfileKind: String, Sendable, Hashable {
  case planner, lead, worker, critic, other
  public init(profile: String?) { self = profile.flatMap { ProfileKind(rawValue: $0.lowercased()) } ?? .other }
  public var symbol: String {
    switch self {
    case .planner: "point.3.connected.trianglepath.dotted"
    case .lead: "flag"
    case .worker: "hammer"
    case .critic: "checkmark.seal"
    case .other: "hexagon"          // drawn with a centre dot overlay
    }
  }
  public var hasCentreDot: Bool { self == .other }
}

/// Icon tint state (SPEC §2/§5): grey by default, blue while running, amber on approval, red on failure.
public enum Tint: Sendable, Hashable { case grey, blue, amber, red, tertiary }

/// The AI provider (harness) an agent runs on. Wire values: `Agent.provider` ("claude", "codex", "fx"), or
/// agent.spawned's `agent.provider` / `agent.kind` ("claude-code", "codex", "fx"; "fake" is none). A provider this app
/// doesn't know yet (a plugin's) is `.other` with its wire name: it gets a generic mark and that name, never dropped.
public enum Provider: Sendable, Hashable {
  case claude, codex, fx
  case other(String)
  public init?(wire: String?) {
    guard let w = wire?.trimmingCharacters(in: .whitespaces), !w.isEmpty, w != "fake" else { return nil }
    switch w { case "claude", "claude-code": self = .claude; case "codex": self = .codex; case "fx": self = .fx; default: self = .other(w) }
  }
  /// The name the daemon uses for it (`Agent.provider`, `/v1/logins` `provider`, `capcomd auth login <it>`).
  public var wire: String { switch self { case .claude: "claude"; case .codex: "codex"; case .fx: "fx"; case .other(let w): w } }
  /// The AI it runs on, short: "Claude", "Codex", "fx" (a mark's accessibility label, an account section's header).
  public var displayName: String { switch self { case .claude: "Claude"; case .codex: "Codex"; case .fx: "fx"; case .other(let w): w } }
  /// The harness by name, as a picker or a chip names it: "Claude Code", "Codex", "fx".
  public var harnessName: String { switch self { case .claude: "Claude Code"; case .codex: "Codex"; case .fx: "fx"; case .other(let w): w } }
}

public struct Agent: Sendable, Hashable, Identifiable {
  public var id: String
  public var runId: String
  public var parent: String?
  public var depth: Int
  public var profile: String?
  public var status: AgentStatus
  public var task: UntrustedText?
  /// Task key from `agent.spawned.key` (short task id candidate).
  public var key: String?
  /// Where it works: `Agent.workspace.label` (harness #46), shown verbatim as its folder chip. Older daemons: `repo` or
  /// `agent.repo` on agent.spawned when present.
  public var repo: String?
  /// Spawn order among its siblings: the spawn time when known, else its place in the snapshot that listed it.
  public var spawnedAtMs: Int
  /// When it was spawned, when the daemon says (snapshot `createdAt`, or agent.spawned): its column's elapsed clock.
  public var createdAtMs: Int? = nil
  /// When its status last changed (snapshot `updatedAt`, or the event that changed it): a finished run's end.
  public var updatedAtMs: Int? = nil
  /// What it is doing now (`Agent.activity.text`, daemon-written, trusted): shown under a running agent's row.
  public var activity: String? = nil
  /// `Agent.activity.kind`: icon hint for the activity line (read, edit, test, …).
  public var activityKind: String? = nil
  /// `Agent.activity.setup` (kind `setup`, capability agents.setup): the daemon is getting it ready, before its first step.
  public var setup: AgentSetup? = nil
  /// `taskAttachment`: the full task is stored by the daemon; only its metadata is shown.
  public var taskAttachment: AttachmentRef? = nil
  /// `result.summary` once the agent finished (agent-written, untrusted).
  public var resultSummary: UntrustedText? = nil
  /// Which AI it runs on, and the model when the daemon knows it (daemon-written).
  public var provider: Provider? = nil
  public var model: String? = nil
  /// When `activity` last changed (`Agent.activity.at`, or the live event): the card's sentence follows the latest one.
  public var activityAtMs: Int? = nil
  /// What it waits for between turns (capability agents.wake), while it does: its pane reads "waiting for …", not
  /// a running tool call.
  public var wake: AgentWake? = nil
  /// Capability agents.idle (ADR-026 §1): when a message woke this idle agent into its current attempt
  /// (`Agent.continued.at`, agent.continued). While it is set up again it is waking (`Agent.isWaking`).
  public var continuedAtMs: Int? = nil
  /// Capability agents.ask (ADR-026 §4): the question it asked and stopped on, until it is answered: it is asked.
  public var asked: AskedQuestion? = nil
  /// The setup phases reported for its current attempt, in order (`SetupTrail`); cleared when a message wakes it.
  public var setupMarks: [SetupMark] = []
  /// Read from `result` (the agent's result bag, field by field; `read(result:)`): what it cost, why it stopped, how its
  /// checks and its merge went.
  public var costUsd: Double? = nil
  /// "quota" (a provider usage limit; `resetAtMs` says when it resets) or "paused" (someone paused it).
  public var limit: String? = nil
  public var resetAtMs: Int? = nil
  /// `result.error` (agent-written, untrusted): why it failed.
  public var error: UntrustedText? = nil
  public var checks: CheckOutcome? = nil
  public var merge: MergeOutcome? = nil
  /// Its short name (`Agent.title`, capability `agents.title`; agent-written, untrusted): the user's, else the latest
  /// the agent, its parent or the driving harness set, else the daemon's from the task. Nil from older daemons.
  public var title: UntrustedText? = nil
  /// Where `title` comes from: user, self, parent, driver or derived (`Agent.titleSource`).
  public var titleSource: String? = nil
  /// Capability `profiles.avatar`: its profile's `identity.avatar.seed` at spawn; nil when unset.
  public var avatarSeed: String? = nil
  /// Capability `profiles.avatar.v2`: its profile's full avatar/2 spec at spawn; nil when unset.
  public var avatar: ProfileAvatar? = nil
  /// The title as a tab or row shows it: one plain line, nil when there is none.
  public var titleText: String? { AgentTitle.shown(title) }
  public var kind: ProfileKind { ProfileKind(profile: profile) }
  /// Profile names stay lowercase as the contract sends them ("lead"); nil → "agent".
  public var displayName: String {
    guard let p = profile, !p.isEmpty else { return "agent" }
    return p
  }
  /// The fields of `result` the card reads. Absent fields leave what is known (a live event may carry less than the
  /// snapshot did).
  public mutating func read(result: JSONValue?) {
    guard let r = result, case .object = r else { return }
    if let c = r["costUsd"]?.double { costUsd = c }
    if let l = r["limit"]?.string { limit = l }
    if let t = r["resetAt"]?.int, t > 0 { resetAtMs = t }
    if let e = r["error"]?.string, !e.isEmpty { error = UntrustedText(e) }
    if let v = r["verification"], case .object = v { checks = CheckOutcome(v) }
    if let m = r["merge"], let st = m["state"]?.string { merge = MergeOutcome(state: st, target: m["target"]?.string) }
  }
}

/// `result.verification` (set by `capcomd verify`): whether its checks passed, and when not, how (`reason`) and the
/// lines of the check output that name the failure (`excerpt`). Both are the checked code's output: untrusted.
public struct CheckOutcome: Sendable, Hashable {
  public var passed: Bool
  public var reason: UntrustedText?
  public var excerpt: UntrustedText?
  public init(passed: Bool, reason: UntrustedText? = nil, excerpt: UntrustedText? = nil) { self.passed = passed; self.reason = reason; self.excerpt = excerpt }
  init(_ v: JSONValue) {
    passed = v["pass"]?.bool ?? v["checks"]?["passed"]?.bool ?? false
    reason = v["checks"]?["reason"]?.string.flatMap { $0.isEmpty ? nil : UntrustedText($0) }
    excerpt = v["checks"]?["excerpt"]?.string.flatMap { $0.isEmpty ? nil : UntrustedText($0) }
  }
}
/// `result.merge`: how its work's merge ended (merged, failed or denied) and on which branch.
public struct MergeOutcome: Sendable, Hashable {
  public var state: String
  public var target: String?
  public init(state: String, target: String?) { self.state = state; self.target = target }
}

public enum StepStatus: Sendable, Hashable { case done, running, failed, queued, waiting, paused, stopped, asked
  /// SPEC §5 status symbols. Done has none.
  public var symbol: String? {
    switch self {
    case .done: nil; case .running: "smallcircle.filled.circle"; case .failed: "xmark.circle"; case .queued: "clock"; case .waiting: "hand.raised"
    case .paused: "pause.circle"; case .stopped: "stop.circle"; case .asked: "questionmark.circle"
    }
  }
  public var tint: Tint { switch self { case .done: .grey; case .running: .blue; case .failed: .red; case .queued, .paused, .stopped, .asked: .tertiary; case .waiting: .amber } }
}

public enum StepKind: String, Sendable, Hashable { case plan, fileRead, fileWrite, tool, shell, sandbox, model, network, git, retry, approval, agent, verify
  public var symbol: String {
    switch self {
    case .plan: "list.bullet"; case .fileRead: "doc.text"; case .fileWrite: "square.and.pencil"; case .tool: "terminal"
    case .shell: "terminal"; case .sandbox: "shippingbox"; case .model: "sparkles"; case .network: "globe"
    case .git: "arrow.triangle.branch"; case .retry: "arrow.clockwise"; case .approval: "hand.raised"
    case .agent: "hexagon"; case .verify: "checkmark.seal"
    }
  }
}
public enum Phase: String, Sendable, Hashable, CaseIterable { case plan = "Plan", build = "Build", ship = "Ship" }

/// One Activity row. `text` is composed by the client from trusted fields; agent-written parts sit in `detail`.
public struct Step: Sendable, Hashable, Identifiable {
  public var id: String          // stable: entity of the thing this row tracks
  public var seq: Int
  public var epochMs: Int
  public var agentId: String?
  public var kind: StepKind
  public var phase: Phase
  public var text: String
  public var detail: UntrustedText?
  public var status: StepStatus
}

public enum DecisionState: Sendable, Hashable {
  case idle
  case submitting(ApprovalDecision)
  case decided(status: String, by: String?, alreadyDecided: Bool)
  case failed(String)
}
public enum ApprovalDecision: String, Sendable, Hashable, Codable { case approve, deny }

public struct PendingApproval: Sendable, Hashable, Identifiable {
  public var id: String                 // apr-…
  public var runId: String?
  public var agentId: String?
  public var kind: String
  /// Shown first (13 pt medium). Agent-written.
  public var question: UntrustedText
  /// Shown beneath in mono, e.g. "fix/backfill → main". From `subject` (merge {ref, target}, egress {host}, secret {name}).
  public var branchLine: String?
  public var decision: DecisionState = .idle
  /// Reused for every retry of the same (approval, decision) so a lost response replays instead of double-deciding.
  public var idempotencyKeys: [ApprovalDecision: String] = [:]
  /// A merge's target branch (`subject.target`), for the question the card words itself.
  public var target: String? = nil
  /// A merge's changed files (`subject.files`…), when the daemon read them.
  public var diff: ApprovalDiff? = nil
  /// When it was asked (the approval.requested envelope, or snapshot `requestedAt`).
  public var requestedAtMs: Int? = nil
  /// A merge's asker (`subject.askedBy`): the agent waiting on the decision, usually the parent of `agentId` (whose
  /// work merges). Nil for an operator's merge and from older daemons.
  public var askedBy: String? = nil
  /// A question's card (kind question, capability agents.ask): its options, reason, what waits on it, who it's asked of.
  public var ask: QuestionAsk? = nil
  /// A profile an agent proposed (kind profile, capability profiles.propose): the would-be profile, its powers beyond its
  /// proposer's, where it would go.
  public var proposal: ProfileProposal? = nil

  public init(id: String, runId: String?, agentId: String?, kind: String, question: UntrustedText, branchLine: String?,
              target: String? = nil, diff: ApprovalDiff? = nil, requestedAtMs: Int? = nil) {
    self.id = id; self.runId = runId; self.agentId = agentId; self.kind = kind; self.question = question; self.branchLine = branchLine
    self.target = target; self.diff = diff; self.requestedAtMs = requestedAtMs
  }
  /// From an approval's wire fields: the branch line, the target and the files come from its structured `subject`.
  public init(id: String, runId: String?, agentId: String?, kind: String, question: String, subject: [String: JSONValue], requestedAtMs: Int?) {
    self.init(id: id, runId: runId, agentId: agentId, kind: kind, question: UntrustedText(question), branchLine: CapcomdStore.branchLine(kind: kind, subject: subject),
              target: kind == "merge" ? subject["target"]?.string.map { UntrustedText($0).plain } : nil,
              diff: kind == "merge" ? ApprovalDiff(subject: subject) : nil, requestedAtMs: requestedAtMs)
    askedBy = kind == "merge" ? subject["askedBy"]?.string : nil
    ask = kind == "question" ? QuestionAsk(subject: subject) : nil
    proposal = kind == "profile" ? ProfileProposal(subject: subject) : nil
  }
}

/// A merge approval's changed files (`subject.files`, `filesTotal`, `added`, `removed`): its branch against where it left
/// the target, read by the daemon when the merge was parked, biggest change first. Paths are the agent's (untrusted).
public struct ApprovalDiff: Sendable, Hashable {
  public struct File: Sendable, Hashable {
    public var path: UntrustedText
    /// Lines added and removed; nil for a binary file.
    public var added: Int?, removed: Int?
    public init(path: String, added: Int?, removed: Int?) { self.path = UntrustedText(path); self.added = added; self.removed = removed }
  }
  public var files: [File]
  /// Every file the branch changes (`files` lists the first ones), and the lines across all of them.
  public var total: Int, added: Int, removed: Int
  public init(files: [File], total: Int, added: Int, removed: Int) { self.files = files; self.total = total; self.added = added; self.removed = removed }
  public init?(subject: [String: JSONValue]) {
    guard let rows = subject["files"]?.array else { return nil }
    files = rows.compactMap { f in f["path"]?.string.map { File(path: $0, added: f["added"]?.int, removed: f["removed"]?.int) } }
    total = subject["filesTotal"]?.int ?? files.count
    added = subject["added"]?.int ?? files.compactMap(\.added).reduce(0, +)
    removed = subject["removed"]?.int ?? files.compactMap(\.removed).reduce(0, +)
  }
}

public struct Run: Sendable, Hashable, Identifiable {
  public var id: String
  public var projectId: String?
  public var label: String?
  public var goal: UntrustedText?
  public var state: String
  public var startedAtMs: Int?
  public var lastEventMs: Int
  /// Where the run's agents run (`run.created` / the snapshot's `sandbox`): "docker" (Local), "boxd" (Cloud), or a
  /// place this app doesn't know. Nil from a daemon that doesn't say.
  public var sandbox: String? = nil
  /// The run's goal branch (`runs.goal_branch`): from the snapshot, then run.goal_completed / run.pr_opened /
  /// run.branch_kept. Nil for a run without one. `goalBranch.awaitsDecision`: show Open PR / Keep the branch.
  public var goalBranch: GoalBranchSummary? = nil
  /// Capability runs.archive: read-only until restored; its agents take no messages (the composer gives way to Restore).
  public var archived: Bool = false
  public var agents: [String: Agent] = [:]
  public var steps: [Step] = []
  /// `run.*` lifecycle transitions applied to this run, in order (lifecycle feed).
  public var lifecycle: [RunTransition] = []
  public static let terminalStates: Set<String> = ["completed", "failed", "cancelled", "deleted"]
  public var isRunning: Bool {
    if Self.terminalStates.contains(state) { return false }
    return state == "running" || agents.values.contains { $0.status == .running }
  }
  /// The daemon's title (snapshot `Run.title`), when it sends one: see `titled` for the one shown.
  public var daemonTitle: RunTitle? = nil
  /// The name its planner gave the run (run.titled, capability `agents.title`; agent-written).
  public var agentTitle: String? = nil
  /// What the run is called wherever it's listed (`titled`), never its id.
  public var title: String { titled?.text ?? RunTitle.untitled }

  /// Where a run stands for the panel: still doing something (it stays in the Active list), or how it ended.
  public enum Outcome: Sendable, Hashable { case active, done, failed, stopped }
  /// A run that never spawned an agent (snapshot state `new`) counts as active this long after it was created.
  public static let startGraceMs = 5 * 60_000
  /// Lifecycle states win; otherwise the daemon's own state, then its agents. The daemon snapshot says `idle` for a run
  /// whose agents all ended (it doesn't replay run.completed), so their statuses tell how it ended.
  /// Approvals still waiting on a person for this run (set by the store when it builds the cards).
  public var waitingApprovals = 0
  public func outcome(nowMs: Int) -> Outcome {
    // An approval waiting on a person keeps the run active even after its agents ended (a merge parked on a protected
    // target): otherwise its card, and the card's Approve / Deny, left the panel while the badge still counted it.
    if waitingApprovals > 0, !["cancelled", "deleted", "failed"].contains(state) { return .active }
    switch state {
    case "completed": return .done
    case "failed": return .failed
    case "cancelled", "deleted": return .stopped
    case "running", "paused", "starting": return .active
    case "new": return nowMs - (startedAtMs ?? nowMs) < Self.startGraceMs ? .active : .stopped
    default: break
    }
    let statuses = agents.values.map(\.status)
    if statuses.contains(where: { !$0.isTerminal }) { return .active }
    if statuses.contains(.failed) { return .failed }
    if statuses.contains(.cancelled) { return .stopped }
    return .done
  }
  public var outcome: Outcome { outcome(nowMs: Int(Date().timeIntervalSince1970 * 1000)) }
  public var isActive: Bool { outcome == .active }
  /// When it ended: its terminal lifecycle transition, else its agents' last change, else its last event.
  public var endedAtMs: Int? {
    if let t = lifecycle.last(where: { Self.terminalStates.contains($0.state) }) { return t.epochMs }
    return agents.values.compactMap(\.updatedAtMs).max() ?? (lastEventMs > 0 ? lastEventMs : nil)
  }
  /// For ordering: the latest thing known about it.
  public var recencyMs: Int { max(lastEventMs, endedAtMs ?? 0, startedAtMs ?? 0) }
  /// How it ended, in words, once it has: "Done in 4m", "Failed after 12m", "Stopped after 30s", and for work up for
  /// merging that didn't land, "Merge denied after 4m" (or "Merge failed"), as its outcome mark says (no time when the
  /// start or end isn't known). Nil while active.
  public var endedHead: String? {
    guard !isActive else { return nil }
    let took = startedAtMs.flatMap { s in endedAtMs.flatMap { e in e >= s ? shortDuration(ms: e - s) : nil } }
    let merges = Set(agents.values.compactMap(\.merge?.state))
    let unmerged = merges.contains("merged") ? nil : merges.contains("denied") ? "Merge denied" : merges.contains("failed") ? "Merge failed" : nil
    let verb: (String, String) = switch outcome { case .failed: ("Failed", "after"); case .stopped: ("Stopped", "after"); default: unmerged.map { ($0, "after") } ?? ("Done", "in") }
    return took.map { "\(verb.0) \(verb.1) \($0)" } ?? verb.0
  }
}

/// "45s", "4m", "1h 5m", "3d": the finished row's duration.
public func shortDuration(ms: Int) -> String {
  let s = max(0, ms / 1000)
  if s < 60 { return "\(s)s" }
  if s < 3600 { return "\(s / 60)m" }
  if s < 86_400 { let m = (s % 3600) / 60; return m == 0 ? "\(s / 3600)h" : "\(s / 3600)h \(m)m" }
  return "\(s / 86_400)d"
}

public struct Project: Sendable, Hashable, Identifiable {
  public var id: String
  /// The goal of its most recent run that has one (contract has no project goal; gap G1).
  public var goal: UntrustedText?
  public var runs: [Run]
  /// Its newest titled run's title (`Run.titled`): a short name for the work, not the whole goal.
  public var title: String { runs.lazy.compactMap(\.titled).first?.text ?? RunTitle.untitled }
  public var isRunning: Bool { runs.contains(where: \.isRunning) }
  public var lastEventMs: Int { runs.map(\.lastEventMs).max() ?? 0 }
  public var recencyMs: Int { runs.map(\.recencyMs).max() ?? 0 }
  public var latestRun: Run? { runs.max { ($0.recencyMs, $0.id) < ($1.recencyMs, $1.id) } }
  /// How long its latest run took, once it ended (nil while active or when start/end aren't known).
  public var endedDurationMs: Int? {
    guard !isActive, let r = latestRun, let s = r.startedAtMs, let e = r.endedAtMs, e >= s else { return nil }
    return e - s
  }
  /// Runs still doing something: the card nests only these; finished and failed runs leave it.
  public var activeRuns: [Run] { runs.filter(\.isActive) }
  /// In the Active list while any run is active; otherwise a one-line finished row.
  public var isActive: Bool { runs.contains(where: \.isActive) }
  /// The finished row's trailing text (v5-a-final): how its latest run ended and how long it took, then its folders.
  /// "Done in 4m · 3 repos", "Failed after 12m", "Stopped". Nil while active.
  public var endedLine: String? {
    guard !isActive, let head = latestRun?.endedHead else { return nil }
    let n = scopes.count
    return n == 0 ? head : "\(head) · \(n) \(n == 1 ? "repo" : "repos")"
  }
  /// Scope chips: the distinct folders its agents work in, newest run first, then spawn order. Empty until the
  /// daemon reports agent repos (gap G1).
  public var scopes: [String] {
    var seen = Set<String>()
    return runs.flatMap { $0.agents.values.sorted { ($0.spawnedAtMs, $0.id) < ($1.spawnedAtMs, $1.id) } }
      .compactMap(\.repo).filter { seen.insert($0).inserted }
  }
}

/// Display node for the outline tree.
public struct AgentNode: Sendable, Hashable, Identifiable {
  public var id: String
  public var name: String
  /// Its title (`Agent.title`, plain), shown where the suffix was. Nil from older daemons.
  public var title: String? = nil
  /// Mono tertiary suffix: with titles, only when a sibling has the same title (last 4 of agentId); without (older
  /// daemons), when sibling profiles repeat: repo, else short task id, else last 4 of agentId.
  public var suffix: String?
  public var kind: ProfileKind
  public var status: AgentStatus
  /// Its folder (`Agent.repo`): the row's folder chip.
  public var repo: String? = nil
  /// Daemon-written activity line (trusted plain text), if known.
  public var activity: String? = nil
  /// `taskAttachment`: the full task is stored by the daemon; only its metadata is shown.
  public var taskAttachment: AttachmentRef? = nil
  /// `result.summary` once the agent finished (agent-written, untrusted).
  public var resultSummary: UntrustedText? = nil
  public var depth: Int
  public var waiting: Bool            // this node has a pending approval
  public var descendantWaiting: Bool  // bubbled up for collapsed ancestors
  /// It asked a question and stopped (capability agents.ask). Asked of the user, `waiting` says so too (amber); asked of
  /// an agent, it is a quiet state.
  public var asked = false
  public var children: [AgentNode]
  public var childrenOrNil: [AgentNode]? { children.isEmpty ? nil : children }   // for OutlineGroup
  /// This node's id and every descendant's, depth first.
  public var subtreeIds: [String] { [id] + children.flatMap(\.subtreeIds) }
  public var iconTint: Tint { waiting ? .amber : status == .running ? .blue : status == .failed ? .red : .grey }
  public var statusSymbol: StepStatus? {
    if waiting { return .waiting }
    if asked { return .asked }
    switch status { case .running: return .running; case .failed: return .failed; case .pending: return .queued; case .paused: return .paused; case .cancelled: return .stopped; default: return nil }
  }
  /// How text names it ("lead · login redirect" asks; a notification): its profile and title, else the profile and
  /// suffix as before ("worker d3ce").
  public var label: String { AgentTitle.label(name: name, title: title, suffix: suffix) }
  /// VoiceOver label per SPEC §8.
  public var accessibilityLabel: String {
    let state = waiting ? (asked ? "asked you a question" : "waiting for approval") : asked ? "asked" : status.rawValue.replacingOccurrences(of: "-", with: " ")
    return ([label, repo, state, "level \(depth + 1)"] as [String?]).compactMap { $0 }.joined(separator: ", ")
  }
}

/// One column of the outline's hairline guides (tree-card-v3 `.gd`): nothing, a line through, a tee into this row,
/// or an elbow for a last child.
public enum TreeGuide: Sendable, Hashable { case blank, line, tee, elbow }

/// A visible row of the agent outline: its guide columns (one per level above it) and the columns for whatever sits
/// under the row (its approval or activity line), where ancestors' lines carry on.
public struct TreeLine: Sendable, Hashable, Identifiable {
  public var id: String { node.id }
  public var node: AgentNode
  public var guides: [TreeGuide]
  public var below: [TreeGuide]
  public var collapsed: Bool
}

extension Array where Element == AgentNode {
  /// The visible outline, depth first. `collapsed` hides a node's children (its row stays, with a closed chevron).
  public func outline(collapsed: Set<String>) -> [TreeLine] {
    var out: [TreeLine] = []
    func walk(_ nodes: [AgentNode], _ prefix: [TreeGuide], root: Bool) {
      for (i, n) in nodes.enumerated() {
        let last = i == nodes.count - 1
        let shut = collapsed.contains(n.id)
        let own: [TreeGuide] = root ? [] : prefix + [last ? .elbow : .tee]
        let through: [TreeGuide] = root ? [] : prefix + [last ? .blank : .line]
        // Under an open parent, its children's column already runs down to them.
        let below = through + (shut || n.children.isEmpty ? [] : [.line])
        out.append(TreeLine(node: n, guides: own, below: below, collapsed: shut))
        if !shut { walk(n.children, through, root: false) }
      }
    }
    walk(self, [], root: true)
    return out
  }

  /// Distinct folders across the outline: row chips are only worth showing when there is more than one.
  public var folders: Set<String> { Set(flatMap { [$0.repo].compactMap { $0 } + $0.children.folders }) }
}

/// One `run.*` lifecycle event (run.started/paused/resumed/completed/failed/cancelled/deleted).
public struct RunTransition: Sendable, Hashable {
  public var type: String
  /// LifecycleCause (trusted daemon code), e.g. "all_agents_done".
  public var cause: String?
  public var agentId: String?
  public var seq: Int
  public var epochMs: Int
  /// run.state after this transition.
  public var state: String { Self.state(for: type) ?? "running" }
  public static func state(for type: String) -> String? {
    switch type {
    case "run.started", "run.resumed": "running"
    case "run.paused": "paused"
    case "run.completed": "completed"
    case "run.failed": "failed"
    case "run.cancelled": "cancelled"
    case "run.deleted": "deleted"
    default: nil
    }
  }
}

/// Daemon-stored attachment metadata (`taskAttachment`, `message.sent.attachment`). Never fetched or opened here.
public struct AttachmentRef: Sendable, Hashable {
  public var id: String; public var bytes: Int; public var mediaType: String
  public init(id: String, bytes: Int, mediaType: String) { self.id = id; self.bytes = bytes; self.mediaType = mediaType }
  public init?(_ v: JSONValue?) {
    guard let v, let id = v["id"]?.string else { return nil }
    self.init(id: id, bytes: v["bytes"]?.int ?? 0, mediaType: v["mediaType"]?.string ?? "text/plain")
  }
  /// "Full text stored · 12 KB" (client-composed; mediaType is shown via UntrustedText by the caller if at all).
  public var label: String {
    let kb = bytes >= 1024 ? "\(bytes / 1024) KB" : "\(bytes) bytes"
    return "Full text stored · \(kb)"
  }
}

/// Something the user should hear about (macOS notification), raised only for live lifecycle events.
public enum Notice: Sendable, Hashable {
  /// `asker`: how the agent waiting on it is named ("lead · login redirect"), when the store knows it.
  case approvalRequested(approvalId: String, runId: String?, question: UntrustedText, asker: String? = nil)
  case runFinished(runId: String, type: String, title: String)
  /// A goal branch run is ready, or stopped with work landed (GoalNotice): once per run.
  case goalReady(GoalNotice)
  /// An agent's AI hit its usage limit and the run paused (`agent.paused` with limit "quota"): once per run until it
  /// runs again. `asker`: the agent as its column names it; `resumesAtMs`: when it picks up by itself, if known.
  case usageLimit(runId: String, agentId: String, title: String, asker: String?, resumesAtMs: Int?)
}

/// `Agent.activity.wake` (capability agents.wake, ADR-026 §3): what a running agent waits for between turns (its turn
/// ended with a wake armed), and since when. Daemon-written (trusted). Cleared when it is woken (`agent.woken`), takes
/// it back (`agent.wake_cancelled`) or ends.
public struct AgentWake: Sendable, Hashable {
  public var id: String
  /// op, agents, events or timer (more may come: read as plain waiting).
  public var kind: String
  public var op: String? = nil
  /// verify, check or merge (kind op).
  public var opKind: String? = nil
  public var agents: [String] = []
  public var mode: String? = nil
  public var types: [String] = []
  /// When it started waiting: the pane's clock counts from here.
  public var sinceMs: Int?
  public init(id: String, kind: String, op: String? = nil, opKind: String? = nil, agents: [String] = [], mode: String? = nil, types: [String] = [], sinceMs: Int?) {
    self.id = id; self.kind = kind; self.op = op; self.opKind = opKind; self.agents = agents; self.mode = mode; self.types = types; self.sinceMs = sinceMs
  }
  /// From `Agent.activity.wake` (a snapshot, agent.activity_changed).
  init?(activity v: JSONValue?) {
    guard let id = v?["id"]?.string, let kind = v?["kind"]?.string else { return nil }
    self.init(id: id, kind: kind, op: v?["op"]?.string, opKind: v?["opKind"]?.string, agents: (v?["agents"]?.array ?? []).compactMap(\.string),
              mode: v?["mode"]?.string, types: (v?["types"]?.array ?? []).compactMap(\.string), sinceMs: v?["armedAt"]?.string.flatMap(CapcomdStore.parseISO).map { Int($0.timeIntervalSince1970 * 1000) })
  }
  /// From an `agent.wake_armed` event's data, armed at the event's time.
  init?(armed d: [String: JSONValue], at ms: Int) {
    guard let id = d["wakeId"]?.string, let kind = d["kind"]?.string else { return nil }
    self.init(id: id, kind: kind, op: d["op"]?.string, opKind: d["opKind"]?.string, agents: (d["agents"]?.array ?? []).compactMap(\.string),
              mode: d["mode"]?.string, types: (d["types"]?.array ?? []).compactMap(\.string), sinceMs: ms)
  }
  /// "waiting for verify vfy-…", "waiting for 3 agents", "waiting for lead", "waiting for its check-in". `name`: how
  /// the app names an agent id (its profile and title), when it knows it.
  public func line(name: (String) -> String? = { _ in nil }) -> String {
    switch kind {
    case "op": return "waiting for \(opKind ?? "op") \(op ?? "")".trimmingCharacters(in: .whitespaces)
    case "agents":
      if agents.count == 1, let a = agents.first { return "waiting for \(name(a) ?? a)" }
      return mode == "all" ? "waiting for \(agents.count) agents" : "waiting for one of \(agents.count) agents"
    case "events": return types.count == 1 ? "waiting for \(types[0])" : "waiting for \(types.count) kinds of event"
    case "timer": return "waiting for its check-in"
    default: return "waiting"
    }
  }
}

/// `Agent.activity.setup` (capability agents.setup): what the daemon is doing to get an agent ready, before its CLI's
/// first step. Daemon-written (trusted). `bytes` / `totalBytes` only while it copies the repository to the machine.
public struct AgentSetup: Codable, Sendable, Hashable {
  public var phase: String
  public var bytes: Int?
  public var totalBytes: Int?
  public init(phase: String, bytes: Int? = nil, totalBytes: Int? = nil) { self.phase = phase; self.bytes = bytes; self.totalBytes = totalBytes }
  init?(_ v: JSONValue?) {
    guard let p = v?["phase"]?.string else { return nil }
    self.init(phase: p, bytes: v?["bytes"]?.int, totalBytes: v?["totalBytes"]?.int)
  }
}
