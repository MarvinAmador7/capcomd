//! The project pane: the open thread's work (tasks.rs), with its changes and its timeline one level in,
//! and the menu of what you can do with the thread. A chat has no work, and no pane.
use super::*;
use serde_json::json;

/// A titled card of rows.
fn block(name: &str, trailing: Option<El>, card: El) -> El {
    let mut head = line()
        .w_full()
        .h(24.)
        .px(6.)
        .child(label(name, 12.5, 540., MUTED).grow(1.).shrink());
    if let Some(t) = trailing {
        head = head.child(t)
    }
    col().w_full().gap(4.).child(head).child(card)
}
fn card() -> El {
    col()
        .w_full()
        .padding(4.)
        .radius(13.)
        .continuous_corners()
        .fill(veil(0.055))
        .border(0.5, veil(0.09))
}
pub(super) fn link(key: &str, name: &str, f: impl Fn(&mut State) + 'static) -> El {
    button(
        line().h(22.).px(6.).child(label(name, 12., 520., MUTED)),
        key,
        name,
        false,
    )
    .on_press(f)
}
pub(super) fn delta(v: &Value) -> El {
    let mut out = line().gap(5.);
    // Neither number: a binary file.
    if v["added"].is_null() && v["removed"].is_null() {
        return out.child(label("binary", 12., 450., DIM));
    }
    for (key, sign, color) in [("added", '+', GREEN), ("removed", '−', 0xff8686)] {
        let n = v[key].as_u64().unwrap_or(0);
        if n > 0 {
            out = out.child(label(format!("{sign}{n}"), 12., 540., color))
        }
    }
    out
}
pub(super) fn file(v: &Value) -> El {
    let path = field(v, "path");
    let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
    line()
        .w_full()
        .h(30.)
        .px(8.)
        .gap(6.)
        .help(path.to_owned())
        .child(label(name, 12.5, 500., WHITE).shrink())
        .child(label(folder, 11.5, 450., DIM).grow(1.).shrink().min_w(0.))
        .child(delta(v))
}
fn files(d: &Value) -> El {
    let all = rows(&d["files"]);
    if all.is_empty() {
        return empty("No changes yet", "Files your agents change show up here.");
    }
    let mut by: Vec<(&str, El)> = vec![];
    let mut sorted: Vec<_> = all.iter().collect();
    sorted.sort_by_key(|f| field(f, "path").rsplit_once('/').map_or("", |p| p.0));
    for f in sorted {
        let folder = field(f, "path").rsplit_once('/').map_or("", |p| p.0);
        let mut row = f.clone();
        // The heading names the folder already.
        row["path"] = json!(field(f, "path").rsplit('/').next());
        let row = file(&row).help(field(f, "path").to_owned());
        match by.last_mut() {
            Some((name, c)) if *name == folder => {
                *c = std::mem::replace(c, el()).child(row);
            }
            _ => by.push((folder, card().child(row))),
        }
    }
    let mut out = stack().gap(14.);
    for (folder, c) in by {
        out = out.child(block(
            if folder.is_empty() {
                "Project folder"
            } else {
                folder
            },
            None,
            c,
        ))
    }
    out
}

/// One line of the timeline in people's words, or nothing for bookkeeping.
fn event(s: &State, e: &Value) -> Option<(String, u32)> {
    let id = field(e, "agentId");
    let own = s.lead(&s.run)["id"] == id;
    let who = find(&s.agents, id);
    let name = if who.is_null() || (own && field(who, "called").is_empty()) {
        "The planner"
    } else {
        super::who(who)
    };
    let kind = field(e, "type");
    Some(match kind {
        "run.created" => ("Thread started".into(), DIM),
        "agent.spawned" if own => return None,
        "agent.spawned" => (format!("{name} joined"), ACCENT),
        "agent.done" if own => return None,
        "agent.done" => (format!("{name} finished"), GREEN),
        "agent.failed" => (format!("{name} ran into a problem"), AMBER),
        "agent.cancelled" => (format!("{name} was stopped"), DIM),
        "agent.continued" if own => return None,
        "agent.continued" => (format!("{name} went back to work"), ACCENT),
        "run.goal_completed" => (field(e, "text").to_owned(), GREEN),
        "run.failed" | "run.cancelled" | "run.archived" | "run.restored" => {
            (field(e, "text").to_owned(), AMBER)
        }
        k if k.starts_with("merge.")
            || k.starts_with("verify.")
            || k.starts_with("approval.")
            || k.starts_with("pull_request.") =>
        {
            (plain(s, field(e, "text")), ACCENT)
        }
        _ => return None,
    })
}
/// The daemon's sentence with names in place of ids.
fn plain(s: &State, said: &str) -> String {
    let named: Vec<String> = said
        .replace("Agent agt-", "agt-")
        .split_whitespace()
        .filter(|w| !w.starts_with("vfy-") && !w.starts_with("mrg-"))
        .map(|w| {
            let id = w.trim_end_matches([',', '.', ':']);
            if !id.starts_with("agt-") {
                return w.to_owned();
            }
            let who = find(&s.agents, id);
            let own = s.lead(&s.run)["id"] == id;
            let name = if who.is_null() || (own && field(who, "called").is_empty()) {
                "the planner"
            } else {
                super::who(who)
            };
            format!("{name}{}", &w[id.len()..])
        })
        .collect();
    let line = named.join(" ");
    let mut c = line.chars();
    c.next()
        .map(|f| f.to_uppercase().to_string() + c.as_str())
        .unwrap_or_default()
}
fn ago(at: &str) -> String {
    let Some(then) = steps::millis(at) else {
        return String::new();
    };
    match (steps::now() - then).max(0) / 60_000 {
        0 => "now".into(),
        n @ 1..=59 => format!("{n} min"),
        n @ 60..=1439 => format!("{} h", n / 60),
        n => format!("{} d", n / 1440),
    }
}
fn activity(s: &State, d: &Value) -> El {
    let mut c = card().py(6.);
    let mut any = false;
    for e in rows(d).iter().rev() {
        let Some((said, color)) = event(s, e) else {
            continue;
        };
        any = true;
        c = c.child(
            row()
                .w_full()
                .items_start()
                .gap(10.)
                .px(8.)
                .py(6.)
                .child(row().h(18.).items_center().child(dot(color)))
                .child(
                    text(said)
                        .w(0.)
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .font(TextStyle::new(13., 460.))
                        .color(ink(WHITE))
                        .wrap(),
                )
                .child(label(ago(field(e, "ts")), 12., 450., DIM)),
        )
    }
    if any {
        c
    } else {
        empty("Nothing yet", "What your agents do shows up here.")
    }
}
pub(super) fn empty(name: &str, what: &str) -> El {
    col()
        .w_full()
        .items_center()
        .gap(4.)
        .py(28.)
        .child(label(name, 13.5, 560., WHITE))
        .child(sub(what))
}

/// The way back to the work, and where you are.
fn deep_head(name: &str) -> El {
    line().w_full().child(
        button(
            line()
                .h(28.)
                .pl(4.)
                .pr(9.)
                .gap(3.)
                .shrink()
                .min_w(0.)
                .child(icon(&LEFT, 15.).color(ink(MUTED)))
                .child(label(name, 13., 560., WHITE).shrink().min_w(0.)),
            "tasks-back",
            format!("{name}. Back to the tasks"),
            false,
        )
        .help("Back  Esc")
        .radius(10.)
        .shrink()
        .min_w(0.)
        .on_press(|s: &mut State| s.show_overview(Overview::Tasks)),
    )
}
/// The pane itself. `tools`: it carries the thread's menu and its own button, because no header above it does.
pub(super) fn pane(s: &State, tools: bool) -> El {
    let none = Value::Null;
    let d = |k: &str| s.details.get(k).unwrap_or(&none);
    let all = tasks::all(s);
    let open = all.iter().find(|t| t.key == s.task);
    // A task that is gone leaves its page.
    let tab = match s.overview {
        Overview::Task if open.is_none() => Overview::Tasks,
        tab => tab,
    };
    let (key, title, content) = match (tab, open) {
        (Overview::Task, Some(t)) => ("task", deep_head(t.name), tasks::one(s, t, &all)),
        (Overview::Files, _) => ("files", deep_head("Changes"), files(d("files"))),
        (Overview::Activity, _) => (
            "activity",
            deep_head("Activity"),
            activity(s, d("lifecycle")),
        ),
        _ => ("tasks", tasks::head(s, &all), tasks::content(s, &all)),
    };
    let deep = key != "tasks";
    let mut head = line()
        .w_full()
        .h(41.)
        .pl(if deep { 8. } else { 14. })
        .pr(8.)
        .window_drag()
        .child(title.w(0.).grow(1.).shrink().min_w(0.));
    if tools {
        head = head.child(thread_tools(s))
    }
    let side = if matches!(key, "files" | "activity") {
        10.
    } else {
        0.
    };
    let mut page = col()
        .key(format!("overview-{key}-page"))
        .w_full()
        .h_full()
        // One level in lies to the right: it pushes the tasks out, and is pushed back.
        .transition(pushed(
            crate::panes::OVERVIEW * if deep { 1. } else { -1. },
            0.,
        ))
        .child(head)
        .child(
            scroll(&format!("{key}-scroll"))
                .px(side)
                .pt(2.)
                .pb(12.)
                .child(content),
        );
    if key == "task"
        && let Some(foot) = open.and_then(|t| tasks::foot(t))
    {
        page = page.child(foot)
    }
    col()
        .w(crate::panes::OVERVIEW)
        .h_full()
        .role("group")
        .label("Project")
        .radius(12.)
        .continuous_corners()
        .clip_rounded(12.)
        .child(row().w_full().h(0.).grow(1.).clip_x().child(page))
}

/// What you can do with the thread itself.
pub(super) fn menu(s: &State, cx: &Cx<State>) -> El {
    let r = find(&s.runs, &s.run);
    let mut menu = dropdown(cx, "thread-options", "thread-menu", 210., true, false, 220.)
        .role("menu")
        .label("This thread")
        .modal(true, |s: &mut State| s.thread_menu = false);
    let mut add = |key: &str, name: &str, trailing: Option<El>, f: Box<dyn Fn(&mut State)>| {
        let mut item = line()
            .w_full()
            .px(8.)
            .h(30.)
            .child(label(name, 12.5, 470., WHITE).grow(1.).shrink());
        if let Some(t) = trailing {
            item = item.child(t)
        }
        let row = button(item, key, name, false)
            .role("menuitem")
            .radius(6.)
            .on_press(move |s: &mut State| {
                s.thread_menu = false;
                f(s)
            });
        menu = std::mem::replace(&mut menu, el()).child(row)
    };
    if active(r) {
        let paused = r["state"] == "paused" || s.agents.iter().any(|v| v["status"] == "paused");
        let (name, verb) = if paused {
            ("Resume", "resume")
        } else {
            ("Pause", "pause")
        };
        add("pause", name, None, Box::new(move |s| s.control(verb)));
    }
    if s.working(&s.run) {
        add(
            "stop",
            "Stop",
            Some(label("⌘.", 12., 480., DIM)),
            Box::new(|s| s.stop_run(&s.run.clone())),
        );
    }
    let hint = |t: &str| Some(label(t, 12., 480., DIM));
    let changed = s.details.get("files");
    if changed.is_some_and(|f| !rows(&f["files"]).is_empty()) {
        add(
            "overview-files",
            "Changes",
            None,
            Box::new(|s| s.show_overview(Overview::Files)),
        );
    }
    add(
        "overview-activity",
        "Activity",
        hint("⌘T"),
        Box::new(|s| s.show_overview(Overview::Activity)),
    );
    add(
        "board",
        "Run board",
        None,
        Box::new(|s| s.go(Page::Detail("board"))),
    );
    if s.agents.len() > 1 {
        let on = s.prefs.follow;
        add(
            "follow",
            "Follow whoever is working",
            on.then(|| icon(&branch_menu::CHECK, 13.).color(ink(WHITE))),
            Box::new(|s| {
                s.prefs.follow = !s.prefs.follow;
                s.save()
            }),
        );
    }
    let on = s.prefs.tools;
    add(
        "tools",
        "Show tool calls",
        on.then(|| icon(&branch_menu::CHECK, 13.).color(ink(WHITE))),
        Box::new(|s| {
            s.prefs.tools = !s.prefs.tools;
            s.save();
            s.load_steps()
        }),
    );
    let goal = s.details.get("goal");
    if goal.is_some_and(|g| g["state"] == "ready" && g["pullRequest"].is_null()) {
        add(
            "keep",
            "Keep the branch…",
            None,
            Box::new(|s| s.go(Page::Confirm("keep-branch"))),
        );
    }
    if r["archived"] == true {
        add(
            "restore",
            "Restore",
            None,
            Box::new(|s| s.control("restore")),
        );
    } else if !s.working(&s.run) {
        add(
            "archive",
            "Archive",
            None,
            Box::new(|s| s.archive(&s.run.clone())),
        );
    }
    menu
}
