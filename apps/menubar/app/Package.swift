// swift-tools-version:6.2
import PackageDescription
let package = Package(
  name: "CapcomdApp",
  platforms: [.macOS(.v26)],
  products: [
    .library(name: "CapcomdStore", targets: ["CapcomdStore"]),
    .library(name: "CapcomdThread", targets: ["CapcomdThread"]),
    // The capcomd app: the window and the menu bar item in one Dock app (apps/menubar/scripts/build-app.sh bundles it).
    .executable(name: "CapcomdApp", targets: ["CapcomdApp"]),
  ],
  dependencies: [.package(path: "../client")],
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
    // The desktop window (design/desktop) as a library: its model, reel and title bar. macOS only (an empty module on Linux).
    // CapcomdOnboarding: Home's mark is the onboarding bot's head.
    .target(name: "CapcomdDesk", dependencies: ["CapcomdStore", "CapcomdLive", "CapcomdThread", "CapcomdBot", "CapcomdUI", "CapcomdOnboarding", .product(name: "CapcomdClient", package: "client")]),
    // The Settings window (design/desktop/settings) as a library: its model, pages, section icons, the Dock icon and the
    // menu bar mark choices. macOS only (an empty module on Linux).
    .target(name: "CapcomdSettings", dependencies: ["CapcomdStore", "CapcomdUI", "CapcomdBot", "CapcomdDesk", "CapcomdLive"]),
    // The app: the window (CapcomdDesk) with the menu bar item and its panel, and Settings, in one Dock app. Every view
    // is behind `#if canImport(SwiftUI)`; on Linux this builds to a stub.
    // Fonts/: the onboarding's League Spartan, Figtree and Geist Mono (SIL OFL 1.1, each with its license).
    .executableTarget(name: "CapcomdApp", dependencies: ["CapcomdDesk", "CapcomdSettings", "CapcomdStore", "CapcomdLive", "CapcomdThread", "CapcomdBot", "CapcomdUI", "CapcomdOnboarding"],
                      resources: [.copy("Fonts")]),
    .testTarget(name: "CapcomdStoreTests", dependencies: ["CapcomdStore", "CapcomdLive", .product(name: "CapcomdClient", package: "client")],
                resources: [.copy("Fixtures")]),
    // Decodes packages/agent-thread/fixtures/golden (shared with the daemon's own tests) in place.
    .testTarget(name: "CapcomdThreadTests", dependencies: ["CapcomdThread"]),
    // Checks the port against packages/bot-avatar/fixtures (golden bots and the catalog), read in place.
    .testTarget(name: "CapcomdBotTests", dependencies: ["CapcomdBot"]),
    // Checks the port against design/onboarding/onboarding.dc.html (its rows, read in place) and Fixtures/prototype.json
    // (the prototype's own script, run by scripts/gen-onboarding-golden.ts).
    .testTarget(name: "CapcomdOnboardingTests", dependencies: ["CapcomdOnboarding"], exclude: ["Fixtures"]),
    // The desktop window's models, panes and sidebar, driven on generated worlds (Support/Fixtures.swift), no daemon.
    .testTarget(name: "CapcomdDeskTests", dependencies: ["CapcomdStore", "CapcomdThread", "CapcomdBot", "CapcomdDesk", "CapcomdSettings"]),
  ],
  // The sources are written for Swift 5 language mode; tools version 6 would default to Swift 6.
  swiftLanguageModes: [.v5])
