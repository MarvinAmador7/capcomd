//! Reading a skill beside a thread or a page: its text as it was written, its parts and its files.
use super::*;

/// As wide as it gets, and the least room it leaves what it is beside.
const WIDTH: f32 = 600.;
const LEAST: f32 = 380.;
const SIDE: f32 = 158.;
const HEAD: f32 = 48.;

#[derive(Default)]
pub struct Reader {
    pub repo: String,
    pub id: String,
    /// The file on show; empty: the skill itself.
    pub file: String,
    pub pages: std::collections::HashMap<String, Value>,
    /// The part that was asked for, until the page is scrolled by hand.
    part: Option<usize>,
}
impl State {
    pub fn read_skill(&mut self, repo: String, id: &str) {
        self.face = None;
        self.skill_menu = None;
        self.review = None;
        self.reader = Some(Reader {
            repo,
            id: id.to_owned(),
            ..Default::default()
        });
        self.read_file("")
    }
    fn read_file(&mut self, file: &str) {
        let Some(r) = &mut self.reader else { return };
        r.file = file.to_owned();
        r.part = None;
        if !r.pages.contains_key(file) {
            let q = Query::Skill(r.repo.clone(), r.id.clone(), file.to_owned());
            self.get(q)
        }
    }
}
/// How wide it is in a window this wide, and whether it fits beside the page.
pub(super) fn fits(s: &State, window: f32) -> (f32, bool) {
    let rail = if s.sidebar() && !s.prefs.hide_sidebar {
        SIDEBAR_WIDTH
    } else {
        0.
    };
    let room = window - rail - 12.;
    let beside = (room - LEAST).min(WIDTH);
    if beside >= 420. {
        (beside, true)
    } else {
        (WIDTH.min(window - 24.), false)
    }
}

/// `path` as `from`, a file of the same skill, would write it.
fn joined(from: &str, path: &str) -> String {
    let mut at: Vec<&str> = from.split('/').collect();
    at.pop();
    for part in path.split(['#', '?']).next().unwrap_or("").split('/') {
        match part {
            "" | "." => {}
            ".." => {
                at.pop();
            }
            part => at.push(part),
        }
    }
    at.join("/")
}
/// Links to the skill's own files open here.
fn linked(v: &mut Value, from: &str, files: &[String]) {
    match v {
        Value::Array(all) => all.iter_mut().for_each(|v| linked(v, from, files)),
        Value::Object(_) => {
            if v["t"] == "link" {
                let path = joined(from, field(v, "href"));
                if files.contains(&path) {
                    v["target"] = serde_json::json!("skill-file");
                    v["host"] = Value::Null;
                    v["mismatch"] = serde_json::json!(false);
                    v["id"] = serde_json::json!(path)
                } else if path == "SKILL.md" {
                    v["target"] = serde_json::json!("skill-file");
                    v["id"] = serde_json::json!("/")
                }
            }
            if let Some(o) = v.as_object_mut() {
                o.values_mut().for_each(|v| linked(v, from, files))
            }
        }
        _ => {}
    }
}
pub(super) fn follow(s: &mut State, path: &str) {
    s.read_file(path.trim_start_matches('/'))
}
fn words_in(nodes: &Value) -> String {
    rows(nodes)
        .iter()
        .map(|n| match n["children"] {
            Value::Array(_) => words_in(&n["children"]),
            _ => field(n, "text").to_owned(),
        })
        .collect()
}
/// The page cut at its headings: each part's name, empty for what comes before the first.
fn parts(page: &Value, skill: &str, file: &str) -> Vec<(String, Vec<Value>)> {
    let files: Vec<String> = rows(&page["files"])
        .iter()
        .map(|f| field(f, "path").to_owned())
        .collect();
    let mut data = page["blocks"].clone();
    linked(&mut data, file, &files);
    let mut all: Vec<(String, Vec<Value>)> = vec![(String::new(), vec![])];
    let blocks = rows(&data);
    // The page's own title is over it already.
    let titled = |b: &Value| {
        let same = |a: &str| a.to_lowercase().replace([' ', '_'], "-");
        b["level"] == 1 && same(&words_in(&b["children"])) == same(skill)
    };
    let deep = blocks
        .iter()
        .skip(1)
        .filter_map(|b| b["level"].as_u64())
        .min()
        .unwrap_or(1)
        .max(2);
    for (i, b) in blocks.iter().enumerate() {
        if i == 0 && titled(b) {
            continue;
        }
        if b["t"] == "heading" && b["level"].as_u64().is_some_and(|n| n <= deep) {
            all.push((words_in(&b["children"]), vec![]))
        }
        if let Some(last) = all.last_mut() {
            last.1.push(b.clone())
        }
    }
    all.retain(|p| !p.1.is_empty());
    all
}
fn entry(key: String, name: &str, on: bool, f: impl Fn(&mut State, &mut Tx) + 'static) -> El {
    button(
        row().w_full().px(10.).py(5.).child(
            text(name.to_owned())
                .font(TextStyle::new(12.5, 430.).lh(17.))
                .color(ink(if on { WHITE } else { MUTED }))
                .w_full()
                .wrap(),
        ),
        key,
        name,
        on,
    )
    .w_full()
    .radius(8.)
    .on_press(f)
}
fn aside(words: &str) -> El {
    label(words, 11.5, 500., DIM).px(10.).pb(3.)
}

pub(super) fn pane(s: &State, cx: &Cx<State>, width: f32) -> Option<El> {
    let r = s.reader.as_ref()?;
    let page = r.pages.get(&r.file);
    let skill = r
        .pages
        .values()
        .map(|p| &p["skill"])
        .find(|v| !v.is_null())
        .unwrap_or(&Value::Null);
    let name = match field(skill, "name") {
        "" => r.id.as_str(),
        name => name,
    };
    let project = skills::project_name(&r.repo);
    let place = match (r.file.as_str(), field(skill, "source")) {
        ("", "project") => format!("In {project}"),
        ("", "user") => "Yours".into(),
        ("", "plugin") => format!("{} plugin", field(skill, "plugin")),
        ("", _) => String::new(),
        (file, _) => file.to_owned(),
    };
    let mut head = line()
        .w_full()
        .h(HEAD)
        .pl(18.)
        .pr(9.)
        .gap(8.)
        .window_drag()
        .child(icon(&skills::BOOK, 15.).color(ink(0xc6d1ff)))
        .child(label(name, 14., 560., WHITE).shrink().min_w(0.))
        .child(label(&place, 12., 430., DIM).grow(1.).shrink().min_w(0.));
    if let Some(path) = page.and_then(|p| p["path"].as_str()).map(str::to_owned) {
        head = head.child(
            button(
                line()
                    .h(26.)
                    .px(8.)
                    .child(label("Open the file", 12.5, 480., MUTED)),
                "skill-open",
                "Open the file",
                false,
            )
            .radius(8.)
            .on_press(move |s: &mut State, tx: &mut Tx| {
                if let Err(e) = tx.open_path(&path) {
                    s.error = e.to_string()
                }
            }),
        )
    }
    head = head.child(tool("skill-close", "Close", &CLOSE, false, |s| {
        s.reader = None
    }));
    let mut out = col()
        .key("reader")
        .role("group")
        .label(format!("{name} skill"))
        .w(width)
        .h_full()
        .radius(11.)
        .continuous_corners()
        .clip_rounded(11.)
        .child(head);
    let Some(page) = page else {
        return Some(out);
    };
    if !page["error"].is_null() {
        return Some(out.child(col().px(18.).py(6.).child(sub(
            "This skill can’t be read here. It may have moved or been removed.",
        ))));
    }
    let main = r.file.is_empty();
    let all = parts(page, name, &r.file);
    let files = rows(&page["files"]);
    let titles: Vec<(usize, &str)> = if main {
        all.iter()
            .enumerate()
            .filter(|(_, p)| !p.0.is_empty())
            .map(|(i, p)| (i, p.0.as_str()))
            .collect()
    } else {
        vec![]
    };
    // A short skill is its text and nothing else.
    let listed = titles.len() > 2 || !files.is_empty();
    // The last heading that has reached the top is where the reader is.
    let top = cx.window_layout("reader").map_or(0., |r| r[1]) + HEAD;
    let mut reached = titles.first().map_or(0, |t| t.0);
    for (i, _) in &titles {
        if cx.window_layout_with(&format!("skill-part-{i}"), move |r| r[1] < top + 64.)
            == Some(true)
        {
            reached = *i
        }
    }
    let here = r.part.unwrap_or(reached);
    let mut body = row().w_full().grow(1.).shrink().min_h(0.);
    if listed {
        let mut side = col()
            .key("skill-parts")
            .role("group")
            .label("Contents")
            .w(SIDE)
            .h_full()
            .gap(1.)
            .pl(10.)
            .pr(4.)
            .pt(4.)
            .pb(16.)
            .scroll(ScrollSpec::default());
        if main && titles.len() > 1 {
            for (i, title) in &titles {
                let i = *i;
                side = side.child(entry(
                    format!("skill-go-{i}"),
                    title,
                    here == i,
                    move |s, tx| {
                        if let Some(r) = &mut s.reader {
                            r.part = Some(i)
                        }
                        tx.read_layout(
                            format!("skill-part-{i}"),
                            |_: &mut State, at: Option<[f32; 4]>, tx: &mut Tx| {
                                if let Some([_, y, ..]) = at {
                                    tx.scroll_to_y("skill-page", (y - 8.).max(0.))
                                }
                            },
                        )
                    },
                ))
            }
        } else {
            side = side.child(entry("skill-main".into(), name, main, |s, _| {
                s.read_file("")
            }))
        }
        if !files.is_empty() {
            side = side.child(aside("Comes with").pt(16.));
            for f in files {
                let path = field(f, "path").to_owned();
                let shown = path.rsplit('/').next().unwrap_or(&path).to_owned();
                side = side.child(
                    entry(format!("skill-file-{path}"), &shown, r.file == path, {
                        let path = path.clone();
                        move |s, _| s.read_file(&path)
                    })
                    .help(path),
                )
            }
        }
        body = body.child(side)
    }
    let mut sheet = col()
        .key("skill-page")
        .w(0.)
        .grow(1.)
        .shrink()
        .min_w(0.)
        .h_full()
        .pl(if listed { 16. } else { 20. })
        .pr(24.)
        .pt(6.)
        .pb(40.)
        .gap(14.)
        .on_scroll_offset_state(|s: &mut State, p: rune::ScrollPos, _: &mut Tx| {
            if p.source == rune::ScrollSource::Direct
                && let Some(r) = &mut s.reader
            {
                r.part = None
            }
        })
        .scroll(ScrollSpec::default());
    if main && !field(skill, "description").is_empty() {
        sheet = sheet.child(
            text(field(skill, "description").to_owned())
                .font(TextStyle::new(14., 400.).lh(21.))
                .color(ink(MUTED))
                .w_full()
                .wrap()
                .selectable(true),
        )
    }
    if page["blocks"].is_array() {
        for (i, (_, blocks)) in all.iter().enumerate() {
            let blocks = Value::Array(blocks.clone());
            sheet = sheet.child(
                col()
                    .key(format!("skill-part-{i}"))
                    .w_full()
                    .pt(if i > 0 { 8. } else { 0. })
                    .child(thread_content::written_down(
                        s,
                        &format!("skill-{}-{i}", r.file),
                        &blocks,
                    )),
            )
        }
    } else if let Some(code) = page["text"].as_str() {
        let lang = r.file.rsplit('.').next().unwrap_or_default();
        sheet = sheet.child(
            rune::rich(code.to_owned(), steps::highlight(code, lang))
                .font(TextStyle::new(12.5, 400.).mono().lh(20.))
                .color(ink(0xe4e4e8))
                .w_full()
                .wrap()
                .selectable(true),
        )
    } else {
        sheet = sheet.child(sub("This file isn’t text. Open it to see it."))
    }
    out = out.child(body.child(sheet));
    Some(out)
}
#[test]
fn a_link_finds_its_file_from_where_it_is_written() {
    assert_eq!(joined("", "guides/cards.md#top"), "guides/cards.md");
    assert_eq!(joined("guides/cards.md", "../run.sh"), "run.sh");
    assert_eq!(joined("guides/cards.md", "./pay.md"), "guides/pay.md");
}
