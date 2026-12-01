import XCTest
import Foundation
@testable import CapcomdStore
@testable import CapcomdLive
import CapcomdClient

/// The live adapter against the Bun mock's Connect boxd scenes (client/mock/connect.ts): the routes decode, the flow walks
/// from the tool missing to connected, and a daemon without them keeps the old card.
@MainActor
final class BoxdConnectLiveMockTests: XCTestCase {
  static let sock = NSTemporaryDirectory() + "capcomd-boxd-connect-\(getpid()).sock"
  var server: Process?
  var transport: UnixSocketTransport?

  func start(_ connect: String?, sandboxes: String = "machines", env extra: [String: String] = [:]) async throws -> LiveDaemonInfo {
    try? FileManager.default.removeItem(atPath: Self.sock)
    let p = Process()
    p.executableURL = BunPath.url
    p.arguments = [URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../client/mock/server.ts").standardized.path, Self.sock]
    var env: [String: String] = ["SOCK": Self.sock, "TOKEN": "test-token", "SETTINGS": "fresh", "SANDBOXES": sandboxes]
    if let connect { env["CONNECT"] = connect }
    p.environment = ProcessInfo.processInfo.environment.merging(env.merging(extra) { $1 }) { $1 }
    p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
    try p.run(); server = p
    for _ in 0..<100 where !FileManager.default.fileExists(atPath: Self.sock) { try await Task.sleep(for: .milliseconds(50)) }
    try await Task.sleep(for: .milliseconds(100))
    let t = UnixSocketTransport(socketPath: Self.sock, token: "test-token"); transport = t
    return LiveDaemonInfo(transport: t)
  }

  override func tearDown() async throws {
    try? await transport?.shutdown()
    server?.terminate(); server?.waitUntilExit()
    try? FileManager.default.removeItem(atPath: Self.sock)
  }

  func testEveryStateOfTheBoardDecodes() async throws {
    let orgs = [BoxdOrg(id: "org_acme", name: "Acme"), BoxdOrg(id: "org_side", name: "Side projects")]
    let connected = BoxdConnection(user: "marvin", org: "Acme", keyName: "capcomd-mbp", storedIn: .keychain)
    var want: [(String, BoxdConnectState)] = []
    want.append(("idle", .idle(cliInstalled: true, loggedIn: false)))
    want.append(("needs-install", .needsInstall))
    want.append(("installing", .installing))
    want.append(("waiting-for-signin", .waitingForSignIn(url: "https://app.boxd.sh/?session=mock")))
    want.append(("choose-org", .chooseOrg(orgs)))
    want.append(("making-key", .makingKey(keyName: "capcomd-mbp", org: "Acme")))
    want.append(("connected", .connected(connected)))
    for (scene, expected) in want {
      let info = try await start(scene)
      let state = try await info.boxdConnect()
      XCTAssertEqual(state, expected, scene)
      try? await transport?.shutdown(); transport = nil; server?.terminate(); server?.waitUntilExit(); server = nil
    }
    let info = try await start("failed")
    let state = try await info.boxdConnect()
    guard case .failed(let reason, let step) = state else { return XCTFail("\(state)") }
    XCTAssertEqual(step, "signin"); XCTAssertTrue(reason.contains("5 minutes"))
  }

  func testTheFlowWalksFromTheToolMissingToConnectedAndCloudComesUp() async throws {
    let info = try await start("needs-install", env: ["CONNECT_STEP_MS": "40"])
    let s = CapcomdStore(daemonInfo: info)
    var returned: [ComposerOrigin] = []
    s.onCloudReady = { returned.append($0) }
    s.boxdPollInterval = .milliseconds(10)
    await s.refreshSettings()
    XCTAssertTrue(s.boxdConnectSupported)
    XCTAssertEqual(s.boxdCard.stage, .needsInstall)
    XCTAssertEqual(s.runOptions.sandboxes.first { $0.name == "boxd" }?.available, false)
    _ = s.placeSwitchAction(.setUpCloud, from: .home)
    s.setBoxdCardVisible(true)
    await s.performBoxd(.installAndConnect)
    XCTAssertEqual(s.boxdCard.stage, .installing)
    // installing → waiting for the browser → the org pop-up (the mock has two) …
    for _ in 0..<300 where s.boxdFlow.state.map({ if case .chooseOrg = $0 { return false }; return true }) ?? true { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(s.boxdCard.stage, .chooseOrg); XCTAssertEqual(s.boxdCard.orgs.map(\.name), ["Acme", "Side projects"])
    s.pickBoxdOrg("org_side")
    await s.performBoxd(.continueWithOrg)
    // … making the key → connected, Cloud is picked and the composer returns.
    for _ in 0..<300 where returned.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(returned, [.home])
    XCTAssertEqual(s.boxdCard.stage, .connected); XCTAssertEqual(s.boxdCard.detail, "marvin · Side projects · key capcomd-mbp, kept in the Keychain")
    XCTAssertEqual(s.startSandbox?.name, "boxd")
    s.setBoxdCardVisible(false)
    await s.performBoxd(.disconnect)
    XCTAssertEqual(s.boxdCard.stage, .notConnected)
    await s.refreshRunOptions()
    XCTAssertEqual(s.runOptions.sandboxes.first { $0.name == "boxd" }?.available, false)
  }

  func testAFailureThenTryAgainGoesThrough() async throws {
    let info = try await start("idle", env: ["CONNECT_STEP_MS": "20", "CONNECT_ORGS": "1", "CONNECT_FAIL": "signin"])
    let s = CapcomdStore(daemonInfo: info)
    s.boxdPollInterval = .milliseconds(10)
    await s.refreshSettings()
    s.setBoxdCardVisible(true)
    await s.performBoxd(.connect)
    for _ in 0..<300 where s.boxdCard.stage != .failed { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(s.boxdCard.stage, .failed); XCTAssertEqual(s.boxdCard.title, "Could not sign in")
    await s.performBoxd(.tryAgain)
    for _ in 0..<300 where s.boxdCard.stage != .connected { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(s.boxdCard.stage, .connected)                                 // one org: no pop-up
    s.setBoxdCardVisible(false)
  }

  func testAKeyFromTheEnvironmentCantBeForgotten() async throws {
    let info = try await start("connected", env: ["CONNECT_STORED": "environment"])
    let s = CapcomdStore(daemonInfo: info)
    await s.refreshSettings()
    XCTAssertTrue(s.boxdCard.buttons.isEmpty); XCTAssertTrue(s.boxdCard.links.isEmpty)
    do { _ = try await info.disconnectBoxd(revoke: false); XCTFail("expected a refusal") }
    catch let BoxdConnectRefused.refused(message) { XCTAssertTrue(message.contains("environment")) }
  }

  func testThePastedKeyIsCheckedByTheDaemon() async throws {
    let info = try await start("idle")
    do { _ = try await info.saveBoxdKey("nope-nope"); XCTFail("expected a refusal") }
    catch let BoxdConnectRefused.refused(message) { XCTAssertTrue(message.contains("rejected")) }
    let state = try await info.saveBoxdKey("bxd_abc123")
    XCTAssertTrue(state.isConnected)
  }

  func testATokenWithoutConfigureIsRefusedWithItsReason() async throws {
    let info = try await start("idle", sandboxes: "noconfigure")
    // Every connect route needs the configure scope, the read too: the card falls back to the old key row.
    do { _ = try await info.boxdConnect(); XCTFail("expected forbidden") } catch BoxdConnectRefused.forbidden {}
    do { _ = try await info.startBoxdConnect(installCli: nil, org: nil); XCTFail("expected forbidden") } catch BoxdConnectRefused.forbidden {}
    let s = CapcomdStore(daemonInfo: info)
    await s.refreshSettings()
    XCTAssertTrue(s.capabilities.contains(Capability.sandboxesConnect)); XCTAssertFalse(s.boxdConnectSupported)
  }

  func testAPastedKeyHasNoNameAndAFailedRevokeKeepsTheKeyConnected() async throws {
    let info = try await start("idle", env: ["CONNECT_REVOKE_FAIL": "1"])
    let s = CapcomdStore(daemonInfo: info)
    await s.refreshSettings()
    await s.performBoxd(.saveKey, key: "bxd_abc12345")
    XCTAssertEqual(s.boxdCard.stage, .connected); XCTAssertEqual(s.boxdCard.detail, "Connected · key kept in the Keychain")
    XCTAssertTrue(s.boxdCard.links.isEmpty)                                       // no name to revoke
    do { _ = try await info.disconnectBoxd(revoke: true); XCTFail("expected a refusal") }
    catch let BoxdConnectRefused.refused(message) { XCTAssertTrue(message.contains("pasted")) }
  }

  func testAFailedRevokeIsA503WithItsReasonAndTheKeyStaysConnected() async throws {
    let made = try await start("connected", env: ["CONNECT_REVOKE_FAIL": "1"])
    let s = CapcomdStore(daemonInfo: made)
    await s.refreshSettings()
    XCTAssertEqual(s.boxdCard.links.map(\.title), ["Revoke the key in boxd"])
    await s.performBoxd(.revokeInBoxd)
    XCTAssertEqual(s.boxdCard.stage, .connected); XCTAssertTrue(s.boxdCard.detail?.contains("still connected") == true)
    let again = try await made.boxdConnect()
    XCTAssertTrue(again.isConnected)
  }

  func testADaemonWithoutTheRoutesKeepsTheOldCard() async throws {
    let info = try await start(nil)
    let s = CapcomdStore(daemonInfo: info)
    await s.refreshSettings()
    XCTAssertFalse(s.boxdConnectSupported); XCTAssertFalse(s.capabilities.contains(Capability.sandboxesConnect))
    do { _ = try await info.boxdConnect(); XCTFail("expected unsupported") } catch DetailUnavailable.unsupported {}
  }
}
