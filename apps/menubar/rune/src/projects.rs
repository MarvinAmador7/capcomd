//! Where a new thread starts: a project the app knows, any other folder, or a new one named from the
//! words. A folder needs nothing first: capcomd keeps the agents' copy itself.
use super::*;
use rune::TextEdit;
use serde_json::{Value, json};

/// Why nothing can start in what was chosen.
#[derive(Debug, Clone, PartialEq)]
pub enum Hold {
    /// The home folder, or one that holds it.
    Home,
    /// More files than agents can be given: its name.
    Big(String),
    /// It isn't there any more: its name and the folder it was in.
    Moved(String, String),
}
/// Putting a folder on GitHub: what there is to say before it is done.
#[derive(Debug, Clone, Default)]
pub struct Hosting {
    pub path: String,
    /// The daemon's `publish-options`, once read.
    pub options: Value,
    pub account: usize,
    pub name: TextEdit,
    pub creating: bool,
}

/// Words a name does without.
const SMALL: &[&str] = &[
    "a", "an", "the", "for", "of", "to", "in", "on", "at", "by", "with", "and", "or", "my", "our",
    "your", "me", "us", "i", "we", "you", "it", "its", "is", "are", "be", "that", "this", "which",
    "one", "single", "some", "please", "can", "could", "would", "want", "need", "like", "lets",
    "let", "hi", "hey", "hello", "help", "from", "about", "very", "simple", "small", "tiny",
    "little", "new", "nice", "un", "una", "el", "la", "los", "las", "de", "del", "para", "con",
    "y", "mi", "por", "favor", "quiero", "necesito", "que",
];
const VERBS: &[&str] = &[
    "make",
    "build",
    "create",
    "write",
    "design",
    "add",
    "do",
    "start",
    "develop",
    "code",
    "draw",
    "generate",
    "give",
    "set",
    "up",
    "haz",
    "hazme",
    "crea",
    "crear",
    "hacer",
    "construye",
];
/// Kinds of thing. What it is for says more: "a page for a fig farm" is about figs.
const KINDS: &[&str] = &[
    "page",
    "website",
    "site",
    "app",
    "webpage",
    "landing",
    "web",
    "project",
    "tool",
    "program",
    "pagina",
    "página",
    "sitio",
    "aplicación",
    "proyecto",
];

/// A short name for a project from what was asked: "A page for a fig farm" is "fig-farm".
pub fn named(words: &str) -> String {
    let line = words.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let line = line.split(['.', ',', ';', ':', '?', '!', '(']).next();
    let all: Vec<String> = line
        .unwrap_or("")
        .split_whitespace()
        // People, skills and prices aren't what it is about.
        .filter(|w| !w.starts_with(['@', '/', '$', '#']))
        .flat_map(|w| w.split('/'))
        .map(|w| {
            w.chars()
                .filter(|c| c.is_alphanumeric() || *c == '-')
                .flat_map(char::to_lowercase)
                .collect()
        })
        .filter(|w: &String| !w.is_empty())
        .collect();
    let has = |list: &[&str], w: &String| list.contains(&w.as_str());
    let telling = |all: &[String]| -> Vec<String> {
        all.iter()
            .filter(|w| !has(SMALL, w))
            .skip_while(|w| has(VERBS, w))
            .cloned()
            .collect()
    };
    // A kind of thing, then what it is for: only the second names it.
    let after = all.iter().position(|w| w == "for" || w == "para");
    let subject = after.and_then(|at| {
        let before = telling(&all[..at]);
        let rest = telling(&all[at + 1..]);
        (!rest.is_empty() && before.iter().all(|w| has(KINDS, w))).then_some(rest)
    });
    let kept = subject.unwrap_or_else(|| telling(&all));
    let mut out = String::new();
    for w in kept.iter().take(3) {
        if !out.is_empty() && out.len() + w.len() > 28 {
            break;
        }
        if !out.is_empty() {
            out.push('-')
        }
        out.extend(w.chars().take(28))
    }
    out
}
/// A folder as people say it: "~/Documents/recipes".
pub fn tilde(path: &str) -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    match path.strip_prefix(&home) {
        Some(rest) if !home.is_empty() && (rest.is_empty() || rest.starts_with('/')) => {
            format!("~{rest}")
        }
        _ => path.to_owned(),
    }
}
fn parent(path: &str) -> String {
    tilde(
        path.trim_end_matches('/')
            .rsplit_once('/')
            .map_or("", |p| p.0),
    )
}

impl State {
    /// The name a new project gets: the one given by hand, else one from the words.
    pub fn fresh_name(&self) -> String {
        if self.fresh.is_empty() {
            named(&crate::view::skills::said(&self.goal))
        } else {
            self.fresh.clone()
        }
    }
    /// What the daemon knows of a project.
    pub fn listed(&self, path: &str) -> &Value {
        rows(&self.known["projects"])
            .iter()
            .find(|p| field(p, "path") == path)
            .unwrap_or(&Value::Null)
    }
    /// Is the chosen project only a folder, with no branches to speak of?
    /// Every project a thread can start in, the ones in use first: where it is, and its name.
    pub fn places(&self) -> Vec<(String, String)> {
        let mut used: Vec<String> = vec![];
        for r in &self.runs {
            let repo = field(r, "repo");
            if let Some(at) = self.checkout(crate::view::folder_name(repo), repo)
                && !used.contains(&at)
            {
                used.push(at)
            }
        }
        let mut all = self.homes();
        all.sort_by_key(|(path, _)| used.iter().position(|u| u == path).unwrap_or(usize::MAX));
        all
    }
    pub fn only_folder(&self) -> bool {
        // A checkout that isn't on GitHub could be one too; it is only when it was opened as one.
        self.facts["folder"]["opened"] == true || self.listed(&self.prefs.repo)["folder"] == true
    }
    /// The files agents won't see in the chosen project.
    pub fn secrets(&self) -> Vec<&str> {
        if !self.only_folder() {
            return vec![];
        }
        rows(&self.facts["folder"]["secrets"])
            .iter()
            .filter_map(Value::as_str)
            .collect()
    }
    /// What keeps a thread from starting.
    pub fn hold(&self) -> Option<Hold> {
        if self.held.is_some() {
            return self.held.clone();
        }
        let repo = &self.prefs.repo;
        let known = self.listed(repo);
        if known["missing"] == true {
            return Some(Hold::Moved(self.folder().into(), parent(repo)));
        }
        None
    }
    /// Back to a new project, keeping the words.
    pub fn new_project(&mut self) {
        self.select_repo(String::new())
    }
    /// Open a folder, whatever is in it. `allow`: the files that look secret agents may see all the same.
    pub fn open_folder(&mut self, path: &str, allow: Option<Vec<String>>) {
        let mut body = json!({"path":path});
        if let Some(allow) = allow {
            body["allow"] = json!(allow)
        }
        self.post(Action::Open(false), "projects/folder".into(), body)
    }
    /// The first message of a new project: its folder is made, then the thread starts in it.
    pub(crate) fn start_fresh(&mut self) {
        let name = match self.fresh_name() {
            name if name.is_empty() => "new-project".into(),
            name => name,
        };
        let mut body = json!({"name":name});
        if !self.prefs.projects_dir.is_empty() {
            body["parent"] = json!(self.prefs.projects_dir)
        }
        if let Some(limit) = self.prefs.limit() {
            body["budgetUsd"] = json!(limit)
        }
        self.post(Action::Open(true), "projects/folder".into(), body);
        self.starting = true;
        self.slow = false
    }
    pub(crate) fn opened(&mut self, v: &Value, begin: bool) {
        let root = field(&v["project"], "root").to_owned();
        if root.is_empty() {
            self.error = "capcomd didn’t say where the folder is".into();
            return;
        }
        self.select_repo(root);
        self.facts = json!({"configured":true,"folder":{"opened":true,"secrets":v["secrets"]}});
        self.repo_checked = true;
        self.get(Query::Known);
        if begin {
            self.start()
        }
    }
    /// A folder that was looked at and needs no setup: true when that is dealt with here.
    pub(crate) fn take_folder(&mut self, data: &Value) -> bool {
        let code = |c: &str| rows(&data["problems"]).iter().any(|p| p["code"] == c);
        let name = crate::view::folder_name(&self.inspected_path).to_owned();
        let hold = if code("home") {
            Hold::Home
        } else if data["folder"].is_null() {
            return false;
        } else if data["folder"]["tooBig"] == true {
            Hold::Big(name)
        } else {
            let root = match field(data, "root") {
                "" => self.inspected_path.clone(),
                root => root.to_owned(),
            };
            self.automatic = false;
            if data["configured"] == true {
                self.select_repo(root);
                self.facts = data.clone();
            } else {
                self.open_folder(&root, None)
            }
            return true;
        };
        self.select_repo(String::new());
        self.held = Some(hold);
        true
    }

    /// Say what putting the chosen folder on GitHub would do.
    pub fn offer_github(&mut self) {
        let path = self.prefs.repo.clone();
        self.hosting = Some(Hosting {
            path: path.clone(),
            ..Default::default()
        });
        self.get(Query::Hosting(path))
    }
    pub fn host_now(&mut self, visibility: &str) {
        let Some(h) = &mut self.hosting else { return };
        let owner = field(&h.options["accounts"][h.account], "login").to_owned();
        let body =
            json!({"path":h.path,"owner":owner,"name":h.name.text.trim(),"visibility":visibility});
        h.creating = true;
        self.post(Action::Host, "projects/publish".into(), body)
    }
    pub(crate) fn hosted(&mut self, result: Result<Value, String>) {
        let Some(h) = &mut self.hosting else { return };
        h.creating = false;
        let path = h.path.clone();
        match result {
            Ok(_) => {
                self.hosting = None;
                self.add_folder(&path)
            }
            Err(m) => self.error = m,
        }
    }
}
