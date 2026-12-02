import XCTest
@testable import CapcomdStore

/// The app's token file (TokenFile) and the one shared load (TokenReader). Each test has its own temporary directory,
/// removed in teardown.
final class TokenFileTests: XCTestCase {
  private var root: URL!

  override func setUpWithError() throws {
    root = FileManager.default.temporaryDirectory.appendingPathComponent("capcomd-tokenfile-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  }
  override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root) }

  private func mode(_ path: String) throws -> Int {
    (try FileManager.default.attributesOfItem(atPath: path)[.posixPermissions] as? NSNumber)?.intValue ?? -1
  }

  // MARK: the file

  func testSavingMakesTheFile0600InADirectory0700() throws {
    let dir = root.appendingPathComponent("home").path
    let file = TokenFile(path: dir + "/app-token")
    XCTAssertTrue(file.save("cct-client.a.b"))
    XCTAssertEqual(try mode(file.path), 0o600)
    XCTAssertEqual(try mode(dir), 0o700)
    XCTAssertEqual(file.read(), "cct-client.a.b")
  }

  func testTheModeIsSetEvenUnderAnOpenUmask() throws {
    let old = umask(0)
    defer { umask(old) }
    let file = TokenFile(path: root.path + "/home/app-token")
    XCTAssertTrue(file.save("t"))
    XCTAssertEqual(try mode(file.path), 0o600)
  }

  func testSavingReplacesTheTokenAtomicallyAndLeavesNoTemporaryFile() throws {
    let file = TokenFile(path: root.path + "/app-token")
    XCTAssertTrue(file.save("old"))
    let inode = try FileManager.default.attributesOfItem(atPath: file.path)[.systemFileNumber] as? NSNumber
    XCTAssertTrue(file.save("new"))
    XCTAssertEqual(file.read(), "new")
    XCTAssertEqual(try mode(file.path), 0o600)
    // A rename, not a rewrite in place: the path now names another file, so a reader never sees half a token.
    XCTAssertNotEqual(try FileManager.default.attributesOfItem(atPath: file.path)[.systemFileNumber] as? NSNumber, inode)
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path), ["app-token"])
  }

  func testAFailedSaveKeepsTheOldToken() throws {
    let file = TokenFile(path: root.path + "/app-token")
    XCTAssertTrue(file.save("old"))
    try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: root.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: root.path) }
    if getuid() != 0 { XCTAssertFalse(file.save("new")) }
    XCTAssertEqual(file.read(), "old")
  }

  func testAMissingOrEmptyFileIsNoToken() throws {
    let file = TokenFile(path: root.path + "/app-token")
    XCTAssertNil(file.read())
    FileManager.default.createFile(atPath: file.path, contents: Data("  \n".utf8))
    XCTAssertNil(file.read())
  }

  func testAFileEndingInANewlineReadsWithoutIt() throws {
    let file = TokenFile(path: root.path + "/app-token")
    FileManager.default.createFile(atPath: file.path, contents: Data("tok\n".utf8))
    XCTAssertEqual(file.read(), "tok")
  }

  func testForgetDeletesTheFileAndIsFineWithNone() throws {
    let file = TokenFile(path: root.path + "/app-token")
    XCTAssertTrue(file.save("t"))
    XCTAssertTrue(file.forget())
    XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
    XCTAssertNil(file.read())
    XCTAssertTrue(file.forget(), "nothing to delete is still none left")
  }

  func testThePathFollowsCapcomdHome() {
    let home = "/Users/someone"
    XCTAssertEqual(TokenFile.defaultPath(environment: [:], home: home), "/Users/someone/.capcomd/app-token")
    XCTAssertEqual(TokenFile.defaultPath(environment: ["CAPCOMD_HOME": ""], home: home), "/Users/someone/.capcomd/app-token")
    XCTAssertEqual(TokenFile.defaultPath(environment: ["CAPCOMD_HOME": "/tmp/h"], home: home), "/tmp/h/app-token")
    XCTAssertEqual(TokenFile.defaultPath(environment: ["CAPCOMD_HOME": "~/dev/home/"], home: home), "/Users/someone/dev/home/app-token")
  }

  func testTheTokenPathDefaultComesBeforeCapcomdHome() throws {
    let home = "/Users/someone"
    XCTAssertEqual(TokenFile.defaultPath(environment: ["CAPCOMD_HOME": "/tmp/h"], defaults: "/tmp/test-copy/tok", home: home), "/tmp/test-copy/tok")
    XCTAssertEqual(TokenFile.defaultPath(environment: [:], defaults: "~/x/tok", home: home), "/Users/someone/x/tok")
    XCTAssertEqual(TokenFile.defaultPath(environment: ["CAPCOMD_HOME": "/tmp/h"], defaults: "", home: home), "/tmp/h/app-token", "an empty default is no default")
    XCTAssertEqual(TokenFile.defaultPath(environment: [:], defaults: nil, home: home), "/Users/someone/.capcomd/app-token")
  }

  /// A test copy of the app (-capcomd.tokenPath) reads, writes and forgets its own file, and the real one, here a stand-in
  /// in a fake home, is never touched.
  func testTheTokenPathOverrideIsHonouredAndTheRealFileIsUntouched() async throws {
    let home = root.appendingPathComponent("home").path
    let real = TokenFile(path: TokenFile.defaultPath(environment: [:], home: home))
    XCTAssertTrue(real.save("owner-token"))
    let realBefore = try FileManager.default.contentsOfDirectory(atPath: home + "/.capcomd")

    let override = root.appendingPathComponent("copy/sub/tok").path   // its parent doesn't exist yet
    let path = TokenFile.defaultPath(environment: ["CAPCOMD_HOME": home + "/.capcomd"], defaults: override, home: home)
    XCTAssertEqual(path, override)
    let reader = TokenReader(store: TokenFile(path: path))
    var r = await reader.resolve()
    XCTAssertEqual(r, TokenSourceResult.none, "the real token is not read")
    let saved = await reader.save("test-token")
    XCTAssertTrue(saved)
    XCTAssertEqual(try mode(override), 0o600)
    XCTAssertEqual(try mode((override as NSString).deletingLastPathComponent), 0o700)
    r = await reader.resolve()
    XCTAssertEqual(r, .saved("test-token"))
    let forgotten = await reader.forget()
    XCTAssertTrue(forgotten)
    XCTAssertFalse(FileManager.default.fileExists(atPath: override))

    XCTAssertEqual(real.read(), "owner-token")
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: home + "/.capcomd"), realBefore)
  }

  func testTheEnvironmentTokenComesBeforeTheTokenPathDefault() async {
    let reader = TokenReader(store: FakeStore("from-file"), environment: ["CAPCOMD_TOKEN": "dev"])
    let r = await reader.resolve()
    XCTAssertEqual(r, .environment("dev"))
  }

  // MARK: the shared load

  /// A token store that takes `delay` to answer and logs what happens to it.
  private final class FakeStore: TokenStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var log: [String] = []
    private var value: String?
    let delay: TimeInterval
    init(_ value: String?, delay: TimeInterval = 0.1) { self.value = value; self.delay = delay }
    var events: [String] { lock.lock(); defer { lock.unlock() }; return log }
    private func note(_ e: String) { lock.lock(); log.append(e); lock.unlock() }
    func read() -> String? {
      note("read:start"); Thread.sleep(forTimeInterval: delay); note("read:end")
      lock.lock(); defer { lock.unlock() }; return value
    }
    func save(_ token: String) -> Bool { note("save"); lock.lock(); value = token; lock.unlock(); return true }
    func forget() -> Bool { note("forget"); lock.lock(); value = nil; lock.unlock(); return true }
    var reads: Int { events.filter { $0 == "read:start" }.count }
  }

  func testTheWindowThePanelAndSettingsAskingTogetherMakeOneLoad() async {
    let store = FakeStore("tok")
    let reader = TokenReader(store: store)
    async let window = reader.resolve()
    async let panel = reader.resolve()
    async let settings = reader.resolve()
    let all = await [window, panel, settings]
    XCTAssertEqual(all, [.saved("tok"), .saved("tok"), .saved("tok")])
    XCTAssertEqual(store.events, ["read:start", "read:end"])
    let loads = await reader.loads
    XCTAssertEqual(loads, 1)
  }

  func testALaterAskLoadsAgainSoAnotherCopysPairingIsSeen() async {
    let store = FakeStore("old", delay: 0)
    let reader = TokenReader(store: store)
    let first = await reader.resolve()
    XCTAssertEqual(first, .saved("old"))
    _ = store.save("new")
    let second = await reader.resolve()
    XCTAssertEqual(second, .saved("new"))
  }

  func testTheEnvironmentTokenComesBeforeTheFile() async {
    let store = FakeStore("saved")
    let reader = TokenReader(store: store, environment: ["CAPCOMD_TOKEN": "dev"])
    XCTAssertEqual(reader.environmentToken, "dev")
    let r = await reader.resolve()
    XCTAssertEqual(r, .environment("dev"))
    XCTAssertEqual(store.events, [], "the file is never read")
  }

  func testAnEmptyEnvironmentTokenIsIgnored() async {
    let reader = TokenReader(store: FakeStore("saved", delay: 0), environment: ["CAPCOMD_TOKEN": ""])
    XCTAssertNil(reader.environmentToken)
    let r = await reader.resolve()
    XCTAssertEqual(r, .saved("saved"))
  }

  func testNoSavedTokenIsNone() async {
    let reader = TokenReader(store: FakeStore(nil, delay: 0))
    let r = await reader.resolve()
    XCTAssertEqual(r, TokenSourceResult.none)
  }

  func testASaveWaitsForTheLoadThatIsOut() async {
    let store = FakeStore("old")
    let reader = TokenReader(store: store)
    async let load = reader.resolve()
    try? await Task.sleep(for: .milliseconds(20))   // the load is out
    let ok = await reader.save("new")
    XCTAssertTrue(ok)
    _ = await load
    XCTAssertEqual(store.events, ["read:start", "read:end", "save"])
    let after = await reader.resolve()
    XCTAssertEqual(after, .saved("new"))
  }

  func testTheReaderOverARealFileSavesAndForgets() async throws {
    let reader = TokenReader(store: TokenFile(path: root.path + "/home/app-token"))
    var r = await reader.resolve()
    XCTAssertEqual(r, TokenSourceResult.none, "a missing file is no token: the app pairs")
    let saved = await reader.save("tok")
    XCTAssertTrue(saved)
    r = await reader.resolve()
    XCTAssertEqual(r, .saved("tok"))
    let forgotten = await reader.forget()
    XCTAssertTrue(forgotten)
    r = await reader.resolve()
    XCTAssertEqual(r, TokenSourceResult.none)
  }
}
