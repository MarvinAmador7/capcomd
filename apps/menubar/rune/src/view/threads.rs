//! A thread in the sidebar: one row, one mark for where it stands, and what can be done with it.
use super::*;

/// Where a thread stands, the most pressing first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Stand {
    Needs,
    /// It ended badly, and nobody has seen it.
    Failed,
    /// It came back, and nobody has seen it.
    News,
    Working,
    Paused,
    Quiet,
}
impl Stand {
    /// Listed whatever its age.
    pub(super) fn live(self) -> bool {
        self != Self::Quiet
    }
    fn words(self) -> &'static str {
        match self {
            Self::Needs => "Needs you",
            Self::Failed => "Failed",
            Self::News => "New",
            Self::Working => "Working",
            Self::Paused => "Paused",
            Self::Quiet => "",
        }
    }
}
pub(super) fn stand(s: &State, r: &Value) -> Stand {
    let id = field(r, "id");
    let (rank, word, _) = beside::standing(s, r);
    match (rank, word) {
        (0, _) => Stand::Needs,
        (1, _) => Stand::Working,
        (_, "Failed") if s.unread(id) => Stand::Failed,
        _ if s.unread(id) => Stand::News,
        (_, "Paused") => Stand::Paused,
        _ => Stand::Quiet,
    }
}
/// The one mark for it. Nothing to say is no mark.
pub(super) fn sign(at: Stand) -> Option<El> {
    let mark = match at {
        Stand::Needs => dot(AMBER),
        Stand::Failed => dot(tasks::RED),
        Stand::News => dot(ACCENT),
        Stand::Working => steps::ring(12., MUTED),
        Stand::Paused => label("Paused", 11.5, 480., DIM),
        Stand::Quiet => return None,
    };
    Some(
        row()
            .min_w(14.)
            .h(14.)
            .center()
            .role("img")
            .label(at.words())
            .help(at.words())
            .child(mark),
    )
}

fn age(s: &State, r: &Value) -> Option<El> {
    let at = steps::millis(field(s.lead(field(r, "id")), "updatedAt"))
        .or_else(|| steps::millis(field(r, "createdAt")))?;
    Some(label(tasks::ago(steps::now() - at), 11.5, 460., DIM))
}

pub(super) fn entry(s: &State, r: &Value, at: Stand) -> El {
    let run = field(r, "id");
    let lead = s.lead(run);
    let agent = field(lead, "id");
    let pair = (run.to_owned(), agent.to_owned());
    if s.renaming.as_ref() == Some(&pair) {
        return renaming(s, run, lead);
    }
    let name = s.project(r);
    let here = s.page == Page::Run && s.run == run;
    // Reading one of its helpers is still being in this thread, but the row is its conversation.
    let selected = here && s.agent == agent;
    let fresh = matches!(at, Stand::Needs | Stand::Failed | Stand::News);
    let face = if lead.is_null() {
        crate::avatar::feeling(r, 1., Default::default())
    } else {
        face(s, lead, 1.)
    };
    let content = line()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .h(30.)
        .gap(9.)
        .px(7.)
        .child(row().size(20., 20.).center().child(face))
        .child(
            label(
                name,
                13.,
                if fresh { 580. } else { 480. },
                if selected || fresh { WHITE } else { MUTED },
            )
            .grow(1.)
            .shrink()
            .min_w(0.),
        );
    let open = s.row_menu.as_ref() == Some(&pair);
    // What it says gives way to what can be done with it.
    let trailing = row()
        .h(30.)
        .center()
        .group_opacity(if open { 0. } else { 1. }, 0.)
        .group_focus_within(format!("entry-{run}"))
        .children(sign(at).or_else(|| age(s, r)));
    let (choose, write, split, more) = (pair.clone(), pair.clone(), pair.clone(), pair.clone());
    let menu = pair.clone();
    let mut row = line()
        .w_full()
        .hover_group()
        .child(
            button(
                content.child(trailing),
                format!("project-{run}"),
                name,
                selected,
            )
            .help(name.to_owned())
            .on_press(move |s: &mut State| s.attend(&choose.0, &choose.1))
            .on_double_press(move |s: &mut State, tx: &mut Tx| {
                if !write.1.is_empty() {
                    s.name_here(&write.0, &write.1, tx)
                }
            })
            .on_secondary_press(move |s: &mut State, _, _| s.row_menu = Some(menu.clone()))
            .on_press_with(
                rune::Mods {
                    cmd: true,
                    ..Default::default()
                },
                move |s: &mut State| s.beside_in(&split.0, split.1.clone()),
            ),
        )
        .child(
            line()
                .absolute(0., 0.)
                .w_full()
                .h(30.)
                .pr(3.)
                .child(space())
                .child(
                    button(
                        super::row()
                            .size(26., 24.)
                            .center()
                            .child(icon(&MORE, 15.).color(ink(MUTED))),
                        format!("more-{run}"),
                        format!("Actions for {name}"),
                        false,
                    )
                    .radius(7.)
                    .expanded(open)
                    .group_opacity(if open { 1. } else { 0. }, 1.)
                    .group_focus_within(format!("entry-{run}"))
                    .on_press(move |s: &mut State| s.row_menu = (!open).then(|| more.clone())),
                ),
        );

    // Files held over a thread open it; let go there, they are in its box.
    let (over, dropped) = (pair.clone(), pair.clone());
    row = row
        .on_drop_hover(move |s: &mut State, on, _| s.hold_over(on.then(|| over.clone())))
        .on_drop_files(move |s: &mut State, paths, _| {
            s.hold_over(None);
            s.attend(&dropped.0, &dropped.1);
            let to = s.front();
            s.attach(to, paths)
        });
    if s.files.over.as_ref().is_some_and(|o| o.0 == pair) {
        row = row.child(
            el().key(format!("held-{run}"))
                .absolute(0., 0.)
                .w_full()
                .h_full()
                .radius(9.)
                .fill(veil(0.13))
                .transition(rune::Transition::reveal(rune::Edge::Leading))
                .transition_motion(
                    rune::Curve::tween(0.55, rune::Easing::LINEAR),
                    rune::Curve::tween(0.12, rune::Easing::EASE_OUT),
                ),
        )
    }
    row.key(format!("entry-{run}"))
}

/// Its name, written in place: Return keeps it, Escape doesn't.
fn renaming(s: &State, run: &str, lead: &Value) -> El {
    line()
        .key(format!("entry-{run}"))
        .w_full()
        .h(30.)
        .gap(5.)
        .px(7.)
        .radius(8.)
        .fill(veil(0.10))
        .child(row().size(20., 20.).center().child(face(s, lead, 1.)))
        .child(
            prose(&s.rename, "thread-name", "Name this thread")
                .single_line()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .on_edit(|s: &mut State| &mut s.rename)
                .on_submit(|s: &mut State, _| s.name_done())
                .on_focus_change(|s: &mut State, on: bool, _| {
                    if !on {
                        s.name_done()
                    }
                }),
        )
}

type Act = Box<dyn Fn(&mut State, &str, &str, &mut Tx)>;
/// What can be done with a thread, in the order people reach for it.
pub(super) fn menu(s: &State, cx: &Cx<State>, run: &str, agent: &str) -> El {
    let trigger = format!("more-{run}");
    let mut menu = dropdown(cx, "row-options", &trigger, 180., false, false, 170.)
        .role("menu")
        .label("Thread actions")
        .modal(true, |s: &mut State| s.row_menu = None);
    let mut add = |key: &str, name: &str, f: Act| {
        let item = line()
            .w_full()
            .px(8.)
            .h(30.)
            .child(label(name, 12.5, 470., WHITE));
        let (run, agent) = (run.to_owned(), agent.to_owned());
        let item = button(item, format!("thread-{key}"), name, false)
            .role("menuitem")
            .radius(6.)
            .on_press(move |s: &mut State, tx: &mut Tx| {
                s.row_menu = None;
                f(s, &run, &agent, tx)
            });
        menu = std::mem::replace(&mut menu, el()).child(item)
    };
    let working = s.working(run);
    if working {
        add("stop", "Stop", Box::new(|s, run, _, _| s.stop_run(run)));
    }
    let pinned = s.prefs.pinned.iter().any(|p| p == run);
    add(
        "pin",
        if pinned { "Unpin" } else { "Pin" },
        Box::new(|s, run, _, _| s.pin(run)),
    );
    if !agent.is_empty() {
        add(
            "rename",
            "Rename",
            Box::new(|s, run, agent, tx| s.name_here(run, agent, tx)),
        );
        add(
            "fork",
            "Fork",
            Box::new(|s, run, agent, tx| s.fork(run, agent, tx)),
        );
    }
    if !working {
        let unread = s.unread(run);
        add(
            "unread",
            if unread {
                "Mark as read"
            } else {
                "Mark as unread"
            },
            Box::new(move |s, run, _, _| s.mark(run, !unread)),
        );
        add(
            "archive",
            "Archive",
            Box::new(|s, run, _, _| s.archive(run)),
        );
    }
    menu
}

/// What was just archived, for as long as it can be brought back from here.
pub(super) fn shelf(s: &State) -> Option<El> {
    let (_, name, until) = s.shelved.as_ref()?;
    (*until > steps::now()).then(|| {
        line()
            .key("shelf")
            .w_full()
            .h(34.)
            .pl(9.)
            .pr(3.)
            .radius(9.)
            .fill(veil(0.07))
            .child(
                label(format!("Archived {name}"), 12.5, 470., MUTED)
                    .grow(1.)
                    .shrink()
                    .min_w(0.),
            )
            .child(chip("bring-back", "Undo", false, State::bring_back))
    })
}
