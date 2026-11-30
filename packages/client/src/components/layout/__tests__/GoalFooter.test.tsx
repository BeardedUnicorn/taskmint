import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { GoalFooter } from '../GoalFooter';
import { GoalProvider } from '../../../contexts/GoalContext';
import { GoalProgressProvider } from '../../../contexts/GoalProgressContext';
import { STORAGE_KEYS } from '../../../constants';
import { formatDateString } from '../../../utils/dateHelpers';
import { seedAppRecords } from '../../../testing';

// The same arrays every render, as the real contexts keep them: the goal
// monitors' clock starts again when the sessions change, and a new array
// each render kept re-rendering (endlessly on a slow machine)
const mockContexts = vi.hoisted(() => ({ sessions: { sessions: [] }, tasks: { tasks: [] } }));
vi.mock('../../../contexts/SessionManagementContext', () => ({
  useSessionManagementContext: () => mockContexts.sessions,
}));
vi.mock('../../../contexts/TaskManagementContext', () => ({
  useTaskManagementContext: () => mockContexts.tasks,
}));
vi.mock('../../../contexts/NotificationContext', () => ({
  useNotification: () => ({ notify: vi.fn() }),
}));

describe('GoalFooter', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('renders nothing without a goal', () => {
    const { container } = render(
      <GoalProvider>
        <GoalProgressProvider>
          <GoalFooter collapsed={false} />
        </GoalProgressProvider>
      </GoalProvider>
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows today's progress in the goal's currency", () => {
    const now = new Date().toISOString();
    seedAppRecords({
      [STORAGE_KEYS.DAILY_GOAL]: {
        targetAmount: 200,
        currency: 'EUR',
        isEnabled: true,
        lastNotifiedPercent: 0,
        lastNotificationDate: formatDateString(new Date()),
        createdAt: now,
        updatedAt: now,
      },
    });

    render(
      <GoalProvider>
        <GoalProgressProvider>
          <GoalFooter collapsed={false} />
        </GoalProgressProvider>
      </GoalProvider>
    );

    expect(screen.getByText(/€0\.00 of €200\.00/)).toBeInTheDocument();
  });

  it("shows this week's progress under today's, a ring each when collapsed", () => {
    const now = new Date().toISOString();
    const goal = { currency: 'USD', isEnabled: true, lastNotifiedPercent: 0, createdAt: now, updatedAt: now };
    seedAppRecords({
      [STORAGE_KEYS.DAILY_GOAL]: { ...goal, targetAmount: 200, lastNotificationDate: '' },
      [STORAGE_KEYS.WEEKLY_GOAL]: { ...goal, targetAmount: 1000, lastNotificationDate: '' },
    });

    render(
      <GoalProvider>
        <GoalProgressProvider>
          <GoalFooter collapsed />
        </GoalProgressProvider>
      </GoalProvider>
    );

    expect(screen.getByRole('img', { name: "Today's goal: $0.00 of $200.00 (0%)" })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: "This week's goal: $0.00 of $1,000.00 (0%)" })).toBeInTheDocument();
  });

  it('needs the progress provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<GoalFooter collapsed={false} />)).toThrow(/GoalProgressProvider/);
  });
});
