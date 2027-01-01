use super::{threads::Stand, *};

pub(crate) const WIDTH: f32 = 236.;

/// One destination: a framed glyph, its name, and a count or a shortcut.
fn place_row(
    key: &str,
    name: &str,
    glyph: &'static Icon,
    on: bool,
    trailing: Option<El>,
    f: impl Fn(&mut State) + 'static,
) -> El {
    let color = if on { WHITE } else { MUTED };
    let mut content = line()
        .w_full()
        .h(32.)
        .gap(9.)
        .px(7.)
        .child(tile(20., icon(glyph, 12.).color(ink(color))))
        .child(label(name, 13., 480., color).grow(1.).shrink());
    if let Some(trailing) = trailing {
        content = content.child(trailing)
    }
    button(content, key, name, on).on_press(f)
}
fn section(name: &str, count: Option<usize>, color: u32) -> El {
    let head = line()
        .px(8.)
        .h(26.)
        .gap(6.)
        .child(label(name, 11.5, 520., color));
    match count {
        Some(n) => head.child(label(n.to_string(), 11.5, 520., DIM)),
        None => head,
    }
}

/// How many finished threads a folder lists before "Show more".
const RECENT: usize = 5;
struct Folder<'a> {
    id: &'a str,
    repo: &'a str,
    name: &'a str,
    /// It holds the open thread.
    current: bool,
    /// Newest first: whether it is the open one, where it stands, its row.
    threads: Vec<(bool, Stand, El)>,
    /// What agents made there, newest first.
    made: Vec<&'a Value>,
}
impl<'a> Folder<'a> {
    fn new(id: &'a str, repo: &'a str, name: &'a str) -> Self {
        Self {
            id,
            repo,
            name,
            current: false,
            threads: vec![],
            made: vec![],
        }
    }
}
/// A folder: its mark and name, then its threads. It opens by itself while you are in it or something runs there.
fn folder(s: &State, f: Folder) -> El {
    let (id, name) = (f.id.to_owned(), f.name.to_owned());
    let live = f.threads.iter().filter(|t| t.1.live()).count();
    // Closed, it says the most pressing thing one of its threads has to say.
    let loudest = f.threads.iter().map(|t| t.1).min();
    let open = s
        .folders
        .get(f.id)
        .copied()
        .unwrap_or(f.current || live > 0);
    let here = s.page == Page::Home && s.chose(f.repo, f.name);
    let mut head = line()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .h(32.)
        .gap(9.)
        .px(7.)
        .child(folders::badge(f.name, 20.))
        .child(
            label(
                f.name,
                13.,
                540.,
                if f.current || here { WHITE } else { MUTED },
            )
            .grow(1.)
            .shrink()
            .min_w(0.),
        );
    if !open && let Some(stand) = loudest {
        head = head.children(threads::sign(stand))
    }
    let (toggle, start, at) = (id.clone(), name.clone(), f.repo.to_owned());
    let row = line()
        .w_full()
        .gap(2.)
        .hover_group()
        .child(
            button(head, format!("folder-{id}"), &name, here)
                .help(
                    if open {
                        "Hide its threads"
                    } else {
                        "Show its threads"
                    }
                    .to_owned(),
                )
                .expanded(open)
                .on_press(move |s: &mut State| {
                    s.folders.insert(toggle.clone(), !open);
                }),
        )
        .child(
            tool(
                &format!("folder-new-{id}"),
                &format!("New thread in {name}"),
                &PLUS,
                false,
                move |s| match s.home_of(&at) {
                    Some(path) => s.start_at(path),
                    None => s.start_in(&start),
                },
            )
            .group_opacity(0., 1.),
        );
    let mut out = col()
        .key(format!("folder-group-{id}"))
        .w_full()
        .gap(1.)
        .child(row);
    if !open {
        return out;
    }
    let all = s.older.contains(f.id);
    let (busy, done): (Vec<_>, Vec<_>) = f.threads.into_iter().partition(|t| t.1.live());
    let total = done.len();
    let others = f.made.len().saturating_sub(artifact::LISTED);
    let mut list = col()
        .w_full()
        .gap(1.)
        .pl(10.)
        .children((f.made.into_iter().take(artifact::LISTED)).map(|a| artifact::entry(s, a)))
        .children((others > 0).then(|| {
            let to = f.name.to_owned();
            let words = format!("{others} more in Artifacts");
            button(
                line()
                    .h(26.)
                    .pl(36.)
                    .pr(8.)
                    .child(label(&words, 11.5, 480., DIM)),
                format!("folder-artifacts-{id}"),
                &words,
                false,
            )
            .on_press(move |s: &mut State| s.library_of(&to))
        }));
    for (_, _, thread) in busy {
        list = list.child(thread)
    }
    for (i, (current, _, thread)) in done.into_iter().enumerate() {
        if all || i < RECENT || current {
            list = list.child(thread)
        }
    }
    if total > RECENT {
        let text = if all {
            "Show less".to_owned()
        } else {
            format!("Show {} more", total - RECENT)
        };
        list = list.child(
            button(
                line().h(26.).px(8.).child(label(&text, 11.5, 500., DIM)),
                format!("folder-more-{id}"),
                &text,
                false,
            )
            .on_press(move |s: &mut State| {
                if !s.older.remove(&id) {
                    s.older.insert(id.clone());
                }
            }),
        )
    }
    out = out.child(list);
    if f.current {
        out = out
            .radius(10.)
            .fill(veil(0.03))
            .border(0.5, veil(0.09))
            .pb(3.)
    }
    out
}

/// Projects (folders) and their threads. A thread's helpers are in its project pane; here they are a count. A fixed sidebar (`full`) also carries the window
/// buttons' strip and every destination; the one that slides over a page
/// doesn't, because the toolbar above still shows them.
/// How far the sidebar goes to leave the window, on its own side.
pub(super) fn away(s: &State) -> f32 {
    if s.prefs.sidebar_right { WIDTH } else { -WIDTH }
}
pub(super) fn rail(s: &State, full: bool) -> El {
    let mut folders: Vec<Folder> = vec![];
    let mut pinned: Vec<(usize, El)> = vec![];
    let mut homes: std::collections::HashMap<&str, &str> = Default::default();
    let mut by_run: std::collections::HashMap<&str, Vec<&Value>> = Default::default();
    for a in &s.artifacts.all {
        by_run.entry(field(a, "runId")).or_default().push(a)
    }
    for r in s.runs.iter().filter(|r| r["archived"] != true) {
        let id = field(r, "id");
        let current = s.run == id && s.page == Page::Run;
        let stand = threads::stand(s, r);
        let thread = threads::entry(s, r, stand);
        if let Some(i) = s.prefs.pinned.iter().position(|p| p == id) {
            pinned.push((i, thread));
            continue;
        }
        // Threads from before it moved, or went to GitHub, are still its own.
        let now = rows(&s.known["projects"])
            .iter()
            .find(|p| rows(&p["earlier"]).iter().any(|e| e == &r["repo"]));
        let (own, name) = match now {
            Some(p) if !field(p, "repo").is_empty() => {
                (field(p, "repo"), folders::name(field(p, "repo")))
            }
            _ => (folders::id(r), folders::of(r)),
        };
        let at = folders
            .iter()
            .position(|f| f.id == own || now.is_some() && f.name == name);
        let at = at.unwrap_or_else(|| {
            let repo = now.map_or(field(r, "repo"), |p| field(p, "repo"));
            folders.push(Folder::new(own, repo, name));
            folders.len() - 1
        });
        let folder = &mut folders[at];
        folder.current |= current;
        folder.threads.push((current, stand, thread));
        for a in by_run.get(id).into_iter().flatten() {
            homes.insert(field(a, "id"), folder.id);
        }
    }
    // The ones last looked at first.
    let mut made: Vec<_> = s.artifacts.all.iter().collect();
    made.sort_by_key(|a| {
        let at = [field(&a["seen"], "at"), field(a, "createdAt")];
        std::cmp::Reverse(at.into_iter().max().unwrap_or("").to_owned())
    });
    for a in made {
        let home = homes.get(field(a, "id")).copied();
        let project = field(a, "project");
        if let Some(f) = folders.iter_mut().find(|f| match home {
            Some(id) => f.id == id,
            None => f.id == project || f.repo == project,
        }) {
            f.made.push(a)
        }
    }
    // The folder a new thread would start in shows before its first one.
    let chosen = s.folder();
    if !chosen.is_empty() && !folders.iter().any(|f| s.chose(f.repo, f.name)) {
        folders.insert(0, Folder::new(&s.prefs.repo, &s.prefs.repo, chosen))
    }
    // The toolbar's 52 points come and go above it; it travels level all the same. Full screen has no toolbar.
    let drop = if full && !s.panes.grown { -52. } else { 0. };
    let mut rail = col()
        .key("rail")
        .transition(pushed(away(s), drop))
        .w(WIDTH)
        .h_full()
        .px(8.)
        .gap(2.);
    if full {
        let strip = line().w_full().h(41.).gap(2.).window_drag();
        rail = rail
            .child(strip.child(space()).child(search_tool(s)).child(tool(
                "new",
                "New thread",
                &PLUS,
                false,
                State::home,
            )))
            .child(place_row(
                "home",
                "Home",
                &HOME,
                s.page == Page::Home,
                None,
                State::toggle_home,
            ))
            .child(place_row(
                "team",
                "Agents",
                &TEAM,
                s.page == Page::Team,
                (s.count() > 0).then(|| label(s.count().to_string(), 12., 600., AMBER)),
                |s| s.go(Page::Team),
            ))
            .child(place_row(
                "artifacts",
                "Artifacts",
                &library::SHELVES,
                s.page == Page::Artifacts,
                Some(library::waits(s).len() + share::waits(s).len())
                    .filter(|n| *n > 0)
                    .map(|n| label(n.to_string(), 12., 600., AMBER)),
                |s| s.go(Page::Artifacts),
            ))
            .child(place_row(
                "history",
                "Run history",
                &HISTORY,
                s.page == Page::History,
                None,
                |s| s.go(Page::History),
            ))
            .child(el().h(8.))
    } else {
        rail = rail.pt(8.)
    }
    let mut projects = scroll("projects").gap(2.);
    if !pinned.is_empty() {
        pinned.sort_by_key(|p| p.0);
        projects = projects
            .child(section("Pinned", None, MUTED))
            .children(pinned.into_iter().map(|p| p.1))
            .child(el().h(6.))
    }
    projects = projects.child(section("Projects", None, MUTED));
    for f in folders {
        projects = projects.child(folder(s, f))
    }
    rail = rail.child(projects).children(threads::shelf(s));
    if full {
        rail = rail
            .child(place_row(
                "settings",
                "Settings",
                &GEAR,
                s.page == Page::Settings,
                Some(label("⌘,", 12., 480., DIM)),
                |s| s.go(Page::Settings),
            ))
            .child(el().h(4.))
    }
    rail
}
