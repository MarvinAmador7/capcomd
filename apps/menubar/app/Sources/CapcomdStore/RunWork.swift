import Foundation

/// A read-only view of the driver's outcome board. The decision queue is filtered by the
/// daemon, which can see work beyond the current page and knows the lease boundaries.
package enum WorkSection: String, CaseIterable, Sendable {
  case tasks = "Tasks", decisions = "Decisions", evidence = "Evidence"

  package static func available(_ capabilities: Set<String>) -> [Self] {
    allCases.filter { capabilities.contains($0 == .evidence ? "evidence" : "runs.board") }
  }
}

package struct WorkPage: Decodable, Sendable {
  package struct Item: Decodable, Identifiable, Sendable {
    package struct Outcome: Decodable, Identifiable, Sendable {
      package let id, state: String
      package let revision: Int
      package let blockers: [String]
      package let submission: String?
    }
    package struct Decisions: Decodable, Sendable {
      package let count: Int
      package let oldestAt: Double?
    }
    package var id: String { taskId }
    package let taskId, title, status, owner: String
    package let holder: String?
    package let next, blockedBy: [String]
    package let outcomes: [Outcome]
    package let decisions: Decisions?
  }
  package let tasks: [Item]
  package let cursor: Int
  package let more: Bool
}

package struct EvidencePage: Decodable, Sendable {
  package struct Record: Decodable, Identifiable, Sendable {
    package var id: String { evidenceId }
    package let evidenceId, summary, origin, outcome: String
    package let cause, vfyId, excerpt: String?
    package var result: String {
      if origin == "agent" { return "Exhibit" }
      switch outcome {
      case "pass": return "Passed"
      case "fail": return "Failed"
      case "not_run": return "Not run"
      case "inconclusive": return "Inconclusive"
      default: return "Unknown"
      }
    }
  }
  package let records: [Record]
  package let next: String?
}

package protocol WorkFetching: Sendable {
  func work(runId: String, since: Int, decisions: Bool) async throws -> WorkPage
  func evidence(runId: String, cursor: String?) async throws -> EvidencePage
}

extension CapcomdStore {
  package var workSource: (any WorkFetching)? { detail as? any WorkFetching }
}
