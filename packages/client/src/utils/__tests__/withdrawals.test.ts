import { describe, expect, it } from 'vitest';
import { ScheduledWithdrawal, Withdrawal } from '../../types/withdrawal';
import { ReleaseEvent } from '../payoutCalculator';
import {
  DAY_MS,
  MAX_SCHEDULED_WITHDRAWALS,
  classifyRelease,
  curveAt,
  endOfReleaseMinute,
  pendingScheduled,
  planReminders,
  planWithdrawals,
  releaseSlot,
  withdrawableAt,
  withdrawableCurve,
  withdrawalAmount,
  withdrawalBefore,
  withdrawalOpenings,
  withdrawalTooClose,
} from '../withdrawals';

const HOUR = 3_600_000;
const SECOND = 1000;
/** The last millisecond of a minute that starts at `ms` (the tests' times are whole minutes). */
const END_OF_MINUTE = 59_999;
// A withdrawal on Nov 7 at noon (local), and "now" a day later
const W = new Date(2026, 10, 7, 12, 0).getTime();
const NOW = W + DAY_MS;

function event(overrides: Partial<ReleaseEvent> & { releaseMs: number }): ReleaseEvent {
  return {
    releaseDay: '2026-11-07',
    actualCents: 0,
    estimatedCents: 0,
    taskId: 'task-1',
    taskName: 'Wolverine',
    workDay: '2026-10-31',
    ...overrides,
  };
}

/** An imported entry the site last reported at `reportedMs`. */
function imported(releaseMs: number, cents: number, status: string, reportedMs: number): ReleaseEvent {
  return event({ releaseMs, actualCents: cents, status, reportedMs });
}

function estimate(releaseMs: number, cents: number): ReleaseEvent {
  return event({ releaseMs, estimatedCents: cents });
}

function withdrawal(id: string, takenAtMs: number, amountCents = 10_000): Withdrawal {
  const iso = new Date(takenAtMs).toISOString();
  return { id, takenAt: iso, amountCents, createdAt: iso, updatedAt: iso };
}

describe('withdrawableAt', () => {
  it('never counts what the site paid out', () => {
    expect(withdrawableAt([imported(W + HOUR, 500, 'Paid', NOW)], W, NOW).totalCents).toBe(0);
    expect(withdrawableAt([imported(W - HOUR, 500, 'Paid', NOW)], null, NOW).totalCents).toBe(0);
  });

  it('counts the balance the site showed after the withdrawal, not the one it took', () => {
    const stillThere = imported(W - DAY_MS, 300, 'Untransferred', W + HOUR);
    const taken = imported(W - DAY_MS, 700, 'Untransferred', W - HOUR);
    const neverReported = event({ releaseMs: W - DAY_MS, actualCents: 900, status: 'Untransferred' });
    expect(withdrawableAt([stillThere, taken, neverReported], W, NOW)).toEqual({
      actualCents: 300,
      estimatedCents: 0,
      pastDueCents: 0,
      totalCents: 300,
    });
    // With no withdrawal recorded, the whole balance counts
    expect(withdrawableAt([stillThere, taken, neverReported], null, NOW).actualCents).toBe(1900);
  });

  it('counts pending money released after the withdrawal and by then', () => {
    const before = imported(W - HOUR, 100, 'Pending Approval', W - 2 * DAY_MS);
    const between = imported(W + HOUR, 200, 'Pending Approval', W - 2 * DAY_MS);
    const later = imported(NOW + HOUR, 400, 'Pending Approval', W - 2 * DAY_MS);
    expect(withdrawableAt([before, between, later], W, NOW).actualCents).toBe(200);
    expect(withdrawableAt([before, between, later], W, NOW + HOUR).actualCents).toBe(600);
    expect(withdrawableAt([before, between, later], null, NOW).actualCents).toBe(300);
  });

  it("keeps pending money the site still held after the withdrawal, and flags it once it's past due", () => {
    // Due before the withdrawal, still pending at an import after it: not taken
    const late = imported(W - HOUR, 800, 'Pending Approval', W + HOUR);
    // Reported after the withdrawal but before its release: on schedule, not past due
    const onTime = imported(W + 2 * HOUR, 50, 'Pending Approval', W + HOUR);
    expect(withdrawableAt([late, onTime], W, NOW)).toEqual({
      actualCents: 850,
      estimatedCents: 0,
      pastDueCents: 800,
      totalCents: 850,
    });
  });

  it('counts estimates released after the withdrawal and by then', () => {
    const events = [estimate(W - HOUR, 1000), estimate(W + HOUR, 2000), estimate(NOW + HOUR, 4000)];
    expect(withdrawableAt(events, W, NOW)).toEqual({
      actualCents: 0,
      estimatedCents: 2000,
      pastDueCents: 0,
      totalCents: 2000,
    });
    expect(withdrawableAt(events, null, NOW).estimatedCents).toBe(3000);
  });
});

describe('withdrawalBefore and withdrawalTooClose', () => {
  const list = [withdrawal('a', W - 4 * DAY_MS), withdrawal('b', W), withdrawal('c', W - 8 * DAY_MS)];

  it('finds the latest withdrawal strictly before a time, skipping one', () => {
    expect(withdrawalBefore(list, W)?.id).toBe('a');
    expect(withdrawalBefore(list, W + 1)?.id).toBe('b');
    expect(withdrawalBefore(list, W + 1, 'b')?.id).toBe('a');
    expect(withdrawalBefore(list, W - 8 * DAY_MS)).toBeNull();
  });

  it('finds another withdrawal inside the interval, either side', () => {
    expect(withdrawalTooClose(list, W + 2 * DAY_MS, 3 * DAY_MS)?.id).toBe('b');
    expect(withdrawalTooClose(list, W - 2 * DAY_MS, 3 * DAY_MS, 'a')?.id).toBe('b');
    expect(withdrawalTooClose(list, W + 3 * DAY_MS, 3 * DAY_MS)).toBeNull();
  });
});

describe('planWithdrawals', () => {
  const INTERVAL = 3 * DAY_MS;

  it('has nothing to say until a withdrawal is recorded', () => {
    expect(planWithdrawals([estimate(W, 100)], [], INTERVAL, NOW)).toBeNull();
  });

  it('opens the interval after the last withdrawal, with what will be released by then', () => {
    const events = [
      imported(W + HOUR, 1000, 'Pending Approval', W - DAY_MS),
      imported(NOW + HOUR, 2000, 'Pending Approval', W - DAY_MS),
      estimate(W + INTERVAL + HOUR, 4000), // after the opening
    ];
    const plan = planWithdrawals(events, [withdrawal('old', W - 9 * DAY_MS), withdrawal('last', W)], INTERVAL, NOW);
    expect(plan?.last.id).toBe('last');
    expect(plan?.allowedAtMs).toBe(W + INTERVAL);
    expect(plan?.opensAtMs).toBe(W + INTERVAL);
    expect(plan?.isOpen).toBe(false);
    expect(plan?.next.totalCents).toBe(3000);
    expect(plan?.availableNow.totalCents).toBe(1000);
    expect(plan?.ifYouWait).toEqual([
      { atMs: W + INTERVAL + HOUR + END_OF_MINUTE, addedCents: 4000, totalCents: 7000, hasEstimate: true },
    ]);
  });

  it('lists releases in the same minute as one wait, with all of them', () => {
    const opens = W + INTERVAL;
    const events = [
      imported(opens + HOUR + 8 * SECOND, 37_500, 'Pending Approval', W - DAY_MS),
      imported(opens + HOUR + 27 * SECOND, 34_375, 'Pending Approval', W - DAY_MS),
    ];
    const plan = planWithdrawals(events, [withdrawal('w', W)], INTERVAL, NOW);
    expect(plan?.ifYouWait).toEqual([
      { atMs: opens + HOUR + END_OF_MINUTE, addedCents: 71_875, totalCents: 71_875, hasEstimate: false },
    ]);
  });

  it('is open now once the interval has passed, and counts to the minute across a DST change', () => {
    // Nov 1 2026 is the US fall-back day: three days later is still exactly 72 hours
    const before = new Date(2026, 9, 31, 18, 25).getTime();
    const plan = planWithdrawals([], [withdrawal('w', before)], INTERVAL, before + INTERVAL);
    expect(plan?.opensAtMs).toBe(before + 72 * HOUR);
    expect(plan?.isOpen).toBe(true);
    const later = planWithdrawals([], [withdrawal('w', before)], INTERVAL, before + INTERVAL + DAY_MS);
    expect(later?.opensAtMs).toBe(before + INTERVAL + DAY_MS);
    // The wait itself still ended when it did
    expect(later?.allowedAtMs).toBe(before + INTERVAL);
  });

  it('lists what waiting adds, skipping releases that add nothing, at most six', () => {
    const opens = W + INTERVAL;
    const events = [
      // Already paid: adds nothing
      imported(opens + HOUR, 999, 'Paid', NOW),
      ...Array.from({ length: 8 }, (_, i) => imported(opens + (i + 2) * HOUR, 100, 'Pending Approval', W - DAY_MS)),
      // Past the week after the opening
      imported(opens + 8 * DAY_MS, 100, 'Pending Approval', W - DAY_MS),
    ];
    const plan = planWithdrawals(events, [withdrawal('w', W)], INTERVAL, NOW);
    expect(plan?.ifYouWait).toHaveLength(6);
    expect(plan?.ifYouWait[0]).toEqual({
      atMs: opens + 2 * HOUR + END_OF_MINUTE,
      addedCents: 100,
      totalCents: 100,
      hasEstimate: false,
    });
    expect(plan?.ifYouWait[5].totalCents).toBe(600);
  });
});

describe('scheduling withdrawals', () => {
  const INTERVAL = 3 * DAY_MS;
  const OPENS = W + INTERVAL;
  const events = [
    imported(W + HOUR, 1000, 'Pending Approval', W - DAY_MS),
    imported(OPENS + DAY_MS, 2000, 'Pending Approval', W - DAY_MS),
    estimate(OPENS + 2 * DAY_MS, 500),
    imported(OPENS + 4 * DAY_MS, 4000, 'Pending Approval', W - DAY_MS),
    imported(OPENS + 5 * DAY_MS, 8000, 'Pending Approval', W - DAY_MS),
  ];
  const plan = planWithdrawals(events, [withdrawal('w', W)], INTERVAL, NOW);

  function scheduled(id: string, releaseMs: number, createdAtMs = NOW): ScheduledWithdrawal {
    return { id, releaseAt: new Date(releaseMs).toISOString(), createdAt: new Date(createdAtMs).toISOString() };
  }
  const amount = (actualCents: number, estimatedCents = 0) => ({
    actualCents,
    estimatedCents,
    pastDueCents: 0,
    totalCents: actualCents + estimatedCents,
  });
  const reminders = (list: ScheduledWithdrawal[], against = plan, interval = INTERVAL) =>
    planReminders(list, against, events, interval);

  it('is ready when withdrawals open for a held release, with what the opening takes', () => {
    expect(reminders([scheduled('s1', W + HOUR)])).toEqual([
      {
        id: 's1',
        releaseMs: W + HOUR,
        dueMs: OPENS,
        isHeld: true,
        afterMs: null,
        nextOpensMs: OPENS + INTERVAL,
        amount: amount(1000),
      },
    ]);
  });

  it('is ready at a later release, with everything released since the last withdrawal', () => {
    expect(reminders([scheduled('s1', OPENS + 2 * DAY_MS)])[0]).toMatchObject({
      dueMs: OPENS + 2 * DAY_MS + END_OF_MINUTE,
      isHeld: false,
      amount: amount(3000, 500),
    });
  });

  it('spaces several by the wait, each taking what was released since the one before', () => {
    const chain = reminders([
      // Out of order: they're worked out soonest first
      scheduled('s3', OPENS + 5 * DAY_MS),
      scheduled('s1', OPENS + DAY_MS),
      scheduled('s2', OPENS + 2 * DAY_MS),
    ]);
    const first = OPENS + DAY_MS + END_OF_MINUTE;
    expect(chain).toEqual([
      {
        id: 's1',
        releaseMs: OPENS + DAY_MS,
        dueMs: first,
        isHeld: false,
        afterMs: null,
        nextOpensMs: first + INTERVAL,
        amount: amount(3000),
      },
      {
        // Released in the wait after the first: ready when it ends
        id: 's2',
        releaseMs: OPENS + 2 * DAY_MS,
        dueMs: first + INTERVAL,
        isHeld: true,
        afterMs: first,
        nextOpensMs: first + 2 * INTERVAL,
        amount: amount(4000, 500),
      },
      {
        id: 's3',
        releaseMs: OPENS + 5 * DAY_MS,
        dueMs: first + 2 * INTERVAL,
        isHeld: true,
        afterMs: first + INTERVAL,
        nextOpensMs: first + 3 * INTERVAL,
        amount: amount(8000),
      },
    ]);
  });

  it('spaces them by the wait, with no amount, until a withdrawal is recorded', () => {
    expect(reminders([scheduled('s1', W + HOUR), scheduled('s2', W + HOUR + DAY_MS)], null)).toEqual([
      expect.objectContaining({ dueMs: W + HOUR + END_OF_MINUTE, isHeld: false, amount: null }),
      expect.objectContaining({ dueMs: W + HOUR + END_OF_MINUTE + INTERVAL, isHeld: true, amount: null }),
    ]);
    expect(reminders([], null)).toEqual([]);
  });

  it('follows a change to the wait between withdrawals', () => {
    const longer = planWithdrawals(events, [withdrawal('w', W)], 5 * DAY_MS, NOW);
    expect(reminders([scheduled('s1', OPENS + DAY_MS)], longer, 5 * DAY_MS)[0]).toMatchObject({
      dueMs: W + 5 * DAY_MS,
      isHeld: true,
    });
  });

  describe('for a minute with several releases (one row in Payouts)', () => {
    // Two entries the site reported 19 seconds apart: released in the same minute
    const FIRST = OPENS + DAY_MS + 8 * SECOND;
    const SECOND_ONE = OPENS + DAY_MS + 27 * SECOND;
    const sameMinute = [
      imported(W + HOUR, 1000, 'Pending Approval', W - DAY_MS),
      imported(FIRST, 37_500, 'Pending Approval', W - DAY_MS),
      imported(SECOND_ONE, 34_375, 'Pending Approval', W - DAY_MS),
      imported(OPENS + DAY_MS + 60 * SECOND, 5000, 'Pending Approval', W - DAY_MS),
    ];
    const minutePlan = planWithdrawals(sameMinute, [withdrawal('w', W)], INTERVAL, NOW);

    it('counts every release in the minute, whichever of them it was scheduled for', () => {
      for (const releaseMs of [FIRST, SECOND_ONE]) {
        expect(planReminders([scheduled('s', releaseMs)], minutePlan, sameMinute, INTERVAL)[0]).toMatchObject({
          releaseMs,
          // Ready once the whole minute is released, and not the next minute's
          dueMs: OPENS + DAY_MS + END_OF_MINUTE,
          isHeld: false,
          amount: amount(72_875),
        });
      }
    });

    it("isn't held when withdrawals open within the release's minute", () => {
      const opensWithin = planWithdrawals(sameMinute, [withdrawal('w', FIRST + 10 * SECOND - INTERVAL)], INTERVAL, NOW);
      expect(planReminders([scheduled('s', FIRST)], opensWithin, sameMinute, INTERVAL)[0]).toMatchObject({
        dueMs: OPENS + DAY_MS + END_OF_MINUTE,
        isHeld: false,
      });
    });

    it('tells the minutes apart', () => {
      expect(endOfReleaseMinute(FIRST)).toBe(OPENS + DAY_MS + END_OF_MINUTE);
      expect(endOfReleaseMinute(OPENS + DAY_MS + END_OF_MINUTE)).toBe(OPENS + DAY_MS + END_OF_MINUTE);
      expect(endOfReleaseMinute(SECOND_ONE)).toBe(endOfReleaseMinute(FIRST));
      expect(endOfReleaseMinute(OPENS + DAY_MS + 60 * SECOND)).not.toBe(endOfReleaseMinute(FIRST));
      expect(endOfReleaseMinute(OPENS + DAY_MS - 1)).not.toBe(endOfReleaseMinute(FIRST));
    });
  });

  describe('what the recorded withdrawals have made', () => {
    const MON = OPENS + DAY_MS;
    const THU = MON + INTERVAL;
    const list = [scheduled('thu', THU), scheduled('mon', MON)];
    const ids = (withdrawals: Withdrawal[]) => pendingScheduled(list, withdrawals).map(each => each.id);

    it('leaves them all, soonest first, until one is made', () => {
      expect(ids([])).toEqual(['mon', 'thu']);
      // Made before they were scheduled (recorded late)
      expect(ids([withdrawal('w', W)])).toEqual(['mon', 'thu']);
    });

    it('makes the one whose release was in by then', () => {
      expect(ids([withdrawal('w', MON + HOUR)])).toEqual(['thu']);
      expect(ids([withdrawal('w', MON + HOUR), withdrawal('w2', THU + HOUR)])).toEqual([]);
    });

    it('makes the soonest one when it was made early', () => {
      expect(ids([withdrawal('w', MON - HOUR)])).toEqual(['thu']);
    });

    it('makes every one it was late for', () => {
      expect(ids([withdrawal('w', THU + HOUR)])).toEqual([]);
    });
  });

  describe('where a release stands', () => {
    const chain = reminders([scheduled('s1', OPENS + DAY_MS), scheduled('s2', OPENS + 2 * DAY_MS)]);
    const [s1, s2] = chain;
    const slot = (releaseMs: number, list = chain, against = plan) => releaseSlot(releaseMs, against, list, INTERVAL);

    it('is in the scheduled withdrawal it was scheduled for', () => {
      expect(slot(OPENS + DAY_MS)).toEqual({
        readyMs: s1.dueMs,
        heldUntilMs: null,
        after: null,
        reminder: s1,
        tooClose: null,
        isFull: false,
      });
    });

    it('is in the one due when the wait it lands in ends', () => {
      // Released after the first, before its wait ends: the second takes it then
      expect(slot(OPENS + 3 * DAY_MS)).toEqual({
        readyMs: s2.dueMs,
        heldUntilMs: s2.dueMs,
        after: s1,
        reminder: s2,
        tooClose: null,
        isFull: false,
      });
    });

    it("can't be scheduled less than the wait before a scheduled one", () => {
      // Held until withdrawals open, a day before the first
      expect(slot(W + HOUR)).toMatchObject({ readyMs: OPENS, heldUntilMs: OPENS, reminder: null, tooClose: s1 });
    });

    it('can be after the last one, once its wait ends', () => {
      expect(slot(OPENS + 5 * DAY_MS)).toMatchObject({
        heldUntilMs: s2.nextOpensMs,
        after: s2,
        reminder: null,
        tooClose: null,
      });
      expect(slot(s2.nextOpensMs + DAY_MS)).toMatchObject({ heldUntilMs: null, after: s2, tooClose: null });
    });

    it('is free with nothing recorded or scheduled', () => {
      expect(slot(W + HOUR, [], null)).toEqual({
        readyMs: W + HOUR + END_OF_MINUTE,
        heldUntilMs: null,
        after: null,
        reminder: null,
        tooClose: null,
        isFull: false,
      });
    });

    it('is full with as many scheduled as there are alarms', () => {
      expect(MAX_SCHEDULED_WITHDRAWALS).toBe(10);
      const full = reminders(
        Array.from({ length: MAX_SCHEDULED_WITHDRAWALS }, (_, i) => scheduled(`s${i}`, OPENS + i * INTERVAL))
      );
      expect(slot(full[9].nextOpensMs + DAY_MS, full).isFull).toBe(true);
      expect(slot(OPENS, full).isFull).toBe(false);
    });
  });

  it('opens after the last recorded withdrawal while its wait lasts, and after each scheduled one', () => {
    const chain = reminders([scheduled('s1', OPENS + DAY_MS)]);
    expect(withdrawalOpenings(plan, chain)).toEqual([
      { atMs: OPENS, afterScheduled: false },
      { atMs: chain[0].nextOpensMs, afterScheduled: true },
    ]);
    const open = planWithdrawals(events, [withdrawal('w', W)], INTERVAL, OPENS);
    expect(withdrawalOpenings(open, [])).toEqual([]);
    expect(withdrawalOpenings(null, chain)).toEqual([{ atMs: chain[0].nextOpensMs, afterScheduled: true }]);
  });

  it('takes nothing with no withdrawal recorded', () => {
    expect(withdrawalAmount(events, null, null, OPENS)).toBeNull();
    expect(withdrawalAmount(events, plan, OPENS, OPENS + 2 * DAY_MS)).toEqual(amount(2000, 500));
  });
});

/** withdrawableAt as it was before the curve: the curve must agree with it everywhere. */
function referenceWithdrawableAt(events: ReleaseEvent[], cutoffMs: number | null, atMs: number) {
  let actualCents = 0;
  let estimatedCents = 0;
  let pastDueCents = 0;
  const afterCutoff = (ms: number) => cutoffMs === null || ms > cutoffMs;
  for (const event of events) {
    if (event.status === undefined) {
      if (event.releaseMs <= atMs && afterCutoff(event.releaseMs)) estimatedCents += event.estimatedCents;
      continue;
    }
    if (event.status.trim().toLowerCase() === 'paid') continue;
    const reportedSince = event.reportedMs !== undefined && afterCutoff(event.reportedMs);
    if (event.status.trim().toLowerCase() === 'untransferred') {
      if (cutoffMs === null || reportedSince) actualCents += event.actualCents;
      continue;
    }
    if (event.releaseMs > atMs || !(reportedSince || afterCutoff(event.releaseMs))) continue;
    actualCents += event.actualCents;
    if (event.reportedMs !== undefined && event.reportedMs > event.releaseMs) pastDueCents += event.actualCents;
  }
  return { actualCents, estimatedCents, pastDueCents, totalCents: actualCents + estimatedCents };
}

/** A small seeded PRNG (mulberry32), so a failure can be replayed. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('withdrawableCurve', () => {
  it('agrees with withdrawableAt at every release, either side of it, for any cutoff', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const next = random(seed);
      const pick = <T>(items: T[]) => items[Math.floor(next() * items.length)];
      // Times on a coarse grid, so releases, reports and the cutoff often coincide
      const time = () => W + Math.round((next() - 0.5) * 10) * HOUR;
      const events = Array.from({ length: 1 + Math.floor(next() * 12) }, () => {
        const status = pick([undefined, 'Paid', ' untransferred ', 'Untransferred', 'Pending Approval']);
        const releaseMs = next() < 0.05 ? Number.NaN : time();
        const cents = 1 + Math.floor(next() * 1000);
        return status === undefined
          ? estimate(releaseMs, cents)
          : event({ releaseMs, actualCents: cents, status, reportedMs: next() < 0.2 ? undefined : time() });
      });
      const cutoffMs = next() < 0.25 ? null : time();
      const curve = withdrawableCurve(events, cutoffMs);
      const times = events.flatMap(e => [e.releaseMs - 1, e.releaseMs, e.releaseMs + 1]).filter(Number.isFinite);
      for (const atMs of [...times, W - 100 * HOUR, W + 100 * HOUR]) {
        expect(curveAt(curve, atMs), `seed ${seed} at ${atMs}`).toEqual(
          referenceWithdrawableAt(events, cutoffMs, atMs)
        );
        expect(withdrawableAt(events, cutoffMs, atMs)).toEqual(referenceWithdrawableAt(events, cutoffMs, atMs));
      }
    }
  });

  it('carries the balance, and steps up at each release time, once per time', () => {
    const curve = withdrawableCurve(
      [
        imported(W - DAY_MS, 300, 'Untransferred', W + HOUR),
        imported(W + HOUR, 200, 'Pending Approval', W + 2 * HOUR),
        estimate(W + HOUR, 50),
        imported(W + 2 * HOUR, 400, 'Pending Approval', W - DAY_MS),
        imported(W + 3 * HOUR, 999, 'Paid', W + 4 * HOUR),
      ],
      W
    );
    expect(curve).toEqual({
      carried: { actualCents: 300, estimatedCents: 0, pastDueCents: 0 },
      steps: [
        { atMs: W + HOUR, actualCents: 200, estimatedCents: 50, pastDueCents: 200 },
        { atMs: W + 2 * HOUR, actualCents: 400, estimatedCents: 0, pastDueCents: 0 },
      ],
    });
    expect(curveAt(curve, W).totalCents).toBe(300);
    expect(curveAt(curve, W + HOUR).totalCents).toBe(550);
    expect(curveAt(curve, W + DAY_MS).totalCents).toBe(950);
  });

  it('classifies a release whose time didn’t parse as the old math counted it', () => {
    const lost = Number.NaN;
    expect(classifyRelease(estimate(lost, 10), null)).toBe('never');
    // A pending import with no release time counts in any withdrawal (it isn't "later" than one)
    expect(classifyRelease(imported(lost, 10, 'Pending Approval', W + HOUR), W)).toBe('carried');
    expect(classifyRelease(imported(lost, 10, 'Pending Approval', W - HOUR), W)).toBe('never');
    expect(classifyRelease(imported(W - HOUR, 10, 'Pending Approval', W - 2 * HOUR), W)).toBe('never');
    expect(classifyRelease(imported(W + HOUR, 10, 'Paid', W + 2 * HOUR), null)).toBe('never');
  });
});
