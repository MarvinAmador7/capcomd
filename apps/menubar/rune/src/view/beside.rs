//! A new pane beside a thread: start another conversation in its project, go on with this one another
//! way, or open a thread that exists already.
use super::{
    skills::{NAME, TINT},
    tasks::RED,
    *,
};

glyph!(
    FORK,
    "M4.5 5.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M14.500 5.500a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0M9.500 18.500a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0M7 8c0 4.500 5 3.500 5 8M17 8c0 4.500-5 3.500-5 8"
);
const H: f32 = 26.;
/// Wide enough for both, so nothing beside the switch moves when it turns.
const W: f32 = 146.;
const ROLL: rune::Spring = rune::Spring::new(0.34, 0.12);
const ROWS: usize = 4;

/// Somebody or something to open here.
struct Row<'a> {
    run: &'a str,
    /// Empty while its planner isn't there yet.
    agent: &'a str,
    face: &'a Value,
    name: &'a str,
    note: String,
    tone: u32,
    age: String,
    helper: bool,
}
impl Row<'_> {
    fn key(&self) -> &str {
        if self.agent.is_empty() {
            self.run
        } else {
            self.agent
        }
    }
}
/// Where a thread stands: what comes first, in words, and the colour of the words.
pub(super) fn standing(s: &State, r: &Value) -> (u8, &'static str, u32) {
    let id = field(r, "id");
    let crew = s.crew(id);
    let status = field(s.lead(id), "status");
    let busy = |a: &Value| matches!(field(a, "status"), "running" | "pending");
    if s.approvals.get(id).is_some_and(|v| !v.is_empty()) || s.quota(id).is_some() {
        (0, "Needs you", AMBER)
    } else if crew.iter().any(busy)
        || field(r, "state") == "starting"
        // Who is in it isn't known yet.
        || crew.is_empty() && matches!(field(r, "state"), "new" | "running")
    {
        (1, "Working", MUTED)
    } else if field(r, "state") == "failed" || status == "failed" {
        (2, "Failed", RED)
    } else if field(r, "state") == "paused" || status == "paused" {
        (2, "Paused", MUTED)
    } else if field(r, "state") == "cancelled" || status == "cancelled" {
        (2, "Stopped", DIM)
    } else {
        (2, "Done", DIM)
    }
}
/// A pane above or below another has room for two rows and no headings.
fn stacked(s: &State, id: &str) -> bool {
    s.columns()
        .iter()
        .any(|c| c.len() > 1 && c.iter().any(|p| p == id))
}
/// This thread's teammates at work, then the project's other threads: what needs you, what is being
/// worked on, then the newest. What shows already isn't here.
fn found<'a>(s: &'a State, id: &str, tab: &'a crate::panes::Tab) -> Vec<Row<'a>> {
    let room = if stacked(s, id) { 2 } else { ROWS };
    let on_screen = |id: &str| s.columns().iter().flatten().any(|p| p == id);
    let asks = s.approvals.get(&tab.run).map_or(&[][..], Vec::as_slice);
    let mut helpers: Vec<_> = s
        .crew(&tab.run)
        .iter()
        .filter(|a| !field(a, "parent").is_empty() && !on_screen(field(a, "id")))
        .filter_map(|a| {
            let needs = asks.iter().any(|v| requester(v) == field(a, "id"));
            if !needs && !matches!(field(a, "status"), "running" | "pending") {
                return None;
            }
            let name = who(a);
            let task = field(a, "title");
            let (note, tone) = if needs {
                ("Needs you", AMBER)
            } else if task.is_empty() || task == name {
                ("Working", MUTED)
            } else {
                (task, MUTED)
            };
            Some((
                !needs,
                Row {
                    run: &tab.run,
                    agent: field(a, "id"),
                    face: a,
                    name,
                    note: note.to_owned(),
                    tone,
                    age: String::new(),
                    helper: true,
                },
            ))
        })
        .collect();
    helpers.sort_by_key(|h| h.0);
    let here = folders::id(find(&s.runs, &tab.run));
    let mut threads: Vec<_> = s
        .runs
        .iter()
        .filter(|r| r["archived"] != true && folders::id(r) == here && !s.visible(field(r, "id")))
        .map(|r| {
            let run = field(r, "id");
            let lead = s.lead(run);
            let (rank, note, tone) = standing(s, r);
            let at = steps::millis(field(lead, "updatedAt"))
                .or_else(|| steps::millis(field(r, "createdAt")));
            let age = at
                .filter(|_| rank != 1)
                .map(|at| tasks::ago(steps::now() - at))
                .unwrap_or_default();
            let row = Row {
                run,
                agent: field(lead, "id"),
                face: if lead.is_null() { r } else { lead },
                name: s.project(r),
                note: note.into(),
                tone,
                age,
                helper: false,
            };
            (rank, std::cmp::Reverse(at), row)
        })
        .collect();
    threads.sort_by_key(|t| (t.0, t.1));
    // The project's threads keep half of the room when there are any.
    let half = room - threads.len().min(room / 2);
    let mut out: Vec<_> = helpers.into_iter().take(half).map(|h| h.1).collect();
    let left = room - out.len();
    out.extend(threads.into_iter().take(left).map(|t| t.2));
    out
}
/// Nothing is typed or attached yet, so the list shows and the arrows move in it.
fn blank(s: &State, id: &str, tab: &crate::panes::Tab) -> bool {
    tab.goal.text.is_empty() && s.waiting(&crate::files::tab(id)).is_empty()
}
fn key(s: &mut State, id: &str, event: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(tab) = s.panes.tabs.get(id).filter(|t| blank(s, id, t)) else {
        return false;
    };
    let rows = found(s, id, tab);
    let (len, at) = (rows.len(), tab.at.filter(|i| *i < rows.len()));
    let next = match (&event.key, at) {
        _ if len == 0 => return false,
        // The list is above the box: up goes into it from the bottom, and down comes back out.
        (Key::Up, None) => Some(len - 1),
        (Key::Up, Some(i)) => Some(i.saturating_sub(1)),
        (Key::Down, Some(i)) => (i + 1 < len).then_some(i + 1),
        (Key::Escape, Some(_)) => None,
        (Key::Enter, Some(i)) => {
            let (run, agent) = (rows[i].run.to_owned(), rows[i].agent.to_owned());
            s.beside_in(&run, agent);
            return true;
        }
        _ => return false,
    };
    if let Some(t) = s.panes.tabs.get_mut(id) {
        t.at = next
    }
    tx.instant();
    true
}
/// Whether the new conversation knows the one beside it, as one switch.
fn switch(id: &str, on: bool, source: &str) -> El {
    let (name, from, tone) = if on {
        ("Knows this thread", -H, NAME)
    } else {
        ("Fresh start", H, MUTED)
    };
    let face = line()
        .key(format!("from-{on}"))
        .a11y_hidden()
        .absolute(0., 0.)
        .size(W, H)
        .gap(6.)
        .px(8.)
        .child(icon(&FORK, 14.).color(ink(tone)))
        .child(label(name, 12.5, 440., if on { NAME } else { WHITE }))
        .transition(rune::Transition::offset(0., from).springs(rune::SpringPair::new(ROLL, ROLL)));
    let to = id.to_owned();
    let mut b = button(
        el().size(W, H).clip_soft(5.).child(face),
        format!("tab-fork-{id}"),
        "Knows this thread",
        false,
    )
    .role("switch")
    .checked(on)
    .radius(13.)
    .help(if on {
        format!("Goes on from everything said in “{source}”, which stays as it is")
    } else {
        format!("Starts without what was said in “{source}”")
    })
    .on_press(move |s: &mut State, tx: &mut Tx| {
        if let Some(t) = s.panes.tabs.get_mut(&to) {
            t.fork = !t.fork
        }
        tx.focus(format!("tab-goal-{to}"), false)
    });
    if on {
        b = b.fill(ink(TINT).alpha(0.17))
    }
    b
}
fn list(s: &State, id: &str, tab: &crate::panes::Tab) -> El {
    let rows = found(s, id, tab);
    let mut out = col().key(format!("tab-list-{id}")).w_full().gap(1.);
    let heads = !stacked(s, id);
    let mut group = None;
    let some = !rows.is_empty();
    for (i, r) in rows.into_iter().enumerate() {
        if heads && group != Some(r.helper) {
            let words = if r.helper {
                "In this thread"
            } else {
                "Or open beside"
            };
            out = out.child(
                line()
                    .h(28.)
                    .px(10.)
                    .mt(if group.is_some() { 8. } else { 0. })
                    .child(label(words, 12., 500., DIM).role("heading")),
            );
            group = Some(r.helper)
        }
        let on = tab.at == Some(i);
        let mut row = line()
            .w_full()
            .h(36.)
            .px(10.)
            .gap(10.)
            .child(row().size(20., 20.).center().child(face(s, r.face, 1.)))
            .child(label(r.name, 13., 480., WHITE).grow(1.).shrink().min_w(60.))
            .child(
                label(r.note.clone(), 12., 450., r.tone)
                    .shrink_by(0.5)
                    .min_w(0.),
            );
        if !r.age.is_empty() {
            row = row.child(line().min_w(24.).justify_end().child(label(
                r.age.clone(),
                12.,
                450.,
                DIM,
            )))
        }
        let (run, agent) = (r.run.to_owned(), r.agent.to_owned());
        out = out.child(
            button(
                row,
                format!("tab-open-{}", r.key()),
                format!("Open {}", r.name),
                on,
            )
            .a11y_value(format!("{} {}", r.note, r.age).trim().to_owned())
            .on_press(move |s: &mut State| s.beside_in(&run, agent.clone())),
        )
    }
    if some {
        out = out.child(
            button(
                line()
                    .w_full()
                    .h(36.)
                    .px(10.)
                    .gap(10.)
                    .child(
                        row()
                            .size(20., 20.)
                            .center()
                            .child(icon(&SEARCH, 15.).color(ink(DIM))),
                    )
                    .child(label("All threads", 13., 450., MUTED).grow(1.))
                    .child(label("⌘K", 12., 450., DIM)),
                format!("tab-all-{id}"),
                "All threads",
                false,
            )
            .on_press(search::threads),
        )
    }
    out
}
pub(super) fn pane(s: &State, id: &str, tab: &crate::panes::Tab) -> El {
    let to = crate::files::tab(id);
    let source = if tab.agent.is_empty() {
        s.project(find(&s.runs, &tab.run))
    } else {
        s.name(&tab.run, find(s.crew(&tab.run), &tab.agent))
    };
    let team = lead_menu::has_team(s, Some(id));
    let hint = match lead_menu::current(s, Some(id)).filter(|_| team) {
        _ if tab.fork => "Take it from here…".to_owned(),
        Some((p, _)) => format!("What should {} work on?", called(p)),
        None => "What should it work on?".to_owned(),
    };
    let (edit, submit, press, keys) = (id.to_owned(), id.to_owned(), id.to_owned(), id.to_owned());
    let field_ = prose(&tab.goal, &format!("tab-goal-{id}"), &hint)
        .padding(4.)
        .on_edit_opt(move |s: &mut State| Some(&mut s.panes.tabs.get_mut(&edit)?.goal))
        .on_submit(move |s: &mut State, _| s.start_tab(&submit));
    let field_ = attach::pasting(field_, &to);
    let editor = area(skills::picking(field_, &format!("tab-goal-{id}")), 32., 8);
    let mut tools = line()
        .w_full()
        .gap(4.)
        .child(composer::add_files(&format!("tab-add-{id}"), to.clone()));
    if !s.crew(&tab.run).is_empty() {
        tools = tools.child(switch(id, tab.fork, source))
    }
    tools = tools
        .child(space())
        .children(lead_menu::trigger(s, Some(id)));
    // Without a team it is the model that is chosen. Its menu belongs to the pane in use.
    if !team && s.focus() == id {
        tools = tools.child(model_menu::trigger(s, None).shrink_by(0.1))
    }
    let ready = s.online && !s.busy && s.sendable(&to, &tab.goal.text);
    tools = tools.child(send(
        &format!("tab-start-{id}"),
        "Start the thread",
        ready,
        move |s| s.start_tab(&press),
    ));
    let card = composer::card(s, &format!("tab-goal-{id}"), &to, editor, tools)
        .on_key_preview(move |s: &mut State, e: &KeyEvent, tx: &mut Tx| key(s, &keys, e, tx));
    let mut above = col().w_full().min_h_frac(1.).justify_end().pt(8.);
    // Writing is choosing to start something: the list steps aside.
    if blank(s, id, tab) {
        above = above.child(
            list(s, id, tab)
                .transition(rune::Transition::offset(0., 8.).combined(rune::Transition::opacity())),
        )
    }
    let page = workspace::pane(
        s,
        id,
        "New thread",
        icon(&PLUS, 13.).color(ink(MUTED)),
        "",
        vec![
            scroll(&format!("tab-{id}"))
                .w_full()
                .max_w(conversation::WIDTH + 40.)
                .px(20.)
                .child(above),
            col()
                .w_full()
                .max_w(conversation::WIDTH + 40.)
                .px(20.)
                .pb(14.)
                .pt(6.)
                .child(card),
        ],
    );
    attach::target(s, page, &to)
}
