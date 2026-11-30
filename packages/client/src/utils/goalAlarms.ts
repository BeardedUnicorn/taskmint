/**
 * The goals' milestone alarms a phone set this period (today for the daily
 * goal, this week for the weekly one), so the app doesn't announce a
 * milestone again that the system's alarm already did (the goal monitor
 * still records it). Kept per device, in localStorage.
 */

import { currentPeriodStart, GoalPeriod } from './goalPeriods';
import { readLocal, writeLocal } from './localStore';

/** `{ date, at: { tier: atMs } }`: the period's alarms, by tier; `date` is its first day. */
export const GOAL_ALARMS_KEYS: Record<GoalPeriod, string> = {
  day: 'goalMilestoneAlarms',
  week: 'weeklyGoalMilestoneAlarms',
};

/** An alarm this close ahead counts as announced: the app's check can come first. */
export const ALARM_SLACK_MS = 60_000;

interface GoalAlarms {
  date: string;
  at: Record<string, number>;
}

function read(period: GoalPeriod, nowMs: number): Record<string, number> {
  const alarms = readLocal<GoalAlarms | null>(GOAL_ALARMS_KEYS[period], null);
  return alarms?.date === currentPeriodStart(period, nowMs) ? alarms.at : {};
}

/**
 * Notes the alarm set for the period's `tier` (atMs), or that it has none
 * now (null). One that went off already stays noted: it did announce its
 * milestone.
 */
export function noteGoalAlarm(period: GoalPeriod, tier: number, atMs: number | null, nowMs: number): void {
  const at = { ...read(period, nowMs) };
  if (atMs !== null) at[tier] = atMs;
  else if ((at[tier] ?? Number.POSITIVE_INFINITY) > nowMs) delete at[tier];
  writeLocal<GoalAlarms | null>(GOAL_ALARMS_KEYS[period], { date: currentPeriodStart(period, nowMs), at }, null);
}

/** Whether a phone's alarm announced the period's `tier` this period, or is about to. */
export function goalAlarmAnnounced(period: GoalPeriod, tier: number, nowMs: number): boolean {
  const at = read(period, nowMs)[tier];
  return at !== undefined && at <= nowMs + ALARM_SLACK_MS;
}
