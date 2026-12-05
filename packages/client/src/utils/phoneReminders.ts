/**
 * A phone's reminders as alarms: the system shows them at their time with
 * TaskMint closed (a desktop times them itself while it runs). Worked out
 * ahead from what's tracked now, assuming a running timer keeps running:
 *
 * - the long-run reminder, when the running timer reaches the hours set;
 * - the end-of-day summary, at its time, with that day's figures then;
 * - the goals' milestones still to come, the daily goal's today and the
 *   weekly goal's this week, when the running timer earns its way to each.
 *
 * Pausing, stopping or any other change works them out again
 * (usePhoneReminders), so an alarm never goes off for a timer that stopped
 * in the app. Pure.
 */

import {
  DAILY_SUMMARY_ID,
  GOAL_MILESTONE_ID,
  LONG_RUN_REMINDER_ID,
  WEEKLY_GOAL_MILESTONE_ID,
} from '@taskmint/contracts';
import type { LaterNotification } from '../backend/types';
import type { DailyGoal } from '../types/goal';
import type { Task } from '../types/task';
import { type TaskSession, TimerState } from '../types/timer';
import { buildDailySummary } from '../hooks/useDailySummary';
import { EXCEEDED_TIER, nextGoalMilestone } from '../hooks/useGoalProgressMonitor';
import { formatDateString } from './dateHelpers';
import { earningsBetween } from './earnings';
import { currentPeriodStart, GOAL_PERIODS, type GoalPeriod, periodEnd, periodEndMs } from './goalPeriods';
import { formatDurationCompact } from './formatters';
import { getInstanceElapsedMs, instanceTaskName } from './timerHelpers';

const HOUR_MS = 3_600_000;

/** A goal's milestones, each with its own alarm (its period's first id + its index). */
export const GOAL_TIERS = [50, 75, 100, EXCEEDED_TIER] as const;

/** Each goal's first alarm id: the daily goal's 4130–4133, the weekly goal's 4134–4137. */
export const GOAL_ALARM_IDS: Record<GoalPeriod, number> = {
  day: GOAL_MILESTONE_ID,
  week: WEEKLY_GOAL_MILESTONE_ID,
};

/** The goal and milestone an alarm id is for, or null for another reminder's. */
export function goalAlarmOf(id: number): { period: GoalPeriod; tier: number } | null {
  for (const period of GOAL_PERIODS) {
    const tier = GOAL_TIERS[id - GOAL_ALARM_IDS[period]];
    if (tier !== undefined) return { period, tier };
  }
  return null;
}

/** "Still working on Writing?" / "Its timer has been running for 4h 0m.", as the desktop's reminder says it. */
function longRunText(task: string, hours: number): { title: string; body: string } {
  return {
    title: `Still working on ${task}?`,
    body: `Its timer has been running for ${formatDurationCompact(hours * HOUR_MS)}.`,
  };
}

/** The long-run reminder: when the running timer reaches `hours` (0: off) of tracked time. */
export function longRunAlarm(sessions: TaskSession[], hours: number, nowMs: number): LaterNotification | null {
  if (hours <= 0) return null;
  for (const session of sessions) {
    const instance = session.timerInstances.find(timer => timer.state === TimerState.running);
    if (!instance) continue;
    const atMs = nowMs - getInstanceElapsedMs(instance, nowMs) + hours * HOUR_MS;
    // Already past it: the reminder was due before (it reminds once a run)
    if (atMs <= nowMs) return null;
    const text = longRunText(instanceTaskName(instance, session), hours);
    return { id: LONG_RUN_REMINDER_ID, atMs, kind: 'longRun', ...text };
  }
  return null;
}

/** Today's end-of-day summary at `time` ("18:00"), with the figures it will have then; none once past or with nothing to say. */
export function dailySummaryAlarm({
  sessions,
  tasks,
  goal,
  weeklyGoal = null,
  time,
  nowMs,
}: {
  sessions: TaskSession[];
  tasks: Task[];
  goal: DailyGoal | null;
  weeklyGoal?: DailyGoal | null;
  time: string;
  nowMs: number;
}): LaterNotification | null {
  const now = new Date(nowMs);
  const [hours, minutes] = time.split(':').map(Number);
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= nowMs) return null;
  const summary = buildDailySummary({
    sessions,
    tasks,
    goal,
    weeklyGoal,
    date: formatDateString(now),
    nowMs: at.getTime(),
  });
  return summary && { id: DAILY_SUMMARY_ID, atMs: at.getTime(), kind: 'dailySummary', ...summaryText(summary) };
}

const summaryText = ({ title, message }: { title: string; message: string }) => ({ title, body: message });

/** The highest tier announced in the period starting `start` (older builds stored 101 for "well past it"). */
function announced(goal: DailyGoal, start: string): number {
  if (goal.lastNotificationDate !== start) return 0;
  return goal.lastNotifiedPercent > 100 ? EXCEEDED_TIER : goal.lastNotifiedPercent;
}

/**
 * The goal's milestones still to come this period (today for the daily goal,
 * this week for the weekly one), one per GOAL_TIERS entry (null: none): when
 * the running timer's earnings reach each, if that's still in the period. A
 * tier already announced, or already reached (the app announces that one),
 * has none.
 */
export function goalMilestoneAlarms({
  period = 'day',
  sessions,
  tasks,
  goal,
  nowMs,
}: {
  period?: GoalPeriod;
  sessions: TaskSession[];
  tasks: Task[];
  goal: DailyGoal | null;
  nowMs: number;
}): Array<LaterNotification | null> {
  const none = GOAL_TIERS.map(() => null);
  if (!goal?.isEnabled || goal.targetAmount <= 0) return none;
  const start = currentPeriodStart(period, nowMs);
  const end = periodEnd(period, start);
  const earned = earningsBetween(sessions, tasks, start, end, nowMs);
  // What an hour more of the running timer adds (nothing without one)
  const perHour = earningsBetween(sessions, tasks, start, end, nowMs + HOUR_MS) - earned;
  if (perHour <= 0) return none;

  const endsAtMs = periodEndMs(period, nowMs);
  const last = announced(goal, start);
  const { targetAmount: target, currency } = goal;
  return GOAL_TIERS.map((tier, index) => {
    const reachedAt = (target * tier) / 100;
    if (tier <= last || earned >= reachedAt) return null;
    const atMs = Math.round(nowMs + ((reachedAt - earned) / perHour) * HOUR_MS);
    if (atMs >= endsAtMs) return null;
    // As the app words it, the tier before announced by then
    const before = Math.max(last, index === 0 ? 0 : GOAL_TIERS[index - 1]);
    const milestone = nextGoalMilestone({ percent: tier, earned: reachedAt, target, currency }, before, period);
    return (
      milestone && {
        id: GOAL_ALARM_IDS[period] + index,
        atMs,
        kind: period === 'day' ? 'goalMilestone' : 'weeklyGoalMilestone',
        title: milestone.title,
        body: milestone.body,
      }
    );
  });
}
