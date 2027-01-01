//! An agent's thread as a conversation: what you said, what it said, who it brought in, and
//! one quiet line for the work in between. Agents' words are untrusted.
use super::{steps::flip, *};
use rune::memo;
use std::hash::{DefaultHasher, Hash, Hasher};

/// A comfortable reading width; the message box lines up with it.
pub(super) const WIDTH: f32 = 720.;
const GUTTER: f32 = 32.;

/// The state worth a word in the header. A finished agent is only waiting for you.
pub(super) fn state(status: &str) -> &str {
    match status {
        "running" | "pending" => "Working",
        "paused" => "Paused",
        "failed" => "Ran into a problem",
        "cancelled" => "Stopped",
        _ => "",
    }
}

/// How a row of the thread takes its room.
#[derive(Clone, Copy)]
enum Flow {
    /// A long piece of a reply that arrived at once.
    Block,
    /// At once, in one glide.
    Whole,
    /// As it is opened and shut.
    Folds,
    /// Line by line, as its words arrive.
    Written,
}
const FOLD: rune::Spring = rune::Spring::new(0.26, 0.);
/// How fast the thread makes room: a long answer is open in a fifth of a second.
pub(super) const SNAP: rune::Spring = rune::Spring::new(0.16, 0.);

pub(super) enum Turn<'a> {
    /// A message to this agent: the user's, or its parent's.
    Heard(&'a Value),
    Said(&'a Value),
    /// Finished tool calls in a row.
    Tools(Vec<&'a Value>),
    /// A call that is still running, or an edit with its own card.
    Tool(&'a Value),
    /// What one of the team wrote to another.
    Passed(&'a Value),
    /// The steps behind the message with this id.
    Work(&'a str, Vec<&'a Value>),
    /// Helpers it brought in together.
    Crew(Vec<&'a Value>),
}

/// capcomd's own commands: spawning, checking, merging and reporting show as people, messages and
/// tasks instead.
pub(super) fn housekeeping(v: &Value) -> bool {
    match field(v, "kind") {
        "tool" => {
            let kind = field(&v["tool"], "kind");
            matches!(
                kind,
                "spawn" | "wait" | "message" | "report" | "verify" | "merge"
            ) || field(v, "text")
                .trim_start_matches("Run ")
                .starts_with("capcomd ")
        }
        _ => false,
    }
}

/// The thread in the order things happened.
fn turns<'a>(
    s: &'a State,
    a: &Value,
    items: &'a [Value],
    before: Option<u64>,
    busy: bool,
    chat: bool,
) -> Vec<Turn<'a>> {
    let id = field(a, "id");
    let shown: Vec<(usize, &Value)> = items
        .iter()
        .enumerate()
        .filter(|(_, v)| {
            !before.is_some_and(|n| v["order"].as_u64().is_some_and(|order| order < n))
                && (s.prefs.internal || v["internal"] != true && !housekeeping(v))
                // While it thinks, the line at the end says so.
                && field(v, "kind") != "thinking"
        })
        .collect();
    // Older messages come with the page they belong to.
    let from = before
        .and(shown.first())
        .map_or("", |(_, v)| field(v, "at"));
    let opening = field(find(&s.runs, s.run_of(id)), "goal").trim();
    let mates = s.crew(s.run_of(id));
    let passed = |m: &Value| chat && chat::between(mates, id, m);
    let mut heard: Vec<&Value> = s
        .messages
        .iter()
        .filter(|m| (m["to"] == id || passed(m)) && (s.prefs.internal || m["internal"] != true))
        // The goal, written to someone of the team, is at the top already.
        .filter(|m| !m["tagged"].is_array() || field(m, "text").trim() != opening)
        .filter(|m| m["local"] == true || field(m, "at") >= from)
        .collect();
    heard.reverse();
    let mut crew: Vec<&Value> = s
        .crew(s.run_of(id))
        .iter()
        .filter(|v| v["parent"] == id && field(v, "createdAt") >= from && !crate::talks(v))
        .collect();
    crew.sort_by(|a, b| field(b, "createdAt").cmp(field(a, "createdAt")));
    let mut out = Vec::new();
    let mut catch_up = |out: &mut Vec<Turn<'a>>, now: Option<&str>| {
        loop {
            let due = |v: Option<&&'a Value>, key: &str| {
                v.is_some_and(|v| {
                    now.is_none_or(|now| !field(v, key).is_empty() && field(v, key) < now)
                })
            };
            let (message, helper) = (due(heard.last(), "at"), due(crew.last(), "createdAt"));
            let first = match (heard.last(), crew.last()) {
                (Some(m), Some(c)) => m["local"] != true && field(m, "at") <= field(c, "createdAt"),
                _ => true,
            };
            if message && (first || !helper) {
                out.extend(heard.pop().map(|m| match passed(m) {
                    true => Turn::Passed(m),
                    false => Turn::Heard(m),
                }))
            } else if helper && let Some(c) = crew.pop() {
                match out.last_mut() {
                    Some(Turn::Crew(all)) => all.push(c),
                    _ => out.push(Turn::Crew(vec![c])),
                }
            } else {
                break;
            }
        }
    };
    for (_, v) in shown {
        catch_up(&mut out, Some(field(v, "at")));
        match (field(v, "kind"), out.last_mut()) {
            ("tool", last) if steps::foldable(v, busy) => match last {
                Some(Turn::Tools(all)) => all.push(v),
                _ => out.push(Turn::Tools(vec![v])),
            },
            ("tool", _) => out.push(Turn::Tool(v)),
            _ => out.push(Turn::Said(v)),
        }
    }
    catch_up(&mut out, None);
    out
}

fn capital(t: &str) -> String {
    let mut c = t.chars();
    c.next()
        .map_or(String::new(), |f| f.to_uppercase().chain(c).collect())
}

pub(super) fn words(t: &str) -> El {
    text(t.to_owned())
        .font(TextStyle::new(14., 400.).lh(21.))
        .color(ink(WHITE))
        .wrap()
        .selectable(true)
}
/// What can be done with a message: it shows over its bubble's corner while the pointer is on it,
/// so nothing moves and no message is taller for it. Only the newest answer can be gone on from,
/// because a fork knows the whole conversation.
fn handy(s: &State, key: &str, text: &str, fork: Option<(String, String)>) -> El {
    let done = s.copied.as_ref().is_some_and(|c| c.0 == key);
    let act = |key: String, name: &str, art: &'static Icon| {
        button(
            row()
                .size(26., 24.)
                .center()
                .child(icon(art, 14.).color(ink(MUTED))),
            key,
            name,
            false,
        )
        .help(name.to_owned())
        .radius(6.)
    };
    let (at, words) = (key.to_owned(), text.to_owned());
    let (name, art) = if done {
        ("Copied", &branch_menu::CHECK)
    } else {
        ("Copy message", &viewer::COPY)
    };
    let wide = if fork.is_some() { 57. } else { 31. };
    let mut tools = line()
        .absolute_frac(1., 0.)
        .offset(-wide - 8., -15.)
        .group_opacity(0., 1.)
        .gap(0.)
        .padding(2.)
        .radius(9.)
        .border(0.5, veil(0.13))
        .fill(ink(0x242428))
        .child(
            act(format!("copy-{key}"), name, art)
                .on_press(move |s: &mut State, tx: &mut Tx| s.copy(&at, &words, tx)),
        );
    if let Some((run, agent)) = fork {
        tools = tools.child(
            act(format!("fork-{key}"), "Fork from here", &beside::FORK)
                .on_press(move |s: &mut State, tx: &mut Tx| s.fork(&run, &agent, tx)),
        )
    }
    tools
}
/// A message with [`handy`] on it. The gap above belongs to it, so the tools there can be reached.
fn within_reach(above: f32, content: El) -> El {
    col()
        .w_full()
        .mt(-above)
        .pt(above)
        .hover_group()
        .child(content)
}
/// The user's words, on the right.
fn bubble(t: &str) -> El {
    balloon(words(t))
}
/// Their words, with whoever they tagged in their colour and face.
fn tagged(people: &[crate::Person], t: &str, (run, picked): (&str, &Value)) -> El {
    if !rows(picked).is_empty() {
        thread_content::with_skills(people, t, run, picked)
    } else if people.iter().any(|p| t.contains(&format!("@{}", p.name))) {
        thread_content::plain_words(people, t)
    } else {
        words(t)
    }
}
fn balloon(content: El) -> El {
    col()
        .self_end()
        .max_w_frac(0.8)
        .px(14.)
        .py(9.)
        .radius(18.)
        .continuous_corners()
        .fill(veil(0.11))
        .child(content)
}
/// What the user said, under the files that came with it.
fn heard(
    s: &State,
    people: &[crate::Person],
    key: String,
    t: &str,
    files: &[Value],
    skills: (&str, &Value),
) -> El {
    let said = crate::files::said(t, files);
    let about = result::asked(said);
    let said = about.as_ref().map_or(said, |a| &a.1);
    // The line it is about sits small above the question.
    let wrap = |words: El| {
        balloon(match &about {
            Some((name, _)) => col()
                .gap(2.)
                .child(label(name, 11.5, 500., 0xa9baff).key("asked-about"))
                .child(words),
            None => words,
        })
    };
    if files.is_empty() {
        return folded(s, people, key, said, skills, wrap);
    }
    let shown = attach::shown(s, &key, files, said);
    let mut out = col().w_full().gap(6.).child(shown);
    if !said.trim().is_empty() {
        out = out.child(folded(s, people, key, said, skills, wrap))
    }
    out
}
/// Text that may run long: its first lines, then "Show more".
fn folded(
    s: &State,
    people: &[crate::Person],
    key: String,
    t: &str,
    skills: (&str, &Value),
    wrap: impl Fn(El) -> El,
) -> El {
    let long = t.len() > 900 || t.lines().count() > 12;
    if !long {
        return wrap(tagged(people, t, skills));
    }
    let open = s.expanded.contains(&key);
    let mut all = col().gap(6.).child(if open {
        tagged(people, t, skills)
    } else {
        tagged(people, t, skills).max_lines(10)
    });
    all = all.child(
        toggle_text(
            &key.clone(),
            if open { "Show less" } else { "Show more" },
            open,
        )
        .on_press(move |s: &mut State| flip(s, &key)),
    );
    wrap(all)
}
pub(super) fn toggle_text(key: &str, name: &str, open: bool) -> El {
    button(
        line().h(24.).child(label(name, 12.5, 500., MUTED)),
        key,
        name,
        false,
    )
    .expanded(open)
    .self_start()
}
/// One turn of an agent: its face the first time it speaks, then its words.
fn spoken(who: Option<El>, content: El) -> El {
    row()
        .w_full()
        .items_start()
        .child(row().w(GUTTER).pt(1.).children(who))
        .child(content.w(0.).grow(1.).shrink().min_w(0.))
}
/// Whose words these are. Pressed, it tells who they were when they started.
fn portrait(key: &str, a: &Value) -> El {
    let art = crate::avatar::bot(a);
    if field(a, "profile").is_empty() {
        return art;
    }
    let (id, at) = (field(a, "id").to_owned(), key.to_owned());
    button(art, key, format!("About {}", who(a)), false)
        .radius(6.)
        .on_press(move |s: &mut State| s.show_soul(at.clone(), id.clone()))
}
/// Who is speaking, in their own colour: someone the user gave a name.
fn nameplate(a: &Value) -> Option<El> {
    let name = field(a, "called");
    (!name.is_empty()).then(|| {
        line()
            .h(20.)
            .child(label(name, 12.5, 540., crate::avatar::tint(a)))
    })
}
/// Their words, in a bubble on the left.
pub(super) fn said_by(content: El) -> El {
    col()
        .self_start()
        .max_w_full()
        .px(14.)
        .py(10.)
        .radius(18.)
        .continuous_corners()
        .fill(veil(0.05))
        .child(content)
}
/// The name above a message from someone other than the thread's own agent.
pub(super) fn named(key: &str, a: &Value, content: El) -> El {
    let id = field(a, "id").to_owned();
    let name = if field(a, "parent").is_empty() && field(a, "called").is_empty() {
        "planner"
    } else {
        who(a)
    };
    spoken(
        Some(portrait(&format!("face-{key}"), a)),
        col()
            .gap(3.)
            .child(
                button(
                    nameplate(a)
                        .unwrap_or_else(|| line().h(22.).child(label(name, 13., 600., WHITE))),
                    key,
                    format!("Open {name}"),
                    false,
                )
                .self_start()
                .on_press(move |s: &mut State| s.select_agent(id.clone())),
            )
            .child(content),
    )
}

/// What a helper is doing, or how it left off, in one line.
pub(super) fn progress(s: &State, a: &Value) -> String {
    let status = field(a, "status");
    // Getting an agent ready is capcomd's own business.
    let doing = match field(&a["activity"], "kind") {
        "setup" => "",
        _ => field(&a["activity"], "text"),
    };
    if s.question(field(a, "id")).is_some() {
        return "Has a question for you".into();
    }
    // Who holds it up, by name.
    let crew = s.crew(s.run_of(field(a, "id")));
    let names = |ids: &[&str]| {
        let known: Vec<_> = ids
            .iter()
            .map(|id| find(crew, id))
            .filter(|v| !v.is_null())
            .collect();
        match known[..] {
            [] => None,
            [one] => Some(who(one).to_owned()),
            [one, other] => Some(format!("{} and {}", who(one), who(other))),
            [one, ..] => Some(format!("{} and {} others", who(one), known.len() - 1)),
        }
    };
    if let Some(them) = names(&[field(&a["asked"], "to")]) {
        return format!("Asked {them} a question");
    }
    let waits: Vec<_> = rows(&a["activity"]["wake"]["agents"])
        .iter()
        .filter_map(Value::as_str)
        .filter(|id| {
            matches!(
                field(find(crew, id), "status"),
                "running" | "pending" | "paused"
            )
        })
        .collect();
    if let Some(them) = names(&waits) {
        return format!("Waiting for {them}");
    }
    // capcomd's own steps, without their IDs.
    match field(&a["activity"]["wake"], "opKind") {
        _ if status != "running" => {}
        "verify" | "check" => return "Checking the work".into(),
        "merge" => return "Merging the work".into(),
        _ => {}
    }
    match status {
        "running" if !doing.is_empty() => doing.into(),
        "running" | "pending" => "Thinking".into(),
        "done" if a["result"]["verdict"]["passed"] == true => "Approved the work".into(),
        "done" if a["result"]["verdict"]["passed"] == false => "Asked for changes".into(),
        "done" => "Finished".into(),
        other => state(other).into(),
    }
}
/// The face at work is drawn larger than the ones beside messages.
pub(super) const LIVE: f32 = 2.;
/// The live line: the agent's face at work and what it is doing now.
/// The last line of a thread. Its room is always there, so nothing moves when the agent starts,
/// goes from one step to the next, or ends.
pub(super) fn live(id: &str, compact: bool, face: Option<El>, doing: &str) -> El {
    let mut content = row().h(28.).items_center();
    if !doing.is_empty() {
        content = content
            .child(steps::shimmer(doing))
            .role("status")
            .label(doing.to_owned())
    }
    spoken(face, content)
        .pt(if compact { 8. } else { 16. })
        .key(format!("live-{id}"))
}
/// Is a step of this kind told by a command or a file?
pub(super) fn technical(kind: &str) -> bool {
    matches!(
        kind,
        "read"
            | "edit"
            | "write"
            | "search"
            | "run"
            | "test"
            | "build"
            | "install"
            | "check"
            | "git"
            | "web"
            | "tool"
    )
}
/// A step without its commands and files, for who doesn't ask to see them.
pub(super) fn in_short(kind: &str) -> &'static str {
    match kind {
        "read" | "search" => "Looking through the project",
        "web" => "Looking on the web",
        "edit" | "write" => "Making changes",
        "check" | "test" => "Testing",
        _ => "Working",
    }
}
/// What it is at, in a few words: the step it is on, who it waits for, or that it thinks.
fn doing(s: &State, a: &Value, items: &[Value]) -> String {
    if s.writing(field(a, "id")) {
        // The words themselves show it.
        return String::new();
    }
    match items.last().filter(|v| v["status"] == "open") {
        Some(v) if field(v, "kind") == "tool" && !housekeeping(v) && !s.tools() => {
            in_short(field(&v["tool"], "kind")).into()
        }
        Some(v) if field(v, "kind") == "tool" && !housekeeping(v) => {
            let what = field(v, "text").lines().next().unwrap_or_default();
            [
                ("Read ", "Reading "),
                ("Run ", "Running "),
                ("Edit ", "Editing "),
                ("Write ", "Writing "),
                ("Search ", "Searching "),
                ("Find ", "Finding "),
                ("List ", "Listing "),
                ("Fetch ", "Fetching "),
                ("Delete ", "Deleting "),
            ]
            .iter()
            .find_map(|(verb, now)| Some(format!("{now}{}", what.strip_prefix(verb)?)))
            .unwrap_or_else(|| {
                // Another server's tool goes by its own name.
                let name = steps::name(&v["tool"]);
                if name.is_empty() || what.is_empty() {
                    "Working".into()
                } else if what.contains(name) {
                    format!("Using {}", name.replace('_', " "))
                } else {
                    what.to_owned()
                }
            })
        }
        Some(v) if field(v, "kind") == "thinking" => match steps::thinking_for(v) {
            Some(n) if n > 2 => format!("Thinking · {n}s"),
            _ => "Thinking".into(),
        },
        _ if !rows(&a["activity"]["wake"]["agents"]).is_empty()
            || !field(&a["asked"], "to").is_empty() =>
        {
            progress(s, a)
        }
        _ => "Thinking".into(),
    }
}
/// A new project before its planner arrives: your message is already there, and it is thinking.
pub(super) fn opening(s: &State, run: &Value) -> El {
    let said = ["goal", "label", "title"]
        .iter()
        .map(|k| field(run, k))
        .find(|t| !t.is_empty())
        .unwrap_or_default();
    let default = serde_json::json!({"profile":"planner"});
    let folk = match s.people(field(run, "id")) {
        known if known.is_empty() => s.teammates(&s.prefs.repo),
        known => known,
    };
    let planner = lead_menu::current(s, None)
        .filter(|_| s.starting)
        .map_or(&default, |c| c.0);
    // Written to someone of the team, it is them who answers.
    let to = crate::addressed(&folk, field(planner, "name"), said);
    let planner = folk
        .iter()
        .find(|p| to.first() == Some(&p.profile))
        .map_or(planner, |p| &p.agent);
    let face = crate::avatar::feeling(planner, LIVE, crate::mood::Mood::Think);
    let compact = s.prefs.compact;
    stack()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .items_center()
        .px(if compact { 10. } else { 20. })
        .py(12.)
        .scroll(ScrollSpec::stick_bottom())
        .child(
            col()
                .w_full()
                .max_w(WIDTH)
                .child(heard(
                    s,
                    &folk,
                    "opening".into(),
                    said,
                    rows(&run["files"]),
                    (field(run, "id"), &run["skills"]),
                ))
                .child(live(
                    "opening",
                    compact,
                    Some(face),
                    &skills::using(&run["skills"], None)
                        .or_else(|| attach::looking(rows(&run["files"])))
                        .map_or("Thinking".into(), |at| capital(&at)),
                )),
        )
}

/// A report in prose, or a verdict: a long one is behind "Show more".
pub(super) fn prose(s: &State, key: &str, v: &Value) -> El {
    let child = &v["child"];
    let verdict = child["verdict"]["passed"].is_boolean();
    let mut shown = v.clone();
    let blocks = shown["blocks"].as_array_mut();
    let mut out = stack().gap(8.);
    let mut left = blocks.as_ref().map_or(0, |b| b.len());
    if verdict {
        // The first block says the verdict in prose, for clients that don't read it.
        if let Some(b) = blocks
            && field(b.first().unwrap_or(&Value::Null), "t") == "paragraph"
        {
            b.remove(0);
            // And the reasons after it, which the card gives too.
            let given = ["reasons", "findings"]
                .iter()
                .map(|k| rows(&child["verdict"][*k]).len())
                .max();
            if b.first()
                .is_some_and(|l| l["t"] == "list" && Some(rows(&l["items"]).len()) == given)
            {
                b.remove(0);
            }
            left = b.len()
        }
        out = out.child(steps::verdict(&child["verdict"]));
        if left == 0 {
            return out;
        }
    }
    if left < 2 || field(v, "text").len() <= 280 {
        return out.child(thread_content::message(s, &shown));
    }
    let key = format!("more-{key}");
    let open = s.expanded.contains(&key);
    if !open && let Some(b) = shown["blocks"].as_array_mut() {
        b.truncate(1)
    }
    let name = if open { "Show less" } else { "Show more" };
    let press = key.clone();
    out.child(thread_content::message(s, &shown))
        .child(toggle_text(&key, name, open).on_press(move |s: &mut State| flip(s, &press)))
}

/// What a finished or growing item looks like depends on: its id, revision and state.
fn stamp(v: &Value, h: &mut DefaultHasher) {
    field(v, "id").hash(h);
    v["rev"].as_u64().hash(h);
    field(v, "status").hash(h);
    field(v, "text").len().hash(h);
}
fn version(f: impl FnOnce(&mut DefaultHasher)) -> u64 {
    let mut h = DefaultHasher::new();
    f(&mut h);
    h.finish()
}

pub(super) fn feed(s: &State, a: &Value, items: &[Value], before: Option<u64>) -> El {
    let id = field(a, "id");
    let mates = s.crew(s.run_of(id));
    let root = field(a, "parent").is_empty();
    let busy = matches!(field(a, "status"), "running" | "pending");
    let gap = if s.prefs.compact { 8. } else { 16. };
    let mut out = col().w_full().max_w(WIDTH);
    if before.is_some() {
        let agent = id.to_owned();
        out = out.child(
            toggle_text(&format!("earlier-{id}"), "Load earlier messages", false)
                .self_center()
                .on_press(move |s: &mut State| {
                    s.get(Query::Thread(
                        s.run_of(&agent).to_owned(),
                        agent.clone(),
                        before,
                    ));
                }),
        )
    } else {
        let goal = field(find(&s.runs, s.run_of(id)), "goal");
        let task = if root && !goal.is_empty() {
            goal
        } else {
            field(a, "task")
        };
        let key = format!("task-{id}");
        let parent = find(mates, field(a, "parent"));
        let folk = s.people(s.run_of(id));
        if task.is_empty() {
        } else if parent.is_null() {
            let run = find(&s.runs, s.run_of(id));
            let files = if root { rows(&run["files"]) } else { &[] };
            let skills = if root { &run["skills"] } else { &Value::Null };
            out = out.child(heard(s, &folk, key, task, files, (s.run_of(id), skills)))
        } else {
            out = out.child(named(
                &format!("from-{id}"),
                parent,
                thread_content::brief(s, &folk, a, &key),
            ))
        }
    }
    // A team's thread is a chat: messages, and who is at work.
    let chat = !s.prefs.internal && chat::is(s, a, items);
    let mut all = turns(s, a, items, before, busy, chat);
    if chat {
        let reported: Vec<&str> = items
            .iter()
            .filter(|v| field(&v["tool"], "kind") == "report")
            .map(|v| field(v, "at"))
            .collect();
        all = chat::tidy(s, a, all, &reported, busy)
    }
    // What was run and read on the way is for who asks to see it.
    if !s.tools() {
        all.retain(|t| !matches!(t, Turn::Tools(_) | Turn::Tool(_) | Turn::Work(..)))
    }
    // An open preview or player changes on its own; otherwise a row is rebuilt only when what it
    // shows does, so a message being written costs one row, whatever the length of the thread.
    let still = s.clip.is_none();
    let expanded = |key: &str, h: &mut DefaultHasher| s.expanded.contains(key).hash(h);
    // A new name or face shows in the rows already there.
    let people = version(|h| {
        for m in mates {
            (who(m), field(m, "avatarSeed"), m["avatarParts"].to_string()).hash(h)
        }
        for p in s.people(s.run_of(id)) {
            (
                p.name,
                field(&p.agent, "avatarSeed"),
                p.agent["avatarParts"].to_string(),
            )
                .hash(h)
        }
    });
    // Its face shows once per stretch of its own messages.
    // While it works, its face is at the end, where the work is, and not at the top of what it is
    // saying now.
    let working_now = (busy || s.writing(id)) && s.question(id).is_none();
    let tail = all
        .iter()
        .rposition(|t| match t {
            Turn::Heard(_) => true,
            Turn::Said(v) => {
                field(v, "kind") == "handoff" || !field(&v["question"], "answer").is_empty()
            }
            _ => false,
        })
        .map_or(0, |i| i + 1);
    // The newest answer, once nobody is working: a new conversation can go on from it.
    let newest = (root && !crate::view::busy_crew(mates))
        .then(|| {
            all.iter().rposition(
                |t| matches!(t, Turn::Said(v) if matches!(field(v, "kind"), "say" | "handoff")),
            )
        })
        .flatten();
    let fork = |i: usize| (newest == Some(i)).then(|| (s.run_of(id).to_owned(), id.to_owned()));
    // What came of it sits under the word it was closed with.
    let closed = if root {
        result::after(s, s.run_of(id), &all, crate::view::busy_crew(mates))
    } else {
        None
    };
    let mut made = super::artifact::cards(s, s.run_of(id), id, root, &all);
    made.extend(super::vault::cards(s, s.run_of(id), id, root, &all));
    made.extend(super::share::cards(s, s.run_of(id), id, root, &all));
    let copied = |key: &str| s.copied.as_ref().is_some_and(|c| c.0 == key);
    let mut speaking = false;
    let mut said_last = "";
    let mut working = false;
    // Rows far from what is on screen are measured, not laid out or drawn.
    let mut past = col()
        .key(format!("past-{id}"))
        .w_full()
        .growth(rune::GrowthSpec {
            spring: SNAP,
            ..Default::default()
        })
        .virtualize(60.)
        .virtual_keep_mounted_up_to(40);
    for (i, turn) in all.iter().enumerate() {
        // Steps in a row sit together.
        let work = matches!(turn, Turn::Tools(_) | Turn::Tool(_));
        let top: f32 = if work && std::mem::replace(&mut working, work) {
            2.
        } else if matches!(turn, Turn::Work(..)) {
            3.
        } else {
            gap
        };
        working = work;
        let mut place = |key: String, version: u64, flow: Flow, build: &dyn Fn() -> El| {
            let version = (version, top.to_bits(), people);
            let row = || {
                let row = col().w_full().pt(top).child(build());
                match flow {
                    Flow::Whole => row.arrives_whole(),
                    Flow::Block => row.fold_glide(SNAP),
                    Flow::Folds => row.fold_glide(FOLD),
                    Flow::Written => row.streaming(true).adaptive_stream(0.),
                }
            };
            past.push_child(if still {
                memo(key, version, row)
            } else {
                row().key(key)
            });
        };
        // Its name is there from its first word; its face waits while it is at work at the end.
        let own = |(first, at_work): (bool, bool), content: El| {
            spoken(
                (first && (chat || !at_work)).then(|| portrait(&format!("face-{id}-{i}"), a)),
                match nameplate(a).filter(|_| first) {
                    Some(name) => col().gap(3.).child(name).child(content),
                    None => content,
                },
            )
        };
        match turn {
            Turn::Heard(m) => {
                let from = find(mates, field(m, "from"));
                let t = field(m, "text");
                let key = format!("heard-{id}-{}", m["seq"]);
                let v = version(|h| {
                    (
                        t,
                        from.is_null(),
                        attach::stamp(s, m),
                        s.expanded.contains(&key),
                    )
                        .hash(h)
                });
                place(key.clone(), v, Flow::Whole, &|| {
                    if from.is_null() {
                        heard(
                            s,
                            &s.people(s.run_of(id)),
                            key.clone(),
                            t,
                            rows(&m["files"]),
                            (s.run_of(id), &m["skills"]),
                        )
                    } else {
                        named(&format!("name-{key}"), from, words(t))
                    }
                });
                speaking = false
            }
            Turn::Tools(calls) => {
                let first = (
                    !std::mem::replace(&mut speaking, true),
                    working_now && i >= tail,
                );
                let v = version(|h| {
                    (first, busy).hash(h);
                    expanded(&steps::group_key(id, calls), h);
                    for v in calls {
                        stamp(v, h);
                        expanded(&format!("open-{}", steps::key(id, v)), h)
                    }
                });
                // The row a first call opened is the one the next calls join.
                let key = format!("row-{}", steps::group_key(id, calls));
                place(key, v, Flow::Folds, &|| {
                    own(
                        first,
                        steps::calls(s, id, steps::group_key(id, calls), calls, busy),
                    )
                })
            }
            Turn::Tool(v) => {
                let first = (
                    !std::mem::replace(&mut speaking, true),
                    working_now && i >= tail,
                );
                let key = steps::key(id, v);
                let version = version(|h| {
                    (first, busy).hash(h);
                    stamp(v, h);
                    expanded(&format!("open-{key}"), h)
                });
                place(key, version, Flow::Folds, &|| {
                    own(first, steps::call(s, id, v, busy))
                })
            }
            Turn::Passed(m) => {
                let from = find(mates, field(m, "from"));
                let to = field(find(mates, field(m, "to")), "called");
                let key = format!("passed-{id}-{}", m["seq"]);
                place(key.clone(), 0, Flow::Whole, &|| {
                    let said = thread_content::answering(m, to);
                    let folk = s.people(s.run_of(id));
                    let words = thread_content::with_skills(
                        &folk,
                        field(&said, "text"),
                        s.run_of(id),
                        &m["skills"],
                    );
                    named(&format!("name-{key}"), from, said_by(words))
                });
                speaking = false
            }
            Turn::Work(of, all) => {
                let key = format!("work-{of}");
                let v = version(|h| {
                    expanded(&key, h);
                    for v in all {
                        chat::step_stamp(s, id, v, h)
                    }
                });
                place(format!("row-{key}"), v, Flow::Folds, &|| {
                    spoken(None, chat::work(s, id, of, all, busy))
                })
            }
            Turn::Crew(helpers) => {
                let first = (
                    !std::mem::replace(&mut speaking, true),
                    working_now && i >= tail,
                );
                let v = version(|h| {
                    first.hash(h);
                    crew::beside(s).hash(h);
                    expanded(&format!("crew-{}-all", field(helpers[0], "id")), h);
                    for a in helpers {
                        a["result"].to_string().hash(h);
                        (field(a, "id"), who(a), field(a, "status"), progress(s, a)).hash(h);
                        crate::mood::of(s, a).hash(h);
                        s.question(field(a, "id")).is_some().hash(h)
                    }
                });
                let key = format!("crew-{id}-{}", field(helpers[0], "id"));
                place(key, v, Flow::Whole, &|| {
                    own(first, crew::group(s, s.run_of(id), helpers))
                })
            }
            Turn::Said(v) => {
                let key = steps::key(id, v);
                let t = field(v, "text");
                match field(v, "kind") {
                    "question" => {
                        let q = &v["question"];
                        // Somebody proposed for the team has a card while it waits, then a line.
                        if q["kind"] == "profile" {
                            let line = hire::decided(s, s.run_of(id), field(v, "id"), q);
                            past = past.children(
                                line.map(|l| row().w_full().center().pt(top).key(key).child(l)),
                            );
                            continue;
                        }
                        // An open one is asked at the end of the thread, with its choices.
                        if q["state"] == "open" && s.question(id).is_some() {
                            continue;
                        }
                        let asker = field(q, "asker");
                        if !asker.is_empty() && asker != id {
                            past = past.child(
                                row()
                                    .w_full()
                                    .center()
                                    .pt(top)
                                    .key(key)
                                    .child(sub(t).shrink().min_w(0.)),
                            );
                            continue;
                        }
                        let first = (
                            !std::mem::replace(&mut speaking, true),
                            working_now && i >= tail,
                        );
                        past = past.child(
                            own(first, words(field(q, "question")).w_full())
                                .pt(top)
                                .key(key),
                        );
                        let (answer, by) = (field(q, "answer"), field(q, "by"));
                        if !answer.is_empty() {
                            let from = find(mates, by);
                            past = past.child(
                                if from.is_null() {
                                    col().w_full().child(bubble(answer))
                                } else {
                                    named(
                                        &format!("answer-{}", field(v, "id")),
                                        from,
                                        words(answer),
                                    )
                                }
                                .pt(gap)
                                .key(format!("reply-{}", field(v, "id"))),
                            );
                            speaking = false
                        }
                    }
                    "handoff" => {
                        let from = find(mates, field(&v["child"], "agentId"));
                        // Someone of the team speaks for themselves; a worker's report is for
                        // whoever leads, unless something in it is the user's to know.
                        let theirs = crew::speaks(mates, from);
                        if !theirs && !from.is_null() && !crew::matters(mates, from, v) {
                            continue;
                        }
                        let version = version(|h| {
                            stamp(v, h);
                            (newest == Some(i), copied(&key)).hash(h);
                            from.is_null().hash(h);
                            crate::mood::of(s, from).hash(h);
                            if theirs {
                                chat::stamp(s, id, v, h)
                            }
                            for i in tasks::attached(s, from) {
                                let p = s.pictures.get(&i.path);
                                (i.path, p.is_some_and(viewer::Picture::is_ready)).hash(h)
                            }
                            expanded(&format!("warned-{key}"), h);
                            expanded(&format!("more-{key}"), h)
                        });
                        place(key.clone(), version, Flow::Folds, &|| {
                            if theirs {
                                let said = match field(&v["child"], "say") {
                                    "" => field(v, "text"),
                                    say => say,
                                };
                                within_reach(
                                    top,
                                    crew::reply(
                                        s,
                                        id,
                                        &key,
                                        v,
                                        from,
                                        handy(s, &key, said, fork(i)),
                                    ),
                                )
                            } else {
                                own((false, false), crew::handed(s, id, &key, v, from))
                            }
                        });
                        speaking = false
                    }
                    "note" => {
                        past = past.child(
                            row()
                                .w_full()
                                .center()
                                .pt(top)
                                .key(key)
                                .child(sub(t).shrink().min_w(0.)),
                        )
                    }
                    kind => {
                        let written = s.written(v);
                        if s.held(v) || t.is_empty() && rows(&v["blocks"]).is_empty() {
                            continue;
                        }
                        let first = (
                            !std::mem::replace(&mut speaking, true),
                            working_now && i >= tail,
                        );
                        let version = version(|h| {
                            (first, written, newest == Some(i), copied(&key)).hash(h);
                            stamp(v, h)
                        });
                        let flow = if s.flows(v) || written.is_none() && steps::open(v, busy) {
                            Flow::Written
                        } else if written.is_some() {
                            Flow::Block
                        } else {
                            Flow::Whole
                        };
                        place(key.clone(), version, flow, &|| {
                            let content = match written {
                                Some(n) => thread_content::message(s, &crate::pace::so_far(v, n)),
                                None => thread_content::message(s, v),
                            };
                            // One still being written isn't there to take yet.
                            let tools = (kind == "say" && matches!(flow, Flow::Whole))
                                .then(|| handy(s, &key, t, fork(i)));
                            let taken = tools.is_some();
                            let whole = own(
                                first,
                                if kind == "error" {
                                    content.padding(12.).radius(14.).fill(ink(AMBER).alpha(0.1))
                                } else if !field(a, "called").is_empty() {
                                    // The row stretches what it holds; a bubble keeps to its words.
                                    // Lists, tables and code need the width settled first.
                                    let plain = rows(&v["blocks"])
                                        .iter()
                                        .all(|b| matches!(field(b, "t"), "paragraph" | "open"));
                                    if plain {
                                        col().child(said_by(content).children(tools))
                                    } else {
                                        said_by(content).w_full().children(tools)
                                    }
                                } else if taken {
                                    col().w_full().child(content).children(tools)
                                } else {
                                    content
                                },
                            );
                            if taken {
                                within_reach(top, whole)
                            } else {
                                whole
                            }
                        });
                        said_last = t
                    }
                }
            }
        }
        if closed == Some(i) {
            past.push_child(
                spoken(None, result::card(s, s.run_of(id)))
                    .pt(8.)
                    .key(format!("result-row-{id}")),
            );
        }
        for (n, (_, card)) in made.extract_if(.., |(at, _)| *at == i).enumerate() {
            past.push_child(
                spoken(None, card)
                    .pt(8.)
                    .key(format!("artifact-row-{id}-{i}-{n}")),
            );
        }
    }
    // What it is at, when that is a skill or files it was given.
    let last_step = items
        .last()
        .filter(|v| busy && field(v, "kind") == "tool" && v["tool"]["skills"].is_array());
    let given = match all.last() {
        Some(Turn::Heard(m)) => Some(*m),
        None if root && before.is_none() => Some(find(&s.runs, s.run_of(id))),
        _ => None,
    };
    let looking = skills::using(given.map_or(&Value::Null, |m| &m["skills"]), last_step)
        .or_else(|| attach::looking(rows(&given?["files"])));
    let summary = field(&a["result"], "summary");
    // Nothing follows the conversation but the agent itself, or the room it works in.
    let last = said_last.is_empty() && !summary.is_empty() || field(a, "status") == "failed";
    if chat {
        // Are its newest words among those the thread shows?
        let newest = items.iter().rfind(|v| field(v, "kind") == "say");
        let shown = newest.is_some_and(|v| {
            all.iter()
                .any(|t| matches!(t, Turn::Said(o) if o["id"] == v["id"]))
        });
        let own = match all.last() {
            Some(Turn::Heard(_)) => chat::Own::Owed,
            _ if shown && s.writing(id) => chat::Own::Writing,
            _ if shown && s.pace.answered.contains_key(id) => chat::Own::Closing,
            _ => chat::Own::Other,
        };
        if let Some((face, mut text)) = chat::live(s, a, own) {
            if let Some(at) = &looking
                && let Some(who) = text.strip_suffix(" is thinking")
            {
                text = format!("{who} is {at}")
            }
            past.push_child(live(id, s.prefs.compact, Some(face), &text));
        }
    } else {
        let answering = |m: &&Value| {
            m["parent"] == id
                && crate::talks(m)
                && matches!(field(m, "status"), "running" | "pending")
        };
        if working_now || !last && s.question(id).is_none() && !mates.iter().any(|m| answering(&m))
        {
            let face = working_now.then(|| face(s, a, LIVE));
            // It has just answered: its turn is closing, or its next step is about to show.
            let answered = s.pace.answered.contains_key(id);
            let doing = if working_now && !answered {
                doing(s, a, items)
            } else {
                String::new()
            };
            let doing = match &looking {
                Some(at) if doing == "Thinking" || last_step.is_some() => capital(at),
                _ => doing,
            };
            past.push_child(live(id, s.prefs.compact, face, &doing));
        }
        // And whoever of the team the user wrote to, while they answer.
        for m in mates.iter().filter(answering) {
            {
                let steps = s.items.get(field(m, "id")).map_or(&[][..], Vec::as_slice);
                let doing = match doing(s, m, steps) {
                    d if d.is_empty() => "Writing".to_owned(),
                    d => d,
                };
                past.push_child(live(
                    field(m, "id"),
                    s.prefs.compact,
                    Some(self::face(s, m, LIVE)),
                    &format!("{}: {doing}", field(m, "called")),
                ));
            }
        }
    }
    out = out.child(past);
    if busy {
        return out;
    }
    let result = &a["result"];
    if said_last.is_empty() && !summary.is_empty() {
        out = out.child(spoken(Some(crate::avatar::bot(a)), words(summary)).pt(gap))
    }
    if field(a, "status") == "failed" {
        let why = field(result, "error");
        out = out.child(
            spoken(
                None,
                words(if why.is_empty() {
                    "This stopped before it was finished."
                } else {
                    why
                })
                .color(ink(AMBER)),
            )
            .pt(gap),
        )
    }
    out
}

/// When the seconds of a live thought next change, if one is on screen.
pub(super) fn next_tick(s: &State) -> Option<i64> {
    let runs = s.on_screen();
    let waking = runs
        .iter()
        .flat_map(|r| s.crew(r))
        .filter(|a| field(a, "parent").is_empty())
        .filter_map(|a| chat::waking(s, a))
        .min();
    let thought = runs
        .iter()
        .flat_map(|r| s.crew(r))
        .filter(|a| matches!(field(a, "status"), "running" | "pending"))
        .filter_map(|a| s.items.get(field(a, "id"))?.last())
        .find(|v| field(v, "kind") == "thinking" && v["status"] == "open")
        .and_then(|v| steps::millis(field(v, "at")))
        .map(|at| {
            let now = steps::now();
            now + 1000 - (now - at).rem_euclid(1000)
        });
    [waking, thought].into_iter().flatten().min()
}

/// The answers a question offers, and which one is suggested.
pub(super) fn answers(ask: &Value) -> Vec<(&str, bool)> {
    let recommend = field(&ask["subject"], "recommend");
    let mut all: Vec<_> = rows(&ask["subject"]["options"])
        .iter()
        .map(|o| o.as_str().unwrap_or(field(o, "label")))
        .map(|o| (o, o == recommend))
        .collect();
    if !recommend.is_empty() && !all.iter().any(|o| o.1) {
        all.insert(0, (recommend, true))
    }
    all
}
/// Several questions asked at once: each with its own answers, sent together once all have one.
pub(super) fn several(s: &State, ask: &Value) -> Option<El> {
    let asked = rows(&ask["subject"]["questions"]);
    if asked.is_empty() {
        return None;
    }
    let id = field(ask, "approvalId");
    let mut out = col().w_full().gap(16.);
    for (i, q) in asked.iter().enumerate() {
        let key = crate::model::part(id, i);
        let typed = s.answers.get(&key);
        let own = typed.is_some_and(|d| !d.text.trim().is_empty());
        let mut one = col().w_full().gap(5.).child(
            words(field(q, "question"))
                .font(TextStyle::new(14., 540.).lh(21.))
                .w_full(),
        );
        for (n, o) in rows(&q["options"]).iter().enumerate() {
            let (name, leads) = (field(o, "label"), field(o, "leads"));
            let on = !own && s.picks.get(&key).is_some_and(|p| p == name);
            let (at, pick) = (key.clone(), name.to_owned());
            one = one.child(
                button(
                    line()
                        .w_full()
                        .min_h(34.)
                        .px(10.)
                        .py(7.)
                        .gap(10.)
                        .child(
                            col()
                                .w(0.)
                                .grow(1.)
                                .min_w(0.)
                                .gap(1.)
                                .child(tasks::said(name, WHITE))
                                .children((!leads.is_empty()).then(|| tasks::said(leads, MUTED))),
                        )
                        .children(on.then(|| icon(&branch_menu::CHECK, 14.).color(ink(WHITE)))),
                    format!("pick-{key}-{n}"),
                    if leads.is_empty() {
                        name.to_owned()
                    } else {
                        format!("{name}. {leads}")
                    },
                    on,
                )
                .radius(9.)
                .fill(veil(if on { 0.16 } else { 0.06 }))
                .disabled(s.busy)
                .on_press(move |s: &mut State| {
                    s.answers.insert(at.clone(), TextEdit::default());
                    s.picks.insert(at.clone(), pick.clone());
                }),
            )
        }
        if let Some(d) = typed {
            let hint = if rows(&q["options"]).is_empty() {
                "Your answer…"
            } else {
                "Something else…"
            };
            one = one.child(
                line()
                    .w_full()
                    .h(34.)
                    .px(6.)
                    .radius(9.)
                    .fill(ink(0x262628))
                    .child(
                        super::prose(d, &format!("answer-{key}"), hint)
                            .grow(1.)
                            .shrink()
                            .min_w(0.)
                            .single_line()
                            .on_edit_opt(move |s: &mut State| s.answers.get_mut(&key)),
                    ),
            )
        }
        out = out.child(one)
    }
    let (ready, to) = (s.replies(ask), id.to_owned());
    let waits = ready.is_none();
    Some(
        out.child(
            row().child(
                soul::press(&format!("send-{id}"), "Answer", !waits, move |s| {
                    if let Some(all) = &ready {
                        s.answer(&to, all)
                    }
                })
                .opacity(if waits { 0.4 } else { 1. })
                .disabled(waits || s.busy),
            ),
        ),
    )
}
/// A question the agent stopped on: asked in its own words, with one-press answers. Anything
/// typed below answers it too.
pub(super) fn question(s: &State, ask: &Value, agent: &str) -> El {
    let id = field(ask, "approvalId");
    let subject = &ask["subject"];
    let who = find(s.crew(s.run_of(agent)), requester(ask));
    let mut out = col().key(format!("request-{id}")).gap(10.);
    let parts = several(s, ask);
    if parts.is_none() {
        out = out.child(words(field(ask, "question")).w_full())
    }
    if let Some(why) = subject["why"].as_str() {
        out = out.child(words(why).color(ink(MUTED)).w_full())
    }
    let mut choices = row().w_full().flex_wrap().gap(8.).children(parts);
    for (i, (option, best)) in answers(ask).into_iter().enumerate() {
        let (ask, answer) = (id.to_owned(), option.to_owned());
        choices = choices.child(
            button(
                row()
                    .px(14.)
                    .py(8.)
                    .max_w_full()
                    .child(words(option).selectable(false).shrink().min_w(0.)),
                format!("option-{id}-{i}"),
                if best {
                    format!("{option}, suggested")
                } else {
                    option.to_owned()
                },
                false,
            )
            .max_w_full()
            .radius(17.)
            .fill(veil(if best { 0.13 } else { 0.05 }))
            .border(0.5, veil(if best { 0.3 } else { 0.14 }))
            .disabled(s.busy)
            .on_press(move |s: &mut State| s.answer(&ask, &answer)),
        )
    }
    // Where the answers lead, when it said.
    for o in rows(&subject["options"]) {
        if let Some(leads) = o["leads"].as_str() {
            out = out.child(
                words(&format!("{}: {leads}", field(o, "label")))
                    .color(ink(MUTED))
                    .w_full(),
            )
        }
    }
    out = out.child(choices);
    if field(who, "id") == agent {
        spoken(
            Some(crate::avatar::feeling(who, 1.5, crate::mood::Mood::Ask)),
            out,
        )
    } else {
        named(&format!("asker-{id}"), who, out)
    }
}
