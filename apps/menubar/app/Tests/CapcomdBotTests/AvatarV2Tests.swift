import Foundation
import XCTest
@testable import CapcomdBot

/// Verifies that the Swift Avatar Engine v2 port (`AvatarV2.swift`, `AvatarScene.swift`) matches
/// `packages/bot-avatar/fixtures/catalog-v2.json` and `golden/avatars-v2.json` bit for bit.
final class AvatarV2Tests: XCTestCase {
  struct GoldenV2: Decodable {
    struct Case: Decodable {
      let collection, seed, role: String
      let resolved: ResolvedAvatar
      let fullShapeCount: Int
      let xsShapeCount: Int
      let visorCenter: [Double]
      let accentGlowColor: String
    }
    struct TeamItem: Decodable {
      let seed, name, collection, palette: String
      let traits: [String: String]
    }
    let format: String
    let catalog: String
    let cases: [Case]
    let team: [TeamItem]
    let moment: ResolvedAvatar
  }

  static let golden: GoldenV2 = {
    let data = try! Data(contentsOf: Fixtures.dir.appendingPathComponent("golden/avatars-v2.json"))
    return try! JSONDecoder().decode(GoldenV2.self, from: data)
  }()

  func testEmbeddedV2CatalogMatchesPackageFile() throws {
    let file = try Data(contentsOf: Fixtures.dir.appendingPathComponent("catalog-v2.json"))
    XCTAssertEqual(Data(avatarCatalogV2JSON.utf8), file,
                   "Sources/CapcomdBot/AvatarCatalogV2JSON.swift is stale: run apps/menubar/app/scripts/gen-bot-catalog.sh")
  }

  func testCatalogV2DecodesAllCollectionsAndPresets() {
    let cat = AvatarCatalogV2.standard
    XCTAssertEqual(cat.format, "avatar-catalog/2")
    XCTAssertEqual(cat.palettes.count, 10)
    XCTAssertEqual(Set(cat.collections.keys), Set(AvatarCollection.allCases))
    XCTAssertGreaterThanOrEqual(cat.presets.count, 8)
  }

  func testGoldenCasesMatchTypeScriptEngine() {
    let g = Self.golden
    XCTAssertEqual(g.format, "avatar-golden/2")
    XCTAssertEqual(g.catalog, AvatarCatalogV2.standard.format)
    for c in g.cases {
      let col = AvatarCollection(normalizing: c.collection)
      let got = resolveAvatar(AvatarSpec(version: 2, collection: col, seed: c.seed, role: BotRole(normalizing: c.role)))
      XCTAssertEqual(got, c.resolved, "\(c.collection) \(c.seed) \(c.role)")
      let fullScene = avatarScene(got, size: .full)
      let xsScene = avatarScene(got, size: .xs)
      XCTAssertEqual(fullScene.shapes.count + fullScene.finishShapes.count, c.fullShapeCount, "\(c.collection) \(c.seed) full shapes")
      XCTAssertEqual(xsScene.shapes.count + xsScene.finishShapes.count, c.xsShapeCount, "\(c.collection) \(c.seed) xs shapes")
      XCTAssertEqual(fullScene.visorCenter.x, c.visorCenter[0], accuracy: 0.001, "\(c.collection) \(c.seed) visorCenter.x")
      XCTAssertEqual(fullScene.visorCenter.y, c.visorCenter[1], accuracy: 0.001, "\(c.collection) \(c.seed) visorCenter.y")
      XCTAssertEqual(fullScene.accentGlowColor, c.accentGlowColor, "\(c.collection) \(c.seed) accentGlowColor")
    }
  }

  func testGoldenTeamAndMomentMatchTypeScriptEngine() {
    let team = avatarTeam([
      AvatarTeamMember(seed: "agt-pl01", role: "planner"),
      AvatarTeamMember(seed: "agt-ld01", role: "lead"),
      AvatarTeamMember(seed: "agt-wk01", role: "worker"),
      AvatarTeamMember(seed: "agt-wk01", role: "worker"),
    ], defaultStyle: DefaultAvatarStyle(collection: .sculpted, surface: PartialAvatarSurface(finish: .ceramic, texture: .grain)))
    XCTAssertEqual(team.count, Self.golden.team.count)
    for (got, want) in zip(team, Self.golden.team) {
      XCTAssertEqual(got.seed, want.seed)
      XCTAssertEqual(got.name, want.name)
      XCTAssertEqual(got.collection.rawValue, want.collection)
      XCTAssertEqual(got.palette, want.palette)
      XCTAssertEqual(got.traits, want.traits)
    }

    let moment = withAvatarOverrides(
      resolveAvatar(AvatarSpec(version: 2, collection: .sculpted, seed: "agt-wk02", role: .worker)),
      mood: .happy, pose: "cheer", accessory: "party"
    )
    XCTAssertEqual(moment, Self.golden.moment)
  }

  func testSwitchCollectionPreservesSeedAndRole() {
    let base = resolveAvatar(AvatarSpec(version: 2, collection: .sculpted, seed: "studio-test", role: .planner))
    let switched = switchCollection(base, to: .aura)
    XCTAssertEqual(switched.collection, .aura)
    XCTAssertEqual(switched.seed, "studio-test")
    XCTAssertEqual(switched.name, base.name)
    XCTAssertEqual(switched.role, .planner)
    let spec = toProfileAvatarSpec(switched)
    XCTAssertEqual(spec.version, 2)
    XCTAssertEqual(spec.collection, .aura)
    XCTAssertEqual(spec.seed, "studio-test")
  }
}
