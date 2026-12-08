import XCTest
@testable import CapcomdStore

/// Settings › Accounts, one row per AI: the summary line, the one button and the places behind "Places".
final class AccountSummaryTests: XCTestCase {
  private func row(_ sandbox: String, _ state: LoginRow.State, provider: String = "claude", detail: String? = nil) -> LoginRow {
    LoginRow(provider: provider, sandbox: sandbox, state: state, detail: detail, command: SettingsRows.loginCommand(provider: provider, sandbox: sandbox))
  }

  func testAllReadySaysReadyEverywhereWithThePlanAndOffersToLogInAgain() {
    let s = AccountSummary(provider: "claude", rows: [row("boxd", .plan), row("docker", .plan)])
    XCTAssertEqual(s.state, .ready)
    XCTAssertEqual([s.ready, s.needing], [2, 0])
    XCTAssertEqual(s.detail, "Claude plan")
    XCTAssertEqual(s.line, "Ready everywhere · Claude plan")
    XCTAssertEqual(s.primary?.kind, .logInAgain)
    XCTAssertEqual(s.primary?.title, "Log In Again…")
    XCTAssertEqual(s.primary?.row.sandbox, "boxd")
    XCTAssertEqual(s.primary?.prominent, false)
    XCTAssertEqual(s.places.map(\.name), ["Cloud", "Isolated (Docker)"])
    XCTAssertEqual(s.places.map(\.action?.kind), [.logInAgain, .logInAgain])

    // API keys everywhere say so; a mix of plan and key names neither.
    XCTAssertEqual(AccountSummary(provider: "codex", rows: [row("boxd", .apiKey, provider: "codex"), row("docker", .apiKey, provider: "codex")]).line, "Ready everywhere · API key")
    XCTAssertEqual(AccountSummary(provider: "codex", rows: [row("boxd", .plan, provider: "codex")]).line, "Ready everywhere · ChatGPT plan")
    XCTAssertEqual(AccountSummary(provider: "fx", rows: [row("boxd", .plan, provider: "fx")]).line, "Ready everywhere · Plan")
    XCTAssertEqual(AccountSummary(provider: "claude", rows: [row("boxd", .plan), row("docker", .apiKey)]).line, "Ready everywhere")
    XCTAssertEqual(AccountSummary(provider: "claude", rows: [row("boxd", .loggedIn)]).line, "Ready everywhere")
  }

  func testPartialCountsPlacesAndLogsInToTheFirstThatNeedsOne() {
    let s = AccountSummary(provider: "claude", rows: [row("boxd", .plan), row("docker", .notLoggedIn), row("host", .unknown)])
    XCTAssertEqual(s.state, .partial)
    XCTAssertEqual([s.ready, s.needing], [1, 1])
    XCTAssertEqual(s.line, "Needs a login on 1 place · ready on 1")
    XCTAssertFalse(s.line.contains("Docker"), "the line counts places and never lists them")
    // The design's "Copy Login" needs the daemon: the button is the place's own Log In….
    XCTAssertEqual(s.primary?.kind, .logIn)
    XCTAssertEqual(s.primary?.title, "Log In…")
    XCTAssertEqual(s.primary?.row.sandbox, "docker")
    XCTAssertEqual(s.primary?.row.command, "capcomd auth login claude --sandbox docker")
    XCTAssertEqual(s.primary?.prominent, false)
    XCTAssertEqual(s.places.map(\.row.sandbox), ["docker", "boxd", "host"], "the place needing a login sorts first")

    let two = AccountSummary(provider: "claude", rows: [row("boxd", .notLoggedIn), row("docker", .notLoggedIn), row("e2b", .plan)], preferred: "docker")
    XCTAssertEqual(two.line, "Needs a login on 2 places · ready on 1")
    XCTAssertEqual(two.primary?.row.sandbox, "docker", "the place new runs go to comes first among those that need a login")
  }

  func testNoneSaysNotLoggedInWithAProminentLogIn() {
    let s = AccountSummary(provider: "codex", rows: [row("boxd", .notLoggedIn, provider: "codex"), row("docker", .notLoggedIn, provider: "codex"), row("host", .unknown, provider: "codex")])
    XCTAssertEqual(s.state, .none)
    XCTAssertEqual([s.ready, s.needing], [0, 2])
    XCTAssertNil(s.detail)
    XCTAssertEqual(s.line, "Not logged in")
    XCTAssertEqual(s.primary?.kind, .logIn)
    XCTAssertEqual(s.primary?.row.sandbox, "boxd")
    XCTAssertEqual(s.primary?.prominent, true)
    XCTAssertEqual(s.places.compactMap(\.action).map(\.prominent), [false, false], "only the row's button is prominent")
  }

  func testUnknownOnThisMacIsNotCountedAndSaysItUsesTheMacsOwnLogin() {
    let s = AccountSummary(provider: "claude", rows: [row("boxd", .plan), row("docker", .plan), row("host", .unknown)])
    XCTAssertEqual(s.state, .ready)
    XCTAssertEqual([s.ready, s.needing], [2, 0])
    XCTAssertEqual(s.line, "Ready everywhere · Claude plan")
    let mac = s.places.first { $0.kind == .mac }
    XCTAssertEqual(mac?.name, "This Mac")
    XCTAssertEqual(mac?.status, "Uses your Mac's own login")
    XCTAssertEqual(mac?.help, "capcomd does not manage the login on this Mac. It uses the one you made in Terminal.")
    XCTAssertEqual(mac?.unmanaged, true)
    XCTAssertEqual(mac?.needsLogin, false)
    XCTAssertNil(mac?.action, "This Mac has no button")
    XCTAssertEqual(s.placeCount, 3)

    // Only this Mac: nothing to log in to from here.
    let only = AccountSummary(provider: "claude", rows: [row("host", .unknown)])
    XCTAssertEqual(only.state, .unknown)
    XCTAssertEqual(only.line, "Uses your Mac's own login")
    XCTAssertNil(only.primary)

    // An unknown login elsewhere (a daemon that can't say) is not a missing one, and "everywhere" isn't claimed.
    let older = AccountSummary(provider: "claude", rows: [row("boxd", .unknown), row("docker", .loggedIn)])
    XCTAssertEqual(older.state, .ready)
    XCTAssertEqual(older.line, "Ready on 1 place")
    XCTAssertEqual(older.primary?.kind, .logIn)
    XCTAssertEqual(older.primary?.row.sandbox, "boxd")
    XCTAssertEqual(older.places.first { $0.row.sandbox == "boxd" }?.status, "Unknown")
    let nothing = AccountSummary(provider: "claude", rows: [row("boxd", .unknown), row("docker", .unknown)])
    XCTAssertEqual(nothing.state, .unknown)
    XCTAssertEqual(nothing.line, "Unknown")
    XCTAssertEqual(nothing.primary?.kind, .logIn)
    XCTAssertEqual(nothing.primary?.prominent, false)
  }

  func testTwoCloudsAreToldApart() {
    let d = [SandboxDescriptor(name: "boxd", label: "Cloud", kind: "cloud", vendor: "boxd"), SandboxDescriptor(name: "e2b", label: "Cloud", kind: "cloud", vendor: "E2B")]
    let s = AccountSummary(provider: "claude", rows: [row("boxd", .plan), row("e2b", .notLoggedIn), row("docker", .plan), row("host", .unknown)], descriptors: d)
    XCTAssertEqual(s.places.map(\.name), ["Cloud · E2B", "Cloud · boxd", "Isolated (Docker)", "This Mac"])
    XCTAssertEqual(s.line, "Needs a login on 1 place · ready on 2")
    XCTAssertEqual(s.primary?.row.sandbox, "e2b")
    // Several of a kind: grouped by kind, the kind with a place needing a login first; a single place has no heading.
    XCTAssertEqual(s.groups.map(\.title), ["Cloud", nil, nil])
    XCTAssertEqual(s.groups.map(\.kind), [.cloud, .docker, .mac])
    XCTAssertEqual(s.groups.map(\.more), [0, 0, 0])

    // Two accounts of one vendor: each by its own name. One cloud is just "Cloud".
    let same = [SandboxDescriptor(name: "boxd-work", label: "Cloud", kind: "cloud", vendor: "boxd"), SandboxDescriptor(name: "boxd-home", label: "Cloud", kind: "cloud", vendor: "boxd")]
    XCTAssertEqual(AccountSummary(provider: "claude", rows: [row("boxd-work", .plan), row("boxd-home", .plan)], descriptors: same).places.map(\.name), ["Cloud · boxd-work", "Cloud · boxd-home"])
    XCTAssertEqual(AccountSummary(provider: "claude", rows: [row("boxd", .plan), row("docker", .plan)], descriptors: d).places.map(\.name), ["Cloud", "Isolated (Docker)"])
    for name in s.places.map(\.name) + ["Cloud", "Isolated (Docker)", "This Mac"] {
      XCTAssertFalse(name.contains("Local"), name)
    }
  }

  func testThirteenPlacesAreGroupedWithAndNMoreAndNeedsAttentionFirst() {
    let clouds = (1...11).map { "cloud-\($0)" }
    let d = clouds.map { SandboxDescriptor(name: $0, label: "Cloud", kind: "cloud", vendor: "v\($0)") }
    // The 5th and 9th clouds need a login; the rest are ready.
    let rows = [row("host", .unknown), row("docker", .plan)] + clouds.enumerated().map { i, n in row(n, i == 4 || i == 8 ? .notLoggedIn : .plan) }
    let s = AccountSummary(provider: "claude", rows: rows, descriptors: d)
    XCTAssertEqual(s.placeCount, 13)
    XCTAssertEqual([s.ready, s.needing], [10, 2])
    XCTAssertEqual(s.line, "Needs a login on 2 places · ready on 10")
    XCTAssertEqual(s.primary?.row.sandbox, "cloud-5")

    XCTAssertEqual(s.groups.map(\.kind), [.cloud, .mac, .docker], "the kind that needs attention comes first")
    XCTAssertEqual(s.groups.map(\.title), ["Cloud", nil, nil])
    let cloud = s.groups[0]
    XCTAssertEqual(cloud.places.count, 11)
    XCTAssertEqual(cloud.places.prefix(3).map(\.row.sandbox), ["cloud-5", "cloud-9", "cloud-1"], "places needing a login first, then the page's order")
    XCTAssertEqual(cloud.visible(expanded: false).count, 3)
    XCTAssertEqual(cloud.more, 8)
    XCTAssertEqual(cloud.moreLabel, "and 8 more…")
    XCTAssertEqual(cloud.visible(expanded: true).count, 11)
    XCTAssertNil(s.groups[1].moreLabel)
    XCTAssertEqual(s.groups[1].places.first?.status, "Uses your Mac's own login")
    XCTAssertEqual(Set(s.groups.map(\.id)).count, 3)

    // Three or fewer of a kind: no "and N more…".
    let few = AccountSummary(provider: "claude", rows: clouds.prefix(3).map { row($0, .plan) }, descriptors: d)
    XCTAssertEqual(few.groups.map(\.more), [0])
    XCTAssertNil(few.groups[0].moreLabel)
  }

  func testOnePlaceOfEachKindIsOneUngroupedList() {
    let s = AccountSummary(provider: "claude", rows: [row("boxd", .plan), row("docker", .notLoggedIn), row("host", .unknown)])
    XCTAssertEqual(s.groups.count, 1)
    XCTAssertNil(s.groups[0].title)
    XCTAssertEqual(s.groups[0].places.map(\.name), ["Isolated (Docker)", "Cloud", "This Mac"])
    XCTAssertEqual(s.places.map(\.status), ["Not logged in", "Logged in with your Claude plan", "Uses your Mac's own login"])
    XCTAssertEqual(AccountSummary(provider: "claude", rows: []).groups, [])
  }
}
