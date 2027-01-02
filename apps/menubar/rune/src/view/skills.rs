//! Skills: "/" or "$" in a message or a goal lists every skill of the project, the user's and their
//! plugins' over the box. One that is picked sits in the sentence as a chip and goes along whole.
use super::*;
use serde_json::json;

glyph!(
    BOOK,
    "M12 6.500C10 4.900 7 4.600 3.900 5v12.700c2.900-.400 5.800-.100 8.100 1.300 2.300-1.400 5.200-1.700 8.100-1.300V5C17 4.600 14 4.900 12 6.500ZM12 6.500V19"
);
/// A chip's words and its ground.
pub(super) const NAME: u32 = 0xc6d1ff;
pub(super) const TINT: u32 = 0xa9baff;
const ROW: f32 = 32.;
const HEAD: f32 = 33.;
const LIST: f32 = 268.;
const LEAST: f32 = 196.;
const MOST: f32 = 440.;
/// Narrower than this, the list is all there is room for.
const BOTH: f32 = 540.;
/// The list opened from an agent's page: what they always use.
pub(super) const ALWAYS: &str = "always";

#[derive(Default)]
pub struct SkillMenu {
    /// The text field it belongs to, and where in it the "/" is.
    field: String,
    at: usize,
    query: String,
    selected: usize,
    /// Escape: this "/" is only a character.
    closed: bool,
    /// The plugin whose skills are listed.
    plugin: String,
    pub search: TextEdit,
}
#[derive(Clone, Copy)]
enum Row<'a> {
    Head(&'a str),
    Skill(&'a Value),
    /// Turned off in this project: picking it turns it on.
    Off(&'a Value),
    Plugin(&'a str, usize),
    Back,
}

/// A text field's words, with each chip as "/its-id": what is sent and what a thread shows.
pub fn said(d: &TextEdit) -> String {
    let (mut out, mut from) = (String::new(), 0);
    for (r, id) in d.pills() {
        out.push_str(&d.text[from..r.start]);
        // A person's chip is their "@name" already.
        if !id.starts_with('@') {
            out.push('/')
        }
        out.push_str(id);
        from = r.end
    }
    out + &d.text[from..]
}
/// The skills picked in a text field.
pub fn picked(d: &TextEdit) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for (_, id) in d.pills().filter(|(_, id)| !id.starts_with('@')) {
        if !out.iter().any(|o| o == id) {
            out.push(id.to_owned())
        }
    }
    out
}
fn text<'a>(s: &'a mut State, key: &str) -> Option<&'a mut TextEdit> {
    if let Some(tab) = key.strip_prefix("tab-goal-") {
        return Some(&mut s.panes.tabs.get_mut(tab)?.goal);
    }
    tag_menu::text(s, key)
}
fn seen<'a>(s: &'a State, key: &str) -> Option<&'a TextEdit> {
    if key == "goal" {
        return Some(&s.goal);
    }
    if let Some(tab) = key.strip_prefix("tab-goal-") {
        return Some(&s.panes.tabs.get(tab)?.goal);
    }
    let id = key.strip_prefix("message-")?;
    s.drafts.get(&(s.run_of(id).to_owned(), id.to_owned()))
}
/// The project whose skills a field picks from.
fn repo_of(s: &State, key: &str) -> Option<String> {
    let run = if let Some(tab) = key.strip_prefix("tab-goal-") {
        &s.panes.tabs.get(tab)?.run
    } else if let Some(id) = key.strip_prefix("message-") {
        s.run_of(id)
    } else {
        return (!s.prefs.repo.is_empty()).then(|| s.prefs.repo.clone());
    };
    s.team_path(run)
}
fn all<'a>(s: &'a State, repo: &str) -> &'a [Value] {
    s.skills.get(repo).map_or(&[][..], rows)
}
pub(super) fn id(v: &Value) -> &str {
    match field(v, "id") {
        "" => field(v, "name"),
        id => id,
    }
}
/// A skill's own name: without its plugin or whose it is.
fn short(name: &str) -> &str {
    name.rsplit(['/', ':']).next().unwrap_or(name)
}
/// The word being typed after a "/" or "$", and where it starts. A path or a price is neither.
fn slash(d: &TextEdit) -> Option<(usize, &str)> {
    if d.anchor != d.focus {
        return None;
    }
    let before = d.text.get(..d.focus)?;
    let at = before
        .rfind(|c: char| c.is_whitespace() || matches!(c, '(' | '"'))
        .map_or(0, |i| {
            i + before[i..].chars().next().map_or(1, char::len_utf8)
        });
    let word = &before[at..];
    let query = word.strip_prefix(['/', '$'])?;
    let price = word.starts_with('$') && query.starts_with(|c: char| c.is_ascii_digit());
    let named = |c: char| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ':');
    (!price && query.chars().all(named) && !d.pills().any(|(r, _)| r.end > at))
        .then_some((at, query))
}
/// What was used in this project lately, newest first.
fn lately<'a>(s: &'a State, repo: &str, all: &'a [Value]) -> Vec<&'a Value> {
    let mut out: Vec<&Value> = vec![];
    let runs = s
        .runs
        .iter()
        .filter(|r| r["skills"].is_array() || s.visible(field(r, "id")))
        .filter(|r| s.team_path(field(r, "id")).as_deref() == Some(repo));
    for r in runs {
        let run = field(r, "id");
        let said = s
            .messages
            .iter()
            .rev()
            .filter(|m| m["run"] == run)
            .flat_map(|m| rows(&m["skills"]));
        for name in said.chain(rows(&r["skills"])).filter_map(Value::as_str) {
            if let Some(v) = all.iter().find(|v| id(v) == name && v["off"] != true)
                && !out.iter().any(|o| id(o) == name)
            {
                out.push(v)
            }
        }
        if out.len() >= 4 {
            break;
        }
    }
    out.truncate(4);
    out
}
fn chosen(s: &State, key: &str) -> Vec<String> {
    if key == ALWAYS {
        crate::model::listed(profile::now(s, None, "skills"))
    } else {
        seen(s, key).map_or(vec![], picked)
    }
}
fn list<'a>(s: &'a State, menu: &'a SkillMenu, repo: &str) -> Vec<Row<'a>> {
    let every = all(s, repo);
    let taken = chosen(s, &menu.field);
    let free: Vec<&Value> = every
        .iter()
        .filter(|v| !taken.iter().any(|t| t == id(v)))
        .collect();
    let words = search::fold(&menu.query);
    if !menu.plugin.is_empty() {
        let mut out = vec![Row::Back];
        out.extend(
            free.iter()
                .filter(|v| v["plugin"] == menu.plugin && v["off"] != true)
                .filter(|v| search::fold(field(v, "name")).contains(&words))
                .map(|v| Row::Skill(v)),
        );
        return out;
    }
    if !words.is_empty() {
        let mut found: Vec<(usize, &Value)> = free
            .iter()
            .filter_map(|v| {
                let name = search::fold(field(v, "name"));
                let score = search::rank(&name, &words) * 10
                    + usize::from(short(&name).starts_with(words.as_str())) * 20
                    + usize::from(short(&name) == words) * 40
                    + usize::from(search::fold(field(v, "description")).contains(&words));
                (score > 0).then_some((score, *v))
            })
            .collect();
        found.sort_by_key(|(score, v)| (v["off"] == true, std::cmp::Reverse(*score)));
        return found
            .into_iter()
            .map(|(_, v)| {
                if v["off"] == true {
                    Row::Off(v)
                } else {
                    Row::Skill(v)
                }
            })
            .collect();
    }
    let mut out = vec![];
    let recent: Vec<_> = lately(s, repo, every)
        .into_iter()
        .filter(|v| !taken.iter().any(|t| t == id(v)))
        .collect();
    let mut add = |head: &'a str, part: Vec<&'a Value>| {
        if !part.is_empty() {
            out.push(Row::Head(head));
            out.extend(part.into_iter().map(Row::Skill))
        }
    };
    let of = |source: &str| -> Vec<&'a Value> {
        free.iter()
            .copied()
            .filter(|v| v["source"] == source && v["off"] != true)
            .filter(|v| !recent.iter().any(|r| id(r) == id(v)))
            .collect()
    };
    let (project, own) = (of("project"), of("user"));
    add("Used here lately", recent.clone());
    add("In this project", project);
    add("Yours", own);
    let mut plugins: Vec<(&str, usize)> = vec![];
    for v in free.iter().filter(|v| v["off"] != true) {
        match (field(v, "plugin"), plugins.last_mut()) {
            ("", _) => {}
            (p, Some((last, n))) if *last == p => *n += 1,
            (p, _) => plugins.push((p, 1)),
        }
    }
    if !plugins.is_empty() {
        out.push(Row::Head("Plugins"));
        out.extend(plugins.into_iter().map(|(p, n)| Row::Plugin(p, n)))
    }
    let off: Vec<_> = free.iter().filter(|v| v["off"] == true).collect();
    if !off.is_empty() {
        out.push(Row::Head("Off in this project"));
        out.extend(off.into_iter().map(|v| Row::Off(v)))
    }
    out
}
fn choices<'a>(rows: &[Row<'a>]) -> Vec<Row<'a>> {
    rows.iter()
        .filter(|r| !matches!(r, Row::Head(_)))
        .copied()
        .collect()
}

pub fn changed(s: &mut State, key: &str) {
    // A name typed out in full, and a space: that skill, without the list.
    let whole = seen(s, key).and_then(|d| {
        let before = d.text.get(..d.focus)?.strip_suffix(' ')?;
        let at = before.rfind(char::is_whitespace).map_or(0, |i| i + 1);
        let name = before.get(at..)?.strip_prefix('/')?;
        let free = d.anchor == d.focus && !d.pills().any(|(r, _)| r.end > at);
        let known = repo_of(s, key)
            .is_some_and(|r| all(s, &r).iter().any(|v| id(v) == name && v["off"] != true));
        (free && known).then(|| (at..before.len(), name.to_owned(), d.focus))
    });
    if let Some((range, name, caret)) = whole
        && let Some(d) = text(s, key)
    {
        let (before, label) = (range.len(), name.clone());
        d.replace_with_pill(range, name, &label);
        d.set_caret(caret - before + label.len())
    }
    let now = seen(s, key).and_then(|d| slash(d).map(|(at, q)| (at, q.to_owned())));
    let was = s.skill_menu.take();
    if now.is_some()
        && was.is_none()
        && let Some(repo) = repo_of(s, key)
    {
        s.get(Query::Skills(repo))
    }
    s.skill_menu = now.map(|(at, query)| {
        let same = was.filter(|m| m.at == at && m.field == key);
        SkillMenu {
            closed: same.as_ref().is_some_and(|m| m.closed),
            selected: usize::from(same.as_ref().is_some_and(|m| !m.plugin.is_empty())),
            plugin: same.map(|m| m.plugin).unwrap_or_default(),
            field: key.to_owned(),
            at,
            query,
            search: TextEdit::default(),
        }
    })
}
/// Turn a skill off in a project, or on again. Neither its files nor the project change.
fn switch(s: &mut State, repo: String, name: &str, off: bool) {
    if let Some(v) = s
        .skills
        .get_mut(&repo)
        .and_then(Value::as_array_mut)
        .and_then(|all| all.iter_mut().find(|v| id(v) == name))
    {
        if off {
            v["off"] = json!(true)
        } else if let Some(v) = v.as_object_mut() {
            v.remove("off");
        }
    }
    s.post(
        Action::Skill(repo.clone()),
        "skills".into(),
        json!({"repo": repo, "id": name, "off": off}),
    )
}
fn choose(s: &mut State, tx: &mut Tx, n: usize) {
    enum Do {
        Pick(String),
        On(String),
        Open(String),
    }
    let Some(menu) = &s.skill_menu else { return };
    let Some(repo) = repo_of(s, &menu.field) else {
        return;
    };
    let what = match choices(&list(s, menu, &repo)).get(n) {
        Some(Row::Skill(v)) => Do::Pick(id(v).to_owned()),
        Some(Row::Off(v)) => Do::On(id(v).to_owned()),
        Some(Row::Plugin(p, _)) => Do::Open((*p).to_owned()),
        Some(Row::Back) => Do::Open(String::new()),
        _ => return,
    };
    let back = if menu.field == ALWAYS {
        "skill-search".to_owned()
    } else {
        menu.field.clone()
    };
    match what {
        Do::On(name) => switch(s, repo, &name, false),
        Do::Open(plugin) => {
            if let Some(m) = &mut s.skill_menu {
                m.selected = usize::from(!plugin.is_empty());
                m.plugin = plugin
            }
        }
        Do::Pick(name) => {
            let Some(menu) = s.skill_menu.take() else {
                return;
            };
            if menu.field == ALWAYS {
                let mut now = crate::model::listed(profile::now(s, None, "skills"));
                now.push(name);
                profile::put(s, None, "skills", &now.join(", "));
                return;
            }
            if picked_too_many(s, &menu.field) {
                s.error = "A message can include up to eight skills.".into();
                return;
            }
            if let Some(d) = text(s, &menu.field) {
                let end = menu.at + 1 + menu.query.len();
                let space = !d.text[end..].starts_with(char::is_whitespace);
                d.replace_with_pill(menu.at..end, name.clone(), &name);
                if space {
                    d.insert(" ")
                }
            }
        }
    }
    tx.focus(back, false)
}
/// Put a skill in the box in front, after what is there: this thread's, or a new one's on Home.
pub(super) fn add(s: &mut State, tx: &mut Tx, name: &str) {
    let mut key = s.goal_field();
    if s.page == Page::Run && key == "goal" {
        let agent = s.focus().to_owned();
        let draft = (s.run_of(&agent).to_owned(), agent.clone());
        s.drafts.entry(draft).or_default();
        key = format!("message-{agent}")
    } else if key == "goal" && s.page != Page::Home {
        s.home()
    }
    if picked_too_many(s, &key) {
        s.error = "A message can include up to eight skills.".into();
        return;
    }
    if let Some(d) = text(s, &key)
        && !picked(d).iter().any(|p| p == name)
    {
        d.set_caret(d.text.len());
        if !d.text.is_empty() && !d.text.ends_with(char::is_whitespace) {
            d.insert(" ")
        }
        let at = d.text.len();
        d.insert("/");
        d.replace_with_pill(at..at + 1, name.to_owned(), name);
        d.insert(" ")
    }
    tx.focus(key, false)
}
fn picked_too_many(s: &State, key: &str) -> bool {
    seen(s, key).is_some_and(|d| picked(d).len() >= 8)
}
fn key(s: &mut State, field: &str, event: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(menu) = s
        .skill_menu
        .as_ref()
        .filter(|m| !m.closed && m.field == field)
    else {
        return false;
    };
    let Some(repo) = repo_of(s, field) else {
        return false;
    };
    let found = choices(&list(s, menu, &repo)).len();
    let selected = menu.selected.min(found.saturating_sub(1));
    match event.key {
        Key::Escape => {
            if let Some(m) = &mut s.skill_menu {
                if !m.plugin.is_empty() {
                    m.plugin.clear();
                    m.selected = 0
                } else if field == ALWAYS {
                    s.skill_menu = None
                } else {
                    m.closed = true
                }
            }
        }
        _ if found == 0 => return false,
        Key::Up | Key::Down => {
            let step = if event.key == Key::Down { 1 } else { found - 1 };
            let next = (selected + step) % found;
            if let Some(m) = &mut s.skill_menu {
                m.selected = next
            }
            tx.scroll_into_view(format!("skill-{next}"))
        }
        Key::Enter | Key::Tab => choose(s, tx, selected),
        _ => return false,
    }
    tx.instant();
    true
}

/// Lets `editor`, keyed `id`, pick skills with "/" and tag people with "@".
pub(super) fn picking(editor: El, id: &str) -> El {
    let (typed, moved, pressed, opened) =
        (id.to_owned(), id.to_owned(), id.to_owned(), id.to_owned());
    editor
        .on_input_change(move |s: &mut State, _: &mut Tx| {
            changed(s, &typed);
            tag_menu::changed(s, &typed)
        })
        .on_input_selection(move |s: &mut State, _: &mut Tx| {
            changed(s, &moved);
            tag_menu::changed(s, &moved)
        })
        .on_input_key(move |s: &mut State, event: &KeyEvent, tx: &mut Tx| {
            key(s, &pressed, event, tx) || tag_menu::key(s, &pressed, event, tx)
        })
        .pill_style(|id| {
            if id.starts_with('@') {
                person()
            } else {
                style()
            }
        })
        .pill_copy_text(|id| {
            Some(if id.starts_with('@') {
                id.to_owned()
            } else {
                format!("/{id}")
            })
        })
        .on_pill_press(move |s: &mut State, id: &str, _, _| {
            if !id.starts_with('@')
                && let Some(repo) = repo_of(s, &opened)
            {
                s.read_skill(repo, id)
            }
            false
        })
}
/// Somebody named in a new thread's words.
fn person() -> rune::PillStyle {
    rune::PillStyle::new()
        .bg(ink(TINT).alpha(0.17))
        .fg(ink(NAME))
        .radius(7.)
}
fn style() -> rune::PillStyle {
    rune::PillStyle::new()
        .icon(&BOOK)
        .bg(ink(TINT).alpha(0.17))
        .fg(ink(NAME))
        .radius(7.)
}
/// A skill as a chip of its own.
fn chip_of(name: &str) -> El {
    line()
        .h(24.)
        .gap(5.)
        .px(8.)
        .radius(7.)
        .fill(ink(TINT).alpha(0.17))
        .child(icon(&BOOK, 13.).color(ink(NAME)))
        .child(label(short(name), 12.5, 500., NAME))
}

/// A sent message: its text without the slashes, and where each skill's name is in it.
pub(super) fn named(t: &str, skills: &[Value]) -> (String, Vec<(std::ops::Range<usize>, String)>) {
    let (mut out, mut at, mut from) = (String::new(), vec![], 0);
    let mut names: Vec<&str> = skills.iter().filter_map(Value::as_str).collect();
    names.sort_by_key(|n| std::cmp::Reverse(n.len()));
    for (i, _) in t.match_indices(['/', '$']) {
        let free = i >= from && !t[..i].ends_with(|c: char| c.is_alphanumeric() || c == '/');
        let Some(name) = names.iter().find(|n| {
            t[i + 1..].starts_with(**n)
                && !t[i + 1 + n.len()..]
                    .starts_with(|c: char| c.is_alphanumeric() || matches!(c, '-' | '_' | '/'))
        }) else {
            continue;
        };
        if !free {
            continue;
        }
        out.push_str(&t[from..i]);
        let start = out.len();
        out.push_str(short(name));
        at.push((start..out.len(), (*name).to_owned()));
        from = i + 1 + name.len()
    }
    out.push_str(&t[from..]);
    (out, at)
}
pub(super) fn chips(mut words: El, at: &[(std::ops::Range<usize>, String)]) -> El {
    for (range, _) in at {
        words = words.pill(range.clone(), style().bg(ink(TINT).alpha(0.22)))
    }
    words
}

/// The skills one step opened.
pub(super) fn opened(v: &Value) -> impl Iterator<Item = &str> {
    rows(&v["tool"]["skills"]).iter().filter_map(Value::as_str)
}
/// "using verify-checkout": what an agent is at while the skill it was given, or has just opened, is
/// the last thing in its thread.
pub(super) fn using(heard: &Value, last: Option<&Value>) -> Option<String> {
    last.and_then(|v| opened(v).next())
        .or_else(|| rows(heard).first().and_then(Value::as_str))
        .map(|name| format!("using {}", short(name)))
}
/// "Used verify-checkout and payments-rules". Each opens to be read.
pub(super) fn used(run: &str, names: &[&str]) -> El {
    let (mut words, mut links) = ("Used ".to_owned(), vec![]);
    for (i, name) in names.iter().enumerate() {
        words += match i {
            0 => "",
            _ if i + 1 == names.len() => " and ",
            _ => ", ",
        };
        let start = words.len();
        words += short(name);
        links.push(rune::Link::new(
            start..words.len(),
            format!("skill:{run}:{name}"),
        ))
    }
    let mut line_ = rune::rich(words, Vec::<rune::Span>::new())
        .font(TextStyle::new(12.5, 430.).lh(18.))
        .color(ink(MUTED))
        .wrap();
    for link in links {
        line_ = line_.link(link)
    }
    line()
        .items_start()
        .gap(8.)
        .py(5.)
        .child(
            row()
                .h(18.)
                .items_center()
                .child(icon(&BOOK, 13.).color(ink(DIM))),
        )
        .child(
            line_
                .on_link(|s: &mut State, target, _| open(s, target))
                .shrink()
                .min_w(0.),
        )
}
/// A link to a skill: "skill:<run>:<id>".
pub(super) fn open(s: &mut State, target: &str) {
    let Some((run, name)) = target
        .strip_prefix("skill:")
        .and_then(|t| t.split_once(':'))
    else {
        return;
    };
    match s.team_path(run) {
        Some(repo) => s.read_skill(repo, name),
        None => s.error = "capcomd doesn’t know where this project is on this Mac.".into(),
    }
}

fn whose(v: &Value, project: &str) -> String {
    match field(v, "source") {
        "project" => format!("In {project}"),
        "user" => "Yours, in every project".into(),
        "plugin" => format!("From the {} plugin", field(v, "plugin")),
        _ => "Comes with capcomd".into(),
    }
}
fn comes_with(v: &Value) -> String {
    let count = |k: &str, one: &str| match v[k].as_u64().unwrap_or(0) {
        0 => None,
        1 => Some(format!("1 {one}")),
        n => Some(format!("{n} {one}s")),
    };
    let all: Vec<_> = [count("scripts", "script"), count("guides", "guide")]
        .into_iter()
        .flatten()
        .collect();
    if all.is_empty() {
        String::new()
    } else {
        format!("Comes with {}", all.join(" and "))
    }
}
pub(super) fn project_name(repo: &str) -> &str {
    folder_name(repo)
}

/// Where the list was opened from.
fn anchor(menu: &SkillMenu) -> String {
    match menu.field.as_str() {
        ALWAYS => "always-add".to_owned(),
        key => format!("box-{key}"),
    }
}
/// A press down to here closes the list. The box under it stays usable.
pub(super) fn over(s: &State, cx: &Cx<State>) -> f32 {
    let menu = s.skill_menu.as_ref();
    let at = menu.and_then(|m| cx.window_layout(&anchor(m)));
    match at {
        Some([_, y, ..]) if menu.is_some_and(|m| m.field != ALWAYS) => y,
        _ => cx.window_size().1,
    }
}
/// The list, over the box it was opened from.
pub(super) fn overlay(s: &State, cx: &Cx<State>) -> Option<El> {
    let menu = s.skill_menu.as_ref().filter(|m| !m.closed)?;
    let always = menu.field == ALWAYS;
    // Gone with its field: another page, or a pane that closed.
    let [x, y, w, h] = cx.window_layout(&anchor(menu))?;
    let repo = repo_of(s, &menu.field)?;
    let project = project_name(&repo);
    // Until the daemon has said, there is nothing to say.
    s.skills.get(&repo)?;
    let every = list(s, menu, &repo);
    let picks = choices(&every);
    let selected = menu.selected.min(picks.len().saturating_sub(1));
    let (window_w, window_h) = cx.window_size();
    let width = if always { 600. } else { w }.min(window_w - 24.);
    let both = width >= BOTH;
    let mut height = 14.;
    let mut column = col()
        .key("skill-list")
        .role("listbox")
        .label("Skills")
        .w(if both { LIST } else { width - 1. })
        .h_full()
        .px(8.)
        .pb(8.)
        .pt(4.)
        .scroll(ScrollSpec::default());
    if always {
        column = column.child(
            row().w_full().px(4.).py(4.).child(
                prose(&menu.search, "skill-search", "Search skills")
                    .single_line()
                    .w_full()
                    .on_edit_opt(|s: &mut State| s.skill_menu.as_mut().map(|m| &mut m.search))
                    .on_input_change(|s: &mut State, _: &mut Tx| {
                        if let Some(m) = &mut s.skill_menu {
                            m.query = m.search.text.trim().to_owned();
                            m.selected = usize::from(!m.plugin.is_empty())
                        }
                    })
                    .on_input_key(|s: &mut State, event: &KeyEvent, tx: &mut Tx| {
                        key(s, ALWAYS, event, tx)
                    }),
            ),
        );
        height += 40.
    }
    let (mut n, searching) = (0, !menu.query.is_empty() && menu.plugin.is_empty());
    for r in &every {
        let (words, note, tone) = match r {
            Row::Head(words) => {
                let words = match *words {
                    "In this project" => project.to_owned(),
                    "Off in this project" => format!("Off in {project}"),
                    words => words.to_owned(),
                };
                column = column.child(
                    row()
                        .h(HEAD)
                        .px(12.)
                        .pb(4.)
                        .items_end()
                        .child(label(words, 12., 500., DIM)),
                );
                height += HEAD;
                continue;
            }
            Row::Skill(v) => {
                let name = field(v, "name");
                let from = match field(v, "source") {
                    _ if !searching => String::new(),
                    "project" => project.to_owned(),
                    "user" => "Yours".into(),
                    "plugin" => field(v, "plugin").to_owned(),
                    _ => "capcomd".into(),
                };
                let own = if searching && field(v, "plugin").is_empty() || !searching {
                    short(name)
                } else {
                    name
                };
                (own.to_owned(), from, WHITE)
            }
            Row::Off(v) => (field(v, "name").to_owned(), "Turn on".into(), MUTED),
            Row::Plugin(p, count) => ((*p).to_owned(), count.to_string(), WHITE),
            Row::Back => ("All skills".to_owned(), String::new(), MUTED),
        };
        let (i, on) = (n, n == selected);
        n += 1;
        height += ROW;
        let mut inside = line().w_full().h(ROW).gap(8.).pl(12.).pr(10.);
        if matches!(r, Row::Back) {
            inside = inside.child(icon(&LEFT, 11.).color(ink(MUTED)))
        }
        inside = inside.child(label(&words, 13., 430., tone).grow(1.).shrink().min_w(0.));
        if !note.is_empty() {
            let tone = if matches!(r, Row::Off(_)) { WHITE } else { DIM };
            inside = inside.child(label(&note, 12., 450., tone))
        }
        if matches!(r, Row::Plugin(..)) {
            inside = inside.child(icon(&RIGHT, 10.).color(ink(DIM)))
        }
        let spoken = if note.is_empty() {
            words
        } else {
            format!("{words}, {note}")
        };
        column = column.child(
            button(inside, format!("skill-{i}"), spoken, on)
                .role("option")
                .focusable(false)
                .radius(9.)
                .hover_fill(veil(0.))
                .on_hover_change(move |s: &mut State, over, tx: &mut Tx| {
                    if over && let Some(m) = &mut s.skill_menu {
                        m.selected = i;
                        tx.instant()
                    }
                })
                .on_press(move |s: &mut State, tx: &mut Tx| choose(s, tx, i)),
        )
    }
    if picks.is_empty() {
        column = column.child(row().px(12.).py(12.).child(label(
            "No skill matches.",
            13.,
            430.,
            MUTED,
        )))
    }
    let above = y - 20.;
    let below = window_h - y - h - 20.;
    let least = if both { LEAST } else { 60. };
    let want = height.clamp(least, MOST);
    let up = above >= want || above > below;
    let height = want.min(if up { above } else { below }).max(100.);
    let mut card = row().w_full().h_full().child(column);
    if both && let Some(on) = picks.get(selected) {
        card = card.child(look(on, &every, &repo, project, width - LIST))
    }
    let left = if always {
        (x + w - width).clamp(12., (window_w - width - 12.).max(12.))
    } else {
        x
    };
    Some(
        card.key("skill-menu")
            .role("dialog")
            .label("Skills")
            .w(width)
            .h(height)
            .radius(18.)
            .continuous_corners()
            .clip_rounded(18.)
            .border(0.5, veil(0.20))
            .fill(ink(0x2c2c2f))
            .shadow(16., 40., ink(0).alpha(0.5))
            .absolute(left, if up { y - 10. - height } else { y + h + 10. }),
    )
}
/// The selected one, beside the list: enough to know if it is the right one.
fn look(on: &Row, every: &[Row], repo: &str, project: &str, width: f32) -> El {
    let side = col()
        .key("skill-look")
        .w(width)
        .h_full()
        .fill(veil(0.035))
        .px(20.)
        .pt(18.)
        .pb(14.)
        .gap(9.);
    let words = |t: &str, tone: u32| {
        rune::text(t.to_owned())
            .font(TextStyle::new(13., 400.).lh(19.))
            .color(ink(tone))
            .w_full()
            .wrap()
    };
    let v = match on {
        Row::Skill(v) | Row::Off(v) => v,
        Row::Plugin(p, n) => {
            return side
                .child(label(*p, 14.5, 560., WHITE))
                .child(words(&plural(*n, "skill"), MUTED));
        }
        Row::Back => {
            let n = every.iter().filter(|r| matches!(r, Row::Skill(_))).count();
            return side.child(words(&plural(n, "skill"), MUTED));
        }
        Row::Head(_) => return side,
    };
    let off = matches!(on, Row::Off(_));
    let (name, at, read_at) = (id(v).to_owned(), repo.to_owned(), repo.to_owned());
    let to_read = name.clone();
    let with = comes_with(v);
    side.child(label(field(v, "name"), 14.5, 560., WHITE).w_full())
        .child(words(field(v, "description"), MUTED).max_lines(9))
        .child(space())
        .children((!with.is_empty()).then(|| label(&with, 12., 430., MUTED)))
        .child(
            line()
                .w_full()
                .gap(4.)
                .child(
                    label(whose(v, project), 12., 430., DIM)
                        .grow(1.)
                        .shrink()
                        .min_w(0.),
                )
                .child(quiet("skill-read", "Read", move |s| {
                    s.read_skill(read_at.clone(), &to_read)
                }))
                .child(quiet(
                    "skill-switch",
                    if off { "Turn on" } else { "Turn off" },
                    move |s| switch(s, at.clone(), &name, !off),
                )),
        )
}
fn plural(n: usize, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}
fn quiet(key: &str, name: &str, f: impl Fn(&mut State) + 'static) -> El {
    button(
        line().h(24.).px(8.).child(label(name, 12., 500., WHITE)),
        key.to_owned(),
        name,
        false,
    )
    .focusable(false)
    .radius(7.)
    .on_press(move |s: &mut State| f(s))
}

/// On an agent's page: what they always work with.
pub(super) fn always(s: &State, name: &str) -> Option<El> {
    if profile::row_of(s, None, "skills").is_null() {
        return None;
    }
    let now = crate::model::listed(profile::now(s, None, "skills"));
    let mut chips = line().key("always").w_full().gap(6.).wrap();
    for one in &now {
        let (left, read) = (
            now.iter()
                .filter(|n| *n != one)
                .cloned()
                .collect::<Vec<_>>()
                .join(", "),
            one.clone(),
        );
        chips = chips.child(
            line()
                .gap(0.)
                .child(
                    button(chip_of(one), format!("always-{one}"), short(one), false)
                        .radius(7.)
                        .on_press(move |s: &mut State| {
                            let repo = s.prefs.repo.clone();
                            s.read_skill(repo, &read)
                        }),
                )
                .child(
                    tool(
                        &format!("always-drop-{one}"),
                        &format!("Remove {}", short(one)),
                        &CLOSE,
                        false,
                        move |s| profile::put(s, None, "skills", &left),
                    )
                    .size(20., 24.),
                ),
        )
    }
    let open = s.skill_menu.as_ref().is_some_and(|m| m.field == ALWAYS);
    chips = chips.child(
        button(
            line()
                .h(24.)
                .gap(5.)
                .px(9.)
                .radius(7.)
                .fill(veil(0.08))
                .child(icon(&PLUS, 11.).color(ink(WHITE)))
                .child(label("Add", 12.5, 480., WHITE)),
            "always-add",
            "Add a skill they always use",
            false,
        )
        .radius(7.)
        .expanded(open)
        .on_press(move |s: &mut State, tx: &mut Tx| {
            if open {
                s.skill_menu = None;
                return;
            }
            s.get(Query::Skills(s.prefs.repo.clone()));
            s.skill_menu = Some(SkillMenu {
                field: ALWAYS.into(),
                ..Default::default()
            });
            tx.focus_when_shown("skill-search", false)
        }),
    );
    Some(
        col()
            .w_full()
            .px(12.)
            .py(12.)
            .gap(8.)
            .child(label("Always uses", 12.5, 500., MUTED))
            .child(chips)
            .child(sub(format!(
                "{name} can use any other skill when the task needs it."
            ))),
    )
}
