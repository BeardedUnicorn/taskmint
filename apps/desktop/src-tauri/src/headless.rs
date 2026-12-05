//! A phone's timer buttons without the app: the Today widget's Start, Pause
//! and Resume, and the running timer's notification's Pause, Resume and
//! Stop. Android runs them from a receiver (gen/android: WidgetAction.kt),
//! with no activity, so no webview and no Tauri app: the receiver calls
//! straight in here (platform/os.rs has the JNI entry).
//!
//! The data files have one reader and writer in a process (LocalBackend
//! loads them once and saves whole files), so the app and the buttons share
//! it: whichever comes first opens the data (`shared`), and the app, when it
//! starts, builds its state around that (`AppState::over`) and hears of
//! every change from then on, a button's included. Before the app has
//! started nobody listens, and nothing needs to: the page reads everything
//! when it loads.
//!
//! With the app closed the phone syncs a button's change itself (`cloud`):
//! it sends what a button did here, and for a timer the phone's data may not
//! have (another device's, from the published figures) it reads the cloud
//! first, then acts.

pub mod cloud;

use crate::backend::{Clock, LocalBackend, Publish, Published};
use crate::store::JsonFileStore;
use crate::timer_notice::TimerNotice;
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use taskmint_core::contract::launch::{PAUSE, RESUME, START_TASK};
use taskmint_core::model::{Task, TaskSession, TimerInstance};
use taskmint_core::sessions::start::{live_timer, LiveTimer};
use taskmint_core::timer::compute_final_duration;
use taskmint_core::workspace::Workspace;
use taskmint_core::DayZone;

/// The notification's Stop (timer_notice.rs STOP): the widget has none.
pub const STOP: &str = crate::timer_notice::STOP;

/// The data, opened once for the app and the buttons both.
pub struct Shared {
    pub backend: Arc<LocalBackend>,
    pub store: JsonFileStore,
    pub clock: Clock,
    listener: Arc<OnceLock<Publish>>,
}

impl Shared {
    /// Loads the data in `store`. Its changes go to whoever listens.
    pub fn open(store: JsonFileStore, clock: Clock) -> Shared {
        let listener: Arc<OnceLock<Publish>> = Arc::default();
        let heard = listener.clone();
        let publish = move |published: &Published| {
            heard
                .get()
                .into_iter()
                .for_each(|listener| listener(published))
        };
        Shared {
            backend: Arc::new(LocalBackend::open(
                store.clone(),
                clock.clone(),
                Box::new(publish),
            )),
            store,
            clock,
            listener,
        }
    }

    /// The app's state hears of every change from now on. There's one app in
    /// a process, so the first to ask stays the listener.
    pub fn listen(&self, publish: Publish) {
        let _ = self.listener.set(publish);
    }
}

static SHARED: OnceLock<Shared> = OnceLock::new();

/// This process's data: loaded from `store` the first time, the same from
/// then on, whoever asks (the app starting, or a button).
pub fn shared(store: JsonFileStore, clock: Clock) -> &'static Shared {
    SHARED.get_or_init(|| Shared::open(store, clock))
}

/// The live timer after a button's action, as the phone shows it.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActedTimer {
    pub task: String,
    /// As TimerNotice has it: None while paused.
    pub counting_from_ms: Option<i64>,
    /// Whether its time is today's: a timer's whole time belongs to the day
    /// it started, so one begun on an earlier day adds nothing to today.
    pub began_today: bool,
    /// The local day (YYYY-MM-DD) it began: its time's day.
    pub day: String,
    /// Its session's time and money: what the phone shows once the timer
    /// has run past midnight.
    pub session: ActedSession,
}

/// The live timer's session's time and money, as the page works them out
/// (todayWidget.ts sessionCount: Home's "This session"). Only the live
/// timer grows them: a session runs one timer at a time.
#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActedSession {
    pub time_ms: u64,
    /// Its money, in cents.
    pub cents: i64,
    /// What its other timers came to, in cents.
    pub base_cents: i64,
    /// What the live timer adds an hour, in cents; None without a rate.
    pub per_hour_cents: Option<i64>,
}

const HOUR_MS: f64 = 3_600_000.0;

/// A rate as the page takes one: a positive number, else none (0).
fn positive(rate: Option<f64>) -> f64 {
    rate.filter(|rate| rate.is_finite() && *rate > 0.0)
        .unwrap_or(0.0)
}

/// What a session's timer earns an hour, as utils/earnings.ts instanceRate
/// has it: its own task's rate (a timer on another task than the session's
/// carries one), else the session's, else its task's in the task list (by
/// id, else by name: older data).
fn rate_of(session: &TaskSession, instance: &TimerInstance, tasks: &[Task]) -> f64 {
    let (own, id, name) = match &instance.task {
        Some(task) => (task.hourly_rate, &task.task_id, &task.task_name),
        None => (session.hourly_rate, &session.task_id, &session.task_name),
    };
    let listed = tasks
        .iter()
        .filter(|task| &task.id == id || &task.name == name)
        .min_by_key(|task| &task.id != id)
        .and_then(|task| task.hourly_rate);
    match positive(own) {
        rate if rate > 0.0 => rate,
        _ => positive(listed),
    }
}

/// A timer's time at `now` (timerHelpers.ts getInstanceElapsedMs).
fn elapsed_of(instance: &TimerInstance, now: DateTime<Utc>) -> u64 {
    if !instance.is_running && !instance.is_paused {
        return instance.duration.unwrap_or(0);
    }
    let paused_at = if instance.is_paused {
        instance.paused_at
    } else {
        None
    };
    compute_final_duration(
        instance.start_time,
        instance.paused_duration.unwrap_or(0),
        paused_at,
        now,
    )
    .0
}

/// The live timer's day and its session's time and money at `now`.
fn session_of(
    workspace: &Workspace,
    live: &LiveTimer,
    now: DateTime<Utc>,
) -> (String, ActedSession) {
    let tasks = workspace.tasks();
    let mut day = String::new();
    let mut acted = ActedSession::default();
    let (mut others, mut earns) = (0.0, 0.0);
    let theirs = |session: &&TaskSession| {
        session
            .timer_instances
            .iter()
            .any(|instance| instance.id == live.instance_id)
    };
    for session in workspace.sessions.iter().filter(theirs) {
        for instance in &session.timer_instances {
            let ms = elapsed_of(instance, now);
            let rate = rate_of(session, instance, &tasks);
            acted.time_ms += ms;
            if instance.id == live.instance_id {
                day = DayZone::Local.day(instance.start_time);
                earns = ms as f64 / HOUR_MS * rate;
                acted.per_hour_cents = (rate > 0.0).then(|| (rate * 100.0).round() as i64);
            } else {
                others += ms as f64 / HOUR_MS * rate;
            }
        }
    }
    acted.base_cents = (others * 100.0).round() as i64;
    acted.cents = ((others + earns) * 100.0).round() as i64;
    (day, acted)
}

/// What a button's action came to.
#[derive(Debug, Serialize, PartialEq)]
pub struct Acted {
    /// The timer is now as the button asked. False when it couldn't be (no
    /// such task, nothing to pause, a failed save): the phone opens the app
    /// instead.
    pub done: bool,
    /// None when nothing runs or waits paused.
    pub timer: Option<ActedTimer>,
}

/// Runs a button's `action` (contract::launch's pause, resume and
/// start-task:<id>, and the notification's stop) as the tray runs its own
/// (tray::run), and says how the timer stands after it.
pub fn act(backend: &LocalBackend, now: DateTime<Utc>, action: &str) -> Acted {
    let live = || backend.read(|workspace| live_timer(&workspace.sessions, now));
    let call = |command: &str, args: Value| {
        if let Err(e) = backend.call_named(command, args) {
            log::error!("Failed to {} from a button: {}", command, e);
        }
    };
    let start = |task_id: &str, task_name: &str| {
        call(
            "start_task",
            json!({ "taskId": task_id, "taskName": task_name }),
        )
    };
    let done = match action {
        PAUSE => {
            call("pause_live_timer", json!({}));
            live().is_some_and(|live| live.is_paused)
        }
        RESUME => {
            if let Some(paused) = live().filter(|live| live.is_paused) {
                start(&paused.task_id, &paused.task_name);
            }
            live().is_some_and(|live| !live.is_paused)
        }
        STOP => {
            // Another task's paused timer is the live one once this one has
            // stopped: it's done when the timer that was live no longer is
            let stopping = live().map(|live| live.instance_id);
            call("stop_live_timer", json!({}));
            live().map(|live| live.instance_id) != stopping || stopping.is_none()
        }
        _ => match action.strip_prefix(START_TASK) {
            Some(task_id) => {
                let task_name = backend.read(|workspace| {
                    workspace
                        .tasks()
                        .into_iter()
                        .find(|task| task.id == task_id && !task.is_archived)
                        .map(|task| task.name)
                });
                if let Some(task_name) = task_name {
                    start(task_id, &task_name);
                }
                live().is_some_and(|live| !live.is_paused && live.task_id == task_id)
            }
            None => false,
        },
    };
    let timer = live().map(|live| {
        let (day, session) = backend.read(|workspace| session_of(workspace, &live, now));
        ActedTimer {
            counting_from_ms: TimerNotice::of(&live, now)
                .counting_from
                .map(|from| from.timestamp_millis()),
            began_today: day == DayZone::Local.day(now),
            day,
            session,
            task: live.task_name,
        }
    });
    Acted { done, timer }
}

/// A button's `action` on the data in `data_dir` (the app's data folder),
/// opening it if nothing in this process has: the reply, as JSON, for
/// WidgetAction.kt.
pub fn run(data_dir: PathBuf, action: &str) -> String {
    let shared = shared(JsonFileStore::new(data_dir), Arc::new(Utc::now));
    let acted = act(&shared.backend, (shared.clock)(), action);
    json!(acted).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::fake::FakePlatform;
    use crate::state::AppState;
    use crate::store::json_file::tests::TempDir;
    use crate::testing::start as started_at;
    use chrono::Duration;
    use std::sync::Mutex;

    struct Opened {
        shared: Shared,
        now: Arc<Mutex<DateTime<Utc>>>,
        _dir: TempDir,
    }

    impl Opened {
        fn now(&self) -> DateTime<Utc> {
            *self.now.lock().unwrap()
        }

        fn advance(&self, by: Duration) {
            *self.now.lock().unwrap() += by;
        }

        fn act(&self, action: &str) -> Acted {
            act(&self.shared.backend, self.now(), action)
        }

        fn call(&self, name: &str, args: Value) {
            self.shared.backend.call_named(name, args).unwrap();
        }
    }

    /// The data in a fresh folder, with two tasks (one archived).
    fn opened() -> Opened {
        let dir = TempDir::new("headless");
        let now = Arc::new(Mutex::new(started_at()));
        let clock = now.clone();
        let clock: Clock = Arc::new(move || *clock.lock().unwrap());
        let shared = Shared::open(JsonFileStore::new(&dir.0), clock);
        let opened = Opened {
            shared,
            now,
            _dir: dir,
        };
        opened.call(
            "set_app_record",
            json!({ "key": "predefinedTasks", "value": [
                { "id": "t1", "name": "Writing", "createdAt": "x", "updatedAt": "x" },
                { "id": "t2", "name": "Filing", "createdAt": "x", "updatedAt": "x", "isArchived": true }
            ] }),
        );
        opened
    }

    /// A timer begun today, at no rate, whose session has `minutes` of time.
    fn running(task: &str, from: DateTime<Utc>, minutes: u64) -> Option<ActedTimer> {
        Some(ActedTimer {
            task: task.to_string(),
            counting_from_ms: Some(from.timestamp_millis()),
            began_today: true,
            day: DayZone::Local.day(started_at()),
            session: ActedSession {
                time_ms: minutes * 60_000,
                ..ActedSession::default()
            },
        })
    }

    fn paused(task: &str, minutes: u64) -> Option<ActedTimer> {
        Some(ActedTimer {
            counting_from_ms: None,
            ..running(task, started_at(), minutes).unwrap()
        })
    }

    #[test]
    fn start_begins_the_task_and_says_where_it_counts_from() {
        let o = opened();
        let acted = o.act("start-task:t1");
        assert!(acted.done);
        assert_eq!(acted.timer, running("Writing", o.now(), 0));
    }

    #[test]
    fn start_does_nothing_for_a_task_that_cant_be_started() {
        let o = opened();
        // Archived, unknown, and not a start at all
        for action in ["start-task:t2", "start-task:nope", "dance"] {
            assert_eq!(
                o.act(action),
                Acted {
                    done: false,
                    timer: None
                }
            );
        }
    }

    #[test]
    fn pause_and_resume_stop_and_restart_the_clock() {
        let o = opened();
        o.act("start-task:t1");
        o.advance(Duration::minutes(10));
        let acted = o.act(PAUSE);
        assert!(acted.done);
        assert_eq!(acted.timer, paused("Writing", 10));
        // Pausing what's paused already leaves it so
        assert!(o.act(PAUSE).done);

        o.advance(Duration::minutes(5));
        let acted = o.act(RESUME);
        assert!(acted.done);
        // Ten minutes ran before the pause
        assert_eq!(
            acted.timer,
            running("Writing", o.now() - Duration::minutes(10), 10)
        );
        // Resuming what runs already leaves it running
        assert!(o.act(RESUME).done);
    }

    #[test]
    fn pause_and_resume_say_so_when_theres_no_timer() {
        let o = opened();
        for action in [PAUSE, RESUME] {
            assert_eq!(
                o.act(action),
                Acted {
                    done: false,
                    timer: None
                }
            );
        }
    }

    #[test]
    fn stop_ends_the_timer() {
        let o = opened();
        o.act("start-task:t1");
        assert_eq!(
            o.act(STOP),
            Acted {
                done: true,
                timer: None
            }
        );
        // Nothing to stop is stopped too
        assert!(o.act(STOP).done);
    }

    #[test]
    fn stop_ends_only_the_live_timer_when_another_task_waits_paused() {
        let o = opened();
        o.call(
            "set_app_record",
            json!({ "key": "predefinedTasks", "value": [
                { "id": "t1", "name": "Writing", "createdAt": "x", "updatedAt": "x" },
                { "id": "t3", "name": "Editing", "createdAt": "x", "updatedAt": "x" }
            ] }),
        );
        o.act("start-task:t1");
        o.advance(Duration::minutes(10));
        o.act(PAUSE);
        o.advance(Duration::minutes(1));
        assert!(o.act("start-task:t3").done);
        o.advance(Duration::minutes(5));
        // Editing stops, and Writing, still paused, is the live timer again:
        // the session has both's time
        assert_eq!(
            o.act(STOP),
            Acted {
                done: true,
                timer: paused("Writing", 15)
            }
        );
    }

    #[test]
    fn a_timer_begun_on_an_earlier_day_isnt_todays() {
        let o = opened();
        o.act("start-task:t1");
        // Left running over three midnights: its time is the day it began's
        o.advance(Duration::days(3));
        let acted = o.act(PAUSE);
        assert!(acted.done);
        let timer = acted.timer.unwrap();
        assert!(!timer.began_today);
        // So the phone shows its session's, which has all three days
        assert_eq!(timer.day, DayZone::Local.day(started_at()));
        assert_eq!(timer.session.time_ms, 3 * 24 * 60 * 60_000);
    }

    #[test]
    fn the_session_has_its_timers_time_and_money_at_their_own_rates() {
        let o = opened();
        o.call(
            "set_app_record",
            json!({ "key": "predefinedTasks", "value": [
                { "id": "t1", "name": "Writing", "hourlyRate": 30, "createdAt": "x", "updatedAt": "x" },
                { "id": "t3", "name": "Review", "hourlyRate": 20, "createdAt": "x", "updatedAt": "x" },
                { "id": "t4", "name": "Chores", "createdAt": "x", "updatedAt": "x" }
            ] }),
        );
        // An earlier day's session on Chores: not this one
        o.act("start-task:t4");
        o.advance(Duration::days(1));
        // Writing an hour ($30), then Review half an hour ($10), in one session
        o.act("start-task:t1");
        o.advance(Duration::hours(1));
        o.act("start-task:t3");
        o.advance(Duration::minutes(30));
        let acted = o.act("start-task:t1");
        assert_eq!(
            acted.timer.unwrap().session,
            ActedSession {
                time_ms: 90 * 60_000,
                cents: 4_000,
                base_cents: 4_000,
                per_hour_cents: Some(3_000),
            }
        );
        // The live timer's money grows it: two hours of Writing on
        o.advance(Duration::hours(2));
        let acted = o.act(PAUSE);
        assert_eq!(
            acted.timer.unwrap().session,
            ActedSession {
                time_ms: 210 * 60_000,
                cents: 10_000,
                base_cents: 4_000,
                per_hour_cents: Some(3_000),
            }
        );
        // A task with no rate in a session of its own
        o.advance(Duration::days(1));
        let acted = o.act("start-task:t4");
        assert_eq!(acted.timer.unwrap().session, ActedSession::default());
    }

    #[test]
    fn a_rate_is_the_timers_own_else_the_sessions_else_its_tasks() {
        let session = |rate: Option<f64>| TaskSession {
            hourly_rate: rate,
            ..serde_json::from_value(json!({
                "id": "s", "taskId": "t1", "taskName": "Writing", "timerInstances": [],
                "totalDuration": 0, "isActive": true, "date": "2026-03-02",
                "createdAt": "x", "updatedAt": "x"
            }))
            .unwrap()
        };
        let instance = |task: Value| -> TimerInstance {
            serde_json::from_value(json!({
                "id": "i", "sessionId": "s", "startTime": "2026-03-02T15:00:00Z",
                "isRunning": false, "isPaused": false, "task": task,
                "createdAt": "x", "updatedAt": "x"
            }))
            .unwrap()
        };
        let task = |id: &str, name: &str, rate: Option<f64>| Task {
            id: id.to_string(),
            name: name.to_string(),
            hourly_rate: rate,
            default_note_template_id: None,
            is_archived: false,
            is_favorite: false,
            created_at: "x".to_string(),
            updated_at: "x".to_string(),
        };
        let tasks = [
            task("old", "Writing", Some(10.0)),
            task("t1", "Writing", Some(30.0)),
            task("t3", "Review", Some(20.0)),
        ];
        let own = instance(json!(null));
        // The session's own, else its task's (by id before name)
        assert_eq!(rate_of(&session(Some(45.0)), &own, &tasks), 45.0);
        assert_eq!(rate_of(&session(None), &own, &tasks), 30.0);
        assert_eq!(rate_of(&session(Some(f64::NAN)), &own, &[]), 0.0);
        // A timer on another task: its own rate, else that task's (by name in older data)
        let review = |rate: Value, id: &str| {
            instance(json!({ "taskId": id, "taskName": "Review", "hourlyRate": rate }))
        };
        assert_eq!(
            rate_of(&session(Some(45.0)), &review(json!(25), "t3"), &tasks),
            25.0
        );
        assert_eq!(
            rate_of(&session(Some(45.0)), &review(json!(null), "gone"), &tasks),
            20.0
        );
        assert_eq!(
            rate_of(&session(Some(45.0)), &review(json!(-5), "t3"), &[]),
            0.0
        );
    }

    #[test]
    fn a_failed_save_isnt_done() {
        let o = opened();
        o.act("start-task:t1");
        // The data folder is gone: the pause can't be saved, so the timer runs on
        std::fs::remove_dir_all(&o._dir.0).unwrap();
        std::fs::write(&o._dir.0, "in the way").unwrap();
        let acted = o.act(PAUSE);
        std::fs::remove_file(&o._dir.0).unwrap();
        std::fs::create_dir_all(&o._dir.0).unwrap();
        assert!(!acted.done);
        assert_eq!(acted.timer, running("Writing", o.now(), 0));
    }

    #[test]
    fn the_apps_state_hears_what_a_button_changes() {
        let o = opened();
        // Before the app has started, nobody listens
        o.act("start-task:t1");
        let platform = Arc::new(FakePlatform::default());
        let state = AppState::over(&o.shared, platform.clone());
        assert!(Arc::ptr_eq(&state.backend, &o.shared.backend));
        let heard = || platform.event_names().len();
        assert_eq!(heard(), 0);
        o.act(PAUSE);
        assert!(heard() > 0);
        // And the app's own commands run on the same data
        state
            .backend
            .call_named("stop_live_timer", json!({}))
            .unwrap();
        assert_eq!(o.act(RESUME).timer, None);
    }

    #[test]
    fn the_first_to_listen_stays_the_listener() {
        let o = opened();
        let counting = |count: &Arc<Mutex<u32>>| -> Publish {
            let count = count.clone();
            Box::new(move |_| *count.lock().unwrap() += 1)
        };
        let (first, second) = (Arc::default(), Arc::default());
        o.shared.listen(counting(&first));
        o.shared.listen(counting(&second));
        o.act("start-task:t1");
        assert!(*first.lock().unwrap() > 0);
        assert_eq!(*second.lock().unwrap(), 0);
    }

    #[test]
    fn a_process_opens_its_data_once() {
        let first = TempDir::new("headless-first");
        let second = TempDir::new("headless-second");
        // A button, with the app not started: the reply is JSON for the phone
        let reply: Value = serde_json::from_str(&run(first.0.clone(), PAUSE)).unwrap();
        assert_eq!(reply, json!({ "done": false, "timer": null }));
        // Whoever asks next gets the same data, whatever folder it names
        let ours = shared(JsonFileStore::new(&first.0), Arc::new(Utc::now));
        let theirs = shared(JsonFileStore::new(&second.0), Arc::new(Utc::now));
        assert!(std::ptr::eq(ours, theirs));
    }
}
