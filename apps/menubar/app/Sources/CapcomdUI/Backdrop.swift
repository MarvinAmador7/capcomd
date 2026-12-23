#if canImport(SwiftUI) && os(macOS)
import AppKit
import SwiftUI
import CoreGraphics
import CapcomdStore

// The AppKit half of BackdropMode (CapcomdStore/Backdrop.swift): what the call sites that bring a window forward do
// instead when the app is launched `-capcomd.backdrop YES` (the e2e harness's test copy). Without the flag each of these is
// exactly the call it replaced.

/// The harness copy uses its own HOME and daemon. Terminal login commands still run in the user's shell.
package struct PreviewAccountNotice: View {
  package init() {}
  package var body: some View {
    if Bundle.main.bundleIdentifier == "dev.capcomd.app.e2e" {
      Label("Preview uses test accounts. Terminal logins apply to the regular app.", systemImage: "info.circle")
        .font(.callout).foregroundStyle(.secondary)
    }
  }
}

package extension BackdropMode {
  /// One below a normal window's level: under every other app's windows (they are all at `.normal` or above), yet not a
  /// desktop element: the desktop's own levels (`desktopIconWindow` and below) are left out of the on-screen window list, and
  /// the e2e engine then can't screenshot the window ("window N is not on screen").
  static var level: NSWindow.Level { NSWindow.Level(rawValue: NSWindow.Level.normal.rawValue - 1) }

  /// Puts `w` behind every other app's windows, only when the flag is on (a window the app made, however it was made).
  @MainActor static func lower(_ w: NSWindow) {
    guard isOn, w.level != level else { return }
    w.level = level
  }

  /// `NSApp.activate()`, never under the flag.
  @MainActor static func activate() { if !isOn { NSApp.activate() } }

  /// `makeKeyAndOrderFront` (and `orderFrontRegardless`): under the flag the window goes on screen behind every other app's windows,
  /// behind everything, and takes no key.
  @MainActor static func bringForward(_ w: NSWindow, regardless: Bool = false) {
    if isOn { lower(w); w.orderBack(nil); return }
    w.makeKeyAndOrderFront(nil)
    if regardless { w.orderFrontRegardless() }
  }

  /// An Open panel's level: `normal` (what it had) without the flag.
  @MainActor static func lowerPanel(_ p: NSOpenPanel, normal: NSWindow.Level? = nil) {
    if isOn { p.level = level } else if let normal { p.level = normal }
  }
}
#endif
