import Foundation
import CapcomdStore
import CapcomdClient

/// `GET/POST/DELETE /v1/sandboxes/boxd/connect`, `POST …/connect/cancel`, `PUT /v1/sandboxes/boxd/key` (capability
/// `sandboxes.connect`). 200 and 202 carry `{state, …}`; a body that isn't one is answered by reading the flow again.
/// 403 is the token lacking `configure`; 404 a daemon without the routes; 409 and 422 the daemon's sentence.
extension LiveDaemonInfo: BoxdConnecting {
  private static let connectPath = "/v1/sandboxes/boxd/connect"

  public func boxdConnect() async throws -> BoxdConnectState {
    let (status, data) = try await transport.get(Self.connectPath)
    switch status {
    case 200:
      guard let s = BoxdConnectWireDecoding.state(data) else { throw DetailUnavailable.failed("unexpected response") }
      return s
    case 401: throw Unauthorized()
    case 403: throw BoxdConnectRefused.forbidden
    case 404: throw DetailUnavailable.unsupported
    default: throw DetailUnavailable.failed("HTTP \(status)")
    }
  }
  public func startBoxdConnect(installCli: Bool?, org: String?) async throws -> BoxdConnectState {
    var body: [String: Any] = [:]
    if let installCli { body["installCli"] = installCli }
    if let org { body["org"] = org }
    let json = try JSONSerialization.data(withJSONObject: body)
    return try await connectCall { try await transport.post(Self.connectPath, json: json) }
  }
  public func cancelBoxdConnect() async throws -> BoxdConnectState {
    try await connectCall { try await transport.post(Self.connectPath + "/cancel") }
  }
  public func disconnectBoxd(revoke: Bool) async throws -> BoxdConnectState {
    let json = try JSONSerialization.data(withJSONObject: ["revoke": revoke])
    return try await connectCall { try await transport.delete(Self.connectPath, json: json) }
  }
  public func saveBoxdKey(_ key: String) async throws -> BoxdConnectState {
    let json = try JSONSerialization.data(withJSONObject: ["key": key])
    return try await connectCall { try await transport.put("/v1/sandboxes/boxd/key", json: json) }
  }

  private func connectCall(_ call: () async throws -> (Int, Data)) async throws -> BoxdConnectState {
    let (status, data) = try await call()
    let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let message = (obj?["message"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    switch status {
    case 200, 202, 204:
      if let s = BoxdConnectWireDecoding.state(data) { return s }
      return try await boxdConnect()
    case 401: throw Unauthorized()
    case 403: throw BoxdConnectRefused.forbidden
    case 404: throw DetailUnavailable.unsupported
    case 409, 422: throw BoxdConnectRefused.refused(message ?? "boxd wouldn't take that.")
    default: throw BoxdConnectRefused.refused(message ?? "capcomd couldn't connect boxd (HTTP \(status)).")
    }
  }
}
