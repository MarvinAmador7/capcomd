#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdStore
import CapcomdUI

/// Settings > Accounts > Cloud when the daemon can connect boxd (ConnectBoxd.dc.html, the board's nine states). What each
/// state shows is `BoxdCard` (CapcomdStore, tested); this draws it with the system's controls: Button (the primary one in
/// the accent colour), Picker, ProgressView and SecureField. The first row says what boxd is doing, the second holds
/// the buttons.
struct BoxdConnectCard: View {
  @Environment(SettingsModel.self) private var model
  @State private var key = ""
  @FocusState private var focus: Field?
  private enum Field { case primary, key }

  var body: some View {
    let card = model.boxdCard
    Group {
      firstRow(card)
      if card.keyField || !card.buttons.isEmpty || !card.links.isEmpty || card.stage == .chooseOrg {
        SSep()
        secondRow(card)
      }
    }
    .onAppear {
      model.boxdCardVisible(true)
      if model.ringed == "accounts.boxd" { focusPrimary() }
    }
    .onDisappear { model.boxdCardVisible(false) }
    // The Cloud click lands here: the card is ringed, and the Connect button is the control that has the focus.
    .onChange(of: model.ringed) { _, card in if card == "accounts.boxd" { focusPrimary() } }
    .onChange(of: card.stage) { _, stage in
      if stage != .haveKey { key = "" }
      if stage == .haveKey { focus = .key }
    }
  }

  private func focusPrimary() {
    Task { try? await Task.sleep(for: .milliseconds(200)); focus = .primary }
  }

  // MARK: rows

  private func firstRow(_ card: BoxdCard) -> some View {
    SRow(minHeight: ST.rowMin) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        if card.busy { ProgressView().controlSize(.mini).accessibilityHidden(true).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 } }
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: card.title).font(ST.label).foregroundStyle(ST.t1)
          if let d = card.detail {
            Text(verbatim: d).font(ST.sub)
              .foregroundStyle(card.detailIsProblem ? ST.bad : ST.t3)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }
    } value: {
      if let s = card.status { StatusValue(s.tone.dot, s.text) }
      if let t = card.trailing { button(t, in: card) }
    }
  }

  @ViewBuilder private func secondRow(_ card: BoxdCard) -> some View {
    HStack(spacing: 8) {
      if card.stage == .chooseOrg { orgPicker(card) }
      if card.keyField {
        SecureField("Paste your key", text: $key)
          .textFieldStyle(.roundedBorder).labelsHidden()
          .focused($focus, equals: .key)
          .onSubmit { save(card) }
          .disabled(card.sending)
          .accessibilityLabel("boxd API key")
        ForEach(card.buttons) { b in
          if b.action == .saveKey { button(b, in: card, disabled: trimmed.isEmpty) } else { button(b, in: card) }
        }
      } else {
        ForEach(card.buttons) { button($0, in: card) }
        ForEach(card.links) { l in
          Button(l.title) { run(l.action) }.buttonStyle(.link).disabled(card.sending).padding(.leading, 4)
        }
      }
      Spacer(minLength: 0)
    }
    .font(ST.label)
    .padding(.vertical, ST.rowPadV).padding(.horizontal, ST.rowPadH)
    .frame(minHeight: ST.rowMin)
  }

  private func orgPicker(_ card: BoxdCard) -> some View {
    Picker("boxd org", selection: Binding(get: { card.org ?? "" }, set: { model.pickBoxdOrg($0) })) {
      ForEach(card.orgs) { Text(verbatim: $0.name).tag($0.id) }
    }
    .pickerStyle(.menu).labelsHidden()
    .frame(minWidth: 180, alignment: .leading)
    .disabled(card.sending)
  }

  /// A system button; the card's one primary action takes the accent and, first on the card, the focus.
  @ViewBuilder private func button(_ c: BoxdCard.Control, in card: BoxdCard, disabled: Bool = false) -> some View {
    let b = Button(c.title) { run(c.action) }.disabled(disabled || card.sending)
    if c.prominent { b.prominent().focused($focus, equals: .primary) } else { b }
  }

  // MARK: what a click does

  private var trimmed: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }

  private func save(_ card: BoxdCard) { if !trimmed.isEmpty, !card.sending { model.boxdAction(.saveKey, key: trimmed) } }

  private func run(_ action: BoxdCard.Action) {
    switch action {
    case .saveKey: model.boxdAction(.saveKey, key: trimmed)
    // The daemon opened the sign-in page; when it says where, open it again here, else ask it to.
    case .openAgain: if let url = model.boxdSignInURL { NSWorkspace.shared.open(url) } else { model.boxdAction(.openAgain) }
    default: model.boxdAction(action)
    }
  }
}
#endif
