//! Which OS notifications the user allows. Hosts show them; this decides.

use serde::{Deserialize, Serialize};

/// What a notification is about (camelCase, as the frontend sends it).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum NotificationKind {
    General,
    GoalMilestone,
    LongRun,
    IdlePause,
    WorkLogCapture,
    BackupFailure,
    BackupSuccess,
    DailySummary,
    Error,
    /// A withdrawal the user scheduled is ready. They asked for each one, so
    /// it has no switch of its own.
    WithdrawalReady,
    /// Settings' "Send test notification": always shown.
    Test,
    /// The weekly goal's milestones (after Test, so every other kind keeps
    /// its place: hosts number notifications by it).
    WeeklyGoalMilestone,
}

/// The user's choices (camelCase; missing fields keep their defaults, unknown
/// ones such as the summary time are ignored). Until the app sends them, the
/// defaults keep reminders working.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationPrefs {
    pub desktop_enabled: bool,
    pub sound: bool,
    pub goal_milestones: bool,
    pub weekly_goal_milestones: bool,
    pub long_run_reminder: bool,
    pub idle_pause: bool,
    pub work_log_capture: bool,
    pub backup_failure: bool,
    pub backup_success: bool,
    pub daily_summary: bool,
    pub errors_while_away: bool,
}

impl Default for NotificationPrefs {
    fn default() -> Self {
        Self {
            desktop_enabled: true,
            sound: false,
            goal_milestones: true,
            weekly_goal_milestones: true,
            long_run_reminder: true,
            idle_pause: true,
            work_log_capture: true,
            backup_failure: true,
            backup_success: false,
            daily_summary: true,
            errors_while_away: true,
        }
    }
}

impl NotificationPrefs {
    /// Whether a notification of `kind` may be shown.
    pub fn allows(&self, kind: NotificationKind) -> bool {
        if kind == NotificationKind::Test {
            return true;
        }
        if !self.desktop_enabled {
            return false;
        }
        match kind {
            NotificationKind::General
            | NotificationKind::WithdrawalReady
            | NotificationKind::Test => true,
            NotificationKind::GoalMilestone => self.goal_milestones,
            NotificationKind::WeeklyGoalMilestone => self.weekly_goal_milestones,
            NotificationKind::LongRun => self.long_run_reminder,
            NotificationKind::IdlePause => self.idle_pause,
            NotificationKind::WorkLogCapture => self.work_log_capture,
            NotificationKind::BackupFailure => self.backup_failure,
            NotificationKind::BackupSuccess => self.backup_success,
            NotificationKind::DailySummary => self.daily_summary,
            NotificationKind::Error => self.errors_while_away,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_keep_reminders_and_failures_but_not_backup_successes() {
        let prefs = NotificationPrefs::default();
        assert!(prefs.allows(NotificationKind::LongRun));
        assert!(prefs.allows(NotificationKind::IdlePause));
        assert!(prefs.allows(NotificationKind::BackupFailure));
        assert!(!prefs.allows(NotificationKind::BackupSuccess));
        assert!(!prefs.sound);
    }

    #[test]
    fn each_category_follows_its_own_switch() {
        let prefs = NotificationPrefs {
            long_run_reminder: false,
            ..NotificationPrefs::default()
        };
        assert!(!prefs.allows(NotificationKind::LongRun));
        assert!(prefs.allows(NotificationKind::IdlePause));
    }

    #[test]
    fn the_daily_and_weekly_goals_have_their_own_switches() {
        let no_weekly = NotificationPrefs {
            weekly_goal_milestones: false,
            ..NotificationPrefs::default()
        };
        assert!(!no_weekly.allows(NotificationKind::WeeklyGoalMilestone));
        assert!(no_weekly.allows(NotificationKind::GoalMilestone));
        let no_daily = NotificationPrefs {
            goal_milestones: false,
            ..NotificationPrefs::default()
        };
        assert!(!no_daily.allows(NotificationKind::GoalMilestone));
        assert!(no_daily.allows(NotificationKind::WeeklyGoalMilestone));
    }

    #[test]
    fn the_master_switch_silences_everything_but_the_test() {
        let prefs = NotificationPrefs {
            desktop_enabled: false,
            ..NotificationPrefs::default()
        };
        assert!(!prefs.allows(NotificationKind::GoalMilestone));
        assert!(!prefs.allows(NotificationKind::General));
        assert!(prefs.allows(NotificationKind::Test));
    }

    #[test]
    fn a_partial_payload_keeps_the_other_defaults() {
        let prefs: NotificationPrefs =
            serde_json::from_str(r#"{"sound": true, "dailySummaryTime": "18:30"}"#).unwrap();
        assert!(prefs.sound);
        assert!(prefs.desktop_enabled);
        assert!(!prefs.backup_success);
        // An app from before the weekly goal doesn't send its switch
        assert!(prefs.weekly_goal_milestones);
    }

    #[test]
    fn kinds_use_the_frontends_names() {
        let kind: NotificationKind = serde_json::from_str(r#""workLogCapture""#).unwrap();
        assert_eq!(kind, NotificationKind::WorkLogCapture);
        assert_eq!(
            serde_json::to_string(&NotificationKind::IdlePause).unwrap(),
            r#""idlePause""#
        );
        assert_eq!(
            serde_json::to_string(&NotificationKind::WeeklyGoalMilestone).unwrap(),
            r#""weeklyGoalMilestone""#
        );
    }

    #[test]
    fn every_kind_is_allowed_while_its_switch_is_on() {
        let prefs = NotificationPrefs {
            backup_success: true,
            ..NotificationPrefs::default()
        };
        for kind in [
            NotificationKind::General,
            NotificationKind::GoalMilestone,
            NotificationKind::LongRun,
            NotificationKind::IdlePause,
            NotificationKind::WorkLogCapture,
            NotificationKind::BackupFailure,
            NotificationKind::BackupSuccess,
            NotificationKind::DailySummary,
            NotificationKind::Error,
            NotificationKind::WithdrawalReady,
            NotificationKind::Test,
            NotificationKind::WeeklyGoalMilestone,
        ] {
            assert!(prefs.allows(kind), "{:?}", kind);
        }
    }
}
