#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdStore
import CapcomdBot
import CapcomdUI

// The opened window (RexMain): the sidebar over the window's left (or right) 248 pt and, beside it, one agent's pane.
// The tab bar goes; the pane's 44 pt header is the top line. The reel stays built underneath at its own size (folding
// shows it as it was, and a toggle never reflows it); the pane is an AppKit column (NativeColumnView, `.pane`) with the
// reel's own thread, message box and decision.

/// What the window shows while the sidebar is open. Nothing is built until the first open; from then on it stays built
/// and a toggle only shows or hides it. It lives in AppKit views of its own (`OpenedLayerView`): SwiftUI takes a view at
/// opacity 0 out of the window's view tree, so hiding it with SwiftUI re-added every AppKit-backed view on each open (the
/// pane, the scroll views, the text fields), and each addition recomputed the window's key-view loop over the reel too.
/// `isHidden` and a Core Animation transform keep them in place.
struct OpenedLayer: View {
  @Environment(DeskModel.self) private var model
  @Environment(\.openSettings) private var openSettings
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.threadHost) private var threadHost
  var body: some View {
    if model.nav.everOpened {
      let open = model.nav.sidebarOpen
      // Folded, the panes keep what they show (nothing here is read, so a reel focus change doesn't re-render this).
      let deck = open ? PaneDeckInput(runId: model.openRunId, layout: model.panes, shown: model.panesShown, expanded: model.nav.expanded) : nil
      // The sidebar's side, Show on hover (never under VoiceOver), and the list taking the keyboard (it shows then).
      let place = SidebarPlace(side: model.nav.sidebarSide, hover: model.nav.sidebarBehavior == .hover && !voiceOver, peek: model.nav.listFocus)
      OpenedLayerHost(model: model, open: open, deck: deck, place: place, reduceMotion: reduceMotion,
                      openSettings: { openSettings() }, threadHost: threadHost)
    }
  }
}

/// Where the opened sidebar goes and how it shows.
struct SidebarPlace: Equatable {
  var side: SidebarSide = .left
  /// Show on hover: out of the window until the pointer reaches its edge.
  var hover = false
  /// Bumped when the list is handed the keyboard: a sidebar shown on hover comes in.
  var peek = 0
}

/// The opened layer's frames for its size: the sidebar on its side, the main area beside it (or, with Show on hover,
/// under it: the sidebar comes over the pane), and the panes' insets in the main area. On the right, and with Show on
/// hover, the main area starts under the traffic lights' band, as the tabs' reel does. Expanded, the pane has the
/// window.
struct OpenedFrames: Equatable {
  var sidebar: CGRect
  var main: CGRect
  /// The panes' margins from the main area's left and right (top and bottom: `PaneMetrics.inset`).
  var paneInsets: (left: CGFloat, right: CGFloat)
  /// The sidebar comes over the main area (Show on hover) instead of beside it.
  var floating: Bool

  static func make(size: CGSize, side: SidebarSide, hover: Bool, expanded: Bool) -> OpenedFrames {
    let w = SidebarMetrics.width, m = PaneMetrics.inset
    // The band the traffic lights sit in, less the pane's own top inset: the pane's top is where the reel's columns are.
    let band = Theme.Desk.titleBar - m
    let sidebar = CGRect(x: side == .left ? 0 : max(0, size.width - w), y: 0, width: w, height: size.height)
    let under = CGRect(x: 0, y: band, width: size.width, height: max(0, size.height - band))
    if expanded { return OpenedFrames(sidebar: sidebar, main: CGRect(origin: .zero, size: size), paneInsets: (0, m), floating: hover) }
    if hover { return OpenedFrames(sidebar: sidebar, main: under, paneInsets: (m, m), floating: true) }
    if side == .left {
      return OpenedFrames(sidebar: sidebar, main: CGRect(x: w, y: 0, width: max(0, size.width - w), height: size.height), paneInsets: (0, m), floating: false)
    }
    return OpenedFrames(sidebar: sidebar, main: CGRect(x: 0, y: band, width: max(0, size.width - w), height: under.height), paneInsets: (m, 0), floating: false)
  }

  static func == (a: Self, b: Self) -> Bool {
    a.sidebar == b.sidebar && a.main == b.main && a.paneInsets == b.paneInsets && a.floating == b.floating
  }
}

struct OpenedLayerHost: NSViewRepresentable {
  let model: DeskModel
  let open: Bool
  let deck: PaneDeckInput?
  let place: SidebarPlace
  let reduceMotion: Bool
  let openSettings: () -> Void
  let threadHost: ThreadHostBox?
  func makeNSView(context: Context) -> OpenedLayerView {
    OpenedLayerView(model: model, openSettings: openSettings, threadHost: threadHost, open: open, place: place)
  }
  func sizeThatFits(_ proposal: ProposedViewSize, nsView: OpenedLayerView, context: Context) -> CGSize? {
    proposal.replacingUnspecifiedDimensions(by: DeskWindowContent.minSize)
  }
  /// A click on the sidebar button, a pane's expand button or its ×, animates (its transaction has an animation); the
  /// keyboard doesn't.
  func updateNSView(_ v: OpenedLayerView, context: Context) {
    let animated = context.transaction.animation != nil && !context.transaction.disablesAnimations
    v.set(place: place, reduceMotion: reduceMotion)
    if let deck { v.set(deck: deck, animated: animated, reduceMotion: reduceMotion) }
    v.set(open: open, animated: animated, reduceMotion: reduceMotion)
  }
}

/// The opened window's AppKit side: the sidebar (248 pt, on its side) and the main area beside it, each laid out by
/// frame (`OpenedFrames`). The main area is Home, the Needs you reel or the unreachable notice (`PaneArea`, a hosting
/// view) under the panes (`PaneDeckView`, AppKit: one reel column per pane). Shown and hidden with `isHidden`; opening
/// by a click slides the sidebar in from its edge by transform and fades the main area in (0.25 s, ease-out, no bounce;
/// Reduce Motion: a 0.15 s crossfade), folding the reverse. Expanded, the main area takes the whole window and the
/// sidebar hides. Show on hover: the sidebar is hidden until the pointer reaches the window's edge on its side, then
/// slides over the main area (0.2 s) and goes 0.3 s after the pointer leaves it. Nothing is laid out by an animation:
/// the frames are final from the start, and moving the sidebar to the other side only re-frames the views.
final class OpenedLayerView: NSView {
  /// The sidebar's hosting view's identifier (the bench and the tests find it by it).
  static let sidebarID = DeskLayoutProbe.sidebarID
  private let sidebar: NSHostingView<AnyView>
  private let main = Flipped()
  private let pane: NSHostingView<AnyView>
  private let deck: PaneDeckView
  private let model: DeskModel
  private var open: Bool
  private var expanded = false
  private var place: SidebarPlace
  private var frames: OpenedFrames?
  private var placed: (size: CGSize, expanded: Bool, side: SidebarSide, hover: Bool)?
  /// Bumped per toggle: a fold's completion doesn't hide a layer that was opened again meanwhile.
  private var serial = 0
  /// Show on hover: the sidebar is in (the pointer at its edge or over it, or it was just opened or handed the keyboard).
  private var revealed = false
  private var revealSerial = 0
  private var pointer: PointerWatch?
  private var conceal: DispatchWorkItem?
  private var reduceMotion = false

  init(model: DeskModel, openSettings: @escaping () -> Void, threadHost: ThreadHostBox?, open: Bool, place: SidebarPlace) {
    func root<V: View>(_ v: V) -> AnyView {
      AnyView(v.environment(model).environment(\.threadHost, threadHost ?? ThreadHostBox(host: model))
        .environment(\.deskOpenSettings, DeskSettingsOpener(open: openSettings)).preferredColorScheme(.dark))
    }
    sidebar = NSHostingView(rootView: root(SidebarView()))
    pane = NSHostingView(rootView: root(PaneArea()))
    deck = PaneDeckView(model: model)
    self.model = model
    self.open = open
    self.place = place
    revealed = open
    super.init(frame: .zero)
    wantsLayer = true
    main.wantsLayer = true
    main.layer?.backgroundColor = NSColor(Theme.Desk.ground).cgColor
    for h in [pane, sidebar] {
      h.safeAreaRegions = []
      h.sizingOptions = []
      h.wantsLayer = true
    }
    sidebar.identifier = NSUserInterfaceItemIdentifier(Self.sidebarID)
    main.addSubview(pane)
    main.addSubview(deck)
    addSubview(main)
    addSubview(sidebar)
    isHidden = !open
  }
  required init?(coder: NSCoder) { fatalError() }
  override var isFlipped: Bool { true }

  /// The sidebar shows: always, or (Show on hover) while revealed; never while a pane is expanded.
  private var sidebarShows: Bool { !expanded && (!place.hover || revealed) }

  override func layout() {
    super.layout()
    let key = (bounds.size, expanded, place.side, place.hover)
    guard placed.map({ $0.size != key.0 || $0.expanded != key.1 || $0.side != key.2 || $0.hover != key.3 }) ?? true else { return }
    placed = key
    let f = OpenedFrames.make(size: bounds.size, side: place.side, hover: place.hover, expanded: expanded)
    frames = f
    sidebar.frame = f.sidebar
    if sidebar.isHidden == sidebarShows { sidebar.isHidden = !sidebarShows }
    // The main area's column runs from the window's top, so the traffic lights' band over the pane (Sidebar right, Show
    // on hover) is the window's ground, not the tab bar under the layer; its views start under the band.
    main.frame = CGRect(x: f.main.minX, y: 0, width: f.main.width, height: bounds.height)
    let inner = CGRect(x: 0, y: f.main.minY, width: f.main.width, height: f.main.height)
    pane.frame = inner
    deck.insets = f.paneInsets
    deck.frame = inner
    // Floating over the pane (Show on hover), the sidebar casts a shadow on it.
    if let l = sidebar.layer {
      l.masksToBounds = false
      l.shadowOpacity = f.floating ? 0.45 : 0
      l.shadowRadius = 18
      l.shadowOffset = .zero
      l.shadowColor = NSColor.black.cgColor
      l.shadowPath = f.floating ? CGPath(rect: CGRect(origin: .zero, size: f.sidebar.size), transform: nil) : nil
    }
  }

  /// The sidebar's side and Show on hover. A change re-frames the views at once (nothing is rebuilt); turning Show on
  /// hover on leaves the sidebar in until the pointer leaves it.
  func set(place p: SidebarPlace, reduceMotion r: Bool) {
    reduceMotion = r
    guard p != place else { return }
    let old = place
    place = p
    if p.side != old.side || p.hover != old.hover {
      if p.hover != old.hover { revealed = open }
      watchPointer()
      needsLayout = true
    }
    if p.peek != old.peek, p.hover, open { reveal(animated: false) }
  }

  /// The panes: what they show, and whether the focused one has the window. Expanding (or collapsing) lays the window
  /// out once, at its final frames; a click fades the sidebar back in on the way out.
  func set(deck d: PaneDeckInput, animated: Bool, reduceMotion: Bool) {
    // What has the keyboard, before the re-frame hides the sidebar or the other panes (a hidden view loses it).
    let had = window.flatMap { PaletteFocusReturn.Keeper.owner($0.firstResponder) }
    deck.update(d, animated: animated, reduceMotion: reduceMotion)
    guard d.expanded != expanded else { return }
    expanded = d.expanded
    needsLayout = true
    layoutSubtreeIfNeeded()
    if !expanded, animated, sidebarShows {
      sidebar.layer?.add(Self.anim("opacity", from: 0, to: 1, duration: reduceMotion ? 0.15 : 0.2), forKey: "fade")
    }
    moveKeyboard(had: had)
  }

  /// The keyboard across expand and collapse: it is in the pane either way. Expanding, it stays on the pane's message
  /// box or thread if it was there, else the pane takes it (its thread and message box, as a click in it does), and
  /// hiding the sidebar no longer leaves it with nobody. Collapsing, it stays where it is in the pane (the message box or
  /// the thread), and the pane takes it if it is elsewhere: it doesn't go back to what had it before the expand.
  private func moveKeyboard(had: NSView?) {
    guard let w = window, let pane = deck.focusedPane else { return }
    let owner = { PaletteFocusReturn.Keeper.owner(w.firstResponder) }
    if let had, had.isDescendant(of: pane), had.window === w, !had.isHiddenOrHasHiddenAncestor {
      if owner() !== had { w.makeFirstResponder(had) }
      if owner()?.isDescendant(of: pane) == true { return }
    }
    if let now = owner(), now.window === w, now.isDescendant(of: pane), !now.isHiddenOrHasHiddenAncestor { return }
    _ = pane.takeKeyboard()
  }

  func set(open o: Bool, animated: Bool, reduceMotion: Bool) {
    guard o != open else { return }
    open = o
    serial += 1
    let s = serial
    // Opened with Show on hover, the sidebar comes in (it goes once the pointer leaves it).
    if o, place.hover { revealed = true; cancelConceal() }
    watchPointer()
    if sidebar.isHidden == sidebarShows { sidebar.isHidden = !sidebarShows }
    sidebar.layer?.removeAllAnimations(); main.layer?.removeAllAnimations(); layer?.removeAllAnimations()
    guard animated else { isHidden = !o; return }
    if o { isHidden = false }
    CATransaction.begin()
    CATransaction.setCompletionBlock { [weak self] in
      guard let self, self.serial == s else { return }
      if !self.open { self.isHidden = true }
      self.sidebar.layer?.removeAllAnimations(); self.main.layer?.removeAllAnimations(); self.layer?.removeAllAnimations()
    }
    if reduceMotion {
      layer?.add(Self.anim("opacity", from: o ? 0 : 1, to: o ? 1 : 0, duration: 0.15), forKey: "fade")
    } else {
      let w = Double(SidebarMetrics.width) * (place.side == .left ? -1 : 1)
      sidebar.layer?.add(Self.anim("transform.translation.x", from: o ? w : 0, to: o ? 0 : w, duration: 0.25), forKey: "slide")
      main.layer?.add(Self.anim("opacity", from: o ? 0 : 1, to: o ? 1 : 0, duration: 0.25), forKey: "fade")
    }
    CATransaction.commit()
  }

  // MARK: Show on hover

  /// Watches the pointer while it matters: opened, with Show on hover.
  private func watchPointer() {
    let want = open && place.hover
    if want, pointer == nil {
      let p = PointerWatch { [weak self] e, inside in self?.pointer(e, inside: inside) }
      pointer = p
      p.attach(to: self)
    } else if !want, let p = pointer {
      p.detach(from: self)
      pointer = nil
      cancelConceal()
    }
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    pointer?.attach(to: self)
  }

  /// At the window's edge on the sidebar's side, it comes in; anywhere else (or out of the window) it goes, 0.3 s later.
  private func pointer(_ e: NSEvent, inside: Bool) {
    guard open, place.hover, !expanded, let f = frames else { return }
    let p = convert(e.locationInWindow, from: nil)
    let edge = place.side == .left ? p.x <= TabBarMetrics.hotEdge : p.x >= bounds.width - TabBarMetrics.hotEdge
    if !revealed {
      if inside, edge, p.y >= 0, p.y <= bounds.height { reveal(animated: true) }
    } else if inside, f.sidebar.insetBy(dx: -8, dy: 0).contains(p) || edge {
      cancelConceal()
    } else {
      scheduleConceal()
    }
  }

  private func reveal(animated: Bool) {
    cancelConceal()
    guard !revealed || sidebar.isHidden else { return }
    revealed = true
    revealSerial += 1
    sidebar.isHidden = !sidebarShows
    guard animated, !expanded else { sidebar.layer?.removeAnimation(forKey: "hover"); return }
    sidebar.layer?.add(slideAnimation(in: true), forKey: "hover")
  }

  private func scheduleConceal() {
    guard conceal == nil else { return }
    let w = DispatchWorkItem { [weak self] in self?.concealNow() }
    conceal = w
    DispatchQueue.main.asyncAfter(deadline: .now() + TabBarMetrics.concealDelay, execute: w)
  }
  private func cancelConceal() { conceal?.cancel(); conceal = nil }

  private func concealNow() {
    conceal = nil
    guard revealed, place.hover, open else { return }
    revealed = false
    revealSerial += 1
    let s = revealSerial
    // The keyboard leaves with it: to the pane, not to nobody.
    let hadKeyboard = window.flatMap { PaletteFocusReturn.Keeper.owner($0.firstResponder) }?.isDescendant(of: sidebar) == true
    CATransaction.begin()
    CATransaction.setCompletionBlock { [weak self] in
      guard let self, self.revealSerial == s else { return }
      self.sidebar.layer?.removeAnimation(forKey: "hover")
      self.sidebar.isHidden = !self.sidebarShows
      if hadKeyboard { _ = self.deck.focusedPane?.takeKeyboard() }
    }
    sidebar.layer?.add(slideAnimation(in: false), forKey: "hover")
    CATransaction.commit()
  }

  /// The sidebar sliding in from its edge or out to it (0.2 s, ease-out; Reduce Motion: a fade), held at its end.
  private func slideAnimation(in coming: Bool) -> CABasicAnimation {
    if reduceMotion { return Self.anim("opacity", from: coming ? 0 : 1, to: coming ? 1 : 0, duration: 0.15, hold: !coming) }
    let w = Double(SidebarMetrics.width) * (place.side == .left ? -1 : 1)
    return Self.anim("transform.translation.x", from: coming ? w : 0, to: coming ? 0 : w, duration: 0.2, hold: !coming)
  }

  /// Transform or opacity only, ease-out, held at its end until the completion block tidies up.
  static func anim(_ key: String, from: Any, to: Any, duration: Double, hold: Bool = true) -> CABasicAnimation {
    let a = CABasicAnimation(keyPath: key)
    a.fromValue = from; a.toValue = to; a.duration = duration
    a.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
    if hold { a.fillMode = .both; a.isRemovedOnCompletion = false }
    return a
  }

  final class Flipped: NSView { override var isFlipped: Bool { true } }

  /// The pointer over the opened layer, for Show on hover: a tracking area of its own (moves, enter and exit), so the
  /// views under the pointer keep their clicks and their own hover.
  final class PointerWatch: NSResponder {
    private let handle: (NSEvent, Bool) -> Void
    private var area: NSTrackingArea?
    init(_ handle: @escaping (NSEvent, Bool) -> Void) { self.handle = handle; super.init() }
    required init?(coder: NSCoder) { fatalError() }
    func attach(to v: NSView) {
      if let area { v.removeTrackingArea(area) }
      let a = NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: nil)
      v.addTrackingArea(a)
      area = a
    }
    func detach(from v: NSView) { if let area { v.removeTrackingArea(area) }; area = nil }
    override func mouseMoved(with e: NSEvent) { handle(e, true) }
    override func mouseEntered(with e: NSEvent) { handle(e, true) }
    override func mouseExited(with e: NSEvent) { handle(e, false) }
  }
}

/// What the panes show: the open run, its panes, whether they have the main area (not Home, not the Needs you reel),
/// and whether the focused one has the window.
struct PaneDeckInput: Equatable {
  var runId: String?
  var layout = PaneLayout()
  var shown = false
  var expanded = false
}

/// The panes (RexSplit): one reel column (`NativeColumnView`, pane style) per pane, laid out by frame: 8 pt from the
/// top, right and bottom, 8 pt apart; columns share the width, a column's panes its height. A pane keeps its view while
/// its agent changes (a row, ⌃1–9, the palette reconfigure it, as the reel's slots are), and a view closed is kept for
/// the next split. Expanded, the focused pane's view takes the whole area and the others hide: no view is made or
/// rebuilt, so the thread keeps its rows and its scroll position.
final class PaneDeckView: NSView {
  private let model: DeskModel
  private final class Slot {
    let view: NativeColumnView
    let state: PaneState
    var paneId: Int
    init(view: NativeColumnView, state: PaneState, paneId: Int) { self.view = view; self.state = state; self.paneId = paneId }
  }
  private var slots: [Slot] = []
  /// Views of closed panes, kept for the next split (out of the window, so their trees are empty).
  private var pool: [Slot] = []
  private var input = PaneDeckInput()
  private var placed: (size: CGSize, input: PaneDeckInput)?
  /// The panes' margins from the left and right (the sidebar's side has none: `OpenedFrames`).
  var insets: (left: CGFloat, right: CGFloat) = (0, PaneMetrics.inset) {
    didSet { if insets != oldValue { placed = nil; needsLayout = true } }
  }
  /// The expand or collapse a click asked to animate, run once the frames are final.
  private var pendingMotion: (expanding: Bool, reduceMotion: Bool)?

  /// Watches mouse-downs in the window: a pane takes the focus on a click anywhere in it, text included (a SwiftUI tap
  /// gesture loses to text selection and the thread's own controls). It only watches; the click goes on as it was.
  private var clicks: Any?

  init(model: DeskModel) {
    self.model = model
    super.init(frame: .zero)
    wantsLayer = true
    layer?.backgroundColor = NSColor(Theme.Desk.ground).cgColor
    isHidden = true
    clicks = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] e in
      nonisolated(unsafe) let event = e   // local monitors run on the main thread
      MainActor.assumeIsolated { self?.mouseDownSeen(event) }
      return e
    }
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { if let clicks { NSEvent.removeMonitor(clicks) } }

  private func mouseDownSeen(_ e: NSEvent) {
    guard e.window === window, window != nil, !isHiddenOrHasHiddenAncestor, slots.count > 1 else { return }
    let p = convert(e.locationInWindow, from: nil)
    guard let s = slots.first(where: { !$0.view.isHidden && $0.view.frame.contains(p) }), s.paneId != input.layout.focused else { return }
    model.focusPane(s.paneId)
  }
  override var isFlipped: Bool { true }

  /// The focused pane's view, while it shows.
  var focusedPane: NativeColumnView? {
    guard !isHidden else { return nil }
    return slots.first { $0.paneId == input.layout.focused && !$0.view.isHidden }?.view
  }

  func update(_ i: PaneDeckInput, animated: Bool, reduceMotion: Bool) {
    guard i != input else { return }
    let old = input
    input = i
    // Another run: the model made new slices, so every view starts anew, even for an agent id it showed before.
    if i.runId != old.runId { for s in slots { s.view.forget() } }
    let want = i.layout.slots
    var free = slots.filter { s in !want.contains { $0.id == s.paneId } }
    var next: [Slot] = []
    for w in want {
      let s: Slot
      if let kept = slots.first(where: { $0.paneId == w.id }) { s = kept }
      else if let f = free.popLast() ?? pool.popLast() { s = f }
      else {
        let st = PaneState(id: w.id)
        s = Slot(view: NativeColumnView(agentId: w.agent, model: model, style: .pane, pane: st), state: st, paneId: w.id)
      }
      s.paneId = w.id
      s.view.configure(w.agent)
      if s.view.superview !== self { addSubview(s.view) }
      next.append(s)
    }
    for s in free {
      s.view.removeFromSuperview()
      s.paneId = -1
      if pool.count < 2 { pool.append(s) }
    }
    slots = next
    let split = want.count > 1
    for s in slots {
      let focused = s.paneId == i.layout.focused
      s.state.set(id: s.paneId, focused: focused, split: split, expanded: i.expanded && focused)
    }
    if isHidden == i.shown { isHidden = !i.shown }
    if animated, old.expanded != i.expanded, i.shown { pendingMotion = (i.expanded, reduceMotion) }
    needsLayout = true
  }

  override func layout() {
    super.layout()
    guard placed.map({ $0.size != bounds.size || $0.input != input }) ?? true else { return }
    placed = (bounds.size, input)
    if !input.expanded, model.paneArea != bounds.size { model.paneArea = bounds.size }
    let focused = slots.first { $0.paneId == input.layout.focused }
    if input.expanded, let f = focused {
      for s in slots where s !== f { if !s.view.isHidden { s.view.isHidden = true } }
      if f.view.isHidden { f.view.isHidden = false }
      if f.view.frame != bounds { f.view.frame = bounds }
    } else {
      let m = PaneMetrics.inset
      let area = CGRect(x: insets.left, y: m, width: max(0, bounds.width - insets.left - insets.right), height: max(0, bounds.height - 2 * m))
      let frames = input.layout.frames(in: area, gap: PaneMetrics.gap)
      for s in slots {
        if s.view.isHidden { s.view.isHidden = false }
        if let r = frames[s.paneId], s.view.frame != r { s.view.frame = r }
      }
    }
    if let m = pendingMotion { pendingMotion = nil; play(expanding: m.expanding, reduceMotion: m.reduceMotion) }
  }

  /// A click's expand: the pane comes up from a 0.98 scale and fades in (0.22 s, ease-out); its collapse: the panes fade
  /// back in (0.2 s). Reduce Motion: a 0.15 s fade. Transform and opacity only, on the views' own layers.
  private func play(expanding: Bool, reduceMotion: Bool) {
    let shown = slots.filter { !$0.view.isHidden }
    for s in shown {
      guard let l = s.view.layer else { continue }
      l.removeAnimation(forKey: "pane.fade"); l.removeAnimation(forKey: "pane.scale")
      l.add(OpenedLayerView.anim("opacity", from: 0, to: 1, duration: reduceMotion ? 0.15 : expanding ? 0.22 : 0.2, hold: false), forKey: "pane.fade")
      if expanding, !reduceMotion {
        let k: CGFloat = 0.98, b = s.view.bounds
        let from = CATransform3DConcat(CATransform3DMakeScale(k, k, 1), CATransform3DMakeTranslation(b.width * (1 - k) / 2, b.height * (1 - k) / 2, 0))
        l.add(OpenedLayerView.anim("transform", from: NSValue(caTransform3D: from), to: NSValue(caTransform3D: CATransform3DIdentity), duration: 0.22, hold: false), forKey: "pane.scale")
      }
    }
  }
}

extension EnvironmentValues {
  /// The app's Settings window, handed into the opened layer's own hosting views (they aren't in the app's scene).
  @Entry var deskOpenSettings: DeskSettingsOpener? = nil
}

/// The Settings action, compared as always equal (it never changes), so carrying it in the environment invalidates nothing.
struct DeskSettingsOpener: Equatable {
  let open: () -> Void
  static func == (_: Self, _: Self) -> Bool { true }
}

/// The main area under the panes: Home (+ and ⌘0 show it here, as folded; only while open, so there is one Home), the
/// Needs you reel, or the unreachable notice. While a project's panes show, it is the window's ground (the panes are
/// AppKit views over it, `PaneDeckView`).
struct PaneArea: View {
  @Environment(DeskModel.self) private var model
  var body: some View {
    DeskProbe.body("PaneArea")
    let open = model.nav.sidebarOpen
    let team = open && model.team.isOpen
    return ZStack {
      Group {
        if team {
          Color.clear
        } else if open, model.needs.isOpen {
          NeedsReelScreen()   // the hand or the Needs you heading: the reel takes the pane's place
        } else if open, let np = model.newProject {
          HomeView(np: np)
        } else if open, model.openRunId == nil, model.unreachable {
          Unreachable()
        } else {
          Color.clear
        }
      }
      // Team: the selected profile (and its splits) in the pane's place. Built on its first open and kept, so opening
      // Team again only shows it (as the opened layer keeps the sidebar and the panes); hidden, it takes no click and no
      // keyboard.
      if model.team.everOpened {
        TeamDeck().opacity(team ? 1 : 0).allowsHitTesting(team).disabled(!team).accessibilityHidden(!team)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Theme.Desk.ground)
  }
}

/// The pane header's host: `PaneHead` on the agent's slice. A click focuses the pane, as anywhere in it.
struct PaneHeadHost: View {
  @Environment(DeskModel.self) private var model
  let agentId: String
  var body: some View {
    if let a = model.agent(agentId) {
      PaneHead(slice: a)
        .contentShape(Rectangle())
        .onTapGesture { if model.focusedAgent != agentId { model.focusedAgent = agentId } }
    }
  }
}

/// RexMain `.ph`: the head, its title (a double-click renames it; its tooltip, the run's goal in full), profile, short ID,
/// status; on the right the place · elapsed (not the run's title: the sidebar shows it right above, and a planner's own
/// title is mostly the same words), then the pane's controls. In a split (RexSplit) the right side is the elapsed time alone. Expanded
/// (RexExpanded `.xh`): 52 pt, in the title bar's band clear of the traffic lights, with the Needs you hand and
/// arrows-in.
struct PaneHead: View {
  @Environment(DeskModel.self) private var model
  @Environment(\.paneState) private var pane
  let slice: AgentSlice
  var body: some View {
    DeskProbe.body("PaneHead", id: slice.id)
    let h = slice.header, asks = slice.approval != nil
    let expanded = pane?.expanded == true, split = pane?.split == true && !expanded
    let deck = model.decks.first { $0.runId == h.runId }
    let place = Place(sandbox: deck?.sandbox).map { $0 == .local ? TeamSummary.placeWord(deck?.sandbox ?? "docker", places: model.store.runOptions.sandboxes) : "boxd" }
    let state = ColumnHead.state(h, asks: asks)
    // Working on a turn (not waiting on you, not between turns on a wake): the bot twinkles, "working" shimmers.
    let working = state == "working"
    return HStack(spacing: 8) {
      BotAvatar(traits: slice.bot, size: .small, cell: 1).frame(width: 24, height: 24).modifier(Twinkle(working))
      if slice.renaming == .header {
        InlineTitleField(agentId: slice.id, font: Theme.PaneHead.title, width: Theme.Desk.headerField)
      } else {
        Text(verbatim: h.tabLabel).font(Theme.PaneHead.title).foregroundStyle(Theme.PaneHead.titleText)
          .lineLimit(1).truncationMode(.tail).layoutPriority(1)
          .contentShape(Rectangle())
          .onTapGesture(count: 2) { if model.store.titlesSupported { model.beginRename(slice.id, at: .header) } }
          .help(slice.renameFailure.map { "Couldn't rename it: \($0)" } ?? Self.titleHelp(deck?.fullTitle ?? deck?.title))
      }
      Text(verbatim: h.name).font(Theme.PaneHead.role).foregroundStyle(Theme.PaneHead.roleText).fixedSize()
      Text(verbatim: String(h.agentId.suffix(4))).font(Theme.PaneHead.id).foregroundStyle(Theme.PaneHead.idText).fixedSize()
      HStack(spacing: 0) {
        Text(verbatim: "· ")
        Text(verbatim: state).modifier(Shimmer(working))
      }
      .font(Theme.PaneHead.state)
      .foregroundStyle(asks ? Theme.amber : h.status == .failed ? Theme.red : Theme.PaneHead.stateText).fixedSize()
      Spacer(minLength: 8)
      HStack(spacing: 0) {
        if !split {
          if let place { Text(verbatim: place).lineLimit(1).truncationMode(.tail) }
        }
        // Waiting between turns (agents.wake): how long it has waited ("waiting for verify vfy-… · 4:12"); else how long it has worked.
        if h.status == .running, let start = h.waitSinceMs ?? h.startedAtMs {
          if !split, place != nil { Text(verbatim: " · ") }
          Text(Date(timeIntervalSince1970: Double(start) / 1000), style: .timer).monospacedDigit()
        }
      }
      .font(Theme.PaneHead.clock).foregroundStyle(Theme.PaneHead.clockText)
      .fixedSize(horizontal: split, vertical: false)   // a split's clock never truncates: the title gives way
      .padding(.trailing, expanded ? 8 : 6)
      PaneControls(slice: slice)
    }
    .lineLimit(1)
    .padding(.leading, expanded ? Theme.Desk.titleLeading : 14).padding(.trailing, expanded ? 12 : 8)
    .frame(height: expanded ? PaneMetrics.expandedHeader : Theme.Desk.paneHeader)
    .contentShape(Rectangle())
    .accessibilityElement(children: .contain)
  }

  /// The title's tooltip: the run's goal in full, then how to rename the agent.
  static func titleHelp(_ goal: String?) -> String {
    guard let g = goal?.trimmingCharacters(in: .whitespacesAndNewlines), !g.isEmpty else { return "Double-click to rename" }
    return "\(g)\n\nDouble-click to rename"
  }
}

/// The pane's controls, right of its header (RexSplit `.ctl`: 26 pt buttons, #7D7D85). The focused pane: split right
/// (⌘D), split down (⇧⌘D), •••, expand (⇧⌘↩). Another pane of a split: × (⌘W when focused) and expand. Expanded
/// (RexExpanded): the Needs you hand and arrows-in (Esc).
struct PaneControls: View {
  @Environment(\.paneState) private var pane
  let slice: AgentSlice
  var body: some View {
    HStack(spacing: 0) {
      if pane?.expanded == true {
        NeedsHand()
      } else {
        PaneSplitSlot(agentId: slice.id)
        if pane?.focused ?? true { PaneMore(slice: slice) }
      }
      PaneExpandSlot(agentId: slice.id)
    }
  }
}

/// The focused pane's split right and split down; another pane's ×.
struct PaneSplitSlot: View {
  @Environment(DeskModel.self) private var model
  @Environment(\.paneState) private var pane
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  let agentId: String
  var body: some View {
    if let pane {
      if pane.focused {
        PaneButton(symbol: "rectangle.split.2x1", help: "Split right (⌘D)", label: "Split right") { model.split(down: false) }
        PaneButton(symbol: "rectangle.split.1x2", help: "Split down (⇧⌘D)", label: "Split down") { model.split(down: true) }
      } else {
        PaneButton(symbol: "xmark", help: "Close this split", label: "Close this split", size: 12) {
          paneMotion(reduceMotion ? Theme.Motion.reduced : .easeOut(duration: 0.2)) { model.closePane(pane.id) }
        }
      }
    }
  }
}

/// Arrows-out: the pane takes the window (⇧⌘↩); expanded, arrows-in (pressed, as RexExpanded's `.ib.on`) gives it back,
/// and so does Esc unless something above takes it (the palette, the menu, a rename field, the Stop question).
struct PaneExpandSlot: View {
  @Environment(DeskModel.self) private var model
  @Environment(\.paneState) private var pane
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  let agentId: String
  var body: some View {
    if let pane {
      if pane.expanded {
        SideButton(symbol: "arrow.down.right.and.arrow.up.left", on: true, help: "Collapse pane (Esc)", label: "Collapse pane") {
          paneMotion(reduceMotion ? Theme.Motion.reduced : .easeOut(duration: 0.2)) { model.collapsePane() }
        }
        .modifier(EscLeaves())
      } else {
        PaneButton(symbol: "arrow.up.left.and.arrow.down.right", help: "Expand pane (⇧⌘↩)", label: "Expand pane") {
          paneMotion(reduceMotion ? Theme.Motion.reduced : .easeOut(duration: 0.22)) { model.expandPane(pane.id) }
        }
      }
    }
  }
}

/// A pane control's action: animated when clicked, at once from the keyboard (Esc on arrows-in, or a focused button's
/// Space), as ⇧⌘↩ and ⌘W are: key presses don't animate.
@MainActor func paneMotion(_ animation: Animation, _ action: () -> Void) {
  if NSApp?.currentEvent?.type == .keyDown { action() } else { withAnimation(animation, action) }
}

/// A pane header's icon button (RexSplit `.ph .ctl .ib`: 26 pt, 7 pt corners, #7D7D85; the hover wash).
struct PaneButton: View {
  let symbol: String
  let help: String
  let label: String
  var size: CGFloat = 13
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      Image(systemName: symbol).font(.system(size: size)).foregroundStyle(Theme.Desk.paneControl)
        .frame(width: 26, height: 26).contentShape(Rectangle())
    }
    .buttonStyle(SideButtonStyle(radius: Theme.Desk.Side.buttonRadius))
    .help(help)
    .accessibilityLabel(label)
  }
}

/// The pane's •••: the same daemon actions as its row's.
struct PaneMore: View {
  @Environment(DeskModel.self) private var model
  let slice: AgentSlice
  var body: some View {
    let h = slice.header
    let row = SidebarRow(id: h.agentId, runId: h.runId, projectId: model.openProjectId ?? "", title: h.tabLabel, bot: slice.bot,
                         provider: h.provider, level: 0, word: nil, tone: .plain)
    return Menu {
      ForEach(model.agentMenu(row), id: \.self) { item in
        if case .copyId = item { Divider() }
        Button { model.perform(item, on: row) } label: {
          if case .copyId(let short) = item { Text("Copy Agent ID (\(short))") } else { Text(item.title) }
        }
      }
    } label: {
      Image(systemName: "ellipsis").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.Desk.paneControl)
    }
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
    .frame(width: 26, height: 26)
    .help("More")
    .accessibilityLabel("More for \(h.tabLabel)")
  }
}
#endif
