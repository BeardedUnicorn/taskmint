/** The Today widget: today's money, time and goal, this week and its goal, and the live timer's task. */

import { describe, expect, it } from 'vitest';
import { createMockPayoutData } from '../../__tests__/setup/payout-test-utils';
import {
  createMockTask,
  createMockTaskSession,
  createMockTimerInstance,
} from '../../__tests__/setup/session-test-utils';
import { WORKLOG_IMPORT_SOURCE } from '../../types/workLog';
import { todayWidget } from '../todayWidget';
import { MINUTE, NOW, TASKS, TODAY, cell, working } from './widgetFixtures';

const goal = { enabled: true, percent: 63.6 };
const noGoal = { enabled: false, percent: 0 };
const weeklyGoal = { enabled: true, percent: 31.2 };
const week = { earnedCents: 31_049, estimatedCents: 4_550, timeMs: 860 * MINUTE };
const payout = (cells = [cell({ estimatedCents: 4_550, trackedMs: 133 * MINUTE })]) =>
  createMockPayoutData({ nowMs: NOW, cells });

/** A finished 83-minute timer on Writing this morning. */
const earlier = createMockTaskSession({
  id: 'earlier',
  taskId: 't',
  taskName: 'Writing',
  date: TODAY,
  timerInstances: [
    createMockTimerInstance({
      id: 'done',
      startTime: new Date(NOW - 300 * MINUTE).toISOString(),
      duration: 83 * MINUTE,
    }),
    // Another task's time isn't the running timer's cell's
    createMockTimerInstance({
      id: 'other',
      startTime: new Date(NOW - 200 * MINUTE).toISOString(),
      duration: 10 * MINUTE,
      task: { taskId: 'u', taskName: 'Review', hourlyRate: 20 },
    }),
  ],
});

describe('todayWidget', () => {
  it("shows today's money and time, the goal, this week, and the running timer's task", () => {
    expect(todayWidget(payout(), goal, [earlier, working(false)], week, TASKS, weeklyGoal)).toEqual({
      today: {
        money: '~$46',
        time: '2h 13m',
        // Today's time counts with the timer, from where 2h 13m ago puts it
        countingFromMs: NOW - 133 * MINUTE,
        timeMs: null,
        // and its money from the 83 minutes before, at the timer's $30 an hour
        earning: { baseCents: 4_150, perHourCents: 3_000, fromMs: NOW - 50 * MINUTE },
        // (which has the money while it grows)
        moneyCents: null,
        goalPercent: 64,
        week: { money: '~$310', time: '14h 20m', goalPercent: 31 },
      },
      timer: {
        task: 'Writing',
        countingFromMs: NOW - 50 * MINUTE,
        perHourCents: 3_000,
        // Begun today, so the phone shows today's figures: its session's are for after midnight
        day: TODAY,
        session: {
          money: '~$25',
          time: '50m',
          countingFromMs: NOW - 50 * MINUTE,
          timeMs: null,
          earning: { baseCents: 0, perHourCents: 3_000, fromMs: NOW - 50 * MINUTE },
          moneyCents: null,
          perHourCents: 3_000,
        },
      },
      // What the phone's Start button would begin: the task used last
      start: { taskId: 't', task: 'Writing', perHourCents: 3_000 },
    });
  });

  it("adds the day's other money to what the running timer earns", () => {
    const cells = [
      cell({ estimatedCents: 2_500, trackedMs: 50 * MINUTE }),
      cell({ taskId: 'u', actualCents: 12_000, importedMinutes: 90 }),
    ];
    expect(todayWidget(payout(cells), goal, [working(false)], week, TASKS, weeklyGoal).today).toMatchObject({
      money: '~$145',
      earning: { baseCents: 12_000, perHourCents: 3_000, fromMs: NOW - 50 * MINUTE },
    });
  });

  it("leaves the money still when it doesn't grow with the timer", () => {
    const earning = (cells = payout().cells, tasks = TASKS) =>
      todayWidget(payout(cells), goal, [working(false)], week, tasks, weeklyGoal).today.earning;
    // No rate
    expect(earning(undefined, [])).toBeNull();
    // The day's import covers the timer: the site reported its time after it began
    expect(
      earning([cell({ actualCents: 12_000, importedMinutes: 90, trackedMs: 50 * MINUTE, importedUntilMs: NOW })])
    ).toBeNull();
    // (No cell for the timer yet)
    expect(earning([])).toBeNull();
  });

  it("grows the money from a day's import with a timer begun after it, as the day's estimate adds them up", () => {
    // The site paid $120 for the morning, reported 90 minutes ago; the timer began 60 minutes ago
    const imported = { actualCents: 12_000, importedMinutes: 90, importedUntilMs: NOW - 90 * MINUTE };
    // And a finished 20 minutes after the import, on another session, at the session's own $30
    const afterImport = createMockTaskSession({
      id: 'after',
      taskId: 't',
      taskName: 'Writing',
      date: TODAY,
      timerInstances: [
        createMockTimerInstance({ startTime: new Date(NOW - 80 * MINUTE).toISOString(), duration: 20 * MINUTE }),
      ],
    });
    // The import's own session never adds to it
    const importSession = createMockTaskSession({
      id: 'import',
      taskId: 't',
      taskName: 'Writing',
      date: TODAY,
      source: WORKLOG_IMPORT_SOURCE,
      timerInstances: [
        createMockTimerInstance({ startTime: new Date(NOW - 180 * MINUTE).toISOString(), duration: 90 * MINUTE }),
      ],
    });
    // $10 for the 20 minutes and $25 so far for the running timer's 50
    const cells = [cell({ ...imported, estimatedCents: 3_500, trackedMs: 160 * MINUTE })];
    const widget = todayWidget(
      payout(cells),
      goal,
      [importSession, afterImport, working(false)],
      week,
      TASKS,
      weeklyGoal
    );
    expect(widget.today).toMatchObject({
      money: '~$155',
      earning: { baseCents: 13_000, perHourCents: 3_000, fromMs: NOW - 50 * MINUTE },
      moneyCents: null,
    });
    // Resume and Start grow it too
    expect(widget.timer?.perHourCents).toBe(3_000);
    expect(widget.start?.perHourCents).toBe(3_000);
  });

  it("holds today's figures still while the timer is paused, or one begun yesterday still runs", () => {
    // (the money in cents too, for a phone whose own button resumes the timer)
    const still = { countingFromMs: null, timeMs: 133 * MINUTE, earning: null, moneyCents: 4_550 };
    expect(todayWidget(payout(), goal, [working(true)], week, TASKS, weeklyGoal).today).toMatchObject(still);
    expect(todayWidget(payout(), goal, [], week, TASKS, weeklyGoal).today).toMatchObject(still);

    // Its whole time is yesterday's, so today's doesn't grow with it
    const sinceYesterday = createMockTaskSession({
      taskName: 'Writing',
      isActive: true,
      timerInstances: [
        createMockTimerInstance({ startTime: new Date(NOW - 20 * 60 * MINUTE).toISOString(), isRunning: true }),
      ],
    });
    const overnight = todayWidget(payout(), goal, [sinceYesterday], week, TASKS, weeklyGoal);
    expect(overnight.today).toMatchObject(still);
    // So the phone shows its session's, counting on, once the timer's day isn't its today
    expect(overnight.timer).toMatchObject({
      task: 'Writing',
      countingFromMs: NOW - 20 * 60 * MINUTE,
      day: '2026-11-12',
      session: {
        money: '~$600',
        time: '20h 0m',
        countingFromMs: NOW - 20 * 60 * MINUTE,
        timeMs: null,
        earning: { baseCents: 0, perHourCents: 3_000, fromMs: NOW - 20 * 60 * MINUTE },
        moneyCents: null,
      },
    });
  });

  it("gives the live timer's session as Home's This session has it: its other timers at their own rates", () => {
    // Since 11 PM yesterday, after an hour of Writing ($30) and half an hour of Review ($20) in the same session
    const overnight = (paused: boolean, tasks = TASKS) =>
      todayWidget(
        payout(),
        goal,
        [
          createMockTaskSession({
            taskId: 't',
            taskName: 'Writing',
            date: '2026-11-12',
            isActive: true,
            timerInstances: [
              createMockTimerInstance({
                id: 'writing',
                startTime: new Date(NOW - 18 * 60 * MINUTE).toISOString(),
                duration: 60 * MINUTE,
              }),
              createMockTimerInstance({
                id: 'review',
                startTime: new Date(NOW - 16 * 60 * MINUTE).toISOString(),
                duration: 30 * MINUTE,
                task: { taskId: 'u', taskName: 'Review', hourlyRate: 20 },
              }),
              createMockTimerInstance({
                id: 'live',
                startTime: new Date(NOW - 15 * 60 * MINUTE).toISOString(),
                isRunning: !paused,
                isPaused: paused,
                pausedAt: paused ? new Date(NOW - 60 * MINUTE).toISOString() : undefined,
              }),
            ],
          }),
        ],
        week,
        tasks,
        weeklyGoal
      ).timer;

    // $40 before the live timer, which adds $30 an hour: 15 hours so far
    expect(overnight(false)).toMatchObject({
      day: '2026-11-12',
      session: {
        money: '~$490',
        time: '16h 30m',
        countingFromMs: NOW - 990 * MINUTE,
        timeMs: null,
        earning: { baseCents: 4_000, perHourCents: 3_000, fromMs: NOW - 15 * 60 * MINUTE },
        moneyCents: null,
        perHourCents: 3_000,
      },
    });
    // Paused an hour ago: it stands still, and Resume would grow it at the timer's rate
    expect(overnight(true)?.session).toEqual({
      money: '~$460',
      time: '15h 30m',
      countingFromMs: null,
      timeMs: 930 * MINUTE,
      earning: null,
      moneyCents: 46_000,
      perHourCents: 3_000,
    });
    // With no rate for the live timer, only the others' money, standing still
    expect(overnight(false, [])?.session).toMatchObject({
      money: '~$10',
      countingFromMs: NOW - 990 * MINUTE,
      earning: null,
      moneyCents: 1_000,
      perHourCents: null,
    });
  });

  it("keeps the session's figures put while its timer runs, so the snapshot doesn't change each second", () => {
    const at = (nowMs: number) =>
      todayWidget({ ...payout(), nowMs }, goal, [working(false)], week, TASKS, weeklyGoal).timer?.session;
    expect(at(NOW + 1_000)).toEqual(at(NOW));
  });

  it('names a paused timer, the one paused last in any session, and leaves the goal out when there is none', () => {
    expect(todayWidget(payout(), noGoal, [working(true)], week, TASKS, noGoal)).toMatchObject({
      today: { goalPercent: null, week: { goalPercent: null } },
      timer: { task: 'Writing', countingFromMs: null },
    });

    const pausedAt = (task: string, minutesAgo: number) =>
      createMockTaskSession({
        id: task,
        taskName: task,
        timerInstances: [
          createMockTimerInstance({
            startTime: new Date(NOW - 90 * MINUTE).toISOString(),
            isPaused: true,
            pausedAt: new Date(NOW - minutesAgo * MINUTE).toISOString(),
          }),
        ],
      });
    const sessions = [pausedAt('Review', 30), pausedAt('Editing', 5), pausedAt('Planning', 60)];
    expect(todayWidget(payout(), noGoal, sessions, week, TASKS, noGoal).timer).toEqual({
      task: 'Editing',
      countingFromMs: null,
      // (A task that isn't in the list has no rate)
      perHourCents: null,
      day: TODAY,
      session: {
        money: '~$0',
        time: '1h 25m',
        countingFromMs: null,
        timeMs: 85 * MINUTE,
        earning: null,
        moneyCents: 0,
        perHourCents: null,
      },
    });
  });

  it("says what a phone's Start and Resume buttons need: the task used last, and how the money would grow", () => {
    const used = (id: string, taskId: string, minutesAgo: number) =>
      createMockTaskSession({
        id,
        taskId,
        taskName: taskId,
        timerInstances: [
          createMockTimerInstance({ startTime: new Date(NOW - minutesAgo * MINUTE).toISOString(), duration: MINUTE }),
        ],
      });
    const tasks = [
      createMockTask({ id: 'recent', name: 'Review', hourlyRate: 45 }),
      // (used before Review was: not the one to start)
      createMockTask({ id: 'old', name: 'Filing', hourlyRate: 20 }),
      createMockTask({ id: 'gone', name: 'Archived', hourlyRate: 60, isArchived: true }),
      createMockTask({ id: 'unpaid', name: 'Chores', hourlyRate: undefined }),
      createMockTask({ id: 'never', name: 'Someday', hourlyRate: 10 }),
    ];
    const sessions = [used('a', 'old', 300), used('b', 'recent', 30), used('c', 'gone', 5), used('d', 'recent', 90)];
    const start = (s = sessions, cells = payout().cells) =>
      todayWidget(payout(cells), goal, s, week, tasks, weeklyGoal).start;

    // The archived task was used last of all, but it can't be started
    expect(start()).toEqual({ taskId: 'recent', task: 'Review', perHourCents: 4_500 });
    // A task with no rate adds no money
    expect(start([...sessions, used('e', 'unpaid', 1)])).toEqual({
      taskId: 'unpaid',
      task: 'Chores',
      perHourCents: null,
    });
    // A day the site has paid for grows with a timer begun now, after its import
    const reported = (importedUntilMs: number) =>
      start(sessions, [cell({ taskId: 'recent', actualCents: 9_000, importedMinutes: 60, importedUntilMs })]);
    expect(reported(NOW - 30 * MINUTE)).toMatchObject({ taskId: 'recent', perHourCents: 4_500 });
    // Not when the import's report time couldn't be read (it covers the whole day)
    expect(reported(Number.POSITIVE_INFINITY)).toMatchObject({ taskId: 'recent', perHourCents: null });
    // Nothing used yet: Start opens the app to choose
    expect(start([])).toBeNull();

    // Resuming a paused timer the day's import covers doesn't grow the money
    const imported = [cell({ actualCents: 12_000, importedMinutes: 90, trackedMs: 50 * MINUTE, importedUntilMs: NOW })];
    expect(todayWidget(payout(imported), goal, [working(true)], week, TASKS, weeklyGoal).timer).toMatchObject({
      perHourCents: null,
    });
    expect(todayWidget(payout(), goal, [working(true)], week, TASKS, weeklyGoal).timer).toMatchObject({
      perHourCents: 3_000,
    });
  });

  it('has no timer when nothing runs or waits paused; imported money is not an estimate', () => {
    const imported = payout([cell({ actualCents: 12_000, importedMinutes: 90 })]);
    const finished = createMockTaskSession({
      isActive: true,
      timerInstances: [createMockTimerInstance({ duration: 1_000 })],
    });
    expect(todayWidget(imported, noGoal, [], { ...week, estimatedCents: 0 }, TASKS, noGoal)).toMatchObject({
      today: { money: '$120', time: '1h 30m', week: { money: '$310' } },
      timer: null,
    });
    // An active session whose timers have all finished has nothing to show
    expect(todayWidget(imported, noGoal, [finished], week, TASKS, noGoal).timer).toBeNull();
  });
});
