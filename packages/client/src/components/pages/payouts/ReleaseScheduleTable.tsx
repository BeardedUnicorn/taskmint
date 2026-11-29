/**
 * Payouts' upcoming releases: when imported and estimated money becomes
 * available. Choosing a release schedules a withdrawal for it
 * (ScheduleWithdrawalDialog), and several can be, each at least the wait
 * between withdrawals after the one before it. A release in a wait (after
 * the last withdrawal, or after a scheduled one) is held: it has a lock, and
 * a line after it marks where the next withdrawal opens. A phone lists the
 * releases as rows instead of a table: tap one to schedule.
 */

import { Fragment, ReactNode, useState } from 'react';
import {
  Box,
  Divider,
  IconButton,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { AlarmAdd as AlarmAddIcon, AlarmOn as AlarmOnIcon, LockClock as LockClockIcon } from '@mui/icons-material';
import { usePayoutData } from '../../../hooks/usePayoutData';
import { ReleaseScheduleRow, centsToDollars } from '../../../utils/payoutCalculator';
import { formatCurrency } from '../../../utils/formatters';
import { formatWeekdayDate, formatWeekdayDateTime } from '../../../utils/locale';
import {
  DAY_MS,
  WithdrawalOpening,
  endOfReleaseMinute,
  releaseSlot,
  withdrawalOpenings,
} from '../../../utils/withdrawals';
import { MONO } from './payoutStyles';
import { PHONE } from '../../../theme/media';
import { PHONE_TABLE } from '../../ui/tables/tableStyles';
import { VISUALLY_HIDDEN } from '../../ui/visuallyHidden';
import { ScheduleWithdrawalDialog } from './withdrawals/ScheduleWithdrawalDialog';
import { StackedList, StackedRow } from '../../ui/tables/StackedRows';
import { useNarrowLayout } from '../../../hooks/useCompactLayout';

const COLUMNS = 5;
/** Room for the lock when any release is held, so every row's date lines up. */
const LOCK_WIDTH = 20;

const rowKey = (row: ReleaseScheduleRow, idx: number) =>
  row.releaseIso ?? `${row.releaseDay}-${row.releaseTime ?? ''}-${idx}`;

/**
 * "$633.34 imported · ~$80.00 estimated" when part of a release is an
 * estimate; nothing when it's all imported (the total says it).
 */
function releaseParts(row: ReleaseScheduleRow): string {
  if (row.estimatedCents === 0) return '';
  return [
    row.actualCents > 0 && `${formatCurrency(centsToDollars(row.actualCents))} imported`,
    row.estimatedCents > 0 && `~${formatCurrency(centsToDollars(row.estimatedCents))} estimated`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Where each opening's line goes: before the first row its wait doesn't hold (only with a row above it). */
function openingLines(schedule: ReleaseScheduleRow[], openings: WithdrawalOpening[]) {
  return openings
    .map(opening => {
      const before = schedule.findIndex(row => endOfReleaseMinute(row.releaseMs) >= opening.atMs);
      return { ...opening, before: before === -1 ? schedule.length : before };
    })
    .filter(line => line.before > 0);
}

export function ReleaseScheduleTable() {
  const { schedule, plan, reminders, withdrawalIntervalDays } = usePayoutData();
  const [choosing, setChoosing] = useState<ReleaseScheduleRow | null>(null);
  // A window too narrow for the table gets the rows a phone does
  const compact = useNarrowLayout();
  if (schedule.length === 0) return null;

  const intervalMs = withdrawalIntervalDays * DAY_MS;
  const slots = schedule.map(row => releaseSlot(row.releaseMs, plan, reminders, intervalMs));
  const anyHeld = slots.some(slot => slot.heldUntilMs !== null);
  const lines = openingLines(schedule, withdrawalOpenings(plan, reminders));
  const every = `${withdrawalIntervalDays} day${withdrawalIntervalDays === 1 ? '' : 's'}`;
  const scheduleLabel = (row: ReleaseScheduleRow, idx: number) => {
    const when = formatWeekdayDateTime(row.releaseMs);
    return slots[idx].reminder
      ? `Scheduled withdrawal for the release on ${when}`
      : `Schedule a withdrawal for the release on ${when}`;
  };
  const heldTitle = (heldUntilMs: number) => `Held until withdrawals open on ${formatWeekdayDateTime(heldUntilMs)}`;
  const opensLine = ({ atMs, afterScheduled }: WithdrawalOpening) => (
    <Divider
      textAlign="left"
      sx={{
        typography: 'caption',
        fontWeight: 600,
        color: 'success.main',
        '&::before, &::after': { borderColor: 'success.main' },
        '&::before': { width: LOCK_WIDTH },
      }}
    >
      {afterScheduled ? 'Next withdrawal opens' : 'Withdrawals open'} {formatWeekdayDateTime(atMs)}
    </Divider>
  );
  /** The lines that go before row `idx` (schedule.length: after the last). */
  const linesBefore = (idx: number, render: (line: WithdrawalOpening, key: string) => ReactNode) =>
    lines.filter(line => line.before === idx).map(line => render(line, `opens-${line.atMs}`));
  const listLine = (line: WithdrawalOpening, key: string) => (
    <Box key={key} role="listitem" sx={{ py: 0.5 }}>
      {opensLine(line)}
    </Box>
  );
  const tableLine = (line: WithdrawalOpening, key: string) => (
    <TableRow key={key}>
      <TableCell colSpan={COLUMNS} sx={{ py: 0.5 }}>
        {opensLine(line)}
      </TableCell>
    </TableRow>
  );

  return (
    <Paper sx={{ p: 3, mb: 3, [PHONE]: { p: 2 } }}>
      <Typography variant="h6">Upcoming releases</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: anyHeld ? 0.5 : 2 }}>
        Choose a release to schedule a withdrawal for it, and TaskMint reminds you when it's ready. You can schedule
        several, at least {every} apart.
      </Typography>
      {anyHeld && (
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 0.75 }}
        >
          <LockClockIcon fontSize="small" />
          Releases with a lock wait for a withdrawal to open: the site allows one every {every}.
        </Typography>
      )}
      {compact ? (
        <StackedList label="Upcoming releases">
          {schedule.map((row, idx) => {
            const { heldUntilMs } = slots[idx];
            const scheduled = slots[idx].reminder !== null;
            return (
              <Fragment key={rowKey(row, idx)}>
                {linesBefore(idx, listLine)}
                <StackedRow
                  onClick={() => setChoosing(row)}
                  label={scheduleLabel(row, idx)}
                  selected={scheduled}
                  leading={
                    anyHeld && (
                      <Box sx={{ width: LOCK_WIDTH, flexShrink: 0, display: 'flex', color: 'text.secondary' }}>
                        {heldUntilMs !== null && <LockClockIcon fontSize="small" titleAccess="Held" />}
                      </Box>
                    )
                  }
                  title={row.releaseTime ? formatWeekdayDateTime(row.releaseMs) : formatWeekdayDate(row.releaseMs)}
                  figure={formatCurrency(centsToDollars(row.actualCents + row.estimatedCents))}
                  details={releaseParts(row)}
                  trailing={
                    scheduled ? (
                      <AlarmOnIcon fontSize="small" color="primary" />
                    ) : (
                      <AlarmAddIcon fontSize="small" sx={{ color: 'text.secondary' }} />
                    )
                  }
                />
              </Fragment>
            );
          })}
          {linesBefore(schedule.length, listLine)}
        </StackedList>
      ) : (
        <TableContainer>
          <Table size="small" aria-label="Upcoming releases" sx={PHONE_TABLE}>
            <TableHead>
              <TableRow>
                <TableCell>Release date</TableCell>
                <TableCell align="right">Imported</TableCell>
                <TableCell align="right">Estimated</TableCell>
                <TableCell align="right">Total</TableCell>
                <TableCell align="right" sx={{ width: 56 }}>
                  <Box component="span" sx={VISUALLY_HIDDEN}>
                    Schedule
                  </Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {schedule.map((row, idx) => {
                const { heldUntilMs } = slots[idx];
                const scheduled = slots[idx].reminder !== null;
                const label = scheduleLabel(row, idx);
                return (
                  <Fragment key={rowKey(row, idx)}>
                    {linesBefore(idx, tableLine)}
                    <TableRow
                      hover
                      selected={scheduled}
                      // The button below is the keyboard's way in; a click anywhere on the row does the same
                      onClick={() => setChoosing(row)}
                      sx={{ cursor: 'pointer' }}
                    >
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>
                        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                          {anyHeld && (
                            <Box sx={{ width: LOCK_WIDTH, flexShrink: 0, display: 'flex', color: 'text.secondary' }}>
                              {heldUntilMs !== null && (
                                <Tooltip title={heldTitle(heldUntilMs)}>
                                  <LockClockIcon fontSize="small" titleAccess="Held" />
                                </Tooltip>
                              )}
                            </Box>
                          )}
                          <div>
                            <Typography variant="body2">{formatWeekdayDate(row.releaseMs)}</Typography>
                            {row.releaseTime && (
                              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                                {row.releaseTime}
                              </Typography>
                            )}
                          </div>
                        </Box>
                      </TableCell>
                      <TableCell align="right" sx={MONO}>
                        {row.actualCents > 0 ? formatCurrency(centsToDollars(row.actualCents)) : '—'}
                      </TableCell>
                      <TableCell align="right" sx={{ ...MONO, color: 'text.secondary' }}>
                        {row.estimatedCents > 0 ? `~${formatCurrency(centsToDollars(row.estimatedCents))}` : '—'}
                      </TableCell>
                      <TableCell align="right" sx={{ ...MONO, fontWeight: 600 }}>
                        {formatCurrency(centsToDollars(row.actualCents + row.estimatedCents))}
                      </TableCell>
                      <TableCell align="right">
                        <Tooltip title={scheduled ? 'Scheduled withdrawal' : 'Schedule withdrawal'}>
                          <IconButton size="small" aria-label={label} color={scheduled ? 'primary' : 'default'}>
                            {scheduled ? <AlarmOnIcon fontSize="small" /> : <AlarmAddIcon fontSize="small" />}
                          </IconButton>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  </Fragment>
                );
              })}
              {linesBefore(schedule.length, tableLine)}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {choosing && <ScheduleWithdrawalDialog row={choosing} onClose={() => setChoosing(null)} />}
    </Paper>
  );
}
