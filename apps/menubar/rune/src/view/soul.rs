//! An agent's soul: who it is and how it works, in one text the user writes. Here is where it is read and written, what
//! else its agent reads, the move of a project's prompts into souls, and the one an agent in a thread started with.
use super::{tasks::RED, *};
use serde_json::json;

/// What a line is in a comparison: the same, gone, or new.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Line {
    Same,
    Gone,
    New,
}
/// A text's lines, each sentence apart: a paragraph is often one long line, and one word of it changed.
pub(super) fn sentences(text: &str) -> Vec<&str> {
    let mut out = vec![];
    for line in text.trim_end().lines() {
        let mut rest = line;
        while let Some(at) = [". ", "? ", "! "].iter().filter_map(|e| rest.find(e)).min() {
            out.push(&rest[..=at]);
            rest = rest[at + 1..].trim_start()
        }
        out.push(rest)
    }
    out
}
/// What changed between two texts, sentence by sentence, with one of what surrounds it. `None`: some lines are left out.
pub(crate) fn changes<'a>(old: &'a str, new: &'a str) -> Vec<Option<(Line, &'a str)>> {
    let (a, b) = (sentences(old), sentences(new));
    // The longest run of lines both have, from each place on.
    let mut both = vec![vec![0u16; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            both[i][j] = if a[i] == b[j] {
                both[i + 1][j + 1] + 1
            } else {
                both[i + 1][j].max(both[i][j + 1])
            }
        }
    }
    let (mut i, mut j, mut all) = (0, 0, vec![]);
    while i < a.len() || j < b.len() {
        if i < a.len() && j < b.len() && a[i] == b[j] {
            all.push((Line::Same, a[i]));
            (i, j) = (i + 1, j + 1)
        } else if j == b.len() || (i < a.len() && both[i + 1][j] >= both[i][j + 1]) {
            all.push((Line::Gone, a[i]));
            i += 1
        } else {
            all.push((Line::New, b[j]));
            j += 1
        }
    }
    let near = |n: usize| {
        all[n.saturating_sub(1)..(n + 2).min(all.len())]
            .iter()
            .any(|(l, _)| *l != Line::Same)
    };
    let mut out: Vec<Option<(Line, &str)>> = vec![];
    for (n, l) in all.iter().enumerate() {
        if near(n) {
            out.push(Some(*l))
        } else if !matches!(out.last(), Some(None)) {
            out.push(None)
        }
    }
    out
}
fn compared(old: &str, new: &str) -> El {
    let mut out = col().w_full().py(4.).role("group").label("What changed");
    for l in changes(old, new) {
        let Some((kind, words)) = l else {
            out = out.child(row().h(20.).px(12.).child(label("⋯", 12.5, 450., DIM)));
            continue;
        };
        let (sign, tone, fill) = match kind {
            Line::Same => ("", MUTED, ink(0).alpha(0.)),
            Line::Gone => ("−", WHITE, ink(RED).alpha(0.13)),
            Line::New => ("+", WHITE, ink(GREEN).alpha(0.12)),
        };
        if words.is_empty() && kind == Line::Same {
            out = out.child(col().h(8.));
            continue;
        }
        out = out.child(
            row()
                .w_full()
                .px(12.)
                .py(4.)
                .gap(10.)
                .items_start()
                .fill(fill)
                .child(
                    label(
                        sign,
                        13.,
                        500.,
                        if kind == Line::Gone { RED } else { GREEN },
                    )
                    .w(9.)
                    .min_w(9.),
                )
                .child(words_of(words, tone).w(0.).grow(1.).shrink().min_w(0.)),
        )
    }
    out
}

pub(super) fn words_of(text: &str, tone: u32) -> El {
    rune::text(text.to_owned())
        .font(TextStyle::new(13.5, 420.).lh(21.))
        .color(ink(tone))
        .wrap()
}
/// A text in paragraphs, to read.
fn prose_of(text: &str, tone: u32) -> El {
    let mut out = col().w_full().gap(10.);
    // Paragraphs are apart by an empty line or, in a text with none, by the line itself.
    let apart = if text.contains("\n\n") { "\n\n" } else { "\n" };
    for p in text.split(apart).map(str::trim).filter(|p| !p.is_empty()) {
        out = out.child(words_of(p, tone).w_full())
    }
    out
}
fn head(name: impl Into<String>, right: El) -> El {
    line()
        .w_full()
        .min_h(28.)
        .px(12.)
        .child(label(name.into(), 12.5, 530., MUTED).shrink().min_w(0.))
        .child(space())
        .child(right)
}
pub(super) fn press(key: &str, name: &str, solid: bool, f: impl Fn(&mut State) + 'static) -> El {
    let b = button(
        line()
            .h(28.)
            .px(11.)
            .child(label(name, 12.5, 550., if solid { GROUND } else { WHITE })),
        key,
        name,
        false,
    )
    .radius(8.);
    if solid {
        b.fill(ink(WHITE)).hover_fill(ink(0xdcdce0))
    } else {
        b.fill(veil(0.09))
    }
    .on_press(f)
}
fn foot(said: &str, buttons: Vec<El>) -> El {
    line()
        .w_full()
        .px(12.)
        .pt(6.)
        .pb(4.)
        .gap(7.)
        .child(label(said, 12.5, 450., MUTED).shrink().min_w(0.))
        .child(space())
        .children(buttons)
}

/// Who they are and how they work. The first thing on their page, open to be written in.
pub(super) fn editor(s: &State, name: &str) -> El {
    let sheet = || col().key("soul").w_full().py(6.);
    let Some(data) = s.member_data.get("/soul") else {
        return sheet().h(150.);
    };
    if let Some(e) = data["error"].as_str() {
        return sheet().child(line().px(12.).py(8.).child(sub(e)));
    }
    let file = match (field(data, "kind"), field(data, "file")) {
        ("file", f) if !f.is_empty() => f,
        ("none", _) => "SOUL.md",
        _ => "Soul",
    };
    let text = crate::soul_text(data);
    let note = |words: &str, tone: u32| label(words, 12.5, 450., tone);
    if s.member_open.clash {
        return sheet()
            .child(head(file, note("Changed on disk", AMBER)))
            .child(compared(&s.soul.text, text))
            .child(foot(
                "",
                vec![
                    press("soul-mine", "Keep mine", false, |s| s.settle_clash(true)),
                    press("soul-theirs", "Use the new one", true, |s| {
                        s.settle_clash(false)
                    }),
                ],
            ));
    }
    if data["blocked"] == true {
        return sheet()
            .child(head(file, note("Waiting for you", AMBER)))
            .child(col().w_full().px(12.).py(4.).child(prose_of(text, WHITE)))
            .child(foot(
                &format!("{name} can’t start until you approve this"),
                vec![press("soul-approve", "Approve", true, State::approve_soul)],
            ));
    }
    if data["waiting"] == true {
        let before = data["approved"].as_str();
        let (was, is) = match before {
            Some(b) => (b.to_owned(), text.to_owned()),
            // Its soul is as it was; its profile now adds words after it.
            None => (
                text.to_owned(),
                format!("{}\n{}", text.trim_end(), field(data, "also")),
            ),
        };
        // The prompt that replaces the agent’s own waits with it.
        let is = match data["system"].as_str() {
            Some(p) => format!("{}\n\nSystem prompt\n{p}", is.trim_end()),
            None => is,
        };
        let mut buttons = vec![];
        if let Some(b) = before.filter(|_| data["editable"] == true) {
            let b = b.to_owned();
            buttons.push(press("soul-undo", "Undo", false, move |s| {
                s.write_soul(b.clone())
            }))
        }
        buttons.push(press("soul-approve", "Approve", true, State::approve_soul));
        return sheet()
            .child(head(file, note("Waiting for you", AMBER)))
            .child(compared(&was, &is))
            .child(foot("New threads use the last one you approved", buttons));
    }
    if let Some(from) = data["from"].as_str() {
        let team = s.team();
        let owner = rows(&team["profiles"])
            .iter()
            .find(|p| p["name"] == from)
            .cloned()
            .unwrap_or_else(|| json!({"name":from}));
        let copy = text.to_owned();
        let mut right =
            line()
                .gap(8.)
                .child(crate::avatar::feeling(&owner, 1., crate::mood::Mood::Rest));
        if data["editable"] == true {
            right = right.child(press("soul-copy", "Make a copy", false, move |s| {
                s.write_soul(copy.clone())
            }))
        }
        return sheet()
            .child(head(format!("{}’s soul", called(&owner)), right))
            .child(col().w_full().px(12.).py(4.).child(prose_of(text, MUTED)));
    }
    if data["editable"] != true {
        let why = field(data, "why");
        return sheet()
            .child(head(file, note("Read only", DIM)).help(why.to_owned()))
            .child(col().w_full().px(12.).py(4.).child(if text.is_empty() {
                sub(why)
            } else {
                prose_of(text, MUTED)
            }));
    }
    let draft = field(data, "kind") == "none";
    let right = if draft {
        line()
            .gap(8.)
            .child(note("A starter, not in use yet", MUTED))
            .child(press("soul-use", "Use it", false, |s| {
                s.write_soul(s.soul.text.clone())
            }))
    } else if s.member_open.saved && s.soul.text == text {
        note("Saved. Applies to new threads", MUTED)
    } else {
        note("Applies to new threads", MUTED)
    };
    let write = prose(&s.soul, "soul-text", &format!("{name}’s soul"))
        .font(TextStyle::new(13.5, 420.).lh(21.))
        .placeholder(format!("You are {name}. You…"), ink(DIM))
        .on_edit(|s: &mut State| &mut s.soul)
        .on_focus_lost(|s: &mut State, _| s.settle());
    sheet()
        .child(head(file, right))
        .child(col().w_full().px(6.).child(area(write, 84., 24)))
}

/// As tall as what is in it, up to a height; then it scrolls.
fn within(key: &str, height: f32) -> El {
    col()
        .key(key.to_owned())
        .w_full()
        .max_h(height)
        .scroll(ScrollSpec::default())
}
struct Read {
    id: String,
    title: String,
    what: String,
    by: String,
    text: String,
}
/// What an agent of theirs reads before its task, its skills as one.
fn read_list(s: &State, name: &str) -> Vec<Read> {
    let project = s.prefs.repo.rsplit('/').next().unwrap_or_default();
    let mut out: Vec<Read> = vec![];
    for i in rows(&s.member_data.get("/reads").unwrap_or(&Value::Null)["items"]) {
        let (id, title, text) = (field(i, "id"), field(i, "title"), field(i, "text"));
        let by = match field(i, "by") {
            "you" => "Yours",
            "project" => project,
            other => other,
        };
        if id.starts_with("skill:") {
            if let Some(all) = out.iter_mut().find(|r| r.id == "skills") {
                all.what += &format!(", {title}");
                all.text += &format!("\n\n{title}\n\n{text}");
                continue;
            }
            out.push(Read {
                id: "skills".into(),
                title: "Skills".into(),
                what: title.into(),
                by: by.into(),
                text: format!("{title}\n\n{text}"),
            });
            continue;
        }
        let what = match id {
            "soul" => "Identity and way of working".into(),
            "prompt" => "More from their profile".into(),
            "system" => "Replaces the agent’s own instructions".into(),
            "team" if text.contains("bring in") => format!("Who {name} can bring in, and for what"),
            "team" => format!("Who {name} is here"),
            "rules" if text.contains("capcomd_spawn") => {
                "How to hand out work, check it and land it".into()
            }
            "rules" => "How to work, report and ask".into(),
            _ => "How this project is built and tested".into(),
        };
        out.push(Read {
            id: id.into(),
            title: title.into(),
            what,
            by: by.into(),
            text: text.into(),
        })
    }
    out
}

/// One line that opens in place: a name, and what is behind it.
pub(super) fn fold(
    key: &'static str,
    name: &str,
    said: &str,
    open: bool,
    f: impl Fn(&mut State) + 'static,
) -> El {
    button(
        line()
            .w_full()
            .h(42.)
            .gap(9.)
            .px(12.)
            .child(label(name, 13., 530., WHITE))
            .child(label(said, 12.5, 440., MUTED).grow(1.).shrink().min_w(0.))
            .child(icon(if open { &DOWN } else { &RIGHT }, 14.).color(ink(DIM))),
        key,
        name.to_owned(),
        false,
    )
    .a11y_value(said.to_owned())
    .expanded(open)
    .on_press(f)
}
pub(super) fn reads(s: &State, name: &str) -> Option<El> {
    let list = read_list(s, name);
    if list.is_empty() {
        return None;
    }
    let said = list
        .iter()
        .map(|r| r.title.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    let on = s.member_open.reads;
    let mut out = col().key("reads").w_full().child(fold(
        "member-reads",
        &format!("What {name} reads"),
        if on { "" } else { &said },
        on,
        |s| {
            s.member_open.reads = !s.member_open.reads;
            s.member_open.read = None
        },
    ));
    if !on {
        return Some(out);
    }
    if let Some(r) = s
        .member_open
        .read
        .as_ref()
        .and_then(|id| list.iter().find(|r| r.id == *id))
    {
        let by = match r.by.as_str() {
            "Yours" => "Written by you".to_owned(),
            by => format!("Written by {by}"),
        };
        return Some(
            out.child(
                line()
                    .w_full()
                    .h(36.)
                    .px(6.)
                    .child(tool("read-back", "Back to the list", &LEFT, false, |s| {
                        s.member_open.read = None
                    }))
                    .child(label(&r.title, 13., 530., WHITE))
                    .child(space())
                    .child(label(by, 12.5, 440., DIM).pr(6.)),
            )
            .child(
                within(&format!("read-{}", r.id), 380.).w_full().child(
                    col()
                        .w_full()
                        .px(12.)
                        .pb(14.)
                        .child(prose_of(&r.text, MUTED)),
                ),
            ),
        );
    }
    for (n, r) in list.into_iter().enumerate() {
        let id = r.id.clone();
        out = out.child(
            button(
                line()
                    .w_full()
                    .h(38.)
                    .gap(10.)
                    .px(12.)
                    .child(label((n + 1).to_string(), 12., 430., DIM).w(10.).min_w(10.))
                    .child(label(&r.title, 13., 480., WHITE).w(122.).min_w(122.))
                    .child(
                        label(&r.what, 12.5, 430., MUTED)
                            .grow(1.)
                            .shrink()
                            .min_w(0.),
                    )
                    .child(label(&r.by, 12., 430., DIM).max_w(110.))
                    .child(icon(&RIGHT, 13.).color(ink(DIM))),
                format!("read-{id}"),
                format!("Read {}", r.title),
                false,
            )
            .on_press(move |s: &mut State| s.member_open.read = Some(id.clone())),
        )
    }
    Some(out.pb(6.))
}

/// On the team's page: words still kept in profiles.
pub(super) fn offer(s: &State) -> Option<El> {
    let n = rows(&s.souls["items"]).len();
    (n > 0).then(|| {
        line()
            .key("souls-offer")
            .w_full()
            .min_h(46.)
            .px(14.)
            .gap(10.)
            .radius(12.)
            .fill(veil(0.045))
            .child(
                label(
                    if n == 1 {
                        format!(
                            "In {}, one agent’s soul is still inside its profile",
                            s.folder()
                        )
                    } else {
                        format!(
                            "In {}, {n} agents’ souls are still inside their profiles",
                            s.folder()
                        )
                    },
                    13.,
                    470.,
                    WHITE,
                )
                .shrink()
                .min_w(0.),
            )
            .child(space())
            .child(press("souls-open", "See the move", false, |s| {
                s.go(Page::Souls)
            }))
    })
}

/// The move, before it is made: each agent's file now, and its two files after.
pub(super) fn moving(s: &State) -> El {
    let items = rows(&s.souls["items"]);
    let n = items.len();
    let who = |i: &Value| {
        let team = s.team();
        rows(&team["profiles"])
            .iter()
            .find(|p| p["name"] == i["name"])
            .cloned()
            .unwrap_or_else(|| i.clone())
    };
    let title = if n == 1 {
        "Give one agent its own soul".to_owned()
    } else {
        format!("Give {n} agents their own soul")
    };
    let top = line()
        .w_full()
        .gap(8.)
        .child(tool("back", "Back", &LEFT, false, State::back))
        .child(
            col()
                .shrink()
                .min_w(0.)
                .gap(3.)
                .child(label(title, 18., 600., WHITE).role("heading"))
                .child(label(
                    "Their words move from the profile to SOUL.md, unchanged.",
                    13.,
                    430.,
                    MUTED,
                )),
        )
        .child(space())
        .child(press("souls-later", "Not now", false, State::back))
        .child(
            press(
                "souls-move",
                &if n == 1 {
                    "Move it".to_owned()
                } else {
                    format!("Move all {n}")
                },
                true,
                State::move_souls,
            )
            .disabled(s.busy),
        );
    let mut names = col().w_full().gap(2.);
    for (at, i) in items.iter().enumerate() {
        let on = at == s.soul_shown;
        let p = who(i);
        let role = field(i, "title")
            .split_once(" · ")
            .map_or("", |(_, r)| r)
            .to_owned();
        names = names.child(
            button(
                line()
                    .w_full()
                    .h(38.)
                    .px(9.)
                    .gap(9.)
                    .child(crate::avatar::feeling(&p, 1., crate::mood::Mood::Rest))
                    .child(label(called(&p), 13., 520., WHITE))
                    .child(label(role, 12.5, 430., MUTED).grow(1.).shrink().min_w(0.)),
                format!("soul-{}", field(i, "name")),
                called(&p),
                on,
            )
            .a11y_selected(on)
            .on_press(move |s: &mut State| s.soul_shown = at),
        )
    }
    for l in rows(&s.souls["left"]) {
        names = names.child(
            line()
                .h(34.)
                .px(9.)
                .child(sub(format!("{} stays as it is", field(l, "name"))))
                .help(field(l, "why").to_owned()),
        )
    }
    let file = |f: &Value| {
        let name = field(f, "file");
        let text = field(f, "text").trim_end();
        let shown = if name.ends_with(".md") {
            prose_of(text, WHITE)
        } else {
            rune::text(text.to_owned())
                .font(TextStyle::new(12., 400.).lh(18.).mono())
                .color(ink(MUTED))
                .wrap()
                .w_full()
        };
        col()
            .w_full()
            .gap(8.)
            .padding(14.)
            .radius(10.)
            .fill(ink(0).alpha(0.22))
            .child(label(name, 12., 520., WHITE))
            .child(shown)
    };
    let side = |name: &str, files: Vec<&Value>| {
        col()
            .w(0.)
            .grow(1.)
            .shrink()
            .min_w(0.)
            .gap(8.)
            .child(label(name, 12.5, 530., MUTED).role("heading"))
            .children(files.into_iter().map(file))
    };
    let shown = items.get(s.soul_shown).or(items.first());
    let part = |width: Option<f32>, inside: El| {
        let c = col().h_full().min_h(0.);
        match width {
            Some(w) => c.w(w).min_w(w),
            None => c.w(0.).grow(1.).shrink().min_w(0.),
        }
        .child(inside)
    };
    let both = shown.map(|i| {
        scroll(&format!("soul-files-{}", field(i, "name"))).child(
            row()
                .w_full()
                .gap(14.)
                .items_start()
                .child(side("Now", vec![&i["now"]]))
                .child(side("After", rows(&i["after"]).iter().collect())),
        )
    });
    col()
        .w_full()
        .h_full()
        .padding(28.)
        .gap(20.)
        .child(top)
        .child(
            row()
                .w_full()
                .h(0.)
                .grow(1.)
                .min_h(0.)
                .gap(18.)
                .items_start()
                .child(part(Some(240.), scroll("soul-names").child(names)))
                .children(both.map(|b| part(None, b))),
        )
}
/// From a face in a thread: whose it is, and the soul they started with.
pub(super) fn card(s: &State, cx: &Cx<State>) -> Option<El> {
    let (face, agent, open) = s.soul_card.as_ref()?;
    let a = s
        .crew(s.run_of(agent))
        .iter()
        .find(|a| a["id"] == **agent)?
        .clone();
    let profile = field(&a, "profile").to_owned();
    let (name, role) = {
        let t = who_title(s, &a);
        t.split_once(" · ")
            .map_or((t.clone(), String::new()), |(n, r)| (n.into(), r.into()))
    };
    let soul = &s.agent_soul;
    let at = steps::millis(field(soul, "at"));
    let from = match (soul.is_null(), soul["text"].is_null()) {
        (true, _) => String::new(),
        (_, true) => "Started without a soul".into(),
        _ => at.map_or("Soul".into(), |at| match tasks::ago(steps::now() - at) {
            t if t == "now" => "Soul from just now".into(),
            t => format!("Soul from {t} ago"),
        }),
    };
    let changed = soul["changed"] == true;
    let mut out = dropdown(
        cx,
        "soul-card",
        face,
        if *open { 460. } else { 330. },
        false,
        false,
        130.,
    )
    .role("dialog")
    .label(format!("About {name}"))
    .modal(true, |s: &mut State| s.soul_card = None)
    .child(
        line()
            .h(34.)
            .px(8.)
            .gap(9.)
            .child(crate::avatar::bot(&a))
            .child(label(&name, 13.5, 570., WHITE))
            .child(label(role, 12.5, 430., MUTED).shrink().min_w(0.)),
    )
    .child(
        line()
            .min_h(28.)
            .px(8.)
            .child(label(from, 12.5, 430., MUTED))
            .child(space())
            .children(changed.then(|| label("Edited since", 12.5, 500., AMBER))),
    );
    if *open {
        out = out.child(
            within("soul-since", 300.)
                .w_full()
                .child(compared(field(soul, "text"), field(soul, "now"))),
        )
    }
    let mut buttons = line().padding(6.).gap(6.);
    if changed && !open {
        buttons = buttons.child(press("soul-since-open", "See what changed", false, |s| {
            if let Some(c) = &mut s.soul_card {
                c.2 = true
            }
        }))
    }
    if !profile.is_empty() {
        let id = agent.clone();
        buttons = buttons.child(press(
            "soul-member",
            &format!("Open {name}"),
            false,
            move |s| {
                let run = s.run_of(&id).to_owned();
                if let Some(repo) = s.team_path(&run) {
                    s.prefs.repo = repo
                }
                s.edit_member(profile.clone())
            },
        ))
    }
    Some(out.child(buttons))
}
fn who_title(s: &State, a: &Value) -> String {
    let run = s.run_of(field(a, "id")).to_owned();
    let team = s.team_path(&run).and_then(|p| s.teams.get(&p));
    team.and_then(|t| {
        rows(&t["profiles"])
            .iter()
            .find(|p| p["name"] == a["profile"])
            .map(|p| field(p, "title"))
            .filter(|t| !t.is_empty())
    })
    .unwrap_or_else(|| who(a))
    .to_owned()
}
