import CapcomdStore
import Foundation

extension LiveDetail: WorkFetching {
  package func work(runId: String, since: Int, decisions: Bool) async throws -> WorkPage {
    let path = "/v1/runs/\(Self.seg(runId))/board?since=\(since)" + (decisions ? "&next=decision" : "")
    return try await get(path, as: WorkPage.self)
  }

  package func evidence(runId: String, cursor: String?) async throws -> EvidencePage {
    let fields = "evidenceId,summary,origin,outcome,cause,vfyId,excerpt"
    let path = "/v1/runs/\(Self.seg(runId))/evidence?fields=\(fields)&limit=20"
    let after = cursor.map { "&cursor=" + ($0.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "") } ?? ""
    return try await get(path + after, as: EvidencePage.self)
  }
}
