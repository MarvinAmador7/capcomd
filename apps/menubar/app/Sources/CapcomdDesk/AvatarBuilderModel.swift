#if canImport(SwiftUI) && os(macOS)
import Foundation
import Observation
import CapcomdBot
import CapcomdStore
import CapcomdUI

/// Studio inspector tabs for the Bot Avatar Builder.
package enum AvatarBuilderTab: String, CaseIterable, Sendable, Identifiable {
  case style, surface, traits
  package var id: String { rawValue }
  package var label: String {
    switch self {
    case .style: "Style"
    case .surface: "Surface"
    case .traits: "Traits"
    }
  }
}

/// Interactive state for the Bot Avatar Builder studio (used from Team profile pages and Proposal cards).
@Observable @MainActor
package final class AvatarBuilderModel {
  package let profileKey: String
  package let profileTitle: String
  package let role: BotRole
  package var tab: AvatarBuilderTab = .style
  package private(set) var resolved: ResolvedAvatar
  package var seedInput: String
  /// Remembered per-collection manual trait pins so switching collections and switching back never loses edits.
  @ObservationIgnored private var remembered: [AvatarCollection: [String: String]] = [:]
  package private(set) var statusText: String = "Auto-saved"
  package private(set) var appliedAsDefault = false
  @ObservationIgnored private let onSave: (ResolvedAvatar) -> Void
  @ObservationIgnored private let onApplyDefault: (ResolvedAvatar) -> Void

  package init(profileKey: String, profileTitle: String, role: BotRole, initial: ResolvedAvatar,
               onSave: @escaping (ResolvedAvatar) -> Void,
               onApplyDefault: @escaping (ResolvedAvatar) -> Void) {
    self.profileKey = profileKey
    self.profileTitle = profileTitle
    self.role = role
    self.resolved = initial
    self.seedInput = initial.seed
    self.onSave = onSave
    self.onApplyDefault = onApplyDefault
    if !initial.overrides.isEmpty {
      remembered[initial.collection] = Self.pinnedTraits(of: initial)
    }
  }

  private static func pinnedTraits(of av: ResolvedAvatar) -> [String: String] {
    var m: [String: String] = [:]
    for k in av.overrides where k != "palette" {
      if let v = av.traits[k] { m[k] = v }
    }
    return m
  }

  private func commit(_ next: ResolvedAvatar) {
    resolved = next
    seedInput = next.seed
    remembered[next.collection] = Self.pinnedTraits(of: next)
    statusText = "Saved"
    appliedAsDefault = false
    onSave(next)
  }

  package func selectCollection(_ col: AvatarCollection) {
    guard col != resolved.collection else { return }
    remembered[resolved.collection] = Self.pinnedTraits(of: resolved)
    let next = switchCollection(resolved, to: col, rememberedTraits: remembered[col])
    commit(next)
  }

  package func applyPreset(_ preset: AvatarPreset) {
    remembered[resolved.collection] = Self.pinnedTraits(of: resolved)
    let spec = AvatarSpec(
      version: 2,
      collection: preset.collection,
      seed: resolved.seed,
      role: role,
      palette: preset.palette ?? (resolved.overrides.contains("palette") ? resolved.palette : nil),
      surface: preset.surface,
      traits: preset.traits
    )
    commit(resolveAvatar(spec))
  }

  package func setFinish(_ finish: SurfaceFinish) {
    var next = resolved
    next.surface.finish = finish
    commit(next)
  }

  package func setTexture(_ texture: SurfaceTexture) {
    var next = resolved
    next.surface.texture = texture
    commit(next)
  }

  package func setTextureIntensity(_ intensity: TextureIntensity) {
    var next = resolved
    next.surface.textureIntensity = intensity
    commit(next)
  }

  package func setBackdrop(_ backdrop: BackdropStyle) {
    var next = resolved
    next.surface.backdrop = backdrop
    commit(next)
  }

  package func setPalette(_ paletteId: String) {
    commit(withAvatarTrait(resolved, slot: "palette", id: paletteId))
  }

  package func setTrait(slot: String, id: String) {
    commit(withAvatarTrait(resolved, slot: slot, id: id))
  }

  package func commitSeed(_ raw: String) {
    let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty, clean != resolved.seed else { return }
    let pinned = Self.pinnedTraits(of: resolved)
    let spec = AvatarSpec(
      version: 2,
      collection: resolved.collection,
      seed: clean,
      role: role,
      palette: resolved.overrides.contains("palette") ? resolved.palette : nil,
      surface: PartialAvatarSurface(
        finish: resolved.surface.finish,
        texture: resolved.surface.texture,
        textureIntensity: resolved.surface.textureIntensity,
        backdrop: resolved.surface.backdrop
      ),
      traits: pinned.isEmpty ? nil : pinned
    )
    commit(resolveAvatar(spec))
  }

  package func reroll() {
    let base = TeamKey.split(profileKey).name
    let token = String(UInt32.random(in: 1...UInt32.max), radix: 36)
    let nextSeed = "\(base)-\(token)"
    let spec = AvatarSpec(
      version: 2,
      collection: resolved.collection,
      seed: nextSeed,
      role: role,
      surface: PartialAvatarSurface(
        finish: resolved.surface.finish,
        texture: resolved.surface.texture,
        textureIntensity: resolved.surface.textureIntensity,
        backdrop: resolved.surface.backdrop
      )
    )
    remembered[resolved.collection] = nil
    commit(resolveAvatar(spec))
  }

  package func resetToAuto() {
    remembered[resolved.collection] = nil
    let spec = AvatarSpec(version: 2, collection: resolved.collection, seed: resolved.seed, role: role)
    commit(resolveAvatar(spec))
  }

  package func applyStyleAsDefault() {
    onApplyDefault(resolved)
    appliedAsDefault = true
    statusText = "Default style updated"
  }

  /// Preview of what this profile looks like under any of the 4 collections (for live collection switcher tiles).
  package func collectionPreview(_ col: AvatarCollection) -> ResolvedAvatar {
    if col == resolved.collection { return resolved }
    return switchCollection(resolved, to: col, rememberedTraits: remembered[col])
  }
}
#endif
