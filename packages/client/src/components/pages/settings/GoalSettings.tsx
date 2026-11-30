import { useEffect, useId, useRef, useState } from 'react';
import { Box, Typography, Stack, Switch, FormControlLabel } from '@mui/material';
import { TrendingUp as GoalIcon } from '@mui/icons-material';
import { SettingsSection } from './SettingsSection';
import { CurrencyInput } from '../../ui/forms/CurrencyInput';
import { useGoals } from '../../../hooks/useGoals';
import { useNotification } from '../../../contexts/NotificationContext';
import { errorMessage } from '../../../utils/errors';
import { GoalPeriod } from '../../../utils/goalPeriods';

/** How long typing pauses before the amount saves. */
export const GOAL_SAVE_DELAY_MS = 800;

/** What each goal's block says. */
const GOAL_TEXT: Record<GoalPeriod, { title: string; period: string; toggle: string; amount: string }> = {
  day: {
    title: 'Daily goal',
    period: 'It starts over each day.',
    toggle: 'Enable daily earnings goal',
    amount: 'Daily Target Amount',
  },
  week: {
    title: 'Weekly goal',
    period: 'Sunday to Saturday, as the Calendar has its weeks. It starts over each Sunday.',
    toggle: 'Enable weekly earnings goal',
    amount: 'Weekly Target Amount',
  },
};

/**
 * One goal's switch and amount. Changes save as you make them: the switch
 * at once, the amount when you pause, leave the field or press Enter (if
 * it's a number above zero).
 */
function GoalTarget({ period }: { period: GoalPeriod }) {
  const text = GOAL_TEXT[period];
  const titleId = useId();
  const { showError } = useNotification();
  const { currentGoal, updateGoal } = useGoals(period);
  const enabled = currentGoal?.isEnabled ?? false;
  const savedAmount = currentGoal?.targetAmount;

  const [amountText, setAmountText] = useState(savedAmount !== undefined ? String(savedAmount) : '');
  const [amountError, setAmountError] = useState<string | null>(null);

  // Follow the saved amount (another window, a reset)
  useEffect(() => {
    setAmountText(savedAmount !== undefined ? String(savedAmount) : '');
    setAmountError(null);
  }, [savedAmount]);

  const save = async (changes: { isEnabled?: boolean; targetAmount?: number }) => {
    try {
      await updateGoal({
        targetAmount: changes.targetAmount ?? savedAmount ?? 0,
        // Every amount in the app is shown in dollars, so there's no currency
        // picker; a stored currency is carried through unchanged
        currency: currentGoal?.currency ?? 'USD',
        isEnabled: changes.isEnabled ?? enabled,
      });
    } catch (error) {
      console.error('Failed to save goal:', error);
      showError(errorMessage(error, "Couldn't save the goal"), { category: 'settings' });
    }
  };

  const commitAmount = (value = amountText) => {
    const trimmed = value.trim();
    const amount = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(amount) || amount <= 0) {
      setAmountError('Enter an amount above zero');
      return;
    }
    setAmountError(null);
    if (amount !== savedAmount) void save({ targetAmount: amount });
  };
  const commitRef = useRef(commitAmount);
  useEffect(() => {
    commitRef.current = commitAmount;
  });

  // Saves when typing pauses
  useEffect(() => {
    // (An enabled goal has an amount saved)
    if (!enabled || amountText.trim() === String(savedAmount)) return;
    const timeout = setTimeout(() => commitRef.current(amountText), GOAL_SAVE_DELAY_MS);
    return () => clearTimeout(timeout);
  }, [amountText, enabled, savedAmount]);

  return (
    <Box component="section" aria-labelledby={titleId}>
      <Typography id={titleId} variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
        {text.title}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {text.period}
      </Typography>

      {/* (Flex gap, so the switch keeps the label's own left alignment) */}
      <Stack spacing={3} useFlexGap sx={{ alignItems: 'flex-start' }}>
        <FormControlLabel
          control={
            <Switch
              checked={enabled}
              onChange={event => void save({ isEnabled: event.target.checked })}
              color="primary"
            />
          }
          label={text.toggle}
        />

        <CurrencyInput
          label={text.amount}
          value={amountText}
          onChange={value => {
            setAmountText(value);
            setAmountError(null);
          }}
          onBlur={() => enabled && commitAmount()}
          onKeyDown={event => {
            if (event.key === 'Enter') commitAmount();
          }}
          disabled={!enabled}
          error={!!amountError}
          helperText={amountError ?? 'Saved as you type'}
          sx={{ minWidth: 200, maxWidth: 280 }}
        />
      </Stack>
    </Box>
  );
}

/** The earnings goals: a daily target and a weekly one, each with its own switch. */
export function GoalSettings() {
  return (
    <SettingsSection title="Earnings Goals" icon={<GoalIcon color="primary" />}>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
        Earnings targets for the day and the week, each with notifications at 50%, 75%, when you reach it, and when
        you're well past it (choose which reach your desktop under Notifications).
      </Typography>
      <Stack spacing={4}>
        <GoalTarget period="day" />
        <GoalTarget period="week" />
      </Stack>
    </SettingsSection>
  );
}
