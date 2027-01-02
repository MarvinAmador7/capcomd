#[cfg(test)]
pub(crate) use preferences::groups as settings_on;
pub use preferences::{settings_enter, settings_escape, settings_window};
mod preferences;
mod settings_icons;
mod thread_content;
use preferences::*;
mod onboarding;
use onboarding::*;
mod chat;
mod composer;
mod conversation;
mod crew;
mod message;
mod place;
mod project;
use composer::*;
pub use project::ProjectMenu;
mod sidebar;
mod threads;
#[cfg(test)]
pub(crate) use agents::{asks, doing};
#[cfg(test)]
pub(crate) use folders::look as folder_look;
pub(crate) use folders::{name as folder_name, of as folder_of};
pub(crate) use sidebar::WIDTH as SIDEBAR_WIDTH;
mod workspace;
use super::*;
use rune::{Color, Cx, El, Icon, TextStyle, col, el, icon, row, text};
use rune::{ScrollSpec, TextEdit, text_input};
use serde_json::Value;
use workspace::*;

const WHITE: u32 = 0xf4f4f6;
/// Text beside the main text: at least 7:1 on a page. `the_greys_stay_readable` checks these.
const MUTED: u32 = 0xc2c2ca;
const AMBER: u32 = 0xffbd75;
const GREEN: u32 = 0x69dbad;
const ACCENT: u32 = 0xa9baff;
const GROUND: u32 = 0x0e0e10;

macro_rules! glyph {
    ($name:ident, $path:literal) => {
        pub(crate) static $name: Icon = Icon {
            name: stringify!($name),
            view: 24.0,
            body: concat!(r#"<path stroke="currentColor" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d=""#, $path, r#""/>"#),
        };
    };
}
mod agents;
pub(crate) mod artifact;
mod attach;
mod beside;
mod branch_menu;
pub(crate) mod face;
mod folders;
mod hire;
mod lead_menu;
pub(crate) mod library;
mod limits;
mod profile;
mod reader;
pub(crate) mod result;
pub(crate) mod search;
pub(crate) mod share;
pub(crate) mod skills;
pub(crate) mod soul;
mod tag_menu;
pub use branch_menu::BranchMenu;
pub use lead_menu::LeadMenu;
pub use reader::Reader;
#[cfg(test)]
pub(crate) use result::proof;
pub use result::{Pin, Review};
pub use skills::SkillMenu;
#[cfg(any(test, debug_assertions))]
pub use skills::changed as skill_changed;
pub use tag_menu::TagMenu;
pub use tag_menu::changed as tag_changed;
mod marks;
pub(crate) mod model_menu;
mod overview;
mod steps;
pub(crate) mod tasks;
pub(crate) mod vault;
pub(crate) mod viewer;
pub(crate) use steps::{millis, now};
/// Shown as a verdict, not as words.
pub(crate) fn is_verdict(v: &serde_json::Value) -> bool {
    steps::verdict_in(v).is_some()
}
glyph!(SPLIT_RIGHT, "M3 4H21V20H3ZM12 4V20");
glyph!(SPLIT_DOWN, "M3 4H21V20H3ZM3 12H21");
glyph!(EXPAND, "M4 10V4H10M14 4H20V10M20 14V20H14M10 20H4V14");
glyph!(COLLAPSE, "M10 4V10H4M14 4V10H20M20 14H14V20M10 20V14H4");
glyph!(CLOSE, "M6 6L18 18M18 6L6 18");
glyph!(HOME, "M3 10 12 3 21 10V21H15V14H9V21H3Z");
glyph!(SEARCH, "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6");
glyph!(
    TEAM,
    "M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 21v-2q0-4 7-4t7 4v2M17 5q6 3 0 6M18 15q4 1 4 6"
);
glyph!(INBOX, "M3 13 6 4H18L21 13V20H3ZM3 13H8L10 16H14L16 13H21");
glyph!(HISTORY, "M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v5l3 2");
glyph!(
    GEAR,
    "M4 6h4m4 0h8M4 18h8m4 0h4M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M16 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0"
);
/// A soft squircle with a short, blunt bar floating inside it.
static SIDEBAR: Icon = Icon {
    name: "SIDEBAR",
    view: 24.0,
    body: r#"<path stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 3.5C18.7 3.5 21 5.6 21 12S18.7 20.5 12 20.5 3 18.4 3 12 5.3 3.5 12 3.5Z"/><path stroke="currentColor" fill="none" stroke-width="2.6" stroke-linecap="round" d="M8.4 9.2V14.8"/>"#,
};
/// The same, mirrored, for the project pane.
static PROJECT_PANE: Icon = Icon {
    name: "PROJECT_PANE",
    view: 24.0,
    body: r#"<path stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 3.5C18.7 3.5 21 5.6 21 12S18.7 20.5 12 20.5 3 18.4 3 12 5.3 3.5 12 3.5Z"/><path stroke="currentColor" fill="none" stroke-width="2.6" stroke-linecap="round" d="M15.6 9.2V14.8"/>"#,
};
glyph!(PLUS, "M12 4V20M4 12H20");
glyph!(LEFT, "M15 6 9 12 15 18");
glyph!(RIGHT, "M9 6 15 12 9 18");
glyph!(DOWN, "M6 9 12 15 18 9");
static MORE: Icon = Icon {
    name: "more",
    view: 24.,
    body: r#"<path fill="currentColor" stroke="none" d="M3.4 12a1.6 1.6 0 1 1 3.2 0a1.6 1.6 0 1 1-3.2 0M10.4 12a1.6 1.6 0 1 1 3.2 0a1.6 1.6 0 1 1-3.2 0M17.4 12a1.6 1.6 0 1 1 3.2 0a1.6 1.6 0 1 1-3.2 0"/>"#,
};
glyph!(BOARD, "M3 4H21V20H3ZM9 4V20M15 4V20");

fn label(value: impl Into<String>, size: f32, weight: f32, color: u32) -> El {
    text(value.into())
        .font(TextStyle::new(size, weight))
        .color(Color::srgb(color))
        .truncate()
}

/// Is anyone of these at work?
pub(crate) fn busy_crew(crew: &[Value]) -> bool {
    crew.iter()
        .any(|a| matches!(field(a, "status"), "running" | "pending"))
}
fn dot(color: u32) -> El {
    el().size(7., 7.).radius(4.).fill(Color::srgb(color))
}

fn button(body: El, key: impl Into<String>, name: impl Into<String>, selected: bool) -> El {
    let body = body
        .key(key.into())
        .role("button")
        .label(name.into())
        .focusable(true)
        .radius(8.)
        .hover_fill(veil(0.06))
        .press_fill(veil(0.12));
    if selected {
        body.fill(veil(0.10))
    } else {
        body
    }
}
fn mark(rows: &[&str], cell: f32) -> El {
    let mut mark = el().size(cell * 16., cell * 12.);
    for (y, line) in rows.iter().take(12).enumerate() {
        for (x, c) in line.chars().take(16).enumerate() {
            let tint = match c {
                'A' | 'E' | 'M' => 0x98f4d0,
                'B' => 0x91a8ff,
                'b' | 'G' => 0x6378cc,
                'H' => 0xc9d4ff,
                'K' => 0xffad8f,
                'V' => 0x1e2334,
                _ => continue,
            };
            mark = mark.child(
                el().size(cell, cell)
                    .fill(Color::srgb(tint))
                    .absolute(cell * x as f32, cell * y as f32),
            );
        }
    }
    mark
}

pub const BOT: [&str; 12] = [
    ".......AA.......",
    ".......bb.......",
    ".....BBBBBB.....",
    "...BBHHBBBBBB...",
    "..BHHBBBBBBBBB..",
    "..BVVVVVVVVVVB..",
    ".GBVEVVVVVVEVBG.",
    ".GBVEVVVVVVEVBG.",
    ".GBKVVMVVMVVKBG.",
    "..BVVVVMMVVVVB..",
    "..bBBBBBBBBBBb..",
    "...bbbbbbbbbb...",
];
const PANEL: u32 = 0x151518;
const CARD: u32 = 0x1b1b1f;
const LINE: u32 = 0x313137;
/// Hints, notes and placeholders: at least 4.5:1 on a page.
const DIM: u32 = 0xa3a3ab;
glyph!(SEND, "M12 20V4M5 11l7-7 7 7");
glyph!(
    BRANCH,
    "M6 3v12m0 0a3 3 0 1 0 0.1 0M18 3a3 3 0 1 0 0.1 0M18 9q0 6-12 6"
);
fn ink(c: u32) -> Color {
    Color::srgb(c)
}
/// A light film over whatever is behind it: the window material or a solid ground.
pub(crate) fn veil(alpha: f32) -> Color {
    ink(0xffffff).alpha(alpha)
}
/// The window's own surface: the desktop, blurred and darkened. Solid when the
/// person asks macOS to reduce transparency.
fn surface(el: El, cx: &Cx<State>) -> El {
    if cx.system_reduced_transparency() {
        return el.fill(ink(GROUND));
    }
    let dark = cx.system_dark();
    // On macOS the native material replaces this fill, so the tint is a layer of its own.
    // The fill stands in for the material wherever it can't be drawn, headless renders included.
    el.fill(ink(if dark { 0x464645 } else { 0xe6e6e6 }))
        .system_material_with(
            rune::SystemMaterial::Popover,
            rune::MaterialParams::new()
                .macos_material(rune::MacVisualEffectMaterial::UnderWindowBackground),
        )
        .child(
            rune::el()
                .absolute(0., 0.)
                .w_full()
                .h_full()
                .fill(ink(0x0b0b0c).alpha(if dark { 0.55 } else { 0.86 })),
        )
}
/// The raised, inset area that holds the current page.
fn plate() -> El {
    col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .min_h(0.)
        .radius(12.)
        .continuous_corners()
        .clip_rounded(12.)
        .fill(veil(0.055))
        .border(0.5, veil(0.13))
}
/// A small raised tile that frames an avatar or a glyph.
fn tile(size: f32, child: El) -> El {
    row()
        .size(size, size)
        .center()
        .radius(6.)
        .fill(veil(0.05))
        .border(0.5, veil(0.16))
        .child(child)
}
fn space() -> El {
    el().grow(1.)
}
fn line() -> El {
    row().items_center().gap(8.)
}
fn stack() -> El {
    col().w_full().gap(10.)
}
fn scroll(id: &str) -> El {
    stack()
        .key(id.to_owned())
        .grow(1.)
        .shrink()
        .min_h(0.)
        .scroll(ScrollSpec::default())
}
fn body(t: impl Into<String>) -> El {
    text(t.into())
        .w_full()
        .font(TextStyle::new(14., 420.))
        .color(ink(WHITE))
        .wrap()
        .selectable(true)
}
fn sub(t: impl Into<String>) -> El {
    label(t, 12., 500., MUTED)
}
fn group() -> El {
    stack()
        .radius(12.)
        .fill(veil(0.045))
        .border(0.5, veil(0.12))
        .padding(14.)
}
fn heading(t: &str) -> El {
    label(t, 16., 620., WHITE)
}
fn tool(key: &str, name: &str, i: &'static Icon, on: bool, f: impl Fn(&mut State) + 'static) -> El {
    button(
        row()
            .size(30., 30.)
            .center()
            .child(icon(i, 17.).color(ink(if on { ACCENT } else { MUTED }))),
        key,
        name,
        on,
    )
    .help(name.to_owned())
    .on_press(f)
}
fn chip(key: &str, name: &str, on: bool, f: impl Fn(&mut State) + 'static) -> El {
    button(
        line()
            .h(29.)
            .px(9.)
            .child(label(name, 12.5, 540., if on { ACCENT } else { WHITE })),
        key,
        name,
        on,
    )
    .on_press(f)
}
fn send(key: &str, name: &str, ready: bool, f: impl Fn(&mut State) + 'static) -> El {
    let b = row()
        .size(32., 32.)
        .center()
        .radius(16.)
        .fill(if ready { ink(WHITE) } else { veil(0.10) })
        .child(icon(&SEND, 17.).color(ink(if ready { GROUND } else { MUTED })));
    if ready {
        button(b, key, name, false)
            .hover_fill(ink(ACCENT))
            .radius(16.)
            .on_press(f)
    } else {
        b.role("button").label(name.to_owned()).disabled(true)
    }
}
fn input(m: &TextEdit, key: &str, hint: &str) -> El {
    prose(m, key, hint).grow(1.).shrink().min_w(0.).h(32.)
}
/// A text field with no height of its own, for `area`.
fn prose(m: &TextEdit, key: &str, hint: &str) -> El {
    text_input(m, TextStyle::new(14., 430.))
        .key(key.to_string())
        .label(hint.to_string())
        .placeholder(hint, ink(DIM))
        .color(ink(WHITE))
        .padding(6.)
}
/// A text field for long text: at least `height` tall, growing with every wrapped line up to
/// `lines`, then scrolling inside with the caret in view. Key it and attach handlers first.
fn area(field: El, height: f32, lines: usize) -> El {
    rune::auto_grow(field.w_full().min_h(height), 1, lines).min_h(height)
}
fn search(s: &State, hint: &str) -> El {
    line()
        .w_full()
        .fill(veil(0.055))
        .border(0.5, veil(0.10))
        .radius(9.)
        .px(10.)
        .child(icon(&SEARCH, 16.).color(ink(DIM)))
        .child(
            input(&s.query, "query", hint)
                .single_line()
                .on_edit(|s: &mut State| &mut s.query),
        )
}
fn matches(s: &State, v: &Value) -> bool {
    let q = s.query.text.trim().to_lowercase();
    q.is_empty()
        || [
            "id",
            "goal",
            "title",
            "profile",
            "name",
            "description",
            "repo",
            "task",
        ]
        .iter()
        .any(|k| field(v, k).to_lowercase().contains(&q))
}
fn run_card(s: &State, r: &Value, prefix: &str) -> El {
    let id = field(r, "id").to_string();
    let asks = s.approvals.get(&id).is_some_and(|a| !a.is_empty());
    let name = title(r);
    let status = if asks { "Needs you" } else { field(r, "state") };
    let tint = if asks {
        AMBER
    } else if status == "running" {
        GREEN
    } else {
        MUTED
    };
    let key = format!("{prefix}-{id}");
    let panel = prefix == "tray";
    let history = prefix == "result" && s.page == Page::History;
    let card = button(
        line()
            .w_full()
            .h(48.)
            .px(14.)
            .radius(11.)
            .border(0.5, if asks { ink(AMBER) } else { veil(0.12) })
            .child(crate::avatar::bot(r))
            .child(label(name, 13., 600., WHITE).grow(1.).shrink())
            .child(sub(if prefix == "result" { &id } else { "" }))
            .child(dot(tint))
            .child(label(status, 12., 500., tint))
            .child(icon(&RIGHT, 14.).color(ink(DIM))),
        key,
        if prefix == "result" {
            format!("{name}, {id}")
        } else {
            name.to_owned()
        },
        false,
    )
    .grow(1.)
    .shrink()
    .min_w(0.)
    .on_press(move |s: &mut State| {
        s.open(id.clone());
        if panel {
            show_main(s)
        }
        if history {
            s.go(Page::Detail("board"))
        }
    });
    let id = field(r, "id").to_string();
    line()
        .w_full()
        .role("group")
        .label(name.to_string())
        .child(card)
        .child(tool(
            &format!("board-{id}"),
            "Run board",
            &BOARD,
            false,
            move |s| {
                s.open(id.clone());
                s.go(Page::Detail("board"));
                if panel {
                    show_main(s)
                }
            },
        ))
}
fn tabs(s: &State) -> El {
    let mut rail = line()
        .key("project-tabs")
        .grow(1.)
        .shrink()
        .min_w(0.)
        .scroll_x();
    for r in s.runs.iter().filter(|r| r["archived"] != true) {
        let id = field(r, "id").to_owned();
        let selected = s.run == id && s.page == Page::Run;
        // The project's tab is its conversation; only its helpers get tabs of their own.
        let lead = s.lead(&id);
        let (shown, name) = (if lead.is_null() { r } else { lead }, s.project(r));
        let mut project = line().h(34.).px(9.).child(face(s, shown, 1.5));
        if lead["status"] == "running" {
            project = project.child(dot(GREEN))
        }
        project = project.child(label(name, 12.5, 560., WHITE).max_w(150.).shrink());
        if s.approvals.get(&id).is_some_and(|v| !v.is_empty()) {
            project = project.child(dot(AMBER))
        }
        rail = rail.child({
            let (lead, rename) = (field(lead, "id").to_owned(), field(lead, "id").to_owned());
            button(
                project,
                format!("project-{id}"),
                name,
                selected && (lead.is_empty() || s.agent == lead),
            )
            .help(name.to_owned())
            .on_double_press(move |s: &mut State| {
                if !rename.is_empty() {
                    s.edit_title(rename.clone())
                }
            })
            .on_press(move |s: &mut State, tx: &mut Tx| {
                s.attend(&id, &lead);
                if !lead.is_empty() {
                    tx.scroll_into_view(format!("pane-{lead}"))
                }
            })
        });
        if selected {
            for a in s.agents.iter().filter(|a| a["id"] != lead["id"]) {
                let aid = field(a, "id").to_owned();
                let rename = aid.clone();
                let split = aid.clone();
                let mut item = line().px(9.).h(28.);
                item = item
                    .child(face(s, a, 1.5))
                    .child(dot(if a["status"] == "running" { GREEN } else { DIM }))
                    .child(label(who(a), 12.5, 520., MUTED).max_w(150.).shrink());
                rail = rail.child(
                    button(item, format!("tab-{aid}"), who(a), aid == s.agent)
                        .on_double_press(move |s: &mut State| s.edit_title(rename.clone()))
                        .on_press(move |s: &mut State, tx: &mut Tx| {
                            s.select_agent(aid.clone());
                            tx.scroll_into_view(format!("pane-{aid}"))
                        })
                        .on_press_with(
                            rune::Mods {
                                cmd: true,
                                ..Default::default()
                            },
                            move |s: &mut State| s.beside(split.clone()),
                        ),
                );
            }
        }
    }
    rail
}
/// One weight for everything that moves when the sidebar opens or closes or a pane goes full
/// screen, so the page's edge and what is beside it travel together, as if one pushed the other.
const PUSH: rune::Spring = rune::Spring::new(0.3, 0.06);
/// Slides in from `(x, y)` and back out, solid the whole way.
fn pushed(x: f32, y: f32) -> rune::Transition {
    rune::Transition::offset(x, y)
        .springs(rune::SpringPair::new(PUSH, PUSH))
        .fade_last(0.01)
}
/// The sidebar's button stays where it is while everything around it moves.
fn sidebar_toggle(s: &State) -> El {
    tool(
        "sidebar",
        "Toggle sidebar",
        &SIDEBAR,
        false,
        State::toggle_sidebar,
    )
    .checked(s.sidebar())
    .radius(10.)
    .continuous_corners()
}
fn search_tool(s: &State) -> El {
    tool("search", "Search", &SEARCH, s.search.open, |_| {}).on_press(search::toggle)
}
fn zoom_tool(s: &State, id: &str) -> El {
    let on = s.expanded_pane();
    let key = id.to_owned();
    tool(
        &format!("zoom-{id}"),
        if on { "Collapse pane" } else { "Expand pane" },
        if on { &COLLAPSE } else { &EXPAND },
        false,
        move |s| s.zoom(key.clone()),
    )
}
/// What acts on the whole thread: its menu, and its pane when there is work to show.
fn thread_tools(s: &State) -> El {
    let mut out = line().gap(2.).child(
        tool("thread-menu", "More", &MORE, false, |s| {
            s.thread_menu = !s.thread_menu
        })
        .expanded(s.thread_menu),
    );
    if s.has_pane() {
        out = out.child(overview_toggle(s))
    }
    out
}
/// The sidebar's button, mirrored: the project pane sits on the other side.
fn overview_toggle(s: &State) -> El {
    let on = s.peek || s.docked();
    button(
        row()
            .size(30., 30.)
            .center()
            .child(icon(&PROJECT_PANE, 17.).color(ink(MUTED))),
        "overview",
        "Toggle project pane",
        false,
    )
    .help("Project pane  ⌘I")
    .checked(on)
    .radius(10.)
    .continuous_corners()
    .on_press(State::toggle_overview)
}
/// What acts on the panes, at the trailing edge of either header.
fn page_tools(s: &State, toggle: bool) -> El {
    let mut bar = line().gap(2.);
    if !s.online {
        bar = bar.child(chip("offline", "Offline", true, |s| s.go(Page::Setup)))
    }
    if s.page != Page::Run {
        return bar;
    }
    let full = s.expanded_pane();
    if full {
        // The sidebar that carries it is out of the window.
        bar = bar.child(tool("agents", "Agents", &TEAM, false, |s| s.go(Page::Team)))
    }
    for (key, name, hint, i, down) in [
        (
            "split-right",
            "Split right",
            "Split right  ⌘D",
            &SPLIT_RIGHT,
            false,
        ),
        (
            "split-down",
            "Split down",
            "Split down  ⇧⌘D",
            &SPLIT_DOWN,
            true,
        ),
    ] {
        if full {
            break;
        }
        bar = bar.child(
            tool(key, name, i, false, |_| {})
                .help(hint)
                .disabled(!s.can_split(down))
                .on_press(move |s: &mut State, tx: &mut Tx| s.split_into(down, tx)),
        )
    }
    bar = bar.child(zoom_tool(s, s.focus()));
    if toggle {
        bar = bar.child(thread_tools(s))
    }
    bar
}
/// Where the focused pane is: its folder, its thread, and the helper in it.
fn title_line(s: &State, narrow: bool) -> Vec<El> {
    let r = find(&s.runs, &s.run);
    let (lead, name) = (s.lead(&s.run), s.project(r));
    // The folder first; a narrow window keeps its mark and leaves out its name.
    let mut out = vec![
        folders::badge(folders::of(r), 22.)
            .a11y_hidden()
            .help(folders::of(r).to_owned()),
    ];
    if !narrow {
        out.push(label(folders::of(r), 13., 600., MUTED).max_w(180.).shrink());
        out.push(label("/", 13., 450., DIM))
    }
    if s.panes.tabs.contains_key(s.focus()) {
        out.push(label("New thread", 13., 600., WHITE).shrink());
        out.push(space());
        return out;
    }
    let rename = s.agent.clone();
    let crumb = |on: bool| {
        label(name, 13., 600., if on { WHITE } else { MUTED })
            .shrink()
            .min_w(if name.chars().count() > 6 { 48. } else { 0. })
            .max_w(if narrow { 160. } else { 320. })
    };
    // The project's own conversation needs no second name; a helper's leads back to it.
    if s.agent.is_empty() || lead["id"] == s.agent.as_str() {
        out.push(crumb(true).on_double_press(move |s: &mut State| {
            if !rename.is_empty() {
                s.edit_title(rename.clone())
            }
        }))
    } else {
        let back = field(lead, "id").to_owned();
        out.push(if back.is_empty() {
            crumb(true)
        } else {
            button(
                line().h(28.).px(4.).child(crumb(false)),
                "crumb-project",
                format!("Back to {name}"),
                false,
            )
            .on_press(move |s: &mut State| s.select_agent(back.clone()))
        });
        out.push(label("/", 13., 450., DIM));
        out.push(
            label(who(find(&s.agents, &s.agent)), 13., 600., WHITE)
                .shrink()
                .min_w(0.),
        )
    }
    // Only what isn't plain from the conversation itself.
    let status = field(find(&s.agents, &s.agent), "status");
    if matches!(status, "paused" | "failed" | "cancelled") {
        out.push(label(conversation::state(status), 12., 520., AMBER))
    }
    out.push(space());
    out
}
/// The header without a fixed sidebar: tabs and every destination in one row.
fn toolbar(s: &State, top: bool) -> El {
    let bar = row()
        .key("toolbar")
        .transition(pushed(0., -52.))
        .w_full()
        .h(52.)
        .items_center()
        .gap(4.)
        .window_drag()
        .child(el().w(114.))
        .child(if top { tabs(s) } else { space() })
        .child(page_tools(s, true));
    bar.child(tool(
        "home",
        "Home",
        &HOME,
        s.page == Page::Home,
        State::toggle_home,
    ))
    .child(tool("team", "Agents", &TEAM, s.page == Page::Team, |s| {
        s.go(Page::Team)
    }))
    .children((s.count() > 0).then(|| label(s.count().to_string(), 12., 600., AMBER)))
    .child(tool(
        "artifacts",
        "Artifacts",
        &library::SHELVES,
        s.page == Page::Artifacts,
        |s| s.go(Page::Artifacts),
    ))
    .child(tool(
        "history",
        "Run history",
        &HISTORY,
        s.page == Page::History,
        |s| s.go(Page::History),
    ))
    .child(tool(
        "settings",
        "Settings",
        &GEAR,
        s.page == Page::Settings,
        |s| s.go(Page::Settings),
    ))
    .child(search_tool(s))
    .child(tool("new", "New thread", &PLUS, false, State::home))
    .child(el().w(10.))
}
/// The header inside the page area beside a fixed sidebar: where you are, then
/// what you can do there.
fn crumbs(s: &State, narrow: bool) -> El {
    let mut bar = line()
        .key("crumbs")
        .transition(pushed(0., -41.))
        .w_full()
        .h(if s.expanded_pane() { 52. } else { 41. })
        .px(8.)
        .gap(8.)
        .window_drag();
    // The window buttons sit over this header when no sidebar is on the left.
    if s.expanded_pane() || s.prefs.layout == Layout::Right {
        bar = bar.pl(114.)
    }
    if s.page == Page::Run {
        bar = bar.children(title_line(s, narrow))
    } else {
        // Agents and Artifacts are about every project.
        let every = matches!(s.page, Page::Team | Page::Artifacts);
        let name = Some(s.folder()).filter(|n| !n.is_empty() && !every);
        let here = if s.page == Page::Home {
            "New thread"
        } else {
            ""
        };
        if let Some(name) = name {
            bar = bar
                .child(folders::badge(name, 22.))
                .child(label(name, 13., 600., WHITE).shrink());
            if !here.is_empty() {
                bar = bar.child(label("/", 13., 450., DIM))
            }
        }
        bar = bar
            .child(label(here, 13., 450., MUTED).px(if name.is_none() { 4. } else { 0. }))
            .child(space())
    }
    bar.child(page_tools(s, !s.docked() && !s.expanded_pane()))
}
/// The pages with a goal box, whose menus open over them.
fn goal_page(s: &State) -> bool {
    matches!(s.page, Page::Home | Page::Member)
}
/// An agent's face, showing what it is up to.
fn face(s: &State, a: &Value, cell: f32) -> El {
    crate::avatar::feeling(a, cell, crate::mood::of(s, a))
}
pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    // Settings is a window of its own; a scene draws it as one.
    #[cfg(feature = "scenes")]
    if s.page == Page::Settings {
        return settings(s, cx);
    }
    if s.page == Page::Run
        && let Some(at) = [conversation::next_tick(s), tasks::next_tick(s)]
            .into_iter()
            .flatten()
            .min()
    {
        cx.wake_at_unix(at)
    }
    // So do the way back from the archive, and the tick on what was copied.
    let shelf = s.shelved.as_ref().map(|v| v.2);
    let copied = s.copied.as_ref().map(|v| v.1);
    for at in shelf.into_iter().chain(copied) {
        if at > steps::now() {
            cx.wake_at_unix(at + 1)
        }
    }
    // A cheer ends on its own.
    if let Some(at) = s.cheers.values().filter(|at| **at > steps::now()).min() {
        cx.wake_at_unix(*at + 1)
    }
    let mut desk = desktop(s, cx);
    if let Some(v) = &s.leaving {
        desk = desk.child(viewer::leaving(s, v, cx))
    }
    if let Some(v) = &s.viewer {
        desk.children(viewer::overlay(s, v, cx))
    } else if s.search.open {
        desk.child(search::overlay(s))
    } else if let Some(menu) = &s.model_menu {
        desk.child(model_menu::overlay(s, menu, cx))
    } else if let Some(menu) = s.branch_menu.as_ref().filter(|_| goal_page(s)) {
        desk.child(branch_menu::overlay(s, menu, cx))
    } else if let Some(menu) = s.project_menu.as_ref().filter(|_| s.page == Page::Home) {
        desk.child(project::overlay(s, menu, cx))
    } else if s.filtering && s.page == Page::Team {
        desk.child(agents::filter(s, cx))
    } else if let Some(menu) = s.lead_menu.as_ref().filter(|m| match &m.tab {
        Some(tab) => s.page == Page::Run && s.panes.tabs.contains_key(tab),
        None => s.page == Page::Home,
    }) {
        desk.child(lead_menu::overlay(s, menu, cx))
    } else if s.artifacts.library.picking && s.page == Page::Artifacts {
        desk.child(library::filter(s, cx))
    } else if let Some(menu) = library::menu(s, cx).filter(|_| s.page == Page::Artifacts) {
        desk.child(menu)
    } else if let Some(menu) = artifact::menu(s, cx) {
        desk.child(menu)
    } else if let Some((run, agent)) = &s.row_menu {
        desk.child(threads::menu(s, cx, run, agent))
    } else if s.thread_menu && s.page == Page::Run {
        desk.child(overview::menu(s, cx))
    } else if s.local_menu && goal_page(s) {
        desk.child(place::menu(s, cx))
    } else if let Some(card) = soul::card(s, cx).filter(|_| s.page == Page::Run) {
        desk.child(card)
    } else if let Some(menu) = skills::overlay(s, cx) {
        desk.child(
            el().key("skill-shade")
                .absolute(0., 0.)
                .w_full()
                .h(skills::over(s, cx))
                .on_press(|s: &mut State| s.skill_menu = None),
        )
        .child(menu)
    } else if let Some(menu) = tag_menu::overlay(s, cx) {
        desk.child(menu)
    } else {
        desk
    }
}
fn desktop(s: &State, cx: &mut Cx<State>) -> El {
    let accent = if cx.window_focused() {
        cx.accent()
    } else {
        ink(DIM)
    };
    let root = || {
        surface(
            col()
                .key("main")
                .role("group")
                .label("capcomd")
                .w_full()
                .h_full()
                .motion(PUSH),
            cx,
        )
    };
    // Full screen is this same page, grown: what was around it is pushed out of the window.
    // An artifact does the same, over whatever is there.
    let stage = s.staged() && !s.guided;
    let full = s.expanded_pane() || stage && s.stage_full();
    let side = !s.guided && !full && s.sidebar();
    let visible = !s.prefs.hide_tabs || s.hover;
    let overlay_side = side && s.prefs.hide_sidebar;
    let fixed = side && !overlay_side;
    let (width, height) = cx.window_size();
    let mut desk = root();
    if s.guided {
        desk = desk.child(guide_bar(s))
    } else if !fixed && !full {
        desk = desk.child(
            toolbar(s, !side && s.prefs.layout == Layout::Above && visible).on_hover_change(
                |s: &mut State, v, _| {
                    if s.prefs.hide_tabs && !s.sidebar() && s.prefs.layout == Layout::Above {
                        s.navigation_hover(false, v)
                    }
                },
            ),
        )
    }
    let mut page = if s.guided {
        col().grow(1.).shrink().min_w(0.).h_full()
    } else if full {
        plate().radius(0.).clip_rounded(0.).border(0., veil(0.))
    } else {
        plate()
    }
    // Keyed, so that opening the sidebar moves this page instead of swapping it for a copy.
    .key("page");
    if (fixed || full) && !stage {
        page = page.child(crumbs(s, width < 980.))
    }
    if !s.error.is_empty() {
        page = page.child(
            line()
                .w_full()
                .px(14.)
                .h(38.)
                .fill(ink(0x311f1b))
                .child(
                    label(&s.error, 13., 500., AMBER)
                        .grow(1.)
                        .shrink()
                        .help(s.error.clone()),
                )
                .child(chip("dismiss", "Dismiss", false, |s| s.error.clear())),
        );
    }
    page = page.child(
        match s.page {
            Page::Home => home(s, accent),
            _ => pages(s, cx, accent),
        }
        .key("content"),
    );
    if stage && let Some(pane) = artifact::pane(s, width) {
        page = page.child(
            col()
                .key("stage")
                .absolute(0., 0.)
                .w_full()
                .h_full()
                .fill(ink(PANEL))
                .child(pane.w_full().grow(1.).min_h(0.)),
        )
    }
    let mut work = row().key("work").w_full().grow(1.).shrink().min_h(0.);
    if !s.guided && !full {
        // The plate keeps an even margin to the window; a sidebar supplies its own.
        let below = s.prefs.layout == Layout::Below && !s.prefs.hide_tabs;
        work = work
            .pt(if fixed { 6. } else { 0. })
            .pb(if below { 0. } else { 6. })
            .pl(if fixed && s.prefs.layout == Layout::Left {
                0.
            } else {
                6.
            })
            .pr(if fixed && s.prefs.layout == Layout::Right {
                0.
            } else {
                6.
            })
    }
    // The sidebar leaves level: up by what the toolbar coming in pushes this row down, less the margin it loses.
    let right = s.prefs.layout == Layout::Right;
    let mut slot = row()
        .key("rail-slot")
        .h_full()
        .child_exit(pushed(sidebar::away(s), if full { 6. } else { -46. }));
    if fixed {
        slot = slot.child(sidebar::rail(s, true))
    }
    if !right {
        work = work.child(slot);
        slot = row()
    }
    work = work.child(page);
    // The face being built takes the project pane's place: beside the page, or over it when there is no room.
    let face = face::pane(s);
    // A skill being read does the same, with more room.
    let (wide, beside) = if s.review.is_none() && s.reader.is_none() && s.artifacts.desk.is_some() {
        artifact::fits(s, width)
    } else {
        reader::fits(s, width)
    };
    let reading = if face.is_none() && !s.guided {
        let w = if full { wide.min(width - 24.) } else { wide };
        result::pane(s, w)
            .or_else(|| reader::pane(s, cx, w))
            .or_else(|| artifact::pane(s, w).filter(|_| !stage))
    } else {
        None
    };
    let building = face.is_some() || reading.is_some();
    let mut over = None;
    if let Some(pane) = face {
        if !full && s.docks(width) {
            work = work.child(
                col()
                    .key("face-dock")
                    .transition(pushed(crate::panes::OVERVIEW + 6., 0.))
                    .h_full()
                    .pl(6.)
                    .child(pane.fill(veil(0.055)).border(0.5, veil(0.13))),
            )
        } else {
            over = Some(pane)
        }
    }
    let mut read_over = None;
    if let Some(pane) = reading {
        if !full && beside {
            work = work.child(
                col()
                    .key("reader-dock")
                    .transition(pushed(wide + 6., 0.))
                    .h_full()
                    .pl(6.)
                    .child(pane.fill(veil(0.055)).border(0.5, veil(0.13))),
            )
        } else {
            read_over = Some(pane)
        }
    }
    let docked = !full && s.docked() && s.docks(width);
    if docked && !building {
        work = work.child(
            col()
                .key("overview-dock")
                .transition(pushed(crate::panes::OVERVIEW + 6., 0.))
                .h_full()
                .pl(6.)
                .child(
                    overview::pane(s, fixed)
                        .fill(veil(0.055))
                        .border(0.5, veil(0.13)),
                ),
        )
    }
    if right {
        work = work.child(slot)
    }
    if overlay_side {
        // Its menu and a name being written keep it open.
        let out = s.side_hover || s.row_menu.is_some() || s.renaming.is_some();
        let w = if out { sidebar::WIDTH } else { 6. };
        let left = if s.prefs.layout == Layout::Right {
            width - w
        } else {
            0.
        };
        let mut edge = col().w(w).h_full();
        if out {
            // It covers the page, so it can't show the page through.
            edge = edge.child(
                sidebar::rail(s, false)
                    .radius(11.)
                    .fill(ink(PANEL))
                    .border(0.5, veil(0.13))
                    .shadow(8., 24., ink(0).alpha(0.4)),
            )
        }
        work = work.child(
            edge.key("hover-sidebar")
                .absolute(left, 0.)
                .on_hover_change(|s: &mut State, v, _| s.navigation_hover(true, v)),
        );
    }
    if let Some(pane) = read_over {
        work = work
            .child(
                el().key("reader-shade")
                    .absolute(0., 0.)
                    .w_full()
                    .h_full()
                    .on_press(|s: &mut State| {
                        s.reader = None;
                        s.review = None;
                        s.close_artifact()
                    }),
            )
            .child(
                col()
                    .key("reader-over")
                    .absolute(width - 6. - wide, 0.)
                    .h_full()
                    .py(6.)
                    .transition(pushed(wide + 12., 0.))
                    .child(pane.fill(ink(PANEL)).border(0.5, veil(0.16)).shadow(
                        8.,
                        24.,
                        ink(0).alpha(0.4),
                    )),
            )
    }
    if let Some(pane) = over {
        let edge = if fixed && s.prefs.layout == Layout::Right {
            sidebar::WIDTH
        } else {
            6.
        };
        work = work
            .child(
                el().key("face-shade")
                    .absolute(0., 0.)
                    .w_full()
                    .h_full()
                    .on_press(|s: &mut State| s.face = None),
            )
            .child(
                col()
                    .key("face-over")
                    .absolute(width - edge - crate::panes::OVERVIEW, 0.)
                    .h_full()
                    .py(6.)
                    .transition(pushed(crate::panes::OVERVIEW + 12., 0.))
                    .child(pane.fill(ink(PANEL)).border(0.5, veil(0.16)).shadow(
                        8.,
                        24.,
                        ink(0).alpha(0.4),
                    )),
            )
    } else if s.peek && !docked && !full && s.page == Page::Run {
        // Out over the page in a window too narrow for both; anywhere else puts it back.
        let edge = if fixed && s.prefs.layout == Layout::Right {
            sidebar::WIDTH
        } else {
            6.
        };
        work = work
            .child(
                el().key("overview-shade")
                    .absolute(0., 0.)
                    .w_full()
                    .h_full()
                    .on_press(|s: &mut State| s.peek = false),
            )
            .child(
                col()
                    .key("overview-over")
                    .absolute(width - edge - crate::panes::OVERVIEW, 0.)
                    .h_full()
                    .py(6.)
                    .transition(pushed(crate::panes::OVERVIEW + 12., 0.))
                    .child(
                        overview::pane(s, true)
                            .fill(ink(PANEL))
                            .border(0.5, veil(0.16))
                            .shadow(8., 24., ink(0).alpha(0.4)),
                    ),
            )
    }
    desk = desk.child(work.on_layout(|s: &mut State, [_, _, w, _]| s.panes.window = w));
    if !s.guided && !full && !side && s.prefs.layout == Layout::Below {
        let h = if visible { 46. } else { 6. };
        let bar = line()
            .key("bottom-tabs")
            .w_full()
            .h(h)
            .px(12.)
            .on_hover_change(|s: &mut State, v, _| {
                if s.prefs.hide_tabs {
                    s.navigation_hover(false, v)
                }
            });
        let bar = if visible { bar.child(tabs(s)) } else { bar };
        desk = desk.child(if s.prefs.hide_tabs {
            let bar = if visible { bar.fill(ink(GROUND)) } else { bar };
            bar.absolute(0., height - h)
        } else {
            bar
        })
    }
    if !s.guided {
        desk = desk.child(sidebar_toggle(s).absolute(84., 11.5))
    }
    desk.on_layout(|s: &mut State, [_, _, w, h]| s.window = (w, h))
}

fn directory(s: &State) -> El {
    let mut list = stack()
        .role("dialog")
        .label("Runs")
        .child(search(s, "Find a run by title or ID"));
    if s.page == Page::History {
        list = list.child(
            line()
                .child(chip("recent", "Recent", !s.archived, |s| {
                    s.archived = false
                }))
                .child(chip("archived", "Archived", s.archived, |s| {
                    s.archived = true
                })),
        )
    }
    let mut found = false;
    for r in s
        .runs
        .iter()
        .filter(|v| matches(s, v) && (v["archived"] == true) == s.archived)
    {
        list = list.child(run_card(s, r, "result"));
        found = true;
    }
    if !found {
        list = list.child(sub("No matches"))
    }
    list
}
fn pages(s: &State, cx: &Cx<State>, accent: Color) -> El {
    let (name, content) = match s.page {
        Page::Home => return home(s, accent),
        Page::Run => return run(s),
        Page::Settings => return settings(s, cx),
        Page::Member => return profile::page(s, accent),
        Page::Souls => return soul::moving(s),
        Page::Rename => (
            "Rename agent",
            group()
                .child(
                    input(&s.rename, "title", "Agent title")
                        .grow(0.)
                        .w_full()
                        .single_line()
                        .on_edit(|s: &mut State| &mut s.rename)
                        .on_submit(|s: &mut State, _| s.rename_agent(false)),
                )
                .child(
                    line()
                        .child(chip("reset-title", "Use original title", false, |s| {
                            s.rename_agent(true)
                        }))
                        .child(space())
                        .child(chip("save-title", "Save", true, |s| s.rename_agent(false))),
                ),
        ),
        Page::Welcome | Page::Crew | Page::AllSet | Page::Launch => return guide(s, accent),
        Page::Folder => (
            if s.guided {
                "Pick a first project"
            } else {
                "Project folder"
            },
            folder(s, accent),
        ),
        Page::Branch => ("Goal branch", goal_branch(s)),
        Page::Setup => ("Boot capcomd", setup(s)),
        Page::History => ("Run history", directory(s)),
        Page::Team => return agents::page(s),
        Page::Artifacts => return library::page(s, cx),
        Page::Detail(k) => (
            match k {
                "board" | "decisions" => "Run board",
                _ => "Evidence",
            },
            detail(s, k),
        ),
        Page::Confirm(k) => {
            let question = match k {
                "pull-request" => "Open a pull request?",
                _ => "Keep this branch?",
            };
            (
                question,
                group().child(body(title(find(&s.runs, &s.run)))).child(
                    line()
                        .child(chip("no", "Go back", false, State::back))
                        .child(chip("yes", "Confirm", true, move |s| s.control(k))),
                ),
            )
        }
    };
    scroll("page").items_center().padding(32.).child(
        stack()
            .max_w(720.)
            .gap(24.)
            .child(
                line()
                    .child(tool("back", "Back", &LEFT, false, State::back))
                    .child(label(name, 24., 630., WHITE)),
            )
            .child(content),
    )
}

fn show_main(s: &mut State) {
    if let Some(panel) = s.panel.take() {
        panel.close()
    }
    if let Some(app) = &s.app {
        app.open()
    }
}
pub fn panel(s: &State, _: &mut Cx<State>) -> El {
    let mut content = scroll("tray-list").child(decisions(s));
    for r in s.runs.iter().filter(|v| v["archived"] != true) {
        content = content.child(run_card(s, r, "tray"))
    }
    if s.runs.iter().all(|v| v["archived"] == true) {
        content = content.child(sub("No open projects"))
    }
    stack()
        .h_full()
        .padding(14.)
        .fill(ink(PANEL))
        .child(
            line()
                .child(mark(&BOT, 1.5))
                .child(heading("capcomd"))
                .child(space())
                .child(tool("tray-open", "Open capcomd", &HOME, false, show_main))
                .child(tool("tray-new", "New thread", &PLUS, false, |s| {
                    s.home();
                    show_main(s)
                })),
        )
        .child(content)
        .child(
            line()
                .child(dot(if s.online { GREEN } else { AMBER }))
                .child(sub(if s.online { "Connected" } else { "Offline" }))
                .child(space())
                .child(chip("tray-settings", "Settings", false, |s| {
                    s.go(Page::Settings)
                }))
                .child(chip("tray-quit", "Quit", false, |s| {
                    if let Some(app) = &s.app {
                        app.quit()
                    }
                })),
        )
}

fn dropdown(
    cx: &Cx<State>,
    id: &'static str,
    trigger: &str,
    width: f32,
    trailing: bool,
    prefer_up: bool,
    // Its height before it has been laid out once.
    guess: f32,
) -> El {
    // Use the trigger's drawn coordinates, including scroll and window resize.
    // The pinned Rune revision loses accessibility node order on a second
    // anchored_fit after switching providers. Keep this modal at the root.
    let (window_w, window_h) = cx.window_size();
    let [x, y, w, h] = cx
        .window_layout(trigger)
        .unwrap_or([window_w / 2., window_h / 2., 0., 0.]);
    let above = y - 14.;
    let below = window_h - y - h - 14.;
    let measured = cx.layout_size(id).map(|[_, h]| h).unwrap_or(guess);
    let up = if prefer_up {
        above >= measured || above > below
    } else {
        below < measured && above > below
    };
    let room = if up { above } else { below };
    let top = if up {
        y - 6. - measured.min(room)
    } else {
        y + h + 6.
    };
    let left =
        (if trailing { x + w - width } else { x }).clamp(8., (window_w - width - 8.).max(8.));
    col()
        .key(id)
        .w(width)
        .max_h(room.max(100.))
        .padding(5.)
        .radius(10.)
        .border(1., ink(0x404044))
        .fill(ink(0x1f1f23))
        .shadow(12., 16., ink(0).alpha(0.55))
        .absolute(left, top)
}

#[cfg(test)]
mod contrast {
    use super::*;

    fn light(c: u32) -> f32 {
        let part = |shift: u32| {
            let v = ((c >> shift) & 255) as f32 / 255.;
            if v <= 0.03928 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        };
        0.2126 * part(16) + 0.7152 * part(8) + 0.0722 * part(0)
    }
    fn ratio(text: u32, ground: u32) -> f32 {
        (light(text) + 0.05) / (light(ground) + 0.05)
    }
    #[test]
    fn the_greys_stay_readable() {
        // The page as it renders over the material's own grey, and the darker boxes and menus on it.
        for ground in [0x323232, 0x262626, 0x1f1f23] {
            assert!(ratio(WHITE, ground) >= 10.);
            assert!(ratio(MUTED, ground) >= 7., "{}", ratio(MUTED, ground));
            assert!(ratio(DIM, ground) >= 4.5, "{}", ratio(DIM, ground));
        }
        // A selected row is lighter still: large text and icons need 3, small text 4.5.
        assert!(ratio(MUTED, 0x464646) >= 4.5 && ratio(DIM, 0x464646) >= 3.);
    }
}
