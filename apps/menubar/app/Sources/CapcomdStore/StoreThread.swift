import Foundation

/// A steer typed in the thread input, shown as a bubble until the daemon's `message.sent` (same seq) replaces it.
public struct PendingSteer: Sendable, Hashable, Identifiable {
  public enum State: Sendable, Hashable { case sending, sent(seq: Int), failed(String) }
  public var id: String
  public var body: String
  public var skills: [String]
  public var state: State
  var key: String
  /// The model and effort it carries for the agent's next turn (sent only where the daemon takes them).
  public var model: String? = nil
  public var effort: String? = nil
}

/// Capabilities the thread input checks before offering a feature.
public enum Capability {
  /// The steer route accepts `skills: [name]` (skill attach).
  public static let steerSkills = "steer.skills"
  /// An agent can be paused on its own (Esc to stop while it writes).
  public static let agentPause = "agent.pause"
  /// `POST /v1/runs` takes `driver` and `sandbox`, and `GET /v1/run-options` lists them: who drives a new run and
  /// whether it runs locally (Docker) or on a VM (boxd).
  public static let runsOptions = "runs.options"
  /// `GET /v1/run-options` takes `repo`: the options of the project a new run goes to, not only the daemon's own.
  public static let runsOptionsRepo = "runs.options.repo"
  /// `GET /v1/run-options` `drivers[].sandboxes`: whether each driver can run in each place.
  public static let runsOptionsSandbox = "runs.options.sandbox"
  /// `GET /v1/run-options` `drivers[].models` and `POST /v1/runs` `model`: the planner's model.
  public static let runsOptionsModels = "runs.options.models"
  /// `GET /v1/logins`: each AI's login in each place agents run (Settings › Accounts).
  public static let logins = "logins"
  /// `GET /v1/logins?provider=fx`: fx's logins (a Vercel or Grok plan login, or AI_GATEWAY_API_KEY), in Settings ›
  /// Accounts beside Claude's and Codex's.
  public static let loginsFx = "logins.fx"
  /// `GET /v1/environments`: each place's agent environment (Settings › Runs).
  public static let environments = "environments"
  /// `GET /v1/service`: capcomd as a background service (Settings › General).
  public static let service = "service"
  /// `GET /v1/sandboxes`, `/v1/sandboxes/{name}`: each place agents run described as data (ADR-021; Settings › Runs ›
  /// Details…).
  public static let sandboxes = "sandboxes"
  /// `PATCH /v1/sandboxes/{name}/settings` (phase 2): without it a place's settings are read-only.
  public static let sandboxesSettings = "sandboxes.settings"
  /// `GET /v1/sandboxes/{name}/resources[/{id}]`: the machines in a place, and the command that opens a shell in one.
  public static let sandboxesResources = "sandboxes.resources"
  /// `GET/POST/DELETE /v1/sandboxes/boxd/connect`, `PUT /v1/sandboxes/boxd/key`: connect boxd from the app (Settings >
  /// Accounts), without Terminal.
  public static let sandboxesConnect = "sandboxes.connect"
  /// `POST …/resources/{id}/actions/{action}` (phase 3).
  public static let sandboxesActions = "sandboxes.actions"
  /// `GET /v1/projects/inspect` and `POST /v1/projects`: set a folder up as a capcomd project from the app.
  public static let projectsSetup = "projects.setup"
  /// `POST /v1/projects/git-init`, `GET /v1/projects/publish-options`, `POST /v1/projects/publish`: take a plain folder
  /// to a GitHub checkout before setting it up; `POST /v1/projects` takes no check and `gitignore`.
  public static let projectsGit = "projects.git"
  /// `GET /v1/projects/known`: capcomd's projects with their checkout folders.
  public static let projectsKnown = "projects.known"
  /// Goal branches: POST /v1/runs `base` / `goalBranch`, Run.goalBranch, GET /v1/projects/branches, GET …/goal,
  /// POST …/pull-request and …/keep-branch.
  public static let runsGoalBranch = "runs.goal_branch"
  /// `GET …/agents/{agentId}/thread/tail`: a thread's newest items first, and the pages above them on demand.
  public static let agentsThreadTail = "agents.thread_tail"
  /// An agent is idle, not done (ADR-026 §1): a message to an agent whose turn ended continues it (`Agent.continued`,
  /// agent.continued); its composer reads "<name> is idle. Send to continue."
  public static let agentsIdle = "agents.idle"
  /// `POST …/messages` takes `model` and `effort`: what the agent's next turns run with.
  public static let agentsMessagesModel = "agents.messages.model"
  /// `POST /v1/runs/{runId}/archive` and `/restore`; `Run.archived`: an archived run's composer gives way to Restore.
  public static let runsArchive = "runs.archive"
  /// Thread items carry `internal` for an agent's bookkeeping (ADR-026 §7), left out unless asked: the agent's menu
  /// offers Show Bookkeeping.
  public static let agentsThreadInternal = "agents.thread_internal"
}

extension CapcomdStore {
  /// Thread items plus this agent's steers still on their way (a sent one drops out once its message.sent arrives).
  public func pendingSteers(agentId: String) -> [PendingSteer] {
    let have = Set((threads[agentId] ?? []).map(\.id))
    return (outbox[agentId] ?? []).filter { p in
      if case .sent(let seq) = p.state { return !have.contains("msg:operator:\(agentId):\(seq)") }
      return true
    }
  }

  /// Send `body` to the agent. A failed send keeps its Idempotency-Key, so Retry replays rather than sending twice.
  public func steer(runId: String, agentId: String, body raw: String, skills: [String] = [], retrying id: String? = nil) async {
    let body = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let messenger, !body.isEmpty else { return }
    var list = outbox[agentId] ?? []
    let entry: PendingSteer
    if let id, let i = list.firstIndex(where: { $0.id == id }) { list[i].state = .sending; entry = list[i] }
    else {
      let next = capabilities.contains(Capability.agentsMessagesModel) ? nextTurn[agentId] : nil
      entry = PendingSteer(id: UUID().uuidString, body: body, skills: skills, state: .sending, key: makeKey(), model: next?.model, effort: next?.effort)
      list.append(entry)
    }
    outbox[agentId] = list; changed()
    let state: PendingSteer.State
    do {
      let skills = capabilities.contains(Capability.steerSkills) ? entry.skills : []
      let sent = entry.model == nil && entry.effort == nil
        ? try await messenger.send(runId: runId, agentId: agentId, body: entry.body, skills: skills, idempotencyKey: entry.key)
        : try await messenger.send(runId: runId, agentId: agentId, body: entry.body, skills: skills, model: entry.model, effort: entry.effort, idempotencyKey: entry.key)
      state = .sent(seq: sent.seq)
    } catch let e as MessageRefused {
      // The run was archived meanwhile: its composer gives way to Restore (the message wasn't sent).
      if e.code == "archived" { setArchived(runId: runId, true); state = .failed("This run is archived. Restore it to continue.") }
      else { state = .failed(e.message) }
    }
    catch is Unauthorized { unauthorized = true; state = .failed("capcomd rejected the token") }
    catch DetailUnavailable.unsupported { state = .failed("This capcomd can't send messages from here yet") }
    catch { state = .failed("Couldn't reach capcomd") }
    if let i = outbox[agentId]?.firstIndex(where: { $0.id == entry.id }) { outbox[agentId]?[i].state = state }
    changed()
  }

  public func discardSteer(agentId: String, id: String) { outbox[agentId]?.removeAll { $0.id == id }; changed() }

  /// Wake events can be replayed. Ask health for the current state instead of replaying
  /// old banners. The engine becoming ready can still leave actors recovering.
  func checkRecovery() {
    guard let daemonInfo else { return }
    recoveryCheck?.cancel()
    recoveryCheck = Task { [weak self] in
      while !Task.isCancelled {
        let health = try? await daemonInfo.health()
        guard let self, !Task.isCancelled, !self.daemonUnreachable else { return }
        if let health {
          let previous = self.recovery
          self.recovery = health.recovery
          if previous != self.recovery { self.changed() }
          if self.recovery == nil {
            if previous != nil {
              self.rereadThreads(runs: self.threadStreamRuns)
              await self.refreshRunOptions()
            }
            return
          }
        }
        try? await Task.sleep(for: .seconds(3))
      }
    }
  }

  /// Capabilities and skills, read once per daemon connection (cheap; the view asks when the thread opens).
  public func refreshDaemonInfo() async {
    guard let daemonInfo else { return }
    if let h = try? await daemonInfo.health() {
      capabilities = h.capabilities; daemonVersion = h.version
      if let text = h.recovery, !daemonUnreachable {
        recovery = text
        checkRecovery()
      }
      changed()
    }
    do { skills = .loaded(try await daemonInfo.skills()) }
    catch { skills = .unavailable(error as? DetailUnavailable ?? .failed("Couldn't reach capcomd")) }
    await refreshRunOptions()
  }

  /// Who can drive a new run and where, for the project it goes to (`prefs.startRepo`; the daemon's own on daemons
  /// that can only say for that one). A folder that isn't a capcomd project leaves every driver unavailable, saying why.
  public func refreshRunOptions() async {
    guard let daemonInfo, capabilities.contains(Capability.runsOptions) else { runOptions = RunOptions(); changed(); return }
    let repo = capabilities.contains(Capability.runsOptionsRepo) ? prefs.startRepo : nil
    let options: RunOptions
    do { options = try await daemonInfo.runOptions(repo: repo) }
    catch let e as MessageRefused {
      options = RunOptions(drivers: runOptions.drivers.map { var d = $0; d.available = false; d.reason = e.message; d.sandboxes = nil; return d }, sandboxes: runOptions.sandboxes)
    }
    catch { return }
    // The project changed while this was asked: its own refresh answers for it.
    guard repo == (capabilities.contains(Capability.runsOptionsRepo) ? prefs.startRepo : nil) else { return }
    runOptions = options
    if capabilities.contains(Capability.projectsKnown), let lister = daemonInfo as? KnownProjectsListing, let known = try? await lister.knownProjects() { knownProjectList = known }
    await refreshLocalMode()
    settleCloudSetup()
    changed()
  }
}
