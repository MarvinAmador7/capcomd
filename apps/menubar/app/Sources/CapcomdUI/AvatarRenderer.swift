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
    DefaultAvatarStyle(
      mode: prefs.defaultAvatarMode.flatMap { AvatarMode(rawValue: $0) },
      view: prefs.defaultAvatarView.flatMap { AvatarView(rawValue: $0) },
      eyeStyle: prefs.defaultAvatarEyeStyle.flatMap { AvatarEyeStyle(rawValue: $0) },
      knockoutEyes: prefs.defaultAvatarKnockoutEyes,
      crest: prefs.defaultAvatarCrest
    )
  }

  /// Converts wire `ProfileAvatar` (CapcomdStore) into engine `AvatarSpec` (CapcomdBot).
  package static func spec(from wire: ProfileAvatar?, fallbackSeed: String? = nil, role: String? = nil) -> AvatarSpec? {
    _ = fallbackSeed
    return specBody(from: wire, role: role)
  }

  private static func specBody(from wire: ProfileAvatar?, role: String? = nil) -> AvatarSpec? {
    guard let wire else { return nil }
    var raw: [String: Any] = ["seed": wire.seed]
    if let v = wire.version { raw["version"] = v }
    if let s = wire.shape { raw["shape"] = s }
    if let r = wire.roundness { raw["roundness"] = r }
    if let m = wire.mode { raw["mode"] = m }
    if let c = wire.color { raw["color"] = c }
    if let s = wire.skin { raw["skin"] = s }
    if let v = wire.view { raw["view"] = v }
    if let e = wire.eyeStyle { raw["eyeStyle"] = e }
    if let t = wire.eyeTint { raw["eyeTint"] = t }
    if let k = wire.knockoutEyes { raw["knockoutEyes"] = k }
    if let c = wire.crest { raw["crest"] = c }
    if let e = wire.expression { raw["expression"] = e }
    if let c = wire.collection { raw["collection"] = c }
    if let p = wire.palette { raw["palette"] = p }
    if let s = wire.surface {
      var so: [String: Any] = [:]
      if let f = s.finish { so["finish"] = f }
      if let t = s.texture { so["texture"] = t }
      raw["surface"] = so
    }
    if let t = wire.traits { raw["traits"] = t }
    guard var spec = parseProfileAvatar(raw) else { return nil }
    spec.role = role.map { BotRole(normalizing: $0) }
    return spec
  }

  /// Converts a resolved Boop avatar into wire `ProfileAvatar` for PUT `identity.avatar`.
  package static func profileAvatar(from avatar: ResolvedAvatar) -> ProfileAvatar {
    let spec = toProfileAvatarSpec(avatar)
    return ProfileAvatar(
      version: 2, seed: spec.seed, shape: spec.shape?.rawValue, roundness: spec.roundness,
      mode: spec.mode?.rawValue, color: spec.color, skin: spec.skin?.rawValue, view: spec.view?.rawValue,
      eyeStyle: spec.eyeStyle?.rawValue, eyeTint: spec.eyeTint, knockoutEyes: spec.knockoutEyes,
      crest: spec.crest, expression: spec.expression?.rawValue
    )
  }

  package static func wire(from spec: AvatarSpec) -> ProfileAvatar {
    ProfileAvatar(
      version: spec.version ?? 2, seed: spec.seed, shape: spec.shape?.rawValue, roundness: spec.roundness,
      mode: spec.mode?.rawValue, color: spec.color, skin: spec.skin?.rawValue, view: spec.view?.rawValue,
      eyeStyle: spec.eyeStyle?.rawValue, eyeTint: spec.eyeTint, knockoutEyes: spec.knockoutEyes,
      crest: spec.crest, expression: spec.expression?.rawValue,
      collection: nil, palette: nil, surface: nil, traits: nil
    )
  }

  /// Resolves a profile's avatar with dual-layer priority:
  /// 1. Explicit Boop / legacy v2 profile pin
  /// 2. User's global default style with the profile's seed
  package static func resolve(seed fallbackSeed: String, role: String?, profileAvatar wire: ProfileAvatar?,
                              defaultStyle: DefaultAvatarStyle) -> ResolvedAvatar {
    if let spec = specBody(from: wire, role: role), spec.isV2Pin {
      return resolveAvatar(spec, defaultStyle: defaultStyle)
    }
    let effectiveSeed = wire?.seed ?? fallbackSeed
    return resolveAvatar(seed: effectiveSeed, role: role, defaultStyle: defaultStyle)
  }

  package static func resolveProfile(seed fallbackSeed: String, role: String?, avatarSeed: String?, wire: ProfileAvatar?,
                                     prefs: UIPreferences) -> ResolvedAvatar {
    resolve(seed: wire?.seed ?? avatarSeed ?? fallbackSeed, role: role, profileAvatar: wire, defaultStyle: defaultStyle(from: prefs))
  }

  package static func applyDefaultStyle(_ avatar: ResolvedAvatar, to prefs: UIPreferences) {
    prefs.defaultAvatarMode = avatar.mode.rawValue
    prefs.defaultAvatarView = avatar.view.rawValue
    prefs.defaultAvatarEyeStyle = avatar.eyeStyle.rawValue
    prefs.defaultAvatarKnockoutEyes = avatar.knockoutEyes
    prefs.defaultAvatarCrest = avatar.crest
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

    for shape in scene.backdropShapes { drawShape(shape, in: ctx, bodyClip: nil, viewBox: scene.viewBox) }
    for shape in scene.shapes {
      drawShape(shape, in: ctx, bodyClip: shape.clipToBody ? scene.bodyClip : nil, viewBox: scene.viewBox)
    }
    for shape in scene.finishShapes {
      drawShape(shape, in: ctx, bodyClip: shape.clipToBody ? scene.bodyClip : nil, viewBox: scene.viewBox)
    }

    guard let cg = ctx.makeImage() else { return nil }
    let img = NSImage(size: NSSize(width: points, height: points))
    img.addRepresentation(NSBitmapImageRep(cgImage: cg))
    return img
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
    case let .path(ops):
      p.addPath(buildPath(.path(ops)))
    }
    ctx.addPath(p)
    ctx.clip()
  }

  private static func drawShape(_ shape: AvatarShape, in ctx: CGContext, bodyClip: AvatarClipShape?, viewBox: Double) {
    ctx.saveGState()
    if let bodyClip { applyClip(bodyClip, in: ctx) }
    if shape.rotateDeg != 0 {
      ctx.translateBy(x: CGFloat(shape.rotateCX), y: CGFloat(shape.rotateCY))
      ctx.rotate(by: CGFloat(shape.rotateDeg * .pi / 180))
      ctx.translateBy(x: CGFloat(-shape.rotateCX), y: CGFloat(-shape.rotateCY))
    }
    if shape.tx != 0 || shape.ty != 0 || shape.sx != 1 || shape.sy != 1 {
      ctx.translateBy(x: CGFloat(shape.tx), y: CGFloat(shape.ty))
      ctx.scaleBy(x: CGFloat(shape.sx), y: CGFloat(shape.sy))
    }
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

  private static func makeGradient(_ stops: [AvatarGradientStop]) -> CGGradient? {
    let cs = CGColorSpaceCreateDeviceRGB()
    let colors = stops.map { cgColor(hex: $0.color, alpha: CGFloat($0.opacity)) } as CFArray
    let locs = stops.map { CGFloat($0.offset) }
    return CGGradient(colorsSpace: cs, colors: colors, locations: locs)
  }

  private static func cgColor(hex: String, alpha: CGFloat) -> CGColor {
    if hex.hasPrefix("rgb") {
      let paint = parsePaint(hex)
      return cgColor(hex: paint.hex, alpha: alpha * CGFloat(paint.opacity))
    }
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
