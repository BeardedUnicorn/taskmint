/**
 * Goal periods: the daily goal's day and the weekly goal's week, Sunday to
 * Saturday (as the Calendar, Home's "This week" and the widgets have it). A
 * period is named by its first day (YYYY-MM-DD): a day by itself, a week by
 * its Sunday. That's the date its goal record and its pinned target carry.
 * Pure.
 */

import dayjs from 'dayjs';
import { presetRange } from './dateRanges';
import { formatDateString, parseDateStringLocal } from './dateHelpers';

export type GoalPeriod = 'day' | 'week';

export const GOAL_PERIODS: readonly GoalPeriod[] = ['day', 'week'];

/** How each period is said: "daily goal", "today", "This week". */
export const GOAL_PERIOD_WORDS: Record<GoalPeriod, { adjective: string; now: string; Now: string }> = {
  day: { adjective: 'daily', now: 'today', Now: 'Today' },
  week: { adjective: 'weekly', now: 'this week', Now: 'This week' },
};

/** The first day (YYYY-MM-DD) of the period `date` (YYYY-MM-DD) is in. */
export function periodStart(period: GoalPeriod, date: string): string {
  if (period === 'day') return date;
  return presetRange('thisWeek', dayjs(parseDateStringLocal(date))).start!.format('YYYY-MM-DD');
}

/** The last day (YYYY-MM-DD) of the period that starts on `start`. */
export function periodEnd(period: GoalPeriod, start: string): string {
  if (period === 'day') return start;
  return dayjs(parseDateStringLocal(start)).add(6, 'day').format('YYYY-MM-DD');
}

/** The first day of the period the instant `nowMs` is in (local). */
export function currentPeriodStart(period: GoalPeriod, nowMs: number): string {
  return periodStart(period, formatDateString(new Date(nowMs)));
}

/** When the period the instant `nowMs` is in ends: the next local midnight, or the one that starts Sunday. */
export function periodEndMs(period: GoalPeriod, nowMs: number): number {
  const last = periodEnd(period, currentPeriodStart(period, nowMs));
  const end = parseDateStringLocal(last);
  end.setDate(end.getDate() + 1);
  return end.getTime();
}
