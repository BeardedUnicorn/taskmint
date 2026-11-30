//! Every value a client depends on by its exact spelling: the error messages
//! the frontend matches, event names, record keys, wire enum values, and the
//! capture endpoint the browser extension calls. Renaming one breaks the
//! frontend or the extension without a compile error, so they live here, in
//! one place, with tests pinning them.

// ============================================================================
// ERRORS THE FRONTEND MATCHES
// ============================================================================

/// useSessionManagement's start recovery matches "inactive session" and
/// re-activates the session before retrying.
pub const ERR_START_INACTIVE_SESSION: &str = "Cannot start timer for inactive session";
pub const ERR_RESUME_INACTIVE_SESSION: &str = "Cannot resume timer for inactive session";
/// Matched whole by the start recovery, which then stops the other timer.
pub const ERR_ANOTHER_TIMER_RUNNING: &str = "Another timer instance is already running";
/// The start recovery treats "timer is not running" from its stop as done
/// (the timer stopped between its read and the call).
pub const ERR_STOP_NOT_RUNNING: &str = "Cannot stop timer: timer is not running";
pub const ERR_PAUSE_NOT_RUNNING: &str = "Cannot pause timer: timer is not running";
/// A dismissed save dialog. The desktop shell's files platform
/// (apps/desktop/src/tauriBackend.ts) matches it whole, so a cancelled export
/// stays quiet.
pub const EXPORT_CANCELLED: &str = "Export cancelled by user";
/// A dismissed open dialog; matched whole there too (IMPORT_CANCELLED).
pub const IMPORT_CANCELLED: &str = "Import cancelled by user";
/// Start of the error for an import file that isn't JSON (the parser's
/// message follows); useDataBackup matches "Invalid JSON".
pub const INVALID_JSON_FILE: &str = "Invalid JSON file";

/// A record saved with a `baseRevision` that's no longer its revision: it
/// was changed somewhere else (another tab or device) since the client read
/// it. The client reads it again rather than overwrite that change.
pub const ERR_RECORD_CONFLICT: &str =
    "This was changed on another device. Reload to see the latest.";

/// The parts of those errors the frontend looks for (the cancelled ones it
/// matches whole).
pub const PART_INACTIVE_SESSION: &str = "inactive session";
pub const PART_ANOTHER_TIMER_RUNNING: &str = "Another timer instance is already running";
pub const PART_NOT_RUNNING: &str = "timer is not running";
pub const PART_INVALID_JSON: &str = "Invalid JSON";

// ============================================================================
// SESSIONS
// ============================================================================

/// `source` of sessions synthesized from imported work-log entries
/// (WORKLOG_IMPORT_SOURCE in packages/client/src/types/workLog.ts).
pub const WORKLOG_IMPORT_SOURCE: &str = "worklog-import";
/// `source` of sessions created by "Add time" (MANUAL_SOURCE in
/// packages/client/src/types/timer.ts).
pub const MANUAL_SOURCE: &str = "manual";
/// Most timer instances one session may hold.
pub const MAX_TIMER_INSTANCES_PER_SESSION: usize = 50;

/// What start_task reports (StartTaskOutcome in
/// packages/client/src/types/timer.ts).
pub const START_OUTCOME_STARTED: &str = "started";
pub const START_OUTCOME_RESUMED: &str = "resumed";
pub const START_OUTCOME_ALREADY_RUNNING: &str = "alreadyRunning";

/// The answers to "you were away" that resolve_idle_pause accepts.
pub const IDLE_CHOICE_DISCARD_RESUME: &str = "discardResume";
pub const IDLE_CHOICE_KEEP_RESUME: &str = "keepResume";
pub const IDLE_CHOICE_STAY_PAUSED: &str = "stayPaused";

// ============================================================================
// RECORDS
// ============================================================================

/// The record holding the task list. Hosts read the tasks from it (the tray,
/// hourly rates, and names that follow a rename).
pub const TASKS_RECORD_KEY: &str = "predefinedTasks";

/// The ids of the alarms a phone sets for its reminders (the app sets them;
/// setting one again replaces it). A tap on an Android notification reports
/// only its id, which is how the shell knows which page it's about.
pub const WITHDRAWAL_REMINDER_ID: i32 = 4100;
/// How many withdrawals can be scheduled at once: one alarm each, from
/// WITHDRAWAL_REMINDER_ID on (4100 to 4109).
pub const WITHDRAWAL_REMINDER_SLOTS: i32 = 10;
/// The phone's persistent notification about the next scheduled withdrawal
/// (Settings → Notifications): one at a time, so one id.
pub const WITHDRAWAL_NOTICE_ID: i32 = 4140;
pub const LONG_RUN_REMINDER_ID: i32 = 4110;
pub const DAILY_SUMMARY_ID: i32 = 4120;
/// The daily goal's milestones: this id for 50%, then the next three for
/// 75%, 100% and well past it.
pub const GOAL_MILESTONE_ID: i32 = 4130;
/// The weekly goal's milestones, after the daily goal's four: this id for
/// 50%, then the next three for 75%, 100% and well past it (4134 to 4137).
pub const WEEKLY_GOAL_MILESTONE_ID: i32 = 4134;

/// What a launcher shortcut or a home-screen widget's button asks the app to
/// do (Android opens the app with it; MainActivity keeps it for the page,
/// which sends launch_action).
pub mod launch {
    pub const START_WORK: &str = "start-work";
    pub const ADD_TIME: &str = "add-time";
    pub const HOME: &str = "home";
    pub const PAYOUTS: &str = "payouts";
    /// The Calendar widget's list and header.
    pub const CALENDAR: &str = "calendar";
    /// The This week chart.
    pub const HISTORY: &str = "history";
    pub const PAUSE: &str = "pause";
    pub const RESUME: &str = "resume";
    /// Starts the task whose id follows (a favourite task's shortcut).
    pub const START_TASK: &str = "start-task:";
}

/// The release feed a phone checks for updates (a desktop's updater has it
/// in tauri.production.conf.json; the Android build doesn't use that file).
pub const UPDATE_FEED_URL: &str =
    "https://github.com/BeardedUnicorn/taskmint/releases/latest/download/latest.json";

/// The cloud documents' schema (sync). A device skips documents from a newer
/// one, so a field added to a synced entity raises it: an older TaskMint
/// would drop the field, then write the entity back without it.
pub const SYNC_SCHEMA: u32 = 1;

/// The frontend's records (its STORAGE_KEYS names; APP_RECORD_KEYS in
/// packages/client/src/services/appRecords.ts). `accountSettings` holds the
/// settings that change the numbers (funds-release days, the withdrawal
/// interval), so every device computes the same dates. `scheduledWithdrawal`
/// is the list of withdrawals the user asked to be reminded about, so every
/// device (the phone's alarms too) reminds them. `weeklyGoal` and
/// `weeklyGoalAchievements` are the weekly goal and each week's target, kept
/// apart from the daily goal's records (an older device skips them whole).
pub const APP_RECORD_KEYS: [&str; 10] = [
    TASKS_RECORD_KEY,
    "taskNotes",
    "noteTemplates",
    "dailyGoal",
    "dailyGoalAchievements",
    "withdrawals",
    "accountSettings",
    "scheduledWithdrawal",
    "weeklyGoal",
    "weeklyGoalAchievements",
];

// ============================================================================
// THE SERVER'S API
// ============================================================================

/// The IANA time zone a web client is in (`Intl` reads it). The server dates
/// that request's sessions in it, falling back to the account's zone.
pub const TIME_ZONE_HEADER: &str = "X-TaskMint-TZ";

// ============================================================================
// BROWSER CAPTURE
// ============================================================================

/// The desktop app's localhost capture server.
pub const CAPTURE_SERVER_PORT: u16 = 43117;
/// Where the extension POSTs a captured payload.
pub const CAPTURE_PATH: &str = "/api/work-log-payload";
/// The extension's "is TaskMint running" probe.
pub const HEALTH_PATH: &str = "/api/health";
/// Header every capture POST must carry. A web page can't add it without a
/// preflight, which only the extension's origin passes.
pub const CAPTURE_HEADER: &str = "X-TaskMint-Capture";
/// The TaskMint capture extension. Its ID is fixed by the public `key` in
/// apps/extension/manifest.json; any other extension is refused.
pub const CAPTURE_EXTENSION_ORIGIN: &str = "chrome-extension://akokpjpnondkhammgcndnffildbbapga";
/// The error for a capture whose payload isn't a work-log list. The capture
/// endpoints answer it with a 400 rather than a 500.
pub const ERR_UNEXPECTED_PAYLOAD_SHAPE: &str = "unexpected payload shape";
/// Largest capture payload accepted.
pub const MAX_CAPTURE_BODY_BYTES: usize = 8 * 1024 * 1024;
/// Deep-link payloads ride in a URL, bounded by Windows' ~32K command-line
/// limit; the extension enforces the same ceiling before firing the link.
pub const MAX_ENCODED_LINK_BYTES: usize = 64 * 1024;

/// taskmint://import-worklogs?v=1&d=<base64url(gzip(json))>
pub const DEEP_LINK_SCHEME: &str = "taskmint";
pub const DEEP_LINK_IMPORT_WORKLOGS: &str = "import-worklogs";
pub const DEEP_LINK_PAYLOAD_PARAM: &str = "d";
/// taskmint://capture-pending: launch or focus only; the extension delivers
/// the payload over localhost once the app is up.
pub const DEEP_LINK_CAPTURE_PENDING: &str = "capture-pending";
/// taskmint://open: launch or focus only. The page the browser shows after
/// Google sign-in opens it, so the browser hands the user back to the app.
pub const DEEP_LINK_OPEN: &str = "open";

// ============================================================================
// TASKMINT'S PAGES
// ============================================================================

/// TaskMint's public repository: About's link, and the start of the others.
pub const REPOSITORY_URL: &str = "https://github.com/BeardedUnicorn/taskmint";
/// Help: the README.
pub const HELP_URL: &str = "https://github.com/BeardedUnicorn/taskmint#readme";
/// Report a problem: a new issue.
pub const ISSUES_URL: &str = "https://github.com/BeardedUnicorn/taskmint/issues/new";
/// Every release, with its notes and downloads.
pub const RELEASES_URL: &str = "https://github.com/BeardedUnicorn/taskmint/releases";

// ============================================================================
// EVENTS
// ============================================================================

/// Events the backend sends the frontend, mirrored in
/// packages/client/src/constants/events.ts (a frontend test reads this module
/// and checks the two lists agree).
pub mod events {
    pub const TIMER_INSTANCE_STARTED: &str = "timer-instance-started";
    pub const TIMER_INSTANCE_STOPPED: &str = "timer-instance-stopped";
    pub const TIMER_INSTANCE_PAUSED: &str = "timer-instance-paused";
    pub const TIMER_INSTANCE_RESUMED: &str = "timer-instance-resumed";
    pub const TIMER_INSTANCE_DELETED: &str = "timer-instance-deleted";
    /// Sessions changed outside a timer action (a task rename, a moved timer, a
    /// restore); the frontend reloads its sessions.
    pub const SESSIONS_CHANGED: &str = "sessions-changed";
    /// The work-log ledger changed (an import or a restore):
    /// `{ groupsApplied }`, the days whose sessions it rewrote.
    pub const WORK_LOGS_IMPORTED: &str = "work-logs-imported";
    pub const WORK_LOG_PAYLOAD_CAPTURED: &str = "work-log-payload-captured";
    /// A record was saved: `{ key, revision }`. Other tabs and devices read
    /// it again.
    pub const APP_RECORDS_CHANGED: &str = "app-records-changed";
    /// Events may have been missed, or the data changed under the client
    /// (a sync brought in other devices' changes): it reads everything again.
    pub const RESYNC: &str = "resync";
    pub const IDLE_RETURNED: &str = "idle-returned";
    pub const IDLE_RESOLVED: &str = "idle-resolved";
    pub const SHOW_START_TASK_DIALOG: &str = "show-start-task-dialog";
    /// A notification the backend showed itself (long-run, idle pause), for the
    /// frontend's notification history.
    pub const NOTIFICATION_POSTED: &str = "notification-posted";
    /// The desktop app's update download moved on, or finished and is being
    /// installed: `{ downloaded, total, installing }`.
    pub const UPDATE_PROGRESS: &str = "update-progress";
    /// Data that syncs changed on this device (in the app, the tray or the
    /// idle monitor): cloud sync sends what's new.
    pub const SYNC_PENDING: &str = "sync-pending";
    /// A menu bar item for the app (a page, a dialog): its `MenuCommand`.
    pub const MENU_COMMAND: &str = "menu-command";
    /// The user tapped a notification about a page: the app takes what it
    /// opens (the shell's take_opened_notification).
    pub const NOTIFICATION_OPENED: &str = "notification-opened";
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The frontend matches these messages (useSessionManagement's start
    /// recovery, the desktop shell's quiet cancel, useDataBackup's invalid
    /// file); changing one breaks it silently.
    #[test]
    fn frontend_matched_error_strings_stay_verbatim() {
        assert_eq!(
            [
                ERR_START_INACTIVE_SESSION,
                ERR_RESUME_INACTIVE_SESSION,
                ERR_ANOTHER_TIMER_RUNNING,
                ERR_STOP_NOT_RUNNING,
                ERR_PAUSE_NOT_RUNNING,
                EXPORT_CANCELLED,
                IMPORT_CANCELLED,
                INVALID_JSON_FILE,
                ERR_RECORD_CONFLICT,
            ],
            [
                "Cannot start timer for inactive session",
                "Cannot resume timer for inactive session",
                "Another timer instance is already running",
                "Cannot stop timer: timer is not running",
                "Cannot pause timer: timer is not running",
                "Export cancelled by user",
                "Import cancelled by user",
                "Invalid JSON file",
                "This was changed on another device. Reload to see the latest.",
            ]
        );
    }

    #[test]
    fn each_matched_part_is_in_the_errors_it_recovers_from() {
        assert!(ERR_START_INACTIVE_SESSION.contains(PART_INACTIVE_SESSION));
        assert!(ERR_RESUME_INACTIVE_SESSION.contains(PART_INACTIVE_SESSION));
        assert!(ERR_ANOTHER_TIMER_RUNNING.contains(PART_ANOTHER_TIMER_RUNNING));
        assert!(ERR_STOP_NOT_RUNNING.contains(PART_NOT_RUNNING));
        assert!(ERR_PAUSE_NOT_RUNNING.contains(PART_NOT_RUNNING));
        assert!(INVALID_JSON_FILE.contains(PART_INVALID_JSON));
    }

    #[test]
    fn wire_values_keep_their_spelling() {
        assert_eq!(WORKLOG_IMPORT_SOURCE, "worklog-import");
        assert_eq!(MANUAL_SOURCE, "manual");
        assert_eq!(MAX_TIMER_INSTANCES_PER_SESSION, 50);
        assert_eq!(
            [
                START_OUTCOME_STARTED,
                START_OUTCOME_RESUMED,
                START_OUTCOME_ALREADY_RUNNING
            ],
            ["started", "resumed", "alreadyRunning"]
        );
        assert_eq!(
            [
                IDLE_CHOICE_DISCARD_RESUME,
                IDLE_CHOICE_KEEP_RESUME,
                IDLE_CHOICE_STAY_PAUSED
            ],
            ["discardResume", "keepResume", "stayPaused"]
        );
        assert_eq!(CAPTURE_SERVER_PORT, 43117);
        assert_eq!(CAPTURE_PATH, "/api/work-log-payload");
        assert_eq!(CAPTURE_HEADER, "X-TaskMint-Capture");
        assert_eq!(ERR_UNEXPECTED_PAYLOAD_SHAPE, "unexpected payload shape");
        assert_eq!(TASKS_RECORD_KEY, "predefinedTasks");
        assert_eq!(
            [
                WITHDRAWAL_REMINDER_ID,
                LONG_RUN_REMINDER_ID,
                DAILY_SUMMARY_ID,
                GOAL_MILESTONE_ID,
                WEEKLY_GOAL_MILESTONE_ID
            ],
            [4100, 4110, 4120, 4130, 4134]
        );
        // The withdrawal alarms stop before the long-run one
        assert_eq!(WITHDRAWAL_REMINDER_SLOTS, 10);
        const { assert!(WITHDRAWAL_REMINDER_ID + WITHDRAWAL_REMINDER_SLOTS <= LONG_RUN_REMINDER_ID) };
        // The weekly goal's four after the daily goal's four, then the notice
        assert_eq!(WITHDRAWAL_NOTICE_ID, 4140);
        const { assert!(GOAL_MILESTONE_ID + 4 <= WEEKLY_GOAL_MILESTONE_ID) };
        const { assert!(WEEKLY_GOAL_MILESTONE_ID + 4 <= WITHDRAWAL_NOTICE_ID) };
        assert_eq!(
            [
                launch::START_WORK,
                launch::ADD_TIME,
                launch::HOME,
                launch::PAYOUTS,
                launch::CALENDAR,
                launch::HISTORY,
                launch::PAUSE,
                launch::RESUME,
                launch::START_TASK
            ],
            [
                "start-work",
                "add-time",
                "home",
                "payouts",
                "calendar",
                "history",
                "pause",
                "resume",
                "start-task:"
            ]
        );
        assert_eq!(
            APP_RECORD_KEYS,
            [
                "predefinedTasks",
                "taskNotes",
                "noteTemplates",
                "dailyGoal",
                "dailyGoalAchievements",
                "withdrawals",
                "accountSettings",
                "scheduledWithdrawal",
                "weeklyGoal",
                "weeklyGoalAchievements"
            ]
        );
        assert_eq!(DEEP_LINK_SCHEME, "taskmint");
        assert_eq!(DEEP_LINK_OPEN, "open");
        assert_eq!(TIME_ZONE_HEADER, "X-TaskMint-TZ");
        assert_eq!(events::APP_RECORDS_CHANGED, "app-records-changed");
        assert_eq!(events::RESYNC, "resync");
    }

    #[test]
    fn taskmints_pages_are_on_its_repository() {
        for url in [HELP_URL, ISSUES_URL, RELEASES_URL] {
            assert!(url.starts_with(REPOSITORY_URL), "{}", url);
        }
        assert!(REPOSITORY_URL.starts_with("https://"));
    }
}
