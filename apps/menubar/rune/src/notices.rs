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
            Self::Approval => p.notify_approvals,
            Self::Limit => p.notify_limits,
            Self::Finished => p.notify_finished,
        }
    }
    fn set(self, s: &mut State, enabled: bool) {
        match self {
            Self::Approval => s.prefs.notify_approvals = enabled,
            Self::Limit => s.prefs.notify_limits = enabled,
            Self::Finished => s.prefs.notify_finished = enabled,
        }
        s.save()
    }
    pub fn toggle(self, s: &mut State) {
        if self.enabled(&s.prefs) {
            self.set(s, false);
            return;
        }
        if !s.notifications_available {
            return;
        }
        let Some(app) = s.app.clone() else { return };
        rune_notify::request_permission(move |permission| {
            app.update(move |s, tx| {
                s.permission_denied = !permission.is_allowed();
                self.set(s, permission.is_allowed());
                tx.instant();
            })
        });
    }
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
        Kind::Approval => (
            "approval",
            "Approval requested",
            "Open Needs you to review the request.",
        ),
        Kind::Limit => (
            "limit",
            "Usage limit reached",
            "An agent is waiting for more usage.",
        ),
        Kind::Finished => (
            "finished",
            "Run finished",
            "Open the run to review the result.",
        ),
    };
    let notification = Notification::new(format!("{id}-{run}"), headline)
        .body(body)
        .info("run", run)
        .sound(true);
    rune_notify::post(&notification);
}
