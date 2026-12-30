#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import AppKit
import CapcomdStore
import CapcomdUI
import CapcomdBot

// Profile proposals (capability profiles.propose; ProfilePropose.dc.html). The full card where the decision is owed (the
// run's root thread, in the line's place), one line with Review everywhere else (the asker's own thread and its
// column's foot, Needs you), and the decided lines. The card is the question card's frame with the Team page's parts:
// the proposed bot and name, SOUL.md, the settings row that opens in place. Colour only on status words: "needs you"
// and the powers beyond the proposer's, in amber.

/// The full card. `placement` as the question card's: in a thread in place of the line, or in Review's popover.
struct ProposalCard: View {
  enum Placement {
    case inline
    case popover(done: () -> Void)
    var isPopover: Bool { if case .popover = self { return true }; return false }
  }
  @Environment(DeskModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  let card: ProposalCardModel
  let focused: Bool
  var placement: Placement = .inline
  @State private var name = ""
  @State private var soulOpen = false
  @State private var soul = ""
  @State private var settingsOpen = false
  /// Decline asks for the note that goes back to the agent, in the foot's place.
  @State private var declining = false
  @State private var note = ""
  @FocusState private var noteFocused: Bool
  @FocusState private var nameFocused: Bool

  var body: some View {
    let p = card.proposal
    return VStack(alignment: .leading, spacing: 12) {
      who
      face
      attachment
      meta
      if let h = p.holds { AskAside(symbol: "hourglass", label: "Waiting on this", words: h.plain) }
      if !p.powers.isEmpty { beyond }
      if let r = card.refusal {
        Text(verbatim: r).font(.system(size: 12)).foregroundStyle(Theme.red).fixedSize(horizontal: false, vertical: true)
      }
      if declining { declineFoot } else { foot }
    }
    .padding(.horizontal, 16).padding(.vertical, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.AskCard.card))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.AskCard.line, lineWidth: 0.5))
    .padding(placement.isPopover ? 10 : 0)
    .onAppear { name = card.draft.name; soul = card.draft.persona ?? "" }
    .onChange(of: card.draft.name) { _, v in if !nameFocused { name = v } }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Profile proposed by \(card.askerName)")
  }

  /// "rate limit api  planner · proposes a profile", with its bot.
  private var who: some View {
    HStack(spacing: 6) {
      if let s = model.agent(card.askerId), s.avatar != nil || s.bot != nil {
        BotAvatar(avatar: s.avatar, traits: s.bot, size: .xs).frame(width: 16, height: 16)
      }
      Text(verbatim: card.askerName).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.AskCard.t1).lineLimit(1)
      Text(verbatim: card.whoLine).font(.system(size: 12)).foregroundStyle(Theme.AskCard.t3).lineLimit(1)
    }
  }

  /// The proposed bot (a click opens the Avatar Studio), its name (edited in place), its role word.
  private var face: some View {
    let p = card.proposal
    let box = RoundedRectangle(cornerRadius: 11, style: .continuous)
    return HStack(spacing: 12) {
      Button { model.openProposalAvatarBuilder(card) } label: {
        BotAvatar(avatar: model.proposalAvatar(card), size: .full, cell: 34.0 / 32.0).frame(width: 34, height: 34)
          .frame(width: 48, height: 48).background(box.fill(Theme.Desk.Team.surface))
          .overlay(box.strokeBorder(Theme.Desk.Team.botRing, lineWidth: 0.5)).contentShape(box)
      }
      .buttonStyle(PressableStyle()).disabled(card.busy)
      .help("Customize avatar").accessibilityLabel("Customize avatar")
      .accessibilityIdentifier("proposal-customize-avatar")
      TextField("", text: $name)
        .textFieldStyle(.plain).font(.system(size: 17, weight: .medium)).foregroundStyle(Theme.AskCard.t1)
        .fixedSize().frame(minWidth: 60, alignment: .leading)
        .focused($nameFocused).disabled(card.busy)
        .onSubmit(commitName)
        .onChange(of: nameFocused) { _, on in if !on { commitName() } }
        .accessibilityLabel("Name")
      Text(verbatim: p.role.rawValue).font(.system(size: 13)).foregroundStyle(Theme.AskCard.t3)
      Spacer(minLength: 0)
    }
  }

  private func commitName() {
    let v = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if v.isEmpty { name = card.draft.name; return }
    if v != card.draft.name { model.store.setProposalDraft(card.approvalId) { $0.name = v } }
  }

  /// SOUL.md (two lines that fade, expanded to edit) above the settings row (opens the rows in place).
  private var attachment: some View {
    let t = Theme.Desk.Team.self
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    return VStack(alignment: .leading, spacing: 0) {
      if card.draft.persona != nil || card.proposal.persona != nil { soulBlock }
      settingsRow
      if settingsOpen, let d = model.proposalSlice(card.approvalId).detail {
        TeamFieldRows(slice: model.proposalSlice(card.approvalId), detail: d)
          .padding(.top, t.rowsTop).padding(.bottom, t.rowsBottom)
          .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: -4)))
      }
    }
    .padding(.horizontal, 14).padding(.top, 4)
    .background(shape.fill(t.sheetFill))
    .overlay(shape.strokeBorder(Color.white.opacity(0.08), lineWidth: 0.5))
  }

  private var soulBlock: some View {
    let t = Theme.Desk.Team.self
    return VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 0) {
        Text(verbatim: "SOUL.md").font(t.soulFont).foregroundStyle(Theme.AskCard.t3)
        Spacer(minLength: 0)
        Button {
          if soulOpen, soul != (card.draft.persona ?? "") { model.store.setProposalDraft(card.approvalId) { $0.persona = soul } }
          withAnimation(reduceMotion ? Theme.Motion.reduced : t.open) { soulOpen.toggle() }
        } label: {
          Image(systemName: soulOpen ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
            .font(t.smallIcon).foregroundStyle(Theme.AskCard.t3).frame(width: t.smallButton, height: t.smallButton).contentShape(Rectangle())
        }
        .buttonStyle(SideButtonStyle(radius: t.smallButtonRadius))
        .help(soulOpen ? "Close SOUL.md" : "Expand SOUL.md to edit")
        .accessibilityLabel(soulOpen ? "Close SOUL.md" : "Expand SOUL.md to edit")
      }
      .frame(height: 24)
      if soulOpen {
        TextEditor(text: $soul)
          .font(t.soulText).foregroundStyle(Theme.AskCard.t1).lineSpacing(t.soulSpacing).scrollContentBackground(.hidden)
          .frame(minHeight: 120, maxHeight: 320)
          .disabled(card.busy)
          .padding(.bottom, 10)
          .task(id: soul) {
            try? await Task.sleep(for: .milliseconds(600))
            if !Task.isCancelled, soul != (card.draft.persona ?? "") { model.store.setProposalDraft(card.approvalId) { $0.persona = soul } }
          }
          .accessibilityLabel("SOUL.md")
      } else {
        Text(verbatim: UntrustedText(card.draft.persona ?? "").plain).font(t.soulText).foregroundStyle(Theme.AskCard.t2).lineSpacing(t.soulSpacing)
          .frame(maxWidth: .infinity, maxHeight: t.soulLines, alignment: .topLeading).clipped()
          .mask(LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.5), .init(color: .clear, location: 1)],
                               startPoint: .top, endPoint: .bottom))
          .padding(.bottom, 8)
      }
    }
  }

  /// The thread's call group for its settings: tiles, "Sonnet 5.5 · medium · Cloud · read-only · alone · 20 turns ·
  /// allows Bash(k6 run:*)", the chevron.
  private var settingsRow: some View {
    let t = Theme.Desk.Team.self
    let slice = model.proposalSlice(card.approvalId)
    let row = slice.row ?? card.proposal.profile
    let tiles = TeamSettingsRow.tiles(row, detail: slice.detail)
    let names = Dictionary(model.store.runOptions.drivers.flatMap { $0.models ?? [] }.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
    let summary = TeamSummary.line(row, detail: slice.detail, models: names, places: model.store.runOptions.sandboxes)
    let allows = (slice.detail?.field("tools.allowed")?.listValues ?? card.proposal.allows)
    return Button {
      withAnimation(reduceMotion ? Theme.Motion.reduced : t.open) { settingsOpen.toggle() }
    } label: {
      HStack(spacing: 10) {
        if !tiles.isEmpty {
          GroupTileStack(count: tiles.count) { i in
            GroupTile(ground: t.sheetFill) {
              switch tiles[i] {
              case .provider(let p): ProviderMark(provider: p, size: t.tileMark).foregroundStyle(ProviderMarks.badgeTint(p))
              case .symbol(let name): Image(systemName: name).font(t.tileIcon).foregroundStyle(Theme.Rows.tileText)
              }
            }
          }
        }
        (Text(verbatim: summary)
         + Text(verbatim: allows.isEmpty ? "" : " · allows ")
         + Text(verbatim: allows.joined(separator: ", ")).font(.system(size: 12, design: .monospaced)))
          .font(t.summaryFont).foregroundStyle(Theme.AskCard.t2).lineLimit(1).truncationMode(.tail)
          .frame(maxWidth: .infinity, alignment: .leading)
        Image(systemName: "chevron.right").font(t.chevron).foregroundStyle(Theme.Affect.t4).rotationEffect(.degrees(settingsOpen ? 90 : 0))
      }
      .frame(height: 40)
      .overlay(alignment: .top) { if card.draft.persona != nil || card.proposal.persona != nil { t.line.frame(height: 0.5) } }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Settings: \(summary)\(allows.isEmpty ? "" : ", allows \(allows.joined(separator: ", "))")")
    .accessibilityValue(settingsOpen ? "open" : "closed")
  }

  /// "For [capcomd | All projects]" and, on the right, what waits on it.
  private var meta: some View {
    let p = card.proposal
    return HStack(spacing: 10) {
      Text("For").foregroundStyle(Theme.AskCard.t3)
      ProposalPlaces(places: p.places, current: card.draft.place, label: p.placeLabel) { place in
        model.store.setProposalDraft(card.approvalId) { $0.place = place }
      }
      .disabled(card.busy)
      Spacer(minLength: 0)
    }
    .font(.system(size: 12))
  }

  /// "More than rate limit api has: network to any host · the DEPLOY_TOKEN secret": only those words in amber.
  private var beyond: some View {
    let parts = card.proposal.powers.map(\.text)
    var t = Text(verbatim: "More than ").foregroundColor(Theme.AskCard.t3)
      + Text(verbatim: card.askerName).foregroundColor(Theme.AskCard.t2)
      + Text(verbatim: " has: ").foregroundColor(Theme.AskCard.t3)
    for (i, s) in parts.enumerated() {
      if i > 0 { t = t + Text(verbatim: " · ").foregroundColor(Theme.AskCard.t3) }
      t = t + Text(verbatim: s).foregroundColor(Theme.amber)
    }
    return t.font(.system(size: 12)).fixedSize(horizontal: false, vertical: true)
      .accessibilityLabel("More than \(card.askerName) has: \(parts.joined(separator: ", "))")
  }

  /// Decline (ghost) · Edit in Team · Create ↵ — Create is the default only when it asks for nothing beyond its proposer.
  private var foot: some View {
    let keys = focused && !card.busy && card.createIsDefault && (placement.isPopover || model.returnApproves)
    return HStack(spacing: 8) {
      Button("Decline") { declining = true; noteFocused = true }
        .buttonStyle(ProposalGhostButton()).disabled(card.busy)
      Spacer(minLength: 0)
      Button("Edit in Team") { model.editProposalInTeam(card.approvalId); if case .popover(let done) = placement { done() } }
        .buttonStyle(DeskButton(kind: .outline)).disabled(card.busy)
      Button(action: create) {
        HStack(spacing: 6) {
          Text(card.send == .creating ? "Creating…" : "Create")
          if card.createIsDefault {
            Text("↵").font(.system(size: 10.5, weight: .semibold)).padding(.horizontal, 4).background(RoundedRectangle(cornerRadius: 4).fill(Color.black.opacity(0.12)))
          }
        }
      }
      .buttonStyle(DeskButton(kind: card.createIsDefault ? .primary : .outline))
      .keyboardShortcut(keys ? .defaultAction : nil)
      .disabled(card.busy).opacity(card.busy ? 0.5 : 1)
    }
    .padding(.top, 2)
  }

  /// The note that goes back to the agent, then Decline (Return) or Cancel (Esc).
  private var declineFoot: some View {
    HStack(spacing: 8) {
      TextField("", text: $note, prompt: Text(verbatim: "A note for \(card.askerName)").foregroundStyle(Theme.AskCard.t3))
        .textFieldStyle(.plain).font(.system(size: 13)).foregroundStyle(Theme.AskCard.t1)
        .padding(.horizontal, 10).frame(height: 28)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(Theme.AskCard.strong, lineWidth: 0.5))
        .focused($noteFocused)
        .onSubmit(decline)
        .onExitCommand { declining = false; note = "" }
        .accessibilityLabel("Note for \(card.askerName)")
      Button("Cancel") { declining = false; note = "" }.buttonStyle(ProposalGhostButton())
      Button(card.send == .declining ? "Declining…" : "Decline", action: decline)
        .buttonStyle(DeskButton(kind: .outline)).disabled(card.busy)
    }
    .padding(.top, 2)
  }

  private func create() {
    commitName()
    if soulOpen, soul != (card.draft.persona ?? "") { model.store.setProposalDraft(card.approvalId) { $0.persona = soul } }
    model.createProposal(card.approvalId)
  }
  private func decline() {
    model.declineProposal(card.approvalId, note: note)
    if case .popover(let done) = placement { done() }
  }
}

/// The For choice (`.pp-segs`): the project with its folder, All projects with the layers; only All projects when the
/// run has no project.
struct ProposalPlaces: View {
  let places: [String]
  let current: String
  let label: (String) -> String
  let pick: (String) -> Void
  var body: some View {
    HStack(spacing: 2) {
      ForEach(places, id: \.self) { p in
        let on = p == current
        Button { pick(p) } label: {
          HStack(spacing: 5) {
            Image(systemName: p == "project" ? Theme.Desk.Team.projectGlyph : Theme.Desk.Team.allProjects).font(.system(size: 10))
            Text(verbatim: label(p))
          }
          .font(.system(size: 12)).foregroundStyle(on ? Theme.AskCard.t1 : Theme.AskCard.t3)
          .padding(.horizontal, 9).frame(height: 22)
          .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(on ? Theme.Desk.Team.seg : .clear))
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label(p)).accessibilityAddTraits(on ? .isSelected : [])
      }
    }
    .padding(2)
    .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(Color.white.opacity(0.04)))
    .fixedSize()
  }
}

/// `.btn.sm.ghost`: no fill until hovered.
struct ProposalGhostButton: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    SideButtonStyle.Hovering(radius: 6, label: configuration.label.font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.AskCard.t2)
      .padding(.horizontal, 10).frame(height: 26).contentShape(Rectangle()), pressed: configuration.isPressed)
  }
}

// MARK: - the one line, and what became of it

/// A proposal in a thread: in the run's root thread while it is open, the card itself; elsewhere its line, whose Review
/// opens the card in a popover; decided, the created or declined line.
struct ProposalLineRow: View {
  @Environment(DeskModel.self) private var model
  @Environment(\.needsReel) private var inNeeds
  let runId: String
  let agentId: String
  let line: ProposalLine
  let proseWidth: CGFloat?
  var body: some View {
    return Group {
      if line.forYou, !inNeeds, let card = line.card {
        ProposalCard(card: card, focused: model.agent(agentId)?.focused ?? false).padding(.bottom, Theme.Content.proseBottom)
      } else {
        ProposalLineView(runId: runId, line: line)
      }
    }
    .modifier(ProseColumn(proseWidth))
  }
}

/// The one line (`.pp-ql`): "<bot> rate limit api  proposed a profile: load-checker · needs you  [Review]"; decided,
/// "<its bot> load-checker  created · capcomd · 11:42  ✓ Open", or the muted "– Declined · load-checker · “note” · 11:42".
struct ProposalLineView: View {
  @Environment(DeskModel.self) private var model
  @Environment(\.threadHost) private var host
  let runId: String
  let line: ProposalLine
  @State private var open = false
  var body: some View {
    Group {
      switch line.state {
      case .open: openLine
      case .decided(.created(let name, _, let edited, let at)): createdLine(name: name, edited: edited, at: at)
      case .decided(.declined(_, let at)): quiet(line.declinedWords ?? "Declined", at: at)
      case .decided(.withdrawn(let at)): quiet("Withdrawn · \(line.name)", at: at).help(WithdrawnQuestion.why)
      }
    }
    .padding(.bottom, Theme.Rows.bottom)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var openLine: some View {
    HStack(spacing: 8) {
      ProvidedBot(avatar: host?.host.avatar(runId: runId, agentId: line.askerId),
                  traits: host?.host.bot(runId: runId, agentId: line.askerId),
                  size: .xs, provider: host?.host.agentProvider(runId: runId, agentId: line.askerId))
        .frame(width: 16, height: 16)
      Text(verbatim: line.askerName).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.AskCard.t1).lineLimit(1).fixedSize()
      Text(verbatim: line.asked).font(.system(size: 13)).foregroundStyle(Theme.AskCard.t2).lineLimit(1).truncationMode(.tail)
      (Text(verbatim: "· ").foregroundColor(Theme.AskCard.t3) + Text(verbatim: "needs you").foregroundColor(Theme.amber))
        .font(.system(size: 13)).fixedSize()
      Spacer(minLength: 8)
      if let card = line.card {
        Button("Review") { open = true }
          .buttonStyle(DeskButton(kind: .outline)).disabled(card.busy)
          .popover(isPresented: $open, arrowEdge: .bottom) {
            ProposalCard(card: model.store.proposalCard(approvalId: card.approvalId) ?? card, focused: true, placement: .popover(done: { open = false }))
              .environment(model).environment(\.deskPane, false).environment(\.needsReel, false)
              .frame(width: 520)
          }
          .onChange(of: line.isOpen) { _, o in if !o { open = false } }
      }
    }
    .frame(minHeight: 28)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(line.summary)
  }

  private func createdLine(name: String, edited: Bool, at: Int) -> some View {
    HStack(spacing: 8) {
      BotAvatar(avatar: model.profileAvatar(name: name, role: line.card?.proposal.role ?? .builds, seed: nil, avatar: nil), size: .xs).frame(width: 16, height: 16)
      Text(verbatim: name).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.AskCard.t1).lineLimit(1).fixedSize()
      Text(verbatim: line.createdWords ?? "created").font(.system(size: 13)).foregroundStyle(Theme.AskCard.t2).lineLimit(1).truncationMode(.tail)
      Text(verbatim: "· \(AnsweredLine.clock(at))").font(.system(size: 13)).monospacedDigit().foregroundStyle(Theme.AskCard.t3).fixedSize()
      Spacer(minLength: 8)
      if !edited { ToolStatusView(status: .done, duration: nil) }
      Button("Open") { model.openCreatedProfile(name: name, project: line.project, place: placeOf()) }
        .buttonStyle(ProposalGhostButton())
    }
    .frame(minHeight: 28)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(line.summary)
  }

  private func placeOf() -> String? { if case .decided(.created(_, let p, _, _)) = line.state { return p }; return nil }

  private func quiet(_ words: String, at: Int) -> some View {
    HStack(spacing: 8) {
      Text(verbatim: "–").font(.system(size: 12)).foregroundStyle(Theme.AskCard.t3).frame(width: 16, height: 16).accessibilityHidden(true)
      Text(verbatim: words).lineLimit(1).truncationMode(.tail)
      Text(verbatim: "· \(AnsweredLine.clock(at))").monospacedDigit().fixedSize()
    }
    .font(.system(size: 12)).foregroundStyle(Theme.AskCard.t2)
    .frame(minHeight: 28)
    .opacity(0.55)
    .accessibilityElement(children: .combine)
  }
}

/// The draft page's bar (board 4): "<bot> Proposed by rate limit api · Decline · Create ↵".
struct ProposedByBar: View {
  @Environment(DeskModel.self) private var model
  let approvalId: String
  @State private var declining = false
  @State private var note = ""
  @FocusState private var noteFocused: Bool
  var body: some View {
    let card = model.store.proposalCard(approvalId: approvalId)
    return Group {
      if let card {
        HStack(spacing: 8) {
          if let s = model.agent(card.askerId), s.avatar != nil || s.bot != nil {
            BotAvatar(avatar: s.avatar, traits: s.bot, size: .xs).frame(width: 16, height: 16)
          }
          if declining {
            TextField("", text: $note, prompt: Text(verbatim: "A note for \(card.askerName)").foregroundStyle(Theme.AskCard.t3))
              .textFieldStyle(.plain).font(.system(size: 13)).foregroundStyle(Theme.AskCard.t1)
              .focused($noteFocused).onSubmit { model.declineProposal(approvalId, note: note) }
              .onExitCommand { declining = false; note = "" }
            Button("Cancel") { declining = false; note = "" }.buttonStyle(ProposalGhostButton())
            Button("Decline") { model.declineProposal(approvalId, note: note) }.buttonStyle(DeskButton(kind: .outline)).disabled(card.busy)
          } else {
            (Text(verbatim: "Proposed by ").foregroundColor(Theme.AskCard.t2) + Text(verbatim: card.askerName).font(.system(size: 13, weight: .medium)).foregroundColor(Theme.AskCard.t1))
              .font(.system(size: 13)).lineLimit(1)
            if !card.proposal.powers.isEmpty {
              Text(verbatim: "· " + card.proposal.powers.map(\.text).joined(separator: " · ")).font(.system(size: 12)).foregroundStyle(Theme.amber).lineLimit(1).truncationMode(.tail)
            }
            Spacer(minLength: 8)
            Button("Decline") { declining = true; noteFocused = true }.buttonStyle(ProposalGhostButton()).disabled(card.busy)
            Button { model.createProposal(approvalId) } label: {
              HStack(spacing: 6) {
                Text(card.send == .creating ? "Creating…" : "Create")
                if card.createIsDefault { Text("↵").font(.system(size: 10.5, weight: .semibold)).padding(.horizontal, 4).background(RoundedRectangle(cornerRadius: 4).fill(Color.black.opacity(0.12))) }
              }
            }
            .buttonStyle(DeskButton(kind: card.createIsDefault ? .primary : .outline))
            .keyboardShortcut(card.createIsDefault && !card.busy ? .defaultAction : nil)
            .disabled(card.busy)
          }
        }
        .padding(.leading, 12).padding(.trailing, 10).frame(height: 44)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.AskCard.card))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.16), lineWidth: 0.5))
      }
    }
  }
}

// MARK: - actions

extension DeskModel {
  /// The proposal's draft page slice (its rows and SOUL.md as the user changes them), kept in step with the store.
  package func proposalSlice(_ approvalId: String) -> TeamProfileSlice {
    let key = TeamKey.draft(approvalId)
    let s = team.slice(key)
    if s.row == nil, store.team.syncDraft(key) { s.sync(store.team) }
    return s
  }

  /// The proposed profile's bot: the face the user picked, else the proposal's seed, else one from its name and role.
  package func proposalBot(_ card: ProposalCardModel) -> BotTraits {
    var seed = card.proposal.profile.avatarSeed
    if case .some(.some(let s)) = card.draft.values["identity.avatar.seed"] { seed = s }
    return team.bot(name: card.proposal.name, role: card.proposal.role, seed: seed)
  }

  /// The proposed profile's resolved v2 avatar (checking draft overrides, then proposal profile, then global default style).
  package func proposalAvatar(_ card: ProposalCardModel) -> ResolvedAvatar {
    var seed = card.proposal.profile.avatarSeed
    if case .some(.some(let s)) = card.draft.values["identity.avatar.seed"] { seed = s }
    var av = card.proposal.profile.avatar
    if let raw = card.draft.values["identity.avatar"] {
      av = raw.flatMap { ProfileAvatar.decode(jsonString: $0) }
    }
    return profileAvatar(name: card.proposal.name, role: card.proposal.role, seed: seed, avatar: av)
  }

  /// Opens the Bot Avatar Builder studio for a profile proposal card.
  package func openProposalAvatarBuilder(_ card: ProposalCardModel) {
    let approvalId = card.approvalId
    let initial = proposalAvatar(card)
    let botRole = BotRole(rawValue: card.proposal.role.botRole) ?? .implementer
    avatarBuilder = AvatarBuilderModel(
      profileKey: TeamKey.draft(approvalId),
      profileTitle: card.draft.name,
      role: botRole,
      initial: initial,
      onSave: { [weak self] next in
        guard let self else { return }
        if self.store.team.has(Capability.profilesAvatarV2) {
          let wire = AvatarBridge.profileAvatar(from: next)
          self.store.setProposalDraft(approvalId) {
            $0.values["identity.avatar"] = wire.encodeJSON()
            $0.values["identity.avatar.seed"] = next.seed
          }
        } else {
          self.store.setProposalDraft(approvalId) { $0.values["identity.avatar.seed"] = next.seed }
        }
        self.store.team.syncDraft(TeamKey.draft(approvalId))
      },
      onApplyDefault: { [weak self] next in
        guard let self else { return }
        AvatarBridge.applyDefaultStyle(next, to: self.store.prefs)
        self.refreshAvatarDefaults()
      }
    )
  }

  /// A click on the proposed bot: a new face, kept with the draft.
  package func newProposalFace(_ approvalId: String) {
    guard let card = store.proposalCard(approvalId: approvalId) else { return }
    let seed = "\(card.draft.name)-\(String(UInt32.random(in: 0...UInt32.max), radix: 36))"
    store.setProposalDraft(approvalId) { $0.values["identity.avatar.seed"] = seed }
    store.team.syncDraft(TeamKey.draft(approvalId))
  }

  /// Create: written where the card says, trusted in the same step; a refusal stays under the card.
  package func createProposal(_ approvalId: String) {
    if team.panes.contains(where: { $0.key == TeamKey.draft(approvalId) }) { team.decidedDrafts.insert(approvalId) }
    if let a = store.approvals[approvalId], let id = store.waitingAgent(a) { needs.answered(agentId: id) }
    let p = store.approvals[approvalId]?.proposal
    Task { [weak self] in
      guard let self else { return }
      await self.store.createProposal(approvalId)
      self.proposalSettled(approvalId, p)
    }
  }

  /// Decline: the note goes back to the agent.
  package func declineProposal(_ approvalId: String, note: String) {
    if team.panes.contains(where: { $0.key == TeamKey.draft(approvalId) }) { team.decidedDrafts.insert(approvalId) }
    if let a = store.approvals[approvalId], let id = store.waitingAgent(a) { needs.answered(agentId: id) }
    let n = note.trimmingCharacters(in: .whitespacesAndNewlines)
    let p = store.approvals[approvalId]?.proposal
    Task { [weak self] in
      guard let self else { return }
      await self.store.decideProposal(approvalId, .decline(note: n.isEmpty ? nil : n))
      self.proposalSettled(approvalId, p)
    }
  }

  /// Edit in Team: the proposal as the profile's own page, unsaved (a draft), with Decline and Create on it.
  package func editProposalInTeam(_ approvalId: String) {
    let key = TeamKey.draft(approvalId)
    guard store.team.syncDraft(key) else { return }
    if !team.isOpen { openTeam() }
    let s = team.slice(key)
    s.sync(store.team)
    if !s.soulOpen { s.soulOpen = true }
    showProfile(key)
  }

  /// A decision went through (or was refused): a draft page of a decided proposal shows the created profile, or goes.
  func proposalSettled(_ approvalId: String, _ p: ProfileProposal?) {
    let key = TeamKey.draft(approvalId)
    if case .refused? = store.proposalSends[approvalId] { team.decidedDrafts.remove(approvalId); store.team.syncDraft(key); return }
    guard team.decidedDrafts.remove(approvalId) != nil, let p, team.panes.contains(where: { $0.key == key }) else { return }
    switch store.proposalOutcomes[p.questionId] {
    case .created(let name, let place, _, _)?: openCreatedProfile(name: name, project: p.project, place: place)
    case nil: return
    default:
      guard let i = team.panes.firstIndex(where: { $0.key == key }) else { return }
      if team.panes.count > 1 { closeTeamPane(team.panes[i].id) }
      else if let first = team.members.first { team.panes[i].key = first.id; loadProfile(first.id) }
      else { closeTeam() }
    }
  }

  /// Open on a created line (or after Create from the draft page): Team, at that profile, under its project (or All
  /// projects), once the roster has it.
  package func openCreatedProfile(name: String, project: String?, place: String?) {
    if !team.isOpen { openTeam() }
    Task { [weak self] in
      guard let self else { return }
      await self.store.team.refresh()
      let groups = self.team.roster
      let group = place == "user" ? groups.first { $0.everywhere } : groups.first { !$0.everywhere && $0.title == project } ?? groups.first { !$0.everywhere }
      let key = group?.members.first { $0.name == name }?.id ?? groups.flatMap(\.members).first { $0.name == name }?.id
      guard let key else { return }
      let drafts = self.team.panes.filter { TeamKey.isDraft($0.key) }
      if let d = drafts.first, let i = self.team.panes.firstIndex(of: d) { self.team.panes[i].key = key; self.loadProfile(key) } else { self.showProfile(key) }
    }
  }
}
#endif
