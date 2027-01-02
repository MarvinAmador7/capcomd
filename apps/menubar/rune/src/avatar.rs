//! Rune rendering for the shared bot/1 catalog's 14 × 14 tab size.
//! Keep slot order, compatibility and shading in sync with packages/bot-avatar.
use crate::{
    field,
    mood::{self, Art, Mood},
    rows,
};
use rune::{Color, El, el};
use serde_json::Value;
use std::{collections::HashMap, ops::Range, sync::LazyLock};

static CATALOG: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../../packages/bot-avatar/fixtures/catalog.json"
    ))
    .expect("bot catalog")
});
const SLOTS: [&str; 9] = [
    "palette",
    "antenna",
    "accessory",
    "head",
    "ears",
    "screen",
    "eyes",
    "mouth",
    "blush",
];

fn score(key: &str) -> u32 {
    let mut h = key.bytes().fold(0x811c9dc5u32, |h, b| {
        (h ^ u32::from(b)).wrapping_mul(0x01000193)
    });
    h = (h ^ (h >> 16)).wrapping_mul(0x85ebca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2ae35);
    h ^ (h >> 16)
}
fn accepts(part: &Value, slot: &str, other: &Value) -> bool {
    let required = &part["requires"][slot];
    (required.is_null() || rows(required).contains(&other["id"]))
        && !rows(&part["excludes"][slot]).contains(&other["id"])
}
fn pick(seed: &str, role: &str) -> Parts {
    let mut parts = HashMap::new();
    for slot in SLOTS {
        let mut best = None;
        for v in rows(&CATALOG["slots"][slot]) {
            if parts.iter().any(|(&s, &p): (&&str, &&Value)| {
                !accepts(p, slot, v)
                    || !accepts(v, s, p)
                    || rows(&p["occupies"])
                        .iter()
                        .any(|key| rows(&v["occupies"]).contains(key))
            }) {
                continue;
            }
            let weight = v["roles"][role]
                .as_u64()
                .or_else(|| v["weight"].as_u64())
                .unwrap_or(4);
            for i in 0..weight {
                let rank = score(&format!("{seed}\x1f{slot}\x1f{}\x1f{i}", field(v, "id")));
                if best.is_none_or(|(n, _)| rank > n) {
                    best = Some((rank, v))
                }
            }
        }
        parts.insert(slot, best.expect("valid bot slot").1);
    }
    parts
}
fn part(slot: &str, id: &str) -> Option<&'static Value> {
    rows(&CATALOG["slots"][slot])
        .iter()
        .find(|p| p["id"] == *id)
}
fn fits(parts: &Parts, slot: &str, v: &Value) -> bool {
    parts.iter().filter(|(s, _)| **s != slot).all(|(s, p)| {
        accepts(p, slot, v)
            && accepts(v, s, p)
            && !rows(&p["occupies"])
                .iter()
                .any(|key| rows(&v["occupies"]).contains(key))
    })
}
/// A whole face: a part for every slot, all of which go together.
#[derive(Clone)]
pub struct Look(Parts);
/// What the builder shows at once. A hat, an antenna and a bow are one choice: what it has on top.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Tab {
    Head,
    Eyes,
    Mouth,
    Top,
    Ears,
    Visor,
}
impl Tab {
    pub const ALL: [(Tab, &str); 6] = [
        (Tab::Head, "Head"),
        (Tab::Eyes, "Eyes"),
        (Tab::Mouth, "Mouth"),
        (Tab::Top, "Top"),
        (Tab::Ears, "Ears"),
        (Tab::Visor, "Visor"),
    ];
    /// Is what differs too small to see on a whole head?
    pub fn close(self) -> bool {
        matches!(self, Tab::Eyes | Tab::Mouth | Tab::Visor)
    }
}
pub struct Choice {
    pub id: String,
    pub name: String,
    pub on: bool,
    /// The face it makes, with whatever had to give way.
    pub look: Look,
}
impl Look {
    pub fn new(seed: &str, role: &str) -> Look {
        Look(pick(seed, role))
    }
    /// The face of an agent or a profile: drawn from its seed, with the parts somebody chose for it. A part this
    /// catalog doesn't have, or that can't go with the others, is left to the seed.
    pub fn of(v: &Value) -> Look {
        let (seed, role) = looks(v);
        let look = Look::new(seed, role);
        let given = &v["avatarParts"];
        let read;
        let chosen = match given.as_str() {
            Some(text) => {
                read = serde_json::from_str(text).unwrap_or(Value::Null);
                &read
            }
            None => given,
        };
        let Some(chosen) = chosen.as_object().filter(|c| !c.is_empty()) else {
            return look;
        };
        let mut parts = look.0.clone();
        let mut kept = vec![];
        for slot in SLOTS {
            if let Some(p) = chosen
                .get(slot)
                .and_then(Value::as_str)
                .and_then(|id| part(slot, id))
            {
                parts.insert(slot, p);
                kept.push(slot)
            }
        }
        Look(parts).settled(&kept).unwrap_or(look)
    }
    /// Whatever no longer fits gives way to the first part that does, except the ones to keep.
    fn settled(mut self, keep: &[&str]) -> Option<Look> {
        for slot in SLOTS {
            if keep.contains(&slot) || fits(&self.0, slot, self.0[slot]) {
                continue;
            }
            if let Some(p) = rows(&CATALOG["slots"][slot])
                .iter()
                .find(|p| fits(&self.0, slot, p))
            {
                self.0.insert(slot, p);
            }
        }
        SLOTS
            .iter()
            .all(|slot| fits(&self.0, slot, self.0[slot]))
            .then_some(self)
    }
    pub fn with(&self, slot: &'static str, id: &str) -> Look {
        let mut parts = self.0.clone();
        let Some(p) = part(slot, id) else {
            return self.clone();
        };
        parts.insert(slot, p);
        Look(parts).settled(&[slot]).unwrap_or_else(|| self.clone())
    }
    fn id(&self, slot: &str) -> &'static str {
        field(self.0[slot], "id")
    }
    /// As a profile's file keeps it.
    pub fn json(&self) -> String {
        let all: serde_json::Map<_, _> = SLOTS
            .iter()
            .map(|s| ((*s).to_owned(), self.id(s).into()))
            .collect();
        Value::Object(all).to_string()
    }
    /// Would somebody mix these two up? (packages/bot-avatar `distinct`.)
    pub fn like(&self, other: &Look) -> bool {
        let differs = |s: &str| self.id(s) != other.id(s);
        let n = [
            differs("head"),
            differs("eyes"),
            differs("antenna") || differs("accessory"),
            differs("screen"),
            differs("ears"),
        ]
        .into_iter()
        .filter(|d| *d)
        .count();
        n < if differs("palette") { 1 } else { 3 }
    }
    /// Every colour: its id, its name, the two that show, and whether it is this one's.
    pub fn colours(&self) -> Vec<(&'static str, &'static str, u32, u32, bool)> {
        rows(&CATALOG["slots"]["palette"])
            .iter()
            .map(|p| {
                let c = &p["colors"];
                (
                    field(p, "id"),
                    field(p, "label"),
                    hex(&c["body1"]),
                    hex(&c["accent1"]),
                    p["id"] == *self.id("palette"),
                )
            })
            .collect()
    }
    /// One thing on top, or nothing.
    fn topped(&self, slot: &'static str, id: &str) -> Look {
        self.with("accessory", "none")
            .with("antenna", "none")
            .with(slot, id)
    }
    pub fn options(&self, tab: Tab) -> Vec<Choice> {
        let all = |slot: &'static str| {
            rows(&CATALOG["slots"][slot])
                .iter()
                .map(move |p| (slot, field(p, "id"), field(p, "label")))
        };
        let one = |slot: &'static str| {
            all(slot)
                .map(|(slot, id, name)| Choice {
                    id: id.to_owned(),
                    name: name.to_owned(),
                    on: self.id(slot) == id,
                    look: self.with(slot, id),
                })
                .collect()
        };
        match tab {
            Tab::Head => one("head"),
            Tab::Eyes => one("eyes"),
            Tab::Mouth => one("mouth"),
            Tab::Ears => one("ears"),
            Tab::Visor => all("screen")
                .flat_map(|(_, id, name)| {
                    [("on", " with blush"), ("none", "")].map(|(blush, with)| Choice {
                        id: format!("{id}-{blush}"),
                        name: format!("{name}{with}"),
                        on: self.id("screen") == id && self.id("blush") == blush,
                        look: self.with("screen", id).with("blush", blush),
                    })
                })
                .collect(),
            Tab::Top => {
                let worn = match self.id("accessory") {
                    "none" => ("antenna", self.id("antenna")),
                    id => ("accessory", id),
                };
                [("antenna", "none", "Nothing")]
                    .into_iter()
                    // A crown and a flag say planner and lead.
                    .chain(
                        all("antenna")
                            .filter(|(_, id, _)| !matches!(*id, "none" | "crown" | "flag")),
                    )
                    .chain(all("accessory").filter(|(_, id, _)| *id != "none"))
                    .map(|(slot, id, name)| Choice {
                        id: format!("{slot}-{id}"),
                        name: name.to_owned(),
                        on: worn == (slot, id),
                        look: if worn == (slot, id) {
                            self.clone()
                        } else {
                            self.topped(slot, id)
                        },
                    })
                    .collect()
            }
        }
    }
    /// All of it, not moving.
    fn drawn(&self, mood: Mood) -> [u32; 196] {
        let script = mood.script();
        let mut out = paint(&self.0, &["head", "ears", "blush"], None);
        for layer in [
            paint(&self.0, &["eyes"], script.eyes),
            paint(&self.0, &["mouth"], script.mouth),
            paint(&self.0, &["antenna", "accessory"], None),
        ] {
            for (under, over) in out.iter_mut().zip(layer) {
                if over & 255 != 0 {
                    *under = over
                }
            }
        }
        out
    }
    pub fn still(&self, cell: f32, mood: Mood) -> El {
        avatar(&self.drawn(mood), cell)
    }
    /// Only the visor and what frames it.
    pub fn close_up(&self, cell: f32) -> El {
        window(&self.drawn(Mood::Rest), cell, 2..12, 6..13)
    }
}
/// The dots of a face, for a page to draw: 14 by 14, each `rrggbbaa`.
pub fn dots(v: &Value) -> String {
    let all = [
        "head",
        "ears",
        "blush",
        "eyes",
        "mouth",
        "antenna",
        "accessory",
    ];
    paint(&Look::of(v).0, &all, None)
        .iter()
        .map(|c| format!("{c:08x}"))
        .collect()
}
fn hex(v: &Value) -> u32 {
    u32::from_str_radix(v.as_str().unwrap_or("").trim_start_matches('#'), 16).unwrap_or_default()
}
type Parts = HashMap<&'static str, &'static Value>;
#[cfg(test)]
fn pixels(seed: &str, role: &str) -> [u32; 196] {
    paint(
        &pick(seed, role),
        &[
            "head",
            "ears",
            "blush",
            "eyes",
            "mouth",
            "antenna",
            "accessory",
        ],
        None,
    )
}
/// Draws the named parts, the first of them with `art` when it is given instead of its own.
fn paint(parts: &Parts, only: &[&str], art: Option<Art>) -> [u32; 196] {
    let own = |slot: &str| match art {
        Some(art) => art.iter().map(|r| (*r).to_owned()).collect(),
        None => rows(&parts[slot]["art"]["xs"]["rows"])
            .iter()
            .map(|r| r.as_str().unwrap_or("").to_owned())
            .collect::<Vec<_>>(),
    };
    let pal = &parts["palette"]["colors"];
    let screen = parts["screen"];
    let metal = &CATALOG["constants"];
    let mut pixels = [0; 196];
    let mut draw = |slot: &str, place: &str, mirror: bool| {
        if !only.contains(&slot) {
            return;
        }
        let art = &parts[slot]["art"]["xs"];
        let lines = own(slot);
        let point = &parts["head"]["art"]["xs"]["anchors"][place];
        let coord = |v: &Value, i: usize| v.get(i).and_then(Value::as_i64).unwrap_or_default();
        let scale = |n: i64, total: i64| if total > 1 { n * 16 / (total - 1) } else { 8 };
        for (r, line) in lines.iter().enumerate() {
            let w = line.len() as i64;
            for (c, code) in line.char_indices() {
                if code == '.' {
                    continue;
                }
                let c = if mirror { w - 1 - c as i64 } else { c as i64 };
                let r = r as i64;
                let ax = coord(&art["anchor"], 0);
                let x = 1 + coord(point, 0) + c - if mirror { w - ax } else { ax };
                let y = 4 + coord(point, 1) + r - coord(&art["anchor"], 1);
                if !(0..14).contains(&x) || !(0..14).contains(&y) {
                    continue;
                }
                let tone = match 2 * scale(r, lines.len() as i64) + scale(c, w) {
                    ..=5 => 0,
                    40.. => 2,
                    _ => 1,
                };
                let color = match code {
                    'B' => &pal[format!("body{tone}")],
                    'b' => &pal["body2"],
                    'H' => &pal["body0"],
                    'A' => &pal[format!("accent{tone}")],
                    'a' => &pal["accent2"],
                    'T' => &pal["trim0"],
                    't' => &pal["trim1"],
                    'P' => &pal["deep"],
                    'L' => &pal["plateInk"],
                    'G' => &metal[format!("metal{tone}")],
                    'g' => &metal["metal2"],
                    'W' => &metal["white"],
                    'I' => &metal["ink"],
                    'F' => &metal["flame"],
                    _ => {
                        let k = code.to_string();
                        screen["colorsXs"].get(&k).unwrap_or(&screen["colors"][k])
                    }
                };
                pixels[(y * 14 + x) as usize] = hex(color) << 8 | 255;
            }
        }
    };
    draw("head", "", false);
    draw("ears", "earL", false);
    draw("ears", "earR", true);
    for slot in ["blush", "eyes", "mouth"] {
        draw(slot, "visor", false)
    }
    draw("antenna", "top", false);
    draw(
        "accessory",
        parts["accessory"]["attach"].as_str().unwrap_or("top"),
        false,
    );
    pixels
}
pub fn bot(v: &Value) -> El {
    feeling(v, 1.5, Mood::Rest)
}
/// The seed and role that decide how a bot looks.
fn looks(v: &Value) -> (&str, &'static str) {
    // One face per profile, wherever it works: the seed it was given, else its name.
    let profile = ["profile", "name"]
        .iter()
        .map(|k| field(v, k))
        .find(|n| !n.is_empty())
        .unwrap_or("");
    let seed = [field(v, "avatarSeed"), profile, field(v, "id")]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or("");
    let role = match profile {
        "planner" => "planner",
        "critic" | "reviewer" => "critic",
        "lead" => "lead",
        _ => "worker",
    };
    (seed, role)
}
/// The colour of a bot, light enough to write its name in.
pub fn tint(v: &Value) -> u32 {
    hex(&Look::of(v).0["palette"]["colors"]["body0"])
}
/// A bot's face, showing `mood`.
pub fn feeling(v: &Value, cell: f32, mood: Mood) -> El {
    let (seed, _) = looks(v);
    let Look(parts) = Look::of(v);
    let script = mood.script();
    let loops = mood::loops(mood, score(seed) as u8);
    let moving = |el: El, spec: Option<rune::LoopSpec>| match spec {
        Some(spec) => el.looping(spec),
        None => el,
    };
    let layer = |name: &str| el().size(14. * cell, 14. * cell).absolute(0., 0.).key(name);
    let feature = |name: &str, slot: &str, art: Option<Art>| {
        let mut out = layer(name);
        for (i, (x, y, color)) in spots(&paint(&parts, &[slot], art), slot == "eyes")
            .into_iter()
            .enumerate()
        {
            out = out.child(
                el().key(format!("{name}-{i}"))
                    .size(cell, cell)
                    .absolute(x as f32 * cell, y as f32 * cell)
                    .fill(Color::srgba(color)),
            )
        }
        out
    };
    let mut gaze = layer("gaze").child(moving(feature("eyes", "eyes", script.eyes), loops.awake));
    if loops.shut.is_some() {
        let lids = feature("lids", "eyes", Some(mood::CLOSED));
        gaze = gaze.child(moving(lids, loops.shut))
    }
    let height = layer("height").child(moving(gaze, loops.across));
    let mut look = layer("look")
        .clip_x()
        .child(moving(height, loops.down))
        .child(moving(feature("mouth", "mouth", script.mouth), loops.quiet));
    if let Some(open) = script.open {
        look = look.child(moving(feature("open", "mouth", Some(open)), loops.speak))
    }
    let front = avatar(&paint(&parts, &["antenna", "accessory"], None), cell);
    let body = layer("body")
        .child(avatar(
            &paint(&parts, &["head", "ears", "blush"], None),
            cell,
        ))
        .child(look)
        .child(front.absolute(0., 0.));
    el().size(14. * cell, 14. * cell)
        .child(moving(body, loops.body))
}
/// The pixels of a feature, always as many: when the mood changes, each one travels to its new
/// place, so an expression turns into the next instead of being swapped for it.
fn spots(pixels: &[u32; 196], pair: bool) -> Vec<(usize, usize, u32)> {
    let all: Vec<_> = (0..196)
        .filter(|i| pixels[*i] & 255 != 0)
        .map(|i| (i % 14, i / 14, pixels[i]))
        .collect();
    let fill = |side: Vec<(usize, usize, u32)>, n: usize| -> Vec<_> {
        side.iter()
            .copied()
            .cycle()
            .take(if side.is_empty() {
                0
            } else {
                n.max(side.len())
            })
            .collect()
    };
    if pair {
        let (left, right) = all.into_iter().partition(|(x, ..)| *x < 7);
        [fill(left, 6), fill(right, 6)].concat()
    } else {
        fill(all, 6)
    }
}
#[cfg(test)]
#[test]
fn faces_match_shared_golden_pixels() {
    let fixtures: Value = serde_json::from_str(include_str!(
        "../../../../packages/bot-avatar/fixtures/golden/bots.json"
    ))
    .unwrap();
    for case in rows(&fixtures["cases"]) {
        let seed = field(case, "seed");
        let role = field(case, "role");
        let actual = pixels(seed, role);
        let sample = &case["sizes"]["xs"];
        for (r, row) in rows(&sample["rows"]).iter().enumerate() {
            for (c, key) in row.as_str().unwrap().chars().enumerate() {
                let expected = key
                    .to_digit(36)
                    .map(|i| hex(&sample["palette"][i as usize]) << 8 | 255)
                    .unwrap_or_default();
                assert_eq!(actual[r * 14 + c], expected, "{seed} ({c},{r})");
            }
        }
    }
}
fn avatar(pixels: &[u32], cell: f32) -> El {
    window(pixels, cell, 0..14, 0..14)
}
/// The part of a face inside these columns and rows.
fn window(pixels: &[u32], cell: f32, cols: Range<usize>, lines: Range<usize>) -> El {
    let mut face = el().size(cols.len() as f32 * cell, lines.len() as f32 * cell);
    // Merge runs of equal colors so one row needs only a handful of quads.
    for (y, row) in pixels.as_chunks::<14>().0[lines].iter().enumerate() {
        let row = &row[cols.clone()];
        let mut x = 0;
        while x < row.len() {
            let color = row[x];
            let start = x;
            while x < row.len() && row[x] == color {
                x += 1;
            }
            if color & 255 != 0 {
                face = face.child(
                    el().size((x - start) as f32 * cell, cell)
                        .absolute(start as f32 * cell, y as f32 * cell)
                        .fill(Color::srgba(color)),
                );
            }
        }
    }
    face
}
#[cfg(test)]
#[test]
fn a_part_swapped_by_hand_leaves_what_the_shared_engine_leaves() {
    let fixtures: Value = serde_json::from_str(include_str!(
        "../../../../packages/bot-avatar/fixtures/golden/bots.json"
    ))
    .unwrap();
    let swaps = rows(&fixtures["swaps"]);
    assert!(swaps.len() > 200);
    for case in swaps {
        let before = Look::new(field(case, "seed"), "worker");
        let slot = SLOTS.into_iter().find(|s| case["slot"] == **s).unwrap();
        let after = before.with(slot, field(case, "part"));
        let parts: Vec<_> = SLOTS.iter().map(|s| after.id(s)).collect();
        assert_eq!(parts.join(" "), field(case, "parts"), "{case}");
        assert_eq!(!before.like(&after), case["distinct"] == true, "{case}");
        // What is kept in a file is the same face again.
        let kept = serde_json::json!({"name":"else","avatarParts":after.json()});
        assert_eq!(Look::of(&kept).json(), after.json());
    }
}
#[cfg(test)]
#[test]
fn chosen_parts_lie_over_the_seed_and_an_unknown_one_is_left_to_it() {
    let seeded = Look::new("nova", "worker");
    let of = |parts: Value| Look::of(&serde_json::json!({"name":"nova","avatarParts":parts}));
    for nothing in [Value::Null, "".into(), "{}".into(), serde_json::json!({})] {
        assert_eq!(of(nothing).json(), seeded.json());
    }
    let one = of(serde_json::json!({"eyes":"wide","mouth":"from-a-newer-capcomd"}));
    assert_eq!(one.json(), seeded.with("eyes", "wide").json());
    // Two hats can't both be worn: the file is wrong, and the face is still one that can be drawn.
    let both = of(serde_json::json!({"antenna":"ball","accessory":"cap"}));
    assert_eq!(both.json(), seeded.json());
    // Every tile makes a face that can be drawn, and says which one is worn.
    for (tab, name) in Tab::ALL {
        let all = seeded.options(tab);
        assert_eq!(all.iter().filter(|o| o.on).count(), 1, "{name}");
        for o in all {
            assert!(o.look.clone().settled(&SLOTS).is_some(), "{name} {}", o.id);
            assert!(o.look.options(tab).iter().any(|p| p.on && p.id == o.id));
        }
    }
}
