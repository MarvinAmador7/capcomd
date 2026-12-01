#if canImport(SwiftUI) && os(macOS)
import AppKit
import SwiftUI
import Observation
import Sparkle

// SPIKE (spike/sparkle-updater, not for merge): the in-app updater on Sparkle 2, with a quiet custom UI instead of
// Sparkle's standard dialogs. A scheduled check (about once a day) downloads and extracts an update silently, then
// the window shows a "Restart to update" pill and the app menu a "Restart to Update" item; nothing else interrupts.
// "Check for Updates…" runs the same flow on demand (still no dialogs: its outcome is the pill, or a short notice).
// "Get Beta Updates" adds the beta channel (allowedChannels).
//
// It starts only in a bundle that names a feed (SUFeedURL in Info.plist), so `swift run` builds never check.

@Observable @MainActor
final class AppUpdater: NSObject {
  enum Phase: Equatable {
    case idle
    case checking
    case downloading(Double?)
    case extracting
    /// Downloaded and extracted: restarting installs it (`version` is the new display version).
    case ready(version: String)
    case installing
    case upToDate
    case failed(String)
  }

  static let shared = AppUpdater()
  nonisolated static let betaKey = "capcomd.updates.beta"

  private(set) var phase: Phase = .idle { didSet { SpikeLog.state("phase \(phase)") } }
  /// Whether the updater runs at all (a bundle with a feed).
  private(set) var enabled = false
  var canCheck: Bool { enabled && (updater?.canCheckForUpdates ?? false) }
  var betaUpdates: Bool = UserDefaults.standard.bool(forKey: AppUpdater.betaKey) {
    didSet {
      UserDefaults.standard.set(betaUpdates, forKey: Self.betaKey)
      SpikeLog.write("beta updates \(betaUpdates ? "on" : "off")")
    }
  }

  @ObservationIgnored private var updater: SPUUpdater?
  @ObservationIgnored private var driver: QuietUserDriver?
  /// The silent path's handler (updater(_:willInstallUpdateOnQuit:immediateInstallationBlock:)), or the user driver's
  /// reply at "ready to install": either installs now and relaunches.
  @ObservationIgnored private var installNow: (() -> Void)?

  func start() {
    guard updater == nil, Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil else { return }
    let d = QuietUserDriver(owner: self)
    let u = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: d, delegate: self)
    do {
      try u.start()
      driver = d; updater = u; enabled = true
      SpikeLog.write("updater started: automaticChecks=\(u.automaticallyChecksForUpdates) automaticDownloads=\(u.automaticallyDownloadsUpdates) interval=\(u.updateCheckInterval) feed=\(u.feedURL?.absoluteString ?? "-") beta=\(betaUpdates)")
    } catch {
      SpikeLog.write("updater failed to start: \(error.localizedDescription)")
      phase = .failed(error.localizedDescription)
    }
  }

  /// Check for Updates…: user initiated, through the quiet driver.
  func checkForUpdates() { updater?.checkForUpdates() }
  /// What the daily schedule runs (no UI until an update is ready).
  func checkInBackground() { updater?.checkForUpdatesInBackground() }
  /// The pill: install the downloaded update and relaunch.
  func restartToUpdate() {
    guard let f = installNow else { SpikeLog.write("restart asked with nothing ready"); return }
    installNow = nil
    phase = .installing
    SpikeLog.write("restart to update")
    f()
  }

  fileprivate func set(_ p: Phase) { phase = p }
  fileprivate func ready(_ version: String, _ install: @escaping () -> Void) {
    installNow = install
    phase = .ready(version: version)
  }
}

extension AppUpdater: SPUUpdaterDelegate {
  nonisolated func allowedChannels(for updater: SPUUpdater) -> Set<String> {
    let beta = UserDefaults.standard.bool(forKey: AppUpdater.betaKey)
    SpikeLog.write("allowedChannels -> \(beta ? "[beta]" : "[]")")
    return beta ? ["beta"] : []
  }

  nonisolated func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
    SpikeLog.write("found \(item.displayVersionString) (\(item.versionString)) channel=\(item.channel ?? "default")")
  }

  nonisolated func updaterDidNotFindUpdate(_ updater: SPUUpdater, error: any Error) {
    SpikeLog.write("no update: \((error as NSError).localizedDescription)")
  }

  /// The silent path: a scheduled check downloaded and extracted the update; it would install when the app quits.
  /// Returning true holds it until the pill (or quit) installs it now.
  nonisolated func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock: @escaping () -> Void) -> Bool {
    let v = item.displayVersionString
    SpikeLog.write("ready on quit: \(v)")
    MainActor.assumeIsolated { AppUpdater.shared.ready(v, immediateInstallationBlock) }
    return true
  }

  nonisolated func updaterWillRelaunchApplication(_ updater: SPUUpdater) { SpikeLog.write("will relaunch") }

  nonisolated func updater(_ updater: SPUUpdater, didAbortWithError error: any Error) {
    SpikeLog.write("aborted: \((error as NSError).localizedDescription) \((error as NSError).userInfo[NSUnderlyingErrorKey] ?? "")")
  }

  nonisolated func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: (any Error)?) {
    SpikeLog.write("cycle finished (\(updateCheck.rawValue))\(error.map { ": \(($0 as NSError).localizedDescription)" } ?? "")")
  }
}

/// No windows: every state Sparkle reports becomes AppUpdater.phase, which the pill and the menu read.
@MainActor
final class QuietUserDriver: NSObject, SPUUserDriver {
  private unowned let owner: AppUpdater
  private var expected: UInt64 = 0, received: UInt64 = 0
  /// showReady(toInstallAndRelaunch:) doesn't say which update: the one showUpdateFound offered.
  private var offered = "the update"
  init(owner: AppUpdater) { self.owner = owner }

  func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
    // Info.plist's SUEnableAutomaticChecks answers this already; if asked, opt in to daily checks, no profile.
    SpikeLog.write("permission request")
    reply(SUUpdatePermissionResponse(automaticUpdateChecks: true, sendSystemProfile: false))
  }

  func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) { owner.set(.checking) }

  func showUpdateFound(with item: SUAppcastItem, state: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void) {
    SpikeLog.write("update found \(item.displayVersionString) stage=\(state.stage.rawValue) userInitiated=\(state.userInitiated)")
    offered = item.displayVersionString
    switch state.stage {
    case .notDownloaded, .downloaded:
      // Quiet: download (or extract) right away; the pill appears when it's ready.
      reply(.install)
    case .installing:
      // Already downloaded silently and waiting for quit: show the pill again.
      owner.ready(item.displayVersionString) { reply(.install) }
    @unknown default:
      reply(.dismiss)
    }
  }

  func showUpdateReleaseNotes(with downloadData: SPUDownloadData) {}
  func showUpdateReleaseNotesFailedToDownloadWithError(_ error: any Error) {}

  func showUpdateNotFoundWithError(_ error: any Error, acknowledgement: @escaping () -> Void) {
    owner.set(.upToDate); acknowledgement()
  }

  func showUpdaterError(_ error: any Error, acknowledgement: @escaping () -> Void) {
    let e = error as NSError
    SpikeLog.write("updater error: \(e.localizedDescription) \(e.userInfo[NSUnderlyingErrorKey] ?? "")")
    owner.set(.failed(e.localizedDescription)); acknowledgement()
  }

  func showDownloadInitiated(cancellation: @escaping () -> Void) { expected = 0; received = 0; owner.set(.downloading(nil)) }
  func showDownloadDidReceiveExpectedContentLength(_ expectedContentLength: UInt64) { expected = expectedContentLength }
  func showDownloadDidReceiveData(ofLength length: UInt64) {
    received += length
    if expected > 0 { owner.set(.downloading(min(1, Double(received) / Double(expected)))) }
  }
  func showDownloadDidStartExtractingUpdate() { owner.set(.extracting) }
  func showExtractionReceivedProgress(_ progress: Double) {}

  func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
    SpikeLog.write("ready to install and relaunch")
    owner.ready(offered) { reply(.install) }
  }

  func showInstallingUpdate(withApplicationTerminated applicationTerminated: Bool, retryTerminatingApplication: @escaping () -> Void) {
    SpikeLog.write("installing (terminated=\(applicationTerminated))")
    owner.set(.installing)
  }

  func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
    SpikeLog.write("installed, relaunched=\(relaunched)"); acknowledgement()
  }

  func showUpdateInFocus() {}

  func dismissUpdateInstallation() {
    SpikeLog.write("dismiss update installation")
    switch owner.phase {
    case .ready, .failed, .upToDate: break   // the pill or the notice stays
    default: owner.set(.idle)
    }
  }
}

/// The pill over the window's top edge: only while there's something to say.
struct UpdatePill: View {
  let updater: AppUpdater
  var body: some View {
    Group {
      switch updater.phase {
      case .ready:
        Button { updater.restartToUpdate() } label: {
          Label("Restart to update", systemImage: "arrow.clockwise.circle.fill")
        }
        .buttonStyle(.borderedProminent).controlSize(.small).clipShape(Capsule())
      case .downloading(let p):
        ProgressView(value: p ?? 0) { Text("Downloading update…").font(.caption) }.frame(width: 160)
      case .upToDate:
        Text("capcomd is up to date").font(.caption).padding(6).background(.regularMaterial, in: Capsule())
      case .failed(let m):
        Text("Update failed: \(m)").font(.caption).lineLimit(1).padding(6).background(.regularMaterial, in: Capsule())
      default:
        EmptyView()
      }
    }
    .padding(.top, 6).padding(.trailing, 12)
  }
}

/// App menu: Check for Updates…, Restart to Update (while one is ready), Get Beta Updates.
struct UpdateCommands: Commands {
  let updater: AppUpdater
  var body: some Commands {
    CommandGroup(after: .appInfo) {
      Button("Check for Updates…") { updater.checkForUpdates() }.disabled(!updater.canCheck)
      if case .ready(let v) = updater.phase {
        Button("Restart to Update (\(v))") { updater.restartToUpdate() }
      }
      Toggle("Get Beta Updates", isOn: Binding(get: { updater.betaUpdates }, set: { updater.betaUpdates = $0 }))
    }
  }
}

// MARK: - Spike-only: isolation guard, log, and a shell control

/// Test copies (bundle id ending in .sparkle-spike) must never reach the owner's engine: they need CAPCOMD_HOME (set
/// by Info.plist's LSEnvironment) somewhere other than ~/.capcomd, or they exit before doing anything.
enum SpikeGuard {
  static var isSpike: Bool { Bundle.main.bundleIdentifier?.hasSuffix(".sparkle-spike") == true }
  static func check() {
    guard isSpike else { return }
    let env = ProcessInfo.processInfo.environment
    let home = env["CAPCOMD_HOME"] ?? ""
    let real = (NSHomeDirectory() as NSString).appendingPathComponent(".capcomd")
    guard !home.isEmpty, (home as NSString).standardizingPath != real, env["CAPCOMD_CLI"] != nil, env["CAPCOMD_TOKEN"] != nil else {
      NSLog("sparkle-spike: refusing to run without an isolated CAPCOMD_HOME/CAPCOMD_CLI/CAPCOMD_TOKEN")
      exit(3)
    }
    let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
    let b = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
    let q = (try? Bundle.main.bundleURL.resourceValues(forKeys: [.quarantinePropertiesKey]))?.quarantineProperties != nil
    SpikeLog.write("launched \(v) (\(b)) pid=\(getpid()) path=\(Bundle.main.bundlePath) quarantined=\(q) CAPCOMD_HOME=\(home)")
  }

  /// `post.swift <name>` posts these (DistributedNotificationCenter), so a shell can drive the menu items.
  @MainActor static func listen(_ u: AppUpdater) {
    guard isSpike else { return }
    let c = DistributedNotificationCenter.default()
    let actions: [String: @MainActor () -> Void] = [
      "check": { u.checkForUpdates() },
      "background": { u.checkInBackground() },
      "install": { u.restartToUpdate() },
      "beta-on": { u.betaUpdates = true },
      "beta-off": { u.betaUpdates = false },
      "quit": { NSApp.terminate(nil) },
    ]
    for (name, f) in actions {
      c.addObserver(forName: .init("dev.capcomd.sparkle-spike.\(name)"), object: nil, queue: .main) { _ in
        SpikeLog.write("control: \(name)")
        MainActor.assumeIsolated { f() }
      }
    }
  }
}

enum SpikeLog {
  private static let dir = ProcessInfo.processInfo.environment["CAPCOMD_HOME"]
  static func write(_ line: String) {
    guard SpikeGuard.isSpike, let dir else { return }
    let f = (dir as NSString).appendingPathComponent("updater.log")
    let s = "\(ISO8601DateFormatter().string(from: Date())) [\(getpid())] \(line)\n"
    if let h = FileHandle(forWritingAtPath: f) { h.seekToEndOfFile(); h.write(Data(s.utf8)); try? h.close() }
    else { FileManager.default.createFile(atPath: f, contents: Data(s.utf8)) }
  }
  static func state(_ line: String) {
    write(line)
    guard SpikeGuard.isSpike, let dir else { return }
    try? line.write(toFile: (dir as NSString).appendingPathComponent("updater-state.txt"), atomically: true, encoding: .utf8)
  }
}
#endif
