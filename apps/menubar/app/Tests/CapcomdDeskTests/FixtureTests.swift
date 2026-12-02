import XCTest
import CapcomdStore

/// The fixtures the desktop tests are built on (Support/Fixtures.swift): deterministic, parametric, and loaded into the
/// store as the daemon's events would be.
final class FixtureTests: XCTestCase {
  func testFixturesAreDeterministicAndLoad() async throws {
    let a = Fixtures.make("crew17")!, b = Fixtures.make("crew17")!
    XCTAssertEqual(a.events.map(\.envelope.id), b.events.map(\.envelope.id))
    XCTAssertEqual(a.threads.mapValues { $0.map(\.id) }, b.threads.mapValues { $0.map(\.id) })
    XCTAssertEqual(a.threads.mapValues { $0.map(\.text) }, b.threads.mapValues { $0.map(\.text) })
    XCTAssertEqual(a.agents[a.openRunId!]?.count, 17)
    XCTAssertEqual(a.asking[a.openRunId!]?.count, 1)
    await MainActor.run {
      let s = CapcomdStore(thread: FixtureThread(a))
      a.load(into: s)
      let decks = s.decks()
      XCTAssertEqual(decks.count, 3)
      XCTAssertEqual(decks[0].runId, a.openRunId)       // the open project is the oldest, with the ask
      XCTAssertEqual(decks[0].agentIds.count, 17)
      XCTAssertNotNil(decks[0].askingAgentId)
      let cols = s.reelColumns(runId: a.openRunId!)
      XCTAssertEqual(cols.map(\.agentId), a.agents[a.openRunId!])
      XCTAssertEqual(cols[0].kind.rawValue, "planner")
    }
  }

  func testFixturePagesServeTheWholeThreadAndLiveFramesAppend() async throws {
    var w = CachedFixtures.make("trio")!
    let t = FixtureThread(w)
    let agent = w.agents[w.openRunId!]![0]
    var after = 0, got = 0
    for _ in 0..<50 {
      let p = try await t.thread(runId: w.openRunId!, agentId: agent, after: after, limit: 100)
      got += p.items.count
      guard let n = p.next else { break }
      after = n
    }
    XCTAssertEqual(got, w.threads[agent]!.count)
    XCTAssertLessThanOrEqual(t.pagesServed, 2)
    let item = Fixtures.liveItem(world: &w, agentId: agent, text: "hello")
    let f = Fixtures.liveFrame(runId: w.openRunId!, item: item)
    let world = w, runId = w.openRunId!
    await MainActor.run {
      let s = CapcomdStore(thread: t)
      world.load(into: s)
      XCTAssertNil(s.books[agent])
      var seen: Set<ChangeKey> = []
      s.onChanges = { seen = $0 }
      s.receive(.event(f.envelope), scope: f.scope)
      XCTAssertEqual(s.books[agent]?.items.map(\.text), ["hello"])
      XCTAssertEqual(seen, [.run(runId), .agent(agent), .thread(agent)])   // narrowed: only that column re-renders
    }
  }

  /// crew17-long is crew17 with longer threads (the generator's item range, which testParametricFixturesVaryTheGenerator checks
  /// with `crew@items=`): building its 8,000-odd items here took most of this test's time and checked nothing crew17 doesn't.
  func testEveryFixtureBuildsAndMatchesItsSpec() {
    for spec in Fixtures.all where spec.name != "crew17-long" {
      let w = CachedFixtures.make(spec.name)!
      XCTAssertEqual(w.runIds.count, spec.projects, spec.name)
      XCTAssertEqual(w.agents[w.openRunId!]?.count, spec.openAgents, spec.name)
      for (_, items) in w.threads { XCTAssertTrue(spec.itemsPerThread.contains(items.count), spec.name) }
      if spec.needs == true {
        // Spread across projects: every ask is its own agent's (one column each), kinds mixed.
        XCTAssertEqual(w.askFrames.count, spec.asks, spec.name)
        XCTAssertEqual(Set(w.askFrames.map(\.agentId)).count, spec.asks, spec.name)
        XCTAssertEqual(Set(w.askFrames.map(\.runId)).count, min(spec.asks, spec.projects), spec.name)
        XCTAssertEqual(Set(w.askFrames.map(\.kind)), ["merge", "question", "limit"], spec.name)
      } else {
        XCTAssertEqual(w.asking[w.openRunId!]?.count, spec.asks, spec.name)
      }
    }
  }

  /// The needs fixtures in a store: one ask per column, oldest first, not in project order.
  @MainActor func testTheNeedsFixturesAskAcrossProjects() {
    for name in ["needs5", "needs20"] {
      let w = CachedFixtures.make(name)!
      let s = CapcomdStore()
      w.load(into: s)
      let asks = s.needsAsks()
      XCTAssertEqual(asks.count, w.spec.asks, name)
      XCTAssertEqual(asks.map(\.key), asks.map(\.key).sorted(), name)
      XCTAssertNotEqual(asks.map(\.runId), asks.map(\.runId).sorted(), name)
      XCTAssertTrue(asks.contains { $0.limit != nil }, name)
      XCTAssertTrue(asks.contains { $0.approval?.diff?.total == 3 }, name)
    }
  }

  func testParametricFixturesVaryTheGenerator() throws {
    let w = try XCTUnwrap(Fixtures.make("crew@agents=24,items=100"))
    XCTAssertEqual(w.agents[w.openRunId!]?.count, 24)
    XCTAssertTrue(w.threads.values.allSatisfy { (80...120).contains($0.count) })
    XCTAssertEqual(w.spec.name, "crew@agents=24,items=100")
    XCTAssertEqual(w.runIds.first, "run-crew-1")                          // ids from the family, not the parameters
    let r = try XCTUnwrap(Fixtures.make("crew@items=40-60,projects=2,asks=0"))
    XCTAssertEqual(r.runIds.count, 2); XCTAssertTrue(r.threads.values.allSatisfy { (40...60).contains($0.count) }); XCTAssertEqual(r.asking[r.openRunId!], [])
    // A named fixture with its own numbers is the same world: parameters change only what they say.
    let a = try XCTUnwrap(CachedFixtures.make("crew17")), b = try XCTUnwrap(Fixtures.make("crew17@agents=17"))
    XCTAssertEqual(a.events.map(\.envelope.id), b.events.map(\.envelope.id))
    XCTAssertEqual(a.threads.mapValues { $0.map(\.text) }, b.threads.mapValues { $0.map(\.text) })
    XCTAssertNotEqual(Fixtures.make("crew@seed=3")!.threads.mapValues { $0.map(\.text) }, Fixtures.make("crew")!.threads.mapValues { $0.map(\.text) })
    // Few agents, many asks: no more asks than workers.
    XCTAssertEqual(Fixtures.make("crew@agents=2,asks=5")!.asking.values.map(\.count).max(), 1)
    for bad in ["crew@agents=0", "crew@agents=500", "crew@colour=red", "crew@items=60-40", "nope@agents=3"] {
      XCTAssertNil(Fixtures.make(bad), bad); XCTAssertNotNil(Fixtures.problem(bad), bad)
    }
    XCTAssertNil(Fixtures.problem("crew@agents=64"))
    XCTAssertEqual(Fixtures.all.first { $0.name == "crew" }?.parametric?["agents"], [1, 128])
  }
}
