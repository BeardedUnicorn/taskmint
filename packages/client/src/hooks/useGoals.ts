/**
 * Goals Hook
 *
 * Manages the earnings goals, daily and weekly, and each one's per-period
 * records, kept in the app records (appdata.json in the desktop app; see
 * useAppRecord). Each goal's state lives in ONE place (GoalProvider) and
 * every consumer reads it through useDailyGoals() or useWeeklyGoals():
 * separate copies used to drift, and the goal monitor writing back its stale
 * copy could revert a target just saved in Settings.
 *
 * Period records keep the target that applied that day or week (a week's
 * record is dated its Sunday); the earned amount is recomputed live from
 * tracked time (utils/goalHistory), so edits and imports correct past
 * periods.
 */

import { createContext, useCallback, useContext, useMemo } from 'react';
import { useAppRecord } from './useAppRecord';
import { STORAGE_KEYS } from '../constants';
import { DailyGoal, DailyGoalAchievement } from '../types/goal';
import type { AppRecordKey } from '../services/appRecords';
import type { GoalPeriod } from '../utils/goalPeriods';

const DEFAULT_GOAL: DailyGoal = {
  targetAmount: 0,
  currency: 'USD',
  isEnabled: false,
  lastNotifiedPercent: 0,
  lastNotificationDate: '',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

/** Each period's records: its goal, and the target each day or week had. */
export const GOAL_RECORD_KEYS: Record<GoalPeriod, { goal: AppRecordKey; achievements: AppRecordKey }> = {
  day: { goal: STORAGE_KEYS.DAILY_GOAL, achievements: STORAGE_KEYS.DAILY_GOAL_ACHIEVEMENTS },
  week: { goal: STORAGE_KEYS.WEEKLY_GOAL, achievements: STORAGE_KEYS.WEEKLY_GOAL_ACHIEVEMENTS },
};

export interface UseGoalsReturn {
  // Current goal state
  currentGoal: DailyGoal | null;
  achievements: DailyGoalAchievement[];

  // Goal management functions
  updateGoal(
    goalData: Partial<Omit<DailyGoal, 'createdAt' | 'updatedAt' | 'lastNotifiedPercent' | 'lastNotificationDate'>>
  ): Promise<void>;

  // Achievement management functions (`date` is the period's first day)
  recordAchievement(achievementData: Omit<DailyGoalAchievement, 'id' | 'recordedAt'>): Promise<DailyGoalAchievement>;

  // Notification state management (`date` is the period's first day)
  updateNotificationState(percent: number, date: string): Promise<void>;
}

/** The single shared daily goal state; provided by GoalProvider. */
export const DailyGoalContext = createContext<UseGoalsReturn | null>(null);
/** The single shared weekly goal state; provided by GoalProvider. */
export const WeeklyGoalContext = createContext<UseGoalsReturn | null>(null);

function useGoalContext(context: typeof DailyGoalContext, name: string): UseGoalsReturn {
  const value = useContext(context);
  if (!value) {
    throw new Error(`${name} must be used within a GoalProvider`);
  }
  return value;
}

/** A period's goal state: the daily goal's or the weekly goal's. */
export function useGoals(period: GoalPeriod): UseGoalsReturn {
  return period === 'day'
    ? useGoalContext(DailyGoalContext, 'useDailyGoals')
    : useGoalContext(WeeklyGoalContext, 'useWeeklyGoals');
}

export function useDailyGoals(): UseGoalsReturn {
  return useGoals('day');
}

export function useWeeklyGoals(): UseGoalsReturn {
  return useGoals('week');
}

/** A period's goal state itself. Use once per period, in GoalProvider. */
export function useGoalsState(period: GoalPeriod): UseGoalsReturn {
  const keys = GOAL_RECORD_KEYS[period];
  const [currentGoal, setCurrentGoal] = useAppRecord<DailyGoal | null>(keys.goal, null);

  const [achievements, setAchievements] = useAppRecord<DailyGoalAchievement[]>(keys.achievements, []);

  const updateGoal = useCallback(
    async (
      goalData: Partial<Omit<DailyGoal, 'createdAt' | 'updatedAt' | 'lastNotifiedPercent' | 'lastNotificationDate'>>
    ): Promise<void> => {
      const now = new Date().toISOString();

      if (currentGoal) {
        // Update existing goal
        const updatedGoal: DailyGoal = {
          ...currentGoal,
          ...goalData,
          updatedAt: now,
        };
        setCurrentGoal(updatedGoal);
      } else {
        // Create new goal
        const newGoal: DailyGoal = {
          ...DEFAULT_GOAL,
          ...goalData,
          createdAt: now,
          updatedAt: now,
        };
        setCurrentGoal(newGoal);
      }
    },
    [currentGoal, setCurrentGoal]
  );

  const recordAchievement = useCallback(
    async (achievementData: Omit<DailyGoalAchievement, 'id' | 'recordedAt'>): Promise<DailyGoalAchievement> => {
      const now = new Date().toISOString();
      const newAchievement: DailyGoalAchievement = {
        ...achievementData,
        id: `achievement_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        recordedAt: now,
      };

      // Check if achievement for this date already exists
      const existingIndex = achievements.findIndex(a => a.date === achievementData.date);

      if (existingIndex >= 0) {
        // Update existing achievement
        const updatedAchievements = [...achievements];
        updatedAchievements[existingIndex] = newAchievement;
        setAchievements(updatedAchievements);
      } else {
        // Add new achievement
        setAchievements([...achievements, newAchievement]);
      }

      return newAchievement;
    },
    [achievements, setAchievements]
  );

  const updateNotificationState = useCallback(
    async (percent: number, date: string): Promise<void> => {
      if (currentGoal) {
        const updatedGoal: DailyGoal = {
          ...currentGoal,
          lastNotifiedPercent: percent,
          lastNotificationDate: date,
          updatedAt: new Date().toISOString(),
        };
        setCurrentGoal(updatedGoal);
      }
    },
    [currentGoal, setCurrentGoal]
  );

  return useMemo(
    () => ({
      currentGoal,
      achievements,
      updateGoal,
      recordAchievement,
      updateNotificationState,
    }),
    [currentGoal, achievements, updateGoal, recordAchievement, updateNotificationState]
  );
}

/** The daily goal state itself. Use once, in GoalProvider. */
export function useDailyGoalsState(): UseGoalsReturn {
  return useGoalsState('day');
}

/** The weekly goal state itself. Use once, in GoalProvider. */
export function useWeeklyGoalsState(): UseGoalsReturn {
  return useGoalsState('week');
}
