#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdBot
import CapcomdStore
import CapcomdUI

/// Native macOS Bot Avatar Builder studio: live 144 pt tilt stage, 14/24/64 pt scale check,
/// 16 silhouettes, 12 flat swatches, 45 skins, 3 eye styles, 2D/3D, crest pip, and expressions.
package struct AvatarBuilderView: View {
  @Bindable package var builder: AvatarBuilderModel
  package let onClose: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var tiltX: Double = 0
  @State private var tiltY: Double = 0

  package init(builder: AvatarBuilderModel, onClose: @escaping () -> Void) {
    self.builder = builder
    self.onClose = onClose
  }

  package var body: some View {
    let t = Theme.Desk.Team.self
    VStack(spacing: 0) {
      header
      Rectangle().fill(t.line).frame(height: 0.5)
      HStack(spacing: 0) {
        stageColumn
          .frame(width: 248)
        Rectangle().fill(t.line).frame(width: 0.5)
        inspectorColumn
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      Rectangle().fill(t.line).frame(height: 0.5)
      footer
    }
    .frame(width: 660, height: 500)
    .background(t.sheetFill)
    .accessibilityIdentifier("avatar-builder-studio")
  }

  private var header: some View {
    HStack(spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: "Avatar Studio · \(builder.profileTitle)")
          .font(.system(size: 13.5, weight: .semibold))
          .foregroundStyle(Theme.Affect.t1)
        Text(verbatim: "\(builder.resolved.name) · \(builder.resolved.shape.label) · \(builder.resolved.mode.label)")
          .font(.system(size: 11.5))
          .foregroundStyle(Theme.Affect.t3)
      }
      Spacer(minLength: 8)
      Picker("", selection: $builder.tab) {
        ForEach(AvatarBuilderTab.allCases) { tab in
          Text(verbatim: tab.label).tag(tab)
            .accessibilityIdentifier("avatar-tab-\(tab.rawValue)")
        }
      }
      .labelsHidden()
      .pickerStyle(.segmented)
      .frame(width: 210)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 11)
  }

  private var stageColumn: some View {
    let t = Theme.Desk.Team.self
    return VStack(spacing: 14) {
      ZStack {
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .fill(t.surface)
          .overlay(
            RadialGradient(
              colors: [hexColor(builder.resolved.colorHex).opacity(0.20), hexColor(builder.resolved.resolvedEyeColor).opacity(0.08), .clear],
              center: .center, startRadius: 10, endRadius: 95
            )
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
          )
          .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(t.botRing, lineWidth: 0.75))

        BotAvatar(avatar: builder.resolved, size: .full, cell: 144.0 / 32.0)
          .frame(width: 144, height: 144)
          .rotation3DEffect(.degrees(reduceMotion ? 0 : tiltY), axis: (x: 1, y: 0, z: 0))
          .rotation3DEffect(.degrees(reduceMotion ? 0 : tiltX), axis: (x: 0, y: 1, z: 0))
          .animation(.easeOut(duration: 0.16), value: tiltX)
          .animation(.easeOut(duration: 0.16), value: tiltY)
      }
      .frame(width: 196, height: 196)
      .onContinuousHover { phase in
        switch phase {
        case .active(let pt):
          tiltX = ((pt.x / 196.0) - 0.5) * 14
          tiltY = -((pt.y / 196.0) - 0.5) * 14
        case .ended:
          tiltX = 0; tiltY = 0
        }
      }
      .accessibilityIdentifier("avatar-builder-preview")

      VStack(spacing: 6) {
        Text(verbatim: "APP SIZES")
          .font(.system(size: 10, weight: .semibold))
          .tracking(0.5)
          .foregroundStyle(Theme.Affect.t4)
        HStack(alignment: .bottom, spacing: 16) {
          sizeBadge(size: .xs, cell: 1, label: "14 pt")
          sizeBadge(size: .small, cell: 1, label: "24 pt")
          sizeBadge(size: .full, cell: 44.0 / 32.0, label: "44 pt")
        }
        .padding(.vertical, 8)
        .padding(.horizontal, 12)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.white.opacity(0.03)))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(t.line, lineWidth: 0.5))
      }

      VStack(alignment: .leading, spacing: 6) {
        Text(verbatim: "SEED")
          .font(.system(size: 10, weight: .semibold))
          .tracking(0.5)
          .foregroundStyle(Theme.Affect.t4)
        HStack(spacing: 6) {
          TextField("seed", text: $builder.seedInput)
            .textFieldStyle(.plain)
            .font(.system(size: 12, design: .monospaced))
            .foregroundStyle(Theme.Affect.t1)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(t.surface))
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(t.line, lineWidth: 0.5))
            .onSubmit { builder.commitSeed(builder.seedInput) }
            .accessibilityIdentifier("avatar-builder-seed")

          Button { builder.reroll() } label: {
            Image(systemName: "dice")
              .font(.system(size: 12, weight: .medium))
              .frame(width: 28, height: 26)
              .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(t.seg))
          }
          .buttonStyle(PressableStyle())
          .help("Reroll seed")
          .accessibilityLabel("Reroll seed")
          .accessibilityIdentifier("avatar-builder-reroll")
        }
      }

      Spacer(minLength: 0)
    }
    .padding(16)
  }

  private func sizeBadge(size: BotSize, cell: CGFloat, label: String) -> some View {
    let side = CGFloat(BotAvatar.cells(size)) * cell
    return VStack(spacing: 4) {
      BotAvatar(avatar: builder.resolved, size: size, cell: cell)
        .frame(width: side, height: side)
      Text(verbatim: label)
        .font(.system(size: 10, design: .monospaced))
        .foregroundStyle(Theme.Affect.t3)
    }
  }

  private var inspectorColumn: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        switch builder.tab {
        case .shape: shapeInspector
        case .look: lookInspector
        case .face: faceInspector
        }
      }
      .padding(16)
    }
    .scrollIndicators(.automatic)
  }

  private var shapeInspector: some View {
    let t = Theme.Desk.Team.self
    return VStack(alignment: .leading, spacing: 18) {
      sectionHeader("SILHOUETTES", subtitle: "Sixteen cubic-Bezier bodies")
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 72), spacing: 8)], spacing: 8) {
        ForEach(AvatarShapeId.allCases, id: \.self) { shape in
          let selected = builder.resolved.shape == shape
          Button { builder.setShape(shape) } label: {
            VStack(spacing: 4) {
              BotAvatar(avatar: builder.shapePreview(shape), size: .full, cell: 36.0 / 32.0)
                .frame(width: 36, height: 36)
              Text(verbatim: shape.label)
                .font(.system(size: 10, weight: selected ? .semibold : .regular))
                .foregroundStyle(Theme.Affect.t1)
                .lineLimit(1)
            }
            .padding(6)
            .frame(maxWidth: .infinity)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(selected ? t.seg : t.surface))
            .overlay(
              RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(selected ? Color.accentColor : t.line, lineWidth: selected ? 1.5 : 0.5)
            )
          }
          .buttonStyle(PressableStyle())
          .accessibilityIdentifier("avatar-shape-\(shape.rawValue)")
          .accessibilityLabel(shape.label)
        }
      }
      if builder.resolved.shape == .squircle {
        sectionHeader("ROUNDNESS", subtitle: "Cushion corners, 0–100")
        Slider(value: Binding(
          get: { Double(builder.resolved.roundness) },
          set: { builder.setRoundness(Int($0.rounded())) }
        ), in: 0...100, step: 1)
        .accessibilityIdentifier("avatar-roundness")
      }
    }
  }

  private var lookInspector: some View {
    VStack(alignment: .leading, spacing: 16) {
      sectionHeader("MODE", subtitle: nil)
      HStack(spacing: 6) {
        ForEach(AvatarMode.allCases, id: \.self) { mode in
          chipButton(title: mode.label, selected: builder.resolved.mode == mode, id: "avatar-mode-\(mode.rawValue)") {
            builder.setMode(mode)
          }
        }
      }
      sectionHeader("VIEW", subtitle: nil)
      HStack(spacing: 6) {
        ForEach(AvatarView.allCases, id: \.self) { view in
          chipButton(title: view.label, selected: builder.resolved.view == view, id: "avatar-view-\(view.rawValue)") {
            builder.setView(view)
          }
        }
      }
      if builder.resolved.mode == .flat {
        sectionHeader("FLAT COLOR", subtitle: nil)
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 92), spacing: 6)], spacing: 6) {
          ForEach(BoopCatalog.standard.flatColors, id: \.id) { col in
            chipButton(title: col.label, selected: builder.resolved.color == col.id.rawValue, id: "avatar-color-\(col.id.rawValue)") {
              builder.setColor(col.id.rawValue)
            }
          }
        }
      } else {
        ForEach(AvatarSkinCategory.allCases, id: \.self) { cat in
          sectionHeader(cat.label.uppercased(), subtitle: nil)
          LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 6)], spacing: 6) {
            ForEach(BoopCatalog.standard.skins.filter { $0.category == cat }, id: \.id) { skin in
              chipButton(title: skin.name, selected: builder.resolved.skin == skin.id, id: "avatar-skin-\(skin.id.rawValue)") {
                builder.setSkin(skin.id)
              }
            }
          }
        }
      }
    }
  }

  private var faceInspector: some View {
    VStack(alignment: .leading, spacing: 16) {
      sectionHeader("EYES", subtitle: nil)
      HStack(spacing: 6) {
        ForEach(AvatarEyeStyle.allCases, id: \.self) { style in
          chipButton(title: style.label, selected: builder.resolved.eyeStyle == style, id: "avatar-eyes-\(style.rawValue)") {
            builder.setEyeStyle(style)
          }
        }
      }
      HStack(spacing: 6) {
        chipButton(title: "Knockout", selected: builder.resolved.knockoutEyes, id: "avatar-knockout") {
          builder.setKnockoutEyes(!builder.resolved.knockoutEyes)
        }
        chipButton(title: "Crest", selected: builder.resolved.crest, id: "avatar-crest") {
          builder.setCrest(!builder.resolved.crest)
        }
      }
      sectionHeader("EXPRESSION", subtitle: nil)
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: 6)], spacing: 6) {
        ForEach(ExpressionId.allCases, id: \.self) { expr in
          chipButton(title: expr.rawValue, selected: builder.resolved.expression == expr, id: "avatar-expression-\(expr.rawValue)") {
            builder.setExpression(expr)
          }
        }
      }
    }
  }

  private var footer: some View {
    HStack(spacing: 10) {
      Button { builder.applyStyleAsDefault() } label: {
        Text(verbatim: builder.appliedAsDefault ? "Applied as Default" : "Apply Style as Default")
          .font(.system(size: 11.5, weight: .medium))
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
      .accessibilityIdentifier("avatar-apply-default")

      Button { builder.resetToAuto() } label: {
        Text(verbatim: "Reset to Auto")
          .font(.system(size: 11.5))
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
      .accessibilityIdentifier("avatar-reset-auto")

      Spacer(minLength: 8)

      Text(verbatim: builder.statusText)
        .font(.system(size: 11))
        .foregroundStyle(Theme.Affect.t3)

      Button("Done") { onClose() }
        .buttonStyle(.borderedProminent)
        .controlSize(.small)
        .keyboardShortcut(.defaultAction)
        .accessibilityIdentifier("avatar-builder-done")
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
  }

  private func sectionHeader(_ title: String, subtitle: String?) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: title)
        .font(.system(size: 10.5, weight: .semibold))
        .tracking(0.5)
        .foregroundStyle(Theme.Affect.t3)
      if let subtitle {
        Text(verbatim: subtitle)
          .font(.system(size: 11))
          .foregroundStyle(Theme.Affect.t4)
      }
    }
  }

  private func chipButton(title: String, selected: Bool, id: String, action: @escaping () -> Void) -> some View {
    let t = Theme.Desk.Team.self
    return Button(action: action) {
      Text(verbatim: title)
        .font(.system(size: 11.5, weight: selected ? .semibold : .regular))
        .foregroundStyle(selected ? Theme.Affect.t1 : Theme.Affect.t2)
        .lineLimit(1)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(selected ? t.seg : t.surface))
        .overlay(
          RoundedRectangle(cornerRadius: 7, style: .continuous)
            .strokeBorder(selected ? Color.accentColor : t.line, lineWidth: selected ? 1.2 : 0.5)
        )
    }
    .buttonStyle(PressableStyle())
    .accessibilityIdentifier(id)
  }

  private func hexColor(_ hex: String) -> Color {
    let clean = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    var v: UInt64 = 0
    Scanner(string: clean).scanHexInt64(&v)
    let r = Double((v >> 16) & 0xFF) / 255
    let g = Double((v >> 8) & 0xFF) / 255
    let b = Double(v & 0xFF) / 255
    return Color(red: r, green: g, blue: b)
  }
}
#endif
