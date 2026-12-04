import XCTest
import Foundation
@testable import CapcomdStore
@testable import CapcomdLive
import CapcomdClient

/// A run start through the live starter against the UI mock (client/mock/scenarios.ts: START_DELAY_MS answers late,
/// START_ERROR answers 500): each way a start can end without a run is told apart, as the composer needs it.
@MainActor
final class StartLiveMockTests: XCTestCase {
  static let sock = NSTemporaryDirectory() + "capcomd-start-\(getpid()).sock"
  var server: Process?
  var transport: UnixSocketTransport?

  func serve(_ env: [String: String] = [:]) async throws -> UnixSocketTransport {
    try? FileManager.default.removeItem(atPath: Self.sock)
    let p = Process()
    p.executableURL = BunPath.url
    p.arguments = [URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../client/mock/scenarios.ts").standardized.path, Self.sock]
    p.environment = ProcessInfo.processInfo.environment.merging(["SCENARIO": "panel", "TOKEN": "test-token"].merging(env) { $1 }) { $1 }
    p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
    try p.run(); server = p
    for _ in 0..<100 where !FileManager.default.fileExists(atPath: Self.sock) { try await Task.sleep(for: .milliseconds(50)) }
    try await Task.sleep(for: .milliseconds(100))
    let t = UnixSocketTransport(socketPath: Self.sock, token: "test-token"); transport = t
    return t
  }
  override func tearDown() async throws {
    try? await transport?.shutdown()
    server?.terminate(); server?.waitUntilExit()
    try? FileManager.default.removeItem(atPath: Self.sock)
  }

  func testAFastStartReturnsTheRun() async throws {
    let starter = LiveStarter(transport: try await serve())
    let id = try await starter.start(goal: "Ship it", choice: RunChoice(), idempotencyKey: "key-12345678")
    XCTAssertTrue(id.hasPrefix("run-new"))
  }

  /// No answer in time: the request is out, so the run may still start (never the "couldn't reach" wording), and the
  /// store keeps the key so asking again replays it.
  func testASlowStartIsUnconfirmedNotUnreachable() async throws {
    let starter = LiveStarter(transport: try await serve(["START_DELAY_MS": "3000"]), answerTimeout: 0.4)
    do { _ = try await starter.start(goal: "Ship it", choice: RunChoice(), idempotencyKey: "key-12345678"); XCTFail("should time out") }
    catch { XCTAssertEqual(error as? StartTransportFailure, .timedOut) }
    let store = CapcomdStore(starter: starter, makeKey: { "key-12345678" })
    let state = await store.startRun(goal: "Ship it")
    XCTAssertEqual(state, .unconfirmed(StartProgress.timedOut))
    XCTAssertNotNil(store.pendingStartKey)
  }

  /// A 500 is capcomd's own failure: its sentence, not "couldn't reach".
  func testCapcomdsOwnFailureSaysWhy() async throws {
    let starter = LiveStarter(transport: try await serve(["START_ERROR": "capcomd run did not start the run within 60s"]))
    let store = CapcomdStore(starter: starter)
    let state = await store.startRun(goal: "Ship it")
    XCTAssertEqual(state, .failed("capcomd couldn't start the run: capcomd run did not start the run within 60s"))
    XCTAssertNil(store.pendingStartKey)
  }

  /// Nothing listening: the request never got there, and this is the one case that says "couldn't reach".
  func testNothingListeningIsUnreachable() async throws {
    let t = UnixSocketTransport(socketPath: NSTemporaryDirectory() + "capcomd-start-none-\(getpid()).sock", token: "t"); transport = t
    let store = CapcomdStore(starter: LiveStarter(transport: t))
    let state = await store.startRun(goal: "Ship it")
    XCTAssertEqual(state, .failed("Couldn't reach capcomd"))
  }
}
