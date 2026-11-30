/**
 * Goal Progress Monitor Hook
 *
 * A goal's progress over its period (today for the daily goal, this week
 * from Sunday for the weekly one), live: computed from the sessions
 * (including a running timer) with the shared earnings rules, ticking while a
 * timer runs (and once a minute otherwise, so the day and week turn over).
 * Sends the 50% / 75% / 100% / exceeded notifications as they're crossed
 * (reminders: they reach the OS even while TaskMint is in front), and saves
 * the period's target so it keeps it if the goal changes later. Used once per
 * period, in GoalProgressProvider, which shares the progress it returns.
 *
 * A phone also sets each milestone a running timer is heading for as an
 * alarm (usePhoneReminders); one its alarm announced is only recorded here.
 */

import { useEffect, useMemo, useRef } from 'react';
import { useGoals } from './useGoals';
import { TaskSession } from '../types/timer';
import { hasRunningTimer } from '../utils/timerHelpers';
import { useNowMs } from './useNowMs';
import { Task } from '../types/task';
import { earningsBetween } from '../utils/earnings';
import { useNotification } from '../contexts/NotificationContext';
import { formatCurrency } from '../utils/formatters';
import { goalAlarmAnnounced } from '../utils/goalAlarms';
import { currentPeriodStart, GOAL_PERIOD_WORDS, GoalPeriod, periodEnd } from '../utils/goalPeriods';

/** How often the period's total refreshes while a timer runs. */
const LIVE_TICK_MS = 10_000;
/** How often the period is checked with none running, so it turns over soon after midnight. */
const IDLE_TICK_MS = 60_000;

export interface UseGoalProgressMonitorProps {
  sessions: TaskSession[];
  tasks: Task[];
}

export interface GoalProgressData {
  /** A goal is enabled with a target above zero. */
  enabled: boolean;
  earned: number;
  target: number;
  percent: number;
  currency: string;
}

/** Stored tier once the goal is beaten by a wide margin (older builds stored 101). */
export const EXCEEDED_TIER = 125;

export interface GoalMilestone {
  tier: number;
  title: string;
  body: string;
}

/** Each milestone's title: the daily goal's as they always were, the weekly goal's saying so. */
const MILESTONE_TITLES: Record<GoalPeriod, { half: string; most: string; reached: string; crushed: string }> = {
  day: {
    half: 'Halfway to your goal!',
    most: "You're 75% there!",
    reached: 'Goal Achieved!',
    crushed: 'Goal CRUSHED!',
  },
  week: {
    half: 'Halfway to your weekly goal!',
    most: "You're 75% there this week!",
    reached: 'Weekly Goal Achieved!',
    crushed: 'Weekly Goal CRUSHED!',
  },
};

/**
 * The milestone to announce now, if any: the highest tier reached that is
 * above the last one announced this period. Jumping straight past several
 * tiers sends only the highest (and reaching 100% and 125% at once sends only
 * "achieved", so "crushed" doesn't follow a second later).
 */
export function nextGoalMilestone(
  progress: Pick<GoalProgressData, 'percent' | 'earned' | 'target' | 'currency'>,
  lastNotifiedPercent: number,
  period: GoalPeriod = 'day'
): GoalMilestone | null {
  const last = lastNotifiedPercent > 100 ? EXCEEDED_TIER : lastNotifiedPercent;
  const { percent, earned, target, currency } = progress;
  const money = (amount: number) => formatCurrency(amount, currency);
  const titles = MILESTONE_TITLES[period];
  const { adjective, now } = GOAL_PERIOD_WORDS[period];

  if (percent >= 100 && last < 100) {
    return {
      tier: percent >= EXCEEDED_TIER ? EXCEEDED_TIER : 100,
      title: titles.reached,
      body: `Fantastic job! You've reached your ${adjective} target of ${money(target)}!`,
    };
  }
  if (percent >= EXCEEDED_TIER && last < EXCEEDED_TIER) {
    return {
      tier: EXCEEDED_TIER,
      title: titles.crushed,
      body: `Amazing! You've exceeded your ${adjective} target by ${money(earned - target)}. You're on fire ${now}!`,
    };
  }
  if (percent >= 75 && percent < 100 && last < 75) {
    return {
      tier: 75,
      title: titles.most,
      body: `You've earned ${money(earned)} of your ${money(target)} ${adjective} target. Almost at your goal!`,
    };
  }
  if (percent >= 50 && percent < 75 && last < 50) {
    return {
      tier: 50,
      title: titles.half,
      body: `You've earned ${money(earned)} of your ${money(target)} ${adjective} target. Keep up the great work!`,
    };
  }
  return null;
}

export function useGoalProgressMonitor(
  period: GoalPeriod,
  { sessions, tasks }: UseGoalProgressMonitorProps
): GoalProgressData {
  const { currentGoal, achievements, updateNotificationState, recordAchievement } = useGoals(period);
  const { notify } = useNotification();

  // The period's total only moves while a timer runs; otherwise it changes
  // with the sessions themselves (stops, edits, Add time, imports) and with
  // the clock: left open overnight, today becomes yesterday (and on Sunday
  // this week last week) with nothing changing.
  const nowMs = useNowMs(true, hasRunningTimer(sessions) ? LIVE_TICK_MS : IDLE_TICK_MS, sessions);

  // The period's first day: today, or this week's Sunday
  const start = currentPeriodStart(period, nowMs);

  const progress = useMemo((): GoalProgressData => {
    const earned = earningsBetween(sessions, tasks, start, periodEnd(period, start), nowMs);
    const enabled = currentGoal?.isEnabled === true && currentGoal.targetAmount > 0;
    const target = enabled ? currentGoal!.targetAmount : 0;
    return {
      enabled,
      earned,
      target,
      percent: enabled ? (earned / target) * 100 : 0,
      currency: currentGoal?.currency ?? 'USD',
    };
  }, [sessions, tasks, period, start, nowMs, currentGoal]);

  // Milestone notifications, as each one is crossed. The tier being sent is
  // remembered synchronously, so a re-run while it's still being saved (the
  // live tick, a session change) can't send it twice.
  const sendingRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentGoal || !progress.enabled) return;

    // New period: start over (no notification on this first check)
    if (currentGoal.lastNotificationDate !== start) {
      void updateNotificationState(0, start);
      return;
    }

    const milestone = nextGoalMilestone(progress, currentGoal.lastNotifiedPercent, period);
    if (!milestone) return;
    const key = `${start}:${milestone.tier}`;
    if (sendingRef.current === key) return;
    sendingRef.current = key;

    if (!goalAlarmAnnounced(period, milestone.tier, nowMs)) {
      notify({
        category: period === 'day' ? 'goal' : 'weeklyGoal',
        severity: 'success',
        title: milestone.title,
        message: milestone.body,
      });
    }
    // The record's own save reports a failure (useAppRecord)
    void updateNotificationState(milestone.tier, start);
  }, [progress, currentGoal, period, start, nowMs, updateNotificationState, notify]);

  // Save the period's target (again if it changes during it), so later goal
  // changes don't rewrite what this day or week was measured against.
  useEffect(() => {
    if (!progress.enabled) return;
    const saved = achievements.find(record => record.date === start);
    if (saved && saved.goalAmount === progress.target) return;
    const percentageAchieved = progress.percent;
    void recordAchievement({
      date: start,
      goalAmount: progress.target,
      earnedAmount: Math.round(progress.earned * 100) / 100,
      currency: progress.currency,
      percentageAchieved,
      status: percentageAchieved > 100 ? 'exceeded' : percentageAchieved >= 100 ? 'hit' : 'missed',
      difference: progress.earned - progress.target,
    });
    // Keyed on the target and period only: the saved earned amount is
    // informational (Reports recomputes it), so it isn't re-saved every tick.
  }, [progress.enabled, progress.target, start, achievements, recordAchievement]);

  return progress;
}
