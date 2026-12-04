#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit

/// The goal branch in a composer (capability runs.goal_branch): no naming step. A quiet line: "named when you start" (the
/// daemon names the branch the run's reviewed work lands on from the whole goal, in the repository's own branch convention,
/// when the run starts) or the name the person typed; a click turns it into a field. Return keeps the edit, Escape puts it
/// back, leaving the field keeps it too; an emptied name goes back to "named when you start" (`onCommit("")`). Orange when
/// the daemon refused the name.
package struct GoalBranchChip: View {
  /// The name the person typed, which Start sends; nil: "named when you start" shows, muted (the daemon names the branch from
  /// the whole goal when the run starts, and a click still lets the person type their own).
  let name: String?
  /// The daemon said this name can't be used (its sentence is under the row).
  let refused: Bool
  /// The glyph before the name: the branch mark, or the desk's → after its base chip.
  let icon: String
  let onCommit: (String) -> Void

  @State private var editing = false
  @State private var draft = ""
  @State private var hovering = false
  @FocusState private var focused: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /// What shows while there is no typed name.
  package static let later = "named when you start"

  package init(name: String?, refused: Bool, icon: String = "arrow.triangle.branch", onCommit: @escaping (String) -> Void) {
    self.name = name; self.refused = refused; self.icon = icon; self.onCommit = onCommit
  }

  package var body: some View {
    let shape = RoundedRectangle(cornerRadius: Theme.Goal.nameRadius, style: .continuous)
    Group {
      if editing { field(shape).transition(.opacity) }
      else { label(shape).transition(.opacity) }
    }
    .animation(reduceMotion ? Theme.Motion.reduced : Theme.Motion.fast, value: editing)
  }

  private func label(_ shape: RoundedRectangle) -> some View {
    Button(action: begin) {
      HStack(spacing: Theme.Goal.nameGap) {
        Image(systemName: icon).font(Theme.Goal.nameIcon).accessibilityHidden(true)
        Text(verbatim: name ?? Self.later).font(Theme.Goal.nameFont).lineLimit(1).truncationMode(.middle)
      }
      .foregroundStyle(refused ? Theme.Setup.orange : name == nil ? Theme.Setup.noteText : Theme.Goal.nameText)
      .padding(.horizontal, Theme.Goal.namePadding).frame(height: Theme.Goal.nameHeight)
      .background(shape.fill(Theme.Goal.nameHover).opacity(hovering ? 1 : 0))
      .contentShape(shape)
    }
    .buttonStyle(.plain)
    .onHover { h in withAnimation(Theme.Motion.fast) { hovering = h } }
    .help(name.map { "Reviewed work lands on \($0). Click to rename it." } ?? "capcomd names the branch the work lands on from your goal when you start. Click to name it yourself.")
    .accessibilityLabel("Goal branch").accessibilityValue(name ?? Self.later)
    .accessibilityHint(name == nil ? "Types a name for the branch the work lands on" : "Renames the branch the work lands on")
  }

  private func field(_ shape: RoundedRectangle) -> some View {
    HStack(spacing: Theme.Goal.nameGap) {
      Image(systemName: icon).font(Theme.Goal.nameIcon).foregroundStyle(Theme.Goal.nameText).accessibilityHidden(true)
      TextField("", text: $draft, prompt: Text(verbatim: Self.later).foregroundStyle(Theme.Setup.noteText))
        .textFieldStyle(.plain).font(Theme.Goal.nameFont).foregroundStyle(Theme.Setup.valueText)
        .focused($focused)
        .onSubmit(commit)
        .onKeyPress(.escape) { cancel(); return .handled }
        .onChange(of: focused) { _, f in if !f && editing { commit() } }
        .accessibilityLabel("Goal branch")
    }
    .padding(.horizontal, Theme.Goal.namePadding).frame(height: Theme.Goal.nameHeight)
    .frame(minWidth: Theme.Goal.fieldMinWidth, maxWidth: Theme.Goal.fieldMaxWidth, alignment: .leading)
    .background(shape.fill(Theme.Setup.fieldFill))
    .overlay(shape.strokeBorder(refused ? Theme.Setup.orange : Theme.Setup.fieldStroke, lineWidth: 0.5))
    .onAppear { DispatchQueue.main.async { focused = true } }
  }

  private func begin() { draft = name ?? ""; editing = true }
  /// Return or leaving the field: a changed name is the person's (empty: "named when you start" again).
  private func commit() {
    guard editing else { return }
    editing = false
    let t = draft.trimmingCharacters(in: .whitespaces)
    if t != (name ?? "") { onCommit(t) }
  }
  private func cancel() { editing = false }
}
#endif
