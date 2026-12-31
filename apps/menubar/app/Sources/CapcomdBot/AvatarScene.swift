import Foundation

// Declarative AvatarScene IR for the unified Boop engine. Foundation-only so CapcomdBotTests can compile
// scenes without AppKit; CapcomdUI draws them with CoreGraphics.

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
  case path([AvatarPathOp])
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
  public var tx, ty, sx, sy: Double
  public var rotateDeg, rotateCX, rotateCY: Double

  public init(_ kind: AvatarShapeKind, fill: AvatarFill? = nil, stroke: String? = nil, strokeWidth: Double? = nil,
              roundCap: Bool = false, opacity: Double = 1, clipToBody: Bool = false,
              tx: Double = 0, ty: Double = 0, sx: Double = 1, sy: Double = 1,
              rotateDeg: Double = 0, rotateCX: Double = 0, rotateCY: Double = 0) {
    self.kind = kind; self.fill = fill; self.stroke = stroke; self.strokeWidth = strokeWidth
    self.roundCap = roundCap; self.opacity = opacity; self.clipToBody = clipToBody
    self.tx = tx; self.ty = ty; self.sx = sx; self.sy = sy
    self.rotateDeg = rotateDeg; self.rotateCX = rotateCX; self.rotateCY = rotateCY
  }
}

public struct AvatarScene: Sendable {
  public var format: String
  public var size: BotSize
  public var viewBox: Double
  public var backdropShapes: [AvatarShape]
  public var bodyClip: AvatarClipShape?
  public var shapes: [AvatarShape]
  public var finishShapes: [AvatarShape]
  public var eyeCenter: AvatarPoint
  /// Eye midpoint in viewBox units, used by the running-agent glow.
  public var visorCenter: AvatarPoint
  /// Hex colour of the running-agent glow.
  public var accentGlowColor: String
}

public func avatarScene(_ avatar: ResolvedAvatar, size: BotSize, catalog: BoopCatalog = .standard) -> AvatarScene {
  let geom = shapeGeometry(avatar, catalog: catalog)
  let path = geom.path
  let clip = AvatarClipShape.path(path)
  let is3D = avatar.view == .threeD
  let isFlat = avatar.mode == .flat
  let skin = catalog.skin(avatar.skin)
  let lite = size == .xs
  var shapes: [AvatarShape] = []
  var finish: [AvatarShape] = []

  let sideCols: [String] = {
    if isFlat {
      let side = catalog.flat(avatar.color)?.side ?? "#48484D"
      return [side, side, side]
    }
    return skin.sideColors.count >= 3 ? skin.sideColors : [skin.sideColors.first ?? "#333333", skin.sideColors.first ?? "#333333", skin.sideColors.first ?? "#333333"]
  }()

  if is3D {
    let slabCount = lite || size == .small ? 5 : geom.spec.slabCount
    let maxY = 5.5
    for i in stride(from: slabCount, through: 1, by: -1) {
      let frac = Double(i) / Double(max(1, slabCount))
      let fill = frac > 0.72 ? sideCols[2] : (frac > 0.34 ? sideCols[1] : sideCols[0])
      let sc = 1 - frac * 0.018
      let ox = avatarCenter
      let oy = avatarBaseY + maxY * frac
      shapes.append(AvatarShape(
        .path(path), fill: .solid(color: fill),
        tx: ox - avatarCenter * sc, ty: oy - avatarBaseY * sc, sx: sc, sy: sc
      ))
    }
  }

  let bodyFill: AvatarFill = {
    if isFlat { return .solid(color: avatar.colorHex) }
    let stops = skin.baseGrad.map { AvatarGradientStop($0.offset, $0.color) }
    let dir = skin.gradDir
    let x1 = dir.count > 0 ? dir[0] : 0
    let y1 = dir.count > 1 ? dir[1] : 0
    let x2 = dir.count > 2 ? dir[2] : 0
    let y2 = dir.count > 3 ? dir[3] : 1
    return .linear(x1: x1, y1: y1, x2: x2, y2: y2, stops: stops)
  }()
  shapes.append(AvatarShape(.path(path), fill: bodyFill))

  if !lite {
    let rim = parsePaint(isFlat ? "rgba(255,255,255,0.35)" : skin.rimTop)
    finish.append(AvatarShape(.path(path), stroke: rim.hex, strokeWidth: isFlat ? 2.4 : 3.2, opacity: rim.opacity, clipToBody: true))
    finish.append(AvatarShape(.path(path), stroke: "#000000", strokeWidth: 14, opacity: isFlat ? 0.16 : 0.28, clipToBody: true))
    if !isFlat, let fresnel = skin.fresnel, size == .full {
      finish.append(AvatarShape(
        .ellipse(cx: avatarCenter, cy: avatarBaseY, rx: 92, ry: 86),
        fill: .radial(cx: 0.5, cy: 0.5, r: 0.72, fx: 0.5, fy: 0.5, stops: [
          AvatarGradientStop(0, fresnel.color, 0),
          AvatarGradientStop(0.72, fresnel.color, 0),
          AvatarGradientStop(1, fresnel.color, fresnel.op),
        ]),
        clipToBody: true
      ))
    }
    if !isFlat, let caustic = skin.caustic, size == .full {
      finish.append(AvatarShape(
        .ellipse(cx: caustic.cx, cy: caustic.cy, rx: caustic.rx, ry: caustic.ry),
        fill: .radial(cx: 0.5, cy: 0.5, r: 0.7, fx: 0.5, fy: 0.5, stops: [
          AvatarGradientStop(0, caustic.color, caustic.screenOp),
          AvatarGradientStop(0.55, caustic.color, caustic.addOp),
          AvatarGradientStop(1, caustic.color, 0),
        ]),
        clipToBody: true
      ))
    }
    finish.append(AvatarShape(
      .ellipse(cx: 92, cy: 78, rx: 46, ry: 22),
      fill: .radial(cx: 0.5, cy: 0.5, r: 0.8, fx: 0.42, fy: 0.38, stops: [
        AvatarGradientStop(0, "#FFFFFF", isFlat ? 0.28 : skin.glossOpacity),
        AvatarGradientStop(1, "#FFFFFF", 0),
      ]),
      clipToBody: true
    ))
  }

  let eyes = getEyeBaseSpec(avatar.eyeStyle, shape: geom.spec)
  let eyeColor = avatar.knockoutEyes ? "#00000000" : avatar.resolvedEyeColor
  let eyeOp = avatar.knockoutEyes ? 0.0 : 1.0
  for (cx, cy) in [(eyes.lx, eyes.ly), (eyes.rxPos, eyes.ryPos)] {
    shapes.append(AvatarShape(
      .ellipse(cx: cx, cy: cy, rx: eyes.rx, ry: eyes.ry),
      fill: .solid(color: eyeColor, opacity: eyeOp),
      clipToBody: true,
      rotateDeg: eyes.rot, rotateCX: cx, rotateCY: cy
    ))
  }

  if avatar.crest {
    let py = geom.pipY
    if is3D {
      shapes.append(AvatarShape(.rect(x: avatarCenter - 17, y: py - 4, w: 34, h: 14, rx: 7), fill: .solid(color: sideCols[1])))
    }
    shapes.append(AvatarShape(.rect(x: avatarCenter - 17, y: py - 7, w: 34, h: 14, rx: 7), fill: bodyFill))
    if !isFlat || is3D {
      let rim = parsePaint(skin.rimTop)
      shapes.append(AvatarShape(.rect(x: avatarCenter - 15.5, y: py - 5.5, w: 31, h: 11, rx: 5.5),
                                stroke: rim.hex, strokeWidth: 1.9, opacity: 0.92))
    }
  }

  let eye = AvatarPoint(avatarCenter, avatarBaseY + geom.spec.eyeY)
  return AvatarScene(
    format: avatarSceneFormat, size: size, viewBox: avatarViewBox,
    backdropShapes: [], bodyClip: clip, shapes: shapes, finishShapes: finish,
    eyeCenter: eye, visorCenter: eye, accentGlowColor: avatar.resolvedEyeColor
  )
}

public struct ShapeGeometry: Sendable {
  public var spec: BoopShapeCatalogEntry
  public var path: [AvatarPathOp]
  public var pipY: Double
}

public func shapeGeometry(_ avatar: ResolvedAvatar, catalog: BoopCatalog = .standard) -> ShapeGeometry {
  let spec = catalog.shape(avatar.shape)
  if avatar.shape == .squircle && avatar.roundness != avatarDefaultRoundness {
    let pts = squirclePoints(roundness: avatar.roundness)
    let built = smoothCubicSegments(pts)
    return ShapeGeometry(spec: spec, path: pathOps(start: built.start, segments: built.segments), pipY: spec.pipY)
  }
  let start = (spec.start.count > 1 ? spec.start[0] : avatarCenter, spec.start.count > 1 ? spec.start[1] : avatarBaseY)
  return ShapeGeometry(spec: spec, path: pathOps(start: start, segments: spec.segments), pipY: spec.pipY)
}

private func pathOps(start: (Double, Double), segments: [BoopCubicSegment]) -> [AvatarPathOp] {
  var ops: [AvatarPathOp] = [.move(start.0, start.1)]
  for s in segments {
    let c1x = s.cp1.count > 0 ? s.cp1[0] : start.0
    let c1y = s.cp1.count > 1 ? s.cp1[1] : start.1
    let c2x = s.cp2.count > 0 ? s.cp2[0] : start.0
    let c2y = s.cp2.count > 1 ? s.cp2[1] : start.1
    let x = s.to.count > 0 ? s.to[0] : start.0
    let y = s.to.count > 1 ? s.to[1] : start.1
    ops.append(.cubic(c1x: c1x, c1y: c1y, c2x: c2x, c2y: c2y, x: x, y: y))
  }
  ops.append(.close)
  return ops
}

public func parsePaint(_ raw: String) -> (hex: String, opacity: Double) {
  let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  if s.hasPrefix("#") { return (s, 1) }
  if s.hasPrefix("rgba(") || s.hasPrefix("rgb(") {
    let inner = s.drop(while: { $0 != "(" }).dropFirst().dropLast()
    let parts = inner.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
    guard parts.count >= 3, let r = Int(parts[0]), let g = Int(parts[1]), let b = Int(parts[2]) else { return ("#FFFFFF", 1) }
    let a = parts.count > 3 ? (Double(parts[3]) ?? 1) : 1
    return (String(format: "#%02X%02X%02X", r, g, b), a)
  }
  return (s, 1)
}
