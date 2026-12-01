// swift-tools-version:5.9
import PackageDescription
let package = Package(
  name: "CapcomdApp",
  platforms: [.macOS(.v14)],
  products: [
    .library(name: "CapcomdStore", targets: ["CapcomdStore"]),
    .library(name: "CapcomdThread", targets: ["CapcomdThread"]),
    // The capcomd app: the window and the menu bar item in one Dock app (apps/menubar/scripts/build-app.sh bundles it).
    .executable(name: "CapcomdApp", targets: ["CapcomdApp"]),
    // The desktop window's performance and debugging harness, for coding agents (DESKBENCH.md).
    .executable(name: "CapcomdDeskBench", targets: ["CapcomdDeskBench"]),
  ],
  // PerfLoop (github.com/MarvinAmador7/perfloop): the performance loop's probe library (runtime knobs), linked by the
  // desktop window itself, and PerfLoopHost, the in-app bench library deskbench is built on. Pinned to a commit until
  // PerfLoop tags releases.
  // Sparkle (spike/sparkle-updater, not for merge): the in-app updater, a binary XCFramework, macOS only.
  dependencies: [.package(path: "../client"), .package(url: "https://github.com/MarvinAmador7/perfloop", revision: "305bd63660d5378909fff9e55f3888a5bf2884f1"),
                 .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.10.1")],
  targets: [
    // Thread items (format blocks/1): decoding, merge by id/rev, link and code presentation. Foundation only.
    .target(name: "CapcomdThread"),
    // Pixel bot avatars and the menu bar mark: a port of packages/bot-avatar (its catalog embedded). Foundation only.
    .target(name: "CapcomdBot"),
    // The first-run onboarding's pure parts (design/onboarding): its bot sprite, the intro's keyframes and seeded pour,
    // the flow and when it shows, the repository scan. Foundation only; the window is in CapcomdApp.
    .target(name: "CapcomdOnboarding"),
    // Platform-neutral state store: no Foundation networking, no SwiftUI. Fully tested on Linux.
    .target(name: "CapcomdStore", dependencies: ["CapcomdThread"]),
    // Glue to the CapcomdClient transport: SSE subscriptions per scope and the HTTP approval decider.
    .target(name: "CapcomdLive", dependencies: ["CapcomdStore", "CapcomdThread", .product(name: "CapcomdClient", package: "client")]),
    // SwiftUI pieces the window and the menu bar draw with (the theme, bots, provider marks, the thread renderer) and the
    // session they share (the token, pairing, starting the daemon). macOS only (an empty module on Linux); declarations
    // other targets use are `package`.
    .target(name: "CapcomdUI", dependencies: ["CapcomdStore", "CapcomdThread", "CapcomdBot", "CapcomdLive", .product(name: "CapcomdClient", package: "client")]),
    // The desktop window (design/desktop) as a library: its model, reel and title bar, so the app and the bench both
    // host the same views. macOS only (an empty module on Linux).
    // CapcomdOnboarding: Home's mark is the onboarding bot's head.
    .target(name: "CapcomdDesk", dependencies: ["CapcomdStore", "CapcomdLive", "CapcomdThread", "CapcomdBot", "CapcomdUI", "CapcomdOnboarding", .product(name: "CapcomdClient", package: "client"),
                                                .product(name: "PerfLoopProbe", package: "perfloop")]),
    // The Settings window (design/desktop/settings) as a library: its model, pages, section icons, the Dock icon and the
    // menu bar mark choices, so the app and the bench host the same views. macOS only (an empty module on Linux).
    .target(name: "CapcomdSettings", dependencies: ["CapcomdStore", "CapcomdUI", "CapcomdBot", "CapcomdDesk", "CapcomdLive"]),
    // The app: the window (CapcomdDesk) with the menu bar item and its panel, and Settings, in one Dock app. Every view
    // is behind `#if canImport(SwiftUI)`; on Linux this builds to a stub.
    // Fonts/: the onboarding's League Spartan, Figtree and Geist Mono (SIL OFL 1.1, each with its license).
    .executableTarget(name: "CapcomdApp", dependencies: ["CapcomdDesk", "CapcomdSettings", "CapcomdStore", "CapcomdLive", "CapcomdThread", "CapcomdBot", "CapcomdUI", "CapcomdOnboarding",
                                                         .product(name: "Sparkle", package: "Sparkle", condition: .when(platforms: [.macOS]))],
                      resources: [.copy("Fonts")]),
    // The bench's parts that need no window: fixtures (generated and captured), the scenarios, guards and probes as
    // PerfLoopHost registers them (BenchCatalog), tested without a window. PerfLoopKit: the trace environment's
    // allowlist (TraceEnv), the same one `perfloop profile` uses.
    .target(name: "DeskBenchKit", dependencies: ["CapcomdStore", "CapcomdThread", .product(name: "PerfLoopProbe", package: "perfloop"),
                                                 .product(name: "PerfLoopKit", package: "perfloop"), .product(name: "PerfLoopHost", package: "perfloop")]),
    // The bench: hosts the desktop window in-process against fixture data and measures it, a PerfLoopHost bench
    // (DESKBENCH.md). PerfLoopStamp embeds the commit, dirty flag and build time, so a copied binary still says what it
    // was built from.
    .executableTarget(name: "CapcomdDeskBench", dependencies: ["DeskBenchKit", "CapcomdDesk", "CapcomdSettings", "CapcomdStore", "CapcomdThread", "CapcomdBot", "CapcomdUI",
                                                              .product(name: "PerfLoopProbe", package: "perfloop"), .product(name: "PerfLoopHost", package: "perfloop"),
                                                              .product(name: "PerfLoopKit", package: "perfloop"), .product(name: "CapcomdClient", package: "client")],
                      plugins: [.plugin(name: "PerfLoopStamp", package: "perfloop")]),
    .testTarget(name: "CapcomdStoreTests", dependencies: ["CapcomdStore", "CapcomdLive", .product(name: "CapcomdClient", package: "client")],
                resources: [.copy("Fixtures")]),
    // Decodes packages/agent-thread/fixtures/golden (shared with the daemon's own tests) in place.
    .testTarget(name: "CapcomdThreadTests", dependencies: ["CapcomdThread"]),
    // Checks the port against packages/bot-avatar/fixtures (golden bots and the catalog), read in place.
    .testTarget(name: "CapcomdBotTests", dependencies: ["CapcomdBot"]),
    // Checks the port against design/onboarding/onboarding.dc.html (its rows, read in place) and Fixtures/prototype.json
    // (the prototype's own script, run by scripts/gen-onboarding-golden.ts).
    .testTarget(name: "CapcomdOnboardingTests", dependencies: ["CapcomdOnboarding"], exclude: ["Fixtures"]),
    // CapcomdDesk for its knobs' defaults (no window is made).
    // PerfLoopKit and PerfLoopHost: the manifest read back the way the runner reads it.
    .testTarget(name: "DeskBenchKitTests", dependencies: ["DeskBenchKit", "CapcomdStore", "CapcomdDesk", "CapcomdSettings", .product(name: "PerfLoopProbe", package: "perfloop"),
                                                          .product(name: "PerfLoopKit", package: "perfloop"), .product(name: "PerfLoopHost", package: "perfloop")]),
  ])
