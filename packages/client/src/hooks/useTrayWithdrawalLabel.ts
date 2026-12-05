/**
 * The tray menu's row about the next withdrawal, where the platform has a
 * tray: sent whenever it changes (the money math lives here, not in the
 * shell). None until a withdrawal is recorded.
 */

import { useEffect } from 'react';
import { getBackend } from '../backend';
import type { TrayLine } from '../backend/types';
import { formatCents } from '../utils/payoutCalculator';
import { formatWeekdayDateTime } from '../utils/locale';
import { WithdrawalPlan } from '../utils/withdrawals';
import { usePayoutData } from './usePayoutData';

/**
 * The row's title and the line under it: "Next Withdrawal" / "Mon, Nov 10,
 * 6:25 PM · $1,100.00", "Withdrawal Open" / "$1,100.00 available", or null.
 */
export function trayWithdrawalLabel(plan: WithdrawalPlan | null): TrayLine | null {
  if (!plan) return null;
  const amount = `${plan.next.estimatedCents > 0 ? '~' : ''}${formatCents(plan.next.totalCents)}`;
  return plan.isOpen
    ? { title: 'Withdrawal Open', detail: `${amount} available` }
    : { title: 'Next Withdrawal', detail: `${formatWeekdayDateTime(plan.opensAtMs)} · ${amount}` };
}

export function useTrayWithdrawalLabel(): void {
  const { plan } = usePayoutData();
  const label = trayWithdrawalLabel(plan);
  // Sent when its words change, not each time the payout data ticks
  const title = label?.title ?? null;
  const detail = label?.detail ?? '';

  useEffect(() => {
    getBackend()
      .platform.tray?.setWithdrawal(title === null ? null : { title, detail })
      .catch(error => console.warn("Failed to update the tray's withdrawal line:", error));
  }, [title, detail]);
}
