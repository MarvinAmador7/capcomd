#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import CapcomdStore
import CapcomdBot

/// Which AI an agent runs on, as the provider's own mark (owner's decision, 2026-10-27): one colour, never altered,
/// only to say what the agent runs on. Claude's spark and OpenAI's blossom (for Codex) are simple-icons' paths (CC0;
/// the marks are Anthropic's and OpenAI's trademarks), as design/onboarding/onboarding.dc.html uses them.
package enum ProviderMarks {
  /// simple-icons "openai", 24×24 viewBox (black or white only).
  package static let openai = SVGPath.parse("M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z")
  /// simple-icons "claude", 24×24 viewBox.
  package static let claude = SVGPath.parse("m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z")

  /// The GitHub mark (the inline setup's Repository and Account rows; design/setup/InlineSetup.dc.html), 24×24 viewBox.
  package static let github = SVGPath.parse("M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12")

  /// Docker's mark (simple-icons "docker", CC0; the mark is Docker, Inc.'s trademark), one colour, for Local in
  /// Settings › Runs. 24×24 viewBox; the path is the one on design/settings/Runs.dc.html.
  package static let docker = SVGPath.parse("M13.983 11.078h2.119a.186.186 0 00.186-.185V9.006a.186.186 0 00-.186-.186h-2.119a.185.185 0 00-.185.185v1.888c0 .102.083.185.185.185m-2.954-5.43h2.118a.186.186 0 00.186-.186V3.574a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.888c0 .102.082.185.185.185m0 2.716h2.118a.187.187 0 00.186-.186V6.29a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.887c0 .102.082.185.185.186m-2.93 0h2.12a.186.186 0 00.184-.186V6.29a.185.185 0 00-.185-.185H8.1a.185.185 0 00-.185.185v1.887c0 .102.083.185.185.186m-2.964 0h2.119a.186.186 0 00.185-.186V6.29a.185.185 0 00-.185-.185H5.136a.186.186 0 00-.186.185v1.887c0 .102.084.185.186.186m5.893 2.715h2.118a.186.186 0 00.186-.185V9.006a.186.186 0 00-.186-.186h-2.118a.185.185 0 00-.185.185v1.888c0 .102.082.185.185.185m-2.93 0h2.12a.185.185 0 00.184-.185V9.006a.185.185 0 00-.184-.186h-2.12a.185.185 0 00-.184.185v1.888c0 .102.083.185.185.185m-2.964 0h2.119a.185.185 0 00.185-.185V9.006a.185.185 0 00-.184-.186h-2.12a.186.186 0 00-.186.186v1.887c0 .102.084.185.186.185m-2.92 0h2.12a.185.185 0 00.184-.185V9.006a.185.185 0 00-.184-.186h-2.12a.185.185 0 00-.184.185v1.888c0 .102.082.185.185.185M23.763 9.89c-.065-.051-.672-.51-1.954-.51-.338.001-.676.03-1.01.087-.248-1.7-1.653-2.53-1.716-2.566l-.344-.199-.226.327c-.284.438-.49.922-.612 1.43-.23.97-.09 1.882.403 2.661-.595.332-1.55.413-1.744.42H.751a.751.751 0 00-.75.748 11.376 11.376 0 00.692 4.062c.545 1.428 1.355 2.48 2.41 3.124 1.18.723 3.1 1.137 5.275 1.137.983.003 1.963-.086 2.93-.266a12.248 12.248 0 003.823-1.389c.98-.567 1.86-1.288 2.61-2.136 1.252-1.418 1.998-2.997 2.553-4.4h.221c1.372 0 2.215-.549 2.68-1.009.309-.293.55-.65.707-1.046l.098-.288Z")

  /// fx (fx.sh, the third harness): capcomd's own plain monogram, a lowercase "fx" in one colour, drawn here (not
  /// fx's logo), 24×24 viewBox: the f's hooked stem and crossbar, then the x's two strokes.
  package static let fx = SVGPath.parse("M4.8 20V7.5C4.8 5 6.2 3.5 8.6 3.5H11.1V6.1H8.8C7.8 6.1 7.4 6.6 7.4 7.6V20Z M2.6 9H10.1V11.4H2.6Z M11.6 9H14.6L21.4 20H18.4Z M18.4 9H21.4L14.6 20H11.6Z")
  /// A provider this app doesn't know (a plugin's harness): a generic chip, SF Symbol `cpu`.
  package static let genericSymbol = "cpu"

  /// The brand colour for the badge (Claude's coral); OpenAI's mark is black or white only, and so are fx's and a
  /// generic one.
  package static func badgeTint(_ p: Provider) -> Color { p == .claude ? Theme.Provider.claude : .white }
}

/// Marks of the places agents run, by the descriptor's `mark` id (ADR-021 §6): bundled, never downloaded. Known ids
/// get their mark (Docker's official one; boxd the cloud glyph until boxd's own arrives); an unknown id gets an SF
/// Symbol by kind: `laptopcomputer` on this Mac, `cloud` for a cloud. With no kind (an older daemon, no descriptor), a box.
package enum PlaceMarks {
  package enum Glyph { case path(String, Path), symbol(String) }
  package static func glyph(_ mark: String, kind: SandboxDescriptor.Kind?) -> Glyph {
    switch mark {
    case "docker": return .path("docker", ProviderMarks.docker)
    case "boxd": return .symbol("cloud")
    default: return kindGlyph(kind)
    }
  }
  /// A kind of place, not its provider (Settings › Runs section headers, "Local" / "Cloud"): the composer's Local /
  /// Cloud switch's symbols.
  package static func kindGlyph(_ kind: SandboxDescriptor.Kind?) -> Glyph {
    switch kind {
    case .local: return .symbol("laptopcomputer")
    case .cloud: return .symbol("cloud")
    case nil: return .symbol("shippingbox")
    }
  }
}

/// The mark at `size` points, in the current foreground style.
package struct ProviderMark: View {
  package let provider: Provider
  package var size: CGFloat = 12
  package init(provider: Provider, size: CGFloat = 12) { self.provider = provider; self.size = size }
  package var body: some View {
    Group {
      switch provider {
      case .claude: SVGShape(path: ProviderMarks.claude, viewBox: 24).frame(width: size, height: size)
      case .codex: SVGShape(path: ProviderMarks.openai, viewBox: 24).frame(width: size, height: size)
      case .fx: SVGShape(path: ProviderMarks.fx, viewBox: 24).frame(width: size, height: size)
      case .other: Image(systemName: ProviderMarks.genericSymbol).resizable().scaledToFit().frame(width: size, height: size)
      }
    }
    .accessibilityLabel(provider.displayName)
  }
}

/// A bot with its provider's mark on its bottom-right corner (owner's explicit exception to "nothing on the bots"):
/// a disc in the surface colour, the mark in its brand colour. Small and full sizes only; xs rows carry the mark in
/// their trailing column instead.
package struct ProvidedBot: View {
  package let traits: BotTraits?
  package let avatar: ResolvedAvatar?
  package let size: BotSize
  package var cell: CGFloat = 1
  package let provider: Provider?
  package init(traits: BotTraits?, size: BotSize, cell: CGFloat = 1, provider: Provider?) {
    self.traits = traits; self.avatar = nil; self.size = size; self.cell = cell; self.provider = provider
  }
  package init(avatar: ResolvedAvatar?, size: BotSize, cell: CGFloat = 1, provider: Provider?) {
    self.traits = nil; self.avatar = avatar; self.size = size; self.cell = cell; self.provider = provider
  }
  package init(avatar: ResolvedAvatar?, traits: BotTraits?, size: BotSize, cell: CGFloat = 1, provider: Provider?) {
    self.traits = traits; self.avatar = avatar; self.size = size; self.cell = cell; self.provider = provider
  }
  package var body: some View {
    let side = CGFloat(BotAvatar.cells(size)) * cell, disc = Theme.Provider.badge(side)
    Group {
      if let avatar { BotAvatar(avatar: avatar, size: size, cell: cell) }
      else { BotAvatar(traits: traits, size: size, cell: cell) }
    }
      .overlay(alignment: .bottomTrailing) {
        if let provider, disc > 0 {
          ProviderMark(provider: provider, size: disc * Theme.Provider.markRatio)
            .foregroundStyle(ProviderMarks.badgeTint(provider))
            .frame(width: disc, height: disc)
            .background(Circle().fill(Theme.Provider.badgeFill))
            .overlay(Circle().strokeBorder(Theme.Provider.badgeStroke, lineWidth: 0.5))
            .offset(x: disc * Theme.Provider.badgeOut, y: disc * Theme.Provider.badgeOut)
            .accessibilityHidden(true)
        }
      }
  }
}

package struct SVGShape: Shape {
  package let path: Path
  package let viewBox: CGFloat
  package init(path: Path, viewBox: CGFloat) { self.path = path; self.viewBox = viewBox }
  package func path(in rect: CGRect) -> Path {
    let s = min(rect.width, rect.height) / viewBox
    return path.applying(CGAffineTransform(a: s, b: 0, c: 0, d: s, tx: rect.minX + (rect.width - viewBox * s) / 2, ty: rect.minY + (rect.height - viewBox * s) / 2))
  }
}

/// SVG path data (M L H V C S Q T A Z, absolute and relative) to a Path.
package enum SVGPath {
  /// An elliptical arc as cubic Béziers (SVG 1.1 F.6.5: endpoint to centre parameterisation, then ≤ 90° pieces).
  package static func arc(_ p: inout Path, from a: CGPoint, to b: CGPoint, rx rx0: CGFloat, ry ry0: CGFloat, rotation deg: CGFloat, large: Bool, sweep: Bool) {
    guard a != b else { return }
    guard rx0 > 0, ry0 > 0 else { p.addLine(to: b); return }
    let phi = deg * .pi / 180, c = cos(phi), s = sin(phi)
    let dx = (a.x - b.x) / 2, dy = (a.y - b.y) / 2
    let x1 = c * dx + s * dy, y1 = -s * dx + c * dy
    var rx = rx0, ry = ry0
    let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
    if lambda > 1 { rx *= lambda.squareRoot(); ry *= lambda.squareRoot() }
    let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1, den = rx * rx * y1 * y1 + ry * ry * x1 * x1
    let coef = (large != sweep ? 1 : -1) * (max(0, num / den)).squareRoot()
    let cxp = coef * rx * y1 / ry, cyp = -coef * ry * x1 / rx
    let cx = c * cxp - s * cyp + (a.x + b.x) / 2, cy = s * cxp + c * cyp + (a.y + b.y) / 2
    func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat { atan2(ux * vy - uy * vx, ux * vx + uy * vy) }
    let ux = (x1 - cxp) / rx, uy = (y1 - cyp) / ry, vx = (-x1 - cxp) / rx, vy = (-y1 - cyp) / ry
    let t1 = angle(1, 0, ux, uy)
    var dt = angle(ux, uy, vx, vy)
    if !sweep && dt > 0 { dt -= 2 * .pi } else if sweep && dt < 0 { dt += 2 * .pi }
    let pieces = max(1, Int((abs(dt) / (.pi / 2)).rounded(.up)))
    let step = dt / CGFloat(pieces), k = 4 / 3 * tan(step / 4)
    func map(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: cx + c * rx * x - s * ry * y, y: cy + s * rx * x + c * ry * y) }
    var t = t1
    for n in 0..<pieces {
      let t2 = t + step
      let p1 = map(cos(t) - k * sin(t), sin(t) + k * cos(t)), p2 = map(cos(t2) + k * sin(t2), sin(t2) - k * cos(t2))
      p.addCurve(to: n == pieces - 1 ? b : map(cos(t2), sin(t2)), control1: p1, control2: p2)
      t = t2
    }
  }

  package static func parse(_ d: String) -> Path {
    var p = Path(), i = d.startIndex, cmd: Character = "M"
    var cur = CGPoint.zero, start = CGPoint.zero, lastCtrl: CGPoint? = nil, lastQuad: CGPoint? = nil
    func skip() { while i < d.endIndex, d[i] == " " || d[i] == "," || d[i] == "\n" || d[i] == "\t" { i = d.index(after: i) } }
    func number() -> CGFloat? {
      skip()
      var j = i, seenDot = false, seenExp = false
      if j < d.endIndex, d[j] == "-" || d[j] == "+" { j = d.index(after: j) }
      while j < d.endIndex {
        let c = d[j]
        if c.isNumber { j = d.index(after: j) }
        else if c == ".", !seenDot, !seenExp { seenDot = true; j = d.index(after: j) }
        else if c == "e" || c == "E", !seenExp { seenExp = true; j = d.index(after: j); if j < d.endIndex, d[j] == "-" || d[j] == "+" { j = d.index(after: j) } }
        else { break }
      }
      guard j > i, let v = Double(d[i..<j]) else { return nil }
      i = j; return CGFloat(v)
    }
    func flag() -> Bool? {
      skip()
      guard i < d.endIndex, d[i] == "0" || d[i] == "1" else { return nil }
      defer { i = d.index(after: i) }
      return d[i] == "1"
    }
    func pt(_ rel: Bool) -> CGPoint? {
      guard let x = number(), let y = number() else { return nil }
      return rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
    }
    while true {
      skip()
      guard i < d.endIndex else { break }
      if d[i].isLetter { cmd = d[i]; i = d.index(after: i) }
      let rel = cmd.isLowercase
      switch cmd.uppercased() {
      case "M":
        guard let q = pt(rel) else { return p }
        p.move(to: q); cur = q; start = q; cmd = rel ? "l" : "L"   // further pairs are line-tos
        lastCtrl = nil; lastQuad = nil
      case "L":
        guard let q = pt(rel) else { return p }
        p.addLine(to: q); cur = q; lastCtrl = nil; lastQuad = nil
      case "H":
        guard let x = number() else { return p }
        cur = CGPoint(x: rel ? cur.x + x : x, y: cur.y); p.addLine(to: cur); lastCtrl = nil; lastQuad = nil
      case "V":
        guard let y = number() else { return p }
        cur = CGPoint(x: cur.x, y: rel ? cur.y + y : y); p.addLine(to: cur); lastCtrl = nil; lastQuad = nil
      case "C":
        guard let c1 = pt(rel), let c2 = pt(rel), let q = pt(rel) else { return p }
        p.addCurve(to: q, control1: c1, control2: c2); cur = q; lastCtrl = c2; lastQuad = nil
      case "S":
        let c1 = lastCtrl.map { CGPoint(x: 2 * cur.x - $0.x, y: 2 * cur.y - $0.y) } ?? cur
        guard let c2 = pt(rel), let q = pt(rel) else { return p }
        p.addCurve(to: q, control1: c1, control2: c2); cur = q; lastCtrl = c2; lastQuad = nil
      case "Q":
        guard let c = pt(rel), let q = pt(rel) else { return p }
        p.addQuadCurve(to: q, control: c); cur = q; lastQuad = c; lastCtrl = nil
      case "T":
        let c = lastQuad.map { CGPoint(x: 2 * cur.x - $0.x, y: 2 * cur.y - $0.y) } ?? cur
        guard let q = pt(rel) else { return p }
        p.addQuadCurve(to: q, control: c); cur = q; lastQuad = c; lastCtrl = nil
      case "A":
        // rx ry x-axis-rotation large-arc-flag sweep-flag x y; flags may run into the next number ("00-.186").
        guard let rx = number(), let ry = number(), let rot = number(), let large = flag(), let sweep = flag(), let q = pt(rel) else { return p }
        arc(&p, from: cur, to: q, rx: abs(rx), ry: abs(ry), rotation: rot, large: large, sweep: sweep)
        cur = q; lastCtrl = nil; lastQuad = nil
      case "Z":
        p.closeSubpath(); cur = start; lastCtrl = nil; lastQuad = nil
        skip(); if i < d.endIndex, !d[i].isLetter { return p }   // Z takes no numbers
      default:
        return p   // arcs and anything else: not supported
      }
    }
    return p
  }
}
#endif
