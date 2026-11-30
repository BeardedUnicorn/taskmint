/**
 * Progress toward the goals, today's against the daily goal and this week's
 * against the weekly one, for the sidebar's footer, the Home page and the
 * widgets. The provider is the goal monitors' one home: it runs whatever is
 * on screen (on a phone the sidebar is a menu that's usually closed), and one
 * instance per period means each milestone notifies once. Their live ticks
 * re-render only what reads the progress.
 */

import { Context, createContext, ReactNode, useContext } from 'react';
import { useSessionManagementContext } from './SessionManagementContext';
import { useTaskManagementContext } from './TaskManagementContext';
import { GoalProgressData, useGoalProgressMonitor } from '../hooks/useGoalProgressMonitor';

/** Exported for tests, to provide progress without the monitor behind it. */
export const DailyGoalProgressContext = createContext<GoalProgressData | null>(null);
/** Exported for tests, to provide progress without the monitor behind it. */
export const WeeklyGoalProgressContext = createContext<GoalProgressData | null>(null);

export function GoalProgressProvider({ children }: { children: ReactNode }) {
  const { sessions } = useSessionManagementContext();
  const { tasks } = useTaskManagementContext();
  const daily = useGoalProgressMonitor('day', { sessions, tasks });
  const weekly = useGoalProgressMonitor('week', { sessions, tasks });
  return (
    <DailyGoalProgressContext.Provider value={daily}>
      <WeeklyGoalProgressContext.Provider value={weekly}>{children}</WeeklyGoalProgressContext.Provider>
    </DailyGoalProgressContext.Provider>
  );
}

function useProgress(context: Context<GoalProgressData | null>, name: string): GoalProgressData {
  const progress = useContext(context);
  if (!progress) {
    throw new Error(`${name} must be used within a GoalProgressProvider`);
  }
  return progress;
}

export function useDailyGoalProgress(): GoalProgressData {
  return useProgress(DailyGoalProgressContext, 'useDailyGoalProgress');
}

export function useWeeklyGoalProgress(): GoalProgressData {
  return useProgress(WeeklyGoalProgressContext, 'useWeeklyGoalProgress');
}
