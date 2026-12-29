#![forbid(unsafe_code)]
mod avatar;
mod client;
mod feed;
mod files;
mod model;
mod mood;
mod notices;
mod pace;
mod panes;
mod planner;
mod projects;
mod proposal;
mod threads;
mod view;
use model::*;
use projects::*;
use rune::{App, AppSpec, Key, KeyEvent, Tray, TrayEvent, TrayIcon, TrayItem, TraySpec, Tx};
use view::view;

fn key(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    if s.viewer.is_some() {
        return view::viewer::key(s, event, tx);
    }
    if s.search.open {
        return view::search::key(s, event, tx);
    }
    if s.model_menu.is_some() {
        return view::model_menu::key(s, event, tx);
    }
    if !view::search::actions::shortcut(s, event, tx) && !other_key(s, event, tx) {
        return false;
    }
    if s.reel() && !s.search.open && s.page == Page::Run {
        tx.scroll_into_view(format!("pane-{}", s.agent));
    }
    tx.instant();
    true
}
/// Keys that aren't an action of their own.
fn other_key(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    match event.key {
        Key::Enter if s.page == Page::Folder && !s.inspect.is_null() => s.configure(),
        Key::Command('q') => tx.quit(),
        Key::Command('w') => {
            if s.page == Page::Run {
                let id = s.focus().to_owned();
                s.close_pane(&id)
            } else if s.page == Page::Home && !s.run.is_empty() {
                s.toggle_home()
            } else if s.page == Page::Home {
                tx.close_window()
            } else {
                s.back()
            }
        }
        Key::Left | Key::Right if event.mods.ctrl && s.page == Page::Run => {
            s.step_pane(event.key == Key::Right)
        }
        Key::Text(ref digit) if event.mods.ctrl && s.page == Page::Run && digit.len() == 1 => {
            if let Ok(i) = digit.parse::<usize>()
                && i > 0
                && let Some(a) = s.agents.get(i - 1)
            {
                s.select_agent(field(a, "id").into())
            }
        }
        Key::Enter if s.page == Page::Welcome => s.go(Page::Setup),
        Key::Enter if s.page == Page::Setup && s.online => {
            if s.guided {
                s.go(Page::Crew)
            } else {
                s.home()
            }
        }
        Key::Enter if s.page == Page::Crew => s.go(Page::Folder),
        Key::Enter if s.page == Page::Launch => s.back(),
        Key::Enter if s.page == Page::AllSet => s.finish_guide(),
        Key::Command(c @ '1'..='9') => {
            if let Some(a) = s
                .runs
                .iter()
                .filter(|r| r["archived"] != true)
                .nth(c as usize - '1' as usize)
            {
                s.open(field(a, "id").into())
            }
        }
        Key::Escape => {
            if s.renaming.is_some() {
                s.renaming = None
            } else if s.row_menu.is_some() {
                s.row_menu = None
            } else if !s.error.is_empty() {
                s.error.clear()
            } else if s.review.is_some() {
                s.review = None
            } else if s.reader.is_some() {
                s.reader = None
            } else if s.artifacts.desk.is_some() {
                s.leave_stage()
            } else if s.page == Page::Artifacts && s.artifacts.library.stack.is_some() {
                s.artifacts.library.stack = None
            } else if s.face.is_some() {
                s.face = None
            } else if s.page == Page::Run && s.overview != Overview::Tasks && (s.peek || s.docked())
            {
                // Out one level, with the same push as its button.
                s.show_overview(Overview::Tasks);
                return true;
            } else if s.peek {
                s.peek = false
            } else if s.expanded_pane() {
                s.zoom(s.focus().to_owned())
            } else {
                s.back()
            }
        }
        _ => return false,
    }
    true
}
fn tray(app: &App<State>) -> Option<Tray> {
    let handle = app.handle();
    let mut pixels = vec![0; 32 * 32 * 4];
    for (y, line) in view::BOT.iter().enumerate() {
        for (x, c) in line.chars().enumerate() {
            if c != '.' && c != 'V' {
                for j in 0..2 {
                    for i in 0..2 {
                        pixels[((4 + 2 * y + j) * 32 + 2 * x + i) * 4 + 3] = 255;
                    }
                }
            }
        }
    }
    let spec = TraySpec::new(
        "dev.capcomd.app",
        "capcomd",
        TrayIcon::rgba(32, 32, pixels).template(true),
    )
    .tooltip("capcomd")
    .menu(vec![
        TrayItem::action("open", "Open capcomd"),
        TrayItem::action("home", "New Project"),
        TrayItem::action("needs", "Needs You"),
        TrayItem::action("history", "Run History"),
        TrayItem::action("settings", "Settings…"),
        TrayItem::Separator,
        TrayItem::action("quit", "Quit capcomd"),
    ]);
    Tray::new(spec, move |event| match event {
        TrayEvent::Activate { .. } => handle.update(|s, _| {
            if let Some(p) = &s.panel
                && !p.is_closed()
            {
                p.close();
                s.panel = None;
                return;
            }
            let Some(app) = &s.app else { return };
            let options = rune::WindowOptions::default()
                .borderless(true)
                .resizable(false);
            let spec = rune::SharedWindowSpec::new("panel", "capcomd", (380., 536.), view::panel)
                .options(options)
                .min_size((380., 200.))
                .macos_window(
                    rune::MacWindowOptions::default()
                        .nonactivating_panel(true)
                        .level(25),
                )
                .on_focus(|s: &mut State, focused, tx| {
                    if !focused {
                        s.panel = None;
                        tx.close_window()
                    }
                })
                .on_key(|_, ev, tx| {
                    if ev.key == Key::Escape {
                        tx.close_window();
                        true
                    } else {
                        false
                    }
                });
            let panel = app.open_shared_window(spec);
            if let Some(t) = s.tray.as_ref().and_then(std::sync::Weak::upgrade)
                && let Some([x, y, w, h]) = t.rect()
            {
                let scale = s
                    .main_window
                    .as_ref()
                    .and_then(|win| win.window().ok())
                    .map(|w| w.scale_factor())
                    .unwrap_or(1.);
                panel.set_position((x + w / 2 - (190. * scale) as i32, y + h));
            }
            s.panel = Some(panel);
        }),
        TrayEvent::Menu(id) if id == "quit" => handle.quit(),
        TrayEvent::Menu(id) => {
            handle.update(move |s, tx| {
                match id.as_str() {
                    "home" => s.home(),
                    "needs" => s.go(Page::Team),
                    "settings" => s.go(Page::Settings),
                    "history" => s.go(Page::History),
                    _ => (),
                }
                tx.instant();
            });
            handle.open()
        }
        _ => (),
    })
    .map_err(|e| eprintln!("Could not create the menu bar item: {e:?}"))
    .ok()
}
fn settings_key(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    match event.key {
        Key::Command('[') => s.navigate_settings(true),
        Key::Command(']') => s.navigate_settings(false),
        Key::Escape if view::settings_escape(s) => (),
        Key::Enter if view::settings_enter(s) => (),
        Key::Command('w') | Key::Escape => tx.close_window(),
        _ => return false,
    }
    tx.instant();
    true
}
fn settings_spec() -> rune::SharedWindowSpec<State> {
    let mut settings =
        rune::SharedWindowSpec::new("settings", "Settings", (920., 660.), view::settings_window)
            .min_size((770., 500.))
            .keep_running()
            .on_key(settings_key);
    if client::arg("-capcomd.backdrop").as_deref() == Some("YES") {
        settings = settings.macos_window(
            rune::MacWindowOptions::default()
                .nonactivating_panel(true)
                .level(-1),
        )
    }
    settings
}
/// News from the daemon.
fn hear(s: &mut State, e: Event, tx: &mut Tx) {
    let before = s.count();
    let live = s.page == Page::Run
        && matches!(
            e,
            Event::Item(..)
                | Event::Data(
                    Query::Agents(_) | Query::Updates(..) | Query::Messages(..),
                    _
                )
        );
    s.apply(e);
    if !s.search.open
        && let Some(key) = s.panes.caret.take()
    {
        tx.focus(key, false)
    }
    if before != s.count() {
        s.sync_attention()
    }
    if live {
        // The conversation grows; it doesn't jump.
        for agent in s.reading() {
            tx.grow_visible_tail(pace::stack(&agent))
        }
    } else {
        tx.instant()
    }
}
fn main() {
    let headless = std::env::args().any(|a| {
        matches!(
            a.as_str(),
            "--snap" | "--tree" | "--script" | "--html" | "--list-scenes"
        )
    });
    let app = App::new(AppSpec {
        on_key: Some(key),
        setup: Some(|s: &mut State, waker| s.waker = Some(waker)),
        poll: Some(pace::tick),
        min_size: Some((820., 560.)),
        #[cfg(debug_assertions)]
        scenes: scenes::ALL,
        ..AppSpec::new("capcomd", (1280., 800.), State::new, view)
    })
    .chrome(rune::Chrome {
        full_size_content: true,
        traffic_lights: Some((18., 19.)),
        drag_regions: true,
    })
    .transparent(true)
    // Seen from another app, a working agent needs no more.
    .unfocused_fps(30.);
    if headless {
        app.run();
        return;
    }
    let backdrop = client::arg("-capcomd.backdrop").as_deref() == Some("YES");
    let app = if backdrop {
        // In a corner, so a strip of it stays in sight: macOS stops drawing a window that is wholly
        // covered, and the tests would then read the last frame.
        app.accessory().logical_position((0., 160.)).macos_window(
            rune::MacWindowOptions::default()
                .nonactivating_panel(true)
                .level(-1),
        )
    } else {
        app
    };
    let window = app.handle();
    let handle = app.handle();
    let notifications =
        !backdrop && client::arg("-capcomd.socketPath").is_none() && rune_notify::available();
    if notifications {
        notices::listen(window.clone());
        let heard = window.clone();
        rune_notify::on_permission_change(move |p| notices::heard(&heard, p));
    }
    let app = view::search::actions::menus()
        .into_iter()
        .fold(app, |app, item| app.menu_item(item));
    let conn = client::Connection::new();
    let store = conn.preferences().with_file_name("pictures");
    let tx = client::start(conn, move |e| handle.update(move |s, tx| hear(s, e, tx)));
    let tray = if backdrop {
        None
    } else {
        tray(&app).map(std::sync::Arc::new)
    };
    let status = tray.as_ref().map(std::sync::Arc::downgrade);
    let win_handle = window.clone();
    let app = app
        .init(move || {
            let mut s = State::new();
            s.tray = status;
            s.artifacts.store = Some(store);
            s.notifications_available = notifications;
            s.app = Some(window);
            s.tx = Some(tx);
            s
        })
        .on_window(move |win| {
            if !backdrop {
                let win = win.clone();
                win_handle.update(move |s, _| s.main_window = Some(win))
            }
        });
    if tray.is_some() {
        app.keep_running().run()
    } else {
        app.run()
    }
}

#[cfg(any(test, debug_assertions))]
mod scenes;
#[cfg(test)]
mod tests;
