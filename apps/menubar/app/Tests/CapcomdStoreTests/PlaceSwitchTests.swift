import XCTest
@testable import CapcomdStore

/// The composer's Local / Cloud switch (design: PlaceSwitch.dc.html): what Local maps to, the Apple naming and dimming,
/// and Cloud before it is set up.
final class PlaceSwitchTests: XCTestCase {
  private func place(_ name: String, _ label: String, available: Bool = true, reason: String? = nil) -> SandboxInfo {
    SandboxInfo(name: name, label: label, available: available, reason: reason)
  }
  private var all: [SandboxInfo] { [place("host", "Local"), place("docker", "Isolated"), place("boxd", "Cloud")] }
  private func make(_ places: [SandboxInfo]? = nil, current: String? = "host", mode: LocalMode = .worktree, apple: Bool = false) -> PlaceSwitch {
    PlaceSwitch.make(places: places ?? all, current: current, mode: mode, apple: apple)
  }

  func testTwoSegmentsAlwaysEvenWithOnePlace() {
    for places in [all, [place("host", "Local")], [place("boxd", "Cloud")], []] {
      let s = make(places, current: places.first?.name)
      XCTAssertEqual([s.local.symbol, s.cloud.symbol], ["laptopcomputer", "cloud"])
      XCTAssertEqual([s.local.side, s.cloud.side], [.local, .cloud])
    }
  }

  func testLocalIsTheWorktreeByDefaultAndIsolatedWhenTheModeSaysSo() {
    let wt = make()
    XCTAssertEqual(wt.place, "host"); XCTAssertEqual(wt.local.name, "Local"); XCTAssertNil(wt.local.badge); XCTAssertTrue(wt.local.picked)
    let iso = make(current: "host", mode: .isolated)
    XCTAssertEqual(iso.place, "docker"); XCTAssertEqual(iso.local.badge, .isolated)      // the shield while Isolated is how it runs
    XCTAssertEqual(LocalMode(stored: nil), .worktree); XCTAssertEqual(LocalMode(stored: "isolated"), .isolated)
    XCTAssertEqual(LocalMode(stored: "moonpool"), .worktree)                              // an unknown value is the default
    // The place picked last (docker, from before) doesn't matter: Local is the mode's place.
    XCTAssertEqual(make(current: "docker").place, "host")
  }

  func testThePickedLocalOpensAMenuOfHowItRuns() {
    let s = make()
    XCTAssertEqual(s.menu.map(\.line), ["Worktree · Default", "Isolated · Docker"])
    XCTAssertEqual(s.menu.map(\.checked), [true, false]); XCTAssertEqual(s.menu.map(\.enabled), [true, true])
    XCTAssertEqual(make(mode: .isolated).menu.map(\.checked), [false, true])
    XCTAssertNotNil(s.local.action)                                                       // picked Local: the click opens the menu
    // Not picked, a click picks Local.
    XCTAssertEqual(make(current: "boxd").local.action, .pickLocal)
    // One local place only: nothing to choose, so no menu and no click on the picked one.
    let one = make([place("docker", "Local"), place("boxd", "Cloud")], current: "docker")
    XCTAssertTrue(one.menu.isEmpty); XCTAssertNil(one.local.action); XCTAssertEqual(one.place, "docker")
  }

  func testAnAppleProjectIsThisMacAndIsolatedIsDimmed() {
    let s = make(apple: true)
    XCTAssertEqual(s.local.name, "This Mac"); XCTAssertEqual(s.local.badge, .apple)
    XCTAssertEqual(s.local.value, "Worktree, Apple project")
    XCTAssertTrue(s.local.help.hasPrefix("This Mac:"))
    XCTAssertEqual(s.menu.map(\.enabled), [true, false])
    XCTAssertEqual(s.menu.last?.tag, "Linux only: no Xcode or simulator")
    // Local is the default, whatever was picked last or the mode says.
    let was = make(current: "docker", mode: .isolated, apple: true)
    XCTAssertEqual(was.place, "host"); XCTAssertTrue(was.local.picked); XCTAssertEqual(was.local.badge, .apple)
    // Cloud stays pickable, and its tooltip names the limit.
    XCTAssertEqual(s.cloud.action, .pickCloud); XCTAssertTrue(s.cloud.help.contains("no Xcode"))
    // A project that isn't Apple has neither the badge nor the name.
    XCTAssertEqual(make().local.name, "Local")
  }

  func testCloudNotSetUpStaysClickableAndOpensItsSetup() {
    let places = [place("host", "Local"), place("docker", "Isolated"), place("boxd", "Cloud", available: false, reason: "No boxd API key (run capcomd setup)")]
    let s = make(places)
    XCTAssertEqual(s.cloud.action, .setUpCloud)
    XCTAssertFalse(s.cloud.dimmed)                                                         // it looks like Cloud: no + chip, no dimming
    XCTAssertNil(s.cloud.badge); XCTAssertEqual(s.cloud.value, "Not set up"); XCTAssertFalse(s.cloud.picked)
    XCTAssertEqual(s.place, "host")
    // With the key it picks Cloud, and a picked Cloud has nothing to open.
    XCTAssertEqual(make().cloud.action, .pickCloud)
    let picked = make(current: "boxd")
    XCTAssertTrue(picked.cloud.picked); XCTAssertFalse(picked.local.picked); XCTAssertNil(picked.cloud.action); XCTAssertEqual(picked.place, "boxd")
    // A daemon that has no cloud place at all: Cloud is there, dimmed, and says so.
    let none = make([place("host", "Local")])
    XCTAssertTrue(none.cloud.dimmed); XCTAssertNil(none.cloud.action)
  }

  func testALocalPlaceThatCantRunIsDimmedNotSwapped() {
    let down = [place("host", "Local"), place("docker", "Isolated", available: false, reason: "Docker isn't running"), place("boxd", "Cloud")]
    let s = make(down, current: "host", mode: .isolated)
    XCTAssertTrue(s.local.dimmed); XCTAssertNil(s.local.action); XCTAssertNil(s.place)    // never quietly falls back to the worktree
    XCTAssertTrue(s.local.help.contains("Docker isn't running"))
    XCTAssertEqual(make(down).menu.map(\.enabled), [true, false])                          // the menu shows why Isolated can't be picked
    XCTAssertEqual(make(down).menu.last?.tag, "Docker isn't running")
  }

  func testAnOlderDaemonWithOnlyDockerPutsLocalThere() {
    let old = [place("docker", "Local"), place("boxd", "Cloud")]
    let s = make(old, current: "docker")
    XCTAssertEqual(s.place, "docker"); XCTAssertEqual(s.localPlace, "docker"); XCTAssertEqual(s.local.badge, .isolated)
  }
}

private final class FakePlaces: DaemonInfoFetching, KnownProjectsListing, @unchecked Sendable {
  var boxd = false
  var projects = [KnownProject(name: "app", path: "/p/app", isDefault: true, apple: true), KnownProject(name: "web", path: "/p/web", isDefault: false)]
  func capabilities() async throws -> Set<String> { [Capability.runsOptions, Capability.projectsKnown] }
  func skills() async throws -> [SkillInfo] { [] }
  func knownProjects() async throws -> [KnownProject] { projects }
  func runOptions(repo: String?) async throws -> RunOptions {
    RunOptions(drivers: [], sandboxes: [
      SandboxInfo(name: "host", label: "Local"), SandboxInfo(name: "docker", label: "Isolated"),
      SandboxInfo(name: "boxd", label: "Cloud", available: boxd, reason: boxd ? nil : "No boxd API key (run capcomd setup)"),
    ])
  }
}

@MainActor
final class PlaceSwitchStoreTests: XCTestCase {
  func testLocalFollowsTheModeAndIsolatedIsSetFromTheMenuAndSettings() async {
    let info = FakePlaces(); info.projects[0].apple = false
    let s = CapcomdStore(daemonInfo: info)
    await s.refreshDaemonInfo()
    XCTAssertEqual(s.startSandbox?.name, "host")                                           // the default: a worktree
    XCTAssertFalse(s.placeSwitchAction(.pickMode(.isolated), from: .panel))
    XCTAssertEqual(s.localMode, .isolated); XCTAssertEqual(s.startSandbox?.name, "docker")
    XCTAssertEqual(s.defaultPlace?.name, "docker")                                         // Settings › Runs › Runs on reads the same pick
    s.setLocalMode(.worktree)
    XCTAssertEqual(s.startSandbox?.name, "host")
  }

  func testAnAppleProjectIsRecognisedFromTheKnownProjectsAndTheInspectedFolder() async {
    let s = CapcomdStore(daemonInfo: FakePlaces())
    await s.refreshDaemonInfo()
    XCTAssertTrue(s.startProjectApple)                                                     // no checkout picked: the default project
    s.setLocalMode(.isolated)
    XCTAssertEqual(s.startSandbox?.name, "host")                                           // Isolated can't hold it
    s.prefs.startRepo = "/p/web"
    XCTAssertFalse(s.startProjectApple); XCTAssertEqual(s.startSandbox?.name, "docker")
    s.prefs.startRepo = "/p/unknown"
    XCTAssertFalse(s.startProjectApple)
  }

  func testCloudSetupWaitsForTheKeyThenPicksCloudAndReturns() async {
    let info = FakePlaces()
    let s = CapcomdStore(daemonInfo: info)
    var returned: [ComposerOrigin] = []
    s.onCloudReady = { returned.append($0) }
    await s.refreshDaemonInfo()
    XCTAssertEqual(s.placeSwitch.cloud.action, .setUpCloud)
    XCTAssertTrue(s.placeSwitchAction(.setUpCloud, from: .home))                           // the composer opens Settings
    XCTAssertEqual(s.settingsRequest, .boxdKey); XCTAssertEqual(s.cloudSetup, .home)
    XCTAssertEqual(s.takeSettingsRequest(), .boxdKey); XCTAssertNil(s.takeSettingsRequest())   // taken once
    XCTAssertEqual(SettingsTarget.boxdKey.page, .accounts); XCTAssertEqual(SettingsTarget.boxdKey.card, "accounts.boxd")
    await s.refreshRunOptions()                                                            // still no key
    XCTAssertTrue(returned.isEmpty); XCTAssertEqual(s.startSandbox?.name, "host")
    info.boxd = true                                                                       // the key is saved
    await s.refreshRunOptions()
    XCTAssertEqual(returned, [.home]); XCTAssertEqual(s.startSandbox?.name, "boxd"); XCTAssertTrue(s.placeSwitch.cloud.picked)
    XCTAssertNil(s.cloudSetup)
  }

  func testClosingSettingsWithoutTheKeyChangesNothing() async {
    let info = FakePlaces()
    let s = CapcomdStore(daemonInfo: info)
    var returned = 0
    s.onCloudReady = { _ in returned += 1 }
    await s.refreshDaemonInfo()
    _ = s.placeSwitchAction(.setUpCloud, from: .panel)
    s.cancelCloudSetup()                                                                   // Settings closed
    info.boxd = true                                                                       // the key comes later, from Terminal
    await s.refreshRunOptions()
    XCTAssertEqual(returned, 0); XCTAssertEqual(s.startSandbox?.name, "host"); XCTAssertFalse(s.placeSwitch.cloud.picked)
  }

  func testTheAppleFlagDecodesAndIsFalseFromOlderDaemons() throws {
    let with = try JSONDecoder().decode(ProjectInspection.self, from: Data(#"{"path":"/p/app","apple":true}"#.utf8))
    let without = try JSONDecoder().decode(ProjectInspection.self, from: Data(#"{"path":"/p/app"}"#.utf8))
    XCTAssertTrue(with.apple); XCTAssertFalse(without.apple)
  }

  func testLocalRunsIsInSettingsSearch() {
    let hits = SettingsSearch.results("worktree", in: SettingsSearch.entries(providers: [], places: [], boxd: false))
    XCTAssertEqual(hits.first?.entry.title, "Local runs"); XCTAssertEqual(hits.first?.entry.route, .page(.runs))
  }
}
