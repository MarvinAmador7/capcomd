import Foundation

// Declarative AvatarScene IR compiler (format "avatar-scene/2"), ported 1:1 from packages/bot-avatar/src/v2-engine.ts.
// Foundation-only so it runs in pure Swift tests on any platform; CapcomdUI renders AvatarScene via CoreGraphics.

public let avatarSceneFormat = "avatar-scene/2"

public struct AvatarGradientStop: Sendable, Hashable {
  public var offset: Double
  public var color: String
  public var opacity: Double
  public init(_ offset: Double, _ color: String, _ opacity: Double = 1) {
    self.offset = offset; self.color = color; self.opacity = opacity
  }
}

public enum AvatarFill: Sendable, Hashable {
  case solid(color: String, opacity: Double = 1)
  case linear(x1: Double, y1: Double, x2: Double, y2: Double, stops: [AvatarGradientStop])
  case radial(cx: Double, cy: Double, r: Double, fx: Double?, fy: Double?, stops: [AvatarGradientStop])
}

public struct AvatarPoint: Sendable, Hashable {
  public var x: Double
  public var y: Double
  public init(_ x: Double, _ y: Double) { self.x = x; self.y = y }
}

public enum AvatarPathOp: Sendable, Hashable {
  case move(Double, Double)
  case line(Double, Double)
  case quad(cx: Double, cy: Double, x: Double, y: Double)
  case cubic(c1x: Double, c1y: Double, c2x: Double, c2y: Double, x: Double, y: Double)
  case ellipticalArc(cx: Double, cy: Double, rx: Double, ry: Double, startDeg: Double, endDeg: Double, clockwise: Bool)
  case close
}

public enum AvatarClipShape: Sendable, Hashable {
  case rect(x: Double, y: Double, w: Double, h: Double, rx: Double)
  case ellipse(cx: Double, cy: Double, rx: Double, ry: Double)
  case polygon([AvatarPoint])
}

public enum AvatarShapeKind: Sendable, Hashable {
  case rect(x: Double, y: Double, w: Double, h: Double, rx: Double)
  case ellipse(cx: Double, cy: Double, rx: Double, ry: Double)
  case polygon([AvatarPoint])
  case path([AvatarPathOp])
  case line(x1: Double, y1: Double, x2: Double, y2: Double)
  case arc(cx: Double, cy: Double, r: Double, startDeg: Double, endDeg: Double)
  case text(x: Double, y: Double, text: String, size: Double, color: String, bold: Bool)
}

public struct AvatarShape: Sendable, Hashable {
  public var kind: AvatarShapeKind
  public var fill: AvatarFill?
  public var stroke: String?
  public var strokeWidth: Double?
  public var roundCap: Bool
  public var opacity: Double
  public var clipToBody: Bool

  public init(_ kind: AvatarShapeKind, fill: AvatarFill? = nil, stroke: String? = nil, strokeWidth: Double? = nil,
              roundCap: Bool = false, opacity: Double = 1, clipToBody: Bool = false) {
    self.kind = kind; self.fill = fill; self.stroke = stroke; self.strokeWidth = strokeWidth
    self.roundCap = roundCap; self.opacity = opacity; self.clipToBody = clipToBody
  }
}

public struct AvatarTexturePass: Sendable, Hashable {
  public var texture: SurfaceTexture
  public var intensity: TextureIntensity
  public var seedHash: UInt32
  public var tint: String
  public var lodScale: Double
}

public struct AvatarScene: Sendable {
  public var format: String
  public var collection: AvatarCollection
  public var size: BotSize
  public var viewBox: Double
  public var surface: AvatarSurface
  public var palette: AvatarPaletteColors
  public var pixelGrid: BotGrid?
  public var backdropShapes: [AvatarShape]
  public var bodyClip: AvatarClipShape?
  public var shapes: [AvatarShape]
  public var finishShapes: [AvatarShape]
  public var texturePass: AvatarTexturePass
  public var visorCenter: AvatarPoint
  public var accentGlowColor: String
}

private let bpBg = "#0B192C"
private let bpStroke = "#5EE6FF"
private let bpDim = "#295C88"

private func r2(_ n: Double) -> Double { (n * 100).rounded() / 100 }
private func lodScale(_ size: BotSize) -> Double { switch size { case .xs: 0.28; case .small: 0.65; case .full: 1.0 } }

private func backdropShapes(_ style: BackdropStyle, _ pal: AvatarPaletteColors, _ finish: SurfaceFinish, _ vb: Double) -> [AvatarShape] {
  if style == .none { return [] }
  let s = vb / 100.0
  let bgFill: AvatarFill = finish == .blueprint
    ? .solid(color: "#081424")
    : .linear(x1: 0, y1: 0, x2: 1, y2: 1, stops: [.init(0, pal.deep, 0.96), .init(1, "#0B0D14", 0.96)])
  let stroke = finish == .blueprint ? bpStroke : pal.body0
  switch style {
  case .none: return []
  case .squircle:
    return [AvatarShape(.rect(x: r2(3 * s), y: r2(3 * s), w: r2(94 * s), h: r2(94 * s), rx: r2(22 * s)),
                        fill: bgFill, stroke: stroke, strokeWidth: r2(1.4 * s), opacity: 0.95)]
  case .disc:
    return [AvatarShape(.ellipse(cx: r2(50 * s), cy: r2(50 * s), rx: r2(47 * s), ry: r2(47 * s)),
                        fill: bgFill, stroke: stroke, strokeWidth: r2(1.4 * s), opacity: 0.95)]
  case .plinth:
    return [
      AvatarShape(.ellipse(cx: r2(50 * s), cy: r2(89 * s), rx: r2(34 * s), ry: r2(7 * s)), fill: .solid(color: "#05070B", opacity: 0.48)),
      AvatarShape(.ellipse(cx: r2(50 * s), cy: r2(86 * s), rx: r2(32 * s), ry: r2(6.5 * s)),
                  fill: .linear(x1: 0, y1: 0, x2: 1, y2: 0, stops: [.init(0, pal.body2, 0.9), .init(0.5, pal.body0, 0.95), .init(1, pal.deep, 0.9)]),
                  stroke: stroke, strokeWidth: r2(0.9 * s)),
    ]
  }
}

private func bodyMaterialFill(_ finish: SurfaceFinish, _ pal: AvatarPaletteColors) -> AvatarFill {
  switch finish {
  case .flat: return .solid(color: pal.body1)
  case .matte:
    return .radial(cx: 0.34, cy: 0.28, r: 0.8, fx: 0.3, fy: 0.24,
                   stops: [.init(0, pal.body0), .init(0.55, pal.body1), .init(1, pal.body2)])
  case .ceramic:
    return .radial(cx: 0.3, cy: 0.22, r: 0.82, fx: 0.28, fy: 0.2,
                   stops: [.init(0, "#FFFFFF", 0.92), .init(0.16, pal.body0), .init(0.56, pal.body1), .init(0.92, pal.body2), .init(1, pal.deep)])
  case .metallic:
    return .linear(x1: 0.1, y1: 0.05, x2: 0.92, y2: 0.95,
                   stops: [.init(0, pal.body2), .init(0.22, pal.body0), .init(0.4, "#FFFFFF", 0.94), .init(0.56, pal.body1), .init(0.8, pal.body2), .init(1, pal.body0)])
  case .glass:
    return .radial(cx: 0.32, cy: 0.26, r: 0.8, fx: nil, fy: nil,
                   stops: [.init(0, "#FFFFFF", 0.62), .init(0.25, pal.body0, 0.62), .init(0.68, pal.body1, 0.56), .init(1, pal.body2, 0.78)])
  case .blueprint:
    return .solid(color: bpBg, opacity: 0.96)
  }
}

private func finishOverlay(_ finish: SurfaceFinish, _ clip: AvatarClipShape, _ pal: AvatarPaletteColors, _ size: BotSize) -> [AvatarShape] {
  var out: [AvatarShape] = []
  let strokeScale = size == .xs ? 1.4 : 1.0
  switch finish {
  case .ceramic:
    out.append(AvatarShape(.ellipse(cx: 36, cy: 29, rx: 14, ry: 7.5),
                           fill: .radial(cx: 0.5, cy: 0.4, r: 0.6, fx: nil, fy: nil, stops: [.init(0, "#FFFFFF", 0.78), .init(1, "#FFFFFF", 0)]), clipToBody: true))
    out.append(AvatarShape(.ellipse(cx: 66, cy: 76, rx: 22, ry: 8),
                           fill: .radial(cx: 0.5, cy: 0.5, r: 0.6, fx: nil, fy: nil, stops: [.init(0, pal.body0, 0.42), .init(1, pal.body0, 0)]), clipToBody: true))
  case .metallic:
    out.append(AvatarShape(.polygon([.init(10, 0), .init(34, 0), .init(72, 100), .init(48, 100)]),
                           fill: .linear(x1: 0, y1: 0, x2: 1, y2: 0, stops: [.init(0, "#FFFFFF", 0), .init(0.5, "#FFFFFF", 0.34), .init(1, "#FFFFFF", 0)]), clipToBody: true))
  case .glass:
    out.append(AvatarShape(.ellipse(cx: 35, cy: 28, rx: 18, ry: 9),
                           fill: .linear(x1: 0, y1: 0, x2: 0, y2: 1, stops: [.init(0, "#FFFFFF", 0.72), .init(1, "#FFFFFF", 0)]), clipToBody: true))
    out.append(AvatarShape(.ellipse(cx: 50, cy: 84, rx: 28, ry: 9),
                           fill: .radial(cx: 0.5, cy: 0.5, r: 0.6, fx: nil, fy: nil, stops: [.init(0, pal.eye, 0.38), .init(1, pal.eye, 0)]), clipToBody: true))
  case .blueprint:
    out.append(AvatarShape(.line(x1: 50, y1: 6, x2: 50, y2: 94), stroke: bpDim, strokeWidth: 0.6, opacity: 0.6, clipToBody: true))
    out.append(AvatarShape(.line(x1: 6, y1: 50, x2: 94, y2: 50), stroke: bpDim, strokeWidth: 0.6, opacity: 0.6, clipToBody: true))
  case .flat, .matte: break
  }

  let rimColor: String = switch finish {
  case .blueprint: bpStroke
  case .glass, .ceramic: "#FFFFFF"
  case .metallic: "#F8FAFC"
  case .flat, .matte: pal.deep
  }
  let rimOpacity: Double = switch finish {
  case .blueprint: 0.95
  case .glass: 0.75
  case .metallic: 0.55
  case .ceramic: 0.34
  case .flat, .matte: 0.25
  }
  let rimWidth = (finish == .blueprint ? 1.8 : finish == .glass ? 1.6 : 1.1) * strokeScale
  switch clip {
  case let .rect(x, y, w, h, rx):
    out.append(AvatarShape(.rect(x: x, y: y, w: w, h: h, rx: rx), stroke: rimColor, strokeWidth: rimWidth, opacity: rimOpacity))
  case let .ellipse(cx, cy, rx, ry):
    out.append(AvatarShape(.ellipse(cx: cx, cy: cy, rx: rx, ry: ry), stroke: rimColor, strokeWidth: rimWidth, opacity: rimOpacity))
  case let .polygon(pts):
    out.append(AvatarShape(.polygon(pts), stroke: rimColor, strokeWidth: rimWidth, opacity: rimOpacity))
  }
  return out
}

// MARK: - 1. Pixel Scene

private func buildPixelScene(_ avatar: ResolvedAvatar, _ size: BotSize, _ catalog: AvatarCatalogV2) -> AvatarScene {
  let pal = catalog.paletteColors(avatar.palette)
  var bt = pixelTraitsOf(avatar)
  var v1Cat = BotCatalog.standard
  if !v1Cat.parts(.palette).contains(where: { $0.id == avatar.palette }) {
    let extra = BotPart(
      id: avatar.palette, label: avatar.palette, weight: 4, roles: nil, occupies: nil, requires: nil, excludes: nil,
      art: nil, keep: nil, attach: nil,
      colors: [
        "body0": pal.body0, "body1": pal.body1, "body2": pal.body2,
        "accent0": pal.accent0, "accent1": pal.accent1, "accent2": pal.accent2,
        "trim0": pal.trim0, "trim1": pal.trim1, "deep": pal.deep, "plateInk": pal.plateInk,
      ],
      colorsXs: nil, arms: nil, style: nil
    )
    var pals = v1Cat.slots[.palette] ?? []
    pals.append(extra)
    v1Cat.slots[.palette] = pals
    bt.palette = avatar.palette
  }
  let grid = try? botGrid(bt, size: size, catalog: v1Cat)
  let vb = Double(grid?.w ?? (size == .xs ? 14 : size == .small ? 24 : 32))
  let s = vb / 100.0
  var finShapes: [AvatarShape] = []
  switch avatar.surface.finish {
  case .ceramic:
    finShapes.append(AvatarShape(.ellipse(cx: r2(36 * s), cy: r2(28 * s), rx: r2(14 * s), ry: r2(7 * s)),
                                 fill: .radial(cx: 0.5, cy: 0.5, r: 0.6, fx: nil, fy: nil, stops: [.init(0, "#FFFFFF", 0.36), .init(1, "#FFFFFF", 0)])))
  case .metallic:
    finShapes.append(AvatarShape(.polygon([.init(r2(16 * s), 0), .init(r2(38 * s), 0), .init(r2(72 * s), vb), .init(r2(50 * s), vb)]),
                                 fill: .linear(x1: 0, y1: 0, x2: 1, y2: 0, stops: [.init(0, "#FFFFFF", 0), .init(0.5, "#FFFFFF", 0.22), .init(1, "#FFFFFF", 0)])))
  case .glass:
    finShapes.append(AvatarShape(.rect(x: r2(4 * s), y: r2(4 * s), w: r2(92 * s), h: r2(92 * s), rx: r2(18 * s)),
                                 fill: .linear(x1: 0, y1: 0, x2: 0, y2: 1, stops: [.init(0, "#FFFFFF", 0.16), .init(0.5, "#FFFFFF", 0), .init(1, pal.eye, 0.12)]),
                                 stroke: "#FFFFFF", strokeWidth: r2(1.2 * s), opacity: 0.55))
  case .blueprint:
    finShapes.append(AvatarShape(.rect(x: r2(3 * s), y: r2(3 * s), w: r2(94 * s), h: r2(94 * s), rx: r2(12 * s)),
                                 stroke: bpStroke, strokeWidth: r2(1.5 * s), opacity: 0.72))
  case .flat, .matte: break
  }
  return AvatarScene(
    format: avatarSceneFormat, collection: .pixel, size: size, viewBox: vb,
    surface: avatar.surface, palette: pal, pixelGrid: grid,
    backdropShapes: backdropShapes(avatar.surface.backdrop, pal, avatar.surface.finish, vb),
    bodyClip: nil, shapes: [], finishShapes: finShapes,
    texturePass: AvatarTexturePass(
      texture: avatar.surface.texture == .dither ? .none : avatar.surface.texture,
      intensity: avatar.surface.textureIntensity, seedHash: h32(avatar.seed),
      tint: avatar.surface.finish == .blueprint ? bpStroke : pal.eye, lodScale: lodScale(size)
    ),
    visorCenter: size == .xs ? .init(0.5, 0.58) : size == .small ? .init(0.5, 0.45) : .init(0.5, 0.38),
    accentGlowColor: pal.eye
  )
}

// MARK: - 2. Sculpted Scene

private func buildSculptedScene(_ avatar: ResolvedAvatar, _ size: BotSize, _ catalog: AvatarCatalogV2) -> AvatarScene {
  let pal = catalog.paletteColors(avatar.palette)
  let t = avatar.traits
  let fin = avatar.surface.finish
  let isBp = fin == .blueprint
  let strokeCol = isBp ? bpStroke : "#0E0818"
  var shapes: [AvatarShape] = []

  let hx: Double = size == .xs ? 13 : size == .small ? 18 : 23
  let hy: Double = size == .xs ? 20 : size == .small ? 16 : 14
  let hw: Double = size == .xs ? 74 : size == .small ? 64 : 54
  let hh: Double = size == .xs ? 64 : size == .small ? 54 : 44
  let hcx = hx + hw / 2
  let hcy = hy + hh / 2

  if size == .full && avatar.surface.backdrop != .plinth {
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 93, rx: 24, ry: 4.5), fill: .solid(color: "#000000", opacity: 0.34)))
  }

  let bodyFill = bodyMaterialFill(fin, pal)
  let accentFill: AvatarFill = isBp ? .solid(color: bpBg, opacity: 0.9) : .radial(cx: 0.32, cy: 0.28, r: 0.78, fx: nil, fy: nil, stops: [.init(0, pal.accent0), .init(0.58, pal.accent1), .init(1, pal.accent2)])
  let trimFill: AvatarFill = isBp ? .solid(color: bpBg, opacity: 0.9) : .radial(cx: 0.32, cy: 0.25, r: 0.8, fx: nil, fy: nil, stops: [.init(0, pal.trim0), .init(0.85, pal.trim1), .init(1, pal.deep)])

  if size != .xs {
    let ty = hy + hh - 3
    let tw: Double = size == .small ? 48 : t["torso"] == "barrel" ? 38 : t["torso"] == "collar" ? 36 : 34
    let th: Double = size == .small ? 28 : 27
    let tx = 50 - tw / 2
    let trx: Double = t["torso"] == "egg" ? tw * 0.44 : t["torso"] == "collar" ? 11 : 9

    if size == .full {
      shapes.append(AvatarShape(.rect(x: 36, y: ty + th - 3, w: 11, h: 10, rx: 5), fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.4 : 1))
      shapes.append(AvatarShape(.rect(x: 53, y: ty + th - 3, w: 11, h: 10, rx: 5), fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.4 : 1))
    }
    shapes.append(AvatarShape(.rect(x: tx, y: ty, w: tw, h: th, rx: trx), fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.5 : 1.1))
    if t["torso"] == "collar" {
      shapes.append(AvatarShape(.rect(x: tx + 5, y: ty + 1, w: tw - 10, h: 5.5, rx: 2.8), fill: trimFill, stroke: isBp ? bpStroke : nil, strokeWidth: isBp ? 1 : nil))
    }

    let ecy = ty + th * 0.54
    switch t["emblem"] {
    case "capcomd-ring":
      shapes.append(AvatarShape(.ellipse(cx: 50, cy: ecy, rx: 6, ry: 6), stroke: isBp ? bpStroke : pal.eye, strokeWidth: 2.2))
    case "heart":
      shapes.append(AvatarShape(.path([
        .move(50, r2(ecy + 5)),
        .cubic(c1x: 43, c1y: r2(ecy + 1), c2x: 43, c2y: r2(ecy - 5), x: 47, y: r2(ecy - 5)),
        .cubic(c1x: 49, c1y: r2(ecy - 5), c2x: 50, c2y: r2(ecy - 3), x: 50, y: r2(ecy - 3)),
        .cubic(c1x: 50, c1y: r2(ecy - 3), c2x: 51, c2y: r2(ecy - 5), x: 53, y: r2(ecy - 5)),
        .cubic(c1x: 57, c1y: r2(ecy - 5), c2x: 57, c2y: r2(ecy + 1), x: 50, y: r2(ecy + 5)),
        .close,
      ]), fill: .solid(color: isBp ? bpStroke : pal.blush)))
    case "pulse-bar":
      shapes.append(AvatarShape(.rect(x: 42, y: r2(ecy - 2.2), w: 16, h: 4.4, rx: 2.2), fill: .solid(color: pal.visor), stroke: isBp ? bpStroke : nil, strokeWidth: isBp ? 0.8 : nil))
      shapes.append(AvatarShape(.rect(x: 44, y: r2(ecy - 1), w: 10, h: 2, rx: 1), fill: .solid(color: pal.eye)))
    case "initial":
      let ch = String(avatar.name.prefix(1)).uppercased()
      shapes.append(AvatarShape(.text(x: 50, y: r2(ecy + 3.5), text: ch.isEmpty ? "C" : ch, size: 10, color: isBp ? bpStroke : pal.plateInk, bold: true)))
    default: break
    }

    if size == .full {
      let pose = t["pose"] ?? "float"
      let lPos: AvatarPoint = pose == "cheer" ? .init(14, 29) : .init(18, 67)
      let rPos: AvatarPoint = (pose == "cheer" || pose == "wave" || pose == "spark") ? .init(86, 29) : .init(82, 70)
      shapes.append(AvatarShape(.ellipse(cx: lPos.x, cy: lPos.y, rx: 6.2, ry: 6.2), fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.4 : 1))
      shapes.append(AvatarShape(.ellipse(cx: rPos.x, cy: rPos.y, rx: 6.2, ry: 6.2), fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.4 : 1))
      if pose == "spark" {
        shapes.append(AvatarShape(.polygon([
          .init(86, 13), .init(88.2, 18.5), .init(93.5, 20.5), .init(88.2, 22.5),
          .init(86, 28), .init(83.8, 22.5), .init(78.5, 20.5), .init(83.8, 18.5),
        ]), fill: .solid(color: pal.eye)))
      }
    }
  }

  let earType = t["ears"] ?? "none"
  if earType != "none" {
    let ey = hcy + 1
    if earType == "pods" {
      shapes.append(AvatarShape(.rect(x: r2(hx - 6.5), y: r2(ey - 9), w: 9, h: 18, rx: 4.5), fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.3 : 1))
      shapes.append(AvatarShape(.rect(x: r2(hx + hw - 2.5), y: r2(ey - 9), w: 9, h: 18, rx: 4.5), fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.3 : 1))
    } else if earType == "rings" {
      shapes.append(AvatarShape(.ellipse(cx: r2(hx - 3), cy: ey, rx: 6, ry: 8), stroke: isBp ? bpStroke : pal.accent0, strokeWidth: 3))
      shapes.append(AvatarShape(.ellipse(cx: r2(hx + hw + 3), cy: ey, rx: 6, ry: 8), stroke: isBp ? bpStroke : pal.accent0, strokeWidth: 3))
    } else if earType == "fins" {
      shapes.append(AvatarShape(.polygon([.init(hx + 1, ey - 10), .init(hx - 8, ey - 3), .init(hx - 5, ey + 9), .init(hx + 1, ey + 8)]), fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.9))
      shapes.append(AvatarShape(.polygon([.init(hx + hw - 1, ey - 10), .init(hx + hw + 8, ey - 3), .init(hx + hw + 5, ey + 9), .init(hx + hw - 1, ey + 8)]), fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.9))
    }
  }

  let clip: AvatarClipShape
  switch t["form"] {
  case "cube-soft":
    let rx = r2(hw * 0.24)
    clip = .rect(x: hx, y: hy, w: hw, h: hh, rx: rx)
    shapes.append(AvatarShape(.rect(x: hx, y: hy, w: hw, h: hh, rx: rx), fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1))
  case "capsule":
    let rx = r2((hw - 4) * 0.48)
    clip = .rect(x: hx + 2, y: hy - 1, w: hw - 4, h: hh + 2, rx: rx)
    shapes.append(AvatarShape(.rect(x: hx + 2, y: hy - 1, w: hw - 4, h: hh + 2, rx: rx), fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1))
  case "pebble":
    let rx = r2(hw * 0.52), ry = r2(hh * 0.5)
    clip = .ellipse(cx: hcx, cy: hcy, rx: rx, ry: ry)
    shapes.append(AvatarShape(.ellipse(cx: hcx, cy: hcy, rx: rx, ry: ry), fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1))
  case "totem":
    let pts: [AvatarPoint] = [.init(hx + 8, hy), .init(hx + hw - 8, hy), .init(hx + hw, hy + 10), .init(hx + hw - 3, hy + hh), .init(hx + 3, hy + hh), .init(hx, hy + 10)]
    clip = .polygon(pts)
    shapes.append(AvatarShape(.polygon(pts), fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1))
  default:
    let rx = r2(hh * 0.46)
    clip = .rect(x: hx, y: hy, w: hw, h: hh, rx: rx)
    shapes.append(AvatarShape(.rect(x: hx, y: hy, w: hw, h: hh, rx: rx), fill: bodyFill, stroke: strokeCol, strokeWidth: isBp ? 1.6 : 1.1))
    if t["form"] == "helm" {
      shapes.append(AvatarShape(.rect(x: r2(hcx - 5), y: r2(hy - 2.5), w: 10, h: 9, rx: 4), fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.9))
    }
  }

  if fin == .glass {
    shapes.append(AvatarShape(.ellipse(cx: hcx, cy: hcy + 3, rx: r2(hw * 0.34), ry: r2(hh * 0.3)),
                              fill: .radial(cx: 0.5, cy: 0.5, r: 0.65, fx: nil, fy: nil, stops: [.init(0, pal.eye, 0.55), .init(1, pal.accent1, 0)]), clipToBody: true))
  }

  let vw = t["visor"] == "wide" ? hw * 0.78 : t["visor"] == "round" ? hw * 0.64 : hw * 0.72
  let vh = t["visor"] == "round" ? hh * 0.56 : hh * 0.48
  let vx = hcx - vw / 2
  let vy = hcy - vh / 2 + 2
  let vrx = t["visor"] == "round" ? vh * 0.5 : t["visor"] == "pill" ? vh * 0.48 : 8.0
  let visorFill: AvatarFill = isBp ? .solid(color: "#071526") : .linear(x1: 0, y1: 0, x2: 0, y2: 1, stops: [.init(0, "#050A14"), .init(0.55, pal.visor), .init(1, "#142238")])

  if t["visor"] == "split" {
    let sw = (vw - 3) / 2
    shapes.append(AvatarShape(.rect(x: r2(vx), y: r2(vy), w: r2(sw), h: r2(vh), rx: r2(vh * 0.4)), fill: visorFill, stroke: isBp ? bpStroke : "#FFFFFF", strokeWidth: isBp ? 1.2 : 0.7, opacity: 0.98))
    shapes.append(AvatarShape(.rect(x: r2(vx + sw + 3), y: r2(vy), w: r2(sw), h: r2(vh), rx: r2(vh * 0.4)), fill: visorFill, stroke: isBp ? bpStroke : "#FFFFFF", strokeWidth: isBp ? 1.2 : 0.7, opacity: 0.98))
  } else {
    shapes.append(AvatarShape(.rect(x: r2(vx), y: r2(vy), w: r2(vw), h: r2(vh), rx: r2(vrx)), fill: visorFill, stroke: isBp ? bpStroke : pal.deep, strokeWidth: isBp ? 1.3 : 1.1))
    if !isBp && fin != .flat {
      shapes.append(AvatarShape(.rect(x: r2(vx + 5), y: r2(vy + 2.2), w: r2(vw - 10), h: r2(vh * 0.18), rx: 2), fill: .solid(color: "#FFFFFF", opacity: 0.16)))
    }
  }

  let eyeCol = isBp ? bpStroke : pal.eye
  let ey = vy + vh * 0.46
  let elx = hcx - vw * 0.22
  let erx = hcx + vw * 0.22
  let es = size == .xs ? 1.25 : 1.0
  switch t["eyes"] {
  case "dots":
    shapes.append(AvatarShape(.ellipse(cx: r2(elx), cy: r2(ey), rx: r2(3.4 * es), ry: r2(3.4 * es)), fill: .solid(color: eyeCol)))
    shapes.append(AvatarShape(.ellipse(cx: r2(erx), cy: r2(ey), rx: r2(3.4 * es), ry: r2(3.4 * es)), fill: .solid(color: eyeCol)))
  case "happy-arcs":
    shapes.append(AvatarShape(.arc(cx: r2(elx), cy: r2(ey + 1.5), r: r2(4.2 * es), startDeg: 200, endDeg: 340), stroke: eyeCol, strokeWidth: r2(2.6 * es), roundCap: true))
    shapes.append(AvatarShape(.arc(cx: r2(erx), cy: r2(ey + 1.5), r: r2(4.2 * es), startDeg: 200, endDeg: 340), stroke: eyeCol, strokeWidth: r2(2.6 * es), roundCap: true))
  case "wink":
    shapes.append(AvatarShape(.ellipse(cx: r2(elx), cy: r2(ey), rx: r2(3.6 * es), ry: r2(4.8 * es)), fill: .solid(color: eyeCol)))
    shapes.append(AvatarShape(.arc(cx: r2(erx), cy: r2(ey + 1), r: r2(4 * es), startDeg: 200, endDeg: 340), stroke: eyeCol, strokeWidth: r2(2.4 * es), roundCap: true))
  case "scanner":
    shapes.append(AvatarShape(.rect(x: r2(elx - 5), y: r2(ey - 2), w: r2(erx - elx + 10), h: r2(4 * es), rx: 2),
                              fill: .linear(x1: 0, y1: 0, x2: 1, y2: 0, stops: [.init(0, eyeCol, 0.4), .init(0.5, pal.eyeGlint), .init(1, eyeCol, 0.4)])))
  case "sleepy":
    shapes.append(AvatarShape(.line(x1: r2(elx - 4), y1: r2(ey), x2: r2(elx + 4), y2: r2(ey)), stroke: eyeCol, strokeWidth: r2(2.4 * es), roundCap: true))
    shapes.append(AvatarShape(.line(x1: r2(erx - 4), y1: r2(ey), x2: r2(erx + 4), y2: r2(ey)), stroke: eyeCol, strokeWidth: r2(2.4 * es), roundCap: true))
  case "ring-optic":
    shapes.append(AvatarShape(.ellipse(cx: r2(elx), cy: r2(ey), rx: r2(4.2 * es), ry: r2(4.2 * es)), stroke: eyeCol, strokeWidth: r2(2 * es)))
    shapes.append(AvatarShape(.ellipse(cx: r2(erx), cy: r2(ey), rx: r2(4.2 * es), ry: r2(4.2 * es)), stroke: eyeCol, strokeWidth: r2(2 * es)))
    shapes.append(AvatarShape(.ellipse(cx: r2(elx), cy: r2(ey), rx: r2(1.4 * es), ry: r2(1.4 * es)), fill: .solid(color: pal.eyeGlint)))
    shapes.append(AvatarShape(.ellipse(cx: r2(erx), cy: r2(ey), rx: r2(1.4 * es), ry: r2(1.4 * es)), fill: .solid(color: pal.eyeGlint)))
  case "stars":
    for cx in [elx, erx] {
      let r = 4.6 * es, ir = 1.8 * es
      let pts: [AvatarPoint] = [
        .init(r2(cx), r2(ey - r)), .init(r2(cx + ir), r2(ey - ir)), .init(r2(cx + r), r2(ey)), .init(r2(cx + ir), r2(ey + ir)),
        .init(r2(cx), r2(ey + r)), .init(r2(cx - ir), r2(ey + ir)), .init(r2(cx - r), r2(ey)), .init(r2(cx - ir), r2(ey - ir)),
      ]
      shapes.append(AvatarShape(.polygon(pts), fill: .solid(color: eyeCol)))
    }
  default:
    shapes.append(AvatarShape(.ellipse(cx: r2(elx), cy: r2(ey), rx: r2(3.6 * es), ry: r2(5 * es)), fill: .solid(color: eyeCol)))
    shapes.append(AvatarShape(.ellipse(cx: r2(erx), cy: r2(ey), rx: r2(3.6 * es), ry: r2(5 * es)), fill: .solid(color: eyeCol)))
    shapes.append(AvatarShape(.ellipse(cx: r2(elx - 1), cy: r2(ey - 1.6), rx: r2(1.2 * es), ry: r2(1.5 * es)), fill: .solid(color: pal.eyeGlint)))
    shapes.append(AvatarShape(.ellipse(cx: r2(erx - 1), cy: r2(ey - 1.6), rx: r2(1.2 * es), ry: r2(1.5 * es)), fill: .solid(color: pal.eyeGlint)))
  }

  let my = vy + vh * 0.77
  if t["mouth"] != "none" && size != .xs {
    switch t["mouth"] {
    case "smile":
      shapes.append(AvatarShape(.arc(cx: hcx, cy: r2(my - 2), r: 4.5, startDeg: 25, endDeg: 155), stroke: eyeCol, strokeWidth: 2, roundCap: true))
    case "grin":
      shapes.append(AvatarShape(.path([.move(r2(hcx - 5.5), r2(my - 1.5)), .quad(cx: hcx, cy: r2(my + 5.5), x: r2(hcx + 5.5), y: r2(my - 1.5)), .close]), fill: .solid(color: eyeCol)))
    case "cat":
      shapes.append(AvatarShape(.path([.move(r2(hcx - 5), r2(my - 1)), .quad(cx: r2(hcx - 2.5), cy: r2(my + 2.5), x: hcx, y: r2(my - 0.5)), .quad(cx: r2(hcx + 2.5), cy: r2(my + 2.5), x: r2(hcx + 5), y: r2(my - 1))]), stroke: eyeCol, strokeWidth: 1.7, roundCap: true))
    case "line":
      shapes.append(AvatarShape(.line(x1: r2(hcx - 4.5), y1: r2(my), x2: r2(hcx + 4.5), y2: r2(my)), stroke: eyeCol, strokeWidth: 2, roundCap: true))
    default:
      shapes.append(AvatarShape(.arc(cx: hcx, cy: r2(my - 1.2), r: 3, startDeg: 30, endDeg: 150), stroke: eyeCol, strokeWidth: 1.8, roundCap: true))
    }
  }

  if !isBp && size != .xs {
    shapes.append(AvatarShape(.ellipse(cx: r2(elx - 4), cy: r2(ey + 6.5), rx: 3.2, ry: 1.8), fill: .solid(color: pal.blush, opacity: 0.42)))
    shapes.append(AvatarShape(.ellipse(cx: r2(erx + 4), cy: r2(ey + 6.5), rx: 3.2, ry: 1.8), fill: .solid(color: pal.blush, opacity: 0.42)))
  }

  let topY = hy
  switch t["topper"] {
  case "crown":
    let pts: [AvatarPoint] = [
      .init(r2(hcx - 12), r2(topY + 2)), .init(r2(hcx - 10), r2(topY - 10)), .init(r2(hcx - 4), r2(topY - 4)),
      .init(r2(hcx), r2(topY - 12)), .init(r2(hcx + 4), r2(topY - 4)), .init(r2(hcx + 10), r2(topY - 10)), .init(r2(hcx + 12), r2(topY + 2)),
    ]
    shapes.append(AvatarShape(.polygon(pts), fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.3 : 1))
  case "flag":
    shapes.append(AvatarShape(.line(x1: r2(hcx - 2), y1: r2(topY + 1), x2: r2(hcx - 2), y2: r2(topY - 13)), stroke: isBp ? bpStroke : "#CBD5E1", strokeWidth: 2.2, roundCap: true))
    shapes.append(AvatarShape(.polygon([.init(r2(hcx - 1), r2(topY - 13)), .init(r2(hcx + 14), r2(topY - 9)), .init(r2(hcx - 1), r2(topY - 4))]), fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.8))
  case "orb-antenna":
    shapes.append(AvatarShape(.line(x1: hcx, y1: r2(topY + 1), x2: hcx, y2: r2(topY - 8)), stroke: isBp ? bpStroke : "#CBD5E1", strokeWidth: 2.2, roundCap: true))
    shapes.append(AvatarShape(.ellipse(cx: hcx, cy: r2(topY - 10), rx: 4.5, ry: 4.5), fill: accentFill, stroke: strokeCol, strokeWidth: isBp ? 1.2 : 0.9))
  case "dual-pins":
    shapes.append(AvatarShape(.line(x1: r2(hcx - 9), y1: r2(topY + 2), x2: r2(hcx - 13), y2: r2(topY - 8)), stroke: isBp ? bpStroke : "#CBD5E1", strokeWidth: 2, roundCap: true))
    shapes.append(AvatarShape(.line(x1: r2(hcx + 9), y1: r2(topY + 2), x2: r2(hcx + 13), y2: r2(topY - 8)), stroke: isBp ? bpStroke : "#CBD5E1", strokeWidth: 2, roundCap: true))
    shapes.append(AvatarShape(.ellipse(cx: r2(hcx - 13), cy: r2(topY - 9), rx: 3.2, ry: 3.2), fill: accentFill))
    shapes.append(AvatarShape(.ellipse(cx: r2(hcx + 13), cy: r2(topY - 9), rx: 3.2, ry: 3.2), fill: accentFill))
  case "halo":
    shapes.append(AvatarShape(.ellipse(cx: hcx, cy: r2(topY - 7), rx: 14, ry: 3.6), stroke: isBp ? bpStroke : pal.eye, strokeWidth: 2.4))
  case "beanie":
    shapes.append(AvatarShape(.path([.move(r2(hx + 6), r2(topY + 8)), .quad(cx: hcx, cy: r2(topY - 11), x: r2(hx + hw - 6), y: r2(topY + 8)), .close]), fill: trimFill, stroke: strokeCol, strokeWidth: isBp ? 1.3 : 1))
    shapes.append(AvatarShape(.ellipse(cx: hcx, cy: r2(topY - 4), rx: 4, ry: 4), fill: .solid(color: isBp ? bpStroke : pal.body0)))
  default: break
  }

  return AvatarScene(
    format: avatarSceneFormat, collection: .sculpted, size: size, viewBox: 100,
    surface: avatar.surface, palette: pal, pixelGrid: nil,
    backdropShapes: backdropShapes(avatar.surface.backdrop, pal, fin, 100),
    bodyClip: clip, shapes: shapes, finishShapes: finishOverlay(fin, clip, pal, size),
    texturePass: AvatarTexturePass(texture: avatar.surface.texture, intensity: avatar.surface.textureIntensity, seedHash: h32(avatar.seed), tint: isBp ? bpStroke : pal.eye, lodScale: lodScale(size)),
    visorCenter: .init(0.5, r2((vy + vh / 2) / 100)),
    accentGlowColor: pal.eye
  )
}

// MARK: - 3. Geometric Scene

private func geoPolygon(_ base: String) -> [AvatarPoint] {
  switch base {
  case "hexagon": return [.init(50, 9), .init(86, 29.5), .init(86, 70.5), .init(50, 91), .init(14, 70.5), .init(14, 29.5)]
  case "diamond": return [.init(50, 8), .init(92, 50), .init(50, 92), .init(8, 50)]
  case "iso-cube": return [.init(50, 10), .init(86, 29), .init(86, 71), .init(50, 90), .init(14, 71), .init(14, 29)]
  default: return [.init(14, 14), .init(86, 14), .init(86, 86), .init(14, 86)]
  }
}

private func buildGeometricScene(_ avatar: ResolvedAvatar, _ size: BotSize, _ catalog: AvatarCatalogV2) -> AvatarScene {
  let pal = catalog.paletteColors(avatar.palette)
  let t = avatar.traits
  let fin = avatar.surface.finish
  let isBp = fin == .blueprint
  var shapes: [AvatarShape] = []
  let strokeW: Double = t["stroke"] == "bold-ink" ? 3.2 : t["stroke"] == "hairline" ? 1.2 : 0
  let ink = isBp ? bpStroke : "#0E0818"
  let baseFill = bodyMaterialFill(fin, pal)

  let clip: AvatarClipShape
  switch t["base"] {
  case "circle":
    clip = .ellipse(cx: 50, cy: 50, rx: 39, ry: 39)
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 39, ry: 39), fill: baseFill, stroke: strokeW > 0 ? ink : nil, strokeWidth: strokeW > 0 ? strokeW : nil))
  case "squircle":
    clip = .rect(x: 12, y: 12, w: 76, h: 76, rx: 22)
    shapes.append(AvatarShape(.rect(x: 12, y: 12, w: 76, h: 76, rx: 22), fill: baseFill, stroke: strokeW > 0 ? ink : nil, strokeWidth: strokeW > 0 ? strokeW : nil))
  case "arch":
    clip = .rect(x: 14, y: 12, w: 72, h: 76, rx: 36)
    shapes.append(AvatarShape(.path([.move(14, 88), .line(14, 48), .ellipticalArc(cx: 50, cy: 48, rx: 36, ry: 36, startDeg: 180, endDeg: 0, clockwise: false), .line(86, 88), .close]),
                              fill: baseFill, stroke: strokeW > 0 ? ink : nil, strokeWidth: strokeW > 0 ? strokeW : nil))
  default:
    let pts = geoPolygon(t["base"] ?? "hexagon")
    clip = .polygon(pts)
    shapes.append(AvatarShape(.polygon(pts), fill: baseFill, stroke: strokeW > 0 ? ink : nil, strokeWidth: strokeW > 0 ? strokeW : nil))
  }

  let divFill1: AvatarFill = isBp ? .solid(color: bpDim, opacity: 0.42) : .linear(x1: 0, y1: 0, x2: 1, y2: 1, stops: [.init(0, pal.accent0, 0.92), .init(1, pal.accent2, 0.92)])
  let divFill2: AvatarFill = isBp ? .solid(color: bpStroke, opacity: 0.16) : .solid(color: pal.deep, opacity: 0.84)
  let divFill3: AvatarFill = isBp ? .solid(color: bpStroke, opacity: 0.28) : .solid(color: pal.trim0, opacity: 0.9)
  let flip: Double = t["symmetry"] == "asymmetric" ? 8 : 0

  if t["base"] == "iso-cube" {
    shapes.append(AvatarShape(.polygon([.init(50, 10), .init(86, 29), .init(50, 48), .init(14, 29)]), fill: isBp ? .solid(color: bpStroke, opacity: 0.14) : .solid(color: pal.body0, opacity: 0.9), clipToBody: true))
    shapes.append(AvatarShape(.polygon([.init(14, 29), .init(50, 48), .init(50, 90), .init(14, 71)]), fill: divFill1, clipToBody: true))
    shapes.append(AvatarShape(.polygon([.init(86, 29), .init(50, 48), .init(50, 90), .init(86, 71)]), fill: divFill2, clipToBody: true))
  } else {
    switch t["division"] {
    case "half-split":
      if t["symmetry"] == "stacked" {
        shapes.append(AvatarShape(.rect(x: 0, y: 50 + flip, w: 100, h: 50, rx: 0), fill: divFill2, clipToBody: true))
      } else {
        shapes.append(AvatarShape(.rect(x: 50 + flip, y: 0, w: 50, h: 100, rx: 0), fill: divFill1, clipToBody: true))
      }
    case "quarter-arcs":
      shapes.append(AvatarShape(.ellipse(cx: 14, cy: 14, rx: 40, ry: 40), fill: divFill1, clipToBody: true))
      shapes.append(AvatarShape(.ellipse(cx: 86, cy: 86, rx: 40, ry: 40), fill: divFill2, clipToBody: true))
    case "diagonal-slice":
      shapes.append(AvatarShape(.polygon([.init(0, 100), .init(100, 0), .init(100, 100)]), fill: divFill2, clipToBody: true))
      shapes.append(AvatarShape(.polygon([.init(0, 0), .init(64 + flip, 0), .init(0, 64 + flip)]), fill: divFill1, clipToBody: true))
    case "concentric":
      shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 28, ry: 28), fill: divFill1, clipToBody: true))
      shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 18, ry: 18), fill: divFill2, clipToBody: true))
    case "tri-facet":
      shapes.append(AvatarShape(.polygon([.init(50, 0), .init(100, 100), .init(0, 100)]), fill: divFill1, clipToBody: true))
      shapes.append(AvatarShape(.polygon([.init(50, 50), .init(100, 100), .init(50, 100)]), fill: divFill2, clipToBody: true))
    default:
      shapes.append(AvatarShape(.rect(x: 14, y: 14, w: 36, h: 36, rx: 0), fill: divFill1, clipToBody: true))
      shapes.append(AvatarShape(.rect(x: 50, y: 50, w: 36, h: 36, rx: 0), fill: divFill2, clipToBody: true))
      shapes.append(AvatarShape(.rect(x: 50, y: 14, w: 36, h: 36, rx: 0), fill: divFill3, opacity: 0.45, clipToBody: true))
    }
  }

  let coreBg = isBp ? bpBg : pal.visor
  let coreCol = isBp ? bpStroke : pal.eye
  let cr: Double = size == .xs ? 18 : 15
  shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: cr, ry: cr), fill: .solid(color: coreBg), stroke: isBp ? bpStroke : pal.body0, strokeWidth: 1.4))
  switch t["core"] {
  case "dot":
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 6.5, ry: 6.5), fill: .solid(color: coreCol)))
  case "aperture":
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 8.5, ry: 8.5), stroke: coreCol, strokeWidth: 2.6))
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 3.2, ry: 3.2), fill: .solid(color: pal.eyeGlint)))
  case "crosshair":
    shapes.append(AvatarShape(.line(x1: 40, y1: 50, x2: 60, y2: 50), stroke: coreCol, strokeWidth: 2.4, roundCap: true))
    shapes.append(AvatarShape(.line(x1: 50, y1: 40, x2: 50, y2: 60), stroke: coreCol, strokeWidth: 2.4, roundCap: true))
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 3, ry: 3), fill: .solid(color: pal.eyeGlint)))
  case "prism":
    shapes.append(AvatarShape(.polygon([.init(50, 39), .init(60, 56), .init(40, 56)]), fill: .solid(color: coreCol)))
  case "minimal-eyes":
    shapes.append(AvatarShape(.ellipse(cx: 44.5, cy: 50, rx: 3, ry: 4.2), fill: .solid(color: coreCol)))
    shapes.append(AvatarShape(.ellipse(cx: 55.5, cy: 50, rx: 3, ry: 4.2), fill: .solid(color: coreCol)))
  default:
    let ch = String(avatar.name.prefix(1)).uppercased()
    shapes.append(AvatarShape(.text(x: 50, y: 55, text: ch.isEmpty ? "C" : ch, size: 15, color: coreCol, bold: true)))
  }

  if size != .xs && t["orbit"] != "none" {
    let orbCol = isBp ? bpStroke : pal.body0
    switch t["orbit"] {
    case "ring":
      shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 45, ry: 45), stroke: orbCol, strokeWidth: 1.5, opacity: 0.72))
    case "satellites":
      shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 45, ry: 45), stroke: orbCol, strokeWidth: 1, opacity: 0.45))
      shapes.append(AvatarShape(.ellipse(cx: 88, cy: 25, rx: 4, ry: 4), fill: .solid(color: pal.eye)))
      shapes.append(AvatarShape(.ellipse(cx: 12, cy: 75, rx: 3.2, ry: 3.2), fill: .solid(color: pal.trim0)))
    case "brackets":
      shapes.append(AvatarShape(.path([
        .move(18, 8), .line(8, 8), .line(8, 20),
        .move(82, 8), .line(92, 8), .line(92, 20),
        .move(8, 80), .line(8, 92), .line(18, 92),
        .move(92, 80), .line(92, 92), .line(82, 92),
      ]), stroke: orbCol, strokeWidth: 2.2, opacity: 0.85))
    case "corner-ticks":
      shapes.append(AvatarShape(.line(x1: 50, y1: 3, x2: 50, y2: 9), stroke: orbCol, strokeWidth: 2.2, roundCap: true))
      shapes.append(AvatarShape(.line(x1: 50, y1: 91, x2: 50, y2: 97), stroke: orbCol, strokeWidth: 2.2, roundCap: true))
      shapes.append(AvatarShape(.line(x1: 3, y1: 50, x2: 9, y2: 50), stroke: orbCol, strokeWidth: 2.2, roundCap: true))
      shapes.append(AvatarShape(.line(x1: 91, y1: 50, x2: 97, y2: 50), stroke: orbCol, strokeWidth: 2.2, roundCap: true))
    default: break
    }
  }

  let markCol = isBp ? bpStroke : pal.trim0
  switch t["roleMark"] {
  case "crown-bars":
    shapes.append(AvatarShape(.rect(x: 37, y: 4, w: 6, h: 7, rx: 2), fill: .solid(color: markCol)))
    shapes.append(AvatarShape(.rect(x: 47, y: 2, w: 6, h: 9, rx: 2), fill: .solid(color: markCol)))
    shapes.append(AvatarShape(.rect(x: 57, y: 4, w: 6, h: 7, rx: 2), fill: .solid(color: markCol)))
  case "flag-chevron":
    shapes.append(AvatarShape(.polygon([.init(42, 4), .init(58, 4), .init(50, 14)]), fill: .solid(color: markCol)))
  case "lens-notch":
    shapes.append(AvatarShape(.ellipse(cx: 79, cy: 21, rx: 5.5, ry: 5.5), fill: .solid(color: pal.visor), stroke: markCol, strokeWidth: 2.2))
  case "modular-stud":
    shapes.append(AvatarShape(.rect(x: 43, y: 4, w: 14, h: 5.5, rx: 2.5), fill: .solid(color: markCol)))
  default: break
  }

  return AvatarScene(
    format: avatarSceneFormat, collection: .geometric, size: size, viewBox: 100,
    surface: avatar.surface, palette: pal, pixelGrid: nil,
    backdropShapes: backdropShapes(avatar.surface.backdrop, pal, fin, 100),
    bodyClip: clip, shapes: shapes, finishShapes: finishOverlay(fin, clip, pal, size),
    texturePass: AvatarTexturePass(texture: avatar.surface.texture, intensity: avatar.surface.textureIntensity, seedHash: h32(avatar.seed), tint: isBp ? bpStroke : pal.eye, lodScale: lodScale(size)),
    visorCenter: .init(0.5, 0.5), accentGlowColor: pal.eye
  )
}

// MARK: - 4. Aura Scene

private func buildAuraScene(_ avatar: ResolvedAvatar, _ size: BotSize, _ catalog: AvatarCatalogV2) -> AvatarScene {
  let pal = catalog.paletteColors(avatar.palette)
  let t = avatar.traits
  let fin = avatar.surface.finish
  let isBp = fin == .blueprint
  var shapes: [AvatarShape] = []

  if t["depth"] == "floating" && size != .xs && avatar.surface.backdrop != .plinth {
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 92, rx: 24, ry: 4.5), fill: .solid(color: "#000000", opacity: 0.32)))
  } else if t["depth"] == "layered" {
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 46, ry: 46),
                              fill: .radial(cx: 0.5, cy: 0.5, r: 0.55, fx: nil, fy: nil, stops: [.init(0.55, pal.body1, 0.34), .init(1, pal.body1, 0)])))
  }

  let orbBase: AvatarFill = isBp ? .solid(color: bpBg, opacity: 0.96) : .radial(cx: 0.32, cy: 0.28, r: 0.85, fx: nil, fy: nil, stops: [.init(0, pal.body0), .init(0.5, pal.body1), .init(1, pal.deep)])
  let clip: AvatarClipShape
  switch t["silhouette"] {
  case "squircle-orb":
    clip = .rect(x: 11, y: 11, w: 78, h: 78, rx: 28)
    shapes.append(AvatarShape(.rect(x: 11, y: 11, w: 78, h: 78, rx: 28), fill: orbBase))
  case "faceted-gem":
    let pts: [AvatarPoint] = [.init(50, 9), .init(82, 26), .init(89, 58), .init(68, 89), .init(32, 89), .init(11, 58), .init(18, 26)]
    clip = .polygon(pts)
    shapes.append(AvatarShape(.polygon(pts), fill: orbBase))
  case "droplet":
    clip = .ellipse(cx: 50, cy: 53, rx: 38, ry: 40)
    shapes.append(AvatarShape(.path([
      .move(50, 9),
      .cubic(c1x: 74, c1y: 32, c2x: 88, c2y: 47, x: 88, y: 61),
      .ellipticalArc(cx: 50, cy: 61, rx: 38, ry: 30, startDeg: 0, endDeg: 180, clockwise: false),
      .cubic(c1x: 12, c1y: 47, c2x: 26, c2y: 32, x: 50, y: 9),
      .close,
    ]), fill: orbBase))
  default:
    clip = .ellipse(cx: 50, cy: 50, rx: 40, ry: 40)
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 40, ry: 40), fill: orbBase))
  }

  if !isBp {
    switch t["flow"] {
    case "aurora":
      shapes.append(AvatarShape(.ellipse(cx: 30, cy: 30, rx: 34, ry: 28), fill: .radial(cx: 0.5, cy: 0.5, r: 0.55, fx: nil, fy: nil, stops: [.init(0, pal.eye, 0.85), .init(1, pal.eye, 0)]), clipToBody: true))
      shapes.append(AvatarShape(.ellipse(cx: 74, cy: 68, rx: 34, ry: 30), fill: .radial(cx: 0.5, cy: 0.5, r: 0.55, fx: nil, fy: nil, stops: [.init(0, pal.accent0, 0.88), .init(1, pal.accent1, 0)]), clipToBody: true))
      shapes.append(AvatarShape(.ellipse(cx: 68, cy: 26, rx: 24, ry: 22), fill: .radial(cx: 0.5, cy: 0.5, r: 0.55, fx: nil, fy: nil, stops: [.init(0, pal.trim0, 0.72), .init(1, pal.trim0, 0)]), clipToBody: true))
    case "eclipse":
      shapes.append(AvatarShape(.ellipse(cx: 56, cy: 54, rx: 31, ry: 31), fill: .radial(cx: 0.45, cy: 0.45, r: 0.6, fx: nil, fy: nil, stops: [.init(0, "#080B14", 0.94), .init(0.74, pal.deep, 0.9), .init(1, pal.eye, 0)]), clipToBody: true))
      shapes.append(AvatarShape(.ellipse(cx: 32, cy: 30, rx: 24, ry: 24), fill: .radial(cx: 0.5, cy: 0.5, r: 0.6, fx: nil, fy: nil, stops: [.init(0, "#FFFFFF", 0.78), .init(0.45, pal.body0, 0.55), .init(1, pal.body0, 0)]), clipToBody: true))
    case "nebula":
      shapes.append(AvatarShape(.ellipse(cx: 35, cy: 68, rx: 34, ry: 28), fill: .radial(cx: 0.5, cy: 0.5, r: 0.55, fx: nil, fy: nil, stops: [.init(0, pal.blush, 0.82), .init(1, pal.blush, 0)]), clipToBody: true))
      shapes.append(AvatarShape(.ellipse(cx: 68, cy: 34, rx: 30, ry: 26), fill: .radial(cx: 0.5, cy: 0.5, r: 0.55, fx: nil, fy: nil, stops: [.init(0, pal.eye, 0.82), .init(1, pal.eye, 0)]), clipToBody: true))
    case "horizon":
      shapes.append(AvatarShape(.rect(x: 0, y: 50, w: 100, h: 50, rx: 0), fill: .linear(x1: 0, y1: 0, x2: 0, y2: 1, stops: [.init(0, pal.accent0, 0.9), .init(0.35, pal.deep, 0.92), .init(1, "#070910", 0.96)]), clipToBody: true))
      shapes.append(AvatarShape(.ellipse(cx: 50, cy: 48, rx: 36, ry: 12), fill: .radial(cx: 0.5, cy: 0.5, r: 0.6, fx: nil, fy: nil, stops: [.init(0, "#FFFFFF", 0.75), .init(0.5, pal.eye, 0.45), .init(1, pal.eye, 0)]), clipToBody: true))
    case "prism-band":
      shapes.append(AvatarShape(.polygon([.init(0, 22), .init(100, 56), .init(100, 82), .init(0, 48)]), fill: .linear(x1: 0, y1: 0, x2: 1, y2: 0, stops: [.init(0, pal.eye, 0.82), .init(0.5, "#FFFFFF", 0.85), .init(1, pal.blush, 0.82)]), clipToBody: true))
    default:
      shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 32, ry: 32), fill: .radial(cx: 0.5, cy: 0.5, r: 0.55, fx: nil, fy: nil, stops: [.init(0, "#FFFFFF", 0.9), .init(0.36, pal.eye, 0.78), .init(0.75, pal.accent1, 0.42), .init(1, pal.deep, 0)]), clipToBody: true))
    }
  }

  if t["silhouette"] == "ring-torus" {
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 16, ry: 16), fill: .solid(color: isBp ? bpBg : "#0C101A", opacity: 0.92), stroke: isBp ? bpStroke : "#FFFFFF", strokeWidth: 1.6, opacity: 0.85))
  }
  if t["depth"] == "recessed" {
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 39, ry: 39), fill: .radial(cx: 0.5, cy: 0.5, r: 0.55, fx: nil, fy: nil, stops: [.init(0.58, "#000000", 0), .init(1, "#000000", 0.48)]), clipToBody: true))
  }

  let coreCol = isBp ? bpStroke : "#FFFFFF"
  switch t["core"] {
  case "minimal-eyes":
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 18, ry: 11), fill: .solid(color: pal.visor, opacity: 0.72), stroke: "#FFFFFF", strokeWidth: 0.8, opacity: 0.9))
    shapes.append(AvatarShape(.ellipse(cx: 44, cy: 50, rx: 3, ry: 4.5), fill: .solid(color: pal.eye)))
    shapes.append(AvatarShape(.ellipse(cx: 56, cy: 50, rx: 3, ry: 4.5), fill: .solid(color: pal.eye)))
  case "spark":
    shapes.append(AvatarShape(.polygon([
      .init(50, 32), .init(54.5, 45.5), .init(68, 50), .init(54.5, 54.5),
      .init(50, 68), .init(45.5, 54.5), .init(32, 50), .init(45.5, 45.5),
    ]), fill: .solid(color: coreCol, opacity: 0.96)))
  case "pulse-ring":
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 14, ry: 14), stroke: coreCol, strokeWidth: 2.6, opacity: 0.92))
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 5, ry: 5), fill: .solid(color: pal.eye)))
  case "constellation":
    shapes.append(AvatarShape(.line(x1: 37, y1: 56, x2: 49, y2: 41), stroke: coreCol, strokeWidth: 1.5, opacity: 0.75))
    shapes.append(AvatarShape(.line(x1: 49, y1: 41, x2: 63, y2: 53), stroke: coreCol, strokeWidth: 1.5, opacity: 0.75))
    shapes.append(AvatarShape(.ellipse(cx: 37, cy: 56, rx: 3.2, ry: 3.2), fill: .solid(color: coreCol)))
    shapes.append(AvatarShape(.ellipse(cx: 49, cy: 41, rx: 4, ry: 4), fill: .solid(color: pal.eye)))
    shapes.append(AvatarShape(.ellipse(cx: 63, cy: 53, rx: 3.2, ry: 3.2), fill: .solid(color: coreCol)))
  case "initial":
    let ch = String(avatar.name.prefix(1)).uppercased()
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 15, ry: 15), fill: .solid(color: pal.visor, opacity: 0.65)))
    shapes.append(AvatarShape(.text(x: 50, y: 55.5, text: ch.isEmpty ? "C" : ch, size: 16, color: coreCol, bold: true)))
  default: break
  }

  switch t["rim"] {
  case "crisp-glass":
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 39.5, ry: 39.5), stroke: "#FFFFFF", strokeWidth: 1.8, opacity: 0.72))
  case "soft-bloom":
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 42, ry: 42), stroke: pal.eye, strokeWidth: 3.2, opacity: 0.42))
  case "double-ring":
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 39.5, ry: 39.5), stroke: "#FFFFFF", strokeWidth: 1.4, opacity: 0.7))
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 50, rx: 44.5, ry: 44.5), stroke: pal.body0, strokeWidth: 1.1, opacity: 0.55))
  default: break
  }

  switch t["accent"] {
  case "halo":
    shapes.append(AvatarShape(.ellipse(cx: 50, cy: 9, rx: 16, ry: 3.6), stroke: isBp ? bpStroke : pal.trim0, strokeWidth: 2.5))
  case "beacon":
    shapes.append(AvatarShape(.polygon([.init(50, 2), .init(56, 11), .init(44, 11)]), fill: .solid(color: isBp ? bpStroke : pal.trim0)))
  case "focus-ring" where size != .xs:
    shapes.append(AvatarShape(.arc(cx: 50, cy: 50, r: 45, startDeg: -45, endDeg: 45), stroke: pal.trim0, strokeWidth: 2.4, roundCap: true))
  case "orbit-dot" where size != .xs:
    shapes.append(AvatarShape(.ellipse(cx: 84, cy: 20, rx: 4.5, ry: 4.5), fill: .solid(color: pal.eye), stroke: "#FFFFFF", strokeWidth: 1))
  default: break
  }

  return AvatarScene(
    format: avatarSceneFormat, collection: .aura, size: size, viewBox: 100,
    surface: avatar.surface, palette: pal, pixelGrid: nil,
    backdropShapes: backdropShapes(avatar.surface.backdrop, pal, fin, 100),
    bodyClip: clip, shapes: shapes, finishShapes: finishOverlay(fin, clip, pal, size),
    texturePass: AvatarTexturePass(texture: avatar.surface.texture, intensity: avatar.surface.textureIntensity, seedHash: h32(avatar.seed), tint: isBp ? bpStroke : pal.eye, lodScale: lodScale(size)),
    visorCenter: .init(0.5, 0.5), accentGlowColor: pal.eye
  )
}

/// Compile any `ResolvedAvatar` at any size (`xs`, `small`, `full`) into the shared `AvatarScene` IR.
public func avatarScene(_ avatar: ResolvedAvatar, size: BotSize, catalog: AvatarCatalogV2 = .standard) -> AvatarScene {
  switch avatar.collection {
  case .pixel: return buildPixelScene(avatar, size, catalog)
  case .sculpted: return buildSculptedScene(avatar, size, catalog)
  case .geometric: return buildGeometricScene(avatar, size, catalog)
  case .aura: return buildAuraScene(avatar, size, catalog)
  }
}

/// Seeded deterministic texture coordinate helper (identical bit-for-bit to TS `textureDots`).
public func textureDots(seedHash: UInt32, count: Int) -> [(x: Double, y: Double, r: Double)] {
  var out: [(x: Double, y: Double, r: Double)] = []
  out.reserveCapacity(count)
  for i in 0..<count {
    let h = hkey(String(seedHash), "tex", String(i))
    let x = Double(h & 0x3FF) / 1023.0 * 92.0 + 4.0
    let y = Double((h >> 10) & 0x3FF) / 1023.0 * 92.0 + 4.0
    let r = 0.45 + (Double((h >> 20) & 0xF) / 15.0) * 0.75
    out.append((r2(x), r2(y), r2(r)))
  }
  return out
}
