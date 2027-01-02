//! Who a new thread starts with: someone who leads the team, or one member on their own.
use super::*;

const ROW: f32 = 34.;
const WIDTH: f32 = 300.;

#[derive(Default)]
pub struct LeadMenu {
    /// The new pane it was opened in, or Home.
    pub tab: Option<String>,
    pub query: TextEdit,
    selected: usize,
    searched: String,
}
impl LeadMenu {
    fn index(&self) -> usize {
        if self.query.text == self.searched {
            self.selected
        } else {
            0
        }
    }
}
struct Choice<'a> {
    profile: &'a Value,
    leads: bool,
}
/// The project a new thread starts in: Home's, or that of the thread a pane was split from.
pub(super) fn repo(s: &State, tab: Option<&str>) -> String {
    match tab {
        None => s.prefs.repo.clone(),
        Some(id) => (s.panes.tabs.get(id))
            .and_then(|t| s.team_path(&t.run))
            .unwrap_or_default(),
    }
}
fn team<'a>(s: &'a State, repo: &str) -> &'a [Value] {
    s.teams.get(repo).map_or(&[], |t| rows(&t["profiles"]))
}
fn opened(s: &State) -> Option<&str> {
    s.lead_menu.as_ref()?.tab.as_deref()
}
/// The team, those who can lead it first. With nothing typed, in the project's order.
fn found(s: &State) -> Vec<Choice<'_>> {
    let query = search::fold(s.lead_menu.as_ref().map_or("", |m| &m.query.text));
    let tab = opened(s);
    let repo = repo(s, tab);
    let leaders = s.leaders(&repo);
    // Only a planner can go on with another one's conversation.
    let fork = tab
        .and_then(|t| s.panes.tabs.get(t))
        .is_some_and(|t| t.fork);
    let mut found: Vec<_> = team(s, &repo)
        .iter()
        .filter_map(|p| {
            let name = field(p, "name");
            let leads = leaders.contains(&name);
            if !(made(name) || leads && name == "planner") || fork && !leads {
                return None;
            }
            let text = search::fold(&format!("{} {name} {}", title(p), field(p, "description")));
            let mut score = 0;
            for word in query.split_whitespace() {
                match search::rank(&text, word) {
                    0 => return None,
                    n => score += n,
                }
            }
            Some((leads, score, made(name), Choice { profile: p, leads }))
        })
        .collect();
    found.sort_by_key(|f| std::cmp::Reverse((f.0, f.1, f.2)));
    found.into_iter().map(|f| f.3).collect()
}
/// The profile a new thread starts with now, and whether it leads the team.
pub(super) fn current<'a>(s: &'a State, tab: Option<&str>) -> Option<(&'a Value, bool)> {
    let repo = repo(s, tab);
    let (alone, leader) = match tab.and_then(|t| s.panes.tabs.get(t)) {
        Some(t) => s.tab_lead(t, &repo),
        None => (s.profile.as_str(), s.leader(&repo)),
    };
    let leads = alone.is_empty();
    let name = match (leads, leader) {
        (false, _) => alone,
        (true, "") => "planner",
        (true, name) => name,
    };
    team(s, &repo)
        .iter()
        .find(|p| field(p, "name") == name)
        .map(|p| (p, leads))
}
/// Only a project with people of its own has somebody to choose.
pub(super) fn has_team(s: &State, tab: Option<&str>) -> bool {
    team(s, &repo(s, tab))
        .iter()
        .any(|p| made(field(p, "name")))
}
fn anchor(tab: Option<&str>) -> String {
    tab.map_or_else(|| "lead".into(), |id| format!("lead-of-{id}"))
}
pub(super) fn trigger(s: &State, tab: Option<&str>) -> Option<El> {
    let (p, leads) = current(s, tab).filter(|_| has_team(s, tab))?;
    let open = s
        .lead_menu
        .as_ref()
        .is_some_and(|m| m.tab.as_deref() == tab);
    let tab = tab.map(str::to_owned);
    let name = called(p);
    let help = if leads {
        format!("{name} leads the team")
    } else {
        format!("{name} works alone")
    };
    Some(
        button(
            line()
                .h(26.)
                .gap(6.)
                .px(7.)
                .child(crate::avatar::feeling(p, 1., crate::mood::Mood::Rest))
                .child(label(name, 12.5, 400., WHITE).shrink().min_w(0.)),
            anchor(tab.as_deref()),
            "Who to start with",
            open,
        )
        .radius(13.)
        .max_w(130.)
        .shrink()
        .min_w(36.)
        .a11y_value(help.clone())
        .help(help)
        .expanded(open)
        .on_press(move |s: &mut State, tx: &mut Tx| {
            if s.lead_menu.take().is_none() {
                s.local_menu = false;
                s.branch_menu = None;
                // Return keeps whoever is chosen.
                s.lead_menu = Some(LeadMenu {
                    tab: tab.clone(),
                    ..Default::default()
                });
                let now = current(s, tab.as_deref()).map_or("", |(p, _)| field(p, "name"));
                let selected = found(s)
                    .iter()
                    .position(|c| field(c.profile, "name") == now)
                    .unwrap_or(0);
                if let Some(m) = &mut s.lead_menu {
                    m.selected = selected
                }
                tx.focus("lead-query", false)
            }
        }),
    )
}
fn close(s: &mut State, tx: &mut Tx) {
    let tab = s.lead_menu.take().and_then(|m| m.tab);
    tx.focus(
        tab.map_or_else(|| "goal".into(), |id| format!("tab-goal-{id}")),
        false,
    )
}
fn choose(s: &mut State, tx: &mut Tx, name: &str) {
    match opened(s).map(str::to_owned) {
        // Only for this pane: the project keeps its leader.
        Some(id) => {
            if let Some(t) = s.panes.tabs.get_mut(&id) {
                t.lead = name.into()
            }
        }
        None => s.start_with(name),
    }
    close(s, tx)
}
fn key(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    let len = found(s).len();
    let Some(menu) = &mut s.lead_menu else {
        return false;
    };
    match event.key {
        Key::Escape => close(s, tx),
        Key::Up | Key::Down => {
            if len > 0 {
                let step = if event.key == Key::Down { 1 } else { len - 1 };
                menu.selected = (menu.index() + step) % len;
                menu.searched.clone_from(&menu.query.text);
                tx.scroll_into_view(format!("lead-{}", menu.selected))
            }
        }
        Key::Enter => {
            let at = menu.index();
            if let Some(name) = found(s)
                .get(at)
                .map(|c| field(c.profile, "name").to_owned())
            {
                choose(s, tx, &name)
            }
        }
        _ => return false,
    }
    tx.instant();
    true
}
pub(super) fn overlay(s: &State, menu: &LeadMenu, cx: &Cx<State>) -> El {
    let found = found(s);
    let height = 440.;
    let selected = menu.index();
    let now = current(s, menu.tab.as_deref()).map_or("", |(p, _)| field(p, "name"));
    let mut list = col()
        .key("lead-list")
        .role("listbox")
        .label("Team")
        .w_full()
        .shrink()
        .min_h(0.)
        .scroll(ScrollSpec::default());
    if found.is_empty() {
        list = list.child(line().h(ROW).px(8.).child(sub("Nobody matches")))
    }
    let mut group = None;
    for (i, c) in found.iter().enumerate() {
        if group != Some(c.leads) {
            group = Some(c.leads);
            let words = if c.leads {
                "Leads the team"
            } else {
                "Works alone"
            };
            list = list.child(
                line()
                    .h(26.)
                    .px(8.)
                    .child(label(words, 11., 610., MUTED).role("heading")),
            )
        }
        let name = field(c.profile, "name").to_owned();
        let on = i == selected;
        let mut row = line()
            .w_full()
            .h(ROW)
            .gap(8.)
            .px(8.)
            .child(crate::avatar::feeling(
                c.profile,
                1.25,
                crate::mood::Mood::Rest,
            ))
            .child(label(
                called(c.profile),
                12.5,
                470.,
                if on { WHITE } else { MUTED },
            ))
            .child(
                label(
                    // It may bring in only the helpers setup made.
                    if name == "planner" {
                        "capcomd’s own helpers"
                    } else {
                        role(c.profile)
                    },
                    11.5,
                    430.,
                    DIM,
                )
                .grow(1.)
                .shrink()
                .min_w(0.),
            );
        if name == now {
            row = row.child(icon(&branch_menu::CHECK, 13.).color(ink(WHITE)))
        }
        list = list.child(
            button(row, format!("lead-{i}"), title(c.profile), on)
                .role("option")
                .a11y_selected(name == now)
                .focusable(false)
                .radius(6.)
                .help(field(c.profile, "description").to_owned())
                .on_press(move |s: &mut State, tx: &mut Tx| choose(s, tx, &name)),
        )
    }
    let query = input(&menu.query, "lead-query", "Find someone…")
        .single_line()
        .on_edit_opt(|s: &mut State| s.lead_menu.as_mut().map(|m| &mut m.query));
    dropdown(
        cx,
        "lead-menu",
        &anchor(menu.tab.as_deref()),
        WIDTH,
        true,
        true,
        height,
    )
    .role("dialog")
    .label("Who to start with")
    .modal(true, |s: &mut State| s.lead_menu = None)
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
    .child(list)
    .child(el().h(5.))
    .child(el().w_full().h(1.).fill(veil(0.08)))
    .child(el().h(5.))
    .child(
        button(
            line()
                .w_full()
                .h(30.)
                .px(8.)
                .child(label("Edit agents", 12.5, 470., MUTED)),
            "lead-edit",
            "Edit agents",
            false,
        )
        .radius(6.)
        .on_press(|s: &mut State| s.go(Page::Team)),
    )
}
