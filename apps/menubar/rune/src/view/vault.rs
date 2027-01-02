//! Keys agents use without seeing them: the card an agent asks with, a key pasted into a message, and Settings, Keys.
//! A key goes from its box to the daemon and is forgotten here; nothing brings it back.
use super::artifact::{Call, act, below, spoke};
use super::branch_menu::CHECK;
use super::conversation::Turn;
use super::*;
use serde_json::json;
use std::collections::{HashMap, HashSet};

glyph!(
    KEY,
    "M8 12.500a4 4 0 1 0 0 8a4 4 0 1 0 0-8M11 13.500 19.500 5M15.500 9 18.500 12"
);
glyph!(LOCK, "M6 11H18V20H6ZM8.500 11V8a3.500 3.500 0 0 1 7 0V11");

/// A key found in a message that was about to go.
#[derive(Clone)]
pub struct Caught {
    /// The box it was in.
    pub place: (String, String),
    key: String,
    kind: &'static Shape,
}
/// A key being added in Settings.
#[derive(Default)]
pub struct Adding {
    pub name: TextEdit,
    pub site: TextEdit,
    pub key: TextEdit,
    pub everywhere: bool,
}
#[derive(Default)]
pub struct Vault {
    pub keys: Vec<Value>,
    pub asks: Vec<Value>,
    /// What is being pasted, by the request or the key it is for.
    pub typed: HashMap<String, TextEdit>,
    /// Requests that are for every project.
    everywhere: HashSet<String>,
    going: HashSet<String>,
    wrong: HashMap<String, String>,
    pub caught: Option<Caught>,
    /// The key that goes as it is, because the person said so.
    let_go: String,
    warned: String,
    /// A key saved before there was a project: the one about to start gets it.
    homeless: Option<String>,
    pub adding: Option<Adding>,
    /// The key whose details show in Settings.
    pub open: Option<String>,
}

/// How a service's keys look, and where they are for.
pub struct Shape {
    start: &'static str,
    least: usize,
    name: &'static str,
    site: &'static str,
    does: &'static str,
}
const fn shape(
    start: &'static str,
    least: usize,
    name: &'static str,
    site: &'static str,
    does: &'static str,
) -> Shape {
    Shape {
        start,
        least,
        name,
        site,
        does,
    }
}
static SHAPES: [Shape; 15] = [
    shape("re_", 24, "Resend", "api.resend.com", "Sends email"),
    shape("sk_live_", 24, "Stripe", "api.stripe.com", "Takes payments"),
    shape(
        "sk_test_",
        24,
        "Stripe test",
        "api.stripe.com",
        "Test payments",
    ),
    shape(
        "rk_live_",
        24,
        "Stripe restricted",
        "api.stripe.com",
        "Takes payments",
    ),
    shape(
        "rk_test_",
        24,
        "Stripe restricted test",
        "api.stripe.com",
        "Test payments",
    ),
    shape(
        "sk-ant-",
        40,
        "Anthropic",
        "api.anthropic.com",
        "Uses Claude",
    ),
    shape("sk-proj-", 40, "OpenAI", "api.openai.com", "Uses OpenAI"),
    shape(
        "sk-or-",
        40,
        "OpenRouter",
        "openrouter.ai",
        "Uses AI models",
    ),
    shape("ghp_", 36, "GitHub", "api.github.com", "Uses GitHub"),
    shape("github_pat_", 40, "GitHub", "api.github.com", "Uses GitHub"),
    shape("glpat-", 26, "GitLab", "gitlab.com", "Uses GitLab"),
    shape("xoxb-", 40, "Slack", "slack.com", "Uses Slack"),
    shape("xoxp-", 40, "Slack", "slack.com", "Uses Slack"),
    shape("SG.", 60, "SendGrid", "api.sendgrid.com", "Sends email"),
    shape(
        "hf_",
        34,
        "Hugging Face",
        "huggingface.co",
        "Uses Hugging Face",
    ),
];
/// The first key in a text. A word that only starts like one has no digit, or no letters in both cases.
pub fn spot(text: &str) -> Option<(&str, &'static Shape)> {
    text.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')))
        .map(|w| w.trim_end_matches(['.', '-']))
        .find_map(|w| {
            let kind = SHAPES.iter().find(|k| w.starts_with(k.start))?;
            let rest = &w[kind.start.len()..];
            let has = |f: fn(&char) -> bool| rest.chars().any(|c| f(&c));
            (w.len() >= kind.least
                && has(char::is_ascii_digit)
                && has(char::is_ascii_lowercase)
                && (has(char::is_ascii_uppercase) || rest.len() >= 32))
                .then_some((w, kind))
        })
}
fn id_of(kind: &Shape) -> String {
    kind.name.to_lowercase().replace(' ', "-")
}
/// Enough of it to know which one it is.
fn hint_of(key: &str, kind: &Shape) -> String {
    format!("{}••••••••{}", kind.start, &key[key.len() - 3..])
}
fn wipe(t: &mut TextEdit) {
    *t = TextEdit::default()
}

impl State {
    pub fn take_vault(&mut self, v: Value) {
        self.vault.keys = rows(&v["keys"]).to_vec();
        self.vault.asks = rows(&v["asks"]).to_vec();
        let Vault { asks, typed, .. } = &mut self.vault;
        typed.retain(|id, _| !id.starts_with("vka-") || field(find(asks, id), "state") == "asked")
    }
    pub(super) fn vault_called(&mut self, key: String, result: Result<Value, String>) {
        self.vault.going.remove(&key);
        match result {
            Ok(_) => {
                self.vault.wrong.remove(&key);
                if let Some(mut t) = self.vault.typed.remove(&key) {
                    wipe(&mut t)
                }
                if key == "add"
                    && let Some(mut a) = self.vault.adding.take()
                {
                    wipe(&mut a.key)
                }
                if key == "caught" {
                    self.saved_caught()
                }
            }
            Err(m) => {
                self.vault.wrong.insert(key, m);
            }
        }
        self.get(Query::Vault)
    }
    fn vault_send(&mut self, key: &str, method: &'static str, path: String, body: Value) {
        if self.vault.going.insert(key.into()) {
            self.vault.wrong.remove(key);
            self.call(Call::Vault(key.into()), method, path, body)
        }
    }
    fn answer_key(&mut self, ask: &str, allow: bool) {
        let a = find(&self.vault.asks, ask);
        let mut body = json!({"allow":allow});
        if allow {
            if field(a, "kind") != "widen" {
                let key = (self.vault.typed.get(ask)).map_or("", |t| t.text.trim());
                if key.is_empty() {
                    return;
                }
                body["value"] = json!(key)
            }
            if self.vault.everywhere.contains(ask) {
                body["everywhere"] = json!(true)
            }
        }
        self.vault_send(ask, "POST", format!("vault/asks/{}", seg(ask)), body)
    }
    fn replace_key(&mut self, id: &str) {
        let key = (self.vault.typed.get(id)).map_or("", |t| t.text.trim());
        if !key.is_empty() {
            let body = json!({"value":key});
            self.vault_send(id, "PATCH", format!("vault/keys/{}", seg(id)), body)
        }
    }
    fn add_key(&mut self) {
        let Some(a) = &self.vault.adding else { return };
        let (name, site, key) = (a.name.text.trim(), a.site.text.trim(), a.key.text.trim());
        if [name, site, key].iter().any(|t| t.is_empty()) {
            return;
        }
        let projects = if a.everywhere || self.prefs.repo.is_empty() {
            Value::Null
        } else {
            json!([self.prefs.repo])
        };
        let body = json!({"name":name,"sites":[site],"projects":projects,"value":key});
        self.vault_send("add", "POST", "vault/keys".into(), body)
    }
    /// A message with a key in it waits until the person says what to do with it. Whether it does.
    pub fn catch_key(&mut self, place: &(String, String), text: &str) -> bool {
        if !self.vault_known {
            return false;
        }
        let Some((key, kind)) = spot(text).filter(|(k, _)| *k != self.vault.let_go) else {
            self.vault.caught = None;
            return false;
        };
        self.vault.wrong.remove("caught");
        self.vault.caught = Some(Caught {
            place: place.clone(),
            key: key.into(),
            kind,
        });
        true
    }
    /// Words with a key in them, where there is no place to offer to save it: they stay unsent, once.
    pub fn has_key(&mut self, text: &str) -> bool {
        let Some((key, kind)) = spot(text).filter(|(k, _)| *k != self.vault.warned) else {
            return false;
        };
        self.error = format!(
            "That has a {} key in it, so it wasn’t sent. Save it in Settings, Keys, or send again to send it as it is.",
            kind.name
        );
        self.vault.warned = key.into();
        true
    }
    fn caught_text(&mut self, place: &(String, String)) -> Option<&mut TextEdit> {
        if *place == crate::files::goal() {
            Some(&mut self.goal)
        } else if let Some(t) = self.panes.tabs.get_mut(&place.1) {
            Some(&mut t.goal)
        } else {
            self.drafts.get_mut(place)
        }
    }
    fn send_caught(&mut self, place: &(String, String)) {
        if *place == crate::files::goal() {
            self.start()
        } else if self.panes.tabs.contains_key(&place.1) {
            self.start_tab(&place.1)
        } else {
            self.message(&place.1)
        }
    }
    fn save_caught(&mut self) {
        let Some(c) = self.vault.caught.clone() else {
            return;
        };
        let run = match self.panes.tabs.get(&c.place.1) {
            Some(tab) => &tab.run,
            None => &c.place.0,
        };
        let run = find(&self.runs, run);
        // The daemon knows a folder as the project its threads carry.
        let repo = if run.is_null() {
            self.prefs.repo.clone()
        } else {
            field(run, "repo").to_owned()
        };
        let id = id_of(c.kind);
        let had = find(&self.vault.keys, &id);
        // A key with that name gets this value; what it may do stays, with this project added.
        if !had.is_null() {
            let mut body = json!({"value":c.key});
            if let Some(all) = had["projects"].as_array()
                && !repo.is_empty()
                && !all.iter().any(|p| *p == repo)
            {
                let mut all = all.clone();
                all.push(json!(repo));
                body["projects"] = json!(all)
            }
            let path = format!("vault/keys/{}", seg(&id));
            return self.vault_send("caught", "PATCH", path, body);
        }
        if repo.is_empty() {
            self.vault.homeless = Some(id)
        }
        let projects: Vec<_> = Some(repo).filter(|r| !r.is_empty()).into_iter().collect();
        let body = json!({"name":c.kind.name,"does":c.kind.does,"sites":[c.kind.site],"projects":projects,"value":c.key});
        self.vault_send("caught", "POST", "vault/keys".into(), body)
    }
    /// The project that is starting may use the key its first words came with.
    pub fn key_joins(&mut self) {
        if let Some(id) = self.vault.homeless.take() {
            let body = json!({"projects":[self.prefs.repo]});
            self.vault_send(&id, "PATCH", format!("vault/keys/{}", seg(&id)), body)
        }
    }
    /// It is safe: its name takes its place, and the message goes.
    fn saved_caught(&mut self) {
        let Some(c) = self.vault.caught.take() else {
            return;
        };
        let name = format!("(my {} key, saved in the vault)", c.kind.name);
        if let Some(t) = self.caught_text(&c.place)
            && t.text.contains(&c.key)
        {
            let said = t.text.replace(&c.key, &name);
            wipe(t);
            t.text = said;
            self.send_caught(&c.place)
        }
    }
}

/// The little square with a service's letter.
pub(super) fn tile(name: &str, size: f32) -> El {
    let tone = match name.split(' ').next().unwrap_or("").to_lowercase().as_str() {
        "resend" => 0x0c0c0e,
        "cloudflare" => 0xc65a11,
        "stripe" => 0x5b52e0,
        "zoho" => 0xd23a2e,
        "github" => 0x24292f,
        "openai" => 0x0e8a6d,
        "anthropic" => 0xb8583a,
        _ => 0x55555a,
    };
    let letter = name
        .chars()
        .next()
        .unwrap_or('•')
        .to_uppercase()
        .to_string();
    row()
        .size(size, size)
        .center()
        .shrink_by(0.)
        .radius(size * 0.28)
        .continuous_corners()
        .fill(ink(tone))
        .child(label(letter, size * 0.5, 620., WHITE))
        .a11y_hidden()
}
fn list_of(v: &Value) -> String {
    let all: Vec<_> = rows(v).iter().filter_map(Value::as_str).collect();
    match all.as_slice() {
        [] => String::new(),
        [one] => (*one).into(),
        [first @ .., last] => format!("{} and {last}", first.join(", ")),
    }
}
/// Where a key is pasted: masked, and never read back.
fn field_for(s: &State, id: &str, hint: &str, go: fn(&mut State, &str)) -> El {
    let empty = TextEdit::default();
    let (at, sent) = (id.to_owned(), id.to_owned());
    line()
        .w_full()
        .px(6.)
        .radius(9.)
        .fill(ink(0).alpha(0.22))
        .border(0.5, veil(0.11))
        .child(
            input(
                s.vault.typed.get(id).unwrap_or(&empty),
                &format!("key-{id}"),
                hint,
            )
            .single_line()
            .secure()
            .on_edit(move |s: &mut State| s.vault.typed.entry(at.clone()).or_default())
            .on_submit(move |s: &mut State, _| go(s, &sent)),
        )
}
pub(super) fn quiet(glyph: &'static Icon, words: &str, tone: u32) -> El {
    line()
        .gap(7.)
        .child(icon(glyph, 14.).color(ink(tone)))
        .child(label(words, 12.5, 450., tone).shrink().min_w(0.))
}

/// What sits in a thread about keys: the requests, and the keys its agents made.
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
    let mine = |v: &Value| field(v, "runId") == run && (root || field(v, "agentId") == agent);
    let place = |when: &str| {
        let when = steps::millis(when).unwrap_or(0);
        let under = all
            .iter()
            .position(|t| {
                spoke(t) && matches!(t, Turn::Said(v) if steps::millis(field(v, "at")).unwrap_or(0) >= when)
            })
            .unwrap_or(last);
        below(all, under)
    };
    let mut out: Vec<_> = (s.vault.asks.iter().filter(|a| mine(a)))
        .map(|a| (place(field(a, "at")), request(s, a)))
        .collect();
    out.extend(s.vault.keys.iter().filter(|k| mine(&k["by"])).map(|k| {
        let words = format!(
            "{} saved a {} key",
            field(&k["by"], "name"),
            field(k, "name")
        );
        let line = quiet(&KEY, &words, MUTED).key(format!("made-{}", field(k, "id")));
        (place(field(k, "createdAt")), line.h(24.).px(2.))
    }));
    out
}
/// An agent asks for a key.
fn request(s: &State, a: &Value) -> El {
    let id = field(a, "id").to_owned();
    let name = field(a, "name");
    let kind = field(a, "kind");
    match field(a, "state") {
        "allowed" => {
            let done = if kind == "widen" { "allowed" } else { "saved" };
            return quiet(&CHECK, &format!("{name} key {done}"), MUTED)
                .key(format!("ask-{id}"))
                .h(24.)
                .px(2.);
        }
        "declined" => {
            return quiet(&CLOSE, &format!("No {name} key"), DIM)
                .key(format!("ask-{id}"))
                .h(24.)
                .px(2.);
        }
        _ => (),
    }
    let run = field(a, "runId");
    let agent = find(s.crew(run), field(a, "agentId"));
    let who = match field(agent, "called") {
        "" => "The agent",
        called => called,
    };
    let sites = list_of(&a["sites"]);
    let project = folder_name(field(a, "project"));
    let does = field(a, "does");
    let key = find(&s.vault.keys, field(a, "key"));
    let joins = (key["projects"].as_array())
        .is_none_or(|all| !all.iter().any(|p| *p == a["project"]))
        && !(key["projects"].is_null() && !key.is_null());
    let (title, about) = match kind {
        "replace" => (
            format!("New {name} key"),
            match (key["refusedAt"].is_null(), sites.is_empty()) {
                (false, false) => format!("{name} refused the last one. Only through {sites}"),
                (false, true) => format!("{name} refused the last one"),
                (true, false) => {
                    format!("{who} says the last one stopped working. Only through {sites}")
                }
                (true, true) => format!("{who} says the last one stopped working"),
            },
        ),
        // All it adds: the sites, and this project when the key isn’t in it yet.
        "widen" => {
            let mut adds = vec![];
            if !sites.is_empty() {
                adds.push(format!("through {sites}"))
            }
            if joins {
                adds.push(format!("in {project}"))
            }
            let adds = if adds.is_empty() {
                "for a command to use".into()
            } else {
                adds.join(", and ")
            };
            (format!("{name} key"), format!("Also {adds}"))
        }
        _ => (
            format!("{name} key"),
            match (does.is_empty(), sites.is_empty()) {
                (false, false) => format!("{does}, only through {sites}"),
                (true, false) => format!("Only through {sites}"),
                (false, true) => does.into(),
                (true, true) => "Only for the command it runs".into(),
            },
        ),
    };
    let wrong = s.vault.wrong.get(&id);
    let pastes = kind != "widen";
    let mut out = super::artifact::boxed(format!("ask-{id}"), &title)
        .padding(13.)
        .gap(11.)
        .child(
            row()
                .w_full()
                .gap(11.)
                .items_start()
                .child(tile(name, 32.))
                .child(
                    col()
                        .w(0.)
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .gap(2.)
                        .child(label(title, 13.5, 580., WHITE))
                        .child(
                            text(wrong.cloned().unwrap_or(about))
                                .font(TextStyle::new(12.5, 430.).lh(18.))
                                .color(ink(if wrong.is_some() { AMBER } else { MUTED }))
                                .w_full()
                                .wrap(),
                        ),
                ),
        );
    if pastes {
        let hint = if kind == "replace" {
            "Paste the new key"
        } else {
            "Paste the key"
        };
        out = out.child(field_for(s, &id, hint, |s, id| s.answer_key(id, true)))
    }
    let empty = pastes && (s.vault.typed.get(&id)).is_none_or(|t| t.text.trim().is_empty());
    let going = s.vault.going.contains(&id) || !s.online;
    let (yes, no) = (id.clone(), id.clone());
    let does_it = match kind {
        "replace" => "Replace",
        "widen" => "Allow",
        _ => "Save",
    };
    let mut acts = line()
        .w_full()
        .gap(8.)
        .child(
            act(format!("key-yes-{id}"), does_it, true)
                .disabled(empty || going)
                .on_press(move |s: &mut State| s.answer_key(&yes, true)),
        )
        .child(
            act(format!("key-no-{id}"), "Not now", false)
                .disabled(going)
                .on_press(move |s: &mut State| s.answer_key(&no, false)),
        );
    if kind == "new" {
        let all = s.vault.everywhere.contains(&id);
        let words = if all {
            "In every project".to_owned()
        } else {
            format!("Only in {project}")
        };
        let at = id.clone();
        acts = acts.child(space()).child(
            button(
                line().h(28.).px(7.).child(label(&words, 12.5, 450., MUTED)),
                format!("key-where-{id}"),
                "Every project may use it",
                false,
            )
            .role("switch")
            .checked(all)
            .radius(7.)
            .help(if all {
                "Press to keep it to this project"
            } else {
                "Press to let every project use it"
            })
            .on_press(move |s: &mut State| {
                if !s.vault.everywhere.remove(&at) {
                    s.vault.everywhere.insert(at.clone());
                }
            }),
        )
    }
    out = out.child(acts);
    let reads = a["readable"] == true || key["readable"] == true;
    out.child(el().w_full().h(0.5).fill(veil(0.1)))
        .child(if reads {
            quiet(&KEY, &format!("{who} will be able to read this one"), AMBER)
        } else {
            quiet(&LOCK, &format!("{who} uses it without seeing it"), MUTED)
        })
}

/// Under a message that has a key in it.
pub(super) fn caught(s: &State, place: &(String, String)) -> Option<El> {
    let c = s.vault.caught.as_ref().filter(|c| c.place == *place)?;
    let going = s.vault.going.contains("caught");
    let had = !find(&s.vault.keys, &id_of(c.kind)).is_null();
    let wrong = s.vault.wrong.get("caught");
    let words = match wrong {
        Some(w) => w.clone(),
        None if had => format!(
            "You already have a {} key  {}",
            c.kind.name,
            hint_of(&c.key, c.kind)
        ),
        None => format!("That’s a key  {}", hint_of(&c.key, c.kind)),
    };
    let send = place.clone();
    Some(
        line()
            .key("caught-key")
            .role("group")
            .label("That’s a key")
            .w_full()
            .gap(8.)
            .px(9.)
            .py(5.)
            .child(icon(&KEY, 15.).color(ink(AMBER)))
            .child(
                label(
                    words,
                    13.,
                    480.,
                    if wrong.is_some() { AMBER } else { WHITE },
                )
                .shrink()
                .min_w(0.),
            )
            .child(space())
            .child(
                act("key-send-anyway".into(), "Send anyway", false)
                    .disabled(going)
                    .on_press(move |s: &mut State| {
                        if let Some(c) = s.vault.caught.take() {
                            s.vault.let_go = c.key
                        }
                        s.send_caught(&send)
                    }),
            )
            .child(
                act(
                    "key-save-it".into(),
                    if had { "Replace it" } else { "Save it" },
                    true,
                )
                .disabled(going || !s.online)
                .on_press(State::save_caught),
            ),
    )
}

/// When a key was last of use, for a list.
pub(super) fn used(k: &Value) -> String {
    if !k["refusedAt"].is_null() {
        return "Refused".into();
    }
    match steps::millis(field(&k["last"], "at")) {
        Some(at) => tasks::ago(steps::now() - at),
        None => "Never used".into(),
    }
}
pub(super) fn about(k: &Value) -> String {
    let by = field(&k["by"], "name");
    if k["readable"] == true {
        "Agents’ commands can read this one".into()
    } else if !by.is_empty() {
        format!("Made by {by}")
    } else if !field(k, "does").is_empty() {
        field(k, "does").into()
    } else {
        format!("Only through {}", list_of(&k["sites"]))
    }
}
/// A key in Settings: its line, and what opens under it.
pub(super) fn setting(s: &State, id: &str) -> El {
    let k = find(&s.vault.keys, id);
    let open = s.vault.open.as_deref() == Some(id);
    let title = format!("{} key", field(k, "name"));
    let me = id.to_owned();
    let refused = !k["refusedAt"].is_null();
    let mut out = col().w_full().child(
        button(
            line()
                .w_full()
                .min_h(54.)
                .px(14.)
                .py(8.)
                .gap(12.)
                .child(tile(field(k, "name"), 30.))
                .child(
                    col()
                        .gap(1.)
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .child(label(&title, 13.5, 430., WHITE))
                        .child(label(about(k), 12.5, 420., MUTED)),
                )
                .child(label(
                    used(k),
                    13.,
                    420.,
                    if refused { AMBER } else { MUTED },
                ))
                .child(icon(if open { &DOWN } else { &RIGHT }, 13.).color(ink(MUTED))),
            format!("vault-{id}"),
            &title,
            false,
        )
        .radius(0.)
        .expanded(open)
        .on_press(move |s: &mut State| {
            let was = s.vault.open.take();
            s.sure = None;
            if let Some(mut t) = was.as_ref().and_then(|id| s.vault.typed.remove(id)) {
                wipe(&mut t)
            }
            s.vault.open = (was.as_ref() != Some(&me)).then(|| me.clone())
        }),
    );
    if !open {
        return out;
    }
    let projects = match k["projects"].as_array() {
        None => "All".to_owned(),
        Some(p) if p.is_empty() => "None yet".into(),
        Some(p) => p
            .iter()
            .map(|p| folder_name(p.as_str().unwrap_or("")).to_owned())
            .collect::<Vec<_>>()
            .join(", "),
    };
    let last = &k["last"];
    let last = match field(last, "by") {
        "" => used(k),
        by => format!(
            "{}, by {by}",
            tasks::ago(steps::now() - steps::millis(field(last, "at")).unwrap_or(0))
        ),
    };
    let sites = list_of(&k["sites"]);
    let mut facts = vec![
        (
            "Used at",
            if sites.is_empty() {
                "Only in commands".into()
            } else {
                sites
            },
        ),
        ("Projects", projects),
        ("Last used", last),
    ];
    if refused {
        facts.push(("Problem", "The service refused it. Replace it.".into()))
    }
    let mut more = col().w_full().pl(56.).pr(14.).pb(13.).gap(10.);
    for (name, value) in facts {
        more = more.child(
            row()
                .w_full()
                .child(label(name, 13., 420., MUTED).w(104.).shrink_by(0.))
                .child(
                    text(value)
                        .font(TextStyle::new(13., 430.).lh(18.))
                        .color(ink(WHITE))
                        .w(0.)
                        .grow(1.)
                        .wrap(),
                ),
        )
    }
    let going = s.vault.going.contains(id) || !s.online;
    if let Some(w) = s.vault.wrong.get(id) {
        more = more.child(label(w, 12.5, 430., AMBER))
    }
    let removing = s.sure.as_deref() == Some("vault-remove");
    if s.vault.typed.contains_key(id) {
        more = more.child(field_for(s, id, "Paste the new key", State::replace_key));
        let empty = s.vault.typed[id].text.trim().is_empty();
        let (yes, no) = (id.to_owned(), id.to_owned());
        more = more.child(
            line()
                .gap(8.)
                .child(
                    act("vault-replace-yes".into(), "Replace", true)
                        .disabled(empty || going)
                        .on_press(move |s: &mut State| s.replace_key(&yes)),
                )
                .child(act("vault-replace-no".into(), "Cancel", false).on_press(
                    move |s: &mut State| {
                        if let Some(mut t) = s.vault.typed.remove(&no) {
                            wipe(&mut t)
                        }
                    },
                )),
        )
    } else if removing {
        let gone = id.to_owned();
        more = more
            .child(
                text("Agents can’t use it any more. The service still takes it until you delete it there too.")
                    .font(TextStyle::new(12.5, 430.).lh(18.))
                    .color(ink(AMBER))
                    .w_full()
                    .wrap(),
            )
            .child(
                line()
                    .gap(8.)
                    .child(
                        act("vault-remove-yes".into(), "Remove", true)
                            .disabled(going)
                            .on_press(move |s: &mut State| {
                                s.sure = None;
                                s.vault_send(&gone, "DELETE", format!("vault/keys/{}", seg(&gone)), Value::Null)
                            }),
                    )
                    .child(
                        act("vault-remove-no".into(), "Cancel", false)
                            .on_press(|s: &mut State| s.sure = None),
                    ),
            )
    } else {
        let new = id.to_owned();
        let caret = format!("key-{id}");
        more = more.child(
            line()
                .gap(8.)
                .child(act("vault-replace".into(), "Replace…", false).on_press(
                    move |s: &mut State, tx: &mut Tx| {
                        s.vault.typed.insert(new.clone(), TextEdit::default());
                        tx.focus(caret.clone(), false)
                    },
                ))
                .child(
                    act("vault-remove".into(), "Remove…", false)
                        .on_press(|s: &mut State| s.sure = Some("vault-remove".into())),
                ),
        )
    }
    out = out.child(more);
    out
}
/// Where a key is added by hand.
pub(super) fn adding(s: &State) -> El {
    let Some(a) = &s.vault.adding else {
        return el();
    };
    let boxed = |name: &str, field: El| {
        line()
            .w_full()
            .gap(10.)
            .child(label(name, 13., 420., MUTED).w(64.).shrink_by(0.))
            .child(
                line()
                    .w(0.)
                    .grow(1.)
                    .px(4.)
                    .radius(8.)
                    .fill(ink(0).alpha(0.2))
                    .child(
                        field
                            .single_line()
                            .on_submit(|s: &mut State, _| s.add_key()),
                    ),
            )
    };
    let ready = [&a.name, &a.site, &a.key]
        .iter()
        .all(|t| !t.text.trim().is_empty());
    let going = s.vault.going.contains("add") || !s.online;
    let mut out = col()
        .w_full()
        .padding(14.)
        .gap(9.)
        .child(boxed(
            "Service",
            input(&a.name, "vault-name", "Resend")
                .label("Service")
                .on_edit_opt(|s: &mut State| s.vault.adding.as_mut().map(|a| &mut a.name)),
        ))
        .child(boxed(
            "Site",
            input(&a.site, "vault-site", "api.resend.com")
                .label("The site its requests go to")
                .on_edit_opt(|s: &mut State| s.vault.adding.as_mut().map(|a| &mut a.site)),
        ))
        .child(boxed(
            "Key",
            input(&a.key, "vault-key", "Paste the key")
                .label("Key")
                .secure()
                .on_edit_opt(|s: &mut State| s.vault.adding.as_mut().map(|a| &mut a.key)),
        ));
    if let Some(w) = s.vault.wrong.get("add") {
        out = out.child(
            text(w.clone())
                .font(TextStyle::new(12.5, 430.).lh(18.))
                .color(ink(AMBER))
                .w_full()
                .wrap(),
        )
    }
    let every = a.everywhere || s.prefs.repo.is_empty();
    let whose = if every {
        "In every project".to_owned()
    } else {
        format!("Only in {}", folder_name(&s.prefs.repo))
    };
    out.child(
        line()
            .w_full()
            .gap(8.)
            .child(
                act("vault-add-yes".into(), "Save", true)
                    .disabled(!ready || going)
                    .on_press(State::add_key),
            )
            .child(
                act("vault-add-no".into(), "Cancel", false).on_press(|s: &mut State| {
                    if let Some(mut a) = s.vault.adding.take() {
                        wipe(&mut a.key)
                    }
                    s.vault.wrong.remove("add");
                }),
            )
            .child(space())
            .child(
                button(
                    line().h(28.).px(7.).child(label(whose, 12.5, 450., MUTED)),
                    "vault-add-where",
                    "Every project may use it",
                    false,
                )
                .role("switch")
                .checked(every)
                .radius(7.)
                .disabled(s.prefs.repo.is_empty())
                .on_press(|s: &mut State| {
                    if let Some(a) = &mut s.vault.adding {
                        a.everywhere = !a.everywhere
                    }
                }),
            ),
    )
}
/// Leaving the page forgets what was pasted and not saved.
pub fn leave(s: &mut State) {
    share::close_host(s);
    s.vault.open = None;
    if let Some(mut a) = s.vault.adding.take() {
        wipe(&mut a.key)
    }
    s.vault.typed.retain(|id, t| {
        let stays = id.starts_with("vka-");
        if !stays {
            wipe(t)
        }
        stays
    })
}
