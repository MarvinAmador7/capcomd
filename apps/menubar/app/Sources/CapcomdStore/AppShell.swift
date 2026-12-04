import Foundation

// The app's two views of one store: the window and the menu bar panel. What's in focus lives in the store, so both
// show the same run and agent; a panel row opens the window there (DeepLink); the Dock icon shows while a window is
// open, or always with Keep in Dock (Presence).

/// The run and agent in focus: the window's open project and column. The panel marks them.
public struct Selection: Equatable, Sendable {
  public var runId: String
  public var agentId: String?
  public init(runId: String, agentId: String?) { self.runId = runId; self.agentId = agentId }
}

extension CapcomdStore {
  /// Focus a run (and an agent in it), or nothing. A change reports `.selection` only, so the window refreshes nothing
  /// else.
  public func select(runId: String?, agentId: String?) {
    let s = runId.map { Selection(runId: $0, agentId: agentId) }
    guard s != selection else { return }
    selection = s
    mark(.selection); changed()
  }
}

/// Where a panel row (or a notification) lands in the window.
public enum DeepLink {
  /// The project to open for a run: the deck showing that run, else its project's deck (a finished run whose project
  /// moved on to a newer one).
  public static func deck(forRun runId: String, project: String?, in decks: [DeckInfo]) -> DeckInfo? {
    decks.first { $0.runId == runId } ?? project.flatMap { p in decks.first { $0.id == p } }
  }

  /// The column for an agent: its own, else its nearest ancestor's (a column may stand for its folded helpers), else
  /// the first (the planner). Nil: no columns yet.
  public static func column(for agentId: String?, columns: [String], parent: (String) -> String?) -> String? {
    var a = agentId, seen = Set<String>()
    while let id = a, seen.insert(id).inserted {
      if columns.contains(id) { return id }
      a = parent(id)
    }
    return columns.first
  }
}

/// The Dock icon and the menu bar item. The menu bar item is the app's home: closing the last window keeps the app
/// running there, and the Dock icon (with ⌘-Tab) shows only while a window is open, unless Keep in Dock. One of the two
/// always stays, so the app can't become unreachable.
public enum Presence {
  public static func showsInDock(windowOpen: Bool, keepInDock: Bool, showInMenuBar: Bool) -> Bool {
    windowOpen || keepInDock || !showInMenuBar
  }
  /// Settings disables the toggle that would turn the last one off.
  public static func canTurnOffKeepInDock(showInMenuBar: Bool) -> Bool { showInMenuBar }
  public static func canTurnOffMenuBar(keepInDock: Bool) -> Bool { keepInDock }
  /// Stored values with both off (`defaults write`, say) read as the menu bar item on.
  public static func showsInMenuBar(keepInDock: Bool, showInMenuBar: Bool) -> Bool { showInMenuBar || !keepInDock }

  /// Settings › General › Show app icon: one choice in place of the two switches, so both can't be off. It is stored
  /// as the two switches were (Keep in Dock, Show in menu bar), so nothing has to be chosen again.
  public enum ShowAppIcon: String, CaseIterable, Sendable {
    /// The Dock icon always (Keep in Dock) and the menu bar item.
    case dockAndMenuBar
    /// The Dock icon always, no menu bar item.
    case dockOnly
    /// The menu bar item; the Dock icon only while a window is open (the default).
    case menuBarOnly

    public var title: String {
      switch self { case .dockAndMenuBar: "Dock and menu bar"; case .dockOnly: "Dock only"; case .menuBarOnly: "Menu bar only" }
    }
    /// What the two stored switches say.
    public init(keepInDock: Bool, showInMenuBar: Bool) {
      let menuBar = Presence.showsInMenuBar(keepInDock: keepInDock, showInMenuBar: showInMenuBar)
      self = keepInDock ? (menuBar ? .dockAndMenuBar : .dockOnly) : .menuBarOnly
    }
    public var keepInDock: Bool { self != .menuBarOnly }
    public var showInMenuBar: Bool { self != .dockOnly }
  }

  /// What the app does before it shows an Open panel (the window's Choose Project Folder…): a panel begun while the app
  /// isn't active is ordered behind the frontmost app's windows (a click in the window while another app is in front
  /// gets there), and one in an accessory app is cancelled by the first click in it. So the app becomes regular when
  /// it isn't, asks to be active when it isn't, and the panel is ordered to the front either way.
  /// `backdrop` (BackdropMode, a test launch): the app stays regular but is never activated and the panel never ordered
  /// to the front.
  public static func beforeOpenPanel(regular: Bool, active: Bool, backdrop: Bool = BackdropMode.isOn) -> OpenPanelSteps {
    if backdrop { return OpenPanelSteps(becomeRegular: !regular, activate: false, orderFront: false) }
    return OpenPanelSteps(becomeRegular: !regular, activate: !regular || !active, orderFront: true)
  }
}

/// Settings › Interface › Reel: how the reel lays out its columns and crew tabs, and whether Follow starts on. Stored in
/// the app's defaults under `desk.*` (the desk reads them; Settings writes them).
public enum InterfacePrefs {
  public static let columnsKey = "desk.columnsAcross", crewTabsKey = "desk.crewTabs", followKey = "desk.followAtLaunch"

  /// Columns across: fit the window (the reel's own rule) or a fixed count.
  public enum Columns: Hashable, Sendable, CaseIterable {
    case fit, one, two, three
    public var count: Int? { switch self { case .fit: nil; case .one: 1; case .two: 2; case .three: 3 } }
    public var title: String { switch self { case .fit: "Fit the window"; case .one: "1"; case .two: "2"; case .three: "3" } }
    /// The stored integer (0: fit).
    public var stored: Int { count ?? 0 }
    public init(stored: Int) { self = stored == 1 ? .one : stored == 2 ? .two : stored == 3 ? .three : .fit }
  }
  /// How many columns the reel shows across `width`: the fixed count, else 3 from 1280 pt, 2 from 900, else 1.
  public static func across(_ width: Double, _ c: Columns) -> Int { c.count ?? (width >= 1280 ? 3 : width >= 900 ? 2 : 1) }

  /// Crew tabs: the bot and the agent's title, or the bot alone.
  public enum CrewTabs: String, CaseIterable, Sendable {
    case botAndTitle, botOnly
    public var title: String { switch self { case .botAndTitle: "Bot and title"; case .botOnly: "Bot only" } }
    public init(stored: String?) { self = stored.flatMap(CrewTabs.init(rawValue:)) ?? .botAndTitle }
  }

  /// Follow asks and failures at launch: on unless turned off (a missing value is on).
  public static func followAtLaunch(_ stored: Any?) -> Bool { (stored as? Bool) ?? true }
}

/// `Presence.beforeOpenPanel`'s answer.
public struct OpenPanelSteps: Equatable, Sendable {
  public var becomeRegular: Bool, activate: Bool, orderFront: Bool
  public init(becomeRegular: Bool, activate: Bool, orderFront: Bool) { self.becomeRegular = becomeRegular; self.activate = activate; self.orderFront = orderFront }
}
