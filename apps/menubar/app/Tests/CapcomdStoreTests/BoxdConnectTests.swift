import XCTest
@testable import CapcomdStore

/// Connect boxd (design: ConnectBoxd.dc.html): the daemon's states and what the card shows for each, when the card polls,
/// what reaching `connected` does for a composer that sent the person to Settings, and how a refusal reads.
final class BoxdConnectCardTests: XCTestCase {
  private func flow(_ s: BoxdConnectState?, _ edit: (inout BoxdFlow) -> Void = { _ in }) -> BoxdFlow {
    var f = BoxdFlow(); f.state = s; edit(&f); return f
  }
  private func titles(_ cs: [BoxdCard.Control]) -> [String] { cs.map(\.title) }
  private let org = BoxdOrg(id: "org_acme", name: "Acme")

  func testTheWireDecodesEveryState() {
    func state(_ json: String) -> BoxdConnectState? { BoxdConnectWireDecoding.state(Data(json.utf8)) }
    XCTAssertEqual(state(#"{"state":"idle","cli":{"installed":true,"loggedIn":false}}"#), .idle(cliInstalled: true, loggedIn: false))
    XCTAssertEqual(state(#"{"state":"idle"}"#), .idle(cliInstalled: nil, loggedIn: nil))
    XCTAssertEqual(state(#"{"state":"needs-install"}"#), .needsInstall)
    XCTAssertEqual(state(#"{"state":"installing"}"#), .installing)
    XCTAssertEqual(state(#"{"state":"waiting-for-signin","signinUrl":"https://app.boxd.sh/?session=s"}"#), .waitingForSignIn(url: "https://app.boxd.sh/?session=s"))
    XCTAssertEqual(state(#"{"state":"waiting-for-signin"}"#), .waitingForSignIn(url: nil))
    XCTAssertEqual(state(#"{"state":"choose-org","orgs":[{"id":"org_acme","name":"Acme"}]}"#), .chooseOrg([org]))
    XCTAssertEqual(state(#"{"state":"making-key","keyName":"capcomd-mbp","org":"Acme"}"#), .makingKey(keyName: "capcomd-mbp", org: "Acme"))
    XCTAssertEqual(state(#"{"state":"connected","user":"marvin","org":"Acme","keyName":"capcomd-mbp","storedIn":"keychain"}"#),
                   .connected(BoxdConnection(user: "marvin", org: "Acme", keyName: "capcomd-mbp", storedIn: .keychain)))
    XCTAssertEqual(state(#"{"state":"failed","reason":"No network","step":"install"}"#), .failed(reason: "No network", step: "install"))
    // A failure without a sentence still says something; a state the app doesn't know is idle; a body that isn't one is nil.
    XCTAssertEqual(state(#"{"state":"failed"}"#), .failed(reason: "capcomd couldn't connect boxd.", step: nil))
    XCTAssertEqual(state(#"{"state":"hovering"}"#), .idle(cliInstalled: nil, loggedIn: nil))
    XCTAssertNil(state(#"{"nope":1}"#)); XCTAssertNil(state("<html>"))
    // A key pasted by hand: the daemon sends nulls for who, which org and the key's name.
    XCTAssertEqual(state(#"{"state":"connected","user":null,"org":null,"keyName":null,"storedIn":"keychain"}"#), .connected(BoxdConnection(storedIn: .keychain)))
    // A key home the app doesn't know is left out, not guessed.
    XCTAssertEqual(state(#"{"state":"connected","storedIn":"vault"}"#), .connected(BoxdConnection()))
  }

  func testNotConnectedIsOneButtonAndALink() {                                  // board 1
    let c = flow(.idle(cliInstalled: nil, loggedIn: nil)).card
    XCTAssertEqual(c.stage, .notConnected)
    XCTAssertEqual(c.title, "boxd"); XCTAssertEqual(c.detail, "Cloud machines for your agents")
    XCTAssertEqual(c.status?.text, "Not connected"); XCTAssertEqual(c.status?.tone, .empty)
    XCTAssertEqual(titles(c.buttons), ["Connect boxd"]); XCTAssertTrue(c.buttons[0].prominent)
    XCTAssertEqual(titles(c.links), ["I have a key"]); XCTAssertFalse(c.busy)
  }

  func testNeedsTheToolAsksBeforeInstalling() {                                 // board 2 and 3
    let ask = flow(.needsInstall).card
    XCTAssertEqual(ask.stage, .needsInstall); XCTAssertEqual(ask.title, "Install the boxd command-line tool?")
    XCTAssertEqual(titles(ask.buttons), ["Install and connect", "Cancel"]); XCTAssertEqual(ask.buttons.map(\.prominent), [true, false])
    XCTAssertTrue(ask.detail?.contains("boxd.sh") == true)
    let installing = flow(.installing).card
    XCTAssertTrue(installing.busy); XCTAssertEqual(installing.trailing?.title, "Cancel"); XCTAssertTrue(installing.buttons.isEmpty)
    XCTAssertEqual(installing.title, "Installing the boxd tool…")
  }

  func testWaitingForSignInCanOpenAgainOrCancel() {                             // board 4
    let c = flow(.waitingForSignIn(url: nil)).card
    XCTAssertTrue(c.busy); XCTAssertEqual(titles(c.buttons), ["Open again", "Cancel"]); XCTAssertEqual(c.buttons.map(\.prominent), [false, false])
    XCTAssertNil(flow(.waitingForSignIn(url: nil)).signInURL)                 // Open again then asks the daemon (POST connect)
    XCTAssertEqual(flow(.waitingForSignIn(url: "https://app.boxd.sh/?session=s")).signInURL?.absoluteString, "https://app.boxd.sh/?session=s")
    XCTAssertEqual(flow(.waitingForSignIn(url: "https://boxd.sh/login")).signInURL?.absoluteString, "https://boxd.sh/login")
    for bad in ["file:///etc/passwd", "http://boxd.sh/login", "https://evil.example/boxd.sh", "https://notboxd.sh.evil.example/"] {
      XCTAssertNil(flow(.waitingForSignIn(url: bad)).signInURL, bad)           // only boxd's own page, over https, is opened
    }
  }

  func testChooseOrgOffersThePopUpAndContinue() {                               // board 5
    let orgs = [org, BoxdOrg(id: "org_side", name: "Side projects")]
    var f = flow(.chooseOrg(orgs))
    var c = f.card
    XCTAssertEqual(c.stage, .chooseOrg); XCTAssertEqual(c.orgs, orgs); XCTAssertEqual(c.org, "org_acme")   // the first, until one is picked
    XCTAssertEqual(titles(c.buttons), ["Continue"]); XCTAssertTrue(c.buttons[0].prominent)
    f.pickedOrg = "org_side"; c = f.card
    XCTAssertEqual(c.org, "org_side")
    f.pickedOrg = "org_gone"                                                    // a pick the daemon no longer lists is the first
    XCTAssertEqual(f.card.org, "org_acme")
    XCTAssertTrue(flow(.chooseOrg([])).card.buttons.isEmpty)                    // nothing to continue with
  }

  func testMakingTheKeySaysWhichOne() {                                         // board 6
    let c = flow(.makingKey(keyName: "capcomd-mbp", org: "Acme")).card
    XCTAssertTrue(c.busy); XCTAssertEqual(c.title, "Creating a key just for capcomd…"); XCTAssertEqual(c.detail, "Named capcomd-mbp, limited to Acme")
    XCTAssertTrue(c.buttons.isEmpty && c.links.isEmpty && c.trailing == nil)
    XCTAssertEqual(flow(.makingKey(keyName: nil, org: nil)).card.detail, "Named for this Mac, limited to one org")
  }

  func testConnectedSaysWhoWhereAndFromWhere() {                                // board 7
    let kc = flow(.connected(BoxdConnection(user: "marvin", org: "Acme", keyName: "capcomd-mbp", storedIn: .keychain))).card
    XCTAssertEqual(kc.stage, .connected); XCTAssertEqual(kc.detail, "marvin · Acme · key capcomd-mbp, kept in the Keychain")
    XCTAssertEqual(kc.status?.text, "Connected"); XCTAssertEqual(kc.status?.tone, .ok)
    XCTAssertEqual(titles(kc.buttons), ["Disconnect"]); XCTAssertEqual(titles(kc.links), ["Revoke the key in boxd"])
    // A daemon that doesn't say where reads as the Keychain.
    XCTAssertEqual(flow(.connected(BoxdConnection(user: "marvin", org: "Acme", keyName: "k"))).card.detail, "marvin · Acme · key k, kept in the Keychain")
    XCTAssertEqual(flow(.connected(BoxdConnection(storedIn: .file))).card.buttons.map(\.title), ["Disconnect"])
    XCTAssertEqual(flow(.connected(BoxdConnection(storedIn: .file))).card.detail, "Connected · key kept in capcomd's key file")
    // A key pasted by hand has no user, org or name, and nothing capcomd could ask boxd to revoke.
    let pasted = flow(.connected(BoxdConnection(storedIn: .keychain))).card
    XCTAssertEqual(pasted.detail, "Connected · key kept in the Keychain")
    XCTAssertEqual(titles(pasted.buttons), ["Disconnect"]); XCTAssertTrue(pasted.links.isEmpty)
  }

  func testAKeyFromTheEnvironmentOrTheMachineCantBeDisconnected() {
    for home in [BoxdKeyHome.environment, .machine] {
      let c = flow(.connected(BoxdConnection(user: "marvin", org: "Acme", keyName: "k", storedIn: home))).card
      XCTAssertTrue(c.buttons.isEmpty, "\(home)"); XCTAssertTrue(c.links.isEmpty, "\(home)")
      XCTAssertEqual(c.status?.text, "Connected")
    }
    XCTAssertEqual(flow(.connected(BoxdConnection(org: "Acme", storedIn: .environment))).card.detail, "Acme · key from capcomd's own environment")
    XCTAssertEqual(flow(.connected(BoxdConnection(storedIn: .machine))).card.detail, "Connected · key from this boxd machine's own credentials")
  }

  func testAFailureGivesItsReasonAndTryAgain() {                                // board 8
    let c = flow(.failed(reason: "The browser window was closed, or sign-in took longer than 5 minutes.", step: "signin")).card
    XCTAssertEqual(c.stage, .failed); XCTAssertEqual(c.title, "Could not sign in")
    XCTAssertEqual(c.detail, "The browser window was closed, or sign-in took longer than 5 minutes.")
    XCTAssertEqual(c.status?.tone, .empty); XCTAssertEqual(c.status?.text, "Not connected")
    XCTAssertEqual(titles(c.buttons), ["Try again"]); XCTAssertTrue(c.buttons[0].prominent); XCTAssertEqual(titles(c.links), ["I have a key"])
    XCTAssertEqual(flow(.failed(reason: "x", step: "install")).card.title, "Could not install the boxd tool")
    XCTAssertEqual(flow(.failed(reason: "x", step: "key")).card.title, "boxd did not make a key")
    XCTAssertEqual(flow(.failed(reason: "x", step: nil)).card.title, "Could not connect boxd")
  }

  func testIHaveAKeyIsTheFieldAndSave() {                                       // board 9
    let c = flow(.idle(cliInstalled: nil, loggedIn: nil)) { $0.keyEntry = true }.card
    XCTAssertEqual(c.stage, .haveKey); XCTAssertTrue(c.keyField); XCTAssertEqual(c.title, "boxd API key"); XCTAssertEqual(c.detail, "Paste a key that starts with bxd_")
    XCTAssertEqual(c.status?.text, "Not set"); XCTAssertEqual(titles(c.buttons), ["Save", "Cancel"])
    // The daemon's refusal of the key is the detail, as a complaint.
    let bad = flow(nil) { $0.keyEntry = true; $0.keyProblem = "boxd didn't accept that key." }.card
    XCTAssertEqual(bad.detail, "boxd didn't accept that key."); XCTAssertTrue(bad.detailIsProblem); XCTAssertEqual(bad.status?.tone, .bad)
  }

  func testARefusalShowsAsTheFailedCardAndBeforeTheFirstAnswerNothingIsClaimed() {
    let c = flow(.idle(cliInstalled: nil, loggedIn: nil)) { $0.problem = BoxdFlow.forbiddenReason }.card
    XCTAssertEqual(c.stage, .failed); XCTAssertEqual(c.detail, BoxdFlow.forbiddenReason); XCTAssertEqual(titles(c.buttons), ["Try again"])
    let reading = flow(nil).card
    XCTAssertEqual(reading.stage, .reading); XCTAssertTrue(reading.buttons.isEmpty && reading.status == nil)
  }

  func testARefusedDisconnectLeavesTheKeyConnectedAndSaysWhy() {
    let c = BoxdConnection(user: "marvin", org: "Acme", keyName: "capcomd-mbp", storedIn: .keychain)
    let card = flow(.connected(c)) { $0.problem = "boxd couldn't revoke the key capcomd-mbp." }.card
    XCTAssertEqual(card.stage, .connected); XCTAssertEqual(card.detail, "boxd couldn't revoke the key capcomd-mbp."); XCTAssertTrue(card.detailIsProblem)
    XCTAssertEqual(card.status?.text, "Connected"); XCTAssertEqual(titles(card.buttons), ["Disconnect"]); XCTAssertEqual(titles(card.links), ["Revoke the key in boxd"])
    // The Settings window's own read of the same state doesn't wipe the reason; a different state does.
    var f = flow(.connected(c)) { $0.problem = "why" }
    f.apply(.connected(c)); XCTAssertEqual(f.problem, "why")
    f.apply(.idle(cliInstalled: nil, loggedIn: nil)); XCTAssertNil(f.problem)
  }

  func testWhileARequestIsOnItsWayTheControlsWait() {
    XCTAssertFalse(flow(.idle(cliInstalled: nil, loggedIn: nil)).card.sending)
    XCTAssertTrue(flow(.idle(cliInstalled: nil, loggedIn: nil)) { $0.sending = true }.card.sending)
  }

  // MARK: polling

  func testItPollsWhileARequestRunsOrTheVisibleCardIsNotIdleOrConnected() {
    let states: [(BoxdConnectState, Bool)] = [
      (.idle(cliInstalled: nil, loggedIn: nil), false), (.connected(BoxdConnection()), false),
      (.needsInstall, true), (.installing, true), (.waitingForSignIn(url: nil), true), (.chooseOrg([]), true), (.makingKey(keyName: nil, org: nil), true),
      (.failed(reason: "x", step: nil), true),
    ]
    for (s, shown) in states {
      XCTAssertEqual(flow(s) { $0.visible = true }.polling, shown, "\(s) on screen")
      XCTAssertFalse(flow(s).polling, "\(s) off screen")                          // the window's own read, every few seconds, is enough
      XCTAssertTrue(flow(s) { $0.sending = true }.polling, "\(s) while a request runs")
    }
    XCTAssertFalse(flow(nil) { $0.visible = true }.polling)                       // not read yet: the one read answers, the window retries
    XCTAssertEqual(BoxdPolling.interval, .milliseconds(500))
  }

  func testItKeepsReadingPlacesWhileCloudComesUpAfterTheKeyArrives() {
    let connected = flow(.connected(BoxdConnection()))
    XCTAssertTrue(connected.settling(cloudWaiting: true, cloudAvailable: false))
    XCTAssertFalse(connected.settling(cloudWaiting: true, cloudAvailable: true))
    XCTAssertFalse(connected.settling(cloudWaiting: false, cloudAvailable: false))   // nobody waits for Cloud
    XCTAssertFalse(flow(.installing).settling(cloudWaiting: true, cloudAvailable: false))
    XCTAssertFalse(connected.then { $0.settleReads = BoxdFlow.settleLimit }.settling(cloudWaiting: true, cloudAvailable: false))   // bounded
  }

  // MARK: what an answer does

  func testApplyTakesTheAnswerAndSaysWhenBoxdJustConnected() {
    var f = BoxdFlow(); f.keyEntry = true; f.problem = "old"; f.keyProblem = "old"; f.installConsent = true
    XCTAssertFalse(f.apply(.installing)); XCTAssertNil(f.problem); XCTAssertNil(f.keyProblem); XCTAssertTrue(f.installConsent)
    XCTAssertTrue(f.apply(.connected(BoxdConnection())))                         // the first connected
    XCTAssertFalse(f.keyEntry); XCTAssertFalse(f.installConsent)                 // the key field closes, the yes is spent
    XCTAssertFalse(f.apply(.connected(BoxdConnection())))                        // already known
    XCTAssertFalse(f.apply(.idle(cliInstalled: nil, loggedIn: nil))); XCTAssertTrue(f.apply(.connected(BoxdConnection())))
  }

  func testRefusalsReadAsTheDaemonsSentenceOrAPlainOne() {
    XCTAssertEqual(BoxdFlow.reason(for: BoxdConnectRefused.refused("boxd didn't accept that key.")), "boxd didn't accept that key.")
    XCTAssertEqual(BoxdFlow.reason(for: BoxdConnectRefused.forbidden), BoxdFlow.forbiddenReason)
    XCTAssertTrue(BoxdFlow.forbiddenReason.contains("configure"))
    XCTAssertEqual(BoxdFlow.reason(for: DetailUnavailable.unsupported), BoxdFlow.unsupportedReason)
    XCTAssertEqual(BoxdFlow.reason(for: URLError(.cannotConnectToHost)), BoxdFlow.unreachableReason)
  }
}

private extension BoxdFlow {
  func then(_ edit: (inout BoxdFlow) -> Void) -> BoxdFlow { var f = self; edit(&f); return f }
}

// MARK: the store

/// A daemon that connects boxd on a script: each call answers with the next state the test queued, and Cloud is usable once
/// the last answer was `connected`.
private final class FakeConnecting: DaemonInfoFetching, BoxdConnecting, @unchecked Sendable {
  private let lock = NSLock()
  private var _state: BoxdConnectState = .idle(cliInstalled: nil, loggedIn: nil)
  var state: BoxdConnectState { get { lock.withLock { _state } } set { lock.withLock { _state = newValue } } }
  /// What the next POST (start) answers, in order; then it answers the current state.
  var next: [BoxdConnectState] = []
  private var _calls: [String] = []
  var calls: [String] { lock.withLock { _calls } }
  private func log(_ c: String) { lock.withLock { _calls.append(c) } }
  var refuse: BoxdConnectRefused?
  /// The read itself is refused (a token without the configure scope).
  var refuseRead: BoxdConnectRefused?
  var hasCapability = true
  func capabilities() async throws -> Set<String> { hasCapability ? [Capability.runsOptions, Capability.sandboxesConnect] : [Capability.runsOptions] }
  func skills() async throws -> [SkillInfo] { [] }
  func runOptions(repo: String?) async throws -> RunOptions {
    RunOptions(drivers: [], sandboxes: [SandboxInfo(name: "host", label: "Local"), SandboxInfo(name: "boxd", label: "Cloud", available: state.isConnected, reason: state.isConnected ? nil : "No boxd API key (run capcomd setup)")])
  }
  func boxdConnect() async throws -> BoxdConnectState { log("GET"); if let refuseRead { throw refuseRead }; return state }
  func startBoxdConnect(installCli: Bool?, org: String?) async throws -> BoxdConnectState {
    log("POST installCli=\(installCli.map(String.init) ?? "-") org=\(org ?? "-")")
    if let refuse { throw refuse }
    if !next.isEmpty { state = next.removeFirst() }
    return state
  }
  func cancelBoxdConnect() async throws -> BoxdConnectState { log("cancel"); state = .idle(cliInstalled: nil, loggedIn: nil); return state }
  func disconnectBoxd(revoke: Bool) async throws -> BoxdConnectState { log("DELETE revoke=\(revoke)"); if let refuse { throw refuse }; state = .idle(cliInstalled: nil, loggedIn: nil); return state }
  func saveBoxdKey(_ key: String) async throws -> BoxdConnectState {
    log("PUT \(key)")
    if let refuse { throw refuse }
    state = .connected(BoxdConnection(user: "marvin", org: "Acme", keyName: "k", storedIn: .keychain)); return state
  }
}

@MainActor
final class BoxdConnectStoreTests: XCTestCase {
  private func make(_ info: FakeConnecting) async -> (CapcomdStore, Box) {
    let s = CapcomdStore(daemonInfo: info)
    let box = Box(); s.onCloudReady = { box.returned.append($0) }
    await s.refreshDaemonInfo()
    return (s, box)
  }
  final class Box { var returned: [ComposerOrigin] = [] }
  private let connected = BoxdConnectState.connected(BoxdConnection(user: "marvin", org: "Acme", keyName: "capcomd-mbp", storedIn: .keychain))

  func testADaemonWithoutTheCapabilityKeepsTheOldKeyRow() async {
    let info = FakeConnecting(); info.hasCapability = false
    let (s, _) = await make(info)
    XCTAssertFalse(s.boxdConnectSupported)
    await s.refreshBoxdConnect()                                                  // nothing is asked of it
    XCTAssertTrue(info.calls.isEmpty); XCTAssertNil(s.boxdFlow.state)
    await s.performBoxd(.connect)
    XCTAssertTrue(info.calls.isEmpty)
  }

  func testATokenWithoutConfigureCantEvenReadSoTheOldKeyRowStays() async {
    let info = FakeConnecting(); info.refuseRead = .forbidden
    let (s, _) = await make(info)
    XCTAssertTrue(s.boxdConnectSupported)                                          // the capability is advertised
    await s.refreshBoxdConnect()
    XCTAssertFalse(s.boxdConnectSupported)                                         // the read says 403: the card is the old key row
    XCTAssertFalse(s.boxdFlow.polling); XCTAssertNil(s.boxdFlow.state)
    s.setBoxdCardVisible(true)
    await s.performBoxd(.connect)
    XCTAssertTrue(info.calls.allSatisfy { $0 == "GET" })                           // nothing else is asked
  }

  func testARefusedRevokeKeepsTheKeyConnectedWithTheDaemonsReason() async {
    let info = FakeConnecting(); info.state = connected
    let (s, _) = await make(info)
    await s.refreshBoxdConnect()
    info.refuse = .refused("boxd couldn't revoke the key capcomd-mbp. It is still connected.")
    await s.performBoxd(.revokeInBoxd)
    XCTAssertEqual(s.boxdCard.stage, .connected); XCTAssertEqual(s.boxdCard.detail, "boxd couldn't revoke the key capcomd-mbp. It is still connected.")
    await s.refreshBoxdConnect()                                                   // the next read keeps saying so
    XCTAssertTrue(s.boxdCard.detailIsProblem)
    info.refuse = nil
    await s.performBoxd(.disconnect)                                               // a new click clears it
    XCTAssertEqual(s.boxdCard.stage, .notConnected)
  }

  func testConnectWalksTheFlowAndKeepsTheYesToInstalling() async {
    let info = FakeConnecting()
    let (s, _) = await make(info)
    XCTAssertTrue(s.boxdConnectSupported)
    await s.refreshBoxdConnect()
    XCTAssertEqual(s.boxdCard.stage, .notConnected)
    info.next = [.needsInstall]
    await s.performBoxd(.connect)
    XCTAssertEqual(s.boxdCard.stage, .needsInstall)
    info.next = [.installing]
    await s.performBoxd(.installAndConnect)
    XCTAssertEqual(s.boxdCard.stage, .installing); XCTAssertTrue(s.boxdFlow.installConsent)
    await s.performBoxd(.continueWithOrg)                                         // no pop-up open: nothing is sent
    XCTAssertEqual(info.calls.filter { $0.hasPrefix("POST") }, ["POST installCli=- org=-", "POST installCli=true org=-"])
    info.state = .failed(reason: "No network", step: "install"); await s.refreshBoxdConnect()
    info.next = [.installing]
    await s.performBoxd(.tryAgain)                                                // the yes isn't asked for twice
    XCTAssertEqual(info.calls.last, "POST installCli=true org=-")
  }

  func testContinueSendsThePickedOrg() async {
    let info = FakeConnecting()
    let (s, _) = await make(info)
    info.state = .chooseOrg([BoxdOrg(id: "org_acme", name: "Acme"), BoxdOrg(id: "org_side", name: "Side projects")])
    await s.refreshBoxdConnect()
    s.pickBoxdOrg("org_side")
    info.next = [.makingKey(keyName: "capcomd-mbp", org: "Side projects")]
    await s.performBoxd(.continueWithOrg)
    XCTAssertEqual(info.calls.last, "POST installCli=- org=org_side"); XCTAssertEqual(s.boxdCard.stage, .makingKey)
  }

  func testCancelDisconnectAndRevokeAskTheDaemon() async {
    let info = FakeConnecting(); info.state = .installing
    let (s, _) = await make(info)
    await s.refreshBoxdConnect()
    await s.performBoxd(.cancel)
    XCTAssertEqual(info.calls.last, "cancel"); XCTAssertEqual(s.boxdCard.stage, .notConnected); XCTAssertFalse(s.boxdFlow.installConsent)
    info.state = connected; await s.refreshBoxdConnect()
    await s.performBoxd(.disconnect)
    XCTAssertEqual(info.calls.last, "DELETE revoke=false"); XCTAssertEqual(s.boxdCard.stage, .notConnected)
    info.state = connected; await s.refreshBoxdConnect()
    await s.performBoxd(.revokeInBoxd)
    XCTAssertEqual(info.calls.last, "DELETE revoke=true")
  }

  func testTheCloudClickLandsOnTheCardAndReachingConnectedPicksCloudAndReturns() async {
    let info = FakeConnecting()
    let (s, box) = await make(info)
    XCTAssertEqual(s.placeSwitch.cloud.action, .setUpCloud)
    XCTAssertTrue(s.placeSwitchAction(.setUpCloud, from: .home))                 // the composer opens Settings on the boxd card
    XCTAssertEqual(s.takeSettingsRequest(), .boxdKey)
    await s.refreshBoxdConnect()
    info.next = [.waitingForSignIn(url: nil)]
    await s.performBoxd(.connect)
    XCTAssertTrue(box.returned.isEmpty); XCTAssertEqual(s.cloudSetup, .home)      // still on its way: the composer waits
    info.next = [.makingKey(keyName: nil, org: nil)]
    await s.performBoxd(.openAgain)
    XCTAssertTrue(box.returned.isEmpty)
    info.state = connected                                                        // the daemon made the key
    await s.refreshBoxdConnect()                                                  // the next read: connected, Cloud comes up
    XCTAssertEqual(box.returned, [.home]); XCTAssertNil(s.cloudSetup)             // exactly as the key's arrival does today
    XCTAssertEqual(s.startSandbox?.name, "boxd"); XCTAssertEqual(s.prefs.startSandbox, "boxd")
    await s.refreshBoxdConnect(); await s.refreshRunOptions()
    XCTAssertEqual(box.returned, [.home])                                         // once
  }

  func testClosingSettingsFirstChangesNothing() async {
    let info = FakeConnecting()
    let (s, box) = await make(info)
    _ = s.placeSwitchAction(.setUpCloud, from: .panel)
    s.cancelCloudSetup()                                                          // the window closed
    info.state = connected; await s.refreshBoxdConnect()
    XCTAssertTrue(box.returned.isEmpty); XCTAssertNotEqual(s.startSandbox?.name, "boxd")
    XCTAssertEqual(s.boxdCard.stage, .connected)                                  // boxd is connected all the same
  }

  func testConnectedWithoutAWaitingComposerPicksNothing() async {
    let info = FakeConnecting()
    let (s, box) = await make(info)
    info.state = connected; await s.refreshBoxdConnect()
    XCTAssertTrue(box.returned.isEmpty); XCTAssertNotEqual(s.prefs.startSandbox, "boxd")
  }

  func testTheKeyFieldFallbackSavesOrShowsTheDaemonsRefusal() async {
    let info = FakeConnecting()
    let (s, box) = await make(info)
    _ = s.placeSwitchAction(.setUpCloud, from: .home)
    await s.refreshBoxdConnect()
    s.boxdAction(.haveKey); XCTAssertEqual(s.boxdCard.stage, .haveKey)
    await s.performBoxd(.saveKey, key: "   ")                                     // nothing to save
    XCTAssertTrue(info.calls.allSatisfy { !$0.hasPrefix("PUT") })
    info.refuse = .refused("boxd didn't accept that key.")
    await s.performBoxd(.saveKey, key: " nope ")
    XCTAssertEqual(info.calls.last, "PUT nope")                                   // trimmed
    XCTAssertEqual(s.boxdCard.stage, .haveKey); XCTAssertEqual(s.boxdCard.detail, "boxd didn't accept that key."); XCTAssertTrue(s.boxdCard.detailIsProblem)
    XCTAssertTrue(box.returned.isEmpty)
    info.refuse = nil
    await s.performBoxd(.saveKey, key: "bxd_abc")
    XCTAssertEqual(s.boxdCard.stage, .connected); XCTAssertEqual(box.returned, [.home])   // the fallback returns the composer too
    s.boxdAction(.haveKey); s.boxdAction(.back); XCTAssertEqual(s.boxdCard.stage, .connected)
  }

  func testATokenWithoutConfigureShowsTheReasonAndTheCardStaysUsable() async {
    let info = FakeConnecting(); info.refuse = .forbidden
    let (s, _) = await make(info)
    await s.refreshBoxdConnect()
    await s.performBoxd(.connect)
    XCTAssertEqual(s.boxdCard.stage, .failed); XCTAssertEqual(s.boxdCard.detail, BoxdFlow.forbiddenReason)
    XCTAssertFalse(s.boxdFlow.sending)
    info.refuse = nil; info.next = [.waitingForSignIn(url: nil)]
    await s.performBoxd(.tryAgain)                                                // a retry clears it
    XCTAssertEqual(s.boxdCard.stage, .waitingForSignIn)
  }

  func testThePollLoopRunsWhileTheFlowMovesAndStopsWhenItRests() async {
    let info = FakeConnecting()
    let (s, box) = await make(info)
    s.boxdPollInterval = .milliseconds(5)
    _ = s.placeSwitchAction(.setUpCloud, from: .home)
    s.setBoxdCardVisible(true)
    for _ in 0..<100 where s.boxdFlow.state == nil { try? await Task.sleep(nanoseconds: 5_000_000) }
    XCTAssertEqual(s.boxdCard.stage, .notConnected)
    XCTAssertNil(s.boxdPollTask)                                                  // idle: nothing to poll
    info.next = [.installing]
    await s.performBoxd(.connect)
    XCTAssertNotNil(s.boxdPollTask)                                               // moving: it reads again by itself
    info.state = .makingKey(keyName: "k", org: "Acme")
    for _ in 0..<200 where s.boxdFlow.state != .makingKey(keyName: "k", org: "Acme") { try? await Task.sleep(nanoseconds: 5_000_000) }
    XCTAssertEqual(s.boxdCard.stage, .makingKey)
    info.state = connected
    for _ in 0..<200 where box.returned.isEmpty { try? await Task.sleep(nanoseconds: 5_000_000) }
    XCTAssertEqual(box.returned, [.home])
    for _ in 0..<200 where s.boxdPollTask != nil { try? await Task.sleep(nanoseconds: 5_000_000) }
    XCTAssertNil(s.boxdPollTask)                                                  // connected: it stops
    let reads = info.calls.count
    try? await Task.sleep(nanoseconds: 60_000_000)
    XCTAssertEqual(info.calls.count, reads)
    s.setBoxdCardVisible(false)
  }

  func testTheSettingsWindowsOwnReadAlsoReadsTheFlow() async {
    let info = FakeConnecting(); info.state = connected
    let (s, _) = await make(info)
    await s.refreshSettings()
    XCTAssertEqual(s.boxdCard.stage, .connected)
  }
}
