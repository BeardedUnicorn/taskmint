/**
 * A phone's reminders as alarms the system shows with TaskMint closed: the
 * long-run reminder, the end-of-day summary and the goals' milestones (daily
 * and weekly)
 * (utils/phoneReminders). Where the platform sets notifications for later
 * (a phone), they're worked out again whenever the sessions, tasks, goal or
 * settings change, and every minute; an alarm is set, moved or taken back
 * only when it changes. A desktop times these itself while it runs.
 */

import { useEffect, useMemo, useRef } from 'react';
import { DAILY_SUMMARY_ID, LONG_RUN_REMINDER_ID } from '@taskmint/contracts';
import { getBackend } from '../backend';
import type { LaterNotification } from '../backend/types';
import { useNotificationPreferences } from '../notifications/preferences';
import type { Task } from '../types/task';
import { DEFAULT_INACTIVITY_SETTINGS, type TaskSession } from '../types/timer';
import { noteGoalAlarm } from '../utils/goalAlarms';
import {
  dailySummaryAlarm,
  GOAL_ALARM_IDS,
  GOAL_TIERS,
  goalAlarmOf,
  goalMilestoneAlarms,
  longRunAlarm,
} from '../utils/phoneReminders';
import { useDailyGoals, useWeeklyGoals } from './useGoals';
import { useEnhancedTimerSettings } from './useEnhancedTimerSettings';
import { useNowMs } from './useNowMs';

/** How often the alarms are worked out again with nothing else changing (a summary time passing, a new day). */
export const PLAN_INTERVAL_MS = 60_000;

export function usePhoneReminders({
  sessions,
  tasks,
  ready,
}: {
  sessions: TaskSession[];
  tasks: Task[];
  ready: boolean;
}): void {
  const { schedule, cancel } = getBackend().platform.notifications;
  const [preferences] = useNotificationPreferences();
  const { inactivitySettings } = useEnhancedTimerSettings();
  // A phone's long-run switch is its on and off (Settings → Notifications), so
  // no hours is the default
  const longRunHours = inactivitySettings.longRunHours || DEFAULT_INACTIVITY_SETTINGS.longRunHours;
  const { currentGoal } = useDailyGoals();
  const { currentGoal: weeklyGoal } = useWeeklyGoals();
  const phone = Boolean(schedule && cancel);
  const nowMs = useNowMs(phone, PLAN_INTERVAL_MS, sessions);

  // Each alarm by its id (null: none wanted)
  const alarms = useMemo((): Array<[number, LaterNotification | null]> | null => {
    if (!phone || !ready) return null;
    const on = (wanted: boolean) => preferences.desktopEnabled && wanted;
    const none = GOAL_TIERS.map(() => null);
    const daily = on(preferences.goalMilestones)
      ? goalMilestoneAlarms({ period: 'day', sessions, tasks, goal: currentGoal, nowMs })
      : none;
    const weekly = on(preferences.weeklyGoalMilestones)
      ? goalMilestoneAlarms({ period: 'week', sessions, tasks, goal: weeklyGoal, nowMs })
      : none;
    const byId = (first: number, alarms: Array<LaterNotification | null>) =>
      alarms.map((alarm, index): [number, LaterNotification | null] => [first + index, alarm]);
    return [
      [LONG_RUN_REMINDER_ID, on(preferences.longRunReminder) ? longRunAlarm(sessions, longRunHours, nowMs) : null],
      [
        DAILY_SUMMARY_ID,
        on(preferences.dailySummary)
          ? dailySummaryAlarm({
              sessions,
              tasks,
              goal: currentGoal,
              weeklyGoal,
              time: preferences.dailySummaryTime,
              nowMs,
            })
          : null,
      ],
      ...byId(GOAL_ALARM_IDS.day, daily),
      ...byId(GOAL_ALARM_IDS.week, weekly),
    ];
  }, [phone, ready, preferences, longRunHours, currentGoal, weeklyGoal, sessions, tasks, nowMs]);

  // What each alarm was last set to, so an unchanged one isn't set again
  const applied = useRef(new Map<number, string>());
  useEffect(() => {
    if (!alarms || !schedule || !cancel) return;
    for (const [id, alarm] of alarms) {
      const key = JSON.stringify(alarm);
      if (applied.current.get(id) === key) continue;
      applied.current.set(id, key);
      const goal = goalAlarmOf(id);
      const failed = (error: unknown) => console.warn(`Failed to set reminder ${id}:`, error);
      if (alarm) {
        schedule(alarm).then(
          set => goal && noteGoalAlarm(goal.period, goal.tier, set ? alarm.atMs : null, Date.now()),
          failed
        );
      } else {
        if (goal) noteGoalAlarm(goal.period, goal.tier, null, Date.now());
        cancel(id).catch(failed);
      }
    }
  }, [alarms, schedule, cancel]);
}
