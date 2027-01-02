use super::*;

fn quota_card(s: &State, run: &Value, a: &Value) -> El {
    let id = field(run, "id").to_owned();
    let agent = field(a, "id").to_owned();
    group()
        .key(format!("request-quota-{id}"))
        .child(label(s.project(run), 12., 600., AMBER))
        .child(heading(who(a)))
        .child(body("Paused at a provider usage limit."))
        .child(body(field(a, "text")))
        .child(chip(
            &format!("show-quota-{id}"),
            "Open agent",
            false,
            move |s| {
                s.attend(&id, &agent);
                if s.panel.is_some() {
                    show_main(s)
                }
            },
        ))
}
pub(super) fn decisions(s: &State) -> El {
    let mut list = decision_list(s, None, |_| true);
    for run in &s.runs {
        if let Some(a) = s.quota(field(run, "id")) {
            list = list.child(quota_card(s, run, a));
        }
    }
    list
}
pub(super) fn decision_list(s: &State, only: Option<&str>, show: impl Fn(&Value) -> bool) -> El {
    let mut list = stack();
    for (r, items) in &s.approvals {
        if only.is_some_and(|id| id != r) {
            continue;
        }
        for item in items.iter().filter(|a| show(a)) {
            if item["kind"] == "profile" {
                let place = if only.is_some() {
                    hire::Place::Thread
                } else {
                    hire::Place::Panel
                };
                list = list.children(hire::card(s, r, item, place));
                continue;
            }
            let id = field(item, "approvalId");
            let several = conversation::several(s, item);
            let mut card = group()
                .key(format!("request-{id}"))
                .child(label(s.project(find(&s.runs, r)), 12., 600., AMBER))
                .children(several.is_none().then(|| body(field(item, "question"))));
            let subject = &item["subject"];
            let agent = requester(item);
            if !agent.is_empty() {
                let asker = find(s.roster.get(r).map_or(&[], Vec::as_slice), agent);
                let name = if asker.is_null() { agent } else { who(asker) };
                card = card.child(sub(format!("Requested by {name}")));
            }
            for (key, caption) in [
                ("holds", "Waiting on this"),
                ("why", "Why"),
                ("host", "Network access"),
                ("name", "Secret"),
            ] {
                if let Some(text) = subject[key].as_str() {
                    card = card.child(body(format!("{caption}    {text}")))
                }
            }
            if let Some(target) = subject["target"].as_str() {
                card = card.child(sub(format!("{} → {target}", field(subject, "ref"))));
                for f in rows(&subject["files"]) {
                    card = card.child(sub(format!(
                        "{}   +{} −{}",
                        field(f, "path"),
                        f["added"],
                        f["removed"]
                    )))
                }
            }
            for (i, option) in rows(&subject["options"]).iter().enumerate() {
                let answer = option.as_str().unwrap_or(field(option, "label")).to_owned();
                let id = id.to_owned();
                let selected = s.answers.get(&id).is_some_and(|a| a.text == answer);
                card = card.child(
                    button(
                        line()
                            .w_full()
                            .padding(7.)
                            .child(sub(format!("{}", i + 1)))
                            .child(body(&answer).shrink()),
                        format!("option-{id}-{i}"),
                        answer.clone(),
                        selected,
                    )
                    .on_press(move |s: &mut State| {
                        s.answers.insert(id.clone(), TextEdit::new(&answer));
                    }),
                );
            }
            if let Some(rec) = subject["recommend"].as_str() {
                card = card.child(body(format!("Recommended    {rec}")))
            }
            if several.is_some() {
                list = list.child(card.children(several));
                continue;
            }
            let mut choices = line();
            if item["kind"] == "question" {
                let id = id.to_owned();
                let key = id.clone();
                if let Some(d) = s.answers.get(&key) {
                    card = card.child(
                        input(d, &format!("answer-{id}"), "Your answer")
                            .w_full()
                            .single_line()
                            .on_edit_opt(move |s: &mut State| s.answers.get_mut(&key)),
                    );
                }
                choices = choices.child(chip(&format!("send-{id}"), "Answer", true, move |s| {
                    s.decide(&id, "answer")
                }));
            } else {
                let id = id.to_owned();
                choices = choices.child(chip(&format!("deny-{id}"), "Deny", false, move |s| {
                    s.decide(&id, "deny")
                }));
            }
            if item["kind"] == "question" && subject["recommend"].is_null() {
                list = list.child(card.child(choices));
                continue;
            }
            let id = id.to_owned();
            list = list.child(card.child(choices.child(chip(
                &format!("approve-{id}"),
                if item["kind"] == "question" {
                    "Take recommendation"
                } else {
                    "Approve"
                },
                true,
                move |s| s.decide(&id, "approve"),
            ))));
        }
    }
    list
}

/// A pane's frame and its header; a lone pane needs neither, the page's header names it.
pub(super) fn pane(s: &State, id: &str, name: &str, face: El, state: &str, content: Vec<El>) -> El {
    let focused = s.focus() == id;
    let alone = s.expanded_pane() || !s.multiple() && !s.reel();
    let key = id.to_owned();
    let within = id.to_owned();
    let mut panel = col()
        .key(format!("pane-{id}"))
        .w_full()
        .h(0.)
        .min_h(0.)
        .on_press(move |s: &mut State| {
            if s.focus() != key {
                s.go_pane(&key)
            }
        })
        .role("group")
        .label(name.to_owned())
        .on_focus_within_change(move |s: &mut State, has, tx| {
            if has
                && !s.focus_within(&within)
                && let Some(key) = s.panes.caret.take()
            {
                tx.focus(key, false)
            }
        })
        .grow(1.)
        .shrink()
        .min_w(0.)
        .radius(11.)
        .fill(veil(if alone { 0. } else { 0.035 }))
        .border(
            if alone { 0. } else { 1. },
            if focused && s.multiple() {
                ink(ACCENT)
            } else {
                veil(0.08)
            },
        )
        .items_center();
    // Its place stays when it goes, so that what is below moves instead of being swapped for a copy.
    let mut top = col().w_full();
    if !alone {
        let mut header = line().w_full().gap(6.).h(40.).px(9.);
        let mut named = label(name, 13., 600., WHITE).grow(1.).shrink();
        if !find(s.crew(s.run_of(id)), id).is_null() {
            let rename = id.to_owned();
            named = named.on_double_press(move |s: &mut State| {
                s.select_agent(rename.clone());
                s.edit_title(rename.clone())
            })
        }
        header = header.child(face).child(named).child(sub(state));
        if s.multiple() {
            let close = id.to_owned();
            header = header.child(tool(
                &format!("close-{id}"),
                "Close split",
                &CLOSE,
                false,
                move |s| s.close_pane(&close),
            ))
        }
        top = top.child(header)
    }
    panel = panel.child(top);
    for c in content {
        panel = panel.child(c)
    }
    panel
}
/// A thread's face in a header: its folder's mark first when it is of another project.
fn framed(s: &State, run: &str, bot: El) -> El {
    let of = |r: &str| folders::of(find(&s.runs, r));
    let first = s.columns().iter().flatten().next().map(|p| s.pane_run(p));
    if first.is_some_and(|f| of(f) != of(run)) {
        line()
            .gap(6.)
            .child(folders::badge(of(run), 18.).help(of(run).to_owned()))
            .child(bot)
    } else {
        bot
    }
}

fn thread(s: &State, a: &Value) -> El {
    let id = field(a, "id");
    let run = s.run_of(id);
    let r = find(&s.runs, run);
    let mut content = vec![];
    // Its planner may have been talking already when the setup failed: say why above the conversation.
    if field(r, "state") == "failed" && !field(r, "reason").is_empty() {
        content.push(
            col().w_full().px(8.).pt(8.).child(
                line()
                    .w_full()
                    .gap(12.)
                    .px(14.)
                    .py(10.)
                    .radius(12.)
                    .fill(veil(0.06))
                    .child(
                        col()
                            .grow(1.)
                            .shrink()
                            .min_w(0.)
                            .gap(4.)
                            .child(label("This project couldn't start", 13., 600., WHITE))
                            .child(start_error(field(r, "reason")).max_h(72.)),
                    )
                    .child(retry_chip(id)),
            ),
        )
    }
    let thread = format!("thread-{run}-{id}");
    let feed = stack()
        .key(thread.clone())
        .grow(1.)
        .shrink()
        .min_h(0.)
        .px(if s.prefs.compact { 10. } else { 20. })
        .py(12.)
        .gap(if s.prefs.compact { 6. } else { 14. })
        .scroll(ScrollSpec::stick_bottom())
        .scroll_edge_fade(20.)
        .on_scroll_tail_gap_if(120., {
            let thread = thread.clone();
            move |s: &mut State, away| {
                if away {
                    s.scrolled.insert(thread.clone())
                } else {
                    s.scrolled.remove(&thread)
                }
            }
        });
    let items = s.items.get(id).map_or(&[][..], Vec::as_slice);
    let before = s.before.get(id).copied();
    let mut talk = conversation::feed(s, a, items, before);
    // What waits on the user sits in the conversation, where it was asked.
    for ask in s.approvals.get(run).map_or(&[][..], Vec::as_slice) {
        if s.asks_here(ask, id) {
            let ask_id = field(ask, "approvalId");
            talk = talk.child(if ask["kind"] == "question" {
                conversation::question(s, ask, id).pt(16.)
            } else {
                decision_list(s, Some(run), |v| field(v, "approvalId") == ask_id).pt(16.)
            })
        }
    }
    content.push(feed.items_center().child(talk));
    if s.scrolled.contains(&thread) {
        // Over the end of the thread, taking no room of its own.
        content.push(
            row().w_full().h(0.).items_start().justify_center().child(
                button(
                    row()
                        .size(30., 30.)
                        .center()
                        .radius(15.)
                        .fill(ink(0x2c2c30))
                        .border(0.5, veil(0.24))
                        .child(icon(&DOWN, 14.).color(ink(WHITE))),
                    format!("latest-{id}"),
                    "Go to the latest message",
                    false,
                )
                .radius(15.)
                .mt(-42.)
                .on_press(move |s: &mut State| s.to_latest = Some(thread.clone())),
            ),
        )
    }
    if a["status"] == "paused" && a["result"]["limit"] == "quota" {
        content.push(
            label("Paused at a provider usage limit", 13., 600., AMBER)
                .key(format!("request-quota-{run}")),
        )
    }
    let k = (run.to_owned(), id.to_string());
    let mut takes = false;
    if let Some(d) = s.drafts.get(&k)
        && r["archived"] != true
    {
        let slot = message::composer(s, d, k.clone());
        takes = true;
        content.push(slot.max_w(conversation::WIDTH + 40.));
    }
    let page = pane(
        s,
        id,
        s.name(run, a),
        framed(s, run, face(s, a, 1.5)),
        conversation::state(field(a, "status")),
        content,
    );
    if takes {
        attach::target(s, page, &k)
    } else {
        page
    }
}

/// A thread whose planner isn't there yet, or never came.
fn waiting(s: &State, run: &str) -> El {
    let r = find(&s.runs, run);
    let shown = if let Some(reason) = stopped(r) {
        let name = if field(r, "state") == "cancelled" {
            "This project was stopped"
        } else {
            "This project couldn't start"
        };
        col()
            .w_full()
            .grow(1.)
            .center()
            .gap(16.)
            .padding(16.)
            .child(mark(&BOT, 3.))
            .child(label(name, 15., 600., WHITE))
            .child(start_error(reason).max_w(460.).max_h(180.))
            .child(retry_chip(run))
    } else {
        conversation::opening(s, r)
    };
    pane(
        s,
        run,
        s.project(r),
        framed(s, run, crate::avatar::bot(r)),
        "",
        vec![shown],
    )
}

/// Whatever a pane shows.
fn any(s: &State, id: &str) -> El {
    if let Some(tab) = s.panes.tabs.get(id) {
        return beside::pane(s, id, tab);
    }
    let run = s.pane_run(id);
    let a = find(s.crew(run), id);
    if a.is_null() {
        waiting(s, run)
    } else {
        thread(s, a)
    }
}

/// Why a project couldn't start, in the daemon's words.
fn start_error(reason: &str) -> El {
    col()
        .key("start-error")
        .scroll(ScrollSpec::default())
        .child(label(reason, 12.5, 450., MUTED).wrap().selectable(true))
}
fn retry_chip(pane: &str) -> El {
    let id = pane.to_owned();
    chip("retry", "Edit goal and try again", false, move |s| {
        s.go_pane(&id);
        s.retry()
    })
    .fill(veil(0.1))
}

pub(super) fn run(s: &State) -> El {
    let full = s.expanded_pane();
    let mut panel = stack().grow(1.).shrink().min_h(0.).px(8.).pb(8.);
    // Beside a fixed sidebar, the page header carries the title.
    if !full && (!s.sidebar() || s.prefs.hide_sidebar) {
        panel = panel
            .pt(8.)
            .child(line().w_full().children(title_line(s, false)))
    }
    // A request no pane on screen shows.
    for r in s.on_screen() {
        let undocked = |v: &Value| {
            !s.on_board(v) && !s.crew(&r).iter().any(|a| s.asks_here(v, field(a, "id")))
        };
        if s.approvals.get(&r).is_some_and(|a| a.iter().any(undocked)) {
            panel = panel.child(
                decision_list(s, Some(&r), undocked)
                    .max_h(212.)
                    .scroll(ScrollSpec::default()),
            )
        }
    }
    let mut reel = row()
        .key("pane-area")
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .gap(8.)
        .on_layout(|s: &mut State, [_, _, w, h]| {
            // Room for splits is counted beside the sidebar, not in full screen.
            if !s.expanded_pane() {
                s.panes.area = (w, h)
            }
        });
    // How far one goes to leave the window: `step` is a place in the row, `room` the window's size.
    let side = |at: usize, here: usize, step: f32, room: f32| {
        if at < here {
            -(here as f32) * step
        } else {
            (room - (here + 1) as f32 * step).max(step)
        }
    };
    let motion = |el: El, x: f32, y: f32| {
        if s.panes.grown {
            el.transition(pushed(x, y))
        } else {
            el.transition(pushed(x, y))
                .transition_motion(rune::Anim::INSTANT, PUSH)
        }
    };
    if s.reel() {
        reel = reel.scroll_x();
        for agent in &s.agents {
            let id = field(agent, "id");
            let at = |id: &str| s.agents.iter().position(|a| a["id"] == id).unwrap_or(0);
            let (i, here) = (at(id), at(s.focus()));
            // Named as a split's column is: full screen shows the same one, grown.
            let mut column = col().key(format!("column-{id}")).w(s.reel_width());
            if i != here {
                let x = side(i, here, s.reel_width() + 8., s.panes.window);
                column = motion(column, x, 0.)
            }
            reel = reel.child(column.h_full().child(thread(s, agent)));
        }
        return panel.child(reel);
    }
    if s.columns().is_empty() {
        reel = reel.child(col().grow(1.).min_w(0.).h_full().child(waiting(s, &s.run)))
    }
    // What isn't in focus is pushed out by the pane that grows, each by its own side.
    let holds = |c: &[String]| c.iter().any(|id| id == s.focus());
    let columns = s.columns();
    let here = columns.iter().position(|c| holds(c)).unwrap_or(0);
    let (area_w, area_h) = s.panes.area;
    let fixed = s.column_width().filter(|_| !full);
    let step = fixed.map_or((area_w + 8.) / columns.len().max(1) as f32, |w| w + 8.);
    if fixed.is_some() {
        reel = reel.scroll_x().scroll_margin(40.);
        // Whatever takes the focus comes into view, however it was reached.
        if let Some(column) = columns.get(here) {
            let key = format!("column-{}", column[0]);
            panel = panel.child(
                el().key(format!("follow-{key}-{}", columns.len()))
                    .absolute(0., 0.)
                    .size(0., 0.)
                    .on_mount(move |_: &mut State, tx: &mut Tx| tx.scroll_into_view(key.clone())),
            )
        }
    }
    for (i, column) in columns.iter().enumerate() {
        if full && i != here {
            continue;
        }
        let mut stack = col().key(format!("column-{}", column[0])).h_full().gap(8.);
        stack = match fixed {
            Some(w) => stack.w(w),
            None => stack.w(0.).grow(1.).min_w(0.),
        };
        let row = column.iter().position(|id| id == s.focus());
        for (j, id) in column.iter().enumerate() {
            let pane = any(s, id);
            stack = match row {
                Some(row) if row != j && full => continue,
                Some(row) if row != j => {
                    let y = side(j, row, (area_h + 8.) / column.len() as f32, area_h + 90.);
                    stack.child(motion(pane, 0., y))
                }
                _ => stack.child(pane),
            }
        }
        if i != here {
            stack = motion(stack, side(i, here, step, s.panes.window), 0.)
        }
        reel = reel.child(stack);
    }
    panel.child(reel)
}

pub(super) fn detail(s: &State, k: &str) -> El {
    let mut list = stack();
    if matches!(k, "board" | "decisions" | "evidence") {
        let mut bar = line().w_full();
        for (key, label) in [
            ("board", "Tasks"),
            ("decisions", "Decisions"),
            ("evidence", "Evidence"),
        ] {
            bar = bar.child(
                chip(key, label, k == key, move |s| {
                    s.page = Page::Detail(key);
                    s.details.remove(key);
                    s.get(Query::Detail(s.run.clone(), key));
                })
                .role("radio")
                .checked(k == key),
            );
        }
        list = list.child(
            bar.child(space())
                .child(chip("done", "Done", false, State::back)),
        )
    }
    let Some(d) = s.details.get(k) else {
        return list.child(sub("Loading…"));
    };
    let entries = match k {
        "board" | "decisions" => rows(&d["tasks"]),
        "evidence" => rows(&d["records"]),
        _ => rows(d),
    };
    if entries.is_empty() {
        list = list.child(sub("Nothing to show yet"))
    }
    for entry in entries {
        let item = match k {
            "board" | "decisions" => {
                let mut task = stack().child(heading(title(entry))).child(sub(format!(
                    "{}    {}    {}",
                    field(entry, "taskId"),
                    field(entry, "status"),
                    field(entry, "owner")
                )));
                if let Some(n) = entry["decisions"]["count"].as_u64()
                    && n > 0
                {
                    task = task.child(label(
                        format!("{n} pending decision{}", if n == 1 { "" } else { "s" }),
                        13.,
                        560.,
                        AMBER,
                    ))
                }
                for outcome in rows(&entry["outcomes"]) {
                    let state = field(outcome, "state");
                    let status = state
                        .chars()
                        .next()
                        .map(|c| c.to_uppercase().to_string() + &state[c.len_utf8()..])
                        .unwrap_or_default();
                    task = task.child(
                        line()
                            .child(sub(field(outcome, "id")))
                            .child(label(status, 12., 540., ACCENT)),
                    );
                    for blocker in rows(&outcome["blockers"]) {
                        if let Some(b) = blocker.as_str() {
                            task = task.child(sub(format!("Needs {b}")))
                        }
                    }
                }
                task
            }
            "evidence" => stack()
                .child(sub(if entry["origin"] == "agent" {
                    "Exhibit"
                } else {
                    field(entry, "outcome")
                }))
                .child(body(field(entry, "summary")))
                .child(body(field(entry, "excerpt"))),
            _ => stack()
                .child(heading(title(entry)))
                .child(body(field(entry, "summary")))
                .child(sub(field(entry, "status"))),
        };
        list = list.child(group().child(item))
    }
    list
}
