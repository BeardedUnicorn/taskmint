import React from 'react';
import { describe, it, expect, beforeEach, vi, type MockedFunction } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { NotificationProvider } from '../../../../contexts/NotificationContext';

import { GoalSettings } from '../GoalSettings';
import { useGoals } from '../../../../hooks/useGoals';

// Mock the goals hook: each period's goal is its own
vi.mock('../../../../hooks/useGoals');
const mockUseGoals = useGoals as MockedFunction<typeof useGoals>;

// Test wrapper component
const TestWrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const theme = createTheme({
    palette: {
      mode: 'dark',
    },
  });
  return (
    <ThemeProvider theme={theme}>
      <NotificationProvider>
        <LocalizationProvider dateAdapter={AdapterDayjs}>{children}</LocalizationProvider>
      </NotificationProvider>
    </ThemeProvider>
  );
};

describe('GoalSettings', () => {
  const mockUpdateGoal = vi.fn();
  const mockUpdateWeeklyGoal = vi.fn();

  const setupMocks = (goal: any, weeklyGoal: any = null) => {
    mockUseGoals.mockImplementation(
      period =>
        ({
          currentGoal: period === 'day' ? goal : weeklyGoal,
          updateGoal: period === 'day' ? mockUpdateGoal : mockUpdateWeeklyGoal,
        }) as any
    );
  };

  beforeEach(() => {
    setupMocks({
      targetAmount: 100,
      currency: 'USD',
      isEnabled: false,
    });
  });

  it('should initialize form fields from currentGoal', () => {
    render(<GoalSettings />, { wrapper: TestWrapper });
    expect(screen.getByLabelText(/daily target amount/i)).toHaveValue('100');
    expect(screen.getByRole('switch', { name: /enable daily earnings goal/i })).not.toBeChecked();
  });

  it('sets the daily and the weekly goal apart, each with its own switch and amount', async () => {
    const user = userEvent.setup();
    mockUpdateWeeklyGoal.mockResolvedValue(undefined);
    setupMocks(
      { targetAmount: 100, currency: 'USD', isEnabled: true },
      { targetAmount: 600, currency: 'USD', isEnabled: false }
    );
    render(<GoalSettings />, { wrapper: TestWrapper });

    expect(screen.getByRole('heading', { name: 'Earnings Goals' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Daily goal' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Weekly goal' })).toHaveTextContent('It starts over each Sunday.');
    expect(screen.getByLabelText(/weekly target amount/i)).toHaveValue('600');
    expect(screen.getByLabelText(/weekly target amount/i)).toBeDisabled();

    await user.click(screen.getByRole('switch', { name: /enable weekly earnings goal/i }));
    expect(mockUpdateWeeklyGoal).toHaveBeenCalledWith({ targetAmount: 600, currency: 'USD', isEnabled: true });
    expect(mockUpdateGoal).not.toHaveBeenCalled();
  }, 30000);

  it('has no currency picker, since every amount in the app is in dollars', () => {
    render(<GoalSettings />, { wrapper: TestWrapper });
    expect(screen.queryByRole('combobox', { name: 'Currency' })).not.toBeInTheDocument();
  });

  it('saves the switch at once, keeping a stored currency', async () => {
    const user = userEvent.setup();
    mockUpdateGoal.mockResolvedValue(undefined);
    setupMocks({ targetAmount: 150, currency: 'EUR', isEnabled: false });
    render(<GoalSettings />, { wrapper: TestWrapper });

    await user.click(await screen.findByRole('switch', { name: /enable daily earnings goal/i }));

    expect(mockUpdateGoal).toHaveBeenCalledWith({
      targetAmount: 150,
      currency: 'EUR',
      isEnabled: true,
    });
    expect(screen.queryByRole('button', { name: 'Save Goal' })).not.toBeInTheDocument();
  }, 30000);

  it('should handle enabled goal state', () => {
    setupMocks({ targetAmount: 150, currency: 'EUR', isEnabled: true });
    render(<GoalSettings />, { wrapper: TestWrapper });
    expect(screen.getByLabelText(/daily target amount/i)).toHaveValue('150');
    expect(screen.getByRole('switch', { name: /enable daily earnings goal/i })).toBeChecked();
  });

  it('should handle null currentGoal', () => {
    setupMocks(null);
    render(<GoalSettings />, { wrapper: TestWrapper });
    expect(screen.getByLabelText(/daily target amount/i)).toHaveValue('');
    expect(screen.getByRole('switch', { name: /enable daily earnings goal/i })).not.toBeChecked();
  });

  it('saves a new amount when typing pauses', async () => {
    const user = userEvent.setup();
    mockUpdateGoal.mockResolvedValue(undefined);
    setupMocks({ targetAmount: 100, currency: 'USD', isEnabled: true });
    render(<GoalSettings />, { wrapper: TestWrapper });

    const amount = screen.getByLabelText(/daily target amount/i);
    await user.clear(amount);
    await user.type(amount, '250');

    await waitFor(() =>
      expect(mockUpdateGoal).toHaveBeenCalledWith({ targetAmount: 250, currency: 'USD', isEnabled: true })
    );
    expect(mockUpdateGoal).toHaveBeenCalledTimes(1);
  }, 30000);

  it('saves on Enter, and asks for an amount above zero', async () => {
    const user = userEvent.setup();
    mockUpdateGoal.mockResolvedValue(undefined);
    setupMocks({ targetAmount: 100, currency: 'USD', isEnabled: true });
    render(<GoalSettings />, { wrapper: TestWrapper });

    const amount = screen.getByLabelText(/daily target amount/i);
    await user.clear(amount);
    await user.type(amount, '0{Enter}');
    expect(await screen.findByText('Enter an amount above zero')).toBeInTheDocument();
    expect(mockUpdateGoal).not.toHaveBeenCalled();

    await user.clear(amount);
    await user.type(amount, '120{Enter}');
    expect(mockUpdateGoal).toHaveBeenCalledWith({ targetAmount: 120, currency: 'USD', isEnabled: true });
  }, 30000);

  it('should handle updateGoal errors', async () => {
    const user = userEvent.setup();
    mockUpdateGoal.mockRejectedValue(new Error('Save failed'));

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<GoalSettings />, { wrapper: TestWrapper });

    await user.click(await screen.findByRole('switch', { name: /enable daily earnings goal/i }));

    // The reason, as an error toast
    expect(await screen.findByText('Save failed')).toBeInTheDocument();

    consoleSpy.mockRestore();
  }, 30000);

  it('turns on a goal never set, at $0 in dollars until an amount is typed', async () => {
    setupMocks(null);
    render(<GoalSettings />, { wrapper: TestWrapper });

    fireEvent.click(screen.getByRole('switch', { name: /enable daily earnings goal/i }));
    await waitFor(() =>
      expect(mockUpdateGoal).toHaveBeenCalledWith({ targetAmount: 0, currency: 'USD', isEnabled: true })
    );
  });

  it('saves nothing for Enter on the amount already saved, or when the field is left while off', () => {
    setupMocks({ targetAmount: 150, currency: 'USD', isEnabled: true });
    const { unmount } = render(<GoalSettings />, { wrapper: TestWrapper });
    fireEvent.keyDown(screen.getByLabelText(/daily target amount/i), { key: 'Enter' });
    expect(mockUpdateGoal).not.toHaveBeenCalled();
    unmount();

    setupMocks({ targetAmount: 150, currency: 'USD', isEnabled: false });
    render(<GoalSettings />, { wrapper: TestWrapper });
    fireEvent.change(screen.getByLabelText(/daily target amount/i), { target: { value: '90' } });
    fireEvent.blur(screen.getByLabelText(/daily target amount/i));
    expect(mockUpdateGoal).not.toHaveBeenCalled();
  });

  it('saves a changed amount when the field is left', async () => {
    setupMocks({ targetAmount: 150, currency: 'USD', isEnabled: true });
    render(<GoalSettings />, { wrapper: TestWrapper });

    fireEvent.change(screen.getByLabelText(/daily target amount/i), { target: { value: '90' } });
    fireEvent.blur(screen.getByLabelText(/daily target amount/i));
    await waitFor(() => expect(mockUpdateGoal).toHaveBeenCalledWith(expect.objectContaining({ targetAmount: 90 })));
  });
});
