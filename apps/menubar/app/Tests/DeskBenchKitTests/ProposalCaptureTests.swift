import XCTest
@testable import CapcomdStore
import DeskBenchKit
#if canImport(SwiftUI) && os(macOS)
import AppKit
@testable import CapcomdDesk
import CapcomdUI
import SwiftUI
#endif

/// Profile proposals drawn as the window draws them (ProfilePropose.dc.html): the card (board 1) and with powers beyond
/// its proposer (board 5), the one line with Review (board 2: the asker's thread, its column's foot), the decided lines,
/// the root's pane with the card in its thread, and Edit in Team's draft page (board 4). With PANE_CAPTURE_DIR=<dir>
/// each is written to <dir>/<name>.png; without it they are drawn only (and their layout checked).
final class ProposalCaptureTests: XCTestCase {
  #if canImport(SwiftUI) && os(macOS)
  var dir: URL? {
    let d = ProcessInfo.processInfo.environment["PANE_CAPTURE_DIR"].map { URL(fileURLWithPath: $0) }
    if let d { try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
    return d
  }

  @MainActor func testDrawsTheCard() async throws {
    for (name, powers) in [("proposal-card", false), ("proposal-card-powers", true)] {
      let ps = await ProposalFixture.store(powers: powers)
      let m = DeskModel(store: ps)
      let card = try XCTUnwrap(m.store.proposalCard(approvalId: ProposalFixture.approvalId))
      XCTAssertEqual(card.createIsDefault, !powers)
      try QuestionCaptureTests.draw(AnyView(ProposalCard(card: card, focused: true).padding(.horizontal, 16)), model: m, width: 720, name: name, into: dir)
    }
  }

  @MainActor func testDrawsTheLineAndTheDecidedLines() async throws {
    // The worker proposed: its thread's line with Review, and its column's foot.
    let s = await ProposalFixture.store(asker: .child)
    let m = DeskModel(store: s)
    let line = try XCTUnwrap(s.threadEntries(agentId: "agt-w").compactMap { if case .event(let it) = $0, case .proposal(let l) = it.kind { return l }; return nil }.first)
    XCTAssertFalse(line.forYou)
    let host = ThreadHostBox(host: m)
    try QuestionCaptureTests.draw(AnyView(ProposalLineRow(runId: ProposalFixture.runId, agentId: "agt-w", line: line, proseWidth: nil).padding(.horizontal, 16)
      .environment(\.threadHost, host)), model: m, width: 560, name: "proposal-line", into: dir)
    // In Needs you the planner's own proposal is the line too (Review opens the card): one card per screen.
    let rs = await ProposalFixture.store(asker: .root)
    let rm = DeskModel(store: rs)
    let rl = try XCTUnwrap(rs.threadEntries(agentId: "agt-p").compactMap { if case .event(let it) = $0, case .proposal(let l) = it.kind { return l }; return nil }.first)
    XCTAssertTrue(rl.forYou)
    try QuestionCaptureTests.draw(AnyView(ProposalLineRow(runId: ProposalFixture.runId, agentId: "agt-p", line: rl, proseWidth: nil).padding(.horizontal, 16)
      .environment(\.needsReel, true).environment(\.threadHost, ThreadHostBox(host: rm))), model: rm, width: 432, name: "proposal-line-needs-you", into: dir)
    // Decided: created, created with your changes, declined.
    let decided: [(String, String)] = [
      ("proposal-created", ProposalFixture.item("agt-p", asker: "agt-p", state: "answered", answer: "created", place: "project", edited: false, decidedAt: "2026-11-27T11:42:00.000Z")),
      ("proposal-created-edited", ProposalFixture.item("agt-p", asker: "agt-p", state: "answered", answer: "created", place: "user", edited: true, decidedAt: "2026-11-27T11:42:00.000Z")),
      ("proposal-declined", ProposalFixture.item("agt-p", asker: "agt-p", state: "answered", answer: "declined", note: "use security critic with k6 allowed", decidedAt: "2026-11-27T11:42:00.000Z")),
    ]
    for (name, item) in decided {
      let ds = await ProposalFixture.store(pending: false, items: ["agt-p": [item]])
      let dm = DeskModel(store: ds)
      let l = try XCTUnwrap(ds.threadEntries(agentId: "agt-p").compactMap { if case .event(let it) = $0, case .proposal(let l) = it.kind { return l }; return nil }.first, name)
      try QuestionCaptureTests.draw(AnyView(ProposalLineRow(runId: ProposalFixture.runId, agentId: "agt-p", line: l, proseWidth: nil).padding(.horizontal, 16)
        .environment(\.threadHost, ThreadHostBox(host: dm))), model: dm, width: 560, name: name, into: dir)
    }
  }

  @MainActor func testDrawsThePanes() async throws {
    let s = await ProposalFixture.store(asker: .child, powers: false)
    let m = DeskModel(store: s)
    // The planner's pane: its words, then the card where the decision is owed.
    try QuestionCaptureTests.drawPane("agt-p", m, name: "proposal-root-pane", into: dir, size: CGSize(width: 760, height: 720))
    // The worker's pane: the line in its thread, the line over its box.
    try QuestionCaptureTests.drawPane("agt-w", m, name: "proposal-asker-pane", into: dir, size: CGSize(width: 760, height: 420))
  }

  @MainActor func testDrawsTheDraftPage() async throws {
    let s = await ProposalFixture.store()
    let m = DeskModel(store: s)
    let key = TeamKey.draft(ProposalFixture.approvalId)
    m.editProposalInTeam(ProposalFixture.approvalId)
    XCTAssertEqual(m.team.selectedKey, key)
    XCTAssertTrue(m.team.slice(key).soulOpen)
    XCTAssertEqual(m.team.slice(key).row?.name, "load-checker")
    // An edit on the page is the draft's, never a PUT.
    m.setProfile(key, ["limits.maxTurns": "30"])
    let deadline = Date().addingTimeInterval(2)
    while s.proposalDrafts[ProposalFixture.approvalId]?.values["limits.maxTurns"] != "30", Date() < deadline { try await Task.sleep(for: .milliseconds(20)) }
    XCTAssertEqual(s.proposalDrafts[ProposalFixture.approvalId]?.values["limits.maxTurns"] ?? nil, "30")
    let size = CGSize(width: 760, height: 640)
    let view = TeamPaneView(pane: TeamPane(id: 1, key: key), focused: true, split: false, expanded: false)
      .frame(width: size.width, height: size.height).environment(m).environment(\.colorScheme, .dark)
    let host = NSHostingView(rootView: view)
    let w = NSWindow(contentRect: CGRect(origin: CGPoint(x: -20_000, y: -20_000), size: size), styleMask: [.borderless], backing: .buffered, defer: false)
    w.appearance = NSAppearance(named: .darkAqua)
    host.frame = CGRect(origin: .zero, size: size)
    w.contentView = host
    for _ in 0..<8 { host.layoutSubtreeIfNeeded(); RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
    let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
    host.cacheDisplay(in: host.bounds, to: rep)
    if let dir { try rep.representation(using: .png, properties: [:])?.write(to: dir.appendingPathComponent("proposal-draft-page.png")) }
    w.contentView = nil
  }
  #endif
}
