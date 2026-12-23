#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdStore

// The composer's inline project setup (design/setup/InlineSetup, InlineAttention, InlinePublish; setup-spec.md): a
// picked folder that isn't a set-up capcomd project swaps the composer's tool row for its next steps, inside the composer
// card. ProjectSetupFlow (CapcomdStore) decides what shows; these views draw its SetupScreen. Shared by the menu bar's
// composer and the desktop's new project column, which say what Choose Another Folder…, Cancel and Log In… do.

/// The next steps under the goal (`.next`): a hairline across the card, the orange dot and what's needed, the rows or a
/// callout, then the buttons.
package struct InlineSetupSection: View {
  @State private var refreshRequest = 0
  @State private var refreshing = false
  let screen: SetupScreen
  /// The setup the rows edit.
  let flow: ProjectSetupFlow
  /// Return presses the primary (off while the goal field has focus: it sends Return through its own submit).
  var defaultKey = true
  /// The card's side padding: the hairline runs its whole width.
  var cardInset = Theme.Composer2.padding.leading
  /// The primary was pressed (the composer runs it: Set Up and Start needs its goal).
  let onPrimary: (SetupAction) -> Void
  /// Choose Another Folder…, Cancel, and Log In… (the GitHub CLI's login, in Terminal).
  let onChooseAnother: () -> Void
  let onCancel: () -> Void
  let onLogIn: () -> Void
  package init(screen: SetupScreen, flow: ProjectSetupFlow, defaultKey: Bool = true, cardInset: CGFloat = Theme.Composer2.padding.leading,
               onPrimary: @escaping (SetupAction) -> Void, onChooseAnother: @escaping () -> Void, onCancel: @escaping () -> Void, onLogIn: @escaping () -> Void) {
    self.screen = screen; self.flow = flow; self.defaultKey = defaultKey; self.cardInset = cardInset; self.onPrimary = onPrimary
    self.onChooseAnother = onChooseAnother; self.onCancel = onCancel; self.onLogIn = onLogIn
  }

  package var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: Theme.Setup.headerGap) {
        SetupDot()
        Text(verbatim: screen.header).font(Theme.Setup.headerFont).foregroundStyle(Theme.Setup.headerText).lineLimit(2)
      }
      .padding(.horizontal, Theme.Setup.inset)
      .accessibilityElement(children: .combine)
      if !screen.rows.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(screen.rows.enumerated()), id: \.element.id) { n, item in
            SetupRowView(item: item, flow: flow, onLogIn: onLogIn)
              .overlay(alignment: .top) { if n > 0 { Rectangle().fill(Theme.Setup.rowDivider).frame(height: 0.5) } }
          }
        }
        .padding(.top, Theme.Setup.rowsTop)
        .opacity(screen.locked ? Theme.Setup.lockedOpacity : 1).disabled(screen.locked)
      }
      if let callout = screen.callout {
        SetupCallout(spans: callout).padding(.top, Theme.Setup.calloutTop).padding(.horizontal, Theme.Setup.inset)
      }
      if let notice = screen.notice {
        SetupNoteView(note: notice, onLogIn: onLogIn).padding(.top, Theme.Setup.calloutTop).padding(.bottom, -Theme.Setup.noteBottom)
      }
      HStack(spacing: Theme.Setup.actionGap) {
        if screen.chooseAnother { Button("Choose Another Folder…") { onChooseAnother() }.buttonStyle(.bordered) }
        if screen.phase == .form || screen.phase == .publish {
          Button { refreshRequest &+= 1 } label: {
            if refreshing { ProgressView().controlSize(.small) }
            else { Image(systemName: "arrow.clockwise") }
          }
          .buttonStyle(.borderless)
          .accessibilityLabel("Refresh logins")
          .help("Check GitHub and agent logins again")
          .disabled(refreshing || screen.primary?.busy == true)
        }
        Spacer(minLength: 0)
        if screen.cancel {
          Button("Cancel") { onCancel() }.buttonStyle(.bordered)
        }
        if let p = screen.primary {
          Button { onPrimary(p.action) } label: {
            HStack(spacing: Theme.Setup.spinnerGap) {
              if p.busy { ProgressView().controlSize(.small).accessibilityHidden(true) }
              Text(verbatim: p.title)
            }
          }
          .buttonStyle(.borderedProminent)
          .disabled(!p.enabled || p.busy)
          .keyboardShortcut(defaultKey ? .defaultAction : nil)
        }
      }
      .padding(.top, Theme.Setup.actionsTop)
    }
    .padding(.top, Theme.Setup.top)
    // Both the desktop and the menu bar can return from Terminal with this card still open.
    .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { _ in
      if !refreshing { refreshRequest &+= 1 }
    }
    .task(id: refreshRequest) {
      guard refreshRequest > 0, let path = flow.path else { return }
      refreshing = true
      await flow.refresh()
      refreshing = false
      guard flow.waitingForGitHub else { return }
      // One trailing check for a cached gh auth status. A new request or closing the card cancels it.
      do { try await Task.sleep(for: .seconds(31)) } catch { return }
      guard flow.path == path, flow.waitingForGitHub else { return }
      await flow.refresh()
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    // The hairline runs the card's whole width (`.next` margin 0 -12px).
    .overlay(alignment: .top) {
      Rectangle().fill(Theme.Setup.divider).frame(height: 0.5).padding(.horizontal, -cardInset)
    }
  }
}

/// The 7 pt orange dot: on the chip and before the header, "not set up".
package struct SetupDot: View {
  package init() {}
  package var body: some View {
    Circle().fill(Theme.Setup.orange).frame(width: Theme.Setup.dot, height: Theme.Setup.dot).accessibilityLabel("Not set up")
  }
}

/// A row (`.r`): its label in an 84 pt column, the value on the right; a note under it (`.rn`) when there is one.
package struct SetupRowView: View {
  let item: SetupRowItem
  let flow: ProjectSetupFlow
  let onLogIn: () -> Void
  package init(item: SetupRowItem, flow: ProjectSetupFlow, onLogIn: @escaping () -> Void) { self.item = item; self.flow = flow; self.onLogIn = onLogIn }
  package var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: Theme.Setup.rowGap) {
        Text(verbatim: label).font(Theme.Setup.labelFont).foregroundStyle(Theme.Setup.labelText)
          .frame(width: Theme.Setup.labelWidth, alignment: .leading)
        Spacer(minLength: 0)
        value
      }
      .padding(.vertical, Theme.Setup.rowPaddingV).padding(.horizontal, Theme.Setup.inset)
      .frame(minHeight: Theme.Setup.rowHeight)   // border-box: the 32 pt include the padding
      if let note = item.note { SetupNoteView(note: note, onLogIn: onLogIn) }
    }
  }

  private var label: String {
    switch item.row {
    case .repository: "Repository"; case .target: "Target branch"; case .mode: "Changes land as"; case .agents: "Agents"
    case .spendCap: "Spend cap"; case .account: "Account"; case .name: "Name"; case .visibility: "Visibility"
    }
  }

  @ViewBuilder private var value: some View {
    switch item.row {
    case .repository(let repo):
      HStack(spacing: Theme.Setup.valueGap) {
        SVGShape(path: ProviderMarks.github, viewBox: 24).frame(width: Theme.Setup.githubMark, height: Theme.Setup.githubMark).accessibilityHidden(true)
        Text(verbatim: repo).font(Theme.Setup.valueFont).lineLimit(1).truncationMode(.middle)
      }
      .foregroundStyle(Theme.Setup.valueText)
      .accessibilityElement(children: .combine).accessibilityLabel("Repository: \(repo)")
    case .target(let target, let choices):
      SetupPicker(selection: Binding(get: { target }, set: { flow.setTarget($0) }), accessibility: "Target branch: \(target)") {
        ForEach(choices.contains(target) ? choices : [target] + choices, id: \.self) { b in Text(verbatim: b).tag(b) }
      }
    case .mode(let mode, let target, let pullRequests):
      let title = mode == "pr" ? "Pull requests" : "Pushes to \(target)"
      SetupPicker(selection: Binding(get: { mode == "pr" ? "pr" : "direct" }, set: { flow.setMode($0) }), accessibility: "Changes land as: \(title)") {
        Text("Pull requests").tag("pr").disabled(!pullRequests)
        Text(verbatim: "Pushes to \(target)").tag("direct")
      }
    case .agents(let chips):
      HStack(spacing: Theme.Setup.valueGap) {
        ForEach(chips) { c in SetupAgentChipView(chip: c) { flow.toggleAgent(c.provider) } }
      }
    case .spendCap(let text, let valid):
      SetupField(prefix: "$", text: Binding(get: { text }, set: { flow.setBudget($0) }), width: Theme.Setup.capWidth,
                 error: !valid || item.note?.warn == true, accessibility: "Spend cap in US dollars")
    case .account(let owner, let accounts):
      let you = accounts.filter { !$0.isOrganization }, orgs = accounts.filter(\.isOrganization)
      HStack(spacing: Theme.Setup.valueGap) {
        SVGShape(path: ProviderMarks.github, viewBox: 24).frame(width: Theme.Setup.githubMark, height: Theme.Setup.githubMark)
          .foregroundStyle(Theme.Setup.valueText).accessibilityHidden(true)
        SetupPicker(selection: Binding(get: { owner }, set: { flow.setOwner($0) }), accessibility: "Account: \(owner)") {
          if !accounts.contains(where: { $0.login == owner }) { Text(verbatim: owner).tag(owner) }
          ForEach(you) { a in Text(verbatim: a.login).tag(a.login) }
          if !orgs.isEmpty {
            Divider()
            Section("Organizations") { ForEach(orgs) { a in Text(verbatim: a.login).tag(a.login) } }
          }
        }
      }
    case .name(let name, let valid):
      SetupField(text: Binding(get: { name }, set: { flow.setName($0) }), width: Theme.Setup.nameWidth,
                 error: !valid || item.note?.warn == true, accessibility: "Repository name")
    case .visibility(let v):
      let title = v == "public" ? "Public" : "Private"
      SetupPicker(selection: Binding(get: { v == "public" ? "public" : "private" }, set: { flow.setVisibility($0) }), accessibility: "Visibility: \(title)") {
        Text("Private").tag("private")
        Text("Public").tag("public")
      }
    }
  }
}

/// A line under a row (`.rn`), grey or orange, with Log In… for the GitHub CLI.
package struct SetupNoteView: View {
  let note: SetupNote
  let onLogIn: () -> Void
  package init(note: SetupNote, onLogIn: @escaping () -> Void) { self.note = note; self.onLogIn = onLogIn }
  package var body: some View {
    HStack(alignment: .center, spacing: Theme.Setup.noteGap) {
      Text(verbatim: note.text).font(Theme.Setup.noteFont).lineSpacing(Theme.Setup.noteLineSpacing)
        .foregroundStyle(note.warn ? Theme.Setup.orange : Theme.Setup.noteText)
        .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
      if note.logIn {
        Button("Log In…") { onLogIn() }.buttonStyle(.bordered).controlSize(.small)
          .help("Opens Terminal to log the GitHub CLI in (gh auth login)")
      }
    }
    .padding(.horizontal, Theme.Setup.inset).padding(.bottom, Theme.Setup.noteBottom)
  }
}

/// The callout (`.callout`): what's needed, in a sentence, with paths and commands in mono.
package struct SetupCallout: View {
  let spans: [SetupSpan]
  package init(spans: [SetupSpan]) { self.spans = spans }
  package var body: some View {
    spans.reduce(Text(verbatim: "")) { t, s in t + Text(verbatim: s.text).font(s.mono ? Theme.Setup.monoFont : Theme.Setup.calloutFont) }
      .foregroundStyle(Theme.Setup.calloutText).lineSpacing(Theme.Setup.calloutLineSpacing)
      .fixedSize(horizontal: false, vertical: true)
      .textSelection(.enabled)
  }
}

/// A value that edits in place (`.pop`): the system's pop-up button (a menu-style `Picker`), small to sit in a 32 pt row.
package struct SetupPicker<Value: Hashable, Content: View>: View {
  @Binding var selection: Value
  let accessibility: String
  @ViewBuilder let content: () -> Content
  package init(selection: Binding<Value>, accessibility: String, @ViewBuilder content: @escaping () -> Content) {
    self._selection = selection; self.accessibility = accessibility; self.content = content
  }
  package var body: some View {
    Picker(accessibility, selection: $selection, content: content)
      .pickerStyle(.menu).labelsHidden().controlSize(.small).fixedSize()
      .accessibilityLabel(accessibility)
  }
}

/// A menu of choices that isn't a value of the card's own (the goal's "Starts from"): the system menu button.
package struct SetupPopup<Content: View>: View {
  let text: String
  let accessibility: String
  @ViewBuilder let content: () -> Content
  package init(text: String, accessibility: String, @ViewBuilder content: @escaping () -> Content) {
    self.text = text; self.accessibility = accessibility; self.content = content
  }
  package var body: some View {
    Menu(content: content) { Text(verbatim: text) }
      .controlSize(.small).fixedSize()
      .accessibilityLabel(accessibility)
  }
}

/// A text value (`.fld`): the system text field, mono; orange text when it's refused or not a value (the note under
/// the row says why).
package struct SetupField: View {
  var prefix: String? = nil
  @Binding var text: String
  let width: CGFloat
  var error = false
  let accessibility: String
  package init(prefix: String? = nil, text: Binding<String>, width: CGFloat, error: Bool = false, accessibility: String) {
    self.prefix = prefix; self._text = text; self.width = width; self.error = error; self.accessibility = accessibility
  }
  package var body: some View {
    HStack(spacing: Theme.Setup.prefixGap) {
      if let prefix { Text(verbatim: prefix).accessibilityHidden(true) }
      TextField("", text: $text).textFieldStyle(.roundedBorder).controlSize(.small).accessibilityLabel(accessibility)
    }
    .font(Theme.Setup.fieldFont).foregroundStyle(error ? Theme.Setup.orange : Theme.Setup.valueText)
    .frame(width: width)
  }
}

/// An agent (`.ag`): a system toggle button (on takes the system accent); one that isn't logged in anywhere is dimmed
/// and can't be chosen.
package struct SetupAgentChipView: View {
  let chip: SetupAgentChip
  let toggle: () -> Void
  package init(chip: SetupAgentChip, toggle: @escaping () -> Void) { self.chip = chip; self.toggle = toggle }
  package var body: some View {
    Toggle(isOn: Binding(get: { chip.on }, set: { _ in toggle() })) {
      HStack(spacing: Theme.Setup.agentGap) {
        // fx's mark is the letters "fx": beside its name it would read "fx fx", so the name stands alone.
        if let p = Provider(wire: chip.provider), p != .fx {
          // Claude's spark keeps its coral; Codex's glyph takes the text colour.
          ProviderMark(provider: p, size: Theme.Setup.agentMark).foregroundStyle(p == .claude ? ProviderMarks.badgeTint(p) : Color.primary)
        }
        Text(verbatim: chip.label)
      }
    }
    .toggleStyle(.button).controlSize(.small)
    .disabled(!chip.enabled)
    .help(chip.enabled ? "" : "\(chip.label) isn't logged in. Log in from Settings › Accounts.")
    .accessibilityLabel(chip.label)
  }
}

#endif
