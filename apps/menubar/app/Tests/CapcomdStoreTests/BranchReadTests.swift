import XCTest
import Foundation
@testable import CapcomdStore

/// The setup screen's branch read always ends (the owner's 2026-12-04 report: the base chip spun for good): a daemon that
/// can't be asked yet is "couldn't ask yet" and is tried again, a capcomd that genuinely lacks goal branches is
/// "unsupported", and nothing reads past the cap. `FakeGoals` is GoalBranchTests.swift's.
@MainActor
final class BranchReadTests: XCTestCase {
  /// A daemon whose health reads fail `failures` times (it was starting, or busy), then answer with `caps`.
  final class FlakyDaemon: DaemonInfoFetching, @unchecked Sendable {
    var failures: Int
    var caps: Set<String>
    var healthCalls = 0
    struct Down: Error {}
    init(failures: Int, caps: Set<String>) { self.failures = failures; self.caps = caps }
    func capabilities() async throws -> Set<String> { caps }
    func skills() async throws -> [SkillInfo] { [] }
    func health() async throws -> DaemonHealth {
      healthCalls += 1
      if failures > 0 { failures -= 1; throw Down() }
      return DaemonHealth(version: "0.15.0", capabilities: caps)
    }
  }

  func store(_ d: FlakyDaemon, goals: FakeGoals = FakeGoals()) -> CapcomdStore {
    let s = CapcomdStore(daemonInfo: d, goals: goals)
    s.branchRetryDelays = [.milliseconds(5), .milliseconds(5), .milliseconds(5)]
    s.branchesCap = .seconds(5)
    return s
  }

  /// The daemon is still starting when the picker first asks: the read tries again and gets the branches.
  func testAHealthReadThatFailsAtFirstIsRetried() async {
    let d = FlakyDaemon(failures: 2, caps: [Capability.runsGoalBranch])
    let f = FakeGoals()
    let s = store(d, goals: f)
    let r = await s.loadProjectBranches(path: "/src/app")
    XCTAssertEqual(r?.value?.suggestedBase, "develop")
    XCTAssertEqual(d.healthCalls, 3)
    XCTAssertEqual(f.branchQueries.count, 1)
    XCTAssertEqual(s.projectBranches?.value?.defaultBranch, "develop")
  }

  /// The daemon never answers: after the retries the outcome is a failure the person can retry, never "unsupported" and
  /// never still reading; asking again once it is back works.
  func testAHealthReadThatAlwaysFailsEndsAsACouldntReadWithARetry() async {
    let d = FlakyDaemon(failures: .max, caps: [Capability.runsGoalBranch])
    let s = store(d)
    let r = await s.loadProjectBranches(path: "/src/app")
    XCTAssertEqual(r, .unavailable(.failed(CapcomdStore.branchesCouldntRead)))
    XCTAssertEqual(d.healthCalls, 4)                     // the first try and three retries
    var setup = GoalBranchSetup(); setup.open(path: "/src/app")
    setup.receive(r!, for: setup.query!)
    XCTAssertFalse(setup.awaitingFirstAnswer); XCTAssertTrue(setup.canRetry); XCTAssertEqual(setup.failure, "Couldn't read the branches. Try again.")
    XCTAssertEqual(setup.baseTitle, "Couldn't read the branches"); XCTAssertTrue(setup.canStart)
    d.failures = 0                                       // the daemon is back; Try again
    setup.retry(); XCTAssertTrue(setup.awaitingFirstAnswer)
    let again = await s.loadProjectBranches(path: "/src/app")
    setup.receive(again!, for: setup.query!)
    XCTAssertEqual(setup.base, "develop"); XCTAssertNil(setup.failure); XCTAssertFalse(setup.canRetry)
  }

  /// Capabilities that were read and lack `runs.goal_branch` are the one genuine "unsupported": it says so, with no retry.
  func testCapabilitiesThatLackGoalBranchAreUnsupportedAndSayWhatToDo() async {
    let d = FlakyDaemon(failures: 0, caps: [Capability.runsOptions])
    let s = store(d)
    let r = await s.loadProjectBranches(path: "/src/app")
    XCTAssertEqual(r, .unavailable(.unsupported))
    XCTAssertEqual(d.healthCalls, 1)                     // no retry for an answer
    var setup = GoalBranchSetup(); setup.open(path: "/src/app")
    setup.receive(r!, for: setup.query!)
    XCTAssertFalse(setup.awaitingFirstAnswer); XCTAssertFalse(setup.canRetry)
    XCTAssertEqual(setup.failure, GoalBranchSetup.needsUpdate); XCTAssertEqual(setup.baseTitle, "Can't list branches"); XCTAssertTrue(setup.canStart)
  }

  /// The read that hangs ends at the cap, with the same retryable failure.
  func testAReadThatNeverAnswersEndsAtTheCap() async {
    final class Hangs: GoalBranchActing, @unchecked Sendable {
      func goal(runId: String) async throws -> GoalView { throw GoalActionRefused("no") }
      func openPullRequest(runId: String, stopped: Bool, idempotencyKey: String) async throws -> GoalPullRequestResult { throw GoalActionRefused("no") }
      func keepBranch(runId: String, idempotencyKey: String) async throws {}
      func projectBranches(path: String, goal: String?, goalBranch: String?, base: String?) async throws -> ProjectBranches {
        try await Task.sleep(for: .seconds(60)); throw GoalActionRefused("late")
      }
    }
    let s = CapcomdStore(goals: Hangs()); s.capabilities = [Capability.runsGoalBranch]
    s.branchesCap = .milliseconds(100)
    let r = await s.loadProjectBranches(path: "/src/app")
    XCTAssertEqual(r, .unavailable(.failed(CapcomdStore.branchesCouldntRead)))
  }

  /// The daemon's own "no" (422) is its sentence, not a retry loop; a token it rejects is flagged.
  func testARefusalIsShownAsItIsAndNotRetried() async {
    final class Refuses: GoalBranchActing, @unchecked Sendable {
      var calls = 0
      func goal(runId: String) async throws -> GoalView { throw GoalActionRefused("no") }
      func openPullRequest(runId: String, stopped: Bool, idempotencyKey: String) async throws -> GoalPullRequestResult { throw GoalActionRefused("no") }
      func keepBranch(runId: String, idempotencyKey: String) async throws {}
      func projectBranches(path: String, goal: String?, goalBranch: String?, base: String?) async throws -> ProjectBranches { calls += 1; throw GoalActionRefused("That isn't a folder.") }
    }
    let g = Refuses()
    let s = CapcomdStore(goals: g); s.capabilities = [Capability.runsGoalBranch]
    let r = await s.loadProjectBranches(path: "/nope")
    XCTAssertEqual(r, .unavailable(.failed("That isn't a folder."))); XCTAssertEqual(g.calls, 1)
  }

  /// The first reads failed while the daemon was busy and the link never went down: when it says it is up, what the daemon
  /// can do is read again (the branch row, the drivers and Local/Cloud all depend on it).
  func testALinkThatComesUpWithNoCapabilitiesReadsThem() async {
    let d = FlakyDaemon(failures: 0, caps: [Capability.runsGoalBranch])
    let s = CapcomdStore(daemonInfo: d)
    s.receive(.link(up: true), scope: "daemon")
    for _ in 0..<200 where s.capabilities.isEmpty { try? await Task.sleep(for: .milliseconds(5)) }
    XCTAssertEqual(s.capabilities, [Capability.runsGoalBranch])
    XCTAssertTrue(s.goalBranchSupported)
  }

  /// A newer question supersedes a read that was waiting to retry: the older one returns nil.
  func testASupersededReadReturnsNil() async {
    let d = FlakyDaemon(failures: .max, caps: [Capability.runsGoalBranch])
    let s = store(d)
    s.branchRetryDelays = [.milliseconds(80), .milliseconds(80)]
    async let old = s.loadProjectBranches(path: "/src/a")
    try? await Task.sleep(for: .milliseconds(20))
    s.branchesAsked = "newer"                            // another question took over
    let r = await old
    XCTAssertNil(r)
  }
}

/// GoalBranchSetup's states: reading, answered, couldn't read, unsupported, retry (GoalUITests.swift has the rest).
final class GoalSetupReadingTests: XCTestCase {
  func testNothingToAskIsNotReading() {
    var s = GoalBranchSetup()
    XCTAssertFalse(s.awaitingFirstAnswer)                // no checkout: no spinner
    XCTAssertTrue(s.canStart)                            // and Start is left to the daemon
    s.open(path: "/src/app")
    XCTAssertTrue(s.awaitingFirstAnswer); XCTAssertFalse(s.canStart); XCTAssertEqual(s.baseTitle, "Pick a branch")
  }

  func testEveryOutcomeEndsTheReadingAndAPickedBaseSurvivesIt() {
    var s = GoalBranchSetup(); s.open(path: "/src/app"); s.pickBase("release")
    let q = s.query!
    s.receive(.unavailable(.failed("Couldn't read the branches. Try again.")), for: q)
    XCTAssertFalse(s.awaitingFirstAnswer); XCTAssertTrue(s.canRetry); XCTAssertEqual(s.base, "release"); XCTAssertEqual(s.baseTitle, "release")
    XCTAssertEqual(s.branches, ["release"])
    s.receive(.unavailable(.unsupported), for: q)
    XCTAssertFalse(s.awaitingFirstAnswer); XCTAssertFalse(s.canRetry); XCTAssertEqual(s.note?.text, GoalBranchSetup.needsUpdate); XCTAssertEqual(s.base, "release")
    s.retry(); XCTAssertNil(s.failure); XCTAssertTrue(s.awaitingFirstAnswer)
    XCTAssertEqual(s.pickedBase, "release")
  }
}
