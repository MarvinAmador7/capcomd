import Foundation

/// Settings › Accounts, one row per AI: what its logins add up to across the places it runs (the summary line and the
/// one button), and the places themselves for the "Places" disclosure. Pure: made from the login rows the page already
/// has, so it says only what those rows say.
public struct AccountSummary: Sendable, Hashable {
  public enum State: Sendable, Hashable {
    /// Logged in wherever capcomd manages the login.
    case ready
    /// Logged in on some places, not on others.
    case partial
    /// Not logged in anywhere.
    case none
    /// Nothing says (only this Mac, whose login capcomd doesn't manage, or a daemon that can't say).
    case unknown
  }
  public enum Kind: Sendable, Hashable { case cloud, docker, mac, other }

  /// One place of the disclosure.
  public struct Place: Sendable, Hashable, Identifiable {
    public var row: LoginRow
    public var kind: Kind
    /// "Cloud", "Cloud · boxd" (several clouds), "Isolated (Docker)", "This Mac".
    public var name: String
    /// "Logged in with your Claude plan", "Not logged in", "Uses your Mac's own login".
    public var status: String
    /// The daemon's sentence about the login, when it has one.
    public var detail: String?
    /// The row's tooltip: that sentence, or (this Mac) why there is no button.
    public var help: String?
    public var isReady: Bool
    public var needsLogin: Bool
    /// This Mac, when nothing says how it is logged in: capcomd uses the login made in Terminal and doesn't manage it.
    public var unmanaged: Bool
    /// The place's own button; nil on this Mac.
    public var action: Action?
    public var id: String { row.id }
  }

  /// The places of one kind. `title` is set when the kind has several places ("Cloud"); a single place has no heading.
  public struct Group: Sendable, Hashable, Identifiable {
    public static let collapsed = 3
    public var kind: Kind
    public var title: String?
    public var places: [Place]
    public var id: String { "\(kind)" }
    /// How many places "and N more…" stands for.
    public var more: Int { max(0, places.count - Self.collapsed) }
    public var moreLabel: String? { more > 0 ? "and \(more) more…" : nil }
    public func visible(expanded: Bool) -> [Place] { expanded ? places : Array(places.prefix(Self.collapsed)) }
  }

  public struct Action: Sendable, Hashable {
    public enum Kind: Sendable, Hashable { case logIn, logInAgain }
    public var kind: Kind
    /// The place it logs in to (its command goes to Terminal).
    public var row: LoginRow
    /// The row's one prominent action: the AI isn't logged in anywhere.
    public var prominent: Bool
    public var title: String { kind == .logIn ? "Log In…" : "Log In Again…" }
  }

  public var provider: String
  public var state: State
  /// Places with a login.
  public var ready: Int
  /// Places that need one. This Mac is never one of them while nothing says how it is logged in.
  public var needing: Int
  /// "Claude plan", "API key": how the AI is logged in, when every login is of that one sort.
  public var detail: String?
  /// The one line under the AI's name. It counts places and never lists them.
  public var line: String
  /// The row's one button; nil when there is nothing to log in to (only this Mac).
  public var primary: Action?
  public var groups: [Group]
  public var placeCount: Int { groups.reduce(0) { $0 + $1.places.count } }
  public var places: [Place] { groups.flatMap(\.places) }

  public static let macStatus = "Uses your Mac's own login"
  public static let macHelp = "capcomd does not manage the login on this Mac. It uses the one you made in Terminal."

  /// `rows`: one AI's login rows, in the page's order. `descriptors`: the places as the daemon describes them (their kind
  /// and vendor), when it does. `preferred`: the place new runs go to, which Log In… picks first among those that need one.
  public init(provider: String, rows: [LoginRow], descriptors: [SandboxDescriptor] = [], preferred: String? = nil) {
    self.provider = provider
    let kinds = rows.map { Self.kind($0.sandbox, descriptors) }
    let clouds = zip(rows, kinds).filter { $0.1 == .cloud }.map(\.0.sandbox)
    var places: [Place] = zip(rows, kinds).map { row, kind in
      let unmanaged = kind == .mac && row.state == .unknown
      let ready = row.isLoggedIn
      // An unknown login elsewhere is not counted either way: the row only offers to log in.
      let needs = row.state == .notLoggedIn
      let action: Action? = kind == .mac ? nil : Action(kind: ready ? .logInAgain : .logIn, row: row, prominent: false)
      return Place(row: row, kind: kind, name: Self.name(row.sandbox, kind: kind, descriptors, clouds: clouds),
                   status: unmanaged ? Self.macStatus : Self.status(row), detail: row.detail, help: unmanaged ? Self.macHelp : row.detail,
                   isReady: ready, needsLogin: needs, unmanaged: unmanaged, action: action)
    }
    // Places needing attention first; otherwise the page's order.
    places = places.enumerated().sorted { a, b in (a.element.needsLogin ? 0 : 1, a.offset) < (b.element.needsLogin ? 0 : 1, b.offset) }.map(\.element)

    ready = places.filter(\.isReady).count
    needing = places.filter(\.needsLogin).count
    let unsaid = places.filter { !$0.isReady && !$0.needsLogin && !$0.unmanaged }.count
    state = needing > 0 ? (ready > 0 ? .partial : .none) : ready > 0 ? .ready : .unknown

    let readyStates = Set(places.filter(\.isReady).map(\.row.state))
    if readyStates == [.plan] { detail = Self.plan(provider).map { "\($0) plan" } ?? "Plan" }
    else if readyStates == [.apiKey] { detail = "API key" }
    else { detail = nil }

    let n = { (c: Int) in "\(c) \(c == 1 ? "place" : "places")" }
    switch state {
    case .ready: line = (unsaid == 0 ? "Ready everywhere" : "Ready on \(n(ready))") + (detail.map { " · \($0)" } ?? "")
    case .partial: line = "Needs a login on \(n(needing)) · ready on \(ready)"
    case .none: line = "Not logged in"
    case .unknown: line = unsaid == 0 && places.contains(where: \.unmanaged) ? Self.macStatus : "Unknown"
    }

    let managed = places.filter { $0.action != nil }
    let needy = managed.filter(\.needsLogin)
    if let p = needy.first(where: { $0.row.sandbox == preferred }) ?? needy.first {
      primary = Action(kind: .logIn, row: p.row, prominent: state == .none)
    } else if let p = managed.first(where: { !$0.isReady }) {
      primary = Action(kind: .logIn, row: p.row, prominent: false)
    } else if let p = managed.first {
      primary = Action(kind: .logInAgain, row: p.row, prominent: false)
    } else {
      primary = nil
    }

    // By kind once a kind has several places; a kind with a place that needs a login comes first.
    let byKind = Dictionary(grouping: places, by: \.kind)
    if byKind.values.contains(where: { $0.count > 1 }) {
      var order: [Kind] = []
      for p in places where !order.contains(p.kind) { order.append(p.kind) }
      groups = order.map { k in
        let ps = byKind[k] ?? []
        return Group(kind: k, title: ps.count > 1 ? Self.groupTitle(k) : nil, places: ps)
      }
    } else {
      groups = places.isEmpty ? [] : [Group(kind: places[0].kind, title: nil, places: places)]
    }
  }

  // MARK: names (this page only)

  public static func kind(_ sandbox: String, _ descriptors: [SandboxDescriptor] = []) -> Kind {
    switch sandbox {
    case "host": return .mac
    case "docker": return .docker
    case "boxd": return .cloud
    default:
      // Another place: a cloud when the daemon says so (it reads any kind but "local" as cloud), else by its own name.
      guard let d = descriptors.first(where: { $0.name == sandbox }) else { return .other }
      return d.kindName == "local" ? .other : .cloud
    }
  }

  /// "Cloud", "Isolated (Docker)", "This Mac"; another place by its label. With several clouds (`clouds`: their names) each
  /// says which: its vendor ("Cloud · boxd"), or its own name when two share a vendor (two accounts).
  public static func name(_ sandbox: String, kind: Kind, _ descriptors: [SandboxDescriptor] = [], clouds: [String] = []) -> String {
    let d = descriptors.first { $0.name == sandbox }
    switch kind {
    case .mac: return "This Mac"
    case .docker: return "Isolated (Docker)"
    case .cloud:
      guard clouds.count > 1 else { return "Cloud" }
      let vendor = { (n: String) in descriptors.first { $0.name == n }?.vendor ?? n }
      let mine = vendor(sandbox)
      return "Cloud · \(clouds.filter { vendor($0) == mine }.count > 1 ? sandbox : mine)"
    case .other: return d?.label ?? sandbox
    }
  }

  static func groupTitle(_ kind: Kind) -> String {
    switch kind { case .cloud: "Cloud"; case .docker: "Isolated (Docker)"; case .mac: "This Mac"; case .other: "Other places" }
  }

  /// Whose plan a subscription login uses.
  public static func plan(_ provider: String) -> String? { provider == "codex" ? "ChatGPT" : provider == "claude" ? "Claude" : nil }

  /// One place's login, in words. fx's plan login (Vercel or Grok) isn't named: the daemon's detail says which.
  public static func status(_ row: LoginRow) -> String {
    switch row.state {
    case .plan: plan(row.provider).map { "Logged in with your \($0) plan" } ?? "Logged in with a plan"
    case .apiKey: "Using an API key"
    case .loggedIn: "Logged in"
    case .notLoggedIn: "Not logged in"
    case .unknown: "Unknown"
    }
  }
}
