import Foundation

// The app's daemon token, kept in a private file in capcomd's home (`~/.capcomd/app-token`, or `$CAPCOMD_HOME/app-token`)
// instead of the login Keychain. The app is ad hoc signed, so every build is a new code identity to the Keychain, and
// macOS asked for the Mac password the first time a build read an item an older one made. A file asks nothing. It is
// mode 0600 in a directory made 0700, like the CLI's own token (`clients/cli.token`), so other users can't read it; any
// process running as this user can, which the Keychain's per-app access list used to prevent.
//
// The old Keychain item is never read (reading it is what asks) and never deleted (deleting it asks too). The pure parts
// live here; CapcomdUI/AppSession.swift uses them.

/// Where the token is kept (the file; a fake in tests).
public protocol TokenStoring: Sendable {
  /// The saved token, nil when there is none (no file, or an empty one).
  func read() -> String?
  func save(_ token: String) -> Bool
  /// Deletes the saved token. True when none is left.
  func forget() -> Bool
}

public struct TokenFile: TokenStoring {
  public static let name = "app-token"

  public let path: String
  public init(path: String) { self.path = path }

  /// Where the token file is, resolved as the socket is (CapcomdUI/Connection.swift): the app's `capcomd.tokenPath`
  /// default (`-capcomd.tokenPath PATH`, the file's full path: how a test copy of the app keeps off the real one), else
  /// `$CAPCOMD_HOME/app-token`, else `~/.capcomd/app-token`. (`CAPCOMD_TOKEN` comes before all of them: TokenReader.) A
  /// leading `~/` is the home directory. With the default set, no other path is ever read or written.
  public static func defaultPath(environment: [String: String], defaults: String? = nil, home: String) -> String {
    func expand(_ p: String) -> String {
      let full = p.hasPrefix("~/") ? (home as NSString).appendingPathComponent(String(p.dropFirst(2))) : p
      return (full as NSString).standardizingPath
    }
    if let d = defaults, !d.isEmpty { return expand(d) }
    let dir: String
    if let h = environment["CAPCOMD_HOME"], !h.isEmpty { dir = expand(h) }
    else { dir = (home as NSString).appendingPathComponent(".capcomd") }
    return (dir as NSString).appendingPathComponent(name)
  }

  public func read() -> String? {
    guard let d = FileManager.default.contents(atPath: path) else { return nil }
    let t = String(decoding: d, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : t
  }

  /// Writes the token to a new file beside the real one, made 0600 before the secret goes in, then renames it over: a
  /// reader sees the old token or the new one, never half of one, and the secret is never in a file others can read.
  public func save(_ token: String) -> Bool {
    let dir = (path as NSString).deletingLastPathComponent
    do { try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]) }
    catch { return false }
    let tmp = (dir as NSString).appendingPathComponent(".\(TokenFile.name).\(getpid()).\(UUID().uuidString.prefix(8)).tmp")
    let fd = open(tmp, O_WRONLY | O_CREAT | O_EXCL, 0o600)
    guard fd >= 0 else { return false }
    var ok = fchmod(fd, 0o600) == 0   // whatever the umask said
    if ok {
      let bytes = Array(token.utf8)
      var done = 0
      while done < bytes.count {
        let n = bytes[done...].withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
        if n <= 0 { ok = false; break }
        done += n
      }
    }
    if ok { ok = fsync(fd) == 0 }
    if close(fd) != 0 { ok = false }
    if ok { ok = rename(tmp, path) == 0 }
    if !ok { unlink(tmp) }
    return ok
  }

  public func forget() -> Bool {
    if unlink(path) == 0 { return true }
    return errno == ENOENT
  }
}

/// Where the launch's token came from.
public enum TokenSourceResult: Equatable, Sendable {
  /// `CAPCOMD_TOKEN` (development): nothing is read, saved or paired.
  case environment(String)
  /// The saved one.
  case saved(String)
  /// Nothing saved: the app pairs (or takes a pasted token).
  case none
}

/// The one place the app loads and saves its token. The window and the menu bar item share one AppSession, which owns one
/// reader, so a load that is out is joined, never repeated, and a save waits for it.
public actor TokenReader {
  /// `CAPCOMD_TOKEN`, when set and not empty. It comes before the file.
  public nonisolated let environmentToken: String?

  private let store: TokenStoring
  private var inflight: Task<String?, Never>?
  /// How many loads reached the store (for tests).
  public private(set) var loads = 0

  public init(store: TokenStoring, environment: [String: String] = [:]) {
    self.store = store
    environmentToken = environment["CAPCOMD_TOKEN"].flatMap { $0.isEmpty ? nil : $0 }
  }

  /// The token: the environment's, else the saved one, read off the actor's thread. Callers that ask while a load is out
  /// wait for it and share its answer; one that asks later loads again (another copy of the app may have paired since).
  public func resolve() async -> TokenSourceResult {
    if let e = environmentToken { return .environment(e) }
    let answer: String?
    if let t = inflight {
      answer = await t.value
    } else {
      // Set before any suspension, so a second caller always finds this load.
      let store = store
      let t = Task.detached(priority: .userInitiated) { store.read() }
      inflight = t
      loads += 1
      answer = await t.value
      inflight = nil
    }
    return answer.map(TokenSourceResult.saved) ?? .none
  }

  /// Saves `token` after any load that is out.
  public func save(_ token: String) async -> Bool {
    if let t = inflight { _ = await t.value }
    let store = store
    return await Task.detached(priority: .userInitiated) { store.save(token) }.value
  }

  /// Deletes the saved token.
  public func forget() async -> Bool {
    if let t = inflight { _ = await t.value }
    let store = store
    return await Task.detached(priority: .userInitiated) { store.forget() }.value
  }
}
