import XCTest
@testable import CapcomdStore
#if canImport(SwiftUI) && os(macOS)
import AppKit
import CoreGraphics
@testable import CapcomdUI

/// `-capcomd.backdrop YES`, the e2e harness's test copy: behind everything, never activated. Without the flag every
/// answer is the one the app always gave.
@MainActor
final class BackdropModeTests: XCTestCase {
  func testTheFlagIsAUserDefaultsKeyAndAbsentMeansOff() throws {
    let d = try XCTUnwrap(UserDefaults(suiteName: "capcomd.backdrop.tests.\(getpid())"))
    defer { d.removePersistentDomain(forName: "capcomd.backdrop.tests.\(getpid())") }
    XCTAssertEqual(BackdropMode.key, "capcomd.backdrop")
    XCTAssertFalse(BackdropMode.enabled(in: d))
    d.set("YES", forKey: BackdropMode.key)            // what a `-capcomd.backdrop YES` launch argument reads as
    XCTAssertTrue(BackdropMode.enabled(in: d))
    d.set("NO", forKey: BackdropMode.key)
    XCTAssertFalse(BackdropMode.enabled(in: d))
  }

  /// This process was not launched with the flag: the call sites do what they always did.
  func testWithoutTheFlagNothingChanges() {
    XCTAssertFalse(BackdropMode.isOn)
    XCTAssertEqual(Presence.beforeOpenPanel(regular: true, active: false), OpenPanelSteps(becomeRegular: false, activate: true, orderFront: true))
    let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 10, height: 10), styleMask: [.titled], backing: .buffered, defer: true)
    BackdropMode.lower(w)
    XCTAssertEqual(w.level, .normal)
    let p = NSOpenPanel()
    BackdropMode.lowerPanel(p, normal: NSWindow.Level(NSWindow.Level.popUpMenu.rawValue + 1))
    XCTAssertEqual(p.level.rawValue, NSWindow.Level.popUpMenu.rawValue + 1)
  }

  /// With the flag: the panel is never ordered to the front or activated for (the app still becomes regular, so its windows
  /// stay in the accessibility tree), and windows sit one level under a normal window.
  func testWithTheFlagTheAppStaysBehindEverything() {
    XCTAssertEqual(Presence.beforeOpenPanel(regular: true, active: false, backdrop: true), OpenPanelSteps(becomeRegular: false, activate: false, orderFront: false))
    XCTAssertEqual(Presence.beforeOpenPanel(regular: false, active: false, backdrop: true), OpenPanelSteps(becomeRegular: true, activate: false, orderFront: false))
    XCTAssertEqual(BackdropMode.level.rawValue, NSWindow.Level.normal.rawValue - 1)       // under every normal window...
    XCTAssertGreaterThan(BackdropMode.level.rawValue, Int(CGWindowLevelForKey(.desktopIconWindow)))   // ...but not a desktop element, which a screenshot can't find
  }
}
#endif
