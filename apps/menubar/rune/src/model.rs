use crate::client;
use crate::view::skills::{picked, said};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use rune::TextEdit;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::time::Instant;
use tokio::sync::mpsc::UnboundedSender;

pub fn seg(s: &str) -> String {
    const SET: &percent_encoding::AsciiSet =
        &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.');
    utf8_percent_encode(s, SET).to_string()
}
pub fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
pub fn rows(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
pub fn title(v: &Value) -> &str {
    ["title", "goal", "label", "name", "profile", "id"]
        .iter()
        .map(|k| field(v, k))
        .find(|s| !s.is_empty())
        .unwrap_or("Untitled")
}
/// An agent by the name the user gave its profile, with its part; else by its part alone.
pub fn who(a: &Value) -> &str {
    let named = field(a, "who");
    if named.is_empty() { title(a) } else { named }
}
/// The profiles `capcomd setup` writes. They say what someone does, not who it is.
const STOCK: [&str; 8] = [
    "planner",
    "lead",
    "worker",
    "reviewer",
    "claude-worker",
    "codex-worker",
    "fx-worker",
    "context-consolidator",
];
/// Did the user make this profile, or did setup?
pub fn made(profile: &str) -> bool {
    !profile.is_empty() && !STOCK.contains(&profile)
}
/// What is open on a member's page.
#[derive(Default)]
pub struct MemberOpen {
    /// Its file changed while the user was writing: the page asks which one to keep.
    pub clash: bool,
    /// Its soul was saved from here.
    pub saved: bool,
    pub reads: bool,
    /// Which of the things it reads is open.
    pub read: Option<String>,
    pub settings: bool,
    /// The settings hardly anybody changes.
    pub rest: bool,
    pub work: bool,
}
/// A profile's value as a person types it: a list with commas, a time in minutes.
pub fn typed(f: &Value) -> String {
    let value = field(f, "value");
    match field(f, "type") {
        "list" => serde_json::from_str::<Vec<String>>(value)
            .map_or_else(|_| value.into(), |l| l.join(", ")),
        "number" if timed(f) => value
            .parse::<f64>()
            .map_or_else(|_| value.into(), |ms| (ms / 60_000.).to_string()),
        _ => value.into(),
    }
}
/// The words of a soul to show and edit: a first draft when it has none.
pub fn soul_text(d: &Value) -> &str {
    d["text"]
        .as_str()
        .or(d["starter"].as_str())
        .unwrap_or_default()
}
pub fn timed(f: &Value) -> bool {
    field(f, "id").ends_with("Ms")
}
/// And back, as the daemon takes it. What isn't a number goes as it is, for the daemon to refuse.
pub fn written(f: &Value, text: &str) -> String {
    match field(f, "type") {
        "list" => json!(listed(text)).to_string(),
        "number" if timed(f) => text.trim().parse::<f64>().map_or_else(
            |_| text.into(),
            |min| ((min * 60_000.).round() as i64).to_string(),
        ),
        "number" => text.trim().into(),
        _ => text.into(),
    }
}
/// The parts of a list. A comma inside brackets belongs to its part: `Bash(git add, git diff)`.
pub fn listed(text: &str) -> Vec<String> {
    let (mut out, mut depth) = (vec![String::new()], 0);
    for c in text.chars() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' | '\n' if depth <= 0 => {
                out.push(String::new());
                continue;
            }
            _ => (),
        }
        out.last_mut().unwrap().push(c)
    }
    out.iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect()
}
/// What a profile is called: "Selene" of "Selene · Planner".
pub fn called(p: &Value) -> &str {
    match title(p).split(" · ").next().unwrap_or_default() {
        "planner" => "Planner",
        name => name,
    }
}
/// And what it does: the rest of its title, else its description.
pub fn role(p: &Value) -> &str {
    title(p)
        .split_once(" · ")
        .map_or_else(|| field(p, "description"), |t| t.1)
}
/// Someone a message may name: who they are, and their agent in this thread, if they are in it.
pub struct Person {
    pub name: String,
    pub profile: String,
    pub role: String,
    pub agent: Value,
}
fn folk(team: &Value, crew: &[Value]) -> Vec<Person> {
    rows(&team["profiles"])
        .iter()
        .filter(|p| !field(p, "title").is_empty() || made(field(p, "name")))
        .map(|p| {
            let theirs = || {
                crew.iter()
                    .filter(|a| field(a, "profile") == field(p, "name"))
            };
            Person {
                name: called(p).to_owned(),
                profile: field(p, "name").to_owned(),
                role: role(p).to_owned(),
                // At work before finished: that is who a mention means.
                agent: theirs()
                    .find(|a| field(a, "status") == "running")
                    .or_else(|| theirs().next())
                    .unwrap_or(p)
                    .clone(),
            }
        })
        .collect()
}
/// Has it only talked with the user, who wrote to it by name? Then it is someone in the conversation,
/// not a piece of work.
pub fn talks(a: &Value) -> bool {
    a["direct"] == true
        && matches!(field(a, "status"), "pending" | "running" | "done")
        && field(&a["result"], "commit").is_empty()
}
/// Whom a message is written to: the people it opens with, after a greeting at most ("Hey @Nova,
/// @Alba …"). Nobody when it names whoever leads there, or someone else further on: "@Alba write it,
/// @Nova check it" is for whoever leads to arrange.
pub fn addressed(people: &[Person], lead: &str, text: &str) -> Vec<String> {
    let tag = |at: &str| {
        let said = at.strip_prefix('@')?;
        people
            .iter()
            .filter(|p| {
                said.get(..p.name.len())
                    .is_some_and(|s| s.eq_ignore_ascii_case(&p.name))
                    && !said[p.name.len()..]
                        .starts_with(|c: char| c.is_alphanumeric() || matches!(c, '_' | '-'))
            })
            .max_by_key(|p| p.name.len())
    };
    let gap = |c: char| c.is_whitespace() || matches!(c, ',' | '&' | '!' | ':');
    let mut rest = text.trim_start();
    let first = rest.split(gap).next().unwrap_or_default();
    if ["hey", "hi", "hello", "ok", "okay", "hola"].contains(&first.to_lowercase().as_str()) {
        rest = rest[first.len()..].trim_start_matches(gap)
    }
    let mut to: Vec<String> = vec![];
    while let Some(p) = tag(rest) {
        if !to.contains(&p.profile) {
            to.push(p.profile.clone())
        }
        rest = rest[1 + p.name.len()..].trim_start_matches(gap);
        if let Some(more) = rest.strip_prefix("and ").map(str::trim_start)
            && tag(more).is_some()
        {
            rest = more
        }
    }
    let others = rest
        .match_indices('@')
        .any(|(i, _)| tag(&rest[i..]).is_some());
    if others || to.iter().any(|p| p == lead) {
        to.clear()
    }
    to
}
/// Is it one of a swarm: more than three of a profile, brought in by the same agent? Then its part
/// tells it apart, and a name repeated down the list doesn't.
pub fn swarming(agents: &[Value], a: &Value) -> bool {
    !field(a, "parent").is_empty()
        && !field(a, "profile").is_empty()
        && agents
            .iter()
            .filter(|b| b["parent"] == a["parent"] && b["profile"] == a["profile"])
            .count()
            > 3
}
/// Give agents the name and face of their profile, as the project's team has them now.
fn christen(agents: &mut [Value], team: &Value) {
    let swarm: Vec<bool> = agents.iter().map(|a| swarming(agents, a)).collect();
    for (a, swarm) in agents.iter_mut().zip(swarm) {
        let profile = field(a, "profile").to_owned();
        let Some(p) = rows(&team["profiles"])
            .iter()
            .find(|p| !profile.is_empty() && field(p, "name") == profile)
        else {
            continue;
        };
        let part = field(a, "title");
        // The name the user gave it; a profile they made has at least its own.
        let name = match field(p, "title") {
            _ if swarm && !part.is_empty() => "",
            "" if made(&profile) => &profile,
            "" => "",
            _ => called(p),
        };
        a["who"] = json!(match (name, part) {
            ("", _) => String::new(),
            (_, "") => name.into(),
            _ if part == name || part == profile || field(a, "parent").is_empty() => name.into(),
            _ => format!("{name} · {part}"),
        });
        a["called"] = json!(name);
        if p.get("avatarSeed").is_some() {
            a["avatarSeed"] = p["avatarSeed"].clone();
            a["avatarParts"] = p["avatarParts"].clone()
        }
    }
}
fn tag(body: &mut Value, to: Vec<String>) {
    if !to.is_empty() {
        body["tag"] = json!(to)
    }
}
pub fn find<'a>(items: &'a [Value], id: &str) -> &'a Value {
    items
        .iter()
        .find(|v| field(v, "id") == id)
        .unwrap_or(&Value::Null)
}
pub fn requester(ask: &Value) -> &str {
    let a = field(&ask["requestedBy"], "agentId");
    if a.is_empty() {
        field(ask, "agentId")
    } else {
        a
    }
}
pub fn active(v: &Value) -> bool {
    v["archived"] != true && matches!(field(v, "state"), "new" | "running" | "paused")
}
/// A run the daemon accepted whose process hasn't registered it yet.
pub fn starting(v: &Value) -> bool {
    field(v, "state") == "starting"
}
/// Why a run ended before any agent ran; None while one may still come.
pub fn stopped(v: &Value) -> Option<&str> {
    let reason = field(v, "reason");
    match field(v, "state") {
        _ if !reason.is_empty() => Some(reason),
        "failed" => Some("capcomd didn't say why."),
        "cancelled" => Some("It was stopped before an agent started."),
        _ => None,
    }
}
/// Longer than any start takes: the run's process is gone and left no record.
const START_LIMIT: std::time::Duration = std::time::Duration::from_secs(180);
pub fn agent_path(run: &str, id: &str) -> String {
    format!("runs/{}/agents/{}", seg(run), seg(id))
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Query {
    Runs,
    Known,
    /// What every thread is doing or came back with.
    Feed,
    Options(String),
    Branches(String),
    Inspect(String),
    /// What putting a folder on GitHub would do.
    Hosting(String),
    Profile(String, String, &'static str),
    Profiles(String),
    /// What moving the project's prompts into souls would do.
    Souls(String),
    /// The soul an agent started with: run, agent, its project.
    AgentSoul(String, String, String),
    Agents(String),
    Thread(String, String, Option<u64>),
    Updates(String, String, u64),
    /// What was said to the run's agents, after a sequence number.
    Messages(String, u64),
    Detail(String, &'static str),
    Info(&'static str),
    /// The skills an agent of a project can use.
    Skills(String),
    /// One of them to read, or a file it comes with: project, skill, file.
    Skill(String, String, String),
    /// The lines of a text file attached as evidence.
    Slice(String),
    /// What came of a thread.
    Goal(String),
    /// What it changed in one file: run, commit, file.
    Patch(String, String, String),
    /// What agents made to be opened, and what they ask to read.
    Artifacts,
    Vault,
}
impl Query {
    pub fn path(&self) -> String {
        match self {
            Self::Runs => "runs".into(),
            Self::Known => "projects/known".into(),
            Self::Feed => "feed".into(),
            Self::Skills(p) => format!("skills?repo={}", seg(p)),
            Self::Skill(p, id, file) => {
                let mut path = format!("skills/text?repo={}&id={}", seg(p), seg(id));
                if !file.is_empty() {
                    path += &format!("&file={}", seg(file))
                }
                path
            }
            Self::Options(p) | Self::Profiles(p) => {
                let base = if matches!(self, Self::Options(_)) {
                    "run-options"
                } else {
                    "profiles"
                };
                if p.is_empty() {
                    base.into()
                } else {
                    format!("{base}?repo={}", seg(p))
                }
            }
            Self::Profile(repo, name, part) => {
                let tail = if repo.is_empty() {
                    String::new()
                } else {
                    format!("?repo={}", seg(repo))
                };
                format!("profiles/{}{part}{tail}", seg(name))
            }
            Self::Souls(p) => format!("profile-souls?repo={}", seg(p)),
            Self::AgentSoul(r, a, p) => format!("{}/soul?repo={}", agent_path(r, a), seg(p)),
            Self::Branches(p) => format!("projects/branches?path={}", seg(p)),
            Self::Hosting(p) => format!("projects/publish-options?path={}", seg(p)),
            Self::Inspect(p) => format!("projects/inspect?path={}", seg(p)),
            Self::Agents(r) => format!("runs/{}/agents", seg(r)),
            Self::Thread(r, a, before) => {
                let page = before.map(|n| format!("&before={n}")).unwrap_or_default();
                format!(
                    "{}/thread/tail?limit=100&internal=true{page}",
                    agent_path(r, a)
                )
            }
            Self::Updates(r, a, after) => {
                format!("{}/thread?after={after}&internal=true", agent_path(r, a))
            }
            Self::Messages(r, after) => format!("runs/{}/messages?after={after}", seg(r)),
            Self::Detail(r, d) => {
                let path = match *d {
                    "decisions" => "board?next=decision",
                    "evidence" => {
                        "evidence?fields=evidenceId,summary,origin,agentId,outcome,cause,vfyId,excerpt,verifier,subject,artifacts&limit=100"
                    }
                    other => other,
                };
                format!("runs/{}/{path}", seg(r))
            }
            Self::Goal(r) => format!("runs/{}/goal", seg(r)),
            Self::Patch(r, head, path) => {
                format!("runs/{}/goal/patch?head={head}&path={}", seg(r), seg(path))
            }
            Self::Artifacts => "artifacts".into(),
            Self::Vault => "vault".into(),
            Self::Info(n) => n.to_string(),
            // What a question was asked from is served whole.
            Self::Slice(p) if p.contains("/attachments/") => p.clone(),
            Self::Slice(p) => format!("{p}?lines=400"),
        }
    }
}
#[derive(Debug, Clone)]
pub enum Action {
    Rename,
    Sandbox(&'static str),
    Connect,
    /// Keep a boxd key that was pasted.
    Key,
    /// Forget the boxd key.
    Disconnect,
    /// Delete a machine; the place it is in.
    Machine(&'static str),
    Profile(String, String, &'static str),
    /// The goal as typed, and the new tab it was typed in.
    Start(String, Option<String>),
    Message(String, String, String, MessageOptions),
    Decision(String),
    Control,
    /// Archive a thread: its run, and its name.
    Archive(String, String),
    Project(String),
    /// Open any folder as a project; a new one starts its first thread.
    Open(bool),
    /// Get a folder ready for GitHub, or put it there.
    Host,
    /// Put a thread's work in the user's folder, or take it back.
    Place(String),
    /// Approve a member's soul as its file has it: project, member.
    Approve(String, String),
    /// A skill turned off or on in a project.
    Skill(String),
    /// Move a project's prompts into souls.
    Souls(String),
}
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MessageOptions {
    /// Another agent that takes the thread over with this message.
    pub provider: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
}
pub enum Command {
    HideNavigation(bool, u64),
    Get(Query),
    /// Read a picture: small, for a list, or as sharp as it comes.
    Preview(String, bool),
    /// Save an attached file where the person said.
    Keep(String, std::path::PathBuf),
    /// Hand the daemon a file, or point it at a folder.
    Attach(u64, std::path::PathBuf, bool),
    /// Say when a drag has rested long enough.
    Hold(u64),
    Shut,
    Clip(String, bool),
    Watch(Vec<(String, bool, bool)>),
    Post(Action, String, Value),
    /// Something that doesn't wait for what is being sent.
    Call(crate::view::artifact::Call, &'static str, String, Value),
    Login(&'static str, &'static str),
    Setup(bool, bool),
    Save(Vec<u8>),
}
pub enum Event {
    HideNavigation(bool, u64),
    Data(Query, Result<Value, String>),
    Posted(Action, Result<Value, String>),
    Called(crate::view::artifact::Call, Result<Value, String>),
    Approvals(String, Vec<Value>),
    Item(String, Value),
    Preview(String, bool, Result<rune::Pixels, String>),
    Clip(String, bool, Result<rune::MediaStream, String>),
    Attached(u64, Result<Value, String>),
    Held(u64),
    Shut,
    Notice(String, crate::notices::Kind),
    Refresh,
    SlowStart,
    Login(Result<(), String>),
    Setup(Result<(), String>),
    Error(String),
}
#[derive(Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Layout {
    #[default]
    Above,
    Below,
    Left,
    Right,
}
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Preferences {
    pub repo: String,
    pub layout: Layout,
    pub internal: bool,
    /// Threads show the commands and files behind the words.
    pub tools: bool,
    pub follow: bool,
    pub compact: bool,
    pub hide_tabs: bool,
    pub hide_sidebar: bool,
    /// An artifact opened from the library keeps the sidebar.
    pub artifact_beside: bool,
    pub hide_overview: bool,
    pub login: bool,
    pub finished: bool,
    pub muted: bool,
    /// What not to be told about. Everything is told to begin with.
    pub quiet_approvals: bool,
    pub quiet_limits: bool,
    pub quiet_finished: bool,
    pub hide_badge: bool,
    /// Where new projects are made; empty is ~/Projects.
    pub projects_dir: String,
    /// New projects stop a thread at `cap` dollars.
    pub capped: bool,
    pub cap: u32,
    /// New projects keep capcomd's files out of git.
    pub ignore: bool,
    pub driver: String,
    pub sandbox: String,
    pub effort: String,
    pub efforts: HashMap<String, String>,
    pub model: String,
    /// Who leads a new thread in each project, when somebody chose.
    pub leaders: HashMap<String, String>,
    /// The local copy of each repository a folder was picked for: its threads find their team there.
    pub copies: HashMap<String, String>,
    pub tabs_below: bool,
    pub sidebar_right: bool,
    /// The projects the Agents screen keeps to; none is all of them.
    pub shown: Vec<String>,
    /// When the newest result the user has seen there ended, in milliseconds.
    pub seen: i64,
    /// When each thread was last on screen.
    pub viewed: HashMap<String, i64>,
    /// Threads kept above the projects, the newest pin first.
    pub pinned: Vec<String>,
    /// Threads marked unread by hand.
    pub unread: Vec<String>,
}
impl Preferences {
    /// What a thread of a new project may spend, in dollars.
    pub fn limit(&self) -> Option<u32> {
        self.capped
            .then_some(if self.cap == 0 { 20 } else { self.cap })
    }
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Overview {
    /// The work, one card for each task.
    #[default]
    Tasks,
    /// One level in: the task in `State::task`.
    Task,
    Files,
    Activity,
}
/// What the project pane reads about the open run.
const RUN_DETAILS: [&str; 6] = [
    "goal",
    "files",
    "board",
    "evidence",
    "lifecycle",
    "decisions",
];
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Page {
    #[default]
    Home,
    Welcome,
    Crew,
    AllSet,
    Launch,
    Run,
    History,
    Team,
    Artifacts,
    Member,
    Souls,
    Rename,
    Settings,
    Folder,
    Branch,
    Setup,
    Detail(&'static str),
    Confirm(&'static str),
}
pub const CLOUD: &str = "sandboxes/boxd/connect";
pub const SECTIONS: [&str; 12] = [
    "General",
    "Notifications",
    "Interface",
    "Shortcuts",
    "New Threads",
    "Accounts",
    "Keys",
    "This Mac",
    "Docker",
    "Cloud",
    "About",
    "capcomd",
];
/// Where the settings that are linked to are in `SECTIONS`.
pub mod section {
    pub const GENERAL: usize = 0;
    pub const NOTIFICATIONS: usize = 1;
    pub const INTERFACE: usize = 2;
    pub const SHORTCUTS: usize = 3;
    pub const THREADS: usize = 4;
    pub const ACCOUNTS: usize = 5;
    pub const KEYS: usize = 6;
    pub const MAC: usize = 7;
    pub const DOCKER: usize = 8;
    pub const CLOUD: usize = 9;
    pub const ABOUT: usize = 10;
    pub const STATUS: usize = 11;
}
/// The machines of each place.
pub const MACHINES: [(usize, &str, &str); 3] = [
    (section::MAC, "sandboxes/host", "sandboxes/host/resources"),
    (
        section::DOCKER,
        "sandboxes/docker",
        "sandboxes/docker/resources",
    ),
    (section::CLOUD, "sandboxes/boxd", "sandboxes/boxd/resources"),
];
#[derive(Default)]
pub struct State {
    pub files: crate::files::Files,
    pub panes: crate::panes::Panes,
    pub waker: Option<rune::Waker>,
    pub clip: Option<(String, Option<rune::Player>)>,
    /// Pictures read from the daemon, by path.
    pub pictures: HashMap<String, crate::view::viewer::Picture>,
    /// Text files read from the daemon, by path.
    pub slices: HashMap<String, Value>,
    pub viewer: Option<crate::view::viewer::Viewer>,
    /// A gallery that was just closed, until its pictures are back.
    pub leaving: Option<crate::view::viewer::Viewer>,
    /// The window's size.
    pub window: (f32, f32),
    pub notifications_available: bool,
    pub permission_denied: bool,
    pub tx: Option<UnboundedSender<Command>>,
    pub prefs: Preferences,
    pub member_open: MemberOpen,
    /// The face being built, beside the page.
    pub face: Option<crate::view::face::Edit>,
    /// What was sent to be saved, by field: the reply brings it back, and what was changed since stays.
    pub sent: HashMap<String, String>,
    /// Who a new thread starts with once one member's own task is under way: (alone, who leads).
    pub lent: Option<(String, Option<String>)>,
    /// Saves of a page that was left while another was on its way: they go next.
    pub owed: Vec<(Action, String, Value)>,
    parting: bool,
    /// The save on its way is one of those.
    late: bool,
    pub member: String,
    pub member_data: HashMap<&'static str, Value>,
    pub fields: HashMap<String, TextEdit>,
    pub soul: TextEdit,
    /// Which agent's soul is shown in a thread: the face pressed, its agent, and whether what changed is open.
    pub soul_card: Option<(String, String, bool)>,
    pub agent_soul: Value,
    /// A project's prompts that could become souls, and whose is open.
    pub souls: Value,
    pub soul_shown: usize,
    pub rename: TextEdit,
    pub rename_id: String,
    /// The thread whose name is being written in the sidebar: its run, and its agent.
    pub renaming: Option<(String, String)>,
    /// What was asked to stop, until it has: a run or one agent.
    pub stopping: Option<String>,
    /// The thread just archived, its name, and until when it can be brought back from here.
    pub shelved: Option<(String, String, i64)>,
    /// The message just copied, and until when it says so.
    pub copied: Option<(String, i64)>,
    pub created: Option<Value>,
    pub created_at: Option<std::time::Instant>,
    pub tray: Option<std::sync::Weak<rune::Tray>>,
    pub panel: Option<rune::WindowHandle>,
    pub main_window: Option<rune::WindowHandle>,
    pub app: Option<rune::AppHandle<State>>,
    pub login_ticks: u16,
    pub login_status: String,
    pub login: Option<(&'static str, &'static str)>,
    pub settings: Option<rune::WindowHandle>,
    pub sections: Vec<usize>,
    pub forward: Vec<usize>,
    pub settings_query: TextEdit,
    /// The setting whose choices are open.
    pub setting_menu: Option<String>,
    /// The button that was pressed once and asks to be sure.
    pub sure: Option<String>,
    /// The setting a search led to, and until when it is picked out.
    pub spot: Option<(String, i64)>,
    /// A boxd key being pasted.
    pub cloud_key: Option<TextEdit>,
    /// macOS opens the app at login.
    pub opens_at_login: bool,
    pub local_menu: bool,
    /// Local was a container when the place last turned to Cloud.
    pub isolated: bool,
    pub branch_menu: Option<crate::view::BranchMenu>,
    pub tag_menu: Option<crate::view::TagMenu>,
    pub skill_menu: Option<crate::view::SkillMenu>,
    /// Each project's skills, once they were asked for.
    pub skills: HashMap<String, Value>,
    /// The skill being read.
    pub reader: Option<crate::view::Reader>,
    /// What came of each thread, with what it was read for.
    pub results: HashMap<String, (String, Value)>,
    pub patches: HashMap<Query, Value>,
    pub artifacts: crate::view::artifact::Artifacts,
    pub vault: crate::view::vault::Vault,
    pub sharing: crate::view::share::Sharing,
    /// The daemon has one: an older one doesn't.
    pub vault_known: bool,
    /// The changes open beside a thread.
    pub review: Option<crate::view::Review>,
    /// Threads whose changes couldn't be read, and when that was.
    pub unread_results: HashMap<String, Instant>,
    /// The thread whose pull request is being opened.
    pub requesting: String,
    /// The line the message on its way asks about.
    pub asked: Option<crate::view::Pin>,
    /// The line each box is about to ask about.
    pub pins: HashMap<(String, String), crate::view::Pin>,
    team_age: u8,
    pub lead_menu: Option<crate::view::LeadMenu>,
    pub model_menu: Option<crate::planner::Menu>,
    pub service_confirm: bool,
    pub guided: bool,
    pub page: Page,
    pub previous: Vec<Page>,
    pub section: usize,
    pub runs: Vec<Value>,
    pub run: String,
    pub agent: String,
    pub agents: Vec<Value>,
    pub items: HashMap<String, Vec<Value>>,
    /// Messages sent to the open run's agents, oldest first.
    pub messages: Vec<Value>,
    /// Folders opened or closed by hand in the sidebar.
    pub folders: HashMap<String, bool>,
    /// Folders that list every finished thread.
    pub older: HashSet<String>,
    pub row_menu: Option<(String, String)>,
    pub last_ask: String,
    pub approvals: HashMap<String, Vec<Value>>,
    pub goal: TextEdit,
    pub message_options: HashMap<(String, String), MessageOptions>,
    /// What was sent and an agent doesn't report yet: one at work switches when its turn ends.
    pub chosen: HashMap<(String, String), MessageOptions>,
    pub drafts: HashMap<(String, String), TextEdit>,
    pub query: TextEdit,
    pub search: crate::view::search::Search,
    pub roster: HashMap<String, Vec<Value>>,
    /// Helpers that just finished, and until when they show it.
    pub cheers: HashMap<String, i64>,
    pub path: TextEdit,
    pub branch: TextEdit,
    pub base: String,
    pub direct: bool,
    pub profile: String,
    pub answers: HashMap<String, TextEdit>,
    /// The answer picked for each of several questions asked at once, until all are sent (`part`).
    pub picks: HashMap<String, String>,
    pub proposals: HashMap<String, crate::proposal::Proposal>,
    pub options: Value,
    pub known: Value,
    pub branches: Value,
    pub profiles: Value,
    /// Each project's team, by its folder: the profiles saved there.
    pub teams: HashMap<String, Value>,
    /// The task that is open in the project pane.
    pub task: String,
    pub thread_menu: bool,
    pub inspect: Value,
    pub details: HashMap<&'static str, Value>,
    /// The project pane's view, and whether it is out over the page in a narrow window.
    pub overview: Overview,
    pub peek: bool,
    overview_age: u8,
    pub feed: Value,
    pub feed_age: u8,
    /// Results after this are news; set when the user comes back to the Agents screen.
    pub news_from: i64,
    pub feed_looked: Option<std::time::Instant>,
    /// The request open on the Agents screen.
    /// Projects whose setup agents are listed too.
    pub everyone: Vec<String>,
    pub asking: Option<String>,
    pub filtering: bool,
    pub finding: bool,
    pub earlier: bool,
    pub all_results: bool,
    pub expanded: HashSet<String>,
    pub starting: bool,
    pub slow: bool,
    pub pace: crate::pace::Pace,
    /// A thread to take to its end.
    pub to_latest: Option<String>,
    /// Threads scrolled away from their end.
    pub scrolled: HashSet<String>,
    pub online: bool,
    pub offline: String,
    pub error: String,
    pub busy: bool,
    pub hover: bool,
    pub side_hover: bool,
    hover_generation: [u64; 2],
    pub before: HashMap<String, u64>,
    cursors: HashMap<String, u64>,
    pub archived: bool,
    pub inspected_path: String,
    pub budget: TextEdit,
    pub target: String,
    pub merge_mode: String,
    pub project_agents: Vec<String>,
    pub check: TextEdit,
    pub automatic: bool,
    /// A folder picked with + is being checked and set up while Home stays open.
    pub adding: bool,
    pub repo_checked: bool,
    /// The name somebody gave the new project; without one it is named from the words.
    pub fresh: String,
    /// What the daemon found in the chosen project's folder.
    pub facts: Value,
    pub held: Option<crate::Hold>,
    pub project_menu: Option<crate::view::ProjectMenu>,
    /// The files that look secret are about to be shown to agents.
    pub allowing: bool,
    /// Whose "@name" brought the project along: without it, it is a new project again.
    pub brought: Option<String>,
    pub hosting: Option<crate::Hosting>,
    pub pending: HashSet<Query>,
}
impl State {
    pub fn new() -> Self {
        let conn = client::Connection::new();
        let mut prefs: Preferences = std::fs::read(conn.preferences())
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default();
        if let Some(repo) = client::arg("-capcomd.startRepo") {
            prefs.repo = repo
        }
        if let Some(flag) = client::arg("-capcomd.onboarding.finished") {
            prefs.finished = flag == "YES"
        }
        Self {
            guided: !prefs.finished,
            page: if prefs.finished {
                Page::Home
            } else {
                Page::Welcome
            },
            prefs,
            ..Default::default()
        }
    }
    pub fn send(&self, c: Command) {
        if let Some(tx) = &self.tx {
            let _ = tx.send(c);
        }
    }
    pub fn save(&self) {
        if let Ok(bytes) = serde_json::to_vec(&self.prefs) {
            self.send(Command::Save(bytes))
        }
    }
    pub fn get(&mut self, q: Query) {
        if self.pending.insert(q.clone()) {
            self.send(Command::Get(q));
        }
    }
    pub fn post(&mut self, action: Action, path: String, value: Value) {
        if self.busy {
            // What was written on a page that is left has no other chance to be saved.
            if self.parting && matches!(action, Action::Profile(..)) {
                self.owed.retain(|(_, p, _)| *p != path);
                self.owed.push((action, path, value))
            }
            return;
        }
        self.busy = true;
        self.error.clear();
        self.send(Command::Post(action, path, value))
    }
    pub fn select_repo(&mut self, repo: String) {
        self.repo_checked = !repo.is_empty();
        self.prefs.repo = repo;
        self.fresh.clear();
        self.facts = Value::Null;
        self.held = None;
        self.allowing = false;
        self.brought = None;
        self.hosting = None;
        self.project_menu = None;
        self.adding = false;
        self.base.clear();
        self.branch = TextEdit::default();
        self.direct = false;
        self.options = Value::Null;
        self.branches = Value::Null;
        self.profile.clear();
        self.refresh_repo();
        self.save();
        if self.guided {
            self.go(Page::Home)
        } else {
            self.home()
        }
    }
    fn refresh_repo(&mut self) {
        let repo = self.prefs.repo.clone();
        self.get(Query::Options(repo.clone()));
        if !repo.is_empty() {
            self.get(Query::Profiles(repo.clone()));
            self.get(Query::Branches(repo.clone()));
            self.get(Query::Inspect(repo))
        }
    }
    /// Remember which repository a folder is a copy of, and read its team.
    fn learn_copy(&mut self, path: &str, data: &Value) {
        let repo = field(&data["values"], "repo").to_owned();
        if repo.is_empty() || self.prefs.copies.get(&repo).is_some_and(|p| p == path) {
            return;
        }
        self.prefs.copies.insert(repo, path.into());
        self.save();
        self.christen_all()
    }
    pub fn finish_guide(&mut self) {
        self.prefs.finished = true;
        self.guided = false;
        self.save();
        self.home()
    }
    /// Save what was written on the page that is left.
    fn leave(&mut self) {
        self.parting = true;
        self.settle();
        self.parting = false
    }
    pub fn home(&mut self) {
        if self.staged() {
            self.close_artifact()
        }
        self.leave();
        self.adding = false;
        self.clip = None;
        self.panes.expanded = false;
        self.previous.clear();
        self.page = Page::Home;
        self.error.clear();
    }
    /// The selected folder's name: its repository's when known, as its threads show, whatever the local copy is called.
    pub fn folder(&self) -> &str {
        let github = crate::view::folder_name(field(&self.branches, "github"));
        if self.prefs.repo.is_empty() || github.is_empty() {
            crate::view::folder_name(&self.prefs.repo)
        } else {
            github
        }
    }
    /// The folder on this Mac where a sidebar project's work goes, when it is known.
    pub fn home_of(&self, repo: &str) -> Option<String> {
        if repo == self.prefs.repo {
            return Some(repo.to_owned());
        }
        let listed = rows(&self.known["projects"])
            .iter()
            .find(|p| p["folder"] == true && field(p, "repo") == repo && !repo.is_empty());
        listed.map(|p| field(p, "path").to_owned())
    }
    /// Is it the project a new thread would start in? Two projects may have one name.
    pub fn chose(&self, repo: &str, name: &str) -> bool {
        let chosen = rows(&self.known["projects"])
            .iter()
            .find(|p| p["folder"] == true && field(p, "path") == self.prefs.repo)
            .map(|p| field(p, "repo"))
            .filter(|r| !r.is_empty());
        match (chosen, self.home_of(repo)) {
            (Some(own), _) => own == repo || self.prefs.repo == repo,
            (_, Some(path)) => path == self.prefs.repo,
            _ => self.folder() == name,
        }
    }
    pub fn start_at(&mut self, path: String) {
        if path == self.prefs.repo {
            self.home()
        } else {
            self.select_repo(path)
        }
    }
    /// A new thread in the folder with this name: its local copy when exactly one is known, else pick the folder.
    pub fn start_in(&mut self, name: &str) {
        if self.folder() == name {
            return self.home();
        }
        let repo = self
            .runs
            .iter()
            .find(|r| crate::view::folder_of(r) == name)
            .map_or("", |r| field(r, "repo"));
        match self.checkout(name, repo) {
            Some(path) => self.select_repo(path),
            None => self.go(Page::Folder),
        }
    }
    /// Put the open run's goal back in the composer, to change it or start again.
    pub fn retry(&mut self) {
        let run = find(&self.runs, &self.run);
        let goal = ["goal", "label"]
            .iter()
            .map(|k| field(run, k))
            .find(|t| !t.is_empty())
            .unwrap_or("")
            .to_owned();
        self.home();
        if self.goal.text.trim().is_empty() {
            self.goal = TextEdit::new(goal)
        }
    }
    pub fn back(&mut self) {
        if self.staged() {
            self.close_artifact()
        }
        self.leave();
        self.clip = None;
        if self.guided && self.previous.is_empty() {
            self.go(Page::AllSet);
            return;
        }
        self.page = self.previous.pop().unwrap_or(Page::Home);
        self.error.clear();
    }
    pub fn sidebar(&self) -> bool {
        matches!(self.prefs.layout, Layout::Left | Layout::Right)
    }
    pub fn navigation_hover(&mut self, side: bool, inside: bool) {
        let index = usize::from(side);
        self.hover_generation[index] = self.hover_generation[index].wrapping_add(1);
        if inside {
            if side {
                self.side_hover = true
            } else {
                self.hover = true
            }
        } else {
            self.send(Command::HideNavigation(side, self.hover_generation[index]))
        }
    }
    pub fn set_layout(&mut self, l: Layout) {
        self.prefs.layout = l;
        if self.sidebar() {
            self.prefs.sidebar_right = l == Layout::Right
        } else {
            self.prefs.tabs_below = l == Layout::Below
        }
        self.save()
    }
    pub fn toggle_sidebar(&mut self) {
        if self.stage_full() {
            self.size_artifact();
            return;
        }
        if self.expanded_pane() {
            self.panes.expanded = false;
            self.load_threads();
            return;
        }
        self.panes.grown = false;
        let next = if self.sidebar() {
            if self.prefs.tabs_below {
                Layout::Below
            } else {
                Layout::Above
            }
        } else if self.prefs.sidebar_right {
            Layout::Right
        } else {
            Layout::Left
        };
        self.set_layout(next);
        if self.sidebar() && self.prefs.hide_sidebar {
            self.navigation_hover(true, true);
            self.navigation_hover(true, false);
        }
        self.load_threads()
    }
    pub fn section(&mut self, id: usize) {
        self.settings_query = TextEdit::default();
        self.close_settings_parts();
        if self.section != id {
            self.sections.push(self.section);
            self.section = id;
            self.forward.clear();
        }
        self.load_section()
    }
    fn close_settings_parts(&mut self) {
        self.setting_menu = None;
        self.sure = None;
        self.spot = None;
        self.cloud_key = None;
        crate::view::vault::leave(self);
        // What went wrong on a page stays there.
        self.error.clear();
    }
    /// What the open page shows that only the daemon knows.
    pub fn load_section(&mut self) {
        if let Some((_, place, machines)) = MACHINES.iter().find(|m| m.0 == self.section) {
            self.get(Query::Info(place));
            self.get(Query::Info(machines));
            self.get(Query::Info("environments"));
        }
        if self.section == section::KEYS {
            self.get(Query::Vault);
            self.get(Query::Artifacts)
        }
        if self.section == section::CLOUD && !self.busy {
            self.get(Query::Info(CLOUD))
        }
    }
    pub fn navigate_settings(&mut self, back: bool) {
        let (from, to) = if back {
            (&mut self.sections, &mut self.forward)
        } else {
            (&mut self.forward, &mut self.sections)
        };
        if let Some(id) = from.pop() {
            to.push(self.section);
            self.section = id;
            self.settings_query = TextEdit::default();
            self.close_settings_parts();
            self.load_section()
        }
    }
    pub fn go(&mut self, p: Page) {
        self.leave();
        self.model_menu = None;
        self.local_menu = false;
        self.branch_menu = None;
        self.project_menu = None;
        self.lead_menu = None;
        self.face = None;
        self.skill_menu = None;
        self.reader = None;
        self.review = None;
        self.close_artifact();
        if p != Page::Settings {
            self.clip = None
        }
        if p == Page::Settings {
            for k in [
                "health",
                "service",
                "logins",
                "logins?provider=fx",
                "sandboxes/host",
                "sandboxes/docker",
                "sandboxes/boxd",
                "environments",
            ] {
                self.get(Query::Info(k))
            }
            self.get(Query::Options(self.prefs.repo.clone()));
            self.settings_query = TextEdit::default();
            self.setting_menu = None;
            self.sure = None;
            if self.notifications_available {
                self.opens_at_login = rune::login_item_status() == rune::LoginItemStatus::Enabled;
                crate::notices::check(self)
            }
            self.load_section();
            if let Some(handle) = &self.settings {
                handle.open();
                return;
            }
            if let Some(app) = &self.app {
                let win = app.open_shared_window(crate::settings_spec());
                if crate::client::arg("-capcomd.backdrop").is_some() {
                    // As the main window: low in the corner, where a strip of it stays in sight.
                    win.set_position((0, 600))
                }
                self.settings = Some(win);
                return;
            }
        } else if let Some(handle) = &self.settings {
            handle.close();
        }
        if matches!(p, Page::Home | Page::Team | Page::Artifacts) {
            self.panes.expanded = false;
        }
        self.row_menu = None;
        if self.page != p {
            self.previous.push(self.page);
        }
        self.page = p;
        self.adding = false;
        self.query = TextEdit::default();
        self.error.clear();
        match p {
            Page::Welcome => {
                self.guided = true;
                self.previous.clear();
            }
            Page::Crew => {
                self.get(Query::Info("logins"));
                self.get(Query::Info("logins?provider=fx"));
                self.refresh_repo()
            }
            Page::Folder => {
                self.get(Query::Known);
                self.inspect = Value::Null;
                self.automatic = true;
                self.path = TextEdit::new(&self.prefs.repo);
            }
            Page::Team => {
                self.come_back();
                self.get(Query::Feed);
                self.get(Query::Known);
                self.souls = Value::Null;
                self.get(Query::Profiles(self.prefs.repo.clone()));
                if !self.prefs.repo.is_empty() {
                    self.get(Query::Souls(self.prefs.repo.clone()))
                }
            }
            Page::Souls => self.soul_shown = 0,
            Page::Artifacts => {
                self.artifacts.library = Default::default();
                self.get(Query::Artifacts)
            }

            Page::Detail(k) => {
                self.details.remove(k);
                self.get(Query::Detail(self.run.clone(), k));
            }
            _ => (),
        }
    }
    pub fn open(&mut self, r: String) {
        self.clip = None;
        if self.review.as_ref().is_some_and(|v| v.run != r) {
            self.review = None
        }
        self.leave_artifact(&r);
        // From the whole window, it goes beside its thread.
        if let Some(d) = &mut self.artifacts.desk {
            d.full = false
        }
        self.prefs.unread.retain(|u| *u != r);
        self.show_run(&r);
        self.page = Page::Run;
        if !self.agents.is_empty() {
            self.reconcile_panes();
            self.load_threads()
        }
        self.previous = vec![Page::Home];
        self.page = Page::Run;
        self.error.clear();
        self.refresh();
        self.load_overview();
    }
    /// The agents whose threads are kept up to date.
    pub fn reading(&self) -> Vec<String> {
        self.cursors.keys().cloned().collect()
    }
    pub fn forget_threads(&mut self) {
        self.before.clear();
        self.cursors.clear();
    }
    pub fn forget_details(&mut self) {
        self.details.retain(|k, _| !RUN_DETAILS.contains(k));
        self.forget_pictures();
        self.slices.clear();
        self.viewer = None;
        self.overview = Overview::Tasks;
        self.overview_age = 0
    }
    /// Read what the project pane shows now.
    pub fn load_overview(&mut self) {
        self.overview_age = 0;
        if self.page != Page::Run || self.run.is_empty() {
            return;
        }
        if self.expanded_pane()
            || !self.peek && (self.prefs.hide_overview || !self.docks(self.panes.window))
        {
            // What helpers attached is in the thread too.
            if self.agents.len() > 1 {
                self.get(Query::Detail(self.run.clone(), "evidence"))
            }
            return;
        }
        let keys: &[&'static str] = match self.overview {
            Overview::Tasks | Overview::Task => &["goal", "files", "board", "evidence"],
            Overview::Files => &["files"],
            Overview::Activity => &["lifecycle"],
        };
        for k in keys {
            self.get(Query::Detail(self.run.clone(), k))
        }
        if matches!(self.overview, Overview::Tasks | Overview::Task)
            && let Some(path) = self.team_path(&self.run)
        {
            self.get(Query::Profiles(path))
        }
    }
    /// Has this agent's own thread been loaded?
    pub fn read(&self, agent: &str) -> bool {
        self.cursors.contains_key(agent)
    }
    /// Open the page of someone's task, beside the thread.
    pub fn show_task(&mut self, agent: &str) {
        self.task = agent.to_owned();
        self.show_overview(Overview::Task)
    }
    /// The local copy of a thread's project, whose profiles are its team.
    pub fn team_path(&self, run: &str) -> Option<String> {
        let r = find(&self.runs, run);
        if r.is_null() {
            return None;
        }
        self.checkout(crate::view::folder_of(r), field(r, "repo"))
    }
    /// Everyone on a thread's team with a name of their own, for the words that mention them.
    pub fn people(&self, run: &str) -> Vec<Person> {
        let team = self.team_path(run).and_then(|p| self.teams.get(&p));
        folk(team.unwrap_or(&Value::Null), self.crew(run))
    }
    /// The same for a project, before there is a thread.
    pub fn teammates(&self, repo: &str) -> Vec<Person> {
        folk(self.teams.get(repo).unwrap_or(&Value::Null), &[])
    }
    /// Name every agent whose team is known.
    fn christen_all(&mut self) {
        let ids: Vec<_> = self.roster.keys().cloned().collect();
        for id in ids {
            let team = self.team_path(&id).and_then(|p| self.teams.get(&p));
            if let (Some(team), Some(agents)) = (team, self.roster.get_mut(&id)) {
                christen(agents, team)
            }
        }
        if let Some(team) = self.team_path(&self.run).and_then(|p| self.teams.get(&p)) {
            christen(&mut self.agents, team)
        }
    }
    pub fn show_overview(&mut self, tab: Overview) {
        self.overview = tab;
        self.thread_menu = false;
        self.soul_card = None;
        self.page = Page::Run;
        if self.docks(self.panes.window) {
            self.prefs.hide_overview = false;
            self.save()
        } else {
            self.peek = true
        }
        self.load_overview()
    }
    pub fn select_agent(&mut self, a: String) {
        if a != self.agent {
            self.clip = None
        }
        if self.prefs.follow {
            self.prefs.follow = false;
            self.save()
        }
        let (run, was) = (self.run_of(&a).to_owned(), self.run.clone());
        self.prefs.unread.retain(|u| *u != run);
        self.place(&a, &run);
        self.focus_pane(&a);
        self.drafts.entry((run, a)).or_default();
        self.page = Page::Run;
        self.load_threads();
        if self.run != was {
            self.load_overview()
        }
    }
    pub fn load_threads(&mut self) {
        let ids: Vec<_> = if self.expanded_pane() {
            vec![self.focus().to_owned()]
        } else if self.reel() {
            self.agents
                .iter()
                .map(|v| field(v, "id").to_owned())
                .collect()
        } else {
            self.columns().iter().flatten().cloned().collect()
        };
        if !ids.is_empty() {
            self.load_messages()
        }
        self.load_results();
        for id in ids {
            let run = self.run_of(&id).to_owned();
            if self.panes.tabs.contains_key(&id) || id == run {
                continue;
            }
            self.drafts.entry((run.clone(), id.clone())).or_default();
            if let Some(cursor) = self.cursors.get(&id) {
                self.get(Query::Updates(run, id, *cursor))
            } else {
                self.get(Query::Thread(run, id, None));
            }
        }
    }
    /// Whether threads show tool calls.
    pub fn tools(&self) -> bool {
        self.prefs.tools || self.prefs.internal
    }
    /// The steps of teammates who reported in the threads on screen, to show under their messages.
    pub fn load_steps(&mut self) {
        if !self.tools() {
            return;
        }
        let mut wanted: Vec<(String, String)> = vec![];
        for id in self.columns().iter().flatten() {
            let run = self.run_of(id);
            for v in self.items.get(id).into_iter().flatten() {
                let child = field(&v["child"], "agentId");
                let crew = self.crew(run);
                let from = find(crew, child);
                let named = !field(from, "called").is_empty() && !swarming(crew, from);
                let next = (run.to_owned(), child.to_owned());
                if field(v, "kind") == "handoff"
                    && named
                    && !self.read(child)
                    && !wanted.contains(&next)
                {
                    wanted.push(next)
                }
            }
        }
        for (run, child) in wanted {
            self.get(Query::Thread(run, child, None))
        }
    }
    fn load_messages(&mut self) {
        for run in self.on_screen() {
            let after = self
                .messages
                .iter()
                .filter(|m| m["local"] != true && m["run"] == run.as_str())
                .filter_map(|m| m["seq"].as_u64())
                .max()
                .unwrap_or(0);
            self.get(Query::Messages(run, after))
        }
    }
    /// The question an agent stopped on, if it is waiting for the user's answer.
    pub fn question(&self, agent: &str) -> Option<&Value> {
        self.approvals
            .get(self.run_of(agent))?
            .iter()
            .find(|v| v["kind"] == "question" && requester(v) == agent)
    }
    /// Answer a question with these words.
    /// One answer to several questions asked at once, numbered as they are; none until each has one.
    pub fn replies(&self, ask: &Value) -> Option<String> {
        let asked = rows(&ask["subject"]["questions"]).len();
        let all: Option<Vec<_>> = (0..asked)
            .map(|i| {
                let key = part(field(ask, "approvalId"), i);
                let typed = self.answers.get(&key).map_or("", |d| d.text.trim());
                let said = if typed.is_empty() {
                    self.picks.get(&key)?.as_str()
                } else {
                    typed
                };
                Some(format!("{}. {said}", i + 1))
            })
            .collect();
        all.filter(|a| !a.is_empty()).map(|a| a.join(" "))
    }
    pub fn answer(&mut self, id: &str, text: &str) {
        self.answers.insert(id.into(), TextEdit::new(text));
        self.decide(id, "answer")
    }
    // Frames and pages can race. Only a page advances the catch-up cursor.
    // Earlier updates stay hidden until the user has paged up to their order.
    fn merge(&mut self, agent: &str, records: &[Value]) {
        if records.is_empty() {
            return;
        }
        let items = self.items.entry(agent.to_owned()).or_default();
        for record in records {
            let order = record["order"].as_u64().unwrap_or_default();
            match items.binary_search_by_key(&order, |v| v["order"].as_u64().unwrap_or_default()) {
                Ok(i) if items[i]["rev"].as_u64() < record["rev"].as_u64() => {
                    items[i] = record.clone()
                }
                Ok(_) => (),
                Err(i) => items.insert(i, record.clone()),
            }
        }
    }
    fn refresh(&mut self) {
        self.look_around();
        // Profiles are files anybody may edit while the app is open: whoever joins the project is in
        // its lists, its threads and its mentions a few seconds later.
        self.team_age += 1;
        if self.team_age >= 2 {
            self.team_age = 0;
            let path = match self.page {
                Page::Run => self.team_path(&self.run),
                Page::Home | Page::Team => Some(self.prefs.repo.clone()),
                _ => None,
            };
            if let Some(path) = path.filter(|p| !p.is_empty()) {
                self.get(Query::Profiles(path))
            }
            // Git, an editor or an agent may change the soul on screen.
            if self.page == Page::Member && !self.busy {
                self.get(Query::Profile(
                    self.prefs.repo.clone(),
                    self.member.clone(),
                    "/soul",
                ))
            }
        }
        if matches!(self.page, Page::Run | Page::Detail(_)) && !self.run.is_empty() {
            for run in self.on_screen() {
                self.get(Query::Agents(run))
            }
            if let Page::Detail(k) = self.page {
                self.get(Query::Detail(self.run.clone(), k));
            } else if active(find(&self.runs, &self.run)) {
                // Refreshed about every 15 seconds while there is work, and whenever the crew changes.
                self.overview_age += 1;
                if self.overview_age >= 8 {
                    self.load_overview()
                }
            }
        }
    }
    pub fn inspect_folder(&mut self) {
        let p = self.path.text.trim().to_owned();
        self.inspected_path = p.clone();
        self.inspect = Value::Null;
        self.error.clear();
        self.get(Query::Inspect(p));
    }
    /// Use a folder from Home. A new one gets the daemon's suggested settings; the
    /// setup card opens only when they can't be applied.
    pub fn add_folder(&mut self, path: &str) {
        self.path = TextEdit::new(path);
        self.inspect_folder();
        self.adding = true;
    }
    /// Hand the folder being added to the Project folder page, with the reason.
    fn review_folder(&mut self, error: String) {
        let (path, inspect) = (self.path.clone(), self.inspect.take());
        self.go(Page::Folder);
        self.automatic = false;
        self.path = path;
        self.inspect = inspect;
        self.error = error;
    }
    pub fn needs_budget(&self) -> bool {
        rows(&self.inspect["agents"]).iter().any(|v| {
            v["auth"] == "apikey" && self.project_agents.iter().any(|p| v["provider"] == *p)
        })
    }
    pub fn configure(&mut self) {
        if !(self.page == Page::Folder || self.adding)
            || self.inspect.is_null()
            || self.inspect["configured"] == true
            || !rows(&self.inspect["problems"]).is_empty()
            || self.path.text.trim() != self.inspected_path
        {
            return;
        }
        if self.target.is_empty() || self.project_agents.is_empty() {
            self.error = "Select a branch and at least one agent.".into();
            return;
        }
        let path = field(&self.inspect, "root").to_owned();
        if path.is_empty() {
            self.error = "Check this folder again before setting it up.".into();
            return;
        }
        let mut data = json!({"path":path,"mode":self.merge_mode,"target":self.target,"agents":self.project_agents,"check":self.check.text,"expect":{"repo":self.inspect["repo"]}});
        // Left empty, there is no limit.
        if self.needs_budget() && !self.budget.text.trim().is_empty() {
            let Ok(n) = self.budget.text.trim().parse::<f64>() else {
                self.error = "Enter the limit in USD, or leave it empty for none.".into();
                return;
            };
            if !n.is_finite() || n <= 0. {
                self.error = "The spend cap must be greater than zero.".into();
                return;
            }
            data["budgetUsd"] = json!(n);
        }
        if self.prefs.ignore {
            data["gitignore"] = json!(true)
        }
        self.post(Action::Project(path.clone()), "projects".into(), data);
    }
    fn inspected(&mut self, data: Value) {
        if self.inspect.is_null() {
            self.target = field(&data, "defaultBranch").into();
            self.merge_mode = field(&data, "suggestedMode").into();
            self.project_agents = rows(&data["suggestedAgents"])
                .iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect();
            self.budget =
                TextEdit::new(self.prefs.limit().map_or(String::new(), |n| n.to_string()));
            self.check = TextEdit::new(field(&data, "suggestedCheck"));
        }
        if (self.adding || self.page == Page::Folder) && self.take_folder(&data) {
            return;
        }
        // On GitHub since it was a folder: set up as the checkout it is now.
        let moved_on =
            field(&data["values"], "repo").starts_with('/') && !field(&data, "github").is_empty();
        self.inspect = data;
        if moved_on {
            self.inspect["configured"] = json!(false)
        }
        if self.inspect["configured"] == true {
            self.select_repo(self.inspected_path.clone());
        } else if self.adding {
            if self.busy || !rows(&self.inspect["problems"]).is_empty() {
                self.review_folder(String::new());
                return;
            }
            self.configure();
            if !self.error.is_empty() {
                self.review_folder(self.error.clone())
            }
        } else if self.automatic && rows(&self.inspect["problems"]).is_empty() {
            self.automatic = false;
            self.configure()
        }
    }
    /// Is something waiting to be sent in the box on Home?
    pub fn draft_waits(&self) -> bool {
        !self.goal.text.trim().is_empty() || !self.waiting(&crate::files::goal()).is_empty()
    }
    /// Start a thread with these words in a project. What was already in the box on Home isn't sent:
    /// the words go after it.
    pub fn ask(&mut self, repo: &str, words: &str, tx: &mut rune::Tx) {
        let draft = self.draft_waits();
        if self.prefs.repo != repo {
            self.select_repo(repo.to_owned())
        } else {
            self.home()
        }
        if draft {
            let end = self.goal.text.len();
            self.goal.set_caret(end);
            let space = if self.goal.text.trim().is_empty() {
                ""
            } else {
                " "
            };
            self.goal.insert(&format!("{space}{words}"));
            tx.focus("goal", false)
        } else {
            self.goal = TextEdit::new(words);
            self.start()
        }
    }
    pub fn start(&mut self) {
        let picked = picked(&self.goal);
        let mut goal = said(&self.goal).trim().to_owned();
        let place = crate::files::goal();
        if !self.sendable(&place, &goal) || self.busy || self.adding || !self.online {
            return;
        }
        if self.hold().is_some() {
            return;
        }
        if self.catch_key(&place, &goal) {
            return;
        }
        if self.prefs.repo.is_empty() {
            self.start_fresh();
            return;
        }
        if !self.repo_checked {
            self.go(Page::Folder);
            self.inspect_folder();
            return;
        }
        self.key_joins();
        let Some(files) = self.outgoing(&place) else {
            return;
        };
        if goal.is_empty() {
            if files.is_empty() {
                return;
            }
            goal = crate::files::words(&files)
        }
        let mut body = json!({"goal":goal,"repo":self.prefs.repo});
        if !picked.is_empty() {
            body["skills"] = json!(picked)
        }
        if !files.is_empty() {
            body["files"] = crate::files::ids(&files)
        }
        let leader = self.leader(&self.prefs.repo);
        if self.profile.is_empty() && !leader.is_empty() {
            body["planner"] = json!(leader)
        }
        let (driver, model, effort) = self.planner_params();
        // From somebody's own page they run as that page says, not with what the last thread used.
        let as_set = !self.profile.is_empty() || self.page == Page::Member;
        for (name, value) in [
            ("sandbox", self.prefs.sandbox.as_str()),
            ("base", &self.base),
            ("profile", &self.profile),
            ("goalBranch", &self.branch.text),
            ("model", model),
            ("driver", driver),
            ("effort", effort),
        ] {
            if !value.is_empty() && !(as_set && matches!(name, "model" | "driver" | "effort")) {
                body[name] = json!(value);
            }
        }
        if self.direct {
            body["goalBranch"] = json!(false);
        }
        if self.profile.is_empty() {
            let team = self.teammates(&self.prefs.repo);
            tag(&mut body, addressed(&team, leader, &self.goal.text))
        }
        self.starting = true;
        self.slow = false;
        self.post(
            Action::Start(self.goal.text.clone(), None),
            "runs".into(),
            body,
        )
    }
    /// The profiles of the chosen project.
    pub fn team(&self) -> &Value {
        self.teams.get(&self.prefs.repo).unwrap_or(&Value::Null)
    }
    /// The profiles that can lead a thread in a project.
    pub fn leaders(&self, repo: &str) -> Vec<&str> {
        if repo == self.prefs.repo && self.options["planners"].is_array() {
            return rows(&self.options["planners"])
                .iter()
                .filter(|p| p["available"] != false)
                .map(|p| field(p, "name"))
                .collect();
        }
        self.teams
            .get(repo)
            .map_or(&[][..], |t| rows(&t["profiles"]))
            .iter()
            .filter(|p| rows(&p["tags"]).iter().any(|t| t == "plan"))
            .map(|p| field(p, "name"))
            .collect()
    }
    /// Who leads a new thread: whoever was chosen, else the planner of the project's own team. Setup's
    /// planner can't bring that team in. Empty leaves it to capcomd.
    pub fn leader(&self, repo: &str) -> &str {
        let able = self.leaders(repo);
        if let Some(name) = self.prefs.leaders.get(repo)
            && able.contains(&name.as_str())
        {
            return name;
        }
        let own: Vec<_> = able.into_iter().filter(|n| made(n)).collect();
        let plans = |name: &&&str| {
            let team = self
                .teams
                .get(repo)
                .map_or(&[][..], |t| rows(&t["profiles"]));
            team.iter()
                .any(|p| p["name"] == ***name && rows(&p["tags"]).iter().any(|t| t == "plan"))
        };
        match (own.as_slice(), own.iter().filter(plans).count()) {
            ([only], _) => only,
            (_, 1) => own.iter().find(plans).copied().unwrap_or_default(),
            // Several could: the choice is the user's.
            _ => "",
        }
    }
    /// Start new threads with this profile: it leads the team if it can, else it works alone.
    pub fn start_with(&mut self, name: &str) {
        // Chosen now, so whoever led before isn’t put back later.
        self.lent = None;
        let repo = self.prefs.repo.clone();
        if self.leaders(&repo).contains(&name) {
            self.profile.clear();
            self.prefs.leaders.insert(repo, name.into());
            self.save()
        } else {
            self.profile = name.into()
        }
    }
    /// The local copy of a run's project. Its repository says which; daemons that don't list the
    /// repositories leave the folder's name.
    pub fn checkout(&self, name: &str, repo: &str) -> Option<String> {
        let same = |a: &str, b: &str| {
            let bare = |u: &str| {
                u.trim_end_matches('/')
                    .trim_end_matches(".git")
                    .to_lowercase()
            };
            !a.is_empty() && bare(a) == bare(b)
        };
        let known = || rows(&self.known["projects"]).iter();
        let mut copies = known()
            .filter(|p| {
                same(field(p, "repo"), repo)
                    || rows(&p["earlier"])
                        .iter()
                        .any(|e| same(e.as_str().unwrap_or_default(), repo))
            })
            .map(|p| field(p, "path"))
            .peekable();
        if let Some(first) = copies.peek().copied() {
            // Of several copies, the one in use.
            return Some(
                copies
                    .find(|p| *p == self.prefs.repo)
                    .unwrap_or(first)
                    .into(),
            );
        }
        if let Some((_, path)) = self.prefs.copies.iter().find(|(url, _)| same(url, repo)) {
            return Some(path.clone());
        }
        if !self.prefs.repo.is_empty() && self.folder() == name {
            return Some(self.prefs.repo.clone());
        }
        let mut found = known()
            .filter(|p| repo.is_empty() || field(p, "repo").is_empty())
            .map(|p| field(p, "path"))
            .filter(|p| crate::view::folder_name(p) == name);
        match (found.next(), found.next()) {
            (Some(path), None) => Some(path.into()),
            _ => None,
        }
    }
    fn turn_to(&mut self, repo: &str, id: &str, file: String, page: Value) {
        if let Some(r) = self
            .reader
            .as_mut()
            .filter(|r| r.repo == repo && r.id == id)
        {
            r.pages.insert(file, page);
        }
    }
    /// Who starts a new pane's thread: one member on their own, or whoever leads. A fork goes on with
    /// whoever led the first one.
    pub fn tab_lead<'a>(&'a self, tab: &'a crate::panes::Tab, repo: &str) -> (&'a str, &'a str) {
        let able = self.leaders(repo);
        let first = field(self.lead(&tab.run), "profile");
        if able.contains(&tab.lead.as_str()) {
            ("", &tab.lead)
        } else if !tab.lead.is_empty() && !tab.fork {
            (&tab.lead, "")
        } else if tab.fork && able.contains(&first) {
            ("", first)
        } else {
            ("", self.leader(repo))
        }
    }
    /// The box a new thread is written in on this page.
    pub fn goal_field(&self) -> String {
        if self.page == Page::Run && self.panes.tabs.contains_key(self.focus()) {
            format!("tab-goal-{}", self.focus())
        } else {
            "goal".into()
        }
    }
    /// Start what was typed in a new tab: a planner of its own in the same project, with the
    /// conversation so far when it forks.
    pub fn start_tab(&mut self, id: &str) {
        let Some(tab) = self.panes.tabs.get(id).cloned() else {
            return;
        };
        let picked = picked(&tab.goal);
        let mut goal = said(&tab.goal).trim().to_owned();
        let place = crate::files::tab(id);
        if !self.sendable(&place, &goal) || self.busy || !self.online {
            return;
        }
        let run = find(&self.runs, &tab.run);
        let name = crate::view::folder_of(run).to_owned();
        let Some(repo) = self.checkout(&name, field(run, "repo")) else {
            self.error = format!(
                "capcomd doesn’t know where {name} is on this Mac. Choose its folder with ⌘O first."
            );
            return;
        };
        if self.catch_key(&place, &goal) {
            return;
        }
        let Some(files) = self.outgoing(&place) else {
            return;
        };
        if goal.is_empty() {
            if files.is_empty() {
                return;
            }
            goal = crate::files::words(&files)
        }
        let mut body = json!({"goal":goal,"repo":repo});
        if !picked.is_empty() {
            body["skills"] = json!(picked)
        }
        if !files.is_empty() {
            body["files"] = crate::files::ids(&files)
        }
        let (alone, leader) = self.tab_lead(&tab, &repo);
        if !alone.is_empty() {
            body["profile"] = json!(alone)
        } else if !leader.is_empty() {
            body["planner"] = json!(leader)
        }
        if tab.fork {
            body["fork"] = json!({"runId":tab.run});
            if !tab.agent.is_empty() {
                body["fork"]["agentId"] = json!(tab.agent)
            }
        }
        let text = tab.goal.text.clone();
        if alone.is_empty() {
            let to = addressed(&self.teammates(&repo), leader, &text);
            tag(&mut body, to)
        }
        let (driver, model, effort) = if alone.is_empty() {
            self.planner_params()
        } else {
            Default::default()
        };
        // It works where the thread beside it does, from the same branch.
        let run = find(&self.runs, &tab.run);
        let place = match field(run, "sandbox") {
            "" => self.prefs.sandbox.as_str(),
            place => place,
        };
        for (name, value) in [
            ("sandbox", place),
            ("base", field(&run["goalBranch"], "base")),
            ("model", model),
            ("driver", driver),
            ("effort", effort),
        ] {
            if !value.is_empty() {
                body[name] = json!(value)
            }
        }
        self.starting = true;
        self.post(Action::Start(text, Some(id.into())), "runs".into(), body)
    }
    /// The provider, model and effort a thread goes on with when the next message asks for nothing.
    pub fn runs_with(&self, key: &(String, String)) -> (&str, &str, &str) {
        let agent = find(self.crew(&key.0), &key.1);
        let sent = self.chosen.get(key);
        let own = field(agent, "provider");
        let provider = sent.and_then(|o| o.provider.as_deref()).unwrap_or(own);
        // What it runs with means nothing to another agent.
        let agent = if provider == own { agent } else { &Value::Null };
        (
            provider,
            sent.and_then(|o| o.model.as_deref())
                .unwrap_or_else(|| field(agent, "model")),
            sent.and_then(|o| o.effort.as_deref())
                .unwrap_or_else(|| field(agent, "effort")),
        )
    }
    pub fn message(&mut self, id: &str) {
        let run = self.run_of(id).to_owned();
        let Some(d) = self.drafts.get(&(run.clone(), id.into())) else {
            return;
        };
        let text = d.text.clone();
        let (sent, picked) = (said(d), picked(d));
        let place = (run.clone(), id.to_owned());
        let pin = self.pins.get(&place).cloned();
        if !self.sendable(&place, &text) || self.catch_key(&place, &text) {
            return;
        }
        let Some(files) = self.outgoing(&place) else {
            return;
        };
        if text.trim().is_empty() && files.is_empty() {
            return;
        }
        let options = self
            .message_options
            .get(&(run.clone(), id.into()))
            .cloned()
            .unwrap_or_default();
        // Written to someone of the team, it goes to them, whatever the thread's own agent is at.
        let me = find(self.crew(&run), id);
        let to = if field(me, "parent").is_empty() {
            // Asked about a line, whoever wrote it answers, unless somebody is named.
            let to = addressed(&self.people(&run), field(me, "profile"), &text);
            match &pin {
                Some(p) if to.is_empty() && !p.agent.is_empty() => vec![p.agent.clone()],
                _ => to,
            }
        } else {
            vec![]
        };
        // While it waits on a question, what you write is the answer.
        if to.is_empty()
            && pin.is_none()
            && files.is_empty()
            && picked.is_empty()
            && options == MessageOptions::default()
            && let Some(ask) = self.question(id).map(|q| field(q, "approvalId").to_owned())
        {
            self.answer(&ask, &text);
            return;
        }
        let body = match &pin {
            Some(p) => p.body(sent.trim()),
            None => sent.trim().to_owned(),
        };
        let mut payload = json!({"body":body});
        if !files.is_empty() {
            payload["files"] = crate::files::ids(&files)
        }
        // A model chosen here is for the thread's own agent: it stays for its next message.
        let options = if to.is_empty() {
            options
        } else {
            MessageOptions::default()
        };
        tag(&mut payload, to);
        if !picked.is_empty() {
            payload["skills"] = json!(picked)
        }
        for (key, value) in [
            ("provider", &options.provider),
            ("model", &options.model),
            ("effort", &options.effort),
        ] {
            if let Some(value) = value {
                payload[key] = if value.is_empty() {
                    Value::Null
                } else {
                    json!(value)
                }
            }
        }
        self.to_latest = Some(format!("thread-{run}-{id}"));
        if !self.busy {
            self.asked = pin
        }
        self.post(
            Action::Message(run.clone(), id.into(), text, options),
            format!("{}/messages", agent_path(&run, id)),
            payload,
        )
    }
    pub fn decide(&mut self, id: &str, choice: &str) {
        if choice == "approve"
            && self
                .approvals
                .values()
                .flatten()
                .any(|a| a["approvalId"] == id && a["kind"] == "profile")
        {
            return;
        }
        let mut data = json!({"decision":choice});
        if choice == "deny"
            && let Some(reason) = self
                .answers
                .get(id)
                .map(|m| m.text.trim())
                .filter(|v| !v.is_empty())
        {
            data["reason"] = json!(reason)
        }
        if choice == "answer" {
            let Some(text) = self
                .answers
                .get(id)
                .map(|d| d.text.trim())
                .filter(|t| !t.is_empty())
            else {
                return;
            };
            data["answer"] = json!(text);
        }
        let words: Vec<String> = ["answer", "reason"]
            .iter()
            .filter_map(|k| Some(data[*k].as_str()?.to_owned()))
            .collect();
        if words.iter().any(|w| self.has_key(w)) {
            return;
        }
        self.post(
            Action::Decision(id.into()),
            format!("approvals/{}/decision", seg(id)),
            data,
        );
    }
    pub fn set_sandbox(&mut self, path: &'static str, id: &str, value: &str) {
        let Some(detail) = self.details.get(path) else {
            return;
        };
        let Some(f) = rows(&detail["settings"]).iter().find(|v| v["id"] == id) else {
            return;
        };
        if f["editable"] != true
            || f["value"] == value
            || !rows(&f["choices"]).iter().any(|c| c["value"] == value)
        {
            return;
        }
        self.post(
            Action::Sandbox(path),
            format!("{path}/settings"),
            json!({"rev":detail["rev"],"values":{(id):value}}),
        )
    }
    pub fn connect_cloud(&mut self, install: bool, org: Option<&str>) {
        let mut data = json!({});
        if install {
            data["installCli"] = json!(true)
        }
        if let Some(id) = org {
            data["org"] = json!(id)
        }
        self.post(Action::Connect, CLOUD.into(), data);
    }
    fn cloud_status(&mut self, data: Value) {
        if data["state"] == "connected"
            && self
                .details
                .get(CLOUD)
                .is_none_or(|v| v["state"] != "connected")
        {
            self.get(Query::Options(self.prefs.repo.clone()));
        }
        self.details.insert(CLOUD, data);
    }
    pub fn edit_member(&mut self, name: String) {
        self.go(Page::Member);
        self.member_open = MemberOpen::default();
        self.get(Query::Options(self.prefs.repo.clone()));
        self.member = name.clone();
        self.member_data.clear();
        self.sent.clear();
        self.fields.clear();
        self.soul = TextEdit::default();
        for part in ["", "/soul", "/reads", "/work"] {
            self.get(Query::Profile(self.prefs.repo.clone(), name.clone(), part))
        }
    }
    fn load_profile(&mut self, part: &'static str, data: Value) {
        match part {
            "" => {
                let before: HashMap<_, _> = self
                    .member_data
                    .get(part)
                    .map_or(&[][..], |d| rows(&d["fields"]))
                    .iter()
                    .map(|f| (field(f, "id"), typed(f)))
                    .collect();
                for f in rows(&data["fields"])
                    .iter()
                    .filter(|f| f["editable"] == true)
                {
                    let id = field(f, "id");
                    // What is being typed stays; it is saved when the field is left. So does a choice made
                    // while another was being saved: it is saved next.
                    if self.fields.get(id).is_none_or(|t| {
                        !t.focused
                            && (before.get(id).is_none_or(|b| *b == t.text)
                                || self.sent.get(id) == Some(&t.text))
                    }) {
                        self.fields.insert(id.into(), TextEdit::new(typed(f)));
                    }
                }
            }
            "/soul" => {
                let before = self.member_data.get(part).map_or("", soul_text);
                let now = soul_text(&data);
                if self.soul.text == before {
                    self.soul = TextEdit::new(now)
                } else if self.soul.text != now && before != now {
                    self.member_open.clash = true
                }
            }
            _ => (),
        }
        self.member_data.insert(part, data);
    }
    pub fn update_profile(&mut self, part: &'static str) {
        let Some(data) = self.member_data.get(part) else {
            return;
        };
        let payload = if part == "/soul" {
            // A borrowed soul, or one waiting for a word from the user, is only read.
            if data["editable"] != true
                || !data["from"].is_null()
                || data["waiting"] == true
                || data["blocked"] == true
                || self.member_open.clash
                || self.soul.text.trim().is_empty()
                || self.soul.text.trim() == soul_text(data).trim()
            {
                return;
            }
            json!({"text":self.soul.text,"rev":data["rev"]})
        } else {
            let mut changes = serde_json::Map::new();
            for f in rows(&data["fields"])
                .iter()
                .filter(|v| v["editable"] == true)
            {
                let id = field(f, "id");
                if let Some(input) = self.fields.get(id)
                    && input.text != typed(f)
                {
                    changes.insert(
                        id.into(),
                        if input.text.trim().is_empty() {
                            Value::Null
                        } else {
                            json!(written(f, &input.text))
                        },
                    );
                }
            }
            if changes.is_empty() || (self.busy && !self.parting) {
                return;
            }
            self.sent = changes
                .keys()
                .filter_map(|id| Some((id.clone(), self.fields.get(id)?.text.clone())))
                .collect();
            json!({"rev":data["rev"],"values":changes})
        };
        let repo = self.prefs.repo.clone();
        let name = self.member.clone();
        let path = Query::Profile(repo.clone(), name.clone(), part).path();
        self.post(Action::Profile(repo, name, part), path, payload);
    }
    /// Save what changed on a member's page. There is no Save button: a choice saves at once, text when it is left.
    pub fn settle(&mut self) {
        if self.page == Page::Member {
            self.update_profile("");
            self.update_profile("/soul")
        }
    }
    /// Make these the member's words: the starter, a copy of another's, or the last approved ones.
    pub fn write_soul(&mut self, text: String) {
        let Some(data) = self.member_data.get("/soul") else {
            return;
        };
        let payload = json!({"text":text,"rev":data["rev"]});
        self.soul = TextEdit::new(&text);
        self.member_open.clash = false;
        let (repo, name) = (self.prefs.repo.clone(), self.member.clone());
        let path = Query::Profile(repo.clone(), name.clone(), "/soul").path();
        self.post(Action::Profile(repo, name, "/soul"), path, payload);
    }
    /// The words as their file has them now are the user's.
    pub fn approve_soul(&mut self) {
        let Some(data) = self.member_data.get("/soul") else {
            return;
        };
        let payload = json!({"rev":data["rev"]});
        let (repo, name) = (self.prefs.repo.clone(), self.member.clone());
        let path = Query::Profile(repo.clone(), name.clone(), "/soul/approve").path();
        self.post(Action::Approve(repo, name), path, payload);
    }
    /// Its file changed under the user's hands: keep what they wrote, or take the file's.
    pub fn settle_clash(&mut self, mine: bool) {
        self.member_open.clash = false;
        let Some(data) = self.member_data.get("/soul") else {
            return;
        };
        if mine {
            self.write_soul(self.soul.text.clone())
        } else {
            self.soul = TextEdit::new(soul_text(data));
            // Taking it is reading it.
            if data["waiting"] == true {
                self.approve_soul()
            }
        }
    }
    pub fn move_souls(&mut self) {
        let repo = self.prefs.repo.clone();
        let body = json!({"rev":self.souls["rev"]});
        let path = Query::Souls(repo.clone()).path();
        self.post(Action::Souls(repo), path, body);
    }
    pub fn show_soul(&mut self, face: String, agent: String) {
        let run = self.run_of(&agent).to_owned();
        let repo = self.team_path(&run).unwrap_or_default();
        self.agent_soul = Value::Null;
        self.get(Query::AgentSoul(run, agent.clone(), repo));
        self.soul_card = Some((face, agent, false))
    }
    fn typing(&self) -> bool {
        self.soul.focused || self.fields.values().any(|f| f.focused)
    }
    pub fn set_field(&mut self, id: &str, value: &str) {
        self.fields.insert(id.into(), TextEdit::new(value));
        self.settle()
    }
    /// Give the member on screen the task in the box, without changing who other threads start with.
    pub fn start_member(&mut self) {
        let before = self.lent.take().unwrap_or_else(|| {
            let leads = self.prefs.leaders.get(&self.prefs.repo).cloned();
            (self.profile.clone(), leads)
        });
        let name = self.member.clone();
        self.start_with(&name);
        self.start();
        self.lent = Some(before);
        if self.starting {
            self.home()
        } else {
            self.give_back()
        }
    }
    /// Whoever led before a member was given a task alone leads again.
    pub fn give_back(&mut self) {
        if let Some((alone, leads)) = self.lent.take() {
            self.profile = alone;
            let repo = self.prefs.repo.clone();
            match leads {
                Some(name) => self.prefs.leaders.insert(repo, name),
                None => self.prefs.leaders.remove(&repo),
            };
            self.save()
        }
    }
    fn next_owed(&mut self) {
        self.late = !self.owed.is_empty();
        if self.late {
            let (action, path, value) = self.owed.remove(0);
            self.post(action, path, value)
        }
    }
    pub fn edit_title(&mut self, id: String) {
        self.rename = TextEdit::new(self.name(&self.run, find(&self.agents, &id)));
        self.rename_id = id;
        self.go(Page::Rename)
    }
    pub fn rename_agent(&mut self, reset: bool) {
        let name = self.rename.text.trim();
        if !reset && name.is_empty() {
            return;
        }
        self.post(
            Action::Rename,
            format!("{}/title", agent_path(&self.run, &self.rename_id)),
            if reset {
                Value::Null
            } else {
                json!({"title":name})
            },
        );
    }
    pub fn control(&mut self, verb: &str) {
        let path = format!("runs/{}/{}", seg(&self.run), verb);
        self.post(
            Action::Control,
            path,
            if verb == "pull-request" {
                json!({})
            } else {
                Value::Null
            },
        )
    }
    pub fn count(&self) -> usize {
        self.approvals.values().map(Vec::len).sum::<usize>()
            + self
                .runs
                .iter()
                .filter(|r| self.quota(field(r, "id")).is_some())
                .count()
    }
    pub fn sync_attention(&self) {
        let n = self.count() as u32;
        if let Some(t) = self.tray.as_ref().and_then(std::sync::Weak::upgrade) {
            t.set_title(if n > 0 { n.to_string() } else { String::new() })
        }
        if let Some(win) = &self.main_window {
            let badge = if self.prefs.hide_badge { 0 } else { n };
            win.set_taskbar(rune::Taskbar::new().badge(badge, format!("{badge} pending requests")));
            win.flash(n > 0 && !self.prefs.muted)
        }
    }
    pub fn apply(&mut self, e: Event) {
        match e {
            Event::HideNavigation(side, stamp) => {
                if stamp == self.hover_generation[usize::from(side)] {
                    if side {
                        self.side_hover = false;
                        self.row_menu = None
                    } else {
                        self.hover = false
                    }
                }
            }
            Event::Notice(run, kind) => crate::notices::deliver(self, &run, kind),
            Event::Clip(path, audio, result) => {
                if self.clip.as_ref().is_some_and(|(key, _)| *key == path) && self.page == Page::Run
                {
                    match result {
                        Ok(stream) => {
                            let src = rune::MediaSource::Stream(stream);
                            let player = if audio {
                                rune::Player::audio(src)
                            } else {
                                rune::Player::new(src)
                            };
                            if let Some(waker) = &self.waker {
                                player.set_waker(waker.clone())
                            }
                            self.clip = Some((path, Some(player)));
                        }
                        Err(e) => {
                            self.error = e;
                            self.clip = None
                        }
                    }
                }
            }
            Event::Preview(path, sharp, result) => self.picture(path, sharp, result),
            Event::Attached(key, result) => self.attached(key, result),
            Event::Held(stamp) => self.held_over(stamp),
            Event::Shut => self.leaving = None,
            Event::Item(run, item) => {
                let agent = field(&item, "agentId");
                if self.visible(&run) && self.cursors.contains_key(agent) {
                    self.hear_reply(agent, &item);
                    self.merge(agent, std::slice::from_ref(&item));
                    if field(&item, "kind") == "handoff" {
                        self.load_steps()
                    }
                }
            }
            Event::Login(result) => match result {
                Ok(()) => {
                    self.login_ticks = 300;
                    self.login_status = "Continue in Terminal".into();
                }
                Err(e) => {
                    self.login_ticks = 0;
                    self.login_status = e;
                }
            },
            Event::Refresh => {
                if self.spot.as_ref().is_some_and(|p| p.1 < crate::view::now()) {
                    self.spot = None
                }
                if self.login_ticks > 0
                    && let Some((provider, _)) = self.login
                {
                    self.login_ticks -= 1;
                    if self.login_ticks == 0 {
                        self.login = None;
                        self.login_status.clear()
                    }
                    if self.login_ticks.is_multiple_of(2) {
                        self.get(Query::Info(match provider {
                            "fx" => "logins?provider=fx",
                            "env" => "environments",
                            _ => "logins",
                        }));
                    }
                }
                self.get(Query::Runs);
                self.load_artifacts();
                if !self.busy
                    && self.details.get(CLOUD).is_some_and(|v| {
                        matches!(
                            field(v, "state"),
                            "installing" | "waiting-for-signin" | "making-key"
                        )
                    })
                {
                    self.get(Query::Info(CLOUD));
                }
            }
            Event::SlowStart => self.slow = self.starting,
            Event::Error(m) => self.error = m,
            Event::Setup(outcome) => {
                self.busy = false;
                self.next_owed();
                self.service_confirm = false;
                if let Err(m) = outcome {
                    self.error = m
                } else {
                    self.get(Query::Info("service"));
                    self.get(Query::Runs)
                }
            }
            Event::Approvals(r, a) => {
                if self
                    .runs
                    .iter()
                    .any(|v| field(v, "id") == r && v["archived"] != true)
                {
                    let pending: Vec<_> =
                        a.into_iter().filter(|v| v["status"] == "pending").collect();
                    for v in &pending {
                        if v["kind"] == "profile" && v["subject"]["proposal"].is_object() {
                            self.proposals
                                .entry(field(v, "approvalId").into())
                                .or_insert_with(|| {
                                    crate::proposal::Proposal::new(&v["subject"]["proposal"])
                                });
                        }
                        let id = field(v, "approvalId");
                        self.answers.entry(id.into()).or_default();
                        for i in 0..rows(&v["subject"]["questions"]).len() {
                            self.answers.entry(part(id, i)).or_default();
                        }
                    }
                    if let Some(previous) = self.approvals.get(&r) {
                        if pending.iter().any(|new| {
                            !previous
                                .iter()
                                .any(|old| new["approvalId"] == old["approvalId"])
                        }) {
                            crate::notices::deliver(self, &r, crate::notices::Kind::Approval);
                        }
                        if self.notifications_available
                            && !previous.is_empty()
                            && pending.is_empty()
                        {
                            rune_notify::remove(&[&format!("approval-{r}")]);
                        }
                    }
                    self.approvals.insert(r, pending);
                    self.feed_age = u8::MAX;
                    self.proposals.retain(|id, _| {
                        self.approvals
                            .values()
                            .flatten()
                            .any(|a| a["approvalId"] == *id)
                    });
                    let open = |key: &str| {
                        let id = key.split('#').next();
                        self.approvals
                            .values()
                            .flatten()
                            .any(|a| a["approvalId"].as_str() == id)
                    };
                    self.answers.retain(|id, _| open(id));
                    self.picks.retain(|id, _| open(id));
                }
            }
            Event::Called(call, result) => self.called(call, result),
            Event::Posted(a, result) => {
                self.busy = false;
                let late = std::mem::take(&mut self.late);
                if let (Action::Profile(repo, name, part), Ok(v)) = (&a, &result) {
                    let path = Query::Profile(repo.clone(), name.clone(), part).path();
                    for (_, p, body) in &mut self.owed {
                        if *p == path {
                            body["rev"] = v["rev"].clone()
                        }
                    }
                }
                self.next_owed();
                self.starting = false;
                self.slow = false;
                let stopping = self.stopping.take();
                let asked = self.asked.take();
                self.requesting.clear();
                if matches!(a, Action::Host) {
                    return self.hosted(result);
                }
                let v = match result {
                    Ok(v) => v,
                    Err(m) => {
                        self.adding &= matches!(a, Action::Project(_));
                        // It ended by itself first.
                        if stopping.is_some() && m.contains("nothing to cancel") {
                            return;
                        }
                        if self.adding && matches!(a, Action::Project(_)) {
                            self.review_folder(m)
                        } else {
                            // Refused, or changed meanwhile: show what the profile really says.
                            if let Action::Profile(repo, name, part) = a {
                                // The page shows both and asks.
                                let here = self.member == name && self.prefs.repo == repo;
                                self.get(Query::Profile(repo, name, part));
                                if here && part == "/soul" && m.contains("changed since") {
                                    return;
                                }
                            } else if let Action::Approve(repo, name) = a {
                                self.get(Query::Profile(repo, name, "/soul"))
                            } else if let Action::Souls(repo) = a {
                                self.get(Query::Souls(repo))
                            }
                            self.error = m
                        }
                        return;
                    }
                };
                match a {
                    Action::Sandbox(path) => {
                        self.details.insert(path, v);
                    }
                    Action::Connect => self.cloud_status(v),
                    Action::Key | Action::Disconnect => {
                        self.cloud_key = None;
                        self.sure = None;
                        self.cloud_status(v);
                        self.get(Query::Options(self.prefs.repo.clone()))
                    }
                    Action::Machine(place) => {
                        self.sure = None;
                        self.get(Query::Info(place))
                    }
                    Action::Skill(repo) => self.get(Query::Skills(repo)),
                    Action::Souls(repo) => {
                        self.souls = Value::Null;
                        if self.page == Page::Souls {
                            self.back()
                        }
                        self.get(Query::Profiles(repo));
                    }
                    Action::Approve(repo, name) => {
                        if self.member == name && self.prefs.repo == repo {
                            self.soul = TextEdit::new(soul_text(&v));
                            self.member_open.clash = false;
                            self.member_data.insert("/soul", v);
                            self.get(Query::Profile(repo.clone(), name, "/reads"));
                        }
                        self.get(Query::Profiles(repo));
                    }
                    Action::Profile(repo, name, part) => {
                        if self.member == name && self.prefs.repo == repo {
                            if part == "/soul" {
                                // What was written since stays, and follows. A save from before the page
                                // was opened again is what it says now.
                                if late && !self.soul.focused {
                                    self.soul = TextEdit::new(soul_text(&v))
                                }
                                self.member_data.insert(part, v);
                                self.member_open.saved = true;
                                self.get(Query::Profile(repo.clone(), name, "/reads"));
                            } else {
                                self.load_profile(part, v);
                            }
                            // Changed while that was being saved.
                            if self.page == Page::Member && !self.typing() {
                                self.settle()
                            }
                        }
                        self.get(Query::Profiles(repo));
                    }
                    Action::Rename => {
                        if self.page == Page::Rename {
                            self.back()
                        }
                        self.get(Query::Agents(self.run.clone()));
                    }
                    Action::Start(text, tab) => {
                        let id = field(&v, "id");
                        if id.is_empty() {
                            self.error = "capcomd returned no run ID".into();
                            return;
                        }
                        crate::notices::ask(self);
                        if tab.is_none() && self.goal.text == text {
                            self.goal = TextEdit::default();
                        }
                        if tab.is_none() {
                            self.give_back()
                        }
                        let place = match &tab {
                            Some(t) => crate::files::tab(t),
                            None => crate::files::goal(),
                        };
                        let files = self.went(&place);
                        let mut run = v.clone();
                        if field(&run, "goal").is_empty() {
                            run["goal"] = json!(match text.trim() {
                                "" => crate::files::words(&files),
                                _ => text,
                            })
                        }
                        if !files.is_empty() {
                            run["files"] = json!(files)
                        }
                        self.created = Some(run.clone());
                        self.created_at = Some(std::time::Instant::now());
                        if find(&self.runs, id).is_null() {
                            self.runs.insert(0, run)
                        }
                        // The run takes the place of the tab it was typed in, wherever the user is now.
                        if let Some(tab) = tab.filter(|t| self.panes.tabs.contains_key(t)) {
                            if self.page == Page::Run
                                && self.columns().iter().flatten().any(|p| *p == tab)
                            {
                                self.fill(&tab, id);
                                self.refresh();
                                self.load_overview()
                            } else if let Some(t) = self.panes.tabs.get_mut(&tab) {
                                t.goal = TextEdit::default()
                            }
                            self.get(Query::Runs);
                            return;
                        }
                        let guided = self.guided;
                        if guided {
                            self.finish_guide()
                        }
                        self.open(id.into());
                        if guided {
                            self.go(Page::Launch)
                        }
                    }
                    Action::Message(r, id, draft, options) => {
                        let place = (r.clone(), id.clone());
                        // What came from a button leaves the box as it is, and so does another line picked since.
                        let pin = asked;
                        if pin.is_some() && self.pins.get(&place) == pin.as_ref() {
                            self.pins.remove(&place);
                            self.show_work()
                        }
                        let files = self.went(&(r.clone(), id.clone()));
                        let d = self.drafts.get(&(r.clone(), id.clone()));
                        let d = d.filter(|d| d.text == draft);
                        let (sent, picked) =
                            d.map_or_else(|| (draft.clone(), vec![]), |d| (said(d), picked(d)));
                        if self.visible(&r) {
                            // Shown at once; the daemon's own copy replaces it.
                            let text = match &pin {
                                Some(p) => p.body(sent.trim()),
                                None => sent.trim().to_owned(),
                            };
                            self.messages.push(json!({
                                "seq": v["seq"], "from": "operator", "to": id,
                                "text": text, "local": true, "run": r, "files": files, "skills": picked
                            }));
                            self.load_messages()
                        }
                        let key = (r, id);
                        if options.provider.is_some() {
                            self.chosen.insert(key.clone(), options.clone());
                        } else if options.model.is_some() || options.effort.is_some() {
                            let sent = self.chosen.entry(key.clone()).or_default();
                            sent.model = options.model.clone().or(sent.model.take());
                            sent.effort = options.effort.clone().or(sent.effort.take())
                        }
                        if let Some(d) = self.drafts.get_mut(&key)
                            && d.text == draft
                        {
                            *d = TextEdit::default();
                            if self.message_options.get(&key) == Some(&options) {
                                self.message_options.remove(&key);
                            }
                        }
                    }
                    Action::Decision(id) => {
                        let said = self.answers.get(&id).map(|d| d.text.clone());
                        for (run, asks) in &self.approvals {
                            for ask in asks.iter().filter(|v| field(v, "approvalId") == id) {
                                let key = (run.clone(), requester(ask).to_owned());
                                if let Some(d) = self.drafts.get_mut(&key)
                                    && Some(&d.text) == said.as_ref()
                                {
                                    *d = TextEdit::default()
                                }
                            }
                        }
                        for a in self.approvals.values_mut() {
                            a.retain(|v| field(v, "approvalId") != id)
                        }
                        self.answers.remove(&id);
                        if self.proposals.remove(&id).is_some() {
                            self.get(Query::Profiles(self.prefs.repo.clone()));
                        }
                    }
                    Action::Control => {
                        if matches!(self.page, Page::Confirm(_)) {
                            self.back();
                        }
                        self.get(Query::Agents(self.run.clone()))
                    }
                    Action::Archive(run, name) => self.put_away(run, name),
                    Action::Project(p) => self.select_repo(p),
                    Action::Open(begin) => self.opened(&v, begin),
                    Action::Host => {}
                    Action::Place(run) => self.placed(&run, &v),
                }
                self.get(Query::Runs);
            }
            Event::Data(q, result) => {
                self.pending.remove(&q);
                let data = match result {
                    Ok(v) => v,
                    Err(m) => {
                        if matches!(&q, Query::Inspect(p) if *p == self.inspected_path) {
                            self.adding = false
                        }
                        if matches!(q, Query::Info(CLOUD)) {
                            // Only someone who is connecting waits for this.
                            if self.details.contains_key(CLOUD) {
                                self.error = m;
                            }
                        } else if let Query::Profile(repo, name, part) = &q {
                            if self.prefs.repo == *repo && self.member == *name {
                                // A soul being written isn't lost to a read that failed.
                                if part != &"/soul" || !self.member_data.contains_key(part) {
                                    self.member_data.insert(part, json!({"error":m}));
                                }
                            }
                        } else if let Query::Slice(path) = q {
                            self.slices.insert(path, json!({"error":m}));
                        } else if let Query::Patch(..) = q {
                            self.patches.insert(q, json!({"error":m}));
                        } else if let Query::Goal(run) = q {
                            // The thread is whole without its card.
                            self.result_failed(run)
                        } else if let Query::Skill(repo, id, file) = q {
                            self.turn_to(&repo, &id, file, json!({"error":m}));
                        } else if matches!(q, Query::Skills(_)) {
                            // An older daemon has no list for a project: "/" stays a character.
                        } else if q == Query::Runs {
                            self.online = false;
                            self.offline = m;
                            if self.guided && self.page == Page::Home {
                                self.go(Page::Setup)
                            }
                        } else if matches!(&q, Query::Agents(r) if r!=&self.run)
                            || matches!(q, Query::Profiles(_) | Query::Feed)
                        {
                            return;
                        } else if let Query::Detail(r, k) = &q
                            && self.page != Page::Detail(k)
                        {
                            // The project pane leaves out what can't be read.
                            if *r == self.run {
                                self.details.insert(k, json!({"error":m}));
                            }
                        } else if !matches!(q, Query::Info(_) | Query::Branches(_))
                            && !(matches!(
                                q,
                                Query::Agents(_) | Query::Thread(..) | Query::Updates(..)
                            ) && m.ends_with("not found"))
                        {
                            self.error = m
                        }
                        return;
                    }
                };
                match q {
                    Query::Runs => {
                        if !self.online {
                            self.offline.clear();
                            self.online = true;
                            // It is back: what failed while it was away says so no longer.
                            if self.error == crate::client::OFFLINE {
                                self.error.clear()
                            }
                            self.get(Query::Known);
                            self.refresh_repo();
                        }
                        // Reuse the cached trees until a project changes. Search,
                        // attention and the sidebar share this in-memory index.
                        let changed: Vec<_> = rows(&data)
                            .iter()
                            .filter(|r| {
                                r["archived"] != true
                                    && !self.visible(field(r, "id"))
                                    && find(&self.runs, field(r, "id")) != *r
                            })
                            .map(|r| field(r, "id").to_owned())
                            .collect();
                        self.runs = rows(&data).to_vec();
                        for id in changed {
                            self.get(Query::Agents(id))
                        }
                        if let Some(v) = &mut self.created {
                            if self.created_at.is_some_and(|t| t.elapsed() > START_LIMIT) {
                                v["state"] = json!("failed");
                                v["reason"] =
                                    json!("capcomd accepted this project, but it never started.");
                            }
                            if find(&self.runs, field(v, "id")).is_null() {
                                self.runs.push(v.clone())
                            } else {
                                self.created = None
                            }
                        }
                        self.runs.sort_by(|a, b| {
                            b["createdAt"].to_string().cmp(&a["createdAt"].to_string())
                        });
                        let ids: Vec<_> = self
                            .runs
                            .iter()
                            .filter(|v| v["archived"] != true)
                            .map(|r| {
                                (
                                    field(r, "id").to_owned(),
                                    active(r),
                                    self.page == Page::Run && self.visible(field(r, "id")),
                                )
                            })
                            .collect();
                        self.approvals
                            .retain(|k, _| ids.iter().any(|(id, ..)| id == k));
                        self.roster
                            .retain(|k, _| ids.iter().any(|(id, ..)| id == k));
                        self.send(Command::Watch(ids));
                        self.refresh();
                        self.load_results();
                    }
                    Query::Feed => self.take_feed(data),
                    Query::Artifacts => self.take_artifacts(data),
                    Query::Vault => {
                        self.vault_known = true;
                        self.take_vault(data)
                    }
                    Query::Known => {
                        self.known = data;
                        // Their profiles name the agents, in every thread.
                        let paths: Vec<String> = rows(&self.known["projects"])
                            .iter()
                            .map(|p| field(p, "path").into())
                            .collect();
                        for p in paths {
                            self.get(Query::Profiles(p))
                        }
                        self.load_overview()
                    }
                    Query::Options(p) if p == self.prefs.repo => self.options = data,
                    Query::Branches(p) if p == self.prefs.repo => self.branches = data,
                    Query::Profiles(p) => {
                        if let Some(team) = self.teams.get(&p) {
                            if *team == data && (p != self.prefs.repo || self.profiles == data) {
                                return;
                            }
                            // Who can lead is the daemon's to say.
                            if p == self.prefs.repo {
                                self.get(Query::Options(p.clone()))
                            }
                        }
                        if p == self.prefs.repo {
                            self.profiles = data.clone()
                        }
                        self.teams.insert(p, data);
                        self.christen_all()
                    }
                    Query::Profile(repo, name, part)
                        if repo == self.prefs.repo && self.member == name =>
                    {
                        self.load_profile(part, data)
                    }
                    Query::Hosting(path) => {
                        if let Some(h) = self.hosting.as_mut().filter(|h| h.path == path) {
                            h.name = TextEdit::new(field(&data, "suggestedName"));
                            h.options = data
                        }
                    }
                    Query::Souls(repo) if repo == self.prefs.repo => self.souls = data,
                    Query::AgentSoul(_, agent, _)
                        if self.soul_card.as_ref().is_some_and(|c| c.1 == agent) =>
                    {
                        self.agent_soul = data
                    }
                    Query::Inspect(p)
                        if (self.page == Page::Folder || self.adding)
                            && p == self.inspected_path
                            && p == self.path.text.trim() =>
                    {
                        self.inspected(data)
                    }
                    Query::Inspect(p) if p == self.prefs.repo => {
                        self.repo_checked = data["configured"] == true;
                        self.learn_copy(&p, &data);
                        self.facts = data
                    }
                    Query::Agents(r) => {
                        let mut agents = crate::panes::tree(rows(&data).to_vec());
                        self.chosen.retain(|(run, id), sent| {
                            let a = find(&agents, id);
                            *run != r
                                || [
                                    ("provider", &sent.provider),
                                    ("model", &sent.model),
                                    ("effort", &sent.effort),
                                ]
                                .iter()
                                .any(|(k, v)| v.as_deref().is_some_and(|v| v != field(a, k)))
                        });
                        if let Some(path) = self.team_path(&r) {
                            match self.teams.get(&path) {
                                Some(team) => christen(&mut agents, team),
                                None => self.get(Query::Profiles(path)),
                            }
                        }
                        // What an agent is doing changes by the second; who is there and how they left off is news.
                        let news = |all: &[Value]| -> Vec<(String, String)> {
                            all.iter()
                                .map(|a| (field(a, "id").into(), field(a, "status").into()))
                                .collect()
                        };
                        let changed = r == self.run && news(&self.agents) != news(&agents);
                        self.cheer(&r, &agents);
                        if r == self.run {
                            self.agents = agents.clone()
                        }
                        let shown = self.visible(&r);
                        self.roster.insert(r, agents);
                        if shown {
                            self.reconcile_panes();
                            self.load_threads()
                        }
                        if changed {
                            self.load_overview()
                        }
                    }
                    Query::Thread(r, a, before)
                        if self.visible(&r) && before == self.before.get(&a).copied() =>
                    {
                        self.merge(&a, rows(&data["items"]));
                        if let Some(n) = data["before"].as_u64() {
                            self.before.insert(a.clone(), n);
                        } else {
                            self.before.remove(&a);
                        }
                        if before.is_none()
                            && let Some(cursor) = data["cursor"].as_u64()
                        {
                            self.cursors.insert(a.clone(), cursor);
                            self.get(Query::Updates(r, a, cursor));
                            self.load_steps()
                        }
                    }
                    Query::Messages(r, _) if self.visible(&r) => {
                        for m in rows(&data) {
                            self.messages
                                .retain(|v| v["seq"] != m["seq"] || v["run"] != r.as_str());
                            let mut m = m.clone();
                            m["run"] = json!(r);
                            self.messages.push(m)
                        }
                        self.messages.sort_by_key(|m| m["seq"].as_u64());
                        self.load_sent()
                    }
                    Query::Updates(r, a, after)
                        if self.visible(&r) && self.cursors.get(&a) == Some(&after) =>
                    {
                        let records = rows(&data["items"]);
                        self.merge(&a, records);
                        let next = data["next"].as_u64();
                        if let Some(cursor) =
                            next.or_else(|| records.last().and_then(|it| it["seq"].as_u64()))
                            && cursor > after
                        {
                            self.cursors.insert(a.clone(), cursor);
                            if next.is_some() {
                                self.get(Query::Updates(r, a, cursor))
                            }
                        }
                    }
                    Query::Detail(r, k) if r == self.run => {
                        self.details.insert(k, data);
                        if k == "evidence" {
                            self.load_pictures()
                        }
                    }
                    Query::Slice(path) => {
                        self.slices.insert(path, data);
                    }
                    Query::Goal(run) => self.take_result(run, data),
                    Query::Patch(..) => {
                        self.patches.insert(q, data);
                    }
                    Query::Skills(repo) => {
                        self.skills.insert(repo, data);
                    }
                    Query::Skill(repo, id, file) => self.turn_to(&repo, &id, file, data),
                    Query::Info(CLOUD) if !self.busy => self.cloud_status(data),
                    Query::Info(CLOUD) => (),
                    Query::Info(k) => {
                        if k == "environments"
                            && let Some(("env", place)) = self.login
                        {
                            let of = |v: &Value| {
                                rows(&v["environments"])
                                    .iter()
                                    .find(|e| e["sandbox"] == place)
                                    .map(|e| (field(e, "status").to_owned(), e["builtAt"].clone()))
                                    .unwrap_or_default()
                            };
                            let (was, is) =
                                (self.details.get(k).map(of).unwrap_or_default(), of(&data));
                            // It is over when what was being built is there, or isn't.
                            if was.0 == "building" && is.0 != "building" || was.1 != is.1 {
                                self.login_ticks = 0;
                                self.login = None;
                                self.get(Query::Options(self.prefs.repo.clone()))
                            }
                        }
                        if self.login_ticks > 0
                            && let Some((provider, place)) = self.login
                            && rows(&data["logins"]).iter().any(|v| {
                                v["provider"] == provider
                                    && v["sandbox"] == place
                                    && v["loggedIn"] == true
                            })
                        {
                            self.login_ticks = 0;
                            self.login = None;
                            self.refresh_repo();
                        }
                        self.details.insert(k, data);
                    }
                    _ => (),
                }
            }
        }
    }
}
/// Where the answer to one of several questions is kept while it is written.
pub fn part(ask: &str, i: usize) -> String {
    format!("{ask}#{i}")
}
