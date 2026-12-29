//! What search finds. One function for each kind of thing, and one line in `ALL`.
use super::*;

/// The kinds, in the order of their tabs. Between equal matches the earlier kind comes first.
pub(super) static ALL: &[Source] = &[
    Source {
        name: "Threads",
        items: threads,
    },
    Source {
        name: "Agents",
        items: agents,
    },
    Source {
        name: "Artifacts",
        items: artifacts,
    },
    Source {
        name: "Projects",
        items: projects,
    },
    Source {
        name: "Skills",
        items: skills,
    },
    Source {
        name: "Actions",
        items: actions::items,
    },
    Source {
        name: "Settings",
        items: settings,
    },
];
/// The headings there are before anything is typed.
pub(super) const FRONT: [&str; 4] = ["Needs you", "Recent", "This thread", "Actions"];

/// The folder of the project in front: the open thread's, or the one chosen on Home.
fn here(s: &State) -> Option<String> {
    let run = s.run_of(s.focus());
    let thread =
        (s.page == Page::Run).then(|| s.team_path(if run.is_empty() { &s.run } else { run }));
    thread
        .flatten()
        .or_else(|| Some(s.prefs.repo.clone()).filter(|r| !r.is_empty()))
}
/// Ask for what may not be there yet. What is already known shows at once.
pub(super) fn load(s: &mut State) {
    s.get(Query::Known);
    if let Some(repo) = here(s) {
        s.get(Query::Skills(repo))
    }
}
/// Can something open beside what is on screen?
fn beside(s: &State) -> bool {
    s.page == Page::Run && !s.columns().is_empty()
}

fn threads(s: &State) -> Vec<Item<'_>> {
    // The project is named only on threads of another one.
    let front = match s.page {
        Page::Run => folders::of(find(&s.runs, &s.run)),
        _ => "",
    };
    let mut found: Vec<_> = s
        .runs
        .iter()
        .filter(|r| r["archived"] != true)
        .map(|r| {
            let run = field(r, "id");
            let lead = s.lead(run);
            let (rank, state, tone) = super::super::beside::standing(s, r);
            let at = steps::millis(field(lead, "updatedAt"))
                .or_else(|| steps::millis(field(r, "createdAt")));
            let age = at
                .map(|at| tasks::ago(steps::now() - at))
                .unwrap_or_default();
            let ask = s.approvals.get(run).and_then(|a| a.first());
            let agent = ask.map_or(field(lead, "id"), requester).to_owned();
            let id = run.to_owned();
            let goal: String = field(r, "goal").chars().take(300).collect();
            let mut item = Item::new(
                format!("thread-{run}"),
                Mark::Face(if lead.is_null() { r } else { lead }),
                s.project(r),
                if rank == 0 { "Answer" } else { "Open" },
                {
                    let (id, agent) = (id.clone(), agent.clone());
                    move |s, _| s.attend(&id, &agent)
                },
            )
            .about(ask.map_or(
                if folders::of(r) == front {
                    ""
                } else {
                    folders::of(r)
                },
                |a| field(a, "question"),
            ))
            .words(format!("{} {goal}", folders::of(r)));
            item = match rank {
                0 => item.front(Some("Needs you")).hint(state, tone),
                1 => item.hint(state, tone),
                _ if state == "Done" => item.hint(age, DIM),
                _ => item.hint(format!("{state} {age}"), tone),
            };
            // What is on screen isn't somewhere to go.
            if rank > 0 && !(s.page == Page::Run && s.visible(run)) {
                item = item.front(Some("Recent"))
            }
            if beside(s) {
                item = item.also("Open beside", move |s, _| s.beside_in(&id, agent.clone()))
            }
            (rank.min(1), std::cmp::Reverse(at), item)
        })
        .collect();
    found.sort_by_key(|t| (t.0, t.1));
    let mut out: Vec<_> = found.into_iter().map(|t| t.2).collect();
    // The open thread's helpers are found by name, never listed.
    if s.page == Page::Run {
        let lead = &s.lead(&s.run)["id"];
        out.extend(s.agents.iter().filter(|a| a["id"] != *lead).map(|a| {
            let id = field(a, "id").to_owned();
            let split = id.clone();
            Item::new(
                format!("helper-{id}"),
                Mark::Face(a),
                s.name(&s.run, a),
                "Open",
                move |s, _| s.select_agent(id.clone()),
            )
            .about("In this thread")
            .words(field(a, "profile"))
            .also("Open beside", move |s, _| s.beside(split.clone()))
            .quiet()
        }))
    }
    out
}

fn artifacts(s: &State) -> Vec<Item<'_>> {
    let all = s.artifacts.all.iter().rev();
    all.map(|a| {
        let id = field(a, "id").to_owned();
        Item::new(
            format!("artifact-{id}"),
            Mark::Icon(&super::super::artifact::CHART),
            field(a, "name"),
            "Open",
            move |s, _| s.visit_artifact(&id),
        )
        .about(folders::name(field(a, "project")))
        .words("artifact page dashboard")
    })
    .collect()
}

fn agents(s: &State) -> Vec<Item<'_>> {
    let front = here(s);
    let mut homes = s.homes();
    homes.sort_by_key(|h| Some(&h.0) != front.as_ref());
    let mut out = vec![];
    for (path, folder) in homes {
        let away = front.as_deref() != Some(path.as_str());
        let profiles = s.teams.get(&path).map_or(&[][..], |t| rows(&t["profiles"]));
        for p in profiles {
            let name = field(p, "name");
            if title(p) == "Untitled" || !made(name) {
                continue;
            }
            let (repo, who) = (path.clone(), name.to_owned());
            let (repo2, who2) = (path.clone(), name.to_owned());
            out.push(
                Item::new(
                    format!("agent-{path}-{name}"),
                    Mark::Face(p),
                    called(p),
                    "Give a task",
                    move |s, tx| {
                        s.meet(&repo, &who);
                        tx.focus("goal", false)
                    },
                )
                .about(role(p))
                .words(format!("{name} {folder}"))
                .hint(if away { folder.as_str() } else { "" }, DIM)
                .also("See profile", move |s, _| s.meet(&repo2, &who2)),
            )
        }
    }
    // A swarm is one line, however many there are.
    if s.page == Page::Run {
        let lead = &s.lead(&s.run)["id"];
        let swarm = s
            .agents
            .iter()
            .filter(|a| a["id"] != *lead && swarming(&s.agents, a));
        let (mut all, mut busy) = (0, 0);
        for a in swarm {
            all += 1;
            busy += usize::from(matches!(field(a, "status"), "running" | "pending"))
        }
        if all > 0 {
            let name = format!(
                "{all} helper{} in this thread",
                if all == 1 { "" } else { "s" }
            );
            out.push(
                Item::new(
                    "helpers",
                    Mark::Icon(&BOARD),
                    name,
                    "See their tasks",
                    |s, _| s.show_overview(Overview::Tasks),
                )
                .about(format!("{busy} working")),
            )
        }
    }
    out
}

fn projects(s: &State) -> Vec<Item<'_>> {
    let mut found: Vec<(&str, usize, Option<&str>)> = vec![];
    // The newest thread is the first one the daemon lists.
    for r in s
        .runs
        .iter()
        .filter(|r| r["archived"] != true && !field(r, "repo").is_empty())
    {
        let name = folders::of(r);
        match found.iter_mut().find(|f| f.0 == name) {
            Some(f) => f.1 += 1,
            None => found.push((name, 1, Some(field(r, "id")))),
        }
    }
    let mut out: Vec<Item> = found
        .into_iter()
        .map(|(name, n, newest)| {
            let (run, new) = (newest.unwrap_or_default().to_owned(), name.to_owned());
            Item::new(
                format!("project-{name}"),
                Mark::Project(name),
                name,
                "Open",
                move |s, _| s.open(run.clone()),
            )
            .about(format!("{n} thread{}", if n == 1 { "" } else { "s" }))
            .also("New thread there", move |s, tx| {
                s.start_in(&new);
                tx.focus("goal", false)
            })
        })
        .collect();
    // Those without a thread yet.
    for (path, _) in s.homes() {
        let Some(path) = known(s, &path) else {
            continue;
        };
        let name = folders::name(path);
        if out.iter().any(|i| i.name == name)
            || s.homes().iter().any(|h| h.0 == path && h.1 != name)
        {
            continue;
        }
        let to = path.to_owned();
        out.push(
            Item::new(
                format!("project-{name}"),
                Mark::Project(name),
                name,
                "New thread there",
                move |s, tx| {
                    s.select_repo(to.clone());
                    tx.focus("goal", false)
                },
            )
            .about("No threads yet"),
        )
    }
    out
}
fn known<'a>(s: &'a State, path: &str) -> Option<&'a str> {
    rows(&s.known["projects"])
        .iter()
        .map(|p| field(p, "path"))
        .find(|p| *p == path)
}

fn skills(s: &State) -> Vec<Item<'_>> {
    let Some(repo) = here(s) else { return vec![] };
    s.skills
        .get(&repo)
        .map_or(&[][..], rows)
        .iter()
        .filter(|v| v["off"] != true)
        .map(|v| {
            let id = super::skills::id(v).to_owned();
            let (repo, read) = (repo.clone(), id.clone());
            let verb = if s.page == Page::Run {
                "Use in this thread"
            } else {
                "Use in a new thread"
            };
            Item::new(
                format!("skill-{id}"),
                Mark::Icon(&super::skills::BOOK),
                field(v, "name"),
                verb,
                move |s, tx| super::skills::add(s, tx, &id),
            )
            .about(field(v, "description"))
            .words(field(v, "plugin"))
            .also("Read it", move |s, _| s.read_skill(repo.clone(), &read))
        })
        .collect()
}

fn settings(s: &State) -> Vec<Item<'_>> {
    let mut out = vec![];
    for section in std::iter::once(section::STATUS).chain(section::GENERAL..=section::ABOUT) {
        // The actions with a shortcut are here already.
        if section != section::SHORTCUTS {
            for g in preferences::groups_of(s, section) {
                out.extend(
                    g.rows
                        .into_iter()
                        .filter_map(|r| setting(s, section, &g.name, r)),
                )
            }
        }
        out.push(
            Item::new(
                format!("section-{section}"),
                Mark::Icon(&GEAR),
                format!("{} settings", SECTIONS[section]),
                "Open",
                move |s, _| {
                    s.go(Page::Settings);
                    s.section(section)
                },
            )
            .words(match section {
                section::STATUS => "daemon service connection",
                section::GENERAL => "login startup folder",
                section::SHORTCUTS => "keyboard keys",
                section::ABOUT => "version onboarding introduction",
                _ => "",
            }),
        )
    }
    out
}
/// A setting as a row of search: a switch turns right there, the rest open where they are.
fn setting<'a>(s: &'a State, section: usize, group: &str, r: preferences::Row) -> Option<Item<'a>> {
    use preferences::Kind;
    if r.label.is_empty() {
        return None;
    }
    let about = if section == section::ACCOUNTS {
        format!("{group} · {}", SECTIONS[section])
    } else {
        SECTIONS[section].to_owned()
    };
    if matches!(r.kind, Kind::Layouts) {
        return Some(
            Item::new("set-layout", Mark::Icon(&GEAR), "Layout…", "", |_, _| ())
                .about(about)
                .words(r.words)
                .into_step(
                    s,
                    Step {
                        name: "Layout",
                        items: layouts,
                    },
                ),
        );
    }
    let id = format!("set-{}", r.id);
    let words = format!("{} {}", r.words, r.help);
    let easy = !r.locked_now() && section != section::STATUS;
    if let (Kind::Switch(on, act), true) = (&r.kind, easy) {
        let act = act.clone();
        return Some(
            Item::new(id, Mark::Icon(&GEAR), r.label.clone(), "", move |s, tx| {
                act(s, tx)
            })
            .about(about)
            .words(words)
            .switch(*on),
        );
    }
    let at = r.id.clone();
    Some(
        Item::new(id, Mark::Icon(&GEAR), r.label, "Open", move |s, _| {
            s.go(Page::Settings);
            preferences::show_setting(s, section, &at)
        })
        .about(about)
        .words(words),
    )
}
fn layouts(s: &State) -> Vec<Item<'_>> {
    preferences::LAYOUTS
        .iter()
        .map(|(id, name, layout)| {
            Item::new(*id, Mark::Icon(&GEAR), *name, "Use it", |s, _| {
                s.set_layout(*layout)
            })
            .now(s.prefs.layout == *layout)
        })
        .collect()
}

/// What was typed, as a new thread: search is never a dead end.
pub(super) fn ask<'a>(s: &'a State, words: &str) -> Option<Item<'a>> {
    let repo = here(s).filter(|_| s.online)?;
    let team = s.teams.get(&repo).map_or(&[][..], |t| rows(&t["profiles"]));
    let leader = s.leader(&repo);
    let leader = team
        .iter()
        .find(|p| !leader.is_empty() && p["name"] == *leader);
    let mark = leader.map_or(Mark::Icon(&actions::TALK), Mark::Face);
    let name = match leader {
        Some(p) => format!("Ask {}: {words}", called(p)),
        None => format!("Start a thread: {words}"),
    };
    let (text, aside) = (words.to_owned(), words.to_owned());
    // Words already waiting in the box on Home are the user's: these go after them, unsent.
    let draft = s.draft_waits();
    let verb = if draft {
        "Add to your draft"
    } else {
        "Start a thread"
    };
    let item = Item::new("ask", mark, name, verb, move |s, tx| {
        s.ask(&repo, &text, tx)
    });
    Some(if beside(s) {
        item.also("Start beside", move |s, tx| {
            s.split_into(false, tx);
            let id = s.focus().to_owned();
            if let Some(tab) = s.panes.tabs.get_mut(&id) {
                tab.goal = TextEdit::new(&aside);
                s.start_tab(&id)
            }
        })
    } else {
        item
    })
}
