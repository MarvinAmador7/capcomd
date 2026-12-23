import Foundation
import XCTest
@testable import CapcomdStore

final class RunWorkTests: XCTestCase {
  func testSectionsFollowDaemonCapabilities() {
    XCTAssertEqual(WorkSection.available([]), [])
    XCTAssertEqual(WorkSection.available(["evidence"]), [.evidence])
    XCTAssertEqual(WorkSection.available(["runs.board"]), [.tasks, .decisions])
    XCTAssertEqual(WorkSection.available(["runs.board", "evidence"]), [.tasks, .decisions, .evidence])
  }

  func testBoardKeepsOutcomeRevisionBlockersAndDecisionAge() throws {
    let data = Data(#"""
    {"tasks":[{"taskId":"wrk-mac","title":"Test","status":"claimed","owner":"driver","holder":null,
    "next":["resolve"],"blockedBy":[],"decisions":{"count":2,"oldestAt":null,"outcomes":1},
    "outcomes":[{"id":"ui","state":"waiting","revision":3,"blockers":["wrk-api.response"]}]}],"cursor":42,"more":true}
    """#.utf8)
    let page = try JSONDecoder().decode(WorkPage.self, from: data)
    XCTAssertTrue(page.more)
    XCTAssertEqual(page.cursor, 42)
    let task = try XCTUnwrap(page.tasks.first)
    XCTAssertEqual(task.decisions?.count, 2)
    XCTAssertNil(task.decisions?.oldestAt)
    XCTAssertEqual(task.outcomes.first?.revision, 3)
    XCTAssertEqual(task.outcomes.first?.blockers, ["wrk-api.response"])
  }

  func testExhibitsAreNeverPassingChecks() throws {
    let data = Data(#"""
    {"next":"evd-123","records":[
      {"evidenceId":"a","summary":"agent report","origin":"agent","outcome":"pass"},
      {"evidenceId":"b","summary":"lint","origin":"runner","outcome":"fail"},
      {"evidenceId":"c","summary":"tests","origin":"runner","outcome":"inconclusive","cause":"timeout"},
      {"evidenceId":"d","summary":"unknown","origin":"runner","outcome":"new"}
    ]}
    """#.utf8)
    let page = try JSONDecoder().decode(EvidencePage.self, from: data)
    XCTAssertEqual(page.records.map(\.result), ["Exhibit", "Failed", "Inconclusive", "Unknown"])
    XCTAssertEqual(page.next, "evd-123")
  }

  @MainActor
  func testRecoveryEventsRecheckHealthAndRefreshOptionsWhenReady() async {
    let daemon = FakeSettingsDaemon()
    let store = CapcomdStore(daemonInfo: daemon)
    defer { store.stop() }
    await store.refreshDaemonInfo()
    func event(_ type: String, _ seq: Int) {
      store.receive(.event(Envelope(id: "wake-\(seq)", scope: "daemon", seq: seq, entity: "engine", type: type,
                                    epochMs: seq, projectId: nil, runId: nil, agentId: nil, data: [:])), scope: "daemon")
    }
    daemon.recovery = "resuming after sleep"
    event("daemon.resumed", 1)
    for _ in 0..<100 where store.recovery == nil { await Task.yield() }
    XCTAssertEqual(store.recovery, daemon.recovery)
    daemon.recovery = nil
    daemon.options = settingsOptions()
    event("engine.ready", 2)
    await store.recoveryCheck?.value
    XCTAssertNil(store.recovery)
    XCTAssertEqual(store.runOptions.drivers.count, daemon.options.drivers.count)
    event("engine.restarted", 3) // replayed after recovery
    await store.recoveryCheck?.value
    XCTAssertNil(store.recovery)
  }

  func testRecoveryIsOptionalAndPlainText() {
    XCTAssertNil(SettingsWire.health(Data("{}".utf8)).recovery)
    XCTAssertNil(SettingsWire.health(Data(#"{"recovery":null}"#.utf8)).recovery)
    let health = SettingsWire.health(Data(#"{"recovery":{"phase":"resuming","text":"resuming after sleep\u202e\nnext"}}"#.utf8))
    XCTAssertEqual(health.recovery, "resuming after sleep")
  }
}
