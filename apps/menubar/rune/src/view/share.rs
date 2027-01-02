//! Sharing a page with people by email, from the person's own Cloudflare: its panel, the cards an agent asks with, and
//! what people write back. Their words are shown as text and go to an agent only when the person says so.
use super::artifact::{Call, Desk, Sheet, act, badge, below, name, number, spoke};
use super::branch_menu::CHECK;
use super::conversation::Turn;
use super::*;
use serde_json::json;
use std::collections::{HashMap, HashSet};

glyph!(
    CHAIN,
    "M10 14a4 4 0 0 0 5.800 0l3-3a4 4 0 0 0-5.800-5.800l-1 1M14 10a4 4 0 0 0-5.800 0l-3 3a4 4 0 0 0 5.800 5.800l1-1"
);
glyph!(
    MOON,
    "M19.500 14.300A8 8 0 0 1 9.700 4.500a8 8 0 1 0 9.800 9.800Z"
);
glyph!(
    TALK,
    "M7 5h10a2.500 2.500 0 0 1 2.500 2.500v6a2.500 2.500 0 0 1-2.500 2.500h-5L8 19.500V16H7a2.500 2.500 0 0 1-2.500-2.500v-6A2.500 2.500 0 0 1 7 5Z"
);
const GREY: u32 = 0x38383a;
const WIDE: f32 = 360.;
const INNER: f32 = WIDE - 28.;

/// What a person is setting for a page and hasn't sent.
#[derive(Default)]
pub struct Form {
    pub email: TextEdit,
    access: Option<&'static str>,
    updates: Option<&'static str>,
}
/// What goes on once Cloudflare is ready.
#[derive(Clone, PartialEq, Debug)]
pub enum Want {
    Page(String),
    Ask(String),
    /// Nothing more: it was connected again in Settings.
    Settings,
}
#[derive(Default)]
pub struct Sharing {
    pub all: Vec<Value>,
    pub asks: Vec<Value>,
    pub talks: Vec<Value>,
    pub hosts: Vec<Value>,
    pub key_asks: Vec<Value>,
    pub forms: HashMap<String, Form>,
    pub want: Option<Want>,
    /// The page that makes the key was opened: it is pasted next.
    pub pasting: bool,
    /// The key it has doesn't work any more.
    again: bool,
    pub key: TextEdit,
    /// Answers to what people wrote, while they are typed in the library; and those on their way, with whether the
    /// open page is where they were written.
    pub replies: HashMap<String, TextEdit>,
    sent: HashMap<String, (String, bool)>,
    /// How much of a conversation the person has read, of those they had before them.
    read: HashMap<String, usize>,
    going: HashSet<String>,
    pub wrong: HashMap<String, String>,
    /// Its link is copied once it is up.
    copy: Option<String>,
    /// Who may do what in an app: the list is open for it, or one thing in that list.
    pub limits: Option<(String, Option<String>)>,
    /// What people wanted that was let happen and didn't work, by the page.
    pub undone: HashMap<String, String>,
}

/// Words somebody else wrote, as plain text: nothing in them moves what is around them.
pub(super) fn plain(s: &str) -> String {
    let odd = |c: char| {
        c.is_control()
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
    };
    let s: String = s
        .chars()
        .map(|c| if odd(c) { ' ' } else { c })
        .take(2000)
        .collect();
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}
/// Somebody as one calls them: the start of their address.
pub(crate) fn first(email: &str) -> String {
    let start = email.split('@').next().unwrap_or("");
    let start = start
        .split(['.', '_', '-', '+'])
        .find(|w| !w.is_empty())
        .unwrap_or(email);
    let mut all = start.chars().take(24);
    all.next()
        .map(|c| c.to_uppercase().chain(all).collect())
        .unwrap_or_else(|| "Somebody".into())
}
pub(crate) fn tone(who: &str) -> u32 {
    const ALL: [u32; 6] = [0x7a6a2f, 0x3b6fb0, 0x55708a, 0x3f7f6b, 0xa84f6e, 0x8a5bb5];
    let sum: usize = who.to_lowercase().bytes().map(usize::from).sum();
    ALL[sum % ALL.len()]
}
pub(crate) fn initial(email: &str) -> String {
    first(email).chars().take(1).collect()
}
fn round(letter: String, tone: u32, size: f32) -> El {
    row()
        .size(size, size)
        .center()
        .shrink_by(0.)
        .radius(size / 2.)
        .fill(ink(tone))
        .child(label(letter, size * 0.43, 620., WHITE))
        .a11y_hidden()
}
pub(super) fn person(email: &str, size: f32) -> El {
    round(initial(email), tone(email), size)
}
/// "Ana", "Ana and Leo", "Ana, Leo and 2 others".
fn names(all: &[&str]) -> String {
    match all {
        [] => "Nobody".into(),
        [one] => first(one),
        [a, b] => format!("{} and {}", first(a), first(b)),
        [a, b, c] => format!("{}, {} and {}", first(a), first(b), first(c)),
        [a, b, more @ ..] => format!("{}, {} and {} others", first(a), first(b), more.len()),
    }
}
/// The addresses in what was typed. None: something in it isn't one, or there is nothing.
pub fn addresses(typed: &str) -> Option<Vec<String>> {
    let mut out: Vec<String> = vec![];
    for w in typed.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';')) {
        let w = w.to_lowercase();
        if w.is_empty() || out.contains(&w) {
            continue;
        }
        let (name, site) = w.split_once('@')?;
        let end = site.rsplit_once('.')?;
        let odd = |c: char| !(c.is_ascii_alphanumeric() || "._+-'@".contains(c));
        if name.is_empty()
            || end.0.is_empty()
            || end.1.len() < 2
            || site.contains('@')
            || w.contains(odd)
        {
            return None;
        }
        out.push(w)
    }
    (!out.is_empty()).then_some(out)
}
fn opened(p: &Value) -> String {
    if p["here"] == true {
        return "Looking at it now".into();
    }
    let Some(at) = steps::millis(field(p, "openedAt")) else {
        return "Not opened yet".into();
    };
    let ago = match (steps::now() - at).max(0) / 60_000 {
        0 => "just now".into(),
        1 => "a minute ago".into(),
        n @ 2..=59 => format!("{n} minutes ago"),
        60..=119 => "an hour ago".into(),
        n @ 120..=1439 => format!("{} hours ago", n / 60),
        1440..=2879 => "yesterday".into(),
        n => format!("{} days ago", n / 1440),
    };
    format!("Opened it {ago}")
}
/// What a service is about, in a word for whoever hasn't seen it.
fn shows_of(held: &Value) -> &str {
    match field(held, "id") {
        "stripe" => "payments",
        _ => field(held, "name"),
    }
}
pub(super) fn emails(share: &Value) -> Vec<&str> {
    rows(&share["people"])
        .iter()
        .map(|p| field(p, "email"))
        .collect()
}
pub(super) fn open_to_all(share: &Value) -> bool {
    field(share, "access") == "anyone"
}
/// Who a newer version is for, in a button.
fn whom(share: &Value) -> String {
    match emails(share)[..] {
        [one] if !open_to_all(share) => first(one),
        _ => "everyone".into(),
    }
}
/// What waits and who can't see it: "Ana can’t see payments yet".
pub(super) fn holds(s: &State, share: &Value) -> Option<(Value, String, String)> {
    let held = rows(&share["held"]).first()?;
    let all = emails(share);
    let who = match all[..] {
        [one] if !open_to_all(share) => first(one),
        _ => "They".into(),
    };
    let called = name(s.artifact(field(share, "artifactId")));
    if field(held, "id").ends_with(":change") {
        let to = field(held, "name").split(',').next().unwrap_or_default();
        return Some((
            json!({"id":held["id"],"name":to}),
            format!("{who} can’t change {to} yet"),
            format!("{called} now changes things there, as you"),
        ));
    }
    Some((
        held.clone(),
        format!("{who} can’t see {} yet", shows_of(held)),
        format!(
            "{called} now reads {} too",
            rows(&share["held"])
                .iter()
                .filter(|h| !field(h, "id").ends_with(":change"))
                .map(|h| field(h, "name"))
                .collect::<Vec<_>>()
                .join(" and ")
        ),
    ))
}

impl State {
    pub(crate) fn share(&self, id: &str) -> &Value {
        static NONE: Value = Value::Null;
        self.sharing
            .all
            .iter()
            .find(|s| field(s, "artifactId") == id)
            .unwrap_or(&NONE)
    }
    fn share_host(&self) -> &Value {
        self.sharing.hosts.first().unwrap_or(&Value::Null)
    }
    pub(super) fn take_sharing(&mut self, v: &Value) {
        let list = |k: &str| rows(&v[k]).to_vec();
        let h = &mut self.sharing;
        h.all = list("shares");
        h.asks = list("shareAsks");
        let mut talks = list("talks");
        // What is on its way isn't in what was read before it.
        for t in &mut talks {
            let here = find(&h.talks, field(t, "id"));
            if h.going.contains(&format!("talk/{}", field(t, "id")))
                && rows(&here["messages"]).len() > rows(&t["messages"]).len()
            {
                *t = here.clone()
            }
        }
        h.talks = talks;
        h.hosts = list("hosts");
        h.key_asks = list("keyAsks");
        let talks = &h.talks;
        h.replies
            .retain(|id, _| !matches!(field(find(talks, id), "state"), "" | "done" | "closed"));
    }
    /// Something about it moves without this window: it is read more often.
    pub(super) fn sharing_moves(&self) -> bool {
        let h = &self.sharing;
        h.all
            .iter()
            .any(|s| matches!(field(s, "state"), "starting" | "stopping"))
    }
    pub(super) fn sharing_shows(&self) -> bool {
        let desk = self.artifacts.desk.as_ref();
        !self.sharing.all.is_empty() && self.page == Page::Artifacts
            || desk.is_some_and(|d| !self.share(&d.id).is_null())
    }
    pub(super) fn share_send(
        &mut self,
        key: String,
        method: &'static str,
        path: String,
        body: Value,
    ) {
        if self.sharing.going.insert(key.clone()) {
            self.sharing.wrong.remove(&key);
            self.call(Call::Share(key), method, path, body)
        }
    }
    pub(super) fn busy_with(&self, key: &str) -> bool {
        self.sharing.going.contains(key)
    }
    pub(super) fn share_called(&mut self, key: String, result: Result<Value, String>) {
        self.sharing.going.remove(&key);
        let (kind, id) = key.split_once('/').unwrap_or((&key, ""));
        match result {
            Ok(v) => {
                self.sharing.wrong.remove(&key);
                match kind {
                    "host" => {
                        self.sharing.hosts = vec![v];
                        self.sharing.again = false;
                        if self.host_ready() {
                            self.sharing.pasting = false;
                            self.go_on()
                        }
                    }
                    "unhost" => self.sharing.hosts = vec![v],
                    "asked" => {
                        let of = field(&v["share"], "artifactId").to_owned();
                        match field(&v, "error") {
                            "" => self.sharing.undone.remove(&of),
                            m => self.sharing.undone.insert(of.clone(), plain(m)),
                        };
                        self.sharing.all.retain(|s| field(s, "artifactId") != of);
                        self.sharing.all.push(v["share"].clone())
                    }
                    "share" | "update" | "rules" => {
                        if kind == "share" {
                            self.sharing.forms.remove(id);
                            if self.sharing.want == Some(Want::Page(id.into())) {
                                self.sharing.want = None
                            }
                        }
                        self.sharing.all.retain(|s| field(s, "artifactId") != id);
                        self.sharing.all.push(v)
                    }
                    "stop" => {
                        self.sure = None;
                        self.sharing.forms.remove(id);
                        // It says it is stopping until it is gone.
                        if let Some(s) =
                            (self.sharing.all.iter_mut()).find(|s| field(s, "artifactId") == id)
                        {
                            s["state"] = json!("stopping")
                        }
                    }
                    // Allowed too late, it comes back as not allowed.
                    "key" => {
                        if let Some(a) =
                            (self.sharing.key_asks.iter_mut()).find(|a| field(a, "id") == id)
                        {
                            *a = v
                        }
                    }
                    "ask" if self.sharing.want == Some(Want::Ask(id.into())) => {
                        self.sharing.want = None
                    }
                    "talk" => {
                        self.sharing.sent.remove(id);
                        self.sharing.replies.remove(id);
                    }
                    _ => (),
                }
            }
            Err(m) => {
                if kind == "share" {
                    self.sharing.copy = None
                }
                if kind == "talk" {
                    // It was shown as said, and wasn't.
                    let t = (self.sharing.talks.iter_mut()).find(|t| field(t, "id") == id);
                    if let Some(all) = t.and_then(|t| t["messages"].as_array_mut()) {
                        all.retain(|m| m["here"] != true)
                    }
                    // What they wrote is there to send again.
                    match self.sharing.sent.remove(id) {
                        Some((want, true)) => {
                            let t = find(&self.sharing.talks, id);
                            let of = field(t, "artifactId").to_owned();
                            let part = artifact::part_of(t);
                            let draft = artifact::Draft {
                                part,
                                want,
                                after: None,
                                talk: Some(id.into()),
                            };
                            self.artifacts.drafts.entry(of).or_insert(draft);
                            self.error = m.clone()
                        }
                        Some(_) => (),
                        None => self.error = m.clone(),
                    }
                }
                self.sharing.wrong.insert(key, m);
            }
        }
        self.show_work();
        self.get(Query::Artifacts)
    }

    fn access_of(&self, id: &str) -> &str {
        let form = self.sharing.forms.get(id).and_then(|f| f.access);
        form.unwrap_or_else(|| match field(self.share(id), "access") {
            "" => "people",
            now => now,
        })
    }
    /// Can Cloudflare have a page: connected, and with its sign-in on?
    fn host_ready(&self) -> bool {
        !self.sharing.again && matches!(field(self.share_host(), "state"), "on" | "")
    }
    /// Does this wait for Cloudflare?
    fn step_for(&self, want: &Want) -> bool {
        self.sharing.want.as_ref() == Some(want) && !self.host_ready()
    }
    fn go_on(&mut self) {
        match self.sharing.want.clone() {
            Some(Want::Page(id)) => self.mend_share(&id),
            Some(Want::Ask(id)) => self.decide_share(&id, true),
            Some(Want::Settings) => self.sharing.want = None,
            None => (),
        }
    }
    /// Who it will be shared with: those who have it, and those typed.
    fn guests(&self, id: &str) -> Option<Vec<String>> {
        let mut all: Vec<String> = emails(self.share(id)).into_iter().map(Into::into).collect();
        let typed = self
            .sharing
            .forms
            .get(id)
            .map_or("", |f| f.email.text.trim());
        if !typed.is_empty() {
            for e in addresses(typed)? {
                if !all.contains(&e) {
                    all.push(e)
                }
            }
        }
        Some(all)
    }
    /// Is there something to share that isn't yet?
    fn can_share(&self, id: &str) -> bool {
        let share = self.share(id);
        let form = self.sharing.forms.get(id);
        let staged = form.is_some_and(|f| f.access.is_some());
        let typed = form.is_some_and(|f| !f.email.text.trim().is_empty());
        if self.access_of(id) == "anyone" {
            return share.is_null() || staged;
        }
        (typed || staged) && self.guests(id).is_some_and(|g| !g.is_empty())
    }
    pub(crate) fn share_page(&mut self, id: &str) {
        if !self.can_share(id) || !self.online {
            return;
        }
        self.sharing.want = Some(Want::Page(id.into()));
        if self.host_ready() {
            self.put_share(id)
        }
    }
    fn put_share(&mut self, id: &str) {
        let access = self.access_of(id).to_owned();
        let mut body = json!({"access":access});
        if access == "people" {
            // A retry sends those there are, whatever is half typed.
            let had = || emails(self.share(id)).into_iter().map(Into::into).collect();
            body["people"] = json!(self.guests(id).unwrap_or_else(had))
        }
        if let Some(u) = self.sharing.forms.get(id).and_then(|f| f.updates) {
            body["updates"] = json!(u)
        }
        if self.share(id).is_null() {
            self.sharing.copy = Some(id.into())
        }
        self.patch_share(id, body)
    }
    /// Try again what it was at.
    fn mend_share(&mut self, id: &str) {
        if field(self.share(id), "state") == "stopping" {
            self.sharing.want = None;
            self.unshare(id)
        } else {
            self.put_share(id)
        }
    }
    fn patch_share(&mut self, id: &str, body: Value) {
        let path = format!("artifacts/{}/share", seg(id));
        self.share_send(format!("share/{id}"), "PUT", path, body)
    }
    fn unshare(&mut self, id: &str) {
        let path = format!("artifacts/{}/share", seg(id));
        self.share_send(format!("stop/{id}"), "DELETE", path, Value::Null)
    }
    fn update_share(&mut self, id: &str, show: Option<bool>) {
        // A yes is to the services it named, not to one that came since.
        let held: Vec<_> = rows(&self.share(id)["held"])
            .iter()
            .map(|h| h["id"].clone())
            .collect();
        let body = show.map_or(json!({}), |s| json!({"show":s,"held":held}));
        let path = format!("artifacts/{}/share/update", seg(id));
        self.share_send(format!("update/{id}"), "POST", path, body)
    }
    /// The key goes once, and is forgotten here whatever comes of it.
    fn connect_host(&mut self) {
        let key = self.sharing.key.text.trim().to_owned();
        if key.len() < 10 {
            return;
        }
        self.sharing.key = TextEdit::default();
        self.share_send(
            "host".into(),
            "POST",
            "share-hosts/cloudflare".into(),
            json!({"key":key}),
        )
    }
    fn check_host(&mut self) {
        self.share_send(
            "host".into(),
            "POST",
            "share-hosts/cloudflare".into(),
            json!({"check":true}),
        )
    }
    pub(super) fn disconnect_host(&mut self) {
        self.share_send(
            "unhost".into(),
            "DELETE",
            "share-hosts/cloudflare".into(),
            Value::Null,
        )
    }
    /// Its steps, in Settings.
    pub(super) fn mend_host(&mut self) {
        self.sharing.want = Some(Want::Settings);
        self.sharing.pasting = false;
        self.sharing.wrong.remove("host");
        self.sharing.wrong.remove("unhost");
    }
    fn open_host(&mut self, at: &str) {
        let url = field(self.share_host(), at).to_owned();
        if url.starts_with("https://") {
            self.artifacts.out.push(url)
        }
    }
    pub(super) fn decide_share(&mut self, ask: &str, allow: bool) {
        if allow {
            self.sharing.want = Some(Want::Ask(ask.into()));
            if !self.host_ready() {
                return;
            }
        }
        let path = format!("share-asks/{}", seg(ask));
        self.share_send(format!("ask/{ask}"), "POST", path, json!({"allow":allow}))
    }
    fn decide_page_key(&mut self, ask: &str, allow: bool) {
        let path = format!("artifact-key-asks/{}", seg(ask));
        self.share_send(format!("key/{ask}"), "POST", path, json!({"allow":allow}))
    }

    fn talk_send(&mut self, id: &str, state: &str, said: Option<&str>, mut body: Value) {
        let Some(t) = (self.sharing.talks.iter_mut()).find(|t| field(t, "id") == id) else {
            return;
        };
        let of = field(t, "artifactId").to_owned();
        if self.sharing.going.contains(&format!("talk/{id}")) {
            return;
        }
        // An answer is to what was read here: with more since, it is refused.
        let n = rows(&t["messages"]).len();
        body["seen"] = json!(n);
        self.sharing.read.insert(id.into(), n);
        // It says so at once; the next reading confirms it.
        if !state.is_empty() {
            t["state"] = json!(state);
        }
        if let (Some(words), Some(all)) = (said, t["messages"].as_array_mut()) {
            let me = (all.iter().rfind(|m| field(m, "from") == "owner"))
                .map_or("You", |m| field(m, "name"))
                .to_owned();
            all.push(json!({"from":"owner","name":me,"text":words,"at":"","here":true}))
        }
        let path = format!("artifacts/{}/talks/{}", seg(&of), seg(id));
        self.share_send(format!("talk/{id}"), "POST", path, body);
        self.show_work()
    }
    /// Say something in a conversation. A key in it stays here. Whether it went.
    pub(crate) fn reply(&mut self, id: &str, words: &str, on_page: bool) -> bool {
        let words = words.trim();
        if words.is_empty() || self.has_key(words) {
            return false;
        }
        // Said while an agent is on it, it still is.
        let busy = matches!(
            field(find(&self.sharing.talks, id), "state"),
            "working" | "asking"
        );
        self.sharing.sent.insert(id.into(), (words.into(), on_page));
        let state = if busy { "" } else { "waiting" };
        self.talk_send(id, state, Some(words), json!({"reply":words}));
        true
    }
    /// Answer what the agent asks in it: with one of its answers, or in one's own words.
    pub(crate) fn answer_talk(&mut self, id: &str, words: &str, on_page: bool) -> bool {
        let words = words.trim();
        if words.is_empty() || self.has_key(words) {
            return false;
        }
        self.sharing.sent.insert(id.into(), (words.into(), on_page));
        self.talk_send(id, "working", Some(words), json!({"answer":words}));
        true
    }
    /// Answer it with what the visitor wrote.
    pub(crate) fn use_words(&mut self, id: &str) {
        self.talk_send(id, "working", None, json!({"use":true}))
    }
    pub(crate) fn hand_talk(&mut self, id: &str) {
        self.talk_send(id, "working", None, json!({"ask":true}))
    }
    pub(crate) fn close_talk(&mut self, id: &str) {
        self.talk_send(id, "closed", None, json!({"close":true}))
    }
    pub(crate) fn reopen_talk(&mut self, id: &str) {
        self.talk_send(id, "waiting", None, json!({"open":true}))
    }
    pub(super) fn read_talk(&mut self, id: &str) {
        let n = rows(&find(&self.sharing.talks, id)["messages"]).len();
        if n > 0 {
            self.sharing.read.insert(id.into(), n);
        }
    }
    /// Whether a change was asked for in a conversation.
    pub(super) fn asked_in_talk(&self, change: &str) -> bool {
        !change.is_empty() && (self.sharing.talks.iter()).any(|t| field(t, "changeId") == change)
    }
    /// Open a page at one of its conversations.
    pub(crate) fn open_talk(&mut self, id: &str) {
        let of = field(find(&self.sharing.talks, id), "artifactId").to_owned();
        if self.page == Page::Artifacts {
            self.show_artifact(&of)
        } else {
            self.open_artifact(&of)
        }
        if let Some(d) = self.artifacts.desk.as_mut().filter(|d| d.id == of) {
            d.talk = Some(id.into());
            d.called += 1;
        }
        self.read_talk(id);
        self.show_work()
    }
    /// A page, with what somebody wants to do on it asked where they pressed.
    pub(super) fn open_wish(&mut self, of: &str, id: &str) {
        if self.page == Page::Artifacts {
            self.show_artifact(of)
        } else if self.artifacts.desk.as_ref().is_none_or(|d| d.id != of) {
            self.open_artifact(of)
        }
        if let Some(d) = self.artifacts.desk.as_mut().filter(|d| d.id == of) {
            d.talk = Some(id.into());
            d.called += 1;
        }
        self.show_work()
    }
    /// Who made a page, to be asked about it.
    fn agent_of(&self, of: &str) -> Value {
        let a = self.artifact(of);
        find(self.crew(field(a, "runId")), field(a, "agentId")).clone()
    }
    fn ask_words(&self, of: &str) -> String {
        match who(&self.agent_of(of)) {
            "" => "Ask the agent".into(),
            name => format!("Ask {name}"),
        }
    }
    /// The conversations of the open page, as its script draws them. In an earlier version: only the one it was opened
    /// from.
    pub(crate) fn talks_on(&self, d: &Desk) -> Vec<Value> {
        let maker = self.agent_of(&d.id);
        let agent = match who(&maker) {
            "" => "the agent",
            n => n,
        };
        let face = crate::avatar::dots(&maker);
        let now = number(&self.artifact(&d.id)["version"]);
        let wishes = if d.earlier {
            vec![]
        } else {
            limits::on_page(self, &d.id)
        };
        (self.sharing.talks.iter())
            .filter(|t| field(t, "artifactId") == d.id)
            .filter(|t| !d.earlier || d.talk.as_deref() == Some(field(t, "id")))
            .map(|t| {
                let all = rows(&t["messages"]);
                let said: Vec<_> = (all.iter())
                    .map(|m| {
                        let by = by(m);
                        let (from, text) = (field(m, "from"), plain(field(m, "text")));
                        match from {
                            "owner" => json!({"from":from,"name":plain(field(m, "name")),"me":true,"text":text,"at":m["at"]}),
                            "visitor" => json!({"from":from,"name":first(&by),"text":text,"at":m["at"],
                                "tone":format!("#{:06x}", tone(&by))}),
                            _ => json!({"from":from,"name":plain(field(m, "name")),"text":text,"at":m["at"]}),
                        }
                    })
                    .collect();
                let mine = all.last().is_none_or(|m| field(m, "from") == "owner");
                let changed = rows(&t["changes"]).last();
                // Its change is in, and this page doesn't have it yet.
                let coming = field(t, "state") == "done"
                    && changed.is_some_and(|c| number(&c["version"]) > d.version && number(&c["version"]) <= now);
                let state = if coming && !d.earlier { "working" } else { field(t, "state") };
                let unread = match self.sharing.read.get(field(t, "id")) {
                    Some(n) => all.len() > *n,
                    None => on_you(t),
                };
                let ask = t["ask"].as_object().map(|a| {
                    let to = field(&a["to"], "email");
                    json!({"answers": a["answers"], "who": null,
                        "also": (!to.is_empty()).then(|| first(to)),
                        "use": theirs_since(t).map(|e| json!({"name":first(&e),"tone":format!("#{:06x}", tone(&e))}))})
                });
                json!({"id":t["id"],"part":t["part"],"state":state,"at":t["at"],"messages":said,
                    "agent":agent,"face":face,"ask":ask,"closedBy":t["closedBy"],
                    "unread":unread && !mine && !d.earlier && d.talk.as_deref() != Some(field(t, "id")),
                    "changed":changed.is_some() && number(&t["changes"][0]["was"]) > 0,"old":d.earlier})
            })
            .chain(wishes)
            .collect()
    }
}
/// Who wrote something of their own since the agent asked.
fn theirs_since(t: &Value) -> Option<String> {
    let all = rows(&t["messages"]);
    let from = all
        .iter()
        .rposition(|m| field(m, "from") == "agent")
        .map_or(0, |i| i + 1);
    all[from..]
        .iter()
        .rfind(|m| field(m, "from") == "visitor")
        .map(by)
}
/// Whose words they are: an address, when there is one.
fn by(m: &Value) -> String {
    match field(m, "email") {
        "" => plain(field(m, "name")),
        e => e.to_owned(),
    }
}
/// It waits for the person: something was said to them, asked of them, or went wrong.
fn on_you(t: &Value) -> bool {
    match field(t, "state") {
        "new" | "failed" => true,
        "asking" => true,
        "closed" => false,
        _ => t["more"] == true,
    }
}
/// In the bar over the page: its conversations, and how many are open.
pub(super) fn talk_button(s: &State, d: &Desk) -> Option<El> {
    let of = (s.sharing.talks.iter()).filter(|t| field(t, "artifactId") == d.id);
    let (all, open) = of.fold((0, 0), |(a, o), t| {
        (a + 1, o + usize::from(field(t, "state") != "closed"))
    });
    if all == 0 || d.earlier {
        return None;
    }
    let mut body = line()
        .h(28.)
        .px(7.)
        .gap(6.)
        .child(icon(&TALK, 15.).color(ink(MUTED)));
    if open > 0 {
        body = body.child(label(open.to_string(), 12.5, 560., WHITE))
    }
    let aloud = match open {
        0 => "Conversations on this page".to_owned(),
        n => format!("Conversations on this page, {n} open"),
    };
    Some(
        button(body, "artifact-talks", aloud, false)
            .radius(8.)
            .help("Conversations on this page")
            .on_press(|s: &mut State| {
                if let Some(d) = &mut s.artifacts.desk {
                    d.lists += 1
                }
                s.show_work()
            }),
    )
}
/// Who wrote last, all they wrote since they were answered, and what it answers.
fn last_words(t: &Value) -> (String, String, String, String) {
    let all = rows(&t["messages"]);
    let i = all.iter().rposition(|m| field(m, "from") == "visitor");
    let Some(m) = i.map(|i| &all[i]) else {
        return Default::default();
    };
    let email = match field(m, "email") {
        "" => field(m, "name"),
        e => e,
    };
    let since = &all[..=i.unwrap_or(0)];
    let start = since
        .iter()
        .rposition(|m| field(m, "from") != "visitor")
        .map_or(0, |i| i + 1);
    let words: Vec<_> = since[start..]
        .iter()
        .map(|m| plain(field(m, "text")))
        .collect();
    let before = start.checked_sub(1).map(|i| &all[i]);
    let before = before.map_or(String::new(), |m| {
        let by = match field(m, "from") {
            "owner" => "You".into(),
            _ => plain(field(m, "name")),
        };
        format!("{by}: {}", plain(field(m, "text")))
    });
    (email.to_owned(), first(email), words.join("\n"), before)
}

/// Once its link is up it is on the clipboard, if the person is still there.
pub(super) fn tick(s: &mut State, tx: &mut Tx) {
    let Some(id) = s.sharing.copy.clone() else {
        return;
    };
    let share = s.share(&id);
    let (state, url) = (
        field(share, "state").to_owned(),
        field(share, "url").to_owned(),
    );
    match state.as_str() {
        "on" if !url.is_empty() => {
            s.sharing.copy = None;
            if (s.artifacts.desk.as_ref()).is_some_and(|d| d.id == id && d.sheet == Sheet::Share) {
                s.copy("share-link", &url, tx)
            }
        }
        "failed" | "stopping" => s.sharing.copy = None,
        _ => (),
    }
}

/// In the bar over the page: who looks at it now, and the way to its panel.
pub(super) fn heads(s: &State, d: &Desk, width: f32) -> Vec<El> {
    let share = s.share(&d.id);
    let up = !share.is_null();
    if d.earlier || s.sharing.hosts.is_empty() && !up {
        return vec![];
    }
    let mut out = vec![];
    let here: Vec<&str> = (rows(&share["people"]).iter())
        .filter(|p| p["here"] == true)
        .map(|p| field(p, "email"))
        .collect();
    // What waits for a yes comes before who is there.
    let asked = rows(&share["asked"]);
    if let Some(x) = asked.first() {
        let who: std::collections::BTreeSet<&str> =
            asked.iter().map(|x| field(x, "email")).collect();
        let who: Vec<&str> = who.into_iter().take(3).collect();
        let (of, wish) = (d.id.clone(), field(x, "id").to_owned());
        let words = format!("{} waiting on you", asked.len());
        let mut body = line()
            .h(28.)
            .px(8.)
            .gap(7.)
            .child(heap(&who, 18., 0x2f2f31));
        body = body.child(label(
            if width >= 560. {
                words.clone()
            } else {
                asked.len().to_string()
            },
            12.5,
            540.,
            WHITE,
        ));
        out.push(
            button(body, "artifact-asked", words, false)
                .radius(8.)
                .on_press(move |s: &mut State| s.open_wish(&of, &wish)),
        )
    } else if !here.is_empty() && width >= 640. {
        let words = format!(
            "{} {} looking at it",
            names(&here),
            if here.len() == 1 { "is" } else { "are" }
        );
        out.push(
            line()
                .key("artifact-here")
                .role("status")
                .label(words.clone())
                .help(words)
                .h(28.)
                .px(7.)
                .gap(7.)
                .child(heap(&here, 18., 0x2f2f31))
                .child(label("Looking at it", 12.5, 450., MUTED)),
        )
    }
    let open = d.sheet == Sheet::Share;
    let mut body = line().h(28.).px(10.).gap(7.);
    let people = emails(share);
    if up {
        body = body.child(match field(share, "state") {
            "starting" | "stopping" => steps::ring(13., MUTED),
            _ if open_to_all(share) || people.is_empty() => icon(&CHAIN, 14.).color(ink(WHITE)),
            _ => heap(&people[..people.len().min(2)], 18., 0x3d3d3f),
        })
    }
    let small = width < 520.;
    if !small || !up {
        body = body.child(label("Share", 12.5, 540., WHITE))
    }
    let news = !share["problem"].is_null();
    if news || share["behind"] == true && !open {
        body =
            body.child(
                el().size(6., 6.)
                    .radius(3.)
                    .fill(ink(if news { AMBER } else { 0x8fb0ff })),
            )
    }
    let aloud = match (up, open_to_all(share)) {
        (false, _) => "Share".to_owned(),
        (_, true) => "Share. Anyone with the link can open it".into(),
        _ => format!("Share. {} can open it", names(&people)),
    };
    let id = d.id.clone();
    out.push(
        button(body, "artifact-share", aloud, open)
            .radius(8.)
            .fill(veil(if open { 0.14 } else { 0.08 }))
            .expanded(open)
            .on_press(move |s: &mut State, tx: &mut Tx| s.open_sharing(&id, tx)),
    );
    out
}
/// Their initials, one over the other.
pub(super) fn heap(all: &[&str], size: f32, ground: u32) -> El {
    let mut out = row().items_center();
    for (i, e) in all.iter().take(3).enumerate() {
        out = out.child(
            row()
                .ml(if i > 0 { -size * 0.3 } else { 0. })
                .radius(size)
                .border(if all.len() > 1 { 1.5 } else { 0. }, ink(ground))
                .child(person(e, size)),
        )
    }
    out
}
impl State {
    pub(crate) fn open_sharing(&mut self, id: &str, tx: &mut Tx) {
        let Some(d) = self.artifacts.desk.as_mut().filter(|d| d.id == id) else {
            return;
        };
        d.sheet = if d.sheet == Sheet::Share {
            Sheet::None
        } else {
            Sheet::Share
        };
        self.sure = None;
        self.sharing.wrong.retain(|k, _| k == "host");
        if self.access_of(id) == "people" {
            tx.focus("share-email", false)
        }
        self.get(Query::Artifacts)
    }
}

/// A line of a panel that says how it is and, pressed, how else it could be.
fn pick(key: &str, art: &'static Icon, words: &str, other: Option<&str>) -> El {
    let body = line()
        .w_full()
        .h(30.)
        .gap(9.)
        .child(icon(art, 15.).color(ink(MUTED)))
        .child(label(words, 13., 440., MUTED).grow(1.).shrink().min_w(0.));
    match other {
        None => body.key(key.to_owned()),
        Some(other) => button(
            body.child(icon(&DOWN, 12.).color(ink(MUTED))),
            key,
            words,
            false,
        )
        .w_full()
        .radius(7.)
        .hover_fill(veil(0.04))
        .help(format!("Change to: {other}")),
    }
}
pub(super) fn small(words: impl Into<String>, tone: u32) -> El {
    text(words.into())
        .font(TextStyle::new(12.5, 430.).lh(17.))
        .color(ink(tone))
        .w_full()
        .wrap()
}
pub(super) fn rule() -> El {
    el().w_full().h(0.5).fill(veil(0.12))
}
/// What it is, and what about it.
pub(super) fn top(mark: El, title: &str, about: &str, tone: u32) -> El {
    row().w_full().gap(11.).items_center().child(mark).child(
        col()
            .w(0.)
            .grow(1.)
            .shrink()
            .min_w(0.)
            .gap(1.)
            .child(label(title, 14., 570., WHITE))
            .child(small(about, tone)),
    )
}
/// The steps to a Cloudflare that can have the page. The same in the panel and in an agent's card.
fn steps_to(s: &State) -> Vec<El> {
    let h = s.share_host();
    let going = s.busy_with("host");
    let wrong = (s.sharing.wrong.get("host").map(String::as_str))
        // Once a new key is on its way, what was wrong with the old one is past.
        .or((!s.sharing.pasting).then(|| field(h, "problem")))
        .filter(|w| !w.is_empty() && !going);
    let mark = || vault::tile("Cloudflare", 32.);
    let say = |title: &str, about: &str| {
        let tone = if wrong.is_some() { AMBER } else { MUTED };
        top(mark(), title, wrong.unwrap_or(about), tone)
    };
    let acts = || line().w_full().gap(8.);
    let no = |words: &str| {
        act("share-later".into(), words, false).on_press(|s: &mut State| {
            s.sharing.want = None;
            s.sharing.again = false;
            s.sharing.pasting = false;
            s.sharing.key = TextEdit::default();
            s.sharing.wrong.clear()
        })
    };
    let online = s.online;
    if field(h, "state") == "needs-signin" && !s.sharing.again {
        return vec![
            say(
                "Turn on sign-in at Cloudflare",
                "So only the people you add can open it.",
            ),
            acts()
                .child(
                    act("share-signin".into(), "Open Cloudflare", true)
                        .on_press(|s: &mut State| s.open_host("signinUrl")),
                )
                .child(
                    act(
                        "share-check".into(),
                        if going { "Checking…" } else { "Check again" },
                        false,
                    )
                    .disabled(going || !online)
                    .on_press(State::check_host),
                )
                .child(space())
                .child(no("Not now")),
        ];
    }
    if !s.sharing.pasting {
        return vec![
            say(
                "Connect your Cloudflare",
                "Shared pages live in your own account. Free up to 50 people.",
            ),
            acts()
                .child(
                    act("share-cloudflare".into(), "Open Cloudflare", true).on_press(
                        |s: &mut State, tx: &mut Tx| {
                            s.open_host("keyUrl");
                            s.sharing.pasting = true;
                            s.sharing.wrong.remove("host");
                            tx.focus("share-key", false)
                        },
                    ),
                )
                .child(no("Not now")),
        ];
    }
    let empty = s.sharing.key.text.trim().len() < 10;
    vec![
        say(
            "Paste the key it made",
            "Everything is filled in there. Press Create, then Copy.",
        ),
        boxed_field(
            input(&s.sharing.key, "share-key", "Paste the key")
                .label("Cloudflare key")
                .single_line()
                .secure()
                .on_edit(|s: &mut State| &mut s.sharing.key)
                .on_submit(|s: &mut State, _| s.connect_host()),
        ),
        acts()
            .child(
                act(
                    "share-connect".into(),
                    if going { "Connecting…" } else { "Connect" },
                    !empty,
                )
                .disabled(empty || going || !online)
                .on_press(State::connect_host),
            )
            .child(
                act("share-cloudflare".into(), "Open it again", false)
                    .on_press(|s: &mut State| s.open_host("keyUrl")),
            )
            .child(space())
            .child(no("Not now")),
    ]
}
fn boxed_field(field: El) -> El {
    line()
        .w_full()
        .h(36.)
        .px(6.)
        .radius(10.)
        .continuous_corners()
        .fill(ink(0).alpha(0.22))
        .border(0.5, veil(0.16))
        .child(field)
}
fn busy(words: &str) -> El {
    line()
        .key("share-going")
        .role("status")
        .label(words.to_owned())
        .w_full()
        .h(36.)
        .gap(10.)
        .child(steps::ring(14., WHITE))
        .child(label(words, 14., 450., WHITE))
}
/// What went wrong with one that is shared, and the one thing to do about it.
type Way = (String, &'static str, fn(&mut State, &str));
fn mend(share: &Value) -> Option<Way> {
    let p = &share["problem"];
    if p.is_null() {
        return None;
    }
    let own = |words: &str| match field(p, "message") {
        "" => words.to_owned(),
        m => m.to_owned(),
    };
    let retry: fn(&mut State, &str) = State::mend_share;
    Some(match field(p, "code") {
        "key" => (
            own("Cloudflare doesn’t take your key any more."),
            "Connect again",
            |s, id| {
                s.sharing.want = Some(Want::Page(id.into()));
                s.sharing.again = true;
                s.sharing.pasting = false
            },
        ),
        // Its sign-in is off, and the way on is there.
        "signin" => (
            own("Sign-in is off at Cloudflare, so nobody can open it."),
            "Fix it",
            |s, id| {
                s.sharing.want = Some(Want::Page(id.into()));
                s.check_host()
            },
        ),
        "away" => (
            own("Cloudflare isn’t answering right now."),
            "Try again",
            retry,
        ),
        "limit" => (
            own("Your Cloudflare has no room for more."),
            "Try again",
            retry,
        ),
        _ => (own("That didn’t work."), "Try again", retry),
    })
}
fn mending(s: &State, share: &Value, id: &str) -> Option<Vec<El>> {
    let (words, does, f) = mend(share)?;
    let going = ["share", "stop"]
        .iter()
        .any(|k| s.busy_with(&format!("{k}/{id}")));
    let to = id.to_owned();
    Some(vec![
        small(words, AMBER),
        line().child(
            act("share-mend".into(), does, false)
                .disabled(going || s.busy_with("host") || !s.online)
                .on_press(move |s: &mut State| f(s, &to)),
        ),
    ])
}
fn held(s: &State, share: &Value, id: &str) -> Option<Vec<El>> {
    let (what, title, about) = holds(s, share)?;
    let (yes, no) = held_acts(s, share, id);
    Some(vec![
        top(
            vault::tile(field(&what, "name"), 32.),
            &title,
            &about,
            MUTED,
        ),
        line().gap(8.).child(yes).child(no),
    ])
}
/// Show what is new, or keep it.
pub(super) fn held_acts(s: &State, share: &Value, id: &str) -> (El, El) {
    let going = s.busy_with(&format!("update/{id}")) || !s.online;
    let (yes, no) = (id.to_owned(), id.to_owned());
    (
        act(
            format!("share-show-{id}"),
            &format!(
                "{} {}",
                if rows(&share["held"])
                    .first()
                    .is_some_and(|h| field(h, "id").ends_with(":change"))
                {
                    "Let"
                } else {
                    "Show"
                },
                whom(share)
            ),
            true,
        )
        .disabled(going)
        .on_press(move |s: &mut State| s.update_share(&yes, Some(true))),
        act(format!("share-keep-{id}"), "Keep it to me", false)
            .disabled(going)
            .on_press(move |s: &mut State| s.update_share(&no, Some(false))),
    )
}

/// The panel under Share.
pub(super) fn panel(s: &State, cx: &Cx<State>, d: &Desk) -> El {
    let id = d.id.clone();
    let called = name(s.artifact(&id)).to_owned();
    let out = dropdown(cx, "share-panel", "artifact-share", WIDE, true, false, 240.)
        .padding(14.)
        .gap(12.)
        .radius(16.)
        .continuous_corners()
        .border(0.5, veil(0.2))
        .fill(ink(GREY))
        .role("dialog")
        .label(format!("Share {called}"))
        .modal(true, |s: &mut State| {
            s.sure = None;
            s.sharing.limits = None;
            if let Some(d) = &mut s.artifacts.desk {
                d.sheet = Sheet::None
            }
        });
    if s.step_for(&Want::Page(id.clone())) {
        return out.children(steps_to(s));
    }
    let share = s.share(&id);
    let up = !share.is_null();
    let access = s.access_of(&id);
    let anyone = access == "anyone";
    let state = field(share, "state");
    let going = s.busy_with(&format!("share/{id}"));
    if state == "stopping" {
        return match mending(s, share, &id) {
            Some(fix) => out.children(fix),
            None => out.child(busy("Stopping")),
        };
    }
    // The first time there is nothing else to say yet.
    if state == "starting" && share["problem"].is_null() || going && !up {
        let words = if anyone {
            "Making the link".into()
        } else {
            let all = s.guests(&id).unwrap_or_default();
            let all: Vec<&str> = all.iter().map(String::as_str).collect();
            format!("Sharing with {}", names(&all))
        };
        return out.child(busy(&words));
    }
    if s.sure.as_deref() == Some("share-stop") {
        return out.children(stopping(s, share, &id, &called));
    }
    if let Some(one) = limits::one(s, share, &id) {
        return out.children(one);
    }
    let people = rows(&share["people"]);
    let mut out = out;
    if let Some(held) = held(s, share, &id) {
        out = out.children(held).child(rule())
    }
    if let Some(fix) = mending(s, share, &id) {
        out = out.children(fix).child(rule())
    }
    if !anyone {
        let empty = TextEdit::default();
        let (typed, sent) = (id.clone(), id.clone());
        let form = s.sharing.forms.get(&id);
        out = out.child(boxed_field(
            input(
                form.map_or(&empty, |f| &f.email),
                "share-email",
                "Add people by email",
            )
            .single_line()
            .on_edit(move |s: &mut State| {
                &mut s.sharing.forms.entry(typed.clone()).or_default().email
            })
            .on_submit(move |s: &mut State, _| s.share_page(&sent)),
        ));
        let me = capcomd_web::me();
        let letter = me.chars().next().unwrap_or('Y').to_uppercase().collect();
        let mut list = col()
            .key("share-people")
            .role("list")
            .label("People who can open it")
            .w_full()
            .gap(6.)
            .child(row_of(round(letter, 0xb8653a, 28.), "You", "Yours", None));
        for p in people {
            let email = field(p, "email").to_owned();
            let to = id.clone();
            let gone = email.clone();
            let remove = button(
                line()
                    .h(26.)
                    .px(6.)
                    .child(label("Remove", 12.5, 440., MUTED)),
                format!("share-remove-{email}"),
                format!("Remove {email}"),
                false,
            )
            .radius(7.)
            .disabled(going || !s.online)
            .on_press(move |s: &mut State| s.remove_guest(&to, &gone));
            list = list.child(row_of(
                person(&email, 28.),
                &email,
                &opened(p),
                Some(remove),
            ))
        }
        // More than a few scroll, so what follows stays in the window.
        if people.len() > 5 {
            list = list.h(232.).scroll(ScrollSpec::default())
        }
        out = out.child(list).child(rule())
    }
    let ask_first = match s.sharing.forms.get(&id).and_then(|f| f.updates) {
        Some(u) => u == "ask",
        None => field(share, "updates") == "ask",
    };
    let (one, two) = (id.clone(), id.clone());
    let mut how = col().w_full().gap(2.);
    let (art, words, other) = if anyone {
        (&CHAIN, "Anyone with the link", "Only people you add")
    } else {
        (&vault::LOCK, "Only people you add", "Anyone with the link")
    };
    how = how.child(
        pick("share-access", art, words, Some(other))
            .disabled(going)
            .on_press(move |s: &mut State| s.switch_access(&one)),
    );
    if anyone {
        let opens = number(&share["opens"]);
        let staged = !open_to_all(share);
        how = how.child(row().w_full().pl(24.).pb(4.).child(match opens {
            1 if !staged => small("Opened once", MUTED),
            n if n > 1 && !staged => small(format!("Opened {n} times"), MUTED),
            _ => small("Everyone who has it can see this page", AMBER),
        }))
    }
    let online = s.artifact(&id)["online"] == true;
    how = how
        .child(pick(
            "share-fresh",
            &MOON,
            if online {
                "Works when this Mac is off too"
            } else {
                "Fresh while this Mac is awake"
            },
            None,
        ))
        .child({
            let (now, ask) = ("Changes show right away", "Only when I press Update");
            let (words, other) = if ask_first { (ask, now) } else { (now, ask) };
            pick("share-updates", &artifact::AGAIN, words, Some(other))
                .disabled(going)
                .on_press(move |s: &mut State| s.switch_updates(&two))
        });
    if !anyone {
        let what = if up {
            limits::list(s, share, &id)
        } else {
            limits::needs(s, &id)
        };
        if !what.is_empty() {
            out = out.children(what).child(rule())
        }
    }
    out = out.child(how);
    let late = share["behind"] == true && rows(&share["held"]).is_empty();
    if late {
        let to = id.clone();
        out = out.child(
            line()
                .w_full()
                .gap(10.)
                .child(
                    small("There is a newer version", MUTED)
                        .w(0.)
                        .grow(1.)
                        .shrink()
                        .min_w(0.),
                )
                .child(
                    act(
                        "share-update".into(),
                        &format!("Update for {}", whom(share)),
                        false,
                    )
                    .disabled(s.busy_with(&format!("update/{id}")) || !s.online)
                    .on_press(move |s: &mut State| s.update_share(&to, None)),
                ),
        )
    }
    let wrong = ["share", "update"].map(|k| s.sharing.wrong.get(&format!("{k}/{id}")));
    if let Some(w) = wrong.into_iter().flatten().next() {
        out = out.child(small(w.clone(), AMBER))
    }
    let mut foot = line().w_full().gap(8.);
    if up {
        foot = foot.child(
            act("share-stop".into(), "Stop sharing", false)
                .disabled(!s.online)
                .on_press(|s: &mut State| s.sure = Some("share-stop".into())),
        )
    }
    foot = foot.child(space());
    let can = s.can_share(&id);
    let url = field(share, "url").to_owned();
    if !up || can {
        let to = id.clone();
        foot = foot.child(
            act("share-go".into(), "Share", can)
                .disabled(!can || going || !s.online)
                .on_press(move |s: &mut State| s.share_page(&to)),
        )
    } else if !url.is_empty() {
        let copied = s.copied.as_ref().is_some_and(|c| c.0 == "share-link");
        let words = if copied { "Link copied" } else { "Copy link" };
        foot = foot.child(
            act("share-copy".into(), words, true)
                .on_press(move |s: &mut State, tx: &mut Tx| s.copy("share-link", &url, tx)),
        )
    }
    out.child(foot)
}
pub(super) fn row_of(mark: El, name: &str, about: &str, end: Option<El>) -> El {
    line()
        .role("listitem")
        .label(format!("{name}. {about}"))
        .w_full()
        .min_h(36.)
        .gap(10.)
        .child(mark)
        .child(
            col()
                .w(0.)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .child(label(name, 13.5, 520., WHITE))
                .child(label(about, 12.5, 430., MUTED)),
        )
        .children(end)
}
/// Nobody can open it any more: said before it is done.
fn stopping(s: &State, share: &Value, id: &str, called: &str) -> Vec<El> {
    let who = if open_to_all(share) {
        "Nobody".into()
    } else {
        names(&emails(share))
    };
    let can = if who == "Nobody" { "can" } else { "can’t" };
    let key = format!("stop/{id}");
    let going = s.busy_with(&key);
    let to = id.to_owned();
    let mut out = vec![
        label(format!("Stop sharing {called}?"), 14., 570., WHITE),
        text(format!(
            "{who} {can} open it any more, and it’s removed from your Cloudflare. {}",
            if s.artifact(id)["online"] == true && s.artifact(id)["lists"] == true {
                "What people added comes back here first."
            } else {
                "Yours stays here."
            }
        ))
        .font(TextStyle::new(13., 430.).lh(18.))
        .color(ink(MUTED))
        .w(INNER)
        .wrap(),
    ];
    if let Some(w) = s.sharing.wrong.get(&key) {
        out.push(small(w.clone(), AMBER))
    }
    out.push(
        line()
            .gap(8.)
            .child(
                act(
                    "share-stop-yes".into(),
                    if going { "Stopping…" } else { "Stop sharing" },
                    true,
                )
                .disabled(going || !s.online)
                .on_press(move |s: &mut State| s.unshare(&to)),
            )
            .child(
                act("share-stop-no".into(), "Cancel", false)
                    .on_press(|s: &mut State| s.sure = None),
            ),
    );
    out
}
impl State {
    /// Who may open it. For one that is shared nothing changes until Share is pressed.
    fn switch_access(&mut self, id: &str) {
        let next = if self.access_of(id) == "anyone" {
            "people"
        } else {
            "anyone"
        };
        let same = match field(self.share(id), "access") {
            "" => next == "people",
            now => next == now,
        };
        self.sharing.wrong.remove(&format!("share/{id}"));
        self.sharing.forms.entry(id.into()).or_default().access = (!same).then_some(next)
    }
    fn switch_updates(&mut self, id: &str) {
        let share = self.share(id);
        if share.is_null() {
            let f = self.sharing.forms.entry(id.into()).or_default();
            f.updates = if f.updates == Some("ask") {
                None
            } else {
                Some("ask")
            };
            return;
        }
        let next = if field(share, "updates") == "ask" {
            "now"
        } else {
            "ask"
        };
        self.settle_share(id, "updates", json!(next))
    }
    /// The last one to go ends it.
    fn remove_guest(&mut self, id: &str, email: &str) {
        let left: Vec<Value> = rows(&self.share(id)["people"])
            .iter()
            .filter(|p| field(p, "email") != email)
            .map(|p| p["email"].clone())
            .collect();
        if left.is_empty() {
            self.sure = Some("share-stop".into())
        } else {
            self.settle_share(id, "people", json!(left))
        }
    }
    /// One setting of a page that is shared. What is being typed stays.
    fn settle_share(&mut self, id: &str, what: &str, to: Value) {
        let path = format!("artifacts/{}/share", seg(id));
        self.share_send(format!("update/{id}"), "PUT", path, json!({what:to}))
    }
}

/// What sits in a thread about sharing: an agent asks to share a page, or that one may read a service.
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
    let mine = |v: &&Value| field(v, "runId") == run && (root || field(v, "agentId") == agent);
    let place = |v: &Value| {
        let when = steps::millis(field(v, "at")).unwrap_or(0);
        let under = all.iter().position(|t| {
            spoke(t)
                && matches!(t, Turn::Said(v) if steps::millis(field(v, "at")).unwrap_or(0) >= when)
        });
        below(all, under.unwrap_or(last))
    };
    let shares = (s.sharing.asks.iter().filter(mine)).map(|a| (place(a), share_ask(s, a)));
    let keys = (s.sharing.key_asks.iter().filter(mine)).map(|a| (place(a), key_ask(s, a)));
    shares.chain(keys).collect()
}
pub(super) fn came_line(key: String, face: El, title: String, about: String) -> El {
    button(
        line()
            .w_full()
            .px(11.)
            .py(8.)
            .gap(11.)
            .child(face)
            .child(
                col()
                    .w(0.)
                    .grow(1.)
                    .min_w(0.)
                    .gap(1.)
                    .child(label(&title, 13.5, 500., WHITE).w_full())
                    .child(label(&about, 12.5, 430., MUTED).w_full()),
            )
            .child(icon(&TALK, 14.).color(ink(DIM))),
        key,
        format!("{title}. {about}"),
        false,
    )
    .w_full()
    .radius(12.)
    .continuous_corners()
    .fill(veil(0.05))
}
/// What somebody asked for on a page, and how it stands.
fn changed_line(s: &State, t: &Value, more: usize) -> El {
    let id = field(t, "id").to_owned();
    let all = rows(&t["messages"]);
    let asked = all
        .iter()
        .find(|m| field(m, "from") == "visitor")
        .or(all.first());
    let (email, words) = asked.map_or_else(Default::default, |m| (by(m), plain(field(m, "text"))));
    let last = all.iter().rfind(|m| field(m, "from") == "agent");
    let maker = s.agent_of(field(t, "artifactId"));
    let agent = match (last, who(&maker)) {
        (Some(m), _) => plain(field(m, "name")),
        (None, "") => "Somebody".into(),
        (None, n) => n.to_owned(),
    };
    let came = match field(t, "state") {
        "working" => format!("{agent} is on it"),
        "asking" => format!("{agent} has a question"),
        "failed" => format!("{agent} couldn’t do it"),
        _ if !rows(&t["changes"]).is_empty() => format!("{agent} changed it"),
        _ => format!(
            "{agent}: {}",
            last.map_or(String::new(), |m| plain(field(m, "text")))
        ),
    };
    let mut about = format!("{} · {came}", first(&email));
    if more > 0 {
        about += &format!(" · {more} earlier")
    }
    came_line(format!("talk-came-{id}"), person(&email, 26.), words, about)
        .on_press(move |s: &mut State| s.open_talk(&id))
}
/// What people did with a page last, on its card in the thread: one line, however much there is.
pub(super) fn on_card(s: &State, a: &Value) -> Option<El> {
    let id = field(a, "id");
    let share = s.share(id);
    if let Some(w) = s.sharing.undone.get(id) {
        return Some(small(
            format!("What you said yes to didn’t work: {w}"),
            AMBER,
        ));
    }
    if let Some(x) = rows(&share["asked"]).first() {
        let (to, wish) = (id.to_owned(), field(x, "id").to_owned());
        return Some(
            came_line(
                format!("asked-came-{id}"),
                person(field(x, "email"), 26.),
                limits::says(share, x),
                "Waiting for your yes".into(),
            )
            .on_press(move |s: &mut State| s.open_wish(&to, &wish)),
        );
    }
    // From when its agent was first on it, where its last change or word is.
    let at = |t: &Value| {
        let said = rows(&t["messages"]);
        let spoke = said.iter().rfind(|m| field(m, "from") == "agent");
        let busy = said.last().filter(|_| field(t, "state") == "working");
        (rows(&t["changes"]).iter().chain(spoke).chain(busy))
            .filter_map(|v| steps::millis(field(v, "at")))
            .max()
    };
    let mut came: Vec<_> = (s.sharing.talks.iter())
        .filter(|t| field(t, "artifactId") == id)
        .filter_map(|t| Some((at(t)?, t)))
        .collect();
    came.sort_by_key(|(at, _)| *at);
    let (_, last) = came.pop()?;
    Some(changed_line(s, last, came.len()))
}
pub(super) fn answered(id: &str, words: &str, yes: bool) -> El {
    vault::quiet(
        if yes { &CHECK } else { &CLOSE },
        words,
        if yes { MUTED } else { DIM },
    )
    .key(format!("ask-{id}"))
    .h(24.)
    .px(2.)
}
pub(super) fn card(id: &str, title: &str) -> El {
    artifact::boxed(format!("ask-{id}"), title)
        .padding(14.)
        .gap(12.)
}
fn share_ask(s: &State, a: &Value) -> El {
    if a["rules"].is_object() {
        return limits::ask(s, a);
    }
    let id = field(a, "id").to_owned();
    let called = match name(s.artifact(field(a, "artifactId"))) {
        "" => "this page",
        n => n,
    };
    let anyone = field(a, "access") == "anyone";
    let all: Vec<&str> = rows(&a["people"])
        .iter()
        .filter_map(Value::as_str)
        .collect();
    // By their whole address: that is what is being allowed.
    let with = match all[..] {
        [] => String::new(),
        [one] => one.to_owned(),
        [ref first @ .., last] => format!("{} and {last}", first.join(", ")),
    };
    match field(a, "state") {
        "allowed" if anyone => {
            return answered(
                &id,
                &format!("{called} is open to anyone with the link"),
                true,
            );
        }
        "allowed" => return answered(&id, &format!("{called} shared with {with}"), true),
        "declined" => return answered(&id, &format!("{called} not shared"), false),
        _ => (),
    }
    let title = format!("Share {called}");
    let out = card(&id, &title);
    if s.step_for(&Want::Ask(id.clone())) {
        return out.children(steps_to(s));
    }
    let key = format!("ask/{id}");
    let wrong = s.sharing.wrong.get(&key);
    let about = match (wrong, anyone) {
        (Some(w), _) => w.clone(),
        (_, true) => "With anyone who has the link".into(),
        _ => format!("With {with}"),
    };
    let tone = if wrong.is_some() { AMBER } else { MUTED };
    let going = s.busy_with(&key) || !s.online;
    let (yes, no) = (id.clone(), id.clone());
    out.child(top(badge(32.), &title, &about, tone))
        .children(anyone.then(|| small("Everyone who has it can see this page", AMBER)))
        .child(
            line()
                .gap(8.)
                .child(
                    act(format!("share-yes-{id}"), "Share", true)
                        .disabled(going)
                        .on_press(move |s: &mut State| s.decide_share(&yes, true)),
                )
                .child(
                    act(format!("share-no-{id}"), "Not now", false)
                        .disabled(going)
                        .on_press(move |s: &mut State| s.decide_share(&no, false)),
                ),
        )
}
fn key_ask(s: &State, a: &Value) -> El {
    let id = field(a, "id").to_owned();
    let (page, reads) = (field(a, "page"), field(a, "keyName"));
    let change = a["change"] == true;
    let can = if change { "use" } else { "read" };
    match field(a, "state") {
        "allowed" => return answered(&id, &format!("{page} can {can} {reads}"), true),
        "declined" => return answered(&id, &format!("{page} can’t {can} {reads}"), false),
        _ => (),
    }
    let title = format!("Let {page} {can} {reads}");
    let key = format!("key/{id}");
    let wrong = s.sharing.wrong.get(&key);
    let about = wrong.map_or(
        if change {
            "With the key you saved. It can change things there as you."
        } else {
            "With the key you saved. It can’t change anything."
        },
        String::as_str,
    );
    let tone = if wrong.is_some() { AMBER } else { MUTED };
    let going = s.busy_with(&key) || !s.online;
    let (yes, no) = (id.clone(), id.clone());
    card(&id, &title)
        .child(top(vault::tile(reads, 32.), &title, about, tone))
        .child(
            line()
                .gap(8.)
                .child(
                    act(format!("page-key-yes-{id}"), "Allow", true)
                        .disabled(going)
                        .on_press(move |s: &mut State| s.decide_page_key(&yes, true)),
                )
                .child(
                    act(format!("page-key-no-{id}"), "Not now", false)
                        .disabled(going)
                        .on_press(move |s: &mut State| s.decide_page_key(&no, false)),
                ),
        )
}

/// What waits on the person because a page is shared: what people wrote, the newest first, and what they can't see yet.
pub(crate) fn waits(s: &State) -> Vec<(&Value, &Value)> {
    let of = |v: &Value| s.artifact(field(v, "artifactId"));
    let mut talks: Vec<_> = (s.sharing.talks.iter())
        .filter(|t| on_you(t))
        .map(|t| (of(t), t))
        .filter(|(a, _)| !a.is_null())
        .collect();
    talks.sort_by_key(|(_, t)| -steps::millis(field(t, "at")).unwrap_or(0));
    let held = (s.sharing.all.iter())
        .filter(|h| !rows(&h["held"]).is_empty())
        .map(|h| (of(h), h))
        .filter(|(a, _)| !a.is_null());
    let asked = (s.sharing.all.iter())
        .flat_map(|h| {
            (rows(&h["asked"]).iter())
                .filter(move |x| limits::leads(h, x))
                .map(move |x| (of(h), x))
        })
        .filter(|(a, _)| !a.is_null());
    asked.chain(talks).chain(held).collect()
}
/// One of them in the library, answered right there.
pub(super) fn waiting(s: &State, a: &Value, v: &Value, w: f32) -> El {
    let shell = |key: String, aloud: String| {
        col()
            .key(key)
            .role("group")
            .label(aloud)
            .w(w)
            .px(14.)
            .py(12.)
            .gap(10.)
            .radius(12.)
            .continuous_corners()
            .fill(veil(0.055))
            .border(0.5, veil(0.09))
    };
    let said = |words: &str, about: &str| {
        col()
            .w(0.)
            .grow(1.)
            .shrink()
            .min_w(0.)
            .gap(1.)
            .child(
                text(words.to_owned())
                    .font(TextStyle::new(14., 450.).lh(19.))
                    .color(ink(WHITE))
                    .w_full()
                    .wrap(),
            )
            .child(label(about, 12.5, 430., MUTED))
    };
    let of = field(a, "id").to_owned();
    if v["action"].is_string() {
        return limits::wish(
            s,
            a,
            v,
            shell(
                format!("asked-{}", field(v, "id")),
                limits::says(s.share(&of), v),
            ),
        );
    }
    if let Some((what, title, about)) = holds(s, v) {
        let (yes, no) = held_acts(s, v, &of);
        let wrong = s.sharing.wrong.get(&format!("update/{of}"));
        return shell(format!("held-{of}"), title.clone())
            .child(
                line()
                    .w_full()
                    .gap(11.)
                    .child(vault::tile(field(&what, "name"), 26.))
                    .child(said(&title, &about))
                    .child(yes)
                    .child(no),
            )
            .children(wrong.map(|w| small(w.clone(), AMBER)));
    }
    let id = field(v, "id").to_owned();
    let (email, who, words, _) = last_words(v);
    let going = s.busy_with(&format!("talk/{id}")) || !s.online;
    let caret = format!("talk-box-{id}");
    let typed = s.sharing.replies.get(&id);
    let (ask, open, shut) = (id.clone(), id.clone(), id.clone());
    let show = id.clone();
    let asks = field(v, "state") == "asking";
    let instead = theirs_since(v);
    let agent = s.agent_of(&of);
    // What the agent asks, or couldn't do, is its to say.
    let theirs = (rows(&v["messages"])
        .iter()
        .rev()
        .take(if asks { 2000 } else { 1 }))
    .find(|m| field(m, "from") == "agent");
    let (words, about) = match theirs {
        Some(m) => {
            let by = plain(field(m, "name"));
            let about = match &instead {
                Some(_) => format!("{by}, on {} · {who}: {words}", name(a)),
                None => format!("{by}, for {who} on {}", name(a)),
            };
            (plain(field(m, "text")), about)
        }
        None => (words, format!("{who}, on {}", name(a))),
    };
    let face = match theirs {
        Some(_) => super::face(s, &agent, 1.8),
        None => person(&email, 26.),
    };
    let mut out = shell(format!("talk-{id}"), format!("{about}: {words}")).child(
        line()
            .w_full()
            .gap(11.)
            .child(face)
            .child(
                button(
                    said(&words, &about).w_full(),
                    format!("talk-open-{id}"),
                    format!("Open {}", name(a)),
                    false,
                )
                .w(0.)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .hover_fill(veil(0.))
                .press_fill(veil(0.))
                .on_press(move |s: &mut State| s.open_talk(&show)),
            )
            .children(thumb(s, a).filter(|_| asks))
            .children(
                (!matches!(field(v, "state"), "asking" | "working")).then(|| {
                    let again = field(v, "state") == "failed";
                    let words = if again {
                        "Try again".into()
                    } else {
                        s.ask_words(&of)
                    };
                    act(format!("talk-ask-{id}"), &words, true)
                        .disabled(going)
                        .on_press(move |s: &mut State| s.hand_talk(&ask))
                }),
            )
            .child(
                act(
                    format!("talk-reply-{id}"),
                    if asks { "Answer" } else { "Reply" },
                    false,
                )
                .disabled(going)
                .on_press(move |s: &mut State, tx: &mut Tx| {
                    if s.sharing.replies.remove(&open).is_none() {
                        s.sharing.replies.insert(open.clone(), Default::default());
                        tx.focus(caret.clone(), false)
                    }
                }),
            )
            .child(
                tool(
                    &format!("talk-close-{id}"),
                    "Done",
                    &CHECK,
                    false,
                    move |s| s.close_talk(&shut),
                )
                .disabled(going),
            ),
    );
    let answers = rows(&v["ask"]["answers"]);
    if asks && (!answers.is_empty() || instead.is_some()) {
        let mut all = row().w_full().wrap().gap(8.).pl(37.);
        for (i, words) in answers.iter().filter_map(Value::as_str).enumerate() {
            let (id, said) = (id.clone(), words.to_owned());
            all = all.child(
                act(format!("talk-pick-{id}-{i}"), &plain(words), false)
                    .disabled(going)
                    .on_press(move |s: &mut State| {
                        s.answer_talk(&id, &said, false);
                    }),
            )
        }
        if let Some(by) = &instead {
            let id = id.clone();
            let words = format!("Use {}’s answer", first(by));
            all = all.child(
                act(format!("talk-use-{id}"), &words, true)
                    .disabled(going)
                    .on_press(move |s: &mut State| s.use_words(&id)),
            )
        }
        out = out.child(all)
    }
    if let Some(t) = typed {
        let (edit, enter, press) = (id.clone(), id.clone(), id.clone());
        let ready = !t.text.trim().is_empty() && !going;
        out = out.child(
            line()
                .w_full()
                .pl(6.)
                .pr(4.)
                .py(4.)
                .radius(12.)
                .continuous_corners()
                .fill(ink(0).alpha(0.22))
                .border(0.5, veil(0.13))
                .child(
                    input(
                        t,
                        &format!("talk-box-{id}"),
                        &if asks {
                            "Say it your way".into()
                        } else {
                            format!("Reply to {who}")
                        },
                    )
                    .single_line()
                    .on_edit_opt(move |s: &mut State| s.sharing.replies.get_mut(&edit))
                    .on_submit(move |s: &mut State, _| s.send_reply(&enter)),
                )
                .child(send(&format!("talk-send-{id}"), "Send", ready, move |s| {
                    s.send_reply(&press)
                })),
        )
    }
    let wrong = s.sharing.wrong.get(&format!("talk/{id}"));
    out.children(wrong.map(|w| small(w.clone(), AMBER)))
}
/// The page it is about, small.
fn thumb(s: &State, a: &Value) -> Option<El> {
    let shot = (1..=number(&a["version"])).rev().find_map(|n| {
        match s.pictures.get(&artifact::picture(field(a, "id"), n)) {
            Some(super::viewer::Picture::Ready(p)) => Some(p),
            _ => None,
        }
    })?;
    Some(
        el().size(84., 52.)
            .shrink_by(0.)
            .radius(7.)
            .clip_rounded(7.)
            .fill(ink(0xffffff))
            .pixels_fit(shot, rune::SurfaceFit::Fill)
            .surface_anchor(rune::Align::Start, rune::Align::Start)
            .a11y_hidden(),
    )
}
impl State {
    fn send_reply(&mut self, id: &str) {
        let words = self
            .sharing
            .replies
            .get(id)
            .map(|t| t.text.clone())
            .unwrap_or_default();
        let t = find(&self.sharing.talks, id);
        if field(t, "state") == "asking" {
            self.answer_talk(id, &words, false);
        } else {
            self.reply(id, &words, false);
        }
    }
}
/// On a card in the library: who has it.
pub(super) fn has(s: &State, id: &str) -> Option<El> {
    let share = s.share(id);
    if share.is_null() || field(share, "state") == "stopping" {
        return None;
    }
    let all = emails(share);
    let (words, mark) = if open_to_all(share) || all.is_empty() {
        (
            "Anyone with the link can open it".to_owned(),
            icon(&CHAIN, 13.).color(ink(MUTED)),
        )
    } else {
        (
            format!("Shared with {}", names(&all)),
            heap(&all[..all.len().min(3)], 17., 0x1c1c1f),
        )
    };
    Some(
        row()
            .key(format!("library-shared-{id}"))
            .role("img")
            .label(words.clone())
            .help(words)
            .shrink_by(0.)
            .child(mark),
    )
}
/// Over the page: what the people it is shared with can't see yet.
pub(super) fn band(s: &State, d: &Desk) -> Option<(String, El)> {
    let share = s.share(&d.id);
    if d.earlier || d.sheet == Sheet::Share {
        return None;
    }
    if let Some(w) = s.sharing.undone.get(&d.id) {
        let of = d.id.clone();
        return Some((
            format!("That didn’t work: {w}"),
            act("undone-seen".into(), "OK", false).on_press(move |s: &mut State| {
                s.sharing.undone.remove(&of);
            }),
        ));
    }
    let (_, title, about) = holds(s, share)?;
    let (yes, no) = held_acts(s, share, &d.id);
    Some((
        format!("{title}. {about}."),
        line().gap(8.).child(no).child(yes),
    ))
}

/// Cloudflare as Settings lists it, once it has been connected: its account, how it is, and what is wrong with it.
pub(super) struct HostNow<'a> {
    pub account: &'a str,
    pub state: &'a str,
    pub problem: &'a str,
}
pub(super) fn host_now(s: &State) -> Option<HostNow<'_>> {
    let h = s.share_host();
    let (state, problem) = (field(h, "state"), field(h, "problem"));
    let known = matches!(state, "on" | "needs-signin") || !problem.is_empty();
    (known || s.step_for(&Want::Settings)).then(|| HostNow {
        account: field(h, "account"),
        state,
        problem,
    })
}
/// Are its steps open there, or did it say no?
pub(super) fn host_open(s: &State) -> bool {
    s.step_for(&Want::Settings) || s.sharing.wrong.contains_key("unhost")
}
pub(super) fn host_more(s: &State) -> El {
    let out = col().w_full().px(14.).py(12.).gap(10.);
    if s.step_for(&Want::Settings) {
        return out.children(steps_to(s));
    }
    // It can't go while pages live there.
    let (going, on): (Vec<_>, Vec<_>) =
        (s.sharing.all.iter()).partition(|x| field(x, "state") == "stopping");
    let title = |x: &Value| match name(s.artifact(field(x, "artifactId"))) {
        "" => "that page".to_owned(),
        n => n.to_owned(),
    };
    let words = match (on.as_slice(), going.as_slice()) {
        ([], []) => s.sharing.wrong.get("unhost").cloned().unwrap_or_default(),
        ([one], _) => format!("Stop sharing {} first", title(one)),
        ([], [one]) => format!("{} is still being taken away. Try again soon.", title(one)),
        ([], many) => format!(
            "{} pages are still being taken away. Try again soon.",
            many.len()
        ),
        (many, _) => format!("Stop sharing {} pages first", many.len()),
    };
    let row = line().w_full().gap(12.).child(
        small(words, AMBER)
            .role("status")
            .w(0.)
            .grow(1.)
            .shrink()
            .min_w(0.),
    );
    out.child(if on.is_empty() {
        row
    } else {
        row.child(
            act("share-pages".into(), "Open Artifacts", false).on_press(|s: &mut State| {
                s.sharing.wrong.remove("unhost");
                s.go(Page::Artifacts)
            }),
        )
    })
}
/// Leaving Settings forgets a key pasted there and not sent.
pub(super) fn close_host(s: &mut State) -> bool {
    let said = s.sharing.wrong.remove("unhost").is_some();
    if s.sharing.want != Some(Want::Settings) {
        return said;
    }
    s.sharing.want = None;
    s.sharing.pasting = false;
    s.sharing.key = TextEdit::default();
    s.sharing.wrong.remove("host");
    true
}
