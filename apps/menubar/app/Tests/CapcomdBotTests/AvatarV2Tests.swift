import Foundation
import XCTest
@testable import CapcomdBot

/// Verifies that the Swift Boop Avatar Engine port matches
/// `packages/bot-avatar/fixtures/catalog-boop.json` and `golden/avatars-boop.json`.
final class AvatarV2Tests: XCTestCase {
  struct GoldenBoop: Decodable {
    struct Case: Decodable {
      let seed, role: String
      let resolved: ResolvedAvatar
    }
    struct Migration: Decodable {
      let raw: [String: JSONAny]
      let parsed: AvatarSpec
    }
    let format: String
    let catalog: String
    let resolvedCases: [Case]
    let team: [ResolvedAvatar]
    let migrations: [Migration]
  }

  /// Loose JSON so migration fixtures can round-trip into `parseProfileAvatar`.
  struct JSONAny: Decodable {
    let value: Any
    init(from decoder: Decoder) throws {
      let c = try decoder.singleValueContainer()
      if c.decodeNil() { value = NSNull() }
      else if let b = try? c.decode(Bool.self) { value = b }
      else if let i = try? c.decode(Int.self) { value = i }
      else if let d = try? c.decode(Double.self) { value = d }
      else if let s = try? c.decode(String.self) { value = s }
      else if let a = try? c.decode([JSONAny].self) { value = a.map(\.value) }
      else if let o = try? c.decode([String: JSONAny].self) { value = o.mapValues(\.value) }
      else { value = NSNull() }
    }
  }

  static let golden: GoldenBoop = {
    let data = try! Data(contentsOf: Fixtures.dir.appendingPathComponent("golden/avatars-boop.json"))
    return try! JSONDecoder().decode(GoldenBoop.self, from: data)
  }()

  func testEmbeddedBoopCatalogMatchesPackageFile() throws {
    let file = try Data(contentsOf: Fixtures.dir.appendingPathComponent("catalog-boop.json"))
    XCTAssertEqual(Data(avatarCatalogBoopJSON.utf8), file,
                   "Sources/CapcomdBot/AvatarCatalogV2JSON.swift is stale: run apps/menubar/app/scripts/gen-bot-catalog.sh")
  }

  func testCatalogBoopDecodesShapesColorsAndSkins() {
    let cat = BoopCatalog.standard
    XCTAssertEqual(cat.format, avatarCatalogBoopFormat)
    XCTAssertEqual(cat.shapes.count, 16)
    XCTAssertEqual(cat.flatColors.count, 12)
    XCTAssertEqual(cat.skins.count, 45)
    XCTAssertEqual(Set(cat.shapes.map(\.id)), Set(AvatarShapeId.allCases))
    XCTAssertEqual(cat.skins.filter { $0.category == .mineral }.count, 10)
  }

  func testGoldenCasesMatchTypeScriptEngine() {
    let g = Self.golden
    XCTAssertEqual(g.format, "avatar-golden-boop/2")
    XCTAssertEqual(g.catalog, BoopCatalog.standard.format)
    for c in g.resolvedCases {
      let got = resolveAvatar(AvatarSpec(seed: c.seed, role: BotRole(normalizing: c.role)))
      XCTAssertEqual(got, c.resolved, "\(c.seed) \(c.role)")
      let scene = avatarScene(got, size: .full)
      XCTAssertFalse(scene.shapes.isEmpty, "\(c.seed) scene")
      XCTAssertEqual(scene.viewBox, 240)
    }
  }

  func testGoldenTeamAndMigrationsMatchTypeScriptEngine() {
    let team = avatarTeam([
      AvatarTeamMember(seed: "agt-pl01", role: "planner"),
      AvatarTeamMember(seed: "agt-ld01", role: "lead", pinned: AvatarSpec(seed: "sec-pin", shape: .hexagon, mode: .skin, skin: .blackLabradorite, view: .threeD, eyeStyle: .capsule, crest: true)),
      AvatarTeamMember(seed: "agt-wk01", role: "worker"),
      AvatarTeamMember(seed: "agt-wk01", role: "worker"),
      AvatarTeamMember(seed: "agt-cr01", role: "critic"),
    ])
    XCTAssertEqual(team.count, Self.golden.team.count)
    for (got, want) in zip(team, Self.golden.team) {
      XCTAssertEqual(got.seed, want.seed)
      XCTAssertEqual(got.name, want.name)
      XCTAssertEqual(got.shape, want.shape)
      XCTAssertEqual(got.skin, want.skin)
      XCTAssertEqual(got.eyeStyle, want.eyeStyle)
    }

    for m in Self.golden.migrations {
      var raw: [String: Any] = [:]
      for (k, v) in m.raw { raw[k] = v.value }
      let parsed = parseProfileAvatar(raw)
      XCTAssertEqual(parsed?.seed, m.parsed.seed)
      XCTAssertEqual(parsed?.shape, m.parsed.shape)
      XCTAssertEqual(parsed?.skin, m.parsed.skin)
      XCTAssertEqual(parsed?.mode, m.parsed.mode)
      XCTAssertEqual(parsed?.view, m.parsed.view)
    }
  }

  func testTraitEditsAndProfileSpecRoundTrip() {
    let base = resolveAvatar(AvatarSpec(seed: "studio-test", role: .planner))
    let shaped = withAvatarTrait(base, key: "shape", value: "heart")
    XCTAssertEqual(shaped.shape, .heart)
    XCTAssertEqual(shaped.seed, "studio-test")
    let spec = toProfileAvatarSpec(shaped)
    XCTAssertEqual(spec.version, 2)
    XCTAssertEqual(spec.shape, .heart)
    XCTAssertEqual(spec.seed, "studio-test")
  }
}
