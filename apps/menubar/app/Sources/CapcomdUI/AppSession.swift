#if canImport(SwiftUI) && os(macOS)
import Foundation
import Observation
import CapcomdStore
import CapcomdClient

/// What the app needs before it can show anything, shared by the window and the menu bar item: the daemon token, the
/// capcomd CLI that makes one, starting the daemon, and the one store both read. From a fresh install it gets there by
/// itself: the saved token if there is one, else it finds the CLI and pairs (`capcomd clients pair --app
/// mac-app`), saving the token in a private file (TokenFile). Each token gets a fresh store, handed to both views (`onStore`) before
/// it starts, so the window and the panel show the same state, selection included, with nothing to sync.
@Observable @MainActor
package final class AppSession {
  package enum Token: Equatable {
    /// Loading the saved token (a moment at launch).
    case reading
    /// Running `capcomd clients pair`.
    case pairing
    /// No token, and no capcomd CLI to make one.
    case needsCLI
    /// Pairing didn't work: why, in a line.
    case failed(String)
    /// The daemon refused the token the app has.
    case rejected
    case ready(String)
  }
  package enum Start: Equatable { case idle, starting, started, failed(String) }

  package private(set) var token: Token = .reading
  /// The token came from `CAPCOMD_TOKEN` (development): nothing is saved or paired.
  package private(set) var tokenFromEnvironment = false
  /// The capcomd CLI the app runs, once found, and its version.
  package private(set) var cli: String?
  package private(set) var cliVersion: String?
  package private(set) var lookingForCLI = false
  /// Starting the daemon as a login service (`capcomd service install`).
  package private(set) var start: Start = .idle

  /// The store both views read: a placeholder (never started) until there is a token, then one per token.
  @ObservationIgnored package private(set) var store: CapcomdStore
  /// The transport behind `store`. AsyncHTTPClient traps in debug if its client is freed without shutdown(), so a
  /// replaced transport is shut down explicitly before it's released.
  @ObservationIgnored private var transport: UnixSocketTransport
  @ObservationIgnored private var listeners: [@MainActor (CapcomdStore) -> Void] = []
  @ObservationIgnored private var located = false
  /// The one place the token is loaded and saved: the window and the menu bar item share this session, so they share it.
  @ObservationIgnored private let tokenFile = TokenFile(path: TokenFile.defaultPath(environment: ProcessInfo.processInfo.environment, defaults: UserDefaults.standard.string(forKey: "capcomd.tokenPath"), home: NSHomeDirectory()))
  @ObservationIgnored private let reader: TokenReader

  package init() {
    reader = TokenReader(store: tokenFile, environment: ProcessInfo.processInfo.environment)
    (store, transport) = Connection.makeStore(token: "")
  }

  package var current: String? { if case .ready(let t) = token { return t }; return nil }

  /// `f` gets the store to read: the connected one at once, if any, then each new one (a new token), before it starts.
  package func onStore(_ f: @escaping @MainActor (CapcomdStore) -> Void) {
    listeners.append(f)
    if current != nil { f(store) }
  }

  private func use(_ t: String) {
    token = .ready(t)
    store.stop()
    let old = transport
    Task { try? await old.shutdown() }
    (store, transport) = Connection.makeStore(token: t)
    for f in listeners { f(store) }
    store.start()
  }

  /// A view's store got a 401: the token it was made with is refused.
  package func storeRejected(_ s: CapcomdStore) { if s === store, let t = current { rejected(t) } }

  /// Launch: `CAPCOMD_TOKEN`, else the saved token (one load, shared), else pair.
  package func begin() {
    if let env = reader.environmentToken {
      tokenFromEnvironment = true; use(env); return
    }
    token = .reading
    Task { [weak self, reader] in
      let found = await reader.resolve()
      guard let self else { return }
      if case .saved(let saved) = found { self.use(saved) } else { self.pair() }
    }
    Task { _ = await locate() }   // for Start capcomd and the version check, whatever the token
  }

  /// Makes this app a token with the CLI and keeps it (Connect, or a first launch without one).
  package func pair() {
    if token == .pairing { return }
    token = .pairing
    Task {
      guard let cli = await locate(again: true) else { token = .needsCLI; return }
      guard let r = await CLIRunner.run(cli, FirstRun.pairArguments) else { token = .failed("capcomd didn't answer."); return }
      // Exit 2 is a usage error: a capcomd from before `clients pair` (0.9 and older).
      if r.code == 2 { token = .failed("This capcomd\(cliVersion.map { " (\($0))" } ?? "") can't connect apps by itself. Update it: \(FirstRun.upgradeCommand)"); return }
      guard r.code == 0, let p = FirstRun.parsePair(r.out) else { token = .failed(Self.why(r)); return }
      if let v = p.version { cliVersion = v }
      guard await reader.save(p.token) else { token = .failed("Couldn't save the token on this Mac."); return }
      tokenFromEnvironment = false
      use(p.token)
    }
  }

  /// A pasted token (the fallback): saved, then every surface reconnects with it.
  package func submit(pasted raw: String) -> Bool {
    let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !t.isEmpty, tokenFile.save(t) else { return false }
    tokenFromEnvironment = false
    use(t)
    return true
  }

  /// A surface's store got a 401 for `t`. Another copy of the app may have paired since (the token file is shared):
  /// read it once more before asking.
  @ObservationIgnored private var recheckingFor: String?
  package func rejected(_ t: String) {
    guard current == t, recheckingFor != t else { return }
    if tokenFromEnvironment { token = .rejected; return }
    recheckingFor = t
    Task { [weak self, reader] in
      // Joins a load that is out instead of starting a second one.
      let found = await reader.resolve()
      guard let self, self.current == t else { return }
      self.recheckingFor = nil
      if case .saved(let saved) = found, saved != t { self.use(saved) } else { self.token = .rejected }
    }
  }

  /// Finds the CLI: the one the login service runs, the usual install places, then a login shell's PATH (CLIRunner.find).
  /// `again`: look even if it was found missing.
  @discardableResult
  package func locate(again: Bool = false) async -> String? {
    if let cli, FileManager.default.isExecutableFile(atPath: cli) { return cli }
    if located && !again { return nil }
    lookingForCLI = true
    defer { lookingForCLI = false; located = true }
    let found = await CLIRunner.find()
    cli = found?.path; cliVersion = found?.version ?? cliVersion
    return cli
  }

  /// Check Again (no CLI): look again, and pair if there's still no token.
  package func recheck() {
    Task {
      _ = await locate(again: true)
      if current == nil { pair() }
    }
  }

  /// Start capcomd: install the login service (it starts now and at every login); the stores reconnect by themselves.
  package func startDaemon() {
    if start == .starting { return }
    Task { _ = await startDaemon(atLogin: true) }
  }

  /// Installs the login service, started now and at every login (`atLogin`) or now only, and waits for it: nil once
  /// it runs, else why not, in a line. The onboarding's boot runs this; Start capcomd above is the same call.
  package func startDaemon(atLogin: Bool) async -> String? {
    if start == .starting { return "capcomd is already starting." }
    start = .starting
    let failure: String? = await {
      guard let cli = await locate(again: true) else { return "Install the capcomd CLI first: \(FirstRun.installCommand)" }
      // `service install` waits up to 20 s for the engine to answer.
      guard let r = await CLIRunner.run(cli, FirstRun.serviceArguments(atLogin: atLogin), timeout: 60) else { return "capcomd didn't answer." }
      // Exit 2 with --no-login: a capcomd from before it (0.9 and older).
      if r.code == 2 && !atLogin {
        return "This capcomd\(cliVersion.map { " (\($0))" } ?? "") can only start at login. Turn the switch on, or update it: \(FirstRun.upgradeCommand)"
      }
      switch FirstRun.parseService(r.out, exitCode: r.code) {
      case .running: return nil
      case .notAnswering(let log): return "capcomd didn't start yet." + (log.map { " Its log: \($0)" } ?? "")
      case .failed(let m): return m
      }
    }()
    start = failure.map(Start.failed) ?? .started
    if let cli, let v = await CLIRunner.version(cli) { cliVersion = v }
    return failure
  }

  /// Whether capcomd's login service is installed (`capcomd service status`); nil when the CLI can't say.
  package func serviceInstalled() async -> Bool? {
    guard let cli = await locate() else { return nil }
    guard let r = await CLIRunner.run(cli, FirstRun.serviceStatusArguments, timeout: 15), r.code == 0 else { return nil }
    return FirstRun.parseServiceInstalled(r.out)
  }

  /// A surface reached the daemon: a finished start has done its job.
  package func reachable() { if start != .idle && start != .starting { start = .idle } }

  /// How far apart the app and the daemon it reached are, when it matters.
  package func skew(daemon: String?) -> VersionSkew? { VersionSkew.of(app: AppInfo.bundleVersion, daemon: daemon, cli: cliVersion) }

  private static func why(_ r: CLIRunner.Result) -> String {
    if let d = r.out.data(using: .utf8), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
       let m = (o["error"] as? [String: Any])?["message"] as? String { return FirstRun.firstLine(m) }
    let e = FirstRun.firstLine(r.err)
    return e.isEmpty ? "capcomd exited with \(r.code)." : e
  }
}

/// The app's version: its bundle's (nil for a `swift run` build, which has none), and what About shows.
package enum AppInfo {
  package static var bundleVersion: String? { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String }
  package static var version: String { bundleVersion ?? "dev" }
  package static let repo = URL(string: "https://github.com/MarvinAmador7/capcomd")!
  package static let changelog = URL(string: "https://github.com/MarvinAmador7/capcomd/blob/main/CHANGELOG.md")!
  package static let newIssue = URL(string: "https://github.com/MarvinAmador7/capcomd/issues/new")!
}

/// Runs the capcomd CLI as the local user, off the main thread, with a PATH that finds Bun and git.
package enum CLIRunner {
  package struct Result: Sendable { package var code: Int32; package var out: String; package var err: String }

  /// `exe args`, or nil when it can't start or runs past `timeout` (then it's terminated).
  package static func run(_ exe: String, _ args: [String], timeout: TimeInterval = 30, environment: [String: String] = [:]) async -> Result? {
    await withCheckedContinuation { c in
      DispatchQueue.global(qos: .userInitiated).async { c.resume(returning: runNow(exe, args, timeout: timeout, environment: environment)) }
    }
  }

  /// The first candidate that runs and says it's capcomd, else the one a login shell finds. The login service's own
  /// CLI comes first when it's installed (its launchd agent, read only), so the app and its daemon use the same capcomd.
  package static func find() async -> (path: String, version: String)? {
    let env = ProcessInfo.processInfo.environment, home = NSHomeDirectory()
    let service = FileManager.default.contents(atPath: FirstRun.servicePlist(home: home)).flatMap(FirstRun.serviceCLI(plist:))
    if let found = await FirstRun.firstAnswering(FirstRun.candidates(home: home, environment: env, service: service), version: { await version($0) }) {
      return found
    }
    let shell = env["SHELL"].flatMap { $0.hasPrefix("/") ? $0 : nil } ?? "/bin/zsh"
    guard let r = await run(shell, ["-l", "-i", "-c", "command -v capcomd"], timeout: 8), r.code == 0 else { return nil }
    let path = r.out.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
      .last { $0.hasPrefix("/") && $0.hasSuffix("/capcomd") }
    guard let path, FileManager.default.isExecutableFile(atPath: path), let v = await version(path) else { return nil }
    return (path, v)
  }

  package static func version(_ exe: String) async -> String? {
    // CAPCOMD_NO_CONFIG: the CLI then skips its persisted settings, which include reading the boxd key from the Keychain
    // (src/cli/apply-config.ts), a macOS password dialog for a question that needs none of them.
    guard let r = await run(exe, ["--version"], timeout: 15, environment: ["CAPCOMD_NO_CONFIG": "1"]), r.code == 0 else { return nil }
    return FirstRun.parseVersion(r.out)
  }

  private final class Buffer: @unchecked Sendable { var data = Data() }

  private static func runNow(_ exe: String, _ args: [String], timeout: TimeInterval, environment: [String: String]) -> Result? {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: exe)
    p.arguments = args
    var env = ProcessInfo.processInfo.environment
    env["PATH"] = FirstRun.childPath(cli: exe, home: NSHomeDirectory(), inherited: env["PATH"])
    env["NO_COLOR"] = "1"
    env.removeValue(forKey: "CAPCOMD_TOKEN")
    env.merge(environment) { _, new in new }
    p.environment = env
    p.currentDirectoryURL = URL(fileURLWithPath: NSHomeDirectory())
    let out = Pipe(), err = Pipe()
    p.standardOutput = out; p.standardError = err; p.standardInput = FileHandle.nullDevice
    let exited = DispatchSemaphore(value: 0)
    p.terminationHandler = { _ in exited.signal() }
    do { try p.run() } catch { return nil }
    // Both pipes drain while it runs, so a chatty command can't fill one and stall.
    let o = Buffer(), e = Buffer(), drained = DispatchGroup()
    for (pipe, buf) in [(out, o), (err, e)] {
      drained.enter()
      DispatchQueue.global(qos: .userInitiated).async { buf.data = pipe.fileHandleForReading.readDataToEndOfFile(); drained.leave() }
    }
    if exited.wait(timeout: .now() + timeout) == .timedOut {
      p.terminate()
      if exited.wait(timeout: .now() + 2) == .timedOut { kill(p.processIdentifier, SIGKILL) }
      return nil
    }
    _ = drained.wait(timeout: .now() + 2)
    return Result(code: p.terminationStatus, out: String(decoding: o.data, as: UTF8.self), err: String(decoding: e.data, as: UTF8.self))
  }
}
#endif
