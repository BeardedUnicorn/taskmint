// Application state: the data backend, the platform, and the shell's own
// state (the tray, idle detection, notification preferences, the capture
// server).

use crate::app_menu::model::AppMenu;
use crate::backend::{Clock, LocalBackend, Publish, Published};
use crate::headless::Shared;
use crate::platform::Platform;
use crate::store::JsonFileStore;
use crate::timer_notice::TimerNoticeState;
use crate::tray::model::{TrayLine, TrayMenu, TrayStatus, TrayToday};
use std::ops::Deref;
use std::sync::{Arc, Mutex, PoisonError, Weak};
use taskmint_core::idle::IdleState;
use taskmint_core::model::CaptureServerStatus;
use taskmint_core::notifications::NotificationPrefs;
use taskmint_core::shell::MenuCommand;
use taskmint_core::workspace::Parts;

/// Run `f` on the value behind `mutex`. Each value here is replaced or set
/// in one step, so a panic elsewhere can't leave one half-written: a
/// poisoned lock is still used.
fn with_lock<T, R>(mutex: &Mutex<T>, f: impl FnOnce(&mut T) -> R) -> R {
    f(&mut mutex.lock().unwrap_or_else(PoisonError::into_inner))
}

/// A read accessor and a write accessor for one shared field.
macro_rules! accessors {
    ($read:ident, $write:ident, $field:ident, $ty:ty) => {
        pub fn $read<T>(&self, f: impl FnOnce(&$ty) -> T) -> T {
            with_lock(&self.$field, |value| f(value))
        }

        pub fn $write<T>(&self, f: impl FnOnce(&mut $ty) -> T) -> T {
            with_lock(&self.$field, f)
        }
    };
}

/// What the tray last showed, so it changes only when something did.
#[derive(Debug, Default)]
pub struct TrayShown {
    /// The tray icon exists (tray::start succeeded).
    pub enabled: bool,
    pub menu: Option<TrayMenu>,
    pub status: Option<TrayStatus>,
}

pub struct Shell {
    /// Sessions, work logs, records and captures, and every command on them,
    /// in the data files. Shared on a phone, where a widget's button may
    /// have opened them before the app (headless.rs).
    pub backend: Arc<LocalBackend>,
    /// The app data folder.
    pub store: JsonFileStore,
    pub platform: Arc<dyn Platform>,
    pub clock: Clock,
    capture_server_status: Mutex<CaptureServerStatus>,
    tray: Mutex<TrayShown>,
    /// What the menu bar shows (None: there's none, or none yet).
    app_menu: Mutex<Option<AppMenu>>,
    // Idle-detection settings (mirrored from the app) and the pending
    // "you were away" question. In memory only.
    idle: Mutex<IdleState>,
    // Which OS notifications the user allows (mirrored from the app).
    notification_prefs: Mutex<NotificationPrefs>,
    // The tray's figures: today's and this week's, and the next withdrawal
    // (the app works them out and sends them; the money math lives there).
    // In memory only.
    tray_today: Mutex<Option<TrayToday>>,
    tray_withdrawal: Mutex<Option<TrayLine>>,
    // What the notification the user last tapped opens, until the app takes
    // it (notifications::take_opened). In memory only.
    opened_notification: Mutex<Option<MenuCommand>>,
    // A phone's running-timer notification. In memory only.
    timer_notice: Mutex<TimerNoticeState>,
}

/// The shell, shared by the IPC command, the tray, the idle monitor and
/// the capture server.
#[derive(Clone)]
pub struct AppState(Arc<Shell>);

impl Deref for AppState {
    type Target = Shell;

    fn deref(&self) -> &Shell {
        &self.0
    }
}

impl AppState {
    /// Loads the data in `store`. Saved changes reach the webview as events,
    /// and the tray follows the sessions and the tasks.
    pub fn open(store: JsonFileStore, clock: Clock, platform: Arc<dyn Platform>) -> AppState {
        let opened = (store.clone(), clock.clone());
        Self::build(store, clock, platform, move |publish| {
            Arc::new(LocalBackend::open(opened.0, opened.1, publish))
        })
    }

    /// The same, around data that's open already (a phone's: headless.rs):
    /// its changes reach the webview, the tray and the timer's notification
    /// from now on, whoever makes them.
    pub fn over(shared: &Shared, platform: Arc<dyn Platform>) -> AppState {
        Self::build(
            shared.store.clone(),
            shared.clock.clone(),
            platform,
            |publish| {
                shared.listen(publish);
                shared.backend.clone()
            },
        )
    }

    /// `backend` gives the data, taking what publishes its changes.
    fn build(
        store: JsonFileStore,
        clock: Clock,
        platform: Arc<dyn Platform>,
        backend: impl FnOnce(Publish) -> Arc<LocalBackend>,
    ) -> AppState {
        AppState(Arc::new_cyclic(|shell: &Weak<Shell>| {
            let shell = shell.clone();
            // Nothing is published while the shell is built
            let publish = move |published: &Published| {
                shell
                    .upgrade()
                    .into_iter()
                    .for_each(|shell| AppState(shell).publish(published))
            };
            Shell {
                backend: backend(Box::new(publish)),
                store,
                platform,
                clock,
                capture_server_status: Mutex::new(CaptureServerStatus {
                    running: false,
                    port: crate::environment::Environment::current().capture_port(),
                    warning: None,
                }),
                tray: Mutex::new(TrayShown::default()),
                app_menu: Mutex::new(None),
                idle: Mutex::new(IdleState::default()),
                notification_prefs: Mutex::new(NotificationPrefs::default()),
                tray_today: Mutex::new(None),
                tray_withdrawal: Mutex::new(None),
                opened_notification: Mutex::new(None),
                timer_notice: Mutex::new(TimerNoticeState::default()),
            }
        }))
    }

    fn publish(&self, published: &Published) {
        for event in published.events {
            crate::events::emit_quiet(self, event.name, &event.payload);
        }
        // Whoever changed it (the app, the tray, the idle monitor), cloud
        // sync sends it
        if published
            .changed
            .intersects(Parts::SESSIONS | Parts::WORK_LOGS | Parts::RECORDS)
            && self.backend.read(|w| w.sync.account.is_some())
        {
            crate::events::emit_quiet(self, crate::events::SYNC_PENDING, ());
        }
        if published
            .changed
            .intersects(Parts::SESSIONS | Parts::RECORDS)
        {
            crate::tray::sync(self);
            crate::app_menu::sync(self);
            crate::timer_notice::sync(self);
        }
    }
}

impl Shell {
    accessors!(with_idle, with_idle_mut, idle, IdleState);
    accessors!(
        with_notification_prefs,
        with_notification_prefs_mut,
        notification_prefs,
        NotificationPrefs
    );
    accessors!(with_tray, with_tray_mut, tray, TrayShown);
    accessors!(with_app_menu, with_app_menu_mut, app_menu, Option<AppMenu>);
    accessors!(
        with_tray_today,
        with_tray_today_mut,
        tray_today,
        Option<TrayToday>
    );
    accessors!(
        with_tray_withdrawal,
        with_tray_withdrawal_mut,
        tray_withdrawal,
        Option<TrayLine>
    );
    accessors!(
        with_timer_notice,
        with_timer_notice_mut,
        timer_notice,
        TimerNoticeState
    );
    accessors!(
        with_opened_notification,
        with_opened_notification_mut,
        opened_notification,
        Option<MenuCommand>
    );
    accessors!(
        with_capture_server_status,
        with_capture_server_status_mut,
        capture_server_status,
        CaptureServerStatus
    );
}

#[cfg(test)]
mod tests {
    use crate::testing::fixture;
    use serde_json::json;

    #[test]
    fn changes_that_sync_are_announced_for_cloud_sync() {
        let f = fixture();
        let synced = |f: &crate::testing::Fixture| {
            f.platform
                .event_names()
                .iter()
                .filter(|name| *name == "sync-pending")
                .count()
        };
        let call = |name: &str, args| f.state.backend.call_named(name, args).unwrap();
        // Nothing to send while this device doesn't sync
        call("set_app_record", json!({ "key": "dailyGoal", "value": 1 }));
        call(
            "link_sync_account",
            json!({ "uid": "u", "epoch": 1, "mode": "merge" }),
        );
        assert_eq!(synced(&f), 0);
        call("set_app_record", json!({ "key": "dailyGoal", "value": 2 }));
        assert_eq!(synced(&f), 1);
        // The capture waiting for the app, and sync's own state, don't sync
        call("take_pending_work_log_capture", json!({}));
        call("unlink_sync_account", json!({}));
        assert_eq!(synced(&f), 1);
    }

    #[test]
    fn a_lock_stays_usable_after_a_panic_while_it_was_held() {
        let f = fixture();
        let poisoner = f.state.clone();
        let _ = std::thread::spawn(move || {
            poisoner.with_idle_mut(|idle| {
                idle.settings.enabled = true;
                panic!("while holding the idle state")
            })
        })
        .join();

        assert!(f.state.with_idle(|idle| idle.settings.enabled));
    }
}
