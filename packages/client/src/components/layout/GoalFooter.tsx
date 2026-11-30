import { Stack } from '@mui/material';
import { useDailyGoalProgress, useWeeklyGoalProgress } from '../../contexts/GoalProgressContext';
import { GoalProgress } from './GoalProgress';

/**
 * The sidebar's goal footer: today's progress, then this week's, live (see
 * GoalProgressContext). Each hides itself when its goal is off; with both off
 * the footer is empty (and the sidebar drops its padding).
 */
export function GoalFooter({ collapsed }: { collapsed: boolean }) {
  const daily = useDailyGoalProgress();
  const weekly = useWeeklyGoalProgress();
  if (!daily.enabled && !weekly.enabled) return null;
  return (
    <Stack spacing={collapsed ? 1 : 2} sx={{ alignItems: collapsed ? 'center' : 'stretch' }}>
      <GoalProgress progress={daily} period="day" collapsed={collapsed} />
      <GoalProgress progress={weekly} period="week" collapsed={collapsed} />
    </Stack>
  );
}
