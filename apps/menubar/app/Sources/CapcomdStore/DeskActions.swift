import Foundation

// The desktop window's actions (design/desktop/SPEC.md §2, boards Home and ReelMenu): Home's composer, the
// open project's menu, as data (the ⌘K palette's entries are Search.swift). Each offers only what this daemon and app can do; the views draw it.

extension Capability {
  /// `POST /v1/runs/{runId}/pause`, `/resume` and `/cancel`.
  public static let runControls = "run.controls"
}

// MARK: the new project column

/// Home's composer (Home.dc.html; before, the new project column): the goal, the planner-to-be's face (named in
/// the debug state), and where Start stands. The goal branch row is
/// the store's `GoalBranchSetup`; the folder's inline setup is `ProjectSetupFlow`.
public struct NewProjectForm: Sendable, Hashable {
  public enum Phase: Sendable, Hashable {
    case editing, starting
    /// The daemon took it: the column waits for the run's planner, then becomes its column.
    case started(runId: String)
  }
  public private(set) var goal = ""
  /// The planner-to-be smiles once something is typed: one change, and it never goes back to sleep.
  public private(set) var smiling = false
  public private(set) var phase: Phase = .editing
  /// The daemon's sentence about the last Start, and the field it names ("base", "goalBranch"; nil: the goal itself).
  public private(set) var refusal: String?
  public private(set) var refusedField: String?
  /// With `refusal`: capcomd has the request and didn't answer, so the run may still start. The sentence is then not a
  /// failure: it says so, and the run opens here if it shows up.
  public private(set) var unconfirmed = false
  /// The goal a start that may still happen was sent with, and when: the column adopts the run the list gets for it.
  public struct Awaiting: Sendable, Hashable { public var goal: String; public var since: Date }
  public private(set) var awaiting: Awaiting?
  /// When Start was pressed (the "still starting" lines count from it).
  public private(set) var startedAt: Date?
  /// The goal branch row's choices for the checkout the run starts in.
  public var goalSetup = GoalBranchSetup()

  public init() {}

  public mutating func type(_ g: String) {
    goal = g
    if !isEmpty { smiling = true }
    goalSetup.setGoal(g)
  }
  /// An edit to a branch field puts away the last Start's refusal when it was about that field.
  public mutating func editedBranchField() { if refusedField != nil { refusal = nil; refusedField = nil } }

  public var isEmpty: Bool { goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  /// Esc closes the column only while nothing is typed (and nothing is starting).
  public var escCloses: Bool { isEmpty && phase == .editing }

  /// Start can go: a goal, nothing starting already, no folder's next steps in the tool row's place, and, when the
  /// branch row shows, a base picked (never a guessed main) and no known problem with either name.
  public func canStart(branches: Bool, setupShowing: Bool) -> Bool {
    phase == .editing && !isEmpty && !setupShowing && (!branches || goalSetup.canStart)
  }

  public mutating func starting(at now: Date = Date()) { phase = .starting; refusal = nil; refusedField = nil; unconfirmed = false; awaiting = nil; startedAt = now }
  /// The run a start that didn't answer made showed up in the list: this column becomes its project.
  public mutating func adopt(runId: String) { phase = .started(runId: runId); refusal = nil; refusedField = nil; unconfirmed = false; awaiting = nil }
  /// How Start ended: started (the column waits for its planner) or refused, with the daemon's sentence under the field
  /// it names.
  public mutating func finished(_ s: StartState, field: String?) {
    switch s {
    case .started(let id): phase = .started(runId: id)
    case .failed(let m), .needsRepo(let m): phase = .editing; refusal = m; refusedField = field
    case .unconfirmed(let m): phase = .editing; refusal = m; refusedField = nil; unconfirmed = true; awaiting = Awaiting(goal: goal, since: startedAt ?? Date())
    case .idle, .starting: phase = .editing
    }
  }

  /// Under the goal: a refusal that isn't about a branch field shown in the row.
  public func goalLine(branches: Bool) -> String? {
    guard let r = refusal else { return nil }
    if branches, ["base", "goalBranch"].contains(refusedField ?? "") { return nil }
    return r
  }
  public var baseLine: GoalSetupLine? { goalSetup.baseLine(refusedField: refusedField, refusal: refusal) }
  public var branchLine: GoalSetupLine? { goalSetup.branchLine(refusedField: refusedField, refusal: refusal) }
}

// MARK: the project menu

/// The open project's menu (ReelMenu): what the project is (its goal, repos and place), then only the actions the
/// daemon and the app have. Trace and Browse the workspace aren't offered: the desktop has no view for either yet.
public struct ProjectMenu: Sendable, Hashable {
  public enum Item: Sendable, Hashable {
    /// Focus the planner's message box (its column comes on screen).
    case messagePlanner
    /// The run's changes, counted when the daemon said, opened as the goal branch against its base on GitHub.
    case changes(added: Int?, removed: Int?, files: Int?, url: URL)
    case pause, resume
    /// Asks first: it cancels every agent.
    case stop
    /// Fold the running project back into its deck; a finished one is removed from the title bar until it has news.
    case fold, remove
    case copyRunId(short: String)

    public var title: String {
      switch self {
      case .messagePlanner: "Message the planner…"
      case .changes: "Changes"
      case .pause: "Pause project"
      case .resume: "Resume project"
      case .stop: "Stop project…"
      case .fold: "Fold into the title bar"
      case .remove: "Remove from the title bar"
      case .copyRunId: "Copy run ID"
      }
    }
    public var shortcut: String? {
      switch self {
      case .messagePlanner: "⌘L"
      case .pause, .resume: "⌥⌘P"
      case .fold, .remove: "⌘W"
      case .changes, .stop, .copyRunId: nil
      }
    }
    /// A stable name (palette ids, the debug control file).
    public var name: String {
      switch self {
      case .messagePlanner: "message"; case .changes: "changes"; case .pause: "pause"; case .resume: "resume"; case .stop: "stop"
      case .fold: "fold"; case .remove: "remove"; case .copyRunId: "copy"
      }
    }
  }

  public var projectId: String
  public var runId: String
  /// The whole goal, as typed.
  public var goal: String
  /// The folders its agents work in.
  public var repos: [String]
  /// Where it runs ("docker", "boxd", …; nil when the daemon doesn't say), how many agents, when it started.
  public var sandbox: String?
  public var agents: Int
  public var startedAtMs: Int?
  /// The planner (the root agent), whose box Message the planner focuses.
  public var plannerId: String?
  /// Groups, separated in the menu: work with it, control it, its place in the title bar.
  public var sections: [[Item]]
  /// A Pause, Resume or Stop on its way, or why the last didn't go through.
  public var control: ControlState
  public var items: [Item] { sections.flatMap { $0 } }

  /// "run-7f3a2c1d…" → "run-7f3a2c": what the menu shows of the id (the whole id is copied).
  public static func shortId(_ id: String) -> String { id.count > 12 ? String(id.prefix(10)) : id }
}

extension CapcomdStore {
  /// The menu for the project's run. Pause / Resume and Stop need `run.controls` and a run that hasn't ended; Changes
  /// needs the run's goal branch on GitHub (its counts once the goal view is read); Message the planner needs a planner
  /// that still reads messages.
  public func projectMenu(projectId: String, runId: String) -> ProjectMenu? {
    guard let run = runs[runId] else { return nil }
    let cols = reelColumns(runId: runId)
    let planner = cols.first
    let ended = Run.terminalStates.contains(run.state) || !run.isActive
    var work: [ProjectMenu.Item] = []
    if !ended, let p = planner, !p.status.isTerminal { work.append(.messagePlanner) }
    if let card = goalCard(runId: runId), let url = card.diffURL {
      let c = goalViews[runId]?.value?.compare
      work.append(.changes(added: c?.added, removed: c?.removed, files: c.flatMap { $0.filesTotal ?? ($0.files.isEmpty ? nil : $0.files.count) }, url: url))
    }
    var control: [ProjectMenu.Item] = []
    if !ended, capabilities.contains(Capability.runControls) {
      control.append(pauseAction(runId: runId) == .resume ? .resume : .pause)
      control.append(.stop)
    }
    let place: [ProjectMenu.Item] = [ended ? .remove : .fold, .copyRunId(short: ProjectMenu.shortId(runId))]
    let repos = projects.first { $0.id == projectId }?.scopes ?? []
    return ProjectMenu(projectId: projectId, runId: runId, goal: run.goal?.plain ?? run.title, repos: repos, sandbox: run.sandbox,
                       agents: run.agents.count, startedAtMs: run.startedAtMs, plannerId: planner?.agentId,
                       sections: [work, control, place].filter { !$0.isEmpty }, control: controlState[runId] ?? .idle)
  }
}
