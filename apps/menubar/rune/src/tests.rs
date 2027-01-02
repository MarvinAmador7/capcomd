use super::*;
use rune::{Env, Mods, Runtime, TextEdit};
use serde_json::{Value, json};

fn runtime(s: State, view: fn(&State, &mut rune::Cx<State>) -> rune::El) -> Runtime<State> {
    let mut rt = Runtime::new(s, view, (920., 660.), Env::new(true, 2.));
    rt.frame(0.);
    rt
}
fn press(rt: &mut Runtime<State>, key: &str) {
    let (x, y) = rt.find(key).unwrap_or_else(|| panic!("No control {key}"));
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    for _ in 1..=30 {
        rt.frame(1. / 60.);
    }
}
#[test]
fn settings_history_accepts_pointer_at_centers() {
    let mut rt = runtime(State::default(), view::settings_window);
    press(&mut rt, "settings-page-accounts");
    assert_eq!(rt.state.section, 5);
    press(&mut rt, "settings-page-general");
    assert_eq!(rt.state.section, 0);
    press(&mut rt, "back");
    assert_eq!(rt.state.section, 5);
    rt.update(|s, _| s.navigate_settings(false));
    assert_eq!(rt.state.section, 0);
}
#[test]
fn every_setting_is_declared_once_and_search_leads_to_it() {
    let mut s = State::default();
    s.prefs.capped = true;
    let mut seen = std::collections::HashSet::new();
    for page in 0..SECTIONS.len() {
        for r in view::settings_on(&s, page).iter().flat_map(|g| &g.rows) {
            assert!(seen.insert(r.id.clone()), "{} is there twice", r.id);
        }
    }
    s.settings_query = TextEdit::new("budget amount");
    let mut rt = runtime(s, view::settings_window);
    assert!(rt.find("found-cap").is_some() && rt.find("found-mute").is_none());
    rt.update(|s, _| assert!(view::settings_enter(s)));
    rt.frame(1.);
    assert_eq!(rt.state.section, section::GENERAL);
    assert_eq!(rt.state.spot.as_ref().unwrap().0, "cap");
    assert!(rt.state.settings_query.text.is_empty() && rt.find("cap").is_some());
}
#[test]
fn a_choice_opens_its_options_and_a_switch_turns() {
    let mut rt = runtime(State::default(), view::settings_window);
    assert!(rt.find("cap").is_none());
    press(&mut rt, "capped");
    assert_eq!(rt.state.prefs.limit(), Some(20));
    press(&mut rt, "cap");
    press(&mut rt, "cap-50");
    assert_eq!(rt.state.prefs.limit(), Some(50));
    assert!(rt.state.setting_menu.is_none());
    press(&mut rt, "capped");
    assert_eq!(rt.state.prefs.limit(), None);
}
#[test]
fn what_restarts_or_forgets_asks_first() {
    let mut s = State::default();
    s.online = true;
    s.details.insert(
        "service",
        json!({"installed":true,"loaded":true,"atLogin":true}),
    );
    s.section = section::STATUS;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = runtime(s, view::settings_window);
    press(&mut rt, "keep");
    assert!(rx.try_recv().is_err());
    press(&mut rt, "keep-set-no");
    assert!(rt.state.sure.is_none() && rx.try_recv().is_err());
    press(&mut rt, "keep");
    press(&mut rt, "keep-set-yes");
    assert!(matches!(rx.try_recv(), Ok(Command::Save(_))));
    assert!(matches!(rx.try_recv(), Ok(Command::Setup(true, false))));
    // Agents at work would lose their turn.
    rt.update(|s, _| {
        s.busy = false;
        s.runs = vec![json!({"id":"r","state":"running"})]
    });
    rt.frame(1.);
    press(&mut rt, "keep");
    assert!(rt.state.sure.is_none());

    rt.update(|s, _| {
        s.details
            .insert(CLOUD, json!({"state":"connected","org":"o","user":"u"}));
        s.section(section::CLOUD)
    });
    rt.frame(1.);
    while rx.try_recv().is_ok() {}
    press(&mut rt, "cloud-disconnect");
    assert!(rx.try_recv().is_err());
    press(&mut rt, "cloud-disconnect-yes");
    assert!(matches!(
        rx.try_recv(),
        Ok(Command::Post(Action::Disconnect, p, _)) if p == CLOUD
    ));
}
#[test]
fn browse_returns_a_path_to_inspect() {
    let mut s = State::default();
    s.go(Page::Folder);
    let mut rt = runtime(s, view);
    press(&mut rt, "defaults");
    assert!(rt.state.automatic && rt.file_dialog().is_none());
    press(&mut rt, "review");
    assert!(!rt.state.automatic && rt.file_dialog().is_none());
    // The scripted Runtime also accepts requests when Rune was compiled
    // without a native presenter. Keep the native capability in this test.
    let _native = rune::FileDialogs::native();
    rt.state.path = TextEdit::new("/original");
    press(&mut rt, "browse");
    let (kind, options) = rt.file_dialog().unwrap();
    assert_eq!(kind, rune::FileDialogKind::Folder);
    assert_eq!(
        options.directory.as_deref(),
        Some(std::path::Path::new("/original"))
    );
    rt.resolve_file_dialog(None).unwrap();
    rt.frame(1.);
    assert_eq!(rt.state.path.text, "/original");
    assert!(rt.state.inspected_path.is_empty());
    press(&mut rt, "browse");
    assert!(rt.file_dialog().is_some());
    rt.resolve_file_dialog(Some("/example project".into()))
        .unwrap();
    rt.frame(1.);
    assert_eq!(rt.state.inspected_path, "/example project");
    assert_eq!(
        Query::Inspect(rt.state.inspected_path.clone()).path(),
        "projects/inspect?path=%2Fexample%20project"
    );
}
#[test]
fn a_folder_is_picked_from_the_projects_menu() {
    let _native = rune::FileDialogs::native();
    let mut rt = runtime(State::default(), view);
    assert!(rt.find("repo").is_some() && rt.find("branch").is_none());
    press(&mut rt, "repo");
    press(&mut rt, "project-1");
    let (kind, _) = rt.file_dialog().expect("the picker opens");
    assert_eq!(kind, rune::FileDialogKind::Folder);
    rt.resolve_file_dialog(None).unwrap();
    rt.frame(1.);
    assert_eq!(rt.state.page, Page::Home);
    press(&mut rt, "repo");
    press(&mut rt, "project-1");
    rt.resolve_file_dialog(Some("/project".into())).unwrap();
    rt.frame(1.);
    assert!(rt.state.adding && rt.state.page == Page::Home);
    assert_eq!(rt.state.inspected_path, "/project");
    rt.update(|s, _| {
        s.apply(Event::Data(
            Query::Inspect("/project".into()),
            Ok(json!({"root":"/project","configured":true})),
        ))
    });
    for _ in 0..30 {
        rt.frame(1. / 60.);
    }
    assert_eq!(rt.state.page, Page::Home);
    assert_eq!(rt.state.prefs.repo, "/project");
    assert!(rt.find("repo").is_some() && rt.find("branch").is_some());
}
/// In a project that is only a folder the card says where the work is and what to press next.
#[test]
fn a_folders_result_goes_where_the_user_says() {
    let press_on = |name: &str, key: &str| {
        let mut s = scene(name);
        s.online = true;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        s.tx = Some(tx);
        let mut rt = Runtime::new(s, view, (1200., 900.), Env::new(true, 2.));
        settle(&mut rt);
        press(&mut rt, key);
        let sent = sent(&mut rx);
        (rt, sent)
    };
    let (mut rt, posts) = press_on("folder-waiting", "result-add-r1");
    assert_eq!(
        (posts[0].1.as_str(), &posts[0].2),
        ("runs/r1/folder", &json!({"action":"add"}))
    );
    assert!(rt.find("result-pr-r1").is_none() && rt.find("result-undo-r1").is_none());
    let mut folder = rt.state.result("r1")["folder"].clone();
    folder["state"] = json!("added");
    rt.update(|s, _| {
        s.apply(Event::Posted(
            Action::Place("r1".into()),
            Ok(json!({"runId":"r1","folder":folder,"added":3})),
        ))
    });
    settle(&mut rt);
    // It is there: opened, shown, or taken back.
    for key in ["result-open-r1", "result-undo-r1", "result-finder-r1"] {
        assert!(rt.find(key).is_some(), "{key}")
    }
    assert!(rt.find("result-add-r1").is_none());
    // The user's own change is never written over.
    let (_, posts) = press_on("folder-both", "result-add-r1");
    assert_eq!(posts[0].2, json!({"action":"add","keepBoth":true}));
    // A new project has nothing to take back.
    let (rt, _) = press_on("folder-new", "result-review-r1");
    assert!(rt.find("result-undo-r1").is_none() && rt.find("result-open-r1").is_some());
}
#[test]
fn a_new_project_is_named_from_the_words() {
    for (words, name) in [
        ("A page for a fig farm", "fig-farm"),
        (
            "Build me a habit tracker with streaks",
            "habit-tracker-streaks",
        ),
        ("Haz una página para mi panadería", "panadería"),
        ("Make a simple website", "website"),
        (
            "A one page site for a small fig farm, with a drawing.",
            "fig-farm",
        ),
        ("@Nova /design-it compare plums", "compare-plums"),
        ("Fix the login redirect. It loops.", "fix-login-redirect"),
        ("please", ""),
        ("", ""),
        ("../../etc", ""),
    ] {
        assert_eq!(crate::projects::named(words), name, "{words}");
    }
}
/// What was sent, in order.
fn sent(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>) -> Vec<(Action, String, Value)> {
    std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|c| match c {
            Command::Post(a, path, body) => Some((a, path, body)),
            _ => None,
        })
        .collect()
}
#[test]
fn a_new_project_starts_from_the_words_alone() {
    let mut s = State::default();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.online = true;
    s.profile = "iris".into();
    // Nobody who led before comes along.
    s.new_project();
    assert!(s.profile.is_empty());
    s.goal = TextEdit::new("A page for a fig farm");
    s.start();
    // The conversation is on screen from the press.
    assert!(s.starting && s.page == Page::Home);
    let (action, path, body) = sent(&mut rx).pop().unwrap();
    assert_eq!(
        (path.as_str(), &body),
        ("projects/folder", &json!({"name":"fig-farm"}))
    );
    s.apply(Event::Posted(
        action,
        Ok(json!({"project":{"root":"/me/Projects/fig-farm","name":"fig-farm"},"created":true,"secrets":[]})),
    ));
    let (action, path, body) = sent(&mut rx).pop().expect("the thread starts in it");
    assert_eq!(
        (path.as_str(), &body["repo"]),
        ("runs", &json!("/me/Projects/fig-farm"))
    );
    assert!(body["planner"].is_null() && body["profile"].is_null() && body["tag"].is_null());
    assert!(s.starting && s.goal.text == "A page for a fig farm");
    // Refused, the words are still there, in the project that was made.
    s.apply(Event::Posted(action, Err("No model".into())));
    assert_eq!(
        (s.error.as_str(), s.goal.text.is_empty()),
        ("No model", false)
    );
    assert_eq!(s.prefs.repo, "/me/Projects/fig-farm");
}
#[test]
fn the_new_projects_name_can_be_given_and_projects_found() {
    let mut s = State::default();
    s.online = true;
    s.known = json!({"projects":[{"path":"/code/atlas"},{"path":"/code/moonpool"}]});
    s.goal = TextEdit::new("A page for a fig farm");
    let mut rt = runtime(s, view);
    assert!(shows(&rt, "fig-farm"));
    press(&mut rt, "repo");
    assert_eq!(
        rt.state.project_menu.as_ref().unwrap().name.text,
        "fig-farm"
    );
    rt.update(|s, _| s.project_menu.as_mut().unwrap().name = TextEdit::new("Moon"));
    rt.frame(1.);
    // Typing narrows the list, and Return still names the new one.
    assert!(rt.find("project-1").is_some() && !shows(&rt, "atlas"));
    enter(&mut rt);
    rt.frame(1.);
    assert!(rt.state.project_menu.is_none() && rt.state.prefs.repo.is_empty());
    assert_eq!(rt.state.fresh_name(), "Moon");
    press(&mut rt, "repo");
    press(&mut rt, "project-2");
    assert_eq!(rt.state.prefs.repo, "/code/moonpool");
    // From a project, typing looks for another one.
    press(&mut rt, "repo");
    rt.update(|s, _| s.project_menu.as_mut().unwrap().name = TextEdit::new("atl"));
    rt.frame(1.);
    enter(&mut rt);
    rt.frame(1.);
    assert_eq!(rt.state.prefs.repo, "/code/atlas");
    assert_eq!(rt.state.goal.text, "A page for a fig farm");
}
#[test]
fn any_folder_opens_with_no_questions() {
    let look = |data: Value| {
        let mut s = State::default();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        s.tx = Some(tx);
        s.online = true;
        s.add_folder("/me/recipes");
        s.apply(Event::Data(Query::Inspect("/me/recipes".into()), Ok(data)));
        let posts = sent(&mut rx);
        (s, posts)
    };
    let not_git = json!([{"code":"not_git","message":"not a git checkout"}]);
    let (mut s, posts) = look(json!({"root":null,"configured":false,"problems":not_git,
        "folder":{"opened":false,"files":3,"secrets":[".env"],"tooBig":false}}));
    assert_eq!(
        (posts[0].1.as_str(), &posts[0].2),
        ("projects/folder", &json!({"path":"/me/recipes"}))
    );
    s.apply(Event::Posted(
        posts[0].0.clone(),
        Ok(json!({"project":{"root":"/me/recipes"},"created":false,"secrets":[".env","server.key"]})),
    ));
    assert_eq!(
        (s.page, s.prefs.repo.as_str(), s.adding),
        (Page::Home, "/me/recipes", false)
    );
    // No branch to choose, and what agents won't see is said, until it is allowed.
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = runtime(s, view);
    assert!(rt.find("branch").is_none() && shows(&rt, "Agents won’t see .env and server.key."));
    press(&mut rt, "secrets-allow");
    assert!(sent(&mut rx).is_empty());
    press(&mut rt, "secrets-yes");
    assert_eq!(
        sent(&mut rx)[0].2,
        json!({"path":"/me/recipes","allow":[".env","server.key"]})
    );

    // A checkout whose remote isn't GitHub stays one, with its branches, and nothing is kept from it.
    let (s, posts) = look(
        json!({"root":"/me/recipes","configured":true,"problems":[{"code":"not_github","message":"x"}],
        "folder":{"opened":false,"files":3,"secrets":[".env"],"tooBig":false}}),
    );
    assert!(posts.is_empty() && !s.only_folder() && s.secrets().is_empty());
    // What can't be a project says why, in place, and nothing starts.
    for (data, words) in [
        (
            json!({"problems":[{"code":"home","message":"x"}],"folder":null}),
            "Pick one folder inside it",
        ),
        (
            json!({"problems":not_git,"folder":{"secrets":[],"tooBig":true}}),
            "recipes has too many files",
        ),
    ] {
        let (mut s, posts) = look(data);
        assert!(posts.is_empty() && s.page == Page::Home && s.prefs.repo.is_empty());
        s.goal = TextEdit::new("Tidy up");
        s.start();
        assert!(!s.starting && !s.busy);
        let rt = runtime(s, view);
        assert!(
            rt.elements()
                .iter()
                .any(|e| e.text.as_deref().is_some_and(|t| t.contains(words))),
            "{words}"
        );
    }
    let mut s = State::default();
    s.online = true;
    s.known = json!({"projects":[{"path":"/me/recipes","folder":true,"missing":true}]});
    s.select_repo("/me/recipes".into());
    assert!(matches!(s.hold(), Some(Hold::Moved(n, at)) if n == "recipes" && at == "/me"));
}
#[test]
fn somebody_from_another_project_brings_it_along() {
    let mut s = State::default();
    s.online = true;
    s.known = json!({"projects":[{"path":"/code/atlas"},{"path":"/code/moonpool"}]});
    for (path, name) in [("/code/atlas", "nova"), ("/code/moonpool", "ive")] {
        s.teams.insert(path.into(), json!({"profiles":[{"name":name,"title":capital(name)},{"name":"worker","description":"Works"}]}));
    }
    let mut rt = runtime(s, view);
    rt.update(|s, _| {
        s.goal = TextEdit::new("@");
        s.goal.set_caret(1);
        crate::view::tag_changed(s, "goal")
    });
    rt.frame(1.);
    // Only people, each with their project.
    assert!(rt.find("tag-1").is_some() && rt.find("tag-2").is_none());
    press(&mut rt, "tag-1");
    assert_eq!(
        (rt.state.prefs.repo.as_str(), rt.state.goal.text.as_str()),
        ("/code/moonpool", "@Ive ")
    );
    assert!(rt.find("addressed").is_some());
    assert_eq!(crate::view::skills::said(&rt.state.goal), "@Ive ");
    assert!(crate::view::skills::picked(&rt.state.goal).is_empty());
    // Removed, it is a new project again, with the rest of the words.
    rt.update(|s, _| {
        s.goal = TextEdit::new("look at the form");
        crate::view::tag_changed(s, "goal")
    });
    assert!(rt.state.prefs.repo.is_empty() && rt.state.goal.text == "look at the form");
}
fn capital(name: &str) -> String {
    name[..1].to_uppercase() + &name[1..]
}
#[test]
fn the_daemons_default_project_is_listed_but_never_selected() {
    let mut s = State::default();
    s.apply(Event::Data(
        Query::Known,
        Ok(json!({"projects":[{"path":"/default","default":true}]})),
    ));
    assert_eq!(s.known["projects"][0]["path"], "/default");
    assert!(s.prefs.repo.is_empty());
}
#[test]
fn a_new_folder_gets_suggested_settings_without_the_setup_card() {
    let add = |inspect: Value| {
        let mut s = State::default();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        s.add_folder("/new");
        s.tx = Some(tx);
        s.apply(Event::Data(Query::Inspect("/new".into()), Ok(inspect)));
        let post = std::iter::from_fn(|| rx.try_recv().ok()).find_map(|c| match c {
            Command::Post(a, _, body) => Some((a, body)),
            _ => None,
        });
        (s, post)
    };
    let new = json!({"root":"/new","repo":"local","defaultBranch":"main","suggestedMode":"direct","suggestedAgents":["claude"],"agents":[{"provider":"claude","auth":"plan"}]});
    let (mut s, post) = add(new.clone());
    assert_eq!(s.page, Page::Home);
    let (action, body) = post.expect("the project is set up");
    assert_eq!(body["target"], "main");
    s.apply(Event::Posted(action, Ok(Value::Null)));
    assert_eq!(
        (s.page, s.prefs.repo.as_str(), s.adding),
        (Page::Home, "/new", false)
    );

    // The card opens, with its reason, only when the defaults can't be applied.
    let (mut s, post) = add(new.clone());
    s.apply(Event::Posted(post.unwrap().0, Err("No remote".into())));
    assert_eq!((s.page, s.error.as_str()), (Page::Folder, "No remote"));
    assert!(!s.adding && s.inspect["root"] == "/new" && s.path.text == "/new");
    let mut no_login = new.clone();
    no_login["suggestedAgents"] = json!([]);
    let (s, post) = add(no_login);
    assert!(post.is_none() && s.page == Page::Folder && !s.error.is_empty());
    let mut problem = new;
    problem["problems"] = json!(["Not a Git repository"]);
    let (s, post) = add(problem);
    assert!(post.is_none() && s.page == Page::Folder);
    assert_eq!(s.inspect["problems"][0], "Not a Git repository");
}
#[test]
fn multiline_edit_and_submission_keep_the_draft_until_acknowledged() {
    let mut s = State::default();
    s.online = true;
    s.repo_checked = true;
    s.prefs.repo = "/project".into();
    let mut rt = runtime(s, view);
    press(&mut rt, "goal");
    for key in [
        Key::Text("first".into()),
        Key::Enter,
        Key::Text("second".into()),
    ] {
        let shift = matches!(key, Key::Enter);
        rt.key(KeyEvent {
            key,
            mods: Mods {
                shift,
                ..Default::default()
            },
        });
        rt.frame(1.);
    }
    assert_eq!(rt.state.goal.text, "first\nsecond");
    assert!(!rt.state.starting);
    rt.key(KeyEvent {
        key: Key::Enter,
        mods: Default::default(),
    });
    rt.frame(2.);
    assert!(rt.state.starting);
    rt.state.apply(Event::Posted(
        Action::Start("first\nsecond".into(), None),
        Err("Offline".into()),
    ));
    assert_eq!(rt.state.goal.text, "first\nsecond");
    assert!(!rt.state.busy);
}
#[test]
fn idle_questions_keep_distinct_drafts_and_a_late_decision_keeps_other_answers() {
    let mut s = State::default();
    s.apply(Event::Data(
        Query::Runs,
        Ok(json!([{"id":"run-1","state":"idle"}])),
    ));
    s.apply(Event::Approvals(
        "run-1".into(),
        vec![
            json!({"approvalId":"a","status":"pending"}),
            json!({"approvalId":"b","status":"pending"}),
        ],
    ));
    assert_eq!(s.count(), 2);
    s.answers.insert("a".into(), TextEdit::new("alpha"));
    s.answers.insert("b".into(), TextEdit::new("beta"));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.decide("a", "answer");
    let Command::Post(action, path, body) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(path, "approvals/a/decision");
    assert_eq!(body["answer"], "alpha");
    s.apply(Event::Posted(action, Ok(Value::Null)));
    assert_eq!(s.count(), 1);
    assert_eq!(s.answers["b"].text, "beta");
}
#[test]
fn changing_runs_ignores_the_previous_agents_and_thread() {
    let mut s = State::default();
    s.open("a".into());
    s.open("b".into());
    s.apply(Event::Data(
        Query::Agents("a".into()),
        Ok(json!([{"id":"planner"}])),
    ));
    s.apply(Event::Data(
        Query::Thread("a".into(), "planner".into(), None),
        Ok(json!({"items":[{"text":"old"}]})),
    ));
    assert!(s.agents.is_empty() && s.items.is_empty());
}
#[test]
fn a_new_project_with_api_keys_has_a_spending_limit_only_when_asked_and_an_origin_check() {
    for (typed, sent) in [("", Value::Null), ("20", json!(20.0))] {
        let mut s = State::default();
        s.go(Page::Folder);
        s.automatic = false;
        s.path = TextEdit::new("/foo");
        s.inspect_folder();
        s.apply(Event::Data(Query::Inspect("/foo".into()),Ok(json!({"root":"/foo","repo":"local","defaultBranch":"main","suggestedMode":"direct","suggestedAgents":["claude"],"agents":[{"provider":"claude","auth":"apikey"}]}))));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        s.tx = Some(tx);
        s.budget = TextEdit::new(typed);
        s.configure();
        let Command::Post(_, _, data) = rx.try_recv().unwrap() else {
            panic!()
        };
        assert_eq!(data["budgetUsd"], sent);
        assert_eq!(data["expect"]["repo"], "local")
    }
}
#[test]
fn changing_agent_during_a_send_never_clears_the_new_text() {
    let mut s = State::default();
    s.open("r".into());
    s.select_agent("a".into());
    let k = ("r".into(), "a".into());
    s.drafts.insert(k.clone(), TextEdit::new("first"));
    s.message("a");
    s.drafts.insert(k.clone(), TextEdit::new("edited"));
    s.select_agent("b".into());
    s.apply(Event::Posted(
        Action::Message(k.0.clone(), k.1.clone(), "first".into(), Default::default()),
        Ok(Value::Null),
    ));
    assert_eq!(s.drafts[&k].text, "edited");
    assert_eq!(s.agent, "b");
}

#[test]
fn profile_updates_send_only_changed_editable_values_at_the_read_revision() {
    let mut s = State::default();
    s.prefs.repo = "/project".into();
    s.edit_member("planner".into());
    s.apply(Event::Data(
        Query::Profile("/project".into(), "planner".into(), ""),
        Ok(json!({
            "rev":"v1",
            "fields":[
                {"id":"model","value":"old","editable":true},
                {"id":"effort","value":"high","editable":true},
                {"id":"locked","value":"no","editable":false}
            ]
        })),
    ));
    assert!(!s.fields.contains_key("locked"));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.update_profile("");
    assert!(rx.try_recv().is_err());
    s.fields.insert("model".into(), TextEdit::new("new"));
    s.update_profile("");
    let Command::Post(_, path, payload) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(path, "profiles/planner?repo=%2Fproject");
    assert_eq!(payload, json!({"rev":"v1","values":{"model":"new"}}));
}

#[test]
fn a_profile_is_typed_in_words_and_minutes() {
    let list = json!({"id":"tools.allowed","type":"list","value":"[\"Read\",\"Bash(git add, git diff)\"]"});
    assert_eq!(crate::typed(&list), "Read, Bash(git add, git diff)");
    assert_eq!(
        crate::written(&list, "Read, Bash(git add, git diff),"),
        r#"["Read","Bash(git add, git diff)"]"#
    );
    let time = json!({"id":"limits.timeoutMs","type":"number","value":"90000"});
    assert_eq!(crate::typed(&time), "1.5");
    assert_eq!(crate::written(&time, " 30 "), "1800000");
    assert_eq!(crate::written(&time, "soon"), "soon");
}

#[test]
fn a_members_page_saves_as_it_is_changed() {
    let mut s = State::default();
    s.prefs.repo = "/project".into();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.edit_member("nova".into());
    let at = || Query::Profile("/project".into(), "nova".into(), "");
    let page = |rev: &str, effort: &str, title: &str| {
        json!({"rev":rev,"fields":[
            {"id":"harness.effort","type":"choice","value":effort,"editable":true},
            {"id":"identity.title","type":"text","value":title,"editable":true}]})
    };
    s.apply(Event::Data(at(), Ok(page("1", "low", "Nova"))));
    s.tx = Some(tx);
    let mut posted = || {
        std::iter::from_fn(|| rx.try_recv().ok()).find_map(|c| match c {
            Command::Post(a, _, v) => Some((a, v)),
            _ => None,
        })
    };
    s.set_field("harness.effort", "high");
    let (sent, body) = posted().unwrap();
    assert_eq!(body, json!({"rev":"1","values":{"harness.effort":"high"}}));
    // Changed again before the first is saved: it follows on its own, at the new revision.
    s.set_field("harness.effort", "max");
    assert!(posted().is_none());
    // And a name being typed is neither lost nor saved half done.
    let title = s.fields.get_mut("identity.title").unwrap();
    *title = TextEdit::new("Nov");
    title.focused = true;
    s.apply(Event::Posted(sent, Ok(page("2", "high", "Nova"))));
    assert_eq!(s.fields["identity.title"].text, "Nov");
    s.fields.get_mut("identity.title").unwrap().focused = false;
    s.fields
        .insert("harness.effort".into(), TextEdit::new("max"));
    s.home();
    assert_eq!(
        posted().unwrap().1,
        json!({"rev":"2","values":{"harness.effort":"max","identity.title":"Nov"}})
    );
}

#[test]
fn a_task_for_one_member_leaves_other_threads_with_their_leader() {
    let mut s = State::default();
    s.online = true;
    s.prefs.repo = "/project".into();
    s.repo_checked = true;
    s.options =
        json!({"planners":[{"name":"selene","available":true},{"name":"orion","available":true}]});
    s.prefs
        .leaders
        .insert("/project".into(), "selene".to_owned());
    s.prefs.driver = "fx".into();
    s.options["drivers"] = json!([{"provider":"fx","available":true}]);
    for (name, key) in [("nova", "profile"), ("orion", "planner")] {
        s.edit_member(name.into());
        s.goal = TextEdit::new("check the login");
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        s.tx = Some(tx);
        s.start_member();
        let (action, body) = std::iter::from_fn(|| rx.try_recv().ok())
            .find_map(|c| match c {
                Command::Post(a, _, v) => Some((a, v)),
                _ => None,
            })
            .unwrap();
        assert_eq!(body[key], name);
        // On the agent their own page names, not the one the last thread used.
        assert!(body["driver"].is_null());
        // A refusal keeps the task and who it was for.
        s.apply(Event::Posted(action, Err("no login".into())));
        assert_eq!(s.goal.text, "check the login");
        s.start();
        let (action, body) = std::iter::from_fn(|| rx.try_recv().ok())
            .find_map(|c| match c {
                Command::Post(a, _, v) => Some((a, v)),
                _ => None,
            })
            .unwrap();
        assert_eq!(body[key], name);
        s.apply(Event::Posted(action, Ok(json!({"id":format!("r-{name}")}))));
        assert!(s.profile.is_empty());
        assert_eq!(s.leader("/project"), "selene");
    }
}

#[test]
fn a_failed_first_launch_keeps_the_guide_and_goal_until_the_retry_succeeds() {
    let mut s = State::default();
    s.go(Page::Welcome);
    s.online = true;
    s.select_repo("/project".into());
    s.goal = TextEdit::new("build");
    s.start();
    s.apply(Event::Posted(
        Action::Start("build".into(), None),
        Err("try again".into()),
    ));
    assert!(s.guided && !s.prefs.finished);
    assert_eq!(s.goal.text, "build");
    s.start();
    s.apply(Event::Posted(
        Action::Start("build".into(), None),
        Ok(json!({"id":"run-1"})),
    ));
    assert!(s.prefs.finished && !s.guided);
    assert_eq!(s.page, Page::Launch);
    s.back();
    assert_eq!(s.page, Page::Run);
    assert_eq!(s.run, "run-1");
}

#[test]
fn sidebar_and_tabs_restore_the_last_edge() {
    let mut s = State::default();
    s.set_layout(Layout::Right);
    s.set_layout(Layout::Below);
    let mut rt = runtime(s, view);
    press(&mut rt, "sidebar");
    assert!(rt.state.prefs.layout == Layout::Right);
    press(&mut rt, "sidebar");
    assert!(rt.state.prefs.layout == Layout::Below);
}

#[test]
fn streamed_revisions_win_over_late_pages_and_older_items_load_in_order() {
    let mut s = State::default();
    s.open("r".into());
    s.apply(Event::Data(
        Query::Thread("r".into(), "a".into(), None),
        Ok(json!({
            "cursor":7,"before":2,"items":[{"id":"b","order":2,"rev":1}]
        })),
    ));
    s.apply(Event::Item(
        "r".into(),
        json!({"id":"b","agentId":"a","order":2,"rev":3}),
    ));
    s.apply(Event::Data(
        Query::Updates("r".into(), "a".into(), 7),
        Ok(json!({
            "next":null,"items":[{"id":"b","order":2,"rev":2,"seq":8}]
        })),
    ));
    s.apply(Event::Data(
        Query::Thread("r".into(), "a".into(), Some(2)),
        Ok(json!({
            "cursor":9,"before":null,"items":[{"id":"a","order":1,"rev":1}]
        })),
    ));
    assert_eq!(s.items["a"].len(), 2);
    assert_eq!(s.items["a"][0]["id"], "a");
    assert_eq!(s.items["a"][1]["rev"], 3);
    assert!(!s.before.contains_key("a"));
}

#[test]
fn sandbox_writes_require_a_listed_editable_choice() {
    let mut s = State::default();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let path = "sandboxes/boxd";
    s.details.insert(
        path,
        json!({"rev":"revision","settings":[
            {"id":"idleLifetime","editable":true,"value":"900","choices":[{"value":"3600"}]},
            {"id":"agentMemory","editable":false,"choices":[{"value":"1024"}]}
        ]}),
    );
    s.set_sandbox(path, "agentMemory", "1024");
    s.set_sandbox(path, "idleLifetime", "7");
    assert!(rx.try_recv().is_err());
    s.set_sandbox(path, "idleLifetime", "3600");
    let Command::Post(Action::Sandbox(_), path, payload) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(path, "sandboxes/boxd/settings");
    assert_eq!(
        payload,
        json!({"rev":"revision","values":{"idleLifetime":"3600"}})
    );
}

#[test]
fn cloud_connect_requires_separate_user_intent_to_install() {
    let mut s = State::default();
    s.section(section::CLOUD);
    s.details.insert(CLOUD, json!({"state":"idle"}));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = runtime(s, view::settings_window);
    press(&mut rt, "cloud-connect");
    let Command::Post(Action::Connect, path, body) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(path, CLOUD);
    assert_eq!(body, json!({}));
    rt.update(|s, _| {
        s.apply(Event::Posted(
            Action::Connect,
            Ok(json!({"state":"needs-install"})),
        ))
    });
    rt.frame(1.);
    assert!(matches!(rx.try_recv(), Ok(Command::Get(Query::Runs))));
    assert!(rx.try_recv().is_err());
    press(&mut rt, "cloud-install");
    let Command::Post(Action::Connect, _, body) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(body, json!({"installCli":true}));
}

#[test]
fn notifications_start_on_and_are_unavailable_in_a_test_launch() {
    use crate::notices::Kind;
    let mut s = State::default();
    for kind in [Kind::Approval, Kind::Finished, Kind::Limit] {
        assert!(kind.enabled(&s.prefs));
        kind.toggle(&mut s);
        assert!(!kind.enabled(&s.prefs));
        kind.toggle(&mut s);
        assert!(kind.enabled(&s.prefs));
    }
    assert!(!s.notifications_available);
}

#[test]
fn menu_panel_can_answer_and_open_an_idle_run() {
    let mut s = State::default();
    s.apply(Event::Data(
        Query::Runs,
        Ok(json!([{"id":"run-r","state":"idle","title":"Check changes"}])),
    ));
    s.apply(Event::Approvals("run-r".into(),vec![json!({"approvalId":"first","kind":"question","question":"Continue?","status":"pending"})]));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = Runtime::new(s, view::panel, (380., 536.), Env::new(true, 2.));
    rt.frame(0.);
    press(&mut rt, "answer-first");
    rt.key(KeyEvent {
        key: Key::Text("Go ahead".into()),
        mods: Default::default(),
    });
    rt.frame(1.);
    press(&mut rt, "send-first");
    let Command::Post(action, path, data) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(path, "approvals/first/decision");
    assert_eq!(data["answer"], "Go ahead");
    rt.update(move |s, _| s.apply(Event::Posted(action, Ok(Value::Null))));
    rt.frame(2.);
    assert_eq!(rt.state.count(), 0);
    press(&mut rt, "tray-run-r");
    assert_eq!(rt.state.run, "run-r");
    assert_eq!(rt.state.page, Page::Run);
}

fn project(s: &mut State, id: &str, agents: &[&str]) {
    s.open(id.into());
    let data = agents
        .iter()
        .map(|a| json!({"id":a,"title":a,"status":"done"}))
        .collect();
    s.apply(Event::Data(
        Query::Agents(id.into()),
        Ok(Value::Array(data)),
    ));
}

#[test]
fn split_expand_and_close_with_pointer() {
    let mut s = State::default();
    project(&mut s, "r", &["a", "b", "c", "d"]);
    let mut rt = runtime(s, view);
    // A split is a new tab, whatever the thread has: a lone planner splits too.
    press(&mut rt, "split-right");
    assert_eq!(rt.state.columns(), [vec!["a"], vec!["new-1"]]);
    press(&mut rt, "split-down");
    assert_eq!(rt.state.columns()[1], ["new-1", "new-2"]);
    press(&mut rt, "zoom-new-2");
    assert!(rt.state.expanded_pane());
    assert!(rt.find("pane-a").is_none() && rt.find("pane-new-2").is_some());
    press(&mut rt, "zoom-new-2");
    press(&mut rt, "close-new-2");
    assert_eq!(rt.state.focus(), "new-1");
    press(&mut rt, "close-new-1");
    assert_eq!(rt.state.agent, "a");
    assert!(!rt.state.multiple());
}
fn posted(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>) -> Option<(Action, Value)> {
    std::iter::from_fn(|| rx.try_recv().ok()).find_map(|c| match c {
        Command::Post(a, _, body) => Some((a, body)),
        _ => None,
    })
}
#[test]
fn a_new_tab_starts_a_planner_forks_the_thread_or_opens_another() {
    let mut s = State::default();
    s.online = true;
    s.prefs.finished = true;
    s.known = json!({"projects":[{"path":"/code/atlas"}]});
    s.runs = vec![
        json!({"id":"one","repo":"https://x/atlas.git","title":"One","state":"running"}),
        json!({"id":"two","repo":"https://x/atlas.git","title":"Two","state":"idle"}),
    ];
    s.apply(Event::Data(
        Query::Agents("two".into()),
        Ok(json!([{"id":"t","title":"Two","status":"done"}])),
    ));
    project(&mut s, "one", &["a"]);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = Runtime::new(s, view, (1300., 760.), Env::new(true, 2.));
    rt.frame(0.);
    press(&mut rt, "split-right");
    press(&mut rt, "tab-fork-new-1");
    // Choosing puts the caret in the box.
    rt.key(KeyEvent {
        key: Key::Text("another way".into()),
        mods: Mods::default(),
    });
    rt.frame(1.);
    assert!(!shows(&rt, "Or open beside") && rt.find("tab-open-t").is_none());
    press(&mut rt, "tab-start-new-1");
    let (action, body) = posted(&mut rx).expect("the fork starts");
    assert_eq!(body["goal"], "another way");
    assert_eq!(body["repo"], "/code/atlas");
    assert_eq!(body["fork"], json!({"runId":"one","agentId":"a"}));
    // A refusal keeps the tab and its text; success puts the run in its place.
    rt.update(move |s, _| {
        s.apply(Event::Posted(action.clone(), Err("No".into())));
        assert_eq!(s.panes.tabs["new-1"].goal.text, "another way");
        s.apply(Event::Posted(
            action,
            Ok(json!({"id":"three","goal":"another way","state":"starting","repo":"https://x/atlas.git"})),
        ))
    });
    assert_eq!(rt.state.columns(), [vec!["a"], vec!["three"]]);
    assert_eq!(
        (rt.state.run.as_str(), rt.state.agent.as_str()),
        ("three", "")
    );
    rt.update(|s, _| {
        s.apply(Event::Data(
            Query::Agents("three".into()),
            Ok(json!([{"id":"p","title":"planner","status":"running"}])),
        ))
    });
    rt.frame(3.);
    assert_eq!(rt.state.columns(), [vec!["a"], vec!["p"]]);
    // Both conversations are live: each takes its own messages and updates.
    rt.update(|s, _| {
        for (run, id) in [("one", "a"), ("three", "p")] {
            s.apply(Event::Data(
                Query::Thread(run.into(), id.into(), None),
                Ok(json!({"items":[{"id":format!("i-{id}"),"order":1,"rev":1,"kind":"say","text":format!("I am {id}")}],"cursor":1})),
            ));
            s.apply(Event::Item(run.into(), json!({"id":format!("j-{id}"),"agentId":id,"order":2,"rev":1,"kind":"say","text":format!("still {id}")})));
        }
        assert_eq!((s.items["a"].len(), s.items["p"].len()), (2, 2));
    });
    rt.frame(4.);
    assert!(rt.find("message-a").is_some() && rt.find("message-p").is_some());
    // The focused pane decides what the header and the menus act on.
    press(&mut rt, "pane-a");
    assert_eq!(rt.state.run, "one");
    // Any other thread opens in a tab, too; opening one that shows only takes you to it.
    press(&mut rt, "split-down");
    press(&mut rt, "tab-open-t");
    assert_eq!(rt.state.columns(), [vec!["a", "t"], vec!["p"]]);
    assert_eq!(rt.state.run, "two");
    rt.update(|s, _| s.open("three".into()));
    assert_eq!(rt.state.agent, "p");
    assert_eq!(rt.state.columns().len(), 2);
    // Closing the thread the layout began with leaves the others where they are.
    rt.update(|s, _| s.close_pane("a"));
    assert_eq!(rt.state.columns(), [vec!["t"], vec!["p"]]);
    rt.update(|s, _| {
        s.home();
        s.open("three".into())
    });
    assert_eq!(
        (rt.state.agent.as_str(), rt.state.columns().len()),
        ("p", 2)
    );
}
fn keyed(rt: &mut Runtime<State>, key: Key, at: f64) {
    rt.key(KeyEvent {
        key,
        mods: Mods::default(),
    });
    rt.frame(at);
}
#[test]
fn a_new_pane_lists_what_needs_you_first_and_the_arrows_open_it() {
    let mut s = State::default();
    s.online = true;
    s.prefs.finished = true;
    s.known = json!({"projects":[{"path":"/code/atlas"}]});
    // RFC 3339 of some hours ago, from the day count.
    let ago = |h: i64| {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64
            - h * 3600
            - 60;
        let (days, left) = (now / 86400 + 719_468, now % 86400);
        let era = days / 146_097;
        let doe = days % 146_097;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let (d, m) = (doy - (153 * mp + 2) / 5 + 1, (mp + 2) % 12 + 1);
        let y = yoe + era * 400 + i64::from(m <= 2);
        format!(
            "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z",
            left / 3600,
            left / 60 % 60,
            left % 60
        )
    };
    let run = |id: &str, repo: &str| json!({"id":id,"repo":format!("https://x/{repo}.git"),"title":id,"state":"idle","sandbox":"boxd","goalBranch":{"base":"next"}});
    s.runs = vec![
        run("one", "atlas"),
        run("old", "atlas"),
        run("new", "atlas"),
        run("busy", "atlas"),
        run("asks", "atlas"),
        run("older", "atlas"),
        run("far", "beluna"),
    ];
    for (id, status, h) in [
        ("old", "done", 30),
        ("new", "done", 2),
        ("busy", "running", 1),
        ("asks", "running", 1),
        ("older", "failed", 50),
        ("far", "running", 1),
    ] {
        s.apply(Event::Data(
            Query::Agents(id.into()),
            Ok(json!([{"id":format!("a-{id}"),"title":id,"status":status,"updatedAt":ago(h)}])),
        ))
    }
    s.approvals.insert(
        "asks".into(),
        vec![json!({"approvalId":"q","agentId":"a-asks"})],
    );
    s.teams.insert(
        "/code/atlas".into(),
        json!({"profiles":[
            {"name":"selene","title":"Selene","source":"project","tags":["plan"]},
            {"name":"alba","title":"Alba","source":"project","tags":[]},
        ]}),
    );
    project(&mut s, "one", &["a"]);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = Runtime::new(s, view, (1300., 760.), Env::new(true, 2.));
    rt.frame(0.);
    press(&mut rt, "split-right");
    rt.frame(1.);
    let y = |rt: &Runtime<State>, id: &str| rt.find(&format!("tab-open-a-{id}")).map(|p| p.1);
    let order: Vec<_> = ["asks", "busy", "new", "old"]
        .iter()
        .map(|id| y(&rt, id).expect("listed"))
        .collect();
    assert!(order.windows(2).all(|w| w[0] < w[1]), "{order:?}");
    // Four at most, and only this project's.
    assert!(y(&rt, "older").is_none() && y(&rt, "far").is_none());
    assert!(shows(&rt, "Needs you") && shows(&rt, "2h") && shows(&rt, "1d"));
    // Return with nothing chosen does nothing; up goes into the list from the bottom.
    keyed(&mut rt, Key::Enter, 2.);
    assert!(rt.state.panes.tabs.contains_key("new-1") && posted(&mut rx).is_none());
    keyed(&mut rt, Key::Up, 3.);
    keyed(&mut rt, Key::Up, 4.);
    assert_eq!(rt.state.panes.tabs["new-1"].at, Some(2));
    // Writing puts the list away, and Return starts what was written.
    keyed(&mut rt, Key::Text("hello".into()), 5.);
    keyed(&mut rt, Key::Text(" @".into()), 6.);
    assert!(rt.state.tag_menu.is_some(), "teammates can be tagged here");
    keyed(&mut rt, Key::Escape, 7.);
    rt.update(|s, _| {
        s.tag_menu = None;
        s.panes.tabs.get_mut("new-1").unwrap().goal = TextEdit::new("hello")
    });
    // One member can start it instead of whoever leads, without changing who leads the project.
    press(&mut rt, "lead-of-new-1");
    rt.frame(8.);
    press(&mut rt, "lead-1");
    rt.frame(9.);
    assert_eq!(rt.state.panes.tabs["new-1"].lead, "alba");
    assert!(rt.state.prefs.leaders.is_empty() && rt.state.profile.is_empty());
    press(&mut rt, "tab-start-new-1");
    let (_, body) = posted(&mut rx).expect("it starts");
    assert_eq!(body["profile"], "alba");
    assert!(body["planner"].is_null() && body["fork"].is_null());
    // It works where the thread beside it does, from the same branch.
    assert_eq!(
        (&body["sandbox"], &body["base"]),
        (&json!("boxd"), &json!("next"))
    );
    // Only a planner goes on with another one's conversation.
    rt.update(|s, _| {
        s.busy = false;
        s.starting = false
    });
    press(&mut rt, "tab-fork-new-1");
    press(&mut rt, "tab-start-new-1");
    let (_, body) = posted(&mut rx).expect("the fork starts");
    assert_eq!(
        (&body["planner"], &body["fork"]["runId"]),
        (&json!("selene"), &json!("one"))
    );
    assert!(body["profile"].is_null());
    // With an empty box the arrows open a thread in this pane.
    rt.update(|s, _| {
        s.busy = false;
        s.panes.tabs.get_mut("new-1").unwrap().goal = TextEdit::default();
        s.panes.tabs.get_mut("new-1").unwrap().at = None
    });
    rt.frame(10.);
    press(&mut rt, "tab-fork-new-1");
    for t in 0..4 {
        keyed(&mut rt, Key::Up, 11. + t as f64)
    }
    keyed(&mut rt, Key::Enter, 16.);
    assert_eq!(rt.state.columns(), [vec!["a"], vec!["a-asks"]]);
}
#[test]
fn a_clone_is_found_by_its_repository_whatever_its_folder_is_called() {
    let mut s = State::default();
    s.known = json!({"projects":[
        {"path":"/code/old-name","repo":"https://github.com/acme/atlas"},
        {"path":"/code/atlas","repo":"https://github.com/other/atlas.git"},
    ]});
    let at = |s: &State, repo| s.checkout("atlas", repo);
    assert_eq!(
        at(&s, "https://github.com/acme/atlas.git").as_deref(),
        Some("/code/old-name")
    );
    assert_eq!(at(&s, "https://github.com/else/atlas.git"), None);
    // An older daemon doesn't say: the folder's name has to do.
    s.known = json!({"projects":[{"path":"/code/atlas"}]});
    assert_eq!(
        at(&s, "https://github.com/acme/atlas.git").as_deref(),
        Some("/code/atlas")
    );
}
#[test]
fn text_typed_in_a_tab_that_goes_away_waits_on_home() {
    let mut s = State::default();
    project(&mut s, "r", &["a"]);
    s.split(false);
    let id = s.focus().to_owned();
    s.panes.tabs.get_mut(&id).unwrap().goal = TextEdit::new("keep me");
    s.close_pane(&id);
    assert_eq!((s.goal.text.as_str(), s.agent.as_str()), ("keep me", "a"));
}
#[test]
fn the_project_pane_shows_what_there_is_and_its_controls_work() {
    let mut s = State::default();
    s.online = true;
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    s.runs = vec![
        json!({"id":"r","repo":"https://github.com/acme/atlas.git","title":"One","state":"running","goalBranch":{"branch":"feat/one","base":"main"}}),
    ];
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    project(&mut s, "r", &["a"]);
    let mut rt = Runtime::new(s, view, (1300., 760.), Env::new(true, 2.));
    rt.frame(0.);
    let asked: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|c| match c {
            Command::Get(Query::Detail(_, k)) => Some(k),
            _ => None,
        })
        .collect();
    assert_eq!(asked, ["goal", "files", "board", "evidence"]);
    // A chat has no work, so it has no pane; what you can do with the thread is in its menu.
    rt.update(|s, _| {
        for (k, v) in [
            ("goal", Ok(json!({"state":"working","goal":"hi"}))),
            ("files", Ok(json!({"files":[]}))),
            ("evidence", Err("offline".into())),
        ] {
            s.apply(Event::Data(Query::Detail("r".into(), k), v))
        }
    });
    rt.frame(1.);
    assert!(rt.state.error.is_empty());
    assert!(!rt.state.docked() && rt.find("overview").is_none());
    // Its timeline can still be asked for, and Escape puts it away.
    press(&mut rt, "thread-menu");
    press(&mut rt, "overview-activity");
    assert!(rt.state.docked() && !rt.state.thread_menu && shows(&rt, "Activity"));
    let escape = KeyEvent {
        key: Key::Escape,
        mods: Default::default(),
    };
    rt.update(|s, tx| assert!(key(s, &escape, tx)));
    rt.frame(1.5);
    assert!(!rt.state.docked() && rt.state.page == Page::Run);
    // The planner did it alone: its changes are the work, with what to do about them.
    rt.update(|s, _| {
        s.runs[0]["state"] = json!("done");
        for (k, v) in [
            (
                "goal",
                json!({"state":"ready","summary":"Adds **one** thing.\n\nmore"}),
            ),
            (
                "files",
                json!({"files":[{"path":"src/a.rs","added":3,"removed":1}]}),
            ),
        ] {
            s.apply(Event::Data(Query::Detail("r".into(), k), Ok(v)))
        }
    });
    rt.frame(2.);
    for words in ["a.rs", "Open PR", "Adds one thing.", "Changes"] {
        assert!(shows(&rt, words), "{words}")
    }
    press(&mut rt, "review-changes");
    assert_eq!(rt.state.overview, Overview::Files);
    assert!(shows(&rt, "src"));
    press(&mut rt, "tasks-back");
    press(&mut rt, "pr");
    assert_eq!(rt.state.page, Page::Confirm("pull-request"));
    rt.update(|s, _| s.back());
    rt.frame(3.);
    press(&mut rt, "overview");
    assert!(rt.state.prefs.hide_overview && rt.find("pr").is_none());
    press(&mut rt, "thread-menu");
    press(&mut rt, "board");
    assert_eq!(rt.state.page, Page::Detail("board"));

    // Too narrow for both, it slides out over the page until something else is pressed.
    let mut s = State::default();
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    project(&mut s, "r", &["a", "b"]);
    let mut rt = Runtime::new(s, view, (900., 660.), Env::new(true, 2.));
    rt.frame(0.);
    rt.frame(0.1);
    assert!(rt.find("task-b").is_none());
    settle(&mut rt);
    press(&mut rt, "overview");
    assert!(rt.state.peek && rt.find("task-b").is_some());
    rt.pointer_down(300., 300.);
    rt.pointer_up(300., 300.);
    rt.frame(1.);
    assert!(!rt.state.peek && !rt.state.prefs.hide_overview);
}

fn scene(name: &str) -> State {
    let mut s = State::default();
    let found = crate::scenes::ALL.iter().find(|s| s.0 == name).unwrap();
    (found.1)(&mut s);
    s
}
fn parts(s: &State) -> Vec<(String, crate::view::tasks::Stage, Vec<String>)> {
    crate::view::tasks::all(s)
        .iter()
        .map(|t| (t.name.to_owned(), t.stage, t.notes.clone()))
        .collect()
}
#[test]
fn the_board_lists_the_parts_of_the_goal_in_the_planners_order() {
    use crate::view::tasks::Stage::*;
    let mut s = scene("tasks");
    let part = |name: &str, stage, notes: &[&str]| {
        let notes = notes.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        (name.to_owned(), stage, notes)
    };
    // No row for the review under way, and nothing said about work that goes well.
    assert_eq!(
        parts(&s),
        [
            part("card form", Working, &["1 of 2 pieces done"]),
            part("end-to-end test", Next, &["After card form"]),
            part("receipts", Done, &[]),
            part("docs", Asks, &["Which card provider?"]),
            part("order api", Checking, &[]),
            part("empty states", Working, &["Waiting for card form"]),
        ]
    );
    // A part keeps its place as it moves on. Written is not done: that takes the merge.
    let api = s.agents.iter_mut().find(|a| a["id"] == "a7").unwrap();
    api["result"]["verification"] = json!({"pass":true});
    assert_eq!(parts(&s)[4], part("order api", Checking, &[]));
    let api = s.agents.iter_mut().find(|a| a["id"] == "a7").unwrap();
    api["result"]["merge"] = json!({"state":"merged"});
    api["result"]["typed"] = json!({"value":{"risks":["it is slow"],"decide":["cache it?"],
        "checked":[{"check":"bun test","result":"passed"},{"check":"load test","result":"not run"}]}});
    let notes = [
        "Not run: load test",
        "Risk: it is slow",
        "Your call: cache it?",
    ];
    assert_eq!(parts(&s)[4], part("order api", Done, &notes));
    // Long on one step, it may be stuck.
    let docs = s.agents.iter_mut().find(|a| a["id"] == "a5").unwrap();
    docs["activity"] =
        json!({"kind":"command","text":"Running bun test","at":"2020-01-01T00:00:00Z"});
    s.approvals.clear();
    let (_, stage, notes) = parts(&s).remove(3);
    assert_eq!(stage, Working);
    assert!(notes[0].ends_with("minutes on one step: Running bun test"));
}
#[test]
fn work_left_behind_is_not_called_done() {
    use crate::view::tasks::Stage::*;
    let mut s = State::default();
    s.runs = vec![json!({"id":"r","state":"done"})];
    project(&mut s, "r", &["a"]);
    s.agents = vec![
        json!({"id":"a","title":"planner","status":"done"}),
        json!({"id":"b","parent":"a","title":"left over","status":"done","result":{"commit":"c"}}),
        json!({"id":"c","parent":"a","title":"looked it up","status":"done","result":{"commit":null}}),
        json!({"id":"e","parent":"b","title":"its helper","status":"failed","result":{"summary":"\n**No** access."}}),
    ];
    let got = parts(&s);
    let names: Vec<_> = got.iter().map(|t| t.0.as_str()).collect();
    assert_eq!(names, ["left over", "its helper", "looked it up"]);
    assert_eq!((got[0].1, got[1].1, got[2].1), (Failed, Failed, Done));
    assert_eq!(got[0].2, ["Written, but never checked or merged"]);
    assert_eq!(got[1].2, ["No access."]);
}
#[test]
fn a_review_alone_does_not_read_as_tested() {
    use crate::view::tasks::{all, calls, trust};
    let mut s = scene("tasks-done");
    let both = s.agents.iter_mut().find(|a| a["id"] == "a8").unwrap();
    both["result"]["verification"]["id"] = json!("v");
    let record = |name: &str, outcome: &str| json!({"origin":"runner","outcome":outcome,"verifier":{"name":name},"vfyId":"v"});
    // What a real run without checks records: judges, "merges cleanly", and a check with no command.
    let bare = [
        record("legacy-judge", "pass"),
        record("merge-up", "pass"),
        record("command", "not_run"),
    ];
    let says =
        |s: &State, v: &[Value]| trust(&all(s), &json!({"records":v,"next":null})).unwrap().0;
    let ran = [record("command", "pass")];
    assert_eq!(says(&s, &bare), "Reviewed, but no checks ran");
    assert_eq!(says(&s, &ran), "Checks passed and reviewed");
    let card = s.agents.iter_mut().find(|a| a["id"] == "a3").unwrap();
    card["result"]["verification"] = json!({"id":"other","pass":true});
    assert_eq!(says(&s, &ran), "Checks ran on only some of it");
    assert_eq!(
        says(&s, &bare),
        "No checks ran, and not all of it was reviewed"
    );
    // Half a record proves nothing either way.
    assert_eq!(trust(&all(&s), &json!({"records":bare,"next":"c"})), None);
    assert_eq!(trust(&all(&s), &Value::Null), None);
    let summary =
        "Done.\n\n- **Card form:** landed.\n- **To decide:** keep `MOVED.txt`?\n- Risk: none";
    assert_eq!(calls(summary), ["keep MOVED.txt?", "none"]);
}
fn settle(rt: &mut Runtime<State>) {
    for _ in 0..60 {
        rt.frame(1. / 60.);
    }
}
#[test]
fn finished_work_ends_with_the_next_step_and_a_card_opens_its_record() {
    let mut rt = Runtime::new(
        scene("tasks-done"),
        view,
        (1300., 1600.),
        Env::new(true, 2.),
    );
    settle(&mut rt);
    for words in [
        "2 of 3 done",
        "1 failed",
        "Didn't finish",
        "The checkout is one page now, and each payment emails a receipt.",
        "Reviewed, but no checks ran",
        "Your call: keep the old checkout address, or redirect it?",
        "Not run: the page in Safari (+1 more)",
        "Test removed: \"totals the order\" (tests/receipt.test.ts)",
    ] {
        assert!(shows(&rt, words), "{words}")
    }
    // A card opens the whole record, one level in, and leads to its agent.
    press(&mut rt, "task-a3");
    settle(&mut rt);
    assert_eq!(rt.state.overview, Overview::Task);
    let task = "Put the address, card and total on one page. You own src/checkout. Show each error under its own field. Done when a card can be entered and refused without leaving the page.";
    for words in [
        task,
        "form.tsx",
        "One page.",
        "Look at this",
        "This project has no checks, so nothing was run",
        "A reviewer approved it",
        "Each error shows under its own field",
        "•  Found in src/checkout/form.tsx: The total flickers once on load",
        "Merged into feat/checkout-redesign",
        "3 of 4",
    ] {
        assert!(shows(&rt, words), "{words}")
    }
    press(&mut rt, "open-task-a3");
    assert_eq!(
        (rt.state.agent.as_str(), rt.state.overview),
        ("a3", Overview::Task)
    );
    // Out again by Escape or the button.
    let escape = KeyEvent {
        key: Key::Escape,
        mods: Default::default(),
    };
    rt.update(|s, tx| assert!(key(s, &escape, tx)));
    assert_eq!(
        (rt.state.overview, rt.state.page),
        (Overview::Tasks, Page::Run)
    );
    settle(&mut rt);
    press(&mut rt, "task-a3");
    settle(&mut rt);
    press(&mut rt, "tasks-back");
    settle(&mut rt);
    assert!(rt.find("tasks-back").is_none() && rt.find("task-a3").is_some());
    press(&mut rt, "review-changes");
    assert_eq!(rt.state.overview, Overview::Files);
}
#[test]
fn a_picture_attached_as_proof_shows_and_opens_large() {
    let mut rt = Runtime::new(scene("handback"), view, (1300., 1200.), Env::new(true, 2.));
    settle(&mut rt);
    let (first, second) = (
        "runs/r1/evidence/evd-1/artifacts/refused.png",
        "runs/r1/evidence/evd-2/artifacts/phone.png",
    );
    // On the part's card, and in its record.
    assert!(rt.find(&format!("thumb-{first}")).is_some());
    press(&mut rt, "task-a3");
    settle(&mut rt);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    rt.update(move |s, _| s.tx = Some(tx));
    press(&mut rt, &format!("proof-{second}"));
    settle(&mut rt);
    let open = |rt: &Runtime<State>| rt.state.viewer.as_ref().map(|v| (v.at, v.zoom));
    assert_eq!(open(&rt), Some((1, 1.)));
    assert!(shows(&rt, "The same page on a phone") && shows(&rt, "2 of 3"));
    // The one in view is read again, sharper.
    assert!(
        std::iter::from_fn(|| rx.try_recv().ok())
            .any(|c| matches!(c, Command::Preview(p, true) if p == second))
    );
    let tap = |rt: &mut Runtime<State>, key: Key| {
        rt.key(KeyEvent {
            key,
            mods: Default::default(),
        });
        settle(rt)
    };
    tap(&mut rt, Key::Text("+".into()));
    assert_eq!(open(&rt), Some((1, 1.4)));
    assert!(shows(&rt, "140%"));
    press(&mut rt, "viewer-fit");
    assert_eq!(open(&rt), Some((1, 1.)));
    // Round to the log, and back to the first.
    tap(&mut rt, Key::Right);
    assert!(
        rt.state.viewer.as_ref().unwrap().items[2].is_text() && rt.find("viewer-copy").is_some()
    );
    tap(&mut rt, Key::Right);
    assert_eq!(open(&rt), Some((0, 1.)));
    // Escape closes the picture and nothing behind it.
    tap(&mut rt, Key::Escape);
    assert_eq!(open(&rt), None);
    assert_eq!(rt.state.overview, Overview::Task);
    // A picture that can't be read says so.
    rt.update(|s, _| {
        s.pictures
            .insert(first.into(), view::viewer::Picture::Loading);
        s.apply(Event::Preview(first.into(), false, Err("gone".into())))
    });
    settle(&mut rt);
    assert!(shows(&rt, "refused.png can't be shown"));
}
#[test]
fn a_card_says_what_is_unproven_and_whether_its_tests_ask_for_less() {
    let mut rt = Runtime::new(
        scene("tasks-done"),
        view,
        (1300., 1600.),
        Env::new(true, 2.),
    );
    settle(&mut rt);
    // A removed test is what the card leads with; it is no failed check.
    assert!(shows(
        &rt,
        "Test removed: \"totals the order\" (tests/receipt.test.ts)"
    ));
    assert!(shows(&rt, "Reviewed, but no checks ran"));
    press(&mut rt, "task-a3");
    settle(&mut rt);
    for words in [
        "What it had to do",
        "2 of 3 proven",
        "src/checkout/form.tsx:18",
        "A card can be refused without leaving the page",
        "Not proven: nobody ran it in a browser",
        "It stayed within its files",
    ] {
        assert!(shows(&rt, words), "{words}")
    }
    // Said once, where it is answered.
    assert!(!shows(
        &rt,
        "Not proven: A card can be refused without leaving the page"
    ));
    press(&mut rt, "tasks-back");
    settle(&mut rt);
    press(&mut rt, "task-a8");
    settle(&mut rt);
    assert!(shows(&rt, "Its tests ask for less than before") && !shows(&rt, "What it had to do"));
}
#[test]
fn pictures_are_read_with_the_evidence_and_belong_to_who_attached_them() {
    let mut s = scene("tasks-done");
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let png =
        json!([{"name":"a.png","mediaType":"image/png"},{"name":"a.log","mediaType":"text/plain"}]);
    let run = s.run.clone();
    s.apply(Event::Data(
        Query::Detail(run, "evidence"),
        Ok(json!({"records":[
            {"evidenceId":"e1","origin":"agent","agentId":"a3","summary":"Its own","artifacts":png},
            {"evidenceId":"e2","origin":"agent","agentId":"rv","summary":"Its reviewer's","artifacts":png},
            {"evidenceId":"e3","origin":"runner","vfyId":"other","summary":"Another's","artifacts":png}]})),
    ));
    let read: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|c| match c {
            Command::Preview(p, false) => Some(p),
            _ => None,
        })
        .collect();
    assert_eq!(read.len(), 3);
    let own = view::tasks::attached(&s, find(&s.agents, "a3"));
    let said: Vec<_> = own.iter().map(|i| i.summary.as_str()).collect();
    assert_eq!(
        said,
        ["Its own", "Its own", "Its reviewer's", "Its reviewer's"]
    );
}
#[test]
fn a_teammates_message_keeps_what_needs_someone_and_the_rest_a_press_away() {
    let mut rt = Runtime::new(scene("handback"), view, (1300., 1200.), Env::new(true, 2.));
    settle(&mut rt);
    for words in [
        "bun run test:workers: env.test.ts expects a card key",
        "Keep the old checkout address, or redirect it?",
    ] {
        assert!(shows(&rt, words), "{words}")
    }
    for words in ["Not run: the page in Safari", "41 tests passed, 2 files"] {
        assert!(!shows(&rt, words), "{words}")
    }
    let key = |rt: &Runtime<State>, start: &str| {
        let all = rt.elements();
        let one = all
            .iter()
            .filter_map(|e| e.key.as_deref())
            .find(|k| k.starts_with(start));
        one.map(str::to_owned).expect("a control")
    };
    let reply = key(&rt, "reply-");
    press(&mut rt, &reply);
    let draft = &rt.state.drafts[&("r1".into(), "a1".into())];
    assert!(draft.text.contains("redirect it?"));
    // Its files lead to the task's own page.
    let about = key(&rt, "about-");
    assert!(
        rt.elements()
            .iter()
            .any(|e| { e.text.as_deref().is_some_and(|t| t.starts_with("2 files")) })
    );
    press(&mut rt, &about);
    assert_eq!(rt.state.overview, Overview::Task);
}
#[test]
fn tasks_sort_themselves_into_what_is_blocked_under_way_left_and_done() {
    let mut rt = Runtime::new(scene("tasks"), view, (1300., 1200.), Env::new(true, 2.));
    settle(&mut rt);
    let at = |rt: &Runtime<State>, id: &str| rt.find(id).map(|r| r.1);
    let sorted = |rt: &Runtime<State>, ids: &[&str]| {
        let all: Vec<_> = ids.iter().map(|id| at(rt, id).expect(id)).collect();
        assert!(all.windows(2).all(|w| w[0] < w[1]), "{ids:?} {all:?}")
    };
    // Whoever asks is first, though the planner listed it fourth; what is done waits behind its heading.
    let order = [
        "task-a5",
        "task-wrk-form",
        "task-a6",
        "task-a7",
        "task-wrk-e2e",
    ];
    sorted(&rt, &order);
    for words in [
        "Blocked",
        "In progress",
        "Up next",
        "After card form",
        "1 of 6 done",
    ] {
        assert!(shows(&rt, words), "{words}")
    }
    assert!(at(&rt, "task-a8").is_none());
    press(&mut rt, "tasks-done");
    settle(&mut rt);
    assert!(at(&rt, "task-a8") > at(&rt, "task-wrk-e2e"));
    // Answered and then failed: it moves with its state, and nothing else changes places.
    rt.update(|s, _| {
        s.approvals.clear();
        let form = s.agents.iter_mut().find(|a| a["id"] == "a3").unwrap();
        form["status"] = json!("failed");
        form["result"] = json!({"error":"No access to the card service."});
    });
    settle(&mut rt);
    sorted(
        &rt,
        &[
            "task-wrk-form",
            "task-a5",
            "task-a6",
            "task-a7",
            "task-wrk-e2e",
        ],
    );
    assert!(shows(&rt, "1 failed") && shows(&rt, "No access to the card service."));
    // Nothing blocked: no such heading.
    rt.update(|s, _| {
        let form = s.agents.iter_mut().find(|a| a["id"] == "a3").unwrap();
        form["status"] = json!("running");
    });
    settle(&mut rt);
    assert!(!shows(&rt, "Blocked"));
}
#[test]
fn a_check_says_how_many_tests_passed() {
    use crate::view::tasks::tests;
    assert_eq!(tests("41 pass\n 0 fail\nRan 41 tests"), Some(41));
    assert_eq!(tests("test result: ok. 81 passed; 0 failed"), Some(81));
    assert_eq!(tests("lint: no problems, all passed"), None);
}
#[test]
fn the_board_asks_for_what_proves_the_work() {
    // Without who verified it, everything would read as a check that passed.
    let path = Query::Detail("r".into(), "evidence").path();
    for field in ["verifier", "vfyId", "subject", "artifacts", "excerpt"] {
        assert!(path.contains(field), "{field}")
    }
}
#[test]
fn a_question_off_the_page_is_answered_on_the_board() {
    let mut rt = Runtime::new(scene("tasks"), view, (1300., 860.), Env::new(true, 2.));
    for _ in 0..60 {
        rt.frame(1. / 60.);
    }
    let ask = rt.state.approvals["r1"][0].clone();
    let id = field(&ask, "approvalId").to_owned();
    let cards = |rt: &Runtime<State>| {
        let key = format!("request-{id}");
        let all = rt.elements();
        all.iter()
            .filter(|e| e.key.as_deref() == Some(&key))
            .count()
    };
    // Once, wherever it is: on its card while the pane is there, else in the thread.
    assert!(rt.state.on_board(&ask) && !rt.state.asks_here(&ask, "a1"));
    assert_eq!(cards(&rt), 1);
    rt.update(|s, _| s.select_agent("a5".into()));
    settle(&mut rt);
    assert!(!rt.state.on_board(&ask) && rt.state.asks_here(&ask, "a5"));
    assert_eq!(cards(&rt), 1);
    rt.update(|s, _| {
        s.select_agent("a1".into());
        s.toggle_overview()
    });
    settle(&mut rt);
    assert!(!rt.state.on_board(&ask) && rt.state.asks_here(&ask, "a1"));
    assert_eq!(cards(&rt), 1);
}

#[test]
fn a_leads_helpers_are_on_its_own_card_and_the_team_is_the_projects() {
    let mut s = State::default();
    s.online = true;
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    s.prefs.repo = "/code/other".into();
    s.repo_checked = true;
    s.runs =
        vec![json!({"id":"r","repo":"https://x/acme/atlas.git","title":"One","state":"running"})];
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.open("r".into());
    // Knowing where the project is brings its team, not the selected project's.
    s.apply(Event::Data(
        Query::Known,
        Ok(json!({"projects":[{"path":"/code/atlas","repo":"https://x/acme/atlas.git"}]})),
    ));
    let atlas = Query::Profiles("/code/atlas".into());
    assert!(
        std::iter::from_fn(|| rx.try_recv().ok())
            .any(|c| matches!(c, Command::Get(q) if q == atlas))
    );
    let profile =
        |name: &str, source: &str| json!({"name":name,"source":source,"provider":"claude"});
    s.apply(Event::Data(
        atlas,
        Ok(json!({"profiles":[profile("planner","project"),profile("lead","project"),profile("worker","project"),profile("designer","project"),profile("stock","bundled")]})),
    ));
    assert!(s.profiles.is_null());
    s.apply(Event::Data(
        Query::Agents("r".into()),
        Ok(json!([
            {"id":"p","title":"One","profile":"planner","status":"running","activity":{"text":"Waiting","wake":{"agents":["l","w"]}}},
            {"id":"l","parent":"p","title":"payments","profile":"lead","status":"running","activity":{"text":"Reading 2 files"}},
            {"id":"h","parent":"l","title":"receipts","profile":"worker","status":"done","result":{"typed":{"value":{"outcome":"Receipts are **sent**."}}}},
            {"id":"w","parent":"p","title":"docs","profile":"worker","status":"running"},
        ])),
    ));
    s.apply(Event::Approvals(
        "r".into(),
        vec![json!({"approvalId":"q","agentId":"w","kind":"question","question":"Which?","status":"pending"})],
    ));
    let mut rt = Runtime::new(s, view, (1300., 1000.), Env::new(true, 2.));
    rt.frame(0.);
    // The lead is the task; its helper is one level in, with what it handed back behind it.
    for words in ["payments", "docs", "0 of 2 done", "1 needs you"] {
        assert!(shows(&rt, words), "{words}")
    }
    assert!(
        rt.find("task-w") < rt.find("task-l")
            || rt.find("task-w").unwrap().1 < rt.find("task-l").unwrap().1
    );
    assert!(rt.find("task-h").is_none());
    press(&mut rt, "task-l");
    settle(&mut rt);
    assert!(shows(&rt, "Its parts") && shows(&rt, "1 of 1 done"));
    press(&mut rt, "task-h");
    settle(&mut rt);
    assert!(shows(&rt, "Receipts are sent."));
    press(&mut rt, "open-task-h");
    assert_eq!(rt.state.agent, "h");
}

#[test]
fn a_profiles_name_and_face_show_everywhere_and_follow_a_change() {
    let mut s = State::default();
    s.online = true;
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    s.runs =
        vec![json!({"id":"r","repo":"https://x/acme/atlas.git","title":"One","state":"running"})];
    s.known = json!({"projects":[{"path":"/code/atlas","repo":"https://x/acme/atlas.git"}]});
    s.open("r".into());
    s.apply(Event::Data(
        Query::Agents("r".into()),
        Ok(json!([
            {"id":"p","title":"One","profile":"planner","status":"running"},
            {"id":"w","parent":"p","title":"docs","profile":"worker","status":"running","activity":{"text":"Reading"}},
            {"id":"v","parent":"p","title":"look over","profile":"reviewer","status":"running"},
        ])),
    ));
    let team = |worker: &str, seed: Value| {
        Event::Data(
            Query::Profiles("/code/atlas".into()),
            Ok(json!({"profiles":[
                {"name":"planner","title":"Nora","source":"project"},
                {"name":"worker","title":worker,"avatarSeed":seed,"source":"project"},
                {"name":"reviewer","title":null,"source":"project"}]})),
        )
    };
    let hint = |rt: &Runtime<State>, words: &str| {
        rt.elements()
            .iter()
            .any(|e| e.label.as_deref() == Some(words))
    };
    let mut rt = Runtime::new(s, view, (1300., 1000.), Env::new(true, 2.));
    rt.frame(0.);
    assert!(hint(&rt, "Message your planner, or type / for a skill") && !shows(&rt, "Milo"));
    // Names arrive after the agents did, and show in rows already drawn.
    rt.update(move |s, _| s.apply(team("Milo", json!("m1"))));
    rt.frame(1.);
    assert!(hint(&rt, "Message Nora, or type / for a skill"));
    let count = |rt: &Runtime<State>, words: &str| {
        rt.elements()
            .iter()
            .filter(|e| e.text.as_deref() == Some(words))
            .count()
    };
    // The line at the end of the conversation, and the task beside it.
    let live = |rt: &Runtime<State>, words: &str| {
        rt.elements()
            .iter()
            .any(|e| e.label.as_deref() == Some(words))
    };
    assert!(live(&rt, "Milo is working on docs"));
    assert_eq!(count(&rt, "Milo"), 1);
    // The thread keeps its own name.
    assert!(count(&rt, "One") > 0);
    // A change to the profile reaches agents already at work.
    rt.update(move |s, _| s.apply(team("Ada", json!("m2"))));
    rt.frame(2.);
    assert!(live(&rt, "Ada is working on docs"));
    assert_eq!((count(&rt, "Ada"), count(&rt, "Milo")), (1, 0));
    assert_eq!(rt.state.agents[1]["avatarSeed"], "m2");
    rt.update(|s, _| s.select_agent("w".into()));
    rt.frame(3.);
    assert!(hint(&rt, "Message Ada, or type / for a skill"));
}

#[test]
fn a_swarm_is_one_line_and_a_profile_you_made_goes_by_its_name() {
    let mut s = State::default();
    s.online = true;
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    s.runs =
        vec![json!({"id":"r","repo":"https://x/acme/atlas.git","title":"One","state":"running"})];
    s.known = json!({"projects":[{"path":"/code/atlas","repo":"https://x/acme/atlas.git"}]});
    s.open("r".into());
    s.apply(Event::Data(
        Query::Profiles("/code/atlas".into()),
        Ok(json!({"profiles":[
            {"name":"planner","source":"project"},
            {"name":"worker","title":"Milo","source":"project"},
            {"name":"security-critic","source":"project"}]})),
    ));
    let agents = |workers: usize| {
        let mut all = vec![
            json!({"id":"p","title":"One","profile":"planner","status":"running"}),
            json!({"id":"c","parent":"p","title":"login audit","profile":"security-critic","status":"running"}),
        ];
        for i in 0..workers {
            all.push(json!({"id":format!("w{i}"),"parent":"p","title":format!("part {i}"),"profile":"worker",
                "status":if i == 0 { "done" } else { "running" }}))
        }
        Event::Data(Query::Agents("r".into()), Ok(json!(all)))
    };
    s.apply(agents(3));
    let mut rt = Runtime::new(s, view, (1300., 1400.), Env::new(true, 2.));
    rt.frame(0.);
    // A profile the user made has a name without a title; a few of one profile keep theirs.
    let live = |rt: &Runtime<State>, words: &str| {
        rt.elements()
            .iter()
            .any(|e| e.label.as_deref() == Some(words))
    };
    assert!(live(&rt, "security-critic, Milo and 1 more are working"));
    assert!(rt.find("helper-w1").is_none());
    rt.update(move |s, _| {
        s.apply(agents(6));
        s.apply(Event::Approvals(
            "r".into(),
            vec![json!({"approvalId":"q","agentId":"w4","kind":"question","question":"Which?","status":"pending"})],
        ))
    });
    rt.frame(1.);
    assert!(shows(&rt, "6 helpers") && !shows(&rt, "Milo"));
    assert!(live(&rt, "security-critic is working on login audit"));
    // Without the pane beside it, the thread lists them: who needs the user first.
    assert!(rt.find("helper-w4").is_none());
    rt.update(|s, _| s.toggle_overview());
    settle(&mut rt);
    assert!(rt.find("helper-w4").unwrap().1 < rt.find("helper-w1").unwrap().1);
    assert!(shows(&rt, "2 more") || shows(&rt, "1 finished"));
    let fold = rt
        .elements()
        .iter()
        .filter_map(|e| e.key.clone())
        .find(|k| k.starts_with("crew-") && k.ends_with("-all"))
        .expect("a fold");
    press(&mut rt, &fold);
    assert!(rt.find("helper-w0").is_some());
    rt.update(|s, _| s.toggle_overview());
    // A long list is short rows, with the one that asks in full above them.
    rt.update(move |s, _| s.apply(agents(14)));
    rt.frame(2.);
    assert!(shows(&rt, "1 of 15 done") && shows(&rt, "8 more"));
    assert!(rt.find("task-w4").unwrap().1 < rt.find("task-c").unwrap().1);
    assert!(rt.find("task-w12").is_none());
    press(&mut rt, "tasks-busy");
    assert!(rt.find("task-w12").is_some());
}

#[test]
fn threads_beside_each_other_scroll_when_they_no_longer_fit() {
    let mut s = State::default();
    s.prefs.hide_overview = true;
    project(&mut s, "r", &["a", "b", "c", "d"]);
    let mut rt = runtime(s, view);
    settle(&mut rt);
    let area = rt.state.panes.area.0;
    // Two fit: they share the width.
    press(&mut rt, "split-right");
    settle(&mut rt);
    assert_eq!(rt.state.column_width(), None);
    for _ in 0..3 {
        press(&mut rt, "split-right");
        settle(&mut rt);
        assert!(rt.state.error.is_empty(), "{}", rt.state.error);
    }
    assert_eq!(rt.state.columns().len(), 5);
    let wide = rt.state.column_width().expect("they scroll");
    assert!((320. ..area).contains(&wide));
    // The centre of a pane that shows is in the window; the focused one always does.
    let shows = |rt: &Runtime<State>, id: &str| {
        let (left, right) = (rt.find("pane-area").unwrap().0 - area / 2., area);
        rt.find(&format!("pane-{id}"))
            .is_some_and(|p| p.0 - wide / 2. >= left - 1. && p.0 + wide / 2. <= left + right + 1.)
    };
    assert_eq!(rt.state.focus(), "new-4");
    assert!(shows(&rt, "new-4") && !shows(&rt, "a"));
    // Every way of going to a pane brings it into view.
    rt.update(|s, _| s.go_pane("a"));
    settle(&mut rt);
    assert!(shows(&rt, "a") && !shows(&rt, "new-4"));
    for id in ["new-1", "new-2", "new-3", "new-4"] {
        rt.update(|s, _| s.step_pane(true));
        settle(&mut rt);
        assert!(rt.state.focus() == id && shows(&rt, id), "{id}");
    }
    // Full screen and back finds it where it was.
    rt.update(|s, _| s.zoom("new-4".into()));
    settle(&mut rt);
    rt.update(|s, _| s.zoom("new-4".into()));
    settle(&mut rt);
    assert!(shows(&rt, "new-4"));
    for id in ["new-4", "new-3", "new-2"] {
        rt.update(move |s, _| s.close_pane(id));
        settle(&mut rt);
    }
    assert_eq!(rt.state.column_width(), None);
}
#[test]
fn project_layouts_survive_switches_and_prune_missing_agents() {
    let mut s = State::default();
    s.prefs.hide_overview = true;
    project(&mut s, "r", &["a", "b", "c"]);
    s.panes.area = (700., 480.);
    s.beside("b".into());
    // Below, panes share the height, and there is a least one.
    s.panes.area = (700., 300.);
    s.split(true);
    assert_eq!(s.agent, "b");
    assert!(s.error.contains("room") && s.panes.tabs.is_empty());
    // Beside there is always room.
    s.beside("c".into());
    assert_eq!(s.columns(), [["a"], ["b"], ["c"]]);
    project(&mut s, "other", &["x"]);
    assert_eq!(s.agent, "x");
    project(&mut s, "r", &["a", "b", "c"]);
    assert_eq!(s.agent, "c");
    assert_eq!(s.columns(), [["a"], ["b"], ["c"]]);
    project(&mut s, "r", &["b", "a"]);
    assert_eq!(s.agent, "b");
    s.step_pane(false);
    assert_eq!(s.agent, "a");
    // With nobody left, one pane waits for its planner.
    project(&mut s, "r", &["a"]);
    project(&mut s, "r", &[]);
    assert_eq!(s.columns(), [vec!["r"]]);
    assert!(s.agent.is_empty());
}

#[test]
fn palette_captures_typing_and_uses_keyboard_selection() {
    let mut s = State::default();
    s.runs = vec![json!({"id":"r","goal":"Update docs"})];
    project(&mut s, "r", &["planner", "builder", "buddy"]);
    let mut rt = runtime(s, view);
    press(&mut rt, "search");
    assert!(rt.state.search.open);
    for k in [Key::Text("bu".into()), Key::Down, Key::Enter] {
        let cmd = k == Key::Enter;
        rt.key(KeyEvent {
            key: k,
            mods: Mods {
                cmd,
                ..Default::default()
            },
        });
        rt.frame(1.);
    }
    assert_eq!(rt.state.search.query.text, "bu");
    assert!(!rt.state.search.open);
    assert_eq!(rt.state.agent, "buddy");
    assert!(rt.state.multiple());
    press(&mut rt, "search");
    rt.key(KeyEvent {
        key: Key::Escape,
        mods: Mods::default(),
    });
    rt.frame(2.);
    assert!(!rt.state.search.open);
    assert_eq!(rt.state.agent, "buddy");
}

/// Search open over a scene, with these words typed.
fn searching(name: &str, words: &str) -> Runtime<State> {
    let mut rt = Runtime::new(scene(name), view, (1180., 860.), Env::new(true, 2.));
    settle(&mut rt);
    press(&mut rt, "search");
    settle(&mut rt);
    if !words.is_empty() {
        rt.key(chord(Key::Text(words.into()), false))
    }
    settle(&mut rt);
    rt
}
fn chord(key: Key, cmd: bool) -> KeyEvent {
    KeyEvent {
        key,
        mods: Mods {
            cmd,
            ..Default::default()
        },
    }
}
fn listed(rt: &Runtime<State>) -> Vec<(String, String)> {
    crate::view::search::listed(&rt.state)
}

#[test]
fn search_opens_almost_empty_and_says_what_it_offers() {
    let rt = searching("search", "");
    let rows = listed(&rt);
    let heads: Vec<_> = rows.iter().map(|r| r.0.as_str()).collect();
    for head in heads.iter() {
        assert!(
            ["Needs you", "Recent", "This thread", "Actions"].contains(head),
            "{head}"
        );
        assert!(heads.iter().filter(|h| *h == head).count() <= 4, "{rows:?}");
    }
    // The open thread isn't somewhere to go.
    let open = rt
        .state
        .project(find(&rt.state.runs, &rt.state.run))
        .to_owned();
    assert!(!rows.iter().any(|r| r.0 == "Recent" && r.1 == open));
}
#[test]
fn search_finds_every_kind_and_never_ends_nowhere() {
    let look = |words: &str| listed(&searching("search", words));
    let has = |words: &str, kind: &str, name: &str| {
        let rows = look(words);
        assert!(
            rows.iter().any(|r| r.0 == kind && r.1 == name),
            "{words}: {rows:?}"
        );
    };
    has("commands", "Settings", "Show tool calls");
    has("split", "Actions", "Split right");
    has("release", "Skills", "release-notes");
    has("alba", "Agents", "Alba");
    has("beluna", "Projects", "beluna");
    // Whatever is typed can be asked.
    let last = look("zzqx why").pop().unwrap();
    assert!(last.1.ends_with(": zzqx why"), "{last:?}");
}
#[test]
fn a_setting_turns_without_closing_search_and_a_choice_opens_inside_it() {
    let mut rt = searching("search", "tool calls");
    let before = rt.state.prefs.tools;
    rt.key(chord(Key::Enter, false));
    settle(&mut rt);
    assert_ne!(rt.state.prefs.tools, before);
    assert!(rt.state.search.open);

    // Esc clears the words, then closes.
    rt.key(chord(Key::Escape, false));
    settle(&mut rt);
    assert!(rt.state.search.open && rt.state.search.query.text.is_empty());
    rt.key(chord(Key::Text("layout".into()), false));
    settle(&mut rt);
    rt.key(chord(Key::Enter, false));
    settle(&mut rt);
    let layouts = listed(&rt);
    assert_eq!(layouts.len(), 4, "{layouts:?}");
    // Backspace with nothing typed goes back out.
    rt.key(chord(Key::Backspace, false));
    settle(&mut rt);
    assert!(rt.state.search.open && listed(&rt).len() != 4);
    rt.key(chord(Key::Escape, false));
    settle(&mut rt);
    assert!(!rt.state.search.open);
}
#[test]
fn tab_keeps_search_to_one_kind_and_the_arrows_go_round() {
    let mut rt = searching("search", "");
    rt.key(chord(Key::Tab, false));
    settle(&mut rt);
    let rows = listed(&rt);
    assert!(
        !rows.is_empty() && rows.iter().all(|r| r.0 == "Threads"),
        "{rows:?}"
    );
    // Up from the first is the last.
    rt.key(chord(Key::Up, false));
    settle(&mut rt);
    rt.key(chord(Key::Down, false));
    settle(&mut rt);
    rt.key(chord(Key::Enter, false));
    settle(&mut rt);
    assert!(!rt.state.search.open);
}
#[test]
fn an_agent_found_opens_to_be_given_a_task_and_a_skill_goes_in_the_message() {
    let mut rt = searching("search", "alba");
    rt.key(chord(Key::Tab, false));
    rt.key(chord(Key::Tab, false));
    settle(&mut rt);
    assert_eq!(listed(&rt)[0].1, "Alba");
    rt.key(chord(Key::Enter, false));
    settle(&mut rt);
    assert_eq!(
        (rt.state.page, rt.state.member.as_str()),
        (Page::Member, "alba")
    );

    let mut rt = searching("search", "release-notes");
    rt.key(chord(Key::Enter, false));
    settle(&mut rt);
    let s = &rt.state;
    let draft = &s.drafts[&(s.run.clone(), s.focus().to_owned())];
    assert_eq!(view::skills::picked(draft), ["release-notes"]);
}

#[test]
fn edited_proposals_are_scoped_and_never_use_generic_approval() {
    let mut s = State::default();
    s.runs = vec![json!({"id":"r","goal":"Build a demo"})];
    s.apply(Event::Approvals("r".into(),vec![json!({
        "approvalId":"prp-1","status":"pending","kind":"profile","requestedBy":{"agentId":"planner"},
        "subject":{"proposal":{"name":"helper","place":"project","project":"local","persona":"Read only",
            "fields":[{"id":"limit","value":"2","editable":true}],
            "values":{"limit":"2","other":"preserved"},"powers":[{"kind":"network","text":"network to any host"}]}}
    })]));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.decide("prp-1", "approve");
    assert!(rx.try_recv().is_err());
    let draft = s.proposals.get_mut("prp-1").unwrap();
    assert_eq!(
        draft.payload(),
        Some(json!({"decision":"approve","place":"project"}))
    );
    draft.fields.insert("limit".into(), TextEdit::new("1"));
    draft.name = TextEdit::new("reader");
    draft.persona = TextEdit::default();
    assert!(rx.try_recv().is_err());
    s.create_profile("prp-1");
    let Command::Post(action, path, data) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(path, "approvals/prp-1/decision");
    assert_eq!(
        data,
        json!({"decision":"approve","place":"project","profile":{"values":{"limit":"1","other":"preserved"},"name":"reader","persona":null}})
    );
    s.apply(Event::Posted(action, Ok(json!({}))));
    assert!(s.proposals.is_empty());
}
#[test]
fn several_questions_are_answered_together_and_nothing_is_called_a_pick() {
    let mut s = State::default();
    s.online = true;
    s.runs = vec![json!({"id":"r","goal":"Example"})];
    project(&mut s, "r", &["a", "b"]);
    let ask = json!({"approvalId":"q","status":"pending","kind":"question","requestedBy":{"agentId":"a"},
        "question":"1. Which fig? 2. What title?","subject":{"options":[],"questions":[
            {"question":"Which fig?","options":[{"label":"Brown Turkey","leads":"Mild."},{"label":"Black Mission"}]},
            {"question":"What title?","options":[]}]}});
    s.apply(Event::Approvals("r".into(), vec![ask.clone()]));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = runtime(s, view);
    assert!(
        rt.find("option-q-0").is_none(),
        "no answer to all of them at once"
    );
    press(&mut rt, "pick-q#0-1");
    press(&mut rt, "send-q");
    assert!(rt.state.replies(&ask).is_none(), "one is still open");
    assert!(!std::iter::from_fn(|| rx.try_recv().ok()).any(|c| matches!(c, Command::Post(..))));
    rt.update(|s, _| {
        s.answers.insert("q#1".into(), TextEdit::new("Figs"));
    });
    rt.frame(0.);
    // What is typed goes before what was picked, and a new pick takes its place.
    rt.update(|s, _| {
        s.answers.insert("q#0".into(), TextEdit::new("Kadota"));
    });
    rt.frame(0.);
    assert_eq!(rt.state.replies(&ask).unwrap(), "1. Kadota 2. Figs");
    press(&mut rt, "pick-q#0-0");
    press(&mut rt, "send-q");
    let data = std::iter::from_fn(|| rx.try_recv().ok()).find_map(|c| match c {
        Command::Post(_, path, data) if path == "approvals/q/decision" => Some(data),
        _ => None,
    });
    assert_eq!(
        data.unwrap(),
        json!({"decision":"answer","answer":"1. Brown Turkey 2. Figs"})
    );
    // Answered: nothing of it is kept.
    rt.state.apply(Event::Approvals("r".into(), vec![]));
    assert!(rt.state.picks.is_empty() && rt.state.answers.is_empty());
}
#[test]
fn a_question_is_answered_with_a_press_or_in_your_own_words() {
    let ask = || {
        let mut s = State::default();
        s.online = true;
        s.runs = vec![json!({"id":"r","goal":"Example"})];
        project(&mut s, "r", &["a", "b"]);
        s.apply(Event::Approvals("r".into(),vec![json!({
            "approvalId":"q","status":"pending","kind":"question","requestedBy":{"agentId":"a"},
            "question":"Which language?","subject":{"options":[{"label":"Rust","recommended":true}],"recommend":"Rust"}
        })]));
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        s.tx = Some(tx);
        (runtime(s, view), rx)
    };
    let sent = |rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>| loop {
        if let Command::Post(action, path, data) = rx.try_recv().unwrap() {
            break (action, path, data);
        }
    };
    let (mut rt, mut rx) = ask();
    // The suggestion is listed once, and the message box stays.
    assert!(rt.find("message-a").is_some());
    assert!(rt.find("option-q-1").is_none());
    press(&mut rt, "option-q-0");
    let (_, path, data) = sent(&mut rx);
    assert_eq!(path, "approvals/q/decision");
    assert_eq!(data, json!({"decision":"answer","answer":"Rust"}));

    let (mut rt, mut rx) = ask();
    let k = ("r".to_owned(), "a".to_owned());
    rt.update(move |s, _| {
        s.drafts.insert(k, TextEdit::new("Neither, use Zig"));
    });
    rt.frame(0.);
    press(&mut rt, "send-message-a");
    let (action, path, data) = sent(&mut rx);
    assert_eq!(path, "approvals/q/decision");
    assert_eq!(data["answer"], "Neither, use Zig");
    let k = ("r".to_owned(), "a".to_owned());
    rt.state
        .apply(Event::Posted(action.clone(), Err("Offline".into())));
    assert_eq!(rt.state.drafts[&k].text, "Neither, use Zig");
    rt.state.apply(Event::Posted(action, Ok(Value::Null)));
    assert!(rt.state.drafts[&k].text.is_empty());
    assert_eq!(rt.state.count(), 0);
}
/// The words on screen, top to bottom, as the thread shows them.
fn said(rt: &Runtime<State>, words: &[&str]) -> Vec<f32> {
    let tree = rt.elements();
    words
        .iter()
        .map(|w| {
            tree.iter()
                .find(|e| e.text.as_deref() == Some(*w) && e.rect[0] > view::SIDEBAR_WIDTH + 20.)
                .unwrap_or_else(|| panic!("{w} isn't shown"))
                .rect[1]
        })
        .collect()
}
#[test]
fn a_thread_reads_in_the_order_it_was_said() {
    let mut s = State::default();
    s.online = true;
    s.prefs.layout = Layout::Left;
    s.runs = vec![json!({"id":"r","goal":"Hi there"})];
    s.open("r".into());
    s.apply(Event::Data(
        Query::Agents("r".into()),
        Ok(json!([
            {"id":"a","title":"planner","profile":"planner","status":"running"},
            {"id":"b","title":"login form","parent":"a","status":"running","createdAt":"05","activity":{"text":"Editing login.ts"}}
        ])),
    ));
    s.apply(Event::Data(
        Query::Thread("r".into(), "a".into(), None),
        Ok(json!({"items":[
            {"id":"1","rev":1,"order":1,"at":"01","kind":"say","text":"Hello!"},
            {"id":"2","rev":1,"order":2,"at":"03","kind":"tool","text":"Read a.ts","tool":{"kind":"read","name":"Read"}},
            {"id":"3","rev":1,"order":3,"at":"04","kind":"say","text":"login form will build it."},
            {"id":"4","rev":1,"order":4,"at":"04","kind":"tool","text":"Run capcomd spawn --profile worker","tool":{"kind":"spawn","name":"Bash"}},
            {"id":"5","rev":1,"order":5,"at":"06","kind":"say","text":"They're on it."}
        ],"cursor":5})),
    ));
    s.apply(Event::Data(
        Query::Messages("r".into(), 0),
        Ok(json!([
            {"seq":1,"from":"operator","to":"a","at":"02","text":"Add a login form"},
            {"seq":2,"from":"operator","to":"b","at":"05","text":"Not for the planner"},
            {"seq":3,"from":"a","to":"a","at":"05","text":"Bookkeeping","internal":true}
        ])),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.prefs.tools = true;
    let mut rt = runtime(s, view);
    let y = said(
        &rt,
        &[
            "Hi there",
            "Hello!",
            "Add a login form",
            "a.ts",
            "login form will build it.",
            "Editing login.ts",
            "They're on it.",
        ],
    );
    assert!(y.is_sorted(), "{y:?}");
    let shown = |rt: &Runtime<State>, w: &str| {
        rt.elements()
            .iter()
            .any(|e| e.text.as_deref().is_some_and(|t| t.contains(w)))
    };
    assert!(!shown(&rt, "capcomd spawn"), "spawning shows as a person");
    assert!(!shown(&rt, "Not for the planner") && !shown(&rt, "Bookkeeping"));

    // A sent message shows at once, and only once when the daemon's copy arrives.
    rt.update(|s, _| {
        s.drafts
            .insert(("r".into(), "a".into()), TextEdit::new("Thanks!"));
    });
    rt.frame(0.);
    press(&mut rt, "send-message-a");
    let action = loop {
        if let Command::Post(action, ..) = rx.try_recv().unwrap() {
            break action;
        }
    };
    rt.update(move |s, _| s.apply(Event::Posted(action, Ok(json!({"seq":4})))));
    rt.frame(1.);
    said(&rt, &["Thanks!"]);
    rt.update(|s, _| {
        s.apply(Event::Data(
            Query::Messages("r".into(), 3),
            Ok(json!([{"seq":4,"from":"operator","to":"a","at":"07","text":"Thanks!"}])),
        ))
    });
    rt.frame(2.);
    assert_eq!(
        rt.state.messages.iter().filter(|m| m["seq"] == 4).count(),
        1
    );

    // A helper is one press away.
    press(&mut rt, "helper-b");
    assert_eq!(rt.state.agent, "b");
}
#[test]
fn reel_sorts_subtrees_and_keeps_orphans() {
    let ordered = panes::tree(vec![
        json!({"id":"child","parent":"a"}),
        json!({"id":"a"}),
        json!({"id":"b","parent":"gone"}),
        json!({"id":"c","parent":"d"}),
        json!({"id":"d","parent":"c"}),
    ]);
    assert_eq!(
        ordered.iter().map(|a| field(a, "id")).collect::<Vec<_>>(),
        ["a", "child", "b", "c", "d"]
    );
}
#[test]
fn media_previews_reject_external_playlists_and_unknown_files() {
    assert!(client::media_stream(b"#EXTM3U\nhttps://example.com/file.mp4", false).is_err());
    assert!(client::media_stream(b"not a movie", false).is_err());
    let stream = client::media_stream(b"RIFF\0\0\0\0WAVE", true).unwrap();
    assert_eq!(stream.mime(), "audio/wav");
    let stream = client::media_stream(b"\0\0\0\x14ftypmp42", false).unwrap();
    assert_eq!(stream.mime(), "video/mp4");
}
#[test]
fn sign_in_stops_polling_when_the_selected_place_is_ready() {
    let mut s = State::default();
    s.login = Some(("fx", "docker"));
    s.apply(Event::Login(Ok(())));
    for (provider, place) in [("claude", "docker"), ("fx", "boxd"), ("fx", "docker")] {
        assert!(s.login_ticks > 0);
        s.apply(Event::Data(
            Query::Info("logins?provider=fx"),
            Ok(json!({"logins":[{"provider":provider,"sandbox":place,"loggedIn":true}]})),
        ));
    }
    assert!(s.login.is_none());
    assert_eq!(s.login_ticks, 0);
}

#[test]
fn sidebar_routes_to_the_right_project_and_exposes_quota() {
    let mut s = State::default();
    s.prefs.layout = Layout::Left;
    s.runs = vec![
        json!({"id":"one","state":"running","goal":"One"}),
        json!({"id":"two","state":"paused","goal":"Two"}),
    ];
    s.apply(Event::Data(
        Query::Agents("two".into()),
        Ok(json!([{"id":"ask","title":"Other","status":"paused","result":{"limit":"quota"}}])),
    ));
    project(&mut s, "one", &["worker"]);
    let mut rt = runtime(s, view);
    assert_eq!(rt.state.count(), 1);
    press(&mut rt, "project-two");
    assert_eq!(rt.state.run, "two");
    assert_eq!(rt.state.agent, "ask");
    press(&mut rt, "team");
    press(&mut rt, "show-quota-two");
    assert_eq!(rt.state.agent, "ask");
    press(&mut rt, "project-one");
    assert_eq!(rt.state.run, "one");
    assert_eq!(rt.state.agent, "worker");
}

#[test]
fn a_project_and_its_planner_are_one_row_and_one_name() {
    for layout in [Layout::Left, Layout::Above] {
        let mut s = State::default();
        s.prefs.finished = true;
        s.prefs.layout = layout;
        s.runs =
            vec![json!({"id":"r","state":"running","goal":"are you there?","title":"mit license"})];
        s.open("r".into());
        let crew = |source: &str, name: &str| {
            json!([
                {"id":"lead","title":name,"titleSource":source,"profile":"planner","status":"running"},
                {"id":"helper","title":"license text","parent":"lead","depth":1,"status":"running"}
            ])
        };
        s.apply(Event::Data(
            Query::Agents("r".into()),
            Ok(crew("derived", "hey")),
        ));
        s.select_agent("lead".into());
        let mut rt = Runtime::new(s, view, (1200., 700.), Env::new(true, 2.));
        rt.frame(0.);
        let shown = |rt: &Runtime<State>, w: &str| {
            rt.elements().iter().any(|e| e.text.as_deref() == Some(w))
        };
        assert!(shown(&rt, "mit license") && !shown(&rt, "hey"));
        assert!(rt.find("side-r-lead").is_none() && rt.find("tab-lead").is_none());
        // Beside a sidebar, a helper is opened from its card.
        let helper = if layout == Layout::Left {
            assert!(rt.find("side-r-helper").is_none() && rt.find("project-r").is_some());
            press(&mut rt, "task-helper");
            "open-task-helper"
        } else {
            "tab-helper"
        };
        press(&mut rt, helper);
        assert_eq!(rt.state.agent, "helper");
        // The project's row, tab and header name all lead back to its conversation.
        press(&mut rt, "project-r");
        assert_eq!(rt.state.agent, "lead");
        if layout == Layout::Left {
            press(&mut rt, helper);
            press(&mut rt, "crumb-project");
            assert_eq!(rt.state.agent, "lead");
        }
        // Renaming the conversation renames the project.
        rt.update(move |s, _| {
            s.apply(Event::Data(
                Query::Agents("r".into()),
                Ok(crew("user", "legal")),
            ))
        });
        rt.frame(2.);
        assert!(shown(&rt, "legal") && !shown(&rt, "mit license"));
    }
}

#[test]
fn a_long_pasted_prompt_scrolls_inside_its_box() {
    let text = "a long pasted prompt that wraps ".repeat(200);
    for layout in [Layout::Left, Layout::Above] {
        let mut s = State::default();
        s.online = true;
        s.prefs.finished = true;
        s.prefs.layout = layout;
        s.goal = TextEdit::new(&text);
        project(&mut s, "one", &["worker"]);
        s.drafts
            .insert(("one".into(), "worker".into()), TextEdit::new(&text));
        let mut rt = runtime(s, view);
        for (field, send) in [("message-worker", "send-message-worker"), ("goal", "start")] {
            if field == "goal" {
                press(&mut rt, "home");
            }
            for _ in 1..=60 {
                rt.frame(1. / 60.);
            }
            // Every wrapped line is laid out, but only the box's share of them shows.
            let tree = rt.elements();
            let rect = |key: &str| {
                tree.iter()
                    .find(|e| e.key.as_deref() == Some(key))
                    .unwrap_or_else(|| panic!("No element {key}"))
            };
            let full = rect(field);
            let view = tree
                .iter()
                .find(|e| {
                    full.path
                        .strip_suffix(field)
                        .and_then(|p| p.strip_suffix('/'))
                        == Some(&e.path)
                })
                .unwrap();
            assert!(full.rect[3] > view.rect[3], "{field} scrolls");
            let (_, y) = rt.find(send).unwrap();
            assert!(y < 660., "{send} stays in the window");
            assert!(view.rect[3] < 330., "{field} is capped");
        }
    }
}

#[test]
fn the_page_pushes_the_sidebar_out_and_the_toggle_stays_put() {
    let mut s = State::default();
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    let mut rt = runtime(s, view);
    let at = |rt: &Runtime<State>, key: &str| {
        rt.elements()
            .iter()
            .find(|e| e.key.as_deref() == Some(key))
            .map(|e| (e.rect, e.opacity))
    };
    let toggle = rt.find("sidebar").unwrap();
    rt.pointer_down(toggle.0, toggle.1);
    rt.pointer_up(toggle.0, toggle.1);
    let (mut seen, mut last) = (0, 0.);
    for _ in 1..=90 {
        rt.frame(1. / 60.);
        assert_eq!(rt.find("sidebar"), Some(toggle));
        if let Some((rect, opacity)) = at(&rt, "rail").filter(|r| r.0[0] > -200.) {
            assert!(
                rect[0] <= last + 0.6,
                "it only moves away: {} after {last}",
                rect[0]
            );
            assert!(opacity > 0.9, "it slides, it doesn't fade");
            assert!((rect[1] - 6.).abs() < 3., "it travels level: {}", rect[1]);
            let pages: Vec<_> = rt
                .elements()
                .iter()
                .filter(|e| e.key.as_deref() == Some("page"))
                .map(|e| e.rect[0])
                .collect();
            assert_eq!(pages.len(), 1, "one page moves; no copy fades in");
            let gap = pages[0] - rect[0] - view::SIDEBAR_WIDTH;
            assert!(
                (-1. ..8.).contains(&gap),
                "the page's edge touches it: {gap}"
            );
            last = rect[0];
            seen += 1;
        }
    }
    assert!(seen > 2 && last < -100., "{seen} frames, last at {last}");
    assert!(at(&rt, "rail").is_none());
}

#[test]
fn full_screen_grows_the_pane_and_pushes_the_rest_out() {
    let mut s = State::default();
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    project(&mut s, "r", &["a"]);
    s.panes.area = (1000., 700.);
    s.panes.window = 1280.;
    s.split(false);
    let mut rt = Runtime::new(s, view, (1280., 800.), Env::new(true, 2.));
    rt.frame(0.);
    let rect = |rt: &Runtime<State>, key: &str| {
        let e = rt.elements();
        let mut found = e.iter().filter(|e| e.key.as_deref() == Some(key));
        let first = found.next().map(|e| (e.rect, e.opacity));
        assert!(found.next().is_none(), "no copy of {key} fades in");
        first
    };
    let zoom = |rt: &mut Runtime<State>| {
        let (x, y) = rt.find("zoom-new-1").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
    };
    let start = rect(&rt, "page").unwrap().0;
    let (mut seen, mut left) = (0, start[0]);
    zoom(&mut rt);
    for _ in 1..=60 {
        rt.frame(1. / 60.);
        let page = rect(&rt, "page").unwrap().0;
        assert!(page[0] <= left + 0.6, "it only grows");
        left = page[0];
        if let Some((rail, opacity)) = rect(&rt, "rail").filter(|r| r.0[0] > -200.) {
            let gap = page[0] - rail[0] - view::SIDEBAR_WIDTH;
            assert!((-3. ..9.).contains(&gap), "the pane pushes it: {gap}");
            assert!(opacity > 0.9 && rail[1].abs() < 8., "{opacity} {rail:?}");
            seen += 1
        }
    }
    assert!(
        seen > 2 && rect(&rt, "rail").is_none(),
        "{seen} {:?}",
        rect(&rt, "rail")
    );
    assert_eq!(rect(&rt, "page").unwrap().0, [0., 0., 1280., 800.]);
    assert!(rt.find("pane-a").is_none());
    // And back the way it went, the sidebar from its own side.
    rt.frame(2.);
    zoom(&mut rt);
    for _ in 1..=60 {
        rt.frame(1. / 60.);
        let rail = rect(&rt, "rail").unwrap().0;
        assert!(rect(&rt, "content").is_some());
        assert!(rail[1].abs() < 8., "it travels level: {rail:?}");
    }
    assert_eq!(rect(&rt, "page").unwrap().0, start);
    assert!(rt.find("pane-a").is_some());
}

#[test]
fn a_fixed_sidebar_carries_every_destination_and_the_page_fits_beside_it() {
    let mut s = State::default();
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    project(&mut s, "one", &["worker"]);
    s.online = true;
    s.drafts
        .insert(("one".into(), "worker".into()), TextEdit::new("Hello"));
    let mut rt = runtime(s, view);
    // The message box stays inside the window, below the header that names the project.
    let (_, y) = rt.find("send-message-worker").unwrap();
    assert!(y < 654., "the message box is at {y}");
    for (key, page) in [
        ("team", Page::Team),
        ("history", Page::History),
        ("home", Page::Home),
    ] {
        press(&mut rt, key);
        assert_eq!(rt.state.page, page, "{key}");
    }
    let (x, y) = rt.find("goal").unwrap();
    assert!(
        x > view::SIDEBAR_WIDTH && y > 330.,
        "the goal sits at the bottom"
    );
    // Hidden until hover, the sidebar gives its destinations back to the toolbar.
    let mut s = State::default();
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    s.prefs.hide_sidebar = true;
    s.side_hover = true;
    let mut rt = runtime(s, view);
    press(&mut rt, "team");
    assert_eq!(rt.state.page, Page::Team);
}

#[test]
fn message_options_are_draft_local_and_survive_a_rejected_send() {
    let mut s = State::default();
    project(&mut s, "r", &["a"]);
    s.online = true;
    s.agents[0]["provider"] = json!("claude");
    s.options = json!({"drivers":[{"provider":"claude","models":[{"id":"small","label":"Small"}],"efforts":["low"]}]});
    let k = ("r".to_owned(), "a".to_owned());
    let mut d = TextEdit::new("Please check this /rev now");
    d.replace_with_pill(18..22, "review", "review");
    let shown = d.text.clone();
    s.drafts.insert(k.clone(), d);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = runtime(s, view);
    press(&mut rt, "agent-model-a");
    press(&mut rt, "effort-low");
    press(&mut rt, "model-claude-small");
    assert!(rt.state.prefs.model.is_empty());
    press(&mut rt, "send-message-a");
    let (action, data) = loop {
        if let Command::Post(action, path, data) = rx.try_recv().unwrap() {
            assert_eq!(path, "runs/r/agents/a/messages");
            break (action, data);
        }
    };
    assert_eq!(
        data,
        json!({"body":"Please check this /review now","skills":["review"],"model":"small","effort":"low"})
    );
    rt.state
        .apply(Event::Posted(action.clone(), Err("Try again".into())));
    // Refused: the words and the chip are still there.
    assert_eq!(rt.state.drafts[&k].text, shown);
    assert_eq!(rt.state.drafts[&k].pills().count(), 1);
    rt.state.apply(Event::Posted(action, Ok(Value::Null)));
    assert!(!rt.state.message_options.contains_key(&k));
    assert!(rt.state.drafts[&k].text.is_empty());
}

#[test]
fn sign_in_goes_to_the_place_it_is_pressed_for() {
    for place in ["docker", "boxd"] {
        let mut s = State::default();
        s.section = section::ACCOUNTS;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        s.tx = Some(tx);
        let mut rt = runtime(s, view::settings_window);
        press(&mut rt, &format!("login-claude-{place}"));
        assert!(matches!(rx.try_recv(),Ok(Command::Login("claude",p)) if p==place));
    }
}

#[test]
#[cfg(target_os = "macos")]
fn rune_probes_a_silent_in_memory_wav() {
    // 100 ms of mono signed 16-bit PCM at 8 kHz.
    let mut wav=b"RIFF\x64\x06\x00\x00WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x40\x06\0\0".to_vec();
    wav.resize(1644, 0);
    let stream = client::media_stream(&wav, true).unwrap();
    let info = rune::media::probe_media(rune::MediaSource::Stream(stream)).unwrap();
    assert!(info.has_sound);
    assert!((info.duration.unwrap() - 0.1).abs() < 0.01);
}

#[test]
fn hover_reentry_cancels_pending_dismissal() {
    let mut s = State::default();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.navigation_hover(true, true);
    s.navigation_hover(true, false);
    let Command::HideNavigation(side, stamp) = rx.try_recv().unwrap() else {
        panic!()
    };
    s.navigation_hover(true, true);
    s.apply(Event::HideNavigation(side, stamp));
    assert!(s.side_hover);
    s.navigation_hover(true, false);
    let Command::HideNavigation(side, stamp) = rx.try_recv().unwrap() else {
        panic!()
    };
    s.apply(Event::HideNavigation(side, stamp));
    assert!(!s.side_hover);
}

#[test]
fn planner_popover_keeps_focus_and_remembers_effort_per_provider() {
    let mut s = State::default();
    s.goal = TextEdit::new("Draft");
    s.options = json!({"drivers":[
        {"provider":"claude","label":"Claude Code","default":true,"models":[{"id":"opus","name":"Opus"},{"id":"sonnet","name":"Sonnet"}],"efforts":["low","high"]},
        {"provider":"codex","label":"Codex","models":[{"id":"gpt","name":"GPT"}],"effort":"medium","efforts":["minimal","low","medium","high"],"sandboxes":{"boxd":{"available":false,"reason":"Unavailable"}}}
    ]});
    let mut rt = runtime(s, view);
    let key = |rt: &mut Runtime<State>, key| {
        rt.key(KeyEvent {
            key,
            mods: Mods::default(),
        });
        rt.frame(1.);
    };
    press(&mut rt, "planner");
    assert!(rt.state.page == Page::Home);
    key(&mut rt, Key::Right);
    key(&mut rt, Key::Down);
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.planner_params(), ("claude", "sonnet", "low"));
    // The caret is in the search: words narrow the list, by model or agent, and Return takes the best.
    press(&mut rt, "planner");
    key(&mut rt, Key::Text("codex".into()));
    assert!(rt.find("model-codex-gpt").is_some() && rt.find("model-claude-opus").is_none());
    key(&mut rt, Key::Enter);
    assert!(rt.state.model_menu.is_none());
    assert_eq!(rt.state.planner_params(), ("codex", "gpt", ""));
    // Nothing matches: Return changes nothing. The arrows edit the words, not the level.
    press(&mut rt, "planner");
    key(&mut rt, Key::Text("zzz".into()));
    key(&mut rt, Key::Right);
    key(&mut rt, Key::Enter);
    assert!(rt.state.model_menu.is_some());
    assert_eq!(rt.state.planner_params(), ("codex", "gpt", ""));
    key(&mut rt, Key::Escape);
    press(&mut rt, "planner");
    assert!(rt.find("effort-").is_none());
    press(&mut rt, "effort-high");
    key(&mut rt, Key::Escape);
    assert!(rt.state.model_menu.is_none());
    assert_eq!(rt.state.planner_params(), ("codex", "gpt", "high"));
    press(&mut rt, "planner");
    press(&mut rt, "model-claude-opus");
    assert_eq!(rt.state.planner_params(), ("claude", "opus", "low"));
    rt.state.prefs.sandbox = "boxd".into();
    press(&mut rt, "planner");
    press(&mut rt, "model-codex-gpt");
    assert_eq!(rt.state.planner_params(), ("claude", "opus", "low"));
    assert!(rt.state.model_menu.is_some());
    press(&mut rt, "history");
    assert!(rt.state.model_menu.is_none());
    assert!(rt.state.page == Page::Home);
    assert_eq!(rt.state.goal.text, "Draft");
}

#[test]
fn a_run_that_cannot_start_says_why_and_gives_the_goal_back() {
    let run = json!({"id":"r9","goal":"Hi","state":"starting"});
    let mut s = State::default();
    s.runs = vec![run.clone()];
    s.created = Some(run);
    s.online = true;
    s.open("r9".into());
    let mut rt = runtime(s, view);
    assert!(rt.find("retry").is_none());
    // The daemon lists it as failed: the wait ends with its reason.
    rt.state.apply(Event::Data(
        Query::Runs,
        Ok(json!([{"id":"r9","goal":"Hi","state":"failed","reason":"could not create feat/hi"}])),
    ));
    rt.frame(1.);
    assert_eq!(stopped(&rt.state.runs[0]), Some("could not create feat/hi"));
    assert!(rt.find("start-error").is_some());
    press(&mut rt, "retry");
    assert_eq!(rt.state.page, Page::Home);
    assert_eq!(rt.state.goal.text, "Hi");
}
#[test]
fn a_setup_that_fails_after_the_planner_started_still_says_why() {
    let mut s = State::default();
    let scene = crate::scenes::ALL
        .iter()
        .find(|x| x.0 == "run-refused")
        .unwrap();
    scene.1(&mut s);
    let mut rt = runtime(s, view);
    assert!(rt.find("start-error").is_some());
    press(&mut rt, "retry");
    assert_eq!(rt.state.page, Page::Home);
    assert_eq!(rt.state.goal.text, "Hi");
}
#[test]
fn a_run_the_daemon_never_lists_stops_waiting() {
    let run = json!({"id":"r9","goal":"Hi","state":"starting"});
    let mut s = State::default();
    s.created = Some(run);
    s.created_at = Some(std::time::Instant::now());
    s.online = true;
    s.apply(Event::Data(Query::Runs, Ok(json!([]))));
    assert!(stopped(&s.runs[0]).is_none());
    s.created_at = std::time::Instant::now().checked_sub(std::time::Duration::from_secs(200));
    s.apply(Event::Data(Query::Runs, Ok(json!([]))));
    assert!(stopped(&s.runs[0]).is_some());
}
fn call(n: u64, status: &str, text: &str) -> Value {
    json!({"id":format!("t{n}"),"agentId":"a","rev":n,"order":n,"at":"02","kind":"tool","status":status,"text":text,
        "tool":{"name":"Bash","kind":"run","summary":text,"isError":false}})
}
fn enter(rt: &mut Runtime<State>) {
    rt.key(KeyEvent {
        key: Key::Enter,
        mods: Default::default(),
    });
}
fn shows(rt: &Runtime<State>, words: &str) -> bool {
    rt.elements()
        .iter()
        .any(|e| e.text.as_deref() == Some(words))
}
fn feed(rt: &mut Runtime<State>, item: Value) {
    rt.update(move |s, tx| {
        s.apply(Event::Item("r".into(), item));
        tx.instant()
    });
    for _ in 1..=30 {
        rt.frame(1. / 60.);
    }
}
#[test]
fn finished_calls_in_a_row_fold_into_one_line() {
    let mut s = long_thread(0);
    s.prefs.tools = true;
    s.agents[0]["activity"] = json!({"kind":"setup","text":"Preparing the workspace"});
    let mut rt = runtime(s, view);
    // Getting ready is not the reader's business.
    assert!(shows(&rt, "Thinking") && !shows(&rt, "Preparing the workspace"));
    feed(&mut rt, call(1, "done", "Run bun test"));
    // One call is its own row, without the verb its name says.
    assert!(shows(&rt, "Bash") && shows(&rt, "bun test") && shows(&rt, "Thinking"));
    // A running call joins the row at once, and the last line says what it is.
    feed(&mut rt, call(3, "open", "Run bun lint"));
    assert!(shows(&rt, "Used 2 tools") && shows(&rt, "Running bun lint"));
    assert!(!shows(&rt, "Thinking"));
    // A closed thought with nothing in it splits nothing.
    feed(
        &mut rt,
        json!({"id":"th","agentId":"a","rev":1,"order":2,"at":"02","kind":"thinking","status":"done","text":" "}),
    );
    let mut failed = call(3, "done", "Run bun lint");
    failed["rev"] = json!(4);
    failed["tool"]["isError"] = json!(true);
    feed(&mut rt, failed);
    assert!(shows(&rt, "Used 2 tools") && shows(&rt, "1 failed") && !shows(&rt, "bun test"));
    press(&mut rt, "tools-a-t1");
    assert!(shows(&rt, "bun test") && shows(&rt, "Failed"));
    // An edit keeps its own card.
    let mut edit = call(5, "done", "Edit a.ts");
    edit["tool"]["diff"] =
        json!({"path":"src/a.ts","added":1,"removed":0,"lines":[{"op":"+","text":"let a = 1"}]});
    feed(&mut rt, edit);
    assert!(shows(&rt, "Used 2 tools") && shows(&rt, "src/a.ts") && shows(&rt, "let a = 1"));
}
#[test]
fn a_message_being_written_grows_in_place() {
    let mut rt = runtime(long_thread(12), view);
    let row = |rt: &Runtime<State>| {
        rt.elements()
            .into_iter()
            .filter(|e| e.key.as_deref() == Some("item-a-live"))
            .map(|e| e.rect)
            .collect::<Vec<_>>()
    };
    let before = |rt: &Runtime<State>| shows(rt, "Thinking");
    assert!(before(&rt), "the agent is at work");
    let mut heights = Vec::new();
    let mut text = String::from("These are the first words of it. ");
    let mut clock = 0.;
    for rev in 1..=20 {
        text.push_str("some more words for this reply ");
        let e = writing(rev, 20, &text, "open");
        rt.update(move |s, tx| {
            s.apply(e);
            tx.instant()
        });
        for _ in 0..40 {
            clock += 1. / 60.;
            rt.update(move |s, tx| {
                pace::tick(s, clock, tx);
            });
            rt.frame(1. / 60.);
        }
        let at = row(&rt);
        assert_eq!(at.len(), 1, "one row, under one key");
        heights.push(at[0][3]);
        assert!(shows(&rt, &text) && !before(&rt), "no second live line");
    }
    assert!(heights.is_sorted() && heights[0] < heights[19]);
    // The last line lands softly.
    for _ in 0..60 {
        rt.frame(1. / 60.);
    }
    let settled = row(&rt)[0][3];
    let end = rt.state.items["a"].len();
    let e = writing(21, 20, &text, "done");
    rt.update(move |s, tx| {
        s.apply(e);
        tx.instant()
    });
    rt.frame(2.);
    assert_eq!(row(&rt)[0][3], settled, "finishing moves nothing");
    assert_eq!(rt.state.items["a"].len(), end);
}
#[test]
fn what_an_agent_that_stopped_left_open_reads_as_finished() {
    let mut s = long_thread(0);
    s.prefs.tools = true;
    s.agents[0]["status"] = json!("done");
    let mut rt = runtime(s, view);
    feed(&mut rt, call(1, "open", "Run bun test"));
    feed(&mut rt, call(2, "open", "Run bun lint"));
    feed(
        &mut rt,
        json!({"id":"th","agentId":"a","rev":1,"order":3,"at":"02","kind":"thinking","status":"open","text":""}),
    );
    assert!(shows(&rt, "Used 2 tools") && !shows(&rt, "Thinking"));
    rt.update(|s, _| s.agents[0]["status"] = json!("running"));
    rt.frame(1.);
    assert!(shows(&rt, "Used 2 tools") && rt.find("shimmer").is_some());
}
#[test]
fn the_view_follows_a_reply_only_from_the_bottom() {
    let mut rt = runtime(long_thread(60), view);
    let bottom = |rt: &Runtime<State>| {
        let at = rt.elements();
        let live = at.iter().find(|e| e.key.as_deref() == Some("item-a-live"));
        live.map(|e| e.rect[1] + e.rect[3])
    };
    let grow = |rt: &mut Runtime<State>, rev: u64| {
        let e = writing(
            rev,
            99,
            &"many more words ".repeat(rev as usize * 20),
            "open",
        );
        rt.update(move |s, tx| {
            s.apply(e);
            tx.instant()
        });
        for _ in 1..=30 {
            rt.frame(1. / 60.);
        }
    };
    grow(&mut rt, 1);
    let first = bottom(&rt).unwrap();
    grow(&mut rt, 2);
    assert!((bottom(&rt).unwrap() - first).abs() < 1., "pinned");
    let top = |rt: &Runtime<State>| {
        rt.elements()
            .iter()
            .find(|e| e.key.as_deref() == Some("item-a-live"))
            .map(|e| e.rect[1])
    };
    let pinned = top(&rt);
    // Whichever sign scrolls up, the content has to move for the check below to mean anything.
    rt.wheel(600., 300., -200.);
    for _ in 1..=60 {
        rt.frame(1. / 60.);
    }
    if top(&rt) == pinned {
        rt.wheel(600., 300., 200.);
        for _ in 1..=60 {
            rt.frame(1. / 60.);
        }
    }
    assert!(top(&rt).is_some_and(|y| y > pinned.unwrap()), "scrolled up");
    let left = top(&rt);
    grow(&mut rt, 3);
    assert_eq!(top(&rt), left, "a reader further up stays put");
}
/// A long thread: prose, thoughts, tool calls and edits, all finished.
fn long_thread(n: u64) -> State {
    let mut s = State::default();
    s.online = true;
    s.prefs.follow = true;
    s.prefs.layout = Layout::Left;
    s.runs = vec![json!({"id":"r","goal":"Hi there","state":"running"})];
    s.open("r".into());
    s.agents = vec![
        json!({"id":"a","title":"planner","profile":"planner","status":"running","provider":"claude"}),
    ];
    s.select_agent("a".into());
    let items: Vec<Value> = (1..=n)
            .map(|i| match i % 6 {
                0 | 3 => {
                    let t = format!("Step {i}: the summary column reads the totals from the cart, so I moved the coupon rules next to them and kept the old names. ").repeat(3);
                    json!({"id":format!("i{i}"),"rev":1,"order":i,"at":"01","kind":"say","text":t,"blocks":[
                        {"t":"paragraph","children":[{"t":"text","text":t}]},
                        {"t":"list","ordered":false,"items":[{"checked":null,"blocks":[{"t":"paragraph","children":[{"t":"code","text":"src/cart.ts"},{"t":"text","text":" has the rules"}]}]}]}]})
                }
                _ => json!({"id":format!("i{i}"),"rev":1,"order":i,"at":"01","status":"done","durationMs":400,"kind":"tool","text":format!("Read src/{i}.ts"),"tool":{"kind":"read","name":"Read","summary":format!("Read src/{i}.ts")}}),
            })
            .collect();
    s.apply(Event::Data(
        Query::Thread("r".into(), "a".into(), None),
        Ok(json!({"items":items,"cursor":1})),
    ));
    s
}
fn writing(rev: u64, order: u64, text: &str, status: &str) -> Event {
    Event::Item(
        "r".into(),
        json!({"id":"live","agentId":"a","rev":rev,"order":order,"at":"02","kind":"say","status":status,"text":text,
            "blocks":[{"t":"paragraph","children":[{"t":"text","text":text}]}]}),
    )
}
/// `cargo test --release -- --ignored --nocapture streaming_frame_cost`
#[test]
#[ignore = "a measurement"]
fn streaming_frame_cost() {
    for n in [30, 300, 1200] {
        let mut rt = Runtime::new(long_thread(n), view, (1280., 800.), Env::new(false, 2.));
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        let mut text = String::new();
        let mut times = Vec::new();
        for i in 1..=120u64 {
            text.push_str("and then another word ");
            let e = writing(i, n + 1, &text, "open");
            let start = std::time::Instant::now();
            rt.update(move |s, tx| {
                s.apply(e);
                tx.instant()
            });
            rt.frame(1. + i as f64 / 20.);
            times.push(start.elapsed().as_secs_f64() * 1e3);
        }
        times.sort_by(f64::total_cmp);
        println!(
            "{n} items: p50 {:.2} ms, p95 {:.2} ms",
            times[60], times[114]
        );
    }
}

#[test]
fn threads_sit_under_their_folder_and_the_header_names_it() {
    let mut s = State::default();
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    let run = |id: &str, repo: &str, state: &str| json!({"id":id,"title":format!("thread {id}"),"state":state,"repo":repo});
    let (moon, atlas) = ("https://github.com/acme/moonpool.git", "/code/atlas.git");
    s.runs = (0..7)
        .map(|i| run(&format!("m{i}"), moon, "idle"))
        .collect();
    s.runs.push(run("a0", atlas, "running"));
    s.known = json!({"projects":[{"path":"/dev/moonpool"},{"path":"/code/atlas"}]});
    let mut rt = Runtime::new(s, view, (1200., 900.), Env::new(true, 2.));
    rt.frame(0.);
    // One row per folder. The one at work is open, the quiet one is not.
    let (m, a) = (format!("folder-{moon}"), format!("folder-{atlas}"));
    assert!(rt.find(&m).is_some() && rt.find(&a).is_some());
    assert!(rt.find("project-a0").is_some() && rt.find("project-m0").is_none());
    press(&mut rt, &m);
    assert!(rt.find("project-m4").is_some() && rt.find("project-m5").is_none());
    press(&mut rt, &format!("folder-more-{moon}"));
    assert!(rt.find("project-m6").is_some());
    press(&mut rt, "project-m6");
    // The row and the header (moonpool / thread m6).
    let named = rt
        .elements()
        .iter()
        .filter(|e| e.text.as_deref() == Some("moonpool"))
        .count();
    assert_eq!(named, 2);
    // + on a folder starts there, in its local copy.
    press(&mut rt, &format!("folder-new-{moon}"));
    assert_eq!(
        (rt.state.page, rt.state.prefs.repo.as_str()),
        (Page::Home, "/dev/moonpool")
    );
    // Its local copy may have another name: still one folder.
    rt.state.prefs.repo = "/dev/moon-copy".into();
    rt.state.branches = json!({"github":"acme/moonpool"});
    assert_eq!(rt.state.folder(), "moonpool");
    // A folder capcomd has no single local copy of is picked by hand.
    rt.state.start_in("elsewhere");
    assert_eq!(rt.state.page, Page::Folder);
}

#[test]
fn a_folder_looks_the_same_from_its_path_and_its_remote() {
    use crate::view::{folder_look, folder_name};
    for repo in [
        "https://github.com/acme/moonpool.git",
        "git@github.com:acme/moonpool.git",
        "/Users/me/moonpool",
        "/Users/me/moonpool/",
    ] {
        assert_eq!(folder_name(repo), "moonpool");
    }
    let looks: std::collections::HashSet<_> = [
        "moonpool", "capcomd", "hello", "beluna", "perfloop", "atlas",
    ]
    .map(folder_look)
    .into();
    assert!(looks.len() >= 5);
}

#[test]
fn the_base_branch_is_found_by_typing_and_chosen_with_return_or_a_press() {
    let mut s = State::default();
    s.prefs.finished = true;
    s.online = true;
    s.prefs.repo = "/dev/atlas".into();
    s.branches = json!({"suggestedBase":"main","defaultBranch":"main",
        "branches":["ci/release","docs/readme","feat/login","feat/logout","main"]});
    let mut rt = Runtime::new(s, view, (1200., 800.), Env::new(true, 2.));
    rt.frame(0.);
    let key = |rt: &mut Runtime<State>, key: Key| {
        rt.key(KeyEvent {
            key,
            mods: Default::default(),
        });
        rt.frame(0.);
    };
    press(&mut rt, "branch");
    assert!(rt.find("branch-menu").is_some() && rt.find("branch-4").is_some());
    // The chosen branch is first; the field has the keyboard, so typing narrows the list at once.
    key(&mut rt, Key::Text("logo".into()));
    assert!(rt.find("branch-0").is_some() && rt.find("branch-1").is_none());
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.base, "feat/logout");
    assert!(rt.state.branch_menu.is_none() && rt.state.page == Page::Home);
    press(&mut rt, "branch");
    key(&mut rt, Key::Down);
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.base, "main");
    press(&mut rt, "branch");
    press(&mut rt, "branch-1");
    assert_eq!(rt.state.base, "ci/release");
    // Nothing matches: Return changes nothing. Escape closes only the list.
    press(&mut rt, "branch");
    key(&mut rt, Key::Text("zzz".into()));
    key(&mut rt, Key::Enter);
    assert!(rt.state.branch_menu.is_some());
    key(&mut rt, Key::Escape);
    assert!(rt.state.branch_menu.is_none());
    assert_eq!(
        (rt.state.page, rt.state.base.as_str()),
        (Page::Home, "ci/release")
    );
}

#[test]
fn a_thread_can_be_handed_to_another_agent_with_the_next_message() {
    let mut s = State::default();
    project(&mut s, "r", &["a"]);
    s.online = true;
    s.agents[0]["provider"] = json!("claude");
    s.agents[0]["model"] = json!("opus");
    s.options = json!({"drivers":[
        {"provider":"claude","label":"Claude Code","models":[{"id":"opus","name":"Opus"}],"efforts":["low","high"]},
        {"provider":"codex","label":"Codex","models":[{"id":"gpt","name":"GPT"}],"efforts":["low"],"available":true},
        {"provider":"fx","label":"fx","models":[],"efforts":[],"available":false,"reason":"Not logged in to fx on this Mac"}]});
    let k = ("r".to_owned(), "a".to_owned());
    s.drafts.insert(k.clone(), TextEdit::new("your turn"));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = runtime(s, view);
    press(&mut rt, "agent-model-a");
    press(&mut rt, "effort-high");
    press(&mut rt, "model-codex-gpt");
    // Claude's effort isn't Codex's; one that isn't logged in can't be picked.
    let options = rt.state.message_options[&k].clone();
    assert_eq!(options.provider.as_deref(), Some("codex"));
    assert_eq!(
        (options.model.as_deref(), options.effort),
        (Some("gpt"), None)
    );
    press(&mut rt, "send-message-a");
    let data = loop {
        if let Command::Post(_, path, data) = rx.try_recv().unwrap() {
            assert_eq!(path, "runs/r/agents/a/messages");
            break data;
        }
    };
    assert_eq!(
        data,
        json!({"body":"your turn","provider":"codex","model":"gpt"})
    );
    // Picking its own agent again takes the switch back.
    press(&mut rt, "agent-model-a");
    press(&mut rt, "model-claude-opus");
    assert_eq!(rt.state.message_options[&k], MessageOptions::default());
}
#[test]
fn a_level_shows_only_on_the_model_button_and_stays_after_sending() {
    let mut s = State::default();
    project(&mut s, "r", &["a"]);
    s.online = true;
    let agent = |effort: &str| json!({"id":"a","title":"a","status":"running","provider":"claude","model":"opus","effort":effort});
    s.apply(Event::Data(
        Query::Agents("r".into()),
        Ok(json!([agent("low")])),
    ));
    s.options = json!({"drivers":[{"provider":"claude","label":"Claude Code","models":[{"id":"opus","name":"Opus"}],"efforts":["low","high"]}]});
    let k = ("r".to_owned(), "a".to_owned());
    s.drafts.insert(k.clone(), TextEdit::new("go on"));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = runtime(s, view);
    let button = |rt: &Runtime<State>| {
        let e = rt.elements();
        let e = e.iter().find(|e| e.key.as_deref() == Some("agent-model-a"));
        e.and_then(|e| e.label.clone()).unwrap()
    };
    let top = rt.find("message-a").unwrap();
    press(&mut rt, "agent-model-a");
    press(&mut rt, "effort-high");
    rt.key(KeyEvent {
        key: Key::Escape,
        mods: Mods::default(),
    });
    rt.frame(1.);
    // Nothing appears or moves; the button says it.
    assert_eq!(rt.find("message-a").unwrap(), top);
    assert!(button(&rt).ends_with("High effort"));
    // Its own level again is nothing to ask for.
    press(&mut rt, "agent-model-a");
    press(&mut rt, "effort-low");
    assert_eq!(rt.state.message_options[&k], MessageOptions::default());
    press(&mut rt, "effort-high");
    rt.key(KeyEvent {
        key: Key::Escape,
        mods: Mods::default(),
    });
    rt.frame(2.);
    press(&mut rt, "send-message-a");
    let (action, body) = posted(&mut rx).unwrap();
    assert_eq!(body, json!({"body":"go on","effort":"high"}));
    // An agent at work says so only once its turn ends: the choice stays on the button meanwhile.
    rt.update(move |s, _| {
        s.apply(Event::Posted(action, Ok(json!({"seq":1}))));
        s.apply(Event::Data(
            Query::Agents("r".into()),
            Ok(json!([agent("low")])),
        ));
    });
    rt.frame(3.);
    assert!(button(&rt).ends_with("High effort"));
    assert!(!rt.state.chosen.is_empty());
    rt.update(move |s, _| {
        s.apply(Event::Data(
            Query::Agents("r".into()),
            Ok(json!([agent("high")])),
        ));
    });
    assert!(rt.state.chosen.is_empty());
}

#[test]
fn one_press_turns_the_place_between_local_and_cloud() {
    let mut s = State::default();
    s.prefs.sandbox = "host".into();
    s.options = json!({"sandboxes":[{"name":"host","available":true},{"name":"docker","available":true},{"name":"boxd","available":true}]});
    let mut rt = runtime(s, view);
    let right_click = |rt: &mut Runtime<State>| {
        let (x, y) = rt.find("place").unwrap();
        rt.secondary_down(x, y);
        rt.secondary_up(x, y);
        rt.frame(1.);
    };
    let at = rt.find("place").unwrap();
    press(&mut rt, "place");
    assert_eq!(rt.state.prefs.sandbox, "boxd");
    assert!(rt.find("place-boxd").is_some());
    // The names differ in length; what is beside the switch doesn't move.
    assert_eq!(rt.find("place").unwrap(), at);
    press(&mut rt, "place");
    assert_eq!(rt.state.prefs.sandbox, "host");
    // The kind of Local is on right-click, and Local comes back as it was.
    right_click(&mut rt);
    press(&mut rt, "docker");
    assert!(!rt.state.local_menu && rt.state.prefs.sandbox == "docker");
    press(&mut rt, "place");
    press(&mut rt, "place");
    assert_eq!(rt.state.prefs.sandbox, "docker");
    // A container that can't run gives way to this Mac.
    rt.update(|s, _| {
        s.options["sandboxes"][1] =
            json!({"name":"docker","available":false,"reason":"Docker isn't running"})
    });
    press(&mut rt, "place");
    assert_eq!(rt.state.prefs.sandbox, "host");
    // Its menu says why, and doesn't choose it.
    right_click(&mut rt);
    let e = rt.elements();
    assert!(
        e.iter()
            .any(|e| e.text.as_deref() == Some("Docker isn't running"))
    );
    press(&mut rt, "docker");
    assert_eq!(rt.state.prefs.sandbox, "host");
    press(&mut rt, "host");
    assert!(!rt.state.local_menu);
    // An Apple project works on this Mac itself: there is no kind to pick.
    rt.update(|s, _| {
        s.prefs.repo = "/code/app".into();
        s.known = json!({"projects":[{"path":"/code/app","apple":true}]})
    });
    rt.frame(2.);
    assert!(rt.find("place-apple").is_some());
    right_click(&mut rt);
    assert!(!rt.state.local_menu);
}

#[test]
fn the_goal_box_shows_a_new_branch_only_when_somebody_named_it() {
    let mut s = State::default();
    s.prefs.repo = "/code/atlas".into();
    s.branches = json!({"suggestedBase":"main","branches":["main"]});
    let mut rt = runtime(s, view);
    let shown = |rt: &Runtime<State>, text: &str| {
        rt.elements()
            .iter()
            .any(|e| e.text.as_deref() == Some(text))
    };
    assert!(shown(&rt, "main") && !shown(&rt, "named when you start"));
    press(&mut rt, "branch");
    assert!(shown(&rt, "named when you start"));
    press(&mut rt, "goal-branch");
    assert_eq!(rt.state.page, Page::Branch);
    rt.update(|s, _| {
        s.branch = TextEdit::new("feat/mine");
        s.back()
    });
    rt.frame(2.);
    assert!(rt.state.branch_menu.is_none() && shown(&rt, "feat/mine"));
    // Its button goes back to a new one.
    press(&mut rt, "repo");
    enter(&mut rt);
    rt.frame(1.);
    assert!(rt.state.prefs.repo.is_empty() && rt.state.page == Page::Home);
}
/// Faces at work change a few times a second, and the window sleeps in between: it would keep the
/// Mac busy for as long as an agent works otherwise.
#[test]
fn moving_faces_let_the_window_sleep() {
    let mut s = State::default();
    let scene = crate::scenes::ALL.iter().find(|s| s.0 == "moods").unwrap();
    (scene.1)(&mut s);
    // One helper at work beside its planner.
    s.agents.retain(|a| matches!(field(a, "id"), "a1" | "m3"));
    // Its planner waits for you: light passes only over the words of an agent you see working.
    s.agents[0]["status"] = json!("done");
    let mut rt = Runtime::new(s, view, (1280., 900.), Env::new(true, 2.));
    for _ in 0..120 {
        rt.frame(1. / 60.);
    }
    let awake = (0..600).filter(|_| rt.frame(1. / 60.)).count();
    eprintln!("{awake} of 600 frames");
    assert!(awake < 200, "{awake} of 600 frames");
}

#[test]
fn light_over_words_rests_between_passes() {
    let mut s = State::default();
    let scene = crate::scenes::ALL
        .iter()
        .find(|s| s.0 == "thread-thinking")
        .unwrap();
    (scene.1)(&mut s);
    let mut rt = Runtime::new(s, view, (1280., 900.), Env::new(true, 2.));
    for _ in 0..120 {
        rt.frame(1. / 60.);
    }
    let awake = (0..600).filter(|_| rt.frame(1. / 60.)).count();
    eprintln!("light: {awake} of 600 frames");
    assert!(awake < 400, "{awake} of 600 frames");
}

/// Plays news of a run through the window at 60 frames a second. Returns the longest way anything
/// in the thread moved in one frame, and where everything was in each frame.
type Places = std::collections::HashMap<String, [f32; 2]>;
fn play(mut news: std::collections::VecDeque<(f64, Event)>, seconds: usize) -> (f32, Vec<Places>) {
    let (_, first) = news.pop_front().unwrap();
    let mut s = State::default();
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    s.online = true;
    s.apply(first);
    let run = field(&s.runs[0], "id").to_owned();
    s.open(run);
    let mut rt = Runtime::new(s, view, (1000., 700.), Env::new(true, 2.));
    rt.frame(0.);
    let mut last = Places::new();
    let (mut worst, mut slowest) = (0f32, 0f64);
    let mut frames = vec![];
    for i in 0..60 * seconds {
        let now = i as f64 / 60.;
        while news.front().is_some_and(|(t, _)| *t <= now) {
            let (_, e) = news.pop_front().unwrap();
            rt.update(|s, tx| hear(s, e, tx));
        }
        rt.update(|s, tx| {
            pace::tick(s, now, tx);
        });
        let start = std::time::Instant::now();
        rt.frame(1. / 60.);
        slowest = slowest.max(start.elapsed().as_secs_f64() * 1000.);
        let mut here = Places::new();
        for e in rt.elements() {
            let Some(k) = e.key.as_deref() else { continue };
            if k.starts_with("item-") || k.starts_with("row-") || k.starts_with("live-") {
                // The status line is one thing, whoever draws it.
                let k = if k.starts_with("live-") { "live" } else { k };
                here.insert(k.to_owned(), [e.rect[1], e.rect[1] + e.rect[3]]);
            }
        }
        for (k, y) in &here {
            let moved = last.get(k).map_or(0., |was| (y[0] - was[0]).abs());
            if moved > 12. {
                println!("{now:.2}s {k} moves {moved:.0} pt")
            }
            worst = worst.max(moved)
        }
        frames.push(here.clone());
        last = here;
    }
    println!("at most {worst:.1} pt a frame; the slowest frame took {slowest:.1} ms");
    (worst, frames)
}

/// A recorded answer (`REPLAY`, one `{t, kind, data}` a line):
/// `REPLAY=file cargo test replay -- --ignored --nocapture`.
#[test]
#[ignore = "needs a recording"]
fn replay_a_recorded_answer() {
    let file = std::fs::read_to_string(std::env::var("REPLAY").unwrap()).unwrap();
    let mut news = std::collections::VecDeque::new();
    let (mut run, mut agent) = (String::new(), String::new());
    for l in file.lines() {
        let l: Value = serde_json::from_str(l).unwrap();
        let (t, data) = (l["t"].as_f64().unwrap(), l["data"].clone());
        match field(&l, "kind") {
            "run" => {
                run = field(&data, "id").into();
                news.push_back((t, Event::Data(Query::Runs, Ok(json!([data])))));
            }
            "agents" if !rows(&data).is_empty() => {
                let first = agent.is_empty();
                agent = field(&data[0], "id").into();
                news.push_back((t, Event::Data(Query::Agents(run.clone()), Ok(data))));
                if first {
                    let thread = Query::Thread(run.clone(), agent.clone(), None);
                    let page = json!({"items":[],"cursor":0});
                    news.push_back((t, Event::Data(thread, Ok(page))))
                }
            }
            "event" if data["data"]["item"].is_object() => {
                let item = data["data"]["item"].clone();
                news.push_back((t, Event::Item(run.clone(), item)))
            }
            _ => (),
        }
    }
    play(news, 40);
}

/// A turn with thoughts, calls and a whole reply at once: the thread glides, and the reply is
/// written out instead of landing in one piece.
#[test]
fn an_answer_flows_whatever_pieces_it_arrives_in() {
    let mut news = std::collections::VecDeque::new();
    let run = json!({"id":"r","state":"running","goal":"What is here?","repo":"o/r"});
    news.push_back((0., Event::Data(Query::Runs, Ok(json!([run])))));
    let agent = |status: &str, kind: &str| {
        let a = json!([{"id":"a","title":"t","profile":"planner","status":status,"activity":{"kind":kind,"text":"Preparing the workspace"}}]);
        Event::Data(Query::Agents("r".into()), Ok(a))
    };
    news.push_back((0.2, agent("pending", "")));
    let page = json!({"items":[],"cursor":0});
    let thread = Query::Thread("r".into(), "a".into(), None);
    news.push_back((0.2, Event::Data(thread, Ok(page))));
    news.push_back((0.4, agent("running", "setup")));
    let mut at = 1.;
    let mut item = |after: f64, order: u64, rev: u64, kind: &str, status: &str, more: Value| {
        at += after;
        let mut v = json!({"id":format!("i{order}"),"agentId":"a","order":order,"rev":rev,"at":"2026-12-26T19:32:20Z","kind":kind,"status":status,"text":""});
        for (k, part) in more.as_object().unwrap() {
            v[k] = part.clone()
        }
        news.push_back((at, Event::Item("r".into(), v)));
    };
    for n in 0..4 {
        let read =
            json!({"text":"Read a.rs","tool":{"kind":"read","name":"Read","summary":"Read a.rs"}});
        item(0.3, n * 2 + 1, 1, "thinking", "open", json!({}));
        item(0.3, n * 2 + 1, 2, "thinking", "done", json!({}));
        item(0.02, n * 2 + 2, 1, "tool", "open", read.clone());
        item(0.2, n * 2 + 2, 2, "tool", "done", read);
    }
    let said = "Several words of a paragraph that goes on. ".repeat(12);
    let blocks: Vec<_> = (0..5)
        .map(|_| json!({"t":"paragraph","children":[{"t":"text","text":said}]}))
        .collect();
    let total = pace::letters(&json!(blocks));
    item(
        1.,
        20,
        2,
        "say",
        "done",
        json!({"text":said,"blocks":blocks}),
    );
    let landed = at;
    news.push_back((landed + 3., agent("done", "read")));
    let (_, frames) = play(news, 12);
    let frame = |t: f64| (t * 60.) as usize;
    // Until the reply lands, nothing jumps.
    for pair in frames[frame(1.)..frame(landed)].windows(2) {
        for (k, [y, _]) in &pair[1] {
            let moved = pair[0].get(k).map_or(0., |was| (y - was[0]).abs());
            assert!(moved < 12., "{k} moves {moved}");
        }
    }
    // A long block is there at once: open, and at rest, in under half a second.
    let end = &frames[frame(landed + 2.4)];
    let far = |here: &Places| {
        let off = |(k, [_, y]): (&String, &[f32; 2])| here.get(k).map_or(1e3, |h| (h[1] - y).abs());
        end.iter().map(off).fold(0f32, f32::max)
    };
    let after = &frames[frame(landed)..frame(landed + 2.4)];
    let start = far(&after[2]);
    let within = |part: f32| {
        let off = after.iter().rposition(|f| far(f) > start * part);
        off.map_or(0, |i| i + 1) * 1000 / 60
    };
    let (open, still) = (within(0.1), within(0.01));
    println!("{total} letters ({start:.0} pt) are open after {open} ms and still after {still} ms");
    assert!(open <= 250 && still <= 400, "{open} {still}");
}

#[test]
fn a_reply_starts_with_a_line_and_ends_quietly() {
    let mut s = State::default();
    s.prefs.finished = true;
    s.online = true;
    let runs = json!([{"id":"r","state":"running","goal":"Hi","repo":"o/r"}]);
    s.apply(Event::Data(Query::Runs, Ok(runs)));
    s.open("r".into());
    let agents = json!([{"id":"a","title":"t","profile":"planner","status":"running"}]);
    s.apply(Event::Data(Query::Agents("r".into()), Ok(agents)));
    let thread = Query::Thread("r".into(), "a".into(), None);
    let page = json!({"items":[],"cursor":0});
    s.apply(Event::Data(thread, Ok(page)));
    let mut rt = Runtime::new(s, view, (1000., 700.), Env::new(true, 2.));
    let mut clock = 0.;
    let mut say = |rev: u64, status: &str, words: &str| {
        let v = json!({"id":"i","agentId":"a","order":1,"rev":rev,"at":"2026-12-26T19:32:20Z","kind":"say","status":status,"text":words});
        rt.update(|s, tx| hear(s, Event::Item("r".into(), v), tx));
        for _ in 0..90 {
            clock += 1. / 60.;
            rt.update(|s, tx| {
                pace::tick(s, clock, tx);
            });
            rt.frame(1. / 60.);
        }
        let all: Vec<_> = rt.elements().into_iter().collect();
        (
            all.iter().any(|e| e.key.as_deref() == Some("item-a-i")),
            all.iter().any(|e| e.label.as_deref() == Some("Thinking")),
        )
    };
    // A word or two is not yet something to read: it is still thinking.
    assert_eq!(say(1, "open", "For most"), (false, true));
    let line = "For most people a piano is the instrument to start with.";
    assert_eq!(say(2, "open", line), (true, false));
    // Its turn is closing, and it says no more. One that goes on is thinking again.
    assert_eq!(say(3, "done", line), (true, false));
    assert_eq!(say(4, "done", line), (true, true));
}

#[test]
fn a_button_leads_back_to_the_latest_message() {
    let mut rt = runtime(long_thread(60), view);
    let settle = |rt: &mut Runtime<State>| {
        for _ in 0..90 {
            rt.update(|s, tx| {
                pace::tick(s, 0., tx);
            });
            rt.frame(1. / 60.);
        }
    };
    let end = |rt: &Runtime<State>| {
        let all = rt.elements();
        let live = all.iter().find(|e| e.key.as_deref() == Some("live-a"));
        live.map(|e| e.rect[1])
    };
    settle(&mut rt);
    let bottom = end(&rt).unwrap();
    assert!(rt.find("latest-a").is_none());
    rt.update(|_, tx| tx.scroll_to_y("thread-r-a", 200.));
    settle(&mut rt);
    assert!(end(&rt).is_none_or(|y| y > bottom + 120.));
    press(&mut rt, "latest-a");
    settle(&mut rt);
    assert!((end(&rt).unwrap() - bottom).abs() < 1.);
    assert!(rt.find("latest-a").is_none());
}

#[test]
fn a_projects_own_planner_leads_and_anyone_on_the_team_can_be_started_with() {
    let mut rt = Runtime::new(scene("home-team"), view, (1200., 800.), Env::new(true, 2.));
    settle(&mut rt);
    let repo = "/code/atlas";
    // Orion can lead too, but Selene is the one who plans. Setup's planner can't bring this team in.
    assert_eq!(rt.state.leader(repo), "selene");
    let key = |rt: &mut Runtime<State>, key: Key| {
        rt.key(KeyEvent {
            key,
            mods: Default::default(),
        });
        rt.frame(0.);
    };
    press(&mut rt, "lead");
    assert!(rt.find("lead-menu").is_some());
    // Setup's helpers aren't people to start with.
    assert!(shows(&rt, "Planner") && !shows(&rt, "worker") && !shows(&rt, "lead"));
    // Return right away changes nothing.
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.leader(repo), "selene");
    press(&mut rt, "lead");
    key(&mut rt, Key::Text("orion".into()));
    key(&mut rt, Key::Enter);
    assert!(rt.state.lead_menu.is_none());
    assert_eq!(rt.state.leader(repo), "orion");
    // One member on their own: their profile, no planner and no model to pick.
    press(&mut rt, "lead");
    key(&mut rt, Key::Text("frontend".into()));
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.profile, "iris");
    settle(&mut rt);
    assert!(rt.find("lead").is_some() && rt.find("planner").is_none());
    press(&mut rt, "lead");
    key(&mut rt, Key::Text("selene".into()));
    key(&mut rt, Key::Enter);
    assert!(rt.state.profile.is_empty() && rt.state.leader(repo) == "selene");
    // Before the daemon says who can plan, the profiles do; a planner that can't start is passed over.
    rt.state.prefs.leaders.clear();
    let planners = rt.state.options["planners"].take();
    assert_eq!(rt.state.leader(repo), "selene");
    rt.state.options["planners"] = planners;
    rt.state.options["planners"][3]["available"] = json!(false);
    assert_eq!(rt.state.leader(repo), "orion");
    // With setup's profiles alone there is nobody to choose, and capcomd's default stands.
    let mut rt = Runtime::new(scene("home-apple"), view, (1200., 800.), Env::new(true, 2.));
    settle(&mut rt);
    assert!(rt.state.leader(repo).is_empty() && rt.find("lead").is_none());
}
#[test]
fn a_new_thread_is_sent_with_its_leader() {
    let mut s = scene("home-team");
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.repo_checked = true;
    s.goal = TextEdit::new("hi");
    let mut sent = |s: &mut State| {
        s.busy = false;
        s.starting = false;
        s.goal = TextEdit::new("hi");
        s.start();
        std::iter::from_fn(|| rx.try_recv().ok())
            .find_map(|c| match c {
                Command::Post(Action::Start(..), _, body) => Some(body),
                _ => None,
            })
            .unwrap()
    };
    assert_eq!(sent(&mut s)["planner"], "selene");
    s.start_with("alba");
    let body = sent(&mut s);
    assert!(body["profile"] == "alba" && body.get("planner").is_none());
}

#[test]
fn a_team_with_names_talks_under_them() {
    let mut rt = Runtime::new(
        scene("chat-people"),
        view,
        (1280., 800.),
        Env::new(true, 2.),
    );
    settle(&mut rt);
    // Who speaks, who hands back, and whose card it is beside the thread.
    assert!(shows(&rt, "Selene") && !shows(&rt, "Selene · Planner"));
    assert!(shows(&rt, "Alba") && shows(&rt, "Nova"));
    let people = rt.state.people("r1");
    let names: Vec<_> = people.iter().map(|p| p.name.as_str()).collect();
    // Setup's profiles have no name until they are given one.
    assert_eq!(names, ["Selene", "Alba", "Nova", "Themis", "docs"]);
    assert!(shows(
        &rt,
        "Didn’t write the form, so it’s an independent check"
    ));
}
#[test]
fn a_message_that_opens_with_a_tag_goes_to_them() {
    let mut s = scene("chat-people");
    let to = |s: &State, text: &str| addressed(&s.people("r1"), "selene", text).join(" ");
    for (text, whom) in [
        ("@Nova you there?", "nova"),
        ("  hey @nova, you there?", "nova"),
        ("@Nova @Alba and @docs: lunch?", "nova alba docs"),
        // For whoever leads: they arrange it, or it only mentions someone.
        ("@Alba write it, @Nova check it", ""),
        ("have @Nova check it", ""),
        ("@Selene and @Nova, thoughts?", ""),
        ("@Novak hi", ""),
        ("mail me@nova", ""),
        ("hi", ""),
    ] {
        assert_eq!(to(&s, text), whom, "{text}")
    }
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let key = ("r1".to_owned(), "a1".to_owned());
    let mut sent = |s: &mut State, text: &str| {
        s.busy = false;
        s.drafts.insert(key.clone(), TextEdit::new(text));
        let chosen = MessageOptions {
            effort: Some("high".into()),
            ..Default::default()
        };
        s.message_options.insert(key.clone(), chosen);
        s.message("a1");
        std::iter::from_fn(|| rx.try_recv().ok())
            .find_map(|c| match c {
                Command::Post(Action::Message(..), _, body) => Some(body),
                _ => None,
            })
            .unwrap()
    };
    // The level chosen here is the leader's: it isn't sent to Nova.
    assert_eq!(
        sent(&mut s, "@Nova hi"),
        json!({"body":"@Nova hi","tag":["nova"]})
    );
    assert_eq!(sent(&mut s, "hi"), json!({"body":"hi","effort":"high"}));
}
#[test]
fn writing_to_someone_is_their_answer_and_nothing_else() {
    let mut rt = Runtime::new(
        scene("chat-direct"),
        view,
        (1280., 800.),
        Env::new(true, 2.),
    );
    settle(&mut rt);
    let all = rt.elements();
    let count = |w: &str| {
        all.iter()
            .filter(|e| e.text.as_deref().is_some_and(|t| t.contains(w)))
            .count()
    };
    assert_eq!(
        count("@Alba you there?"),
        1 + usize::from(count("New thread") > 9)
    );
    assert_eq!(count("@You Here! What do you need?"), 1);
    assert!(
        rt.elements()
            .iter()
            .any(|e| e.label.as_deref() == Some("Nova is writing"))
    );
    // No helper rows, no work beside it, and nothing counted in the sidebar.
    assert!(!all.iter().any(|e| {
        e.key
            .as_deref()
            .is_some_and(|k| k.starts_with("helper-") || k.starts_with("crew-"))
    }));
    assert!(!rt.state.has_pane());
}
#[test]
fn an_at_sign_lists_the_team_and_puts_the_name_in() {
    let mut rt = Runtime::new(
        scene("chat-people"),
        view,
        (1280., 800.),
        Env::new(true, 2.),
    );
    settle(&mut rt);
    let key = |rt: &mut Runtime<State>, key: Key| {
        rt.key(KeyEvent {
            key,
            mods: Default::default(),
        });
        rt.frame(0.);
        rt.frame(0.);
    };
    let field_key = "message-a1";
    let draft = |rt: &Runtime<State>| {
        rt.state.drafts[&("r1".to_owned(), "a1".to_owned())]
            .text
            .clone()
    };
    press(&mut rt, field_key);
    key(&mut rt, Key::Text("ask ".into()));
    assert!(rt.find("tag-menu").is_none());
    // Everyone but whoever is being written to.
    key(&mut rt, Key::Text("@".into()));
    assert!(rt.find("tag-3").is_some() && rt.find("tag-4").is_none());
    key(&mut rt, Key::Text("no".into()));
    assert!(rt.find("tag-0").is_some() && rt.find("tag-1").is_none());
    // Return puts the name in; it doesn't send.
    key(&mut rt, Key::Enter);
    assert_eq!(draft(&rt), "ask @Nova ");
    assert!(rt.find("tag-menu").is_none());
    // A press does too, and the words after it are typed on.
    key(&mut rt, Key::Text("and @".into()));
    press(&mut rt, "tag-0");
    key(&mut rt, Key::Text("now".into()));
    assert_eq!(draft(&rt), "ask @Nova and @Alba now");
    // Escape leaves the "@" as it is, until another one.
    key(&mut rt, Key::Text(" @".into()));
    key(&mut rt, Key::Escape);
    key(&mut rt, Key::Text("al".into()));
    assert!(rt.find("tag-menu").is_none());
    // An address is not a tag.
    key(&mut rt, Key::Text(" me@al".into()));
    assert!(rt.find("tag-menu").is_none());
}
#[test]
fn someone_who_joins_the_project_is_there_without_reopening_it() {
    let mut s = scene("chat-people");
    let mut team = s.teams["/code/atlas"].clone();
    rows_mut(&mut team).push(json!({"name":"ive","title":"Ive · Design engineer"}));
    // The app asks again by itself while the thread is open.
    let runs = json!(s.runs.clone());
    s.pending.clear();
    for _ in 0..2 {
        s.apply(crate::Event::Data(Query::Runs, Ok(runs.clone())));
    }
    let asked = Query::Profiles("/code/atlas".into());
    assert!(s.pending.contains(&asked));
    s.apply(crate::Event::Data(asked, Ok(team)));
    assert!(s.people("r1").iter().any(|p| p.name == "Ive"));
}
fn rows_mut(team: &mut Value) -> &mut Vec<Value> {
    team["profiles"].as_array_mut().unwrap()
}
#[test]
fn a_thread_finds_its_team_after_another_folder_is_picked() {
    let mut s = State::default();
    s.runs = vec![json!({"id":"r","repo":"/srv/orchard.git"})];
    s.prefs.repo = "/code/fruit".into();
    s.apply(crate::Event::Data(
        Query::Inspect("/code/fruit".into()),
        Ok(json!({"configured":true,"values":{"repo":"/srv/orchard"}})),
    ));
    s.prefs.repo = "/code/else".into();
    assert_eq!(s.team_path("r").as_deref(), Some("/code/fruit"));
    // Its team is read when its agents arrive, and names them.
    s.apply(crate::Event::Data(
        Query::Agents("r".into()),
        Ok(json!([{"id":"a","profile":"alba","title":"form"}])),
    ));
    s.apply(crate::Event::Data(
        Query::Profiles("/code/fruit".into()),
        Ok(json!({"profiles":[{"name":"alba","title":"Alba · Engineer"}]})),
    ));
    s.apply(crate::Event::Data(
        Query::Agents("r".into()),
        Ok(json!([{"id":"a","profile":"alba","title":"form"}])),
    ));
    s.run = "r".into();
    s.apply(crate::Event::Data(
        Query::Agents("r".into()),
        Ok(json!([{"id":"a","profile":"alba","title":"form"}])),
    ));
    assert_eq!(field(&s.agents[0], "called"), "Alba");
}

#[test]
fn a_review_gives_each_reason_once() {
    let reason = "Not proven: the page prints";
    let mut s = scene("chat-people");
    let item = s.items.get_mut("a1").unwrap();
    item[2]["child"] = json!({"agentId":"a2","status":"done","verdict":{"passed":true,"reasons":[reason],"findings":[]}});
    item[2]["text"] = json!(format!("**Passed review**\n\n- {reason}"));
    item[2]["blocks"] = json!([
        {"t":"paragraph","children":[{"t":"text","text":"Passed review"}]},
        {"t":"list","items":[{"blocks":[{"t":"paragraph","children":[{"t":"text","text":reason}]}]}]}]);
    let mut rt = Runtime::new(s, view, (1280., 800.), Env::new(true, 2.));
    settle(&mut rt);
    let told = rt
        .elements()
        .iter()
        .filter(|e| e.text.as_deref() == Some(reason))
        .count();
    assert_eq!(told, 1);
}
#[test]
fn a_bubble_is_as_tall_as_its_words() {
    let words = |t: &str| json!({"t":"paragraph","children":[{"t":"text","text":t}]});
    let long = "Plums are stone fruits in the genus Prunus, which also includes cherries, peaches and almonds.";
    let mut s = scene("chat-people");
    s.items.insert("a1".into(), vec![
        json!({"id":"i1","seq":1,"agentId":"a1","kind":"say","status":"done","at":"01","text":"facts","blocks":[
            words("The facts are good:"),
            {"t":"list","items":[{"blocks":[words(long)]},{"blocks":[words(long)]},{"blocks":[words(long)]}]},
            words("The last line of it.")]}),
        json!({"id":"i2","seq":2,"agentId":"a1","kind":"say","status":"done","at":"02","text":"after?","blocks":[words("The next one.")]}),
    ]);
    let mut rt = Runtime::new(s, view, (1280., 800.), Env::new(true, 2.));
    settle(&mut rt);
    let at = |t: &str| {
        let all = rt.elements();
        let e = all.iter().find(|e| e.text.as_deref() == Some(t)).unwrap();
        (e.rect[1], e.rect[1] + e.rect[3])
    };
    // Two bubbles' padding and the room between messages, and nothing else.
    let between = at("The next one.").0 - at("The last line of it.").1;
    assert!((20. ..44.).contains(&between), "{between}");
}

#[test]
fn a_teams_thread_is_their_messages_and_one_line_for_who_works() {
    let mut rt = Runtime::new(scene("chat-work"), view, (1280., 1400.), Env::new(true, 2.));
    settle(&mut rt);
    let texts = |rt: &Runtime<State>| -> Vec<String> {
        let mut all: Vec<_> = rt
            .elements()
            .into_iter()
            .filter_map(|e| Some((e.rect[1], e.text?)))
            .collect();
        all.sort_by(|a, b| a.0.total_cmp(&b.0));
        all.into_iter().map(|e| e.1.to_string()).collect()
    };
    let said = texts(&rt);
    let at = |words: &str| said.iter().position(|t| t.contains(words));
    // Handed out, done, doubted, answered and closed, each by whoever says it, in that order.
    let order: Vec<_> = [
        "two facts about medlars, please",
        "both facts are in",
        "reviewed by Themis",
        "is the page number",
        "The page is the detail I trust least",
        "couldn't disprove either fact",
        "the page is ready",
    ]
    .iter()
    .map(|w| at(w).unwrap_or_else(|| panic!("{w}")))
    .collect();
    assert!(order.is_sorted(), "{order:?}");
    // No steps in between, commands, rows of helpers, or a review that found nothing.
    for words in [
        "is being added now",
        "writing the page now",
        "capcomd",
        "git show",
        "Finished",
        "Passed review",
    ] {
        assert!(at(words).is_none(), "{words}")
    }
    // Nor a way to them, until tool calls are asked for; then they are one line under the message
    // they led to, closed.
    assert!(rt.find("work-13").is_none());
    rt.update(|s, _| s.prefs.tools = true);
    settle(&mut rt);
    assert!(!shows(&rt, "git show origin/feat/medlar:MEDLAR.md"));
    press(&mut rt, "work-13");
    settle(&mut rt);
    assert!(shows(&rt, "git show origin/feat/medlar:MEDLAR.md"));
    assert!(shows(
        &rt,
        "Alba's page passed its review and is being added now; Nova is up next."
    ));
    assert!(!texts(&rt).iter().any(|t| t.contains("capcomd merge")));

    let mut rt = Runtime::new(
        scene("chat-work-live"),
        view,
        (1280., 900.),
        Env::new(true, 2.),
    );
    settle(&mut rt);
    let all = rt.elements();
    let live: Vec<_> = all
        .iter()
        .filter(|e| e.key.as_deref().is_some_and(|k| k.starts_with("live-")))
        .collect();
    assert_eq!(live.len(), 1);
    assert!(
        all.iter()
            .any(|e| e.label.as_deref() == Some("Nova is working on fact check"))
    );
    assert!(!texts(&rt).iter().any(|t| t.contains("Nova is up next")));
}
#[test]
fn what_a_leader_writes_on_the_way_shows_only_when_it_is_for_the_user() {
    let shown = |text: &str| {
        let mut s = scene("chat-work-live");
        let v = &mut s.items.get_mut("a1").unwrap()[7];
        v["text"] = json!(text);
        v["blocks"] = json!([{"t":"paragraph","children":[{"t":"text","text":text}]}]);
        let mut rt = Runtime::new(s, view, (1280., 900.), Env::new(true, 2.));
        settle(&mut rt);
        rt.elements()
            .iter()
            .any(|e| e.text.as_deref().is_some_and(|t| t.contains(text)))
    };
    assert!(!shown("Landing it now."));
    assert!(shown("@You the site is down, so I moved this to tomorrow."));
    assert!(shown("Should the page name its sources?"));
}

/// Between a report and the leader's next turn, and while it writes what the thread folds away,
/// someone's face stays at the end.
#[test]
fn a_face_stays_at_the_end_while_the_team_is_at_work() {
    let live = |rt: &Runtime<State>| {
        rt.elements()
            .iter()
            .find(|e| e.key.as_deref() == Some("live-a1"))
            .and_then(|e| {
                rt.elements()
                    .iter()
                    .find(|t| {
                        t.rect[1] >= e.rect[1]
                            && t.label.as_deref().is_some_and(|l| l.contains(" is "))
                    })
                    .and_then(|t| t.label.as_deref().map(str::to_owned))
            })
    };
    let mut s = scene("chat-work-live");
    let mut set = |status: [&str; 2]| {
        s.agents[0]["status"] = json!(status[0]);
        s.agents[3]["status"] = json!(status[1]);
        s.agents[0]["activity"] = json!({});
        let copy = s.agents.clone();
        s.roster.insert("r1".into(), copy);
    };
    // Nova has reported; Selene hasn't started on it.
    set(["done", "done"]);
    let mut back = s.items["a1"][5].clone();
    back["id"] = json!("late");
    back["order"] = json!(90);
    back["at"] = json!("2099-01-01T00:00:00.000Z");
    back["child"] = json!({"agentId":"a3","status":"done","replyTo":"a1","say":"both hold up"});
    s.items.get_mut("a1").unwrap().push(back);
    let mut rt = Runtime::new(s, view, (1280., 900.), Env::new(true, 2.));
    settle(&mut rt);
    assert_eq!(live(&rt).as_deref(), Some("Selene is thinking"));
    // She writes a line that is folded away: still there, and nothing of the line.
    rt.update(|s, tx| {
        s.agents[0]["status"] = json!("running");
        let copy = s.agents.clone();
        s.roster.insert("r1".into(), copy);
        s.apply(Event::Item("r1".into(), json!({"id":"n","agentId":"a1","rev":1,"order":91,"at":"2099-01-01T00:00:01.000Z","kind":"say","status":"open",
            "text":"Nova raised no doubts, so the page is landing as it was written by Alba.","blocks":[]})));
        tx.instant()
    });
    settle(&mut rt);
    assert_eq!(live(&rt).as_deref(), Some("Selene is thinking"));
}
#[test]
fn stopping_to_wait_for_a_teammate_says_nothing_twice() {
    let mut s = scene("chat-work");
    let mut wait = s.items["a1"][9].clone();
    wait["id"] = json!("wait");
    wait["at"] = json!("105");
    wait["order"] = json!(8.5);
    wait["text"] = json!("I've sent Alba my challenge.");
    s.items.get_mut("a1").unwrap().insert(8, wait);
    let mut rt = Runtime::new(s, view, (1280., 1400.), Env::new(true, 2.));
    settle(&mut rt);
    let has = |w: &str| {
        rt.elements()
            .iter()
            .any(|e| e.text.as_deref().is_some_and(|t| t.contains(w)))
    };
    assert!(has("is the page number") && has("couldn't disprove either fact"));
    assert!(!has("sent Alba my challenge"));
}

#[test]
fn a_soul_is_saved_when_it_is_left_and_a_change_from_elsewhere_asks() {
    let mut s = State::default();
    s.prefs.repo = "/project".into();
    s.edit_member("nova".into());
    let at = || Query::Profile("/project".into(), "nova".into(), "/soul");
    let soul = |rev: &str, text: &str| json!({"kind":"file","file":"SOUL.md","text":text,"rev":rev,"editable":true});
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut posted = || {
        std::iter::from_fn(|| rx.try_recv().ok()).find_map(|c| match c {
            Command::Post(a, path, v) => Some((a, path, v)),
            _ => None,
        })
    };
    s.apply(Event::Data(at(), Ok(soul("1", "You are Nova."))));
    assert_eq!(s.soul.text, "You are Nova.");
    s.settle();
    assert!(posted().is_none());
    s.soul = TextEdit::new("You are Nova. Ask.");
    s.settle();
    let (sent, path, body) = posted().unwrap();
    assert_eq!(path, "profiles/nova/soul?repo=%2Fproject");
    assert_eq!(body, json!({"rev":"1","text":"You are Nova. Ask."}));
    // Written on while it was being saved: it stays, and nobody is asked.
    s.soul = TextEdit::new("You are Nova. Ask first.");
    s.apply(Event::Posted(sent, Ok(soul("2", "You are Nova. Ask."))));
    assert!(!s.member_open.clash);
    let (sent, _, body) = posted().unwrap();
    assert_eq!(body, json!({"rev":"2","text":"You are Nova. Ask first."}));
    s.apply(Event::Posted(
        sent,
        Ok(soul("3", "You are Nova. Ask first.")),
    ));
    // Its file changes with nothing being written: the page follows.
    s.apply(Event::Data(at(), Ok(soul("4", "You are Nova!"))));
    assert_eq!(s.soul.text, "You are Nova!");
    // And while something is: neither is lost, and nothing is saved until the user picks.
    s.soul = TextEdit::new("Mine.");
    s.apply(Event::Data(at(), Ok(soul("5", "Theirs."))));
    assert!(s.member_open.clash);
    s.settle();
    assert!(posted().is_none());
    s.settle_clash(true);
    assert_eq!(posted().unwrap().2, json!({"rev":"5","text":"Mine."}));
}

#[test]
fn a_soul_that_waits_or_belongs_to_another_is_not_saved_by_leaving_the_page() {
    for extra in [
        json!({"waiting":true}),
        json!({"blocked":true}),
        json!({"from":"sol"}),
    ] {
        let mut s = State::default();
        s.edit_member("nova".into());
        let mut d =
            json!({"kind":"file","text":"Now.","approved":"Before.","rev":"1","editable":true});
        for (k, v) in extra.as_object().unwrap() {
            d[k] = v.clone()
        }
        s.apply(Event::Data(
            Query::Profile(String::new(), "nova".into(), "/soul"),
            Ok(d),
        ));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        s.tx = Some(tx);
        s.soul = TextEdit::new("Other.");
        s.settle();
        assert!(rx.try_recv().is_err());
        s.approve_soul();
        let Command::Post(Action::Approve(..), path, body) = rx.try_recv().unwrap() else {
            panic!()
        };
        assert_eq!(
            (path.as_str(), body),
            ("profiles/nova/soul/approve", json!({"rev":"1"}))
        );
    }
}

#[test]
fn what_changed_in_a_soul_shows_the_lines_around_it() {
    use crate::view::soul::{Line::*, changes};
    let old = "One.\nTwo.\nThree.\nFour.\nFive.";
    assert_eq!(
        changes(old, "One.\nTwo.\nThree!\nFour.\nFive."),
        [
            None,
            Some((Same, "Two.")),
            Some((Gone, "Three.")),
            Some((New, "Three!")),
            Some((Same, "Four.")),
            None
        ]
    );
    assert_eq!(
        changes("Ask. Never guess. Land it.", "Ask. Land it."),
        [
            Some((Same, "Ask.")),
            Some((Gone, "Never guess.")),
            Some((Same, "Land it."))
        ]
    );
    assert_eq!(changes("", "New."), [Some((New, "New."))]);
    assert_eq!(changes(old, old), [None]);
}

/// A sample screen, live, with what it asks of the daemon.
fn staged(
    name: &str,
) -> (
    Runtime<State>,
    tokio::sync::mpsc::UnboundedReceiver<Command>,
) {
    let mut s = State::default();
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    s.online = true;
    scenes::ALL.iter().find(|x| x.0 == name).unwrap().1(&mut s);
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = Runtime::new(s, view, (1280., 1400.), Env::new(true, 2.));
    rt.frame(0.);
    (rt, rx)
}
fn decision(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>) -> Option<(String, Value)> {
    let mut last = None;
    while let Ok(c) = rx.try_recv() {
        if let Command::Post(Action::Decision(id), _, v) = c {
            last = Some((id, v))
        }
    }
    last
}
#[test]
fn a_question_is_answered_on_the_agents_screen() {
    // Two agents wait on Milo's: it comes before the older one, open.
    let (mut rt, mut rx) = staged("agents");
    let order: Vec<_> = view::asks(&rt.state).iter().map(|a| a.id()).collect();
    assert_eq!(order, ["q1", "q2"]);
    assert_eq!(rt.state.count(), 2);
    assert!(rt.find("option-q1-1").is_some() && rt.find("option-q2-0").is_none());
    press(&mut rt, "option-q1-1");
    assert_eq!(
        decision(&mut rx),
        Some(("q1".into(), json!({"decision":"answer","answer":"Adyen"})))
    );
    // The other opens in its place, and says that it came without a reason.
    press(&mut rt, "ask-q2");
    assert!(rt.find("option-q1-1").is_none());
    rt.update(|s, _| s.busy = false);
    rt.frame(1. / 60.);
    press(&mut rt, "why-q2");
    let (id, v) = decision(&mut rx).unwrap();
    assert_eq!((id.as_str(), &v["decision"]), ("q2", &json!("answer")));
    assert!(
        v["answer"]
            .as_str()
            .unwrap()
            .contains("why do you need this")
    );
}
#[test]
fn a_file_behind_a_question_opens_over_the_screen() {
    let (mut rt, mut rx) = staged("agents");
    press(&mut rt, "source-q1-1");
    let v = rt.state.viewer.as_ref().unwrap();
    assert_eq!((v.at, v.items[1].name.as_str()), (1, "plan.md:4-9"));
    let mut asked = vec![];
    while let Ok(c) = rx.try_recv() {
        if let Command::Get(Query::Slice(p)) = c {
            asked.push(Query::Slice(p).path())
        }
    }
    assert_eq!(asked, ["runs/t0/attachments/att-2/content"]);
}
#[test]
fn a_project_out_of_view_still_says_it_needs_you() {
    let (mut rt, _rx) = staged("agents-filter");
    // Milo's question is in a project that isn't shown: a line, and still in the count.
    assert!(rt.find("option-q1-0").is_none() && rt.find("option-q2-0").is_some());
    assert_eq!(rt.state.count(), 2);
    press(&mut rt, "project-atlas");
    assert_eq!(rt.state.prefs.shown, ["beluna", "orchard", "atlas"]);
    rt.state.filtering = false;
    rt.frame(1.);
    assert!(rt.find("option-q1-0").is_some() && rt.find("show-hidden").is_none());
}
#[test]
fn results_are_news_once() {
    let (mut rt, _rx) = staged("agents");
    let feed = rt.state.feed.clone();
    let new = |s: &State| {
        rows(&s.feed["threads"])
            .iter()
            .filter(|t| t["state"] == "ended" && s.is_new(t))
            .count()
    };
    assert_eq!(new(&rt.state), 4);
    // Reading it notes how far the user got, and keeps the news where it is for this visit.
    rt.state.apply(Event::Data(Query::Feed, Ok(feed.clone())));
    assert_eq!(new(&rt.state), 4);
    rt.state.go(Page::Home);
    rt.state.go(Page::Team);
    assert_eq!(new(&rt.state), 4);
    rt.state.feed_looked = None;
    rt.state.go(Page::Home);
    rt.state.go(Page::Team);
    assert_eq!(new(&rt.state), 0);
    // A thread the user watched to its end was never news.
    rt.state.news_from = 0;
    rt.state.prefs.viewed.insert("t5".into(), view::now());
    assert_eq!(new(&rt.state), 3);
}
#[test]
fn a_swarm_is_a_count_and_a_few_are_names() {
    let on = [json!({"called":"Alba","title":"payment form","parent":"a"})];
    let few = json!({"helpers":{"total":2,"working":1,"done":1,"failed":0}});
    assert_eq!(view::doing(&few, &on), "Alba on payment form");
    let many = json!({"helpers":{"total":50,"working":32,"done":15,"failed":2}});
    assert_eq!(
        view::doing(&many, &on),
        "32 of 50 helpers working, 15 done, 2 failed"
    );
}
#[test]
fn who_is_free_comes_all_at_once() {
    let (mut rt, _rx) = staged("agents");
    let late = Query::Profiles("/code/atlas".into());
    rt.update(|s, _| {
        s.teams.remove("/code/atlas");
        s.pending.insert(Query::Profiles("/code/atlas".into()));
    });
    rt.frame(1. / 60.);
    assert!(rt.find("free-beluna-iris").is_none());
    // A project that can't be read doesn't hold up the rest.
    rt.update(|s, _| s.apply(Event::Data(late, Err("unreadable".into()))));
    rt.frame(1. / 60.);
    assert!(rt.find("free-beluna-iris").is_some());
}
#[test]
fn a_free_agent_opens_in_its_own_project() {
    let (mut rt, _rx) = staged("agents");
    assert!(rt.find("free-beluna-alba").is_none(), "she is working");
    // Setup's own agents stay behind the ones with a name.
    rt.update(|s, _| {
        let team = s.teams.get_mut("/code/orchard").unwrap();
        team["profiles"]
            .as_array_mut()
            .unwrap()
            .push(json!({"name":"worker"}));
    });
    rt.frame(1. / 60.);
    assert!(rt.find("free-orchard-worker").is_none());
    press(&mut rt, "free-orchard-more");
    assert!(rt.find("free-orchard-worker").is_some());
    press(&mut rt, "free-beluna-iris");
    assert_eq!(rt.state.page, Page::Member);
    assert_eq!(
        (rt.state.prefs.repo.as_str(), rt.state.member.as_str()),
        ("/code/beluna", "iris")
    );
    press(&mut rt, "back");
    assert_eq!(rt.state.page, Page::Team);
}
/// Somebody proposed, as the sample screen has them, with what is sent caught.
fn proposed(
    scene: &str,
    view: fn(&State, &mut rune::Cx<State>) -> rune::El,
) -> (
    Runtime<State>,
    tokio::sync::mpsc::UnboundedReceiver<Command>,
) {
    let mut s = State::default();
    let (_, set) = crate::scenes::ALL
        .iter()
        .find(|(n, _)| *n == scene)
        .unwrap();
    set(&mut s);
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.online = true;
    (runtime(s, view), rx)
}
fn settled(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>) -> Value {
    loop {
        if let Command::Post(_, path, data) = rx.try_recv().unwrap()
            && path == "approvals/prp-1/decision"
        {
            return data;
        }
    }
}
#[test]
fn somebody_proposed_is_changed_in_place_and_joins_with_the_changes() {
    let (mut rt, mut rx) = proposed("hire", view);
    press(&mut rt, "hire-settings-prp-1");
    press(&mut rt, "field-prp-1tools.mode-1");
    rt.update(|s, _| {
        let d = s.proposals.get_mut("prp-1").unwrap();
        d.fields.insert("tags".into(), TextEdit::new("ads, copy"));
        d.persona = TextEdit::new("You are Mira.");
    });
    rt.frame(1.);
    press(&mut rt, "user-prp-1");
    assert!(
        rx.try_recv().is_err(),
        "nothing is written until they are added"
    );
    press(&mut rt, "create-prp-1");
    let sent = settled(&mut rx);
    assert_eq!(
        (&sent["decision"], &sent["place"]),
        (&json!("approve"), &json!("user"))
    );
    let edit = &sent["profile"];
    assert_eq!(edit["persona"], "You are Mira.");
    assert_eq!(edit["values"]["tools.mode"], "orchestrate");
    assert_eq!(edit["values"]["tags"], "[\"ads\",\"copy\"]");
    assert_eq!(edit["values"]["limits.maxTurns"], "110");
}
#[test]
fn not_now_takes_a_note_and_only_then_declines() {
    let (mut rt, mut rx) = proposed("hire", view);
    assert!(rt.find("note-prp-1").is_none());
    press(&mut rt, "not-now-prp-1");
    assert!(rt.find("note-prp-1").is_some() && rt.find("create-prp-1").is_none());
    assert!(rx.try_recv().is_err());
    rt.update(|s, _| {
        s.answers.insert("prp-1".into(), TextEdit::new("Later"));
    });
    rt.frame(1.);
    press(&mut rt, "deny-prp-1");
    assert_eq!(
        settled(&mut rx),
        json!({"decision":"deny","reason":"Later"})
    );
}
#[test]
fn a_proposal_reads_as_a_person_wherever_it_is() {
    for (scene, view) in [
        ("hire", view as fn(&State, &mut rune::Cx<State>) -> rune::El),
        ("hire", crate::view::panel),
        ("hire-feed", view),
    ] {
        let (mut rt, _rx) = proposed(scene, view);
        let shown = |rt: &Runtime<State>| -> Vec<String> {
            rt.elements()
                .iter()
                .filter_map(|e| e.text.clone())
                .collect()
        };
        let all = shown(&rt).join("\n");
        for raw in [
            "identity.",
            "harness.",
            "limits.",
            "children.",
            "[\"",
            "Create profile",
        ] {
            assert!(!all.contains(raw), "{scene} shows {raw}");
        }
        assert!(all.contains("Mira") && all.contains("Marketing"), "{all}");
        assert!(all.contains("works alone · up to 110 turns"), "{all}");
        // Approving trusts the soul, so all of it can be read first.
        assert!(!all.contains("word for word"));
        press(&mut rt, "hire-soul-prp-1");
        assert!(rt.find("persona-prp-1").is_some());
        assert!(
            rt.state.proposals["prp-1"]
                .persona
                .text
                .ends_with("word for word.")
        );
        assert!(shown(&rt).join("\n").contains("word for word"), "{scene}");
    }
}
#[test]
fn a_decided_proposal_is_one_quiet_line() {
    let (mut rt, _rx) = proposed("hire-done", view);
    let all: Vec<_> = rt
        .elements()
        .iter()
        .filter_map(|e| e.text.clone())
        .collect();
    assert!(all.iter().any(|t| t == "Mira joined the team"));
    assert!(
        all.iter()
            .any(|t| t == "Rex wasn’t added: “One writer is enough for now”")
    );
    press(&mut rt, "joined-2");
    assert_eq!(
        (rt.state.page, rt.state.member.as_str()),
        (Page::Member, "mira")
    );
}

/// Nova's page with a builder that can be pressed, and what was sent to the daemon.
fn building() -> (
    Runtime<State>,
    tokio::sync::mpsc::UnboundedReceiver<Command>,
) {
    let mut s = State::default();
    s.prefs.finished = true;
    s.online = true;
    s.prefs.repo = "/project".into();
    s.apply(Event::Data(
        Query::Profiles("/project".into()),
        Ok(json!({"profiles":[
            {"name":"nova","title":"Nova · Verification"},
            {"name":"alba","title":"Alba · Product"},
            {"name":"worker","title":null}]})),
    ));
    s.edit_member("nova".into());
    s.apply(Event::Data(member_at(), Ok(member_face("1", None))));
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = Runtime::new(s, view, (1280., 900.), Env::new(true, 2.));
    for _ in 0..30 {
        rt.frame(1. / 60.);
    }
    (rt, rx)
}
fn member_at() -> Query {
    Query::Profile("/project".into(), "nova".into(), "")
}
fn member_face(rev: &str, parts: Option<&str>) -> Value {
    json!({"rev":rev,"profile":{"name":"nova","title":"Nova · Verification"},"fields":[
        {"id":"identity.title","type":"text","value":"Nova · Verification","editable":true},
        {"id":"identity.avatar.seed","type":"text","value":null,"editable":true},
        {"id":"identity.avatar.parts","type":"text","value":parts,"editable":true}]})
}
fn saved(
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>,
) -> Vec<(Action, serde_json::Map<String, Value>)> {
    std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|c| match c {
            Command::Post(a, _, v) => Some((a, v["values"].as_object().unwrap().clone())),
            _ => None,
        })
        .collect()
}
const PARTS: &str = "identity.avatar.parts";

#[test]
fn a_face_is_built_beside_its_page_and_each_press_is_saved() {
    let (mut rt, mut rx) = building();
    assert!(rt.find("face-part-wide").is_none());
    press(&mut rt, "member-face");
    press(&mut rt, "face-part-wide");
    let mut sent = saved(&mut rx);
    assert_eq!(sent.len(), 1);
    let (action, values) = sent.pop().unwrap();
    assert_eq!(values.len(), 1);
    let first = values[PARTS].as_str().unwrap().to_owned();
    assert!(first.contains(r#""eyes":"wide""#));
    // Pressed while that was being saved: nothing is lost, and it is saved next.
    press(&mut rt, "face-tab-Top");
    press(&mut rt, "face-part-accessory-cap");
    press(&mut rt, "face-colour-orange");
    assert!(saved(&mut rx).is_empty());
    let last = rt.state.fields[PARTS].text.clone();
    assert!(last.contains(r#""accessory":"cap""#) && last.contains(r#""palette":"orange""#));
    rt.state
        .apply(Event::Posted(action, Ok(member_face("2", Some(&first)))));
    assert_eq!(rt.state.fields[PARTS].text, last);
    let mut sent = saved(&mut rx);
    let (action, values) = sent.pop().unwrap();
    assert_eq!(values[PARTS], *last);
    rt.state
        .apply(Event::Posted(action, Ok(member_face("3", Some(&last)))));
    assert!(saved(&mut rx).is_empty());
    // Undo goes back one face at a time, to the one it had before anybody chose.
    for _ in 0..3 {
        rt.frame(1. / 60.);
        press(&mut rt, "face-undo");
        if let Some((action, values)) = saved(&mut rx).pop() {
            let v = values[PARTS].as_str();
            let now = member_face("4", v);
            rt.state.apply(Event::Posted(action, Ok(now)))
        }
    }
    assert_eq!(rt.state.fields[PARTS].text, "");
    press(&mut rt, "face-close");
    assert!(rt.find("face-undo").is_none());
}

#[test]
fn a_face_refused_by_the_daemon_goes_back_to_the_one_in_the_file() {
    let (mut rt, mut rx) = building();
    press(&mut rt, "member-face");
    press(&mut rt, "face-part-wide");
    let (action, _) = saved(&mut rx).pop().unwrap();
    rt.state.apply(Event::Posted(action, Err("No.".into())));
    rt.state
        .apply(Event::Data(member_at(), Ok(member_face("1", None))));
    assert_eq!(rt.state.fields[PARTS].text, "");
    rt.state.settle();
    assert!(saved(&mut rx).is_empty());
}

#[test]
fn the_builder_says_whose_face_it_is_close_to_and_shuffles_away_from_it() {
    let (mut rt, _rx) = building();
    press(&mut rt, "member-face");
    let alba = crate::avatar::Look::of(&json!({"name":"alba"}));
    rt.state.fields.insert(
        PARTS.into(),
        TextEdit::new(alba.with("eyes", "dots").json()),
    );
    press(&mut rt, "face-tab-Mouth");
    let says = |rt: &Runtime<State>, t: &str| {
        rt.elements()
            .into_iter()
            .any(|e| e.text.is_some_and(|x| x.contains(t)))
    };
    assert!(says(&rt, "Easy to mix up with Alba"));
    for _ in 0..12 {
        press(&mut rt, "face-shuffle");
        assert!(says(&rt, "With the team"));
    }
    // It belongs to the page: leaving it closes it.
    rt.state.go(Page::Home);
    rt.frame(1. / 60.);
    assert!(rt.state.face.is_none());
}
fn some_files(names: &[&str]) -> (std::path::PathBuf, Vec<std::path::PathBuf>) {
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("capcomd-desk-files-{}-{n}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // The first bytes of a 1200 by 800 picture.
    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x04\xb0\0\0\x03\x20";
    let all = names
        .iter()
        .map(|n| {
            let p = dir.join(n);
            std::fs::write(&p, png).unwrap();
            p
        })
        .collect();
    (dir, all)
}
fn thread_with(rx: &mut Option<tokio::sync::mpsc::UnboundedReceiver<Command>>) -> Runtime<State> {
    let (tx, got) = tokio::sync::mpsc::unbounded_channel();
    *rx = Some(got);
    let mut s = State::default();
    s.tx = Some(tx);
    s.online = true;
    s.page = Page::Run;
    s.run = "r1".into();
    s.runs = vec![
        json!({"id":"r1","goal":"Hi","state":"running"}),
        json!({"id":"r2","goal":"Other","state":"running"}),
    ];

    s.apply(Event::Data(
        Query::Agents("r1".into()),
        Ok(json!([{"id":"a1","status":"done","profile":"planner"}])),
    ));
    s.select_agent("a1".into());
    runtime(s, view)
}
fn settle_files(rt: &mut Runtime<State>) {
    for _ in 0..40 {
        rt.frame(1. / 60.);
    }
}
#[test]
fn dropped_files_wait_in_the_box_and_go_with_the_message() {
    let mut rx = None;
    let mut rt = thread_with(&mut rx);
    let mut rx = rx.unwrap();
    let (dir, paths) = some_files(&["checkout.png", "notes.md"]);
    let to = ("r1".to_owned(), "a1".to_owned());
    // Over the conversation, far from the box: each file has its place there already.
    rt.drag_files(paths.clone(), Some((460., 200.)));
    settle_files(&mut rt);
    let slots: Vec<_> = rt
        .state
        .dragged(&to)
        .unwrap()
        .files
        .iter()
        .map(|f| (f.key, f.size))
        .collect();
    assert_eq!(slots[0].1, Some((1200, 800)));
    assert!(rt.find(&format!("cell-{}", slots[0].0)).is_some());
    rt.drag_files_leave();
    settle_files(&mut rt);
    assert!(rt.state.files.drag.is_none() && rt.find(&format!("cell-{}", slots[0].0)).is_none());
    rt.drag_files(paths.clone(), Some((460., 200.)));
    rt.frame(1. / 60.);
    let shown: Vec<u64> = rt
        .state
        .dragged(&to)
        .unwrap()
        .files
        .iter()
        .map(|f| f.key)
        .collect();
    rt.drop_files(paths.clone(), Some((460., 200.)));
    settle_files(&mut rt);
    let keys: Vec<u64> = rt.state.waiting(&to).iter().map(|f| f.key).collect();
    // The same elements the drag showed: they fly from the pointer to their place.
    assert_eq!(keys, shown);
    assert!(rt.find(&format!("file-{}", keys[1])).is_some());
    let mut up = vec![];
    while let Ok(c) = rx.try_recv() {
        match c {
            Command::Attach(key, path, false) => up.push((key, path)),
            Command::Post(..) => panic!("a drop never sends"),
            _ => (),
        }
    }
    assert_eq!(
        up,
        vec![(keys[0], paths[0].clone()), (keys[1], paths[1].clone())]
    );
    // Sent before the last one is up: it goes as soon as it is.
    let file = |id: &str, name: &str| json!({"id":id,"name":name,"mediaType":"image/png","bytes":10,"width":1200,"height":800});
    rt.update(|s, _| s.apply(Event::Attached(keys[0], Ok(file("fil-a", "checkout.png")))));
    press(&mut rt, "send-message-a1");
    let posted = |rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>| {
        std::iter::from_fn(|| rx.try_recv().ok()).find_map(|c| match c {
            Command::Post(a, _, body) => Some((a, body)),
            _ => None,
        })
    };
    assert!(posted(&mut rx).is_none());
    rt.update(|s, _| s.apply(Event::Attached(keys[1], Ok(file("fil-b", "notes.md")))));
    let (action, body) = posted(&mut rx).expect("sent once the files are up");
    assert_eq!(body["files"], json!(["fil-a", "fil-b"]));
    assert_eq!(body["body"], "");
    rt.update(|s, _| s.apply(Event::Posted(action, Ok(json!({"seq":7})))));
    settle_files(&mut rt);
    assert!(rt.state.waiting(&to).is_empty());
    let sent = rt.state.messages.iter().find(|m| m["seq"] == 7).unwrap();
    assert_eq!(rows(&sent["files"]).len(), 2);
    assert!(rt.find("heard-a1-7-files/fil-a/content").is_some());
    std::fs::remove_dir_all(dir).unwrap();
}
#[test]
fn a_file_that_cannot_go_says_why_and_the_others_still_do() {
    let mut rx = None;
    let mut rt = thread_with(&mut rx);
    let mut rx = rx.unwrap();
    let (dir, mut paths) = some_files(&["one.png"]);
    let big = dir.join("recording.mov");
    std::fs::File::create(&big)
        .unwrap()
        .set_len(files::MOST_BYTES + 1)
        .unwrap();
    paths.push(big);
    let to = ("r1".to_owned(), "a1".to_owned());
    rt.update(|s, _| s.attach(("r1".into(), "a1".into()), &paths));
    settle_files(&mut rt);
    let all = rt.state.waiting(&to).to_vec();
    assert!(matches!(&all[1].state, files::Sent::No(why) if why == "Over 100 MB"));
    rt.update(|s, _| {
        s.apply(Event::Attached(
            all[0].key,
            Ok(json!({"id":"fil-a","name":"one.png","mediaType":"image/png"})),
        ))
    });
    rt.update(|s, _| s.message("a1"));
    let body = std::iter::from_fn(|| rx.try_recv().ok())
        .find_map(|c| match c {
            Command::Post(Action::Message(..), _, body) => Some(body),
            _ => None,
        })
        .unwrap();
    assert_eq!(body["files"], json!(["fil-a"]));
    // One by itself has nothing to send, and can be taken away.
    let (key, first) = (all[1].key, all[0].key);
    rt.update(|s, _| s.detach(&("r1".into(), "a1".into()), first));
    settle_files(&mut rt);
    assert!(!rt.state.sendable(&to, " "));
    press(&mut rt, &format!("detach-{key}"));
    assert!(rt.state.waiting(&to).is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}
#[test]
fn files_held_over_a_thread_open_it_and_passing_over_does_not() {
    let mut rx = None;
    let mut rt = thread_with(&mut rx);
    let mut rx = rx.unwrap();
    let hold = |rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>| {
        std::iter::from_fn(|| rx.try_recv().ok())
            .filter_map(|c| match c {
                Command::Hold(n) => Some(n),
                _ => None,
            })
            .last()
            .unwrap()
    };
    rt.update(|s, _| s.hold_over(Some(("r2".into(), String::new()))));
    let first = hold(&mut rx);
    rt.update(|s, _| s.hold_over(None));
    rt.update(|s, _| s.apply(Event::Held(first)));
    assert_eq!(rt.state.run, "r1");
    rt.update(|s, _| s.hold_over(Some(("r2".into(), String::new()))));
    let second = hold(&mut rx);
    rt.update(|s, _| s.apply(Event::Held(second)));
    assert_eq!(rt.state.run, "r2");
}
#[test]
fn the_rest_of_many_files_opens_in_a_gallery_where_they_can_be_taken_out() {
    let mut rx = None;
    let mut rt = thread_with(&mut rx);
    let names: Vec<String> = (0..14).map(|i| format!("{i:02}.png")).collect();
    let (dir, paths) = some_files(&names.iter().map(String::as_str).collect::<Vec<_>>());
    let to = ("r1".to_owned(), "a1".to_owned());
    rt.update(|s, _| s.attach(("r1".into(), "a1".into()), &paths));
    settle_files(&mut rt);
    press(&mut rt, "files-more");
    let v = rt.state.viewer.as_ref().expect("the gallery");
    assert!(v.grid && v.items.len() == 14 && v.unsent == Some(to.clone()));
    rt.update(|s, _| {
        let path = s.viewer.as_ref().unwrap().items[0].path.clone();
        s.take_out(&path)
    });
    settle_files(&mut rt);
    assert_eq!(rt.state.waiting(&to).len(), 13);
    press(&mut rt, "viewer-tile-1");
    assert!(
        rt.state
            .viewer
            .as_ref()
            .is_some_and(|v| !v.grid && v.at == 1)
    );
    press(&mut rt, "viewer-grid-open");
    assert!(rt.state.viewer.as_ref().unwrap().grid);
    press(&mut rt, "viewer-close");
    // The pictures fly back over the thread, which can be used meanwhile.
    assert!(rt.state.viewer.is_none() && rt.state.leaving.is_some());
    press(&mut rt, "files-more");
    assert!(rt.state.viewer.is_some() && rt.state.leaving.is_none());
    press(&mut rt, "viewer-close");
    rt.update(|s, _| s.apply(Event::Shut));
    assert!(rt.state.leaving.is_none());
    std::fs::remove_dir_all(dir).unwrap();
}
#[test]
fn a_goal_can_be_only_files_and_the_thread_shows_no_made_up_words() {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut s = State::default();
    s.tx = Some(tx);
    s.online = true;
    s.repo_checked = true;

    s.prefs.repo = "/project".into();
    let mut rt = runtime(s, view);
    let (dir, paths) = some_files(&["checkout.png"]);
    rt.drop_files(paths, Some((600., 300.)));
    settle_files(&mut rt);
    let key = rt.state.waiting(&files::goal())[0].key;
    let file = json!({"id":"fil-a","name":"checkout.png","mediaType":"image/png"});
    rt.update(|s, _| s.apply(Event::Attached(key, Ok(file.clone()))));
    rt.frame(1.);
    press(&mut rt, "start");
    let body = std::iter::from_fn(|| rx.try_recv().ok())
        .find_map(|c| match c {
            Command::Post(Action::Start(..), _, body) => Some(body),
            _ => None,
        })
        .unwrap();
    assert_eq!(body["goal"], "Look at checkout.png");
    assert_eq!(body["files"], json!(["fil-a"]));
    assert_eq!(files::said("Look at checkout.png", &[file]), "");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_picture_sent_before_it_was_read_still_shows_and_stays_when_its_thread_opens() {
    let mut rt = runtime(State::default(), view);
    let (dir, paths) = some_files(&["checkout.png"]);
    let to = files::goal();
    rt.update(|s, _| s.attach(to.clone(), &paths));
    let key = rt.state.waiting(&to)[0].key;
    let file = json!({"id":"fil-a","name":"checkout.png","mediaType":"image/png"});
    let sent = files::content(&file);
    // The upload is quicker than reading the picture.
    rt.update(|s, _| s.apply(Event::Attached(key, Ok(file.clone()))));
    let pixels = rune::Pixels::new();
    pixels.set(1, 1, vec![255; 4]);
    let own = paths[0].to_string_lossy().into_owned();
    rt.update(|s, _| s.apply(Event::Preview(own, false, Ok(pixels))));
    assert!(rt.state.pictures[&sent].is_ready());
    rt.update(|s, _| s.forget_details());
    assert!(rt.state.pictures[&sent].is_ready());
    std::fs::remove_dir_all(dir).unwrap();
}
#[test]
fn a_new_tab_takes_dropped_files() {
    let mut rt = thread_with(&mut None);
    press(&mut rt, "split-right");
    settle_files(&mut rt);
    let id = rt.state.panes.tabs.keys().next().unwrap().clone();
    let (dir, paths) = some_files(&["notes.md"]);
    let at = rt.find(&format!("tab-goal-{id}")).unwrap();
    rt.drop_files(paths, Some((at.0, at.1 - 60.)));
    settle_files(&mut rt);
    assert_eq!(rt.state.waiting(&files::tab(&id)).len(), 1);
    std::fs::remove_dir_all(dir).unwrap();
}

/// A project on this Mac whose skills are known.
fn skilled() -> State {
    let mut s = State::default();
    s.online = true;
    s.prefs.finished = true;
    s.prefs.repo = "/work/atlas".into();
    s.repo_checked = true;
    s.skills.insert(
        "/work/atlas".into(),
        json!([
            {"id":"pay-rules","name":"pay-rules","source":"project","description":"Money"},
            {"id":"old","name":"old","source":"project","description":"","off":true},
            {"id":"animate","name":"animate","source":"user","description":"Motion that pays off"},
            {"id":"expo:build","name":"expo:build","plugin":"expo","source":"plugin","description":""},
            {"id":"expo:ship","name":"expo:ship","plugin":"expo","source":"plugin","description":""},
        ]),
    );
    s
}
fn typed(rt: &mut Runtime<State>, t: &str) {
    for c in t.chars() {
        rt.key(KeyEvent {
            key: if c == '\n' {
                Key::Enter
            } else {
                Key::Text(c.to_string())
            },
            mods: Mods::default(),
        });
        rt.frame(1. / 60.);
    }
    rt.frame(1.);
}
#[test]
fn a_slash_picks_a_skill_and_the_goal_carries_it() {
    let mut s = skilled();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = runtime(s, view);
    press(&mut rt, "goal");
    // A path and a price are only text.
    typed(&mut rt, "read /usr/bin for $5 ");
    assert!(rt.find("skill-menu").is_none());
    typed(&mut rt, "with /pay");
    assert!(rt.find("skill-menu").is_some());
    // The name comes before a word in a description.
    typed(&mut rt, "\n");
    assert!(rt.find("skill-menu").is_none());
    assert_eq!(view::skills::picked(&rt.state.goal), ["pay-rules"]);
    typed(&mut rt, "now");
    assert_eq!(
        view::skills::said(&rt.state.goal),
        "read /usr/bin for $5 with /pay-rules now"
    );
    rt.state.start();
    let sent = std::iter::from_fn(|| rx.try_recv().ok())
        .find_map(|c| match c {
            Command::Post(_, path, data) if path == "runs" => Some(data),
            _ => None,
        })
        .expect("the goal was sent");
    assert_eq!(sent["skills"], json!(["pay-rules"]));
    assert_eq!(sent["goal"], "read /usr/bin for $5 with /pay-rules now");
}
#[test]
fn plugins_open_in_place_and_escape_leaves_the_slash() {
    let mut rt = runtime(skilled(), view);
    press(&mut rt, "goal");
    typed(&mut rt, "/");
    let key = |rt: &mut Runtime<State>, key| {
        rt.key(KeyEvent {
            key,
            mods: Mods::default(),
        });
        rt.frame(1.);
    };
    // pay-rules, animate, the plugin, and the one that is off.
    key(&mut rt, Key::Down);
    key(&mut rt, Key::Down);
    key(&mut rt, Key::Enter);
    key(&mut rt, Key::Enter);
    assert_eq!(view::skills::picked(&rt.state.goal), ["expo:build"]);
    // The label is the id, so nothing about whose it is gets lost.
    assert_eq!(view::skills::said(&rt.state.goal).trim(), "/expo:build");
    typed(&mut rt, "/");
    assert!(rt.find("skill-menu").is_some());
    key(&mut rt, Key::Escape);
    assert!(rt.find("skill-menu").is_none());
    assert!(rt.state.goal.text.ends_with('/'));
    // Nothing found: Return is the box's own again.
    typed(&mut rt, "zzz");
    assert!(rt.find("skill-0").is_none());
}
#[test]
fn a_skill_is_turned_off_for_the_project() {
    let mut s = skilled();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = runtime(s, view);
    press(&mut rt, "goal");
    typed(&mut rt, "/old\n");
    let on = std::iter::from_fn(|| rx.try_recv().ok()).find_map(|c| match c {
        Command::Post(_, path, data) if path == "skills" => Some(data),
        _ => None,
    });
    assert_eq!(
        on,
        Some(json!({"repo":"/work/atlas","id":"old","off":false}))
    );
    // It is only turned on: picking it is another press.
    assert!(view::skills::picked(&rt.state.goal).is_empty());
}
#[test]
fn a_member_keeps_the_skills_they_always_use() {
    let mut s = skilled();
    s.page = Page::Member;
    s.member = "nova".into();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.apply(Event::Data(
        Query::Profile("/work/atlas".into(), "nova".into(), ""),
        Ok(json!({"rev":"1","profile":{"name":"nova"},"fields":[
            {"id":"skills","type":"list","label":"Always uses","value":"[\"pay-rules\"]","display":"pay-rules","choices":[],"editable":true}
        ]})),
    ));
    let mut rt = runtime(s, view);
    assert!(rt.find("always-pay-rules").is_some());
    press(&mut rt, "always-add");
    typed(&mut rt, "ani\n");
    let sent = std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|c| match c {
            Command::Post(_, path, data) if path.starts_with("profiles/nova") => Some(data),
            _ => None,
        })
        .last()
        .expect("the choice was saved");
    assert_eq!(
        sent["values"]["skills"],
        json!("[\"pay-rules\",\"animate\"]")
    );
    assert!(rt.find("skill-menu").is_none());
}

#[test]
fn tool_calls_show_only_when_asked_for() {
    let words = |rt: &Runtime<State>| -> Vec<String> {
        rt.elements()
            .into_iter()
            .filter_map(|e| e.text)
            .map(|t| t.to_string())
            .collect()
    };
    let mut rt = runtime(long_thread(0), view);
    let mut read = |n: u64, path: &str| {
        let mut v = call(n, "done", &format!("Read {path}"));
        v["tool"]["kind"] = json!("read");
        feed(&mut rt, v)
    };
    read(1, "/w/.claude/skills/fruit-card/scripts/stamp.sh");
    read(2, "/w/.claude/skills/fruit-card/style.md");
    feed(&mut rt, call(3, "done", "Run bun test"));
    feed(&mut rt, call(4, "open", "Run bun lint"));
    // Nothing technical, and still a word on what it is at.
    assert!(shows(&rt, "Working"));
    let all = words(&rt).join("\n");
    for no in ["Used", "bun", "stamp.sh"] {
        assert!(!all.contains(no), "{no}: {all}")
    }
    rt.update(|s, _| s.prefs.tools = true);
    settle(&mut rt);
    // Reading a skill is one row, by its name.
    assert!(shows(&rt, "Used fruit-card and 2 tools") && shows(&rt, "Running bun lint"));
    press(&mut rt, "tools-a-t1");
    settle(&mut rt);
    let all = words(&rt).join("\n");
    assert!(
        all.contains("bun test") && !all.contains("stamp.sh"),
        "{all}"
    );
}

#[test]
fn a_thread_is_stopped_pinned_named_forked_and_put_away_from_where_it_stands() {
    let mut s = State::default();
    s.prefs.finished = true;
    s.prefs.layout = Layout::Left;
    s.online = true;
    s.runs = ["one", "two"]
        .iter()
        .map(|id| json!({"id":id,"title":id,"state":"running","repo":"/code/atlas","createdAt":"2026-12-28T10:00:00Z"}))
        .collect();
    let crew = |id: &str, lead: &str, helper: &str| {
        json!([
            {"id":format!("{id}-lead"),"title":id,"titleSource":"user","profile":"planner","status":lead,"updatedAt":"2026-12-28T10:00:00Z"},
            {"id":format!("{id}-kid"),"title":"kid","parent":format!("{id}-lead"),"depth":1,"profile":"reviewer","status":helper,"updatedAt":"2026-12-28T10:00:00Z"}
        ])
    };
    for (id, helper) in [("one", "running"), ("two", "done")] {
        s.open(id.into());
        s.apply(Event::Data(
            Query::Agents(id.into()),
            Ok(crew(id, "done", helper)),
        ));
    }
    s.attend("one", "one-lead");
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut rt = Runtime::new(s, view, (1300., 860.), Env::new(true, 2.));
    settle(&mut rt);
    let mut posted = move || {
        let mut out = vec![];
        while let Ok(c) = rx.try_recv() {
            if let Command::Post(a, path, v) = c {
                out.push((a, path, v))
            }
        }
        out
    };
    let marked =
        |rt: &Runtime<State>, w: &str| rt.elements().iter().any(|e| e.label.as_deref() == Some(w));

    // A review is still going, so the thread is working and nothing in it reads as done.
    assert!(marked(&rt, "Working") && !shows(&rt, "1 done"));
    // With nothing written the button stops everyone; writing brings Send back.
    assert!(rt.find("send-message-one-lead").is_none());
    let draft = ("one".to_owned(), "one-lead".to_owned());
    let to = draft.clone();
    rt.update(move |s, _| {
        s.drafts.insert(to, TextEdit::new("shorter"));
    });
    settle(&mut rt);
    assert!(rt.find("stop-one-lead").is_none() && rt.find("send-message-one-lead").is_some());
    rt.update(move |s, _| {
        s.drafts.insert(draft, TextEdit::default());
    });
    settle(&mut rt);
    press(&mut rt, "stop-one-lead");
    assert_eq!(posted()[0].1, "runs/one/cancel");
    assert_eq!(rt.state.page, Page::Run);
    // It ended by itself meanwhile: that is no error.
    rt.update(|s, _| {
        s.apply(Event::Posted(
            Action::Control,
            Err("nothing to cancel: one has ended".into()),
        ))
    });
    assert!(rt.state.error.is_empty() && rt.state.stopping.is_none());
    // A helper is stopped alone.
    rt.update(|s, _| s.stop("one-kid"));
    assert_eq!(posted()[0].1, "runs/one/agents/one-kid/cancel");
    rt.update(move |s, _| {
        s.apply(Event::Posted(Action::Control, Ok(json!({}))));
        s.apply(Event::Data(
            Query::Agents("one".into()),
            Ok(crew("one", "cancelled", "cancelled")),
        ))
    });
    settle(&mut rt);
    assert!(rt.find("stop-one-lead").is_none() && !marked(&rt, "Working"));

    // Its menu, opened over the list without moving it.
    let at = rt.find("project-one");
    press(&mut rt, "more-two");
    assert!(rt.find("thread-stop").is_none() && rt.find("project-one") == at);
    press(&mut rt, "thread-pin");
    assert_eq!(rt.state.prefs.pinned, ["two"]);
    assert!(shows(&rt, "Pinned"));
    press(&mut rt, "more-two");
    press(&mut rt, "thread-unread");
    assert!(rt.state.unread("two") && marked(&rt, "New"));
    press(&mut rt, "project-two");
    assert!(!rt.state.unread("two"));

    // Named in its own row: Escape leaves it, Return keeps it.
    press(&mut rt, "more-two");
    press(&mut rt, "thread-rename");
    assert!(rt.find("thread-name").is_some() && rt.state.page == Page::Run);
    let escape = KeyEvent {
        key: Key::Escape,
        mods: Default::default(),
    };
    rt.update(|s, tx| assert!(key(s, &escape, tx)));
    settle(&mut rt);
    assert!(posted().is_empty() && rt.find("thread-name").is_none());
    press(&mut rt, "more-two");
    press(&mut rt, "thread-rename");
    rt.update(|s, _| {
        s.rename = TextEdit::new("legal");
        s.name_done()
    });
    let sent = posted();
    assert_eq!(
        (sent[0].1.as_str(), &sent[0].2),
        ("runs/two/agents/two-lead/title", &json!({"title":"legal"}))
    );
    rt.update(|s, _| s.apply(Event::Posted(Action::Rename, Ok(json!({})))));
    settle(&mut rt);

    // Forked beside itself, knowing it.
    press(&mut rt, "more-two");
    press(&mut rt, "thread-fork");
    assert!(
        rt.state
            .panes
            .tabs
            .values()
            .any(|t| t.fork && t.run == "two")
    );

    // Archived at once, and back with Undo.
    press(&mut rt, "more-two");
    press(&mut rt, "thread-archive");
    let (action, path, _) = posted().remove(0);
    assert_eq!(path, "runs/two/archive");
    rt.update(move |s, _| s.apply(Event::Posted(action, Ok(json!({})))));
    settle(&mut rt);
    assert_eq!(rt.state.page, Page::Home);
    assert!(rt.find("project-two").is_none());
    press(&mut rt, "bring-back");
    assert_eq!(posted()[0].1, "runs/two/restore");
}

#[test]
fn an_answer_is_copied_and_only_the_newest_is_gone_on_from() {
    let mut s = State::default();
    s.prefs.finished = true;
    project(&mut s, "r", &["a"]);
    let say = |i: u64, t: &str| json!({"id":format!("i{i}"),"rev":1,"order":i,"at":"01","kind":"say","status":"done","text":t});
    s.apply(Event::Data(
        Query::Thread("r".into(), "a".into(), None),
        Ok(json!({"items":[say(1, "First."), say(2, "Second.")],"cursor":2})),
    ));
    let mut rt = Runtime::new(s, view, (1200., 800.), Env::new(true, 2.));
    settle(&mut rt);
    let keys: Vec<String> = rt
        .elements()
        .iter()
        .filter_map(|e| e.key.clone())
        .filter(|k| k.starts_with("copy-") || k.starts_with("fork-"))
        .map(|k| k.to_string())
        .collect();
    assert_eq!(
        keys.iter().filter(|k| k.starts_with("copy-")).count(),
        2,
        "{keys:?}"
    );
    assert_eq!(
        keys.iter().filter(|k| k.starts_with("fork-")).count(),
        1,
        "{keys:?}"
    );
    let first = keys
        .iter()
        .find(|k| k.starts_with("copy-"))
        .unwrap()
        .clone();
    let (x, y) = rt.find(&first).unwrap();
    rt.pointer_move(x, y);
    settle(&mut rt);
    press(&mut rt, &first);
    assert!(rt.state.copied.is_some());
    let fork = keys
        .iter()
        .find(|k| k.starts_with("fork-"))
        .unwrap()
        .clone();
    let (x, y) = rt.find(&fork).unwrap();
    rt.pointer_move(x, y);
    settle(&mut rt);
    press(&mut rt, &fork);
    assert!(rt.state.panes.tabs.values().any(|t| t.fork));
}

fn words_on(rt: &Runtime<State>) -> Vec<String> {
    rt.elements()
        .into_iter()
        .filter_map(|e| e.text.map(|t| t.to_string()))
        .collect()
}
#[test]
fn a_finished_thread_ends_with_one_card_that_says_what_it_can_prove() {
    let see = |name: &str| {
        let mut rt = Runtime::new(scene(name), view, (1280., 1100.), Env::new(true, 2.));
        settle(&mut rt);
        rt
    };
    let has = |rt: &Runtime<State>, w: &str| words_on(rt).iter().any(|t| t.contains(w));
    let rt = see("result");
    for words in [
        "6 files changed",
        "page.tsx",
        "3 more",
        "Reviewed by Themis, checks passed",
        "Not checked: a payment with a real card",
        "Open pull request",
    ] {
        assert!(has(&rt, words), "{words}: {:?}", words_on(&rt));
    }
    assert_eq!(
        words_on(&rt)
            .iter()
            .filter(|t| *t == "6 files changed")
            .count(),
        1
    );
    let (_, said) = rt.find("result-r1").unwrap();
    assert!(said > 200.);
    // One file is called by its name, and where it can't be sent there is no dead button.
    let rt = see("result-one");
    assert!(has(&rt, "MEDLAR.md") && has(&rt, "feat/checkout"));
    assert!(!has(&rt, "Open pull request") && !has(&rt, "files changed"));
    // Sent: the same card says so.
    let rt = see("result-open");
    assert!(has(&rt, "Pull request #42 is open") && has(&rt, "View it"));
    assert!(!has(&rt, "Open pull request"));
    // The base changed the same file.
    let rt = see("result-clash");
    assert!(has(&rt, "page.tsx changed on main too") && has(&rt, "Bring it up to date"));
    assert!(!has(&rt, "Open pull request"));
    // What isn't in it, without what another try did or what was called off.
    let rt = see("result-part");
    assert!(has(&rt, "Google Pay isn’t in this"));
    assert!(!has(&rt, "Payment form isn’t") && !has(&rt, "Old try"));
    // Many files are told by folder.
    let rt = see("result-swarm");
    assert!(has(&rt, "52 files changed") && has(&rt, "src") && !has(&rt, "part-51.ts"));
    // Nothing changed, no card.
    let mut s = scene("result");
    s.take_result(
        "r1".into(),
        json!({"state":"no-changes","compare":{"files":[],"filesTotal":0}}),
    );
    let mut rt = Runtime::new(s, view, (1280., 1100.), Env::new(true, 2.));
    settle(&mut rt);
    assert!(rt.find("result-r1").is_none());
}
#[test]
fn a_line_of_the_changes_is_asked_about_and_goes_to_whoever_wrote_it() {
    let mut s = scene("result-review");
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.pins.clear();
    let place = ("r1".to_owned(), "a1".to_owned());
    let mut rt = Runtime::new(s, view, (1400., 1000.), Env::new(true, 2.));
    settle(&mut rt);
    assert!(words_on(&rt).iter().any(|t| t == "card.ts, line 13"));
    assert!(
        words_on(&rt)
            .iter()
            .any(|t| t.contains("Alba: Checks the card"))
    );
    press(&mut rt, "line-6");
    assert_eq!(rt.state.pins[&place].line, 14);
    let mut d = TextEdit::new("why this rule?");
    d.set_caret(3);
    rt.state.drafts.insert(place.clone(), d);
    rt.state.message("a1");
    let body = loop {
        if let Command::Post(_, path, data) = rx.try_recv().unwrap()
            && path.ends_with("/messages")
        {
            break data;
        }
    };
    // To that very agent: another of the same profile didn't write it.
    assert_eq!(body["tag"], json!(["a2"]), "{body}");
    let sent = body["body"].as_str().unwrap();
    assert!(
        sent.starts_with("@Alba, about line 14 of `src/pay/card.ts` (`if (!luhn"),
        "{sent}"
    );
    assert!(sent.ends_with(": why this rule?"));
    // Still there until it is sent, then gone, even when something else is being written by then.
    assert!(rt.state.pins.contains_key(&place));
    rt.state
        .drafts
        .insert(place.clone(), TextEdit::new("and then"));
    rt.state.apply(Event::Posted(
        Action::Message(
            "r1".into(),
            "a1".into(),
            "why this rule?".into(),
            Default::default(),
        ),
        Ok(json!({"seq":2})),
    ));
    assert!(!rt.state.pins.contains_key(&place));
    press(&mut rt, "review-close");
    assert!(rt.state.review.is_none());
}
#[test]
fn the_card_keeps_up_with_the_work_and_keeps_what_was_said_of_it() {
    let mut s = scene("result");
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    let mut asked = |s: &mut State| {
        s.load_results();
        let n = std::iter::from_fn(|| rx.try_recv().ok())
            .filter(|c| matches!(c, Command::Get(Query::Goal(_))))
            .count();
        s.pending.clear();
        n
    };
    asked(&mut s);
    assert_eq!(asked(&mut s), 0);
    // A teammate went on by themselves: the thread says the same, the work may not.
    let alba = s
        .roster
        .get_mut("r1")
        .and_then(|c| c.iter_mut().find(|a| a["id"] == "a2"))
        .unwrap();
    alba["updatedAt"] = json!("99");
    if let Some(a) = s.agents.iter_mut().find(|a| a["id"] == "a2") {
        a["updatedAt"] = json!("99")
    }
    assert_eq!(asked(&mut s), 1);
    assert_eq!(asked(&mut s), 0);
    // What can't be read is asked for again, later, and what was read before stays.
    s.result_failed("r1".into());
    assert_eq!(asked(&mut s), 0);
    let files = s.result("r1")["compare"]["files"].clone();
    s.take_result(
        "r1".into(),
        json!({"state":"ready","compare":{"files":[],"filesTotal":0,"error":"timeout"}}),
    );
    assert_eq!(s.result("r1")["compare"]["files"], files);
    s.unread_results.insert(
        "r1".into(),
        std::time::Instant::now() - std::time::Duration::from_secs(30),
    );
    assert_eq!(asked(&mut s), 1);
    // She only answered a question since: what she said of her work still stands.
    let not_checked = |s: &State| {
        crate::view::proof(s, "r1")
            .iter()
            .any(|(t, _)| t.starts_with("Not checked"))
    };
    assert!(not_checked(&s));
    let mut was = Value::Null;
    for crew in [&mut s.agents, s.roster.get_mut("r1").unwrap()] {
        for a in crew.iter_mut().filter(|a| a["id"] == "a2") {
            was = a["result"]["typed"]["value"].take()
        }
    }
    assert!(!not_checked(&s));
    s.items.get_mut("a1").unwrap().push(
        json!({"id":"h9","kind":"handoff","at":"10","child":{"agentId":"a2","handback":was}}),
    );
    assert!(not_checked(&s));
    // Work nobody handed in was seen by nobody.
    let mut goal = s.result("r1").clone();
    goal["landed"] = json!([]);
    s.take_result("r1".into(), goal);
    assert_eq!(
        crate::view::proof(&s, "r1")[..2],
        [
            ("Nobody reviewed it".to_owned(), false),
            ("No checks ran".to_owned(), false)
        ]
    );
}
#[test]
fn a_pull_request_for_part_of_the_work_is_asked_about_on_the_card() {
    let mut s = scene("result-part");
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.online = true;
    s.busy = false;
    let mut rt = Runtime::new(s, view, (1280., 1100.), Env::new(true, 2.));
    settle(&mut rt);
    let mut posted = |rt: &mut Runtime<State>| {
        press(rt, "result-pr-r1");
        std::iter::from_fn(|| rx.try_recv().ok()).find_map(|c| match c {
            Command::Post(_, p, d) if p == "runs/r1/pull-request" => Some(d),
            _ => None,
        })
    };
    assert_eq!(posted(&mut rt), None);
    assert!(words_on(&rt).iter().any(|t| t == "Open it anyway"));
    assert_eq!(posted(&mut rt), Some(json!({"stopped":true})));
}

#[test]
fn words_written_on_a_page_that_is_left_while_saving_are_saved_next() {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut s = State::default();
    s.tx = Some(tx);
    s.online = true;
    s.prefs.repo = "/project".into();
    s.edit_member("nova".into());
    s.apply(Event::Data(
        Query::Profile("/project".into(), "nova".into(), "/soul"),
        Ok(json!({"kind":"file","text":"You are Nova.","rev":"r1","from":null,"editable":true,"waiting":false,"blocked":false})),
    ));
    s.soul = TextEdit::new("You are Nova, who doubts.");
    s.busy = true;
    s.go(Page::Home);
    let posts =
        |rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>| -> Vec<(Action, String, Value)> {
            std::iter::from_fn(|| rx.try_recv().ok())
                .filter_map(|c| match c {
                    Command::Post(a, p, v) => Some((a, p, v)),
                    _ => None,
                })
                .collect()
        };
    assert!(posts(&mut rx).is_empty());
    s.apply(Event::Posted(Action::Connect, Err("no".into())));
    let next = posts(&mut rx);
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].2["text"], "You are Nova, who doubts.");
    // The page is open again meanwhile: it shows what was saved, and doesn't put the old words back.
    s.edit_member("nova".into());
    s.apply(Event::Data(
        Query::Profile("/project".into(), "nova".into(), "/soul"),
        Ok(json!({"kind":"file","text":"You are Nova.","rev":"r1","from":null,"editable":true,"waiting":false,"blocked":false})),
    ));
    s.apply(Event::Posted(
        next[0].0.clone(),
        Ok(json!({"kind":"file","text":"You are Nova, who doubts.","rev":"r2","from":null,"editable":true,"waiting":false,"blocked":false})),
    ));
    assert_eq!(s.soul.text, "You are Nova, who doubts.");
    assert!(posts(&mut rx).is_empty());
}

#[test]
fn a_long_list_of_warnings_opens_on_a_press() {
    let mut rt = Runtime::new(
        scene("handback-many"),
        view,
        (1200., 1000.),
        Env::new(true, 2.),
    );
    settle(&mut rt);
    let sample = "The prices are samples: basket $14, flat $55";
    assert!(shows(&rt, "4 more to look at") && !shows(&rt, sample));
    // What failed is never folded away.
    assert!(shows(&rt, "1 check failed"));
    let v = rt.state.items["a1"][1].clone();
    let key = format!("warned-item-a1-{}", field(&v, "id"));
    press(&mut rt, &key);
    settle(&mut rt);
    assert!(shows(&rt, sample) && shows(&rt, "Show fewer"));
}

#[test]
fn a_helpers_brief_starts_with_what_it_is_for() {
    let mut rt = Runtime::new(scene("brief"), view, (1100., 800.), Env::new(true, 2.));
    settle(&mut rt);
    assert!(shows(&rt, "Show the whole brief"));
    press(&mut rt, "task-a3");
    settle(&mut rt);
    assert!(shows(&rt, "Show less"));
}

#[test]
fn two_projects_with_one_name_are_told_apart() {
    let mut s = scene("start");
    s.known = json!({"projects":[{"path":"/a/fig","repo":"/c/1/fig.git","folder":true},{"path":"/b/fig","repo":"/c/2/fig.git","folder":true}]});
    // The third one's folder is gone.
    s.runs = [1, 2, 3]
        .map(|n| json!({"id":format!("r{n}"),"projectId":format!("p{n}"),"repo":format!("/c/{n}/fig.git"),"state":"done","label":"figs"}))
        .into();
    s.select_repo("/a/fig".into());
    let mut rt = Runtime::new(s, view, (1100., 800.), Env::new(true, 2.));
    settle(&mut rt);
    let rows = |rt: &Runtime<State>| {
        let of = |e: &rune::ElementInfo| {
            (
                e.key.clone().unwrap_or_default(),
                e.fill == crate::view::veil(0.10),
            )
        };
        rt.elements()
            .iter()
            .map(of)
            .filter(|r| {
                r.0.starts_with("folder-")
                    && !r.0.starts_with("folder-new")
                    && !r.0.starts_with("folder-group")
            })
            .collect::<Vec<_>>()
    };
    let on = |k: &str, on: bool| (k.to_owned(), on);
    assert_eq!(
        rows(&rt),
        [
            on("folder-p1", true),
            on("folder-p2", false),
            on("folder-p3", false)
        ]
    );
    press(&mut rt, "folder-new-p2");
    settle(&mut rt);
    assert_eq!(rt.state.prefs.repo, "/b/fig");
}
#[test]
fn a_page_kept_beside_the_users_own_is_the_one_that_opens() {
    let s = scene("folder-kept");
    let path = crate::view::result::page_path(s.result("r1"));
    assert_eq!(path.as_deref(), Some("/me/recipes/index (new).html"));
}
fn calls(
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>,
) -> Vec<(view::artifact::Call, &'static str, String, Value)> {
    std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|c| match c {
            Command::Call(call, method, path, body) => Some((call, method, path, body)),
            _ => None,
        })
        .collect()
}
#[test]
fn a_key_is_given_from_the_thread_and_forgotten_here() {
    use view::artifact::Call;
    let (mut rt, mut rx) = staged("vault-ask");
    assert!(shows(&rt, "Sends email, only through api.resend.com"));
    assert!(shows(&rt, "Only in atlas"));
    press(&mut rt, "key-yes-vka-1");
    assert!(calls(&mut rx).is_empty(), "nothing to save yet");
    let (mut rt, mut rx) = staged("vault-typed");
    let secret = "re_made_up_key_1234567890";
    assert!(!shows(&rt, secret), "what is pasted never shows");
    press(&mut rt, "key-where-vka-1");
    assert!(shows(&rt, "In every project"));
    press(&mut rt, "key-yes-vka-1");
    press(&mut rt, "key-yes-vka-1");
    let sent = calls(&mut rx);
    assert_eq!(sent.len(), 1);
    assert_eq!(
        (sent[0].1, sent[0].2.as_str()),
        ("POST", "vault/asks/vka-1")
    );
    assert_eq!(
        sent[0].3,
        json!({"allow":true,"value":secret,"everywhere":true})
    );
    // Refused: it says why and keeps what was pasted. Saved: it is gone from here.
    rt.update(|s, _| {
        s.apply(Event::Called(
            Call::Vault("vka-1".into()),
            Err("That’s too short to be a key.".into()),
        ))
    });
    rt.frame(1. / 60.);
    assert!(shows(&rt, "That’s too short to be a key."));
    assert!(rt.state.vault.typed.contains_key("vka-1"));
    rt.update(|s, _| s.apply(Event::Called(Call::Vault("vka-1".into()), Ok(json!({})))));
    assert!(rt.state.vault.typed.is_empty());
    let (mut rt, mut rx) = staged("vault-widen");
    assert!(shows(&rt, "Also through api.eu.resend.com"));
    assert!(rt.find("key-vka-1").is_none(), "no key to paste again");
    press(&mut rt, "key-yes-vka-1");
    assert_eq!(calls(&mut rx)[0].3, json!({"allow":true}));
    // The card says all that allowing it does.
    rt.update(|s, _| s.vault.asks[0]["state"] = json!("asked"));
    rt.update(|s, _| s.vault.keys[0]["projects"] = json!(["/me/other"]));
    rt.frame(1. / 60.);
    assert!(shows(&rt, "Also through api.eu.resend.com, and in atlas"));
    let (mut rt, _) = staged("vault-replace");
    assert!(shows(
        &rt,
        "Resend refused the last one. Only through api.resend.com"
    ));
    assert!(shows(&rt, "Selene uses it without seeing it"));
    rt.update(|s, _| {
        s.vault.keys[0]["readable"] = json!(true);
        s.vault.keys[0]["refusedAt"] = Value::Null
    });
    rt.frame(1. / 60.);
    assert!(shows(&rt, "Selene will be able to read this one"));
    assert!(shows(
        &rt,
        "Selene says the last one stopped working. Only through api.resend.com"
    ));
    let (mut rt, mut rx) = staged("vault-reads");
    assert!(shows(&rt, "Selene will be able to read this one"));
    press(&mut rt, "key-no-vka-1");
    assert_eq!(calls(&mut rx)[0].3, json!({"allow":false}));
    let (rt, _) = staged("vault-done");
    assert!(shows(&rt, "Resend key saved") && shows(&rt, "Selene saved a Stripe webhook key"));
}
#[test]
fn a_key_in_a_message_waits_and_is_saved_in_its_place() {
    use view::{artifact::Call, vault::spot};
    for no in [
        "re_export_everything_from_here_please",
        "see re_1",
        "sk-ant-",
        "https://api.resend.com/emails",
        "the re_Render_Loop_In_The_Composer is slow",
        "",
    ] {
        assert!(spot(no).is_none(), "{no}");
    }
    let key = "re_Ab12Cd34Ef56Gh78Ij90_4kQ";
    for yes in [
        format!("RESEND_API_KEY=\"{key}\""),
        format!("it is {key}."),
        format!("({key})"),
    ] {
        assert_eq!(spot(&yes).unwrap().0, key);
    }
    let (mut rt, mut rx) = staged("vault-caught");
    let posts = |rx: &mut _| posted(rx).map(|p| p.1["body"].clone());
    assert!(shows(&rt, "That’s a key  re_••••••••4kQ"));
    assert!(posts(&mut rx).is_none(), "nothing was sent");
    rt.update(|s, _| {
        s.known = json!({"projects":[{"path":"/me/atlas","name":"atlas","repo":"https://github.com/acme/atlas.git"}]})
    });
    press(&mut rt, "key-save-it");
    let sent = calls(&mut rx);
    assert_eq!((sent[0].1, sent[0].2.as_str()), ("POST", "vault/keys"));
    assert_eq!(sent[0].3["value"], key);
    assert_eq!(sent[0].3["sites"], json!(["api.resend.com"]));
    rt.update(|s, _| s.apply(Event::Called(Call::Vault("caught".into()), Ok(json!({})))));
    let said = posts(&mut rx).unwrap();
    assert_eq!(
        said,
        "use this for the emails (my Resend key, saved in the vault)"
    );
    let (mut rt, mut rx) = staged("vault-caught");
    press(&mut rt, "key-send-anyway");
    assert!(posts(&mut rx).unwrap().as_str().unwrap().contains(key));
    assert!(rt.state.vault.caught.is_none());
    // One that is already saved is only replaced when it says so.
    let (mut rt, _) = staged("vault-caught");
    assert!(shows(&rt, "Save it"));
    rt.update(|s, _| s.vault.keys = vec![json!({"id":"resend","name":"Resend","projects":null})]);
    rt.frame(1. / 60.);
    assert!(
        shows(&rt, "You already have a Resend key  re_••••••••4kQ") && shows(&rt, "Replace it")
    );
    // Where there is no place to offer it, it stays unsent once.
    rt.update(|s, _| {
        assert!(s.has_key(&format!("use {key}")) && s.error.contains("Resend key"));
        assert!(!s.has_key(&format!("use {key}")) && !s.has_key("no key here"));
    });
    // A new thread, too.
    let (rt, mut rx) = staged("vault-caught-home");
    assert!(rt.find("caught-key").is_some() && posted(&mut rx).is_none());
    // With no project yet, the one that is made gets the key.
    let mut s = rt.state;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    s.tx = Some(tx);
    s.prefs.repo.clear();
    let mut rt = Runtime::new(s, view, (1280., 1400.), Env::new(true, 2.));
    rt.frame(0.);
    press(&mut rt, "key-save-it");
    assert_eq!(calls(&mut rx)[0].3["projects"], json!([]));
    rt.update(|s, _| {
        s.apply(Event::Called(Call::Vault("caught".into()), Ok(json!({}))));
        s.prefs.repo = "/me/figs".into();
        s.repo_checked = true;
        s.busy = false;
        s.key_joins()
    });
    let sent = calls(&mut rx);
    let last = sent.last().unwrap();
    assert_eq!((last.1, last.2.as_str()), ("PATCH", "vault/keys/resend"));
    assert_eq!(last.3, json!({"projects":["/me/figs"]}));
}
#[test]
fn keys_are_added_replaced_and_removed_in_settings() {
    let (mut rt, mut rx) = staged("vault-keys");
    assert!(shows(&rt, "Agents’ commands can read this one") && shows(&rt, "Zoho CRM"));
    press(&mut rt, "vault-remove");
    assert!(calls(&mut rx).is_empty());
    press(&mut rt, "vault-remove-yes");
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].1, sent[0].2.as_str()),
        ("DELETE", "vault/keys/resend")
    );
    let (mut rt, mut rx) = staged("vault-keys");
    press(&mut rt, "vault-replace");
    rt.update(|s, _| s.vault.typed.get_mut("resend").unwrap().text = "re_new_one_123".into());
    rt.frame(1. / 60.);
    press(&mut rt, "vault-replace-yes");
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].1, sent[0].2.as_str()),
        ("PATCH", "vault/keys/resend")
    );
    assert_eq!(sent[0].3, json!({"value":"re_new_one_123"}));
    rt.update(|s, _| s.section(section::GENERAL));
    assert!(rt.state.vault.typed.is_empty(), "leaving forgets it");
    let (mut rt, mut rx) = staged("vault-keys-empty");
    press(&mut rt, "vault-add-key");
    rt.update(|s, _| {
        let a = s.vault.adding.as_mut().unwrap();
        a.name.text = "Resend".into();
        a.site.text = "api.resend.com".into();
        a.key.text = "re_new_one_123".into()
    });
    rt.frame(1. / 60.);
    press(&mut rt, "vault-add-yes");
    assert_eq!(
        calls(&mut rx)[0].3,
        json!({"name":"Resend","sites":["api.resend.com"],"projects":["/me/atlas"],"value":"re_new_one_123"})
    );
}
#[test]
fn a_service_is_connected_from_the_thread_and_its_link_is_asked_for_once() {
    let (mut rt, mut rx) = staged("artifact-ask");
    press(&mut rt, "ask-yes-cna-1");
    assert!(
        calls(&mut rx).is_empty(),
        "nothing to send without its link"
    );
    assert!(rt.find("ask-link-cna-1").is_some());
    press(&mut rt, "ask-yes-cna-1");
    assert!(calls(&mut rx).is_empty(), "nor with an empty one");
    rt.update(|s, _| {
        s.artifacts.links.get_mut("cna-1").unwrap().text = " https://crm.zohomcp.com/x ".into()
    });
    rt.frame(1. / 60.);
    press(&mut rt, "ask-yes-cna-1");
    let sent = calls(&mut rx);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].2, "connection-asks/cna-1");
    assert_eq!(
        sent[0].3,
        json!({"allow":true,"url":"https://crm.zohomcp.com/x"})
    );
    // The sign-in page opens in the browser, once, and the card says so.
    let mut waiting = rt.state.artifacts.connections[0].clone();
    waiting["state"] = json!("waiting");
    waiting["signinUrl"] = json!("https://accounts.zoho.com/oauth");
    rt.update(move |s, _| s.apply(Event::Called(sent[0].0.clone(), Ok(waiting))));
    rt.frame(1. / 60.);
    assert_eq!(
        rt.state.artifacts.out,
        ["https://accounts.zoho.com/oauth".to_owned()]
    );
    assert!(shows(&rt, "Finish signing in on the page that opened."));
    assert!(rt.find("ask-cancel-cna-1").is_some() && rt.find("ask-yes-cna-1").is_none());
    // Once its link is known, one press is enough; and it can be turned down.
    let (mut rt, mut rx) = staged("artifact-refused");
    press(&mut rt, "ask-yes-cna-1");
    assert_eq!(calls(&mut rx)[0].3, json!({"allow":true}));
    let (mut rt, mut rx) = staged("artifact-ask");
    press(&mut rt, "ask-no-cna-1");
    assert_eq!(calls(&mut rx)[0].3, json!({"allow":false}));
}
#[test]
fn an_artifact_opens_beside_its_thread_and_a_part_of_it_can_be_changed() {
    use view::artifact::{Call, Why};
    let (mut rt, mut rx) = staged("artifact-card");
    press(&mut rt, "artifact-open-art-1");
    let sent = calls(&mut rx);
    assert_eq!(sent[0].0, Call::Open("art-1".into(), 2, Why::Show));
    assert_eq!(sent[0].3, json!({"version":2,"seen":true}));
    assert!(rt.find("artifact-close").is_some());
    // Pointing stays on, so several parts can be said one after another; each is sent by itself, at once.
    press(&mut rt, "artifact-change");
    let part = |at: &str, words: &str| {
        Some(view::artifact::Part {
            at: at.into(),
            words: words.into(),
        })
    };
    let ask = |part, want: &str, after: Option<&str>| view::artifact::Did::Ask {
        part,
        want: want.into(),
        after: after.map(str::to_owned),
    };
    let first = ask(part("main > h1", "$61,000"), "Make it green", None);
    let second = ask(None, "Bigger letters", None);
    rt.update(move |s, _| {
        s.did("art-1", first);
        s.did("art-1", second)
    });
    settle(&mut rt);
    let sent = calls(&mut rx);
    assert_eq!(sent[0].2, "artifacts/art-1/changes");
    assert_eq!(
        sent[0].3,
        json!({"part":{"where":"main > h1","words":"$61,000"},"want":"Make it green"})
    );
    assert_eq!(sent[1].3, json!({"want":"Bigger letters"}));
    assert!(rt.state.artifacts.desk.as_ref().unwrap().pointing);
    assert!(rt.find("artifact-work").is_some() && shows(&rt, "2 changes at once"));
    // One is stopped before the daemon had it: it is stopped once it does. The other goes on.
    let (one, two) = (sent[0].0.clone(), sent[1].0.clone());
    rt.update(move |s, _| {
        s.did("art-1", view::artifact::Did::Stop("new-2".into()));
        let made = |id: &str, want: &str| json!({"artifactId":"art-1","id":id,"part":null,"want":want,"state":"working","says":"Making it green"});
        s.apply(Event::Called(one, Ok(made("chg-1", "Make it green"))));
        s.apply(Event::Called(two, Ok(made("chg-2", "Bigger letters"))))
    });
    settle(&mut rt);
    let stopped = calls(&mut rx);
    assert_eq!(
        (stopped[0].1, stopped[0].2.as_str()),
        ("DELETE", "artifacts/art-1/changes/chg-2")
    );
    assert_eq!(rt.state.changes_of("art-1").len(), 1);
    assert!(shows(&rt, "Making it green"));
    // What is being written isn't lost to a version that comes in meanwhile.
    let read = |s: &State, n: u64, changes: Value| {
        let mut all = s.artifacts.all.clone();
        all[1]["version"] = json!(n);
        json!({"artifacts":all,"asks":[],"connections":[],"changes":changes})
    };
    rt.update(move |s, _| {
        let draft = |want: &str| view::artifact::Did::Draft {
            part: None,
            want: want.into(),
            after: None,
        };
        s.did("art-1", draft("Also"));
        let done = json!([{"artifactId":"art-1","id":"chg-1","part":null,"want":"Make it green","state":"done","says":"It’s green now","version":3}]);
        let v = read(s, 3, done);
        s.apply(Event::Data(Query::Artifacts, Ok(v.clone())));
        assert_eq!(s.artifacts.desk.as_ref().unwrap().version, 2);
        s.did("art-1", draft(""));
        s.apply(Event::Data(Query::Artifacts, Ok(v)));
        assert_eq!(s.artifacts.desk.as_ref().unwrap().version, 3)
    });
    calls(&mut rx);
    let says = |rt: &Runtime<State>| {
        let d = rt.state.artifacts.desk.as_ref().unwrap();
        let all = rt.state.labels(d).0;
        all.iter()
            .map(|c| field(c, "says").to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(says(&rt), ["It’s green now"]);
    // An earlier version that is used again doesn't have it.
    rt.update(|s, _| {
        s.artifacts.all[1]["version"] = json!(1);
        s.artifacts.desk.as_mut().unwrap().version = 1
    });
    assert!(says(&rt).is_empty());
    // One handed over is over with the thread that has it.
    let handed = |at: &str| json!({"artifactId":"art-1","id":"chg-9","part":null,"want":"More","state":"handed","version":1,"at":at});
    let now = handed("2999-01-01T00:00:00.000Z");
    rt.update(move |s, _| s.artifacts.changes.push(now));
    assert_eq!(says(&rt).len(), 1);
    let old = handed("2026-01-01T00:00:00.000Z");
    rt.update(move |s, _| {
        for r in &mut s.runs {
            r["state"] = json!("succeeded")
        }
        s.agents.clear();
        *s.artifacts.changes.last_mut().unwrap() = old
    });
    assert!(says(&rt).is_empty());
    rt.update(|s, _| {
        s.artifacts.changes.pop();
    });
    // "Not quite?" says which change it corrects.
    let more = ask(None, "Darker", Some("chg-1"));
    rt.update(move |s, _| s.did("art-1", more));
    assert_eq!(
        calls(&mut rx).last().unwrap().3,
        json!({"want":"Darker","after":"chg-1"})
    );
    assert_eq!(rt.state.changes_of("art-1").len(), 1);
    // One too big for a helper is a message in the thread of whoever made it.
    let body = "on “Orbit rollout” in the artifact “Open deals” (art-1, main > li): Show who owns each deal".to_owned();
    // The thread shows only the part and the words.
    let (mut rt, _rx) = staged("artifact-open");
    let said = body;
    rt.update(move |s, _| {
        s.messages = vec![
            json!({"seq":1,"from":"operator","to":"a1","at":"2026-12-28T10:00:00.000Z","text":said}),
        ]
    });
    rt.frame(1. / 60.);
    assert!(shows(&rt, "Orbit rollout") && shows(&rt, "Show who owns each deal"));
    assert!(rt.find("artifact-open-art-1").is_some(), "its card stays");
}
fn sent_bodies(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>) -> Vec<String> {
    sent(rx)
        .iter()
        .map(|p| field(&p.2, "body").to_owned())
        .collect()
}
#[test]
fn an_open_artifact_follows_its_newest_version_but_not_from_an_earlier_one() {
    use view::artifact::{Call, Why};
    let (mut rt, mut rx) = staged("artifact-open");
    let newer = |s: &mut State, n: u64| {
        let mut all = s.artifacts.all.clone();
        all[1]["version"] = json!(n);
        let v =
            json!({"artifacts":all,"asks":s.artifacts.asks,"connections":s.artifacts.connections});
        s.apply(Event::Data(Query::Artifacts, Ok(v)))
    };
    calls(&mut rx);
    rt.update(move |s, _| newer(s, 3));
    assert_eq!(
        calls(&mut rx)[0].0,
        Call::Open("art-1".into(), 3, Why::Show)
    );
    // Reading an earlier one, a new one doesn't take it away.
    press(&mut rt, "artifact-more");
    press(&mut rt, "artifact-versions");
    press(&mut rt, "artifact-version-1");
    assert_eq!(
        calls(&mut rx)[0].0,
        Call::Open("art-1".into(), 1, Why::Show)
    );
    rt.update(move |s, _| newer(s, 4));
    assert!(calls(&mut rx).is_empty());
    press(&mut rt, "artifact-newest");
    assert_eq!(
        calls(&mut rx)[0].0,
        Call::Open("art-1".into(), 4, Why::Show)
    );
    // Deleting can be undone, so it doesn't ask.
    press(&mut rt, "artifact-more");
    press(&mut rt, "artifact-delete");
    let gone = calls(&mut rx);
    assert_eq!(
        (gone[0].1, gone[0].2.as_str()),
        ("DELETE", "artifacts/art-1")
    );
    assert!(rt.state.artifacts.desk.is_none());
}
#[test]
fn an_artifact_says_when_it_is_signed_out_or_broken_and_what_to_do() {
    let (mut rt, mut rx) = staged("artifact-signed-out");
    assert!(shows(&rt, "Sign in to Zoho CRM to see what’s new"));
    calls(&mut rx);
    press(&mut rt, "artifact-signin");
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].2.as_str(), &sent[0].3),
        ("connections/zoho", &json!({"action":"connect"}))
    );
    // A service that doesn't answer is waited for, not mended.
    rt.update(|s, _| {
        for a in &mut s.artifacts.all {
            a["problem"] = json!({"code":"away","message":"ECONNREFUSED","missing":false})
        }
    });
    rt.frame(1. / 60.);
    assert!(shows(&rt, "Zoho CRM isn’t answering right now.") && !shows(&rt, "ECONNREFUSED"));
    assert!(rt.find("artifact-fix").is_none());
    calls(&mut rx);
    press(&mut rt, "artifact-again");
    assert!(calls(&mut rx)[0].2.ends_with("/open"));
    // One they turned off is theirs to turn on.
    rt.update(|s, _| {
        for a in &mut s.artifacts.all {
            a["uses"] = json!([{"id":"zoho","name":"Zoho CRM","on":false}])
        }
    });
    rt.frame(1. / 60.);
    assert!(shows(&rt, "Zoho CRM is turned off here.") && rt.find("artifact-fix").is_none());
    press(&mut rt, "artifact-turn-on");
    let on = calls(&mut rx);
    assert!(
        on.iter()
            .any(|c| c.1 == "PATCH" && c.3 == json!({"off":[]}))
    );
    let (mut rt, mut rx) = staged("artifact-broken");
    assert!(shows(&rt, "Open deals stopped working"));
    press(&mut rt, "artifact-fix");
    let body = &sent_bodies(&mut rx)[0];
    assert!(
        body.contains("art-1") && body.contains("Zoho renamed a field it reads."),
        "{body}"
    );
    // Another thread puts it away.
    rt.update(|s, _| s.open("r2".into()));
    assert!(rt.state.artifacts.desk.is_none());
}

#[test]
fn a_page_leaves_for_the_browser_only_when_the_person_says_so() {
    use view::artifact::whither;
    assert_eq!(
        whither("https://zoho.com@evil.example/x").as_deref(),
        Some("Open evil.example in your browser?")
    );
    let long = format!("https://evil.example/?{}", "a".repeat(200));
    assert!(whither(&long).unwrap().contains("also sends it text"));
    assert_eq!(whither("file:///etc/hosts"), None);
    let (mut rt, _rx) = staged("artifact-open");
    let ask = |rt: &mut Runtime<State>| {
        rt.update(|s, _| {
            s.artifacts.desk.as_mut().unwrap().leaving = Some("https://crm.zoho.com/deal/1".into())
        });
        rt.frame(1. / 60.);
        assert!(shows(rt, "Open crm.zoho.com in your browser?"));
        assert!(rt.state.artifacts.out.is_empty());
    };
    ask(&mut rt);
    press(&mut rt, "artifact-stay");
    assert!(rt.state.artifacts.out.is_empty());
    ask(&mut rt);
    press(&mut rt, "artifact-leave");
    assert!(rt.state.artifacts.desk.as_ref().unwrap().leaving.is_none());
}
#[test]
fn an_open_page_is_read_again_only_once_a_change_is_in() {
    use view::artifact::Call;
    let (mut rt, mut rx) = staged("artifact-open");
    rt.update(|s, _| {
        for a in &mut s.artifacts.all {
            a["uses"] = json!([{"id":"zoho","name":"Zoho CRM","on":false}]);
            a["problem"] = json!({"code":"broken","message":"x","missing":false})
        }
    });
    rt.frame(1. / 60.);
    calls(&mut rx);
    press(&mut rt, "artifact-turn-on");
    let sent = calls(&mut rx);
    assert!(sent.iter().any(|c| c.1 == "PATCH") && !sent.iter().any(|c| c.2.ends_with("/open")));
    rt.update(|s, _| s.called(Call::Patch("art-1".into()), Ok(json!({}))));
    assert!(calls(&mut rx).iter().any(|c| c.2.ends_with("/open")));
}

#[test]
fn the_library_puts_what_waits_first_and_clears_it_once_it_is_dealt_with() {
    use view::library::{Wait, waits};
    let (mut rt, mut rx) = staged("library");
    let all: Vec<_> = waits(&rt.state)
        .iter()
        .map(|(a, _)| field(a, "id").to_owned())
        .collect();
    assert_eq!(all, ["art-1", "art-2", "art-3"], "the question first");
    calls(&mut rx);
    // One click opens the page, over the whole window.
    press(&mut rt, "library-art-1");
    assert!(rt.state.stage_full());
    assert!(shows(&rt, "Should I keep closed deals?"));
    sent(&mut rx);
    press(&mut rt, "artifact-answer-1");
    let said = sent_all(&mut rx);
    assert!(said.contains("Only open ones"), "{said}");
    rt.update(|s, _| {
        s.approvals.clear();
        s.busy = false
    });
    settle(&mut rt);
    assert!(shows(&rt, "Done. 2 more wait on you"));
    press(&mut rt, "artifact-next");
    assert_eq!(rt.state.artifacts.desk.as_ref().unwrap().id, "art-2");
    assert!(rt.state.stage_full() && shows(&rt, "Shows who owns each deal"));
    // Having looked is enough for a change; its note stays while it is open.
    rt.update(|s, _| s.artifacts.all[1]["seen"] = json!({"version":2,"at":""}));
    settle(&mut rt);
    assert!(shows(&rt, "Shows who owns each deal"));
    assert_eq!(waits(&rt.state).len(), 1);
    assert!(matches!(waits(&rt.state)[0].1, Wait::Unsent(_)));
    press(&mut rt, "artifact-out");
    assert!(rt.state.artifacts.desk.is_none() && rt.state.page == Page::Artifacts);
}
fn sent_all(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>) -> String {
    sent(rx)
        .iter()
        .map(|p| format!("{} {}", p.1, p.2))
        .collect()
}
#[test]
fn a_page_from_the_library_keeps_the_sidebar_if_the_last_one_did() {
    let (mut rt, _rx) = staged("library");
    press(&mut rt, "library-art-1");
    press(&mut rt, "artifact-size");
    assert!(rt.state.staged() && !rt.state.stage_full());
    press(&mut rt, "artifact-out");
    press(&mut rt, "library-art-2");
    assert!(!rt.state.stage_full());
    press(&mut rt, "artifact-size");
    // The sidebar's own button does the same.
    press(&mut rt, "sidebar");
    assert!(rt.state.staged() && !rt.state.stage_full());
    // In a thread, full screen goes back beside it.
    let (mut rt, _rx) = staged("artifact-open");
    press(&mut rt, "artifact-size");
    assert!(rt.state.stage_full());
    press(&mut rt, "artifact-out");
    assert!(rt.state.artifacts.desk.is_some() && !rt.state.staged());
}
#[test]
fn the_library_stays_readable_with_hundreds_and_finds_one_by_its_name() {
    let (mut rt, _rx) = staged("library-many");
    let drawn = view::library::pictured(&rt.state).len();
    assert!(drawn < 60, "{drawn} of 212");
    press(&mut rt, "library-stack-r5");
    assert_eq!(view::library::pictured(&rt.state).len(), 12);
    press(&mut rt, "library-back");
    press(&mut rt, "library-filter");
    press(&mut rt, "library-project-orchard");
    let only = |s: &State| {
        view::library::pictured(s).iter().all(|id| {
            let a = s.artifacts.all.iter().find(|a| field(a, "id") == id);
            field(a.unwrap(), "project").contains("orchard")
        })
    };
    assert!(only(&rt.state));
    let (mut rt, _rx) = staged("library");
    rt.update(|s, _| s.query = rune::TextEdit::new("harvest"));
    assert_eq!(view::library::pictured(&rt.state), ["art-5"]);
    rt.update(|s, _| s.query = rune::TextEdit::new("invoices"));
    settle(&mut rt);
    press(&mut rt, "library-ask");
    assert_eq!(rt.state.page, Page::Home);
    assert_eq!(rt.state.goal.text, "Make me a page: invoices");
}
#[test]
fn a_deleted_artifact_can_be_put_back_from_its_thread_and_the_library() {
    let (mut rt, mut rx) = staged("library-menu");
    calls(&mut rx);
    press(&mut rt, "library-delete");
    assert_eq!(calls(&mut rx)[0].1, "DELETE");
    assert!(rt.find("library-art-1").is_none());
    press(&mut rt, "library-bin");
    press(&mut rt, "artifact-restore-art-1");
    assert_eq!(calls(&mut rx)[0].2, "artifacts/art-1/restore");
    let (mut rt, mut rx) = staged("artifact-deleted");
    assert!(shows(&rt, "Open deals was deleted"));
    calls(&mut rx);
    press(&mut rt, "artifact-restore-art-1");
    assert_eq!(calls(&mut rx)[0].2, "artifacts/art-1/restore");
}

fn answer(rt: &mut Runtime<State>, call: view::artifact::Call, v: Result<Value, String>) {
    rt.update(move |s, _| s.apply(Event::Called(call, v)));
    settle(rt)
}
fn cloudflare(state: &str) -> Value {
    json!({"id":"cloudflare","name":"Cloudflare","state":state,"account":null,"keyUrl":"https://dash.cloudflare.com/make","signinUrl":"https://one.dash.cloudflare.com/","problem":null})
}
#[test]
fn a_page_is_shared_once_cloudflare_is_connected_and_what_was_typed_survives() {
    let (mut rt, mut rx) = staged("share-new");
    calls(&mut rx);
    rt.update(|s, _| s.sharing.hosts = vec![cloudflare("off")]);
    press(&mut rt, "share-go");
    assert!(calls(&mut rx).is_empty(), "nobody to share it with");
    rt.update(|s, _| {
        s.sharing.forms.entry("art-1".into()).or_default().email =
            rune::TextEdit::new("Ana@Atlas.co, leo@atlas.co")
    });
    settle(&mut rt);
    press(&mut rt, "share-go");
    assert!(calls(&mut rx).is_empty() && shows(&rt, "Connect your Cloudflare"));
    press(&mut rt, "share-cloudflare");
    assert_eq!(rt.state.artifacts.out, ["https://dash.cloudflare.com/make"]);
    rt.update(|s, _| s.sharing.key = rune::TextEdit::new("cfat_0123456789abcdef"));
    settle(&mut rt);
    press(&mut rt, "share-connect");
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].1, sent[0].2.as_str()),
        ("POST", "share-hosts/cloudflare")
    );
    assert_eq!(sent[0].3, json!({"key":"cfat_0123456789abcdef"}));
    assert!(rt.state.sharing.key.text.is_empty(), "forgotten once sent");
    // Its sign-in is off: one more thing, looked at again when the person says so.
    answer(&mut rt, sent[0].0.clone(), Ok(cloudflare("needs-signin")));
    assert!(shows(&rt, "Turn on sign-in at Cloudflare"));
    press(&mut rt, "share-check");
    let sent = calls(&mut rx);
    assert_eq!(sent[0].3, json!({"check":true}));
    answer(&mut rt, sent[0].0.clone(), Ok(cloudflare("on")));
    let sent = calls(&mut rx);
    let put = sent.iter().find(|c| c.1 == "PUT").unwrap();
    assert_eq!(put.2, "artifacts/art-1/share");
    assert_eq!(
        put.3,
        json!({"access":"people","people":["ana@atlas.co","leo@atlas.co"]})
    );
    assert!(shows(&rt, "Sharing with Ana and Leo"));
    // Its link is copied once it is up.
    let share = |state: &str, url: Value| json!({"artifactId":"art-1","url":url,"state":state,"problem":null,"access":"people","people":[{"email":"ana@atlas.co","openedAt":null,"here":false}],"updates":"now","held":[],"behind":false,"version":2});
    answer(&mut rt, put.0.clone(), Ok(share("starting", Value::Null)));
    assert!(shows(&rt, "Sharing with Ana"));
    rt.update(move |s, tx| {
        s.sharing.all = vec![share("on", json!("https://open-deals.workers.dev"))];
        crate::pace::tick(s, 0., tx);
    });
    rt.frame(1. / 60.);
    assert!(shows(&rt, "Link copied") && shows(&rt, "Not opened yet"));
}
#[test]
fn a_shared_page_is_opened_to_anyone_only_by_pressing_share() {
    let (mut rt, mut rx) = staged("share-on");
    calls(&mut rx);
    press(&mut rt, "share-access");
    assert!(shows(&rt, "Everyone who has it can see this page"));
    assert!(calls(&mut rx).is_empty(), "nothing yet");
    press(&mut rt, "share-go");
    assert_eq!(calls(&mut rx)[0].3, json!({"access":"anyone"}));
    // The last one to be removed ends it, and that is asked first.
    let (mut rt, mut rx) = staged("share-many");
    calls(&mut rx);
    press(&mut rt, "share-update");
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].2.as_str(), &sent[0].3),
        ("artifacts/art-1/share/update", &json!({}))
    );
    let share = rt.state.sharing.all[0].clone();
    answer(&mut rt, sent[0].0.clone(), Ok(share));
    press(&mut rt, "share-remove-leo@atlas.co");
    let sent = calls(&mut rx);
    let put = sent.iter().find(|c| c.1 == "PUT").unwrap();
    assert_eq!(put.3, json!({"people":["ana@atlas.co"]}));
    let mut share = rt.state.sharing.all[0].clone();
    share["people"].as_array_mut().unwrap().pop();
    answer(&mut rt, put.0.clone(), Ok(share));
    calls(&mut rx);
    press(&mut rt, "share-remove-ana@atlas.co");
    assert!(calls(&mut rx).is_empty() && shows(&rt, "Stop sharing Open deals?"));
    press(&mut rt, "share-stop-yes");
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].1, sent[0].2.as_str()),
        ("DELETE", "artifacts/art-1/share")
    );
    // It couldn’t: it says why, and is still shared.
    answer(&mut rt, sent[0].0.clone(), Err("No answer".into()));
    assert!(shows(&rt, "No answer") && rt.find("share-stop-yes").is_some());
}
#[test]
fn what_is_new_waits_for_a_yes_and_an_older_daemon_has_no_sharing() {
    let (mut rt, mut rx) = staged("share-band");
    calls(&mut rx);
    assert!(shows(
        &rt,
        "Ana can’t see payments yet. Open deals now reads Stripe too."
    ));
    press(&mut rt, "share-keep-art-1");
    assert_eq!(calls(&mut rx)[0].3, json!({"show":false,"held":["stripe"]}));
    let (mut rt, mut rx) = staged("share-held");
    calls(&mut rx);
    press(&mut rt, "share-show-art-1");
    assert_eq!(calls(&mut rx)[0].3, json!({"show":true,"held":["stripe"]}));
    // One that can't be taken away says so, and is never put up again by trying again.
    let (mut rt, mut rx) = staged("share-stuck");
    calls(&mut rx);
    press(&mut rt, "share-mend");
    assert_eq!(calls(&mut rx)[0].1, "DELETE");
    let (rt, _) = staged("artifact-open");
    assert!(rt.find("artifact-share").is_none());
}
#[test]
fn an_agent_only_asks_to_share_and_to_read_with_a_key() {
    let (mut rt, mut rx) = staged("share-ask");
    calls(&mut rx);
    assert!(shows(&rt, "Share Open deals") && shows(&rt, "With ana@atlas.co"));
    press(&mut rt, "share-yes-sha-1");
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].2.as_str(), &sent[0].3),
        ("share-asks/sha-1", &json!({"allow":true}))
    );
    let (mut rt, mut rx) = staged("share-ask");
    calls(&mut rx);
    rt.update(|s, _| s.sharing.hosts = vec![cloudflare("off")]);
    settle(&mut rt);
    press(&mut rt, "share-yes-sha-1");
    assert!(calls(&mut rx).is_empty() && shows(&rt, "Connect your Cloudflare"));
    let (rt, _) = staged("share-ask-link");
    assert!(shows(&rt, "Everyone who has it can see this page"));
    let (mut rt, mut rx) = staged("page-key-ask");
    calls(&mut rx);
    assert!(shows(&rt, "Let Open deals read Stripe"));
    press(&mut rt, "page-key-yes-pka-1");
    let sent = calls(&mut rx);
    assert_eq!(sent[0].2, "artifact-key-asks/pka-1");
    // The key changed meanwhile: it says it isn't allowed.
    let mut a = rt.state.sharing.key_asks[0].clone();
    a["state"] = json!("declined");
    answer(&mut rt, sent[0].0.clone(), Ok(a));
    assert!(shows(&rt, "Open deals can’t read Stripe"));
    let (mut rt, _rx) = staged("page-key-out");
    assert!(rt.find("artifact-signin").is_none());
    press(&mut rt, "artifact-keys");
    assert!(rt.state.section == section::KEYS && rt.state.page == Page::Settings);
}
#[test]
fn what_people_wrote_is_answered_in_the_library_and_on_the_page() {
    use view::artifact::Did;
    let (mut rt, mut rx) = staged("library-talks");
    calls(&mut rx);
    assert_eq!(view::share::waits(&rt.state).len(), 2);
    press(&mut rt, "talk-reply-tlk-1");
    rt.update(|s, _| {
        s.sharing.replies.get_mut("tlk-1").unwrap().text = "This year, or all of them?".into()
    });
    settle(&mut rt);
    press(&mut rt, "talk-send-tlk-1");
    let sent = calls(&mut rx);
    assert_eq!(sent[0].2, "artifacts/art-1/talks/tlk-1");
    assert_eq!(
        sent[0].3,
        json!({"reply":"This year, or all of them?","seen":1})
    );
    assert_eq!(view::share::waits(&rt.state).len(), 1);
    // It didn't go: her words and the answer are both still there.
    answer(&mut rt, sent[0].0.clone(), Err("No answer".into()));
    rt.update(|s, _| s.sharing.talks[0]["state"] = json!("new"));
    settle(&mut rt);
    assert!(shows(&rt, "No answer"));
    assert_eq!(
        rt.state.sharing.replies["tlk-1"].text,
        "This year, or all of them?"
    );
    press(&mut rt, "talk-ask-tlk-2");
    let sent = calls(&mut rx);
    assert_eq!(sent.last().unwrap().3, json!({"ask":true,"seen":1}));
    // On the page: each conversation as it stands, and no agent before the person says so.
    rt.update(|s, _| {
        s.sharing.talks[1]["state"] = json!("new");
        s.show_artifact("art-1")
    });
    let talks = |rt: &Runtime<State>| rt.state.talks_on(rt.state.artifacts.desk.as_ref().unwrap());
    let all = talks(&rt);
    assert_eq!((all.len(), field(&all[0], "agent")), (3, "Selene"));
    // Nobody's address is given to the page.
    assert!(!json!(all).to_string().contains('@'));
    settle(&mut rt);
    assert!(rt.find("artifact-talks").is_some());
    calls(&mut rx);
    rt.update(|s, _| {
        s.sharing.talks.truncate(1);
        s.did("art-1", Did::Talk(Some("tlk-1".into())));
        s.did("art-1", Did::Replying("tlk-1".into(), "This".into()));
        assert_eq!(s.artifacts.drafts["art-1"].talk.as_deref(), Some("tlk-1"));
        s.sharing.wrong.clear();
        s.did("art-1", Did::Reply("tlk-1".into(), "This year?".into()));
        assert!(!s.artifacts.drafts.contains_key("art-1"))
    });
    let sent = calls(&mut rx);
    assert_eq!(sent[0].3, json!({"reply":"This year?","seen":1}));
    // It is there at once, and what was read before it doesn't take it away.
    let all = talks(&rt);
    assert_eq!(all[0]["messages"][1]["text"], "This year?");
    assert_eq!(
        (field(&all[0], "state"), &all[0]["unread"]),
        ("waiting", &json!(false))
    );
    answer(&mut rt, sent[0].0.clone(), Err("No answer".into()));
    assert_eq!(rt.state.artifacts.drafts["art-1"].want, "This year?");
    // The agent asks: with the page closed it waits in the library, with the same answers.
    rt.update(|s, _| {
        s.artifacts.drafts.clear();
        s.sharing.wrong.clear();
        s.close_artifact();
        let t = &mut s.sharing.talks[0];
        t["messages"] = json!([{"from":"visitor","name":"ana","email":"ana@atlas.co","text":"Make them green","at":""},
            {"from":"agent","name":"Selene","text":"Which green?","at":""}]);
        t["state"] = json!("asking");
        t["ask"] = json!({"answers":["The green of won deals","A softer green"],"to":null})
    });
    settle(&mut rt);
    calls(&mut rx);
    assert!(shows(&rt, "Which green?") && rt.find("talk-use-tlk-1").is_none());
    // She wrote instead of pressing one: her words go to the agent when the person says so.
    rt.update(|s, _| {
        let all = s.sharing.talks[0]["messages"].as_array_mut().unwrap();
        all.push(
            json!({"from":"visitor","name":"ana","email":"ana@atlas.co","text":"Teal","at":""}),
        )
    });
    settle(&mut rt);
    assert!(shows(&rt, "Use Ana’s answer") && shows(&rt, "Selene, on Open deals · Ana: Teal"));
    press(&mut rt, "talk-use-tlk-1");
    let sent = calls(&mut rx);
    assert_eq!(sent[0].3, json!({"use":true,"seen":3}));
    let t = rt.state.sharing.talks[0].clone();
    answer(&mut rt, sent[0].0.clone(), Ok(t));
    rt.update(|s, _| {
        s.sharing.talks[0]["messages"].as_array_mut().unwrap().pop();
        s.sharing.talks[0]["state"] = json!("asking")
    });
    settle(&mut rt);
    calls(&mut rx);
    press(&mut rt, "talk-pick-tlk-1-1");
    let sent = calls(&mut rx);
    assert_eq!(sent[0].3, json!({"answer":"A softer green","seen":2}));
    assert!(view::share::waits(&rt.state).is_empty());
    answer(&mut rt, sent[0].0.clone(), Ok(json!({})));
    // She can press one too; it waits for the person all the same.
    rt.update(|s, _| {
        let t = &mut s.sharing.talks[0];
        t["state"] = json!("asking");
        t["ask"]["to"] = json!({"email":"ana@atlas.co","name":"ana"});
        assert_eq!(view::share::waits(s).len(), 1);
        // Its change is told in the conversation, not on a label of its own.
        s.sharing.talks[0]["changeId"] = json!("chg-1");
        s.artifacts.changes = vec![json!({"artifactId":"art-1","id":"chg-1","part":null,"want":"","state":"working","says":"On it","version":null})];
        s.open_talk("tlk-1")
    });
    let d = rt.state.artifacts.desk.as_ref().unwrap();
    assert_eq!((d.talk.as_deref(), d.called), (Some("tlk-1"), 1));
    assert!(rt.state.labels(d).0.is_empty());
    assert_eq!(talks(&rt)[0]["ask"]["also"], "Ana");
    calls(&mut rx);
    rt.update(|s, _| s.did("art-1", Did::Halt("tlk-1".into())));
    assert_eq!(calls(&mut rx)[0].1, "DELETE");
    // Done, it can be seen as it was and as it is now, and taken up again.
    rt.update(|s, _| {
        let t = &mut s.sharing.talks[0];
        t["state"] = json!("closed");
        t["changes"] = json!([{"version":2,"was":1,"at":""}]);
        s.did("art-1", Did::Was("tlk-1".into()))
    });
    let d = rt.state.artifacts.desk.as_ref().unwrap();
    assert_eq!((d.version, d.earlier, talks(&rt).len()), (1, true, 1));
    rt.update(|s, _| s.did("art-1", Did::Was("tlk-1".into())));
    assert!(!rt.state.artifacts.desk.as_ref().unwrap().earlier);
    calls(&mut rx);
    rt.update(|s, _| s.did("art-1", Did::Reopen("tlk-1".into())));
    let sent = calls(&mut rx);
    assert_eq!(sent[0].3, json!({"open":true,"seen":3}));
    // Asked of Selene by name, it is Selene who has it: one face here and on Ana’s side.
    let helper = rt
        .state
        .helper(&json!({"artifactId":"art-1","id":"chg-1","state":"working"}));
    assert_ne!(field(&helper, "id"), "chg-1");
}
#[test]
fn what_was_changed_for_somebody_is_in_the_thread() {
    let (mut rt, _rx) = staged("talk-lines");
    assert!(shows(&rt, "Can we make them green?"));
    assert!(shows(&rt, "Ana · Selene changed it"));
    for (state, words) in [
        ("working", "Ana · Selene is on it"),
        ("asking", "Ana · Selene has a question"),
        ("failed", "Ana · Selene couldn’t do it"),
    ] {
        rt.update(|s, _| s.sharing.talks[0]["state"] = json!(state));
        settle(&mut rt);
        assert!(shows(&rt, words), "{words}")
    }
    // One from before its changes were kept says what was answered; one no agent was asked about isn't here.
    rt.update(|s, _| {
        s.sharing.talks[0]["state"] = json!("closed");
        s.sharing.talks[0]["changes"] = json!(null)
    });
    settle(&mut rt);
    assert!(shows(&rt, "Ana · Selene: All three are green now."));
    let mut words = rt.state.sharing.talks[0].clone();
    rt.update(|s, _| {
        s.sharing.talks[0]["messages"].as_array_mut().unwrap().pop();
    });
    settle(&mut rt);
    assert!(!shows(&rt, "Can we make them green?"));
    words["state"] = json!("done");
    rt.update(|s, _| s.sharing.talks[0] = words);
    rt.update(|s, _| {
        let t = s.sharing.talks[0].clone();
        for i in 2..6 {
            let mut t = t.clone();
            t["id"] = json!(format!("tlk-{i}"));
            s.sharing.talks.push(t)
        }
    });
    settle(&mut rt);
    // However many there were, the card has one line.
    assert!(shows(
        &rt,
        "Ana · Selene: All three are green now. · 4 earlier"
    ));
    press(&mut rt, "talk-came-tlk-5");
    let d = rt.state.artifacts.desk.as_ref().unwrap();
    assert_eq!(d.talk.as_deref(), Some("tlk-5"));
}
#[test]
fn an_app_says_what_it_needs_and_is_limited_only_when_wanted() {
    let (rt, _) = staged("app-needs");
    assert!(shows(&rt, "A place for its lists") && shows(&rt, "Your CRM key"));
    assert!(shows(&rt, "Reads and changes things there, as you"));
    // A plain page needs nothing, and says nothing of it.
    let (rt, _) = staged("share-on");
    assert!(!shows(&rt, "What it needs online") && rt.find("share-limit").is_none());
    let (mut rt, mut rx) = staged("app-free");
    calls(&mut rx);
    assert!(shows(&rt, "It changes CRM as you"));
    press(&mut rt, "share-limit");
    press(&mut rt, "limit-won");
    press(&mut rt, "rule-leo@atlas.co-no");
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].1, sent[0].2.as_str(), &sent[0].3),
        (
            "PUT",
            "artifacts/art-1/share/rules",
            &json!({"rules":{"won":{"people":{"leo@atlas.co":"no"}}}})
        )
    );
    let share = rt.state.sharing.all[0].clone();
    answer(&mut rt, sent[0].0.clone(), Ok(share));
    press(&mut rt, "limit-back");
    assert!(shows(&rt, "Yes, Leo can’t"));
}
#[test]
fn what_a_visitor_sent_is_never_the_question() {
    let (mut rt, mut rx) = staged("app-wish");
    calls(&mut rx);
    let share = &mut rt.state.sharing.all[0];
    let mut x = share["asked"][0].clone();
    x["says"] = Value::Null;
    x["about"] = json!("Removes a deal");
    x["of"] = json!("note “Mark Orbit as won?”, id “Payroll”");
    let (mut y, mut late) = (x.clone(), x.clone());
    y["id"] = json!("act-2");
    late["id"] = json!("act-3");
    share["asked"] = json!([x, y]);
    let d = rt.state.artifacts.desk.as_ref().unwrap();
    let on = rt.state.talks_on(d);
    let wish = &on.iter().find(|t| t["id"] == "act-1").unwrap()["wish"];
    assert_eq!(wish["title"], "Removes a deal");
    assert!(
        wish["about"]
            .as_str()
            .unwrap()
            .starts_with("Ana asks. They sent: note “Mark Orbit as won?”, id “Payroll”.")
    );
    assert_eq!(wish["ids"], json!(["act-1", "act-2"]));
    // One that came after the card was drawn isn't answered with it.
    rt.state.sharing.all[0]["asked"]
        .as_array_mut()
        .unwrap()
        .push(late);
    rt.update(|s, _| {
        s.did(
            "art-1",
            view::artifact::Did::Wish(
                "act-1".into(),
                "all".into(),
                vec!["act-1".into(), "act-2".into()],
            ),
        )
    });
    let sent: Vec<String> = calls(&mut rx).into_iter().map(|c| c.2).collect();
    assert_eq!(
        sent,
        ["artifacts/art-1/asked/act-1", "artifacts/art-1/asked/act-2"]
    );
}
#[test]
fn what_somebody_wants_to_do_waits_for_a_yes() {
    let (mut rt, mut rx) = staged("app-wish");
    calls(&mut rx);
    let share = rt.state.sharing.all[0].clone();
    // On the page it is asked on its row, in the app's own words. Over the page only that something waits.
    let d = rt.state.artifacts.desk.as_ref().unwrap();
    let on = rt.state.talks_on(d).pop().unwrap();
    assert_eq!(on["wish"]["title"], "Mark Orbit rollout as won?");
    assert_eq!(on["wish"]["about"], "Ana asks. It may change CRM as you.");
    assert_eq!(on["part"]["words"], "Orbit rollout");
    assert!(shows(&rt, "1 waiting on you") && !shows(&rt, "wants to"));
    rt.update(|s, _| {
        s.did(
            "art-1",
            view::artifact::Did::Wish("act-1".into(), "always".into(), vec!["act-1".into()]),
        )
    });
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].2.as_str(), &sent[0].3),
        (
            "artifacts/art-1/asked/act-1",
            &json!({"allow":true,"always":true})
        )
    );
    // Allowed, and the service said no: that is said, once.
    let mut after = share.clone();
    after["asked"] = json!([]);
    answer(
        &mut rt,
        sent[0].0.clone(),
        Ok(json!({"share":after,"error":"a closing date is missing"})),
    );
    assert!(rt.find("asked-yes-act-1").is_none());
    assert!(shows(&rt, "That didn’t work: a closing date is missing"));
    press(&mut rt, "undone-seen");
    assert!(!shows(&rt, "That didn’t work: a closing date is missing"));
    let (mut rt, mut rx) = staged("app-wishes-library");
    calls(&mut rx);
    // Three like it are one question, with one answer.
    assert_eq!(
        view::share::waits(&rt.state)
            .iter()
            .filter(|w| w.1["action"].is_string())
            .count(),
        1
    );
    assert!(shows(&rt, "Ana asks for 3 things") && shows(&rt, "Mark Kite support as won?"));
    press(&mut rt, "asked-yes-act-1");
    let sent = calls(&mut rx);
    assert_eq!(sent.len(), 3);
    assert!(sent.iter().all(|c| c.3 == json!({"allow":true})));
    let (mut rt, mut rx) = staged("app-limit-ask");
    calls(&mut rx);
    assert!(shows(&rt, "Delete a deal") && shows(&rt, "ana@atlas.co"));
    press(&mut rt, "share-yes-sha-1");
    assert_eq!(calls(&mut rx)[0].2, "share-asks/sha-1");
    let (rt, _) = staged("page-key-change");
    assert!(shows(&rt, "Let Open deals use Stripe"));
}
#[test]
fn addresses_are_taken_apart_and_words_stay_plain() {
    use view::share::{addresses, first};
    assert_eq!(
        addresses(" Ana@Atlas.co; leo@atlas.co ana@atlas.co").unwrap(),
        ["ana@atlas.co", "leo@atlas.co"]
    );
    for no in [
        "",
        "ana",
        "ana@atlas",
        "@atlas.co",
        "ana@atlas.co, leo",
        "a@b@c.co",
        "<b>@x.co",
    ] {
        assert!(addresses(no).is_none(), "{no}");
    }
    assert_eq!(first("ana.maria@atlas.co"), "Ana");
}

#[test]
fn cloudflare_is_disconnected_in_settings_once_nothing_is_shared_there() {
    let (mut rt, mut rx) = staged("cloudflare-on");
    calls(&mut rx);
    assert!(shows(&rt, "Atlas, where shared pages live"));
    rt.update(|s, _| s.sharing.all = vec![json!({"artifactId":"art-1","state":"on"})]);
    settle(&mut rt);
    press(&mut rt, "service-off-cloudflare");
    assert!(calls(&mut rx).is_empty(), "asked first");
    press(&mut rt, "service-off-cloudflare-yes");
    let sent = calls(&mut rx);
    assert_eq!(
        (sent[0].1, sent[0].2.as_str()),
        ("DELETE", "share-hosts/cloudflare")
    );
    let no = "A page is still shared there. Stop sharing it first.";
    answer(&mut rt, sent[0].0.clone(), Err(no.into()));
    assert!(shows(&rt, "Stop sharing Open deals first"));
    rt.update(|s, _| {
        s.sharing
            .all
            .push(json!({"artifactId":"art-0","state":"on"}))
    });
    settle(&mut rt);
    assert!(shows(&rt, "Stop sharing 2 pages first"));
    press(&mut rt, "share-pages");
    assert!(rt.state.page == Page::Artifacts);
    // With nothing there it goes, and its row with it.
    let (mut rt, mut rx) = staged("cloudflare-on");
    calls(&mut rx);
    press(&mut rt, "service-off-cloudflare");
    press(&mut rt, "service-off-cloudflare-yes");
    let call = calls(&mut rx)[0].0.clone();
    answer(&mut rt, call, Ok(cloudflare("off")));
    assert!(rt.find("service-off-cloudflare").is_none());
    // A key that stopped working: why, and the same steps as when sharing.
    let (mut rt, mut rx) = staged("cloudflare-out");
    calls(&mut rx);
    assert!(shows(
        &rt,
        "Cloudflare doesn't accept the key for this any more. Make a new key and connect Cloudflare again."
    ));
    press(&mut rt, "service-on-cloudflare");
    press(&mut rt, "share-cloudflare");
    rt.update(|s, _| s.sharing.key = rune::TextEdit::new("cfat_0123456789abcdef"));
    settle(&mut rt);
    press(&mut rt, "share-connect");
    let sent = calls(&mut rx);
    assert_eq!(sent[0].3, json!({"key":"cfat_0123456789abcdef"}));
    answer(&mut rt, sent[0].0.clone(), Ok(cloudflare("on")));
    assert!(rt.find("share-connect").is_none() && rt.state.sharing.want.is_none());
    assert!(calls(&mut rx).iter().all(|c| c.1 != "PUT"));
    // Leaving forgets a key that wasn't sent.
    let (mut rt, _rx) = staged("cloudflare-again");
    rt.update(|s, _| {
        s.sharing.key = rune::TextEdit::new("cfat_0123456789abcdef");
        s.section(section::CLOUD);
        assert!(s.sharing.key.text.is_empty() && s.sharing.want.is_none())
    });
}

#[test]
fn a_part_pressed_beside_the_thread_is_written_about_in_the_thread() {
    use view::artifact::{Did, Part};
    let (mut rt, mut rx) = staged("artifact-open");
    calls(&mut rx);
    press(&mut rt, "artifact-change");
    let (run, agent) = rt.state.written_in("art-1").unwrap();
    let place = (run, agent.clone());
    let part = || Part {
        at: "main > li".into(),
        words: "Orbit “rollout”".into(),
    };
    rt.update(move |s, _| s.did("art-1", Did::Part(part())));
    settle(&mut rt);
    // It is in the thread's box, and the page can be used again.
    assert!(!rt.state.artifacts.desk.as_ref().unwrap().pointing);
    assert!(shows(&rt, "Orbit \"rollout\""));
    while rx.try_recv().is_ok() {}
    rt.state
        .drafts
        .insert(place.clone(), TextEdit::new("Show who owns it"));
    rt.state.message(&agent);
    let body = loop {
        if let Command::Post(_, path, data) = rx.try_recv().unwrap()
            && path.ends_with("/messages")
        {
            break data["body"].as_str().unwrap().to_owned();
        }
    };
    assert_eq!(
        body,
        "on “Orbit \"rollout\"” in the artifact “Open deals” (art-1, main > li): Show who owns it"
    );
    // Taken off again, nothing is outlined any more.
    press(&mut rt, "unpin");
    assert!(rt.state.pins.is_empty());
    // Over the whole window there is no thread to write in: it is said on the page.
    rt.update(|s, _| s.artifacts.desk.as_mut().unwrap().full = true);
    assert!(rt.state.written_in("art-1").is_none());
    rt.update(move |s, _| s.did("art-1", Did::Part(part())));
    assert!(rt.state.pins.is_empty() && rt.state.artifacts.drafts.contains_key("art-1"));
}
