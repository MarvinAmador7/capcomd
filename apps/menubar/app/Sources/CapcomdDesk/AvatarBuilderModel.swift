#if canImport(SwiftUI) && os(macOS)
import Foundation
import Observation
import CapcomdBot
import CapcomdStore
import CapcomdUI

/// Studio inspector tabs for the Bot Avatar Builder.
package enum AvatarBuilderTab: String, CaseIterable, Sendable, Identifiable {
  case shape, look, face
  package var id: String { rawValue }
  package var label: String {
    switch self {
    case .shape: "Shape"
    case .look: "Look"
    case .face: "Face"
    }
  }
}

/// Interactive state for the Bot Avatar Builder studio (used from Team profile pages and Proposal cards).
@Observable @MainActor
package final class AvatarBuilderModel {
  package let profileKey: String
  package let profileTitle: String
  package let role: BotRole
  package var tab: AvatarBuilderTab = .shape
  package private(set) var resolved: ResolvedAvatar
  package var seedInput: String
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
  }

  private func commit(_ next: ResolvedAvatar) {
    resolved = next
    seedInput = next.seed
    statusText = "Saved"
    appliedAsDefault = false
    onSave(next)
  }

  private func spec(from av: ResolvedAvatar) -> AvatarSpec {
    AvatarSpec(
      seed: av.seed, role: role, shape: av.shape, roundness: av.roundness, mode: av.mode,
      color: av.color, skin: av.skin, view: av.view, eyeStyle: av.eyeStyle, eyeTint: av.eyeTint,
      knockoutEyes: av.knockoutEyes, crest: av.crest, expression: av.expression
    )
  }

  package func setShape(_ shape: AvatarShapeId) {
    var s = spec(from: resolved); s.shape = shape
    commit(resolveAvatar(s))
  }

  package func setRoundness(_ value: Int) {
    var s = spec(from: resolved); s.roundness = value
    commit(resolveAvatar(s))
  }

  package func setMode(_ mode: AvatarMode) {
    var s = spec(from: resolved); s.mode = mode
    if mode == .flat { s.view = .twoD }
    commit(resolveAvatar(s))
  }

  package func setColor(_ color: String) {
    var s = spec(from: resolved); s.color = color; s.mode = .flat
    commit(resolveAvatar(s))
  }

  package func setSkin(_ skin: AvatarSkinId) {
    var s = spec(from: resolved); s.skin = skin; s.mode = .skin
    commit(resolveAvatar(s))
  }

  package func setView(_ view: AvatarView) {
    var s = spec(from: resolved); s.view = view
    commit(resolveAvatar(s))
  }

  package func setEyeStyle(_ style: AvatarEyeStyle) {
    var s = spec(from: resolved); s.eyeStyle = style
    commit(resolveAvatar(s))
  }

  package func setKnockoutEyes(_ on: Bool) {
    var s = spec(from: resolved); s.knockoutEyes = on
    commit(resolveAvatar(s))
  }

  package func setCrest(_ on: Bool) {
    var s = spec(from: resolved); s.crest = on
    commit(resolveAvatar(s))
  }

  package func setExpression(_ expression: ExpressionId) {
    var s = spec(from: resolved); s.expression = expression
    commit(resolveAvatar(s))
  }

  package func commitSeed(_ raw: String) {
    let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty, clean != resolved.seed else { return }
    var s = spec(from: resolved); s.seed = clean
    commit(resolveAvatar(s))
  }

  package func reroll() {
    let base = TeamKey.split(profileKey).name
    let token = String(UInt32.random(in: 1...UInt32.max), radix: 36)
    commit(resolveAvatar(AvatarSpec(seed: "\(base)-\(token)", role: role)))
  }

  package func resetToAuto() {
    commit(resolveAvatar(AvatarSpec(seed: resolved.seed, role: role)))
  }

  package func applyStyleAsDefault() {
    onApplyDefault(resolved)
    appliedAsDefault = true
    statusText = "Default style updated"
  }

  package func shapePreview(_ shape: AvatarShapeId) -> ResolvedAvatar {
    var s = spec(from: resolved); s.shape = shape
    return resolveAvatar(s)
  }
}
#endif
