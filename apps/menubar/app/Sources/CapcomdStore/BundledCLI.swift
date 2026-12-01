import Foundation

// The capcomd the app carries (apps/menubar/scripts/build-app.sh puts the single executable for the app's architecture
// at capcomd.app/Contents/Resources/bin/capcomd), and the rule for whose capcomd runs the engine. The pure parts and the
// link in a bin folder live here (tested with temp folders); CapcomdUI/AppSession.swift runs them.
//
// The rule (README "Which capcomd runs the engine"; ~/.capcomd is shared by every capcomd, whichever runs):
//   1. CAPCOMD_CLI, when set, is used for everything (development).
//   2. The login service (launchd dev.capcomd.engine) decides. When it runs this app's capcomd, or an app's capcomd that
//      is gone (the app moved), the engine is the app's: the app reinstalls a moved one from its own copy, and restarts
//      the engine when its version isn't the app's (after an update).
//   3. When the service runs any other capcomd (npm, Bun, Homebrew, install.sh, another copy of the app), the app uses
//      that one and changes nothing; Settings says which runs and offers "Use the app's capcomd", which reinstalls the
//      service from the app's copy.
//   4. A development checkout's service (`bun …/src/cli/index.ts serve` outside node_modules) is never touched: no
//      restart, no reinstall, no offer.
//   5. No service: the app's capcomd starts one when asked (onboarding, Start capcomd). An engine someone runs in a
//      terminal (`capcomd serve`) is left alone.

public enum BundledCLI {
  /// Inside the app bundle.
  public static let relativePath = "Contents/Resources/bin/capcomd"

  public static func path(inBundle bundle: String) -> String {
    (bundle.hasSuffix("/") ? String(bundle.dropLast()) : bundle) + "/" + relativePath
  }

  /// `path` is the capcomd some copy of the app carries (<any name>.app/Contents/Resources/bin/capcomd).
  public static func isAppCopy(_ path: String) -> Bool {
    let tail = "/" + relativePath
    guard path.hasSuffix(tail) else { return false }
    return path.dropLast(tail.count).hasSuffix(".app")
  }

  /// Gatekeeper runs a quarantined app from Downloads at a random read-only path (App Translocation) until it is moved:
  /// nothing can point at that path, so its capcomd isn't offered to the login service or PATH.
  public static func translocated(_ path: String) -> Bool { path.contains("/AppTranslocation/") }

  /// The app's own capcomd, when the app at `bundle` carries one it can use: an app bundle, not translocated, executable.
  public static func find(bundle: String, isExecutable: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) }) -> String? {
    guard bundle.hasSuffix(".app") || bundle.hasSuffix(".app/") else { return nil }
    let p = path(inBundle: bundle)
    guard !translocated(p), isExecutable(p) else { return nil }
    return p
  }
}

/// The login service's launchd agent (`capcomd service install`), read only: what it runs and how.
public struct ServiceAgent: Equatable, Sendable {
  /// The capcomd it runs: the argument before `serve` (the single executable, or the package entry bun runs).
  public var program: String
  /// `serve --port N`; nil: the default.
  public var port: Int?
  /// RunAtLoad: started at login (`service install`), or only when started (`--no-login`).
  public var atLogin: Bool

  public init(program: String, port: Int? = nil, atLogin: Bool = true) { self.program = program; self.port = port; self.atLogin = atLogin }

  public static func parse(_ plist: Data) -> ServiceAgent? {
    guard let o = (try? PropertyListSerialization.propertyList(from: plist, format: nil)) as? [String: Any],
          let argv = o["ProgramArguments"] as? [String], let i = argv.firstIndex(of: "serve"), i > 0, !argv[i - 1].isEmpty else { return nil }
    var port: Int?
    if let p = argv.firstIndex(of: "--port"), p + 1 < argv.count { port = Int(argv[p + 1]) }
    return ServiceAgent(program: argv[i - 1], port: port, atLogin: (o["RunAtLoad"] as? Bool) ?? true)
  }

  /// `service install` with the same port and login choice: what "Use the app's capcomd" and a moved app's repair run.
  public var installArguments: [String] {
    FirstRun.serviceArguments(atLogin: atLogin) + (port.map { ["--port", String($0)] } ?? [])
  }
}

/// Whose capcomd runs the engine as the login service (the rule above).
public enum EngineOwner: Equatable, Sendable {
  /// No login service.
  case none
  /// This app's capcomd.
  case app
  /// An app's capcomd that is gone (the app moved or was replaced): reinstalled from this app's copy without asking.
  case movedApp(String)
  /// Another capcomd (its program): left alone; Settings offers to switch.
  case other(String)
  /// A development checkout: never touched.
  case checkout(String)

  public static func of(service: String?, bundled: String?, exists: (String) -> Bool = { FileManager.default.fileExists(atPath: $0) },
                        resolve: (String) -> String = FirstRun.realPath) -> EngineOwner {
    guard let service, !service.isEmpty else { return .none }
    if isCheckout(service) { return .checkout(service) }
    if let bundled {
      if resolve(service) == resolve(bundled) { return .app }
      if BundledCLI.isAppCopy(service) && !exists(service) { return .movedApp(service) }
    }
    return .other(service)
  }

  /// `bun <checkout>/src/cli/index.ts serve`: a capcomd checkout, not an npm or Bun install (those are in node_modules).
  public static func isCheckout(_ program: String) -> Bool {
    program.hasSuffix("/src/cli/index.ts") && !program.contains("/node_modules/")
  }

  /// "Use the app's capcomd" is offered.
  public var offersSwitch: Bool { if case .other = self { return true }; return false }
  /// Settings' one line: which capcomd runs the engine when it isn't the app's. `path`: as people know it (`tilde`);
  /// `version`: the engine's, when known.
  public func notice(version: String?, path: String, app: String) -> String? {
    let v = version.map { " \($0)" } ?? ""
    switch self {
    case .other: return "capcomd\(v) from \(path) is running; this app is \(app)"
    case .checkout: return "capcomd\(v) from a checkout (\(path)) is running; this app is \(app)"
    case .none, .app, .movedApp: return nil
    }
  }
}

/// What the app does about its engine at launch (and when the engine it reaches reports a version), once each.
public enum EngineSync {
  public enum Action: Equatable, Sendable { case none, restart, reinstall }
  /// `.app` whose daemon isn't the app's version (an update left the old engine running): restart it. `.movedApp`:
  /// reinstall the service from this app's capcomd. Nothing for anything else, and nothing twice (`tried`).
  public static func action(owner: EngineOwner, app: String?, daemon: String?, tried: Bool) -> Action {
    guard !tried else { return .none }
    switch owner {
    case .movedApp: return .reinstall
    case .app:
      guard let app, let daemon, SemVer(app) != nil, app != daemon else { return .none }
      return .restart
    case .none, .other, .checkout: return .none
    }
  }
  /// `capcomd service restart --json`: restarted and running.
  public static func parseRestart(_ out: String) -> Bool {
    guard let d = out.data(using: .utf8), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return false }
    return o["restarted"] as? Bool == true && o["running"] as? Bool == true
  }
  public static let restartArguments = ["service", "restart", "--json"]
}

/// `capcomd` on the user's PATH: a link to the app's capcomd, in ~/.local/bin by default (no admin), or /usr/local/bin
/// when the user picks it (with the system's admin prompt, AppSession).
public enum CLILink {
  public static func defaultDir(home: String) -> String { (home.hasSuffix("/") ? String(home.dropLast()) : home) + "/.local/bin" }
  public static let systemDir = "/usr/local/bin"
  public static func linkPath(dir: String) -> String { (dir.hasSuffix("/") ? String(dir.dropLast()) : dir) + "/capcomd" }

  /// What is at `<dir>/capcomd`.
  public enum State: Equatable, Sendable {
    /// Nothing.
    case none
    /// A link to this app's capcomd.
    case ours
    /// A link to an app's capcomd that no longer exists (the app moved): ours, repaired without asking.
    case stale(target: String)
    /// A link to another copy of the app's capcomd that exists.
    case otherApp(target: String)
    /// Something that isn't ours: a file, or a link to another capcomd. Replaced only when the user confirms.
    case foreign(String)

    /// Linking here needs no question: nothing there, our link, or our stale one.
    public var free: Bool { switch self { case .none, .ours, .stale: return true; default: return false } }
  }

  /// The link's target, absolute (a relative link is read against its folder); nil: not a link.
  public static func target(_ link: String, fm: FileManager = .default) -> String? {
    guard let attrs = try? fm.attributesOfItem(atPath: link), attrs[.type] as? FileAttributeType == .typeSymbolicLink,
          let t = try? fm.destinationOfSymbolicLink(atPath: link) else { return nil }
    if t.hasPrefix("/") { return t }
    return ((link as NSString).deletingLastPathComponent as NSString).appendingPathComponent(t)
  }

  public static func state(dir: String, bundled: String, fm: FileManager = .default, resolve: (String) -> String = FirstRun.realPath) -> State {
    let link = linkPath(dir: dir)
    if let t = target(link, fm: fm) {
      if t == bundled || resolve(t) == resolve(bundled) { return .ours }
      if BundledCLI.isAppCopy(t) { return fm.fileExists(atPath: t) ? .otherApp(target: t) : .stale(target: t) }
      return .foreign(t)
    }
    // Not a link: a file (or folder) someone put there, or nothing.
    return (try? fm.attributesOfItem(atPath: link)) == nil ? .none : .foreign(link)
  }

  /// Where `capcomd` resolves for a shell with `dirs` as its PATH: the first executable `<dir>/capcomd`.
  public static func first(on dirs: [String], isExecutable: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) }) -> String? {
    for d in dirs where !d.isEmpty { let p = linkPath(dir: d); if isExecutable(p) { return p } }
    return nil
  }

  /// The first capcomd on PATH that isn't this app's: the one the user has (npm, Bun, Homebrew, install.sh).
  public static func other(on dirs: [String], bundled: String, isExecutable: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) },
                           resolve: (String) -> String = FirstRun.realPath) -> String? {
    let mine = resolve(bundled)
    for d in dirs where !d.isEmpty {
      let p = linkPath(dir: d)
      if isExecutable(p) && resolve(p) != mine { return p }
    }
    return nil
  }

  /// Whether a link in `dir` is what `capcomd` runs in a shell with `dirs` as PATH.
  public enum Precedence: Equatable, Sendable {
    case first
    /// Another capcomd comes earlier on PATH.
    case behind(String)
    /// `dir` isn't on PATH.
    case notOnPath
  }
  public static func precedence(dir: String, on dirs: [String], bundled: String,
                                isExecutable: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) },
                                resolve: (String) -> String = FirstRun.realPath) -> Precedence {
    let norm = { (d: String) in d.count > 1 && d.hasSuffix("/") ? String(d.dropLast()) : d }
    let want = norm(dir)
    guard dirs.map(norm).contains(want) else { return .notOnPath }
    let mine = resolve(bundled)
    for d in dirs.map(norm) {
      if d == want { return .first }
      let p = linkPath(dir: d)
      if isExecutable(p) && resolve(p) != mine { return .behind(p) }
    }
    return .first
  }

  public enum LinkError: Error, Equatable, Sendable {
    /// Something that isn't ours is there; `link(replace: true)` moves it aside.
    case occupied(String)
    /// The folder can't be written without an administrator (/usr/local/bin).
    case needsAdmin
    case failed(String)
  }

  /// Links `<dir>/capcomd` to `bundled`, making the folder if needed. Our link and a stale one are replaced; anything
  /// else only with `replace`, and then it is moved aside to `capcomd.previous` (never deleted). Returns where it went.
  @discardableResult
  public static func link(bundled: String, dir: String, replace: Bool = false, fm: FileManager = .default,
                          resolve: (String) -> String = FirstRun.realPath) throws -> String? {
    let path = linkPath(dir: dir)
    var aside: String?
    do {
      try fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
      switch state(dir: dir, bundled: bundled, fm: fm, resolve: resolve) {
      case .ours where target(path, fm: fm) == bundled: return nil
      case .none: break
      case .ours, .stale: try fm.removeItem(atPath: path)
      case .otherApp(let what), .foreign(let what):
        guard replace else { throw LinkError.occupied(what) }
        let to = path + ".previous"
        if (try? fm.attributesOfItem(atPath: to)) != nil { try fm.removeItem(atPath: to) }
        try fm.moveItem(atPath: path, toPath: to)
        aside = to
      }
      try fm.createSymbolicLink(atPath: path, withDestinationPath: bundled)
      return aside
    } catch let e as LinkError {
      throw e
    } catch let e as NSError where e.domain == NSCocoaErrorDomain && [NSFileWriteNoPermissionError, NSFileWriteVolumeReadOnlyError].contains(e.code) {
      throw LinkError.needsAdmin
    } catch let e as NSError where e.domain == NSPOSIXErrorDomain && (e.code == Int(EACCES) || e.code == Int(EPERM)) {
      throw LinkError.needsAdmin
    } catch {
      throw LinkError.failed((error as NSError).localizedDescription)
    }
  }

  /// Removes `<dir>/capcomd` only when it is a link to an app's capcomd (this app's, or a stale one). Anything else stays.
  /// True when it removed it.
  @discardableResult
  public static func unlink(dir: String, bundled: String, fm: FileManager = .default, resolve: (String) -> String = FirstRun.realPath) throws -> Bool {
    switch state(dir: dir, bundled: bundled, fm: fm, resolve: resolve) {
    case .ours, .stale:
      do { try fm.removeItem(atPath: linkPath(dir: dir)) } catch let e as NSError where e.domain == NSCocoaErrorDomain && e.code == NSFileWriteNoPermissionError {
        throw LinkError.needsAdmin
      }
      return true
    case .none, .otherApp, .foreign: return false
    }
  }

  // MARK: PATH

  /// PATH as a login shell prints it (`printf %s "$PATH"`; an interactive shell may print other lines first).
  public static func parsePath(_ out: String) -> [String] {
    let line = out.split(whereSeparator: \.isNewline).map(String.init).last { $0.contains("/") } ?? ""
    return line.split(separator: ":").map(String.init).filter { !$0.isEmpty }
  }

  /// The line that puts `dir` first on PATH, as other tools add it: export PATH="$HOME/.local/bin:$PATH".
  public static func pathLine(dir: String, home: String) -> String {
    let h = home.hasSuffix("/") ? String(home.dropLast()) : home
    let d = dir.hasPrefix(h + "/") ? "$HOME" + dir.dropFirst(h.count) : dir
    return "export PATH=\"\(d):$PATH\""
  }

  /// The startup file a login shell reads, for `shell` ($SHELL): ~/.zshrc for zsh, ~/.bash_profile for bash. nil: the
  /// line is shown to copy instead.
  public static func rcFile(shell: String?, home: String) -> String? {
    let h = home.hasSuffix("/") ? String(home.dropLast()) : home
    switch (shell as NSString?)?.lastPathComponent {
    case "zsh": return h + "/.zshrc"
    case "bash": return h + "/.bash_profile"
    default: return nil
    }
  }

  /// Appends `line` to `rc` once, under a comment saying who added it. False when the line was already there.
  @discardableResult
  public static func addLine(_ line: String, to rc: String, fm: FileManager = .default) throws -> Bool {
    let now = (try? String(contentsOfFile: rc, encoding: .utf8)) ?? ""
    if now.split(whereSeparator: \.isNewline).contains(where: { $0.trimmingCharacters(in: .whitespaces) == line }) { return false }
    let add = (now.isEmpty || now.hasSuffix("\n") ? "" : "\n") + "\n# Added by capcomd (Settings › General › Command Line Tool)\n\(line)\n"
    if fm.fileExists(atPath: rc) {
      let h = try FileHandle(forWritingTo: URL(fileURLWithPath: rc))
      defer { try? h.close() }
      try h.seekToEnd()
      try h.write(contentsOf: Data(add.utf8))
    } else {
      try add.write(toFile: rc, atomically: true, encoding: .utf8)
    }
    return true
  }

  /// `path` with the home folder as `~`.
  public static func tilde(_ path: String, home: String) -> String {
    let h = home.hasSuffix("/") ? String(home.dropLast()) : home
    return path == h ? "~" : path.hasPrefix(h + "/") ? "~" + path.dropFirst(h.count) : path
  }
}

/// What Settings shows about the app's capcomd: the command on PATH (General › Command Line Tool) and whose capcomd runs
/// the engine (capcomd › Service). AppSession fills it; the bench sets one.
public struct CommandLineStatus: Equatable, Sendable {
  /// This build carries capcomd (a `swift run` build and a translocated app don't).
  public var available: Bool
  public var linkDir: String
  public var link: CLILink.State
  /// Where the link stands on the login shell's PATH; nil: not looked yet.
  public var precedence: CLILink.Precedence?
  /// The first other capcomd on PATH, and its version.
  public var other: String?
  public var otherVersion: String?
  public var engine: EngineOwner
  public var engineVersion: String?
  /// The engine's capcomd as people know it (~/.bun/bin/capcomd).
  public var enginePath: String?
  public var appVersion: String

  public init(available: Bool, linkDir: String, link: CLILink.State = .none, precedence: CLILink.Precedence? = nil, other: String? = nil,
              otherVersion: String? = nil, engine: EngineOwner = .none, engineVersion: String? = nil, enginePath: String? = nil, appVersion: String) {
    self.available = available; self.linkDir = linkDir; self.link = link; self.precedence = precedence; self.other = other
    self.otherVersion = otherVersion; self.engine = engine; self.engineVersion = engineVersion; self.enginePath = enginePath; self.appVersion = appVersion
  }

  public var linkPath: String { CLILink.linkPath(dir: linkDir) }
  public var installed: Bool { link == .ours }
  /// Settings › capcomd › Service's line, when another capcomd runs the engine.
  public var engineNotice: String? {
    guard available || engine != .none else { return nil }
    return engine.notice(version: engineVersion, path: enginePath ?? "?", app: appVersion)
  }
  /// The first-run hint offers Install: nothing to ask (no other capcomd on PATH, the place is free).
  public var offersQuickInstall: Bool { available && !installed && link.free && other == nil }
}
