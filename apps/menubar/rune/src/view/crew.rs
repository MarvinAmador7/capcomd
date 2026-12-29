//! Helpers in the thread: who is at work, and what each one hands back.
use super::tasks::{RED, Stage::*, Task};
use super::*;
use tasks::{known, mark, note, of, plain, said};

fn surface(content: El) -> El {
    col()
        .w_full()
        .radius(14.)
        .continuous_corners()
        .fill(veil(0.055))
        .child(content)
}
/// "designer, Milo and 4 helpers": the profiles the user made by name, the rest by how many.
fn cast(tasks: &[Task]) -> String {
    let mut names: Vec<String> = vec![];
    for t in tasks {
        let name = known(t);
        if !name.is_empty() && !names.contains(&name) && names.len() < 3 {
            names.push(name)
        }
    }
    let rest = tasks.iter().filter(|t| !names.contains(&known(t))).count();
    if rest > 0 {
        names.push(format!("{rest} helper{}", if rest == 1 { "" } else { "s" }))
    }
    match names.split_last() {
        Some((last, [])) => last.clone(),
        Some((last, first)) => format!("{} and {last}", first.join(", ")),
        None => String::new(),
    }
}
/// Where they stand together: whoever needs the user first.
fn standing(tasks: &[Task]) -> (String, u32) {
    let is = |stage| tasks.iter().filter(move |t| t.stage == stage);
    let (asks, failed, done) = (is(Asks).count(), is(Failed).count(), is(Done).count());
    match (asks, failed) {
        (1, _) => {
            let t = is(Asks).next().expect("one asks");
            let name = known(t);
            let name = if name.is_empty() { "1".into() } else { name };
            (format!("{name} needs you"), AMBER)
        }
        (0, 0) if done == tasks.len() => ("All done".into(), DIM),
        (0, 0) if done == 0 => ("Working".into(), DIM),
        (0, 0) => (format!("{done} of {} done", tasks.len()), DIM),
        (0, n) => (format!("{n} failed"), RED),
        (n, _) => (format!("{n} need you"), AMBER),
    }
}
fn faces(tasks: &[Task]) -> El {
    let mut seeds: Vec<&str> = vec![];
    let mut out = row().a11y_hidden();
    for a in tasks.iter().filter_map(|t| t.agent) {
        let kind = field(a, "profile");
        if seeds.contains(&kind) || seeds.len() == 3 {
            continue;
        }
        out = out.child(
            row()
                .size(22., 22.)
                .center()
                .radius(7.)
                .fill(ink(0x3f3f43))
                .ml(if seeds.is_empty() { 0. } else { -5. })
                .child(crate::avatar::feeling(a, 1., Default::default())),
        );
        seeds.push(kind)
    }
    out
}
/// In a conversation it is a person who works on something: their name in their colour, then the
/// part. Without a name, the part.
fn person(line: El, who: &str, part: &str, a: &Value) -> El {
    if who.is_empty() {
        return line.child(label(part, 13.5, 560., WHITE).max_w(210.).shrink());
    }
    line.child(label(who, 13.5, 560., crate::avatar::tint(a)).max_w(120.))
        .child(label(part, 13., 480., WHITE).max_w(190.).shrink())
}
fn helper(s: &State, t: &Task) -> El {
    let a = t.agent.unwrap_or(&Value::Null);
    let first = t.notes.first().cloned().unwrap_or_default();
    let (what, tone) = match t.stage {
        Asks | Failed => (first, MUTED),
        Checking => ("Being checked".into(), DIM),
        // Their own words are in the conversation.
        Done if speaks(s.crew(s.run_of(field(a, "id"))), a) => ("Finished".into(), DIM),
        Done if !first.is_empty() => (first, AMBER),
        Done => {
            let result = &a["result"];
            let came = plain(field(&result["typed"]["value"], "outcome"));
            let came = if came.is_empty() {
                plain(field(result, "summary"))
            } else {
                came
            };
            let none = came.is_empty();
            (if none { "Finished".into() } else { came }, DIM)
        }
        _ => {
            let words = conversation::progress(s, a);
            let step = !s.tools() && words == field(&a["activity"], "text");
            let kind = field(&a["activity"], "kind");
            let short = if step && conversation::technical(kind) {
                conversation::in_short(kind).to_owned()
            } else {
                words
            };
            (short, DIM)
        }
    };
    let end = match t.stage {
        Asks => Some(("Needs you", AMBER)),
        Failed if a["status"] == "cancelled" => Some(("Stopped", DIM)),
        Failed => Some(("Failed", RED)),
        _ => None,
    };
    let who = known(t);
    let mut content = line().w_full().h(36.).px(14.).gap(9.).child(mark(s, t));
    content = person(content, &who, t.name, a);
    content = content.child(
        label(&what, 12.5, 450., tone)
            .w(0.)
            .grow(1.)
            .shrink()
            .min_w(0.),
    );
    let mut spoken = vec![crate::who(a).to_owned(), what];
    if let Some((word, tone)) = end {
        content = content.child(label(word, 12.5, 540., tone));
        spoken.push(word.into())
    }
    let id = t.key.clone();
    button(content, format!("helper-{id}"), spoken.join(", "), false)
        .w_full()
        .radius(10.)
        .on_press(move |s: &mut State| s.select_agent(id.clone()))
}
/// Is the list of the work already on screen, beside the thread?
pub(super) fn beside(s: &State) -> bool {
    (s.docked() || s.peek) && matches!(s.overview, Overview::Tasks | Overview::Task)
}
/// Helpers brought in together. One line while the pane beside it lists them, all of them
/// otherwise.
pub(super) fn group(s: &State, run: &str, all: &[&Value]) -> El {
    let tasks = of(s, run, all);
    if let [one] = &tasks[..] {
        return surface(col().w_full().padding(4.).child(helper(s, one)));
    }
    let (words, tone) = standing(&tasks);
    let cast = cast(&tasks);
    let head = line()
        .w_full()
        .gap(10.)
        .px(14.)
        .child(faces(&tasks))
        .child(
            label(&cast, 13.5, 540., WHITE)
                .w(0.)
                .grow(1.)
                .shrink()
                .min_w(0.),
        )
        .child(label(
            &words,
            12.5,
            if tone == DIM { 450. } else { 540. },
            tone,
        ));
    let key = field(all[0], "id").to_owned();
    let spoken = format!("{cast}, {words}");
    if run == s.run && beside(s) {
        return surface(
            button(
                head.h(42.).child(icon(&RIGHT, 12.).color(ink(DIM))),
                format!("crew-{key}"),
                spoken,
                false,
            )
            .w_full()
            .radius(14.)
            .continuous_corners()
            .on_press(|s: &mut State| s.show_overview(Overview::Tasks)),
        );
    }
    // Who needs the user or is at work is always there; the rest is folded when it is long.
    let fold = format!("crew-{key}-all");
    let open = s.expanded.contains(&fold);
    let busy = tasks.iter().any(|t| t.stage != Done);
    let mut hidden = vec![];
    let mut list = col().w_full().px(4.).pb(6.);
    for (i, t) in tasks.iter().enumerate() {
        let kept = matches!(t.stage, Asks | Failed) || i < 5 && !(busy && t.stage == Done);
        if open || kept || tasks.len() < 4 {
            list = list.child(helper(s, t))
        } else {
            hidden.push(t.stage)
        }
    }
    if open || !hidden.is_empty() {
        let words = if open {
            "Show fewer".to_owned()
        } else if hidden.iter().all(|x| *x == Done) {
            format!("{} finished", hidden.len())
        } else {
            format!("{} more", hidden.len())
        };
        let press = fold.clone();
        list = list.child(
            row().pl(32.).child(
                conversation::toggle_text(&fold, &words, open)
                    .on_press(move |s: &mut State| steps::flip(s, &press)),
            ),
        )
    }
    surface(
        col()
            .w_full()
            .child(
                head.h(42.)
                    .role("status")
                    .label(spoken)
                    .live_region(rune::LiveRegion::Polite),
            )
            .child(list),
    )
}

/// Is it someone of the team, with a name of their own and not one of a swarm? They speak in the
/// conversation themselves.
pub(super) fn speaks(crew: &[Value], a: &Value) -> bool {
    !field(a, "called").is_empty() && !crate::swarming(crew, a)
}
/// Is there something in a worker's report that whoever leads can't settle alone? Never in a swarm:
/// the line that counts it says who failed.
pub(super) fn matters(crew: &[Value], from: &Value, v: &Value) -> bool {
    let child = &v["child"];
    let h = &child["handback"];
    !crate::swarming(crew, from)
        && (field(child, "status") == "failed"
            || matches!(field(h, "status"), "blocked" | "partly")
            || !rows(&h["decide"]).is_empty()
            || rows(&h["checked"])
                .iter()
                .any(|c| field(c, "result").starts_with("failed")))
}
/// What someone of the team says: their own words under their own name, to whoever they are for. The
/// report behind it is a press away.
pub(super) fn reply(s: &State, thread: &str, key: &str, v: &Value, from: &Value, tools: El) -> El {
    let child = &v["child"];
    let h = &child["handback"];
    let crew = s.crew(s.run_of(thread));
    let failed = field(child, "status") == "failed";
    let to = match field(child, "replyTo") {
        "operator" => "You",
        // A reviewer who turns work down is talking to its author.
        _ if child["verdict"]["passed"] == false => field(chat::author(crew, from), "called"),
        id => field(find(crew, id), "called"),
    };
    let text = field(v, "text");
    // An answer to the user is given whole. Work handed in is a message, however long the report.
    let whole = field(child, "replyTo") == "operator" && !h["outcome"].is_string()
        || text.len() < 600 && !h["outcome"].is_string() && text.lines().count() < 6;
    let mut body = col().w_full().gap(8.);
    let said = field(child, "say");
    let words = if !said.is_empty() {
        Some(said.to_owned())
    } else if h["outcome"].is_string() {
        Some(field(h, "outcome").to_owned())
    } else {
        (!whole).then(|| chat::gist(text))
    };
    let plain = words.is_some()
        || rows(&v["blocks"])
            .iter()
            .all(|b| matches!(field(b, "t"), "paragraph" | "open"));
    body = body.child(match &words {
        Some(words) => {
            let said = thread_content::answering(&serde_json::json!({ "text": words }), to);
            let mut people = s.people(s.run_of(thread));
            people.push(thread_content::you());
            thread_content::plain_words(&people, field(&said, "text"))
        }
        None => conversation::prose(s, key, &thread_content::answering(v, to)),
    });
    let pictures = tasks::attached_with(s, thread, v, from);
    // Beside their words, only what may need someone: a check that failed, and what is to decide.
    let broken: Vec<_> = rows(&h["checked"])
        .iter()
        .filter(|c| field(c, "result").starts_with("failed"))
        .collect();
    let calls = rows(&h["decide"]);
    let clean = broken.is_empty() && calls.is_empty();
    let rest = serde_json::json!({ "checked": broken, "decide": calls });
    body = report(s, thread, key, &rest, &pictures, body);
    if failed {
        body = body.child(note(&CLOSE, "Didn't finish", RED, 1))
    }
    // A bubble keeps to its words; what is wider than they are needs the width settled first.
    let bubble = conversation::said_by(body).child(tools);
    let bubble = if plain && !failed && clean && pictures.is_empty() {
        bubble
    } else {
        bubble.w_full()
    };
    conversation::named(
        &format!("child-{}", field(v, "id")),
        from,
        col()
            .w_full()
            .gap(3.)
            .child(bubble)
            .children(chat::behind(s, thread, v, from)),
    )
}

/// What a helper handed back: how it went, what to look at, and the rest folded.
pub(super) fn handed(s: &State, thread: &str, key: &str, v: &Value, from: &Value) -> El {
    let child = &v["child"];
    let h = &child["handback"];
    let checked = rows(&h["checked"]);
    let of = |k: &str| {
        let k = k.to_owned();
        checked
            .iter()
            .filter(move |c| field(c, "result").starts_with(&k))
    };
    let failed = of("failed").count();
    let verdict = child["verdict"]["passed"].as_bool();
    let (word, tone) = match (field(child, "status"), field(h, "status"), verdict) {
        ("failed", ..) => ("Didn't finish".to_owned(), RED),
        ("cancelled", ..) => ("Stopped".into(), DIM),
        _ if failed == 1 => ("1 check failed".into(), RED),
        _ if failed > 1 => (format!("{failed} checks failed"), RED),
        (_, "blocked", _) => ("Blocked".into(), AMBER),
        (_, "partly", _) => ("Partly done".into(), AMBER),
        (_, _, Some(true)) => ("Approved".into(), DIM),
        (_, _, Some(false)) => ("Sent back".into(), AMBER),
        _ => ("Finished".into(), DIM),
    };
    let mut body = col().w_full().px(14.).pb(13.).pl(47.).gap(8.);
    if h["outcome"].is_string() {
        body = body.child(conversation::words(field(h, "outcome")).w_full());
        let pictures = tasks::attached_with(s, thread, v, from);
        body = report(s, thread, key, h, &pictures, body)
    } else {
        body = body
            .child(conversation::prose(s, key, v))
            .children(viewer::thumbs(
                s,
                &tasks::attached_with(s, thread, v, from),
                132.,
                88.,
            ))
    }
    let content = col().w_full();
    if from.is_null() {
        return surface(content.pt(12.).child(body));
    }
    let id = field(from, "id").to_owned();
    let who = known(&Task {
        key: String::new(),
        name: title(from),
        stage: Done,
        notes: vec![],
        agent: Some(from),
        inner: false,
    });
    let mut head = line()
        .w_full()
        .h(40.)
        .px(14.)
        .gap(9.)
        .child(row().size(24., 24.).center().child(face(s, from, 1.4)));
    head = person(head, &who, title(from), from);
    head = head.child(space()).child(label(
        &word,
        12.5,
        if tone == DIM { 450. } else { 540. },
        tone,
    ));
    surface(
        content
            .child(
                button(
                    head,
                    format!("child-{}", field(v, "id")),
                    format!("Open {}, {word}", crate::who(from)),
                    false,
                )
                .w_full()
                .radius(12.)
                .on_press(move |s: &mut State| s.select_agent(id.clone())),
            )
            .child(body),
    )
}
/// The parts of a typed report, by how much they matter to who reads it.
fn report(
    s: &State,
    thread: &str,
    key: &str,
    h: &Value,
    pictures: &[viewer::Item],
    mut body: El,
) -> El {
    let checked = rows(&h["checked"]);
    let changed = rows(&h["changed"]);
    let mut passed = vec![];
    let mut warned = vec![];
    for c in checked {
        let (result, extra) = (field(c, "result"), field(c, "note"));
        let name = plain(field(c, "check"));
        let full = if extra.is_empty() {
            name
        } else {
            format!("{name}: {extra}")
        };
        if result.starts_with("failed") {
            body = body.child(note(&CLOSE, &full, RED, 4))
        } else if result.starts_with("not run") {
            warned.push(format!("Not run: {full}"))
        } else {
            passed.push(c)
        }
    }
    if checked.is_empty() && !changed.is_empty() {
        warned.push("No checks were run".into())
    }
    let risks = rows(&h["risks"]).iter().filter_map(Value::as_str);
    warned.extend(risks.map(plain));
    body = tasks::warnings(s, &format!("warned-{key}"), &warned, body);
    let calls: Vec<String> = rows(&h["decide"])
        .iter()
        .filter_map(|d| d.as_str())
        .map(plain)
        .collect();
    if !calls.is_empty() {
        let (run, id) = (s.run_of(thread).to_owned(), thread.to_owned());
        let start = match &calls[..] {
            [one] => format!("About \u{201c}{one}\u{201d}: "),
            many => many
                .iter()
                .enumerate()
                .map(|(i, q)| format!("{}. {q}\n→ ", i + 1))
                .collect::<Vec<_>>()
                .join("\n"),
        };
        let mut list = col().w_full().gap(5.).child(
            line()
                .w_full()
                .child(label("Your call", 12.5, 560., AMBER))
                .child(space())
                .child(
                    overview::link(&format!("reply-{key}"), "Reply", |_| ()).on_press(
                        move |s: &mut State, tx: &mut Tx| {
                            let draft = s.drafts.entry((run.clone(), id.clone())).or_default();
                            if draft.text.trim().is_empty() {
                                *draft = TextEdit::new(start.clone())
                            }
                            tx.focus(format!("message-{id}"), false)
                        },
                    ),
                ),
        );
        for (i, call) in calls.iter().enumerate() {
            let mut one = row().w_full().gap(7.).items_start();
            if calls.len() > 1 {
                one = one.child(label(format!("{}", i + 1), 12.5, 480., DIM).w(12.))
            }
            list = list.child(one.child(said(call, WHITE).w(0.).grow(1.).shrink().min_w(0.)))
        }
        body = body.child(list)
    }
    body = body.children(viewer::thumbs(s, pictures, 132., 88.));
    let mut parts = vec![];
    if !passed.is_empty() {
        let tests: Option<u64> = passed
            .iter()
            .filter_map(|c| tasks::tests(field(c, "note")))
            .max();
        parts.push(match tests {
            Some(n) => format!("{n} tests passed"),
            None if passed.len() == 1 => "1 check passed".into(),
            None => format!("{} checks passed", passed.len()),
        })
    }
    if !changed.is_empty() {
        let n = changed.len();
        parts.push(format!("{n} file{}", if n == 1 { "" } else { "s" }))
    }
    if parts.is_empty() {
        return body;
    }
    let fold = format!("more-{key}");
    let open = s.expanded.contains(&fold);
    let press = fold.clone();
    let words = parts.join(", ");
    body = body.child(
        button(
            line()
                .h(24.)
                .px(6.)
                .gap(6.)
                .child(label(&words, 12.5, 480., MUTED))
                .child(icon(if open { &DOWN } else { &RIGHT }, 11.).color(ink(DIM))),
            fold,
            words.clone(),
            false,
        )
        .ml(-6.)
        .expanded(open)
        .self_start()
        .on_press(move |s: &mut State| steps::flip(s, &press)),
    );
    if !open {
        return body;
    }
    let mut list = col().w_full().gap(5.);
    for c in changed {
        let what = field(c, "what");
        let path = plain(field(c, "path"));
        list = list.child(
            row()
                .w_full()
                .gap(8.)
                .items_start()
                .child(said(&path, WHITE).max_w(260.))
                .child(said(what, MUTED).w(0.).grow(1.).shrink().min_w(0.)),
        )
    }
    for c in passed {
        let extra = field(c, "note");
        let name = plain(field(c, "check"));
        let full = if extra.is_empty() {
            name
        } else {
            format!("{name}: {extra}")
        };
        list = list.child(
            row()
                .w_full()
                .gap(7.)
                .items_start()
                .child(
                    row()
                        .h(17.)
                        .items_center()
                        .child(icon(&branch_menu::CHECK, 13.).color(ink(GREEN))),
                )
                .child(said(&full, MUTED).w(0.).grow(1.).shrink().min_w(0.)),
        )
    }
    body.child(list)
}
