import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '../../../../../__tests__/setup/test-helpers';
import { fakeBackend, seedAppRecords } from '../../../../../testing';
import { readAppRecord } from '../../../../../services/appRecords';
import {
  createMockPlan,
  createMockReleaseEvent,
  renderWithMoney,
} from '../../../../../__tests__/setup/payout-test-utils';
import { ReleaseScheduleRow } from '../../../../../utils/payoutCalculator';
import { DAY_MS, MAX_SCHEDULED_WITHDRAWALS, planReminders } from '../../../../../utils/withdrawals';
import { ScheduledWithdrawal } from '../../../../../types/withdrawal';
import { ScheduleWithdrawalDialog } from '../ScheduleWithdrawalDialog';

const NOW = new Date(2026, 10, 8, 12, 0).getTime();
const HELD = new Date(2026, 10, 9, 12, 0).getTime();
// After the mock plan's opening (Tue, Nov 10, 6:25 PM)
const FREE = new Date(2026, 10, 10, 23, 53).getTime();

const row = (releaseMs: number): ReleaseScheduleRow => ({
  releaseDay: '2026-11-10',
  releaseMs,
  actualCents: 0,
  estimatedCents: 0,
});

// $100.00 released before the opening, and $525.00 (plus a ~$80.00 estimate) after it
const events = [
  createMockReleaseEvent({ releaseMs: HELD, actualCents: 10000 }),
  createMockReleaseEvent(),
  createMockReleaseEvent({ releaseMs: FREE, actualCents: 0, estimatedCents: 8000, status: undefined }),
];

const INTERVAL = 3 * DAY_MS;

const scheduled = (id: string, releaseMs: number): ScheduledWithdrawal => ({
  id,
  releaseAt: new Date(releaseMs).toISOString(),
  createdAt: new Date(NOW).toISOString(),
});

/** The scheduled withdrawals as the app works them out against the mock plan. */
const remindersFor = (list: ScheduledWithdrawal[], against = events) =>
  planReminders(list, createMockPlan(), against, INTERVAL);

const dialog = () => screen.getByRole('dialog');

describe('ScheduleWithdrawalDialog', () => {
  it('schedules a withdrawal for a release, with what it will take then', () => {
    const onClose = vi.fn();
    renderWithMoney(<ScheduleWithdrawalDialog row={row(FREE)} onClose={onClose} />, {
      nowMs: NOW,
      events,
      plan: createMockPlan(),
    });
    expect(screen.getByRole('dialog', { name: 'Schedule withdrawal' })).toHaveTextContent(
      'Remind meTue, Nov 10, 11:53 PM'
    );
    expect(dialog()).toHaveTextContent('It will be~$705.00');
    expect(dialog()).toHaveTextContent('includes ~$80.00 estimated from tracked time');
    expect(dialog()).not.toHaveTextContent('lands before your next withdrawal opens');
    expect(dialog()).not.toHaveTextContent("What's released after");

    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(readAppRecord('scheduledWithdrawal')).toEqual([
      expect.objectContaining({ releaseAt: new Date(FREE).toISOString() }),
    ]);
    expect(onClose).toHaveBeenCalled();
    // The reminder is a notification: a phone asks to send it
    expect(fakeBackend().platform.notifications.askPermission).toHaveBeenCalled();
  });

  it('reminds you when withdrawals open for a held release', () => {
    renderWithMoney(<ScheduleWithdrawalDialog row={row(HELD)} onClose={vi.fn()} />, {
      nowMs: NOW,
      events,
      withdrawalIntervalDays: 1,
      plan: createMockPlan(),
    });
    expect(dialog()).toHaveTextContent('Remind meTue, Nov 10, 6:25 PM');
    expect(dialog()).toHaveTextContent('It will be$100.00');
    expect(dialog()).toHaveTextContent(
      'This release on Mon, Nov 9, 12:00 PM lands before your next withdrawal opens (the site allows one every 1 day), so the reminder comes when it opens.'
    );
  });

  it("schedules another after one already scheduled, for what's released after it", () => {
    const first = scheduled('s1', HELD);
    seedAppRecords({ scheduledWithdrawal: [first] });
    renderWithMoney(<ScheduleWithdrawalDialog row={row(FREE)} onClose={vi.fn()} />, {
      nowMs: NOW,
      events,
      plan: createMockPlan(),
      reminders: remindersFor([first]),
    });
    // The first takes the opening, so this one waits out the days after it
    expect(screen.getByRole('dialog', { name: 'Schedule withdrawal' })).toHaveTextContent(
      'Remind meFri, Nov 13, 6:25 PM'
    );
    expect(dialog()).toHaveTextContent(
      "It will be~$605.00What's released after your withdrawal on Tue, Nov 10, 6:25 PM."
    );
    expect(dialog()).toHaveTextContent(
      'This release on Tue, Nov 10, 11:53 PM lands less than 3 days after your withdrawal on Tue, Nov 10, 6:25 PM (the site allows one every 3 days), so the reminder comes when the next one opens.'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(readAppRecord('scheduledWithdrawal')).toEqual([
      first,
      expect.objectContaining({ releaseAt: new Date(FREE).toISOString() }),
    ]);
  });

  it('refuses a release less than the wait before a scheduled withdrawal', () => {
    const later = scheduled('s1', FREE);
    seedAppRecords({ scheduledWithdrawal: [later] });
    const onClose = vi.fn();
    renderWithMoney(<ScheduleWithdrawalDialog row={row(HELD)} onClose={onClose} />, {
      nowMs: NOW,
      events,
      plan: createMockPlan(),
      reminders: remindersFor([later]),
    });
    expect(screen.getByRole('dialog', { name: 'Schedule withdrawal' })).toHaveTextContent(
      'ReleaseMon, Nov 9, 12:00 PM'
    );
    expect(dialog()).toHaveTextContent(
      'This is less than 3 days before your withdrawal on Tue, Nov 10, 11:53 PM, and the site allows one every 3 days. Remove that one first to schedule this release.'
    );
    expect(screen.queryByRole('button', { name: 'Schedule' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
    expect(readAppRecord('scheduledWithdrawal')).toEqual([later]);
  });

  it('refuses one more than TaskMint can remind you of', () => {
    const full = Array.from({ length: MAX_SCHEDULED_WITHDRAWALS }, (_, i) => scheduled(`s${i}`, FREE + i * INTERVAL));
    const reminders = remindersFor(full);
    renderWithMoney(<ScheduleWithdrawalDialog row={row(reminders[9].nextOpensMs + DAY_MS)} onClose={vi.fn()} />, {
      nowMs: NOW,
      events,
      plan: createMockPlan(),
      reminders,
    });
    expect(dialog()).toHaveTextContent(
      "You've scheduled 10 withdrawals, the most TaskMint can remind you of. Remove one to schedule this release."
    );
    expect(screen.queryByRole('button', { name: 'Schedule' })).not.toBeInTheDocument();
  });

  it('removes the reminder from its own release', () => {
    const own = scheduled('s1', FREE);
    seedAppRecords({ scheduledWithdrawal: [own] });
    const onClose = vi.fn();
    renderWithMoney(<ScheduleWithdrawalDialog row={row(FREE)} onClose={onClose} />, {
      nowMs: NOW,
      events,
      plan: createMockPlan(),
      reminders: remindersFor([own]),
    });
    expect(screen.getByRole('dialog', { name: 'Scheduled withdrawal' })).toHaveTextContent(
      "You'll be remindedTue, Nov 10, 11:53 PM"
    );
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(readAppRecord('scheduledWithdrawal')).toEqual([own]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove reminder' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(readAppRecord('scheduledWithdrawal')).toEqual([]);
  });

  it('shows a held release as in the withdrawal scheduled for when its wait ends', () => {
    const second = scheduled('s2', FREE + DAY_MS);
    const reminders = remindersFor([scheduled('s1', HELD), second]);
    renderWithMoney(<ScheduleWithdrawalDialog row={row(FREE + 2 * DAY_MS)} onClose={vi.fn()} />, {
      nowMs: NOW,
      events,
      plan: createMockPlan(),
      reminders,
    });
    expect(screen.getByRole('dialog', { name: 'Scheduled withdrawal' })).toHaveTextContent(
      "You'll be remindedFri, Nov 13, 6:25 PM"
    );
    expect(dialog()).toHaveTextContent("What's released after your withdrawal on Tue, Nov 10, 6:25 PM.");
    expect(dialog()).toHaveTextContent('so the reminder comes when the next one opens');
  });

  it('counts every release in the minute of the one it was opened from', () => {
    // Two imports the site reported seconds apart share a row, which opens the dialog at the first one's time
    const sameMinute = [
      createMockReleaseEvent({ releaseMs: FREE + 8_000, actualCents: 37_500 }),
      createMockReleaseEvent({ releaseMs: FREE + 27_000, actualCents: 34_375 }),
      createMockReleaseEvent({ releaseMs: FREE + 60_000, actualCents: 999 }),
    ];
    renderWithMoney(<ScheduleWithdrawalDialog row={row(FREE + 8_000)} onClose={vi.fn()} />, {
      nowMs: NOW,
      events: sameMinute,
      plan: createMockPlan(),
      // Scheduled for the other release of the same minute: still this row's
      reminders: remindersFor([scheduled('s1', FREE + 27_000)], sameMinute),
    });
    expect(screen.getByRole('dialog', { name: 'Scheduled withdrawal' })).toHaveTextContent(
      "You'll be remindedTue, Nov 10, 11:53 PM"
    );
    expect(dialog()).toHaveTextContent('It will be$718.75');
  });

  it('has no amount until a withdrawal is recorded', () => {
    renderWithMoney(<ScheduleWithdrawalDialog row={row(HELD)} onClose={vi.fn()} />, { nowMs: NOW, events });
    expect(dialog()).toHaveTextContent('Remind meMon, Nov 9, 12:00 PM');
    expect(dialog()).toHaveTextContent('Record your last withdrawal to see how much this one will be.');
    expect(dialog()).not.toHaveTextContent('It will be');
  });
});
