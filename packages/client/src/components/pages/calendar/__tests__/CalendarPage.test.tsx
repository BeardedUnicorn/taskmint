import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '../../../../__tests__/setup/test-helpers';
import { seedAppRecords } from '../../../../testing';
import { DailyGoalContext, UseGoalsReturn, WeeklyGoalContext } from '../../../../hooks/useGoals';
import { DailyGoal, DailyGoalAchievement } from '../../../../types/goal';
import { PayoutData } from '../../../../hooks/usePayoutData';
import { PayoutDayCell } from '../../../../utils/payoutCalculator';
import {
  MoneyProviders,
  createMockPayoutData,
  createMockPlan,
  createMockWithdrawal,
} from '../../../../__tests__/setup/payout-test-utils';
import { setPhoneViewport } from '../../../../__tests__/setup/viewport';
import CalendarPage from '../CalendarPage';

const NOW = new Date(2026, 10, 7, 12, 0).getTime();

function cell(workDay: string, actualCents: number): PayoutDayCell {
  return {
    workDay,
    taskId: 'armadillo',
    taskName: 'Armadillo',
    actualCents,
    estimatedCents: 0,
    trackedMs: 3_600_000,
    importedMinutes: 60,
    statuses: [],
    releaseDay: '2026-11-13',
    isEstimate: false,
    untransferredCents: 0,
    paidCents: 0,
  };
}

type Goals = { currentGoal?: Partial<DailyGoal> | null; achievements?: Partial<DailyGoalAchievement>[] };

const goalState = (goals: Goals) =>
  ({ currentGoal: goals.currentGoal ?? null, achievements: goals.achievements ?? [] }) as unknown as UseGoalsReturn;

function renderPage(data: Partial<PayoutData> = {}, goals: Goals = {}, weeklyGoals: Goals = {}) {
  return render(
    <DailyGoalContext.Provider value={goalState(goals)}>
      <WeeklyGoalContext.Provider value={goalState(weeklyGoals)}>
        <MoneyProviders payoutData={createMockPayoutData({ nowMs: NOW, cells: [cell('2026-11-05', 63334)], ...data })}>
          <CalendarPage />
        </MoneyProviders>
      </WeeklyGoalContext.Provider>
    </DailyGoalContext.Provider>
  );
}

const dayButton = (date: string) => document.querySelector<HTMLElement>(`[data-date="${date}"]`)!;

describe('CalendarPage', () => {
  it('shows a placeholder while the numbers load', () => {
    renderPage({ isLoading: true });
    expect(screen.getByLabelText('Loading calendar')).toBeInTheDocument();
  });

  it('explains itself when there is nothing to show', () => {
    renderPage({ isEmpty: true, cells: [] });
    expect(screen.getByText('Nothing on the calendar yet')).toBeInTheDocument();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });

  it("still shows the month when there's only a withdrawal", () => {
    seedAppRecords({ withdrawals: [createMockWithdrawal()] });
    renderPage({ isEmpty: true, cells: [] });
    expect(screen.getByRole('grid', { name: 'November 2026' })).toBeInTheDocument();
  });

  it("shows this month's totals, the withdrawal panel and a legend", () => {
    seedAppRecords({ withdrawals: [createMockWithdrawal({ amountCents: 71250 })] });
    renderPage({
      cells: [
        cell('2026-11-05', 63334),
        { ...cell('2026-11-06', 0), estimatedCents: 5000, isEstimate: true },
        cell('2026-10-30', 99999),
      ],
      plan: createMockPlan(),
    });

    expect(screen.getByRole('heading', { name: 'November 2026' })).toBeInTheDocument();
    expect(screen.getByText('Tracked').nextSibling).toHaveTextContent('2h 0m');
    expect(screen.getByText('Earned').nextSibling).toHaveTextContent('~$683.34');
    expect(screen.getByText('Days worked').nextSibling).toHaveTextContent('2');
    // The stat, then the legend's item
    expect(screen.getAllByText('Withdrawn')[0].nextSibling).toHaveTextContent('$712.50');
    expect(screen.getByRole('region', { name: 'Withdrawals' })).toHaveTextContent('Next withdrawal');
    expect(screen.getByText('To be released')).toBeInTheDocument();
    expect(screen.getByText('Next withdrawal opens')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Today' })).toBeDisabled();
  });

  it('moves between months, and back to today', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.getByRole('heading', { name: 'October 2026' })).toBeInTheDocument();
    expect(dayButton('2026-10-01')).toHaveAttribute('tabindex', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByRole('heading', { name: 'December 2026' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(screen.getByRole('heading', { name: 'November 2026' })).toBeInTheDocument();
    expect(dayButton('2026-11-07')).toHaveAttribute('tabindex', '0');
  });

  it("opens a day's breakdown, steps through days, and closes it", () => {
    renderPage();
    fireEvent.click(dayButton('2026-11-05'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Thursday, November 5, 2026/ })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next day' }));
    expect(within(dialog).getByRole('heading', { name: /Friday, November 6, 2026/ })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it("measures each day against the goal it had, else today's goal", () => {
    renderPage(
      { cells: [cell('2026-11-05', 50000), cell('2026-11-06', 10000)] },
      {
        currentGoal: { isEnabled: true, targetAmount: 400 },
        achievements: [{ date: '2026-11-05', goalAmount: 300 }],
      }
    );
    const bars = screen.getAllByRole('progressbar', { hidden: true });
    expect(bars.map(bar => bar.getAttribute('aria-valuenow'))).toEqual(['100', '25']);
  });

  it('measures each week with work against the weekly goal it had, else the current one', () => {
    // $600 in the week of Nov 1, $100 in the week of Nov 8
    const cells = [cell('2026-11-05', 50000), cell('2026-11-06', 10000), cell('2026-11-09', 10000)];
    renderPage(
      { cells },
      {},
      {
        currentGoal: { isEnabled: true, targetAmount: 1000 },
        achievements: [{ date: '2026-11-01', goalAmount: 600 }],
      }
    );
    const bars = screen.getAllByRole('progressbar', { hidden: true });
    expect(bars.map(bar => bar.getAttribute('aria-valuenow'))).toEqual(['100', '10']);
    expect(screen.getByLabelText('Week of Nov 8: 1h 0m, $100.00; 10% of the weekly goal')).toBeTruthy();
  });

  it("shows a week's goal bar in a phone's agenda too", () => {
    setPhoneViewport();
    renderPage({ cells: [cell('2026-11-05', 50000)] }, {}, { currentGoal: { isEnabled: true, targetAmount: 1000 } });
    expect(
      screen.getByRole('listitem', { name: 'Week of Nov 1: 1h 0m, $500.00; 50% of the weekly goal' })
    ).toBeTruthy();
    const bars = screen.getAllByRole('progressbar', { hidden: true });
    expect(bars.map(bar => bar.getAttribute('aria-valuenow'))).toEqual(['50']);
  });

  it('draws no goal bar when the goal is off', () => {
    renderPage({}, { currentGoal: { isEnabled: false, targetAmount: 400 } });
    expect(screen.queryAllByRole('progressbar', { hidden: true })).toHaveLength(0);
  });

  it('lists the month as an agenda on a phone, the month first, and opens a day in place', () => {
    setPhoneViewport();
    renderPage({ plan: createMockPlan() });

    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    const agenda = screen.getByRole('list', { name: 'November 2026' });
    // The month comes before the withdrawal panel
    const panel = screen.getByRole('region', { name: 'Withdrawals' });
    expect(agenda.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The agenda doesn't tint worked days, so the legend has no "Worked"
    expect(screen.queryByText('Worked')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Today' })).toHaveClass('MuiButton-text');

    fireEvent.click(dayButton('2026-11-05'));
    expect(dayButton('2026-11-05')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(agenda).getByRole('list', { name: 'Worked' })).toHaveTextContent('Armadillo$633.34');
    fireEvent.click(dayButton('2026-11-05'));
    expect(dayButton('2026-11-05')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(dayButton('2026-11-05'));

    // Another month closes it
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(dayButton('2026-11-05')).toHaveAttribute('aria-expanded', 'false');
  });
});
