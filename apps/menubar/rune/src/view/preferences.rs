use super::*;

fn switch_row(key: &str, name: &str, on: bool, accent: Color) -> El {
    button(
        line()
            .h(40.)
            .w_full()
            .px(8.)
            .child(label(name, 13., 400., WHITE).grow(1.))
            .child(track(on, accent)),
        key,
        name,
        false,
    )
    .role("switch")
    .checked(on)
}
pub(super) fn track(on: bool, accent: Color) -> El {
    el().size(32., 19.)
        .radius(10.)
        .fill(if on { accent } else { ink(0x48484d) })
        .child(
            el().absolute(if on { 14.5 } else { 1.5 }, 1.5)
                .size(16., 16.)
                .radius(8.)
                .fill(ink(0xffffff))
                .shadow(1., 2., ink(0).alpha(0.25)),
        )
}
/// A setting that is on or off: here on its page, and in search.
pub(super) struct Switch {
    pub key: &'static str,
    pub name: &'static str,
    pub section: usize,
    /// Other words that find it.
    pub words: &'static str,
    pub on: fn(&Preferences) -> bool,
    pub flip: fn(&mut State),
}
impl Switch {
    pub fn icon(&self) -> &'static Icon {
        if self.section == 1 { &INBOX } else { &GEAR }
    }
    fn row(&'static self, s: &State, accent: Color) -> El {
        switch_row(self.key, self.name, (self.on)(&s.prefs), accent)
            .on_press(|s: &mut State| (self.flip)(s))
    }
}
macro_rules! switch {
    ($section:literal, $key:literal, $name:literal, $words:literal, $field:ident, $then:expr) => {
        Switch {
            key: $key,
            name: $name,
            section: $section,
            words: $words,
            on: |p| p.$field,
            flip: |s| {
                s.prefs.$field = !s.prefs.$field;
                s.save();
                let then: fn(&mut State) = $then;
                then(s)
            },
        }
    };
    (notify $key:literal, $name:literal, $words:literal, $kind:ident) => {
        Switch {
            key: $key,
            name: $name,
            section: 1,
            words: $words,
            on: |p| crate::notices::Kind::$kind.enabled(p),
            flip: |s| crate::notices::Kind::$kind.toggle(s),
        }
    };
}
pub(super) static SWITCHES: &[Switch] = &[
    switch!(notify "notify-approvals", "Notify me when a thread needs me", "approval requests question alert", Approval),
    switch!(notify "notify-limits", "Notify me about usage limits", "quota alert", Limit),
    switch!(notify "notify-finished", "Notify me when a thread finishes", "done runs alert", Finished),
    switch!(
        1,
        "badge",
        "Hide the Dock badge",
        "count icon",
        hide_badge,
        |s| s.sync_attention()
    ),
    switch!(
        1,
        "mute",
        "Mute requests for attention",
        "bounce quiet",
        muted,
        |s| s.sync_attention()
    ),
    switch!(
        2,
        "hide-sidebar",
        "Show sidebar on hover",
        "hide",
        hide_sidebar,
        |_| ()
    ),
    switch!(
        2,
        "hide-tabs",
        "Show tabs on hover",
        "hide",
        hide_tabs,
        |_| ()
    ),
    switch!(
        2,
        "compact",
        "Compact messages",
        "density small",
        compact,
        |_| ()
    ),
    switch!(
        2,
        "tools",
        "Show tool calls",
        "commands details work files",
        tools,
        |s| s.load_steps()
    ),
    switch!(
        2,
        "internal",
        "Show internal messages",
        "system debug",
        internal,
        |s| s.load_steps()
    ),
];
pub(super) static LAYOUTS: [(&str, &str, Layout); 4] = [
    ("above", "Tabs Above", Layout::Above),
    ("left", "Sidebar Left", Layout::Left),
    ("right", "Sidebar Right", Layout::Right),
    ("below", "Tabs Below", Layout::Below),
];
fn toggle(
    name: &str,
    key: &'static str,
    s: &State,
    accent: Color,
    access: fn(&mut Preferences) -> &mut bool,
) -> El {
    let on = *access(&mut s.prefs.clone());
    switch_row(key, name, on, accent).on_press(move |s: &mut State| {
        *access(&mut s.prefs) = !on;
        s.save()
    })
}

pub fn settings_window(s: &State, cx: &mut Cx<State>) -> El {
    settings(s, cx.accent()).fill(ink(GROUND))
}
pub(super) fn settings(s: &State, accent: Color) -> El {
    let search = line()
        .w_full()
        .h(28.)
        .px(8.)
        .gap(4.)
        .fill(ink(0x232326))
        .radius(7.)
        .border(0.5, ink(0x37373b))
        .child(icon(&SEARCH, 14.).color(ink(MUTED)))
        .child(
            input(&s.settings_query, "settings-query", "Search settings")
                .single_line()
                .font(TextStyle::new(13., 400.))
                .padding(1.)
                .h(24.)
                .on_edit(|s: &mut State| &mut s.settings_query),
        );
    let mut side = col()
        .w(248.)
        .h_full()
        .px(8.)
        .fill(ink(PANEL))
        .child(el().h(52.))
        .child(search)
        .child(el().h(10.));
    let filter = s.settings_query.text.to_lowercase();
    if filter.is_empty() {
        let version = s
            .details
            .get("health")
            .map(|v| field(v, "version"))
            .unwrap_or("");
        let status = match (s.online, version) {
            (true, "") => "Connected".to_owned(),
            (true, v) => format!("Connected · {v}"),
            _ => "Offline".to_owned(),
        };
        let status_row = line()
            .w_full()
            .h(44.)
            .px(8.)
            .gap(10.)
            .child(
                el().size(28., 28.)
                    .child(settings_icons::tile(6).size(28., 28.)),
            )
            .child(
                col()
                    .gap(2.)
                    .child(label("capcomd", 13., 520., WHITE))
                    .child(
                        line()
                            .gap(5.)
                            .child(dot(if s.online { GREEN } else { AMBER }))
                            .child(label(status, 11.5, 400., MUTED)),
                    ),
            );
        side = side.child(status_row).child(el().h(10.));
    }
    for (i, name) in SECTIONS.iter().enumerate() {
        if !name.to_lowercase().contains(&filter) {
            continue;
        }
        if filter.is_empty() && matches!(i, 2 | 4 | 6) {
            side = side.child(el().h(10.))
        }
        let entry = button(
            line()
                .w_full()
                .h(28.)
                .px(8.)
                .gap(8.)
                .child(settings_icons::tile(i))
                .child(label(*name, 13., 400., WHITE)),
            format!("settings-page-{}", name.to_lowercase()),
            *name,
            false,
        )
        .radius(7.)
        .on_press(move |s: &mut State| s.section(i));
        side = side.child(if i == s.section {
            entry.fill(ink(0x28282c))
        } else {
            entry
        });
    }
    let nav = row()
        .h(28.)
        .radius(14.)
        .fill(ink(0x212124))
        .border(0.5, ink(0x3b3b40))
        .child(
            tool("back", "Back", &LEFT, false, |s| s.navigate_settings(true))
                .h(28.)
                .radius(14.)
                .disabled(s.sections.is_empty())
                .opacity(if s.sections.is_empty() { 0.35 } else { 1. }),
        )
        .child(
            tool("forward", "Forward", &RIGHT, false, |s| {
                s.navigate_settings(false)
            })
            .h(28.)
            .radius(14.)
            .disabled(s.forward.is_empty())
            .opacity(if s.forward.is_empty() { 0.35 } else { 1. }),
        );
    let toolbar = line()
        .w_full()
        .h(44.)
        .px(12.)
        .gap(12.)
        .child(nav)
        .child(label(SECTIONS[s.section], 15., 600., WHITE).key("settings-title"))
        .window_drag();
    let mut pane = stack().max_w(670.).gap(20.);
    if !s.error.is_empty() {
        pane = pane.child(body(&s.error).color(ink(AMBER))).child(chip(
            "dismiss-settings",
            "Dismiss",
            false,
            |s| s.error.clear(),
        ));
    }
    let mut card = group();
    match s.section {
        0 => {
            card = card
                .child(heading("Connection"))
                .child(body(if s.online {
                    "Connected to capcomd"
                } else {
                    &s.offline
                }))
                .child(chip("connection", "Connection settings", true, |s| {
                    s.go(Page::Setup)
                }))
                .child(chip("guide", "Replay onboarding", false, |s| {
                    s.go(Page::Welcome);
                    if client::arg("-capcomd.backdrop").is_none() {
                        show_main(s)
                    }
                }))
                .child(heading("Project folder"))
                .child(body(&s.prefs.repo))
                .child(chip("choose", "Choose Project Folder…", true, |s| {
                    s.go(Page::Folder)
                }));
            if let Some(status) = s.details.get("service") {
                let installed = status["installed"] == true;
                card = card
                    .child(heading("Background service"))
                    .child(body(if status["loaded"] == true {
                        "The background service is loaded."
                    } else if installed {
                        "The background service is installed and stopped."
                    } else {
                        "The background service isn’t installed."
                    }))
                    .child(
                        toggle(
                            "Start capcomd when I log in",
                            "service-login",
                            s,
                            accent,
                            |p| &mut p.login,
                        )
                        .disabled(s.busy),
                    );
                if s.service_confirm {
                    card=card.child(body("Applying this setting restarts the daemon. Wait until your runs finish before continuing."))
                        .child(line().child(chip("service-cancel","Cancel",false,|s|s.service_confirm=false))
                            .child(chip("service-confirm","Apply and restart",true,|s|{
                                if !s.busy && !s.runs.iter().any(active){
                                    s.busy=true;
                                    s.send(Command::Setup(true,s.prefs.login))
                                }
                            }).disabled(s.busy || s.runs.iter().any(active))))
                } else {
                    card = card.child(chip(
                        "service-start",
                        if installed {
                            "Apply startup setting…"
                        } else {
                            "Install background service…"
                        },
                        false,
                        |s| s.service_confirm = true,
                    ))
                }
            }
        }
        1 => {
            let (notify, rest): (Vec<_>, Vec<_>) = SWITCHES
                .iter()
                .filter(|w| w.section == 1)
                .partition(|w| w.key.starts_with("notify"));
            for w in notify {
                card = card.child(
                    w.row(s, accent)
                        .opacity(if s.notifications_available { 1. } else { 0.55 })
                        .disabled(!s.notifications_available),
                );
            }
            if s.permission_denied {
                card = card.child(body(
                    "Turn on notifications for capcomd in System Settings → Notifications.",
                ))
            }
            card = card
                .children(rest.iter().map(|w| w.row(s, accent)))
                .child(chip("inbox", "Needs you", false, |s| s.go(Page::Team)))
        }
        2 => {
            let mut layouts = line();
            for (id, name, l) in LAYOUTS {
                layouts = layouts.child(chip(id, name, s.prefs.layout == l, move |s| {
                    s.set_layout(l)
                }));
            }
            card = card
                .child(heading("Layout"))
                .child(layouts)
                .children(
                    SWITCHES
                        .iter()
                        .filter(|w| w.section == 2)
                        .map(|w| w.row(s, accent)),
                )
                .child(toggle(
                    "Follow active agents",
                    "follow-active",
                    s,
                    accent,
                    |p| &mut p.follow,
                ))
        }
        3 => {
            for (task, shortcut) in search::actions::shortcuts(s).into_iter().chain([
                ("Switch project", "⌘1–9"),
                ("Switch agent", "⌃1–9"),
                ("Previous or next agent", "⌃←  ⌃→"),
                ("Go back", "Esc"),
                ("Quit", "⌘Q"),
            ]) {
                card = card.child(
                    line()
                        .child(body(task).grow(1.).shrink())
                        .child(sub(shortcut)),
                )
            }
        }
        4 => {
            card = card
                .child(chip("models", "Planner model and effort", true, |s| {
                    s.go(Page::Home);
                    model_menu::open_planner(s)
                }))
                .child(chip("past", "Run history", false, |s| s.go(Page::History)))
                .child(sandbox(s, "sandboxes/docker", "Isolated (Docker)"))
                .child(sandbox(s, "sandboxes/boxd", "Cloud"))
        }
        5 => {
            card = accounts(s).child(cloud(s));
        }
        _ => {
            card = card
                .child(mark(&BOT, 4.))
                .child(heading("capcomd"))
                .child(sub(format!(
                    "Version {}",
                    option_env!("CAPCOMD_APP_VERSION").unwrap_or("development")
                )))
                .child(sub(format!(
                    "Daemon {}",
                    s.details
                        .get("health")
                        .map(|d| field(d, "version"))
                        .unwrap_or("offline")
                )))
        }
    }
    row()
        .w_full()
        .h_full()
        .child(side)
        .child(el().w(1.).h_full().fill(ink(0x242427)))
        .child(
            col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .h_full()
                .child(toolbar)
                .child(
                    scroll("settings-content")
                        .items_center()
                        .px(20.)
                        .gap(6.)
                        .child(el().h(0.))
                        .child(pane.child(card))
                        .child(el().h(24.)),
                ),
        )
}

pub(super) fn accounts(s: &State) -> El {
    let sandbox = if s.prefs.sandbox.is_empty() {
        rows(&s.options["sandboxes"])
            .iter()
            .find(|v| v["default"] == true)
            .map(|v| field(v, "name"))
            .unwrap_or("docker")
    } else {
        &s.prefs.sandbox
    };
    let local = sandbox == "host" && s.page == Page::Crew && s.guided;
    let mut list = stack();
    let data = s.details.get("logins").unwrap_or(&Value::Null);
    let fx = s.details.get("logins?provider=fx").unwrap_or(&Value::Null);
    let places: Vec<_> = rows(&data["logins"])
        .iter()
        .chain(rows(&fx["logins"]))
        .collect();
    for (provider, name) in [("claude", "Claude Code"), ("codex", "Codex"), ("fx", "fx")] {
        let status = |sandbox: &str| {
            places
                .iter()
                .find(|v| v["provider"] == provider && v["sandbox"] == sandbox)
                .is_some_and(|v| v["loggedIn"] == true)
        };
        let login = |id: &str, sandbox: &'static str, place: &str| {
            let label = format!("Log in to {name} on {place}");
            let key = format!("login-{provider}-{id}");
            let caption = if id == "main" {
                format!("Log In · {place}…")
            } else {
                "Log In…".into()
            };
            col().gap(5.).child(
                chip(&key, &caption, true, move |s| {
                    s.login = Some((provider, sandbox));
                    if let Err(reason) = client::Connection::new().check_login_connection() {
                        s.login_status = reason;
                        return;
                    }
                    s.login_status = "Opening Terminal…".into();
                    s.send(Command::Login(provider, sandbox))
                })
                .label(label)
                .disabled(
                    s.login_ticks > 0 || s.login.is_some() && s.login_status == "Opening Terminal…",
                ),
            )
        };
        let key = format!("accounts-places-{provider}");
        let open = s.expanded.contains(&key);
        let count = ["docker", "boxd"].into_iter().filter(|p| status(p)).count();
        let mut card = group().child(
            line()
                .child(marks::provider(provider, 16.))
                .child(heading(name))
                .child(
                    sub(format!("{count} signed in")).key(format!("accounts-summary-{provider}")),
                )
                .child(space())
                .child(chip(
                    &key.clone(),
                    if open { "Hide places" } else { "Places 3" },
                    open,
                    move |s| {
                        if !s.expanded.remove(&key) {
                            s.expanded.insert(key.clone());
                        }
                    },
                ))
                .child(if local {
                    sub("Uses your Mac's own login")
                } else if sandbox == "boxd" {
                    login("main", "boxd", "Cloud")
                } else {
                    login("main", "docker", "Isolated")
                }),
        );
        if open {
            card = card.child(
                line()
                    .child(sub("This Mac"))
                    .child(space())
                    .child(sub("Uses your Mac's own login")),
            );
            for (sandbox, place) in [("docker", "Isolated (Docker)"), ("boxd", "Cloud")] {
                card = card.child(
                    line()
                        .child(sub(place))
                        .child(space())
                        .child(sub(if status(sandbox) {
                            "Signed in"
                        } else {
                            "Signed out"
                        }))
                        .child(login(sandbox, sandbox, place)),
                );
            }
        }
        if let Some((ai, place)) = s.login
            && ai == provider
        {
            let cmd = format!("capcomd auth login {provider} --sandbox {place}");
            card = card
                .child(body(format!("{}\n{cmd}", s.login_status)))
                .child(
                    button(
                        line().px(8.).h(30.).child(sub("Copy command")),
                        format!("copy-{provider}"),
                        "Copy command",
                        true,
                    )
                    .on_press(move |_: &mut State, tx: &mut Tx| tx.copy(cmd.clone())),
                );
        }
        list = list.child(card)
    }
    list.child(chip("refresh", "Refresh logins", false, |s| {
        s.login = None;
        s.login_ticks = 0;
        s.get(Query::Info("logins"));
        s.get(Query::Info("logins?provider=fx"))
    }))
}

fn sandbox(s: &State, path: &'static str, name: &str) -> El {
    let mut list = stack().child(
        line()
            .child(marks::place(
                path.rsplit("/").next().unwrap_or_default(),
                16.,
            ))
            .child(heading(name)),
    );
    let Some(detail) = s.details.get(path) else {
        return list.child(sub("Settings unavailable"));
    };
    for f in rows(&detail["settings"])
        .iter()
        .chain(rows(&detail["info"]))
    {
        let id = field(f, "id");
        let mut item = stack().gap(4.).child(
            line()
                .child(sub(field(f, "label")))
                .child(space())
                .child(sub(field(f, "display")).shrink()),
        );
        if f["editable"] == true && f["type"] == "choice" {
            let mut choices = line().w_full().scroll_x();
            for choice in rows(&f["choices"]) {
                let value = field(choice, "value").to_owned();
                let id = id.to_owned();
                choices = choices.child(
                    chip(
                        &format!("{path}-{id}-{value}"),
                        field(choice, "label"),
                        f["value"] == value,
                        move |s| s.set_sandbox(path, &id, &value),
                    )
                    .disabled(s.busy),
                );
            }
            item = item.child(choices)
        }
        if let Some(help) = f["help"].as_str() {
            item = item.child(body(help).font(TextStyle::new(12., 420.)).color(ink(DIM)))
        }
        list = list.child(item);
    }
    list.child(chip(
        &format!("refresh-{path}"),
        "Refresh",
        false,
        move |s| s.get(Query::Info(path)),
    ))
}

fn cloud(s: &State) -> El {
    let mut card = group().child(heading("Cloud · boxd"));
    let Some(data) = s.details.get(CLOUD) else {
        return card.child(chip("cloud-check", "Check boxd connection", false, |s| {
            s.get(Query::Info(CLOUD))
        }));
    };
    let state = field(data, "state");
    match state {
        "connected" => {
            card = card.child(body(format!(
                "Connected  {}  {}",
                field(data, "user"),
                field(data, "org")
            )))
        }
        "choose-org" => {
            card = card.child(body("Choose the organization to bill for cloud runs."));
            for org in rows(&data["orgs"]) {
                let id = field(org, "id").to_owned();
                card = card.child(
                    chip(&format!("org-{id}"), field(org, "name"), false, move |s| {
                        s.connect_cloud(false, Some(&id))
                    })
                    .disabled(s.busy),
                );
            }
        }
        "needs-install" => {
            card = card
                .child(body(
                    "The boxd command-line tool is missing. Install it from boxd.sh to continue.",
                ))
                .child(
                    chip("cloud-install", "Install boxd and connect", true, |s| {
                        s.connect_cloud(true, None)
                    })
                    .disabled(s.busy),
                )
        }
        "installing" => card = card.child(body("Installing the boxd command-line tool…")),
        "waiting-for-signin" => card = card.child(body("Complete sign-in in your browser.")),
        "making-key" => card = card.child(body("Creating your boxd key…")),
        _ => {
            if let Some(why) = data["reason"].as_str() {
                card = card.child(body(why))
            }
            card=card.child(body("Connect signs in to boxd and saves a key on this Mac. Cloud runs are billed to your boxd account."))
                .child(chip("cloud-connect","Connect boxd",true,|s|s.connect_cloud(false,None)).disabled(s.busy));
        }
    }
    if !matches!(state, "connected" | "idle") {
        card = card.child(
            chip("cloud-cancel", "Cancel connection", false, |s| {
                s.post(Action::Connect, format!("{CLOUD}/cancel"), Value::Null)
            })
            .disabled(s.busy),
        );
    }
    card
}
