#if canImport(SwiftUI) && os(macOS) && (DEBUG || DESK_PROBE)
import AppKit
import CapcomdStore

/// Development only: with CAPCOMD_DESK_SNAPSHOT=<dir>, the window draws itself into <dir>/window.png and lists its
/// scroll views' geometry in <dir>/scrolls.txt every 2 s. Its own window needs no screen-recording permission.
/// With CAPCOMD_DESK_AUTOSCROLL=<seconds>, it clicks through the reel as a crew tab does (animated), to the last column
/// and back (or first ↔ last with CAPCOMD_DESK_AUTOSCROLL_ENDS=1), every <seconds>, for Instruments. Release builds get it with -Xswiftc -DDESK_PROBE.
@MainActor package enum DeskDebug {
  package static func start(_ model: DeskModel) {
    // CAPCOMD_DESK_THREAD_LOG=<file>: one line each time a column's thread entries change (the first, empty, when its
    // thread opens): milliseconds of uptime, the agent, how many entries, and the last one's id. For time-to-latest.
    if let path = ProcessInfo.processInfo.environment["CAPCOMD_DESK_THREAD_LOG"], !path.isEmpty {
      let url = URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
      ThreadSlice.trace = { id, entries in
        let line = "\(Int(ProcessInfo.processInfo.systemUptime * 1000)) \(id) \(entries.count) \(entries.last?.id ?? "-")\n"
        if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(Data(line.utf8)); try? h.close() }
        else { try? Data(line.utf8).write(to: url) }
      }
    }
    if let s = ProcessInfo.processInfo.environment["CAPCOMD_DESK_AUTOSCROLL"].flatMap(Double.init) {
      var step = 1
      Timer.scheduledTimer(withTimeInterval: s, repeats: true) { _ in
        MainActor.assumeIsolated {
          let cols = model.columns
          guard cols.count > model.across else { return }
          let at = model.reelPosition.flatMap { cols.firstIndex(of: $0) } ?? 0
          if at + model.across >= cols.count { step = -1 } else if at == 0 { step = 1 }
          // CAPCOMD_DESK_AUTOSCROLL_ENDS=1: first ↔ last column, the longest jump there is.
          let ends = ProcessInfo.processInfo.environment["CAPCOMD_DESK_AUTOSCROLL_ENDS"] == "1"
          let target = ends ? (at == 0 ? cols.count - 1 : 0) : step > 0 ? min(cols.count - 1, at + model.across) : max(0, at - 1)
          model.scroll(to: cols[target])
        }
      }
    }
    // The e2e harness hands the folder over as a launch argument (`-capcomd.deskControl <dir>`: it launches with no environment).
    if let dir = ProcessInfo.processInfo.environment["CAPCOMD_DESK_CONTROL"] ?? UserDefaults.standard.string(forKey: "capcomd.deskControl"), !dir.isEmpty {
      let d = URL(fileURLWithPath: dir)
      Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in MainActor.assumeIsolated { control(model, d) } }
    }
    guard let dir = ProcessInfo.processInfo.environment["CAPCOMD_DESK_SNAPSHOT"], !dir.isEmpty else { return }
    Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
      MainActor.assumeIsolated { snapshot(into: URL(fileURLWithPath: dir)) }
    }
  }

  /// CAPCOMD_DESK_CONTROL=<dir>: drives the window without touching the screen, for checks against a live daemon. Each
  /// half second it runs the lines of <dir>/cmd (then deletes it) and writes the model's state to <dir>/state.txt.
  /// Lines: `project N`, `agent N`, `focus ±1`, `scroll <agentId>`, `follow on|off`, `steer <agentId> <text>`,
  /// `decide <approvalId> approve|deny`, `goal open|confirm|cancel|keep` (the goal card's buttons), `openrun <runId>` (a click on its notification), `swipe <dx>` (a two-finger swipe of dx points handed to the reel's scroll
  /// view; negative scrolls toward later columns), `snap <name>` (the window, now, into <dir>/<name>.png), `key <char|return|escape|delete|left|right> [cmd] [ctrl] [shift]` (a key event handed to
  /// this app's own window and menu, never posted to the system), `rename <N|agentId> tab|header` (a double-click on
  /// that agent's tab or header: its rename field opens), `type <text>` (the text typed into the focused field, as key
  /// events handed to this window; select it all first with `key a cmd`).
  /// Home: `home` (its title bar button, ⌘0), `card <N>` (a click on the Nth Running card), `model` (the model button:
  /// its menu opens or closes), `model <id>` (that model picked in the menu; `model <provider> -` the driver's own),
  /// `effort <level|auto>` (the menu's Effort control).
  /// Home's composer: `new` (as + or ⇧⌘N), `new close`, `draft <text>` (the goal field's text),
  /// `folder <path>|default` (a folder picked, as Choose Project Folder… would, or Use the Default Project),
  /// `base <branch>`, `branch <name>` (the goal branch field), `setup <setUp|setUpAndStart|initializeGit|publish|
  /// tryAgain|cancel>` (a button of the folder's setup), `escape` (Esc in the goal field), `start` (Return). The project
  /// menu (ReelMenu): `menu` (a click on the name), `menu <message|changes|pause|resume|stop|fold|remove|copy>` (that
  /// item), `menu confirm|cancel` (the Stop question). The palette: `palette [query]` (⌘K, with that query typed),
  /// `palette up|down|run|split|close` (split: ⌘↩). `menus` writes the main menu's items and their shortcuts to <dir>/menus.txt.
  /// The app outside the window: `choose` (Choose Project Folder…: the Open panel), `openpanel cancel`, `close` (the
  /// window's close button); state.txt lists the app's activation and its windows front to back. Controls by place:
  /// `hit <label|@X,Y>` (which view a click there lands on, into <dir>/hit.txt), `click <label|@X,Y>` (a mouse-down and
  /// -up handed to this window), `press <label>` (an accessibility press), `ax` (the accessibility tree, into ax.txt;
  /// empty until an assistive app has asked). @X,Y is in points from the window's top left. A menu a click or press
  /// opens is written to <dir>/menu.txt, and <dir>/menucmd (`pick <title prefix>` or `cancel`) acts in it.
  static func control(_ model: DeskModel, _ dir: URL) {
    let cmd = dir.appendingPathComponent("cmd")
    if let text = try? String(contentsOf: cmd, encoding: .utf8) {
      try? FileManager.default.removeItem(at: cmd)
      for line in text.split(separator: "\n") {
        let w = line.split(separator: " ", maxSplits: 2).map(String.init)
        switch w.first {
        case "project": if let n = w.dropFirst().first.flatMap(Int.init) { model.goToProject(n - 1) }
        case "agent": if let n = w.dropFirst().first.flatMap(Int.init) { model.goToAgent(n - 1) }
        case "focus": if let n = w.dropFirst().first.flatMap(Int.init) { model.moveFocus(n) }
        case "scroll": if w.count > 1 { model.scroll(to: w[1]) }
        case "follow": model.follow = w.dropFirst().first == "on"
        case "steer": if w.count > 2 { model.steer(agentId: w[1], body: w[2]) }
        case "decide": if w.count > 2 { model.decide(w[1], w[2] == "deny" ? .deny : .approve) }
        case "key": key(w.dropFirst().joined(separator: " "))
        case "snap": if w.count > 1 { snapshot(into: dir, name: w[1]) }
        case "swipe": if let dx = w.dropFirst().first.flatMap(Double.init) { swipe(dx) }
        case "vscroll": if w.count > 2, let n = Int(w[1]), let dy = Double(w[2]) { vscroll(column: n - 1, dy) }
        case "goal": goal(model, w.dropFirst().first ?? "")
        case "openrun": if w.count > 1 { model.openRun(w[1]) }   // as a click on its notification
        case "needs":   // the Needs you hand; `needs close` (Esc), `needs next` (⌘J)
          switch w.dropFirst().first { case "close"?: model.closeNeedsReel(); case "next"?: model.nextAsk(); default: model.openNeedsReel() }
        case "rename":
          guard w.count > 1 else { break }
          let id = Int(w[1]).flatMap { n in model.columns.indices.contains(n - 1) ? model.columns[n - 1] : nil } ?? w[1]
          model.beginRename(id, at: w.dropFirst(2).first == "header" ? .header : .tab)
        case "type": type(String(line.dropFirst(5)))
        case "new": if w.dropFirst().first == "close" { model.closeNewProject() } else { model.openNewProject() }
        case "home": model.toggleHome()
        case "card": if let n = w.dropFirst().first.flatMap(Int.init), model.home.runs.indices.contains(n - 1) { model.openCard(model.home.runs[n - 1].id) }
        case "model":
          if w.count == 1 { model.toggleModelMenu() }
          else {
            let opts = model.store.modelMenu.sections.flatMap(\.options)
            let o = w.count > 2 && w[2] == "-" ? opts.first { $0.provider == w[1] && $0.model == nil } ?? opts.first { $0.provider == w[1] } : opts.first { $0.model == w[1] }
            if let o { model.pickModel(o) }
          }
        case "effort": if w.count > 1 { model.pickEffort(w[1] == "auto" ? nil : w[1]) }
        case "draft": model.typeGoal(String(line.dropFirst(6)))
        case "folder":
          let path = String(line.dropFirst(7))
          if path == "default" { model.useDefaultProject() } else if !path.isEmpty { Task { await model.pickFolder(path) } }
        case "base": if w.count > 1 { model.pickBase(w[1]) }
        case "branch": model.typeBranch(String(line.dropFirst(7)))
        case "setup":
          if w.dropFirst().first == "cancel" { model.cancelSetup() } else if let a = setupAction(w.dropFirst().first ?? "") { model.setupAction(a) }
        case "escape": model.newProjectEscape()   // Esc in the goal field
        case "start": Task { await model.startNewProject() }
        case "menu":
          switch w.dropFirst().first {
          case nil: model.toggleMenu()
          case "confirm"?: model.confirmStop()
          case "cancel"?: model.cancelStop()
          case let name?: if let i = model.menuItem(name) { model.perform(i) }
          }
        case "palette":
          switch w.dropFirst().first {
          case "up"?: model.movePaletteSelection(-1)
          case "down"?: model.movePaletteSelection(1)
          case "run"?: model.runPaletteSelection()
          case "split"?: model.runPaletteSelection(split: true)   // ⌘↩
          case "close"?: model.closePalette()
          default: model.togglePalette(query: String(line.dropFirst(8)))
          }
        case "menus": menus(into: dir)
        case "choose": model.chooseProjectFolder()   // + › Choose Project Folder…, the folder chip, Choose Another…
        case "openpanel": if w.dropFirst().first == "cancel" { for case let p as NSOpenPanel in NSApp.windows where p.isVisible { p.cancel(nil) } }
        case "ax": ax(into: dir)
        case "press": if w.count > 1 { press(String(line.dropFirst(6)), dir) }
        case "hit": if w.count > 1 { hit(String(line.dropFirst(4)), dir) }
        case "click": if w.count > 1 { click(String(line.dropFirst(6)), dir) }
        case "hitclick": if w.count > 1 { hitClick(String(line.dropFirst(9))) }
        // `target settings|main`: the window the window commands (`press`, `hit`, `click`, `hitclick`, `key`, `type`, `ax`) act on:
        // the Settings window, or (the default) the desk's.
        case "target": targetTitle = w.dropFirst().first.flatMap { $0 == "main" ? nil : $0.capitalized }
        case "close": deskWindow?.performClose(nil)   // the window's close button
        // The sidebar (design/desktop/rex): `sidebar open|fold|toggle`, `row <agentId|N>` (a click on that row: N counts
        // the rows as shown), `cursor up|down|left|right|return` (the list's keys), `needs` (the hand: the Needs you reel), `nextask` (⌘J),
        // `finished` (a click on its heading), `fold <projectId>` / `unfold <projectId>`.
        case "sidebar":
          switch w.dropFirst().first {
          case "open"?: model.setSidebar(open: true)
          case "fold"?: model.setSidebar(open: false)
          default: model.toggleSidebar()
          }
        case "row":
          guard w.count > 1 else { break }
          let rows = model.sidebarLines.list.compactMap { if case .row(let r, _) = $0 { return r }; return nil }
          let pinned = model.sidebarLines.pinned.compactMap { if case .row(let r, _) = $0 { return r }; return nil }
          let all = pinned + rows
          if let n = Int(w[1]), all.indices.contains(n - 1) { model.selectRow(all[n - 1]) } else { model.selectRow(id: w[1]) }
        case "cursor":
          switch w.dropFirst().first {
          case "up"?: model.moveSidebarCursor(-1)
          case "down"?: model.moveSidebarCursor(1)
          case "left"?: model.sidebarUnfold(false)
          case "right"?: model.sidebarUnfold(true)
          default: model.sidebarReturn()
          }
        // Splits and expand (SPEC §2.1): `split right|down` (⌘D, ⇧⌘D), `split close` (⌘W on a split), `split <agentId>`
        // (⌘-click on its row: beside the focused pane), `pane <N>` (a click in the Nth pane), `expand` (⇧⌘↩), `collapse`
        // (Esc).
        case "split":
          switch w.dropFirst().first {
          case "right"?: model.split(down: false)
          case "down"?: model.split(down: true)
          case "close"?: model.foldShortcut()
          case let id?: if let r = model.openRunId { model.openInSplit(runId: r, agentId: id) }
          case nil: break
          }
        case "pane": if let n = w.dropFirst().first.flatMap(Int.init), model.panes.slots.indices.contains(n - 1) { model.focusPane(model.panes.slots[n - 1].id) }
        case "expand": model.toggleExpand()
        case "collapse": model.collapsePane()
        case "needs": model.openNeedsReel()
        case "nextask": model.nextAsk()
        case "finished": model.toggleFinished()
        case "fold": if w.count > 1 { model.setProjectFolded(w[1], true) }
        case "unfold": if w.count > 1 { model.setProjectFolded(w[1], false) }
        default: break
        }
      }
    }
    try? state(model).write(to: dir.appendingPathComponent("state.txt"), atomically: true, encoding: .utf8)
  }

  // MARK: the window's own controls, through accessibility (in this process; nothing is posted to the system)

  /// `ax`: the window's accessibility tree, one element per line (role, label, frame), into <dir>/ax.txt.
  static func ax(into dir: URL) {
    guard let root = deskWindow?.contentView else { return }
    var out: [String] = []
    func walk(_ e: Any, _ depth: Int) {
      guard depth < 40, let el = e as? NSAccessibilityProtocol else { return }
      let o = e as AnyObject
      let role = (o.accessibilityRole?() ?? nil)?.rawValue ?? "?"
      let label = (o.accessibilityLabel?() ?? nil) ?? ""
      let title = (o.accessibilityTitle?() ?? nil) ?? ""
      out.append(String(repeating: " ", count: depth) + "\(role) \"\(label)\" \"\(title)\" \(el.accessibilityFrame())")
      for c in (o.accessibilityChildren?() ?? nil) ?? [] { walk(c, depth + 1) }
    }
    walk(root, 0)
    try? (out.joined(separator: "\n") + "\n").write(to: dir.appendingPathComponent("ax.txt"), atomically: true, encoding: .utf8)
  }

  /// `press <label>`: presses the window's first control whose accessibility label starts with <label>, as VoiceOver
  /// would. A menu it opens is tracked here: its items go to <dir>/menu.txt, and `<dir>/menucmd` (read while the menu is
  /// open) picks one: `pick <title prefix>` or `cancel`.
  static func press(_ label: String, _ dir: URL) {
    guard let target = element(label) else {
      try? "press: nothing labelled \(label)\n".write(to: dir.appendingPathComponent("menu.txt"), atomically: true, encoding: .utf8)
      return
    }
    trackMenus(dir)
    DispatchQueue.main.async { _ = target.accessibilityPerformPress?() }
  }

  /// The window's first accessibility element whose label starts with `label`.
  static func element(_ label: String) -> AnyObject? {
    guard let root = deskWindow?.contentView else { return nil }
    func find(_ e: Any, _ depth: Int) -> AnyObject? {
      guard depth < 40 else { return nil }
      let o = e as AnyObject
      if let l = o.accessibilityLabel?() ?? nil, l.hasPrefix(label) { return o }
      for c in (o.accessibilityChildren?() ?? nil) ?? [] { if let f = find(c, depth + 1) { return f } }
      return nil
    }
    return find(root, 0)
  }

  /// The middle of `label`'s element, in the window's coordinates.
  /// `label` may instead be `@X,Y`: that point, in points from the window's top left (as a `snap` shows it, halved on 2x).
  static func center(_ label: String) -> NSPoint? {
    guard let w = deskWindow else { return nil }
    if label.hasPrefix("@") {
      let xy = label.dropFirst().split(separator: ",").compactMap { Double($0) }
      guard xy.count == 2 else { return nil }
      return NSPoint(x: xy[0], y: w.frame.height - xy[1])
    }
    guard let el = element(label) as? NSAccessibilityProtocol else { return nil }
    let f = w.convertFromScreen(el.accessibilityFrame())
    return NSPoint(x: f.midX, y: f.midY)
  }

  /// `hit <label>`: which view a click in the middle of `label`'s element lands on (as AppKit hit-tests a mouse-down),
  /// into <dir>/hit.txt.
  static func hit(_ label: String, _ dir: URL) {
    var line = "hit \(label): "
    if let w = deskWindow, let p = center(label), let frame = w.contentView?.superview {
      var chain: [String] = []
      var v = frame.hitTest(frame.convert(p, from: nil))
      while let x = v, chain.count < 12 {
        // Each view's frame, in the window's points from its top left: a view that covers a control takes its clicks.
        let top = x.convert(x.bounds, to: nil)
        chain.append("\(String(describing: Swift.type(of: x)).prefix(60)) [\(Int(top.minX)),\(Int(w.frame.height - top.maxY)) \(Int(top.width))x\(Int(top.height))]")
        v = x.superview
      }
      line += "at \(p) → " + chain.joined(separator: " < ")
    } else { line += "not found" }
    try? (line + "\n").write(to: dir.appendingPathComponent("hit.txt"), atomically: true, encoding: .utf8)
  }

  /// `click <label>`: a mouse-down and -up in the middle of `label`'s element, handed to this window (never posted to
  /// the system), as a click there would arrive. A menu it opens is tracked as `press` tracks one.
  static func click(_ label: String, _ dir: URL) {
    guard let w = deskWindow, let p = center(label) else { return }
    trackMenus(dir)
    func event(_ type: NSEvent.EventType) -> NSEvent? {
      NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber,
                         context: nil, eventNumber: 0, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0)
    }
    DispatchQueue.main.async {
      if let d = event(.leftMouseDown) { w.sendEvent(d) }
      if let u = event(.leftMouseUp) { w.sendEvent(u) }
    }
  }

  /// `hitclick <label|@X,Y>`: a click as a window the person is using delivers it: AppKit hit-tests the point and hands the
  /// mouse-down and mouse-up to that view, and the view's own responder chain takes it from there (a view that does not handle
  /// it passes it up). `click` goes through `NSWindow.sendEvent`, which also applies the window's key and first-mouse rules: the
  /// test copy runs behind everything and is never the key window, so it swallows the first click of an AppKit view that a person
  /// would not lose. A click on a control a covering view takes is lost here, as it is for a person.
  static func hitClick(_ label: String) {
    guard let w = deskWindow, let p = center(label), let frame = w.contentView?.superview else { return }
    func event(_ type: NSEvent.EventType) -> NSEvent? {
      NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber,
                         context: nil, eventNumber: 0, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0)
    }
    DispatchQueue.main.async {
      guard let v = frame.hitTest(frame.convert(p, from: nil)), let d = event(.leftMouseDown), let u = event(.leftMouseUp) else { return }
      v.mouseDown(with: d)
      v.mouseUp(with: u)
    }
  }

  private static var menuObserver: NSObjectProtocol?
  private static var menuTimer: Timer?
  private static weak var tracked: NSMenu?
  static func trackMenus(_ dir: URL) {
    guard menuObserver == nil else { return }
    menuObserver = NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil) { n in
      MainActor.assumeIsolated {
        guard let m = n.object as? NSMenu, m.supermenu == nil, m !== NSApp.mainMenu else { return }
        tracked = m
        let items = m.items.map { i in i.isSeparatorItem ? "---" : "\(i.state == .on ? "✓" : " ") \(i.title)\(i.isEnabled ? "" : " (disabled)")" }
        try? (items.joined(separator: "\n") + "\n").write(to: dir.appendingPathComponent("menu.txt"), atomically: true, encoding: .utf8)
      }
    }
    // A menu runs its own event loop: this timer runs in it too (common modes), which the control file's doesn't.
    let t = Timer(timeInterval: 0.25, repeats: true) { _ in
      MainActor.assumeIsolated {
        let f = dir.appendingPathComponent("menucmd")
        guard let m = tracked, let text = try? String(contentsOf: f, encoding: .utf8) else { return }
        try? FileManager.default.removeItem(at: f)
        let cmd = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if cmd.hasPrefix("pick "), let i = m.items.firstIndex(where: { $0.title.hasPrefix(String(cmd.dropFirst(5))) }) {
          m.cancelTrackingWithoutAnimation()
          m.performActionForItem(at: i)
        } else { m.cancelTrackingWithoutAnimation() }
        tracked = nil
      }
    }
    RunLoop.main.add(t, forMode: .common)
    menuTimer = t
  }

  static func setupAction(_ name: String) -> SetupAction? {
    switch name {
    case "setUp": .setUp; case "setUpAndStart": .setUpAndStart; case "initializeGit": .initializeGit; case "publish": .publish
    case "tryAgain": .tryAgain; default: nil
    }
  }

  /// The main menu's items with their key equivalents, one per line: to check the shortcuts don't collide.
  static func menus(into dir: URL) {
    var out: [String] = []
    func walk(_ m: NSMenu, _ path: String) {
      for i in m.items where !i.isSeparatorItem {
        let mods = i.keyEquivalentModifierMask
        let key = i.keyEquivalent.isEmpty ? "" : (mods.contains(.control) ? "⌃" : "") + (mods.contains(.option) ? "⌥" : "")
          + (mods.contains(.shift) ? "⇧" : "") + (mods.contains(.command) ? "⌘" : "") + i.keyEquivalent.uppercased()
        out.append("\(path)\(i.title)\t\(key)\(i.isEnabled ? "" : "\t(disabled)")")
        if let sub = i.submenu { walk(sub, "\(path)\(i.title) › ") }
      }
    }
    if let m = NSApp.mainMenu { walk(m, "") }
    try? (out.joined(separator: "\n") + "\n").write(to: dir.appendingPathComponent("menus.txt"), atomically: true, encoding: .utf8)
  }

  /// `goal open|confirm|cancel|keep`: the open run's goal card buttons, as a click on them would.
  static func goal(_ model: DeskModel, _ what: String) {
    guard let run = model.openRunId, let card = model.store.goalCard(runId: run) else { return }
    switch what {
    case "open": model.openPullRequest(card)
    case "confirm": model.confirmPullRequest(run)
    case "cancel": model.cancelGoalAction(run)
    case "keep": model.keepBranch(run)
    default: break
    }
  }

  /// The desk's window: the app also has the menu bar's status item and panel (and, in development, the panel's
  /// off-screen host), so it's the visible one with the `main` id, else the first visible on-screen one.
  /// `target settings`: the window commands act on the window whose title contains this (the Settings window), not the desk's.
  static var targetTitle: String?
  static var deskWindow: NSWindow? {
    let shown = NSApp.windows.filter { $0.isVisible && $0.contentView != nil && $0.frame.minX > -10_000 }
    if let t = targetTitle, let w = shown.first(where: { $0.title.contains(t) }) { return w }
    return shown.first { $0.identifier?.rawValue.hasPrefix("main") == true }
      ?? shown.first { w in
        let kind = String(describing: Swift.type(of: w))
        return !kind.contains("StatusBar") && !kind.contains("MenuBarExtra")
      }
  }

  static func swipe(_ dx: Double) {
    guard let win = deskWindow else { return }
    func find(_ v: NSView) -> SnapScrollView? { (v as? SnapScrollView) ?? v.subviews.lazy.compactMap(find).first }
    guard let root = win.contentView?.superview ?? win.contentView, let sv = find(root) else { return }
    let steps = 12, t0 = ProcessInfo.processInfo.systemUptime
    for n in 0...(steps + 1) {
      let phase: Int64 = n == 0 ? 1 : n <= steps ? 2 : 4   // CGScrollPhase: began, changed, ended
      let d = n == 0 || n > steps ? 0 : Int32(dx / Double(steps))
      guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: 0, wheel2: d, wheel3: 0) else { return }
      cg.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
      cg.setDoubleValueField(.scrollWheelEventPointDeltaAxis2, value: Double(d))
      cg.setDoubleValueField(.scrollWheelEventFixedPtDeltaAxis2, value: Double(d))
      cg.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
      cg.timestamp = CGEventTimestamp((t0 + Double(n) * 0.012) * 1e9)
      if let e = NSEvent(cgEvent: cg) { sv.scrollWheel(with: e) }
    }
  }

  /// `vscroll N dy`: a two-finger scroll of dy points handed to the thread of the N-th column on screen (from the left;
  /// positive scrolls up, toward older messages), as `swipe` hands one to the reel.
  static func vscroll(column n: Int, _ dy: Double) {
    guard let win = deskWindow,
          let root = win.contentView?.superview ?? win.contentView else { return }
    var found: [NSScrollView] = []
    func walk(_ v: NSView) {
      if let s = v as? NSScrollView, !(s is SnapScrollView), s.frame.height > 200 { found.append(s) }
      v.subviews.forEach(walk)
    }
    walk(root)
    let threads = found.sorted { $0.convert($0.bounds, to: nil).minX < $1.convert($1.bounds, to: nil).minX }
    guard threads.indices.contains(n) else { return }
    let sv = threads[n], steps = 12, t0 = ProcessInfo.processInfo.systemUptime
    for k in 0...(steps + 1) {
      let phase: Int64 = k == 0 ? 1 : k <= steps ? 2 : 4
      let d = k == 0 || k > steps ? 0 : Int32(dy / Double(steps))
      guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: d, wheel2: 0, wheel3: 0) else { return }
      cg.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
      cg.setDoubleValueField(.scrollWheelEventPointDeltaAxis1, value: Double(d))
      cg.setDoubleValueField(.scrollWheelEventFixedPtDeltaAxis1, value: Double(d))
      cg.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
      cg.timestamp = CGEventTimestamp((t0 + Double(k) * 0.012) * 1e9)
      if let e = NSEvent(cgEvent: cg) { sv.scrollWheel(with: e) }
    }
  }

  static func key(_ spec: String) {
    let w = spec.split(separator: " ").map(String.init)
    guard let k = w.first, let win = deskWindow else { return }
    var flags: NSEvent.ModifierFlags = []
    if w.contains("cmd") { flags.insert(.command) }; if w.contains("ctrl") { flags.insert(.control) }; if w.contains("shift") { flags.insert(.shift) }
    let (chars, code): (String, UInt16) = switch k {
    case "return": ("\r", 36); case "escape": ("\u{1b}", 53); case "delete": ("\u{7f}", 51)
    case "left": (String(UnicodeScalar(NSLeftArrowFunctionKey)!), 123); case "right": (String(UnicodeScalar(NSRightArrowFunctionKey)!), 124)
    default: (k, [ "1": 18, "2": 19, "3": 20, "4": 21, "5": 23, "6": 22, "7": 26, "8": 28, "9": 25 ][k] ?? 0)
    }
    if k == "left" || k == "right" { flags.insert([.function, .numericPad]) }
    guard let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
                                   windowNumber: win.windowNumber, context: nil, characters: chars, charactersIgnoringModifiers: chars,
                                   isARepeat: false, keyCode: code) else { return }
    // As AppKit routes a key: the window's key equivalents (SwiftUI's shortcuts), then the main menu, then the responder chain.
    if win.performKeyEquivalent(with: e) { return }
    if NSApp.mainMenu?.performKeyEquivalent(with: e) == true { return }
    win.firstResponder?.keyDown(with: e)
  }

  /// Types `text` into this window's focused field, one key event per character (never posted to the system).
  static func type(_ text: String) {
    guard let win = deskWindow else { return }
    for ch in text {
      let s = String(ch)
      guard let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                     windowNumber: win.windowNumber, context: nil, characters: s, charactersIgnoringModifiers: s,
                                     isARepeat: false, keyCode: 0) else { continue }
      win.firstResponder?.keyDown(with: e)
    }
  }

  static func state(_ model: DeskModel) -> String {
    let s = model.store
    var out = ["link \(model.link) unreachable \(s.daemonUnreachable) unauthorized \(s.unauthorized) follow \(model.follow) across \(model.across)",
               "open \(model.openProjectId ?? "-") run \(model.openRunId ?? "-") position \(model.reelPosition ?? "-") focused \(model.focusedAgent ?? "-")"]
    for (n, d) in model.decks.enumerated() {
      out.append("deck \(n + 1) \(d.id == model.openProjectId ? "*" : " ") \(d.title) run \(d.runId) running \(d.isRunning) asking \(d.askingName ?? "-") agents \(d.agentIds.count)")
    }
    for id in model.columns {
      guard let a = model.agent(id) else { out.append("col \(id) (no slice)"); continue }
      let h = a.header, t = model.peekThread(id)
      out.append("col \(id) \(h.name) title \(h.title.map { "\"\($0)\"" } ?? "-") tab \"\(h.tabLabel)\" user \(h.userTitled) renaming \(a.renaming.map { "\($0)" } ?? "-") failed \(a.renameFailure ?? "-") \(h.suffix ?? "") \(h.status) warm \(a.warm) seen \(a.onScreen) focus \(a.focused) ask \(a.approval?.id ?? "-") "
        + "spawned \(h.spawnedAtMs) store \(s.threadEntries(agentId: id).count) shown \(t.map { "\($0.entries.count)" } ?? "-") "
        + "pending \(t.map { $0.pending.map { "\($0.state)" }.joined(separator: ",") } ?? "-") "
        + "top \(t?.top.map(String.init) ?? "-") earlier \(t?.loadingEarlier == true ? "loading" : "-") unavailable \(t?.unavailable.map { "\($0)" } ?? "-") "
        + "last \(t?.entries.last?.id ?? "-")")
    }
    let lines = model.sidebarLines
    out.append("panes \(model.panes.columns.map { $0.map { "\($0.id):\($0.agent)" }.joined(separator: "/") }.joined(separator: " | ")) focused \(model.panes.focused) expanded \(model.nav.expanded) area \(Int(model.paneArea.width))x\(Int(model.paneArea.height))")
    if let root = deskWindow?.contentView {
      func walk(_ v: NSView, _ f: (NSView) -> Void) { f(v); v.subviews.forEach { walk($0, f) } }
      walk(root) { v in
        guard let p = v as? DeskPaneProbe, p.isPane, !v.isHiddenOrHasHiddenAncestor else { return }
        var scrolls: [String] = []
        walk(v) { s in
          if let sv = s as? NSScrollView, let d = sv.documentView, sv.bounds.height > 100 {
            scrolls.append("doc \(Int(d.frame.height)) clip \(Int(sv.contentView.bounds.minY))+\(Int(sv.contentView.bounds.height)) flipped \(sv.contentView.isFlipped)")
          }
        }
        out.append("paneview \(p.paneId) \(p.shownAgent) frame \(v.frame.integral) \(scrolls.joined(separator: "; "))")
      }
    }
    out.append("layout \(model.layout.rawValue) sidebar \(model.nav.sidebarBehavior.rawValue) tabs \(model.nav.tabsBehavior.rawValue) sidebar open \(model.nav.sidebarOpen) pane \(model.paneAgent ?? "-") selected \(model.selectedAgent ?? "-") cursor \(model.nav.cursor.map { "\($0)" } ?? "-") needs \(model.sidebar.needsCount) overflow \(lines.overflow) height \(Int(model.nav.listHeight))")
    for l in lines.pinned + lines.list {
      switch l {
      case .heading(let sec, let n, _): out.append("side \(sec.rawValue) \(n)")
      case .calm(let t, _): out.append("side   \(t)")
      case .label(let g, _, let folded): out.append("side   \(folded ? "▸ " : "")\(g.title) [\(g.sandbox ?? "-")]")
      case .row(let r, _): out.append("side     \(String(repeating: "  ", count: r.level))\(r.title) \(r.word ?? "") (\(r.id))")
      case .newProject: out.append("side   + New project")
      }
    }
    for a in s.pendingApprovals { out.append("approval \(a.id) run \(a.runId ?? "-") agent \(a.agentId ?? "-") \(a.decision)") }
    let n = model.needs
    out.append("needs count \(n.count) open \(n.isOpen) position \(n.reelPosition ?? "-") back \"\(n.backLabel)\" columns \(n.columns.joined(separator: ","))")
    for a in n.asks { out.append("ask \(a.agentId) run \(a.runId) \(a.approval.map { "approval \($0.id)" } ?? "limit") at \(a.key.askedAtMs)") }
    out.append("folded \(model.folded) hidden \(model.hidden.keys.sorted().joined(separator: ",")) returnApproves \(model.returnApproves) typing \(model.typingIn ?? "-") stopAsked \(model.stopAsked)")
    if let np = model.newProject {
      let f = np.form, g = f.goalSetup
      let mm = s.modelMenu
      out.append("home responder \(deskWindow?.firstResponder.map { String(describing: Swift.type(of: $0)) } ?? "-") textField \(deskWindow?.firstResponder is NSTextView)")
      out.append("home shown focus \(np.focusSerial) modelMenu \(np.modelMenuOpen) chip \"\(mm.chip)\" bars \(mm.bars.map(String.init) ?? "-") enabled \(mm.enabled) label \"\(mm.label)\"")
      for sec in mm.sections {
        out.append("home models \(sec.provider) reason \(sec.reason ?? "-"): " + sec.options.map { "\($0.checked ? "✓" : "")\($0.name)[\($0.model ?? "-")]\($0.enabled ? "" : " off")" }.joined(separator: ", "))
      }
      for (n, r) in model.home.runs.enumerated() {
        out.append("home run \(n + 1) \(r.runId) \"\(r.title)\" · \"\(r.phrase)\" place \(r.sandbox ?? "-") heads \(r.agentIds.count) ask \(r.ask.map { "\($0.approvalId) \"\($0.question)\" \($0.evidence ?? "-")" } ?? "-")")
      }
      out.append("new \(f.phase) bot \(np.name) smiling \(f.smiling) goal \"\(f.goal)\" canStart \(model.newProjectCanStart) escCloses \(f.escCloses) refusal \(f.refusal ?? "-") field \(f.refusedField ?? "-")")
      out.append("new repo \(s.prefs.startRepo ?? "-") branches \(model.newProjectBranches) reading \(g.awaitingFirstAnswer) base \(g.base ?? "-") failure \(g.failure ?? "-") goalBranch \(g.goalBranch.isEmpty ? "-" : g.goalBranch) baseLine \(f.baseLine?.text ?? "-") branchLine \(f.branchLine?.text ?? "-")")
      out.append("new place \(s.startSandbox?.name ?? "-") driver \(s.startDriver?.provider ?? "-") effort \(s.startEffort ?? "-") setup \(model.newProjectSetup().map { "\($0.phase) \($0.header)" } ?? (model.setupFlow.isOpen ? "loading" : "-"))")
    }
    if model.menuOpen || model.openRunId != nil, let m = model.projectMenu {
      out.append("menu open \(model.menuOpen) items \(m.items.map(\.name).joined(separator: ",")) control \(m.control)")
    }
    // The app's activation and its windows, front to back: for the Open panel (`choose`).
    out.append("app active \(NSApp.isActive) policy \(NSApp.activationPolicy().rawValue) key \(NSApp.keyWindow.map { String(describing: Swift.type(of: $0)) } ?? "-")")
    for w in NSApp.windows.filter(\.isVisible).sorted(by: { $0.orderedIndex < $1.orderedIndex }) {
      out.append("window \(Swift.type(of: w)) level \(w.level.rawValue) key \(w.isKeyWindow) main \(w.isMainWindow) onScreen \(w.occlusionState.contains(.visible)) \(w is NSOpenPanel ? "OPENPANEL" : "")")
    }
    if model.paletteOpen {
      let sr = model.search
      out.append("palette \"\(model.paletteQuery)\" selection \(model.paletteSelection) items \(sr.index.count) indexMs \(String(format: "%.2f", sr.lastIndexMs)) queryMs \(String(format: "%.2f", sr.lastQueryMs))")
      for sec in sr.sections { out.append("palette \(sec.group.title): " + sec.hits.map(\.item.title.text).joined(separator: " | ")) }
    }
    if let run = model.openRunId, let g = s.goalCard(runId: run) {
      out.append("goal \(g.title) \(g.phase) stopped \(g.stopped) docks \(g.docks) loading \(g.loading) openPR \(g.openPR) confirm \(g.confirm ?? "-") outcome \(g.outcome.map { "\($0)" } ?? "-")")
    }
    return out.joined(separator: "\n") + "\n"
  }

  static func snapshot(into dir: URL, name: String = "window") {
    guard let w = deskWindow,
          let frame = w.contentView?.superview ?? w.contentView,
          let rep = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) else { return }
    frame.layoutSubtreeIfNeeded()   // an occluded window gets no display passes: catch up before drawing it
    frame.cacheDisplay(in: frame.bounds, to: rep)
    try? rep.representation(using: .png, properties: [:])?.write(to: dir.appendingPathComponent("\(name).png"))
    var lines = ["window \(w.frame.size) contentLayoutRect \(w.contentLayoutRect) visible \(w.occlusionState.contains(.visible)) key \(w.isKeyWindow)"]
    func walk(_ v: NSView) {
      if let s = v as? NSScrollView {
        let f = s.convert(s.bounds, to: nil)
        lines.append("scroll \(f) insets \(s.contentInsets) auto \(s.automaticallyAdjustsContentInsets) "
          + "doc \(s.documentView?.frame.size ?? .zero) clip \(s.contentView.bounds)")
      }
      v.subviews.forEach(walk)
    }
    walk(frame)
    try? lines.joined(separator: "\n").write(to: dir.appendingPathComponent("scrolls.txt"), atomically: true, encoding: .utf8)
  }
}
#endif
