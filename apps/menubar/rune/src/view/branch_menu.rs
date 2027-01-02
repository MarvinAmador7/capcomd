//! The base branch, as a searchable list on its button: type to narrow it, arrows and Return or a press to choose.
use super::*;

glyph!(CHECK, "M5 12L10 17L20 6");
const ROW: f32 = 30.;
const WIDTH: f32 = 320.;
const FOOT: f32 = 41.;
/// Rows before the list scrolls, and rows drawn at most: past those, typing finds the rest.
const SHOWN: usize = 8;
const DRAWN: usize = 200;

#[derive(Default)]
pub struct BranchMenu {
    pub query: TextEdit,
    selected: usize,
    /// What was typed when `selected` was set: new words start again at the best match.
    searched: String,
}
impl BranchMenu {
    fn index(&self) -> usize {
        if self.query.text == self.searched {
            self.selected
        } else {
            0
        }
    }
}

/// The branch a run starts from: the one chosen, else the project's own.
pub(super) fn base(s: &State) -> &str {
    if s.base.is_empty() {
        field(&s.branches, "suggestedBase")
    } else {
        &s.base
    }
}
fn names(s: &State) -> impl Iterator<Item = &str> {
    rows(&s.branches["branches"])
        .iter()
        .map(|b| b.as_str().unwrap_or(field(b, "name")))
        .filter(|b| !b.is_empty())
}
/// What matches the search, best first. With nothing typed: the chosen branch, the default one, then the rest.
fn found(s: &State) -> Vec<&str> {
    let typed = s.branch_menu.as_ref().map_or("", |m| &m.query.text);
    let query = search::fold(typed);
    let (base, default) = (base(s), field(&s.branches, "defaultBranch"));
    let mut found: Vec<_> = names(s)
        .filter_map(|name| {
            let folded = search::fold(name);
            let mut score = 0;
            for word in query.split_whitespace() {
                match search::rank(&folded, word) {
                    0 => return None,
                    n => score += n,
                }
            }
            if !query.is_empty() && folded == query.trim() {
                score += 100
            }
            Some((score, name == base, name == default, name))
        })
        .collect();
    found.sort_by_key(|(score, base, default, _)| std::cmp::Reverse((*score, *base, *default)));
    found.into_iter().map(|f| f.3).collect()
}

pub(super) fn toggle(s: &mut State, tx: &mut Tx) {
    if s.branch_menu.take().is_none() {
        s.local_menu = false;
        s.lead_menu = None;
        s.branch_menu = Some(BranchMenu::default());
        tx.focus("branch-query", false)
    }
}
fn close(s: &mut State, tx: &mut Tx) {
    s.branch_menu = None;
    tx.focus("goal", false)
}
fn choose(s: &mut State, tx: &mut Tx, name: &str) {
    s.base = name.to_owned();
    close(s, tx)
}
fn key(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    let len = found(s).len().min(DRAWN);
    let Some(menu) = &mut s.branch_menu else {
        return false;
    };
    match event.key {
        Key::Escape => close(s, tx),
        Key::Up | Key::Down => {
            if len > 0 {
                let step = if event.key == Key::Down { 1 } else { len - 1 };
                menu.selected = (menu.index() + step) % len;
                menu.searched.clone_from(&menu.query.text);
                tx.scroll_into_view(format!("branch-{}", menu.selected))
            }
        }
        Key::Enter => {
            let at = menu.index();
            if let Some(name) = found(s).get(at).map(|n| (*n).to_owned()) {
                choose(s, tx, &name)
            }
        }
        _ => return false,
    }
    tx.instant();
    true
}

pub(super) fn overlay(s: &State, menu: &BranchMenu, cx: &Cx<State>) -> El {
    // As tall as the whole list needs, whatever is typed: the search field doesn't move under the caret.
    let height = 58. + FOOT + ROW * names(s).count().clamp(1, SHOWN) as f32;
    let found = found(s);
    let (base, default) = (base(s), field(&s.branches, "defaultBranch"));
    let selected = menu.index();
    let mut list = col()
        .key("branch-list")
        .role("listbox")
        .label("Branches")
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .scroll(ScrollSpec::default());
    if found.is_empty() {
        list = list.child(line().h(ROW).px(8.).child(sub(if s.branches.is_null() {
            "Reading the branches…"
        } else if names(s).next().is_none() {
            "No branches"
        } else {
            "No branch matches"
        })))
    }
    for (i, name) in found.iter().take(DRAWN).enumerate() {
        let (on, chosen) = (i == selected, *name == base);
        let mut row = line()
            .w_full()
            .h(ROW)
            .px(8.)
            .child(icon(&BRANCH, 13.).color(ink(if on { WHITE } else { DIM })))
            .child(
                label(*name, 12.5, 470., if on { WHITE } else { MUTED })
                    .grow(1.)
                    .shrink()
                    .min_w(0.),
            );
        if *name == default {
            row = row.child(label("default", 11., 480., DIM))
        }
        if chosen {
            row = row.child(icon(&CHECK, 13.).color(ink(WHITE)))
        }
        let pick = (*name).to_owned();
        list = list.child(
            button(row, format!("branch-{i}"), *name, on)
                .role("option")
                .a11y_selected(chosen)
                .focusable(false)
                .radius(6.)
                .help((*name).to_owned())
                .on_press(move |s: &mut State, tx: &mut Tx| choose(s, tx, &pick)),
        )
    }
    if found.len() > DRAWN {
        list = list.child(line().h(ROW).px(8.).child(sub(format!(
            "{} more. Type to find one.",
            found.len() - DRAWN
        ))))
    }
    let query = input(&menu.query, "branch-query", "Find a branch…")
        .single_line()
        .on_edit_opt(|s: &mut State| s.branch_menu.as_mut().map(|m| &mut m.query));
    dropdown(cx, "branch-menu", "branch", WIDTH, false, true, height)
        .role("dialog")
        .label("Base branch")
        .h(height)
        .modal(true, |s: &mut State| s.branch_menu = None)
        .on_key_preview(key)
        .child(
            line()
                .w_full()
                .h(38.)
                .gap(6.)
                .px(8.)
                .child(icon(&SEARCH, 14.).color(ink(DIM)))
                .child(query),
        )
        .child(el().w_full().h(1.).fill(veil(0.08)))
        .child(el().h(4.))
        .child(list)
        .child(el().h(5.))
        .child(el().w_full().h(1.).fill(veil(0.08)))
        .child(el().h(5.))
        .child(goal(s))
}
/// The branch the work lands on: the agent names it, unless somebody does.
fn goal(s: &State) -> El {
    let named = if s.branch.text.is_empty() {
        "named when you start"
    } else {
        &s.branch.text
    };
    button(
        line()
            .w_full()
            .h(ROW)
            .px(8.)
            .child(label("New branch", 12.5, 470., MUTED))
            .child(space())
            .child(label(named, 11.5, 430., DIM).shrink().min_w(0.)),
        "goal-branch",
        "Goal branch",
        false,
    )
    .radius(6.)
    .a11y_value(named)
    .on_press(|s: &mut State| s.go(Page::Branch))
}
