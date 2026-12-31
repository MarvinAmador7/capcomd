#if canImport(SwiftUI) && os(macOS)
import XCTest
import CapcomdStore
import CapcomdBot
import CapcomdDesk
import CapcomdSettings

@MainActor
final class AvatarBuilderTests: XCTestCase {
  func testShapeLookAndFaceEditsPersist() {
    var saved: [ResolvedAvatar] = []
    var appliedDefault: ResolvedAvatar?
    let initial = resolveAvatar(AvatarSpec(seed: "studio-seed", role: .planner))
    let builder = AvatarBuilderModel(
      profileKey: "user:planner",
      profileTitle: "Planner",
      role: .planner,
      initial: initial,
      onSave: { saved.append($0) },
      onApplyDefault: { appliedDefault = $0 }
    )

    builder.setShape(.heart)
    XCTAssertEqual(builder.resolved.shape, .heart)
    builder.setMode(.flat)
    XCTAssertEqual(builder.resolved.mode, .flat)
    builder.setColor("coral")
    XCTAssertEqual(builder.resolved.color, "coral")
    builder.setSkin(.adulariaMoon)
    XCTAssertEqual(builder.resolved.mode, .skin)
    XCTAssertEqual(builder.resolved.skin, .adulariaMoon)
    builder.setEyeStyle(.capsule)
    XCTAssertEqual(builder.resolved.eyeStyle, .capsule)

    builder.applyStyleAsDefault()
    XCTAssertEqual(appliedDefault?.skin, .adulariaMoon)
    XCTAssertTrue(builder.appliedAsDefault)

    builder.resetToAuto()
    XCTAssertTrue(builder.resolved.overrides.isEmpty)
    XCTAssertGreaterThanOrEqual(saved.count, 5)
  }

  func testDualLayerResolutionAndSettingsSync() async throws {
    let f = TeamFixtureDaemon()
    let store = CapcomdStore(daemonInfo: f)
    await store.refreshDaemonInfo()
    await store.team.refresh()

    let desk = DeskModel(store: store)
    let settings = SettingsModel(store: store, session: nil, host: .quiet)
    settings.desk = desk

    XCTAssertEqual(settings.defaultAvatarMode, .skin)
    let key = try XCTUnwrap(store.team.roster.first?.members.first?.id)
    let initialAv = desk.profileAvatar(name: "planner", role: .plans, seed: "planner-seed", avatar: nil)
    XCTAssertEqual(initialAv.mode, .skin)

    let rev0 = desk.avatarStyleRevision
    settings.defaultAvatarMode = .flat
    XCTAssertGreaterThan(desk.avatarStyleRevision, rev0)
    let unpinnedAfter = desk.profileAvatar(name: "planner", role: .plans, seed: "planner-seed", avatar: nil)
    XCTAssertEqual(unpinnedAfter.mode, .flat)

    let pinned = ProfileAvatar(version: 2, seed: "pinned-seed", shape: "hexagon", mode: "skin", skin: "cobalt-glaze")
    let pinnedAv = desk.profileAvatar(name: "planner", role: .plans, seed: "pinned-seed", avatar: pinned)
    XCTAssertEqual(pinnedAv.shape, .hexagon)
    XCTAssertEqual(pinnedAv.skin, .cobaltGlaze)

    await store.team.load(key)
    desk.openAvatarBuilder(profileKey: key)
    let studio = try XCTUnwrap(desk.avatarBuilder)
    studio.setShape(.cloud)
    try await Task.sleep(for: .milliseconds(50))
    XCTAssertEqual(f.puts.last?.values.keys.contains("identity.avatar"), true)
    XCTAssertEqual(store.team.rows[key]?.avatar?.shape, "cloud")
  }
}
#endif
