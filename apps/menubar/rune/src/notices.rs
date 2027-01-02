//! Use Rune's platform notification service only in the bundled, interactive app.
//! Do not put agents' messages or questions on the lock screen.
use crate::model::*;
use rune_notify::Notification;

#[derive(Clone, Copy)]
pub enum Kind {
    Approval,
    Limit,
    Finished,
}
impl Kind {
    pub fn enabled(self, p: &Preferences) -> bool {
        match self {
            Self::Approval => !p.quiet_approvals,
            Self::Limit => !p.quiet_limits,
            Self::Finished => !p.quiet_finished,
        }
    }
    fn set(self, s: &mut State, enabled: bool) {
        match self {
            Self::Approval => s.prefs.quiet_approvals = !enabled,
            Self::Limit => s.prefs.quiet_limits = !enabled,
            Self::Finished => s.prefs.quiet_finished = !enabled,
        }
        s.save()
    }
    pub fn toggle(self, s: &mut State) {
        let on = !self.enabled(&s.prefs);
        self.set(s, on);
        if on {
            ask(s)
        }
    }
}
/// Learn whether macOS lets notifications through.
pub fn check(s: &State) {
    if !s.notifications_available {
        return;
    }
    let Some(app) = s.app.clone() else { return };
    rune_notify::permission(move |p| heard(&app, p));
}
/// Ask macOS, which asks the person once. Notifications start on, so this waits for the first thread:
/// by then it is clear what they are about.
pub fn ask(s: &State) {
    let wanted = [Kind::Approval, Kind::Limit, Kind::Finished]
        .iter()
        .any(|k| k.enabled(&s.prefs));
    if !s.notifications_available || s.prefs.muted || !wanted {
        return;
    }
    let Some(app) = s.app.clone() else { return };
    rune_notify::request_permission(move |p| heard(&app, p));
}
pub fn heard(app: &rune::AppHandle<State>, p: rune_notify::Permission) {
    app.update(move |s, tx| {
        s.permission_denied = p == rune_notify::Permission::Denied;
        tx.instant()
    });
}
pub fn listen(app: rune::AppHandle<State>) {
    rune_notify::on_click(move |click| {
        let Some(run) = click.get("run").map(str::to_owned) else {
            return;
        };
        let approval = click.id.starts_with("approval-");
        app.update(move |s, tx| {
            if approval {
                s.go(Page::Team)
            } else {
                s.open(run)
            }
            tx.instant()
        });
        app.open();
    })
}
pub fn deliver(s: &State, run: &str, kind: Kind) {
    if !s.notifications_available || s.prefs.muted || !kind.enabled(&s.prefs) {
        return;
    }
    let (id, headline, body) = match kind {
        Kind::Approval => ("approval", "An agent needs you", "Open Agents to answer."),
        Kind::Limit => (
            "limit",
            "Usage limit reached",
            "An agent is waiting for more usage.",
        ),
        Kind::Finished => (
            "finished",
            "A thread finished",
            "Open it to see the result.",
        ),
    };
    let notification = Notification::new(format!("{id}-{run}"), headline)
        .body(body)
        .info("run", run)
        .sound(true);
    rune_notify::post(&notification);
}
