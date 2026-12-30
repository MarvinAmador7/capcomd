#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import Observation
import UserNotifications
import CapcomdStore
import CapcomdLive
import CapcomdClient
import CapcomdBot
import CapcomdSettings

/// The menu bar panel's view of the app's one store (the window reads the same store, AppSession's). The store stays
/// platform-neutral; every store change bumps `revision`, and computed properties read it so SwiftUI tracks them.
@Observable @MainActor
final class AppModel {
  /// The session's store, replaced with each new token.
  @ObservationIgnored private(set) var store: CapcomdStore
  /// The composer's inline project setup (ProjectSetupInline.swift), on `store`.
  @ObservationIgnored private(set) var setup: ProjectSetupFlow
  private(set) var revision = 0
  /// The token, pairing, daemon start and store the window shares (CapcomdUI/AppSession.swift).
  @ObservationIgnored let session: AppSession
  /// The saved token is still being loaded.
  var tokenPending: Bool { session.token == .reading }
  /// No token yet: pairing, or it couldn't (no CLI, or it failed).
  var tokenMissing: Bool { switch session.token { case .pairing, .needsCLI, .failed: true; default: false } }
  /// The panel shows how the app is connecting instead of its projects.
  var needsToken: Bool { _ = revision; return session.current == nil || store.unauthorized }
  /// Opens the window on a run, at an agent's column (the app sets it: every panel row leads there).
  @ObservationIgnored var openInWindow: (_ runId: String, _ agentId: String?) -> Void = { _, _ in }
  /// The boxd key was saved for a composer that sent the person to Settings (Cloud is picked now): the app brings that
  /// composer back (the window's Home; the panel has nothing to bring).
  @ObservationIgnored var cloudReady: (ComposerOrigin) -> Void = { _ in }

  /// The Settings window's model (CapcomdSettings), on the same store; its Terminal hand-offs are the onboarding's too.
  @ObservationIgnored let settings: SettingsModel

  init(session: AppSession) {
    self.session = session
    self.store = session.store
    self.setup = ProjectSetupFlow(store: session.store)
    self.settings = SettingsModel(store: session.store, session: session, host: .quiet)
  }

  private func attach(_ s: CapcomdStore) {
    store = s
    settings.attach(s)
    s.onCloudReady = { [weak self] origin in self?.cloudReady(origin) }
    s.onChange = { [weak self] in
      guard let self else { return }
      self.revision &+= 1
      self.settings.bump()
      DockBadge.update(s)   // Settings › Notifications › Badge app icon
      if s.unauthorized { self.session.storeRejected(s) }
      if !s.daemonUnreachable && s.daemonLoaded { self.session.reachable() }
    }
    setup = ProjectSetupFlow(store: s)
    setup.onChange = { [weak self] in self?.revision &+= 1 }
    s.onNotify = { [weak self] n in
      guard let self else { return }
      self.moment(n)
      // A goal branch run that is ready already said so (its goal notice): no second banner for its completion.
      if case .runFinished(let rid, "run.completed", _) = n, self.store.goalNoticed.contains(rid) { return }
      if self.store.prefs.allows(n) { Notifier.post(n, bot: self.notificationBot(n)) }   // Settings › General › Notifications
    }
  }


  // Identity moments: seen live only (never from a snapshot or a reopened panel), each once per run.
  @ObservationIgnored private var celebrations: [String: Date] = [:]
  @ObservationIgnored private var meetScheduled: Set<String> = []
  @ObservationIgnored private let launched = Date()

  /// A run that just completed (live): its project keeps a cheering card for `cheerFor` seconds. Never on failure.
  func moment(_ n: Notice) {
    guard case .runFinished(let rid, let type, _) = n, type == "run.completed" else { return }
    celebrations[rid] = Date(); revision &+= 1
    Task { [weak self] in try? await Task.sleep(for: .seconds(Theme.Moments.cheerFor)); self?.celebrations[rid] = nil; self?.revision &+= 1 }
  }
  func celebrating(_ p: Project) -> Run? {
    _ = revision
    return p.runs.first { celebrations[$0.id].map { Date().timeIntervalSince($0) < Theme.Moments.cheerFor } ?? false }
  }

  /// A run in its first seconds, started while the app was watching: the card shows "meet your team" until
  /// `meetWindow` has passed, then the tree.
  func meeting(_ p: Project) -> Run? {
    _ = revision
    let now = Date().timeIntervalSince1970 * 1000, start = launched.timeIntervalSince1970 * 1000
    guard let run = p.activeRuns.first(where: { r in
      guard let s = r.startedAtMs else { return false }
      return Double(s) >= start && now - Double(s) < Theme.Moments.meetWindow * 1000
    }), let s = run.startedAtMs else { return nil }
    if !meetScheduled.contains(run.id) {
      meetScheduled.insert(run.id)
      let left = Theme.Moments.meetWindow - (now - Double(s)) / 1000
      Task { [weak self] in try? await Task.sleep(for: .seconds(max(0.1, left))); self?.revision &+= 1 }
    }
    return run
  }

  /// The waiting agent's bot for an approval notification.
  func notificationBot(_ n: Notice) -> (traits: BotTraits, agentId: String)? {
    guard case .approvalRequested(let aid, let runId, _, _) = n, let runId, let agentId = store.approvals[aid]?.agentId,
          let t = bot(runId: runId, agentId: agentId) else { return nil }
    return (t, agentId)
  }

  /// The menu bar's model, on each store the session makes (the saved token, a pairing or a paste).
  static func live(session: AppSession) -> AppModel {
    Notifier.requestAuthorization()
    if Notifier.available { ApprovalNotifications.register() }
    let m = AppModel(session: session)
    m.settings.host = SettingsHost(notificationsAvailable: Notifier.available, showOnboarding: { OnboardingController.shared?.showAgain() },
                                   closePanel: { MenuBarPanel.close() }, chooseFolder: { await ProjectFolderPicker.choose(prompt: $0) },
                                   presenceChanged: { AppPresence.update() })
    ApprovalNotifications.onDecision = { [weak m] id, approve in m?.decide(id, approve ? .approve : .deny) }   // Approve / Deny in the notification
    // A click on any other notice opens the window on its run and agent.
    ApprovalNotifications.onOpen = { [weak m] rid, aid in m?.openInWindow(rid, aid) }
    #if DEBUG
    DispatchQueue.main.async { MenuBarDebug.start(m) }   // CAPCOMD_MENUBAR_CONTROL (MenuBarDebug.swift)
    #endif
    session.onStore { [weak m] s in m?.connect(s) }
    return m
  }

  /// A new store (a new token): attach to it; the session starts it.
  private func connect(_ s: CapcomdStore) {
    let again = connected
    connected = true
    attach(s)
    revision &+= 1
    if again { Task { await s.refreshSettings() } }   // Settings may be open on the old store's values
  }
  @ObservationIgnored private var connected = false

  /// Saves a pasted token in the file the window shares; both reconnect with it.
  func submitToken(_ raw: String) -> Bool { session.submit(pasted: raw) }
  /// The token came from `CAPCOMD_TOKEN` (development): Settings says so and offers no Reset.
  var tokenFromEnvironment: Bool { session.tokenFromEnvironment }

  /// A pref the store doesn't watch changed: views reading it re-render.
  func bump() { revision &+= 1 }

  var projects: [Project] { _ = revision; return store.projects }
  var badgeCount: Int { _ = revision; return store.badgeCount }
  func run(_ id: String) -> Run? { _ = revision; return store.runs[id] }
  func tree(_ runId: String) -> [AgentNode] { _ = revision; return store.agentTree(runId: runId) }
  func approvals(_ runId: String) -> [PendingApproval] { _ = revision; return store.approvals(forRun: runId) }
  func approval(_ id: String) -> PendingApproval? { _ = revision; return store.approvals[id] }
  func steps(_ runId: String) -> [Step] { _ = revision; return store.steps(forRun: runId) }
  func focusAgent(_ runId: String) -> Agent? { _ = revision; return store.focusAgent(runId: runId) }
  func controlState(_ runId: String) -> ControlState { _ = revision; return store.controlState[runId] ?? .idle }
  func pauseAction(_ runId: String) -> RunControl { _ = revision; return store.pauseAction(runId: runId) }
  func control(_ runId: String, _ action: RunControl) { Task { _ = await store.control(runId, action) } }
  /// The run and agent in focus in the window (the store's, so the panel marks them).
  var selection: Selection? { _ = revision; return store.selection }

  var startState: StartState { _ = revision; return store.startState }
  /// The daemon can't be reached right now (the app keeps retrying).
  var daemonUnreachable: Bool { _ = revision; return store.daemonUnreachable }
  /// The app and the daemon are versions apart that matter (a different minor): said under the composer.
  var versionSkew: VersionSkew? { _ = revision; return session.skew(daemon: store.daemonVersion) }
  /// The project checkout new runs go to (remembered); nil: the daemon's default project.
  var startRepo: String? {
    get { _ = revision; return store.prefs.startRepo }
    set { store.prefs.startRepo = newValue; revision &+= 1; Task { await store.refreshRunOptions() } }
  }
  /// Starts a run; when the daemon has no default repository, asks for the project folder once and remembers it.
  /// Who can drive a new run as its planner, and where it can run (`runs.options`); empty on daemons that can't say.
  var drivers: [DriverInfo] { _ = revision; return store.startDrivers }
  var sandboxes: [SandboxInfo] { _ = revision; return store.runOptions.sandboxes }
  /// Where new runs go: the default place (Settings › Runs) while it can be used, else the project's default.
  var startSandbox: SandboxInfo? { _ = revision; return store.startSandbox }
  /// The composer's Local / Cloud switch picks the default place too (Settings › Runs shows it as "Default").
  func pickSandbox(_ name: String) { store.setDefaultPlace(name) }
  /// What the composer's Local / Cloud switch shows (CapcomdStore/PlaceSwitch.swift).
  var placeSwitch: PlaceSwitch { _ = revision; return store.placeSwitch }
  /// A click on the switch; true when Settings should open on the boxd card.
  func placeSwitchAction(_ a: PlaceSwitch.Action) -> Bool { store.placeSwitchAction(a, from: .panel) }
  /// The driver's reasoning effort for new runs (nil: Auto). See CapcomdStore.startEffort.
  var startEffort: String? { _ = revision; return store.startEffort }
  func pickEffort(_ effort: String?) { store.pickEffort(effort) }
  /// The driver new runs go to: the one last picked while the daemon still offers it, else the project's default.
  var startDriver: DriverInfo? { _ = revision; return store.startDriver }
  func pickDriver(_ provider: String) { store.pickDriver(provider) }
  /// The driver chip and its menu, as the window's Home shows them: each harness's models, the effort, the chip's face.
  var modelMenu: ModelMenu { _ = revision; return store.modelMenu }
  /// A model in the driver menu: its driver drives new runs, on that model (nil: the driver's own).
  func pickModel(_ o: ModelMenu.Option) { if o.enabled { store.pickModel(o.model, driver: o.provider) } }

  func startRun(_ goal: String) async -> Bool {
    // The goal branch rows chose for this checkout: the base and the branch as shown (GoalBranchRows.swift).
    var choice = store.newRunChoice(goalSetup: goalSetup)
    var state = await store.startRun(goal: goal, choice)
    if case .needsRepo = state, let folder = await ProjectFolderPicker.choose() {
      // A folder that isn't set up yet shows its next steps in the composer (the goal stays: Set Up and Start). A set-up
      // one takes the run, with the project's own drivers (the daemon's, without a project, may have had none to offer).
      guard await setup.pick(folder, automatic: true) else { return false }
      choice = store.newRunChoice(goalSetup: nil)
      state = await store.startRun(goal: goal, choice)
    }
    if case .started = state { return true }
    return false
  }
  func clearStart() { store.clearStart() }

  // Goal branches (capability runs.goal_branch): the composer's rows (GoalBranchRows.swift) and the ready card.
  /// The base and goal branch for the next run, for the checkout it goes to.
  var goalSetup = GoalBranchSetup()
  /// The rows show for a project checkout on a daemon with goal branches; the default project and older daemons keep
  /// today's composer.
  var goalBranchesOffered: Bool { _ = revision; return store.goalBranchesOffered }
  /// The field the last Start's refusal is about ("base", "goalBranch").
  var startRefusedField: String? { _ = revision; return store.startRefusedField }
  /// Asks the daemon about the rows' question and files its answer against it (an older question's answer is dropped).
  func loadBranches(_ q: GoalBranchSetup.Query) async {
    if let f = await store.loadProjectBranches(path: q.path, goalBranch: q.goalBranch, base: q.base), !Task.isCancelled { goalSetup.receive(f, for: q) }
  }
  /// Try again (the base menu's item): the rows' question is asked once more.
  var branchesRetry = 0
  func retryBranches() { goalSetup.retry(); branchesRetry += 1 }
  /// The run's goal card (nil without a goal branch).
  func goalCard(_ runId: String) -> GoalCard? { _ = revision; return store.goalCard(runId: runId) }
  /// The goal view behind the card, read once per run here (the store reads it again on the goal events).
  @ObservationIgnored private var goalsAsked: Set<String> = []
  func loadGoal(_ runId: String) {
    guard goalsAsked.insert(runId).inserted else { return }
    Task { await store.loadGoal(runId: runId) }
  }
  /// Open PR: a stopped run asks the daemon's question first; else it opens (the daemon may still ask).
  func openPullRequest(_ card: GoalCard) {
    switch card.openTap {
    case .ask(let q): store.askToOpenStoppedPullRequest(runId: card.runId, question: q)
    case .open: Task { _ = await store.openPullRequest(runId: card.runId) }
    }
  }
  /// The person said yes to the stopped run's question.
  func confirmPullRequest(_ runId: String) { Task { _ = await store.openPullRequest(runId: runId, stopped: true) } }
  func cancelGoalAction(_ runId: String) { store.cancelGoalAction(runId: runId) }
  func keepBranch(_ runId: String) { Task { _ = await store.keepBranch(runId: runId) } }
  /// View diff: the compare on GitHub, else the run's Files tab.
  func viewGoalDiff(_ card: GoalCard) {
    if let u = card.diffURL { NSWorkspace.shared.open(u) } else { viewDiff(runId: card.runId) }
  }

  // Bot avatars (brand direction B): one team per run, siblings kept distinct (botTeam / avatarTeam). Agents join in spawn order, so
  // a newcomer never changes an earlier agent's bot. Recomputed only when the run's agents change.
  @ObservationIgnored private var teams: [String: (sig: String, bots: [String: BotTraits])] = [:]
  @ObservationIgnored private var avatarTeams: [String: (sig: String, avatars: [String: ResolvedAvatar])] = [:]
  func bot(runId: String, agentId: String) -> BotTraits? {
    _ = revision
    guard let run = store.runs[runId] else { return nil }
    let agents = run.agents.values.sorted { ($0.spawnedAtMs, $0.id) < ($1.spawnedAtMs, $1.id) }
    let sig = agents.map { "\($0.id):\($0.kind.rawValue):\($0.avatarSeed ?? "")" }.joined(separator: ",")
    if let t = teams[runId], t.sig == sig { return t.bots[agentId] }
    let traits = botTeam(agents.map { (seed: $0.avatarSeed ?? $0.id, role: Optional($0.kind.rawValue)) })
    let bots = Dictionary(uniqueKeysWithValues: zip(agents.map(\.id), traits))
    teams[runId] = (sig, bots)
    return bots[agentId]
  }

  func avatar(runId: String, agentId: String) -> ResolvedAvatar? {
    _ = revision
    _ = settings.revision
    guard let run = store.runs[runId] else { return nil }
    let def = AvatarBridge.defaultStyle(from: store.prefs)
    let agents = run.agents.values.sorted { ($0.spawnedAtMs, $0.id) < ($1.spawnedAtMs, $1.id) }
    let defSig = "\(def.collection.rawValue):\(def.surface?.finish?.rawValue ?? ""):\(def.surface?.texture?.rawValue ?? ""):\(def.surface?.backdrop?.rawValue ?? "")"
    let sig = defSig + "|" + agents.map { "\($0.id):\($0.kind.rawValue):\($0.avatarSeed ?? ""):\($0.avatar?.encodeJSON() ?? "")" }.joined(separator: ",")
    if let t = avatarTeams[runId], t.sig == sig { return t.avatars[agentId] }
    let members = agents.map { a in
      AvatarTeamMember(
        seed: a.avatarSeed ?? a.id,
        role: a.kind.rawValue,
        pinned: AvatarBridge.spec(from: a.avatar, fallbackSeed: a.avatarSeed ?? a.id, role: a.kind.rawValue)
      )
    }
    let resolved = CapcomdBot.avatarTeam(members, defaultStyle: def)
    let map = Dictionary(uniqueKeysWithValues: zip(agents.map(\.id), resolved))
    avatarTeams[runId] = (sig, map)
    return map[agentId]
  }

  /// Which AI the agent runs on, and its model when the daemon says.
  func provider(runId: String, agentId: String) -> (provider: Provider, model: String?)? {
    _ = revision
    guard let a = store.runs[runId]?.agents[agentId], let p = a.provider else { return nil }
    return (p, a.model)
  }

  /// The agent's bot name ("Ziggy"), shown beside its role in headers and handoffs and read in tooltips and VoiceOver.
  func botName(runId: String, agentId: String) -> String? { avatar(runId: runId, agentId: agentId)?.name ?? bot(runId: runId, agentId: agentId)?.name }

  /// The menu bar mark's face: a raised mitt when an approval waits, open eyes while anything runs, else sleepy.
  /// With bot faces off (Settings › General) it stays the plain mark, eyes open.
  var menuBarFace: MenuBarFace {
    _ = revision
    switch store.markFace { case .plain, .working: return .working; case .idle: return .idle; case .approval: return .approval }
  }

  // Panel height: each screen reports what its content needs; PanelView clamps it (Theme.Panel).
  var listHeight: CGFloat = 0
  /// The width the project composer's tool row needs (its pills and chips never truncate); the panel widens past
  /// Theme.panelWidth to fit it.
  var composerRowWidth: CGFloat = 0

  /// Renaming an agent (agents.title): where the field starts, and what Return sends.
  func titleEdit(runId: String, agentId: String) -> TitleEdit? { store.titleEdit(runId: runId, agentId: agentId) }
  func rename(runId: String, agentId: String, _ outcome: TitleEdit.Outcome) { Task { _ = await store.rename(runId: runId, agentId: agentId, outcome) } }
  var capabilities: Set<String> { _ = revision; return store.capabilities }
  func refreshDaemonInfo() async { await store.refreshDaemonInfo() }

  // The Active card (direction B: CapcomdStore/ActiveCard.swift, ActiveCardView.swift).
  func card(_ p: Project) -> ActiveCard { _ = revision; return store.activeCard(p) }
  func outcome(_ p: Project) -> CardOutcome? { _ = revision; return store.outcome(p) }
  /// Unfold reasons the user put away ("failed:agt-…" via Hide): the card stays folded until another reason unfolds it.
  var hiddenReasons: Set<String> = []
  /// Cards whose agent tree is showing (by project id).
  var treeShown: Set<String> = []
  /// View diff without a compare link: the run in the window.
  func viewDiff(runId: String) { open(run: runId) }
  /// The outcome's files and lines (GET …/files), read once per finished run.
  @ObservationIgnored private var outcomeFilesAsked: Set<String> = []
  func loadOutcomeFiles(_ runId: String) {
    guard outcomeFilesAsked.insert(runId).inserted else { return }
    Task { await store.refreshFiles(runId) }
  }

  /// Every panel row leads to the window: the run's project, at the agent's column (the planner's without one).
  func open(run id: String, agent: String? = nil) { MenuBarPanel.close(); openInWindow(id, agent) }
  /// Open capcomd (⌘O): the window, on what's in focus.
  func openWindow() { MenuBarPanel.close(); MainWindow.show() }
  func decide(_ id: String, _ d: ApprovalDecision) { Task { _ = await store.decide(id, d) } }
}

/// Approval / run-finished notifications from the lifecycle feed. UNUserNotificationCenter needs a bundle, so a bare
/// `swift run` binary (no bundle identifier) skips them instead of crashing.
enum Notifier {
  static var available: Bool { Bundle.main.bundleIdentifier != nil }
  static func requestAuthorization() {
    guard available else { return }
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
  }
  @MainActor static func post(_ n: Notice, bot: (traits: BotTraits, agentId: String)? = nil) {
    guard available else { return }
    let c = UNMutableNotificationContent()
    let id: String
    switch n {
    case .approvalRequested(let aid, let rid, let q, let asker):
      // "lead · login redirect asks": the agent as its tab names it (titles are plain text, like the question).
      id = "approval-\(aid)"; c.title = asker.map { "\($0) asks" } ?? "Approval needed"; c.body = q.plain   // plain text; notifications don't render markdown
      // Approve / Deny act on it; a click opens the window at the asking agent.
      c.categoryIdentifier = ApprovalNotifications.category
      c.userInfo = ["approvalId": aid].merging(rid.map { ["runId": $0] } ?? [:]) { a, _ in a }.merging(bot.map { ["agentId": $0.agentId] } ?? [:]) { a, _ in a }
      if let bot, let a = ApprovalNotifications.botAttachment(bot.traits, id: bot.agentId) { c.attachments = [a] }
    case .runFinished(let rid, let type, let title):
      id = "run-\(rid)-\(type)"; c.title = title; c.userInfo = ["runId": rid]
      c.body = type == "run.completed" ? "Run completed" : type == "run.cancelled" ? "Run stopped" : "Run failed"
    case .usageLimit(let rid, let aid, let title, let asker, let resumesAtMs):
      // "Usage limit: add abs to the calculator" / "lead · login redirect paused. It picks up again at 3:40 PM."; a click
      // opens the window at that agent.
      id = "limit-\(rid)"; c.title = "Usage limit: \(title)"; c.userInfo = ["runId": rid, "agentId": aid]
      let when = resumesAtMs.map { " It picks up again at \(Date(timeIntervalSince1970: Double($0) / 1000).formatted(date: .omitted, time: .shortened))." } ?? ""
      c.body = "\(asker ?? "An agent") paused: its AI's usage limit was reached.\(when)"
    case .goalReady(let g):
      // "Ready: capcomd/add-x → dev: 2 of 3 tasks landed"; a click opens the run.
      id = "goal-\(g.runId)"; c.title = g.title; c.body = g.line; c.userInfo = ["runId": g.runId]
    }
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: c, trigger: nil))
  }
}
#endif
