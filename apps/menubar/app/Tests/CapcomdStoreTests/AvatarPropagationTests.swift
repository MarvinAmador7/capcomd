import XCTest
@testable import CapcomdStore

/// Verifies agent avatarSeed/avatar propagation through snapshot & agent.spawned events,
/// ProfileAvatar JSON wire encoding/decoding, and UIPreferences global avatar defaults.
@MainActor
final class AvatarPropagationTests: XCTestCase {
  func testProfileAvatarRoundTripsJSON() throws {
    let av = ProfileAvatar(
      version: 2,
      collection: "sculpted",
      seed: "planner-alpha",
      palette: "signal",
      surface: ProfileAvatarSurface(finish: "metallic", texture: "brushed", textureIntensity: "med", backdrop: "disc"),
      traits: ["silhouette": "helm", "visor": "bar"]
    )
    let json = try XCTUnwrap(av.encodeJSON())
    let decoded = try XCTUnwrap(ProfileAvatar.decode(jsonString: json))
    XCTAssertEqual(decoded, av)
  }

  func testSnapshotAndSpawnedAgentPropagateAvatar() throws {
    let store = CapcomdStore()
    let snapJSON = #"""
    {
      "scope": "lifecycle:run-av",
      "seq": 1,
      "snapshot": {
        "run": { "id": "run-av", "goal": "Test avatars", "status": "running", "projectId": "prj-1" },
        "agents": [
          {
            "id": "agt-1",
            "name": "planner",
            "kind": "planner",
            "status": "running",
            "spawnedAtMs": 1000,
            "avatarSeed": "lead-seed",
            "avatar": {
              "version": 2,
              "collection": "aura",
              "seed": "lead-seed",
              "surface": { "finish": "glass", "texture": "grain", "backdrop": "squircle" }
            }
          }
        ]
      }
    }
    """#
    let frame = try JSONDecoder().decode(SnapshotFrame.self, from: Data(snapJSON.utf8))
    store.receive(.snapshot(frame), scope: "lifecycle:run-av")

    let a1 = try XCTUnwrap(store.runs["run-av"]?.agents["agt-1"])
    XCTAssertEqual(a1.avatarSeed, "lead-seed")
    XCTAssertEqual(a1.avatar?.collection, "aura")
    XCTAssertEqual(a1.avatar?.surface?.finish, "glass")

    // Live agent.spawned event carries avatar + avatarSeed
    let ev = Envelope(
      id: "ev-2",
      scope: "lifecycle:run-av",
      seq: 2,
      entity: "agt-2",
      type: "agent.spawned",
      epochMs: 2000,
      projectId: "prj-1",
      runId: "run-av",
      agentId: "agt-2",
      data: [
        "name": .string("reviewer"),
        "kind": .string("reviewer"),
        "parent": .string("agt-1"),
        "avatarSeed": .string("rev-seed"),
        "avatar": .object([
          "version": .number(2),
          "collection": .string("geometric"),
          "seed": .string("rev-seed"),
        ]),
      ]
    )
    store.receive(.event(ev), scope: "lifecycle:run-av")

    let a2 = try XCTUnwrap(store.runs["run-av"]?.agents["agt-2"])
    XCTAssertEqual(a2.avatarSeed, "rev-seed")
    XCTAssertEqual(a2.avatar?.collection, "geometric")
  }

  func testDefaultAvatarPreferencesStoreAndClear() {
    let prefs = UIPreferences(store: InMemoryPreferences())
    XCTAssertNil(prefs.defaultAvatarCollection)
    XCTAssertNil(prefs.defaultAvatarFinish)
    XCTAssertNil(prefs.defaultAvatarTexture)
    XCTAssertNil(prefs.defaultAvatarBackdrop)

    prefs.defaultAvatarCollection = "sculpted"
    prefs.defaultAvatarFinish = "ceramic"
    prefs.defaultAvatarTexture = "brushed"
    prefs.defaultAvatarBackdrop = "squircle"

    XCTAssertEqual(prefs.defaultAvatarCollection, "sculpted")
    XCTAssertEqual(prefs.defaultAvatarFinish, "ceramic")
    XCTAssertEqual(prefs.defaultAvatarTexture, "brushed")
    XCTAssertEqual(prefs.defaultAvatarBackdrop, "squircle")

    prefs.defaultAvatarCollection = nil
    XCTAssertNil(prefs.defaultAvatarCollection)
  }
}
