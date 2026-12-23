#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdStore
import CapcomdUI

/// Accounts: one row per AI (its logins summed up in one line, one button, the places behind a "Places" disclosure),
/// and the Cloud card (boxd: Connect boxd, ConnectBoxd.dc.html; the key row that opens Terminal on a daemon that can't
/// connect it). An AI that isn't logged in anywhere gets the prominent Log In…, as does the login new runs need.
struct AccountsPage: View {
  @Environment(SettingsModel.self) private var model

  var body: some View {
    let live = model.connection.live
    let rows = model.loginRows
    SPage {
      PreviewAccountNotice()
      ForEach(model.accountProviders, id: \.self) { provider in
        let mine = rows.filter { $0.provider == provider }
        if !mine.isEmpty {
          let waiting = mine.lazy.compactMap { model.handOffs.waiting(HandOffKey.login($0)) }.first
          SGroup(id: "accounts.\(provider)") {
            ProviderAccountCard(summary: AccountSummary(provider: provider, rows: mine, descriptors: model.sandboxDescriptors, preferred: model.defaultPlace?.name))
          } foot: {
            if let waiting { OpenedFoot(command: waiting.command) }
          }
          .disabled(!live)
        }
      }

      SGroup(model.boxdConnectSupported ? "Cloud" : "boxd", id: "accounts.boxd") {
        if model.boxdConnectSupported { BoxdConnectCard() } else { boxdKeyRow }
      } foot: {
        if !model.boxdConnectSupported, let w = model.handOffs.waiting(HandOffKey.boxdKey) { OpenedFoot(command: w.command) }
        SFoot(verbatim: "Log In… opens Terminal with the command ready. Each place keeps its own login.")
        if model.store.logins == .unavailable(.unsupported), rows.contains(where: { $0.state == .unknown }) {
          SFoot(verbatim: "Update capcomd to see every login here.")
        }
        if !live { SFoot(verbatim: "Shown when capcomd is running.") }
      }
      .disabled(!live)
    }
  }

  @ViewBuilder private var boxdKeyRow: some View {
    let state = model.boxdKey
    let waiting = model.handOffs.waiting(HandOffKey.boxdKey) != nil
    let setUp = { _ = model.handOff(HandOffKey.boxdKey, command: SettingsRows.boxdKeyCommand, baseline: "\(state)") }
    SRow("API key") {
      if waiting {
        WaitingValue()
        Button("Show Terminal") { TerminalLauncher.showTerminal() }
      } else {
        switch state {
        case .saved:
          StatusValue(.ok, "Saved in your keychain")
          Button("Change…") { setUp() }.accessibilityHint("Opens Terminal to change the boxd API key.")
        case .notSet:
          StatusValue(.empty, "Not set")
          Button("Set Up…") { setUp() }.prominent().accessibilityHint("Opens Terminal to set the boxd API key.")
        case .unknown:
          StatusValue(.empty, "Unknown")
          Button("Set Up…") { setUp() }.accessibilityHint("Opens Terminal to set the boxd API key.")
        }
      }
    }
  }
}

/// One AI: its mark and name over the one summary line, its one button, and "Places N" (closed until asked for).
struct ProviderAccountCard: View {
  @Environment(SettingsModel.self) private var model
  let summary: AccountSummary
  @State private var open = false
  /// The groups whose "and N more…" was pressed.
  @State private var expanded: Set<String> = []

  /// The disclosure's tallest; past it the places scroll.
  static let placesMax: CGFloat = 300
  static let placeRow: CGFloat = 44, groupHeading: CGFloat = 24, moreRow: CGFloat = 28

  var body: some View {
    let ai = PlaceNames.provider(summary.provider)
    let waiting = summary.places.contains { model.handOffs.waiting(HandOffKey.login($0.row)) != nil }
    // One login at a time: the others' buttons wait while Terminal has one.
    let busy = model.handOffs.open.keys.contains { $0.hasPrefix("login-") }

    HStack(spacing: ST.valueGap) {
      ProviderHeaderMark(provider: summary.provider)
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: ai).font(ST.label.weight(.medium)).foregroundStyle(ST.t1).lineLimit(1).truncationMode(.tail).help(ai)
        Text(verbatim: summary.line).font(ST.sub).foregroundStyle(ST.t3).lineLimit(1).truncationMode(.tail).help(summary.line)
          .accessibilityIdentifier("accounts-summary-\(summary.provider)")
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: ST.valueGap) {
        if waiting {
          WaitingValue(text: "Waiting for the login…")
          Button("Show Terminal") { TerminalLauncher.showTerminal() }
        } else if let action = summary.primary {
          let place = summary.places.first { $0.id == action.row.id }?.name ?? action.row.sandbox
          let button = LoginButton(action: action, ai: ai, place: place).disabled(busy)
          if action.prominent || model.neededLogin?.id == action.row.id { button.prominent() } else { button }
        }
      }
      .font(ST.value).fixedSize(horizontal: true, vertical: false)
    }
    .padding(.vertical, ST.rowPadV).padding(.horizontal, ST.rowPadH)
    .frame(minHeight: ST.rowMin)
    .accessibilityElement(children: .contain)

    SSep()
    Button { open.toggle() } label: {
      HStack(spacing: 5) {
        Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold)).rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
        Text(verbatim: "Places \(summary.placeCount)").font(.system(size: 12))
        Spacer(minLength: 0)
      }
      .foregroundStyle(ST.t2)
      .padding(.horizontal, ST.rowPadH).frame(height: 30)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Places for \(ai), \(summary.placeCount)")
    .accessibilityValue(open ? "Open" : "Closed")
    .accessibilityHint(open ? "Hides the places." : "Shows each place and its login.")
    .accessibilityIdentifier("accounts-places-\(summary.provider)")

    if open {
      SSep()
      if height > Self.placesMax {
        ScrollView { places(ai: ai, busy: busy) }.frame(height: Self.placesMax)
      } else {
        places(ai: ai, busy: busy)
      }
    }
  }

  /// What the open disclosure would measure, to know when it must scroll.
  private var height: CGFloat {
    var h: CGFloat = 0
    for g in summary.groups {
      let on = expanded.contains(g.id)
      h += g.title == nil ? 0 : Self.groupHeading
      h += CGFloat(g.visible(expanded: on).count) * Self.placeRow
      h += !on && g.more > 0 ? Self.moreRow : 0
    }
    return h
  }

  @ViewBuilder private func places(ai: String, busy: Bool) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(summary.groups) { group in
        let on = expanded.contains(group.id)
        if let title = group.title {
          Text(verbatim: "\(title) · \(group.places.count)").font(ST.sub.weight(.medium)).foregroundStyle(ST.t3)
            .padding(.horizontal, ST.rowPadH).frame(height: Self.groupHeading, alignment: .bottomLeading)
            .accessibilityAddTraits(.isHeader)
        }
        ForEach(group.visible(expanded: on)) { place in
          AccountPlaceRow(place: place, ai: ai, busy: busy)
        }
        if !on, let more = group.moreLabel {
          Button(more) { expanded.insert(group.id) }
            .buttonStyle(.link).font(ST.sub)
            .padding(.horizontal, ST.rowPadH).frame(height: Self.moreRow)
            .accessibilityLabel("Show \(group.more) more \(group.title ?? "places") for \(ai)")
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// One place under an AI: its name, its login on the line below, and its own small button (none on this Mac).
struct AccountPlaceRow: View {
  @Environment(SettingsModel.self) private var model
  let place: AccountSummary.Place
  let ai: String
  let busy: Bool

  var body: some View {
    let waiting = model.handOffs.waiting(HandOffKey.login(place.row)) != nil
    HStack(spacing: ST.valueGap) {
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: place.name).font(ST.label).foregroundStyle(ST.t1).lineLimit(1).truncationMode(.tail).help(place.name)
        HStack(spacing: 5) {
          StatusDot(kind: place.isReady ? .ok : .empty, side: 6)
          Text(verbatim: place.detail.map { "\(place.status) · \($0)" } ?? place.status)
            .font(ST.sub).foregroundStyle(ST.t3).lineLimit(1).truncationMode(.tail)
        }
        .help(place.help ?? place.status)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Group {
        if waiting {
          WaitingValue()
        } else if let action = place.action {
          LoginButton(action: action, ai: ai, place: place.name).controlSize(.small).disabled(busy)
        }
      }
      .font(ST.value).fixedSize(horizontal: true, vertical: false)
    }
    .padding(.leading, ST.rowPadH + 14).padding(.trailing, ST.rowPadH)
    .frame(height: ProviderAccountCard.placeRow)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("\(ai) on \(place.name)")
  }
}

/// Log In… / Log In Again…: hands the place's login command to Terminal and waits for the row to change.
struct LoginButton: View {
  @Environment(SettingsModel.self) private var model
  let action: AccountSummary.Action
  let ai: String
  let place: String

  var body: some View {
    Button(action.title) {
      model.handOff(HandOffKey.login(action.row), command: action.row.command, baseline: action.row.fingerprint)
    }
    .accessibilityLabel(action.kind == .logInAgain ? "Log in to \(ai) on \(place) again" : "Log in to \(ai) on \(place)")
    .accessibilityHint("Opens Terminal to log in.")
  }
}
#endif
