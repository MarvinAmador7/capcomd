//! Every artifact of every project: first the ones that wait on the person, then the rest, newest first. A page opens
//! over it and fills the window, so it reads as an app of its own; going back finds the list where it was left.
use super::artifact::{Call, Sheet, badge, broken, name, number, picture, signed_out};
use super::*;
use serde_json::json;
use std::collections::HashSet;

glyph!(
    SHELVES,
    "M4.500 4.500H10V10H4.500ZM14 4.500H19.500V10H14ZM4.500 14H10V19.500H4.500ZM14 14H19.500V19.500H14Z"
);
glyph!(PEN, "M5 19 6 15 15.500 5.500 18.500 8.500 9 18Z");
/// From here on what is older gets less room.
const FEW: usize = 12;
/// How many wait in sight before the rest folds, how many of a month, and how many of one thread make a stack.
const FIRST: usize = 3;
const MOST: usize = 5;
const MONTH: usize = 6;
const STACK: usize = 4;
/// More projects than this are picked from a list.
const MARKS: usize = 4;
const WEEK: i64 = 7 * 24 * 60 * 60 * 1000;
const BLUE: u32 = 0x8fb0ff;
const SIDE: f32 = 28.;

/// What an artifact wants of the person.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Wait {
    /// Whoever made it asked something.
    Asked { id: String, words: String },
    /// It was changed since they last had it open.
    Changed(String),
    /// A change of it needs an answer, given on the page.
    Question(String),
    /// They wrote what to change, and didn't send it.
    Unsent(String),
}
#[derive(Default)]
pub struct Library {
    /// The projects in view; none: all of them.
    pub picked: Vec<String>,
    pub picking: bool,
    /// Everything that waits, not only the first few.
    pub more: bool,
    pub bin: bool,
    /// The months that show all they have.
    pub months: HashSet<String>,
    /// The thread whose pages are looked at by themselves.
    pub stack: Option<String>,
    /// The one whose menu is open.
    pub menu: Option<String>,
}

fn folder(a: &Value) -> &str {
    folder_name(field(a, "project"))
}
fn changed(a: &Value) -> i64 {
    steps::millis(field(a, "changedAt")).unwrap_or(0)
}
/// Who made it, as the user knows them.
fn maker(s: &State, a: &Value) -> Value {
    find(s.crew(field(a, "runId")), field(a, "agentId")).clone()
}
fn called(s: &State, a: &Value) -> String {
    let m = maker(s, a);
    if m.is_null() {
        "New".into()
    } else {
        who(&m).to_owned()
    }
}
/// What waits on the person, by artifact: questions first, then the newest.
pub(crate) fn waits(s: &State) -> Vec<(&Value, Wait)> {
    let mut out: Vec<(&Value, Wait)> = vec![];
    // A question is about the last thing its asker made.
    let mut lasts: std::collections::HashMap<(&str, &str), (i64, &str)> = Default::default();
    for a in &s.artifacts.all {
        let by = (field(a, "runId"), field(a, "agentId"));
        if s.approvals.contains_key(by.0) {
            let (at, last) = (changed(a), lasts.entry(by).or_insert((i64::MIN, "")));
            if at >= last.0 {
                *last = (at, field(a, "id"))
            }
        }
    }
    for a in &s.artifacts.all {
        let id = field(a, "id");
        let (run, agent) = (field(a, "runId"), field(a, "agentId"));
        let asked = s
            .approvals
            .get(run)
            .into_iter()
            .flatten()
            .find(|i| i["kind"] == "question" && requester(i) == agent)
            .filter(|_| lasts.get(&(run, agent)).is_some_and(|l| l.1 == id));
        if let Some(i) = asked {
            out.push((
                a,
                Wait::Asked {
                    id: field(i, "approvalId").into(),
                    words: field(i, "question").into(),
                },
            ));
            continue;
        }
        let asking = (s.changes_of(id).into_iter()).find(|c| field(c, "state") == "asking");
        if let Some(c) = asking {
            out.push((a, Wait::Question(field(&c["ask"], "question").into())));
            continue;
        }
        if let Some(d) = s.artifacts.drafts.get(id) {
            out.push((a, Wait::Unsent(d.want.trim().into())));
            continue;
        }
        let seen = number(&a["seen"]["version"]);
        if seen > 0 && number(&a["version"]) > seen {
            let note = rows(&a["versions"])
                .iter()
                .find(|v| v["n"] == a["version"])
                .map_or("", |v| field(v, "note"));
            out.push((
                a,
                Wait::Changed(if note.is_empty() { "Changed" } else { note }.into()),
            ))
        }
    }
    out.sort_by_key(|(a, w)| {
        let asks = matches!(w, Wait::Asked { .. } | Wait::Question(_));
        (!asks, -changed(a))
    });
    out
}

impl State {
    /// An open artifact takes the page's place, instead of sitting beside it.
    pub(crate) fn staged(&self) -> bool {
        (self.artifacts.desk.as_ref()).is_some_and(|d| d.full || self.page == Page::Artifacts)
    }
    /// It has the whole window.
    pub(crate) fn stage_full(&self) -> bool {
        self.artifacts.desk.as_ref().is_some_and(|d| d.full)
    }
    /// Open one from the library.
    pub fn show_artifact(&mut self, id: &str) {
        self.artifacts.library.menu = None;
        self.open_artifact(id);
        let full = !self.prefs.artifact_beside;
        if let Some(d) = &mut self.artifacts.desk {
            d.full = full
        }
    }
    /// Full screen, or with what was around it.
    pub fn size_artifact(&mut self) {
        let library = self.page == Page::Artifacts;
        let Some(d) = &mut self.artifacts.desk else {
            return;
        };
        d.full = !d.full;
        let beside = !d.full;
        if library {
            self.prefs.artifact_beside = beside;
            self.save()
        }
        self.show_work()
    }
    /// One step out: of full screen in a thread, of the page in the library.
    pub fn leave_stage(&mut self) {
        match &mut self.artifacts.desk {
            Some(d) if d.full && self.page != Page::Artifacts => d.full = false,
            _ => self.close_artifact(),
        }
        self.show_work()
    }
    /// The next one that waits.
    pub fn next_artifact(&mut self) {
        let here = self.artifacts.desk.as_ref().map(|d| d.id.clone());
        let next = waits(self)
            .into_iter()
            .map(|(a, _)| field(a, "id").to_owned())
            .find(|id| Some(id) != here.as_ref());
        match next {
            Some(id) => self.show_artifact(&id),
            None => self.close_artifact(),
        }
    }
    pub(crate) fn delete_artifact(&mut self, id: &str) {
        if self.artifacts.desk.as_ref().is_some_and(|d| d.id == id) {
            self.close_artifact()
        }
        self.artifacts.library.menu = None;
        // Gone from the screen at once; the next reading confirms it.
        if let Some(i) = self.artifacts.all.iter().position(|a| field(a, "id") == id) {
            let a = self.artifacts.all.remove(i);
            self.artifacts.deleted.insert(0, a)
        }
        self.call(
            Call::Delete(id.into()),
            "DELETE",
            format!("artifacts/{}", seg(id)),
            Value::Null,
        )
    }
    pub(crate) fn restore_artifact(&mut self, id: &str) {
        self.call(
            Call::Restore(id.into()),
            "POST",
            format!("artifacts/{}/restore", seg(id)),
            Value::Null,
        )
    }
    /// The library, with only this project in view.
    pub(crate) fn library_of(&mut self, folder: &str) {
        self.go(Page::Artifacts);
        self.artifacts.library.picked = vec![folder.to_owned()]
    }
}

fn in_view(s: &State, a: &Value) -> bool {
    let picked = &s.artifacts.library.picked;
    let q = s.query.text.trim().to_lowercase();
    (picked.is_empty() || picked.iter().any(|p| p == folder(a)))
        && (q.is_empty()
            || [name(a), folder(a)]
                .into_iter()
                .chain(rows(&a["uses"]).iter().map(|u| field(u, "name")))
                .any(|w| w.to_lowercase().contains(&q)))
}
/// What the page lists, in its order.
struct Lists<'a> {
    waits: Vec<(&'a Value, Wait)>,
    /// How many of them are out of sight.
    folded: usize,
    /// The rest, when there are few.
    few: Vec<&'a Value>,
    /// This week's: one, or all of a thread that made many.
    week: Vec<Vec<&'a Value>>,
    /// Older ones by month, each with how many it has.
    months: Vec<(String, usize, Vec<&'a Value>)>,
}
fn lists(s: &State, first: usize) -> Lists<'_> {
    let l = &s.artifacts.library;
    let asked = !s.query.text.trim().is_empty();
    let mut waiting: Vec<_> = waits(s)
        .into_iter()
        .filter(|(a, _)| in_view(s, a))
        .collect();
    let ids: HashSet<&str> = waiting.iter().map(|(a, _)| field(a, "id")).collect();
    let mut rest: Vec<&Value> = s
        .artifacts
        .all
        .iter()
        .filter(|a| !ids.contains(field(a, "id")) && in_view(s, a))
        .collect();
    rest.sort_by_key(|a| -changed(a));
    let total = waiting.len();
    if !l.more && !asked && total > first {
        waiting.truncate(first)
    }
    let folded = total - waiting.len();
    let mut out = Lists {
        waits: waiting,
        folded,
        few: vec![],
        week: vec![],
        months: vec![],
    };
    if rest.len() <= FEW {
        out.few = rest;
        return out;
    }
    let now = steps::now();
    for a in rest {
        if now - changed(a) < WEEK {
            let run = field(a, "runId");
            match out
                .week
                .iter_mut()
                .find(|g| !run.is_empty() && field(g[0], "runId") == run)
            {
                Some(g) => g.push(a),
                None => out.week.push(vec![a]),
            }
            continue;
        }
        // "2026-11", from the moment as the daemon writes it.
        let month = field(a, "changedAt").get(..7).unwrap_or("").to_owned();
        match out.months.last_mut().filter(|m| m.0 == month) {
            Some(m) => {
                m.1 += 1;
                m.2.push(a)
            }
            None => out.months.push((month, 1, vec![a])),
        }
    }
    // Two or three of a thread are still themselves.
    out.week = out
        .week
        .into_iter()
        .flat_map(|g| {
            if g.len() >= STACK && !asked {
                vec![g]
            } else {
                g.into_iter().map(|a| vec![a]).collect()
            }
        })
        .collect();
    for (month, _, all) in &mut out.months {
        if !asked && !l.months.contains(month) {
            all.truncate(MONTH)
        }
    }
    out
}
/// Those whose picture is on the page, in its order.
pub(crate) fn pictured(s: &State) -> Vec<String> {
    let id = |a: &&Value| field(a, "id").to_owned();
    if let Some(run) = &s.artifacts.library.stack {
        return stacked(s, run).iter().map(id).collect();
    }
    let l = lists(s, MOST);
    l.waits
        .iter()
        .map(|(a, _)| id(a))
        .chain(l.few.iter().map(id))
        .chain(l.week.iter().map(|g| id(&g[0])))
        .chain(l.months.iter().flat_map(|m| m.2.iter().map(id)))
        .collect()
}
fn stacked<'a>(s: &'a State, run: &str) -> Vec<&'a Value> {
    let mut all: Vec<_> = s
        .artifacts
        .all
        .iter()
        .filter(|a| field(a, "runId") == run)
        .collect();
    all.sort_by_key(|a| -changed(a));
    all
}

/// The page as it was last seen, cut to a card.
fn tile(s: &State, a: &Value, w: f32, h: f32, round: f32) -> El {
    let shot = (1..=number(&a["version"])).rev().find_map(|n| {
        match s.pictures.get(&picture(field(a, "id"), n)) {
            Some(viewer::Picture::Ready(p)) => Some(p),
            _ => None,
        }
    });
    let frame = row()
        .size(w, h)
        .radius(round)
        .continuous_corners()
        .clip_rounded(round)
        .border(0.5, veil(0.16));
    // It has flown to where the page is open.
    if s.artifacts
        .desk
        .as_ref()
        .is_some_and(|d| d.id == field(a, "id"))
    {
        return frame.key("away").fill(veil(0.06));
    }
    match shot {
        Some(p) => frame
            .key("shot")
            .matched(format!("artifact-{}", field(a, "id")))
            .fill(ink(0xffffff))
            .pixels_fit(p, rune::SurfaceFit::Fill)
            .surface_anchor(rune::Align::Start, rune::Align::Start)
            .opacity(if signed_out(a) || broken(a) { 0.5 } else { 1. }),
        None => frame
            .center()
            .fill(veil(0.06))
            .child(badge((h * 0.3).clamp(14., 34.))),
    }
}
fn dot(tone: u32) -> El {
    el().size(7., 7.).radius(3.5).fill(ink(tone))
}
/// Its state at the end of its name: what is wrong, or when it changed.
fn standing(s: &State, a: &Value) -> El {
    let (words, tone) = if artifact::key_out(s, a).is_some() {
        ("Check its key", AMBER)
    } else if signed_out(a) {
        ("Sign in", AMBER)
    } else if broken(a) {
        ("Needs a fix", tasks::RED)
    } else {
        return label(tasks::ago(steps::now() - changed(a)), 12., 440., DIM);
    };
    line()
        .gap(7.)
        .child(label(words, 12., 520., tone))
        .child(dot(tone))
}
fn opens(id: &str, words: &str, body: El) -> El {
    let (to, menu) = (id.to_owned(), id.to_owned());
    button(body, format!("library-{id}"), words, false)
        .hover_group()
        .radius(12.)
        .fill(veil(0.))
        .hover_fill(veil(0.))
        .on_press(move |s: &mut State| s.show_artifact(&to))
        .on_secondary_press(move |s: &mut State, _, _| {
            s.artifacts.library.menu = Some(menu.clone())
        })
}
/// Three dots over the picture, while the pointer is on the card.
fn dots(s: &State, id: &str) -> El {
    let to = id.to_owned();
    let open = s.artifacts.library.menu.as_deref() == Some(id);
    tool(
        &format!("library-more-{id}"),
        "Artifact actions",
        &MORE,
        open,
        move |s| {
            let l = &mut s.artifacts.library;
            l.menu = (l.menu.as_deref() != Some(&to)).then(|| to.clone())
        },
    )
    .fill(ink(PANEL).alpha(0.86))
    .group_opacity(if open { 1. } else { 0. }, 1.)
}
fn card(s: &State, a: &Value, wait: Option<&Wait>, w: f32) -> El {
    let id = field(a, "id");
    let work: Vec<&Value> = (s.changes_of(id).into_iter())
        .filter(|c| artifact::under_way(c))
        .collect();
    let busy = match work[..] {
        [] => None,
        [c] => Some(field(c, "want").to_owned()),
        _ => Some(format!("{} changes at once", work.len())),
    };
    let mut foot = line()
        .w_full()
        .px(2.)
        .gap(8.)
        .child(folders::badge(folder(a), 17.))
        .child(
            label(name(a), 13.5, 520., WHITE)
                .grow(1.)
                .shrink()
                .min_w(0.),
        );
    foot = foot.children(share::has(s, id));
    foot = foot.child(match (wait, &busy) {
        (Some(Wait::Asked { .. } | Wait::Question(_)), _) => dot(AMBER),
        (_, Some(_)) => steps::ring(13., MUTED),
        (Some(Wait::Changed(_)), _) => dot(BLUE),
        (Some(Wait::Unsent(_)), _) => icon(&PEN, 13.).color(ink(MUTED)),
        (None, None) => standing(s, a),
    });
    let from = called(s, a);
    let said = match (wait, &busy) {
        (Some(Wait::Question(words)), _) => Some(("Your change".into(), words.as_str())),
        (Some(Wait::Asked { words, .. }), _) => Some((from, words.as_str())),
        (_, Some(b)) => Some(("Changing".into(), b.as_str())),
        (Some(Wait::Changed(words)), _) => Some((from, words.as_str())),
        (Some(Wait::Unsent(words)), _) => Some(("Not sent".into(), words.as_str())),
        (None, None) => None,
    };
    let mut out = col()
        .w(w)
        .gap(9.)
        .child(
            row()
                .child(tile(s, a, w, w * 0.6, 12.))
                .child(row().absolute(w - 36., 6.).child(dots(s, id))),
        )
        .child(foot);
    let mut aloud = name(a).to_owned();
    if let Some((from, words)) = said {
        aloud = format!("{aloud}. {from}: {words}");
        out = out.child(
            line()
                .w_full()
                .px(2.)
                .mt(-5.)
                .gap(5.)
                .child(label(from, 12.5, 520., WHITE).max_w(w * 0.4))
                .child(
                    label(words.replace('\n', " "), 12.5, 440., MUTED)
                        .grow(1.)
                        .shrink()
                        .min_w(0.),
                ),
        )
    }
    opens(id, &aloud, out)
}
/// One of this week's, smaller; of a thread that made many, the last one on top of the rest.
fn small(s: &State, all: &[&Value], w: f32) -> El {
    let a = all[0];
    let h = w * 0.62;
    let run = find(&s.runs, field(a, "runId"));
    let many = all.len() > 1;
    let title = if many && !run.is_null() {
        title(run)
    } else {
        name(a)
    };
    let mut top = el().size(w, h);
    if many {
        for (i, tone) in [(2., 0x4a4a4d), (1., 0x5c5c60)] {
            top = top.child(
                el().absolute(6. * i, -5. * i)
                    .size(w - 12. * i, 40.)
                    .radius(10.)
                    .continuous_corners()
                    .fill(ink(tone)),
            )
        }
    }
    top = top.child(row().absolute(0., 0.).child(tile(s, a, w, h, 10.)));
    if !many {
        top = top.child(row().absolute(w - 36., 6.).child(dots(s, field(a, "id"))))
    }
    let body = col().w(w).gap(8.).child(top).child(
        line()
            .w_full()
            .px(2.)
            .gap(7.)
            .child(folders::badge(folder(a), 15.))
            .child(label(title, 13., 500., WHITE).grow(1.).shrink().min_w(0.))
            .children(if many {
                None
            } else {
                share::has(s, field(a, "id"))
            })
            .child(if many {
                label(format!("{} pages", all.len()), 12., 440., DIM)
            } else {
                standing(s, a)
            }),
    );
    if !many {
        return opens(field(a, "id"), title, body);
    }
    let to = field(a, "runId").to_owned();
    button(
        body,
        format!("library-stack-{to}"),
        format!("{title}, {} pages", all.len()),
        false,
    )
    .radius(12.)
    .fill(veil(0.))
    .hover_fill(veil(0.))
    .on_press(move |s: &mut State| {
        s.artifacts.library.stack = Some(to.clone());
        s.load_shots()
    })
}
fn old(s: &State, a: &Value, w: f32) -> El {
    let day = field(a, "changedAt").get(8..10).unwrap_or("");
    let body = line()
        .w(w)
        .h(44.)
        .gap(11.)
        .child(tile(s, a, 50., 34., 6.))
        .child(label(name(a), 13., 470., WHITE).grow(1.).shrink().min_w(0.))
        .children(share::has(s, field(a, "id")))
        .child(folders::badge(folder(a), 15.))
        .child(if signed_out(a) || broken(a) {
            standing(s, a)
        } else {
            label(day.trim_start_matches('0'), 12., 440., DIM)
        });
    opens(field(a, "id"), name(a), body)
}
fn grid(all: Vec<El>, columns: usize, gap: f32, down: f32) -> El {
    let mut out = col().px(SIDE).gap(down);
    let mut all = all.into_iter().peekable();
    while all.peek().is_some() {
        out = out.child(
            row()
                .items_start()
                .gap(gap)
                .children(all.by_ref().take(columns)),
        )
    }
    out
}
fn head(words: &str, more: Option<El>) -> El {
    line()
        .w_full()
        .px(SIDE + 2.)
        .pb(12.)
        .child(label(words, 13., 520., MUTED).role("heading"))
        .child(space())
        .children(more)
}
fn link(key: String, words: &str, f: impl Fn(&mut State) + 'static) -> El {
    button(
        line().h(24.).px(6.).child(label(words, 12.5, 480., MUTED)),
        key,
        words,
        false,
    )
    .radius(7.)
    .on_press(move |s: &mut State| {
        f(s);
        s.load_shots()
    })
}
fn month(m: &str) -> String {
    const NAMES: [&str; 12] = [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    ];
    let (year, n) = m.split_once('-').unwrap_or((m, ""));
    let n: usize = n.parse().unwrap_or(0);
    let Some(name) = NAMES.get(n.wrapping_sub(1)) else {
        return "Earlier".into();
    };
    // The year only when it isn't the one of the newest thing there is.
    let now = capcomd_web::year(steps::now());
    if year == now {
        (*name).to_owned()
    } else {
        format!("{name} {year}")
    }
}
fn projects(s: &State) -> Vec<String> {
    let mut all: Vec<_> = s
        .artifacts
        .all
        .iter()
        .map(|a| folder(a).to_owned())
        .collect();
    all.sort();
    all.dedup();
    all
}
fn pick(s: &mut State, p: &str) {
    let picked = &mut s.artifacts.library.picked;
    match picked.iter().position(|x| x == p) {
        Some(i) => {
            picked.remove(i);
        }
        None => picked.push(p.to_owned()),
    }
    s.load_shots()
}
fn top(s: &State) -> El {
    let l = &s.artifacts.library;
    let all = projects(s);
    let n = s.artifacts.all.len();
    let mut out = line()
        .w_full()
        .px(SIDE)
        .pt(18.)
        .pb(20.)
        .gap(6.)
        .child(label("Artifacts", 21., 630., WHITE).role("heading"));
    if n > FEW {
        out = out.child(label(n.to_string(), 21., 400., DIM).px(3.))
    }
    out = out.child(space());
    if all.len() > MARKS {
        let words = match l.picked.as_slice() {
            [] => "All projects".to_owned(),
            [one] => one.clone(),
            many => format!("{} projects", many.len()),
        };
        out = out.child(
            button(
                line()
                    .h(30.)
                    .px(10.)
                    .gap(6.)
                    .children(l.picked.iter().take(3).map(|p| folders::badge(p, 16.)))
                    .child(label(words.clone(), 13., 450., WHITE).max_w(180.))
                    .child(icon(&DOWN, 12.).color(ink(DIM))),
                "library-filter",
                "Projects shown",
                l.picking,
            )
            .radius(9.)
            .border(0.5, veil(0.12))
            .a11y_value(words)
            .expanded(l.picking)
            .on_press(|s: &mut State| s.artifacts.library.picking = !s.artifacts.library.picking),
        )
    } else if all.len() > 1 {
        for p in all {
            let on = l.picked.contains(&p);
            let faint = !l.picked.is_empty() && !on;
            let to = p.clone();
            out = out.child(
                button(
                    row()
                        .size(30., 30.)
                        .center()
                        .child(folders::badge(&p, 19.))
                        .opacity(if faint { 0.4 } else { 1. }),
                    format!("library-only-{p}"),
                    format!("Only {p}"),
                    on,
                )
                .radius(9.)
                .help(p)
                .on_press(move |s: &mut State| pick(s, &to)),
            )
        }
    }
    out.child(
        line()
            .w(232.)
            .h(30.)
            .ml(4.)
            .px(10.)
            .radius(9.)
            .fill(ink(0).alpha(0.2))
            .border(0.5, veil(0.1))
            .child(icon(&SEARCH, 14.).color(ink(MUTED)))
            .child(
                input(&s.query, "query", "Search")
                    .single_line()
                    .grow(1.)
                    .on_edit(|s: &mut State| &mut s.query)
                    .on_submit(|s: &mut State, _| {
                        if let Some(id) = pictured(s).first().cloned() {
                            s.show_artifact(&id)
                        }
                    }),
            ),
    )
}
fn ask_for(s: &mut State, words: String, tx: &mut Tx) {
    s.home();
    s.goal = TextEdit::new(&words);
    tx.focus("goal", false)
}
/// Nothing to list: what this is for, or what was looked for.
fn nothing(s: &State) -> El {
    let q = s.query.text.trim().to_owned();
    let (line, more, does, words) = if !q.is_empty() {
        (
            format!("Nothing called “{q}” yet"),
            "",
            "Ask for it",
            format!("Make me a page: {q}"),
        )
    } else {
        (
            "Pages and dashboards your agents make".to_owned(),
            "Ask for one in a sentence.",
            "Ask for one",
            "Make me a page that shows ".to_owned(),
        )
    };
    col()
        .w_full()
        .pt(130.)
        .items_center()
        .gap(5.)
        .child(label(line, 14.5, 540., WHITE))
        .children((!more.is_empty()).then(|| label(more, 13., 440., MUTED)))
        .child(
            row().pt(12.).child(
                artifact::act("library-ask".into(), does, true)
                    .on_press(move |s: &mut State, tx: &mut Tx| ask_for(s, words.clone(), tx)),
            ),
        )
}
/// What was deleted and can still come back.
fn bin(s: &State) -> Option<El> {
    let all = &s.artifacts.deleted;
    if all.is_empty() {
        return None;
    }
    let open = s.artifacts.library.bin;
    let mut out = col().w_full().px(SIDE - 6.).pt(22.).pb(24.).gap(4.).child(
        button(
            line()
                .h(30.)
                .px(8.)
                .child(icon(&artifact::BIN, 14.).color(ink(DIM)))
                .child(label("Recently deleted", 13., 460., MUTED))
                .child(label(all.len().to_string(), 13., 440., DIM)),
            "library-bin",
            "Recently deleted",
            false,
        )
        .radius(8.)
        .expanded(open)
        .on_press(|s: &mut State| s.artifacts.library.bin = !s.artifacts.library.bin),
    );
    if open {
        for a in all {
            let id = field(a, "id").to_owned();
            out = out.child(
                line()
                    .key(format!("deleted-{id}"))
                    .w_full()
                    .max_w(620.)
                    .h(46.)
                    .px(8.)
                    .gap(11.)
                    .child(tile(s, a, 50., 34., 6.).opacity(0.55))
                    .child(label(name(a), 13., 480., WHITE).grow(1.).shrink().min_w(0.))
                    .child(folders::badge(folder(a), 15.))
                    .child(put_back(&id)),
            )
        }
    }
    Some(out)
}
fn put_back(id: &str) -> El {
    let to = id.to_owned();
    artifact::act(format!("artifact-restore-{id}"), "Put back", false)
        .on_press(move |s: &mut State| s.restore_artifact(&to))
}
/// In its thread, where its card was.
pub(super) fn gone(a: &Value) -> El {
    line()
        .key(format!("artifact-gone-{}", field(a, "id")))
        .w_full()
        .max_w(470.)
        .h(44.)
        .pl(13.)
        .pr(7.)
        .gap(10.)
        .radius(12.)
        .border(0.5, veil(0.13))
        .child(icon(&artifact::BIN, 14.).color(ink(DIM)))
        .child(
            label(format!("{} was deleted", name(a)), 13., 450., MUTED)
                .grow(1.)
                .shrink()
                .min_w(0.),
        )
        .child(put_back(field(a, "id")))
}

pub(super) fn page(s: &State, cx: &Cx<State>) -> El {
    let rail = if s.sidebar() && !s.prefs.hide_sidebar {
        SIDEBAR_WIDTH
    } else {
        0.
    };
    let room = (cx.window_size().0 - rail - 12. - 2. * SIDE).max(320.);
    let fit = |least: f32, gap: f32, most: usize| {
        let n = (((room + gap) / (least + gap)) as usize).clamp(1, most);
        (n, (room - gap * (n - 1) as f32) / n as f32)
    };
    let (big, big_w) = fit(250., 20., MOST);
    let (tiny, tiny_w) = fit(180., 18., 7);
    let scroll = || scroll("library").items_start().pb(8.);
    if let Some(run) = &s.artifacts.library.stack {
        let all = stacked(s, run);
        let named = find(&s.runs, run);
        return scroll()
            .child(
                line()
                    .w_full()
                    .px(SIDE - 10.)
                    .pt(18.)
                    .pb(20.)
                    .child(tool("library-back", "Back", &artifact::BACK, false, |s| {
                        s.artifacts.library.stack = None;
                        s.load_shots()
                    }))
                    .child(
                        label(
                            if named.is_null() {
                                "Pages"
                            } else {
                                title(named)
                            },
                            18.,
                            600.,
                            WHITE,
                        )
                        .shrink()
                        .min_w(0.),
                    )
                    .child(label(all.len().to_string(), 18., 400., DIM)),
            )
            .child(grid(
                all.iter().map(|a| small(s, &[*a], tiny_w)).collect(),
                tiny,
                18.,
                22.,
            ));
    }
    // One row of what waits, however wide the window is.
    let first = big.max(FIRST);
    let l = lists(s, first);
    let mut out = scroll().child(top(s));
    if s.artifacts.all.is_empty()
        || l.waits.is_empty() && l.few.is_empty() && l.week.is_empty() && l.months.is_empty()
    {
        return out.child(nothing(s)).children(bin(s));
    }
    // What people wrote on shared pages comes before everything: somebody waits.
    let mut said: Vec<_> = share::waits(s)
        .into_iter()
        .filter(|(a, _)| in_view(s, a))
        .collect();
    let all_said = said.len();
    if !s.artifacts.library.more {
        said.truncate(FIRST)
    }
    let folded = l.folded + all_said - said.len();
    let waiting = !l.waits.is_empty() || !said.is_empty();
    if waiting {
        let many = l.waits.len() > first || all_said > FIRST;
        let more = match (folded, s.artifacts.library.more && many) {
            (0, false) => None,
            (0, true) => Some("Show less".to_owned()),
            (n, _) => Some(format!("{n} more")),
        };
        out = out.child(head(
            "Waiting on you",
            more.map(|w| {
                link("library-waiting".into(), &w, |s| {
                    s.artifacts.library.more = !s.artifacts.library.more
                })
            }),
        ));
        if !said.is_empty() {
            let (across, wide) = fit(430., 14., 2);
            let across = across.min(said.len());
            let wide = if across == 1 { room.min(760.) } else { wide };
            let rows = said.into_iter().map(|(a, v)| share::waiting(s, a, v, wide));
            out = out.child(grid(rows.collect(), across, 14., 12.).pb(26.))
        }
    }
    if !l.waits.is_empty() {
        out = out.child(
            grid(
                l.waits
                    .iter()
                    .map(|(a, w)| card(s, a, Some(w), big_w))
                    .collect(),
                big,
                20.,
                26.,
            )
            .pb(30.),
        )
    }
    if !l.few.is_empty() {
        if waiting {
            out = out.child(head("Everything else", None))
        }
        out = out.child(grid(
            l.few.iter().map(|a| card(s, a, None, big_w)).collect(),
            big,
            20.,
            26.,
        ))
    }
    if !l.week.is_empty() {
        out = out.child(head("This week", None)).child(
            grid(
                l.week.iter().map(|g| small(s, g, tiny_w)).collect(),
                tiny,
                18.,
                24.,
            )
            .pb(30.),
        )
    }
    let (rows_, row_w) = fit(330., 32., 3);
    for (m, n, all) in &l.months {
        let open = s.artifacts.library.months.contains(m);
        let words = if open {
            "Show less".to_owned()
        } else {
            format!("All {n}")
        };
        let key = m.clone();
        let more = (*n > MONTH && s.query.text.trim().is_empty()).then(|| {
            link(format!("library-month-{m}"), &words, move |s| {
                let months = &mut s.artifacts.library.months;
                if !months.remove(&key) {
                    months.insert(key.clone());
                }
            })
        });
        out = out.child(head(&month(m), more)).child(
            grid(
                all.iter().map(|a| old(s, a, row_w)).collect(),
                rows_,
                32.,
                2.,
            )
            .pb(26.),
        )
    }
    out.children(bin(s))
}

/// Under the open page: what it waits for, with what answers it; or that it is done, and the way to the next one.
pub(super) fn bar(s: &State) -> Option<El> {
    if s.page != Page::Artifacts {
        return None;
    }
    let d = s.artifacts.desk.as_ref().filter(|d| !d.earlier)?;
    let all = waits(s);
    let mine = all.iter().find(|(a, _)| field(a, "id") == d.id);
    let others = all.len() - usize::from(mine.is_some());
    let a = s.artifact(&d.id);
    let strip = |face: Option<El>, words: &str| {
        line()
            .key("artifact-waits")
            .w_full()
            .min_h(54.)
            .px(14.)
            .py(8.)
            .gap(11.)
            .children(face)
            .child(
                text(words.to_owned())
                    .font(TextStyle::new(13.5, 480.).lh(19.))
                    .color(ink(WHITE))
                    .w(0.)
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .max_lines(2),
            )
    };
    let next =
        || artifact::act("artifact-next".into(), "Next", true).on_press(State::next_artifact);
    let look = || {
        let m = maker(s, a);
        (!m.is_null()).then(|| face(s, &m, 1.4))
    };
    Some(match mine {
        Some((_, Wait::Asked { id, words })) => {
            let item = s
                .approvals
                .get(field(a, "runId"))
                .into_iter()
                .flatten()
                .find(|i| field(i, "approvalId") == id)?;
            let answers = conversation::answers(item);
            let mut out = strip(look(), words);
            // A few short answers fit here; anything longer is answered in its thread.
            let fits = rows(&item["subject"]["questions"]).is_empty()
                && (1..=3).contains(&answers.len())
                && answers.iter().all(|o| o.0.chars().count() <= 26);
            if fits {
                for (i, (o, best)) in answers.into_iter().enumerate() {
                    let (ask, say) = (id.clone(), o.to_owned());
                    out = out.child(
                        artifact::act(format!("artifact-answer-{i}"), o, best)
                            .disabled(s.busy)
                            .on_press(move |s: &mut State| {
                                s.answer(&ask, &say);
                                if let Some(d) = &mut s.artifacts.desk {
                                    d.done = true
                                }
                            }),
                    )
                }
                out
            } else {
                let (run, agent) = (field(a, "runId").to_owned(), field(a, "agentId").to_owned());
                out.child(
                    artifact::act("artifact-answer".into(), "Answer", true)
                        .on_press(move |s: &mut State| s.attend(&run, &agent)),
                )
            }
        }
        // The page itself has it, where it belongs.
        Some((_, Wait::Question(_) | Wait::Unsent(_))) => return None,
        _ => {
            let news = d.news.as_deref();
            match (d.done, news, others) {
                (true, _, 0) | (false, None, _) => return None,
                (true, _, 1) => strip(None, "Done. One more waits on you").child(next()),
                (true, _, n) => strip(None, &format!("Done. {n} more wait on you")).child(next()),
                (false, Some(words), n) => {
                    let out = strip(look(), words);
                    if n > 0 { out.child(next()) } else { out }
                }
            }
        }
    })
}

/// What can be done with one from its card.
pub(super) fn menu(s: &State, cx: &Cx<State>) -> Option<El> {
    let id = s.artifacts.library.menu.as_ref()?;
    let a = s.artifact(id);
    if a.is_null() {
        return None;
    }
    let mut out = dropdown(
        cx,
        "library-options",
        &format!("library-more-{id}"),
        210.,
        true,
        false,
        190.,
    )
    .role("menu")
    .label("Artifact actions")
    .modal(true, |s: &mut State| s.artifacts.library.menu = None);
    let mut add =
        |key: &str, art: &'static Icon, name: &str, tone: u32, f: fn(&mut State, &str)| {
            let to = id.clone();
            let item = button(
                line()
                    .w_full()
                    .h(32.)
                    .px(8.)
                    .gap(10.)
                    .child(icon(art, 14.).color(ink(if tone == WHITE { MUTED } else { tone })))
                    .child(label(name, 12.5, 470., tone)),
                format!("library-{key}"),
                name,
                false,
            )
            .w_full()
            .role("menuitem")
            .radius(6.)
            .on_press(move |s: &mut State| {
                s.artifacts.library.menu = None;
                f(s, &to)
            });
            out = std::mem::replace(&mut out, el()).child(item)
        };
    add(
        "outside",
        &artifact::OUTSIDE,
        "Open in browser",
        WHITE,
        |s, id| s.open_outside(id),
    );
    if !find(&s.runs, field(a, "runId")).is_null() {
        add(
            "thread",
            &steps::BUBBLE,
            "Open its thread",
            WHITE,
            State::visit_artifact,
        );
    }
    if rows(&a["versions"]).len() > 1 {
        add(
            "versions",
            &steps::CLOCK,
            "Earlier versions",
            WHITE,
            |s, id| {
                s.show_artifact(id);
                if let Some(d) = &mut s.artifacts.desk {
                    d.sheet = Sheet::Versions
                }
            },
        );
    }
    add(
        "uses",
        &artifact::PLUG,
        "What it can use",
        WHITE,
        |s, id| {
            s.show_artifact(id);
            if let Some(d) = &mut s.artifacts.desk {
                d.sheet = Sheet::Uses
            }
        },
    );
    add(
        "delete",
        &artifact::BIN,
        "Delete",
        tasks::RED,
        State::delete_artifact,
    );
    Some(out)
}
/// The projects to choose from, when there are many.
pub(super) fn filter(s: &State, cx: &Cx<State>) -> El {
    let picked = &s.artifacts.library.picked;
    let item = |key: String, name: &str, mark: Option<El>, on: bool| {
        button(
            line()
                .w_full()
                .h(32.)
                .px(8.)
                .children(mark)
                .child(label(name, 13., 470., WHITE).grow(1.).shrink().min_w(0.))
                .children(on.then(|| icon(&branch_menu::CHECK, 13.).color(ink(WHITE)))),
            key,
            name.to_owned(),
            on,
        )
        .role("option")
        .a11y_selected(on)
        .radius(6.)
    };
    let mut list = col()
        .key("library-projects-list")
        .w_full()
        .shrink()
        .min_h(0.)
        .scroll(ScrollSpec::default());
    for p in projects(s) {
        let to = p.clone();
        list = list.child(
            item(
                format!("library-project-{p}"),
                &p,
                Some(folders::badge(&p, 17.)),
                picked.contains(&p),
            )
            .on_press(move |s: &mut State| pick(s, &to)),
        )
    }
    dropdown(
        cx,
        "library-projects",
        "library-filter",
        230.,
        true,
        false,
        260.,
    )
    .role("dialog")
    .label("Projects shown")
    .modal(true, |s: &mut State| s.artifacts.library.picking = false)
    .child(
        item(
            "library-all".into(),
            "All projects",
            None,
            picked.is_empty(),
        )
        .on_press(|s: &mut State| {
            s.artifacts.library.picked.clear();
            s.artifacts.library.picking = false;
            s.load_shots()
        }),
    )
    .child(list)
}
/// What to say when it is opened: a person has it
/// in front of them, or it is only for a picture.
pub(super) fn opening(n: u64, seen: bool, brief: bool) -> Value {
    if seen {
        json!({"version":n,"seen":true})
    } else if brief {
        json!({"version":n,"brief":true})
    } else {
        json!({"version":n})
    }
}
