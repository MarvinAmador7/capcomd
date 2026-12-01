#if canImport(SwiftUI) && os(macOS)
import Foundation
import Observation
import CapcomdStore
import CapcomdClient

/// What the app needs before it can show anything, shared by the window and the menu bar item: the daemon token, the
/// capcomd CLI that makes one, starting the daemon, and the one store both read. From a fresh install it gets there by
/// itself: the Keychain's token if there is one, else it finds the CLI and pairs (`capcomd clients pair --app
/// mac-app`), saving the token in the Keychain. Each token gets a fresh store, handed to both views (`onStore`) before
/// it starts, so the window and the panel show the same state, selection included, with nothing to sync.
@Observable @MainActor
package final class AppSession {
  package enum Token: Equatable {
    /// Reading the Keychain (macOS may be asking whether this build can use the token).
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

  /// The app's own capcomd (Contents/Resources/bin/capcomd, BundledCLI); nil in a build without one.
  package let bundledCLI: String? = BundledCLI.find(bundle: Bundle.main.bundlePath)
  /// The login service's agent, read at each look for the CLI, and whose capcomd it runs (BundledCLI.swift's rule).
  package private(set) var service: ServiceAgent?
  package private(set) var owner: EngineOwner = .none
  /// "Use the app's capcomd": reinstalling the service from the app's copy.
  package enum Switch: Equatable { case idle, working, failed(String) }
  package private(set) var engineSwitch: Switch = .idle
  /// Settings' Command Line Tool and engine rows (refreshCommandLine).
  package private(set) var commandLine: CommandLineStatus?
  /// EngineSync's action ran this launch.
  @ObservationIgnored private var synced = false

  /// The store both views read: a placeholder (never started) until there is a token, then one per token.
  @ObservationIgnored package private(set) var store: CapcomdStore
  /// The transport behind `store`. AsyncHTTPClient traps in debug if its client is freed without shutdown(), so a
  /// replaced transport is shut down explicitly before it's released.
  @ObservationIgnored private var transport: UnixSocketTransport
  @ObservationIgnored private var listeners: [@MainActor (CapcomdStore) -> Void] = []
  @ObservationIgnored private var located = false

  package init() { (store, transport) = Connection.makeStore(token: "") }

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

  /// Launch: `CAPCOMD_TOKEN`, else the Keychain (read off the main thread: macOS can hold it on its prompt), else pair.
  package func begin() {
    if let env = ProcessInfo.processInfo.environment["CAPCOMD_TOKEN"], !env.isEmpty {
      tokenFromEnvironment = true; use(env); return
    }
    Task.detached(priority: .userInitiated) {
      let saved = Keychain.token()
      await MainActor.run { [weak self] in
        guard let self else { return }
        if let saved, !saved.isEmpty { self.use(saved) } else { self.pair() }
      }
    }
    Task {
      _ = await locate()   // for Start capcomd and the version check, whatever the token
      syncEngine(daemon: nil)   // a moved app's service is repaired now; a version check waits for the daemon
      await refreshCommandLine()
    }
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
      guard Keychain.save(p.token) else { token = .failed("Couldn't save the token to the Keychain."); return }
      tokenFromEnvironment = false
      use(p.token)
    }
  }

  /// A pasted token (the fallback): saved, then every surface reconnects with it.
  package func submit(pasted raw: String) -> Bool {
    let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !t.isEmpty, Keychain.save(t) else { return false }
    tokenFromEnvironment = false
    use(t)
    return true
  }

  /// A surface's store got a 401 for `t`. Another copy of the app may have paired since (the Keychain item is shared):
  /// read it once more before asking.
  @ObservationIgnored private var recheckingFor: String?
  package func rejected(_ t: String) {
    guard current == t, recheckingFor != t else { return }
    if tokenFromEnvironment { token = .rejected; return }
    recheckingFor = t
    Task.detached(priority: .userInitiated) {
      let saved = Keychain.token()
      await MainActor.run { [weak self] in
        guard let self, self.current == t else { return }
        self.recheckingFor = nil
        if let saved, !saved.isEmpty, saved != t { self.use(saved) } else { self.token = .rejected }
      }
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
    readService()
    let found = await CLIRunner.find(service: service?.program, bundled: bundledCLI)
    cli = found?.path; cliVersion = found?.version ?? cliVersion
    return cli
  }

  /// The login service's agent (read only) and whose capcomd runs it.
  private func readService() {
    let home = NSHomeDirectory()
    service = FileManager.default.contents(atPath: FirstRun.servicePlist(home: home)).flatMap(ServiceAgent.parse)
    owner = EngineOwner.of(service: service?.program, bundled: bundledCLI)
  }

  // MARK: The app's engine

  /// The engine the app reached reports `daemon` (or the app just launched): when the login service runs the app's
  /// capcomd and the versions differ (an update left the old engine running), restart it; when it runs a moved app's,
  /// reinstall it from this one. Once per launch; another capcomd's engine, or a checkout's, is never touched
  /// (EngineSync, BundledCLI.swift).
  package func syncEngine(daemon: String?) {
    let action = EngineSync.action(owner: owner, app: AppInfo.bundleVersion, daemon: daemon, tried: synced)
    guard action != .none, let bundled = bundledCLI else { return }
    synced = true
    Task {
      switch action {
      case .restart: _ = await CLIRunner.run(bundled, EngineSync.restartArguments, timeout: 90)
      case .reinstall: _ = await CLIRunner.run(bundled, (service ?? ServiceAgent(program: bundled)).installArguments, timeout: 60)
      case .none: break
      }
      readService()
      await refreshCommandLine()
    }
  }

  /// "Use the app's capcomd": the login service reinstalled from the app's copy, with its port and login choice. The
  /// other capcomd stays installed; ~/.capcomd is shared, so runs, projects and this app's token carry over.
  package func useAppEngine() {
    guard owner.offersSwitch, let bundled = bundledCLI, engineSwitch != .working else { return }
    engineSwitch = .working
    Task {
      let failure: String? = await {
        guard let r = await CLIRunner.run(bundled, (service ?? ServiceAgent(program: bundled)).installArguments, timeout: 60) else { return "capcomd didn't answer." }
        switch FirstRun.parseService(r.out, exitCode: r.code) {
        case .running: return nil
        case .notAnswering(let log): return "capcomd didn't start yet." + (log.map { " Its log: \($0)" } ?? "")
        case .failed(let m): return m
        }
      }()
      cli = nil
      _ = await locate(again: true)
      engineSwitch = failure.map(Switch.failed) ?? .idle
      await refreshCommandLine()
    }
  }

  // MARK: The command line tool

  /// Reads where the app's capcomd is linked, the login shell's PATH and any other capcomd on it. A link of ours that
  /// points into an app that is gone (the app moved) is repaired here, without asking.
  package func refreshCommandLine() async {
    let home = NSHomeDirectory()
    let app = AppInfo.version
    guard let bundled = bundledCLI else {
      commandLine = CommandLineStatus(available: false, linkDir: CLILink.defaultDir(home: home), engine: owner, enginePath: enginePath(home: home), appVersion: app)
      return
    }
    var dir = CLILink.defaultDir(home: home)
    if CLILink.state(dir: CLILink.systemDir, bundled: bundled) == .ours { dir = CLILink.systemDir }
    var state = CLILink.state(dir: dir, bundled: bundled)
    if case .stale = state {
      _ = try? CLILink.link(bundled: bundled, dir: dir)
      state = CLILink.state(dir: dir, bundled: bundled)
    }
    let dirs = await CLIRunner.loginPath()
    let other = CLILink.other(on: dirs, bundled: bundled)
    var otherVersion: String?
    if let other { otherVersion = await CLIRunner.version(other) }
    commandLine = CommandLineStatus(available: true, linkDir: dir, link: state,
                                    precedence: dirs.isEmpty ? nil : CLILink.precedence(dir: dir, on: dirs, bundled: bundled),
                                    other: other.map { CLILink.tilde($0, home: home) }, otherVersion: otherVersion,
                                    engine: owner, enginePath: enginePath(home: home), appVersion: app)
  }

  /// The engine's capcomd as people know it: the CLI the app found for it (~/.bun/bin/capcomd), else its program.
  private func enginePath(home: String) -> String? {
    switch owner {
    case .other(let p), .checkout(let p):
      if let cli, cli != bundledCLI { return CLILink.tilde(cli, home: home) }
      if case .checkout = owner { return CLILink.tilde(String(p.dropLast("/src/cli/index.ts".count)), home: home) }
      return CLILink.tilde(p, home: home)
    default: return nil
    }
  }

  package enum LinkOutcome: Equatable { case done, occupied(String), failed(String) }

  /// Links `capcomd` to the app's copy: in ~/.local/bin, or /usr/local/bin (`system`, with the system's admin prompt
  /// when the folder needs it). Something that isn't ours there is moved aside only with `replace` (the user said so).
  package func installCommandLine(system: Bool, replace: Bool) async -> LinkOutcome {
    guard let bundled = bundledCLI else { return .failed("This build doesn't include capcomd.") }
    let dir = system ? CLILink.systemDir : CLILink.defaultDir(home: NSHomeDirectory())
    defer { Task { await refreshCommandLine() } }
    do {
      try CLILink.link(bundled: bundled, dir: dir, replace: replace)
      return .done
    } catch CLILink.LinkError.occupied(let what) {
      return .occupied(CLILink.tilde(what, home: NSHomeDirectory()))
    } catch CLILink.LinkError.needsAdmin where system {
      let link = CLILink.linkPath(dir: dir)
      let aside = replace ? "if [ -e \(Admin.quote(link)) ] || [ -L \(Admin.quote(link)) ]; then /bin/mv -f \(Admin.quote(link)) \(Admin.quote(link + ".previous")); fi; " : ""
      return Admin.run("/bin/mkdir -p \(Admin.quote(dir)) && \(aside)/bin/ln -sfn \(Admin.quote(bundled)) \(Admin.quote(link))") ? .done : .failed("Not installed in \(dir).")
    } catch let e as CLILink.LinkError {
      if case .failed(let m) = e { return .failed(m) }
      return .failed("Couldn't write to \(CLILink.tilde(dir, home: NSHomeDirectory())).")
    } catch { return .failed(error.localizedDescription) }
  }

  /// Removes our link (only a link to an app's capcomd; anything else stays).
  package func uninstallCommandLine() async -> LinkOutcome {
    guard let bundled = bundledCLI, let dir = commandLine?.linkDir else { return .done }
    defer { Task { await refreshCommandLine() } }
    do {
      try CLILink.unlink(dir: dir, bundled: bundled)
      return .done
    } catch CLILink.LinkError.needsAdmin {
      let link = CLILink.linkPath(dir: dir)
      return Admin.run("[ -L \(Admin.quote(link)) ] && /bin/rm -f \(Admin.quote(link))") ? .done : .failed("Not removed from \(dir).")
    } catch { return .failed(error.localizedDescription) }
  }

  /// The line that puts the link's folder first on PATH, and the startup file it goes in (nil: copy it instead).
  package var pathFix: (line: String, rc: String?)? {
    guard let dir = commandLine?.linkDir else { return nil }
    let home = NSHomeDirectory()
    return (CLILink.pathLine(dir: dir, home: home), CLILink.rcFile(shell: ProcessInfo.processInfo.environment["SHELL"], home: home))
  }

  /// Adds the PATH line to the shell's startup file (the user said yes). Nil when it's added (or was there), else why not.
  package func addPathLine() async -> String? {
    guard let fix = pathFix, let rc = fix.rc else { return "No startup file for this shell." }
    do { try CLILink.addLine(fix.line, to: rc) } catch { return error.localizedDescription }
    await refreshCommandLine()
    return nil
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

/// A shell command run as an administrator, with the system's own prompt (only for /usr/local/bin, when the user picked
/// it and the folder needs it).
enum Admin {
  /// `s` in single quotes, for the shell.
  static func quote(_ s: String) -> String { "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'" }
  @MainActor static func run(_ command: String) -> Bool {
    let escaped = command.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    var error: NSDictionary?
    _ = NSAppleScript(source: "do shell script \"\(escaped)\" with administrator privileges")?.executeAndReturnError(&error)
    return error == nil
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
  package static func run(_ exe: String, _ args: [String], timeout: TimeInterval = 30) async -> Result? {
    await withCheckedContinuation { c in
      DispatchQueue.global(qos: .userInitiated).async { c.resume(returning: runNow(exe, args, timeout: timeout)) }
    }
  }

  /// The first candidate that runs and says it's capcomd, else the one a login shell finds. The login service's own
  /// CLI comes first when it's installed (its launchd agent, read only), so the app and its daemon use the same capcomd.
  package static func find(service: String?, bundled: String?) async -> (path: String, version: String)? {
    let env = ProcessInfo.processInfo.environment, home = NSHomeDirectory()
    if let found = await FirstRun.firstAnswering(FirstRun.candidates(home: home, environment: env, service: service, bundled: bundled), version: { await version($0) }) {
      return found
    }
    let shell = env["SHELL"].flatMap { $0.hasPrefix("/") ? $0 : nil } ?? "/bin/zsh"
    guard let r = await run(shell, ["-l", "-i", "-c", "command -v capcomd"], timeout: 8), r.code == 0 else { return nil }
    let path = r.out.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
      .last { $0.hasPrefix("/") && $0.hasSuffix("/capcomd") }
    guard let path, FileManager.default.isExecutableFile(atPath: path), let v = await version(path) else { return nil }
    return (path, v)
  }

  /// PATH as a login shell sets it (GUI apps don't get it): its folders in order.
  package static func loginPath() async -> [String] {
    let env = ProcessInfo.processInfo.environment
    let shell = env["SHELL"].flatMap { $0.hasPrefix("/") ? $0 : nil } ?? "/bin/zsh"
    guard let r = await run(shell, ["-l", "-i", "-c", "printf '\\n%s\\n' \"$PATH\""], timeout: 8), r.code == 0 else { return [] }
    return CLILink.parsePath(r.out)
  }

  package static func version(_ exe: String) async -> String? {
    guard let r = await run(exe, ["--version"], timeout: 15), r.code == 0 else { return nil }
    return FirstRun.parseVersion(r.out)
  }

  private final class Buffer: @unchecked Sendable { var data = Data() }

  private static func runNow(_ exe: String, _ args: [String], timeout: TimeInterval) -> Result? {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: exe)
    p.arguments = args
    var env = ProcessInfo.processInfo.environment
    env["PATH"] = FirstRun.childPath(cli: exe, home: NSHomeDirectory(), inherited: env["PATH"])
    env["NO_COLOR"] = "1"
    env.removeValue(forKey: "CAPCOMD_TOKEN")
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
