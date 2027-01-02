import XCTest
import Foundation
import CapcomdBot
@testable import CapcomdStore
@testable import CapcomdDesk

/// A daemon with capability profiles.avatar.v2 sends `avatar` (the avatar/2 look: shape, mode, color or skin, eyes) next
/// to `avatarSeed` on profile rows, agents and agent.spawned. This app reads only the seed: it decodes those answers as
/// before and draws the pixel bot of the seed. The fixture is what the daemon's routes answered for a profile with a
/// v1 seed, one with an avatar/2 look, one with a legacy v2 block and one with no face.
@MainActor
final class AvatarFieldsTests: XCTestCase {
  struct Capture: Decodable {
    var list: ProfileList
    var detail: [String: ProfileDetail]
    var written: [String: ProfileDetail]
    var agents: JSONValue
    var spawned: JSONValue
  }
  static func capture() throws -> Capture {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("CapcomdStoreTests/Fixtures/profiles-avatar-v2.json")
    return try JSONDecoder().decode(Capture.self, from: Data(contentsOf: url))
  }
  static func text(_ v: JSONValue) throws -> String { String(decoding: try JSONEncoder().encode(v), as: UTF8.self) }

  func testProfileRowsDecodeAndCarryTheSeed() throws {
    let c = try Self.capture()
    let seeds = Dictionary(uniqueKeysWithValues: c.list.profiles.map { ($0.name, $0.avatarSeed) })
    XCTAssertEqual(seeds["seeded"], "v1-seed")
    XCTAssertEqual(seeds["boop"], "captain")
    XCTAssertEqual(seeds["legacy"], "legacy-lead")
    XCTAssertEqual(seeds["plain"], .some(nil))
    // The page: the seed's row is there and editable, the bot is not one of the settings rows, and no row is the look.
    let d = try XCTUnwrap(c.detail["boop"])
    XCTAssertEqual(d.profile.displayName, "Boop")
    XCTAssertEqual(d.field("identity.avatar.seed")?.value, "captain")
    XCTAssertEqual(d.field("identity.avatar.seed")?.editable, true)
    XCTAssertNil(d.field("identity.avatar"))
    XCTAssertFalse(TeamFields.rows(d).contains { $0.id.hasPrefix("identity.avatar") })
  }

  func testTheBotShownIsThePixelBotOfTheSeed() throws {
    let c = try Self.capture()
    let team = TeamModel()
    for row in c.list.profiles {
      let role = TeamRole.of(row)
      let bot = team.bot(name: row.name, role: role, seed: row.avatarSeed)
      XCTAssertEqual(bot, botTraits(seed: row.avatarSeed ?? "profile:\(row.name)", role: role.botRole), row.name)
    }
    // The look does not change it: the same seed with and without one is the same bot.
    XCTAssertEqual(team.bot(name: "boop", role: .builds, seed: "captain"), team.bot(name: "other", role: .builds, seed: "captain"))
  }

  func testANewFaceAnswerDecodesWithTheNewSeed() throws {
    let c = try Self.capture()
    for name in ["seeded", "boop", "legacy"] {
      let w = try XCTUnwrap(c.written[name], name)
      XCTAssertEqual(w.profile.avatarSeed, "\(name)-new")
      XCTAssertEqual(w.field("identity.avatar.seed")?.value, "\(name)-new")
      XCTAssertFalse(w.rev.isEmpty)
    }
  }

  func testAgentsWithAnAvatarDecode() throws {
    let c = try Self.capture()
    guard case .snapshotAgents(let agents) = StreamFrame.parse(event: "snapshot.agents", data: try Self.text(c.agents)) else {
      return XCTFail("snapshot.agents with avatar fields did not decode")
    }
    XCTAssertEqual(agents.map(\.id), ["agt-boop", "agt-seeded", "agt-plain"])
    XCTAssertEqual(agents.map(\.profile), ["boop", "seeded", "plain"])

    let s = CapcomdStore()
    s.receive(StreamFrame.parse(event: "message", data: #"{"v":1,"id":"evt_0","scope":"run-a1","seq":0,"entity":"run-a1","entitySeq":1,"type":"run.created","typeVersion":1,"durability":"durable","ts":"2026-12-30T10:00:00Z","epochMs":1798624799000,"projectId":"prj-1","runId":"run-a1","agentId":null,"data":{"runId":"run-a1","goal":"Polish"}}"#), scope: "run-a1")
    s.receive(StreamFrame.parse(event: "message", data: try Self.text(c.spawned)), scope: "run-a1")
    let a = try XCTUnwrap(s.runs["run-a1"]?.agents["agt-boop"])
    XCTAssertEqual(a.profile, "boop")
    XCTAssertEqual(a.task?.firstLine, "Polish the icons")
  }
}
