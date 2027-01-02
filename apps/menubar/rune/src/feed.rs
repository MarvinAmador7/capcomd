//! The Agents screen's own state: which projects it shows, and what the user has seen.
use crate::*;
use serde_json::Value;
use std::time::{Duration, Instant};

const DAY: i64 = 24 * 60 * 60 * 1000;
/// Looking away for less than this is the same visit.
const VISIT: Duration = Duration::from_secs(600);

impl State {
    /// Each project with a folder on this Mac: where it is, and its name.
    pub fn homes(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = vec![];
        let known = rows(&self.known["projects"])
            .iter()
            .map(|p| (field(p, "path").to_owned(), field(p, "repo").to_owned()));
        let copies = self
            .prefs
            .copies
            .iter()
            .map(|(repo, path)| (path.clone(), repo.clone()));
        let chosen = std::iter::once((self.prefs.repo.clone(), String::new()));
        for (path, repo) in known.chain(copies).chain(chosen) {
            if path.is_empty() || out.iter().any(|o| o.0 == path) {
                continue;
            }
            let from = if repo.is_empty() { &path } else { &repo };
            out.push((path.clone(), crate::view::folder_name(from).to_owned()))
        }
        out.sort_by(|a, b| a.1.cmp(&b.1));
        out
    }
    /// Still asking who is in each project, or what they are doing.
    pub fn gathering(&self) -> bool {
        self.feed.is_null() && self.pending.contains(&Query::Feed)
            || self.known.is_null() && self.pending.contains(&Query::Known)
            || self.homes().into_iter().any(|(path, _)| {
                !self.teams.contains_key(&path) && self.pending.contains(&Query::Profiles(path))
            })
    }
    /// Every project there is to show.
    pub fn folders(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .runs
            .iter()
            .filter(|r| r["archived"] != true && !field(r, "repo").is_empty())
            .map(|r| crate::view::folder_name(field(r, "repo")).to_owned())
            .chain(self.homes().into_iter().map(|h| h.1))
            .collect();
        out.sort();
        out.dedup();
        out
    }
    pub fn in_view(&self, folder: &str) -> bool {
        self.prefs.shown.is_empty() || self.prefs.shown.iter().any(|p| p == folder)
    }
    /// Add a project to those shown, or take it out.
    pub fn show_project(&mut self, name: &str) {
        let shown = &mut self.prefs.shown;
        match shown.iter().position(|p| p == name) {
            Some(i) => {
                shown.remove(i);
            }
            None => shown.push(name.to_owned()),
        }
        self.save()
    }
    /// A person's page, in the project they belong to.
    pub fn meet(&mut self, repo: &str, profile: &str) {
        if self.prefs.repo != repo {
            let from = self.page;
            self.select_repo(repo.to_owned());
            self.page = from;
        }
        self.edit_member(profile.to_owned())
    }
    /// The Agents screen opens: after a while away, what came back since is news.
    pub(crate) fn come_back(&mut self) {
        if self.feed_looked.is_none_or(|t| t.elapsed() > VISIT) {
            self.news_from = match self.prefs.seen {
                0 => crate::view::now() - DAY,
                seen => seen,
            };
            self.all_results = false;
            self.earlier = false;
        }
        self.feed_looked = Some(Instant::now());
        self.filtering = false;
        self.finding = false;
        self.feed_age = 0;
    }
    pub fn is_new(&self, t: &Value) -> bool {
        let at = t["at"].as_i64().unwrap_or(0);
        let looked = self.prefs.viewed.get(field(t, "runId"));
        at > self.news_from && looked.is_none_or(|v| at > *v)
    }
    pub(crate) fn take_feed(&mut self, data: Value) {
        self.feed = data;
        if self.page != Page::Team {
            return;
        }
        let newest = rows(&self.feed["threads"])
            .iter()
            .filter(|t| t["state"] == "ended")
            .filter_map(|t| t["at"].as_i64())
            .max()
            .unwrap_or(0);
        if newest > self.prefs.seen {
            self.prefs.seen = newest;
            self.save()
        }
    }
    /// Every couple of seconds: keep the feed fresh while it is read, and note which threads are.
    pub(crate) fn look_around(&mut self) {
        match self.page {
            Page::Team => {
                self.feed_looked = Some(Instant::now());
                self.feed_age = self.feed_age.saturating_add(1);
                let moving = self.runs.iter().any(active);
                if self.feed_age >= if moving { 3 } else { 15 } {
                    self.feed_age = 0;
                    self.get(Query::Feed)
                }
            }
            Page::Run => {
                if self.seen_now() {
                    let runs = &self.runs;
                    self.prefs.viewed.retain(|id, _| !find(runs, id).is_null());
                    self.save()
                }
            }
            _ => (),
        }
    }
}
