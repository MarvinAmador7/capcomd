import Foundation

/// Test-only: `-capcomd.backdrop YES` (a UserDefaults key, like `capcomd.socketPath`) runs the app BEHIND everything. The
/// e2e harness launches its copy of the app in the background and drives it through the accessibility tree, but the app
/// brings itself forward (it activates, orders its windows to the front), which covers whatever the person at that Mac is
/// doing. With the flag on, the app never activates and never orders a window to the front, and each window it makes sits
/// behind every other app's windows (`BackdropMode.place`, CapcomdUI), so no other app's window is ever covered; the activation
/// policy stays regular, so the windows are still in the accessibility tree.
///
/// Read once, here; every call site that would bring a window forward asks this. Absent (every normal launch), nothing
/// changes: the answers below are the ones the app always gave.
public enum BackdropMode {
  public static let key = "capcomd.backdrop"
  /// Whether `defaults` asks for it (a launch argument `-capcomd.backdrop YES` reads as true).
  public static func enabled(in defaults: UserDefaults) -> Bool { defaults.bool(forKey: key) }
  /// This process, read once.
  public static let isOn: Bool = enabled(in: .standard)
}
