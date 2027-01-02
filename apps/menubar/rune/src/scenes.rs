//! Named states for Rune's headless checks, in debug builds:
//! `CapcomdApp --scene run --snap run.png --tree run.json --size 1280x800`.
use super::*;
use serde_json::{Value, json};

type Scene = (&'static str, fn(&mut State));
pub const ALL: &[Scene] = &[
    ("set-guide", |s| {
        settings(s, "accounts");
        s.guided = true;
        s.page = Page::Crew
    }),
    ("set-status", |s| settings(s, "status")),
    ("set-offline", |s| settings(s, "offline")),
    ("set-general", |s| settings(s, "general")),
    ("set-notifications", |s| settings(s, "notifications")),
    ("set-interface", |s| settings(s, "interface")),
    ("set-shortcuts", |s| settings(s, "shortcuts")),
    ("set-threads", |s| settings(s, "threads")),
    ("set-accounts", |s| settings(s, "accounts")),
    ("set-mac", |s| settings(s, "mac")),
    ("set-docker", |s| settings(s, "docker")),
    ("set-docker-new", |s| settings(s, "docker-new")),
    ("set-cloud", |s| settings(s, "cloud")),
    ("set-cloud-new", |s| settings(s, "cloud-new")),
    ("set-cloud-org", |s| settings(s, "cloud-org")),
    ("set-about", |s| settings(s, "about")),
    ("set-find", |s| settings(s, "find")),
    ("set-menu", |s| settings(s, "menu")),
    ("home", home),
    ("home-empty", empty),
    ("home-tabs", tabs),
    ("home-right", right),
    ("run", run),
    ("run-tabs", run_tabs),
    ("run-split", run_split),
    ("run-new", run_new),
    ("run-wide", run_wide),
    ("run-fork", run_fork),
    ("run-narrow", run_narrow),
    ("overview", overview),
    ("overview-team", overview_team),
    ("overview-swarm", overview_swarm),
    ("moods", moods),
    ("agents", agents),
    ("search", search),
    ("search-find", search_find),
    ("search-model", search_model),
    ("agents-shut", agents_shut),
    ("agents-several", agents_several),
    ("chat-several", chat_several),
    ("agents-swarm", agents_swarm),
    ("agents-quiet", agents_quiet),
    ("agents-few", agents_few),
    ("agents-filter", agents_filter),
    ("agents-none", agents_none),
    ("tasks", tasks),
    ("tasks-ask", tasks_ask),
    ("tasks-done", tasks_done),
    ("tasks-open", tasks_open),
    ("viewer", viewer),
    ("handback", handback),
    ("handback-many", handback_many),
    ("brief", brief),
    ("brief-open", brief_open),
    ("handback-closed", handback_closed),
    ("viewer-log", viewer_log),
    ("tasks-swarm", tasks_swarm),
    ("tasks-none", tasks_none),
    ("overview-files", overview_files),
    ("overview-activity", overview_activity),
    ("run-failed", run_failed),
    ("run-starting", run_starting),
    ("run-refused", run_refused),
    ("chat", chat),
    ("files-over", files_over),
    ("files-waiting", files_waiting),
    ("files-many", files_many),
    ("files-sent", files_sent),
    ("files-sent-many", files_sent_many),
    ("files-gallery", files_gallery),
    ("home-files", home_files),
    ("chat-switch", chat_switch),
    ("chat-switch-menu", chat_switch_menu),
    ("chat-team", chat_team),
    ("chat-people", chat_people),
    ("chat-direct", chat_direct),
    ("chat-work", chat_work),
    ("chat-work-live", chat_work_live),
    ("chat-work-tools", chat_work_tools),
    ("vault-ask", |s| vault_ask(s, "new", false)),
    ("vault-typed", |s| {
        vault_ask(s, "new", false);
        let t = rune::TextEdit::new("re_made_up_key_1234567890");
        s.vault.typed.insert("vka-1".into(), t);
    }),
    ("vault-reads", |s| vault_ask(s, "new", true)),
    ("vault-replace", |s| vault_ask(s, "replace", false)),
    ("vault-widen", |s| vault_ask(s, "widen", false)),
    ("vault-done", |s| {
        vault_ask(s, "new", false);
        s.vault.asks[0]["state"] = json!("allowed");
        s.vault.keys = vault_keys()[2..].to_vec();
    }),
    ("vault-caught", |s| {
        vault_ask(s, "new", false);
        s.vault.asks.clear();
        s.vault_known = true;
        let d = rune::TextEdit::new("use this for the emails re_Ab12Cd34Ef56Gh78Ij90_4kQ");
        s.drafts.insert(("r1".into(), "a1".into()), d);
        s.message("a1")
    }),
    ("vault-caught-home", |s| {
        home(s);
        s.vault_known = true;
        s.goal = rune::TextEdit::new("Send emails with re_Ab12Cd34Ef56Gh78Ij90_4kQ");
        s.start()
    }),
    ("vault-keys", |s| {
        vault_settings(s);
        s.vault.open = Some("resend".into())
    }),
    ("vault-keys-empty", |s| {
        vault_settings(s);
        s.vault.keys.clear();
        s.artifacts.connections.clear()
    }),
    ("cloudflare-on", |s| cloudflare_settings(s, "on")),
    ("cloudflare-shared", |s| {
        cloudflare_settings(s, "on");
        s.sharing.all = vec![shared(&[("ana@atlas.co", Some(70), false)])];
        s.sharing.wrong.insert(
            "unhost".into(),
            "A page is still shared there. Stop sharing it first.".into(),
        );
    }),
    ("cloudflare-out", |s| cloudflare_settings(s, "off")),
    ("cloudflare-again", |s| {
        cloudflare_settings(s, "off");
        s.sharing.want = Some(crate::view::share::Want::Settings);
        s.sharing.pasting = true
    }),
    ("vault-keys-add", |s| {
        vault_settings(s);
        s.vault.adding = Some(Default::default())
    }),
    ("artifact-ask", |s| artifact_ask(s, "off", "asked")),
    ("artifact-link", |s| {
        artifact_ask(s, "off", "asked");
        s.artifacts.links.insert("cna-1".into(), Default::default());
    }),
    ("artifact-waiting", |s| artifact_ask(s, "waiting", "asked")),
    ("artifact-refused", |s| {
        artifact_ask(s, "off", "asked");
        s.artifacts.connections[0]["known"] = json!(true);
        s.artifacts.connections[0]["error"] = json!("Zoho CRM didn’t let capcomd in.");
    }),
    ("artifact-card", artifact_card),
    ("artifact-open", artifact_open),
    ("artifact-working", artifact_working),
    ("artifact-signed-out", |s| {
        artifact_open(s);
        artifact_problem(s, "signin", "Zoho CRM signed out.", false)
    }),
    ("artifact-broken", |s| {
        artifact_open(s);
        artifact_problem(s, "broken", "Zoho renamed a field it reads.", true)
    }),
    ("share-new", |s| share_panel(s, Value::Null)),
    ("share-typed", |s| {
        share_panel(s, Value::Null);
        typed(s, "ana@atlas.co")
    }),
    ("share-connect", |s| share_step(s, "off")),
    ("share-key", |s| {
        share_step(s, "off");
        s.sharing.pasting = true
    }),
    ("share-key-wrong", |s| {
        share_step(s, "off");
        s.sharing.pasting = true;
        s.sharing.wrong.insert(
            "host".into(),
            "Cloudflare didn’t take that key. Copy it again.".into(),
        );
    }),
    ("share-signin", |s| share_step(s, "needs-signin")),
    ("share-going", |s| {
        share_panel(s, shared(&[("ana@atlas.co", None, false)]));
        s.sharing.all[0]["state"] = json!("starting")
    }),
    ("share-on", |s| {
        share_panel(s, shared(&[("ana@atlas.co", Some(1), true)]))
    }),
    ("share-many", |s| {
        share_panel(
            s,
            shared(&[
                ("ana@atlas.co", Some(70), false),
                ("leo@atlas.co", None, false),
            ]),
        );
        s.sharing.all[0]["updates"] = json!("ask");
        s.sharing.all[0]["behind"] = json!(true)
    }),
    ("share-crowd", |s| {
        let all: Vec<String> = (0..14).map(|n| format!("person{n}@atlas.co")).collect();
        let all: Vec<_> = all.iter().map(|e| (e.as_str(), Some(500), false)).collect();
        share_panel(s, shared(&all))
    }),
    ("share-anyone", |s| {
        share_panel(s, shared(&[]));
        s.sharing.all[0]["access"] = json!("anyone")
    }),
    ("share-opened", |s| {
        share_panel(s, shared(&[]));
        s.sharing.all[0]["access"] = json!("anyone");
        s.sharing.all[0]["opens"] = json!(214)
    }),
    ("share-held", |s| {
        share_held(s);
        share_sheet(s)
    }),
    ("share-band", share_held),
    ("share-stop", |s| {
        share_panel(
            s,
            shared(&[("ana@atlas.co", None, false), ("leo@atlas.co", None, false)]),
        );
        s.sure = Some("share-stop".into())
    }),
    ("share-failed", |s| {
        share_panel(s, shared(&[("ana@atlas.co", Some(70), false)]));
        s.sharing.all[0]["problem"] = json!({"code":"key","message":""})
    }),
    ("share-ask", |s| share_ask(s, "people")),
    ("share-ask-link", |s| share_ask(s, "anyone")),
    ("share-ask-connect", |s| {
        share_ask(s, "people");
        s.sharing.hosts = vec![host("off")];
        s.sharing.want = Some(crate::view::share::Want::Ask("sha-1".into()))
    }),
    ("share-ask-done", |s| {
        share_ask(s, "people");
        s.sharing.asks[0]["state"] = json!("allowed")
    }),
    ("page-key-ask", page_key_ask),
    ("page-key-out", |s| {
        page_key_ask(s);
        s.sharing.key_asks.clear();
        s.open_artifact("art-1");
        s.artifacts.all[1]["uses"] = json!([{"id":"zoho","name":"Zoho CRM","on":true},{"id":"stripe","name":"Stripe","on":true}]);
        s.artifacts.all[1]["problem"] = json!({"code":"signin","message":"Stripe refused the key. Replace it in Settings, Keys.","missing":false})
    }),
    ("share-stuck", |s| {
        share_panel(s, shared(&[("ana@atlas.co", Some(70), false)]));
        s.sharing.all[0]["state"] = json!("stopping");
        s.sharing.all[0]["problem"] = json!({"code":"away","message":"It couldn’t be taken away yet, so people may still open it. capcomd keeps trying. Cloudflare didn't answer."})
    }),
    ("library-talks", library_talks),
    ("talk-lines", talk_lines),
    ("app-needs", |s| {
        share_app(s);
        s.sharing.all.clear();
        typed(s, "ana@atlas.co")
    }),
    ("app-free", share_app),
    ("app-limits", |s| {
        share_app(s);
        s.sharing.all[0]["rules"] =
            json!({"won":{"people":{"leo@atlas.co":"no"}},"remove":{"all":"ask"}})
    }),
    ("app-limit-one", |s| {
        share_app(s);
        s.sharing.all[0]["rules"] = json!({"won":{"people":{"leo@atlas.co":"no"}}});
        s.sharing.limits = Some(("art-1".into(), Some("won".into())))
    }),
    ("app-wish", |s| {
        share_app(s);
        s.sharing.all[0]["asked"] = json!([wish()]);
        s.artifacts.desk.as_mut().unwrap().sheet = Default::default()
    }),
    ("app-wish-library", |s| {
        library_talks(s);
        s.sharing.all[0]["asked"] = json!([wish()])
    }),
    ("app-wishes-library", |s| {
        library_talks(s);
        s.sharing.all[0]["asked"] = wishes()
    }),
    ("app-wish-card", |s| {
        talk_lines(s);
        s.sharing.all[0]["asked"] = json!([wish()])
    }),
    ("app-limit-ask", |s| {
        share_ask(s, "people");
        an_app(s);
        s.sharing.asks[0]["rules"] =
            json!({"remove":{"people":{"ana@atlas.co":"no"}},"won":{"all":"ask"}})
    }),
    ("page-key-change", |s| {
        page_key_ask(s);
        s.sharing.key_asks[0]["change"] = json!(true)
    }),
    ("library-asks", |s| {
        library_talks(s);
        let t = &mut s.sharing.talks[0];
        t["state"] = json!("asking");
        t["ask"] = json!({"answers":["The green of won deals","A softer green"],"to":null});
        t["messages"].as_array_mut().unwrap().push(json!({"from":"agent","name":"Selene","text":"Which green should I use?","at":iso(steps_now())}));
    }),
    ("library-reply", |s| {
        library_talks(s);
        s.sharing.replies.insert(
            "tlk-1".into(),
            rune::TextEdit::new("This year, or all of them?"),
        );
    }),
    ("library", library),
    ("library-many", |s| library_many(s, 212)),
    ("library-all-waiting", |s| {
        library_many(s, 212);
        s.artifacts.library.more = true
    }),
    ("library-stack", |s| {
        library_many(s, 212);
        s.artifacts.library.stack = Some("r5".into())
    }),
    ("library-empty", |s| {
        chat_people(s);
        s.page = crate::Page::Artifacts
    }),
    ("library-nothing", |s| {
        library(s);
        s.query = rune::TextEdit::new("invoices")
    }),
    ("library-picked", |s| {
        library(s);
        s.artifacts.library.picked = vec!["orchard".into()]
    }),
    ("library-menu", |s| {
        library(s);
        s.artifacts.library.menu = Some("art-1".into())
    }),
    ("library-bin", |s| {
        library(s);
        s.artifacts.deleted = vec![s.artifacts.all.pop().unwrap()];
        s.artifacts.library.bin = true
    }),
    ("library-open", |s| {
        library(s);
        s.show_artifact("art-1")
    }),
    ("library-changed", |s| {
        library(s);
        s.show_artifact("art-2")
    }),
    ("library-beside", |s| {
        library(s);
        s.prefs.artifact_beside = true;
        s.show_artifact("art-1")
    }),
    ("library-done", |s| {
        library(s);
        s.show_artifact("art-3");
        s.artifacts.desk.as_mut().unwrap().done = true
    }),
    ("artifact-full", |s| {
        artifact_open(s);
        s.size_artifact()
    }),
    ("artifact-deleted", |s| {
        artifact_card(s);
        s.artifacts.deleted = vec![s.artifacts.all.pop().unwrap()]
    }),
    ("artifact-earlier", |s| {
        artifact_open(s);
        let d = s.artifacts.desk.as_mut().unwrap();
        d.version = 1;
        d.earlier = true
    }),
    ("artifact-menu", |s| {
        artifact_sheet(s, crate::view::artifact::Sheet::Menu)
    }),
    ("artifact-versions", |s| {
        artifact_sheet(s, crate::view::artifact::Sheet::Versions)
    }),
    ("artifact-uses", |s| {
        artifact_sheet(s, crate::view::artifact::Sheet::Uses)
    }),
    ("result", result),
    ("result-one", result_one),
    ("result-open", result_open),
    ("result-clash", result_clash),
    ("result-part", result_part),
    ("result-swarm", result_swarm),
    ("result-review", result_review),
    ("folder-new", folder_new),
    ("folder-waiting", folder_waiting),
    ("folder-added", folder_added),
    ("folder-both", folder_both),
    ("folder-page", folder_page),
    ("folder-kept", folder_kept),
    ("start", start),
    ("start-words", start_words),
    ("start-menu", start_menu),
    ("start-tag", start_tag),
    ("start-tagged", start_tagged),
    ("start-secrets", start_secrets),
    ("start-home", start_home),
    ("start-moved", start_moved),
    ("start-github", start_github),
    ("chat-question", chat_question),
    ("chat-helper", chat_helper),
    ("thread-tools", thread_tools),
    ("thread-open", thread_open),
    ("thread-running", thread_running),
    ("thread-thinking", thread_thinking),
    ("thread-streaming", thread_streaming),
    ("thread-blocks", thread_blocks),
    ("thread-review", thread_review),
    ("history", history),
    ("error", error),
    ("home-long", home_long),
    ("home-place", home_place),
    ("home-apple", home_apple),
    ("home-cloud", home_cloud),
    ("home-full", home_full),
    ("home-branches", home_branches),
    ("home-team", home_team),
    ("home-team-menu", home_team_menu),
    ("chat-tag", chat_tag),
    ("skills", skills_open),
    ("skills-find", skills_find),
    ("skills-plugin", skills_plugin),
    ("skills-home", skills_home),
    ("skills-chips", skills_chips),
    ("skills-used", skills_used),
    ("skill-read", skill_read),
    ("skill-short", skill_short),
    ("member-skills", member_skills),
    ("run-long", run_long),
    ("member", member),
    ("member-open", member_open),
    ("face", face),
    ("face-top", face_top),
    ("face-near", face_near),
    ("face-hire", face_hire),
    ("member-lead", member_lead),
    ("soul-starter", soul_starter),
    ("soul-borrowed", soul_borrowed),
    ("soul-waiting", soul_waiting),
    ("soul-clash", soul_clash),
    ("soul-reads", soul_reads),
    ("souls", souls_move),
    ("soul-card", soul_card),
    ("hire", hire),
    ("hire-soul", hire_soul),
    ("hire-open", hire_open),
    ("hire-no", hire_no),
    ("hire-bare", hire_bare),
    ("hire-feed", hire_feed),
    ("hire-done", hire_done),
];

fn base(s: &mut State) {
    *s = State::default();
    s.prefs.finished = true;
    s.prefs.follow = true;
    s.prefs.layout = Layout::Left;
    s.online = true
}
fn empty(s: &mut State) {
    base(s)
}
fn home(s: &mut State) {
    base(s);
    s.prefs.repo = "/code/atlas".into();
    s.branches = json!({"suggestedBase":"main"});
    s.runs = vec![
        json!({"id":"r1","repo":"https://github.com/acme/atlas.git","title":"checkout redesign","state":"running","sandbox":"host"}),
        json!({"id":"r2","repo":"https://github.com/acme/moonpool.git","title":"a much longer project name that has to truncate","state":"running","sandbox":"boxd"}),
        json!({"id":"r3","repo":"https://github.com/acme/atlas.git","title":"fix login redirect","state":"done","sandbox":"docker"}),
    ];
    for (run, agents) in [
        (
            "r1",
            json!([
                {"id":"a1","title":"planner","status":"running","profile":"planner","provider":"claude"},
                {"id":"a2","title":"payment form","status":"running","provider":"codex","parentId":"a1"},
                {"id":"a3","title":"reviewer","status":"paused","profile":"reviewer","provider":"claude","parentId":"a1"}
            ]),
        ),
        (
            "r2",
            json!([{"id":"b1","title":"api contract","status":"running","provider":"claude"}]),
        ),
        (
            "r3",
            json!([{"id":"c1","title":"worker","status":"done","provider":"claude"}]),
        ),
    ] {
        s.roster
            .insert(run.into(), crate::panes::tree(rows(&agents).to_vec()));
    }
    s.approvals.insert(
        "r2".into(),
        vec![json!({"approvalId":"q","kind":"question","status":"pending","agentId":"b1"})],
    );
}
/// Pasted prompts: long paragraphs that wrap, with few line breaks.
fn prompt() -> rune::TextEdit {
    let line = "Continue the egress work: the guest writes the certificate bundle, sets the environment for every process and reports back over the protocol. ";
    rune::TextEdit::new(format!("{}\n\n{}", line.repeat(4), line.repeat(12)))
}
fn home_place(s: &mut State) {
    home(s);
    s.options["sandboxes"] = json!([{"name":"host","available":true},{"name":"docker","available":true},{"name":"boxd","available":true}]);
    s.local_menu = true
}
fn home_apple(s: &mut State) {
    home(s);
    s.known = json!({"projects":[{"path":"/code/atlas","apple":true}]});
    s.options = json!({"drivers":[{"provider":"claude","label":"Claude Code","default":true,"model":"opus","effort":"medium",
        "models":[{"id":"opus","name":"Opus 5.5"}],"efforts":["low","medium","high","xhigh","max"]}],
        "sandboxes":[{"name":"host","available":true},{"name":"boxd","available":true}]})
}
/// A project with a team of its own, next to the profiles setup writes.
fn home_team(s: &mut State) {
    home_apple(s);
    let who = |name: &str, title: &str, tags: Value| json!({"name":name,"title":title,"tags":tags,"provider":"claude","source":"project","avatarSeed":format!("team-{name}")});
    let mut team = vec![
        who("alba", "Alba · Product engineer", json!([])),
        who("atlas", "Atlas · Backend engineer", json!([])),
        who("iris", "Iris · Frontend engineer", json!([])),
        who("nova", "Nova · Verification engineer", json!([])),
        who("orion", "Orion · Feature lead", json!(["lead"])),
        who("selene", "Selene · Planner", json!(["plan"])),
        who("themis", "Themis · Privacy reviewer", json!([])),
    ];
    for name in ["lead", "planner", "worker", "reviewer"] {
        let tags = if name == "planner" {
            json!(["plan"])
        } else {
            json!([])
        };
        team.push(json!({"name":name,"tags":tags,"provider":"claude","description":"Plans a goal: splits it among workers and leads"}))
    }
    s.teams
        .insert("/code/atlas".into(), json!({"profiles":team}));
    s.options["planners"] = json!([{"name":"lead","available":true},{"name":"orion","available":true},
        {"name":"planner","available":true,"default":true},{"name":"selene","available":true}])
}
fn home_team_menu(s: &mut State) {
    home_team(s);
    s.lead_menu = Some(crate::view::LeadMenu::default())
}
fn home_full(s: &mut State) {
    home_apple(s);
    s.prefs.repo = "/code/a-project-with-a-long-name".into();
    s.known = json!({"projects":[{"path":"/code/a-project-with-a-long-name","apple":true}]});
    s.base = "release/a-long-branch-name".into();
    s.branch = rune::TextEdit::new("feat/also-a-long-one");
    s.goal = rune::TextEdit::new("Fix the login redirect")
}
fn home_cloud(s: &mut State) {
    home(s);
    s.prefs.sandbox = "boxd".into()
}
fn home_long(s: &mut State) {
    home(s);
    s.goal = prompt()
}
fn home_branches(s: &mut State) {
    home(s);
    s.branches = json!({"suggestedBase":"main","defaultBranch":"main","branches":[
        "ci/fix-xcode-select","ci/release-xcode-fix","docs/readme-header","feat/hi-budd","feat/hi-budd-2",
        "feat/a-very-long-branch-name-that-somebody-wrote-without-thinking","fix/egress","main","release/0.4","spike/vsock"]});
    s.branch_menu = Some(crate::view::BranchMenu::default())
}
fn run_long(s: &mut State) {
    run(s);
    s.drafts.insert(("r1".into(), "a1".into()), prompt());
}
fn tabs(s: &mut State) {
    home(s);
    s.prefs.layout = Layout::Above
}
fn right(s: &mut State) {
    home(s);
    s.prefs.layout = Layout::Right
}
fn run(s: &mut State) {
    home(s);
    s.open("r1".into());
    s.agents = s.roster["r1"].clone();
    s.select_agent("a1".into());
    s.items.insert(
        "a1".into(),
        vec![
            json!({"id":"1","order":1,"kind":"say","text":"I split this into two pieces: the payment form and a review."}),
            json!({"id":"2","order":2,"kind":"tool","text":"Read src/checkout.ts","tool":{"name":"Read"}}),
        ],
    );
}
/// Two threads of different projects side by side.
fn run_split(s: &mut State) {
    overview(s);
    s.beside_in("r2", "b1".into());
}
/// More threads side by side than fit.
fn run_wide(s: &mut State) {
    overview(s);
    s.prefs.hide_overview = true;
    for _ in 0..3 {
        s.split(false)
    }
    s.go_pane("new-1")
}
/// A new pane with nothing written yet.
fn run_new(s: &mut State) {
    overview(s);
    s.split(false)
}
/// A new tab about to fork the thread it was split from.
fn run_fork(s: &mut State) {
    overview(s);
    s.split(false);
    let id = s.focus().to_owned();
    if let Some(t) = s.panes.tabs.get_mut(&id) {
        t.fork = true;
        t.goal = rune::TextEdit::new("Try the same thing with a drawer instead of a page")
    }
}
/// The project pane out over the page.
fn run_narrow(s: &mut State) {
    overview(s);
    s.panes.window = 800.;
    s.peek = true
}
fn overview(s: &mut State) {
    run(s);
    s.runs[0]["goalBranch"] = json!({"branch":"feat/checkout-redesign","base":"main"});
    s.agents[0]["model"] = json!("claude-opus-5-5");
    s.agents[0]["effort"] = json!("high");
    s.roster.insert("r1".into(), s.agents.clone());
    let files: Vec<_> = [
        ("src/checkout/form.tsx", 120, 14),
        ("src/checkout/total.ts", 32, 8),
        ("src/api/orders.ts", 18, 0),
        ("tests/checkout.test.ts", 64, 0),
        ("README.md", 4, 1),
        ("public/card.png", -1, -1),
    ]
    .iter()
    .map(|(p, a, r)| {
        if *a < 0 {
            json!({"path":p,"status":"added","added":null,"removed":null})
        } else {
            json!({"path":p,"status":"modified","added":a,"removed":r})
        }
    })
    .collect();
    s.details.insert("files", json!({"files":files}));
    s.details.insert("goal", json!({"state":"ready","branch":"feat/checkout-redesign","base":"main","goal":"Redesign the checkout","summary":"The checkout is **one page** now: address, card and total together.\n\n- more"}));
    s.details.insert("evidence", json!({"records":[
        {"evidenceId":"1","origin":"service","outcome":"pass","summary":"tests"},{"evidenceId":"2","origin":"service","outcome":"pass","summary":"types"},
        {"evidenceId":"3","origin":"runner","outcome":"fail","summary":"lint: 2 unused imports in src/checkout/form.tsx"},{"evidenceId":"4","origin":"service","outcome":"pass","summary":"build"}]}));
    s.details.insert("lifecycle", json!([
        {"type":"run.created","ts":"2026-12-26T19:15:25Z","text":"Run created."},
        {"type":"agent.spawned","agentId":"a2","ts":"2026-12-26T19:15:56Z","text":""},
        {"type":"agent.wake_armed","agentId":"a1","ts":"2026-12-26T19:15:59Z","text":"Agent a1 ended its turn."},
        {"type":"agent.done","agentId":"a2","ts":"2026-12-26T19:18:20Z","text":""},
        {"type":"run.goal_completed","ts":"2026-12-26T19:20:07Z","text":"The work is ready on feat/checkout-redesign: open a pull request into main, or keep the branch."}]));
}
/// Every agent across four projects, on a busy day.
/// Search over an open thread, before anything is typed.
fn search(s: &mut State) {
    agents(s);
    s.page = crate::model::Page::Run;
    s.prefs.repo = "/code/beluna".into();
    s.attend("t3", "s3");
    s.skills.insert("/code/beluna".into(), known_skills());
}
fn search_find(s: &mut State) {
    search(s);
    s.search.open = true;
    s.search.query = rune::TextEdit::new("no")
}
fn search_model(s: &mut State) {
    search(s);
    s.search.open = true;
    s.search.query = rune::TextEdit::new("model")
}
fn agents(s: &mut State) {
    run(s);
    let at = |min: i64| crate::view::now() - min * 60_000;
    let ago = |min: i64| rune_time(at(min));
    s.runs = ["checkout docs", "checkout redesign", "rsvp emails", "guest checkout", "docs site", "fig facts", "preview links", "phone guest list", "receipts"].iter().enumerate().map(|(i, name)| {
        let repo = ["atlas", "beluna", "beluna", "beluna", "moonpool", "orchard", "beluna", "beluna", "beluna"][i];
        let label = ["", "", "", "", "", "check two facts about figs", "fix the preview links", "", ""][i];
        json!({"id":format!("t{i}"),"title":name,"label":label,"state":"idle","repo":format!("https://github.com/acme/{repo}.git")})
    }).collect();
    s.known = json!({"projects":[{"path":"/code/atlas","repo":"https://github.com/acme/atlas.git"},{"path":"/code/beluna","repo":"https://github.com/acme/beluna.git"},{"path":"/code/orchard","repo":"https://github.com/acme/orchard.git"}]});
    let team = |names: &[(&str, &str)]| json!({"profiles":names.iter().map(|(p, n)| json!({"name":p,"title":n,"avatarSeed":p})).collect::<Vec<_>>()});
    s.teams.insert(
        "/code/atlas".into(),
        team(&[("milo", "Milo"), ("ada", "Ada"), ("kit", "Kit")]),
    );
    s.teams.insert(
        "/code/beluna".into(),
        team(&[
            ("selene", "Selene · Planner"),
            ("alba", "Alba"),
            ("nova", "Nova"),
            ("lyra", "Lyra"),
            ("vega", "Vega"),
            ("iris", "Iris"),
            ("orion", "Orion"),
        ]),
    );
    s.teams.insert(
        "/code/orchard".into(),
        team(&[("nova", "Nova"), ("ive", "Ive")]),
    );
    for (r, crew) in [
        (
            "t0",
            vec![
                ("m", "milo", "setup steps"),
                ("a", "ada", "screens"),
                ("k", "kit", "copy"),
            ],
        ),
        ("t1", vec![("s1", "selene", "")]),
        ("t2", vec![("l", "lyra", "reminders")]),
        (
            "t3",
            vec![
                ("s3", "selene", ""),
                ("al", "alba", "payment form"),
                ("n3", "nova", "review"),
            ],
        ),
        ("t5", vec![("n5", "nova", "")]),
        ("t6", vec![("v", "vega", "")]),
        ("t7", vec![("i", "iris", "")]),
        ("t8", vec![("a8", "alba", "")]),
    ] {
        let lead = crew[0].0;
        let crew: Vec<_> = crew.iter().map(|(id, p, part)| json!({"id":id,"profile":p,"title":part,"parent":if *id == lead { serde_json::Value::Null } else { json!(lead) },"status":"running"})).collect();
        s.apply(crate::Event::Data(
            crate::Query::Agents(r.into()),
            Ok(json!(crew)),
        ));
    }
    s.approvals.clear();
    s.approvals.insert("t0".into(), vec![json!({"approvalId":"q1","kind":"question","status":"pending","requestedBy":{"agentId":"m"},"createdAt":ago(2),"question":"Which card provider should the docs name?",
        "subject":{"why":"The setup steps have to show one provider’s keys. The code already takes payments with Stripe. Adyen is only named in an old plan.","recommend":"Stripe",
        "options":[{"label":"Stripe","leads":"Matches the code. Done in minutes."},{"label":"Adyen","leads":"Needs a new account and a change to payments.ts."}],
        "sources":[{"name":"payments.ts","attachment":"att-1"},{"name":"plan.md:4-9","attachment":"att-2"}],"waiting":["a","k"]}})]);
    s.approvals.insert("t1".into(), vec![json!({"approvalId":"q2","kind":"question","status":"pending","requestedBy":{"agentId":"s1"},"createdAt":ago(11),"question":"Can I open the pull request?","subject":{"options":["Yes","Not yet"]}})]);
    for id in ["q1", "q2"] {
        s.answers.insert(id.into(), Default::default());
    }
    let p = |id: &str, profile: &str, title: &str| json!({"agentId":id,"profile":profile,"avatarSeed":null,"title":title});
    let none = json!({"total":0,"working":0,"done":0,"failed":0});
    let ended = |i: usize, min: i64, id: &str, who: &str, outcome: &str, text: &str| {
        let mut r = p(id, who, "");
        r["outcome"] = json!(outcome);
        r["text"] = json!(text);
        json!({"runId":format!("t{i}"),"state":"ended","at":at(min),"lead":p(id, who, ""),"on":[],"helpers":none,"trouble":null,"result":r})
    };
    let mut stuck = p("l", "lyra", "reminders");
    stuck["text"] = json!("keeps hitting the same error");
    s.page = Page::Team;
    s.come_back();
    s.feed = json!({"threads":[
        {"runId":"t3","state":"working","at":at(1),"lead":p("s3", "selene", ""),"on":[p("al", "alba", "payment form"), p("n3", "nova", "review")],"helpers":{"total":2,"working":2,"done":0,"failed":0},"trouble":null,"result":null},
        {"runId":"t2","state":"working","at":at(1),"lead":p("l", "lyra", ""),"on":[p("l", "lyra", "reminders")],"helpers":none,"trouble":stuck,"result":null},
        {"runId":"t4","state":"working","at":at(1),"lead":p("w", "planner", "planner"),"on":[p("w1", "worker", "page 1"), p("w2", "reviewer", "page 2")],"helpers":{"total":14,"working":9,"done":5,"failed":0},"trouble":null,"result":null},
        ended(5, 60, "n5", "nova", "unproven", "Both facts hold, but I had no web access, so neither is checked against a source."),
        ended(7, 120, "i", "iris", "proven", "The guest list now fits a phone"),
        ended(6, 180, "v", "vega", "failed", "Stopped. The preview build fails the same way on main, so the cause isn’t in this change."),
        ended(8, 300, "a8", "alba", "proven", "Receipts go out after each payment")
    ]});
}
fn rune_time(ms: i64) -> String {
    // Civil date from days since 1970 (Howard Hinnant's algorithm).
    let (days, ms) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        doy - (153 * mp + 2) / 5 + 1,
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}
/// The second question opened: it came without a reason.
fn agents_shut(s: &mut State) {
    agents(s);
    s.asking = Some("q2".into())
}
fn agents_swarm(s: &mut State) {
    agents(s);
    s.approvals.clear();
    s.feed["threads"] = json!([s.feed["threads"][2]]);
    s.feed["threads"][0]["helpers"] = json!({"total":50,"working":32,"done":15,"failed":2});
}
fn agents_quiet(s: &mut State) {
    agents(s);
    s.approvals.clear();
    s.feed["threads"] = json!(s.feed["threads"].as_array().unwrap()[3..].to_vec());
    s.news_from = crate::view::now();
}
fn agents_few(s: &mut State) {
    agents(s);
    s.prefs.shown = vec!["beluna".into(), "orchard".into()];
}
fn agents_filter(s: &mut State) {
    agents_few(s);
    s.filtering = true
}
fn agents_none(s: &mut State) {
    agents(s);
    s.approvals.clear();
    s.feed = json!({"threads":[]});
    s.teams.clear();
}
/// Many workers at once beside a profile the user made.
fn overview_swarm(s: &mut State) {
    overview_team(s);
    let mut all = vec![
        json!({"id":"a1","title":"planner","status":"running","profile":"planner","provider":"claude","activity":{"text":"Reading 3 reports"}}),
        json!({"id":"d1","parent":"a1","title":"empty states","status":"running","profile":"designer","provider":"codex","activity":{"text":"Drawing the empty cart"}}),
    ];
    for i in 0..14 {
        all.push(json!({"id":format!("w{i}"),"parent":"a1","title":format!("page {}", i + 1),"profile":"worker","provider":"claude",
            "status":if i < 5 { "done" } else { "running" },"activity":{"text":"Editing 2 files"}}))
    }
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(json!(all)),
    ));
    s.approvals.insert("r1".into(), vec![json!({"approvalId":"q1","kind":"question","status":"pending","agentId":"w8","question":"Which card provider?"})]);
}
/// A project's team at work: a lead with its helpers, someone waiting, someone asking, and who is free.
fn overview_team(s: &mut State) {
    run(s);
    s.known =
        json!({"projects":[{"path":"/code/atlas","repo":"https://github.com/acme/atlas.git"}]});
    s.teams.insert("/code/atlas".into(), json!({"profiles":[
        {"name":"planner","title":"Nora","source":"project","provider":"claude"},{"name":"lead","source":"project","provider":"claude"},
        {"name":"worker","title":"Milo","source":"project","provider":"claude"},{"name":"reviewer","source":"project","provider":"claude"},
        {"name":"designer","source":"project","provider":"codex"},{"name":"signal","title":"signal","source":"project","provider":"fx"}]}));
    let agents = json!([
        {"id":"a1","title":"planner","status":"running","profile":"planner","provider":"claude","activity":{"kind":"wait","text":"Waiting","wake":{"agents":["a2","a5"]}}},
        {"id":"a2","parent":"a1","title":"payments","status":"running","profile":"lead","provider":"claude","activity":{"kind":"wait","text":"Waiting","wake":{"agents":["a3","a4"]}}},
        {"id":"a3","parent":"a2","title":"card form","status":"running","profile":"worker","provider":"claude","activity":{"kind":"edit","text":"Editing form.tsx"}},
        {"id":"a4","parent":"a2","title":"receipts","status":"done","profile":"worker","provider":"claude","result":{"typed":{"schema":"handback@1","value":{"status":"done","outcome":"Receipts are emailed after each payment."}}}},
        {"id":"a5","parent":"a1","title":"docs","status":"running","profile":"worker","provider":"claude"},
    ]);
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(agents),
    ));
    s.approvals.insert("r1".into(), vec![json!({"approvalId":"q1","kind":"question","status":"pending","agentId":"a5","question":"Which card provider?"})]);
}
/// Agents that started and last reported this many seconds ago.
fn timed(s: &mut State, times: &[(&str, i64, i64)]) {
    let iso = |ago: i64| {
        let at = crate::view::now() / 1000 - ago;
        let (days, sec) = (at.div_euclid(86_400) + 719_468, at.rem_euclid(86_400));
        // The civil date, with years starting in March.
        let era = days.div_euclid(146_097);
        let doe = days.rem_euclid(146_097);
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let (d, m) = (doy - (153 * mp + 2) / 5 + 1, (mp + 2) % 12 + 1);
        let y = yoe + era * 400 + i64::from(m <= 2);
        let (h, min) = (sec / 3600, sec / 60 % 60);
        json!(format!(
            "{y:04}-{m:02}-{d:02}T{h:02}:{min:02}:{:02}.000Z",
            sec % 60
        ))
    };
    for (id, began, last) in times {
        if let Some(a) = s.agents.iter_mut().find(|a| a["id"] == *id) {
            a["createdAt"] = iso(*began);
            a["updatedAt"] = iso(*last)
        }
    }
}
/// The project pane: parts at every stage.
fn tasks(s: &mut State) {
    overview_team(s);
    s.overview = Overview::Tasks;
    s.runs[0]["state"] = json!("running");
    let built = |pass: Option<bool>, merged: bool| {
        json!({"commit":"c","verification":pass.map(|p| json!({"pass":p})),
            "merge":merged.then(|| json!({"state":"merged"}))})
    };
    let agents = json!([
        {"id":"a1","title":"planner","status":"running","profile":"planner","provider":"claude","activity":{"kind":"wait","text":"Waiting","wake":{"agents":["a3","a6"]}}},
        {"id":"a8","parent":"a1","title":"receipts","status":"done","task":"Email a receipt after each payment. You own src/mail; reuse the order's total, don't compute it again. Done when a paid order sends one email, proven by `bun test receipt`.","profile":"worker","result":built(Some(true), true)},
        {"id":"a3","parent":"a1","title":"card form","task":"Put the address, card and total on one page. You own src/checkout. Show each error under its own field. Done when a card can be entered and refused without leaving the page.","status":"running","profile":"worker","activity":{"kind":"edit","text":"Editing form.tsx"}},
        {"id":"a5","parent":"a1","title":"docs","task":"Describe the new checkout in README.md, with the card provider we use.","status":"running","profile":"worker"},
        {"id":"a7","parent":"a1","title":"order api","task":"Return the order's total with tax from the API, so that the page doesn't compute it. You own src/api/orders.ts.","status":"done","profile":"worker","result":built(None, false)},
        {"id":"a6","parent":"a1","title":"empty states","task":"Design the page for an empty basket and for an order that fails.","status":"running","profile":"designer","activity":{"kind":"wait","text":"Waiting","wake":{"agents":["a3"]}}},
        {"id":"rv","parent":"a1","title":"order api review","status":"running","profile":"reviewer","activity":{"kind":"read","text":"Looking at the changes"}},
    ]);
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(agents),
    ));
    s.details.insert("goal", json!({"state":"working","goal":"Redesign the checkout as one page, email receipts, and show the total as people type."}));
    s.details.insert("files", json!({"files":[
        {"path":"src/mail/receipt.ts","added":64,"removed":3,"agentId":"a8"},{"path":"tests/receipt.test.ts","added":30,"removed":0,"agentId":"a8"}]}));
    s.details.insert("board", json!({"more":false,"tasks":[
        {"taskId":"wrk-form","title":"card form","task":"Put the address, card and total on one page. You own src/checkout. Show each error under its own field. Done when a card can be entered and refused without leaving the page.","status":"claimed","holder":"a3","blockedBy":[],"outcomes":[{"id":"fields","state":"accepted","blockers":[]},{"id":"errors","state":"ready","blockers":[]}]},
        {"taskId":"wrk-e2e","title":"end-to-end test","status":"open","holder":null,"blockedBy":["wrk-form"],"outcomes":[{"id":"pass","state":"waiting","blockers":["wrk-form.errors"]}]}]}));
    timed(
        s,
        &[
            ("a8", 540, 190),
            ("a3", 101, 4),
            ("a5", 38, 5),
            ("a7", 300, 52),
            ("a6", 125, 9),
        ],
    );
}
/// The same with a helper's thread open, so the board takes the other one's question.
fn tasks_ask(s: &mut State) {
    tasks(s);
    if let Some(ask) = s.approvals.get_mut("r1").and_then(|a| a.first_mut()) {
        ask["question"] = json!("Which card provider should the docs describe?");
        ask["subject"]["options"] = json!(["Stripe", "Adyen"]);
        ask["subject"]["recommend"] = json!("Stripe");
    }
    s.select_agent("a3".into())
}
/// A made-up page of a shop, as an agent's screenshot would show it.
fn page_picture(w: u32, h: u32) -> rune::Pixels {
    let mut rgba = [0xf6, 0xf5, 0xf2, 255].repeat((w * h) as usize);
    let left = w / 10;
    let inner = w - 2 * left;
    let mut fill = |x: u32, y: u32, width: u32, height: u32, c: [u8; 3]| {
        for row in y..(y + height).min(h) {
            for col in x..(x + width).min(w) {
                let i = ((row * w + col) * 4) as usize;
                rgba[i..i + 3].copy_from_slice(&c)
            }
        }
    };
    fill(0, 0, w, h / 12, [0x1f, 0x3d, 0x36]);
    fill(left, h / 32, inner / 5, h / 40, [0xf6, 0xf5, 0xf2]);
    fill(left, h / 6, inner / 2, h / 22, [0x22, 0x22, 0x26]);
    for (n, y) in (0..3).map(|n| (n, h * (27 + n * 16) / 100)) {
        let edge = if n == 1 {
            [0xc8, 0x3b, 0x31]
        } else {
            [0xcf, 0xcc, 0xc4]
        };
        fill(left, y, inner, h / 11, edge);
        fill(left + 3, y + 3, inner - 6, h / 11 - 6, [255; 3]);
        fill(left + 20, y + h / 28, inner / 3, h / 60, [0x8a, 0x88, 0x82]);
        if n == 1 {
            fill(
                left,
                y + h / 11 + 8,
                inner * 2 / 5,
                h / 70,
                [0xc8, 0x3b, 0x31],
            )
        }
    }
    fill(left, h * 78 / 100, inner, h / 11, [0x1f, 0x3d, 0x36]);
    fill(
        w / 2 - inner / 10,
        h * 78 / 100 + h / 27,
        inner / 5,
        h / 55,
        [255; 3],
    );
    rune::Pixels::from_rgba(w, h, rgba)
}
/// What the card form's agent attached.
fn proof(s: &mut State) {
    s.details.insert("evidence", json!({"next":null,"records":[
        {"origin":"runner","outcome":"pass","verifier":{"name":"command"},"vfyId":"v","summary":"default: bun test","excerpt":"41 pass\n 0 fail\nRan 41 tests across 6 files. [1.92s]"},
        {"evidenceId":"evd-1","origin":"agent","agentId":"a3","outcome":"pass","verifier":{"name":"exhibit"},"vfyId":null,"summary":"A refused card says why, under its own field","artifacts":[{"name":"refused.png","mediaType":"image/png"}]},
        {"evidenceId":"evd-2","origin":"agent","agentId":"a3","outcome":"pass","verifier":{"name":"exhibit"},"vfyId":null,"summary":"The same page on a phone","artifacts":[{"name":"phone.png","mediaType":"image/png"}]},
        {"evidenceId":"evd-3","origin":"agent","agentId":"a3","outcome":"pass","verifier":{"name":"exhibit"},"vfyId":null,"summary":"What the card service answered","artifacts":[{"name":"card.log","mediaType":"text/plain"}]}]}));
    let at = |n: u8, name: &str| format!("runs/{}/evidence/evd-{n}/artifacts/{name}", s.run);
    let (wide, tall, log) = (at(1, "refused.png"), at(2, "phone.png"), at(3, "card.log"));
    use crate::view::viewer::Picture;
    s.pictures
        .insert(wide, Picture::Ready(page_picture(1200, 800)));
    s.pictures
        .insert(tall, Picture::Ready(page_picture(390, 844)));
    let lines: Vec<_> = (1..=60)
        .map(|n| json!({"n":n,"text":format!("12:04:{:02} POST /charges 402 card_declined attempt={n}", n % 60)}))
        .collect();
    s.slices.insert(log, json!({"lines":lines,"total":60}));
}
/// Reports in the thread: one with something to decide and pictures, and a clean one.
fn handback(s: &mut State) {
    let back = |n: u64, id: &str, h: Value| {
        let mut v = say(n, &format!("{n:02}"), field(&h, "outcome"));
        v["kind"] = json!("handoff");
        v["child"] = json!({"agentId":id,"status":"done","handback":h});
        v
    };
    tasks_done(s);
    proof(s);
    s.items.insert("a1".into(), vec![
        say(1, "01", "Two parts are back, and one of them has a question for you."),
        back(2, "a3", json!({"status":"done","outcome":"Address, card and total are on one page, with each error under its field.",
            "changed":[{"path":"src/checkout/form.tsx","what":"One form for the three parts"},{"path":"src/checkout/errors.ts","what":"What each refusal says"}],
            "checked":[{"check":"bun test","result":"passed","note":"41 passed"},{"check":"bun run test:workers","result":"failed","note":"env.test.ts expects a card key"},{"check":"the page in Safari","result":"not run","note":null}],
            "risks":[],"decide":["Keep the old checkout address, or redirect it?"]})),
        back(3, "a8", json!({"status":"done","outcome":"Each paid order now emails one receipt.","changed":[{"path":"src/mail/receipt.ts","what":null}],
            "checked":[{"check":"bun test receipt","result":"passed","note":"12 passed"}],"risks":[],"decide":[]})),
    ]);
    s.select_agent("a1".into())
}
/// A page with a lot to confirm before it is used.
fn handback_many(s: &mut State) {
    handback(s);
    // By a helper nobody named: in a swarm the report is a card.
    s.prefs.hide_overview = true;
    for a in s.agents.iter_mut().filter(|a| a["id"] == "a3") {
        a["who"] = json!("");
        a["called"] = json!("")
    }
    if let Some(v) = s.items.get_mut("a1").and_then(|i| i.get_mut(1)) {
        v["child"]["handback"]["risks"] = json!([
            "All farm details are invented, confirm or swap before launch: name, address, phone and email",
            "Varieties and their tasting notes are sample copy",
            "The season is a sample: mid-June to October",
            "The prices are samples: basket $14, flat $55",
            "System fonts only: Windows and Android show another serif"
        ])
    }
}
/// A helper's thread: what it was asked, laid out, and folded to what it is for.
fn brief(s: &mut State) {
    tasks_done(s);
    s.prefs.hide_overview = true;
    let words = |t: &str| json!([{"t":"text","text":t}]);
    let list = |all: &[&str]| json!({"t":"list","ordered":false,"items":all.iter().map(|t| json!({"checked":null,"blocks":[{"t":"paragraph","children":[{"t":"code","text":t}]}]})).collect::<Vec<_>>()});
    let part = |t: &str| json!({"t":"paragraph","children":[{"t":"strong","children":words(t)}]});
    for a in s.agents.iter_mut().filter(|a| a["id"] == "a3") {
        a["brief"] = json!([{"t":"paragraph","children":words("Put the address, card and total on one page, so people pay without going back.")},
            part("Files"), list(&["src/checkout/form.tsx", "src/checkout/errors.ts"]),
            part("Prove it"), list(&["bun test checkout"])])
    }
    s.items.insert(
        "a3".into(),
        vec![say(1, "01", "The three parts are on one page now.")],
    );
    s.select_agent("a3".into())
}
fn brief_open(s: &mut State) {
    brief(s);
    s.expanded.insert("task-a3".into());
}
fn handback_closed(s: &mut State) {
    handback(s);
    s.prefs.hide_overview = true
}
/// The proof of a part, large: a picture, and a log beside it.
fn viewer(s: &mut State) {
    tasks_open(s);
    let a = crate::find(&s.agents, "a3").clone();
    let items = crate::view::tasks::attached(s, &a);
    s.look(items, 0, (0.85, 0.6))
}
fn viewer_log(s: &mut State) {
    viewer(s);
    if let Some(v) = &mut s.viewer {
        v.at = 2
    }
}
/// A finished part opened: its brief, what came back, its files and what proves it.
fn tasks_open(s: &mut State) {
    tasks_done(s);
    s.task = "a3".into();
    s.overview = Overview::Task;
    proof(s)
}
/// The same work, over: what came of it.
fn tasks_done(s: &mut State) {
    tasks(s);
    s.runs[0]["state"] = json!("done");
    s.approvals.clear();
    let landed = |id: &str, value: Value| json!({"commit":"c","verification":{"id":id,"pass":true,"review":{"passed":true,"agentId":format!("r{id}")}},"merge":{"state":"merged","target":"feat/checkout-redesign"},"typed":{"schema":"handback@1","value":value}});
    let agents = json!([
        {"id":"a1","title":"planner","status":"done","profile":"planner","provider":"claude"},
        {"id":"a3","parent":"a1","title":"card form","task":"Put the address, card and total on one page. You own src/checkout. Show each error under its own field. Done when a card can be entered and refused without leaving the page.","status":"done","profile":"worker","result":landed("v", json!({"outcome":"One page.","checked":[{"check":"bun test","result":"passed"},{"check":"the page in Safari","result":"not run"}]}))},
        {"id":"a8","parent":"a1","title":"receipts","status":"done","task":"Email a receipt after each payment. You own src/mail; reuse the order's total, don't compute it again. Done when a paid order sends one email, proven by `bun test receipt`.","profile":"worker","result":landed("w", json!({"outcome":"Receipts are emailed.","risks":[]}))},
        {"id":"a6","parent":"a1","title":"live total","task":"Show the total as people type, with the tax of their country.","status":"failed","profile":"designer","result":{"summary":"The total needs a price for each country, and the API doesn't return one."}},
    ]);
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(agents),
    ));
    s.agents.push(json!({"id":"rv","parent":"a1","title":"checkout review","status":"done","profile":"reviewer",
        "task":"Acceptance criteria:\n- One page from basket to payment\n- Each error shows under its field\n\nThe change was made for this task:\nPut it all on one page.",
        "result":{"typed":{"schema":"review-verdict@2","value":{"passed":true,"requirements":[
            {"text":"Address, card and total are on one page","state":"met","proof":"src/checkout/form.tsx:18"},
            {"text":"Each error shows under its own field","state":"met","proof":"bun test form: 6 passed"},
            {"text":"A card can be refused without leaving the page","state":"unproven","proof":"nobody ran it in a browser"}],"findings":[{"text":"The total flickers once on load","file":"src/checkout/form.tsx"}]}}}}));
    s.details.insert("board", json!({"tasks":[]}));
    s.details.insert("files", json!({"files":[
        {"path":"src/checkout/form.tsx","added":120,"removed":14,"agentId":"a3"},
        {"path":"src/mail/receipt.ts","added":64,"removed":3,"agentId":"a8"},{"path":"tests/receipt.test.ts","added":30,"removed":0,"agentId":"a8"}]}));
    s.details.insert("goal", json!({"state":"ready","goal":"Redesign the checkout as one page, email receipts, and show the total as people type.",
        "summary":"The checkout is **one page** now, and each payment emails a receipt.\n\n- **Card form:** landed.\n- **To decide:** keep the old checkout address, or redirect it?"}));
    s.details.insert("evidence", json!({"records":[{"origin":"service","outcome":"pass","verifier":{"name":"legacy-judge"},"vfyId":"v"},{"origin":"runner","outcome":"pass","verifier":{"name":"merge-up"},"vfyId":"v"},{"origin":"runner","outcome":"not_run","verifier":{"name":"command"},"vfyId":"v","summary":"default: no command is configured for this check"},
        {"origin":"runner","outcome":"pass","verifier":{"name":"scope"},"vfyId":"v","reach":{"units":1}},
        {"origin":"runner","outcome":"fail","verifier":{"name":"tests-kept"},"vfyId":"w","reach":{"units":1},"summary":"Test removed: \"totals the order\" (tests/receipt.test.ts)","excerpt":"Test removed: \"totals the order\" (tests/receipt.test.ts)"}]}));
}
fn tasks_swarm(s: &mut State) {
    overview_swarm(s);
    s.runs[0]["state"] = json!("running");
    s.overview = Overview::Tasks;
    let ids: Vec<_> = (0..14).map(|i| (format!("w{i}"), 60 + i * 13)).collect();
    let times: Vec<_> = ids
        .iter()
        .map(|(id, at)| (id.as_str(), at + 120, *at))
        .collect();
    timed(s, &times)
}
fn tasks_none(s: &mut State) {
    overview_team(s);
    s.agents.truncate(1);
    s.agents[0]["status"] = json!("done");
    s.overview = Overview::Tasks
}
fn overview_files(s: &mut State) {
    overview(s);
    s.overview = Overview::Files
}
/// Every mood at once, one helper each.
fn moods(s: &mut State) {
    overview(s);
    let mut all = vec![
        json!({"id":"a1","title":"planner","status":"running","profile":"planner","activity":{"kind":"think","text":"Thinking"}}),
    ];
    for (i, (name, status, kind)) in [
        ("wake", "pending", ""),
        ("think", "running", "plan"),
        ("read", "running", "read"),
        ("write", "running", "edit"),
        ("talk", "running", "message"),
        ("wait", "running", "wait"),
        ("ask", "running", "wait"),
        ("cheer", "done", ""),
        ("upset", "failed", ""),
        ("asleep", "paused", ""),
    ]
    .iter()
    .enumerate()
    {
        all.push(
            json!({"id":format!("m{i}"),"parent":"a1","title":name,"status":status,
            "profile":format!("member-{i}"),"activity":{"kind":kind,"text":name}}),
        )
    }
    s.agents = all;
    s.approvals.insert("r1".into(), vec![json!({"approvalId":"q1","kind":"question","status":"pending","agentId":"m6","question":"Which one?"})]);
    s.cheers.insert("m7".into(), i64::MAX - 1);
}
fn overview_activity(s: &mut State) {
    overview(s);
    s.overview = Overview::Activity
}
fn run_failed(s: &mut State) {
    home(s);
    s.runs.insert(0, json!({"id":"r9","title":"Hi","goal":"Hi","state":"failed","reason":"could not create feat/hi: git push failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled. Git on this machine isn't signed in to the repository. Sign in (for GitHub: `gh auth login`, then `gh auth setup-git`) and start again."}));
    s.open("r9".into());
    s.agents.clear();
}
fn run_refused(s: &mut State) {
    talk(
        s,
        "Hi",
        json!([{"id":"a1","title":"hi","profile":"planner","status":"done","provider":"claude"}]),
        vec![say(
            1,
            "2026-12-26T19:32:20Z",
            "Hi! What's on your mind today?",
        )],
    );
    for r in s.runs.iter_mut().filter(|r| field(r, "goal") == "Hi") {
        r["state"] = json!("failed");
        r["reason"] = json!(
            "could not create feat/hi: git push failed. Check push access to the repository."
        );
    }
}
fn run_starting(s: &mut State) {
    home(s);
    s.runs
        .insert(0, json!({"id":"r9","goal":"Hi","state":"starting"}));
    s.open("r9".into());
    s.agents.clear();
}
fn say(n: u64, at: &str, text: &str) -> Value {
    json!({"id":n.to_string(),"order":n,"at":at,"kind":"say","text":text})
}
fn step(n: u64, at: &str, kind: &str, text: &str) -> Value {
    json!({"id":n.to_string(),"order":n,"at":at,"kind":"tool","text":text,"tool":{"kind":kind,"name":"Bash"}})
}
/// A project's skills, the user's, two plugins', and one turned off.
fn known_skills() -> Value {
    let mut all = vec![
        json!({"id":"payments-rules","name":"payments-rules","source":"project","scripts":0,"guides":3,"description":"How money moves in this project: amounts, refunds, and what may never be logged. Use before touching anything that charges a card."}),
        json!({"id":"release-notes","name":"release-notes","source":"project","scripts":1,"guides":0,"description":"Writes the notes for a release from what changed since the last one."}),
        json!({"id":"verify-checkout","name":"verify-checkout","source":"project","scripts":2,"guides":3,"description":"Walks the checkout with a good card, a refused one and an expired one, and says what a customer would see at each step."}),
        json!({"id":"old-migration","name":"old-migration","source":"project","off":true,"scripts":0,"guides":0,"description":"Moves a table from the first schema to the second."}),
        json!({"id":"animate","name":"animate","source":"user","scripts":0,"guides":1,"description":"Builds an animation from scratch, in the order that decides whether it feels right."}),
        json!({"id":"break-ui","name":"break-ui","source":"user","scripts":0,"guides":0,"description":"Tries to break a screen with long names, empty lists and slow answers."}),
    ];
    for name in ["build", "deploy", "observe"] {
        all.push(json!({"id":format!("expo:{name}"),"name":format!("expo:{name}"),"plugin":"expo","source":"plugin","scripts":0,"guides":2,"description":format!("Expo's own way to {name} an app.")}))
    }
    for name in ["ai-sdk", "verification"] {
        all.push(json!({"id":format!("vercel:{name}"),"name":format!("vercel:{name}"),"plugin":"vercel","source":"plugin","scripts":0,"guides":0,"description":"From Vercel."}))
    }
    json!(all)
}
fn with_known(s: &mut State) {
    let repo = s.team_path("r1").unwrap_or_else(|| s.prefs.repo.clone());
    s.runs[0]["skills"] = json!(["verify-checkout"]);
    s.skills.insert(repo, known_skills());
}
fn typing(s: &mut State, t: &str) {
    let mut d = rune::TextEdit::new(t);
    d.set_caret(t.len());
    d.focused = true;
    s.drafts.insert(("r1".into(), "a1".into()), d);
    crate::view::skill_changed(s, "message-a1")
}
fn skills_open(s: &mut State) {
    chat_people(s);
    with_known(s);
    typing(s, "Check it with /")
}
fn skills_find(s: &mut State) {
    chat_people(s);
    with_known(s);
    typing(s, "Check it with /ver")
}
fn skills_plugin(s: &mut State) {
    chat_people(s);
    with_known(s);
    typing(s, "/zzz")
}
fn skills_home(s: &mut State) {
    home(s);
    s.skills.insert(s.prefs.repo.clone(), known_skills());
    s.goal = rune::TextEdit::new("/");
    s.goal.set_caret(1);
    crate::view::skill_changed(s, "goal")
}
fn skills_chips(s: &mut State) {
    chat_people(s);
    with_known(s);
    let t = "Try it with /verify-checkout, then follow /payments-rules for the refund";
    let mut d = rune::TextEdit::new(t);
    for name in ["payments-rules", "verify-checkout"] {
        if let Some(at) = t.find(&format!("/{name}")) {
            d.replace_with_pill(at..at + name.len() + 1, name, name)
        }
    }
    s.drafts.insert(("r1".into(), "a1".into()), d);
}
fn skills_used(s: &mut State) {
    let mut open = step(3, "03", "read", "Open the payments-rules skill");
    open["tool"]["skills"] = json!(["payments-rules"]);
    talk(
        s,
        "Try the new checkout with /verify-checkout and tell me what breaks",
        json!([{"id":"a1","title":"planner","status":"done","profile":"planner","provider":"claude"}]),
        vec![
            open,
            step(4, "03", "command", "Run bun test checkout"),
            say(
                5,
                "04",
                "Two things break. A refused card leaves the button spinning, and an expired one shows the bank's raw message.",
            ),
        ],
    );
    with_known(s);
    s.prefs.tools = true;
}
fn skill_read(s: &mut State) {
    skills_used(s);
    let words = |t: &str| json!([{"t":"text","text":t}]);
    let head = |n: u64, t: &str| json!({"t":"heading","level":n,"children":words(t)});
    let para = |t: &str| json!({"t":"paragraph","children":words(t)});
    let long = "Start from a clean cart each time, or a leftover discount hides the real total. Write down what the page says, word for word, before you look at the code.";
    let mut page = json!({"path":"/tmp/verify-checkout/SKILL.md","file":"SKILL.md","text":"",
        "skill": known_skills()[2],
        "files":[{"path":"scripts/pay.sh","kind":"script"},{"path":"scripts/refund.sh","kind":"script"},{"path":"guides/cards.md","kind":"guide"}],
        "blocks":[head(1,"Verify checkout"), para(long),
            head(2,"Before you start"), para(long),
            {"t":"list","ordered":true,"items":[[para("Start the app on a free port.")],[para("Open the cart with one item.")]]},
            head(2,"The three cards"), para(long),
            {"t":"code","lang":"sh","text":"bash scripts/pay.sh 4242"},
            {"t":"paragraph","children":[{"t":"text","text":"Every number is in "},{"t":"link","href":"guides/cards.md","children":words("the card guide")},{"t":"text","text":"."}]},
            head(2,"What to report"), para(long), para(long), para(long),
            head(2,"When it fails"), para(long), para(long)]});
    page["description"] = Value::Null;
    let repo = s.team_path("r1").unwrap_or_default();
    s.read_skill(repo, "verify-checkout");
    if let Some(r) = &mut s.reader {
        r.pages.insert(String::new(), page);
    }
}
fn skill_short(s: &mut State) {
    skill_read(s);
    if let Some(p) = s.reader.as_mut().and_then(|r| r.pages.get_mut("")) {
        p["files"] = json!([]);
        p["blocks"] = json!([p["blocks"][1].clone()])
    }
}
fn member_skills(s: &mut State) {
    member(s);
    s.skills.insert(s.prefs.repo.clone(), known_skills());
}
/// Tagging one of them.
fn chat_tag(s: &mut State) {
    chat_people(s);
    let mut d = rune::TextEdit::new("Ask @");
    d.set_caret(5);
    s.drafts.insert(("r1".into(), "a1".into()), d);
    crate::view::tag_changed(s, "message-a1")
}
/// A thread led by someone the user made, with their own team.
fn chat_people(s: &mut State) {
    let mut done = say(6, "06", "");
    done["kind"] = json!("handoff");
    done["child"] = json!({"agentId":"a2","status":"done","handback":{"status":"done","outcome":"The form fits on one page, with card and Apple Pay.","checked":[{"check":"bun test","result":"passed"}]}});
    let mut plan = say(3, "03", "");
    plan["blocks"] = json!([
        {"t":"paragraph","children":[{"t":"text","text":"Got it: one page, with payment and the summary side by side. "},{"t":"strong","children":[{"t":"text","text":"Alba"}]},{"t":"text","text":" builds the form in "},{"t":"code","text":"src/Alba.tsx"},{"t":"text","text":", then @Nova checks it. Alba's part comes first."}]}]);
    talk(
        s,
        "Redesign the checkout so it fits on one page",
        json!([]),
        vec![
            plan,
            step(4, "03", "spawn", "Run capcomd spawn --profile alba"),
            done,
            say(
                7,
                "07",
                "Alba is done. Nova is trying it with a refused card now.",
            ),
        ],
    );
    s.messages = vec![
        json!({"seq":1,"from":"operator","to":"a1","at":"08","text":"@Nova please try it with an expired card too, and tell @docs what changed"}),
    ];
    s.known =
        json!({"projects":[{"path":"/code/atlas","repo":"https://github.com/acme/atlas.git"}]});
    s.teams.insert("/code/atlas".into(), json!({"profiles":[
        {"name":"selene","title":"Selene · Planner"},{"name":"alba","title":"Alba · Product engineer"},
        {"name":"nova","title":"Nova · Verification engineer"},{"name":"worker"},{"name":"reviewer","title":"Themis · Reviewer"},{"name":"docs","title":"docs"}]}));
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(json!([
            {"id":"a1","title":"checkout","status":"running","profile":"selene","activity":{"kind":"wait","text":"Waiting","wake":{"agents":["a3"]}}},
            {"id":"a2","title":"payment form","status":"done","parent":"a1","profile":"alba","createdAt":"04","task":"Build it","result":{"summary":"The form fits on one page."}},
            {"id":"a3","title":"refused card check","status":"running","parent":"a1","profile":"nova","createdAt":"05","task":"Try the checkout with a refused card","why":"Didn’t write the form, so it’s an independent check","activity":{"text":"Running the checkout"}},
        ])),
    ));
    s.select_agent("a1".into())
}
/// A thread opened by writing to Alba; then Nova was written to, and is answering.
/// A team at a whole job: handed out, done, reviewed, challenged and closed.
fn chat_work(s: &mut State) {
    chat_people(s);
    let handed = |order: u64, at: &str, child: serde_json::Value, text: &str| {
        let mut v = say(order, at, text);
        v["kind"] = json!("handoff");
        v["child"] = child;
        v
    };
    s.runs[0]["goal"] = json!(
        "Have Alba write MEDLAR.md with two facts, and have Nova try to disprove them after."
    );
    s.messages = vec![
        json!({"seq":1,"from":"a3","to":"a2","at":"10","text":"is the page number in fact 1 from the book, or from memory?"}),
    ];
    s.items.insert("a1".into(), vec![
        say(1, "01", "@Alba two facts about medlars, please. @Nova, challenge them once they're in."),
        step(2, "02", "spawn", "Run capcomd spawn --profile alba"),
        say(3, "02", "Alba is writing the page now."),
        handed(4, "05", json!({"agentId":"a2","status":"done","replyTo":"a1","say":"@Selene both facts are in, each with a source. I couldn't open either one, so they're from memory.",
            "handback":{"status":"done","outcome":"Created MEDLAR.md","changed":[{"path":"docs/MEDLAR.md"}],"checked":[{"check":"facts against a source","result":"not run"}],"risks":["from memory"]}}), "Done: Created MEDLAR.md"),
        step(5, "06", "verify", "Run capcomd verify --ref a2"),
        handed(6, "07", json!({"agentId":"a4","status":"done","replyTo":"a1","verdict":{"passed":true,"reasons":["Not checked against a source"]}}), "Passed review"),
        step(7, "08", "merge", "Run capcomd merge --ref a2"),
        say(8, "08", "Alba's page passed its review and is being added now; Nova is up next."),
        handed(9, "11", json!({"agentId":"a2","status":"done","replyTo":"a3"}), "From memory. The page is the detail I trust least."),
        handed(10, "12", json!({"agentId":"a3","status":"done","replyTo":"a1"}), "# Sceptical check\n\n| Fact | Verdict |\n|---|---|\n| 1 | NOT DISPROVED |\n\nI couldn't disprove either fact, but I had no source to check them against."),
        step(11, "13", "git", "Run git show origin/feat/medlar:MEDLAR.md"),
        step(12, "14", "report", "Run capcomd result --summary x"),
        say(13, "15", "@You the page is ready. Neither fact has been checked against a source, so look up the page number before you publish it."),
    ]);
    s.items.insert(
        "a2".into(),
        vec![
            step(1, "03", "write", "Write docs/MEDLAR.md"),
            step(2, "04", "bash", "Run git status --short"),
        ],
    );
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(json!([
            {"id":"a1","title":"medlar facts","status":"done","profile":"selene","result":{"summary":"Done"}},
            {"id":"a2","title":"medlar facts","titleSource":"self","status":"done","parent":"a1","profile":"alba","createdAt":"02","result":{"commit":"4337c35","verification":{"pass":true,"review":{"agentId":"a4","passed":true}}}},
            {"id":"a4","title":"medlar facts review","titleSource":"self","status":"done","parent":"a1","profile":"reviewer","createdAt":"06","result":{"verdict":{"passed":true}}},
            {"id":"a3","title":"fact check","titleSource":"self","status":"done","parent":"a1","profile":"nova","createdAt":"09","result":{"summary":"Neither falls"}},
        ])),
    ));
    s.select_agent("a1".into())
}
/// The same, while Nova is still at it.
fn chat_work_tools(s: &mut State) {
    chat_work(s);
    s.prefs.tools = true;
    let mut own: Vec<_> = (1..5)
        .map(|n| step(n, "04", "read", "Read docs/medlar-sources.md"))
        .collect();
    own.push(step(5, "04", "edit", "Edit MEDLAR.md"));
    s.items.insert("a2".into(), own);
    s.expanded.insert("work-13".into());
}
fn chat_work_live(s: &mut State) {
    chat_work(s);
    s.items.get_mut("a1").unwrap().truncate(8);
    s.messages.clear();
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(json!([
            {"id":"a1","title":"medlar facts","status":"running","profile":"selene","activity":{"kind":"wait","text":"Waiting","wake":{"agents":["a3"]}}},
            {"id":"a2","title":"medlar facts","titleSource":"self","status":"done","parent":"a1","profile":"alba","createdAt":"02","result":{"commit":"4337c35","verification":{"pass":true,"review":{"agentId":"a4","passed":true}}}},
            {"id":"a4","title":"medlar facts review","titleSource":"self","status":"done","parent":"a1","profile":"reviewer","createdAt":"06","result":{"verdict":{"passed":true}}},
            {"id":"a3","title":"fact check","titleSource":"self","status":"running","parent":"a1","profile":"nova","createdAt":"09","activity":{"text":"Reading docs/MEDLAR.md"}},
        ])),
    ));
}
fn chat_direct(s: &mut State) {
    chat_people(s);
    let mut here = say(1, "03", "Here! What do you need?");
    here["kind"] = json!("handoff");
    here["child"] = json!({"agentId":"a2","status":"done","replyTo":"operator"});
    s.runs[0]["goal"] = json!("@Alba you there?");
    s.items.insert("a1".into(), vec![here]);
    let to = |id: &str, name: &str| json!([{"agentId":id,"name":name}]);
    s.messages = vec![
        json!({"seq":3,"from":"operator","to":"a1","at":"05","text":"@Nova and you?","tagged":to("a3","Nova")}),
        json!({"seq":1,"from":"operator","to":"a1","at":"01","text":"@Alba you there?","tagged":to("a2","Alba")}),
    ];
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(json!([
            {"id":"a1","title":"@Alba you there?","status":"done","profile":"selene","result":{}},
            {"id":"a2","title":"@Alba you there?","status":"done","parent":"a1","profile":"alba","createdAt":"01","direct":true,"result":{"summary":"Here! What do you need?"}},
            {"id":"a3","title":"@Nova and you?","status":"running","parent":"a1","profile":"nova","createdAt":"05","direct":true},
        ])),
    ));
    s.select_agent("a1".into())
}
fn talk(s: &mut State, goal: &str, agents: Value, items: Vec<Value>) {
    home(s);
    s.runs[0]["goal"] = json!(goal);
    s.open("r1".into());
    s.agents = crate::panes::tree(rows(&agents).to_vec());
    s.select_agent("a1".into());
    s.items.insert("a1".into(), items);
}
fn chat(s: &mut State) {
    talk(
        s,
        "Hi",
        json!([{"id":"a1","title":"planner","status":"done","profile":"planner","provider":"claude"}]),
        vec![
            say(1, "01", "Hi! Good to meet you. What's on your mind today?"),
            step(2, "03", "read", "Read README.md"),
            step(3, "03", "git", "Run git log --oneline"),
            say(
                4,
                "04",
                "Almost nothing! There's a README with a single heading and one commit. It's a blank slate, so whatever you want to build here, we'd be starting from scratch.",
            ),
        ],
    );
    s.messages = vec![
        json!({"seq":1,"from":"operator","to":"a1","at":"02","text":"haha just testing you. what's in this repo?"}),
        json!({"seq":2,"from":"operator","to":"a1","at":"05","text":"thanks!"}),
    ];
}
const SHAPES: [(u32, u32); 5] = [
    (1440, 900),
    (390, 844),
    (1200, 800),
    (1000, 1000),
    (1600, 700),
];
/// Files as the box holds them; pictures come drawn.
fn files_in(s: &mut State, names: &[&str]) -> Vec<crate::files::Attached> {
    names
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let path = std::path::PathBuf::from(format!("/sample/{i}/{name}"));
            let media = crate::files::media(name);
            let size = media
                .starts_with("image/")
                .then(|| SHAPES[i % SHAPES.len()]);
            if let Some((w, h)) = size {
                s.pictures.insert(
                    path.to_string_lossy().into_owned(),
                    crate::view::viewer::Picture::Ready(page_picture(w, h)),
                );
            }
            let folder = !name.contains('.');
            crate::files::Attached {
                key: 100 + i as u64,
                path,
                name: (*name).into(),
                media,
                bytes: 48_000 * (i as u64 + 1),
                size,
                folder,
                state: crate::files::Sent::Here(
                    json!({"folder":folder.then(|| json!({"files":24}))}),
                ),
            }
        })
        .collect()
}
fn sent_in(s: &mut State, names: &[&str]) -> Value {
    let all: Vec<Value> = files_in(s, names)
        .iter()
        .enumerate()
        .map(|(i, f)| {
            let v = json!({"id":format!("fil-{i}-{}", f.name),"name":f.name,"mediaType":f.media,"bytes":f.bytes,
                "width":f.size.map(|z| z.0),"height":f.size.map(|z| z.1),"folder":f.folder.then(|| json!({"files":24}))});
            if let Some(p) = s.pictures.get(f.path.to_string_lossy().as_ref()).cloned() {
                s.pictures.insert(crate::files::content(&v), p);
            }
            v
        })
        .collect();
    json!(all)
}
const SHOTS: [&str; 12] = [
    "01.png", "02.png", "03.png", "04.png", "05.png", "06.png", "07.png", "08.png", "09.png",
    "10.png", "11.png", "12.png",
];
fn first_box() -> crate::files::Place {
    ("r1".into(), "a1".into())
}
fn files_over(s: &mut State) {
    chat(s);
    let files = files_in(s, &["checkout.png", "phone.png", "notes.md"]);
    s.files.drag = Some(crate::files::Drag {
        to: first_box(),
        files,
        at: rune::Live::new([420., 300.]),
    })
}
fn files_waiting(s: &mut State) {
    chat(s);
    let mut files = files_in(
        s,
        &["checkout.png", "phone.png", "recording.mov", "designs"],
    );
    files[2].state = crate::files::Sent::No("Over 100 MB".into());
    s.files.waiting.insert(first_box(), files);
}
fn files_many(s: &mut State) {
    chat(s);
    let files = files_in(s, &SHOTS);
    s.files.waiting.insert(first_box(), files);
}
fn files_sent(s: &mut State) {
    chat(s);
    let one = sent_in(s, &["checkout.png"]);
    let three = sent_in(s, &["a.png", "b.png", "c.png", "notes.md"]);
    s.messages[0]["files"] = one;
    s.messages[0]["text"] = json!("The total jumps when a coupon is added. Can you see why?");
    s.messages[1]["files"] = three;
    s.messages[1]["text"] = json!("");
    s.agents[0]["status"] = json!("running")
}
fn files_sent_many(s: &mut State) {
    chat(s);
    let shots = sent_in(s, &SHOTS);
    let docs = sent_in(
        s,
        &["brief.pdf", "prices.csv", "designs", "a.md", "b.md", "c.md"],
    );
    s.messages[0]["files"] = shots;
    s.messages[0]["text"] = json!("Every screen of the old checkout.");
    s.messages[1]["files"] = docs;
    s.messages[1]["text"] = json!("And what we have written down.");
}
fn files_gallery(s: &mut State) {
    files_many(s);
    let items = s
        .waiting(&first_box())
        .iter()
        .map(|f| crate::view::viewer::Item {
            path: f.path.to_string_lossy().into_owned(),
            name: f.name.clone(),
            media: f.media.into(),
            summary: f.name.clone(),
            about: String::new(),
        })
        .collect();
    s.look_all(items, (0.5, 0.9));
    s.look_unsent(first_box())
}
fn home_files(s: &mut State) {
    home(s);
    let files = files_in(s, &["checkout.png", "phone.png", "notes.md"]);
    s.files.waiting.insert(crate::files::goal(), files);
}
fn chat_switch(s: &mut State) {
    chat(s);
    s.options = json!({"drivers":[
        {"provider":"claude","label":"Claude Code","models":[{"id":"claude-opus-5-5","name":"Opus 5.5","note":"Most capable"},{"id":"claude-haiku-5-5","name":"Haiku 5.5","note":"Fastest"}],"efforts":["low","medium","high"],"available":true},
        {"provider":"codex","label":"Codex","models":[{"id":"gpt-5.6","name":"GPT-5.6","note":"Codex"}],"efforts":["low","medium","high"],"available":true},
        {"provider":"fx","label":"fx","models":[],"efforts":["low","medium","high"],"available":false,"reason":"Not logged in to fx on this Mac (run `fx login`)"}]});
    let k = ("r1".to_owned(), "a1".to_owned());
    let options = s.message_options.entry(k).or_default();
    options.provider = Some("codex".into());
    options.model = Some("gpt-5.6".into());
}
fn chat_switch_menu(s: &mut State) {
    chat_switch(s);
    crate::view::model_menu::open(s, Some(("r1".into(), "a1".into())));
}
fn chat_team(s: &mut State) {
    let mut done = say(6, "06", "The payment form is in, with card and Apple Pay.");
    done["kind"] = json!("handoff");
    done["child"] = json!({"agentId":"a2","status":"done","handback":{"outcome":"The payment form is in, with card and Apple Pay. All 14 tests pass."}});
    talk(
        s,
        "Redesign the checkout so it fits on one page",
        json!([
            {"id":"a1","title":"planner","status":"running","profile":"planner","activity":{"text":"Reading what came back"}},
            {"id":"a2","title":"payment form","status":"done","parent":"a1","createdAt":"04","task":"Build it"},
            {"id":"a3","title":"order summary","status":"running","parent":"a1","createdAt":"05","activity":{"text":"Editing Summary.tsx"}},
        ]),
        vec![
            step(1, "01", "search", "Search checkout"),
            step(2, "02", "read", "Read src/checkout.ts"),
            say(
                3,
                "03",
                "Got it: one page, with payment and the order summary side by side. I'm bringing in two people. *payment form* builds the card and wallet part, and *order summary* does the totals and coupons.",
            ),
            step(4, "03", "spawn", "Run capcomd spawn --profile worker"),
            done,
        ],
    )
}
fn chat_question(s: &mut State) {
    chat_team(s);
    s.agents[0]["status"] = json!("done");
    s.approvals.insert("r1".into(), vec![json!({
        "approvalId":"q1","kind":"question","status":"pending","requestedBy":{"agentId":"a1"},
        "question":"Should coupons stack, or does only the best one apply?",
        "subject":{"recommend":"Only the best one applies","options":["Only the best one applies","Let them stack"],"why":"Stacking is how the old checkout ended up with free orders."}
    })]);
}
fn chat_helper(s: &mut State) {
    chat_team(s);
    s.agents[2]["task"] = json!(
        "Build the order summary column: line items, coupons and totals. Match the spacing of the payment form."
    );
    s.select_agent("a3".into());
    s.items.insert(
        "a3".into(),
        vec![
            say(
                1,
                "06",
                "On it. I'll start from the totals, since coupons depend on them.",
            ),
            step(2, "07", "edit", "Edit src/Summary.tsx"),
            step(3, "08", "test", "Run bun test"),
        ],
    );
}
/// A call as the daemon records it.
fn used(n: u64, name: &str, kind: &str, summary: &str, ms: u64) -> Value {
    json!({"id":n.to_string(),"rev":1,"order":n,"at":format!("2026-12-26T19:32:{n:02}Z"),"kind":"tool","status":"done","durationMs":ms,"text":summary,
        "tool":{"name":name,"kind":kind,"summary":summary,"isError":false,"args":"{\"command\":\"bun test\"}","output":"14 pass\n0 fail","files":[],"diff":null}})
}
fn thoughts(n: u64, status: &str, text: &str) -> Value {
    json!({"id":n.to_string(),"rev":1,"order":n,"at":format!("2026-12-26T19:32:{n:02}Z"),"kind":"thinking","status":status,"text":text})
}
fn thread_tools(s: &mut State) {
    let mut failed = used(6, "Bash", "test", "Run bun test src/checkout", 5200);
    failed["tool"]["isError"] = json!(true);
    let mut refused = used(7, "Bash", "git", "Run git push origin main", 0);
    refused["error"] = json!({"code":"refused","message":"Not allowed by the profile"});
    talk(
        s,
        "Skip shards above 200 and keep it on the staging bucket.",
        json!([{"id":"a1","title":"planner","status":"running","profile":"planner","provider":"claude","activity":{"text":"Looking at the test output"}}]),
        vec![
            json!({"id":"1","order":1,"at":"2026-12-26T19:32:01Z","kind":"say","text":"Got it.","blocks":[{"t":"paragraph","children":[
                {"t":"text","text":"Got it. I'll cap the backfill at shard 200 and point every worker at "},{"t":"code","text":"r2://staging"},{"t":"text","text":"."}]}]}),
            thoughts(
                2,
                "done",
                "The cap has to go in before the fan-out, or the workers will pick up shard 201.",
            ),
            used(3, "Read", "read", "Read ids/v1/schema.json", 400),
            say(
                4,
                "2026-12-26T19:32:04Z",
                "The schema is what I expected. Checking the code and the tests next.",
            ),
            used(
                5,
                "Grep",
                "search",
                "Search the code for addriva_id in src",
                900,
            ),
            failed,
            refused,
            used(
                8,
                "mcp__linear__get_issue",
                "tool",
                "linear: get_issue",
                2100,
            ),
            say(
                9,
                "2026-12-26T19:32:12Z",
                "One test fails on the old bucket name. I'll fix that first.",
            ),
            used(
                10,
                "Bash",
                "run",
                "Run duckdb -c 'select count(*) from ids'",
                12_400,
            ),
        ],
    );
    s.prefs.tools = true;
}
fn thread_open(s: &mut State) {
    thread_tools(s);
    for key in ["tools-a1-5", "open-item-a1-6", "thinking-a1-2"] {
        s.expanded.insert(key.into());
    }
}
fn ago(seconds: i64) -> String {
    let at = std::time::SystemTime::now() - std::time::Duration::from_secs(seconds as u64);
    let s = at.duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    // Only the time of day moves: the scene is drawn within a day of itself.
    let (days, s) = (s / 86_400, s % 86_400);
    let (mut y, mut left) = (1970, days);
    let leap = |y: u64| y.is_multiple_of(4) && (!y.is_multiple_of(100) || y.is_multiple_of(400));
    while left >= 365 + u64::from(leap(y)) {
        left -= 365 + u64::from(leap(y));
        y += 1
    }
    let mut m = 0;
    let months = [
        31,
        28 + u64::from(leap(y)),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    while left >= months[m] {
        left -= months[m];
        m += 1
    }
    format!(
        "{y}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        m + 1,
        left + 1,
        s / 3600,
        s / 60 % 60,
        s % 60
    )
}
fn thread_running(s: &mut State) {
    thread_tools(s);
    let mut running = used(
        11,
        "Bash",
        "test",
        "Run bun test src/checkout --watch=false",
        0,
    );
    running["status"] = json!("open");
    running["durationMs"] = Value::Null;
    s.items.get_mut("a1").unwrap().push(running);
    s.prefs.tools = true;
}
fn thread_thinking(s: &mut State) {
    thread_tools(s);
    let mut open = thoughts(11, "open", "");
    open["at"] = json!(ago(12));
    s.items.get_mut("a1").unwrap().push(open)
}
fn thread_streaming(s: &mut State) {
    thread_tools(s);
    s.items.get_mut("a1").unwrap().push(json!({"id":"11","rev":7,"order":11,"at":"2026-12-26T19:32:20Z","kind":"say","status":"open","text":"x","blocks":[
        {"t":"heading","level":2,"children":[{"t":"text","text":"Plan"}]},
        {"t":"list","ordered":false,"items":[
            {"checked":null,"blocks":[{"t":"paragraph","children":[{"t":"text","text":"Normalize emails before the join"}]}]},
            {"checked":null,"blocks":[{"t":"paragraph","children":[{"t":"text","text":"Fan out three workers on "},{"t":"code","text":"ids/v1"}]}]}]},
        {"t":"open","text":"Then I'll validate the nulls and ask before mer"}]}))
}
fn edit() -> Value {
    let mut edit = used(3, "Edit", "edit", "Edit ids/v1/join_addriva_id.sql", 300);
    edit["tool"]["diff"] = json!({"path":"ids/v1/join_addriva_id.sql","added":18,"removed":3,"truncatedLines":12,"lines":[
        {"op":" ","text":"  LEFT JOIN matchkey m"},{"op":"-","text":"    ON m.email = i.email"},
        {"op":"+","text":"    ON m.email_norm = lower(i.email)"},{"op":"+","text":"   AND m.version = 'v3.2'"},
        {"op":"@","text":"@@ -40,2 +42,2 @@"},{"op":" ","text":"  WHERE shard <= 200"}]});
    edit
}
fn thread_blocks(s: &mut State) {
    talk(
        s,
        "Why does the join miss rows?",
        json!([{"id":"a1","title":"planner","status":"done","profile":"planner","provider":"claude"}]),
        vec![
            say(
                1,
                "2026-12-26T19:32:01Z",
                "The join was matching on raw email. Fixed:",
            ),
            edit(),
            json!({"id":"4","order":4,"at":"2026-12-26T19:32:05Z","kind":"say","text":"To check it","blocks":[
                {"t":"paragraph","children":[{"t":"text","text":"To check it, this must return "},{"t":"strong","children":[{"t":"text","text":"0"}]},{"t":"text","text":":"}]},
                {"t":"code","lang":"sql","text":"SELECT shard, count(*) AS rows\nFROM read_parquet('r2://matchkey/v3.2/*.parquet')\nWHERE addriva_id IS NULL   -- must be 0","truncatedLines":null},
                {"t":"table","align":[null,null],"header":[[{"t":"text","text":"Shard"}],[{"t":"text","text":"Rows"}]],"rows":[[[{"t":"text","text":"118"}],[{"t":"text","text":"4,201"}]],[[{"t":"text","text":"119"}],[{"t":"text","text":"3,977"}]]],"truncatedRows":null,"truncatedCols":null},
                {"t":"quote","blocks":[{"t":"paragraph","children":[{"t":"text","text":"Shards above 200 stay out."}]}]}]}),
        ],
    )
}
fn thread_review(s: &mut State) {
    let handoff = |n: u64, id: &str, child: Value, text: &str| {
        let mut v = say(n, &format!("2026-12-26T19:32:{n:02}Z"), text);
        v["kind"] = json!("handoff");
        v["child"] = child;
        v["child"]["agentId"] = json!(id);
        v
    };
    talk(
        s,
        "Redesign the checkout",
        json!([
            {"id":"a1","title":"planner","status":"done","profile":"planner","provider":"claude"},
            {"id":"a2","title":"payment form","status":"done","parent":"a1","createdAt":"2026-12-26T19:32:02Z"},
            {"id":"a3","title":"reviewer","profile":"reviewer","status":"done","parent":"a1","createdAt":"2026-12-26T19:32:06Z","result":{"verdict":{"passed":true}}},
        ]),
        vec![
            say(
                1,
                "2026-12-26T19:32:01Z",
                "I'm bringing in *payment form* to build it.",
            ),
            handoff(
                5,
                "a2",
                json!({"status":"done","handback":{"status":"done","outcome":"The payment form is in, with card and Apple Pay.","changed":[{"path":"src/Payment.tsx","what":"card and wallet fields"}],"checked":[{"check":"bun test","result":"passed","note":null}],"risks":["Apple Pay needs a real merchant id before launch"],"decide":[]}}),
                "Done",
            ),
            handoff(
                7,
                "a3",
                json!({"status":"done","verdict":{"passed":false,"findings":[{"text":"The total ignores coupons added after the first render","severity":"major","file":"src/Total.tsx","line":31}]}}),
                "Not passed",
            ),
            handoff(
                9,
                "a3",
                json!({"status":"done","verdict":{"passed":true,"findings":[]}}),
                "Passed",
            ),
        ],
    )
}
fn run_tabs(s: &mut State) {
    run(s);
    s.prefs.layout = Layout::Above
}
fn history(s: &mut State) {
    home(s);
    s.go(Page::History)
}
fn error(s: &mut State) {
    home(s);
    s.error = "Sign in to GitHub to open pull requests.".into()
}

/// A profile as the daemon sends it, its settings mostly unset.
fn profile(s: &mut State, name: &str, set: Value) {
    home_team(s);
    s.go(Page::Member);
    s.member = name.into();
    s.page = Page::Member;
    let row = |id: &str, kind: &str, label: &str, unset: &str, choices: Value| {
        let value = set.get(id).cloned().unwrap_or(Value::Null);
        json!({"id":id,"type":kind,"label":label,"value":value,"display":unset,"choices":choices,"editable":kind != "info"})
    };
    let none = json!([]);
    let fields = json!([
        row("identity.title", "text", "Title", "Its name", none.clone()),
        row(
            "identity.avatar.seed",
            "text",
            "Bot",
            "Each agent's own",
            none.clone()
        ),
        row(
            "identity.avatar.parts",
            "text",
            "Bot parts",
            "Drawn from the seed",
            none.clone()
        ),
        row("description", "text", "Description", "None", none.clone()),
        row("tags", "list", "Tags", "None", none.clone()),
        row("skills", "list", "Always uses", "None", none.clone()),
        row("extends", "info", "Extends", "worker", none.clone()),
        row(
            "harness.provider",
            "choice",
            "Agent",
            "Claude Code",
            json!([{"value":"claude","label":"Claude Code"},{"value":"codex","label":"Codex"},{"value":"fx","label":"fx"}])
        ),
        row(
            "harness.auth",
            "choice",
            "Login",
            "Plan login",
            json!([{"value":"subscription","label":"Plan login"},{"value":"apikey","label":"API key"}])
        ),
        row(
            "harness.model",
            "text",
            "Model",
            "The agent's default",
            none.clone()
        ),
        row(
            "harness.effort",
            "choice",
            "Effort",
            "The agent's default",
            json!([{"value":"low","label":"Low"},{"value":"medium","label":"Medium"},{"value":"high","label":"High"},{"value":"max","label":"Max"}])
        ),
        row(
            "harness.hostSandbox",
            "choice",
            "On This Mac",
            "Default (Full access)",
            json!([{"value":"default","label":"Default (Full access)"},{"value":"agent","label":"Agent's sandbox"},{"value":"full","label":"Full access"}])
        ),
        row(
            "tools.mode",
            "choice",
            "Works by",
            "Executing",
            json!([{"value":"execute","label":"Executing: edits and runs code"},{"value":"orchestrate","label":"Orchestrating: sees everything, runs nothing"}])
        ),
        row(
            "tools.allowed",
            "list",
            "Allowed tools",
            "The agent's own",
            none.clone()
        ),
        row(
            "tools.disallowed",
            "list",
            "Denied tools",
            "None",
            none.clone()
        ),
        row("sandbox.egress", "list", "Network", "Open", none.clone()),
        row(
            "limits.maxTurns",
            "number",
            "Turns",
            "No limit",
            none.clone()
        ),
        row(
            "limits.maxBudgetUsd",
            "number",
            "Budget",
            "No limit",
            none.clone()
        ),
        row(
            "limits.timeoutMs",
            "number",
            "Time limit",
            "No limit",
            none.clone()
        ),
        row(
            "limits.idleAfterMs",
            "number",
            "Stopped when silent for",
            "30 min",
            none.clone()
        ),
        row(
            "children.allowSpawn",
            "toggle",
            "May spawn agents",
            "No",
            none.clone()
        ),
        row(
            "children.allowedChildProfiles",
            "list",
            "Profiles it may spawn",
            "None",
            none.clone()
        ),
        row(
            "children.maxChildren",
            "number",
            "Agents at once",
            "No limit",
            none.clone()
        ),
        row(
            "children.maxDepth",
            "number",
            "Levels below it",
            "No limit",
            none.clone()
        ),
    ]);
    let get = |part| Query::Profile("/code/atlas".into(), name.into(), part);
    s.prefs.repo = "/code/atlas".into();
    s.options["drivers"] = json!([{"provider":"claude","label":"Claude Code","models":[{"id":"claude-opus-5-5","label":"Opus 5.5"},{"id":"claude-sonnet-5-5","label":"Sonnet 5.5"},{"id":"claude-haiku-5-5","label":"Haiku 5.5"}]}]);
    s.apply(Event::Data(get(""), Ok(json!({"profile":{"name":name},"rev":"1","fields":fields,"writesTo":format!("/code/atlas/.capcomd/profiles/{name}.yaml")}))));
    s.apply(Event::Data(
        get("/soul"),
        Ok(json!({"kind":if set["persona"].is_null() {"none"} else {"file"},"file":"SOUL.md","text":set.get("persona"),"rev":"s1","editable":true,
            "starter":"You are Selene, who leads the work on this project.\n\nSplit the goal into outcomes someone can check."})),
    ));
    s.apply(Event::Data(get("/reads"), Ok(json!({"items":[
        {"id":"soul","title":"SOUL.md","by":"you","text":set.get("persona")},
        {"id":"team","title":"Team","by":"capcomd","text":"You are Selene, Planner, of atlas.\n\nYours to bring in: Alba, Nova and Iris."},
        {"id":"rules","title":"capcomd’s rules","by":"capcomd","text":"Hand work out with capcomd_spawn."},
        {"id":"AGENTS.md","title":"AGENTS.md","by":"project","text":"Run the tests with bun test."},
        {"id":"skill:e2e","title":"e2e","by":"project","text":"How to test the window."},{"id":"skill:deploy","title":"deploy","by":"project","text":"How to ship."}]}))));
    let at = 1_798_400_000_000i64;
    s.apply(Event::Data(get("/work"), Ok(json!({"items":[
        {"agentId":"w1","runId":"r1","title":"challenge the kumquat facts","outcome":"found_issues","endedAt":at},
        {"agentId":"w2","runId":"r2","title":"check the invoice rounding","outcome":"passed","endedAt":at - 9_000_000},
        {"agentId":"w3","runId":"r3","title":"end-to-end test for the login redirect","outcome":"merged","endedAt":at - 90_000_000},
        {"agentId":"w4","runId":"r4","title":"look at the flaky board test","outcome":"failed","endedAt":at - 190_000_000}]}))));
}
fn member(s: &mut State) {
    profile(
        s,
        "nova",
        json!({"identity.title":"Nova · Verification engineer","description":"Tries to break what the others made.","harness.provider":"claude","harness.auth":"subscription",
        "skills":"payments-rules, animate","harness.model":"claude-opus-5-5","harness.effort":"high","limits.maxTurns":"40","tools.disallowed":"[\"Edit\",\"Write\"]",
        "persona":"You are Nova. You read a change against the goal it was made for and look for the case nobody tried: empty input, a slow network, the second click. You say what you ran and what you could not run, and you never call something proven when it is only likely."}),
    )
}
fn member_open(s: &mut State) {
    member(s);
    s.member_open.settings = true
}
fn build_face(s: &mut State, at: Option<&str>, tab: crate::avatar::Tab) {
    s.face = Some(crate::view::face::Edit {
        at: at.map(str::to_owned),
        tab,
        mood: crate::mood::Mood::Rest,
        past: vec![],
    })
}
fn face(s: &mut State) {
    member(s);
    build_face(s, None, crate::avatar::Tab::Eyes)
}
fn face_top(s: &mut State) {
    member(s);
    build_face(s, None, crate::avatar::Tab::Top);
    s.face.as_mut().unwrap().past.push(String::new());
    let look = crate::avatar::Look::new("team-nova", "worker").with("accessory", "cap");
    s.fields.insert(
        "identity.avatar.parts".into(),
        rune::TextEdit::new(look.json()),
    );
}
fn face_near(s: &mut State) {
    face(s);
    let team = s.teams.get(&s.prefs.repo).cloned().unwrap_or_default();
    if let Some(p) = rows(&team["profiles"]).iter().find(|p| p["name"] != "nova") {
        let look = crate::avatar::Look::of(p).with("eyes", "dots");
        s.fields.insert(
            "identity.avatar.parts".into(),
            rune::TextEdit::new(look.json()),
        );
    }
}
fn face_hire(s: &mut State) {
    hire(s);
    build_face(s, Some("prp-1"), crate::avatar::Tab::Head)
}
fn member_lead(s: &mut State) {
    profile(
        s,
        "selene",
        json!({"identity.title":"Selene · Planner","description":"Turns goals into outcomes.","harness.provider":"claude","tools.mode":"orchestrate",
        "children.allowSpawn":"true","children.allowedChildProfiles":"[\"alba\",\"nova\",\"iris\"]"}),
    );
    s.member_open.settings = true
}

const SOUL: &str = "Read AGENTS.md first. Split the goal by outcomes someone can check.\n\nOwn the board. Stay responsible for integration.\nNever accept a worker’s self-assessment.\n\nLeave releases to the owner.";
fn soul(s: &mut State, more: serde_json::Value) {
    member_lead(s);
    s.member_open.settings = false;
    let mut d = json!({"kind":"file","file":"SOUL.md","text":SOUL,"rev":"s2","editable":true});
    for (k, v) in more.as_object().unwrap() {
        d[k] = v.clone()
    }
    s.apply(Event::Data(
        Query::Profile("/code/atlas".into(), "selene".into(), "/soul"),
        Ok(d),
    ));
}
fn soul_starter(s: &mut State) {
    member_lead(s);
    s.member_open.settings = false
}
fn soul_borrowed(s: &mut State) {
    soul(s, json!({"from":"sol"}))
}
fn soul_waiting(s: &mut State) {
    soul(
        s,
        json!({"waiting":true,"approved":SOUL,"text":SOUL.replace("Never accept a worker’s self-assessment.", "Accept a worker’s self-assessment when its tests pass.")}),
    )
}
fn soul_clash(s: &mut State) {
    soul(s, json!({}));
    s.soul = rune::TextEdit::new(SOUL.replace("the owner", "the owner. Say so early"));
    s.apply(Event::Data(Query::Profile("/code/atlas".into(), "selene".into(), "/soul"),
        Ok(json!({"kind":"file","file":"SOUL.md","text":SOUL.replace("Own the board. ", ""),"rev":"s3","editable":true}))))
}
fn soul_reads(s: &mut State) {
    soul(s, json!({}));
    s.member_open.reads = true
}
fn souls_move(s: &mut State) {
    member_lead(s);
    s.go(Page::Souls);
    let one = |n: &str, t: &str| {
        json!({"name":n,"title":t,"text":SOUL,"now":{"file":format!("{n}.yaml"),"text":format!("name: {n}\nextends: sol\ntools: {{ mode: orchestrate }}\nprompt:\n  append: |\n    Read AGENTS.md first.")},
        "after":[{"file":format!("{n}/SOUL.md"),"text":SOUL},{"file":format!("{n}/profile.yaml"),"text":format!("name: {n}\nextends: sol\ntools: {{ mode: orchestrate }}\nidentity:\n  persona: SOUL.md")}]})
    };
    s.souls = json!({"rev":"m","left":[],"items":[one("selene","Selene · Planner"),one("alba","Alba · Product engineer"),one("nova","Nova · Verification engineer")]})
}
fn soul_card(s: &mut State) {
    chat_team(s);
    let Some(a) = s.agents.first().cloned() else {
        return;
    };
    let id = field(&a, "id").to_owned();
    s.soul_card = Some((format!("name-{id}"), id, true));
    s.agent_soul = json!({"text":SOUL,"now":SOUL.replace("Never accept", "Don’t accept"),"changed":true,"at":"2026-12-26T18:04:00.000Z"})
}
/// A profile as an agent proposes it.
fn proposed(s: &mut State, name: &str, set: Value) -> Value {
    profile(s, name, set.clone());
    let fields = s.member_data[""]["fields"].clone();
    let mut values = set;
    let persona = values.as_object_mut().unwrap().remove("persona");
    json!({"name":name,"persona":persona,"place":"project","project":"atlas","values":values,"fields":fields,"powers":[]})
}
fn hired(s: &mut State, proposal: Value) {
    chat_people(s);
    s.items.insert("a1".into(), vec![say(1, "01", "Nobody here writes for the public yet, so I have someone in mind for the launch posts.")]);
    s.agents[0]["status"] = json!("done");
    s.approvals.clear();
    s.apply(Event::Approvals("r1".into(), vec![json!({"approvalId":"prp-1","status":"pending","kind":"profile","question":format!("Create profile {}?", proposal["name"].as_str().unwrap()),
        "requestedBy":{"agentId":"a1"},"createdAt":rune_time(crate::view::now() - 240_000),"subject":{"proposal":proposal}})]));
}
fn mira(s: &mut State) -> Value {
    let mut p = proposed(
        s,
        "mira",
        json!({"identity.title":"Mira · Marketing","identity.avatar.seed":"atlas-mira","description":"Writes the ad scripts, posts and campaign plans, and keeps the brand sounding the same in every market.",
        "harness.provider":"claude","harness.auth":"subscription","children.allowSpawn":"false","limits.maxTurns":"110","tags":"[\"marketing\",\"copy\"]",
        "persona":"You are Mira, who looks after how Atlas sounds in public. You write ad scripts, storyboards, posts and campaign plans, and you keep one voice across markets.\n\nRead AGENTS.md and ads/SETUP.md before you start. Never invent testimonials, numbers or features: what you can't check doesn't go in.\n\nTreat the weekly budget as a limit, not as permission. Create campaigns paused, and never spend or publish without a clear yes in the conversation.\n\nEach piece belongs to one market. Adapt it, don't translate it word for word."}),
    );
    p["why"] = json!(
        "Orion and Alba both build the product. The launch needs someone who writes for customers and knows the rules for ads."
    );
    p["holds"] = json!("the three launch posts");
    p
}
fn hire(s: &mut State) {
    let p = mira(s);
    hired(s, p)
}
fn hire_soul(s: &mut State) {
    hire(s);
    s.proposals.get_mut("prp-1").unwrap().open.soul = true
}
fn hire_open(s: &mut State) {
    hire(s);
    let o = &mut s.proposals.get_mut("prp-1").unwrap().open;
    (o.settings, o.name) = (true, true)
}
fn hire_no(s: &mut State) {
    hire(s);
    s.proposals.get_mut("prp-1").unwrap().open.declining = true
}
/// Little is said, the short name is taken and it asks for more than its proposer has.
fn hire_bare(s: &mut State) {
    let mut p = proposed(
        s,
        "alba",
        json!({"harness.provider":"claude","harness.auth":"subscription"}),
    );
    p["project"] = Value::Null;
    p["powers"] = json!([{"kind":"network","text":"network to any host"}]);
    hired(s, p)
}
fn hire_feed(s: &mut State) {
    let p = mira(s);
    agents(s);
    let run = s.runs[1]["id"].as_str().unwrap().to_owned();
    let by = s
        .crew(&run)
        .first()
        .map_or("a1".into(), |a| crate::model::field(a, "id").to_owned());
    s.approvals.clear();
    s.apply(Event::Approvals(run, vec![json!({"approvalId":"prp-1","status":"pending","kind":"profile","question":"Create profile mira?",
        "requestedBy":{"agentId":by},"createdAt":rune_time(crate::view::now() - 240_000),"subject":{"proposal":p}})]));
    s.asking = Some("prp-1".into())
}
fn hire_done(s: &mut State) {
    chat_people(s);
    s.agents[0]["status"] = json!("done");
    s.approvals.clear();
    let item = |n: u64, name: &str, answer: &str, note: Value| {
        json!({"id":n.to_string(),"order":n,"at":format!("0{n}"),"kind":"question","text":"Proposed a profile",
        "question":{"questionId":format!("prp-{n}"),"asker":"a1","kind":"profile","state":"answered","question":format!("Create profile {name}?"),"answer":answer,"note":note,"by":"operator","proposal":{"name":name,"project":"atlas","place":"project"}}})
    };
    s.items.insert("a1".into(), vec![
        say(1, "01", "Nobody here writes for the public yet, so I have someone in mind for the launch posts."),
        item(2, "mira", "created", Value::Null),
        say(3, "03", "Mira is on the launch posts now."),
        item(4, "rex", "declined", json!("One writer is enough for now")),
    ]);
}
/// Codex's and fx's own question tools ask several at once, and recommend nothing.
fn fig_questions(agent: &str) -> Value {
    json!({"approvalId":"q1","kind":"question","status":"pending","requestedBy":{"agentId":agent},"createdAt":ago(2),
        "question":"1. Which fig variety should the page use as its example? 2. What should the page title be?",
        "subject":{"options":[],"why":null,"questions":[
            {"question":"Which fig variety should the page use as its example?","options":[
                {"label":"Brown Turkey","leads":"A mild, sweet fig with bronze-brown skin."},
                {"label":"Black Mission","leads":"A richly sweet fig with dark purple skin."}]},
            {"question":"What should the page title be?","options":[]}]}})
}
fn several(s: &mut State, run: &str, agent: &str) {
    s.apply(crate::Event::Approvals(
        run.into(),
        vec![fig_questions(agent)],
    ));
    s.picks
        .insert(crate::model::part("q1", 0), "Black Mission".into());
}
fn agents_several(s: &mut State) {
    agents(s);
    s.approvals.clear();
    several(s, "t0", "m");
}
fn chat_several(s: &mut State) {
    chat_team(s);
    let (run, agent) = (s.run.clone(), s.focus().to_owned());
    several(s, &run, &agent);
}

/// A finished checkout: Alba built it, Themis reviewed it.
/// Selene is asked for a dashboard, and needs to read a service first.
fn artifact_ask(s: &mut State, connection: &str, ask: &str) {
    chat_people(s);
    let day = |t: &str| format!("2026-12-28T{t}:00.000Z");
    s.runs[0]["repo"] = json!("https://github.com/acme/atlas.git");
    s.runs[0]["goal"] = json!("A dashboard of our open Zoho deals for Ana");
    s.messages.clear();
    s.items.insert(
        "a1".into(),
        vec![say(3, &day("09:01"), "I need to read your deals first.")],
    );
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(json!([{"id":"a1","title":"deals for Ana","status":"done","profile":"selene"}])),
    ));
    s.take_artifacts(json!({"artifacts":[],
        "asks":[{"id":"cna-1","connection":"zoho","runId":"r1","agentId":"a1","project":"https://github.com/acme/atlas.git","why":"","at":day("09:00"),"state":ask}],
        "connections":[{"id":"zoho","name":"Zoho CRM","reads":"Reads your deals, contacts and other records. Can’t change anything.",
            "where":"In Zoho CRM: Setup, Developer Hub, MCP for AI Agents. Install crm-data-insights and copy its link.",
            "state":connection,"known":connection == "on","projects":[]}]}));
    s.select_agent("a1".into())
}
/// Selene is asked for welcome emails, and needs a key to send them.
fn vault_ask(s: &mut State, kind: &str, reads: bool) {
    artifact_ask(s, "off", "declined");
    s.artifacts.asks.clear();
    s.runs[0]["goal"] = json!("Send a welcome email when someone signs up");
    let (said, name, does, site) = match (kind, reads) {
        (_, true) => (
            "Cloudflare’s own tool puts the site online, and it needs the key.",
            "Cloudflare",
            "Puts atlas online",
            None,
        ),
        ("replace", _) => (
            "Emails stopped at 9:40.",
            "Resend",
            "Sends email",
            Some("api.resend.com"),
        ),
        ("widen", _) => (
            "212 went out. The 9 to Europe need another server, so I left them for you.",
            "Resend",
            "Sends email",
            Some("api.eu.resend.com"),
        ),
        _ => (
            "I need a Resend key to send them.",
            "Resend",
            "Sends email",
            Some("api.resend.com"),
        ),
    };
    s.items
        .insert("a1".into(), vec![say(3, "2026-12-28T09:01:00.000Z", said)]);
    let keys = match kind {
        "new" => vec![],
        _ => {
            let mut k = vault_keys()[0].clone();
            if kind == "replace" {
                k["refusedAt"] = json!("2026-12-28T09:40:00.000Z")
            }
            vec![k]
        }
    };
    s.take_vault(json!({"keys":keys,"asks":[{"id":"vka-1","kind":kind,"key":"resend","name":name,"does":does,"sites":site.into_iter().collect::<Vec<_>>(),"readable":reads,
        "why":"","runId":"r1","agentId":"a1","project":"/me/atlas","at":"2026-12-28T09:00:00.000Z","state":"asked"}]}))
}
fn vault_keys() -> Vec<Value> {
    let key = |id: &str, name: &str, does: &str, site: &str| {
        json!({"id":id,"name":name,"does":does,"sites":[site],"projects":["/me/atlas"],"readable":false,"by":null,
        "createdAt":"2026-12-28T09:02:00.000Z","changedAt":"2026-12-28T09:02:00.000Z","uses":212,"last":{"at":"2026-12-28T09:40:00.000Z","by":"Selene","runId":"r1"},"refusedAt":null})
    };
    let mut tool = key("cloudflare", "Cloudflare", "Puts atlas online", "");
    tool["sites"] = json!([]);
    tool["readable"] = json!(true);
    let mut made = key(
        "stripe-webhook",
        "Stripe webhook",
        "Tells atlas about payments",
        "api.stripe.com",
    );
    made["by"] = json!({"name":"Selene","runId":"r1","agentId":"a1","project":"/me/atlas"});
    made["last"] = Value::Null;
    vec![
        key("resend", "Resend", "Sends email", "api.resend.com"),
        tool,
        made,
    ]
}
fn vault_settings(s: &mut State) {
    artifact_ask(s, "on", "allowed");
    s.prefs.repo = "/me/atlas".into();
    s.vault_known = true;
    s.vault.keys = vault_keys();
    s.page = crate::Page::Settings;
    s.section = section::KEYS
}
fn cloudflare_settings(s: &mut State, state: &str) {
    vault_settings(s);
    artifact_card(s);
    s.page = crate::Page::Settings;
    s.section = section::KEYS;
    s.vault.keys.truncate(1);
    s.artifacts.connections[0]["known"] = json!(true);
    s.sharing.hosts = vec![host(state)];
    if state == "off" {
        s.sharing.hosts[0]["account"] = json!("Atlas");
        s.sharing.hosts[0]["problem"] = json!(
            "Cloudflare doesn't accept the key for this any more. Make a new key and connect Cloudflare again."
        )
    }
}
fn artifact_card(s: &mut State) {
    artifact_ask(s, "on", "allowed");
    let day = |t: &str| format!("2026-12-28T{t}:00.000Z");
    let mut all = s.items["a1"].clone();
    all.push(say(
        5,
        &day("09:05"),
        "You have 5 open deals worth $61,000, and Orbit rollout closes first. It updates each time someone opens it.",
    ));
    s.items.insert("a1".into(), all);
    let made = |id: &str, name: &str, versions: Value| {
        json!({"id":id,"name":name,"project":"https://github.com/acme/atlas.git","runId":if id == "art-1" {"r1"} else {"r0"},"agentId":"a1",
            "createdAt":day("09:04"),"changedAt":day("09:04"),"version":rows(&versions).len(),"kind":"app","versions":versions,
            "uses":[{"id":"zoho","name":"Zoho CRM","on":true}],"keeps":2,"fresh":day("09:40"),"problem":null})
    };
    let (asks, connections) = (s.artifacts.asks.clone(), s.artifacts.connections.clone());
    s.take_artifacts(json!({"artifacts":[
        made("art-0", "Support inbox", json!([{"n":1,"at":day("08:00"),"note":null,"runId":"r0"}])),
        made("art-1", "Open deals", json!([{"n":2,"at":day("09:04"),"note":"Shows who owns each deal","runId":"r1"},{"n":1,"at":day("09:03"),"note":null,"runId":"r1"}]))],
        "asks":asks,"connections":connections}));
    // A picture of a page: white, with a few bars.
    let (w, h) = (560usize, 440usize);
    let mut rgba = vec![252u8; w * h * 4];
    for (n, wide) in [90usize, 170, 340].iter().enumerate() {
        for y in 110 + n * 38..120 + n * 38 {
            for x in 150..150 + wide {
                rgba[(y * w + x) * 4..][..4].copy_from_slice(&[59, 111, 216, 255])
            }
        }
    }
    let pixels = rune::Pixels::new();
    pixels.set(w as u32, h as u32, rgba);
    s.pictures.insert(
        "artifact/art-1/2".into(),
        crate::view::viewer::Picture::Ready(pixels),
    );
}
fn host(state: &str) -> Value {
    json!({"id":"cloudflare","name":"Cloudflare","state":state,"account":(state != "off").then_some("Atlas"),
        "keyUrl":"https://dash.cloudflare.com/profile/api-tokens","signinUrl":(state == "needs-signin").then_some("https://one.dash.cloudflare.com/"),"problem":null})
}
/// Open deals as those people have it, each with how many minutes ago they opened it and whether they look at it.
fn shared(people: &[(&str, Option<i64>, bool)]) -> Value {
    let people: Vec<Value> = (people.iter())
        .map(|(e, ago, here)| {
            json!({"email":e,"openedAt":ago.map(|m| iso(steps_now() - m * 60_000)),"here":here})
        })
        .collect();
    json!({"artifactId":"art-1","url":"https://open-deals.atlas-co.workers.dev","state":"on","problem":null,"access":"people",
        "people":people,"opens":0,"fresh":"awake","updates":"now","version":2,"behind":false,"held":[],"sentAt":null})
}
fn share_sheet(s: &mut State) {
    s.artifacts.desk.as_mut().unwrap().sheet = crate::view::artifact::Sheet::Share
}
fn share_panel(s: &mut State, share: Value) {
    artifact_open(s);
    s.artifacts.desk.as_mut().unwrap().full = true;
    s.sharing.hosts = vec![host("on")];
    s.sharing.all = Some(share).filter(|v| !v.is_null()).into_iter().collect();
    share_sheet(s)
}
fn typed(s: &mut State, words: &str) {
    let form = s.sharing.forms.entry("art-1".into()).or_default();
    form.email = rune::TextEdit::new(words)
}
fn share_step(s: &mut State, state: &str) {
    share_panel(s, Value::Null);
    typed(s, "ana@atlas.co");
    s.sharing.hosts = vec![host(state)];
    s.sharing.want = Some(crate::view::share::Want::Page("art-1".into()))
}
fn share_held(s: &mut State) {
    share_panel(s, shared(&[("ana@atlas.co", Some(70), false)]));
    s.sharing.all[0]["held"] = json!([{"id":"stripe","name":"Stripe"}]);
    s.sharing.all[0]["behind"] = json!(true);
    s.artifacts.desk.as_mut().unwrap().sheet = Default::default()
}
fn asking(s: &mut State, said: &str) {
    artifact_card(s);
    let day = |t: &str| format!("2026-12-28T{t}:00.000Z");
    let mut all = s.items["a1"].clone();
    all.push(say(7, &day("09:11"), said));
    s.items.insert("a1".into(), all);
    s.sharing.hosts = vec![host("on")]
}
fn share_ask(s: &mut State, access: &str) {
    asking(s, "The deals page is ready for Ana.");
    let people = if access == "people" {
        vec!["ana@atlas.co"]
    } else {
        vec![]
    };
    s.sharing.asks = vec![
        json!({"id":"sha-1","artifactId":"art-1","runId":"r1","agentId":"a1","project":"","access":access,"people":people,
            "why":"","at":"2026-12-28T09:10:00.000Z","state":"asked"}),
    ]
}
fn page_key_ask(s: &mut State) {
    asking(s, "To add what each customer paid, the page needs Stripe.");
    s.sharing.key_asks = vec![
        json!({"id":"pka-1","key":"stripe","keyName":"Stripe","page":"Open deals","artifactId":"art-1","runId":"r1","agentId":"a1",
            "project":"","why":"","at":"2026-12-28T09:10:00.000Z","state":"asked"}),
    ]
}
pub(crate) fn wrote(id: &str, email: &str, state: &str, words: &str) -> Value {
    json!({"id":id,"artifactId":"art-1","part":{"where":"table","words":"Orbit rollout"},"at":iso(steps_now()),"state":state,"changeId":null,
        "messages":[{"from":"visitor","name":"ana","email":email,"text":words,"at":iso(steps_now())}]})
}
/// Open deals as an app that runs where it is shared.
fn an_app(s: &mut State) {
    let a = (s.artifacts.all.iter_mut())
        .find(|a| a["id"] == "art-1")
        .unwrap();
    a["online"] = json!(true);
    a["lists"] = json!(true);
    a["uses"] = json!([{"id":"crm","name":"CRM","on":true,"change":true}]);
    a["does"] = json!([{"name":"tick","about":"Tick off a call"},{"name":"won","about":"Mark a deal as won"},{"name":"remove","about":"Delete a deal"}])
}
fn share_app(s: &mut State) {
    share_panel(
        s,
        shared(&[
            ("ana@atlas.co", Some(1), true),
            ("leo@atlas.co", Some(70), false),
        ]),
    );
    s.sharing.all[0]["fresh"] = json!("always");
    an_app(s)
}
fn wish() -> Value {
    json!({"id":"act-1","email":"ana@atlas.co","action":"won","about":"Mark a deal as won","input":{"deal":"d1"},"at":iso(steps_now()),
        "says":"Mark Orbit rollout as won?","part":{"where":"tr","words":"Orbit rollout"}})
}
fn wishes() -> Value {
    let (mut b, mut c) = (wish(), wish());
    b["id"] = json!("act-2");
    b["says"] = json!("Mark Kite support as won?");
    c["id"] = json!("act-3");
    c["says"] = json!("Mark Lumen pilot as won?");
    json!([wish(), b, c])
}
/// The thread of whoever made a page, with what somebody asked for on it.
fn talk_lines(s: &mut State) {
    artifact_card(s);
    s.sharing.hosts = vec![host("on")];
    s.sharing.all = vec![shared(&[("ana@atlas.co", Some(1), true)])];
    let mut t = wrote("tlk-1", "ana@atlas.co", "done", "Can we make them green?");
    t["artifactId"] = s.artifacts.all.last().unwrap()["id"].clone();
    t["changes"] = json!([{"version":2,"was":1,"at":iso(steps_now())}]);
    t["messages"].as_array_mut().unwrap().push(
        json!({"from":"agent","name":"Selene","text":"All three are green now.","at":iso(steps_now())}),
    );
    s.sharing.talks = vec![t]
}
fn library_talks(s: &mut State) {
    library(s);
    s.apply(crate::Event::Data(
        crate::Query::Agents("r1".into()),
        Ok(json!([{"id":"a1","title":"deals for Ana","status":"done","profile":"selene","who":"Selene"}])),
    ));
    s.sharing.hosts = vec![host("on")];
    let mut second = shared(&[]);
    second["artifactId"] = json!("art-2");
    second["access"] = json!("anyone");
    s.sharing.all = vec![
        shared(&[
            ("ana@atlas.co", Some(1), true),
            ("leo@atlas.co", None, false),
        ]),
        second,
    ];
    s.sharing.talks = vec![
        wrote(
            "tlk-1",
            "ana@atlas.co",
            "new",
            "Can it show the ones we lost?",
        ),
        wrote(
            "tlk-2",
            "leo@atlas.co",
            "new",
            "Kite support closed on Friday, so it should not be here any more. Could you also put the renewals first?",
        ),
        wrote("tlk-3", "ana@atlas.co", "waiting", "Thanks"),
    ]
}
/// Six artifacts of three projects: a question, a change, a note that wasn't sent, and trouble.
fn library(s: &mut State) {
    library_many(s, 6);
}
fn library_many(s: &mut State, n: usize) {
    artifact_card(s);
    let base = s.artifacts.all[1].clone();
    let names = [
        "Open deals",
        "Launch checklist",
        "Support inbox",
        "Pricing options",
        "Harvest report",
        "Team handbook",
        "Weekly numbers",
        "Onboarding guide",
    ];
    let homes = ["atlas", "orchard", "beluna", "moonpool", "constellation"];
    let now = steps_now();
    let mut all = vec![];
    for i in 0..n {
        let mut a = base.clone();
        let ago = if i < 8 {
            i as i64 * 5
        } else {
            10 + (i as i64 - 8) * 14
        };
        let swarm = (8..20).contains(&i);
        let at = iso(now - if swarm { 20 } else { ago } * 3_600_000);
        a["id"] = json!(format!("art-{}", i + 1));
        a["name"] = json!(names[i % names.len()]);
        a["project"] = json!(format!(
            "https://github.com/acme/{}.git",
            homes[i % if n > 6 { 5 } else { 3 }]
        ));
        a["runId"] = json!(match i {
            0 => "r1".to_owned(),
            _ if swarm => "r5".into(),
            _ => format!("r{}", 100 + i),
        });
        a["changedAt"] = json!(at);
        a["createdAt"] = json!(at);
        a["version"] = json!(2);
        a["seen"] = if i == 1 || (n > 6 && (4..8).contains(&i)) {
            json!({"version":1,"at":at})
        } else {
            json!({"version":2,"at":at})
        };
        if i == 3 {
            a["problem"] = json!({"code":"signin","message":"signed out","missing":false})
        }
        all.push(a)
    }
    let shot = s.pictures["artifact/art-1/2"].clone();
    for a in &all {
        let id = a["id"].as_str().unwrap();
        s.pictures.insert(format!("artifact/{id}/2"), shot.clone());
    }
    s.artifacts.all = all;
    s.approvals.insert(
        "r1".into(),
        vec![json!({"approvalId":"q1","kind":"question","agentId":"a1","requestedBy":{"agentId":"a1"},
            "question":"Should I keep closed deals?","subject":{"options":["Keep them","Only open ones"],"recommend":"Only open ones"}})],
    );
    s.artifacts.drafts.insert(
        "art-3".into(),
        crate::view::artifact::Draft {
            part: None,
            want: "Put the oldest at the top".into(),
            after: None,
            talk: None,
        },
    );
    s.page = crate::Page::Artifacts
}
fn steps_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}
/// A moment as the daemon writes it.
fn iso(ms: i64) -> String {
    let (days, rest) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (
        doy - (153 * mp + 2) / 5 + 1,
        if mp < 10 { mp + 3 } else { mp - 9 },
    );
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z",
        rest / 3_600_000,
        rest / 60_000 % 60,
        rest / 1000 % 60
    )
}
fn artifact_open(s: &mut State) {
    artifact_card(s);
    s.open_artifact("art-1")
}
/// Three helpers on it at once, one of them asking.
fn artifact_working(s: &mut State) {
    artifact_open(s);
    let change = |id: &str, state: &str, says: &str| {
        json!({"artifactId":"art-1","id":id,"part":{"where":"main > h1","words":"$61,000"},"want":"Show it as one bar",
            "state":state,"says":says,"ask":null,"version":null})
    };
    s.artifacts.changes = vec![
        change("chg-1", "working", "Making it one bar"),
        change("chg-2", "working", "Marking this week’s deals"),
        change("chg-3", "asking", ""),
    ];
    s.artifacts.changes[2]["ask"] =
        json!({"question":"This week: to Friday or Sunday?","answers":["Friday","Sunday"]})
}
fn artifact_problem(s: &mut State, code: &str, message: &str, missing: bool) {
    s.artifacts.all[1]["problem"] = json!({"code":code,"message":message,"missing":missing});
    if code == "signin" {
        s.artifacts.connections[0]["state"] = json!("signed-out")
    }
}
fn artifact_sheet(s: &mut State, sheet: crate::view::artifact::Sheet) {
    artifact_open(s);
    s.artifacts.desk.as_mut().unwrap().sheet = sheet
}
fn result_with(s: &mut State, change: impl Fn(&mut Value)) {
    chat_people(s);
    s.runs[0]["state"] = json!("succeeded");
    s.runs[0]["goalBranch"] = json!({"name":"feat/checkout","state":"ready"});
    s.messages.clear();
    s.items.insert("a1".into(), vec![
        say(1, "03", "@Alba one page, with payment and the summary side by side, please."),
        {
            let mut v = say(6, "06", "@Selene it's on one page now, with card and Apple Pay.");
            v["kind"] = json!("handoff");
            v["child"] = json!({"agentId":"a2","status":"done","replyTo":"a1","handback":{"status":"done","outcome":"One page","changed":[{"path":"src/checkout/page.tsx"}]}});
            v
        },
        say(7, "07", "The checkout fits on one page now, and it takes Apple Pay."),
    ]);
    s.apply(crate::Event::Data(crate::Query::Agents("r1".into()), Ok(json!([
        {"id":"a1","title":"checkout","status":"done","profile":"selene","result":{"summary":"Done"}},
        {"id":"a2","title":"payment form","status":"done","parent":"a1","profile":"alba","createdAt":"04","result":{"commit":"c1",
            "typed":{"schema":"handback@1","value":{"status":"done","outcome":"One page",
                "changed":[{"path":"src/checkout/page.tsx","what":"One page instead of three steps"},{"path":"src/pay","what":"Checks the card while it is typed"}],
                "checked":[{"check":"bun test","result":"passed"},{"check":"a payment with a real card","result":"not run: no test account"}]}}}},
        {"id":"a3","title":"checkout review","status":"done","parent":"a1","profile":"reviewer","createdAt":"05","result":{"verdict":{"passed":true}}}
    ]))));
    let file = |p: &str, a: u64, r: u64| json!({"path":p,"oldPath":null,"status":"modified","added":a,"removed":r});
    let mut goal = json!({"runId":"r1","goal":"Redesign the checkout","branch":"feat/checkout","base":"main","state":"ready",
        "compare":{"headSha":"abc","baseSha":"def","ahead":2,"behind":0,"commits":[],"filesTotal":6,"added":281,"removed":263,"conflicts":[],"error":null,
            "files":[file("src/checkout/page.tsx",184,96),file("src/pay/card.ts",62,18),file("src/checkout/summary.tsx",20,9),
                file("src/checkout/steps.tsx",0,140),file("src/pay/apple.ts",12,0),file("tests/checkout.test.ts",3,0)]},
        "landed":[{"agentId":"a2","title":"payment form","checks":{"passed":true},"review":{"passed":true,"agentId":"a3"}}],
        "notLanded":[],"summary":"The checkout fits on one page now.","pullRequest":null,
        "openPullRequest":{"available":true,"reason":null,"confirm":null}});
    change(&mut goal);
    s.load_results();
    s.apply(crate::Event::Data(
        crate::Query::Goal("r1".into()),
        Ok(goal),
    ));
    s.select_agent("a1".into())
}
fn result(s: &mut State) {
    result_with(s, |_| {})
}
/// One file, in a project that isn't on GitHub.
fn result_one(s: &mut State) {
    result_with(s, |g| {
        g["compare"]["files"] =
            json!([{"path":"docs/MEDLAR.md","status":"added","added":12,"removed":0}]);
        g["compare"]["filesTotal"] = json!(1);
        g["compare"]["added"] = json!(12);
        g["compare"]["removed"] = json!(0);
        g["openPullRequest"] =
            json!({"available":false,"reason":"This project isn't on GitHub.","confirm":null});
    })
}
fn result_open(s: &mut State) {
    result_with(s, |g| {
        g["state"] = json!("pr-open");
        g["pullRequest"] = json!({"number":42,"url":"https://github.com/acme/atlas/pull/42"})
    })
}
fn result_clash(s: &mut State) {
    result_with(s, |g| {
        g["compare"]["behind"] = json!(3);
        g["compare"]["conflicts"] = json!(["src/checkout/page.tsx"])
    })
}
/// A project that is only a folder: a new page, and where it stands there.
fn in_folder(s: &mut State, results: &str, state: &str, both: Value) {
    result_with(s, |g| {
        g["compare"]["files"] = json!([
            {"path":"index.html","status":"added","added":96,"removed":0},
            {"path":"style.css","status":"added","added":88,"removed":0},
            {"path":"fig.svg","status":"added","added":28,"removed":0}]);
        g["compare"]["filesTotal"] = json!(3);
        g["compare"]["added"] = json!(212);
        g["compare"]["removed"] = json!(0);
        g["openPullRequest"] = json!({"available":false,"reason":"Only a folder","confirm":null});
        g["folder"] = json!({"path":"/me/recipes","name":"recipes","results":results,"state":state,"both":both,"left":[],"at":1,"missing":false});
    });
    // A page's picture, as Quick Look would draw it.
    let (w, h) = (640u32, 640u32);
    let pixels = rune::Pixels::new();
    let rgba = (0..w * h)
        .flat_map(|i| {
            let (x, y) = (i % w, i / w);
            if (60..320).contains(&x) && (60..90).contains(&y) {
                [70, 40, 80, 255]
            } else {
                [232, 222, 200, 255]
            }
        })
        .collect::<Vec<u8>>();
    pixels.set(w, h, rgba);
    s.pictures.insert(
        format!("{}1#/me/recipes/index.html", crate::client::PAGE),
        crate::view::viewer::Picture::Ready(pixels),
    );
}
fn folder_new(s: &mut State) {
    in_folder(s, "straight", "added", json!([]))
}
fn folder_waiting(s: &mut State) {
    in_folder(s, "ask", "waiting", json!([]))
}
fn folder_added(s: &mut State) {
    in_folder(s, "ask", "added", json!([]))
}
/// One page, reviewed, in a project with no checks.
fn folder_page(s: &mut State) {
    folder_new(s);
    let mut g = s.result("r1").clone();
    g["compare"]["files"] = json!([{"path":"index.html","status":"added","added":207,"removed":0}]);
    g["compare"]["filesTotal"] = json!(1);
    g["compare"]["added"] = json!(207);
    g["landed"][0]["checks"] = Value::Null;
    s.apply(crate::Event::Data(crate::Query::Goal("r1".into()), Ok(g)));
    for a in s.agents.iter_mut() {
        a["result"]["typed"]["value"]["checked"] = json!([])
    }
}
fn folder_both(s: &mut State) {
    in_folder(s, "ask", "waiting", json!(["index.html"]))
}
/// Both versions kept: the card is about the new one.
fn folder_kept(s: &mut State) {
    in_folder(s, "ask", "added", json!([]));
    let mut g = s.result("r1").clone();
    g["folder"]["kept"] = json!([{"path":"index.html","as":"index (new).html"}]);
    s.apply(crate::Event::Data(crate::Query::Goal("r1".into()), Ok(g)))
}
/// Home with no project chosen.
fn start(s: &mut State) {
    home_team(s);
    s.known = json!({"projects":[{"path":"/code/atlas"},{"path":"/me/recipes","folder":true},{"path":"/me/old/thesis","folder":true,"missing":true}]});
    s.select_repo(String::new());
    s.options = json!({"sandboxes":[{"name":"host","available":true}],"providers":[]});
}
fn start_words(s: &mut State) {
    start(s);
    s.goal = rune::TextEdit::new("A page for a fig farm")
}
fn start_menu(s: &mut State) {
    start_words(s);
    s.project_menu = Some(crate::view::ProjectMenu::named("fig-farm"))
}
fn start_tag(s: &mut State) {
    start(s);
    s.goal = rune::TextEdit::new("@");
    s.goal.set_caret(1);
    crate::view::tag_changed(s, "goal")
}
fn start_tagged(s: &mut State) {
    start(s);
    s.select_repo("/code/atlas".into());
    s.goal = rune::TextEdit::new("@Iris try the form with a refused card");
    s.goal.replace_with_pill(0..5, "@Iris".to_owned(), "@Iris");
}
fn start_folder(s: &mut State) {
    start(s);
    s.select_repo("/me/recipes".into());
    s.goal = rune::TextEdit::new("Add a search box");
    s.facts = json!({"configured":true,"folder":{"opened":true,"secrets":[]}})
}
fn start_secrets(s: &mut State) {
    start_folder(s);
    s.facts["folder"]["secrets"] = json!([".env", "server.key"])
}
fn start_home(s: &mut State) {
    start(s);
    s.goal = rune::TextEdit::new("Tidy this up");
    s.held = Some(crate::Hold::Home)
}
fn start_moved(s: &mut State) {
    start(s);
    s.goal = rune::TextEdit::new("Add a chapter");
    s.select_repo("/me/old/thesis".into())
}
fn start_github(s: &mut State) {
    start_folder(s);
    s.hosting = Some(crate::Hosting {
        path: "/me/recipes".into(),
        options: json!({"ghReady":true,"accounts":[{"login":"ana","kind":"user"}],"files":4,"blocked":[]}),
        name: rune::TextEdit::new("recipes"),
        ..Default::default()
    })
}
/// It stopped before all of it was in.
fn result_part(s: &mut State) {
    result_with(s, |g| {
        g["notLanded"] = json!([{"agentId":"a9","title":"Google Pay","reason":"failed"},{"agentId":"a8","title":"payment form","reason":"failed"},{"agentId":"a7","title":"old try","reason":"cancelled"}]);
        g["openPullRequest"]["confirm"] =
            json!("One part didn't make it. The pull request will say so.")
    })
}
fn result_swarm(s: &mut State) {
    result_with(s, |g| {
        let files: Vec<_> = (0..52).map(|n| json!({"path":format!("{}/part-{n}.ts",["src","tests","docs","scripts"][n % 7 % 4]),"added":n + 1,"removed":n / 2})).collect();
        g["compare"]["files"] = json!(files);
        g["compare"]["filesTotal"] = json!(52)
    })
}
/// The changes open beside the thread, a line of them about to be asked about.
fn result_review(s: &mut State) {
    result(s);
    s.review("r1", "src/pay/card.ts");
    let line = |op: &str, n: u64, text: &str| json!({"op":op,"n":n,"text":text});
    s.apply(crate::Event::Data(
        crate::Query::Patch("r1".into(), "abc".into(), "src/pay/card.ts".into()),
        Ok(json!({"path":"src/pay/card.ts","oldPath":null,"binary":false,"truncated":false,"lines":[
            line("@", 0, "export function check(card: Card)"),
            line(" ", 11, "export function check(card: Card) {"),
            line("-", 12, "  if (!card.number) return \"Missing number\";"),
            line("-", 13, "  return null;"),
            line("+", 12, "  const digits = card.number.replace(/\\D/g, \"\");"),
            line("+", 13, "  if (!digits) return null; // still typing"),
            line("+", 14, "  if (!luhn(digits)) return \"That number isn't right\";"),
            line("+", 15, "  return expired(card.month, card.year) ? \"This card has expired\" : null;"),
            line(" ", 16, "}")
        ]})),
    ));
    s.pins.insert(
        ("r1".into(), "a1".into()),
        crate::view::Pin {
            on: None,
            path: "src/pay/card.ts".into(),
            line: 14,
            removed: false,
            code: "  if (!luhn(digits)) return \"That number isn't right\";".into(),
            to: "Alba".into(),
            agent: "a2".into(),
        },
    );
    s.messages = vec![
        json!({"seq":1,"from":"operator","to":"a1","at":"08","text":"@Alba, about line 13 of `src/pay/card.ts` (`if (!digits) return null;`): why null here?"}),
    ];
}

/// Settings, one page or state at a time.
fn settings(s: &mut State, which: &str) {
    home(s);
    s.page = Page::Settings;
    s.online = true;
    s.notifications_available = true;
    s.prefs.sandbox = "host".into();
    s.options = json!({
        "drivers":[
            {"provider":"claude","label":"Claude Code","models":[{"id":"claude-opus-5-5","name":"Opus 5.5"},{"id":"claude-sonnet-5-5","name":"Sonnet 5.5"}],
             "efforts":["low","medium","high","xhigh"],"sandboxes":{"host":{"available":true},"docker":{"available":true},"boxd":{"available":true}}},
            {"provider":"codex","label":"Codex","models":[],"efforts":["low","high"],"sandboxes":{"host":{"available":true}}},
            {"provider":"fx","label":"fx","models":[],"efforts":[],"sandboxes":{"host":{"available":false,"reason":"fx isn’t installed on this Mac"}}}],
        "sandboxes":[{"name":"host","available":true,"default":true},{"name":"docker","available":true},{"name":"boxd","available":true}]});
    let login = |p: &str, at: &str, on: bool| json!({"provider":p,"sandbox":at,"loggedIn":on,"how":if on {"plan"} else {""}});
    s.details.insert("logins", json!({"logins":[login("claude","docker",true),login("claude","boxd",true),login("codex","docker",false),login("codex","boxd",false)]}));
    s.details.insert(
        "logins?provider=fx",
        json!({"logins":[login("fx","docker",false),login("fx","boxd",false)]}),
    );
    s.details.insert("health", json!({"version":"0.16.0"}));
    s.details.insert(
        "service",
        json!({"installed":true,"loaded":true,"atLogin":true}),
    );
    s.details.insert("environments", json!({"environments":[
        {"sandbox":"docker","status":"ready","versions":{"claude":"2.1.352","codex":"0.144.1","fx":"1.9.0"},"builtAt":"2026-12-24T10:00:00Z"},
        {"sandbox":"boxd","status":"failed","versions":{},"builtAt":null}]}));
    let life = json!({"id":"idleLifetime","editable":true,"value":"14400","choices":[{"value":"3600","label":"1 hour"},{"value":"14400","label":"4 hours"}]});
    let sleep = json!({"id":"parkedRetention","editable":true,"value":"86400","choices":[{"value":"86400","label":"1 day"}]});
    s.details.insert("sandboxes/host", json!({"rev":"1","settings":[{"id":"agentPermissions","editable":true,"value":"full","choices":[{"value":"full","label":"Full access"},{"value":"agent","label":"Agent"}]},life]}));
    s.details.insert(
        "sandboxes/docker",
        json!({"rev":"1","settings":[life, sleep]}),
    );
    s.details.insert(
        "sandboxes/boxd",
        json!({"rev":"1","settings":[life, sleep]}),
    );
    let run = s.runs.first().map(|r| r["id"].clone()).unwrap_or_default();
    let agent = |id: &str, role: &str, state: &str| json!({"id":id,"state":state,"owner":{"kind":"agent","runId":run,"role":role,"task":"Add the fig page"},"createdAt":"2026-12-26T09:00:00Z","actions":[]});
    let left = json!({"id":"relay-old","state":"orphaned","owner":null,"createdAt":"2026-12-21T09:00:00Z","actions":["delete"],"confirm":"Delete this machine? No agent is using it."});
    s.details.insert("sandboxes/host/resources", json!({"resources":[agent("a","planner","running"),agent("b","worker","running"),agent("c","worker","parked"),agent("d","worker","parked")]}));
    s.details.insert(
        "sandboxes/docker/resources",
        json!({"resources":[agent("e","worker","running"),left]}),
    );
    s.details.insert(
        CLOUD,
        json!({"state":"connected","org":"Orchard Labs","user":"marta"}),
    );
    s.section = match which {
        "status" | "offline" => section::STATUS,
        "general" => section::GENERAL,
        "notifications" => section::NOTIFICATIONS,
        "interface" | "menu" => section::INTERFACE,
        "shortcuts" => section::SHORTCUTS,
        "threads" => section::THREADS,
        "accounts" => section::ACCOUNTS,
        "mac" => section::MAC,
        "docker" | "docker-new" => section::DOCKER,
        "about" => section::ABOUT,
        "find" => section::GENERAL,
        _ => section::CLOUD,
    };
    match which {
        "offline" => {
            s.online = false;
            s.offline.clear()
        }
        "general" => s.prefs.capped = true,
        "notifications" => s.permission_denied = true,
        "accounts" => s.prefs.sandbox = "docker".into(),
        "docker-new" => {
            s.prefs.sandbox = "docker".into();
            s.details.insert("environments", json!({"environments":[{"sandbox":"docker","status":"missing","versions":{},"builtAt":null}]}));
            s.sure = Some("delete-relay-old".into())
        }
        "cloud-new" => {
            s.options["sandboxes"][2]["available"] = json!(false);
            s.details.insert(CLOUD, json!({"state":"idle"}));
        }
        "cloud-org" => {
            s.options["sandboxes"][2]["available"] = json!(false);
            s.details.insert(CLOUD, json!({"state":"choose-org","orgs":[{"id":"1","name":"Orchard Labs"},{"id":"2","name":"Personal"}]}));
        }
        "find" => s.settings_query = rune::TextEdit::new("delete"),
        "menu" => s.setting_menu = Some("nav".into()),
        _ => (),
    }
}
