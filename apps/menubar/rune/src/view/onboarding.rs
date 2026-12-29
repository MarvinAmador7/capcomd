use super::*;

pub(super) fn setup(s: &State) -> El {
    let mut card = group()
        .child(mark(&BOT, 3.))
        .child(heading("Connect this Mac"));
    if s.online {
        return card.child(body("Connected to capcomd.")).child(chip(
            "finish",
            "Continue",
            true,
            |s| {
                if s.guided { s.go(Page::Crew) } else { s.home() }
            },
        ));
    }
    card = card
        .child(body(if s.offline.is_empty() {
            "Checking the connection…"
        } else {
            &s.offline
        }))
        .child(sub("If you need the CLI, install it in Terminal."))
        .child(body("brew install MarvinAmador7/tap/capcomd"))
        .child(body("Pairing replaces the existing Mac app token."))
        .child(chip(
            "login",
            "Start the daemon at login",
            s.prefs.login,
            |s| {
                s.prefs.login = !s.prefs.login;
                s.save()
            },
        ));
    for (install, id, name) in [
        (true, "install", "Start daemon"),
        (false, "pair", "Pair this Mac"),
    ] {
        card = card.child(
            chip(id, name, true, move |s| {
                if !s.busy {
                    s.busy = true;
                    s.error.clear();
                    s.send(Command::Setup(install, s.prefs.login))
                }
            })
            .disabled(s.busy),
        )
    }
    card.child(chip("retry", "Check again", false, |s| s.get(Query::Runs)))
}

pub(super) fn guide_bar(s: &State) -> El {
    let mut bar = line()
        .w_full()
        .px(20.)
        .h(56.)
        .window_drag()
        .child(el().w(62.))
        .child(sub("capcomd"))
        .child(space());
    if !matches!(s.page, Page::Welcome | Page::AllSet) {
        if s.page == Page::Home {
            bar = bar.child(chip("guide-back", "Back", false, State::back))
        }
        bar = bar.child(
            chip("guide-skip", "Set up later", false, |s| s.go(Page::AllSet)).disabled(s.starting),
        );
    }
    bar
}

pub(super) fn guide(s: &State, accent: Color) -> El {
    let mut content = stack().items_center().max_w(680.).gap(22.);
    let title = |t: &str| label(t, 40., 650., WHITE);
    let launched =
        "Each agent gets a column of its own. capcomd lets you know when something needs you.";
    content = match s.page {
        Page::Crew => {
            let mut places = line();
            for (id, name) in [
                ("host", "This Mac"),
                ("docker", "Docker"),
                ("boxd", "Cloud"),
            ] {
                let Some(place) = rows(&s.options["sandboxes"])
                    .iter()
                    .find(|v| v["name"] == id)
                else {
                    continue;
                };
                let selected =
                    s.prefs.sandbox == id || s.prefs.sandbox.is_empty() && place["default"] == true;
                places = places.child(
                    chip(id, name, selected, move |s| {
                        s.prefs.sandbox = id.into();
                        s.save()
                    })
                    .disabled(place["available"] == false)
                    .help(field(place, "reason").to_owned()),
                )
            }
            content
                .child(title("Who's on your crew?"))
                .child(sub(
                    "Your agents use the accounts you already have. One is enough to start.",
                ))
                .child(heading("Where they work"))
                .child(places)
                .child(sections(s, &signed_in(s), accent))
                .child(
                    line()
                        .child(chip("guide-back", "Back", false, State::back))
                        .child(chip("crew-next", "Continue", true, |s| s.go(Page::Folder))),
                )
        }
        Page::Launch => content
            .child(mark(&BOT, 5.))
            .child(title("Your crew is on it."))
            .child(sub(launched))
            .child(chip("guide-open", "Open run", true, State::back)),
        Page::AllSet => content
            .child(mark(&BOT, 5.))
            .child(title("You're all set."))
            .child(sub(
                "Start a run whenever you like from this window or the menu bar.",
            ))
            .child(
                line()
                    .child(chip("guide-back", "Back", false, State::back))
                    .child(chip(
                        "guide-open",
                        "Open capcomd",
                        true,
                        State::finish_guide,
                    )),
            ),
        _ => content
            .child(
                line()
                    .gap(24.)
                    .child(mark(&BOT, 4.))
                    .child(mark(&BOT, 7.))
                    .child(mark(&BOT, 4.)),
            )
            .child(label("Meet your crew.", 60., 650., WHITE))
            .child(label(
                "Coding agents that build and check each other's work.",
                19.,
                460.,
                MUTED,
            ))
            .child(chip("guide-start", "Get started", true, |s| s.go(Page::Setup)).h(48.)),
    };
    scroll("guide")
        .items_center()
        .padding(28.)
        .child(el().h(if s.page == Page::Crew { 12. } else { 100. }))
        .child(content)
}
