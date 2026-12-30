#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdStore
import CapcomdThread
import CapcomdBot
import CapcomdUI

/// The open project's agents as full-height columns in tree order (Reel). Snaps to a column edge; neighbours peek at
/// both sides.
///
/// The reel is an AppKit scroll view and each column its own SwiftUI hosting view (ReelView). Scrolling then moves a
/// layer and nothing else (SPEC §1): in a SwiftUI ScrollView every scroll frame dirtied the whole reel's view graph
/// (16 columns of threads) and most frames were late. Columns are not lazy: each is built once and kept, and its thread
/// is built ahead of time (DeskModel's warm set).
struct ReelHost: View {
  @Environment(DeskModel.self) private var model
  var body: some View {
    ReelRepresentable(model: model, columns: model.columns, request: model.reelRequest)
  }
}

struct ReelRepresentable: NSViewRepresentable {
  let model: DeskModel
  let columns: [String]
  let request: ReelRequest?
  func makeNSView(context: Context) -> ReelView { ReelView(model: model) }
  /// The reel takes the space it's given. Without this SwiftUI measures it through Auto Layout, which solves every
  /// column's hosting view on each update of the window (two thirds of a step's main thread).
  func sizeThatFits(_ proposal: ProposedViewSize, nsView: ReelView, context: Context) -> CGSize? {
    proposal.replacingUnspecifiedDimensions(by: DeskWindowContent.minSize)
  }
  func updateNSView(_ v: ReelView, context: Context) {
    v.show(columns)
    if let request { v.perform(request) }
  }
}

/// The reel's AppKit side: the scroll view, a hosting view per column laid out on the column pitch, snapping, and the
/// leading column reported to the model only when it changes. Slides run in the render server (`slide`).
final class ReelView: NSView, ReelColumnViews {
  private let model: DeskModel
  /// What the reel shows and reports to: the open project (the model), or the Needs you reel.
  private let driver: ReelDriver
  let kind: ReelKind
  /// The Needs you reel: a removed column slides out and the rest close up (`removeColumns`); the leading column keeps
  /// its place when columns before it go. Read at each update; the project reel never animates a removal.
  var animatesRemovals = false
  var reduceMotion = false
  private let scroll = SnapScrollView()
  private let doc = Flipped()
  private var hosts: [String: NSView] = [:]
  private var order: [String] = []
  private var across = 0, pitch: CGFloat = 0, width: CGFloat = 0
  /// The leading column, as the scroll offset last put it.
  private var at = 0
  private var served = -1
  private var pending: ReelRequest?
  private var gestures = 0, slides = 0
  /// The leading column when the current swipe (or mouse wheel turn) began.
  private var gestureStart = 0
  private var wheelStart: Int?
  fileprivate func wheelTurned() { if wheelStart == nil { wheelStart = at } }

  init(model: DeskModel, driver: ReelDriver? = nil, kind: ReelKind = .project) {
    self.model = model
    self.driver = driver ?? model
    self.kind = kind
    super.init(frame: .zero)
    scroll.hasHorizontalScroller = false
    scroll.hasVerticalScroller = false
    scroll.drawsBackground = false
    scroll.automaticallyAdjustsContentInsets = false
    scroll.verticalScrollElasticity = .none
    scroll.horizontalScrollElasticity = .allowed
    doc.wantsLayer = true
    scroll.documentView = doc
    scroll.reel = self
    scroll.contentView.postsBoundsChangedNotifications = true
    addSubview(scroll)
    NotificationCenter.default.addObserver(self, selector: #selector(scrolled), name: NSView.boundsDidChangeNotification, object: scroll.contentView)
    // Settings › Interface › Columns across: lay out again at the new count.
    NotificationCenter.default.addObserver(self, selector: #selector(prefsChanged), name: DeskPrefs.didChange, object: nil)
    swipeMonitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] e in
      nonisolated(unsafe) let event = e   // local monitors run on the main thread
      return MainActor.assumeIsolated { self?.took(event) ?? false } ? nil : e
    }
  }
  required init?(coder: NSCoder) { fatalError() }

  // MARK: sideways gestures over a column

  /// A column's thread scrolls vertically only, but its scroll view takes the whole gesture under the pointer, so a
  /// sideways swipe over a column never reached the reel. Each gesture is routed once, on its first movement: mostly
  /// sideways goes to the reel (unless it starts over something that scrolls sideways itself, a wide code block),
  /// anything else stays with the view under the pointer. Its momentum follows the same way.
  private var swipeMonitor: Any?
  private enum Route { case none, waiting(NSEvent), reel, through }
  private var gestureRoute: Route = .none

  /// Whether the reel took the event (the view under the pointer then never sees it).
  private func took(_ e: NSEvent) -> Bool {
    guard let window, e.window === window, driver.reelActive else { return false }
    let dx = abs(e.scrollingDeltaX), dy = abs(e.scrollingDeltaY)
    if e.phase.isEmpty && e.momentumPhase.isEmpty {   // a mouse wheel (Shift turns it sideways): no gesture to follow
      guard dx > dy, over(e), !overSidewaysScroller(e) else { return false }
      scroll.scrollWheel(with: e); return true
    }
    if !e.momentumPhase.isEmpty {
      guard case .reel = gestureRoute else { return false }
      scroll.scrollWheel(with: e)
      if e.momentumPhase.contains(.ended) || e.momentumPhase.contains(.cancelled) { gestureRoute = .none }
      return true
    }
    if e.phase.contains(.mayBegin) { return false }
    if e.phase.contains(.began) {
      guard over(e) else { gestureRoute = .through; return false }
      gestureRoute = .waiting(e)
      if dx == 0 && dy == 0 { return true }   // decided on the first movement
    }
    switch gestureRoute {
    case .waiting(let began):
      let done = e.phase.contains(.ended) || e.phase.contains(.cancelled)
      if dx == 0 && dy == 0 && !done { return true }
      if dx > dy && !overSidewaysScroller(began) {
        gestureRoute = .reel
        if began !== e { scroll.scrollWheel(with: began) }
        scroll.scrollWheel(with: e); return true
      }
      gestureRoute = .through
      if began !== e { view(under: began)?.scrollWheel(with: began) }
      return false
    case .reel:
      scroll.scrollWheel(with: e); return true
    case .none, .through:
      return false
    }
  }

  private func over(_ e: NSEvent) -> Bool { bounds.contains(convert(e.locationInWindow, from: nil)) }

  private func view(under e: NSEvent) -> NSView? {
    guard let cv = window?.contentView else { return nil }
    return cv.hitTest(cv.superview?.convert(e.locationInWindow, from: nil) ?? e.locationInWindow)
  }

  /// Whether the event starts over a scroll view, other than the reel's, with room to scroll sideways.
  private func overSidewaysScroller(_ e: NSEvent) -> Bool {
    var v = view(under: e)
    while let s = v, s !== scroll {
      if let sv = s as? NSScrollView, let d = sv.documentView, d.frame.width > sv.contentView.bounds.width + 1 { return true }
      v = s.superview
    }
    return false
  }
  override var isFlipped: Bool { true }
  override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: NSView.noIntrinsicMetric) }

  /// The open project's columns: a hosting view each, kept while its agent stays in the run. Only the columns on
  /// screen and one each side are built at once; the rest show a blank column until they're built, one per idle turn
  /// of the run loop, nearest first (a project with 17 agents took ~200 ms to its first frame building them all).
  func show(_ ids: [String]) {
    guard ids != order else { return }
    if kind == .needs, let plan = ReelRemoval.plan(old: order, new: ids, at: at), pitch > 0, window != nil { return removeColumns(ids, plan) }
    for id in Set(hosts.keys).subtracting(ids) { hosts.removeValue(forKey: id)?.removeFromSuperview() }
    for id in Set(blanks.keys).subtracting(ids) { blanks.removeValue(forKey: id)?.removeFromSuperview() }
    order = ids
    at = min(at, max(0, ids.count - 1))
    for id in ids where hosts[id] == nil && blanks[id] == nil {
      let b = Self.blank()
      doc.addSubview(b)
      blanks[id] = b
    }
    needsLayout = true
    buildSoon()
  }

  /// Columns left the Needs you reel (asks answered): each leaving column fades and lifts 6 pt (0.18 s; Reduce Motion: a
  /// 0.15 s fade), and the columns after it slide into the places it leaves (0.24 s, no bounce), all in the render
  /// server, transform and opacity only. The leading column stays leading unless it left, in which case the next
  /// column takes its place. From the keyboard (`animatesRemovals` false) nothing slides: the reel is laid out anew.
  private func removeColumns(_ ids: [String], _ plan: ReelRemoval) {
    let origin = scroll.contentView.bounds.origin.x
    var before: [String: CGFloat] = [:]
    for id in ids { if let v = hosts[id] ?? blanks[id] { before[id] = v.frame.minX - origin } }
    stopSlide()
    let animate = animatesRemovals
    for id in plan.removed {
      for v in [hosts.removeValue(forKey: id), blanks.removeValue(forKey: id)].compactMap({ $0 }) {
        if animate { leave(v) } else { v.removeFromSuperview() }
      }
    }
    order = ids
    at = plan.at
    for id in ids where hosts[id] == nil && blanks[id] == nil { let b = Self.blank(); doc.addSubview(b); blanks[id] = b }
    needsLayout = true
    layoutSubtreeIfNeeded()
    jump(to: at)
    reportLanding()
    guard animate, !reduceMotion else { buildSoon(); return }
    let now = scroll.contentView.bounds.origin.x
    CATransaction.begin()
    CATransaction.setCompletionBlock { [weak self] in
      MainActor.assumeIsolated { guard let self else { return }; self.slides -= 1; self.moving(); self.buildSoon() }
    }
    slides += 1; moving()
    for id in ids {
      guard let v = hosts[id] ?? blanks[id], let l = v.layer, let was = before[id] else { continue }
      let d = was - (v.frame.minX - now)
      guard abs(d) > 0.5 else { continue }
      let a = CABasicAnimation(keyPath: "position.x")
      a.isAdditive = true
      a.fromValue = d
      a.toValue = 0
      a.duration = ReelRemoval.closeUp
      a.timingFunction = CAMediaTimingFunction(controlPoints: 0.23, 1, 0.32, 1)
      l.add(a, forKey: "closeUp")
    }
    CATransaction.commit()
  }

  /// A column leaving the Needs you reel: it fades (and lifts 6 pt without Reduce Motion), then goes.
  private func leave(_ v: NSView) {
    guard let l = v.layer else { return v.removeFromSuperview() }
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 1; fade.toValue = 0
    let g = CAAnimationGroup()
    g.animations = [fade]
    if !reduceMotion {
      let lift = CABasicAnimation(keyPath: "position.y")
      lift.isAdditive = true; lift.fromValue = 0; lift.toValue = -6
      g.animations?.append(lift)
    }
    g.duration = reduceMotion ? 0.15 : ReelRemoval.leave
    g.timingFunction = CAMediaTimingFunction(name: .easeOut)
    g.fillMode = .forwards
    g.isRemovedOnCompletion = false
    CATransaction.begin()
    CATransaction.setCompletionBlock { MainActor.assumeIsolated { v.removeFromSuperview() } }
    l.add(g, forKey: "leave")
    CATransaction.commit()
  }

  private var blanks: [String: NSView] = [:]
  private var building = false
  /// The Needs you reel's first frame has gone (its leading column alone); from the next turn on it builds as usual.
  private var openedLeading = false

  /// A column before it is built: its fill and corner, nothing else.
  private static func blank() -> NSView {
    let b = NSView()
    b.wantsLayer = true
    b.layer?.backgroundColor = NSColor(Theme.Desk.column).cgColor
    b.layer?.cornerRadius = Theme.Desk.columnRadius
    b.layer?.cornerCurve = .continuous
    return b
  }

  /// Builds column `i`'s hosting view in place of its blank.
  private func build(_ i: Int) {
    guard order.indices.contains(i), hosts[order[i]] == nil else { return }
    let id = order[i]
    let h = NSHostingView(rootView: AnyView(Column(agentId: id)
      .environment(model).environment(\.threadHost, ThreadHostBox(host: model)).environment(\.needsReel, kind == .needs).preferredColorScheme(.dark)))
    h.safeAreaRegions = []
    h.sizingOptions = []   // the reel sets its frame; nothing to measure
    h.frame = blanks[id]?.frame ?? frame(of: i)
    hosts[id] = h
    doc.addSubview(h)
    blanks.removeValue(forKey: id)?.removeFromSuperview()
  }

  /// The columns that must exist now: those on screen and one each side.
  private func buildAround(_ i: Int) {
    guard !order.isEmpty, across > 0 else { return }
    // The Needs you reel opens on its leading column alone; the others follow one a frame, nearest first (buildSoon).
    // Building the four in view in its first frame took it past 100 ms.
    if kind == .needs, !openedLeading { build(i); buildSoon(); return }
    for j in max(0, i - 1)...min(order.count - 1, i + across) { build(j) }
  }

  /// The rest, one per turn of the run loop while the reel stands still, nearest the leading column first.
  private func buildSoon() {
    guard !building, !blanks.isEmpty else { return }
    building = true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.building = false
      self.openedLeading = true
      guard self.across > 0 else { return self.buildSoon() }   // not laid out yet
      if !self.driver.reelMoving, let next = self.order.indices.filter({ self.hosts[self.order[$0]] == nil }).min(by: { abs($0 - self.at) < abs($1 - self.at) }) {
        self.build(next)
      }
      if !self.blanks.isEmpty {
        // Yield to the next frame before the next column: the run loop handles input and display in between.
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(16)) { [weak self] in self?.buildSoon() }
      }
    }
  }

  private func frame(of i: Int) -> CGRect {
    CGRect(x: Theme.Desk.peek + Theme.Desk.gap + CGFloat(i) * pitch, y: 0, width: width, height: max(0, bounds.height - Theme.Desk.gap))
  }

  override func layout() {
    super.layout()
    scroll.frame = bounds
    let gap = Theme.Desk.gap, inset = Theme.Desk.peek + gap
    let n = Theme.Desk.columnsAcross(bounds.width)
    let w = max(320, (bounds.width - 2 * inset - CGFloat(n - 1) * gap) / CGFloat(n))
    let moved = w + gap != pitch
    across = n; width = w; pitch = w + gap
    for (i, id) in order.enumerated() { (hosts[id] ?? blanks[id])?.frame = frame(of: i) }
    doc.frame = CGRect(x: 0, y: 0, width: max(bounds.width, 2 * inset + CGFloat(order.count) * pitch - gap), height: bounds.height)
    if moved { jump(to: at) }   // a new width keeps the same leading column
    if driver.across != n { DispatchQueue.main.async { [driver] in if driver.across != n { driver.across = n } } }
    if let p = pending, bounds.width > 0 { pending = nil; perform(p) }
    buildAround(at)
  }

  /// A crew tab, a shortcut or Follow asked for a column.
  func perform(_ r: ReelRequest) {
    guard r.serial != served else { return }
    guard bounds.width > 0, pitch > 0 else { pending = r; return }
    served = r.serial
    let i = r.agentId.flatMap { order.firstIndex(of: $0) } ?? 0
    defer { reportLanding() }
    guard r.animated else { jump(to: i); return }
    // A long jump would slide every column it passes past the screen. Cut to one column short, then slide the last.
    if abs(i - at) > across { slide(to: i, from: x(i < at ? i + 1 : i - 1)) } else { slide(to: i) }
  }

  private func x(_ i: Int) -> CGFloat { min(max(0, CGFloat(i) * pitch), max(0, doc.frame.width - bounds.width)) }

  /// The reel can't put every column first: near the end (or with fewer columns than fit) it stops at the last
  /// screen. The model asked for one leading column and the reel shows another; tell it which, or the title bar's
  /// bracket and the on-screen flags describe a scroll that didn't happen (opening a project at its ask, the
  /// last of two columns, bracketed only the asker while both showed). Deferred: this runs inside a view update.
  private func reportLanding() {
    let landed = at
    DispatchQueue.main.async { [weak self] in
      guard let self, self.order.indices.contains(landed), self.at == landed, self.driver.reelPosition != self.order[landed] else { return }
      self.driver.reelScrolled(toIndex: landed)
    }
  }

  private func jump(to i: Int) {
    stopSlide()
    scroll.contentView.setBoundsOrigin(NSPoint(x: x(i), y: 0))
    scrolled()
  }

  /// Slides to column `i` in the render server: the scroll offset moves to the target at once (one update for the
  /// columns, which then don't move again) and the document layer is animated from where it showed. Scrolling the
  /// clip view frame by frame made every column's hosting view update its graph each frame (~20 ms a frame).
  fileprivate func slide(to i: Int, from start: CGFloat? = nil) {
    let from = start ?? shownOffset(), to = x(i)
    buildAround(i)
    stopSlide()
    scroll.contentView.setBoundsOrigin(NSPoint(x: to, y: 0))
    scrolled()
    guard abs(to - from) > 0.5, let layer = doc.layer else { return }
    slides += 1; moving()
    let a = CABasicAnimation(keyPath: "position.x")
    a.isAdditive = true
    a.fromValue = to - from   // where the old offset showed the document, relative to where it now is
    a.toValue = 0
    a.duration = 0.35
    a.timingFunction = CAMediaTimingFunction(controlPoints: 0.23, 1, 0.32, 1)
    CATransaction.begin()
    CATransaction.setCompletionBlock { [weak self] in
      MainActor.assumeIsolated { guard let self else { return }; self.slides -= 1; self.moving() }
    }
    layer.add(a, forKey: "slide")
    CATransaction.commit()
  }

  /// The offset on screen: the scroll offset less what a slide in flight still has to go.
  private func shownOffset() -> CGFloat {
    let o = scroll.contentView.bounds.origin.x
    guard let l = doc.layer, l.animation(forKey: "slide") != nil, let p = l.presentation() else { return o }
    return o - (p.position.x - l.position.x)
  }

  /// Ends a slide where it shows now (a new slide or a swipe takes over from there).
  private func stopSlide() {
    guard let l = doc.layer, l.animation(forKey: "slide") != nil else { return }
    let shown = shownOffset()
    l.removeAnimation(forKey: "slide")   // its completion block still runs and balances `slides`
    scroll.contentView.setBoundsOrigin(NSPoint(x: shown, y: 0))
  }

  /// A swipe began: it takes over from a slide in flight.
  fileprivate func gestureBegan() {
    gestures = 1
    gestureStart = at
    stopSlide()
    moving()
  }

  /// A swipe ended: land on the column edge nearest where its momentum would have stopped, at most a screen away.
  fileprivate func gestureEnded(velocity v: CGFloat) {
    gestures = 0
    guard pitch > 0, !order.isEmpty else { moving(); return }
    let now = scroll.contentView.bounds.origin.x
    let projected = now - v * 0.3   // the content follows the fingers: a leftward swipe (v < 0) scrolls right
    let start = Int((now / pitch).rounded())
    var i = Int((projected / pitch).rounded())
    i = min(max(i, start - across, 0), min(start + across, order.count - 1))
    if i != gestureStart { scrolledByHand() }
    slide(to: i)
  }

  /// A mouse wheel (no gesture phases): settle on the nearest column once the wheel stops.
  fileprivate func wheelStopped() {
    guard pitch > 0 else { return }
    let i = Int((scroll.contentView.bounds.origin.x / pitch).rounded())
    if i != (wheelStart ?? i) { scrolledByHand() }
    wheelStart = nil
    slide(to: i)
  }

  /// Scrolling yourself to another column turns Follow off (SPEC §3); a swipe that lands back where it began doesn't.
  private func scrolledByHand() { driver.scrolledByHand() }

  private func moving() {
    let m = gestures + slides > 0
    guard driver.reelMoving != m else { return }
    driver.reelMoving = m
  }

  @objc private func prefsChanged() { needsLayout = true }

  @objc private func scrolled() {
    guard pitch > 0, !order.isEmpty else { return }
    let i = min(max(0, Int((scroll.contentView.bounds.origin.x / pitch).rounded())), order.count - 1)
    guard i != at else { return }
    at = i
    buildAround(i)
    driver.reelScrolled(toIndex: i)
  }

  // MARK: ReelColumnViews (what the reel shows, for the palette's focus return and the tests)

  var reelKind: ReelKind { kind }
  var reelScrollView: NSScrollView { scroll }
  var columnCount: Int { order.count }
  func columnFrame(at i: Int) -> CGRect { frame(of: i) }
  func columnView(at i: Int) -> NSView? {
    guard order.indices.contains(i) else { return nil }
    let id = order[i]
    return hosts[id].flatMap { $0.superview === doc ? $0 : nil } ?? blanks[id]
  }

  final class Flipped: NSView { override var isFlipped: Bool { true } }
}

/// The reel's scroll view: it follows the fingers during a swipe and hands the landing to the reel instead of the
/// system's momentum (and ends AppKit's own deceleration, ReelRelease), so it always comes to rest on a column edge.
final class SnapScrollView: NSScrollView {
  weak var reel: ReelView?
  private var swallowMomentum = false
  private var samples: [(t: TimeInterval, dx: CGFloat)] = []
  private var wheelTimer: Timer?

  override func scrollWheel(with e: NSEvent) {
    guard let reel else { return super.scrollWheel(with: e) }
    if !e.momentumPhase.isEmpty {
      // The system's momentum after a swipe: the reel already chose where to land.
      if swallowMomentum { if e.momentumPhase.contains(.ended) || e.momentumPhase.contains(.cancelled) { swallowMomentum = false }; return }
      return super.scrollWheel(with: e)
    }
    if e.phase.isEmpty {
      reel.wheelTurned()
      super.scrollWheel(with: e)
      wheelTimer?.invalidate()
      wheelTimer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: false) { [weak reel] _ in MainActor.assumeIsolated { reel?.wheelStopped() } }
      return
    }
    if e.phase.contains(.began) { swallowMomentum = false; samples = []; reel.gestureBegan() }
    super.scrollWheel(with: e)
    if e.phase.contains(.changed) {
      samples.append((e.timestamp, e.scrollingDeltaX))
      samples.removeAll { e.timestamp - $0.t > 0.08 }
    }
    if e.phase.contains(.ended) || e.phase.contains(.cancelled) {
      let span = max(samples.last.map { $0.t } ?? 0, 0) - (samples.first?.t ?? 0)
      let v = samples.isEmpty ? 0 : samples.reduce(0) { $0 + $1.dx } / CGFloat(max(span, 1.0 / 120))
      samples = []
      swallowMomentum = true
      // AppKit begins a deceleration of its own here, from the release velocity, and it would carry the reel past
      // the column it lands on (ReelRelease). The reel lands; AppKit's deceleration ends now.
      if let end = ReelRelease.momentumEnded(after: e) { super.scrollWheel(with: end) }
      reel.gestureEnded(velocity: v)
    }
  }
}

/// What the reel's scroll view hands AppKit when the fingers lift.
///
/// When a swipe's fingers lift (phase ended or cancelled), NSScrollView starts a deceleration of its own from the
/// release velocity it read in the events' timestamps. It doesn't wait for the system's momentum events (the reel
/// swallows those) and it follows the clip view wherever the reel's slide puts it, so it carried the reel past the
/// column the reel had chosen: a slow drag by hand came to rest 25–31 pt off a column edge, a replayed flick up to
/// ~200 pt (2026-11-04). A momentum-ended event with no deltas ends that deceleration at
/// once, as the end of the system's own momentum would, and AppKit's live scroll ends with it.
package enum ReelRelease {
  /// The momentum-ended event that ends AppKit's deceleration after `release`: its time, place and window, no phase,
  /// momentum ended, every delta 0. Nil if `release` has no CGEvent to copy.
  package static func momentumEnded(after release: NSEvent) -> NSEvent? {
    guard release.type == .scrollWheel, let c = release.cgEvent?.copy() else { return nil }
    c.setIntegerValueField(.scrollWheelEventScrollPhase, value: 0)
    c.setIntegerValueField(.scrollWheelEventMomentumPhase, value: Int64(CGMomentumScrollPhase.end.rawValue))
    for f: CGEventField in [.scrollWheelEventDeltaAxis1, .scrollWheelEventDeltaAxis2, .scrollWheelEventDeltaAxis3,
                            .scrollWheelEventPointDeltaAxis1, .scrollWheelEventPointDeltaAxis2, .scrollWheelEventPointDeltaAxis3] {
      c.setIntegerValueField(f, value: 0)
    }
    for f: CGEventField in [.scrollWheelEventFixedPtDeltaAxis1, .scrollWheelEventFixedPtDeltaAxis2, .scrollWheelEventFixedPtDeltaAxis3] {
      c.setDoubleValueField(f, value: 0)
    }
    return NSEvent(cgEvent: c)
  }
}

/// One agent: header, thread, and its message box (or the decision it waits on, docked at its foot).
struct Column: View {
  @Environment(DeskModel.self) private var model
  /// In the Needs you reel every column asks: no amber ring (the ask bar carries it), and a line naming its project.
  @Environment(\.needsReel) private var inNeeds
  let agentId: String
  var body: some View {
    if let a = model.agent(agentId, inNeeds: inNeeds) {
      let asks = a.approval != nil && !inNeeds, focused = a.focused
      VStack(spacing: 0) {
        ColumnHead(slice: a)
        if inNeeds, let p = model.needs.place(agentId) { NeedsPlaceLine(place: p) }
        if a.warm {
          ColumnThread(runId: a.header.runId, agentId: agentId, thread: model.thread(agentId))
            .task(id: agentId) { await model.keepThreadFresh(agentId: agentId) }
        } else {
          ColdTail(agentId: agentId)
        }
        // A question (agents.ask): its card, then the box, whose message is its answer.
        if let q = a.question {
          // Docked only where it is decided: asked of an agent, or of you by the root itself; passed up to you, its card is
          // in the root's thread and this thread has its line (Needs you, which shows only this column, still docks it).
          if q.docks || inNeeds { QuestionCard(card: q, focused: focused) }
          ColumnComposer(agentId: agentId, name: a.header.name)
        }
        // A profile it proposed (profiles.propose): its thread has the line with Review (the root's, the card); the
        // box stays, never a decision bar.
        else if let ap = a.approval, ap.kind == "profile" { ColumnComposer(agentId: agentId, name: a.header.name) }
        else if let ap = a.approval { DecisionBar(approval: ap, focused: focused) }
        else if let l = a.limit { LimitBar(limit: l, focused: focused) }
        else if let g = a.goal, g.docks || g.outcome != nil { GoalDock(card: g) }
        else { ColumnComposer(agentId: agentId, name: a.header.name) }
      }
      .background(RoundedRectangle(cornerRadius: Theme.Desk.columnRadius, style: .continuous).fill(Theme.Desk.column))
      .overlay(RoundedRectangle(cornerRadius: Theme.Desk.columnRadius, style: .continuous)
        .strokeBorder(asks ? Theme.Desk.askStroke : focused ? Theme.accent.opacity(0.45) : Theme.Desk.columnStroke, lineWidth: asks || focused ? 1 : 0.5))
      .clipShape(RoundedRectangle(cornerRadius: Theme.Desk.columnRadius, style: .continuous))
      .geometryGroup()
      .contentShape(Rectangle())
      .onTapGesture { if model.focusedAgent != agentId { model.focusedAgent = agentId } }
    }
  }
}

/// The column's header: bot, profile · title (a double-click renames it; capability agents.title), its id suffix (only
/// when a sibling shares the title, or from an older daemon) · state, place, and the system-drawn clock. The bot itself
/// says which agent it is: its name isn't repeated here ("lead · login redirect · waiting on you").
struct ColumnHead: View {
  @Environment(DeskModel.self) private var model
  let slice: AgentSlice
  var body: some View {
    let h = slice.header
    return HStack(spacing: 8) {
      ProvidedBot(avatar: slice.avatar, traits: slice.bot, size: .xs, cell: 1.5, provider: h.provider)
      // The text runs together, so each "·" has one space on either side.
      HStack(spacing: 0) {
        Text(verbatim: h.name).font(Theme.Desk.name).foregroundStyle(Theme.Desk.text).fixedSize()
        if slice.renaming == .header {
          Text(verbatim: " · ").font(Theme.Desk.label).foregroundStyle(Theme.Desk.secondary)
          InlineTitleField(agentId: slice.id, font: Theme.Desk.label, width: Theme.Desk.headerField)
        } else if let t = h.title {
          Text(verbatim: " · " + t).font(Theme.Desk.label).foregroundStyle(Theme.Desk.secondary).lineLimit(1).truncationMode(.tail)
            .frame(maxWidth: Theme.Desk.headerTitleMax, alignment: .leading).fixedSize(horizontal: true, vertical: false)
            .contentShape(Rectangle())
            .onTapGesture(count: 2) { model.beginRename(slice.id, at: .header) }
            .help(slice.renameFailure.map { "Couldn't rename it: \($0)" } ?? "Double-click to rename")
        }
        if let s = h.suffix { Text(verbatim: " " + s).font(Theme.Desk.mono).foregroundStyle(Theme.Desk.tertiary) }
        Text(verbatim: " · " + Self.state(h, asks: slice.approval != nil)).font(Theme.Desk.meta)
          .foregroundStyle(slice.approval != nil || slice.limit != nil ? Theme.amber : h.status == .failed ? Theme.red : Theme.Desk.secondary)
      }
      Spacer(minLength: 0)
      // The planner's column names the goal branch, quietly, so it's plain where the work lands.
      if let g = slice.goal {
        HStack(spacing: 4) {
          Image(systemName: "arrow.triangle.branch").font(.system(size: 10, weight: .medium))
          Text(verbatim: g.branch).font(Theme.Desk.mono).lineLimit(1).truncationMode(.middle)
        }
        .foregroundStyle(Theme.Desk.tertiary)
        .help("Reviewed work lands on \(g.branch), cut from \(g.base)")
        .accessibilityElement(children: .combine).accessibilityLabel("Goal branch \(g.branch), from \(g.base)")
      } else if let r = h.repo { Text(verbatim: r).font(Theme.Desk.meta).foregroundStyle(Theme.Desk.tertiary).lineLimit(1) }
      if h.status == .running, let start = h.waitSinceMs ?? h.startedAtMs {
        // Waiting: how long it has waited; else how long it has worked.
        Text(Date(timeIntervalSince1970: Double(start) / 1000), style: .timer)
          .font(Theme.Desk.mono).foregroundStyle(Theme.Desk.tertiary).monospacedDigit()
      }
    }
    .lineLimit(1)
    .padding(.horizontal, 12)
    .frame(height: Theme.Desk.columnHeader)
    .accessibilityElement(children: .combine)
  }
  static func state(_ h: ColumnHeader, asks: Bool) -> String {
    if asks { return "waiting on you" }
    // Between turns, a wake armed (agents.wake): what it waits for, not "working" on a tool call.
    if h.status == .running, let w = h.waitLine { return w }
    // ADR-026 §1: idle, not done (a message continues it); waking after a second; an archived run says so.
    if let word = h.life.word { return word }
    switch h.status {
    case .running: return "working"; case .pending: return "queued"; case .done: return "done"
    case .failed: return "failed"; case .paused: return "paused"; case .cancelled: return "stopped"
    case .handedOff: return "handed back"; case .unknown: return "starting"
    }
  }
}

/// The thread: rows from the shared renderer, newest at the bottom. Rows are Equatable, so a new or changed item
/// re-renders that row only.
struct ColumnThread: View {
  @Environment(DeskModel.self) private var model
  @Environment(\.deskPane) private var inPane
  @Environment(\.needsReel) private var inNeeds
  /// The pane it is in (nil in the reel): a split's thread has narrower sides; an expanded one is a centred 800 pt
  /// reading column with diffs, code and logs 1060 pt.
  @Environment(\.paneState) private var pane
  /// The pane's rows box (nil in the reel): each row's frame, so the pane keeps the reader's place by row.
  @Environment(\.threadRows) private var rows
  /// The row that was first when the page above was asked for: put back at the top once that page is in.
  @State private var keep: String?
  let runId: String
  let agentId: String
  let thread: ThreadSlice
  var body: some View {
    // The rows as drawn: calls in a row folded into one line, thinking merged (ThreadRow.rows, made once per change).
    let entries = thread.rows
    rows?.entries = entries
    let setupRecord = model.agent(agentId, inNeeds: inNeeds)?.setupRecord
    let expanded = inPane && pane?.expanded == true, split = inPane && pane?.split == true
    var inset = inPane ? (expanded ? PaneMetrics.expandedBody : split ? PaneMetrics.splitBody : Theme.Desk.paneBodyPadding) : Theme.Desk.bodyPadding
    // In the pane, the thread's foot (its bottom margin) is a row of the stack, so it can be scrolled to (below) with the
    // margin in view.
    let foot = inPane ? inset.bottom : nil
    if inPane { inset.bottom = 0 }
    return ScrollViewReader { proxy in ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        // Read newest first: the top of what is shown asks for the page above as it comes into view (or is clicked).
        // The page goes in above, and the row that was first is put back at the top (below), so what you were reading
        // stays where it was: the bottom anchor doesn't hold a position when content grows above it. That moves this
        // row out of view; it asks again when it comes back.
        if thread.top != nil {
          EarlierRow(loading: thread.loadingEarlier)
            .contentShape(Rectangle())
            .onAppear(perform: loadEarlier)
            .onTapGesture(perform: loadEarlier)
        }
        // A first start's setup, done: its record heads the thread (a wake's goes above its turn's first row).
        if let r = setupRecord, r.beforeRow == nil, thread.top == nil { SetupRecordRow(record: r) }
        ForEach(Array(entries.enumerated()), id: \.element.id) { n, e in
          if let r = setupRecord, let b = r.beforeRow, b == e.id { SetupRecordRow(record: r) }
          EntryRow(runId: runId, agentId: agentId, entry: e, above: n == 0 ? 0 : Self.bottomMargin(entries[n - 1]), inPane: inPane,
                   proseWidth: expanded ? PaneMetrics.reading : nil).equatable()
            .modifier(RowFrame(id: e.id, rows: rows))
        }
        if case .failed(let why)? = thread.unavailable {
          Text(verbatim: "Couldn't load the thread (\(why))").font(Theme.Desk.meta).foregroundStyle(Theme.Desk.tertiary)
        }
        ForEach(thread.pending) { p in ColumnSteer(runId: runId, agentId: agentId, steer: p) }
        // Getting ready, waking, or waiting between turns: where its next turn will begin.
        ThreadTail(agentId: agentId, compact: !inPane)
        if let foot { Color.clear.frame(height: foot).id(Self.footId) }
      }
      .scrollTargetLayout(isEnabled: rows != nil)
      // The opened pane reads as one column of text (RexMain `.pbd`: 720 pt, 24 pt sides; a split's 18 pt), centred in a
      // wider pane, with its message box under it at the same width. Expanded (RexExpanded `.xb`): prose in a centred
      // 800 pt column, diffs, code and logs 1060 pt.
      .frame(maxWidth: inPane ? (expanded ? PaneMetrics.wide : Theme.Desk.paneReading) : nil, alignment: .leading)
      .padding(inset)
      .frame(maxWidth: .infinity, alignment: inPane ? .center : .leading)
      .coordinateSpace(.named(ThreadRows.space))
    }
    .modifier(ThreadAnchor(placesItself: foot != nil))
    .modifier(VisibleRows(rows: rows))
    .scrollIndicators(.never)
    // The pane opens a thread at its foot by scrolling to the foot row, not with the bottom anchor's initial offset: on a
    // lazy stack that offset left some threads blank (their last rows built, onAppear called, nothing drawn, until
    // another agent was picked). Once as it appears, again after its first layout, and when its first page lands.
    .onAppear {
      guard foot != nil else { return }
      rows?.toFoot = { scrollToFoot(proxy) }
      rows?.toRow = { id in proxy.scrollTo(id, anchor: .top) }
      scrollToFoot(proxy)
    }
    .onChange(of: entries.isEmpty) { _, empty in if foot != nil, !empty { scrollToFoot(proxy) } }
    // The page above is in: the row that was first goes back to the top, once the update that added the page is laid out.
    .onChange(of: entries.first?.id) { _, _ in
      guard let k = keep else { return }
      keep = nil
      proxy.scrollTo(k, anchor: .top)
      DispatchQueue.main.async { proxy.scrollTo(k, anchor: .top) }   // again after a scroll event being handled now
    }
    }
  }
  static let footId = "capcomd.thread.foot"
  private func scrollToFoot(_ proxy: ScrollViewProxy) {
    proxy.scrollTo(Self.footId, anchor: .bottom)
    DispatchQueue.main.async { proxy.scrollTo(Self.footId, anchor: .bottom) }
  }

  static func bottomMargin(_ r: ThreadRow) -> CGFloat {
    switch r {
    case .entry(.item(let i, _)): ThreadItemRow.bottomMargin(i)
    case .entry(.event): Theme.Content.proseBottom
    case .tools, .thinking: Theme.Rows.bottom
    }
  }

  private func loadEarlier() {
    guard keep == nil, !thread.loadingEarlier, let first = thread.rows.first?.id else { return }
    keep = first
    Task {
      await model.loadEarlier(agentId: agentId)
      if thread.rows.first?.id == first { keep = nil }   // nothing came (it failed): nothing to put back
    }
  }
}

/// A cold reel column reads no thread: what it knows of its agent (getting ready, waking, waiting) it still shows, at
/// its top.
struct ColdTail: View {
  let agentId: String
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ThreadTail(agentId: agentId, compact: true)
      Spacer(minLength: 0)
    }
    .padding(Theme.Desk.bodyPadding)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

/// The thread's bottom anchor. In the reel: every role (where it starts, how it follows new rows, where a short thread
/// sits). In the pane (`placesItself`), which scrolls to its foot itself, the anchor keeps the foot in view as rows arrive
/// and sits a short thread at the bottom, but no longer sets where it starts.
struct ThreadAnchor: ViewModifier {
  let placesItself: Bool
  func body(content: Content) -> some View {
    if placesItself {
      content.defaultScrollAnchor(.bottom, for: .alignment).defaultScrollAnchor(.bottom, for: .sizeChanges)
    } else {
      content.defaultScrollAnchor(.bottom)
    }
  }
}

/// The top of a thread read newest first: older messages load as it scrolls into view.
struct EarlierRow: View {
  let loading: Bool
  var body: some View {
    HStack(spacing: 6) {
      if loading { ProgressView().controlSize(.mini) }
      Text(verbatim: loading ? "Loading earlier messages…" : "Earlier messages").font(Theme.Desk.meta).foregroundStyle(Theme.Desk.tertiary)
    }
    .frame(maxWidth: .infinity, minHeight: 28)
    .accessibilityElement(children: .combine)
  }
}

/// A steer on its way: Retry and Discard when it didn't go through.
struct ColumnSteer: View {
  @Environment(DeskModel.self) private var model
  let runId: String
  let agentId: String
  let steer: PendingSteer
  var body: some View {
    SteerBubble(runId: runId, text: steer.body, state: steer.state,
                onRetry: { model.retrySteer(agentId: agentId, steer) }, onDiscard: { model.discardSteer(agentId: agentId, id: steer.id) })
  }
}

struct EntryRow: View, Equatable {
  let runId: String
  let agentId: String
  let entry: ThreadRow
  let above: CGFloat
  /// In the opened pane (a test tells its rows from the reel's by name).
  var inPane = false
  /// The reading column when the thread is wider than it (an expanded pane: 800 pt in 1060); nil everywhere else.
  var proseWidth: CGFloat? = nil
  var body: some View {
    switch entry {
    case .entry(.item(let i, let next)): ThreadItemRow(runId: runId, agentId: agentId, item: i, next: next, above: above, proseWidth: proseWidth)
    case .entry(.event(let ev)): EventEntry(runId: runId, agentId: agentId, item: ev, proseWidth: proseWidth)
    case .tools(let run): ToolGroupRow(run: run, proseWidth: proseWidth)
    case .thinking(let run): ThinkingRunRow(runId: runId, agentId: agentId, run: run).modifier(ProseColumn(proseWidth))
    }
  }
}

/// A lifecycle event in the thread, kept to the reading column when the thread is wider (an expanded pane).
struct EventEntry: View {
  let runId: String
  let agentId: String
  let item: ThreadItem
  let proseWidth: CGFloat?
  var body: some View {
    if case .question(let line) = item.kind {
      QuestionLineRow(runId: runId, agentId: agentId, line: line, proseWidth: proseWidth)
    } else if case .proposal(let line) = item.kind {
      ProposalLineRow(runId: runId, agentId: agentId, line: line, proseWidth: proseWidth)
    } else {
      ThreadItemView(runId: runId, agentId: agentId, item: item).padding(.bottom, Theme.Content.proseBottom).modifier(ProseColumn(proseWidth))
    }
  }
}

/// The column's message box: plain text to this agent. The draft is the field's own state; nothing else re-renders
/// while you type.
struct ColumnComposer: View {
  @Environment(DeskModel.self) private var model
  @Environment(\.deskPane) private var inPane
  /// Expanded, the box sits at the reading column's width, centred (RexExpanded).
  @Environment(\.paneState) private var pane
  let agentId: String
  let name: String
  @State private var draft = ""
  @FocusState private var focused: Bool
  /// The opened pane has Home's composer card (PaneComposer); a reel column keeps its one-line box.
  @ViewBuilder var body: some View {
    if inPane { PaneComposer(agentId: agentId, name: name) } else { compact }
  }
  private var compact: some View {
    return HStack(spacing: 8) {
      TextField(model.agent(agentId)?.question != nil ? "Answer \(name)…" : "Tell \(name)…", text: $draft, axis: .vertical)
        .textFieldStyle(.plain).font(.system(size: 13)).lineLimit(1...5)
        .focused($focused)
        .onSubmit(send).messageReturnKey()
        // Typing here focuses this column, and no decision takes this field's Return.
        .onChange(of: focused) { _, f in model.typing(in: agentId, f) }
        // Message the planner… (⌘L).
        .task(id: model.agent(agentId)?.boxFocus ?? 0) { if model.nav.sidebarOpen == inPane, model.takeBoxFocus(agentId) { focused = true } }
      if !draft.isEmpty {
        Button(action: send) {
          Image(systemName: "arrow.up").font(.system(size: 11, weight: .bold)).foregroundStyle(Color(white: 0.11))
            .frame(width: 24, height: 24).background(Circle().fill(Theme.Desk.text))
        }
        .buttonStyle(PressableStyle()).accessibilityLabel("Send")
      }
    }
    .padding(.leading, 12).padding(.trailing, 8).padding(.vertical, 8)
    .frame(minHeight: Theme.Desk.composerHeight)
    .background(RoundedRectangle(cornerRadius: Theme.Desk.composerRadius, style: .continuous).fill(Theme.Desk.composerFill))
    // In a pane the box keeps to the thread's column, centred under it: the reading column expanded, else the pane's.
    .frame(maxWidth: inPane ? (pane?.expanded == true ? PaneMetrics.reading : Theme.Desk.paneReading) : .infinity)
    .padding([.horizontal, .bottom], inPane && pane?.expanded == true ? 20 : 12)
    .frame(maxWidth: .infinity)
  }
  private func send() {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return }
    model.steer(agentId: agentId, body: text); draft = ""
  }
}

/// The decision an agent waits on, docked at its column's foot: the question, then View diff · Deny · Approve ↩.
/// Return approves only while its column has focus (SPEC §4): with asks in several columns, or focus elsewhere, a
/// Return must not approve one you aren't looking at, nor while a text field takes Return (a rename field, a column's
/// message box, the new project column, the menu or the palette: `DeskModel.returnApproves`). Esc is never bound.
struct DecisionBar: View {
  @Environment(DeskModel.self) private var model
  @Environment(\.deskPane) private var inPane
  /// The bar's reel: Return belongs to the reel in front (the project reel stays built, hidden, under the Needs you
  /// reel, and may show the same agent's ask).
  @Environment(\.needsReel) private var inNeeds
  /// Expanded (RexExpanded `.xdock`): the bar at the reading column's width, 12 pt corners, the amber ring, 20 pt above
  /// the window's foot; the pane itself then has no ring.
  @Environment(\.paneState) private var pane
  let approval: PendingApproval
  let focused: Bool
  var body: some View {
    let docked = inPane && pane?.expanded == true
    let busy = approval.decision != .idle
    return VStack(alignment: .leading, spacing: 8) {
      Text(verbatim: approval.question.plain).font(Theme.Desk.question).foregroundStyle(Theme.Desk.text)
        .fixedSize(horizontal: false, vertical: true)
      // A merge's files, as Home's card says them ("3 files, +73 −5"), then its branches.
      if let d = approval.diff {
        Text(verbatim: "\(d.total) \(d.total == 1 ? "file" : "files"), +\(d.added) −\(d.removed)").font(.system(size: 12.5)).foregroundStyle(Theme.Desk.secondary)
      }
      if let b = approval.branchLine { Text(verbatim: b).font(Theme.Desk.mono).foregroundStyle(Theme.Desk.secondary) }
      HStack(spacing: 8) {
        Spacer(minLength: 0)
        Button("Deny") { model.decide(approval.id, .deny) }
          .buttonStyle(DeskButton(kind: .outline))
        Button { model.decide(approval.id, .approve) } label: {
          HStack(spacing: 6) { Text("Approve"); Text("↩").font(.system(size: 10.5, weight: .semibold)).padding(.horizontal, 4).background(RoundedRectangle(cornerRadius: 4).fill(Color.black.opacity(0.12))) }
        }
        .buttonStyle(DeskButton(kind: .primary))
        // Return belongs to the surface in front: the Needs you reel, else the opened pane, else the reel.
        .keyboardShortcut(focused && model.returnApproves && (model.needs.isOpen ? inNeeds : !inNeeds && model.nav.sidebarOpen == inPane) ? .defaultAction : nil)
      }
      .disabled(busy).opacity(busy ? 0.5 : 1)
    }
    .padding(.horizontal, docked ? 20 : 14).padding(.vertical, docked ? 16 : 12)
    .frame(maxWidth: docked ? PaneMetrics.reading : .infinity, alignment: .leading)
    .background(docked ? PaneMetrics.dockFill : Theme.Desk.decisionFill)
    .clipShape(RoundedRectangle(cornerRadius: docked ? PaneMetrics.dockRadius : 0, style: .continuous))
    .overlay { if docked { RoundedRectangle(cornerRadius: PaneMetrics.dockRadius, style: .continuous).strokeBorder(Theme.Desk.askStroke, lineWidth: 1) } }
    .padding(.bottom, docked ? 20 : 0)
    .frame(maxWidth: .infinity)
  }
}

/// The two button looks the window uses: the inverted Approve and the outlined secondary (menu bar's Theme.Ask).
struct DeskButton: ButtonStyle {
  enum Kind { case primary, outline }
  let kind: Kind
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.system(size: 12.5, weight: kind == .primary ? .semibold : .medium))
      .foregroundStyle(kind == .primary ? Color(red: 0x1D / 255, green: 0x1D / 255, blue: 0x1F / 255) : Theme.Desk.text)
      .padding(.horizontal, 12).frame(minWidth: kind == .primary ? 104 : 0).frame(height: 28)
      .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(kind == .primary ? Theme.Desk.text : .clear))
      .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(kind == .primary ? .clear : Color.white.opacity(0.2), lineWidth: 0.5))
      .scaleEffect(configuration.isPressed ? 0.97 : 1)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}
#endif
