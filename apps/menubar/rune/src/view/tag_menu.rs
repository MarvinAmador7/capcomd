//! Tagging a teammate: "@" in a message or a goal lists the project's team beside the words. The
//! text keeps the keyboard; arrows and Return, or a press, put the name in.
use super::*;
use crate::Person;

const ROW: f32 = 34.;
const WIDTH: f32 = 320.;

pub struct TagMenu {
    /// The text field it belongs to, and where in it the "@" is.
    field: String,
    at: usize,
    query: String,
    selected: usize,
    /// Escape: this "@" is only a character.
    closed: bool,
}
/// The "@" the caret is writing after, and what follows it.
fn tag(d: &TextEdit) -> Option<(usize, &str)> {
    if d.anchor != d.focus {
        return None;
    }
    let before = d.text.get(..d.focus)?;
    let at = before.rfind('@')?;
    let query = &before[at + 1..];
    let opens = before[..at]
        .chars()
        .next_back()
        .is_none_or(|c| c.is_whitespace() || matches!(c, '(' | '"' | ','));
    let chip = d.pills().any(|(r, _)| r.end > at);
    (opens && !chip && !query.contains(char::is_whitespace)).then_some((at, query))
}
pub(super) fn text<'a>(s: &'a mut State, key: &str) -> Option<&'a mut TextEdit> {
    if key == "goal" {
        return Some(&mut s.goal);
    }
    if let Some(tab) = key.strip_prefix("tab-goal-") {
        return Some(&mut s.panes.tabs.get_mut(tab)?.goal);
    }
    let id = key.strip_prefix("message-")?;
    let run = s.run_of(id).to_owned();
    s.drafts.get_mut(&(run, id.to_owned()))
}
/// Is it a new project's goal? Then somebody can come from any project, and brings it along.
fn anywhere(s: &State, menu: &TagMenu) -> bool {
    menu.field == "goal" && s.page == Page::Home && s.prefs.repo.is_empty()
}
/// Who can be tagged there, and the project they bring: everyone on the team but whoever is being
/// written to.
fn found(s: &State, menu: &TagMenu) -> Vec<(Person, String)> {
    let query = search::fold(&menu.query);
    let fits = |p: &Person| {
        if query.is_empty() {
            return 1;
        }
        search::rank(
            &search::fold(&format!("{} {} {}", p.name, p.profile, p.role)),
            &query,
        )
    };
    if anywhere(s, menu) {
        let mut all: Vec<_> = s
            .places()
            .into_iter()
            .filter(|(path, _)| s.listed(path)["missing"] != true)
            .flat_map(|(path, _)| {
                s.teammates(&path)
                    .into_iter()
                    .filter(|p| crate::made(&p.profile))
                    .map(move |p| (p, path.clone()))
            })
            .map(|f| (fits(&f.0), f))
            .filter(|f| f.0 > 0)
            .collect();
        all.sort_by_key(|f| std::cmp::Reverse(f.0));
        return all.into_iter().map(|f| f.1).collect();
    }
    let (people, to) = match menu.field.strip_prefix("message-") {
        Some(id) => {
            let run = s.run_of(id);
            (
                s.people(run),
                field(find(s.crew(run), id), "profile").to_owned(),
            )
        }
        None => {
            let tab = menu.field.strip_prefix("tab-goal-");
            (
                s.teammates(&lead_menu::repo(s, tab)),
                lead_menu::current(s, tab).map_or(String::new(), |(p, _)| field(p, "name").into()),
            )
        }
    };
    let mut found: Vec<_> = people
        .into_iter()
        .filter(|p| p.profile != to)
        .filter_map(|p| {
            let score = fits(&p);
            (score > 0).then_some((score, (p, String::new())))
        })
        .collect();
    found.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
    found.into_iter().map(|f| f.1).collect()
}
pub fn changed(s: &mut State, key: &str) {
    let now = text(s, key).and_then(|d| tag(d).map(|(at, q)| (at, q.to_owned())));
    let was = s.tag_menu.take();
    s.tag_menu = now.map(|(at, query)| TagMenu {
        closed: was
            .as_ref()
            .is_some_and(|m| m.closed && m.at == at && m.field == key),
        field: key.to_owned(),
        at,
        query,
        selected: 0,
    });
    // Whoever brought the project is gone from the words: it is a new project again.
    if key == "goal"
        && let Some(name) = &s.brought
        && !s.goal.pills().any(|(_, id)| id == name)
    {
        s.new_project()
    }
}
/// Who a goal is written to, when it opens with their name.
pub(super) fn first(s: &State) -> Option<Person> {
    let people = s.teammates(&s.prefs.repo);
    let to = crate::addressed(&people, s.leader(&s.prefs.repo), &s.goal.text);
    let to = to.first()?;
    people.into_iter().find(|p| p.profile == *to)
}
fn choose(s: &mut State, tx: &mut Tx, name: &str, repo: &str) {
    let Some(menu) = s.tag_menu.take() else {
        return;
    };
    if let Some(d) = text(s, &menu.field) {
        let end = menu.at + 1 + menu.query.len();
        let space = if d.text[end..].starts_with(char::is_whitespace) {
            ""
        } else {
            " "
        };
        let chip = format!("@{name}");
        d.replace_with_pill(menu.at..end, chip.clone(), &chip);
        d.set_caret(menu.at + chip.len());
        d.insert(space)
    }
    if !repo.is_empty() {
        s.select_repo(repo.to_owned());
        s.brought = Some(format!("@{name}"))
    }
    tx.focus(menu.field, false)
}
pub(super) fn key(s: &mut State, field: &str, event: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(menu) = s
        .tag_menu
        .as_ref()
        .filter(|m| !m.closed && m.field == field)
    else {
        return false;
    };
    let found = found(s, menu);
    let selected = menu.selected;
    if found.is_empty() {
        return false;
    }
    match event.key {
        Key::Escape => {
            if let Some(m) = &mut s.tag_menu {
                m.closed = true
            }
        }
        Key::Up | Key::Down => {
            let step = if event.key == Key::Down {
                1
            } else {
                found.len() - 1
            };
            let next = (selected + step) % found.len();
            if let Some(m) = &mut s.tag_menu {
                m.selected = next
            }
            tx.scroll_into_view(format!("tag-{next}"))
        }
        Key::Enter | Key::Tab => {
            if let Some((p, repo)) = found.get(selected) {
                choose(s, tx, &p.name, repo)
            }
        }
        _ => return false,
    }
    tx.instant();
    true
}
pub(super) fn overlay(s: &State, cx: &Cx<State>) -> Option<El> {
    let menu = s.tag_menu.as_ref().filter(|m| !m.closed)?;
    // Gone with its field: another page, or a pane that closed.
    cx.window_layout(&menu.field)?;
    let found = found(s, menu);
    if found.is_empty() {
        return None;
    }
    let mut list = col()
        .key("tag-list")
        .role("listbox")
        .label("Team")
        .w_full()
        .max_h(ROW * 7.)
        .scroll(ScrollSpec::default());
    for (i, (p, repo)) in found.iter().enumerate() {
        if i > 0 && found[i - 1].1 != *repo && menu.query.is_empty() {
            list = list.child(
                col()
                    .w_full()
                    .py(4.)
                    .child(el().w_full().h(1.).fill(veil(0.08))),
            )
        }
        let on = i == menu.selected;
        let here = !field(&p.agent, "id").is_empty();
        // Someone in the thread is told by their part; the rest by what they are for.
        let (words, tone) = if !repo.is_empty() {
            (folders::name(repo).to_owned(), DIM)
        } else if here {
            (title(&p.agent).to_owned(), MUTED)
        } else {
            (p.role.clone(), DIM)
        };
        let row = line()
            .w_full()
            .h(ROW)
            .gap(8.)
            .px(8.)
            .child(crate::avatar::feeling(
                &p.agent,
                1.25,
                crate::mood::Mood::Rest,
            ))
            .child(label(&p.name, 12.5, 470., if on { WHITE } else { MUTED }))
            // The project somebody brings stands apart, at the end.
            .children((!repo.is_empty()).then(space))
            .child({
                let about = label(&words, 11.5, 430., tone).shrink().min_w(0.);
                if repo.is_empty() {
                    about.grow(1.)
                } else {
                    about
                }
            });
        let (name, repo) = (p.name.clone(), repo.clone());
        let spoken = if here {
            format!("{}, in this thread: {words}", p.name)
        } else {
            format!("{}, {words}", p.name)
        };
        list = list.child(
            button(row, format!("tag-{i}"), spoken, on)
                .role("option")
                .focusable(false)
                .radius(6.)
                .on_press(move |s: &mut State, tx: &mut Tx| choose(s, tx, &name, &repo)),
        )
    }
    let height = 10. + ROW * found.len().min(7) as f32;
    Some(
        dropdown(cx, "tag-menu", &menu.field, WIDTH, false, true, height)
            .role("dialog")
            .label("Tag a teammate")
            .child(list),
    )
}
