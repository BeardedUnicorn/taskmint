import { ReactNode } from 'react';
import { DailyGoalContext, WeeklyGoalContext, useDailyGoalsState, useWeeklyGoalsState } from '../hooks/useGoals';

/**
 * Holds the one copy of each goal's state (daily and weekly) that the goal
 * monitors, Settings and Reports all read (via useDailyGoals and
 * useWeeklyGoals).
 */
export function GoalProvider({ children }: { children: ReactNode }) {
  const dailyGoals = useDailyGoalsState();
  const weeklyGoals = useWeeklyGoalsState();
  return (
    <DailyGoalContext.Provider value={dailyGoals}>
      <WeeklyGoalContext.Provider value={weeklyGoals}>{children}</WeeklyGoalContext.Provider>
    </DailyGoalContext.Provider>
  );
}
