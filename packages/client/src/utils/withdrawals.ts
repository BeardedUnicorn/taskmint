/**
 * Withdrawals: when the next one opens, and how much it will be.
 *
 * The payment site allows one withdrawal every `interval`, and a withdrawal
 * takes the whole balance available at that moment. So each recorded
 * withdrawal is a cutoff: what the next one takes is the money released
 * after it (see buildReleaseEvents), up to the moment of the next one.
 *
 * Imports correct the cutoff. An entry the site reported after the last
 * withdrawal carries the truth about it: Untransferred is still on the
 * balance, Paid is gone, and a pending one that was due before the
 * withdrawal wasn't released in time for it, so it's still to come.
 *
 * A release before the next withdrawal opens is held: it can't be taken out
 * until the opening. Withdrawals can be scheduled for several releases, each
 * at least `interval` after the one before it (planReminders): each is due at
 * its release, or when the wait after the one before it ends.
 *
 * Payouts shows releases to the minute, one row for all in the same minute.
 * So a scheduled withdrawal, and each "If you wait" row, counts its whole
 * minute (endOfReleaseMinute), not only what's released by its first second.
 */

import { WITHDRAWAL_REMINDER_SLOTS } from '@taskmint/contracts';
import { ScheduledWithdrawal, Withdrawal } from '../types/withdrawal';
import { ReleaseEvent, isPaid, isUntransferred } from './payoutCalculator';

export const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** The last millisecond of the minute `ms` is in: by then, everything Payouts shows at that minute is released. */
export function endOfReleaseMinute(ms: number): number {
  return Math.floor(ms / MINUTE_MS) * MINUTE_MS + MINUTE_MS - 1;
}

/** How far past the opening "If you wait" looks. */
const WAIT_WINDOW_MS = 7 * DAY_MS;
/** At most this many "If you wait" rows. */
const MAX_WAIT_ROWS = 6;

export interface WithdrawableAmount {
  /** Imported money (the site's amounts). */
  actualCents: number;
  /** Tracked time not imported yet, at each timer's rate. */
  estimatedCents: number;
  /**
   * Part of actualCents: imports the site still listed as pending after their
   * release time, so they wait on its approval.
   */
  pastDueCents: number;
  totalCents: number;
}

/** How a release counts toward the withdrawals after a cutoff. */
export type ReleaseCount =
  /** Never: Paid, taken by the cutoff's withdrawal, or (an estimate) released by it. */
  | 'never'
  /** In every withdrawal after the cutoff until one takes it: Untransferred money on the balance. */
  | 'carried'
  /** From its release time on. */
  | 'atRelease';

/** How `event` counts toward the withdrawals after the one at `cutoffMs` (null: none recorded). */
export function classifyRelease(event: ReleaseEvent, cutoffMs: number | null): ReleaseCount {
  const afterCutoff = (ms: number) => cutoffMs === null || ms > cutoffMs;
  // A release whose time didn't parse: an estimate's never comes, an import's is no later than any withdrawal
  const timed = !Number.isNaN(event.releaseMs);
  if (event.status === undefined) {
    // An estimate: tracked time released since the cutoff
    return timed && afterCutoff(event.releaseMs) ? 'atRelease' : 'never';
  }
  if (isPaid(event.status)) return 'never';
  // What the site said since the cutoff is the truth about it
  const reportedSince = event.reportedMs !== undefined && afterCutoff(event.reportedMs);
  if (isUntransferred(event.status)) {
    // On the balance: the withdrawal at the cutoff took it, unless the site still showed it after
    return cutoffMs === null || reportedSince ? 'carried' : 'never';
  }
  // Still pending: counts once released, unless the cutoff's withdrawal took it (and the site hasn't held it since)
  if (!(reportedSince || afterCutoff(event.releaseMs))) return 'never';
  return timed ? 'atRelease' : 'carried';
}

/** Money a withdrawal can take, by kind. */
export interface CurveAmount {
  actualCents: number;
  estimatedCents: number;
  /** Part of actualCents: imports the site still listed as pending after their release time. */
  pastDueCents: number;
}

export interface CurveStep extends CurveAmount {
  /** When it becomes withdrawable (its release). */
  atMs: number;
}

/**
 * What the withdrawals after a cutoff can take, as time goes on: `carried`
 * from the start, then each step from its time. A withdrawal at `t` takes
 * curveAt(curve, t); one after it at `t2` takes what the curve adds between
 * them. Nothing in it depends on the clock, so it can be stored and shared.
 */
export interface WithdrawableCurve {
  carried: CurveAmount;
  /** Soonest first, one per release time. */
  steps: CurveStep[];
}

const noMoney = (): CurveAmount => ({ actualCents: 0, estimatedCents: 0, pastDueCents: 0 });

/** Adds `event`'s money to `amount`: a pending import the site reported after its release is past due. */
export function addRelease(amount: CurveAmount, event: ReleaseEvent): void {
  amount.actualCents += event.actualCents;
  amount.estimatedCents += event.estimatedCents;
  const pending = event.status !== undefined && !isUntransferred(event.status);
  if (pending && event.reportedMs !== undefined && event.reportedMs > event.releaseMs) {
    amount.pastDueCents += event.actualCents;
  }
}

/** The curve of what the withdrawals after the one at `cutoffMs` take (null: none recorded). */
export function withdrawableCurve(events: ReleaseEvent[], cutoffMs: number | null): WithdrawableCurve {
  const carried = noMoney();
  const byTime = new Map<number, CurveStep>();
  for (const event of events) {
    const count = classifyRelease(event, cutoffMs);
    if (count === 'never') continue;
    if (count === 'carried') {
      addRelease(carried, event);
      continue;
    }
    let step = byTime.get(event.releaseMs);
    if (!step) {
      step = { atMs: event.releaseMs, ...noMoney() };
      byTime.set(event.releaseMs, step);
    }
    addRelease(step, event);
  }
  return { carried, steps: [...byTime.values()].sort((a, b) => a.atMs - b.atMs) };
}

/** What a withdrawal at `atMs` takes, on `curve`. */
export function curveAt(curve: WithdrawableCurve, atMs: number): WithdrawableAmount {
  const sum = { ...curve.carried };
  for (const step of curve.steps) {
    if (step.atMs > atMs) break;
    sum.actualCents += step.actualCents;
    sum.estimatedCents += step.estimatedCents;
    sum.pastDueCents += step.pastDueCents;
  }
  return { ...sum, totalCents: sum.actualCents + sum.estimatedCents };
}

/**
 * What a withdrawal at `atMs` takes, after the withdrawal at `cutoffMs`
 * (null: none recorded, so everything not Paid that's released by then).
 */
export function withdrawableAt(events: ReleaseEvent[], cutoffMs: number | null, atMs: number): WithdrawableAmount {
  return curveAt(withdrawableCurve(events, cutoffMs), atMs);
}

const takenAtMs = (withdrawal: Withdrawal) => Date.parse(withdrawal.takenAt);

/** The latest withdrawal strictly before `atMs` (other than `excludeId`), or null. */
export function withdrawalBefore(withdrawals: Withdrawal[], atMs: number, excludeId?: string): Withdrawal | null {
  let latest: Withdrawal | null = null;
  for (const withdrawal of withdrawals) {
    if (withdrawal.id === excludeId || takenAtMs(withdrawal) >= atMs) continue;
    if (latest === null || takenAtMs(withdrawal) > takenAtMs(latest)) latest = withdrawal;
  }
  return latest;
}

/** The other withdrawal within `intervalMs` of `atMs` (the site wouldn't allow both), or null. */
export function withdrawalTooClose(
  withdrawals: Withdrawal[],
  atMs: number,
  intervalMs: number,
  excludeId?: string
): Withdrawal | null {
  return (
    withdrawals.find(
      withdrawal => withdrawal.id !== excludeId && Math.abs(takenAtMs(withdrawal) - atMs) < intervalMs
    ) ?? null
  );
}

export interface WaitStep {
  /** The end of a minute with a release, after the opening. */
  atMs: number;
  /** What waiting until then adds. */
  addedCents: number;
  /** What the withdrawal would be then. */
  totalCents: number;
  /** Some of what it adds is an estimate. */
  hasEstimate: boolean;
}

export interface WithdrawalPlan {
  /** The latest withdrawal. */
  last: Withdrawal;
  /** When the wait after the latest withdrawal ends (it may have passed). */
  allowedAtMs: number;
  /** When the next withdrawal is allowed (now, when it already is). */
  opensAtMs: number;
  isOpen: boolean;
  /** What the next withdrawal takes at opensAtMs. */
  next: WithdrawableAmount;
  /** What's been released since the last withdrawal, as of now. */
  availableNow: WithdrawableAmount;
  /** Releases in the week after the opening: what waiting until each would add. */
  ifYouWait: WaitStep[];
}

/** The next withdrawal; null until one is recorded (there's nothing to count from). */
export function planWithdrawals(
  events: ReleaseEvent[],
  withdrawals: Withdrawal[],
  intervalMs: number,
  nowMs: number
): WithdrawalPlan | null {
  const last = withdrawalBefore(withdrawals, Number.POSITIVE_INFINITY);
  if (last === null) return null;

  const cutoffMs = takenAtMs(last);
  const allowedAtMs = cutoffMs + intervalMs;
  const opensAtMs = Math.max(nowMs, allowedAtMs);
  const next = withdrawableAt(events, cutoffMs, opensAtMs);

  const ifYouWait: WaitStep[] = [];
  const later = [
    ...new Set(
      events
        .filter(event => event.releaseMs > opensAtMs && event.releaseMs <= opensAtMs + WAIT_WINDOW_MS)
        .map(event => endOfReleaseMinute(event.releaseMs))
    ),
  ];
  let previous = next;
  for (const atMs of later) {
    if (ifYouWait.length === MAX_WAIT_ROWS) break;
    const then = withdrawableAt(events, cutoffMs, atMs);
    if (then.totalCents === previous.totalCents) continue;
    ifYouWait.push({
      atMs,
      addedCents: then.totalCents - previous.totalCents,
      totalCents: then.totalCents,
      hasEstimate: then.estimatedCents > previous.estimatedCents,
    });
    previous = then;
  }

  return {
    last,
    allowedAtMs,
    opensAtMs,
    isOpen: nowMs >= allowedAtMs,
    next,
    availableNow: withdrawableAt(events, cutoffMs, nowMs),
    ifYouWait,
  };
}

/** At most this many withdrawals are scheduled at once: a phone sets an alarm for each, and has this many ids. */
export const MAX_SCHEDULED_WITHDRAWALS = WITHDRAWAL_REMINDER_SLOTS;

const releaseAtMs = (scheduled: ScheduledWithdrawal) => Date.parse(scheduled.releaseAt);
const byRelease = (a: ScheduledWithdrawal, b: ScheduledWithdrawal) => releaseAtMs(a) - releaseAtMs(b);

/**
 * The scheduled withdrawals no recorded one has made yet, soonest release
 * first. Each recorded withdrawal, oldest first, makes the ones scheduled
 * before it whose release was in by then; when none was, it was made early,
 * for the soonest one scheduled before it. (So skipping one and withdrawing
 * at the next makes both.) A withdrawal made before any was scheduled makes
 * none.
 */
export function pendingScheduled(scheduled: ScheduledWithdrawal[], withdrawals: Withdrawal[]): ScheduledWithdrawal[] {
  let pending = [...scheduled].sort(byRelease);
  for (const atMs of withdrawals.map(takenAtMs).sort((a, b) => a - b)) {
    const before = pending.filter(each => Date.parse(each.createdAt) <= atMs);
    if (before.length === 0) continue;
    const released = before.filter(each => releaseAtMs(each) <= atMs);
    const made = new Set(released.length > 0 ? released : before.slice(0, 1));
    pending = pending.filter(each => !made.has(each));
  }
  return pending;
}

/**
 * What a withdrawal at `atMs` takes, when the one before it is the scheduled
 * one at `afterMs` (null: the last one recorded). Null with no withdrawal
 * recorded: there's nothing to count from.
 */
export function withdrawalAmount(
  events: ReleaseEvent[],
  plan: WithdrawalPlan | null,
  afterMs: number | null,
  atMs: number
): WithdrawableAmount | null {
  if (plan === null) return null;
  const curve = withdrawableCurve(events, takenAtMs(plan.last));
  const upTo = curveAt(curve, atMs);
  if (afterMs === null) return upTo;
  // The one before took everything up to its time
  const taken = curveAt(curve, afterMs);
  return {
    actualCents: upTo.actualCents - taken.actualCents,
    estimatedCents: upTo.estimatedCents - taken.estimatedCents,
    pastDueCents: upTo.pastDueCents - taken.pastDueCents,
    totalCents: upTo.totalCents - taken.totalCents,
  };
}

/** A scheduled withdrawal, worked out against the plan and the ones scheduled before it. */
export interface WithdrawalReminder {
  /** The schedule's id. */
  id: string;
  /** The release it waits for. */
  releaseMs: number;
  /**
   * When it's ready: the end of the release's minute, or when the wait after
   * the withdrawal before it ends (the release is held).
   */
  dueMs: number;
  /** The release lands in the wait after the withdrawal before it, so it waits for the opening. */
  isHeld: boolean;
  /** When the scheduled withdrawal before it is due; null when the one before it is the last recorded. */
  afterMs: number | null;
  /** When the withdrawal after it is allowed: the wait after it ends. */
  nextOpensMs: number;
  /** What it takes: what's released since the withdrawal before it; null with none recorded. */
  amount: WithdrawableAmount | null;
}

/**
 * The scheduled withdrawals, soonest first, each `intervalMs` after the one
 * before it: the first after the last recorded withdrawal (`plan`), each next
 * after the one scheduled before it. Each is due at its release, or when the
 * wait it lands in ends. Worked out from the records each time, so a change to
 * them (a withdrawal recorded late, a longer wait) moves them, never closer.
 */
export function planReminders(
  pending: ScheduledWithdrawal[],
  plan: WithdrawalPlan | null,
  events: ReleaseEvent[],
  intervalMs: number
): WithdrawalReminder[] {
  let opensMs = plan?.allowedAtMs ?? Number.NEGATIVE_INFINITY;
  let afterMs: number | null = null;
  return [...pending].sort(byRelease).map(scheduled => {
    const releaseMs = releaseAtMs(scheduled);
    // The release's row in Payouts is its whole minute: ready once all of it is released
    const releasedMs = endOfReleaseMinute(releaseMs);
    const isHeld = releasedMs < opensMs;
    const dueMs = isHeld ? opensMs : releasedMs;
    const reminder: WithdrawalReminder = {
      id: scheduled.id,
      releaseMs,
      dueMs,
      isHeld,
      afterMs,
      nextOpensMs: dueMs + intervalMs,
      amount: withdrawalAmount(events, plan, afterMs, dueMs),
    };
    afterMs = dueMs;
    opensMs = reminder.nextOpensMs;
    return reminder;
  });
}

/** A release in Payouts' upcoming releases, against the withdrawals recorded and scheduled. */
export interface ReleaseSlot {
  /** When a withdrawal can take it: the end of its minute, or when the wait it lands in ends. */
  readyMs: number;
  /** When the wait it lands in ends; null when it isn't held. */
  heldUntilMs: number | null;
  /** The scheduled withdrawal before it; null when that's the last one recorded. */
  after: WithdrawalReminder | null;
  /** The scheduled withdrawal that takes it at readyMs (it's in that one), or null. */
  reminder: WithdrawalReminder | null;
  /**
   * The scheduled withdrawal due less than the wait after readyMs: one for
   * this release would be too close to it, so it can't be scheduled.
   */
  tooClose: WithdrawalReminder | null;
  /** As many withdrawals as can be are scheduled already. */
  isFull: boolean;
}

/** Where the release at `releaseMs` stands, against the plan and the scheduled withdrawals (soonest first). */
export function releaseSlot(
  releaseMs: number,
  plan: WithdrawalPlan | null,
  reminders: WithdrawalReminder[],
  intervalMs: number
): ReleaseSlot {
  const releasedMs = endOfReleaseMinute(releaseMs);
  const after = reminders.filter(reminder => reminder.dueMs < releasedMs).at(-1) ?? null;
  const opensMs = after ? after.nextOpensMs : (plan?.allowedAtMs ?? Number.NEGATIVE_INFINITY);
  const heldUntilMs = releasedMs < opensMs ? opensMs : null;
  const readyMs = heldUntilMs ?? releasedMs;
  const reminder = reminders.find(each => each.dueMs === readyMs) ?? null;
  const next = reminders.find(each => each.dueMs > readyMs);
  return {
    readyMs,
    heldUntilMs,
    after,
    reminder,
    tooClose: reminder === null && next !== undefined && next.dueMs - readyMs < intervalMs ? next : null,
    isFull: reminder === null && reminders.length >= MAX_SCHEDULED_WITHDRAWALS,
  };
}

/** Where a wait between withdrawals ends. */
export interface WithdrawalOpening {
  atMs: number;
  /** The wait after a scheduled withdrawal (else after the last one recorded). */
  afterScheduled: boolean;
}

/** Where the waits end, soonest first: after the last recorded withdrawal (while it lasts), then after each scheduled one. */
export function withdrawalOpenings(plan: WithdrawalPlan | null, reminders: WithdrawalReminder[]): WithdrawalOpening[] {
  const openings: WithdrawalOpening[] = [];
  if (plan && !plan.isOpen) openings.push({ atMs: plan.allowedAtMs, afterScheduled: false });
  for (const reminder of reminders) openings.push({ atMs: reminder.nextOpensMs, afterScheduled: true });
  return openings;
}
