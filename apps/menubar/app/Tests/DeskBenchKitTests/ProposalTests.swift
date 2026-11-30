import XCTest
import Foundation
@testable import CapcomdStore
import CapcomdThread
import DeskBenchKit

/// Profile proposals (capability profiles.propose; ProfilePropose.dc.html): the approval of kind profile read into its
/// card, the full card where the decision is owed (the root's thread), one line with Review everywhere else, the powers
/// beyond the proposer's (Create then not the default), the decided lines, the decision's body, and the gate.
@MainActor
final class ProposalTests: XCTestCase {
  final class FakeDecider: ApprovalDeciding, ProposalDeciding, @unchecked Sendable {
    var sent: [(ProposalDecision, String)] = []
    var answer: ProposalDecideOutcome = .decided(status: "approved", name: "load-checker", place: "project", edited: false)
    func decide(approvalId: String, decision: ApprovalDecision, idempotencyKey: String) async throws -> DecideOutcome { .decided(DecisionRecord(approvalId: approvalId, status: "approved")) }
    func decideProposal(approvalId: String, _ decision: ProposalDecision, idempotencyKey: String) async throws -> ProposalDecideOutcome {
      sent.append((decision, idempotencyKey)); return answer
    }
  }

  func proposals(_ s: CapcomdStore, _ agent: String) -> [ProposalLine] {
    s.threadEntries(agentId: agent).compactMap { if case .event(let it) = $0, case .proposal(let l) = it.kind { return l }; return nil }
  }

  func testTheApprovalIsReadIntoItsCard() async throws {
    let s = await ProposalFixture.store()
    let ap = try XCTUnwrap(s.approvals[ProposalFixture.approvalId])
    XCTAssertEqual(ap.kind, "profile")
    let p = try XCTUnwrap(ap.proposal)
    XCTAssertEqual(p.name, "load-checker")
    XCTAssertEqual(p.extends, "reviewer")
    XCTAssertEqual(p.holds?.plain, "run load tests")
    XCTAssertEqual(p.project, "capcomd")
    XCTAssertEqual(p.places, ["project", "user"])
    XCTAssertEqual(p.placeLabel("project"), "capcomd")
    XCTAssertEqual(p.placeLabel("user"), "All projects")
    XCTAssertEqual(p.role, .reviews)
    XCTAssertEqual(p.allows, ["Read", "Grep", "Bash(k6 run:*)"])
    XCTAssertEqual(p.fields.count, 12)
    XCTAssertTrue(p.powers.isEmpty)
    let card = try XCTUnwrap(s.proposalCard(approvalId: ProposalFixture.approvalId))
    XCTAssertEqual(card.askerName, "rate limit api")
    XCTAssertEqual(card.whoLine, "planner · proposes a profile")
    XCTAssertTrue(card.createIsDefault)
    XCTAssertEqual(card.draft.place, "project")
    // Owed to the user: in Needs you and the badge.
    XCTAssertTrue(ap.needsPerson)
    XCTAssertEqual(s.needsAsks().first?.approval?.id, ProposalFixture.approvalId)
    XCTAssertEqual(s.badgeCount, 1)
    // Not a question: no question card docks for it.
    XCTAssertNil(s.questionCard(runId: ProposalFixture.runId, agentId: "agt-p"))
  }

  func testNoProjectMeansOnlyAllProjects() async throws {
    let s = await ProposalFixture.store(project: nil)
    let p = try XCTUnwrap(s.approvals[ProposalFixture.approvalId]?.proposal)
    XCTAssertEqual(p.places, ["user"])
    XCTAssertEqual(p.place, "user")
  }

  func testPowersBeyondTheProposerTakeCreateOffTheDefault() async throws {
    let s = await ProposalFixture.store(powers: true)
    let card = try XCTUnwrap(s.proposalCard(approvalId: ProposalFixture.approvalId))
    XCTAssertEqual(card.proposal.powers.map(\.text), ["network to any host", "the DEPLOY_TOKEN secret"])
    XCTAssertEqual(card.proposal.powers.map(\.kind), ["network", "secret"])
    XCTAssertFalse(card.createIsDefault)
    XCTAssertEqual(card.beyondLead, "More than rate limit api has:")
  }

  func testTheCardIsOwedInTheRootsThreadAndALineEverywhereElse() async throws {
    // The planner proposed: its own thread has the card.
    let root = await ProposalFixture.store(asker: .root)
    let rl = try XCTUnwrap(proposals(root, "agt-p").first)
    XCTAssertTrue(rl.forYou)
    XCTAssertEqual(rl.card?.approvalId, ProposalFixture.approvalId)
    // A worker proposed: the planner's thread has the card, the worker's the line with Review.
    let child = await ProposalFixture.store(asker: .child)
    let pl = try XCTUnwrap(proposals(child, "agt-p").first)
    XCTAssertTrue(pl.forYou)
    XCTAssertEqual(pl.askerName, "load tests")
    let wl = try XCTUnwrap(proposals(child, "agt-w").first)
    XCTAssertFalse(wl.forYou)
    XCTAssertTrue(wl.isOpen)
    XCTAssertNotNil(wl.card)
    XCTAssertEqual(wl.summary, "load tests proposed a profile: load-checker · needs you")
    // Neither shows as a question line or an answered line.
    for a in ["agt-p", "agt-w"] {
      XCTAssertFalse(child.threadEntries(agentId: a).contains { if case .event(let it) = $0, case .question = it.kind { return true }; return false })
    }
  }

  func testAnOlderDaemonShowsNothing() async {
    let s = await ProposalFixture.store(capability: false)
    XCTAssertNil(s.proposalCard(approvalId: ProposalFixture.approvalId))
    XCTAssertTrue(proposals(s, "agt-p").isEmpty)
  }

  func testDecidedLinesFromTheRecord() async throws {
    let created = await ProposalFixture.store(pending: false, items: ["agt-p": [ProposalFixture.item("agt-p", asker: "agt-p", state: "answered", answer: "created", place: "project",
                                                                                                edited: false, decidedAt: "2026-11-27T11:42:00.000Z")]])
    let c = try XCTUnwrap(proposals(created, "agt-p").first)
    XCTAssertEqual(c.createdName, "load-checker")
    XCTAssertEqual(c.createdWords, "created · capcomd")
    XCTAssertNil(c.card)
    let changed = await ProposalFixture.store(pending: false, items: ["agt-p": [ProposalFixture.item("agt-p", asker: "agt-p", state: "answered", answer: "created", place: "user",
                                                                                                edited: true, decidedAt: "2026-11-27T11:42:00.000Z")]])
    XCTAssertEqual(try XCTUnwrap(proposals(changed, "agt-p").first).createdWords, "created with your changes · All projects")
    let declined = await ProposalFixture.store(pending: false, items: ["agt-p": [ProposalFixture.item("agt-p", asker: "agt-p", state: "answered", answer: "declined",
                                                                                                 note: "use security critic with k6 allowed", decidedAt: "2026-11-27T11:42:00.000Z")]])
    XCTAssertEqual(try XCTUnwrap(proposals(declined, "agt-p").first).declinedWords, "Declined · load-checker · “use security critic with k6 allowed”")
  }

  func testDecidedAnywhereEveryLineTurnsAtOnce() async throws {
    let s = await ProposalFixture.store(asker: .child)
    let frame = #"{"v":1,"id":"evt_run-pp_9","scope":"run-pp","seq":9,"entity":"agt-w","entitySeq":9,"type":"approval.decided","typeVersion":1,"durability":"durable","ts":"2026-11-27T11:42:00.000Z","epochMs":1795174920000,"projectId":"prj-pp","runId":"run-pp","agentId":"agt-w","text":"x","data":{"approvalId":"apr-pp1","status":"approved","decidedBy":{"clientId":"desk","principal":"desk"},"decidedAt":"2026-11-27T11:42:00.000Z","reason":null,"profile":{"name":"load-checker","place":"project","edited":false}}}"#
    s.receive(StreamFrame.parse(event: "approval.decided", data: frame), scope: "run-pp")
    XCTAssertNil(s.approvals[ProposalFixture.approvalId])
    for a in ["agt-p", "agt-w"] {
      let l = try XCTUnwrap(proposals(s, a).first, a)
      XCTAssertEqual(l.createdWords, "created · capcomd", a)
      XCTAssertFalse(l.forYou)
    }
  }

  func testCreateSendsThePlaceAndOnlyTheChanges() async throws {
    let d = FakeDecider()
    let s = await ProposalFixture.store(decider: d)
    s.setProposalDraft(ProposalFixture.approvalId) { $0.place = "user" }
    await s.createProposal(ProposalFixture.approvalId)
    guard case .create(let place, let name, let values, let persona)? = d.sent.first?.0 else { return XCTFail("no create") }
    XCTAssertEqual(place, "user")
    XCTAssertNil(name); XCTAssertNil(values); XCTAssertNil(persona)
    XCTAssertEqual(s.proposalOutcomes[ProposalFixture.questionId], .created(name: "load-checker", place: "project", edited: false, atMs: s.proposalOutcomes[ProposalFixture.questionId]!.atMs))

    let d2 = FakeDecider()
    d2.answer = .decided(status: "approved", name: "k6-checker", place: "project", edited: true)
    let s2 = await ProposalFixture.store(decider: d2)
    s2.setProposalDraft(ProposalFixture.approvalId) { $0.name = "k6-checker"; $0.values["limits.maxTurns"] = "30"; $0.persona = "You are k6-checker." }
    XCTAssertTrue(try XCTUnwrap(s2.proposalCard(approvalId: ProposalFixture.approvalId)).draft.edited(from: s2.approvals[ProposalFixture.approvalId]!.proposal!))
    await s2.createProposal(ProposalFixture.approvalId)
    guard case .create(_, let n2, let v2, let p2)? = d2.sent.first?.0 else { return XCTFail("no create") }
    XCTAssertEqual(n2, "k6-checker")
    XCTAssertEqual(v2?["limits.maxTurns"] ?? nil, "30")
    XCTAssertEqual(p2, "You are k6-checker.")
  }

  func testARefusalStaysUnderTheCard() async throws {
    let d = FakeDecider()
    d.answer = .refused("profile \"load-checker\" already exists")
    let s = await ProposalFixture.store(decider: d)
    await s.createProposal(ProposalFixture.approvalId)
    let card = try XCTUnwrap(s.proposalCard(approvalId: ProposalFixture.approvalId))
    XCTAssertEqual(card.refusal, "profile \"load-checker\" already exists")
    XCTAssertFalse(card.busy)
    // A change to the draft clears it.
    s.setProposalDraft(ProposalFixture.approvalId) { $0.name = "k6-checker" }
    XCTAssertNil(s.proposalCard(approvalId: ProposalFixture.approvalId)?.refusal)
  }

  func testDeclineSendsTheNote() async throws {
    let d = FakeDecider()
    d.answer = .decided(status: "denied", name: nil, place: nil, edited: nil)
    let s = await ProposalFixture.store(decider: d)
    await s.decideProposal(ProposalFixture.approvalId, .decline(note: "use security critic with k6 allowed"))
    XCTAssertEqual(d.sent.first?.0, .decline(note: "use security critic with k6 allowed"))
    guard case .declined(let note, _)? = s.proposalOutcomes[ProposalFixture.questionId] else { return XCTFail("not declined") }
    XCTAssertEqual(note, "use security critic with k6 allowed")
  }

  func testTheWireBodies() async throws {
    let create = try JSONSerialization.jsonObject(with: ProposalWire.body(.create(place: "project", name: "k6-checker", values: ["limits.maxTurns": "30", "sandbox.egress": nil], persona: nil))) as! [String: Any]
    XCTAssertEqual(create["decision"] as? String, "approve")
    XCTAssertEqual(create["place"] as? String, "project")
    let profile = create["profile"] as! [String: Any]
    XCTAssertEqual(profile["name"] as? String, "k6-checker")
    XCTAssertTrue((profile["values"] as! [String: Any])["sandbox.egress"] is NSNull)
    XCTAssertNil(profile["persona"])
    let plain = try JSONSerialization.jsonObject(with: ProposalWire.body(.create(place: "user", name: nil, values: nil, persona: nil))) as! [String: Any]
    XCTAssertNil(plain["profile"])
    let decline = try JSONSerialization.jsonObject(with: ProposalWire.body(.decline(note: "no"))) as! [String: Any]
    XCTAssertEqual(decline["decision"] as? String, "deny")
    XCTAssertEqual(decline["reason"] as? String, "no")
    XCTAssertEqual(ProposalWire.outcome(status: 200, data: Data(#"{"status":"approved","profile":{"name":"x","place":"user","edited":true}}"#.utf8)),
                   .decided(status: "approved", name: "x", place: "user", edited: true))
    XCTAssertEqual(ProposalWire.outcome(status: 422, data: Data(#"{"code":"invalid","message":"limits.maxTurns: must be a number","field":"limits.maxTurns"}"#.utf8)),
                   .refused("limits.maxTurns: must be a number"))
    XCTAssertEqual(ProposalWire.outcome(status: 409, data: Data(#"{"code":"already_decided","message":"approval already decided"}"#.utf8)), .alreadyDecided)
  }

  func testTheDraftPageFollowsTheDraft() async throws {
    let s = await ProposalFixture.store()
    let key = TeamKey.draft(ProposalFixture.approvalId)
    XCTAssertTrue(s.team.syncDraft(key))
    XCTAssertEqual(s.team.rows[key]?.name, "load-checker")
    XCTAssertEqual(s.team.personas[key]?.text, ProposalFixture.persona)
    XCTAssertTrue(s.team.editable(for: key))
    XCTAssertFalse(s.team.canStart(key))
    s.setProposalDraft(ProposalFixture.approvalId) { $0.values["limits.maxTurns"] = "30"; $0.name = "k6-checker" }
    s.team.syncDraft(key)
    XCTAssertEqual(s.team.details[key]?.field("limits.maxTurns")?.display, "30 turns")
    XCTAssertEqual(s.team.rows[key]?.name, "k6-checker")
    // Decided elsewhere: the draft is gone.
    let frame = #"{"v":1,"id":"evt_run-pp_9","scope":"run-pp","seq":9,"entity":"agt-p","entitySeq":9,"type":"approval.decided","typeVersion":1,"durability":"durable","ts":"2026-11-27T11:42:00.000Z","epochMs":1795174920000,"projectId":"prj-pp","runId":"run-pp","agentId":"agt-p","text":"x","data":{"approvalId":"apr-pp1","status":"denied","decidedBy":null,"decidedAt":"2026-11-27T11:42:00.000Z","reason":"no"}}"#
    s.receive(StreamFrame.parse(event: "approval.decided", data: frame), scope: "run-pp")
    XCTAssertFalse(s.team.syncDraft(key))
  }
}
