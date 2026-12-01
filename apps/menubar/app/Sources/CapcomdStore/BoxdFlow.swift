import Foundation

// The Connect boxd flow as the app holds it (BoxdConnect.swift has the wire and the card): a value that takes the daemon's
// answers and the person's clicks and says what the card shows and whether to keep asking, and the store's glue that
// reads and writes through the `BoxdConnecting` port. The value is pure; the glue is a few lines around it.

/// The app's side of the connect flow.
public struct BoxdFlow: Equatable, Sendable {
  /// The daemon's last answer; nil before the first.
  public var state: BoxdConnectState?
  /// "I have a key" is open (the board's state 9).
  public var keyEntry = false
  /// A request is on its way.
  public var sending = false
  /// A refusal or a lost connection: the failed card, or (with the key connected) a line on the connected card.
  public var problem: String?
  /// The daemon's complaint about the key that was pasted.
  public var keyProblem: String?
  /// The organisation picked in the pop-up (nil: the first).
  public var pickedOrg: String?
  /// The person said yes to installing the boxd tool (so Try again doesn't ask twice).
  public var installConsent = false
  /// The daemon answered 403 to the read (the token lacks `configure`, which every connect route needs): the old key row stays.
  public var denied = false
  /// The Accounts card is on screen.
  public var visible = false
  /// Run-options reads made since the key arrived, waiting for Cloud to come up (bounded).
  public var settleReads = 0
  public static let settleLimit = 20

  public init() {}

  // MARK: the card

  public var card: BoxdCard {
    typealias W = BoxdCard.Words
    typealias C = BoxdCard.Control
    if keyEntry {
      return BoxdCard(.haveKey, title: W.keyTitle, detail: keyProblem ?? W.keyHelp, status: keyProblem == nil ? W.notSet : BoxdCard.Status(tone: .bad, text: "Not set"),
                      buttons: [C(.saveKey, "Save"), C(.back, "Cancel")], keyField: true, sending: sending, detailIsProblem: keyProblem != nil)
    }
    // A refusal of Disconnect or Revoke leaves the key connected: the card stays, and says why.
    if let problem, case .connected(let c)? = state { return connectedCard(c, problem: problem) }
    if let problem { return failed(reason: problem, step: nil) }
    guard let state else { return BoxdCard(.reading, title: W.name, detail: W.blurb) }
    switch state {
    case .idle:
      return BoxdCard(.notConnected, title: W.name, detail: W.blurb, status: W.notConnected,
                      buttons: [C(.connect, "Connect boxd", prominent: true)], links: [C(.haveKey, "I have a key")], sending: sending)
    case .needsInstall:
      return BoxdCard(.needsInstall, title: W.installAsk, detail: W.installWhy,
                      buttons: [C(.installAndConnect, "Install and connect", prominent: true), C(.cancel, "Cancel")], sending: sending)
    case .installing:
      return BoxdCard(.installing, title: W.installing, detail: W.installingSub, busy: true, trailing: C(.cancel, "Cancel"), sending: sending)
    case .waitingForSignIn:
      return BoxdCard(.waitingForSignIn, title: W.waiting, detail: W.waitingSub, busy: true,
                      buttons: [C(.openAgain, "Open again"), C(.cancel, "Cancel")], sending: sending)
    case .chooseOrg(let orgs):
      return BoxdCard(.chooseOrg, title: W.whichOrg, detail: W.whichOrgSub, buttons: orgs.isEmpty ? [] : [C(.continueWithOrg, "Continue", prominent: true)],
                      orgs: orgs, org: selectedOrg(in: orgs), sending: sending)
    case .makingKey(let keyName, let org):
      let sub: String
      switch (keyName, org) {
      case let (k?, o?): sub = "Named \(k), limited to \(o)"
      case let (k?, nil): sub = "Named \(k)"
      case let (nil, o?): sub = "Limited to \(o)"
      default: sub = "Named for this Mac, limited to one org"
      }
      return BoxdCard(.makingKey, title: W.making, detail: sub, busy: true)
    case .connected(let c):
      return connectedCard(c, problem: nil)
    case .failed(let reason, let step):
      return failed(reason: reason, step: step)
    }
  }

  private func connectedCard(_ c: BoxdConnection, problem: String?) -> BoxdCard {
    BoxdCard(.connected, title: BoxdCard.Words.name, detail: problem ?? BoxdCard.connectedDetail(c), status: BoxdCard.Words.connected,
             buttons: c.isCapcomds ? [.init(.disconnect, "Disconnect")] : [], links: c.canRevoke ? [.init(.revokeInBoxd, "Revoke the key in boxd")] : [],
             sending: sending, detailIsProblem: problem != nil)
  }

  private func failed(reason: String, step: String?) -> BoxdCard {
    BoxdCard(.failed, title: BoxdCard.failedTitle(step: step), detail: reason, status: BoxdCard.Words.notConnected,
             buttons: [.init(.tryAgain, "Try again", prominent: true)], links: [.init(.haveKey, "I have a key")], sending: sending)
  }

  /// The pop-up's selection: the pick while the daemon still lists it, else the first.
  public func selectedOrg(in orgs: [BoxdOrg]) -> String? { orgs.first { $0.id == pickedOrg }?.id ?? orgs.first?.id }

  /// The sign-in page the daemon opened, when it says where (Open again then opens it here).
  public var signInURL: URL? {
    if case .waitingForSignIn(let u?) = state, let url = URL(string: u), url.scheme == "https", url.host?.hasSuffix("boxd.sh") == true { return url }
    return nil
  }

  // MARK: what the daemon's answers do

  /// Takes the daemon's answer. True when boxd just became connected (so Cloud may have come up: run-options are read again).
  @discardableResult
  public mutating func apply(_ new: BoxdConnectState) -> Bool {
    let was = state?.isConnected ?? false
    // A refusal stays until the state moves or the next click: the Settings window's own reads don't wipe it.
    if state != new { problem = nil; keyProblem = nil }
    state = new
    switch new {
    case .connected: keyEntry = false; installConsent = false; settleReads = 0
    case .idle: installConsent = false
    default: break
    }
    return new.isConnected && !was
  }

  // MARK: when to keep asking

  /// The card reads the flow about every 500 ms while it needs to: a request is on its way, the daemon is working
  /// (installing, waiting for the browser, making the key) with the card on screen, or the card is on screen showing
  /// anything but idle or connected. Otherwise the Settings window's own read every few seconds is all there is.
  public var polling: Bool {
    if denied { return false }
    if sending { return true }
    guard visible else { return false }
    guard let state else { return false }   // not read yet: the visible card's own read answers, the window's retries
    return !(state.isIdle || state.isConnected)
  }

  /// A cloud setup is waiting and boxd is connected, but run-options don't list Cloud as usable yet: read them again
  /// (a few times), then leave it to the Settings window's own read.
  public func settling(cloudWaiting: Bool, cloudAvailable: Bool) -> Bool {
    cloudWaiting && !cloudAvailable && (state?.isConnected ?? false) && settleReads < Self.settleLimit
  }

  // MARK: refusals

  public static let forbiddenReason = "This app's capcomd token can't connect boxd (it needs the configure scope). Reset the token in Settings > General."
  public static let unsupportedReason = "This capcomd can't connect boxd from here. Update capcomd."
  public static let unreachableReason = "Couldn't reach capcomd just now. Try again in a moment."

  /// A request's failure in the card's words: the daemon's sentence when it gave one.
  public static func reason(for error: Error) -> String {
    switch error {
    case BoxdConnectRefused.forbidden: return forbiddenReason
    case BoxdConnectRefused.refused(let m): return m
    case DetailUnavailable.unsupported: return unsupportedReason
    default: return unreachableReason
    }
  }
}

// MARK: store

extension CapcomdStore {
  var boxdConnector: BoxdConnecting? { capabilities.contains(Capability.sandboxesConnect) ? daemonInfo as? BoxdConnecting : nil }
  /// The daemon can connect boxd (`sandboxes.connect`): the card is the Connect flow. Without it the card keeps the
  /// old key row that opens Terminal.
  public var boxdConnectSupported: Bool { boxdConnector != nil && !boxdFlow.denied }
  /// What the Cloud card shows.
  public var boxdCard: BoxdCard { boxdFlow.card }

  /// One read of the flow (`GET …/connect`): the daemon's state. A failed read keeps the last one.
  public func refreshBoxdConnect() async {
    guard let c = boxdConnector else { return }
    do { await absorb(try await c.boxdConnect()) }
    catch is Unauthorized { unauthorized = true }
    // Every connect route needs the configure scope, the read too: without it the card is the old key row.
    catch BoxdConnectRefused.forbidden { boxdFlow.denied = true; changed() }
    catch { return }
  }

  /// The daemon's answer: held, and when it says connected for the first time, run-options are read again so Cloud
  /// comes up, and a composer that sent the person here is brought back with Cloud picked (`settleCloudSetup`).
  func absorb(_ s: BoxdConnectState) async {
    let justConnected = boxdFlow.apply(s)
    changed()
    if justConnected { await refreshRunOptions() }
    ensureBoxdPolling()
  }

  /// The Accounts card came on screen or left it: it reads the flow now and keeps reading while it must.
  public func setBoxdCardVisible(_ visible: Bool) {
    guard boxdFlow.visible != visible else { return }
    boxdFlow.visible = visible
    if visible { Task { await refreshBoxdConnect() }; ensureBoxdPolling() }
  }

  /// A click on the card. Opening and closing the key field is local; the rest ask the daemon.
  public func boxdAction(_ a: BoxdCard.Action, key: String = "") {
    switch a {
    case .haveKey: boxdFlow.keyEntry = true; boxdFlow.keyProblem = nil; changed()
    case .back: boxdFlow.keyEntry = false; boxdFlow.keyProblem = nil; changed()
    default: Task { await performBoxd(a, key: key) }
    }
  }

  /// Asks the daemon what the click means and takes its answer.
  public func performBoxd(_ a: BoxdCard.Action, key: String = "") async {
    guard boxdConnectSupported, let c = boxdConnector, !boxdFlow.sending else { return }
    let saving = a == .saveKey
    if saving, key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return }
    boxdFlow.sending = true; boxdFlow.problem = nil; boxdFlow.keyProblem = nil
    if a == .installAndConnect { boxdFlow.installConsent = true }
    changed(); ensureBoxdPolling()
    do {
      let next: BoxdConnectState
      switch a {
      case .connect, .tryAgain, .openAgain: next = try await c.startBoxdConnect(installCli: boxdFlow.installConsent ? true : nil, org: nil)
      case .installAndConnect: next = try await c.startBoxdConnect(installCli: true, org: nil)
      case .continueWithOrg:
        guard case .chooseOrg(let orgs)? = boxdFlow.state, let org = boxdFlow.selectedOrg(in: orgs) else { boxdFlow.sending = false; changed(); return }
        next = try await c.startBoxdConnect(installCli: boxdFlow.installConsent ? true : nil, org: org)
      case .cancel: boxdFlow.installConsent = false; next = try await c.cancelBoxdConnect()
      case .disconnect: next = try await c.disconnectBoxd(revoke: false)
      case .revokeInBoxd: next = try await c.disconnectBoxd(revoke: true)
      case .saveKey: next = try await c.saveBoxdKey(key.trimmingCharacters(in: .whitespacesAndNewlines))
      case .haveKey, .back: boxdFlow.sending = false; return
      }
      boxdFlow.sending = false
      await absorb(next)
    } catch is Unauthorized {
      unauthorized = true; boxdFlow.sending = false; changed()
    } catch {
      boxdFlow.sending = false
      let reason = BoxdFlow.reason(for: error)
      if saving { boxdFlow.keyProblem = reason } else { boxdFlow.problem = reason }
      changed()
    }
  }

  /// The org the pop-up picked.
  public func pickBoxdOrg(_ id: String) { boxdFlow.pickedOrg = id; changed() }

  // MARK: polling

  /// Whether the loop should run now: the flow asks for it, or Cloud is still coming up after the key arrived.
  var boxdPollWanted: Bool {
    guard boxdConnectSupported else { return false }
    return boxdFlow.polling || boxdFlow.settling(cloudWaiting: cloudSetup != nil, cloudAvailable: boxdAvailable)
  }
  var boxdAvailable: Bool { runOptions.sandboxes.first { $0.name == PlaceSwitch.boxd }?.available == true }

  /// One round of the loop: read the flow, and while Cloud isn't up after the key arrived, read the places too.
  public func boxdPollOnce() async {
    await refreshBoxdConnect()
    if boxdFlow.settling(cloudWaiting: cloudSetup != nil, cloudAvailable: boxdAvailable) {
      boxdFlow.settleReads += 1
      await refreshRunOptions()
    }
  }

  func ensureBoxdPolling() {
    guard boxdPollTask == nil, boxdPollWanted else { return }
    boxdPollTask = Task { [weak self] in
      while !Task.isCancelled {
        guard let interval = self?.boxdPollInterval, self?.boxdPollWanted == true else { break }
        try? await Task.sleep(for: interval)
        if Task.isCancelled { break }
        await self?.boxdPollOnce()
      }
      self?.boxdPollTask = nil
    }
  }
}
