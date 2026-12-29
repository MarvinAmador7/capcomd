//! Files in a box and in a message. One is the same element all the way: from under the pointer to
//! its place beside the words, and from there into the message.
use super::*;
use crate::files::{self, Attached, Place, Sent};
use viewer::{Item, Picture};

const HIGH: f32 = 68.;
const CHIP: f32 = 190.;
const GAP: f32 = 8.;
const STACK: f32 = 58.;
const FLY: rune::Spring = rune::Spring::new(0.34, 0.14);
glyph!(
    FOLDER,
    "M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"
);

/// A file as it is drawn, waiting or sent.
struct Look {
    fly: String,
    item: Item,
    size: Option<(u32, u32)>,
    note: String,
    folder: bool,
    refused: bool,
}
fn weight(n: u64) -> String {
    match n {
        0..1000 => format!("{n} bytes"),
        1000..1_000_000 => format!("{} KB", n / 1000),
        _ => format!("{:.1} MB", n as f64 / 1e6),
    }
}
fn inside(n: u64) -> String {
    match n {
        1 => "1 file, on this Mac".into(),
        n => format!("{n} files, on this Mac"),
    }
}
fn waiting(f: &Attached) -> Look {
    let (note, refused) = match &f.state {
        Sent::No(why) => (why.clone(), true),
        Sent::Here(v) if f.folder => (inside(v["folder"]["files"].as_u64().unwrap_or(0)), false),
        _ if f.folder => ("On this Mac".into(), false),
        _ => (weight(f.bytes), false),
    };
    Look {
        fly: format!("fly-{}", f.key),
        item: Item {
            path: f.path.to_string_lossy().into_owned(),
            name: f.name.clone(),
            media: f.media.into(),
            summary: f.name.clone(),
            about: String::new(),
        },
        size: f.size,
        note,
        folder: f.folder,
        refused,
    }
}
fn sent(s: &State, v: &Value) -> Look {
    let id = field(v, "id");
    let side = |k: &str| v[k].as_u64().map(|n| n as u32);
    Look {
        fly: match s.files.flown.get(id) {
            Some(k) => format!("fly-{k}"),
            None => format!("fly-{id}"),
        },
        item: Item {
            path: files::content(v),
            name: field(v, "name").into(),
            media: field(v, "mediaType").into(),
            summary: field(v, "name").into(),
            about: String::new(),
        },
        size: side("width").zip(side("height")),
        note: match v["folder"]["files"].as_u64() {
            Some(n) => inside(n),
            None => weight(v["bytes"].as_u64().unwrap_or(0)),
        },
        folder: v["folder"].is_object(),
        refused: false,
    }
}
impl Look {
    /// Drawn as itself; a kind that can't be is a named file.
    fn picture(&self, s: &State) -> bool {
        !self.refused
            && self.item.is_image()
            && !matches!(s.pictures.get(&self.item.path), Some(Picture::Gone))
    }
    fn ratio(&self, s: &State) -> f32 {
        let size = match s.pictures.get(&self.item.path) {
            Some(Picture::Ready(p)) => Some(p.size()),
            _ => self.size,
        };
        size.map_or(1.4, |(w, h)| w.max(1) as f32 / h.max(1) as f32)
    }
    fn wide(&self, s: &State, high: f32) -> f32 {
        if self.picture(s) {
            (high * self.ratio(s)).clamp(high * 0.6, high * 2.)
        } else {
            CHIP
        }
    }
    fn draw(&self, s: &State, w: f32, h: f32) -> El {
        if self.picture(s) {
            let frame = el().size(w, h).radius(11.).continuous_corners();
            return match s.pictures.get(&self.item.path) {
                Some(Picture::Ready(p)) => frame.pixels_fit(p, rune::SurfaceFit::Fill),
                _ => frame.fill(veil(0.09)),
            };
        }
        let kind = self
            .item
            .name
            .rsplit_once('.')
            .map_or("FILE".into(), |p| p.1.to_uppercase());
        let kind: String = kind.chars().take(4).collect();
        let badge = row()
            .size(34., 40.)
            .min_w(34.)
            .center()
            .radius(8.)
            .continuous_corners()
            .fill(veil(0.1))
            .child(if self.folder {
                icon(&FOLDER, 18.).color(ink(WHITE))
            } else {
                label(kind, 10., 640., WHITE)
            });
        row()
            .size(w, h)
            .items_center()
            .gap(10.)
            .px(11.)
            .radius(11.)
            .continuous_corners()
            .fill(ink(0x2b2b30))
            .border(0.5, veil(0.12))
            .child(badge)
            .child(
                col()
                    .w(0.)
                    .grow(1.)
                    .min_w(0.)
                    .gap(1.)
                    .child(label(&self.item.name, 12.5, 520., WHITE).w_full())
                    .child(
                        label(
                            &self.note,
                            11.5,
                            450.,
                            if self.refused { AMBER } else { MUTED },
                        )
                        .w_full(),
                    ),
            )
    }
}
fn version_of(s: &State, v: &Value, h: &mut std::hash::DefaultHasher) {
    use std::hash::Hash;
    for f in rows(&v["files"]) {
        let state = match s.pictures.get(&files::content(f)) {
            Some(Picture::Ready(_)) => 2,
            Some(Picture::Gone) => 1,
            Some(Picture::Loading) | None => 0,
        };
        (field(f, "id"), state).hash(h)
    }
}
/// What a message's files look like now, for the row that keeps them.
pub(super) fn stamp(s: &State, v: &Value) -> u64 {
    use std::hash::Hasher;
    let mut h = std::hash::DefaultHasher::new();
    version_of(s, v, &mut h);
    h.finish()
}
/// How many fit in a row this wide, leaving room for the pile of the rest.
fn fits(widths: &[f32], room: f32) -> usize {
    let mut used = 0.;
    for (i, w) in widths.iter().enumerate() {
        used += w + if i > 0 { GAP } else { 0. };
        let last = i + 1 == widths.len();
        if used + if last { 0. } else { GAP + STACK } > room {
            return i.max(1);
        }
    }
    widths.len()
}
/// The pile of what doesn't fit, and how many that is.
fn pile(key: &str, n: usize, w: f32, h: f32) -> El {
    let sheet = |dx: f32, a: f32| {
        el().absolute(dx, 4.)
            .size(w - 10., h - 8.)
            .radius(9.)
            .continuous_corners()
            .fill(ink(0x3a3a40).alpha(a))
            .border(0.5, veil(0.16))
    };
    button(
        el().size(w, h)
            .child(sheet(10., 0.6))
            .child(sheet(5., 0.85))
            .child(
                row()
                    .absolute(0., 4.)
                    .size(w - 10., h - 8.)
                    .center()
                    .radius(9.)
                    .continuous_corners()
                    .fill(ink(0x3a3a40))
                    .border(0.5, veil(0.2))
                    .child(label(format!("+{n}"), 14., 620., WHITE)),
            ),
        key.to_owned(),
        format!("Show {n} more"),
        false,
    )
    .radius(11.)
}
/// The files waiting beside the words, and a place for each one being dragged there.
pub(super) fn tray(s: &State, to: &Place) -> Option<El> {
    let all = s.waiting(to);
    let coming = s.dragged(to).map_or(&[][..], |d| &d.files);
    if all.is_empty() && coming.is_empty() {
        return None;
    }
    let looks: Vec<(&Attached, Look, bool)> = all
        .iter()
        .map(|f| (f, waiting(f), true))
        .chain(coming.iter().map(|f| (f, waiting(f), false)))
        .collect();
    let widths: Vec<f32> = looks.iter().map(|l| l.1.wide(s, HIGH)).collect();
    let room = s.files.room.get(to).copied().unwrap_or(560.) - 18.;
    let n = fits(&widths, room);
    let items: Vec<Item> = all.iter().map(|f| waiting(f).item).collect();
    let mut line = row().gap(GAP).px(6.).pt(8.).pb(8.).h(HIGH + 16.);
    for (i, ((f, look, here), w)) in looks.iter().zip(&widths).take(n).enumerate() {
        let mut cell = el().key(format!("cell-{}", f.key)).size(*w, HIGH);
        if *here {
            let (items, from) = (items.clone(), to.clone());
            let tile = button(
                look.draw(s, *w, HIGH),
                format!("file-{}", f.key),
                match &f.state {
                    Sent::No(why) => format!("{}: {why}", f.name),
                    _ => f.name.clone(),
                },
                false,
            )
            .radius(11.)
            .continuous_corners()
            .matched(look.fly.clone())
            .matched_motion(rune::Spring::new(FLY_BASE + 0.035 * i as f32, 0.14))
            .on_press(move |s: &mut State, tx: &mut Tx| {
                let at = viewer::pressed(s, tx);
                s.look(items.clone(), i, at);
                s.look_unsent(from.clone())
            });
            let (gone, key) = (to.clone(), f.key);
            cell = cell.hover_group().child(tile).child(
                remove(&format!("detach-{key}"), &f.name)
                    .absolute(w - 17., -5.)
                    .group_opacity(if look.refused { 1. } else { 0. }, 1.)
                    .on_press(move |s: &mut State| s.detach(&gone, key)),
            )
        } else {
            cell = cell
                .radius(11.)
                .continuous_corners()
                .fill(veil(0.07))
                .border(1., veil(0.16))
        }
        line = line.child(cell)
    }
    if n < looks.len() {
        let from = to.clone();
        line = line.child(pile("files-more", looks.len() - n, STACK, HIGH).on_press(
            move |s: &mut State, tx: &mut Tx| {
                let at = viewer::pressed(s, tx);
                s.look_all(items.clone(), at);
                s.look_unsent(from.clone())
            },
        ))
    }
    Some(line)
}
const FLY_BASE: f32 = 0.3;
pub(super) fn remove(key: &str, name: &str) -> El {
    button(
        row()
            .size(20., 20.)
            .center()
            .radius(10.)
            .fill(ink(0x46464d))
            .border(0.5, veil(0.3))
            .child(icon(&CLOSE, 10.).color(ink(WHITE))),
        key.to_owned(),
        format!("Remove {name}"),
        false,
    )
    .radius(10.)
}
/// The box a message is written in, with its files over the words.
pub(super) fn boxed(s: &State, to: &Place, content: El) -> El {
    let key = to.clone();
    col()
        .w_full()
        .on_layout(move |s: &mut State, r: [f32; 4]| {
            s.files.room.insert(key.clone(), r[2]);
        })
        .children(tray(s, to))
        .child(content)
}
/// Everything here takes a drop for this box.
pub(super) fn target(s: &State, page: El, to: &Place) -> El {
    let (over, moved, dropped) = (to.clone(), to.clone(), to.clone());
    let mut page = page
        .on_drop_hover(move |s: &mut State, on, tx: &mut Tx| {
            if on {
                let at = tx.drop_point().map_or([0.; 2], |p| [p.x, p.y]);
                let paths = tx.drag_paths().map(<[_]>::to_vec).unwrap_or_default();
                s.drag_over(over.clone(), &paths, at)
            } else {
                s.drag_out(&over)
            }
        })
        .on_drop_move(move |s: &mut State, p, tx: &mut Tx| {
            if let Some(d) = s.dragged(&moved) {
                d.at.set([p.x, p.y]);
            }
            tx.live_only()
        })
        .on_drop_files(move |s: &mut State, paths, tx: &mut Tx| {
            s.attach(dropped.clone(), paths);
            tx.unclipped_flights();
            tx.focus(caret(&dropped), false)
        });
    // What flies on the drop starts here, under what the system draws at the pointer.
    if let Some(d) = s.dragged(to) {
        for f in d.files.iter().take(6) {
            let look = waiting(f);
            let w = look.wide(s, HIGH);
            page = page.child(
                el().key(format!("ghost-{}", f.key))
                    .absolute(-w / 2., -HIGH / 2.)
                    .size(w, HIGH)
                    .live_offset(&d.at)
                    .radius(11.)
                    .opacity(0.06)
                    .matched(look.fly.clone())
                    .transition(rune::Transition::none())
                    .child(look.draw(s, w, HIGH)),
            )
        }
    }
    page
}
fn caret(to: &Place) -> String {
    if *to == files::goal() {
        "goal".into()
    } else if to.0.is_empty() {
        format!("tab-goal-{}", to.1)
    } else {
        format!("message-{}", to.1)
    }
}
/// Pictures and files pasted into the words join them as files.
pub(super) fn pasting(editor: El, to: &Place) -> El {
    let to = to.clone();
    editor.on_input_paste(move |s: &mut State, c: &rune::ClipboardContent, _| {
        if !c.files().is_empty() {
            s.attach(to.clone(), c.files())
        } else if let Some(p) = c.image().filter(|_| c.text().is_empty()) {
            s.attach_png(to.clone(), p.png())
        } else {
            return false;
        }
        true
    })
}
pub(super) fn choose(tx: &mut Tx, to: Place) {
    tx.open_files(
        rune::FileDialogOptions {
            title: "Attach Files".into(),
            confirm_label: Some("Attach".into()),
            ..Default::default()
        },
        move |s: &mut State, result, _| match result {
            Ok(Some(paths)) => s.attach(to, &paths),
            Err(e) => s.error = e.to_string(),
            _ => (),
        },
    )
}
fn opens(look: &Look, w: f32, h: f32, s: &State, key: String) -> El {
    let el = look.draw(s, w, h);
    if look.folder {
        return el
            .key(key)
            .role("img")
            .label(look.item.name.clone())
            .matched(look.fly.clone())
            .matched_motion(FLY);
    }
    button(el, key, format!("Look at {}", look.item.name), false)
        .radius(11.)
        .continuous_corners()
        .matched(look.fly.clone())
        .matched_motion(FLY)
}
/// The files of a sent message: pictures as pictures, the rest by name.
pub(super) fn shown(s: &State, key: &str, all: &[Value], said: &str) -> El {
    let looks: Vec<Look> = all.iter().map(|v| sent(s, v)).collect();
    let items: Vec<Item> = looks
        .iter()
        .filter(|l| !l.folder)
        .map(|l| Item {
            about: said.lines().next().unwrap_or_default().to_owned(),
            ..l.item.clone()
        })
        .collect();
    let press = |look: &Look, w: f32, h: f32| {
        let one = opens(look, w, h, s, format!("{key}-{}", look.item.path));
        let at = items.iter().position(|i| i.path == look.item.path);
        let items = items.clone();
        match at {
            Some(at) => one.on_press(move |s: &mut State, tx: &mut Tx| {
                let from = viewer::pressed(s, tx);
                s.look(items.clone(), at, from)
            }),
            None => one,
        }
    };
    let (pictures, others): (Vec<&Look>, Vec<&Look>) = looks.iter().partition(|l| l.picture(s));
    let mut out = col().self_end().items_end().gap(6.);
    match pictures.len() {
        0 => (),
        1 => {
            let (r, mut h) = (pictures[0].ratio(s), 190.);
            let mut w = h * r;
            if w > 340. {
                (w, h) = (340., (340. / r).max(60.))
            }
            out = out.child(press(pictures[0], w.max(80.), h))
        }
        2..=4 => {
            // One row, shorter when the pictures are wide.
            let wide: f32 = pictures.iter().map(|l| l.ratio(s).clamp(0.6, 2.)).sum();
            let h = 150f32.min((460. - 6. * (pictures.len() - 1) as f32) / wide);
            let mut line = row().gap(6.);
            for l in &pictures {
                line = line.child(press(l, h * l.ratio(s).clamp(0.6, 2.), h))
            }
            out = out.child(line)
        }
        n => {
            let shown = if n > 8 { 7 } else { n };
            let mut grid = col().gap(GAP).items_end();
            for (r, part) in pictures[..n.min(8)].chunks(4).enumerate() {
                let mut line = row().gap(GAP);
                for (c, l) in part.iter().enumerate() {
                    if r * 4 + c < shown {
                        line = line.child(press(l, 105., 77.))
                    } else {
                        let items = items.clone();
                        line = line.child(
                            button(
                                l.draw(s, 105., 77.).child(
                                    row()
                                        .absolute(0., 0.)
                                        .size(105., 77.)
                                        .center()
                                        .radius(11.)
                                        .continuous_corners()
                                        .fill(ink(0x0b0b0d).alpha(0.62))
                                        .child(label(format!("+{}", n - shown), 19., 600., WHITE)),
                                ),
                                format!("{key}-more"),
                                format!("Show all {n} pictures"),
                                false,
                            )
                            .radius(11.)
                            .continuous_corners()
                            .on_press(
                                move |s: &mut State, tx: &mut Tx| {
                                    let from = viewer::pressed(s, tx);
                                    s.look_all(items.clone(), from)
                                },
                            ),
                        )
                    }
                }
                grid = grid.child(line)
            }
            out = out.child(grid)
        }
    }
    if others.len() <= 3 {
        for l in others {
            out = out.child(press(l, 230., 58.))
        }
        return out;
    }
    let mut list = col()
        .w(270.)
        .padding(4.)
        .radius(14.)
        .continuous_corners()
        .fill(ink(0x2b2b30))
        .border(0.5, veil(0.12));
    for l in others.iter().take(3) {
        let at = items.iter().position(|i| i.path == l.item.path);
        let all = items.clone();
        let line = line()
            .w_full()
            .h(32.)
            .px(8.)
            .gap(8.)
            .child(icon(if l.folder { &FOLDER } else { &viewer::FILE }, 15.).color(ink(MUTED)))
            .child(
                label(&l.item.name, 12.5, 500., WHITE)
                    .grow(1.)
                    .shrink()
                    .min_w(0.),
            )
            .child(label(&l.note, 11.5, 450., MUTED));
        list = list.child(match at {
            Some(at) => button(
                line,
                format!("{key}-{}", l.item.path),
                format!("Look at {}", l.item.name),
                false,
            )
            .w_full()
            .radius(10.)
            .on_press(move |s: &mut State, tx: &mut Tx| {
                let from = viewer::pressed(s, tx);
                s.look(all.clone(), at, from)
            }),
            None => line,
        })
    }
    let all = items.clone();
    out.child(
        list.child(
            button(
                line().w_full().h(32.).px(8.).child(label(
                    format!("{} more files", others.len() - 3),
                    12.5,
                    500.,
                    MUTED,
                )),
                format!("{key}-files"),
                "Show every file",
                false,
            )
            .w_full()
            .radius(10.)
            .on_press(move |s: &mut State, tx: &mut Tx| {
                let from = viewer::pressed(s, tx);
                s.look_all(all.clone(), from)
            }),
        ),
    )
}
/// What an agent does first with a message that came with files.
pub(super) fn looking(all: &[Value]) -> Option<String> {
    match all {
        [] => None,
        [one] => Some(format!("looking at {}", field(one, "name"))),
        all => Some(format!("looking at your {} files", all.len())),
    }
}
