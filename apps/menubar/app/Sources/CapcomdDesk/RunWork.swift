#if canImport(SwiftUI) && os(macOS)
import SwiftUI
import CapcomdStore

/// A direct path to the run shown on a Home card or in either window layout.
struct RunWorkButton: View {
  @Environment(DeskModel.self) private var model
  var cardRun: String? = nil
  @State private var showing = false

  var body: some View {
    if let run = cardRun ?? model.openRunId, cardRun != nil || (!model.homeShown && !model.needs.isOpen && !model.team.isOpen),
       let source = model.store.workSource, let first = model.workSections.first {
      SideButton(symbol: "checklist", on: showing, help: "Run board", label: "Run board") {
        showing = true
      }
      .sheet(isPresented: $showing) {
        RunWorkSheet(run: run, source: source, store: model.store, sections: model.workSections, selection: first)
          .id(run)
      }
    }
  }
}

/// A CLI-created run can have work on the board without a goal or agents to
/// show as columns. Keep every known run reachable, including finished runs.
struct BoardHistoryButton: View {
  @Environment(DeskModel.self) private var model
  @State private var showing = false
  let size: CGFloat

  var body: some View {
    SideButton(symbol: "clock.arrow.circlepath", on: showing, help: "Browse run boards", label: "Run history", size: size) {
      showing = true
    }
    .sheet(isPresented: $showing) {
      if let source = model.store.workSource, let first = model.workSections.first {
        BoardHistory(store: model.store, source: source, sections: model.workSections, first: first)
      }
    }
  }
}

private struct BoardHistory: View {
  @Environment(\.dismiss) private var dismiss
  let store: CapcomdStore
  let source: any WorkFetching
  let sections: [WorkSection]
  let first: WorkSection
  @State private var query = ""
  @State private var selected: String?
  @State private var rows: [Run] = []

  var body: some View {
    Group {
      if let selected {
        RunWorkSheet(run: selected, source: source, store: store, sections: sections, selection: first,
                     back: { self.selected = nil })
      } else {
        VStack(spacing: 0) {
          HStack {
            Text("Run history").font(.title2.bold())
            Spacer()
            Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
          }.padding()
          TextField("Find a run by title or ID", text: $query).padding([.horizontal, .bottom])
          Divider()
          let matches = rows.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query) }
          if matches.isEmpty {
            ContentUnavailableView("No runs found", systemImage: "clock")
          } else {
            List(matches) { run in
              Button { selected = run.id } label: {
                HStack {
                  VStack(alignment: .leading) {
                    Text(verbatim: run.title).lineLimit(1)
                    Text(verbatim: run.id).font(.caption.monospaced()).foregroundStyle(.secondary)
                  }
                  Spacer()
                  Text(verbatim: run.state.capitalized).foregroundStyle(.secondary)
                  Image(systemName: "chevron.right").foregroundStyle(.tertiary)
                }.contentShape(Rectangle())
              }.buttonStyle(.plain).help("Open run board")
            }
          }
        }
      }
    }
    .frame(width: 560, height: 440)
    .onAppear {
      rows = store.runs.values.sorted { ($0.startedAtMs ?? 0, $0.id) > ($1.startedAtMs ?? 0, $1.id) }
    }
  }
}

private struct RunWorkSheet: View {
  @Environment(\.dismiss) private var dismiss
  let run: String
  let source: any WorkFetching
  let store: CapcomdStore
  let sections: [WorkSection]
  @State var selection: WorkSection
  var back: (() -> Void)? = nil
  @State private var refresh = 0

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        if let back {
          Button("Back", systemImage: "chevron.left", action: back).labelStyle(.iconOnly)
        }
        VStack(alignment: .leading, spacing: 3) {
          Text("Run board").font(.title2.bold())
          Text(verbatim: run).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
        }
        Spacer()
        Button("Refresh", systemImage: "arrow.clockwise") { refresh &+= 1 }
          .labelStyle(.iconOnly).help("Refresh from the first page").keyboardShortcut("r")
        Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
      }.padding()
      if sections.count > 1 {
        Picker("Show", selection: $selection) {
          ForEach(sections, id: \.self) { Text($0.rawValue).tag($0) }
        }.pickerStyle(.segmented).labelsHidden().padding([.horizontal, .bottom])
      } else {
        Text(selection.rawValue).font(.headline).padding(.bottom)
      }
      Divider()
      WorkList(run: run, source: source, store: store, section: selection)
        .id(selection).id(refresh)
    }
    .frame(width: 560, height: 440)
  }
}

private struct WorkList: View {
  let run: String
  let source: any WorkFetching
  let store: CapcomdStore
  let section: WorkSection
  @State private var tasks: [WorkPage.Item] = []
  @State private var records: [EvidencePage.Record] = []
  @State private var since = 0
  @State private var cursor: String?
  @State private var more = true
  @State private var failed = false
  @State private var loading = true
  @State private var request = 0

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 12) {
        ForEach(tasks) { task in
          TaskRow(item: task)
          Divider()
        }
        ForEach(records) { record in
          EvidenceRow(record: record)
          Divider()
        }
        Group {
          if loading {
            ProgressView("Loading…").controlSize(.small)
          } else if failed {
            VStack {
              Text("Couldn’t load \(section.rawValue.lowercased()) for this run.")
              Button("Try Again") { request += 1 }
            }
          } else if more {
            Button("Load More") { request += 1 }
          } else if tasks.isEmpty && records.isEmpty {
            switch section {
            case .tasks: ContentUnavailableView("No tasks on this board", systemImage: "checklist")
            case .decisions: ContentUnavailableView("No pending decisions", systemImage: "checkmark.circle")
            case .evidence: ContentUnavailableView("No evidence recorded", systemImage: "doc.text.magnifyingglass")
            }
          }
        }.frame(maxWidth: .infinity)
      }.padding()
    }
    .task(id: request) { await load() }
  }

  // Keep the last good page available during retries. A task can move to a later
  // cursor between pages, so replace its previous revision before drawing.
  private func load() async {
    loading = true
    defer { loading = false }
    do {
      if section == .evidence {
        let page = try await source.evidence(runId: run, cursor: cursor)
        try Task.checkCancellation()
        records.append(contentsOf: page.records)
        cursor = page.next
        more = cursor != nil
      } else {
        repeat {
          let page = try await source.work(runId: run, since: since, decisions: section == .decisions)
          try Task.checkCancellation()
          guard !page.more || page.cursor > since else { throw DetailUnavailable.failed("Invalid board cursor") }
          let ids = Set(page.tasks.map(\.id))
          tasks.removeAll { ids.contains($0.id) }
          tasks.append(contentsOf: page.tasks)
          since = page.cursor
          more = page.more
          if !page.tasks.isEmpty { break }
        } while more
      }
      failed = false
    } catch is CancellationError { return }
    catch is Unauthorized { if !Task.isCancelled { store.receive(.unauthorized, scope: "daemon") } }
    catch { failed = true }
  }
}

private struct TaskRow: View {
  let item: WorkPage.Item
  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline) {
        Text(verbatim: UntrustedText(item.title).plain).font(.headline)
        Spacer()
        Text(verbatim: item.status.capitalized).foregroundStyle(.secondary).fixedSize()
      }
      Text(verbatim: [item.id, "Owner " + item.owner, item.holder.map { "Held by " + $0 }].compactMap { $0 }.joined(separator: "  ·  "))
        .font(.caption.monospaced()).foregroundStyle(.secondary)
      if let d = item.decisions {
        HStack {
          Text(d.count == 1 ? "1 pending decision" : "\(d.count) pending decisions").bold()
          if let ms = d.oldestAt {
            Text("Oldest \(Date(timeIntervalSince1970: ms / 1000), style: .relative) ago").foregroundStyle(.secondary)
          }
        }
      }
      if !item.blockedBy.isEmpty { Text(verbatim: "Waiting for " + item.blockedBy.joined(separator: ", ")) }
      ForEach(item.outcomes) { outcome in
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Image(systemName: symbol(outcome.state)).foregroundStyle(.secondary).accessibilityHidden(true)
          Text(verbatim: outcome.id).fontWeight(.medium)
          Text(verbatim: "r\(outcome.revision)").foregroundStyle(.secondary)
          Text(verbatim: outcome.state.capitalized)
          if !outcome.blockers.isEmpty {
            Text(verbatim: "Needs " + outcome.blockers.joined(separator: ", ")).foregroundStyle(.secondary)
          }
        }
        if let submission = outcome.submission {
          Text(verbatim: "Submission " + submission).font(.caption.monospaced()).foregroundStyle(.secondary)
        }
      }
      if !item.next.isEmpty {
        Text(verbatim: "Next steps  ·  " + item.next.joined(separator: ", ")).foregroundStyle(.secondary)
      }
    }.textSelection(.enabled)
  }

  private func symbol(_ state: String) -> String {
    switch state {
    case "accepted": "checkmark.circle.fill"
    case "submitted": "tray.full"
    case "repair": "wrench"
    case "waiting": "clock"
    default: "circle"
    }
  }
}

private struct EvidenceRow: View {
  let record: EvidencePage.Record
  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(record.result).bold()
        Text(verbatim: record.origin.capitalized).foregroundStyle(.secondary)
        if let cause = record.cause, record.origin != "agent" {
          Text(verbatim: cause.replacingOccurrences(of: "_", with: " "))
        }
      }
      Text(verbatim: UntrustedText(record.summary).plain)
      Text(verbatim: [record.id, record.vfyId].compactMap { $0 }.joined(separator: "  ·  "))
        .font(.caption.monospaced()).foregroundStyle(.secondary)
      if let excerpt = record.excerpt, !excerpt.isEmpty {
        DisclosureGroup("Excerpt") {
          Text(verbatim: UntrustedText(excerpt).plain).font(.callout.monospaced()).frame(maxWidth: .infinity, alignment: .leading)
        }
      }
    }.textSelection(.enabled)
  }
}
#endif
