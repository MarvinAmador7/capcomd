import XCTest
@testable import CapcomdStore

/// Verifies agent avatarSeed/avatar propagation through snapshot & agent.spawned events,
/// ProfileAvatar JSON wire encoding/decoding, and UIPreferences global avatar defaults.
@MainActor
final class AvatarPropagationTests: XCTestCase {
  func testProfileAvatarRoundTripsJSON() throws {
    let av = ProfileAvatar(
      version: 2,
      seed: "planner-alpha",
      shape: "squircle",
      roundness: 64,
      mode: "skin",
      skin: "adularia-moon",
      view: "3d",
      eyeStyle: "capsule",
      crest: true
    )
    let json = try XCTUnwrap(av.encodeJSON())
    let decoded = try XCTUnwrap(ProfileAvatar.decode(jsonString: json))
    XCTAssertEqual(decoded, av)
  }

  func testLegacyProfileAvatarStillDecodes() throws {
    let json = #"{"version":2,"seed":"legacy","collection":"sculpted","palette":"cobalt","surface":{"finish":"ceramic"}}"#
    let decoded = try XCTUnwrap(ProfileAvatar.decode(jsonString: json))
    XCTAssertEqual(decoded.collection, "sculpted")
    XCTAssertEqual(decoded.palette, "cobalt")
    XCTAssertEqual(decoded.surface?.finish, "ceramic")
  }

  func testSnapshotAndSpawnedAgentPropagateAvatar() throws {
    let store = CapcomdStore()
    let key = CapcomdStore.lifecycleKey("run-av")
    store.receive(.reset(snapshotSeq: 1, reason: "compacted"), scope: key)
    let run = try JSONDecoder().decode(SnapshotRun.self, from: Data(#"{"id":"run-av","projectId":"prj-1","state":"running","goal":"Test avatars"}"#.utf8))
    store.receive(.snapshotRun(run), scope: key)
    let agents = try JSONDecoder().decode([SnapshotAgent].self, from: Data(#"""
      [{
        "id": "agt-1",
        "runId": "run-av",
        "parent": null,
        "depth": 0,
        "profile": "planner",
        "status": "running",
        "avatarSeed": "lead-seed",
        "avatar": {
          "version": 2,
          "seed": "lead-seed",
          "shape": "cloud",
          "mode": "skin",
          "skin": "sea-glass-jade",
          "view": "3d"
        }
      }]
      """#.utf8))
    store.receive(.snapshotAgents(agents), scope: key)
    store.receive(.snapshotEnd(snapshotSeq: 1), scope: key)

    let a1 = try XCTUnwrap(store.runs["run-av"]?.agents["agt-1"])
    XCTAssertEqual(a1.avatarSeed, "lead-seed")
    XCTAssertEqual(a1.avatar?.shape, "cloud")
    XCTAssertEqual(a1.avatar?.skin, "sea-glass-jade")

    let ev = Envelope(
      id: "ev-2",
      scope: key,
      seq: 2,
      entity: "agt-2",
      type: "agent.spawned",
      epochMs: 2000,
      projectId: "prj-1",
      runId: "run-av",
      agentId: "agt-2",
      data: [
        "profile": .string("critic"),
        "parent": .string("agt-1"),
        "avatarSeed": .string("rev-seed"),
        "avatar": .object([
          "version": .number(2),
          "seed": .string("rev-seed"),
          "shape": .string("hexagon"),
        ]),
      ]
    )
    store.receive(.event(ev), scope: key)

    let a2 = try XCTUnwrap(store.runs["run-av"]?.agents["agt-2"])
    XCTAssertEqual(a2.avatarSeed, "rev-seed")
    XCTAssertEqual(a2.avatar?.shape, "hexagon")
  }

  func testDefaultAvatarPreferencesStoreAndClear() {
    let prefs = UIPreferences(store: InMemoryPreferences())
    XCTAssertNil(prefs.defaultAvatarMode)
    XCTAssertNil(prefs.defaultAvatarView)
    XCTAssertNil(prefs.defaultAvatarEyeStyle)

    prefs.defaultAvatarMode = "flat"
    prefs.defaultAvatarView = "2d"
    prefs.defaultAvatarEyeStyle = "wide"
    prefs.defaultAvatarCrest = true

    XCTAssertEqual(prefs.defaultAvatarMode, "flat")
    XCTAssertEqual(prefs.defaultAvatarView, "2d")
    XCTAssertEqual(prefs.defaultAvatarEyeStyle, "wide")
    XCTAssertEqual(prefs.defaultAvatarCrest, true)

    prefs.defaultAvatarMode = nil
    XCTAssertNil(prefs.defaultAvatarMode)
  }
}
