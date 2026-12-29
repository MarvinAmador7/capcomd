//! Somebody an agent wants on the team: who they are, why they are needed and what they may do. What is shown can be
//! changed where it is, and nothing is written until the user adds them.
use super::{
    profile::{now, open, plain, said, settings},
    soul::{press, sentences, words_of},
    *,
};
use serde_json::json;

/// Where a card sits, and so what is already said around it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Place {
    /// In the thread they were asked for in.
    Thread,
    /// The menu bar's panel: any thread's, and little room.
    Panel,
    /// Under the name of whoever asks, in the Agents screen.
    Feed,
}
/// Under this a card says less.
const NARROW: f32 = 430.;

fn edit<F: Fn(&mut crate::proposal::Open) + 'static>(
    id: &str,
    f: F,
) -> impl Fn(&mut State) + use<F> {
    let id = id.to_owned();
    move |s| {
        if let Some(d) = s.proposals.get_mut(&id) {
            f(&mut d.open)
        }
    }
}
fn read(t: &str, tone: u32) -> El {
    words_of(t, tone).font(TextStyle::new(14., 400.).lh(21.))
}
/// A name to say: what they are called, else their short name as one says it.
fn said_name(title: &str, name: &str) -> String {
    let words = if title.trim().is_empty() { name } else { title };
    let words = words.split(" · ").next().unwrap_or(words).trim();
    let mut c = words.chars();
    match c.next() {
        Some(first) if title.trim().is_empty() => first.to_uppercase().chain(c).collect(),
        _ => words.to_owned(),
    }
}
fn quiet(key: String, name: &str, size: f32, tone: u32) -> El {
    button(
        line().h(28.).px(9.).child(label(name, size, 480., tone)),
        key,
        name,
        false,
    )
}

/// The proposal in a line, for a row that is shut.
pub(super) fn line_of(s: &State, item: &Value) -> Option<String> {
    let id = field(item, "approvalId");
    let d = s.proposals.get(id)?;
    let name = said_name(now(s, Some(id), "identity.title"), &d.name.text);
    Some(format!("Suggests {name} for the team"))
}
/// `None` once it isn't waiting any more.
pub(super) fn card(s: &State, run: &str, item: &Value, place: Place) -> Option<El> {
    let id = field(item, "approvalId");
    let d = s.proposals.get(id)?;
    let p = &item["subject"]["proposal"];
    let narrow = place == Place::Panel || d.open.width > 0. && d.open.width < NARROW;
    let at = Some(id);
    let name = said_name(now(s, at, "identity.title"), &d.name.text);
    let asker = find(s.crew(run), requester(item));
    let by = if asker.is_null() {
        "An agent".to_owned()
    } else {
        who(asker)
            .split(" · ")
            .next()
            .unwrap_or_default()
            .to_owned()
    };
    let mut out = open().key(format!("request-{id}")).gap(14.).on_layout({
        let id = id.to_owned();
        move |s: &mut State, [_, _, w, _]| {
            if let Some(d) = s.proposals.get_mut(&id) {
                d.open.width = w
            }
        }
    });
    if place != Place::Feed {
        out = out
            .radius(16.)
            .continuous_corners()
            .fill(veil(0.045))
            .border(0.5, veil(0.10))
            .padding(if narrow { 12. } else { 16. })
            .child(credit(s, run, asker, &by, &name, place));
    }
    out = out
        .child(person(s, id, d, &name, narrow))
        .children(taken(s, run, d, &name));
    let mut why = col().w_full().gap(6.);
    if let Some(t) = p["why"].as_str() {
        why = why.child(read(t, WHITE).selectable(true).w_full())
    }
    if let Some(t) = p["holds"].as_str() {
        why = why.child(words_of(&format!("Waiting on {name}: {t}"), MUTED).w_full())
    }
    if p["why"].is_string() || p["holds"].is_string() {
        out = out.child(why)
    }
    Some(
        out.child(about(s, id, d, &name))
            .children(powers(p, &by))
            .child(decide(s, id, d, p, &name, &by, narrow)),
    )
}
/// Whose idea it is.
fn credit(s: &State, run: &str, asker: &Value, by: &str, name: &str, place: Place) -> El {
    let mut out = line().w_full().gap(7.);
    if !asker.is_null() {
        out = out.child(crate::avatar::feeling(asker, 1., crate::mood::Mood::Rest))
    }
    out = out.child(
        label(format!("{by} suggests {name}"), 12.5, 500., MUTED)
            .shrink()
            .min_w(0.),
    );
    if place == Place::Panel {
        out = out.child(space()).child(
            label(title(find(&s.runs, run)), 12., 450., DIM)
                .max_w(110.)
                .shrink(),
        )
    }
    out
}

fn person(s: &State, id: &str, d: &crate::proposal::Proposal, name: &str, narrow: bool) -> El {
    let at = Some(id);
    let whole = now(s, at, "identity.title");
    let face = face::wearing(s, at, &d.name.text);
    let (side, cell) = if narrow { (52., 2.6) } else { (68., 3.5) };
    let mut art = row()
        .size(side, side)
        .center()
        .radius(16.)
        .fill(veil(0.05))
        .child(crate::avatar::feeling(&face, cell, crate::mood::Mood::Rest));
    if face::can(s, at) {
        let own = id.to_owned();
        let open = face::on(s, at);
        art = button(art, format!("hire-face-{id}"), "Change face", false)
            .radius(16.)
            .fill(veil(0.05))
            .border(1.5, if open { ink(WHITE) } else { ink(0).alpha(0.) })
            .help("Change face")
            .expanded(open)
            .disabled(s.busy)
            .on_press(move |s: &mut State| face::toggle(s, Some(&own)))
    }
    let about = now(s, at, "description");
    let mut words = col().w(0.).grow(1.).shrink().min_w(0.);
    if d.open.name {
        let own = id.to_owned();
        let done = edit(id, |o| o.name = false);
        let box_of = |e: El| e.w_full().radius(8.).fill(veil(0.06)).disabled(s.busy);
        words = words.gap(5.);
        if d.fields.contains_key("identity.title") {
            words = words.child(box_of(
                plain(s, at, "identity.title")
                    .font(TextStyle::new(15., 560.))
                    .placeholder("Name · what they do", ink(DIM)),
            ))
        }
        if d.fields.contains_key("description") {
            let own = id.to_owned();
            words = words.child(box_of(area(
                prose(
                    &d.fields["description"],
                    &format!("about-{id}"),
                    "What they are for",
                )
                .font(TextStyle::new(13.5, 420.).lh(21.))
                .placeholder("What are they for?", ink(DIM))
                .on_edit_opt(move |s: &mut State| {
                    s.proposals.get_mut(&own)?.fields.get_mut("description")
                }),
                28.,
                6,
            )))
        }
        words = words.child(
            line()
                .w_full()
                .gap(8.)
                .child(label("Short name", 12.5, 450., MUTED).help("What agents call them"))
                .child(
                    box_of(
                        prose(&d.name, &format!("name-{id}"), "Short name")
                            .single_line()
                            .font(TextStyle::new(12.5, 450.))
                            .on_edit_opt(move |s: &mut State| {
                                Some(&mut s.proposals.get_mut(&own)?.name)
                            }),
                    )
                    .w(0.)
                    .grow(1.)
                    .min_w(0.),
                )
                .child(quiet(format!("name-done-{id}"), "Done", 12.5, WHITE).on_press(done)),
        );
    } else {
        let mut lines = col().w_full().px(6.).py(3.).gap(2.).child(label(
            name,
            if narrow { 18. } else { 22. },
            620.,
            WHITE,
        ));
        if let Some((_, part)) = whole.split_once(" · ") {
            lines = lines.child(label(part, 13.5, 520., MUTED))
        }
        if !about.is_empty() {
            lines = lines.child(words_of(about, MUTED).w_full().pt(2.))
        }
        words = words.child(
            button(
                lines,
                format!("hire-name-{id}"),
                format!("Edit {name}"),
                false,
            )
            .w_full()
            .help("Edit")
            .disabled(s.busy)
            .on_press(edit(id, |o| o.name = true)),
        )
    }
    row()
        .w_full()
        .items_start()
        .gap(if narrow { 8. } else { 12. })
        .child(art)
        .child(words)
}
/// Somebody already has that short name: said before it is refused.
fn taken(s: &State, run: &str, d: &crate::proposal::Proposal, name: &str) -> Option<El> {
    let short = d.name.text.trim();
    let team = s.team_path(run).and_then(|p| s.teams.get(&p))?;
    rows(&team["profiles"])
        .iter()
        .any(|p| p["name"] == short)
        .then(|| {
            words_of(
                &format!("“{short}” is already on the team. Press {name} to give them another short name."),
                AMBER,
            )
            .w_full()
        })
}

/// Their soul and how they work: a line or two each, whole when pressed.
fn about(s: &State, id: &str, d: &crate::proposal::Proposal, name: &str) -> El {
    let soul = &d.persona.text;
    let first = beginning(soul);
    let more = first.len() < soul.trim().len();
    let mut out = open()
        .key(format!("hire-about-{id}"))
        .radius(12.)
        .continuous_corners()
        .fill(veil(0.04))
        .py(4.);
    let toggle = edit(id, |o| o.soul = !o.soul);
    if d.open.soul {
        let own = id.to_owned();
        out = out
            .child(
                button(
                    line()
                        .w_full()
                        .h(34.)
                        .px(12.)
                        .child(label("In their own words", 12.5, 530., MUTED))
                        .child(space())
                        .child(icon(&DOWN, 14.).color(ink(DIM))),
                    format!("hire-soul-{id}"),
                    format!("{name}’s soul"),
                    false,
                )
                .expanded(true)
                .on_press(toggle),
            )
            .child(
                col().w_full().px(6.).pb(4.).child(area(
                    prose(
                        &d.persona,
                        &format!("persona-{id}"),
                        &format!("{name}’s soul"),
                    )
                    .font(TextStyle::new(13.5, 420.).lh(21.))
                    .placeholder(format!("You are {name}. You…"), ink(DIM))
                    .disabled(s.busy)
                    .on_edit_opt(move |s: &mut State| {
                        Some(&mut s.proposals.get_mut(&own)?.persona)
                    }),
                    84.,
                    24,
                )),
            )
    } else {
        let words = if first.is_empty() {
            words_of(
                &format!("No soul yet. {name} starts with a short one you can write over."),
                MUTED,
            )
        } else {
            read(&first, MUTED)
        };
        let mut text = col()
            .w(0.)
            .grow(1.)
            .shrink()
            .min_w(0.)
            .gap(3.)
            .child(words.w_full());
        if more || first.is_empty() {
            text = text.child(label(
                if more { "Read it all" } else { "Write it" },
                12.5,
                500.,
                MUTED,
            ))
        }
        out = out.child(
            button(
                row()
                    .w_full()
                    .items_start()
                    .gap(9.)
                    .px(12.)
                    .py(9.)
                    .child(text)
                    .child(
                        row()
                            .h(21.)
                            .items_center()
                            .child(icon(&RIGHT, 14.).color(ink(DIM))),
                    ),
                format!("hire-soul-{id}"),
                format!("{name}’s soul"),
                false,
            )
            .a11y_value(first)
            .expanded(false)
            .on_press(toggle),
        )
    }
    out = out
        .child(
            row()
                .w_full()
                .px(12.)
                .child(el().w(0.).grow(1.).h(1.).fill(veil(0.07))),
        )
        .child(fold_line(s, id, d));
    if d.open.settings {
        out = out.child(settings(
            s,
            Some(id),
            d.open.rest,
            edit(id, |o| o.rest = true),
        ))
    }
    out
}
fn fold_line(s: &State, id: &str, d: &crate::proposal::Proposal) -> El {
    let said = said(s, Some(id));
    button(
        row()
            .w_full()
            .items_start()
            .gap(9.)
            .px(12.)
            .py(9.)
            .child(words_of(&said, MUTED).w(0.).grow(1.).shrink().min_w(0.))
            .child(
                row()
                    .h(21.)
                    .items_center()
                    .child(icon(if d.open.settings { &DOWN } else { &RIGHT }, 14.).color(ink(DIM))),
            ),
        format!("hire-settings-{id}"),
        "How they work",
        false,
    )
    .a11y_value(said)
    .expanded(d.open.settings)
    .on_press(edit(id, |o| o.settings = !o.settings))
}
/// The first two sentences, cut short when they run long.
fn beginning(soul: &str) -> String {
    let mut out = String::new();
    for line in sentences(soul.trim())
        .into_iter()
        .map(|l| l.trim().trim_start_matches('#').trim())
        .filter(|l| !l.is_empty())
        .take(2)
    {
        if !out.is_empty() {
            out.push(' ')
        }
        out.push_str(line)
    }
    if out.chars().count() > 240 {
        out = out.chars().take(240).collect();
        out.truncate(out.rfind(' ').unwrap_or(out.len()));
        out.push('…')
    }
    out
}

/// What they could do that whoever asks can't.
fn powers(p: &Value, by: &str) -> Option<El> {
    let all: Vec<_> = rows(&p["powers"])
        .iter()
        .map(|v| field(v, "text"))
        .collect();
    (!all.is_empty())
        .then(|| words_of(&format!("More than {by} has: {}", all.join(", ")), AMBER).w_full())
}

fn decide(
    s: &State,
    id: &str,
    d: &crate::proposal::Proposal,
    p: &Value,
    name: &str,
    by: &str,
    narrow: bool,
) -> El {
    let own = id.to_owned();
    if d.open.declining {
        let mut out = col().w_full().gap(8.);
        if let Some(note) = s.answers.get(id) {
            let (key, sent) = (own.clone(), own.clone());
            out = out.child(
                input(
                    note,
                    &format!("note-{id}"),
                    &format!("Tell {by} why, if you like"),
                )
                .w_full()
                .grow(0.)
                .single_line()
                .radius(9.)
                .fill(veil(0.06))
                .disabled(s.busy)
                .on_submit(move |s: &mut State, _| s.decide(&sent, "deny"))
                .on_edit_opt(move |s: &mut State| s.answers.get_mut(&key)),
            )
        }
        return out.child(
            line()
                .gap(8.)
                .child(
                    press(
                        &format!("deny-{id}"),
                        &format!("Don’t add {name}"),
                        true,
                        move |s| s.decide(&own, "deny"),
                    )
                    .disabled(s.busy),
                )
                .child(
                    press(
                        &format!("keep-{id}"),
                        "Back",
                        false,
                        edit(id, |o| o.declining = false),
                    )
                    .disabled(s.busy),
                ),
        );
    }
    let add = if narrow {
        format!("Add {name}")
    } else {
        format!("Add {name} to the team")
    };
    // Somebody with more reach than whoever asks isn't the obvious answer.
    let obvious = rows(&p["powers"]).is_empty();
    let row = line()
        .gap(8.)
        .child(
            press(&format!("create-{id}"), &add, obvious, move |s| {
                s.create_profile(&own)
            })
            .disabled(s.busy || d.name.text.trim().is_empty()),
        )
        .child(
            press(
                &format!("not-now-{id}"),
                "Not now",
                false,
                edit(id, |o| o.declining = true),
            )
            .fill(veil(0.))
            .disabled(s.busy),
        );
    let joins = joins(s, id, d, p);
    if narrow {
        col().w_full().gap(8.).child(joins).child(row)
    } else {
        line().w_full().child(row).child(space()).child(joins)
    }
}
/// Which project they join, or every one.
fn joins(s: &State, id: &str, d: &crate::proposal::Proposal, p: &Value) -> El {
    let mut out = line().gap(2.).role("group").label("Where they join");
    let Some(project) = p["project"].as_str() else {
        return out.child(label("Joins all projects", 12.5, 450., MUTED));
    };
    out = out.child(label("Joins", 12.5, 450., MUTED).pr(4.));
    for (key, words, on, here) in [
        ("project", project, d.project, true),
        ("user", "All projects", !d.project, false),
    ] {
        let id = id.to_owned();
        out = out.child(
            quiet(
                format!("{key}-{id}"),
                words,
                12.5,
                if on { WHITE } else { MUTED },
            )
            .fill(veil(if on { 0.08 } else { 0. }))
            .a11y_selected(on)
            .disabled(s.busy)
            .on_press(move |s: &mut State| {
                if let Some(d) = s.proposals.get_mut(&id) {
                    d.project = here
                }
            }),
        )
    }
    out
}

/// What became of it, in a line. `None` while it waits: the card is at the end of the thread.
pub(super) fn decided(s: &State, run: &str, id: &str, q: &Value) -> Option<El> {
    let short = field(&q["proposal"], "name").to_owned();
    let folder = s.team_path(run);
    let team = folder.as_ref().and_then(|p| s.teams.get(p));
    let mate = team.and_then(|t| rows(&t["profiles"]).iter().find(|p| p["name"] == *short));
    let name = mate.map_or_else(|| said_name("", &short), |p| called(p).to_owned());
    let out = line().gap(8.).max_w_full();
    Some(match (field(q, "state"), field(q, "answer")) {
        ("open", _) => return None,
        ("answered", "created") => {
            let face = json!({"name": short});
            let out = out
                .h(30.)
                .px(8.)
                .child(crate::avatar::feeling(
                    mate.unwrap_or(&face),
                    1.2,
                    crate::mood::Mood::Rest,
                ))
                .child(label(format!("{name} joined the team"), 13., 480., MUTED));
            match folder {
                Some(repo) => button(out, format!("joined-{id}"), format!("About {name}"), false)
                    .on_press(move |s: &mut State| s.meet(&repo, &short)),
                None => out,
            }
        }
        ("answered", _) => {
            let words = match field(q, "note") {
                "" => format!("{name} wasn’t added"),
                note => format!("{name} wasn’t added: “{note}”"),
            };
            out.child(words_of(&words, MUTED).shrink().min_w(0.))
        }
        _ => out.child(label(
            format!("{name} isn’t needed any more"),
            13.,
            480.,
            MUTED,
        )),
    })
}
