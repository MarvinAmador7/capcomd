//! Render the daemon's structured agent-thread records. Content is untrusted.
//! Only daemon-classified links are actionable. Remote media is never loaded automatically.
use super::*;
use crate::Person;

#[derive(Default)]
struct Inline {
    text: String,
    spans: Vec<rune::Span>,
    links: Vec<rune::Link>,
    /// Code and links: a name in them is not a mention.
    taken: Vec<std::ops::Range<usize>>,
}
impl Inline {
    fn append(&mut self, nodes: &Value, bold: bool, italic: bool, struck: bool) {
        for node in rows(nodes) {
            let kind = field(node, "t");
            let start = self.text.len();
            match kind {
                "break" => {
                    self.text.push('\n');
                    continue;
                }
                "strong" | "em" | "strike" => {
                    self.append(
                        &node["children"],
                        bold || kind == "strong",
                        italic || kind == "em",
                        struck || kind == "strike",
                    );
                    continue;
                }
                "link" => {
                    let name = field(node, "text");
                    let destination = if node["mismatch"] == true {
                        field(node, "href")
                    } else {
                        field(node, "host")
                    };
                    self.text.push_str(name);
                    if !destination.is_empty() && name != destination {
                        self.text.push_str(&format!(" ({destination})"))
                    }
                }
                _ => self.text.push_str(field(node, "text")),
            }
            let end = self.text.len();
            if end == start {
                continue;
            }
            if matches!(kind, "code" | "link") {
                self.taken.push(start..end)
            }
            let mut span = rune::Span::new(start, end);
            if bold {
                span = span.bold()
            }
            if italic {
                span = span.italic()
            }
            if struck {
                span = span.color(ink(DIM))
            }
            if kind == "code" {
                span = span.mono().size(12.5).color(veil(0.9)).bg(veil(0.08), 2.)
            }
            if kind == "link" {
                let href = field(node, "href");
                let id = field(node, "id");
                let action = match field(node, "target") {
                    "web" if href.starts_with("https://") || href.starts_with("http://") => {
                        Some(format!("web:{href}"))
                    }
                    t @ ("agent" | "run" | "skill-file") if !id.is_empty() => {
                        Some(format!("{t}:{id}"))
                    }
                    _ => None,
                };
                if let Some(action) = action {
                    span = span.color(ink(ACCENT)).underline(ink(ACCENT));
                    self.links.push(rune::Link::new(start..end, action))
                }
            }
            self.spans.push(span);
        }
    }
}
fn inline(nodes: &Value) -> Inline {
    let mut out = Inline::default();
    out.append(nodes, false, false, false);
    out
}
/// Words that arrive while the agent writes fade in, and the lines above them stay put.
const REVEAL: f32 = 0.18;
fn prose(text: String, spans: Vec<rune::Span>) -> El {
    rune::rich(text, spans)
        .font(TextStyle::new(14., 400.).lh(21.))
        .color(ink(WHITE))
        .w_full()
        .wrap()
        .wrap_greedy()
        .reveal(REVEAL)
        .selectable(true)
}
fn paragraph(people: &[Person], nodes: &Value) -> El {
    let Inline {
        text,
        spans,
        links,
        taken,
    } = inline(nodes);
    written(people, text, spans, links, taken)
}
/// What someone wrote, with each skill they picked as a chip that opens it.
pub(super) fn with_skills(people: &[Person], t: &str, run: &str, picked: &Value) -> El {
    let (words, at) = skills::named(t, rows(picked));
    let links = at
        .iter()
        .map(|(r, name)| rune::Link::new(r.clone(), format!("skill:{run}:{name}")))
        .collect();
    let taken = at.iter().map(|(r, _)| r.clone()).collect();
    skills::chips(written(people, words, vec![], links, taken), &at)
}
/// Formatted text from a file, and not from anybody.
pub(super) fn written_down(s: &State, key: &str, data: &Value) -> El {
    blocks(s, &[], "", key, data)
}
/// What an agent was asked to do: what it is for, then the rest on a press.
pub(super) fn brief(s: &State, people: &[Person], a: &Value, key: &str) -> El {
    let whole = &a["brief"];
    let task = field(a, "task").trim();
    let open = s.expanded.contains(key);
    // The first paragraph says what to make. A long one is cut too, for whoever wrote it all in one.
    let gist = rows(whole).first().filter(|b| field(b, "t") == "paragraph");
    let long = |t: &str| t.chars().count() > 280;
    let folds = match gist {
        Some(b) => rows(whole).len() > 1 || long(&inline(&b["children"]).text),
        None => long(task) || task.lines().count() > 4,
    };
    let mut out = stack().w_full().gap(6.);
    out = out.child(match gist {
        _ if (open || !folds) && whole.is_array() => blocks(s, people, "", key, whole),
        Some(b) => paragraph(people, &b["children"]).max_lines(4),
        None if folds && !open => plain_words(people, task).max_lines(4),
        None => plain_words(people, task),
    });
    if folds {
        let to = key.to_owned();
        let name = if open {
            "Show less"
        } else {
            "Show the whole brief"
        };
        out = out.child(
            conversation::toggle_text(key, name, open)
                .on_press(move |s: &mut State| steps::flip(s, &to)),
        )
    }
    out
}
pub(super) fn plain_words(people: &[Person], t: &str) -> El {
    written(people, t.to_owned(), vec![], vec![], vec![])
}
/// The user, as "@You": whom an answer is for.
const YOU: &str = "@you";
pub(super) fn you() -> Person {
    Person {
        name: "You".into(),
        profile: YOU.into(),
        role: String::new(),
        agent: Value::Null,
    }
}
/// The same message, opening with whom it answers, unless it does already.
pub(super) fn answering(v: &Value, to: &str) -> Value {
    let mut v = v.clone();
    if to.is_empty() || field(&v, "text").trim_start().starts_with('@') {
        return v;
    }
    let text = field(&v, "text").to_owned();
    v["text"] = serde_json::json!(format!("@{to} {text}"));
    if let Some(blocks) = v["blocks"].as_array_mut().filter(|b| !b.is_empty()) {
        let first = &mut blocks[0];
        if first["t"] == "paragraph"
            && let Some(words) = first["children"].as_array_mut()
        {
            words.insert(0, serde_json::json!({"t":"text","text":format!("@{to} ")}))
        } else {
            blocks.insert(
                0,
                serde_json::json!({"t":"paragraph","children":[{"t":"text","text":format!("@{to}")}]}),
            )
        }
    }
    v
}
/// Where a text names someone: whole words, outside code and links.
fn mentions<'a>(
    people: &'a [Person],
    text: &str,
    taken: &[std::ops::Range<usize>],
) -> Vec<(std::ops::Range<usize>, &'a Person)> {
    let mut out = vec![];
    for p in people {
        for (at, _) in text.match_indices(p.name.as_str()) {
            let end = at + p.name.len();
            let joins = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '/');
            let start = if text[..at].ends_with('@') {
                at - 1
            } else {
                at
            };
            // A profile called "docs" is also a word: tagged, it is the person.
            let word =
                !p.name.starts_with(char::is_uppercase) || p.name.len() < 3 || p.profile == YOU;
            if word && start == at
                || text[..start].ends_with(joins)
                || text[end..].starts_with(joins)
                || taken.iter().any(|t| t.start < end && start < t.end)
            {
                continue;
            }
            out.push((start..end, p))
        }
    }
    out.sort_by_key(|(r, _)| r.start);
    out
}
fn written(
    people: &[Person],
    text: String,
    mut spans: Vec<rune::Span>,
    mut links: Vec<rune::Link>,
    taken: Vec<std::ops::Range<usize>>,
) -> El {
    let named = mentions(people, &text, &taken);
    let mut faces = vec![];
    let mut met: Vec<&str> = vec![];
    for (range, p) in &named {
        spans.push(rune::Span::new(range.start, range.end).weight(540.).color(
            if p.profile == YOU {
                ink(WHITE)
            } else {
                ink(crate::avatar::tint(&p.agent))
            },
        ));
        if p.profile == YOU {
            continue;
        }
        // Their face the first time; after that the colour says it.
        if !met.contains(&p.name.as_str()) {
            met.push(&p.name);
            faces.push((range.start, *p))
        }
        // The team's profiles have no thread here to open.
        if !field(&p.agent, "id").is_empty() {
            links.push(rune::Link::new(
                range.clone(),
                format!("agent:{}", field(&p.agent, "id")),
            ))
        }
    }
    let mut result = prose(text, spans);
    for (at, p) in faces {
        result = result.inline(
            at,
            rune::InlineBox::new(18., 14.).align(rune::InlineAlign::TextCenter),
            row()
                .a11y_hidden()
                .child(crate::avatar::feeling(&p.agent, 1., Default::default())),
        )
    }
    if !links.is_empty() {
        for link in links {
            result = result.link(link)
        }
        result = result.on_link(|s: &mut State, target, tx| {
            if let Some((kind, id)) = target.split_once(':') {
                match kind {
                    "agent" if !find(s.crew(s.run_of(id)), id).is_null() => {
                        s.select_agent(id.into());
                        tx.scroll_into_view(format!("pane-{id}"))
                    }
                    "run" if !find(&s.runs, id).is_null() => s.open(id.into()),
                    "skill" => skills::open(s, target),
                    "skill-file" => reader::follow(s, id),
                    "web" if id.starts_with("https://") || id.starts_with("http://") => {
                        if tx.open_url_redacted(id).is_err() {
                            s.error = "Unable to open this link.".into()
                        }
                    }
                    _ => s.error = "This link is unavailable.".into(),
                }
            }
        })
    }
    result
}
fn table_row(people: &[Person], cells: &Value, header: bool) -> El {
    let mut r = row().w_full().items_start().gap(12.).px(8.).py(5.);
    for cell in rows(cells) {
        let mut cell =
            paragraph(people, cell).font(TextStyle::new(13., if header { 600. } else { 400. }));
        if header {
            cell = cell.color(ink(MUTED))
        }
        r = r.child(cell.w(0.).grow(1.).shrink().min_w(0.));
    }
    r
}
fn image_path(run: &str, agent: &str, source: &Value) -> Option<String> {
    let id = match field(source, "type") {
        "attachment" => field(source, "id"),
        "inline" => field(source, "attachmentId"),
        "workspace" => {
            let path = field(source, "path");
            if agent.is_empty() || path.split('/').any(|c| matches!(c, "." | ".." | "")) {
                return None;
            }
            return Some(format!(
                "{}/workspace?path={}",
                agent_path(run, agent),
                seg(path)
            ));
        }
        _ => return None,
    };
    if id.is_empty() || matches!(id, "." | "..") {
        return None;
    }
    Some(format!("runs/{}/attachments/{}/content", seg(run), seg(id)))
}

fn media(s: &State, agent: &str, b: &Value, key: &str) -> El {
    let mut card = group()
        .child(sub(field(b, "kind")))
        .child(body(field(b, "alt")));
    if !matches!(field(b, "kind"), "image" | "video" | "audio") {
        return card;
    }
    let Some(path) = image_path(s.run_of(agent), agent, &b["source"]) else {
        return card;
    };
    if b["kind"] != "image" {
        let audio = b["kind"] == "audio";
        if let Some((current, maybe_player)) = &s.clip
            && current == &path
        {
            if let Some(player) = maybe_player {
                if !audio {
                    card = card.child(el().w_full().h(240.).video(player, rune::SurfaceFit::Fit))
                }
                match player.state() {
                    rune::PlayerState::Failed(e) => card = card.child(body(e)),
                    rune::PlayerState::Loading => card = card.child(sub("Loading…")),
                    _ => {
                        let controls = line()
                            .child(chip(
                                &format!("play-{key}"),
                                if player.is_playing() { "Pause" } else { "Play" },
                                true,
                                |s| {
                                    if let Some((_, Some(clip))) = &s.clip {
                                        if clip.is_playing() {
                                            clip.pause()
                                        } else {
                                            if matches!(clip.state(), rune::PlayerState::Ended) {
                                                clip.seek(0.)
                                            }
                                            clip.play()
                                        }
                                    }
                                },
                            ))
                            .child(chip(&format!("restart-{key}"), "Restart", false, |s| {
                                if let Some((_, Some(clip))) = &s.clip {
                                    clip.seek(0.)
                                }
                            }))
                            .child(chip(
                                &format!("mute-{key}"),
                                if player.muted() { "Unmute" } else { "Mute" },
                                false,
                                |s| {
                                    if let Some((_, Some(clip))) = &s.clip {
                                        clip.set_muted(!clip.muted())
                                    }
                                },
                            ))
                            .child(sub(format!(
                                "{:.0} / {:.0} s",
                                player.time(),
                                player.duration().unwrap_or_default()
                            )));
                        card = card.child(controls)
                    }
                }
            } else {
                card = card.child(sub("Loading…"))
            }
            return card.child(chip(key, "Close preview", false, |s| s.clip = None));
        }
        return card.child(chip(
            key,
            if audio {
                "Preview audio"
            } else {
                "Preview video"
            },
            true,
            move |s| {
                s.clip = Some((path.clone(), None));
                s.send(Command::Clip(path.clone(), audio));
            },
        ));
    }
    let name = field(b, "alt").to_owned();
    card.child(chip(key, "Look at image", true, move |s| {
        let item = viewer::Item {
            path: path.clone(),
            name: String::new(),
            media: "image/*".into(),
            summary: if name.is_empty() {
                "Image".into()
            } else {
                name.clone()
            },
            about: String::new(),
        };
        s.look(vec![item], 0, (0.5, 0.5))
    }))
}
fn blocks(s: &State, people: &[Person], agent: &str, key: &str, data: &Value) -> El {
    let mut list = stack().gap(9.);
    for (index, b) in rows(data).iter().enumerate() {
        let block = match field(b, "t") {
            "paragraph" => paragraph(people, &b["children"]),
            "open" => plain_words(people, field(b, "text")),
            "heading" => paragraph(people, &b["children"])
                .font(TextStyle::new(if b["level"] == 1 { 15.5 } else { 14. }, 640.).lh(21.))
                .color(ink(0xffffff))
                .pt(if index == 0 { 0. } else { 6. })
                .mb(-4.),
            "list" => {
                let mut entries = stack().gap(3.);
                for (i, item) in rows(&b["items"]).iter().enumerate() {
                    let bullet = match item["checked"].as_bool() {
                        Some(true) => "☑".to_owned(),
                        Some(false) => "☐".to_owned(),
                        None if b["ordered"] == true => format!(
                            "{}.",
                            b["start"].as_u64().unwrap_or(1).saturating_add(i as u64)
                        ),
                        _ => "•".into(),
                    };
                    entries = entries.child(
                        row()
                            .w_full()
                            .items_start()
                            .child(row().min_w(18.).pr(6.).h(21.).items_center().child(
                                if bullet == "•" {
                                    el().size(4., 4.).ml(3.).radius(2.).fill(veil(0.4))
                                } else {
                                    label(bullet, 13., 450., MUTED)
                                },
                            ))
                            .child(
                                blocks(
                                    s,
                                    people,
                                    agent,
                                    &format!("{key}-{index}-{i}"),
                                    &item["blocks"],
                                )
                                .grow(1.)
                                .shrink()
                                .min_w(0.),
                            ),
                    );
                }
                entries
            }
            "quote" => row()
                .w_full()
                .gap(12.)
                .child(el().w(2.).radius(1.).fill(veil(0.16)))
                .child(
                    blocks(s, people, agent, &format!("{key}-{index}"), &b["blocks"])
                        .w(0.)
                        .grow(1.)
                        .shrink()
                        .min_w(0.),
                ),
            "rule" => el().w_full().h(1.).fill(veil(0.1)),
            "table" => {
                let mut grid = col()
                    .w_full()
                    .child(table_row(people, &b["header"], true))
                    .child(el().w_full().h(1.).fill(veil(0.14)));
                for (i, cells) in rows(&b["rows"]).iter().enumerate() {
                    if i > 0 {
                        grid = grid.child(el().w_full().h(0.5).fill(veil(0.08)))
                    }
                    grid = grid.child(table_row(people, cells, false))
                }
                if !b["truncatedRows"].is_null() || !b["truncatedCols"].is_null() {
                    grid = grid.child(sub("Table shortened"))
                }
                grid
            }
            "code" => {
                let (code, lang) = (field(b, "text"), field(b, "lang"));
                let copy = code.to_owned();
                let mut panel = col()
                    .w_full()
                    .radius(8.)
                    .fill(ink(0).alpha(0.28))
                    .border(0.5, veil(0.08))
                    .child(
                        line()
                            .w_full()
                            .h(28.)
                            .pl(12.)
                            .pr(6.)
                            .child(label(lang, 11.5, 400., DIM))
                            .child(space())
                            .child(
                                button(
                                    line().h(22.).px(6.).child(label("Copy", 11.5, 450., MUTED)),
                                    format!("copy-code-{key}-{index}"),
                                    "Copy code",
                                    false,
                                )
                                .on_press(move |_: &mut State, tx: &mut Tx| tx.copy(copy.clone())),
                            ),
                    )
                    .child(
                        rune::rich(code.to_owned(), steps::highlight(code, lang))
                            .font(TextStyle::new(12.5, 400.).lh(18.).mono())
                            .color(veil(0.85))
                            .w_full()
                            .px(12.)
                            .pb(11.)
                            .wrap()
                            .wrap_greedy()
                            .reveal(REVEAL)
                            .selectable(true),
                    );
                if let Some(n) = b["truncatedLines"].as_u64() {
                    panel = panel.child(sub(format!("{n} more lines")).px(12.).pb(8.))
                }
                panel
            }
            "media" => media(s, agent, b, &format!("media-{key}-{index}")),
            _ => body(field(b, "text")),
        };
        list = list.child(block);
    }
    list
}
pub(super) fn message(s: &State, v: &Value) -> El {
    let written = rows(&v["blocks"]);
    // An agent doesn't mention itself.
    // A hand-back is in the thread of whoever it answers: its words are the helper's.
    let speaker = match field(&v["child"], "agentId") {
        "" => field(v, "agentId"),
        child => child,
    };
    let me = find(s.crew(s.run_of(field(v, "agentId"))), speaker);
    let mut people = s.people(s.run_of(field(v, "agentId")));
    people.retain(|p| p.name != field(me, "called"));
    people.push(you());
    let people = &people[..];
    let mut result = stack().gap(8.);
    if let Some((n, verdict)) = steps::verdict_in(v) {
        if n > 0 {
            let before = Value::Array(written[..n].to_vec());
            result = result.child(blocks(
                s,
                people,
                field(v, "agentId"),
                field(v, "id"),
                &before,
            ))
        }
        result = result.child(steps::card(steps::verdict(&verdict)))
    } else {
        result = result.child(if written.is_empty() {
            // The same shape as one paragraph, so a message keeps its place as it grows.
            stack().gap(9.).child(plain_words(people, field(v, "text")))
        } else {
            blocks(s, people, field(v, "agentId"), field(v, "id"), &v["blocks"])
        })
    }
    if v["truncated"].is_object() {
        result = result.child(sub("Message shortened"))
    }
    result
}

#[test]
fn link_keeps_the_real_destination() {
    let nodes = serde_json::json!([{"t":"strong","children":[{"t":"link","text":"example.org","mismatch":true,"href":"https://example.net/file"}]}]);
    assert_eq!(
        inline(&nodes).text,
        "example.org (https://example.net/file)"
    );
}

#[test]
fn image_actions_only_request_scoped_daemon_content() {
    use serde_json::json;
    assert_eq!(
        image_path(
            "r",
            "a",
            &json!({"type":"remote","url":"https://example.org/image"})
        ),
        None
    );
    assert_eq!(
        image_path("r", "a", &json!({"type":"workspace","path":"../x"})),
        None
    );
    assert_eq!(
        image_path("r", "a", &json!({"type":"workspace","path":"src/a b.png"})).unwrap(),
        "runs/r/agents/a/workspace?path=src%2Fa%20b.png"
    );
    assert_eq!(
        image_path("r", "a", &json!({"type":"inline","attachmentId":"att-42"})).unwrap(),
        "runs/r/attachments/att-42/content"
    );
}

#[test]
fn a_mention_is_a_whole_name_outside_code() {
    let person = |name: &str| Person {
        name: name.into(),
        profile: name.to_lowercase(),
        role: String::new(),
        agent: Value::Null,
    };
    let people = [person("Alba")];
    let text = "@Alba asked; Albany and src/Alba.tsx aren't her, Alba's page is. Alba";
    let code = text.find("Alba.tsx").unwrap();
    let code = code..code + 8;
    let found: Vec<_> = mentions(&people, text, std::slice::from_ref(&code))
        .into_iter()
        .map(|(r, _)| &text[r])
        .collect();
    assert_eq!(found, ["@Alba", "Alba", "Alba"]);
    // A name that is also a word counts only when it is tagged.
    assert_eq!(
        mentions(&[person("docs")], "The docs are @docs's.", &[]).len(),
        1
    );
}
