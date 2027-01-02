//! An agent's face, built part by part beside its page. Every tile is this agent wearing that part, so what is
//! chosen is a look, not the name of a part. There is no Save button: each press is kept.
use super::{
    profile::{At, now, put},
    *,
};
use crate::{
    avatar::{Look, Tab},
    mood::Mood,
};
use serde_json::json;

pub(crate) const SEED: &str = "identity.avatar.seed";
pub(crate) const PARTS: &str = "identity.avatar.parts";
const WIDTH: f32 = crate::panes::OVERVIEW;
const SIDE: f32 = 12.;
const MOODS: [(Mood, &str); 4] = [
    (Mood::Rest, "Resting"),
    (Mood::Write, "Working"),
    (Mood::Ask, "Asking"),
    (Mood::Cheer, "Done"),
];
glyph!(
    SHUFFLE,
    "M3.500 7H6.500C11 7 11.500 17 16.500 17H20.500M3.500 17H6.500C8.500 17 9.500 15.300 10.400 13.500M13 9.500C13.800 8 14.900 7 16.500 7H20.500M17.800 4.300 20.500 7 17.800 9.700M17.800 14.300 20.500 17 17.800 19.700"
);
glyph!(
    UNDO,
    "M8.500 4.500 4.500 8.500 8.500 12.500M5 8.500H14A5.300 5.300 0 0 1 14 19.100H9.500"
);

/// What is open in the builder.
pub struct Edit {
    /// Whose face: the member on screen, or somebody proposed, by their request.
    pub at: Option<String>,
    pub tab: Tab,
    pub mood: Mood,
    /// The faces it had since the builder opened, the last one first to come back.
    pub past: Vec<String>,
}

/// A face as it is now, saved or not, for every place on screen that shows it.
pub(super) fn wearing(s: &State, at: At, name: &str) -> Value {
    json!({"name": name, "avatarSeed": now(s, at, SEED), "avatarParts": now(s, at, PARTS)})
}
fn name_at(s: &State, at: At) -> String {
    match at {
        Some(p) => s
            .proposals
            .get(p)
            .map_or_else(String::new, |d| d.name.text.clone()),
        None => s.member.clone(),
    }
}
/// The rest of the team, to be told apart from.
fn mates<'a>(s: &'a State, at: At) -> Vec<&'a Value> {
    let folder = match at {
        Some(p) => s.team_path(&s.asked_in(p)),
        None => Some(s.prefs.repo.clone()),
    };
    let own = name_at(s, at);
    folder
        .and_then(|f| s.teams.get(&f))
        .map_or(&[][..], |t| rows(&t["profiles"]))
        .iter()
        .filter(|p| p["name"] != *own && (made(field(p, "name")) || !field(p, "title").is_empty()))
        .collect()
}
pub(super) fn can(s: &State, at: At) -> bool {
    match at {
        Some(p) => s
            .proposals
            .get(p)
            .is_some_and(|d| d.fields.contains_key(PARTS)),
        None => s.page == Page::Member && s.fields.contains_key(PARTS),
    }
}
pub(super) fn on(s: &State, at: At) -> bool {
    s.face
        .as_ref()
        .is_some_and(|e| e.at.as_deref() == at && can(s, at))
}
pub(super) fn toggle(s: &mut State, at: At) {
    s.reader = None;
    s.review = None;
    s.face = if on(s, at) {
        None
    } else {
        Some(Edit {
            at: at.map(str::to_owned),
            tab: Tab::Eyes,
            mood: Mood::Rest,
            past: vec![],
        })
    }
}
/// Wear `look` from now on.
fn wear(s: &mut State, look: String) {
    let Some(e) = &mut s.face else { return };
    let at = e.at.clone();
    let before = now(s, at.as_deref(), PARTS).to_owned();
    if before == look {
        return;
    }
    if let Some(e) = &mut s.face {
        e.past.push(before);
        e.mood = Mood::Rest
    }
    put(s, at.as_deref(), PARTS, &look)
}
fn undo(s: &mut State) {
    let Some(e) = &mut s.face else { return };
    let (at, before) = (e.at.clone(), e.past.pop());
    if let Some(before) = before {
        put(s, at.as_deref(), PARTS, &before)
    }
}
fn shuffle(s: &mut State) {
    let Some(at) = s.face.as_ref().map(|e| e.at.clone()) else {
        return;
    };
    let team: Vec<_> = mates(s, at.as_deref()).into_iter().map(Look::of).collect();
    let seed = now_ms();
    let look = (0..24)
        .map(|i| Look::new(&format!("{seed}-{i}"), "worker"))
        .reduce(|kept, next| {
            if team.iter().any(|t| t.like(&kept)) {
                next
            } else {
                kept
            }
        });
    if let Some(look) = look {
        wear(s, look.json())
    }
}
fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos())
}

/// Tiles in rows of `n`.
fn lines(tiles: Vec<El>, n: usize) -> El {
    let mut out = col().w_full().gap(6.);
    let mut tiles = tiles.into_iter().peekable();
    while tiles.peek().is_some() {
        out = out.child(row().gap(6.).children(tiles.by_ref().take(n)))
    }
    out
}

/// The builder, when it is open on somebody on screen.
pub(super) fn pane(s: &State) -> Option<El> {
    let e = s.face.as_ref()?;
    let at = e.at.as_deref();
    if !can(s, at) {
        return None;
    }
    let short = name_at(s, at);
    let title = now(s, at, "identity.title");
    let name = called(&json!({"name": short, "title": title})).to_owned();
    let own = wearing(s, at, &short);
    let look = Look::of(&own);
    let head = line()
        .w_full()
        .h(41.)
        .pl(14.)
        .pr(8.)
        .window_drag()
        .child(
            label(format!("{name}’s face"), 13., 560., WHITE)
                .grow(1.)
                .shrink()
                .min_w(0.),
        )
        .child(tool("face-close", "Close", &CLOSE, false, |s| {
            s.face = None
        }));
    let mut undo_tool = tool("face-undo", "Undo", &UNDO, false, undo).fill(veil(0.08));
    if e.past.is_empty() {
        undo_tool = undo_tool.disabled(true).opacity(0.35)
    }
    let stage = row()
        .w_full()
        .h(164.)
        .center()
        .radius(14.)
        .continuous_corners()
        .fill(ink(0).alpha(0.22))
        .child(
            col()
                .pb(18.)
                .child(crate::avatar::feeling(&own, 10., e.mood)),
        )
        .child(undo_tool.absolute(8., 126.))
        .child(
            tool("face-shuffle", "Shuffle", &SHUFFLE, false, shuffle)
                .fill(veil(0.08))
                .absolute(WIDTH - 2. * SIDE - 38., 126.),
        );
    let mut moods = row()
        .w_full()
        .gap(4.)
        .role("radiogroup")
        .label("How it looks while it works");
    for (mood, word) in MOODS {
        let chosen = e.mood == mood;
        moods = moods.child(
            button(
                col()
                    .w(0.)
                    .grow(1.)
                    .h(50.)
                    .center()
                    .gap(3.)
                    // The size it has in a thread.
                    .child(look.still(1.5, mood))
                    .child(label(word, 11.5, 470., if chosen { WHITE } else { MUTED })),
                format!("face-mood-{word}"),
                word,
                chosen,
            )
            .role("radio")
            .checked(chosen)
            .radius(10.)
            .on_press(move |s: &mut State| {
                if let Some(e) = &mut s.face {
                    e.mood = mood
                }
            }),
        )
    }
    let mut colours = row()
        .w_full()
        .justify_between()
        .role("radiogroup")
        .label("Colour");
    for (id, word, body, accent, chosen) in look.colours() {
        let json = look.with("palette", id).json();
        colours = colours.child(
            button(
                row().size(28., 28.).center().child(
                    row()
                        .size(20., 20.)
                        .clip_rounded(10.)
                        .child(el().size(10., 20.).fill(ink(body)))
                        .child(el().size(10., 20.).fill(ink(accent))),
                ),
                format!("face-colour-{id}"),
                word,
                false,
            )
            .role("radio")
            .checked(chosen)
            .help(word)
            .radius(14.)
            .border(1.5, if chosen { ink(WHITE) } else { ink(0).alpha(0.) })
            .on_press(move |s: &mut State| wear(s, json.clone())),
        )
    }
    let mut tabs = row()
        .w_full()
        .padding(2.)
        .radius(9.)
        .fill(ink(0).alpha(0.22))
        .role("tablist");
    for (tab, word) in Tab::ALL {
        let chosen = e.tab == tab;
        tabs = tabs.child(
            button(
                row().grow(1.).h(26.).center().child(label(
                    word,
                    12.,
                    520.,
                    if chosen { WHITE } else { MUTED },
                )),
                format!("face-tab-{word}"),
                word,
                false,
            )
            .role("tab")
            .a11y_selected(chosen)
            .radius(7.)
            .fill(veil(if chosen { 0.15 } else { 0. }))
            .on_press(move |s: &mut State| {
                if let Some(e) = &mut s.face {
                    e.tab = tab
                }
            }),
        )
    }
    let tile = (WIDTH - 2. * SIDE - 3. * 6.) / 4.;
    let mut parts = vec![];
    for o in look.options(e.tab) {
        let json = o.look.json();
        let art = if e.tab.close() {
            o.look.close_up(5.)
        } else {
            o.look.still(3., Mood::Rest)
        };
        parts.push(
            button(
                row().size(tile, 58.).center().child(art),
                format!("face-part-{}", o.id),
                o.name.as_str(),
                false,
            )
            .role("radio")
            .checked(o.on)
            .help(o.name)
            .radius(11.)
            .fill(veil(if o.on { 0.14 } else { 0.05 }))
            .border(1.5, if o.on { ink(WHITE) } else { ink(0).alpha(0.) })
            .on_press(move |s: &mut State| wear(s, json.clone())),
        )
    }
    let mut pane = col()
        .w(WIDTH)
        .h_full()
        .role("group")
        .label("Face")
        .radius(12.)
        .continuous_corners()
        .clip_rounded(12.)
        .child(head)
        .child(
            scroll("face-scroll")
                .gap(12.)
                .px(SIDE)
                .pb(12.)
                .child(stage)
                .child(moods)
                .child(colours)
                .child(tabs)
                .child(lines(parts, 4).role("radiogroup").label("Parts")),
        );
    let team = mates(s, at);
    if !team.is_empty() {
        let near = team.iter().find(|p| Look::of(p).like(&look));
        let frame = |who: &str, look: &Look, ring: Option<u32>| {
            row()
                .size(34., 34.)
                .center()
                .radius(10.)
                .fill(veil(0.07))
                .border(1.5, ring.map_or(ink(0).alpha(0.), ink))
                .role("image")
                .label(who.to_owned())
                .help(who.to_owned())
                .child(look.still(2., Mood::Rest))
        };
        let mut faces = vec![frame(&name, &look, Some(WHITE))];
        for p in &team {
            let same = near.is_some_and(|n| std::ptr::eq(*n, *p));
            faces.push(frame(called(p), &Look::of(p), same.then_some(AMBER)))
        }
        pane = pane.child(el().w_full().h(0.5).fill(veil(0.13))).child(
            col()
                .w_full()
                .px(14.)
                .pt(10.)
                .pb(12.)
                .gap(8.)
                .child(match near {
                    Some(p) => label(
                        format!("Easy to mix up with {}", called(p)),
                        12.5,
                        520.,
                        AMBER,
                    ),
                    None => label("With the team", 12.5, 520., MUTED),
                })
                .child(lines(faces, 7)),
        )
    }
    Some(pane)
}
