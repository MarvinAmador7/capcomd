import Foundation
import CapcomdThread

/// Server's decision record (200 body, and `Error.decision` on 409 already_decided).
public struct DecisionRecord: Codable, Sendable, Hashable {
  public var approvalId: String
  public var status: String
  public var decidedBy: By?
  public var decidedAt: String?
  public var reason: String?
  public struct By: Codable, Sendable, Hashable { public var clientId: String; public var principal: String
    public init(clientId: String, principal: String) { self.clientId = clientId; self.principal = principal } }
  public init(approvalId: String, status: String, decidedBy: By? = nil, decidedAt: String? = nil, reason: String? = nil) {
    self.approvalId = approvalId; self.status = status; self.decidedBy = decidedBy; self.decidedAt = decidedAt; self.reason = reason
  }
}

public enum DecideOutcome: Sendable, Hashable {
  case decided(DecisionRecord)
  /// 409 `already_decided`: someone else (or an earlier key) decided first; carries the existing decision.
  case alreadyDecided(DecisionRecord?)
  /// 409 `idempotency_conflict`: this key was used with a different body.
  case idempotencyConflict(String)
}

/// `POST /v1/approvals/{id}/decision` with `Idempotency-Key`. Throwing means transport failure (safe to retry with the same key).
public protocol ApprovalDeciding: Sendable {
  func decide(approvalId: String, decision: ApprovalDecision, idempotencyKey: String) async throws -> DecideOutcome
}

public protocol SubscriptionHandle: Sendable { func cancel() }

/// Opens `GET /v1/streams/{scope}/events` resuming after `after`, delivering parsed frames in order.
public protocol StreamSubscribing: Sendable {
  func subscribe(scope: String, after: Int, onFrame: @escaping @Sendable (StreamFrame) async -> Void) -> SubscriptionHandle
  /// `feed: "lifecycle"` opens `?feed=lifecycle&activity=1` (run scopes only): snapshot, then run/agent/approval lifecycle
  /// events plus live, ephemeral `agent.activity_changed` frames.
  func subscribe(scope: String, feed: String?, after: Int, onFrame: @escaping @Sendable (StreamFrame) async -> Void) -> SubscriptionHandle
  /// `thread: true` adds `&thread=1`: live, ephemeral `agent.thread_item_changed` frames for every agent of the run.
  func subscribe(scope: String, feed: String?, thread: Bool, after: Int, onFrame: @escaping @Sendable (StreamFrame) async -> Void) -> SubscriptionHandle
}
public extension StreamSubscribing {
  func subscribe(scope: String, feed: String?, after: Int, onFrame: @escaping @Sendable (StreamFrame) async -> Void) -> SubscriptionHandle {
    feed == nil ? subscribe(scope: scope, after: after, onFrame: onFrame) : NoSubscription()
  }
  func subscribe(scope: String, feed: String?, thread: Bool, after: Int, onFrame: @escaping @Sendable (StreamFrame) async -> Void) -> SubscriptionHandle {
    subscribe(scope: scope, feed: feed, after: after, onFrame: onFrame)
  }
}
struct NoSubscription: SubscriptionHandle { func cancel() {} }

/// Thrown by adapters when the daemon answers 401; the app reopens the token prompt.
public struct Unauthorized: Error, Sendable { public init() {} }

/// Tiny persistence seam for UI choices (UserDefaults on macOS, in-memory in tests).
public protocol PreferenceStoring: AnyObject { func string(forKey: String) -> String?; func set(_ v: String?, forKey: String) }
public final class InMemoryPreferences: PreferenceStoring {
  var d: [String: String] = [:]
  public init() {}
  public func string(forKey k: String) -> String? { d[k] }
  public func set(_ v: String?, forKey k: String) { d[k] = v }
}

public enum DrillView: String, Sendable { case activity, trace }
/// The drill-down's lower pane: one of Log or Files at a time (remembered).
public enum DetailTab: String, Sendable { case log, files }

/// Remembered UI choices (SPEC §4.3: Activity · Trace remembered globally; strip collapse remembered per user).
public final class UIPreferences {
  let store: PreferenceStoring
  public init(store: PreferenceStoring) { self.store = store }
  public var drillView: DrillView {
    get { store.string(forKey: "drillView").flatMap(DrillView.init(rawValue:)) ?? .activity }
    set { store.set(newValue.rawValue, forKey: "drillView") }
  }
  public var detailTab: DetailTab {
    get { store.string(forKey: "detailTab").flatMap(DetailTab.init(rawValue:)) ?? .log }
    set { store.set(newValue.rawValue, forKey: "detailTab") }
  }
  /// The project folder last used to start a run when the daemon had no default repository.
  public var startRepo: String? {
    get { store.string(forKey: "startRepo") }
    set { store.set(newValue, forKey: "startRepo") }
  }
  /// The AI last picked to drive new runs ("claude", "codex"); nil: the project's planner as configured.
  public var startDriver: String? {
    get { store.string(forKey: "startDriver") }
    set { store.set(newValue, forKey: "startDriver") }
  }
  /// Where new runs go last picked ("docker", "boxd"); nil: the project's sandbox as configured.
  public var startSandbox: String? {
    get { store.string(forKey: "startSandbox") }
    set { store.set(newValue, forKey: "startSandbox") }
  }
  /// How Local runs when the daemon has no `localMode` setting (older capcomd): "worktree" or "isolated"; worktree until picked.
  public var localMode: LocalMode {
    get { LocalMode(stored: store.string(forKey: "localMode")) }
    set { store.set(newValue == .worktree ? nil : newValue.rawValue, forKey: "localMode") }
  }
  /// The effort last picked for a driver ("high"); nil: the driver's default.
  public func startEffort(_ driver: String) -> String? { store.string(forKey: "startEffort.\(driver)") }
  public func setStartEffort(_ effort: String?, for driver: String) { store.set(effort, forKey: "startEffort.\(driver)") }
  /// The planner model last picked for a driver ("claude-sonnet-5-5"); nil: the driver's default (its profile's).
  public func startModel(_ driver: String) -> String? { store.string(forKey: "startModel.\(driver)") }
  public func setStartModel(_ model: String?, for driver: String) { store.set(model, forKey: "startModel.\(driver)") }
  /// Settings › General › Notifications (both on unless turned off).
  public var notifyApprovals: Bool {
    get { store.string(forKey: "notifyApprovals") != "0" }
    set { store.set(newValue ? "1" : "0", forKey: "notifyApprovals") }
  }
  /// Finished runs, including runs that failed or were stopped.
  public var notifyRunFinished: Bool {
    get { store.string(forKey: "notifyRunFinished") != "0" }
    set { store.set(newValue ? "1" : "0", forKey: "notifyRunFinished") }
  }
  /// Settings › General › Bot faces: the menu bar mark naps, works and raises a hand. Off: always the plain mark.
  public var botFaces: Bool {
    get { store.string(forKey: "botFaces") != "0" }
    set { store.set(newValue ? "1" : "0", forKey: "botFaces") }
  }
  /// Settings › Notifications › Usage limits: a run paused by its AI's usage limit (on unless turned off).
  public var notifyUsageLimits: Bool {
    get { store.string(forKey: "notifyUsageLimits") != "0" }
    set { store.set(newValue ? "1" : "0", forKey: "notifyUsageLimits") }
  }
  /// Settings › Notifications › Badge app icon: the Dock icon carries the Needs you count (on unless turned off).
  public var badgeAppIcon: Bool {
    get { store.string(forKey: "badgeAppIcon") != "0" }
    set { store.set(newValue ? "1" : "0", forKey: "badgeAppIcon") }
  }
  /// Settings › General › App Icon › Menu bar: "dome" (nil, the default), "antenna" or "ring" (CapcomdBot.MenuBarMark).
  public var menuBarMark: String? {
    get { store.string(forKey: "menuBarMark") }
    set { store.set(newValue, forKey: "menuBarMark") }
  }
  /// Settings › General › App Icon › Dock: "orange" (nil, the default), "night" or "mono" (CapcomdBot.AppIconStyle).
  public var dockIcon: String? {
    get { store.string(forKey: "dockIcon") }
    set { store.set(newValue, forKey: "dockIcon") }
  }
  /// Settings › General › Bot Avatars: global default mode for unpinned agents ("flat" or "skin").
  public var defaultAvatarMode: String? {
    get { store.string(forKey: "defaultAvatarMode") }
    set { store.set(newValue, forKey: "defaultAvatarMode") }
  }
  /// Settings › General › Bot Avatars: optional default view ("2d" or "3d").
  public var defaultAvatarView: String? {
    get { store.string(forKey: "defaultAvatarView") }
    set { store.set(newValue, forKey: "defaultAvatarView") }
  }
  /// Settings › General › Bot Avatars: optional default eye style ("classic", "capsule", "wide").
  public var defaultAvatarEyeStyle: String? {
    get { store.string(forKey: "defaultAvatarEyeStyle") }
    set { store.set(newValue, forKey: "defaultAvatarEyeStyle") }
  }
  public var defaultAvatarKnockoutEyes: Bool? {
    get {
      guard let s = store.string(forKey: "defaultAvatarKnockoutEyes") else { return nil }
      return s == "1" || s == "true"
    }
    set { store.set(newValue.map { $0 ? "1" : "0" }, forKey: "defaultAvatarKnockoutEyes") }
  }
  public var defaultAvatarCrest: Bool? {
    get {
      guard let s = store.string(forKey: "defaultAvatarCrest") else { return nil }
      return s == "1" || s == "true"
    }
    set { store.set(newValue.map { $0 ? "1" : "0" }, forKey: "defaultAvatarCrest") }
  }
  /// Legacy collection key kept so older preference stores still decode; unused by the Boop engine.
  public var defaultAvatarCollection: String? {
    get { store.string(forKey: "defaultAvatarCollection") }
    set { store.set(newValue, forKey: "defaultAvatarCollection") }
  }
  /// Whether this notice may be posted (Settings › Notifications).
  public func allows(_ n: Notice) -> Bool {
    switch n {
    case .approvalRequested: notifyApprovals
    case .runFinished, .goalReady: notifyRunFinished   // a ready goal branch is how its run finished
    case .usageLimit: notifyUsageLimits
    }
  }
  /// The stored effort pick for "let the CLI choose".
  public static let autoEffort = "auto"
  public var activityCollapsed: Bool {
    get { store.string(forKey: "activityCollapsed") == "1" }
    set { store.set(newValue ? "1" : "0", forKey: "activityCollapsed") }
  }
}

/// REST reads behind the drill-down (`GET /v1/runs/{runId}/trace`, `…/agents/{agentId}/transcript`, `…/files`). Throws
/// `DetailUnavailable` (`.unsupported` when the daemon predates the route) or `Unauthorized`.
public protocol RunDetailFetching: Sendable {
  func trace(runId: String) async throws -> [TraceSpan]
  func transcript(runId: String, agentId: String, after: Int?, limit: Int) async throws -> TranscriptPage
  func files(runId: String) async throws -> RunFiles
}

/// Agent threads (harness #59): `GET /v1/runs/{runId}/agents/{agentId}/thread` pages, and the bytes behind media.
/// Throws `DetailUnavailable` (`.unsupported` when the daemon predates the route) or `Unauthorized`.
public protocol ThreadFetching: Sendable {
  func thread(runId: String, agentId: String, after: Int, limit: Int) async throws -> CapcomdThread.Page
  /// `GET /v1/runs/{runId}/attachments/{id}/content`.
  func attachment(runId: String, id: String) async throws -> Data
  /// `GET /v1/runs/{runId}/agents/{agentId}/workspace?path=`.
  func workspaceFile(runId: String, agentId: String, path: String) async throws -> Data
  /// `GET /v1/runs/{runId}/agents/{agentId}/thread/tail` (capability `agents.thread_tail`): the newest items placed
  /// before `before` (nil: the newest of all). `.unsupported` from a daemon without the route.
  func threadTail(runId: String, agentId: String, before: Int?, limit: Int) async throws -> CapcomdThread.Tail
}

extension ThreadFetching {
  /// A source without the tail route: callers read the thread from its start.
  public func threadTail(runId: String, agentId: String, before: Int?, limit: Int) async throws -> CapcomdThread.Tail {
    throw DetailUnavailable.unsupported
  }
}

/// `POST /v1/runs/{runId}/{pause|resume|cancel}` with `Idempotency-Key` (steer scope).
public enum RunControl: String, Sendable, Hashable { case pause, resume, cancel }
/// The daemon said no (409 `conflict`: nothing to pause, nothing left to cancel); `message` is its plain sentence.
public struct ControlRefused: Error, Sendable, Hashable { public var message: String; public init(_ m: String) { message = m } }
public protocol RunControlling: Sendable {
  func control(runId: String, _ action: RunControl, idempotencyKey: String) async throws
  /// `POST /v1/runs/{runId}/agents/{agentId}/{pause|resume}` (harness #68, capability `agent.pause`): the agent and its
  /// subtree. `.cancel` is not an agent action.
  func control(runId: String, agentId: String, _ action: RunControl, idempotencyKey: String) async throws
}

/// `POST /v1/runs` (harness #49): start a run on a goal, detached, with an Idempotency-Key (steer scope). Returns the
/// new run's id. A 422 is `StartRefused` with the daemon's sentence (`needsRepo` when it has no default repository).
public struct StartRefused: Error, Sendable, Hashable {
  public var message: String; public var needsRepo: Bool
  /// The body field the refusal is about (`runs.goal_branch`: "base" or "goalBranch", so the setup screen shows it there).
  public var field: String?
  public init(_ m: String, needsRepo: Bool = false, field: String? = nil) { message = m; self.needsRepo = needsRepo; self.field = field }
}
/// Why a start got no answer from capcomd (the live starter maps its transport's errors to these), so the composer can
/// say which: nothing reached capcomd, or capcomd has the request and the run may still start.
public enum StartTransportFailure: Error, Sendable, Hashable {
  /// The request never got to capcomd (nothing is listening, the connect timed out): nothing was started.
  case unreachable
  /// capcomd took the request and didn't answer in time: the run may still start.
  case timedOut
  /// The connection closed after the request went out (capcomd restarted or dropped it): the run may have started.
  case connectionLost
}
/// capcomd answered a start with a server error (5xx): it tried and couldn't, and says why.
public struct StartFailed: Error, Sendable, Hashable {
  public var message: String
  public init(_ m: String) { message = m }
}
/// `POST /v1/runs`'s body: only the fields chosen (a daemon without `runs.goal_branch` never sees base or goalBranch).
public enum StartWire {
  public static func body(goal: String, choice c: RunChoice) throws -> Data {
    var body: [String: Any] = ["goal": goal]
    if let v = c.repo { body["repo"] = v }; if let v = c.driver { body["driver"] = v }
    if let v = c.sandbox { body["sandbox"] = v }; if let v = c.effort { body["effort"] = v }
    if let v = c.model { body["model"] = v }
    if let v = c.profile { body["profile"] = v }
    if let v = c.planner { body["planner"] = v }
    if let v = c.base { body["base"] = v }
    if c.noGoalBranch { body["goalBranch"] = false } else if let v = c.goalBranch { body["goalBranch"] = v }
    return try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
  }
}
public protocol RunStarting: Sendable {
  func start(goal: String, choice: RunChoice, idempotencyKey: String) async throws -> String
}

/// How a new run starts, beside its goal; nil fields keep the project's settings. `repo`: the project checkout;
/// `driver`: the AI that drives it as its planner ("claude", "codex"); `sandbox`: where its agents run ("docker" on
/// this machine, "boxd" VMs); `effort`: the driver's reasoning effort, one of its `DriverInfo.efforts`; `model`
/// (capability `runs.options.models`): the planner's model, one of its `DriverInfo.models` (nil: the profile's).
public struct RunChoice: Sendable, Hashable {
  public var repo: String?, driver: String?, sandbox: String?, effort: String?
  public var model: String?
  /// `runs.goal_branch`: the origin branch the run starts from and its pull request goes into (the setup screen's base
  /// menu; nil: the daemon picks the project's target, else the default branch, or refuses with field "base"), and
  /// the goal branch's name (nil: the daemon's suggestion). `noGoalBranch`: merge into the target as before.
  public var base: String?, goalBranch: String?
  public var noGoalBranch: Bool
  /// A run of one profile (the desktop's Team launcher): `profile`, the worker of the built-in recipe; or `planner`
  /// (capability runs.planner), the profile that plans it. Neither with `driver`.
  public var profile: String?, planner: String?
  public init(repo: String? = nil, driver: String? = nil, sandbox: String? = nil, effort: String? = nil, base: String? = nil, goalBranch: String? = nil, noGoalBranch: Bool = false,
              model: String? = nil, profile: String? = nil, planner: String? = nil) {
    self.repo = repo; self.driver = driver; self.sandbox = sandbox; self.effort = effort; self.base = base; self.goalBranch = goalBranch; self.noGoalBranch = noGoalBranch
    self.model = model; self.profile = profile; self.planner = planner
  }
}

/// Where a run's agents can run (`GET /v1/run-options`): "docker" (Local, this machine) or "boxd" (VM).
public struct SandboxInfo: Codable, Sendable, Hashable, Identifiable {
  public var name: String; public var label: String
  /// False when it can't be used now (Docker not running, no boxd key); `reason` says which.
  public var available: Bool; public var reason: String?
  public var isDefault: Bool?
  public var id: String { name }
  enum CodingKeys: String, CodingKey { case name, label, available, reason, isDefault = "default" }
  public init(name: String, label: String, available: Bool = true, reason: String? = nil, isDefault: Bool? = nil) {
    self.name = name; self.label = label; self.available = available; self.reason = reason; self.isDefault = isDefault
  }
}
/// `GET /v1/run-options` (with the `runs.options` capability): who can drive a run and where it can run.
public struct RunOptions: Codable, Sendable, Hashable {
  public var drivers: [DriverInfo]; public var sandboxes: [SandboxInfo]
  public init(drivers: [DriverInfo] = [], sandboxes: [SandboxInfo] = []) { self.drivers = drivers; self.sandboxes = sandboxes }
  /// The drivers as they stand for a run in `sandbox`: logins and agent environments are per sandbox, so Claude logged
  /// in for VM only is unavailable on Local, saying why. Daemons without `runs.options.sandbox` answer for their own.
  public func drivers(in sandbox: String?) -> [DriverInfo] {
    guard let sandbox else { return drivers }
    return drivers.map { d in
      guard let here = d.sandboxes?[sandbox] else { return d }
      var d = d; d.available = here.available; d.reason = here.reason; return d
    }
  }
}

/// Whether a driver can run in one sandbox (`GET /v1/run-options` `drivers[].sandboxes`), and why not.
public struct DriverAvailability: Codable, Sendable, Hashable {
  public var available: Bool; public var reason: String?
  public init(available: Bool, reason: String? = nil) { self.available = available; self.reason = reason }
}

/// A model a driver's planner can run on (`GET /v1/run-options` `drivers[].models`, capability `runs.options.models`).
public struct ModelInfo: Codable, Sendable, Hashable, Identifiable {
  /// What `POST /v1/runs` `model` takes.
  public var id: String
  /// "Opus 5.5"; and one short line beside it, "Most capable".
  public var name: String; public var note: String
  public init(id: String, name: String, note: String) { self.id = id; self.name = name; self.note = note }
}

/// One AI that can drive a run as its planner (`GET /v1/run-options`).
public struct DriverInfo: Codable, Sendable, Hashable, Identifiable {
  public var provider: String; public var label: String; public var model: String?
  /// The models its planner can run on, in menu order (nil: an older daemon, which runs the profile's).
  public var models: [ModelInfo]?
  /// False when its CLI isn't installed or logged in on the daemon's machine; `reason` says which.
  public var available: Bool; public var reason: String?
  /// The project's planner as configured runs on this one.
  public var isDefault: Bool?
  /// Reasoning effort levels it takes, lowest first (empty or absent: not settable), and the one a run gets by default.
  public var efforts: [String]?
  public var effort: String?
  /// Per sandbox (docker, boxd): whether it can drive a run there; `available` above is for the daemon's own sandbox.
  public var sandboxes: [String: DriverAvailability]?
  public var id: String { provider }
  enum CodingKeys: String, CodingKey { case provider, label, model, models, available, reason, isDefault = "default", efforts, effort, sandboxes }
  public init(provider: String, label: String, model: String? = nil, available: Bool = true, reason: String? = nil, isDefault: Bool? = nil,
              efforts: [String]? = nil, effort: String? = nil, sandboxes: [String: DriverAvailability]? = nil, models: [ModelInfo]? = nil) {
    self.provider = provider; self.label = label; self.model = model; self.available = available; self.reason = reason; self.isDefault = isDefault
    self.efforts = efforts; self.effort = effort; self.sandboxes = sandboxes; self.models = models
  }
}

/// `POST /v1/runs/{runId}/agents/{agentId}/messages` (harness #50, steer scope) with `Idempotency-Key`. `skills` rides
/// along only when the daemon advertises `steer.skills`. Returns the message seq the confirming `message.sent` carries.
public struct SentMessage: Sendable, Hashable { public var seq: Int; public var note: String?; public init(seq: Int, note: String?) { self.seq = seq; self.note = note } }
public struct MessageRefused: Error, Sendable, Hashable {
  public var message: String
  /// The daemon's code when it matters: "archived" (capability runs.archive: the run is read-only until restored).
  public var code: String?
  public init(_ m: String, code: String? = nil) { message = m; self.code = code }
}
public protocol AgentMessaging: Sendable {
  func send(runId: String, agentId: String, body: String, skills: [String], idempotencyKey: String) async throws -> SentMessage
  /// The same, with the model and effort for the agent's next turn (capability `agents.messages.model`); a messenger
  /// that can't carry them sends the message alone.
  func send(runId: String, agentId: String, body: String, skills: [String], model: String?, effort: String?, idempotencyKey: String) async throws -> SentMessage
}
extension AgentMessaging {
  public func send(runId: String, agentId: String, body: String, skills: [String], model: String?, effort: String?, idempotencyKey: String) async throws -> SentMessage {
    try await send(runId: runId, agentId: agentId, body: body, skills: skills, idempotencyKey: idempotencyKey)
  }
}

/// `GET /v1/skills` entry: name and description from SKILL.md frontmatter, `source` bundled or user.
public struct SkillInfo: Codable, Sendable, Hashable, Identifiable {
  public var id: String { name }
  public var name: String; public var description: String; public var source: String
  public init(name: String, description: String, source: String) { self.name = name; self.description = description; self.source = source }
}
/// What the daemon can do beyond the base contract (`GET /v1/health` `capabilities`, absent on older daemons), and
/// its skills list.
public protocol DaemonInfoFetching: Sendable {
  func capabilities() async throws -> Set<String>
  func skills() async throws -> [SkillInfo]
  /// For the project checkout `repo` (nil: the daemon's own project). A folder that isn't a capcomd project throws
  /// `MessageRefused` with the daemon's reason.
  func runOptions(repo: String?) async throws -> RunOptions
  /// `GET /v1/health`: version and capabilities.
  func health() async throws -> DaemonHealth
  /// `GET /v1/logins`, `/v1/environments`, `/v1/service` (Settings). `DetailUnavailable.unsupported` on daemons
  /// without them.
  func logins() async throws -> [LoginInfo]
  /// `GET /v1/logins?provider=` (capability `logins.fx`): only that AI's logins; fx's are listed only when asked so.
  func logins(provider: String) async throws -> [LoginInfo]
  func environments() async throws -> [EnvironmentInfo]
  func service() async throws -> ServiceInfo
  /// `GET /v1/sandboxes`, `/v1/sandboxes/{name}` (capability `sandboxes`) and `…/resources`, `…/resources/{id}`
  /// (`sandboxes.resources`). `DetailUnavailable.unsupported` on daemons without them.
  func sandboxes() async throws -> [SandboxDescriptor]
  func sandbox(_ name: String) async throws -> SandboxDetail
  func resources(sandbox: String) async throws -> ResourcePage
  func resource(sandbox: String, id: String) async throws -> ResourceDetail
  /// `PATCH /v1/sandboxes/{name}/settings` (capability `sandboxes.settings`, token scope `configure`): `values` are
  /// choice values by setting id, `rev` the one the last `GET /v1/sandboxes/{name}` gave. Returns the place as that GET
  /// would now. Throws `SettingsRefused` when the daemon says no.
  func updateSandboxSettings(_ name: String, values: [String: String], rev: String) async throws -> SandboxDetail
  /// `POST /v1/sandboxes/{name}/resources/{id}/actions/{action}` (capability `sandboxes.actions`, scope `steer`): today
  /// `delete`. Throws `ActionRefused` with the daemon's sentence when it says no (404, 409, 422, 503, 403).
  func resourceAction(sandbox: String, id: String, action: String, idempotencyKey: String) async throws -> ResourceActionResult
}
/// A machine action the daemon refused or couldn't do: its sentence, and the HTTP status (409 it changed or is
/// capcomd's own, 503 the provider didn't answer, 404 it's gone, 403 the token can't).
public struct ActionRefused: Error, Sendable, Hashable {
  public var message: String
  public var status: Int
  public init(_ message: String, status: Int) { self.message = message; self.status = status }
}
/// `PATCH /v1/sandboxes/{name}/settings` said no.
public enum SettingsRefused: Error, Sendable, Hashable {
  /// 403 `forbidden`: this app's token lacks the `configure` scope.
  case forbidden
  /// 409 `conflict`: the settings changed since `rev` was read; the daemon's current rev when it says.
  case conflict(rev: String?)
  /// 422 `invalid` (a value it won't take, a setting an environment variable sets) or 404 (no such place): the
  /// daemon's sentence.
  case invalid(String)
}
extension DaemonInfoFetching {
  public func runOptions(repo: String?) async throws -> RunOptions { RunOptions() }
  public func health() async throws -> DaemonHealth { DaemonHealth(version: nil, capabilities: try await capabilities()) }
  public func logins() async throws -> [LoginInfo] { throw DetailUnavailable.unsupported }
  public func logins(provider: String) async throws -> [LoginInfo] { throw DetailUnavailable.unsupported }
  public func environments() async throws -> [EnvironmentInfo] { throw DetailUnavailable.unsupported }
  public func service() async throws -> ServiceInfo { throw DetailUnavailable.unsupported }
  public func sandboxes() async throws -> [SandboxDescriptor] { throw DetailUnavailable.unsupported }
  public func sandbox(_ name: String) async throws -> SandboxDetail { throw DetailUnavailable.unsupported }
  public func resources(sandbox: String) async throws -> ResourcePage { throw DetailUnavailable.unsupported }
  public func resource(sandbox: String, id: String) async throws -> ResourceDetail { throw DetailUnavailable.unsupported }
  public func updateSandboxSettings(_ name: String, values: [String: String], rev: String) async throws -> SandboxDetail { throw DetailUnavailable.unsupported }
  public func resourceAction(sandbox: String, id: String, action: String, idempotencyKey: String) async throws -> ResourceActionResult { throw DetailUnavailable.unsupported }
}

/// `GET /v1/projects/inspect` and `POST /v1/projects` (capability `projects.setup`): set up a folder the person picked as
/// a capcomd project, without Terminal. Inspect needs the `read` scope; setting up needs `configure`.
public protocol ProjectSettingUp: Sendable {
  /// What the form needs for `path` (an absolute folder on the daemon's machine) and what blocks it (`problems`); writes
  /// nothing. `DetailUnavailable.unsupported` on daemons without the route.
  func inspectProject(path: String) async throws -> ProjectInspection
  /// Writes the project's settings and profiles, as `capcomd setup project` does. Throws `ProjectSetupRefused` when the
  /// daemon says no; any other error is a transport failure (safe to retry with the same key).
  func setUpProject(_ request: ProjectSetupRequest, idempotencyKey: String) async throws -> ProjectSetupResult
  /// `POST /v1/projects/git-init` (capability `projects.git`): `git init -b main` in a folder inspect reported as
  /// not_git; the folder as inspect sees it now. Throws `ProjectSetupRefused` when the daemon says no.
  func initGit(path: String) async throws -> ProjectInspection
  /// `GET /v1/projects/publish-options`: who the repository can be created as, a name, and what the first commit would
  /// hold, for a checkout without origin. Throws `ProjectSetupRefused` for another folder.
  func publishOptions(path: String) async throws -> ProjectPublishOptions
  /// `POST /v1/projects/publish`: the first commit when there is none, then the GitHub repository created and pushed
  /// (`visibility` "private" or "public"); the checkout as inspect sees it now (`github` set). Throws
  /// `ProjectSetupRefused` (`.invalid` with field `name` when the name is taken) or `MessageRefused` when the GitHub CLI
  /// failed.
  func publishProject(path: String, owner: String, name: String, visibility: String) async throws -> ProjectInspection
}

/// One of capcomd's projects (`GET /v1/projects/known`, capability `projects.known`): its name and checkout folder, and
/// whether it is an Apple project (`apple`: it needs a Mac, so Local is its place and Isolated is dimmed).
public struct KnownProject: Equatable, Sendable {
  public var name: String
  public var path: String
  public var isDefault: Bool
  /// Daemons from before the field don't send it: false.
  public var apple: Bool
  public init(name: String, path: String, isDefault: Bool, apple: Bool = false) { self.name = name; self.path = path; self.isDefault = isDefault; self.apple = apple }
}

/// `GET /v1/projects/known` (capability `projects.known`): capcomd's projects and their checkouts, for the onboarding's
/// project list. A separate port so the setup ports' fakes don't need it.
public protocol KnownProjectsListing: Sendable {
  func knownProjects() async throws -> [KnownProject]
}

extension ProjectSettingUp {
  /// Daemons and ports from before `projects.git`.
  public func initGit(path: String) async throws -> ProjectInspection { throw DetailUnavailable.unsupported }
  public func publishOptions(path: String) async throws -> ProjectPublishOptions { throw DetailUnavailable.unsupported }
  public func publishProject(path: String, owner: String, name: String, visibility: String) async throws -> ProjectInspection { throw DetailUnavailable.unsupported }
}

/// `POST /v1/projects` said no.
public enum ProjectSetupRefused: Error, Sendable, Hashable {
  /// 403 `forbidden`: this app's token lacks the `configure` scope.
  case forbidden
  /// 422 `invalid`: the daemon's sentence, and the form field it is about (path, mode, target, check, agents, budgetUsd;
  /// for git-init and publish also owner, name, visibility, files, identity, gh). A 409 that names a field (publish: the
  /// repository name is taken) arrives as this too.
  case invalid(String, field: String?)
  /// 409 `conflict`: the folder changed since it was inspected (its origin is `repo` now), or the key was reused.
  case conflict(String, repo: String?)
}
