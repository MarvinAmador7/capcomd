import CapcomdClient
import CapcomdStore
import CapcomdThread
import Foundation

/// SSE subscription per scope on `GET /v1/streams/{scope}/events` over the CapcomdClient Unix-socket transport.
/// Contract handling: Last-Event-ID resume; `stream.reset` → `snapshot.*` → `snapshot.end` arrive in-band on the same
/// connection (the store drops local state and applies the snapshot; the cursor jumps to snapshotSeq); `: heartbeat`
/// every 15s, so `idleTimeout` (default 45s) of silence is a dead socket and we reconnect. A feed must outlive the
/// daemon: a clean close (daemon restart, a cut connection), a 5xx or a transport error reconnects from the cursor,
/// backing off exponentially with full jitter up to `maxBackoff` (so a restart doesn't get every feed back at once), for
/// as long as the subscription lives. Only 401 (bad token) and 404 (no such scope) end it.
public final class LiveSubscriber: StreamSubscribing, @unchecked Sendable {
  let transport: UnixSocketTransport
  let backoff: Duration; let maxBackoff: Duration; let idleTimeout: Duration
  public init(transport: UnixSocketTransport, backoff: Duration = .milliseconds(50), maxBackoff: Duration = .seconds(5), idleTimeout: Duration = .seconds(45)) {
    self.transport = transport; self.backoff = backoff; self.maxBackoff = maxBackoff; self.idleTimeout = idleTimeout
  }
  final class Handle: SubscriptionHandle, @unchecked Sendable { var task: Task<Void, Never>?; func cancel() { task?.cancel() } }

  public func subscribe(scope: String, after: Int, onFrame: @escaping @Sendable (StreamFrame) async -> Void) -> SubscriptionHandle {
    subscribe(scope: scope, feed: nil, after: after, onFrame: onFrame)
  }

  /// Resume cursor = last SSE `id:` seen, never an envelope seq: in a shared-seq group only the last frame has an id, so a
  /// cut mid-group resumes before the group and the store drops the re-sent members by envelope id.
  public func subscribe(scope: String, feed: String?, after: Int, onFrame: @escaping @Sendable (StreamFrame) async -> Void) -> SubscriptionHandle {
    subscribe(scope: scope, feed: feed, thread: false, after: after, onFrame: onFrame)
  }

  public func subscribe(scope: String, feed: String?, thread: Bool, after: Int, onFrame: @escaping @Sendable (StreamFrame) async -> Void) -> SubscriptionHandle {
    // internal=1: the agents' bookkeeping too (agents.thread_internal), which the app shows only on request; a daemon
    // without the capability ignores it.
    let query = (feed.map { ["feed=\($0)", "activity=1"] } ?? []) + (thread ? ["thread=1", "internal=1"] : [])
    let path = "/v1/streams/\(scope)/events" + (query.isEmpty ? "" : "?" + query.joined(separator: "&"))
    let h = Handle(); let t = transport, bo = backoff, cap = maxBackoff, idle = idleTimeout
    h.task = Task {
      var last = after, attempts = 0, down = false
      while !Task.isCancelled {
        do {
          var answered = false
          for try await item in t.sseItems(path, lastEventID: last > 0 ? String(last) : nil, idleTimeout: idle) {
            attempts = 0   // anything from the daemon, heartbeats included, means it's up
            // The first thing on each connection (the daemon's `: connected`) says it answered, after a drop or not.
            if down || !answered { down = false; answered = true; await onFrame(.link(up: true)) }
            guard case .frame(let f) = item else { continue } // heartbeat: activity only
            let frame = StreamFrame.parse(event: f.event, data: f.data)
            if case .snapshotEnd(let s) = frame, f.id == nil { last = s }
            await onFrame(frame)
            if let id = f.id, let n = Int(id) { last = n; await onFrame(.cursor(n)) }
          }
          // Clean close (daemon restart or a cut connection): reconnect from the cursor below.
        } catch let e as HTTPStatusError {
          if e.status == 401 { await onFrame(.unauthorized); return }
          if e.status == 404 { return }   // no such scope (a deleted run): nothing to follow
        } catch is CancellationError { return }
        catch { if Task.isCancelled { return } }
        attempts += 1
        if attempts >= 2, !down { down = true; await onFrame(.link(up: false)) }   // not on one quick reconnect
        try? await Task.sleep(for: jitteredBackoff(base: bo, attempt: attempts, cap: cap))
      }
    }
    return h
  }
}

/// `POST /v1/approvals/{id}/decision` through the generated client (`approvals.decide`): Idempotency-Key header,
/// 409 bodies decoded as the generated `Error` schema (`already_decided` carries `decision`).
public struct LiveDecider: ApprovalDeciding {
  let transport: UnixSocketTransport
  public init(transport: UnixSocketTransport) { self.transport = transport }
  public func decide(approvalId: String, decision: ApprovalDecision, idempotencyKey: String) async throws -> DecideOutcome {
    let api = try transport.openAPIClient()
    let out = try await api.approvals_period_decide(.init(path: .init(approvalId: approvalId), headers: .init(idempotency_hyphen_key: idempotencyKey),
                                                          body: .json(.init(decision: decision == .approve ? .approve : .deny))))
    switch out {
    case .ok(let ok):
      let r = try ok.body.json
      return .decided(DecisionRecord(approvalId: r.approvalId, status: r.status.rawValue, decidedBy: r.decidedBy.map { DecisionRecord.By(clientId: $0.clientId, principal: $0.principal) },
                                     decidedAt: r.decidedAt.map(HarnessTime.string), reason: r.reason))
    case .conflict(let c):
      let e = try c.body.json
      switch e.code {
      case .already_decided:
        return .alreadyDecided(e.decision.map { d in DecisionRecord(approvalId: d.approvalId, status: d.status.rawValue,
          decidedBy: d.decidedBy.map { DecisionRecord.By(clientId: $0.clientId, principal: $0.principal) }, decidedAt: d.decidedAt.map(HarnessTime.string)) })
      default: return .idempotencyConflict(e.message)
      }
    case .unauthorized: throw Unauthorized()
    case .notFound: throw HTTPStatusError(status: 404)
    case .unprocessableContent: throw HTTPStatusError(status: 422)
    case .undocumented(let code, _): throw HTTPStatusError(status: code)
    }
  }
}

/// A profile proposal's decision (capability profiles.propose): Create with `place` and the user's changes, or Decline
/// with the note, as raw JSON on the same route (the generated body has no `place`/`profile` yet).
extension LiveDecider: ProposalDeciding {
  public func decideProposal(approvalId: String, _ decision: ProposalDecision, idempotencyKey: String) async throws -> ProposalDecideOutcome {
    let (status, data) = try await transport.post("/v1/approvals/\(LiveDetail.seg(approvalId))/decision", headers: [("Idempotency-Key", idempotencyKey)],
                                                  json: try ProposalWire.body(decision))
    if status == 401 { throw Unauthorized() }
    guard let out = ProposalWire.outcome(status: status, data: data) else { throw HTTPStatusError(status: status) }
    return out
  }
}

/// The drill-down's REST reads. A 404 from a route the daemon doesn't have yet (files before harness #47) is
/// `.unsupported`, so the view can say so instead of showing an error.
public struct LiveDetail: RunDetailFetching {
  let transport: UnixSocketTransport
  public init(transport: UnixSocketTransport) { self.transport = transport }
  func get<T: Decodable>(_ path: String, as: T.Type) async throws -> T {
    do { return try await transport.getJSON(path, as: T.self) }
    catch let e as HTTPStatusError {
      switch e.status { case 401: throw Unauthorized(); case 404: throw DetailUnavailable.unsupported; default: throw DetailUnavailable.failed("HTTP \(e.status)") }
    }
    catch is DecodingError { throw DetailUnavailable.failed("unexpected response") }
  }
  static func seg(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? s }
  public func trace(runId: String) async throws -> [TraceSpan] { try await get("/v1/runs/\(Self.seg(runId))/trace", as: [TraceSpan].self) }
  public func transcript(runId: String, agentId: String, after: Int?, limit: Int) async throws -> TranscriptPage {
    try await get("/v1/runs/\(Self.seg(runId))/agents/\(Self.seg(agentId))/transcript?limit=\(limit)" + (after.map { "&after=\($0)" } ?? ""), as: TranscriptPage.self)
  }
  public func files(runId: String) async throws -> RunFiles { try await get("/v1/runs/\(Self.seg(runId))/files", as: RunFiles.self) }
}

/// Agent threads (harness #59). Pages are at most 100 items (each up to 64 KB of blocks plus its text), read with a 16 MB
/// cap; media is at most 5 MB on the daemon's side.
public struct LiveThread: ThreadFetching {
  let transport: UnixSocketTransport
  public init(transport: UnixSocketTransport) { self.transport = transport }
  public func thread(runId: String, agentId: String, after: Int, limit: Int) async throws -> CapcomdThread.Page {
    let path = "/v1/runs/\(LiveDetail.seg(runId))/agents/\(LiveDetail.seg(agentId))/thread?after=\(after)&limit=\(limit)&internal=1"
    do { return try await transport.getJSON(path, as: CapcomdThread.Page.self, maxBytes: 16 << 20) }
    catch let e as HTTPStatusError {
      switch e.status { case 401: throw Unauthorized(); case 404: throw DetailUnavailable.unsupported; default: throw DetailUnavailable.failed("HTTP \(e.status)") }
    }
    catch is DecodingError { throw DetailUnavailable.failed("unexpected response") }
  }
  public func threadTail(runId: String, agentId: String, before: Int?, limit: Int) async throws -> CapcomdThread.Tail {
    let path = "/v1/runs/\(LiveDetail.seg(runId))/agents/\(LiveDetail.seg(agentId))/thread/tail?limit=\(limit)&internal=1" + (before.map { "&before=\($0)" } ?? "")
    do { return try await transport.getJSON(path, as: CapcomdThread.Tail.self, maxBytes: 16 << 20) }
    catch let e as HTTPStatusError {
      switch e.status { case 401: throw Unauthorized(); case 404: throw DetailUnavailable.unsupported; default: throw DetailUnavailable.failed("HTTP \(e.status)") }
    }
    catch is DecodingError { throw DetailUnavailable.failed("unexpected response") }
  }
  public func attachment(runId: String, id: String) async throws -> Data {
    try await bytes("/v1/runs/\(LiveDetail.seg(runId))/attachments/\(LiveDetail.seg(id))/content")
  }
  public func workspaceFile(runId: String, agentId: String, path: String) async throws -> Data {
    let q = path.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~/"))) ?? path
    return try await bytes("/v1/runs/\(LiveDetail.seg(runId))/agents/\(LiveDetail.seg(agentId))/workspace?path=\(q)")
  }
  func bytes(_ path: String) async throws -> Data {
    let (status, data) = try await transport.get(path, maxBytes: 6 << 20)
    switch status {
    case 200: return data
    case 401: throw Unauthorized()
    case 404: throw DetailUnavailable.failed("not found")
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
}

/// `POST /v1/runs/{runId}/{pause|resume|cancel}` (harness #50): Idempotency-Key, steer scope. 409 `conflict` carries
/// the daemon's sentence ("nothing is running to pause"); 404 on the route means this daemon predates it.
public struct LiveControls: RunControlling {
  let transport: UnixSocketTransport
  public init(transport: UnixSocketTransport) { self.transport = transport }
  public func control(runId: String, _ action: RunControl, idempotencyKey: String) async throws {
    try await post("/v1/runs/\(LiveDetail.seg(runId))/\(action.rawValue)", action, idempotencyKey)
  }
  public func control(runId: String, agentId: String, _ action: RunControl, idempotencyKey: String) async throws {
    guard action != .cancel else { throw ControlRefused("An agent can be paused or resumed, not stopped on its own") }
    try await post("/v1/runs/\(LiveDetail.seg(runId))/agents/\(LiveDetail.seg(agentId))/\(action.rawValue)", action, idempotencyKey)
  }
  func post(_ path: String, _ action: RunControl, _ idempotencyKey: String) async throws {
    let (status, body) = try await transport.post(path, headers: [("Idempotency-Key", idempotencyKey)])
    let err = try? JSONDecoder().decode([String: String].self, from: body)
    switch status {
    case 200: return
    case 401: throw Unauthorized()
    case 403: throw ControlRefused("This app's capcomd token can't control runs (needs the steer scope)")
    case 404 where err?["code"] == "not_found" && ["run ", "agent "].contains(where: { (err?["message"] ?? "").contains($0) }): throw ControlRefused(err?["message"] ?? "not found")
    case 404: throw DetailUnavailable.unsupported
    case 409: throw ControlRefused(err?["message"] ?? "capcomd refused")
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
}

/// `POST /v1/runs` (harness #49): 201 with the run; 422 `invalid` carries the daemon's sentence, and "repo is required"
/// means it has no default repository, so the app asks for a project folder.
public struct LiveStarter: RunStarting {
  let transport: UnixSocketTransport
  /// How long to wait for capcomd's answer (`StartProgress.answerTimeout`; a test passes a short one).
  let answerTimeout: TimeInterval
  public init(transport: UnixSocketTransport, answerTimeout: TimeInterval = StartProgress.answerTimeout) {
    self.transport = transport; self.answerTimeout = answerTimeout
  }
  public func start(goal: String, choice c: RunChoice, idempotencyKey: String) async throws -> String {
    let status: Int, data: Data
    // capcomd takes up to a minute to start a run (it gives up on its own at 60 s and says why): wait a little longer than
    // that, so its answer, a refusal included, reaches the app before this does.
    do {
      (status, data) = try await transport.post("/v1/runs", headers: [("Idempotency-Key", idempotencyKey)], json: try StartWire.body(goal: goal, choice: c),
                                                waiting: answerTimeout)
    } catch {
      // Told apart for the composer: never got there, no answer in time (the run may still start), connection dropped.
      switch classifyTransportError(error) {
      case .timedOut?: throw StartTransportFailure.timedOut
      case .connectionLost?: throw StartTransportFailure.connectionLost
      case .unreachable?: throw StartTransportFailure.unreachable
      case nil: throw error
      }
    }
    let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let message = obj?["message"] as? String ?? "capcomd refused"
    switch status {
    case 200, 201: if let id = obj?["id"] as? String { return id }; throw DetailUnavailable.failed("unexpected response")
    case 401: throw Unauthorized()
    case 403: throw StartRefused("This app's capcomd token can't start runs (needs the steer scope)")
    case 404: throw DetailUnavailable.unsupported
    case 409, 422: throw StartRefused(message, needsRepo: message.hasPrefix("repo is required"), field: obj?["field"] as? String)
    // capcomd answered, with an error of its own (it couldn't start the run): its words, not "couldn't reach".
    case 500...599: throw StartFailed(obj?["message"] as? String ?? "HTTP \(status)")
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
}

/// `POST /v1/runs/{runId}/agents/{agentId}/messages` (harness #50). Every agent of a run that isn't archived takes
/// messages (an idle one continues: capability agents.idle); 409 `archived` (the run is archived) and 422 carry the
/// daemon's sentence; a 404 that names the run or agent is a refusal, any other 404 means the route is missing.
public struct LiveMessenger: AgentMessaging {
  let transport: UnixSocketTransport
  public init(transport: UnixSocketTransport) { self.transport = transport }
  public func send(runId: String, agentId: String, body: String, skills: [String], idempotencyKey: String) async throws -> SentMessage {
    try await send(runId: runId, agentId: agentId, body: body, skills: skills, model: nil, effort: nil, idempotencyKey: idempotencyKey)
  }
  /// `model` / `effort` ride along only when set: the store sends them only where the daemon advertises
  /// `agents.messages.model`.
  public func send(runId: String, agentId: String, body: String, skills: [String], model: String?, effort: String?, idempotencyKey: String) async throws -> SentMessage {
    var payload: [String: Any] = ["body": body]; if !skills.isEmpty { payload["skills"] = skills }
    if let model { payload["model"] = model }
    if let effort { payload["effort"] = effort }
    let path = "/v1/runs/\(LiveDetail.seg(runId))/agents/\(LiveDetail.seg(agentId))/messages"
    let (status, data) = try await transport.post(path, headers: [("Idempotency-Key", idempotencyKey)], json: try JSONSerialization.data(withJSONObject: payload))
    let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let message = obj?["message"] as? String ?? "capcomd refused"
    switch status {
    case 200, 201:
      guard let seq = obj?["seq"] as? Int else { throw DetailUnavailable.failed("unexpected response") }
      return SentMessage(seq: seq, note: obj?["note"] as? String)
    case 401: throw Unauthorized()
    case 403: throw MessageRefused("This app's capcomd token can't send messages (needs the steer scope)")
    case 404 where (obj?["code"] as? String) == "not_found" && (message.hasPrefix("run ") || message.hasPrefix("agent ")): throw MessageRefused(message)
    case 404: throw DetailUnavailable.unsupported
    case 409, 422: throw MessageRefused(message, code: obj?["code"] as? String)
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
}

/// `POST /v1/runs/{runId}/archive` and `/restore` (capability runs.archive, the steer scope): the controls' transport.
extension LiveControls: RunArchiving {
  public func restore(runId: String, idempotencyKey: String) async throws { try await archivePost(runId, "restore", idempotencyKey) }
  public func archive(runId: String, idempotencyKey: String) async throws { try await archivePost(runId, "archive", idempotencyKey) }
  func archivePost(_ runId: String, _ action: String, _ idempotencyKey: String) async throws {
    let (status, body) = try await transport.post("/v1/runs/\(LiveDetail.seg(runId))/\(action)", headers: [("Idempotency-Key", idempotencyKey)])
    let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
    switch status {
    case 200: return
    case 401: throw Unauthorized()
    case 403: throw MessageRefused("This app's capcomd token can't \(action) runs (needs the steer scope)")
    case 404 where (obj?["code"] as? String) == "not_found" && ((obj?["message"] as? String) ?? "").hasPrefix("run "): throw MessageRefused((obj?["message"] as? String) ?? "run not found")
    case 404: throw DetailUnavailable.unsupported
    case 409: throw MessageRefused((obj?["message"] as? String) ?? "capcomd refused", code: obj?["code"] as? String)
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
}

/// `PUT` / `DELETE /v1/runs/{runId}/agents/{agentId}/title` (capability `agents.title`, steer scope): the person's name
/// for an agent. The messenger's transport carries it (both are the steer scope's per-agent writes).
extension LiveMessenger: AgentTitling {
  public func setTitle(runId: String, agentId: String, title: String?, idempotencyKey: String) async throws -> (title: String?, titleSource: String?) {
    let path = "/v1/runs/\(LiveDetail.seg(runId))/agents/\(LiveDetail.seg(agentId))/title"
    let headers = [("Idempotency-Key", idempotencyKey)]
    let (status, data): (Int, Data)
    if let title { (status, data) = try await transport.put(path, headers: headers, json: try JSONSerialization.data(withJSONObject: ["title": title])) }
    else { (status, data) = try await transport.delete(path, headers: headers) }
    let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let message = obj?["message"] as? String ?? "capcomd refused"
    switch status {
    case 200: return (obj?["title"] as? String, obj?["titleSource"] as? String)
    case 401: throw Unauthorized()
    case 403: throw AgentTitle.Refused("This app's capcomd token can't rename agents (needs the steer scope)")
    case 404 where (obj?["code"] as? String) == "not_found" && (message.hasPrefix("run ") || message.hasPrefix("agent ")): throw AgentTitle.Refused(message)
    case 404, 405: throw DetailUnavailable.unsupported
    case 409, 422: throw AgentTitle.Refused(message)
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
}

/// `GET /v1/health` (`capabilities`, absent on older daemons) and `GET /v1/skills`.
public struct LiveDaemonInfo: DaemonInfoFetching {
  let transport: UnixSocketTransport
  public init(transport: UnixSocketTransport) { self.transport = transport }
  public func capabilities() async throws -> Set<String> { try await health().capabilities }
  public func health() async throws -> DaemonHealth {
    let (s, d) = try await transport.get("/v1/health")
    guard s == 200 else { throw HTTPStatusError(status: s) }
    return SettingsWire.health(d)
  }
  /// `GET /v1/logins` (capability `logins`).
  public func logins() async throws -> [LoginInfo] { let d = try await settingsGet("/v1/logins"); return try decoded(SettingsWire.logins(d)) }
  /// `GET /v1/logins?provider=` (capability `logins.fx`): fx's logins, which the plain list leaves out.
  public func logins(provider: String) async throws -> [LoginInfo] {
    let q = provider.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? provider
    let d = try await settingsGet("/v1/logins?provider=\(q)"); return try decoded(SettingsWire.logins(d))
  }
  /// `GET /v1/environments` (capability `environments`).
  public func environments() async throws -> [EnvironmentInfo] { let d = try await settingsGet("/v1/environments"); return try decoded(SettingsWire.environments(d)) }
  /// `GET /v1/service` (capability `service`).
  public func service() async throws -> ServiceInfo { let d = try await settingsGet("/v1/service"); return try decoded(SettingsWire.service(d)) }
  /// `GET /v1/sandboxes` (capability `sandboxes`).
  public func sandboxes() async throws -> [SandboxDescriptor] { let d = try await settingsGet("/v1/sandboxes"); return try decoded(SandboxWire.sandboxes(d)) }
  /// `GET /v1/sandboxes/{name}`.
  public func sandbox(_ name: String) async throws -> SandboxDetail {
    let d = try await settingsGet("/v1/sandboxes/\(LiveDetail.seg(name))"); return try decoded(SandboxWire.detail(d))
  }
  /// `GET /v1/sandboxes/{name}/resources?limit=200` (capability `sandboxes.resources`): the last list the daemon got from
  /// the provider (cached there, so cheap to poll).
  public func resources(sandbox: String) async throws -> ResourcePage {
    let d = try await settingsGet("/v1/sandboxes/\(LiveDetail.seg(sandbox))/resources?limit=200"); return try decoded(SandboxWire.resources(d))
  }
  /// `GET /v1/sandboxes/{name}/resources/{id}`: one machine and its `terminalCommand`. The route exists (the caller checked
  /// the capability), so a 404 means the machine is gone.
  public func resource(sandbox: String, id: String) async throws -> ResourceDetail {
    let d: Data
    do { d = try await settingsGet("/v1/sandboxes/\(LiveDetail.seg(sandbox))/resources/\(LiveDetail.seg(id))") }
    catch DetailUnavailable.unsupported { throw DetailUnavailable.failed(SandboxRows.gone) }
    return try decoded(SandboxWire.resource(d))
  }
  /// `PATCH /v1/sandboxes/{name}/settings` (capability `sandboxes.settings`, scope `configure`): 200 is the place as
  /// `GET /v1/sandboxes/{name}` now answers; 403 the token lacks `configure`; 409 `conflict` carries the current `rev`;
  /// 422 `invalid` and 404 (no such place: the caller checked the capability, so the route exists) the daemon's sentence.
  public func updateSandboxSettings(_ name: String, values: [String: String], rev: String) async throws -> SandboxDetail {
    let body = try JSONSerialization.data(withJSONObject: ["values": values, "rev": rev] as [String: Any])
    let (status, data) = try await transport.patch("/v1/sandboxes/\(LiveDetail.seg(name))/settings", json: body)
    let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let message = (obj?["message"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    switch status {
    case 200: return try decoded(SandboxWire.detail(data))
    case 401: throw Unauthorized()
    case 403: throw SettingsRefused.forbidden
    case 404, 422: throw SettingsRefused.invalid(message ?? "capcomd won't take that value")
    case 409: throw SettingsRefused.conflict(rev: (obj?["rev"] as? String) ?? (obj?["rev"] as? NSNumber)?.stringValue)
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
  /// `POST /v1/sandboxes/{name}/resources/{id}/actions/{action}` (capability `sandboxes.actions`, scope `steer`), no body,
  /// with `idempotencyKey`. 200 is `{resource, changed}`; every refusal carries the daemon's sentence (404 gone or not
  /// capcomd's, 409 it changed or is capcomd's own, 503 the provider didn't answer, 403 the token lacks steer).
  public func resourceAction(sandbox: String, id: String, action: String, idempotencyKey: String) async throws -> ResourceActionResult {
    let path = "/v1/sandboxes/\(LiveDetail.seg(sandbox))/resources/\(LiveDetail.seg(id))/actions/\(LiveDetail.seg(action))"
    let (status, data) = try await transport.post(path, headers: [("Idempotency-Key", idempotencyKey)])
    let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let message = (obj?["message"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    switch status {
    case 200: return try decoded(SandboxWire.actionResult(data))
    case 401: throw Unauthorized()
    case 403: throw ActionRefused("This app's capcomd token can't delete machines (it needs the steer scope).", status: 403)
    case 404, 409, 422, 503: throw ActionRefused(message ?? "capcomd couldn't delete it.", status: status)
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
  private func decoded<T>(_ f: @autoclosure () throws -> T) throws -> T {
    do { return try f() } catch let e as DetailUnavailable { throw e } catch is Unauthorized { throw Unauthorized() } catch { throw DetailUnavailable.failed("unexpected response") }
  }
  private func settingsGet(_ path: String) async throws -> Data {
    let (status, data) = try await transport.get(path)
    switch status {
    case 200: return data
    case 401: throw Unauthorized()
    case 404: throw DetailUnavailable.unsupported
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
  public func skills() async throws -> [SkillInfo] {
    do { return try await transport.getJSON("/v1/skills", as: [SkillInfo].self) }
    catch let e as HTTPStatusError { if e.status == 401 { throw Unauthorized() }; throw e.status == 404 ? DetailUnavailable.unsupported : DetailUnavailable.failed("HTTP \(e.status)") }
  }
  /// `GET /v1/run-options[?repo=]`: `{drivers: [DriverInfo], sandboxes: [SandboxInfo]}`, for the project checkout
  /// `repo` (nil: the daemon's own). 422 (not a capcomd project): `MessageRefused` with the daemon's message.
  public func runOptions(repo: String?) async throws -> RunOptions {
    let path = repo.map { "/v1/run-options?repo=\($0.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~/"))) ?? $0)" } ?? "/v1/run-options"
    let (status, data) = try await transport.get(path)
    switch status {
    case 200:
      do { return try JSONDecoder().decode(RunOptions.self, from: data) } catch { throw DetailUnavailable.failed("unexpected response") }
    case 401: throw Unauthorized()
    case 404: throw DetailUnavailable.unsupported
    case 422:
      let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      throw MessageRefused((o?["message"] as? String) ?? "This folder isn't a capcomd project")
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
}

/// Goal branches (capability `runs.goal_branch`), on the daemon adapter so the store picks them up from it.
extension LiveDaemonInfo: GoalBranchActing {
  public func goal(runId: String) async throws -> GoalView {
    let (status, data) = try await transport.get("/v1/runs/\(LiveDetail.seg(runId))/goal")
    switch status {
    case 200: do { return try GoalWire.view(data) } catch { throw DetailUnavailable.failed("unexpected response") }
    case 401: throw Unauthorized()
    case 404 where Self.code(data) == "not_found" && Self.message(data).contains("goal branch"): throw GoalActionRefused(Self.message(data))
    case 404: throw DetailUnavailable.unsupported
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
  /// 200 the pull request (`created` false when it was open already); 409 `conflict` (or `stopped`: the question to ask
  /// about a run whose planner stopped) and 404 for a run without a goal branch carry the daemon's sentence. `stopped`
  /// sends `{"stopped": true}`: the person agreed.
  public func openPullRequest(runId: String, stopped: Bool, idempotencyKey: String) async throws -> GoalPullRequestResult {
    let (status, data) = try await transport.post("/v1/runs/\(LiveDetail.seg(runId))/pull-request", headers: [("Idempotency-Key", idempotencyKey)],
                                                  json: stopped ? Data(#"{"stopped":true}"#.utf8) : nil)
    if status == 200 { do { return try GoalWire.pullRequest(data) } catch { throw DetailUnavailable.failed("unexpected response") } }
    try Self.refusal(status, data, scope: "open pull requests")
  }
  public func keepBranch(runId: String, idempotencyKey: String) async throws {
    let (status, data) = try await transport.post("/v1/runs/\(LiveDetail.seg(runId))/keep-branch", headers: [("Idempotency-Key", idempotencyKey)])
    if status == 200 { return }
    try Self.refusal(status, data, scope: "keep branches")
  }
  public func projectBranches(path: String, goal: String?, goalBranch: String?, base: String?) async throws -> ProjectBranches {
    let (status, data) = try await transport.get("/v1/projects/branches?\(GoalWire.branchesQuery(path: path, goal: goal, goalBranch: goalBranch, base: base))")
    switch status {
    case 200: do { return try GoalWire.branches(data) } catch { throw DetailUnavailable.failed("unexpected response") }
    case 401: throw Unauthorized()
    case 404: throw DetailUnavailable.unsupported
    case 422: throw GoalActionRefused(Self.message(data))
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
  static func code(_ data: Data) -> String? { ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["code"] as? String }
  static func message(_ data: Data) -> String { (((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["message"] as? String) ?? "capcomd refused" }
  static func refusal(_ status: Int, _ data: Data, scope: String) throws -> Never {
    switch status {
    case 401: throw Unauthorized()
    case 403: throw GoalActionRefused("This app's capcomd token can't \(scope) (needs the steer scope)")
    case 404 where code(data) == "not_found" && message(data).contains("run"): throw GoalActionRefused(message(data))
    case 404: throw DetailUnavailable.unsupported
    case 409, 422: throw GoalActionRefused(message(data), code: code(data))
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
}

/// `GET /v1/projects/known` (capability `projects.known`): `{projects: [{name, path, default, apple}]}`.
extension LiveDaemonInfo: KnownProjectsListing {
  public func knownProjects() async throws -> [KnownProject] {
    let (status, data) = try await transport.get("/v1/projects/known")
    switch status {
    case 200:
      guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let list = o["projects"] as? [[String: Any]] else {
        throw DetailUnavailable.failed("unexpected response")
      }
      return list.compactMap { p in
        guard let name = p["name"] as? String, let path = p["path"] as? String, path.hasPrefix("/") else { return nil }
        return KnownProject(name: name, path: path, isDefault: p["default"] as? Bool ?? false, apple: p["apple"] as? Bool ?? false)
      }
    case 401: throw Unauthorized()
    case 404: throw DetailUnavailable.unsupported
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
}

/// `GET /v1/projects/inspect` and `POST /v1/projects` (capability `projects.setup`), on the daemon adapter so the store
/// picks them up from it.
extension LiveDaemonInfo: ProjectSettingUp {
  /// 200 even for a folder that can't be set up (its `problems` say why); 404 means a daemon without the route.
  public func inspectProject(path: String) async throws -> ProjectInspection {
    let q = path.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~/"))) ?? path
    let (status, data) = try await transport.get("/v1/projects/inspect?path=\(q)")
    switch status {
    case 200:
      do { return try ProjectWire.inspection(data) } catch { throw DetailUnavailable.failed("unexpected response") }
    case 401: throw Unauthorized()
    case 404: throw DetailUnavailable.unsupported
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
  /// 200 `{project, changed}`; 403 the token lacks `configure`; 422 `invalid` with the daemon's sentence and `field`;
  /// 409 `conflict` (the folder's origin changed: `repo` is the one now) or `idempotency_conflict`.
  public func setUpProject(_ request: ProjectSetupRequest, idempotencyKey: String) async throws -> ProjectSetupResult {
    let (status, data) = try await transport.post("/v1/projects", headers: [("Idempotency-Key", idempotencyKey)], json: try ProjectWire.body(request))
    let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let message = (obj?["message"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    switch status {
    case 200:
      do { return try ProjectWire.result(data) } catch { throw DetailUnavailable.failed("unexpected response") }
    case 401: throw Unauthorized()
    case 403: throw ProjectSetupRefused.forbidden
    case 404: throw DetailUnavailable.unsupported
    case 409: throw ProjectSetupRefused.conflict(message ?? "This folder changed since you looked at it. Look again.", repo: obj?["repo"] as? String)
    case 422: throw ProjectSetupRefused.invalid(message ?? "capcomd won't set this folder up as asked.", field: obj?["field"] as? String)
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }

  // Capability `projects.git`. The POSTs carry a fresh Idempotency-Key each: a retry after a lost answer finds the
  // folder changed (a checkout now, an origin now), which the store shows by inspecting it again.

  /// 200 the folder's inspect result; 403, 409 (already a checkout), 422 (`field` path) as `ProjectSetupRefused`.
  public func initGit(path: String) async throws -> ProjectInspection {
    let (status, data) = try await transport.post("/v1/projects/git-init", headers: [("Idempotency-Key", "menubar-git-\(UUID().uuidString.lowercased())")], json: try ProjectWire.gitInitBody(path: path))
    if status == 200 { do { return try ProjectWire.inspection(data) } catch { throw DetailUnavailable.failed("unexpected response") } }
    throw projectGitError(status, data, fallback: "capcomd won't start a repository in this folder.")
  }
  /// 200 the options; 409 (it has an origin) and 422 (another folder) as `ProjectSetupRefused`.
  public func publishOptions(path: String) async throws -> ProjectPublishOptions {
    let q = path.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~/"))) ?? path
    let (status, data) = try await transport.get("/v1/projects/publish-options?path=\(q)")
    if status == 200 { do { return try ProjectWire.publishOptions(data) } catch { throw DetailUnavailable.failed("unexpected response") } }
    throw projectGitError(status, data, fallback: "capcomd can't publish this folder.")
  }
  /// 200 the checkout's inspect result (`github` set); 409 with `field` name (taken) as `.invalid`; 503 (the GitHub CLI
  /// failed) as `MessageRefused` with the daemon's sentence.
  public func publishProject(path: String, owner: String, name: String, visibility: String) async throws -> ProjectInspection {
    let body = try ProjectWire.publishBody(path: path, owner: owner, name: name, visibility: visibility)
    // It waits for the push: longer than other POSTs. If the answer is lost anyway, the daemon still finishes.
    let (status, data) = try await transport.post("/v1/projects/publish", headers: [("Idempotency-Key", "menubar-publish-\(UUID().uuidString.lowercased())")], json: body, timeout: .seconds(180))
    if status == 200 { do { return try ProjectWire.inspection(data) } catch { throw DetailUnavailable.failed("unexpected response") } }
    throw projectGitError(status, data, fallback: "capcomd won't publish this folder as asked.")
  }
  private func projectGitError(_ status: Int, _ data: Data, fallback: String) -> Error {
    let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let message = (obj?["message"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    let field = obj?["field"] as? String
    switch status {
    case 401: return Unauthorized()
    case 403: return ProjectSetupRefused.forbidden
    case 404: return DetailUnavailable.unsupported
    case 409 where field != nil: return ProjectSetupRefused.invalid(message ?? fallback, field: field)
    case 409: return ProjectSetupRefused.conflict(message ?? "This folder changed since you looked at it. Look again.", repo: obj?["repo"] as? String)
    case 422: return ProjectSetupRefused.invalid(message ?? fallback, field: field)
    case 503: return MessageRefused(message ?? "The GitHub CLI couldn't publish this folder. Try again.")
    default: return DetailUnavailable.failed("HTTP \(status)")
    }
  }
}
