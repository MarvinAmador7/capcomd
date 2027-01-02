//! What a face shows of what its agent is doing: where it looks, when it blinks, how its mouth and
//! body move. Everything steps in whole pixels of the art. The first pose of every loop reads on
//! its own, because Reduce Motion holds it.
use crate::{
    field,
    model::{State, find},
    rows,
};
use rune::{Easing, LoopSpec};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Mood {
    /// Its own face, at rest.
    #[default]
    Rest,
    /// Getting up: its machine and workspace are being prepared.
    /// Looks up and around.
    Think,
    /// Eyes run along a line and jump back.
    Read,
    /// Looks down at its hands.
    Write,
    Talk,
    /// Glances about while someone else works.
    Wait,
    /// Looks at you and hops: it needs an answer.
    Ask,
    /// Just finished.
    Cheer,
    Pleased,
    Upset,
    Asleep,
}
pub type Art = &'static [&'static str];
/// One mood: its art (none keeps the bot's own) and its timetable, in seconds and art pixels.
pub struct Script {
    pub eyes: Option<Art>,
    pub mouth: Option<Art>,
    /// The mouth it alternates with while it talks.
    pub open: Option<Art>,
    period: f64,
    gaze: &'static [(f64, f32, f32)],
    blinks: &'static [(f64, f64)],
    words: &'static [(f64, f64)],
    body: &'static [(f64, f32)],
}
const STILL: Script = Script {
    eyes: None,
    mouth: None,
    open: None,
    period: 0.,
    gaze: &[],
    blinks: &[],
    words: &[],
    body: &[],
};
const ROUND: Art = &["", ".eE..eE.", ".EE..EE."];
const WIDE: Art = &["", ".eE..eE.", ".EE..EE.", ".EE..EE."];
pub const CLOSED: Art = &["", "", ".EE..EE."];
const HAPPY: Art = &["", ".E....E.", "E.E..E.E"];
const WORRIED: Art = &["", "..E..E..", ".E....E."];
const SMALL: Art = &["", "", "", "", "...MM..."];
const FLAT: Art = &["", "", "", "", "..MMMM.."];
const GRIN: Art = &["", "", "", "..MMMM..", "...MM..."];
const FROWN: Art = &["", "", "", "...MM...", "..M..M.."];

impl Mood {
    pub fn script(self) -> Script {
        match self {
            Mood::Rest => STILL,
            Mood::Think => Script {
                eyes: Some(ROUND),
                mouth: Some(SMALL),
                period: 5.2,
                gaze: &[(0., 0., -1.), (1.7, -1., 0.), (2.4, 0., -1.), (4., 1., 0.)],
                blinks: &[(1.62, 1.76), (3.95, 4.08)],
                ..STILL
            },
            Mood::Read => Script {
                eyes: Some(ROUND),
                period: 3.6,
                gaze: &[
                    (0., -1., 0.),
                    (0.5, 0., 0.),
                    (1., 1., 0.),
                    (1.6, -1., 0.),
                    (2.1, 0., 0.),
                    (2.6, 1., 0.),
                ],
                blinks: &[(3.3, 3.42)],
                ..STILL
            },
            Mood::Write => Script {
                eyes: Some(ROUND),
                mouth: Some(FLAT),
                period: 3.,
                gaze: &[
                    (0., 0., 1.),
                    (0.3, 1., 1.),
                    (0.6, -1., 1.),
                    (0.9, 0., 1.),
                    (1.2, 1., 1.),
                    (1.5, -1., 1.),
                    (1.8, 0., 1.),
                    // A look up at what it wrote.
                    (2.1, 0., 0.),
                ],
                blinks: &[(2.5, 2.62)],
                ..STILL
            },
            Mood::Talk => Script {
                eyes: Some(ROUND),
                mouth: Some(SMALL),
                open: Some(GRIN),
                period: 2.8,
                words: &[
                    (0.1, 0.24),
                    (0.36, 0.56),
                    (0.68, 0.8),
                    (1.1, 1.3),
                    (1.42, 1.54),
                    (1.66, 1.9),
                    (2.3, 2.46),
                ],
                blinks: &[(0.92, 1.04), (2.56, 2.68)],
                ..STILL
            },
            Mood::Wait => Script {
                eyes: Some(ROUND),
                mouth: Some(FLAT),
                period: 6.4,
                gaze: &[(0., 1., 0.), (2.4, 0., 0.), (3.6, -1., 0.), (5.2, 0., 0.)],
                blinks: &[(2.3, 2.5), (5.1, 5.3)],
                ..STILL
            },
            Mood::Ask => Script {
                eyes: Some(WIDE),
                mouth: Some(SMALL),
                period: 3.2,
                blinks: &[(1.5, 1.62), (1.76, 1.88)],
                body: &[(0., 0.), (0.4, -2.), (0.52, 0.), (0.66, -1.), (0.76, 0.)],
                ..STILL
            },
            Mood::Cheer => Script {
                eyes: Some(HAPPY),
                mouth: Some(GRIN),
                // Longer than a cheer lasts: it hops once through.
                period: 1.5,
                body: &[(0., 0.), (0.08, -2.), (0.24, 0.), (0.4, -2.), (0.56, 0.)],
                ..STILL
            },
            Mood::Pleased => Script {
                eyes: Some(HAPPY),
                ..STILL
            },
            Mood::Upset => Script {
                eyes: Some(WORRIED),
                mouth: Some(FROWN),
                ..STILL
            },
            Mood::Asleep => Script {
                eyes: Some(CLOSED),
                mouth: Some(SMALL),
                ..STILL
            },
        }
    }
}

/// The loops of one mood, ready for the renderer. All are slides in steps: the window sleeps until
/// the next step is due, where a keyframe sequence would redraw it many times a second.
#[derive(Clone, Copy, Default)]
pub struct Loops {
    pub across: Option<LoopSpec>,
    pub down: Option<LoopSpec>,
    pub awake: Option<LoopSpec>,
    pub shut: Option<LoopSpec>,
    pub quiet: Option<LoopSpec>,
    pub speak: Option<LoopSpec>,
    pub body: Option<LoopSpec>,
}
/// Kept for good: the renderer borrows the timetables, and there are only a few of them.
type Kept = HashMap<(Mood, u8), Loops>;
static LOOPS: LazyLock<Mutex<Kept>> = LazyLock::new(Mutex::default);
/// How far a slide reaches to each side of its calm place, in art pixels.
const REACH: f32 = 2.;
/// The width and height of the art, in its pixels.
const ART: f32 = 14.;

/// `pace` tells bots apart, so a team never blinks in step.
pub fn loops(mood: Mood, pace: u8) -> Loops {
    let mut kept = LOOPS.lock().unwrap_or_else(|e| e.into_inner());
    *kept.entry((mood, pace % 4)).or_insert_with(|| {
        let script = mood.script();
        if script.period == 0. {
            return Loops::default();
        }
        let period = script.period * [1., 1.09, 0.94, 1.17][pace as usize % 4];
        // Holds each place until the next one is due, and sleeps meanwhile. Its middle, where
        // Reduce Motion rests, is the first place.
        let slide = |places: Vec<(f64, f32)>, axis: usize, reach: f32| {
            let calm = places.first()?.1;
            if places.iter().all(|p| p.1 == 0.) {
                return None;
            }
            let level = |v: f32| (v - calm + reach) / (2. * reach);
            let mut stops: Vec<[f32; 2]> = vec![[0., level(calm)]];
            for pair in places.windows(2) {
                let at = (pair[1].0 / script.period) as f32;
                stops.push([at - 0.00001, level(pair[0].1)]);
                stops.push([at, level(pair[1].1)]);
            }
            stops.push([1., stops[stops.len() - 1][1]]);
            // A slide is measured in the size of the art.
            let end = |side: f32| {
                let mut out = [0.; 2];
                out[axis] = (calm + side * reach) / ART;
                out
            };
            let curve = Easing::Piecewise(Box::leak(stops.into_boxed_slice()));
            Some(LoopSpec::slide(period, end(-1.), end(1.)).easing(curve))
        };
        // What isn't shown waits beside the face, where it is cut off.
        let shown = |spans: &[(f64, f64)], on: bool| {
            let place = |lit: bool| if lit == on { 0. } else { ART };
            let mut places = vec![];
            if spans.first()?.0 > 0. {
                places.push((0., place(false)))
            }
            for &(from, to) in spans {
                places.push((from, place(true)));
                places.push((to, place(false)))
            }
            slide(places, 0, ART)
        };
        let gaze = |i: usize| {
            let pick = |&(t, x, y): &(f64, f32, f32)| (t, [x, y][i]);
            slide(script.gaze.iter().map(pick).collect(), i, REACH)
        };
        Loops {
            across: gaze(0),
            down: gaze(1),
            awake: shown(script.blinks, false),
            shut: shown(script.blinks, true),
            quiet: shown(script.words, false),
            speak: shown(script.words, true),
            body: slide(script.body.to_vec(), 1, REACH),
        }
    })
}

/// How long a helper that just finished celebrates.
pub const CHEER_MS: i64 = 1200;

/// An agent's mood, from what capcomd knows about it.
pub fn of(s: &State, a: &Value) -> Mood {
    let id = field(a, "id");
    if s.question(id).is_some() {
        return Mood::Ask;
    }
    if s.writing(id) {
        return Mood::Talk;
    }
    match field(a, "status") {
        "failed" => Mood::Upset,
        "paused" => Mood::Asleep,
        // Getting an agent ready is ours to know: it is thinking from the start.
        "pending" => Mood::Think,
        "done" if s.cheers.get(id).is_some_and(|t| *t > crate::view::now()) => Mood::Cheer,
        // The planner is only between messages; a helper has handed its part back.
        "done" if !field(a, "parent").is_empty() => Mood::Pleased,
        "running" => working(s, a),
        _ => Mood::Rest,
    }
}
fn working(s: &State, a: &Value) -> Mood {
    // What it is writing right now, for a thread on screen; else what it last reported.
    if let Some(v) = s.items.get(field(a, "id")).and_then(|all| all.last())
        && v["status"] == "open"
    {
        match field(v, "kind") {
            "thinking" => return Mood::Think,
            "tool" => {}
            _ => return Mood::Talk,
        }
    }
    let crew = s.crew(s.run_of(field(a, "id")));
    let held = rows(&a["activity"]["wake"]["agents"])
        .iter()
        .filter_map(Value::as_str)
        .any(|id| {
            matches!(
                field(find(crew, id), "status"),
                "running" | "pending" | "paused"
            )
        });
    if held || !field(&a["asked"], "to").is_empty() {
        return Mood::Wait;
    }
    match field(&a["activity"], "kind") {
        "read" | "search" | "web" | "git" | "check" | "verify" => Mood::Read,
        "edit" | "write" | "run" | "test" | "build" | "install" | "merge" | "report" | "tool" => {
            Mood::Write
        }
        "spawn" | "delegate" | "message" => Mood::Talk,
        "wait" => Mood::Wait,
        _ => Mood::Think,
    }
}
impl State {
    /// Helpers that were at work a moment ago and are done now.
    pub fn cheer(&mut self, run: &str, new: &[Value]) {
        let now = crate::view::now();
        self.cheers.retain(|_, until| *until > now);
        for a in new {
            let id = field(a, "id");
            let before = field(find(self.crew(run), id), "status");
            if field(a, "status") == "done"
                && matches!(before, "running" | "pending")
                && !field(a, "parent").is_empty()
            {
                self.cheers.insert(id.into(), now + CHEER_MS);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{El, Env, Runtime, el};
    use serde_json::json;

    fn agent(status: &str, kind: &str) -> Value {
        json!({"id":"b","parent":"a","profile":"worker","status":status,"activity":{"kind":kind}})
    }
    #[test]
    fn a_face_shows_what_its_agent_is_doing() {
        let mut s = State::default();
        s.run = "r".into();
        for (status, kind, mood) in [
            ("pending", "", Mood::Think),
            ("running", "setup", Mood::Think),
            ("running", "think", Mood::Think),
            ("running", "search", Mood::Read),
            ("running", "test", Mood::Write),
            ("running", "wait", Mood::Wait),
            ("paused", "edit", Mood::Asleep),
            ("failed", "edit", Mood::Upset),
            ("done", "edit", Mood::Pleased),
            ("cancelled", "edit", Mood::Rest),
        ] {
            assert_eq!(of(&s, &agent(status, kind)), mood, "{status} {kind}");
        }
        // Between messages the planner is only itself.
        assert_eq!(of(&s, &json!({"id":"a","status":"done"})), Mood::Rest);
        // What it is writing now says more than its last report.
        for (kind, mood) in [
            ("thinking", Mood::Think),
            ("text", Mood::Talk),
            ("tool", Mood::Read),
        ] {
            s.items
                .insert("b".into(), vec![json!({"kind":kind,"status":"open"})]);
            assert_eq!(of(&s, &agent("running", "read")), mood);
        }
        // A helper cheers when it finishes, not when the app finds it finished.
        s.cheer("r", &[agent("done", "")]);
        assert!(s.cheers.is_empty());
        s.agents = vec![agent("running", "")];
        s.cheer("r", &[agent("done", "")]);
        assert_eq!(of(&s, &agent("done", "")), Mood::Cheer);
        s.cheers.insert("b".into(), 1);
        assert_eq!(of(&s, &agent("done", "")), Mood::Pleased);
        // A question outranks everything.
        s.approvals.insert(
            "r".into(),
            vec![json!({"approvalId":"q","kind":"question","agentId":"b"})],
        );
        assert_eq!(of(&s, &agent("running", "edit")), Mood::Ask);
    }
    #[test]
    fn an_expression_turns_into_the_next_one() {
        type App = (Mood, u8);
        let view = |s: &App, _: &mut rune::Cx<App>| -> El {
            el().size(100., 100.).child(crate::avatar::feeling(
                &json!({"profile":"worker"}),
                2.,
                s.0,
            ))
        };
        let mut rt = Runtime::new((Mood::Asleep, 0), view, (100., 100.), Env::new(true, 2.));
        let spots = |rt: &Runtime<App>| -> Vec<[f32; 4]> {
            (0..12)
                .map(|i| {
                    let key = format!("eyes-{i}");
                    rt.elements()
                        .iter()
                        .find(|e| e.key.as_deref() == Some(&key))
                        .unwrap_or_else(|| panic!("{key}"))
                        .rect
                })
                .collect()
        };
        for _ in 0..5 {
            rt.frame(1. / 60.);
        }
        let shut = spots(&rt);
        rt.update(|s, _| s.0 = Mood::Pleased);
        let mut seen = 0;
        for _ in 0..90 {
            rt.frame(1. / 60.);
            // Every pixel is still there, and some are on their way.
            seen += spots(&rt).iter().flatten().any(|v| (v % 2.).abs() > 0.05) as u8
        }
        assert!(seen > 3, "{seen}");
        let happy = spots(&rt);
        assert_ne!(shut, happy);
        assert!(
            happy.iter().flatten().all(|v| (v % 2.).abs() < 0.02),
            "{happy:?}"
        );
    }
}
