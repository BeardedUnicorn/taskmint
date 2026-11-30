/**
 * Goal Achievements Table
 *
 * Displays a goal's results, day by day for the daily goal or week by week
 * for the weekly one, with status, progress, and earnings data. A phone lists
 * the days or weeks as rows instead of a six-column table.
 */

import { ReactElement, useMemo } from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  Chip,
  Typography,
  Box,
  LinearProgress,
  Tooltip,
} from '@mui/material';
import { CheckCircle, Cancel, TrendingUp, TrendingDown, Schedule } from '@mui/icons-material';
import { DailyGoalAchievement } from '../../../types/goal';
import { formatCurrency } from '../../../utils/formatters';
import { isToday, formatLocalDate, formatLocalDateWithDay } from '../../../utils/dateHelpers';
import { HOVER } from '../../../theme/media';
import { PHONE_TABLE } from './tableStyles';
import { StackedList, StackedRow } from './StackedRows';
import { useNarrowLayout } from '../../../hooks/useCompactLayout';
import { formatShortDate, formatWeekdayDate } from '../../../utils/locale';
import { parseDateStringLocal } from '../../../utils/dateHelpers';
import { currentPeriodStart, GOAL_PERIOD_WORDS, GoalPeriod, periodEnd } from '../../../utils/goalPeriods';

export interface GoalAchievementsTableProps {
  achievements: DailyGoalAchievement[];
  /** Whose results: the daily goal's days (the default) or the weekly goal's weeks, each dated its Sunday. */
  period?: GoalPeriod;
}

/** A period's result: today's or this week's, short of the goal, is still in progress. */
type RowKind = 'inProgress' | DailyGoalAchievement['status'];

const KINDS: Record<
  RowKind,
  { label: string; icon: ReactElement; color: 'info' | 'success' | 'error'; filled: boolean; tooltip: string }
> = {
  inProgress: {
    label: 'In Progress',
    icon: <Schedule />,
    color: 'info',
    filled: false,
    tooltip: 'Amount remaining to reach goal',
  },
  hit: { label: 'Hit', icon: <CheckCircle />, color: 'success', filled: false, tooltip: 'Exact goal achievement' },
  exceeded: { label: 'Exceeded', icon: <TrendingUp />, color: 'success', filled: true, tooltip: 'Amount over goal' },
  missed: { label: 'Missed', icon: <Cancel />, color: 'error', filled: false, tooltip: 'Amount short of goal' },
};

/** Whether `date` starts the period that's going on now. */
const isCurrent = (period: GoalPeriod, date: string) =>
  period === 'day' ? isToday(date) : date === currentPeriodStart('week', Date.now());

const kindOf = (achievement: DailyGoalAchievement, period: GoalPeriod): RowKind =>
  achievement.status === 'missed' && isCurrent(period, achievement.date) ? 'inProgress' : achievement.status;

/** The tooltip on a row's difference: an in-progress one says whose goal is still to reach. */
const tooltipOf = (kind: RowKind, period: GoalPeriod) =>
  kind === 'inProgress' ? `${KINDS[kind].tooltip} ${GOAL_PERIOD_WORDS[period].now}` : KINDS[kind].tooltip;

/** "Week of Nov 22" for a week (by its Sunday). */
const weekName = (date: string) => `Week of ${formatShortDate(parseDateStringLocal(date))}`;

/** "Nov 22 – Nov 28" */
const weekSpan = (date: string) =>
  `${formatShortDate(parseDateStringLocal(date))} – ${formatShortDate(parseDateStringLocal(periodEnd('week', date)))}`;

const amountSx = { fontWeight: 600, fontFamily: '"Roboto Mono", monospace' } as const;

function Difference({ achievement, kind }: { achievement: DailyGoalAchievement; kind: RowKind }) {
  const { difference } = achievement;
  if (kind === 'inProgress') {
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Schedule color="info" fontSize="small" />
        <Typography variant="body2" sx={{ ...amountSx, color: 'info.main' }}>
          {formatCurrency(Math.abs(difference))} remaining
        </Typography>
      </Box>
    );
  }
  const isPositive = difference >= 0;
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      {kind === 'exceeded' && <TrendingUp color="success" fontSize="small" />}
      {kind === 'missed' && <TrendingDown color="error" fontSize="small" />}
      <Typography variant="body2" sx={{ ...amountSx, color: isPositive ? 'success.main' : 'error.main' }}>
        {isPositive ? '+' : ''}
        {formatCurrency(Math.abs(difference))}
      </Typography>
    </Box>
  );
}

/** A phone's day or week: what it earned, a bar toward its goal, its status and the difference. */
function PhoneDay({ achievement, period }: { achievement: DailyGoalAchievement; period: GoalPeriod }) {
  const kind = kindOf(achievement, period);
  const look = KINDS[kind];
  return (
    <StackedRow
      title={period === 'day' ? formatWeekdayDate(parseDateStringLocal(achievement.date)) : weekName(achievement.date)}
      figure={formatCurrency(achievement.earnedAmount)}
      details={
        <>
          <LinearProgress
            variant="determinate"
            value={Math.min(100, achievement.percentageAchieved)}
            color={look.color}
            aria-hidden
            sx={{ flexBasis: '100%', height: 6, borderRadius: 3, my: 0.5 }}
          />
          <span>
            {Math.round(achievement.percentageAchieved)}% of {formatCurrency(achievement.goalAmount)}
          </span>
          <Chip
            icon={look.icon}
            label={look.label}
            color={look.color}
            size="small"
            variant={look.filled ? 'filled' : 'outlined'}
          />
          <Difference achievement={achievement} kind={kind} />
        </>
      }
    />
  );
}

export function GoalAchievementsTable({ achievements, period = 'day' }: GoalAchievementsTableProps) {
  const { adjective } = GOAL_PERIOD_WORDS[period];
  // A window too narrow for the table gets the rows a phone does
  const compact = useNarrowLayout();
  // Most recent first
  const sortedAchievements = useMemo(
    () => [...achievements].sort((a, b) => b.date.localeCompare(a.date)),
    [achievements]
  );

  if (sortedAchievements.length === 0) {
    return (
      <Box sx={{ p: 3, textAlign: 'center' }}>
        <Typography variant="body1" color="text.secondary">
          No goal achievements found for the selected date range.
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          Set up a {adjective} earnings goal and start tracking to see your progress here.
        </Typography>
      </Box>
    );
  }

  if (compact) {
    return (
      <StackedList label={period === 'day' ? 'Daily goal' : 'Weekly goal'}>
        {sortedAchievements.map(achievement => (
          <PhoneDay key={achievement.id} achievement={achievement} period={period} />
        ))}
      </StackedList>
    );
  }

  return (
    <TableContainer component={Paper} variant="outlined">
      <Table sx={PHONE_TABLE}>
        <TableHead>
          <TableRow>
            <TableCell>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                Date
              </Typography>
            </TableCell>
            <TableCell align="right">
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                Goal Set
              </Typography>
            </TableCell>
            <TableCell align="right">
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                Earned
              </Typography>
            </TableCell>
            <TableCell>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                Progress
              </Typography>
            </TableCell>
            <TableCell>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                Status
              </Typography>
            </TableCell>
            <TableCell>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                Difference
              </Typography>
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {sortedAchievements.map(achievement => {
            const kind = kindOf(achievement, period);
            const look = KINDS[kind];
            return (
              <TableRow key={achievement.id} hover sx={{ [HOVER]: { '&:hover': { backgroundColor: 'action.hover' } } }}>
                <TableCell>
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 500 }}>
                      {period === 'day' ? formatLocalDate(achievement.date) : weekName(achievement.date)}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {period === 'day' ? formatLocalDateWithDay(achievement.date) : weekSpan(achievement.date)}
                    </Typography>
                  </Box>
                </TableCell>

                <TableCell align="right">
                  <Typography variant="body2" sx={{ fontFamily: '"Roboto Mono", monospace' }}>
                    {formatCurrency(achievement.goalAmount)}
                  </Typography>
                </TableCell>

                <TableCell align="right">
                  <Typography variant="body2" sx={{ fontFamily: '"Roboto Mono", monospace' }}>
                    {formatCurrency(achievement.earnedAmount)}
                  </Typography>
                </TableCell>

                <TableCell>
                  <Tooltip title={`${achievement.percentageAchieved.toFixed(1)}% of goal achieved`}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 120 }}>
                      <LinearProgress
                        variant="determinate"
                        value={Math.min(100, achievement.percentageAchieved)}
                        color={look.color}
                        sx={{ flex: 1, height: 8, borderRadius: 4 }}
                      />
                      <Typography variant="body2" sx={{ minWidth: 40, textAlign: 'right' }}>
                        {Math.round(achievement.percentageAchieved)}%
                      </Typography>
                    </Box>
                  </Tooltip>
                </TableCell>

                <TableCell>
                  <Chip
                    icon={look.icon}
                    label={look.label}
                    color={look.color}
                    size="small"
                    variant={look.filled ? 'filled' : 'outlined'}
                  />
                </TableCell>

                <TableCell>
                  <Tooltip title={tooltipOf(kind, period)}>
                    <Box>
                      <Difference achievement={achievement} kind={kind} />
                    </Box>
                  </Tooltip>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
