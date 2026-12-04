#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit

/// An invisible AppKit view over the Back and Forward capsule: the left half is Back, the right half Forward. It takes the click
/// (never a window drag) and calls the same actions as the SwiftUI buttons under it, which stay for VoiceOver and the drawing.
///
/// Why it exists: the page's scroll view is an AppKit view that SwiftUI stretches up under the toolbar, to the top of the window,
/// so it is the view AppKit's hit-testing finds at the buttons, and a click never reached them (an accessibility press did, which
/// is why the buttons looked fine). A view drawn after the page, like this one, is found first. `e2e/desktop/tests/settings-back.e2e.ts`
/// asks which view a click at the button lands on.
struct NavClickPad: NSViewRepresentable {
  let back: () -> Void
  let forward: () -> Void
  func makeNSView(context: Context) -> Pad { Pad() }
  func updateNSView(_ v: Pad, context: Context) { v.back = back; v.forward = forward }

  final class Pad: NSView {
    var back: () -> Void = {}
    var forward: () -> Void = {}
    private var pressed: Int?   // 0 Back, 1 Forward
    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    private func half(_ p: NSPoint) -> Int? { bounds.contains(p) ? (p.x < bounds.width / 2 ? 0 : 1) : nil }
    override func hitTest(_ point: NSPoint) -> NSView? { half(convert(point, from: superview)) == nil ? nil : self }
    override func mouseDown(with e: NSEvent) { pressed = half(convert(e.locationInWindow, from: nil)) }
    override func mouseUp(with e: NSEvent) {
      defer { pressed = nil }
      guard let p = pressed, half(convert(e.locationInWindow, from: nil)) == p else { return }
      if p == 0 { back() } else { forward() }
    }
  }
}
#endif
