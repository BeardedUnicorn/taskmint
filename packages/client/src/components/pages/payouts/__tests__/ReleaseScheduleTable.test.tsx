import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '../../../../__tests__/setup/test-helpers';
import {
  createMockPlan,
  createMockReminder,
  createMockWithdrawal,
  renderWithMoney,
} from '../../../../__tests__/setup/payout-test-utils';
import { ReleaseScheduleRow } from '../../../../utils/payoutCalculator';
import { ReleaseScheduleTable } from '../ReleaseScheduleTable';
import { setPhoneViewport } from '../../../../__tests__/setup/viewport';

const NOW = new Date(2026, 10, 8, 12, 0).getTime();
// The mock plan's withdrawals open Tue, Nov 10, 6:25 PM
const OPENING = 'Tue, Nov 10, 6:25 PM';

function row(day: number, hour: number, actualCents = 1000): ReleaseScheduleRow {
  const at = new Date(2026, 10, day, hour, 0);
  return {
    releaseDay: `2026-11-${day}`,
    releaseTime: `${hour % 12 || 12}:00 ${hour < 12 ? 'AM' : 'PM'}`,
    releaseIso: at.toISOString(),
    releaseMs: at.getTime(),
    actualCents,
    estimatedCents: 0,
  };
}

const schedule = [row(9, 12), row(10, 15), row(11, 9)];
const table = () => screen.getByRole('table', { name: 'Upcoming releases' });
const bodyRows = () => within(table()).getAllByRole('row').slice(1);
const held = (opening = OPENING) =>
  within(table()).queryAllByRole('img', { name: `Held until withdrawals open on ${opening}` });
/** Withdrawals open since before now. */
const openPlan = () => createMockPlan({ isOpen: true, allowedAtMs: NOW - 60_000, opensAtMs: NOW });
const HELD_NOTE = 'Releases with a lock wait for a withdrawal to open: the site allows one every 3 days.';

describe('ReleaseScheduleTable', () => {
  it('shows nothing without upcoming releases', () => {
    renderWithMoney(<ReleaseScheduleTable />, { nowMs: NOW });
    expect(screen.queryByText('Upcoming releases')).not.toBeInTheDocument();
  });

  it('locks the releases held until withdrawals open, with a line where they open', () => {
    renderWithMoney(<ReleaseScheduleTable />, { nowMs: NOW, schedule, plan: createMockPlan() });
    expect(held()).toHaveLength(2);
    expect(screen.getByText(HELD_NOTE)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Choose a release to schedule a withdrawal for it, and TaskMint reminds you when it's ready. You can schedule several, at least 3 days apart."
      )
    ).toBeInTheDocument();

    const rows = bodyRows();
    expect(rows.map(r => r.textContent)).toEqual([
      expect.stringContaining('Mon, Nov 9'),
      expect.stringContaining('Tue, Nov 10'),
      `Withdrawals open ${OPENING}`,
      expect.stringContaining('Wed, Nov 11'),
    ]);
    expect(within(rows[3]).queryByRole('img', { name: /Held/ })).not.toBeInTheDocument();
  });

  it('puts the line last when every release is held, and holds none while withdrawals are open', () => {
    const { unmount } = renderWithMoney(<ReleaseScheduleTable />, {
      nowMs: NOW,
      schedule: schedule.slice(0, 2),
      plan: createMockPlan(),
      withdrawalIntervalDays: 1,
    });
    expect(bodyRows().at(-1)).toHaveTextContent(`Withdrawals open ${OPENING}`);
    expect(screen.getByText(/the site allows one every 1 day\.$/)).toBeInTheDocument();
    unmount();

    const { unmount: unmountOpen } = renderWithMoney(<ReleaseScheduleTable />, {
      nowMs: NOW,
      schedule,
      plan: openPlan(),
    });
    expect(held()).toHaveLength(0);
    expect(screen.queryByText(/Withdrawals open/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Releases with a lock/)).not.toBeInTheDocument();
    unmountOpen();

    // No withdrawal recorded: nothing to wait for
    renderWithMoney(<ReleaseScheduleTable />, { nowMs: NOW, schedule });
    expect(held()).toHaveLength(0);
    expect(bodyRows()).toHaveLength(3);
  });

  it('shows each release with its time, amounts and total', () => {
    // A release with no exact time (a day's): no time under its date
    const estimated = { ...row(12, 8, 0), releaseTime: undefined, releaseIso: undefined, estimatedCents: 4000 };
    renderWithMoney(<ReleaseScheduleTable />, { nowMs: NOW, schedule: [row(11, 9, 3500), estimated] });
    const [imported, estimate] = bodyRows();
    expect(imported).toHaveTextContent('Wed, Nov 119:00 AM$35.00—$35.00');
    expect(estimate).toHaveTextContent('Thu, Nov 12—~$40.00$40.00');
  });

  it('schedules a withdrawal from a release, by its row or its button', () => {
    renderWithMoney(<ReleaseScheduleTable />, { nowMs: NOW, schedule, plan: createMockPlan() });
    fireEvent.click(bodyRows()[3]);
    expect(screen.getByRole('dialog', { name: 'Schedule withdrawal' })).toHaveTextContent('Wed, Nov 11, 9:00 AM');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Schedule a withdrawal for the release on Mon, Nov 9, 12:00 PM' })
    );
    // Held: it's ready when withdrawals open
    expect(screen.getByRole('dialog', { name: 'Schedule withdrawal' })).toHaveTextContent(`Remind me${OPENING}`);
  });

  it('marks the release the withdrawal is scheduled for', () => {
    renderWithMoney(<ReleaseScheduleTable />, {
      nowMs: NOW,
      schedule,
      plan: createMockPlan({ last: createMockWithdrawal() }),
      reminders: [createMockReminder()],
    });
    const button = screen.getByRole('button', { name: 'Scheduled withdrawal for the release on Wed, Nov 11, 9:00 AM' });
    expect(button.closest('tr')).toHaveClass('Mui-selected');
    expect(bodyRows()[0]).not.toHaveClass('Mui-selected');
  });

  it('marks the release when the withdrawal was scheduled for another second of its minute', () => {
    renderWithMoney(<ReleaseScheduleTable />, {
      nowMs: NOW,
      schedule,
      reminders: [createMockReminder({ releaseMs: schedule[2].releaseMs + 27_000 })],
    });
    const button = screen.getByRole('button', { name: 'Scheduled withdrawal for the release on Wed, Nov 11, 9:00 AM' });
    expect(button.closest('tr')).toHaveClass('Mui-selected');
    expect(bodyRows()[1]).not.toHaveClass('Mui-selected');
  });

  describe('with withdrawals scheduled', () => {
    const week = [row(9, 12), row(10, 15), row(11, 9), row(12, 9), row(13, 9), row(15, 9)];
    const first = createMockReminder();
    // For Thursday's release, in the wait after the first: due when it ends
    const second = createMockReminder({
      id: 's2',
      releaseMs: week[3].releaseMs,
      dueMs: first.nextOpensMs,
      isHeld: true,
      afterMs: first.dueMs,
    });
    const names = () =>
      bodyRows().map(r => within(r).queryByRole('button')?.getAttribute('aria-label') ?? r.textContent);

    it('locks the releases in the wait after each one, with a line where the next one opens', () => {
      renderWithMoney(<ReleaseScheduleTable />, {
        nowMs: NOW,
        schedule: week,
        plan: createMockPlan(),
        reminders: [first],
      });
      expect(names()).toEqual([
        'Schedule a withdrawal for the release on Mon, Nov 9, 12:00 PM',
        'Schedule a withdrawal for the release on Tue, Nov 10, 3:00 PM',
        `Withdrawals open ${OPENING}`,
        'Scheduled withdrawal for the release on Wed, Nov 11, 9:00 AM',
        'Schedule a withdrawal for the release on Thu, Nov 12, 9:00 AM',
        'Schedule a withdrawal for the release on Fri, Nov 13, 9:00 AM',
        'Next withdrawal opens Sat, Nov 14, 9:00 AM',
        'Schedule a withdrawal for the release on Sun, Nov 15, 9:00 AM',
      ]);
      expect(held()).toHaveLength(2);
      expect(held('Sat, Nov 14, 9:00 AM')).toHaveLength(2);
      expect(screen.getByText(HELD_NOTE)).toBeInTheDocument();
    });

    it('marks every release a scheduled withdrawal takes when its wait ends as in it', () => {
      renderWithMoney(<ReleaseScheduleTable />, {
        nowMs: NOW,
        schedule: week,
        plan: openPlan(),
        reminders: [first, second],
      });
      expect(names()).toEqual([
        'Schedule a withdrawal for the release on Mon, Nov 9, 12:00 PM',
        'Schedule a withdrawal for the release on Tue, Nov 10, 3:00 PM',
        'Scheduled withdrawal for the release on Wed, Nov 11, 9:00 AM',
        'Scheduled withdrawal for the release on Thu, Nov 12, 9:00 AM',
        'Scheduled withdrawal for the release on Fri, Nov 13, 9:00 AM',
        'Next withdrawal opens Sat, Nov 14, 9:00 AM',
        'Schedule a withdrawal for the release on Sun, Nov 15, 9:00 AM',
        'Next withdrawal opens Tue, Nov 17, 9:00 AM',
      ]);
      expect(held('Tue, Nov 17, 9:00 AM')).toHaveLength(1);
      expect(held('Sat, Nov 14, 9:00 AM')).toHaveLength(2);
      expect(screen.queryAllByRole('img', { name: /Held/ })).toHaveLength(3);
    });

    it('refuses a release less than the wait before a scheduled one', () => {
      renderWithMoney(<ReleaseScheduleTable />, {
        nowMs: NOW,
        schedule: week,
        plan: openPlan(),
        reminders: [first],
      });
      fireEvent.click(
        screen.getByRole('button', { name: 'Schedule a withdrawal for the release on Mon, Nov 9, 12:00 PM' })
      );
      const dialog = screen.getByRole('dialog', { name: 'Schedule withdrawal' });
      expect(dialog).toHaveTextContent('less than 3 days before your withdrawal on Wed, Nov 11, 9:00 AM');
      expect(within(dialog).queryByRole('button', { name: 'Schedule' })).not.toBeInTheDocument();
    });
  });

  describe('on a phone', () => {
    const rows = () => within(screen.getByRole('list', { name: 'Upcoming releases' })).getAllByRole('listitem');

    it('lists each release as a row, held ones first with a lock, then where withdrawals open', () => {
      setPhoneViewport();
      const estimated = { ...row(12, 8, 0), releaseTime: undefined, releaseIso: undefined, estimatedCents: 4000 };
      const mixed = { ...row(11, 9, 3500), estimatedCents: 500 };
      renderWithMoney(<ReleaseScheduleTable />, {
        nowMs: NOW,
        schedule: [row(9, 12), mixed, estimated],
        plan: createMockPlan(),
      });
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      const [held, line, both, estimate] = rows();
      // All imported: the total, with no breakdown under it (the lock's title reads "Held")
      expect(held).toHaveTextContent(/^HeldMon, Nov 9, 12:00 PM\$10\.00$/);
      expect(within(held).getByRole('img', { name: 'Held' })).toBeInTheDocument();
      expect(line).toHaveTextContent(`Withdrawals open ${OPENING}`);
      expect(both).toHaveTextContent('Wed, Nov 11, 9:00 AM$40.00$35.00 imported · ~$5.00 estimated');
      expect(within(both).queryByRole('img', { name: 'Held' })).not.toBeInTheDocument();
      // A day's release, with no time of its own
      expect(estimate).toHaveTextContent('Thu, Nov 12$40.00~$40.00 estimated');
    });

    it('schedules a withdrawal from a tapped row, and marks the one scheduled', () => {
      setPhoneViewport();
      renderWithMoney(<ReleaseScheduleTable />, {
        nowMs: NOW,
        schedule,
        reminders: [createMockReminder()],
      });
      const scheduled = screen.getByRole('button', {
        name: 'Scheduled withdrawal for the release on Wed, Nov 11, 9:00 AM',
      });
      expect(scheduled.closest('[role="listitem"]')).toHaveStyle({ backgroundColor: expect.anything() });
      // Where the next one opens, after the last release
      expect(rows().at(-1)).toHaveTextContent('Next withdrawal opens Sat, Nov 14, 9:00 AM');
      fireEvent.click(
        screen.getByRole('button', { name: 'Schedule a withdrawal for the release on Mon, Nov 9, 12:00 PM' })
      );
      expect(screen.getByRole('dialog', { name: 'Schedule withdrawal' })).toBeInTheDocument();
    });
  });
});
