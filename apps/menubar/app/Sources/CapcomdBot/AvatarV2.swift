import Foundation

// Avatar Engine v2 (format "avatar/2"): ported 1:1 from packages/bot-avatar/src/v2-*.ts.
// Supports 4 collections (Pixel, Sculpted, Geometric, Aura), 6 surface finishes, 7 size-adaptive textures,
// 4 backdrops, 10 curated palettes, curated presets, v1 compatibility, and dual-layer resolution.

public let avatarV2Format = "avatar/2"
public let avatarCatalogV2Format = "avatar-catalog/2"

public enum AvatarCollection: String, CaseIterable, Codable, Sendable, Hashable {
  case pixel, sculpted, geometric, aura

  public var label: String {
    switch self {
    case .pixel: "Pixel"
    case .sculpted: "Sculpted"
    case .geometric: "Geometric"
    case .aura: "Aura"
    }
  }

  public init(normalizing raw: String?) {
    self = AvatarCollection(rawValue: (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) ?? .pixel
  }
}

public enum SurfaceFinish: String, CaseIterable, Codable, Sendable, Hashable {
  case flat, matte, ceramic, metallic, glass, blueprint

  public var label: String {
    switch self {
    case .flat: "Flat"
    case .matte: "Matte"
    case .ceramic: "Ceramic"
    case .metallic: "Metallic"
    case .glass: "Glass"
    case .blueprint: "Blueprint"
    }
  }

  public init?(normalizing raw: String?) {
    guard let raw else { return nil }
    self.init(rawValue: raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
  }
}

public enum SurfaceTexture: String, CaseIterable, Codable, Sendable, Hashable {
  case none, grain, dither, scanline, brushed, grid, holo

  public var label: String {
    switch self {
    case .none: "None"
    case .grain: "Grain"
    case .dither: "Dither"
    case .scanline: "Scanline"
    case .brushed: "Brushed"
    case .grid: "Grid"
    case .holo: "Holo"
    }
  }

  public init?(normalizing raw: String?) {
    guard let raw else { return nil }
    self.init(rawValue: raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
  }
}

public enum TextureIntensity: String, CaseIterable, Codable, Sendable, Hashable {
  case low, med, high

  public var label: String {
    switch self {
    case .low: "Low"
    case .med: "Med"
    case .high: "High"
    }
  }

  public init?(normalizing raw: String?) {
    guard let raw else { return nil }
    self.init(rawValue: raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
  }
}

public enum BackdropStyle: String, CaseIterable, Codable, Sendable, Hashable {
  case none, squircle, disc, plinth

  public var label: String {
    switch self {
    case .none: "None"
    case .squircle: "Squircle"
    case .disc: "Disc"
    case .plinth: "Plinth"
    }
  }

  public init?(normalizing raw: String?) {
    guard let raw else { return nil }
    self.init(rawValue: raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
  }
}

public struct AvatarSurface: Codable, Sendable, Hashable {
  public var finish: SurfaceFinish
  public var texture: SurfaceTexture
  public var textureIntensity: TextureIntensity
  public var backdrop: BackdropStyle

  public init(finish: SurfaceFinish = .flat, texture: SurfaceTexture = .none,
              textureIntensity: TextureIntensity = .med, backdrop: BackdropStyle = .none) {
    self.finish = finish; self.texture = texture; self.textureIntensity = textureIntensity; self.backdrop = backdrop
  }
}

public struct PartialAvatarSurface: Codable, Sendable, Hashable {
  public var finish: SurfaceFinish?
  public var texture: SurfaceTexture?
  public var textureIntensity: TextureIntensity?
  public var backdrop: BackdropStyle?

  public init(finish: SurfaceFinish? = nil, texture: SurfaceTexture? = nil,
              textureIntensity: TextureIntensity? = nil, backdrop: BackdropStyle? = nil) {
    self.finish = finish; self.texture = texture; self.textureIntensity = textureIntensity; self.backdrop = backdrop
  }

  public var isEmpty: Bool { finish == nil && texture == nil && textureIntensity == nil && backdrop == nil }
}

/// Wire & profile-serializable avatar specification (`identity.avatar` in profile.yaml).
public struct AvatarSpec: Codable, Sendable, Hashable {
  public var version: Int?
  public var collection: AvatarCollection?
  public var seed: String
  public var role: BotRole?
  public var palette: String?
  public var surface: PartialAvatarSurface?
  public var traits: [String: String]?

  public init(version: Int? = 2, collection: AvatarCollection? = .pixel, seed: String, role: BotRole? = nil,
              palette: String? = nil, surface: PartialAvatarSurface? = nil, traits: [String: String]? = nil) {
    self.version = version; self.collection = collection; self.seed = seed; self.role = role
    self.palette = palette; self.surface = surface; self.traits = traits
  }

  /// Whether this spec pins any v2 style choices beyond a plain v1 `{ seed }`.
  public var isV2Pin: Bool {
    version == 2 || (collection != nil && collection != .pixel) || palette != nil
      || (surface != nil && !(surface!.isEmpty)) || (traits != nil && !(traits!.isEmpty))
  }
}

/// Global user default style stored in Settings (`UIPreferences`) for unpinned agents/profiles.
public struct DefaultAvatarStyle: Codable, Sendable, Hashable {
  public var collection: AvatarCollection
  public var surface: PartialAvatarSurface?

  public init(collection: AvatarCollection = .pixel, surface: PartialAvatarSurface? = nil) {
    self.collection = collection; self.surface = surface
  }
}

/// Fully resolved, deterministic avatar ready for `avatarScene(_:size:)` and rendering.
public struct ResolvedAvatar: Codable, Sendable, Hashable {
  public var format: String
  public var collection: AvatarCollection
  public var seed: String
  public var role: BotRole
  public var name: String
  public var palette: String
  public var surface: AvatarSurface
  public var traits: [String: String]
  public var overrides: [String]

  public init(collection: AvatarCollection, seed: String, role: BotRole, name: String, palette: String,
              surface: AvatarSurface, traits: [String: String], overrides: [String] = []) {
    self.format = avatarV2Format; self.collection = collection; self.seed = seed; self.role = role
    self.name = name; self.palette = palette; self.surface = surface; self.traits = traits; self.overrides = overrides
  }
}

// MARK: - V2 Catalog

public struct AvatarPaletteColors: Codable, Sendable, Hashable {
  public var body0: String
  public var body1: String
  public var body2: String
  public var accent0: String
  public var accent1: String
  public var accent2: String
  public var trim0: String
  public var trim1: String
  public var deep: String
  public var plateInk: String
  public var visor: String
  public var eye: String
  public var eyeGlint: String
  public var blush: String
}

public struct AvatarPaletteEntry: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var label: String
  public var weight: Int?
  public var roles: [String: Int]?
  public var colors: AvatarPaletteColors

  public func weight(for role: BotRole) -> Int { roles?[role.rawValue] ?? weight ?? 4 }
}

public struct AvatarPartOption: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var label: String
  public var weight: Int?
  public var roles: [String: Int]?

  public func weight(for role: BotRole) -> Int { roles?[role.rawValue] ?? weight ?? 4 }
}

public struct AvatarSlotDef: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var label: String
  public var parts: [AvatarPartOption]
}

public struct AvatarCollectionMeta: Codable, Sendable, Hashable {
  public var id: AvatarCollection
  public var label: String
  public var tagline: String
  public var defaultSurface: AvatarSurface
  public var slots: [AvatarSlotDef]
}

public struct AvatarPreset: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var label: String
  public var collection: AvatarCollection
  public var palette: String?
  public var surface: PartialAvatarSurface
  public var traits: [String: String]?
}

public struct AvatarCatalogV2: Decodable, Sendable {
  public var format: String
  public var palettes: [AvatarPaletteEntry]
  public var collections: [AvatarCollection: AvatarCollectionMeta]
  public var presets: [AvatarPreset]

  public static let standard: AvatarCatalogV2 = {
    do { return try AvatarCatalogV2(json: Data(avatarCatalogV2JSON.utf8)) }
    catch { fatalError("CapcomdBot: the embedded v2 catalog does not decode: \(error)") }
  }()

  public init(json: Data) throws {
    self = try JSONDecoder().decode(AvatarCatalogV2.self, from: json)
  }

  enum CodingKeys: String, CodingKey { case format, palettes, collections, presets }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    format = try c.decode(String.self, forKey: .format)
    guard format == avatarCatalogV2Format else { throw BotError.badCatalog("format \(format)") }
    palettes = try c.decode([AvatarPaletteEntry].self, forKey: .palettes)
    let rawCols = try c.decode([String: AvatarCollectionMeta].self, forKey: .collections)
    var cols: [AvatarCollection: AvatarCollectionMeta] = [:]
    for col in AvatarCollection.allCases {
      guard let meta = rawCols[col.rawValue] else { throw BotError.badCatalog("no collection \(col.rawValue)") }
      cols[col] = meta
    }
    collections = cols
    presets = try c.decode([AvatarPreset].self, forKey: .presets)
  }

  public func meta(_ c: AvatarCollection) -> AvatarCollectionMeta { collections[c]! }

  public func paletteColors(_ id: String) -> AvatarPaletteColors {
    (palettes.first { $0.id == id } ?? palettes[0]).colors
  }
}

// MARK: - Resolution & Operations

public func normalizeSurface(_ collection: AvatarCollection, _ s: PartialAvatarSurface?, catalog: AvatarCatalogV2 = .standard) -> AvatarSurface {
  let def = catalog.meta(collection).defaultSurface
  return AvatarSurface(
    finish: s?.finish ?? def.finish,
    texture: s?.texture ?? def.texture,
    textureIntensity: s?.textureIntensity ?? def.textureIntensity,
    backdrop: s?.backdrop ?? def.backdrop
  )
}

private func pickPalette(seed: String, role: BotRole, collection: AvatarCollection, catalog: AvatarCatalogV2) -> String {
  if collection == .pixel { return botTraits(seed: seed, role: role).palette }
  let cands = catalog.palettes.filter { $0.weight(for: role) > 0 }
  guard let idx = rendezvous(seed: seed, slot: "\(collection.rawValue):palette",
                             candidates: cands.map { (id: $0.id, weight: $0.weight(for: role)) }) else {
    return catalog.palettes[0].id
  }
  return cands[idx].id
}

/// Resolve any `AvatarSpec` into a complete, deterministic `ResolvedAvatar` matching TS `resolveAvatar`.
public func resolveAvatar(_ spec: AvatarSpec, catalog: AvatarCatalogV2 = .standard) -> ResolvedAvatar {
  let collection = spec.collection ?? .pixel
  let role = spec.role ?? .other
  let name = botName(seed: spec.seed)
  let surface = normalizeSurface(collection, spec.surface, catalog: catalog)
  let validPalette = spec.palette.flatMap { id in catalog.palettes.contains { $0.id == id } ? id : nil }
  let palette = validPalette ?? pickPalette(seed: spec.seed, role: role, collection: collection, catalog: catalog)
  var overrides: [String] = []
  if validPalette != nil { overrides.append("palette") }

  if collection == .pixel {
    var base = botTraits(seed: spec.seed, role: role)
    if let validPalette, BotCatalog.standard.parts(.palette).contains(where: { $0.id == validPalette }) {
      base = (try? withPart(base, slot: .palette, id: validPalette)) ?? base
    }
    if let req = spec.traits {
      for slotDef in catalog.meta(.pixel).slots {
        if let want = req[slotDef.id], slotDef.parts.contains(where: { $0.id == want }),
           let botSlot = BotSlot(rawValue: slotDef.id) {
          base = (try? withPart(base, slot: botSlot, id: want)) ?? base
          overrides.append(slotDef.id)
        }
      }
    }
    var traits: [String: String] = [:]
    for slotDef in catalog.meta(.pixel).slots {
      if let botSlot = BotSlot(rawValue: slotDef.id) { traits[slotDef.id] = base[botSlot] }
    }
    return ResolvedAvatar(collection: collection, seed: spec.seed, role: role, name: name, palette: palette,
                          surface: surface, traits: traits, overrides: overrides)
  }

  let colDef = catalog.meta(collection)
  var traits: [String: String] = [:]
  for slotDef in colDef.slots {
    if let want = spec.traits?[slotDef.id], slotDef.parts.contains(where: { $0.id == want }) {
      traits[slotDef.id] = want
      overrides.append(slotDef.id)
    } else {
      let weighted = slotDef.parts.filter { $0.weight(for: role) > 0 }
      let list = weighted.isEmpty ? slotDef.parts : weighted
      let idx = rendezvous(seed: spec.seed, slot: "\(collection.rawValue):\(slotDef.id)",
                           candidates: list.map { (id: $0.id, weight: max(1, $0.weight(for: role))) }) ?? 0
      traits[slotDef.id] = list[idx].id
    }
  }
  return ResolvedAvatar(collection: collection, seed: spec.seed, role: role, name: name, palette: palette,
                        surface: surface, traits: traits, overrides: overrides)
}

/// Convenience: resolve a legacy seed + role under an optional global default style.
public func resolveAvatar(seed: String, role: String?, defaultStyle: DefaultAvatarStyle? = nil,
                          catalog: AvatarCatalogV2 = .standard) -> ResolvedAvatar {
  resolveAvatar(AvatarSpec(
    version: 2,
    collection: defaultStyle?.collection ?? .pixel,
    seed: seed,
    role: BotRole(normalizing: role),
    surface: defaultStyle?.surface
  ), catalog: catalog)
}

/// Convert a pixel `ResolvedAvatar` back into v1 `BotTraits`.
public func pixelTraitsOf(_ avatar: ResolvedAvatar) -> BotTraits {
  let v1Pal = BotCatalog.standard.parts(.palette).contains(where: { $0.id == avatar.palette }) ? avatar.palette : "orange"
  var t = botTraits(seed: avatar.seed, role: avatar.role)
  t.palette = v1Pal
  for slot in BotSlot.allCases where slot != .palette {
    if let v = avatar.traits[slot.rawValue] { t[slot] = v }
  }
  return t
}

/// Swap a single trait slot or palette on a `ResolvedAvatar`.
public func withAvatarTrait(_ avatar: ResolvedAvatar, slot: String, id: String,
                            catalog: AvatarCatalogV2 = .standard) -> ResolvedAvatar {
  var overrides = avatar.overrides
  func addOverride(_ k: String) { if !overrides.contains(k) { overrides.append(k) } }

  if slot == "palette" {
    guard catalog.palettes.contains(where: { $0.id == id }) else { return avatar }
    addOverride("palette")
    var pinned: [String: String] = [:]
    for k in overrides where k != "palette" { if let v = avatar.traits[k] { pinned[k] = v } }
    return resolveAvatar(AvatarSpec(
      version: 2, collection: avatar.collection, seed: avatar.seed, role: avatar.role,
      palette: id,
      surface: PartialAvatarSurface(finish: avatar.surface.finish, texture: avatar.surface.texture,
                                    textureIntensity: avatar.surface.textureIntensity, backdrop: avatar.surface.backdrop),
      traits: pinned.isEmpty ? nil : pinned
    ), catalog: catalog)
  }

  let colDef = catalog.meta(avatar.collection)
  guard let slotDef = colDef.slots.first(where: { $0.id == slot }),
        slotDef.parts.contains(where: { $0.id == id }) else { return avatar }
  addOverride(slot)

  if avatar.collection == .pixel, let botSlot = BotSlot(rawValue: slot) {
    let patched = (try? withPart(pixelTraitsOf(avatar), slot: botSlot, id: id)) ?? pixelTraitsOf(avatar)
    var synced: [String: String] = [:]
    for s in colDef.slots { if let bs = BotSlot(rawValue: s.id) { synced[s.id] = patched[bs] } }
    var next = avatar
    next.traits = synced
    next.overrides = overrides
    return next
  }

  var next = avatar
  next.traits[slot] = id
  next.overrides = overrides
  return next
}

/// Switch collection while preserving seed, role, palette override, explicit surface choices, and remembered traits.
public func switchCollection(_ avatar: ResolvedAvatar, to nextCollection: AvatarCollection,
                             rememberedTraits: [String: String]? = nil,
                             catalog: AvatarCatalogV2 = .standard) -> ResolvedAvatar {
  if avatar.collection == nextCollection { return avatar }
  let prevDef = catalog.meta(avatar.collection).defaultSurface
  let nextSurf = avatar.surface == prevDef ? catalog.meta(nextCollection).defaultSurface : avatar.surface
  return resolveAvatar(AvatarSpec(
    version: 2,
    collection: nextCollection,
    seed: avatar.seed,
    role: avatar.role,
    palette: avatar.overrides.contains("palette") ? avatar.palette : nil,
    surface: PartialAvatarSurface(finish: nextSurf.finish, texture: nextSurf.texture,
                                  textureIntensity: nextSurf.textureIntensity, backdrop: nextSurf.backdrop),
    traits: rememberedTraits
  ), catalog: catalog)
}

/// Apply moment overrides (mood, pose, accessory) consistently across all 4 collections.
public func withAvatarOverrides(_ avatar: ResolvedAvatar, mood: BotMood? = nil, pose: String? = nil,
                                accessory: String? = nil, catalog: AvatarCatalogV2 = .standard) -> ResolvedAvatar {
  if mood == nil && pose == nil && accessory == nil { return avatar }
  if avatar.collection == .pixel {
    guard let patched = try? withOverrides(pixelTraitsOf(avatar), mood: mood, pose: pose, accessory: accessory) else { return avatar }
    var traits: [String: String] = [:]
    for s in catalog.meta(.pixel).slots { if let bs = BotSlot(rawValue: s.id) { traits[s.id] = patched[bs] } }
    var next = avatar; next.traits = traits; return next
  }
  var traits = avatar.traits
  switch avatar.collection {
  case .pixel: break
  case .sculpted:
    switch mood {
    case .happy: traits["eyes"] = "happy-arcs"; traits["mouth"] = "grin"
    case .sleepy: traits["eyes"] = "sleepy"; traits["mouth"] = "line"
    case .oops: traits["eyes"] = "ring-optic"; traits["mouth"] = "minimal"
    case .love: traits["eyes"] = "stars"; traits["mouth"] = "smile"
    case nil: break
    }
    if let pose, catalog.meta(.sculpted).slots.first(where: { $0.id == "pose" })?.parts.contains(where: { $0.id == pose }) == true {
      traits["pose"] = pose
    }
    if accessory == "party" && traits["topper"] != "crown" && traits["topper"] != "flag" {
      traits["topper"] = "halo"
    }
  case .geometric:
    switch mood {
    case .happy, .love: traits["core"] = "prism"
    case .sleepy: traits["core"] = "dot"
    case .oops: traits["core"] = "crosshair"
    case nil: break
    }
    if accessory == "party" { traits["orbit"] = "satellites" }
  case .aura:
    switch mood {
    case .happy, .love: traits["core"] = "spark"
    case .sleepy: traits["core"] = "pure"
    case .oops: traits["core"] = "pulse-ring"
    case nil: break
    }
    if accessory == "party" && traits["accent"] != "halo" && traits["accent"] != "beacon" {
      traits["accent"] = "orbit-dot"
    }
  }
  var next = avatar; next.traits = traits; return next
}

/// Whether two avatars read as distinct siblings at a glance.
public func avatarDistinct(_ a: ResolvedAvatar, _ b: ResolvedAvatar) -> Bool {
  if a.name == b.name { return false }
  if a.collection != b.collection { return true }
  let diffs = a.traits.keys.filter { a.traits[$0] != b.traits[$0] }.count
  return a.palette != b.palette ? diffs >= 1 : diffs >= 3
}

public struct AvatarTeamMember: Sendable {
  public var seed: String
  public var role: String?
  public var avatar: AvatarSpec?
  public init(seed: String, role: String? = nil, avatar: AvatarSpec? = nil) {
    self.seed = seed; self.role = role; self.avatar = avatar
  }
}

/// Resolve a team of agents in spawn order with dual-layer resolution:
/// pinned v2 profile avatars are respected verbatim; unpinned agents use `defaultStyle` and stay pairwise distinct.
public func avatarTeam(_ members: [AvatarTeamMember], defaultStyle: DefaultAvatarStyle? = nil,
                       catalog: AvatarCatalogV2 = .standard) -> [ResolvedAvatar] {
  let defCol = defaultStyle?.collection ?? .pixel
  var out: [ResolvedAvatar] = []
  for m in members {
    if let pinned = m.avatar, pinned.isV2Pin {
      var spec = pinned
      spec.role = BotRole(normalizing: m.role ?? pinned.role?.rawValue)
      out.append(resolveAvatar(spec, catalog: catalog))
      continue
    }
    let seed = m.avatar?.seed ?? m.seed
    let role = BotRole(normalizing: m.role)
    var pick: ResolvedAvatar?
    for k in 0..<botTeamTries where pick == nil {
      var cand = resolveAvatar(AvatarSpec(
        version: 2, collection: defCol, seed: k == 0 ? seed : "\(seed)#\(k)", role: role, surface: defaultStyle?.surface
      ), catalog: catalog)
      if out.allSatisfy({ avatarDistinct($0, cand) }) { cand.seed = seed; pick = cand }
    }
    out.append(pick ?? resolveAvatar(AvatarSpec(version: 2, collection: defCol, seed: seed, role: role, surface: defaultStyle?.surface), catalog: catalog))
  }
  return out
}

/// Export a compact `AvatarSpec` suitable for storing in `profile.yaml` (`identity.avatar`).
public func toProfileAvatarSpec(_ avatar: ResolvedAvatar) -> AvatarSpec {
  var pinned: [String: String] = [:]
  for k in avatar.overrides where k != "palette" {
    if let v = avatar.traits[k] { pinned[k] = v }
  }
  return AvatarSpec(
    version: 2,
    collection: avatar.collection,
    seed: avatar.seed,
    role: nil,
    palette: avatar.overrides.contains("palette") ? avatar.palette : nil,
    surface: PartialAvatarSurface(finish: avatar.surface.finish, texture: avatar.surface.texture,
                                  textureIntensity: avatar.surface.textureIntensity, backdrop: avatar.surface.backdrop),
    traits: pinned.isEmpty ? nil : pinned
  )
}
