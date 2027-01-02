//! The work of the open thread, sorted so that it answers in order: is anything blocked, what is in
//! progress, what is left, and what is done. One card says what was asked, how it stands and what proves it.
use super::*;
use serde_json::json;

/// How far a part is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Stage {
    /// Its agent waits for the user.
    Asks,
    Working,
    /// Written; its checks, review or merge are still to come.
    Checking,
    /// Nobody is on it yet.
    Next,
    Failed,
    Done,
}
use Stage::*;
pub(super) const RED: u32 = 0xff9c92;
glyph!(
    RING,
    "M20 12A8 8 0 0 1 19.34 15.18M17.66 17.66A8 8 0 0 1 14.94 19.44M12 20A8 8 0 0 1 8.82 19.34M6.34 17.66A8 8 0 0 1 4.56 14.94M4 12A8 8 0 0 1 4.66 8.82M6.34 6.34A8 8 0 0 1 9.06 4.56M12 4A8 8 0 0 1 15.18 4.66M17.66 6.34A8 8 0 0 1 19.44 9.06"
);
glyph!(WARN, "M12 4 21 19.5H3ZM12 10V14M12 16.8v.01");
glyph!(
    EYE,
    "M2.5 12Q7 5.5 12 5.5T21.5 12Q17 18.5 12 18.5T2.5 12ZM12 9.2a2.8 2.8 0 1 1 0 5.6a2.8 2.8 0 1 1 0-5.6"
);
glyph!(BACK, "M9 7 4 12 9 17M4 12H15A5 5 0 0 1 15 22");
pub(crate) struct Task<'a> {
    pub key: String,
    pub name: &'a str,
    pub stage: Stage,
    /// What it reports: what holds it up, what went wrong, or what to know about its work.
    pub notes: Vec<String>,
    pub agent: Option<&'a Value>,
    /// Brought in by the lead of another part.
    pub inner: bool,
}
/// An agent this long on one step may be stuck.
const STUCK: i64 = 10 * 60_000;

pub(super) fn plain(said: &str) -> String {
    let line = said.lines().map(str::trim).find(|l| !l.is_empty());
    line.unwrap_or("").replace(['`', '*'], "")
}
/// What to know before trusting a finished part: what wasn't checked, its risks, and what it leaves
/// to the user.
fn caveats(s: &State, a: &Value) -> Vec<String> {
    let v = &a["result"]["typed"]["value"];
    let mut out = vec![];
    for c in rows(&v["checked"]) {
        let result = field(c, "result");
        if result.starts_with("not run") {
            out.push(format!("Not run: {}", plain(field(c, "check"))))
        } else if result.starts_with("failed") {
            out.push(format!("Failed: {}", plain(field(c, "check"))))
        }
    }
    for (key, name) in [("risks", "Risk"), ("decide", "Your call")] {
        for t in rows(&v[key]).iter().filter_map(Value::as_str) {
            out.push(format!("{name}: {}", plain(t)))
        }
    }
    for r in requirements(s, a) {
        if field(r, "state") != "met" {
            out.push(format!("Not proven: {}", plain(field(r, "text"))))
        }
    }
    for v in own_records(s, a) {
        if is_static(v) && v["outcome"] == "fail" {
            out.extend(field(v, "excerpt").lines().map(plain))
        }
    }
    out
}
/// What the reviewer of this work was asked to judge, each with its answer.
fn requirements<'a>(s: &'a State, a: &Value) -> &'a [Value] {
    let by = field(&a["result"]["verification"]["review"], "agentId");
    rows(&find(&s.agents, by)["result"]["typed"]["value"]["requirements"])
}
/// The evidence of the verification behind this work.
fn own_records<'a>(s: &'a State, a: &'a Value) -> impl Iterator<Item = &'a Value> {
    let id = &a["result"]["verification"]["id"];
    let all = s
        .details
        .get("evidence")
        .map_or(&[][..], |e| rows(&e["records"]));
    all.iter()
        .filter(move |v| !v["vfyId"].is_null() && v["vfyId"] == *id)
}
/// What capcomd reads from the change alone: whether it took tests away, or left its task's files.
/// It is a reason to look, never a check that ran.
fn is_static(v: &Value) -> bool {
    matches!(field(&v["verifier"], "name"), "tests-kept" | "scope")
}
/// These agents' work, what needs the user first and what is over last.
pub(super) fn of<'a>(s: &State, run: &str, agents: &[&'a Value]) -> Vec<Task<'a>> {
    let live = active(find(&s.runs, run));
    let mut out: Vec<_> = agents
        .iter()
        .map(|a| {
            let (stage, notes) = of_agent(s, a, live);
            Task {
                key: field(a, "id").into(),
                name: title(a),
                stage,
                notes,
                agent: Some(a),
                inner: false,
            }
        })
        .collect();
    let order = [Asks, Failed, Working, Checking, Next, Done];
    out.sort_by_key(|t| {
        let at = order.iter().position(|x| *x == t.stage);
        (at, t.notes.is_empty())
    });
    out
}
/// Where an agent's own work is, and what there is to report about it.
fn of_agent(s: &State, a: &Value, live: bool) -> (Stage, Vec<String>) {
    if let Some(ask) = s.question(field(a, "id")) {
        return (Asks, vec![plain(field(ask, "question"))]);
    }
    let asks = s.approvals.get(&s.run).map_or(&[][..], Vec::as_slice);
    if asks.iter().any(|v| requester(v) == field(a, "id")) {
        return (Asks, vec!["Wants your approval".into()]);
    }
    let result = &a["result"];
    match field(a, "status") {
        "failed" => {
            let why = ["error", "summary"].map(|k| plain(field(result, k)));
            let why = why.into_iter().find(|w| !w.is_empty());
            (
                Failed,
                vec![why.unwrap_or_else(|| conversation::progress(s, a))],
            )
        }
        "cancelled" => (Failed, vec!["Stopped".into()]),
        "done" | "handed-off" => {
            let changed = !field(result, "commit").is_empty();
            if !changed || result["merge"]["state"] == "merged" {
                return (Done, caveats(s, a));
            }
            match result["verification"]["pass"].as_bool() {
                Some(false) => (
                    if live { Checking } else { Failed },
                    vec!["Checks failed".into()],
                ),
                _ if live => (Checking, vec![]),
                // Without a planner to take it further, it stays where it is.
                Some(true) => (
                    Failed,
                    vec!["Checks passed, but it was never merged".into()],
                ),
                None => (Failed, vec!["Written, but never checked or merged".into()]),
            }
        }
        _ => {
            let doing = conversation::progress(s, a);
            let held = !rows(&a["activity"]["wake"]["agents"]).is_empty()
                || !field(&a["asked"], "to").is_empty();
            let still = steps::millis(field(&a["activity"], "at")).map(|t| steps::now() - t);
            let note = match still {
                _ if held => Some(doing),
                Some(ms) if ms > STUCK => {
                    Some(format!("{} minutes on one step: {doing}", ms / 60_000))
                }
                _ => None,
            };
            (Working, note.into_iter().collect())
        }
    }
}
/// What a planned part waits for, by name. Blockers are `task` or `task.outcome`.
fn waits(all: &[Value], t: &Value) -> Option<String> {
    let mut names: Vec<&str> = vec![];
    let holds = rows(&t["outcomes"])
        .iter()
        .flat_map(|o| rows(&o["blockers"]));
    for b in rows(&t["blockedBy"]).iter().chain(holds) {
        let id = b.as_str()?.split('.').next()?;
        let on = all.iter().find(|t| field(t, "taskId") == id);
        let name = on.map_or(id, title);
        if !names.contains(&name) {
            names.push(name)
        }
    }
    match names[..] {
        [] => None,
        [one] => Some(format!("After {one}")),
        [one, two] => Some(format!("After {one} and {two}")),
        [one, ..] => Some(format!("After {one} and {} more", names.len() - 1)),
    }
}
/// The open thread's parts, in the planner's order: what it planned, then what it gave a helper
/// without planning it first. Most planners only do the second.
pub(crate) fn all(s: &State) -> Vec<Task<'_>> {
    let live = active(find(&s.runs, &s.run));
    let lead = &s.lead(&s.run)["id"];
    let planned = s
        .details
        .get("board")
        .map_or(&[][..], |b| rows(&b["tasks"]));
    let mut out: Vec<Task> = vec![];
    for t in planned {
        let agent = s
            .agents
            .iter()
            .find(|a| a["id"] == t["holder"] || a["id"] != *lead && title(a) == title(t));
        let parts = rows(&t["outcomes"]);
        let count = |k: &str| parts.iter().filter(|o| o["state"] == k).count();
        let (accepted, handed) = (count("accepted"), count("submitted"));
        let now = agent.map(|a| of_agent(s, a, live));
        let (stage, mut notes) = match (field(t, "status"), now) {
            ("done", _) => (Done, agent.map_or(vec![], |a| caveats(s, a))),
            (_, Some((Asks, notes))) => (Asks, notes),
            ("claimed", Some((stage @ (Working | Failed), notes))) => (stage, notes),
            _ if handed > 0 => (Checking, vec![]),
            ("claimed", _) => (Working, vec![]),
            _ => (Next, waits(planned, t).into_iter().collect()),
        };
        if stage == Working && accepted > 0 {
            notes.insert(0, format!("{accepted} of {} pieces done", parts.len()))
        }
        out.push(Task {
            key: field(t, "taskId").into(),
            name: title(t),
            stage,
            notes,
            agent,
            inner: false,
        })
    }
    let taken: Vec<_> = out
        .iter()
        .filter_map(|t| t.agent.map(|a| field(a, "id")))
        .collect();
    let mut found: Vec<Task> = vec![];
    for a in &s.agents {
        let id = field(a, "id");
        if a["id"] == *lead || taken.contains(&id) || crate::talks(a) {
            continue;
        }
        let (stage, notes) = of_agent(s, a, live);
        // A review is how a part gets checked, not a part. It only shows when it needs the user.
        if a["profile"] == "reviewer" && stage != Asks {
            continue;
        }
        found.push(Task {
            key: id.into(),
            name: title(a),
            stage,
            notes,
            agent: Some(a),
            inner: !a["parent"].is_null() && a["parent"] != *lead,
        })
    }
    // A lead's helpers go right under it.
    let (inner, top): (Vec<_>, Vec<_>) = found.into_iter().partition(|t| t.inner);
    out.extend(top);
    for t in inner.into_iter().rev() {
        let parent = t.agent.map_or("", |a| field(a, "parent"));
        let at = out
            .iter()
            .position(|o| o.agent.is_some_and(|a| field(a, "id") == parent));
        out.insert(at.map_or(out.len(), |i| i + 1), t)
    }
    out
}

pub(super) fn said(t: &str, color: u32) -> El {
    text(t.to_owned())
        .w_full()
        .font(TextStyle::new(12.5, 450.).lh(17.))
        .color(ink(color))
        .wrap()
}
/// What a part changed.
fn changed<'a>(s: &'a State, t: &Task) -> Vec<&'a Value> {
    let Some(a) = t.agent else {
        return vec![];
    };
    s.details.get("files").map_or(vec![], |f| {
        let own = |v: &&Value| v["agentId"] == a["id"];
        rows(&f["files"]).iter().filter(own).collect()
    })
}
/// One thing that stands for a part's work, or that is missing.
pub(crate) struct Proof<'a> {
    /// It held, it didn't, or it never ran.
    pub held: Option<bool>,
    /// In a word or two, for the closed row.
    pub short: String,
    pub full: String,
    /// What it looked at, or found.
    pub lines: Vec<String>,
    pub excerpt: &'a str,
    /// The reviewer, whose thread says more.
    pub by: &'a str,
}
/// The criteria a reviewer was given: the list that opens its task.
fn criteria(task: &str) -> Vec<String> {
    let Some(rest) = task.trim_start().strip_prefix("Acceptance criteria:") else {
        return vec![];
    };
    rest.lines()
        .skip_while(|l| l.trim().is_empty())
        .map_while(|l| l.trim().strip_prefix("- "))
        .map(|l| l.replace('`', ""))
        .collect()
}
/// The checks, the review and the merge behind an agent's work.
pub(crate) fn proofs<'a>(s: &'a State, a: &'a Value) -> Vec<Proof<'a>> {
    let result = &a["result"];
    if field(result, "commit").is_empty() {
        return vec![];
    }
    let verified = &result["verification"];
    let mut out = vec![];
    for v in own_records(s, a) {
        if is_static(v) {
            out.push(from_change(v));
            continue;
        }
        let held = match field(v, "outcome") {
            "pass" => Some(true),
            "fail" => Some(false),
            _ => None,
        };
        // A gate or a clean merge only counts when it stands in the way.
        if !is_check(v) && held != Some(false) {
            continue;
        }
        let said = field(v, "summary");
        let said = said.strip_prefix("default: ").unwrap_or(said);
        let (short, full) = match held {
            Some(true) => ("Checks passed", format!("Checks passed: {said}")),
            Some(false) => ("Check failed", format!("Failed: {said}")),
            None if said.starts_with("no command is configured") => (
                "No checks",
                "This project has no checks, so nothing was run".to_owned(),
            ),
            None => ("Check didn't run", format!("Didn't run: {said}")),
        };
        out.push(Proof {
            held,
            short: short.into(),
            full,
            lines: vec![],
            excerpt: field(v, "excerpt"),
            by: "",
        })
    }
    let review = &verified["review"];
    if let Some(passed) = review["passed"].as_bool() {
        let by = find(&s.agents, field(review, "agentId"));
        let asked = requirements(s, a);
        let met = asked.iter().filter(|r| r["state"] == "met").count();
        // Answered one by one, they have a place of their own.
        let mut lines = if asked.is_empty() {
            criteria(field(by, "task"))
        } else {
            vec![]
        };
        for f in rows(&by["result"]["typed"]["value"]["findings"]) {
            let at = field(f, "file");
            let text = plain(field(f, "text"));
            lines.push(if at.is_empty() {
                format!("Found: {text}")
            } else {
                format!("Found in {at}: {text}")
            })
        }
        out.push(Proof {
            held: Some(passed),
            short: match (passed, asked.len()) {
                (false, _) => "Changes asked".into(),
                (true, 0) => "Reviewed".into(),
                (true, all) => format!("{met} of {all} proven"),
            },
            full: if passed {
                "A reviewer approved it".into()
            } else {
                "A reviewer asked for changes".into()
            },
            lines,
            excerpt: "",
            by: field(by, "id"),
        })
    }
    if verified["pass"].is_null() {
        out.push(Proof {
            held: None,
            short: "Not checked yet".into(),
            full: "Not checked yet".into(),
            lines: vec![],
            excerpt: "",
            by: "",
        })
    }
    if result["merge"]["state"] == "merged" {
        out.push(Proof {
            held: Some(true),
            short: String::new(),
            full: match field(&result["merge"], "target") {
                "" => "Merged".into(),
                branch => format!("Merged into {branch}"),
            },
            lines: vec![],
            excerpt: "",
            by: "",
        })
    }
    out
}
/// A finding of capcomd's own on the change.
fn from_change(v: &Value) -> Proof<'_> {
    let tests = field(&v["verifier"], "name") == "tests-kept";
    let kept = v["outcome"] == "pass";
    Proof {
        held: kept.then_some(true),
        short: String::new(),
        full: match (tests, kept) {
            (true, true) => "No test was removed, skipped or loosened",
            (true, false) => "Its tests ask for less than before",
            (false, true) => "It stayed within its files",
            (false, false) => "It changed files outside its task",
        }
        .into(),
        lines: vec![],
        // Each finding is under "Look at this".
        excerpt: "",
        by: "",
    }
}
fn sign(held: Option<bool>, size: f32) -> El {
    let mark = match held {
        Some(true) => icon(&branch_menu::CHECK, size).color(ink(GREEN)),
        Some(false) => icon(&CLOSE, size).color(ink(RED)),
        None => icon(&RING, size).color(ink(DIM)),
    };
    row().size(size, 17.).center().child(mark)
}
fn caption(name: &str) -> El {
    label(name, 11.5, 560., DIM).h(20.)
}
fn output(t: &str) -> El {
    col()
        .w_full()
        .padding(8.)
        .radius(8.)
        .fill(veil(0.05))
        .child(
            text(t.to_owned())
                .w_full()
                .font(TextStyle::new(11., 400.).lh(15.).mono())
                .color(ink(MUTED))
                .wrap()
                .max_lines(16)
                .selectable(true),
        )
}
/// What was attached as proof of this agent's work, by it, by its reviewer or by its checks.
pub(crate) fn attached(s: &State, a: &Value) -> Vec<viewer::Item> {
    exhibits(s, who(a), |v| shows(v, a))
}
/// The same, without what they had shown before with an earlier answer.
pub(crate) fn attached_with(s: &State, thread: &str, v: &Value, a: &Value) -> Vec<viewer::Item> {
    let items = s.items.get(thread).map_or(&[][..], Vec::as_slice);
    let before = items
        .iter()
        .take_while(|i| i["id"] != v["id"])
        .filter(|i| i["child"]["agentId"] == a["id"])
        .map(|i| field(i, "at"))
        .last()
        .unwrap_or("");
    exhibits(s, who(a), |e| {
        shows(e, a) && (before.is_empty() || field(e, "startedAt") > before)
    })
}
fn exhibits(s: &State, about: &str, own: impl Fn(&Value) -> bool) -> Vec<viewer::Item> {
    let evidence = s.details.get("evidence");
    let all = evidence.map_or(&[][..], |e| rows(&e["records"]));
    all.iter()
        .filter(|v| own(v))
        .flat_map(|v| {
            // A check's own output is already with the check: only its pictures are shown.
            let agents = v["origin"] == "agent";
            let mut items = viewer::items(&s.run, v, about);
            items.retain(|i| agents || i.is_image());
            items
        })
        .collect()
}
/// Does this evidence show the work of this agent?
fn shows(v: &Value, a: &Value) -> bool {
    let result = &a["result"];
    let same = |x: &Value, y: &Value| x.as_str().is_some_and(|x| !x.is_empty() && y == x);
    let by = &v["agentId"];
    if v["origin"] != "agent" {
        return same(&v["vfyId"], &result["verification"]["id"]);
    }
    same(by, &a["id"])
        || same(by, &result["verification"]["review"]["agentId"])
        || same(&v["subject"]["commit"], &result["commit"])
}

/// A check that ran on the code. "Merges cleanly" and the gates' and reviewers' word are evidence
/// too, but nobody would call them tested.
pub(crate) fn is_check(v: &Value) -> bool {
    let name = field(&v["verifier"], "name");
    v["origin"] != "agent" && name != "merge-up" && !name.ends_with("judge") && !is_static(v)
}
/// What stands behind the work that landed, as far as it holds for all of it.
pub(crate) fn trust(tasks: &[Task], evidence: &Value) -> Option<(&'static str, bool)> {
    let records = evidence["records"].as_array()?;
    let landed: Vec<_> = tasks
        .iter()
        .filter(|t| t.stage == Done)
        .filter_map(|t| t.agent.map(|a| &a["result"]))
        .filter(|r| !field(r, "commit").is_empty())
        .collect();
    if landed.is_empty() {
        return None;
    }
    let checked = landed.iter().all(|r| {
        records
            .iter()
            .any(|v| is_check(v) && v["outcome"] == "pass" && v["vfyId"] == r["verification"]["id"])
    });
    // Only a part of the record: what isn't in it may still have run.
    if !checked && !evidence["next"].is_null() {
        return None;
    }
    let any = records
        .iter()
        .any(|v| is_check(v) && v["outcome"] == "pass");
    let reviewed = landed
        .iter()
        .all(|r| r["verification"]["review"]["passed"] == true);
    Some(match (checked, reviewed) {
        (true, true) => ("Checks passed and reviewed", true),
        (true, false) => ("Checks passed, not all of it reviewed", true),
        (false, _) if any => ("Checks ran on only some of it", false),
        (false, true) => ("Reviewed, but no checks ran", false),
        (false, false) => ("No checks ran, and not all of it was reviewed", false),
    })
}
/// What the planner leaves to the user, from its summary's own bullets.
pub(crate) fn calls(summary: &str) -> Vec<String> {
    summary
        .lines()
        .filter_map(|l| {
            let l = l.trim().strip_prefix(['-', '*'])?.replace(['*', '`'], "");
            let (head, rest) = l.trim().split_once(':')?;
            let head = head.to_lowercase();
            (["to decide", "your call", "decide", "risk", "risks"].contains(&head.trim()))
                .then(|| rest.trim().to_owned())
        })
        .filter(|t| !t.is_empty())
        .collect()
}
fn quote(id: &str) -> impl Fn(&Value) -> bool + '_ {
    move |v| v["kind"] == "question" && requester(v) == id
}
/// Merged, or finished without anything to merge.
fn merged(t: &Task) -> bool {
    t.agent
        .is_some_and(|a| a["result"]["merge"]["state"] == "merged")
}
/// Its last check turned it down, and it is at work on it again.
fn returned(t: &Task) -> bool {
    t.stage == Working
        && t.agent
            .is_some_and(|a| a["result"]["verification"]["pass"] == false)
}
fn stopped(t: &Task) -> bool {
    t.agent.is_some_and(|a| a["status"] == "cancelled")
}
/// The reviewer at work, when there is no doubt which part it is on.
fn judge<'a>(s: &'a State, t: &Task) -> Option<&'a Value> {
    if t.stage != Checking {
        return None;
    }
    let mut busy = s
        .agents
        .iter()
        .filter(|a| a["profile"] == "reviewer" && a["status"] == "running");
    let one = busy.next()?;
    let alone = busy.next().is_none() && all(s).iter().filter(|t| t.stage == Checking).count() == 1;
    let named = |a: &&Value| title(a).to_lowercase().contains(&t.name.to_lowercase());
    if alone {
        Some(one)
    } else {
        std::iter::once(one).chain(busy).find(named)
    }
}
/// `1:41`, or `2h 5m`.
pub(super) fn clock(ms: i64) -> String {
    let s = ms.max(0) / 1000;
    match s {
        0..3600 => format!("{}:{:02}", s / 60, s % 60),
        _ => format!("{}h {}m", s / 3600, s / 60 % 60),
    }
}
pub(super) fn ago(ms: i64) -> String {
    match ms.max(0) / 60_000 {
        0 => "now".into(),
        n @ 1..=59 => format!("{n}m"),
        n @ 60..=1439 => format!("{}h", n / 60),
        n => format!("{}d", n / 1440),
    }
}
fn since(t: &Task) -> Option<i64> {
    let a = t.agent?;
    let at = if t.stage == Working {
        "createdAt"
    } else {
        "updatedAt"
    };
    steps::millis(field(a, at)).map(|at| steps::now() - at)
}
/// When the next clock in the pane moves on.
pub(super) fn next_tick(s: &State) -> Option<i64> {
    let shown = s.peek || s.docked();
    if !shown || s.expanded_pane() || !matches!(s.overview, Overview::Tasks | Overview::Task) {
        return None;
    }
    let ran = all(s)
        .iter()
        .filter(|t| matches!(t.stage, Working | Checking))
        .filter_map(since)
        .filter(|ms| (0..3_600_000).contains(ms))
        .min()?;
    Some(steps::now() + 1000 - ran.rem_euclid(1000))
}
/// How it stands, in a word and a time.
fn state(t: &Task) -> (String, u32) {
    let ran = since(t);
    let with = |word: &str, time: Option<String>| match time {
        Some(time) => (format!("{word} {time}"), DIM),
        None => (word.to_owned(), DIM),
    };
    match t.stage {
        Asks => ("Needs you".into(), AMBER),
        Failed if stopped(t) => ("Stopped".into(), MUTED),
        Failed if t.agent.is_some_and(|a| a["status"] != "failed") => ("Not merged".into(), RED),
        Failed => ("Failed".into(), RED),
        Working if t.agent.is_some_and(|a| a["status"] == "paused") => ("Paused".into(), MUTED),
        Working if returned(t) => with("Fixing", ran.map(clock)),
        Working => with("Working", ran.map(clock)),
        Checking => with("Checking", ran.map(clock)),
        Next => (t.notes.first().cloned().unwrap_or_default(), DIM),
        Done if merged(t) => with("Merged", ran.map(ago)),
        Done => with("Done", ran.map(ago)),
    }
}
/// What was asked, in one line: the first sentence of the task.
fn asked(t: &Task) -> String {
    let task = plain(t.agent.map_or("", |a| field(a, "task")));
    let task = task.trim_start_matches(['#', ' ']);
    match task.split_once(". ") {
        Some((first, _)) => first.to_owned(),
        None => task.trim_end_matches('.').to_owned(),
    }
}
/// How many tests a check's output says passed: `41 pass`, `41 passed`.
pub(crate) fn tests(output: &str) -> Option<u64> {
    let words: Vec<_> = output.split_whitespace().collect();
    words
        .windows(2)
        .filter(|w| w[1].starts_with("pass"))
        .filter_map(|w| w[0].parse().ok())
        .max()
}
/// What stands behind a finished part, in a few words.
fn proven(s: &State, a: &Value) -> String {
    let mut out: Vec<String> = vec![];
    let mut all = proofs(s, a);
    // What held, then what is missing.
    all.sort_by_key(|p| p.held != Some(true));
    for p in all {
        match tests(p.excerpt) {
            Some(n) if p.held == Some(true) => out.push(format!("{n} tests")),
            _ if !p.short.is_empty() => out.push(p.short.clone()),
            _ => {}
        }
    }
    let mut line = String::new();
    for (i, p) in out.iter().enumerate() {
        if i == 0 {
            line.push_str(p)
        } else {
            line.push_str(", ");
            line.push_str(&p.to_lowercase())
        }
    }
    line
}

/// The face on it, with how it ended. A dashed ring while nobody is.
pub(super) fn mark(s: &State, t: &Task) -> El {
    let Some(a) = judge(s, t).or(t.agent) else {
        return row()
            .size(21., 20.)
            .center()
            .child(icon(&RING, 16.).color(ink(DIM)));
    };
    let mut out = row().size(21., 20.).center().child(face(s, a, 1.4));
    let end = match t.stage {
        Done => Some((&branch_menu::CHECK, GREEN)),
        Failed if !stopped(t) => Some((&CLOSE, RED)),
        _ => None,
    };
    if let Some((glyph, color)) = end {
        out = out.child(
            icon(glyph, 11.)
                .color(ink(color))
                .absolute(13., 11.)
                .a11y_hidden(),
        )
    }
    out
}
/// The line that changes: a small mark and a few words.
pub(super) fn note(glyph: &'static Icon, words: &str, tone: u32, lines: usize) -> El {
    row()
        .w_full()
        .gap(7.)
        .items_start()
        .child(
            row()
                .h(17.)
                .items_center()
                .child(icon(glyph, 13.).color(ink(if std::ptr::eq(glyph, &WARN) {
                    AMBER
                } else {
                    tone
                }))),
        )
        .child(
            said(words, tone)
                .w(0.)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .max_lines(lines),
        )
}
/// What to look at in a finished part. A long list is its first two, then how many there are.
pub(super) fn warnings(s: &State, key: &str, all: &[String], mut out: El) -> El {
    let many = all.len() > 3;
    let open = s.expanded.contains(key);
    let (shown, lines) = if many && !open {
        (2, 2)
    } else {
        (all.len(), 8)
    };
    for words in &all[..shown] {
        out = out.child(note(&WARN, words, WHITE, lines))
    }
    if many {
        let words = if open {
            "Show fewer".to_owned()
        } else {
            format!("{} more to look at", all.len() - shown)
        };
        let to = key.to_owned();
        out = out.child(
            row()
                .w_full()
                .pl(14.)
                .child(overview::link(key, &words, move |s| flip(s, &to))),
        )
    }
    out
}
fn now(s: &State, t: &Task) -> Option<El> {
    let a = t.agent;
    match t.stage {
        Asks | Next => None,
        Failed => t
            .notes
            .first()
            .filter(|_| !stopped(t))
            .map(|n| said(n, WHITE).max_lines(3)),
        Working if returned(t) => {
            let review = &a?["result"]["verification"]["review"];
            let by = find(&s.agents, field(review, "agentId"));
            let found = rows(&by["result"]["typed"]["value"]["findings"]).first();
            let missed = requirements(s, a?).iter().find(|r| r["state"] == "not met");
            let why = found
                .or(missed)
                .map_or("Its checks failed".into(), |f| plain(field(f, "text")));
            Some(note(&BACK, &why, MUTED, 2))
        }
        Working => match t.notes.iter().find(|n| !n.ends_with("pieces done")) {
            Some(n) => Some(note(&steps::CLOCK, n, MUTED, 2)),
            None if a?["status"] == "paused" => None,
            None => {
                let kind = field(&a?["activity"], "kind");
                let glyph = steps::sign(kind, matches!(kind, "command" | "shell"));
                Some(note(glyph, &conversation::progress(s, a?), DIM, 1))
            }
        },
        Checking => {
            let failed = !t.notes.is_empty();
            let passed = a.map_or(String::new(), |a| proven(s, a));
            let words = match (judge(s, t), passed.as_str()) {
                _ if failed => "Its checks failed",
                (Some(_), "" | "Not checked yet") => "In review",
                (None, "" | "Not checked yet") => "Checks and review to come",
                (_, said) => said,
            };
            Some(note(&EYE, words, if failed { RED } else { DIM }, 1))
        }
        Done => {
            if let Some(n) = t.notes.first() {
                let more = t.notes.len() - 1;
                let words = if more > 0 {
                    format!("{n} (+{more} more)")
                } else {
                    n.clone()
                };
                return Some(note(&WARN, &words, AMBER, 2));
            }
            let words = proven(s, a?);
            if !words.is_empty() {
                return Some(note(&marks::SHIELD, &words, DIM, 1));
            }
            // Nothing was written, so what it found is all there is.
            let result = &a?["result"];
            let came = plain(field(&result["typed"]["value"], "outcome"));
            let came = if came.is_empty() {
                plain(field(result, "summary"))
            } else {
                came
            };
            (!came.is_empty()).then(|| note(&steps::BUBBLE, &came, DIM, 1))
        }
    }
}
/// A question and its answers, on the card of whoever asks.
fn ask_card(s: &State, ask: &Value) -> El {
    let id = field(ask, "approvalId");
    let mut out = col().key(format!("request-{id}")).w_full().gap(5.);
    if let Some(parts) = conversation::several(s, ask) {
        return out.child(parts);
    }
    out = out.child(said(field(ask, "question"), WHITE));
    if let Some(why) = ask["subject"]["why"].as_str() {
        out = out.child(said(why, MUTED))
    }
    for (i, (option, best)) in conversation::answers(ask).into_iter().enumerate() {
        let (to, answer) = (id.to_owned(), option.to_owned());
        let mut item = row()
            .w_full()
            .min_h(30.)
            .px(8.)
            .py(6.)
            .gap(9.)
            .items_start()
            .child(
                row()
                    .size(17., 17.)
                    .center()
                    .radius(4.)
                    .fill(veil(0.1))
                    .child(label((i + 1).to_string(), 11., 520., MUTED)),
            )
            .child(said(option, WHITE).w(0.).grow(1.).shrink().min_w(0.));
        if best {
            item = item.child(label("Recommended", 11.5, 450., DIM).h(17.))
        }
        out = out.child(
            button(
                item,
                format!("option-{id}-{i}"),
                if best {
                    format!("{option}, suggested")
                } else {
                    option.to_owned()
                },
                false,
            )
            .radius(7.)
            .fill(veil(0.07))
            .disabled(s.busy)
            .on_press(move |s: &mut State| s.answer(&to, &answer)),
        )
    }
    let who = requester(ask).to_owned();
    out.child(
        row().child(
            button(
                line()
                    .h(26.)
                    .px(8.)
                    .child(label("Something else…", 12.5, 450., MUTED)),
                format!("other-{id}"),
                "Answer in your own words",
                false,
            )
            .on_press(move |s: &mut State, tx: &mut Tx| {
                s.peek = false;
                s.select_agent(who.clone());
                tx.focus(format!("message-{who}"), false)
            }),
        ),
    )
}
/// The name of a profile the user made, beside the part it is on.
pub(super) fn known(t: &Task) -> String {
    let who = t.agent.map_or("", |a| field(a, "called"));
    let who = who.split(" · ").next().unwrap_or("");
    if who == t.name {
        String::new()
    } else {
        who.to_owned()
    }
}
/// One task. `short`: a single line, for a long list where nothing is the matter with it.
/// Why whoever leads gave this to this one: "Didn't write it".
fn chosen(t: &Task) -> String {
    plain(t.agent.map_or("", |a| field(a, "why")))
}
fn card(s: &State, t: &Task, short: bool, first: bool) -> El {
    let (word, tone) = state(t);
    let who = known(t);
    let mut head = line()
        .w_full()
        .h(20.)
        .gap(6.)
        .child(label(t.name, 13., 500., WHITE).shrink().min_w(0.));
    if !who.is_empty() {
        let tint = t.agent.map_or(DIM, crate::avatar::tint);
        head = head.child(label(&who, 12., 520., tint).max_w(90.))
    }
    head = head.child(space());
    if short && matches!(t.stage, Working | Checking) && !returned(t) {
        let doing = match (t.stage, t.agent) {
            (Checking, _) => "Checking".to_owned(),
            (_, Some(a)) => conversation::progress(s, a),
            _ => String::new(),
        };
        let time = since(t).map(clock).unwrap_or_default();
        head = head
            .child(label(&doing, 12., 450., DIM).max_w(130.).shrink())
            .child(label(&time, 12., 450., DIM))
    } else {
        head = head.child(label(&word, 12., 480., tone).max_w(150.))
    }
    let mut body = col().w(0.).grow(1.).shrink().min_w(0.).gap(3.).child(head);
    if !short {
        let what = asked(t);
        if !what.is_empty() {
            body = body.child(label(&what, 12.5, 450., MUTED).w_full().h(18.))
        }
        if let Some(n) = now(s, t) {
            body = body.child(n)
        }
    }
    let why = chosen(t);
    if !short && t.stage != Done && !why.is_empty() {
        body = body.child(said(&why, DIM).max_lines(2))
    }
    let ask = t.agent.and_then(|a| {
        let asks = s.approvals.get(&s.run)?;
        asks.iter().find(|v| quote(field(a, "id"))(v))
    });
    let here = ask.is_some_and(|v| s.on_board(v));
    let pictured = !short
        && t.agent
            .is_some_and(|a| attached(s, a).iter().any(viewer::Item::is_image));
    if t.stage == Asks && !here && !short {
        // It is asked in the thread beside this.
        body = body.child(said(t.notes.first().map_or("", String::as_str), WHITE).max_lines(3))
    }
    let mut spoken = vec![t.name.to_owned(), word];
    spoken.extend(t.notes.iter().cloned());
    spoken.retain(|w| !w.is_empty());
    spoken.dedup();
    let key = t.key.clone();
    let press = button(
        row()
            .w_full()
            .pl(16.)
            .pr(14.)
            .pt(if short { 8. } else { 10. })
            .pb(if here || pictured {
                5.
            } else if short {
                8.
            } else {
                10.
            })
            .gap(8.)
            .items_start()
            .child(mark(s, t))
            .child(body),
        format!("task-{key}"),
        spoken.join(", "),
        false,
    )
    .radius(0.)
    .on_press(move |s: &mut State| {
        s.task = key.clone();
        s.show_overview(Overview::Task)
    });
    let mut out = col().w_full();
    if !first {
        out = out.child(rule(45.))
    }
    out = out.child(press);
    if let Some(pictures) = t
        .agent
        .filter(|_| !short)
        .and_then(|a| viewer::thumbs(s, &attached(s, a), 64., 44.))
    {
        out = out.child(row().w_full().pl(45.).pr(14.).pb(11.).child(pictures))
    }
    if let Some(ask) = ask.filter(|_| here) {
        out = out.child(
            col()
                .w_full()
                .pl(45.)
                .pr(14.)
                .pb(10.)
                .child(ask_card(s, ask)),
        )
    }
    out
}
fn rule(inset: f32) -> El {
    row()
        .w_full()
        .pl(inset)
        .pr(14.)
        .child(el().w(0.).grow(1.).h(0.5).fill(veil(0.1)))
}

/// Everything the pane's top line says: how far it is, and whether it is blocked.
pub(super) fn head(s: &State, all: &[Task]) -> El {
    let live = active(find(&s.runs, &s.run));
    let top: Vec<_> = all.iter().filter(|t| !t.inner).collect();
    if top.is_empty() {
        return line().child(label("Changes", 13., 560., WHITE));
    }
    let done = top.iter().filter(|t| t.stage == Done).count();
    let count = |want: Stage| all.iter().filter(|t| t.stage == want).count();
    let (asks, failed) = (count(Asks), count(Failed));
    let words = if done == top.len() && !live {
        "All done".to_owned()
    } else {
        format!("{done} of {} done", top.len())
    };
    // The first of each kind of face at work here.
    let mut kinds: Vec<&str> = vec![];
    let mut faces = row();
    for a in top.iter().filter_map(|t| t.agent) {
        let kind = field(a, "profile");
        if kinds.contains(&kind) || kinds.len() == 3 {
            continue;
        }
        faces = faces.child(
            row()
                .size(22., 22.)
                .center()
                .radius(7.)
                .fill(ink(0x3f3f43))
                .ml(if kinds.is_empty() { 0. } else { -5. })
                .child(crate::avatar::feeling(a, 1., Default::default())),
        );
        kinds.push(kind)
    }
    let blocked = match (asks, failed) {
        (0, 0) => String::new(),
        (0, n) => format!("{n} failed"),
        (1, _) => "1 needs you".into(),
        (n, _) => format!("{n} need you"),
    };
    let mut out = line().gap(8.);
    if !kinds.is_empty() {
        out = out.child(faces.a11y_hidden())
    }
    out = out.child(label(&words, 13., 560., WHITE)).child(space());
    if !blocked.is_empty() {
        out = out.child(label(
            &blocked,
            12.,
            540.,
            if asks > 0 { AMBER } else { RED },
        ))
    }
    // Said when someone asks, fails or finishes; never for a step in between.
    let spoken = [words, blocked].join(", ");
    out.role("status")
        .label(spoken.trim_end_matches(", ").to_owned())
        .live_region(rune::LiveRegion::Polite)
}
/// How a long list starts: this many in progress and up next before the rest is a line.
const BUSY: usize = 5;
const SOON: usize = 3;
pub(super) fn content(s: &State, all: &[Task]) -> El {
    let none = Value::Null;
    let goal = s.details.get("goal").unwrap_or(&none);
    let live = active(find(&s.runs, &s.run));
    let mut out = col().key("tasks").w_full().growth(rune::GrowthSpec {
        spring: conversation::SNAP,
        ..Default::default()
    });
    let ended =
        matches!(field(goal, "state"), "ready" | "stopped") || !goal["pullRequest"].is_null();
    if !live && ended {
        out = out.child(outcome(s, goal, all))
    }
    let files = s
        .details
        .get("files")
        .map_or(&[][..], |f| rows(&f["files"]));
    if all.is_empty() {
        // The planner did it alone: its changes are the work.
        let mut list = col().key("own-changes").w_full().px(8.);
        for f in files {
            list = list.child(overview::file(f))
        }
        return out.child(list);
    }
    let many = all.iter().filter(|t| !t.inner).count() > 8;
    // A lead's helpers are on the lead's own card, except when they need the user.
    let of = |stages: &[Stage]| -> Vec<&Task> {
        let mut list: Vec<_> = all
            .iter()
            .filter(|t| stages.contains(&t.stage))
            .filter(|t| !t.inner || matches!(t.stage, Asks | Failed))
            .collect();
        list.sort_by_key(|t| {
            let at = stages.iter().position(|x| *x == t.stage);
            // What has something to say about it goes first among its own.
            (at, t.stage == Done && t.notes.is_empty())
        });
        list
    };
    let sections = [
        (
            "blocked",
            if live { "Blocked" } else { "Didn't finish" },
            of(&[Asks, Failed]),
            usize::MAX,
        ),
        ("busy", "In progress", of(&[Working, Checking]), BUSY),
        ("next", "Up next", of(&[Next]), SOON),
        ("done", "Done", of(&[Done]), usize::MAX),
    ];
    // Finished and all well: the header has said it.
    let plain = !live && sections[..3].iter().all(|x| x.2.is_empty());
    let others = sections[..3].iter().any(|x| !x.2.is_empty());
    for (key, name, list, limit) in &sections {
        if list.is_empty() {
            continue;
        }
        let toggle = format!("tasks-{key}");
        let open = s.expanded.contains(&toggle);
        // While there is work to follow, what is done stays out of its way.
        let folded = *key == "done" && live && others && !open;
        if !plain {
            let look = list
                .iter()
                .filter(|t| t.stage == Done && !t.notes.is_empty())
                .count();
            let mut head = line()
                .w_full()
                .h(26.)
                .pl(16.)
                .pr(14.)
                .gap(6.)
                .child(label(
                    *name,
                    12.,
                    540.,
                    if *key == "blocked" && live {
                        AMBER
                    } else {
                        MUTED
                    },
                ))
                .child(label(list.len().to_string(), 12., 480., DIM))
                .child(space());
            if folded && look > 0 {
                head = head.child(label(format!("{look} to look at"), 12., 480., AMBER))
            }
            let foldable = *key == "done" && live && others;
            if foldable {
                head = head.child(icon(if open { &DOWN } else { &RIGHT }, 12.).color(ink(DIM)));
                let toggle = toggle.clone();
                head = button(
                    head,
                    toggle.clone(),
                    format!("{name}, {}", list.len()),
                    false,
                )
                .radius(0.)
                .expanded(open)
                .on_press(move |s: &mut State| flip(s, &toggle));
            }
            out = out.child(col().key(format!("head-{key}")).w_full().pt(6.).child(head))
        }
        if folded {
            continue;
        }
        let shown = if many && !open { *limit } else { usize::MAX };
        for (i, t) in list.iter().take(shown).enumerate() {
            let short = many && !matches!(t.stage, Asks | Failed);
            out = out.child(
                col()
                    .key(format!("row-{}", t.key))
                    .w_full()
                    .arrives_whole()
                    .child(card(s, t, short, i == 0)),
            )
        }
        if many && *limit < list.len() {
            let words = if open {
                "Show fewer".to_owned()
            } else {
                format!("{} more", list.len() - limit)
            };
            out = out.child(row().key(format!("more-{key}")).w_full().pl(39.).child(
                overview::link(&toggle.clone(), &words, move |s| flip(s, &toggle)),
            ))
        }
    }
    // Evidence that isn't about one part.
    let loose = exhibits(s, "", |v| {
        !all.iter().any(|t| t.agent.is_some_and(|a| shows(v, a)))
    });
    if !loose.is_empty() {
        let mut list = col()
            .w_full()
            .px(16.)
            .pt(12.)
            .gap(8.)
            .child(caption("Other evidence"));
        list = list.child(viewer::gallery(s, &loose, crate::panes::OVERVIEW - 32.));
        out = out.child(list.key("tasks-evidence"))
    }
    if s.details.get("board").is_some_and(|b| b["more"] == true) {
        out = out.child(sub("The plan is longer than what is listed here.").px(16.))
    }
    out
}
fn flip(s: &mut State, key: &str) {
    if !s.expanded.remove(key) {
        s.expanded.insert(key.to_owned());
    }
}
/// The end of the work: what came of it, whether to trust it, and what to do with it.
fn outcome(s: &State, goal: &Value, tasks: &[Task]) -> El {
    let mut c = col().w_full().px(16.).pt(4.).pb(14.).gap(7.);
    let words = plain(field(goal, "summary"));
    if !words.is_empty() {
        c = c.child(
            text(words)
                .w_full()
                .font(TextStyle::new(14., 500.).lh(20.))
                .color(ink(WHITE))
                .wrap()
                .selectable(true),
        )
    }
    if field(goal, "state") == "stopped" && !field(goal, "reason").is_empty() {
        c = c.child(note(&WARN, field(goal, "reason"), AMBER, 6))
    }
    if let Some((words, good)) = s.details.get("evidence").and_then(|e| trust(tasks, e)) {
        c = c.child(if good {
            note(&branch_menu::CHECK, words, MUTED, 2)
        } else {
            note(&WARN, words, AMBER, 2)
        })
    }
    for t in calls(field(goal, "summary")) {
        c = c.child(note(&WARN, &format!("Your call: {t}"), AMBER, 4))
    }
    let files = s
        .details
        .get("files")
        .map_or(&[][..], |f| rows(&f["files"]));
    let mut actions = row().w_full().flex_wrap().gap(6.).pt(4.);
    let mut any = false;
    let request = &goal["pullRequest"];
    let url = field(request, "url");
    let open = &goal["openPullRequest"];
    let white = |name: &str| {
        row()
            .h(29.)
            .px(11.)
            .radius(8.)
            .items_center()
            .fill(ink(WHITE))
            .child(label(name, 12.5, 560., GROUND))
    };
    if url.starts_with("https://") {
        let name = format!("Pull request #{} ↗", request["number"]);
        any = true;
        actions = actions.child(
            white(&name)
                .key("overview-pr")
                .role("link")
                .label("Open the pull request")
                .focusable(true)
                .href(url),
        )
    } else if request.is_null() && goal["state"] == "ready" && open["available"] != false {
        any = true;
        actions = actions.child(
            white("Open PR")
                .key("pr")
                .role("button")
                .label("Open a pull request")
                .focusable(true)
                .on_press(|s: &mut State| s.go(Page::Confirm("pull-request"))),
        )
    }
    if !files.is_empty() {
        any = true;
        let sum = |k: &str| files.iter().filter_map(|f| f[k].as_u64()).sum::<u64>();
        let total = json!({"added":sum("added"),"removed":sum("removed")});
        actions = actions.child(
            button(
                line()
                    .h(29.)
                    .px(11.)
                    .gap(8.)
                    .child(label("Changes", 12.5, 540., WHITE))
                    .child(overview::delta(&total)),
                "review-changes",
                "Review the changes",
                false,
            )
            .fill(veil(0.1))
            .on_press(|s: &mut State| s.show_overview(Overview::Files)),
        )
    }
    if any {
        c = c.child(actions)
    }
    if open["available"] == false && request.is_null() && !field(goal, "branch").is_empty() {
        // Where the work is matters more than why there is no button.
        c = c.child(
            note(&BRANCH, field(goal, "branch"), DIM, 1).help(field(open, "reason").to_owned()),
        )
    }
    col()
        .key("tasks-outcome")
        .w_full()
        .child(c)
        .child(rule(16.))
}

/// One task's own page: what was asked, what to look at, what proves it, and what it changed.
pub(super) fn one(s: &State, t: &Task, all: &[Task]) -> El {
    let section = |name: &str, extra: &str, body: El| {
        col().w_full().child(rule(16.)).child(
            col()
                .w_full()
                .px(16.)
                .py(12.)
                .gap(8.)
                .child(
                    line()
                        .gap(6.)
                        .child(label(name, 12., 540., MUTED))
                        .child(label(extra, 12., 480., DIM)),
                )
                .child(body),
        )
    };
    let (word, tone) = state(t);
    let word = if word.is_empty() {
        "Up next".into()
    } else {
        word
    };
    let mut line_ = line()
        .w_full()
        .gap(8.)
        .child(mark(s, t))
        .child(label(&word, 12.5, 500., if tone == DIM { MUTED } else { tone }).shrink())
        .child(space());
    if t.stage == Done
        && let Some(a) = t.agent
        && let (Some(from), Some(to)) = (
            steps::millis(field(a, "createdAt")),
            steps::millis(field(a, "updatedAt")),
        )
    {
        let took = steps::took((to - from).max(0) as u64);
        line_ = line_.child(label(format!("took {took}"), 12., 450., DIM))
    }
    let mut top = col().w_full().px(16.).pt(4.).pb(12.).gap(8.).child(line_);
    let task = t.agent.map_or("", |a| field(a, "task").trim());
    let mut out = col().w_full().key("task-page");
    if task.is_empty() {
        top = top.child(said(
            "The planner has this planned. No agent has started on it.",
            WHITE,
        ))
    } else {
        let a = t.agent.unwrap_or(&Value::Null);
        let folk = s.people(&s.run);
        top = top.child(thread_content::brief(s, &folk, a, "task-whole"))
    }
    let why = chosen(t);
    if !why.is_empty() {
        top = top.child(said(&why, DIM))
    }
    if matches!(t.stage, Working | Checking | Failed)
        && let Some(n) = now(s, t)
    {
        top = top.child(n)
    }
    out = out.child(top);
    let Some(a) = t.agent else {
        return out;
    };
    let id = field(a, "id");
    if t.stage == Asks {
        let asks = s.approvals.get(&s.run).map_or(&[][..], Vec::as_slice);
        let here = asks.iter().find(|v| quote(id)(v) && s.on_board(v));
        let body = match here {
            Some(v) => ask_card(s, v),
            None => said(t.notes.first().map_or("", String::as_str), WHITE),
        };
        out = out.child(section("Needs you", "", body))
    }
    // Each requirement is just below, with its answer.
    let notes: Vec<_> = t
        .notes
        .iter()
        .filter(|n| !n.starts_with("Not proven: "))
        .cloned()
        .collect();
    if t.stage == Done && !notes.is_empty() {
        let list = warnings(s, &format!("warned-{id}"), &notes, col().w_full().gap(6.));
        out = out.child(section("Look at this", "", list))
    }
    let asked = requirements(s, a);
    if !asked.is_empty() {
        let mut list = col().w_full().gap(8.);
        for r in asked {
            list = list.child(tick(r))
        }
        let met = asked.iter().filter(|r| r["state"] == "met").count();
        let count = format!("{met} of {} proven", asked.len());
        out = out.child(section("What it had to do", &count, list))
    }
    let parts: Vec<_> = all
        .iter()
        .filter(|o| o.agent.is_some_and(|o| o["parent"] == *id))
        .collect();
    if !parts.is_empty() {
        let done = parts.iter().filter(|p| p.stage == Done).count();
        let mut list = col().w_full().ml(-16.).mr(-14.);
        for p in &parts {
            list = list.child(card(s, p, true, true))
        }
        let count = format!("{done} of {} done", parts.len());
        out = out.child(section("Its parts", &count, list))
    }
    let proofs = proofs(s, a);
    let shown = attached(s, a);
    if !proofs.is_empty() || !shown.is_empty() {
        let mut list = col().w_full().gap(8.);
        // What can be seen comes before what is said about it.
        if !shown.is_empty() {
            list = list.child(viewer::gallery(s, &shown, crate::panes::OVERVIEW - 32.))
        }
        for p in &proofs {
            let mut body = col().w(0.).grow(1.).shrink().gap(3.).child(said(
                &p.full,
                if p.held == Some(false) { RED } else { WHITE },
            ));
            for l in &p.lines {
                body = body.child(said(&format!("•  {l}"), MUTED))
            }
            if !p.excerpt.is_empty() {
                body = body.child(output(p.excerpt))
            }
            if !p.by.is_empty() {
                let by = p.by.to_owned();
                body = body.child(row().ml(-6.).child(overview::link(
                    &format!("review-{by}"),
                    "Open review",
                    move |s| {
                        s.peek = false;
                        s.select_agent(by.clone())
                    },
                )))
            }
            list = list.child(
                row()
                    .w_full()
                    .gap(7.)
                    .items_start()
                    .child(sign(p.held, 13.))
                    .child(body),
            )
        }
        let held = proofs.iter().filter(|p| p.held == Some(true)).count();
        let count = if proofs.is_empty() {
            String::new()
        } else {
            format!("{held} of {}", proofs.len())
        };
        out = out.child(section("Proof", &count, list))
    }
    let files = changed(s, t);
    if !files.is_empty() {
        let mut list = col().w_full();
        for f in &files {
            list = list.child(overview::file(f).px(0.).h(24.))
        }
        let n = files.len();
        let count = format!("{n} file{}", if n == 1 { "" } else { "s" });
        out = out.child(section("Changed", &count, list))
    }
    // The report is the longest, so what proves the work comes before it.
    let result = &a["result"];
    let came = [
        field(&result["typed"]["value"], "outcome"),
        field(result, "summary"),
    ];
    if let Some(came) = came.into_iter().map(str::trim).find(|t| !t.is_empty()) {
        let came = came.replace("**", "").replace('`', "");
        out = out.child(section(
            "In its words",
            "",
            said(&came, MUTED).selectable(true),
        ))
    }
    out
}
/// One requirement: met, not met or not proven, and what says so.
fn tick(r: &Value) -> El {
    let (held, tone, lead) = match field(r, "state") {
        "met" => (Some(true), DIM, ""),
        "not met" => (Some(false), RED, "Not met"),
        _ => (None, AMBER, "Not proven"),
    };
    let proof = plain(field(r, "proof"));
    let proof = match (lead, proof.as_str()) {
        ("", p) => p.to_owned(),
        (lead, "") => lead.to_owned(),
        (lead, p) => format!("{lead}: {p}"),
    };
    let mut body = col()
        .w(0.)
        .grow(1.)
        .shrink()
        .gap(1.)
        .child(said(&plain(field(r, "text")), WHITE));
    if !proof.is_empty() {
        body = body.child(said(&proof, tone).selectable(true))
    }
    row()
        .w_full()
        .gap(7.)
        .items_start()
        .child(sign(held, 13.))
        .child(body)
}
/// What you can do with a task: talk to whoever is on it.
pub(super) fn foot(t: &Task) -> Option<El> {
    let id = field(t.agent?, "id").to_owned();
    Some(
        col().w_full().child(rule(0.).pr(0.)).child(
            row().w_full().px(12.).py(10.).child(
                chip(&format!("open-task-{id}"), "Open thread", false, move |s| {
                    s.peek = false;
                    s.select_agent(id.clone())
                })
                .fill(veil(0.1)),
            ),
        ),
    )
}
