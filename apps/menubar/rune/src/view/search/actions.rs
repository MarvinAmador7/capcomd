//! Everything there is to do, once each. From an entry here come its row in search, its shortcut, its
//! place in the menu bar and its line in Settings › Shortcuts.
use super::*;

glyph!(PAUSE, "M8.500 5V19M15.500 5V19");
glyph!(PEN, "M4 20L5 15.500L16.500 4L20 7.500L8.500 19L4 20Z");
glyph!(STOP, "M6.500 6.500H17.500V17.500H6.500Z");
glyph!(TALK, "M4 5H20V16H11L6.500 20V16H4Z");
glyph!(
    CUBE,
    "M12 3L20 7.500V16.500L12 21L4 16.500V7.500ZM4 7.500L12 12L20 7.500M12 12V21"
);
glyph!(SIDE, "M4 5H20V19H4ZM9.500 5V19");

enum Do {
    Run(fn(&mut State, &mut Tx)),
    Into(Step),
}
pub(crate) struct Action {
    id: &'static str,
    /// What it is called now: it may say the other way when it is on.
    name: fn(&State) -> &'static str,
    icon: &'static Icon,
    does: Do,
    words: &'static str,
    /// The first one is shown; the others work too.
    keys: &'static [&'static str],
    menu: Option<(&'static str, &'static str)>,
    /// Can it be done now? If not it isn't listed, and its shortcut does nothing.
    when: fn(&State) -> bool,
    /// Offered before anything is typed.
    front: fn(&State) -> bool,
    listed: bool,
}
impl Action {
    const fn of(
        id: &'static str,
        icon: &'static Icon,
        name: fn(&State) -> &'static str,
        does: Do,
    ) -> Self {
        Self {
            id,
            name,
            icon,
            does,
            words: "",
            keys: &[],
            menu: None,
            when: |_| true,
            front: |_| false,
            listed: true,
        }
    }
    const fn new(
        id: &'static str,
        icon: &'static Icon,
        name: fn(&State) -> &'static str,
        run: fn(&mut State, &mut Tx),
    ) -> Self {
        Self::of(id, icon, name, Do::Run(run))
    }
    /// A choice, made inside the search box.
    const fn choice(
        id: &'static str,
        icon: &'static Icon,
        name: fn(&State) -> &'static str,
        step: Step,
    ) -> Self {
        Self::of(id, icon, name, Do::Into(step))
    }
    const fn words(mut self, words: &'static str) -> Self {
        self.words = words;
        self
    }
    const fn keys(mut self, keys: &'static [&'static str]) -> Self {
        self.keys = keys;
        self
    }
    const fn menu(mut self, menu: &'static str, name: &'static str) -> Self {
        self.menu = Some((menu, name));
        self
    }
    const fn when(mut self, when: fn(&State) -> bool) -> Self {
        self.when = when;
        self
    }
    const fn front(mut self, front: fn(&State) -> bool) -> Self {
        self.front = front;
        self
    }
    const fn unlisted(mut self) -> Self {
        self.listed = false;
        self
    }
    fn item(&'static self, s: &State) -> Item<'static> {
        let i = Item::new(
            self.id,
            super::Mark::Icon(self.icon),
            (self.name)(s),
            "Do it",
            |s, tx| match &self.does {
                Do::Run(f) => f(s, tx),
                Do::Into(_) => (),
            },
        )
        .words(self.words)
        .keys(self.keys.first().copied().unwrap_or_default())
        .front((self.front)(s).then_some(if thread(s) {
            "This thread"
        } else {
            "Actions"
        }));
        match self.does {
            Do::Into(step) => i.into_step(s, step),
            Do::Run(_) => i,
        }
    }
}

fn thread(s: &State) -> bool {
    s.page == Page::Run
}
fn under_way(s: &State) -> bool {
    thread(s) && active(find(&s.runs, &s.run))
}
fn paused(s: &State) -> bool {
    s.agents.iter().any(|a| a["status"] == "paused") || find(&s.runs, &s.run)["state"] == "paused"
}
fn split(s: &State) -> bool {
    thread(s) && !s.expanded_pane()
}

static ALL: &[Action] = &[
    Action::new(
        "new",
        &PLUS,
        |_| "New thread",
        |s, tx| {
            s.home();
            tx.focus("goal", false)
        },
    )
    .words("start ask task goal")
    .keys(&["⌘N", "⇧⌘N"])
    .menu("File", "New Thread"),
    Action::new(
        "split-right",
        &SPLIT_RIGHT,
        |_| "Split right",
        |s, tx| {
            if split(s) {
                s.split_into(false, tx)
            }
        },
    )
    .words("pane beside column")
    .keys(&["⌘D"])
    .menu("View", "Split Right")
    .when(split)
    .front(|_| true),
    Action::choice(
        "model",
        &CUBE,
        |_| "Change model…",
        Step {
            name: "Model",
            items: models,
        },
    )
    .words("agent effort claude codex fx opus sonnet haiku")
    .when(|s| !models(s).is_empty())
    .front(|_| true),
    Action::choice(
        "place",
        &SIDE,
        |_| "Where it runs…",
        Step {
            name: "Where it runs",
            items: places,
        },
    )
    .words("local worktree docker container isolated cloud machine")
    .when(|s| s.page == Page::Home)
    .front(|_| true),
    Action::new(
        "pause",
        &PAUSE,
        |s| {
            if paused(s) {
                "Resume this thread"
            } else {
                "Pause this thread"
            }
        },
        |s, _| s.control(if paused(s) { "resume" } else { "pause" }),
    )
    .words("hold continue project")
    .keys(&["⌥⌘P"])
    .when(under_way)
    .front(|_| true),
    Action::new(
        "stop",
        &STOP,
        |_| "Stop this thread",
        |s, _| s.stop_run(&s.run.clone()),
    )
    .words("cancel end kill")
    .keys(&["⌘."])
    .when(|s| thread(s) && s.working(&s.run))
    .front(|_| true),
    Action::new(
        "rename",
        &PEN,
        |_| "Rename this thread…",
        |s, _| s.edit_title(s.agent.clone()),
    )
    .words("title name")
    .when(|s| thread(s) && !s.agent.is_empty())
    .front(|_| true),
    Action::new(
        "folder",
        &super::attach::FOLDER,
        |_| "Open a folder…",
        |s, tx| {
            s.home();
            super::project::pick(tx, &s.prefs.repo.clone())
        },
    )
    .words("project add repository choose")
    .keys(&["⌘O"])
    .menu("File", "Open Folder…")
    .front(|s| !thread(s)),
    Action::new(
        "host",
        &super::result::REQUEST,
        |_| "Put this project on GitHub…",
        |s, _| {
            s.home();
            s.offer_github()
        },
    )
    .words("publish repository share remote")
    .when(|s| !thread(s) && s.only_folder() && s.hold().is_none() && s.online),
    Action::new(
        "split-down",
        &SPLIT_DOWN,
        |_| "Split down",
        |s, tx| {
            if split(s) {
                s.split_into(true, tx)
            }
        },
    )
    .words("pane below")
    .keys(&["⇧⌘D"])
    .menu("View", "Split Down")
    .when(|s| split(s) && s.can_split(true)),
    Action::new(
        "zoom",
        &EXPAND,
        |s| {
            if s.expanded_pane() {
                "Leave full screen"
            } else {
                "Full screen"
            }
        },
        |s, _| {
            if thread(s) {
                s.zoom(s.focus().to_owned())
            }
        },
    )
    .words("expand collapse pane bigger")
    .keys(&["⇧⌘↩"])
    .menu("View", "Toggle Full Screen Pane")
    .when(|s| thread(s) && !s.focus().is_empty()),
    Action::new(
        "close-pane",
        &CLOSE,
        |_| "Close this pane",
        |s, _| {
            let id = s.focus().to_owned();
            s.close_pane(&id)
        },
    )
    .words("split")
    .keys(&["⌘W"])
    .when(|s| thread(s) && s.multiple()),
    Action::new(
        "write",
        &TALK,
        |_| "Write to this thread",
        |s, tx| {
            if let Some(a) = s.agents.first() {
                let id = field(a, "id").to_owned();
                tx.focus(format!("message-{id}"), false);
                s.select_agent(id)
            }
        },
    )
    .words("message planner leader")
    .keys(&["⌘L"])
    .when(thread),
    Action::new(
        "board",
        &BOARD,
        |_| "Run board",
        |s, _| s.go(Page::Detail("board")),
    )
    .words("tasks")
    .when(thread),
    Action::new(
        "changes",
        &BRANCH,
        |_| "Changed files",
        |s, _| s.show_overview(Overview::Files),
    )
    .words("diff changes code")
    .when(thread),
    Action::new(
        "activity",
        &HISTORY,
        |_| "Activity",
        |s, _| s.show_overview(Overview::Activity),
    )
    .words("trace log events")
    .keys(&["⌘T"])
    .when(thread),
    Action::new(
        "project-pane",
        &SIDE,
        |_| "Project pane",
        |s, _| {
            if thread(s) {
                s.toggle_overview()
            }
        },
    )
    .words("overview tasks show hide")
    .keys(&["⌘I"])
    .menu("View", "Toggle Project Pane")
    .when(thread),
    Action::new(
        "copy-id",
        &super::viewer::COPY,
        |_| "Copy the run ID",
        |s, tx| tx.copy(s.run.clone()),
    )
    .when(thread),
    Action::new(
        "next-request",
        &INBOX,
        |_| "Next request",
        |s, tx| s.next_ask(tx),
    )
    .words("needs you question answer approve")
    .keys(&["⌘J"])
    .menu("View", "Next Request")
    .when(|s| s.count() > 0),
    Action::new("new-agent", &TEAM, |_| "New agent…", propose)
        .words("hire profile teammate create")
        .when(|s| !s.prefs.repo.is_empty()),
    Action::new(
        "sidebar",
        &SIDE,
        |s| {
            if s.sidebar() {
                "Hide the sidebar"
            } else {
                "Show the sidebar"
            }
        },
        |s, _| s.toggle_sidebar(),
    )
    .words("fold toggle")
    .keys(&["⌘B", "⌘\\", "⌃⌘S"])
    .menu("View", "Toggle Sidebar"),
    Action::new(
        "follow",
        &super::tasks::EYE,
        |s| {
            if s.prefs.follow {
                "Stop following active agents"
            } else {
                "Follow active agents"
            }
        },
        |s, _| {
            s.prefs.follow = !s.prefs.follow;
            s.save()
        },
    )
    .keys(&["⇧⌘F"]),
    Action::new("home", &HOME, |_| "Home", |s, _| s.toggle_home()).keys(&["⌘0"]),
    Action::new("agents", &TEAM, |_| "Agents", |s, _| s.go(Page::Team))
        .words("team profiles feed needs you")
        .menu("View", "Agents"),
    Action::new(
        "artifacts",
        &library::SHELVES,
        |_| "Artifacts",
        |s, _| s.go(Page::Artifacts),
    )
    .words("pages dashboards library made")
    .menu("View", "Artifacts"),
    Action::new(
        "history",
        &HISTORY,
        |_| "Run history",
        |s, _| s.go(Page::History),
    )
    .words("past archive old")
    .menu("View", "Run History"),
    Action::new(
        "settings",
        &GEAR,
        |_| "Settings",
        |s, _| s.go(Page::Settings),
    )
    .words("preferences options")
    .keys(&["⌘,"])
    .menu("capcomd", "Settings…"),
    Action::new("search", &SEARCH, |_| "Search", super::toggle)
        .keys(&["⌘K"])
        .menu("View", "Search…")
        .unlisted(),
];

pub(super) fn items(s: &State) -> Vec<Item<'_>> {
    ALL.iter()
        .filter(|a| a.listed && (a.when)(s))
        .map(|a| a.item(s))
        .collect()
}
/// The project's planner proposes a new agent, and the user creates it.
pub(crate) fn propose(s: &mut State, tx: &mut Tx) {
    s.home();
    s.goal = TextEdit::new("Propose a new agent for this project. It should ");
    tx.focus("goal", false)
}
fn models(s: &State) -> Vec<Item<'_>> {
    model_menu::offers(s)
        .into_iter()
        .map(|m| {
            let (draft, key) = (m.draft, m.key);
            Item::new(
                format!("pick-{key}"),
                super::Mark::Provider(m.provider),
                m.name,
                "Use it",
                move |s, tx| model_menu::pick(s, draft.clone(), &key, tx),
            )
            .about(m.note)
            .now(m.now)
        })
        .collect()
}
fn places(s: &State) -> Vec<Item<'_>> {
    place::offers(s)
        .into_iter()
        .map(|(id, name, about)| {
            Item::new(
                format!("place-{id}"),
                super::Mark::Place(id),
                name,
                "Use it",
                move |s, _| place::choose(s, id),
            )
            .about(about)
            .now(s.sandbox() == id)
        })
        .collect()
}

/// Is this the shortcut written as "⇧⌘D"?
fn pressed(keys: &str, e: &KeyEvent) -> bool {
    let key = keys.trim_start_matches(['⌃', '⌥', '⇧', '⌘']);
    let held = |c: char| keys[..keys.len() - key.len()].contains(c);
    let mods = e.mods.shift == held('⇧') && e.mods.alt == held('⌥') && e.mods.ctrl == held('⌃');
    mods && match &e.key {
        Key::Enter => key == "↩" && e.mods.cmd == held('⌘'),
        Key::Command(c) => held('⌘') && key.to_lowercase().chars().eq(c.to_lowercase()),
        _ => false,
    }
}
/// Do what a shortcut is for, if it can be done now.
pub(crate) fn shortcut(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    let found = ALL
        .iter()
        .find(|a| a.keys.iter().any(|k| pressed(k, event)) && (a.when)(s));
    if let Some(Action {
        does: Do::Run(f), ..
    }) = found
    {
        f(s, tx)
    }
    found.is_some()
}
/// Each shortcut and what it does, for Settings.
pub(crate) fn shortcuts(s: &State) -> Vec<(&'static str, &'static str)> {
    ALL.iter()
        .filter_map(|a| Some(((a.name)(s), *a.keys.first()?)))
        .collect()
}
/// The menu bar. macOS can't be told when an item doesn't apply, so what is here checks for itself.
pub(crate) fn menus() -> Vec<rune::MenuItem<State>> {
    ALL.iter()
        .filter_map(|a| {
            let ((menu, name), Do::Run(f)) = (a.menu?, &a.does) else {
                return None;
            };
            Some(rune::MenuItem::new(name, *f).menu(menu))
        })
        .collect()
}

#[test]
fn actions_have_their_own_names_and_shortcuts() {
    let (mut ids, mut keys) = (vec![], vec![]);
    for a in ALL {
        assert!(!ids.contains(&a.id), "{}", a.id);
        ids.push(a.id);
        for k in a.keys {
            assert!(!keys.contains(k), "{k} is taken");
            keys.push(*k)
        }
    }
}
#[test]
fn a_shortcut_is_the_keys_it_shows() {
    let press = |key, shift| KeyEvent {
        key,
        mods: rune::Mods {
            shift,
            cmd: true,
            ..Default::default()
        },
    };
    assert!(pressed("⌘D", &press(Key::Command('d'), false)));
    assert!(!pressed("⌘D", &press(Key::Command('d'), true)));
    assert!(pressed("⇧⌘D", &press(Key::Command('d'), true)));
    assert!(pressed("⇧⌘↩", &press(Key::Enter, true)));
    assert!(!pressed("⇧⌘↩", &press(Key::Enter, false)));
}
