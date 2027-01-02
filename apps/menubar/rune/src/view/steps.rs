//! The work between an agent's words: tool calls, thinking, edits and review verdicts.
//! Measurements come from the thread design (28 pt rows, 20 pt stacked tiles, 0.5 pt hairlines);
//! only a status word or its glyph takes colour. Every string is agent text, shown verbatim.
use super::*;

const INFO: u32 = 0x4fb0fe;
const DANGER: u32 = 0xff8a7a;
const OK: u32 = 0x7dcf9f;
const ADDED: u32 = 0x30d158;
const REMOVED: u32 = 0xff6961;
const NAME: f32 = 0.9;
const TEXT: f32 = 0.62;
const QUIET: f32 = 0.46;
/// Long results keep their last lines, as the daemon does.
const RESULT_LINES: usize = 40;

glyph!(DOC, "M6 3H14L19 8V21H6ZM14 3V8H19M9 13H16M9 17H14");
glyph!(PENCIL, "M4 20 5 15 16 4 20 8 9 19ZM14 6 18 10");
glyph!(TERMINAL, "M3 5H21V19H3ZM7 10 10 12.5 7 15M12 15H16");
glyph!(
    GLOBE,
    "M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18M3 12H21M12 3q5 4 5 9t-5 9q-5-4-5-9t5-9"
);
glyph!(HEXAGON, "M12 2.5 20.5 7.3V16.7L12 21.5 3.5 16.7V7.3Z");
glyph!(CLOCK, "M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18M12 7V12L15 14");
glyph!(
    SEAL,
    "M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18M8 12.2 11 15 16 9.5"
);
glyph!(LIST, "M9 6H20M9 12H20M9 18H20M4 6H5M4 12H5M4 18H5");
glyph!(BUBBLE, "M4 5H20V17H11L7 21V17H4Z");
glyph!(
    WRENCH,
    "M20 7a5 5 0 0 1-7 5L7 19a2 2 0 0 1-3-3L11 10a5 5 0 0 1 6-6L14 7 17 10Z"
);
static TICK: Icon = Icon {
    name: "TICK",
    view: 16.,
    body: r#"<path stroke="currentColor" fill="none" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M5 8.2 7 10.2 11 6"/>"#,
};
static CROSS: Icon = Icon {
    name: "CROSS",
    view: 16.,
    body: r#"<path stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" d="M4 4 12 12M12 4 4 12"/>"#,
};
static REFUSED: Icon = Icon {
    name: "REFUSED",
    view: 16.,
    body: r#"<path stroke="currentColor" fill="none" stroke-width="1.5" d="M14 8A6 6 0 1 1 2 8A6 6 0 1 1 14 8M3.8 12.2 12.2 3.8"/>"#,
};
static ARC: Icon = Icon {
    name: "ARC",
    view: 16.,
    body: r#"<path stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" d="M8 2A6 6 0 0 1 14 8"/>"#,
};
static RING: Icon = Icon {
    name: "RING",
    view: 16.,
    body: r#"<path stroke="currentColor" fill="none" stroke-width="1.8" d="M14 8A6 6 0 1 1 2 8A6 6 0 1 1 14 8"/>"#,
};

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Status {
    Running,
    Done,
    Failed,
    NotAllowed,
}
impl Status {
    fn word(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::NotAllowed => "not allowed",
        }
    }
}
/// Whether an item is still being written. An open item of an agent that stopped is not:
/// nothing will ever close it.
pub(super) fn open(v: &Value, busy: bool) -> bool {
    busy && v["status"] == "open"
}
pub(super) fn status(v: &Value, busy: bool) -> Status {
    if open(v, busy) {
        Status::Running
    } else if v["error"]["code"] == "refused" {
        Status::NotAllowed
    } else if v["tool"]["isError"] == true || !v["error"].is_null() {
        Status::Failed
    } else {
        Status::Done
    }
}
/// A call without a diff joins its neighbours in one line, from the moment it starts: a row that
/// came and went with each call would move the whole thread.
pub(super) fn foldable(v: &Value, busy: bool) -> bool {
    let edits = matches!(field(&v["tool"], "kind"), "edit" | "write");
    !v["tool"]["diff"].is_object() && !(edits && open(v, busy))
}
fn mcp(name: &str) -> Option<(&str, &str)> {
    if let Some(rest) = name.strip_prefix("mcp__") {
        return rest.split_once("__");
    }
    name.split_once('.')
        .filter(|(a, b)| !a.is_empty() && !b.is_empty() && !name.contains(['/', ' ']))
}
/// The tool's short name: "Bash", "Read", or another server's tool by its own name.
pub(super) fn name(tool: &Value) -> &str {
    let name = field(tool, "name");
    match (mcp(name), name) {
        (Some(("capcomd", t)), _) => t.strip_prefix("capcomd_").unwrap_or(t),
        (Some((_, t)), _) => t,
        (_, "command_execution") => "shell",
        (_, "file_change") => "edit",
        (_, "") => "tool",
        _ => name,
    }
}
/// What the call was about, without the verb its name already says.
pub(super) fn detail(v: &Value) -> &str {
    let tool = &v["tool"];
    let summary = Some(field(tool, "summary"))
        .filter(|t| !t.is_empty())
        .unwrap_or(field(v, "text"))
        .lines()
        .next()
        .unwrap_or_default();
    if let Some((server, t)) = mcp(field(tool, "name"))
        && server != "capcomd"
    {
        return if summary.strip_prefix(server) == Some(&format!(": {t}")) {
            server
        } else {
            summary
        };
    }
    [
        "Search the code for ",
        "Search the web for ",
        "Run ",
        "Read ",
        "Find ",
        "Edit ",
        "Write ",
        "List ",
        "Fetch ",
        "Delete ",
    ]
    .iter()
    .find_map(|verb| summary.strip_prefix(verb).filter(|t| !t.is_empty()))
    .unwrap_or(summary)
}
/// "0.4s", "12s", "3m 5s".
pub(super) fn took(ms: u64) -> String {
    match ms {
        0..10_000 => format!("{:.1}s", ms as f64 / 1000.),
        10_000..60_000 => format!("{}s", ms / 1000),
        _ => format!("{}m {}s", ms / 60_000, ms / 1000 % 60),
    }
}
/// Milliseconds since 1970 of an ISO time in UTC, as the daemon writes them.
pub(crate) fn millis(at: &str) -> Option<i64> {
    let part = |a: usize, b: usize| at.get(a..b)?.parse::<i64>().ok();
    let (y, m, d) = (part(0, 4)?, part(5, 7)?, part(8, 10)?);
    let (h, min, s) = (part(11, 13)?, part(14, 16)?, part(17, 19)?);
    let ms = part(20, 23).unwrap_or(0);
    // Days from the civil date, with years starting in March.
    let y = y - i64::from(m <= 2);
    let year_day = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let days = y * 365 + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400) + year_day;
    Some(((days - 719_468) * 86_400 + h * 3600 + min * 60 + s) * 1000 + ms)
}
pub(crate) fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |t| t.as_millis() as i64)
}

fn glyph(tool: &Value) -> &'static Icon {
    let kind = field(tool, "kind");
    let shell = matches!(
        field(tool, "name"),
        "Bash" | "BashOutput" | "KillShell" | "KillBash" | "command_execution" | "shell"
    );
    sign(kind, shell)
}
pub(super) fn sign(kind: &str, shell: bool) -> &'static Icon {
    match kind {
        "spawn" | "delegate" => &HEXAGON,
        "wait" => &CLOCK,
        "message" | "report" => &BUBBLE,
        "verify" => &SEAL,
        "merge" => &BRANCH,
        _ if shell => &TERMINAL,
        "read" => &DOC,
        "edit" | "write" => &PENCIL,
        "search" => &SEARCH,
        "web" => &GLOBE,
        "plan" => &LIST,
        "check" | "test" => &SEAL,
        "git" => &BRANCH,
        "run" | "build" | "install" => &TERMINAL,
        _ => &WRENCH,
    }
}
fn grey(value: impl Into<String>, size: f32, alpha: f32) -> El {
    label(value, size, 400., 0xffffff).color(veil(alpha))
}
fn mono(value: impl Into<String>, size: f32, weight: f32) -> El {
    text(value.into()).font(TextStyle::new(size, weight).mono())
}
fn chevron(open: bool) -> El {
    icon(if open { &DOWN } else { &RIGHT }, 11.).color(veil(0.3))
}

/// Work under way.
pub(super) fn ring(size: f32, tone: u32) -> El {
    el().size(size, size)
        .child(icon(&RING, size).color(veil(0.14)).absolute(0., 0.))
        .child(
            el().size(size, size)
                .absolute(0., 0.)
                .child(icon(&ARC, size).color(ink(tone)))
                .looping(rune::LoopSpec::rotation(0.9).fps(30.)),
        )
}
fn mark(status: Status, fresh: bool) -> El {
    match status {
        Status::Running => ring(14., INFO),
        Status::Done => {
            let disc = row()
                .size(14., 14.)
                .center()
                .radius(7.)
                .fill(ink(INFO))
                .child(icon(&TICK, 14.).color(ink(0xffffff)));
            if fresh {
                disc.transition(rune::Transition::scale(0.4))
                    .enter_in_instant()
            } else {
                disc
            }
        }
        Status::Failed => row()
            .items_center()
            .gap(5.)
            .child(icon(&CROSS, 12.).color(ink(DANGER)))
            .child(label("Failed", 12., 400., DANGER)),
        Status::NotAllowed => row()
            .items_center()
            .gap(5.)
            .child(icon(&REFUSED, 13.).color(ink(DANGER)))
            .child(label("Not allowed", 12., 400., DANGER)),
    }
}
/// It finished a moment ago: its tick pops in.
fn fresh(v: &Value) -> bool {
    let end = millis(field(v, "at")).zip(v["durationMs"].as_i64());
    end.is_some_and(|(at, ms)| (0..1500).contains(&(now() - at - ms)))
}

fn disclose(key: String, content: El, name: String, open: bool) -> El {
    let press = key.clone();
    button(content, key, name, false)
        .radius(7.)
        .hover_fill(veil(0.04))
        .expanded(open)
        .on_press(move |s: &mut State, tx: &mut Tx| {
            // What was pressed stays under the pointer.
            tx.keep_on_screen(press.clone());
            flip(s, &press)
        })
}
pub(super) fn flip(s: &mut State, key: &str) {
    if !s.expanded.remove(key) {
        s.expanded.insert(key.to_owned());
    }
}
pub(super) fn key(agent: &str, v: &Value) -> String {
    format!("item-{agent}-{}", field(v, "id"))
}

/// One call: icon, name, what it was about, and how it went.
pub(super) fn call(s: &State, agent: &str, v: &Value, busy: bool) -> El {
    let tool = &v["tool"];
    let key = format!("open-{}", key(agent, v));
    let open = s.expanded.contains(&key);
    let status = status(v, busy);
    if tool["diff"].is_object() {
        return diff(v, key, open, status);
    }
    let (name, about) = (name(tool), detail(v));
    let mut content = line()
        .h(28.)
        .px(6.)
        .child(
            row()
                .size(16., 16.)
                .center()
                .child(icon(glyph(tool), 14.).color(veil(QUIET))),
        )
        .child(
            mono(name, 12., 500.).color(veil(if status == Status::NotAllowed {
                TEXT
            } else {
                NAME
            })),
        )
        .child(grey(about, 13., TEXT).w(0.).grow(1.).shrink().min_w(0.))
        .child(mark(status, fresh(v)));
    if status != Status::NotAllowed
        && let Some(ms) = v["durationMs"].as_u64().filter(|ms| *ms >= 50)
    {
        content = content.child(grey(took(ms), 12., QUIET))
    }
    let spoken = format!("{name} {about}, {}", status.word());
    let mut out = col()
        .w_full()
        .child(disclose(key, content, spoken, open).ml(-6.).mr(-6.));
    if open {
        out = out.child(col().w_full().pl(24.).pb(8.).child(results(v, status)))
    }
    out
}
/// The skill a step was only reading: opening it, or a file that came with it.
fn skill(v: &Value) -> Option<&str> {
    if let Some(name) = skills::opened(v).next() {
        return Some(name);
    }
    let tool = &v["tool"];
    if field(tool, "kind") != "read" {
        return None;
    }
    [
        field(tool, "summary"),
        field(v, "text"),
        field(tool, "args"),
    ]
    .iter()
    .find_map(|t| t.split_once("/skills/")?.1.split_once('/'))
    .map(|(name, _)| name)
    .filter(|name| !name.is_empty())
}
/// Work in a row, as one line of stacked icons; pressing it shows each step. What was read of a
/// skill is one row, by the skill's name. `all` may hold what the agent wrote on the way.
pub(super) fn calls(s: &State, agent: &str, key: String, all: &[&Value], busy: bool) -> El {
    let mut known: Vec<&str> = vec![];
    let mut steps: Vec<&Value> = vec![];
    for v in all {
        match skill(v) {
            Some(name) if known.contains(&name) => {}
            Some(name) => known.push(name),
            None => steps.push(v),
        }
    }
    let run = s.run_of(agent);
    let each = |v: &Value| {
        if field(v, "kind") == "tool" {
            call(s, agent, v, busy)
        } else {
            row()
                .w_full()
                .px(6.)
                .py(4.)
                .child(sub(field(v, "text")).w(0.).grow(1.).shrink().min_w(0.))
        }
    };
    let tools = steps.iter().filter(|v| field(v, "kind") == "tool").count();
    match (&known[..], &steps[..]) {
        ([_], []) => return skills::used(run, &known),
        ([], [one]) if tools == 1 => return each(one),
        _ => {}
    }
    let open = s.expanded.contains(&key);
    let count = |n: usize, what: &str| format!("{n} {what}{}", if n == 1 { "" } else { "s" });
    let mut parts = vec![];
    match known[..] {
        [] => {}
        [one] => parts.push(one.to_owned()),
        _ => parts.push(count(known.len(), "skill")),
    }
    if tools > 0 {
        parts.push(count(tools, "tool"))
    }
    let title = if parts.is_empty() {
        count(steps.len(), "update")
    } else {
        format!("Used {}", parts.join(" and "))
    };
    let mut spoken = title.clone();
    // Each tile sits over the next.
    let signs: Vec<&'static Icon> = known
        .iter()
        .map(|_| &skills::BOOK)
        .chain(
            steps
                .iter()
                .filter(|v| field(v, "kind") == "tool")
                .map(|v| glyph(&v["tool"])),
        )
        .take(3)
        .collect();
    let mut tiles = el().size(20. + 16. * signs.len().saturating_sub(1) as f32, 20.);
    for (i, sign) in signs.iter().enumerate().rev() {
        tiles = tiles.child(
            row()
                .size(20., 20.)
                .center()
                .radius(6.)
                .absolute(16. * i as f32, 0.)
                .fill(ink(0x2c2c30))
                .border(0.5, veil(0.24))
                .child(icon(sign, 11.).color(veil(TEXT))),
        )
    }
    let mut content = line().h(28.).px(6.);
    if !signs.is_empty() {
        content = content.child(tiles)
    }
    let mut content = content.child(grey(&title, 13., TEXT));
    let count = |what: Status| all.iter().filter(|v| status(v, busy) == what).count();
    for what in [Status::NotAllowed, Status::Failed] {
        let n = count(what);
        if n > 0 {
            let note = format!("{n} {}", what.word());
            spoken = format!("{spoken}, {note}");
            content = content
                .child(grey("·", 13., QUIET))
                .child(label(note, 13., 400., DANGER))
        }
    }
    let times: Vec<_> = all
        .iter()
        .filter_map(|v| v["durationMs"].as_u64())
        .collect();
    if times.iter().sum::<u64>() >= 50 {
        let time = took(times.iter().sum());
        spoken = format!("{spoken}, {time}");
        content = content
            .child(grey("·", 13., QUIET))
            .child(grey(time, 13., QUIET))
    }
    let mut out = col().w_full().child(
        disclose(key, content.child(chevron(open)), spoken, open)
            .self_start()
            .ml(-6.),
    );
    if open {
        let mut list = col().w_full().pl(28.);
        if !known.is_empty() {
            list = list.child(skills::used(run, &known))
        }
        for v in steps {
            list = list.child(each(v))
        }
        out = out.child(list)
    }
    out
}
pub(super) fn group_key(agent: &str, all: &[&Value]) -> String {
    format!("tools-{agent}-{}", field(all[0], "id"))
}

fn results(v: &Value, status: Status) -> El {
    let tool = &v["tool"];
    let mut panel = col()
        .w_full()
        .gap(6.)
        .px(10.)
        .py(8.)
        .radius(7.)
        .fill(ink(0).alpha(0.22));
    let section = |name: &str, value: &str| {
        col()
            .w_full()
            .gap(2.)
            .child(label(name, 10.5, 600., 0xffffff).color(veil(0.38)))
            .child(
                mono(value, 11.5, 400.)
                    .w_full()
                    .wrap()
                    .selectable(true)
                    .color(veil(0.7)),
            )
    };
    let args = field(tool, "args");
    if !args.is_empty() {
        panel = panel.child(section("Arguments", args))
    }
    let output = field(tool, "output");
    let error = field(&v["error"], "message");
    if !output.is_empty() {
        let skip = output.lines().count().saturating_sub(RESULT_LINES);
        panel = panel.child(if skip > 0 {
            let end: Vec<_> = output.lines().skip(skip).collect();
            section(
                "Result",
                &format!("… {skip} earlier lines\n{}", end.join("\n")),
            )
        } else {
            section("Result", output)
        })
    } else if !error.is_empty() {
        panel = panel.child(section("Result", error))
    } else {
        panel = panel.child(section(
            "Result",
            match status {
                Status::Running => "Running…",
                _ => "Nothing to show",
            },
        ))
    }
    let files: Vec<_> = rows(&tool["files"])
        .iter()
        .map(|f| {
            f["path"]
                .as_str()
                .unwrap_or(field(f, "text"))
                .lines()
                .next()
                .unwrap_or_default()
        })
        .collect();
    if !files.is_empty() {
        panel = panel.child(section("Files", &files.join("\n")))
    }
    panel
}

/// An edit: the file, what it adds and removes, then its first lines.
fn diff(v: &Value, key: String, open: bool, status: Status) -> El {
    let diff = &v["tool"]["diff"];
    let path = diff["path"]
        .as_str()
        .unwrap_or("a file outside the workspace");
    let (added, removed) = (&diff["added"], &diff["removed"]);
    let mut header = line()
        .w_full()
        .h(30.)
        .px(10.)
        .child(icon(&PENCIL, 12.).color(veil(QUIET)))
        .child(
            mono(path, 12., 400.)
                .color(veil(0.8))
                .truncate_middle()
                .shrink()
                .min_w(0.),
        );
    let failed = matches!(status, Status::Failed | Status::NotAllowed);
    if failed {
        header = header.child(label("didn't apply", 12., 400., DANGER))
    }
    header = header.child(space());
    if status == Status::Running {
        header = header.child(mark(status, false))
    }
    header = header
        .child(mono(format!("+{added}"), 12., 400.).color(ink(ADDED)))
        .child(mono(format!("−{removed}"), 12., 400.).color(ink(REMOVED)));
    let spoken = format!("Edit {path}, {added} added, {removed} removed");
    let mut card = col()
        .w_full()
        .radius(8.)
        .clip_rounded(8.)
        .fill(ink(0).alpha(0.25))
        .border(0.5, veil(0.08))
        .child(disclose(key, header, spoken, open).radius(0.))
        .child(el().w_full().h(0.5).fill(veil(0.07)));
    for l in rows(&diff["lines"]) {
        let (op, t) = (field(l, "op"), field(l, "text"));
        if op == "@" {
            card = card.child(
                row().h(18.).px(10.).items_center().child(
                    mono(if t.is_empty() { "⋯" } else { t }, 11.5, 400.)
                        .color(veil(0.35))
                        .truncate(),
                ),
            );
            continue;
        }
        let (sign, tone, fill) = match op {
            "+" => ("+", 0.9, ink(ADDED).alpha(0.1)),
            "-" => ("−", 0.75, ink(REMOVED).alpha(0.1)),
            _ => ("", 0.6, ink(0).alpha(0.)),
        };
        card = card.child(
            row()
                .w_full()
                .h(18.)
                .px(10.)
                .items_center()
                .fill(fill)
                .child(mono(sign, 11.5, 400.).w(14.).color(veil(0.4)))
                .child(
                    mono(t, 11.5, 400.)
                        .color(veil(tone))
                        .truncate()
                        .shrink()
                        .min_w(0.),
                ),
        );
    }
    if let Some(n) = diff["truncatedLines"].as_u64() {
        card = card.child(
            grey(
                format!("{n} more {}", if n == 1 { "line" } else { "lines" }),
                11.5,
                0.4,
            )
            .px(10.)
            .py(4.),
        )
    }
    if failed {
        card = card.opacity(0.6)
    }
    let mut out = col().w_full().py(4.).gap(6.).child(card);
    if open {
        out = out.child(results(v, status))
    }
    out
}

/// A quiet line with light passing over it: a bright copy of the words seen through a soft window.
/// The window travels one way and the copy the other, so the letters hold still.
pub(super) fn shimmer(words: &str) -> El {
    let line = |alpha: f32| {
        text(words.to_owned())
            .font(TextStyle::new(13., 450.))
            .color(veil(alpha))
            .truncate()
    };
    // One pass, then a rest in which the window sleeps.
    let pass = |from: f32| {
        rune::LoopSpec::slide(2.4, [from, 0.], [-from, 0.]).easing(rune::Easing::Piecewise(&[
            [0., 0.],
            [0.55, 1.],
            [1., 1.],
        ]))
    };
    let light = row()
        .key("light")
        .w_full()
        .h(20.)
        .items_center()
        .clip_fade_x(34.)
        .child(
            row()
                .w_full()
                .h(20.)
                .items_center()
                .child(line(0.95))
                .looping(pass(1.)),
        )
        .looping(pass(-1.));
    row()
        .key("shimmer")
        .h(20.)
        .items_center()
        .shrink()
        .min_w(0.)
        .clip_x()
        .a11y_hidden()
        .child(line(QUIET))
        .child(light.absolute(0., 0.))
}
/// The seconds an open thought has run.
pub(super) fn thinking_for(v: &Value) -> Option<i64> {
    millis(field(v, "at")).map(|at| ((now() - at) / 1000).max(0))
}
/// A reviewer's verdict: a seal, its words, and the reasons.
pub(super) fn verdict(v: &Value) -> El {
    let passed = v["passed"] == true;
    let tone = if passed { OK } else { DANGER };
    let mut out = col().w_full().gap(6.).child(
        line()
            .child(
                row()
                    .size(18., 18.)
                    .center()
                    .radius(9.)
                    .fill(ink(tone).alpha(0.14))
                    .child(
                        icon(
                            if passed { &TICK } else { &CROSS },
                            if passed { 16. } else { 11. },
                        )
                        .color(ink(tone)),
                    ),
            )
            .child(label(
                if passed {
                    "Passed review"
                } else {
                    "Didn't pass review"
                },
                13.5,
                500.,
                WHITE,
            )),
    );
    let findings = rows(&v["findings"]);
    let reasons = if findings.is_empty() {
        rows(&v["reasons"])
    } else {
        findings
    };
    for r in reasons {
        let said = r.as_str().unwrap_or(field(r, "text"));
        let mut place = field(r, "file").to_owned();
        if let Some(n) = r["line"].as_u64().filter(|_| !place.is_empty()) {
            place = format!("{place}:{n}")
        }
        let note: Vec<_> = [field(r, "severity"), &place]
            .into_iter()
            .filter(|t| !t.is_empty())
            .collect();
        out = out.child(bullet(said, &note.join(" · ")))
    }
    out
}
/// A verdict written as the agent's whole message, or as its last block.
pub(super) fn verdict_in(v: &Value) -> Option<(usize, Value)> {
    let parse = |t: &str| {
        let t = t.trim();
        let t = t
            .strip_prefix("```")
            .and_then(|t| t.strip_suffix("```"))
            .and_then(|t| t.split_once('\n'))
            .map_or(t, |(_, t)| t.trim());
        if !t.starts_with('{') || t.len() > 64_000 {
            return None;
        }
        serde_json::from_str::<Value>(t)
            .ok()
            .filter(|v| v["passed"].is_boolean())
    };
    if !field(v, "text").contains("\"passed\"") {
        return None;
    }
    let blocks = rows(&v["blocks"]);
    let Some(last) = blocks.last() else {
        return Some((0, parse(field(v, "text"))?));
    };
    let raw = match field(last, "t") {
        "code" => field(last, "text").to_owned(),
        "paragraph" => rows(&last["children"])
            .iter()
            .map(|n| field(n, "text"))
            .collect(),
        _ => return None,
    };
    Some((blocks.len() - 1, parse(&raw)?))
}
fn bullet(said: &str, note: &str) -> El {
    let mut content = col().w(0.).grow(1.).shrink().min_w(0.).child(
        text(said.to_owned())
            .font(TextStyle::new(13.5, 400.).lh(20.))
            .color(veil(NAME))
            .w_full()
            .wrap()
            .selectable(true),
    );
    if !note.is_empty() {
        content = content.child(grey(note, 12., QUIET))
    }
    row()
        .w_full()
        .items_start()
        .child(
            row()
                .w(18.)
                .h(20.)
                .items_center()
                .pl(3.)
                .child(el().size(4., 4.).radius(2.).fill(veil(0.35))),
        )
        .child(content)
}
pub(super) fn card(content: El) -> El {
    col()
        .w_full()
        .px(14.)
        .py(12.)
        .radius(12.)
        .continuous_corners()
        .fill(veil(0.035))
        .border(0.5, veil(0.1))
        .child(content)
}

/// Restrained highlighting: keywords, strings, comments and numbers of a few languages.
pub(super) fn highlight(code: &str, lang: &str) -> Vec<rune::Span> {
    let (words, comment, block): (&str, &[&str], bool) = match lang.to_lowercase().as_str() {
        "sql" => (
            "SELECT FROM WHERE AND OR NOT NULL IS IN AS ON JOIN LEFT RIGHT INNER OUTER GROUP BY ORDER LIMIT INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE WITH COUNT DISTINCT UNION ALL CASE WHEN THEN ELSE END",
            &["--"],
            true,
        ),
        "ts" | "typescript" | "js" | "javascript" | "tsx" | "jsx" => (
            "const let var function return if else for while import export from class extends new async await type interface true false null undefined throw try catch switch case default of in",
            &["//"],
            true,
        ),
        "swift" => (
            "let var func return if else guard for while import struct class enum case switch default protocol extension self true false nil some any async await throws try",
            &["//"],
            true,
        ),
        "py" | "python" => (
            "def return if elif else for while import from as class True False None and or not in is with try except raise async await yield lambda",
            &["#"],
            false,
        ),
        "go" => (
            "func return if else for range package import type struct interface var const nil true false go defer switch case",
            &["//"],
            true,
        ),
        "rust" | "rs" => (
            "fn let mut return if else for while loop match use mod pub struct enum impl trait self Self true false async await move where const static as in ref",
            &["//"],
            true,
        ),
        "sh" | "bash" | "zsh" | "shell" | "console" => (
            "if then else fi for do done while case esac function export local return in",
            &["#"],
            false,
        ),
        "json" => ("true false null", &[], false),
        _ => return Vec::new(),
    };
    let sql = lang.eq_ignore_ascii_case("sql");
    let is_word = |c: char| c == '_' || c.is_alphanumeric();
    let mut spans = Vec::new();
    let (mut at, mut inside) = (0, false);
    while let Some(c) = code[at..].chars().next() {
        let rest = &code[at..];
        let line = rest.find('\n').unwrap_or(rest.len());
        let (len, color) = if comment.iter().any(|m| rest.starts_with(m)) && !inside {
            (line, Some(veil(0.36)))
        } else if block && rest.starts_with("/*") {
            let end = rest[2..].find("*/").map_or(rest.len(), |n| n + 4);
            (end, Some(veil(0.36)))
        } else if matches!(c, '"' | '\'' | '`') {
            let (mut escaped, mut end) = (false, line);
            for (i, d) in rest[..line].char_indices().skip(1) {
                if d == c && !escaped {
                    end = i + 1;
                    break;
                }
                escaped = d == '\\' && !escaped;
            }
            (end, Some(ink(0xa8d4a0)))
        } else if is_word(c) && !inside {
            let end = rest.find(|c| !is_word(c)).unwrap_or(rest.len());
            let word = &rest[..end];
            let known = if sql {
                words.split(' ').any(|w| w.eq_ignore_ascii_case(word))
            } else {
                words.split(' ').any(|w| w == word)
            };
            let color = if c.is_ascii_digit() {
                Some(ink(0xe3b77a))
            } else {
                known.then(|| ink(0x7cb7ff))
            };
            (end, color)
        } else {
            (c.len_utf8(), None)
        };
        if let Some(color) = color {
            spans.push(rune::Span::new(at, at + len).color(color))
        }
        inside = code[at..at + len].chars().next_back().is_some_and(is_word);
        at += len;
    }
    spans
}
