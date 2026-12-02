#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit

// The Return key in the message inputs (the goal field, the "Tell <agent>…" boxes, the menu bar composer): Return
// sends, Shift+Return and Option+Return add a line break at the caret. The fields are vertical-axis TextFields, whose
// own Return runs .onSubmit, so there was no way to type a newline.

/// What Return does in a message input.
package enum MessageReturnAction: Equatable {
  /// Send the message: Return, or ⌘Return. The field's `.onSubmit` does it.
  case send
  /// Add a line break at the caret: ⇧Return, ⌥Return.
  case newline
  /// Leave the key to the field: an input method is composing (it takes Return to confirm its candidate), or the key
  /// is one this input doesn't use (⌃Return).
  case passThrough

  /// The key map. Only ⇧ ⌥ ⌘ ⌃ count (caps lock and the numeric pad flag don't change what Return does).
  package static func decide(modifiers: EventModifiers, hasMarkedText: Bool) -> MessageReturnAction {
    if hasMarkedText { return .passThrough }
    if modifiers.contains(.control) { return .passThrough }
    if modifiers.contains(.shift) || modifiers.contains(.option) { return .newline }
    return .send
  }
}

/// The text view being typed in: the key window's first responder, else (an app driven without being active has no key
/// window) the first visible window whose first responder is a text view.
@MainActor private func activeFieldEditor() -> NSTextView? {
  if let t = NSApp.keyWindow?.firstResponder as? NSTextView { return t }
  for w in [NSApp.mainWindow].compactMap({ $0 }) + NSApp.orderedWindows where w.isVisible {
    if let t = w.firstResponder as? NSTextView { return t }
  }
  return nil
}

extension View {
  /// Return in this field follows `MessageReturnAction`: ⇧Return and ⌥Return insert a line break at the caret (the
  /// field grows with it, as it does for wrapped text), the other Returns still reach `.onSubmit`.
  package func messageReturnKey() -> some View {
    onKeyPress(.return, phases: .down) { press in
      let editor = activeFieldEditor()
      switch MessageReturnAction.decide(modifiers: press.modifiers, hasMarkedText: editor?.hasMarkedText() ?? false) {
      case .newline:
        guard let editor else { return .ignored }
        editor.insertNewlineIgnoringFieldEditor(nil)
        return .handled
      case .send, .passThrough:
        return .ignored
      }
    }
  }
}
#endif
