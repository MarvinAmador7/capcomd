//! Where a run works, as one switch: a press swaps Local for Cloud, and the new place rolls in as the old one rolls out.
//! Which kind of Local (a worktree or a container) is on right-click and in search (⌘K).
use super::{branch_menu::CHECK, *};

const H: f32 = 26.;
/// Wide enough for every name, so nothing beside the switch moves when it turns.
const W: f32 = 98.;
const ROLL: rune::Spring = rune::Spring::new(0.34, 0.12);

const LOCAL: [(&str, &str, &str); 2] = [
    ("host", "Worktree", "On this Mac"),
    ("docker", "Isolated", "In a container"),
];

fn apple(s: &State) -> bool {
    rows(&s.known["projects"])
        .iter()
        .any(|v| v["path"] == s.prefs.repo && v["apple"] == true)
}
fn ready(s: &State, id: &str) -> bool {
    rows(&s.options["sandboxes"])
        .iter()
        .any(|v| v["name"] == id && v["available"] == true)
}
/// The kinds of Local to choose between: an Apple project needs this Mac itself.
pub(super) fn kinds(s: &State) -> Vec<&'static str> {
    if apple(s) {
        return vec![];
    }
    ["host", "docker"]
        .into_iter()
        .filter(|id| ready(s, id))
        .collect()
}
/// Where a new thread can run, for search: its id, its name and what it is.
pub(super) fn offers(s: &State) -> Vec<(&'static str, &'static str, &'static str)> {
    let mut out = match (apple(s), kinds(s).as_slice()) {
        (true, _) | (_, []) => vec![("host", "This Mac", "")],
        (_, kinds) => LOCAL.into_iter().filter(|l| kinds.contains(&l.0)).collect(),
    };
    if ready(s, "boxd") {
        out.push(("boxd", "Cloud", "On another machine"))
    }
    out
}
pub(super) fn choose(s: &mut State, id: &str) {
    s.prefs.sandbox = id.into();
    s.local_menu = false;
    s.save()
}
fn turn(s: &mut State) {
    match s.sandbox() {
        "boxd" => {
            let isolated = s.isolated && kinds(s).contains(&"docker");
            choose(s, if isolated { "docker" } else { "host" })
        }
        // Nothing can run there: this Mac always can.
        "docker" if !ready(s, "docker") => choose(s, "host"),
        now if ready(s, "boxd") => {
            s.isolated = now == "docker";
            choose(s, "boxd")
        }
        _ => {
            s.section(section::CLOUD);
            s.go(Page::Settings)
        }
    }
}

pub(super) fn switch(s: &State) -> El {
    let cloud = s.sandbox() == "boxd";
    let (mark, name) = match s.sandbox() {
        "boxd" => ("boxd", "Cloud"),
        "docker" => ("docker", "Isolated"),
        _ if apple(s) => ("apple", "This Mac"),
        _ => ("host", "Local"),
    };
    // Cloud is above and this Mac below: each comes from its own side and goes back to it.
    let from = if cloud { -H } else { H };
    let face = line()
        .key(format!("place-{mark}"))
        .a11y_hidden()
        .absolute(0., 0.)
        .size(W, H)
        .gap(6.)
        .px(7.)
        .child(marks::place(mark, 14.).color(ink(MUTED)))
        .child(label(name, 12.5, 400., WHITE))
        .transition(rune::Transition::offset(0., from).springs(rune::SpringPair::new(ROLL, ROLL)));
    let more = !apple(s) && !cloud;
    let help = match (cloud, more) {
        (true, _) => "Switch to this Mac",
        (_, true) => "Switch to Cloud. Right-click for Worktree or Isolated.",
        _ => "Switch to Cloud",
    };
    button(
        el().size(W, H).clip_soft(5.).child(face),
        "place",
        "Where it runs",
        false,
    )
    .radius(13.)
    .a11y_value(name)
    .help(help)
    .on_press(turn)
    .on_secondary_press(move |s: &mut State, _, _| s.local_menu = more)
}

pub(super) fn menu(s: &State, cx: &Cx<State>) -> El {
    let mut menu = dropdown(cx, "local-options", "place", 260., false, true, 70.)
        .role("menu")
        .label("Where it runs")
        .modal(true, |s: &mut State| s.local_menu = false);
    for (id, t, note) in LOCAL {
        let Some(v) = rows(&s.options["sandboxes"])
            .iter()
            .find(|v| v["name"] == id)
        else {
            continue;
        };
        let available = v["available"] != false;
        let reason = field(v, "reason");
        let name = if available {
            t.into()
        } else {
            format!("{t} · {reason}")
        };
        let mut item = line()
            .w_full()
            .px(8.)
            .h(30.)
            .child(marks::place(id, 14.))
            .child(label(t, 12.5, 470., WHITE))
            .child(space());
        if available {
            item = item.child(label(note, 11.5, 430., DIM))
        }
        let on = s.sandbox() == id;
        if on {
            item = item.child(icon(&CHECK, 13.).color(ink(WHITE)))
        }
        menu = menu.child(
            button(item, id, name, on)
                .role("menuitem")
                .radius(6.)
                .disabled(!available)
                .opacity(if available { 1. } else { 0.5 })
                .help(reason.to_owned())
                .on_press(move |s: &mut State| {
                    if available {
                        choose(s, id)
                    }
                }),
        );
        if !available {
            menu = menu
                .child(
                    text(reason.to_owned())
                        .font(TextStyle::new(11.5, 430.))
                        .color(ink(MUTED))
                        .w_full()
                        .px(8.)
                        .wrap(),
                )
                .child(el().h(5.))
        }
    }
    menu
}
