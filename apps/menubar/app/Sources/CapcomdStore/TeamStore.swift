import Foundation

/// The Team screen's data (Team.swift): the roster by project and, per profile the screen shows, its rows, recent work
/// and persona; the changes it sends. Kept apart from the store's run state: nothing here is read by a column, the
/// sidebar's agent list or the menu bar, so a profile loading or changing reports to `onChange` alone and never wakes
/// them. Each route is asked only when the daemon has its capability; a part it lacks is simply absent.
@MainActor
public final class TeamStore {
  /// What a change touched: the roster, or one profile (by its `TeamKey`).
  public enum Change: Hashable, Sendable { case roster, profile(String) }

  unowned let store: CapcomdStore
  let port: ProfilesPort?
  public var onChange: (@MainActor (Change) -> Void)?

  public private(set) var roster: [TeamGroup] = []
  /// The roster was read at least once (an empty one then means none, not "not yet").
  public private(set) var rosterLoaded = false
  public private(set) var rows: [String: ProfileRow] = [:]
  public private(set) var details: [String: ProfileDetail] = [:]
  public private(set) var work: [String: [ProfileWorkItem]] = [:]
  public private(set) var personas: [String: ProfilePersona] = [:]
  /// Values being written, by profile then field id (nil: being removed): the rows show them until the answer.
  public private(set) var pending: [String: [String: String?]] = [:]
  /// The daemon's sentence for the last change it refused, by profile; nil once a later one goes through.
  public private(set) var refusals: [String: String] = [:]
  /// A change answered 403: this app's token can't change profiles, so the rows stay read-only for this store.
  public private(set) var readOnly = false
  /// A run started from a profile's launcher: on its way, started, or refused.
  public private(set) var starts: [String: StartState] = [:]
  var queued: [String: [String: String?]] = [:]
  var writing: Set<String> = []
  var personaWrites: [String: String] = [:]
  var personaWriting: Set<String> = []

  init(store: CapcomdStore, port: ProfilesPort?) { self.store = store; self.port = port }

  public func has(_ capability: String) -> Bool { port != nil && store.capabilities.contains(capability) }
  /// The daemon lists profiles: the Team screen can show.
  public var available: Bool { has(Capability.profiles) }
  /// Its rows can be changed here.
  public var editable: Bool { has(Capability.profilesEdit) && !readOnly }

  private func changed(_ c: Change) { onChange?(c) }

  // MARK: reading

  /// The roster: each of capcomd's projects' own profiles (`projects.known`), then the user's own. Reads the daemon's
  /// capabilities first when it hasn't yet.
  public func refresh() async {
    if store.capabilities.isEmpty { await store.refreshDaemonInfo() }
    guard available, let port else { rosterLoaded = true; changed(.roster); return }
    let known = await store.knownProjects()
    // Every list at once, in one group (the daemon's own as -1): an `async let` beside a task group is freed out of
    // order by some Swift runtimes ("freed pointer was not the last allocation").
    var got: [Int: ProfileList] = [:]
    await withTaskGroup(of: (Int, ProfileList?).self) { g in
      g.addTask { (-1, try? await port.profiles(repo: nil)) }
      for (i, p) in known.enumerated() { g.addTask { (i, try? await port.profiles(repo: p.path)) } }
      for await (i, l) in g { if let l { got[i] = l } }
    }
    let lists: [(name: String, path: String, list: ProfileList?)] = known.enumerated().map { i, p in (p.name, p.path, got[i]) }
    let mine = got[-1]
    var rows: [String: ProfileRow] = [:]
    for (_, path, l) in lists { for r in l?.profiles ?? [] where r.layer == "project" { rows[TeamKey.make(repo: path, name: r.name)] = r } }
    for r in mine?.profiles ?? [] where r.layer != "bundled" { rows[TeamKey.make(repo: nil, name: r.name)] = r }
    let roster = TeamRoster.make(projects: lists, own: mine)
    // Proposal drafts (profiles.propose) aren't in any list: they stay.
    for (k, r) in self.rows where TeamKey.isDraft(k) { rows[k] = r }
    self.rows = rows
    let first = !rosterLoaded
    rosterLoaded = true
    if first || roster != self.roster { self.roster = roster; changed(.roster) }
    for k in details.keys where rows[k] != nil { changed(.profile(k)) }
  }

  /// Everything a profile's pane shows: its rows, its recent work, its persona, each when the daemon has the route.
  public func load(_ key: String) async {
    if TeamKey.isDraft(key) { syncDraft(key); return }
    guard let port else { return }
    let (repo, name) = TeamKey.split(key)
    enum Part: Sendable { case detail(ProfileDetail?), work([ProfileWorkItem]?), persona(ProfilePersona?) }
    let (edit, works, souls) = (has(Capability.profilesEdit), has(Capability.profilesWork), has(Capability.profilesPersona))
    var d: ProfileDetail?, w: [ProfileWorkItem]?, p: ProfilePersona?
    await withTaskGroup(of: Part.self) { g in
      if edit { g.addTask { .detail(try? await port.profile(name, repo: repo)) } }
      if works { g.addTask { .work(try? await port.profileWork(name, repo: repo, limit: 5)) } }
      if souls { g.addTask { .persona(try? await port.persona(name, repo: repo)) } }
      for await part in g {
        switch part { case .detail(let x): d = x; case .work(let x): w = x; case .persona(let x): p = x }
      }
    }
    if let d { details[key] = d; rows[key] = merged(rows[key], d.profile) }
    if let w { work[key] = w }
    if let p { personas[key] = p }
    changed(.profile(key))
  }

  /// The row the roster has, with what the detail says newer (its title and bot after a change).
  private func merged(_ old: ProfileRow?, _ new: ProfileRow) -> ProfileRow {
    var r = new
    if r.avatar == nil && r.avatarSeed == nil { r.avatarSeed = old?.avatarSeed; r.avatar = old?.avatar }
    else if r.avatar == nil, let seed = r.avatarSeed, seed == old?.avatarSeed { r.avatar = old?.avatar }
    return r
  }

  // MARK: changing

  /// Writes `values` (field id → value; nil removes it) to the profile's own file. Changes made while one is on its way go
  /// together after it. A 409 (its files changed underneath) reads it again and sends the change once more on the new rev.
  public func set(_ key: String, _ values: [String: String?]) async {
    if let a = TeamKey.draftApproval(key) { store.setProposalDraft(a) { $0.values.merge(values) { _, b in b } }; syncDraft(key); return }
    guard editable, port != nil else { return }
    queued[key, default: [:]].merge(values) { _, b in b }
    pending[key, default: [:]].merge(values) { _, b in b }
    changed(.profile(key))
    guard !writing.contains(key) else { return }
    writing.insert(key)
    defer { writing.remove(key) }
    while let next = queued.removeValue(forKey: key), !next.isEmpty {
      await write(key, next, retry: true)
    }
  }

  private func write(_ key: String, _ values: [String: String?], retry: Bool) async {
    guard let port else { return }
    let (repo, name) = TeamKey.split(key)
    if details[key] == nil, let d = try? await port.profile(name, repo: repo) { details[key] = d }
    guard let rev = details[key]?.rev else { settle(key, values); return }
    do {
      let d = try await port.updateProfile(name, repo: repo, values: values, rev: rev, idempotencyKey: store.makeKey())
      details[key] = d; rows[key] = d.profile
      refusals[key] = nil
      settle(key, values)
      updateRoster(key, d.profile)
    } catch ProfileRefused.conflict {
      if let d = try? await port.profile(name, repo: repo) { details[key] = d; rows[key] = merged(rows[key], d.profile) }
      if retry { await write(key, values, retry: false) } else { settle(key, values) }
    } catch ProfileRefused.forbidden {
      readOnly = true; settle(key, values)
    } catch ProfileRefused.invalid(let why) {
      refusals[key] = why; settle(key, values)
    } catch is Unauthorized {
      store.unauthorized = true; settle(key, values)
    } catch {
      refusals[key] = "Couldn't reach capcomd"; settle(key, values)
    }
  }

  /// The written values are no longer pending (unless a later change to the same field is queued).
  private func settle(_ key: String, _ values: [String: String?]) {
    for id in values.keys where queued[key]?[id] == nil { pending[key]?[id] = nil }
    if pending[key]?.isEmpty == true { pending[key] = nil }
    changed(.profile(key))
  }

  /// A title or a bot changed: the roster's row follows.
  private func updateRoster(_ key: String, _ row: ProfileRow) {
    var changedAny = false
    for (gi, g) in roster.enumerated() {
      for (mi, m) in g.members.enumerated() where m.id == key {
        let next = TeamMember(row: row, repo: m.repo)
        if next != m { roster[gi].members[mi] = next; changedAny = true }
      }
    }
    if changedAny { changed(.roster) }
  }

  /// The persona's new text, written over the one last read (its hash). Edits made while one is on its way go after it.
  public func savePersona(_ key: String, text: String) async {
    if let a = TeamKey.draftApproval(key) { store.setProposalDraft(a) { $0.persona = text }; syncDraft(key); return }
    guard has(Capability.profilesPersona), let port else { return }
    personaWrites[key] = text
    guard !personaWriting.contains(key) else { return }
    personaWriting.insert(key)
    defer { personaWriting.remove(key) }
    let (repo, name) = TeamKey.split(key)
    while let t = personaWrites.removeValue(forKey: key) {
      guard t != personas[key]?.text else { continue }
      do {
        personas[key] = try await port.updatePersona(name, repo: repo, text: t, rev: personas[key]?.hash ?? "")
        refusals[key] = nil
      } catch ProfileRefused.conflict {
        if let p = try? await port.persona(name, repo: repo) {
          personas[key] = p
          if let again = try? await port.updatePersona(name, repo: repo, text: t, rev: p.hash ?? "") { personas[key] = again }
        }
      } catch ProfileRefused.invalid(let why) { refusals[key] = why }
      catch ProfileRefused.forbidden { readOnly = true }
      catch is Unauthorized { store.unauthorized = true }
      catch { refusals[key] = "Couldn't reach capcomd" }
      changed(.profile(key))
    }
  }

  // MARK: starting a run

  /// Whether the launcher can start a run of this profile: a worker always; a planner only where `POST /v1/runs` takes
  /// `planner`.
  public func canStart(_ key: String) -> Bool {
    guard !TeamKey.isDraft(key), let r = rows[key] else { return false }
    return TeamRole.of(r) == .plans ? has(Capability.runsPlanner) : true
  }

  /// Starts a run of the profile on `goal`: `profile` for a worker, `planner` for a planner. A project's profile runs in
  /// its project; the user's own in the project the composer has (the remembered checkout, else the daemon's own).
  @discardableResult
  public func start(_ key: String, goal: String, sandbox: String?) async -> StartState {
    guard canStart(key), let r = rows[key] else { return .idle }
    let (repo, name) = TeamKey.split(key)
    let planner = TeamRole.of(r) == .plans
    let choice = RunChoice(repo: repo ?? store.prefs.startRepo, sandbox: sandbox, profile: planner ? nil : name, planner: planner ? name : nil)
    starts[key] = .starting; changed(.profile(key))
    let state = await store.startRun(goal: goal, choice)
    store.clearStart()
    starts[key] = state; changed(.profile(key))
    return state
  }
  public func clearStart(_ key: String) { if starts[key] != nil { starts[key] = nil; changed(.profile(key)) } }
}

extension CapcomdStore {
  /// The Team screen's data, on this store's daemon (the live adapter lists profiles; tests pass a port).
  public var team: TeamStore {
    if let t = teamStore { return t }
    let t = TeamStore(store: self, port: profilesPort ?? (daemonInfo as? ProfilesPort))
    teamStore = t
    return t
  }
}


// MARK: - a proposal as a draft page (capability profiles.propose)

extension TeamKey {
  /// The Team page of a proposed profile not created yet: Edit in Team opens it as a draft, keyed by its approval.
  public static func draft(_ approvalId: String) -> String { "\u{1E}\(approvalId)" }
  public static func draftApproval(_ key: String) -> String? { key.hasPrefix("\u{1E}") ? String(key.dropFirst()) : nil }
  public static func isDraft(_ key: String) -> Bool { key.hasPrefix("\u{1E}") }
}

extension TeamStore {
  /// A page's rows can be changed: a draft's always (they are the user's, until Create); a profile's where PUT works.
  public func editable(for key: String) -> Bool { TeamKey.isDraft(key) ? store.proposalCard(approvalId: TeamKey.draftApproval(key)!) != nil : editable }

  /// The draft page's row, rows and SOUL.md, made from the proposal and what the user changed in it. False when the
  /// proposal is gone (decided, or withdrawn).
  @discardableResult
  public func syncDraft(_ key: String) -> Bool {
    guard let a = TeamKey.draftApproval(key), let card = store.proposalCard(approvalId: a) else { return false }
    let p = card.proposal, d = card.draft
    var row = p.profile
    row.name = d.name
    if case .some(.some(let seed)) = d.values["identity.avatar.seed"] { row.avatarSeed = seed }
    if case .some(.some(let rawAvatar)) = d.values["identity.avatar"], let av = ProfileAvatar.decode(jsonString: rawAvatar) {
      row.avatar = av
      row.avatarSeed = av.seed
    } else if case .some(.none) = d.values["identity.avatar"] {
      row.avatar = nil
      row.avatarSeed = nil
    }
    if case .some(.some(let t)) = d.values["identity.title"] { row.title = t }
    let fields = p.fields.map { f -> ProfileField in
      var g = f
      let v = d.value(f)
      if v != f.value { g.value = v; g.display = Self.draftDisplay(f, v); g.source = v == nil ? "unset" : "profile" }
      g.editable = f.type != "info"
      return g
    }
    let detail = ProfileDetail(profile: row, fields: fields, rev: "")
    let persona = ProfilePersona(file: "SOUL.md", text: d.persona ?? "", layer: d.place == "project" ? "project" : "user", editable: true, trusted: true)
    var any = false
    if rows[key] != row { rows[key] = row; any = true }
    if details[key] != detail { details[key] = detail; any = true }
    if personas[key] != persona { personas[key] = persona; any = true }
    let refusal = card.refusal
    if refusals[key] != refusal { refusals[key] = refusal; any = true }
    if any { onChange?(.profile(key)) }
    return true
  }

  /// A row's words for a value the user set in the draft (the daemon's words for the proposal's own).
  static func draftDisplay(_ f: ProfileField, _ v: String?) -> String {
    guard let v else { return "Not set" }
    switch f.type {
    case "number": return TeamFields.display(f, value: v)
    case "choice": return f.choices?.first { $0.value == v }?.label ?? v
    case "toggle": return v == "true" ? "Yes" : "No"
    case "list":
      let l = ProfileField(id: f.id, type: "list", label: "", value: v, display: "").listValues
      return l.isEmpty ? "None" : l.joined(separator: ", ")
    default: return v
    }
  }
}
