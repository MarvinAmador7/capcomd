#if canImport(SwiftUI) && os(macOS)
import Foundation
import AppKit
import CoreGraphics
import CapcomdBot
import CapcomdStore

/// Dual-layer conversion helpers shared across CapcomdUI, CapcomdDesk, CapcomdSettings, and CapcomdApp.
package enum AvatarBridge {
  /// Reads the user's global default avatar style from `UIPreferences` (Settings › General › Bot Avatars).
  package static func defaultStyle(from prefs: UIPreferences) -> DefaultAvatarStyle {
    let col = AvatarCollection(normalizing: prefs.defaultAvatarCollection)
    let surf = PartialAvatarSurface(
      finish: SurfaceFinish(normalizing: prefs.defaultAvatarFinish),
      texture: SurfaceTexture(normalizing: prefs.defaultAvatarTexture),
      textureIntensity: nil,
      backdrop: BackdropStyle(normalizing: prefs.defaultAvatarBackdrop)
    )
    return DefaultAvatarStyle(collection: col, surface: surf.isEmpty ? nil : surf)
  }

  /// Converts wire `ProfileAvatar` (CapcomdStore) into engine `AvatarSpec` (CapcomdBot).
  package static func spec(from wire: ProfileAvatar?, role: String? = nil) -> AvatarSpec? {
    guard let wire else { return nil }
    let surf = wire.surface.map {
      PartialAvatarSurface(
        finish: SurfaceFinish(normalizing: $0.finish),
        texture: SurfaceTexture(normalizing: $0.texture),
        textureIntensity: TextureIntensity(normalizing: $0.textureIntensity),
        backdrop: BackdropStyle(normalizing: $0.backdrop)
      )
    }
    return AvatarSpec(
      version: wire.version ?? 2,
      collection: wire.collection.map { AvatarCollection(normalizing: $0) } ?? .pixel,
      seed: wire.seed,
      role: role.map { BotRole(normalizing: $0) },
      palette: wire.palette,
      surface: surf?.isEmpty == true ? nil : surf,
      traits: wire.traits
    )
  }

  /// Converts engine `AvatarSpec` (CapcomdBot) into wire `ProfileAvatar` (CapcomdStore) for PUT `identity.avatar`.
  package static func wire(from spec: AvatarSpec) -> ProfileAvatar {
    let surf = spec.surface.flatMap { s -> ProfileAvatarSurface? in
      guard !s.isEmpty else { return nil }
      return ProfileAvatarSurface(finish: s.finish?.rawValue, texture: s.texture?.rawValue,
                                  textureIntensity: s.textureIntensity?.rawValue, backdrop: s.backdrop?.rawValue)
    }
    return ProfileAvatar(version: spec.version ?? 2, seed: spec.seed, collection: spec.collection?.rawValue,
                         palette: spec.palette, surface: surf, traits: spec.traits)
  }

  /// Resolves a profile's avatar with dual-layer priority:
  /// 1. Explicit v2 profile pin (`wire.isV2Pin`)
  /// 2. User's global default style (from `prefs`) with the profile's seed (or fallback seed)
  /// 3. Default Pixel collection
  package static func resolveProfile(seed fallbackSeed: String, role: String?, avatarSeed: String?, wire: ProfileAvatar?,
                                     prefs: UIPreferences) -> ResolvedAvatar {
    if let spec = spec(from: wire, role: role), spec.isV2Pin {
      return resolveAvatar(spec)
    }
    let effectiveSeed = wire?.seed ?? avatarSeed ?? fallbackSeed
    return resolveAvatar(seed: effectiveSeed, role: role, defaultStyle: defaultStyle(from: prefs))
  }
}

/// Procedural 2.5D CoreGraphics renderer for `AvatarScene` (Retina @2x bitmap output, zero external dependencies).
package enum AvatarRenderer {
  /// Renders an `AvatarScene` into a crisp Retina `NSImage` at `points`×`points` logical size.
  package static func render(_ scene: AvatarScene, points: CGFloat, scale: CGFloat = 2) -> NSImage? {
    let pxW = max(14, Int((points * scale).rounded()))
    let pxH = pxW
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
    guard let ctx = CGContext(data: nil, width: pxW, height: pxH, bitsPerComponent: 8, bytesPerRow: 0,
                              space: colorSpace, bitmapInfo: bitmapInfo.rawValue) else { return nil }

    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)
    ctx.interpolationQuality = .high

    // Flip to top-left origin matching SVG / AvatarScene viewBox coordinates (0...viewBox).
    ctx.translateBy(x: 0, y: CGFloat(pxH))
    ctx.scaleBy(x: CGFloat(pxW) / CGFloat(scene.viewBox), y: -CGFloat(pxH) / CGFloat(scene.viewBox))

    // 1. Backdrop shapes
    for shape in scene.backdropShapes { drawShape(shape, in: ctx, bodyClip: nil, viewBox: scene.viewBox) }

    // 2. Pixel grid (for Pixel collection)
    if let grid = scene.pixelGrid {
      drawPixelGrid(grid, in: ctx)
    }

    // 3. Body & feature shapes (clipped to bodyClip when shape.clipToBody is true)
    for shape in scene.shapes {
      drawShape(shape, in: ctx, bodyClip: shape.clipToBody ? scene.bodyClip : nil, viewBox: scene.viewBox)
    }

    // 4. Finish overlays (ceramic highlights, metallic glint, glass fresnel, blueprint crosshairs & rim)
    for shape in scene.finishShapes {
      drawShape(shape, in: ctx, bodyClip: shape.clipToBody ? scene.bodyClip : nil, viewBox: scene.viewBox)
    }

    // 5. Procedural size-adaptive texture pass
    drawTexture(scene.texturePass, clip: scene.bodyClip, viewBox: scene.viewBox, in: ctx)

    guard let cg = ctx.makeImage() else { return nil }
    let img = NSImage(size: NSSize(width: points, height: points))
    img.addRepresentation(NSBitmapImageRep(cgImage: cg))
    return img
  }

  private static func drawPixelGrid(_ grid: BotGrid, in ctx: CGContext) {
    ctx.saveGState()
    ctx.setShouldAntialias(false)
    let rgba = grid.rgba()
    let w = grid.w, h = grid.h
    for y in 0..<h {
      for x in 0..<w {
        let i = (y * w + x) * 4
        let a = rgba[i + 3]
        if a == 0 { continue }
        ctx.setFillColor(red: CGFloat(rgba[i]) / 255, green: CGFloat(rgba[i + 1]) / 255,
                         blue: CGFloat(rgba[i + 2]) / 255, alpha: CGFloat(a) / 255)
        ctx.fill(CGRect(x: x, y: y, width: 1, height: 1))
      }
    }
    ctx.restoreGState()
  }

  private static func applyClip(_ clip: AvatarClipShape, in ctx: CGContext) {
    let p = CGMutablePath()
    switch clip {
    case let .rect(x, y, w, h, rx):
      let r = min(rx, min(w, h) / 2)
      p.addRoundedRect(in: CGRect(x: x, y: y, width: w, height: h), cornerWidth: r, cornerHeight: r)
    case let .ellipse(cx, cy, rx, ry):
      p.addEllipse(in: CGRect(x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2))
    case let .polygon(pts):
      if let first = pts.first {
        p.move(to: CGPoint(x: first.x, y: first.y))
        for pt in pts.dropFirst() { p.addLine(to: CGPoint(x: pt.x, y: pt.y)) }
        p.closeSubpath()
      }
    }
    ctx.addPath(p)
    ctx.clip()
  }

  private static func drawShape(_ shape: AvatarShape, in ctx: CGContext, bodyClip: AvatarClipShape?, viewBox: Double) {
    ctx.saveGState()
    if let bodyClip { applyClip(bodyClip, in: ctx) }
    if shape.opacity < 1 { ctx.setAlpha(CGFloat(shape.opacity)) }

    if case let .text(x, y, text, size, color, bold) = shape.kind {
      drawText(text, at: CGPoint(x: x, y: y), size: CGFloat(size), hex: color, bold: bold, in: ctx)
      ctx.restoreGState()
      return
    }

    let path = buildPath(shape.kind)
    let bounds = path.boundingBoxOfPath

    if let fill = shape.fill {
      drawFill(fill, path: path, bounds: bounds, in: ctx)
    }
    if let strokeHex = shape.stroke, let sw = shape.strokeWidth, sw > 0 {
      ctx.addPath(path)
      ctx.setStrokeColor(cgColor(hex: strokeHex, alpha: 1))
      ctx.setLineWidth(CGFloat(sw))
      ctx.setLineCap(shape.roundCap ? .round : .butt)
      ctx.setLineJoin(.round)
      ctx.strokePath()
    }
    ctx.restoreGState()
  }

  private static func buildPath(_ kind: AvatarShapeKind) -> CGPath {
    let p = CGMutablePath()
    switch kind {
    case let .rect(x, y, w, h, rx):
      let r = min(rx, min(w, h) / 2)
      if r > 0 { p.addRoundedRect(in: CGRect(x: x, y: y, width: w, height: h), cornerWidth: r, cornerHeight: r) }
      else { p.addRect(CGRect(x: x, y: y, width: w, height: h)) }
    case let .ellipse(cx, cy, rx, ry):
      p.addEllipse(in: CGRect(x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2))
    case let .polygon(pts):
      if let first = pts.first {
        p.move(to: CGPoint(x: first.x, y: first.y))
        for pt in pts.dropFirst() { p.addLine(to: CGPoint(x: pt.x, y: pt.y)) }
        p.closeSubpath()
      }
    case let .line(x1, y1, x2, y2):
      p.move(to: CGPoint(x: x1, y: y1))
      p.addLine(to: CGPoint(x: x2, y: y2))
    case let .arc(cx, cy, r, startDeg, endDeg):
      p.addArc(center: CGPoint(x: cx, y: cy), radius: CGFloat(r),
               startAngle: CGFloat(startDeg * .pi / 180), endAngle: CGFloat(endDeg * .pi / 180), clockwise: false)
    case let .path(ops):
      for op in ops {
        switch op {
        case let .move(x, y): p.move(to: CGPoint(x: x, y: y))
        case let .line(x, y): p.addLine(to: CGPoint(x: x, y: y))
        case let .quad(cx, cy, x, y): p.addQuadCurve(to: CGPoint(x: x, y: y), control: CGPoint(x: cx, y: cy))
        case let .cubic(c1x, c1y, c2x, c2y, x, y):
          p.addCurve(to: CGPoint(x: x, y: y), control1: CGPoint(x: c1x, y: c1y), control2: CGPoint(x: c2x, y: c2y))
        case let .ellipticalArc(cx, cy, rx, ry, startDeg, endDeg, clockwise):
          var t = CGAffineTransform(translationX: CGFloat(cx), y: CGFloat(cy))
            .scaledBy(x: CGFloat(rx), y: CGFloat(ry))
          p.addArc(center: .zero, radius: 1,
                   startAngle: CGFloat(startDeg * .pi / 180), endAngle: CGFloat(endDeg * .pi / 180),
                   clockwise: clockwise, transform: t)
        case .close: p.closeSubpath()
        }
      }
    case .text: break
    }
    return p
  }

  private static func drawFill(_ fill: AvatarFill, path: CGPath, bounds: CGRect, in ctx: CGContext) {
    switch fill {
    case let .solid(color, opacity):
      ctx.addPath(path)
      ctx.setFillColor(cgColor(hex: color, alpha: CGFloat(opacity)))
      ctx.fillPath()
    case let .linear(x1, y1, x2, y2, stops):
      guard let grad = makeGradient(stops) else { return }
      ctx.saveGState()
      ctx.addPath(path)
      ctx.clip()
      let start = CGPoint(x: bounds.minX + CGFloat(x1) * bounds.width, y: bounds.minY + CGFloat(y1) * bounds.height)
      let end = CGPoint(x: bounds.minX + CGFloat(x2) * bounds.width, y: bounds.minY + CGFloat(y2) * bounds.height)
      ctx.drawLinearGradient(grad, start: start, end: end, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
      ctx.restoreGState()
    case let .radial(cx, cy, r, fx, fy, stops):
      guard let grad = makeGradient(stops) else { return }
      ctx.saveGState()
      ctx.addPath(path)
      ctx.clip()
      let center = CGPoint(x: bounds.minX + CGFloat(cx) * bounds.width, y: bounds.minY + CGFloat(cy) * bounds.height)
      let focus = CGPoint(x: bounds.minX + CGFloat(fx ?? cx) * bounds.width, y: bounds.minY + CGFloat(fy ?? cy) * bounds.height)
      let radius = CGFloat(r) * max(bounds.width, bounds.height)
      ctx.drawRadialGradient(grad, startCenter: focus, startRadius: 0, endCenter: center, endRadius: max(0.01, radius),
                             options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
      ctx.restoreGState()
    }
  }

  private static func drawText(_ text: String, at pt: CGPoint, size: CGFloat, hex: String, bold: Bool, in ctx: CGContext) {
    ctx.saveGState()
    // Flip locally back to upright Cocoa text coordinates
    ctx.translateBy(x: pt.x, y: pt.y)
    ctx.scaleBy(x: 1, y: -1)
    let font = NSFont.systemFont(ofSize: size, weight: bold ? .bold : .semibold)
    let color = NSColor(cgColor: cgColor(hex: hex, alpha: 1)) ?? .white
    let attr = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color])
    let line = CTLineCreateWithAttributedString(attr)
    let bounds = CTLineGetBoundsWithOptions(line, [])
    ctx.textPosition = CGPoint(x: -bounds.width / 2 - bounds.origin.x, y: 0)
    CTLineDraw(line, ctx)
    ctx.restoreGState()
  }

  private static func drawTexture(_ pass: AvatarTexturePass, clip: AvatarClipShape?, viewBox: Double, in ctx: CGContext) {
    guard pass.texture != .none else { return }
    let alphaBase: CGFloat = switch pass.intensity { case .low: 0.09; case .med: 0.17; case .high: 0.27 }
    let alpha = alphaBase * CGFloat(pass.lodScale)
    guard alpha > 0.01 else { return }

    ctx.saveGState()
    if let clip { applyClip(clip, in: ctx) }
    let s = viewBox / 100.0

    switch pass.texture {
    case .none: break
    case .grain:
      let count = max(12, Int((64.0 * pass.lodScale).rounded()))
      let dots = textureDots(seedHash: pass.seedHash, count: count)
      for (i, d) in dots.enumerated() {
        let isLight = (i & 1) == 0
        ctx.setFillColor(cgColor(hex: isLight ? "#FFFFFF" : "#000000", alpha: alpha))
        let r = CGFloat(d.r * s)
        ctx.fillEllipse(in: CGRect(x: CGFloat(d.x * s) - r, y: CGFloat(d.y * s) - r, width: r * 2, height: r * 2))
      }
    case .dither:
      let step = max(2.2, 5.2 / max(0.35, pass.lodScale))
      let cell = CGFloat(step * 0.42 * s)
      ctx.setFillColor(cgColor(hex: "#000000", alpha: alpha * 0.85))
      var y = 0.0, row = 0
      while y < 100 {
        var x = (row & 1) == 0 ? 0.0 : step / 2
        while x < 100 {
          ctx.fill(CGRect(x: CGFloat(x * s), y: CGFloat(y * s), width: cell, height: cell))
          x += step
        }
        y += step; row += 1
      }
    case .scanline:
      let step = max(2.8, 5.5 / max(0.35, pass.lodScale))
      ctx.setFillColor(cgColor(hex: "#000000", alpha: alpha * 0.9))
      var y = 0.0
      while y < 100 {
        ctx.fill(CGRect(x: 0, y: CGFloat(y * s), width: CGFloat(viewBox), height: CGFloat(1.3 * s)))
        y += step
      }
    case .brushed:
      let step = max(2.4, 4.2 / max(0.35, pass.lodScale))
      var y = 2.0, i = 0
      while y < 98 {
        ctx.setStrokeColor(cgColor(hex: (i & 1) == 0 ? "#FFFFFF" : "#000000", alpha: alpha * 0.72))
        ctx.setLineWidth(CGFloat(0.7 * s))
        ctx.move(to: CGPoint(x: 0, y: CGFloat(y * s)))
        ctx.addLine(to: CGPoint(x: CGFloat(viewBox), y: CGFloat(y * s)))
        ctx.strokePath()
        y += step; i += 1
      }
    case .grid:
      let step = max(8.0, 12.0 / max(0.5, pass.lodScale))
      ctx.setStrokeColor(cgColor(hex: pass.tint, alpha: alpha * 0.9))
      ctx.setLineWidth(CGFloat(0.65 * s))
      var v = step
      while v < 100 {
        ctx.move(to: CGPoint(x: CGFloat(v * s), y: 0))
        ctx.addLine(to: CGPoint(x: CGFloat(v * s), y: CGFloat(viewBox)))
        ctx.move(to: CGPoint(x: 0, y: CGFloat(v * s)))
        ctx.addLine(to: CGPoint(x: CGFloat(viewBox), y: CGFloat(v * s)))
        v += step
      }
      ctx.strokePath()
    case .holo:
      let stops: [AvatarGradientStop] = [
        .init(0, "#38BDF8", Double(alpha * 1.4)),
        .init(0.35, "#E879F9", Double(alpha * 1.4)),
        .init(0.7, "#FDE047", Double(alpha * 1.2)),
        .init(1, "#34D399", Double(alpha * 1.4)),
      ]
      if let grad = makeGradient(stops) {
        ctx.drawLinearGradient(grad, start: .zero, end: CGPoint(x: CGFloat(viewBox), y: CGFloat(viewBox)), options: [])
      }
    }
    ctx.restoreGState()
  }

  private static func makeGradient(_ stops: [AvatarGradientStop]) -> CGGradient? {
    let cs = CGColorSpaceCreateDeviceRGB()
    let colors = stops.map { cgColor(hex: $0.color, alpha: CGFloat($0.opacity)) } as CFArray
    let locs = stops.map { CGFloat($0.offset) }
    return CGGradient(colorsSpace: cs, colors: colors, locations: locs)
  }

  private static func cgColor(hex: String, alpha: CGFloat) -> CGColor {
    let clean = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    var v: UInt64 = 0
    Scanner(string: clean).scanHexInt64(&v)
    let r, g, b, a: CGFloat
    if clean.count == 8 {
      r = CGFloat((v >> 24) & 0xFF) / 255
      g = CGFloat((v >> 16) & 0xFF) / 255
      b = CGFloat((v >> 8) & 0xFF) / 255
      a = (CGFloat(v & 0xFF) / 255) * alpha
    } else {
      r = CGFloat((v >> 16) & 0xFF) / 255
      g = CGFloat((v >> 8) & 0xFF) / 255
      b = CGFloat(v & 0xFF) / 255
      a = alpha
    }
    return CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [r, g, b, a]) ?? CGColor(gray: 0.5, alpha: alpha)
  }
}
#endif
