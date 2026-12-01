#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import CapcomdStore
import CapcomdUI

/// The composer's Local / Cloud switch (CapcomdUI/ComposerToolRow.swift) on the window's store: Home's composer and the
/// Team launcher show it. A pick lands in the store (`placeSwitchAction`); a Cloud that isn't set up opens Settings on
/// the boxd card, and once the key is saved the store picks Cloud and the app brings Home back (App.swift).
struct DeskPlaceSwitch: View {
  @Environment(\.openSettings) private var openSettings
  /// Set inside the opened layer's own hosting views, where the scene's action isn't.
  @Environment(\.deskOpenSettings) private var deskOpenSettings
  /// What the switch shows: read by the composer, so its redraws reach the switch.
  let state: PlaceSwitch
  let store: CapcomdStore
  /// The pick landed: the composer redraws what it shows for the place.
  let picked: () -> Void

  var body: some View {
    ComposerPlaceSwitch(state) { action in
      if store.placeSwitchAction(action, from: .home) {
        if let deskOpenSettings { deskOpenSettings.open() } else { openSettings() }
      }
      picked()
    }
  }
}
#endif
