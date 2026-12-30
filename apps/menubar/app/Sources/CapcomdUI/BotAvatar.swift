#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdBot

/// Bot avatars (v1 pixel grid + v2 procedural 2.5D AvatarScene):
/// Pure flat/default Pixel bots use exact 1-pixel-per-cell bitmaps with `.interpolation(.none)`;
/// Sculpted, Geometric, Aura, and styled Pixel bots render via Retina CoreGraphics `AvatarRenderer`.
@MainActor
package enum BotImages {
  package struct Key: Hashable { let traits: BotTraits; let size: BotSize }
  package struct V2Key: Hashable { let avatar: ResolvedAvatar; let size: BotSize; let points: Int }
  private static var cache: [Key: NSImage] = [:]
  private static var v2Cache: [V2Key: NSImage] = [:]

  package static func clear() {
    cache.removeAll()
    v2Cache.removeAll()
  }

  /// One device pixel per cell; the view scales it by a whole factor with `.interpolation(.none)`.
  package static func image(_ traits: BotTraits, size: BotSize) -> NSImage? {
    let key = Key(traits: traits, size: size)
    if let hit = cache[key] { return hit }
    guard let grid = try? botGrid(traits, size: size, catalog: .standard), let cg = cgImage(rgba: grid.rgba(), w: grid.w, h: grid.h) else { return nil }
    let img = NSImage(cgImage: cg, size: NSSize(width: grid.w, height: grid.h))
    if cache.count > 512 { cache.removeAll() }
    cache[key] = img
    return img
  }

  /// Renders a `ResolvedAvatar` (any of the 4 collections) with LRU-style cap at 512 entries.
  package static func image(_ avatar: ResolvedAvatar, size: BotSize, points: CGFloat? = nil) -> NSImage? {
    if isPureV1Pixel(avatar) {
      return image(pixelTraitsOf(avatar), size: size)
    }
    let pt = points ?? CGFloat(BotAvatar.cells(size))
    let key = V2Key(avatar: avatar, size: size, points: max(14, Int(pt.rounded())))
    if let hit = v2Cache[key] { return hit }
    let scene = avatarScene(avatar, size: size)
    guard let img = AvatarRenderer.render(scene, points: pt, scale: 2) else { return nil }
    if v2Cache.count > 512 { v2Cache.removeAll() }
    v2Cache[key] = img
    return img
  }

  /// Whether a `ResolvedAvatar` can take the exact zero-interpolation v1 pixel fast path.
  package static func isPureV1Pixel(_ avatar: ResolvedAvatar) -> Bool {
    guard avatar.collection == .pixel else { return false }
    guard BotCatalog.standard.parts(.palette).contains(where: { $0.id == avatar.palette }) else { return false }
    return avatar.surface.finish == .flat
      && (avatar.surface.texture == .dither || avatar.surface.texture == .none)
      && avatar.surface.backdrop == .none
  }

  /// A 1-bit mask as a template image (opaque where set), `cell` points per cell, drawn at 2 device pixels per point.
  package static func template(_ mask: BotMask, cell: CGFloat = 1) -> NSImage {
    let scale = 2, w = mask.w * scale, h = mask.h * scale
    var px = [UInt8](repeating: 0, count: w * h * 4)
    for y in 0..<h { for x in 0..<w where mask[x / scale, y / scale] { px[(y * w + x) * 4 + 3] = 255 } }
    let img = NSImage(size: NSSize(width: CGFloat(mask.w) * cell, height: CGFloat(mask.h) * cell))
    if let cg = cgImage(rgba: px, w: w, h: h) { img.addRepresentation(NSBitmapImageRep(cgImage: cg)) }
    img.isTemplate = true
    return img
  }

  private static func cgImage(rgba: [UInt8], w: Int, h: Int) -> CGImage? {
    guard let provider = CGDataProvider(data: Data(rgba) as CFData) else { return nil }
    return CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                   bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue), provider: provider, decode: nil, shouldInterpolate: false,
                   intent: .defaultIntent)
  }
}

/// An agent's bot at one of the three sizes: xs 14 pt (tree rows, mentions), small 24 pt (thread header, handoff),
/// full 64 pt (moments). Decorative next to text that already names the agent.
package struct BotAvatar: View {
  package let traits: BotTraits?
  package let avatar: ResolvedAvatar?
  package let size: BotSize
  /// Points per cell: xs 14 and small 24 at 1, full 32 at 2 (64 pt).
  package var cell: CGFloat = 1

  package init(traits: BotTraits?, size: BotSize, cell: CGFloat = 1) {
    self.traits = traits; self.avatar = nil; self.size = size; self.cell = cell
  }

  package init(avatar: ResolvedAvatar?, size: BotSize, cell: CGFloat = 1) {
    self.traits = nil; self.avatar = avatar; self.size = size; self.cell = cell
  }

  package init(avatar: ResolvedAvatar?, traits: BotTraits?, size: BotSize, cell: CGFloat = 1) {
    self.traits = traits; self.avatar = avatar; self.size = size; self.cell = cell
  }

  package var body: some View {
    let side = CGFloat(Self.cells(size)) * cell
    Group {
      if let avatar, let img = BotImages.image(avatar, size: size, points: side) {
        if BotImages.isPureV1Pixel(avatar) {
          Image(nsImage: img).interpolation(.none).resizable().frame(width: side, height: side)
        } else {
          Image(nsImage: img).interpolation(.high).resizable().frame(width: side, height: side)
        }
      } else if let traits, let img = BotImages.image(traits, size: size) {
        Image(nsImage: img).interpolation(.none).resizable().frame(width: side, height: side)
      } else {
        Color.clear.frame(width: side, height: side)
      }
    }
    .accessibilityHidden(true)
  }

  package static func cells(_ s: BotSize) -> Int { switch s { case .xs: 14; case .small: 24; case .full: 32 } }
}
#endif
