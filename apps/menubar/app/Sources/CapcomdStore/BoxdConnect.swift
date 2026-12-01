import Foundation

// Connect boxd (design: ConnectBoxd.dc.html, the board's nine states of Settings > Accounts > Cloud). One button takes a
// person from "Cloud isn't set up" to a working run: the boxd tool signs them in through the browser, capcomd makes its
// own key and keeps it in the Keychain. The daemon runs the flow (`GET/POST/DELETE /v1/sandboxes/boxd/connect`, capability
// `sandboxes.connect`); this file and BoxdFlow.swift are everything the app decides about it, pure and tested: the daemon's
// state and its wire, which buttons each state shows, when to poll, what the Cloud click does once boxd is connected, and
// how a refusal reads. The views (CapcomdSettings/PageAccounts.swift) only draw a `BoxdCard`.

// MARK: wire

/// Where the daemon keeps the key it uses: the Keychain, a file in its home, an environment variable of its own, or the
/// credentials of the boxd machine it runs in. Only the first two are capcomd's to forget.
public enum BoxdKeyHome: String, Sendable, Hashable { case keychain, file, environment, machine }

/// A boxd organisation the person can pick.
public struct BoxdOrg: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var name: String
  public init(id: String, name: String) { self.id = id; self.name = name }
}

/// What the key is, once there is one.
public struct BoxdConnection: Sendable, Hashable {
  public var user: String?
  public var org: String?
  public var keyName: String?
  /// nil from a daemon that doesn't say (read as the Keychain).
  public var storedIn: BoxdKeyHome?
  public init(user: String? = nil, org: String? = nil, keyName: String? = nil, storedIn: BoxdKeyHome? = nil) {
    self.user = user; self.org = org; self.keyName = keyName; self.storedIn = storedIn
  }
  /// capcomd made this key (or was given it by hand) and keeps it: Disconnect forgets it.
  public var isCapcomds: Bool { storedIn == nil || storedIn == .keychain || storedIn == .file }
  /// capcomd knows the key's name, so boxd can be asked to revoke it (a key pasted by hand has none: the daemon refuses).
  public var canRevoke: Bool { isCapcomds && keyName != nil }
}

/// `GET /v1/sandboxes/boxd/connect`: where the daemon's connect flow is.
public enum BoxdConnectState: Sendable, Hashable {
  /// Nothing running. `cliInstalled` / `loggedIn` say what the boxd tool already has, when the daemon knows.
  case idle(cliInstalled: Bool?, loggedIn: Bool?)
  /// The boxd tool isn't on this Mac: installing it needs a yes.
  case needsInstall
  case installing
  /// The browser opened for sign-in; `url` is the daemon's `signinUrl` (only a boxd.sh https page, absent until boxd prints it).
  case waitingForSignIn(url: String?)
  case chooseOrg([BoxdOrg])
  /// Making capcomd's own key (`keyName`, `org` when the daemon says).
  case makingKey(keyName: String?, org: String?)
  case connected(BoxdConnection)
  /// `reason` is the daemon's sentence; `step` the part that failed (install, sign-in, key).
  case failed(reason: String, step: String?)

  /// Nothing more happens without the person (or nothing is running at all).
  public var needsPerson: Bool {
    switch self { case .idle, .needsInstall, .chooseOrg, .connected, .failed: true; default: false }
  }
  /// The daemon is working: installing, waiting for the browser, or making the key.
  public var inMotion: Bool { !needsPerson }
  public var isConnected: Bool { if case .connected = self { return true }; return false }
  var isIdle: Bool { if case .idle = self { return true }; return false }
}

struct BoxdConnectWire: Decodable {
  struct Cli: Decodable { var installed: Bool?; var loggedIn: Bool? }
  var state: String
  var cli: Cli?
  var orgs: [BoxdOrg]?
  var signinUrl: String?
  var user: String?
  var org: String?
  var keyName: String?
  var storedIn: String?
  var reason: String?
  var step: String?
}

public enum BoxdConnectWireDecoding {
  /// nil for a body that isn't `{state, …}`. A state the app doesn't know reads as idle (a newer daemon's step).
  public static func state(_ data: Data) -> BoxdConnectState? {
    guard let w = try? JSONDecoder().decode(BoxdConnectWire.self, from: data) else { return nil }
    func text(_ s: String?) -> String? { s.flatMap { $0.isEmpty ? nil : $0 } }
    switch w.state {
    case "needs-install": return .needsInstall
    case "installing": return .installing
    case "waiting-for-signin": return .waitingForSignIn(url: text(w.signinUrl))
    case "choose-org": return .chooseOrg(w.orgs ?? [])
    case "making-key": return .makingKey(keyName: text(w.keyName), org: text(w.org))
    case "connected":
      return .connected(BoxdConnection(user: text(w.user), org: text(w.org), keyName: text(w.keyName), storedIn: w.storedIn.flatMap(BoxdKeyHome.init(rawValue:))))
    case "failed": return .failed(reason: text(w.reason) ?? "capcomd couldn't connect boxd.", step: text(w.step))
    default: return .idle(cliInstalled: w.cli?.installed, loggedIn: w.cli?.loggedIn)
    }
  }
}

/// A connect request the daemon refused.
public enum BoxdConnectRefused: Error, Sendable, Hashable {
  /// 403: this app's token lacks the `configure` scope.
  case forbidden
  /// 409 (a flow is running already), 422 (a key it won't take) or another refusal: the daemon's sentence.
  case refused(String)
}

/// `GET/POST/DELETE /v1/sandboxes/boxd/connect`, `…/connect/cancel` and `PUT /v1/sandboxes/boxd/key` (capability
/// `sandboxes.connect`, token scope `configure` for everything but the read). A separate port, as the setup ports are, so a
/// fake that doesn't connect needn't know it. Every call answers with the flow's state after it. Throws
/// `BoxdConnectRefused`, `Unauthorized`, or `DetailUnavailable` (`.unsupported` on daemons without the routes).
public protocol BoxdConnecting: Sendable {
  func boxdConnect() async throws -> BoxdConnectState
  /// Starts the flow or continues it: `installCli` is the yes to installing the boxd tool, `org` the organisation picked.
  func startBoxdConnect(installCli: Bool?, org: String?) async throws -> BoxdConnectState
  func cancelBoxdConnect() async throws -> BoxdConnectState
  /// Forgets the key capcomd holds; `revoke` also revokes it in boxd.
  func disconnectBoxd(revoke: Bool) async throws -> BoxdConnectState
  /// The fallback: a key pasted by hand. The daemon checks it with boxd before it keeps it.
  func saveBoxdKey(_ key: String) async throws -> BoxdConnectState
}

// MARK: what the card shows

/// What Settings > Accounts > Cloud draws for the daemon's state: the board's nine cards as data. The view picks the
/// system controls (Button, Picker, ProgressView, SecureField); this says which exist and what they say.
public struct BoxdCard: Equatable, Sendable {
  /// 1 notConnected, 2 needsInstall, 3 installing, 4 waitingForSignIn, 5 chooseOrg, 6 makingKey, 7 connected, 8 failed,
  /// 9 haveKey (the board's numbers); `reading` is before the first answer.
  public enum Stage: Sendable, Hashable { case reading, notConnected, needsInstall, installing, waitingForSignIn, chooseOrg, makingKey, connected, failed, haveKey }
  /// What a button or link does.
  public enum Action: Sendable, Hashable {
    case connect, installAndConnect, cancel, openAgain, continueWithOrg, tryAgain, disconnect, revokeInBoxd, haveKey, back, saveKey
  }
  public struct Control: Equatable, Sendable, Identifiable {
    public var action: Action
    public var title: String
    /// The card's one primary action: the system accent.
    public var prominent: Bool
    public var id: Action { action }
    init(_ action: Action, _ title: String, prominent: Bool = false) { self.action = action; self.title = title; self.prominent = prominent }
  }
  /// The dot and word at the end of the first row ("Not connected", "Connected").
  public struct Status: Equatable, Sendable { public var tone: Tone; public var text: String }

  public var stage: Stage
  public var title: String
  public var detail: String?
  public var status: Status?
  /// A spinner before the title: the card is working.
  public var busy: Bool
  /// A button at the end of the first row (Cancel while installing).
  public var trailing: Control?
  /// The buttons of the second row, then its quiet links.
  public var buttons: [Control]
  public var links: [Control]
  /// The organisations the pop-up offers (stage `chooseOrg`) and the one selected.
  public var orgs: [BoxdOrg]
  public var org: String?
  /// The second row is the key field and its Save (stage `haveKey`).
  public var keyField: Bool
  /// The card's controls wait: a request is on its way.
  public var sending: Bool
  /// The detail is the daemon's complaint about the key (drawn as one).
  public var detailIsProblem: Bool

  init(_ stage: Stage, title: String, detail: String? = nil, status: Status? = nil, busy: Bool = false, trailing: Control? = nil,
       buttons: [Control] = [], links: [Control] = [], orgs: [BoxdOrg] = [], org: String? = nil, keyField: Bool = false, sending: Bool = false,
       detailIsProblem: Bool = false) {
    self.stage = stage; self.title = title; self.detail = detail; self.status = status; self.busy = busy; self.trailing = trailing
    self.buttons = buttons; self.links = links; self.orgs = orgs; self.org = org; self.keyField = keyField; self.sending = sending
    self.detailIsProblem = detailIsProblem
  }

  /// The words of the board (ConnectBoxd.dc.html), in one place.
  enum Words {
    static let name = "boxd", blurb = "Cloud machines for your agents"
    static let notConnected = Status(tone: .empty, text: "Not connected"), connected = Status(tone: .ok, text: "Connected"), notSet = Status(tone: .empty, text: "Not set")
    static let installAsk = "Install the boxd command-line tool?"
    static let installWhy = "capcomd uses it to sign you in and make its key. It comes from boxd.sh and is installed for you only."
    static let installing = "Installing the boxd tool…", installingSub = "From boxd.sh · about a minute"
    static let waiting = "Waiting for you to sign in…", waitingSub = "Your browser opened boxd.sh. Come back here when you are done."
    static let whichOrg = "Which boxd org should capcomd use?", whichOrgSub = "VMs and billing go to this org."
    static let making = "Creating a key just for capcomd…"
    static let keyTitle = "boxd API key", keyHelp = "Paste a key that starts with bxd_"
  }

  static func connectedDetail(_ c: BoxdConnection) -> String {
    var parts = [c.user, c.org].compactMap { $0 }
    let where_: String
    switch c.storedIn ?? .keychain {
    case .keychain: where_ = "kept in the Keychain"
    case .file: where_ = "kept in capcomd's key file"
    case .environment: where_ = "from capcomd's own environment"
    case .machine: where_ = "from this boxd machine's own credentials"
    }
    // A key pasted by hand has no user, org or name (the daemon sends null): "Connected · key kept in the Keychain".
    if let k = c.keyName { parts.append("key \(k), \(where_)") }
    else if parts.isEmpty { parts = ["Connected", "key \(where_)"] }
    else { parts.append("key \(where_)") }
    return parts.joined(separator: " · ")
  }

  /// The failed card's title: which step it was (the daemon's `step` as it names it), else a plain one.
  static func failedTitle(step: String?) -> String {
    let s = (step ?? "").lowercased()
    if s.contains("install") { return "Could not install the boxd tool" }
    if s.contains("sign") || s.contains("login") || s.contains("auth") { return "Could not sign in" }
    if s.contains("key") { return "boxd did not make a key" }
    if s.contains("org") { return "Could not pick a boxd org" }
    return "Could not connect boxd"
  }
}

public enum BoxdPolling {
  /// How often the card reads the flow while it moves (about every 500 ms).
  public static let interval: Duration = .milliseconds(500)
}
