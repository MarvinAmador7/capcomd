import Foundation

// The composer's place switch (design: PlaceSwitch.dc.html): two segments, always, Local and Cloud, even when only one
// place works. Local runs on this Mac: in a worktree of the project's checkout (the default, place `host`) or Isolated
// (place `docker` until Moonpool ships); Cloud is boxd. This file decides what the switch shows and what a click does,
// from the places the daemon lists, the place last picked, `local.mode` and whether the project is an Apple one. Pure,
// so it is tested here; the views (CapcomdUI/ComposerToolRow.swift) only draw it.

/// How Local runs (`local.mode`, Settings › Runs): in a worktree of the checkout on this Mac, or Isolated.
public enum LocalMode: String, CaseIterable, Sendable, Hashable, Identifiable {
  case worktree, isolated
  public var id: String { rawValue }
  /// The place the daemon runs it on: the host (This Mac) for a worktree, Docker for Isolated (Moonpool later).
  public var place: String { self == .worktree ? PlaceSwitch.host : PlaceSwitch.docker }
  public var title: String { self == .worktree ? "Worktree" : "Isolated" }
  /// What the menu says after the name.
  public var tag: String { self == .worktree ? "Default" : "Docker" }
  /// The mode a stored or daemon-sent value names; anything else is the default.
  public init(stored: String?) { self = LocalMode(rawValue: stored ?? "") ?? .worktree }
}

public struct PlaceSwitch: Equatable, Sendable {
  public static let host = "host", docker = "docker", boxd = "boxd"
  /// The host place's setting that says how Local runs ("Local runs use": `worktree` or `isolated`), as the daemon
  /// serves it in `GET /v1/sandboxes/host` `settings` and takes it in `PATCH /v1/sandboxes/host/settings`.
  public static let localModeId = "localMode"
  /// Why Isolated can't hold an Apple project: a Linux guest has no Xcode and no simulator.
  public static let appleReason = "Linux only: no Xcode or simulator"

  public enum Side: Sendable, Hashable { case local, cloud }
  /// The round chip on the Local segment: the Apple mark on an Apple project, a shield while Isolated is the mode.
  public enum Badge: Sendable, Hashable { case apple, isolated }
  /// What a click on a segment (or a menu item) asks for.
  public enum Action: Sendable, Hashable {
    /// Pick Local (the place `local.mode` maps to).
    case pickLocal
    /// Pick Local, run the way `mode` says (and make it the default).
    case pickMode(LocalMode)
    case pickCloud
    /// Cloud isn't set up: the click opens Settings on the boxd card.
    case setUpCloud
  }

  public struct Segment: Equatable, Sendable {
    public var side: Side
    /// Its name for the tooltip and VoiceOver: "Local" (or "This Mac" on an Apple project), "Cloud".
    public var name: String
    /// The SF Symbol: the laptop, the cloud.
    public var symbol: String
    public var badge: Badge?
    public var picked: Bool
    /// Drawn dimmed: it can't be used. A Cloud that isn't set up is not dimmed: it looks like Cloud and its click sets it up.
    public var dimmed: Bool
    /// What a click does; nil when nothing can (a dimmed segment).
    public var action: Action?
    /// The tooltip.
    public var help: String
    /// The state VoiceOver reads after the name.
    public var value: String
  }

  /// One line of the menu the picked Local opens.
  public struct Item: Equatable, Sendable, Identifiable {
    public var mode: LocalMode
    public var checked: Bool
    /// False: dimmed, with `reason` as its tag.
    public var enabled: Bool
    public var tag: String
    public var id: String { mode.rawValue }
    public var title: String { mode.title }
    /// The line as a native menu shows it ("Worktree · Default").
    public var line: String { "\(mode.title) · \(tag)" }
  }

  public var local: Segment
  public var cloud: Segment
  /// The menu the picked Local opens; empty when there is nothing to choose between (a daemon with one local place).
  public var menu: [Item]
  /// The place a run would start on now: Cloud, or the place Local maps to even when it can't run right now (Isolated
  /// with Docker stopped): that run is refused with the reason, never started somewhere else. nil with no local place listed.
  public var place: String?
  /// The place Local maps to (listed or not); nil when the daemon lists none.
  public var localPlace: String?
  public var picked: Segment { cloud.picked ? cloud : local }

  /// What the switch shows. `places` are the daemon's (`GET /v1/run-options`, the same list as `GET /v1/sandboxes`),
  /// `current` the place picked now (the last pick, else the daemon's default), `mode` is `local.mode`, `apple` says
  /// the project the run goes to is an Apple one. `modeLock` says why `mode` can't be changed from here (the daemon's
  /// environment sets it), and the menu then keeps the one it is.
  public static func make(places: [SandboxInfo], current: String?, mode: LocalMode, apple: Bool, modeLock: String? = nil) -> PlaceSwitch {
    func listed(_ n: String) -> SandboxInfo? { places.first { $0.name == n } }
    let host = listed(Self.host), docker = listed(Self.docker), boxd = listed(Self.boxd)
    // An Apple project always runs on this Mac: Isolated is Linux.
    let effective: LocalMode = apple ? .worktree : mode
    // The place Local maps to. A daemon that lists only one local place (before the host place, or Docker alone) puts
    // Local there; with both listed the mode decides, and a place that can't be used now stays dimmed, never swapped.
    let wanted = effective == .worktree ? host : docker
    let other = effective == .worktree ? docker : host
    let local: SandboxInfo? = wanted ?? (apple ? nil : other)
    let localUsable = local?.available == true

    let cloudPicked = current == Self.boxd && boxd?.available == true
    let localPicked = !cloudPicked

    // MARK: Local
    let badge: Badge? = local?.name == Self.host && apple ? .apple : local?.name == Self.docker ? .isolated : nil
    let name = apple && local?.name == Self.host ? "This Mac" : "Local"
    var items: [Item] = []
    if host != nil, docker != nil {
      let wt = host?.available == true
      items.append(Item(mode: .worktree, checked: local?.name == Self.host, enabled: wt, tag: wt ? LocalMode.worktree.tag : (host?.reason ?? "Unavailable")))
      let iso = !apple && docker?.available == true
      items.append(Item(mode: .isolated, checked: local?.name == Self.docker, enabled: iso,
                        tag: apple ? appleReason : docker?.available == true ? LocalMode.isolated.tag : (docker?.reason ?? "Unavailable")))
    }
    if let modeLock { items = items.map { var i = $0; if !i.checked { i.enabled = false; i.tag = modeLock }; return i } }
    let how: String
    switch local?.name {
    case Self.host?: how = "agents run in a worktree on this Mac, in the agent's own sandbox"
    case Self.docker?: how = "agents run in Docker on this Mac, apart from your files"
    default: how = "agents run on this Mac"
    }
    var localHelp = localUsable ? "\(name): \(how)" : "\(name): \(local?.reason ?? "unavailable")"
    var localValue = local?.name == Self.docker ? "Isolated" : local?.name == Self.host ? "Worktree" : "Unavailable"
    if apple, local?.name == Self.host { localValue += ", Apple project" }
    if localPicked, items.count > 1 { localHelp += "\nClick to change how it runs" }
    // The picked Local opens its menu even while it can't run (so Isolated with Docker stopped can go back to Worktree).
    let localAction: Action? = localPicked ? (items.count > 1 ? .pickLocal : nil) : localUsable ? .pickLocal : nil
    let localSegment = Segment(side: .local, name: name, symbol: "laptopcomputer", badge: badge, picked: localPicked, dimmed: !localUsable,
                               action: localAction, help: localHelp, value: localValue)

    // MARK: Cloud
    var cloudHelp = "Cloud: agents run on boxd machines"
    var cloudValue = "boxd"
    var cloudAction: Action?
    var cloudDimmed = false
    if let boxd {
      if boxd.available {
        if apple { cloudHelp = "Cloud: agents run on Linux machines, with no Xcode or simulator" }
        cloudAction = cloudPicked ? nil : .pickCloud
      } else {
        // Not set up (no boxd key): it still reads as Cloud, and the click goes to the key.
        cloudHelp = "Cloud: set up boxd to run agents on its machines. Opens Settings."
        cloudValue = "Not set up"
        cloudAction = .setUpCloud
      }
    } else {
      cloudHelp = "Cloud: this version of capcomd has no cloud place. Update capcomd."
      cloudValue = "Unavailable"; cloudDimmed = true
    }
    let cloudSegment = Segment(side: .cloud, name: "Cloud", symbol: "cloud", badge: nil, picked: cloudPicked, dimmed: cloudDimmed,
                               action: cloudAction, help: cloudHelp, value: cloudValue)

    let place: String? = cloudPicked ? Self.boxd : local?.name
    return PlaceSwitch(local: localSegment, cloud: cloudSegment, menu: items, place: place, localPlace: local?.name)
  }
}

/// Which composer a click on the switch came from (the one to come back to once Cloud is set up).
public enum ComposerOrigin: Sendable, Hashable { case panel, home }

/// A place in Settings the app can open directly (a deep link): the boxd key on Accounts.
public enum SettingsTarget: Sendable, Hashable {
  /// Accounts › boxd: the card holding the API key.
  case boxdKey
  /// The card Settings rings and scrolls to (the id its search results use).
  public var card: String { "accounts.boxd" }
  /// The page it is on.
  public var page: SettingsPage { .accounts }
}
