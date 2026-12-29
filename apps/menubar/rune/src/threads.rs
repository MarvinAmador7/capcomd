//! What can be done with a thread as a whole: stop it, keep it at hand, put it away, take it further.
use crate::*;
use rune::TextEdit;
use serde_json::Value;

/// How long an archived thread can be brought back from where it was.
const SHELF: i64 = 8000;

impl State {
    /// Is anyone in the thread working?
    pub fn working(&self, run: &str) -> bool {
        crate::view::busy_crew(self.crew(run)) || starting(find(&self.runs, run))
    }
    /// Would stopping do something here: the whole thread for whoever leads it, else that one agent.
    pub fn can_stop(&self, id: &str) -> bool {
        let crew = self.crew(self.run_of(id));
        let a = find(crew, id);
        if field(a, "parent").is_empty() {
            crate::view::busy_crew(crew)
        } else {
            matches!(field(a, "status"), "running" | "pending")
        }
    }
    /// Stop an agent and whoever works for it. The thread stays: the next message goes on from here.
    pub fn stop(&mut self, id: &str) {
        let run = self.run_of(id).to_owned();
        let path = if field(find(self.crew(&run), id), "parent").is_empty() {
            format!("runs/{}/cancel", seg(&run))
        } else {
            format!("{}/cancel", agent_path(&run, id))
        };
        self.halt(id.to_owned(), path)
    }
    pub fn stop_run(&mut self, run: &str) {
        self.halt(run.to_owned(), format!("runs/{}/cancel", seg(run)))
    }
    fn halt(&mut self, what: String, path: String) {
        if self.busy {
            return;
        }
        self.stopping = Some(what);
        self.post(Action::Control, path, Value::Null)
    }
    pub fn archive(&mut self, run: &str) {
        let name = self.project(find(&self.runs, run)).to_owned();
        self.post(
            Action::Archive(run.to_owned(), name),
            format!("runs/{}/archive", seg(run)),
            Value::Null,
        )
    }
    /// It is archived: it leaves the lists at once, and can be brought back for a moment.
    pub(crate) fn put_away(&mut self, run: String, name: String) {
        if let Some(r) = self.runs.iter_mut().find(|r| field(r, "id") == run) {
            r["archived"] = true.into()
        }
        if self.run == run && matches!(self.page, Page::Run | Page::Detail(_)) {
            self.home()
        }
        self.shelved = Some((run, name, crate::view::now() + SHELF))
    }
    pub fn bring_back(&mut self) {
        if let Some((run, ..)) = self.shelved.take() {
            self.post(
                Action::Control,
                format!("runs/{}/restore", seg(&run)),
                Value::Null,
            )
        }
    }
    pub fn pin(&mut self, run: &str) {
        let pinned = &mut self.prefs.pinned;
        match pinned.iter().position(|p| p == run) {
            Some(i) => {
                pinned.remove(i);
            }
            None => pinned.insert(0, run.to_owned()),
        }
        self.save()
    }
    /// When the newest work in a thread ended.
    fn ended(&self, run: &str) -> i64 {
        let at = |a: &Value| crate::view::millis(field(a, "updatedAt"));
        self.crew(run).iter().filter_map(at).max().unwrap_or(0)
    }
    /// Something came back that nobody has looked at, or it was marked so.
    pub fn unread(&self, run: &str) -> bool {
        self.prefs.unread.iter().any(|r| r == run)
            || !(self.page == Page::Run && self.visible(run))
                && self
                    .prefs
                    .viewed
                    .get(run)
                    .is_some_and(|v| self.ended(run) > *v)
    }
    pub fn mark(&mut self, run: &str, unread: bool) {
        self.prefs.unread.retain(|r| r != run);
        if unread {
            self.prefs.unread.push(run.to_owned())
        } else {
            self.prefs.viewed.insert(run.to_owned(), crate::view::now());
        }
        self.save()
    }
    /// The threads on screen are being read. Whether that is worth saving.
    pub(crate) fn seen_now(&mut self) -> bool {
        let now = crate::view::now();
        let mut keep = false;
        for run in self.on_screen() {
            let last = self.prefs.viewed.get(&run).copied();
            // Saved when there was something to see, so that it isn't news again after a restart.
            keep |= last.is_none_or(|v| self.ended(&run) > v);
            self.prefs.viewed.insert(run, now);
        }
        keep
    }
    /// Go on from this conversation in a new pane, which knows all of it.
    pub fn fork(&mut self, run: &str, agent: &str, tx: &mut rune::Tx) {
        self.attend(run, agent);
        self.split_into(false, tx);
        let id = self.focus().to_owned();
        if let Some(tab) = self.panes.tabs.get_mut(&id) {
            tab.fork = true
        }
    }
    /// Copy a message, and say so for a moment.
    pub fn copy(&mut self, key: &str, text: &str, tx: &mut rune::Tx) {
        tx.copy(text.to_owned());
        self.copied = Some((key.to_owned(), crate::view::now() + 1400))
    }
    /// Write a thread's name where it stands in the sidebar.
    pub fn name_here(&mut self, run: &str, agent: &str, tx: &mut rune::Tx) {
        self.rename = TextEdit::new(self.name(run, find(self.crew(run), agent)));
        // All of it selected: typing replaces the name.
        self.rename.anchor = 0;
        self.renaming = Some((run.to_owned(), agent.to_owned()));
        tx.focus("thread-name", true)
    }
    pub fn name_done(&mut self) {
        let Some((run, agent)) = self.renaming.take() else {
            return;
        };
        let name = self.rename.text.trim().to_owned();
        if name.is_empty() || name == self.name(&run, find(self.crew(&run), &agent)) {
            return;
        }
        self.post(
            Action::Rename,
            format!("{}/title", agent_path(&run, &agent)),
            serde_json::json!({ "title": name }),
        );
        self.get(Query::Agents(run))
    }
}
