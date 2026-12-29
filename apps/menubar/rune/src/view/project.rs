//! The project of a new thread, on its button: a new one named from the words, one of those there are, or
//! any folder. Under the box, what keeps it from starting and what agents won't see.
use super::*;
use crate::{Hold, Hosting};

const ROW: f32 = 32.;
const WIDTH: f32 = 320.;
/// Projects before the list scrolls.
const SHOWN: usize = 7;

#[derive(Default)]
pub struct ProjectMenu {
    /// The new project's name; it narrows the list too.
    pub name: TextEdit,
    /// The name it opened with: until it is changed every project is listed.
    first: String,
    selected: Option<usize>,
    searched: String,
}
impl ProjectMenu {
    /// Open, with the name the words gave.
    pub fn named(name: &str) -> Self {
        let mut edit = TextEdit::new(name);
        edit.set_selection(0, name.len());
        Self {
            name: edit,
            first: name.to_owned(),
            ..Default::default()
        }
    }
}
#[derive(Clone, PartialEq)]
enum Pick {
    New,
    Known(String),
    Browse,
}

/// Choose where new projects are made.
pub(super) fn pick_parent(tx: &mut Tx, now: &str) {
    let directory = std::path::Path::new(now);
    tx.open_folder(
        rune::FileDialogOptions {
            title: "Where new projects go".into(),
            confirm_label: Some("Use This Folder".into()),
            directory: directory.is_absolute().then(|| directory.to_owned()),
            ..Default::default()
        },
        |s: &mut State, result, _| match result {
            Ok(Some(p)) => {
                s.prefs.projects_dir = p.to_string_lossy().into_owned();
                s.save()
            }
            Ok(None) => (),
            Err(e) => s.error = e.to_string(),
        },
    )
}
/// Open the system's folder picker. On Home the folder that is chosen is used right away.
pub(super) fn pick(tx: &mut Tx, near: &str) {
    let directory = std::path::Path::new(near.trim());
    tx.open_folder(
        rune::FileDialogOptions {
            title: "Choose a Folder".into(),
            confirm_label: Some("Use This Folder".into()),
            directory: directory.is_absolute().then(|| directory.to_owned()),
            ..Default::default()
        },
        |s: &mut State, result, _| match result {
            Ok(Some(p)) => {
                let path = p.to_string_lossy();
                if s.page == Page::Folder {
                    s.path = TextEdit::new(path);
                    s.inspect_folder()
                } else {
                    s.held = None;
                    s.add_folder(&path)
                }
            }
            Err(e) => s.error = e.to_string(),
            _ => (),
        },
    )
}

/// The project a new thread starts in.
pub(super) fn chip(s: &State) -> El {
    let hold = s.hold();
    let (name, tone) = match &hold {
        Some(Hold::Home) => ("Home folder".to_owned(), AMBER),
        Some(Hold::Big(name)) => (name.clone(), AMBER),
        _ if !s.prefs.repo.is_empty() => (s.folder().to_owned(), WHITE),
        _ => match s.fresh_name() {
            name if name.is_empty() => ("New project".into(), WHITE),
            name => (name, WHITE),
        },
    };
    let new = s.prefs.repo.is_empty();
    let mark = if new {
        icon(&attach::FOLDER, 14.).color(ink(if hold.is_some() { tone } else { MUTED }))
    } else {
        folders::badge(&name, 16.).opacity(if matches!(hold, Some(Hold::Moved(..))) {
            0.45
        } else {
            1.
        })
    };
    button(
        line()
            .h(26.)
            .gap(6.)
            .px(7.)
            .child(mark)
            .child(label(&name, 12.5, 400., tone).shrink().min_w(0.)),
        "repo",
        name.clone(),
        s.project_menu.is_some(),
    )
    .radius(13.)
    .max_w(190.)
    .shrink()
    .min_w(36.)
    .expanded(s.project_menu.is_some())
    .on_press(toggle)
}
pub(super) fn toggle(s: &mut State, tx: &mut Tx) {
    if s.project_menu.take().is_some() {
        return;
    }
    s.local_menu = false;
    s.lead_menu = None;
    s.branch_menu = None;
    let name = if s.prefs.repo.is_empty() {
        s.fresh_name()
    } else {
        String::new()
    };
    s.get(Query::Known);
    s.project_menu = Some(ProjectMenu::named(&name));
    tx.focus("project-name", false)
}
/// The name as typed, when it is one: until somebody types it is only what the words gave.
fn typed(m: &ProjectMenu) -> &str {
    if m.name.text == m.first {
        ""
    } else {
        m.name.text.trim()
    }
}
fn list(s: &State, m: &ProjectMenu) -> Vec<(String, String)> {
    let query = search::fold(typed(m));
    let mut found: Vec<_> = s
        .places()
        .into_iter()
        .filter_map(|(path, name)| {
            let score = if query.is_empty() {
                1
            } else {
                search::rank(&search::fold(&name), &query)
            };
            (score > 0).then_some((score, name, path))
        })
        .collect();
    found.sort_by_key(|f| std::cmp::Reverse(f.0));
    found.into_iter().map(|f| (f.1, f.2)).collect()
}
fn picks(s: &State, m: &ProjectMenu) -> Vec<Pick> {
    let known = list(s, m).into_iter().map(|(_, path)| Pick::Known(path));
    std::iter::once(Pick::New)
        .chain(known)
        .chain([Pick::Browse])
        .collect()
}
/// What Return takes: with a project chosen, typing looks for another one; else it names the new one.
fn at(s: &State, m: &ProjectMenu) -> usize {
    match m.selected.filter(|_| m.searched == m.name.text) {
        Some(at) => at,
        None => {
            let looking = !s.prefs.repo.is_empty() && !typed(m).is_empty();
            usize::from(looking && !list(s, m).is_empty())
        }
    }
}
fn choose(s: &mut State, tx: &mut Tx, pick_: &Pick) {
    let Some(m) = s.project_menu.take() else {
        return;
    };
    match pick_ {
        Pick::New => {
            let name = m.name.text.trim().to_owned();
            if !s.prefs.repo.is_empty() || s.held.is_some() {
                s.new_project()
            }
            // Emptied, or left as it was: the words name it.
            s.fresh = if name == m.first && s.fresh.is_empty() {
                String::new()
            } else {
                name
            }
        }
        Pick::Known(path) => {
            if *path != s.prefs.repo || s.held.is_some() {
                s.select_repo(path.clone())
            }
        }
        Pick::Browse => pick(tx, &s.prefs.repo),
    }
    tx.focus("goal", false)
}
fn key(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(m) = &s.project_menu else {
        return false;
    };
    let (picks, now) = (picks(s, m), at(s, m));
    match event.key {
        Key::Escape => {
            s.project_menu = None;
            tx.focus("goal", false)
        }
        Key::Up | Key::Down => {
            let step = if event.key == Key::Down {
                1
            } else {
                picks.len() - 1
            };
            let next = (now + step) % picks.len();
            if let Some(m) = &mut s.project_menu {
                m.selected = Some(next);
                m.searched.clone_from(&m.name.text)
            }
            tx.scroll_into_view(format!("project-{next}"))
        }
        Key::Enter => {
            if let Some(p) = picks.get(now) {
                choose(s, tx, p)
            }
        }
        _ => return false,
    }
    tx.instant();
    true
}
fn rule() -> El {
    col()
        .w_full()
        .py(5.)
        .child(el().w_full().h(1.).fill(veil(0.08)))
}
pub(super) fn overlay(s: &State, m: &ProjectMenu, cx: &Cx<State>) -> El {
    let (found, now) = (list(s, m), at(s, m));
    let all = s.places().len();
    // A name that is nobody's yet needs no list.
    let naming = found.is_empty() && all > 0 && s.prefs.repo.is_empty();
    let listed = if naming {
        0.
    } else {
        11. + ROW * found.len().clamp(1, SHOWN) as f32
    };
    let height = 10. + ROW * 2. + 11. + listed;
    let name = line()
        .key("project-0")
        .w_full()
        .h(ROW)
        .px(8.)
        .gap(8.)
        .radius(6.)
        .fill(veil(if now == 0 { 0.09 } else { 0. }))
        .child(icon(&PLUS, 14.).color(ink(MUTED)))
        .child(
            input(&m.name, "project-name", "New project")
                .single_line()
                .on_edit_opt(|s: &mut State| s.project_menu.as_mut().map(|m| &mut m.name)),
        )
        .child(label("~/Projects", 11.5, 430., DIM));
    let mut list = col()
        .key("project-list")
        .role("listbox")
        .label("Projects")
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .scroll(ScrollSpec::default());
    if found.is_empty() {
        list = list.child(line().h(ROW).px(8.).child(sub(if s.known.is_null() {
            "Reading your projects…"
        } else if all == 0 {
            "Your projects will be here"
        } else {
            "No project with that name"
        })))
    }
    for (i, (name, path)) in found.iter().enumerate() {
        let i = i + 1;
        let gone = s.listed(path)["missing"] == true;
        let (on, chosen) = (i == now, *path == s.prefs.repo);
        // Two of a name are told apart by where they are.
        let twins = found.iter().filter(|f| f.0 == *name).count() > 1;
        let about = if gone {
            "Moved".to_owned()
        } else if twins {
            crate::projects::tilde(path)
        } else {
            String::new()
        };
        let row = line()
            .w_full()
            .h(ROW)
            .px(8.)
            .gap(8.)
            .child(folders::badge(name, 18.).opacity(if gone { 0.45 } else { 1. }))
            .child(
                label(name, 12.5, 470., if on || chosen { WHITE } else { MUTED })
                    .grow(1.)
                    .shrink()
                    .min_w(0.),
            )
            .child(label(&about, 11.5, 430., DIM).shrink().min_w(0.))
            .children(chosen.then(|| icon(&branch_menu::CHECK, 13.).color(ink(WHITE))));
        let to = Pick::Known(path.clone());
        list = list.child(
            button(row, format!("project-{i}"), name.clone(), on)
                .role("option")
                .a11y_selected(chosen)
                .focusable(false)
                .radius(6.)
                .help(crate::projects::tilde(path))
                .on_press(move |s: &mut State, tx: &mut Tx| choose(s, tx, &to)),
        )
    }
    let last = found.len() + 1;
    let browse = line()
        .w_full()
        .h(ROW)
        .px(8.)
        .gap(8.)
        .child(icon(&attach::FOLDER, 14.).color(ink(MUTED)))
        .child(label("Choose a folder…", 12.5, 470., MUTED))
        .child(space())
        .child(label("⌘O", 11.5, 430., DIM));
    dropdown(cx, "project-menu", "repo", WIDTH, false, true, height)
        .role("dialog")
        .label("Project")
        .h(height)
        .modal(true, |s: &mut State| s.project_menu = None)
        .on_key_preview(key)
        .child(name)
        .children((!naming).then(rule))
        .children((!naming).then_some(list))
        .child(rule())
        .child(
            button(
                browse,
                format!("project-{last}"),
                "Choose a folder…",
                now == last,
            )
            .role("option")
            .focusable(false)
            .radius(6.)
            .on_press(|s: &mut State, tx: &mut Tx| choose(s, tx, &Pick::Browse)),
        )
}

fn small(key: &str, name: &str, main: bool) -> El {
    let b = button(
        line()
            .h(28.)
            .px(11.)
            .child(label(name, 12.5, 540., if main { GROUND } else { WHITE })),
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
/// "a", "a and b", "a, b and 3 more".
fn several(all: &[&str]) -> String {
    match all {
        [] => String::new(),
        [one] => (*one).into(),
        [a, b] => format!("{a} and {b}"),
        [a, b, rest @ ..] => format!("{a}, {b} and {} more", rest.len()),
    }
}
/// Under the box: what has to be known before starting, with its one way on.
pub(super) fn notice(s: &State) -> Option<El> {
    if let Some(h) = &s.hosting {
        return Some(host(s, h));
    }
    let row = |words: String, tone: u32, acts: Vec<El>| {
        row()
            .key("project-notice")
            .role("status")
            .w_full()
            .items_center()
            .gap(8.)
            .pl(14.)
            .pr(10.)
            .pt(9.)
            .transition(rune::Transition::reveal(rune::Edge::Top))
            .child(
                text(words)
                    .font(TextStyle::new(12.5, 430.))
                    .color(ink(tone))
                    .wrap()
                    .w(0.)
                    .grow(1.)
                    .shrink()
                    .min_w(0.),
            )
            .children(acts)
    };
    let browse = |name: &str| {
        small("project-pick", name, false)
            .on_press(|s: &mut State, tx: &mut Tx| pick(tx, &s.prefs.repo.clone()))
    };
    match s.hold() {
        Some(Hold::Home) => {
            return Some(row(
                "That’s everything you have. Pick one folder inside it.".into(),
                AMBER,
                vec![browse("Choose…")],
            ));
        }
        Some(Hold::Big(name)) => {
            return Some(row(
                format!("{name} has too many files for agents. Pick one folder inside it."),
                AMBER,
                vec![browse("Choose…")],
            ));
        }
        Some(Hold::Moved(name, at)) => {
            return Some(row(
                format!("{name} isn’t in {at} any more."),
                AMBER,
                vec![browse("Find it…")],
            ));
        }
        None => {}
    }
    let secrets = s.secrets();
    if s.prefs.repo.is_empty() || secrets.is_empty() {
        return None;
    }
    let names = several(&secrets);
    if !s.allowing {
        return Some(row(
            format!("Agents won’t see {names}."),
            MUTED,
            vec![
                small("secrets-allow", "Allow…", false).on_press(|s: &mut State| s.allowing = true),
            ],
        ));
    }
    Some(row(
        format!("Let agents read {names}? They look like they hold passwords or keys."),
        AMBER,
        vec![
            small("secrets-keep", "Keep them out", false)
                .on_press(|s: &mut State| s.allowing = false),
            small("secrets-yes", "Allow", true)
                .disabled(s.busy || !s.online)
                .on_press(|s: &mut State| {
                    let all = s.secrets().into_iter().map(str::to_owned).collect();
                    s.open_folder(&s.prefs.repo.clone(), Some(all))
                }),
        ],
    ))
}
/// What putting the folder on GitHub does, before it is done.
fn host(s: &State, h: &Hosting) -> El {
    let name = folders::name(&h.path);
    let o = &h.options;
    let mut card = col()
        .key("host-card")
        .role("group")
        .label(format!("Put {name} on GitHub"))
        .w_full()
        .mt(10.)
        .padding(14.)
        .gap(4.)
        .radius(14.)
        .continuous_corners()
        .fill(veil(0.055))
        .border(0.5, veil(0.09))
        .child(
            line()
                .w_full()
                .child(label(format!("Put {name} on GitHub"), 13.5, 580., WHITE))
                .child(space())
                .child(tool("host-close", "Close", &CLOSE, false, |s| {
                    s.hosting = None
                })),
        );
    if o.is_null() {
        return card.child(sub("Looking at what would go there…"));
    }
    let accounts = rows(&o["accounts"]);
    if o["ghReady"] != true || accounts.is_empty() {
        return card.child(sub(
            "GitHub isn’t connected on this Mac. Run “gh auth login” in Terminal, then try again.",
        ));
    }
    let entry = |body: El, about: &str| {
        line()
            .w_full()
            .h(34.)
            .gap(9.)
            .child(body)
            .child(label(about, 11.5, 430., DIM))
    };
    let who = field(&accounts[h.account % accounts.len()], "login");
    let many = accounts.len();
    let account = line()
        .grow(1.)
        .gap(9.)
        .child(marks::place("github", 14.))
        .child(label(who, 13., 460., WHITE));
    card = card.child(if many > 1 {
        button(
            entry(account, "Change account"),
            "host-account",
            "Account",
            false,
        )
        .a11y_value(who)
        .w_full()
        .radius(7.)
        .on_press(move |s: &mut State| {
            if let Some(h) = &mut s.hosting {
                h.account = (h.account + 1) % many
            }
        })
    } else {
        entry(account, "Account")
    });
    card = card.child(entry(
        line()
            .grow(1.)
            .gap(9.)
            .child(icon(&viewer::FILE, 14.).color(ink(MUTED)))
            .child(
                input(&h.name, "host-name", "Name on GitHub")
                    .single_line()
                    .on_edit_opt(|s: &mut State| s.hosting.as_mut().map(|h| &mut h.name)),
            ),
        "Name",
    ));
    let files = o["files"].as_u64().unwrap_or(0);
    let secret: Vec<_> = rows(&o["blocked"])
        .iter()
        .map(|b| field(b, "path"))
        .collect();
    let count = format!("{files} {}", if files == 1 { "file" } else { "files" });
    let safe = secret.is_empty();
    card = card.child(col().w_full().py(4.).child(if safe {
        tasks::note(
            &branch_menu::CHECK,
            &format!("{count}, no secrets"),
            MUTED,
            1,
        )
    } else {
        tasks::note(
            &tasks::WARN,
            &format!(
                "{} would go there too. Add {} to .gitignore first.",
                several(&secret),
                if secret.len() == 1 { "it" } else { "them" }
            ),
            AMBER,
            3,
        )
    }));
    let off =
        s.busy || !s.online || h.creating || h.name.text.trim().is_empty() || !safe || files == 0;
    card.child(
        row()
            .gap(8.)
            .pt(4.)
            .child(
                small(
                    "host-private",
                    if h.creating {
                        "Creating…"
                    } else {
                        "Create it, private"
                    },
                    true,
                )
                .disabled(off)
                .on_press(|s: &mut State| s.host_now("private")),
            )
            .child(
                small("host-public", "Make it public", false)
                    .disabled(off)
                    .on_press(|s: &mut State| s.host_now("public")),
            ),
    )
}
