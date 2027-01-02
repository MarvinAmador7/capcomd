//! A thread with a team in it reads as a group chat: people's messages, one line for who is at
//! work, and what they did in one line under them, for
//! who asks to see tool calls. A swarm's planner keeps the thread it has.
use super::conversation::Turn;
use super::*;

/// Someone who takes part by name: whoever leads, or someone of the team.
fn named(a: &Value) -> bool {
    !field(a, "called").is_empty()
}
fn working(a: &Value) -> bool {
    matches!(field(a, "status"), "running" | "pending")
}
/// Is this the thread of a team, and not of an agent at its own work?
pub(super) fn is(s: &State, a: &Value, items: &[Value]) -> bool {
    let (id, run) = (field(a, "id"), s.run_of(field(a, "id")));
    let crew = s.crew(run);
    let edits = |v: &Value| matches!(field(&v["tool"], "kind"), "edit" | "write");
    field(a, "parent").is_empty()
        && (crew
            .iter()
            .any(|m| m["parent"] == id && crew::speaks(crew, m))
            || named(a) && s.people(run).len() > 1 && !items.iter().any(edits))
}
/// Does this one check someone's work? Its word shows as part of that work, unless it is no.
pub(super) fn reviews(crew: &[Value], a: &Value) -> bool {
    a["profile"] == "reviewer" || !author(crew, a).is_null()
}
/// Whose work a reviewer looked at.
pub(super) fn author<'a>(crew: &'a [Value], reviewer: &Value) -> &'a Value {
    let id = field(reviewer, "id");
    crew.iter()
        .find(|a| {
            !id.is_empty() && a["result"]["verification"]["review"]["agentId"].as_str() == Some(id)
        })
        .unwrap_or(&Value::Null)
}
/// What one of the team wrote to another in this thread.
pub(super) fn between(crew: &[Value], thread: &str, m: &Value) -> bool {
    let here = |k: &str| {
        let a = find(crew, field(m, k));
        a["parent"] == thread && crew::speaks(crew, a)
    };
    m["internal"] != true && here("from") && here("to")
}

/// The turns of a team's thread: its messages, and after each of the leader's the work behind it.
/// `reported`: when it recorded the outcome, so that what it writes next is the outcome.
pub(super) fn tidy<'a>(
    s: &State,
    a: &Value,
    all: Vec<Turn<'a>>,
    reported: &[&str],
    busy: bool,
) -> Vec<Turn<'a>> {
    let crew = s.crew(s.run_of(field(a, "id")));
    let waits = busy
        || crew
            .iter()
            .any(|m| m["parent"] == a["id"] && working(m) && !crate::talks(m));
    let mut out = vec![];
    let mut all = all.into_iter().peekable();
    while all.peek().is_some() {
        // From one message of the user's to the next.
        let mut stretch = vec![];
        if let Some(t) = all.next_if(|t| matches!(t, Turn::Heard(_))) {
            out.push(t)
        }
        while let Some(t) = all.next_if(|t| !matches!(t, Turn::Heard(_))) {
            stretch.push(t)
        }
        let open = all.peek().is_none() && waits;
        let words = |t: &Turn| match t {
            Turn::Said(v) if field(v, "kind") == "say" => Some(field(v, "at").to_owned()),
            _ => None,
        };
        let job = stretch.iter().any(|t| match t {
            Turn::Crew(_) => true,
            Turn::Said(v) => field(v, "kind") == "handoff" && !answered(crew, v),
            _ => false,
        });
        let last = stretch.iter().rposition(|t| words(t).is_some());
        let settled = stretch.iter().rposition(|t| {
            matches!(t, Turn::Crew(_))
                || matches!(t, Turn::Said(v) if field(v, "kind") == "handoff")
        });
        let since = stretch
            .iter()
            .take(settled.map_or(0, |i| i + 1))
            .filter_map(|t| match t {
                Turn::Said(v) => Some(field(v, "at").to_owned()),
                _ => None,
            })
            .next_back()
            .unwrap_or_default();
        let (mut first, mut trouble) = (true, false);
        let mut work: Vec<&Value> = vec![];
        for (i, t) in stretch.into_iter().enumerate() {
            let at = words(&t);
            match t {
                Turn::Tools(calls) => work.extend(calls),
                Turn::Tool(v) => work.push(v),
                Turn::Crew(helpers) => {
                    // People of the team show when they speak; a review with the work it is of.
                    let rest: Vec<_> = helpers
                        .into_iter()
                        .filter(|m| !crew::speaks(crew, m) && !reviews(crew, m))
                        .collect();
                    if !rest.is_empty() {
                        out.push(Turn::Crew(rest))
                    }
                }
                Turn::Said(v) if at.is_some() => {
                    let (text, at) = (field(v, "text").trim(), at.unwrap_or_default());
                    let outcome = Some(i) == last
                        && settled.is_none_or(|n| i > n)
                        && (!open
                            || reported
                                .iter()
                                .any(|r| *r > since.as_str() && *r <= at.as_str()));
                    let aside = text
                        .get(..4)
                        .is_some_and(|w| w.eq_ignore_ascii_case("@you"));
                    if first || !job || outcome || trouble || aside || text.ends_with('?') {
                        out.push(Turn::Said(v));
                        if !work.is_empty() {
                            out.push(Turn::Work(field(v, "id"), std::mem::take(&mut work)))
                        }
                        first = false;
                        trouble = false
                    } else {
                        work.push(v)
                    }
                }
                Turn::Said(v) if field(v, "kind") == "handoff" => {
                    let child = &v["child"];
                    let no = child["verdict"]["passed"] == false;
                    trouble |= no || field(child, "status") == "failed";
                    // It has just written to a teammate and stops to wait: the message said it.
                    let waits = matches!(out.last(), Some(Turn::Passed(m)) if m["from"] == child["agentId"])
                        && child["status"] == "done"
                        && field(child, "say").is_empty()
                        && rows(&child["handback"]["changed"]).is_empty();
                    if waits {
                        continue;
                    }
                    if no || !reviews(crew, find(crew, field(child, "agentId"))) {
                        out.push(Turn::Said(v))
                    }
                }
                t => out.push(t),
            }
        }
    }
    out
}
/// An answer to the user or a teammate, and not work handed in.
fn answered(crew: &[Value], v: &Value) -> bool {
    let from = find(crew, field(&v["child"], "agentId"));
    let to = field(&v["child"], "replyTo");
    crate::talks(from) || !to.is_empty() && from["parent"] != to
}

/// How long someone is taken to be on their way, after what they were told.
const WAKING: i64 = 20_000;
/// Until when the leader, whose turn is over, is taken to be on its way: it was just written to, or
/// handed something. Between two turns of the work, nobody has left.
pub(super) fn waking(s: &State, a: &Value) -> Option<i64> {
    let id = field(a, "id");
    if working(a) || matches!(field(a, "status"), "failed" | "cancelled") {
        return None;
    }
    let crew = s.crew(s.run_of(id));
    let last = s.items.get(id).and_then(|all| all.last());
    let handed = last.filter(|v| field(v, "kind") == "handoff" && !answered(crew, v));
    let heard = s
        .messages
        .iter()
        .rfind(|m| m["to"] == id && m["internal"] != true && !m["tagged"].is_array())
        .filter(|m| last.is_none_or(|v| field(m, "at") > field(v, "at")));
    [handed, heard]
        .into_iter()
        .flatten()
        .filter_map(|v| steps::millis(field(v, "at")))
        .map(|at| at + WAKING)
        .filter(|until| *until > steps::now())
        .max()
}
/// What the leader itself is doing, for the line at the end.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Own {
    /// Writing words the thread shows.
    Writing,
    /// It has said its piece; its turn is closing.
    Closing,
    /// The user's message is the last thing said.
    Owed,
    Other,
}

/// Who is at work, in one line: "Nova is working on fact challenge". While anyone is, there is one:
/// it never blinks out between two steps.
pub(super) fn live(s: &State, a: &Value, own: Own) -> Option<(El, String)> {
    let id = field(a, "id");
    let crew = s.crew(s.run_of(id));
    let mut busy: Vec<(&Value, String)> = crew
        .iter()
        .filter(|m| m["parent"] == id && working(m) && crew::speaks(crew, m))
        // It has said what came of it; only its turn is still ending.
        .filter(|m| m["activity"]["kind"] != "report")
        .filter(|m| s.question(field(m, "id")).is_none())
        .map(|m| {
            let part = title(m);
            // A name taken from the task itself is a sentence, not a name.
            let known = !part.is_empty() && m["titleSource"] != "derived";
            let what = if crate::talks(m) {
                "is writing".into()
            } else if reviews(crew, m) {
                match part.strip_suffix(" review").filter(|_| known) {
                    Some(of) => format!("is reviewing {of}"),
                    None => "is reviewing the work".into(),
                }
            } else if known {
                format!("is working on {part}")
            } else {
                "is working".into()
            };
            (m, what)
        })
        .collect();
    let wake = &a["activity"]["wake"];
    let mine = (working(a) || s.writing(id) || waking(s, a).is_some()) && s.question(id).is_none();
    if mine && own == Own::Writing {
        busy = vec![(a, "is writing".into())]
    } else if mine && busy.is_empty() && own == Own::Closing {
        return Some((face(s, a, conversation::LIVE), String::new()));
    } else if mine && (own == Own::Owed || busy.is_empty() && !wake.is_object()) {
        busy.insert(0, (a, "is thinking".into()))
    }
    let name = |m: &Value| match field(m, "called") {
        "" => "The planner".to_owned(),
        n => n.to_owned(),
    };
    let text = match &busy[..] {
        [] if mine => match field(wake, "opKind") {
            "verify" | "check" => "Checking the work".into(),
            "merge" => "Landing the work".into(),
            _ => conversation::progress(s, a),
        },
        [] => return None,
        [(m, what)] => format!("{} {what}", name(m)),
        [(m, _), (n, _)] => format!("{} and {} are working", name(m), name(n)),
        [(m, _), (n, _), ..] => {
            format!(
                "{}, {} and {} more are working",
                name(m),
                name(n),
                busy.len() - 2
            )
        }
    };
    let who = busy.first().map_or(a, |b| b.0);
    Some((face(s, who, conversation::LIVE), text))
}

/// The steps a teammate took for one message: since what they handed back before it.
fn steps_for<'a>(s: &'a State, thread: &str, v: &Value) -> Vec<&'a Value> {
    let child = field(&v["child"], "agentId");
    let before = s.items.get(thread).map_or(&[][..], Vec::as_slice);
    let from = before
        .iter()
        .filter(|o| field(&o["child"], "agentId") == child && field(o, "at") < field(v, "at"))
        .map(|o| field(o, "at"))
        .next_back()
        .unwrap_or("");
    let mine = s.items.get(child).map_or(&[][..], Vec::as_slice);
    mine.iter()
        .filter(|i| field(i, "kind") == "tool" && i["internal"] != true)
        .filter(|i| !conversation::housekeeping(i))
        .filter(|i| field(i, "at") > from && field(i, "at") <= field(v, "at"))
        .collect()
}
/// What is under a teammate's message depends on this.
pub(super) fn stamp(s: &State, thread: &str, v: &Value, h: &mut impl std::hash::Hasher) {
    use std::hash::Hash;
    let key = format!("work-{}", field(v, "id"));
    let open = s.expanded.contains(&key);
    open.hash(h);
    let child = field(&v["child"], "agentId");
    let crew = s.crew(s.run_of(thread));
    find(crew, child)["result"].to_string().hash(h);
    judge(crew, child).is_some().hash(h);
    if s.tools() {
        for i in steps_for(s, thread, v) {
            step_stamp(s, child, i, h)
        }
    }
}
pub(super) fn step_stamp(s: &State, agent: &str, v: &Value, h: &mut impl std::hash::Hasher) {
    use std::hash::Hash;
    (field(v, "id"), v["rev"].as_u64(), field(v, "status")).hash(h);
    s.expanded
        .contains(&format!("open-{}", steps::key(agent, v)))
        .hash(h)
}
/// What the leader did on the way to a message: one line, closed until asked for.
pub(super) fn work(s: &State, agent: &str, id: &str, all: &[&Value], busy: bool) -> El {
    let steps = steps::calls(s, agent, format!("work-{id}"), all, busy);
    col().w_full().pl(14.).child(steps)
}
/// The review of someone's work, while it is being looked at.
fn judge<'a>(crew: &'a [Value], author: &str) -> Option<&'a Value> {
    let part = title(find(crew, author)).to_lowercase();
    let mut busy = crew
        .iter()
        .filter(|a| a["profile"] == "reviewer" && working(a));
    let one = busy.next()?;
    let on = |a: &&Value| title(a).to_lowercase().contains(&part);
    match busy.next() {
        None => Some(one),
        Some(other) => [one, other].into_iter().chain(busy).find(on),
    }
}
/// Under a teammate's message: the files it is about, who reviewed them, and the work behind it.
pub(super) fn behind(s: &State, thread: &str, v: &Value, from: &Value) -> Option<El> {
    // An answer has nothing behind it.
    if answered(s.crew(s.run_of(thread)), v) && rows(&v["child"]["handback"]["changed"]).is_empty()
    {
        return None;
    }
    let id = field(from, "id").to_owned();
    let crew = s.crew(s.run_of(thread));
    let changed = rows(&v["child"]["handback"]["changed"]);
    let latest = s
        .items
        .get(thread)
        .and_then(|all| {
            all.iter().rfind(|o| {
                field(&o["child"], "agentId") == id
                    && !rows(&o["child"]["handback"]["changed"]).is_empty()
            })
        })
        .is_some_and(|o| o["id"] == v["id"]);
    let mut about = vec![];
    match changed {
        [] => {}
        [one] => about.push(
            field(one, "path")
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .to_owned(),
        ),
        many => about.push(format!("{} files", many.len())),
    }
    if latest {
        let review = &from["result"]["verification"]["review"];
        let by = |a: &Value| match field(a, "called") {
            "" => String::new(),
            n => format!(" by {n}"),
        };
        match review["passed"].as_bool() {
            Some(true) => about.push(format!(
                "reviewed{}",
                by(find(crew, field(review, "agentId")))
            )),
            Some(false) => about.push(format!(
                "sent back{}",
                by(find(crew, field(review, "agentId")))
            )),
            None if judge(crew, &id).is_some() => about.push("in review".into()),
            None => {}
        }
    }
    let mut out = col().w_full().pl(14.);
    let steps = if s.tools() {
        steps_for(s, thread, v)
    } else {
        vec![]
    };
    if about.is_empty() && steps.is_empty() {
        return None;
    }
    if !about.is_empty() {
        let (words, open) = (about.join(" · "), id.clone());
        out = out.child(
            button(
                line().h(22.).child(label(&words, 12., 480., MUTED)),
                format!("about-{}", field(v, "id")),
                format!("{words}, open the task"),
                false,
            )
            .self_start()
            .on_press(move |s: &mut State| s.show_task(&open)),
        )
    }
    if !steps.is_empty() {
        let key = format!("work-{}", field(v, "id"));
        out = out.child(steps::calls(s, &id, key, &steps, false))
    }
    Some(out)
}
/// What a report without a message says in a chat: its opening words, never a table or a heading.
pub(super) fn gist(text: &str) -> String {
    let plain = |l: &&str| {
        !l.is_empty()
            && !l.starts_with(['#', '|', '-', '*', '>', '`'])
            && !l.starts_with(|c: char| c.is_ascii_digit())
            || l.starts_with("**")
    };
    let first = text.lines().map(str::trim).find(plain).unwrap_or_default();
    let first = first.replace("**", "").replace('`', "");
    if first.is_empty() {
        return "My report is ready.".into();
    }
    if first.chars().count() <= 320 {
        return first;
    }
    let cut: String = first.chars().take(320).collect();
    let end = cut.rfind(". ").map_or(cut.len(), |i| i + 1);
    cut[..end].to_owned()
}
