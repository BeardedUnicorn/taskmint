//! The system tray. What it shows is in `model`; this keeps it in line with
//! the data and runs its menu's actions through the same commands the app
//! uses (the session context reloads on the events they publish), so it
//! works whatever state the window is in.

pub mod model;

use crate::config::TRAY_STATUS_UPDATE_INTERVAL;
use crate::events::{emit_quiet, SHOW_START_TASK_DIALOG};
use crate::state::AppState;
use crate::ticker::Ticker;
use model::{TrayAction, TraySnapshot};
use serde_json::{json, Value};
use taskmint_core::DayZone;

/// The tray as the data stands now.
pub(crate) fn snapshot(state: &AppState) -> TraySnapshot {
    let idle_paused = state.with_idle(|idle| idle.pause.as_ref().map(|p| p.instance_id.clone()));
    let now = (state.clock)();
    let mut snapshot = state
        .backend
        .read(|workspace| TraySnapshot::read(workspace, idle_paused.as_deref(), now));
    // Yesterday's figures until the app sends today's: not today's
    let today = DayZone::Local.day(now);
    let figures = state.with_tray_today(|figures| figures.clone());
    // The live timer's session's once the timer has run past midnight,
    // whichever day the figures were sent on
    snapshot.session = figures
        .as_ref()
        .and_then(|figures| figures.session.as_ref())
        .filter(|session| session.day < today)
        .map(|session| session.count.clone());
    snapshot.today = figures.filter(|figures| figures.day == today);
    snapshot.withdrawal = state.with_tray_withdrawal(|line| line.clone());
    snapshot
}

/// Creates the tray icon and its menu. False when that failed: there's no
/// tray this session, and the window closes normally.
pub fn start(state: &AppState) -> bool {
    let menu = snapshot(state).menu();
    if let Err(e) = state.platform.render_tray(&menu) {
        log::error!(
            "Failed to set up the system tray; no tray icon this session: {}",
            e
        );
        return false;
    }
    state.with_tray_mut(|shown| {
        shown.enabled = true;
        shown.menu = Some(menu);
    });
    sync(state);
    true
}

/// Brings the tray in line with the data, changing only what did: new text
/// goes into the menu shown (an open one stays open, its figures counting),
/// and only a menu with other items is built again (which closes it). Runs
/// after every saved change to sessions or tasks, after tray actions, when
/// the app sends new figures, and every second while the app runs.
pub fn sync(state: &AppState) {
    if !state.with_tray(|shown| shown.enabled) {
        return;
    }
    let snapshot = snapshot(state);
    let menu = snapshot.menu();
    let shown = state.with_tray(|shown| shown.menu.clone());
    if shown.as_ref() != Some(&menu) {
        let drawn = match shown.and_then(|shown| menu.text_changes(&shown)) {
            Some(changes) => state.platform.update_tray(&changes),
            None => state.platform.render_tray(&menu),
        };
        match drawn {
            Ok(()) => state.with_tray_mut(|shown| shown.menu = Some(menu)),
            Err(e) => log::error!("Failed to update the tray menu: {}", e),
        }
    }
    let status = snapshot.status();
    if state.with_tray(|shown| shown.status.as_ref() != Some(&status)) {
        match state.platform.set_tray_status(&status) {
            Ok(()) => state.with_tray_mut(|shown| shown.status = Some(status)),
            Err(e) => log::error!("Failed to update the tray tooltip: {}", e),
        }
    }
}

/// Keeps the tray's figures counting while a timer runs (today's time and
/// money), and catches anything a saved change didn't already sync.
pub fn start_ticker(state: &AppState) -> Ticker {
    let state = state.clone();
    Ticker::start("tray", TRAY_STATUS_UPDATE_INTERVAL, move || sync(&state))
}

/// Runs a tray action; a failure is logged (the tray has nowhere to show it).
fn act(state: &AppState, what: &str, command: &str, args: Value) {
    if let Err(e) = state.backend.call_named(command, args) {
        log::error!("Failed to {} from the tray: {}", what, e);
    }
}

fn start_task(state: &AppState, task_id: String, task_name: String) {
    act(
        state,
        "start a timer",
        "start_task",
        json!({ "taskId": task_id, "taskName": task_name }),
    );
}

pub fn handle_menu_event(state: &AppState, id: &str) {
    log::debug!("Tray menu item clicked: '{}'", id);
    match TrayAction::from_id(id) {
        Some(action) => run(state, action),
        None => log::debug!("Unhandled menu item: '{}'", id),
    }
}

/// Runs a tray action (the menu bar's Timer items run theirs here too).
pub(crate) fn run(state: &AppState, action: TrayAction) {
    match action {
        TrayAction::StopTimer => act(state, "stop the timer", "stop_live_timer", json!({})),
        TrayAction::PauseTimer => act(state, "pause the timer", "pause_live_timer", json!({})),
        TrayAction::ResumeTimer => {
            if let Some(live) = snapshot(state).live.filter(|live| live.is_paused) {
                start_task(state, live.task_id, live.task_name);
            }
        }
        TrayAction::ResolveIdle(choice) => {
            if let Err(e) = crate::idle::resolve(state, choice) {
                log::error!("Failed to resume after idle from the tray: {}", e);
            }
        }
        TrayAction::ChooseTask => {
            emit_quiet(state, SHOW_START_TASK_DIALOG, ());
            state.platform.show_main_window();
        }
        TrayAction::ShowApp => state.platform.show_main_window(),
        TrayAction::Open(command) => crate::app_menu::open(state, command),
        TrayAction::StartTask(task_id) => {
            let task_name = state.backend.read(|workspace| {
                workspace
                    .tasks()
                    .into_iter()
                    .find(|task| task.id == task_id)
                    .map(|task| task.name)
            });
            match task_name {
                Some(task_name) => start_task(state, task_id, task_name),
                None => log::error!("Tray start: no task with id '{}'", task_id),
            }
        }
    }
    sync(state);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::Platform;
    use crate::testing::{fixture, Fixture};
    use model::{TrayCount, TrayEarning, TrayItem, TrayMenu, TraySession, TrayToday, TrayWeek};
    use serde_json::json;
    use taskmint_core::idle::IdlePause;

    fn with_tasks() -> Fixture {
        let f = fixture();
        f.state
            .backend
            .call_named(
                "set_app_record",
                json!({ "key": "predefinedTasks", "value": [
                    { "id": "t1", "name": "Writing", "createdAt": "x", "updatedAt": "x" }
                ] }),
            )
            .unwrap();
        f
    }

    fn start_writing(f: &Fixture) -> Value {
        f.state
            .backend
            .call_named(
                "start_task",
                json!({ "taskId": "t1", "taskName": "Writing" }),
            )
            .unwrap()
    }

    /// The menu's first line: the live timer's task, or the start section.
    fn first_line(menu: &TrayMenu) -> TrayItem {
        menu.0[0].clone()
    }

    fn header(text: &str) -> TrayItem {
        TrayItem::Header(text.to_string())
    }

    fn last_menu(f: &Fixture) -> TrayMenu {
        f.platform.recorded().menus.last().cloned().unwrap()
    }

    /// `hours` in at $120/h since the fixture's clock read now.
    fn counting(f: &Fixture, hours: f64) -> TrayCount {
        let now_ms = (f.state.clock)().timestamp_millis() as f64;
        TrayCount {
            money: "~$120".to_string(),
            counting_from_ms: Some(now_ms - hours * 3_600_000.0),
            time_ms: None,
            earning: Some(TrayEarning {
                base_cents: 0.0,
                per_hour_cents: 12_000.0,
                from_ms: now_ms - hours * 3_600_000.0,
            }),
            money_cents: None,
        }
    }

    /// Today's figures as the app sends them: an hour in at $120/h since
    /// the fixture's clock read now, for `day`.
    fn figures(f: &Fixture, day: String) -> TrayToday {
        TrayToday {
            day,
            count: counting(f, 1.0),
            goal_percent: None,
            week: TrayWeek {
                money: "~$120".to_string(),
                time: "1h 0m".to_string(),
                goal_percent: None,
            },
            session: None,
        }
    }

    fn today(f: &Fixture) -> String {
        DayZone::Local.day((f.state.clock)())
    }

    #[test]
    fn the_tray_starts_with_the_menu_and_follows_saved_changes() {
        let f = with_tasks();
        assert!(start(&f.state));
        assert!(f.platform.has_tray());
        assert_eq!(first_line(&last_menu(&f)), header("Start a Timer"));
        assert_eq!(f.platform.recorded().statuses.len(), 1);

        // Starting in the app builds the menu again, once
        start_writing(&f);
        assert_eq!(first_line(&last_menu(&f)), header("Writing"));
        let menus = f.platform.recorded().menus.len();

        // Nothing new: nothing redrawn, a minute on too (no figures yet)
        sync(&f.state);
        f.advance_ms(60_000);
        sync(&f.state);
        assert_eq!(f.platform.recorded().menus.len(), menus);
        assert!(f.platform.recorded().tray_updates.is_empty());
    }

    #[test]
    fn todays_figures_count_in_the_menu_shown() {
        let f = with_tasks();
        assert!(start(&f.state));
        start_writing(&f);
        f.state
            .with_tray_today_mut(|current| *current = Some(figures(&f, today(&f))));
        // The rows are new: a new menu
        sync(&f.state);
        let menus = f.platform.recorded().menus.len();
        assert_eq!(
            f.platform.recorded().statuses.last().unwrap().title,
            Some("1:00 · ~$120".to_string())
        );

        // A second on, only the money's cents
        f.advance_ms(1_000);
        sync(&f.state);
        assert_eq!(f.platform.recorded().menus.len(), menus);
        let updates = f.platform.recorded().tray_updates.clone();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0][0].id, "open_today");
        assert_eq!(updates[0][0].detail.as_deref(), Some("1h 0m · ~$120.03"));
        // Shown: the next second's changes are against it
        f.advance_ms(1_000);
        sync(&f.state);
        assert_eq!(
            f.platform.recorded().tray_updates[1][0].detail.as_deref(),
            Some("1h 0m · ~$120.06")
        );

        // Yesterday's figures aren't today's
        f.state
            .with_tray_today_mut(|current| *current = Some(figures(&f, "2000-01-01".to_string())));
        sync(&f.state);
        assert_eq!(f.platform.recorded().menus.len(), menus + 1);
        assert_eq!(f.platform.recorded().statuses.last().unwrap().title, None);
    }

    #[test]
    fn past_midnight_the_title_counts_the_sessions_figures() {
        let f = with_tasks();
        assert!(start(&f.state));
        start_writing(&f);
        let title = || f.platform.recorded().statuses.last().unwrap().title.clone();
        let sent = |day: String, session_day: &str| {
            let session = TraySession {
                day: session_day.to_string(),
                count: counting(&f, 2.0),
            };
            let figures = TrayToday {
                session: Some(Box::new(session)),
                ..figures(&f, day)
            };
            f.state
                .with_tray_today_mut(|current| *current = Some(figures));
            sync(&f.state);
        };
        // Sent yesterday, with the session its timer began then: the
        // session's two hours, though yesterday's figures aren't today's
        sent("2000-01-01".to_string(), "2000-01-01");
        assert_eq!(title(), Some("2:00 · ~$240".to_string()));
        // The new day's sent: still the session's, and today's in the menu
        sent(today(&f), "2000-01-01");
        assert_eq!(title(), Some("2:00 · ~$240".to_string()));
        assert_eq!(
            last_menu(&f)
                .0
                .iter()
                .filter_map(|item| match item {
                    TrayItem::Action { id, detail, .. } if id == "open_today" => detail.clone(),
                    _ => None,
                })
                .collect::<Vec<_>>(),
            ["1h 0m · ~$120.00"]
        );
        // A session whose timer began today: today's
        sent(today(&f), &today(&f));
        assert_eq!(title(), Some("1:00 · ~$120".to_string()));
    }

    #[test]
    fn without_a_tray_nothing_is_drawn() {
        let f = fixture();
        f.platform.fail("tray");
        assert!(!start(&f.state));
        sync(&f.state);
        assert!(f.platform.recorded().statuses.is_empty());
    }

    #[test]
    fn a_failed_redraw_is_tried_again_on_the_next_sync() {
        let f = with_tasks();
        assert!(start(&f.state));
        f.platform.fail("tray");
        f.platform.fail("status");
        start_writing(&f);

        // What was last shown stays recorded, so the next sync redraws
        let shown = f.state.with_tray(|shown| shown.menu.clone().unwrap());
        assert_eq!(first_line(&shown), header("Start a Timer"));
        assert!(f.state.with_tray(|shown| shown.status.is_some()));
        assert_ne!(
            f.state.with_tray(|shown| shown.status.clone()),
            Some(snapshot(&f.state).status())
        );

        // New text too
        f.platform.heal("tray");
        f.state
            .with_tray_today_mut(|current| *current = Some(figures(&f, today(&f))));
        sync(&f.state);
        f.platform.fail("tray");
        f.advance_ms(1_000);
        sync(&f.state);
        f.platform.heal("tray");
        sync(&f.state);
        let updates = f.platform.recorded().tray_updates.clone();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0][0].detail.as_deref(), Some("1h 0m · ~$120.03"));
    }

    #[test]
    fn the_menu_starts_pauses_resumes_and_stops_the_timer() {
        let f = with_tasks();
        assert!(start(&f.state));

        handle_menu_event(&f.state, "start_task_t1");
        assert_eq!(first_line(&last_menu(&f)), header("Writing"));
        handle_menu_event(&f.state, "pause_timer");
        assert_eq!(first_line(&last_menu(&f)), header("Writing · Paused"));
        handle_menu_event(&f.state, "resume_timer");
        assert_eq!(first_line(&last_menu(&f)), header("Writing"));
        // Resuming a running timer does nothing
        handle_menu_event(&f.state, "resume_timer");
        handle_menu_event(&f.state, "stop_timer");
        assert_eq!(first_line(&last_menu(&f)), header("Start a Timer"));
        assert_eq!(
            f.platform.event_names(),
            [
                // with_tasks saved the tasks
                "app-records-changed",
                "timer-instance-started",
                "timer-instance-paused",
                "timer-instance-resumed",
                "timer-instance-stopped"
            ]
        );
    }

    #[test]
    fn a_task_that_cant_start_is_logged() {
        let f = fixture();
        f.state
            .backend
            .call_named(
                "set_app_record",
                json!({ "key": "predefinedTasks", "value": [
                    { "id": "blank", "name": " ", "createdAt": "x", "updatedAt": "x" }
                ] }),
            )
            .unwrap();
        handle_menu_event(&f.state, "start_task_blank");
        handle_menu_event(&f.state, "start_task_gone");
        assert!(f.state.backend.read(|w| w.sessions.is_empty()));
    }

    #[test]
    fn choosing_a_task_or_showing_the_app_brings_the_window_forward() {
        let f = fixture();
        handle_menu_event(&f.state, "add_task");
        handle_menu_event(&f.state, "show_app");
        handle_menu_event(&f.state, "something_else");
        assert_eq!(f.platform.event_names(), ["show-start-task-dialog"]);
        assert_eq!(f.platform.recorded().windows_shown, 2);
    }

    #[test]
    fn the_summary_rows_open_their_pages() {
        let f = fixture();
        for (id, payload) in [
            ("open_today", json!({ "type": "showView", "view": "home" })),
            ("open_week", json!({ "type": "showView", "view": "home" })),
            (
                "open_payouts",
                json!({ "type": "showView", "view": "payouts" }),
            ),
            ("open_settings", json!({ "type": "settings" })),
        ] {
            handle_menu_event(&f.state, id);
            assert_eq!(
                f.platform.recorded().events.last(),
                Some(&("menu-command".to_string(), payload)),
                "{}",
                id
            );
        }
        assert_eq!(f.platform.recorded().windows_shown, 4);
    }

    #[test]
    fn the_away_choices_answer_the_idle_question() {
        let f = with_tasks();
        assert!(start(&f.state));
        let started = start_writing(&f);
        let instance_id = started["instanceId"].as_str().unwrap().to_string();
        f.state
            .backend
            .call_named(
                "pause_timer_at",
                json!({ "instanceId": instance_id, "idleSince": "2026-03-02T14:59:00Z" }),
            )
            .unwrap();
        f.state.with_idle_mut(|idle| {
            idle.pause = Some(IdlePause {
                instance_id: instance_id.clone(),
                task_name: "Writing".to_string(),
                idle_since: crate::testing::start(),
                returned_at: None,
            })
        });
        sync(&f.state);
        assert_eq!(
            first_line(&last_menu(&f)),
            header("Writing · Paused While Away")
        );

        handle_menu_event(&f.state, "idle_keep_resume");
        assert!(f.state.with_idle(|idle| idle.pause.is_none()));

        // With no question pending, the timer can't be resumed that way
        f.state.with_idle_mut(|idle| {
            idle.pause = Some(IdlePause {
                instance_id: "gone".to_string(),
                task_name: "Writing".to_string(),
                idle_since: crate::testing::start(),
                returned_at: None,
            })
        });
        handle_menu_event(&f.state, "idle_discard_resume");
        assert!(f.state.with_idle(|idle| idle.pause.is_some()));
    }

    #[test]
    fn the_ticker_keeps_the_figures_counting() {
        let f = with_tasks();
        assert!(start(&f.state));
        start_writing(&f);
        f.state
            .with_tray_today_mut(|current| *current = Some(figures(&f, today(&f))));
        sync(&f.state);
        f.advance_ms(120_000);
        let ticker = start_ticker(&f.state);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while f.platform.recorded().tray_updates.is_empty() {
            assert!(
                std::time::Instant::now() < deadline,
                "the ticker never synced"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        ticker.stop();
        assert_eq!(
            f.platform.recorded().statuses.last().unwrap().title,
            Some("1:02 · ~$124".to_string())
        );
    }
}
