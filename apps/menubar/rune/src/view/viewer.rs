//! What agents attached as proof, shown itself: small where it is listed, and large on its own
//! page over the window. A picture grows from where it was pressed, and the rest of what was
//! attached beside it is one step away.
use super::*;
use std::collections::HashMap;

/// One attached file.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Item {
    pub path: String,
    pub name: String,
    pub media: String,
    /// What it shows, in the words of who attached it.
    pub summary: String,
    /// The part of the work it is about.
    pub about: String,
}
impl Item {
    pub fn is_image(&self) -> bool {
        self.media.starts_with("image/")
    }
    pub fn is_text(&self) -> bool {
        self.media.starts_with("text/") || self.media.contains("json")
    }
}
/// A picture on its way, here, or not to be had.
#[derive(Clone)]
pub enum Picture {
    Loading,
    Ready(rune::Pixels),
    Gone,
}
impl Picture {
    pub fn is_ready(&self) -> bool {
        matches!(self, Self::Ready(_))
    }
}
pub struct Viewer {
    pub items: Vec<Item>,
    pub at: usize,
    /// 1 is the whole picture.
    pub zoom: f32,
    /// How far a zoomed picture is scrolled.
    pub offset: [f32; 2],
    /// Where in the window it was opened from, as fractions of its size.
    pub from: (f32, f32),
    /// The shown picture, as sharp as it comes.
    pub sharp: Option<(String, rune::Pixels)>,
    /// Every file at once, instead of one large.
    pub grid: bool,
    /// The box they wait in, while they haven't been sent.
    pub unsent: Option<crate::files::Place>,
}
/// At most this many pictures are read for the lists.
const EAGER: usize = 12;
const MOST: f32 = 6.;
const BAR: f32 = 60.;
const STRIP: f32 = 76.;
const SIDE: f32 = 60.;
glyph!(LEFT_ARROW, "M14.5 5 7.5 12l7 7");
glyph!(RIGHT_ARROW, "M9.5 5l7 7-7 7");
glyph!(
    GRID,
    "M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z"
);
glyph!(SAVE, "M12 4v11M7.5 11l4.5 4.5L16.5 11M5 20h14");
glyph!(COPY, "M9 9h10v11H9zM15 9V4H5v11h4");
glyph!(
    FILE,
    "M7 3.5h6.5L18 8v11a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5A1.5 1.5 0 0 1 7 3.5M13 4v4.5h4.5"
);

/// The files of one evidence record.
pub fn items(run: &str, v: &Value, about: &str) -> Vec<Item> {
    rows(&v["artifacts"])
        .iter()
        .map(|f| Item {
            path: format!(
                "runs/{}/evidence/{}/artifacts/{}",
                seg(run),
                seg(field(v, "evidenceId")),
                seg(field(f, "name"))
            ),
            name: field(f, "name").into(),
            media: field(f, "mediaType").into(),
            summary: field(v, "summary").into(),
            about: about.into(),
        })
        .collect()
}
impl State {
    /// Read the pictures among the run's evidence, so they are there when they are looked at.
    pub fn load_pictures(&mut self) {
        let wanted: Vec<String> = self
            .details
            .get("evidence")
            .map_or(&[][..], |e| rows(&e["records"]))
            .iter()
            .flat_map(|v| items(&self.run, v, ""))
            .filter(|i| i.is_image() && !self.pictures.contains_key(&i.path))
            .map(|i| i.path)
            .take(
                EAGER.saturating_sub(
                    self.pictures
                        .keys()
                        .filter(|p| p.starts_with("runs/"))
                        .count(),
                ),
            )
            .collect();
        for path in wanted {
            self.load_picture(path)
        }
    }
    /// Read one picture for a list, once.
    pub fn picture_for(&mut self, path: String) {
        if !self.pictures.contains_key(&path) {
            self.load_picture(path)
        }
    }
    fn load_picture(&mut self, path: String) {
        self.pictures.insert(path.clone(), Picture::Loading);
        self.send(Command::Preview(path, false))
    }
    pub fn picture(&mut self, path: String, sharp: bool, result: Result<rune::Pixels, String>) {
        if sharp {
            if let Some(v) = &mut self.viewer
                && v.items.get(v.at).is_some_and(|i| i.path == path)
            {
                match result {
                    Ok(p) => v.sharp = Some((path, p)),
                    Err(_) => {
                        self.pictures.entry(path).or_insert(Picture::Gone);
                    }
                }
            }
        } else if let Some(p) = self.pictures.get_mut(&path) {
            *p = result.map_or(Picture::Gone, Picture::Ready);
            self.own_picture(&path)
        }
    }
    /// Close it. The pictures of a gallery go back to where they came from, over the thread.
    pub fn shut(&mut self) {
        self.leaving = self.viewer.take().filter(|v| v.grid);
        if self.leaving.is_some() {
            self.send(Command::Shut)
        }
    }
    /// Look at one of these files, large.
    pub fn look(&mut self, items: Vec<Item>, at: usize, from: (f32, f32)) {
        self.leaving = None;
        self.viewer = Some(Viewer {
            at: at.min(items.len().saturating_sub(1)),
            items,
            zoom: 1.,
            offset: [0.; 2],
            from,
            sharp: None,
            grid: false,
            unsent: None,
        });
        self.look_at(at)
    }
    /// Look at all of them at once.
    pub fn look_all(&mut self, items: Vec<Item>, from: (f32, f32)) {
        for i in items.iter().filter(|i| i.is_image()) {
            self.want_picture(i.path.clone())
        }
        self.leaving = None;
        self.viewer = Some(Viewer {
            items,
            at: 0,
            zoom: 1.,
            offset: [0.; 2],
            from,
            sharp: None,
            grid: true,
            unsent: None,
        })
    }
    /// These are still in a box, and can be taken out of it.
    pub fn look_unsent(&mut self, from: crate::files::Place) {
        if let Some(v) = &mut self.viewer {
            v.unsent = Some(from)
        }
    }
    pub fn take_out(&mut self, path: &str) {
        let Some(v) = &mut self.viewer else { return };
        v.items.retain(|i| i.path != path);
        let (left, to) = (v.items.len(), v.unsent.clone());
        if left == 0 {
            self.shut()
        }
        if let Some(to) = to
            && let Some(key) = self
                .waiting(&to)
                .iter()
                .find(|f| f.path.to_string_lossy() == path)
                .map(|f| f.key)
        {
            self.detach(&to, key)
        }
    }
    fn look_at(&mut self, at: usize) {
        let Some(v) = &mut self.viewer else { return };
        let Some(item) = v.items.get(at).cloned() else {
            return;
        };
        (v.at, v.zoom, v.offset, v.sharp, v.grid) = (at, 1., [0.; 2], None, false);
        if item.is_image() {
            self.send(Command::Preview(item.path, true))
        } else if item.is_text() && !self.slices.contains_key(&item.path) {
            self.get(Query::Slice(item.path))
        }
    }
    fn step(&mut self, by: isize) {
        let Some(v) = &self.viewer else { return };
        let n = v.items.len() as isize;
        if n > 1 {
            self.look_at((v.at as isize + by).rem_euclid(n) as usize)
        }
    }
    /// Zoom by `k`, keeping what is under `(x, y)` of the stage where it is.
    fn zoom_by(&mut self, k: f32, x: f32, y: f32, stage: [f32; 2], tx: &mut Tx) {
        let Some(v) = &mut self.viewer else { return };
        let Some(size) = v
            .items
            .get(v.at)
            .and_then(|i| shown(&v.sharp, &self.pictures, &i.path))
            .map(|p| fit(p.size(), stage))
        else {
            return;
        };
        let to = (v.zoom * k).clamp(1., MOST);
        let point = [x, y];
        let mut next = [0.; 2];
        for i in 0..2 {
            let (was, is) = (size[i] * v.zoom, size[i] * to);
            let margin = |s: f32| ((stage[i] - s) / 2.).max(0.);
            let share = ((v.offset[i] + point[i] - margin(was)) / was).clamp(0., 1.);
            next[i] = (margin(is) + share * is - point[i]).clamp(0., (is - stage[i]).max(0.));
        }
        (v.zoom, v.offset) = (to, next);
        tx.scroll_to_instant("viewer-stage", next[0], next[1]);
        tx.instant()
    }
}
/// The keys of the open viewer. Nothing behind it hears one.
pub fn key(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    let middle = |s: &mut State, k: f32, tx: &mut Tx| {
        let Some(stage) = s.viewer.as_ref().map(|v| stage(s.window, v.items.len())) else {
            return;
        };
        s.zoom_by(k, stage[0] / 2., stage[1] / 2., stage, tx)
    };
    if s.viewer.as_ref().is_some_and(|v| v.grid)
        && !matches!(&event.key, Key::Escape | Key::Command('w' | 'q'))
    {
        return false;
    }
    match &event.key {
        Key::Escape => s.shut(),
        Key::Command('w') => s.shut(),
        Key::Command('q') => tx.quit(),
        Key::Left => s.step(-1),
        Key::Right => s.step(1),
        Key::Command('=' | '+') => middle(s, 1.4, tx),
        Key::Command('-') => middle(s, 1. / 1.4, tx),
        Key::Command('0') => middle(s, 0., tx),
        Key::Text(t) if t == " " => s.shut(),
        Key::Text(t) if t == "+" || t == "=" => middle(s, 1.4, tx),
        Key::Text(t) if t == "-" => middle(s, 1. / 1.4, tx),
        // Moving between the buttons, pressing one, scrolling and copying work as anywhere.
        _ => return false,
    }
    true
}
fn stage(window: (f32, f32), n: usize) -> [f32; 2] {
    let strip = if n > 1 { STRIP } else { 24. };
    [
        (window.0 - 2. * SIDE).max(120.),
        (window.1 - BAR - strip).max(120.),
    ]
}
/// The whole picture in the room there is, never blown up past its own size.
fn fit((w, h): (u32, u32), room: [f32; 2]) -> [f32; 2] {
    let (w, h) = (w.max(1) as f32, h.max(1) as f32);
    // One at the limit of what is read was made smaller: its own size isn't known.
    let most = if w >= 1280. || h >= 960. {
        f32::MAX
    } else {
        1.
    };
    let k = (room[0] / w).min(room[1] / h).min(most);
    [w * k, h * k]
}
fn shown<'a>(
    sharp: &'a Option<(String, rune::Pixels)>,
    all: &'a HashMap<String, Picture>,
    path: &str,
) -> Option<&'a rune::Pixels> {
    if let Some((p, pixels)) = sharp
        && p == path
    {
        return Some(pixels);
    }
    match all.get(path) {
        Some(Picture::Ready(p)) => Some(p),
        Some(Picture::Loading | Picture::Gone) | None => None,
    }
}
/// Where a press was, as fractions of the window.
pub(super) fn pressed(s: &State, tx: &Tx) -> (f32, f32) {
    let (w, h) = s.window;
    match tx.press_point() {
        Some(p) if w > 0. && h > 0. => (p.window_x / w, p.window_y / h),
        _ => (0.5, 0.5),
    }
}
/// The picture itself, as wide as the list it is in. Press it to look closer.
fn picture(s: &State, all: &[Item], at: usize, width: f32) -> El {
    let item = &all[at];
    let picture = s.pictures.get(&item.path);
    let (items, name) = (all.to_vec(), item.summary.clone());
    let height = match picture {
        Some(Picture::Ready(p)) => {
            let (w, h) = p.size();
            (width * h as f32 / w.max(1) as f32).clamp(48., 260.)
        }
        _ => 150.,
    };
    let frame = el().w_full().h(height).radius(10.).continuous_corners();
    let content = match picture {
        Some(Picture::Ready(p)) => frame
            .key("ready")
            .pixels_fit(p, rune::SurfaceFit::Fit)
            .role("image")
            .label(name.clone()),
        Some(Picture::Gone) => row()
            .w_full()
            .h(48.)
            .center()
            .child(sub(format!("{} can't be shown", item.name))),
        _ => frame.key("loading"),
    };
    button(
        content,
        format!("proof-{}", item.path),
        format!("Look at {name}"),
        false,
    )
    .w_full()
    .radius(10.)
    .continuous_corners()
    .fill(veil(0.05))
    .border(1., veil(0.09))
    .on_press(move |s: &mut State, tx: &mut Tx| {
        let from = pressed(s, tx);
        s.look(items.clone(), at, from)
    })
}
fn thumb(s: &State, item: &Item, w: f32, h: f32) -> El {
    let frame = row().size(w, h).center().radius(7.).continuous_corners();
    match s.pictures.get(&item.path) {
        Some(Picture::Ready(p)) => frame.pixels_fit(p, rune::SurfaceFit::Fill),
        _ => frame
            .fill(veil(0.07))
            .child(icon(&FILE, 16.).color(ink(DIM))),
    }
}
/// The pictures of a part in small, for its card: up to three, and how many more there are.
pub(super) fn thumbs(s: &State, all: &[Item], w: f32, h: f32) -> Option<El> {
    let pictures: Vec<usize> = (0..all.len())
        .filter(|i| {
            all[*i].is_image() && !matches!(s.pictures.get(&all[*i].path), Some(Picture::Gone))
        })
        .collect();
    if pictures.is_empty() {
        return None;
    }
    let mut out = row().gap(6.);
    for at in pictures.iter().copied().take(3) {
        let items = all.to_vec();
        out = out.child(
            button(
                thumb(s, &all[at], w, h),
                format!("thumb-{}", all[at].path),
                format!("Look at {}", all[at].summary),
                false,
            )
            .radius(7.)
            .continuous_corners()
            .border(1., veil(0.1))
            .on_press(move |s: &mut State, tx: &mut Tx| {
                let from = pressed(s, tx);
                s.look(items.clone(), at, from)
            }),
        )
    }
    if pictures.len() > 3 {
        let items = all.to_vec();
        out = out.items_center().child(
            button(
                row().h(h).px(8.).items_center().child(label(
                    format!("+{}", pictures.len() - 3),
                    12.,
                    520.,
                    MUTED,
                )),
                format!("thumbs-{}", all[pictures[0]].path),
                format!("Show all {} pictures", pictures.len()),
                false,
            )
            .radius(7.)
            .on_press(move |s: &mut State, tx: &mut Tx| {
                let from = pressed(s, tx);
                s.look_all(items.clone(), from)
            }),
        )
    }
    Some(out)
}
/// Everything attached, in place: pictures as pictures, any other file as a line that opens it.
pub(super) fn gallery(s: &State, all: &[Item], width: f32) -> El {
    let mut out = col().w_full().gap(10.);
    let mut said_last = "";
    for (at, item) in all.iter().enumerate() {
        let mut one = col().w_full().gap(5.);
        if item.is_image() {
            one = one.child(picture(s, all, at, width))
        } else {
            let items = all.to_vec();
            one = one.child(
                button(
                    line()
                        .w_full()
                        .h(34.)
                        .px(10.)
                        .child(icon(&FILE, 15.).color(ink(DIM)))
                        .child(label(&item.name, 12.5, 480., WHITE).shrink().min_w(0.)),
                    format!("proof-{}", item.path),
                    format!("Open {}", item.name),
                    false,
                )
                .w_full()
                .radius(10.)
                .fill(veil(0.05))
                .on_press(move |s: &mut State, tx: &mut Tx| {
                    let from = pressed(s, tx);
                    s.look(items.clone(), at, from)
                }),
            )
        }
        // Said once for the files of one record.
        if item.summary != said_last {
            one = one.child(
                text(item.summary.clone())
                    .w_full()
                    .font(TextStyle::new(12.5, 450.).lh(17.))
                    .color(ink(MUTED))
                    .wrap(),
            )
        }
        said_last = &item.summary;
        out = out.child(one)
    }
    out
}
fn round(key: &str, name: &str, glyph: &'static Icon) -> El {
    button(
        row()
            .size(36., 36.)
            .center()
            .child(icon(glyph, 18.).color(ink(WHITE))),
        key,
        name,
        false,
    )
    .radius(18.)
    .fill(veil(0.08))
}
fn reading(s: &State, item: &Item, room: [f32; 2]) -> El {
    let quiet = |words: &str| row().w_full().h(room[1]).center().child(sub(words));
    let Some(data) = s.slices.get(&item.path) else {
        return quiet("Opening…");
    };
    if data["error"].is_string() {
        return quiet("This file can't be read any more.");
    }
    let lines = rows(&data["lines"]);
    let all: Vec<_> = lines.iter().map(|l| field(l, "text")).collect();
    let mut page = col()
        .key("viewer-page")
        .role("document")
        .label(item.name.clone())
        .w_full()
        .max_w(860.)
        .max_h(room[1])
        .radius(14.)
        .continuous_corners()
        .fill(ink(0x17171a))
        .border(1., veil(0.08))
        .px(20.)
        .py(16.)
        .gap(12.)
        .scroll(ScrollSpec::default())
        .child(
            text(all.join("\n"))
                .w_full()
                .font(TextStyle::new(12.5, 420.).lh(19.).mono())
                .color(ink(0xdedee4))
                .wrap()
                .selectable(true),
        );
    let total = data["total"].as_u64().unwrap_or(0);
    if (lines.len() as u64) < total {
        page = page.child(sub(format!("The first {} of {total} lines", lines.len())))
    }
    row().w_full().h(room[1]).center().child(page)
}
const TILE: (f32, f32) = (230., 160.);
/// Every file at once, each whole. They spread out from where they were pressed, and go back there.
fn spread(s: &State, v: &Viewer, window: (f32, f32), leaving: bool) -> El {
    let gap = 16.;
    let most = ((window.0 - 2. * SIDE + gap) / (TILE.0 + gap))
        .floor()
        .max(1.) as usize;
    let cols = v.items.len().clamp(1, most.min(5));
    let left = (window.0 - cols as f32 * (TILE.0 + gap) + gap) / 2.;
    let lines = v.items.len().div_ceil(cols) as f32;
    let high = lines * (TILE.1 + 24. + gap) - gap;
    let top = BAR + ((window.1 - BAR - high) / 2.).max(16.);
    let from = (v.from.0 * window.0, v.from.1 * window.1);
    let mut grid = col().gap(gap);
    for (r, part) in v.items.chunks(cols).enumerate() {
        let mut line = row().gap(gap);
        for (c, item) in part.iter().enumerate() {
            let i = r * cols + c;
            // Each picture leaves by itself, from a place that stays.
            if leaving {
                line = line.child(el().size(TILE.0, TILE.1 + 24.));
                continue;
            }
            let picture =
                item.is_image() && !matches!(s.pictures.get(&item.path), Some(Picture::Gone));
            let frame = row().size(TILE.0, TILE.1).center();
            let drawn = match s.pictures.get(&item.path) {
                Some(Picture::Ready(p)) if picture => {
                    let [w, h] = fit(p.size(), [TILE.0, TILE.1]);
                    frame.child(
                        el().size(w, h)
                            .radius(8.)
                            .continuous_corners()
                            .pixels_fit(p, rune::SurfaceFit::Stretch)
                            .matched(format!("look-{}", item.path)),
                    )
                }
                _ => frame
                    .radius(10.)
                    .continuous_corners()
                    .fill(veil(0.06))
                    .child(icon(&FILE, 26.).color(ink(DIM))),
            };
            let x = left + c as f32 * (TILE.0 + gap) + TILE.0 / 2.;
            let y = top + r as f32 * (TILE.1 + 24. + gap) + TILE.1 / 2.;
            let mut cell = col()
                .key(format!("grid-{}", item.path))
                .gap(6.)
                .hover_group()
                .transition(
                    rune::Transition::offset(from.0 - x, from.1 - y)
                        .combined(rune::Transition::scale(0.5).allow_small_scale())
                        .combined(rune::Transition::opacity())
                        .springs(rune::SpringPair::new(
                            rune::Spring::new(0.3 + 0.012 * i.min(12) as f32, 0.12),
                            PUSH,
                        )),
                )
                .child(
                    button(
                        drawn,
                        format!("viewer-tile-{i}"),
                        format!("Look at {}", item.name),
                        false,
                    )
                    .radius(10.)
                    .on_press(move |s: &mut State| s.look_at(i)),
                )
                .child(
                    row()
                        .w(TILE.0)
                        .h(18.)
                        .center()
                        .child(label(&item.name, 12., 460., MUTED)),
                );
            if v.unsent.is_some() {
                let path = item.path.clone();
                cell = cell.child(
                    attach::remove(&format!("viewer-remove-{i}"), &item.name)
                        .absolute(TILE.0 - 14., -6.)
                        .group_opacity(0., 1.)
                        .on_press(move |s: &mut State| s.take_out(&path)),
                )
            }
            line = line.child(cell)
        }
        grid = grid.child(line)
    }
    scroll("viewer-grid").w_full().h(window.1 - BAR).child(
        col()
            .w_full()
            .min_h(window.1 - BAR)
            .px(left.max(0.))
            .pt(top - BAR)
            .pb(24.)
            .child(grid),
    )
}
/// What the files are, together.
fn counted(items: &[Item]) -> String {
    let what = if items.iter().all(Item::is_image) {
        "picture"
    } else {
        "file"
    };
    match items.len() {
        1 => format!("1 {what}"),
        n => format!("{n} {what}s"),
    }
}
fn all(s: &State, v: &Viewer, window: (f32, f32)) -> El {
    let under = match (&v.unsent, v.items.first()) {
        (Some(_), _) => "Not sent yet",
        (None, Some(i)) => &i.about,
        _ => "",
    };
    let mut names = col()
        .w(0.)
        .grow(1.)
        .min_w(0.)
        .gap(1.)
        .child(label(counted(&v.items), 13.5, 560., WHITE).w_full());
    if !under.is_empty() {
        names = names.child(label(under, 12., 450., MUTED).w_full())
    }
    let bar = line()
        .w_full()
        .h(BAR)
        .pl(88.)
        .pr(14.)
        .gap(6.)
        .child(names)
        .child(
            tool_with("viewer-close", "Close", &CLOSE)
                .autofocus()
                .on_press(|s: &mut State| s.shut()),
        );
    col()
        .key("viewer-all")
        .role("dialog")
        .label(counted(&v.items))
        .w_full()
        .h_full()
        .modal(false, |s: &mut State| s.shut())
        .on_key_preview(key)
        .child(bar)
        .child(spread(s, v, window, false))
}
/// A gallery that was just closed, while its pictures go back.
pub(super) fn leaving(s: &State, v: &Viewer, cx: &Cx<State>) -> El {
    let window = cx.window_size();
    col()
        .key("viewer-all")
        .absolute(0., 0.)
        .w_full()
        .h_full()
        .child(el().w_full().h(BAR))
        .child(spread(s, v, window, true))
}
/// What is behind it, and the page. Two pieces, so each leaves in its own way: the shade fades
/// while the pictures go back to where they were pressed.
fn over(page: El) -> [El; 2] {
    let shade = el()
        .key("viewer-shade")
        .absolute(0., 0.)
        .w_full()
        .h_full()
        .backdrop_blur(28.)
        .fill(ink(0x0b0b0d).alpha(0.97))
        .transition(rune::Transition::opacity());
    [shade, page.absolute(0., 0.)]
}
pub(super) fn overlay(s: &State, v: &Viewer, cx: &Cx<State>) -> [El; 2] {
    let window = cx.window_size();
    if v.grid {
        return over(all(s, v, window));
    }
    let room = stage(window, v.items.len());
    let many = v.items.len() > 1;
    let Some(item) = v.items.get(v.at) else {
        return over(el());
    };
    let mut about: Vec<&str> = vec![&item.about, &item.name];
    about.retain(|w| !w.is_empty() && *w != item.summary);
    let mut bar = line()
        .w_full()
        .h(BAR)
        // Clear of the window's buttons.
        .pl(88.)
        .pr(14.)
        .gap(6.)
        .child(
            col()
                .w(0.)
                .grow(1.)
                .shrink()
                .min_w(0.)
                .gap(1.)
                .child(label(&item.summary, 13.5, 560., WHITE).w_full())
                .child(label(about.join("  ·  "), 12., 450., MUTED).w_full()),
        );
    if v.zoom > 1.01 {
        bar = bar.child(
            button(
                line().h(28.).px(10.).child(label(
                    format!("{:.0}%", v.zoom * 100.),
                    12.,
                    500.,
                    WHITE,
                )),
                "viewer-fit",
                "Show the whole picture",
                false,
            )
            .radius(14.)
            .fill(veil(0.08))
            .on_press(move |s: &mut State, tx: &mut Tx| {
                s.zoom_by(0., room[0] / 2., room[1] / 2., room, tx)
            }),
        )
    }
    if many {
        bar = bar.child(
            label(
                format!("{} of {}", v.at + 1, v.items.len()),
                12.,
                480.,
                MUTED,
            )
            .px(6.),
        );
        bar = bar.child(tool_with("viewer-grid-open", "Show all", &GRID).on_press(
            |s: &mut State, tx: &mut Tx| {
                let from = pressed(s, tx);
                if let Some(v) = &mut s.viewer {
                    (v.grid, v.from) = (true, from);
                    for i in v.items.clone().iter().filter(|i| i.is_image()) {
                        s.want_picture(i.path.clone())
                    }
                }
            },
        ))
    }
    if item.is_image() {
        let (path, name) = (item.path.clone(), item.name.clone());
        bar = bar.child(
            tool_with("viewer-save", "Save this picture…", &SAVE).on_press(
                move |_: &mut State, tx: &mut Tx| {
                    let path = path.clone();
                    tx.save_file(
                        rune::FileDialogOptions {
                            file_name: Some(name.clone()),
                            ..Default::default()
                        },
                        move |s: &mut State, answer, _| {
                            if let Ok(Some(to)) = answer {
                                s.send(Command::Keep(path, to))
                            }
                        },
                    )
                },
            ),
        )
    } else if let Some(data) = s.slices.get(&item.path) {
        let all: Vec<String> = rows(&data["lines"])
            .iter()
            .map(|l| field(l, "text").to_owned())
            .collect();
        bar = bar.child(
            tool_with("viewer-copy", "Copy the text", &COPY)
                .on_press(move |_: &mut State, tx: &mut Tx| tx.copy(all.join("\n"))),
        )
    }
    bar = bar.child(
        tool_with("viewer-close", "Close", &CLOSE)
            .autofocus()
            .on_press(|s: &mut State| s.shut()),
    );
    let content = if item.is_image() {
        match shown(&v.sharp, &s.pictures, &item.path) {
            Some(p) => {
                let size = fit(p.size(), room);
                let (w, h) = (size[0] * v.zoom, size[1] * v.zoom);
                let zoomed = v.zoom > 1.01;
                row()
                    .key("viewer-stage")
                    .size(room[0], room[1])
                    .scroll_xy()
                    .on_scroll_offset_state(|s: &mut State, at, _| {
                        if let Some(v) = &mut s.viewer {
                            v.offset = at.offset
                        }
                    })
                    .child(
                        row().size(w.max(room[0]), h.max(room[1])).center().child(
                            el().size(w, h)
                                .matched(format!("look-{}", item.path))
                                .radius(if zoomed { 0. } else { 10. })
                                .pixels_fit(p, rune::SurfaceFit::Stretch)
                                .role("image")
                                .label(item.summary.clone()),
                        ),
                    )
                    .on_double_press(move |s: &mut State, tx: &mut Tx| {
                        let to = if s.viewer.as_ref().is_some_and(|v| v.zoom > 1.01) {
                            0.
                        } else {
                            2.5
                        };
                        let (x, y) = pressed(s, tx);
                        let at = ((x * window.0) - SIDE, (y * window.1) - BAR);
                        s.zoom_by(to, at.0, at.1, room, tx)
                    })
                    .on_magnify(move |s: &mut State, e: rune::MagnifyEvent, tx: &mut Tx| {
                        s.zoom_by(1. + e.delta, e.x, e.y, room, tx);
                        true
                    })
            }
            None if matches!(s.pictures.get(&item.path), Some(Picture::Gone)) => row()
                .size(room[0], room[1])
                .center()
                .child(sub("This picture can't be shown.")),
            None => row().size(room[0], room[1]).center().child(sub("Opening…")),
        }
    } else if item.is_text() {
        reading(s, item, room)
    } else {
        row()
            .size(room[0], room[1])
            .center()
            .child(sub("There is no preview for this kind of file."))
    };
    // It comes from where it was pressed and goes back there.
    let from = rune::Vec2 {
        x: v.from.0,
        y: v.from.1,
    };
    let lift =
        rune::Transition::scale_anchor(0.55, from).springs(rune::SpringPair::new(PUSH, PUSH));
    let mut middle = row().w_full().h(room[1]).items_center();
    middle = middle
        .child(row().w(SIDE).center().children(many.then(|| {
            round("viewer-previous", "Previous", &LEFT_ARROW).on_press(|s: &mut State| s.step(-1))
        })))
        .child(
            col()
                .key(format!("viewer-{}", v.at))
                .w(room[0])
                .h(room[1])
                .child(content),
        )
        .child(row().w(SIDE).center().children(many.then(|| {
            round("viewer-next", "Next", &RIGHT_ARROW).on_press(|s: &mut State| s.step(1))
        })));
    let mut page = col()
        .key("viewer")
        .role("dialog")
        .label(item.summary.clone())
        .w_full()
        .h_full()
        .modal(false, |s: &mut State| s.shut())
        .on_key_preview(key)
        .transition(lift)
        .child(bar)
        .child(middle);
    if many {
        let mut strip = row().gap(8.).px(16.).items_center();
        for (i, one) in v.items.iter().enumerate() {
            let on = i == v.at;
            strip = strip.child(
                button(
                    thumb(s, one, 60., 42.),
                    format!("viewer-item-{i}"),
                    if one.is_image() {
                        one.summary.clone()
                    } else {
                        one.name.clone()
                    },
                    on,
                )
                .radius(8.)
                .continuous_corners()
                .opacity(if on { 1. } else { 0.55 })
                .border(1.5, if on { ink(WHITE) } else { veil(0.) })
                .on_press(move |s: &mut State| s.look_at(i)),
            )
        }
        page = page.child(
            row()
                .w_full()
                .h(STRIP)
                .center()
                .child(strip.key("viewer-strip").scroll_x().max_w(window.0)),
        )
    }
    over(page)
}
fn tool_with(key: &str, name: &str, glyph: &'static Icon) -> El {
    button(
        row()
            .size(32., 32.)
            .center()
            .child(icon(glyph, 17.).color(ink(WHITE))),
        key,
        name,
        false,
    )
    .radius(16.)
}
