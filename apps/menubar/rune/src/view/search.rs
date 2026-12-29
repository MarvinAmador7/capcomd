//! Search, ⌘K: one box that finds and does everything.
//!
//! It knows nothing about what it finds. Each kind of thing is a `Source`: a name for its tab, and a
//! function from the app's state to `Item`s. To add a kind, write that function and add a line to
//! `sources::ALL`. Matching, order, keys, tabs and drawing are the same for all.
//!
//! Something to do is an `Action` in `actions::ALL`: its row here, its shortcut, its place in the menu
//! bar and its line in Settings › Shortcuts all come from that one entry.
pub(crate) mod actions;
mod sources;
pub(super) mod text;
use super::*;
use std::borrow::Cow;
use std::rc::Rc;
pub(crate) use text::{fold, rank};

const ROW: f32 = 36.;
const HEAD: f32 = 28.;
const WIDTH: f32 = 620.;
const LIST: f32 = 408.;
/// Of each kind while all are searched, and of one kind on its own.
const FEW: usize = 4;
const MANY: usize = 60;

/// What Return does with an item.
type Act = Rc<dyn Fn(&mut State, &mut Tx)>;
#[derive(Clone)]
enum Does {
    /// Do it, and close.
    Run(Act),
    /// Do it here: a setting.
    Stay(Act),
    /// Choose among more.
    Into(Step),
}
/// A choice that opens inside the box, such as which model.
#[derive(Clone, Copy)]
pub(crate) struct Step {
    pub name: &'static str,
    pub items: fn(&State) -> Vec<Item<'_>>,
}
/// One kind of thing.
pub(crate) struct Source {
    pub name: &'static str,
    pub items: fn(&State) -> Vec<Item<'_>>,
}
/// What stands before an item's name.
#[derive(Clone, Copy)]
pub(crate) enum Mark<'a> {
    Icon(&'static Icon),
    Face(&'a Value),
    Project(&'a str),
    Provider(&'a str),
    Place(&'a str),
}
/// Something to find.
pub(crate) struct Item<'a> {
    /// Its own among all items, and the same from one moment to the next.
    id: String,
    mark: Mark<'a>,
    name: Cow<'a, str>,
    about: Cow<'a, str>,
    /// Other words that find it.
    words: Cow<'a, str>,
    hint: String,
    tone: u32,
    keys: &'static str,
    on: Option<bool>,
    /// In a choice: the one in use.
    now: bool,
    /// Shown before anything is typed, under this heading.
    front: Option<&'static str>,
    /// Shown only once it is searched for.
    quiet: bool,
    does: (&'static str, Does),
    also: Option<(&'static str, Act)>,
}
impl<'a> Item<'a> {
    /// `verb` says what Return does, at the foot of the box.
    pub fn new(
        id: impl Into<String>,
        mark: Mark<'a>,
        name: impl Into<Cow<'a, str>>,
        verb: &'static str,
        f: impl Fn(&mut State, &mut Tx) + 'static,
    ) -> Self {
        Self {
            id: id.into(),
            mark,
            name: name.into(),
            about: "".into(),
            words: "".into(),
            hint: String::new(),
            tone: DIM,
            keys: "",
            on: None,
            now: false,
            front: None,
            quiet: false,
            does: (verb, Does::Run(Rc::new(f))),
            also: None,
        }
    }
    pub fn about(mut self, about: impl Into<Cow<'a, str>>) -> Self {
        self.about = about.into();
        self
    }
    pub fn words(mut self, words: impl Into<Cow<'a, str>>) -> Self {
        self.words = words.into();
        self
    }
    pub fn hint(mut self, hint: impl Into<String>, tone: u32) -> Self {
        (self.hint, self.tone) = (hint.into(), tone);
        self
    }
    pub fn now(mut self, now: bool) -> Self {
        self.now = now;
        self.hint(if now { "Now" } else { "" }, DIM)
    }
    pub fn keys(mut self, keys: &'static str) -> Self {
        self.keys = keys;
        self
    }
    pub fn front(mut self, heading: Option<&'static str>) -> Self {
        self.front = heading;
        self
    }
    pub fn quiet(mut self) -> Self {
        self.quiet = true;
        self
    }
    /// What ⌘Return does.
    pub fn also(mut self, verb: &'static str, f: impl Fn(&mut State, &mut Tx) + 'static) -> Self {
        self.also = Some((verb, Rc::new(f)));
        self
    }
    /// A switch: Return turns it, and the box stays.
    pub fn switch(mut self, on: bool) -> Self {
        self.on = Some(on);
        self.does.0 = if on { "Turn off" } else { "Turn on" };
        self.stay()
    }
    /// Return opens a choice in the box instead. What is chosen now shows at the end of the row.
    pub fn into_step(mut self, s: &State, step: Step) -> Self {
        if let Some(now) = (step.items)(s).into_iter().find(|i| i.now) {
            self.hint = now.name.into_owned()
        }
        self.does = ("Choose", Does::Into(step));
        self
    }
    fn stay(mut self) -> Self {
        if let Does::Run(f) = self.does.1 {
            self.does.1 = Does::Stay(f)
        }
        self
    }
    /// How well it fits, and the other word that found it. `loose` also takes a few letters of a word.
    fn fits(&self, words: &[&str], loose: bool) -> Option<(usize, Option<String>)> {
        let name = fold(&self.name);
        let (mut sum, mut why) = (0, None);
        for word in words {
            let named = match rank(&name, word) {
                1 if !loose => 0,
                n => n * 3,
            };
            let other = (named == 0)
                .then(|| {
                    self.words
                        .split(|c: char| {
                            c.is_whitespace() || matches!(c, ',' | '.' | '/' | '(' | ')')
                        })
                        .find(|w| fold(w).starts_with(word))
                })
                .flatten();
            let about = named == 0
                && other.is_none()
                && word.len() > 2
                && rank(&fold(&self.about), word) >= 3;
            if named == 0 && other.is_none() && !about {
                return None;
            }
            why = why.or(other.map(str::to_owned));
            sum += named.max(if other.is_some() { 3 } else { 0 }).max(2)
        }
        if words.join(" ") == name {
            sum += 6
        }
        Some((sum, why))
    }
}

#[derive(Default)]
pub struct Search {
    pub open: bool,
    pub query: TextEdit,
    /// 0 is everything, else one source.
    scope: usize,
    step: Option<Step>,
    /// The item the arrows went to, and what was searched then: a new search starts at its best match.
    at: String,
    asked: (String, usize, bool),
}
impl Search {
    fn asking(&self) -> (String, usize, bool) {
        (self.query.text.clone(), self.scope, self.step.is_some())
    }
}
struct Group<'a> {
    name: &'static str,
    items: Vec<Item<'a>>,
    /// The tab that has the rest, and how many there are in all.
    more: Option<(usize, usize)>,
}

fn matching<'a>(items: Vec<Item<'a>>, words: &[&str], loose: bool) -> Vec<(usize, Item<'a>)> {
    let mut found: Vec<_> = items
        .into_iter()
        .filter_map(|mut i| {
            let (score, why) = i.fits(words, loose)?;
            if let Some(why) = why {
                i.about = why.into()
            }
            Some((score, i))
        })
        .collect();
    found.sort_by_key(|f| std::cmp::Reverse(f.0));
    found
}
fn find_all(s: &State) -> Vec<Group<'_>> {
    let p = &s.search;
    let query = fold(p.query.text.trim());
    let words: Vec<&str> = query.split_whitespace().collect();
    let bare = |items| Group {
        name: "",
        items,
        more: None,
    };
    if let Some(step) = p.step {
        let found = matching((step.items)(s), &words, true);
        return vec![bare(found.into_iter().map(|f| f.1).collect())];
    }
    let asked = || {
        sources::ALL
            .iter()
            .enumerate()
            .filter(|(i, _)| p.scope == 0 || p.scope == i + 1)
    };
    if words.is_empty() && p.scope == 0 {
        let mut groups: Vec<Group> = vec![];
        for item in asked().flat_map(|(_, source)| (source.items)(s)) {
            let Some(name) = item.front else { continue };
            let i = groups
                .iter()
                .position(|g| g.name == name)
                .unwrap_or_else(|| {
                    groups.push(bare(vec![]));
                    groups.len() - 1
                });
            groups[i].name = name;
            if groups[i].items.len() < FEW {
                groups[i].items.push(item)
            }
        }
        groups.sort_by_key(|g| sources::FRONT.iter().position(|f| *f == g.name));
        return groups;
    }
    let search = |loose: bool| {
        let mut groups: Vec<(usize, Group)> = vec![];
        for (i, source) in asked() {
            let mut items = (source.items)(s);
            if words.is_empty() {
                items.retain(|i| !i.quiet)
            }
            let found = matching(items, &words, loose);
            let Some(best) = found.first().map(|f| f.0) else {
                continue;
            };
            let room = if p.scope == 0 { FEW } else { MANY };
            let all = found.len();
            groups.push((
                best,
                Group {
                    name: source.name,
                    items: found.into_iter().take(room).map(|f| f.1).collect(),
                    more: (all > room).then_some((i + 1, all)),
                },
            ))
        }
        groups.sort_by_key(|g| std::cmp::Reverse(g.0));
        groups.into_iter().map(|g| g.1).collect::<Vec<_>>()
    };
    let mut groups = search(false);
    // Only when nothing has the words: "bldr" is builder.
    if groups.is_empty() {
        groups = search(true)
    }
    if p.scope == 0 {
        for g in &mut groups {
            if let Some((tab, all)) = g.more {
                let name = format!("Show all {all} {}", g.name.to_lowercase());
                g.items.push(
                    Item::new(
                        format!("more-{tab}"),
                        Mark::Icon(&RIGHT),
                        name,
                        "Show",
                        move |s, _| s.search.scope = tab,
                    )
                    .stay(),
                )
            }
        }
    }
    if !words.is_empty()
        && let Some(ask) = sources::ask(s, p.query.text.trim())
    {
        groups.push(bare(vec![ask]))
    }
    groups
}
/// Which item Return is for.
fn index(s: &State, groups: &[Group]) -> usize {
    if s.search.asked != s.search.asking() {
        return 0;
    }
    groups
        .iter()
        .flat_map(|g| &g.items)
        .position(|i| i.id == s.search.at)
        .unwrap_or(0)
}

pub fn toggle(s: &mut State, tx: &mut Tx) {
    let open = !s.search.open;
    s.search = Search {
        open,
        ..Default::default()
    };
    if open {
        sources::load(s);
        tx.focus("palette-query", false);
    }
}
/// Open on one kind: every thread, for a list that shows only some.
pub(super) fn threads(s: &mut State, tx: &mut Tx) {
    toggle(s, tx);
    scope(s, 1)
}
fn scope(s: &mut State, i: usize) {
    s.search.scope = i
}
fn leave_step(s: &mut State) {
    s.search.step = None;
    s.search.query = TextEdit::default()
}
fn choose(s: &mut State, tx: &mut Tx, n: usize, other: bool) {
    let picked = find_all(s)
        .iter()
        .flat_map(|g| &g.items)
        .nth(n)
        .map(|i| match &i.also {
            Some((_, f)) if other => Does::Run(f.clone()),
            _ => i.does.1.clone(),
        });
    match picked {
        Some(Does::Run(f)) => {
            s.search.open = false;
            f(s, tx)
        }
        Some(Does::Stay(f)) => {
            f(s, tx);
            tx.focus("palette-query", false)
        }
        Some(Does::Into(step)) => {
            s.search.step = Some(step);
            s.search.query = TextEdit::default();
            tx.focus("palette-query", false)
        }
        None => (),
    }
    tx.instant()
}
pub fn key(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    let typed = !s.search.query.text.is_empty();
    match event.key {
        Key::Command('k' | 'w') => s.search.open = false,
        Key::Escape if s.search.step.is_some() => leave_step(s),
        Key::Escape if typed => s.search.query = TextEdit::default(),
        Key::Escape => s.search.open = false,
        Key::Backspace if !typed && s.search.step.is_some() => leave_step(s),
        Key::Tab if s.search.step.is_none() => {
            let tabs = sources::ALL.len() + 1;
            let step = if event.mods.shift { tabs - 1 } else { 1 };
            scope(s, (s.search.scope + step) % tabs)
        }
        Key::Tab => (),
        Key::Up | Key::Down => {
            let groups = find_all(s);
            let ids: Vec<&String> = groups
                .iter()
                .flat_map(|g| &g.items)
                .map(|i| &i.id)
                .collect();
            if !ids.is_empty() {
                let step = if event.key == Key::Down {
                    1
                } else {
                    ids.len() - 1
                };
                let next = (index(s, &groups) + step) % ids.len();
                let id = ids[next].clone();
                s.search.at = id;
                s.search.asked = s.search.asking();
                tx.scroll_into_view(format!("match-{next}"));
            }
        }
        Key::Enter => {
            let at = index(s, &find_all(s));
            choose(s, tx, at, event.mods.cmd)
        }
        _ => return false,
    }
    tx.instant();
    true
}

fn cap(k: &str) -> El {
    row()
        .h(18.)
        .min_w(18.)
        .px(4.)
        .center()
        .radius(5.)
        .fill(veil(0.09))
        .child(label(k, 11.5, 450., MUTED))
}
/// "⇧⌘D" as one cap for each key.
fn caps(keys: &str) -> El {
    row()
        .gap(4.)
        .children(keys.split("").filter(|k| !k.trim().is_empty()).map(cap))
}
/// Words with what was typed picked out.
pub(super) fn found_in(t: &str, words: &[&str], size: f32, weight: f32, color: u32) -> El {
    let (mut spans, mut from) = (vec![], 0);
    for r in text::spots(t, words) {
        spans.push(rune::Span::new(from, r.start));
        spans.push(rune::Span::new(r.start, r.end).color(ink(ACCENT)));
        from = r.end
    }
    spans.push(rune::Span::new(from, t.len()));
    rune::rich(t.to_owned(), spans)
        .font(TextStyle::new(size, weight))
        .color(ink(color))
        .truncate()
}
fn mark(s: &State, mark: Mark, color: u32) -> El {
    row().size(20., 20.).center().child(match mark {
        Mark::Icon(i) => icon(i, 16.).color(ink(color)),
        Mark::Face(a) => face(s, a, 1.),
        Mark::Project(name) => folders::badge(name, 19.),
        Mark::Provider(id) => marks::provider(id, 15.),
        Mark::Place(id) => marks::place(id, 15.),
    })
}
fn show(s: &State, item: &Item, n: usize, selected: bool, words: &[&str]) -> El {
    // The description is picked out only when it is why this is here.
    let rest = if text::spots(&item.name, words).is_empty() {
        words
    } else {
        &[]
    };
    let mut body = line()
        .w_full()
        .h(ROW)
        .px(10.)
        .gap(10.)
        .child(mark(s, item.mark, MUTED))
        .child(
            found_in(&item.name, words, 13.5, 450., WHITE)
                .shrink_by(0.2)
                .min_w(0.),
        );
    body = if item.about.is_empty() {
        body.child(space())
    } else {
        body.child(
            found_in(&text::from_match(&item.about, rest), rest, 12.5, 430., DIM)
                .grow(1.)
                .shrink()
                .min_w(0.),
        )
    };
    if !item.hint.is_empty() {
        body = body.child(label(&item.hint, 12.5, 450., item.tone))
    }
    if !item.keys.is_empty() {
        body = body.child(caps(item.keys))
    }
    if let Some(on) = item.on {
        body = body.child(preferences::track(on, ink(ACCENT)))
    }
    let mut b = button(body, format!("match-{n}"), item.name.clone(), selected)
        .role("option")
        .a11y_selected(selected)
        .focusable(false)
        .radius(10.)
        .on_press(move |s: &mut State, tx: &mut Tx| choose(s, tx, n, false))
        .on_press_with(
            rune::Mods {
                cmd: true,
                ..Default::default()
            },
            move |s: &mut State, tx: &mut Tx| choose(s, tx, n, true),
        );
    let value = format!("{} {}", item.about, item.hint);
    if !value.trim().is_empty() {
        b = b.a11y_value(value.trim().to_owned())
    }
    b
}
fn foot(item: Option<&Item>, step: bool) -> El {
    let hint = |keys: El, words: &str| {
        line()
            .gap(6.)
            .child(keys)
            .child(label(words, 12., 430., MUTED))
    };
    let mut foot = line().w_full().h(ROW).px(14.).gap(16.);
    if let Some(i) = item {
        foot = foot.child(hint(caps("↩"), i.does.0));
        if let Some((verb, _)) = &i.also {
            foot = foot.child(hint(caps("⌘↩"), verb))
        }
    }
    if step {
        foot = foot.child(hint(cap("esc"), "Back"))
    }
    foot
}
pub fn overlay(s: &State) -> El {
    let p = &s.search;
    let groups = find_all(s);
    let at = index(s, &groups);
    let query = fold(p.query.text.trim());
    let words: Vec<&str> = query.split_whitespace().collect();
    let mut list = col()
        .key("matches")
        .role("listbox")
        .label("Results")
        .w_full()
        .px(8.)
        .shrink()
        .min_h(0.)
        .max_h(LIST)
        .scroll(ScrollSpec::default());
    // What was typed can always be asked: that row stays in view below the rest.
    let (mut n, mut last) = (0, None);
    for g in &groups {
        if n > 0 && g.items.first().is_some_and(|i| i.id == "ask") {
            last = Some(show(s, &g.items[0], n, n == at, &[]));
            break;
        }
        list = list.child(if g.name.is_empty() {
            el().h(8.)
        } else {
            line()
                .h(HEAD)
                .px(10.)
                .pt(6.)
                .child(label(g.name, 12., 500., DIM).role("heading"))
        });
        for item in &g.items {
            list = list.child(show(s, item, n, n == at, &words));
            n += 1
        }
        if let Some((_, all)) = g.more.filter(|_| p.scope > 0) {
            let words = format!("{} more. Type to find one.", all - g.items.len());
            list = list.child(line().h(ROW).px(40.).child(label(words, 12.5, 430., DIM)))
        }
    }
    if n == 0 {
        let words = if query.is_empty() {
            "Nothing here yet"
        } else {
            "No matches"
        };
        list = list.child(line().h(ROW + 8.).px(10.).child(sub(words)))
    }
    let hint = match (&p.step, p.scope) {
        (Some(_), _) => "Which one?".to_owned(),
        (_, 0) => "Search or ask anything".to_owned(),
        (_, i) => format!("Search {}", sources::ALL[i - 1].name.to_lowercase()),
    };
    let mut top = line().w_full().h(52.).px(10.).gap(6.);
    if let Some(step) = p.step {
        top = top.child(
            button(
                line()
                    .h(24.)
                    .px(8.)
                    .child(label(step.name, 13., 500., skills::NAME)),
                "palette-step",
                format!("Back from {}", step.name),
                false,
            )
            .radius(7.)
            .fill(ink(skills::TINT).alpha(0.17))
            .on_press(|s: &mut State, tx: &mut Tx| {
                leave_step(s);
                tx.focus("palette-query", false)
            }),
        )
    }
    top = top.child(
        input(&p.query, "palette-query", &hint)
            .font(TextStyle::new(17., 430.))
            .h(34.)
            .single_line()
            .on_edit(|s: &mut State| &mut s.search.query),
    );
    let mut card = col()
        .key("palette")
        .role("dialog")
        .label("Search")
        .w(WIDTH)
        .shrink()
        .min_h(0.)
        .radius(18.)
        .continuous_corners()
        .fill(ink(0x2c2c2e))
        .border(0.5, veil(0.2))
        .shadow(18., 60., ink(0).alpha(0.5))
        .modal(true, |s: &mut State| s.search.open = false)
        .on_key_preview(key)
        .child(top);
    if p.step.is_none() {
        let mut tabs = line()
            .key("palette-tabs")
            .role("tablist")
            .w_full()
            .h(34.)
            .px(10.)
            .gap(2.);
        for (i, name) in std::iter::once("All")
            .chain(sources::ALL.iter().map(|x| x.name))
            .enumerate()
        {
            let on = i == p.scope;
            tabs = tabs.child(
                button(
                    line().h(26.).px(9.).child(label(
                        name,
                        12.5,
                        500.,
                        if on { WHITE } else { MUTED },
                    )),
                    format!("palette-tab-{}", name.to_lowercase()),
                    name,
                    on,
                )
                .role("tab")
                .a11y_selected(on)
                .focusable(false)
                .on_press(move |s: &mut State, tx: &mut Tx| {
                    scope(s, i);
                    tx.focus("palette-query", false)
                }),
            )
        }
        card = card.child(tabs)
    }
    let chosen = groups.iter().flat_map(|g| &g.items).nth(at);
    card = card
        .child(list)
        .children(last.map(|row| col().w_full().px(8.).pt(4.).child(row)))
        .child(el().h(8.))
        .child(el().w_full().h(1.).fill(veil(0.09)))
        .child(foot(chosen, p.step.is_some()));
    col()
        .absolute(0., 0.)
        .w_full()
        .h_full()
        .items_center()
        .fill(ink(0).alpha(0.42))
        .child(el().h(104.).shrink())
        .child(card)
        .child(el().h(16.))
}
/// The names of the rows in order, for tests.
#[cfg(test)]
pub(crate) fn listed(s: &State) -> Vec<(String, String)> {
    find_all(s)
        .iter()
        .flat_map(|g| {
            g.items
                .iter()
                .map(|i| (g.name.to_owned(), i.name.to_string()))
        })
        .collect()
}
