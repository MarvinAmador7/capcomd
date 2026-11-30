import XCTest
@testable import TinyApp

final class TinyAppTests: XCTestCase {
    func testGreeting() { XCTAssertEqual(Greeting.text(for: "capcomd"), "Hello, capcomd!") }
    func testCounter() { XCTAssertEqual(Counter.next(41), 42) }
}
