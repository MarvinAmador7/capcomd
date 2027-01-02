//! Every agent across the projects: who needs you, what is moving, what came back, and who is free.
//! One row per thread. An empty section isn't there.
use super::{tasks::RED, *};
use serde_json::json;

/// How many results show before the rest folds, when all of the rest is fine.
const FINE: usize = 6;
const OLD: usize = 40;
glyph!(PAGE, "M7 3.5h6.5L18 8v12.500H6V3.500ZM13 4v4.500h4.500");

/// An agent as the app knows it: with its team's name and face when its thread is loaded.
fn known(s: &State, run: &str, p: &Value) -> Value {
    let a = find(s.crew(run), field(p, "agentId"));
    if !a.is_null() {
        return a.clone();
    }
    json!({"id":p["agentId"],"profile":p["profile"],"avatarSeed":p["avatarSeed"],"avatarParts":p["avatarParts"],"title":p["title"]})
}
/// What to call someone: the name the user gave, else their part of the work.
fn name_of(a: &Value) -> String {
    let named = field(a, "called");
    let words = if named.is_empty() { title(a) } else { named };
    words.split(" · ").next().unwrap_or(words).to_owned()
}
/// Setup's profiles are named in lower case; in a row of people they read as the others do.
fn capital(name: &str) -> String {
    let mut c = name.chars();
    c.next()
        .map_or(String::new(), |f| f.to_uppercase().chain(c).collect())
}
fn thread_name(r: &Value) -> &str {
    title(r)
}
fn right(run: &Value, when: Option<i64>) -> El {
    let folder = folders::of(run);
    let mut out = line()
        .gap(6.)
        .child(folders::badge(folder, 15.))
        .child(label(folder, 12.5, 420., MUTED).max_w(140.));
    if let Some(at) = when {
        out = out.child(label(tasks::ago(steps::now() - at), 12.5, 420., DIM))
    }
    out
}
fn face_of(s: &State, run: &str, a: &Value, key: &str, mood: crate::mood::Mood) -> El {
    let face = row()
        .size(28., 26.)
        .center()
        .child(crate::avatar::feeling(a, 1.6, mood));
    let (repo, profile) = (s.team_path(run), field(a, "profile").to_owned());
    match repo {
        Some(repo) if !profile.is_empty() => button(
            face,
            format!("face-{key}"),
            format!("About {}", name_of(a)),
            false,
        )
        .help(format!("About {}", name_of(a)))
        .on_press(move |s: &mut State| s.meet(&repo, &profile)),
        _ => face,
    }
}
/// A few faces, overlapping: each kind of agent once.
fn faces(all: &[Value]) -> El {
    let mut seen: Vec<&str> = vec![];
    let mut out = row().a11y_hidden();
    for a in all {
        let kind = field(a, "profile");
        if seen.contains(&kind) || seen.len() == 3 {
            continue;
        }
        out = out.child(
            row()
                .size(20., 20.)
                .center()
                .radius(6.)
                .fill(ink(0x3f3f43))
                .ml(if seen.is_empty() { 0. } else { -5. })
                .child(crate::avatar::feeling(a, 1., Default::default())),
        );
        seen.push(kind)
    }
    out
}
fn listed(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [all @ .., last] => format!("{} and {last}", all.join(", ")),
    }
}

/// What a person may do about one thread, by where it stands.
pub(crate) struct Ask<'a> {
    run: &'a Value,
    /// A request's record, or nothing for a provider at its limit.
    item: Option<&'a Value>,
    who: Value,
    waiting: Vec<Value>,
    at: i64,
}
impl Ask<'_> {
    pub(crate) fn id(&self) -> String {
        self.item.map_or_else(
            || format!("quota-{}", field(self.run, "id")),
            |i| field(i, "approvalId").to_owned(),
        )
    }
}
/// Everything that needs the user, first what holds up the most people, then the oldest.
pub(crate) fn asks(s: &State) -> Vec<Ask<'_>> {
    let mut all = vec![];
    for r in &s.runs {
        let run = field(r, "id");
        for item in s.approvals.get(run).into_iter().flatten() {
            all.push(Ask {
                run: r,
                item: Some(item),
                who: known(
                    s,
                    run,
                    &json!({"agentId":requester(item),"title":"An agent"}),
                ),
                waiting: rows(&item["subject"]["waiting"])
                    .iter()
                    .map(|id| find(s.crew(run), id.as_str().unwrap_or("")).clone())
                    .filter(|a| !a.is_null())
                    .collect(),
                at: steps::millis(field(item, "createdAt")).unwrap_or(0),
            })
        }
        if let Some(a) = s.quota(run) {
            all.push(Ask {
                run: r,
                item: None,
                who: a.clone(),
                waiting: vec![],
                at: steps::millis(field(a, "updatedAt")).unwrap_or(0),
            })
        }
    }
    all.sort_by(|a, b| {
        b.waiting
            .len()
            .cmp(&a.waiting.len())
            .then(a.at.cmp(&b.at))
            .then(a.id().cmp(&b.id()))
    });
    all
}

fn section(name: &str, tone: u32, rows: Vec<El>) -> Option<El> {
    if rows.is_empty() {
        return None;
    }
    let mut card = col()
        .w_full()
        .radius(12.)
        .continuous_corners()
        .fill(veil(0.045))
        .border(0.5, veil(0.12));
    for (i, r) in rows.into_iter().enumerate() {
        if i > 0 {
            card = card.child(
                row()
                    .w_full()
                    .pl(54.)
                    .pr(14.)
                    .child(el().w(0.).grow(1.).h(0.5).fill(veil(0.1))),
            )
        }
        card = card.child(r)
    }
    Some(
        col()
            .key(format!("section-{name}"))
            .w_full()
            .gap(8.)
            .child(label(name, 12.5, 520., tone).role("heading").pl(14.))
            .child(card),
    )
}

fn top(s: &State, a: &Ask) -> El {
    let (run, agent) = (
        field(a.run, "id").to_owned(),
        field(&a.who, "id").to_owned(),
    );
    line()
        .w_full()
        .gap(7.)
        .child(label(name_of(&a.who), 13.5, 560., WHITE).max_w(180.))
        .child(
            button(
                label(thread_name(a.run), 12.5, 420., DIM)
                    .shrink()
                    .min_w(0.),
                format!("open-{}", a.id()),
                format!("Open {}", thread_name(a.run)),
                false,
            )
            .shrink()
            .min_w(0.)
            .on_press(move |s: &mut State| s.attend(&run, &agent)),
        )
        .child(space())
        .child(right(a.run, (a.at > 0).then_some(a.at)))
        .key(format!("asker-{}", a.id()))
        .disabled(s.busy)
}
fn waiting(a: &Ask) -> Option<El> {
    let names: Vec<_> = a.waiting.iter().map(name_of).collect();
    let words = match names.len() {
        0 => return None,
        1 => format!("{} is waiting on this", names[0]),
        2 | 3 => format!("{} are waiting on this", listed(&names)),
        n => format!("{n} agents are waiting on this"),
    };
    Some(
        line()
            .child(faces(&a.waiting))
            .child(label(words, 12.5, 500., AMBER).shrink()),
    )
}
/// The question, with what it takes to answer it without opening the thread.
fn question(s: &State, a: &Ask, item: &Value) -> El {
    if item["kind"] == "profile" {
        let run = field(a.run, "id");
        return col().w_full().gap(8.).child(top(s, a)).children(hire::card(
            s,
            run,
            item,
            hire::Place::Feed,
        ));
    }
    let id = a.id();
    let subject = &item["subject"];
    let parts = conversation::several(s, item);
    let mut out = col()
        .w_full()
        .gap(8.)
        .child(
            col()
                .w_full()
                .gap(2.)
                .child(top(s, a))
                .children(parts.is_none().then(|| {
                    text(field(item, "question").to_owned())
                        .w_full()
                        .font(TextStyle::new(15., 520.).lh(22.))
                        .color(ink(WHITE))
                        .wrap()
                        .selectable(true)
                })),
        );
    match subject["why"].as_str() {
        Some(why) => out = out.child(tasks::said(why, MUTED)),
        // Answers that say where they lead explain themselves.
        None if item["kind"] == "question"
            && !rows(&subject["questions"])
                .iter()
                .flat_map(|q| rows(&q["options"]))
                .chain(rows(&subject["options"]))
                .any(|o| o["leads"].is_string()) =>
        {
            let ask = id.clone();
            out = out.child(
                line()
                    .gap(10.)
                    .child(label(
                        format!("{} gave no reason", name_of(&a.who)),
                        12.5,
                        500.,
                        AMBER,
                    ))
                    .child(
                        chip(&format!("why-{id}"), "Ask why", false, move |s| {
                            s.answer(&ask, "Before I decide: why do you need this, and what would each answer change? Ask me again with that.")
                        })
                        .fill(veil(0.1))
                        .disabled(s.busy),
                    ),
            )
        }
        None => (),
    }
    let sources: Vec<_> = rows(&subject["sources"])
        .iter()
        .map(|f| viewer::Item {
            path: format!(
                "runs/{}/attachments/{}/content",
                seg(field(a.run, "id")),
                seg(field(f, "attachment"))
            ),
            name: field(f, "name").into(),
            media: "text/plain".into(),
            about: thread_name(a.run).into(),
            ..Default::default()
        })
        .collect();
    if !sources.is_empty() {
        let mut files = line().w_full().flex_wrap().gap(6.);
        for (i, f) in sources.iter().enumerate() {
            let all = sources.clone();
            files = files.child(
                button(
                    line()
                        .h(22.)
                        .gap(5.)
                        .px(4.)
                        .child(icon(&PAGE, 13.).color(ink(DIM)))
                        .child(label(f.name.clone(), 12.5, 420., MUTED).max_w(260.)),
                    format!("source-{id}-{i}"),
                    format!("Read {}", f.name),
                    false,
                )
                .radius(6.)
                .on_press(move |s: &mut State| s.look(all.clone(), i, (0.5, 0.5))),
            )
        }
        out = out.child(files)
    }
    if item["kind"] != "question" {
        return out.child(permission(s, &id, subject)).children(waiting(a));
    }
    if let Some(parts) = parts {
        return out.child(parts).children(waiting(a));
    }
    let mut choices = col().w_full().gap(5.);
    for (i, (option, best)) in conversation::answers(item).into_iter().enumerate() {
        let (ask, answer) = (id.clone(), option.to_owned());
        let leads = rows(&subject["options"])
            .iter()
            .find(|o| field(o, "label") == option)
            .map_or("", |o| field(o, "leads"));
        let mut one = line().w_full().min_h(36.).px(9.).py(7.).gap(10.).child(
            row()
                .size(18., 18.)
                .center()
                .radius(5.)
                .fill(veil(0.1))
                .child(label((i + 1).to_string(), 11., 520., MUTED)),
        );
        // A long answer takes its line; where it leads goes under it.
        one = one.child(
            col()
                .w(0.)
                .grow(1.)
                .min_w(0.)
                .gap(1.)
                .child(tasks::said(option, WHITE))
                .children((!leads.is_empty()).then(|| tasks::said(leads, MUTED))),
        );
        if best {
            one = one.child(label(
                format!("{}’s pick", name_of(&a.who)),
                12.,
                500.,
                WHITE,
            ))
        }
        choices = choices.child(
            button(
                one,
                format!("option-{id}-{i}"),
                match (best, leads) {
                    (true, "") => format!("{option}, suggested"),
                    (true, _) => format!("{option}, suggested. {leads}"),
                    (false, "") => option.to_owned(),
                    (false, _) => format!("{option}. {leads}"),
                },
                false,
            )
            .radius(9.)
            .fill(veil(if best { 0.12 } else { 0.06 }))
            .disabled(s.busy)
            .on_press(move |s: &mut State| s.answer(&ask, &answer)),
        )
    }
    if let Some(d) = s.answers.get(&id) {
        let (key, to) = (id.clone(), id.clone());
        choices = choices.child(
            line()
                .w_full()
                .h(34.)
                .px(6.)
                .radius(9.)
                .fill(ink(0x262628))
                .child(
                    prose(d, &format!("answer-{id}"), "Something else…")
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .single_line()
                        .on_edit_opt(move |s: &mut State| s.answers.get_mut(&key))
                        .on_submit(move |s: &mut State, _| s.decide(&to, "answer")),
                ),
        )
    }
    out.child(choices).children(waiting(a))
}
/// Something that only the user may allow.
fn permission(s: &State, id: &str, subject: &Value) -> El {
    let mut out = col().w_full().gap(4.);
    for (key, caption) in [
        ("holds", "Waiting on this"),
        ("host", "Network access"),
        ("name", "Secret"),
    ] {
        if let Some(words) = subject[key].as_str() {
            out = out.child(tasks::said(&format!("{caption}: {words}"), MUTED))
        }
    }
    if let Some(target) = subject["target"].as_str() {
        let files = rows(&subject["files"]);
        out = out.child(tasks::said(
            &format!("{} into {target}", field(subject, "ref")),
            MUTED,
        ));
        for f in files.iter().take(6) {
            out = out.child(sub(format!(
                "{}   +{} −{}",
                field(f, "path"),
                f["added"],
                f["removed"]
            )))
        }
        if files.len() > 6 {
            out = out.child(sub(format!("{} more files", files.len() - 6)))
        }
    }
    let (yes, no) = (id.to_owned(), id.to_owned());
    out.child(
        line()
            .pt(6.)
            .gap(6.)
            .child(
                chip(&format!("approve-{id}"), "Approve", false, move |s| {
                    s.decide(&yes, "approve")
                })
                .fill(veil(0.14))
                .disabled(s.busy),
            )
            .child(
                chip(&format!("deny-{id}"), "Deny", false, move |s| {
                    s.decide(&no, "deny")
                })
                .fill(veil(0.07))
                .disabled(s.busy),
            ),
    )
}
/// A request nobody has opened: who asks, what, and how many it holds up.
fn shut(s: &State, a: &Ask) -> El {
    let id = a.id();
    let words = match a.item {
        None => "Stopped at its provider’s usage limit".to_owned(),
        Some(i) => hire::line_of(s, i).unwrap_or_else(|| field(i, "question").to_owned()),
    };
    let mut second = line()
        .w_full()
        .gap(10.)
        .child(label(&words, 13., 440., WHITE).grow(1.).shrink().min_w(0.));
    if !a.waiting.is_empty() {
        second = second.child(label(
            format!("{} waiting", a.waiting.len()),
            12.5,
            500.,
            AMBER,
        ))
    }
    let run = field(a.run, "id").to_owned();
    let agent = field(&a.who, "id").to_owned();
    let limit = a.item.is_none();
    let open = id.clone();
    button(
        row()
            .w_full()
            .px(14.)
            .py(11.)
            .gap(12.)
            .items_start()
            .child(row().size(28., 26.).center().child(crate::avatar::feeling(
                &a.who,
                1.6,
                crate::mood::Mood::Ask,
            )))
            .child(
                col()
                    .w(0.)
                    .grow(1.)
                    .min_w(0.)
                    .gap(1.)
                    .child(
                        line()
                            .w_full()
                            .gap(7.)
                            .child(label(name_of(&a.who), 13.5, 560., WHITE).max_w(180.))
                            .child(
                                label(thread_name(a.run), 12.5, 420., DIM)
                                    .shrink()
                                    .min_w(0.),
                            )
                            .child(space())
                            .child(right(a.run, (a.at > 0).then_some(a.at))),
                    )
                    .child(second),
            ),
        if limit {
            format!("show-{id}")
        } else {
            format!("ask-{id}")
        },
        format!("{}: {words}", name_of(&a.who)),
        false,
    )
    .w_full()
    .radius(12.)
    .on_press(move |s: &mut State| {
        if limit {
            s.attend(&run, &agent)
        } else {
            s.asking = Some(open.clone())
        }
    })
}
fn needs(s: &State, shown: impl Fn(&Value) -> bool) -> (Vec<El>, usize) {
    let all: Vec<_> = asks(s).into_iter().filter(|a| shown(a.run)).collect();
    // The chosen one, else the first question there is.
    let open = s
        .asking
        .clone()
        .filter(|id| all.iter().any(|a| a.id() == *id && a.item.is_some()))
        .or_else(|| all.iter().find(|a| a.item.is_some()).map(Ask::id));
    let out = all
        .iter()
        .map(|a| match a.item {
            Some(item) if Some(a.id()) == open => row()
                .w_full()
                .px(14.)
                .pt(12.)
                .pb(14.)
                .gap(12.)
                .items_start()
                .child(face_of(
                    s,
                    field(a.run, "id"),
                    &a.who,
                    &a.id(),
                    crate::mood::Mood::Ask,
                ))
                .child(question(s, a, item).w(0.).grow(1.).min_w(0.)),
            _ => shut(s, a),
        })
        .zip(&all)
        .map(|(e, a)| col().key(format!("request-{}", a.id())).w_full().child(e))
        .collect();
    (out, all.len())
}

/// Who is on it, in a line. More than a few helpers are a count.
pub(crate) fn doing(t: &Value, on: &[Value]) -> String {
    let n = |k: &str| t["helpers"][k].as_u64().unwrap_or(0);
    if n("total") > 4 {
        let mut words = format!("{} of {} helpers working", n("working"), n("total"));
        for (k, word) in [("done", "done"), ("failed", "failed")] {
            if n(k) > 0 {
                words += &format!(", {} {word}", n(k))
            }
        }
        return words;
    }
    let one = |a: &Value| {
        let name = name_of(a);
        let part = title(a);
        if part.is_empty() || part == name || field(a, "parent").is_empty() {
            format!("{name} is on it")
        } else {
            format!("{name} on {part}")
        }
    };
    on.iter().map(one).collect::<Vec<_>>().join(", ")
}
fn working(s: &State, t: &Value, r: &Value) -> El {
    let run = field(r, "id").to_owned();
    let on: Vec<_> = rows(&t["on"]).iter().map(|p| known(s, &run, p)).collect();
    let trouble = &t["trouble"];
    let bad = known(s, &run, trouble);
    let words = if trouble.is_object() {
        format!("{} {}", name_of(&bad), field(trouble, "text"))
    } else {
        doing(t, &on)
    };
    let agent = field(
        if trouble.is_object() {
            trouble
        } else {
            &t["lead"]
        },
        "agentId",
    )
    .to_owned();
    button(
        col()
            .w_full()
            .px(14.)
            .py(11.)
            .gap(2.)
            .child(
                line()
                    .w_full()
                    .gap(9.)
                    .child(label(thread_name(r), 13.5, 560., WHITE).shrink().min_w(0.))
                    .child(faces(&on))
                    .child(space())
                    .child(right(r, None)),
            )
            .child(if trouble.is_object() {
                label(words.clone(), 13., 450., AMBER)
            } else {
                steps::shimmer(&words)
            }),
        format!("working-{run}"),
        format!("{}: {words}", thread_name(r)),
        false,
    )
    .w_full()
    .radius(12.)
    .on_press(move |s: &mut State| s.attend(&run, &agent))
}

/// What came back: in full when there is something to decide, in a line when there isn't.
fn result(s: &State, t: &Value, r: &Value) -> El {
    let run = field(r, "id").to_owned();
    let what = &t["result"];
    let who = known(s, &run, what);
    let outcome = field(what, "outcome");
    let said = field(what, "text");
    let at = t["at"].as_i64();
    let lead = field(&t["lead"], "agentId").to_owned();
    let bad = match outcome {
        "unproven" => Some(("Not proven", AMBER)),
        "failed" => Some(("Didn’t finish", RED)),
        _ => None,
    };
    let Some((tag, tone)) = bad else {
        let words = if said.is_empty() {
            thread_name(r)
        } else {
            said
        };
        return button(
            line()
                .w_full()
                .h(42.)
                .px(14.)
                .gap(12.)
                .child(row().w(28.).center().child(crate::avatar::feeling(
                    &who,
                    1.3,
                    crate::mood::Mood::Rest,
                )))
                .child(label(name_of(&who), 13., 560., WHITE).max_w(160.))
                .child(label(words, 13., 420., MUTED).grow(1.).shrink().min_w(0.))
                .children(
                    (outcome == "proven").then(|| icon(&branch_menu::CHECK, 13.).color(ink(GREEN))),
                )
                .child(right(r, at)),
            format!("result-{run}"),
            format!("{}: {words}", name_of(&who)),
            false,
        )
        .w_full()
        .radius(12.)
        .help(thread_name(r).to_owned())
        .on_press(move |s: &mut State| s.attend(&run, &lead));
    };
    let asked = match field(r, "label") {
        "" => thread_name(r),
        words => words,
    };
    let (to, back) = (lead.clone(), lead.clone());
    let (review, again) = (run.clone(), run.clone());
    row()
        .key(format!("result-{run}"))
        .w_full()
        .px(14.)
        .pt(11.)
        .pb(12.)
        .gap(12.)
        .items_start()
        .child(face_of(s, &run, &who, &run, crate::mood::Mood::Rest))
        .child(
            col()
                .w(0.)
                .grow(1.)
                .min_w(0.)
                .gap(2.)
                .child(
                    line()
                        .w_full()
                        .gap(7.)
                        .child(label(name_of(&who), 13.5, 560., WHITE).max_w(180.))
                        .child(label(tag, 12.5, 520., tone))
                        .child(space())
                        .child(right(r, at)),
                )
                .child(label(format!("You asked: {asked}"), 12.5, 420., DIM))
                .children((!said.is_empty()).then(|| tasks::said(said, WHITE)))
                .child(
                    line()
                        .pt(7.)
                        .gap(6.)
                        .child(
                            chip(&format!("review-{run}"), "Review", false, move |s| {
                                s.attend(&review, &to)
                            })
                            .fill(veil(0.1)),
                        )
                        .child(
                            button(
                                line()
                                    .h(29.)
                                    .px(9.)
                                    .child(label("Send back", 12.5, 540., WHITE)),
                                format!("again-{run}"),
                                "Send back",
                                false,
                            )
                            .fill(veil(0.1))
                            .on_press(
                                move |s: &mut State, tx: &mut Tx| {
                                    s.attend(&again, &back);
                                    tx.focus(format!("message-{back}"), false)
                                },
                            ),
                        ),
                ),
        )
}
fn more(key: &str, words: String, open: bool, f: impl Fn(&mut State) + 'static) -> El {
    button(
        line()
            .w_full()
            .h(36.)
            .px(14.)
            .gap(12.)
            .child(
                row()
                    .w(28.)
                    .center()
                    .child(icon(if open { &DOWN } else { &RIGHT }, 12.).color(ink(DIM))),
            )
            .child(label(words.clone(), 12.5, 450., MUTED)),
        key.to_owned(),
        words,
        false,
    )
    .w_full()
    .radius(12.)
    .expanded(open)
    .on_press(f)
}

/// The people of the shown projects who aren't on anything, by project.
fn free(s: &State, busy: &[(String, String)]) -> Option<El> {
    // It comes whole: a row that loads late would push the others from under the pointer.
    if s.gathering() {
        return None;
    }
    let mut out = col()
        .key("section-Free")
        .w_full()
        .gap(10.)
        .child(label("Free", 12.5, 520., MUTED).role("heading").pl(14.));
    let mut any = false;
    for (path, folder) in s.homes() {
        if !s.in_view(&folder) {
            continue;
        }
        let mut people = line().w(0.).min_w(0.).grow(1.).flex_wrap().gap(6.);
        let mut n = 0;
        let team = rows(&s.teams.get(&path).unwrap_or(&Value::Null)["profiles"]);
        let known = |p: &Value| made(field(p, "name")) || !field(p, "title").is_empty();
        // The ones setup writes come first only where there is nobody else.
        let all = !team.iter().any(known) || s.everyone.contains(&folder) || s.finding;
        let mut rest = 0;
        for p in team {
            let profile = field(p, "name").to_owned();
            if profile == "context-consolidator" {
                continue;
            }
            if !known(p) && !all {
                rest += 1;
                continue;
            }
            if busy.contains(&(folder.clone(), profile.clone()))
                || !matches_words(s, &[called(p), &profile, &folder])
            {
                continue;
            }
            n += 1;
            let repo = path.clone();
            people = people.child(
                button(
                    line()
                        .h(32.)
                        .pl(9.)
                        .pr(12.)
                        .gap(7.)
                        .child(crate::avatar::feeling(p, 1.2, crate::mood::Mood::Rest))
                        .child(label(capital(called(p)), 13., 520., WHITE).max_w(140.)),
                    format!("free-{folder}-{profile}"),
                    format!("About {}", called(p)),
                    false,
                )
                .radius(16.)
                .fill(veil(0.06))
                .help(field(p, "description").to_owned())
                .on_press(move |s: &mut State| s.meet(&repo, &profile)),
            )
        }
        if rest > 0 {
            let name = folder.clone();
            people = people.child(
                button(
                    line()
                        .h(32.)
                        .px(10.)
                        .child(label(format!("{rest} more"), 13., 460., MUTED)),
                    format!("free-{folder}-more"),
                    format!("{rest} more agents in {folder}"),
                    false,
                )
                .radius(16.)
                .on_press(move |s: &mut State| s.everyone.push(name.clone())),
            )
        }
        if n + rest > 0 {
            any = true;
            out = out.child(
                row()
                    .w_full()
                    .px(14.)
                    .gap(12.)
                    .items_start()
                    .child(
                        line()
                            .w(100.)
                            .h(32.)
                            .gap(7.)
                            .child(folders::badge(&folder, 17.))
                            .child(label(folder.clone(), 12.5, 420., MUTED).shrink().min_w(0.)),
                    )
                    .child(people),
            )
        }
    }
    any.then_some(out)
}
fn matches_words(s: &State, words: &[&str]) -> bool {
    let q = s.query.text.trim().to_lowercase();
    q.is_empty() || words.iter().any(|w| w.to_lowercase().contains(&q))
}

fn header(s: &State) -> El {
    let shown = &s.prefs.shown;
    let words = match shown.as_slice() {
        [] => "All projects".to_owned(),
        [one] => one.clone(),
        many => format!("{} projects", many.len()),
    };
    let mut badges = row();
    for (i, p) in shown.iter().take(3).enumerate() {
        badges = badges.child(folders::badge(p, 16.).ml(if i > 0 { 4. } else { 0. }))
    }
    line()
        .w_full()
        .px(14.)
        .child(label("Agents", 21., 630., WHITE).role("heading"))
        .child(
            button(
                line()
                    .h(28.)
                    .px(9.)
                    .gap(6.)
                    .children((!shown.is_empty()).then_some(badges))
                    .child(label(words.clone(), 13., 450., MUTED).max_w(180.))
                    .child(icon(&DOWN, 12.).color(ink(DIM))),
                "agents-filter",
                "Projects shown",
                s.filtering,
            )
            .radius(8.)
            .a11y_value(words)
            .expanded(s.filtering)
            .on_press(|s: &mut State| s.filtering = !s.filtering),
        )
        .child(space())
        .child(
            button(
                row()
                    .size(30., 30.)
                    .center()
                    .child(icon(&SEARCH, 17.).color(ink(if s.finding { WHITE } else { MUTED }))),
                "agents-search",
                "Search agents",
                s.finding,
            )
            .help("Search agents")
            .on_press(|s: &mut State, tx: &mut Tx| {
                s.finding = !s.finding;
                s.query = TextEdit::default();
                if s.finding {
                    tx.focus("query", false)
                }
            }),
        )
        .child(
            button(
                row()
                    .size(30., 30.)
                    .center()
                    .child(icon(&PLUS, 17.).color(ink(MUTED))),
                "agents-new",
                "New agent",
                false,
            )
            .help("New agent")
            // The project's planner proposes one, and the user creates it.
            .on_press(search::actions::propose),
        )
}
/// Which projects are on the screen: all, or the few the user keeps to.
pub(super) fn filter(s: &State, cx: &Cx<State>) -> El {
    let mut list = dropdown(
        cx,
        "agents-projects",
        "agents-filter",
        230.,
        false,
        false,
        260.,
    )
    .role("dialog")
    .label("Projects shown")
    .modal(true, |s: &mut State| s.filtering = false);
    let pick = |key: String, name: &str, mark: Option<El>, on: bool| {
        button(
            line()
                .w_full()
                .h(32.)
                .px(8.)
                .gap(8.)
                .children(mark)
                .child(label(name, 13., 470., WHITE).grow(1.).shrink().min_w(0.))
                .children(on.then(|| icon(&branch_menu::CHECK, 13.).color(ink(WHITE)))),
            key,
            name.to_owned(),
            on,
        )
        .role("option")
        .a11y_selected(on)
        .radius(6.)
    };
    list = list.child(
        pick(
            "project-all".into(),
            "All projects",
            None,
            s.prefs.shown.is_empty(),
        )
        .on_press(|s: &mut State| {
            s.prefs.shown.clear();
            s.filtering = false;
            s.save()
        }),
    );
    let mut choices = col()
        .key("agents-projects-list")
        .w_full()
        .shrink()
        .min_h(0.)
        .scroll(ScrollSpec::default());
    for name in s.folders() {
        let on = s.prefs.shown.contains(&name);
        let mark = folders::badge(&name, 17.);
        choices = choices.child(
            pick(format!("project-{name}"), &name, Some(mark), on)
                .on_press(move |s: &mut State| s.show_project(&name)),
        )
    }
    list.child(choices)
}

pub(super) fn page(s: &State) -> El {
    let threads: Vec<(&Value, &Value)> = rows(&s.feed["threads"])
        .iter()
        .map(|t| (t, find(&s.runs, field(t, "runId"))))
        .filter(|(_, r)| !r.is_null() && r["archived"] != true)
        .collect();
    let found = |t: &Value, r: &Value| {
        let run = field(r, "id");
        let mut words = vec![
            thread_name(r).to_owned(),
            folders::of(r).to_owned(),
            field(&t["result"], "text").to_owned(),
        ];
        for p in rows(&t["on"]).iter().chain([&t["lead"], &t["result"]]) {
            words.push(name_of(&known(s, run, p)))
        }
        let words: Vec<_> = words.iter().map(String::as_str).collect();
        s.in_view(folders::of(r)) && matches_words(s, &words)
    };
    let mut out = col().w_full().max_w(720.).gap(24.).child(header(s).pb(0.));
    if s.finding {
        out = out.child(search(s, "Search agents"))
    }

    let (mut asking, n) = needs(s, |r| {
        s.in_view(folders::of(r)) && matches_words(s, &[thread_name(r), folders::of(r)])
    });
    // A project out of view may still need the user.
    let hidden: Vec<_> = asks(s)
        .iter()
        .map(|a| folders::of(a.run).to_owned())
        .filter(|f| !s.in_view(f))
        .collect();
    if let Some(first) = hidden.first() {
        let mut names = hidden.clone();
        names.sort();
        names.dedup();
        let words = format!(
            "{} {} in {}",
            hidden.len(),
            if n > 0 { "more" } else { "waiting" },
            listed(&names)
        );
        asking.push(
            line()
                .w_full()
                .h(42.)
                .px(14.)
                .gap(12.)
                .child(row().w(28.).center().child(folders::badge(first, 17.)))
                .child(label(words, 13., 450., MUTED).grow(1.).shrink())
                .child(chip("show-hidden", "Show", false, move |s| {
                    for n in &names {
                        s.show_project(n)
                    }
                })),
        )
    }
    let mut any = !asking.is_empty();
    out = out.children(section("Needs you", AMBER, asking));

    // Trouble first: it may turn into a question.
    let mut busy: Vec<_> = threads
        .iter()
        .filter(|(t, r)| t["state"] == "working" && found(t, r))
        .collect();
    busy.sort_by_key(|(t, _)| t["trouble"].is_null());
    any |= !busy.is_empty();
    out = out.children(section(
        "Working",
        MUTED,
        busy.iter().map(|(t, r)| working(s, t, r)).collect(),
    ));

    let ended: Vec<_> = threads
        .iter()
        .filter(|(t, r)| t["state"] == "ended" && found(t, r))
        .collect();
    let bad = |t: &Value| matches!(field(&t["result"], "outcome"), "unproven" | "failed");
    let (new, old): (Vec<_>, Vec<_>) = ended.into_iter().partition(|(t, _)| s.is_new(t));
    let (first, fine): (Vec<_>, Vec<_>) = new.into_iter().partition(|(t, _)| bad(t));
    let mut list: Vec<El> = first.iter().map(|(t, r)| result(s, t, r)).collect();
    let folds = fine.len() > FINE + 1 && !s.finding;
    let show = if folds && !s.all_results {
        FINE
    } else {
        fine.len()
    };
    list.extend(fine.iter().take(show).map(|(t, r)| result(s, t, r)));
    if folds {
        let rest = &fine[FINE..];
        let proven = rest.iter().all(|(t, _)| t["result"]["outcome"] == "proven");
        let words = match (s.all_results, proven) {
            (true, _) => "Show less".to_owned(),
            (_, true) => format!("{} more, all proven", rest.len()),
            _ => format!("{} more, nothing to check", rest.len()),
        };
        list.push(more("more-results", words, s.all_results, |s| {
            s.all_results = !s.all_results
        }))
    }
    any |= !list.is_empty();
    out = out.children(section("Since you were away", MUTED, list));

    if !old.is_empty() {
        any = true;
        let open = s.earlier || s.finding;
        let mut list = vec![];
        if !s.finding {
            list.push(more(
                "earlier",
                if old.len() == 1 {
                    "1 result".into()
                } else {
                    format!("{} results", old.len())
                },
                open,
                |s| s.earlier = !s.earlier,
            ))
        }
        if open {
            list.extend(old.iter().take(OLD).map(|(t, r)| result(s, t, r)))
        }
        out = out.children(section("Earlier", MUTED, list))
    }

    let mut on = vec![];
    for (t, r) in threads.iter().filter(|(t, _)| t["state"] == "working") {
        for p in rows(&t["on"]) {
            on.push((folders::of(r).to_owned(), field(p, "profile").to_owned()))
        }
    }
    for a in asks(s) {
        on.push((
            folders::of(a.run).to_owned(),
            field(&a.who, "profile").to_owned(),
        ))
    }
    let people = free(s, &on);
    any |= people.is_some();
    out = out.children(people);
    if !any && !s.gathering() {
        out = out.child(
            col()
                .w_full()
                .px(14.)
                .gap(4.)
                .child(label(
                    if s.query.text.trim().is_empty() {
                        "Nobody is working yet"
                    } else {
                        "Nothing matches"
                    },
                    13.5,
                    520.,
                    WHITE,
                ))
                .children(
                    s.query
                        .text
                        .trim()
                        .is_empty()
                        .then(|| sub("Start a thread, and whoever works on it shows up here.")),
                ),
        )
    }
    out = out.children(soul::offer(s));
    scroll("agents-page")
        .items_center()
        .px(24.)
        .py(30.)
        .child(out)
}
