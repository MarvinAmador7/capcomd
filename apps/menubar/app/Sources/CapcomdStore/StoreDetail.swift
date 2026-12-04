import Foundation

/// Where a Pause / Resume / Stop stands for one run. `requested` holds until the lifecycle confirms it (run.paused,
/// run.resumed, a terminal state), so the button doesn't flip back while a running agent is still stopping.
public enum ControlState: Sendable, Hashable {
  case idle, submitting(RunControl), requested(RunControl), failed(String)
}

extension CapcomdStore {
  /// The agent the drill-down follows: the one working now (latest activity first), else the one that changed last.
  public func focusAgent(runId: String) -> Agent? {
    guard let run = runs[runId] else { return nil }
    let all = run.agents.values
    let byRecency: (Agent, Agent) -> Bool = { ($0.updatedAtMs ?? $0.spawnedAtMs, $0.id) < ($1.updatedAtMs ?? $1.spawnedAtMs, $1.id) }
    return all.filter { $0.status == .running }.max(by: byRecency) ?? all.max(by: byRecency)
  }

  public func refreshTrace(_ runId: String) async {
    guard let detail else { return }
    do { traces[runId] = .loaded(try await detail.trace(runId: runId)) }
    catch { record(error) { traces[runId] = .unavailable($0) } }
    changed()
  }

  public func refreshFiles(_ runId: String) async {
    guard let detail else { return }
    do { files[runId] = .loaded(try await detail.files(runId: runId)) }
    catch { record(error) { files[runId] = .unavailable($0) } }
    changed()
  }

  /// Trace rows: the run's kept spans, then agents running or queued with no span yet (spans are written when they end).
  public func traceRows(runId: String, nowMs: Int, collapsed: Set<String> = []) -> [TraceRow] {
    let spans = traces[runId]?.value ?? []
    let steps = steps(forRun: runId)
    let pending = steps.filter { [.running, .queued, .waiting, .paused].contains($0.status) }.map { s in
      (id: s.id, label: s.text, kind: s.kind, status: s.status, startMs: s.epochMs)
    }
    return TraceShape.rows(spans: spans, pending: pending, nowMs: nowMs, collapsed: collapsed)
  }

  /// The footer's primary control for a run: Resume once it is paused, else Pause.
  public func pauseAction(runId: String) -> RunControl {
    if runs[runId]?.state == "paused" { return .resume }
    if case .requested(.pause) = controlState[runId] { return .resume }
    return .pause
  }

  /// Pause, resume or stop a run. A fresh Idempotency-Key per tap: each tap is a new request, and the daemon replays a
  /// retried one.
  @discardableResult
  public func control(_ runId: String, _ action: RunControl) async -> ControlState {
    guard let controls else { return .failed("unavailable") }
    if case .submitting = controlState[runId] { return controlState[runId]! }
    controlState[runId] = .submitting(action); changed()
    let result: ControlState
    do { try await controls.control(runId: runId, action, idempotencyKey: makeKey()); result = .requested(action) }
    catch let e as ControlRefused { result = .failed(e.message) }
    catch is Unauthorized { unauthorized = true; result = .failed("capcomd rejected the token") }
    catch DetailUnavailable.unsupported { result = .failed("This capcomd can't \(action == .cancel ? "stop" : action.rawValue) runs yet") }
    catch { result = .failed("Couldn't reach capcomd") }
    controlState[runId] = result; changed()
    return result
  }

  /// Called on lifecycle transitions: a requested control is done once the run's state reflects it.
  func settleControl(runId: String) {
    guard case .requested(let a) = controlState[runId], let state = runs[runId]?.state else { return }
    let done = switch a {
      case .pause: state == "paused"
      case .resume: state == "running"
      case .cancel: Run.terminalStates.contains(state)
    }
    if done { controlState[runId] = .idle }
  }

  /// Pause or resume one agent and its subtree (capability `agent.pause`). The same key discipline as run controls: a
  /// fresh Idempotency-Key per tap; `requested` holds until the agent's lifecycle confirms it.
  @discardableResult
  public func controlAgent(runId: String, agentId: String, _ action: RunControl) async -> ControlState {
    guard let controls else { return .failed("unavailable") }
    if case .submitting = agentControlState[agentId] { return agentControlState[agentId]! }
    agentControlState[agentId] = .submitting(action); changed()
    let result: ControlState
    do { try await controls.control(runId: runId, agentId: agentId, action, idempotencyKey: makeKey()); result = .requested(action) }
    catch let e as ControlRefused { result = .failed(e.message) }
    catch is Unauthorized { unauthorized = true; result = .failed("capcomd rejected the token") }
    catch DetailUnavailable.unsupported { result = .failed("This capcomd can't \(action.rawValue) one agent yet") }
    catch { result = .failed("Couldn't reach capcomd") }
    agentControlState[agentId] = result; changed()
    return result
  }

  func settleAgentControl(agentId: String, status: AgentStatus) {
    guard case .requested(let a) = agentControlState[agentId] else { return }
    let done = switch a {
      case .pause: status == .paused || status.isTerminal
      case .resume: status == .running || status.isTerminal
      case .cancel: status.isTerminal
    }
    if done { agentControlState[agentId] = .idle }
  }

  private func record(_ error: Error, _ set: (DetailUnavailable) -> Void) {
    if error is Unauthorized { unauthorized = true; return }
    set(error as? DetailUnavailable ?? .failed("Couldn't reach capcomd"))
  }
}

/// Where a "Start a project…" submission stands. `unconfirmed`: capcomd has the request and didn't answer (it timed out,
/// or the connection dropped), so the run may still start: the sentence says so, and the goal stays.
public enum StartState: Sendable, Hashable { case idle, starting, started(runId: String), needsRepo(String), failed(String), unconfirmed(String) }

/// What the composer says while a start is on its way. Only what is true: capcomd reports no phases for a start (the run
/// has no id yet), so the second line only says it is still going, and the third that it is taking longer than usual.
public enum StartProgress {
  public static let title = "Starting your run…"
  /// A start that has gone this long gets its second line, and this long its third.
  public static let stillAfter: TimeInterval = 4
  public static let longAfter: TimeInterval = 20
  public static func detail(elapsed: TimeInterval) -> String? {
    if elapsed >= longAfter { return "This is taking longer than usual. capcomd is still working on it, and will say here if it can't start." }
    if elapsed >= stillAfter { return "Still starting. capcomd is setting the run up, which can take a little while." }
    return nil
  }
  /// The run was created; the composer waits for its planner to show.
  public static let opening = "Run started. Opening it…"
  /// …and after this long since Start was pressed it hasn't shown, which is worth saying (the daemon accepted it; the
  /// run's agents come from its own process, which can be slow or can fail).
  public static let openingLongAfter: TimeInterval = 15
  public static func openingDetail(elapsed: TimeInterval) -> String? {
    elapsed >= openingLongAfter ? "capcomd accepted it, but its agents haven't shown up yet. This is taking longer than usual: it will open here when they do, and the sidebar lists it." : nil
  }
  /// How long the live starter waits for capcomd's answer: longer than capcomd's own 60 s limit on starting a run, so
  /// its answer (a refusal included) arrives before this does.
  public static let answerTimeout: TimeInterval = 75

  public static let unreachable = "Couldn't reach capcomd"
  public static let timedOut = "capcomd is taking longer than expected to start your run. It may still start: it opens here if it does, and shows in the sidebar. Return checks again."
  public static let connectionLost = "capcomd closed the connection while starting your run. The run may have started: look in the sidebar, or press Return to check again."
  public static func failed(_ message: String) -> String { "capcomd couldn't start the run: \(message)" }
}

extension CapcomdStore {
  /// Start a run on `goal`. One Idempotency-Key per submission, reused if the same goal is retried after a transport
  /// failure, so a lost response doesn't start it twice.
  @discardableResult
  public func startRun(goal raw: String, repo: String? = nil, driver: String? = nil, sandbox: String? = nil, effort: String? = nil) async -> StartState {
    await startRun(goal: raw, RunChoice(repo: repo, driver: driver, sandbox: sandbox, effort: effort))
  }
  @discardableResult
  public func startRun(goal raw: String, _ choice: RunChoice) async -> StartState {
    let goal = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let starter, !goal.isEmpty else { return .idle }
    let key = pendingStartKey.flatMap { $0.goal == goal && $0.choice == choice ? $0.key : nil } ?? makeKey()
    pendingStartKey = (goal, choice, key)
    let began = Date()
    startBeganAt = began
    startState = .starting; startRefusedField = nil; changed()
    do {
      let id = try await starter.start(goal: goal, choice: choice, idempotencyKey: key)
      pendingStartKey = nil; startState = .started(runId: id)
    } catch let e as StartRefused {
      pendingStartKey = nil; startState = e.needsRepo ? .needsRepo(e.message) : .failed(e.message); startRefusedField = e.field
    } catch is Unauthorized { unauthorized = true; startState = .failed("capcomd rejected the token") }
    catch DetailUnavailable.unsupported { pendingStartKey = nil; startState = .failed("This capcomd can't start runs from here yet") }
    catch let e as StartFailed { pendingStartKey = nil; startState = .failed(StartProgress.failed(e.message)) }
    // capcomd has the request and didn't answer: the run may exist. If the list already has it, it started; else say so
    // and keep the key, so asking again replays it instead of starting a second one.
    catch StartTransportFailure.timedOut { startState = startedRun(matching: goal, since: began).map { .started(runId: $0) } ?? .unconfirmed(StartProgress.timedOut) }
    catch StartTransportFailure.connectionLost { startState = startedRun(matching: goal, since: began).map { .started(runId: $0) } ?? .unconfirmed(StartProgress.connectionLost) }
    catch { startState = .failed(StartProgress.unreachable) }   // key kept: a retry replays instead of starting twice
    changed()
    return startState
  }
  public func clearStart() { startState = .idle; startRefusedField = nil; changed() }

  /// The run a start with this goal made, if the list has it: the newest run with exactly this goal that began at or after
  /// `since` (a start that timed out may still have created it; the daemon's feed delivers it when it did).
  public func startedRun(matching goal: String, since: Date) -> String? {
    let want = goal.trimmingCharacters(in: .whitespacesAndNewlines)
    let from = Int(since.timeIntervalSince1970 * 1000) - 2000
    return runs.values
      .filter { ($0.startedAtMs ?? 0) >= from && $0.goal?.plain.trimmingCharacters(in: .whitespacesAndNewlines) == want }
      .max { ($0.startedAtMs ?? 0) < ($1.startedAtMs ?? 0) }?.id
  }
}
