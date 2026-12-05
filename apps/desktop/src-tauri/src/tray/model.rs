//! What the tray shows, as plain data: the menu, and the tooltip and the
//! title beside the icon, from a snapshot of the sessions and tasks and of
//! the figures the app sends (today's and this week's time and money, the
//! next withdrawal: the money math lives there). The platform draws it
//! (platform/os.rs; on macOS platform/macos_tray.rs adds the symbols, the
//! section headers and the second lines); nothing here touches Tauri.
//!
//! Text here is as the user reads it: the platform escapes what its menus
//! would take for a keyboard mnemonic (utils::menu_text).

use crate::config::{TRAY_MAX_RECENT_TASKS, TRAY_TOOLTIP_APP_NAME};
use crate::utils::{format_clock_hm, format_dollars, format_duration_words};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use std::collections::HashMap;
use taskmint_core::contract::{IDLE_CHOICE_DISCARD_RESUME, IDLE_CHOICE_KEEP_RESUME};
use taskmint_core::model::{Task, TaskSession};
use taskmint_core::sessions::start::{live_timer, LiveTimer};
use taskmint_core::shell::{MenuCommand, MenuView};
use taskmint_core::workspace::Workspace;

const STOP_TIMER: &str = "stop_timer";
const PAUSE_TIMER: &str = "pause_timer";
const RESUME_TIMER: &str = "resume_timer";
const IDLE_DISCARD_RESUME: &str = "idle_discard_resume";
const IDLE_KEEP_RESUME: &str = "idle_keep_resume";
const CHOOSE_TASK: &str = "choose_task";
const ADD_TASK: &str = "add_task";
const SHOW_APP: &str = "show_app";
const OPEN_TODAY: &str = "open_today";
const OPEN_WEEK: &str = "open_week";
const OPEN_PAYOUTS: &str = "open_payouts";
const OPEN_SETTINGS: &str = "open_settings";
const START_TASK_PREFIX: &str = "start_task_";

const HOUR_MS: f64 = 3_600_000.0;

/// A menu item's symbol. macOS draws it as an SF Symbol (macos_tray.rs);
/// elsewhere only a favorite shows one, as a star before its name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TraySymbol {
    Pause,
    Play,
    Stop,
    Switch,
    Favorite,
    Add,
    AllTasks,
    KeepAwayTime,
    Today,
    Week,
    Withdrawal,
    Window,
    Settings,
}

/// One entry in the tray menu.
#[derive(Debug, Clone, PartialEq)]
pub enum TrayItem {
    /// A section's heading, which can't be clicked.
    Header(String),
    Action {
        id: String,
        label: String,
        /// A second, smaller line under the label (macOS); elsewhere it
        /// follows the label on the same line.
        detail: Option<String>,
        symbol: Option<TraySymbol>,
    },
    Separator,
    Submenu {
        label: String,
        symbol: Option<TraySymbol>,
        items: Vec<TrayItem>,
    },
    /// The platform's own Quit item.
    Quit,
}

/// The whole menu. The tray builds it again only when more than its text
/// changed: a rebuild closes a menu the user has open, while new text
/// (`text_changes`) goes into the open one.
#[derive(Debug, Clone, PartialEq)]
pub struct TrayMenu(pub Vec<TrayItem>);

/// New text for an action already in the menu.
#[derive(Debug, Clone, PartialEq)]
pub struct TrayText {
    pub id: String,
    pub label: String,
    pub detail: Option<String>,
}

impl TrayMenu {
    /// The actions whose text changed since `shown`, when nothing else did
    /// (the same items, ids, symbols, headers and submenus, and second lines
    /// in the same places): those change in place. None when the menu has to
    /// be built again.
    pub fn text_changes(&self, shown: &TrayMenu) -> Option<Vec<TrayText>> {
        let mut changes = Vec::new();
        same_shape(&self.0, &shown.0, &mut changes).then_some(changes)
    }
}

fn same_shape(new: &[TrayItem], old: &[TrayItem], changes: &mut Vec<TrayText>) -> bool {
    new.len() == old.len()
        && new.iter().zip(old).all(|pair| match pair {
            (
                TrayItem::Action {
                    id,
                    label,
                    detail,
                    symbol,
                },
                TrayItem::Action {
                    id: old_id,
                    label: old_label,
                    detail: old_detail,
                    symbol: old_symbol,
                },
            ) => {
                let same = id == old_id
                    && symbol == old_symbol
                    && detail.is_some() == old_detail.is_some();
                if same && (label != old_label || detail != old_detail) {
                    changes.push(TrayText {
                        id: id.clone(),
                        label: label.clone(),
                        detail: detail.clone(),
                    });
                }
                same
            }
            (
                TrayItem::Submenu {
                    label,
                    symbol,
                    items,
                },
                TrayItem::Submenu {
                    label: old_label,
                    symbol: old_symbol,
                    items: old_items,
                },
            ) => {
                label == old_label && symbol == old_symbol && same_shape(items, old_items, changes)
            }
            (new, old) => new == old,
        })
}

/// The icon's tooltip, the title beside it (macOS only; none clears it),
/// and whether the two look dimmed (a paused timer).
#[derive(Debug, Clone, PartialEq)]
pub struct TrayStatus {
    pub tooltip: String,
    pub title: Option<String>,
    pub dimmed: bool,
}

/// What a menu item asks for.
#[derive(Debug, Clone, PartialEq)]
pub enum TrayAction {
    StopTimer,
    PauseTimer,
    /// Starting the paused timer's own task resumes it.
    ResumeTimer,
    /// An answer to "you were away".
    ResolveIdle(&'static str),
    /// The app picks: its start dialog, or the Tasks page when there are no
    /// tasks yet.
    ChooseTask,
    ShowApp,
    /// A page or dialog of the app, as the menu bar's items open them.
    Open(MenuCommand),
    StartTask(String),
}

impl TrayAction {
    pub fn from_id(id: &str) -> Option<TrayAction> {
        let home = MenuCommand::ShowView {
            view: MenuView::Home,
        };
        Some(match id {
            STOP_TIMER => TrayAction::StopTimer,
            PAUSE_TIMER => TrayAction::PauseTimer,
            RESUME_TIMER => TrayAction::ResumeTimer,
            IDLE_DISCARD_RESUME => TrayAction::ResolveIdle(IDLE_CHOICE_DISCARD_RESUME),
            IDLE_KEEP_RESUME => TrayAction::ResolveIdle(IDLE_CHOICE_KEEP_RESUME),
            CHOOSE_TASK | ADD_TASK => TrayAction::ChooseTask,
            SHOW_APP => TrayAction::ShowApp,
            OPEN_TODAY | OPEN_WEEK => TrayAction::Open(home),
            OPEN_PAYOUTS => TrayAction::Open(MenuCommand::ShowView {
                view: MenuView::Payouts,
            }),
            OPEN_SETTINGS => TrayAction::Open(MenuCommand::Settings),
            _ => TrayAction::StartTask(id.strip_prefix(START_TASK_PREFIX)?.to_string()),
        })
    }
}

/// Today's and this week's figures as Home has them: the `today` part of
/// the app's widget snapshot (widgets/todayWidget.ts), with its day. While
/// a timer begun today runs they say how today's time and money grow, so
/// the tray counts them up itself between sends (as the phone's widget
/// does: WidgetFigures.kt). With them, the live timer's session's.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayToday {
    /// The local day (YYYY-MM-DD) they're for; another day's aren't shown.
    pub day: String,
    #[serde(flatten)]
    pub count: TrayCount,
    /// Progress toward the daily goal in whole percents (none: no goal).
    pub goal_percent: Option<i64>,
    pub week: TrayWeek,
    /// The live timer's session's time and money (none: no live timer, or
    /// an older app's figures). Past the timer's day the title shows them.
    #[serde(default)]
    pub session: Option<Box<TraySession>>,
}

/// The live timer's session's time and money (the widget snapshot's
/// `timer.session`), with the day its timer began. Once that day is over
/// (the timer ran past midnight) they're the title's: today's would leave
/// the timer out, its time being the day it began's.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraySession {
    pub day: String,
    #[serde(flatten)]
    pub count: TrayCount,
}

/// A time and money as the app writes them: standing still, or growing
/// with a running timer (the widget snapshot's WidgetCount).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayCount {
    /// The money as the app writes it: "~$45", whole dollars, an estimate
    /// marked.
    pub money: String,
    /// While the time grows: when it would have started had it never
    /// stopped.
    pub counting_from_ms: Option<f64>,
    /// The time while it stands still.
    pub time_ms: Option<f64>,
    /// How the money grows while a timer runs.
    pub earning: Option<TrayEarning>,
    /// The money in cents while it stands still.
    pub money_cents: Option<f64>,
}

/// The money at a time `t`: `base_cents + per_hour_cents × (t − from_ms)`
/// an hour.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayEarning {
    pub base_cents: f64,
    pub per_hour_cents: f64,
    pub from_ms: f64,
}

/// This week's time and money as the app writes them ("21h 5m", "~$1,026"),
/// and its progress toward the weekly goal.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayWeek {
    pub money: String,
    pub time: String,
    pub goal_percent: Option<i64>,
}

impl TrayCount {
    fn time_ms_at(&self, now_ms: f64) -> u64 {
        match self.counting_from_ms {
            Some(from) => (now_ms - from).max(0.0) as u64,
            None => self.time_ms.unwrap_or(0.0).max(0.0) as u64,
        }
    }

    /// The money at `now_ms`: "~$400" (`to_the_cent`: "~$400.73").
    /// Money a running timer earns is an estimate until its work log is in.
    fn money_at(&self, now_ms: f64, to_the_cent: bool) -> String {
        match (&self.earning, self.money_cents) {
            (Some(earning), _) => {
                let ran = (now_ms - earning.from_ms).max(0.0);
                let cents = earning.base_cents + earning.per_hour_cents * ran / HOUR_MS;
                format_dollars(cents, to_the_cent, true)
            }
            (None, Some(cents)) => format_dollars(cents, to_the_cent, self.money.starts_with('~')),
            (None, None) => self.money.clone(),
        }
    }

    /// Beside the icon: "3:12 · $400".
    fn title_at(&self, now_ms: f64) -> String {
        format!(
            "{} · {}",
            format_clock_hm(self.time_ms_at(now_ms)),
            self.money_at(now_ms, false)
        )
    }
}

impl TrayToday {
    /// Beside the icon: "3:12 · $400".
    fn title_at(&self, now_ms: f64) -> String {
        self.count.title_at(now_ms)
    }

    /// Under "Today": "3h 12m · $400.73 · 100% of goal".
    fn detail_at(&self, now_ms: f64) -> String {
        let figures = format!(
            "{} · {}",
            format_duration_words(self.count.time_ms_at(now_ms)),
            self.count.money_at(now_ms, true)
        );
        with_goal(figures, self.goal_percent)
    }
}

impl TrayWeek {
    /// Under "This Week": "21h 5m · $1,026 · 51% of goal".
    fn detail(&self) -> String {
        with_goal(format!("{} · {}", self.time, self.money), self.goal_percent)
    }
}

fn with_goal(figures: String, goal_percent: Option<i64>) -> String {
    match goal_percent {
        Some(percent) => format!("{} · {}% of goal", figures, percent),
        None => figures,
    }
}

/// A line the app writes for the tray: the next withdrawal ("Next
/// Withdrawal" / "Mon, Nov 10, 6:25 PM · $1,100.00").
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TrayLine {
    pub title: String,
    pub detail: String,
}

/// Everything the tray shows, read from the data at once.
#[derive(Debug, Clone, PartialEq)]
pub struct TraySnapshot {
    pub live: Option<LiveTimer>,
    /// The live timer is the one idle detection paused (question pending).
    pub idle_paused: bool,
    /// The tasks to start, in order (one more than the menu lists, so a
    /// live timer's own task can be left out).
    pub tasks: Vec<Task>,
    /// Today's figures, once the app has sent them for today.
    pub today: Option<TrayToday>,
    /// The live timer's session's, once the timer has run past midnight.
    pub session: Option<TrayCount>,
    /// The next withdrawal (the app sends it).
    pub withdrawal: Option<TrayLine>,
    /// When it was read: the figures are worked out for then.
    pub now: DateTime<Utc>,
}

impl TraySnapshot {
    /// `idle_paused` is the timer idle detection paused, if any.
    pub fn read(workspace: &Workspace, idle_paused: Option<&str>, now: DateTime<Utc>) -> Self {
        let tasks = workspace.tasks();
        let last_used = last_used_by_task(&workspace.sessions);
        let live = live_timer(&workspace.sessions, now);
        Self {
            idle_paused: live
                .as_ref()
                .is_some_and(|live| live.is_paused && idle_paused == Some(&live.instance_id)),
            live,
            tasks: visible_tasks(&tasks, &last_used, TRAY_MAX_RECENT_TASKS + 1)
                .into_iter()
                .cloned()
                .collect(),
            today: None,
            session: None,
            withdrawal: None,
            now,
        }
    }

    pub fn is_running(&self) -> bool {
        self.live.as_ref().is_some_and(|live| !live.is_paused)
    }

    fn now_ms(&self) -> f64 {
        self.now.timestamp_millis() as f64
    }

    pub fn menu(&self) -> TrayMenu {
        let mut items = match &self.live {
            Some(live) => self.timer_section(live),
            None => self.start_section(),
        };
        let summary = self.summary();
        if !summary.is_empty() {
            items.push(TrayItem::Separator);
            items.extend(summary);
        }
        items.push(TrayItem::Separator);
        items.push(item(SHOW_APP, "Open TaskMint", TraySymbol::Window, None));
        items.push(item(OPEN_SETTINGS, "Settings…", TraySymbol::Settings, None));
        items.push(TrayItem::Separator);
        items.push(TrayItem::Quit);
        TrayMenu(items)
    }

    /// The live timer: its task, and what can be done with it.
    fn timer_section(&self, live: &LiveTimer) -> Vec<TrayItem> {
        let task = &live.task_name;
        let mut items = Vec::new();
        if self.idle_paused {
            // Idle detection paused it as of when input stopped: the
            // resume choices decide whether that away time counts.
            items.push(TrayItem::Header(format!("{} · Paused While Away", task)));
            items.push(item(
                IDLE_DISCARD_RESUME,
                "Resume",
                TraySymbol::Play,
                Some("Leaves out the time away"),
            ));
            items.push(item(
                IDLE_KEEP_RESUME,
                "Resume and Count Time Away",
                TraySymbol::KeepAwayTime,
                Some("Adds the time away"),
            ));
        } else if live.is_paused {
            items.push(TrayItem::Header(format!("{} · Paused", task)));
            items.push(item(RESUME_TIMER, "Resume", TraySymbol::Play, None));
        } else {
            items.push(TrayItem::Header(task.clone()));
            items.push(item(PAUSE_TIMER, "Pause", TraySymbol::Pause, None));
        }
        items.push(item(STOP_TIMER, "Stop", TraySymbol::Stop, None));
        // Another task: it takes over from this one (a hand-off)
        let mut others = self.task_items(Some(&live.task_id));
        if !others.is_empty() {
            others.push(TrayItem::Separator);
        }
        others.push(item(
            CHOOSE_TASK,
            "Choose Task…",
            TraySymbol::AllTasks,
            None,
        ));
        items.push(TrayItem::Submenu {
            label: "Switch Task".to_string(),
            symbol: Some(TraySymbol::Switch),
            items: others,
        });
        items
    }

    /// Nothing live: the tasks to start, one click each.
    fn start_section(&self) -> Vec<TrayItem> {
        let mut items = vec![TrayItem::Header("Start a Timer".to_string())];
        if self.tasks.is_empty() {
            // Work starts from existing tasks only; the app opens on Tasks.
            items.push(item(ADD_TASK, "Add a Task…", TraySymbol::Add, None));
        } else {
            items.extend(self.task_items(None));
            // Every task, not just the ones listed, in the app's start dialog
            items.push(item(
                CHOOSE_TASK,
                "Choose Task…",
                TraySymbol::AllTasks,
                None,
            ));
        }
        items
    }

    /// The tasks to start, but `except` (the live timer's own).
    fn task_items(&self, except: Option<&str>) -> Vec<TrayItem> {
        self.tasks
            .iter()
            .filter(|task| Some(task.id.as_str()) != except)
            .take(TRAY_MAX_RECENT_TASKS)
            .map(|task| {
                let symbol = match task.is_favorite {
                    true => TraySymbol::Favorite,
                    false => TraySymbol::Play,
                };
                item(
                    &format!("{}{}", START_TASK_PREFIX, task.id),
                    &task.name,
                    symbol,
                    None,
                )
            })
            .collect()
    }

    /// Today, this week and the next withdrawal, each opening its page.
    fn summary(&self) -> Vec<TrayItem> {
        let mut rows = Vec::new();
        if let Some(today) = &self.today {
            let detail = today.detail_at(self.now_ms());
            rows.push(item(OPEN_TODAY, "Today", TraySymbol::Today, Some(&detail)));
            let week = today.week.detail();
            rows.push(item(OPEN_WEEK, "This Week", TraySymbol::Week, Some(&week)));
        }
        if let Some(withdrawal) = &self.withdrawal {
            rows.push(item(
                OPEN_PAYOUTS,
                &withdrawal.title,
                TraySymbol::Withdrawal,
                Some(&withdrawal.detail),
            ));
        }
        rows
    }

    pub fn status(&self) -> TrayStatus {
        match &self.live {
            Some(live) => TrayStatus {
                tooltip: format!(
                    "{} — {}",
                    live.task_name,
                    if live.is_paused { "paused" } else { "running" }
                ),
                // Today's time and money, the figures Home and the phone
                // show; the session's once its timer has run past midnight
                title: match (&self.session, &self.today) {
                    (Some(session), _) => Some(session.title_at(self.now_ms())),
                    (None, today) => today.as_ref().map(|today| today.title_at(self.now_ms())),
                },
                dimmed: live.is_paused,
            },
            None => TrayStatus {
                tooltip: TRAY_TOOLTIP_APP_NAME.to_string(),
                title: None,
                dimmed: false,
            },
        }
    }
}

fn item(id: &str, label: &str, symbol: TraySymbol, detail: Option<&str>) -> TrayItem {
    TrayItem::Action {
        id: id.to_string(),
        label: label.to_string(),
        detail: detail.map(str::to_string),
        symbol: Some(symbol),
    }
}

/// When each task last had a timer start, from the sessions (keyed by task id).
pub(crate) fn last_used_by_task(sessions: &[TaskSession]) -> HashMap<String, DateTime<Utc>> {
    let mut last_used: HashMap<String, DateTime<Utc>> = HashMap::new();
    for session in sessions {
        for instance in &session.timer_instances {
            let latest = last_used
                .entry(session.task_id_of(instance).to_string())
                .or_insert(instance.start_time);
            *latest = (*latest).max(instance.start_time);
        }
    }
    last_used
}

/// Tasks for the tray's quick-start submenu, in the same order as the app's
/// start pickers (orderTasksForStart in packages/client/src/utils/
/// taskOrdering.ts): favorites first, then most recently used, then
/// never-used tasks by name. Archived tasks are hidden, and truncation
/// happens after ordering so they never take visible slots.
pub(crate) fn visible_tasks<'a>(
    tasks: &'a [Task],
    last_used: &HashMap<String, DateTime<Utc>>,
    max: usize,
) -> Vec<&'a Task> {
    let mut visible: Vec<&Task> = tasks.iter().filter(|t| !t.is_archived).collect();
    // Option orders None first, so comparing b to a puts the latest use first
    // and never-used tasks last; those fall back to their names.
    visible.sort_by(|a, b| {
        b.is_favorite
            .cmp(&a.is_favorite)
            .then_with(|| last_used.get(&b.id).cmp(&last_used.get(&a.id)))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    visible.truncate(max);
    visible
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use serde_json::json;

    fn task(id: &str, archived: bool) -> Task {
        Task {
            id: id.to_string(),
            name: format!("Task {}", id),
            hourly_rate: None,
            default_note_template_id: None,
            is_archived: archived,
            is_favorite: false,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    fn favorite(id: &str) -> Task {
        Task {
            is_favorite: true,
            ..task(id, false)
        }
    }

    fn at(secs: i64) -> DateTime<Utc> {
        Utc.timestamp_opt(secs, 0).unwrap()
    }

    fn ids<'a>(tasks: &[&'a Task]) -> Vec<&'a str> {
        tasks.iter().map(|t| t.id.as_str()).collect()
    }

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 3, 2, 16, 0, 0).unwrap()
    }

    fn now_ms() -> f64 {
        now().timestamp_millis() as f64
    }

    /// A timer on task "a", Writing.
    fn live(paused: bool) -> LiveTimer {
        LiveTimer {
            instance_id: "r".to_string(),
            task_id: "a".to_string(),
            task_name: "Writing".to_string(),
            is_paused: paused,
            elapsed_ms: 90 * 60_000,
        }
    }

    fn snapshot(live: Option<LiveTimer>, idle_paused: bool, tasks: Vec<Task>) -> TraySnapshot {
        TraySnapshot {
            live,
            idle_paused,
            tasks,
            today: None,
            session: None,
            withdrawal: None,
            now: now(),
        }
    }

    const TODAY_MS: f64 = (3 * 60 + 12) as f64 * 60_000.0;

    /// 3h 12m and $400.73 today, standing still.
    fn still_today() -> TrayToday {
        TrayToday {
            day: "2026-03-02".to_string(),
            count: TrayCount {
                money: "$401".to_string(),
                counting_from_ms: None,
                time_ms: Some(TODAY_MS),
                earning: None,
                money_cents: Some(40_073.0),
            },
            goal_percent: Some(100),
            week: TrayWeek {
                money: "~$1,026".to_string(),
                time: "21h 5m".to_string(),
                goal_percent: Some(51),
            },
            session: None,
        }
    }

    /// The same day so far, with a $125/h timer an hour in.
    fn growing_today() -> TrayToday {
        TrayToday {
            count: TrayCount {
                counting_from_ms: Some(now_ms() - TODAY_MS),
                time_ms: None,
                earning: Some(TrayEarning {
                    base_cents: 28_073.0,
                    per_hour_cents: 12_500.0,
                    from_ms: now_ms() - HOUR_MS,
                }),
                money_cents: None,
                ..still_today().count
            },
            ..still_today()
        }
    }

    fn withdrawal() -> TrayLine {
        TrayLine {
            title: "Next Withdrawal".to_string(),
            detail: "Mon, Nov 10, 6:25 PM · $1,100.00".to_string(),
        }
    }

    fn labels(items: &[TrayItem]) -> Vec<String> {
        items
            .iter()
            .map(|item| match item {
                TrayItem::Header(text) => format!("# {}", text),
                TrayItem::Action {
                    id, label, detail, ..
                } => match detail {
                    Some(detail) => format!("{} {} / {}", id, label, detail),
                    None => format!("{} {}", id, label),
                },
                TrayItem::Separator => "-".to_string(),
                TrayItem::Submenu { label, items, .. } => {
                    format!("{} [{}]", label, labels(items).join(", "))
                }
                TrayItem::Quit => "quit".to_string(),
            })
            .collect()
    }

    /// The Switch Task submenu's items.
    fn switch_items(menu: &TrayMenu) -> Vec<TrayItem> {
        menu.0
            .iter()
            .find_map(|item| match item {
                TrayItem::Submenu { items, .. } => Some(items.clone()),
                _ => None,
            })
            .unwrap()
    }

    fn symbols(items: &[TrayItem]) -> Vec<Option<TraySymbol>> {
        items
            .iter()
            .map(|item| match item {
                TrayItem::Action { symbol, .. } | TrayItem::Submenu { symbol, .. } => *symbol,
                _ => None,
            })
            .collect()
    }

    const FOOTER: [&str; 5] = [
        "-",
        "show_app Open TaskMint",
        "open_settings Settings…",
        "-",
        "quit",
    ];

    #[test]
    fn with_nothing_running_the_menu_offers_the_tasks() {
        let menu = snapshot(None, false, vec![favorite("a"), task("b", false)]).menu();
        let mut expected = vec![
            "# Start a Timer",
            "start_task_a Task a",
            "start_task_b Task b",
            "choose_task Choose Task…",
        ];
        expected.extend(FOOTER);
        assert_eq!(labels(&menu.0), expected);
        assert_eq!(
            symbols(&menu.0)[..4],
            [
                None,
                Some(TraySymbol::Favorite),
                Some(TraySymbol::Play),
                Some(TraySymbol::AllTasks)
            ]
        );
    }

    #[test]
    fn without_tasks_the_menu_offers_to_add_one() {
        let menu = snapshot(None, false, vec![]).menu();
        assert_eq!(
            labels(&menu.0)[..2],
            ["# Start a Timer", "add_task Add a Task…"]
        );
        assert_eq!(symbols(&menu.0)[1], Some(TraySymbol::Add));
    }

    #[test]
    fn a_running_timer_can_be_paused_stopped_or_switched() {
        let tasks = vec![task("a", false), task("b", false)];
        let menu = snapshot(Some(live(false)), false, tasks).menu();
        let mut expected = vec![
            "# Writing",
            "pause_timer Pause",
            "stop_timer Stop",
            "Switch Task [start_task_b Task b, -, choose_task Choose Task…]",
        ];
        expected.extend(FOOTER);
        assert_eq!(labels(&menu.0), expected);
        assert_eq!(
            symbols(&menu.0)[..4],
            [
                None,
                Some(TraySymbol::Pause),
                Some(TraySymbol::Stop),
                Some(TraySymbol::Switch)
            ]
        );
    }

    #[test]
    fn a_paused_timer_can_be_resumed() {
        let menu = labels(&snapshot(Some(live(true)), false, vec![]).menu().0);
        assert_eq!(
            menu[..4],
            [
                "# Writing · Paused",
                "resume_timer Resume",
                "stop_timer Stop",
                // Only its own task: the app's dialog has the rest
                "Switch Task [choose_task Choose Task…]"
            ]
        );
    }

    #[test]
    fn a_timer_idle_detection_paused_offers_the_away_choices() {
        let menu = snapshot(Some(live(true)), true, vec![]).menu();
        assert_eq!(
            labels(&menu.0)[..4],
            [
                "# Writing · Paused While Away",
                "idle_discard_resume Resume / Leaves out the time away",
                "idle_keep_resume Resume and Count Time Away / Adds the time away",
                "stop_timer Stop"
            ]
        );
        assert_eq!(symbols(&menu.0)[2], Some(TraySymbol::KeepAwayTime));
    }

    #[test]
    fn the_tasks_listed_leave_out_the_live_timers_own() {
        let tasks: Vec<Task> = ["a", "b", "c", "d", "e", "f"]
            .iter()
            .map(|id| task(id, false))
            .collect();
        let idle = labels(&snapshot(None, false, tasks.clone()).menu().0);
        assert_eq!(idle[5], "start_task_e Task e");
        assert_eq!(idle[6], "choose_task Choose Task…");

        let running = snapshot(Some(live(false)), false, tasks).menu();
        assert_eq!(
            labels(&switch_items(&running)),
            [
                "start_task_b Task b",
                "start_task_c Task c",
                "start_task_d Task d",
                "start_task_e Task e",
                "start_task_f Task f",
                "-",
                "choose_task Choose Task…"
            ]
        );
    }

    #[test]
    fn the_summary_has_today_this_week_and_the_next_withdrawal() {
        let mut with = snapshot(None, false, vec![]);
        with.today = Some(still_today());
        with.withdrawal = Some(withdrawal());
        let menu = with.menu();
        assert_eq!(
            labels(&menu.0)[2..7],
            [
                "-",
                "open_today Today / 3h 12m · $400.73 · 100% of goal",
                "open_week This Week / 21h 5m · ~$1,026 · 51% of goal",
                "open_payouts Next Withdrawal / Mon, Nov 10, 6:25 PM · $1,100.00",
                "-"
            ]
        );
        assert_eq!(
            symbols(&menu.0)[3..6],
            [
                Some(TraySymbol::Today),
                Some(TraySymbol::Week),
                Some(TraySymbol::Withdrawal)
            ]
        );

        // Each row as there is one
        with.today = None;
        assert_eq!(
            labels(&with.menu().0)[2..5],
            [
                "-",
                "open_payouts Next Withdrawal / Mon, Nov 10, 6:25 PM · $1,100.00",
                "-"
            ]
        );
        with.withdrawal = None;
        assert_eq!(labels(&with.menu().0)[2..], FOOTER);
    }

    #[test]
    fn without_goals_the_rows_have_just_the_figures() {
        let mut with = snapshot(None, false, vec![]);
        with.today = Some(TrayToday {
            goal_percent: None,
            week: TrayWeek {
                goal_percent: None,
                ..still_today().week
            },
            ..still_today()
        });
        assert_eq!(
            labels(&with.menu().0)[3..5],
            [
                "open_today Today / 3h 12m · $400.73",
                "open_week This Week / 21h 5m · ~$1,026"
            ]
        );
    }

    #[test]
    fn todays_figures_grow_while_a_timer_runs() {
        let today = growing_today();
        // $280.73 before the timer, and an hour of it at $125
        assert_eq!(
            today.detail_at(now_ms()),
            "3h 12m · ~$405.73 · 100% of goal"
        );
        assert_eq!(today.title_at(now_ms()), "3:12 · ~$406");
        // 48 seconds on: $1.66 more, and a minute
        let later = now_ms() + 48_000.0;
        assert_eq!(today.detail_at(later), "3h 12m · ~$407.39 · 100% of goal");
        assert_eq!(today.title_at(later + 12_000.0), "3:13 · ~$408");
        // Before where it counts from (another clock): never less than the base
        let early = TrayToday {
            count: TrayCount {
                counting_from_ms: Some(now_ms() + 1_000.0),
                earning: Some(TrayEarning {
                    from_ms: now_ms() + 1_000.0,
                    ..today.count.earning.clone().unwrap()
                }),
                ..today.count.clone()
            },
            ..today
        };
        assert_eq!(early.title_at(now_ms()), "0:00 · ~$281");
    }

    #[test]
    fn standing_still_the_money_is_marked_as_the_app_marked_it() {
        let still = still_today();
        assert_eq!(still.title_at(now_ms()), "3:12 · $401");
        let estimate = TrayToday {
            count: TrayCount {
                money: "~$401".to_string(),
                ..still_today().count
            },
            ..still_today()
        };
        assert_eq!(
            estimate.detail_at(now_ms()),
            "3h 12m · ~$400.73 · 100% of goal"
        );
        // Without the cents, the app's own words
        let written = TrayToday {
            count: TrayCount {
                money_cents: None,
                time_ms: None,
                ..still_today().count
            },
            ..still_today()
        };
        assert_eq!(written.title_at(now_ms()), "0:00 · $401");
    }

    #[test]
    fn past_midnight_the_title_has_the_sessions_figures_and_the_row_todays() {
        let mut running = snapshot(Some(live(false)), false, vec![]);
        // The new day's: nothing yet
        running.today = Some(TrayToday {
            count: TrayCount {
                money: "$0".to_string(),
                time_ms: Some(0.0),
                money_cents: Some(0.0),
                ..still_today().count
            },
            goal_percent: None,
            ..still_today()
        });
        // And the session's, begun yesterday, still counting
        running.session = Some(growing_today().count);
        assert_eq!(running.status().title, Some("3:12 · ~$406".to_string()));
        assert!(labels(&running.menu().0).contains(&"open_today Today / 0m · $0.00".to_string()));
        // Before the app has sent the new day's figures too
        running.today = None;
        assert_eq!(running.status().title, Some("3:12 · ~$406".to_string()));
    }

    #[test]
    fn the_status_shows_todays_figures_while_a_timer_is_live() {
        let mut running = snapshot(Some(live(false)), false, vec![]);
        running.today = Some(growing_today());
        assert_eq!(
            running.status(),
            TrayStatus {
                tooltip: "Writing — running".to_string(),
                title: Some("3:12 · ~$406".to_string()),
                dimmed: false,
            }
        );
        let mut paused = snapshot(Some(live(true)), true, vec![]);
        paused.today = Some(still_today());
        assert_eq!(
            paused.status(),
            TrayStatus {
                tooltip: "Writing — paused".to_string(),
                title: Some("3:12 · $401".to_string()),
                dimmed: true,
            }
        );
        // No figures yet: just the icon
        assert_eq!(
            snapshot(Some(live(false)), false, vec![]).status().title,
            None
        );
        // Nothing live: just the icon, whatever today came to
        let mut idle = snapshot(None, false, vec![]);
        idle.today = Some(still_today());
        assert_eq!(
            idle.status(),
            TrayStatus {
                tooltip: "TaskMint".to_string(),
                title: None,
                dimmed: false,
            }
        );
    }

    #[test]
    fn figures_that_move_change_the_open_menus_text() {
        let mut running = snapshot(Some(live(false)), false, vec![task("b", false)]);
        running.today = Some(growing_today());
        let shown = running.menu();
        assert_eq!(running.menu().text_changes(&shown), Some(vec![]));

        let mut later = running.clone();
        later.now = now() + chrono::Duration::seconds(48);
        assert_eq!(
            later.menu().text_changes(&shown),
            Some(vec![TrayText {
                id: "open_today".to_string(),
                label: "Today".to_string(),
                detail: Some("3h 12m · ~$407.39 · 100% of goal".to_string()),
            }])
        );

        // A task renamed in the submenu, or the withdrawal's new date
        let mut renamed = running.clone();
        renamed.tasks[0].name = "Editing".to_string();
        renamed.withdrawal = None;
        running.withdrawal = Some(withdrawal());
        let shown = running.menu();
        let mut moved = running.clone();
        moved.withdrawal = Some(TrayLine {
            detail: "Tue, Nov 11, 9:00 AM · $1,100.00".to_string(),
            ..withdrawal()
        });
        moved.tasks[0].name = "Editing".to_string();
        assert_eq!(
            moved.menu().text_changes(&shown),
            Some(vec![
                TrayText {
                    id: "start_task_b".to_string(),
                    label: "Editing".to_string(),
                    detail: None,
                },
                TrayText {
                    id: "open_payouts".to_string(),
                    label: "Next Withdrawal".to_string(),
                    detail: Some("Tue, Nov 11, 9:00 AM · $1,100.00".to_string()),
                }
            ])
        );
        // A row more or less is a new menu
        assert_eq!(renamed.menu().text_changes(&shown), None);
    }

    #[test]
    fn anything_but_text_is_a_new_menu() {
        let running = snapshot(Some(live(false)), false, vec![task("b", false)]);
        let shown = running.menu();
        // Paused: a new header and other items
        assert_eq!(
            snapshot(Some(live(true)), false, vec![task("b", false)])
                .menu()
                .text_changes(&shown),
            None
        );
        // The live task renamed: its header
        let renamed = LiveTimer {
            task_name: "Editing".to_string(),
            ..live(false)
        };
        assert_eq!(
            snapshot(Some(renamed), false, vec![task("b", false)])
                .menu()
                .text_changes(&shown),
            None
        );
        // Made a favorite: its symbol
        assert_eq!(
            snapshot(Some(live(false)), false, vec![favorite("b")])
                .menu()
                .text_changes(&shown),
            None
        );
        // Another task in the submenu
        assert_eq!(
            snapshot(Some(live(false)), false, vec![task("c", false)])
                .menu()
                .text_changes(&shown),
            None
        );
        // A second line where there was none
        let item = |detail: Option<&str>| {
            TrayMenu(vec![TrayItem::Action {
                id: "x".to_string(),
                label: "X".to_string(),
                detail: detail.map(str::to_string),
                symbol: None,
            }])
        };
        assert_eq!(item(Some("now")).text_changes(&item(None)), None);
        // A submenu's own label
        let submenu = |label: &str| {
            TrayMenu(vec![TrayItem::Submenu {
                label: label.to_string(),
                symbol: None,
                items: vec![],
            }])
        };
        assert_eq!(submenu("A").text_changes(&submenu("B")), None);
    }

    #[test]
    fn menu_ids_name_their_actions() {
        let view = |view| TrayAction::Open(MenuCommand::ShowView { view });
        for (id, action) in [
            ("stop_timer", TrayAction::StopTimer),
            ("pause_timer", TrayAction::PauseTimer),
            ("resume_timer", TrayAction::ResumeTimer),
            (
                "idle_discard_resume",
                TrayAction::ResolveIdle("discardResume"),
            ),
            ("idle_keep_resume", TrayAction::ResolveIdle("keepResume")),
            ("choose_task", TrayAction::ChooseTask),
            ("add_task", TrayAction::ChooseTask),
            ("show_app", TrayAction::ShowApp),
            ("open_today", view(MenuView::Home)),
            ("open_week", view(MenuView::Home)),
            ("open_payouts", view(MenuView::Payouts)),
            ("open_settings", TrayAction::Open(MenuCommand::Settings)),
            ("start_task_t1", TrayAction::StartTask("t1".to_string())),
        ] {
            assert_eq!(TrayAction::from_id(id), Some(action), "{}", id);
        }
        assert_eq!(TrayAction::from_id("quit"), None);
    }

    #[test]
    fn the_apps_figures_read_as_it_sends_them() {
        let today: TrayToday = serde_json::from_value(json!({
            "day": "2026-03-02",
            "money": "~$406",
            "time": "3h 12m",
            "countingFromMs": 1_772_455_680_000.5,
            "timeMs": null,
            "earning": { "baseCents": 28073, "perHourCents": 12500, "fromMs": 1_772_463_600_000_i64 },
            "moneyCents": null,
            "goalPercent": 101,
            "week": { "money": "~$1,026", "time": "21h 5m", "goalPercent": null }
        }))
        .unwrap();
        assert_eq!(today.count.earning.unwrap().per_hour_cents, 12_500.0);
        assert_eq!(today.goal_percent, Some(101));
        assert_eq!(today.week.goal_percent, None);
        // An older app's, without the session
        assert_eq!(today.session, None);
        let with_session: TrayToday = serde_json::from_value(json!({
            "day": "2026-03-03",
            "money": "$0",
            "countingFromMs": null,
            "timeMs": 0,
            "earning": null,
            "moneyCents": 0,
            "goalPercent": null,
            "week": { "money": "~$1,026", "time": "21h 5m", "goalPercent": null },
            "session": {
                "day": "2026-03-02",
                "money": "~$406",
                "time": "3h 12m",
                "countingFromMs": 1_772_455_680_000.5,
                "timeMs": null,
                "earning": { "baseCents": 28073, "perHourCents": 12500, "fromMs": 1_772_463_600_000_i64 },
                "moneyCents": null,
                "perHourCents": 12500
            }
        }))
        .unwrap();
        let session = with_session.session.unwrap();
        assert_eq!(session.day, "2026-03-02");
        assert_eq!(session.count.earning.unwrap().base_cents, 28_073.0);
        let line: TrayLine = serde_json::from_value(json!({
            "title": "Withdrawal Open", "detail": "$1,100.00 available"
        }))
        .unwrap();
        assert_eq!(line.title, "Withdrawal Open");
    }

    #[test]
    fn task_names_stay_as_they_are() {
        // The platform escapes what its menus would read as a mnemonic
        let running = LiveTimer {
            task_name: "R&D".to_string(),
            ..live(false)
        };
        let named = Task {
            name: "Q&A".to_string(),
            ..favorite("b")
        };
        let menu = snapshot(Some(running), false, vec![named]).menu();
        assert_eq!(menu.0[0], TrayItem::Header("R&D".to_string()));
        assert_eq!(labels(&switch_items(&menu))[0], "start_task_b Q&A");
    }

    fn workspace_with(sessions: serde_json::Value, tasks: serde_json::Value) -> Workspace {
        let mut workspace = Workspace {
            sessions: serde_json::from_value(sessions).unwrap(),
            ..Workspace::default()
        };
        workspace.records.insert("predefinedTasks".into(), tasks);
        workspace
    }

    fn paused_session() -> serde_json::Value {
        json!([{
            "id": "s1", "taskId": "a", "taskName": "Writing", "isActive": true, "notes": null,
            "timerInstances": [{
                "id": "i1", "sessionId": "s1", "startTime": "2026-03-02T15:00:00Z",
                "endTime": null, "duration": null, "isPaused": true,
                "pausedAt": "2026-03-02T15:30:00Z", "pausedDuration": 0,
                "resumedAt": null, "notes": null
            }]
        }])
    }

    #[test]
    fn a_snapshot_reads_the_live_timer_and_the_listed_tasks() {
        let workspace = workspace_with(
            paused_session(),
            json!([
                { "id": "a", "name": "Writing", "createdAt": "x", "updatedAt": "x" },
                { "id": "b", "name": "Old", "isArchived": true, "createdAt": "x", "updatedAt": "x" }
            ]),
        );
        let now = Utc.with_ymd_and_hms(2026, 3, 2, 16, 0, 0).unwrap();

        let read = TraySnapshot::read(&workspace, Some("i1"), now);
        assert_eq!(read.live.as_ref().unwrap().elapsed_ms, 30 * 60_000);
        assert!(read.idle_paused);
        assert!(!read.is_running());
        assert_eq!(read.tasks.iter().map(|t| &t.id).collect::<Vec<_>>(), ["a"]);

        // Another timer's pause, or none, isn't this one's
        assert!(!TraySnapshot::read(&workspace, Some("other"), now).idle_paused);
        assert!(!TraySnapshot::read(&workspace, None, now).idle_paused);
        assert!(snapshot(Some(live(false)), false, vec![]).is_running());
        assert!(!snapshot(None, false, vec![]).is_running());
    }

    #[test]
    fn a_running_timer_is_never_idle_paused() {
        let mut sessions = paused_session();
        sessions[0]["timerInstances"][0]["isPaused"] = json!(false);
        sessions[0]["timerInstances"][0]["isRunning"] = json!(true);
        let workspace = workspace_with(sessions, json!([]));
        let now = Utc.with_ymd_and_hms(2026, 3, 2, 16, 0, 0).unwrap();
        assert!(!TraySnapshot::read(&workspace, Some("i1"), now).idle_paused);
    }

    #[test]
    fn visible_tasks_filters_archived() {
        let tasks = vec![task("a", false), task("b", true), task("c", false)];
        assert_eq!(
            ids(&visible_tasks(&tasks, &HashMap::new(), 5)),
            vec!["a", "c"]
        );
    }

    #[test]
    fn visible_tasks_truncates_after_filtering() {
        // Archived tasks at the front of the list must not take slots
        let tasks = vec![
            task("x", true),
            task("y", true),
            task("a", false),
            task("b", false),
            task("c", false),
        ];
        assert_eq!(
            ids(&visible_tasks(&tasks, &HashMap::new(), 2)),
            vec!["a", "b"]
        );
    }

    #[test]
    fn visible_tasks_puts_recently_used_first_then_never_used_by_name() {
        let tasks = vec![
            task("d", false),
            task("b", false),
            task("c", false),
            task("a", false),
        ];
        let last_used = HashMap::from([("c".to_string(), at(200)), ("b".to_string(), at(100))]);
        assert_eq!(
            ids(&visible_tasks(&tasks, &last_used, 5)),
            vec!["c", "b", "a", "d"]
        );
    }

    #[test]
    fn visible_tasks_pins_favorites_ahead_of_recent_ones() {
        let tasks = vec![
            task("a", false),
            favorite("b"),
            task("c", false),
            favorite("d"),
        ];
        // a is the most recent overall, but both favorites come first, each
        // group ordered by recency
        let last_used = HashMap::from([
            ("a".to_string(), at(300)),
            ("d".to_string(), at(200)),
            ("b".to_string(), at(100)),
        ]);
        assert_eq!(
            ids(&visible_tasks(&tasks, &last_used, 3)),
            vec!["d", "b", "a"]
        );
    }

    #[test]
    fn last_used_by_task_takes_each_task_latest_timer_start() {
        let session = |id: &str, task_id: &str, starts: &[i64]| {
            let json = json!({
                "id": id,
                "taskId": task_id,
                "taskName": task_id,
                "timerInstances": starts.iter().enumerate().map(|(n, s)| json!({
                    "id": format!("{}-{}", id, n),
                    "sessionId": id,
                    "startTime": at(*s).to_rfc3339(),
                    "endTime": null,
                    "duration": null,
                    "pausedAt": null,
                    "pausedDuration": null,
                    "resumedAt": null,
                    "notes": null
                })).collect::<Vec<_>>(),
                "notes": null
            });
            serde_json::from_value::<TaskSession>(json).unwrap()
        };
        let sessions = vec![
            session("s1", "a", &[50, 10]),
            session("s2", "a", &[30]),
            session("s3", "b", &[20]),
            session("s4", "c", &[]),
        ];

        let last_used = last_used_by_task(&sessions);

        assert_eq!(last_used.get("a"), Some(&at(50)));
        assert_eq!(last_used.get("b"), Some(&at(20)));
        assert_eq!(last_used.get("c"), None);
    }

    #[test]
    fn last_used_by_task_goes_by_each_timers_own_task() {
        let session: TaskSession = serde_json::from_value(json!({
            "id": "s",
            "taskId": "a",
            "taskName": "a",
            "timerInstances": [
                {
                    "id": "own",
                    "sessionId": "s",
                    "startTime": at(10).to_rfc3339(),
                    "endTime": null,
                    "duration": null,
                    "pausedAt": null,
                    "pausedDuration": null,
                    "resumedAt": null,
                    "notes": null
                },
                {
                    "id": "other",
                    "sessionId": "s",
                    "startTime": at(40).to_rfc3339(),
                    "endTime": null,
                    "duration": null,
                    "pausedAt": null,
                    "pausedDuration": null,
                    "resumedAt": null,
                    "notes": null,
                    "task": { "taskId": "b", "taskName": "b" }
                }
            ],
            "notes": null
        }))
        .unwrap();

        let last_used = last_used_by_task(&[session]);

        assert_eq!(last_used.get("a"), Some(&at(10)));
        assert_eq!(last_used.get("b"), Some(&at(40)));
    }
}
