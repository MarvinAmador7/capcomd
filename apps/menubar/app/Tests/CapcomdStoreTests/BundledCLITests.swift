import XCTest
@testable import CapcomdStore

/// The app's own capcomd (BundledCLI.swift): the finder puts it first unless another capcomd runs the login service, the
/// rule for whose capcomd runs the engine, and the `capcomd` link on PATH. Everything on disk is in a temp folder with a
/// fake PATH; nothing reads the real home, launchd or PATH.
final class BundledCLITests: XCTestCase {
  private var root = ""
  private var fm: FileManager { .default }

  override func setUpWithError() throws {
    root = FirstRun.realPath(NSTemporaryDirectory()) + "/capcomd-bundled-\(UUID().uuidString)"
    try fm.createDirectory(atPath: root, withIntermediateDirectories: true)
  }
  override func tearDownWithError() throws { try? fm.removeItem(atPath: root) }

  /// An executable file at `path` (folders made).
  @discardableResult
  private func exe(_ path: String) throws -> String {
    try fm.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
    try "#!/bin/sh\necho capcomd 0.0.0\n".write(toFile: path, atomically: true, encoding: .utf8)
    try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: path)
    return path
  }
  /// The app at `root`/Applications/capcomd.app with its capcomd.
  private func app(_ name: String = "capcomd") throws -> String {
    try exe("\(root)/Applications/\(name).app/Contents/Resources/bin/capcomd")
  }

  // MARK: The finder

  func testTheAppsCapcomdComesFirstWithoutAServiceOrWhenItRunsIt() {
    let bundled = "/Applications/capcomd.app/Contents/Resources/bin/capcomd"
    let none = FirstRun.candidates(home: "/Users/me", environment: [:], bundled: bundled, exists: { _ in true }, resolve: { $0 })
    XCTAssertEqual(none.first, bundled)
    XCTAssertEqual(none.dropFirst().first, "/opt/homebrew/bin/capcomd")
    let ours = FirstRun.candidates(home: "/Users/me", environment: [:], service: bundled, bundled: bundled, exists: { _ in true }, resolve: { $0 })
    XCTAssertEqual(ours.first, bundled)
    XCTAssertEqual(ours.filter { $0 == bundled }.count, 1)
    // CAPCOMD_CLI still wins (development).
    XCTAssertEqual(FirstRun.candidates(home: "/h", environment: ["CAPCOMD_CLI": "/dev/capcomd"], bundled: bundled).first, "/dev/capcomd")
    // A build without its own capcomd looks where it always did.
    XCTAssertEqual(FirstRun.candidates(home: "/h", environment: [:]).first, "/opt/homebrew/bin/capcomd")
  }

  func testAnotherCapcomdRunningTheServiceKeepsItsPlaceAheadOfTheApps() {
    let bundled = "/Applications/capcomd.app/Contents/Resources/bin/capcomd"
    let entry = "/Users/me/.bun/install/global/node_modules/capcomd/src/cli/index.ts"
    let links = ["/Users/me/.bun/bin/capcomd": entry]
    let c = FirstRun.candidates(home: "/Users/me", environment: [:], service: entry, bundled: bundled, exists: { _ in true }, resolve: { links[$0] ?? $0 })
    XCTAssertEqual(Array(c.prefix(3)), ["/Users/me/.bun/bin/capcomd", entry, bundled])
    // A checkout's service too: the app never goes around it.
    let checkout = "/Users/me/Developer/capcomd/src/cli/index.ts"
    XCTAssertEqual(Array(FirstRun.candidates(home: "/Users/me", environment: [:], service: checkout, bundled: bundled, exists: { _ in true }, resolve: { $0 }).prefix(2)),
                   [checkout, bundled])
  }

  func testAMovedAppsServiceGivesWayToThisApp() {
    let bundled = "/Applications/capcomd.app/Contents/Resources/bin/capcomd"
    let old = "/Users/me/Downloads/capcomd.app/Contents/Resources/bin/capcomd"
    let c = FirstRun.candidates(home: "/Users/me", environment: [:], service: old, bundled: bundled, exists: { $0 != old }, resolve: { $0 })
    XCTAssertEqual(c.first, bundled)
  }

  func testTheBundledCapcomdIsFoundOnlyInAnAppThatIsntTranslocated() throws {
    let cli = try app()
    let bundle = "\(root)/Applications/capcomd.app"
    XCTAssertEqual(BundledCLI.find(bundle: bundle), cli)
    XCTAssertNil(BundledCLI.find(bundle: "\(root)/Applications/other.app"))   // no capcomd inside
    XCTAssertNil(BundledCLI.find(bundle: "/usr/local/bin"))                   // `swift run`: not an app
    XCTAssertNil(BundledCLI.find(bundle: "/private/var/folders/x/AppTranslocation/ABC/d/capcomd.app", isExecutable: { _ in true }))
    XCTAssertTrue(BundledCLI.isAppCopy("/Applications/capcomd beta.app/Contents/Resources/bin/capcomd"))
    XCTAssertFalse(BundledCLI.isAppCopy("/Users/me/.capcomd/bin/capcomd"))
    XCTAssertFalse(BundledCLI.isAppCopy("/x/Contents/Resources/bin/capcomd"))
  }

  // MARK: Whose engine

  func testWhoseCapcomdRunsTheEngine() {
    let bundled = "/Applications/capcomd.app/Contents/Resources/bin/capcomd"
    let all: (String) -> Bool = { _ in true }
    XCTAssertEqual(EngineOwner.of(service: nil, bundled: bundled, exists: all), .none)
    XCTAssertEqual(EngineOwner.of(service: bundled, bundled: bundled, exists: all, resolve: { $0 }), .app)
    // The same file by another path (a link) is the app's too.
    XCTAssertEqual(EngineOwner.of(service: "/x/link", bundled: bundled, exists: all, resolve: { $0 == "/x/link" ? bundled : $0 }), .app)
    let old = "/Users/me/Downloads/capcomd.app/Contents/Resources/bin/capcomd"
    XCTAssertEqual(EngineOwner.of(service: old, bundled: bundled, exists: { $0 != old }, resolve: { $0 }), .movedApp(old))
    XCTAssertEqual(EngineOwner.of(service: old, bundled: bundled, exists: all, resolve: { $0 }), .other(old))   // another copy that exists
    for p in ["/opt/homebrew/opt/capcomd/bin/capcomd", "/Users/me/.capcomd/bin/capcomd",
              "/Users/me/.bun/install/global/node_modules/capcomd/src/cli/index.ts", "/usr/local/lib/node_modules/capcomd/src/cli/index.ts"] {
      XCTAssertEqual(EngineOwner.of(service: p, bundled: bundled, exists: all, resolve: { $0 }), .other(p), p)
    }
    let checkout = "/Users/me/Developer/capcomd/src/cli/index.ts"
    XCTAssertEqual(EngineOwner.of(service: checkout, bundled: bundled, exists: all, resolve: { $0 }), .checkout(checkout))
    XCTAssertEqual(EngineOwner.of(service: checkout, bundled: checkout, exists: all, resolve: { $0 }), .checkout(checkout))   // never the app's
    // Without its own capcomd the app owns nothing.
    XCTAssertEqual(EngineOwner.of(service: old, bundled: nil, exists: { _ in false }), .other(old))
  }

  func testOnlyTheAppsOwnEngineIsRestartedOrRepairedAndOnce() {
    XCTAssertEqual(EngineSync.action(owner: .app, app: "0.15.0", daemon: "0.14.2", tried: false), .restart)
    XCTAssertEqual(EngineSync.action(owner: .app, app: "0.15.0", daemon: "0.15.0", tried: false), .none)
    XCTAssertEqual(EngineSync.action(owner: .app, app: "0.15.0", daemon: nil, tried: false), .none)
    XCTAssertEqual(EngineSync.action(owner: .app, app: nil, daemon: "0.14.2", tried: false), .none)   // `swift run`
    XCTAssertEqual(EngineSync.action(owner: .app, app: "0.15.0", daemon: "0.14.2", tried: true), .none)
    XCTAssertEqual(EngineSync.action(owner: .movedApp("/old"), app: "0.15.0", daemon: nil, tried: false), .reinstall)
    for o: EngineOwner in [.none, .other("/opt/homebrew/bin/capcomd"), .checkout("/Users/me/Developer/capcomd/src/cli/index.ts")] {
      XCTAssertEqual(EngineSync.action(owner: o, app: "0.15.0", daemon: "0.14.2", tried: false), .none, "\(o)")
    }
    XCTAssertTrue(EngineSync.parseRestart(#"{"ok":true,"restarted":true,"port":6420,"running":true,"version":"0.15.0"}"#))
    XCTAssertFalse(EngineSync.parseRestart(#"{"ok":true,"restarted":false,"hint":"No engine service is installed"}"#))
    XCTAssertEqual(EngineSync.restartArguments, ["service", "restart", "--json"])
  }

  func testSettingsNoticeNamesTheOtherCapcomdAndOffersTheSwitchOnlyForIt() {
    XCTAssertEqual(EngineOwner.other("/x").notice(version: "0.14.2", path: "~/.bun/bin/capcomd", app: "0.15.0"),
                   "capcomd 0.14.2 from ~/.bun/bin/capcomd is running; this app is 0.15.0")
    XCTAssertEqual(EngineOwner.checkout("/x").notice(version: nil, path: "~/Developer/capcomd", app: "0.15.0"),
                   "capcomd from a checkout (~/Developer/capcomd) is running; this app is 0.15.0")
    XCTAssertNil(EngineOwner.app.notice(version: "0.15.0", path: "x", app: "0.15.0"))
    XCTAssertTrue(EngineOwner.other("/x").offersSwitch)
    XCTAssertFalse(EngineOwner.checkout("/x").offersSwitch)
    XCTAssertFalse(EngineOwner.app.offersSwitch)
  }

  func testTheServiceAgentsPortAndLoginChoiceCarryOverToTheReinstall() {
    let plist = FirstRunTests.launchAgent(["/opt/homebrew/opt/capcomd/bin/capcomd", "serve", "--port", "6555"])
    let a = ServiceAgent.parse(Data(plist.utf8))
    XCTAssertEqual(a, ServiceAgent(program: "/opt/homebrew/opt/capcomd/bin/capcomd", port: 6555, atLogin: true))
    XCTAssertEqual(a?.installArguments, ["service", "install", "--json", "--port", "6555"])
    let notAtLogin = plist.replacingOccurrences(of: "<key>RunAtLoad</key><true/>", with: "<key>RunAtLoad</key><false/>")
    XCTAssertEqual(ServiceAgent.parse(Data(notAtLogin.utf8))?.installArguments, ["service", "install", "--json", "--no-login", "--port", "6555"])
    XCTAssertEqual(ServiceAgent(program: "/a").installArguments, ["service", "install", "--json"])
    XCTAssertNil(ServiceAgent.parse(Data("not a plist".utf8)))
  }

  // MARK: The link

  func testLinkingInstallsInAFolderItMakesAndUnlinkingRemovesOnlyOurs() throws {
    let bundled = try app()
    let dir = "\(root)/home/.local/bin"
    XCTAssertEqual(CLILink.state(dir: dir, bundled: bundled), .none)
    XCTAssertNil(try CLILink.link(bundled: bundled, dir: dir))
    XCTAssertEqual(try fm.destinationOfSymbolicLink(atPath: "\(dir)/capcomd"), bundled)
    XCTAssertEqual(CLILink.state(dir: dir, bundled: bundled), .ours)
    XCTAssertNil(try CLILink.link(bundled: bundled, dir: dir))   // again: nothing to do
    XCTAssertTrue(try CLILink.unlink(dir: dir, bundled: bundled))
    XCTAssertEqual(CLILink.state(dir: dir, bundled: bundled), .none)
    XCTAssertFalse(try CLILink.unlink(dir: dir, bundled: bundled))
  }

  func testALinkIntoAnAppThatMovedIsRepairedWithoutAsking() throws {
    let bundled = try app()
    let dir = "\(root)/bin"
    try fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
    let gone = "\(root)/Downloads/capcomd.app/Contents/Resources/bin/capcomd"
    try fm.createSymbolicLink(atPath: "\(dir)/capcomd", withDestinationPath: gone)
    XCTAssertEqual(CLILink.state(dir: dir, bundled: bundled), .stale(target: gone))
    XCTAssertTrue(CLILink.State.stale(target: gone).free)
    XCTAssertNil(try CLILink.link(bundled: bundled, dir: dir))
    XCTAssertEqual(CLILink.state(dir: dir, bundled: bundled), .ours)
    // Uninstall takes a stale one of ours too.
    try fm.removeItem(atPath: "\(dir)/capcomd")
    try fm.createSymbolicLink(atPath: "\(dir)/capcomd", withDestinationPath: gone)
    XCTAssertTrue(try CLILink.unlink(dir: dir, bundled: bundled))
  }

  func testSomethingElseInThePlaceIsReplacedOnlyWhenTheUserSaysAndIsMovedAsideNeverDeleted() throws {
    let bundled = try app()
    let dir = "\(root)/bin"
    let theirs = try exe("\(dir)/capcomd")   // install.sh's single executable, say
    XCTAssertEqual(CLILink.state(dir: dir, bundled: bundled), .foreign(theirs))
    XCTAssertThrowsError(try CLILink.link(bundled: bundled, dir: dir)) { XCTAssertEqual($0 as? CLILink.LinkError, .occupied(theirs)) }
    XCTAssertFalse(try CLILink.unlink(dir: dir, bundled: bundled))   // not ours: stays
    XCTAssertTrue(fm.fileExists(atPath: theirs))
    XCTAssertEqual(try CLILink.link(bundled: bundled, dir: dir, replace: true), "\(dir)/capcomd.previous")
    XCTAssertEqual(CLILink.state(dir: dir, bundled: bundled), .ours)
    XCTAssertTrue(fm.isExecutableFile(atPath: "\(dir)/capcomd.previous"))

    // A link to Homebrew's capcomd, and one to another copy of the app that exists, aren't ours either.
    let dir2 = "\(root)/bin2"
    try fm.createDirectory(atPath: dir2, withIntermediateDirectories: true)
    let brew = try exe("\(root)/opt/homebrew/Cellar/capcomd/0.14.2/bin/capcomd")
    try fm.createSymbolicLink(atPath: "\(dir2)/capcomd", withDestinationPath: brew)
    XCTAssertEqual(CLILink.state(dir: dir2, bundled: bundled), .foreign(brew))
    let copy = try app("capcomd copy")
    try fm.removeItem(atPath: "\(dir2)/capcomd")
    try fm.createSymbolicLink(atPath: "\(dir2)/capcomd", withDestinationPath: copy)
    XCTAssertEqual(CLILink.state(dir: dir2, bundled: bundled), .otherApp(target: copy))
    XCTAssertFalse(CLILink.State.otherApp(target: copy).free)
  }

  func testAFolderItCantWriteNeedsAnAdministrator() throws {
    let bundled = try app()
    let dir = "\(root)/locked"
    try fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
    try fm.setAttributes([.posixPermissions: 0o555], ofItemAtPath: dir)
    defer { try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dir) }
    XCTAssertThrowsError(try CLILink.link(bundled: bundled, dir: dir)) { XCTAssertEqual($0 as? CLILink.LinkError, .needsAdmin) }
  }

  // MARK: PATH

  func testWhichCapcomdAShellFindsOnAFakePath() throws {
    let bundled = try app()
    let local = "\(root)/home/.local/bin", bun = "\(root)/home/.bun/bin", brew = "\(root)/opt/homebrew/bin", empty = "\(root)/usr/bin"
    try fm.createDirectory(atPath: empty, withIntermediateDirectories: true)
    try exe("\(bun)/capcomd")
    try CLILink.link(bundled: bundled, dir: local)

    // ~/.bun/bin before ~/.local/bin: the link doesn't win; Bun's is the other one, named.
    var path = [empty, bun, local, brew]
    XCTAssertEqual(CLILink.first(on: path), "\(bun)/capcomd")
    XCTAssertEqual(CLILink.other(on: path, bundled: bundled), "\(bun)/capcomd")
    XCTAssertEqual(CLILink.precedence(dir: local, on: path, bundled: bundled), .behind("\(bun)/capcomd"))
    // ~/.local/bin first: it wins, and the other is still named.
    path = [local, bun]
    XCTAssertEqual(CLILink.precedence(dir: local, on: path, bundled: bundled), .first)
    XCTAssertEqual(CLILink.other(on: path, bundled: bundled), "\(bun)/capcomd")
    // Not on PATH at all.
    XCTAssertEqual(CLILink.precedence(dir: local, on: [empty, bun], bundled: bundled), .notOnPath)
    XCTAssertEqual(CLILink.precedence(dir: local + "/", on: [local], bundled: bundled), .first)
    // An earlier link that is also this app's capcomd (say /usr/local/bin) doesn't count against it.
    let sys = "\(root)/usr/local/bin"
    try CLILink.link(bundled: bundled, dir: sys)
    XCTAssertEqual(CLILink.precedence(dir: local, on: [sys, local, bun], bundled: bundled), .first)
    XCTAssertNil(CLILink.other(on: [sys, local, empty], bundled: bundled))
  }

  func testTheLoginShellsPathAndTheLineThatFixesIt() throws {
    XCTAssertEqual(CLILink.parsePath("Last login: today\n/Users/me/.bun/bin:/usr/bin:/bin\n"), ["/Users/me/.bun/bin", "/usr/bin", "/bin"])
    XCTAssertEqual(CLILink.parsePath(""), [])
    XCTAssertEqual(CLILink.pathLine(dir: "/Users/me/.local/bin", home: "/Users/me/"), #"export PATH="$HOME/.local/bin:$PATH""#)
    XCTAssertEqual(CLILink.pathLine(dir: "/usr/local/bin", home: "/Users/me"), #"export PATH="/usr/local/bin:$PATH""#)
    XCTAssertEqual(CLILink.rcFile(shell: "/bin/zsh", home: "/Users/me"), "/Users/me/.zshrc")
    XCTAssertEqual(CLILink.rcFile(shell: "/opt/homebrew/bin/bash", home: "/Users/me"), "/Users/me/.bash_profile")
    XCTAssertNil(CLILink.rcFile(shell: "/opt/homebrew/bin/fish", home: "/Users/me"))
    XCTAssertEqual(CLILink.defaultDir(home: "/Users/me/"), "/Users/me/.local/bin")
    XCTAssertEqual(CLILink.tilde("/Users/me/.bun/bin/capcomd", home: "/Users/me"), "~/.bun/bin/capcomd")
    XCTAssertEqual(CLILink.tilde("/Users/meme/x", home: "/Users/me"), "/Users/meme/x")

    // The startup file (a scratch one): the line goes in once, after what's there.
    let rc = "\(root)/zshrc"
    try "export FOO=1".write(toFile: rc, atomically: true, encoding: .utf8)
    let line = CLILink.pathLine(dir: "\(root)/.local/bin", home: root)
    XCTAssertTrue(try CLILink.addLine(line, to: rc))
    XCTAssertFalse(try CLILink.addLine(line, to: rc))
    let text = try String(contentsOfFile: rc, encoding: .utf8)
    XCTAssertTrue(text.hasPrefix("export FOO=1\n"))
    XCTAssertEqual(text.components(separatedBy: line).count, 2)
    XCTAssertTrue(text.hasSuffix(line + "\n"))
    // No file yet: made.
    XCTAssertTrue(try CLILink.addLine(line, to: "\(root)/new-rc"))
    XCTAssertTrue(try String(contentsOfFile: "\(root)/new-rc", encoding: .utf8).contains(line))
  }

  func testTheFirstRunHintOnlyWhenNothingNeedsAsking() {
    let base = CommandLineStatus(available: true, linkDir: "/Users/me/.local/bin", appVersion: "0.15.0")
    XCTAssertTrue(base.offersQuickInstall)
    var other = base; other.other = "~/.bun/bin/capcomd"
    XCTAssertFalse(other.offersQuickInstall)
    var taken = base; taken.link = .foreign("/Users/me/.local/bin/capcomd")
    XCTAssertFalse(taken.offersQuickInstall)
    var done = base; done.link = .ours
    XCTAssertFalse(done.offersQuickInstall)
    var dev = base; dev.available = false
    XCTAssertFalse(dev.offersQuickInstall)
    XCTAssertEqual(base.linkPath, "/Users/me/.local/bin/capcomd")
    var notice = base; notice.engine = .other("/x"); notice.engineVersion = "0.14.2"; notice.enginePath = "~/.bun/bin/capcomd"
    XCTAssertEqual(notice.engineNotice, "capcomd 0.14.2 from ~/.bun/bin/capcomd is running; this app is 0.15.0")
  }
}
