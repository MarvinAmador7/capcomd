//! One member of the team: who they are, a task for them, how they think, how they work and what they did.
//! Nothing here has a Save button: a choice is saved when it is made, text when it is left.
use super::{branch_menu::CHECK, tasks::RED, *};
use serde_json::json;

const WORK: usize = 5;

const RUNS: &[&str] = &[
    "harness.provider",
    "harness.auth",
    "harness.model",
    "harness.effort",
];
const MAY: &[&str] = &[
    "tools.mode",
    "harness.hostSandbox",
    "tools.allowed",
    "tools.disallowed",
    "sandbox.egress",
];
const TEAM: &[&str] = &[
    "children.allowSpawn",
    "children.allowedChildProfiles",
    "children.maxChildren",
    "children.maxDepth",
];
const LIMITS: &[&str] = &["limits.maxTurns", "limits.maxBudgetUsd", "limits.timeoutMs"];
/// Shown in the header.
const SAID: &[&str] = &[
    "identity.title",
    face::SEED,
    face::PARTS,
    "description",
    "skills",
];

/// Whose settings: the member on their page (`None`), or somebody proposed, by their request.
pub(super) type At<'a> = Option<&'a str>;

pub(super) fn open() -> El {
    col().w_full().growth(rune::GrowthSpec {
        spring: conversation::SNAP,
        ..Default::default()
    })
}
fn all<'a>(s: &'a State, at: At) -> &'a [Value] {
    match at {
        Some(p) => s.proposals.get(p).map_or(&[][..], |d| d.rows()),
        None => s
            .member_data
            .get("")
            .map_or(&[][..], |d| rows(&d["fields"])),
    }
}
fn drafts<'a>(s: &'a State, at: At) -> Option<&'a std::collections::HashMap<String, TextEdit>> {
    match at {
        Some(p) => s.proposals.get(p).map(|d| &d.fields),
        None => Some(&s.fields),
    }
}
fn draft<'a>(s: &'a mut State, at: At, id: &str) -> Option<&'a mut TextEdit> {
    match at {
        Some(p) => s.proposals.get_mut(p)?.fields.get_mut(id),
        None => s.fields.get_mut(id),
    }
}
/// A member's choice is saved as it is made; a proposal's waits until they are added.
pub(super) fn put(s: &mut State, at: At, id: &str, value: &str) {
    match at {
        Some(p) => {
            if let Some(d) = s.proposals.get_mut(p) {
                d.fields.insert(id.into(), TextEdit::new(value));
            }
        }
        None => s.set_field(id, value),
    }
}
fn key_of(at: At, id: &str) -> String {
    format!("field-{}{id}", at.unwrap_or(""))
}
pub(super) fn row_of<'a>(s: &'a State, at: At, id: &str) -> &'a Value {
    all(s, at)
        .iter()
        .find(|f| f["id"] == id)
        .unwrap_or(&Value::Null)
}
/// A field's text now, saved or not.
pub(super) fn now<'a>(s: &'a State, at: At, id: &str) -> &'a str {
    drafts(s, at)
        .and_then(|d| d.get(id))
        .map_or_else(|| field(row_of(s, at, id), "value"), |t| &t.text)
}
pub(super) fn plain(s: &State, at: At, id: &str) -> El {
    let key = key_of(at, id);
    let (own, whose) = (id.to_owned(), at.map(str::to_owned));
    let f = row_of(s, at, id);
    let Some(m) = drafts(s, at).and_then(|d| d.get(id)) else {
        return sub(field(f, "display")).shrink().min_w(0.);
    };
    prose(m, &key, field(f, "label"))
        .single_line()
        .on_edit_opt(move |s: &mut State| draft(s, whose.as_deref(), &own))
        .on_submit(|s: &mut State, _| s.settle())
        .on_focus_lost(|s: &mut State, _| s.settle())
}

pub(super) fn page(s: &State, accent: Color) -> El {
    let who = json!({"name": s.member, "title": now(s, None, "identity.title")});
    let name = called(&who).to_owned();
    let mut page = stack().max_w(680.).gap(18.).child(header(s));
    if let Some(e) = s.member_data.get("").and_then(|d| d["error"].as_str()) {
        page = page.child(sub(e))
    }
    page = page.child(
        stack()
            .gap(8.)
            .child(attach::target(
                s,
                goal_box(s, accent, Some(&name)),
                &crate::files::goal(),
            ))
            .child(sheet(s, &name)),
    );
    page = page.children(work(s)).child(source(s));
    scroll("member-page")
        .items_center()
        .px(24.)
        .py(36.)
        .child(page)
}

fn header(s: &State) -> El {
    let face = face::wearing(s, None, &s.member);
    let busy = s
        .member_data
        .get("/work")
        .is_some_and(|w| rows(&w["items"]).iter().any(|i| i["outcome"] == "running"));
    let mood = if busy {
        crate::mood::Mood::Write
    } else {
        crate::mood::Mood::Rest
    };
    let art = row()
        .size(68., 68.)
        .center()
        .radius(16.)
        .fill(veil(0.05))
        .border(0.5, veil(0.16))
        .child(crate::avatar::feeling(&face, 3.5, mood));
    let art = if face::can(s, None) {
        let open = face::on(s, None);
        button(art, "member-face", "Change face", false)
            .radius(16.)
            .fill(veil(0.05))
            .border(1.5, if open { ink(WHITE) } else { ink(0).alpha(0.) })
            .help("Change face")
            .expanded(open)
            .on_press(|s: &mut State| face::toggle(s, None))
    } else {
        art
    };
    let names = if s.fields.contains_key("identity.title") {
        let edit = |id: &'static str, hint: String, font: TextStyle, color: u32| {
            plain(s, None, id)
                .font(font)
                .color(ink(color))
                .placeholder(hint, ink(DIM))
                .w_full()
                .radius(8.)
                .hover_fill(veil(0.05))
        };
        col()
            .grow(1.)
            .shrink()
            .min_w(0.)
            .child(edit(
                "identity.title",
                s.member.clone(),
                TextStyle::new(23., 620.),
                WHITE,
            ))
            .child(edit(
                "description",
                "What are they for? A planner reads this to choose".into(),
                TextStyle::new(13.5, 430.),
                MUTED,
            ))
    } else {
        let p = s
            .member_data
            .get("")
            .map_or(&Value::Null, |d| &d["profile"]);
        let title = match field(p, "title") {
            "" => &s.member,
            t => t,
        };
        col()
            .grow(1.)
            .shrink()
            .min_w(0.)
            .gap(4.)
            .px(6.)
            .child(label(title, 23., 620., WHITE))
            .child(label(field(p, "description"), 13.5, 430., MUTED))
    };
    line()
        .w_full()
        .gap(12.)
        .child(tool("back", "Back", &LEFT, false, State::back))
        .child(art)
        .child(names)
}

/// Under the task: their soul, then what else they read and how they are set up, each a line that opens in place.
fn sheet(s: &State, name: &str) -> El {
    let rule = || {
        col()
            .w_full()
            .px(12.)
            .child(el().w_full().h(1.).fill(veil(0.07)))
    };
    let mut out = open()
        .key("member-sheet")
        .radius(16.)
        .continuous_corners()
        .fill(veil(0.045))
        .border(0.5, veil(0.10))
        .padding(6.)
        .child(soul::editor(s, name))
        .child(rule());
    if let Some(always) = skills::always(s, name) {
        out = out.child(always).child(rule())
    }
    if let Some(reads) = soul::reads(s, name) {
        out = out.child(reads).child(rule())
    }
    out.child(summary(s)).children(
        s.member_open
            .settings
            .then(|| settings(s, None, s.member_open.rest, |s| s.member_open.rest = true)),
    )
}

/// How they work, in a line: only what a reader would act on.
pub(super) fn said(s: &State, at: At) -> String {
    let set = |id: &str| !now(s, at, id).is_empty();
    let agent = row_of(s, at, "harness.provider");
    let picked = rows(&agent["choices"])
        .iter()
        .find(|c| field(c, "value") == now(s, at, "harness.provider"));
    let mut out = vec![
        picked
            .map_or(field(agent, "display"), |c| field(c, "label"))
            .to_owned(),
    ];
    out.push(if set("harness.model") {
        models(s, at)
            .into_iter()
            .find(|(id, _)| *id == now(s, at, "harness.model"))
            .map_or_else(|| now(s, at, "harness.model").to_owned(), |(_, name)| name)
    } else {
        "default model".into()
    });
    if set("harness.effort") {
        out.push(format!("{} effort", now(s, at, "harness.effort")))
    }
    let denied = listed(now(s, at, "tools.disallowed"));
    out.push(
        if now(s, at, "tools.mode") == "orchestrate" {
            "plans and delegates"
        } else if denied.iter().any(|t| t == "Edit") && denied.iter().any(|t| t == "Write") {
            "reads, never edits"
        } else if set("tools.allowed") {
            "chosen tools only"
        } else if now(s, at, "harness.hostSandbox") == "agent" {
            "sandboxed on This Mac"
        } else {
            "every tool"
        }
        .into(),
    );
    if now(s, at, "children.allowSpawn") == "true" {
        let n = listed(now(s, at, "children.allowedChildProfiles")).len();
        out.push(match n {
            0 => "brings in nobody".into(),
            1 => "brings in 1 other".into(),
            n => format!("brings in {n} others"),
        })
    } else if at.is_some() {
        out.push("works alone".into())
    }
    for id in LIMITS {
        if set(id) {
            out.push(match *id {
                "limits.maxTurns" if at.is_some() => format!("up to {} turns", now(s, at, id)),
                "limits.maxTurns" => format!("{} turns", now(s, at, id)),
                "limits.maxBudgetUsd" => format!("${}", now(s, at, id)),
                _ => format!("{} min", now(s, at, id)),
            })
        }
    }
    out.retain(|w| !w.is_empty());
    out.join(" · ")
}
fn summary(s: &State) -> El {
    if row_of(s, None, "harness.provider").is_null() {
        return col().h(42.);
    }
    soul::fold(
        "member-settings",
        "Settings",
        &said(s, None),
        s.member_open.settings,
        |s| s.member_open.settings = !s.member_open.settings,
    )
}

pub(super) fn settings(s: &State, at: At, more: bool, f: impl Fn(&mut State) + 'static) -> El {
    let own = at.unwrap_or("");
    let part = |words: &str, ids: &[&str]| {
        let mut out = col()
            .key(format!("part-{words}"))
            .w_full()
            .px(10.)
            .pt(12.)
            .gap(4.)
            .child(label(words, 11., 610., DIM).role("heading"));
        for id in ids {
            let f = row_of(s, at, id);
            // Who and how many mean nothing to somebody who works alone.
            if f.is_null() || (id.starts_with("children.") && *id != TEAM[0] && !leads(s, at)) {
                continue;
            }
            out = out.child(setting(s, at, f))
        }
        out
    };
    let mut out = open()
        .key(format!("member-settings-open{own}"))
        .pb(8.)
        .child(part("Runs on", RUNS))
        .child(part("May do", MAY))
        .child(part("Team", TEAM))
        .child(part("Limits", LIMITS));
    let shown = [RUNS, MAY, TEAM, LIMITS, SAID].concat();
    let rest: Vec<_> = all(s, at)
        .iter()
        .map(|f| field(f, "id"))
        .filter(|id| !shown.contains(id))
        .collect();
    if more {
        out = out.child(part("Everything else", &rest))
    } else if !rest.is_empty() {
        out = out.child(line().px(2.).pt(8.).child(chip(
            &format!("member-rest{own}"),
            "Everything else",
            false,
            f,
        )))
    }
    out
}
fn leads(s: &State, at: At) -> bool {
    now(s, at, TEAM[0]) == "true"
}
fn setting(s: &State, at: At, f: &Value) -> El {
    let id = field(f, "id");
    let help = field(f, "help").to_owned();
    let name = match id {
        "children.allowSpawn" => "Brings in others",
        "children.allowedChildProfiles" => "Who",
        _ => field(f, "label"),
    };
    let mut row = line().w_full().min_h(32.).gap(12.).items_start().child(
        line()
            .w(126.)
            .min_w(126.)
            .h(30.)
            .child(label(name, 12.5, 450., MUTED))
            .help(help),
    );
    row = if drafts(s, at).is_some_and(|d| d.contains_key(id)) {
        row.child(control(s, at, f))
    } else {
        // Locked: another file sets it, or it is only told.
        row.child(line().h(30.).shrink().min_w(0.).child(label(
            field(f, "display"),
            12.5,
            450.,
            DIM,
        )))
    };
    row
}

/// The models its agent offers, the CLI's own choice first.
fn models(s: &State, at: At) -> Vec<(String, String)> {
    let provider = now(s, at, "harness.provider");
    rows(&s.options["drivers"])
        .iter()
        .find(|d| d["provider"] == provider)
        .map_or(&[][..], |d| rows(&d["models"]))
        .iter()
        .map(|m| (field(m, "id").to_owned(), title(m).to_owned()))
        .filter(|(id, _)| !id.is_empty())
        .collect()
}
fn control(s: &State, at: At, f: &Value) -> El {
    let id = field(f, "id");
    let value = now(s, at, id);
    let shown = field(f, "display");
    let mut choices: Vec<(String, String)> = match (id, field(f, "type")) {
        ("harness.model", _) => models(s, at),
        (_, "toggle") => vec![("true".into(), "Yes".into()), ("false".into(), "No".into())],
        (_, "choice") => rows(&f["choices"])
            .iter()
            .map(|c| (field(c, "value").into(), field(c, "label").into()))
            .collect(),
        _ => vec![],
    };
    if id == "children.allowedChildProfiles" {
        return people(s, at, value);
    }
    if choices.is_empty() {
        let shown = match id {
            "tools.allowed" if row_of(s, at, id)["source"] != "inherited" => "Every tool",
            "sandbox.egress" => "Any site",
            _ => shown,
        };
        let mut text = plain(s, at, id)
            .font(TextStyle::new(12.5, 450.))
            .placeholder(shown.to_owned(), ink(DIM))
            .w_full()
            .radius(8.)
            .fill(veil(0.05));
        if timed(f) {
            text = text.help("In minutes")
        }
        return col().grow(1.).shrink().min_w(0.).child(text);
    }
    if matches!(id, "harness.model" | "harness.effort") {
        // A model this list doesn't know is still what they run.
        if !value.is_empty() && !choices.iter().any(|(v, _)| v == value) {
            choices.insert(0, (value.into(), value.into()))
        }
        choices.insert(0, (String::new(), "Default".into()))
    }
    let mut group = line()
        .key(key_of(at, id))
        .role("group")
        .label(field(f, "label").to_owned())
        .grow(1.)
        .shrink()
        .min_w(0.)
        .gap(2.)
        .wrap();
    for (i, (v, words)) in choices.into_iter().enumerate() {
        // Unset, the profile runs with what it is told it has.
        let on = value == v || (value.is_empty() && !v.is_empty() && words.starts_with(shown));
        let short = match (id, v.as_str()) {
            ("tools.mode", "execute") => "Does the work",
            ("tools.mode", "orchestrate") => "Plans and delegates",
            _ => &words,
        }
        .to_owned();
        let (own, whose) = (id.to_owned(), at.map(str::to_owned));
        group = group.child(
            button(
                line().h(30.).px(9.).child(label(
                    &short,
                    12.5,
                    470.,
                    if on { WHITE } else { MUTED },
                )),
                format!("{}-{i}", key_of(at, id)),
                short.clone(),
                on,
            )
            .a11y_selected(on)
            .help(words)
            .on_press(move |s: &mut State| {
                let at = whose.as_deref();
                if own == "harness.provider" && now(s, at, &own) != v {
                    // Another agent has its own models and levels.
                    for id in ["harness.model", "harness.effort"] {
                        if let Some(d) = draft(s, at, id) {
                            *d = TextEdit::default()
                        }
                    }
                }
                put(s, at, &own, &v)
            }),
        )
    }
    group
}
/// Who they may bring in: the rest of the team, each one a press.
fn people(s: &State, at: At, value: &str) -> El {
    let chosen = listed(value);
    let path = at.and_then(|p| s.team_path(&s.asked_in(p)));
    let team = path.map_or(s.team(), |p| s.teams.get(&p).unwrap_or(&Value::Null));
    let mut out = line()
        .key(key_of(at, "children.allowedChildProfiles"))
        .role("group")
        .label("Who they bring in")
        .grow(1.)
        .shrink()
        .min_w(0.)
        .gap(2.)
        .wrap();
    for p in rows(&team["profiles"])
        .iter()
        .filter(|p| at.is_some() || p["name"] != *s.member)
    {
        let whose = at.map(str::to_owned);
        let name = field(p, "name").to_owned();
        let on = chosen.contains(&name);
        let mut next: Vec<_> = chosen.iter().filter(|n| **n != name).cloned().collect();
        if !on {
            next.push(name.clone())
        }
        let mut face = line()
            .h(30.)
            .gap(6.)
            .px(8.)
            .child(crate::avatar::feeling(p, 1., crate::mood::Mood::Rest))
            .child(label(called(p), 12.5, 470., if on { WHITE } else { MUTED }));
        if on {
            face = face.child(icon(&CHECK, 11.).color(ink(WHITE)))
        }
        out = out.child(
            button(
                face,
                format!("brings-{}{name}", at.unwrap_or("")),
                called(p),
                on,
            )
            .a11y_selected(on)
            .on_press(move |s: &mut State| {
                put(
                    s,
                    whose.as_deref(),
                    "children.allowedChildProfiles",
                    &next.join(", "),
                )
            }),
        )
    }
    out
}

fn work(s: &State) -> Option<El> {
    let items = rows(&s.member_data.get("/work")?["items"]);
    if items.is_empty() {
        return None;
    }
    let many = if s.member_open.work {
        items.len()
    } else {
        WORK
    };
    let mut out = open()
        .key("member-work")
        .child(line().px(10.).pb(4.).child(sub("Recent work")));
    for v in items.iter().take(many) {
        let (run, id) = (field(v, "runId").to_owned(), field(v, "agentId").to_owned());
        let (words, color) = match field(v, "outcome") {
            "running" => ("Working", ACCENT),
            "merged" => ("Merged", GREEN),
            "passed" => ("Passed", GREEN),
            "found_issues" => ("Found issues", AMBER),
            "failed" => ("Failed", RED),
            "cancelled" => ("Stopped", DIM),
            _ => ("", DIM),
        };
        let at = v["endedAt"].as_i64().or(v["updatedAt"].as_i64());
        let when = at.map_or(String::new(), |at| tasks::ago(steps::now() - at));
        out = out.child(
            button(
                line()
                    .w_full()
                    .h(36.)
                    .gap(10.)
                    .px(10.)
                    .child(
                        label(title(v), 13.5, 450., WHITE)
                            .grow(1.)
                            .shrink()
                            .min_w(0.),
                    )
                    .child(label(words, 12., 480., color))
                    .child(
                        row()
                            .w(30.)
                            .child(space())
                            .child(label(when, 12., 450., DIM)),
                    ),
                format!("work-{run}-{id}"),
                title(v),
                false,
            )
            .on_press(move |s: &mut State| {
                s.open(run.clone());
                s.select_agent(id.clone())
            }),
        )
    }
    if items.len() > many {
        out = out.child(
            line()
                .px(2.)
                .child(chip("more-work", "Show more", false, |s| {
                    s.member_open.work = true
                })),
        )
    }
    Some(out)
}

/// Where all this is kept.
fn source(s: &State) -> El {
    let path = s
        .member_data
        .get("")
        .map_or("", |d| field(d, "writesTo"))
        .to_owned();
    if path.is_empty() {
        return line().px(10.).child(sub(if s.member_data.contains_key("") {
            "Comes with capcomd"
        } else {
            ""
        }));
    }
    let name = path.rsplit('/').next().unwrap_or_default().to_owned();
    line().px(2.).child(
        button(
            line().h(28.).px(8.).child(label(name, 12., 450., DIM)),
            "member-file",
            "Show in Finder",
            false,
        )
        .help("Show in Finder")
        .on_press(move |s: &mut State, tx: &mut Tx| {
            if let Err(e) = tx.reveal_path(&path) {
                s.error = e.to_string()
            }
        }),
    )
}
