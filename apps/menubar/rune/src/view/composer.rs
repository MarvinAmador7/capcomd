use super::*;
use crate::files;

/// The branch a thread starts from. A folder has none.
fn branch(s: &State) -> Option<El> {
    if s.prefs.repo.is_empty() || s.only_folder() {
        return None;
    }
    let base = branch_menu::base(s);
    let mut names = line()
        .h(26.)
        .gap(5.)
        .px(7.)
        .child(icon(&BRANCH, 13.).color(ink(MUTED)))
        .child(
            label(
                if base.is_empty() { "Branch" } else { base },
                12.5,
                400.,
                WHITE,
            )
            .shrink()
            .min_w(0.),
        );
    // The agent names the new branch; only a name somebody typed is worth a place here.
    if !s.branch.text.is_empty() {
        names = names
            .child(row().w(13.).min_w(13.).child(label("→", 12., 400., DIM)))
            .child(label(&s.branch.text, 12.5, 400., MUTED).shrink().min_w(0.))
    }
    Some(
        button(names, "branch", "Base branch", false)
            .radius(13.)
            .max_w(200.)
            .shrink()
            .min_w(36.)
            .a11y_value(base)
            .expanded(s.branch_menu.is_some())
            .on_press(|s: &mut State, tx: &mut Tx| branch_menu::toggle(s, tx)),
    )
}

pub(super) fn home(s: &State, accent: Color) -> El {
    // From the press of Return the conversation is on screen, before the daemon answers. If it
    // refuses, the goal is back in its box.
    if s.starting {
        let files = s.files.out.get(&files::goal());
        let run = serde_json::json!({"goal": skills::said(&s.goal).trim(), "files": files, "skills": skills::picked(&s.goal)});
        let mut page = col()
            .w_full()
            .h_full()
            .child(conversation::opening(s, &run));
        if s.slow {
            page = page.child(row().w_full().center().py(12.).child(sub(
                "This is taking longer than usual. Your message is saved.",
            )))
        }
        return page;
    }
    let card = goal_box(s, accent, None);
    let hero = stack()
        .items_center()
        .gap(20.)
        .child(marks::home_mark())
        .child(
            col().gap(7.).items_center().child(
                label(
                    if s.guided {
                        "What should your crew build first?"
                    } else {
                        "What are we building?"
                    },
                    26.,
                    600.,
                    0xf5f5f7,
                )
                .key("heading"),
            ),
        );
    let mut live = stack().max_w(680.).gap(8.);
    // A fixed sidebar already lists who needs you and what is running.
    let listed = !s.guided && s.sidebar() && !s.prefs.hide_sidebar;
    if s.count() > 0 && !listed {
        live = live.child(chip(
            "inbox-count",
            &format!("Needs you · {}", s.count()),
            true,
            |s| s.go(Page::Team),
        ))
    }
    let runs: Vec<_> = s
        .runs
        .iter()
        .filter(|v| {
            !listed
                && (active(v)
                    || s.approvals
                        .get(field(v, "id"))
                        .is_some_and(|a| !a.is_empty()))
        })
        .collect();
    if !runs.is_empty() {
        live = live.child(sub(format!("Running    {}", runs.len())));
        for r in runs {
            live = live.child(run_card(s, r, "running"))
        }
    }
    // The goal stays put at the bottom; only what is above it scrolls.
    let page = col()
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .items_center()
        .child(
            scroll("home-scroll").px(16.).items_center().child(
                stack()
                    .min_h_frac(1.)
                    .items_center()
                    .center()
                    .gap(28.)
                    .py(24.)
                    .child(hero)
                    .child(live),
            ),
        )
        .child(
            col().w_full().px(16.).pb(16.).items_center().child(
                col()
                    .w_full()
                    .max_w(720.)
                    .child(card.max_w(720.))
                    .children(project::notice(s)),
            ),
        );
    attach::target(s, page, &files::goal())
}

/// Attach files to what is being written.
pub(super) fn add_files(key: &str, to: files::Place) -> El {
    button(
        row()
            .size(30., 30.)
            .center()
            .child(icon(&PLUS, 17.).color(ink(MUTED))),
        key,
        "Attach files",
        false,
    )
    .help("Attach files")
    .radius(15.)
    .on_press(move |_: &mut State, tx: &mut Tx| attach::choose(tx, to.clone()))
}
/// The box beside a thread's own: what is typed, with its controls on a row below.
pub(super) fn card(s: &State, key: &str, to: &files::Place, editor: El, tools: El) -> El {
    let dragged = s.dragged(to).is_some();
    group()
        .key(format!("box-{key}"))
        .padding(8.)
        .gap(4.)
        .radius(21.)
        .continuous_corners()
        .fill(ink(0).alpha(0.22))
        .border(
            if dragged { 1. } else { 0.5 },
            veil(if dragged { 0.42 } else { 0.11 }),
        )
        .child(attach::boxed(s, to, editor))
        .child(tools)
        .children(vault::caught(s, to))
}

/// Where a goal is typed. On a member's page it is a task for them, so there is nobody to choose.
pub(super) fn goal_box(s: &State, accent: Color, who: Option<&str>) -> El {
    let hint = who.map_or_else(
        || {
            if s.prefs.repo.is_empty() {
                "A page for a fig farm…".to_owned()
            } else {
                "Describe what you want…".to_owned()
            }
        },
        |name| format!("Give {name} a task…"),
    );
    let said = who.map_or_else(
        || "Describe a project for your agents".to_owned(),
        |_| hint.trim_end_matches('…').to_owned(),
    );
    let start = if who.is_some() {
        State::start_member
    } else {
        State::start
    };
    let editor = prose(&s.goal, "goal", &said)
        .font(TextStyle::new(15., 400.))
        .padding(4.)
        .placeholder(hint.clone(), ink(DIM))
        .on_edit(|s: &mut State| &mut s.goal)
        .on_submit(move |s: &mut State, _| start(s));
    let to = files::goal();
    let dragged = s.dragged(&to).is_some();
    let editor = attach::pasting(editor, &to);
    let editor = area(skills::picking(editor, "goal"), 58., 10);
    // One quiet row under the goal: nothing is outlined, and only Start is filled.
    let mut tools = line().w_full().gap(4.);
    {
        tools = tools.child(
            button(
                row()
                    .size(30., 30.)
                    .center()
                    .child(icon(&PLUS, 17.).color(ink(MUTED))),
                "add",
                "Attach files",
                false,
            )
            .help("Attach files")
            .on_press(|_: &mut State, tx: &mut Tx| attach::choose(tx, files::goal()))
            .radius(15.),
        )
    }
    if s.adding {
        tools = tools.child(sub("Opening the folder…"))
    } else {
        tools = tools.child(project::chip(s)).children(branch(s))
    }
    tools = tools.child(place::switch(s)).child(space());
    // Whoever the words open with is who starts.
    let told = who.is_none().then(|| tag_menu::first(s)).flatten();
    if let Some(p) = &told {
        tools = tools.child(
            line()
                .key("addressed")
                .h(26.)
                .gap(6.)
                .px(7.)
                .child(crate::avatar::feeling(
                    &p.agent,
                    1.,
                    crate::mood::Mood::Rest,
                ))
                .child(label(&p.name, 12.5, 400., WHITE)),
        )
    } else if who.is_none() {
        tools = tools.children(lead_menu::trigger(s, None))
    }
    // One member on their own runs with their profile's model.
    if who.is_none() && told.is_none() && (s.profile.is_empty() || !lead_menu::has_team(s, None)) {
        // Long names give way before the model does.
        tools = tools.child(model_menu::trigger(s, None).shrink_by(0.1))
    }
    tools = tools.child(send(
        "start",
        if who.is_some() {
            "Start the task"
        } else {
            "Start the project"
        },
        s.online && !s.busy && !s.adding && s.hold().is_none() && s.sendable(&to, &s.goal.text),
        start,
    ));
    let mut card = group()
        .key("box-goal")
        .padding(12.)
        .gap(6.)
        .radius(18.)
        .fill(ink(0).alpha(0.24))
        .border(
            if dragged { 1. } else { 0.5 },
            if dragged {
                veil(0.42)
            } else if s.goal.focused {
                accent
            } else {
                veil(0.14)
            },
        );
    card = card
        .child(attach::boxed(s, &to, editor))
        .child(tools)
        .children(vault::caught(s, &to));
    if s.goal.focused {
        card = card.shadow(0., 3., accent.alpha(0.22))
    }
    card
}

pub(super) fn folder(s: &State, accent: Color) -> El {
    let choose = button(
        line().px(10.).h(32.).child(sub("Browse…")),
        "browse",
        "Browse for a project folder…",
        true,
    )
    .on_press(|s: &mut State, tx: &mut Tx| project::pick(tx, &s.path.text));
    let mut list = stack().child(
        group()
            .child(
                line()
                    .child(sub("New folders"))
                    .child(chip(
                        "defaults",
                        "Use suggested settings",
                        s.automatic,
                        |s| s.automatic = true,
                    ))
                    .child(chip("review", "Review setup options", !s.automatic, |s| {
                        s.automatic = false
                    })),
            )
            .child(
                line()
                    .child(
                        input(&s.path, "path", "Absolute path to the project")
                            .single_line()
                            .on_edit(|s: &mut State| &mut s.path)
                            .on_submit(|s: &mut State, _| s.inspect_folder()),
                    )
                    .child(choose)
                    .child(chip("inspect", "Check folder", true, State::inspect_folder)),
            ),
    );
    if !s.inspect.is_null() && s.inspected_path == s.path.text.trim() {
        let d = &s.inspect;
        let p = field(d, "root");
        let path = if p.is_empty() {
            s.inspected_path.clone()
        } else {
            p.into()
        };
        let mut card = group().child(heading(title(d))).child(sub(&path));
        for problem in rows(&d["problems"]) {
            card = card.child(body(problem.as_str().unwrap_or(field(problem, "message"))))
        }
        if d["configured"] != true && rows(&d["problems"]).is_empty() {
            card = card.child(configuration(s, accent));
        }
        list = list.child(card);
    }
    list = list.child(heading("Projects"));
    if !s.prefs.repo.is_empty() {
        list = list.child(chip("remove", "Clear selection", false, |s| {
            s.select_repo(String::new())
        }))
    }
    for v in rows(&s.known["projects"]) {
        let p = field(v, "path").to_owned();
        list = list.child(
            button(
                line()
                    .w_full()
                    .h(42.)
                    .px(10.)
                    .child(folders::badge(folders::name(&p), 20.))
                    .child(label(title(v), 13., 540., WHITE))
                    .child(sub(&p).shrink()),
                format!("known-{p}"),
                title(v),
                p == s.prefs.repo,
            )
            .on_press(move |s: &mut State| {
                s.path = TextEdit::new(&p);
                s.inspect_folder()
            }),
        );
    }
    list
}

/// Where a run's finished work lands.
pub(super) fn goal_branch(s: &State) -> El {
    let mut list = stack().child(chip(
        "direct",
        "Merge into the target directly",
        s.direct,
        |s| s.direct = !s.direct,
    ));
    if !s.direct {
        list = list.child(
            input(&s.branch, "branch-name", "Automatic branch name")
                .w_full()
                .single_line()
                .fill(ink(CARD))
                .on_edit(|s: &mut State| &mut s.branch),
        )
    }
    list.child(chip("apply-base", "Done", true, State::back))
}

fn configuration(s: &State, accent: Color) -> El {
    let d = &s.inspect;
    let land = if s.merge_mode == "pr" {
        "Pull request".to_owned()
    } else {
        format!("Pushes to {}", s.target)
    };
    let mut form = stack()
        .child(
            line()
                .child(marks::place("github", 15.))
                .child(sub("Repository")),
        )
        .child(body(format!("Repository: {}", field(d, "github"))))
        .child(
            line()
                .child(sub("Target branch").role("presentation"))
                .child(space())
                .child(
                    chip("target", &s.target, true, |s| {
                        if !s.expanded.remove("branches") {
                            s.expanded.insert("branches".into());
                        }
                    })
                    .role("combobox")
                    .label("Target branch")
                    .a11y_value(&s.target),
                ),
        );
    if s.expanded.contains("branches") {
        for b in rows(&d["branches"]) {
            let name = b.as_str().unwrap_or_default().to_owned();
            form = form.child(chip(
                &format!("target-{name}"),
                &name.clone(),
                s.target == name,
                move |s| {
                    s.target = name.clone();
                    s.expanded.remove("branches");
                },
            ))
        }
    }
    form = form.child(
        line()
            .child(sub("Changes land as").role("presentation"))
            .child(space())
            .child(
                chip("land", &land, true, |s| {
                    if s.merge_mode == "pr" {
                        s.merge_mode = "direct".into()
                    } else if s.inspect["ghReady"] == true {
                        s.merge_mode = "pr".into()
                    } else {
                        s.error = "Sign in to GitHub to open pull requests.".into()
                    }
                })
                .role("combobox")
                .label("Changes land as")
                .a11y_value(land),
            ),
    );
    let mut agents = line().child(sub("Agents")).child(space());
    for a in rows(&d["agents"]) {
        let name = field(a, "label");
        let provider = field(a, "provider").to_owned();
        let selected = s.project_agents.contains(&provider);
        let available = a["loggedIn"] == true;
        agents = agents.child(
            button(
                line()
                    .h(29.)
                    .px(9.)
                    .child(marks::provider(&provider, 14.))
                    .child(sub(name)),
                format!("setup-{provider}"),
                name,
                selected,
            )
            .on_press(move |s: &mut State| {
                if selected {
                    s.project_agents.retain(|p| p != &provider)
                } else {
                    s.project_agents.push(provider.clone())
                }
            })
            .role("switch")
            .disabled(!available)
            .checked(selected),
        );
    }
    form = form
        .child(agents)
        .child(chip("check-login", "Refresh logins", false, |s| {
            s.get(Query::Inspect(s.inspected_path.clone()))
        }));
    if s.needs_budget() {
        form = form.child(
            line()
                .child(sub("Spending limit"))
                .child(sub("USD, optional"))
                .child(
                    input(&s.budget, "budget", "No limit")
                        .single_line()
                        .fill(ink(LINE))
                        .on_edit(|s: &mut State| &mut s.budget)
                        .on_submit(|s: &mut State, _| s.configure()),
                ),
        )
    }
    form.child(
        line().child(sub("Check")).child(
            input(&s.check, "project-check", "Project check command")
                .single_line()
                .fill(ink(LINE))
                .on_edit(|s: &mut State| &mut s.check)
                .on_submit(|s: &mut State, _| s.configure()),
        ),
    )
    .child(
        line()
            .child(space())
            .child(chip("cancel-setup", "Cancel", false, State::back))
            .child(
                chip("configure", "Set Up", true, State::configure)
                    .fill(ink(PANEL).mix(accent, 0.55))
                    .disabled(s.busy || s.project_agents.is_empty()),
            ),
    )
}
