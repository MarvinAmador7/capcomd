import Foundation
import CapcomdThread

// Profile proposals (capability profiles.propose; the ProfilePropose board): an agent can't write a profile, it proposes
// one, and the proposal is a question owed to the user alone (an approval of kind `profile`, a `question` thread item
// of kind `profile`). The full card is where the decision is owed (the run's root thread); everywhere else it is one
// line with Review. Create writes it where the user picks (the run's project, or All projects) and trusts it in the
// same step; Edit in Team opens it as a draft page; Decline sends a note back. Anything the proposed profile could do
// beyond its proposer is named (`powers`), and then Create stops being the default.

extension Capability {
  /// Agents propose profiles (approvals of kind profile; POST …/decision takes `place` and `profile`).
  public static let profilesPropose = "profiles.propose"
}

/// One thing the proposed profile could do beyond its proposer (network, a secret, a place, spend, children), in the
/// daemon's words ("network to any host").
public struct ProposalPower: Sendable, Hashable {
  public var kind: String
  public var text: String
  public init(kind: String, text: String) { self.kind = kind; self.text = text }
}

/// A proposed profile as its approval's `subject.proposal` carries it. The name, the reason, what waits on it and the
/// persona are the agent's words (untrusted); `profile` and `fields` are the would-be profile as GET /v1/profiles and
/// GET /v1/profiles/{name} would serve it.
public struct ProfileProposal: Sendable, Hashable {
  public var questionId: String
  public var name: String
  public var extends: String?
  public var why: UntrustedText?
  public var holds: UntrustedText?
  public var persona: String?
  /// Row id → its value as PUT takes it (nil: unset), as the agent set them.
  public var values: [String: String?]
  /// Where the agent suggests it goes: project, or user (All projects).
  public var place: String
  /// The run's project; nil: only All projects is possible.
  public var project: String?
  public var profile: ProfileRow
  public var fields: [ProfileField]
  public var powers: [ProposalPower]

  public init(questionId: String, name: String, extends: String? = nil, why: String? = nil, holds: String? = nil, persona: String? = nil,
              values: [String: String?] = [:], place: String = "project", project: String? = nil, profile: ProfileRow? = nil,
              fields: [ProfileField] = [], powers: [ProposalPower] = []) {
    self.questionId = questionId; self.name = name; self.extends = extends; self.why = why.map(UntrustedText.init); self.holds = holds.map(UntrustedText.init)
    self.persona = persona; self.values = values; self.place = project == nil ? "user" : place; self.project = project
    self.profile = profile ?? ProfileRow(name: name); self.fields = fields; self.powers = powers
  }

  init?(subject: [String: JSONValue]) {
    guard let qid = subject["questionId"]?.string, case .object(let p)? = subject["proposal"], let name = p["name"]?.string else { return nil }
    let text = { (k: String) in p[k]?.string.flatMap { $0.isEmpty ? nil : $0 } }
    var values: [String: String?] = [:]
    if case .object(let v)? = p["values"] { for (k, x) in v { values[k] = x.string } }
    let row: ProfileRow? = { guard case .object(let o)? = p["profile"] else { return nil }; return try? JSONDecoder().decode(ProfileRow.self, from: StreamFrame.reencode(o)) }()
    let fields: [ProfileField] = (p["fields"]?.array ?? []).compactMap { f in
      guard case .object(let o) = f else { return nil }
      return try? JSONDecoder().decode(ProfileField.self, from: StreamFrame.reencode(o))
    }
    let powers = (p["powers"]?.array ?? []).compactMap { x in x["text"]?.string.map { ProposalPower(kind: x["kind"]?.string ?? "other", text: $0) } }
    self.init(questionId: qid, name: name, extends: text("extends"), why: text("why"), holds: text("holds"), persona: text("persona"), values: values,
              place: text("place") ?? "project", project: text("project"), profile: row, fields: fields, powers: powers)
  }

  /// The would-be profile as a Team page reads it.
  public var detail: ProfileDetail { ProfileDetail(profile: profile, fields: fields, rev: "") }
  public var role: TeamRole { TeamRole.of(profile) }
  /// The places it can go, the agent's suggestion first is not implied: the project (when the run has one), then All projects.
  public var places: [String] { project == nil ? ["user"] : ["project", "user"] }
  /// "capcomd", "All projects".
  public func placeLabel(_ place: String) -> String { place == "project" ? (project ?? "This project") : "All projects" }
  /// The tools it may use (`tools.allowed`), as the summary says them after "allows".
  public var allows: [String] {
    let v = fields.first { $0.id == "tools.allowed" }?.listValues ?? []
    if !v.isEmpty { return v }
    guard case .some(.some(let raw)) = values["tools.allowed"], let d = raw.data(using: .utf8) else { return [] }
    return (try? JSONDecoder().decode([String].self, from: d)) ?? []
  }
  /// The settings toggle's one line ("Sonnet 5.5 · medium · Cloud · read-only · alone · 20 turns"), without the allowed
  /// tools (the card adds them in mono).
  public func summary(models: [String: String] = [:], places: [SandboxInfo] = []) -> String { TeamSummary.line(profile, detail: detail, models: models, places: places) }
}

/// What the user made of a proposal before deciding: its name, its rows' values, its persona, where it goes. Starts as
/// the proposal; the card's name field, SOUL.md and the Team draft page change it.
public struct ProposalDraft: Sendable, Hashable {
  public var name: String
  public var values: [String: String?]
  public var persona: String?
  public var place: String
  public init(_ p: ProfileProposal) { name = p.name; values = p.values; persona = p.persona; place = p.place }
  /// Anything differs from what the agent proposed (the place aside: choosing it isn't changing the profile).
  public func edited(from p: ProfileProposal) -> Bool { name != p.name || values != p.values || (persona ?? "") != (p.persona ?? "") }
  /// The value a row shows in the draft: one the user set, else the proposal's row.
  public func value(_ f: ProfileField) -> String? { values.keys.contains(f.id) ? values[f.id] ?? nil : f.value }
}

/// Where a decision from a card or the draft page stands.
public enum ProposalSend: Sendable, Hashable {
  case creating, declining
  /// The daemon refused it (the profile can't be written as it is, the name is taken): its sentence, under the card.
  case refused(String)
}

/// What became of a proposal (live: approval.decided, agent.answered; or the thread's record).
public enum ProposalOutcome: Sendable, Hashable {
  case created(name: String, place: String?, edited: Bool, atMs: Int)
  case declined(note: String?, atMs: Int)
  case withdrawn(atMs: Int)
  public var atMs: Int { switch self { case .created(_, _, _, let t), .declined(_, let t), .withdrawn(let t): t } }
}

/// The full card (ProfilePropose board 1): who proposes, the proposed bot, name and role, SOUL.md, the settings line,
/// For [project | All projects], what waits on it, and Decline · Edit in Team · Create.
public struct ProposalCardModel: Sendable, Hashable {
  public var approvalId: String
  public var runId: String
  public var askerId: String
  /// The asker's title (else its profile): "rate limit api".
  public var askerName: String
  /// Its profile, as the who line says it: "planner".
  public var askerProfile: String
  public var proposal: ProfileProposal
  public var draft: ProposalDraft
  public var send: ProposalSend?
  public init(approvalId: String, runId: String, askerId: String, askerName: String, askerProfile: String, proposal: ProfileProposal,
              draft: ProposalDraft? = nil, send: ProposalSend? = nil) {
    self.approvalId = approvalId; self.runId = runId; self.askerId = askerId; self.askerName = askerName; self.askerProfile = askerProfile
    self.proposal = proposal; self.draft = draft ?? ProposalDraft(proposal); self.send = send
  }
  /// "planner · proposes a profile".
  public var whoLine: String { "\(askerProfile) · proposes a profile" }
  /// Create is the default (primary, Return) only when it asks for nothing beyond its proposer.
  public var createIsDefault: Bool { proposal.powers.isEmpty }
  /// "More than rate limit api has:" — shown with the powers in amber.
  public var beyondLead: String { "More than \(askerName) has:" }
  public var busy: Bool { send == .creating || send == .declining }
  public var refusal: String? { if case .refused(let m)? = send { return m }; return nil }
}

/// A proposal in a thread (ProfilePropose board 2): the line "rate limit api proposed a profile: load-checker · needs
/// you [Review]" while it is open (in the root's thread the card itself, `forYou`), then the decided line: "load-checker
/// created · capcomd · 11:42 · Open", "created with your changes", or the muted "Declined · load-checker · “note”".
public struct ProposalLine: Sendable, Hashable {
  public enum State: Sendable, Hashable { case open, decided(ProposalOutcome) }
  public var questionId: String
  public var askerId: String
  public var askerName: String
  public var name: String
  public var project: String?
  public var state: State
  public var atMs: Int
  /// The card while it is open: Review opens it (a popover), or the root's thread draws it in the line's place.
  public var card: ProposalCardModel?
  public var forYou: Bool
  public init(questionId: String, askerId: String, askerName: String, name: String, project: String?, state: State, atMs: Int,
              card: ProposalCardModel?, forYou: Bool) {
    self.questionId = questionId; self.askerId = askerId; self.askerName = askerName; self.name = name; self.project = project
    self.state = state; self.atMs = atMs; self.card = card; self.forYou = forYou
  }
  public var isOpen: Bool { if case .open = state { return true }; return false }
  /// "proposed a profile: load-checker".
  public var asked: String { "proposed a profile: \(name)" }
  /// The decided line's words after the name: "created · capcomd", "created with your changes · All projects".
  public var createdWords: String? {
    guard case .decided(.created(_, let place, let edited, _)) = state else { return nil }
    let where_ = place.map { $0 == "project" ? (project ?? "this project") : "All projects" }
    return [edited ? "created with your changes" : "created", where_].compactMap { $0 }.joined(separator: " · ")
  }
  /// The created profile's name (the user may have renamed it).
  public var createdName: String? { if case .decided(.created(let n, _, _, _)) = state { return n }; return nil }
  /// "Declined · load-checker · “use security critic with k6 allowed”".
  public var declinedWords: String? {
    guard case .decided(.declined(let note, _)) = state else { return nil }
    let n = note.map { UntrustedText($0).firstLine }.flatMap { $0.isEmpty ? nil : "“\($0)”" }
    return (["Declined", name] + [n].compactMap { $0 }).joined(separator: " · ")
  }
  public var summary: String {
    switch state {
    case .open: "\(askerName) \(asked) · needs you"
    case .decided(.created(let n, _, _, _)): "\(n) \(createdWords ?? "created")"
    case .decided(.declined): declinedWords ?? "Declined"
    case .decided(.withdrawn): "Withdrawn · \(name)"
    }
  }
}

/// `POST /v1/approvals/{id}/decision` for a proposal: Create (`approve`, with `place` and the user's changes) or Decline
/// (`deny`, with the note).
public enum ProposalDecision: Sendable, Hashable {
  case create(place: String, name: String?, values: [String: String?]?, persona: String?)
  case decline(note: String?)
}
public enum ProposalDecideOutcome: Sendable, Hashable {
  /// 200: the decision (`profile` says where a created one went and whether it was edited).
  case decided(status: String, name: String?, place: String?, edited: Bool?)
  case alreadyDecided
  /// 422 (it can't be written as it is) or 409 (the name is taken): the daemon's sentence.
  case refused(String)
}
public protocol ProposalDeciding: Sendable {
  func decideProposal(approvalId: String, _ decision: ProposalDecision, idempotencyKey: String) async throws -> ProposalDecideOutcome
}

/// The decision's body, shared by the live adapter and the tests.
public enum ProposalWire {
  public static func body(_ d: ProposalDecision) throws -> Data {
    var o: [String: Any]
    switch d {
    case .decline(let note):
      o = ["decision": "deny"]
      if let note, !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { o["reason"] = note }
    case .create(let place, let name, let values, let persona):
      o = ["decision": "approve", "place": place]
      var p: [String: Any] = [:]
      if let name { p["name"] = name }
      if let values { p["values"] = values.mapValues { $0.map { $0 as Any } ?? NSNull() } }
      if let persona { p["persona"] = persona }
      if !p.isEmpty { o["profile"] = p }
    }
    return try JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])
  }
  /// A 200 body, or 409/422's.
  public static func outcome(status: Int, data: Data) -> ProposalDecideOutcome? {
    let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    switch status {
    case 200:
      let p = o?["profile"] as? [String: Any]
      return .decided(status: o?["status"] as? String ?? "approved", name: p?["name"] as? String, place: p?["place"] as? String, edited: p?["edited"] as? Bool)
    case 409 where (o?["code"] as? String) == "already_decided": return .alreadyDecided
    case 409, 422: return .refused((o?["message"] as? String) ?? "capcomd couldn't create it")
    default: return nil
    }
  }
}

extension CapcomdStore {
  /// The daemon has profile proposals: every proposal surface shows only then.
  public var proposalsSupported: Bool { capabilities.contains(Capability.profilesPropose) }

  /// A proposal's card, from its pending approval.
  public func proposalCard(approvalId: String) -> ProposalCardModel? {
    guard proposalsSupported, let ap = approvals[approvalId], let p = ap.proposal, let runId = ap.runId ?? ap.agentId.flatMap({ id in runs.values.first { $0.agents[id] != nil }?.id }),
          let askerId = ap.agentId else { return nil }
    let a = runs[runId]?.agents[askerId]
    return ProposalCardModel(approvalId: ap.id, runId: runId, askerId: askerId, askerName: a.map { $0.titleText ?? $0.displayName } ?? askerId,
                             askerProfile: a?.displayName ?? "agent", proposal: p, draft: proposalDrafts[ap.id], send: proposalSends[ap.id])
  }
  /// The pending proposal with this question id, as its card.
  public func proposalCard(questionId: String) -> ProposalCardModel? {
    approvals.values.first { $0.proposal?.questionId == questionId }.flatMap { proposalCard(approvalId: $0.id) }
  }
  /// The open proposal this agent made, as its card (its column's line opens it).
  public func proposalCard(runId: String, agentId: String) -> ProposalCardModel? {
    approvals.values.first { $0.kind == "profile" && $0.agentId == agentId && ($0.runId == nil || $0.runId == runId) }.flatMap { proposalCard(approvalId: $0.id) }
  }

  /// The card's draft changed (its name, a row, SOUL.md, the place).
  public func setProposalDraft(_ approvalId: String, _ f: (inout ProposalDraft) -> Void) {
    guard let p = approvals[approvalId]?.proposal else { return }
    var d = proposalDrafts[approvalId] ?? ProposalDraft(p)
    f(&d)
    guard d != proposalDrafts[approvalId] else { return }
    proposalDrafts[approvalId] = d
    if case .refused? = proposalSends[approvalId] { proposalSends[approvalId] = nil }
    changed()
  }

  /// Create (the draft as it is, where it says) or Decline (with the note). The card shows it on its way; a refusal stays
  /// under it with the card still open. Retries of the same decision reuse one Idempotency-Key.
  @discardableResult
  public func decideProposal(_ approvalId: String, _ decision: ProposalDecision) async -> ProposalDecideOutcome? {
    guard let decider = proposalDecider, let p = approvals[approvalId]?.proposal, !(proposalSends[approvalId] == .creating || proposalSends[approvalId] == .declining) else { return nil }
    let tag: String
    switch decision { case .create: tag = "create"; case .decline: tag = "decline" }
    let k = "\(approvalId)\u{1F}\(tag)"
    let key = proposalKeys[k] ?? makeKey()
    proposalKeys[k] = key
    proposalSends[approvalId] = tag == "create" ? .creating : .declining
    changed()
    let out: ProposalDecideOutcome?
    do { out = try await decider.decideProposal(approvalId: approvalId, decision, idempotencyKey: key) }
    catch is Unauthorized { unauthorized = true; out = nil; proposalSends[approvalId] = .refused("capcomd rejected the token") }
    catch { out = nil; proposalSends[approvalId] = .refused("Couldn't reach capcomd") }
    switch out {
    case .decided(let status, let name, let place, let edited)?:
      let now = Int(Date().timeIntervalSince1970 * 1000)
      if status == "denied" {
        if case .decline(let note) = decision { proposalOutcomes[p.questionId] = .declined(note: note, atMs: now) }
      } else {
        let d = proposalDrafts[approvalId] ?? ProposalDraft(p)
        proposalOutcomes[p.questionId] = .created(name: name ?? d.name, place: place ?? d.place, edited: edited ?? d.edited(from: p), atMs: now)
      }
      proposalSends[approvalId] = nil
      updateApproval(approvalId) { $0.decision = .decided(status: status, by: nil, alreadyDecided: false) }
    case .alreadyDecided?: proposalSends[approvalId] = nil
    case .refused(let m)?: proposalKeys[k] = nil; proposalSends[approvalId] = .refused(m)
    case nil: break
    }
    changed()
    return out
  }

  /// Create from the card or the draft page: the draft's changes go with it, only when there are any.
  public func createProposal(_ approvalId: String) async {
    guard let p = approvals[approvalId]?.proposal else { return }
    let d = proposalDrafts[approvalId] ?? ProposalDraft(p)
    let edited = d.edited(from: p)
    await decideProposal(approvalId, .create(place: d.place, name: d.name != p.name ? d.name : nil, values: edited && d.values != p.values ? d.values : nil,
                                             persona: edited && (d.persona ?? "") != (p.persona ?? "") ? d.persona : nil))
  }

  /// approval.decided for a proposal (by anyone, anywhere): what became of it, so every line turns at once.
  func noteProposalDecided(_ a: PendingApproval, _ d: [String: JSONValue], atMs: Int) {
    guard let p = a.proposal else { return }
    proposalSends[a.id] = nil; proposalDrafts[a.id] = nil
    switch d["status"]?.string {
    case "approved":
      let pr = d["profile"]
      proposalOutcomes[p.questionId] = .created(name: pr?["name"]?.string ?? p.name, place: pr?["place"]?.string, edited: pr?["edited"]?.bool ?? false, atMs: atMs)
    case "denied": proposalOutcomes[p.questionId] = .declined(note: d["reason"]?.string, atMs: atMs)
    case "withdrawn": proposalOutcomes[p.questionId] = .withdrawn(atMs: atMs)
    default: break
    }
  }

  /// agent.answered of kind profile: the same, from the asker's side.
  func noteProposalAnswered(_ d: [String: JSONValue], atMs: Int) {
    guard let qid = d["questionId"]?.string else { return }
    if d["answer"]?.string == "declined" { proposalOutcomes[qid] = .declined(note: d["note"]?.string, atMs: atMs); return }
    let pr = d["profile"]
    proposalOutcomes[qid] = .created(name: pr?["name"]?.string ?? d["proposal"]?["name"]?.string ?? "", place: pr?["place"]?.string, edited: pr?["edited"]?.bool ?? false, atMs: atMs)
  }

  /// A proposal's outcome from the thread's record (a `question` item of kind profile, decided).
  func recordedOutcome(_ q: CapcomdThread.Item.Question, fallbackMs: Int) -> ProposalOutcome? {
    let at = q.decidedAtMs ?? fallbackMs
    switch q.state {
    case .open: return nil
    case .withdrawn: return .withdrawn(atMs: at)
    case .answered:
      if q.answer == "declined" { return .declined(note: q.note, atMs: at) }
      return .created(name: q.proposal?.name ?? "", place: q.proposal?.place, edited: q.proposal?.edited ?? false, atMs: at)
    }
  }

  /// A proposal item (kind question, `question.kind` profile) in `agentId`'s thread, the asker's own or the root's: its
  /// line at the proposal's one state (what came live since wins over the record). In the run's root thread an open
  /// proposal is the card itself (`forYou`).
  func proposalLine(_ it: CapcomdThread.Item, _ q: CapcomdThread.Item.Question, agentId: String) -> ThreadItem? {
    guard proposalsSupported, let run = runs.values.first(where: { $0.agents[agentId] != nil }) else { return nil }
    let outcome = proposalOutcomes[q.questionId] ?? recordedOutcome(q, fallbackMs: it.atMs)
    let card = outcome == nil ? proposalCard(questionId: q.questionId) : nil
    // Open with no approval here (decided elsewhere and its record not read yet): nothing to Review, no line yet.
    if outcome == nil && card == nil { return nil }
    let asker = run.agents[q.asker]
    let name = q.proposal?.name ?? card?.proposal.name ?? ""
    let line = ProposalLine(questionId: q.questionId, askerId: q.asker, askerName: asker.map { $0.titleText ?? $0.displayName } ?? q.asker, name: name,
                            project: q.proposal?.project ?? card?.proposal.project, state: outcome.map { .decided($0) } ?? .open,
                            atMs: outcome?.atMs ?? it.atMs, card: card, forYou: outcome == nil && run.agents[agentId]?.parent == nil)
    // It stays where it reached this thread; the decided line carries the time it was decided.
    return ThreadItem(id: "p:\(it.id)", seq: it.seq, epochMs: it.atMs, kind: .proposal(line))
  }
}
