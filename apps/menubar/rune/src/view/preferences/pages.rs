//! Every setting there is, by page. A row says what it is, how it is set now and what a press does.
use super::*;

pub(super) const VERSION: &str = match option_env!("CAPCOMD_APP_VERSION") {
    Some(v) => v,
    None => "development",
};
pub(in crate::view) static LAYOUTS: [(&str, &str, Layout); 4] = [
    ("left", "Sidebar left", Layout::Left),
    ("right", "Sidebar right", Layout::Right),
    ("above", "Tabs above", Layout::Above),
    ("below", "Tabs below", Layout::Below),
];
const PLACES: [(&str, &str, usize, &str); 3] = [
    (
        "host",
        "This Mac",
        section::MAC,
        "Fastest. Uses your own tools and sign-ins",
    ),
    (
        "docker",
        "Docker",
        section::DOCKER,
        "Apart from your Mac. Can’t build Apple apps",
    ),
    (
        "boxd",
        "Cloud",
        section::CLOUD,
        "Keeps going when your Mac sleeps",
    ),
];
const AGENTS: [(&str, &str); 3] = [("claude", "Claude Code"), ("codex", "Codex"), ("fx", "fx")];

#[cfg(test)]
pub(crate) fn groups(s: &State, page: usize) -> Vec<Group> {
    groups_of(s, page)
}
pub(in crate::view) fn groups_of(s: &State, page: usize) -> Vec<Group> {
    match page {
        section::GENERAL => general(s),
        section::NOTIFICATIONS => notifications(s),
        section::INTERFACE => interface(s),
        section::SHORTCUTS => shortcuts(s),
        section::THREADS => threads(s),
        section::ACCOUNTS => accounts(s, None),
        section::KEYS => keys(s),
        section::MAC => mac(s),
        section::DOCKER => docker(s),
        section::CLOUD => cloud(s),
        section::STATUS => status(s),
        _ => vec![],
    }
}
/// Something on this page keeps new threads from starting.
pub(in crate::view) fn needs_you(s: &State, page: usize) -> bool {
    let place = s.sandbox();
    if !s.online || place == "host" {
        return false;
    }
    let ready = open(s, place);
    match page {
        section::DOCKER => place == "docker" && (!ready || !built(s, place)),
        section::CLOUD => place == "boxd" && (!ready || !built(s, place)),
        section::ACCOUNTS => {
            let agent = field(s.planner(), "provider");
            !agent.is_empty() && login(s, agent, place).is_some_and(|l| l["loggedIn"] != true)
        }
        _ => false,
    }
}

// ---- what the daemon said ----
fn detail<'a>(s: &'a State, k: &str) -> &'a Value {
    s.details.get(k).unwrap_or(&Value::Null)
}
fn place<'a>(s: &'a State, id: &str) -> &'a Value {
    rows(&s.options["sandboxes"])
        .iter()
        .find(|v| v["name"] == id)
        .unwrap_or(&Value::Null)
}
/// Can threads run there now?
fn open(s: &State, id: &str) -> bool {
    place(s, id)["available"] == true
}
fn environment<'a>(s: &'a State, id: &str) -> &'a Value {
    rows(&detail(s, "environments")["environments"])
        .iter()
        .find(|v| v["sandbox"] == id)
        .unwrap_or(&Value::Null)
}
fn built(s: &State, id: &str) -> bool {
    let e = environment(s, id);
    e.is_null() || e["status"] == "ready" || !e["builtAt"].is_null()
}
fn login<'a>(s: &'a State, agent: &str, place: &str) -> Option<&'a Value> {
    rows(&detail(s, "logins")["logins"])
        .iter()
        .chain(rows(&detail(s, "logins?provider=fx")["logins"]))
        .find(|v| v["provider"] == agent && v["sandbox"] == place)
}

// ---- capcomd ----
fn daemon_version(s: &State) -> &str {
    field(detail(s, "health"), "version")
}
fn other_version(s: &State) -> bool {
    let v = daemon_version(s);
    s.online && !v.is_empty() && VERSION != "development" && v != VERSION
}
pub(super) fn health(s: &State) -> (Tone, &'static str) {
    if !s.online {
        (Tone::Look, "Not running")
    } else if other_version(s) {
        (Tone::Look, "Restart to update")
    } else {
        (Tone::Good, "Running")
    }
}
fn restart(s: &mut State) {
    if !s.busy {
        s.busy = true;
        s.error.clear();
        s.send(Command::Setup(true, s.prefs.login))
    }
}
pub(super) fn hero(s: &State) -> El {
    if !s.online {
        let why = if s.offline.is_empty() {
            "Trying again every few seconds"
        } else {
            &s.offline
        };
        let start = Press::new(
            "service-start",
            if s.busy {
                "Starting…"
            } else {
                "Start capcomd"
            },
            |s| {
                s.prefs.login = true;
                s.save();
                restart(s)
            },
        );
        return head("capcomd isn’t running", Tone::Look, why, Some(start));
    }
    if other_version(s) {
        return head(
            "Restart to finish updating",
            Tone::Look,
            &format!(
                "capcomd is on {} and this app on {VERSION}",
                daemon_version(s)
            ),
            (!working(s)).then(|| {
                let at_login = detail(s, "service")["atLogin"] != false;
                Press::new(
                    "service-restart",
                    if s.busy { "Restarting…" } else { "Restart" },
                    move |s| {
                        s.prefs.login = at_login;
                        restart(s)
                    },
                )
            }),
        );
    }
    let version = daemon_version(s);
    head(
        "capcomd is running",
        Tone::Good,
        &if version.is_empty() {
            "Connected".into()
        } else {
            format!("Version {version}")
        },
        None,
    )
}
fn working(s: &State) -> bool {
    s.runs.iter().any(active)
}
fn status(s: &State) -> Vec<Group> {
    let service = detail(s, "service");
    let on = service["installed"] == true && service["atLogin"] != false;
    let mut keep = Row::switch("keep", "Keep capcomd running", on, |s| {
        s.sure = Some("keep-set".into())
    })
    .words("daemon background service login start restart")
    .help(if s.online && working(s) {
        "Changing this restarts capcomd, so it waits until your agents finish"
    } else {
        "Starts when you log in, so agents keep working after you close the app"
    })
    .locked(!s.online || service.is_null() || s.busy || working(s));
    if s.sure.as_deref() == Some("keep-set") {
        keep.kind = Kind::Line;
        keep = keep.press(
            Press::new("keep-set", "Restart", move |s| {
                s.prefs.login = !on;
                s.save();
                restart(s)
            })
            .sure(if on {
                "capcomd restarts now, and won’t start by itself when you log in"
            } else {
                "capcomd restarts now, and starts by itself from then on"
            }),
        )
    }
    let mut app = Row::new("pairing", "This app")
        .words("token pair connection reset")
        .status(
            if s.online { Tone::Good } else { Tone::Off },
            if s.online {
                "Connected"
            } else {
                "Not connected"
            },
        );
    app = app.press(
        Press::new("pair", "Reset…", |s| {
            if !s.busy {
                s.busy = true;
                s.send(Command::Setup(false, s.prefs.login))
            }
        })
        .sure("The app gets a new key to capcomd. Its old one stops working"),
    );
    vec![Group::new("", vec![keep]), Group::new("", vec![app])]
}

// ---- General ----
fn general(s: &State) -> Vec<Group> {
    let folder = if s.prefs.projects_dir.is_empty() {
        "~/Projects".to_owned()
    } else {
        match std::env::var("HOME") {
            Ok(home) => s.prefs.projects_dir.replacen(&home, "~", 1),
            _ => s.prefs.projects_dir.clone(),
        }
    };
    let mut new = vec![
        Row::new("projects-dir", "Make them in")
            .words("folder location where")
            .status(Tone::Plain, folder)
            .press(Press::with("projects-dir-set", "Change…", |s, tx| {
                project::pick_parent(tx, &s.prefs.projects_dir)
            })),
        Row::switch("capped", "Spending limit", s.prefs.capped, |s| {
            s.prefs.capped = !s.prefs.capped;
            s.save()
        })
        .words("budget cost money cap dollars")
        .help("Stops a thread at an amount. For agents billed by API key"),
    ];
    if s.prefs.capped {
        let now = s.prefs.limit();
        new.push(
            Row::choice(
                "cap",
                "Amount for each thread",
                [5, 10, 20, 50, 100]
                    .into_iter()
                    .map(|n| {
                        Opt::new(n.to_string(), format!("${n}"), now == Some(n), move |s| {
                            s.prefs.cap = n;
                            s.save()
                        })
                    })
                    .collect(),
            )
            .words("budget cost money limit"),
        )
    }
    new.push(
        Row::switch(
            "ignore",
            "Keep capcomd’s files out of git",
            s.prefs.ignore,
            |s| {
                s.prefs.ignore = !s.prefs.ignore;
                s.save()
            },
        )
        .words("gitignore .capcomd"),
    );
    new.push(
        Row::new("choose-row", "Set up a project by hand")
            .words("folder branch checks setup options")
            .help("Choose its branch, its agents and the checks they must pass")
            .press(Press::new("choose", "Choose…", |s| s.go(Page::Folder))),
    );
    vec![
        Group::new(
            "",
            vec![
                Row::switch("open-at-login", "Open at login", s.opens_at_login, |s| {
                    match rune::set_login_item(!s.opens_at_login) {
                        Ok(now) => {
                            s.opens_at_login = now == rune::LoginItemStatus::Enabled;
                            if now == rune::LoginItemStatus::RequiresApproval {
                                s.error =
                                    "Allow capcomd in System Settings › General › Login Items."
                                        .into()
                            }
                        }
                        Err(e) => s.error = e.to_string(),
                    }
                })
                .words("start launch boot")
                // Only the installed app is macOS's to open.
                .locked(!s.notifications_available),
            ],
        ),
        Group::new("New projects", new),
    ]
}

// ---- Notifications ----
fn pref(
    id: &'static str,
    label: &'static str,
    on: bool,
    f: impl Fn(&mut Preferences) + 'static,
    then: fn(&mut State),
) -> Row {
    Row::switch(id, label, on, move |s| {
        f(&mut s.prefs);
        s.save();
        then(s)
    })
}
fn notifications(s: &State) -> Vec<Group> {
    use crate::notices::Kind::*;
    let quiet = !s.notifications_available || s.prefs.muted;
    let mut out = vec![];
    if s.permission_denied {
        out.push(Group::new(
            "",
            vec![
                Row::new("blocked", "macOS is blocking capcomd’s notifications")
                    .status(Tone::Look, "")
                    .press(
                        Press::new("notify-system", "Open System Settings", |s| {
                            if let Err(e) = rune_notify::open_settings() {
                                s.error = format!("{e:?}")
                            }
                        })
                        .main(true),
                    ),
            ],
        ))
    }
    out.push(Group::new(
        "Tell me when",
        [
            (
                "notify-approvals",
                "An agent needs me",
                "alert question approval ask request",
                Approval,
            ),
            (
                "notify-finished",
                "A thread finishes",
                "alert complete done",
                Finished,
            ),
            (
                "notify-limits",
                "I’m close to a usage limit",
                "alert quota plan",
                Limit,
            ),
        ]
        .into_iter()
        .map(|(id, name, words, kind)| {
            Row::switch(id, name, kind.enabled(&s.prefs), move |s| kind.toggle(s))
                .words(words)
                .locked(quiet)
        })
        .collect(),
    ));
    let p = &s.prefs;
    out.push(Group::new(
        "",
        vec![
            pref(
                "badge",
                "Count on the Dock icon",
                !p.hide_badge,
                |p| p.hide_badge = !p.hide_badge,
                |s| s.sync_attention(),
            )
            .words("badge number")
            .help("How many agents need you"),
            pref(
                "mute",
                "Mute everything",
                p.muted,
                |p| p.muted = !p.muted,
                |s| s.sync_attention(),
            )
            .words("silence quiet do not disturb bounce"),
        ],
    ));
    out
}

// ---- Interface ----
fn interface(s: &State) -> Vec<Group> {
    let p = &s.prefs;
    let side = matches!(p.layout, Layout::Left | Layout::Right);
    let hidden = if side { p.hide_sidebar } else { p.hide_tabs };
    let hover = [
        ("always", "Always show", false),
        ("hover", "Show on hover", true),
    ]
    .into_iter()
    .map(|(id, name, hide)| {
        Opt::new(id, name, hidden == hide, move |s| {
            if side {
                s.prefs.hide_sidebar = hide
            } else {
                s.prefs.hide_tabs = hide
            }
            s.save()
        })
    })
    .collect();
    vec![
        Group::new(
            "Layout",
            vec![
                Row {
                    kind: Kind::Layouts,
                    ..Row::new("layout", "Layout")
                }
                .words("sidebar tabs left right above below")
                .status(
                    Tone::Plain,
                    LAYOUTS.iter().find(|l| l.2 == p.layout).map_or("", |l| l.1),
                ),
                Row::choice("nav", if side { "Sidebar" } else { "Tabs" }, hover)
                    .words("hide auto hover show sidebar tabs"),
            ],
        ),
        Group::new(
            "Threads",
            vec![
                pref(
                    "tools",
                    "Show tool calls",
                    p.tools,
                    |p| p.tools = !p.tools,
                    |s| s.load_steps(),
                )
                .words("commands details technical work")
                .help("The commands and files behind each message"),
                pref(
                    "compact",
                    "Compact messages",
                    p.compact,
                    |p| p.compact = !p.compact,
                    |_| (),
                )
                .words("density small"),
                pref(
                    "internal",
                    "Show messages between agents",
                    p.internal,
                    |p| p.internal = !p.internal,
                    |s| s.load_steps(),
                )
                .words("internal helpers system debug"),
                pref(
                    "follow-active",
                    "Follow the agent that’s working",
                    p.follow,
                    |p| p.follow = !p.follow,
                    |_| (),
                )
                .words("scroll jump active"),
            ],
        ),
    ]
}

// ---- Shortcuts ----
fn shortcuts(s: &State) -> Vec<Group> {
    let key = |(name, keys): (&'static str, &'static str)| {
        Row::new(format!("key-{name}"), name)
            .keys(keys)
            .words("key keyboard")
    };
    vec![
        Group::new(
            "Actions",
            search::actions::shortcuts(s).into_iter().map(key).collect(),
        ),
        Group::new(
            "Moving around",
            [
                ("Switch project", "⌘1–9"),
                ("Switch agent", "⌃1–9"),
                ("Previous or next agent", "⌃← ⌃→"),
                ("Go back", "Esc"),
                ("Quit", "⌘Q"),
            ]
            .into_iter()
            .map(key)
            .collect(),
        ),
    ]
}

// ---- New Threads ----
fn threads(s: &State) -> Vec<Group> {
    let driver = s.planner();
    let agent = field(driver, "provider").to_owned();
    let (_, model, effort) = s.planner_params();
    let agents = rows(&s.options["drivers"])
        .iter()
        .map(|d| {
            let id = field(d, "provider").to_owned();
            Opt::new(id.clone(), field(d, "label"), id == agent, move |s| {
                s.pick_model(&id, "")
            })
        })
        .collect::<Vec<_>>();
    let mut by = vec![];
    if agents.is_empty() {
        by.push(Row::new("agent", "Agent").status(Tone::Plain, "Checking…"))
    } else {
        by.push(Row::choice("agent", "Agent", agents).words("default provider claude codex fx"));
        let who = agent.clone();
        let models = std::iter::once(("", "Default"))
            .chain(
                rows(&driver["models"])
                    .iter()
                    .map(|m| (field(m, "id"), title_of(m))),
            )
            .map(|(id, name)| {
                let (who, to) = (who.clone(), id.to_owned());
                Opt::new(
                    if id.is_empty() { "default" } else { id },
                    name,
                    id == model,
                    move |s| s.pick_model(&who, &to),
                )
            })
            .collect::<Vec<_>>();
        by.push(Row::choice("model", "Model", models).words("default opus sonnet gpt"));
        let efforts = std::iter::once("")
            .chain(rows(&driver["efforts"]).iter().filter_map(Value::as_str))
            .map(|e| {
                let (who, to) = (agent.clone(), e.to_owned());
                let name = match e {
                    "" => "Default".to_owned(),
                    "xhigh" => "Extra high".to_owned(),
                    e => e[..1].to_uppercase() + &e[1..],
                };
                Opt::new(
                    if e.is_empty() { "default" } else { e },
                    name,
                    e == effort,
                    move |s| s.pick_effort(&who, &to),
                )
            })
            .collect::<Vec<_>>();
        by.push(Row::choice("effort", "Effort", efforts).words("thinking reasoning default"));
    }
    vec![
        Group::new("Started by", by).note("A project with its own leader uses the leader’s model."),
        Group::new(
            "Agents work on",
            PLACES
                .iter()
                .map(|&(id, name, page, help)| {
                    let ready = open(s, id);
                    Row::radio(format!("place-{id}"), name, s.sandbox() == id, move |s| {
                        // Nothing runs there yet: its page says what is missing.
                        if ready {
                            place::choose(s, id)
                        } else {
                            s.section(page)
                        }
                    })
                    .words("where place run local sandbox isolated machine")
                    .help(help)
                    .status(Tone::Off, if ready || !s.online { "" } else { "Not ready" })
                })
                .collect(),
        ),
    ]
}
fn title_of(m: &Value) -> &str {
    let name = field(m, "name");
    if name.is_empty() {
        field(m, "id")
    } else {
        name
    }
}

// ---- Accounts ----
/// Who is signed in where; `only` keeps to one place.
/// The keys agents use by name, and the services they read.
fn keys(s: &State) -> Vec<Group> {
    let words = "api key secret token password vault credential resend stripe";
    let mut all: Vec<Row> = (s.vault.keys.iter())
        .map(|k| Row {
            kind: Kind::Held(field(k, "id").into()),
            ..Row::new(
                format!("vault-{}", field(k, "id")),
                format!("{} key", field(k, "name")),
            )
            .help(vault::about(k))
            .words(words)
            .status(Tone::Plain, vault::used(k))
        })
        .collect();
    if s.vault.adding.is_some() {
        all.push(Row {
            kind: Kind::AddKey,
            ..Row::new("vault-adding", "New key")
        })
    } else {
        all.push(
            Row::new(
                "vault-add",
                if all.is_empty() {
                    "No keys yet"
                } else {
                    "Another key"
                },
            )
            .help("Or wait: an agent asks when it needs one")
            .words(words)
            .locked(!s.vault_known)
            .press(Press::with("vault-add-key", "Add…", |s, tx| {
                s.vault.adding = Some(Default::default());
                tx.focus("vault-name", false)
            })),
        )
    }
    let mut out = vec![Group::new("Keys", all).note(
        "Agents use these by name and don’t see them. Other programs on this Mac could still read them, so save limited keys that are easy to replace.",
    )];
    let mut on: Vec<Row> = (s.artifacts.connections.iter())
        .filter(|c| c["known"] == true)
        .map(|c| {
            let id = field(c, "id").to_owned();
            let name = field(c, "name").to_owned();
            let (tone, state) = match field(c, "state") {
                "on" => (Tone::Good, "Connected"),
                "waiting" => (Tone::Look, "Signing in"),
                "signed-out" => (Tone::Look, "Signed out"),
                _ => (Tone::Off, "Not connected"),
            };
            Row::new(format!("service-{id}"), &name)
                .help(field(c, "reads"))
                .status(tone, state)
                .press(
                    Press::new(format!("service-off-{id}"), "Disconnect…", move |s| {
                        s.disconnect(&id)
                    })
                    .sure(format!("Forget the {name} link and sign-in?")),
                )
        })
        .collect();
    if let Some(h) = share::host_now(s) {
        let (tone, state) = match h.state {
            "on" => (Tone::Good, "Connected"),
            "needs-signin" => (Tone::Look, "Sign-in is off"),
            _ => (Tone::Look, "Not connected"),
        };
        let open = share::host_open(s);
        let help = match (h.problem, h.account) {
            (p, _) if !p.is_empty() && !open => p.to_owned(),
            (_, "") => "Where shared pages live".into(),
            (_, a) => format!("{a}, where shared pages live"),
        };
        let mut row = Row::new("service-cloudflare", "Cloudflare")
            .help(help)
            .words("share sharing pages account")
            .status(tone, state)
            .locked(!s.online);
        if h.state != "on" && !open {
            let does = if h.state == "off" {
                "Connect…"
            } else {
                "Fix…"
            };
            row = row.press(Press::new("service-on-cloudflare", does, |s| s.mend_host()).main(true))
        }
        on.push(
            row.press(
                Press::new("service-off-cloudflare", "Disconnect…", |s| {
                    s.disconnect_host()
                })
                .sure("Forget the Cloudflare key? Sharing a page asks for one again."),
            ),
        );
        if open && s.settings_query.text.trim().is_empty() {
            on.push(Row {
                kind: Kind::Cloudflare,
                ..Row::new("service-cloudflare-more", "Cloudflare")
            })
        }
    }
    if !on.is_empty() {
        out.push(Group::new("Connections", on))
    }
    out
}
pub(super) fn accounts(s: &State, only: Option<&str>) -> Vec<Group> {
    AGENTS
        .iter()
        .map(|&(agent, name)| {
            let driver = rows(&s.options["drivers"])
                .iter()
                .find(|d| d["provider"] == agent)
                .unwrap_or(&Value::Null);
            let rows = PLACES
                .iter()
                .filter(|p| only.is_none_or(|o| o == p.0))
                .map(|&(place, where_, ..)| {
                    let row = Row::new(format!("account-{agent}-{place}"), where_)
                        .words("sign in login log account key claude codex fx plan");
                    if place == "host" {
                        let here = crate::planner::available_at(driver, "host");
                        return if here["available"] == true {
                            row.status(Tone::Good, "Your Mac’s own sign-in")
                        } else if driver.is_null() {
                            row.status(Tone::Off, "Not checked yet")
                        } else {
                            row.status(Tone::Off, "Not ready")
                                .help(field(here, "reason"))
                        };
                    }
                    let place: &'static str = place;
                    let now = login(s, agent, place);
                    if s.login == Some((agent, place)) && !s.login_status.is_empty() {
                        let cmd = format!("capcomd auth login {agent} --sandbox {place}");
                        return row
                            .help(s.login_status.clone())
                            .press(Press::with(
                                format!("copy-{agent}-{place}"),
                                "Copy Command",
                                move |_, tx| tx.copy(cmd.clone()),
                            ))
                            .press(Press::new(
                                format!("done-{agent}-{place}"),
                                "Cancel",
                                stop_terminal,
                            ));
                    }
                    match now {
                        Some(l) if l["loggedIn"] == true => row
                            .status(
                                Tone::Good,
                                if l["how"] == "api_key" {
                                    "API key"
                                } else {
                                    "Signed in"
                                },
                            )
                            .press(sign_in(s, agent, name, place, where_, "Change…", false)),
                        _ => row.status(Tone::Off, "Not signed in").press(sign_in(
                            s,
                            agent,
                            name,
                            place,
                            where_,
                            "Sign In…",
                            s.sandbox() == place && field(s.planner(), "provider") == agent,
                        )),
                    }
                })
                .collect();
            Group::new(name, rows)
        })
        .collect()
}
fn sign_in(
    _: &State,
    agent: &'static str,
    name: &str,
    place: &'static str,
    where_: &str,
    verb: &str,
    main: bool,
) -> Press {
    Press::new(format!("login-{agent}-{place}"), verb, move |s| {
        terminal(s, agent, place)
    })
    .main(main)
    .spoken(format!("Sign in to {name} on {where_}"))
}
/// Hand a command to Terminal, and watch for what comes of it.
fn terminal(s: &mut State, what: &'static str, place: &'static str) {
    s.login = Some((what, place));
    if let Err(reason) = client::Connection::new().check_login_connection() {
        s.login_status = reason;
        return;
    }
    s.login_status = "Opening Terminal…".into();
    s.send(Command::Login(what, place))
}
fn stop_terminal(s: &mut State) {
    s.login = None;
    s.login_ticks = 0;
    s.login_status.clear();
    s.get(Query::Info("logins"));
    s.get(Query::Info("logins?provider=fx"));
    s.get(Query::Info("environments"))
}

// ---- where agents work ----
/// The row that says whether a place is ready, and makes it the one new threads use.
fn ready_row(s: &State, id: &'static str, label: &str, help: &str) -> Row {
    let mine = s.sandbox() == id;
    let mut row = Row::new(format!("ready-{id}"), label)
        .words("default place run ready")
        .help(help)
        .tag(mine);
    if !mine && open(s, id) {
        row = row.press(Press::new(
            format!("default-{id}"),
            "Make Default",
            move |s| place::choose(s, id),
        ))
    }
    row
}
/// A setting the daemon keeps for a place, in the app's words.
fn kept(s: &State, path: &'static str, id: &'static str, label: &str) -> Option<Row> {
    let f = rows(&detail(s, path)["settings"])
        .iter()
        .find(|f| f["id"] == id)?;
    let opts = rows(&f["choices"])
        .iter()
        .map(|c| {
            let value = field(c, "value").to_owned();
            Opt::new(
                value.clone(),
                field(c, "label"),
                f["value"] == value,
                move |s| s.set_sandbox(path, id, &value),
            )
        })
        .collect();
    Some(
        Row::choice(format!("{id}-{}", path.rsplit('/').next()?), label, opts)
            .words("clean up disk idle parked sleeping machines copies")
            .locked(s.busy || f["editable"] != true),
    )
}
fn day(t: &str) -> String {
    // 2026-12-24T…: "Dec 24"
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let mut parts = t.get(..10).unwrap_or_default().split('-').skip(1);
    match (
        parts.next().and_then(|m| m.parse::<usize>().ok()),
        parts.next().and_then(|d| d.parse::<u32>().ok()),
    ) {
        (Some(m @ 1..=12), Some(d)) => format!("{} {d}", MONTHS[m - 1]),
        _ => String::new(),
    }
}
/// The image agents start from there.
fn tools(s: &State, place: &'static str) -> Option<Group> {
    let e = environment(s, place);
    if e.is_null() {
        return None;
    }
    let status = field(e, "status");
    let row = |label: &str| {
        Row::new(format!("env-{place}"), label)
            .words("environment image rebuild update build tools")
    };
    let run = |name: &str, main| {
        Press::new(format!("env-{place}-build"), name, move |s| {
            terminal(s, "env", place)
        })
        .main(main)
    };
    if s.login == Some(("env", place)) && !s.login_status.is_empty() {
        return Some(Group::new(
            "Agent tools",
            vec![
                row("Setting up")
                    .help(s.login_status.clone())
                    .press(Press::new(
                        format!("env-{place}-stop"),
                        "Cancel",
                        stop_terminal,
                    )),
            ],
        ));
    }
    let versions: Vec<_> = [
        ("Claude Code", ["claude", "claude-code"]),
        ("Codex", ["codex", "codex"]),
        ("fx", ["fx", "fx"]),
    ]
    .iter()
    .filter_map(|(name, keys)| {
        let v = keys.iter().find_map(|k| e["versions"][*k].as_str())?;
        Some(format!("{name} {v}"))
    })
    .collect();
    let made = day(field(e, "builtAt"));
    let row = match status {
        "building" => row("Setting up…").help("This takes a few minutes, once"),
        "ready" => {
            let what = if versions.is_empty() {
                "Ready".to_owned()
            } else {
                versions.join(", ")
            };
            let r = row(&what).press(run("Update…", false));
            if made.is_empty() {
                r
            } else {
                r.status(Tone::Plain, format!("Built {made}"))
            }
        }
        "failed" => row("The last setup didn’t finish")
            .help(if made.is_empty() {
                "Agents can’t work here until it does"
            } else {
                "Agents still use the one from before"
            })
            .press(run("Try Again…", made.is_empty() && open(s, place))),
        _ => row("Not set up yet")
            .help("capcomd builds the machine your agents work in. It takes a few minutes, once")
            .press(run("Set Up…", open(s, place))),
    };
    Some(Group::new("Agent tools", vec![row]))
}
/// Who is on a place's machines, and what was left there.
fn machines(s: &State, path: &'static str) -> Vec<Row> {
    let data = detail(s, path);
    let list = rows(&data["resources"]);
    let mut out = vec![];
    for m in list {
        let (id, state, owner) = (field(m, "id"), field(m, "state"), &m["owner"]);
        if state == "parked" {
            continue;
        }
        let thread = find(&s.runs, field(owner, "runId"));
        let about = if thread.is_null() {
            field(owner, "task").lines().next().unwrap_or_default()
        } else {
            title(thread)
        };
        let left = state == "orphaned";
        let name = match (left, field(owner, "label"), field(owner, "role")) {
            (true, ..) => "Left behind".to_owned(),
            (_, "", "") => "An agent".to_owned(),
            (_, "", role) => role[..1].to_uppercase() + &role[1..],
            (_, label, _) => label.to_owned(),
        };
        let mut row = Row::new(format!("machine-{id}"), name)
            .words("machine container copy")
            .status(
                if left { Tone::Look } else { Tone::Good },
                if left {
                    day(field(m, "createdAt"))
                } else {
                    about.to_owned()
                },
            );
        if left && rows(&m["actions"]).iter().any(|a| a == "delete") {
            let to = format!("{path}/{}/actions/delete", seg(id));
            row = row.press(
                Press::new(format!("delete-{id}"), "Delete…", move |s| {
                    s.post(Action::Machine(path), to.clone(), Value::Null)
                })
                .sure(match field(m, "confirm") {
                    "" => "Nobody is using it. It can’t be brought back",
                    q => q,
                }),
            )
        }
        out.push(row)
    }
    let asleep = list.iter().filter(|m| m["state"] == "parked").count();
    if asleep > 0 {
        out.push(
            Row::new(format!("asleep-{path}"), format!("{asleep} asleep"))
                .words("parked sleeping")
                .help("Their threads are finished. Write to one and it wakes"),
        )
    }
    out
}
fn mac(s: &State) -> Vec<Group> {
    const PATH: &str = "sandboxes/host";
    let mut out = vec![Group::new(
        "",
        vec![ready_row(
            s,
            "host",
            "Ready for agents",
            "Each one works in its own copy of your project",
        )],
    )];
    if let Some(f) = rows(&detail(s, PATH)["settings"])
        .iter()
        .find(|f| f["id"] == "agentPermissions")
    {
        let choice = |value: &'static str, label: &str, help: &str| {
            Row::radio(
                format!("permissions-{value}"),
                label,
                f["value"] == value,
                move |s| s.set_sandbox(PATH, "agentPermissions", value),
            )
            .words("permissions sandbox security safety approve")
            .help(help)
            .locked(s.busy)
        };
        out.push(
            Group::new(
                "What agents can do",
                vec![
                    choice(
                        "full",
                        "Full access",
                        "They run anything you could, without asking",
                    ),
                    choice(
                        "agent",
                        "Limited",
                        "They change only their own copy. Some commands and websites are refused",
                    ),
                ],
            )
            .note("For agents that start from now on. Limits on an agent’s own page still apply."),
        )
    }
    let mut copies = machines(s, "sandboxes/host/resources");
    copies.extend(kept(s, PATH, "idleLifetime", "Delete unused copies after"));
    if !copies.is_empty() {
        out.push(Group::new("Copies of your projects", copies))
    }
    out
}
fn kept_machines(s: &State, path: &'static str, list: &'static str) -> Group {
    let mut out = machines(s, list);
    out.extend(kept(
        s,
        path,
        "idleLifetime",
        "Delete unused machines after",
    ));
    out.extend(
        kept(s, path, "parkedRetention", "Keep sleeping machines for")
            .map(|r| r.help("So an agent answers right away")),
    );
    Group::new("Machines", out)
}
fn docker(s: &State) -> Vec<Group> {
    let mut out = vec![];
    let state = place(s, "docker");
    let reason = field(state, "reason");
    if !open(s, "docker") && reason.contains("running") {
        out.push(Group::new(
            "",
            vec![
                ready_row(s, "docker", "Docker isn’t running", "").press(
                    Press::new("docker-open", "Open Docker", |s| {
                        // It takes a while to come up; the next look at this page says so.
                        if std::process::Command::new("/usr/bin/open")
                            .args(["-a", "Docker"])
                            .status()
                            .is_ok_and(|r| r.success())
                        {
                            s.error.clear()
                        } else {
                            s.error = "Docker isn’t installed. Get it from docker.com.".into()
                        }
                    })
                    .main(true),
                ),
            ],
        ))
    } else {
        let ready = open(s, "docker") && built(s, "docker");
        out.push(Group::new(
            "",
            vec![ready_row(
                s,
                "docker",
                if ready {
                    "Ready for agents"
                } else {
                    "Not ready yet"
                },
                if ready {
                    "Each one works in a container, apart from your Mac"
                } else if reason.is_empty() {
                    "Its agent tools come first"
                } else {
                    reason
                },
            )],
        ))
    }
    out.extend(tools(s, "docker"));
    let kept = kept_machines(s, "sandboxes/docker", "sandboxes/docker/resources");
    if !kept.rows.is_empty() {
        out.push(kept)
    }
    out
}
fn cloud(s: &State) -> Vec<Group> {
    let data = detail(s, CLOUD);
    let state = field(data, "state");
    let row = |label: &str, help: &str| {
        Row::new("boxd", label)
            .words("boxd key account connect")
            .help(help)
    };
    let cancel = || {
        Press::new("cloud-cancel", "Cancel", |s| {
            s.post(Action::Connect, format!("{CLOUD}/cancel"), Value::Null)
        })
    };
    let connect =
        |name: &str| Press::new("cloud-connect", name, |s| s.connect_cloud(false, None)).main(true);
    let mut top = vec![];
    match state {
        "connected" => {
            let who: Vec<_> = [field(data, "org"), field(data, "user")]
                .into_iter()
                .filter(|v| !v.is_empty())
                .collect();
            let mut r = ready_row(s, "boxd", "Connected to boxd", &who.join(" · "));
            r.words = "boxd key account disconnect default place";
            top.push(
                r.press(
                    Press::new("cloud-disconnect", "Disconnect…", |s| {
                        s.post(Action::Disconnect, CLOUD.into(), Value::Null)
                    })
                    .sure("capcomd forgets the key, and new threads can’t run in the cloud"),
                ),
            )
        }
        "choose-org" => {
            top.push(row("Which team pays?", "Cloud machines are billed to it").press(cancel()));
            for org in rows(&data["orgs"]) {
                let id = field(org, "id").to_owned();
                top.push(
                    Row::new(format!("org-row-{id}"), field(org, "name")).press(Press::new(
                        format!("org-{id}"),
                        "Choose",
                        move |s| s.connect_cloud(false, Some(&id)),
                    )),
                )
            }
        }
        "needs-install" => top.push(
            row(
                "Connect boxd",
                "It needs boxd’s own tool first, from boxd.sh",
            )
            .press(cancel())
            .press(
                Press::new("cloud-install", "Install and Connect", |s| {
                    s.connect_cloud(true, None)
                })
                .main(true),
            ),
        ),
        "installing" => top.push(row("Installing boxd’s tool…", "").press(cancel())),
        "waiting-for-signin" => {
            top.push(row("Sign in to boxd in your browser", "").press(cancel()))
        }
        "making-key" => top.push(row("Connecting…", "").press(cancel())),
        _ if s.cloud_key.is_some() => top.push(Row {
            kind: Kind::Key,
            ..Row::new("cloud-key-row", "")
        }),
        // A key given where capcomd starts, which isn't this app's to forget.
        _ if open(s, "boxd") => top.push(ready_row(
            s,
            "boxd",
            "Ready for agents",
            "Uses the boxd key capcomd was started with",
        )),
        _ => {
            let why = data["reason"].as_str().unwrap_or(
                "Agents get their own machines and keep going when your Mac sleeps. boxd bills you for them",
            );
            top.push(
                row("Connect boxd", why)
                    .press(Press::new("cloud-key-open", "Paste a Key…", |s| {
                        s.cloud_key = Some(TextEdit::default())
                    }))
                    .press(connect(if state == "failed" {
                        "Try Again…"
                    } else {
                        "Connect…"
                    })),
            )
        }
    }
    let mut out = vec![Group::new("", top)];
    // A key set where capcomd starts counts as connected too.
    if state == "connected" || open(s, "boxd") {
        out.extend(tools(s, "boxd"));
        let kept = kept_machines(s, "sandboxes/boxd", "sandboxes/boxd/resources");
        if !kept.rows.is_empty() {
            out.push(kept)
        }
    }
    out
}
