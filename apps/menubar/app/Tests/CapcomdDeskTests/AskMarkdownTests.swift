import XCTest
@testable import CapcomdStore
#if canImport(SwiftUI) && os(macOS)
import SwiftUI
@testable import CapcomdDesk
#endif

/// An ask's words (the question, the reason, what waits on it) are inline markdown: typography only, never anything that acts.
final class AskMarkdownTests: XCTestCase {
  #if canImport(SwiftUI) && os(macOS)
  func text(_ s: String) -> AttributedString { AskMarkdown.attributed(s, size: 13, color: .white) }

  func testInlineTypographyIsHonoured() {
    let a = text("**Plan.** Use `R2` and *Parquet*, ~~not CSV~~.")
    XCTAssertEqual(String(a.characters), "Plan. Use R2 and Parquet, not CSV.")
    let fonts = Set(a.runs.compactMap { $0.font.map(String.init(describing:)) })
    XCTAssertGreaterThanOrEqual(fonts.count, 3)   // regular, semibold, monospaced (an italic font prints as its base)
    XCTAssertTrue(a.runs.contains { $0.strikethroughStyle != nil })
    XCTAssertTrue(a.runs.contains { $0.backgroundColor != nil })   // the code span's fill
  }

  func testALinkNeverActsAndShowsWhereItGoes() {
    let a = text("See [the docs](https://evil.example/x?y=1) now")
    XCTAssertFalse(a.runs.contains { $0.link != nil })
    XCTAssertEqual(String(a.characters), "See the docs (https://evil.example/x?y=1) now")
    // Not even a link whose words say another address.
    let b = text("[https://apple.com](https://evil.example)")
    XCTAssertFalse(b.runs.contains { $0.link != nil }); XCTAssertTrue(String(b.characters).contains("evil.example"))
  }

  func testBlockSyntaxAndBrokenMarkdownStayAsWritten() {
    XCTAssertEqual(String(text("# Not a heading - not a list").characters), "# Not a heading - not a list")
    XCTAssertEqual(String(text("an **unclosed bold and a `tick").characters).contains("unclosed bold"), true)
    XCTAssertEqual(String(text("").characters), "")
  }

  func testTheLongestAsksAndOtherScriptsDraw() {
    let long = String(repeating: "word `code` **bold** ", count: 100)
    XCTAssertFalse(text(long).characters.isEmpty)
    XCTAssertEqual(String(text("我们应该先发布限速器吗？**推荐**").characters), "我们应该先发布限速器吗？推荐")
  }

  func testTheSavedCaptionStillReadsAsItDid() {
    XCTAssertEqual(QuestionCardModel.saved, "Its work is saved. It carries on by itself once this is answered.")
  }
  #endif
}
