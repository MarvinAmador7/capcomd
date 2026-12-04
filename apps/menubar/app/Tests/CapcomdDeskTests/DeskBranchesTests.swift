import XCTest
@testable import CapcomdStore
#if canImport(SwiftUI) && os(macOS)
@testable import CapcomdDesk
#endif

/// The new project column's base chip: it must never be left reading (the owner's 2026-12-04 report: remove the selected
/// folder, pick it again, and the chip spins forever).
final class DeskBranchesTests: XCTestCase {
  #if canImport(SwiftUI) && os(macOS)
  final class Goals: GoalBranchActing, @unchecked Sendable {
    var asked: [String] = []
    func goal(runId: String) async throws -> GoalView { throw GoalActionRefused("no goal") }
    func openPullRequest(runId: String, stopped: Bool, idempotencyKey: String) async throws -> GoalPullRequestResult { throw GoalActionRefused("no") }
    func keepBranch(runId: String, idempotencyKey: String) async throws {}
    func projectBranches(path: String, goal: String?, goalBranch: String?, base: String?) async throws -> ProjectBranches {
      asked.append(path)
      return ProjectBranches(path: path, root: path, source: "github", defaultBranch: "main", branches: ["main", "dev"], suggestedBase: "main")
    }
  }

  @MainActor func until(_ what: @escaping () -> Bool) async throws {
    var n = 0
    while !what() && n < 400 { n += 1; try await Task.sleep(for: .milliseconds(5)) }
  }

  /// Open with a folder, read its branches, remove the folder (the chip's ×), pick the same folder again: the branches are
  /// asked for again (the reset setup has no answer, and the old question must not stand in for the new one).
  @MainActor func testTheSameFolderPickedAgainAsksAgain() async throws {
    let goals = Goals()
    let s = CapcomdStore(goals: goals); s.capabilities = [Capability.runsGoalBranch]; s.prefs.startRepo = "/src/app"
    let m = DeskModel(store: s); m.chooseFolder = { nil }
    m.openNewProject()
    let np = try XCTUnwrap(m.newProject)
    try await until { np.form.goalSetup.base != nil }
    XCTAssertEqual(np.form.goalSetup.base, "main"); XCTAssertEqual(goals.asked, ["/src/app"])

    m.useDefaultProject()                                     // the folder chip's ×
    XCTAssertNil(np.form.goalSetup.path)
    await m.pickFolder("/src/app")                            // the same folder again
    try await until { np.form.goalSetup.base != nil }
    XCTAssertEqual(np.form.goalSetup.base, "main", "the branches are read again")
    XCTAssertFalse(np.form.goalSetup.awaitingFirstAnswer)
    XCTAssertEqual(goals.asked, ["/src/app", "/src/app"])
  }

  /// The daemon was still starting when Home opened (no capabilities, so no branch row); when they arrive the row's question
  /// is asked at once, not at the next keystroke.
  @MainActor func testCapabilitiesThatArriveLateAskForTheBranches() async throws {
    let goals = Goals()
    let s = CapcomdStore(goals: goals); s.prefs.startRepo = "/src/app"
    let m = DeskModel(store: s); m.chooseFolder = { nil }
    m.openNewProject()
    let np = try XCTUnwrap(m.newProject)
    XCTAssertFalse(m.newProjectBranches); XCTAssertFalse(np.form.goalSetup.awaitingFirstAnswer)
    s.capabilities = [Capability.runsGoalBranch]
    m.apply([.all])
    XCTAssertTrue(np.form.goalSetup.awaitingFirstAnswer)
    try await until { np.form.goalSetup.base != nil }
    XCTAssertEqual(np.form.goalSetup.base, "main"); XCTAssertEqual(goals.asked, ["/src/app"])
  }
  #endif
}
