import Foundation
import CapcomdThread

/// The menu bar app's state, fed by per-scope event streams. Platform-neutral (no SwiftUI/Observation: Observation
/// doesn't link on the Linux toolchain here). The macOS app mirrors `onChange` into an `@Observable` model.
@MainActor
public final class CapcomdStore {
  // MARK: state
  public private(set) var runs: [String: Run] = [:]
  public private(set) var approvals: [String: PendingApproval] = [:]
  public private(set) var openRunId: String?
  public private(set) var lastSeq: [String: Int] = [:]
  public private(set) var resetCount = 0
  /// Resume cursor per subscription key: the last SSE `id:` seen (shared-seq groups carry it on the last frame only).
  public private(set) var cursor: [String: Int] = [:]
  /// Frames dropped because their envelope id was already applied (a resumed group re-sends earlier members).
  public private(set) var duplicatesDropped = 0
  /// The daemon rejected the token (401 on a stream or a decision). The app reopens the token prompt.
  public internal(set) var unauthorized = false
  /// Live lifecycle events worth a notification (approval requested, run completed/failed). Never fired for snapshots.
  public var onNotify: (@MainActor (Notice) -> Void)?
  public internal(set) var threads: [String: [ThreadItem]] = [:]
  /// Structured thread items per agent (harness #59; StoreThreadItems.swift), the route's cursor, and whether it works.
  public internal(set) var books: [String: Book] = [:]
  var threadCursor: [String: Int] = [:]
  public internal(set) var threadUnavailable: [String: DetailUnavailable] = [:]
  /// Agents whose thread is being read, and those to read again once that read ends (StoreThreadItems.swift).
  var threadReads: Set<String> = []
  var threadRereads: Set<String> = []
  /// Agents whose thread shows their bookkeeping (items marked `internal`: waits, polls, CLI system events), by request.
  public internal(set) var bookkeepingShown: Set<String> = []
  /// Agents whose page above the shown thread (`agents.thread_tail`) is on its way.
  public internal(set) var threadLoadingEarlier: Set<String> = []
  public internal(set) var media: [MediaKey: Fetched<Data>] = [:]
  /// Who follows which run's live thread items, by holder (the desktop reel, "reel"; a test fixture, "fixture:RUN"):
  /// each holds at most one run. Those runs' lifecycle feeds carry `thread=1`; it covers every agent of the run.
  var threadHolders: [String: String] = [:]
  public var threadStreamRuns: Set<String> { Set(threadHolders.values) }
  public let prefs: UIPreferences
  /// Something changed (the menu bar's whole-model refresh).
  public var onChange: (@MainActor () -> Void)?
  /// The same moment, saying what changed, so a view showing one agent re-renders only for that agent. `.all` when
  /// a change isn't narrowed (most durable events); live frames (activity, thread items) are always narrowed.
  public var onChanges: (@MainActor (Set<ChangeKey>) -> Void)?
  var pendingChanges: Set<ChangeKey> = []
  /// The run and agent in focus, the same for the window and the menu bar panel (AppShell.swift).
  public internal(set) var selection: Selection?

  // Run detail (drill-down): fetched over REST while a run is open; see StoreDetail.swift.
  public internal(set) var traces: [String: Fetched<[TraceSpan]>] = [:]
  public internal(set) var files: [String: Fetched<RunFiles>] = [:]
  public internal(set) var controlState: [String: ControlState] = [:]
  /// Pause / resume of one agent (and its subtree), keyed by agent id; settles on agent.paused / agent.resumed.
  public internal(set) var agentControlState: [String: ControlState] = [:]
  public internal(set) var startState: StartState = .idle
  /// When the latest start was sent: the composer's "still starting" lines count from it.
  public internal(set) var startBeganAt: Date?
  /// With `startState` `.failed`: the field the daemon's refusal is about (`runs.goal_branch`: "base" or "goalBranch"),
  /// so the setup screen shows the sentence under that field. Nil otherwise.
  public internal(set) var startRefusedField: String?
  /// Steers typed in a thread, per agent, until confirmed (StoreThread.swift).
  public internal(set) var outbox: [String: [PendingSteer]] = [:]
  /// The model and effort picked for an agent's next turn (AgentComposer.swift), sent with its next message.
  public internal(set) var nextTurn: [String: NextTurn] = [:]
  public internal(set) var capabilities: Set<String> = []
  public internal(set) var skills: Fetched<[SkillInfo]>?
  /// The daemon feed can't connect (the daemon is down or restarting); it keeps retrying.
  public internal(set) var daemonUnreachable = false
  package internal(set) var recovery: String?
  var recoveryCheck: Task<Void, Never>?
  /// Who can drive a new run and where it can run (`runs.options`); empty when the daemon can't be asked.
  public internal(set) var runOptions = RunOptions()
  /// capcomd's projects with whether each is an Apple one (`projects.known`), for the composer's Local (This Mac).
  public internal(set) var knownProjectList: [KnownProject] = []
  /// The composer that sent the person to set Cloud up (the boxd key): the key's arrival picks Cloud and returns there.
  /// nil: nobody is waiting.
  public internal(set) var cloudSetup: ComposerOrigin?
  /// A place in Settings a composer asked for; the Settings window takes it (`takeSettingsRequest`).
  public internal(set) var settingsRequest: SettingsTarget?
  /// Connecting boxd from Settings > Accounts (BoxdFlow.swift): the daemon's state and the person's clicks.
  public internal(set) var boxdFlow = BoxdFlow()
  var boxdPollTask: Task<Void, Never>?
  /// How often the flow is read while it moves (tests make it short).
  var boxdPollInterval: Duration = BoxdPolling.interval
  /// The boxd key arrived for a composer that waited for it (the app brings that composer back).
  public var onCloudReady: ((ComposerOrigin) -> Void)?
  /// The daemon's version (`GET /v1/health` `version`), for Settings and About.
  public internal(set) var daemonVersion: String?
  /// Settings (Settings.swift): logins per AI × place, each place's agent environment, the background service.
  public internal(set) var logins: Fetched<[LoginInfo]>?
  public internal(set) var environments: Fetched<[EnvironmentInfo]>?
  public internal(set) var service: Fetched<ServiceInfo>?
  /// Places as the daemon describes them (`sandboxes`; Sandboxes.swift), and per place its details and machines (read
  /// while its Details screen shows).
  public internal(set) var sandboxList: Fetched<[SandboxDescriptor]>?
  public internal(set) var sandboxDetails: [String: Fetched<SandboxDetail>] = [:]
  public internal(set) var sandboxResources: [String: Fetched<ResourcePage>] = [:]
  /// Place settings being changed or that failed to change (`PATCH …/settings`), by `SettingEdit.key(place, id)`.
  public internal(set) var settingEdits: [String: SettingEdit] = [:]
  /// A settings change answered 403: this app's token lacks the `configure` scope, so settings stay read-only for as
  /// long as this store (and so this token) lives.
  public internal(set) var configureDenied = false
  /// Machines being deleted, or whose last Delete didn't go through (`POST …/actions/delete`), by
  /// `MachineDeletion.key(place, id)`.
  public internal(set) var machineDeletions: [String: MachineDeletion] = [:]
  var pendingStartKey: (goal: String, choice: RunChoice, key: String)?
  /// Setting a folder up as a project (`projects.setup`; Projects.swift): the inspected folder, and the setup on its way
  /// or how it ended.
  public internal(set) var projectInspect: ProjectInspectState = .idle
  public internal(set) var projectSetup: ProjectSetupState = .idle
  var pendingSetupKey: (request: ProjectSetupRequest, key: String)?
  /// Publishing the inspected checkout to GitHub (`projects.git`; Projects.swift): its options loading, ready, on their
  /// way, or how it ended. Starting a repository (`initGit`) reports a refusal or failure here too.
  public internal(set) var projectPublish: ProjectPublishState = .idle
  /// The last publish options read (kept while publishing and after a refusal, so the form keeps its values).
  public internal(set) var projectPublishOptions: ProjectPublishOptions?
  /// `initGit` is on its way.
  public internal(set) var initializingGit = false

  let subscriber: StreamSubscribing?
  let decider: ApprovalDeciding?
  let detail: RunDetailFetching?
  let controls: RunControlling?
  let starter: RunStarting?
  let messenger: AgentMessaging?
  let daemonInfo: DaemonInfoFetching?
  let threadSource: ThreadFetching?
  let projectSetter: ProjectSettingUp?
  /// Goal branches (`runs.goal_branch`; GoalBranch.swift): the run's goal view per run, Open PR / Keep the branch per
  /// run, and the setup screen's branches.
  let goalActor: GoalBranchActing?
  public internal(set) var goalViews: [String: Fetched<GoalView>] = [:]
  public internal(set) var goalActions: [String: GoalActionState] = [:]
  public internal(set) var projectBranches: Fetched<ProjectBranches>?
  var pendingGoalKeys: [String: String] = [:]
  /// Runs whose goal notice was raised (or is on its way): once per run, whatever the feed sends again.
  public internal(set) var goalNoticed: Set<String> = []
  var branchesAsked: String?
  /// A branch read that couldn't ask the daemon (or got no answer) tries again after each of these (~10 s in all), and
  /// gives up with a sentence and a retry after `branchesCap` altogether: the picker never reads for good.
  var branchRetryDelays: [Duration] = [.seconds(1), .seconds(2), .seconds(3), .seconds(4)]
  var branchesCap: Duration = .seconds(40)
  /// Renaming agents (`agents.title`; AgentTitle.swift): a rename on its way or why the last one failed, per agent.
  let titler: AgentTitling?
  /// The profile routes (Team.swift): the live daemon adapter's, or a port of a test's own.
  let profilesPort: ProfilesPort?
  var teamStore: TeamStore?
  public internal(set) var titleActions: [String: TitleAction] = [:]
  /// Restoring archived runs (capability runs.archive; AgentLife.swift): Restore on its way, or why it failed, per run.
  public internal(set) var restoreStates: [String: RestoreState] = [:]
  var archiver: RunArchiving? { controls as? RunArchiving }
  /// Marks a run archived or restored from outside the event feed (a Restore that went through, an archived refusal).
  func setArchived(runId: String, _ archived: Bool) { runs[runId]?.archived = archived }
  var pendingTitleKeys: [String: String] = [:]
  let clientId: String
  var subs: [String: SubscriptionHandle] = [:]
  var pendingReset: [String: ResetBuffer] = [:]
  /// Envelope ids already applied per key (id → seq). Dedupe is by id, not seq: a group shares one seq.
  var seen: [String: [String: Int]] = [:]
  /// Events at or below the last snapshot's seq are already folded into it.
  var floor: [String: Int] = [:]
  var approvalSeq: [String: Int] = [:]
  /// Questions answered from their card whose agent.answered hasn't come yet (capability agents.ask; Asked.swift).
  var answering: Set<String> = []
  /// Profile proposals (Proposals.swift): the user's drafts and decisions on their way, by approval; what became of each,
  /// by its question; one Idempotency-Key per (approval, decision); the decision port (the live decider has it).
  public internal(set) var proposalDrafts: [String: ProposalDraft] = [:]
  public internal(set) var proposalSends: [String: ProposalSend] = [:]
  public internal(set) var proposalOutcomes: [String: ProposalOutcome] = [:]
  var proposalKeys: [String: String] = [:]
  public var proposalDecider: ProposalDeciding?
  var keyCounter = 0
  let makeKey: () -> String

  struct ResetBuffer {
    var snapshotSeq: Int?; var runs: [SnapshotRun] = []; var agents: [SnapshotAgent] = []; var approvals: [SnapshotApproval] = []
    var steps: [Envelope] = []; var messages: [SnapshotMessage] = []
  }
  /// Subscription key for a run's lifecycle feed.
  public nonisolated static func lifecycleKey(_ runId: String) -> String { "lifecycle:\(runId)" }
  nonisolated static func lifecycleRun(_ key: String) -> String? { key.hasPrefix("lifecycle:") ? String(key.dropFirst(10)) : nil }
  /// At most this many runs keep a lifecycle feed open (most recent, not finished).
  public static let maxLifecycleFeeds = 16

  public init(subscriber: StreamSubscribing? = nil, decider: ApprovalDeciding? = nil, detail: RunDetailFetching? = nil, controls: RunControlling? = nil,
              starter: RunStarting? = nil, messenger: AgentMessaging? = nil, daemonInfo: DaemonInfoFetching? = nil, thread: ThreadFetching? = nil,
              projects: ProjectSettingUp? = nil, goals: GoalBranchActing? = nil, titles: AgentTitling? = nil, profiles: ProfilesPort? = nil,
              prefs: PreferenceStoring = InMemoryPreferences(), clientId: String = "menubar", makeKey: (() -> String)? = nil) {
    self.subscriber = subscriber; self.decider = decider; self.detail = detail; self.controls = controls; self.starter = starter
    self.messenger = messenger; self.daemonInfo = daemonInfo; self.threadSource = thread; self.prefs = UIPreferences(store: prefs); self.clientId = clientId
    // The live daemon adapter sets projects up too; tests may pass a port of their own.
    self.projectSetter = projects ?? (daemonInfo as? ProjectSettingUp)
    self.goalActor = goals ?? (daemonInfo as? GoalBranchActing)
    self.titler = titles ?? (messenger as? AgentTitling)
    self.profilesPort = profiles
    self.proposalDecider = decider as? ProposalDeciding
    self.makeKey = makeKey ?? { "\(clientId)-\(UUID().uuidString.lowercased())" }
  }

  // MARK: derived views
  /// Project cards: running first, then most recent event (SPEC §4.1). The daemon's `projectId` is the repository
  /// (a hash of it), but a card is one goal: runs group by repository and goal, so each goal started from the composer
  /// is its own card and reruns of a goal stay together. A run whose goal hasn't arrived yet joins its repository's
  /// newest card.
  public var projects: [Project] {
    func goalKey(_ r: Run) -> String? { r.goal.map { $0.plain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() } }
    var newestGoal: [String: (key: String, at: Int)] = [:]
    for r in runs.values { if let g = goalKey(r), let p = r.projectId, r.recencyMs >= (newestGoal[p]?.at ?? .min) { newestGoal[p] = (g, r.recencyMs) } }
    let waiting = Dictionary(grouping: pendingApprovals.filter { if case .decided = $0.decision { return false }; return true }, by: \.runId)
    let withApprovals = runs.values.map { r -> Run in var r = r; r.waitingApprovals = waiting[r.id]?.count ?? 0; return r }
    let grouped = Dictionary(grouping: withApprovals) { r -> String in
      guard let p = r.projectId else { return r.id }
      guard let g = goalKey(r) ?? newestGoal[p]?.key else { return r.id }
      return "\(p)|\(Self.fnv1a(g))"
    }
    return grouped.map { id, rs in
      let sorted = rs.sorted { ($0.recencyMs, $0.id) > ($1.recencyMs, $1.id) }
      return Project(id: id, goal: sorted.first(where: { $0.goal != nil })?.goal, runs: sorted)
    }.sorted { ($0.isActive ? 1 : 0, $0.recencyMs, $0.id) > ($1.isActive ? 1 : 0, $1.recencyMs, $1.id) }
  }
  /// A short, stable hash for card ids (the goal can be 16 KB).
  static func fnv1a(_ s: String) -> String {
    var h: UInt64 = 0xcbf2_9ce4_8422_2325
    for b in s.utf8 { h ^= UInt64(b); h &*= 0x0000_0100_0000_01b3 }
    return String(h, radix: 36)
  }
  /// Undecided approvals in request order.
  /// A question asked of an agent isn't one (`needsPerson`): its card shows in the asker's column (questionCard).
  public var pendingApprovals: [PendingApproval] {
    approvals.values.filter(\.needsPerson).sorted { (approvalSeq[$0.id] ?? 0, $0.id) < (approvalSeq[$1.id] ?? 0, $1.id) }
  }
  /// The one allowed number: the menu bar badge.
  public var badgeCount: Int { approvals.values.filter { if case .decided = $0.decision { return false }; return $0.needsPerson }.count }
  public func approvals(forRun id: String) -> [PendingApproval] { pendingApprovals.filter { $0.runId == id } }
  /// Activity rows. An agent's row reads as its activity line ("Read 4 files", "Writing parquet shards to R2") with the
  /// activity's icon when the daemon reports one; otherwise its task's first line, else its profile.
  /// With step history (`agent.step`), an agent shows each finished step in order; its own row stays only while it
  /// works, as the live line after its history, and goes once it has ended (its last step says what it did).
  public func steps(forRun id: String) -> [Step] {
    guard let run = runs[id] else { return [] }
    let withHistory = Set(run.steps.filter { $0.id.hasPrefix("step:") }.compactMap(\.agentId))
    var out: [Step] = [], live: [String: Step] = [:]
    for s in run.steps {
      // The agent's own row, by id: a step of kind .agent (it started or waited for a sub-agent) is history, not it.
      guard s.id.hasPrefix("agent:"), let aid = s.agentId, let a = run.agents[aid] else { out.append(s); continue }
      var s = s
      if let act = a.activity { s.text = act; s.kind = StepKind(activityKind: a.activityKind) }
      else if let t = a.task?.firstLine, !t.isEmpty { s.text = t }
      if withHistory.contains(aid) { if s.status == .running || s.status == .paused { live[aid] = s } } else { out.append(s) }
    }
    // Each working agent's live line goes right after its last finished step.
    for (aid, s) in live {
      if let i = out.lastIndex(where: { $0.agentId == aid && $0.id.hasPrefix("step:") }) { out.insert(s, at: i + 1) } else { out.append(s) }
    }
    return out
  }

  /// Outline tree for a run, orchestrator first. Approvals bubble to ancestors.
  public func agentTree(runId: String) -> [AgentNode] {
    guard let run = runs[runId] else { return [] }
    let waiting = Set(approvals.values.compactMap { ($0.runId == runId || $0.runId == nil) && $0.needsPerson ? $0.agentId : nil })
    let byParent = Dictionary(grouping: run.agents.values) { a -> String in
      if let p = a.parent, run.agents[p] != nil { return p }; return ""
    }
    func build(_ parent: String, depth: Int) -> [AgentNode] {
      let kids = (byParent[parent] ?? []).sorted { ($0.spawnedAtMs, $0.id) < ($1.spawnedAtMs, $1.id) }
      let suffixes = Self.disambiguate(kids)
      return kids.map { a in
        let children = build(a.id, depth: depth + 1)
        let w = waiting.contains(a.id)
        var node = AgentNode(id: a.id, name: a.displayName, title: a.titleText, suffix: suffixes[a.id], kind: a.kind, status: a.status, activity: a.activity, depth: depth,
                             waiting: w, descendantWaiting: children.contains { $0.waiting || $0.descendantWaiting }, children: children)
        node.repo = a.repo
        node.asked = a.asked != nil
        return node
      }
    }
    return build("", depth: 0)
  }

  /// Siblings with a title (`agents.title`) get a suffix only when another has the same title and profile: the last 4
  /// of the agent id. Without titles (older daemons), siblings sharing a profile get one: repo if each has a distinct
  /// one, else short task id, else last 4 of agentId.
  nonisolated static func disambiguate(_ sibs: [Agent]) -> [String: String] {
    var out: [String: String] = [:]
    let titled = sibs.filter { $0.titleText != nil }
    for (_, group) in Dictionary(grouping: titled, by: { "\(($0.profile ?? "").lowercased())\u{0}\($0.titleText!)" }) where group.count > 1 {
      for a in group { out[a.id] = String(a.id.suffix(4)) }
    }
    for (_, group) in Dictionary(grouping: sibs.filter { $0.titleText == nil }, by: { ($0.profile ?? "").lowercased() }) where group.count > 1 {
      let repos = group.compactMap(\.repo)
      let keys = group.compactMap { $0.key.map(shortId) }
      let useRepo = repos.count == group.count && Set(repos).count == group.count
      let useKey = !useRepo && keys.count == group.count && Set(keys).count == group.count
      for a in group { out[a.id] = useRepo ? a.repo! : useKey ? shortId(a.key!) : String(a.id.suffix(4)) }
    }
    return out
  }
  nonisolated static func shortId(_ s: String) -> String {
    let alnum = s.filter { $0.isLetter || $0.isNumber }; return String(alnum.suffix(4))
  }

  // MARK: subscriptions
  /// Subscribe to the `daemon` scope (project list, approvals).
  public func start() { subscribe("daemon") }
  /// Open a run scope when the user drills in; closes any previous run scope.
  public func openRun(_ runId: String) {
    if let old = openRunId, old != runId { closeRun() }
    openRunId = runId; subscribe(runId.hasPrefix("run-") ? runId : "run-\(runId)"); changed()
  }
  public func closeRun() {
    guard let id = openRunId else { return }
    let scope = id.hasPrefix("run-") ? id : "run-\(id)"
    subs.removeValue(forKey: scope)?.cancel(); openRunId = nil; changed()
  }
  public func stop() {
    recoveryCheck?.cancel()
    subs.values.forEach { $0.cancel() }; subs = [:]
  }

  /// Badge and notifications come from each run's lifecycle feed (`?feed=lifecycle`): one per known, unfinished run.
  func syncLifecycleFeeds() {
    guard subscriber != nil, subs["daemon"] != nil else { return }
    // Active runs first: the daemon reports a finished run as `idle`, not a terminal state, so old ones mustn't crowd out new.
    let want = runs.values.filter { !Run.terminalStates.contains($0.state) }
      .sorted { ($0.isActive ? 1 : 0, $0.lastEventMs, $0.id) > ($1.isActive ? 1 : 0, $1.lastEventMs, $1.id) }.prefix(Self.maxLifecycleFeeds).map(\.id)
    for id in want { subscribe(Self.lifecycleKey(id), scope: id, feed: "lifecycle") }   // live activity rides along (Live adds ?activity=1)
  }
  public var activeScopes: [String] { subs.keys.sorted() }
  /// The daemon feed has answered (an empty project list is then really empty, not unread).
  public internal(set) var daemonLoaded = false

  func subscribe(_ scope: String) { subscribe(scope, scope: scope, feed: nil) }
  func subscribe(_ key: String, scope: String, feed: String?) {
    guard subs[key] == nil, let subscriber else { return }
    let after = cursor[key] ?? 0
    let onFrame: @Sendable (StreamFrame) async -> Void = { [weak self] f in await self?.receive(f, scope: key) }
    let thread = feed != nil && Self.lifecycleRun(key).map(threadStreamRuns.contains) == true   // followed runs: live thread items too
    subs[key] = feed == nil ? subscriber.subscribe(scope: scope, after: after, onFrame: onFrame)
                            : subscriber.subscribe(scope: scope, feed: feed, thread: thread, after: after, onFrame: onFrame)
  }

  // MARK: frames
  public func receive(_ frame: StreamFrame, scope: String) {
    switch frame {
    case .event(let e) where e.durability == "ephemeral":
      apply(e)   // live-only: its seq is the last durable one, so it never touches dedupe or the cursor
    case .event(let e):
      if pendingReset[scope] != nil, let s = pendingReset[scope]?.snapshotSeq, e.seq <= s { return }
      if e.seq <= (floor[scope] ?? 0) { return }                 // already in the snapshot
      if seen[scope]?[e.id] != nil { duplicatesDropped += 1; return }   // dedupe by envelope id (groups share a seq)
      let top = max(lastSeq[scope] ?? 0, e.seq)
      seen[scope, default: [:]][e.id] = e.seq
      if seen[scope]!.count > 512 { seen[scope] = seen[scope]!.filter { $0.value >= top } }  // a resend never goes below the cursor
      lastSeq[scope] = top
      apply(e)
      if Self.lifecycleRun(scope) != nil { notify(e) }
      if scope == "daemon", ["daemon.resumed", "engine.restarted", "engine.ready"].contains(e.type) {
        checkRecovery()
      }
      if scope == "daemon" || e.type == "run.created" { syncLifecycleFeeds() }
    case .cursor(let n):
      cursor[scope] = n; return
    case .unauthorized:
      unauthorized = true
    case .link(let up):
      // A followed run's feed (re)connected: thread frames are live only, so what was written while it was away is read
      // from the route, and a column that failed while the daemon was unreachable reads again now.
      if up, let run = Self.lifecycleRun(scope), threadStreamRuns.contains(run) { rereadThreads(runs: [run]); return }
      guard scope == "daemon" else { return }   // the panel follows the daemon feed only
      if up, !daemonLoaded {
        // The daemon answered. Its run list follows on the same connection (the daemon scope has no snapshot to end);
        // say so a moment later, so an empty list isn't shown before the runs that were on their way.
        daemonLoaded = true
        Task { [weak self] in try? await Task.sleep(for: .milliseconds(300)); self?.changed() }
      }
      // Up, with nothing known of what the daemon can do: its first reads timed out while it was busy or starting, and the
      // link never went down to say "back" below. Read them again, or the composer keeps hiding what depends on them.
      if up, capabilities.isEmpty, !daemonUnreachable { Task { await refreshDaemonInfo() } }
      guard daemonUnreachable == up else { return }
      daemonUnreachable = !up
      if !up { recoveryCheck?.cancel(); recovery = nil }
      // Back: what the daemon can do and offers may have changed (a restart, an upgrade), and a first read made while it
      // was down got nothing, which hid the composer's Local/VM and driver row until the app was restarted.
      if up { Task { await refreshDaemonInfo() } }
      // Back: every followed thread reads again from its cursor, a failed one included (its error clears when it
      // works). A finished run has no lifecycle feed to say so itself.
      if up { rereadThreads(runs: threadStreamRuns) }
    case .snapshotSteps(let st): pendingReset[scope, default: ResetBuffer()].steps += st; return
    case .snapshotThreads(let m): pendingReset[scope, default: ResetBuffer()].messages += m; return
    case .reset(let s, _):
      pendingReset[scope] = ResetBuffer(snapshotSeq: s)
      return
    case .snapshotRun(let r): pendingReset[scope, default: ResetBuffer()].runs.append(r); return
    case .snapshotAgents(let a): pendingReset[scope, default: ResetBuffer()].agents += a; return
    case .snapshotApprovals(let a): pendingReset[scope, default: ResetBuffer()].approvals += a; return
    case .snapshotEnd(let s):
      let buf = pendingReset.removeValue(forKey: scope) ?? ResetBuffer()
      if let rid = Self.lifecycleRun(scope) { mergeLifecycle(runId: rid, key: scope, from: buf, snapshotSeq: s) }
      else { rebuild(scope: scope, from: buf, snapshotSeq: s) }
      floor[scope] = s; seen[scope] = [:]; cursor[scope] = max(cursor[scope] ?? 0, s)
      if scope == "daemon" { syncLifecycleFeeds() }
    case .ignored: return
    }
    changed()
  }

  /// Drop local state owned by `scope` and apply the snapshot (handles both `compacted` and `overflow`).
  func rebuild(scope: String, from b: ResetBuffer, snapshotSeq: Int) {
    resetCount += 1
    let owned: Set<String> = scope == "daemon" ? Set(runs.keys) : [scope]
    let keepOpen = scope == "daemon" ? openRunId : nil   // the open run's own stream owns its detail
    for id in owned where id != keepOpen { runs[id]?.agents.keys.forEach { threads.removeValue(forKey: $0) }; runs.removeValue(forKey: id) }
    for (id, a) in approvals where a.runId.map(owned.contains) ?? (scope == "daemon") { if a.runId != keepOpen || a.runId == nil { approvals.removeValue(forKey: id) } }
    for r in b.runs {
      var run = runs[r.id] ?? Run(id: r.id, projectId: r.projectId, label: r.label, goal: nil, state: r.state, startedAtMs: nil, lastEventMs: 0)
      run.projectId = r.projectId; run.label = r.label; run.state = r.state; run.goal = r.goal.map(UntrustedText.init)
      run.daemonTitle = Self.daemonTitle(r)
      run.startedAtMs = run.startedAtMs ?? epochMs(iso: r.createdAt); run.sandbox = r.sandbox ?? run.sandbox
      run.goalBranch = r.goalBranch ?? run.goalBranch
      run.archived = r.archived ?? false
      runs[r.id] = run
    }
    let agentRuns = Set(b.agents.map(\.runId)).union(b.steps.compactMap { $0.runId ?? ($0.scope.hasPrefix("run-") ? $0.scope : nil) })
    for rid in agentRuns {
      runs[rid]?.agents.keys.forEach { threads.removeValue(forKey: $0) }
      runs[rid, default: Run(id: rid, projectId: nil, label: nil, goal: nil, state: "running", startedAtMs: nil, lastEventMs: 0)].agents = [:]
      runs[rid]?.steps = []; runs[rid]?.lifecycle = []
    }
    // Activity: replay snapshot.steps (real step history, oldest first) through the reducer.
    let state = Dictionary(b.runs.map { ($0.id, $0.state) }, uniquingKeysWith: { $1 })
    for e in b.steps.sorted(by: { $0.seq < $1.seq }) { apply(e) }
    for (rid, st) in state { runs[rid]?.state = st }          // the snapshot's state wins over replayed transitions
    // Agents: the snapshot is authoritative for status/text/task; replay supplies key/repo/spawn order.
    for (i, a) in b.agents.enumerated() {
      let old = runs[a.runId]?.agents[a.id], created = epochMs(iso: a.createdAt) ?? old?.createdAtMs
      var ag = Agent(id: a.id, runId: a.runId, parent: a.parent, depth: a.depth, profile: a.profile, status: AgentStatus(wire: a.status),
                     task: a.task.map(UntrustedText.init), key: old?.key, repo: a.workspace?.label ?? old?.repo, spawnedAtMs: old?.spawnedAtMs ?? created ?? i, activity: a.activity?.text)
      ag.createdAtMs = created
      ag.taskAttachment = AttachmentRef(a.taskAttachment); ag.updatedAtMs = epochMs(iso: a.updatedAt) ?? old?.updatedAtMs
      ag.activityKind = a.activity?.kind; ag.setup = a.activity?.setup; ag.wake = AgentWake(activity: a.activity?.wake)
      ag.resultSummary = (a.result?["summary"]?.string).map(UntrustedText.init) ?? old?.resultSummary
      ag.provider = Provider(wire: a.provider) ?? old?.provider; ag.model = a.model ?? old?.model
      ag.activityAtMs = epochMs(iso: a.activity?.at) ?? old?.activityAtMs
      ag.read(result: a.result)
      ag.title = a.title.map(UntrustedText.init) ?? old?.title; ag.titleSource = a.titleSource ?? old?.titleSource
      ag.avatarSeed = a.avatarSeed ?? old?.avatarSeed
      ag.avatar = a.avatar ?? old?.avatar
      ag.continuedAtMs = epochMs(iso: a.continued?.at) ?? old?.continuedAtMs
      ag.asked = AskedQuestion(a.asked)
      runs[a.runId]?.agents[a.id] = ag
      if let j = runs[a.runId]?.steps.firstIndex(where: { $0.id == "agent:\(a.id)" }) { runs[a.runId]?.steps[j].status = Self.stepStatus(ag.status) }
    }
    // Replayed approval.requested may be stale; snapshot.approvals is the pending set.
    for (id, a) in approvals where a.runId.map(agentRuns.contains) ?? false { approvals.removeValue(forKey: id) }
    for m in b.messages { appendMessage(m) }
    for a in b.approvals where a.status == "pending" {
      let rid = a.requestedBy?.runId ?? (scope.hasPrefix("run-") ? scope : nil)
      approvals[a.approvalId] = PendingApproval(id: a.approvalId, runId: rid, agentId: a.requestedBy?.agentId, kind: a.kind, question: a.question,
                                                subject: a.subject ?? [:], requestedAtMs: epochMs(iso: a.requestedAt))
      approvalSeq[a.approvalId] = snapshotSeq
    }
    lastSeq[scope] = snapshotSeq
  }

  /// Changes one agent (AgentTitle.swift: its title): `runs` is set here only.
  func updateAgent(_ runId: String, _ agentId: String, _ f: (inout Agent) -> Void) {
    guard runs[runId]?.agents[agentId] != nil else { return }
    f(&runs[runId]!.agents[agentId]!)
  }

  /// Changes one approval (Asked.swift: who a question is asked of): `approvals` is set here only.
  func updateApproval(_ id: String, _ f: (inout PendingApproval) -> Void) {
    guard approvals[id] != nil else { return }
    f(&approvals[id]!)
  }

  /// Changes one run's goal branch (GoalBranch.swift): `runs` is set here only.
  func updateGoalBranch(_ runId: String, _ f: (inout GoalBranchSummary?) -> Void) {
    guard runs[runId] != nil else { return }
    f(&runs[runId]!.goalBranch)
  }

  // MARK: reducer
  func apply(_ e: Envelope) {
    let d = e.data
    let runId = e.runId ?? d["runId"]?.string ?? (e.scope.hasPrefix("run-") ? e.scope : nil)
    if let runId {
      var r = runs[runId] ?? Run(id: runId, projectId: e.projectId, label: nil, goal: nil, state: "running", startedAtMs: e.epochMs, lastEventMs: e.epochMs)
      r.lastEventMs = max(r.lastEventMs, e.epochMs); if r.projectId == nil { r.projectId = e.projectId }
      runs[runId] = r
    }
    let agentId = e.agentId ?? d["agentId"]?.string
    defer { reduceThread(e, runId: runId, agentId: agentId) }
    switch e.type {
    case "run.created":
      guard let runId else { return }
      runs[runId]?.goal = d["goal"]?.string.map(UntrustedText.init); runs[runId]?.startedAtMs = e.epochMs
      if let l = d["label"]?.string { runs[runId]?.label = l }
      if let sb = d["sandbox"]?.string { runs[runId]?.sandbox = sb }
    case "run.started", "run.paused", "run.resumed", "run.completed", "run.failed", "run.cancelled", "run.deleted":
      guard let runId else { return }
      let t = RunTransition(type: e.type, cause: d["cause"]?.string, agentId: d["agentId"]?.string ?? e.agentId, seq: e.seq, epochMs: e.epochMs)
      runs[runId]?.state = t.state; runs[runId]?.lifecycle.append(t)
      settleControl(runId: runId)
      if e.type == "run.deleted" {
        runs[runId]?.agents.keys.forEach { threads.removeValue(forKey: $0) }
        runs.removeValue(forKey: runId)
        for (id, a) in approvals where a.runId == runId { approvals.removeValue(forKey: id) }
        subs.removeValue(forKey: Self.lifecycleKey(runId))?.cancel()
      }
    case "run.goal_completed", "run.pr_opened", "run.branch_kept":
      guard let runId else { return }
      applyGoalEvent(e, runId: runId)
    case "run.new":
      guard let runId else { return }
      runs[runId]?.label = d["label"]?.string
    case "run.titled":
      // Its planner named the run (agents.title): the title bar's name, unless the run has a label of its own.
      guard let runId else { return }
      runs[runId]?.agentTitle = d["title"]?.string.map { UntrustedText($0).firstLine }
    case "agent.titled":
      // Not narrowed: a title also names the agent in its siblings' rows (a shared title brings back suffixes), the
      // decks' "who asks" and the project's title.
      applyTitle(e, runId: runId, agentId: agentId)
    case "agent.spawned":
      guard let runId, let id = agentId ?? Optional(e.entity) else { return }
      let parent = d["parent"]?.string
      let profile = d["profile"]?.string ?? d["profile"]?["name"]?.string ?? d["agent"]?["profile"]?.string
      let depth = d["depth"]?.int ?? parent.flatMap { runs[runId]?.agents[$0].map { $0.depth + 1 } } ?? 0
      var a = Agent(id: id, runId: runId, parent: parent, depth: depth, profile: profile, status: .pending,
                    task: d["task"]?.string.map(UntrustedText.init), key: d["key"]?.string,
                    repo: d["workspace"]?["label"]?.string ?? d["repo"]?.string ?? d["agent"]?["repo"]?.string, spawnedAtMs: e.epochMs)
      a.taskAttachment = AttachmentRef(d["taskAttachment"])
      a.provider = Provider(wire: d["agent"]?["provider"]?.string ?? d["agent"]?["kind"]?.string)
      a.model = d["agent"]?["model"]?.string
      a.createdAtMs = e.epochMs
      a.title = d["title"]?.string.map(UntrustedText.init); a.titleSource = d["titleSource"]?.string
      a.avatarSeed = d["avatarSeed"]?.string
      a.avatar = ProfileAvatar(d["avatar"])
      runs[runId]?.agents[id] = a
      upsertStep(runId: runId, Step(id: "agent:\(id)", seq: e.seq, epochMs: e.epochMs, agentId: id, kind: .agent,
                                    phase: Self.phase(a.kind), text: a.displayName, detail: a.task, status: .queued))
    case "agent.status_changed", "agent.status": setStatus(runId, agentId, AgentStatus(wire: d["status"]?.string), e)
    case "agent.done":
      setStatus(runId, agentId, .done, e)
      if let runId, let agentId, let sum = d["result"]?["summary"]?.string { runs[runId]?.agents[agentId]?.resultSummary = UntrustedText(sum) }
      readResult(runId, agentId, d)
    case "agent.failed", "drive.failed": setStatus(runId, agentId, .failed, e); readResult(runId, agentId, d)
    case "agent.cancelled", "agent.reaped": setStatus(runId, agentId, .cancelled, e)
    case "agent.paused":
      setStatus(runId, agentId, .paused, e); readResult(runId, agentId, d)
      // A usage limit resumes by itself at `until` (the result's resetAt may be unknown).
      if let runId, let agentId, d["result"]?["limit"]?.string == "quota", runs[runId]?.agents[agentId]?.resetAtMs == nil, let u = d["until"]?.int {
        runs[runId]?.agents[agentId]?.resetAtMs = u
      }
    case "agent.continued":
      // Capability agents.idle: a message woke this idle agent into its next attempt: it runs again (waking while it
      // is set up), its last outcome no longer its state.
      setStatus(runId, agentId, .running, e)
      if let runId, let agentId {
        runs[runId]?.agents[agentId]?.continuedAtMs = e.epochMs; runs[runId]?.agents[agentId]?.setupMarks = []
        runs[runId]?.agents[agentId]?.limit = nil; runs[runId]?.agents[agentId]?.resetAtMs = nil
      }
    case "agent.model_changed":
      // Capability agents.messages.model: the model its next turns run with; shown once it applies.
      if let runId, let agentId, d["applied"]?.bool == true, let m = d["model"]?.string { runs[runId]?.agents[agentId]?.model = m }
    case "run.archived", "run.restored":
      guard let runId else { return }
      runs[runId]?.archived = e.type == "run.archived"
    case "agent.asked", "agent.answered", "agent.question_passed", "agent.question_withdrawn":
      // Capability agents.ask: the question an agent asked and stopped on (Asked.swift).
      applyAsk(e, runId: runId, agentId: agentId)
    case "agent.resumed", "agent.started":
      setStatus(runId, agentId, .running, e)
      if let runId, let agentId { runs[runId]?.agents[agentId]?.limit = nil; runs[runId]?.agents[agentId]?.resetAtMs = nil }
    case "agent.thread_item_changed":
      applyThreadFrame(runId: runId, agentId: agentId, d)
      // Up to four frames a second per item: narrowed, so only that agent's thread (and its run's last-event time) re-render.
      if let runId, let agentId { mark(.run(runId), .agent(agentId), .thread(agentId)) }
    case "agent.step":
      // One finished step of an agent (capability agent.steps): "Read 4 files", then "Edited a file", in order. Keyed
      // like the daemon dedupes it (agent, kind, start), so a replay or a re-driven agent doesn't add a row twice.
      guard let runId, let agentId, let a = runs[runId]?.agents[agentId] else { return }
      let kind = d["kind"]?.string ?? "tool"
      let started = d["startedAt"]?.int ?? e.epochMs
      upsertStep(runId: runId, Step(id: "step:\(agentId):\(kind):\(started)", seq: e.seq, epochMs: d["endedAt"]?.int ?? e.epochMs, agentId: agentId,
                                    kind: StepKind(activityKind: kind), phase: Self.phase(a.kind), text: e.text ?? kind.prefix(1).uppercased() + kind.dropFirst(),
                                    detail: nil, status: .done))
    case "agent.activity_changed":
      guard let runId, let agentId, runs[runId]?.agents[agentId] != nil else { return }
      runs[runId]?.agents[agentId]?.activity = d["activity"]?["text"]?.string
      runs[runId]?.agents[agentId]?.activityKind = d["activity"]?["kind"]?.string
      runs[runId]?.agents[agentId]?.setup = AgentSetup(d["activity"]?["setup"])
      if let ph = runs[runId]?.agents[agentId]?.setup?.phase, d["activity"]?["kind"]?.string == "setup", runs[runId]?.agents[agentId]?.setupMarks.last?.phase != ph {
        runs[runId]?.agents[agentId]?.setupMarks.append(SetupMark(phase: ph, atMs: epochMs(iso: d["activity"]?["at"]?.string) ?? e.epochMs))
      }
      runs[runId]?.agents[agentId]?.wake = AgentWake(activity: d["activity"]?["wake"])
      runs[runId]?.agents[agentId]?.activityAtMs = epochMs(iso: d["activity"]?["at"]?.string) ?? e.epochMs
      if let st = d["status"]?.string { runs[runId]?.agents[agentId]?.status = AgentStatus(wire: st) }
      mark(.run(runId), .agent(agentId), .thread(agentId))   // live, once a second per agent: narrowed
    case "agent.wake_armed":
      // Capability agents.wake: its turn ended with a wake armed: it waits between turns (still running).
      guard let runId, let agentId, runs[runId]?.agents[agentId] != nil else { return }
      runs[runId]?.agents[agentId]?.wake = AgentWake(armed: d, at: e.epochMs)
      mark(.run(runId), .agent(agentId), .thread(agentId))
    case "agent.woken", "agent.wake_cancelled":
      guard let runId, let agentId, let w = runs[runId]?.agents[agentId]?.wake, w.id == d["wakeId"]?.string else { return }
      runs[runId]?.agents[agentId]?.wake = nil
      mark(.run(runId), .agent(agentId), .thread(agentId))
    case "verify.started", "verify.passed", "verify.failed":
      guard let runId else { return }
      let st: StepStatus = e.type == "verify.started" ? .running : e.type == "verify.passed" ? .done : .failed
      let text = e.type == "verify.started" ? "Verifying" : e.type == "verify.passed" ? "Verified" : "Verification failed"
      upsertStep(runId: runId, Step(id: "verify:\(e.entity)", seq: e.seq, epochMs: e.epochMs, agentId: agentId, kind: .verify, phase: .ship, text: text, detail: nil, status: st))
    case "merge.started", "merge.succeeded", "merge.failed", "merge.approval_requested", "merge.awaiting_approval", "merge.approved", "merge.denied":
      guard let runId else { return }
      let key = d["id"]?.string ?? e.entity
      let (st, text): (StepStatus, String) = switch e.type {
        case "merge.started": (.running, "Merging")
        case "merge.succeeded": (.done, "Merged")
        case "merge.failed": (.failed, "Merge failed")
        case "merge.approval_requested", "merge.awaiting_approval": (.waiting, "Waiting for merge approval")
        case "merge.approved": (.running, "Merge approved")
        default: (.failed, "Merge denied")
      }
      // How the agent's merge ended, as its result says once it's re-read (a denial comes after the agent finished).
      if let agentId, let state = ["merge.succeeded": "merged", "merge.failed": "failed", "merge.denied": "denied"][e.type] {
        let target = d["target"]?.string ?? runs[runId]?.agents[agentId]?.merge?.target
        runs[runId]?.agents[agentId]?.merge = MergeOutcome(state: state, target: target)
      }
      let line = Self.branchLine(kind: "merge", subject: d)
      upsertStep(runId: runId, Step(id: "merge:\(key)", seq: e.seq, epochMs: e.epochMs, agentId: agentId, kind: .git, phase: .ship,
                                    text: line.map { "\(text) \($0)" } ?? text, detail: d["reason"]?.string.map(UntrustedText.init), status: st))
    case "approval.requested":
      guard let id = d["approvalId"]?.string else { return }
      let rid = d["requestedBy"]?["runId"]?.string ?? runId
      let aid = d["requestedBy"]?["agentId"]?.string ?? agentId
      let kind = d["kind"]?.string ?? "custom"
      let q = d["question"]?.string ?? d["summary"]?.string ?? "Approve \(kind)?"
      var subject: [String: JSONValue] = [:]; if case .object(let o)? = d["subject"] { subject = o }
      approvals[id] = PendingApproval(id: id, runId: rid, agentId: aid, kind: kind, question: q, subject: subject, requestedAtMs: e.epochMs)
      approvalSeq[id] = e.seq
      if let rid { upsertStep(runId: rid, Step(id: "approval:\(id)", seq: e.seq, epochMs: e.epochMs, agentId: aid, kind: .approval, phase: .ship,
                                               text: "Waiting for approval", detail: UntrustedText(q), status: .waiting)) }
    case "approval.decided":
      guard let id = d["approvalId"]?.string else { return }
      let rid = approvals[id]?.runId ?? runId
      if let a = approvals[id] { noteProposalDecided(a, d, atMs: e.epochMs) }
      approvals.removeValue(forKey: id)
      let status = d["status"]?.string ?? (d["decision"]?.string == "deny" ? "denied" : "approved")
      if let rid, let i = runs[rid]?.steps.firstIndex(where: { $0.id == "approval:\(id)" }) {
        runs[rid]?.steps[i].status = status == "approved" ? .done : .failed
        runs[rid]?.steps[i].text = status == "approved" ? "Approved" : status.prefix(1).uppercased() + status.dropFirst()
      }
    default: break   // unknown types are ignored (payloads and type set are open)
    }
  }

  func notify(_ e: Envelope) {
    guard let onNotify else { return }
    switch e.type {
    case "approval.requested":
      guard let id = e.data["approvalId"]?.string, let a = approvals[id] else { return }
      // Named as its column and tab name it ("lead · login redirect asks").
      let asker = a.runId.flatMap { rid in waitingAgent(a).flatMap { columnHeader(runId: rid, agentId: $0)?.label } }
      onNotify(.approvalRequested(approvalId: id, runId: a.runId, question: a.question, asker: asker))
    case "run.goal_completed":
      // Ready: the notice says how much landed, so it waits for the goal view.
      guard let rid = e.runId ?? e.data["runId"]?.string, goalNoticed.insert(rid).inserted else { return }
      Task { await self.raiseGoalNotice(rid, stopped: false, otherwise: nil) }
    case "run.completed", "run.failed", "run.cancelled":
      guard let rid = e.runId ?? e.data["runId"]?.string else { return }
      let finished = Notice.runFinished(runId: rid, type: e.type, title: runs[rid]?.title ?? rid)
      // A goal branch run that stopped (failed or cancelled before the planner was done): with work landed, the goal
      // notice says so instead; without, it is a run that failed or was stopped, as before.
      if e.type != "run.completed", goalBranchSupported, let g = runs[rid]?.goalBranch, g.state != GoalBranchSummary.prOpened,
         g.state != GoalBranchSummary.kept, goalNoticed.insert(rid).inserted {
        Task { await self.raiseGoalNotice(rid, stopped: true, otherwise: finished) }
        return
      }
      onNotify(finished)
    case "agent.paused":
      // A usage limit: said once per run while its agents wait on it (the first agent it pauses).
      guard e.data["result"]?["limit"]?.string == "quota", let rid = e.runId ?? e.data["runId"]?.string,
            let aid = e.agentId ?? e.data["agentId"]?.string, let run = runs[rid], let agent = run.agents[aid] else { return }
      let paused = run.agents.values.filter { $0.status == .paused && $0.limit == "quota" }
      guard paused.count == 1, paused.first?.id == aid else { return }
      onNotify(.usageLimit(runId: rid, agentId: aid, title: run.title, asker: columnHeader(runId: rid, agentId: aid)?.label,
                           resumesAtMs: agent.resetAtMs))
    default: return
    }
  }

  /// `Run.title` as the daemon sent it (agent- or user-written: plain text), with its source.
  nonisolated static func daemonTitle(_ r: SnapshotRun) -> RunTitle? {
    guard let t = r.title.map({ UntrustedText($0).firstLine }), !t.isEmpty else { return nil }
    return RunTitle(text: t, source: .init(wire: r.titleSource ?? "goal"))
  }

  /// Lifecycle feed snapshot: run state, agent statuses and pending approvals for one run. Leaves Activity alone
  /// (the run stream owns it when open).
  func mergeLifecycle(runId: String, key: String, from b: ResetBuffer, snapshotSeq: Int) {
    for r in b.runs {
      var run = runs[r.id] ?? Run(id: r.id, projectId: r.projectId, label: r.label, goal: nil, state: r.state, startedAtMs: nil, lastEventMs: 0)
      run.projectId = r.projectId ?? run.projectId; run.label = r.label ?? run.label; run.state = r.state
      if let g = r.goal { run.goal = UntrustedText(g) }
      run.daemonTitle = Self.daemonTitle(r)
      run.startedAtMs = run.startedAtMs ?? epochMs(iso: r.createdAt); run.sandbox = r.sandbox ?? run.sandbox
      run.goalBranch = r.goalBranch ?? run.goalBranch
      run.archived = r.archived ?? false
      runs[r.id] = run
    }
    for (i, a) in b.agents.enumerated() where runs[a.runId] != nil {
      if var old = runs[a.runId]?.agents[a.id] {
        old.status = AgentStatus(wire: a.status); old.activity = a.activity?.text; old.activityKind = a.activity?.kind; old.setup = a.activity?.setup
        old.wake = AgentWake(activity: a.activity?.wake)
        if let sum = a.result?["summary"]?.string { old.resultSummary = UntrustedText(sum) }
        old.updatedAtMs = epochMs(iso: a.updatedAt) ?? old.updatedAtMs; old.repo = a.workspace?.label ?? old.repo
        old.provider = Provider(wire: a.provider) ?? old.provider; old.model = a.model ?? old.model
        old.activityAtMs = epochMs(iso: a.activity?.at) ?? old.activityAtMs
        old.createdAtMs = epochMs(iso: a.createdAt) ?? old.createdAtMs
        old.read(result: a.result)
        if let t = a.title { old.title = UntrustedText(t); old.titleSource = a.titleSource }
        old.avatarSeed = a.avatarSeed ?? old.avatarSeed
        old.avatar = a.avatar ?? old.avatar
        old.continuedAtMs = epochMs(iso: a.continued?.at) ?? old.continuedAtMs
        old.asked = AskedQuestion(a.asked)
        runs[a.runId]?.agents[a.id] = old
      } else {
        var ag = Agent(id: a.id, runId: a.runId, parent: a.parent, depth: a.depth, profile: a.profile, status: AgentStatus(wire: a.status),
                       task: a.task.map(UntrustedText.init), key: nil, repo: a.workspace?.label, spawnedAtMs: epochMs(iso: a.createdAt) ?? i, activity: a.activity?.text)
        ag.createdAtMs = epochMs(iso: a.createdAt)
        ag.taskAttachment = AttachmentRef(a.taskAttachment); ag.resultSummary = (a.result?["summary"]?.string).map(UntrustedText.init)
        ag.updatedAtMs = epochMs(iso: a.updatedAt); ag.activityKind = a.activity?.kind; ag.setup = a.activity?.setup; ag.wake = AgentWake(activity: a.activity?.wake)
        ag.provider = Provider(wire: a.provider); ag.model = a.model
        ag.activityAtMs = epochMs(iso: a.activity?.at); ag.read(result: a.result)
        ag.title = a.title.map(UntrustedText.init); ag.titleSource = a.titleSource
        ag.avatarSeed = a.avatarSeed
        ag.avatar = a.avatar
        ag.continuedAtMs = epochMs(iso: a.continued?.at)
        ag.asked = AskedQuestion(a.asked)
        runs[a.runId]?.agents[a.id] = ag
      }
    }
    for a in b.approvals where a.status == "pending" && approvals[a.approvalId] == nil {
      approvals[a.approvalId] = PendingApproval(id: a.approvalId, runId: a.requestedBy?.runId ?? runId, agentId: a.requestedBy?.agentId, kind: a.kind,
                                                question: a.question, subject: a.subject ?? [:], requestedAtMs: epochMs(iso: a.requestedAt))
      approvalSeq[a.approvalId] = approvalSeq[a.approvalId] ?? snapshotSeq
    }
    lastSeq[key] = snapshotSeq
  }

  func setStatus(_ runId: String?, _ agentId: String?, _ s: AgentStatus, _ e: Envelope) {
    guard let runId, let agentId, runs[runId]?.agents[agentId] != nil else { return }
    runs[runId]?.agents[agentId]?.status = s; runs[runId]?.agents[agentId]?.updatedAtMs = e.epochMs
    if s != .running { runs[runId]?.agents[agentId]?.wake = nil }   // only a running agent waits between turns
    settleAgentControl(agentId: agentId, status: s)
    if let i = runs[runId]?.steps.firstIndex(where: { $0.id == "agent:\(agentId)" }) {
      runs[runId]?.steps[i].status = Self.stepStatus(s); runs[runId]?.steps[i].epochMs = e.epochMs
    }
  }
  /// agent.done / failed / paused carry the agent's `result`: its cost, limit, error, checks and merge.
  func readResult(_ runId: String?, _ agentId: String?, _ d: [String: JSONValue]) {
    guard let runId, let agentId, runs[runId]?.agents[agentId] != nil else { return }
    runs[runId]?.agents[agentId]?.read(result: d["result"])
  }
  func upsertStep(runId: String, _ s: Step) {
    if let i = runs[runId]?.steps.firstIndex(where: { $0.id == s.id }) { runs[runId]?.steps[i] = s } else { runs[runId]?.steps.append(s) }
  }
  nonisolated static func stepStatus(_ s: AgentStatus) -> StepStatus {
    switch s { case .running: .running; case .done, .handedOff: .done; case .failed: .failed; case .cancelled: .stopped; case .paused: .paused; case .pending, .unknown: .queued }
  }
  nonisolated static func phase(_ k: ProfileKind) -> Phase { switch k { case .planner: .plan; case .critic: .ship; default: .build } }
  /// "fix/backfill → main" for merges; host/name for other kinds. Built only from structured subject fields.
  nonisolated static func branchLine(kind: String, subject: [String: JSONValue]) -> String? {
    func str(_ v: JSONValue?) -> String? { v?.string ?? v?["name"]?.string ?? v?["branch"]?.string }
    switch kind {
    case "merge":
      let ref = str(subject["ref"]), target = str(subject["target"])
      if let ref, let target { return UntrustedText("\(ref) → \(target)").plain }
      return (ref ?? target).map { UntrustedText($0).plain }
    case "egress": return subject["host"]?.string.map { UntrustedText($0).plain }
    case "secret": return subject["name"]?.string.map { UntrustedText($0).plain }
    default: return nil
    }
  }

  // MARK: actions
  /// Approve or deny. Retries of the same (approval, decision) reuse one Idempotency-Key, so a lost response
  /// replays the first result instead of deciding twice.
  @discardableResult
  public func decide(_ approvalId: String, _ decision: ApprovalDecision) async -> DecisionState {
    guard var a = approvals[approvalId], let decider else { return .failed("unavailable") }
    if case .decided = a.decision { return a.decision }
    if case .submitting = a.decision { return a.decision }
    let key = a.idempotencyKeys[decision] ?? makeKey()
    a.idempotencyKeys[decision] = key; a.decision = .submitting(decision); approvals[approvalId] = a; changed()
    let result: DecisionState
    do {
      switch try await decider.decide(approvalId: approvalId, decision: decision, idempotencyKey: key) {
      case .decided(let r): result = .decided(status: r.status, by: r.decidedBy?.principal, alreadyDecided: false)
      case .alreadyDecided(let r): result = .decided(status: r?.status ?? "decided", by: r?.decidedBy?.principal, alreadyDecided: true)
      case .idempotencyConflict(let m):
        approvals[approvalId]?.idempotencyKeys[decision] = nil   // key is poisoned; next tap mints a fresh one
        result = .failed(m)
      }
    } catch is Unauthorized { unauthorized = true; result = .failed("capcomd rejected the token") }
    catch { result = .failed("Couldn't reach capcomd") }   // key kept for a safe retry
    approvals[approvalId]?.decision = result
    changed()
    return result
  }

  /// Narrows the next `changed()` to these keys. Only for a change known to touch nothing else.
  func mark(_ keys: ChangeKey...) { pendingChanges.formUnion(keys) }
  func changed() {
    let keys: Set<ChangeKey> = pendingChanges.isEmpty ? [.all] : pendingChanges
    pendingChanges = []
    onChange?(); onChanges?(keys)
  }
}

/// What a change touched (`CapcomdStore.onChanges`).
public enum ChangeKey: Hashable, Sendable {
  /// Anything may have changed.
  case all
  /// A run's own fields (state, last event, its agents' statuses or activity lines).
  case run(String)
  /// One agent's fields (status, activity line).
  case agent(String)
  /// One agent's thread (its items).
  case thread(String)
  /// The run and agent in focus (`CapcomdStore.selection`).
  case selection
}
