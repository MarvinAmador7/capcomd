#if canImport(SwiftUI) && os(macOS)
import XCTest
import CapcomdStore
import CapcomdBot
import CapcomdDesk
import CapcomdSettings

@MainActor
final class AvatarBuilderTests: XCTestCase {
  func testCollectionSwitchingPreservesRememberedTraitsPerCollection() {
    var saved: [ResolvedAvatar] = []
    var appliedDefault: ResolvedAvatar?
    let initial = resolveAvatar(AvatarSpec(version: 2, collection: .pixel, seed: "studio-seed", role: .planner))
    let builder = AvatarBuilderModel(
      profileKey: "user:planner",
      profileTitle: "Planner",
      role: .planner,
      initial: initial,
      onSave: { saved.append($0) },
      onApplyDefault: { appliedDefault = $0 }
    )

    builder.setTrait(slot: "visor", id: "mono")
    XCTAssertEqual(builder.resolved.traits["visor"], "mono")
    XCTAssertTrue(builder.resolved.overrides.contains("visor"))

    builder.selectCollection(.sculpted)
    XCTAssertEqual(builder.resolved.collection, .sculpted)
    XCTAssertEqual(builder.resolved.seed, "studio-seed")
    builder.setFinish(.metallic)
    XCTAssertEqual(builder.resolved.surface.finish, .metallic)

    // Switch back to Pixel -> previously pinned visor returns
    builder.selectCollection(.pixel)
    XCTAssertEqual(builder.resolved.collection, .pixel)
    XCTAssertEqual(builder.resolved.traits["visor"], "mono")

    // Presets & Reset & Apply as Default
    let preset = AvatarCatalogV2.standard.presets.first { $0.collection == .aura }!
    builder.applyPreset(preset)
    XCTAssertEqual(builder.resolved.collection, .aura)

    builder.applyStyleAsDefault()
    XCTAssertEqual(appliedDefault?.collection, .aura)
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

    // Default starts at pixel
    XCTAssertEqual(settings.defaultAvatarCollection, .pixel)
    let key = try XCTUnwrap(store.team.roster.first?.members.first?.id)
    let initialAv = desk.profileAvatar(name: "planner", role: .plans, seed: "planner-seed", avatar: nil)
    XCTAssertEqual(initialAv.collection, .pixel)

    // Switching global default in Settings updates unpinned profiles & bumps Desk revision
    let rev0 = desk.avatarStyleRevision
    settings.defaultAvatarCollection = .aura
    XCTAssertGreaterThan(desk.avatarStyleRevision, rev0)
    let unpinnedAfter = desk.profileAvatar(name: "planner", role: .plans, seed: "planner-seed", avatar: nil)
    XCTAssertEqual(unpinnedAfter.collection, .aura)

    // A profile with a YAML pin keeps its own collection regardless of global default
    let pinned = ProfileAvatar(version: 2, collection: "geometric", seed: "pinned-seed")
    let pinnedAv = desk.profileAvatar(name: "planner", role: .plans, seed: "pinned-seed", avatar: pinned)
    XCTAssertEqual(pinnedAv.collection, .geometric)

    // Opening the studio on a profile and changing collection persists identity.avatar via PUT
    await store.team.load(key)
    desk.openAvatarBuilder(profileKey: key)
    let studio = try XCTUnwrap(desk.avatarBuilder)
    studio.selectCollection(.sculpted)
    // Allow the async Task in setProfile to flush
    try await Task.sleep(for: .milliseconds(50))
    XCTAssertEqual(f.puts.last?.values.keys.contains("identity.avatar"), true)
    XCTAssertEqual(store.team.rows[key]?.avatar?.collection, "sculpted")
  }
}
#endif
