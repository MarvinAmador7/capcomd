//! Settings. `pages` declares every setting once, as rows; this file draws them, finds them, and search (⌘K)
//! reads the same rows. A new setting is one row.
use super::{branch_menu::CHECK, *};
use serde_json::json;
use std::rc::Rc;
mod layouts;
mod pages;
#[cfg(test)]
pub(crate) use pages::groups;
pub(super) use pages::{LAYOUTS, groups_of, needs_you};

type Act = Rc<dyn Fn(&mut State, &mut Tx)>;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Plain,
    Good,
    Look,
    Off,
}
pub struct Opt {
    pub id: String,
    pub name: String,
    pub on: bool,
    run: Act,
}
impl Opt {
    fn new(
        id: impl Into<String>,
        name: impl Into<String>,
        on: bool,
        f: impl Fn(&mut State) + 'static,
    ) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            on,
            run: Rc::new(move |s, _| f(s)),
        }
    }
}
pub struct Press {
    id: String,
    name: String,
    /// The one thing to do here.
    main: bool,
    /// Asked before it is done.
    sure: Option<String>,
    spoken: Option<String>,
    run: Act,
}
impl Press {
    fn new(
        id: impl Into<String>,
        name: impl Into<String>,
        f: impl Fn(&mut State) + 'static,
    ) -> Self {
        Self::with(id, name, move |s, _| f(s))
    }
    fn with(
        id: impl Into<String>,
        name: impl Into<String>,
        f: impl Fn(&mut State, &mut Tx) + 'static,
    ) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            main: false,
            sure: None,
            spoken: None,
            run: Rc::new(f),
        }
    }
    fn main(mut self, main: bool) -> Self {
        self.main = main;
        self
    }
    fn sure(mut self, question: impl Into<String>) -> Self {
        self.sure = Some(question.into());
        self
    }
    fn spoken(mut self, name: impl Into<String>) -> Self {
        self.spoken = Some(name.into());
        self
    }
}
pub enum Kind {
    Line,
    Switch(bool, Act),
    Choice(Vec<Opt>),
    Radio(bool, Act),
    Layouts,
    Key,
    /// A saved key, by its id.
    Held(String),
    AddKey,
    /// What connecting Cloudflare again needs, or why it can't go.
    Cloudflare,
}
pub struct Row {
    pub id: String,
    pub label: String,
    pub help: String,
    /// Other words that find it.
    pub words: &'static str,
    pub kind: Kind,
    tag: bool,
    status: (Tone, String),
    keys: &'static str,
    presses: Vec<Press>,
    locked: bool,
}
impl Row {
    fn new(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            help: String::new(),
            words: "",
            kind: Kind::Line,
            tag: false,
            status: (Tone::Plain, String::new()),
            keys: "",
            presses: vec![],
            locked: false,
        }
    }
    fn switch(
        id: impl Into<String>,
        label: impl Into<String>,
        on: bool,
        f: impl Fn(&mut State) + 'static,
    ) -> Self {
        Self {
            kind: Kind::Switch(on, Rc::new(move |s, _| f(s))),
            ..Self::new(id, label)
        }
    }
    fn choice(id: impl Into<String>, label: impl Into<String>, opts: Vec<Opt>) -> Self {
        Self {
            kind: Kind::Choice(opts),
            ..Self::new(id, label)
        }
    }
    fn radio(
        id: impl Into<String>,
        label: impl Into<String>,
        on: bool,
        f: impl Fn(&mut State) + 'static,
    ) -> Self {
        Self {
            kind: Kind::Radio(on, Rc::new(move |s, _| f(s))),
            ..Self::new(id, label)
        }
    }
    fn help(mut self, help: impl Into<String>) -> Self {
        self.help = help.into();
        self
    }
    fn words(mut self, words: &'static str) -> Self {
        self.words = words;
        self
    }
    fn tag(mut self, on: bool) -> Self {
        self.tag = on;
        self
    }
    fn status(mut self, tone: Tone, text: impl Into<String>) -> Self {
        self.status = (tone, text.into());
        self
    }
    fn keys(mut self, keys: &'static str) -> Self {
        self.keys = keys;
        self
    }
    fn press(mut self, p: Press) -> Self {
        self.presses.push(p);
        self
    }
    fn locked(mut self, locked: bool) -> Self {
        self.locked = locked;
        self
    }
    pub(super) fn locked_now(&self) -> bool {
        self.locked
    }
    /// How it is set now, for a list of settings.
    fn now(&self) -> String {
        match &self.kind {
            Kind::Switch(on, _) => if *on { "On" } else { "Off" }.into(),
            Kind::Choice(opts) => opts
                .iter()
                .find(|o| o.on)
                .map(|o| o.name.clone())
                .unwrap_or_default(),
            Kind::Radio(on, _) => if *on { "Chosen" } else { "" }.into(),
            _ if !self.keys.is_empty() => self.keys.into(),
            _ => self.status.1.clone(),
        }
    }
}
pub struct Group {
    pub name: String,
    pub note: &'static str,
    pub rows: Vec<Row>,
}
impl Group {
    fn new(name: impl Into<String>, rows: Vec<Row>) -> Self {
        Self {
            name: name.into(),
            note: "",
            rows,
        }
    }
    fn note(mut self, note: &'static str) -> Self {
        self.note = note;
        self
    }
}

const GROUND: u32 = 0x262627;
const PAGE: u32 = 0x323233;
const CARD: u32 = 0x3d3d3f;
const RED: u32 = 0xff9a90;

pub(super) fn track(on: bool, accent: Color) -> El {
    el().size(36., 21.)
        .radius(11.)
        .fill(if on { accent } else { veil(0.18) })
        .child(
            el().absolute(if on { 17. } else { 2. }, 2.)
                .size(17., 17.)
                .radius(9.)
                .fill(ink(0xffffff))
                .shadow(1., 2., ink(0).alpha(0.3)),
        )
}
fn words_of(t: &str, size: f32, color: u32) -> El {
    text(t.to_owned())
        .font(TextStyle::new(size, 420.))
        .color(ink(color))
        .wrap()
}
fn told(tone: Tone, t: &str) -> El {
    let mark = el().size(8., 8.).radius(4.);
    let mark = match tone {
        Tone::Good => mark.fill(ink(GREEN)),
        Tone::Look => mark.fill(ink(AMBER)),
        Tone::Off => mark.border(1.5, ink(DIM)),
        Tone::Plain => mark.w(0.),
    };
    let row = row().items_center().shrink().min_w(0.);
    let row = if tone == Tone::Plain {
        row
    } else {
        row.gap(7.).child(mark)
    };
    row.child(label(t, 13., 420., MUTED).shrink().min_w(0.))
}
fn control(name: &str, key: String, spoken: &str, main: bool, color: u32) -> El {
    let b = button(
        row().h(28.).px(11.).items_center().child(label(
            name,
            13.,
            510.,
            if main { GROUND } else { color },
        )),
        key,
        spoken,
        false,
    )
    .shrink_by(0.);
    if main {
        b.fill(ink(WHITE)).hover_fill(ink(ACCENT))
    } else {
        b.fill(veil(0.1)).hover_fill(veil(0.16))
    }
}
fn show(s: &State, r: &Row, accent: Color) -> El {
    let asking = r
        .presses
        .iter()
        .find(|p| p.sure.is_some() && s.sure.as_deref() == Some(&p.id));
    let help = asking
        .and_then(|p| p.sure.as_deref())
        .unwrap_or(r.help.as_str());
    let mut name = line().gap(7.).child(if r.tag {
        label(&r.label, 13.5, 430., WHITE)
    } else {
        text(r.label.clone())
            .font(TextStyle::new(13.5, 430.))
            .color(ink(WHITE))
            .wrap()
            .shrink()
            .min_w(0.)
    });
    if r.tag {
        name = name.child(
            row()
                .h(18.)
                .px(7.)
                .items_center()
                .radius(6.)
                .fill(ink(ACCENT).alpha(0.16))
                .child(label("Default", 11.5, 510., 0xc6d1ff)),
        )
    }
    let mut words = col().gap(1.).grow(1.).shrink().min_w(0.).child(name);
    if !help.is_empty() {
        words = words.child(words_of(
            help,
            12.5,
            if asking.is_some() { AMBER } else { MUTED },
        ))
    }
    let mut out = line().w_full().min_h(44.).px(14.).py(8.).gap(12.);
    if let Kind::Radio(on, _) = &r.kind {
        let on = *on;
        let ring = el().size(18., 18.).radius(9.).shrink_by(0.);
        out = out.min_h(54.).child(if on {
            ring.border(5.5, accent).fill(ink(0xffffff))
        } else {
            ring.border(1.5, ink(0x8b8b91))
        });
    }
    if matches!(r.kind, Kind::Layouts) {
        return layouts::tiles(s, accent);
    }
    match &r.kind {
        Kind::Key => return key_field(s),
        Kind::Held(id) => return vault::setting(s, id),
        Kind::AddKey => return vault::adding(s),
        Kind::Cloudflare => return share::host_more(s),
        _ => (),
    }
    out = out.child(words);
    if !r.status.1.is_empty() {
        out = out.child(told(r.status.0, &r.status.1).max_w(300.))
    }
    if !r.keys.is_empty() {
        out = out.child(label(r.keys, 13., 500., MUTED).shrink_by(0.))
    }
    if let Some(p) = asking {
        let run = p.run.clone();
        return out
            .child(
                control("Cancel", format!("{}-no", p.id), "Cancel", false, WHITE)
                    .on_press(|s: &mut State| s.sure = None),
            )
            .child(
                control(
                    p.name.trim_end_matches('…'),
                    format!("{}-yes", p.id),
                    p.name.trim_end_matches('…'),
                    false,
                    RED,
                )
                .disabled(s.busy)
                .on_press(move |s: &mut State, tx: &mut Tx| {
                    s.sure = None;
                    run(s, tx)
                }),
            );
    }
    for p in &r.presses {
        let (run, id, ask) = (p.run.clone(), p.id.clone(), p.sure.is_some());
        out = out.child(
            control(
                &p.name,
                p.id.clone(),
                p.spoken.as_deref().unwrap_or(&p.name),
                p.main,
                WHITE,
            )
            .disabled(r.locked)
            .on_press(move |s: &mut State, tx: &mut Tx| {
                if ask {
                    s.sure = Some(id.clone())
                } else {
                    run(s, tx)
                }
            }),
        )
    }
    let act = |b: El, run: &Act| {
        let run = run.clone();
        b.radius(0.)
            .disabled(r.locked)
            .on_press(move |s: &mut State, tx: &mut Tx| run(s, tx))
    };
    match &r.kind {
        Kind::Switch(on, run) => act(
            button(
                out.child(track(*on, accent).shrink_by(0.)),
                r.id.clone(),
                r.label.clone(),
                false,
            )
            .role("switch")
            .checked(*on),
            run,
        ),
        Kind::Radio(on, run) => act(
            button(out, r.id.clone(), r.label.clone(), false)
                .role("radio")
                .checked(*on),
            run,
        ),
        Kind::Choice(_) => {
            let id = r.id.clone();
            out.child(
                button(
                    line()
                        .h(28.)
                        .pl(11.)
                        .pr(7.)
                        .gap(5.)
                        .child(label(r.now(), 13., 430., WHITE))
                        .child(icon(&DOWN, 13.).color(ink(MUTED))),
                    r.id.clone(),
                    r.label.clone(),
                    false,
                )
                .shrink_by(0.)
                .fill(veil(0.1))
                .hover_fill(veil(0.16))
                .a11y_value(r.now())
                .expanded(s.setting_menu.as_deref() == Some(&r.id))
                .disabled(r.locked)
                .on_press(move |s: &mut State| s.setting_menu = Some(id.clone())),
            )
        }
        _ => out,
    }
}
/// Where a boxd key is pasted.
fn key_field(s: &State) -> El {
    let Some(key) = &s.cloud_key else {
        return el();
    };
    let ready = !key.text.trim().is_empty() && !s.busy;
    line()
        .w_full()
        .min_h(52.)
        .px(14.)
        .gap(10.)
        .child(
            line()
                .grow(1.)
                .h(30.)
                .radius(8.)
                .fill(ink(0).alpha(0.2))
                .child(
                    input(key, "cloud-key", "Paste your boxd key")
                        .single_line()
                        .secure()
                        .font(TextStyle::new(13., 420.))
                        .h(28.)
                        .on_edit(|s: &mut State| s.cloud_key.get_or_insert_default())
                        .on_submit(|s: &mut State, _| save_key(s)),
                ),
        )
        .child(
            control("Cancel", "cloud-key-no".into(), "Cancel", false, WHITE)
                .on_press(|s: &mut State| s.cloud_key = None),
        )
        .child(
            control("Save", "cloud-key-save".into(), "Save", ready, WHITE)
                .disabled(!ready)
                .on_press(save_key),
        )
}
fn save_key(s: &mut State) {
    let Some(key) = s.cloud_key.as_ref().map(|k| k.text.trim().to_owned()) else {
        return;
    };
    if !key.is_empty() {
        s.post(Action::Key, "sandboxes/boxd/key".into(), json!({"key":key}))
    }
}
fn card(rows: impl IntoIterator<Item = El>) -> El {
    let mut out = col()
        .w_full()
        .radius(13.)
        .clip_rounded(13.)
        .fill(ink(CARD))
        .border(0.5, veil(0.09));
    for (i, r) in rows.into_iter().enumerate() {
        if i > 0 {
            out = out.child(el().w_full().h(0.5).shrink_by(0.).fill(veil(0.1)))
        }
        out = out.child(r)
    }
    out
}
fn section_of(s: &State, g: &Group, accent: Color) -> El {
    let mut out = col().w_full().gap(7.);
    if !g.name.is_empty() {
        out = out.child(row().px(2.).child(label(&g.name, 13., 560., WHITE)))
    }
    out = out.child(card(g.rows.iter().map(|r| {
        let dim = s.spot.as_ref().is_some_and(|p| p.0 != r.id);
        show(s, r, accent).opacity(if r.locked {
            0.5
        } else if dim {
            0.3
        } else {
            1.
        })
    })));
    if !g.note.is_empty() {
        out = out.child(col().w_full().px(2.).child(words_of(g.note, 12.5, MUTED)))
    }
    out
}
/// A page's settings on another page: the accounts, in the guide.
pub(super) fn sections(s: &State, groups: &[Group], accent: Color) -> El {
    col()
        .w_full()
        .gap(20.)
        .children(groups.iter().map(|g| section_of(s, g, accent)))
}

/// Who is signed in where new threads run, for the guide.
pub(super) fn signed_in(s: &State) -> Vec<Group> {
    pages::accounts(s, Some(s.sandbox()))
}

/// One setting that fits what was typed.
struct Hit {
    section: usize,
    row: Row,
    group: String,
}
fn hits(s: &State) -> Vec<Hit> {
    let typed = search::text::fold(s.settings_query.text.trim());
    let words: Vec<_> = typed.split_whitespace().collect();
    if words.is_empty() {
        return vec![];
    }
    let mut out = vec![];
    for section in std::iter::once(section::STATUS).chain(section::GENERAL..=section::ABOUT) {
        for g in groups_of(s, section) {
            for row in g.rows {
                if row.label.is_empty() {
                    continue;
                }
                let all = search::text::fold(&format!(
                    "{} {} {} {} {}",
                    row.label, row.help, row.words, g.name, SECTIONS[section]
                ));
                if words.iter().all(|w| all.contains(w)) {
                    out.push(Hit {
                        section,
                        row,
                        group: g.name.clone(),
                    })
                }
            }
        }
    }
    // The setting named closest to what was typed comes first, and its page with it.
    let named = |h: &Hit| {
        let name = search::text::fold(&h.row.label);
        words.iter().filter(|w| name.contains(*w)).count()
    };
    let mut best = [0; SECTIONS.len()];
    for h in &out {
        best[h.section] = best[h.section].max(named(h))
    }
    out.sort_by_key(|h| std::cmp::Reverse((best[h.section], SECTIONS.len() - h.section, named(h))));
    out
}
pub(super) fn show_setting(s: &mut State, section: usize, id: &str) {
    s.section(section);
    s.spot = Some((id.to_owned(), now() + 1600))
}
/// Escape closes what is open in the window before the window. Whether it did.
pub fn settings_escape(s: &mut State) -> bool {
    if s.setting_menu.take().is_some()
        || s.sure.take().is_some()
        || s.cloud_key.take().is_some()
        || share::close_host(s)
    {
        return true;
    }
    let typed = !s.settings_query.text.is_empty();
    s.settings_query = TextEdit::default();
    typed
}
/// Return opens the first setting found.
pub fn settings_enter(s: &mut State) -> bool {
    let Some((section, id)) = hits(s).first().map(|h| (h.section, h.row.id.clone())) else {
        return false;
    };
    show_setting(s, section, &id);
    true
}
fn found(s: &State) -> El {
    let all = hits(s);
    let typed = search::text::fold(s.settings_query.text.trim());
    let words: Vec<_> = typed.split_whitespace().collect();
    if all.is_empty() {
        return row()
            .w_full()
            .pt(120.)
            .justify_center()
            .child(label(
                format!("Nothing matches “{}”", s.settings_query.text.trim()),
                14.,
                420.,
                MUTED,
            ))
            .key("settings-none");
    }
    let mut out = col().w_full().gap(20.);
    for part in all.chunk_by(|a, b| a.section == b.section) {
        let section = part[0].section;
        let rows = part.iter().map(|h| {
            let id = h.row.id.clone();
            let about = if h.row.help.is_empty() {
                &h.group
            } else {
                &h.row.help
            };
            let mut name = col()
                .gap(1.)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .child(search::found_in(&h.row.label, &words, 13.5, 450., WHITE));
            if !about.is_empty() {
                name = name.child(label(about, 12.5, 420., MUTED))
            }
            button(
                line()
                    .w_full()
                    .min_h(46.)
                    .px(14.)
                    .py(7.)
                    .gap(12.)
                    .child(name)
                    .child(label(h.row.now(), 13., 420., MUTED).shrink_by(0.))
                    .child(icon(&RIGHT, 13.).color(ink(DIM))),
                format!("found-{}", h.row.id),
                h.row.label.clone(),
                false,
            )
            .radius(0.)
            .on_press(move |s: &mut State| show_setting(s, section, &id))
        });
        out = out.child(
            col()
                .w_full()
                .gap(7.)
                .child(
                    line()
                        .px(2.)
                        .child(settings_icons::tile(section, 18.))
                        .child(label(SECTIONS[section], 13., 560., WHITE)),
                )
                .child(card(rows)),
        )
    }
    out
}

pub(super) fn id_of(section: usize) -> String {
    SECTIONS[section].to_lowercase().replace(' ', "-")
}
fn side(s: &State) -> El {
    let finding = !s.settings_query.text.trim().is_empty();
    let search = line()
        .w_full()
        .h(32.)
        .px(10.)
        .gap(6.)
        .radius(9.)
        .fill(veil(0.07))
        .child(icon(&SEARCH, 14.).color(ink(MUTED)))
        .child(
            input(&s.settings_query, "settings-query", "Search")
                .label("Search settings")
                .single_line()
                .font(TextStyle::new(13., 420.))
                .padding(4.)
                .h(26.)
                .on_edit(|s: &mut State| &mut s.settings_query),
        );
    let entry = |i: usize, h: f32, body: El| {
        button(
            body.w_full().h(h).px(9.).gap(10.),
            format!("settings-page-{}", id_of(i)),
            SECTIONS[i],
            !finding && s.section == i,
        )
        .on_press(move |s: &mut State| s.section(i))
    };
    let (tone, state) = pages::health(s);
    let mut out = col()
        .w(232.)
        .shrink_by(0.)
        .h_full()
        .px(8.)
        .child(el().h(48.).shrink_by(0.))
        .child(search)
        .child(el().h(10.))
        .child(entry(
            section::STATUS,
            46.,
            line()
                .child(settings_icons::tile(section::STATUS, 30.))
                .child(
                    col()
                        .gap(2.)
                        .child(label("capcomd", 13.5, 560., WHITE))
                        .child(
                            line()
                                .gap(6.)
                                .child(dot(if tone == Tone::Good { GREEN } else { AMBER }))
                                .child(label(state, 12., 420., MUTED)),
                        ),
                ),
        ))
        .child(el().h(10.));
    for (i, name) in SECTIONS.iter().enumerate().take(section::ABOUT + 1) {
        if matches!(i, section::THREADS | section::MAC | section::ABOUT) {
            out = out.child(el().h(12.))
        }
        let mut body = line()
            .child(settings_icons::tile(i, 22.))
            .child(label(*name, 13.5, 420., WHITE).grow(1.));
        let look = needs_you(s, i);
        if look {
            body = body.child(dot(AMBER))
        }
        let mut e = entry(i, 32., body);
        if look {
            e = e.a11y_value("Needs you")
        }
        out = out.child(e.key(format!("settings-page-{}", id_of(i))))
    }
    out
}
pub(super) fn head(big: &str, tone: Tone, small: &str, press: Option<Press>) -> El {
    let mut out = col()
        .w_full()
        .items_center()
        .pt(14.)
        .gap(6.)
        .child(settings_icons::tile(section::STATUS, 64.))
        .child(el().h(4.))
        .child(label(big, 18., 600., WHITE).key("settings-head"))
        .child(
            line()
                .gap(7.)
                .child(dot(if tone == Tone::Good { GREEN } else { AMBER }))
                .child(label(small, 13., 420., MUTED)),
        );
    if let Some(p) = press {
        let run = p.run.clone();
        out = out.child(el().h(4.)).child(
            control(&p.name, p.id.clone(), &p.name, true, WHITE)
                .on_press(move |s: &mut State, tx: &mut Tx| run(s, tx)),
        )
    }
    out
}
fn about() -> El {
    let link = |id: &str, name: &str, at: &str| {
        control(name, id.into(), name, false, WHITE)
            .href(format!("https://github.com/MarvinAmador7/capcomd{at}"))
    };
    col()
        .w_full()
        .items_center()
        .pt(96.)
        .gap(6.)
        .child(super::mark(&BOT, 7.))
        .child(el().h(8.))
        .child(label("capcomd", 22., 600., WHITE))
        .child(label(
            format!("Version {}", pages::VERSION),
            13.,
            420.,
            MUTED,
        ))
        .child(
            line()
                .pt(12.)
                .child(link("about-news", "What’s New", "/releases"))
                .child(link("about-github", "GitHub", ""))
                .child(link("about-report", "Report a Problem", "/issues/new"))
                .child(
                    control("Introduction", "guide".into(), "Introduction", false, WHITE).on_press(
                        |s: &mut State| {
                            s.go(Page::Welcome);
                            if client::arg("-capcomd.backdrop").is_none() {
                                show_main(s)
                            }
                        },
                    ),
                ),
        )
        .child(el().h(8.))
        .child(label("MIT License", 12.5, 420., DIM))
}

/// The open setting's choices, over the page.
fn menu(s: &State, cx: &Cx<State>, groups: &[Group]) -> Option<El> {
    let open = s.setting_menu.as_deref()?;
    let row = groups.iter().flat_map(|g| &g.rows).find(|r| r.id == open)?;
    let Kind::Choice(opts) = &row.kind else {
        return None;
    };
    let wide = opts.iter().map(|o| o.name.chars().count()).max()? as f32 * 7.6 + 48.;
    // A long list of models scrolls.
    let tall = (opts.len() as f32 * 30.).min(360.);
    let list = col()
        .key("setting-options")
        .w_full()
        .h(tall)
        .shrink()
        .min_h(0.)
        .scroll(rune::ScrollSpec::default())
        .children(opts.iter().map(|o| {
            let run = o.run.clone();
            button(
                line()
                    .w_full()
                    .h(30.)
                    .px(8.)
                    .gap(7.)
                    .child(row_mark(o.on))
                    .child(label(&o.name, 13., 430., WHITE)),
                format!("{open}-{}", o.id),
                o.name.clone(),
                false,
            )
            .role("menuitemradio")
            .checked(o.on)
            .on_press(move |s: &mut State, tx: &mut Tx| {
                s.setting_menu = None;
                run(s, tx)
            })
        }));
    Some(
        dropdown(
            cx,
            "settings-menu",
            open,
            wide.clamp(130., 320.),
            true,
            false,
            tall + 12.,
        )
        .role("menu")
        .label(row.label.clone())
        .modal(true, |s: &mut State| s.setting_menu = None)
        .child(list),
    )
}
fn row_mark(on: bool) -> El {
    icon(&CHECK, 13.)
        .color(ink(WHITE))
        .opacity(if on { 1. } else { 0. })
}

pub fn settings_window(s: &State, cx: &mut Cx<State>) -> El {
    settings(s, cx)
}
pub(super) fn settings(s: &State, cx: &Cx<State>) -> El {
    let accent = cx.accent();
    let finding = !s.settings_query.text.trim().is_empty();
    let toolbar = line()
        .w_full()
        .h(46.)
        .shrink_by(0.)
        .px(12.)
        .gap(8.)
        .child(
            tool("back", "Back", &LEFT, false, |s| s.navigate_settings(true))
                .disabled(s.sections.is_empty())
                .opacity(if s.sections.is_empty() { 0.35 } else { 1. }),
        )
        .child(
            label(
                if finding {
                    "Search"
                } else {
                    SECTIONS[s.section]
                },
                15.,
                600.,
                WHITE,
            )
            .key("settings-title"),
        )
        .window_drag();
    let mut page = col().w_full().max_w(620.).gap(20.);
    if !s.error.is_empty() {
        page = page.child(card([line()
            .w_full()
            .min_h(44.)
            .px(14.)
            .py(8.)
            .gap(12.)
            .child(words_of(&s.error, 13., AMBER).grow(1.).shrink().min_w(0.))
            .child(
                control(
                    "Dismiss",
                    "dismiss-settings".into(),
                    "Dismiss",
                    false,
                    WHITE,
                )
                .on_press(|s: &mut State| s.error.clear()),
            )]))
    }
    let groups = if finding {
        vec![]
    } else {
        groups_of(s, s.section)
    };
    page = if finding {
        page.child(found(s))
    } else if s.section == section::ABOUT {
        page.child(about())
    } else {
        if s.section == section::STATUS {
            page = page.child(pages::hero(s))
        }
        page.child(sections(s, &groups, accent))
    };
    let root = row()
        .w_full()
        .h_full()
        .fill(ink(GROUND))
        .child(side(s))
        .child(
            col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .h_full()
                .py(6.)
                .pr(6.)
                .child(
                    col()
                        .w_full()
                        .grow(1.)
                        .shrink()
                        .min_h(0.)
                        .radius(11.)
                        .clip_rounded(11.)
                        .fill(ink(PAGE))
                        .border(0.5, veil(0.08))
                        .child(toolbar)
                        .child(
                            col()
                                .key("settings-content")
                                .role("group")
                                .label(SECTIONS[s.section])
                                .w_full()
                                .grow(1.)
                                .shrink()
                                .min_h(0.)
                                .child(
                                    // Another page starts at its top.
                                    scroll(&format!("settings-scroll-{}-{finding}", s.section))
                                        .w_full()
                                        .items_center()
                                        .px(28.)
                                        .gap(0.)
                                        .child(el().h(4.).shrink_by(0.))
                                        .child(page)
                                        .child(el().h(28.).shrink_by(0.)),
                                ),
                        ),
                ),
        );
    let root = el().w_full().h_full().child(root);
    match menu(s, cx, &groups) {
        Some(m) => root.child(m),
        None => root,
    }
}
