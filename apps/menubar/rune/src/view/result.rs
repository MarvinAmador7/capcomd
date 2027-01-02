//! What came of a thread: one card under the leader's last word on it, and its changes beside the
//! thread, file by file. A line of them can be asked about.
use super::artifact::Part;
use super::tasks::{RED, WARN, calls, note, plain};
use super::*;
use crate::files::Place;
use serde_json::json;
use std::time::{Duration, Instant};

glyph!(
    REQUEST,
    "M6 8.500V15.500M18 15.500V10A3 3 0 0 0 15 7H12M14 4.500 11.500 7 14 9.500M6 3.500a2.500 2.500 0 1 1 0 5a2.500 2.500 0 1 1 0-5M6 15.500a2.500 2.500 0 1 1 0 5a2.500 2.500 0 1 1 0-5M18 15.500a2.500 2.500 0 1 1 0 5a2.500 2.500 0 1 1 0-5"
);
/// As many files as the card names.
const NAMED: usize = 3;
/// With more than this, folders say more than files.
const MANY: usize = 12;
const HEAD: f32 = 48.;

/// The changes of a thread, open beside it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Review {
    pub run: String,
    /// The file that is open.
    pub path: String,
}
/// A line somebody is about to ask about.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Pin {
    pub path: String,
    pub line: u64,
    pub removed: bool,
    pub code: String,
    /// Who wrote it, when they have a name.
    pub to: String,
    /// The very agent, when whoever leads brought it in: it answers.
    pub agent: String,
    /// It is a part of an open artifact instead: which, what it is called, and where on it.
    pub on: Option<(String, String, Part)>,
}
impl Pin {
    fn name(&self) -> String {
        if let Some((_, _, part)) = &self.on {
            return called(part);
        }
        format!("{}, line {}", last(&self.path), self.line)
    }
    /// The message as it is sent. Naming somebody in the question is enough.
    pub fn body(&self, question: &str) -> String {
        if question.starts_with('@') {
            let to = String::new();
            return Self { to, ..self.clone() }.asks(question);
        }
        self.asks(question)
    }
    /// The question with whom it is for and what it is about.
    pub fn asks(&self, question: &str) -> String {
        // As a change handed over from the page is said (src/artifacts/op.ts).
        if let Some((id, name, part)) = &self.on {
            return format!(
                "on “{}” in the artifact “{name}” ({id}, {}): {question}",
                called(part),
                part.at
            );
        }
        let to = if self.to.is_empty() {
            String::new()
        } else {
            format!("@{}, ", self.to)
        };
        let code = self.code.trim().replace('`', "'");
        let code: String = code.chars().take(160).collect();
        let was = if self.removed { "removed line" } else { "line" };
        let shown = if code.is_empty() {
            String::new()
        } else {
            format!(" (`{code}`)")
        };
        format!(
            "{to}about {was} {} of `{}`{shown}: {question}",
            self.line, self.path
        )
    }
}
/// A part of a page by its first words.
fn called(part: &Part) -> String {
    let words = part.words.replace(['“', '”'], "\"");
    let mut short: String = words.chars().take(60).collect();
    if short.len() < words.len() {
        short = short.trim_end().to_owned() + "…"
    }
    short
}
/// A sent message about a line, read back: what it is about, and the question with whom it is for.
pub(super) fn asked(t: &str) -> Option<(String, String)> {
    if let Some(rest) = t.strip_prefix("on “") {
        let (name, rest) = rest.split_once("” in the artifact “")?;
        let (_, question) = rest.split_once("): ")?;
        return Some((name.to_owned(), question.to_owned()));
    }
    let (to, rest) = if t.starts_with('@') {
        let (to, rest) = t.split_once(", about ")?;
        (to, rest)
    } else {
        ("", t.strip_prefix("about ")?)
    };
    let rest = rest.strip_prefix("removed ").unwrap_or(rest);
    let (line, rest) = rest.strip_prefix("line ")?.split_once(" of `")?;
    line.parse::<u64>().ok()?;
    let (path, rest) = rest.split_once('`')?;
    let question = match rest.strip_prefix(" (`") {
        Some(rest) => rest.split_once("`): ")?.1,
        None => rest.strip_prefix(": ")?,
    };
    if to.contains('\n') || path.contains('\n') {
        return None;
    }
    let words = if to.is_empty() {
        question.to_owned()
    } else {
        format!("{to} {question}")
    };
    Some((format!("{}, line {line}", last(path)), words))
}
fn last(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}
fn image(path: &str) -> bool {
    let kind = path.rsplit('.').next().unwrap_or_default().to_lowercase();
    matches!(
        kind.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg"
    )
}
fn thread_of(s: &State, run: &str) -> Place {
    let lead = s.crew(run).iter().find(|a| field(a, "parent").is_empty());
    (
        run.to_owned(),
        field(lead.unwrap_or(&Value::Null), "id").to_owned(),
    )
}

impl State {
    /// Read what came of the threads on screen, once each time it changes.
    pub fn load_results(&mut self) {
        let mut wanted = vec![];
        for id in self.columns().iter().flatten() {
            let run = self.run_of(id).to_owned();
            let goal = &find(&self.runs, &run)["goalBranch"];
            let crew = self.crew(&run);
            let known = self.results.get(&run);
            if goal.is_null()
                || field(goal, "state") == "working"
                || known.is_some() && busy_crew(crew)
            {
                continue;
            }
            // A teammate's work can land without the thread itself ending again.
            let mut stamp = goal.to_string();
            for a in crew {
                stamp += field(a, "updatedAt")
            }
            // Finished work goes into a new project's folder by itself, a moment later.
            let going = known.is_some_and(|r| {
                r.1["folder"]["results"] == "straight"
                    && r.1["folder"]["missing"] != true
                    && r.1["folder"]["state"] != "added"
                    && !rows(&r.1["compare"]["files"]).is_empty()
            });
            let wait = Duration::from_secs(if going { 2 } else { 20 });
            let failed = |t: &Instant| t.elapsed() > wait;
            if (known.is_none_or(|r| r.0 != stamp)
                || self.unread_results.get(&run).is_some_and(failed))
                && !wanted.iter().any(|(r, _)| *r == run)
            {
                wanted.push((run, stamp))
            }
        }
        for (run, stamp) in wanted {
            // What is known stays until the new answer is here.
            self.unread_results.remove(&run);
            self.results.entry(run.clone()).or_default().0 = stamp;
            self.get(Query::Goal(run))
        }
    }
    /// The changes couldn't be read, as when the repository is out of reach: they are asked for again.
    pub fn result_failed(&mut self, run: String) {
        self.unread_results.insert(run, Instant::now());
    }
    pub fn take_result(&mut self, run: String, goal: Value) {
        if !goal["compare"]["error"].is_null() {
            self.result_failed(run.clone());
            // Better what was read before than nothing.
            if any(self, &run) {
                return;
            }
        }
        let folder = &goal["folder"];
        if folder["results"] == "straight" && folder["state"] != "added" {
            self.result_failed(run.clone())
        }
        self.results.entry(run.clone()).or_default().1 = goal;
        if let Some(page) = page(self.result(&run)) {
            self.picture_for(page.picture)
        }
        for item in pictures(self, &run) {
            self.picture_for(item.path)
        }
        if let Some(r) = self.review.clone().filter(|r| r.run == run) {
            let still = rows(&self.result(&run)["compare"]["files"])
                .iter()
                .any(|f| field(f, "path") == r.path);
            self.open_change(if still { &r.path } else { "" })
        }
    }
    /// Put a thread's work in the user's folder, or take it back.
    fn place_work(&mut self, run: &str, action: &str, both: bool) {
        let mut body = json!({"action":action});
        if both {
            body["keepBoth"] = json!(true)
        }
        if !self.busy {
            self.requesting = run.into()
        }
        self.post(
            Action::Place(run.into()),
            format!("runs/{}/folder", seg(run)),
            body,
        )
    }
    pub fn placed(&mut self, run: &str, v: &Value) {
        if let Some(r) = self.results.get_mut(run)
            && v["folder"].is_object()
        {
            r.1["folder"] = v["folder"].clone()
        }
        // Taking it back leaves what somebody has changed since.
        let kept: Vec<_> = rows(&v["changed"])
            .iter()
            .filter_map(Value::as_str)
            .map(last)
            .collect();
        if !kept.is_empty() {
            self.error = format!("You changed {} since, so it stays.", kept.join(", "))
        }
        if let Some(page) = page(self.result(run)) {
            self.picture_for(page.picture)
        }
    }
    pub fn result(&self, run: &str) -> &Value {
        self.results.get(run).map_or(&Value::Null, |r| &r.1)
    }
    pub fn review(&mut self, run: &str, path: &str) {
        self.reader = None;
        self.face = None;
        self.review = Some(Review {
            run: run.to_owned(),
            path: String::new(),
        });
        let first = shown(self.result(run))
            .first()
            .map(|f| field(f, "path").to_owned());
        let path = if path.is_empty() {
            first.unwrap_or_default()
        } else {
            path.to_owned()
        };
        self.open_change(&path)
    }
    /// Open one file of the review, or close the one that is open.
    fn open_change(&mut self, path: &str) {
        let Some(r) = &mut self.review else { return };
        r.path = path.to_owned();
        if path.is_empty() {
            return;
        }
        let run = r.run.clone();
        let head = field(&self.result(&run)["compare"], "headSha").to_owned();
        let q = Query::Patch(run, head, path.to_owned());
        if self.patches.get(&q).is_none_or(|p| !p["error"].is_null()) {
            self.get(q)
        }
    }
    /// Open the pull request. One for a thread that stopped early is asked about first, on the card.
    pub fn open_request(&mut self, run: &str, agreed: bool) {
        if !self.busy {
            self.requesting = run.into()
        }
        self.post(
            Action::Control,
            format!("runs/{}/pull-request", seg(run)),
            if agreed {
                json!({"stopped":true})
            } else {
                json!({})
            },
        )
    }
    /// Say something to whoever leads a thread, for the user.
    pub(super) fn ask_lead(&mut self, run: &str, words: &str) {
        let (run, id) = thread_of(self, run);
        self.to_latest = Some(format!("thread-{run}-{id}"));
        self.post(
            Action::Message(run.clone(), id.clone(), words.into(), Default::default()),
            format!("runs/{}/agents/{}/messages", seg(&run), seg(&id)),
            json!({"body":words}),
        )
    }
}

/// The files, those with most changes first.
fn shown(goal: &Value) -> Vec<&Value> {
    let mut all: Vec<_> = rows(&goal["compare"]["files"]).iter().collect();
    let size = |f: &Value| f["added"].as_u64().unwrap_or(0) + f["removed"].as_u64().unwrap_or(0);
    all.sort_by_key(|f| std::cmp::Reverse(size(f)));
    all
}
fn total(goal: &Value) -> usize {
    let c = &goal["compare"];
    c["filesTotal"]
        .as_u64()
        .map_or(rows(&c["files"]).len(), |n| n as usize)
}
fn heading(goal: &Value) -> String {
    let files = rows(&goal["compare"]["files"]);
    let n = total(goal);
    match files {
        [one] if n == 1 => last(field(one, "path")).to_owned(),
        _ if files.len() == n && files.iter().all(|f| image(field(f, "path"))) => {
            format!("{n} pictures")
        }
        _ => format!("{n} files changed"),
    }
}
/// Everyone whose work is in it.
fn landed<'a>(s: &'a State, run: &str) -> Vec<&'a Value> {
    let crew = s.crew(run);
    rows(&s.result(run)["landed"])
        .iter()
        .map(|w| find(crew, field(w, "agentId")))
        .filter(|a| !a.is_null())
        .collect()
}
/// What somebody said each time they handed work in, the latest first. They may have only talked
/// since, so the thread is read too.
fn reports<'a>(s: &'a State, run: &str, a: &'a Value) -> impl Iterator<Item = &'a Value> {
    let (_, lead) = thread_of(s, run);
    let told = s.items.get(&lead).into_iter().flatten().rev();
    std::iter::once(&a["result"]["typed"]["value"])
        .chain(
            told.filter(|v| v["child"]["agentId"] == a["id"])
                .map(|v| &v["child"]["handback"]),
        )
        .filter(|h| !rows(&h["changed"]).is_empty())
}
/// The page among the files, once it is in the user's folder: where it is, and its picture.
struct Web {
    path: String,
    picture: String,
}
fn page(goal: &Value) -> Option<Web> {
    let folder = &goal["folder"];
    if folder["state"] != "added" || folder["missing"] == true {
        return None;
    }
    let file = rows(&goal["compare"]["files"])
        .iter()
        .filter(|f| f["status"] != "deleted")
        .map(|f| field(f, "path"))
        .filter(|p| p.to_lowercase().ends_with(".html"))
        // The front page, else the one nearest the top.
        .min_by_key(|p| (p.matches('/').count(), last(p) != "index.html", p.len()))?;
    // Kept beside the user's own, it is under another name.
    let kept = rows(&folder["kept"]).iter().find(|k| k["path"] == *file);
    let file = kept.map_or(file, |k| field(k, "as"));
    let path = format!("{}/{file}", field(folder, "path"));
    let picture = format!("{}{}#{path}", crate::client::PAGE, folder["at"]);
    Some(Web { path, picture })
}
#[cfg(test)]
pub(crate) fn page_path(goal: &Value) -> Option<String> {
    page(goal).map(|w| w.path)
}
fn open_path(s: &mut State, tx: &mut Tx, path: &str) {
    if let Err(e) = tx.open_path(path) {
        s.error = format!("Couldn’t open it: {e}")
    }
}
/// Who changed a file, and what they said about it.
fn author<'a>(s: &'a State, run: &str, path: &str) -> (&'a Value, String) {
    let all = landed(s, run);
    // The most exact claim wins: a file named by one over a folder named by another.
    let mut best: Option<(usize, &Value, String)> = None;
    for a in all.iter().rev() {
        for c in reports(s, run, a).flat_map(|h| rows(&h["changed"])) {
            let p = field(c, "path")
                .trim_start_matches("./")
                .trim_end_matches('/');
            let inside = path
                .strip_prefix(p)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
            if !p.is_empty() && inside && best.as_ref().is_none_or(|b| b.0 < p.len()) {
                best = Some((p.len(), a, plain(field(c, "what"))))
            }
        }
    }
    if let Some((_, a, what)) = best {
        return (a, what);
    }
    match all[..] {
        [one] => (one, String::new()),
        _ => (&Value::Null, String::new()),
    }
}
/// The pictures among the files, as whoever drew them left them.
fn pictures(s: &State, run: &str) -> Vec<viewer::Item> {
    shown(s.result(run))
        .into_iter()
        .filter(|f| image(field(f, "path")) && f["status"] != "deleted")
        .filter_map(|f| {
            let path = field(f, "path");
            let (who, what) = author(s, run, path);
            (!who.is_null()).then(|| viewer::Item {
                path: format!(
                    "runs/{}/agents/{}/workspace?path={}",
                    seg(run),
                    seg(field(who, "id")),
                    seg(path)
                ),
                name: last(path).into(),
                media: if path.to_lowercase().ends_with(".svg") {
                    "image/svg+xml".into()
                } else {
                    "image/png".into()
                },
                summary: if what.is_empty() {
                    last(path).into()
                } else {
                    what
                },
                about: crate::who(who).into(),
            })
        })
        .take(6)
        .collect()
}
/// What stands behind it, then what doesn't: the words, and whether it is good news.
pub(crate) fn proof(s: &State, run: &str) -> Vec<(String, bool)> {
    let goal = s.result(run);
    let all = rows(&goal["landed"]);
    let mut out = vec![];
    if all.is_empty() && any(s, run) {
        // Nobody handed it in: whoever leads made it, or it was put there by hand.
        out.push(("Nobody reviewed it".into(), false));
        out.push(("No checks ran".into(), false))
    }
    if !all.is_empty() {
        let ok = |k: &str| all.iter().filter(|w| w[k]["passed"] == true).count();
        let (reviewed, checked) = (ok("review"), ok("checks"));
        let mut by: Vec<&str> = all
            .iter()
            .filter(|w| w["review"]["passed"] == true)
            .map(|w| field(find(s.crew(run), field(&w["review"], "agentId")), "called"))
            .filter(|n| !n.is_empty())
            .collect();
        by.sort_unstable();
        by.dedup();
        let good = [
            (reviewed == all.len()).then(|| match by[..] {
                [one] => format!("Reviewed by {one}"),
                _ => "Reviewed".into(),
            }),
            (checked == all.len()).then(|| "checks passed".to_owned()),
        ];
        let good: Vec<String> = good.into_iter().flatten().collect();
        if !good.is_empty() {
            out.push((capital(&good.join(", ")), true))
        }
        let some = |n: usize| n > 0;
        match (reviewed == all.len(), some(reviewed)) {
            (true, _) => {}
            (_, true) => out.push(("Only part of it was reviewed".into(), false)),
            _ => out.push(("Nobody reviewed it".into(), false)),
        }
        match (checked == all.len(), some(checked)) {
            (true, _) => {}
            (_, true) => out.push(("Checks passed on only part of it".into(), false)),
            _ => out.push(("No checks ran".into(), false)),
        }
    }
    for a in landed(s, run) {
        for c in reports(s, run, a).take(1).flat_map(|h| rows(&h["checked"])) {
            let result = field(c, "result");
            let check = plain(field(c, "check"));
            let said = check.to_lowercase();
            if result.starts_with("not run")
                && out.iter().any(|(line, _)| line == "No checks ran")
                && (said.starts_with("project tests") || said.starts_with("project checks"))
            {
                continue; // the line above says it
            }
            if result.starts_with("not run") {
                out.push((format!("Not checked: {check}"), false))
            } else if result.starts_with("failed") {
                out.push((format!("Failed: {check}"), false))
            }
        }
    }
    for c in calls(field(goal, "summary")) {
        out.push((format!("Your call: {c}"), false))
    }
    out
}
fn capital(t: &str) -> String {
    let mut c = t.chars();
    c.next()
        .map_or(String::new(), |f| f.to_uppercase().chain(c).collect())
}
/// Work that was asked for and isn't in it. What somebody else did instead isn't missing.
fn missing(s: &State, run: &str) -> Vec<String> {
    let goal = s.result(run);
    let crew = s.crew(run);
    let name = |w: &Value| match field(w, "title") {
        "" => plain(field(w, "task")),
        t => t.to_owned(),
    };
    let done: Vec<String> = rows(&goal["landed"]).iter().map(name).collect();
    rows(&goal["notLanded"])
        .iter()
        .filter(|w| w["reason"] != "cancelled")
        // Someone who was only written to owes nothing.
        .filter(|w| {
            find(crew, field(w, "agentId"))["direct"] != true || w["reason"] == "still_working"
        })
        .map(name)
        .filter(|n| !n.is_empty() && !done.contains(n))
        .map(|n| format!("{} isn’t in this", capital(&n)))
        .collect()
}
fn press(name: &str, art: Option<&'static Icon>, main: bool) -> El {
    let tone = if main { GROUND } else { WHITE };
    let mut face = line().h(29.).px(11.).gap(6.);
    if let Some(art) = art {
        face = face.child(icon(art, 13.).color(ink(tone)))
    }
    face.child(label(name, 12.5, 550., tone))
}
fn act(key: String, name: &str, art: Option<&'static Icon>, main: bool) -> El {
    let b = button(press(name, art, main), key, name, false).radius(8.);
    if main {
        b.fill(ink(WHITE)).hover_fill(ink(ACCENT))
    } else {
        b.fill(veil(0.1))
    }
}
fn entry(
    run: &str,
    path: String,
    name: &str,
    about: &str,
    numbers: &Value,
    art: &'static Icon,
) -> El {
    let to = run.to_owned();
    let open = path.clone();
    button(
        line()
            .w_full()
            .h(27.)
            .px(14.)
            .gap(8.)
            .child(icon(art, 14.).color(ink(DIM)))
            .child(label(name, 13., 480., WHITE).shrink())
            .child(label(about, 12.5, 430., DIM).grow(1.).shrink().min_w(0.))
            .child(overview::delta(numbers)),
        format!("result-{run}-{path}"),
        format!("Review {name}"),
        false,
    )
    .radius(7.)
    .help(path)
    .on_press(move |s: &mut State| s.review(&to, &open))
}

/// Is there anything to show for this thread?
pub(super) fn any(s: &State, run: &str) -> bool {
    total(s.result(run)) > 0
}
/// The card: what changed, what proves it, what doesn't, and the next step.
pub(super) fn card(s: &State, run: &str) -> El {
    let goal = s.result(run);
    let c = &goal["compare"];
    let files = shown(goal);
    let n = total(goal);
    let to = run.to_owned();
    let mut out = col()
        .key(format!("result-{run}"))
        .role("group")
        .label("Result")
        .w_full()
        .max_w(620.)
        .radius(14.)
        .continuous_corners()
        .fill(veil(0.055))
        .border(0.5, veil(0.09))
        .pt(11.)
        .pb(13.);
    let seen = pictures(s, run);
    let folder = &goal["folder"];
    let here = folder.is_object();
    let web = page(goal);
    // Added where the user keeps it: a line is enough, and a page still shows.
    let settled_in = here && folder["state"] == "added" && folder["results"] == "ask";
    if let Some(web) = &web
        && let Some(viewer::Picture::Ready(p)) = s.pictures.get(&web.picture)
    {
        let path = web.path.clone();
        out = out.pt(0.).child(
            button(
                el().w_full()
                    .h(236.)
                    .pixels_fit(p, rune::SurfaceFit::Fill)
                    .surface_anchor(rune::Align::Start, rune::Align::Start),
                format!("result-page-{run}"),
                "Open the page",
                false,
            )
            .w_full()
            .radius(0.)
            .on_press(move |s: &mut State, tx: &mut Tx| open_path(s, tx, &path)),
        );
        out = out.clip_rounded(14.).child(el().h(11.))
    } else if let Some(row) = viewer::thumbs(s, &seen, 176., 108.) {
        out = out.child(col().px(14.).pb(10.).child(row))
    }
    let sums = json!({"added":c["added"].as_u64().unwrap_or(0),"removed":c["removed"].as_u64().unwrap_or(0)});
    out = out.child(
        line()
            .w_full()
            .h(22.)
            .px(14.)
            .gap(8.)
            .child(
                label(heading(goal), 13.5, 580., WHITE)
                    .grow(1.)
                    .shrink()
                    .min_w(0.),
            )
            .child(overview::delta(&sums)),
    );
    let only_pictures = !seen.is_empty() && files.iter().all(|f| image(field(f, "path")));
    if n > 1 && !only_pictures && !settled_in {
        let mut list = col().w_full().pt(4.);
        let mut named = NAMED.min(files.len());
        // A swarm's work is told by folder, when the whole of it is here to count.
        let folders = if n > MANY && files.len() == n {
            folders(&files)
        } else {
            vec![]
        };
        if folders.len() > 1 {
            named = 0;
            for (name, first, sum) in folders.iter().take(NAMED) {
                let count = sum["n"].as_u64().unwrap_or(0);
                let about = format!("{count} {}", if count == 1 { "file" } else { "files" });
                list = list.child(entry(
                    run,
                    first.clone(),
                    name,
                    &about,
                    sum,
                    &attach::FOLDER,
                ));
                named += count as usize
            }
        } else {
            for f in files.iter().take(NAMED) {
                let path = field(f, "path");
                let folder = path.rsplit_once('/').map_or("", |p| p.0);
                list = list.child(entry(
                    run,
                    path.into(),
                    last(path),
                    folder,
                    f,
                    &viewer::FILE,
                ))
            }
        }
        if n > named {
            let to = to.clone();
            list = list.child(
                button(
                    line().h(25.).pl(36.).pr(8.).child(label(
                        format!("{} more", n - named),
                        12.5,
                        450.,
                        MUTED,
                    )),
                    format!("result-more-{run}"),
                    format!("Review {} more files", n - named),
                    false,
                )
                .self_start()
                .radius(7.)
                .on_press(move |s: &mut State| s.review(&to, "")),
            )
        }
        out = out.child(list)
    }
    let mut said = col().w_full().px(14.).pt(7.).gap(5.);
    // In a folder there is no other branch to clash with, only the user's own files.
    let clash = if here {
        rows(&folder["both"])
    } else {
        rows(&c["conflicts"])
    };
    let request = &goal["pullRequest"];
    let mut any = false;
    // What proves it, then at most two things to know, those that are missing first.
    let all = proof(s, run);
    // Two short ones, how it was judged and what wasn't, share a line.
    let brief = match &all[..] {
        [a, b] if a.1 != b.1 && a.0.len().max(b.0.len()) <= 34 => {
            Some(if a.1 { (&a.0, &b.0) } else { (&b.0, &a.0) })
        }
        _ => None,
    };
    if let Some((good, open)) = brief {
        any = true;
        let part = |art: &'static Icon, tone: u32, words: &str| {
            line()
                .gap(6.)
                .child(icon(art, 13.).color(ink(tone)))
                .child(label(words, 12.5, 450., MUTED))
        };
        said = said.child(
            line()
                .h(18.)
                .gap(14.)
                .child(part(&branch_menu::CHECK, GREEN, good).key("result-proof"))
                .child(part(&WARN, AMBER, open)),
        )
    }
    for (words, _) in all.iter().filter(|p| p.1 && brief.is_none()) {
        any = true;
        said = said.child(note(&branch_menu::CHECK, words, MUTED, 1).key("result-proof"))
    }
    for words in missing(s, run).iter().take(2) {
        any = true;
        said = said.child(note(&CLOSE, words, RED, 2))
    }
    if let Some(one) = clash.first().and_then(Value::as_str) {
        any = true;
        let more = match clash.len() {
            1 => String::new(),
            n => format!(" and {} more", n - 1),
        };
        let words = if here {
            format!("Your {}{more} has changes that aren’t in this", last(one))
        } else {
            format!("{}{more} changed on {} too", last(one), field(goal, "base"))
        };
        said = said.child(note(&WARN, &words, AMBER, 2))
    }
    if here && let Some(one) = rows(&folder["kept"]).first() {
        any = true;
        let more = match rows(&folder["kept"]).len() {
            1 => String::new(),
            n => format!(", and {} more like it", n - 1),
        };
        let words = format!(
            "Yours is still {}. This one is {}{more}",
            last(field(one, "path")),
            last(field(one, "as"))
        );
        said = said.child(note(&attach::FOLDER, &words, MUTED, 2))
    }
    if here && let Some(one) = rows(&folder["left"]).first().and_then(Value::as_str) {
        any = true;
        said = said.child(note(
            &WARN,
            &format!("{} is a link, so it isn’t added", last(one)),
            AMBER,
            2,
        ))
    }
    for (words, _) in all.iter().filter(|p| !p.1 && brief.is_none()).take(2) {
        any = true;
        said = said.child(note(&WARN, words, AMBER, 2))
    }
    let open = &goal["openPullRequest"];
    let asked = format!("result-ask-{run}");
    let asking = s.expanded.contains(&asked) && !open["confirm"].is_null();
    if asking {
        any = true;
        said = said.child(note(&WARN, field(open, "confirm"), AMBER, 4))
    }
    if any {
        out = out.child(said)
    }
    let mut acts = row()
        .w_full()
        .px(14.)
        .pt(11.)
        .gap(8.)
        .items_center()
        .flex_wrap();
    let review = act(format!("result-review-{run}"), "Review", None, false).on_press({
        let to = to.clone();
        move |s: &mut State| s.review(&to, "")
    });
    let url = field(request, "url");
    if here {
        acts = places(s, run, goal, web.as_ref(), acts, review)
    } else if url.starts_with("https://") {
        acts = acts
            .child(review)
            .child(
                line()
                    .gap(6.)
                    .grow(1.)
                    .pl(4.)
                    .child(icon(&branch_menu::CHECK, 13.).color(ink(GREEN)))
                    .child(label(
                        format!("Pull request #{} is open", request["number"]),
                        13.,
                        460.,
                        MUTED,
                    )),
            )
            .child(
                press("View it", None, false)
                    .radius(8.)
                    .fill(veil(0.1))
                    .hover_fill(veil(0.16))
                    .key(format!("result-view-{run}"))
                    .label("View the pull request")
                    .focusable(true)
                    .href(url),
            )
    } else {
        acts = acts.child(review);
        let settled = field(goal, "state") != "working" && !busy_crew(s.crew(run));
        if !clash.is_empty() {
            let base = field(goal, "base").to_owned();
            acts = acts.child(
                act(format!("result-update-{run}"), "Bring it up to date", None, true)
                    .disabled(s.busy || !s.online || !settled)
                    .on_press(move |s: &mut State| {
                        s.ask_lead(
                            &to,
                            &format!(
                                "{base} has changed since you started and now conflicts with this work. Bring it up to date with {base}, and check it again."
                            ),
                        )
                    }),
            )
        } else if open["available"] == true {
            let confirm = !open["confirm"].is_null();
            let name = if asking {
                "Open it anyway"
            } else if s.busy && s.requesting == run {
                "Opening…"
            } else {
                match missing(s, run).len() {
                    0 => "Open pull request",
                    1 => "Open pull request without it",
                    _ => "Open pull request without them",
                }
            };
            acts = acts.child(
                act(format!("result-pr-{run}"), name, Some(&REQUEST), true)
                    .disabled(s.busy || !s.online || !settled)
                    .on_press(move |s: &mut State| {
                        if confirm && s.expanded.insert(asked.clone()) {
                            return;
                        }
                        s.open_request(&to, confirm)
                    }),
            )
        } else if !field(goal, "branch").is_empty() {
            // Where the work is matters more than why there is no button.
            acts = acts.child(
                line()
                    .gap(6.)
                    .pl(4.)
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .help(field(open, "reason").to_owned())
                    .child(icon(&BRANCH, 13.).color(ink(DIM)))
                    .child(
                        label(field(goal, "branch"), 12.5, 450., DIM)
                            .shrink()
                            .min_w(0.),
                    ),
            )
        }
    }
    out.child(acts)
}
/// The next step where the project is only a folder: open what was made, add it, or take it back.
fn places(s: &State, run: &str, goal: &Value, web: Option<&Web>, acts: El, review: El) -> El {
    let folder = &goal["folder"];
    let name = field(folder, "name").to_owned();
    let path = field(folder, "path").to_owned();
    let to = run.to_owned();
    let settled = field(goal, "state") != "working" && !busy_crew(s.crew(run));
    let off = s.busy || !s.online || !settled;
    let at = |words: String, tone: u32, mark: Option<&'static Icon>| {
        line()
            .gap(6.)
            .pl(4.)
            .grow(1.)
            .shrink()
            .min_w(0.)
            .children(mark.map(|m| icon(m, 13.).color(ink(tone))))
            .child(
                label(words, 12.5, 450., if mark.is_some() { MUTED } else { tone })
                    .shrink()
                    .min_w(0.),
            )
    };
    if folder["missing"] == true {
        let near = path.clone();
        return acts
            .child(review)
            .child(at(format!("{name} isn’t where it was"), AMBER, Some(&WARN)))
            .child(
                act(format!("result-find-{run}"), "Find it…", None, false)
                    .on_press(move |_: &mut State, tx: &mut Tx| project::pick(tx, &near)),
            );
    }
    if folder["state"] == "added" {
        let mut acts = acts;
        if let Some(web) = web {
            let page = web.path.clone();
            acts = acts.child(
                act(format!("result-open-{run}"), "Open the page", None, true)
                    .on_press(move |s: &mut State, tx: &mut Tx| open_path(s, tx, &page)),
            )
        }
        acts = acts.child(review).child(space());
        let quiet = |key: String, words: El, name: &str| {
            button(words, key, name, false)
                .radius(8.)
                .hover_fill(veil(0.08))
        };
        if folder["results"] == "ask" {
            acts = acts.child(
                quiet(
                    format!("result-undo-{run}"),
                    line().h(28.).px(9.).child(label("Undo", 12.5, 500., MUTED)),
                    "Undo",
                )
                .disabled(off)
                .on_press(move |s: &mut State| s.place_work(&to, "undo", false)),
            )
        }
        // Where it is, by name; its edge lines up with the numbers above.
        return acts.child(
            quiet(
                format!("result-finder-{run}"),
                line()
                    .h(28.)
                    .px(9.)
                    .gap(6.)
                    .child(icon(&attach::FOLDER, 14.).color(ink(MUTED)))
                    .child(label(&name, 12.5, 500., WHITE).shrink().min_w(0.)),
                &format!("Show {name} in Finder"),
            )
            .max_w(220.)
            .shrink()
            .mr(-9.)
            .help(format!(
                "In {}. Show in Finder",
                crate::projects::tilde(&path)
            ))
            .on_press(move |s: &mut State, tx: &mut Tx| {
                if let Err(e) = tx.reveal_path(&path) {
                    s.error = format!("Couldn’t show it: {e}")
                }
            }),
        );
    }
    let both = !rows(&folder["both"]).is_empty();
    // A new project's work is on its way there.
    if !both && (folder["state"] == "none" || folder["results"] == "straight") {
        return acts.child(review);
    }
    let words = if both {
        "Keep both".to_owned()
    } else if s.busy && s.requesting == run {
        "Adding…".to_owned()
    } else {
        format!("Add to {name}")
    };
    let mark = (!both).then_some(&attach::FOLDER);
    let add = act(format!("result-add-{run}"), &words, mark, true)
        .disabled(off)
        .help(if both {
            "Your file stays as it is, with the new one beside it"
        } else {
            "Put these files in your folder"
        })
        .on_press(move |s: &mut State| s.place_work(&to, "add", both));
    acts.child(add).child(review)
}
/// The folders the work is in, the one with most files first: its name, its first file, its sums.
fn folders(files: &[&Value]) -> Vec<(String, String, Value)> {
    let mut out: Vec<(String, String, [u64; 3])> = vec![];
    for f in files {
        let path = field(f, "path");
        let name = path.split_once('/').map_or("Project folder", |p| p.0);
        let (a, r) = (
            f["added"].as_u64().unwrap_or(0),
            f["removed"].as_u64().unwrap_or(0),
        );
        match out.iter_mut().find(|o| o.0 == name) {
            Some(o) => o.2 = [o.2[0] + 1, o.2[1] + a, o.2[2] + r],
            None => out.push((name.into(), path.into(), [1, a, r])),
        }
    }
    out.sort_by_key(|o| std::cmp::Reverse(o.2[0]));
    out.into_iter()
        .map(|(n, p, [c, a, r])| (n, p, json!({"n":c,"added":a,"removed":r})))
        .collect()
}

/// The changes, file by file, with who made each one and why.
pub(super) fn pane(s: &State, width: f32) -> Option<El> {
    let r = s.review.as_ref()?;
    let goal = s.result(&r.run);
    let c = &goal["compare"];
    let sums = json!({"added":c["added"].as_u64().unwrap_or(0),"removed":c["removed"].as_u64().unwrap_or(0)});
    let mut list = col()
        .key("review-list")
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .pb(24.)
        .scroll(ScrollSpec::default());
    let files = shown(goal);
    for f in &files {
        list = list.child(change(s, r, f))
    }
    if total(goal) > files.len() {
        let more = total(goal) - files.len();
        list = list.child(
            row()
                .px(16.)
                .py(12.)
                .child(sub(if goal["folder"].is_object() {
                    format!("And {more} more files.")
                } else {
                    format!("{more} more files are on {}.", field(goal, "branch"))
                })),
        )
    }
    Some(
        col()
            .key("review")
            .role("group")
            .label("Changes")
            .w(width)
            .h_full()
            .radius(11.)
            .continuous_corners()
            .clip_rounded(11.)
            .child(
                line()
                    .w_full()
                    .h(HEAD)
                    .pl(16.)
                    .pr(9.)
                    .gap(10.)
                    .window_drag()
                    .child(label(heading(goal), 14., 560., WHITE).shrink().min_w(0.))
                    .child(overview::delta(&sums))
                    .child(space())
                    .child(tool("review-close", "Close", &CLOSE, false, |s| {
                        s.review = None
                    })),
            )
            .child(list),
    )
}
fn change(s: &State, r: &Review, f: &Value) -> El {
    let path = field(f, "path").to_owned();
    let open = r.path == path;
    let folder = path.rsplit_once('/').map_or("", |p| p.0);
    let head = line()
        .w_full()
        .h(42.)
        .px(14.)
        .gap(8.)
        .child(icon(if open { &DOWN } else { &RIGHT }, 12.).color(ink(DIM)))
        .child(label(last(&path), 13., 520., WHITE).shrink())
        .child(label(folder, 12.5, 430., DIM).grow(1.).shrink().min_w(0.))
        .child(overview::delta(f));
    let to = path.clone();
    let mut out = col()
        .key(format!("change-{path}"))
        .w_full()
        .child(el().w_full().h(0.5).fill(veil(0.08)))
        .child(
            button(
                head,
                format!("change-open-{path}"),
                last(&path).to_owned(),
                false,
            )
            .expanded(open)
            .w_full()
            .radius(0.)
            .help(path.clone())
            .on_press(move |s: &mut State| s.open_change(if open { "" } else { &to })),
        );
    if !open {
        return out;
    }
    let (who, why) = author(s, &r.run, &path);
    if !who.is_null() {
        let name = field(who, "called");
        let words = match (name, why.as_str()) {
            ("", "") => title(who),
            ("", why) => why,
            (name, "") => name,
            _ => "",
        };
        let words = if words.is_empty() {
            format!("{name}: {why}")
        } else {
            words.to_owned()
        };
        out = out.child(
            row()
                .w_full()
                .px(14.)
                .pb(9.)
                .gap(8.)
                .items_start()
                .child(row().size(20., 20.).center().child(face(s, who, 1.2)))
                .child(
                    text(words)
                        .font(TextStyle::new(12.5, 430.).lh(20.))
                        .color(ink(MUTED))
                        .w(0.)
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .wrap()
                        .max_lines(3),
                ),
        )
    }
    let head = field(&s.result(&r.run)["compare"], "headSha").to_owned();
    let patch = s
        .patches
        .get(&Query::Patch(r.run.clone(), head, path.clone()));
    let quiet = |t: &str| row().px(14.).pb(14.).child(sub(t));
    let Some(patch) = patch else {
        // It is a moment away: hold a little room rather than say so.
        return out.child(el().h(44.));
    };
    if !patch["error"].is_null() {
        return out.child(quiet("These changes can’t be read right now."));
    }
    if image(&path) || patch["binary"] == true {
        let all = pictures(s, &r.run);
        let one: Vec<_> = all
            .into_iter()
            .filter(|i| i.path.ends_with(&format!("path={}", seg(&path))))
            .collect();
        if let Some(t) = viewer::thumbs(s, &one, 240., 150.) {
            return out.child(col().px(14.).pb(14.).child(t));
        }
        if patch["binary"] == true {
            return out.child(quiet("This file isn’t text."));
        }
    }
    let lines = rows(&patch["lines"]);
    if lines.is_empty() {
        let old = field(patch, "oldPath");
        return out.child(quiet(&if old.is_empty() {
            "Nothing in it changed.".to_owned()
        } else {
            format!("Moved from {old}, with nothing in it changed.")
        }));
    }
    let place = thread_of(s, &r.run);
    let pin = s.pins.get(&place).filter(|p| p.path == path);
    let mut code = col()
        .key(format!("lines-{path}"))
        .w_full()
        .growth(rune::GrowthSpec::default())
        .virtualize(22.)
        .virtual_keep_mounted_up_to(120);
    for (i, l) in lines.iter().enumerate() {
        code.push_child(code_line(l, i, &path, who, &place, pin));
    }
    out = out.child(code);
    if patch["truncated"] == true {
        out = out.child(quiet("The rest of this file’s changes are on the branch.").pt(10.))
    }
    out.child(el().h(12.))
}
fn mono(t: &str, tone: u32) -> El {
    text(t.to_owned())
        .font(TextStyle::new(12., 400.).mono().lh(20.))
        .color(ink(tone))
}
fn code_line(l: &Value, i: usize, path: &str, who: &Value, place: &Place, pin: Option<&Pin>) -> El {
    let (op, code) = (field(l, "op"), field(l, "text"));
    if op == "@" {
        return line()
            .key(format!("line-{i}"))
            .w_full()
            .h(26.)
            .pl(52.)
            .pr(14.)
            .child(mono(if code.is_empty() { "⋯" } else { code }, DIM).truncate());
    }
    let n = l["n"].as_u64().unwrap_or(0);
    let removed = op == "-";
    let on = pin.is_some_and(|p| p.line == n && p.removed == removed);
    let (sign, tone) = match op {
        "+" => ("+", GREEN),
        "-" => ("−", RED),
        _ => ("", DIM),
    };
    let to = Pin {
        on: None,
        path: path.into(),
        line: n,
        removed,
        code: code.into(),
        to: field(who, "called").into(),
        // Somebody another agent brought in answers to them: whoever leads the thread passes it on.
        agent: if field(who, "parent") == place.1 {
            field(who, "id").into()
        } else {
            String::new()
        },
    };
    let place = place.clone();
    let content = row()
        .w_full()
        .min_h(20.)
        .pr(12.)
        .items_start()
        .child(el().w(2.).h_full().self_stretch().fill(if on {
            ink(ACCENT)
        } else {
            ink(0).alpha(0.)
        }))
        .child(
            row()
                .w(38.)
                .justify_end()
                .pr(8.)
                .child(mono(&n.to_string(), DIM)),
        )
        .child(mono(sign, tone).w(14.))
        .child(
            mono(if code.is_empty() { " " } else { code }, 0xe4e4e8)
                .w(0.)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .wrap(),
        );
    button(
        content,
        format!("line-{i}"),
        format!("Ask about line {n}: {code}"),
        on,
    )
    .w_full()
    .radius(0.)
    .fill(match op {
        "+" => ink(GREEN).alpha(0.12),
        "-" => ink(RED).alpha(0.11),
        _ => ink(0).alpha(0.),
    })
    .hover_fill(veil(0.09))
    .on_press(move |s: &mut State, tx: &mut Tx| {
        if on {
            s.pins.remove(&place);
        } else {
            s.pins.insert(place.clone(), to.clone());
            tx.focus(format!("message-{}", place.1), false)
        }
    })
}
/// The line the next message is about, above what is being written.
pub(super) fn pinned(s: &State, place: &Place) -> Option<El> {
    let pin = s.pins.get(place)?;
    let place = place.clone();
    Some(
        row().w_full().px(6.).pt(4.).pb(2.).child(
            line()
                .h(26.)
                .pl(9.)
                .pr(3.)
                .gap(4.)
                .radius(8.)
                .max_w_full()
                .fill(ink(0xa9baff).alpha(0.17))
                .help(match &pin.on {
                    Some((_, name, part)) => format!("{name}: {}", part.words),
                    None => pin.code.trim().to_owned(),
                })
                .child(label(pin.name(), 12.5, 520., 0xc6d1ff).shrink().min_w(0.))
                .child(
                    button(
                        row()
                            .size(20., 20.)
                            .center()
                            .child(icon(&CLOSE, 10.).color(ink(0xc6d1ff))),
                        "unpin",
                        if pin.on.is_some() {
                            "Not about this part"
                        } else {
                            "Don’t ask about this line"
                        },
                        false,
                    )
                    .radius(6.)
                    .on_press(move |s: &mut State| {
                        s.pins.remove(&place);
                        s.show_work()
                    }),
                ),
        ),
    )
}
/// Where the card goes: after the leader's last word of the turn its newest work landed in, so it
/// stays there while the conversation goes on.
pub(super) fn after(s: &State, run: &str, all: &[conversation::Turn], busy: bool) -> Option<usize> {
    use conversation::Turn;
    if !any(s, run) {
        return None;
    }
    let made = rows(&s.result(run)["compare"]["commits"])
        .iter()
        .filter_map(|c| steps::millis(field(c, "at")))
        .max()
        .unwrap_or(0);
    let mates = s.crew(run);
    let end = all.iter().position(|t| {
        matches!(t, Turn::Heard(m) if find(mates, field(m, "from")).is_null()
            && steps::millis(field(m, "at")).is_some_and(|at| at > made))
    });
    // Still at the turn that would end with it.
    if end.is_none() && busy {
        return None;
    }
    let said = |kinds: &[&str]| {
        all[..end.unwrap_or(all.len())].iter().rposition(|t| {
            matches!(t, Turn::Said(v) if kinds.contains(&field(v, "kind"))
                && !field(v, "text").is_empty() && !s.held(v))
        })
    };
    said(&["say"]).or_else(|| said(&["handoff"]))
}
