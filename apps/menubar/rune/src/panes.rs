//! One arrangement per thread the user opened. A pane shows an agent, a thread whose planner
//! isn't there yet (keyed by its run), or a new tab. Each id appears at most once in a layout,
//! so it is also a stable key for the thread, editor and scroll position. Panes may belong to
//! other threads than the one the layout was opened for (its host).
use crate::model::*;
use rune::TextEdit;
use std::collections::HashMap;

#[derive(Default)]
pub struct Panes {
    layouts: HashMap<String, LayoutState>,
    /// The run whose layout is on screen.
    host: String,
    /// What a new tab is being filled with, by its pane.
    pub tabs: HashMap<String, Tab>,
    opened: u32,
    /// The pane that just took a tab's place, and the message box the caret belongs in once it is
    /// there. The system moves the focus to a neighbour when the tab's own field goes away.
    pub landed: Option<(String, std::time::Instant)>,
    pub caret: Option<String>,
    pub expanded: bool,
    /// Full screen was the last thing to move the sides: they come back level, the way they left.
    pub grown: bool,
    pub area: (f32, f32),
    /// The width the page, the sidebar and the project pane share.
    pub window: f32,
}
#[derive(Default)]
struct LayoutState {
    columns: Vec<Vec<String>>,
    focus: String,
    /// The run of each pane that isn't the host's.
    runs: HashMap<String, String>,
}
/// A pane with no thread yet: start a planner, fork the thread it was split from, or open another.
#[derive(Default, Clone)]
pub struct Tab {
    /// The thread it was split from.
    pub run: String,
    pub agent: String,
    pub fork: bool,
    pub goal: TextEdit,
    /// Who was chosen to start it; empty leaves the project's own leader.
    pub lead: String,
    /// The row of its list the arrows are on.
    pub at: Option<usize>,
}
/// The project pane's width, and the room it leaves the threads before it covers them instead.
pub const OVERVIEW: f32 = 300.;
const BESIDE: f32 = 480.;
/// The narrowest a thread is beside others.
const COLUMN: f32 = 340.;

impl LayoutState {
    fn location(&self, id: &str) -> Option<(usize, usize)> {
        self.columns
            .iter()
            .enumerate()
            .find_map(|(x, col)| col.iter().position(|p| p == id).map(|y| (x, y)))
    }
    fn show(&mut self, id: &str) {
        if id.is_empty() {
            return;
        }
        if self.location(id).is_none() {
            if let Some((x, y)) = self.location(&self.focus) {
                self.runs.remove(&self.focus);
                self.columns[x][y] = id.into()
            } else {
                self.columns.push(vec![id.into()])
            }
        }
        self.focus = id.into();
    }
    fn replace(&mut self, old: &str, new: &str) {
        if self.location(new).is_some() {
            self.remove(old);
            self.focus = new.into();
            return;
        }
        if let Some((x, y)) = self.location(old) {
            self.columns[x][y] = new.into();
            if let Some(run) = self.runs.remove(old) {
                self.runs.insert(new.into(), run);
            }
            if self.focus == old {
                self.focus = new.into()
            }
        }
    }
    fn remove(&mut self, id: &str) {
        let Some((x, y)) = self.location(id) else {
            return;
        };
        self.runs.remove(id);
        let index = self.columns.iter().take(x).map(Vec::len).sum::<usize>() + y;
        self.columns[x].remove(y);
        if self.columns[x].is_empty() {
            self.columns.remove(x);
        }
        if self.focus == id {
            self.focus = self
                .columns
                .iter()
                .flatten()
                .nth(index.saturating_sub(1))
                .cloned()
                .unwrap_or_default();
        }
    }
}

impl State {
    fn host(&self) -> &str {
        if self.panes.host.is_empty() {
            &self.run
        } else {
            &self.panes.host
        }
    }
    fn layout(&self) -> Option<&LayoutState> {
        self.panes.layouts.get(self.host())
    }
    fn layout_mut(&mut self) -> &mut LayoutState {
        let host = self.host().to_owned();
        self.panes.layouts.entry(host).or_default()
    }
    pub fn columns(&self) -> &[Vec<String>] {
        self.layout().map_or(&[], |d| d.columns.as_slice())
    }
    pub fn multiple(&self) -> bool {
        self.columns().iter().flatten().nth(1).is_some()
    }
    /// The pane with the focus, whatever it shows.
    pub fn focus(&self) -> &str {
        self.layout()
            .map(|d| d.focus.as_str())
            .filter(|f| !f.is_empty())
            .unwrap_or(&self.agent)
    }
    /// Is this pane still there? Focus can leave one after what it showed was replaced.
    pub fn on_layout(&self, id: &str) -> bool {
        self.reel() || self.columns().iter().flatten().any(|p| p == id)
    }
    /// The run a pane belongs to.
    pub fn pane_run(&self, id: &str) -> &str {
        self.layout()
            .and_then(|d| d.runs.get(id))
            .map_or(self.host(), String::as_str)
    }
    /// The runs with a pane on screen, and the focused one.
    pub fn on_screen(&self) -> Vec<String> {
        let mut out = vec![self.run.clone()];
        for id in self.columns().iter().flatten() {
            let run = self.pane_run(id);
            if !out.iter().any(|r| r == run) {
                out.push(run.to_owned())
            }
        }
        out.retain(|r| !r.is_empty());
        out
    }
    pub fn visible(&self, run: &str) -> bool {
        run == self.run
            || self
                .columns()
                .iter()
                .flatten()
                .any(|id| self.pane_run(id) == run)
    }
    /// The run an agent on screen belongs to.
    pub fn run_of(&self, agent: &str) -> &str {
        if !find(&self.agents, agent).is_null() {
            return &self.run;
        }
        if self
            .layout()
            .is_some_and(|d| d.location(agent).is_some() || d.runs.contains_key(agent))
        {
            return self.pane_run(agent);
        }
        self.columns()
            .iter()
            .flatten()
            .map(|id| self.pane_run(id))
            .find(|r| !find(self.crew(r), agent).is_null())
            .unwrap_or(&self.run)
    }
    pub fn expanded_pane(&self) -> bool {
        self.panes.expanded && self.page == Page::Run && !self.focus().is_empty()
    }
    /// Give a pane the focus: its thread is the one the header, the menus and the project pane act on.
    pub fn focus_pane(&mut self, id: &str) {
        let run = self.pane_run(id).to_owned();
        self.layout_mut().focus = id.into();
        if self.run != run {
            if self.review.as_ref().is_some_and(|v| v.run != run) {
                self.review = None
            }
            self.run = run;
            self.agents = self.roster.get(&self.run).cloned().unwrap_or_default();
            self.forget_details();
        }
        self.agent = if self.panes.tabs.contains_key(id) || id == self.run {
            String::new()
        } else {
            id.into()
        };
    }
    /// Focus any pane, as pressing it does.
    pub fn go_pane(&mut self, id: &str) {
        if self.panes.tabs.contains_key(id) || id == self.pane_run(id) {
            self.focus_pane(id);
            self.load_overview()
        } else {
            self.select_agent(id.into())
        }
    }
    /// Show a run: where it already is, in the new tab that has the focus, or in a layout of its own.
    pub fn show_run(&mut self, r: &str) {
        self.panes.expanded = false;
        self.panes.grown = false;
        let theirs = |s: &Self, id: &str| !s.panes.tabs.contains_key(id) && s.pane_run(id) == r;
        let focus = self.focus().to_owned();
        let known = self.layout().is_some_and(|d| d.location(&focus).is_some());
        let found = if known && theirs(self, &focus) {
            Some(focus.clone())
        } else {
            self.columns()
                .iter()
                .flatten()
                .find(|id| theirs(self, id))
                .cloned()
        };
        if let Some(id) = found {
            return self.focus_pane(&id);
        }
        if self.panes.tabs.contains_key(&focus) && (self.page == Page::Run || self.host() == r) {
            return self.fill(&focus, r);
        }
        if self.host() != r || self.run != r {
            self.agent.clear();
            self.agents = self.roster.get(r).cloned().unwrap_or_default();
            self.items.clear();
            self.messages.clear();
            self.expanded.clear();
            self.forget_threads();
            self.forget_details();
        }
        self.panes.host = r.into();
        self.run = r.into();
        let focus = self.layout().map(|d| d.focus.clone()).unwrap_or_default();
        if self.panes.tabs.contains_key(&focus) {
            // Its own layout was left with nothing but a new tab.
            self.fill(&focus, r)
        } else if !focus.is_empty() {
            self.focus_pane(&focus)
        } else if self.agents.is_empty() {
            self.layout_mut().show(r)
        }
    }
    fn land(&mut self, id: &str) {
        self.panes.landed = Some((id.into(), std::time::Instant::now()));
        self.panes.caret = Some(format!("message-{id}"))
    }
    /// A pane got the keyboard focus. False: it only fell there, and belongs to another pane.
    pub fn focus_within(&mut self, id: &str) -> bool {
        if let Some((to, at)) = self.panes.landed.take()
            && to != id
            && at.elapsed().as_millis() < 1000
        {
            self.panes.caret = Some(format!("message-{to}"));
            return false;
        }
        if self.page == Page::Run && self.focus() != id && self.on_layout(id) {
            self.go_pane(id)
        }
        true
    }
    /// Put a run in a new tab's place.
    pub fn fill(&mut self, tab: &str, r: &str) {
        let lead = self.lead(r);
        let first = if lead.is_null() {
            self.crew(r).first().unwrap_or(&serde_json::Value::Null)
        } else {
            lead
        };
        let id = if first.is_null() {
            r.to_owned()
        } else {
            field(first, "id").to_owned()
        };
        let own = self.host() == r;
        let layout = self.layout_mut();
        layout.replace(tab, &id);
        if own {
            layout.runs.remove(&id);
        } else {
            layout.runs.insert(id.clone(), r.into());
        }
        self.panes.tabs.remove(tab);
        self.focus_pane(&id);
        self.land(&id)
    }
    /// Bring the panes in line with the agents their runs have now.
    pub fn reconcile_panes(&mut self) {
        let host = self.host().to_owned();
        if self.agents.is_empty() && self.run == host && !self.multiple() {
            if !self.panes.tabs.contains_key(self.focus()) {
                self.agent.clear();
                self.panes.expanded = false;
                let layout = self.layout_mut();
                *layout = LayoutState::default();
                if !host.is_empty() {
                    layout.show(&host)
                }
            }
            return;
        }
        let panes: Vec<_> = self.columns().iter().flatten().cloned().collect();
        for id in panes {
            if self.panes.tabs.contains_key(&id) {
                continue;
            }
            let run = self.pane_run(&id).to_owned();
            let crew = self.crew(&run);
            if !find(crew, &id).is_null() {
                continue;
            }
            if let Some(first) = crew.first() {
                if id == run {
                    let lead = self.lead(&run);
                    let next = field(if lead.is_null() { first } else { lead }, "id").to_owned();
                    let here = self.focus() == id;
                    self.layout_mut().replace(&id, &next);
                    if here && self.page == Page::Run {
                        self.panes.caret = Some(format!("message-{next}"))
                    }
                } else {
                    self.layout_mut().remove(&id)
                }
            } else if run != self.run && !self.runs.is_empty() && find(&self.runs, &run).is_null() {
                self.layout_mut().remove(&id)
            }
        }
        let focus = self.focus().to_owned();
        if self.panes.tabs.contains_key(&focus) || self.agents.is_empty() {
            return self.focus_pane(&focus);
        }
        if find(&self.agents, &self.agent).is_null() {
            let focus = self.layout().map(|d| d.focus.clone()).unwrap_or_default();
            if focus.is_empty() {
                self.agent = field(&self.agents[0], "id").to_owned()
            } else {
                self.focus_pane(&focus)
            }
        }
        if self.prefs.follow
            && let Some(a) = self.agents.iter().rev().find(|a| a["status"] == "running")
        {
            self.agent = field(a, "id").into();
        }
        let (agent, run) = (self.agent.clone(), self.run.clone());
        self.place(&agent, &run);
    }
    /// Show a run's pane in the layout, in place of the focused one unless it is there already.
    pub fn place(&mut self, id: &str, run: &str) {
        let replaced = self.focus().to_owned();
        let own = self.host() == run;
        let layout = self.layout_mut();
        layout.show(id);
        if !own && !id.is_empty() {
            layout.runs.insert(id.into(), run.into());
        }
        if layout.location(&replaced).is_none() {
            self.drop_tab(&replaced)
        }
    }
    /// What was typed in a tab that goes away waits on Home.
    fn drop_tab(&mut self, id: &str) {
        if let Some(tab) = self.panes.tabs.remove(id)
            && !tab.goal.text.trim().is_empty()
            && self.goal.text.trim().is_empty()
        {
            self.goal = tab.goal
        }
    }
    fn room(&self, down: bool, extra: f32) -> bool {
        let Some(layout) = self.layout() else {
            return false;
        };
        let Some((x, _)) = layout.location(&layout.focus) else {
            return false;
        };
        let (size, count, min) = if down {
            (self.panes.area.1, layout.columns[x].len(), 220.)
        } else {
            (self.panes.area.0 + extra, layout.columns.len(), COLUMN)
        };
        size == extra || size == 0. || size >= min * (count + 1) as f32 + 8. * count as f32
    }
    /// Beside there is always room: panes that don't fit the window scroll. Below, they share its height.
    pub fn can_split(&self, down: bool) -> bool {
        !down || self.room(true, 0.)
    }
    /// How wide each column is once they no longer fit side by side. The next one looks in at the edge.
    pub fn column_width(&self) -> Option<f32> {
        let (width, count) = (self.panes.area.0, self.columns().len());
        let fit = (((width + 8.) / (COLUMN + 8.)) as usize).max(1);
        (width > 0. && count > fit)
            .then(|| ((width + 8. - 88.) / fit as f32 - 8.).max(320.).min(width))
    }
    /// Open a new tab beside or below the focused pane.
    pub fn split(&mut self, down: bool) {
        if self.page != Page::Run {
            return;
        }
        self.panes.expanded = false;
        let focus = self.focus().to_owned();
        let agent = if self.agent.is_empty() {
            field(self.lead(&self.run), "id").to_owned()
        } else {
            self.agent.clone()
        };
        self.panes.opened += 1;
        let id = format!("new-{}", self.panes.opened);
        let tab = Tab {
            run: self.run.clone(),
            agent,
            ..self
                .panes
                .tabs
                .get(&focus)
                .cloned()
                .map_or_else(Tab::default, |t| Tab {
                    fork: t.fork,
                    ..Tab::default()
                })
        };
        self.panes.tabs.insert(id.clone(), tab);
        let run = self.run.clone();
        if self.insert_split(&id, &run, down) {
            self.go_pane(&id)
        } else {
            self.panes.tabs.remove(&id);
        }
    }
    /// Split, and start typing in the new tab.
    pub fn split_into(&mut self, down: bool, tx: &mut rune::Tx) {
        self.split(down);
        if self.panes.tabs.contains_key(self.focus()) {
            tx.focus(format!("tab-goal-{}", self.focus()), false)
        }
    }
    fn insert_split(&mut self, id: &str, run: &str, down: bool) -> bool {
        if !self.can_split(down) {
            self.error = "There isn’t enough room for another pane.".into();
            return false;
        }
        // The project pane gives way when that is all it takes to show every thread.
        if !self.room(down, 0.) && self.docked() && self.room(false, OVERVIEW + 6.) {
            self.prefs.hide_overview = true;
            self.save()
        }
        let own = self.host() == run;
        let layout = self.layout_mut();
        let Some((x, y)) = layout.location(&layout.focus) else {
            return false;
        };
        if down {
            layout.columns[x].insert(y + 1, id.into())
        } else {
            layout.columns.insert(x + 1, vec![id.into()])
        }
        if !own {
            layout.runs.insert(id.into(), run.into());
        }
        true
    }
    pub fn beside(&mut self, id: String) {
        self.beside_in(&self.run.clone(), id)
    }
    /// Open an agent of any run in a split; an empty id is a run whose planner isn't there yet.
    pub fn beside_in(&mut self, run: &str, id: String) {
        let id = if id.is_empty() { run.to_owned() } else { id };
        if self.page != Page::Run || self.columns().is_empty() {
            self.open(run.to_owned());
            if id != run {
                self.select_agent(id)
            }
            return;
        }
        self.panes.expanded = false;
        let focus = self.focus().to_owned();
        if self.columns().iter().flatten().any(|p| *p == id) {
            return self.go_pane(&id);
        }
        if self.panes.tabs.contains_key(&focus) {
            self.place(&id, run);
            self.go_pane(&id);
            return self.land(&id);
        }
        if self.insert_split(&id, run, false) {
            self.go_pane(&id)
        }
    }
    pub fn step_pane(&mut self, forward: bool) {
        let panes: Vec<String> = if self.multiple() {
            self.columns().iter().flatten().cloned().collect()
        } else {
            self.agents
                .iter()
                .map(|a| field(a, "id").to_owned())
                .collect()
        };
        if let Some(i) = panes.iter().position(|p| p == self.focus()) {
            let index = if forward { i + 1 } else { i.saturating_sub(1) };
            if let Some(id) = panes.get(index) {
                self.go_pane(id)
            }
        }
    }
    pub fn close_pane(&mut self, id: &str) {
        self.panes.expanded = false;
        if !self.multiple() {
            let focus = self.focus().to_owned();
            if self.panes.tabs.contains_key(&focus) {
                self.layout_mut().remove(&focus);
                self.drop_tab(&focus)
            }
            self.home();
            return;
        }
        self.layout_mut().remove(id);
        self.drop_tab(id);
        // The layout belongs to a thread it still shows.
        let host = self.host().to_owned();
        let first = self.columns()[0][0].clone();
        if !self
            .columns()
            .iter()
            .flatten()
            .any(|p| self.pane_run(p) == host)
        {
            let next = self.pane_run(&first).to_owned();
            if let Some(mut layout) = self.panes.layouts.remove(&host) {
                layout.runs.retain(|_, r| *r != next);
                self.panes.layouts.insert(next.clone(), layout);
                self.panes.host = next
            }
        }
        let focus = self.focus().to_owned();
        self.go_pane(&focus)
    }
    pub fn zoom(&mut self, id: String) {
        if id.is_empty() {
            return;
        }
        self.go_pane(&id);
        self.panes.expanded = !self.panes.expanded;
        self.panes.grown = true;
        self.load_threads()
    }
    /// Does the project pane sit beside the threads in a window this wide, or cover them?
    pub fn docks(&self, width: f32) -> bool {
        let rail = if self.sidebar() && !self.prefs.hide_sidebar {
            crate::view::SIDEBAR_WIDTH
        } else {
            0.
        };
        width == 0. || width - rail - OVERVIEW >= BESIDE
    }
    pub fn docked(&self) -> bool {
        self.page == Page::Run
            && !self.prefs.hide_overview
            && self.has_pane()
            && self.docks(self.panes.window)
    }
    /// Is there anything for the project pane? A chat has no work to show, unless one of the lists is asked for.
    pub fn has_pane(&self) -> bool {
        let has = |k: &str, of: &str| {
            let d = self.details.get(k);
            d.is_some_and(|d| !crate::rows(&d[of]).is_empty())
        };
        self.overview != crate::Overview::Tasks
            || self.agents.iter().filter(|a| !crate::talks(a)).count() > 1
            || has("board", "tasks")
            || has("files", "files")
            || self
                .details
                .get("goal")
                .is_some_and(|g| !g["pullRequest"].is_null())
    }
    pub fn toggle_overview(&mut self) {
        if self.docks(self.panes.window) {
            self.prefs.hide_overview = !self.prefs.hide_overview;
            self.peek = false;
            self.save()
        } else {
            self.peek = !self.peek
        }
        self.load_overview()
    }
}

impl State {
    pub fn reel(&self) -> bool {
        !self.sidebar()
            && !self.multiple()
            && !self.expanded_pane()
            && !self.panes.tabs.contains_key(self.focus())
            && self.agents.len() > 1
    }
    fn shown(&self, agent: &str) -> bool {
        if self.expanded_pane() {
            self.focus() == agent
        } else if self.reel() {
            !find(&self.agents, agent).is_null()
        } else {
            self.columns().iter().flatten().any(|id| id == agent)
        }
    }
    /// Does this agent's thread show the request: its own, or a helper's that isn't on screen
    /// when it is the agent the user talks to.
    pub fn asks_here(&self, ask: &serde_json::Value, agent: &str) -> bool {
        let from = crate::requester(ask);
        self.shown(agent)
            && !self.on_board(ask)
            && (from == agent
                || !self.shown(from)
                    && field(find(self.crew(self.run_of(agent)), agent), "parent").is_empty())
    }
    /// Does the project pane take this question? A helper's is answered on its card, unless its own thread is on screen.
    pub fn on_board(&self, ask: &serde_json::Value) -> bool {
        let from = crate::requester(ask);
        !self.expanded_pane()
            && match self.overview {
                crate::Overview::Tasks => true,
                crate::Overview::Task => self.task == from,
                _ => false,
            }
            && (self.peek || self.docked())
            && ask["kind"] == "question"
            && self.lead(&self.run)["id"] != from
            && !find(&self.agents, from).is_null()
            && !self.shown(from)
            && self
                .approvals
                .get(&self.run)
                .is_some_and(|a| a.iter().any(|v| v["approvalId"] == ask["approvalId"]))
    }
    pub fn reel_width(&self) -> f32 {
        let width = self.panes.area.0;
        let count = if width >= 1180. {
            3
        } else if width >= 740. {
            2
        } else {
            1
        };
        let count = count.min(self.agents.len()).max(1);
        let peek = if self.agents.len() > count { 88. } else { 0. };
        ((width + 8. - peek) / count as f32 - 8.).max(320.)
    }
    pub fn crew(&self, r: &str) -> &[serde_json::Value] {
        if self.run == r {
            &self.agents
        } else {
            self.roster.get(r).map_or(&[][..], Vec::as_slice)
        }
    }
    /// The agent the user talks to in a project: its thread is the project's conversation.
    /// Null while it hasn't started, or when several agents were started side by side.
    pub fn lead(&self, r: &str) -> &serde_json::Value {
        let mut roots = self
            .crew(r)
            .iter()
            .filter(|a| field(a, "parent").is_empty());
        match (roots.next(), roots.next()) {
            (Some(a), None) => a,
            _ => &serde_json::Value::Null,
        }
    }
    /// A project's name: the one the user gave its conversation, else the run's own.
    pub fn project<'a>(&'a self, r: &'a serde_json::Value) -> &'a str {
        let lead = self.lead(field(r, "id"));
        crate::title(if lead["titleSource"] == "user" {
            lead
        } else {
            r
        })
    }
    /// An agent's name on screen. The one the user talks to goes by the project's.
    pub fn name<'a>(&'a self, r: &str, a: &'a serde_json::Value) -> &'a str {
        let run = find(&self.runs, r);
        if !a.is_null() && !run.is_null() && self.lead(r)["id"] == a["id"] {
            self.project(run)
        } else {
            crate::who(a)
        }
    }
    pub fn quota(&self, r: &str) -> Option<&serde_json::Value> {
        self.crew(r)
            .iter()
            .find(|a| a["status"] == "paused" && a["result"]["limit"] == "quota")
    }
    pub fn attend(&mut self, run: &str, agent: &str) {
        if self.run != run || self.page != Page::Run || self.agent.is_empty() {
            self.open(run.into())
        }
        if !agent.is_empty() {
            self.select_agent(agent.into())
        }
    }
    pub fn next_ask(&mut self, tx: &mut rune::Tx) {
        let mut asks: Vec<_> = self
            .approvals
            .iter()
            .flat_map(|(r, items)| {
                items.iter().map(move |a| {
                    (
                        a["createdAt"].to_string(),
                        field(a, "approvalId").to_owned(),
                        r.clone(),
                        requester(a).to_owned(),
                    )
                })
            })
            .collect();
        for r in &self.runs {
            let id = field(r, "id");
            if let Some(agent) = self.quota(id) {
                asks.push((
                    agent["updatedAt"].to_string(),
                    format!("quota-{id}"),
                    id.to_owned(),
                    field(agent, "id").to_owned(),
                ))
            }
        }
        asks.sort();
        if asks.is_empty() {
            return;
        }
        let i = asks
            .iter()
            .position(|(_, id, ..)| *id == self.last_ask)
            .map_or(0, |i| (i + 1) % asks.len());
        let (_, id, r, agent) = &asks[i];
        self.last_ask = id.clone();
        self.asking = Some(id.clone());
        if self.page != Page::Team {
            self.attend(r, agent);
        }
        tx.scroll_into_view(format!("request-{id}"));
    }
    pub fn toggle_home(&mut self) {
        if self.page == Page::Home && !self.run.is_empty() && !find(&self.runs, &self.run).is_null()
        {
            self.open(self.run.clone())
        } else {
            self.home()
        }
    }
}

// Daemon rows may arrive before their parents. Keep sibling order, tolerate
// missing parents and cycles, and show each row exactly once.
pub fn tree(mut agents: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    let mut children: HashMap<String, Vec<usize>> = HashMap::new();
    let mut stack = Vec::new();
    for (i, a) in agents.iter().enumerate().rev() {
        let parent = field(a, "parent");
        if parent.is_empty() || find(&agents, parent).is_null() {
            stack.push(i)
        } else {
            children.entry(parent.into()).or_default().push(i)
        }
    }
    let mut ordered = Vec::with_capacity(agents.len());
    while let Some(i) = stack.pop() {
        let a = agents[i].take();
        if let Some(kids) = children.remove(field(&a, "id")) {
            stack.extend(kids)
        }
        ordered.push(a)
    }
    ordered.extend(agents.into_iter().filter(|v| !v.is_null()));
    ordered
}
