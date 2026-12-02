import XCTest
#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import CapcomdUI

/// Return in the message inputs: Return and ⌘Return send, ⇧Return and ⌥Return add a line break, and an input method
/// that is composing keeps the key.
final class MessageReturnKeyTests: XCTestCase {
  private func decide(_ m: EventModifiers, marked: Bool = false) -> MessageReturnAction {
    MessageReturnAction.decide(modifiers: m, hasMarkedText: marked)
  }

  func testReturnSends() {
    XCTAssertEqual(decide([]), .send)
    XCTAssertEqual(decide(.command), .send)
  }

  func testShiftAndOptionAddALineBreak() {
    XCTAssertEqual(decide(.shift), .newline)
    XCTAssertEqual(decide(.option), .newline)
    XCTAssertEqual(decide([.shift, .option]), .newline)
    XCTAssertEqual(decide([.shift, .command]), .newline)
    XCTAssertEqual(decide([.option, .command]), .newline)
  }

  func testControlLeavesTheKeyToTheField() {
    XCTAssertEqual(decide(.control), .passThrough)
    XCTAssertEqual(decide([.control, .shift]), .passThrough)
  }

  func testCapsLockAndTheNumericPadDontChangeIt() {
    XCTAssertEqual(decide(.capsLock), .send)
    XCTAssertEqual(decide(.numericPad), .send)
    XCTAssertEqual(decide([.capsLock, .shift]), .newline)
  }

  func testMarkedTextGoesToTheInputMethod() {
    let all: [EventModifiers] = [[], .shift, .option, .command, .control, [.shift, .option, .command, .control]]
    for m in all { XCTAssertEqual(decide(m, marked: true), .passThrough, "\(m)") }
  }
}
#endif
