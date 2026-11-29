/**
 * Schedule a withdrawal for an upcoming release: TaskMint reminds you when
 * it's ready (at the release, or when the wait it lands in ends), with what
 * it will take then. Several can be scheduled, each at least the wait between
 * withdrawals after the one before it, so a release less than that before
 * another scheduled withdrawal is refused (remove that one first). A release
 * a scheduled withdrawal takes shows that one, and offers to remove it.
 */

import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { usePayoutData } from '../../../../hooks/usePayoutData';
import { useWithdrawals } from '../../../../hooks/useWithdrawals';
import { ReleaseScheduleRow, formatCents } from '../../../../utils/payoutCalculator';
import { formatWeekdayDateTime } from '../../../../utils/locale';
import { DAY_MS, MAX_SCHEDULED_WITHDRAWALS, releaseSlot, withdrawalAmount } from '../../../../utils/withdrawals';
import { MONO } from '../payoutStyles';
import { amountNotes } from './NextWithdrawalPanel';
import { askToNotify } from '../../../../hooks/useAskToNotify';

export interface ScheduleWithdrawalDialogProps {
  /** The release to schedule the withdrawal for. */
  row: ReleaseScheduleRow;
  onClose: () => void;
}

const overline = { lineHeight: 1.5 } as const;

export function ScheduleWithdrawalDialog({ row, onClose }: ScheduleWithdrawalDialogProps) {
  const { plan, events, reminders, withdrawalIntervalDays } = usePayoutData();
  const { scheduleWithdrawal, cancelScheduledWithdrawal } = useWithdrawals();

  const slot = releaseSlot(row.releaseMs, plan, reminders, withdrawalIntervalDays * DAY_MS);
  const { reminder, tooClose, isFull } = slot;
  const every = `${withdrawalIntervalDays} day${withdrawalIntervalDays === 1 ? '' : 's'}`;
  const release = formatWeekdayDateTime(row.releaseMs);

  if (reminder === null && (tooClose || isFull)) {
    return (
      <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
        <DialogTitle>Schedule withdrawal</DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            <div>
              <Typography variant="overline" component="p" color="text.secondary" sx={overline}>
                Release
              </Typography>
              <Typography variant="h6" component="p" sx={{ fontWeight: 600 }}>
                {release}
              </Typography>
            </div>
            {tooClose ? (
              <Alert severity="warning">
                This is less than {every} before your withdrawal on {formatWeekdayDateTime(tooClose.dueMs)}, and the
                site allows one every {every}. Remove that one first to schedule this release.
              </Alert>
            ) : (
              <Alert severity="info">
                You've scheduled {MAX_SCHEDULED_WITHDRAWALS} withdrawals, the most TaskMint can remind you of. Remove
                one to schedule this release.
              </Alert>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} variant="contained" autoFocus>
            Close
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  const dueMs = reminder ? reminder.dueMs : slot.readyMs;
  const afterMs = reminder ? reminder.afterMs : (slot.after?.dueMs ?? null);
  const amount = reminder ? reminder.amount : withdrawalAmount(events, plan, afterMs, dueMs);
  const notes = amount && amountNotes(amount);

  const schedule = () => {
    // The reminder is a notification: a phone asks to send it now
    askToNotify();
    scheduleWithdrawal(row.releaseMs);
    onClose();
  };
  const remove = (id: string) => {
    cancelScheduledWithdrawal(id);
    onClose();
  };

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{reminder ? 'Scheduled withdrawal' : 'Schedule withdrawal'}</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <div>
            <Typography variant="overline" component="p" color="text.secondary" sx={overline}>
              {reminder ? "You'll be reminded" : 'Remind me'}
            </Typography>
            <Typography variant="h6" component="p" sx={{ fontWeight: 600 }}>
              {formatWeekdayDateTime(dueMs)}
            </Typography>
          </div>

          {amount ? (
            <div>
              <Typography variant="overline" component="p" color="text.secondary" sx={overline}>
                It will be
              </Typography>
              <Typography variant="h5" component="p" sx={{ ...MONO, fontWeight: 700, color: 'success.main' }}>
                {amount.estimatedCents > 0 ? '~' : ''}
                {formatCents(amount.totalCents)}
              </Typography>
              {afterMs !== null && (
                <Typography variant="body2" color="text.secondary">
                  What's released after your withdrawal on {formatWeekdayDateTime(afterMs)}.
                </Typography>
              )}
              {notes && (
                <Typography variant="body2" color="text.secondary">
                  {notes}
                </Typography>
              )}
            </div>
          ) : (
            <Typography variant="body2" color="text.secondary">
              Record your last withdrawal to see how much this one will be.
            </Typography>
          )}

          {slot.heldUntilMs !== null && (
            <Alert severity="info">
              {slot.after
                ? `This release on ${release} lands less than ${every} after your withdrawal on ${formatWeekdayDateTime(slot.after.dueMs)} (the site allows one every ${every}), so the reminder comes when the next one opens.`
                : `This release on ${release} lands before your next withdrawal opens (the site allows one every ${every}), so the reminder comes when it opens.`}
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        {reminder ? (
          <>
            <Button onClick={() => remove(reminder.id)} color="error">
              Remove reminder
            </Button>
            <Button onClick={onClose} variant="contained" autoFocus>
              Done
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose} color="secondary">
              Cancel
            </Button>
            <Button onClick={schedule} variant="contained" autoFocus>
              Schedule
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
