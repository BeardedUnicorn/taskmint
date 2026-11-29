/**
 * Withdrawals: money the user took out of the payment site. Each one takes
 * the whole balance available at that moment, so the next withdrawal counts
 * only what is released after it (see utils/withdrawals). Also the
 * withdrawals the user scheduled, to be reminded when each is ready.
 */

import { z } from 'zod';

export interface Withdrawal {
  id: string;
  /** When it was made on the site (ISO). */
  takenAt: string;
  /** What was withdrawn, in cents. */
  amountCents: number;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export const WithdrawalSchema = z.object({
  id: z.string().min(1),
  takenAt: z.iso.datetime(),
  amountCents: z.number().int().nonnegative(),
  note: z.string().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const WithdrawalListSchema = z.array(WithdrawalSchema);

/** What the user enters when recording or editing a withdrawal. */
export interface WithdrawalInput {
  takenAt: string;
  amountCents: number;
  note?: string;
}

/**
 * A withdrawal scheduled from Payouts' upcoming releases: "remind me once
 * this release is in". The `scheduledWithdrawal` record holds a list of them,
 * so every device reminds you. A withdrawal recorded since it was scheduled
 * makes it (utils/withdrawals pendingScheduled).
 */
export interface ScheduledWithdrawal {
  id: string;
  /** The release it waits for (ISO). */
  releaseAt: string;
  /** When it was scheduled (ISO). */
  createdAt: string;
}

export const ScheduledWithdrawalSchema = z.object({
  id: z.string().min(1),
  releaseAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});

/**
 * The scheduled withdrawals in the `scheduledWithdrawal` record. It's only
 * reminders, so what doesn't read is left out: a record from before several
 * could be scheduled holds one withdrawal, not a list, and a removed one
 * (null) holds none.
 */
export function readScheduledWithdrawals(stored: unknown): ScheduledWithdrawal[] {
  const items = Array.isArray(stored) ? stored : [stored];
  return items.flatMap(item => {
    const parsed = ScheduledWithdrawalSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}
