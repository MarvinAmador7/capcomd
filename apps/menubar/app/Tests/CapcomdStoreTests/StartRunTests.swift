import XCTest
@testable import CapcomdStore

final class FakeStarter: RunStarting, @unchecked Sendable {
  var outcomes: [Result<String, Error>] = []
  var calls: [(goal: String, repo: String?, driver: String?, sandbox: String?, effort: String?, key: String)] = []
  func start(goal: String, choice c: RunChoice, idempotencyKey: String) async throws -> String {
    calls.append((goal, c.repo, c.driver, c.sandbox, c.effort, idempotencyKey)); return try outcomes.removeFirst().get()
  }
}

@MainActor
final class StartRunTests: XCTestCase {
  func testStartTrimsGoalAndReportsTheRun() async {
    let f = FakeStarter(); f.outcomes = [.success("run-new1")]
    let s = CapcomdStore(starter: f, makeKey: { "key-1" })
    let r = await s.startRun(goal: "  Backfill addriva_id\n")
    XCTAssertEqual(r, .started(runId: "run-new1"))
    XCTAssertEqual(f.calls.first?.goal, "Backfill addriva_id")
    let empty = await s.startRun(goal: "   ")
    XCTAssertEqual(empty, .idle); XCTAssertEqual(f.calls.count, 1)        // nothing sent for a blank goal
  }

  func testNoDefaultRepositoryAsksForOne() async {
    let f = FakeStarter(); f.outcomes = [.failure(StartRefused("repo is required: …", needsRepo: true)), .success("run-2")]
    var n = 0
    let s = CapcomdStore(starter: f, makeKey: { n += 1; return "key-\(n)" })
    let first = await s.startRun(goal: "Ship it")
    guard case .needsRepo = first else { return XCTFail("expected needsRepo, got \(first)") }
    let second = await s.startRun(goal: "Ship it", repo: "/src/matchkey")
    XCTAssertEqual(second, .started(runId: "run-2"))
    XCTAssertEqual(f.calls.map(\.repo), [nil, "/src/matchkey"])
  }

  func testATransportFailureRetriesWithTheSameKey() async {
    struct Down: Error {}
    let f = FakeStarter(); f.outcomes = [.failure(Down()), .success("run-3")]
    var n = 0
    let s = CapcomdStore(starter: f, makeKey: { n += 1; return "key-\(n)" })
    let failed = await s.startRun(goal: "Ship it")
    XCTAssertEqual(failed, .failed("Couldn't reach capcomd"))
    _ = await s.startRun(goal: "Ship it")
    XCTAssertEqual(f.calls.map(\.key), ["key-1", "key-1"])               // a lost response can't start it twice
    f.outcomes = [.success("run-4")]
    _ = await s.startRun(goal: "Something else")
    XCTAssertEqual(f.calls.last?.key, "key-2")                           // a new goal is a new request
  }

  /// Told apart: capcomd never got the request (the old wording, and only here), capcomd has it and didn't answer in time
  /// (the run may still start: never "failed"), the connection dropped after it was sent, and capcomd's own 5xx.
  func testErrorsAreToldApart() async {
    let f = FakeStarter()
    f.outcomes = [.failure(StartTransportFailure.unreachable), .failure(StartTransportFailure.timedOut),
                  .failure(StartTransportFailure.connectionLost), .failure(StartFailed("capcomd run did not start the run within 60s"))]
    var n = 0
    let s = CapcomdStore(starter: f, makeKey: { n += 1; return "key-\(n)" })
    let unreachable = await s.startRun(goal: "Ship it")
    XCTAssertEqual(unreachable, .failed("Couldn't reach capcomd"))
    let slow = await s.startRun(goal: "Ship it")
    XCTAssertEqual(slow, .unconfirmed(StartProgress.timedOut))
    XCTAssertTrue(StartProgress.timedOut.contains("may still start"))
    XCTAssertFalse(StartProgress.timedOut.lowercased().contains("fail"))
    let dropped = await s.startRun(goal: "Ship it")
    XCTAssertEqual(dropped, .unconfirmed(StartProgress.connectionLost))
    XCTAssertTrue(StartProgress.connectionLost.contains("may have started"))
    XCTAssertEqual(f.calls.map(\.key), ["key-1", "key-1", "key-1"])   // each ask replays the same start
    let refused = await s.startRun(goal: "Ship it")
    XCTAssertEqual(refused, .failed("capcomd couldn't start the run: capcomd run did not start the run within 60s"))
    f.outcomes = [.success("run-ok")]
    _ = await s.startRun(goal: "Ship it")
    XCTAssertEqual(f.calls.last?.key, "key-2")   // a 5xx is an answer: the next ask is a new start
  }

  /// A start that timed out but whose run the list already has is a started run, not a question.
  func testATimedOutStartWhoseRunIsListedIsStarted() async {
    let f = FakeStarter(); f.outcomes = [.failure(StartTransportFailure.timedOut)]
    let s = CapcomdStore(starter: f, makeKey: { "key-1" })
    let now = Int(Date().timeIntervalSince1970 * 1000)
    // Another run with the same goal, from before this start, doesn't count.
    created(s, "run-old", goal: "Ship it", at: now - 3_600_000)
    let first = await s.startRun(goal: "Ship it")
    XCTAssertEqual(first, .unconfirmed(StartProgress.timedOut))
    XCTAssertNil(s.startedRun(matching: "Ship it", since: s.startBeganAt!))
    f.outcomes = [.failure(StartTransportFailure.timedOut)]
    created(s, "run-new", goal: "  Ship it ", at: now + 500)
    let second = await s.startRun(goal: "Ship it")
    XCTAssertEqual(second, .started(runId: "run-new"))
  }

  var seq = 0
  func created(_ s: CapcomdStore, _ run: String, goal: String, at: Int) {
    seq += 1
    s.receive(.event(Envelope(id: "e\(seq)", scope: run, seq: seq, entity: run, type: "run.created", epochMs: at, projectId: "prj-\(run)",
                              runId: run, agentId: nil, data: ["goal": .string(goal)])), scope: run)
  }

  func testTheStartKnowsWhenItBeganAndWhatToSay() async {
    let f = FakeStarter(); f.outcomes = [.success("run-1")]
    let s = CapcomdStore(starter: f)
    XCTAssertNil(s.startBeganAt)
    let before = Date()
    _ = await s.startRun(goal: "Ship it")
    XCTAssertNotNil(s.startBeganAt); XCTAssertGreaterThanOrEqual(s.startBeganAt!, before)
    XCTAssertEqual(StartProgress.title, "Starting your run…")
    XCTAssertNil(StartProgress.detail(elapsed: 1))
    XCTAssertTrue(StartProgress.detail(elapsed: 5)?.hasPrefix("Still starting") == true)
    XCTAssertTrue(StartProgress.detail(elapsed: 25)?.hasPrefix("This is taking longer") == true)
    XCTAssertEqual(StartProgress.opening, "Run started. Opening it…")
    XCTAssertNil(StartProgress.openingDetail(elapsed: 5))
    XCTAssertNotNil(StartProgress.openingDetail(elapsed: 16))
  }

  func testOlderDaemonSaysSo() async {
    let f = FakeStarter(); f.outcomes = [.failure(DetailUnavailable.unsupported)]
    let s = CapcomdStore(starter: f)
    let r = await s.startRun(goal: "Ship it")
    XCTAssertEqual(r, .failed("This capcomd can't start runs from here yet"))
  }

  /// The driver and sandbox ride along, and a retry after a transport failure reuses the key only for the same choice.
  func testDriverIsSentAndPartOfTheRetryKey() async {
    let f = FakeStarter(); f.outcomes = [.failure(URLError(.timedOut)), .success("run-a"), .success("run-b")]
    var n = 0
    let s = CapcomdStore(starter: f, makeKey: { n += 1; return "key-\(n)" })
    _ = await s.startRun(goal: "Ship it", driver: "codex")
    _ = await s.startRun(goal: "Ship it", driver: "codex")
    XCTAssertEqual(f.calls.map(\.driver), ["codex", "codex"])
    XCTAssertEqual(f.calls.map(\.key), ["key-1", "key-1"])      // same submission: replayed, not started twice
    _ = await s.startRun(goal: "Ship it", driver: "claude", sandbox: "boxd", effort: "high")
    XCTAssertEqual(f.calls.last?.driver, "claude"); XCTAssertEqual(f.calls.last?.sandbox, "boxd"); XCTAssertEqual(f.calls.last?.effort, "high")
    XCTAssertEqual(f.calls.last?.key, "key-2")
  }
}
