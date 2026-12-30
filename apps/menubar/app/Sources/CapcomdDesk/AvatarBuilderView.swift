#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdBot
import CapcomdStore
import CapcomdUI

/// Native macOS Bot Avatar Builder studio: live 144 pt tilt stage, 14/24/64 pt scale check,
/// 4 live-seeded collections (Pixel, Sculpted, Geometric, Aura), curated presets, surface finishes,
/// size-adaptive textures, backdrops, 10 palettes, dynamic trait slots, and dual-layer default action.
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

  // MARK: - Header

  private var header: some View {
    HStack(spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: "Avatar Studio · \(builder.profileTitle)")
          .font(.system(size: 13.5, weight: .semibold))
          .foregroundStyle(Theme.Affect.t1)
        Text(verbatim: "\(builder.resolved.name) · \(builder.resolved.collection.label) · \(builder.resolved.surface.finish.label)")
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

  // MARK: - Left Stage (Hero Preview + HUD Scale Check + Seed)

  private var stageColumn: some View {
    let t = Theme.Desk.Team.self
    let pal = AvatarCatalogV2.standard.paletteColors(builder.resolved.palette)
    return VStack(spacing: 14) {
      // Hero 144 pt interactive preview card with subtle radial glow & pointer tilt
      ZStack {
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .fill(t.surface)
          .overlay(
            RadialGradient(
              colors: [hexColor(pal.eye).opacity(0.20), hexColor(pal.body1).opacity(0.08), .clear],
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

      // Real-world HUD legibility strip: 14 pt (tree/mentions), 24 pt (header), 64 pt (team profile)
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

      // Seed field + Reroll button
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

  // MARK: - Right Inspector

  private var inspectorColumn: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        switch builder.tab {
        case .style: styleInspector
        case .surface: surfaceInspector
        case .traits: traitsInspector
        }
      }
      .padding(16)
    }
    .scrollIndicators(.automatic)
  }

  private var styleInspector: some View {
    let t = Theme.Desk.Team.self
    let cat = AvatarCatalogV2.standard
    return VStack(alignment: .leading, spacing: 18) {
      sectionHeader("COLLECTIONS", subtitle: "Same identity seed, 4 distinct art styles")
      LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
        ForEach(AvatarCollection.allCases, id: \.self) { col in
          let meta = cat.meta(col)
          let selected = builder.resolved.collection == col
          Button { builder.selectCollection(col) } label: {
            HStack(spacing: 10) {
              BotAvatar(avatar: builder.collectionPreview(col), size: .full, cell: 44.0 / 32.0)
                .frame(width: 44, height: 44)
              VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: meta.label)
                  .font(.system(size: 12.5, weight: .semibold))
                  .foregroundStyle(Theme.Affect.t1)
                Text(verbatim: meta.tagline)
                  .font(.system(size: 10.5))
                  .foregroundStyle(Theme.Affect.t3)
                  .lineLimit(2)
              }
              Spacer(minLength: 0)
            }
            .padding(9)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(selected ? t.seg : t.surface))
            .overlay(
              RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(selected ? Color.accentColor : t.line, lineWidth: selected ? 1.5 : 0.5)
            )
          }
          .buttonStyle(PressableStyle())
          .accessibilityIdentifier("avatar-collection-\(col.rawValue)")
          .accessibilityLabel(meta.label)
        }
      }

      sectionHeader("CURATED PRESETS", subtitle: "One-click studio finishes across collections")
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 112), spacing: 8)], spacing: 8) {
        ForEach(cat.presets) { preset in
          Button { builder.applyPreset(preset) } label: {
            HStack(spacing: 6) {
              Text(verbatim: preset.label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(Theme.Affect.t1)
                .lineLimit(1)
              Spacer(minLength: 0)
              Text(verbatim: preset.collection.label)
                .font(.system(size: 9.5))
                .foregroundStyle(Theme.Affect.t3)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 7)
            .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(t.surface))
            .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(t.line, lineWidth: 0.5))
          }
          .buttonStyle(PressableStyle())
          .accessibilityIdentifier("avatar-preset-\(preset.id)")
        }
      }
    }
  }

  private var surfaceInspector: some View {
    let t = Theme.Desk.Team.self
    let cat = AvatarCatalogV2.standard
    return VStack(alignment: .leading, spacing: 16) {
      // Finishes
      VStack(alignment: .leading, spacing: 8) {
        sectionHeader("SURFACE FINISH", subtitle: nil)
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: 6)], spacing: 6) {
          ForEach(SurfaceFinish.allCases, id: \.self) { fin in
            let on = builder.resolved.surface.finish == fin
            chipButton(title: fin.label, selected: on, id: "avatar-finish-\(fin.rawValue)") {
              builder.setFinish(fin)
            }
          }
        }
      }

      // Textures + Intensity
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          sectionHeader("TEXTURE", subtitle: nil)
          Spacer()
          if builder.resolved.surface.texture != .none {
            Picker("", selection: Binding(
              get: { builder.resolved.surface.textureIntensity },
              set: { builder.setTextureIntensity($0) }
            )) {
              ForEach(TextureIntensity.allCases, id: \.self) { i in Text(verbatim: i.label).tag(i) }
            }
            .labelsHidden().pickerStyle(.segmented).frame(width: 132)
          }
        }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 76), spacing: 6)], spacing: 6) {
          ForEach(SurfaceTexture.allCases, id: \.self) { tex in
            let on = builder.resolved.surface.texture == tex
            chipButton(title: tex.label, selected: on, id: "avatar-texture-\(tex.rawValue)") {
              builder.setTexture(tex)
            }
          }
        }
      }

      // Backdrops
      VStack(alignment: .leading, spacing: 8) {
        sectionHeader("BACKDROP", subtitle: nil)
        HStack(spacing: 6) {
          ForEach(BackdropStyle.allCases, id: \.self) { bg in
            let on = builder.resolved.surface.backdrop == bg
            chipButton(title: bg.label, selected: on, id: "avatar-backdrop-\(bg.rawValue)") {
              builder.setBackdrop(bg)
            }
          }
        }
      }

      // 10 High-Contrast Palettes
      VStack(alignment: .leading, spacing: 8) {
        sectionHeader("PALETTE", subtitle: nil)
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 6)], spacing: 6) {
          ForEach(cat.palettes) { pal in
            let on = builder.resolved.palette == pal.id
            Button { builder.setPalette(pal.id) } label: {
              HStack(spacing: 6) {
                HStack(spacing: 2) {
                  Circle().fill(hexColor(pal.colors.body1)).frame(width: 9, height: 9)
                  Circle().fill(hexColor(pal.colors.accent0)).frame(width: 9, height: 9)
                  Circle().fill(hexColor(pal.colors.eye)).frame(width: 9, height: 9)
                }
                Text(verbatim: pal.label)
                  .font(.system(size: 11, weight: on ? .semibold : .regular))
                  .foregroundStyle(Theme.Affect.t1)
                  .lineLimit(1)
                Spacer(minLength: 0)
              }
              .padding(.horizontal, 8)
              .padding(.vertical, 6)
              .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(on ? t.seg : t.surface))
              .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(on ? Color.accentColor : t.line, lineWidth: on ? 1.2 : 0.5))
            }
            .buttonStyle(PressableStyle())
            .accessibilityIdentifier("avatar-palette-\(pal.id)")
          }
        }
      }
    }
  }

  private var traitsInspector: some View {
    let meta = AvatarCatalogV2.standard.meta(builder.resolved.collection)
    return VStack(alignment: .leading, spacing: 14) {
      sectionHeader("\(meta.label.uppercased()) TRAITS", subtitle: "Fine-tune individual features for this collection")
      ForEach(meta.slots) { slot in
        let current = builder.resolved.traits[slot.id] ?? ""
        VStack(alignment: .leading, spacing: 6) {
          HStack {
            Text(verbatim: slot.label)
              .font(.system(size: 11.5, weight: .semibold))
              .foregroundStyle(Theme.Affect.t2)
            Spacer()
            if builder.resolved.overrides.contains(slot.id) {
              Text(verbatim: "Pinned")
                .font(.system(size: 10))
                .foregroundStyle(Color.accentColor)
            }
          }
          LazyVGrid(columns: [GridItem(.adaptive(minimum: 78), spacing: 5)], spacing: 5) {
            ForEach(slot.parts) { part in
              chipButton(title: part.label, selected: current == part.id, id: "avatar-trait-\(slot.id)-\(part.id)") {
                builder.setTrait(slot: slot.id, id: part.id)
              }
            }
          }
        }
      }
    }
  }

  // MARK: - Footer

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

  // MARK: - Helpers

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
