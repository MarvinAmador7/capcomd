#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdStore
import CapcomdUI

/// What an ask's words are drawn with (QuestionCard, ProposalCard): the agent's text as inline markdown, never as anything
/// that acts. Agents are untrusted: every string arrives through `UntrustedText` (control and bidi characters stripped, the
/// length kept), and here only the typography of inline markdown is honoured (bold, italic, strikethrough, code spans). A
/// link is never made clickable: its words show, then its real destination in brackets, so nothing opens silently. Block
/// syntax (headings, lists, quotes) is not interpreted; the daemon folds the ask's line breaks to spaces, so an ask is one
/// paragraph.
enum AskMarkdown {
  /// `s` as styled text in `size` points; `color` is its colour, `codeColor` and `codeFill` those of a code span.
  static func attributed(_ s: String, size: CGFloat, color: Color, codeColor: Color = Theme.Content.codeInlineText, codeFill: Color = Theme.Content.codeInlineFill) -> AttributedString {
    let base = Font.system(size: size)
    let parsed = (try? AttributedString(markdown: s, options: .init(allowsExtendedAttributes: false, interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)))
      ?? AttributedString(s)
    var out = AttributedString()
    for run in parsed.runs {
      let intent = run.inlinePresentationIntent ?? []
      var piece = AttributedString(String(parsed[run.range].characters))
      var font = base
      if intent.contains(.code) { font = .system(size: size - 0.5, design: .monospaced) }
      if intent.contains(.stronglyEmphasized) { font = font.weight(.semibold) }
      if intent.contains(.emphasized) { font = font.italic() }
      piece.font = font
      piece.foregroundColor = intent.contains(.code) ? codeColor : color
      if intent.contains(.code) { piece.backgroundColor = codeFill }
      if intent.contains(.strikethrough) { piece.strikethroughStyle = .single }
      out += piece
      // The destination, so that the words of a link can never hide where it goes. It is text, not a link.
      if let url = run.link {
        var dest = AttributedString(" (\(url.absoluteString))")
        dest.font = Font.system(size: size - 1); dest.foregroundColor = Theme.AskCard.t3
        out += dest
      }
    }
    return out
  }
}

/// An ask's words as markdown (see `AskMarkdown`), selectable.
struct AskMarkdownText: View {
  let text: String
  var size: CGFloat = 13.5
  var color: Color = Theme.AskCard.t1
  var lineSpacing: CGFloat = 4
  init(_ text: String, size: CGFloat = 13.5, color: Color = Theme.AskCard.t1, lineSpacing: CGFloat = 4) { self.text = text; self.size = size; self.color = color; self.lineSpacing = lineSpacing }
  var body: some View {
    Text(AskMarkdown.attributed(text, size: size, color: color)).lineSpacing(lineSpacing)
      .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
  }
}

/// A small secondary block under an ask's question: a symbol and a quiet label on a line of their own, then its words as
/// markdown, indented to the label's text. At most three lines, then "Show more" (the daemon keeps it to 400 characters).
/// Used for "Waiting on this" and, when nothing waits, for what happens to the asker.
struct AskAside: View {
  let symbol: String
  let label: String
  let words: String?
  @State private var open = false
  /// About three lines of the card's width.
  private static let threeLines = 150

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 6) {
        Image(systemName: symbol).font(.system(size: 11)).foregroundStyle(Theme.AskCard.t3).frame(width: 11).accessibilityHidden(true)
        Text(verbatim: label).font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.AskCard.t3)
      }
      if let words {
        VStack(alignment: .leading, spacing: 2) {
          AskMarkdownText(words, size: 12.5, color: Theme.AskCard.t2, lineSpacing: 3).lineLimit(open || words.count <= Self.threeLines ? nil : 3)
          if words.count > Self.threeLines {
            Button(open ? "Show less" : "Show more") { open.toggle() }.buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(Theme.AskCard.t3)
          }
        }
        .padding(.leading, 17)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(words.map { "\(label): \($0)" } ?? label)
  }
}

/// A region that is as tall as its content up to `cap`, and scrolls (with a soft fade at its foot) beyond it. The content's
/// own height is measured on a hidden copy, so the choice does not depend on the height the region was offered.
struct CappedScroll<Content: View>: View {
  let cap: CGFloat
  @ViewBuilder let content: Content
  @State private var natural: CGFloat = 0
  var body: some View {
    Group {
      if natural > cap {
        ScrollView(.vertical) { content }
          .scrollIndicators(.automatic)
          .frame(height: cap)
          .mask(LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.92), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
      } else {
        content
      }
    }
    .background(alignment: .top) {
      content.fixedSize(horizontal: false, vertical: true).hidden()
        .background(GeometryReader { Color.clear.preference(key: CappedScrollHeight.self, value: $0.size.height) })
    }
    .onPreferenceChange(CappedScrollHeight.self) { natural = $0 }
  }
}
private struct CappedScrollHeight: PreferenceKey {
  static let defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// The height of the window this view is in (its content area), kept current while the window is resized.
struct WindowHeightReader: NSViewRepresentable {
  let changed: (CGFloat) -> Void
  func makeNSView(context: Context) -> NSView { Reader(changed: changed) }
  func updateNSView(_ v: NSView, context: Context) { (v as? Reader)?.changed = changed }
  final class Reader: NSView {
    var changed: (CGFloat) -> Void
    private var observer: NSObjectProtocol?
    init(changed: @escaping (CGFloat) -> Void) { self.changed = changed; super.init(frame: .zero) }
    required init?(coder: NSCoder) { nil }
    deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      if let observer { NotificationCenter.default.removeObserver(observer); self.observer = nil }
      guard let w = window else { return }
      report(w)
      observer = NotificationCenter.default.addObserver(forName: NSWindow.didResizeNotification, object: w, queue: .main) { [weak self, weak w] _ in
        MainActor.assumeIsolated { if let self, let w { self.report(w) } }
      }
    }
    private func report(_ w: NSWindow) { let h = w.contentLayoutRect.height; DispatchQueue.main.async { [weak self] in self?.changed(h) } }
  }
}
#endif
