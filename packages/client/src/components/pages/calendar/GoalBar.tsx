import { LinearProgress } from '@mui/material';

/**
 * A thin bar toward a goal (a percent, 100 = met), green once it's met. Its
 * day's or week's label says the percent, so the bar is hidden from screen
 * readers.
 */
export function GoalBar({ percent, height }: { percent: number; height: number }) {
  return (
    <LinearProgress
      variant="determinate"
      value={Math.min(100, percent)}
      color={percent >= 100 ? 'success' : 'primary'}
      aria-hidden
      sx={{ height, borderRadius: 2 }}
    />
  );
}
