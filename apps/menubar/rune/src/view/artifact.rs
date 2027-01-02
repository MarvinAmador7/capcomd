//! What agents made to be opened and used: a card where it was made, the page beside the thread, and the service it
//! asks to read. The page itself is a web view; everything around it is ours.
use super::branch_menu::CHECK;
use super::conversation::Turn;
use super::viewer::SAVE;
use super::*;
pub use capcomd_web::{Did, Part};
use capcomd_web::{Page as Web, Said, when};
use serde_json::json;
use std::time::{Duration, Instant};

glyph!(CHART, "M5 20V13M12 20V4M19 20V9");
glyph!(POINTER, "M5 3.500 19 10.500 12.500 12.700 10 19Z");
glyph!(BACK, "M14.500 6 8.500 12 14.500 18");
glyph!(AGAIN, "M20 12a8 8 0 1 1-2.500-5.800M20 3.500V8H15.500");
glyph!(
    OUTSIDE,
    "M14 4H20V10M20 4 11 13M18 14V18A2 2 0 0 1 16 20H6A2 2 0 0 1 4 18V8A2 2 0 0 1 6 6H10"
);
glyph!(
    BIN,
    "M4.500 7H19.500M9 7V4.500H15V7M6.500 7 7.500 20H16.500L17.500 7"
);
glyph!(
    PLUG,
    "M9 3V8M15 3V8M6.500 8H17.500V11A5.500 5.500 0 0 1 6.500 11ZM12 16.500V21"
);

const HEAD: f32 = 48.;
const LEAST: f32 = 380.;
/// How often an open page is asked to stay.
const KEEP: Duration = Duration::from_secs(15);
/// The least time between two pictures of it.
const STILL: Duration = Duration::from_secs(2);
/// The page a picture is taken of.
const SHOT: (f64, f64) = (1120., 880.);
/// As many as a project lists in the sidebar.
pub(super) const LISTED: usize = 3;

/// Something asked of the daemon that doesn't wait its turn behind a message.
#[derive(Debug, Clone, PartialEq)]
pub enum Call {
    Open(String, u64, Why),
    /// Changed in some way: one of its versions, what it may read, what it remembers.
    Patch(String),
    Delete(String),
    Restore(String),
    /// A change asked for on the page, by the name it has until the daemon gives it one.
    Change(String),
    /// One of them answered or stopped.
    Changing,
    /// An agent's request to read a service, answered.
    Answer(String),
    /// A service's own sign-in.
    Connect(String),
    /// Something about a key (vault.rs), by the request or key it is for.
    Vault(String),
    /// Something about sharing (share.rs), by what it is and whose.
    Share(String),
}
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Why {
    Show,
    /// It is on show already: it stays open, or is told where it lives now.
    Keep,
    Outside,
    Picture,
}
#[derive(Default, Clone, Copy, PartialEq, Debug)]
pub enum Sheet {
    #[default]
    None,
    Menu,
    Versions,
    Uses,
    Share,
}

/// What should change, half written: about which part, and which change it corrects; or an answer to what somebody
/// wrote there.
#[derive(Debug, Clone, PartialEq)]
pub struct Draft {
    pub part: Option<Part>,
    pub want: String,
    pub after: Option<String>,
    pub talk: Option<String>,
}
/// How many of the versions listed get a picture.
const LISTS: usize = 12;
/// More pictures than this are let go of when they are off screen.
const PICTURES: usize = 48;
/// How long a change that is in says so.
const TOLD: Duration = Duration::from_secs(6);
/// How often changes under way are read.
const PACE: Duration = Duration::from_millis(400);

/// The artifact open beside the thread.
pub struct Desk {
    pub id: String,
    /// The version on show, and whether it is an earlier one somebody picked.
    pub version: u64,
    pub earlier: bool,
    pub pointing: bool,
    pub sheet: Sheet,
    /// Where it can be read, once it runs.
    url: Option<String>,
    page: Option<Web>,
    /// What the page was last told about the work on it.
    work: String,
    slot: rune::NativeView,
    /// What it looked like when it last came to rest, when that was, and whether a newer one is due.
    still: Option<rune::Pixels>,
    stilled: Option<Instant>,
    due: bool,
    /// When it was last asked to stay open.
    kept: Instant,
    /// Where the page wants to go in the browser. Only the person takes it there: an address can carry what it shows.
    pub leaving: Option<String>,
    /// It couldn't be opened, and why.
    pub failed: String,
    /// Its file was asked for: the page may not offer one by itself.
    saving: bool,
    /// It has the whole window.
    pub full: bool,
    /// What was changed since the person last had it open; and that they answered it here.
    pub news: Option<String>,
    pub done: bool,
    /// Which opening this is: what an earlier one says late is not about it.
    turn: u64,
    /// The conversation open on it; how often one was opened from outside the page; how often their list was asked for.
    pub talk: Option<String>,
    pub called: u64,
    pub lists: u64,
}
#[derive(Default)]
pub struct Artifacts {
    pub all: Vec<Value>,
    pub asks: Vec<Value>,
    pub connections: Vec<Value>,
    pub desk: Option<Desk>,
    /// What a person deleted, while it can come back.
    pub deleted: Vec<Value>,
    pub library: super::library::Library,
    /// What was asked for on the pages themselves, as the daemon has it, and what is on its way there.
    pub changes: Vec<Value>,
    pub sent: Vec<(Value, Instant)>,
    /// Stopped or put away here, whatever is read meanwhile.
    pub dropped: std::collections::HashSet<String>,
    /// When the page first showed a change that is in.
    told: std::collections::HashMap<String, Instant>,
    /// The changes that were under way while the app was open: the others are old news.
    awaited: std::collections::HashSet<String>,
    /// What is being written on a page and wasn't sent.
    pub drafts: std::collections::HashMap<String, Draft>,
    asks_made: u64,
    /// Where its pictures are kept between launches.
    pub store: Option<std::path::PathBuf>,
    /// Pictures to take again: what they show may have changed.
    stale: std::collections::HashSet<String>,
    /// The link of a service, while it is typed, by request.
    pub links: std::collections::HashMap<String, TextEdit>,
    /// Requests on their way, and what went wrong with each.
    pub going: std::collections::HashSet<String>,
    pub wrong: std::collections::HashMap<String, String>,
    /// Pages to open in the browser.
    pub out: Vec<String>,
    /// The one a picture is being taken of.
    shot: Option<(String, Option<Web>, Instant)>,
    read: Option<Instant>,
    was_busy: bool,
    turns: u64,
    /// Changes on their way: until they are in, what is read may still be from before them.
    changing: usize,
    /// The open page is read again once they are.
    reread: bool,
}

pub(super) fn name(a: &Value) -> &str {
    field(a, "name")
}
pub(super) fn number(v: &Value) -> u64 {
    v.as_u64().unwrap_or(0)
}
/// Its picture among the app's pictures.
pub(super) fn picture(id: &str, n: u64) -> String {
    format!("artifact/{id}/{n}")
}
/// The service it can't be read from now.
pub(super) fn signed_out(a: &Value) -> bool {
    field(&a["problem"], "code") == "signin"
}
/// Nothing to show at all.
pub(super) fn broken(a: &Value) -> bool {
    field(&a["problem"], "code") != "signin" && a["problem"]["missing"] == true
}

pub(super) fn part_of(c: &Value) -> Option<Part> {
    let p = &c["part"];
    (!p.is_null()).then(|| Part {
        at: field(p, "where").into(),
        words: field(p, "words").into(),
    })
}
pub(super) fn under_way(c: &Value) -> bool {
    matches!(field(c, "state"), "working" | "waiting" | "handed")
}
impl Artifacts {
    fn take_changes(&mut self, read: &[Value], talks: &[Value]) {
        let has = |id: &str| read.iter().chain(talks).any(|c| field(c, "id") == id);
        // One that was just sent may not be in what was read before it.
        self.sent.retain(|(c, at)| {
            let id = field(c, "id");
            id.starts_with("new-") || !has(id) && at.elapsed() < Duration::from_secs(3)
        });
        self.dropped.retain(|id| id.starts_with("new-") || has(id));
        self.told.retain(|id, _| has(id));
        let sent = &self.sent;
        self.awaited
            .retain(|id| has(id) || sent.iter().any(|(c, _)| field(c, "id") == id));
        let open =
            (read.iter().chain(talks)).filter(|c| !matches!(field(c, "state"), "done" | "closed"));
        self.awaited.extend(open.map(|c| field(c, "id").to_owned()));
        self.changes = read.to_vec()
    }
}
impl State {
    pub fn artifact(&self, id: &str) -> &Value {
        find(&self.artifacts.all, id)
    }
    fn connection(&self, id: &str) -> &Value {
        find(&self.artifacts.connections, id)
    }
    pub(super) fn call(&mut self, call: Call, method: &'static str, path: String, body: Value) {
        self.send(Command::Call(call, method, path, body))
    }
    /// Read them again when something could have changed: an agent at work, a page open, an answer awaited.
    pub fn load_artifacts(&mut self) {
        if (self.artifacts.desk.as_ref()).is_some_and(|d| d.kept.elapsed() > KEEP) {
            self.keep_open()
        }
        let busy = self
            .runs
            .iter()
            .any(|r| r["archived"] != true && self.working(field(r, "id")));
        let waiting = (self.artifacts.connections.iter()).any(|c| field(c, "state") == "waiting")
            || self.sharing_moves();
        let settled = std::mem::replace(&mut self.artifacts.was_busy, busy) && !busy;
        // Nobody is at work: only another window could have changed something.
        let idle = if self.sharing_shows() {
            // Whoever it is shared with looks at it, and writes.
            3
        } else if self.artifacts.desk.is_some() {
            15
        } else {
            60
        };
        let old = (self.artifacts.read).is_none_or(|t| t.elapsed() > Duration::from_secs(idle));
        if busy || waiting || settled || old {
            self.artifacts.read = Some(Instant::now());
            self.get(Query::Vault);
            self.get(Query::Artifacts)
        }
    }
    pub fn take_artifacts(&mut self, v: Value) {
        self.artifacts.all = rows(&v["artifacts"]).to_vec();
        self.artifacts.deleted = rows(&v["deleted"]).to_vec();
        self.artifacts.asks = rows(&v["asks"]).to_vec();
        self.artifacts.connections = rows(&v["connections"]).to_vec();
        let State { artifacts, .. } = self;
        let asks = &artifacts.asks;
        artifacts
            .links
            .retain(|id, _| field(find(asks, id), "state") == "asked");
        self.take_sharing(&v);
        self.artifacts
            .take_changes(rows(&v["changes"]), &self.sharing.talks);
        if let Some(d) = &self.artifacts.desk {
            let a = self.artifact(&d.id);
            if a.is_null() {
                self.artifacts.desk = None
            } else if !d.earlier
                // It would take what is being written with it.
                && !self.artifacts.drafts.contains_key(&d.id)
                && self.artifacts.changing == 0
                && number(&a["version"]) != d.version
            {
                // Made again while it is open: the new one takes its place.
                let (id, n) = (d.id.clone(), number(&a["version"]));
                self.show_version(&id, n, false)
            } else if let Some(p) = &d.page {
                p.dim(signed_out(a) && !d.earlier)
            }
        }
        self.show_work();
        self.load_shots()
    }
    /// Open it beside what is on screen.
    pub fn open_artifact(&mut self, id: &str) {
        let n = number(&self.artifact(id)["version"]);
        if n == 0 {
            return;
        }
        self.reader = None;
        self.review = None;
        self.face = None;
        if self
            .artifacts
            .desk
            .as_ref()
            .is_some_and(|d| d.id == id && d.version == n && d.url.is_some())
        {
            self.keep_open();
            return;
        }
        self.show_version(id, n, false)
    }
    /// Open it with the thread it was made in, from anywhere.
    pub fn visit_artifact(&mut self, id: &str) {
        let run = field(self.artifact(id), "runId").to_owned();
        if !find(&self.runs, &run).is_null() {
            let lead = field(self.lead(&run), "id").to_owned();
            self.attend(&run, &lead)
        }
        self.open_artifact(id)
    }
    fn show_version(&mut self, id: &str, n: u64, earlier: bool) {
        self.artifacts.turns += 1;
        let turn = self.artifacts.turns;
        let news = super::library::waits(self)
            .into_iter()
            .find_map(|(a, w)| match w {
                // One asked for on the page says so there.
                super::library::Wait::Changed(words)
                    if field(a, "id") == id
                        && !(self.artifacts.changes.iter()).any(|c| {
                            field(c, "artifactId") == id && number(&c["version"]) == n
                        }) =>
                {
                    Some(words)
                }
                _ => None,
            });
        // Its picture is there before the page is.
        let still = match self.pictures.get(&picture(id, n)) {
            Some(viewer::Picture::Ready(p)) => Some(p.clone()),
            _ => None,
        };
        let full = self.artifacts.desk.as_ref().is_some_and(|d| d.full);
        match &mut self.artifacts.desk {
            Some(d) if d.id == id => {
                if d.version != n {
                    d.still = None
                }
                d.leaving = None;
                d.kept = Instant::now();
                d.version = n;
                d.earlier = earlier;
                d.failed.clear();
                // One change that lands doesn't end the pointing for the next.
                d.pointing &= !earlier;
                d.saving = false;
                // Whom to share it with goes on being written.
                if d.sheet != Sheet::Share {
                    d.sheet = Sheet::None
                }
                d.turn = turn;
                d.news = news.or(d.news.take());
            }
            desk => {
                *desk = Some(Desk {
                    id: id.into(),
                    version: n,
                    earlier,
                    pointing: false,
                    sheet: Sheet::None,
                    url: None,
                    page: None,
                    work: String::new(),
                    slot: rune::NativeView::new(),
                    still,
                    stilled: None,
                    due: false,
                    kept: Instant::now(),
                    leaving: None,
                    failed: String::new(),
                    saving: false,
                    full,
                    news,
                    done: false,
                    turn,
                    talk: None,
                    called: 0,
                    lists: 0,
                })
            }
        }
        self.ask_open(id, n, Why::Show)
    }
    /// capcomd closes a page nobody uses, and gives it another address after it restarts.
    fn keep_open(&mut self) {
        if let Some(d) = self.artifacts.desk.as_mut().filter(|d| d.url.is_some()) {
            d.kept = Instant::now();
            let (id, n) = (d.id.clone(), d.version);
            self.ask_open(&id, n, Why::Keep)
        }
    }
    fn ask_open(&mut self, id: &str, n: u64, why: Why) {
        self.call(
            Call::Open(id.into(), n, why),
            "POST",
            format!("artifacts/{}/open", seg(id)),
            super::library::opening(
                n,
                matches!(why, Why::Show | Why::Keep),
                matches!(why, Why::Picture),
            ),
        )
    }
    pub(super) fn open_outside(&mut self, id: &str) {
        let n = number(&self.artifact(id)["version"]);
        self.ask_open(id, n, Why::Outside)
    }
    /// Going to another thread leaves it, unless it was made there too.
    pub fn leave_artifact(&mut self, run: &str) {
        let runs = [run.to_owned()];
        if self
            .artifacts
            .desk
            .as_ref()
            .is_some_and(|d| !made_in(self.artifact(&d.id), &runs))
        {
            self.close_artifact()
        }
    }
    pub fn close_artifact(&mut self) {
        let Some(d) = self.artifacts.desk.take() else {
            return;
        };
        // One with live data may show something else by now.
        if field(self.artifact(&d.id), "kind") == "app" && !d.earlier {
            self.artifacts.stale.insert(picture(&d.id, d.version));
            self.load_shots()
        }
    }
    /// What came of a call.
    pub fn called(&mut self, call: Call, result: Result<Value, String>) {
        match call {
            Call::Vault(key) => self.vault_called(key, result),
            Call::Share(key) => self.share_called(key, result),
            Call::Open(id, n, Why::Picture) => match result {
                Ok(v) => self.shoot(&picture(&id, n), field(&v, "url")),
                Err(_) => self.no_shot(&picture(&id, n)),
            },
            Call::Open(_, _, Why::Outside) => match result {
                Ok(v) => self.artifacts.out.push(field(&v, "url").to_owned()),
                Err(m) => self.error = m,
            },
            Call::Open(id, n, Why::Keep) => {
                let desk = &mut self.artifacts.desk;
                let Some(d) = desk.as_mut().filter(|d| d.id == id && d.version == n) else {
                    return;
                };
                // No answer is no news: the page stays as it is.
                let Ok(v) = result else { return };
                let url = field(&v, "url");
                if d.url.as_deref().is_some_and(|was| was != url) {
                    if let Some(p) = &d.page {
                        p.go(url)
                    }
                    d.url = Some(url.to_owned())
                }
            }
            Call::Open(id, n, Why::Show) => {
                let Some(d) = self
                    .artifacts
                    .desk
                    .as_mut()
                    .filter(|d| d.id == id && d.version == n)
                else {
                    return;
                };
                match result {
                    Ok(v) => {
                        d.failed.clear();
                        let url = field(&v, "url").to_owned();
                        if let Some(p) = &d.page {
                            p.go(&url)
                        }
                        d.url = Some(url)
                    }
                    Err(m) => {
                        d.failed = m;
                        d.page = None;
                        d.url = None
                    }
                }
            }
            Call::Patch(_) | Call::Delete(_) | Call::Restore(_) => {
                if matches!(call, Call::Patch(_)) {
                    self.artifacts.changing = self.artifacts.changing.saturating_sub(1)
                }
                if self.artifacts.changing == 0 && std::mem::take(&mut self.artifacts.reread) {
                    self.refresh_artifact()
                }
                self.sure = None;
                if let Err(m) = result {
                    self.error = m
                }
                self.get(Query::Artifacts)
            }
            Call::Change(made) => {
                let i = (self.artifacts.sent.iter()).position(|(c, _)| field(c, "id") == made);
                let Some((c, _)) = i.map(|i| self.artifacts.sent.remove(i)) else {
                    return;
                };
                match result {
                    Ok(v) => {
                        // Stopped before the daemon had it.
                        if self.artifacts.dropped.remove(&made) {
                            self.stop_change(field(&c, "artifactId"), field(&v, "id"))
                        } else {
                            self.artifacts.awaited.insert(field(&v, "id").into());
                            self.artifacts.sent.push((v, Instant::now()))
                        }
                    }
                    Err(m) => {
                        self.artifacts.dropped.remove(&made);
                        // What they wrote is there to send again.
                        let draft = Draft {
                            part: part_of(&c),
                            want: field(&c, "want").into(),
                            after: None,
                            talk: None,
                        };
                        let of = field(&c, "artifactId").to_owned();
                        self.artifacts.drafts.entry(of).or_insert(draft);
                        self.error = m
                    }
                }
                self.show_work();
                self.get(Query::Artifacts)
            }
            Call::Changing => {
                if let Err(m) = result {
                    self.error = m
                }
                self.get(Query::Artifacts)
            }
            Call::Answer(key) | Call::Connect(key) => {
                self.artifacts.going.remove(&key);
                match result {
                    Ok(v) => {
                        self.artifacts.wrong.remove(&key);
                        self.artifacts.links.remove(&key);
                        let to = field(&v, "signinUrl");
                        if !to.is_empty() {
                            self.artifacts.out.push(to.to_owned())
                        }
                        // It says so at once; the next reading confirms it.
                        let id = field(&v, "id").to_owned();
                        if let Some(c) = self
                            .artifacts
                            .connections
                            .iter_mut()
                            .find(|c| field(c, "id") == id)
                        {
                            *c = v
                        }
                    }
                    Err(m) => {
                        self.artifacts.wrong.insert(key, m);
                    }
                }
                self.get(Query::Artifacts)
            }
        }
    }
    /// Answer an agent that asked to read a service.
    fn answer_ask(&mut self, ask: &str, allow: bool) {
        let a = find(&self.artifacts.asks, ask);
        let known = self.connection(field(a, "connection"))["known"] == true;
        let link = self
            .artifacts
            .links
            .get(ask)
            .map(|t| t.text.trim().to_owned());
        if allow && !known && link.is_none() {
            // Its link is needed once.
            self.artifacts.links.insert(ask.into(), TextEdit::default());
            return;
        }
        if allow && link.as_ref().is_some_and(String::is_empty) {
            return;
        }
        if !self.artifacts.going.insert(ask.into()) {
            return;
        }
        self.artifacts.wrong.remove(ask);
        let mut body = json!({"allow":allow});
        if let Some(link) = link.filter(|_| allow) {
            body["url"] = json!(link)
        }
        self.call(
            Call::Answer(ask.into()),
            "POST",
            format!("connection-asks/{}", seg(ask)),
            body,
        )
    }
    fn connect(&mut self, id: &str, action: &str) {
        self.artifacts.going.insert(id.into());
        self.call(
            Call::Connect(id.into()),
            "POST",
            format!("connections/{}", seg(id)),
            json!({"action":action}),
        )
    }
    pub(super) fn disconnect(&mut self, id: &str) {
        self.artifacts.going.insert(id.into());
        self.call(
            Call::Connect(id.into()),
            "DELETE",
            format!("connections/{}", seg(id)),
            Value::Null,
        )
    }
    fn patch_artifact(&mut self, id: &str, body: Value) {
        self.artifacts.changing += 1;
        self.call(
            Call::Patch(id.into()),
            "PATCH",
            format!("artifacts/{}", seg(id)),
            body,
        )
    }
    /// The conversation a change of the open artifact is written in: the one in front when it is of the same
    /// project, otherwise where it was made.
    fn change_place(&mut self) -> Option<(String, String)> {
        let a = self.artifact(&self.artifacts.desk.as_ref()?.id).clone();
        let here = self.run_of(self.focus()).to_owned();
        let same = self.page == Page::Run
            && !here.is_empty()
            && field(find(&self.runs, &here), "repo") == field(&a, "project");
        let run = if same {
            here
        } else {
            field(&a, "runId").to_owned()
        };
        if find(&self.runs, &run).is_null() {
            return None;
        }
        let agent = if same {
            self.focus().to_owned()
        } else {
            let lead = field(self.lead(&run), "id").to_owned();
            let desk = self.artifacts.desk.take();
            self.attend(&run, &lead);
            self.artifacts.desk = desk;
            lead
        };
        Some((run, agent))
    }
    /// Let parts of the page be pressed. It stays on, so one after another can be said.
    /// The thread it was made in, when it is on screen next to the page: what to change is said there.
    pub(crate) fn written_in(&self, id: &str) -> Option<(String, String)> {
        if self.page != Page::Run || self.staged() {
            return None;
        }
        let run = field(self.artifact(id), "runId");
        let mut panes = vec![self.focus()];
        if !self.reel() {
            panes.extend(self.columns().iter().flatten().map(String::as_str))
        }
        (panes.into_iter())
            .filter(|p| !p.is_empty() && !self.panes.tabs.contains_key(*p))
            .find(|p| self.pane_run(p) == run)
            .map(|p| (run.to_owned(), p.to_owned()))
    }
    pub(crate) fn point(&mut self, on: bool) {
        if let Some(d) = &mut self.artifacts.desk {
            d.pointing = on;
            if let Some(p) = d.page.as_ref().filter(|_| on) {
                p.focus()
            }
        }
        self.show_work()
    }
    /// What is under way on an artifact, or was a moment ago.
    pub(crate) fn changes_of(&self, id: &str) -> Vec<&Value> {
        let sent = self.artifacts.sent.iter().map(|(c, _)| c);
        (self.artifacts.changes.iter().chain(sent))
            .filter(|c| field(c, "artifactId") == id)
            .filter(|c| !self.artifacts.dropped.contains(field(c, "id")))
            // Whoever took it over may only have answered in the thread. It takes a moment to say it is at work.
            .filter(|c| {
                let new = steps::millis(field(c, "at")).is_none_or(|t| steps::now() - t < 30_000);
                field(c, "state") != "handed"
                    || new
                    || self.working(field(self.artifact(id), "runId"))
            })
            .collect()
    }
    /// What is said on the parts of the page, and which of it is that a change is in.
    pub(crate) fn labels(&self, d: &Desk) -> (Vec<Value>, Vec<String>) {
        let mut labels = vec![];
        let mut told = vec![];
        for c in self.changes_of(&d.id).iter().filter(|_| !d.earlier) {
            let id = field(c, "id");
            // One asked for in a conversation is told there.
            if self.asked_in_talk(id) {
                continue;
            }
            let mut state = field(c, "state");
            let n = number(&c["version"]);
            // Old news, or not in the version that was brought back.
            let newest = number(&self.artifact(&d.id)["version"]);
            if state == "done" && (n > newest || !self.artifacts.awaited.contains(id)) {
                continue;
            }
            // It is in, and this page doesn't have it yet.
            if state == "done" && n > d.version {
                state = "working"
            }
            if state == "done" {
                told.push(id.to_owned());
                if (self.artifacts.told.get(id)).is_some_and(|t| t.elapsed() > TOLD) {
                    continue;
                }
            }
            let l = json!({
                "id": id,
                "state": state,
                "part": c["part"],
                "says": self.change_says(c, state),
                "answers": c["ask"]["answers"],
                "face": crate::avatar::dots(&self.helper(c)),
            });
            labels.push(l)
        }
        (labels, told)
    }
    /// Tell the open page who is at work on what.
    pub(crate) fn show_work(&mut self) {
        let Some(d) = &self.artifacts.desk else {
            return;
        };
        let (labels, told) = self.labels(d);
        let draft = (self.artifacts.drafts.get(&d.id))
            .filter(|_| !d.earlier)
            .map(|w| {
                let part = w
                    .part
                    .as_ref()
                    .map(|p| json!({"where": p.at, "words": p.words}));
                json!({"part": part, "after": w.after, "text": w.want, "talk": w.talk})
            });
        // What the next message in the thread is about keeps its outline.
        let beside = self.written_in(&d.id).filter(|_| !d.earlier);
        let picked = (beside.as_ref().and_then(|p| self.pins.get(p)?.on.as_ref()))
            .filter(|(of, ..)| *of == d.id)
            .map(|(_, _, p)| json!({"where": p.at, "words": p.words}));
        let work = json!({"labels": labels, "pointing": d.pointing && !d.earlier, "draft": draft,
            "beside": beside.is_some(), "picked": picked,
            "talks": self.talks_on(d), "call": {"n": d.called, "id": d.talk}, "list": d.lists})
        .to_string();
        for id in told {
            self.artifacts.told.entry(id).or_insert_with(Instant::now);
        }
        if let Some(d) = &mut self.artifacts.desk
            && let Some(p) = &d.page
            && d.work != work
        {
            p.work(&work);
            d.work = work
        }
    }
    /// Who has it: a helper of its own, or whoever made the artifact. What a visitor asked for is the maker's to them and
    /// to the person, who pressed their name.
    pub(crate) fn helper(&self, c: &Value) -> Value {
        let a = self.artifact(field(c, "artifactId"));
        let maker = find(self.crew(field(a, "runId")), field(a, "agentId"));
        let asked = self.asked_in_talk(field(c, "id"));
        if (asked || field(c, "state") == "handed") && !maker.is_null() {
            maker.clone()
        } else {
            json!({"id": field(c, "id")})
        }
    }
    pub(crate) fn change_says(&self, c: &Value, state: &str) -> String {
        let says = field(c, "says");
        match state {
            "asking" => field(&c["ask"], "question").to_owned(),
            "handed" => match who(&self.helper(c)) {
                "" => "This one takes longer".into(),
                name => format!("{name} is on it"),
            },
            "waiting" => "Up next".into(),
            "failed" if says.is_empty() => "That didn’t work".into(),
            _ if says.is_empty() => "On it".into(),
            "working" if field(c, "state") == "done" => "Ready".into(),
            _ => says.into(),
        }
    }
    fn stop_change(&mut self, of: &str, id: &str) {
        self.artifacts.dropped.insert(id.into());
        // One the daemon doesn't have yet is stopped once it does.
        if !id.starts_with("new-") {
            self.call(
                Call::Changing,
                "DELETE",
                format!("artifacts/{}/changes/{}", seg(of), seg(id)),
                Value::Null,
            )
        }
    }
    /// What the person did on the page.
    pub fn did(&mut self, id: &str, did: Did) {
        match did {
            Did::Left => return self.point(false),
            Did::Part(part) => {
                let Some(place) = self.written_in(id) else {
                    // The thread went away meanwhile: it is written on the page.
                    let draft = Draft {
                        part: Some(part),
                        want: String::new(),
                        after: None,
                        talk: None,
                    };
                    self.artifacts.drafts.insert(id.into(), draft);
                    return self.show_work();
                };
                let on = (id.to_owned(), name(self.artifact(id)).to_owned(), part);
                let pin = result::Pin {
                    on: Some(on),
                    ..Default::default()
                };
                self.pins.insert(place, pin);
                // The page is the page again: it was pressed, and what comes next is written.
                return self.point(false);
            }
            Did::Draft { part, want, after } => {
                if want.trim().is_empty() {
                    self.artifacts.drafts.remove(id);
                    // What came in while it was written.
                    let n = number(&self.artifact(id)["version"]);
                    let behind = (self.artifacts.desk.as_ref())
                        .is_some_and(|d| d.id == id && !d.earlier && d.version != n);
                    if behind {
                        self.get(Query::Artifacts)
                    }
                } else {
                    let draft = Draft {
                        part,
                        want,
                        after,
                        talk: None,
                    };
                    self.artifacts.drafts.insert(id.into(), draft);
                }
                return;
            }
            Did::Replying(talk, want) => {
                self.keep_reply(id, talk, want);
                return;
            }
            Did::Reply(talk, want) => {
                if !self.reply(&talk, &want, true) {
                    // Kept as it was being written.
                    self.keep_reply(id, talk, want);
                    return;
                }
                self.artifacts.drafts.remove(id);
            }
            Did::Hand(talk) => self.hand_talk(&talk),
            Did::Close(talk) => self.close_talk(&talk),
            Did::Reopen(talk) => self.reopen_talk(&talk),
            Did::Use(talk) => self.use_words(&talk),
            Did::Wish(wish, how, seen) => {
                let of = id.to_owned();
                self.decide_wishes(&of, &wish, &how, &seen)
            }
            Did::Halt(talk) => {
                let change = field(find(&self.sharing.talks, &talk), "changeId").to_owned();
                if !change.is_empty() {
                    self.stop_change(id, &change)
                }
            }
            Did::Pick(talk, words) => {
                if !self.answer_talk(&talk, &words, true) {
                    self.keep_reply(id, talk, words);
                    return self.show_work();
                }
                self.artifacts.drafts.remove(id);
            }
            Did::Was(talk) => return self.see_was(id, &talk),
            Did::Talk(talk) => {
                let old = self
                    .artifacts
                    .desk
                    .as_mut()
                    .map(|d| (d.talk.clone(), &mut d.talk));
                if let Some((was, now)) = old {
                    now.clone_from(&talk);
                    for t in was.iter().chain(&talk) {
                        self.read_talk(t)
                    }
                }
            }
            Did::Ask { part, want, after } => {
                if self.has_key(&want) {
                    // Kept as it was being written.
                    let draft = Draft {
                        part,
                        want,
                        after,
                        talk: None,
                    };
                    self.artifacts.drafts.insert(id.into(), draft);
                    return;
                }
                self.artifacts.drafts.remove(id);
                self.artifacts.asks_made += 1;
                let made = format!("new-{}", self.artifacts.asks_made);
                let part = part.map(|p| json!({"where": p.at, "words": p.words}));
                let mut body = json!({"want": want});
                if let Some(p) = &part {
                    body["part"] = p.clone()
                }
                if let Some(after) = after {
                    body["after"] = json!(after);
                    self.artifacts.dropped.insert(after);
                }
                let c = json!({"artifactId":id,"id":made,"part":part,"want":want,"state":"working",
                    "says":null,"ask":null,"version":null});
                self.artifacts.sent.push((c, Instant::now()));
                self.call(
                    Call::Change(made),
                    "POST",
                    format!("artifacts/{}/changes", seg(id)),
                    body,
                )
            }
            Did::Answer(change, answer) => {
                if self.has_key(&answer) {
                    return;
                }
                if let Some(c) = (self.artifacts.changes.iter_mut())
                    .find(|c| field(c, "id") == change && field(c, "state") == "asking")
                {
                    c["state"] = json!("working");
                    c["says"] = Value::Null;
                    self.call(
                        Call::Changing,
                        "POST",
                        format!("artifacts/{}/changes/{}", seg(id), seg(&change)),
                        json!({"answer":answer}),
                    )
                }
            }
            Did::Stop(change) => self.stop_change(id, &change),
            Did::Again(change) => {
                let Some(c) = (self.changes_of(id).into_iter())
                    .find(|c| field(c, "id") == change)
                    .cloned()
                else {
                    return;
                };
                if !change.starts_with("new-") {
                    if let Some(c) =
                        (self.artifacts.changes.iter_mut()).find(|c| field(c, "id") == change)
                    {
                        c["state"] = json!("working");
                        c["says"] = Value::Null;
                    }
                    self.call(
                        Call::Changing,
                        "POST",
                        format!("artifacts/{}/changes/{}", seg(id), seg(&change)),
                        json!({"again":true}),
                    );
                    return self.show_work();
                }
                self.stop_change(id, &change);
                return self.did(
                    id,
                    Did::Ask {
                        part: part_of(&c),
                        want: field(&c, "want").into(),
                        after: None,
                    },
                );
            }
        }
        self.show_work()
    }
    fn keep_reply(&mut self, id: &str, talk: String, want: String) {
        if want.trim().is_empty() {
            self.artifacts.drafts.remove(id);
            return;
        }
        let part = part_of(find(&self.sharing.talks, &talk));
        let draft = Draft {
            part,
            want,
            after: None,
            talk: Some(talk),
        };
        self.artifacts.drafts.insert(id.into(), draft);
    }
    /// The page before a conversation changed it, and back.
    fn see_was(&mut self, id: &str, talk: &str) {
        let earlier = self.artifacts.desk.as_ref().is_some_and(|d| d.earlier);
        let was = number(&find(&self.sharing.talks, talk)["changes"][0]["was"]);
        let now = number(&self.artifact(id)["version"]);
        if earlier {
            self.show_version(id, now, false)
        } else if was > 0 {
            self.show_version(id, was, true)
        }
    }
    /// What the open page says.
    fn heard(&mut self, turn: u64, said: Said, tx: &mut Tx) {
        let Some(d) = self.artifacts.desk.as_mut().filter(|d| d.turn == turn) else {
            return;
        };
        match said {
            Said::Loaded => {
                d.work.clear();
                self.show_work();
                // What it reads was read again just now.
                self.get(Query::Artifacts)
            }
            // The first one stays until it is answered: it can't change under the person's press.
            Said::Out(url) => {
                if d.leaving.is_none() && whither(&url).is_some() {
                    d.leaving = Some(url)
                }
            }
            Said::Rest => self.keep_still(turn),
            Said::File(html) => {
                if !std::mem::take(&mut d.saving) {
                    return;
                }
                let id = d.id.clone();
                let file = format!("{}.html", name(self.artifact(&id)).replace(['/', ':'], "-"));
                tx.save_file(
                    rune::FileDialogOptions {
                        file_name: Some(file),
                        ..Default::default()
                    },
                    move |s: &mut State, answer, _| {
                        if let Ok(Some(to)) = answer
                            && let Err(e) = std::fs::write(to, html)
                        {
                            s.error = format!("Couldn’t save it: {e}")
                        }
                    },
                )
            }
            Said::Did(did) => {
                let (id, earlier) = (d.id.clone(), d.earlier);
                if !earlier {
                    let pressed = matches!(did, Did::Part(_));
                    self.did(&id, did);
                    if let Some((_, agent)) = self.written_in(&id).filter(|_| pressed) {
                        if let Some(p) = self.artifacts.desk.as_ref().and_then(|d| d.page.as_ref())
                        {
                            p.release()
                        }
                        tx.focus(format!("message-{agent}"), false)
                    }
                }
            }
        }
    }
    /// A picture for each card on screen that has none.
    pub(super) fn load_shots(&mut self) {
        if self.app.is_none() {
            return;
        }
        if self
            .artifacts
            .shot
            .as_ref()
            .is_some_and(|s| s.2.elapsed() < Duration::from_secs(20))
        {
            return;
        }
        if let Some((key, ..)) = self.artifacts.shot.take() {
            self.no_shot(&key)
        }
        let seen: Vec<String> = self
            .columns()
            .iter()
            .flatten()
            .map(|id| self.run_of(id).to_owned())
            .collect();
        let library = self.page == Page::Artifacts;
        let ids: Vec<String> = if library {
            super::library::pictured(self)
        } else {
            let made = self.artifacts.all.iter().rev();
            made.filter(|a| made_in(a, &seen))
                .map(|a| field(a, "id").to_owned())
                .collect()
        };
        // Those of a list of versions come first: somebody is looking at it.
        let versions = (self.artifacts.desk.iter())
            .filter(|d| d.sheet == Sheet::Versions)
            .flat_map(|d| {
                let all = rows(&self.artifact(&d.id)["versions"]).iter().take(LISTS);
                all.map(|v| (d.id.clone(), number(&v["n"])))
            });
        let newest = (ids.into_iter()).map(|id| {
            let n = number(&self.artifact(&id)["version"]);
            (id, n)
        });
        let wanted: Vec<(String, u64)> = versions.chain(newest).collect();
        // They are on this Mac: those nobody looks at needn't stay in memory once there are many.
        if self.pictures.len() > PICTURES {
            let on: std::collections::HashSet<String> =
                wanted.iter().map(|(id, n)| picture(id, *n)).collect();
            self.pictures
                .retain(|k, _| !k.starts_with("artifact/") || on.contains(k));
        }
        let next = wanted.into_iter().find_map(|(id, n)| {
            let key = picture(&id, n);
            let again = self.artifacts.stale.contains(&key);
            (again || !self.pictures.contains_key(&key)).then_some((id, n, key, again))
        });
        let Some((id, n, key, again)) = next else {
            return;
        };
        self.artifacts.stale.remove(&key);
        self.artifacts.shot = Some((key.clone(), None, Instant::now()));
        // One taken before is on this Mac already. The old one stays up while a new one is taken.
        let kept = self.kept_at(&key).filter(|p| !again && p.exists());
        if !again {
            self.pictures.insert(key.clone(), viewer::Picture::Loading);
        }
        match (kept, self.app.clone()) {
            (Some(path), Some(app)) => {
                std::thread::spawn(move || {
                    let raster = capcomd_web::load(&path);
                    app.update(move |s, _| s.shot_taken(key, raster))
                });
            }
            _ => self.ask_open(&id, n, Why::Picture),
        }
    }
    fn kept_at(&self, key: &str) -> Option<std::path::PathBuf> {
        let name = key.strip_prefix("artifact/")?.replace('/', "-");
        Some(self.artifacts.store.as_ref()?.join(name + ".png"))
    }
    fn shot_taken(&mut self, key: String, raster: Option<capcomd_web::Raster>) {
        if (self.artifacts.shot.as_ref()).is_some_and(|x| x.0 == key) {
            self.artifacts.shot = None
        }
        // A new one that didn't come leaves the one there was.
        let had = matches!(self.pictures.get(&key), Some(viewer::Picture::Ready(_)));
        if raster.is_some() || !had {
            self.picture(key, false, raster.map(pixels).ok_or("no picture".into()))
        }
        self.load_shots()
    }
    fn no_shot(&mut self, key: &str) {
        if !matches!(self.pictures.get(key), Some(viewer::Picture::Ready(_))) {
            self.pictures.insert(key.into(), viewer::Picture::Gone);
        }
        if self.artifacts.shot.as_ref().is_some_and(|s| s.0 == key) {
            self.artifacts.shot = None
        }
    }
    fn shoot(&mut self, key: &str, url: &str) {
        let Some(app) = self.app.clone() else { return };
        let of = key.to_owned();
        let page = Web::alone(url, SHOT, move |said| {
            if said == Said::Loaded {
                let (app, of) = (app.clone(), of.clone());
                // Its bars and fonts settle first.
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(350));
                    app.update(move |s, _| s.snap(&of))
                });
            }
        });
        match (page, &mut self.artifacts.shot) {
            (Ok(p), Some(shot)) if shot.0 == key => shot.1 = Some(p),
            _ => self.no_shot(key),
        }
    }
    fn snap(&mut self, key: &str) {
        let Some(app) = self.app.clone() else { return };
        let Some((_, Some(page), _)) = self.artifacts.shot.as_ref().filter(|s| s.0 == key) else {
            return;
        };
        let (key, kept) = (key.to_owned(), self.kept_at(key));
        page.picture(move |raster| {
            let raster = raster.map(capcomd_web::halve);
            if let (Some(path), Some(r)) = (kept, raster.clone()) {
                std::thread::spawn(move || capcomd_web::save(&path, &r));
            }
            app.update(move |s, _| s.shot_taken(key, raster))
        })
    }
    fn keep_still(&mut self, turn: u64) {
        let Some(app) = self.app.clone() else { return };
        if let Some(d) = self.artifacts.desk.as_mut().filter(|d| d.turn == turn) {
            let wait = d
                .stilled
                .map_or(Duration::ZERO, |at| STILL.saturating_sub(at.elapsed()));
            if !wait.is_zero() {
                // A page that never rests is not pictured all the time.
                if !std::mem::replace(&mut d.due, true) {
                    std::thread::spawn(move || {
                        std::thread::sleep(wait);
                        app.update(move |s, _| {
                            if let Some(d) = &mut s.artifacts.desk {
                                d.due = false
                            }
                            s.keep_still(turn)
                        })
                    });
                }
                return;
            }
            d.stilled = Some(Instant::now())
        }
        // While it is covered its own picture is what shows: leave it.
        let Some(page) = self
            .artifacts
            .desk
            .as_ref()
            .filter(|d| d.turn == turn && !d.pointing)
            .and_then(|d| d.page.as_ref())
        else {
            return;
        };
        page.picture(move |raster| {
            app.update(move |s, _| {
                if let (Some(d), Some(r)) = (&mut s.artifacts.desk, raster)
                    && d.turn == turn
                {
                    d.still = Some(pixels(r))
                }
            })
        })
    }
}
fn pixels((w, h, rgba): capcomd_web::Raster) -> rune::Pixels {
    let pixels = rune::Pixels::new();
    pixels.set(w, h, rgba);
    pixels
}
/// Put the page in its place, once its place is in the window. A web view is made on the window's own thread.
pub fn tick(s: &mut State, tx: &mut Tx) -> bool {
    for url in std::mem::take(&mut s.artifacts.out) {
        let web = ["https://", "http://", "mailto:"];
        if web.iter().any(|w| url.starts_with(w)) && tx.open_url(&url).is_err() {
            s.error = "Couldn’t open your browser.".into()
        }
    }
    super::share::tick(s, tx);
    let Some(app) = s.app.clone() else {
        return false;
    };
    if let Some(d) = &s.artifacts.desk {
        let mut mine = s.changes_of(&d.id);
        let talks = s.sharing.talks.iter();
        mine.extend(
            talks.filter(|t| field(t, "artifactId") == d.id && field(t, "state") == "done"),
        );
        let live = (mine.iter()).any(|c| matches!(field(c, "state"), "working" | "waiting"));
        // One that is in still has to stop saying so.
        let leaving = mine.iter().any(|c| {
            let id = field(c, "id");
            let told = s.artifacts.told.get(id);
            field(c, "state") == "done"
                && s.artifacts.awaited.contains(id)
                && told.is_none_or(|t| t.elapsed() <= TOLD + PACE)
        });
        if live || leaving {
            if live && s.artifacts.read.is_none_or(|t| t.elapsed() >= PACE) {
                s.artifacts.read = Some(Instant::now());
                s.get(Query::Artifacts)
            }
            s.show_work();
            tx.wake_after(PACE)
        }
    }
    let Some(d) = &mut s.artifacts.desk else {
        return false;
    };
    let (Some(url), None) = (&d.url, &d.page) else {
        return false;
    };
    if !d.slot.in_window() {
        tx.wake_after(Duration::from_millis(16));
        return false;
    }
    // One page shows each version in turn, so it says which desk it is by, not which version.
    let id = d.id.clone();
    match Web::open(&d.slot, url, move |said| {
        let id = id.clone();
        app.update(move |s, tx| {
            let turn = s
                .artifacts
                .desk
                .as_ref()
                .filter(|d| d.id == id)
                .map(|d| d.turn);
            if let Some(turn) = turn {
                s.heard(turn, said, tx)
            }
        });
    }) {
        Ok(p) => d.page = Some(p),
        Err(m) => {
            d.failed = m;
            d.url = None
        }
    }
    true
}

/// Where a link goes, for the person: its site and nothing the address says about itself. None: nowhere it may go.
pub fn whither(url: &str) -> Option<String> {
    if let Some(to) = url.strip_prefix("mailto:") {
        return Some(format!(
            "Write to {}?",
            to.split('?').next().unwrap_or_default()
        ));
    }
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let end = rest.find(['/', '?', '#', '\\']).unwrap_or(rest.len());
    let (site, more) = rest.split_at(end);
    let site = site.rsplit('@').next().unwrap_or(site);
    // A long address can carry what the page shows.
    Some(if more.len() > 120 {
        format!("Open {site}? This link also sends it text from this page.")
    } else {
        format!("Open {site} in your browser?")
    })
}
/// Was it made, or made again, in one of these threads?
fn made_in(a: &Value, runs: &[String]) -> bool {
    runs.iter().any(|r| r == field(a, "runId"))
        || rows(&a["versions"])
            .iter()
            .any(|v| runs.iter().any(|r| r == field(v, "runId")))
}
/// When it was first made in this thread.
fn since(a: &Value, run: &str) -> Option<i64> {
    let first = rows(&a["versions"])
        .iter()
        .filter(|v| field(v, "runId") == run)
        .min_by_key(|v| number(&v["n"]))?;
    steps::millis(field(first, "at"))
}
fn at(v: &Value) -> i64 {
    steps::millis(field(v, "at")).unwrap_or(i64::MAX)
}
/// The cards of a conversation, each with the turn it sits under.
pub(super) fn cards(
    s: &State,
    run: &str,
    agent: &str,
    root: bool,
    all: &[Turn],
) -> Vec<(usize, El)> {
    let Some(last) = all.len().checked_sub(1) else {
        return vec![];
    };
    let below = |i: usize| below(all, i);
    let mut out = vec![];
    for a in &s.artifacts.asks {
        if field(a, "runId") != run || !root && field(a, "agentId") != agent {
            continue;
        }
        // Under the word it was asked with.
        let asked = at(a);
        let under = all
            .iter()
            .position(|t| spoke(t) && matches!(t, Turn::Said(v) if at(v) >= asked))
            .unwrap_or(last);
        out.push((below(under), request(s, a)))
    }
    for a in &s.artifacts.all {
        let Some(made) = since(a, run).filter(|_| root || field(a, "agentId") == agent) else {
            continue;
        };
        // Under the last word of the turn it was made in.
        let end = all
            .iter()
            .position(|t| matches!(t, Turn::Heard(m) if at(m) != i64::MAX && at(m) > made))
            .unwrap_or(all.len());
        let under = all[..end].iter().rposition(spoke);
        out.push((below(under.unwrap_or(end.saturating_sub(1))), card(s, a)))
    }
    for a in &s.artifacts.deleted {
        if let Some(made) = since(a, run).filter(|_| root || field(a, "agentId") == agent) {
            let end = all
                .iter()
                .position(|t| matches!(t, Turn::Heard(m) if at(m) != i64::MAX && at(m) > made))
                .unwrap_or(all.len());
            let under = all[..end].iter().rposition(spoke);
            out.push((
                below(under.unwrap_or(end.saturating_sub(1))),
                super::library::gone(a),
            ))
        }
    }
    out
}
pub(super) fn spoke(t: &Turn) -> bool {
    matches!(t, Turn::Said(v) if matches!(field(v, "kind"), "say" | "handoff") && !field(v, "text").is_empty())
}
/// Below the steps of a word, too.
pub(super) fn below(all: &[Turn], mut i: usize) -> usize {
    while matches!(
        all.get(i + 1),
        Some(Turn::Work(..) | Turn::Tools(_) | Turn::Tool(_))
    ) {
        i += 1
    }
    i
}
/// The little square with a chart in it.
pub(super) fn badge(size: f32) -> El {
    row()
        .size(size, size)
        .center()
        .radius(size * 0.27)
        .continuous_corners()
        .fill(ink(0xf3f5fb))
        .child(icon(&CHART, size * 0.66).color(ink(0x3b6fd8)))
}
fn service(id: &str, size: f32) -> El {
    let (tone, letter) = match id {
        "zoho" => (0xd23a2e, "Z"),
        _ => (0x55585f, "•"),
    };
    row()
        .size(size, size)
        .center()
        .radius(size * 0.25)
        .continuous_corners()
        .fill(ink(tone))
        .child(label(letter, size * 0.5, 680., WHITE))
}
pub(super) fn act(key: String, name: &str, main: bool) -> El {
    let b = button(
        line()
            .h(30.)
            .px(12.)
            .child(label(name, 12.5, 550., if main { GROUND } else { WHITE })),
        key,
        name,
        false,
    )
    .radius(8.);
    if main {
        b.fill(ink(WHITE)).hover_fill(ink(ACCENT))
    } else {
        b.fill(veil(0.1))
    }
}
pub(super) fn boxed(key: String, name: &str) -> El {
    col()
        .key(key)
        .role("group")
        .label(name.to_owned())
        .w_full()
        .max_w(470.)
        .radius(14.)
        .continuous_corners()
        .fill(veil(0.055))
        .border(0.5, veil(0.09))
}

/// An agent asks to read a service.
fn request(s: &State, ask: &Value) -> El {
    let id = field(ask, "id").to_owned();
    let to = field(ask, "connection");
    let c = s.connection(to);
    let called = if field(c, "name").is_empty() {
        to
    } else {
        field(c, "name")
    };
    match field(ask, "state") {
        "allowed" => return done(&id, &format!("{called} connected"), true),
        "declined" => return done(&id, &format!("{called} not connected"), false),
        _ => (),
    }
    let link = s.artifacts.links.get(&id);
    let waiting = field(c, "state") == "waiting";
    let going = s.artifacts.going.contains(&id) || s.artifacts.going.contains(to);
    let wrong = s.artifacts.wrong.get(&id).map(String::as_str);
    let wrong = wrong
        .or(Some(field(c, "error")))
        .filter(|w| !w.is_empty() && !waiting);
    let about = if waiting {
        "Finish signing in on the page that opened."
    } else if let Some(w) = wrong {
        w
    } else if link.is_some() {
        field(c, "where")
    } else {
        field(c, "reads")
    };
    let mut out = boxed(format!("ask-{id}"), called)
        .padding(13.)
        .gap(11.)
        .child(
            row()
                .w_full()
                .gap(11.)
                .items_start()
                .child(service(to, 32.))
                .child(
                    col()
                        .w(0.)
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .gap(2.)
                        .child(label(called, 13.5, 580., WHITE))
                        .child(
                            text(about.to_owned())
                                .font(TextStyle::new(12.5, 430.).lh(18.))
                                .color(ink(if wrong.is_some() { AMBER } else { MUTED }))
                                .w_full()
                                .wrap(),
                        ),
                ),
        );
    if let Some(link) = link.filter(|_| !waiting) {
        let (key, go) = (id.clone(), id.clone());
        out = out.child(
            line()
                .w_full()
                .px(6.)
                .radius(9.)
                .fill(ink(0).alpha(0.22))
                .border(0.5, veil(0.11))
                .child(
                    input(
                        link,
                        &format!("ask-link-{id}"),
                        &format!("Paste the link from {called}"),
                    )
                    .on_edit_opt(move |s: &mut State| s.artifacts.links.get_mut(&key))
                    .on_submit(move |s: &mut State, _| s.answer_ask(&go, true)),
                ),
        )
    }
    let mut acts = line().gap(8.);
    let (yes, no) = (id.clone(), id.clone());
    if waiting {
        let to = to.to_owned();
        acts = acts.child(
            act(format!("ask-cancel-{id}"), "Cancel", false)
                .on_press(move |s: &mut State| s.connect(&to, "cancel")),
        )
    } else {
        let words = match (wrong, field(c, "state")) {
            (Some(_), _) => "Try again",
            (_, "on") => "Allow",
            _ => "Connect",
        };
        let empty = link.is_some_and(|l| l.text.trim().is_empty());
        let caret = format!("ask-link-{id}");
        acts = acts.child(
            act(format!("ask-yes-{id}"), words, true)
                .disabled(going || empty || !s.online)
                .on_press(move |s: &mut State, tx: &mut Tx| {
                    let typing = s.artifacts.links.contains_key(&yes);
                    s.answer_ask(&yes, true);
                    if !typing && s.artifacts.links.contains_key(&yes) {
                        tx.focus(caret.clone(), false)
                    }
                }),
        );
        if wrong.is_some() && link.is_none() && c["known"] == true {
            let again = id.clone();
            acts = acts.child(
                act(format!("ask-other-{id}"), "Use another link", false).on_press(
                    move |s: &mut State| {
                        s.artifacts.wrong.remove(&again);
                        s.artifacts.links.insert(again.clone(), TextEdit::default());
                    },
                ),
            )
        }
        acts = acts.child(
            act(format!("ask-no-{id}"), "Not now", false)
                .disabled(going || !s.online)
                .on_press(move |s: &mut State| s.answer_ask(&no, false)),
        )
    }
    out.child(acts)
}
fn done(id: &str, words: &str, yes: bool) -> El {
    line()
        .key(format!("ask-{id}"))
        .h(24.)
        .gap(7.)
        .px(2.)
        .child(
            icon(if yes { &CHECK } else { &CLOSE }, 13.).color(ink(if yes { GREEN } else { DIM })),
        )
        .child(label(words, 12.5, 480., MUTED))
}

/// What was made: its picture, its name and one button.
fn card(s: &State, a: &Value) -> El {
    let id = field(a, "id").to_owned();
    let n = number(&a["version"]);
    // The last picture there was, until the new one is taken.
    let shot = (1..=n)
        .rev()
        .find_map(|n| match s.pictures.get(&picture(&id, n)) {
            Some(viewer::Picture::Ready(p)) => Some(p),
            _ => None,
        });
    let mut out = boxed(format!("artifact-{id}"), name(a)).clip_rounded(14.);
    if let Some(p) = shot {
        let to = id.clone();
        out = out.child(
            button(
                el().w_full()
                    .h(188.)
                    .fill(ink(0xffffff))
                    .pixels_fit(p, rune::SurfaceFit::Fill)
                    .surface_anchor(rune::Align::Start, rune::Align::Start),
                format!("artifact-picture-{id}"),
                format!("Open {}", name(a)),
                false,
            )
            .w_full()
            .radius(0.)
            .on_press(move |s: &mut State| s.open_artifact(&to)),
        )
    }
    let mut said = col().w_full().px(14.).pt(12.).pb(13.).gap(7.);
    let mut head = line().w_full().gap(9.);
    if shot.is_none() {
        head = head.child(badge(22.))
    }
    said = said.child(head.child(label(name(a), 13.5, 580., WHITE).shrink().min_w(0.)));
    for u in rows(&a["uses"]) {
        if u["on"] == true && !signed_out(a) {
            said = said.child(tasks::note(
                &CHECK,
                &format!("Live from your {}", field(u, "name")),
                MUTED,
                2,
            ))
        }
    }
    if let Some(news) = super::share::on_card(s, a) {
        said = said.child(news)
    }
    let to = id.clone();
    out.child(
        said.child(
            line().pt(4.).child(
                act(format!("artifact-open-{id}"), "Open", true)
                    .on_press(move |s: &mut State| s.open_artifact(&to)),
            ),
        ),
    )
}

/// How wide the page is in a window this wide, and whether it fits beside the thread.
pub(super) fn fits(s: &State, window: f32) -> (f32, bool) {
    let rail = if s.sidebar() && !s.prefs.hide_sidebar {
        SIDEBAR_WIDTH
    } else {
        0.
    };
    let room = window - rail - 12.;
    let beside = (room - LEAST).min(room * 0.62).min(960.);
    if beside >= 400. {
        (beside, true)
    } else {
        ((window - 24.).min(720.), false)
    }
}
/// What a version brought, in the words of whoever made it.
fn version_name(v: &Value) -> &str {
    match field(v, "note") {
        "" if number(&v["n"]) == 1 => "First version",
        "" => "Changed",
        note => note,
    }
}
/// When what it shows was read, in a few words.
fn read_at(a: &Value) -> String {
    let uses = rows(&a["uses"]).iter().any(|u| u["on"] == true);
    let Some(at) = steps::millis(field(a, "fresh")).filter(|_| uses) else {
        return steps::millis(field(a, "changedAt"))
            .map(when)
            .unwrap_or_default();
    };
    let ago = steps::now() - at;
    if !a["problem"].is_null() {
        return format!("From {}", when(at));
    }
    match ago / 60_000 {
        ..=0 => "Updated just now".into(),
        _ => format!("Updated {} ago", tasks::ago(ago)),
    }
}
/// What it shows isn't today's, or isn't the newest: said over the page, with what to do.
fn band(words: &str, acts: El) -> El {
    line()
        .key("artifact-band")
        .w_full()
        .min_h(46.)
        .pl(16.)
        .pr(10.)
        .gap(10.)
        .child(el().w_full().h(0.5).absolute(0., 0.).fill(veil(0.08)))
        .child(
            text(words.to_owned())
                .font(TextStyle::new(13., 460.).lh(18.))
                .color(ink(WHITE))
                .w(0.)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .max_lines(2),
        )
        .child(acts)
}
pub(super) fn pane(s: &State, width: f32) -> Option<El> {
    let d = s.artifacts.desk.as_ref()?;
    let a = s.artifact(&d.id);
    let id = d.id.clone();
    let of = find_version(a, d.version);
    let said = if d.earlier {
        steps::millis(field(of, "at")).map(when).unwrap_or_default()
    } else {
        read_at(a)
    };
    let dead = !d.failed.is_empty() || broken(a) && !d.earlier;
    let stage = s.staged();
    // The window's own buttons sit over it when nothing else is on the left.
    let clear = d.full || stage && s.prefs.layout == Layout::Right;
    let mut head = line()
        .w_full()
        .h(if d.full { 52. } else { HEAD })
        .pl(if clear {
            108.
        } else if stage {
            7.
        } else {
            14.
        })
        .pr(9.)
        .gap(9.)
        .window_drag()
        .children(stage.then(|| tool("artifact-out", "Back", &BACK, false, State::leave_stage)))
        .child(badge(22.))
        .child(label(name(a), 14., 560., WHITE).shrink().min_w(0.))
        .child(if rows(&a["versions"]).len() > 1 {
            let open = d.sheet == Sheet::Versions;
            button(
                line()
                    .h(26.)
                    .pl(8.)
                    .pr(5.)
                    .gap(4.)
                    .child(label(said, 12.5, 440., MUTED).shrink().min_w(0.))
                    .child(icon(&DOWN, 10.).color(ink(DIM))),
                "artifact-time",
                "Earlier versions",
                open,
            )
            .radius(8.)
            .shrink()
            .min_w(0.)
            .help("Earlier versions")
            .on_press(|s: &mut State| s.list_versions())
        } else {
            label(said, 12.5, 440., DIM).shrink().min_w(0.)
        })
        .child(space());
    let work: Vec<&Value> = (s.changes_of(&d.id).into_iter())
        .filter(|c| under_way(c) && !d.earlier)
        .collect();
    let busy = !work.is_empty();
    if let Some(first) = work.first() {
        let words = match work.len() {
            1 => s.change_says(first, field(first, "state")),
            n => format!("{n} changes at once"),
        };
        head =
            head.child(
                line()
                    .key("artifact-work")
                    .role("status")
                    .label(words.clone())
                    .h(28.)
                    .gap(3.)
                    .children(work.iter().take(5).map(|c| {
                        crate::avatar::feeling(&s.helper(c), 1.2, crate::mood::Mood::Write)
                    }))
                    .child(el().size(4., 1.))
                    .child(steps::shimmer(&words)),
            )
    }
    let run = field(a, "runId").to_owned();
    if !busy && s.page == Page::Artifacts && !find(&s.runs, &run).is_null() {
        let lead = s.lead(&run);
        let agent = field(lead, "id").to_owned();
        head = head.child(
            button(
                line()
                    .h(28.)
                    .px(8.)
                    .gap(7.)
                    .child(super::face(s, lead, 1.1))
                    .child(label(title(find(&s.runs, &run)), 12.5, 470., MUTED).max_w(170.)),
                "artifact-thread",
                "Open its thread",
                false,
            )
            .radius(8.)
            .help("Open its thread")
            .on_press(move |s: &mut State| s.attend(&run, &agent)),
        )
    }
    let talks = super::share::talk_button(s, d);
    let mut sharing = super::share::heads(s, d, width);
    // Whoever looks at it, before what can be done with it.
    if sharing.len() > 1 {
        head = head.child(sharing.remove(0))
    }
    if !dead && !d.earlier {
        let on = d.pointing;
        head = head.child(
            button(
                line()
                    .h(28.)
                    .px(9.)
                    .gap(6.)
                    .child(icon(&POINTER, 13.).color(ink(if on { 0xc6d1ff } else { MUTED })))
                    .child(label(
                        "Change",
                        12.5,
                        520.,
                        if on { 0xc6d1ff } else { WHITE },
                    )),
                "artifact-change",
                "Change",
                on,
            )
            .radius(8.)
            .fill(ink(0xa9baff).alpha(if on { 0.2 } else { 0. }))
            .help("Press what you want to change")
            .on_press(move |s: &mut State| s.point(!on)),
        );
    }
    head = head.children(talks).children(sharing);
    if !d.earlier {
        head = head.child(
            tool("artifact-refresh", "Refresh", &AGAIN, false, |s| {
                s.refresh_artifact()
            })
            .disabled(d.url.is_none() && d.failed.is_empty()),
        )
    }
    head = head
        .child(tool(
            "artifact-size",
            match (d.full, s.page == Page::Artifacts) {
                (false, _) => "Full screen",
                (true, true) => "Show the sidebar",
                (true, false) => "Beside the thread",
            },
            if d.full { &COLLAPSE } else { &EXPAND },
            false,
            State::size_artifact,
        ))
        .child(tool(
            "artifact-more",
            "Artifact options",
            &MORE,
            matches!(d.sheet, Sheet::Menu | Sheet::Uses),
            |s| {
                if let Some(d) = &mut s.artifacts.desk {
                    d.sheet = if d.sheet == Sheet::None {
                        Sheet::Menu
                    } else {
                        Sheet::None
                    }
                }
            },
        ))
        .children((!stage).then(|| {
            tool(
                "artifact-close",
                "Close",
                &CLOSE,
                false,
                State::close_artifact,
            )
        }));
    let round = if d.full { 0. } else { 11. };
    let mut out = col()
        .key("artifact-pane")
        .role("group")
        .label(name(a).to_owned())
        .w(width)
        .h_full()
        .radius(round)
        .continuous_corners()
        .clip_rounded(round)
        .child(head);
    if d.earlier {
        let note = version_name(of);
        let at = steps::millis(field(of, "at")).map(when).unwrap_or_default();
        let words = format!("{note} · {at}");
        let (back, n, new) = (id.clone(), d.version, id.clone());
        out = out.child(band(
            &words,
            line()
                .gap(8.)
                .child(act("artifact-back".into(), "Use this one", true).on_press(
                    move |s: &mut State| {
                        if let Some(d) = &mut s.artifacts.desk {
                            d.earlier = false
                        }
                        // Until it is read again, this one is the newest there is.
                        if let Some(a) = s.artifacts.all.iter_mut().find(|a| field(a, "id") == back)
                        {
                            a["version"] = json!(n)
                        }
                        s.patch_artifact(&back, json!({"version":n}))
                    },
                ))
                .child(
                    act("artifact-newest".into(), "Back to now", false).on_press(
                        move |s: &mut State| {
                            let n = number(&s.artifact(&new)["version"]);
                            s.show_version(&new, n, false)
                        },
                    ),
                ),
        ))
    } else if signed_out(a) {
        out = out.child(sign_in(s, a))
    } else if !a["problem"].is_null() && !dead {
        let (why, next) = trouble(s, a);
        out = out.child(band(&why, next))
    }
    if let Some((words, acts)) = super::share::band(s, d) {
        out = out.child(band(&words, acts))
    }
    if let Some(ask) = d.leaving.as_deref().and_then(whither) {
        let answer = |go: bool| {
            move |s: &mut State| {
                let desk = s.artifacts.desk.as_mut();
                if let Some(url) = desk.and_then(|d| d.leaving.take()).filter(|_| go) {
                    s.artifacts.out.push(url)
                }
            }
        };
        out = out.child(band(
            &ask,
            line()
                .gap(8.)
                .child(act("artifact-stay".into(), "Not now", false).on_press(answer(false)))
                .child(act("artifact-leave".into(), "Open", true).on_press(answer(true))),
        ))
    }
    if dead {
        return Some(out.child(stopped(s, a, d)));
    }
    Some(
        out.child(
            el().key("artifact-page")
                .w_full()
                .grow(1.)
                .min_h(0.)
                .fill(ink(0xffffff))
                // What it looked like last, for while a menu or a dialog covers it: the page itself is hidden then.
                .child(match &d.still {
                    Some(p) => {
                        let still = el()
                            .key("artifact-still")
                            .absolute(0., 0.)
                            .w_full()
                            .h_full()
                            .pixels_fit(p, rune::SurfaceFit::Fill)
                            .surface_anchor(rune::Align::Start, rune::Align::Start);
                        // From the library, its card grows into it, and it goes back there.
                        if s.page == Page::Artifacts {
                            still.matched(format!("artifact-{}", d.id))
                        } else {
                            still
                        }
                    }
                    None => el(),
                })
                .child(el().absolute(0., 0.).w_full().h_full().native_view(&d.slot)),
        )
        // A page is a window of its own: nothing of ours can lie over it, so this is under it.
        .children(super::library::bar(s)),
    )
}
fn find_version(a: &Value, n: u64) -> &Value {
    static NONE: Value = Value::Null;
    rows(&a["versions"])
        .iter()
        .find(|v| number(&v["n"]) == n)
        .unwrap_or(&NONE)
}
/// A saved key it reads with that doesn't work or isn't allowed any more: there is nothing to sign in to.
pub(super) fn key_out<'a>(s: &State, a: &'a Value) -> Option<&'a Value> {
    let used = || rows(&a["uses"]).iter().filter(|u| u["on"] == true);
    let service = |u: &&Value| !s.connection(field(u, "id")).is_null();
    if !signed_out(a)
        || used().any(|u| service(&u) && field(s.connection(field(u, "id")), "state") != "on")
    {
        return None;
    }
    used().find(|u| !service(u))
}
fn sign_in(s: &State, a: &Value) -> El {
    if key_out(s, a).is_some() {
        return band(
            field(&a["problem"], "message"),
            act("artifact-keys".into(), "Open Keys", true).on_press(|s: &mut State| {
                s.section(section::KEYS);
                s.go(Page::Settings)
            }),
        );
    }
    let used = rows(&a["uses"])
        .iter()
        .find(|u| u["on"] == true && field(s.connection(field(u, "id")), "state") != "on");
    let used = used.or(rows(&a["uses"]).first());
    let (to, called) = used.map_or(("", "the service"), |u| (field(u, "id"), field(u, "name")));
    let c = s.connection(to);
    let to = to.to_owned();
    let going = s.artifacts.going.contains(&to);
    if field(c, "state") == "waiting" {
        return band(
            "Finish signing in on the page that opened.",
            act("artifact-cancel".into(), "Cancel", false)
                .on_press(move |s: &mut State| s.connect(&to, "cancel")),
        );
    }
    let words = s
        .artifacts
        .wrong
        .get(&to)
        .cloned()
        .or(Some(field(c, "error").to_owned()).filter(|e| !e.is_empty()))
        .unwrap_or(format!("Sign in to {called} to see what’s new"));
    band(
        &words,
        act("artifact-signin".into(), "Sign in", true)
            .disabled(going || !s.online)
            .on_press(move |s: &mut State| s.connect(&to, "connect")),
    )
}
/// A service that doesn't answer is nobody's to mend: wait, and read it again.
fn away(a: &Value) -> bool {
    field(&a["problem"], "code") == "away"
}
fn not_answering(a: &Value) -> String {
    let used = rows(&a["uses"]).iter().find(|u| u["on"] == true);
    let who = used.map_or("What it reads", |u| field(u, "name"));
    format!("{who} isn’t answering right now.")
}
/// The service a person turned off for it.
fn turned_off(a: &Value) -> Option<&Value> {
    rows(&a["uses"]).iter().find(|u| u["on"] == false)
}
/// What went wrong with what it shows, and the way on: whoever can do something about it gets the button.
fn trouble(s: &State, a: &Value) -> (String, El) {
    let id = field(a, "id").to_owned();
    if let Some(u) = turned_off(a) {
        let (what, to) = (field(u, "id").to_owned(), id);
        let on = act("artifact-turn-on".into(), "Turn on", true).on_press(move |s: &mut State| {
            let off: Vec<Value> = rows(&s.artifact(&to)["uses"])
                .iter()
                .filter(|u| u["on"] == false && field(u, "id") != what)
                .map(|u| u["id"].clone())
                .collect();
            s.patch_artifact(&to, json!({"off":off}));
            s.refresh_artifact_later()
        });
        return (format!("{} is turned off here.", field(u, "name")), on);
    }
    if away(a) {
        return (not_answering(a), again());
    }
    (field(&a["problem"], "message").to_owned(), fix(s, &id))
}
fn again() -> El {
    act("artifact-again".into(), "Try again", true).on_press(|s: &mut State| s.refresh_artifact())
}
fn fix(s: &State, id: &str) -> El {
    let id = id.to_owned();
    act("artifact-fix".into(), "Fix it", true)
        .disabled(s.busy || !s.online)
        .on_press(move |s: &mut State| s.fix_artifact(&id))
}
/// It has nothing to show: what happened, and the two ways on.
fn stopped(s: &State, a: &Value, d: &Desk) -> El {
    let why = if d.failed.is_empty() {
        field(&a["problem"], "message")
    } else {
        &d.failed
    };
    let waits = d.failed.is_empty() && (away(a) || turned_off(a).is_some());
    let (reason, next) = trouble(s, a);
    let why = if waits { &reason } else { why };
    let mut acts = line()
        .gap(8.)
        .child(if waits { next } else { fix(s, &d.id) });
    let before = rows(&a["versions"])
        .iter()
        .map(|v| number(&v["n"]))
        .find(|n| *n < d.version);
    if let Some(n) = before {
        let id = d.id.clone();
        acts = acts.child(
            act("artifact-before".into(), "Open the one before", false)
                .on_press(move |s: &mut State| s.show_version(&id, n, true)),
        )
    }
    let maker = find(s.crew(field(a, "runId")), field(a, "agentId"));
    col()
        .key("artifact-stopped")
        .w_full()
        .grow(1.)
        .center()
        .gap(7.)
        .px(30.)
        .children((!maker.is_null()).then(|| row().pb(6.).child(face(s, maker, 2.))))
        .child(label(
            if waits {
                format!("{} has nothing to show yet", name(a))
            } else {
                format!("{} stopped working", name(a))
            },
            15.,
            580.,
            WHITE,
        ))
        .child(
            text(why.to_owned())
                .font(TextStyle::new(13., 430.).lh(19.))
                .color(ink(MUTED))
                .max_w(380.)
                .wrap()
                .max_lines(4),
        )
        .child(row().pt(8.).child(acts))
}
impl State {
    fn refresh_artifact(&mut self) {
        let Some(d) = &mut self.artifacts.desk else {
            return;
        };
        // Its address may have closed while nobody used it.
        let (id, n, earlier) = (d.id.clone(), d.version, d.earlier);
        self.show_version(&id, n, earlier)
    }
    /// Its versions, each as a picture.
    pub(super) fn list_versions(&mut self) {
        if let Some(d) = &mut self.artifacts.desk {
            d.sheet = Sheet::Versions;
            self.load_shots()
        }
    }
    /// Ask whoever made it to mend it, in the words of what went wrong.
    fn fix_artifact(&mut self, id: &str) {
        let a = self.artifact(id).clone();
        let failed = self.artifacts.desk.as_ref().map(|d| d.failed.clone());
        let why = failed
            .filter(|f| !f.is_empty())
            .unwrap_or_else(|| field(&a["problem"], "message").to_owned());
        let Some((run, _)) = self.change_place() else {
            self.error = "Its thread is gone. Ask for it again in a new one.".into();
            return;
        };
        // What went wrong is in its own words, which are not the person's.
        let why = why.replace(['“', '”'], "'");
        let words = format!(
            "“{}” ({id}) stopped working. Please fix it. It says: “{}”",
            name(&a),
            why.trim()
        );
        self.ask_lead(&run, &words)
    }
}

/// What can be done with it, under its button.
pub(super) fn menu(s: &State, cx: &Cx<State>) -> Option<El> {
    let d = s
        .artifacts
        .desk
        .as_ref()
        .filter(|d| d.sheet != Sheet::None)?;
    if d.sheet == Sheet::Share {
        return Some(super::share::panel(s, cx, d));
    }
    let a = s.artifact(&d.id);
    let id = d.id.clone();
    let wide = if d.sheet == Sheet::Menu { 250. } else { 330. };
    let mut out = dropdown(
        cx,
        "artifact-options",
        if d.sheet == Sheet::Versions {
            "artifact-time"
        } else {
            "artifact-more"
        },
        wide,
        d.sheet != Sheet::Versions,
        false,
        230.,
    )
    .role("menu")
    .label("Artifact actions")
    .modal(true, |s: &mut State| {
        s.sure = None;
        if let Some(d) = &mut s.artifacts.desk {
            d.sheet = Sheet::None
        }
    });
    let entry = |key: &str, art: &'static Icon, name: &str, more: &str, tone: u32| {
        button(
            line()
                .w_full()
                .h(32.)
                .px(8.)
                .gap(10.)
                .child(icon(art, 14.).color(ink(if tone == WHITE { MUTED } else { tone })))
                .child(label(name, 12.5, 470., tone).grow(1.))
                .child(label(more, 12., 440., DIM)),
            format!("artifact-{key}"),
            name,
            false,
        )
        .w_full()
        .role("menuitem")
        .radius(6.)
    };
    let sheet = |to: Sheet| {
        move |s: &mut State| {
            if let Some(d) = &mut s.artifacts.desk {
                d.sheet = to
            }
        }
    };
    match d.sheet {
        Sheet::Versions => {
            // The one in use first, then the newest.
            let now = number(&a["version"]);
            let mut all: Vec<&Value> = rows(&a["versions"]).iter().collect();
            all.sort_by_key(|v| number(&v["n"]) != now);
            let mut list = col()
                .key("artifact-version-list")
                .w_full()
                .shrink()
                .min_h(0.)
                .scroll(rune::ScrollSpec::default());
            for v in all {
                let n = number(&v["n"]);
                let (note, to) = (version_name(v), id.clone());
                let at = if n == now {
                    "Now".into()
                } else {
                    steps::millis(field(v, "at")).map(when).unwrap_or_default()
                };
                let shot = row()
                    .size(86., 54.)
                    .radius(7.)
                    .clip_rounded(7.)
                    .border(0.5, veil(0.2));
                let shot = match s.pictures.get(&picture(&id, n)) {
                    Some(viewer::Picture::Ready(p)) => shot
                        .fill(ink(0xffffff))
                        .pixels_fit(p, rune::SurfaceFit::Fill)
                        .surface_anchor(rune::Align::Start, rune::Align::Start),
                    _ => shot.fill(veil(0.06)),
                };
                list = list.child(
                    button(
                        line().w_full().padding(7.).gap(12.).child(shot).child(
                            col()
                                .grow(1.)
                                .shrink()
                                .min_w(0.)
                                .gap(2.)
                                .child(label(note, 13., 500., WHITE))
                                .child(label(at, 12., 440., DIM)),
                        ),
                        format!("artifact-version-{n}"),
                        note,
                        n == d.version,
                    )
                    .w_full()
                    .role("menuitem")
                    .radius(9.)
                    .on_press(move |s: &mut State| s.show_version(&to, n, n != now)),
                )
            }
            out = out.child(list)
        }
        Sheet::Uses => {
            for u in rows(&a["uses"]) {
                let on = u["on"] == true;
                // One that is no connection is a key the person saved.
                let key = s.connection(field(u, "id")).is_null();
                let to = id.clone();
                // Every service that is off once this one is switched.
                let off: Vec<String> = rows(&a["uses"])
                    .iter()
                    .filter(|x| (x["on"] == true) == (x["id"] == u["id"] && on))
                    .map(|x| field(x, "id").to_owned())
                    .collect();
                out = out.child(
                    line()
                        .w_full()
                        .padding(8.)
                        .gap(11.)
                        .child(if key {
                            vault::tile(field(u, "name"), 28.)
                        } else {
                            service(field(u, "id"), 28.)
                        })
                        .child(
                            col()
                                .grow(1.)
                                .shrink()
                                .min_w(0.)
                                .child(label(field(u, "name"), 12.5, 540., WHITE))
                                .child(label(
                                    if on && key {
                                        "Reads it, with your key"
                                    } else if on {
                                        "Reads it, as you"
                                    } else {
                                        "Can’t read it"
                                    },
                                    12.,
                                    430.,
                                    MUTED,
                                )),
                        )
                        .child(
                            act(
                                format!("artifact-use-{}", field(u, "id")),
                                if on { "Turn off" } else { "Turn on" },
                                false,
                            )
                            .on_press(move |s: &mut State| {
                                s.patch_artifact(&to, json!({"off":off}));
                                s.refresh_artifact_later()
                            }),
                        ),
                )
            }
            let keeps = number(&a["keeps"]);
            if keeps > 0 {
                let key = format!("artifact-clear-{id}");
                let sure = s.sure.as_deref() == Some(&key);
                let to = id.clone();
                out = out.child(
                    line()
                        .w_full()
                        .padding(8.)
                        .gap(11.)
                        .child(badge(28.))
                        .child(
                            col()
                                .grow(1.)
                                .shrink()
                                .min_w(0.)
                                .child(label("What it remembers", 12.5, 540., WHITE))
                                .child(label(
                                    if sure {
                                        "This can’t be undone"
                                    } else {
                                        "Kept on this Mac"
                                    },
                                    12.,
                                    430.,
                                    if sure { AMBER } else { MUTED },
                                )),
                        )
                        .child(
                            act(
                                "artifact-clear".into(),
                                if sure { "Clear it" } else { "Clear…" },
                                false,
                            )
                            .on_press(move |s: &mut State| {
                                if sure {
                                    s.patch_artifact(&to, json!({"clear":true}));
                                    s.refresh_artifact_later()
                                } else {
                                    s.sure = Some(key.clone())
                                }
                            }),
                        ),
                )
            }
            if rows(&a["uses"]).is_empty() && keeps == 0 {
                out = out.child(line().h(34.).px(9.).child(label(
                    "Nothing. It’s only a page.",
                    12.5,
                    460.,
                    MUTED,
                )))
            }
        }
        _ => {
            let (outside, bin) = (id.clone(), id.clone());
            let n = d.version;
            let count = rows(&a["versions"]).len();
            let uses: Vec<&str> = rows(&a["uses"])
                .iter()
                .filter(|u| u["on"] == true)
                .map(|u| field(u, "name"))
                .collect();
            let app = field(a, "kind") == "app";
            out = out
                .child(
                    entry("outside", &OUTSIDE, "Open in browser", "", WHITE).on_press(
                        move |s: &mut State| {
                            s.ask_open(&outside, n, Why::Outside);
                            sheet(Sheet::None)(s)
                        },
                    ),
                )
                .child(
                    entry("save", &SAVE, "Save as a file", "", WHITE)
                        .disabled(d.page.is_none())
                        .on_press(move |s: &mut State| {
                            if let Some(d) = &mut s.artifacts.desk {
                                d.sheet = Sheet::None;
                                d.saving = true;
                                if let Some(p) = &d.page {
                                    p.file(!app)
                                }
                            }
                        }),
                );
            if count > 1 {
                out = out.child(
                    entry(
                        "versions",
                        &steps::CLOCK,
                        "Earlier versions",
                        &(count - 1).to_string(),
                        WHITE,
                    )
                    .on_press(State::list_versions),
                )
            }
            out = out
                .child(
                    entry("uses", &PLUG, "What it can use", &uses.join(", "), WHITE)
                        .on_press(sheet(Sheet::Uses)),
                )
                .child(el().w_full().h(0.5).my(5.).fill(veil(0.1)))
                .child(
                    entry("delete", &BIN, "Delete", "", tasks::RED)
                        .on_press(move |s: &mut State| s.delete_artifact(&bin)),
                )
        }
    }
    Some(out)
}
impl State {
    /// Once the daemon has the change, the page is read again.
    fn refresh_artifact_later(&mut self) {
        if let Some(d) = &mut self.artifacts.desk {
            d.sheet = Sheet::None
        }
        self.artifacts.reread = true
    }
}

/// Its row in the sidebar, above the project's threads.
pub(super) fn entry(s: &State, a: &Value) -> El {
    let id = field(a, "id").to_owned();
    let on = s.artifacts.desk.as_ref().is_some_and(|d| d.id == id);
    button(
        line()
            .w_full()
            .h(30.)
            .gap(9.)
            .px(7.)
            .child(row().size(20., 20.).center().child(badge(17.)))
            .child(
                label(name(a), 13., 480., if on { WHITE } else { MUTED })
                    .grow(1.)
                    .shrink()
                    .min_w(0.),
            ),
        format!("artifact-row-{id}"),
        name(a),
        on,
    )
    .help(name(a).to_owned())
    .on_press(move |s: &mut State| s.visit_artifact(&id))
}
