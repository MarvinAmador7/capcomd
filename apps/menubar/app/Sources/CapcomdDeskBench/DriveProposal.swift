import AppKit
import SwiftUI
import CapcomdStore
import CapcomdDesk
import DeskBenchKit
import PerfLoopHost
import PerfLoopKit

/// Profile proposals (ProfilePropose.dc.html; capability profiles.propose) on the `proposal` fixture: the team fixture,
/// whose daemon has proposals. The open run's planner proposes load-checker (ProposalFixture's): its card in the
/// planner's thread, then Edit in Team opens the draft page and closing Team goes back, `opens` times. A row changed on
/// the draft page stays in the draft (no PUT).
@MainActor enum DriveProposal {
  static func review(_ run: HostRun) async throws {
    let d = try Desk(run)
    try await d.show()
    await d.rewind()
    try await DriveTeam.prepare(d)
    guard await run.wait(timeoutMs: 2000, { d.store.proposalsSupported }) else { throw DeskError("the proposal fixture's daemon didn't say it has profiles.propose") }
    guard let runId = d.world.runIds.first, let root = d.world.agents[runId]?.first else { throw DeskError("the proposal fixture has no run") }
    // The planner proposes: the approval, then its question item in its own thread.
    let approvalId = ProposalFixture.approvalId
    let e = ProposalFixture.requested(agentId: root, runId: runId, seq: d.nextSeq())
    d.store.receive(.event(e), scope: runId)
    d.store.followThreads(runId: runId, holder: "proposal-review")
    let item = ProposalFixture.item(root, asker: root, seq: d.nextSeq(), at: ISO8601DateFormatter().string(from: Date()))
    d.store.receive(.event(ProposalFixture.threadFrame(root, item, seq: d.nextSeq(), runId: runId)), scope: runId)
    await d.quiet(timeoutMs: 2000)
    let line = d.store.threadEntries(agentId: root).compactMap { if case .event(let it) = $0, case .proposal(let l) = it.kind { return l }; return nil }.first
    let card = line?.forYou == true && line?.card?.approvalId == approvalId && d.store.needsAsks().contains { $0.approval?.id == approvalId }

    let key = TeamKey.draft(approvalId)
    var opened = true, notes: [String] = []
    for i in 0..<run.int("opens", 4) {
      let t = run.now
      await run.step("edit#\(i)", until: {
        d.model.team.isOpen && d.model.team.selectedKey == key && d.bodies.contains { $0.view == "TeamPaneHead" && $0.id == key && $0.t >= t }
      }, ink: [DriveTeam.paneRegion(d)]) {
        d.model.editProposalInTeam(approvalId)
      }
      let s = d.model.team.slice(key)
      let ok = d.model.team.selectedKey == key && s.row?.name == "load-checker" && s.soulOpen && s.persona?.text == ProposalFixture.persona
      if !ok { notes.append("edit#\(i): selected \(d.model.team.selectedKey ?? "-"), name \(s.row?.name ?? "-"), soul \(s.soulOpen)") }
      opened = opened && ok
      let tc = run.now
      await run.step("back#\(i)", until: { !d.model.team.isOpen && d.bodies.contains { $0.view == "SidebarList" && $0.t >= tc } }) {
        d.model.closeTeam()
      }
    }
    // A row changed on the draft page stays in the draft: nothing is written to a profile's file.
    let puts = d.teamDaemon?.puts.count ?? 0
    d.model.editProposalInTeam(approvalId)
    await run.step("turns", until: { d.store.proposalDrafts[approvalId]?.values["limits.maxTurns"] == .some("30") && d.model.team.slice(key).detail?.field("limits.maxTurns")?.display == "30 turns" },
                   ink: [DriveTeam.paneRegion(d)]) {
      d.model.setProfile(key, ["limits.maxTurns": "30"])
    }
    let unsaved = (d.teamDaemon?.puts.count ?? 0) == puts && d.store.proposalDrafts[approvalId]?.values["limits.maxTurns"] == .some("30")
    await d.quiet(timeoutMs: 2000)
    run.regions([DriveTeam.listRegion(d), DriveTeam.paneRegion(d)])
    run.record([
      Check("card", card, card ? "the planner's thread has the card, Needs you the ask" : "line \(line.map { "\($0.state) forYou \($0.forYou)" } ?? "none")"),
      Check("draft", opened, opened ? "every Edit in Team showed the draft page with SOUL.md open" : notes.joined(separator: "; ")),
      Check("unsaved", unsaved, unsaved ? "the change stayed in the draft (no PUT)" : "PUTs \(d.teamDaemon?.puts.count ?? 0) (was \(puts))"),
    ])
  }
}
