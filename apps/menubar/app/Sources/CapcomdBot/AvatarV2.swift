import Foundation

// Unified Boop-style Avatar Engine (format "avatar/2"), ported from packages/bot-avatar/src/boop-*.ts.
// 16 cubic-Bezier silhouettes, 12 flat swatches, 45 skins, 3 eye styles, 2D/3D, crest pip, 36 expressions.

public let avatarV2Format = "avatar/2"
public let avatarCatalogBoopFormat = "avatar-catalog-boop/2"
public let avatarViewBox = 240.0
public let avatarCenter = 120.0
public let avatarBaseY = 126.0
public let avatarDefaultRoundness = 52
public let avatarMeniscusMinSize = 40.0

public enum AvatarShapeId: String, CaseIterable, Codable, Sendable, Hashable {
  case squircle, hexagon, cloud, diamond, star, clover, heart, flower
  case drop, bean, onigiri, house, burst, ghost, cat, visor
  public var label: String {
    switch self {
    case .squircle: "Cushion"; case .hexagon: "Hex"; case .cloud: "Cloud"; case .diamond: "Tilt Box"
    case .star: "Spark"; case .clover: "Clover"; case .heart: "Heart"; case .flower: "Bloom"
    case .drop: "Drop"; case .bean: "Bean"; case .onigiri: "Onigiri"; case .house: "House"
    case .burst: "Burst"; case .ghost: "Ghost"; case .cat: "Cat"; case .visor: "Bot Shell"
    }
  }
  public init(normalizing raw: String?) {
    self = AvatarShapeId(rawValue: (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) ?? .squircle
  }
}

public enum AvatarMode: String, CaseIterable, Codable, Sendable, Hashable {
  case flat, skin
  public var label: String { self == .flat ? "Flat" : "Skin" }
}
public enum AvatarView: String, CaseIterable, Codable, Sendable, Hashable {
  case twoD = "2d", threeD = "3d"
  public var label: String { self == .twoD ? "2D" : "3D" }
}
public enum AvatarEyeStyle: String, CaseIterable, Codable, Sendable, Hashable {
  case classic, capsule, wide
  public var label: String {
    switch self { case .classic: "Classic"; case .capsule: "3/4 Capsule"; case .wide: "Wide" }
  }
}
public enum AvatarSkinCategory: String, CaseIterable, Codable, Sendable, Hashable {
  case mineral, glaze, glass, hardware, craft, organic
  public var label: String {
    switch self {
    case .mineral: "Luminous Mineral"; case .glaze: "Glaze"; case .glass: "Glass & Jelly"
    case .hardware: "Hardware"; case .craft: "Craft"; case .organic: "Organic"
    }
  }
}
public enum FlatColorId: String, CaseIterable, Codable, Sendable, Hashable {
  case white, caramel, coral, tangerine, amber, mint, teal, sky, violet, pink, slate, obsidian
  public var label: String {
    switch self {
    case .white: "White"; case .caramel: "Caramel"; case .coral: "Coral"; case .tangerine: "Tangerine"
    case .amber: "Amber"; case .mint: "Mint"; case .teal: "Teal"; case .sky: "Cobalt"
    case .violet: "Violet"; case .pink: "Magenta"; case .slate: "Slate"; case .obsidian: "Obsidian"
    }
  }
}
public enum AvatarSkinId: String, CaseIterable, Codable, Sendable, Hashable {
  case adulariaMoon = "adularia-moon", blackLabradorite = "black-labradorite", fireOpal = "fire-opal"
  case seaGlassJade = "sea-glass-jade", roseKunzite = "rose-kunzite", glacierFluorite = "glacier-fluorite"
  case amethystPhantom = "amethyst-phantom", sunstoneAventurine = "sunstone-aventurine"
  case smokyObsidian = "smoky-obsidian", borealisTourmaline = "borealis-tourmaline"
  case obsidianGlaze = "obsidian-glaze", cobaltGlaze = "cobalt-glaze", amberGlaze = "amber-glaze"
  case matchaGlaze = "matcha-glaze", crimsonGlaze = "crimson-glaze", pearlGlaze = "pearl-glaze"
  case candySunset = "candy-sunset", prismSky = "prism-sky", frostedIce = "frosted-ice"
  case liquidViolet = "liquid-violet", gummyLime = "gummy-lime", amberHoney = "amber-honey"
  case mirrorChrome = "mirror-chrome", aurora
  case crtGreen = "crt-green", emberTerminal = "ember-terminal", brushedTitanium = "brushed-titanium"
  case anodizedCopper = "anodized-copper", carbonWeave = "carbon-weave", blueprintGrid = "blueprint-grid"
  case goldBullion = "gold-bullion"
  case denimStitch = "denim-stitch", corduroyRib = "corduroy-rib", warmOak = "warm-oak"
  case starlightGlitter = "starlight-glitter", holoFoil = "holo-foil", matteClay = "matte-clay", terrazzo
  case citrusSlice = "citrus-slice", kiwiPop = "kiwi-pop", watermelon, cozyCalico = "cozy-calico"
  case midnightNebula = "midnight-nebula", sakuraBloom = "sakura-bloom", matchaLatte = "matcha-latte"
}
public enum ExpressionId: String, CaseIterable, Codable, Sendable, Hashable {
  case idle, bored, observe, input, sleep, wake
  case thinking, ponder
  case waitingOrbit = "waiting-orbit", waitingWave = "waiting-wave", waitingBloom = "waiting-bloom", waitingPulse = "waiting-pulse"
  case toolRun = "tool-run", approval, streaming, listening, speaking
  case affirm, success, failure, refuse, inspect, wary, bow, shake
  case love, surprise, angry, smug, wink, dizzy, bounce, puppy, sneeze, beat, celebrate
}

public struct AvatarSpec: Codable, Sendable, Hashable {
  public var format: String?
  public var version: Int?
  public var seed: String
  public var role: BotRole?
  public var shape: AvatarShapeId?
  public var roundness: Int?
  public var mode: AvatarMode?
  public var color: String?
  public var skin: AvatarSkinId?
  public var view: AvatarView?
  public var eyeStyle: AvatarEyeStyle?
  public var eyeTint: String?
  public var knockoutEyes: Bool?
  public var crest: Bool?
  public var expression: ExpressionId?

  public init(format: String? = "avatar/2", version: Int? = 2, seed: String, role: BotRole? = nil,
              shape: AvatarShapeId? = nil, roundness: Int? = nil, mode: AvatarMode? = nil, color: String? = nil,
              skin: AvatarSkinId? = nil, view: AvatarView? = nil, eyeStyle: AvatarEyeStyle? = nil,
              eyeTint: String? = nil, knockoutEyes: Bool? = nil, crest: Bool? = nil, expression: ExpressionId? = nil) {
    self.format = format; self.version = version; self.seed = seed; self.role = role
    self.shape = shape; self.roundness = roundness; self.mode = mode; self.color = color; self.skin = skin
    self.view = view; self.eyeStyle = eyeStyle; self.eyeTint = eyeTint; self.knockoutEyes = knockoutEyes
    self.crest = crest; self.expression = expression
  }

  public var isV2Pin: Bool {
    shape != nil || roundness != nil || mode != nil || color != nil || skin != nil || view != nil
      || eyeStyle != nil || eyeTint != nil || knockoutEyes != nil || crest != nil || expression != nil
      || (version ?? 1) >= 2
  }
}

public struct DefaultAvatarStyle: Codable, Sendable, Hashable {
  public var mode: AvatarMode?
  public var view: AvatarView?
  public var eyeStyle: AvatarEyeStyle?
  public var knockoutEyes: Bool?
  public var crest: Bool?
  public init(mode: AvatarMode? = nil, view: AvatarView? = nil, eyeStyle: AvatarEyeStyle? = nil,
              knockoutEyes: Bool? = nil, crest: Bool? = nil) {
    self.mode = mode; self.view = view; self.eyeStyle = eyeStyle
    self.knockoutEyes = knockoutEyes; self.crest = crest
  }
}

public struct ResolvedAvatar: Codable, Sendable, Hashable {
  public var format: String
  public var version: Int
  public var seed: String
  public var role: BotRole
  public var name: String
  public var shape: AvatarShapeId
  public var roundness: Int
  public var mode: AvatarMode
  public var color: String
  public var colorHex: String
  public var skin: AvatarSkinId
  public var view: AvatarView
  public var eyeStyle: AvatarEyeStyle
  public var eyeTint: String
  public var resolvedEyeColor: String
  public var knockoutEyes: Bool
  public var crest: Bool
  public var expression: ExpressionId
  public var overrides: [String]
}

public struct AvatarTeamMember: Sendable, Hashable {
  public var seed: String
  public var role: String?
  public var pinned: AvatarSpec?
  public var avatar: AvatarSpec? {
    get { pinned }
    set { pinned = newValue }
  }
  public init(seed: String, role: String? = nil, avatar: AvatarSpec? = nil, pinned: AvatarSpec? = nil) {
    self.seed = seed; self.role = role; self.pinned = pinned ?? avatar
  }
}

public struct CapsuleBias: Codable, Sendable, Hashable { public var dx, dy, tilt: Double }
public struct BoopShapeCatalogEntry: Codable, Sendable, Hashable {
  public var id: AvatarShapeId
  public var label: String
  public var supportsRoundness: Bool?
  public var defaultCrest: Bool
  public var eyeY: Double
  public var eyeScale: Double
  public var capsuleBias: CapsuleBias
  public var slabCount: Int
  public var start: [Double]
  public var segments: [BoopCubicSegment]
  public var minX, maxX, minY, maxY, pipY: Double
}
public struct BoopCubicSegment: Codable, Sendable, Hashable {
  public var cp1: [Double]
  public var cp2: [Double]
  public var to: [Double]
}
public struct FlatColorDef: Codable, Sendable, Hashable {
  public var id: FlatColorId
  public var label: String
  public var hex: String
  public var eye: String
  public var side: String
}
public struct SkinCausticSpec: Codable, Sendable, Hashable {
  public var color: String
  public var addOp, screenOp, cx, cy, rx, ry: Double
}
public struct SkinFresnelSpec: Codable, Sendable, Hashable { public var color: String; public var op: Double }
public struct SkinMeniscusSpec: Codable, Sendable, Hashable {
  public var color: String
  public var lightTopOp, darkTopOp: Double
}
public struct SkinDef: Codable, Sendable, Hashable {
  public var id: AvatarSkinId
  public var name: String
  public var category: AvatarSkinCategory
  public var featured: Bool?
  public var lightingModel: String?
  public var baseGrad: [SkinGradStop]
  public var darkBaseGrad: [SkinGradStop]?
  public var gradDir: [Double]
  public var sideColors: [String]
  public var eyeColor: String
  public var eyeGrad: [String]?
  public var rimTop, rimBot: String
  public var glossOpacity: Double
  public var glowColor, bounceColor: String
  public var haloColor: String?
  public var haloLightOp, haloDarkOp: Double?
  public var caustic: SkinCausticSpec?
  public var fresnel: SkinFresnelSpec?
  public var meniscus: SkinMeniscusSpec?
}
public struct SkinGradStop: Codable, Sendable, Hashable {
  public var offset: Double
  public var color: String
  public init(from decoder: Decoder) throws {
    var c = try decoder.unkeyedContainer()
    offset = try c.decode(Double.self)
    color = try c.decode(String.self)
  }
  public func encode(to encoder: Encoder) throws {
    var c = encoder.unkeyedContainer()
    try c.encode(offset); try c.encode(color)
  }
}
public struct BoopCatalog: Codable, Sendable {
  public var format: String
  public var viewBox, center, baseY: Double
  public var defaultRoundness: Int
  public var shapes: [BoopShapeCatalogEntry]
  public var flatColors: [FlatColorDef]
  public var skins: [SkinDef]
  public static let standard: BoopCatalog = {
    do { return try JSONDecoder().decode(BoopCatalog.self, from: Data(avatarCatalogBoopJSON.utf8)) }
    catch { fatalError("catalog-boop.json: \(error)") }
  }()
  public func shape(_ id: AvatarShapeId) -> BoopShapeCatalogEntry { shapes.first { $0.id == id } ?? shapes[0] }
  public func flat(_ id: String) -> FlatColorDef? { flatColors.first { $0.id.rawValue == id } }
  public func skin(_ id: AvatarSkinId) -> SkinDef { skins.first { $0.id == id } ?? skins[0] }
}

public struct EyeBaseSpec: Sendable, Hashable {
  public var lx, ly, rxPos, ryPos, rx, ry, rot: Double
}

private let hexRE = try! NSRegularExpression(pattern: "^#[0-9A-Fa-f]{6}$")
private func isHex(_ s: String) -> Bool { hexRE.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil }

public func normalizeRoundness(_ v: Int?) -> Int { max(0, min(100, v ?? avatarDefaultRoundness)) }
public func normalizeExpression(_ raw: String?) -> ExpressionId {
  let k = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if k == "puppy-eyes" { return .puppy }
  return ExpressionId(rawValue: k) ?? .idle
}
public func expressionForAgentState(_ state: String?) -> ExpressionId {
  switch (state ?? "").lowercased() {
  case "thinking", "planning": return .thinking
  case "tool", "tool-run", "running": return .toolRun
  case "approval", "waiting": return .approval
  case "streaming", "writing": return .streaming
  case "listening": return .listening
  case "speaking": return .speaking
  case "done", "success", "ok": return .success
  case "error", "failure", "failed": return .failure
  case "refused", "refuse": return .refuse
  case "sleep", "idle-sleep": return .sleep
  default: return .idle
  }
}
public func moodToExpression(_ mood: BotMood?) -> ExpressionId {
  switch mood {
  case .happy: return .success
  case .sleepy: return .sleep
  case .oops: return .failure
  case .love: return .love
  case nil: return .idle
  }
}

private func pickWeighted<T: RawRepresentable>(_ seed: String, slot: String, items: [T], weight: (T) -> Int) -> T where T.RawValue == String {
  var best = items[0]
  var bestScore = -1.0
  for id in items {
    let w = weight(id)
    if w <= 0 { continue }
    let u = (Double(hkey(seed, "boop", slot, id.rawValue)) + 1.0) / 4_294_967_297.0
    let score = pow(u, 1.0 / Double(w))
    if score > bestScore { bestScore = score; best = id }
  }
  return best
}

private func shapeWeight(_ role: BotRole, _ shape: AvatarShapeId) -> Int {
  switch role {
  case .planner: return [.squircle, .cloud, .star, .clover, .flower, .visor].contains(shape) ? 7 : 3
  case .lead: return [.hexagon, .squircle, .diamond, .house, .burst, .visor].contains(shape) ? 7 : 3
  case .critic: return [.diamond, .hexagon, .visor, .onigiri, .cat, .ghost].contains(shape) ? 7 : 3
  default: return 4
  }
}
private func skinWeight(_ role: BotRole, _ skin: SkinDef) -> Int {
  switch role {
  case .planner: return skin.category == .mineral ? 7 : (skin.category == .glass || skin.category == .glaze ? 5 : 3)
  case .lead: return (skin.category == .mineral || skin.category == .glaze) ? 6 : (skin.category == .hardware ? 5 : 3)
  case .critic: return (skin.category == .hardware || skin.category == .mineral) ? 6 : 3
  default: return skin.featured == true ? 5 : 4
  }
}
private func flatColorWeight(_ id: FlatColorId) -> Int { (id == .white || id == .obsidian) ? 2 : 5 }

private let legacyPaletteToColor: [String: FlatColorId] = [
  "orange-purple": .tangerine, "orange": .tangerine, "amber": .amber, "gold": .amber,
  "cobalt": .sky, "blue": .sky, "sky": .sky, "cyan": .teal, "teal": .teal, "mint": .mint,
  "sage": .mint, "emerald": .mint, "coral": .coral, "crimson": .coral, "red": .coral,
  "rose": .pink, "pink": .pink, "magenta": .pink, "violet": .violet, "purple": .violet,
  "indigo": .violet, "slate": .slate, "obsidian": .obsidian, "caramel": .caramel, "warm": .caramel,
  "pearl": .white, "white": .white,
]
private let legacyPaletteToSkin: [String: AvatarSkinId] = [
  "orange-purple": .fireOpal, "amber": .amberGlaze, "cobalt": .cobaltGlaze, "sky": .glacierFluorite,
  "teal": .borealisTourmaline, "mint": .seaGlassJade, "sage": .matchaGlaze, "coral": .fireOpal,
  "crimson": .crimsonGlaze, "rose": .roseKunzite, "violet": .amethystPhantom, "slate": .smokyObsidian,
  "obsidian": .blackLabradorite, "pearl": .adulariaMoon,
]

public func parseProfileAvatar(_ raw: [String: Any]?) -> AvatarSpec? {
  guard let raw, let seed = raw["seed"] as? String, !seed.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
  var spec = AvatarSpec(seed: seed)
  if let v = raw["version"] as? Int { spec.version = v }
  if let s = raw["shape"] as? String, let id = AvatarShapeId(rawValue: s) { spec.shape = id }
  if let r = raw["roundness"] as? Int { spec.roundness = r }
  else if let r = raw["roundness"] as? Double { spec.roundness = Int(r) }
  if let m = raw["mode"] as? String { spec.mode = AvatarMode(rawValue: m) }
  if let c = raw["color"] as? String { spec.color = c }
  if let s = raw["skin"] as? String { spec.skin = AvatarSkinId(rawValue: s) }
  if let v = raw["view"] as? String { spec.view = AvatarView(rawValue: v) }
  if let e = raw["eyeStyle"] as? String { spec.eyeStyle = AvatarEyeStyle(rawValue: e) }
  if let t = raw["eyeTint"] as? String { spec.eyeTint = t }
  if let k = raw["knockoutEyes"] as? Bool { spec.knockoutEyes = k }
  if let c = raw["crest"] as? Bool { spec.crest = c }
  if let e = raw["expression"] as? String { spec.expression = normalizeExpression(e) }
  if spec.shape != nil || spec.roundness != nil || spec.mode != nil || spec.color != nil || spec.skin != nil
      || spec.view != nil || spec.eyeStyle != nil || spec.eyeTint != nil || spec.knockoutEyes != nil
      || spec.crest != nil || spec.expression != nil {
    spec.format = "avatar/2"
    spec.version = 2
    return spec
  }

  let collection = (raw["collection"] as? String)?.lowercased()
  let palette = (raw["palette"] as? String)?.lowercased()
  let surface = raw["surface"] as? [String: Any]
  let finish = (surface?["finish"] as? String)?.lowercased()
  if collection != nil || palette != nil || surface != nil || raw["traits"] != nil {
    if collection == "geometric" { spec.shape = .hexagon }
    else if collection == "sculpted" { spec.shape = .squircle }
    else if collection == "aura" { spec.shape = .cloud }
    if finish == "flat" { spec.mode = .flat; spec.view = .twoD }
    else if finish == "blueprint" { spec.mode = .skin; spec.skin = .blueprintGrid; spec.view = .threeD }
    else if finish == "metallic" { spec.mode = .skin; spec.skin = .brushedTitanium; spec.view = .threeD }
    else if finish == "glass" { spec.mode = .skin; spec.skin = palette.flatMap { legacyPaletteToSkin[$0] } ?? .adulariaMoon; spec.view = .threeD }
    else if finish == "ceramic" { spec.mode = .skin; spec.skin = palette.flatMap { legacyPaletteToSkin[$0] } ?? .cobaltGlaze; spec.view = .threeD }
    else if collection == "aura" { spec.mode = .skin; spec.skin = palette.flatMap { legacyPaletteToSkin[$0] } ?? .borealisTourmaline; spec.view = .threeD }
    if let palette, let col = legacyPaletteToColor[palette] {
      spec.color = col.rawValue
      if spec.skin == nil { spec.skin = legacyPaletteToSkin[palette] }
    }
    spec.version = 2
    return spec
  }
  spec.version = (raw["version"] as? Int) == 2 ? 2 : 1
  return spec
}

public func resolveAvatar(_ spec: AvatarSpec, defaultStyle: DefaultAvatarStyle? = nil, catalog: BoopCatalog = .standard) -> ResolvedAvatar {
  let seed = spec.seed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "capcomd-bot" : spec.seed
  let role = spec.role ?? .other
  var overrides: [String] = []

  let shape: AvatarShapeId
  if let pinned = spec.shape { shape = pinned; overrides.append("shape") }
  else { shape = pickWeighted(seed, slot: "shape:\(role.rawValue)", items: AvatarShapeId.allCases) { shapeWeight(role, $0) } }

  if spec.roundness != nil { overrides.append("roundness") }
  let roundness = normalizeRoundness(spec.roundness)

  let mode: AvatarMode
  if let pinned = spec.mode { mode = pinned; overrides.append("mode") }
  else { mode = defaultStyle?.mode ?? .skin }

  let color: String
  let colorHex: String
  if let raw = spec.color, let flat = catalog.flat(raw) {
    color = flat.id.rawValue; colorHex = flat.hex; overrides.append("color")
  } else if let raw = spec.color, isHex(raw) {
    color = raw.uppercased(); colorHex = raw.uppercased(); overrides.append("color")
  } else {
    let picked = pickWeighted(seed, slot: "color:\(role.rawValue)", items: FlatColorId.allCases, weight: flatColorWeight)
    color = picked.rawValue
    colorHex = catalog.flat(picked.rawValue)?.hex ?? "#E9993A"
  }

  let skin: AvatarSkinId
  if let pinned = spec.skin { skin = pinned; overrides.append("skin") }
  else {
    skin = pickWeighted(seed, slot: "skin:\(role.rawValue)", items: AvatarSkinId.allCases) { id in
      skinWeight(role, catalog.skin(id))
    }
  }

  let view: AvatarView
  if let pinned = spec.view { view = pinned; overrides.append("view") }
  else { view = defaultStyle?.view ?? (mode == .flat ? .twoD : .threeD) }

  let eyeStyle: AvatarEyeStyle
  if let pinned = spec.eyeStyle { eyeStyle = pinned; overrides.append("eyeStyle") }
  else if let d = defaultStyle?.eyeStyle { eyeStyle = d }
  else if mode == .flat {
    eyeStyle = pickWeighted(seed, slot: "eye:\(role.rawValue)", items: AvatarEyeStyle.allCases) { $0 == .capsule ? 6 : ($0 == .classic ? 4 : 2) }
  } else {
    eyeStyle = pickWeighted(seed, slot: "eye:\(role.rawValue)", items: AvatarEyeStyle.allCases) { $0 == .wide ? 2 : 5 }
  }

  if let t = spec.eyeTint, t != "auto" { overrides.append("eyeTint") }
  let eyeTint = (spec.eyeTint?.isEmpty == false) ? spec.eyeTint! : "auto"
  let skinDef = catalog.skin(skin)
  let autoEye = mode == .flat ? (catalog.flat(color)?.eye ?? "#141418") : skinDef.eyeColor
  let resolvedEyeColor = eyeTint == "auto" ? autoEye : eyeTint

  if spec.knockoutEyes != nil { overrides.append("knockoutEyes") }
  let knockoutEyes = spec.knockoutEyes ?? defaultStyle?.knockoutEyes ?? false

  if spec.crest != nil { overrides.append("crest") }
  let defaultCrest: Bool = {
    if let c = defaultStyle?.crest { return c }
    if role == .planner || role == .lead { return true }
    if role == .critic { return false }
    return catalog.shape(shape).defaultCrest
  }()
  let crest = spec.crest ?? defaultCrest

  if spec.expression != nil { overrides.append("expression") }
  let expression = spec.expression ?? .idle

  return ResolvedAvatar(
    format: avatarV2Format, version: 2, seed: seed, role: role, name: botName(seed: seed),
    shape: shape, roundness: roundness, mode: mode, color: color, colorHex: colorHex, skin: skin,
    view: view, eyeStyle: eyeStyle, eyeTint: eyeTint, resolvedEyeColor: resolvedEyeColor,
    knockoutEyes: knockoutEyes, crest: crest, expression: expression, overrides: overrides
  )
}

public func resolveAvatar(seed: String, role: String?, defaultStyle: DefaultAvatarStyle? = nil) -> ResolvedAvatar {
  resolveAvatar(AvatarSpec(seed: seed, role: role.map { BotRole(normalizing: $0) }), defaultStyle: defaultStyle)
}

public func toProfileAvatarSpec(_ avatar: ResolvedAvatar) -> AvatarSpec {
  AvatarSpec(
    seed: avatar.seed, shape: avatar.shape,
    roundness: (avatar.shape == .squircle || avatar.roundness != avatarDefaultRoundness) ? avatar.roundness : nil,
    mode: avatar.mode,
    color: avatar.mode == .flat ? avatar.color : nil,
    skin: avatar.mode == .skin ? avatar.skin : nil,
    view: avatar.view, eyeStyle: avatar.eyeStyle,
    eyeTint: avatar.eyeTint == "auto" ? nil : avatar.eyeTint,
    knockoutEyes: avatar.knockoutEyes ? true : nil,
    crest: avatar.crest,
    expression: avatar.expression == .idle ? nil : avatar.expression
  )
}

public func withAvatarTrait(_ avatar: ResolvedAvatar, key: String, value: String) -> ResolvedAvatar {
  var spec = AvatarSpec(
    seed: avatar.seed, role: avatar.role, shape: avatar.shape, roundness: avatar.roundness, mode: avatar.mode,
    color: avatar.color, skin: avatar.skin, view: avatar.view, eyeStyle: avatar.eyeStyle, eyeTint: avatar.eyeTint,
    knockoutEyes: avatar.knockoutEyes, crest: avatar.crest, expression: avatar.expression
  )
  switch key {
  case "shape": spec.shape = AvatarShapeId(normalizing: value)
  case "roundness": spec.roundness = Int(value)
  case "mode": spec.mode = AvatarMode(rawValue: value)
  case "color", "palette": spec.color = value; spec.mode = .flat
  case "skin": spec.skin = AvatarSkinId(rawValue: value); spec.mode = .skin
  case "view": spec.view = AvatarView(rawValue: value)
  case "eyeStyle", "eyes": spec.eyeStyle = AvatarEyeStyle(rawValue: value)
  case "eyeTint": spec.eyeTint = value
  case "knockoutEyes": spec.knockoutEyes = (value == "true" || value == "1")
  case "crest": spec.crest = (value == "true" || value == "1")
  case "expression": spec.expression = normalizeExpression(value)
  default: break
  }
  return resolveAvatar(spec)
}

public func withAvatarOverrides(_ avatar: ResolvedAvatar, mood: BotMood? = nil, pose: String? = nil, accessory: String? = nil) -> ResolvedAvatar {
  var next = avatar
  if let mood { next.expression = moodToExpression(mood) }
  else if pose == "cheer" || accessory == "party" { next.expression = .celebrate }
  return next
}

public func avatarDistinct(_ a: ResolvedAvatar, _ b: ResolvedAvatar) -> Bool {
  if a.mode != b.mode { return true }
  let same = a.mode == .flat ? a.color == b.color : a.skin == b.skin
  if !same { return true }
  return a.shape != b.shape
}

public func avatarTeam(_ members: [AvatarTeamMember], defaultStyle: DefaultAvatarStyle? = nil) -> [ResolvedAvatar] {
  var out: [ResolvedAvatar] = []
  for m in members {
    let role = BotRole(normalizing: m.role)
    if var spec = m.pinned {
      if spec.role == nil { spec.role = role }
      out.append(resolveAvatar(spec, defaultStyle: defaultStyle))
      continue
    }
    var picked: ResolvedAvatar?
    for t in 0..<32 {
      let seed = t == 0 ? m.seed : "\(m.seed)#\(t)"
      var cand = resolveAvatar(seed: seed, role: role.rawValue, defaultStyle: defaultStyle)
      if out.allSatisfy({ avatarDistinct($0, cand) }) {
        cand.seed = m.seed
        cand.name = botName(seed: m.seed)
        picked = cand
        break
      }
    }
    out.append(picked ?? resolveAvatar(seed: m.seed, role: role.rawValue, defaultStyle: defaultStyle))
  }
  return out
}

public func resolveTeamAvatars(_ members: [AvatarTeamMember], defaultStyle: DefaultAvatarStyle? = nil) -> [ResolvedAvatar] {
  avatarTeam(members, defaultStyle: defaultStyle)
}

public func getEyeBaseSpec(_ eyeStyle: AvatarEyeStyle, shape: BoopShapeCatalogEntry) -> EyeBaseSpec {
  let s = shape.eyeScale == 0 ? 1 : shape.eyeScale
  let baseY = avatarBaseY + shape.eyeY
  if eyeStyle == .capsule {
    let bias = shape.capsuleBias
    let rx = 9.4 * s, ry = 27.0 * s, sep = 42 * s
    let axis = -31.0 * Double.pi / 180
    let cx = avatarCenter + bias.dx
    let cy = baseY + bias.dy
    return EyeBaseSpec(
      lx: cx - cos(axis) * (sep / 2), ly: cy - sin(axis) * (sep / 2),
      rxPos: cx + cos(axis) * (sep / 2), ryPos: cy + sin(axis) * (sep / 2),
      rx: rx, ry: ry, rot: bias.tilt
    )
  }
  if eyeStyle == .wide {
    let sep = 62 * s
    return EyeBaseSpec(lx: avatarCenter - sep / 2, ly: baseY, rxPos: avatarCenter + sep / 2, ryPos: baseY, rx: 20.5 * s, ry: 28 * s, rot: 0)
  }
  let sep = 54 * s
  return EyeBaseSpec(lx: avatarCenter - sep / 2, ly: baseY, rxPos: avatarCenter + sep / 2, ryPos: baseY, rx: 18.5 * s, ry: 22.5 * s, rot: 0)
}

public func squirclePoints(roundness: Int) -> [(Double, Double)] {
  let t = Double(normalizeRoundness(roundness)) / 100
  let exp = 2.0 + pow(1 - t, 1.35) * 4.4
  let width = 178.0, height = 162.0, dy = 2.0
  let rx = width / 2
  let ry = (height + (width - height) * pow(t, 1.35)) / 2
  return (0..<64).map { i in
    let a = -Double.pi / 2 + (Double(i) * 2 * Double.pi) / 64
    let ca = cos(a), sa = sin(a)
    let x = avatarCenter + (ca < 0 ? -1.0 : 1.0) * pow(abs(ca), 2 / exp) * rx
    let y = avatarBaseY + dy + (sa < 0 ? -1.0 : 1.0) * pow(abs(sa), 2 / exp) * ry
    return (x, y)
  }
}

public func smoothCubicSegments(_ pts: [(Double, Double)], tension: Double = 1.0 / 6.0) -> (start: (Double, Double), segments: [BoopCubicSegment]) {
  let n = pts.count
  guard n >= 3 else { return ((0, 0), []) }
  var segs: [BoopCubicSegment] = []
  for i in 0..<n {
    let p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n]
    segs.append(BoopCubicSegment(
      cp1: [p1.0 + (p2.0 - p0.0) * tension, p1.1 + (p2.1 - p0.1) * tension],
      cp2: [p2.0 - (p3.0 - p1.0) * tension, p2.1 - (p3.1 - p1.1) * tension],
      to: [p2.0, p2.1]
    ))
  }
  return (pts[0], segs)
}
