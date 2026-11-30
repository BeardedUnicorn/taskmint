/**
 * Goal Progress
 *
 * A period's earnings against its goal (today's against the daily goal, this
 * week's against the weekly one), at the bottom of the sidebar on every page
 * and on Home; live while a timer runs. A bar when the sidebar is expanded, a
 * ring with the percent when it's collapsed. Hidden when that goal isn't set.
 */

import { Box, CircularProgress, LinearProgress, Tooltip, Typography } from '@mui/material';
import { GoalProgressData } from '../../hooks/useGoalProgressMonitor';
import { formatCurrency } from '../../utils/formatters';
import { GOAL_PERIOD_WORDS, GoalPeriod } from '../../utils/goalPeriods';

interface GoalProgressProps {
  progress: GoalProgressData;
  period: GoalPeriod;
  collapsed?: boolean;
}

/** "Today's goal", "This week's goal" */
const GOAL_NAMES: Record<GoalPeriod, string> = { day: "Today's goal", week: "This week's goal" };

export function GoalProgress({ progress, period, collapsed = false }: GoalProgressProps) {
  if (!progress.enabled) return null;

  const percent = Math.max(0, progress.percent);
  // Whole percent, like the label (screen readers announce this value)
  const barValue = Math.min(100, Math.floor(percent));
  const reached = percent >= 100;
  const color = reached ? 'success' : 'primary';
  const summary = `${formatCurrency(progress.earned, progress.currency)} of ${formatCurrency(progress.target, progress.currency)}`;
  const label = `${GOAL_NAMES[period]}: ${summary} (${Math.floor(percent)}%)`;

  if (collapsed) {
    return (
      <Tooltip title={label} placement="right">
        <Box role="img" aria-label={label} sx={{ position: 'relative', display: 'inline-flex', mx: 'auto' }}>
          <CircularProgress
            variant="determinate"
            value={100}
            size={40}
            thickness={4}
            sx={{ color: 'action.hover', position: 'absolute' }}
          />
          <CircularProgress variant="determinate" value={barValue} size={40} thickness={4} color={color} />
          <Box
            sx={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Typography variant="caption" sx={{ fontSize: '0.65rem', fontWeight: 600 }}>
              {Math.floor(percent)}%
            </Typography>
          </Box>
        </Box>
      </Tooltip>
    );
  }

  return (
    <Box aria-label={label} role="group">
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', mb: 0.75 }}>
        <Typography variant="caption" color="text.secondary">
          {GOAL_PERIOD_WORDS[period].Now}
        </Typography>
        <Typography variant="caption" color={reached ? 'success.main' : 'text.secondary'}>
          {Math.floor(percent)}%
        </Typography>
      </Box>
      <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.75 }}>
        {summary}
      </Typography>
      <LinearProgress variant="determinate" value={barValue} color={color} sx={{ height: 6, borderRadius: 3 }} />
    </Box>
  );
}
